import type { Pt } from '../geometry'
import type { Rule, Violation } from './types'

/** R08: ids resolve, a block/building id carries its district ordinal, names are present, one POI per arcology and megablock */
export const r08References: Rule = {
  id: 'R08',
  severity: 'error',
  check(m) {
    const out: Violation[] = []
    const v = (at: Pt | undefined, ids: string[], msg: string) => out.push({ rule: 'R08', severity: 'error', at: at ?? { x: 0, y: 0 }, ids, msg })
    const districts = new Set(m.districts.map((d) => d.id)), blocks = new Set(m.blocks.map((b) => b.id)), buildings = new Set(m.buildings.map((b) => b.id))
    for (const d of m.districts) if (!d.name.length) v(d.labelAt, [d.id], `district ${d.id} has no name`)
    for (const r of m.roads) if (r.class !== 'street' && r.class !== 'ramp' && !(r.name ?? '').length) v(r.points[0], [r.id], `${r.class} ${r.id} has no name`)
    for (const b of m.blocks) {
      if (!districts.has(b.districtId)) v(b.poly[0], [b.id], `block ${b.id} names a missing district ${b.districtId}`)
      else if (!b.id.startsWith(`B${b.districtId.slice(1)}`)) v(b.poly[0], [b.id, b.districtId], `block ${b.id} does not carry district ${b.districtId}`)
    }
    for (const b of m.buildings) {
      if (!blocks.has(b.blockId)) v(b.footprint[0], [b.id], `building ${b.id} names a missing block ${b.blockId}`)
      else if (!b.blockId.startsWith(`B${b.districtId.slice(1)}`)) v(b.footprint[0], [b.id, b.blockId], `building ${b.id} is in block ${b.blockId} of another district`)
    }
    for (const p of m.pois) if (p.buildingId && !buildings.has(p.buildingId)) v(p.at, [p.id], `poi ${p.id} names a missing building ${p.buildingId}`)
    const marks = [...m.arcologies.map((l) => ({ l, type: 'arcology' })), ...m.megablocks.map((l) => ({ l, type: 'megablock' }))]
    for (const { l, type } of marks) {
      if (!l.name.length) v(l.center, [l.id], `${type} ${l.id} has no name`)
      const at = m.pois.filter((p) => p.type === type && p.at.x === l.center.x && p.at.y === l.center.y)
      if (at.length !== 1 || at[0].name !== l.name) v(l.center, [l.id], `${type} ${l.id} needs exactly one poi at its centre with its name`)
    }
    return out
  },
}
