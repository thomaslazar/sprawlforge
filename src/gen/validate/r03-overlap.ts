import { bboxOf, type Pt } from '../geometry'
import { GridIndex } from './grid'
import { overlapArea } from './poly'
import type { Rule, Violation } from './types'

/** buildings and landmark grounds may share this much (m2) */
const OVERLAP_M2 = 0.5
/** lots may share this much (m2): they meet along cut edges, and a sliver plaza lot may graze its neighbour; a pool is drawn over its host lot, so it is no pair */
const LOT_OVERLAP_M2 = 5
/** lakes may share this much (m2), the outlines being coarse */
const LAKE_OVERLAP_M2 = 1
/** blocks may share this much (m2): a partial overlap above it is cut out of the earlier block */
const BLOCK_OVERLAP_M2 = 50

/** items sharing an id are pieces of one thing (a lake cut by the window) and may touch */
function pairs(items: { id: string; ring: Pt[]; filler?: boolean; green?: boolean }[], prefix: string, min: number, what: string, eitherFiller = false): Violation[] {
  const grid = new GridIndex(64)
  const by = new Map(items.map((i, n) => [`${prefix}:${n}`, i]))
  for (const [k, i] of by) grid.add(k, bboxOf(i.ring))
  const out: Violation[] = []
  for (const [k, a] of by)
    for (const k2 of grid.query(bboxOf(a.ring))) {
      if (!k2.startsWith(`${prefix}:`) || k2 <= k) continue
      const b = by.get(k2)!
      if (a.id === b.id) continue
      const area = overlapArea(a.ring, b.ring)
      if (area > min) out.push({ rule: 'R03', severity: (eitherFiller ? a.filler || b.filler || (a.green && b.green) : a.filler && b.filler) ? 'warn' : 'error', at: a.ring[0], ids: [a.id, b.id], msg: `${what} ${a.id} and ${b.id} overlap by ${area.toFixed(1)} m2` })
    }
  return out
}

/** R03: buildings, blocks and landmark grounds do not overlap and lakes */
export const r03Overlap: Rule = {
  id: 'R03',
  severity: 'error',
  check(m) {
    const filler = (kind: string) => ['plaza', 'yard'].includes(kind)
    const lotKind = new Map(m.lots.map((l) => [l.id, l.kind as string]))
    return [
      // warn: two buildings in overlapping filler lots overlap with them (ROADMAP)
      ...pairs(m.buildings.map((b) => ({ id: b.id, ring: b.footprint, filler: filler(lotKind.get(b.lotId) ?? '') })), 'bld', OVERLAP_M2, 'buildings'),
      ...pairs(m.lots.filter((l) => l.kind !== 'pool').map((l) => ({ id: l.id, ring: l.poly, filler: filler(l.kind), green: l.kind === 'green' })), 'lot', LOT_OVERLAP_M2, 'lots', true), // warn when a filler plaza/yard lot is one side or both are green (ROADMAP), error otherwise
      ...pairs(m.blocks.map((b) => ({ id: b.id, ring: b.footprint })), 'blk', BLOCK_OVERLAP_M2, 'blocks'),
      ...pairs([...m.landmarks.map((l) => ({ id: l.id, ring: l.ground })), ...m.arcologies.map((a) => ({ id: a.id, ring: a.plaza }))].filter((g) => g.ring.length > 2), 'gnd', OVERLAP_M2, 'grounds'),
      ...pairs(m.terrain.bodies.filter((b) => b.kind === 'lake' && b.poly[0]?.length > 2).map((b) => ({ id: b.id, ring: b.poly[0].map(([x, y]) => ({ x, y })) })), 'lake', LAKE_OVERLAP_M2, 'lakes'),
    ]
  },
}
