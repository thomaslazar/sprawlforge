import { describe, expect, it } from 'vitest'
import { SHORE_GAP_M } from '../sector/shoreclear'
import { SYMBOL_LAND_M } from '../hydro/symbols'
import { emptyModel, withBlock, withBuilding, withLot, withRoad, withWater } from './fixture'
import { validate } from '.'

const sq = (x: number, y: number, s: number) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }]
// water band x in [200,300]
const wet = () => withWater(emptyModel(500), [{ x: 200, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 500 }, { x: 200, y: 500 }])
const r01 = (m: ReturnType<typeof wet>) => validate(m, { rules: ['R01'] })

describe('R01 water', () => {
  it('passes an empty map', () => expect(validate(emptyModel())).toEqual([]))
  it('flags a building on water, not one on land', () => {
    const bad = r01(withBuilding(wet(), 'b1', sq(220, 100, 20)))
    expect(bad).toHaveLength(1)
    expect(bad[0]).toMatchObject({ rule: 'R01', severity: 'error', ids: ['b1'] })
    expect(r01(withBuilding(wet(), 'b2', sq(50, 100, 20)))).toEqual([])
  })
  it('flags a lot, a poi and a landmark centre on water', () => {
    const m = withLot(wet(), 'l1', sq(220, 100, 20))
    m.pois.push({ id: 'p1', buildingId: 'b', districtId: 'D', type: 't', name: 'n', at: { x: 250, y: 50 } })
    m.landmarks.push({ id: 'k1', kind: 'church', name: 'n', blockId: 'B', districtId: 'D', center: { x: 250, y: 300 }, angle: 0, ground: [], details: [] })
    expect(r01(m).map((x) => x.ids[0]).sort()).toEqual(['k1', 'l1', 'p1'])
  })
  it('flags a block mostly on water, not one beside it or a crescent around it', () => {
    expect(r01(withBlock(wet(), 'B1', sq(220, 100, 40)))).toHaveLength(1)
    expect(r01(withBlock(wet(), 'B2', sq(50, 100, 40)))).toEqual([])
    // touches the shore: 5 % wet
    expect(r01(withBlock(wet(), 'B3', sq(160, 100, 42)))).toEqual([])
    // a C-shaped block whose arms reach 10 m into the water (7 % wet)
    const c = [{ x: 100, y: 100 }, { x: 210, y: 100 }, { x: 210, y: 120 }, { x: 120, y: 120 }, { x: 120, y: 180 }, { x: 210, y: 180 }, { x: 210, y: 200 }, { x: 100, y: 200 }]
    expect(r01(withBlock(wet(), 'B4', c))).toEqual([])
  })
  it('ignores a sliver block on the shore', () => {
    expect(r01(withBlock(wet(), 'B1', [{ x: 199, y: 100 }, { x: 201, y: 100 }, { x: 200, y: 101 }]))).toEqual([])
  })
  it('flags a block alley running in water', () => {
    const m = withBlock(wet(), 'B5', sq(50, 100, 40))
    m.blocks[0].alleys.push([{ x: 220, y: 50 }, { x: 280, y: 50 }])
    expect(r01(m)).toHaveLength(1)
  })
  it('lets a bridge cross water, flags a street through it', () => {
    const line = [{ x: 100, y: 250 }, { x: 400, y: 250 }]
    expect(r01(withRoad(wet(), 'br', line, { bridge: true }))).toEqual([])
    const bad = r01(withRoad(wet(), 's1', line))
    expect(bad).toHaveLength(1)
    expect(bad[0].ids).toEqual(['s1'])
  })
  it('flags a road end inside the shore symbol gap', () => {
    const shore = { id: 'S1', bodyId: 'W', type: 'quay' as const, line: [{ x: 200, y: 0 }, { x: 200, y: 500 }] }
    const clear = SYMBOL_LAND_M.quay + SHORE_GAP_M
    const m = (gap: number) => { const w = withRoad(wet(), 's1', [{ x: 50, y: 250 }, { x: 200 - gap, y: 250 }]); w.terrain.shores.push(shore); return w }
    expect(r01(m(clear - 1))).toHaveLength(1)
    expect(r01(m(clear + 1))).toEqual([])
  })
})
