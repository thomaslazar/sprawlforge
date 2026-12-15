import type { Rng } from './rng'
import * as trig from './math'

export interface Rect { x: number; y: number; w: number; h: number }
export interface Pt { x: number; y: number }

export function insetRect(r: Rect, d: number): Rect | null {
  const w = r.w - 2 * d
  const h = r.h - 2 * d
  if (w <= 0 || h <= 0) return null
  return { x: r.x + d, y: r.y + d, w, h }
}

/** signed area of a ring (positive = counter-clockwise in y-down coords) */
export function ringArea(ring: Pt[]): number {
  let a = 0
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i]
    const q = ring[(i + 1) % ring.length]
    a += p.x * q.y - q.x * p.y
  }
  return a / 2
}

/** even-odd point-in-polygon over a list of rings */
export function pointInRings(p: Pt, rings: Pt[][]): boolean {
  let inside = false
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i]
      const b = ring[j]
      if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x)
        inside = !inside
    }
  }
  return inside
}

/**
 * Exact, y-bucketed equivalent of `pointInRings(p, rings)` for many queries
 * against the same rings: same edge order, same crossing formula, but only
 * the edges whose y-range touches the query's row are tested.
 */
export function ringsContainsFn(rings: ReadonlyArray<ReadonlyArray<readonly [number, number]>>): (p: Pt) => boolean {
  const ax: number[] = [], ay: number[] = [], bx: number[] = [], by: number[] = []
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      ax.push(ring[i][0]); ay.push(ring[i][1]); bx.push(ring[j][0]); by.push(ring[j][1])
    }
  }
  let lo = Infinity, hi = -Infinity
  for (let k = 0; k < ay.length; k++) {
    lo = Math.min(lo, ay[k], by[k])
    hi = Math.max(hi, ay[k], by[k])
  }
  const ROW = 10
  const nRows = Number.isFinite(lo) ? Math.floor((hi - lo) / ROW) + 1 : 0
  const rows: number[][] = Array.from({ length: nRows }, () => [])
  for (let k = 0; k < ay.length; k++) {
    const r0 = Math.floor((Math.min(ay[k], by[k]) - lo) / ROW)
    const r1 = Math.floor((Math.max(ay[k], by[k]) - lo) / ROW)
    for (let r = r0; r <= r1; r++) rows[r].push(k)
  }
  return (p) => {
    const r = Math.floor((p.y - lo) / ROW)
    if (!(r >= 0 && r < nRows)) return false
    let inside = false
    for (const k of rows[r]) {
      if (ay[k] > p.y !== by[k] > p.y && p.x < ((bx[k] - ax[k]) * (p.y - ay[k])) / (by[k] - ay[k]) + ax[k])
        inside = !inside
    }
    return inside
  }
}

export type Box = { x0: number; y0: number; x1: number; y1: number }
export const boxOf = (pts: Pt[]): Box => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const p of pts) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y) }
  return { x0, y0, x1, y1 }
}
/** m — anything closer than this to a box goes through the real clipper */
export const BOX_MARGIN = 0.01

/** does segment a-b touch the margin-inflated box? slab test */
export function segTouchesBox(a: Pt, b: Pt, bx: Box): boolean {
  let t0 = 0, t1 = 1
  for (const [p, d, lo, hi] of [
    [a.x, b.x - a.x, bx.x0 - BOX_MARGIN, bx.x1 + BOX_MARGIN],
    [a.y, b.y - a.y, bx.y0 - BOX_MARGIN, bx.y1 + BOX_MARGIN],
  ]) {
    if (d === 0) { if (p < lo || p > hi) return false; continue }
    let u = (lo - p) / d, v = (hi - p) / d
    if (u > v) [u, v] = [v, u]
    t0 = Math.max(t0, u); t1 = Math.min(t1, v)
    if (t0 > t1) return false
  }
  return true
}

/**
 * The old polygon-clipping snapped any coordinate within ~1 ulp of one it has already
 * seen (per axis, whatever the y of the other point). Returns a test for "does
 * a coordinate of these points sit within `tol` of any x or y of `others`":
 * when it does not, leaving `others` out of a clip cannot change the result.
 */
export function makeNearTieCheck(others: Array<readonly [number, number]>, tol = 1e-9): (pts: Array<readonly [number, number]>) => boolean {
  const xs = Float64Array.from(others, (p) => p[0]).sort()
  const ys = Float64Array.from(others, (p) => p[1]).sort()
  const near = (sorted: Float64Array, v: number): boolean => {
    let lo = 0, hi = sorted.length
    while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m] < v - tol) lo = m + 1; else hi = m }
    return lo < sorted.length && sorted[lo] <= v + tol
  }
  return (pts) => pts.some((p) => near(xs, p[0]) || near(ys, p[1]))
}

