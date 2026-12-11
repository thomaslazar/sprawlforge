import * as trig from '../math'
import { intersection, difference, union, type MultiPolygon, type Polygon, type Ring } from '../clip'
import { nearestOnPolyline, pointInRings, ringArea, ringCentroid, ringsContainsFn, type Pt, type Rect } from '../geometry'
import type { ResolvedTerrain } from './tags'
import type { ReachSlice, ShoreSlice, Terrain } from '../types'
import { refineStretch, estuaryWidths } from './coast'
import { refineIsland, refineLake } from './lakes'
import { MARSH_MAX_C } from './waterfront'
import { bodiesIn } from './bodies'
import { breakAtMouths, meanderStream, openRuns, outsideWater, STREAM_AMP_M } from './streams'
import { METRO_SIZE, type Hydrography, type Reach, type ShoreType, type WaterBody } from './types'

const MIN_M2 = 1
const SEAM_M = 0.5
const SPLIT_M = 10
const WELD_M = 4.5
const SEAM_MIN_M = 4
const MIN_SHORE_M = 4
const hyp2 = (a: Pt, b: Pt) => trig.hypot(a.x - b.x, a.y - b.y)
const len = (l: Pt[]) => l.slice(1).reduce((t, p, i) => t + trig.hypot(p.x - l[i].x, p.y - l[i].y), 0)
const SECTOR_DETAIL_M = 10
const meets = (a: Rect, b: Rect) => a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h
const box = (pts: Pt[], g: number): Rect => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const p of pts) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y) }
  return { x: x0 - g, y: y0 - g, w: x1 - x0 + 2 * g, h: y1 - y0 + 2 * g }
}
const rectPoly = (r: Rect): Polygon => [[[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h], [r.x, r.y]]]
const polyArea = (p: Polygon) => Math.abs(ringArea(p[0].map(([x, y]) => ({ x, y })))) - p.slice(1).reduce((s, r) => s + Math.abs(ringArea(r.map(([x, y]) => ({ x, y })))), 0)
const toPts = (r: Ring): Pt[] => r.map(([x, y]) => ({ x, y }))

/** poly inside the rect: whole (no clipper call, they cost ~2 ms each); outside: nothing */
function clipPoly(poly: Polygon, r: Rect): MultiPolygon {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const [x, y] of poly[0]) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y) }
  if (x1 < r.x || x0 > r.x + r.w || y1 < r.y || y0 > r.y + r.h) return []
  if (x0 >= r.x && x1 <= r.x + r.w && y0 >= r.y && y1 <= r.y + r.h) return [poly]
  return intersection(poly, rectPoly(r))
}

/** Liang-Barsky: the part of segment a-b inside r as parameters, or null */
function segClip(a: Pt, b: Pt, r: Rect): [number, number] | null {
  let t0 = 0, t1 = 1
  const dx = b.x - a.x, dy = b.y - a.y
  for (const [p, q] of [[-dx, a.x - r.x], [dx, r.x + r.w - a.x], [-dy, a.y - r.y], [dy, r.y + r.h - a.y]]) {
    if (p === 0) { if (q < 0) return null; continue }
    const t = q / p
    if (p < 0) { if (t > t1) return null; if (t > t0) t0 = t } else { if (t < t0) return null; if (t < t1) t1 = t }
  }
  return [t0, t1]
}

