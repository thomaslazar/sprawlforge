import { difference, stroke, type Geom } from '../clip'
import { nearestOnPolyline, pointAtT, ringArea, ringCentroid, type Pt } from '../geometry'
import * as trig from '../math'
import { simpleParts } from './strips'

/** open ground no lot holds is kept this far off the block outline (the street side), and only counts if it is this big and this wide */
const OPEN_SETBACK_M = 12, OPEN_MIN_M2 = 600, OPEN_MIN_WIDTH_M = 6
/** the slit cut from a hole to the outer ring (m) */
const SLIT_M = 3
const toRing = (p: Pt[]) => [...p, p[0]].map((q) => [q.x, q.y] as [number, number])
const ccwRing = (r: Pt[]) => (ringArea(r) < 0 ? [...r].reverse() : r)

/** the pieces of the block's footprint (avoid: ground kept clear, e.g. the road strips that cross the block) (setback: off the outline, 12 m by default; a park block's own band is 7.5 m, so it uses less) that no lot or building holds, off the outline: each one a lot of open green. A piece with a hole (round a lot) is left alone. */
export function openGround(footprint: Pt[], held: Pt[][], setback: number | number[] = OPEN_SETBACK_M, avoid: Geom[] = []): Pt[][] {
  // a number keeps that far off the whole outline, an array (one per edge i -> i+1) keeps each edge its own distance
  const rims = typeof setback === 'number' ? [stroke(toRing(footprint), setback)]
    : footprint.flatMap((a, i) => setback[i] > 0 ? [stroke([[a.x, a.y], [footprint[(i + 1) % footprint.length].x, footprint[(i + 1) % footprint.length].y]], setback[i])] : [])
  const free = difference([toRing(footprint)], ...held.map((q) => [toRing(q)] as Geom), ...rims, ...avoid)
  // a piece round a lot (a hole) gets a slit from each hole to its outer ring, so it stays one ring
  const whole = free.flatMap((pg) => {
    if (pg.length === 1) return [pg]
    const outer = pg[0].map(([x, y]) => ({ x, y })), slits = pg.slice(1).map((h) => {
      const c = ringCentroid(h.map(([x, y]) => ({ x, y }))), q = pointAtT(outer, nearestOnPolyline(c, outer).t01)
      return stroke([[c.x, c.y], [q.x, q.y]], SLIT_M / 2)
    })
    return difference([pg[0]], ...(pg.slice(1).map((h) => [h] as Geom)), ...slits)
  })
  return whole
    .filter((pg) => pg.length === 1)
    .flatMap((pg) => simpleParts(ccwRing(pg[0].slice(0, -1).map(([x, y]) => ({ x, y })))))
    .filter((poly) => {
      const a = Math.abs(ringArea(poly)), per = poly.reduce((t, q, i) => t + trig.hypot(poly[(i + 1) % poly.length].x - q.x, poly[(i + 1) % poly.length].y - q.y), 0)
      return a >= OPEN_MIN_M2 && (2 * a) / per >= OPEN_MIN_WIDTH_M
    })
}
