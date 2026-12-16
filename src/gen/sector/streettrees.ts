import { bboxOf, distToPolyline, pointAtT, pointInRings } from '../geometry'
import type { Rng } from '../rng'
import type { District, ParkRegion, Road, ZoneType } from '../types'

/** a street within this of a park region's edge gets trees (m): it leads to the park entrance */
const PARK_REACH_M = 60
/** corp districts stay bare from this corpDominance up */
const CORP_BARE = 0.75
const ARTERIAL_ZONES = new Set<ZoneType>(['residential', 'entertainment'])

/** which roads carry a row of street trees (ids); one rng draw per eligible road, linear in roads (bbox prefilters on districts and parks) */
export function treeRoads(roads: Road[], districts: District[], parks: ParkRegion[], greenery: number, rng: Rng, corpDominance = 0): Set<string> {
  const dBox = districts.map((d) => bboxOf(d.poly))
  const pBox = parks.map((p) => { const b = bboxOf(p.ring); return { x0: b.x - PARK_REACH_M, y0: b.y - PARK_REACH_M, x1: b.x + b.w + PARK_REACH_M, y1: b.y + b.h + PARK_REACH_M } })
  const out = new Set<string>(), rolls = new Map<string, number>()
  for (const r of roads) {
    if ((r.class !== 'street' && r.class !== 'arterial') || r.bridge || r.points.length < 2) continue
    const m = pointAtT(r.points, 0.5)
    const di = districts.findIndex((d, i) => m.x >= dBox[i].x && m.x <= dBox[i].x + dBox[i].w && m.y >= dBox[i].y && m.y <= dBox[i].y + dBox[i].h && pointInRings(m, [d.poly]))
    const zone = di < 0 ? undefined : districts[di].zone
    if (zone === 'industrial' || zone === 'docks' || (zone === 'corp' && corpDominance >= CORP_BARE)) continue
    // the pieces markWetSpans split a road into ('A002-1', 'A002-2') share one roll, so both banks of a lake match
    const base = r.id.split('-')[0]
    let roll = rolls.get(base)
    if (roll === undefined) rolls.set(base, roll = rng.next())
    if (r.class === 'street' && parks.some((p, i) => r.points.some((q) => q.x >= pBox[i].x0 && q.x <= pBox[i].x1 && q.y >= pBox[i].y0 && q.y <= pBox[i].y1) && r.points.some((q) => distToPolyline(q, [...p.ring, p.ring[0]]) <= PARK_REACH_M))) { out.add(r.id); continue }
    const chance = r.class === 'arterial' ? (zone && ARTERIAL_ZONES.has(zone) ? 0.3 + 0.4 * greenery : 0) : zone === 'residential' ? 0.15 + 0.3 * greenery : 0
    if (roll < chance) out.add(r.id)
  }
  return out
}
