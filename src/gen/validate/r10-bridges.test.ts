import { describe, expect, it } from 'vitest'
import type { SectorModel } from '../types'
import { emptyModel, withRoad, withWater } from './fixture'
import { validate } from '.'

const sq = (x: number, y: number, w: number, h: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]
const run = (m: SectorModel) => validate(m, { rules: ['R10'] })
const art = (id: string, pts: [number, number][], o = {}) => ({ id, pts: pts.map(([x, y]) => ({ x, y })), o: { class: 'arterial' as const, name: 'A', ...o } })
const build = (...rs: ReturnType<typeof art>[]) => rs.reduce((m, r) => withRoad(m, r.id, r.pts, r.o), withWater(emptyModel(), sq(200, 0, 100, 500)))
const bank = (x: number) => art(`B${x}`, [[x, 0], [x, 500]])

describe('R10 bridges', () => {
  it('passes an empty map', () => expect(run(emptyModel())).toEqual([]))
  it('passes a deck over the water that lands on a road at both ends', () => {
    expect(run(build(art('A1-b1', [[190, 250], [310, 250]], { bridge: true }), bank(190), bank(310)))).toEqual([])
  })
  it('flags a deck that ends in nothing', () => {
    expect(run(build(art('A1-b1', [[190, 250], [310, 250]], { bridge: true }), bank(190)))).toHaveLength(1)
  })
  it('flags a deck with a long dry landing', () => {
    expect(run(build(art('A1-b1', [[100, 250], [310, 250]], { bridge: true }), bank(100), bank(310)))).toHaveLength(1)
  })
  it('flags a deck of 600 m or more', () => {
    const m = withWater(emptyModel(1000), sq(200, 0, 600, 500))
    expect(run(withRoad(m, 'A1-b1', [{ x: 190, y: 250 }, { x: 810, y: 250 }], { class: 'arterial', bridge: true, name: 'A' }))).not.toHaveLength(0)
  })
})
