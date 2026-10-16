import { beforeAll, describe, expect, it } from 'vitest'
import { generateSector } from '../gen/sector/generate'
import { ringCentroid } from '../gen/geometry'
import type { SectorModel } from '../gen/types'
import { describeAt, parkingLine } from './inspect'
import { stateFromSearch } from './params'
import { materializeTags, resolveTags } from './tags'

let model: SectorModel
beforeAll(() => {
  const s = stateFromSearch('?seed=42&tags=coastal,medium,dense,fringe,lively,mixed,river,arcology&pack=generic&theme=print', 42)
  model = generateSector({ seed: s.seed, pack: s.pack, theme: s.theme, ...resolveTags(materializeTags(s.seed, s.tags)) })
}, 120_000)

describe('inspect', () => {
  it('finds a building with its block and district', () => {
    // a building whose centroid lies inside its own footprint (concave shapes may not)
    let r: ReturnType<typeof describeAt> = null
    for (const x of model.buildings.slice(0, 50)) {
      const h = describeAt(model, ringCentroid(x.footprint))
      if (h?.building?.id === x.id) { r = h; break }
    }
    expect(r).not.toBeNull()
    const b = r!.building!
    expect(r!.block?.id).toBe(b.blockId)
    expect(r!.district?.id).toBe(b.districtId)
  })
  it('returns null far outside all blocks', () => {
    expect(describeAt(model, { x: -1000, y: -1000 })).toBeNull()
  })
  it('returns a building-less parking lot', () => {
    const lot = model.lots.find((l) => l.kind === 'parking' && l.buildingIds.length === 0)!
    const p = ringCentroid(lot.poly)
    const r = describeAt(model, p)!
    expect(r.building).toBeUndefined()
    expect(r.lot?.kind).toBe('parking')
  })
  it('returns an arcology for a point inside its footprint', () => {
    const a = model.arcologies[0]
    const r = describeAt(model, ringCentroid(a.footprint))!
    expect(r.arcology?.id).toBe(a.id)
  })
  it('returns an arcology for a point outside every block', () => {
    const a = model.arcologies[0]
    const probes = [ringCentroid(a.footprint), ringCentroid(a.plaza)]
    const p = probes.find((q) => !describeAt(model, q)?.block) ?? probes[1]
    expect(describeAt(model, p)?.arcology?.id).toBe(a.id)
  })
  // no megablock case: seed 42 app params generate none
})

describe('parking line', () => {
  it('parking line names stalls and the served use', () => { const lot = model.lots.find((l) => l.layout?.kind === 'lot' && l.layout.servesIds.length)!; expect(parkingLine(lot, model)).toMatch(/^Parking lot · \d+ stalls · serves [A-Z]/) })
  it('parking line without a served building', () => { const lot = model.lots.find((l) => l.layout?.kind === 'lot')!; expect(parkingLine({ ...lot, layout: { ...lot.layout!, servesIds: [] } }, model)).toMatch(/^Parking lot · \d+ stalls$/) })
  it('driveway line', () => { const lot = model.lots.find((l) => l.layout?.kind === 'driveway'); if (lot) expect(parkingLine(lot, model)).toBe('Driveway') })
})