export interface Cut { axis: 'x' | 'y'; strip: Rect }

export interface BspOpts { minCell: number; gap: number; jitter: number; rng: Rng }

export function bspSplit(rect: Rect, opts: BspOpts): { cells: Rect[]; cuts: Cut[] } {
  const cells: Rect[] = []
  const cuts: Cut[] = []
  const recurse = (r: Rect): void => {
    const longer = Math.max(r.w, r.h)
    if (longer < 2 * opts.minCell + opts.gap) {
      cells.push(r)
      return
    }
    // split across the longer side; 'x' axis means a vertical cut line
    const axis: 'x' | 'y' = r.w >= r.h ? 'x' : 'y'
    const side = axis === 'x' ? r.w : r.h
    const frac = 0.5 + (opts.rng.next() * 2 - 1) * opts.jitter
    const at = side * frac
    if (axis === 'x') {
      cuts.push({ axis, strip: { x: r.x + at - opts.gap / 2, y: r.y, w: opts.gap, h: r.h } })
      recurse({ x: r.x, y: r.y, w: at - opts.gap / 2, h: r.h })
      recurse({ x: r.x + at + opts.gap / 2, y: r.y, w: r.w - at - opts.gap / 2, h: r.h })
    } else {
      cuts.push({ axis, strip: { x: r.x, y: r.y + at - opts.gap / 2, w: r.w, h: opts.gap } })
      recurse({ x: r.x, y: r.y, w: r.w, h: at - opts.gap / 2 })
      recurse({ x: r.x, y: r.y + at + opts.gap / 2, w: r.w, h: r.h - at - opts.gap / 2 })
    }
  }
  recurse(rect)
  return { cells, cuts }
}

const orient = (a: Pt, b: Pt, c: Pt): number => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x))
const onSeg = (a: Pt, b: Pt, c: Pt): boolean =>
  c.x >= Math.min(a.x, b.x) && c.x <= Math.max(a.x, b.x) && c.y >= Math.min(a.y, b.y) && c.y <= Math.max(a.y, b.y)

/** segments a-b and c-d share a point (proper crossing or touching) */
export function segmentsIntersect(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const o1 = orient(a, b, c), o2 = orient(a, b, d), o3 = orient(c, d, a), o4 = orient(c, d, b)
  if (o1 !== o2 && o3 !== o4) return true
  return (o1 === 0 && onSeg(a, b, c)) || (o2 === 0 && onSeg(a, b, d)) || (o3 === 0 && onSeg(c, d, a)) || (o4 === 0 && onSeg(c, d, b))
}

/** intersection of segments ab and cd: fraction along ab, or null */
export function segHit(a: Pt, b: Pt, c: Pt, d: Pt): number | null {
  const r = { x: b.x - a.x, y: b.y - a.y }
  const q = { x: d.x - c.x, y: d.y - c.y }
  const den = r.x * q.y - r.y * q.x
  if (Math.abs(den) < 1e-12) return null
  const t = ((c.x - a.x) * q.y - (c.y - a.y) * q.x) / den
  const u = ((c.x - a.x) * r.y - (c.y - a.y) * r.x) / den
  return t >= 0 && t < 1 && u >= 0 && u < 1 ? t : null
}

export function segmentCrossesPolyline(a: Pt, b: Pt, line: Pt[]): boolean {
  for (let i = 1; i < line.length; i++) if (segmentsIntersect(a, b, line[i - 1], line[i])) return true
  return false
}

export function polylineLength(pts: Pt[]): number {
  let len = 0
  for (let i = 1; i < pts.length; i++) len += trig.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
  return len
}

/** point at fraction t (by arc length) along a polyline */
export function pointAtT(pts: Pt[], t: number): Pt {
  const total = polylineLength(pts)
  let target = Math.max(0, Math.min(1, t)) * total
  for (let i = 1; i < pts.length; i++) {
    const seg = trig.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
    if (target <= seg || i === pts.length - 1) {
      const f = seg === 0 ? 0 : target / seg
      return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * f, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * f }
    }
    target -= seg
  }
  return pts[pts.length - 1]
}

/** sub-polyline between arc-length fractions t0 < t1, interior vertices kept */
export function slicePolyline(pts: Pt[], t0: number, t1: number): Pt[] {
  const total = polylineLength(pts)
  const out: Pt[] = [pointAtT(pts, t0)]
  let acc = 0
  for (let i = 1; i < pts.length - 1; i++) {
    acc += trig.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
    const t = acc / total
    if (t > t0 && t < t1) out.push(pts[i])
  }
  out.push(pointAtT(pts, t1))
  return out
}

