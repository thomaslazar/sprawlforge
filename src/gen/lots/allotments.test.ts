import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../rng'
import { ringArea, pointInRings, type Pt } from '../geometry'
import { overlapArea } from '../validate/poly'
import { allotments, allotmentsOr, derelictFragments, greenStyleFor } from './allotments'
import type { ZoneType } from '../types'

const sq = (x: number, y: number, w: number, h: number): Pt[] => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]
const zero = { next: () => 0, int: (a: number) => a, pick: <T,>(a: readonly T[]) => a[0], weighted: <T,>(a: ReadonlyArray<readonly [T, number]>) => a[0][0], chance: () => true }
const ZONES: ZoneType[] = ['corp', 'residential', 'slum', 'industrial', 'entertainment', 'docks']

describe('allotmentsOr', () => {
  it('falls back to the open-green furniture when no plot fits, keeps the plots when one does', () => {
    const fb = [{ kind: 'lawn' as const, ring: sq(0, 0, 5, 5) }]
    expect(allotmentsOr(sq(0, 0, 10, 10), mulberry32(1), () => fb)).toBe(fb)
    expect(allotmentsOr(sq(0, 0, 120, 80), mulberry32(1), () => fb).some((x) => x.kind === 'plot')).toBe(true)
  })
})

describe('allotments', () => {
  it('plots are 200-400 m2, sheds lie inside their plot, plots do not overlap', () => {
    for (let s = 1; s <= 10; s++) {
      const f = allotments(sq(0, 0, 120, 80), mulberry32(s)), plots = f.filter((x) => x.kind === 'plot'), sheds = f.filter((x) => x.kind === 'shed')
      expect(plots.length).toBeGreaterThan(0)
      expect(sheds.length).toBe(plots.length)
      for (const p of plots) { const a = Math.abs(ringArea(p.ring)); expect(a).toBeGreaterThanOrEqual(200); expect(a).toBeLessThanOrEqual(400) }
      for (let i = 0; i < plots.length; i++) {
        const sa = Math.abs(ringArea(sheds[i].ring))
        expect(sa).toBeGreaterThanOrEqual(4); expect(sa).toBeLessThanOrEqual(8)
        expect(sheds[i].ring.every((q) => pointInRings(q, [plots[i].ring]))).toBe(true)
        for (let j = i + 1; j < plots.length; j++) expect(overlapArea(plots[i].ring, plots[j].ring)).toBeLessThan(0.01)
      }
    }
  })
  it('plots stay inside an L-shaped piece', () => {
    const L: Pt[] = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 40 }, { x: 40, y: 40 }, { x: 40, y: 90 }, { x: 0, y: 90 }]
    for (const p of allotments(L, mulberry32(3)).filter((x) => x.kind === 'plot')) expect(p.ring.every((q) => pointInRings(q, [L]) || q.x < 40.01 || q.y < 40.01)).toBe(true)
  })
  it('derelict fragments are thin paths inside the piece', () => {
    const piece = sq(0, 0, 80, 60)
    for (const f of derelictFragments(piece, mulberry32(2))) { expect(f.kind).toBe('path'); expect(f.width).toBe(0.5); expect(f.ring.every((q) => pointInRings(q, [piece]))).toBe(true) }
  })
})

describe('greenStyleFor', () => {
  it('is never picked outside the allowed zones', () => {
    for (const z of ZONES) for (const near of [true, false]) {
      const s = greenStyleFor(z, near, 1, zero)
      if (s === 'allotment') expect(['residential', 'slum']).toContain(z)
      if (s === 'derelict') expect(['slum', 'industrial']).toContain(z)
    }
    for (const z of ['corp', 'entertainment', 'docks'] as ZoneType[]) expect(greenStyleFor(z, true, 1, zero)).toBeNull()
  })
  it('with an rng of 0 it picks the style where allowed', () => {
    expect(greenStyleFor('residential', true, 0.5, zero)).toBe('allotment')
    expect(greenStyleFor('residential', false, 0.5, zero)).toBeNull()
    expect(greenStyleFor('industrial', false, 0.5, zero)).toBe('derelict')
  })
  it('odds rise with greenery', () => {
    const rate = (g: number) => { const r = mulberry32(5); let n = 0; for (let i = 0; i < 4000; i++) if (greenStyleFor('slum', true, g, r)) n++; return n }
    expect(rate(1)).toBeGreaterThan(rate(0))
  })
})
