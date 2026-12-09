// 拖入本地文件夹后，把里面的 Live2D 资源变成可直接加载的模型清单。
// 资源不落盘：pixi-live2d-display 的 FileLoader 靠 File.webkitRelativePath 找到
// 相对 model3.json 的每个资源，所以我们把同一个 File 对象打上相对路径标签。
// 标签必须带唯一前缀——多个模型可能有同名资源（Textures/texture_00.png）。

const IMAGE_EXT = /\.(png|jpe?g|webp)$/i
const SETTINGS_EXT = /\.model3\.json$/i

function normalizePath(value) {
  return String(value || '').replace(/\\/g, '/').replace(/^\.\//, '')
}

function dirname(value) {
  const index = value.lastIndexOf('/')
  return index < 0 ? '' : value.slice(0, index)
}

function basename(value) {
  return value.slice(value.lastIndexOf('/') + 1)
}

function stem(value) {
  return value.replace(/\.[^.]+$/, '')
}

function prettify(value) {
  return String(value).replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
}

function readEntry(entry, prefix, output) {
  return new Promise((resolve) => {
    if (!entry) return resolve()
    if (entry.isFile) {
      entry.file(
        (file) => {
          output.push({ path: prefix ? `${prefix}/${entry.name}` : entry.name, file })
          resolve()
        },
        () => resolve(),
      )
      return
    }
    if (!entry.isDirectory) return resolve()
    const directory = prefix ? `${prefix}/${entry.name}` : entry.name
    const reader = entry.createReader()
    const readBatch = () => reader.readEntries(async (children) => {
      if (!children.length) return resolve()
      await Promise.all(children.map((child) => readEntry(child, directory, output)))
      readBatch()
    }, () => resolve())
    readBatch()
  })
}

/** 从 drop 事件或 <input webkitdirectory> 收集 { path, file }。 */
export async function collectDroppedFiles(dataTransfer) {
  const items = Array.from(dataTransfer?.items || [])
  const entries = items
    .map((item) => (typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null))
    .filter(Boolean)
  if (entries.length) {
    const output = []
    await Promise.all(entries.map((entry) => readEntry(entry, '', output)))
    if (output.length) return output
  }
  return Array.from(dataTransfer?.files || [])
    .filter((file) => !file.name.includes('.') || IMAGE_EXT.test(file.name) || SETTINGS_EXT.test(file.name) || /\.(moc3|json)$/i.test(file.name))
    .map((file) => ({ path: normalizePath(file.webkitRelativePath || file.name), file }))
}

function tagPath(file, relative) {
  try {
    Object.defineProperty(file, 'webkitRelativePath', { value: relative, configurable: true })
  } catch {
    // 少数环境把 File 设为不可扩展，退化成“按文件名匹配”，能加载就继续
  }
  return file
}

function readMocVersionFromBuffer(buffer) {
  if (!buffer || buffer.byteLength < 8) return ''
  const head = new Uint8Array(buffer, 0, 8)
  if (String.fromCharCode(head[0], head[1], head[2], head[3]) !== 'MOC3') return ''
  const version = head[4] | (head[5] << 8) | (head[6] << 16) | (head[7] << 24)
  return { 1: '3.0', 2: '3.3', 3: '4.0', 4: '4.2', 5: '5.0' }[version] || ''
}

function probeImageSize(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file)
    const image = new Image()
    image.onload = () => {
      resolve({ width: image.naturalWidth, height: image.naturalHeight })
      URL.revokeObjectURL(url)
    }
    image.onerror = () => {
      resolve(null)
      URL.revokeObjectURL(url)
    }
    image.src = url
  })
}

export async function buildLocalLibrary(entries, { group = '拖入' } = {}) {
  const files = entries.map(({ path, file }) => ({ path: normalizePath(path), file }))
  const byDir = new Map()
  for (const item of files) {
    const dir = dirname(item.path)
    if (!byDir.has(dir)) byDir.set(dir, [])
    byDir.get(dir).push(item)
  }

  const usedImages = new Set()
  const models = []
  let counter = 0

  for (const [dir, dirFiles] of byDir) {
    const settingsFile = dirFiles.find((item) => SETTINGS_EXT.test(item.path))
    if (!settingsFile) continue
    let json
    try {
      json = JSON.parse(await settingsFile.file.text())
    } catch {
      continue
    }
    const refs = json?.FileReferences || {}
    const issues = []

    // 同一目录下的所有文件（含子目录）都归这个模型，按相对 model3.json 的路径打标
    const folderPrefix = `${dir ? `${dir}/` : ''}`
    const owned = files.filter((item) => item.path.startsWith(folderPrefix))
    const prefix = `local${counter++}/`
    const tagged = owned.map((item) => tagPath(item.file, prefix + item.path.slice(folderPrefix.length)))

    const mocItem = refs.Moc ? owned.find((item) => item.path === `${folderPrefix}${normalizePath(refs.Moc)}`) : null
    let mocVersion = ''
    if (mocItem) {
      mocVersion = readMocVersionFromBuffer(await mocItem.file.slice(0, 8).arrayBuffer())
    } else {
      issues.push(`moc3 缺失：${refs.Moc || '未声明'}`)
    }

    const textures = []
    for (const reference of refs.Textures || []) {
      const target = `${folderPrefix}${normalizePath(reference)}`
      const item = owned.find((entry) => entry.path.toLowerCase() === target.toLowerCase())
      if (!item) {
        issues.push(`贴图缺失：${reference}`)
        continue
      }
      usedImages.add(item.path)
      const size = await probeImageSize(item.file)
      textures.push({
        file: basename(item.path),
        source: item.path,
        width: size?.width || 0,
        height: size?.height || 0,
      })
    }
    if (!textures.length) issues.push('没有可用贴图')

    const motionGroups = []
    let motionTotal = 0
    for (const [name, list] of Object.entries(refs.Motions || {})) {
      const entriesOfGroup = (Array.isArray(list) ? list : [list]).filter(Boolean)
      motionGroups.push({ name, count: entriesOfGroup.length })
      motionTotal += entriesOfGroup.length
    }

    const expressions = (refs.Expressions || []).map((item) => ({
      name: item?.Name || stem(basename(String(item?.File || ''))),
      file: item?.File || '',
    }))

    models.push({
      id: `local:${settingsFile.path}`,
      name: prettify(basename(settingsFile.path).replace(/\.model3\.json$/i, '')),
      file: basename(settingsFile.path),
      group,
      folder: dir || '(拖入根目录)',
      mocVersion,
      textures,
      textureCount: textures.length,
      motionGroups,
      motionTotal,
      expressions,
      hasPhysics: Boolean(refs.Physics),
      hitAreas: Array.isArray(json?.HitAreas) ? json.HitAreas.length : 0,
      issues,
      local: true,
      files: tagged,
    })
  }

  const backgrounds = []
  for (const item of files) {
    if (!IMAGE_EXT.test(item.path) || usedImages.has(item.path)) continue
    const url = URL.createObjectURL(item.file)
    const size = await probeImageSize(item.file)
    backgrounds.push({
      id: `local-bg:${item.path}`,
      name: prettify(stem(basename(item.path))),
      file: basename(item.path),
      group,
      url,
      width: size?.width || 0,
      height: size?.height || 0,
      local: true,
      objectUrl: true,
    })
  }

  models.sort((a, b) => a.id.localeCompare(b.id))
  backgrounds.sort((a, b) => a.id.localeCompare(b.id))
  return { models, backgrounds }
}
