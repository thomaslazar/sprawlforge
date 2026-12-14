import { distToPolyline, polylineLength, type Pt } from '../geometry'
import { RING_ID_PREFIX } from '../landmarks/place'
import type { Road, Terrain } from '../types'
import * as trig from '../math'
import { inWater } from './bridges'
import { SYMBOL_LAND_M } from '../hydro/symbols'

/** a road's end edge stays this far (m) off the land half of the shore symbol: the symbol reads as a line with air around it */
export const SHORE_GAP_M = 4
const STEP = 2
/** a last segment shorter than this is a hook, not a stretch of road (m) */
const HOOK_M = 5
/** a road is never cut back further than this to clear a shore (m) */
const MAX_CUT = 400
/** a cut street that is left shorter than this is dropped (an arterial piece stays: a bridge deck rests on it): a stub shorter than a block face draws as a blob and leads nowhere (m) */
export const MIN_KEPT_M = 20
/** a road end this near another road is a junction: it stays */
const JOIN_M = 2

type Seg = { a: Pt; b: Pt; clear: number }
const CELL = 64
/** the shore segments register this far (m) past their box: covers JOIN-free probes of the end test (12) and the offset search (OFF_SEARCH) */
const MARGIN = 40

/** the shore segments in a grid, so a probe looks at a handful of them */
function shoreGrid(terrain: Terrain) {
  const cells = new Map<string, Seg[]>()
  for (const s of terrain.shores ?? []) {
    const clear = SYMBOL_LAND_M[s.type] + SHORE_GAP_M
    for (let i = 1; i < s.line.length; i++) {
      const a = s.line[i - 1], b = s.line[i], seg = { a, b, clear }
      for (let cx = Math.floor((Math.min(a.x, b.x) - MARGIN) / CELL); cx <= Math.floor((Math.max(a.x, b.x) + MARGIN) / CELL); cx++)
        for (let cy = Math.floor((Math.min(a.y, b.y) - MARGIN) / CELL); cy <= Math.floor((Math.max(a.y, b.y) + MARGIN) / CELL); cy++) {
          const k = `${cx},${cy}`
          if (!cells.has(k)) cells.set(k, [])
          cells.get(k)!.push(seg)
        }
    }
  }
  const at = (p: Pt) => cells.get(`${Math.floor(p.x / CELL)},${Math.floor(p.y / CELL)}`) ?? []
  /** true when p is closer to a shore line than that shore's symbol needs (probes within MARGIN m only) */
  const near = (p: Pt): boolean => at(p).some((s) => distToPolyline(p, [s.a, s.b]) < s.clear)
  /** the shore point that p is most in the way of (smallest distance less the symbol's clearance), with that clearance and the shore's direction; within MARGIN m only */
  const nearest = (p: Pt, heading?: Pt) => {
    let best: { s: Pt; d: number; clear: number; t: Pt; rank: number } | null = null
    for (const g of at(p)) {
      const dx = g.b.x - g.a.x, dy = g.b.y - g.a.y, l = trig.hypot(dx, dy) || 1, u = Math.max(0, Math.min(1, ((p.x - g.a.x) * dx + (p.y - g.a.y) * dy) / (l * l)))
      const s = { x: g.a.x + u * dx, y: g.a.y + u * dy }, d = trig.hypot(p.x - s.x, p.y - s.y)
      if (heading && Math.abs(heading.x * dx + heading.y * dy) / l < ALONG) continue // only a shore that runs the way the road does
      if (d < MARGIN && (!best || d - g.clear < best.rank)) best = { s, d, clear: g.clear, t: { x: dx / l, y: dy / l }, rank: d - g.clear }
    }
    return best
  }
  return Object.assign(near, { nearest })
}

/**
 * Roads stop on land with their flanks clear of the shore symbol: an arterial or street end whose end edge (the centre and both corners at
 * half the road width) is in the water or inside a shore's symbol is cut back, metre by metre, to where it is clear. A tail that runs along the
 * shore goes the same way. A junction (another road's end within JOIN_M) stops the cut; decks, highways, ramps and K rings are not touched.
 */
