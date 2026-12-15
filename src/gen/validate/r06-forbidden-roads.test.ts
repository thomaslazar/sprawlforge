import { describe, expect, it } from 'vitest'
import type { Arcology, Megablock, SectorModel } from '../types'
import { OVERSCAN } from '../sector/overscan'
import { emptyModel, withRoad } from './fixture'
import { validate } from '.'

const sq = (x: number, y: number, s: number) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }]
const run = (m: SectorModel) => validate(m, { rules: ['R06'] })
const line = (y: number) => [{ x: 0, y }, { x: 500, y }]
const hw = (m: SectorModel, o = {}) => withRoad(m, 'H1-1', line(250), { class: 'highway', width: 32, name: 'H', ...o })

describe('R06 forbidden roads', () => {
  it('passes an empty map', () => expect(run(emptyModel())).toEqual([]))
  it('flags a road in an arcology plaza, not one beside it', () => {
    const m = { ...emptyModel(), arcologies: [{ id: 'ARC1', ground: 'round', access: 'ring', plaza: sq(200, 200, 100), center: { x: 250, y: 250 }, ringRoadId: 'K1' } as unknown as Arcology] }
    expect(run(withRoad(m, 's', line(250)))).toHaveLength(1)
    expect(run(withRoad(m, 's', line(100)))).toEqual([])
    // grazing the plaza's top edge by 0.5 m is not an entry
    expect(run(withRoad(m, 's', line(200.5)))).toEqual([])
  })
  it('flags a street in a megablock core, not an arterial', () => {
    const m = { ...emptyModel(), megablocks: [{ id: 'MEG1', core: sq(200, 200, 100), center: { x: 250, y: 250 }, footprint: [], name: 'M' } as Megablock] }
    expect(run(withRoad(m, 's', line(250)))).toHaveLength(1)
    expect(run(withRoad(m, 'a', line(250), { class: 'arterial', name: 'A' }))).toEqual([])
  })
  it('flags a street ending at the highway unless it meets a road', () => {
    const end = [{ x: 100, y: 100 }, { x: 100, y: 240 }]
    expect(run(withRoad(hw(emptyModel()), 's', end))).toHaveLength(1)
    expect(run(withRoad(withRoad(hw(emptyModel()), 'a', [{ x: 80, y: 240 }, { x: 140, y: 240 }], { class: 'arterial', name: 'A' }), 's', end))).toEqual([])
    expect(run(withRoad(hw(emptyModel()), 's', [{ x: 100, y: 100 }, { x: 100, y: 150 }]))).toEqual([])
  })
  it('does not flag a street end cut by the frame beside the highway', () => {
    const wide = withRoad(emptyModel(), 'H1-1', [{ x: -OVERSCAN, y: 250 }, { x: 500, y: 250 }], { class: 'highway', width: 32, name: 'H' })
    expect(run(withRoad(wide, 's', [{ x: 100, y: 100 }, { x: -OVERSCAN, y: 250 }]))).toEqual([])
    expect(run(withRoad(wide, 's', [{ x: 100, y: 100 }, { x: -OVERSCAN + 20, y: 250 }]))).toHaveLength(1)
  })
  it('flags frontage along a sunken stretch, not along a ground one', () => {
    const seg = (level: 'sunken' | 'ground') => [{ from: 0, to: 1, level, districtId: 'D', transition: false }]
    const fr = [{ x: 100, y: 200 }, { x: 200, y: 200 }]
    expect(run(withRoad(hw(emptyModel(), { segments: seg('sunken') }), 'F1-1', fr))).toHaveLength(1)
    expect(run(withRoad(hw(emptyModel(), { segments: seg('ground') }), 'F1-1', fr))).toEqual([])
  })
  it('flags an arterial deck crossing a highway bridge', () => {
    const m = hw(emptyModel(), { bridge: true })
    expect(run(withRoad(m, 'A1-b1', [{ x: 250, y: 100 }, { x: 250, y: 400 }], { class: 'arterial', bridge: true, name: 'A' }))).toHaveLength(1)
    expect(run(withRoad(m, 'A1-b1', [{ x: 250, y: 100 }, { x: 250, y: 200 }], { class: 'arterial', bridge: true, name: 'A' }))).toEqual([])
  })
  describe('arterial flank on a shore symbol', () => {
    const shore = (y: number) => ({ id: 'SH', bodyId: 'W', line: [{ x: -100, y }, { x: 1100, y }], type: 'beach' as const })
    const on = (y: number, ry: number) => {
      const m = emptyModel(1000)
      return run(withRoad({ ...m, terrain: { ...m.terrain, shores: [shore(y)] } }, 'A1', [{ x: 0, y: ry }, { x: 1000, y: ry }], { class: 'arterial', name: 'A' }))
    }
    it('warns on a long arterial along a beach symbol', () => {
      const bad = on(500, 502)
      expect(bad).toHaveLength(1)
      expect(bad[0].severity).toBe('warn')
    })
    it('passes an arterial well clear of the shore', () => expect(on(500, 600)).toEqual([]))
    it('skips a hit outside the window', () => expect(on(-50, -48)).toEqual([]))
  })
})
