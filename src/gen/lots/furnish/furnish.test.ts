import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../../rng'
import { ringArea, type Pt } from '../../geometry'
import { overlapArea } from '../../validate/poly'
import { emptyModel, withLot } from '../../validate/fixture'
import { validate } from '../../validate'
import { PROGRAMMES, furnish, pickProgramme } from '.'
import type { GreenContext } from '../../types'

const sq = (x: number, y: number, w: number, h = w): Pt[] => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]
const o = { greenery: 0.5 }
const seeds = (n: number) => Array.from({ length: n }, (_, i) => i + 1)
const treeArea = (f: ReturnType<typeof furnish>) => f.filter((x) => x.kind === 'trees').reduce((s, x) => s + Math.abs(ringArea(x.ring)), 0)

describe('furnish and greenery', () => {
  const trees = (g: number, ctx: GreenContext) => seeds(12).reduce((t, s) => { const f = furnish(sq(0, 0, 120), ctx, mulberry32(s), { greenery: g }); return t + f.filter((x) => x.kind === 'trees').length + treeArea(f) / 1e4 }, 0)
  it('leftover ground (open, edge) holds more trees the greener the tag, in loose copses and woods', () => {
    for (const ctx of ['open', 'edge'] as GreenContext[]) { const a = trees(0.15, ctx), b = trees(0.5, ctx), c = trees(0.85, ctx); expect(a).toBeLessThan(b); expect(b).toBeLessThan(c) }
  })
})

describe('furnish', () => {
  it('a square park always holds trees, all inside the lot (R20)', () => {
    for (const s of seeds(20)) {
      const lot = sq(0, 0, 40), f = furnish(lot, 'park', mulberry32(s), o)
      expect(f.some((x) => x.kind === 'trees')).toBe(true)
      const m = { ...withLot(emptyModel(), 'L', lot) }
      m.lots[0].furniture = f
      expect(validate(m).filter((v) => v.rule === 'R20')).toEqual([])
    }
  })
  it('a sliver and a speck get a few trees and no structure', () => {
    for (const lot of [sq(0, 0, 3, 30), sq(0, 0, 6, 6)]) for (const s of seeds(10)) {
      const f = furnish(lot, 'park', mulberry32(s), o)
      expect(f.length).toBeLessThanOrEqual(3)
      expect(f.every((x) => x.kind === 'trees')).toBe(true)
    }
  })
  it('keeps out of a hole and an L-shaped lot stays whole', () => {
    const hole = sq(30, 30, 40), outer = sq(0, 0, 100)
    const L: Pt[] = [{ x: 0, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 30 }, { x: 30, y: 30 }, { x: 30, y: 80 }, { x: 0, y: 80 }]
    for (const s of seeds(10)) {
      for (const x of furnish(outer, 'slab', mulberry32(s), { ...o, holes: [hole] }).filter((q) => q.kind !== 'lawn' && !q.open)) expect(overlapArea(x.ring, hole)).toBeLessThanOrEqual(1)
      for (const x of furnish(L, 'open', mulberry32(s), o)) expect(Math.abs(ringArea(x.ring)) - overlapArea(x.ring, L)).toBeLessThanOrEqual(1)
    }
  })
  it('keeps off water and gives a speck nothing', () => {
    const water = sq(50, 0, 60, 100), lot = sq(0, 0, 100)
    for (const s of seeds(10)) {
      for (const x of furnish(lot, 'edge', mulberry32(s), { ...o, avoid: [[water.map((q) => [q.x, q.y] as [number, number])]] }).filter((q) => q.kind !== 'lawn')) expect(overlapArea(x.ring, water)).toBeLessThanOrEqual(1)
      expect(furnish(sq(0, 0, 5), 'edge', mulberry32(s), o)).toHaveLength(0)
    }
  })
  it('a lot of 400 m2 or more has one lawn, emitted before its trees', () => {
    const L: Pt[] = [{ x: 0, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 30 }, { x: 30, y: 30 }, { x: 30, y: 80 }, { x: 0, y: 80 }]
    for (const lot of [sq(0, 0, 25), sq(0, 0, 100), L]) for (const ctx of Object.keys(PROGRAMMES) as GreenContext[]) for (const s of seeds(5)) {
      const f = furnish(lot, ctx, mulberry32(s), { ...o, holes: lot.length === 4 && ringArea(lot) > 5000 ? [sq(30, 30, 20)] : undefined })
      expect(f.filter((x) => x.kind === 'lawn')).toHaveLength(1)
      expect(f.findIndex((x) => x.kind === 'lawn')).toBeLessThan(f.findIndex((x) => x.kind === 'trees'))
    }
  })
  it('a sliver keeps its trees off a hole', () => {
    const hole = sq(20, 0, 10, 3)
    for (const s of seeds(10)) for (const x of furnish(sq(0, 0, 60, 3.5), 'edge', mulberry32(s), { ...o, holes: [hole] })) {
      expect(overlapArea(x.ring, hole)).toBeLessThanOrEqual(1)
      expect(x.ring.length).toBeLessThanOrEqual(24)
    }
  })
  it('every context draws at least four programmes', () => {
    for (const ctx of Object.keys(PROGRAMMES) as GreenContext[])
      expect(new Set(seeds(30).map((s) => pickProgramme(ctx, mulberry32(s), 20000).id)).size).toBeGreaterThanOrEqual(4)
  })
  it('more greenery means more woods', () => {
    const lot = sq(0, 0, 100)
    let lo = 0, hi = 0
    for (const s of seeds(10)) { lo += treeArea(furnish(lot, 'park', mulberry32(s), { greenery: 0.1 })); hi += treeArea(furnish(lot, 'park', mulberry32(s), { greenery: 0.9 })) }
    expect(hi).toBeGreaterThan(lo)
  })
})

describe('curated park', () => {
  it('is furnished with the formal garden only', () => {
    for (const s of [1, 2, 3, 4, 5]) expect(pickProgramme('park', mulberry32(s), 20000, true).id).toBe('formal-garden')
  })
})
