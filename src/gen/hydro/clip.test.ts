import { describe, expect, it } from 'vitest'
import { FULL } from '../../test/sector.mjs'
import type { Polygon } from '../clip'
import { ringArea, type Pt, type Rect } from '../geometry'
import { buildHydrography, sectorWater, waterIn } from './index'
import { outsideConvex } from './clip'
import { meanderStream } from './streams'
import type { MetroWaterParams } from './types'
import type { ResolvedTerrain } from './tags'
import type { Terrain } from '../types'

const params = (s: number): MetroWaterParams => ({ sea: s % 2 === 0, inflows: ((s % 3) + 1) as 1 | 2 | 3, lakeBias: 0.5, islandBias: 0.3 })
const res: ResolvedTerrain = { landform: 'coastal', river: true, lakes: true, islands: false }
const seeds = FULL ? Array.from({ length: 20 }, (_, i) => i + 2) : [2, 3]
const a2 = (p: Polygon) => Math.abs(ringArea(p[0].map(([x, y]) => ({ x, y })))) - p.slice(1).reduce((s, r) => s + Math.abs(ringArea(r.map(([x, y]) => ({ x, y })))), 0)
const area = (m: Polygon[]) => m.reduce((s, p) => s + a2(p), 0)
// a rect with water on this seed: the metro's reaches and coast are near the middle, so scan a few spots
const spots = [[12000, 10000], [4000, 4000], [20000, 20000], [8000, 20000], [24000, 6000], [0, 14000]]
const wetRect = (s: number, size: number, pad = 0): Rect | null => {
  const h = buildHydrography(s, params(s))
  for (const [x, y] of spots) if (sectorWater(h, { x, y, w: size, h: size }, pad, res).water.length) return { x, y, w: size, h: size }
  return null
}
/** a size-m rect centred on a shore vertex of the first spot that has one */
const shoreRect = (s: number, size: number): Rect | null => {
  const h = buildHydrography(s, params(s))
  for (const [x, y] of spots) {
    const sh = sectorWater(h, { x, y, w: 4000, h: 4000 }, 0, res).shores!.find(l => l.line.length > 4)
    if (sh) { const p = sh.line[sh.line.length >> 1]; return { x: x + p.x - size / 2, y: y + p.y - size / 2, w: size, h: size } }
  }
  return null
}

/** y of the water boundary's crossings of the vertical line x = ex (local), merged intervals, per body id */
function edgeCrossings(t: Terrain, ex: number, oy: number) {
  const by = new Map<string, number[]>()
  for (const b of t.bodies!) for (const ring of b.poly) for (let i = 0; i + 1 < ring.length; i++) {
    const [p, q] = [ring[i], ring[i + 1]]
    if (Math.abs(p[0] - ex) < 1e-6 && Math.abs(q[0] - ex) < 1e-6) by.set(b.id, [...(by.get(b.id) ?? []), p[1] + oy, q[1] + oy])
  }
  return by
}
const mergeEnds = (ys: number[]) => {
  const iv: [number, number][] = []
  for (let i = 0; i < ys.length; i += 2) iv.push([Math.min(ys[i], ys[i + 1]), Math.max(ys[i], ys[i + 1])])
  iv.sort((a, b) => a[0] - b[0])
  const out: [number, number][] = []
  for (const v of iv) { const l = out.at(-1); if (l && v[0] <= l[1] + 0.002) l[1] = Math.max(l[1], v[1]); else out.push([...v]) }
  // a piece the edge cuts off under 1 m2 is dropped on its own side by design (seed 4 sea: a shore vertex 0.37 m past the edge, a 1.6 m interval), so a boundary interval under 2 m is no witness
  return out.filter(([a, b]) => b - a >= 2).flat()
}