/** the pieces of a polyline (closed: ring with first point not repeated) inside r; `w` is an optional per-vertex value interpolated at the cuts */
export function clipLine(pts: Pt[], w: number[] | null, r: Rect, closed = false): { pts: Pt[]; w: number[] }[] {
  const out: { pts: Pt[]; w: number[] }[] = []
  let cur: { pts: Pt[]; w: number[] } | null = null
  const n = pts.length, segs = closed ? n : n - 1
  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % n, a = pts[i], b = pts[j], t = segClip(a, b, r)
    if (!t) { cur = null; continue }
    const wa = w ? w[i] : 0, wb = w ? w[j] : 0
    const at = (u: number): [Pt, number] => u === 0 ? [a, wa] : u === 1 ? [b, wb] : [{ x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u }, wa + (wb - wa) * u]
    const [p0, w0] = at(t[0]), [p1, w1] = at(t[1])
    if (!cur || t[0] > 0) { cur = { pts: [p0], w: [w0] }; out.push(cur) }
    if (t[1] > t[0]) { cur.pts.push(p1); cur.w.push(w1) }
    if (t[1] < 1) cur = null
  }
  if (closed && out.length > 1 && out[0].pts[0] === pts[0] && cur === out.at(-1)) { const l = out.pop()!; out[0] = { pts: [...l.pts, ...out[0].pts.slice(1)], w: [...l.w, ...out[0].w.slice(1)] } }
  return out.filter(p => p.pts.length >= 2)
}

/**
 * A closed bank ring cut into runs of one kind: each vertex takes the slice of the reach's bank on its side at the nearest point of the centre line
 * (arc length from the reach start, side of the flow); a run ends on the vertex where the kind changes, which the next run starts from.
 * The kind of a vertex depends on the vertex and the reach only, so any window agrees with any other.
 */
function bankRuns(r: Reach, ring: Pt[], rect: Rect): { line: Pt[]; kind: ShoreType; closed: boolean }[] {
  const c = r.centre, cum = [0]
  for (let i = 1; i < c.length; i++) cum.push(cum[i - 1] + len([c[i - 1], c[i]]))
  const reach = Math.max(...r.widthM) + 100, near: number[] = [] // centre segments within reach of the rect: the ring is clipped to it anyway
  for (let i = 0; i + 1 < c.length; i++) if (Math.max(c[i].x, c[i + 1].x) >= rect.x - reach && Math.min(c[i].x, c[i + 1].x) <= rect.x + rect.w + reach && Math.max(c[i].y, c[i + 1].y) >= rect.y - reach && Math.min(c[i].y, c[i + 1].y) <= rect.y + rect.h + reach) near.push(i)
  const sides = { L: r.banks.filter(b => b.side === 'L'), R: r.banks.filter(b => b.side === 'R') }
  const kindOf = (p: Pt): ShoreType => {
    let best = Infinity, at = 0, side: 'L' | 'R' = 'L'
    for (const i of near.length ? near : c.slice(1).map((_, k) => k)) {
      const a = c[i], b = c[i + 1], dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy || 1, t = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)), qx = a.x + dx * t, qy = a.y + dy * t, d = (p.x - qx) ** 2 + (p.y - qy) ** 2
      if (d < best) { best = d; at = cum[i] + t * (cum[i + 1] - cum[i]); side = dx * (p.y - qy) - dy * (p.x - qx) >= 0 ? 'R' : 'L' }
    }
    const list = sides[side]
    return (list.find(b => at < b.s1) ?? list.at(-1))?.kind ?? r.bank
  }
  const kinds = ring.map(kindOf)
  if (kinds.every(k => k === kinds[0])) return [{ line: ring, kind: kinds[0], closed: true }]
  const start = kinds.findIndex((k, i) => k !== kinds[(i + kinds.length - 1) % kinds.length]) // a run begins here: the ring is walked from a change
  const out: { line: Pt[]; kind: ShoreType; closed: boolean }[] = []
  let cur: Pt[] = [], kind = kinds[start]
  for (let n = 0; n <= ring.length; n++) {
    const i = (start + n) % ring.length
    if (n > 0 && (kinds[i] !== kind || n === ring.length)) { cur.push(ring[i]); out.push({ line: cur, kind, closed: false }); cur = []; kind = kinds[i] }
    cur.push(ring[i])
  }
  return out.filter(p => p.line.length >= 2)
}

