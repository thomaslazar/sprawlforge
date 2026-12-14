import { describe, expect, it } from 'vitest'
import { OVERSCAN } from '../sector/overscan'
import { emptyModel, withBlock, withRoad } from './fixture'
import { validate } from '.'

const sq = (x: number, y: number, s: number) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }]
const run = (m: ReturnType<typeof emptyModel>) => validate(m, { rules: ['R04'] })

describe('R04 frame', () => {
  it('passes an empty map', () => expect(validate(emptyModel())).toEqual([]))
  it('flags a road past the overscan, not one at its limit', () => {
    const road = (x: number) => withRoad(emptyModel(500), 'r', [{ x: 0, y: 0 }, { x, y: 0 }])
    expect(run(road(500 + OVERSCAN))).toEqual([])
    const bad = run(road(500 + OVERSCAN + 1))
    expect(bad).toHaveLength(1)
    expect(bad[0]).toMatchObject({ rule: 'R04', severity: 'error', ids: ['r'] })
  })
  it('flags a block that does not reach into the window', () => {
    expect(run(withBlock(emptyModel(500), 'B1', sq(-150, 100, 100)))).toHaveLength(1)
    expect(run(withBlock(emptyModel(500), 'B2', sq(-50, 100, 100)))).toEqual([])
  })
})
