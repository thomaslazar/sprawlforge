import { bboxOf, pointInRings, ringArea, ringNearPolyline, ringsContainsFn, type Pt, type Rect } from '../geometry'
import { overlapArea } from './poly'
import type { FurnitureKind } from '../types'
import type { Rule, Violation } from './types'

/** a piece may stick out of its lot, or lie on water, by this much (m2) */
const SLACK_M2 = 1
/** may stand on water: they are water, or cross it; a lawn is the lot's ground and the water layer paints over it */
const WET_OK: FurnitureKind[] = ['lawn', 'pond', 'stream', 'footbridge', 'underpass']
/** buildings and play things: no road's paved width under them */
const STRUCTURES: FurnitureKind[] = ['pavilion', 'kiosk', 'playground', 'fountain', 'shed', 'plot']

/** area of the ring on a water polygon: the outer ring less its holes (islands are land) */
const wetArea = (r: Pt[], w: [number, number][][]): number => w.reduce((s, h, i) => s + (i ? -1 : 1) * overlapArea(r, h.map(([x, y]) => ({ x, y }))), 0)
const grow = (b: Rect, d: number): Rect => ({ x: b.x - d, y: b.y - d, w: b.w + 2 * d, h: b.h + 2 * d })

/** R20: furniture lies inside its lot, trees and structures stay off water, structures off the paved road */
export const r20Furniture: Rule = {
  id: 'R20',
  severity: 'error',
  check(m, ctx) {
    const out: Violation[] = []
    if (!m.lots.some((l) => l.furniture?.length)) return out
    // the exact area clip against a shore polygon of thousands of points is slow, so it runs only where a corner or edge midpoint of the piece is in the water, or water lies inside the piece
    const inside = new Map<number, (p: Pt) => boolean>()
    const touchesWater = (i: number, r: Pt[]): boolean => {
      let f = inside.get(i)
      if (!f) { f = ringsContainsFn(m.terrain.water[i]); inside.set(i, f) }
      return r.some((p, k) => f!(p) || f!({ x: (p.x + r[(k + 1) % r.length].x) / 2, y: (p.y + r[(k + 1) % r.length].y) / 2 })) || pointInRings({ x: m.terrain.water[i][0][0][0], y: m.terrain.water[i][0][0][1] }, [r])
    }
    const v = (at: Pt, id: string, msg: string): Violation => ({ rule: 'R20', severity: 'error', at, ids: [id], msg })
    m.terrain.water.forEach((poly, i) => ctx.grid.add(`water:${i}`, bboxOf(poly[0].map(([x, y]) => ({ x, y })))))
    m.roads.forEach((r, i) => { if (r.points.length > 1) ctx.grid.add(`froad:${i}`, grow(bboxOf(r.points), r.width / 2)) })
    for (const l of m.lots) for (const f of l.furniture ?? []) {
      const box = bboxOf(f.ring), near = ctx.grid.query(box)
      if (!f.open && Math.abs(ringArea(f.ring)) - overlapArea(f.ring, l.poly) > SLACK_M2) out.push(v(f.ring[0], l.id, `${f.kind} of lot ${l.id} sticks out of the lot`))
      if (!f.open && !WET_OK.includes(f.kind))
        for (const id of near) if (id.startsWith('water:') && touchesWater(+id.slice(6), f.ring) && wetArea(f.ring, m.terrain.water[+id.slice(6)]) > SLACK_M2) { out.push(v(f.ring[0], l.id, `${f.kind} of lot ${l.id} lies on water`)); break }
      if (STRUCTURES.includes(f.kind))
        for (const id of near) if (id.startsWith('froad:')) {
          const r = m.roads[+id.slice(6)]
          if (ringNearPolyline(f.ring, r.points, r.width / 2)) { out.push(v(f.ring[0], l.id, `${f.kind} of lot ${l.id} stands on road ${r.id}`)); break }
        }
    }
    return out
  },
}
