import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { t, useLang } from '../i18n/index.js'
import { computeFrameRect, EXPORT_HEIGHT, EXPORT_WIDTH } from '../lib/framing.js'
import { loadSpineModel } from '../lib/spineModelLoader.js'
import { loadSpineRuntime, spineRuntime, updatePose } from '../lib/spineRuntime.js'
import BackgroundLayer from './BackgroundLayer.jsx'
import FramingOverlay from './FramingOverlay.jsx'
import PlaybackControls from './PlaybackControls.jsx'

const ZOOM_MIN = 10
const ZOOM_MAX = 2000

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function defaultAnimation(names = []) {
  if (names.includes('idle')) return 'idle'
  if (names.includes('Idle')) return 'Idle'
  return names.find((name) => /idle/i.test(name)) || names[0] || ''
}

const SpineViewer = forwardRef(function SpineViewer(
  { model, layers, mainId, background, backgroundTransform, showFrame = true, frameOnly = false },
  ref,
) {
  useLang()
  const rootRef = useRef(null)
  const canvasRef = useRef(null)
  const rendererRef = useRef(null)
  const glRef = useRef(null)
  const cameraRef = useRef(null)
  const loadedRef = useRef(null)
  const layersRef = useRef([])
  const fitZoomRef = useRef(1)
  const viewZoomRef = useRef(100)
  const playingRef = useRef(true)
  const speedRef = useRef(1)
  const pendingDeltaRef = useRef(0)
  const preferredRef = useRef('')
  const hiddenRef = useRef(new Set())
  const exportingRef = useRef(false)
  const exportApiRef = useRef(null)
  const rafRef = useRef(0)
  const lastRef = useRef(0)

  const [animations, setAnimations] = useState([])
  const [current, setCurrent] = useState('')
  const [slots, setSlots] = useState([])
  const [hidden, setHidden] = useState([])
  const [slotsOpen, setSlotsOpen] = useState(false)
  const [slotQuery, setSlotQuery] = useState('')
  const [zoom, setZoom] = useState(100)
  const [playing, setPlaying] = useState(true)
  const [speed, setSpeed] = useState(1)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const sourceModels = layers?.length ? layers : [model]
  const layerKey = sourceModels.map((item) => item.id).join('|')

  useEffect(() => { playingRef.current = playing }, [playing])
  useEffect(() => { speedRef.current = speed }, [speed])

  useImperativeHandle(ref, () => ({
    kind: 'spine',
    getCanvas: () => canvasRef.current,
    getName: () => exportApiRef.current?.name() || '',
    getDuration: () => exportApiRef.current?.duration() || 0,
    prepare: (size) => exportApiRef.current?.prepare(size),
    step: (dt) => exportApiRef.current?.step(dt),
    finish: () => exportApiRef.current?.finish(),
  }), [])

  function applyZoom(next, anchor = null) {
    const camera = cameraRef.current
    const runtime = spineRuntime()
    if (!camera || !runtime) return
    const value = clamp(next, ZOOM_MIN, ZOOM_MAX)
    let before = null
    if (anchor && camera.screenToWorld) {
      before = camera.screenToWorld(new runtime.Vector3(anchor.x, anchor.y, 0), camera.viewportWidth, camera.viewportHeight)
    }
    viewZoomRef.current = value
    camera.zoom = fitZoomRef.current / (value / 100)
    camera.update()
    if (before) {
      const after = camera.screenToWorld(new runtime.Vector3(anchor.x, anchor.y, 0), camera.viewportWidth, camera.viewportHeight)
      camera.position.x += before.x - after.x
      camera.position.y += before.y - after.y
      camera.update()
    }
    setZoom(Math.round(value))
  }

  function centerCamera(reset = true) {
    const camera = cameraRef.current
    const canvas = canvasRef.current
    const loaded = loadedRef.current
    if (!camera || !canvas || !loaded) return 1
    const bounds = loaded.bounds
    const width = bounds.width > 0 ? bounds.width : 100
    const height = bounds.height > 0 ? bounds.height : 100
    const rect = computeFrameRect(canvas.width, canvas.height)
    camera.setViewport(canvas.width, canvas.height)
    if (reset) camera.position.set(bounds.x + width / 2, bounds.y + height / 2, 0)
    camera.update()
    return Math.max(width / Math.max(rect.w, 1), height / Math.max(rect.h, 1)) * 1.12
  }

  function resetView() {
    fitZoomRef.current = centerCamera(true)
    applyZoom(100)
  }

  function drawScene() {
    const renderer = rendererRef.current
    const gl = glRef.current
    const entries = layersRef.current
    if (!entries.length || !renderer || !gl) return
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)

    // 先更新全部骨架，再按 背景→人物→前景 顺序一次性提交绘制。
    // 三层共用一个 camera 和 GL 上下文，坐标系天然对齐；取景仍以人物层为准。
    const detached = []
    const prepared = []
    for (const entry of entries) {
      const loaded = entry.loaded
      loaded.state.apply(loaded.skeleton)
      updatePose(loaded.runtime, loaded.skeleton, pendingDeltaRef.current)
      for (const slot of loaded.skeleton.slots) {
        if (hiddenRef.current.has(slot.data.name) && slot.attachment) {
          detached.push([slot, slot.attachment])
          slot.attachment = null
        }
      }
      prepared.push(loaded)
    }
    renderer.begin()
    for (const loaded of prepared) renderer.drawSkeleton(loaded.skeleton, loaded.pma)
    renderer.end()
    for (const [slot, attachment] of detached) slot.attachment = attachment
  }

  function advance(seconds) {
    pendingDeltaRef.current = seconds
    for (const entry of layersRef.current) entry.loaded.state.update(seconds)
  }

  useEffect(() => {
    let disposed = false
    let cleanup = () => {}
    setError('')
    setLoading(true)
    setAnimations([])
    setCurrent('')
    setSlots([])
    setHidden([])
    hiddenRef.current = new Set()
    viewZoomRef.current = 100
    setZoom(100)

    ;(async () => {
      try {
        const runtime = await loadSpineRuntime()
        if (disposed) return
        const canvas = canvasRef.current
        // GPU 上传时把直通 alpha 的 PNG 预乘，随后 drawSkeleton 走 pma=true。
        // 这是 Spine 官方管线；若按 PNG 的直通特征直接 pma=false，Screen/Additive
        // 特效会用未预乘 RGB 叠加，睡眠立绘（100604/100804/101004 等）会被冲成
        // 白色/彩虹色块。pixelStorei 必须在创建 GLTexture 之前设置。
        const gl = canvas.getContext('webgl', {
          alpha: true,
          premultipliedAlpha: true,
          antialias: true,
          preserveDrawingBuffer: true,
        })
        if (!gl) throw new Error(t('error.webgl'))
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
        const entries = []
        const mainTarget = mainId || model.id
        for (const source of sourceModels) {
          try {
            entries.push({ model: source, loaded: await loadSpineModel(gl, source) })
          } catch (cause) {
            // 配套的背景/前景缺资源时退化为可用层，不让整张立绘打不开。
            if (source.id === mainTarget) throw cause
            console.warn('跳过立绘配套层：' + source.id, cause)
          }
        }
        if (disposed) {
          for (const entry of entries) entry.loaded.atlas.dispose()
          return
        }
        const mainEntry = entries.find((entry) => entry.model.id === mainTarget) || entries[0]
        const loaded = mainEntry.loaded
        layersRef.current = entries
        hiddenRef.current = new Set(loaded.hiddenByDefault)
        setHidden(loaded.hiddenByDefault)
        const renderer = new runtime.SceneRenderer(canvas, gl)
        loadedRef.current = loaded
        rendererRef.current = renderer
        glRef.current = gl
        cameraRef.current = renderer.camera

        const fallback = defaultAnimation(loaded.names)
        const preferred = preferredRef.current && loaded.names.includes(preferredRef.current) ? preferredRef.current : fallback
        for (const entry of entries) {
          const animation = defaultAnimation(entry.loaded.names)
          if (animation) entry.loaded.state.setAnimation(0, animation, true)
        }
        if (preferred && loaded.names.includes(preferred)) loaded.state.setAnimation(0, preferred, true)
        preferredRef.current = preferred
        setAnimations(loaded.names)
        setCurrent(preferred)
        const slotMeta = new Map()
        for (const slot of loaded.skeleton.slots) {
          if (!slotMeta.has(slot.data.name)) slotMeta.set(slot.data.name, { name: slot.data.name, blend: slot.data.blendMode })
        }
        setSlots(Array.from(slotMeta.values()))

        function resize() {
          if (exportingRef.current || !rootRef.current) return
          const rect = rootRef.current.getBoundingClientRect()
          const ratio = Math.min(window.devicePixelRatio || 1, 2)
          canvas.width = Math.max(1, Math.round(rect.width * ratio))
          canvas.height = Math.max(1, Math.round(rect.height * ratio))
          fitZoomRef.current = centerCamera(!cameraRef.current?.userMoved)
          applyZoom(viewZoomRef.current)
        }
        resize()
        const observer = new ResizeObserver(resize)
        observer.observe(rootRef.current)

        function canvasPoint(event) {
          const rect = canvas.getBoundingClientRect()
          return {
            x: (event.clientX - rect.left) * canvas.width / Math.max(rect.width, 1),
            y: (event.clientY - rect.top) * canvas.height / Math.max(rect.height, 1),
          }
        }
        function onWheel(event) {
          if (exportingRef.current) return
          event.preventDefault()
          applyZoom(viewZoomRef.current * Math.exp(-event.deltaY * 0.001), canvasPoint(event))
        }
        let drag = null
        function onPointerDown(event) {
          if (exportingRef.current) return
          drag = { x: event.clientX, y: event.clientY }
          canvas.setPointerCapture(event.pointerId)
          canvas.style.cursor = 'grabbing'
        }
        function onPointerMove(event) {
          if (!drag || exportingRef.current) return
          const dx = event.clientX - drag.x
          const dy = event.clientY - drag.y
          drag = { x: event.clientX, y: event.clientY }
          const rect = canvas.getBoundingClientRect()
          const ratio = canvas.width / Math.max(rect.width, 1)
          const camera = cameraRef.current
          if (!camera) return
          camera.userMoved = true
          camera.position.x -= dx * ratio * camera.zoom
          camera.position.y += dy * ratio * camera.zoom
          camera.update()
        }
        function onPointerUp(event) {
          drag = null
          try { canvas.releasePointerCapture(event.pointerId) } catch { /* noop */ }
          canvas.style.cursor = 'grab'
        }
        canvas.style.cursor = 'grab'
        canvas.addEventListener('wheel', onWheel, { passive: false })
        canvas.addEventListener('pointerdown', onPointerDown)
        canvas.addEventListener('pointermove', onPointerMove)
        canvas.addEventListener('pointerup', onPointerUp)
        canvas.addEventListener('pointercancel', onPointerUp)

        function frame(now) {
          if (exportingRef.current) return
          const elapsed = Math.min((now - lastRef.current) / 1000, 0.1)
          lastRef.current = now
          advance(playingRef.current ? elapsed * speedRef.current : 0)
          drawScene()
          rafRef.current = requestAnimationFrame(frame)
        }
        lastRef.current = performance.now()
        pendingDeltaRef.current = 0
        drawScene()
        rafRef.current = requestAnimationFrame(frame)
        setLoading(false)

        exportApiRef.current = {
          name() {
            const entry = loaded.state.getCurrent(0)
            return entry?.animation?.name || loaded.names[0] || ''
          },
          duration() {
            const entry = loaded.state.getCurrent(0)
            const value = entry?.animation?.duration || 0
            return Number.isFinite(value) ? value : 0
          },
          prepare(size = {}) {
            cancelAnimationFrame(rafRef.current)
            exportingRef.current = true
            const { width = EXPORT_WIDTH, height = EXPORT_HEIGHT } = size
            const rect = computeFrameRect(canvas.width, canvas.height)
            canvas.width = width
            canvas.height = height
            const camera = cameraRef.current
            camera.setViewport(width, height)
            camera.zoom = fitZoomRef.current * rect.w / width / (viewZoomRef.current / 100)
            camera.update()
          },
          step(dtMs) {
            advance(dtMs / 1000)
            drawScene()
          },
          finish() {
            exportingRef.current = false
            exportApiRef.current = null
            resize()
            lastRef.current = performance.now()
            rafRef.current = requestAnimationFrame(frame)
          },
        }

        cleanup = () => {
          observer.disconnect()
          exportApiRef.current = null
          canvas.removeEventListener('wheel', onWheel)
          canvas.removeEventListener('pointerdown', onPointerDown)
          canvas.removeEventListener('pointermove', onPointerMove)
          canvas.removeEventListener('pointerup', onPointerUp)
          canvas.removeEventListener('pointercancel', onPointerUp)
          renderer.dispose()
          for (const entry of layersRef.current) entry.loaded.atlas.dispose()
          layersRef.current = []
          loadedRef.current = null
          rendererRef.current = null
          glRef.current = null
          cameraRef.current = null
        }
      } catch (cause) {
        if (!disposed) {
          setError(cause?.message || String(cause))
          setLoading(false)
        }
      }
    })()

    return () => {
      disposed = true
      cancelAnimationFrame(rafRef.current)
      cleanup()
    }
  }, [layerKey])

  function play(name) {
    if (!name || !loadedRef.current) return
    preferredRef.current = name
    for (const entry of layersRef.current) {
      if (entry.loaded.names.includes(name)) entry.loaded.state.setAnimation(0, name, true)
    }
    setCurrent(name)
  }

  function commitHidden(next) {
    hiddenRef.current = new Set(next)
    setHidden(next)
  }

  const keyword = slotQuery.trim().toLowerCase()
  const shownSlots = keyword ? slots.filter((slot) => slot.name.toLowerCase().includes(keyword)) : slots
  const hiddenSet = new Set(hidden)

  return (
    <div className="viewer-root" ref={rootRef}>
      <BackgroundLayer source={background} transform={backgroundTransform} />
      <canvas ref={canvasRef} className="viewer-canvas" />
      <FramingOverlay visible={showFrame} frameOnly={frameOnly} />
      {loading && !error && (
        <div className="viewer-loading" role="status">
          <div className="viewer-loading-card">
            <span className="viewer-spinner" aria-hidden="true" />
            <div className="viewer-loading-title">{t('viewer.loading')}</div>
            <div className="viewer-loading-name" title={model.name}>{model.name}</div>
          </div>
        </div>
      )}
      {error && <div className="viewer-error">{error}</div>}
      <div className="gesture-hint">{t('viewer.gestureDrag')} · {t('viewer.gestureRest')}</div>
      <div className="viewer-toolbar">
        <PlaybackControls playing={playing} onToggle={() => setPlaying((v) => !v)} speed={speed} onSpeed={setSpeed} />
        <span className="tool-sep" />
        <button onClick={() => applyZoom(viewZoomRef.current - 5)}>{t('viewer.zoomOut')}</button>
        <span className="tool-value">{zoom}%</span>
        <button onClick={() => applyZoom(viewZoomRef.current + 5)}>{t('viewer.zoomIn')}</button>
        <button onClick={resetView}>{t('bg.reset')}</button>
        <span className="tool-sep" />
        <button className={'slot-toggle' + (slotsOpen ? ' active' : '')} onClick={() => setSlotsOpen((v) => !v)}>
          {t('viewer.slot')}
        </button>
      </div>
      {slotsOpen && (
        <div className="slot-panel">
          <div className="slot-panel-head">
            <strong>{t('viewer.slotControl')}</strong>
            <span className="slot-panel-count">{t('viewer.slotCount', { n: slots.length, hidden: hidden.length })}</span>
            <button className="slot-panel-close" title={t('common.closePanel')} onClick={() => setSlotsOpen(false)}>×</button>
          </div>
          <div className="slot-panel-actions">
            <button onClick={() => commitHidden([])}>{t('viewer.showAll')}</button>
            <button onClick={() => commitHidden(slots.map((slot) => slot.name))}>{t('viewer.hideAll')}</button>
          </div>
          <input className="slot-panel-search" value={slotQuery} onChange={(e) => setSlotQuery(e.target.value)} placeholder={t('viewer.searchSlot')} />
          <div className="slot-panel-list">
            {shownSlots.map((slot) => (
              <div className={'slot-row' + (hiddenSet.has(slot.name) ? ' off' : '')} key={slot.name}>
                <label className="slot-row-main" title={slot.name}>
                  <input type="checkbox" checked={!hiddenSet.has(slot.name)} onChange={() => commitHidden(hiddenSet.has(slot.name) ? hidden.filter((item) => item !== slot.name) : [...hidden, slot.name])} />
                  <span className="slot-row-name">{slot.name}</span>
                </label>
                <button className="slot-row-solo" title={t('viewer.solo')} onClick={() => commitHidden(slots.filter((item) => item.name !== slot.name).map((item) => item.name))}>{t('viewer.solo')}</button>
                {slot.blend !== 0 && <span className="slot-row-blend">{slot.blend}</span>}
              </div>
            ))}
            {slots.length === 0 && <div className="slot-panel-empty">{t('viewer.slotEmpty')}</div>}
          </div>
        </div>
      )}
      <div className="viewer-controls">
        <span className="control-label">{t('viewer.animation')}</span>
        {animations.length === 0 && <span className="hint">{t('viewer.noAnim')}</span>}
        {animations.map((name) => (
          <button key={name} className={name === current ? 'active' : ''} onClick={() => play(name)}>{name}</button>
        ))}
      </div>
    </div>
  )
})

export default SpineViewer
