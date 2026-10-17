import { useEffect, useRef, useState } from 'react'
import { t } from './strings'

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
  const [view, setView] = useState({ x: 0, y: 0, zoom: 1 })
  const drag = useRef<{ x: number; y: number } | null>(null)
  // drag state itself lives in the ref above (read/written mid-gesture
  // without a re-render); this just flips the cursor style at drag start/end
  const [dragging, setDragging] = useState(false)
  const down = useRef<{ x: number; y: number } | null>(null)
  // synchronous zoom mirror: wheel handlers read/write it directly, so rapid
  // events compound correctly and the updater below never reads mutable state
  const zoomRef = useRef(1)
  // onZoom triggers a labelZoom band re-render in the parent (SVG rebuild);
  // debounce it trailing ~150ms so a wheel gesture settles before that
  // happens, instead of rebuilding on every band crossing mid-scroll. The
  // transform itself (view.zoom, below) stays synchronous — only this
  // callback is delayed.
  const zoomDebounce = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(zoomDebounce.current), [])
  // "Baked" zoom: during a wheel gesture the map scales via CSS transform
  // (cheap, but the compositor just upscales its cached raster, so Safari
  // shows a blurry map until… never — it does not re-rasterize a will-change
  // layer). Once the gesture settles (same debounce as the label re-render)
  // the zoom is baked into the viewport's real size and the transform scale
  // drops back to ~1, so the SVG is laid out and painted at full resolution.
  const [baked, setBaked] = useState(1)

  return (
    <div
      style={{
        flex: 1,
        overflow: 'hidden',
        position: 'relative',
        cursor: dragging ? 'grabbing' : 'default',
      }}
      onWheel={(e) => {
        onMove?.()
        const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15
        const oldZoom = zoomRef.current
        const zoom = Math.min(20, Math.max(0.2, oldZoom * factor))
        zoomRef.current = zoom
        // anchor zoom to the cursor: keep the world point under it fixed on
        // screen — c.x - (c.x - view.x) * (newZoom/oldZoom), same for y
        const rect = e.currentTarget.getBoundingClientRect()
        const cx = e.clientX - rect.left
        const cy = e.clientY - rect.top
        const ratio = zoom / oldZoom
        setView((v) => ({ x: cx - (cx - v.x) * ratio, y: cy - (cy - v.y) * ratio, zoom }))
        clearTimeout(zoomDebounce.current)
        zoomDebounce.current = setTimeout(() => {
          setBaked(zoom)
          onZoom?.(zoom)
        }, 150)
      }}
      onPointerDown={(e) => {
        down.current = { x: e.clientX, y: e.clientY }
        drag.current = { x: e.clientX - view.x, y: e.clientY - view.y }
        setDragging(true)
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        if (!drag.current) return
        if (down.current && Math.hypot(e.clientX - down.current.x, e.clientY - down.current.y) >= 4) onMove?.()
        // read the ref NOW — the updater runs later, possibly after pointerup
        // has nulled it, and a throw during render unmounts the whole app
        const x = e.clientX - drag.current.x
        const y = e.clientY - drag.current.y
        setView((v) => ({ ...v, x, y }))
      }}
      onPointerUp={(e) => {
        const d0 = down.current
        down.current = null
        if (e.button === 0 && d0 && Math.hypot(e.clientX - d0.x, e.clientY - d0.y) < 4) {
          const svg = e.currentTarget.querySelector('svg')
          const m = svg?.getScreenCTM()
          if (svg && m) {
            const q = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse()) // the viewBox is in metres
            onPick?.({ x: q.x, y: q.y }, { x: e.clientX, y: e.clientY })
          }
        }
        drag.current = null
        setDragging(false)
      }}
      onPointerCancel={() => {
        down.current = null
        drag.current = null
        setDragging(false)
      }}
    >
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
          {t.overlay.generating}
        </div>
      )}
    </div>
  )
}
