import { describe, expect, it } from 'vitest'
import { intersection } from '../clip'
import { distToPolyline, pointInRings, ringArea, ringCentroid, type Pt } from '../geometry'
import { mulberry32 } from '../rng'
import { REF, sector } from '../../test/sector.mjs'
import { inWater } from './bridges'
import { cutFacesByParks, parkRegions, carveParkBlocks, trimStreetsInParks } from './parkregions'
import type { District, SectorParams, Terrain } from '../types'

const sq = (x: number, y: number, s: number): Pt[] => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }]
const terrain = (water: Pt[] = []): Terrain => ({ landform: 'inland', river: false, lakes: false, islands: false, metroSeed: 1, water: water.length ? [[water.map((p) => [p.x, p.y] as [number, number])]] : [], land: [], bodies: [], reaches: [], shores: [], streams: [] })
const district = (poly: Pt[]): District => ({ id: 'D01', zone: 'residential', poly, labelAt: poly[0], name: '', flags: {} } as unknown as District)
const params = { seed: 5, size: 2 } as SectorParams
const run = (t: Terrain, seed = 1) => parkRegions(params, t, [district(sq(0, 0, 2400))], [], mulberry32(seed))
const area = (p: Pt[]) => Math.abs(ringArea(p))
const R = (p: Pt[]) => [...p.map((q) => [q.x, q.y] as [number, number]), [p[0].x, p[0].y] as [number, number]]

describe('parkRegions', () => {
  it('is deterministic per seed', () => expect(run(terrain())).toEqual(run(terrain())))
  it('puts regions on land, apart from each other', () => {
    const wet = sq(900, 900, 600), rs = run(terrain(wet))
    expect(rs.length).toBeGreaterThan(0)
    for (const r of rs) expect(r.ring.some((p) => inWater(terrain(wet), p))).toBe(false)
    for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) expect(intersection([R(rs[i].ring)], [R(rs[j].ring)])).toEqual([])
  })
  it('keeps clear of the highway', () => {
    const hw = { id: 'H1', class: 'highway', points: [{ x: 0, y: 1200 }, { x: 2400, y: 1200 }], width: 32, name: null } as never
    for (const r of parkRegions(params, terrain(), [district(sq(0, 0, 2400))], [], mulberry32(3), hw)) expect(r.ring.every((p) => Math.abs(p.y - 1200) > 20)).toBe(true)
  })
})

describe('greenery and curated parks', () => {
  const corp = (poly: Pt[]): District => ({ ...district(poly), zone: 'corp' })
  const total = (p: SectorParams, ds: District[]) => [1, 2, 3, 4, 5, 6].reduce((s, seed) => s + parkRegions({ ...p, seed }, terrain(), ds, [], mulberry32(seed)).reduce((a, r) => a + area(r.ring), 0), 0)
  it('a leafy sector has more park than a barren one', () => {
    const ds = [district(sq(0, 0, 2400))]
    expect(total({ ...params, greenery: 0.85 }, ds)).toBeGreaterThan(total({ ...params, greenery: 0.15 }, ds))
  })
  it('a corp-dominated sector gives each corporate district one or two curated parks and no others', () => {
    const ds = [corp(sq(0, 0, 1000)), corp(sq(1200, 0, 1000))]
    for (const seed of [1, 2, 3, 4]) {
      const rs = parkRegions({ ...params, seed, corpDominance: 0.9 }, terrain(), ds, [], mulberry32(seed))
      expect(rs.every((r) => r.curated)).toBe(true)
      for (const d of ds) { const n = rs.filter((r) => pointInRings(ringCentroid(r.ring), [d.poly])).length; expect(n).toBeGreaterThanOrEqual(1); expect(n).toBeLessThanOrEqual(2) }
    }
  })
  it('does not throw without a residential district', () => {
    expect(() => parkRegions({ ...params, corpDominance: 0.9 }, terrain(), [corp(sq(0, 0, 1000))], [], mulberry32(1))).not.toThrow()
    expect(() => parkRegions({ ...params, corpDominance: 0.9 }, terrain(), [], [], mulberry32(1))).not.toThrow()
  })
})

describe('shore strips', () => {
  // a river band across the map; its north bank is open from x 200 to 1200 and a quay from 1200 to 2200
  const quay = [{ x: 1200, y: 1000 }, { x: 2200, y: 1000 }]
  const river: Terrain = { ...terrain(), water: [[[[0, 1000], [2400, 1000], [2400, 1100], [0, 1100]]]], bodies: [{ id: 'W', kind: 'river', poly: [], name: '' }], shores: [
    { id: 's1', bodyId: 'W', type: 'riprap', line: [{ x: 200, y: 1000 }, { x: 1200, y: 1000 }] },
    { id: 's2', bodyId: 'W', type: 'quay', line: quay },
  ] }
  // a district under 3 ha along the open bank: it holds no park of its own, so every region here is a shore strip
  const bank = district([{ x: 200, y: 985 }, { x: 1200, y: 985 }, { x: 1200, y: 1010 }, { x: 200, y: 1010 }])
  const all = [1, 2, 3, 4, 5, 6].flatMap((seed) => parkRegions({ ...params, seed }, river, [bank], [], mulberry32(seed)))
  it('lays strips along an open bank', () => expect(all.filter((r) => r.ring.some((p) => Math.abs(p.y - 1000) < 60 && p.x < 1200)).length).toBeGreaterThan(0))
  it('keeps every region off the quay and off the water', () => {
    for (const r of all) for (const p of r.ring) { expect(distToPolyline(p, quay)).toBeGreaterThan(10); expect(inWater(river, p)).toBe(false) }
  })
})

