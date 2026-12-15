import { describe, expect, it } from 'vitest'
import type { Furniture } from '../types'
import { emptyModel, withLot, withRoad, withWater } from './fixture'
import { validate } from '.'

const sq = (x: number, y: number, s: number) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }]
const lotWith = (f: Furniture, base = emptyModel(500)) => {
  const m = withLot(base, 'l1', sq(100, 100, 100))
  m.lots[0].furniture = [f]
  return m
}
const r20 = (m: ReturnType<typeof emptyModel>) => validate(m, { rules: ['R20'] })

describe('R20 furniture', () => {
  it('passes an empty map', () => expect(validate(emptyModel())).toEqual([]))
  it('flags a pond sticking out of its lot, not one a hair outside', () => {
    expect(r20(lotWith({ kind: 'pond', ring: sq(150, 150, 80) }))).toHaveLength(1)
    expect(r20(lotWith({ kind: 'pond', ring: sq(100, 100, 100.002) }))).toEqual([])
  })
  it('flags trees over water', () => {
    const wet = withWater(emptyModel(500), sq(120, 120, 30))
    expect(r20(lotWith({ kind: 'trees', ring: sq(110, 110, 50) }, wet))).toHaveLength(1)
    expect(r20(lotWith({ kind: 'pond', ring: sq(110, 110, 50) }, wet))).toEqual([])
  })
  it('flags a thin channel crossing a piece with no corner or water vertex inside the other', () => {
    const channel = withWater(emptyModel(500), [{ x: 125, y: 90 }, { x: 131, y: 90 }, { x: 131, y: 180 }, { x: 125, y: 180 }])
    expect(r20(lotWith({ kind: 'trees', ring: sq(110, 110, 50) }, channel))).toHaveLength(1)
    expect(r20(lotWith({ kind: 'trees', ring: sq(140, 110, 40) }, channel))).toEqual([])
  })
  it('lets trees stand on an island in the water', () => {
    const wet = withWater(emptyModel(500), sq(100, 100, 100))
    wet.terrain.water[0].push(sq(120, 120, 30).map((p) => [p.x, p.y] as [number, number]))
    expect(r20(lotWith({ kind: 'trees', ring: sq(125, 125, 20) }, wet))).toEqual([])
  })
  it('flags a pavilion or kiosk on a road, not one clear of it', () => {
    const road = withRoad(emptyModel(500), 'r1', [{ x: 0, y: 150 }, { x: 500, y: 150 }], { width: 10 })
    for (const kind of ['pavilion', 'kiosk'] as const) {
      expect(r20(lotWith({ kind, ring: sq(140, 148, 10) }, road))).toHaveLength(1)
      expect(r20(lotWith({ kind, ring: sq(140, 160, 10) }, road))).toEqual([])
    }
  })
  it('does not flag a footbridge across a road or a path inside its lot', () => {
    const road = withRoad(emptyModel(500), 'r1', [{ x: 0, y: 150 }, { x: 500, y: 150 }], { width: 10 })
    expect(r20(lotWith({ kind: 'footbridge', ring: [{ x: 150, y: 140 }, { x: 150, y: 160 }], open: true, width: 3 }, road))).toEqual([])
    expect(r20(lotWith({ kind: 'path', ring: [{ x: 110, y: 110 }, { x: 190, y: 190 }], open: true, width: 2 }))).toEqual([])
  })
})
