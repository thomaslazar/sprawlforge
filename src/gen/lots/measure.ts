import { distToPolyline, ringArea, type Pt } from '../geometry'
import * as trig from '../math'
import { arcEdges } from './fitbox'
import { entranceFacades } from './entrance'
import type { Bld } from './layout'

/** interior angles in degrees (ring in either orientation) */
export const interiorAngles = (ring: Pt[]): number[] => {
  const s = ringArea(ring) >= 0 ? 1 : -1, n = ring.length
  return ring.map((p, i) => {
    const a = ring[(i + n - 1) % n], b = ring[(i + 1) % n]
    const turn = trig.atan2((p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x), (p.x - a.x) * (b.x - p.x) + (p.y - a.y) * (b.y - p.y))
    return 180 - (s * turn * 180) / Math.PI
  })
}

/** shortest non-arc edge: arc points turn <= 15.5 degrees; an arc edge has both ends arc points, or one and continues an arc run (fitbox arcEdges) */
export const minNonArcEdge = (ring: Pt[]): number => {
  const n = ring.length
  const arcPt = interiorAngles(ring).map((a) => Math.abs(180 - a) <= 15.5)
  const arc = arcEdges(ring, (i) => arcPt[i])
  let m = Infinity
  for (let i = 0; i < n; i++) if (!arc[i]) m = Math.min(m, trig.hypot(ring[(i + 1) % n].x - ring[i].x, ring[(i + 1) % n].y - ring[i].y))
  return m
}

/** the polygon has an edge parallel (<= 5 degrees) to one of the building's entrance facades, its midpoint within `tol` m of it (R61.3) */
export const nearFacade = (poly: Pt[], b: { shape: string; footprint: Pt[]; details?: Pt[][]; entrance?: number }, tol: number): boolean =>
  entranceFacades({ details: [], ...b } as Bld).facades.some((f) => {
    const u = { x: f.b.x - f.a.x, y: f.b.y - f.a.y }, L = trig.hypot(u.x, u.y)
    return poly.some((p, i) => {
      const q = poly[(i + 1) % poly.length], e = { x: q.x - p.x, y: q.y - p.y }, l = trig.hypot(e.x, e.y)
      if (l <= 1e-6 || Math.abs(u.x * e.y - u.y * e.x) / (L * l) > trig.sin((5 * Math.PI) / 180)) return false
      // the part of the lot edge that runs along the facade (a merged gap lot, visual wave B, runs past a staggered slab's end): its middle within tol of the facade
      const t = (v: Pt) => ((v.x - f.a.x) * u.x + (v.y - f.a.y) * u.y) / L, t0 = Math.max(0, Math.min(t(p), t(q))), t1 = Math.min(L, Math.max(t(p), t(q)))
      if (t1 < t0) return distToPolyline({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }, [f.a, f.b]) <= tol
      const k = (t(q) - t(p)) || 1, m = ((t0 + t1) / 2 - t(p)) / k
      return distToPolyline({ x: p.x + e.x * m, y: p.y + e.y * m }, [f.a, f.b]) <= tol
    })
  })

