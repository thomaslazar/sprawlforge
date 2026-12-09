import { describe, expect, it } from 'vitest'
import { FULL } from '../../test/sector.mjs'
import { polylineLength, type Pt } from '../geometry'
import * as trig from '../math'
import { buildDrainage } from './drainage'
import { buildElevation } from './elevation'
import { meanderWavelength, minBendRadius, q, selfApproach, sinuosity, slope } from './metrics'
import { buildReaches, cutOffs } from './reach'
import type { MetroWaterParams, Reach } from './types'

const params = (s: number): MetroWaterParams => ({ sea: s % 2 === 0, inflows: (s % 4) as 0 | 1 | 2 | 3, lakeBias: 0.3, islandBias: 0.3 })
const seeds = FULL ? Array.from({ length: 100 }, (_, i) => i + 1) : [1, 3, 5]
const hyp = (a: Pt, b: Pt) => trig.hypot(a.x - b.x, a.y - b.y)
const med = (a: number[]) => q(a, 0.5)

/** largest heading change between a station and any later station within 5 W along the line */
function worstReversal(c: Pt[], W: number): number {
  const head = (i: number) => trig.atan2(c[i + 1].y - c[i].y, c[i + 1].x - c[i].x)
  let worst = 0
  for (let i = 0; i + 2 < c.length; i += 4) {
    let arc = 0
    for (let j = i + 1; j + 1 < c.length && arc < 5 * W; j++) {
      arc += hyp(c[j - 1], c[j])
      let dh = Math.abs(head(j) - head(i)); if (dh > Math.PI) dh = 2 * Math.PI - dh
      worst = Math.max(worst, dh)
    }
  }
  return worst
}

// One pass over the seeds; each metro is measured and dropped (100 metros of centre lines would not fit in memory).
const survey = (() => {
  let cached: ReturnType<typeof run> | null = null
  function run() {
    const out = {
      determinism: false, programmes: new Set<string>(), idsAndEnds: 0, longSteps: 0, asLineWrong: 0, widthDrops: 0,
      width: [] as { A: number; W: number }[],
      lowland: [] as { long: boolean; chordW: number; S: number; lam: number; R: number; rev: number; near: number; W: number }[],
      confined: [] as number[],
    }
    for (const s of seeds) {
      const p = params(s), e = buildElevation(s, p), d = buildDrainage(s, p, e), rs = buildReaches(s, d), at = new Map(d.nodes.map(n => [n.id, n.at]))
      if (s === seeds[0]) out.determinism = JSON.stringify(buildReaches(s, d)) === JSON.stringify(rs)
      const byFrom = new Map<string, Reach[]>()
      rs.forEach((r, i) => {
        if (r.id !== d.edges[i].id || r.widthM.length !== r.centre.length || JSON.stringify(r.centre[0]) !== JSON.stringify(at.get(r.from)) || JSON.stringify(r.centre.at(-1)) !== JSON.stringify(at.get(r.to))) out.idsAndEnds++
        if (r.asLine ? Math.max(...r.widthM) >= 8 * 1.36 : Math.max(...r.widthM) < 8 * 0.79) out.asLineWrong++ // asLine is by the base width; the apex factor is at most 1.35, the crossover at least 0.8
        for (let k = 1; k < r.centre.length; k++) if (hyp(r.centre[k - 1], r.centre[k]) > Math.max(26, 1.6 * r.widthM[k])) out.longSteps++ // a cut-off joins stations up to 1.5 W apart, hence 1.6 W
        out.programmes.add(r.programme)
        ;(byFrom.get(r.from) ?? byFrom.set(r.from, []).get(r.from)!).push(r)
        const W = med(r.widthM), L = polylineLength(r.centre)
        out.width.push({ A: r.catchmentKm2, W })
        if (r.programme === 'confined-valley') out.confined.push(sinuosity(r.centre))
        if (r.programme === 'lowland-meander') {
          out.lowland.push({
            long: L >= 2000, chordW: hyp(r.centre[0], r.centre.at(-1)!) / W, S: sinuosity(r.centre), lam: meanderWavelength(r.centre) / W, W,
            R: minBendRadius(r.centre) / W, rev: worstReversal(r.centre, W), near: selfApproach(r.centre, 6 * W) / W,
          })
        }
      })
      for (const up of rs) for (const dn of byFrom.get(up.to) ?? []) if (dn.widthM[0] < 0.7 * up.widthM.at(-1)!) out.widthDrops++
    }
    return out
  }
  return () => (cached ??= run())
})()