export function clearShore(roads: Road[], terrain: Terrain, only: (r: Road) => boolean = () => true): Road[] {
  const once = clearShoreOnce(roads, terrain, only)
  // a second look: a street whose end rested on a part of an arterial that was cut away has no anchor there any more
  const cutAway = roads.filter((r) => r.class === 'arterial').flatMap((r) => { const n = once.find((o) => o.id === r.id); return n && n !== r ? [{ old: r.points, now: n.points }] : [] })
  const orphan = (r: Road) => r.class === 'street' && [r.points[0], r.points[r.points.length - 1]].some((p) => cutAway.some((c) => distToPolyline(p, c.old) <= JOIN_M && distToPolyline(p, c.now) > JOIN_M))
  return cutAway.length ? clearShoreOnce(once, terrain, (r) => only(r) && orphan(r)) : once
}

function clearShoreOnce(roads: Road[], terrain: Terrain, only: (r: Road) => boolean): Road[] {
  if (!(terrain.shores ?? []).length) return roads
  const shores = shoreGrid(terrain), near = shores
  const bad = (p: Pt) => near(p) || inWater(terrain, p)
  const ends = roads.flatMap((o) => (o.points.length ? [{ o, a: o.points[0], z: o.points[o.points.length - 1] }] : []))
  // an end that rests on another road, or a point another road's end rests on: a junction
  // a street's end resting on an arterial is no anchor for the arterial: the street follows the arterial, not the other way
  const anchors = (o: Road, self: Road) => !(self.class === 'arterial' && o.class === 'street')
  const onRoad = (p: Pt, self: Road) => roads.some((o) => o !== self && anchors(o, self) && distToPolyline(p, o.points) <= JOIN_M)
  const endAt = (p: Pt, self: Road) => ends.some(({ o, a, z }) => o !== self && anchors(o, self) && (trig.hypot(a.x - p.x, a.y - p.y) <= JOIN_M || trig.hypot(z.x - p.x, z.y - p.y) <= JOIN_M))
  const hit = (q: Pt, t: Pt, hw: number) => bad(q) || bad({ x: q.x - t.y * hw, y: q.y + t.x * hw }) || bad({ x: q.x + t.y * hw, y: q.y - t.x * hw })
  return roads.flatMap((r) => {
    if (!only(r) || r.bridge || r.class === 'highway' || r.class === 'ramp' || r.id.startsWith(RING_ID_PREFIX) || r.points.length < 2) return [r]
    let pts = r.points
    for (const end of [1, 0]) {
      if (pts.length < 2) break
      const dir = (a: Pt, b: Pt) => { const l = trig.hypot(b.x - a.x, b.y - a.y) || 1; return { x: (b.x - a.x) / l, y: (b.y - a.y) / l } }
      // an arterial's tip hook (a last segment under HOOK_M that turns 30 degrees or more) whose flank meets the symbol: the hook runs along it, so it goes (the end moves back by under HOOK_M)
      const hooked = (q: Pt[]) => {
        const n = q.length, s = shores.nearest(q[n - 1])
        return r.class === 'arterial' && n > 2 && trig.hypot(q[n - 1].x - q[n - 2].x, q[n - 1].y - q[n - 2].y) < HOOK_M && s !== null && s.d < r.width / 2 + s.clear - 3 && !onRoad(q[n - 1], r) && sharpest(q.slice(-3)) >= Math.PI / 6
      }
      if (hooked(end ? pts : [...pts].reverse())) pts = end ? pts.slice(0, -1) : pts.slice(1)
      const ps = end ? pts : [...pts].reverse() // the end last
      const e = ps[ps.length - 1], tail = ps[ps.length - 2]
      if (!hit(e, dir(tail, e), r.width / 2) || onRoad(e, r)) continue
      // walk inward from the end: the first sample whose end edge is clear (or that meets another road) is the new end
      let left = 0, cut: Pt[] | null = null
      for (let i = ps.length - 1; i > 0 && left <= MAX_CUT && !cut; i--) {
        const a = ps[i], b = ps[i - 1], len = trig.hypot(b.x - a.x, b.y - a.y) || 1, t = dir(b, a)
        for (let s = STEP; s < len; s += STEP) {
          left += STEP
          const q = { x: a.x - t.x * s, y: a.y - t.y * s }
          if (!hit(q, t, r.width / 2) || endAt(q, r)) { cut = [...ps.slice(0, i), q]; break }
        }
        if (!cut && i > 1) { left += len % STEP; if (!hit(b, t, r.width / 2) || endAt(b, r)) cut = ps.slice(0, i) }
      }
      if (!cut && left <= MAX_CUT) cut = [ps[0]] // the whole road lies in the symbol: it goes
      if (cut) pts = end ? cut : cut.reverse()
      if (cut && hooked(end ? pts : [...pts].reverse())) pts = end ? pts.slice(0, -1) : pts.slice(1) // the cut itself can leave one
    }
    return pts === r.points ? [r] : pts.length >= 2 && polylineLength(pts) >= (r.class === 'street' ? MIN_KEPT_M : 1) ? [{ ...r, points: pts }] : []
  })
}

