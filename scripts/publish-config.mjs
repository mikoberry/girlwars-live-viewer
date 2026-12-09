/**
 * 发布 / 展示的隐藏分类配置，dev 与 Cloudflare 发布共用同一份规则。
 *
 * GIRLWARS_HIDDEN_CATEGORIES 逗号分隔：kind（live2d）或 Spine category（battle、story）。
 * 默认隐藏 live2d,battle,story；要恢复某类就从列表里删掉它。
 * 旧的 GIRLWARS_EXCLUDE_LIVE2D 仍兼容：=0 从隐藏列表移除 live2d，=1 加回。
 */

import fs from 'node:fs'
import path from 'node:path'

export const DEFAULT_HIDDEN_CATEGORIES = ['live2d', 'battle', 'story']

export function readEnvFiles(projectRoot) {
  const read = (name) => {
    const file = path.join(projectRoot, name)
    if (!fs.existsSync(file)) return {}
    const values = {}
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const match = line.match(/^\s*(?:export\s+)?([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/)
      if (match) values[match[1]] = match[2].replace(/^["']|["']$/g, '')
    }
    return values
  }
  return { ...read('.env'), ...read('.env.local') }
}

export function hiddenCategories(env = {}, overrides = process.env) {
  const raw = overrides.GIRLWARS_HIDDEN_CATEGORIES ?? env.GIRLWARS_HIDDEN_CATEGORIES
  const values = raw === undefined
    ? DEFAULT_HIDDEN_CATEGORIES
    : String(raw).split(',').map((value) => value.trim()).filter(Boolean)
  const hidden = new Set(values)

  const legacy = overrides.GIRLWARS_EXCLUDE_LIVE2D ?? env.GIRLWARS_EXCLUDE_LIVE2D
  if (legacy !== undefined) {
    if (String(legacy) === '1') hidden.add('live2d')
    else hidden.delete('live2d')
  }
  return hidden
}

export function isHiddenModel(model, hidden) {
  return Boolean(model && (hidden.has(model.kind) || hidden.has(model.category)))
}
