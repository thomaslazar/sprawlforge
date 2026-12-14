import { describe, expect, it } from 'vitest'
import { FULL } from '../../test/sector.mjs'
import * as clip from '../clip'
import { hashSeed, mulberry32 } from '../rng'
import { reachPolygon } from './banks'
import { bodiesIn, buildHydrography, lastBuildMs, riverKey } from './index'
import { refineIsland, refineLake } from './lakes'
import { q } from './metrics'
import { waterParamsFor } from './tags'
import { METRO_SIZE, type MetroWaterParams } from './types'

const params = (s: number): MetroWaterParams => ({ sea: s % 2 === 0, inflows: ((s % 3) + 1) as 1 | 2 | 3, lakeBias: 0.5, islandBias: 0.3 })
const area = (m: clip.MultiPolygon) => m.reduce((t, p) => t + p.reduce((a, r, i) => a + (i ? -1 : 1) * Math.abs(r.slice(1).reduce((s, [x, y], k) => s + r[k][0] * y - x * r[k][1], 0) / 2), 0), 0)
const rect = (x: number, y: number, s: number) => ({ x, y, w: s, h: s })
const cv = (a: number[]) => { const m = a.reduce((x, y) => x + y, 0) / a.length; return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / a.length) / m }
const strip = ({ character: _c, ...h }: ReturnType<typeof buildHydrography>) => h