/** a vertex keeps this much more than flank + symbol + GAP off a shore (m): the end test of clearShore never fires on it, and the symbol shows with a visible gap */
const OFF_SLACK = 1
/** a shift fades out over this run (m) */
const TAPER = 60
/** road runs along a shore when its heading is within acos(this) (60 degrees) of the shore's */
const ALONG = 0.5
const RESAMPLE = 10
/** the sharpest turn between two segments a moved road may have (rad): 100 degrees, the map's hairpin rule */
const MAX_TURN = (100 * Math.PI) / 180

/** the sharpest turn (rad) between consecutive segments of 1 m or more */
function sharpest(pts: Pt[]): number {
  let max = 0
  for (let i = 2; i < pts.length; i++) {
    const a = pts[i - 2], b = pts[i - 1], c = pts[i]
    if (trig.hypot(b.x - a.x, b.y - a.y) < 1 || trig.hypot(c.x - b.x, c.y - b.y) < 1) continue
    const t = trig.atan2(c.y - b.y, c.x - b.x) - trig.atan2(b.y - a.y, b.x - a.x)
    max = Math.max(max, Math.abs(trig.atan2(trig.sin(t), trig.cos(t))))
  }
  return max
}

/**
 * An arterial that runs along a shore moves inland instead of being cut or drawn over the symbol: every vertex whose heading follows the
 * shore and whose flank would meet the symbol moves along the shore normal until flank + symbol + gap are clear; the shift fades out over
 * TAPER metres, so a road leaving the shore, a head-on approach to a bridge and a road end resting on another road are not bent. Another road's end that rested on a moved road
 * moves onto it. A vertex resting on a `fixed` line (the highway, frontage roads) stays. Only land vertices of arterials move (decks, highway, ramps, K rings, streets stay).
 */
export function offShore(roads: Road[], terrain: Terrain, fixed: Pt[][] = [], sizeM = Infinity): Road[] {
  // a shift turns the road, which can bring a bump that met the shore head on into line with it: a second and third look
  for (let i = 0, next = roads; i < 3; i++) { next = offOnce(roads, terrain, fixed, sizeM); if (next === roads) break; roads = next }
  return roads
}

