// 构建期清单生成：把本地解包目录扫成 public/models.json，供静态托管使用。
// dev/preview 下 vite.config.js 的 /api/models 走同一份扫描逻辑，两边结果一致。

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { collectLibrary, DEFAULT_ASSET_DIR } from './scan-model-library.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function readEnvFile(name) {
  const file = path.join(rootDir, name)
  if (!fs.existsSync(file)) return {}
  const values = {}
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/)
    if (match) values[match[1]] = match[2].replace(/^["']|["']$/g, '')
  }
  return values
}

const env = { ...readEnvFile('.env'), ...readEnvFile('.env.local') }
const configured = process.env.GIRLWARS_ASSET_DIR || env.GIRLWARS_ASSET_DIR
const assetDir = configured ? path.resolve(rootDir, configured) : path.resolve(rootDir, DEFAULT_ASSET_DIR)
const library = collectLibrary(assetDir)
const out = path.join(rootDir, 'public', 'models.json')
fs.mkdirSync(path.dirname(out), { recursive: true })
fs.writeFileSync(out, JSON.stringify(library))

const live2d = library.models.filter((item) => item.kind === 'live2d').length
console.log(
  `${assetDir}\n${live2d} 个 Live2D · ${library.models.length - live2d} 个 Spine · ` +
  `${library.backgrounds.length} 张背景 · ${library.nameCount} 个角色名\n写入 ${out}`,
)
