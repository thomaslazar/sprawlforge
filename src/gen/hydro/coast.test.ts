import { describe, expect, it } from 'vitest'

import * as clip from '../clip'
import { bboxOf, pointInRings, polylineLength, ringArea, segmentsIntersect, type Pt } from '../geometry'
import * as trig from '../math'
import { mulberry32 } from '../rng'
import { buildHydrography, waterIn } from './index'
import { buildCoast, cutWedges, isWedge, refineStretch } from './coast'
import { buildDrainage } from './drainage'
import { buildElevation } from './elevation'
import { buildLakes, refineIsland, refineLake } from './lakes'
import { q } from './metrics'
import { buildReaches } from './reach'
import { METRO_SIZE, type MetroWaterParams } from './types'

const hyp = (a: Pt, b: Pt) => trig.hypot(a.x - b.x, a.y - b.y)
const params = (s: number, islandBias = 0.3): MetroWaterParams => ({ sea: true, inflows: (s % 4) as 0 | 1 | 2 | 3, lakeBias: 0.5, islandBias })
const seeds = Array.from({ length: 6 }, (_, i) => i + 1)
const apart = (a: Pt[], b: Pt[]) => { const x = bboxOf(a), y = bboxOf(b); return x.x > y.x + y.w || y.x > x.x + x.w || x.y > y.y + y.h || y.y > x.y + x.h }
const onBorder = (p: Pt) => p.x < 1 || p.y < 1 || p.x > METRO_SIZE - 1 || p.y > METRO_SIZE - 1

const cache = new Map<string, ReturnType<typeof run>>()
function run(seed: number, islandBias = 0.3) {
  const p = params(seed, islandBias), e = buildElevation(seed, p), d = buildDrainage(seed, p, e), rs = buildReaches(seed, d), { lakes } = buildLakes(seed, p, d, rs)
  return { p, e, d, rs, lakes, out: buildCoast(seed, p, e, d, rs, lakes) }
}
const get = (seed: number, bias = 0.3) => { const k = `${seed}/${bias}`; if (!cache.has(k)) cache.set(k, run(seed, bias)); return cache.get(k)! }

/** runs of stretches that join end to start, each refined and concatenated */
function runs(seed: number, downToM = 10): Pt[][] {
  const { out } = get(seed), res: Pt[][] = []
  for (const s of out.coast) {
    const r = refineStretch(s, seed, downToM), last = res.at(-1)
    if (last && last.at(-1)!.x === r[0].x && last.at(-1)!.y === r[0].y) last.push(...r.slice(1)); else res.push(r)
  }
  return res
}

/** brute-force-with-buckets: true when two non-adjacent segments of the polyline cross */
function selfCrosses(l: Pt[], closed = false): boolean {
  const cs = 100, grid = new Map<number, number[]>()
  for (let i = 0; i + 1 < l.length; i++) {
    const a = l[i], b = l[i + 1], seen = new Set<number>()
    for (let gx = Math.floor(Math.min(a.x, b.x) / cs); gx <= Math.floor(Math.max(a.x, b.x) / cs); gx++) for (let gy = Math.floor(Math.min(a.y, b.y) / cs); gy <= Math.floor(Math.max(a.y, b.y) / cs); gy++) {
      const k = gx * 100003 + gy, bucket = grid.get(k)
      if (!bucket) { grid.set(k, [i]); continue }
      for (const j of bucket) { if (seen.has(j) || j >= i - 1 || (closed && j === 0 && i === l.length - 2)) continue; seen.add(j); if (segmentsIntersect(a, b, l[j], l[j + 1])) return true }
      bucket.push(i)
    }
  }
  return false
}

