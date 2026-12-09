// 递归扫描 live2d/，把每个 *.model3.json 变成一条模型记录。
// Vite 中间件和 `npm run model:list` 共用这份逻辑，避免两边规则走偏。

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const IMAGE_EXT = /\.(png|jpe?g|webp)$/i

export const DEFAULT_LIBRARY_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'live2d',
)

// moc3 头部偏移 4 处的 uint32 就是它编译时的 Cubism 版本号。
const MOC_VERSIONS = {
  1: '3.0',
  2: '3.3',
  3: '4.0',
  4: '4.2',
  5: '5.0',
}

function posix(relative) {
  return relative.split(path.sep).join('/')
}

function prettify(name) {
  return String(name).replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
}

function fileUrl(source) {
  return `/models/${source.split('/').map(encodeURIComponent).join('/')}`
}

function collectDirs(root) {
  const dirs = []
  const stack = [root]
  while (stack.length) {
    const dir = stack.pop()
    dirs.push(dir)
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && !entry.name.startsWith('.')) stack.push(path.join(dir, entry.name))
    }
  }
  return dirs.sort((a, b) => a.localeCompare(b))
}

function listFiles(dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
}

function readMocVersion(file) {
  try {
    const fd = fs.openSync(file, 'r')
    const head = Buffer.alloc(8)
    const read = fs.readSync(fd, head, 0, head.length, 0)
    fs.closeSync(fd)
    if (read < 8 || head.subarray(0, 4).toString('ascii') !== 'MOC3') return ''
    return MOC_VERSIONS[head.readUInt32LE(4)] || ''
  } catch {
    return ''
  }
}

function readImageSize(file) {
  try {
    const fd = fs.openSync(file, 'r')
    const head = Buffer.alloc(32)
    const read = fs.readSync(fd, head, 0, head.length, 0)
    fs.closeSync(fd)
    const b = head.subarray(0, read)
    if (b.length < 24) return null
    if (b[0] === 0x89 && b.subarray(1, 4).toString('ascii') === 'PNG') {
      return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) }
    }
    if (b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP') {
      const chunk = b.subarray(12, 16).toString('ascii')
      if (chunk === 'VP8X') return { width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 }
      if (chunk === 'VP8 ') return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff }
      if (chunk === 'VP8L') {
        const bits = b.readUInt32LE(21)
        return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
      }
    }
    if (b[0] === 0xff && b[1] === 0xd8) {
      const buf = fs.readFileSync(file)
      let offset = 2
      while (offset + 9 < buf.length) {
        if (buf[offset] !== 0xff) { offset++; continue }
        const marker = buf[offset + 1]
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0xff) {
          offset += marker === 0xff ? 1 : 2
          continue
        }
        const length = buf.readUInt16BE(offset + 2)
        const isSof = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)
        if (isSof) return { height: buf.readUInt16BE(offset + 5), width: buf.readUInt16BE(offset + 7) }
        offset += 2 + length
      }
    }
  } catch {
    return null
  }
  return null
}

function resolveRelative(fromDir, reference) {
  return path.resolve(fromDir, String(reference).replace(/\\/g, '/'))
}

