import { intersection } from '../clip'
import { interiorCentroid, pointInRings, ringArea, ringCentroid, type Pt } from '../geometry'

const tuple = (r: Pt[]): [number, number][] => r.map((p) => [p.x, p.y])

const side = (a: Pt, b: Pt, c: Pt) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x))

/** false when two rings surely share no area; true when they might (a vertex or centroid of one inside the other, or two edges crossing properly) */
export function mayOverlap(a: Pt[], b: Pt[]): boolean {
  const inside = (r: Pt[], o: Pt[]) => r.some((p) => pointInRings(p, [o])) || pointInRings(ringCentroid(r), [o]) || pointInRings(interiorCentroid(r), [o])
  if (inside(a, b) || inside(b, a)) return true
  return a.some((p, i) => { const q = a[(i + 1) % a.length]; return b.some((r, j) => { const s = b[(j + 1) % b.length]; return side(p, q, r) * side(p, q, s) < 0 && side(r, s, p) * side(r, s, q) < 0 }) })
}

/** an edge normal of a or b separates them to within eps m: the shared area is at most eps x the ring extent (a sliver), so no rule threshold can be crossed. Neighbours sharing an edge end here, not in the clipper. Rings over 64 vertices skip the test (it is quadratic). */
const SLIVER_EPS = 5e-4
function separated(a: Pt[], b: Pt[]): boolean {
  if (a.length > 64 || b.length > 64) return false
  for (const r of [a, b])
    for (let i = 0; i < r.length; i++) {
      const p = r[i], q = r[(i + 1) % r.length], nx = p.y - q.y, ny = q.x - p.x, l = Math.hypot(nx, ny)
      if (l < 1e-9) continue
      let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity
      for (const v of a) { const d = v.x * nx + v.y * ny; if (d < a0) a0 = d; if (d > a1) a1 = d }
      for (const v of b) { const d = v.x * nx + v.y * ny; if (d < b0) b0 = d; if (d > b1) b1 = d }
      if (Math.min(a1, b1) - Math.max(a0, b0) <= SLIVER_EPS * l) return true
    }
  return false
}

/** area (m2) shared by two simple rings */
export function overlapArea(a: Pt[], b: Pt[]): number {
  if (separated(a, b)) return 0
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