describe('coast', () => {
  it('is empty without sea and deterministic with it', () => {
    const p = { ...params(1), sea: false }, e = buildElevation(1, p), d = buildDrainage(1, p, e)
    expect(buildCoast(1, p, e, d, buildReaches(1, d))).toEqual({ coast: [], islands: [], estuaryReachIds: [], estuaries: [] })
    const g = get(1)
    expect(JSON.stringify(buildCoast(1, g.p, g.e, g.d, g.rs, g.lakes))).toBe(JSON.stringify(g.out))
  })

  it('is continuous: stretches are 1-3 km, share end points, and any break lies on the metro border', () => {
    for (const s of seeds) {
      const { out } = get(s)
      expect(out.coast.length).toBeGreaterThan(5)
      out.coast.forEach((c, i) => {
        expect(c.id).toBe('C' + i)
        expect(['beach', 'rock', 'cliff', 'marsh']).toContain(c.type)
        const len = polylineLength(c.line)
        if (out.coast.length > 1) expect(len).toBeGreaterThan(900)
        if (i + 1 < out.coast.length) {
          const n = out.coast[i + 1].line[0], e = c.line.at(-1)!
          if (n.x !== e.x || n.y !== e.y) { expect(onBorder(e)).toBe(true); expect(onBorder(n)).toBe(true) }
        }
      })
      const lens = out.coast.map(c => polylineLength(c.line))
      expect(q(lens, 0.5)).toBeLessThan(3200)
      expect(Math.max(...lens)).toBeLessThan(4200) // the last piece of a line absorbs a short remainder
    }
  })

  it('refines with its ends fixed, coarse levels kept', () => {
    const c = get(4).out.coast[3], fine = refineStretch(c, 4, 10), coarse = refineStretch(c, 4, 40), key = new Set(fine.map(p => `${p.x},${p.y}`))
    expect(fine[0]).toEqual(c.line[0]); expect(fine.at(-1)).toEqual(c.line.at(-1))
    expect(coarse.every(p => key.has(`${p.x},${p.y}`))).toBe(true)
    expect(fine.length).toBeGreaterThan(coarse.length)
  })

  it('does not cross itself at 50 m', () => {
    for (const s of seeds) for (const r of runs(s, 50)) expect(selfCrosses(r), `seed ${s}`).toBe(false)
  })

  it('contour islands are land: the cells inside the ring are above sea level', () => {
    let n = 0
    for (const s of seeds) {
      const { out, d } = get(s)
      for (const isl of out.islands.filter(i => !/[sc]\d+$/.test(i.id))) { // not the seeded skerries (s) and sound-chain islands (c)
        let sum = 0, k = 0
        for (let c = 0; c < d.filled.length; c++) if (pointInRings({ x: (c % 128 + 0.5) * 250, y: (Math.floor(c / 128) + 0.5) * 250 }, [isl.ring])) { sum += d.filled[c]; k++ }
        if (k) { expect(sum / k, `seed ${s} ${isl.id}`).toBeGreaterThan(0); n++ }
      }
    }
    expect(n).toBeGreaterThan(0)
  })

  it('islands: unique ids, simple, disjoint from each other, the coast and the lakes; more with islandBias', () => {
    let total = 0
    for (const s of seeds) {
      const { out, lakes } = get(s), coastRuns = runs(s), ids = new Set(out.islands.map(i => i.id)), rings = out.islands.map(i => refineIsland(i, s, 10))
      expect(ids.size).toBe(out.islands.length)
      rings.forEach((a, i) => {
        total++
        expect(Math.abs(ringArea(a)), out.islands[i].id).toBeGreaterThan(1000)
        { const c = refineIsland(out.islands[i], s, 20); expect(selfCrosses([...c, c[0]], true), `seed ${s} ${out.islands[i].id}`).toBe(false) } // 20 m, like the coast: finer loops are left to the polygon union
        for (let j = i + 1; j < rings.length; j++) {
          if (apart(a, rings[j])) continue
          const x = clip.intersection([a.map(p => [p.x, p.y] as [number, number])], [rings[j].map(p => [p.x, p.y] as [number, number])])
          expect(x.length, `${out.islands[i].id} x ${out.islands[j].id}`).toBe(0)
        }
        for (const l of lakes) { const w = refineLake(l, s, 10); if (!apart(a, w)) expect(clip.intersection([a.map(p => [p.x, p.y] as [number, number])], [w.map(p => [p.x, p.y] as [number, number])]).length).toBe(0) }
        const box = bboxOf(a)
        const meets = coastRuns.some(r => r.some((c, k) => k + 1 < r.length && c.x > box.x - 20 && c.x < box.x + box.w + 20 && c.y > box.y - 20 && c.y < box.y + box.h + 20
          && a.some((u, m) => segmentsIntersect(u, a[(m + 1) % a.length], c, r[k + 1]))))
        expect(meets, `seed ${s} ${out.islands[i].id} meets the coast`).toBe(false)
      })
    }
    expect(total).toBeGreaterThan(5)
    const few = seeds.reduce((n, s) => n + get(s, 0).out.islands.length, 0), many = seeds.reduce((n, s) => n + get(s, 1).out.islands.length, 0)
    expect(many).toBeGreaterThan(few)
  })
})

describe('cutWedges', () => {
  it('leaves no V notch (land or sea side) on random jagged lines, however many it has to cut, and keeps the ends', () => {
    const r = mulberry32(19)
    for (let t = 0; t < 300; t++) {
      const n = 3 + Math.floor(r.next() * 40), line: Pt[] = Array.from({ length: n }, (_, i) => ({ x: i * 100 + r.next() * 400 - 200, y: r.next() * 600 }))
      const out = cutWedges(line)
      expect(out[0]).toEqual(line[0]); expect(out.at(-1)).toEqual(line.at(-1))
      for (let i = 1; i + 1 < out.length; i++) expect(isWedge(out[i - 1], out[i], out[i + 1]), `line ${t} vertex ${i}`).toBe(false)
    }
  })
})

describe('bay types and coast programmes (spec 9.1, 9.4; user 2026-12-10)', () => {
  const BAY = (_seed: number): MetroWaterParams => ({ sea: true, inflows: 0, lakeBias: 0.15, islandBias: 0.1, cove: 2000 })
  /** seeds 1..N whose bay tag cuts this inlet type: 2 in the fast tier, all in the full tier */
  const seedsOf = (type: string, last = 40): number[] => {
    const out: number[] = []
    for (let s = 1; s <= last && out.length < 2; s++) if (buildElevation(s, BAY(s)).bayType === type) out.push(s)
    return out
  }

  it('the harbour is a vector rectangle: right angles, the same ring is its water and its basin shore (fix round 2)', () => {
    for (const s of seedsOf('harbour')) {
      const h = buildHydrography(s, BAY(s)), b = h.basins.find(x => x.id === 'harbour')
      expect(b, `seed ${s}`).toBeDefined()
      const r = b!.ring
      expect(r.length).toBe(4)
      for (let i = 0; i < 4; i++) {
        const a = r[i], c = r[(i + 1) % 4], d = r[(i + 2) % 4]
        expect(Math.abs((c.x - a.x) * (d.x - c.x) + (c.y - a.y) * (d.y - c.y)), `seed ${s} corner ${i}`).toBeLessThan(1e-3 * hyp(a, c) * hyp(c, d))
      }
      const bb = bboxOf(r), T = waterIn(h, { x: bb.x - 300, y: bb.y - 300, w: bb.w + 600, h: bb.h + 600 }, 5)
      expect(T.shores.some(x => x.type === 'basin' && x.bodyId === 'harbour'), `seed ${s}: basin walls`).toBe(true)
    }
  })

})
