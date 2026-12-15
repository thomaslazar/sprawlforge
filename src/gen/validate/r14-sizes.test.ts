import { describe, expect, it } from 'vitest'
import type { SectorModel } from '../types'
import { emptyModel, withBlock, withBuilding, withLot } from './fixture'
import { validate } from '.'

const sq = (x: number, y: number, s: number) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }]
const run = (m: SectorModel) => validate(m, { rules: ['R14'] })
const errors = (m: SectorModel) => run(m).filter((x) => x.severity === 'error')

describe('R14 sizes', () => {
  it('passes an empty map', () => expect(run(emptyModel())).toEqual([]))
  it('flags a building under 60 m2, a sliver under 6 m wide, an edge under 3 m', () => {
    expect(run(withBuilding(emptyModel(), 'ok', sq(10, 10, 10)))).toEqual([])
    expect(run(withBuilding(emptyModel(), 'small', sq(10, 10, 7)))).toHaveLength(1)
    const sliver = [{ x: 10, y: 10 }, { x: 40, y: 10 }, { x: 40, y: 15 }, { x: 10, y: 15 }]
    expect(run(withBuilding(emptyModel(), 'sliver', sliver))[0]).toMatchObject({ rule: 'R14', severity: 'error', ids: ['sliver'] })
    const notch = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 11, y: 20 }, { x: 11, y: 18 }, { x: 8, y: 18 }, { x: 8, y: 20 }, { x: 0, y: 20 }]
    expect(run(withBuilding(emptyModel(), 'notch', notch)).length).toBeGreaterThan(0)
  })
  it('flags a land block over 60 000 m2 away from the edge, not a small one or a strip', () => {
    const big = (style: string) => ({ ...withBlock(emptyModel(1000), 'B1', sq(300, 300, 300)), blocks: [{ ...withBlock(emptyModel(1000), 'B1', sq(300, 300, 300)).blocks[0], style }] }) as SectorModel
    expect(run(big('rows'))).toMatchObject([{ rule: 'R14', severity: 'warn' }])
    expect(errors(big('strip'))).toEqual([])
    expect(run(withBlock(emptyModel(1000), 'B2', sq(300, 300, 200)))).toEqual([])
  })
  it('warns on an empty big strip block', () => {
    const m = withBlock(emptyModel(1000), 'B1', sq(300, 300, 100))
    const empty = { ...m, blocks: [{ ...m.blocks[0], style: 'sheds' as const }] }
    expect(run(empty)).toMatchObject([{ rule: 'R14', severity: 'warn' }])
    const built = { ...empty, buildings: [{ ...withBuilding(emptyModel(1000), 'b', sq(310, 310, 10)).buildings[0], blockId: 'B1' }] }
    expect(run(built)).toEqual([])
  })
  it('does not warn on a block holding only remainder lots', () => {
    const m = withBlock(emptyModel(1000), 'B1', sq(300, 300, 100))
    const blk = { ...m, blocks: [{ ...m.blocks[0], style: 'sheds' as const }] }
    const lot = (role: 'remainder' | 'margin') => { const w = withLot(blk, 'L', sq(300, 300, 100)); return { ...w, lots: [{ ...w.lots[0], blockId: 'B1', role }] } as SectorModel }
    expect(run(lot('remainder'))).toEqual([])
    expect(run(lot('margin'))).toMatchObject([{ rule: 'R14', severity: 'warn' }])
  })
  it('flags a water ring under 1 m2', () => {
    const m = emptyModel()
    expect(run({ ...m, terrain: { ...m.terrain, water: [[[[0, 0], [0.5, 0], [0.5, 0.5], [0, 0.5], [0, 0]]]] } })).toHaveLength(1)
  })
})
