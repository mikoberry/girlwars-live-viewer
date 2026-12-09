// 扫描 girlwars 解包目录，产出 Live2D + Spine 统一清单。
// dev/preview 的 /api/models 和 `npm run build` 的 models.json 共用这里的结果。

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const IMAGE_EXT = /\.(png|jpe?g|webp)$/i
const MOC_VERSIONS = { 1: '3.0', 2: '3.3', 3: '4.0', 4: '4.2', 5: '5.0' }
// 本机资源目录属于本地配置，走 .env；源码里只留通用占位名。
export const DEFAULT_ASSET_DIR = process.env.GIRLWARS_ASSET_DIR || 'model-library'

function posix(relative) {
  return String(relative).split(path.sep).join('/')
}

function fileUrl(relative) {
  return `/files/${posix(relative).split('/').map(encodeURIComponent).join('/')}`
}

function prettify(name) {
  return String(name).replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
}

function walk(dir, filter) {
  if (!fs.existsSync(dir)) return []
  const out = []
  const stack = [dir]
  while (stack.length) {
    const current = stack.pop()
    let entries = []
    try { entries = fs.readdirSync(current, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory() && !entry.name.startsWith('.')) stack.push(full)
      else if (entry.isFile() && (!filter || filter(entry.name))) out.push(full)
    }
  }
  return out.sort((a, b) => a.localeCompare(b))
}

function sizeOf(file) {
  try { return fs.statSync(file).size } catch { return 0 }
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
  } catch { /* ignore */ }
  return null
}

function readMocVersion(file) {
  try {
    const fd = fs.openSync(file, 'r')
    const head = Buffer.alloc(8)
    const read = fs.readSync(fd, head, 0, head.length, 0)
    fs.closeSync(fd)
    if (read < 8 || head.subarray(0, 4).toString('ascii') !== 'MOC3') return ''
    return MOC_VERSIONS[head.readUInt32LE(4)] || ''
  } catch { return '' }
}

/** 从 DTLangCommon.bigd 抽 heroname_<id>，角色名来自游戏本地化数据。 */
export function readNameMap(root) {
  const names = new Map()
  // Battle 表覆盖全角色，Common 表里的少量条目带皮肤后缀（如「花嫁」），后读覆盖前者。
  for (const file of ['DTLangBattle.bigd', 'DTLangCommon.bigd']) {
    const full = path.join(root, 'table', 'syslocalization', file)
    if (!fs.existsSync(full)) continue
    try {
      const text = fs.readFileSync(full, 'utf8')
      const re = /\['heroname_(\d+)'\]\s*=\s*'([^']*)'/g
      let match
      while ((match = re.exec(text))) names.set(match[1], match[2])
    } catch { /* ignore */ }
  }
  return names
}

function heroIdOf(text) {
  const match = String(text).match(/(\d{4,6})/)
  return match ? match[1] : ''
}

const avatarCache = new Map()
function findAvatar(root, id) {
  if (!id) return ''
  if (avatarCache.has(id)) return avatarCache.get(id)
  let found = ''
  for (const group of ['hero', 'battle', 'elite', 'pet']) {
    const dir = path.join(root, 'head', group, id)
    if (!fs.existsSync(dir)) continue
    const files = fs.readdirSync(dir).filter((name) => /\.webp$/i.test(name))
    const preferred = [`head${id}.webp`, `head_Q_${id}.webp`, `marryhead${id}.webp`, `headframe${id}.webp`]
    const pick = preferred.map((name) => files.find((file) => file.toLowerCase() === name)).find(Boolean) || files[0]
    if (pick) {
      found = fileUrl(path.join('head', group, id, pick))
      break
    }
  }
  avatarCache.set(id, found)
  return found
}