const LAKE_SHORE: Record<string, ShoreType> = { quarry: 'cliff', reservoir: 'rock' }
/** a lake's shore: its programme's, else marsh where the character at its centre is low and a beach where the city is */
export const lakeShore = (programme: string, c: number): ShoreType => LAKE_SHORE[programme] ?? (c < MARSH_MAX_C ? 'marsh' : 'beach')

/** the refined line of a stretch or island per detail: it strays past the coarse line's box, so the window test must use it, not the coarse one */
const refinedMemo = new WeakMap<object, Map<number, Pt[]>>()
function refined(o: object, detailM: number, make: () => Pt[]): Pt[] {
  let m = refinedMemo.get(o); if (!m) refinedMemo.set(o, m = new Map())
  let l = m.get(detailM); if (!l) m.set(detailM, l = make())
  return l
}

/** the pieces of a polyline outside a convex ring; the cuts lie exactly on the ring's edges */
export function outsideConvex(line: Pt[], ring: Pt[]): Pt[][] {
  const sgn = ringArea(ring) >= 0 ? 1 : -1, out: Pt[][] = []
  let cur: Pt[] | null = null
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i], b = line[i + 1]
    let t0 = 0, t1 = 1, empty = false
    for (let k = 0; k < ring.length && !empty; k++) { // inside = left of every edge (counter-clockwise ring): the segment's inside interval [t0, t1]
      const p = ring[k], q = ring[(k + 1) % ring.length], ex = (q.x - p.x) * sgn, ey = (q.y - p.y) * sgn
      const fa = ex * (a.y - p.y) - ey * (a.x - p.x), fb = ex * (b.y - p.y) - ey * (b.x - p.x) // >= 0: inside this edge
      if (fa < 0 && fb < 0) empty = true
      else if (fa < 0) t0 = Math.max(t0, fa / (fa - fb))
      else if (fb < 0) t1 = Math.min(t1, fa / (fa - fb))
    }
    if (empty || t0 >= t1) { if (!cur) out.push(cur = [a]); cur.push(b); continue } // wholly outside
    const at = (t: number): Pt => t === 0 ? a : t === 1 ? b : { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
    if (t0 > 0) { if (!cur) out.push(cur = [a]); cur.push(at(t0)) }
    cur = null
    if (t1 < 1) out.push(cur = [at(t1), b])
  }
  return out.filter(l => l.length > 1)
}

/** typed shore lines meeting rect (metro metres), clipped to it */
function shoresIn(h: Hydrography, rect: Rect, detailM: number, bodies: WaterBody[]): ShoreSlice[] {
  const res: ShoreSlice[] = [], seed = h.metroSeed
  const add = (id: string, bodyId: string, line: Pt[], type: ShoreType, closed = false) => {
    for (const p of clipLine(line, null, rect, closed)) res.push({ id, bodyId, line: p.pts, type })
  }
  for (const s of h.coast) {
    const line = refined(s, detailM, () => refineStretch(s, seed, detailM))
    if (!meets(box(line, 0), rect)) continue
    if (s.type !== 'basin') { add(s.id, 'sea', line, s.type); continue }
    const ring = h.basins.find(b => b.id === s.id + 'b')?.ring // the basin's mouth is open water: the coast line stops at one wall and starts again at the other (no bar across the mouth, no stub past the wall)
    for (const part of ring ? outsideConvex(line, ring) : [line]) add(s.id, s.id + 'b', part, s.type)
  }
  for (const b of h.basins) if (meets(box(b.ring, 10), rect)) add(b.id, b.id, b.ring, 'basin', true) // the walls on land; the side on the sea is no water boundary and keepWaterLand drops it
  for (const l of h.lakes) {
    if (!meets(box(l.ring, 3 * l.ampM + 10), rect)) continue
    add(l.id, l.id, refineLake(l, seed, detailM), lakeShore(l.programme, h.character(ringCentroid(l.ring))), true)
  }
  for (const i of h.islands) { const ring = refined(i, detailM, () => refineIsland(i, seed, detailM)); if (meets(box(ring, 0), rect)) add(i.id, i.in, ring, 'rock', true) }
  const reach = new Map(h.reaches.map(r => [r.id.replace(/e$/, ''), r]))
  for (const b of bodies) {
    if (b.kind !== 'river' && b.kind !== 'canal' && b.kind !== 'estuary') continue
    const r = reach.get(b.id.replace(/e$/, ''))
    for (const ring of b.poly) {
      const line = toPts(ring).slice(0, -1)
      if (!r?.banks.length) add(b.id, b.id, line, r?.bank ?? 'marsh', true)
      else for (const part of bankRuns(r, line, rect)) add(b.id, b.id, part.line, part.kind, part.closed)
    }
  }
  return res
}