describe('cutFacesByParks', () => {
  const face = { poly: sq(0, 0, 400), footprint: sq(0, 0, 400) }
  const blob = (cx: number, cy: number, r: number): Pt[] => Array.from({ length: 12 }, (_, k) => ({ x: cx + r * (1 + 0.2 * Math.sin(3 * k)) * Math.cos((k * Math.PI) / 6), y: cy + r * Math.sin((k * Math.PI) / 6) }))
  it('cuts a region over a face edge into a park part and a remainder that cover the face', () => {
    const out = cutFacesByParks([face], [{ id: 'PK1', ring: blob(400, 200, 120), size: 'pocket' }], () => false)
    expect(out.some((f) => f.park)).toBe(true)
    expect(out.some((f) => !f.park)).toBe(true)
    expect(out.reduce((t, f) => t + area(f.footprint), 0)).toBeCloseTo(area(face.footprint), 0)
  })
  it('keeps one ring for the remainder when the region lies wholly inside the face', () => {
    const out = cutFacesByParks([face], [{ id: 'PK1', ring: blob(200, 200, 60), size: 'pocket' }], () => false)
    expect(out.filter((f) => !f.park)).toHaveLength(1)
    expect(out.reduce((t, f) => t + area(f.footprint), 0)).toBeCloseTo(area(face.footprint), 0)
    for (const f of out.filter((x) => !x.park)) expect(pointInRings({ x: 200, y: 200 }, [f.footprint])).toBe(false)
  })
  it('leaves a face it is told to skip, and one the region barely touches', () => {
    const r = { id: 'PK1', ring: blob(200, 200, 60), size: 'pocket' as const }
    expect(cutFacesByParks([face], [r], () => true)).toEqual([face])
    expect(cutFacesByParks([face], [{ ...r, ring: blob(405, 200, 4) }], () => false)).toEqual([face])
  })
  it('turns a face the region nearly covers into one park block', () => {
    const out = cutFacesByParks([face], [{ id: 'PK1', ring: sq(-20, -20, 436), size: 'city' }], () => false)
    expect(out.map((f) => !!f.park)).toEqual([true])
  })
})

describe('trimStreetsInParks', () => {
  const block = sq(100, 100, 200)
  const st = (points: Pt[]) => ({ class: 'street', points })
  it('cuts a dead end back to the block edge', () => {
    const [r] = trimStreetsInParks([st([{ x: 0, y: 200 }, { x: 250, y: 200 }])], [block])
    const end = r.points[r.points.length - 1]
    expect(end.x).toBeGreaterThan(95)
    expect(end.x).toBeLessThan(110)
  })
  it('keeps a street on the block edge and one outside, drops one wholly inside', () => {
    const edge = st([{ x: 0, y: 103 }, { x: 400, y: 103 }]), out = st([{ x: 0, y: 50 }, { x: 400, y: 50 }])
    expect(trimStreetsInParks([edge, out], [block])).toEqual([edge, out])
    expect(trimStreetsInParks([st([{ x: 150, y: 200 }, { x: 250, y: 200 }])], [block])).toEqual([])
  })
})

describe('carveParkBlocks', () => {
  const blk = (style: string) => ({ style, poly: sq(100, 100, 200), footprint: sq(100, 100, 200) })
  // a street whose line runs 8 m inside the block's bottom edge
  const st = { class: 'street', width: 9, points: [{ x: 0, y: 108 }, { x: 400, y: 108 }] }
  it('cuts a street corridor out of a park block, leaves other blocks and clear streets alone', () => {
    const [p] = carveParkBlocks([blk('park')], [st])
    expect(Math.min(...p.footprint.map((q) => q.y))).toBeGreaterThan(108 + 4.5)
    const other = blk('rows')
    expect(carveParkBlocks([other], [st])[0]).toBe(other)
    const far = { ...st, points: [{ x: 0, y: 50 }, { x: 400, y: 50 }] }, whole = blk('park')
    expect(carveParkBlocks([whole], [far])[0]).toBe(whole)
  })
})

describe('park blocks on the REF maps', () => {
  it('park blocks exist, and some are no rectangle', () => {
    let parks = 0, shaped = 0
    for (const p of Object.values(REF)) for (const b of sector(p).blocks) if (b.style === 'park') { parks++; if (b.footprint.length > 6) shaped++ }
    expect(parks).toBeGreaterThan(0)
    expect(shaped).toBeGreaterThan(0)
  }, 300_000)
})
