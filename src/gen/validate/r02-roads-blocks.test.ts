import { describe, expect, it } from 'vitest'
import { emptyModel, withBlock, withBuilding, withRoad } from './fixture'
import { validate } from '.'

const sq = (x: number, y: number, s: number) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }]
const street = [{ x: 0, y: 100 }, { x: 500, y: 100 }] // width 9
const run = (m: ReturnType<typeof emptyModel>) => validate(m, { rules: ['R02'] })

describe('R02 roads vs blocks', () => {
  it('passes an empty map', () => expect(validate(emptyModel())).toEqual([]))
  it('flags a building on the paving, not one beside it', () => {
    const bad = run(withBuilding(withRoad(emptyModel(), 's', street), 'b1', sq(100, 98, 20)))
    expect(bad).toHaveLength(1)
    expect(bad[0]).toMatchObject({ rule: 'R02', severity: 'error', ids: ['b1'] })
    expect(run(withBuilding(withRoad(emptyModel(), 's', street), 'b2', sq(100, 110, 20)))).toEqual([])
  })
  it('warns on a road through a block interior, not one along its edge', () => {
    const blk = (m: ReturnType<typeof emptyModel>) => withBlock(m, 'B1', sq(100, 20, 200))
    const bad = run(blk(withRoad(emptyModel(), 's', street)))
    expect(bad).toHaveLength(1)
    expect(bad[0]).toMatchObject({ rule: 'R02', severity: 'warn', ids: ['B1', 's'] })
    expect(run(blk(withRoad(emptyModel(), 's', [{ x: 0, y: 20 }, { x: 500, y: 20 }])))).toEqual([])
  })
})
