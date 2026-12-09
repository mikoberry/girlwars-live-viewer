// 普通角色立绘由三层 Spine 组成：Painting_<id>（人物）、_Back（背景）、_Front（前景）。
// 命名大小写不统一（Painting_ / painting_、_Back / _back），按文件名解析，不依赖 bundle 字段。
// 个别资源把别的前景色复制到别的目录，所以先按 id 归组，再优先取与人物同目录的版本。

function roleOf(model) {
  if (model?.kind !== 'spine' || model.category !== 'painting') return null
  const name = String(model.file || '').replace(/\.(skel|json)$/i, '')
  const match = /^painting_([a-z0-9]+)(?:_(back|front))?$/i.exec(name)
  if (!match) return null
  return { id: match[1].toLowerCase(), role: match[2] ? match[2].toLowerCase() : 'main' }
}

function buildGroups(allModels) {
  const groups = new Map()
  for (const item of allModels) {
    const info = roleOf(item)
    if (!info) continue
    const group = groups.get(info.id) || { main: null, back: null, fronts: [] }
    if (info.role === 'main' && !group.main) group.main = item
    if (info.role === 'back' && !group.back) group.back = item
    if (info.role === 'front' && !group.fronts.some((entry) => entry.file === item.file)) group.fronts.push(item)
    groups.set(info.id, group)
  }
  return groups
}

/**
 * 返回按绘制顺序排列的层：[背景, 人物, 前景]。
 * 没有配套层时返回 null；只有人物时不会启用合并开关。
 */
export function findPaintingLayers(model, allModels) {
  const parsed = roleOf(model)
  if (!parsed) return null

  const group = buildGroups(allModels).get(parsed.id)
  if (!group?.main) return null

  const sameFolder = (item) => !item || item.folder === group.main.folder
  const front = group.fronts.find(sameFolder) || group.fronts[0] || null
  const layers = [group.back, group.main, front].filter(Boolean)
  return layers.length > 1 ? layers : null
}

/**
 * 合并开关打开时，列表里要把背景/前景收进人物项。
 * 返回要隐藏的配套层 id 以及它们对应的人物 id。
 */
export function paintingListIndex(allModels) {
  const companionIds = new Set()
  const mainIdFor = new Map()
  const mergedBytes = new Map()
  for (const group of buildGroups(allModels).values()) {
    if (!group.main) continue
    for (const item of [group.back, ...group.fronts]) {
      if (!item) continue
      companionIds.add(item.id)
      mainIdFor.set(item.id, group.main.id)
      mergedBytes.set(group.main.id, (mergedBytes.get(group.main.id) || 0) + (item.bytes || 0))
    }
  }
  return { companionIds, mainIdFor, mergedBytes }
}
