import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../rng'
import { ringArea, ringCentroid, type Pt } from '../geometry'
import { insetOrLargest } from '../streets/lots'
import { R40_KINDS, type Block, type District, type ZoneType } from '../types'
import { CONTENTS, landmarkLots } from './landmark-table'
import { frontGround, groundIn, parkCount, pickClinic, pickLandmarks, pickParks, pickSupermarkets, slotsFor, supermarketCount, type LocalOpts } from './landmark-sites'
import { sidesOf } from './setback'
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
  return { id: `D${k}`, zone, name: zone, bounds: { x: 0, y: 0, w: 1, h: 1 }, poly: rectPoly(Math.min(...bs.map((b) => b.footprint[0].x)), 0, 200 * bs.length / 20 - 20, 4000), shore: false, irregularity: 0.5, labelAt: at, flags: {} } as unknown as District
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
/** local-landmark fit stub: the block inset 7.5 m, every side setback 7.5, the south side of row 0 blocks 12 */
const localFit = (b: Block) => {
  const f = fit(b), piece = f.pieces[0], ys = piece.map((p) => p.y), lo = Math.min(...ys)
  const sb = piece.map((p, i) => (b.id.startsWith('R0C') && p.y === lo && piece[(i + 1) % piece.length].y === lo ? 12 : 7.5))
  return { ...f, sides: sidesOf(piece, sb) }
}
const lopts = (): LocalOpts => ({ excluded: () => false, claimed: new Set<string>(), fit: localFit, sizeM: 4000 })
const frontOn = (g: FitBox, side: { chord: [Pt, Pt] }) => {
  const [a, c] = side.chord, l = dist(a, c), d = (p: Pt) => Math.abs((c.x - a.x) * (a.y - p.y) - (a.x - p.x) * (c.y - a.y)) / l
  const u = { x: Math.cos(g.angle), y: Math.sin(g.angle) }
  return d(g.origin) <= 0.05 && d({ x: g.origin.x + u.x * g.w, y: g.origin.y + u.y * g.w }) <= 0.05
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
  it('supermarket count by district size', () => { expect([14.9, 15, 59.9, 60].map(supermarketCount)).toEqual([0, 1, 1, 2]) })
  it('F24 grounds face an arterial and keep 400 m apart', () => {
    const s = pickSupermarkets(grid, districts, lopts())
    expect(s.every((x) => x.ground.w === 70 && x.ground.d === 70)).toBe(true) // Task 15c: the fit is tested with the supermarket ground (the discounter's is 49 deep, shrunk after the draw)
    expect(s.length).toBeGreaterThan(0)
    for (const d of districts) expect(s.filter((x) => x.block.districtId === d.id).length, d.zone).toBeLessThanOrEqual(['residential', 'slum', 'entertainment'].includes(d.zone) ? supermarketCount(Math.abs(ringArea(d.poly)) / 10000) : 0)
    expect(s.every((x) => x.kind === 'supermarket' && ['residential', 'slum', 'entertainment'].includes(zoneOfBlock(x.block)))).toBe(true)
    for (let i = 0; i < s.length; i++) for (let j = i + 1; j < s.length; j++) expect(dist(ringCentroid(s[i].block.footprint), ringCentroid(s[j].block.footprint))).toBeGreaterThanOrEqual(400)
    expect(s.filter((x) => x.block.id.startsWith('R0C')).length).toBe(s.length)
    for (const x of s) expect(frontOn(x.ground, localFit(x.block).sides.find((sd) => sd.setback === 12)!)).toBe(true) // arterial side first
    // order: a district's first pick is the arterial (row 0) block nearest the district's block centroid
    for (const d of districts.filter((x) => ['residential', 'slum', 'entertainment'].includes(x.zone))) {
      const bs = grid.filter((b) => b.districtId === d.id), c = { x: bs.reduce((t, b) => t + ringCentroid(b.footprint).x, 0) / bs.length, y: bs.reduce((t, b) => t + ringCentroid(b.footprint).y, 0) / bs.length }
      const row0 = bs.filter((b) => b.id.startsWith('R0C')).sort((p, q) => dist(ringCentroid(p.footprint), c) - dist(ringCentroid(q.footprint), c))
      expect(s.find((x) => x.block.districtId === d.id)!.block.id, d.zone).toBe(row0[0].id)
    }
    for (const x of s) expect(Math.abs(ringArea(boxRing(x.ground)))).toBeCloseTo(4900, 1)
    for (const x of s) expect(x.ground).toMatchObject({ w: 70, d: 70 })
  })
  it('frontGround aligns to the side, null when the ground leaves the piece', () => {
    const piece = rectPoly(0, 0, 100, 120), side = sidesOf(piece, [12, 7.5, 7.5, 7.5])[0]
    const g = frontGround(piece, side, 70, 90)!
    expect(g).toMatchObject({ w: 70, d: 90 }); expect(frontOn(g, side)).toBe(true); expect(insideRing(boxRing(g), piece, 0.05)).toBe(true)
    // flush with the start / the end when centring leaves the piece (a 30 x 30 m notch under the ends)
    const chord: [Pt, Pt] = [{ x: 0, y: 0 }, { x: 100, y: 0 }], at = (pts: number[][]) => pts.map(([x, y]) => ({ x, y }))
    const nStart = at([[0, 0], [70, 0], [70, 30], [100, 30], [100, 120], [0, 120]]), nEnd = at([[30, 0], [100, 0], [100, 120], [0, 120], [0, 30], [30, 30]])
    expect(frontGround(nStart, { pts: [], chord, setback: 7.5 }, 70, 90)!.origin).toEqual({ x: 0, y: 0 })
    expect(frontGround(nEnd, { pts: [], chord, setback: 7.5 }, 70, 90)!.origin).toEqual({ x: 30, y: 0 })
    // a clockwise piece with its chord walked the other way round
    const cw = [...piece].reverse(), gc = frontGround(cw, { pts: [], chord: [{ x: 100, y: 0 }, { x: 0, y: 0 }], setback: 12 }, 70, 90)!
    expect(gc).toMatchObject({ w: 70, d: 90 }); expect(insideRing(boxRing(gc), piece, 0.05)).toBe(true); expect(frontOn(gc, { chord: [{ x: 0, y: 0 }, { x: 100, y: 0 }] })).toBe(true)
    // a chamfer x + y = 174.8 clips the centred ground's corner (85, 90) by 0.14 m (0.02 m2): every corner keeps within 0.05 m of the piece
    const ch = at([[0, 0], [100, 0], [100, 74.8], [54.8, 120], [0, 120]]), gch = frontGround(ch, { pts: [], chord, setback: 7.5 }, 70, 90)!
    expect(insideRing(boxRing(gch), ch, 0.05)).toBe(true)
    expect(frontGround(piece, side, 70, 130)).toBeNull(); expect(frontGround(rectPoly(0, 0, 60, 120), sidesOf(rectPoly(0, 0, 60, 120), [12, 7.5, 7.5, 7.5])[0], 70, 90)).toBeNull()
  })
  it('the clinic is the eligible block nearest the residential and slum centroid, 300 m clear', () => {
    const c = zoneCentroid('residential', 'slum'), rs = grid.filter((b) => ['residential', 'slum'].includes(zoneOfBlock(b))), d = (b: Block) => dist(ringCentroid(b.footprint), c)
    const first = pickClinic(grid, districts, [], lopts())!; expect(first.kind).toBe('clinic'); expect(d(first.block)).toBeCloseTo(Math.min(...rs.map(d)), 6)
    expect(first.ground).toMatchObject({ w: 140, d: 120 })
    const at = ringCentroid(first.block.footprint), next = pickClinic(grid, districts, [at], lopts())!
    expect(dist(ringCentroid(next.block.footprint), at)).toBeGreaterThanOrEqual(300)
    expect(d(next.block)).toBeCloseTo(Math.min(...rs.filter((b) => dist(ringCentroid(b.footprint), at) >= 300).map(d)), 6)
  })
  it('landmark blocks are never F24 or F25 sites', () => {
    const lm = grid[0]; const o = { ...lopts(), excluded: (b: Block) => b.id === lm.id }
    expect(pickSupermarkets(grid, districts, o).some((x) => x.block.id === lm.id)).toBe(false); expect(pickClinic(grid, districts, [], o)!.block.id).not.toBe(lm.id)
  })
  it('no qualifying district gives no F24 or F25', () => {
    const ind = districts.map((d) => ({ ...d, zone: 'industrial' as const }))
    expect(pickSupermarkets(grid, ind, lopts())).toEqual([]); expect(pickClinic(grid, ind, [], lopts())).toBeNull()
    expect(pickSupermarkets(tinyBlocks, districts, lopts())).toEqual([]) // 50 m blocks: no ground fits
  })
  it('a pick claims its block for the later passes', () => {
    const o = lopts(); const c = pickClinic(grid, districts, [], o)!; expect(o.claimed.has(c.block.id)).toBe(true)
    const s = pickSupermarkets(grid, districts, o); expect(s.some((x) => x.block.id === c.block.id)).toBe(false); for (const x of s) expect(o.claimed.has(x.block.id)).toBe(true)
  })
})