function reachesIn(h: Hydrography, rect: Rect): { reaches: ReachSlice[]; streams: ReachSlice[] } {
  const reaches: ReachSlice[] = [], streams: ReachSlice[] = []
  const est = new Map(h.estuaries.map(e => [e.reachId, e]))
  for (const r of h.reaches) {
    const e = est.get(r.id), widthM = e ? estuaryWidths(r, e) : r.widthM
    if (!meets(box(r.centre, Math.max(...widthM) / 2 + 2 + (r.asLine ? STREAM_AMP_M : 0)), rect)) continue // a stream's meander swings up to STREAM_AMP_M off its grid course
    const kind = r.asLine ? 'stream' : r.programme === 'canalised' ? 'canal' : 'river'
    if (!r.asLine) { for (const p of clipLine(r.centre, widthM, rect)) reaches.push({ id: r.id, kind, order: r.order, centre: p.pts, widthM: p.w, bank: r.bank }); continue }
    // open or buried is decided on the whole course (window independent); only the open runs are kept
    for (const run of openRuns(meanderStream(r.id, h.metroSeed, r.centre), widthM, h.character))
      for (const p of clipLine(run.pts, run.w, rect)) streams.push({ id: r.id, kind, order: r.order, centre: p.pts, widthM: p.w, bank: r.bank })
  }
  return { reaches, streams }
}

