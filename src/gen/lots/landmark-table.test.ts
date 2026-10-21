import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../rng'
import { pointInRings, ringArea } from '../geometry'
import { LANDMARK_KINDS, R40_KINDS, type LandmarkKind } from '../types'
import { CONTENTS, LANDMARK_DEFS, landmarkLots, type Contents } from './landmark-table'
import { insideOrOn, insideRing, pairOverlapMax, rectPoly } from './fixtures'
import { accepted } from './fitbox'

const ccw = (r: { x: number; y: number }[]) => (ringArea(r) < 0 ? [...r].reverse() : r)

describe('landmark table', () => {
  it('landmark table', () => {
    expect(LANDMARK_KINDS).toHaveLength(25); expect(R40_KINDS).toHaveLength(22); expect(LANDMARK_KINDS.map((k) => LANDMARK_DEFS[k].id)).toEqual(['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12', 'F13', 'F15', 'F16', 'F17', 'F18', 'F19', 'F20', 'F21', 'F22', 'F23', 'F24', 'F25', 'F26'])
    expect(LANDMARK_DEFS.stadium).toMatchObject({ ground: [160, 150], zones: ['fringe'], rarity: 0.08 }); expect(LANDMARK_DEFS.arena.ground).toEqual([110, 140]); expect(LANDMARK_DEFS.fortress.rarity).toBe(0.02); expect(LANDMARK_DEFS.church.zones).toEqual(['mixed', 'residential'])
  })
  it('landmark contents stay in their ground', () => { // every kind in CONTENTS; later tasks extend it for free
    for (const [k, fn] of Object.entries(CONTENTS)) for (let s = 0; s < 20; s++) {
      const [gw, gd] = LANDMARK_DEFS[k as LandmarkKind].ground, c = fn!(gw, gd, mulberry32(s)), g = rectPoly(0, 0, gw, gd)
      const boxes = (c.lots ?? []).map(({ box: [x0, y0, x1, y1] }) => rectPoly(x0, y0, x1 - x0, y1 - y0))
      for (const p of [...c.buildings.flatMap((b) => [...b.footprint, ...b.details.flat()]), ...c.details.flat(), ...c.subs.flatMap((x) => x.poly), ...(c.greens ?? []).flat(), ...boxes.flat()]) expect(insideOrOn(p, g, 0.05), k).toBe(true)
      for (const b of boxes) expect(pairOverlapMax([b, ...c.buildings.map((x) => x.footprint)]), `${k} lot`).toBeLessThanOrEqual(0.5)
      for (const b of c.buildings) expect(Math.abs(ringArea(b.footprint)) < 60 || accepted(ccw(b.footprint)), `${k} building`).toBe(true)
      expect(pairOverlapMax(c.buildings.map((b) => b.footprint)), k).toBeLessThanOrEqual(0.5)
    }
  })
  it('landmark lots tile the piece and keep buildings in the ground lot', () => {
    const piece = rectPoly(0, 0, 200, 160), ground = { origin: { x: 80, y: 60 }, angle: 0, w: 40, d: 40 }
    const c: Contents = { buildings: [{ footprint: rectPoly(0, 4, 30, 30), details: [] }], details: [], subs: [{ poly: rectPoly(0, 0, 40, 14), kind: 'plaza' }], filler: 'green' }
    const { lots } = landmarkLots('F1', c, ground, [piece], mulberry32(1))
    expect(pairOverlapMax(lots.map((l) => l.poly))).toBeLessThanOrEqual(0.5)
    expect(Math.abs(lots.reduce((a, l) => a + Math.abs(ringArea(l.poly)), 0) - 200 * 160)).toBeLessThan(1)
    const home = lots.find((l) => l.buildings.length)!; expect(home.kind).toBe('green'); expect(insideRing(home.buildings[0].footprint, home.poly, 0.05)).toBe(true)
    expect(lots.filter((l) => l.kind === 'plaza')).toHaveLength(1); expect(lots.filter((l) => l.kind === 'yard').length).toBeGreaterThanOrEqual(1)
    expect(home.buildings[0].entrance).toBe(0) // its y = 0 edge faces the ground front
  })
  it('a landmark parking box becomes a laid-out lot serving the main building', () => { // R48, T33 unit
    const piece = rectPoly(0, 0, 200, 160), ground = { origin: { x: 30, y: 10 }, angle: 0, w: 130, d: 130 }
    const c: Contents = { buildings: [{ footprint: rectPoly(5, 45, 120, 80), details: [] }], details: [], subs: [], filler: 'yard', lots: [{ box: [20, 0, 110, 40], front: 'back', street: 'front' }] }
    const park = landmarkLots('F15', c, ground, [piece], mulberry32(1)).lots.filter((l) => l.parking)
    expect(park).toHaveLength(1); expect(park[0].parking!.layout.stalls).toBeGreaterThan(0); expect(park[0].parking!.serves).toHaveLength(1)
  })
  const circleArea = (dia: number) => 12 * (dia / 2) ** 2 * Math.sin(Math.PI / 12) // 24-gon
  it('landmark layouts: boxes and circles', () => {
    const c = (k: LandmarkKind, s = 1) => CONTENTS[k]!(...LANDMARK_DEFS[k].ground, mulberry32(s)), area = (p: { x: number; y: number }[]) => Math.abs(ringArea(p))
    expect(area(c('temple').buildings[0].footprint)).toBeCloseTo(2 * Math.SQRT2 * 16.24 ** 2, 6)
    expect(area(c('cityhall').buildings[0].footprint)).toBeCloseTo(70 * 50 - 42 * 36, 3)
    expect(c('tvtower').buildings.map((b) => area(b.footprint)).sort((a, b) => a - b)).toEqual([expect.closeTo(circleArea(9), 2), 240])
    expect(area(c('mall').buildings[0].footprint)).toBe(9600); expect(c('mall').subs).toEqual([]); expect(c('mall').lots).toEqual([{ box: [20, 0, 110, 40], front: 'back', street: 'front' }])
    expect(area(c('arena').buildings[0].footprint)).toBeCloseTo(circleArea(90), 1); expect(c('arena').buildings[0].details).toHaveLength(1)
    for (let s = 0; s < 20; s++) { const f = c('fairground', s); expect(f.buildings.length).toBeGreaterThanOrEqual(1); expect(f.buildings.length).toBeLessThanOrEqual(6); expect(f.details).toHaveLength(9) }
    expect(area(c('biodome').buildings[0].footprint)).toBeCloseTo(circleArea(80), 1)
    expect(c('droneport').buildings).toHaveLength(1); expect(c('droneport').details).toHaveLength(12)
    for (const k of ['arena', 'droneport'] as const) expect(c(k).lots, k).toHaveLength(1)
  })
  it('landmark layouts: boxes and circles pin positions', () => {
    type P = { x: number; y: number }
    const c = (k: LandmarkKind, s = 1) => CONTENTS[k]!(...LANDMARK_DEFS[k].ground, mulberry32(s))
    const bb = (p: P[]) => { const xs = p.map((q) => q.x), ys = p.map((q) => q.y); return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] }
    const is = (p: P[], want: number[], msg: string) => { const got = bb(p); want.forEach((w, i) => expect(got[i], `${msg} [${i}]`).toBeCloseTo(w, 1)) }
    const has = (p: P[], x: number, y: number) => p.some((q) => Math.hypot(q.x - x, q.y - y) < 0.05)
    // temple: axis-parallel octagon, across flats 30 about (25, 25)
    const t = c('temple').buildings[0].footprint; is(t, [10, 10, 40, 40], 'temple'); expect(t).toHaveLength(8)
    expect(t.filter((q, i) => { const n = t[(i + 1) % 8]; return Math.min(Math.abs(q.x - n.x), Math.abs(q.y - n.y)) < 1e-6 }), 'axis-parallel edges').toHaveLength(4)
    expect(c('temple').filler).toBe('green')
    // cityhall: U open to y = 0
    const h = c('cityhall').buildings[0].footprint; is(h, [5, 15, 75, 65], 'cityhall')
    for (const [x, y] of [[8, 20], [72, 20], [40, 60]]) expect(pointInRings({ x, y }, [h]), `in ${x},${y}`).toBe(true)
    for (const [x, y] of [[40, 30], [40, 20], [40, 10]]) expect(pointInRings({ x, y }, [h]), `out ${x},${y}`).toBe(false)
    expect(c('cityhall').filler).toBe('plaza')
    // tvtower
    const tv = c('tvtower'); is(tv.buildings[0].footprint, [20.5, 20.5, 29.5, 29.5], 'shaft'); is(tv.buildings[1].footprint, [15, 38, 35, 50], 'annex'); is(tv.details[0], [10, 10, 40, 40], 'base ring'); expect(tv.filler).toBe('plaza')
    // mall
    is(c('mall').buildings[0].footprint, [5, 45, 125, 125], 'mall'); expect(c('mall').filler).toBe('yard')
    // arena
    const a = c('arena'); is(a.buildings[0].footprint, [10, 40, 100, 130], 'arena'); is(a.buildings[0].details[0], [30, 60, 80, 110], 'arena ring')
    expect(a.lots).toEqual([{ box: [25, 11, 85, 38], front: 'back', street: 'front' }]); expect(a.filler).toBe('plaza')
    // biodome
    const b = c('biodome'); is(b.buildings[0].footprint, [10, 10, 90, 90], 'biodome'); is(b.buildings[0].details[0], [25, 25, 75, 75], 'biodome ring'); expect(b.filler).toBe('green')
    // fairground: wheel, 8 spokes, rides inside [56, 100] x [0, 80], each a circle of Ø 10..15
    for (let s = 0; s < 20; s++) {
      const f = c('fairground', s); is(f.details[0], [3, 15, 53, 65], 'wheel')
      f.details.slice(1).forEach((sp, k) => { expect(sp).toHaveLength(2); expect(has(sp, 28, 40)).toBe(true); expect(has(sp, 28 + 25 * Math.cos((k * Math.PI) / 4), 40 + 25 * Math.sin((k * Math.PI) / 4)), `spoke ${k}`).toBe(true) })
      for (const r of f.buildings) { const [x0, y0, x1, y1] = bb(r.footprint); expect(x0).toBeGreaterThanOrEqual(56 - 0.05); expect(x1).toBeLessThanOrEqual(100.05); expect(y0).toBeGreaterThanOrEqual(-0.05); expect(y1).toBeLessThanOrEqual(80.05); expect(x1 - x0).toBeGreaterThanOrEqual(10 - 0.05); expect(x1 - x0).toBeLessThanOrEqual(15.05) }
      expect(f.filler).toBe('plaza')
    }
    // droneport
    const d = c('droneport'); is(d.buildings[0].footprint, [50, 4, 80, 24], 'control')
    const pads = d.details.map((p) => bb(p).map((v) => Math.round(v)).join(',')).sort(), want = [32, 48, 64].flatMap((y) => [6, 27, 48, 69].map((x) => [x, y, x + 12, y + 12].join(','))).sort()
    expect(pads).toEqual(want)
    expect(d.lots).toEqual([{ box: [8, 0, 48, 16], front: 'end', street: 'front' }]); expect(d.filler).toBe('plaza')
  })
})
