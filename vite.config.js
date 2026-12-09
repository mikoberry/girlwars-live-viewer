import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { collectLibrary } from './scripts/scan-model-library.mjs'
import { hiddenCategories, readEnvFiles } from './scripts/publish-config.mjs'

const projectRoot = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_ASSET_DIR = 'model-library'
let assetRoot = path.resolve(projectRoot, DEFAULT_ASSET_DIR)
let libraryCache = null

function contentType(file) {
  const ext = path.extname(file).toLowerCase()
  if (ext === '.json' || ext === '.jsonl') return 'application/json; charset=utf-8'
  if (ext === '.bigd') return 'text/plain; charset=utf-8'
  if (ext === '.moc3' || ext === '.skel' || ext === '.physics3.json') return 'application/octet-stream'
  if (ext === '.atlas' || ext === '.txt') return 'text/plain; charset=utf-8'
  if (ext === '.png') return 'image/png'
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.mp3') return 'audio/mpeg'
  if (ext === '.wav') return 'audio/wav'
  return 'application/octet-stream'
}

// 4.4GB 资源不进 Vite 打包：dev/preview 都挂同一个中间件按需读盘。
// 静态 Pages 上则回落到构建时生成的 public/models.json + 已拷贝的资源文件。
function attach(server) {
  server.middlewares.use('/api/models', async (req, res, next) => {
    if (req.method !== 'GET') return next()
    try {
      if (!libraryCache) libraryCache = collectLibrary(assetRoot)
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.setHeader('Cache-Control', 'no-store')
      res.end(JSON.stringify(libraryCache))
    } catch (error) {
      res.statusCode = 500
      res.end(String(error?.message || error))
    }
  })

  server.middlewares.use('/files', async (req, res, next) => {
    if (req.method !== 'GET') return next()
    let relative
    try {
      relative = decodeURIComponent((req.url || '/').split('?')[0]).replace(/^\/+/, '')
    } catch {
      res.statusCode = 400
      return res.end('Bad Request')
    }
    const file = path.resolve(assetRoot, relative)
    if (file !== assetRoot && !file.startsWith(assetRoot + path.sep)) {
      res.statusCode = 403
      return res.end('Forbidden')
    }
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return next()
    res.setHeader('Content-Type', contentType(file))
    res.setHeader('Cache-Control', 'public, max-age=3600')
    fs.createReadStream(file).pipe(res)
  })
}

function assetApi() {
  return {
    name: 'girlwars-asset-api',
    configureServer: attach,
    configurePreviewServer: attach,
  }
}

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, projectRoot, '') }
  const configured = env.GIRLWARS_ASSET_DIR || process.env.GIRLWARS_ASSET_DIR
  assetRoot = configured ? path.resolve(projectRoot, configured) : path.resolve(projectRoot, DEFAULT_ASSET_DIR)
  const base = env.VITE_BASE || '/'
  // 和发布脚本同一份配置：本地 dev 也隐藏相同分类，避免线上/本地看到两套界面。
  const hidden = [...hiddenCategories(readEnvFiles(projectRoot))]
  console.log(
    fs.existsSync(assetRoot)
      ? `[girlwars-live-viewer] 资源目录：${assetRoot}`
      : `[girlwars-live-viewer] 未找到资源目录：${assetRoot}（用 GIRLWARS_ASSET_DIR 指定）`,
  )
  console.log(`[girlwars-live-viewer] 隐藏分类：${hidden.length ? hidden.join(', ') : '无（全部显示）'}`)
  return {
    base,
    define: { __HIDDEN_CATEGORIES__: JSON.stringify(hidden) },
    plugins: [react(), assetApi()],
    server: { port: 12131, strictPort: false },
    preview: { port: 12132, strictPort: false },
  }
})
