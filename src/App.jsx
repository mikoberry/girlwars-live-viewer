import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import BackgroundPanel from './components/BackgroundPanel.jsx'
import ExportPanel from './components/ExportPanel.jsx'
import LanguageSwitch from './components/LanguageSwitch.jsx'
import Live2DViewer from './components/Live2DViewer.jsx'
import SpineViewer from './components/SpineViewer.jsx'
import { t, useLang } from './i18n/index.js'
import { DEFAULT_BACKGROUND_TRANSFORM, fitBackground, transformForWidth } from './lib/background.js'
import { buildLocalLibrary, collectDroppedFiles } from './lib/localFiles.js'
import { findPaintingLayers, paintingListIndex } from './lib/paintingLayers.js'

const BASE_URL = import.meta.env.BASE_URL || '/'
const PAGE_SIZE = 120
// Vite 在 dev / build 注入同一份隐藏分类配置，和发布脚本的 GIRLWARS_HIDDEN_CATEGORIES 一致。
const HIDDEN_CATEGORIES = typeof __HIDDEN_CATEGORIES__ !== 'undefined'
  ? __HIDDEN_CATEGORIES__
  : ['live2d', 'battle', 'story']
const HIDE_LIVE2D = HIDDEN_CATEGORIES.includes('live2d')
function isHiddenModel(model) {
  return HIDDEN_CATEGORIES.includes(model.kind) || HIDDEN_CATEGORIES.includes(model.category)
}

function assetUrl(path) {
  if (typeof path !== 'string' || !path.startsWith('/')) return path
  return `${BASE_URL}${path.slice(1)}`
}

function hintText(key) {
  const text = t(key)
  return HIDE_LIVE2D ? text.replace('Live2D / Spine', 'Spine').replace('Live2D / ', '') : text
}

async function fetchLibrary() {
  try {
    const response = await fetch(`${BASE_URL}api/models`, { cache: 'no-store' })
    if (response.ok && (response.headers.get('content-type') || '').includes('json')) return await response.json()
  } catch { /* 静态托管没有 API，回落 models.json */ }
  const response = await fetch(`${BASE_URL}models.json`, { cache: 'no-store' })
  if (!response.ok) throw new Error(t('error.manifest', { msg: response.status }))
  return response.json()
}

function resolveLibrary(data) {
  const models = (Array.isArray(data) ? data : data.models || [])
    .filter((model) => !isHiddenModel(model))
    .map((model) => ({
    ...model,
    settingsUrl: assetUrl(model.settingsUrl),
    avatar: assetUrl(model.avatar),
    dialogueUrl: assetUrl(model.dialogueUrl),
    skeletonUrl: assetUrl(model.skeletonUrl),
    atlasUrl: assetUrl(model.atlasUrl),
    textures: (model.textures || []).map((item) => ({ ...item, url: assetUrl(item.url) })),
    pages: (model.pages || []).map((item) => ({ ...item, url: assetUrl(item.url) })),
  }))
  const backgrounds = (data.backgrounds || []).map((item) => ({ ...item, url: assetUrl(item.url) }))
  return { models, backgrounds }
}

function formatBytes(value) {
  if (!Number.isFinite(value) || value <= 0) return ''
  if (value < 1024 * 1024) return `${Math.max(1, Math.round(value / 1024))} KB`
  return `${(value / (1024 * 1024)).toFixed(1)} MB`
}

function shortIdOf(model) {
  if (!model) return ''
  if (model.kind === 'live2d') return model.heroId || model.id.split('/').pop()
  return model.sub || model.id.split('/').pop()
}

function dialogueText(line, lang) {
  if (!line) return ''
  const fields = lang === 'en' ? ['english', 'chinese', 'chineseTraditional', 'japanese']
    : lang === 'ja' ? ['japanese', 'chinese', 'chineseTraditional', 'english']
      : ['chinese', 'chineseTraditional', 'japanese', 'english']
  for (const field of fields) if (line[field]) return String(line[field])
  return ''
}

