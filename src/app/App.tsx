import { useEffect, useMemo, useRef, useState } from 'react'
import type { SectorModel, SectorParams } from '../gen/types'
import { detailCount, overBudget, renderSector } from '../render/svg'
import { drawDetail } from '../render/canvas'
import { getTheme } from '../render/theme'
import type { GenRequest, GenResponse } from './genWorker'
import { KnobPanel } from './KnobPanel'
import { SHAPE_NAMES } from '../gen/lots/shapes'
import { buildingParkingLine, buildingTitle, copyText, describeAt, idLine, landmarkTitle, landValueLine, ownLotLine, parkingLine, type Pick } from './inspect'
import { t } from './strings'
import { debugEnabled, dlog } from './debugLog'
import type { Violation } from '../gen/validate'
import { markersSvg, violationSummary } from './violations'
import { DebugOverlay } from './DebugOverlay'
import { NARROW_QUERY, useNarrow } from './useNarrow'
import { detailBudget, iosWebKit } from './platform'
import { MapView } from './MapView'
import { rectContains, type Rect } from './gesture'
import './app.css'
import { firstLoadTags, stateFromSearch, stateToSearch, type AppState } from './params'
import { materializeTags, resolveTags, type Tag } from './tags'

// ponytail: crypto.getRandomValues is the one non-seeded random — first-visit seed only
function randomSeed(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0]
}

// the URL is rewritten from state; keep ?debug so a reload stays in debug mode
const keepDebug = (q: string) => (debugEnabled ? `${q}${q.includes('?') ? '&' : '?'}debug=1` : q)

