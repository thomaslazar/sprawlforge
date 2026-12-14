import { describe, expect, it } from 'vitest'
import { breakAtMouths, meanderStream, openRuns, outsideWater } from './streams'
import type { Pt } from '../geometry'

const line = (n: number): Pt[] => Array.from({ length: n }, (_, i) => ({ x: i * 5, y: i * 5 })) // 45 degrees, 5 m apart
const dev = (c: Pt[], a: Pt, b: Pt) => c.map(p => ((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / Math.hypot(b.x - a.x, b.y - a.y))

describe('stream course', () => {
  const c = line(500), m = meanderStream('R1', 42, c), d = dev(m, c[0], c[499])
  it('bends away from the straight grid line, within the drainage cell, ends pinned, deterministic', () => {
    expect(Math.max(...d.map(Math.abs))).toBeGreaterThan(15)
    expect(Math.max(...d.map(Math.abs))).toBeLessThanOrEqual(42.5)
    expect(m[0]).toEqual(c[0]); expect(m[499]).toEqual(c[499])
    expect(meanderStream('R1', 42, c)).toEqual(m)
    expect(meanderStream('R2', 42, c)).not.toEqual(m)
  })
  it('bends differ in length (not a sine): the gaps between sign changes are not all alike', () => {
    const cuts: number[] = []
    for (let i = 1; i < d.length; i++) if (Math.sign(d[i]) !== Math.sign(d[i - 1]) && Math.abs(d[i]) > 1e-9) cuts.push(i)
    const gaps = cuts.slice(1).map((v, i) => v - cuts[i])
    expect(gaps.length).toBeGreaterThan(3)
    expect(Math.max(...gaps) / Math.min(...gaps)).toBeGreaterThan(1.3)
  })
})

describe('stream stops at the water it joins', () => {
  const water = [[[[100, -50], [300, -50], [300, 50], [100, 50], [100, -50]]]] as any
  const c = Array.from({ length: 81 }, (_, i) => ({ x: i * 5, y: 0 })), w = c.map(() => 6)
  it('cuts on the edge, both sides, and drops what lies in the water', () => {
    const r = outsideWater(c, w, water)
    expect(r.length).toBe(2)
    expect(r[0].pts.at(-1)!.x).toBeGreaterThan(99.5); expect(r[0].pts.at(-1)!.x).toBeLessThanOrEqual(100.1)
    expect(r[1].pts[0].x).toBeGreaterThanOrEqual(299.9); expect(r[1].pts[0].x).toBeLessThan(300.5)
    for (const p of r.flatMap(q => q.pts)) expect(p.x <= 100.1 || p.x >= 299.9).toBe(true)
  })
})

describe('open or buried, decided on the course', () => {
  const c = Array.from({ length: 201 }, (_, i) => ({ x: i * 5, y: 0 })), w = c.map(() => 3) // 1 km
  it('keeps the green stretch, buries the dense one', () => {
    const r = openRuns(c, w, p => (p.x < 400 ? 0.2 : 0.8))
    expect(r).toHaveLength(1)
    expect(r[0].pts[0].x).toBe(0); expect(r[0].pts.at(-1)!.x).toBeLessThan(420)
  })
  it('an open bit under 150 m is buried; a run that stays open to the end is kept whole', () => {
    expect(openRuns(c, w, p => (p.x < 100 ? 0.2 : 0.8))).toHaveLength(0)
    expect(openRuns(c, w, () => 0.2)[0].pts).toHaveLength(201)
  })
})

describe('a mouth breaks the bank line', () => {
  const bank = [{ line: [{ x: 0, y: 0 }, { x: 100, y: 0 }] }]
  it('cuts the shore line by the stream width plus bank each side where a stream ends on it', () => {
    const r = breakAtMouths(bank, [{ centre: [{ x: 50, y: 40 }, { x: 50, y: 0.5 }], widthM: [4, 4] }])
    expect(r.map(s => [s.line[0].x, s.line.at(-1)!.x])).toEqual([[0, 47], [53, 100]])
  })
  it('leaves a shore line alone when no stream ends on it', () => {
    expect(breakAtMouths(bank, [{ centre: [{ x: 50, y: 40 }, { x: 50, y: 20 }], widthM: [4, 4] }])).toEqual(bank)
  })
})