describe('sectorWater', () => {
  it('T1: adjacent rects agree on the shared edge', () => {
    let checked = 0
    for (const s of seeds.slice(0, FULL ? 20 : 2)) {
      const h = buildHydrography(s, params(s))
      for (const [x, y] of spots.slice(0, FULL ? 6 : 2)) {
        const A = sectorWater(h, { x, y, w: 4000, h: 4000 }, 0, res), B = sectorWater(h, { x: x + 4000, y, w: 4000, h: 4000 }, 0, res)
        const ea = edgeCrossings(A, 4000, y), eb = edgeCrossings(B, 0, y)
        expect([...ea.keys()].sort()).toEqual([...eb.keys()].sort())
        for (const [id, ys] of ea) {
          const m = mergeEnds(ys), n = mergeEnds(eb.get(id)!)
          expect(m.length, `seed ${s} ${id}`).toBe(n.length)
          m.forEach((v, i) => expect(Math.abs(v - n[i])).toBeLessThan(0.001))
          checked++
        }
      }
    }
    expect(checked).toBeGreaterThan(0)
  })

  it('T2: a reach clipped by a 2 km and a 6 km rect is identical inside the 2 km one', () => {
    let checked = 0
    for (const s of seeds) {
      const h = buildHydrography(s, params(s)), small: Rect = { x: 12000, y: 10000, w: 2000, h: 2000 }, big: Rect = { x: 10000, y: 8000, w: 6000, h: 6000 }
      const A = sectorWater(h, small, 0, res), B = sectorWater(h, big, 0, res)
      for (const r of [...A.reaches!, ...A.streams!]) {
        const m = [...B.reaches!, ...B.streams!].filter(o => o.id === r.id).flatMap(o => o.centre.map((p, i) => ({ p: { x: p.x - 2000, y: p.y - 2000 }, w: o.widthM[i] })))
        for (let i = 0; i < r.centre.length; i++) {
          if ([0, 2000].some(e => Math.abs(r.centre[i].x - e) < 1e-6 || Math.abs(r.centre[i].y - e) < 1e-6)) continue // a cut point lies on the rect edge
          const hit = m.find(o => Math.abs(o.p.x - r.centre[i].x) < 1e-6 && Math.abs(o.p.y - r.centre[i].y) < 1e-6)
          expect(hit, `seed ${s} ${r.id}`).toBeDefined()
          expect(Math.abs(hit!.w - r.widthM[i])).toBeLessThan(1e-6)
        }
        checked++
      }
    }
    expect(checked).toBeGreaterThan(0)
  })

  it('T2b: waterIn at 1 m stays within 3 m of the sector shoreline', () => {
    let checked = 0
    const d2 = (p: Pt, a: Pt, b: Pt) => { const dx = b.x - a.x, dy = b.y - a.y, L = dx * dx + dy * dy, t = L ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L)) : 0; return (p.x - a.x - t * dx) ** 2 + (p.y - a.y - t * dy) ** 2 }
    const dist = (p: Pt, lines: Pt[][]) => Math.sqrt(Math.min(...lines.flatMap(l => l.slice(1).map((q, i) => d2(p, l[i], q)))))
    for (const s of seeds.slice(0, FULL ? 10 : 2)) {
      const r = shoreRect(s, 300)
      if (!r) continue
      const h = buildHydrography(s, params(s)), A = sectorWater(h, r, 0, res), B = waterIn(h, r, 1)
      // every body boundary, seams included: where a river grazes a pond, the water-land edge differs by more than the pond does between 10 m and 1 m (the intersection of near-parallel edges amplifies it)
      const toLines = (t: Terrain) => t.bodies!.flatMap(b => b.poly.map(ring => ring.map(([x, y]) => ({ x, y }))))
      const la = toLines(A), lb = toLines(B)
      if (!la.length || !lb.length) continue
      const worst = Math.max(...lb.flat().map(p => dist(p, la)), ...la.flat().map(p => dist(p, lb)))
      expect(worst, `seed ${s}`).toBeLessThanOrEqual(3)
      checked++
    }
    expect(checked).toBeGreaterThan(0)
  }, 120_000)

  it('does not throw at the metro edge and keeps water inside it', () => {
    for (const s of seeds) {
      const h = buildHydrography(s, params(s)), r = { x: 31000, y: 12000, w: 2000, h: 2000 }
      const t = sectorWater(h, r, 200, res), x0 = r.x - 200
      for (const poly of t.water) for (const ring of poly) for (const [x] of ring) expect(x).toBeLessThanOrEqual(32000 - x0 + 1e-6)
    }
  })

  it('has no ring under 1 m2 or under 3 points, and water + land is the rect', () => {
    for (const s of seeds) {
      const h = buildHydrography(s, params(s)), r = { x: 12000, y: 10000, w: 2000, h: 2000 }, t = sectorWater(h, r, 200, res)
      for (const m of [t.water, t.land, t.bodies!.map(b => b.poly)]) for (const poly of m) { expect(a2(poly)).toBeGreaterThanOrEqual(1); for (const ring of poly) expect(ring.length).toBeGreaterThanOrEqual(4) }
      expect(Math.abs(area(t.water) + area(t.land) - 2400 * 2400)).toBeLessThan(1)
    }
  })

  it('shore lines never depend on the rect: coast shore C9.1 in the neighbour, ends agree on the shared edge (seed 4)', () => {
    const h = buildHydrography(4, params(4)), ends = (t: Terrain, ex: number) => t.shores!.flatMap(l => [l.line[0], l.line.at(-1)!].filter(p => Math.abs(p.x - ex) < 1e-6).map(p => ({ y: p.y, type: l.type, body: l.bodyId })))
    let checked = 0
    for (const [x, y] of spots.slice(0, FULL ? 6 : 2)) {
      const A = sectorWater(h, { x, y, w: 4000, h: 4000 }, 0, res), B = sectorWater(h, { x: x + 4000, y, w: 4000, h: 4000 }, 0, res)
      if (x === 4000 && y === 4000) for (const T of [A, B]) expect(T.shores!.some(l => l.id === 'C9.1')).toBe(true) // the refined line reaches the right rect, the coarse one does not
      // a sliver the edge cuts off is dropped on its own side by design (see mergeEnds): ends within 3 m of a neighbour on the same side are no witness
      const solo = (e: ReturnType<typeof ends>) => e.filter((p, i) => e.every((q, j) => i === j || Math.abs(q.y - p.y) > 3)), eb = solo(ends(B, 0))
      for (const p of solo(ends(A, 4000))) {
        checked++
        const q = eb.find(q => Math.abs(q.y - p.y) < 0.01)
        expect(q, `shore end at y=${p.y}`).toBeDefined()
        expect([q!.type, q!.body]).toEqual([p.type, p.body])
      }
    }
    expect(checked).toBeGreaterThan(0)
  })

  it('a rect outside the metro is all land', () => {
    const h = buildHydrography(2, params(2)), t = sectorWater(h, { x: 33000, y: 5000, w: 1000, h: 1000 }, 200, res)
    expect(t.water).toEqual([]); expect(t.bodies).toEqual([])
    expect(Math.abs(area(t.land) - 1400 * 1400)).toBeLessThan(1)
  })

  it('every dock basin has its land walls as basin shore slices, the three sides that are not open to the sea', () => {
    const p: MetroWaterParams = { sea: true, inflows: 1, lakeBias: 0.5, islandBias: 0.3 }, h = buildHydrography(1, p), b = h.basins[0], c = b.ring[0]
    expect(b).toBeDefined()
    const t = waterIn(h, { x: c.x - 600, y: c.y - 600, w: 1200, h: 1200 }, 10), own = t.shores.filter(x => x.type === 'basin' && x.bodyId === b.id)
    expect(own.length).toBeGreaterThan(0)
    expect(own.reduce((n, x) => n + x.line.length - 1, 0)).toBeGreaterThanOrEqual(3)
  })

  it('shores lie on water-land edges only', () => {
    let checked = 0
    for (const s of seeds.slice(0, FULL ? 10 : 2)) {
      const h = buildHydrography(s, params(s)), r = shoreRect(s, 1500)
      if (!r) continue
      const t = sectorWater(h, r, 0, res), segs = t.land.flatMap(p => p.flatMap(ring => ring.slice(1).map((q, i) => [ring[i], q])))
      for (const sh of t.shores!) for (let i = 0; i + 1 < sh.line.length; i += 3) {
        const mx = (sh.line[i].x + sh.line[i + 1].x) / 2, my = (sh.line[i].y + sh.line[i + 1].y) / 2
        const d = Math.min(...segs.map(([a, b]) => { const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy, u = L ? Math.max(0, Math.min(1, ((mx - a[0]) * dx + (my - a[1]) * dy) / L)) : 0; return Math.sqrt((mx - a[0] - u * dx) ** 2 + (my - a[1] - u * dy) ** 2) }))
        expect(d, `seed ${s} ${sh.id}`).toBeLessThanOrEqual(1)
        checked++
      }
    }
    expect(checked).toBeGreaterThan(0)
  })

  it('stays within the 30 ms budget (warm)', () => {
    const s = 2, h = buildHydrography(s, params(s)), r = wetRect(s, 4000, 200) ?? { x: 12000, y: 10000, w: 4000, h: 4000 }
    const t0 = performance.now(); sectorWater(h, r, 200, res); const cold = performance.now() - t0
    const warm = Array.from({ length: 5 }, () => { const t = performance.now(); sectorWater(h, r, 200, res); return performance.now() - t }).sort((a, b) => a - b)[2]
    console.info(`sectorWater cold ${cold.toFixed(0)} ms, warm median ${warm.toFixed(0)} ms`)
    expect(warm).toBeLessThan((globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.CI ? 60 : 30)
  })
})

