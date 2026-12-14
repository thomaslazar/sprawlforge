import { describe, expect, it } from 'vitest'
import type { SectorModel } from '../types'
import { emptyModel, withBlock, withRoad, withWater } from './fixture'
import { validate } from '.'

const run = (m: SectorModel) => validate(m, { rules: ['R18'] })
const hw = (crossings: object[]) => withRoad(emptyModel(), 'H1-1', [{ x: 0, y: 100 }, { x: 500, y: 100 }], { class: 'highway', width: 32, name: 'H', crossings: crossings as never })
const ramp = (m: SectorModel, id: string, name: string | null) => withRoad(m, id, [{ x: 0, y: 0 }, { x: 50, y: 50 }], { class: 'ramp', name })

describe('R18 structure', () => {
  it('passes an empty map', () => expect(run(emptyModel())).toEqual([]))
  it('flags a named ramp', () => {
    expect(run(ramp(emptyModel(), 'R1', 'Ramp Road'))).toHaveLength(1)
    expect(run(ramp(emptyModel(), 'R1', null))).toEqual([])
  })
  it('flags a ramp count that does not match the interchanges', () => {
    const ic = { roadId: 'A', at: 0.5, kind: 'over', interchange: true }
    expect(run(hw([ic]))).toHaveLength(1) // 4 ramps wanted, none drawn
    const four = ['R1', 'R2', 'R3', 'R4'].reduce((m, id) => ramp(m, id, null), hw([ic]))
    expect(run(four)).toEqual([])
  })
  it('flags the pieces of one road under two names', () => {
    const m = withRoad(withRoad(emptyModel(), 'A1-1', [{ x: 0, y: 5 }, { x: 50, y: 5 }], { class: 'arterial', name: 'X' }), 'A1-b1', [{ x: 50, y: 5 }, { x: 90, y: 5 }], { class: 'arterial', name: 'Y', bridge: true })
    expect(run(m)).toHaveLength(1)
  })
  it('flags an arterial that ends near the highway but not on it', () => {
    const m = hw([])
    const near = withRoad(m, 'A1', [{ x: 250, y: 300 }, { x: 250, y: 120 }], { class: 'arterial', name: 'A' })
    expect(run(near)).toHaveLength(1)
  })
  it('a piece of a split arterial resting on the highway is a tee when its family crosses as one', () => {
    const m = hw([{ roadId: 'A1', at: 0.5, kind: 'under', interchange: false, tee: true }])
    expect(run(withRoad(m, 'A1-1', [{ x: 250, y: 100 }, { x: 250, y: 300 }], { class: 'arterial', name: 'A' }))).toEqual([])
  })
  describe('districts without streets', () => {
    const sq = (x: number, y: number, w: number, h: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]
    const district = (m: SectorModel, w = 400, h = 400): SectorModel => ({ ...m, districts: [{ id: 'D', zone: 'residential', poly: sq(0, 0, w, h), labelAt: { x: 1, y: 1 }, flags: {} } as never] })
    it('flags a land district with no street and a block big enough to be split', () => {
      expect(run(withBlock(district(emptyModel(2000)), 'B1', sq(50, 50, 300, 300)))).toHaveLength(1)
    })
    it('passes one whose blocks are all faces the generator leaves whole', () => {
      expect(run(withBlock(district(emptyModel(2000)), 'B1', sq(50, 50, 200, 200)))).toEqual([])
    })
    it('measures street km over the land of a district that is mostly sea', () => {
      let m = withBlock(district(emptyModel(2000), 2000, 2000), 'B1', sq(50, 50, 300, 300))
      m = withWater(m, sq(400, 0, 1600, 2000))
      const road = (x: number) => [{ x, y: 0 }, { x, y: 1000 }]
      expect(run(m)).toHaveLength(1) // land 80 ha, no street
      for (const x of [100, 200, 300]) m = withRoad(m, `S${x}`, road(x)) // 3 km: 3.75 per km2 of land, 0.75 per km2 of the polygon
      expect(run(m)).toEqual([])
    })
  })
})
