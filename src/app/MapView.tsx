import { useEffect, useRef, useState } from 'react'
import { t } from './strings'
import { scaleBar } from './scale'
import { anchoredZoom, dragOffset, doubleTapZoom, isDoubleTap, pinch, panTo, ZOOM_STEP, WHEEL_STEP, type Pt, type View } from './gesture'

export function MapView({
  svg,
  busy,
  onZoom,
  onPick,
  onMove,
}: {
  svg: string
  busy?: boolean
  onZoom?: (zoom: number) => void
  /** a click (pointer moved < 4 px): map metres under it, plus the client position for the popover */
  onPick?: (p: { x: number; y: number }, at: { x: number; y: number }) => void
  /** the map is being panned (past the click threshold) or zoomed */
  onMove?: () => void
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
  const prevPair = useRef<[Pt, Pt] | null>(null)
  const lastTap = useRef<{ t: number; x: number; y: number } | null>(null)
  // onZoom triggers a labelZoom band re-render in the parent (SVG rebuild);
  // debounce it trailing ~150ms so a zoom gesture settles before that
  // happens, instead of rebuilding on every band crossing mid-gesture. The
  // transform itself (view.zoom, below) stays synchronous — only this
  // callback is delayed.
  const zoomDebounce = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(zoomDebounce.current), [])
  // "Baked" zoom: during a zoom gesture the map scales via CSS transform
  // (cheap, but the compositor just upscales its cached raster, so Safari
  // shows a blurry map until… never — it does not re-rasterize a will-change
  // layer). Once the gesture settles (same debounce as the label re-render)
  // the zoom is baked into the viewport's real size and the transform scale
  // drops back to ~1, so the SVG is laid out and painted at full resolution.
  const [baked, setBaked] = useState(1)

  // live scale overlay: px per metre read off the rendered svg (CSS transform + viewBox fit included)
  const [bar, setBar] = useState(() => scaleBar(0))
  useEffect(() => {
    const measure = () => setBar(scaleBar(containerRef.current?.querySelector('svg')?.getScreenCTM()?.a ?? 0))
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [view, baked, svg])

  // the one settle path (wheel, pinch, double tap, buttons)
  const settle = (zoom: number) => {
    clearTimeout(zoomDebounce.current)
    zoomDebounce.current = setTimeout(() => {
      setBaked(zoom)
      onZoom?.(zoom)
    }, 150)
  }
  const applyZoom = (zoom: number, c: Pt) => {
    onMove?.()
    const nv = anchoredZoom(viewRef.current, zoom, c)
    setBoth(nv)
    settle(nv.zoom)
  }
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
      pinching.current = false
      prevPair.current = null
      drag.current = null
      down.current = null
      setDragging(false)
    }
  }
  const stop = (e: React.PointerEvent) => e.stopPropagation()

  return (
    <div
      ref={containerRef}
      className="map"
      style={{
        cursor: dragging ? 'grabbing' : 'default',
        touchAction: 'none',
      }}
      onWheel={(e) => applyZoom(viewRef.current.zoom * (e.deltaY < 0 ? WHEEL_STEP : 1 / WHEEL_STEP), local(e))}
      onPointerDown={(e) => {
        const p = local(e)
        pointers.current.set(e.pointerId, p)
        e.currentTarget.setPointerCapture(e.pointerId)
        if (pointers.current.size === 1) {
          down.current = { x: e.clientX, y: e.clientY }
          drag.current = dragOffset(viewRef.current, p)
          setDragging(true)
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
          setBoth(nv)
          settle(nv.zoom)
          return
        }
        if (!drag.current) return
        if (down.current && Math.hypot(e.clientX - down.current.x, e.clientY - down.current.y) >= 4) {
          lastTap.current = null // a drag between two taps breaks the double tap
          onMove?.()
        }
        setBoth(panTo(viewRef.current, drag.current, p))
      }}
      onPointerUp={(e) => {
        const d0 = down.current
        const wasPinching = pinching.current
        if (e.button === 0 && d0 && !wasPinching && Math.hypot(e.clientX - d0.x, e.clientY - d0.y) < 4) {
          const p = local(e)
          const tap = { t: e.timeStamp, x: p.x, y: p.y }
          if (isDoubleTap(lastTap.current, tap)) {
            lastTap.current = null
            applyZoom(doubleTapZoom(viewRef.current.zoom), p)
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
        <button type="button" aria-label={t.map.zoomIn} onClick={() => applyZoom(viewRef.current.zoom * ZOOM_STEP, centre())}>
          +
        </button>
        <button type="button" aria-label={t.map.zoomOut} onClick={() => applyZoom(viewRef.current.zoom / ZOOM_STEP, centre())}>
          −
        </button>
      </div>
      <div
        className="map-viewport"
        style={{
          transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom / baked})`,
          transformOrigin: '0 0',
          width: `${baked * 100}%`,
          height: `${baked * 100}%`,
          willChange: 'transform',
        }}
        dangerouslySetInnerHTML={{ __html: svg }}
      />
      {bar.label && (
        <div className="scale-bar" aria-label={t.map.scale}>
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