function scanLive2d(root, names) {
  const base = path.join(root, 'live2d')
  const models = []
  if (!fs.existsSync(base)) return models
  for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const dir = path.join(base, entry.name)
    const settingsName = fs.readdirSync(dir).find((name) => /\.model3\.json$/i.test(name))
    if (!settingsName) continue
    const settingsPath = path.join(dir, settingsName)
    let json
    try { json = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) } catch { continue }
    const refs = json?.FileReferences || {}
    const issues = []
    const mocAbs = refs.Moc ? path.resolve(dir, String(refs.Moc).replace(/\\/g, '/')) : ''
    if (!mocAbs || !fs.existsSync(mocAbs)) issues.push(`moc3 缺失：${refs.Moc || '未声明'}`)
    const mocVersion = mocAbs && fs.existsSync(mocAbs) ? readMocVersion(mocAbs) : ''
    const textures = []
    for (const reference of refs.Textures || []) {
      const abs = path.resolve(dir, String(reference).replace(/\\/g, '/'))
      if (!fs.existsSync(abs)) { issues.push(`贴图缺失：${reference}`); continue }
      const source = posix(path.relative(root, abs))
      const size = readImageSize(abs)
      textures.push({
        file: path.basename(abs),
        source,
        url: fileUrl(source),
        width: size?.width || 0,
        height: size?.height || 0,
        bytes: sizeOf(abs),
      })
    }
    if (!textures.length) issues.push('没有可用贴图')
    const motionGroups = []
    let motionTotal = 0
    for (const [group, list] of Object.entries(refs.Motions || {})) {
      const entries = (Array.isArray(list) ? list : [list]).map((item) => (typeof item === 'string' ? { File: item } : item)).filter((item) => item?.File)
      let missing = 0
      for (const item of entries) if (!fs.existsSync(path.resolve(dir, String(item.File).replace(/\\/g, '/')))) missing++
      if (missing) issues.push(`${group} 组有 ${missing} 个动作文件缺失`)
      motionGroups.push({ name: group, count: entries.length })
      motionTotal += entries.length
    }
    const expressions = (refs.Expressions || []).map((item) => ({
      name: item?.Name || path.basename(String(item?.File || ''), '.exp3.json'),
      file: item?.File || '',
    }))
    const heroId = heroIdOf(entry.name) || heroIdOf(settingsName)
    const relativeSettings = posix(path.relative(root, settingsPath))
    models.push({
      id: `live2d/${entry.name}`,
      kind: 'live2d',
      name: names.get(heroId) || prettify(path.basename(settingsName, '.model3.json')),
      heroId,
      group: 'Live2D',
      sub: `${entry.name} · moc3 ${mocVersion || '?'}`,
      avatar: findAvatar(root, heroId),
      dialogueUrl: fs.existsSync(path.join(root, 'dialogue', `${heroId}.jsonl`)) ? fileUrl(`dialogue/${heroId}.jsonl`) : '',
      file: settingsName,
      folder: posix(path.relative(root, dir)),
      settingsUrl: fileUrl(relativeSettings),
      mocVersion,
      textures,
      textureCount: textures.length,
      motionGroups,
      motionTotal,
      expressions,
      hasPhysics: Boolean(refs.Physics),
      issues,
      bytes: sizeOf(settingsPath) + (mocAbs ? sizeOf(mocAbs) : 0) + textures.reduce((sum, item) => sum + item.bytes, 0),
    })
  }
  return models
}

function atlasPageNames(text) {
  const names = []
  const re = /^([^\r\n]*?\.(?:png|jpe?g|webp))\s*$/gim
  let match
  while ((match = re.exec(text))) {
    const name = match[1].trim()
    if (name && !names.includes(name)) names.push(name)
  }
  return names
}

function spineVersionOf(bytes) {
  if (bytes[0] === 0x7b) return 'json'
  const length = bytes[8]
  if (!length || length > 32) return ''
  return bytes.subarray(9, 9 + length - 1).toString('ascii')
}