describe('parks', () => {
  const opts = () => lopts()
  it('park count by district size and sparseness', () => { expect([[11.9, false], [12, false], [40, false], [12, true], [40, true]].map(([h, s]) => parkCount(h as number, s as boolean))).toEqual([0, 1, 2, 2, 3]) })
  it('parks: whole blocks, 300 m apart, nearest the district centroid', () => {
    const o = opts(), ps = pickParks(grid, districts, () => 'dense', o)
    expect(ps.length).toBeGreaterThan(0)
    for (const x of ps) { expect(x.kind).toBe('park'); expect(Math.abs(ringArea(o.fit(x.block)!.pieces[0]))).toBeGreaterThanOrEqual(6000); expect(o.claimed.has(x.block.id)).toBe(true) }
    for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) expect(dist(ringCentroid(ps[i].block.footprint), ringCentroid(ps[j].block.footprint))).toBeGreaterThanOrEqual(300)
    for (const d of districts.filter((x) => ['residential', 'slum', 'entertainment'].includes(x.zone))) {
      const mine = ps.filter((x) => x.block.districtId === d.id); expect(mine.length).toBe(parkCount(Math.abs(ringArea(d.poly)) / 10000, false))
      const near = Math.min(...grid.filter((b) => b.districtId === d.id).map((b) => dist(ringCentroid(b.footprint), d.labelAt)))
      expect(dist(ringCentroid(mine[0].block.footprint), d.labelAt)).toBeCloseTo(near, 6)
    }
  })
  it('a claimed block is never a park, sparse districts get one more', () => {
    const o = opts(), first = pickParks(grid, districts, () => 'dense', opts()), taken = new Set(first.map((x) => x.block.id))
    for (const id of taken) o.claimed.add(id)
    for (const x of pickParks(grid, districts, () => 'dense', o)) expect(taken.has(x.block.id)).toBe(false)
    expect(pickParks(grid, districts, () => 'sparse', opts()).length).toBeGreaterThan(first.length)
  })
  it('no eligible block gives no park', () => { expect(pickParks(tinyBlocks, districts, () => 'dense', opts())).toEqual([]) })
})

describe('parks: zones', () => {
  const centred = (zone: ZoneType): District[] => districts.map((d) => (d.zone === zone ? { ...d, labelAt: { x: 2000, y: 2000 } } : d))
  const inZone = (ps: ReturnType<typeof pickParks>, ds: District[], zone: ZoneType) => ps.filter((x) => ds.find((d) => d.id === x.block.districtId)!.zone === zone)
  it('industrial and docks never get a park, a corp district only at the sector centre', () => {
    const away = districts.map((d) => (d.zone === 'corp' ? { ...d, labelAt: { x: 0, y: 0 } } : d)), far = pickParks(grid, away, () => 'dense', lopts())
    for (const z of ['industrial', 'docks'] as ZoneType[]) expect(inZone(far, away, z)).toEqual([])
    expect(inZone(pickParks(grid, centred('industrial'), () => 'dense', lopts()), centred('industrial'), 'industrial')).toEqual([])
    expect(inZone(far, away, 'corp').length).toBe(0)
    expect(inZone(pickParks(grid, centred('corp'), () => 'dense', lopts()), centred('corp'), 'corp').length).toBeGreaterThan(0)
  })
})
