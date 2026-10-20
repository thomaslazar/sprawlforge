import { describe, expect, it } from 'vitest'
import { boxOf, type Pt } from '../geometry'
import { mulberry32 } from '../rng'
import { ringRoad } from '../landmarks/place'
import type { Arcology } from '../types'
import { circleRing, distToRing, insideOrOn, pairOverlapMax, rectPoly } from './fixtures'
import { sidesOf } from './setback'
import { placeBoxes } from './shapes'
import { squareGroundLots, towerCircle, visitorLot } from './arcology'

const dist = (a: Pt, b: Pt) => Math.hypot(b.x - a.x, b.y - a.y)
// synthetic square arcology: radius 120, angle 0.3, centre (500, 500), tower shifted +30 along the angle
const centre = { x: 500, y: 500 }, angle = 0.3, h = 160
const turn = (x: number, y: number): Pt => ({ x: centre.x + x * Math.cos(angle) - y * Math.sin(angle), y: centre.y + x * Math.sin(angle) + y * Math.cos(angle) })
const towerAt = turn(30, 0)
const arc = {
  id: 'ARC1', name: '', design: 'rings', angle, center: centre, radius: 120, ground: 'square', access: 'ring', ringShape: 'square', towerAt,
  footprint: circleRing(towerAt, 50, 16), plaza: [turn(-h, -h), turn(h, -h), turn(h, h), turn(-h, h)], ringRoadId: 'K1', detail: { count: 0, twist: 0 },
} as unknown as Arcology
const ringBlock = ringRoad(arc)!.points

describe('arcology ground contents', () => {
  it('square annexes sit in the far band', () => {
    for (let s = 0; s < 50; s++) {
      const out = squareGroundLots(arc, ringBlock, mulberry32(s)), annex = out.flatMap((l) => l.buildings), t = towerCircle(arc)
      expect(annex.length).toBeGreaterThanOrEqual(1); expect(annex.length).toBeLessThanOrEqual(2)
      for (const b of annex) {
        expect(['A3', 'A11']).toContain(b.shape)
        for (const p of b.footprint) {
          expect(insideOrOn(p, arc.plaza, 0.05)).toBe(true); expect(insideOrOn(p, ringBlock, 0.05)).toBe(true)
          expect(distToRing(p, arc.plaza)).toBeGreaterThanOrEqual(6 - 0.05); expect(dist(p, t.c)).toBeGreaterThanOrEqual(t.r + 10 - 0.05)
          expect((p.x - arc.center.x) * Math.cos(arc.angle) + (p.y - arc.center.y) * Math.sin(arc.angle)).toBeLessThanOrEqual(0.05)
        }
      }
      expect(pairOverlapMax(out.map((l) => l.poly))).toBeLessThanOrEqual(0.5)
      for (const l of out.filter((x) => x.buildings.length)) expect(l.kind).toBe('building')
    }
  })
  it('placeBoxes honours ok', () => { expect(placeBoxes(rectPoly(0, 0, 100, 100), 3, () => [10, 10], 0, 2, mulberry32(1), (x) => x >= 50).every(([x]) => x >= 50)).toBe(true) })
  it('the visitor lot sits on the side toward the road', () => { // R48 C1/C2, T33 unit
    const pc = rectPoly(0, 0, 300, 300), sd = sidesOf(pc, pc.map(() => 7.5))
    const l = visitorLot(pc, sd, { x: 150, y: -40 }, { x: 150, y: 150 }, mulberry32(1))!
    expect(l.parking!.layout.stalls).toBeGreaterThan(0)
    expect(boxOf(l.poly)).toMatchObject({ x0: expect.closeTo(120, 3), x1: expect.closeTo(180, 3), y0: expect.closeTo(0, 3), y1: expect.closeTo(27, 3) })
    expect(visitorLot(rectPoly(0, 0, 50, 20), sidesOf(rectPoly(0, 0, 50, 20), [7.5, 7.5, 7.5, 7.5]), null, { x: 25, y: 10 }, mulberry32(1))).toBeNull()
  })
})