/** keeps the stretches of the shore lines that lie on the boundary of the unioned water (within SEAM_M), dropping water-water seams and split cuts */
function keepWaterLand(shores: ShoreSlice[], water: MultiPolygon): ShoreSlice[] {
  const CELL_M = 32, grid = new Map<string, [number, number, number, number][]>(), key = (i: number, j: number) => `${i},${j}`
  for (const poly of water) for (const ring of poly) for (let i = 0; i + 1 < ring.length; i++) {
    const [a, b] = [ring[i], ring[i + 1]]
    for (let ci = Math.floor((Math.min(a[0], b[0]) - SEAM_M) / CELL_M); ci <= Math.floor((Math.max(a[0], b[0]) + SEAM_M) / CELL_M); ci++)
      for (let cj = Math.floor((Math.min(a[1], b[1]) - SEAM_M) / CELL_M); cj <= Math.floor((Math.max(a[1], b[1]) + SEAM_M) / CELL_M); cj++) {
        const k = key(ci, cj); if (!grid.has(k)) grid.set(k, []); grid.get(k)!.push([a[0], a[1], b[0], b[1]])
      }
  }
  // two bodies that meet along an edge can stay two rings when their edges differ by a few cm (a river end cut by the sea): the sliver of land
  // between them is no shore, and the open water of the mouth must not get a line. A point with water 0.15 m to both sides of the piece it is on is such a seam.
  const inWater = ringsContainsFn(water.flat()), SEAM_W = 0.15
  let nrm: [number, number] | null = null, pa: Pt = { x: 0, y: 0 }, pb: Pt = pa // unit normal and ends of the piece being judged: at a sharp land corner the offset crosses the other edge, so a seam is judged 0.5 m clear of the ends
  const onEdge = (x: number, y: number) => (grid.get(key(Math.floor(x / CELL_M), Math.floor(y / CELL_M))) ?? []).some(([ax, ay, bx, by]) => {
    const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy, t = L ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L)) : 0
    return (x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2 <= SEAM_M * SEAM_M
  })
  const onBoundary = (x: number, y: number) => onEdge(x, y) && !(nrm && Math.min(hyp2({ x, y }, pa), hyp2({ x, y }, pb)) > 0.5 && inWater({ x: x + nrm[0] * SEAM_W, y: y + nrm[1] * SEAM_W }) && inWater({ x: x - nrm[0] * SEAM_W, y: y - nrm[1] * SEAM_W }))
  const verts: Pt[] = [] // the corners of the unioned water: a line that leaves the boundary ends on the corner it meets, so both lines that meet there (a canal wall and the river bank) end on the same point
  for (const poly of water) for (const ring of poly) for (let i = 0; i + 1 < ring.length; i++) verts.push({ x: ring[i][0], y: ring[i][1] })
  const vgrid = new Map<string, Pt[]>() // the corners by cell, so a snap looks at nine cells and not at every corner
  for (const v of verts) { const k = key(Math.floor(v.x / CELL_M), Math.floor(v.y / CELL_M)); if (!vgrid.has(k)) vgrid.set(k, []); vgrid.get(k)!.push(v) }
  const SNAP_M = 3, snap = (p: Pt): Pt => {
    let best = SNAP_M, at = p
    const ci = Math.floor(p.x / CELL_M), cj = Math.floor(p.y / CELL_M)
    for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) for (const v of vgrid.get(key(i, j)) ?? []) { const d = trig.hypot(v.x - p.x, v.y - p.y); if (d < best) { best = d; at = v } }
    return at
  }
  /** the point of a-b where it stops being on the boundary: `on` is the end that is on it, `off` the one that is not (bisection to 2 cm, then snapped to a corner of the union) */
  const leave = (on: Pt, off: Pt): Pt => {
    let lo = 0, hi = 1
    for (let k = 0; k < 14; k++) { const t = (lo + hi) / 2; if (onBoundary(on.x + (off.x - on.x) * t, on.y + (off.y - on.y) * t)) lo = t; else hi = t }
    return snap({ x: on.x + (off.x - on.x) * lo, y: on.y + (off.y - on.y) * lo })
  }
  const out: ShoreSlice[] = []
  for (const s of shores) {
    let run: Pt[] = []
    const flush = () => { if (run.length >= 2 && len(run) >= MIN_SHORE_M) out.push({ ...s, line: run }); run = [] } // shorter runs outline slivers of land that were dropped (< 1 m2)
    const push = (p: Pt) => { if (!run.length || trig.hypot(p.x - run.at(-1)!.x, p.y - run.at(-1)!.y) > 1e-6) run.push(p) }
    for (let i = 0; i + 1 < s.line.length; i++) {
      const A = s.line[i], B = s.line[i + 1], n = Math.max(1, Math.ceil(trig.hypot(B.x - A.x, B.y - A.y) / SPLIT_M)) // a long chord can straddle a wall of the union: each piece of it is judged on its own
      for (let k = 0; k < n; k++) {
        const a = k === 0 ? A : { x: A.x + (B.x - A.x) * k / n, y: A.y + (B.y - A.y) * k / n }, b = k === n - 1 ? B : { x: A.x + (B.x - A.x) * (k + 1) / n, y: A.y + (B.y - A.y) * (k + 1) / n }
        const pl = hyp2(a, b); pa = a; pb = b; nrm = pl >= SEAM_MIN_M ? [(b.y - a.y) / pl, (a.x - b.x) / pl] : null // a seam is a long straight edge: the short pieces of a rough coast are never one
        const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, ia = onBoundary(a.x, a.y), ib = onBoundary(b.x, b.y), im = onBoundary(m.x, m.y)
        if (im) { // the piece is kept up to where it leaves the boundary at either end
          const p0 = ia ? a : leave(m, a), p1 = ib ? b : leave(m, b)
          if (run.length && (hyp2(run.at(-1)!, a) > 1e-6)) flush()
          push(p0); push(p1)
          if (!ib) flush()
        } else if (ia || ib) { // a piece whose middle is off the boundary still runs on from an end that is on it, to where it leaves
          if (ia) { if (run.length && hyp2(run.at(-1)!, a) > 1e-6) flush(); push(a); push(leave(a, m)); flush() }
          if (ib) { flush(); push(leave(b, m)); push(b) }
        } else flush()
      }
    }
    flush()
  }
  nrm = null
  // two lines that meet within WELD_M (a bank that turns a tight corner at a confluence) end on one point: the first end's
  const ends: { l: Pt[]; i: number }[] = []
  for (const s of out) { ends.push({ l: s.line, i: 0 }, { l: s.line, i: s.line.length - 1 }) }
  for (let a = 0; a < ends.length; a++) for (let b = a + 1; b < ends.length; b++) {
    const p = ends[a].l[ends[a].i], q = ends[b].l[ends[b].i], d = hyp2(p, q)
    if (d > 1e-6 && d < WELD_M && ends[a].l !== ends[b].l && onBoundary(p.x, p.y)) ends[b].l[ends[b].i] = p // only onto a point of the land edge: the weld never moves an end off it
  }
  return out
}

