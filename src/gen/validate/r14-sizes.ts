import { distToPolyline, pointInRings, ringArea, ringCentroid, type Pt } from '../geometry'
import { widthOk } from '../lots/fitbox'
import { minNonArcEdge } from '../lots/measure'
import { inWater } from '../sector/bridges'
import type { Rule, Violation } from './types'

const MIN_EDGE_M = 3, MIN_WIDTH_M = 6, MIN_AREA_M2 = 60
/** a land block bigger than this is not street-sized (m2) */
const MAX_BLOCK_M2 = 60000
/** a block this near the window edge is cut by it, a centroid this near water is a shore block (m) */
const EDGE_M = 150, WET_M = 150
/** a megablock's block stays big: the planned core's infill cuts keep out of it (m) */
const CORE_M = 250
/** a strip, sheds or bigbox block of this area or more is built, any other block at SPARSE_BLOCK_M2 (m2) */
const BUILT_BLOCK_M2 = 3000, SPARSE_BLOCK_M2 = 5000
/** open lots cover at least this share of a block's lots: no fabric builds on it */
const OPEN_SHARE = 0.9
/** a strip block whose first piece is shallower than this is a sliver (m) */
const MIN_STRIP_DEPTH_M = 8
/** water, land and body rings: at least this many points (closed) and area (m2) */
const MIN_RING_PTS = 4, MIN_RING_M2 = 1

const area = (r: Pt[]) => Math.abs(ringArea(r))

/** R14: buildings are no smaller than a house, blocks are street-sized and built, water rings are not slivers */
export const r14Sizes: Rule = {
  id: 'R14',
  severity: 'error',
  check(m) {
    const out: Violation[] = []
    const v = (severity: 'error' | 'warn', at: Pt, ids: string[], msg: string) => out.push({ rule: 'R14', severity, at, ids, msg })
    for (const b of m.buildings) {
      const f = b.footprint
      // fast path: a quad with every edge at least MIN_WIDTH_M passes the edge and width probes (most buildings)
      if (f.length === 4 && f.every((p, i) => Math.hypot(f[(i + 1) % 4].x - p.x, f[(i + 1) % 4].y - p.y) >= MIN_WIDTH_M) && area(f) >= MIN_AREA_M2) continue
      if (area(f) < MIN_AREA_M2 - 1e-6) v('error', f[0], [b.id], `building ${b.id} is ${area(f).toFixed(0)} m2`)
      else if (minNonArcEdge(f) < MIN_EDGE_M - 1e-6) v('error', f[0], [b.id], `building ${b.id} has an edge under ${MIN_EDGE_M} m`)
      else if (!widthOk(f, MIN_WIDTH_M)) v('error', f[0], [b.id], `building ${b.id} is narrower than ${MIN_WIDTH_M} m`)
    }
    const S = m.meta.sizeM
    for (const b of m.blocks) {
      if (area(b.footprint) <= MAX_BLOCK_M2 || b.style === 'strip' || b.flags.stripDepths) continue
      const c = ringCentroid(b.footprint)
      const wet = inWater(m.terrain, c) || [0, 1, 2, 3, 4, 5, 6, 7].some((k) => inWater(m.terrain, { x: c.x + WET_M * Math.cos((k * Math.PI) / 4), y: c.y + WET_M * Math.sin((k * Math.PI) / 4) }))
      const core = m.megablocks.some((k) => k.core.some((p) => pointInRings(p, [b.footprint])) || pointInRings(k.center, [b.footprint]) || distToPolyline(k.center, [...b.footprint, b.footprint[0]]) <= CORE_M)
      if (Math.min(c.x, c.y, S - c.x, S - c.y) >= EDGE_M && !wet && !core && !m.arcologies.some((a) => pointInRings(a.center, [b.footprint])))
        v('warn', c, [b.id], `block ${b.id} is ${area(b.footprint).toFixed(0)} m2, not street-sized`)
    }
    // big blocks are built, unless no fabric builds on them
    // a block no fabric builds on is open ground: its lots are `open` or `remainder` ones
    const built = new Set(m.buildings.map((b) => b.blockId)), lotted = new Map<string, { all: number; open: number }>()
    for (const l of m.lots) {
      const t = lotted.get(l.blockId) ?? { all: 0, open: 0 }, a = area(l.poly)
      lotted.set(l.blockId, { all: t.all + a, open: t.open + (l.role === 'open' || l.role === 'remainder' ? a : 0) })
    }
    for (const b of m.blocks) {
      const a = area(b.footprint), t = lotted.get(b.id) ?? { all: 0, open: 0 }
      if (built.has(b.id) || a < BUILT_BLOCK_M2 || (t.all > 0 && t.open >= OPEN_SHARE * t.all)) continue
      const fabric = ['strip', 'sheds', 'bigbox'].includes(b.style) && !((b.flags.stripDepths?.[0] ?? 99) < MIN_STRIP_DEPTH_M)
      // any other style: a plaza, a park, a landmark ground and a block drawn over water are open by design
      if (fabric || (t.all > 0 && a >= SPARSE_BLOCK_M2 && !['plaza', 'park', 'landmark', 'arcology'].includes(b.style) && !inWater(m.terrain, ringCentroid(b.footprint))))
        v('warn', b.footprint[0], [b.id], `${b.style} block ${b.id} of ${a.toFixed(0)} m2 has no building`)
    }
    const rings = (name: string, polys: [number, number][][][]) => polys.forEach((poly, i) => {
      const pts = (r: [number, number][]) => r.map(([x, y]) => ({ x, y }))
      if (area(pts(poly[0])) < MIN_RING_M2 || poly.some((r) => r.length < MIN_RING_PTS)) v('error', pts(poly[0])[0] ?? { x: 0, y: 0 }, [`${name}:${i}`], `${name} ring ${i} is a sliver`)
    })
    rings('water', m.terrain.water); rings('land', m.terrain.land); rings('body', m.terrain.bodies.map((b) => b.poly))
    return out
  },
}
