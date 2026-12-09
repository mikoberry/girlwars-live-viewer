import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { t, useLang } from '../i18n/index.js'
import { computeFrameRect, EXPORT_HEIGHT, EXPORT_WIDTH } from '../lib/framing.js'
import { loadLive2D } from '../lib/live2d.js'
import BackgroundLayer from './BackgroundLayer.jsx'
import FramingOverlay from './FramingOverlay.jsx'
import PlaybackControls from './PlaybackControls.jsx'

const ZOOM_MIN = 10
const ZOOM_MAX = 2000
const ZOOM_STEP = 5
// 取景时留一点余量，模型不会贴到框边
const FIT_PADDING = 0.96

function clampZoom(value) {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value))
}

function motionLabel(file) {
  const name = String(file || '').split(/[\\/]/).pop() || ''
  return name.replace(/\.motion3\.json$/i, '') || name
}

/** 取模型所有网格顶点在模型局部坐标系里的包围盒，用于"刚好塞进取景框"的取景。 */
function drawableBounds(internal) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let found = 0
  let count = 0
  try {
    count = internal.getDrawableIDs().length
  } catch {
    count = 0
  }
  for (let index = 0; index < count; index++) {
    let vertices
    try {
      vertices = internal.getDrawableVertices(index)
    } catch {
      continue
    }
    if (!vertices || vertices.length < 2) continue
    for (let i = 0; i < vertices.length; i += 2) {
      const x = vertices[i]
      const y = vertices[i + 1]
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    found++
  }
  if (!found || !Number.isFinite(minX) || maxX - minX <= 0) return null
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
}

/** 把 mo3 的 canvas 尺寸和实际画面比一下，画布留白太多就用网格包围盒。 */
function pickBounds(internal) {
  const canvasBox = { x: 0, y: 0, w: internal.width, h: internal.height }
  const tight = drawableBounds(internal)
  if (!tight || !canvasBox.w) return canvasBox
  const ratio = Math.max(canvasBox.w / Math.max(tight.w, 1), canvasBox.h / Math.max(tight.h, 1))
  return ratio > 1.6 ? tight : canvasBox
}

