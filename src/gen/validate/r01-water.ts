import { bboxOf, distToPolyline, pointInRings, ringArea, segmentsIntersect, type Pt } from '../geometry'
import { intersection, type Ring } from '../clip'
import { RING_ID_PREFIX } from '../landmarks/place'
import { SHORE_GAP_M } from '../sector/shoreclear'
import { inWater } from '../sector/bridges'
import { SYMBOL_LAND_M } from '../hydro/symbols'
import type { Rule, Violation } from './types'

/** a block is on water above this share of its footprint under water */
const BLOCK_WET_SHARE = 0.25
/** a block under this (m2) is a clipping sliver: its wet share is rounding (B2001 on 1654324036) */
const SLIVER_M2 = 5
/** a footprint counts as on water above this overlap (m2) */
const OVERLAP_M2 = 1
/** a road end resting on another road's centreline within this is a junction and may sit in the gap (m), as in sector/shoreclear.ts */
const JOIN_M = 2

/** vertices plus a point every STEP_M along each segment, so a long segment cannot jump a river */
const STEP_M = 4
function samples(pts: Pt[]): Pt[] {
  const out = [pts[0]]
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / STEP_M)
    for (let k = 1; k <= n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n })
  }
  return out
}

const tuple = (r: Pt[]): Ring => r.map((p) => [p.x, p.y])
const v = (at: Pt, ids: string[], msg: string, severity: Violation['severity'] = 'error'): Violation => ({ rule: 'R01', severity, at, ids, msg })

/** R01: nothing stands in water; roads end clear of the shore symbol (bridges, highways and ramps are decks) */
export const r01Water: Rule = {
  id: 'R01',
  severity: 'error',
  check(m, ctx) {
    const t = m.terrain, out: Violation[] = [], edges = new Map<string, [Pt, Pt]>()
    if (!t.water.length && !t.shores.length) return out
    // water polygons and their edges by bbox in the shared grid
    t.water.forEach((poly, i) => {
      ctx.grid.add(`water:${i}`, bboxOf(poly[0].map(([x, y]) => ({ x, y }))))
      poly.forEach((ring, r) => ring.forEach(([x0, y0], k) => {
        const [x1, y1] = ring[(k + 1) % ring.length]
        edges.set(`wedge:${i}:${r}:${k}`, [{ x: x0, y: y0 }, { x: x1, y: y1 }])
        ctx.grid.add(`wedge:${i}:${r}:${k}`, { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) })
      }))
    })
    const area = (ring: Pt[]) => Math.abs(ringArea(ring))
    const wetM2 = (ring: Pt[]): number => {
      const box = bboxOf(ring), near = ctx.grid.query(box), wedges = near.filter((id) => id.startsWith('wedge:')).map((id) => edges.get(id)!)
      const wetV = ring.filter((p) => inWater(t, p)).length
      if (wetV === 0 && !wedges.length) return 0
      // clipping against a sea polygon is slow: only clip when a water edge touches the ring or a water vertex lies in it
      const crossed = wedges.some(([a, b]) => pointInRings(a, [ring]) || ring.some((p, i) => segmentsIntersect(p, ring[(i + 1) % ring.length], a, b)))
      if (!crossed) return wetV === ring.length ? area(ring) : 0
      const fp = [tuple(ring)]
      return Math.max(0, ...near.filter((id) => id.startsWith('water:')).map((id) => intersection(fp, t.water[+id.slice(6)]).reduce((a, p) => a + p.reduce((s, r, k) => s + (k ? -1 : 1) * Math.abs(ringArea(r.map(([x, y]) => ({ x, y })))), 0), 0)))
    }
    const wet = (ring: Pt[]): boolean => wetM2(ring) > OVERLAP_M2
    const point = (kind: string, id: string, p: Pt) => { if (inWater(t, p)) out.push(v(p, [id], `${kind} ${id} stands in water`)) }
    if (t.water.length) {
      for (const b of m.buildings) if (wet(b.footprint)) out.push(v(b.footprint[0], [b.id], `building ${b.id} overlaps water`))
      for (const l of m.lots) if (wet(l.poly)) out.push(v(l.poly[0], [l.id], `lot ${l.id} overlaps water`))
      for (const p of m.pois) point('poi', p.id, p.at)
      for (const l of m.landmarks) point('landmark', l.id, l.center)
    }
    // a block mostly under water (blocks touch shores and the clip is coarse: REF blocks lose up to a few percent), or an alley running in it
    for (const b of m.blocks) {
      const w = wetM2(b.footprint)
      if (area(b.footprint) >= SLIVER_M2 && w > BLOCK_WET_SHARE * area(b.footprint)) out.push(v(b.footprint[0], [b.id], `block ${b.id} is ${Math.round((100 * w) / area(b.footprint))} % water`))
      for (const [a, z] of b.alleys) point('alley of block', b.id, { x: (a.x + z.x) / 2, y: (a.y + z.y) / 2 })
    }
    // shore lines with their bbox grown by the symbol reach: most road ends are nowhere near one
    const shores = t.shores.filter((sh) => sh.line.length > 1).map((sh) => {
      const b = bboxOf(sh.line), reach = SYMBOL_LAND_M[sh.type] + SHORE_GAP_M
      return { sh, reach, x0: b.x - reach, y0: b.y - reach, x1: b.x + b.w + reach, y1: b.y + b.h + reach }
    })
    for (const r of m.roads) {
      if (r.bridge || r.class === 'highway' || r.class === 'ramp' || !r.points.length) continue
      const bad = samples(r.points).find((p) => inWater(t, p))
      if (bad) { out.push(v(bad, [r.id], `road ${r.id} runs through water without a bridge`)); continue }
      if (r.id.startsWith(RING_ID_PREFIX)) continue
      for (const e of [r.points[0], r.points[r.points.length - 1]]) {
        const s = shores.find((q) => q.sh.line.length > 1 && e.x >= q.x0 && e.x <= q.x1 && e.y >= q.y0 && e.y <= q.y1 && distToPolyline(e, q.sh.line) < q.reach)?.sh
        if (s && !m.roads.some((o) => o !== r && o.points.length > 1 && distToPolyline(e, o.points) <= JOIN_M))
          out.push(v(e, [r.id, s.id], `road ${r.id} ends inside the shore symbol of ${s.id}`, 'warn'))
      }
    }
    return out
  },
}
