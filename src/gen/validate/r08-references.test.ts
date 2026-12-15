import { describe, expect, it } from 'vitest'
import { emptyModel, withBlock, withBuilding, withRoad } from './fixture'
import { validate } from '.'

const sq = (x: number, y: number, s: number) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }]
const run = (m: ReturnType<typeof emptyModel>) => validate(m, { rules: ['R08'] })
const district = (m: ReturnType<typeof emptyModel>, id: string, name = 'Old Town') =>
  ({ ...m, districts: [...m.districts, { id, zone: 'mixed', name, bounds: { x: 0, y: 0, w: 1, h: 1 }, poly: [], shore: false, irregularity: 0.5, labelAt: { x: 0, y: 0 }, flags: {} } as never] })

describe('R08 references', () => {
  it('passes an empty map', () => expect(validate(emptyModel())).toEqual([]))
  it('flags a district without a name', () => {
    expect(run(district(emptyModel(), 'D04', ''))).toHaveLength(1)
    expect(run(district(emptyModel(), 'D04'))).toEqual([])
  })
  it('flags an unnamed arterial, not an unnamed street', () => {
    expect(run(withRoad(emptyModel(), 'a', [{ x: 0, y: 0 }, { x: 9, y: 0 }], { class: 'arterial' }))).toHaveLength(1)
    expect(run(withRoad(emptyModel(), 's', [{ x: 0, y: 0 }, { x: 9, y: 0 }]))).toEqual([])
  })
  it('flags a block with a missing district or a district ordinal that does not match', () => {
    const ok = withBlock(district(emptyModel(), 'D04'), 'B0401', sq(0, 0, 10))
    ok.blocks[0].districtId = 'D04'
    expect(run(ok)).toEqual([])
    expect(run(withBlock(emptyModel(), 'B0401', sq(0, 0, 10)))).toHaveLength(1) // districtId D missing
    ok.blocks[0].id = 'B0501'
    expect(run(ok)).toHaveLength(1)
  })
  it('flags a building in a missing block', () => {
    expect(run(withBuilding(emptyModel(), 'b', sq(0, 0, 10)))).toHaveLength(1)
  })
  it('wants exactly one named poi at an arcology centre', () => {
    const m = emptyModel()
    m.arcologies.push({ id: 'AR1', name: 'Tower', center: { x: 5, y: 5 } } as never)
    expect(run(m)).toHaveLength(1)
    m.pois.push({ id: 'p', buildingId: '', districtId: 'D', type: 'arcology', name: 'Tower', at: { x: 5, y: 5 } })
    expect(run(m)).toEqual([])
    m.pois.push({ ...m.pois[0], id: 'p2' })
    expect(run(m)).toHaveLength(1)
  })
})
