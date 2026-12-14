import { intersection } from '../clip'
import { distToPolyline, pointInRings, ringArea, type Pt } from '../geometry'

const tuple = (r: Pt[]): [number, number][] => r.map((p) => [p.x, p.y])

/** area (m2) shared by two simple rings */
export function overlapArea(a: Pt[], b: Pt[]): number {
  return intersection([tuple(a)], [tuple(b)]).reduce((s, poly) => s + Math.abs(ringArea(poly[0].slice(0, -1).map(([x, y]) => ({ x, y })))), 0)
}

/** p inside the ring or within tol m of its outline */
export const insideOrOn = (p: Pt, ring: Pt[], tol: number): boolean =>
  pointInRings(p, [ring]) || distToPolyline(p, [...ring, ring[0]]) <= tol

export const mid = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
