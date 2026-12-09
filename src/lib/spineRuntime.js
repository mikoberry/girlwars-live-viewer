// Girlwars 的 .skel 是 Spine 4.0.19~4.0.64 二进制，4.1/4.2 runtime 的附件
// 编码不同（4.0 用「名字 + 类型字节」，4.1 起改成 flags 位域），实测 4.1 只能
// 解析 2025 个文件里的 4 个。这里内置官方 4.0 WebGL IIFE 构建，避免版本错配。

import runtimeUrl from '../vendor/spine-webgl-4.0.js?url'

let ready = null

export function loadSpineRuntime() {
  if (ready) return ready
  ready = new Promise((resolve, reject) => {
    if (window.spine) return resolve(window.spine)
    const script = document.createElement('script')
    script.src = runtimeUrl
    script.async = false
    script.onload = () => {
      if (!window.spine) return reject(new Error('Spine 4.0 运行时未就绪'))
      resolve(window.spine)
    }
    script.onerror = () => reject(new Error('Spine 4.0 运行时加载失败'))
    document.head.appendChild(script)
  })
  return ready
}

export function spineRuntime() {
  return window.spine || null
}

export function updatePose(runtime, skeleton, delta = 0, { reset = false } = {}) {
  if (typeof skeleton.update === 'function') skeleton.update(delta)
  // 4.0 没有物理时钟参数；reset 只是调用方的语义标记。
  skeleton.updateWorldTransform()
}
