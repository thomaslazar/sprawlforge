import { bboxOf, type Pt } from '../geometry'
import { overlapArea } from './poly'
import type { Ctx, Rule, Violation } from './types'

/** buildings and landmark grounds may share this much (m2) */
const OVERLAP_M2 = 0.5
/** blocks may share this much (m2): a partial overlap above it is cut out of the earlier block */
const BLOCK_OVERLAP_M2 = 50

function pairs(items: { id: string; ring: Pt[] }[], prefix: string, min: number, what: string, ctx: Ctx): Violation[] {
  const by = new Map(items.map((i) => [`${prefix}:${i.id}`, i]))
  for (const [k, i] of by) ctx.grid.add(k, bboxOf(i.ring))
  const out: Violation[] = []
  for (const [k, a] of by)
    for (const k2 of ctx.grid.query(bboxOf(a.ring))) {
      if (!k2.startsWith(`${prefix}:`) || k2 <= k) continue
      const b = by.get(k2)!, area = overlapArea(a.ring, b.ring)
      if (area > min) out.push({ rule: 'R03', severity: 'error', at: a.ring[0], ids: [a.id, b.id], msg: `${what} ${a.id} and ${b.id} overlap by ${area.toFixed(1)} m2` })
    }
  return out
}

/** R03: buildings, blocks and landmark grounds do not overlap (lakes: stage-level, see hydro tests) */
export const r03Overlap: Rule = {
  id: 'R03',
  severity: 'error',
  check(m, ctx) {
    return [
      ...pairs(m.buildings.map((b) => ({ id: b.id, ring: b.footprint })), 'bld', OVERLAP_M2, 'buildings', ctx),
      ...pairs(m.blocks.map((b) => ({ id: b.id, ring: b.footprint })), 'blk', BLOCK_OVERLAP_M2, 'blocks', ctx),
      ...pairs([...m.landmarks.map((l) => ({ id: l.id, ring: l.ground })), ...m.arcologies.map((a) => ({ id: a.id, ring: a.plaza }))].filter((g) => g.ring.length > 2), 'gnd', OVERLAP_M2, 'grounds', ctx),
    ]
  },
}
