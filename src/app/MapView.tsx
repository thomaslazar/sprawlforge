import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { t } from './strings'
import { dlog } from './debugLog'
import { splitDetail } from '../render/svg'
import { scaleBar } from './scale'
import { anchoredZoom, dragOffset, doubleTapZoom, initialView, isDoubleTap, pinch, panTo, viewBoxFor, renderWindowFor, visibleRectFor, clampRect, resizeView, ZOOM_STEP, WHEEL_STEP, type Pt, type Rect, type View } from './gesture'

const rasterIds = new WeakMap<object, number>()
let rasterSeq = 0
/** a stable number per callback identity, for the redraw key */
const rasterId = (f: object): number => {
  let i = rasterIds.get(f)
  if (i === undefined) rasterIds.set(f, (i = ++rasterSeq))
  return i
}

export function MapView({
  svg,
  busy,
  onView,
  onPick,
  onMove,
  raster,
}: {
  svg: string
  busy?: boolean
  /** at every settle (zoom and pan): the label band, the visible world rect and the render window around it */
  onView?: (v: { labelZoom: number; visible: Rect; window: Rect }) => void
  /** a click (pointer moved < 4 px): map metres under it, plus the client position for the popover */
  onPick?: (p: { x: number; y: number }, at: { x: number; y: number }) => void
  /** the map is being panned (past the click threshold) or zoomed */
  onMove?: () => void
  /** over the detail budget: draws the window's lots and buildings into the canvas layer (w x h device px covering box); null under it */
  raster?: ((ctx: CanvasRenderingContext2D, box: Rect, w: number, h: number) => { lots: number; buildings: number; details: number }) | null
}) {
  const [view, setView] = useState<View>({ x: 0, y: 0, zoom: 1 })
  // synchronous view mirror: gesture handlers read/write it directly, so rapid
  // events compound correctly and never read stale state
  const viewRef = useRef<View>(view)
  const setBoth = (v: View) => {
    viewRef.current = v
    setView(v)
  }
  const containerRef = useRef<HTMLDivElement>(null)
  const drag = useRef<Pt | null>(null)
  // drag state itself lives in the ref above (read/written mid-gesture
  // without a re-render); this just flips the cursor style at drag start/end
  const [dragging, setDragging] = useState(false)
  const [secs, setSecs] = useState(0)
  useEffect(() => {
    setSecs(0)
    if (!busy) return
    const id = setInterval(() => setSecs((n) => n + 1), 1000)
    return () => clearInterval(id)
  }, [busy])
  const down = useRef<Pt | null>(null) // client position of the first pointerdown (click threshold)
  const pointers = useRef(new Map<number, Pt>()) // container-relative
  const pinching = useRef(false)
  const pinchLogged = useRef(false) // one pinch log per gesture, not per move
  const panFrom = useRef<View | null>(null)
  const prevPair = useRef<[Pt, Pt] | null>(null)
  const lastTap = useRef<{ t: number; x: number; y: number } | null>(null)
  // onView can trigger an svg re-render in the parent (SVG rebuild);
  // debounce it trailing ~150ms so a zoom gesture settles before that
  // happens, instead of rebuilding on every band crossing mid-gesture. The
  // transform itself (view.zoom, below) stays synchronous — only this
  // callback is delayed.
  const zoomDebounce = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(zoomDebounce.current), [])
  // "Baked" zoom: during a gesture the map scales via CSS transform relative to
  // bakedView (cheap, but the compositor only upscales its cached raster). After
  // the settle (same debounce as the label re-render) the view is baked into the
  // SVG's viewBox and the transform drops back to identity, so the SVG repaints
  // sharp. The element itself stays 2x the viewport (half a screen of overscan per side,
  // so a drag shows no edge before the settle) at every zoom: growing it with the
  // zoom makes a multi-thousand-px composited layer, and Safari runs out of
  // tile memory (black patterns, then the page is killed; iPhone 12 mini).
  const [bakedView, setBakedView] = useState<View>(view)
  const bakedRef = useRef<View>(view) // handlers read this, not the state
  // stable prop objects: React 19 rewrites innerHTML whenever the object identity changes
  const { base, top } = useMemo(() => {
    const s = splitDetail(svg)
    return { base: { __html: s.base }, top: { __html: s.top } }
  }, [svg])
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const drawnKey = useRef('')
  const [size, setSize] = useState({ cw: 0, ch: 0 })
  // sector side in metres: the svg's own viewBox is "0 0 S S"
  const S = useMemo(() => Number(/viewBox="0 0 ([\d.]+)/.exec(svg)?.[1]) || 1, [svg])
  const sizeRef = useRef({ cw: 0, ch: 0 })
  const SRef = useRef(S)
  SRef.current = S
  const reanchor = (v: View) => {
    viewRef.current = v
    setView(v)
    setBakedView(v)
    bakedRef.current = v
    settleRef.current()
  }
  useLayoutEffect(() => {
    const el = containerRef.current!
    const ro = new ResizeObserver(() => {
      const n = { cw: el.clientWidth, ch: el.clientHeight }
      if (!n.cw || !n.ch) return
      const o = sizeRef.current
      sizeRef.current = n
      setSize(n)
      // first size: fit the map; later (rotation, window resize): keep the map where it was, then re-emit the window
      reanchor(o.cw && o.ch ? resizeView(viewRef.current, o, n) : initialView(n.cw, n.ch, SRef.current))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // a map of another size (size tag): its metres differ, so fit it again
  useEffect(() => {
    const { cw, ch } = sizeRef.current
    if (cw && ch) reanchor(initialView(cw, ch, S))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [S])
  // layout effect: the svg nodes are replaced only when the svg string changes (base/top, viewBox back to 0 0 S S); re-bake the viewBox before paint
  useLayoutEffect(() => {
    const svgs = containerRef.current?.querySelectorAll('svg')
    if (!svgs?.length || !size.cw || !size.ch) return
    const b = viewBoxFor(bakedView, size.cw, size.ch, S)
    const vb = `${b.x} ${b.y} ${b.w} ${b.h}`
    if (svgs[0].getAttribute('viewBox') !== vb) {
      svgs.forEach((el) => el.setAttribute('viewBox', vb))
      const t0 = performance.now()
      dlog(`bake view=(${Math.round(bakedView.x)},${Math.round(bakedView.y)},${bakedView.zoom.toFixed(2)}) viewBox=${vb}`)
      requestAnimationFrame(() => requestAnimationFrame(() => dlog(`painted ${Math.round(performance.now() - t0)} ms after bake`)))
    }
    // the bitmap layer covers the same 2cw x 2ch element; device px capped at 2x and 8 Mpx
    const cv = canvasRef.current
    const ctx = cv?.getContext('2d')
    if (!cv || !ctx) return
    let dpr = Math.min(window.devicePixelRatio || 1, 2)
    dpr = Math.min(dpr, Math.sqrt(8e6 / (4 * size.cw * size.ch)))
    const [w, h] = [Math.round(2 * size.cw * dpr), Math.round(2 * size.ch * dpr)]
    if (cv.width !== w || cv.height !== h) {
      cv.width = w // clears the canvas
      cv.height = h
      drawnKey.current = ''
    }
    if (!raster) {
      if (drawnKey.current !== 'off') { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, w, h) } // drawDetail leaves its world transform on the context
      drawnKey.current = 'off'
      delete cv.dataset.lots; delete cv.dataset.buildings; delete cv.dataset.details
      return
    }
    const key = `${vb}|${w}x${h}|${rasterId(raster)}`
    if (drawnKey.current === key) return
    drawnKey.current = key
    const t0 = performance.now()
    const r = raster(ctx, b, w, h)
    Object.assign(cv.dataset, { lots: String(r.lots), buildings: String(r.buildings), details: String(r.details) }) // uicheck hook
    dlog(`raster ${r.lots} lots ${r.buildings} buildings ${Math.round(performance.now() - t0)} ms`)
  }, [bakedView, size, S, base, top, raster]) // re-bakes and redraws on a new svg, view, size or raster

  // live scale overlay: px per metre read off the rendered svg (CSS transform + viewBox fit included)
  const [bar, setBar] = useState(() => scaleBar(0))
  useEffect(() => {
    const measure = () => {
      const n = scaleBar(containerRef.current?.querySelector('svg')?.getScreenCTM()?.a ?? 0)
      setBar((o) => (o.label === n.label && o.px === n.px ? o : n))
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [view, bakedView, svg, size])

  const bake = () => {
    const v = viewRef.current
    setBakedView(v)
    bakedRef.current = v
    const el = containerRef.current
    if (!el) return
    const [cw, ch] = [el.clientWidth, el.clientHeight]
    onView?.({
      labelZoom: Math.min(8, Math.max(1, 2 ** Math.floor(Math.log2(v.zoom)))),
      visible: clampRect(visibleRectFor(v, cw, ch, S), S), // the part of the map on screen: the window is clamped too
      window: renderWindowFor(v, cw, ch, S),
    })
  }
  // the one settle path: wheel and buttons at once, a gesture when its last finger lifts
  const settle = () => {
    if (pointers.current.size > 0) return
    clearTimeout(zoomDebounce.current)
    zoomDebounce.current = setTimeout(bake, 150)
  }
  // a bake mid-gesture costs one repaint; a layer scaled past 2x or dragged past the overscan
  // costs more (iPhone 12 mini dies on a long pinch, 2026-12-02)
  const bakeIfFar = (v: View) => {
    const b = bakedRef.current
    const k = v.zoom / b.zoom
    const { cw, ch } = sizeRef.current
    if (k >= 2 || k <= 0.5 || Math.abs(v.x - b.x * k) > cw / 2 || Math.abs(v.y - b.y * k) > ch / 2) {
      clearTimeout(zoomDebounce.current)
      bake()
    }
  }
  const settleRef = useRef(settle)
  settleRef.current = settle
  const applyZoom = (zoom: number, c: Pt, via: 'wheel' | 'dbltap' | 'button') => {
    onMove?.()
    dlog(`zoom ${viewRef.current.zoom.toFixed(2)}→${zoom.toFixed(2)} via ${via}`)
    const nv = anchoredZoom(viewRef.current, zoom, c)
    setBoth(nv)
    settle()
  }
  // wheel and trackpad pinch on a native non-passive listener: React's onWheel is passive, so a pinch (ctrl+wheel; Safari: gesture events) zoomed the whole page
  const wheelZoom = useRef((_zoom: number, _e: { clientX: number; clientY: number }) => {})
  wheelZoom.current = (zoom, e) => applyZoom(zoom, local(e), 'wheel')
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    let scale = 0 // Safari's gesture scale at the last event, 0 outside a gesture
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      if (scale && e.ctrlKey) return // the gesture events carry this pinch
      const z = viewRef.current.zoom
      wheelZoom.current(e.ctrlKey ? z * Math.exp(-e.deltaY * 0.01) : z * (e.deltaY < 0 ? WHEEL_STEP : 1 / WHEEL_STEP), e)
    }
    const start = (e: Event) => { e.preventDefault(); scale = 1 }
    const change = (e: Event) => {
      e.preventDefault()
      const g = e as Event & { scale: number; clientX: number; clientY: number }
      wheelZoom.current((viewRef.current.zoom * g.scale) / (scale || 1), g)
      scale = g.scale
    }
    const end = (e: Event) => { e.preventDefault(); scale = 0 }
    el.addEventListener('wheel', wheel, { passive: false })
    el.addEventListener('gesturestart', start)
    el.addEventListener('gesturechange', change)
    el.addEventListener('gestureend', end)
    return () => {
      el.removeEventListener('wheel', wheel)
      el.removeEventListener('gesturestart', start)
      el.removeEventListener('gesturechange', change)
      el.removeEventListener('gestureend', end)
    }
  }, [])
  const local = (e: { clientX: number; clientY: number }): Pt => {
    const r = containerRef.current!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  const centre = (): Pt => {
    const r = containerRef.current!.getBoundingClientRect()
    return { x: r.width / 2, y: r.height / 2 }
  }
  const pair = (): [Pt, Pt] => {
    const [a, b] = [...pointers.current.values()]
    return [a, b]
  }
  // remove a pointer; the remaining one(s) continue without a jump
  const release = (id: number) => {
    if (!pointers.current.delete(id)) return
    if (pointers.current.size >= 2) prevPair.current = pair()
    else if (pointers.current.size === 1) drag.current = dragOffset(viewRef.current, [...pointers.current.values()][0])
    else {
      const f = panFrom.current
      const v = viewRef.current
      const changed = !!f && (f.x !== v.x || f.y !== v.y || f.zoom !== v.zoom)
      if (f && !pinching.current && (f.x !== viewRef.current.x || f.y !== viewRef.current.y)) dlog(`pan end dx=${Math.round(viewRef.current.x - f.x)} dy=${Math.round(viewRef.current.y - f.y)}`)
      panFrom.current = null
      pinching.current = false
      pinchLogged.current = false
      prevPair.current = null
      drag.current = null
      down.current = null
      setDragging(false)
      if (changed) settle()
    }
  }
  const stop = (e: React.PointerEvent) => e.stopPropagation()

  // gesture transform about the screen origin: a screen point p moves to view + r * (p - baked)
  const r = view.zoom / bakedView.zoom
  return (
    <div
      ref={containerRef}
      className="map"
      style={{
        cursor: dragging ? 'grabbing' : 'default',
        touchAction: 'none',
      }}
      onContextMenu={(e) => e.preventDefault()} // the right button pans
      onPointerDown={(e) => {
        const p = local(e)
        pointers.current.set(e.pointerId, p)
        e.currentTarget.setPointerCapture(e.pointerId)
        if (pointers.current.size === 1) {
          down.current = { x: e.clientX, y: e.clientY }
          const pan = e.pointerType !== 'mouse' || e.button === 2 // a mouse pans with the right button, its left button picks (user 2026-12-08); touch and pen drag
          drag.current = pan ? dragOffset(viewRef.current, p) : null
          panFrom.current = viewRef.current
          setDragging(pan)
        } else {
          if (pointers.current.size === 2) {
            pinching.current = true
            onMove?.()
            prevPair.current = pair()
          }
          down.current = null
        }
      }}
      onPointerMove={(e) => {
        if (!pointers.current.has(e.pointerId)) return
        const p = local(e)
        pointers.current.set(e.pointerId, p)
        if (pointers.current.size >= 2) {
          const prev = prevPair.current
          if (!prev) return
          const cur = pair()
          prevPair.current = cur
          const nv = pinch(viewRef.current, prev, cur)
          if (nv.zoom !== viewRef.current.zoom && !pinchLogged.current) { pinchLogged.current = true; dlog(`zoom ${viewRef.current.zoom.toFixed(2)}→${nv.zoom.toFixed(2)} via pinch`) }
          setBoth(nv)
          bakeIfFar(nv)
          settle()
          return
        }
        if (!drag.current) return
        if (down.current && Math.hypot(e.clientX - down.current.x, e.clientY - down.current.y) >= 4) {
          lastTap.current = null // a drag between two taps breaks the double tap
          onMove?.()
        }
        const nv = panTo(viewRef.current, drag.current, p)
        setBoth(nv)
        bakeIfFar(nv)
        settle() // pan bakes too: the element is viewport-sized, so a moved window must be re-rendered
      }}
      onPointerUp={(e) => {
        const d0 = down.current
        const wasPinching = pinching.current
        if (e.button === 0 && d0 && !wasPinching && Math.hypot(e.clientX - d0.x, e.clientY - d0.y) < 4) {
          const p = local(e)
          const tap = { t: e.timeStamp, x: p.x, y: p.y }
          if (isDoubleTap(lastTap.current, tap)) {
            lastTap.current = null
            applyZoom(doubleTapZoom(viewRef.current.zoom), p, 'dbltap')
          } else {
            lastTap.current = tap
            const svg = e.currentTarget.querySelector('svg')
            const m = svg?.getScreenCTM()
            if (svg && m) {
              const q = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse()) // the viewBox is in metres
              onPick?.({ x: q.x, y: q.y }, { x: e.clientX, y: e.clientY })
            }
          }
        }
        release(e.pointerId)
      }}
      onPointerCancel={(e) => release(e.pointerId)}
      onLostPointerCapture={(e) => release(e.pointerId)}
    >
      <div
        className="zoom-buttons"
        style={{ zIndex: 1 }}
        onPointerDown={stop}
        onPointerUp={stop}
      >
        <button type="button" aria-label={t.map.zoomIn} onClick={() => applyZoom(viewRef.current.zoom * ZOOM_STEP, centre(), 'button')}>
          +
        </button>
        <button type="button" aria-label={t.map.zoomOut} onClick={() => applyZoom(viewRef.current.zoom / ZOOM_STEP, centre(), 'button')}>
          −
        </button>
      </div>
      <div
        className="map-viewport"
        style={{
          transform: `translate(${view.x - bakedView.x * r}px, ${view.y - bakedView.y * r}px) scale(${r})`,
          transformOrigin: `${size.cw / 2}px ${size.ch / 2}px`, // the screen origin, in element coordinates (overscan is half a screen)
        }}
      >
        <div className="map-layer" dangerouslySetInnerHTML={base} />
        <canvas className="map-detail" ref={canvasRef} />
        <div className="map-layer" dangerouslySetInnerHTML={top} />
      </div>
      {bar.label && (
        <div className="scale-bar" role="img" aria-label={t.map.scale}>
          <span style={{ width: `${bar.px}px` }} />
          {bar.label}
        </div>
      )}
      {busy && (
        // pointerEvents: 'none' — a generation in flight must never block
        // pan/drag on the (still visible, now slightly dimmed) previous map
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'rgba(0, 0, 0, 0.35)',
            color: '#fff',
            fontSize: 18,
            pointerEvents: 'none',
          }}
        >
          {secs >= 2 ? t.overlay.generatingSecs(secs) : t.overlay.generating}
        </div>
      )}
    </div>
  )
}
