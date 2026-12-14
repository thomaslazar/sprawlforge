import { bboxOf, distToPolyline, type Pt } from '../geometry'
import { intersection, type Ring } from '../clip'
import { ringArea } from '../geometry'
import { RING_ID_PREFIX } from '../landmarks/place'
import { SHORE_GAP_M } from '../sector/shoreclear'
import { inWater } from '../sector/bridges'
import { SYMBOL_LAND_M } from '../hydro/symbols'
import type { Rule, Violation } from './types'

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
const v = (at: Pt, ids: string[], msg: string): Violation => ({ rule: 'R01', severity: 'error', at, ids, msg })

/** R01: nothing stands in water; roads end clear of the shore symbol (bridges, highways and ramps are decks) */
export const r01Water: Rule = {
  id: 'R01',
  severity: 'error',
  check(m, ctx) {
    const t = m.terrain, out: Violation[] = []
    if (!t.water.length && !t.shores.length) return out
    // water polygons by bbox in the shared grid
    t.water.forEach((poly, i) => ctx.grid.add(`w${i}`, bboxOf(poly[0].map(([x, y]) => ({ x, y })))))
    const wet = (ring: Pt[]): boolean => {
      const near = ctx.grid.query(bboxOf(ring)).filter((id) => id[0] === 'w')
      const fp = [tuple(ring)]
      return near.some((id) => intersection(fp, t.water[+id.slice(1)]).reduce((a, p) => a + p.reduce((s, r, k) => s + (k ? -1 : 1) * Math.abs(ringArea(r.map(([x, y]) => ({ x, y })))), 0), 0) > OVERLAP_M2)
    }
    const point = (kind: string, id: string, p: Pt) => { if (inWater(t, p)) out.push(v(p, [id], `${kind} ${id} stands in water`)) }
    if (t.water.length) {
      for (const b of m.buildings) if (wet(b.footprint)) out.push(v(b.footprint[0], [b.id], `building ${b.id} overlaps water`))
      for (const l of m.lots) if (wet(l.poly)) out.push(v(l.poly[0], [l.id], `lot ${l.id} overlaps water`))
      for (const p of m.pois) point('poi', p.id, p.at)
      for (const l of m.landmarks) point('landmark', l.id, l.center)
    }
    for (const r of m.roads) {
      if (r.bridge || r.class === 'highway' || r.class === 'ramp' || !r.points.length) continue
      const bad = samples(r.points).find((p) => inWater(t, p))
      if (bad) { out.push(v(bad, [r.id], `road ${r.id} runs through water without a bridge`)); continue }
      if (r.id.startsWith(RING_ID_PREFIX)) continue
      for (const e of [r.points[0], r.points[r.points.length - 1]]) {
        const s = t.shores.find((sh) => sh.line.length > 1 && distToPolyline(e, sh.line) < SYMBOL_LAND_M[sh.type] + SHORE_GAP_M)
        if (s && !m.roads.some((o) => o !== r && o.points.length > 1 && distToPolyline(e, o.points) <= JOIN_M))
          out.push(v(e, [r.id, s.id], `road ${r.id} ends inside the shore symbol of ${s.id}`))
      }
    }
    return out
  },
}
