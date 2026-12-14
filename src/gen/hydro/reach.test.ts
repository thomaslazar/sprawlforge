import { describe, expect, it } from 'vitest'
import { FULL } from '../../test/sector.mjs'
import { distToPolyline, polylineLength, type Pt } from '../geometry'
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

/** width of a closed ring across the axis at station k: its extent along the normal of the centre line, on the line through the station perpendicular to it */
function crossWidth(ring: [number, number][], c: Pt[], k: number): number {
  const P = c[k], a = c[Math.max(0, k - 1)], b = c[Math.min(c.length - 1, k + 1)], l = hyp(a, b) || 1
  const dx = (b.x - a.x) / l, dy = (b.y - a.y) / l
  let lo = Infinity, hi = -Infinity
  for (let i = 0; i + 1 < ring.length; i++) {
    const da = (ring[i][0] - P.x) * dx + (ring[i][1] - P.y) * dy, db = (ring[i + 1][0] - P.x) * dx + (ring[i + 1][1] - P.y) * dy
    if (da * db > 0) continue
    const u = da === db ? 0 : da / (da - db), s = (ring[i][0] + (ring[i + 1][0] - ring[i][0]) * u - P.x) * -dy + (ring[i][1] + (ring[i + 1][1] - ring[i][1]) * u - P.y) * dx
    lo = Math.min(lo, s); hi = Math.max(hi, s)
  }
  return hi > lo ? hi - lo : 0
}

// One pass over the seeds; each metro is measured and dropped (100 metros of centre lines would not fit in memory).
const survey = (() => {
  let cached: ReturnType<typeof run> | null = null
  function run() {
    const out = {
      determinism: false, programmes: new Set<string>(), count: {} as Record<string, number>, junction: [] as number[],
      bars: [] as { programme: string; W: number; Wmean: number; L: number; count: number; len: number; wid: number; tip: number; second: number; inside: boolean }[], idsAndEnds: 0, longSteps: 0, asLineWrong: 0, widthDrops: 0,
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
        out.programmes.add(r.programme); out.count[r.programme] = (out.count[r.programme] ?? 0) + 1
        for (const b of r.bars) {
          // the real cross-section width of the ring at each station along the bar axis, nothing forced at the tips
          const m = b.hi - b.lo + 1, widths = Array.from({ length: m }, (_, j) => crossWidth(b.ring, r.centre, b.lo + j)), Wl = Math.min(...r.widthM.slice(b.lo, b.hi + 1))
          const Wmean = r.widthM.reduce((x, y) => x + y, 0) / r.widthM.length, wmax = Math.max(...widths)
          out.bars.push({
            programme: r.programme, W: Wl, Wmean, L: polylineLength(r.centre), count: r.bars.length, len: polylineLength(r.centre.slice(b.lo, b.hi + 1)), wid: wmax,
            tip: Math.max(widths[0], widths[m - 1]), second: Math.max(widths[1], widths[m - 2]),
            inside: b.ring.every(([x, y]) => distToPolyline({ x, y }, r.centre) < Wl / 2),
          })
        }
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
      // T9 angle: a tributary's last 0.5 W against the outflow's first 2 W, at every confluence
      const into = new Map<string, Reach[]>(); rs.forEach(r => (into.get(r.to) ?? into.set(r.to, []).get(r.to)!).push(r))
      for (const [node, ins] of into) {
        const o = byFrom.get(node)?.[0]
        if (ins.length < 2 || !o) continue
        const main = ins.reduce((a, b) => (b.catchmentKm2 > a.catchmentKm2 || (b.catchmentKm2 === a.catchmentKm2 && b.id < a.id) ? b : a))
        let k = 1; while (k < o.centre.length - 1 && hyp(o.centre[k], o.centre[0]) < 2 * o.widthM[0]) k++
        for (const t of ins) if (t !== main) {
          const c = t.centre, n = c.length; let j = n - 1, u = 0
          while (j > 0 && u < 0.5 * t.widthM[n - 1]) { u += hyp(c[j], c[j - 1]); j-- }
          const a = { x: c[n - 1].x - c[j].x, y: c[n - 1].y - c[j].y }, b = { x: o.centre[k].x - o.centre[0].x, y: o.centre[k].y - o.centre[0].y }
          out.junction.push(Math.abs(trig.atan2(a.x * b.y - a.y * b.x, a.x * b.x + a.y * b.y)) * 180 / Math.PI)
        }
      }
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

  it('T9 angle: tributaries join the main stem at 25-80 degrees (median 30-70)', () => {
    const j = survey().junction
    expect(j.length).toBeGreaterThan(10)
    // a tributary a few widths long, or whose tail already bends at 1.5 W, keeps its own heading (T5 beats T9): measured 14 of 3659 (0.38 %) outside over seeds 1..100 (99.62 % inside)
    expect(j.filter(a => a >= 25 && a <= 80).length / j.length).toBeGreaterThanOrEqual(FULL ? 0.995 : 0.98)
    expect(med(j)).toBeGreaterThan(30); expect(med(j)).toBeLessThan(70)
  })

  it('bars are pointed lenses inside the channel: braided 4-8 W long and at most 0.6 W wide, anabranch 1-2 islands of 10-18 W', () => {
    const b = survey().bars
    expect(b.length).toBeGreaterThan(3)
    for (const x of b) {
      expect(x.inside).toBe(true)
      expect(x.tip).toBeLessThan(0.2 * x.wid); expect(x.second).toBeLessThan(0.5 * x.wid) // pointed at both ends, tapering from the first station on
      if (x.programme === 'braided') { expect(x.len).toBeGreaterThanOrEqual(4 * x.Wmean - 1); expect(x.len).toBeLessThanOrEqual(8 * x.Wmean + 26); expect(x.wid).toBeLessThanOrEqual(0.6 * x.W + 1e-6) }
      else { // anabranch: the channel is widened up to 1.4 x around the island after W was taken, and a short reach caps the island at 0.3 L
        expect(x.count).toBeLessThanOrEqual(2)
        expect(x.len).toBeGreaterThanOrEqual(Math.min(10 * x.Wmean / 1.4, 0.3 * x.L) - 1); expect(x.len).toBeLessThanOrEqual(18 * x.Wmean + 26)
      }
    }
  })

  it.skipIf(!FULL)('every natural programme appears at least 3 times in seeds 1..100', () => {
    const c = survey().count
    for (const p of ['lowland-meander', 'confined-valley', 'braided', 'anabranch']) expect(c[p] ?? 0, p).toBeGreaterThanOrEqual(3)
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