function offOnce(roads: Road[], terrain: Terrain, fixed: Pt[][], sizeM: number): Road[] {
  if (!(terrain.shores ?? []).length) return roads
  const grid = shoreGrid(terrain), lonely = (p: Pt) => !inWater(terrain, p)
  const movable = (r: Road) => r.class === 'arterial' && !r.bridge && !r.id.startsWith(RING_ID_PREFIX) && r.points.length >= 2
  // ponytail: a road whose shift lands in water or nearer another shore keeps that vertex put; no second pass for a narrow isthmus
  const moved = new Map<Road, Road>()
  for (const r of roads) {
    if (!movable(r)) continue
    const need = (c: number) => r.width / 2 + c + OFF_SLACK
    // a road ever in the band is resampled to RESAMPLE m so the chords between its vertices clear too
    let pts = r.points
    if (!pts.some((p) => { const n = grid.nearest(p); return n && n.d < need(n.clear) })) continue
    pts = resample(pts)
    const shift = pts.map((p, i) => {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], l = trig.hypot(b.x - a.x, b.y - a.y) || 1
      const n = grid.nearest(p, { x: (b.x - a.x) / l, y: (b.y - a.y) / l })
      if (!n || n.d >= need(n.clear) || !lonely(p)) return null
      const k = need(n.clear) / (n.d || 1)
      const q = n.d ? { x: n.s.x + (p.x - n.s.x) * k, y: n.s.y + (p.y - n.s.y) * k } : null
      return q && lonely(q) ? { x: q.x - p.x, y: q.y - p.y } : null
    })
    const arc = [0]
    for (let i = 1; i < pts.length; i++) arc.push(arc[i - 1] + trig.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y))
    // a vertex takes the largest shift among those within TAPER, each faded by distance along the road
    const out = pts.map((p, i) => {
      let best: Pt | null = null, bw = 0
      shift.forEach((v, j) => {
        if (!v) return
        const w = 1 - Math.abs(arc[i] - arc[j]) / TAPER
        if (w > 0 && trig.hypot(v.x, v.y) * w > bw) { bw = trig.hypot(v.x, v.y) * w; best = { x: v.x * w, y: v.y * w } }
      })
      // a shift never leaves the frame: an end on the window edge slides along it
      const q = best && !fixed.some((l) => distToPolyline(p, l) <= JOIN_M) ? { x: clampFrame(p.x + (best as Pt).x, sizeM), y: clampFrame(p.y + (best as Pt).y, sizeM) } : p
      // a road end shifted into the band of another shore (the corner of a concave coast) stays: the end would run along that shore instead
      const n2 = q !== p && (i === 0 || i === pts.length - 1) ? grid.nearest(q) : null
      return n2 && n2.d < need(n2.clear) - 1 ? p : q
    })
    // a shift that folds the road (a tail bent back on itself) is not made
    if (out.some((p, i) => p !== pts[i]) && sharpest(out) <= Math.max(sharpest(r.points), MAX_TURN)) moved.set(r, { ...r, points: out })
  }
  if (!moved.size) return roads
  // a road end that rested on a moved road follows it
  const snap = (p: Pt, self: Road): Pt | null => {
    for (const [old, now] of moved) {
      if (old === self || distToPolyline(p, old.points) > JOIN_M) continue
      let best = p, bd = Infinity
      for (let i = 1; i < now.points.length; i++) {
        const a = now.points[i - 1], b = now.points[i], dx = b.x - a.x, dy = b.y - a.y, u = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)))
        const q = { x: a.x + u * dx, y: a.y + u * dy }, d = trig.hypot(p.x - q.x, p.y - q.y)
        if (d < bd) { bd = d; best = q }
      }
      return best
    }
    return null
  }
  return roads.map((r) => {
    const m = moved.get(r) ?? r
    if (r.points.length < 2 || r.id.startsWith(RING_ID_PREFIX) || r.class === 'highway') return m
    const pts = [...m.points], last = pts.length - 1
    const a = snap(r.points[0], r), b = snap(r.points[r.points.length - 1], r)
    if (a) pts[0] = a
    if (b) pts[last] = b
    return (!a && !b) || sharpest(pts) > Math.max(sharpest(m.points), MAX_TURN) ? m : { ...m, points: pts }
  })
}

/** v kept within [0, sizeM]; no frame (sizeM infinite) keeps it as is */
const clampFrame = (v: number, sizeM: number) => (Number.isFinite(sizeM) ? Math.max(0, Math.min(sizeM, v)) : v)

/** the polyline with no segment longer than RESAMPLE m (its own vertices kept) */
function resample(pts: Pt[]): Pt[] {
  const out = [pts[0]]
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], n = Math.ceil(trig.hypot(b.x - a.x, b.y - a.y) / RESAMPLE)
    for (let k = 1; k < n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n })
    out.push(b)
  }
  return out
}
