import { describe, expect, it } from 'vitest'
import { FULL } from '../../test/sector.mjs'
import * as clip from '../clip'
import { bboxOf, pointInRings, ringArea, segmentsIntersect, type Pt } from '../geometry'
import * as trig from '../math'
import { hashSeed, mulberry32 } from '../rng'
import { buildDrainage } from './drainage'
import { buildElevation } from './elevation'
import { buildLakes, refineIsland, refineLake } from './lakes'
import { q, resample, shape } from './metrics'
import { buildReaches } from './reach'
import type { LakeProgramme, MetroWaterParams } from './types'

const params = (s: number): MetroWaterParams => ({ sea: s % 4 === 0, inflows: (s % 4) as 0 | 1 | 2 | 3, lakeBias: 0.5, islandBias: 0.3 })
const seeds = Array.from({ length: FULL ? 100 : 28 }, (_, i) => i + 1)
const med = (a: number[]) => q(a, 0.5)
const cv = (a: number[]) => { const m = a.reduce((x, y) => x + y, 0) / a.length; return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / a.length) / m }
const NATURAL = (p: LakeProgramme) => p !== 'quarry'

/** rms deviation of the normalised radius from 1 around the moment ellipse of the 10 m resampled outline (0 = a perfect ellipse) */
function ellipseResidual(ring: Pt[]): number {
  const r = resample([...ring, ring[0]], 10), n = r.length
  const mx = r.reduce((s, p) => s + p.x, 0) / n, my = r.reduce((s, p) => s + p.y, 0) / n
  let sxx = 0, syy = 0, sxy = 0
  for (const p of r) { sxx += (p.x - mx) ** 2; syy += (p.y - my) ** 2; sxy += (p.x - mx) * (p.y - my) }
  sxx /= n; syy /= n; sxy /= n
  const th = 0.5 * trig.atan2(2 * sxy, sxx - syy), c = trig.cos(th), s = trig.sin(th)
  let l1 = 0, l2 = 0
  for (const p of r) { const u = (p.x - mx) * c + (p.y - my) * s, v = -(p.x - mx) * s + (p.y - my) * c; l1 += u * u; l2 += v * v }
  const a = Math.sqrt(2 * l1 / n), b = Math.sqrt(2 * l2 / n)
  let res = 0
  for (const p of r) { const u = (p.x - mx) * c + (p.y - my) * s, v = -(p.x - mx) * s + (p.y - my) * c; res += (Math.sqrt((u / a) ** 2 + (v / b) ** 2) - 1) ** 2 }
  return Math.sqrt(res / n)
}

function simple(r: Pt[]): boolean {
  const n = r.length
  for (let i = 0; i < n; i++) {
    const a = r[i], b = r[(i + 1) % n], x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x), y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y)
    for (let j = i + 2; j < n; j++) {
      const c = r[j], e = r[(j + 1) % n]
      if ((i === 0 && j === n - 1) || Math.max(c.x, e.x) < x0 || Math.min(c.x, e.x) > x1 || Math.max(c.y, e.y) < y0 || Math.min(c.y, e.y) > y1) continue
      if (segmentsIntersect(a, b, c, e)) return false
    }
  }
  return true
}

const survey = (() => {
  let cached: ReturnType<typeof run> | null = null
  function run() {
    const out = {
      determinism: false, programmes: new Map<string, number>(), lakes: [] as { prog: LakeProgramme; ha: number; sdi: number; conv: number; star: number; ell: number }[],
      badOutlet: 0, notSimple: 0, areaOut: 0, dupIds: 0, islandsOutside: 0, damNotStraight: 0, dams: 0, quarryRefined: 0, badLinks: 0, overlaps: 0, islands: 0,
      windows: [] as { count: number; largest: number }[],
    }
    for (const s of seeds) {
      const p = params(s), d = buildDrainage(s, p, buildElevation(s, p)), rs = buildReaches(s, d), { lakes, islands } = buildLakes(s, p, d, rs)
      if (s === seeds[0]) out.determinism = JSON.stringify(buildLakes(s, p, d, rs)) === JSON.stringify({ lakes, islands })
      const ids = new Set<string>(), rid = new Set(rs.map(r => r.id))
      for (const l of lakes) {
        if (ids.has(l.id)) out.dupIds++
        ids.add(l.id)
        out.programmes.set(l.programme, (out.programmes.get(l.programme) ?? 0) + 1)
        const ring = refineLake(l, s, 8), m = shape(ring)
        if ((l.programme === 'oxbow' || l.programme === 'quarry') ? false : l.outlet === null) out.badOutlet++
        if ((l.outlet !== null && !rid.has(l.outlet)) || l.inlets.some(i => !rid.has(i))) out.badLinks++
        if (!simple(ring)) out.notSimple++
        const ha = Math.abs(ringArea(l.ring)) / 1e4
        if (l.programme !== 'oxbow' && (ha < 0.5 * 0.95 || ha > 60 * 1.05)) out.areaOut++
        if (l.programme === 'quarry' && ring.length !== l.ring.length) out.quarryRefined++
        if (l.straight) {
          out.dams++
          const n = l.ring.length
          if (!l.straight.every(i => ring.some(p => p.x === l.ring[i].x && p.y === l.ring[i].y) && ring.some(p => p.x === l.ring[(i + 1) % n].x && p.y === l.ring[(i + 1) % n].y) && ring[ring.findIndex(p => p.x === l.ring[i].x && p.y === l.ring[i].y) + 1].x === l.ring[(i + 1) % n].x)) out.damNotStraight++
        }
        out.lakes.push({ prog: l.programme, ha: m.areaM2 / 1e4, sdi: m.sdi, conv: m.convexity, star: m.star, ell: ellipseResidual(ring) })
      }
      const draws = lakes.map(l => refineLake(l, s, 8))
      for (let i = 0; i < lakes.length; i++) for (let j = i + 1; j < lakes.length; j++) {
        const a = bboxOf(draws[i]), b = bboxOf(draws[j])
        if (a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
          && clip.intersection([draws[i].map(p => [p.x, p.y] as [number, number])], [draws[j].map(p => [p.x, p.y] as [number, number])]).some(poly => Math.abs(ringArea(poly[0].map(([x, y]) => ({ x, y })))) > 1)) out.overlaps++
      }
      const byId = new Map(lakes.map(l => [l.id, l]))
      for (const i of islands) {
        out.islands++
        const lake = byId.get(i.in)
        if (!lake || !i.ring.every(pt => pointInRings(pt, [refineLake(lake, s, 8)])) || !simple(refineIsland(i, s, 8))) out.islandsOutside++
      }
      // T13: one 4 km window per seed, around a seeded lake, nudged by up to 1.5 km (as a window search would land)
      if (out.windows.length < 20 && lakes.length) {
        const rng = mulberry32(hashSeed(s, 'win')), c = lakes[rng.int(0, lakes.length - 1)], bc = bboxOf(c.ring)
        const x0 = bc.x + bc.w / 2 + (rng.next() * 2 - 1) * 1500 - 2000, y0 = bc.y + bc.h / 2 + (rng.next() * 2 - 1) * 1500 - 2000
        const inside = lakes.filter(l => { const b = bboxOf(l.ring); return b.x < x0 + 4000 && b.x + b.w > x0 && b.y < y0 + 4000 && b.y + b.h > y0 })
        out.windows.push({ count: inside.length, largest: Math.max(0, ...inside.map(l => Math.abs(ringArea(l.ring)))) })
      }
    }
    return out
  }
  return () => (cached ??= run())
})()

