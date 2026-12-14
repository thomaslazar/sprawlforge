import { describe, expect, it } from 'vitest'
import type { Pt } from '../geometry'
import { circleFit, iou, meanderWavelength, shape, sinuosity } from './metrics'
import { dividerDimension } from '../../test/dividerDimension'

const poly = (n: number, r = 1): Pt[] => Array.from({ length: n }, (_, i) => ({ x: r * Math.cos((2 * Math.PI * i) / n), y: r * Math.sin((2 * Math.PI * i) / n) }))
const arc = (r: number, deg: number, n = 200): Pt[] => Array.from({ length: n + 1 }, (_, i) => { const a = (deg * Math.PI / 180) * i / n; return { x: r * Math.cos(a), y: r * Math.sin(a) } })
const koch = (l: Pt[], depth: number): Pt[] => {
  if (!depth) return l
  const out: Pt[] = [l[0]]
  for (let i = 1; i < l.length; i++) {
    const a = l[i - 1], b = l[i], dx = (b.x - a.x) / 3, dy = (b.y - a.y) / 3
    const p1 = { x: a.x + dx, y: a.y + dy }, p3 = { x: a.x + 2 * dx, y: a.y + 2 * dy }
    const p2 = { x: p1.x + dx * 0.5 + dy * Math.sqrt(3) / 2, y: p1.y + dy * 0.5 - dx * Math.sqrt(3) / 2 }
    out.push(p1, p2, p3, b)
  }
  return koch(out, depth - 1)
}

describe('metrics', () => {
  it('shape of a 256-gon is a circle', () => {
    const s = shape(poly(256))
    expect(s.iq).toBeCloseTo(1, 2); expect(s.sdi).toBeCloseTo(1, 2); expect(s.convexity).toBeCloseTo(1, 3); expect(s.star).toBe(1)
  })
  it('3:1 rectangle iq', () => {
    const s = shape([{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 1 }, { x: 0, y: 1 }])
    expect(Math.abs(s.iq - (Math.PI * 3) / 16)).toBeLessThan(0.01)
  })
  it('dividerDimension: line 1, Koch 1.26', () => {
    expect(dividerDimension([{ x: 0, y: 0 }, { x: 8000, y: 0 }])).toBeCloseTo(1, 2)
    expect(Math.abs(dividerDimension(koch([{ x: 0, y: 0 }, { x: 8000, y: 0 }], 6)) - 1.26)).toBeLessThan(0.04)
  })
  it('sinuosity of a half circle', () => expect(sinuosity(arc(100, 180, 2000))).toBeCloseTo(Math.PI / 2, 2))
  it('circleFit of a 120 degree arc', () => {
    const f = circleFit(arc(1800, 120))
    expect(Math.abs(f.r - 1800)).toBeLessThan(1); expect(f.rmsRel).toBeLessThan(0.001); expect(Math.abs(f.arcDeg - 120)).toBeLessThan(1)
  })
  it('meanderWavelength of a sine', () => {
    const l = Array.from({ length: 1201 }, (_, i) => ({ x: i * 5, y: 50 * Math.sin((2 * Math.PI * i * 5) / 600) }))
    expect(Math.abs(meanderWavelength(l) - 600)).toBeLessThan(60)
  })
  it('iou of overlapping squares', () => {
    const sq = (x: number): [number, number][] => [[x, 0], [x + 2, 0], [x + 2, 2], [x, 2]]
    expect(iou([[sq(0)]], [[sq(1)]])).toBeCloseTo(1 / 3, 3)
    expect(iou([[sq(0)]], [[sq(0)]])).toBeCloseTo(1, 3)
  })
})
