import { pointInRings, ringCentroid } from '../geometry'
import { footprintTouchPoints } from '../sector/generate'
import { insideOrOn, mid } from './poly'
import type { Rule, Violation } from './types'

/** a lot or building vertex may sit this far outside its block outline (m) */
const VERTEX_TOL_M = 0.5
/** a lot edge midpoint may sit this far outside the block (m): a chord must not cut across the outside */
const MID_TOL_M = 0.05

/** R05: lots and buildings stand in their block, a block's centroid (or an edge point) in its district */
export const r05Containment: Rule = {
  id: 'R05',
  severity: 'error',
  check(m) {
    const out: Violation[] = []
    const blocks = new Map(m.blocks.map((b) => [b.id, b]))
    const v = (at: { x: number; y: number }, ids: string[], msg: string) => out.push({ rule: 'R05', severity: 'error', at, ids, msg })
    for (const l of m.lots) {
      const b = blocks.get(l.blockId)
      if (!b || l.poly.length < 3) continue
      const bad = l.poly.find((p) => !insideOrOn(p, b.footprint, VERTEX_TOL_M)) ?? l.poly.map((p, i) => mid(p, l.poly[(i + 1) % l.poly.length])).find((p) => !insideOrOn(p, b.footprint, MID_TOL_M))
      if (bad) v(bad, [l.id, b.id], `lot ${l.id} leaves block ${b.id}`)
    }
    for (const bl of m.buildings) {
      const b = blocks.get(bl.blockId), bad = b && bl.footprint.find((p) => !insideOrOn(p, b.footprint, VERTEX_TOL_M))
      if (bad) v(bad, [bl.id, bl.blockId], `building ${bl.id} leaves block ${bl.blockId}`)
    }
    const districts = new Map(m.districts.map((d) => [d.id, d]))
    for (const b of m.blocks) {
      const d = districts.get(b.districtId)
      if (!d || b.poly.length < 3) continue
      if (!pointInRings(ringCentroid(b.poly), [d.poly]) && !footprintTouchPoints(b.footprint).some((p) => pointInRings(p, [d.poly])))
        v(ringCentroid(b.poly), [b.id, d.id], `block ${b.id} lies outside district ${d.id}`)
    }
    return out
  },
}