/** the hydrography clipped into a Terrain over `rect` (metro metres, the window already grown by any pad); local frame, origin at rect's corner */
function clipTerrain(h: Hydrography, rect: Rect, detailM: number, r: ResolvedTerrain, pack = 'generic'): Terrain {
  // land past the metro edge counts as land: water is clipped to the metro
  const wet = bodiesIn(h, rect, detailM, pack), inRect = { x: Math.max(rect.x, 0), y: Math.max(rect.y, 0), w: 0, h: 0 }
  inRect.w = Math.max(0, Math.min(rect.x + rect.w, METRO_SIZE) - inRect.x); inRect.h = Math.max(0, Math.min(rect.y + rect.h, METRO_SIZE) - inRect.y)
  const outside = inRect.w === 0 || inRect.h === 0
  const sh = (p: Pt): Pt => ({ x: p.x - rect.x, y: p.y - rect.y })
  const shRing = (g: Ring): Ring => g.map(([x, y]) => [x - rect.x, y - rect.y])
  const bodies: WaterBody[] = []
  for (const b of outside ? [] : wet)
    for (const poly of clipPoly(b.poly, inRect))
      if (polyArea(poly) >= MIN_M2) bodies.push({ ...b, poly: poly.map(shRing) })
  const local = rectPoly({ x: 0, y: 0, w: rect.w, h: rect.h })
  // legacy contract: every ring of water is a shoreline, so touching bodies are merged (bodies keeps the typed pieces)
  const water: MultiPolygon = bodies.length < 2 ? bodies.map(b => b.poly) : union(bodies[0].poly, ...bodies.slice(1).map(b => b.poly)).filter(p => polyArea(p) >= MIN_M2).map(p => [p[0], ...p.slice(1).filter(r => Math.abs(ringArea(toPts(r))) >= MIN_M2)]) // holes under 1 m2 are land slivers, dropped like land pieces
  const land = water.length ? difference(local, ...water).filter(p => polyArea(p) >= MIN_M2) : [local]
  const { reaches, streams } = reachesIn(h, rect)
  const loc = (s: ReachSlice): ReachSlice => ({ ...s, centre: s.centre.map(sh) })
  const shores = keepWaterLand(shoresIn(h, rect, detailM, wet).map(s => ({ ...s, line: s.line.map(sh) })), water)
  const open = streams.map(loc).flatMap(s => outsideWater(s.centre, s.widthM, water).map(p => ({ ...s, centre: p.pts, widthM: p.w })))
  const t: Terrain = {
    landform: r.landform, river: r.river, lakes: r.lakes, islands: r.islands, metroSeed: h.metroSeed,
    water, land, bodies, reaches: reaches.map(loc), shores: breakAtMouths(shores, open), streams: open,
  }
  // the metro character field at a window-local point: a closure, so it stays off the wire and out of the cache (structuredClone and v8 serialise own enumerable data only)
  Object.defineProperty(t, 'characterAt', { value: (p: Pt) => h.character({ x: p.x + rect.x, y: p.y + rect.y }) })
  return t
}

