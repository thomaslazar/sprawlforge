import { describe, expect, it } from 'vitest'
import type { Pt } from '../geometry'
import * as trig from '../math'
import { refine } from './detail'

const line: Pt[] = [{ x: 0, y: 0 }, { x: 250, y: 40 }, { x: 520, y: -30 }, { x: 760, y: 60 }]
const o = (downToM: number) => ({ downToM, H: 0.8, ampM: 6 })
const near = (p: Pt, l: Pt[]) => { let m = Infinity; for (let i = 0; i + 1 < l.length; i++) { const a = l[i], b = l[i + 1], dx = b.x - a.x, dy = b.y - a.y, t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy))); m = Math.min(m, trig.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy)) } return m }

describe('refine', () => {
  const coarse = refine(line, 'C1', 7, o(10)), fine = refine(line, 'C1', 7, o(1))
  it('every vertex of the coarse level survives in the finer one, original vertices kept', () => {
    const key = new Set(fine.map(p => `${p.x},${p.y}`))
    expect(coarse.every(p => key.has(`${p.x},${p.y}`))).toBe(true)
    expect(line.every(p => key.has(`${p.x},${p.y}`))).toBe(true)
    expect(fine.length).toBeGreaterThan(coarse.length)
  })
  it('10 m and 1 m lines stay within 3 m (T2b basis)', () => {
    const d = Math.max(...fine.map(p => near(p, coarse)), ...coarse.map(p => near(p, fine)))
    expect(d).toBeLessThanOrEqual(3)
  })
  it('refining the halves equals refining the whole (window independence)', () => {
    const a = refine(line.slice(0, 3), 'C1', 7, o(10)), b = refine(line.slice(2), 'C1', 7, { ...o(10), firstSeg: 2 })
    expect([...a, ...b.slice(1)]).toEqual(coarse)
  })
  it('is deterministic and depends on the feature id and seed', () => {
    expect(refine(line, 'C1', 7, o(10))).toEqual(coarse)
    expect(refine(line, 'C2', 7, o(10))).not.toEqual(coarse)
  })
  it('closed lines refine the wrap segment too', () => {
    const r = refine(line, 'L1', 3, { ...o(10), closed: true })
    expect(r.length).toBeGreaterThan(refine(line, 'L1', 3, o(10)).length)
  })
  it('a short segment under a large amplitude does not spike: no point strays farther than the segment is long', () => {
    const r = refine([{ x: 0, y: 0 }, { x: 12, y: 0 }, { x: 80, y: 0 }], 'C13.1', 7, { downToM: 10, H: 0.9, ampM: 64 })
    for (const p of r.filter((q) => q.x <= 12)) expect(Math.abs(p.y)).toBeLessThanOrEqual(12.01)
  })
})
