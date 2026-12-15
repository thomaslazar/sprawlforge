import { sector } from '../test/sector.mjs'
import { beforeAll, describe, expect, it } from 'vitest'
import { ringCentroid } from '../gen/geometry'
import type { Landmark, Lot, SectorModel } from '../gen/types'
import { describeAt, idLine, buildingTitle, landValueLine, parkingLine, buildingParkingLine, ownLotLine } from './inspect'
import { stateFromSearch } from './params'
import { materializeTags, resolveTags } from './tags'

let model: SectorModel
beforeAll(() => {
  const s = stateFromSearch('?seed=42&tags=coastal,medium,dense,fringe,lively,mixed,river,arcology&pack=generic&theme=print', 42)
  model = sector({ seed: s.seed, pack: s.pack, theme: s.theme, ...resolveTags(materializeTags(s.seed, s.tags)) })
}, 120_000)

// hand-built lots and arcology: no test depends on what a generated map happens to hold
const lotOf = (over: Record<string, unknown>) => ({ ...model.lots[0], id: 'LOTX', layout: undefined, apron: undefined, ...over }) as unknown as Lot
const sq = (x: number, y: number, w: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + w }, { x, y: y + w }]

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
    const lot = lotOf({ kind: 'parking', buildingIds: [], poly: sq(-900, -900, 40) })
    const r = describeAt({ ...model, blocks: [], lots: [lot] }, ringCentroid(lot.poly))!
    expect(r.building).toBeUndefined()
    expect(r.lot?.kind).toBe('parking')
  })
  const arc = { id: 'A1', footprint: sq(-1200, -1200, 100), plaza: sq(-1100, -1200, 60) }
  it('returns an arcology for a point inside its footprint, outside every block', () => {
    const m2 = { ...model, arcologies: [arc] } as unknown as SectorModel
    expect(describeAt(m2, ringCentroid(arc.footprint))?.arcology?.id).toBe('A1')
  })
  // no megablock case: seed 42 app params generate none
})

describe('parking line', () => {
  it('parking line names stalls and the served use', () => { const lot = lotOf({ layout: { kind: 'lot', stalls: 12, servesIds: [model.buildings[0].id] } }); expect(parkingLine(lot, model)).toMatch(/^Parking lot · \d+ stalls · serves [A-Z]/) })
  it('parking line without a served building', () => { const lot = lotOf({ layout: { kind: 'lot', stalls: 12, servesIds: [] } }); expect(parkingLine(lot, model)).toMatch(/^Parking lot · \d+ stalls$/) })
  it('driveway line', () => { const lot = lotOf({ layout: { kind: 'driveway' } }); expect(parkingLine(lot, model)).toBe('Driveway') })
})

describe('truck yard and garage lines', () => {
  it('truck yard', () => { const l = lotOf({ apron: true }); expect(parkingLine(l, model)).toBe('Truck yard') })
  it('garage row', () => { const l = lotOf({ layout: { kind: 'garages', stalls: 8 } }); expect(parkingLine(l, model)).toMatch(/^Garage row · \d+ garages$/) })
  it('deck', () => { const l = lotOf({ layout: { kind: 'deck', stalls: 120 } }); expect(parkingLine(l, model)).toMatch(/^Parking deck · \d+ stalls$/) })
  it('a building on a deck or garage-row lot shows the lot line, not "on street"', () => {
    for (const [kind, re] of [['garages', /^Garage row · \d+ garages$/], ['deck', /^Parking deck · \d+ stalls$/]] as const) {
      const l = lotOf({ layout: { kind, stalls: 8 } }), b = { ...model.buildings[0], lotId: l.id, parking: undefined }
      expect(b.parking).toBeUndefined()
      expect(ownLotLine(b, l, model)).toMatch(re)
    }
    const plain = lotOf({ layout: { kind: 'lot', stalls: 12, servesIds: [] } })
    expect(ownLotLine({ ...model.buildings[0], lotId: plain.id }, plain, model)).toBeNull()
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
  for (const l of model.landmarks) {
    const r = describeAt(model, l.center)!
    expect(r.landmark?.id).toBe(l.id)
    expect(r.arcology).toBeUndefined()
  }
  // hand-built: a discounter ground with its main building, and a park ground beside it
  const lm = (id: string, kind: string, x: number) => ({ id, kind, name: id, blockId: 'BX', districtId: 'DX', center: { x: x + 25, y: -895 }, angle: 0, ground: sq(x, -920, 50), details: [] }) as unknown as Landmark
  const main = { ...model.buildings[0], id: 'BLDX', blockId: 'BX', footprint: sq(-910, -910, 20) }
  const m3 = { ...model, blocks: [], lots: [], landmarks: [lm('L1', 'discounter', -920), lm('L2', 'park', -800)], buildings: [main] } as unknown as SectorModel
  const r = describeAt(m3, ringCentroid(main.footprint))!
  expect(r.landmark?.id).toBe('L1')
  expect(r.building?.id).toBe('BLDX')
  expect(describeAt(m3, { x: -775, y: -895 })?.landmark?.id).toBe('L2')
})
