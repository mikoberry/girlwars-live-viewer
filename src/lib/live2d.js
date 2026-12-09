// Live2D 运行时分两层：
//   1. Cubism Core（live2dcubismcore.min.js）是闭源的 wasm 构建产物，只能以全局
//      脚本的形式存在——必须先把 window.Live2DCubismCore 装上。
//   2. pixi-live2d-display 的 cubism4 构建在模块顶层就检查这个全局变量，缺失会
//      直接抛错，所以只能动态 import，不能写静态 import。
// 打包后的资源路径由 Vite 的 ?url 处理，GitHub Pages 的 base 也能正确带上前缀。

import coreUrl from '../vendor/live2dcubismcore.min.js?url'

let ready = null

function injectScript(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = src
    script.async = false
    script.onload = () => resolve()
    script.onerror = () => reject(new Error('Live2D Core 加载失败'))
    document.head.appendChild(script)
  })
}

export function loadLive2D() {
  if (ready) return ready
  ready = (async () => {
    if (!window.Live2DCubismCore) await injectScript(coreUrl)
    if (!window.Live2DCubismCore) throw new Error('Live2D Core 未就绪')
    const [PIXI, cubism] = await Promise.all([
      import('pixi.js'),
      import('pixi-live2d-display/cubism4'),
    ])
    // 手动驱动渲染，ticker 只用来满足库内部的引用
    cubism.Live2DModel.registerTicker(PIXI.Ticker)
    return { PIXI, ...cubism }
  })()
  return ready
}