export default function App() {
  const lang = useLang()
  const [models, setModels] = useState([])
  const [backgrounds, setBackgrounds] = useState([])
  const [localModels, setLocalModels] = useState([])
  const [localBackgrounds, setLocalBackgrounds] = useState([])
  const [importing, setImporting] = useState(false)
  const [importNote, setImportNote] = useState('')
  const [dropActive, setDropActive] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('spine')
  const [spineCategory, setSpineCategory] = useState('painting')
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)
  const [selectedId, setSelectedId] = useState('')
  const [exportOpen, setExportOpen] = useState(false)
  const [backgroundOpen, setBackgroundOpen] = useState(false)
  const [showFrame, setShowFrame] = useState(true)
  const [frameOnly, setFrameOnly] = useState(false)
  const [composite, setComposite] = useState(true)
  const [background, setBackground] = useState(null)
  const [backgroundTransform, setBackgroundTransform] = useState(DEFAULT_BACKGROUND_TRANSFORM)
  const [bgColor, setBgColor] = useState('#0f1218')
  const [dialogue, setDialogue] = useState('')
  const objectUrlRef = useRef(null)
  const localUrlsRef = useRef([])
  const viewerRef = useRef(null)
  const dialogueTimerRef = useRef(0)

  useEffect(() => {
    fetchLibrary()
      .then((data) => {
        const library = resolveLibrary(data)
        const layerIndex = paintingListIndex(library.models)
        const firstPainting = library.models.find((model) => (
          model.kind === 'spine' && model.category === 'painting' && !layerIndex.companionIds.has(model.id)
        ))
        setModels(library.models)
        setBackgrounds(library.backgrounds)
        setSelectedId((prev) => prev || firstPainting?.id || library.models[0]?.id || '')
        setLoading(false)
      })
      .catch((cause) => { setError(cause.message || String(cause)); setLoading(false) })
  }, [])

  useEffect(() => () => {
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current)
    for (const url of localUrlsRef.current) URL.revokeObjectURL(url)
    window.clearTimeout(dialogueTimerRef.current)
  }, [])

  function releaseObjectUrl() {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current)
      objectUrlRef.current = null
    }
  }

  function changeBackground(source, { keepObjectUrl = false } = {}) {
    if (!keepObjectUrl) releaseObjectUrl()
    setBackground(source)
    setBackgroundTransform({ ...DEFAULT_BACKGROUND_TRANSFORM, ...fitBackground(source, 'cover') })
  }

  function uploadBackground(file) {
    const url = URL.createObjectURL(file)
    const probe = new Image()
    probe.onload = () => {
      releaseObjectUrl()
      objectUrlRef.current = url
      changeBackground({
        id: `upload:${file.name}:${Date.now()}`,
        name: file.name.replace(/\.[^.]+$/, ''),
        url,
        width: probe.naturalWidth,
        height: probe.naturalHeight,
      }, { keepObjectUrl: true })
    }
    probe.onerror = () => {
      URL.revokeObjectURL(url)
      setError(`背景图片读取失败：${file.name}`)
    }
    probe.src = url
  }

  function changeWidth(width) {
    setBackgroundTransform((current) => transformForWidth(current, width, background))
  }

  async function importEntries(entries, sourceLabel) {
    if (!entries.length) { setImportNote(t('import.noFiles')); return }
    setImporting(true)
    setImportNote('')
    try {
      const result = await buildLocalLibrary(entries)
      for (const item of result.backgrounds) if (item.objectUrl) localUrlsRef.current.push(item.url)
      const tagged = result.models.map((model) => ({ ...model, kind: 'live2d' }))
      setLocalModels((current) => {
        const ids = new Set(current.map((item) => item.id))
        return [...current, ...tagged.filter((item) => !ids.has(item.id))]
      })
      setLocalBackgrounds((current) => {
        const ids = new Set(current.map((item) => item.id))
        return [...current, ...result.backgrounds.filter((item) => !ids.has(item.id))]
      })
      setImportNote(tagged.length ? t('import.success', { n: tagged.length }) : t('import.noFiles'))
      if (tagged.length) setSelectedId(tagged[0].id)
    } catch (cause) {
      setImportNote(t('import.failed', { msg: cause.message || String(cause) }))
    } finally {
      setImporting(false)
    }
  }

  async function onDrop(event) {
    event.preventDefault()
    setDropActive(false)
    const entries = await collectDroppedFiles(event.dataTransfer)
    await importEntries(entries, t('import.sourceDrop'))
  }

  function onDragOver(event) {
    if (!Array.from(event.dataTransfer?.types || []).includes('Files')) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    setDropActive(true)
  }

  function onDragLeave(event) {
    if (event.currentTarget.contains(event.relatedTarget)) return
    setDropActive(false)
  }

  function clearLocal() {
    for (const url of localUrlsRef.current) URL.revokeObjectURL(url)
    localUrlsRef.current = []
    setLocalModels([])
    setLocalBackgrounds([])
    setImportNote('')
    setSelectedId((prev) => (localModels.some((model) => model.id === prev) ? (models[0]?.id || '') : prev))
  }

  function toggleShowFrame() {
    if (showFrame && frameOnly) setFrameOnly(false)
    setShowFrame((value) => !value)
  }

  function toggleFrameOnly() {
    if (!frameOnly && !showFrame) setShowFrame(true)
    setFrameOnly((value) => !value)
  }

  const allModels = useMemo(() => [...models, ...localModels], [models, localModels])
  const allBackgrounds = useMemo(() => [...backgrounds, ...localBackgrounds], [backgrounds, localBackgrounds])
  // 隐藏分类后清单里自然没有对应模型，入口随之消失（含本地拖入的判断）。
  const hasLive2d = useMemo(() => allModels.some((model) => model.kind === 'live2d'), [allModels])

  const spineCategories = useMemo(() => {
    const counts = new Map()
    for (const model of allModels) {
      if (model.kind !== 'spine' || !model.category) continue
      counts.set(model.category, (counts.get(model.category) || 0) + 1)
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  }, [allModels])

  const layerIndex = useMemo(() => paintingListIndex(allModels), [allModels])
  const paintingView = filter === 'spine' && spineCategory === 'painting'
  const merging = composite && paintingView

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    return allModels.filter((model) => {
      if (merging && layerIndex.companionIds.has(model.id)) return false
      if (filter !== 'all' && model.kind !== filter) return false
      if (filter === 'spine' && spineCategory !== 'all' && model.category !== spineCategory) return false
      if (!keyword) return true
      return `${model.name} ${model.id} ${model.heroId || ''} ${model.group} ${model.sub || ''} ${model.category || ''}`.toLowerCase().includes(keyword)
    })
  }, [allModels, query, filter, spineCategory, lang, merging, layerIndex])

  useEffect(() => { setVisibleCount(PAGE_SIZE) }, [query, filter, spineCategory])
  useEffect(() => { if (!hasLive2d && filter === 'live2d') setFilter('all') }, [hasLive2d, filter])
  // 隐藏分类后若当前正选中它，回到「全部」，避免列表空白且按钮已消失。
  useEffect(() => { if (HIDDEN_CATEGORIES.includes(spineCategory)) setSpineCategory('all') }, [spineCategory])

  const selected = allModels.find((model) => model.id === selectedId) || null
  const visible = filtered.slice(0, visibleCount)

  const paintingLayers = useMemo(
    () => (selected?.kind === 'spine' ? findPaintingLayers(selected, allModels) : null),
    [selected, allModels],
  )
  const canComposite = Boolean(paintingLayers)
  const viewerLayers = merging && canComposite ? paintingLayers : null
  function toggleComposite(checked) {
    setComposite(checked)
    if (!checked) return
    const mainId = layerIndex.mainIdFor.get(selectedId)
    if (mainId) setSelectedId(mainId)
  }

  const showDialogue = useCallback(() => {
    if (!selected?.dialogueUrl) return false
    fetch(selected.dialogueUrl)
      .then((response) => (response.ok ? response.text() : ''))
      .then((text) => {
        const lines = text.split('\n').filter(Boolean)
        if (!lines.length) return
        let line = null
        for (let attempt = 0; attempt < 12 && !line; attempt++) {
          try {
            const candidate = JSON.parse(lines[Math.floor(Math.random() * lines.length)])
            if (dialogueText(candidate, lang)) line = candidate
          } catch { /* skip malformed line */ }
        }
        if (!line) return
        setDialogue(dialogueText(line, lang))
        window.clearTimeout(dialogueTimerRef.current)
        dialogueTimerRef.current = window.setTimeout(() => setDialogue(''), 5000)
      })
      .catch(() => {})
    return true
  }, [selected?.dialogueUrl, lang])

  return (
    <div className="app" onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-top">
            <div>
              <div className="brand-title">{t('app.title')}</div>
              <div className="brand-sub">{hintText('app.subtitle')}</div>
            </div>
          </div>
          <div className="counts">
            {hasLive2d && <span>Live2D {allModels.filter((model) => model.kind === 'live2d').length}</span>}
            <span>Spine {allModels.filter((model) => model.kind === 'spine').length}</span>
            {localModels.length > 0 && <span>{t('app.dropped', { n: localModels.length })}</span>}
            <span className="search-tip" tabIndex={0}>
              <span className="search-tip-icon" aria-hidden="true">?</span>
              <span className="search-tip-pop" role="tooltip">{hintText('search.tip')}</span>
            </span>
          </div>
        </div>

        <input
          className="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('search.placeholder')}
        />

        <div className="filter-chips">
          {[['all', t('list.all')], ...(hasLive2d ? [['live2d', t('list.live2d')]] : []), ['spine', t('list.spine')]].map(([value, label]) => (
            <button key={value} className={'export-chip' + (filter === value ? ' active' : '')} onClick={() => setFilter(value)}>{label}</button>
          ))}
        </div>

        {filter === 'spine' && (
          <div className="filter-sub" role="group" aria-label={t('list.spineCategory')}>
            {[['all', t('list.all'), allModels.filter((model) => model.kind === 'spine').length], ...spineCategories.map(([name, count]) => [name, t('spineCat.' + name), count])].map(([value, label, count]) => (
              <button
                key={value}
                className={'export-chip' + (spineCategory === value ? ' active' : '')}
                title={value}
                onClick={() => setSpineCategory(value)}
              >
                {label}<span className="cat-count">{count}</span>
              </button>
            ))}
          </div>
        )}

        {paintingView && (
          <label className={'layer-toggle' + (composite ? ' on' : '')} title={t('list.compositeTip')}>
            <input type="checkbox" checked={composite} onChange={(event) => toggleComposite(event.target.checked)} />
            <span>{t('list.composite')}</span>
          </label>
        )}

        {localModels.length > 0 && (
          <div className="import-actions">
            <button className="bar-button" onClick={clearLocal}>{t('import.clear')}</button>
          </div>
        )}
        {importNote && <div className="import-note">{importNote}</div>}

        <div className="list-head"><span>{t('list.title', { n: filtered.length })}</span></div>
        <div className="list">
          {loading && <div className="hint">{t('list.loading')}</div>}
          {error && <div className="error-box">{error}</div>}
          {!loading && !error && filtered.length === 0 && <div className="hint">{t('list.empty')}</div>}
          {visible.map((model) => {
            const shownBytes = merging ? (model.bytes || 0) + (layerIndex.mergedBytes.get(model.id) || 0) : model.bytes
            return (
              <div key={model.id} className={'list-item' + (selected?.id === model.id ? ' selected' : '')}>
                <button className="item-pick" onClick={() => setSelectedId(model.id)} title={model.id}>
                  {model.avatar ? <img className="item-avatar" src={model.avatar} alt="" loading="lazy" /> : null}
                  <span className="item-text">
                    <span className="item-name">{model.name}<span className="item-id">({shortIdOf(model)})</span></span>
                    <span className="item-meta">
                      <span className="item-group">{model.kind === 'live2d' ? 'Live2D' : model.group}</span>
                      {model.local && <span className="item-local">{t('list.droppedTag')}</span>}
                      {formatBytes(shownBytes) && <span className="item-size">{formatBytes(shownBytes)}</span>}
                    </span>
                    {model.issues?.length > 0 && <span className="item-issue">{model.issues.join('；')}</span>}
                  </span>
                </button>
              </div>
            )
          })}
          {filtered.length > visibleCount && (
            <button className="bar-button" onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}>{t('list.more')}</button>
          )}
        </div>

        <div className="sidebar-footer">
          <span className="footer-label">{t('lang.title')}</span>
          <LanguageSwitch />
          <div className="footer-links">
            <a href="https://github.com/mikoberry" target="_blank" rel="noopener noreferrer" title="GitHub">
              <svg viewBox="0 0 16 16" width="15" height="15" fill="currentColor" aria-hidden="true">
                <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z" />
              </svg>
            </a>
            <a href="https://steamcommunity.com/id/mikoberry" target="_blank" rel="noopener noreferrer" title="Steam">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
                <path d="M11.979 0C5.678 0 .511 4.86.022 11.037l6.432 2.658c.545-.371 1.203-.59 1.912-.59.063 0 .125.004.188.006l2.861-4.142V8.91c0-2.495 2.028-4.524 4.524-4.524 2.494 0 4.524 2.031 4.524 4.527s-2.03 4.525-4.524 4.525h-.105l-4.076 2.911c0 .052.004.105.004.159 0 1.875-1.515 3.396-3.39 3.396-1.635 0-3.016-1.173-3.331-2.727L.436 15.27C1.862 20.307 6.486 24 11.979 24c6.627 0 11.999-5.373 11.999-12S18.605 0 11.979 0zM7.54 18.21l-1.473-.61c.262.543.714.999 1.314 1.25 1.297.539 2.793-.076 3.332-1.375.263-.63.264-1.319.005-1.949s-.75-1.121-1.377-1.383c-.624-.26-1.29-.249-1.878-.03l1.523.63c.956.4 1.409 1.5 1.009 2.455-.397.957-1.497 1.41-2.454 1.012H7.54zm11.415-9.303c0-1.662-1.353-3.015-3.015-3.015-1.665 0-3.015 1.353-3.015 3.015 0 1.665 1.35 3.015 3.015 3.015 1.663 0 3.015-1.35 3.015-3.015zm-5.273-.005c0-1.252 1.013-2.266 2.265-2.266 1.249 0 2.266 1.014 2.266 2.266 0 1.251-1.017 2.265-2.266 2.265-1.253 0-2.265-1.014-2.265-2.265z" />
              </svg>
            </a>
          </div>
        </div>
      </aside>

      <main className="main">
        <div className="stage">
          {selected
            ? selected.kind === 'live2d'
              ? <Live2DViewer key={selected.id} ref={viewerRef} model={selected} background={background} backgroundTransform={backgroundTransform} showFrame={showFrame} frameOnly={frameOnly} />
              : <SpineViewer
                key={`${selected.id}|${viewerLayers ? viewerLayers.map((item) => item.id).join(',') : 'single'}`}
                ref={viewerRef}
                model={selected}
                layers={viewerLayers}
                mainId={selected.id}
                background={background}
                backgroundTransform={backgroundTransform}
                showFrame={showFrame}
                frameOnly={frameOnly}
              />
            : loading
              ? <div className="stage-loading"><span className="viewer-spinner" aria-hidden="true" /> {t('stage.loading')}</div>
              : <div className="empty">{t('stage.empty')}</div>}
          {dialogue && <div className="dialogue-bubble" role="status">{dialogue}</div>}
        </div>
        {selected && (
          <div className="path-bar">
            <strong>{selected.name}</strong>
            <span>{selected.sub}</span>
            <code>{selected.local ? selected.file : (selected.settingsUrl || selected.skeletonUrl)}</code>
            <span className="path-actions">
              <button
                className="bar-button"
                disabled={!selected.dialogueUrl}
                title={selected.dialogueUrl ? t('bar.dialogue') : t('bar.dialogueNone')}
                onClick={showDialogue}
              >
                {t('bar.dialogue')}
              </button>
              <button className={'bar-button' + (showFrame ? ' active' : '')} onClick={toggleShowFrame}>{t('bar.frame', { state: showFrame ? t('common.show') : t('common.hide') })}</button>
              <button className={'bar-button' + (frameOnly ? ' active' : '')} title={t('bar.frameOnlyTip')} onClick={toggleFrameOnly}>{t('bar.frameOnly', { state: frameOnly ? t('common.on') : t('common.off') })}</button>
              <button className={'bar-button' + (backgroundOpen ? ' active' : '')} onClick={() => setBackgroundOpen((value) => !value)}>{t('bar.background', { suffix: background ? t('bar.backgroundSet') : '' })}</button>
              <button className="bar-button primary" onClick={() => setExportOpen(true)}>{t('bar.exportVideo')}</button>
            </span>
          </div>
        )}
      </main>

      {dropActive && <div className="drop-overlay"><div className="drop-card">{t('drop.hint')}</div></div>}

      {backgroundOpen && selected && (
        <BackgroundPanel
          sources={allBackgrounds}
          source={background}
          transform={backgroundTransform}
          bgColor={bgColor}
          onBgColorChange={setBgColor}
          onSourceChange={changeBackground}
          onUpload={uploadBackground}
          onTransform={setBackgroundTransform}
          onWidthChange={changeWidth}
          onPreset={(mode) => setBackgroundTransform((current) => ({
            ...current,
            ...fitBackground(background, mode),
            x: 0,
            y: 0,
          }))}
          onReset={() => changeBackground(background, { keepObjectUrl: objectUrlRef.current !== null })}
          onClose={() => setBackgroundOpen(false)}
        />
      )}

      {exportOpen && selected && (
        <ExportPanel
          key={`${selected.id}|${composite}`}
          api={viewerRef.current}
          model={selected}
          backgroundSource={background}
          backgroundTransform={backgroundTransform}
          backgroundColor={bgColor}
          onClose={() => setExportOpen(false)}
        />
      )}
    </div>
  )
}
