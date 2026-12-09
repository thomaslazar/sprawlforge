import { distToPolyline, segmentCrossesPolyline, type Pt } from '../geometry'
import type { ReachSlice, Terrain } from '../types'
import * as trig from '../math'

/** river and canal slices of the window (streams are strokes: streets cross them freely) */
export const wideReaches = (terrain: Terrain): ReachSlice[] => (terrain.reaches ?? []).filter((r) => r.kind !== 'stream')

/** a reach-slice centre end this close to another slice's centre is a confluence */
export const CONFLUENCE_M = 1

/** ends of slices that lie on another slice's centre line (a tributary joins, or one reach hands over to the next) */
export function confluences(slices: ReachSlice[]): Pt[] {
  const out: Pt[] = []
  for (const a of slices) for (const end of [a.centre[0], a.centre[a.centre.length - 1]])
    if (slices.some((b) => b.id !== a.id && distToPolyline(end, b.centre) <= CONFLUENCE_M)) out.push(end)
  return out
}

/** the river and canal slices whose centre line p-q crosses */
export const crossedReaches = (terrain: Terrain, p: Pt, q: Pt): ReachSlice[] => wideReaches(terrain).filter((r) => segmentCrossesPolyline(p, q, r.centre))

/** a segment p-q crosses some river or canal centre line */
export const crossesReach = (terrain: Terrain, p: Pt, q: Pt): boolean => crossedReaches(terrain, p, q).length > 0

/** the foot of p on the slice centre: station (arc length along it), the full width there and the foot point */
export function stationOf(slice: ReachSlice, p: Pt): { s: number; widthM: number; at: Pt } {
  const c = slice.centre
  let best = { s: 0, widthM: slice.widthM[0], at: c[0] }, bestD = Infinity, run = 0
  for (let i = 0; i < c.length - 1; i++) {
    const a = c[i], b = c[i + 1], l = trig.hypot(b.x - a.x, b.y - a.y), l2 = l * l || 1
    const f = Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l2))
    const at = { x: a.x + f * (b.x - a.x), y: a.y + f * (b.y - a.y) }
    const d = trig.hypot(p.x - at.x, p.y - at.y)
    if (d < bestD) { bestD = d; best = { s: run + f * l, widthM: slice.widthM[i] + (slice.widthM[i + 1] - slice.widthM[i]) * f, at } }
    run += l
  }
  return best
}
