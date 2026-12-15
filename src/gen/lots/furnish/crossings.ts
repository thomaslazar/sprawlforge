import { difference, strokeFast as stroke } from '../../clip'
import { bboxOf, pointInRings, ringArea, type Pt } from '../../geometry'
import type { Furniture, ParkRegion, Road } from '../../types'

/** a part of the region cut by a road counts as a park of its own from this area (m2) */
const PART_M2 = 10_000
const STEP_M = 8, REACH_M = 30, OVERHANG_M = 4, DECK_WIDTH_M = 5

/**
 * Where a road cuts a region of size city or neighbourhood into at least two parts of PART_M2 each, one crossing per road: a `footbridge` at the
 * place the park is narrowest across the road, perpendicular to it, both ends inside a park lot (one in each part). The highway gets an `underpass`
 * where it runs on a deck ('elevated') and nothing otherwise. The crossing is furniture of the lot holding its first end.
 */
export function crossings(region: Pick<ParkRegion, 'ring' | 'size'>, roads: Road[], lots: Array<{ id: string; poly: Pt[] }>): Array<{ lotId: string; item: Furniture }> {
  if (region.size === 'pocket') return []
  const out: Array<{ lotId: string; item: Furniture }> = [], rb = bboxOf(region.ring), ring = [...region.ring, region.ring[0]].map((p) => [p.x, p.y] as [number, number])
  const lotAt = (p: Pt) => lots.find((l) => pointInRings(p, [l.poly]))
  for (const road of roads) {
    if (road.bridge || (road.class !== 'arterial' && road.class !== 'highway') || road.points.length < 2) continue
    const b = bboxOf(road.points)
    if (b.x > rb.x + rb.w || b.x + b.w < rb.x || b.y > rb.y + rb.h || b.y + b.h < rb.y) continue
    // only the stretch near the region is stroked (a road runs for km, the region is a few hundred m)
    const m = road.width / 2 + 1, hit = road.points.map((p, i) => i + 1 < road.points.length && Math.max(p.x, road.points[i + 1].x) >= rb.x - m && Math.min(p.x, road.points[i + 1].x) <= rb.x + rb.w + m && Math.max(p.y, road.points[i + 1].y) >= rb.y - m && Math.min(p.y, road.points[i + 1].y) <= rb.y + rb.h + m)
    const lo = hit.indexOf(true), hi = hit.lastIndexOf(true)
    if (lo < 0) continue
    const parts = difference([ring], stroke(road.points.slice(lo, hi + 2).map((p) => [p.x, p.y] as [number, number]), road.width / 2)).map((pg) => pg[0].map(([x, y]) => ({ x, y }))).filter((r) => Math.abs(ringArea(r)) >= PART_M2)
    if (parts.length < 2) continue
    const total = road.points.reduce((s, p, i) => s + (i ? Math.hypot(p.x - road.points[i - 1].x, p.y - road.points[i - 1].y) : 0), 0)
    let best: { a: Pt; b: Pt; la: string; len: number } | undefined, run = 0
    for (let i = 0; i + 1 < road.points.length; i++) {
      const p0 = road.points[i], p1 = road.points[i + 1], L = Math.hypot(p1.x - p0.x, p1.y - p0.y), ux = (p1.x - p0.x) / L, uy = (p1.y - p0.y) / L
      for (let s = STEP_M / 2; s < L; s += STEP_M) {
        const c = { x: p0.x + ux * s, y: p0.y + uy * s }
        if (road.class === 'highway' && !road.segments?.some((g) => g.level === 'elevated' && (run + s) / total >= g.from && (run + s) / total <= g.to)) continue
        const end = (side: number) => {
          for (let d = road.width / 2 + 1; d <= road.width / 2 + REACH_M; d += 1.5) {
            const q = { x: c.x - uy * d * side, y: c.y + ux * d * side }, l = lotAt(q)
            if (l && lotAt({ x: q.x - uy * OVERHANG_M * side, y: q.y + ux * OVERHANG_M * side })) return { q: { x: q.x - uy * OVERHANG_M * side, y: q.y + ux * OVERHANG_M * side }, l }
          }
        }
        const ea = end(1), eb = end(-1)
        if (!ea || !eb) continue
        const pa = parts.findIndex((r) => pointInRings(ea.q, [r])), pb = parts.findIndex((r) => pointInRings(eb.q, [r]))
        if (pa < 0 || pb < 0 || pa === pb) continue
        const len = Math.hypot(ea.q.x - eb.q.x, ea.q.y - eb.q.y)
        if (!best || len < best.len) best = { a: ea.q, b: eb.q, la: ea.l.id, len }
      }
      run += L
    }
    if (best) out.push({ lotId: best.la, item: { kind: road.class === 'highway' ? 'underpass' : 'footbridge', ring: [best.a, best.b], open: true, width: DECK_WIDTH_M } })
  }
  return out
}
