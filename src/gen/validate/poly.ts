import { intersection } from '../clip'
import { pointInRings, ringArea, ringCentroid, type Pt } from '../geometry'

const tuple = (r: Pt[]): [number, number][] => r.map((p) => [p.x, p.y])

const side = (a: Pt, b: Pt, c: Pt) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x))

/** false when two rings surely share no area; true when they might (a vertex or centroid of one inside the other, or two edges crossing properly) */
export function mayOverlap(a: Pt[], b: Pt[]): boolean {
  const inside = (r: Pt[], o: Pt[]) => r.some((p) => pointInRings(p, [o])) || pointInRings(ringCentroid(r), [o])
  if (inside(a, b) || inside(b, a)) return true
  return a.some((p, i) => { const q = a[(i + 1) % a.length]; return b.some((r, j) => { const s = b[(j + 1) % b.length]; return side(p, q, r) * side(p, q, s) < 0 && side(r, s, p) * side(r, s, q) < 0 }) })
}

/** area (m2) shared by two simple rings */
export function overlapArea(a: Pt[], b: Pt[]): number {
  if (!mayOverlap(a, b)) return 0
  return intersection([tuple(a)], [tuple(b)]).reduce((s, poly) => s + Math.abs(ringArea(poly[0].slice(0, -1).map(([x, y]) => ({ x, y })))), 0)
}

/** p inside the ring or within tol m of its outline */
export const segDist = (p: Pt, a: Pt, b: Pt): number => {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy)
}
/** p within lim m of the ring outline, early exit: most points sit on an edge */
export const within = (p: Pt, ring: Pt[], lim: number): boolean => ring.some((a, i) => segDist(p, a, ring[(i + 1) % ring.length]) <= lim)


export const insideOrOn = (p: Pt, ring: Pt[], tol: number): boolean => pointInRings(p, [ring]) || within(p, ring, tol)

export const mid = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })

/** the vertices plus a point every stepM m along each segment, so a long segment cannot jump a small ring */
export function along(pts: Pt[], stepM: number): Pt[] {
  const out = pts.slice(0, 1)
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / stepM))
    for (let k = 1; k <= n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n })
  }
  return out
}