describe('buildLakes', () => {
  it('deterministic; ids unique; links point at real reaches; every non-oxbow/quarry lake has an outlet (T14)', () => {
    const v = survey()
    expect(v.determinism).toBe(true); expect(v.dupIds).toBe(0); expect(v.badLinks).toBe(0); expect(v.badOutlet).toBe(0)
    expect(v.lakes.length).toBeGreaterThan(20)
  })

  it('outlines are simple at 8 m; natural areas are 0.5-60 ha; quarries are not refined; dam edges stay straight', () => {
    const v = survey()
    expect(v.notSimple).toBe(0); expect(v.areaOut).toBe(0); expect(v.quarryRefined).toBe(0); expect(v.damNotStraight).toBe(0)
  })

  it('no two lakes overlap by more than 1 m2 (8 m outlines)', () => { expect(survey().overlaps).toBe(0) })

  it('islands lie inside their lake, simple', () => { expect(survey().islands).toBeGreaterThan(0); expect(survey().islandsOutside).toBe(0) })

  it('T10 shoreline development: 2-10 ha median >= 1.35, 10-60 ha median >= 1.5, each >= 1.2', () => {
    const l = survey().lakes.filter(x => NATURAL(x.prog)), a = l.filter(x => x.ha >= 2 && x.ha < 10).map(x => x.sdi), b = l.filter(x => x.ha >= 10).map(x => x.sdi)
    expect(a.length).toBeGreaterThan(3); expect(b.length).toBeGreaterThan(3)
    expect(med(a)).toBeGreaterThanOrEqual(1.35); expect(med(b)).toBeGreaterThanOrEqual(1.5)
    expect(Math.min(...l.map(x => x.sdi))).toBeGreaterThanOrEqual(1.2)
  })

  it('T11 convexity: median <= 0.80', () => { expect(med(survey().lakes.filter(x => NATURAL(x.prog)).map(x => x.conv))).toBeLessThanOrEqual(0.8) })

  it('T12 star <= 0.9 for at least half the lakes; none within 3 % of an ellipse', () => {
    const l = survey().lakes
    expect(l.filter(x => x.star <= 0.9).length).toBeGreaterThanOrEqual(l.length / 2)
    expect(Math.min(...l.map(x => x.ell))).toBeGreaterThanOrEqual(0.03)
  })

  it('T13 variety over 20 windows: lake count CV >= 0.5, largest-area CV >= 0.8', () => {
    const w = survey().windows
    expect(w.length).toBe(20)
    expect(cv(w.map(x => x.count))).toBeGreaterThanOrEqual(0.5); expect(cv(w.map(x => x.largest))).toBeGreaterThanOrEqual(0.8)
  })

  it.skipIf(!FULL)('every programme appears in seeds 1..100', () => {
    const m = survey().programmes
    for (const p of ['valley', 'reservoir', 'quarry', 'oxbow', 'pond-chain', 'island-lake']) expect(m.get(p) ?? 0).toBeGreaterThan(0)
  })

  it('every programme appears in the fast seeds too (oxbows are synthesised, so 6 of 6)', () => {
    if (FULL) return
    const m = survey().programmes
    for (const p of ['valley', 'reservoir', 'quarry', 'oxbow', 'pond-chain', 'island-lake']) expect(m.get(p) ?? 0).toBeGreaterThan(0)
  })
})
