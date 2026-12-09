import { distToPolyline, pointInRings, segmentCrossesPolyline, type Pt } from '../geometry'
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

/** a loop closes when its centre line comes back within NECK_W widths across the neck, after more than LOOP_W widths of river */
const NECK_W = 3, LOOP_W = 6

const loopMemo = new WeakMap<Terrain, Pt[][]>()
/**
 * Tight meanders: for each river or canal slice, the closed polygons between two stations whose centre-to-centre gap is under 3 W
 * while the river between them runs over 6 W. The land inside such a loop is cut off by water on nearly every side.
 * ponytail: the first pair found per station wins and a loop is skipped past; a hairpin counts whole. Pairs are tried within 30 W of arc only.
 */
export function meanderLoops(terrain: Terrain): Pt[][] {
  let out = loopMemo.get(terrain)
  if (out) return out
  out = []
  for (const r of wideReaches(terrain)) {
    const c = r.centre, arc = [0]
    for (let i = 1; i < c.length; i++) arc.push(arc[i - 1] + trig.hypot(c[i].x - c[i - 1].x, c[i].y - c[i - 1].y))
    for (let i = 0; i < c.length - 1; i++) {
      const w = Math.max(r.widthM[i], 1)
      let best = -1, bestD = NECK_W * w
      for (let j = i + 1; j < c.length && arc[j] - arc[i] <= 30 * w; j++) {
        if (arc[j] - arc[i] <= LOOP_W * w) continue
        const d = trig.hypot(c[j].x - c[i].x, c[j].y - c[i].y)
        if (d < bestD) { bestD = d; best = j }
      }
      if (best > 0) { out.push(c.slice(i, best + 1)); i = best }
    }
  }
  loopMemo.set(terrain, out)
  return out
}

/** p lies on the land inside a tight meander */
export const insideMeander = (terrain: Terrain, p: Pt): boolean => meanderLoops(terrain).some((loop) => pointInRings(p, [loop]))