function scanSettings(libraryDir, settingsPath) {
  const dir = path.dirname(settingsPath)
  let json
  try {
    json = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
  } catch {
    return null
  }
  const refs = json?.FileReferences || {}
  const issues = []

  const mocAbs = refs.Moc ? resolveRelative(dir, refs.Moc) : ''
  if (!mocAbs || !fs.existsSync(mocAbs)) issues.push(`moc3 缺失：${refs.Moc || '未声明'}`)

  const mocVersion = mocAbs && fs.existsSync(mocAbs) ? readMocVersion(mocAbs) : ''

  const textures = []
  for (const reference of refs.Textures || []) {
    const abs = resolveRelative(dir, reference)
    if (!fs.existsSync(abs)) {
      issues.push(`贴图缺失：${reference}`)
      continue
    }
    const size = readImageSize(abs)
    textures.push({
      file: path.basename(abs),
      source: posix(path.relative(libraryDir, abs)),
      url: fileUrl(posix(path.relative(libraryDir, abs))),
      width: size?.width || 0,
      height: size?.height || 0,
    })
  }
  if (!textures.length) issues.push('没有可用贴图')

  if (refs.Physics && !fs.existsSync(resolveRelative(dir, refs.Physics))) {
    issues.push(`物理文件缺失：${refs.Physics}`)
  }
  if (refs.Pose && !fs.existsSync(resolveRelative(dir, refs.Pose))) {
    issues.push(`pose 文件缺失：${refs.Pose}`)
  }

  const motionGroups = []
  let motionTotal = 0
  for (const [group, list] of Object.entries(refs.Motions || {})) {
    const entries = (Array.isArray(list) ? list : [list])
      .map((item) => (typeof item === 'string' ? { File: item } : item))
      .filter((item) => item?.File)
    let missing = 0
    for (const item of entries) {
      if (!fs.existsSync(resolveRelative(dir, item.File))) missing++
    }
    if (missing) issues.push(`${group} 组有 ${missing} 个动作文件缺失`)
    motionGroups.push({ name: group, count: entries.length })
    motionTotal += entries.length
  }

  const expressions = (refs.Expressions || []).map((item) => ({
    name: item?.Name || path.basename(String(item?.File || ''), '.exp3.json'),
    file: item?.File || '',
  }))

  const relativeSettings = posix(path.relative(libraryDir, settingsPath))
  const stem = path.basename(settingsPath).replace(/\.model3\.json$/i, '')
  const relativeDir = posix(path.relative(libraryDir, dir))
  const segments = relativeDir === '' ? [] : relativeDir.split('/')

  return {
    id: relativeSettings.replace(/\.model3\.json$/i, ''),
    name: prettify(stem),
    file: path.basename(settingsPath),
    group: segments[0] || 'root',
    folder: relativeDir,
    settingsUrl: fileUrl(relativeSettings),
    mocVersion,
    textures,
    textureCount: textures.length,
    motionGroups,
    motionTotal,
    expressions,
    hasPhysics: Boolean(refs.Physics),
    hitAreas: Array.isArray(json?.HitAreas) ? json.HitAreas.length : 0,
    issues,
  }
}

// 贴图和模型目录里的其它图片都可能是背景候选；只排除已被模型引用的贴图。
function collectBackgrounds(libraryDir, dirs, models) {
  const textures = new Set()
  for (const model of models) {
    for (const texture of model.textures) textures.add(texture.source)
  }
  const backgrounds = []
  for (const dir of dirs) {
    const relativeDir = posix(path.relative(libraryDir, dir))
    for (const file of listFiles(dir)) {
      if (!IMAGE_EXT.test(file)) continue
      const source = posix(path.relative(libraryDir, path.join(dir, file)))
      if (textures.has(source)) continue
      const size = readImageSize(path.join(dir, file))
      backgrounds.push({
        id: source,
        name: prettify(file.replace(IMAGE_EXT, '')),
        file,
        group: relativeDir.split('/')[0] || 'root',
        url: fileUrl(source),
        width: size?.width || 0,
        height: size?.height || 0,
      })
    }
  }
  return backgrounds.sort((a, b) => a.id.localeCompare(b.id))
}

/** 一次扫描同时产出模型与背景候选。 */
export function collectLibrary(libraryDir = DEFAULT_LIBRARY_DIR) {
  if (!fs.existsSync(libraryDir)) return { models: [], backgrounds: [] }
  const dirs = collectDirs(libraryDir)
  const models = dirs
    .map((dir) => {
      const settings = listFiles(dir).filter((file) => /\.model3\.json$/i.test(file))
      return settings.map((file) => scanSettings(libraryDir, path.join(dir, file)))
    })
    .flat()
    .filter(Boolean)
    .sort((a, b) => a.id.localeCompare(b.id))
  return { models, backgrounds: collectBackgrounds(libraryDir, dirs, models) }
}

export function scanModelLibrary(libraryDir = DEFAULT_LIBRARY_DIR) {
  return collectLibrary(libraryDir).models
}

// CLI 自检：`npm run model:list`
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_LIBRARY_DIR
  const models = scanModelLibrary(root)
  console.log(`${root}\n${models.length} 个模型\n`)
  for (const model of models) {
    console.log(
      `  ${model.id}  [moc3 ${model.mocVersion || '?'} · ${model.textureCount} 贴图 · ${model.motionTotal} 动作${
        model.issues.length ? ` · ${model.issues.join('; ')}` : ''
      }]`,
    )
  }
}
