import { describe, expect, it } from 'vitest'
import { emptyModel, withBlock, withBuilding } from './fixture'
import { validate } from '.'

const sq = (x: number, y: number, s: number) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }]
const run = (m: ReturnType<typeof emptyModel>) => validate(m, { rules: ['R03'] })

describe('R03 overlap', () => {
  it('passes an empty map', () => expect(validate(emptyModel())).toEqual([]))
  it('flags overlapping buildings, not touching ones', () => {
    const two = (dx: number) => withBuilding(withBuilding(emptyModel(), 'a', sq(0, 0, 10)), 'b', sq(dx, 0, 10))
    const bad = run(two(9))
    expect(bad).toHaveLength(1)
    expect(bad[0]).toMatchObject({ rule: 'R03', severity: 'error', ids: ['a', 'b'] })
    expect(run(two(10))).toEqual([])
  })
  it('lets blocks share up to 50 m2', () => {
    const two = (dx: number) => withBlock(withBlock(emptyModel(), 'A', sq(0, 0, 100)), 'B', sq(dx, 0, 100))
    expect(run(two(99.6))).toEqual([]) // 40 m2
    expect(run(two(99))).toHaveLength(1) // 100 m2
  })
  it('flags landmark grounds that overlap', () => {
    const m = emptyModel()
    const lm = (id: string, x: number) => ({ id, kind: 'church' as const, name: 'n', blockId: 'B', districtId: 'D', center: { x, y: 5 }, angle: 0, ground: sq(x, 0, 10), details: [] })
    m.landmarks.push(lm('k1', 0), lm('k2', 5))
    expect(run(m)).toHaveLength(1)
  })
})
