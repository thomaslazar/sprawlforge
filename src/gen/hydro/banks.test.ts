import { describe, expect, it } from 'vitest'
import { FULL } from '../../test/sector.mjs'
import { pointInRings, ringArea } from '../geometry'
import * as trig from '../math'
import { reachPolygon, reachWater } from './banks'
import { buildDrainage } from './drainage'
import { buildElevation } from './elevation'
import { buildReaches } from './reach'
import type { MetroWaterParams, Reach } from './types'

const params = (s: number): MetroWaterParams => ({ sea: s % 2 === 0, inflows: (s % 4) as 0 | 1 | 2 | 3, lakeBias: 0.3, islandBias: 0.3 })
const reaches = (s: number): Reach[] => { const p = params(s), d = buildDrainage(s, p, buildElevation(s, p)); return buildReaches(s, d) }

/** width of the outer ring across the centre line at station i: nearest crossing each side of the normal */
function across(poly: [number, number][][], r: Reach, i: number): number {
  const a = r.centre[i - 1], b = r.centre[i + 1], c = r.centre[i], len = trig.hypot(b.x - a.x, b.y - a.y)
  const nx = -(b.y - a.y) / len, ny = (b.x - a.x) / len
  let lo = -Infinity, hi = Infinity
  const ring = poly[0]
  for (let k = 0; k + 1 < ring.length; k++) {
    const [px, py] = ring[k], [qx, qy] = ring[k + 1]
    const sp = (px - c.x) * ny - (py - c.y) * nx, sq = (qx - c.x) * ny - (qy - c.y) * nx // signed distance off the normal line
    if (sp * sq > 0) continue
    const u = sp === sq ? 0 : sp / (sp - sq), t = (px + (qx - px) * u - c.x) * nx + (py + (qy - py) * u - c.y) * ny
    if (t < 0) lo = Math.max(lo, t); else hi = Math.min(hi, t)
  }
  return hi - lo
}