describe('buildHydrography', () => {
  it('T25: deterministic and within budget', () => {
    const a = buildHydrography(2, params(2)), pts = Array.from({ length: 20 }, (_, i) => ({ x: i * 1500, y: i * 900 }))
    const times: number[] = [], stages: Record<string, number>[] = [], runs = FULL ? 5 : 1
    for (let k = 0; k < runs; k++) {
      for (let s = 11; s < 15; s++) buildHydrography(s, params(s)) // push seed 2 out of the LRU
      const t = performance.now(); buildHydrography(2, params(2)); times.push(performance.now() - t); stages.push({ ...lastBuildMs })
    }
    const b = buildHydrography(2, params(2))
    expect(b).not.toBe(a)
    expect(strip(b)).toEqual(strip(a))
    expect(pts.map(b.character)).toEqual(pts.map(a.character))
    const breakdown = JSON.stringify(Object.fromEntries(Object.keys(stages[0]).map(k => [k, +q(stages.map(s => s[k]), 0.5).toFixed(1)])))
    if (FULL) expect(q(times, 0.5), `median build ms, stages: ${breakdown}`).toBeLessThan((globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.CI ? 300 : 150)
  })
  it.skipIf(!FULL)('T25: lakes-tag params with sea stay within budget', () => {
    const lp = (s: number) => waterParamsFor({ landform: 'coastal', river: true, lakes: true, islands: false }, s), times: number[] = [], stages: Record<string, number>[] = []
    for (let k = 0; k < 5; k++) {
      for (let s = 31; s < 35; s++) buildHydrography(s, lp(s))
      const t = performance.now(); buildHydrography(30, lp(30)); times.push(performance.now() - t); stages.push({ ...lastBuildMs })
    }
    const breakdown = JSON.stringify(Object.fromEntries(Object.keys(stages[0]).map(k => [k, +q(stages.map(s => s[k]), 0.5).toFixed(1)])))
    expect(q(times, 0.5), `median build ms, stages: ${breakdown}`).toBeLessThan((globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.CI ? 300 : 150)
  })
  it('is memoised', () => { expect(buildHydrography(4, params(4))).toBe(buildHydrography(4, params(4))) })
})

describe('riverKey', () => {
  it('a river keeps one name along its main stem; a tributary has its own', () => {
    let checked = 0
    for (const s of FULL ? [2, 3, 4, 5, 6, 7] : [2, 3, 4]) {
      const h = buildHydrography(s, params(s))
      for (const r of h.reaches) {
        const into = h.reaches.filter(x => x.to === r.to).sort((a, b) => b.catchmentKm2 - a.catchmentKm2 || (a.id < b.id ? -1 : 1)), out = h.reaches.find(x => x.from === r.to)
        if (into.length < 2 || !out) continue
        expect(riverKey(h, into[0].id), `${s} main`).toBe(riverKey(h, out.id))
        for (const t of into.slice(1)) expect(riverKey(h, t.id), `${s} tributary`).toBe(t.id)
        for (const t of into.slice(1)) expect(riverKey(h, t.id)).not.toBe(riverKey(h, out.id))
        checked++
      }
    }
    expect(checked).toBeGreaterThan(0)
  })
})

describe('bodiesIn', () => {
  const seeds = FULL ? [2, 3, 4, 5, 6, 7] : [2]
  it('bodies are disjoint, named stably, and window independent', () => {
    for (const s of seeds) {
      const h = buildHydrography(s, params(s)), rects = FULL ? [rect(4000, 4000, 4000), rect(12000, 10000, 4000), rect(20000, 20000, 4000)] : [rect(12000, 10000, 2000)]
      for (const r of rects) {
        const bs = bodiesIn(h, r, 10)
        for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) expect(area(clip.intersection(bs[i].poly, bs[j].poly))).toBeLessThan(1)
        expect(bodiesIn(h, r, 10).map(b => b.name)).toEqual(bs.map(b => b.name))
      }
      const big = rect(10000, 8000, 5000), small = rect(12000, 10000, 2000), ov = [[[12000, 10000], [14000, 10000], [14000, 12000], [12000, 12000], [12000, 10000]]] as clip.Polygon
      const clipped = (rr: typeof big) => {
        const by = new Map<string, clip.Polygon[]>()
        for (const b of bodiesIn(h, rr, 10)) { const m = clip.intersection(b.poly, ov); if (m.length) by.set(b.id, [...(by.get(b.id) ?? []), ...m]) }
        return by
      }
      const A = clipped(big), B = clipped(small)
      for (const [id, m] of B) { expect(A.has(id)).toBe(true); expect(area(clip.difference(m, ...A.get(id)!))).toBeLessThan(5); expect(area(clip.difference(A.get(id)!, ...m))).toBeLessThan(5) }
      expect(A.size).toBe(B.size)
    }
  })
  it.skipIf(!FULL)('the 32 km bodies cover the union of the features', () => {
    const s = 3, h = buildHydrography(s, params(s)), bs = bodiesIn(h, rect(0, 0, METRO_SIZE), 50)
    expect(h.coast.length).toBe(0)
    const raw: clip.Polygon[] = h.reaches.filter(r => !r.asLine).map(r => reachPolygon(r, 50))
    for (const l of h.lakes) raw.push(...clip.difference([refineLake(l, s, 50).map((p): [number, number] => [p.x, p.y])], ...h.islands.filter(i => i.in === l.id).map(i => [refineIsland(i, s, 50).map((p): [number, number] => [p.x, p.y])])))
    const want = area(clip.union(raw[0], ...raw.slice(1))), got = area(bs.map(b => b.poly))
    expect(Math.abs(got - want) / want).toBeLessThan(0.01)
  })
  it.skipIf(!FULL)('sea covers the sea side of the coast', () => {
    const h = buildHydrography(2, params(2)), all = bodiesIn(h, rect(0, 0, METRO_SIZE), 100), sea = all.filter(b => b.kind === 'sea')
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) expect(area(clip.intersection(all[i].poly, all[j].poly))).toBeLessThan(1)
    expect(sea.length).toBeGreaterThan(0)
    const a = area(sea.map(b => b.poly)) / METRO_SIZE ** 2
    expect(a).toBeGreaterThan(0.02); expect(a).toBeLessThan(0.7)
    // coast side: a point 300 m off every coast stretch midpoint on its left (sea) side is in the sea body, on its right (land) side is not
    const side = (s: typeof h.coast[number], k: number) => {
      const l = s.line, m = l[l.length >> 1], u = l[Math.min(l.length - 1, (l.length >> 1) + 1)], v = l[(l.length >> 1) - 1 < 0 ? 0 : (l.length >> 1) - 1], d = Math.hypot(u.x - v.x, u.y - v.y) || 1
      return [m.x - (u.y - v.y) / d * 300 * k, m.y + (u.x - v.x) / d * 300 * k] as [number, number]
    }
    const inSea = (pt: [number, number]) => sea.some(b => clip.intersection(b.poly, [[[pt[0] - 1, pt[1] - 1], [pt[0] + 1, pt[1] - 1], [pt[0] + 1, pt[1] + 1], [pt[0] - 1, pt[1] + 1], [pt[0] - 1, pt[1] - 1]]]).length > 0)
    const probes = h.coast.filter(c => c.line.length > 2 && !h.basins.some(b => b.id === c.id + 'b')).slice(0, 12)
    const onSea = probes.filter(c => inSea(side(c, 1))).length, onLand = probes.filter(c => inSea(side(c, -1))).length
    expect(onSea, `sea side hits of ${probes.length}`).toBeGreaterThanOrEqual(probes.length * 0.9)
    expect(onLand, `land side hits of ${probes.length}`).toBeLessThanOrEqual(probes.length * 0.1)
  })
  it.skipIf(!FULL)('T13: lake count and largest-lake area vary between lake-bearing windows', () => {
    const counts: number[] = [], largest: number[] = []
    for (let k = 0; k < 20; k++) {
      const s = 100 + k, h = buildHydrography(s, waterParamsFor({ landform: 'inland', river: true, lakes: true, islands: false }, s)), r = mulberry32(hashSeed(s, 'win'))
      for (let t = 0; t < 60; t++) {
        const win = rect(2000 + r.next() * 24000, 2000 + r.next() * 24000, 4000), c = { x: win.x + 2000, y: win.y + 2000 }
        const ls = bodiesIn(h, win, 40).filter(b => b.kind === 'lake')
        if (!ls.length || ls.some(b => clip.intersection(b.poly, [[[c.x - 1, c.y - 1], [c.x + 1, c.y - 1], [c.x + 1, c.y + 1], [c.x - 1, c.y + 1], [c.x - 1, c.y - 1]]]).length)) continue
        counts.push(new Set(ls.map(b => b.id)).size); largest.push(Math.max(...ls.map(b => area([b.poly])))); break
      }
    }
    const msg = `windows ${counts.length}, counts ${counts.join(',')}, count cv ${cv(counts).toFixed(2)}, area cv ${cv(largest).toFixed(2)}`
    expect(counts.length, msg).toBe(20)
    expect(cv(counts), msg).toBeGreaterThanOrEqual(0.5)
    expect(cv(largest), msg).toBeGreaterThanOrEqual(0.8)
  })
})