export function App() {
  // `applied` drives the visible map + URL. `pendingTags` is the chip
  // staging area — clicking a chip only ever touches this. Reroll is the
  // sole place pendingTags flows into applied (see terrain-v2 tag-staging).
  const [applied, setApplied] = useState<AppState>(() => {
    const loaded = stateFromSearch(window.location.search, randomSeed())
    const narrow = typeof window.matchMedia === 'function' && window.matchMedia(NARROW_QUERY).matches
    return { ...loaded, tags: materializeTags(loaded.seed, [...loaded.tags, ...firstLoadTags(window.location.search, narrow)]) }
  })
  const [pendingTags, setPendingTags] = useState<Tag[]>(applied.tags)
  // display-only, session-scoped (no URL persistence): toggling re-renders
  // the SVG from the existing model with pois filtered out — zero regen
  // off by default until the POI rework (ROADMAP: too many, clustered);
  // revert to true in that round
  const [showPois, setShowPois] = useState(false)
  // export-only knob, session-scoped like showPois — never part of the URL
  const [pngScale, setPngScale] = useState(2)

  // generation runs in a worker (off the main thread) — model is null until
  // the first reply lands, so the initial load shows the busy overlay
  // instead of a blank/frozen page. Each request carries an id; a reply
  // whose id doesn't match the latest sent request is a stale straggler
  // from a superseded params change and is dropped.
  const [model, setModel] = useState<SectorModel | null>(null)
  const [busy, setBusy] = useState(true)
  const [violations, setViolations] = useState<Violation[]>([])
  const workerRef = useRef<Worker | null>(null)
  const requestIdRef = useRef(0)
  const genStart = useRef(0)

  useEffect(() => {
    const worker = new Worker(new URL('./genWorker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (e: MessageEvent<GenResponse>) => {
      if (e.data.id !== requestIdRef.current) return
      dlog(`gen done ${Math.round(performance.now() - genStart.current)} ms model≈${debugEnabled ? JSON.stringify(e.data.model).length >> 10 : 0} kB`)
      if (e.data.violations) { const s = violationSummary(e.data.violations); dlog(s); console.log(s) }
      setViolations(e.data.violations ?? [])
      setModel(e.data.model)
      setBusy(false)
    }
    workerRef.current = worker
    return () => worker.terminate()
  }, [])

  // three seed/tag actions, all routed through the same worker (see the
  // genParams effect below) — see KnobPanel for what each does:
  // Reroll = new random seed AND every tag group freshly re-rolled from it
  // (materializeTags from an empty set — the same full surprise-me roll a
  // bare URL gets), staged tags are discarded, not kept;
  // Update = same seed, apply staged tags as-is;
  // Dice = new random seed, tag set untouched.
  const [sheetOpen, setSheetOpen] = useState(false)
  const reroll = () => {
    setSheetOpen(false)
    const seed = randomSeed()
    const tags = materializeTags(seed, [])
    setPendingTags(tags)
    update({ ...applied, tags, seed })
  }
  const applyUpdate = () => {
    setSheetOpen(false)
    const tags = materializeTags(applied.seed, pendingTags)
    setPendingTags(tags)
    update({ ...applied, tags })
  }
  const rerollSeed = () => update({ ...applied, seed: randomSeed() })

  useEffect(() => {
    window.history.replaceState(null, '', keepDebug(stateToSearch(applied)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const update = (s: AppState) => {
    setApplied(s)
    window.history.replaceState(null, '', keepDebug(stateToSearch(s)))
  }

  // theme is a render-side concern only (see SectorParams) — keyed apart
  // from the generation-relevant fields so a theme switch never re-runs the
  // generator (M5: it used to regenerate the whole sector on every swap)
  const genParams = useMemo(
    () => ({ seed: applied.seed, pack: applied.pack, ...resolveTags(applied.tags) }),
    [applied.seed, applied.pack, applied.tags],
  )
  const params: SectorParams = useMemo(
    () => ({ ...genParams, theme: applied.theme }),
    [genParams, applied.theme],
  )

  // generation itself only depends on genParams — post to the worker on
  // change, tagging the request so a stale reply (superseded by a newer
  // params change before it comes back) never clobbers a fresher one
  useEffect(() => {
    const id = ++requestIdRef.current
    setBusy(true)
    genStart.current = performance.now()
    dlog(`gen start seed=${genParams.seed} size=${genParams.size}`)
    workerRef.current?.postMessage({ id, params: genParams, validate: debugEnabled } satisfies GenRequest)
  }, [genParams])

  // semantic zoom: labels re-render per zoom band (1|2|4|8) so more of them
  // fit as you zoom in; generation itself never re-runs for this
  // level of detail: the svg holds only the detail inside `window` (visible rect plus one screen),
  // and over one budget (platform.ts: 4000 iOS, 40000 elsewhere, in emitted subpaths) the svg draws no detail group at all and a
  // canvas layer draws lots and buildings instead — iOS crashes repainting ~1 MB of svg per step.
  // No window yet = the whole map.
  const [lod, setLod] = useState<{ labelZoom: number; window?: Rect }>({ labelZoom: 1 })
  // a map of another size: the window is in the old map's metres, drop it (MapView re-fits and emits a new one)
  const sizeM = model?.meta.sizeM
  const [lodSize, setLodSize] = useState(sizeM)
  if (lodSize !== sizeM) {
    setLodSize(sizeM)
    setLod({ labelZoom: 1 })
  }
  // keep the rendered window while the view stays inside it with the same label band — unless the budget
  // verdict for the new window differs: zooming in never leaves the window, so without this a window
  // rendered over the budget would stay a bitmap at every deeper zoom
  const onView = (v: { labelZoom: number; visible: Rect; window: Rect }) =>
    setLod((o) => {
      if (o.labelZoom !== v.labelZoom || !o.window || !rectContains(o.window, v.visible)) return { labelZoom: v.labelZoom, window: v.window }
      if (model && overBudget(model, o.window, detailBudget) !== overBudget(model, v.window, detailBudget)) return { labelZoom: v.labelZoom, window: v.window }
      return o
    })
  // memoized so the {...model} spread doesn't mint a new object every App
  // re-render while POIs are hidden (would invalidate the svg memo below)
  const visibleModel = useMemo(
    () => (model ? (showPois ? model : { ...model, pois: [] }) : null),
    [model, showPois],
  )
  const svg = useMemo(
    () => {
      if (!visibleModel) return ''
      const t0 = performance.now()
      const S = visibleModel.meta.sizeM
      const w = lod.window ?? { x: 0, y: 0, w: S, h: S }
      const out = renderSector(visibleModel, getTheme(params.theme), { labelZoom: lod.labelZoom, interactive: true, window: w, detailBudget })
      if (debugEnabled) dlog(`render window=(${Math.round(w.x)},${Math.round(w.y)},${Math.round(w.w)},${Math.round(w.h)}) detail=${/data-(buildings|lots)=/.test(out) ? 'on' : 'off'} count=${detailCount(visibleModel, w)} ${out.length >> 10} kB ${Math.round(performance.now() - t0)} ms labelZoom=${lod.labelZoom} raster=${overBudget(visibleModel, w, detailBudget) ? 'on' : 'off'}`)
      return violations.length ? out.slice(0, out.lastIndexOf('</svg>')) + markersSvg(violations, S) + '</svg>' : out
    },
    [visibleModel, params.theme, lod, violations],
  )

  // over the budget the svg drops lots and buildings; MapView draws them as a bitmap instead
  const over = !!visibleModel && !!lod.window && overBudget(visibleModel, lod.window, detailBudget)
  const raster = useMemo(
    () => (over && visibleModel ? (ctx: CanvasRenderingContext2D, box: Rect, w: number, h: number) => drawDetail(ctx, visibleModel, getTheme(params.theme), box, w, h) : null),
    [over, visibleModel, params.theme],
  )

  // click-to-inspect popover; Escape or a click on bare ground closes it
  const narrow = useNarrow()
  const [pick, setPick] = useState<{ pick: Pick; at: { x: number; y: number }; p: { x: number; y: number } } | null>(null)
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setPick(null)
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [])
  useEffect(() => setPick(null), [model])
  const onPick = (p: { x: number; y: number }, at: { x: number; y: number }) => {
    setSheetOpen(false)
    const r = model && describeAt(model, p)
    setPick(r && (r.building || r.landmark || r.lot || r.arcology || r.megablock) ? { pick: r, at, p } : null)
  }

  const exportName = `sprawlforge-sector-${params.seed}`
  // ponytail: jspdf pulls ~688kB into the main chunk — defer the whole
  // exports module to the click that actually needs it
  const onExport = async (kind: 'svg' | 'png' | 'pdf') => {
    if (!visibleModel) return
    const m = await import('./exports')
    // exports always use base label sizing, independent of viewport zoom;
    // WYSIWYG — exports match what's on screen, POIs included or not
    const exportSvg = renderSector(visibleModel, getTheme(params.theme))
    switch (kind) {
      case 'svg':
        m.downloadSvg(exportSvg, exportName)
        break
      case 'png':
        await m.downloadPng(exportSvg, Math.min(pngScale, iosWebKit ? 2 : pngScale), exportName)
        break
      case 'pdf':
        await m.downloadPdf(exportSvg, exportName)
        break
    }
  }

  return (
    <div className="app">
      {debugEnabled && <DebugOverlay />}
      <KnobPanel
        applied={applied}
        pendingTags={pendingTags}
        busy={busy}
        showPois={showPois}
        pngScale={pngScale}
        onChange={update}
        onPendingTagsChange={setPendingTags}
        onReroll={reroll}
        onUpdate={applyUpdate}
        onDice={rerollSeed}
        onShowPoisChange={setShowPois}
        onPngScaleChange={setPngScale}
        onExport={onExport}
        sheetOpen={sheetOpen}
        onSheetToggle={() => { setPick(null); setSheetOpen((o) => !o) }}
      />
      <MapView
        svg={svg}
        busy={busy}
        onPick={onPick}
        onMove={() => setPick(null)}
        onView={onView}
        raster={raster}
      />
      {pick && (
        <div
          data-popover
          className="popover"
          style={narrow ? undefined : { left: Math.min(pick.at.x + 12, window.innerWidth - 272), top: Math.min(pick.at.y + 12, window.innerHeight - 140), maxWidth: 260 }}
        >
          <button type="button" aria-label={t.inspect.closeCard} data-popover-close onClick={() => setPick(null)}>×</button>
          {pick.pick.arcology || pick.pick.megablock ? (
            <>
              <div><b>{pick.pick.arcology ? t.inspect.arcology : t.inspect.megablock}</b></div>
              <div>{(pick.pick.arcology ?? pick.pick.megablock)!.name}</div>
              {pick.pick.arcology && <div>{t.inspect.design}: {pick.pick.arcology.design} · {t.inspect.access}: {pick.pick.arcology.access}</div>}
            </>
          ) : pick.pick.landmark ? (
            <>
              <div><b>{landmarkTitle(pick.pick.landmark)}</b></div>
              <div>{pick.pick.landmark.name}</div>
            </>
          ) : (
            <>
              <div>
                <b>{pick.pick.building && pick.pick.block && pick.pick.district ? buildingTitle(pick.pick.building, pick.pick.block, pick.pick.district) : (pick.pick.lot && model && parkingLine(pick.pick.lot, model)) || t.inspect.noBuilding}</b>
              </div>
              {pick.pick.building && <div>{`${pick.pick.building.shape} ${SHAPE_NAMES[pick.pick.building.shape] ?? ''}`.trim()}</div>}
              {pick.pick.block && <div>{t.inspect.fabric}: {pick.pick.block.style}</div>}
              {pick.pick.block && landValueLine(pick.pick.block) && <div>{landValueLine(pick.pick.block)}</div>}
              {pick.pick.building && buildingParkingLine(pick.pick.building) && <div>{buildingParkingLine(pick.pick.building)}</div>}
              {pick.pick.building && model && ownLotLine(pick.pick.building, pick.pick.lot, model) && <div>{ownLotLine(pick.pick.building, pick.pick.lot, model)}</div>}
              {pick.pick.lot && !pick.pick.building && !pick.pick.lot.layout && !pick.pick.lot.apron && <div>{t.inspect.lot}: {pick.pick.lot.kind}</div>}
            </>
          )}
          {pick.pick.district && <div>{t.inspect.district}: {pick.pick.district.name} ({pick.pick.district.zone})</div>}
          <div
            title={t.inspect.copy}
            onClick={(e) => { void copyText(e.currentTarget.textContent ?? '') }}
            style={{ font: '11px/1.4 ui-monospace, monospace', color: '#666', pointerEvents: 'auto', userSelect: 'text', cursor: 'pointer' }}
          >
            {idLine(pick.pick, pick.p)}
          </div>
        </div>
      )}
    </div>
  )
}
