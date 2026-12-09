/**
 * 为 girlwars 解包资源生成 Cloudflare Pages 用的静态清单与资源副本。
 *
 * 只复制 models.json 实际引用的文件：Live2D 的 model3/moc3/贴图/动作/表情，
 * Spine 的 skel/atlas/贴图页，以及头像、台词和背景。四条路径都保持 /files/...
 * 原样，前端不需要区分 dev 和静态托管。
 *
 * 增量发布由 .deploy-ids.json 控制：清单里是「线上已有 + 本批新增」的完整 id 集合。
 * 没有清单时拒绝构建，避免误把 3.2GB 全量资源塞进 dist。
 *
 *   node scripts/build-cf.mjs
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_ASSET_DIR } from './scan-model-library.mjs'
import { hiddenCategories, isHiddenModel } from './publish-config.mjs'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function readEnvFile(name) {
  const file = path.join(projectRoot, name)
  if (!fs.existsSync(file)) return {}
  const values = {}
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/)
    if (match) values[match[1]] = match[2].replace(/^["']|["']$/g, '')
  }
  return values
}

const env = { ...readEnvFile('.env'), ...readEnvFile('.env.local') }
// 与 deploy-cf.mjs 同一份配置：隐藏分类不会出现在 dist 清单和文件里。
const HIDDEN = hiddenCategories(env)
const configuredDir = process.env.GIRLWARS_ASSET_DIR || env.GIRLWARS_ASSET_DIR
const assetRoot = path.resolve(projectRoot, configuredDir || DEFAULT_ASSET_DIR)
const distDir = path.join(projectRoot, 'dist')
const filesDir = path.join(distDir, 'files')
const manifestFile = path.join(projectRoot, 'public', 'models.json')
const idsFile = path.resolve(projectRoot, process.env.GIRLWARS_MODEL_IDS_FILE || env.GIRLWARS_MODEL_IDS_FILE || '.deploy-ids.json')
const releaseFile = path.join(projectRoot, '.deploy-release.json')

if (!fs.existsSync(assetRoot)) throw new Error(`资源目录不存在：${assetRoot}`)
if (!fs.existsSync(manifestFile)) throw new Error(`缺少 ${path.relative(projectRoot, manifestFile)}，先跑 npm run model:list`)
if (!fs.existsSync(idsFile)) throw new Error(`缺少发布清单：${path.relative(projectRoot, idsFile)}，先跑 node scripts/deploy-cf.mjs next`)

const parsedIds = JSON.parse(fs.readFileSync(idsFile, 'utf8'))
if (!Array.isArray(parsedIds)) throw new Error(`发布清单格式错误（需要 id 数组）：${idsFile}`)
const allowedIds = new Set(parsedIds)
console.log(`[cf] 按清单打包：${allowedIds.size} 个 id（${path.relative(projectRoot, idsFile)}）`)
console.log(`[cf] 隐藏分类：${HIDDEN.size ? [...HIDDEN].join(', ') : '无（全部打包）'}`)

const library = JSON.parse(fs.readFileSync(manifestFile, 'utf8'))
const candidates = (Array.isArray(library) ? library : library.models || [])
  .filter((model) => allowedIds.has(model.id) && !isHiddenModel(model, HIDDEN))
const missingIds = [...allowedIds].filter((id) => !candidates.some((model) => model.id === id))
if (missingIds.length) console.log(`[cf] 清单里 ${missingIds.length} 个 id 在本地模型中找不到：${missingIds.slice(0, 5).join(', ')}`)

let copiedFiles = 0
let copiedBytes = 0
const missingFiles = new Set()
const oversizedFiles = []

function copyAsset(url) {
  if (typeof url !== 'string' || !url.startsWith('/files/')) return false
  let relative
  try {
    relative = decodeURIComponent(url.slice('/files/'.length))
  } catch {
    return false
  }
  const source = path.resolve(assetRoot, relative)
  if (source !== assetRoot && !source.startsWith(assetRoot + path.sep)) return false
  if (!fs.existsSync(source) || !fs.statSync(source).isFile()) {
    missingFiles.add(relative)
    return false
  }
  const size = fs.statSync(source).size
  if (size > 25 * 1024 * 1024) oversizedFiles.push([relative, size])
  const target = path.join(filesDir, relative)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const previous = fs.existsSync(target) ? fs.statSync(target) : null
  if (!previous || previous.size !== size || previous.mtimeMs < fs.statSync(source).mtimeMs) {
    fs.copyFileSync(source, target)
  }
  copiedFiles++
  copiedBytes += size
  return true
}

// model3.json 里的 FileReferences 是相对模型目录的路径，清单没有逐项记录，
// 这里读原始 json 展开，否则线上 Live2D 会因为 moc/动作/表情缺失而加载失败。
function live2dReferences(settingsPath) {
  const urls = []
  let moc = ''
  try {
    const json = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
    const refs = json?.FileReferences || {}
    const dir = path.dirname(settingsPath)
    const add = (value) => {
      if (typeof value === 'string' && value) {
        const url = `/files/${path.relative(assetRoot, path.resolve(dir, value.replace(/\\/g, '/'))).split(path.sep).join('/')}`
        urls.push(url)
        return url
      }
      return ''
    }
    moc = add(refs.Moc)
    add(refs.Physics)
    for (const reference of refs.Textures || []) add(reference)
    for (const item of Object.values(refs.Motions || {})) {
      for (const entry of Array.isArray(item) ? item : [item]) add(typeof entry === 'string' ? entry : entry?.File)
    }
    for (const entry of refs.Expressions || []) add(typeof entry === 'string' ? entry : entry?.File)
    for (const item of Object.values(refs.Sound || {})) {
      for (const entry of Array.isArray(item) ? item : [item]) add(typeof entry === 'string' ? entry : entry?.File)
    }
  } catch (error) {
    console.log(`[cf] 读取 model3 失败：${path.relative(assetRoot, settingsPath)} — ${error.message}`)
  }
  return { urls, moc }
}

function relativeOf(url) {
  if (typeof url !== 'string' || !url.startsWith('/files/')) return ''
  try { return decodeURIComponent(url.slice('/files/'.length)) } catch { return '' }
}

const models = []
const skipped = []
for (const model of candidates) {
  const urls = []
  const core = []
  const push = (url, required = false) => {
    if (!url) return
    urls.push(url)
    if (required) core.push(url)
  }

  push(model.avatar)
  push(model.dialogueUrl)
  if (model.kind === 'live2d') {
    push(model.settingsUrl, true)
    for (const texture of model.textures || []) push(texture.url, true)
    const settingsAbs = path.resolve(assetRoot, relativeOf(model.settingsUrl))
    if (fs.existsSync(settingsAbs)) {
      const refs = live2dReferences(settingsAbs)
      for (const url of refs.urls) push(url)
      push(refs.moc, true)
    }
  } else {
    push(model.skeletonUrl, true)
    push(model.atlasUrl, true)
    for (const page of model.pages || []) push(page.url, true)
  }

  // 核心资源缺一个就整模型剔除，避免线上点开必报错。
  const broken = core.filter((url) => {
    const relative = relativeOf(url)
    if (!relative) return true
    const source = path.resolve(assetRoot, relative)
    return source !== assetRoot && !source.startsWith(assetRoot + path.sep) ? true : !fs.existsSync(source)
  })
  if (broken.length) {
    skipped.push([model.id, broken.length])
    continue
  }

  for (const url of new Set(urls)) copyAsset(url)
  models.push(model)
}

const backgrounds = []
const skipBackgrounds = String(process.env.GIRLWARS_SKIP_BACKGROUNDS || env.GIRLWARS_SKIP_BACKGROUNDS || '') === '1'
if (!skipBackgrounds) {
  for (const background of library.backgrounds || []) {
    if (!copyAsset(background.url)) continue
    backgrounds.push(background)
  }
}

fs.mkdirSync(distDir, { recursive: true })
fs.writeFileSync(
  path.join(distDir, 'models.json'),
  JSON.stringify({ models, backgrounds, nameCount: library.nameCount || 0 }),
)
if (fs.existsSync(releaseFile)) fs.copyFileSync(releaseFile, path.join(distDir, 'release.json'))

const hasRelease = fs.existsSync(path.join(distDir, 'release.json'))
fs.writeFileSync(
  path.join(distDir, '_headers'),
  [
    '/files/*',
    '  Cache-Control: public, max-age=86400',
    '',
    '/models.json',
    '  Cache-Control: no-cache',
    ...(hasRelease ? ['', '/release.json', '  Cache-Control: no-cache'] : []),
    '',
  ].join('\n'),
)

console.log(`[cf] 模型：${models.length} 个 / 背景：${backgrounds.length} 张 / 文件：${copiedFiles} 个 / ${(copiedBytes / 1048576).toFixed(1)} MB`)
if (skipped.length) {
  console.log(`[cf] 跳过 ${skipped.length} 个资源不完整的模型：${skipped.slice(0, 5).map(([id]) => id).join(', ')}`)
}
if (missingFiles.size) {
  console.log(`[cf] 可选文件缺失 ${missingFiles.size} 个（头像 / 台词 / 动作等）：${[...missingFiles].slice(0, 5).join(', ')}`)
}
if (oversizedFiles.length) {
  console.log(`[cf] 超过 Pages 单文件 25MB 限制的文件：${oversizedFiles.slice(0, 5).map(([file, size]) => `${file} (${(size / 1048576).toFixed(1)}MB)`).join(', ')}`)
}
