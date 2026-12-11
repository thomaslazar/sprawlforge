import { distToPolyline, type Pt } from '../geometry'
import { RING_ID_PREFIX } from '../landmarks/place'
import type { Road, Terrain } from '../types'
import * as trig from '../math'
import { inWater } from './bridges'

/**
 * Land side of each shore symbol (m): half its stroke, as drawn by src/render/water.ts SYMBOL (cliff ticks and marsh tufts are 10 and 7 m long).
 * A street end or a road's flank keeps this plus GAP off the shore line, so the symbol stays visible beside it.
 */
export const SYMBOL_LAND_M: Record<string, number> = { quay: 1.1, basin: 1.1, riprap: 1.7, rock: 1.2, beach: 4.5, marsh: 7, cliff: 10 }
const GAP = 1.5
const STEP = 2
/** a road is never cut back further than this to clear a shore (m) */
const MAX_CUT = 400
/** a road end this near another road is a junction: it stays */
const JOIN_M = 2

type Seg = { a: Pt; b: Pt; clear: number }
const CELL = 64

/** the shore segments in a grid, so a probe looks at a handful of them */
function shoreGrid(terrain: Terrain) {
  const cells = new Map<string, Seg[]>()
  for (const s of terrain.shores ?? []) {
    const clear = (SYMBOL_LAND_M[s.type] ?? SYMBOL_LAND_M.quay) + GAP
    for (let i = 1; i < s.line.length; i++) {
      const a = s.line[i - 1], b = s.line[i], seg = { a, b, clear }
      for (let cx = Math.floor((Math.min(a.x, b.x) - 12) / CELL); cx <= Math.floor((Math.max(a.x, b.x) + 12) / CELL); cx++)
        for (let cy = Math.floor((Math.min(a.y, b.y) - 12) / CELL); cy <= Math.floor((Math.max(a.y, b.y) + 12) / CELL); cy++) {
          const k = `${cx},${cy}`
          if (!cells.has(k)) cells.set(k, [])
          cells.get(k)!.push(seg)
        }
    }
  }
  /** true when p is closer to a shore line than that shore's symbol needs (probes within 12 m only) */
  return (p: Pt): boolean => {
    for (const s of cells.get(`${Math.floor(p.x / CELL)},${Math.floor(p.y / CELL)}`) ?? []) {
      if (distToPolyline(p, [s.a, s.b]) < s.clear) return true
    }
    return false
  }
}

/**
 * Roads stop on land with their flanks clear of the shore symbol: an arterial or street end whose end edge (the centre and both corners at
 * half the road width) is in the water or inside a shore's symbol is cut back, metre by metre, to where it is clear. A tail that runs along the
 * shore goes the same way. A junction (another road's end within JOIN_M) stops the cut; decks, highways, ramps and K rings are not touched.
 */
export function clearShore(roads: Road[], terrain: Terrain): Road[] {
  if (!(terrain.shores ?? []).length) return roads
  const near = shoreGrid(terrain)
  const bad = (p: Pt) => near(p) || inWater(terrain, p)
  const ends = roads.flatMap((o) => (o.points.length ? [{ o, a: o.points[0], z: o.points[o.points.length - 1] }] : []))
  // an end that rests on another road, or a point another road's end rests on: a junction
  const onRoad = (p: Pt, self: Road) => roads.some((o) => o !== self && distToPolyline(p, o.points) <= JOIN_M)
  const endAt = (p: Pt, self: Road) => ends.some(({ o, a, z }) => o !== self && (trig.hypot(a.x - p.x, a.y - p.y) <= JOIN_M || trig.hypot(z.x - p.x, z.y - p.y) <= JOIN_M))
  const hit = (q: Pt, t: Pt, hw: number) => bad(q) || bad({ x: q.x - t.y * hw, y: q.y + t.x * hw }) || bad({ x: q.x + t.y * hw, y: q.y - t.x * hw })
  return roads.flatMap((r) => {
    if (r.bridge || r.class === 'highway' || r.class === 'ramp' || r.id.startsWith(RING_ID_PREFIX) || r.points.length < 2) return [r]
    let pts = r.points
    for (const end of [1, 0]) {
      if (pts.length < 2) break
      const ps = end ? pts : [...pts].reverse() // the end last
      const e = ps[ps.length - 1], tail = ps[ps.length - 2]
      const dir = (a: Pt, b: Pt) => { const l = trig.hypot(b.x - a.x, b.y - a.y) || 1; return { x: (b.x - a.x) / l, y: (b.y - a.y) / l } }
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
    }
    return pts === r.points ? [r] : pts.length >= 2 && trig.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) >= 1 ? [{ ...r, points: pts }] : []
  })
}
