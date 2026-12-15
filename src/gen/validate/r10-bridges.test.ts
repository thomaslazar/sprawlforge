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
    const bad = run(build(art('A1-b1', [[190, 250], [310, 250]], { bridge: true }), bank(190)))
    expect(bad).toHaveLength(1)
    expect(bad[0].severity).toBe('warn')
  })
  it('warns when the deck\'s dry stub dead-ends in nothing', () => {
    const bad = run(build(art('A1-b1', [[190, 250], [310, 250]], { bridge: true }), art('A1-1', [[190, 250], [150, 250]]), bank(310)))
    expect(bad).toMatchObject([{ severity: 'warn', ids: ['A1-b1'] }])
  })
  it('passes a deck whose dry stub reaches a street', () => {
    const st = withRoad(build(art('A1-b1', [[190, 250], [310, 250]], { bridge: true }), art('A1-1', [[190, 250], [150, 250]]), bank(310)), 's', [{ x: 150, y: 200 }, { x: 150, y: 300 }])
    expect(run(st)).toEqual([])
  })
  it('flags a deck with a long dry landing', () => {
    expect(run(build(art('A1-b1', [[100, 250], [310, 250]], { bridge: true }), bank(100), bank(310)))).toMatchObject([{ severity: 'error', msg: expect.stringContaining('dry road') }])
  })
  it('flags a deck of 600 m or more', () => {
    const m = withWater(emptyModel(1000), sq(200, 0, 600, 500))
    expect(run(withRoad(m, 'A1-b1', [{ x: 190, y: 250 }, { x: 810, y: 250 }], { class: 'arterial', bridge: true, name: 'A' })).filter((x) => x.severity === 'warn' && x.msg.includes('m long'))).toMatchObject([{ msg: expect.stringContaining('m long') }])
  })
  it('judges a highway crossing on the road points near it', () => {
    const hw = withRoad(emptyModel(), 'H1-1', [{ x: 0, y: 250 }, { x: 500, y: 250 }], { class: 'highway', width: 32, name: 'H', crossings: [{ roadId: 'A1', at: 0.5, tee: true }, { roadId: 'A1', at: 0.9 }] as never })
    const a = (pts: [number, number][]) => withRoad(hw, 'A1', pts.map(([x, y]) => ({ x, y })), { class: 'arterial', name: 'A' })
    // tees at x 250 from above, later crosses at x 450: the far crossing must not make the tee see both sides
    expect(run(a([[250, 250], [250, 100], [450, 100], [450, 400]]))).toEqual([])
    expect(run(a([[250, 250], [250, 100], [450, 100], [450, 200]]))).toHaveLength(1)
  })
})
