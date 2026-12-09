// 单个 Spine 4.0 模型的加载：atlas + 贴图页 + .skel 二进制。
// 4.0 与 4.1 的 SkeletonBinary 附件格式不同，必须配 src/vendor/spine-webgl-4.0.js。

import { atlasPageNames, normalizeAtlasPath, rescaleAtlasText } from './atlas.js'
import { spineRuntime, updatePose } from './spineRuntime.js'

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error(`贴图加载失败：${url}`))
    image.src = url
  })
}

// 贴图按直通 alpha 解码，但 GLTexture 上传前由 SpineViewer 统一设置
// UNPACK_PREMULTIPLY_ALPHA_WEBGL=true，GPU 里已经是预乘数据。因此渲染端
// 必须固定走 pma=true，不能按 PNG 像素特征再判回 pma=false。
// 之前按 PNG 半透明像素判成 pma=false，Screen/Additive 特效拿到未预乘 RGB，
// 睡眠立绘（100604/100804/101004 等）会叠出白色/彩虹色块。

async function fetchBuffer(url, expectedBytes) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`资源读取失败（${response.status}）：${url}`)
  const buffer = await response.arrayBuffer()
  if (expectedBytes && buffer.byteLength !== expectedBytes) {
    throw new Error(`文件大小不匹配：${url}（清单 ${expectedBytes}，实际 ${buffer.byteLength}）`)
  }
  return buffer
}

export async function loadSpineModel(gl, model) {
  const runtime = spineRuntime()
  if (!runtime) throw new Error('Spine 运行时尚未加载')

  const atlasText = new TextDecoder().decode(await fetchBuffer(model.atlasUrl))
  const atlasUrl = new URL(model.atlasUrl, window.location.href)
  const manifestPages = new Map((model.pages || [])
    .map((page) => [normalizeAtlasPath(page.name || page.file), page.url]))
  const imageUrlFor = (name) => manifestPages.get(name) || new URL(name, atlasUrl).href
  const pageNames = atlasPageNames(atlasText)
  const images = new Map(await Promise.all(pageNames.map(async (name) => [
    name,
    await loadImage(imageUrlFor(name)),
  ])))
  const imageSizes = new Map(Array.from(images, ([name, image]) => [
    name,
    { width: image.naturalWidth, height: image.naturalHeight },
  ]))
  const resolvedAtlasText = rescaleAtlasText(atlasText, imageSizes)

  const atlas = new runtime.TextureAtlas(resolvedAtlasText)
  await Promise.all(atlas.pages.map(async (page) => {
    const name = normalizeAtlasPath(page.name)
    const image = images.get(name) || await loadImage(imageUrlFor(name))
    page.setTexture(new runtime.GLTexture(gl, image))
  }))

  const skeletonBytes = await fetchBuffer(model.skeletonUrl)
  const loader = new runtime.AtlasAttachmentLoader(atlas)
  let skeletonData
  if (skeletonBytes[0] === 0x7b) {
    skeletonData = new runtime.SkeletonJson(loader).readSkeletonData(JSON.parse(new TextDecoder().decode(skeletonBytes)))
  } else {
    skeletonData = new runtime.SkeletonBinary(loader).readSkeletonData(new Uint8Array(skeletonBytes))
  }

  const skeleton = new runtime.Skeleton(skeletonData)
  const stateData = new runtime.AnimationStateData(skeletonData)
  stateData.defaultMix = 0.2
  const state = new runtime.AnimationState(stateData)
  const names = skeletonData.animations.map((animation) => animation.name)
  skeleton.setToSetupPose()
  updatePose(runtime, skeleton, 0, { reset: true })

  // 上传时已预乘，固定 pma=true；详见文件头部说明。
  const pma = true
  const bounds = {
    x: skeletonData.x || 0,
    y: skeletonData.y || 0,
    width: skeletonData.width || 0,
    height: skeletonData.height || 0,
  }
  // 所有图层默认全部显示。effect 染色、bgb 水蒸气/烟雾转场、sun 光影等
  // 都是游戏动画本身的特效（水蒸气、烟雾、光照），不是渲染缺陷，不能藏掉。
  const hiddenByDefault = []
  return { atlas, skeleton, state, stateData, names, pma, bounds, hiddenByDefault, runtime }
}