export function rotatePt(p: Pt, theta: number, c: Pt): Pt {
  const cos = trig.cos(theta)
  const sin = trig.sin(theta)
  const dx = p.x - c.x
  const dy = p.y - c.y
  return { x: c.x + dx * cos - dy * sin, y: c.y + dx * sin + dy * cos }
}

export function bboxOf(pts: Pt[]): Rect {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const p of pts) {
    if (p.x < minX) minX = p.x
    if (p.y < minY) minY = p.y
    if (p.x > maxX) maxX = p.x
    if (p.y > maxY) maxY = p.y
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
}

/**
 * shoelace centroid — always inside a simple polygon; vertex mean for degenerate rings.
 *
 * rect center can land in water for a shore-clipped footprint (the rect is
 * the pre-clip bounding box); the footprint centroid always sits on the
 * actual (clipped) shape, so anchor there instead. The plain vertex mean
 * isn't that centroid — a shore clip can leave an L- or wedge-shaped
 * (concave) footprint whose vertex-mean sits outside the shape entirely
 * (e.g. in the water it was clipped away from). The shoelace-weighted
 * polygon centroid always lands inside a simple polygon, concave or not.
 */
export function ringCentroid(pts: Pt[]): Pt {
  let area = 0, cx = 0, cy = 0
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]
    const b = pts[(i + 1) % pts.length]
    const cross = a.x * b.y - b.x * a.y
    area += cross
    cx += (a.x + b.x) * cross
    cy += (a.y + b.y) * cross
  }
  // degenerate (zero-area) footprint — fall back to the vertex mean
  if (Math.abs(area) < 1e-9) {
    return {
      x: pts.reduce((s, p) => s + p.x, 0) / pts.length,
      y: pts.reduce((s, p) => s + p.y, 0) / pts.length,
    }
  }
  return { x: cx / (3 * area), y: cy / (3 * area) }
}

/** Douglas-Peucker: drop points within `tolerance` metres of the chord; endpoints always kept */
export function simplifyPolyline(points: Pt[], tolerance: number): Pt[] {
  if (points.length < 3) return points
  const a = points[0]
  const b = points[points.length - 1]
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len = trig.hypot(dx, dy)
  let worst = -1
  let at = 0
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i]
    const d = len === 0
      ? trig.hypot(p.x - a.x, p.y - a.y)
      : Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / len
    if (d > worst) { worst = d; at = i }
  }
  if (worst <= tolerance) return [a, b]
  return [...simplifyPolyline(points.slice(0, at + 1), tolerance).slice(0, -1), ...simplifyPolyline(points.slice(at), tolerance)]
}

/** gap between two line directions (angles, sign-agnostic), 0..π/2 */
export function angleGapLines(a: number, b: number): number {
  let d = Math.abs(a - b) % Math.PI
  if (d > Math.PI / 2) d = Math.PI - d
  return d
}

/** two roads closer than this in direction are near-parallel */
export const PARALLEL_ANGLE = (25 * Math.PI) / 180

/** inside the square window [0, sizeM]², edges included */
export function inWindow(p: Pt, sizeM: number): boolean {
  return p.x >= 0 && p.x <= sizeM && p.y >= 0 && p.y <= sizeM
}

/** within `tol` m of the window edge (inclusive) */
export function onWindowEdge(p: Pt, sizeM: number, tol: number): boolean {
  return p.x <= tol || p.y <= tol || p.x >= sizeM - tol || p.y >= sizeM - tol
}

// Exact answers to "do these overlap?" / "is this inside that?" for convex rings, so the hot lot
// pass asks the clipper only when the answer is not obvious (a clip costs ~80-120 µs, these ~1 µs).
// Both are conservative: false means "unknown, ask the clipper".

/** convex ring (either winding, collinear vertices allowed) */
export function isConvex(r: Pt[]): boolean {
  const n = r.length
  if (n < 3) return false
  let sign = 0
  for (let i = 0; i < n; i++) {
    const a = r[i], b = r[(i + 1) % n], c = r[(i + 2) % n]
    const cr = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)
    if (Math.abs(cr) < 1e-9) continue
    const s = cr > 0 ? 1 : -1
    if (sign && s !== sign) return false
    sign = s
  }
  return sign !== 0
}