describe('reachPolygon', () => {
  const rs = reaches(1).filter(r => !r.asLine)
  const widest = rs.reduce((m, r) => (Math.max(...r.widthM) > Math.max(...m.widthM) ? r : m))
  it('T8: drawn width is 0.9-1.1 x widthM at every station', () => {
    const bad: string[] = []
    for (const r of FULL ? rs : [widest]) {
      const poly = reachPolygon(r, 10)
      for (let i = 2; i < r.centre.length - 2; i++) {
        const k = across(poly, r, i) / r.widthM[i]
        if (k < 0.9 || k > 1.1) bad.push(`${r.id}@${i}: ${k.toFixed(2)}`)
      }
    }
    expect(bad).toEqual([])
  })
  it('is one polygon with positive area, deterministic', () => {
    const p = reachPolygon(widest, 10)
    expect(Math.abs(ringArea(p[0].map(([x, y]) => ({ x, y }))))).toBeGreaterThan(0)
    expect(reachPolygon(widest, 10)).toEqual(p)
  })
  it('every seed-1 reach is one polygon with a closed outer ring at 10 m (never throws)', () => {
    if (!FULL) return
    for (const r of rs) expect(reachPolygon(r, 10)[0].length, r.id).toBeGreaterThanOrEqual(4)
  })
  it('a station range builds only that window', () => {
    const r = widest, n = r.centre.length, part = reachPolygon(r, 10, { from: 5, to: 15 })
    expect(part.length).toBeGreaterThan(0)
    expect(Math.min(...part[0].map(p => p[0]))).toBeGreaterThan(Math.min(...r.centre.map(p => p.x)) - 1)
    expect(reachPolygon(r, 10, { from: 3, to: 3 })).toEqual([])
    expect(n).toBeGreaterThan(15)
  })
  it('a 2-station window and a straight reach keep every station', () => {
    const line = (n: number, step: number) => ({ id: 'Rs', centre: Array.from({ length: n }, (_, i) => ({ x: 100 + i * step, y: 50 })), widthM: Array(n).fill(20) }) as unknown as Reach
    const two = line(5, 20), poly = reachPolygon(two, 10, { from: 1, to: 2 }), xs = poly[0].map(p => p[0])
    expect(Math.min(...xs)).toBeCloseTo(120 - 10, 0); expect(Math.max(...xs)).toBeCloseTo(140 + 10, 0)
    expect(across(poly, { ...two, centre: [two.centre[1], { x: 130, y: 50 }, two.centre[2]] } as Reach, 1)).toBeCloseTo(20, 0)
    for (const d of [10, 1]) {
      const st = line(6, 25), p = reachPolygon(st, d), x = p[0].map(q => q[0])
      expect(Math.max(...x)).toBeCloseTo(100 + 125 + 10, 0)
    }
  })
  it('a bend has no knobs: no jog of 5 cm to 3 m that turns the bank by more than 60 degrees (a disc polygon dipped between its vertices, one notch per station)', () => {
    const centre = [{ x: 0, y: 0 }, { x: 120, y: 0 }, { x: 230, y: 50 }, { x: 330, y: 160 }, { x: 330, y: 300 }, { x: 420, y: 380 }]
    const ring = reachPolygon({ id: 'Rbend', centre, widthM: centre.map(() => 60) } as unknown as Reach, 10)[0], knobs: string[] = []
    for (let i = 1; i + 1 < ring.length; i++) {
      const [ax, ay] = [ring[i][0] - ring[i - 1][0], ring[i][1] - ring[i - 1][1]], [bx, by] = [ring[i + 1][0] - ring[i][0], ring[i + 1][1] - ring[i][1]], la = trig.hypot(ax, ay), lb = trig.hypot(bx, by)
      if (la * lb > 0 && (ax * bx + ay * by) / (la * lb) < 0.5 && Math.min(la, lb) > 0.05 && Math.min(la, lb) < 3) knobs.push(`${ring[i][0].toFixed(1)},${ring[i][1].toFixed(1)}`)
    }
    expect(knobs).toEqual([])
    expect(ring.length).toBeLessThan(400) // and the fans are 9 degree pieces, not a vertex per cm
  })
  it('point bars: holes inside the outer ring, on the inner side of the bend, same at 10 m and 1 m', () => {
    const R = 400, cx = 1000, cy = 1000, n = 60
    const centre = Array.from({ length: n }, (_, i) => { const a = (Math.PI * i) / (n - 1); return { x: cx + R * trig.cos(a), y: cy + R * trig.sin(a) } })
    const arc = { id: 'Rtest', centre, widthM: centre.map(() => 80) } as unknown as Reach
    const poly = reachPolygon(arc, 10)
    expect(poly.length).toBe(2)
    for (const [x, y] of poly[1]) {
      expect(trig.hypot(x - cx, y - cy)).toBeLessThan(R) // inner side
      expect(pointInRings({ x, y }, [poly[0].map(([a, b]) => ({ x: a, y: b }))])).toBe(true)
    }
    expect(reachPolygon(arc, 1)[1].map(p => p.map(Math.round))).toEqual(poly[1].map(p => p.map(Math.round)))
  })
  it('lens bars are holes in the channel, in every station range that touches them', () => {
    const r = reaches(3).find(x => x.programme === 'braided' && x.bars.length >= 2)!, b = r.bars[0]
    const poly = reachPolygon(r, 10)
    expect(poly.length - 1).toBeGreaterThanOrEqual(r.bars.length)
    const outer = [poly[0].map(([x, y]) => ({ x, y }))]
    for (const h of poly.slice(1)) for (const [x, y] of h) expect(pointInRings({ x, y }, outer)).toBe(true)
    const part = reachWater(r, 10, { from: Math.max(0, b.hi - 3), to: Math.min(r.centre.length - 1, b.hi + 30) })
    expect(part.some(pl => pl.length > 1)).toBe(true) // the range ends inside the bar: the hole is cut there too
  })
  it('a bar that straddles a station cut (the estuary boundary) is land on both sides of it', () => {
    const r = reaches(3).find(x => x.programme === 'braided' && x.bars.length >= 1)!, b = r.bars[0], m = b.hi - b.lo + 1, j = m >> 1
    const mid = { x: (b.ring[j][0] + b.ring[2 * m - 2 - j][0]) / 2, y: (b.ring[j][1] + b.ring[2 * m - 2 - j][1]) / 2 } // on the lens axis, mid-bar
    const cut = b.lo + j + 3 // the river part of an estuary reach ends a few stations past it
    const wet = (poly: ReturnType<typeof reachWater>) => poly.some(pl => pointInRings(mid, pl.map(ring => ring.map(([x, y]) => ({ x, y })))))
    expect(wet(reachWater({ ...r, centre: r.centre.slice(0, cut + 1), widthM: r.widthM.slice(0, cut + 1) }, 10))).toBe(false) // river side
    expect(wet(reachWater(r, 10, { from: cut, to: r.centre.length - 1 }))).toBe(false) // estuary side: its range starts at the cut
    expect(wet(reachWater({ ...r, bars: [] }, 10))).toBe(true) // and without the bar that point is water
  })
  it('timing: widest reach of seed 1 at 10 m', () => {
    for (let i = 0; i < 8; i++) reachPolygon(widest, 10) // JIT warm-up: cold calls take ~60 ms
    const t = performance.now(); reachPolygon(widest, 10)
    expect(performance.now() - t).toBeLessThan((globalThis as { process?: { env: Record<string, string> } }).process?.env.CI ? 100 : 50)
  })
})
