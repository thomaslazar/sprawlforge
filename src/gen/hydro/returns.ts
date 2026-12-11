import type { MultiPolygon } from '../clip'
import { pointInRings, type Pt } from '../geometry'
import * as trig from '../math'
import type { ShoreSlice } from '../types'

export const RETURN_M = 8   // a quay wall that ends against another kind of shore turns inland this far (5-10 m)
const WALL: string[] = ['quay', 'basin']
const MEET_M = 0.6

/**
 * The returns of the quay walls: where a quay (or basin) line ends on the end of a line of another kind (beach, riprap, marsh ...) the wall
 * turns RETURN_M inland, square to the line, as a real quay does; the other kind starts at that point. Each return is [end point, point inland].
 * The inland side is the one that is land; a return that would leave the land is cut short (to 5 m) or left out.
 */
export function quayReturns(shores: ShoreSlice[], land: MultiPolygon): Pt[][] {
  const rings = land.map(poly => poly.map(r => r.map(([x, y]): Pt => ({ x, y }))))
  const onLand = (p: Pt) => rings.some(r => pointInRings(p, r))
  const ends = shores.flatMap(s => s.line.length > 1 ? [{ s, at: 0 }, { s, at: s.line.length - 1 }] : [])
  const out: Pt[][] = []
  for (const e of ends) {
    if (!WALL.includes(e.s.type)) continue
    const p = e.s.line[e.at]
    if (!ends.some(o => o.s !== e.s && !WALL.includes(o.s.type) && trig.hypot(o.s.line[o.at].x - p.x, o.s.line[o.at].y - p.y) < MEET_M)) continue
    const q = e.s.line[e.at ? e.at - 1 : 1], l = trig.hypot(p.x - q.x, p.y - q.y)
    if (l < 1e-6) continue
    const nx = -(p.y - q.y) / l, ny = (p.x - q.x) / l // square to the wall
    for (const sg of [1, -1]) {
      const at = (d: number): Pt => ({ x: p.x + sg * nx * d, y: p.y + sg * ny * d })
      if (!onLand(at(1.5))) continue
      out.push([p, at(onLand(at(RETURN_M)) ? RETURN_M : 5)])
      break
    }
  }
  return out
}
