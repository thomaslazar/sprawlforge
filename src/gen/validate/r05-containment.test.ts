import { describe, expect, it } from 'vitest'
import { emptyModel, withBlock, withBuilding, withLot } from './fixture'
import { validate } from '.'

const sq = (x: number, y: number, s: number) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }]
const run = (m: ReturnType<typeof emptyModel>) => validate(m, { rules: ['R05'] })
const blk = () => withBlock(emptyModel(), 'B', sq(0, 0, 100))

describe('R05 containment', () => {
  it('passes an empty map', () => expect(validate(emptyModel())).toEqual([]))
  it('flags a lot that leaves its block, not one inside', () => {
    expect(run(withLot(blk(), 'l1', sq(10, 10, 20)))).toEqual([])
    const bad = run(withLot(blk(), 'l2', sq(90, 10, 20)))
    expect(bad).toHaveLength(1)
    expect(bad[0]).toMatchObject({ rule: 'R05', severity: 'error', ids: ['l2', 'B'] })
  })
  it('flags a lot whose corners are inside but whose edge cuts outside', () => {
    // an L-shaped block; the lot's last edge cuts across the notch
    const m = withBlock(emptyModel(), 'B', [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 30, y: 100 }, { x: 30, y: 30 }, { x: 0, y: 30 }, { x: 0, y: 0 }])
    expect(run(withLot(m, 'l', [{ x: 5, y: 5 }, { x: 95, y: 5 }, { x: 95, y: 95 }, { x: 5, y: 40 }]))).toHaveLength(1)
  })
  it('flags a building out of its block', () => {
    const inb = (m: ReturnType<typeof emptyModel>) => ({ ...m, buildings: m.buildings.map((b) => ({ ...b, blockId: 'B' })) })
    expect(run(inb(withBuilding(blk(), 'b1', sq(10, 10, 20))))).toEqual([])
    expect(run(inb(withBuilding(blk(), 'b2', sq(95, 10, 20))))).toHaveLength(1)
  })
  it('flags a block whose centroid and edge points lie outside its district', () => {
    const m = withBlock(emptyModel(), 'B', sq(0, 0, 100))
    m.districts.push({ id: 'D', zone: 'mixed', name: 'n', bounds: { x: 0, y: 0, w: 1, h: 1 }, poly: sq(500, 500, 50), shore: false, irregularity: 0.5, labelAt: { x: 0, y: 0 }, flags: {} } as never)
    expect(run(m)).toHaveLength(1)
    m.districts[0].poly = sq(-10, -10, 200)
    expect(run(m)).toEqual([])
  })
})
