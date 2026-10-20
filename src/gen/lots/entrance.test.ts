import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../rng'
import { ringArea, type Pt } from '../geometry'
import { ccwEntrance, entranceEdge, entranceFacades, frontLots, pairFacing, type Facade } from './entrance'
import type { Bld, LotOut } from './layout'
import { pairOverlapMax, rectPoly } from './fixtures'
import { sidesOf } from './setback'

const A3 = (x: number, y: number, w: number, d: number): Bld => ({ shape: 'A3', footprint: rectPoly(x, y, w, d), details: [] })
const piece = rectPoly(-30, -30, 160, 110), sides = sidesOf(piece, piece.map(() => 7.5))
const xs = (l: LotOut): [number, number] => [Math.min(...l.poly.map((p) => p.x)), Math.max(...l.poly.map((p) => p.x))]
const off = (l: LotOut, f: Facade): [number, number] => {
  const len = Math.hypot(f.b.x - f.a.x, f.b.y - f.a.y), d = l.poly.map((p) => Math.abs(((p.x - f.a.x) * (f.b.y - f.a.y) - (p.y - f.a.y) * (f.b.x - f.a.x)) / len))
  return [Math.min(...d), Math.max(...d)]
}

describe('entrance and full-front lots', () => {
  it('the entrance faces the access point', () => {
    const fp = rectPoly(0, 0, 40, 20)
    expect(entranceEdge(fp, { x: 20, y: -50 })).toBe(0); expect(entranceEdge(fp, { x: 100, y: 10 })).toBe(1); expect(entranceEdge(fp, { x: 20, y: 80 })).toBe(2)
  })
  it('ccwEntrance keeps the edge of a reversed ring', () => {
    const cw = [...rectPoly(0, 0, 40, 20)].reverse()                     // compared by end points, not by index
    for (let e = 0; e < 4; e++) { const r = ccwEntrance(cw, e), a = cw[e], b = cw[(e + 1) % 4], c = r.fp[r.e], d = r.fp[(r.e + 1) % 4]
      expect(ringArea(r.fp)).toBeGreaterThan(0); expect(new Set([`${a.x},${a.y}`, `${b.x},${b.y}`])).toEqual(new Set([`${c.x},${c.y}`, `${d.x},${d.y}`])) }
    expect(ccwEntrance(rectPoly(0, 0, 40, 20), 2)).toEqual({ fp: rectPoly(0, 0, 40, 20), e: 2 })
  })
  it('a facing pair shares one 16 m lot over the full front', () => {   // T34 unit: 60 x 12 slabs 30 m apart, 18 m clear
    const a = { ...A3(0, 0, 60, 12), entrance: 2 }, b = { ...A3(0, 30, 60, 12), entrance: 0 }, fs = [a, b].map(entranceFacades)
    expect(pairFacing(fs)).toEqual([[0, 1]])
    const lots = frontLots(fs, [[0, 1]], piece, sides, mulberry32(1))
    expect(lots).toHaveLength(1); expect(lots[0].parking!.layout.stalls).toBeGreaterThan(0)
    expect(xs(lots[0])).toEqual([0, 60]); expect(off(lots[0], fs[0].facades[0])).toEqual([expect.closeTo(1, 3), expect.closeTo(17, 3)])
  })
  it('a staggered pair gets a 30 m double row and two 30 m single rows', () => {
    const fs = [{ ...A3(0, 0, 60, 12), entrance: 2 }, { ...A3(30, 30, 60, 12), entrance: 0 }].map(entranceFacades)
    const lots = frontLots(fs, pairFacing(fs), piece, sides, mulberry32(1))
    expect(lots.map((l) => Math.round(Math.abs(ringArea(l.poly)))).sort((x, y) => x - y)).toEqual([330, 330, 480])
    expect(pairOverlapMax(lots.map((l) => l.poly))).toBeLessThanOrEqual(0.5)                    // the single rows' aisles line up with the shared aisle (y 18-24)
  })
  it('a lone slab gets one 11 m lot along its entrance side, a lone tower a 16 m double row', () => {
    const slab = entranceFacades({ ...A3(0, 0, 61, 12), entrance: 2 }), l = frontLots([slab], [], piece, sides, mulberry32(1))
    expect(l).toHaveLength(1); expect(xs(l[0])).toEqual([0.5, 60.5]); expect(off(l[0], slab.facades[0])).toEqual([expect.closeTo(1, 3), expect.closeTo(12, 3)])
    const tw = entranceFacades({ shape: 'A11', footprint: rectPoly(0, 0, 20, 20), details: [], entrance: 2 }), t = frontLots([tw], [], piece, sides, mulberry32(1))
    expect(off(t[0], tw.facades[0])[1]).toBeCloseTo(17, 3)
  })
  it('a stepped facade gets one lot rectangle per segment', () => {      // hand-made A24: two 30 m segments 12 deep, the second 3 m further north
    const fp = [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 3 }, { x: 60, y: 3 }, { x: 60, y: 15 }, { x: 30, y: 15 }, { x: 30, y: 12 }, { x: 0, y: 12 }]
    const f = entranceFacades({ shape: 'A24', footprint: fp, details: [], entrance: 4 }), lots = frontLots([f], [], piece, sides, mulberry32(1))
    expect(f.facades).toHaveLength(2); expect(lots).toHaveLength(2)
    lots.forEach((l, i) => expect(off(l, f.facades[i])[0]).toBeLessThanOrEqual(2))
  })
  it('an L slab parks along both inner legs, the corner paved', () => {
    const fp: Pt[] = [{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 12 }, { x: 12, y: 12 }, { x: 12, y: 40 }, { x: 0, y: 40 }]   // A25: bar 60 x 12, wing 12 x 40; inner legs = edges 2 and 3
    const f = entranceFacades({ shape: 'A25', footprint: fp, details: [], entrance: 2 }), out = frontLots([f], [], piece, sides, mulberry32(1))
    expect(f.facades).toHaveLength(2)
    const lots = out.filter((l) => l.kind === 'parking'), corner = out.filter((l) => l.kind === 'plaza' && l.parking?.layout.kind === 'driveway')
    expect(lots).toHaveLength(2); for (const l of lots) expect(l.parking!.layout.stalls).toBeGreaterThan(0)
    expect(corner).toHaveLength(1); expect(Math.abs(ringArea(corner[0].poly))).toBeCloseTo(121, 0); expect(corner[0].parking!.layout.stalls).toBe(0)
    expect(lots.map((l) => Math.min(off(l, f.facades[0])[0], off(l, f.facades[1])[0])).every((d) => d <= 2)).toBe(true)
    expect(pairOverlapMax(out.map((l) => l.poly))).toBeLessThanOrEqual(0.5); for (const l of out) expect(pairOverlapMax([l.poly, fp])).toBeLessThanOrEqual(0.5)
  })
  it('a lot that hits a building is shortened in 2.5 m steps, then dropped', () => {
    const s = entranceFacades({ ...A3(0, 0, 60, 12), entrance: 2 })
    expect(xs(frontLots([s], [], piece, sides, mulberry32(1), [rectPoly(55, 13, 20, 20)])[0])).toEqual([0, 55])
    expect(frontLots([s], [], piece, sides, mulberry32(1), [rectPoly(5, 13, 50, 20)])).toEqual([])
  })
})
