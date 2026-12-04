import { FULL } from '../../test/sector.mjs'
import { describe, expect, it } from 'vitest'
import { boxOf, ringCentroid, type Pt } from '../geometry'
import { distToPolyline } from '../terrain/rivers'
import { mulberry32 } from '../rng'
import { ringRoad } from '../landmarks/place'
import type { Arcology, Road } from '../types'
import { circleRing, distToRing, insideOrOn, pairOverlapMax, rectPoly } from './fixtures'
import { sidesOf } from './setback'
import { placeBoxes } from './shapes'
import { insetRing } from '../streets/lots'
import { ringArea } from '../geometry'
import { districtGroundLots, nearestRoadPt, parkGroundLots, squareGroundLots, towerCircle, visitorLot } from './arcology'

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
  it.skipIf(!FULL)('district ground holds 3-6 annexes, plaza within r + 60, green beyond, one visitor lot', () => {
    const c = { x: 400, y: 350 }, dArc = { ...arc, ground: 'district', center: c, towerAt: c, radius: 120, angle: 0, footprint: circleRing(c, 60, 16) } as unknown as Arcology
    const ground = rectPoly(0, 0, 800, 700), pieces = [insetRing(ground, 7.5)!], sd = sidesOf(pieces[0], pieces[0].map(() => 7.5))
    const polyDist = (a: Pt[], b: Pt[]) => Math.min(...a.map((p) => distToRing(p, b)), ...b.map((p) => distToRing(p, a)))
    for (let s = 0; s < 30; s++) {
      const out = districtGroundLots(dArc, ground, pieces, sd, mulberry32(s), mulberry32(s + 99)), annex = out.flatMap((l) => l.buildings), t = towerCircle(dArc)
      expect(annex.length).toBeGreaterThanOrEqual(3); expect(annex.length).toBeLessThanOrEqual(6)
      for (const b of annex) {
        expect(['A3', 'A11', 'A21', 'A22']).toContain(b.shape)
        for (const p of b.footprint) { expect(distToRing(p, pieces[0])).toBeGreaterThanOrEqual(6 - 0.05); expect(insideOrOn(p, pieces[0], 0)).toBe(true); expect(dist(p, t.c)).toBeGreaterThanOrEqual(t.r + 20 - 0.05) }
      }
      for (let i = 0; i < annex.length; i++) for (let j = i + 1; j < annex.length; j++) expect(polyDist(annex[i].footprint, annex[j].footprint)).toBeGreaterThanOrEqual(20 - 0.05)
      expect(pairOverlapMax(out.map((l) => l.poly))).toBeLessThanOrEqual(0.5)
      expect(Math.abs(out.reduce((a, l) => a + Math.abs(ringArea(l.poly)), 0) - Math.abs(ringArea(pieces[0])))).toBeLessThan(1)
      expect(out.some((l) => l.kind === 'green')).toBe(true)
      expect(out.filter((l) => l.parking && l.parking.layout.stalls > 0)).toHaveLength(1)
    }
  })
})

describe('park ground contents', () => {
  const ground = rectPoly(0, 0, 800, 700), pieces = [insetRing(ground, 7.5)!]
  const park = { ...arc, ground: 'park', access: 'embedded', center: { x: 400, y: 350 }, towerAt: { x: 400, y: 350 }, radius: 120, footprint: circleRing({ x: 400, y: 350 }, 50, 16), plaza: ground } as unknown as Arcology
  it('a park ground has one drive to the road, annexes in the green and a visitor lot', () => {
    for (let s = 0; s < 30; s++) {
      const r = parkGroundLots(park, ground, pieces, { x: 400, y: 0 }, mulberry32(s), mulberry32(s + 99)), annex = r.lots.flatMap((l) => l.buildings)
      expect(annex.length).toBeGreaterThanOrEqual(2); expect(annex.length).toBeLessThanOrEqual(4)
      const plaza = r.lots.filter((l) => l.kind === 'plaza')
      const walk = annex.map((b) => { const c = ringCentroid(b.footprint); return [c, { x: 400, y: Math.min(c.y, 350) }] })   // the drive runs along x = 400
      for (const l of plaza) for (const p of l.poly) expect(dist(p, park.center) <= park.radius + 30 + 0.05 || Math.abs(p.x - 400) <= 3 + 0.05 || walk.some((w) => distToPolyline(p, w) <= 2 + 0.05)).toBe(true)   // T31: r + 30 plaza, drive or walkway
      expect(Math.min(...r.drive.map((p) => p.y))).toBeLessThanOrEqual(1)                       // T31: ends within 1 m of the road centreline (the footprint edge)
      expect(r.lots.filter((l) => l.parking && l.parking.layout.stalls > 0)).toHaveLength(1)
      expect(pairOverlapMax(r.lots.map((l) => l.poly))).toBeLessThanOrEqual(0.5)
      expect(r.green.length).toBeGreaterThan(0)
    }
  })
  it('no arterial within 600 m: the drive goes to the nearest street', () => {
    const art = { class: 'arterial', points: [{ x: 0, y: 2000 }, { x: 800, y: 2000 }] }, st = { class: 'street', points: [{ x: 900, y: 0 }, { x: 900, y: 700 }] }
    expect(nearestRoadPt({ x: 400, y: 350 }, [art, st] as Road[], 600)).toEqual({ x: 900, y: 350 })
  })
})
