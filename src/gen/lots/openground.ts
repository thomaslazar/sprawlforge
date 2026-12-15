import { difference, intersection, stroke, strokeFast, type Geom, type MultiPolygon } from '../clip'
import { boxOf, ringArea, ringCentroid, type Pt } from '../geometry'
import * as trig from '../math'
import { simpleParts } from './strips'

/** open ground no lot holds is kept this far off the block outline (the street side), and only counts if it is this big and this wide */
const OPEN_SETBACK_M = 12, OPEN_MIN_M2 = 200, OPEN_MIN_WIDTH_M = 4.5
/** width of the cut through a hole (m) */
const CUT_M = 0.4
/** every vertex of a clip geometry, however deep */
const vertsOf = (g: unknown): Pt[] => (Array.isArray(g) && typeof g[0] === 'number' ? [{ x: g[0] as number, y: g[1] as number }] : Array.isArray(g) ? g.flatMap(vertsOf) : [])
const meets = (a: { x0: number; y0: number; x1: number; y1: number }, b: { x0: number; y0: number; x1: number; y1: number }) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1
const toRing = (p: Pt[]) => [...p, p[0]].map((q) => [q.x, q.y] as [number, number])
const ccwRing = (r: Pt[]) => (ringArea(r) < 0 ? [...r].reverse() : r)

/** the pieces of the block's footprint (avoid: ground kept clear, e.g. the road strips that cross the block) (setback: off the outline, 12 m by default; a park block's own band is 7.5 m, so it uses less) that no lot or building holds, off the outline: each one a lot of open green. A piece with a hole (round a lot) is left alone. */
export function openGround(footprint: Pt[], held: Pt[][], setback: number | number[] = OPEN_SETBACK_M, avoid: Geom[] = []): Pt[][] {
  // a number keeps that far off the whole outline, an array (one per edge i -> i+1) keeps each edge its own distance
  // lots (which do not overlap) that fill the block leave nothing: skip the clipping
  if (Math.abs(ringArea(footprint)) - held.reduce((t, q) => t + Math.abs(ringArea(q)), 0) < OPEN_MIN_M2) return []
  const clips = [...held.map((q) => [toRing(q)] as Geom), ...avoid].map((g) => ({ g, box: boxOf(vertsOf(g)) }))
  const heldNear = (poly: Pt[]): Geom[] => { const pb = boxOf(poly); return held.filter((q) => meets(pb, boxOf(q))).map((q) => [toRing(q)] as Geom) }
  const rims = typeof setback === 'number' ? [strokeFast(toRing(footprint), setback)]
    : footprint.flatMap((a, i) => setback[i] > 0 ? [stroke([[a.x, a.y], [footprint[(i + 1) % footprint.length].x, footprint[(i + 1) % footprint.length].y]], setback[i])] : [])
  const free = difference([toRing(footprint)], ...held.map((q) => [toRing(q)] as Geom), ...rims, ...avoid)
  // a piece round a lot (a hole) is cut in two by a thin line through the hole, again until no piece has a hole: a lot ring holds no hole,
  // and a slit to the outer ring is read back as a spike and dropped
  const solid = (pg: MultiPolygon[number], depth: number): MultiPolygon => {
    if (pg.length === 1 || depth > 6) return [pg]
    const xs = pg[0].map((q) => q[0]), c = ringCentroid(pg[1].map(([x, y]) => ({ x, y })))
    return difference([pg[0]], ...pg.slice(1).map((h) => [h] as Geom), stroke([[Math.min(...xs) - 1, c.y], [Math.max(...xs) + 1, c.y]], CUT_M / 2)).flatMap((q) => solid(q, depth + 1))
  }
  const whole = free.flatMap((pg) => solid(pg, 0))
  return whole
    .filter((pg) => pg.length === 1)
    .flatMap((pg) => simpleParts(ccwRing(pg[0].slice(0, -1).map(([x, y]) => ({ x, y })))))
    // a piece that pinches round a lot is refilled by simpleParts, lot included: take the lots out again (those near the piece)
    .flatMap((poly) => { const pb = boxOf(poly), near = clips.filter((c) => meets(pb, c.box)).map((c) => c.g); return difference([toRing(poly)], ...near).flatMap((pg) => solid(pg, 0)).filter((pg) => pg.length === 1).flatMap((pg) => simpleParts(ccwRing(pg[0].slice(0, -1).map(([x, y]) => ({ x, y }))))) })
    // and a piece simpleParts refilled once more is dropped, not kept
    .filter((poly) => intersection([toRing(poly)], ...heldNear(poly)).reduce((t, pg) => t + Math.abs(ringArea(pg[0].slice(0, -1).map(([x, y]) => ({ x, y })))), 0) < 0.5)
    .filter((poly) => {
      const a = Math.abs(ringArea(poly)), per = poly.reduce((t, q, i) => t + trig.hypot(poly[(i + 1) % poly.length].x - q.x, poly[(i + 1) % poly.length].y - q.y), 0)
      return a >= OPEN_MIN_M2 && (2 * a) / per >= OPEN_MIN_WIDTH_M
    })
}
