/**
 * Cloudflare Pages 增量发布辅助：查询线上状态、计算下一批要发布的模型 id。
 *
 *   node scripts/deploy-cf.mjs status
 *   node scripts/deploy-cf.mjs next [数量]
 *
 * Cloudflare Pages 每次部署都是整站替换。「增量」不是只传新文件，而是
 * 「线上已有 id + 本批新增 id」一起重新构建部署。线上 models.json 是
 * 已发布清单的唯一权威来源；本地清单做差集得到待发布列表。
 *
 * next 把最终 id 数组写入 .deploy-ids.json，由 build-cf.mjs 读取，
 * 只打包清单里的模型。版本信息写 .deploy-release.json，构建时进 dist。
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { hiddenCategories, isHiddenModel, readEnvFiles } from './publish-config.mjs'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const IDS_FILE = path.join(projectRoot, '.deploy-ids.json')
const RELEASE_FILE = path.join(projectRoot, '.deploy-release.json')
const MANIFEST_FILE = path.join(projectRoot, 'public', 'models.json')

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
const SITE = (process.env.GIRLWARS_SITE_URL || env.GIRLWARS_SITE_URL || 'https://girlwars-live-viewer.pages.dev').replace(/\/$/, '')
// 隐藏分类不进入发布候选：差集和版本 changelog 都不会带上它们。
// 配置在 .env 的 GIRLWARS_HIDDEN_CATEGORIES（默认 live2d,battle,story）。
const HIDDEN = hiddenCategories(env)

function versionStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`
}

function localModels() {
  if (!fs.existsSync(MANIFEST_FILE)) {
    throw new Error(`缺少 ${path.relative(projectRoot, MANIFEST_FILE)}，先跑 npm run model:list`)
  }
  let data
  try {
    data = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8'))
  } catch (error) {
    throw new Error(`本地清单解析失败：${error.message}`)
  }
  const models = Array.isArray(data?.models) ? data.models : []
  return models.filter((model) => !isHiddenModel(model, HIDDEN))
}

async function remoteModels() {
  let response
  try {
    response = await fetch(`${SITE}/models.json`, { headers: { 'Cache-Control': 'no-cache' } })
  } catch (error) {
    throw new Error(`连不上 ${SITE}：${error.message}`)
  }
  // 站点刚建好还没首次部署时 Cloudflare 返回 522，和 404 一样视为空清单；
  // 其他错误不能吞掉，否则会把网络故障误判成「全量待发布」。
  if (response.status === 404 || response.status === 522) return []
  if (!response.ok) throw new Error(`线上清单返回 HTTP ${response.status}`)
  const data = await response.json()
  return Array.isArray(data?.models) ? data.models : []
}

async function remoteRelease() {
  try {
    const response = await fetch(`${SITE}/release.json`, { headers: { 'Cache-Control': 'no-cache' } })
    if (!response.ok) return null
    if (!(response.headers.get('content-type') || '').includes('json')) return null
    const data = await response.json()
    return data && typeof data === 'object' ? data : null
  } catch {
    return null
  }
}

function formatBytes(value) {
  if (!Number.isFinite(value) || value <= 0) return '0 B'
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / 1024 / 1024).toFixed(1)} MB`
}

function bytesOf(models) {
  return models.reduce((sum, model) => sum + (model.bytes || 0), 0)
}

function diff(local, remote) {
  const remoteIds = new Set(remote.map((model) => model.id))
  return {
    remoteIds,
    pending: local.filter((model) => !remoteIds.has(model.id)),
    stale: [...remoteIds].filter((id) => !local.some((model) => model.id === id)),
  }
}

async function status() {
  const [remote, releaseData] = await Promise.all([remoteModels(), remoteRelease()])
  const local = localModels()
  const { pending, stale } = diff(local, remote)

  console.log(`站点        ${SITE}`)
  console.log(`隐藏分类    ${HIDDEN.size ? [...HIDDEN].join(', ') : '无（全部发布）'}`)
  console.log(`线上版本    ${releaseData?.version || '（未发布 / 无版本信息）'}`)
  console.log(`线上模型    ${remote.length} 个 / ${formatBytes(bytesOf(remote))}`)
  console.log(`本地候选    ${local.length} 个 / ${formatBytes(bytesOf(local))}`)
  console.log(`待发布      ${pending.length} 个 / ${formatBytes(bytesOf(pending))}`)
  if (pending.length) {
    const preview = pending.slice(0, 5).map((model) => model.id).join(', ')
    console.log(`下一批      ${preview}${pending.length > 5 ? ' …' : ''}`)
  }
  if (stale.length) console.log(`本地缺失    ${stale.length} 个线上模型在本地找不到，下次发布会被移除`)
}

async function next(count) {
  const size = Math.max(1, Number(count) || 30)
  const [remote, releaseData] = await Promise.all([remoteModels(), remoteRelease()])
  const local = localModels()
  const { remoteIds, pending } = diff(local, remote)

  if (!pending.length) {
    // 没有增量：版本沿用线上，不覆盖、不追加 changelog。
    // 仍写一份本地 release，让构建产物和线上一致。
    // 清单也重写一遍：排除 Live2D 之类的开关变化不该留下旧的 id 集合。
    fs.writeFileSync(IDS_FILE, `${JSON.stringify(local.map((model) => model.id))}\n`)
    if (releaseData) {
      fs.writeFileSync(RELEASE_FILE, `${JSON.stringify(releaseData, null, 2)}\n`)
      console.log(`没有待发布模型，线上已是最新。版本保持 ${releaseData.version || '未知'}。`)
    } else {
      console.log('没有待发布模型，线上已是最新（线上暂无版本信息）。')
    }
    console.log(`清单写入    ${path.relative(projectRoot, IDS_FILE)}（${local.length} 个 id）`)
    return
  }

  const batch = pending.slice(0, size)
  const keep = new Set([...remoteIds, ...batch.map((model) => model.id)])
  // 只保留本地仍存在的 id，避免清单里出现打包不到的资源
  const ids = local.filter((model) => keep.has(model.id)).map((model) => model.id)
  fs.writeFileSync(IDS_FILE, `${JSON.stringify(ids)}\n`)

  const now = new Date()
  const version = versionStamp(now)
  const previousLog = Array.isArray(releaseData?.changelog) ? releaseData.changelog : []
  const release = {
    version,
    releasedAt: now.toISOString(),
    newIds: batch.map((model) => model.id),
    changelog: [
      ...previousLog,
      {
        version,
        date: now.toISOString(),
        added: batch.length,
        ids: batch.map((model) => model.id),
      },
    ],
  }
  fs.writeFileSync(RELEASE_FILE, `${JSON.stringify(release, null, 2)}\n`)

  console.log(`本批新增    ${batch.length} 个 / ${formatBytes(bytesOf(batch))}`)
  console.log(`发布后共    ${ids.length} 个`)
  for (const model of batch) console.log(`  + ${model.id}`)
  console.log(`版本号      ${version}`)
  console.log(`清单写入    ${path.relative(projectRoot, IDS_FILE)}`)
  console.log(`版本写入    ${path.relative(projectRoot, RELEASE_FILE)}`)
}

const command = process.argv[2]
if (command === 'status') {
  await status()
} else if (command === 'next') {
  await next(process.argv[3])
} else {
  console.log('用法：node scripts/deploy-cf.mjs status|next [数量]')
  process.exitCode = 1
}