const Live2DViewer = forwardRef(function Live2DViewer(
  { model, background, backgroundTransform, showFrame = true, frameOnly = false },
  ref,
) {
  useLang()
  const rootRef = useRef(null)
  const canvasRef = useRef(null)
  const appRef = useRef(null)
  const l2dRef = useRef(null)
  const internalRef = useRef(null)
  const boundsRef = useRef(null)
  const fitRef = useRef(null)
  const viewRef = useRef({ zoom: 100, dx: 0, dy: 0 })
  const exportingRef = useRef(false)
  const playingRef = useRef(true)
  const speedRef = useRef(1)
  const hiddenRef = useRef(new Set())
  const durationRef = useRef(0)
  const durationCacheRef = useRef(new Map())
  const motionRef = useRef({ group: '', index: 0, label: '' })
  // 手动点选的动作必须能打断正在播放的动作；库默认的 NORMAL 优先级会被同级动作拒绝。
  const forcePriorityRef = useRef(3)
  const idlePriorityRef = useRef(1)
  // 用户选中的动作要循环播放：库默认在动作播完后随机挑一个 idle 顶上。
  const loopMotionRef = useRef(null)
  const fadeBackupRef = useRef([])
  const exportRandomBackupRef = useRef(null)
  const selfAnimatedRef = useRef(false)
  const breathBackupRef = useRef(null)
  const focusBackupRef = useRef(null)
  const physicsBackupRef = useRef(null)
  const progressFillRef = useRef(null)
  const progressTimeRef = useRef(null)
  const rafRef = useRef(0)
  const lastRef = useRef(0)
  const loopRef = useRef(null)

  const [groups, setGroups] = useState([])
  const [activeGroup, setActiveGroup] = useState('')
  const [current, setCurrent] = useState({ group: '', index: -1, label: '' })
  const [expressions, setExpressions] = useState([])
  const [activeExpression, setActiveExpression] = useState(-1)
  const [parts, setParts] = useState([])
  const [hidden, setHidden] = useState([])
  const [partsOpen, setPartsOpen] = useState(false)
  const [partQuery, setPartQuery] = useState('')
  const [motionQuery, setMotionQuery] = useState('')
  const [playing, setPlaying] = useState(true)
  const [speed, setSpeed] = useState(1)
  const [zoom, setZoom] = useState(100)
  const [status, setStatus] = useState('加载中…')
  const [error, setError] = useState('')

  useEffect(() => { playingRef.current = playing }, [playing])
  useEffect(() => { speedRef.current = speed }, [speed])

  useImperativeHandle(ref, () => ({
    kind: 'live2d',
    getCanvas: () => canvasRef.current,
    getDuration: () => durationRef.current || 0,
    getName: () => motionRef.current.label || '',
    prepare: (size) => prepareExport(size),
    step: (dt) => stepExport(dt),
    finish: () => finishExport(),
  }), [])

  // 导出时的"画框"就是整块画布：预览里虚线框圈住的内容原样铺满输出画面。
  function activeFrame(width, height) {
    return exportingRef.current
      ? { x: 0, y: 0, w: width, h: height }
      : computeFrameRect(width, height)
  }

  function computeFit() {
    const internal = internalRef.current
    const canvas = canvasRef.current
    if (!internal || !canvas) return null
    const frame = activeFrame(canvas.width, canvas.height)
    const box = boundsRef.current || { x: 0, y: 0, w: internal.width, h: internal.height }
    if (!box.w || !box.h) return null
    const scale = Math.min(frame.w / box.w, frame.h / box.h) * FIT_PADDING
    return {
      scale,
      frame,
      cx: frame.x + frame.w / 2 - (box.x + box.w / 2) * scale,
      cy: frame.y + frame.h / 2 - (box.y + box.h / 2) * scale,
    }
  }

  function applyView() {
    const model = l2dRef.current
    const fit = fitRef.current
    if (!model || !fit) return
    const view = viewRef.current
    model.scale.set(fit.scale * (view.zoom / 100))
    model.position.set(fit.cx + view.dx * fit.frame.w, fit.cy + view.dy * fit.frame.h)
  }

  function refit() {
    fitRef.current = computeFit()
    applyView()
  }

  function zoomTo(next, anchor = null) {
    const model = l2dRef.current
    if (!model) return
    const target = clampZoom(next)
    if (anchor) {
      const scale0 = model.scale.x
      const localX = (anchor.x - model.x) / scale0
      const localY = (anchor.y - model.y) / scale0
      viewRef.current.zoom = target
      viewRef.current.dx = 0
      viewRef.current.dy = 0
      fitRef.current = computeFit()
      applyView()
      const scale1 = model.scale.x
      // 先把锚点摆回原位，再把位移换算回相对取景框的比例
      const fit = fitRef.current
      viewRef.current.dx = (anchor.x - localX * scale1 - fit.cx) / fit.frame.w
      viewRef.current.dy = (anchor.y - localY * scale1 - fit.cy) / fit.frame.h
      applyView()
    } else {
      viewRef.current.zoom = target
      applyView()
    }
    setZoom(Math.round(target))
  }

  function resetView() {
    viewRef.current = { zoom: 100, dx: 0, dy: 0 }
    fitRef.current = computeFit()
    applyView()
    setZoom(100)
  }

  function prepareExport(size = {}) {
    const app = appRef.current
    const canvas = canvasRef.current
    if (!app || !canvas) return
    const { width = EXPORT_WIDTH, height = EXPORT_HEIGHT } = size
    exportingRef.current = true
    app.ticker.stop()
    canvas.width = width
    canvas.height = height
    app.renderer.resize(width, height)
    fitRef.current = computeFit()
    applyView()

    // 库的动作带 0.5s fadeIn/fadeOut，单轮导出会在结尾淡出到静止再淡入，
    // 造成"最后一段不动 + 头尾姿态不一致"。导出期间关闭 fade，循环点才连续。
    const mm = internalRef.current?.motionManager
    fadeBackupRef.current = []
    if (mm?.motionGroups) {
      for (const list of Object.values(mm.motionGroups)) {
        for (const motion of list || []) {
          if (!motion) continue
          fadeBackupRef.current.push([motion, motion._fadeInSeconds, motion._fadeOutSeconds])
          motion.setFadeInTime?.(0)
          motion.setFadeOutTime?.(0)
        }
      }
    }

    // 库默认从当前播放位置接着跑，且循环靠 async startMotion 重启，
    // 导出时会跨过动作结尾出现"淡出→空窗→淡入"的静止段。
    // 同步把选中动作拉回 0 点，导出期间禁用自动切换，单轮正好覆盖动作全长。
    if (mm?.queueManager) {
      const pick = loopMotionRef.current || motionRef.current
      const motion = mm.motionGroups?.[pick?.group]?.[pick?.index]
      exportRandomBackupRef.current = mm.startRandomMotion
      mm.startRandomMotion = () => false
      if (motion) {
        mm.queueManager.stopAllMotions()
        mm.state.setCurrent(pick.group, pick.index, forcePriorityRef.current)
        mm.playing = true
        mm.queueManager.startMotion(motion, false, mm.queueManager._userTimeSeconds)
      }
    }
  }

  function stepExport(dtMs) {
    const model = l2dRef.current
    const app = appRef.current
    if (!model || !app) return
    model.update(dtMs)
    app.renderer.render(app.stage)
  }

  function finishExport() {
    for (const [motion, fadeIn, fadeOut] of fadeBackupRef.current || []) {
      motion.setFadeInTime?.(fadeIn)
      motion.setFadeOutTime?.(fadeOut)
    }
    fadeBackupRef.current = []
    const mm = internalRef.current?.motionManager
    if (mm && exportRandomBackupRef.current) {
      mm.startRandomMotion = exportRandomBackupRef.current
      exportRandomBackupRef.current = null
    }
    exportingRef.current = false
    resize()
    lastRef.current = performance.now()
    if (loopRef.current) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = requestAnimationFrame(loopRef.current)
    }
  }

  function resize() {
    const app = appRef.current
    const canvas = canvasRef.current
    const root = rootRef.current
    if (!app || !canvas || !root || exportingRef.current) return
    const rect = root.getBoundingClientRect()
    const ratio = Math.min(window.devicePixelRatio || 1, 2)
    const width = Math.max(1, Math.round(rect.width * ratio))
    const height = Math.max(1, Math.round(rect.height * ratio))
    if (canvas.width === width && canvas.height === height) return
    canvas.width = width
    canvas.height = height
    app.renderer.resize(width, height)
    refit()
  }

  useEffect(() => {
    let disposed = false
    let observer = null
    let cleanup = () => {}
    let restoreRandomMotion = () => {}
    loopMotionRef.current = null
    lastRef.current = performance.now()

    setError('')
    setStatus(t('viewer.loading'))
    setGroups([])
    setCurrent({ group: '', index: -1, label: '' })
    setExpressions([])
    setActiveExpression(-1)
    setParts([])
    setHidden([])
    setPartQuery('')
    setMotionQuery('')
    hiddenRef.current = new Set()
    viewRef.current = { zoom: 100, dx: 0, dy: 0 }
    setZoom(100)
    durationRef.current = 0
    durationCacheRef.current = new Map()
    motionRef.current = { group: '', index: 0, label: '' }
    boundsRef.current = null
    fitRef.current = null

    ;(async () => {
      try {
        const { PIXI, Live2DModel, MotionPriority } = await loadLive2D()
        forcePriorityRef.current = MotionPriority.FORCE
        idlePriorityRef.current = MotionPriority.IDLE
        if (disposed) return
        const canvas = canvasRef.current
        const app = new PIXI.Application({
          view: canvas,
          width: 1,
          height: 1,
          backgroundAlpha: 0,
          antialias: true,
          preserveDrawingBuffer: true,
          resolution: 1,
          autoDensity: false,
          powerPreference: 'high-performance',
        })
        app.ticker.stop()
        appRef.current = app

        const l2d = model.files?.length
          ? await Live2DModel.from(model.files, { autoInteract: false, autoUpdate: false, motionPreload: 'ALL' })
          : await Live2DModel.from(model.settingsUrl, { autoInteract: false, autoUpdate: false, motionPreload: 'ALL' })
        if (disposed) {
          l2d.destroy({ texture: true })
          app.destroy(false, { children: true })
          return
        }

    l2dRef.current = l2d
    internalRef.current = l2d.internalModel
    app.stage.addChild(l2d)

        const internal = l2d.internalModel
        // 初始加载时若首个动作是自带循环的动画，同步应用冻结策略
        if (/idle_cycle4s/i.test(String(internal.motionManager?.definitions?.Idle?.[0]?.File || ''))) {
          setSelfAnimated(true)
        }
        internal.on('beforeModelUpdate', () => {
          const hiddenSet = hiddenRef.current
          if (!hiddenSet.size) return
          const core = internal.coreModel
          for (const index of hiddenSet) core.setPartOpacityByIndex(index, 0)
        })

        // 库在每次动作播完后都会自动随机挑一个 idle 动作顶上，
        // 用户明确选过动作时把这次"请求 idle"换成重播选中的动作，实现循环播放。
        const motionManager = internal.motionManager
        if (motionManager) {
          const originalStartRandom = motionManager.startRandomMotion.bind(motionManager)
          motionManager.startRandomMotion = (group, priority) => {
            const selected = loopMotionRef.current
            if (selected && group === motionManager.groups.idle && priority === idlePriorityRef.current) {
              return motionManager.startMotion(selected.group, selected.index, forcePriorityRef.current)
            }
            return originalStartRandom(group, priority)
          }
          restoreRandomMotion = () => { motionManager.startRandomMotion = originalStartRandom }
        }

        // 部件列表直接读 moc3 里的 parts，索引就是 setPartOpacityByIndex 的入参
        const core = internal.coreModel
        const partIds = Array.from(core.getModel().parts?.ids || [])
        setParts(partIds.map((id, index) => ({ id, index })))

        const definitions = internal.motionManager?.definitions || {}
        const groupList = Object.keys(definitions)
          .map((name) => ({
            name,
            motions: (definitions[name] || []).map((def, index) => ({
              index,
              file: def?.File || '',
              label: motionLabel(def?.File),
            })),
          }))
          .filter((group) => group.motions.length)
    setGroups(groupList)
    const idle = groupList.find((group) => /idle/i.test(group.name)) || groupList[0]
        setActiveGroup(idle?.name || '')

        const expressionDefs = internal.motionManager?.expressionManager?.definitions || []
        setExpressions(expressionDefs.map((def, index) => ({
          index,
          name: def?.Name || motionLabel(def?.File),
        })))

        resize()
        if (!fitRef.current) {
          // 首帧前先按画布尺寸估一个取景，避免第一帧模型飞出画面
          fitRef.current = {
            scale: Math.min(canvas.width / Math.max(internal.width, 1), canvas.height / Math.max(internal.height, 1)),
            frame: activeFrame(canvas.width, canvas.height),
            cx: canvas.width / 2,
            cy: canvas.height / 2,
          }
          applyView()
        }

        // 先渲染一帧，网格顶点才有效，之后再用真实包围盒取景
        l2d.update(16)
        app.renderer.render(app.stage)
        boundsRef.current = pickBounds(internal)
        refit()
        setStatus('')

        // 默认选中首个 idle 并循环：否则库在它播完后会随机切到别的 idle（可能时长不同），
        // 导致界面标签、进度条、导出动作三者不一致。
        if (idle?.motions?.length) playMotion(idle.name, idle.motions[0].index, idle.motions[0].label, true)

        observer = new ResizeObserver(() => resize())
        observer.observe(rootRef.current)

        const tick = (now) => {
          if (exportingRef.current) return
          const elapsed = Math.min(now - lastRef.current, 100)
          lastRef.current = now
          if (playingRef.current) l2d.update(elapsed * speedRef.current)
          app.renderer.render(app.stage)
          updateProgress()
          rafRef.current = requestAnimationFrame(tick)
        }
        loopRef.current = tick
        rafRef.current = requestAnimationFrame(tick)

        const onWheel = (event) => {
          if (exportingRef.current) return
          event.preventDefault()
          const rect = canvas.getBoundingClientRect()
          const anchor = {
            x: (event.clientX - rect.left) * canvas.width / Math.max(rect.width, 1),
            y: (event.clientY - rect.top) * canvas.height / Math.max(rect.height, 1),
          }
          zoomTo(viewRef.current.zoom * Math.exp(-event.deltaY * 0.0012), anchor)
        }
        let dragging = false
        let lastPoint = null
        const onPointerDown = (event) => {
          if (exportingRef.current) return
          dragging = true
          lastPoint = { x: event.clientX, y: event.clientY }
          canvas.setPointerCapture(event.pointerId)
          canvas.style.cursor = 'grabbing'
        }
        const onPointerMove = (event) => {
          if (!dragging || !lastPoint || exportingRef.current) return
          const dx = event.clientX - lastPoint.x
          const dy = event.clientY - lastPoint.y
          lastPoint = { x: event.clientX, y: event.clientY }
          const rect = canvas.getBoundingClientRect()
          const ratioX = canvas.width / Math.max(rect.width, 1)
          const ratioY = canvas.height / Math.max(rect.height, 1)
          const fit = fitRef.current
          if (!fit) return
          viewRef.current.dx += (dx * ratioX) / fit.frame.w
          viewRef.current.dy += (dy * ratioY) / fit.frame.h
          applyView()
        }
        const onPointerUp = (event) => {
          dragging = false
          lastPoint = null
          try { canvas.releasePointerCapture(event.pointerId) } catch { /* noop */ }
          canvas.style.cursor = 'grab'
        }
        canvas.style.cursor = 'grab'
        canvas.addEventListener('wheel', onWheel, { passive: false })
        canvas.addEventListener('pointerdown', onPointerDown)
        canvas.addEventListener('pointermove', onPointerMove)
        canvas.addEventListener('pointerup', onPointerUp)
        canvas.addEventListener('pointercancel', onPointerUp)

        cleanup = () => {
          canvas.removeEventListener('wheel', onWheel)
          canvas.removeEventListener('pointerdown', onPointerDown)
          canvas.removeEventListener('pointermove', onPointerMove)
          canvas.removeEventListener('pointerup', onPointerUp)
          canvas.removeEventListener('pointercancel', onPointerUp)
        }
      } catch (cause) {
        if (!disposed) {
          setError(cause?.message || String(cause))
          setStatus('')
        }
      }
    })()

    return () => {
      disposed = true
      cancelAnimationFrame(rafRef.current)
      loopRef.current = null
      observer?.disconnect()
      cleanup()
      restoreRandomMotion()
      loopMotionRef.current = null
      const l2d = l2dRef.current
      const app = appRef.current
      l2dRef.current = null
      internalRef.current = null
      appRef.current = null
      try {
        l2d?.destroy({ texture: true })
        app?.destroy(false, { children: true })
      } catch {
        // 卸载阶段的异常不影响换模型
      }
    }
  }, [model.id])

  // 直接读 Cubism 动作队列的时间：暂停、倍速、循环重播都会自动反映在进度上。
  function updateProgress() {
    const fill = progressFillRef.current
    const time = progressTimeRef.current
    if (!fill || !time) return
    const internal = internalRef.current
    const entry = internal?.motionManager?.queueManager?._motions?.[0]
    const motionDuration = entry?._motion?.getDuration?.() ?? 0
    const duration = motionDuration > 0 ? motionDuration : durationRef.current || 0
    const startedAt = entry?.getStartTime?.() ?? -1
    const now = entry?.getStateTime?.() ?? -1
    const elapsed = startedAt >= 0 && now >= startedAt ? now - startedAt : 0
    const ratio = duration > 0 ? Math.min(Math.max(elapsed / duration, 0), 1) : 0
    fill.style.width = `${(ratio * 100).toFixed(1)}%`
    time.textContent = duration > 0 ? `${elapsed.toFixed(1)} / ${duration.toFixed(1)}s` : '0.0 / 0.0s'
  }

  /** 读 motion3.json 的 Meta.Duration，导出面板要用它算帧数。 */
  async function loadDuration(group, index) {
    const key = `${group}#${index}`
    const cache = durationCacheRef.current
    if (cache.has(key)) return cache.get(key)
    const internal = internalRef.current
    const def = internal?.motionManager?.definitions?.[group]?.[index]
    if (!def?.File) return 0
    let duration = 0
    try {
      if (model.files?.length) {
        const suffix = `/${String(def.File).replace(/\\/g, '/')}`
        const file = model.files.find((item) => `/${item.webkitRelativePath}`.endsWith(suffix))
        if (file) duration = JSON.parse(await file.text())?.Meta?.Duration || 0
      } else {
        const url = new URL(def.File, new URL(model.settingsUrl, window.location.href))
        const response = await fetch(url)
        if (response.ok) duration = (await response.json())?.Meta?.Duration || 0
      }
    } catch {
      duration = 0
    }
    cache.set(key, duration)
    return duration
  }

  // idle_cycle4s 是自带完整曲线、首尾闭合的动画：库内置的 breath（ParamAngleX 幅度 15、
  // 周期 6.5s）与 focus 跟随会和 4s 周期打架，导致头部漂移、首尾对不上。
  // 播放这类动画时冻结它们，让画面完全由动画曲线决定；切回其它动作时恢复。
  function setSelfAnimated(enabled) {
    selfAnimatedRef.current = enabled
    const internal = internalRef.current
    if (!internal) return
    const focus = internal.focusController
    if (!focus) return
    if (enabled) {
      focus.focus(0, 0, true)
      if (!focusBackupRef.current) {
        focusBackupRef.current = focus.update
        focus.update = () => {}
      }
    } else if (focusBackupRef.current) {
      focus.update = focusBackupRef.current
      focusBackupRef.current = null
    }
    // breath 的 updateParameters 置空即可停掉叠加，无需改动画数据
    const breath = internal.breath
    if (breath) {
      if (enabled) {
        if (!breathBackupRef.current) {
          breathBackupRef.current = breath.updateParameters
          breath.updateParameters = () => {}
        }
      } else if (breathBackupRef.current) {
        breath.updateParameters = breathBackupRef.current
        breathBackupRef.current = null
      }
    }
    // 物理弹簧（头发/头饰）有状态且带惯性，周期与动画不同步会破坏首尾闭合。
    // 播放自带循环动画时冻结物理，让蓄势姿态保持固定；头部/身体的摆动由动画曲线负责。
    const physics = internal.physics
    if (physics) {
      if (enabled) {
        if (!physicsBackupRef.current) {
          physicsBackupRef.current = physics.evaluate
          physics.evaluate = () => {}
        }
      } else if (physicsBackupRef.current) {
        physics.evaluate = physicsBackupRef.current
        physicsBackupRef.current = null
      }
    }
  }

  function playMotion(group, index, label, loop = true) {
    const l2d = l2dRef.current
    if (!l2d) return
    setSelfAnimated(/^idle_cycle4s$/i.test(label || ''))
    l2d.motion(group, index, forcePriorityRef.current)
    loopMotionRef.current = loop ? { group, index } : null
    const info = { group, index, label: label || `${group}[${index}]` }
    motionRef.current = info
    setCurrent(info)
    setActiveGroup(group)
    const cached = durationCacheRef.current.get(`${group}#${index}`)
    durationRef.current = cached || 0
    if (progressFillRef.current) progressFillRef.current.style.width = '0%'
    if (progressTimeRef.current) progressTimeRef.current.textContent = `0.0 / ${cached ? cached.toFixed(1) : '0.0'}s`
    if (!cached) {
      loadDuration(group, index).then((value) => {
        if (motionRef.current.group === group && motionRef.current.index === index) durationRef.current = value
      })
    }
  }

  function playExpression(index) {
    const l2d = l2dRef.current
    if (!l2d) return
    l2d.expression(index)
    setActiveExpression(index)
  }

  function commitHidden(next) {
    hiddenRef.current = new Set(next)
    setHidden(next)
  }

  function togglePart(part) {
    commitHidden(hidden.includes(part.index)
      ? hidden.filter((item) => item !== part.index)
      : [...hidden, part.index])
  }

  const hiddenSet = new Set(hidden)
  const groupInfo = groups.find((group) => group.name === activeGroup) || null
  const keyword = motionQuery.trim().toLowerCase()
  const shownMotions = !groupInfo
    ? []
    : keyword
      ? groupInfo.motions.filter((motion) => `${motion.label} ${motion.file}`.toLowerCase().includes(keyword))
      : groupInfo.motions
  const partKeyword = partQuery.trim().toLowerCase()
  const shownParts = partKeyword ? parts.filter((part) => part.id.toLowerCase().includes(partKeyword)) : parts

  return (
    <div className="viewer-root" ref={rootRef}>
      <BackgroundLayer source={background} transform={backgroundTransform} />
      <canvas ref={canvasRef} className="viewer-canvas" />
      <FramingOverlay visible={showFrame} frameOnly={frameOnly} />
      <div className="gesture-hint">{t('viewer.gestureDrag')} · {t('viewer.gestureRest')}</div>
      {status && !error && <div className="viewer-status">{status}</div>}
      {error && <div className="viewer-error">{error}</div>}

      <div className="viewer-toolbar">
        <PlaybackControls
          playing={playing}
          onToggle={() => setPlaying((value) => !value)}
          speed={speed}
          onSpeed={setSpeed}
        />
        <span className="tool-sep" />
        <button onClick={() => zoomTo(viewRef.current.zoom - ZOOM_STEP)}>{t('viewer.zoomOut')}</button>
        <span>{zoom}%</span>
        <button onClick={() => zoomTo(viewRef.current.zoom + ZOOM_STEP)}>{t('viewer.zoomIn')}</button>
        <button title={t('viewer.resetView')} onClick={resetView}>{t('bg.reset')}</button>
        <span className="tool-sep" />
        <button
          className={'slot-toggle' + (partsOpen ? ' active' : '')}
          title={t('viewer.partTip')}
          onClick={() => setPartsOpen((value) => !value)}
        >
          {t('viewer.slot')}
        </button>
      </div>

      {partsOpen && (
        <div className="slot-panel">
          <div className="slot-panel-head">
            <strong>{t('viewer.slotControl')}</strong>
            <span className="slot-panel-count">{t('viewer.slotCount', { n: parts.length, hidden: hidden.length })}</span>
            <button className="slot-panel-close" title={t('common.closePanel')} onClick={() => setPartsOpen(false)}>×</button>
          </div>
          <div className="slot-panel-actions">
            <button onClick={() => commitHidden([])}>{t('viewer.showAll')}</button>
            <button onClick={() => commitHidden(parts.map((part) => part.index))}>{t('viewer.hideAll')}</button>
          </div>
          <input
            className="slot-panel-search"
            value={partQuery}
            onChange={(event) => setPartQuery(event.target.value)}
            placeholder={t('viewer.searchSlot')}
          />
          <div className="slot-panel-list">
            {shownParts.map((part) => (
              <div className={'slot-row' + (hiddenSet.has(part.index) ? ' off' : '')} key={part.id}>
                <label className="slot-row-main" title={part.id}>
                  <input type="checkbox" checked={!hiddenSet.has(part.index)} onChange={() => togglePart(part)} />
                  <span className="slot-row-name">{part.id}</span>
                </label>
                <button
                  className="slot-row-solo"
                  title={t('viewer.solo')}
                  onClick={() => commitHidden(parts.filter((item) => item.index !== part.index).map((item) => item.index))}
                >
                  {t('viewer.solo')}
                </button>
              </div>
            ))}
            {parts.length === 0 && <div className="slot-panel-empty">{t('viewer.slotEmpty')}</div>}
            {parts.length > 0 && shownParts.length === 0 && <div className="slot-panel-empty">{t('viewer.noMatch')}</div>}
          </div>
        </div>
      )}

      <div className="viewer-controls">
        <div className="motion-progress">
          <span className="motion-progress-name">{current.label || t('viewer.notPlaying')}</span>
          <div className="motion-progress-track">
            <div className="motion-progress-fill" ref={progressFillRef} />
          </div>
          <span className="motion-progress-time" ref={progressTimeRef}>0.0 / 0.0s</span>
        </div>
        <span className="control-label">{t('viewer.animation')}</span>
        {groups.length === 0 && <span className="hint">{t('viewer.noAnim')}</span>}
        {groups.map((group) => (
          <button
            key={group.name}
            className={'group-chip' + (group.name === activeGroup ? ' active' : '')}
            onClick={() => setActiveGroup(group.name)}
            title={t('viewer.groupCount', { name: group.name, n: group.motions.length })}
          >
            {group.name}
            <span className="group-count">{group.motions.length}</span>
          </button>
        ))}
        {groups.length > 0 && (
          <input
            className="motion-search"
            value={motionQuery}
            onChange={(event) => setMotionQuery(event.target.value)}
            placeholder={t('viewer.motionSearch')}
          />
        )}
        <span className="tool-sep" />
        {shownMotions.map((motion) => (
          <button
            key={`${activeGroup}-${motion.index}`}
            className={current.group === activeGroup && current.index === motion.index ? 'active' : ''}
            title={motion.file}
            onClick={() => playMotion(activeGroup, motion.index, motion.label)}
          >
            {motion.label}
          </button>
        ))}
        {groupInfo && shownMotions.length === 0 && <span className="hint">{t('viewer.noMotion')}</span>}
        {expressions.length > 0 && (
          <>
            <span className="tool-sep" />
            <span className="control-label">{t('viewer.expression')}</span>
            {expressions.map((expression) => (
              <button
                key={`${expression.index}-${expression.name}`}
                className={activeExpression === expression.index ? 'active' : ''}
                onClick={() => playExpression(expression.index)}
              >
                {expression.name}
              </button>
            ))}
          </>
        )}
      </div>
    </div>
  )
})

export default Live2DViewer
