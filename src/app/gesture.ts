// Pure gesture math for the map view (no DOM): anchored zoom, pinch, pan, double tap.
export type View = { x: number; y: number; zoom: number }
export type Pt = { x: number; y: number }

export const MIN_ZOOM = 0.2
export const MAX_ZOOM = 20
export const ZOOM_STEP = 1.5
export const WHEEL_STEP = 1.15

const clamp = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z))
const mid = ([a, b]: [Pt, Pt]): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
const dist = ([a, b]: [Pt, Pt]) => Math.hypot(a.x - b.x, a.y - b.y)

/** zoom to `zoom` (clamped) keeping the world point under screen point `c` fixed */
export function anchoredZoom(v: View, zoom: number, c: Pt): View {
  const z = clamp(zoom)
  const r = z / v.zoom
  return { x: c.x - (c.x - v.x) * r, y: c.y - (c.y - v.y) * r, zoom: z }
}

/** two-finger step: scale by the distance ratio about the old midpoint, then follow the midpoint */
export function pinch(v: View, prev: [Pt, Pt], cur: [Pt, Pt]): View {
  const d0 = dist(prev)
  if (d0 === 0) return v
  const m0 = mid(prev)
  const m1 = mid(cur)
  const z = anchoredZoom(v, v.zoom * (dist(cur) / d0), m0)
  return { ...z, x: z.x + m1.x - m0.x, y: z.y + m1.y - m0.y }
}

/** pointer-to-view offset at the start of a one-pointer pan (also the pinch hand-over) */
export const dragOffset = (v: View, p: Pt): Pt => ({ x: p.x - v.x, y: p.y - v.y })
export const panTo = (v: View, offset: Pt, p: Pt): View => ({ ...v, x: p.x - offset.x, y: p.y - offset.y })

type Tap = { t: number; x: number; y: number }
export const isDoubleTap = (prev: Tap | null, cur: Tap) =>
  prev !== null && cur.t - prev.t <= 300 && Math.hypot(cur.x - prev.x, cur.y - prev.y) <= 30

export const doubleTapZoom = (zoom: number) => (zoom >= 10 ? 1 : clamp(zoom * 2))

/** view at load: the S-metre sector square fitted and centred in a cw x ch container (zoom 1) */
export function initialView(cw: number, ch: number, S: number): View {
  const fit = Math.min(cw, ch) / S
  return { x: (cw - S * fit) / 2, y: (ch - S * fit) / 2, zoom: 1 }
}

/** the svg viewBox (metres) of the 2cw x 2ch element (one screen of overscan each side) that shows view `v` */
export function viewBoxFor(v: View, cw: number, ch: number, S: number) {
  const k = (Math.min(cw, ch) / S) * v.zoom
  return { x: (-cw / 2 - v.x) / k, y: (-ch / 2 - v.y) / k, w: (2 * cw) / k, h: (2 * ch) / k }
}

export type Rect = { x: number; y: number; w: number; h: number }

/** the world rect (metres) the cw x ch container shows for view `v` */
export function visibleRectFor(v: View, cw: number, ch: number, S: number): Rect {
  const k = (Math.min(cw, ch) / S) * v.zoom
  return { x: -v.x / k, y: -v.y / k, w: cw / k, h: ch / k }
}

/** the visible rect grown by one screen on every side (3 x 3 screens), clamped to the map */
export function renderWindowFor(v: View, cw: number, ch: number, S: number): Rect {
  const r = visibleRectFor(v, cw, ch, S)
  const x0 = Math.max(0, r.x - r.w), y0 = Math.max(0, r.y - r.h)
  const x1 = Math.min(S, r.x + 2 * r.w), y1 = Math.min(S, r.y + 2 * r.h)
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

export const rectContains = (o: Rect, i: Rect) => i.x >= o.x && i.y >= o.y && i.x + i.w <= o.x + o.w && i.y + i.h <= o.y + o.h

/** lots, buildings, details and parking are drawn from zoom 2 (one pixel is 10 m on a phone at 4 km below that) */
export const detailBandFor = (zoom: number) => zoom >= 2