describe('outsideConvex', () => {
  const rect = [{ x: 100, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 50 }, { x: 100, y: 50 }]
  it('cuts a coast line exactly on the walls of a basin rectangle, either winding', () => {
    const line = [{ x: 0, y: 10 }, { x: 150, y: 10 }, { x: 300, y: 10 }]
    for (const r of [rect, [...rect].reverse()]) {
      const parts = outsideConvex(line, r)
      expect(parts.map(p => [p[0], p.at(-1)!])).toEqual([[{ x: 0, y: 10 }, { x: 100, y: 10 }], [{ x: 200, y: 10 }, { x: 300, y: 10 }]])
    }
  })
  it('keeps a line that never enters, and drops one that is wholly inside', () => {
    expect(outsideConvex([{ x: 0, y: 80 }, { x: 300, y: 80 }], rect)).toHaveLength(1)
    expect(outsideConvex([{ x: 120, y: 10 }, { x: 180, y: 20 }], rect)).toEqual([])
  })
})

describe('streams are window independent', () => {
  it('a window the meander swings into (but the grid course misses) still gets the stream', () => {
    const h0 = buildHydrography(2, params(2)), proto = h0.reaches.find(q => q.asLine) ?? h0.reaches[0]
    // a straight grid course: its box is a hairline, so every swing of the meander lies outside it
    const centre = Array.from({ length: 60 }, (_, i) => ({ x: 6000 + i * 25, y: 6000 }))
    const r = { ...proto, id: 'RZ', asLine: true, centre, widthM: centre.map(() => 6), banks: [] }
    const h = { ...h0, reaches: [r], estuaries: [] }
    const m = meanderStream(r.id, h.metroSeed, centre), at = m.reduce((b, p, i) => (Math.abs(p.y - 6000) > Math.abs(m[b].y - 6000) ? i : b), 0)
    expect(Math.abs(m[at].y - 6000)).toBeGreaterThan(20)
    const rect = { x: m[at].x - 5, y: m[at].y - 5, w: 10, h: 10 }
    expect(waterIn(h, rect).streams?.some(q => q.id === 'RZ')).toBe(true)
  })
})
