import { describe, expect, it } from 'vitest'
import { emptyModel, withRoad } from './fixture'
import { validate } from '.'

const run = (m: ReturnType<typeof emptyModel>) => validate(m, { rules: ['R07'] })
const P = (x: number, y: number) => ({ x, y })

describe('R07 road geometry', () => {
  it('passes an empty map', () => expect(validate(emptyModel())).toEqual([]))
  it('flags a one-point and a zero-length road', () => {
    expect(run(withRoad(emptyModel(), 'a', [P(10, 10)]))).toHaveLength(1)
    expect(run(withRoad(emptyModel(), 'b', [P(10, 10), P(10, 10)]))).toHaveLength(1)
    expect(run(withRoad(emptyModel(), 'c', [P(10, 10), P(50, 10)]))).toEqual([])
  })
  it('flags a hairpin, not a right angle', () => {
    const bad = run(withRoad(emptyModel(), 'h', [P(10, 10), P(110, 10), P(10, 40)], { class: 'arterial' }))
    expect(bad).toHaveLength(1)
    expect(bad[0]).toMatchObject({ rule: 'R07', severity: 'error', ids: ['h'] })
    expect(run(withRoad(emptyModel(), 'r', [P(10, 10), P(110, 10), P(110, 110)]))).toEqual([])
  })
  it('warns on a street hairpin, errors on an arterial one', () => {
    const pts = [P(10, 10), P(110, 10), P(10, 40)]
    expect(run(withRoad(emptyModel(), 's', pts)).map((x) => x.severity)).toEqual(['warn'])
    expect(run(withRoad(emptyModel(), 'a', pts, { class: 'arterial' })).map((x) => x.severity)).toEqual(['error'])
  })
  it('flags a short street with both ends on one ring', () => {
    const ring = [P(100, 100), P(200, 100), P(200, 200), P(100, 200), P(100, 100)]
    const m = withRoad(emptyModel(), 'K1', ring, { class: 'arterial' })
    expect(run(withRoad(m, 's', [P(120, 100), P(130, 60), P(140, 100)]))).toHaveLength(1)
    expect(run(withRoad(m, 's2', [P(120, 100), P(130, 60), P(300, 60)]))).toEqual([])
  })
})
