import { bboxOf, pointInRings, ringArea, ringNearPolyline, ringsContainsFn, segmentsIntersect, type Pt, type Rect } from '../geometry'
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
    // the exact area clip against a shore polygon of thousands of points is slow, so it runs only where piece and water can share area:
    // a vertex of either inside the other, or an edge pair crossing. Edges are bucketed in a coarse grid so a piece reads only the shore near it.
    const CELL = 64
    const edgesOf = new Map<number, { f: (p: Pt) => boolean; cells: Map<string, number[]>; segs: Pt[][] }>()
    const waterIdx = (i: number) => {
      let e = edgesOf.get(i)
      if (!e) {
        const segs: Pt[][] = [], cells = new Map<string, number[]>()
        for (const rg of m.terrain.water[i]) for (let k = 0; k < rg.length; k++) {
          const a = { x: rg[k][0], y: rg[k][1] }, b = { x: rg[(k + 1) % rg.length][0], y: rg[(k + 1) % rg.length][1] }, id = segs.push([a, b]) - 1
          for (let cx = Math.floor(Math.min(a.x, b.x) / CELL); cx <= Math.floor(Math.max(a.x, b.x) / CELL); cx++) for (let cy = Math.floor(Math.min(a.y, b.y) / CELL); cy <= Math.floor(Math.max(a.y, b.y) / CELL); cy++) { const key = `${cx},${cy}`, l = cells.get(key); if (l) l.push(id); else cells.set(key, [id]) }
        }
        e = { f: ringsContainsFn(m.terrain.water[i]), cells, segs }; edgesOf.set(i, e)
      }
      return e
    }
    const touchesWater = (i: number, r: Pt[]): boolean => {
      const e = waterIdx(i), b = bboxOf(r)
      if (r.some((p) => e.f(p))) return true
      const seen = new Set<number>()
      for (let cx = Math.floor(b.x / CELL); cx <= Math.floor((b.x + b.w) / CELL); cx++) for (let cy = Math.floor(b.y / CELL); cy <= Math.floor((b.y + b.h) / CELL); cy++) for (const id of e.cells.get(`${cx},${cy}`) ?? []) {
        if (seen.has(id)) continue
        seen.add(id)
        const [p, q] = e.segs[id]
        if (Math.max(p.x, q.x) < b.x || Math.min(p.x, q.x) > b.x + b.w || Math.max(p.y, q.y) < b.y || Math.min(p.y, q.y) > b.y + b.h) continue
        if (pointInRings(p, [r])) return true
        for (let k = 0; k < r.length; k++) if (segmentsIntersect(p, q, r[k], r[(k + 1) % r.length])) return true
      }
      return false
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
