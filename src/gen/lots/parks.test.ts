import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../rng'
import { ringArea, ringCentroid } from '../geometry'
import { CONTENTS, landmarkLots } from './landmark-table'
import { boxRing } from './fitbox'
import { distToRing, insideOrOn, pairOverlapMax, rectPoly } from './fixtures'
import { parkContents } from './parks'
import { pointInRings } from '../geometry'

const sq = rectPoly(0, 0, 120, 100)

describe('park contents', () => {
  it('park contents: paths, pond off the paths, pavilion and trees', () => {
    let ponds = 0, trees = 0, pavs = 0
    for (let s = 0; s < 40; s++) {
      const { lots, details } = parkContents(sq, mulberry32(s), { pavilion: true }), paths = lots.filter((l) => l.kind === 'plaza'), pond = lots.filter((l) => l.kind === 'pool')
      expect(paths.length).toBeGreaterThan(0)
      expect(pond.length).toBeLessThanOrEqual(1); ponds += pond.length
      for (const p of pond) { expect(p.poly).toHaveLength(24); for (const q of p.poly) for (const x of paths) expect(distToRing(q, x.poly)).toBeGreaterThanOrEqual(3 - 0.05) }
      const pav = details.filter((d) => d.length !== 6) // trees are hexagons
      expect(pav.length).toBeLessThanOrEqual(1); pavs += pav.length; for (const v of pav) expect(Math.abs(ringArea(v))).toBeLessThanOrEqual(60)
      const ts = details.filter((d) => d.length === 6); expect(ts.length).toBeLessThanOrEqual(200); trees += ts.length
      for (const t of ts) for (const q of t) { expect(insideOrOn(q, sq, 0)).toBe(true); for (const x of [...paths, ...pond]) expect(distToRing(q, x.poly)).toBeGreaterThanOrEqual(3 - 1 - 0.05) }
      expect(pairOverlapMax(lots.filter((l) => l.kind !== 'pool').map((l) => l.poly))).toBeLessThanOrEqual(0.5)
    }
    expect(ponds).toBeGreaterThan(20); expect(pavs).toBeGreaterThan(20); expect(trees / 40).toBeGreaterThan(20) // 120 x 100 on a 12 m grid is 80 cells, half kept, less the paths
  })
  it('pins: the pond quarter, the pavilion corner and the tree count follow the fixed draws', () => {
    const { lots, details } = parkContents(sq, mulberry32(1), { pavilion: true }), pond = lots.find((l) => l.kind === 'pool')!
    const c = ringCentroid(pond.poly)
    expect(c.x).toBeCloseTo(30, 6); expect(c.y).toBeCloseTo(75, 6) // quarter 2 (west, far side) under mulberry32(1); unchanged by Task 13c (seed 1 draws a tee, the pond start 2 is the same)
    const xs = pond.poly.map((p) => p.x), ys = pond.poly.map((p) => p.y)
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(2 * 0.15 * 120, 0); expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(2 * 0.12 * 100, 0)
    const pav = details.find((d) => d.length !== 6)!, pc = ringCentroid(pav)
    expect(pc.x).toBeCloseTo(60, 6); expect(pc.y).toBeCloseTo(25, 6) // Task 13c round 2: was (90, 75), start 0..16 now lands on the midway spot (w/2, d/4); round 1: was the octagon at (51.5, 58.5), the corner 3 m off the cross; now start 0..7 lands on the east far quarter centre
    const again = parkContents(sq, mulberry32(1), { pavilion: true }); expect(again.details).toEqual(details)
    expect(details.filter((d) => d.length === 6)).toHaveLength(38) // measured under mulberry32(1); Task 13c: was 31
  })
  it('a small park has no pond and a C4 green no pavilion', () => {
    expect(parkContents(rectPoly(0, 0, 80, 50), mulberry32(1), { pavilion: true }).lots.some((l) => l.kind === 'pool')).toBe(false)
    expect(parkContents(sq, mulberry32(1), { pavilion: false }).details.every((d) => d.length === 6)).toBe(true)
  })
  it('a turned area keeps its contents inside it', () => {
    const a = 0.4, tilt = rectPoly(0, 0, 130, 90).map((p) => ({ x: p.x * Math.cos(a) - p.y * Math.sin(a), y: p.x * Math.sin(a) + p.y * Math.cos(a) }))
    const { lots, details } = parkContents(tilt, mulberry32(3), { pavilion: true })
    for (const l of lots) for (const p of l.poly) expect(insideOrOn(p, tilt, 0.05)).toBe(true)
    for (const d of details) for (const p of d) expect(insideOrOn(p, tilt, 0.05)).toBe(true)
    expect(lots.some((l) => l.kind === 'plaza')).toBe(true)
  })
  it('the clinic park (F25) carries the contents in y 60-120', () => {
    const ground = { origin: { x: 0, y: 0 }, angle: 0, w: 140, d: 120 }, cr = mulberry32(5)
    const out = landmarkLots('F25', CONTENTS.clinic!(140, 120, cr), ground, [boxRing(ground)], cr)
    const band = (p: { x: number; y: number }[]) => ringCentroid(p).y >= 60
    let pavs = 0 // the pavilion is skipped when no spot clears the paths and pond, so count it over a few seeds
    for (let s = 1; s <= 8; s++) { const r = mulberry32(s), o = landmarkLots('F25', CONTENTS.clinic!(140, 120, r), ground, [boxRing(ground)], r); pavs += o.details.filter((d) => d.length !== 6 && band(d)).length }
    expect(pavs).toBeGreaterThanOrEqual(1)
    expect(out.lots.filter((l) => l.kind === 'plaza' && band(l.poly)).length).toBeGreaterThan(0)
    expect(out.lots.filter((l) => l.kind === 'pool')).toHaveLength(1)
    expect(out.details.filter((d) => d.length === 6).length).toBeGreaterThan(10)
  })
})

