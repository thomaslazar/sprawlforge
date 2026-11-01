import { beforeAll, describe, expect, it } from 'vitest'
import { generateSector } from '../gen/sector/generate'
import { ringCentroid } from '../gen/geometry'
import type { SectorModel } from '../gen/types'
import { describeAt, idLine, buildingTitle, landValueLine, parkingLine, buildingParkingLine, ownLotLine } from './inspect'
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

describe('truck yard and garage lines', () => {
  it('truck yard', () => { const l = model.lots.find((x) => x.apron)!; expect(parkingLine(l, model)).toBe('Truck yard') })
  it('garage row', () => { const l = model.lots.find((x) => x.layout?.kind === 'garages')!; expect(parkingLine(l, model)).toMatch(/^Garage row · \d+ garages$/) })
  it('deck', () => { const l = model.lots.find((x) => x.layout?.kind === 'deck')!; expect(parkingLine(l, model)).toMatch(/^Parking deck · \d+ stalls$/) })
  it('a building on a deck or garage-row lot shows the lot line, not "on street"', () => {
    for (const [kind, re] of [['garages', /^Garage row · \d+ garages$/], ['deck', /^Parking deck · \d+ stalls$/]] as const) {
      const l = model.lots.find((x) => x.layout?.kind === kind)!, b = model.buildings.find((x) => x.lotId === l.id)!
      expect(b.parking).toBeUndefined()
      expect(ownLotLine(b, l, model)).toMatch(re)
    }
    const plain = model.lots.find((x) => x.layout?.kind === 'lot')!
    expect(ownLotLine(model.buildings[0], plain, model)).toBeNull()
  })
})

describe('building parking line', () => {
  const b = (parking?: 'surface' | 'underground' | 'street' | 'garage') => ({ ...model.buildings[0], parking })
  it('underground and street give their lines, surface and unset none', () => {
    expect(buildingParkingLine(b('underground'))).toBe('Underground parking')
    expect(buildingParkingLine(b('street'))).toBe('Parking: on street')
    expect(buildingParkingLine(b('surface'))).toBeNull()
    expect(buildingParkingLine(b())).toBeNull()
  })
})

describe('idLine', () => {
  const blk = { id: 'B3506' } as never, bld = { id: 'BLD6679' } as never, lot = { id: 'LOT1842' } as never
  it('block + building + lot + rounded position', () => {
    expect(idLine({ block: blk, building: bld, lot }, { x: 2981.4, y: 1974.6 })).toBe('B3506 · BLD6679 · LOT1842 · 2981, 1975 m')
  })
  it('landmark pick', () => {
    expect(idLine({ arcology: { id: 'A1' } as never }, { x: 1, y: 2 })).toBe('A1 · 1, 2 m')
  })
  it('lot-only pick', () => {
    expect(idLine({ block: blk, lot }, { x: 5, y: 6 })).toBe('B3506 · LOT1842 · 5, 6 m')
  })
})

describe('land value line', () => {
  it('reads n of 4', () => { expect(landValueLine({ ...model.blocks[0], landValue: 3 })).toBe('Land value: 3 of 4'); expect(landValueLine({ ...model.blocks[0], landValue: undefined })).toBeNull() })
})

it('pooled garage title', () => {
  const b = model.buildings[0], fp = [{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 40 }, { x: 0, y: 40 }]
  // 4 decks x 2400 m2 / 25 m2 = 384 stalls, shown to the 10
  expect(buildingTitle({ ...b, footprint: fp, parking: 'garage' }, model.blocks.find((k) => k.id === b.blockId)!, model.districts.find((d) => d.id === b.districtId)!)).toBe('Parking garage · ~380 stalls on 4 decks')
})

it('a point in a landmark ground picks the landmark', () => {
  expect(model.landmarks.some((l) => l.kind === 'park')).toBe(true)
  for (const l of model.landmarks) {
    const r = describeAt(model, l.center)!
    expect(r.landmark?.id).toBe(l.id)
    expect(r.arcology).toBeUndefined()
  }
  const l = model.landmarks.find((x) => x.kind !== 'park' && model.buildings.some((b) => b.blockId === x.blockId && /^F\d/.test(b.shape)))!
  const main = model.buildings.find((b) => b.blockId === l.blockId && /^F\d/.test(b.shape))!
  const r = describeAt(model, ringCentroid(main.footprint))!
  expect(r.landmark?.id).toBe(l.id)
  expect(r.building?.id).toBe(main.id)
  const park = model.landmarks.find((x) => x.kind === 'park')!
  expect(describeAt(model, park.center)?.landmark?.id).toBe(park.id)
})
