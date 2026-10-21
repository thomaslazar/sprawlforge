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
  it('park contents: two paths, pond off the paths, pavilion and trees', () => {
    let ponds = 0, trees = 0
    for (let s = 0; s < 40; s++) {
      const { lots, details } = parkContents(sq, mulberry32(s), { pavilion: true }), paths = lots.filter((l) => l.kind === 'plaza'), pond = lots.filter((l) => l.kind === 'pool')
      expect(paths.reduce((t, l) => t + Math.abs(ringArea(l.poly)), 0)).toBeCloseTo(4 * 120 + 4 * 100 - 16, 0)
      expect(pond.length).toBeLessThanOrEqual(1); ponds += pond.length
      for (const p of pond) { expect(p.poly).toHaveLength(24); for (const q of p.poly) for (const x of paths) expect(distToRing(q, x.poly)).toBeGreaterThanOrEqual(3 - 0.05) }
      const pav = details.filter((d) => d.length !== 6) // trees are hexagons
      expect(pav).toHaveLength(1); expect(Math.abs(ringArea(pav[0]))).toBeLessThanOrEqual(60)
      const ts = details.filter((d) => d.length === 6); expect(ts.length).toBeLessThanOrEqual(200); trees += ts.length
      for (const t of ts) for (const q of t) { expect(insideOrOn(q, sq, 0)).toBe(true); for (const x of [...paths, ...pond]) expect(distToRing(q, x.poly)).toBeGreaterThanOrEqual(3 - 1 - 0.05) }
      expect(pairOverlapMax(lots.filter((l) => l.kind !== 'pool').map((l) => l.poly))).toBeLessThanOrEqual(0.5)
    }
    expect(ponds).toBeGreaterThan(30); expect(trees / 40).toBeGreaterThan(20) // 120 x 100 on a 12 m grid is 80 cells, half kept, less the paths
  })
  it('pins: the pond quarter, the pavilion corner and the tree count follow the fixed draws', () => {
    const { lots, details } = parkContents(sq, mulberry32(1), { pavilion: true }), pond = lots.find((l) => l.kind === 'pool')!
    const c = ringCentroid(pond.poly)
    expect(c.x).toBeCloseTo(30, 6); expect(c.y).toBeCloseTo(75, 6) // quarter 2 (west, far side) under mulberry32(1)
    const xs = pond.poly.map((p) => p.x), ys = pond.poly.map((p) => p.y)
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(2 * 0.15 * 120, 0); expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(2 * 0.12 * 100, 0)
    const pav = details.find((d) => d.length !== 6)!, pc = ringCentroid(pav)
    expect(pc.x).toBeCloseTo(51.5, 6); expect(pc.y).toBeCloseTo(58.5, 6) // the octagon at the (-, +) corner, 3 m off the 4 m paths
    const again = parkContents(sq, mulberry32(1), { pavilion: true }); expect(again.details).toEqual(details)
    expect(details.filter((d) => d.length === 6)).toHaveLength(31) // measured under mulberry32(1)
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
    expect(out.lots.filter((l) => l.kind === 'plaza' && band(l.poly)).length).toBeGreaterThan(0)
    expect(out.lots.filter((l) => l.kind === 'pool')).toHaveLength(1)
    expect(out.details.filter((d) => d.length === 6).length).toBeGreaterThan(10); expect(out.details.filter((d) => d.length !== 6 && band(d)).length).toBeGreaterThanOrEqual(1)
  })
})

describe('park contents, clearances', () => {
  it('the pavilion lies inside the area, trees keep 3 m off the pavilion and the edge, the cap holds at 200', () => {
    const big = rectPoly(0, 0, 400, 400)
    for (let s = 0; s < 10; s++) {
      for (const area of [sq, big]) {
        const { lots, details } = parkContents(area, mulberry32(s), { pavilion: true }), pav = details.find((d) => d.length !== 6)!, trees = details.filter((d) => d.length === 6)
        for (const v of pav) expect(pointInRings(v, [area])).toBe(true)
        for (const t of trees) { const c = ringCentroid(t); expect(distToRing(c, area)).toBeGreaterThanOrEqual(3 - 1e-6); expect(pointInRings(c, [pav]) || distToRing(c, pav) < 3 - 1e-6).toBe(false) }
        expect(trees.length).toBeLessThanOrEqual(200); expect(lots.some((l) => l.kind === 'plaza' && l.role === 'path')).toBe(true)
      }
      expect(parkContents(big, mulberry32(s), { pavilion: true }).details.filter((d) => d.length === 6)).toHaveLength(200)
    }
  })
})