const layoutOf = (paths: { x: number; y: number }[][]): string => {
  const inP = (x: number, y: number) => paths.some((r) => pointInRings({ x, y }, [r])), touch = (f: (p: { x: number; y: number }) => boolean) => paths.some((r) => r.some(f))
  const bot = touch((p) => p.y < 0.01), top = touch((p) => p.y > 99.99), left = touch((p) => p.x < 0.01), right = touch((p) => p.x > 119.99)
  if (inP(30, 40) && inP(30, 60) && !inP(60, 50)) return 'loop'
  if (inP(3, 3) && inP(117, 97)) return 'diagonals'
  if (bot && top && left && right) return 'cross'
  if (left && right && bot !== top) return 'tee'
  return 'other'
}
const draw = (s: number) => { const { lots, details } = parkContents(sq, mulberry32(s), { pavilion: true }); return { lots, details, paths: lots.filter((l) => l.role === 'path').map((l) => l.poly) } }

describe('park path layouts (R58)', () => {
  it('path layouts vary: all four appear and every park is one of them', () => {
    const seen = new Set<string>()
    for (let s = 1; s <= 40; s++) seen.add(layoutOf(draw(s).paths))
    expect([...seen].sort()).toEqual(['cross', 'diagonals', 'loop', 'tee'])
  })
  it('cross spans both axes edge to edge; diagonals hit the opposite corners; tee reaches one long edge; loop leaves the centre free and sits on the inset line', () => {
    const by: Record<string, number[]> = { cross: [], diagonals: [], tee: [], loop: [] }
    for (let s = 1; s <= 40; s++) by[layoutOf(draw(s).paths)]?.push(s)
    for (const k of Object.keys(by)) expect(by[k].length).toBeGreaterThan(0)
    for (const s of by.cross) { const ps = draw(s).paths, xs = ps.flat().map((p) => p.x), ys = ps.flat().map((p) => p.y); expect(Math.min(...xs)).toBeCloseTo(0, 1); expect(Math.max(...xs)).toBeCloseTo(120, 1); expect(Math.min(...ys)).toBeCloseTo(0, 1); expect(Math.max(...ys)).toBeCloseTo(100, 1) }
    for (const s of by.diagonals) { const ps = draw(s).paths; for (const [x, y] of [[3, 3], [117, 97], [117, 3], [3, 97]]) expect(ps.some((r) => pointInRings({ x, y }, [r]))).toBe(true) }
    for (const s of by.tee) { const ps = draw(s).paths, pts = ps.flat(); expect(pts.some((p) => p.y < 0.01) !== pts.some((p) => p.y > 99.99)).toBe(true) }
    for (const s of by.loop) { const ps = draw(s).paths; expect(ps.some((r) => pointInRings({ x: 60, y: 50 }, [r]))).toBe(false); expect(ps.some((r) => pointInRings({ x: 30, y: 45 }, [r]))).toBe(true); expect(ps.some((r) => pointInRings({ x: 90, y: 45 }, [r]))).toBe(true) }
  })
  it('a 30 x 80 area gets exactly one strip along the long axis', () => {
    for (let s = 1; s <= 10; s++) {
      const paths = parkContents(rectPoly(0, 0, 30, 80), mulberry32(s), { pavilion: false }).lots.filter((l) => l.role === 'path')
      expect(paths).toHaveLength(1)
      const xs = paths[0].poly.map((p) => p.x), ys = paths[0].poly.map((p) => p.y)
      expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(4, 1); expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(80, 1)
    }
  })
  it('over 40 seeds every pond and pavilion lies inside the area and 3 m off every path', () => {
    let ponds = 0, pavs = 0
    for (let s = 1; s <= 40; s++) {
      const { lots, details, paths } = draw(s), pond = lots.find((l) => l.kind === 'pool'), pav = details.find((d) => d.length !== 6)
      for (const r of [pond?.poly, pav]) { if (!r) continue; for (const v of r) { expect(pointInRings(v, [sq])).toBe(true); for (const x of paths) { expect(pointInRings(v, [x])).toBe(false); expect(distToRing(v, x)).toBeGreaterThanOrEqual(3 - 0.05) } } }
      ponds += pond ? 1 : 0; pavs += pav ? 1 : 0
    }
    expect(ponds).toBeGreaterThan(30); expect(pavs).toBeGreaterThan(30)
  })
  it('on 120 x 100 every layout gets a pond and a pavilion on every seed; a shrunk pond has half axis 9 or 13.5', () => {
    const n: Record<string, { all: number; pond: number; pav: number }> = {}, xhalf: Record<string, number[]> = {}
    for (let s = 1; s <= 40; s++) {
      const d = draw(s), k = layoutOf(d.paths), t = (n[k] ??= { all: 0, pond: 0, pav: 0 }), pond = d.lots.find((l) => l.kind === 'pool')
      t.all++; t.pond += pond ? 1 : 0; t.pav += d.details.some((x) => x.length !== 6) ? 1 : 0
      if (pond) { const xs = pond.poly.map((p) => p.x); (xhalf[k] ??= []).push((Math.max(...xs) - Math.min(...xs)) / 2) }
    }
    expect(Object.keys(n).sort()).toEqual(['cross', 'diagonals', 'loop', 'tee'])
    for (const k of Object.keys(n)) expect([k, n[k]]).toEqual([k, { all: n[k].all, pond: n[k].all, pav: n[k].all }])
    for (const x of xhalf.diagonals) expect([9, 13.5].some((v) => Math.abs(x - v) < 0.05)).toBe(true)
    for (const x of xhalf.cross) expect(x).toBeCloseTo(18, 1)
  })
  })

describe('park contents, clearances', () => {
  it('the pavilion lies inside the area, trees keep 3 m off the pavilion and the edge, the cap holds at 200', () => {
    const big = rectPoly(0, 0, 400, 400)
    for (let s = 0; s < 10; s++) {
      for (const area of [sq, big]) {
        const { lots, details } = parkContents(area, mulberry32(s), { pavilion: true }), pav = details.find((d) => d.length !== 6) ?? [], trees = details.filter((d) => d.length === 6)
        for (const v of pav) expect(pointInRings(v, [area])).toBe(true)
        for (const t of trees) { const c = ringCentroid(t); expect(distToRing(c, area)).toBeGreaterThanOrEqual(3 - 1e-6); if (pav.length) expect(pointInRings(c, [pav]) || distToRing(c, pav) < 3 - 1e-6).toBe(false) }
        expect(trees.length).toBeLessThanOrEqual(200); expect(lots.some((l) => l.kind === 'plaza' && l.role === 'path')).toBe(true)
      }
      expect(parkContents(big, mulberry32(s), { pavilion: true }).details.filter((d) => d.length === 6)).toHaveLength(200)
    }
  })
})