describe('buildReaches', () => {
  it('one reach per edge, centre and width aligned, endpoints are the node positions, asLine matches width', () => {
    const v = survey()
    expect(v.idsAndEnds).toBe(0); expect(v.asLineWrong).toBe(0)
  })

  it('stations are at most 25 m apart (1.6 W across a cut-off), no jumps', () => { expect(survey().longSteps).toBe(0) })

  it('is deterministic and uses several programmes', () => {
    const v = survey()
    expect(v.determinism).toBe(true)
    expect(v.programmes.size).toBeGreaterThanOrEqual(3)
    expect(v.programmes.has('canalised')).toBe(false)
  })

  it('T3 lowland sinuosity: median 1.4-2.2, each >= 1.25', () => {
    const s = survey().lowland.filter(x => x.long).map(x => x.S) // the brief scopes only T3 to >= 2 km
    expect(s.length).toBeGreaterThan(5)
    expect(med(s)).toBeGreaterThan(1.4); expect(med(s)).toBeLessThan(2.2); expect(Math.min(...s)).toBeGreaterThanOrEqual(1.25)
  })

  it('T3b confined sinuosity: median 1.05-1.3', () => {
    const s = survey().confined
    expect(s.length).toBeGreaterThan(5)
    expect(med(s)).toBeGreaterThan(1.05); expect(med(s)).toBeLessThan(1.3); expect(Math.max(...s)).toBeLessThan(1.4)
  })

  it('T4 wavelength / width: median 9-15, each 6-20', () => {
    // Gate: chord >= 10 W. Measured on seeds 1-15 (126 lowland reaches; nominal wavelength is 13-16 W): up to chord 6.6 W
    // meanderWavelength is NaN (< 2 bends); at 7.2-9.5 W it is chord-limited (4.8-6.3 W, never above the chord, one partial wave);
    // from 10.2 W up it is a real wavelength (6.8-14 W).
    const v = survey().lowland.filter(x => x.chordW >= 10).map(x => x.lam).filter(Number.isFinite)
    expect(v.length).toBeGreaterThan(5)
    expect(med(v)).toBeGreaterThan(9); expect(med(v)).toBeLessThan(15); expect(Math.min(...v)).toBeGreaterThan(6); expect(Math.max(...v)).toBeLessThan(20)
  })

  it('T5 bend radius / width: median 2-3.5, each >= 1.5; no 120 degree reversal within 5 W', () => {
    const l = survey().lowland, v = l.map(x => x.R)
    expect(l.length).toBeGreaterThan(5)
    expect(med(v)).toBeGreaterThan(2); expect(med(v)).toBeLessThan(3.5); expect(Math.min(...v)).toBeGreaterThanOrEqual(1.5)
    expect(Math.max(...l.map(x => x.rev))).toBeLessThan((120 * Math.PI) / 180)
  })

  it('T6 self-approach of stations > 6 W apart is >= 1.5 W', () => {
    expect(Math.min(...survey().lowland.map(x => x.near))).toBeGreaterThanOrEqual(1.5)
  })

  it('T7 width ~ catchment^b with b 0.3-0.5; no downstream drop over 30 %', () => {
    const w = survey().width, b = slope(w.map(x => Math.log(x.A)), w.map(x => Math.log(x.W)))
    expect(b).toBeGreaterThan(0.3); expect(b).toBeLessThan(0.5)
    expect(survey().widthDrops).toBe(0)
  })

  it('cut-off removes a loop whose stations come within 1.5 W, and returns it as an oxbow', () => {
    // out along y=0 and straight back along y=10 (W = 10: 10 m apart < 1.5 W, far more than 6 W along the line)
    const line: Pt[] = []
    for (let x = 0; x <= 200; x += 5) line.push({ x, y: 0 })
    for (let x = 195; x >= 0; x -= 5) line.push({ x, y: 10 })
    const { centre, oxbows } = cutOffs(line, line.map(() => 10))
    expect(oxbows.length).toBeGreaterThan(0)
    expect(centre.length).toBeLessThan(line.length)
    expect(centre[0]).toEqual(line[0]); expect(centre.at(-1)).toEqual(line.at(-1))
  })
})
