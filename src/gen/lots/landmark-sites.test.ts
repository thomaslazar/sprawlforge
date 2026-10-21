import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../rng'
import { ringArea, ringCentroid, type Pt } from '../geometry'
import { insetOrLargest } from '../streets/lots'
import { R40_KINDS, type Block, type District, type ZoneType } from '../types'
import { CONTENTS, landmarkLots } from './landmark-table'
import { groundIn, pickLandmarks, slotsFor } from './landmark-sites'
import { boxRing, fitBox, subBox, type FitBox } from './fitbox'
import { insideRing, pairOverlapMax, rectPoly } from './fixtures'

const dist = (a: Pt, b: Pt) => Math.hypot(b.x - a.x, b.y - a.y)
const centreOf = (g: FitBox) => subBox(g, g.w / 2, g.d / 2, 0, 0).origin
const ZONES: ZoneType[] = ['residential', 'slum', 'entertainment', 'corp', 'industrial', 'docks']
const col = (b: Block) => Number(/C(\d+)$/.exec(b.id)![1])
const distOf = (c: number) => ZONES.findIndex((_, k) => c >= Math.floor((20 * k) / 6) && c < Math.floor((20 * (k + 1)) / 6))
const mk = (size: number, pitch: number): Block[] => Array.from({ length: 400 }, (_, i) => {
  const r = Math.floor(i / 20), c = i % 20, fp = rectPoly(c * pitch, r * pitch, size, size)
  return { id: `R${r}C${c}`, districtId: `D${distOf(c)}`, poly: fp, footprint: fp, style: 'rows', alleys: [], flags: {} } as Block
})
const grid = mk(180, 200), tinyBlocks = mk(50, 200)
const districts: District[] = ZONES.map((zone, k) => {
  const bs = grid.filter((b) => distOf(col(b)) === k)
  const at = { x: bs.reduce((s, b) => s + ringCentroid(b.footprint).x, 0) / bs.length, y: bs.reduce((s, b) => s + ringCentroid(b.footprint).y, 0) / bs.length }
  return { id: `D${k}`, zone, name: zone, bounds: { x: 0, y: 0, w: 1, h: 1 }, poly: [], shore: false, irregularity: 0.5, labelAt: at, flags: {} } as unknown as District
})
const zoneOfBlock = (b: Block) => districts.find((d) => d.id === b.districtId)!.zone
const zoneCentroid = (...zones: ZoneType[]): Pt => {
  const bs = grid.filter((b) => zones.includes(zoneOfBlock(b))), a = bs.map((b) => Math.abs(ringArea(b.footprint))), t = a.reduce((s, v) => s + v, 0)
  return { x: bs.reduce((s, b, i) => s + a[i] * ringCentroid(b.footprint).x, 0) / t, y: bs.reduce((s, b, i) => s + a[i] * ringCentroid(b.footprint).y, 0) / t }
}
const fit = (b: Block) => {
  const piece = insetOrLargest(b.footprint, 7.5)!, e = piece.map((p, i): [Pt, Pt] => [p, piece[(i + 1) % piece.length]]).reduce((x, y) => (dist(...y) > dist(...x) ? y : x))
  return { pieces: [piece], box: fitBox(piece, e) }
}
const opts = { excluded: () => false, centres: [] as Pt[], fit }

describe('landmark sites', () => {
  it('one site per slot, kinds unique, 300 m apart', () => {
    for (const sizeM of [2000, 4000, 6000]) {
      const s = pickLandmarks(grid, districts, sizeM, [...R40_KINDS], mulberry32(1), opts)
      expect(s).toHaveLength(slotsFor(sizeM)); expect(new Set(s.map((x) => x.kind)).size).toBe(s.length)
      for (let i = 0; i < s.length; i++) for (let j = i + 1; j < s.length; j++) expect(dist(centreOf(s[i].ground), centreOf(s[j].ground))).toBeGreaterThanOrEqual(300)
    }
  })
  it('the site is the eligible block nearest its zone centroid', () => {
    const [site] = pickLandmarks(grid, districts, 2000, ['watertower'], mulberry32(1), opts), c = zoneCentroid('industrial', 'docks', 'slum', 'residential') // watertower zones: industrial (industrial, docks), fringe (slum, residential)
    const cands = grid.filter((b) => ['industrial', 'docks', 'slum', 'residential'].includes(zoneOfBlock(b)))
    expect(site.kind).toBe('watertower'); expect(dist(ringCentroid(site.block.footprint), c)).toBeCloseTo(Math.min(...cands.map((b) => dist(ringCentroid(b.footprint), c))), 6)
  })
  it('no eligible block gives no landmark', () => { expect(pickLandmarks(tinyBlocks /* 50 m */, districts, 4000, [...R40_KINDS], mulberry32(1), opts)).toEqual([]) })
  it('a two-piece block keeps the ground in the larger piece', () => {
    const big = rectPoly(0, 0, 120, 100), small = rectPoly(140, 0, 60, 60), one = { ...grid[0], footprint: rectPoly(-10, -10, 220, 120) }
    const [site] = pickLandmarks([one], districts, 2000, ['watertower'], mulberry32(1), { ...opts, fit: () => ({ pieces: [big, small], box: fitBox(big, [big[0], big[1]]) }) })
    expect(insideRing(boxRing(site.ground), big, 0.05)).toBe(true)
    const { lots } = landmarkLots('F12', CONTENTS.watertower!(40, 40, mulberry32(1)), site.ground, site.pieces, mulberry32(1))
    expect(lots.filter((l) => insideRing(l.poly, small, 0.05)).every((l) => l.kind === 'yard')).toBe(true); expect(pairOverlapMax(lots.map((l) => l.poly))).toBeLessThanOrEqual(0.5)
  })
  it('excluded blocks and arcology centres are respected', () => {
    const [first] = pickLandmarks(grid, districts, 2000, ['watertower'], mulberry32(1), opts)
    const [other] = pickLandmarks(grid, districts, 2000, ['watertower'], mulberry32(1), { ...opts, excluded: (b) => b.id === first.block.id })
    expect(other.block.id).not.toBe(first.block.id)
    const c = ringCentroid(first.block.footprint)
    for (const x of pickLandmarks(grid, districts, 6000, [...R40_KINDS], mulberry32(1), { ...opts, centres: [c] })) expect(dist(ringCentroid(x.block.footprint), c)).toBeGreaterThanOrEqual(300)
  })
  it('a ground too wide for the fit box is turned 90 degrees and stays inside it', () => {
    const box: FitBox = { origin: { x: 10, y: 20 }, angle: 0.3, w: 60, d: 100 }, g = groundIn(box, 80, 50)!
    expect(g).toMatchObject({ w: 80, d: 50 }); expect(insideRing(boxRing(g), boxRing(box), 0.05)).toBe(true)
    expect(groundIn(box, 80, 120)).toBeNull()
  })
})