function scanSpine(root, names) {
  const base = path.join(root, 'spine')
  const models = []
  if (!fs.existsSync(base)) return models
  for (const file of walk(base, (name) => /\.skel$/i.test(name))) {
    const dir = path.dirname(file)
    const stem = path.basename(file, '.skel')
    const atlasPath = path.join(dir, `${stem}.atlas`)
    if (!fs.existsSync(atlasPath)) continue
    const bytes = fs.readFileSync(file)
    const version = spineVersionOf(bytes)
    const atlasText = fs.readFileSync(atlasPath, 'utf8')
    const dirFiles = fs.readdirSync(dir)
    const pages = []
    for (const pageName of atlasPageNames(atlasText)) {
      const wanted = path.basename(pageName.replace(/\\/g, '/')).toLowerCase()
      const matchName = dirFiles.find((name) => name.toLowerCase() === wanted)
      if (!matchName) continue
      const source = posix(path.relative(root, path.join(dir, matchName)))
      pages.push({ name: pageName, file: matchName, source, url: fileUrl(source), bytes: sizeOf(path.join(dir, matchName)) })
    }
    if (!pages.length) {
      const fallback = dirFiles.find((name) => IMAGE_EXT.test(name) && name.toLowerCase().includes(stem.toLowerCase()))
      if (fallback) {
        const source = posix(path.relative(root, path.join(dir, fallback)))
        pages.push({ name: fallback, file: fallback, source, url: fileUrl(source), bytes: sizeOf(path.join(dir, fallback)) })
      }
    }
    const relativeDir = posix(path.relative(base, dir))
    const segments = relativeDir === '' ? [] : relativeDir.split('/')
    // SP_heroname_* 虽然躺在 painting 目录，但只是角色名牌特写，没有三件套，
    // 混在普通立绘里既占列表又干扰合并显示，单独归到 sp 分类。
    const category = /^sp[_-]heroname_/i.test(stem) ? 'sp' : (segments[0] || 'other')
    const bundle = segments[1] || stem
    const heroId = heroIdOf(bundle) || heroIdOf(stem)
    const issues = []
    if (!pages.length) issues.push('贴图缺失')
    if (!version) issues.push('骨骼版本未知')
    const skeletonUrl = fileUrl(posix(path.relative(root, file)))
    const atlasUrl = fileUrl(posix(path.relative(root, atlasPath)))
    models.push({
      id: `spine/${relativeDir}/${stem}`.replace(/\/+/g, '/'),
      kind: 'spine',
      name: names.get(heroId) || prettify(stem),
      heroId,
      group: `Spine · ${category}`,
      sub: `${bundle}/${stem} · ${version || '?'}`,
      avatar: findAvatar(root, heroId),
      dialogueUrl: fs.existsSync(path.join(root, 'dialogue', `${heroId}.jsonl`)) ? fileUrl(`dialogue/${heroId}.jsonl`) : '',
      category,
      bundle,
      file: path.basename(file),
      folder: posix(path.relative(root, dir)),
      skeletonUrl,
      atlasUrl,
      pages,
      spineVersion: version,
      issues,
      bytes: sizeOf(file) + sizeOf(atlasPath) + pages.reduce((sum, item) => sum + item.bytes, 0),
    })
  }
  return models
}

function scanBackgrounds(root) {
  const base = path.join(root, 'painting')
  const backgrounds = []
  if (!fs.existsSync(base)) return backgrounds
  for (const file of walk(base, (name) => IMAGE_EXT.test(name))) {
    const source = posix(path.relative(root, file))
    const segments = source.split('/')
    const size = readImageSize(file)
    backgrounds.push({
      id: source,
      name: prettify(path.basename(file).replace(IMAGE_EXT, '')),
      group: segments[1] || 'painting',
      url: fileUrl(source),
      width: size?.width || 0,
      height: size?.height || 0,
    })
  }
  return backgrounds.sort((a, b) => a.id.localeCompare(b.id))
}

function byId(a, b) {
  if (a.kind !== b.kind) return a.kind === 'live2d' ? -1 : 1
  if (a.kind === 'live2d') return a.id.localeCompare(b.id, undefined, { numeric: true })
  return a.group.localeCompare(b.group) || a.id.localeCompare(b.id, undefined, { numeric: true })
}

export function collectLibrary(root = DEFAULT_ASSET_DIR) {
  const names = readNameMap(root)
  const models = [...scanLive2d(root, names), ...scanSpine(root, names)].sort(byId)
  return { models, backgrounds: scanBackgrounds(root), nameCount: names.size }
}

// CLI：npm run build 前生成 public/models.json。
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(projectDefault())
  const library = collectLibrary(root)
  const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'models.json')
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, JSON.stringify(library))
  const live2d = library.models.filter((item) => item.kind === 'live2d').length
  const spine = library.models.length - live2d
  console.log(`${root}\n${live2d} 个 Live2D · ${spine} 个 Spine · ${library.backgrounds.length} 张背景 · ${library.nameCount} 个角色名\n写入 ${out}`)
}

function projectDefault() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), DEFAULT_ASSET_DIR)
}