/** separating-axis test: true when convex rings a and b overlap in at most `eps` (metres) of depth, i.e. only touch */
export function convexApart(a: Pt[], b: Pt[], eps = 1e-6): boolean {
  if (!isConvex(a) || !isConvex(b)) return false
  for (const [p, q] of [[a, b], [b, a]] as const) {
    for (let i = 0; i < p.length; i++) {
      const s = p[i], t = p[(i + 1) % p.length]
      const nx = t.y - s.y, ny = s.x - t.x, l = trig.hypot(nx, ny)
      if (l < 1e-12) continue
      let p0 = Infinity, p1 = -Infinity, q0 = Infinity, q1 = -Infinity
      for (const v of p) { const d = (v.x * nx + v.y * ny) / l; if (d < p0) p0 = d; if (d > p1) p1 = d }
      for (const v of q) { const d = (v.x * nx + v.y * ny) / l; if (d < q0) q0 = d; if (d > q1) q1 = d }
      if (p1 <= q0 + eps || q1 <= p0 + eps) return true
    }
  }
  return false
}

/** true when ring a lies inside convex ring b (within `eps` metres) */
export function insideConvex(a: Pt[], b: Pt[], eps = 1e-6): boolean {
  if (!isConvex(b)) return false
  const ccw = ringArea(b) > 0 ? 1 : -1
  for (let i = 0; i < b.length; i++) {
    const s = b[i], t = b[(i + 1) % b.length], l = trig.hypot(t.x - s.x, t.y - s.y)
    if (l < 1e-12) continue
    for (const v of a) if ((ccw * ((t.x - s.x) * (v.y - s.y) - (t.y - s.y) * (v.x - s.x))) / l < -eps) return false
  }
  return true
}

export function distToPolyline(p: Pt, line: Pt[]): number {
  return nearestOnPolyline(p, line).dist
}

/** distance to the polyline plus normalized progress (0 source → 1 mouth) */
export function nearestOnPolyline(p: Pt, line: Pt[]): { dist: number; t01: number } {
  let best = Infinity
  let bestT = 0
  for (let i = 0; i < line.length - 1; i++) {
    const a = line[i]
    const b = line[i + 1]
    const abx = b.x - a.x
    const aby = b.y - a.y
    const len2 = abx * abx + aby * aby || 1
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / len2))
    const d = trig.hypot(p.x - (a.x + t * abx), p.y - (a.y + t * aby))
    if (d < best) {
      best = d
      bestT = (i + t) / (line.length - 1)
    }
  }
  return { dist: best, t01: bestT }
}

/** the ring (its interior included) lies within `d` of the polyline: a polyline point inside it, an edge crossing it, or an edge within `d` */
export function ringNearPolyline(ring: Pt[], line: Pt[], d: number): boolean {
  if (line.some((p) => pointInRings(p, [ring]))) return true
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length]
    for (let j = 1; j < line.length; j++) {
      const c = line[j - 1], e = line[j]
      if (Math.max(a.x, b.x) < Math.min(c.x, e.x) - d || Math.min(a.x, b.x) > Math.max(c.x, e.x) + d || Math.max(a.y, b.y) < Math.min(c.y, e.y) - d || Math.min(a.y, b.y) > Math.max(c.y, e.y) + d) continue
      if (segmentsIntersect(a, b, c, e) || distToPolyline(a, [c, e]) < d || distToPolyline(b, [c, e]) < d || distToPolyline(c, [a, b]) < d || distToPolyline(e, [a, b]) < d) return true
    }
  }
  return false
}

/** the ring's centroid, or when a concave ring leaves it outside, the middle of the horizontal chord through the centroid that lies nearest to it */
export function interiorCentroid(ring: Pt[]): Pt {
  const c = ringCentroid(ring)
  if (pointInRings(c, [ring])) return c
  const xs: number[] = []
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length]
    if ((a.y > c.y) !== (b.y > c.y)) xs.push(a.x + ((c.y - a.y) / (b.y - a.y)) * (b.x - a.x))
  }
  xs.sort((p, q) => p - q)
  let best: Pt = ring[0], bd = Infinity
  for (let i = 0; i + 1 < xs.length; i += 2) { const m = (xs[i] + xs[i + 1]) / 2, d = Math.abs(m - c.x); if (d < bd) { bd = d; best = { x: m, y: c.y } } }
  return best
}

/** Vertices, then edge midpoints: a block can straddle a boundary with every corner outside. */
export function footprintTouchPoints(footprint: Pt[]): Pt[] {
  return [...footprint, ...footprint.map((a, i) => { const b = footprint[(i + 1) % footprint.length]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } })]
}
