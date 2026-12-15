import { describe, expect, it } from 'vitest'
import { REF, replay, sector } from './sector.mjs'
import type { SectorModel } from '../gen/types'

// what a block holds, without the ids a replay numbers on its own
const holdings = (m: Pick<SectorModel, 'buildings' | 'lots' | 'blocks'>, id: string) => {
  const nth = new Map(m.buildings.filter((b) => b.blockId === id).map((b, i) => [b.id, i]))
  return {
  block: (({ id: _, ...b }) => b)(m.blocks.find((b) => b.id === id)!),
  lots: m.lots.filter((l) => l.blockId === id).map((l) => ({ poly: l.poly, kind: l.kind, role: l.role, apron: l.apron, buildings: l.buildingIds.map((b) => nth.get(b)),
    layout: l.layout && { ...l.layout, servesIds: l.layout.servesIds?.map((b) => nth.get(b) ?? b) } })),
  buildings: m.buildings.filter((b) => b.blockId === id).map(({ footprint, shape, parking, details, entrance, canopy }) => ({ footprint, shape, parking, details, entrance, canopy })),
  }
}

describe('replay', () => {
  it('lays a block exactly as the full map does', () => {
    const full = sector(REF.small)
    // a remainder lot (park-cut ground) is clipped against the lots of neighbouring blocks, which a replay of a few blocks does not lay
    const ids = full.blocks.filter((b, i) => i % 40 === 0 && !full.lots.some((l) => l.blockId === b.id && l.role === 'remainder')).map((b) => b.id)
    const r = replay(REF.small, ids)
    expect(r.blocks.map((b) => b.id)).toEqual(ids)
    for (const id of ids) expect(holdings(r, id), id).toEqual(holdings(full, id))
  })
})