/** Sector terrain: the window `rect` (metro metres) grown by `pad`, at 10 m detail; local frame with origin at the grown window's corner (as `sampleTerrain`). */
export function sectorWater(h: Hydrography, rect: Rect, pad: number, resolved: ResolvedTerrain, pack = 'generic'): Terrain {
  return clipTerrain(h, { x: rect.x - pad, y: rect.y - pad, w: rect.w + 2 * pad, h: rect.h + 2 * pad }, SECTOR_DETAIL_M, resolved, pack)
}

/** Battlemap terrain: `rect` (metro metres) at detailM, local frame with origin at rect's corner. */
/** (landform, river, lakes and islands are only approximated from the metro's water parameters: the tags that rolled them are not known here) */
export function waterIn(h: Hydrography, rect: Rect, detailM = 1, pack = 'generic'): Terrain {
  const p = h.params
  return clipTerrain(h, rect, detailM, { landform: p.sea ? 'coastal' : 'inland', river: p.inflows > 0, lakes: p.lakeBias > 0.5, islands: p.islandBias > 0.5 }, pack)
}

/** a street cut at the water (dryRuns, 10 m sampling) stops up to this far short of the shore */
export const SHORE_CUT_M = 10
/** bank tolerance for a street end at a shore: the cut distance plus 2 m of slack */
export const SHORE_BANK_M = SHORE_CUT_M + 2

/** the body whose polygon holds p; a point on a shore (within `bank` m outside, 2 by default) takes the nearest body. Linear scan: a window holds few bodies. */
export function bodyAt(terrain: Terrain, p: Pt, bank = 2): WaterBody | null {
  let near: WaterBody | null = null, best = bank
  for (const b of terrain.bodies) {
    if (pointInRings(p, b.poly.map(toPts))) return b
    for (const ring of b.poly) {
      const d = nearestOnPolyline(p, toPts(ring)).dist
      if (d <= best) { best = d; near = b }
    }
  }
  return near
}

/** the typed shore line nearest p within `maxM` (window-local), with its body's kind; null when none. Linear scan: a window holds a few hundred shore points. */
const boxMemo = new WeakMap<ShoreSlice, { x0: number; y0: number; x1: number; y1: number }>()
const shoreBox = (s: ShoreSlice) => {
  let b = boxMemo.get(s)
  if (!b) { b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }; for (const q of s.line) { b.x0 = Math.min(b.x0, q.x); b.y0 = Math.min(b.y0, q.y); b.x1 = Math.max(b.x1, q.x); b.y1 = Math.max(b.y1, q.y) }; boxMemo.set(s, b) }
  return b
}

export function shoreNear(terrain: Terrain, p: Pt, maxM: number): { shore: ShoreSlice; kind: WaterBody['kind']; dist: number } | null {
  let best: { shore: ShoreSlice; dist: number } | null = null
  for (const s of terrain.shores ?? []) {
    const b = shoreBox(s), lim = Math.min(maxM, best ? best.dist : Infinity)
    if (p.x < b.x0 - lim || p.x > b.x1 + lim || p.y < b.y0 - lim || p.y > b.y1 + lim) continue // the box is farther than the best so far: the line is too
    const d = nearestOnPolyline(p, s.line).dist
    if (d <= maxM && (!best || d < best.dist)) best = { shore: s, dist: d }
  }
  if (!best) return null
  const kind = terrain.bodies.find(b => b.id === best!.shore.bodyId)?.kind ?? (best.shore.type === 'basin' ? 'basin' : bodyAt(terrain, p, maxM)?.kind)
  return kind ? { ...best, kind } : null
}
