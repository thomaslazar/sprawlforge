import { describe, expect, it } from 'vitest'
import { emptyModel, withBlock, withBuilding, withLot } from './fixture'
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
  it('warns on buildings overlapping in two filler lots', () => {
    let m = withBuilding(withBuilding(emptyModel(), 'a', sq(0, 0, 10)), 'b', sq(5, 0, 10))
    m = { ...m, buildings: m.buildings.map((b) => ({ ...b, lotId: `L${b.id}` })), lots: ['a', 'b'].map((id) => ({ id: `L${id}`, blockId: 'B', poly: sq(0, 0, 1), kind: 'plaza' as const, buildingIds: [id] })) }
    expect(run(m)).toMatchObject([{ severity: 'warn' }])
  })
  it('flags overlapping lots, not touching ones', () => {
    const two = (dx: number) => withLot(withLot(emptyModel(), 'a', sq(0, 0, 10)), 'b', sq(dx, 0, 10))
    expect(run(two(8))).toMatchObject([{ severity: 'error' }])
    expect(run(two(9.6))).toEqual([]) // 4 m2
    expect(run(two(10))).toEqual([])
  })
  it('warns when a filler lot is one side of a lot overlap', () => {
    const m = withLot(withLot(emptyModel(), 'a', sq(0, 0, 10)), 'b', sq(8, 0, 10))
    m.lots[1].kind = 'yard'
    expect(run(m)).toMatchObject([{ severity: 'warn' }])
  })
  it('warns when two green lots overlap, errors when one is a building lot', () => {
    const m = withLot(withLot(emptyModel(), 'a', sq(0, 0, 10)), 'b', sq(8, 0, 10))
    m.lots[0].kind = 'green'; m.lots[1].kind = 'green'
    expect(run(m)).toMatchObject([{ severity: 'warn' }])
    m.lots[1].kind = 'building'
    expect(run(m)).toMatchObject([{ severity: 'error' }])
  })
  it('lets a pool lie over its host lot', () => {
    const m = withLot(withLot(emptyModel(), 'a', sq(0, 0, 20)), 'p', sq(5, 5, 8))
    m.lots[1].kind = 'pool'
    expect(run(m)).toEqual([])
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
  it('flags two lakes that overlap by more than 1 m2, not pieces of one lake', () => {
    const lake = (id: string, x: number) => ({ id, kind: 'lake' as const, name: 'n', poly: [sq(x, 0, 10).map((p) => [p.x, p.y] as [number, number])] })
    const two = (a: string, b: string, dx: number) => { const m = emptyModel(); m.terrain.bodies.push(lake(a, 0), lake(b, dx)); return m }
    const bad = run(two('L1', 'L2', 5))
    expect(bad).toHaveLength(1)
    expect(bad[0]).toMatchObject({ rule: 'R03', severity: 'error', ids: ['L1', 'L2'] })
    expect(run(two('L1', 'L2', 10))).toEqual([])
    expect(run(two('L1', 'L1', 5))).toEqual([])
  })
})
