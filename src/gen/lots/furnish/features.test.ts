import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../../rng'
import { distToPolyline, ringArea, type Pt } from '../../geometry'
import { overlapArea } from '../../validate/poly'
import { emptyModel, withLot } from '../../validate/fixture'
import { validate } from '../../validate'
import type { Furniture, GreenContext } from '../../types'
import { PROGRAMMES, furnish, type Programme } from '.'
import { features, fountainAt, reached } from './features'

const sq = (x: number, y: number, w: number, h = w): Pt[] => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]
const seeds = (n: number) => Array.from({ length: n }, (_, i) => i + 1)
const o = { greenery: 0.5 }
const all = (Object.keys(PROGRAMMES) as GreenContext[]).flatMap((c) => PROGRAMMES[c])
const prog = (over: Partial<Programme>): Programme => ({ id: 't', woods: [0.2, 0.3], scatter: 0, paths: ['net'], water: false, structures: [], minArea: 0, ...over })
const reflex = (r: Pt[]) => r.some((p, i) => { const a = r[(i + r.length - 1) % r.length], b = r[(i + 1) % r.length]; return Math.sign((p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x)) !== Math.sign(ringArea(r)) })
const sides = (r: Pt[]) => [Math.hypot(r[1].x - r[0].x, r[1].y - r[0].y), Math.hypot(r[2].x - r[1].x, r[2].y - r[1].y)]
const run = (lot: Pt[], ctx: GreenContext, n: number) => seeds(n).flatMap((s) => furnish(lot, ctx, mulberry32(s), { ...o, entrances: [lot[0], lot[2]] }))

describe('features', () => {
  it('a pond is a lobed polygon, never convex, 4 m from the lot edge', () => {
    const lot = sq(0, 0, 100), ponds = seeds(20).flatMap((s) => features(lot, prog({ water: true }), mulberry32(s)).filter((f) => f.kind === 'pond'))
    expect(ponds.length).toBeGreaterThan(0)
    for (const p of ponds) {
      expect(p.ring.length).toBeGreaterThanOrEqual(8)
      expect(reflex(p.ring)).toBe(true)
      for (const q of p.ring) expect(Math.min(q.x, q.y, 100 - q.x, 100 - q.y)).toBeGreaterThanOrEqual(4 - 1e-6)
    }
  })
  it('a pavilion is a roofed footprint of 6-14 m, not a square, with a path reaching it', () => {
    const f = run(sq(0, 0, 100), 'park', 60), pav = f.filter((x) => x.kind === 'pavilion')
    expect(pav.length).toBeGreaterThan(0)
    for (const p of pav) { const [a, b] = sides(p.ring); for (const s of [a, b]) { expect(s).toBeGreaterThanOrEqual(6 - 1e-6); expect(s).toBeLessThanOrEqual(14 + 1e-6) }; expect(Math.abs(a - b)).toBeGreaterThan(0.5) }
    for (const s of seeds(60)) {
      const items = furnish(sq(0, 0, 100), 'park', mulberry32(s), { ...o, entrances: [sq(0, 0, 100)[0], sq(0, 0, 100)[2]] })
      for (const p of items.filter((x) => x.kind === 'pavilion')) expect(reached(p.ring, items)).toBe(true)
    }
  })
  it('a kiosk is 3-5 m and a path reaches it', () => {
    let n = 0
    for (const s of seeds(60)) {
      const items = furnish(sq(0, 0, 100), 'arcology', mulberry32(s), o)
      for (const k of items.filter((x) => x.kind === 'kiosk')) { n++; for (const d of sides(k.ring)) { expect(d).toBeGreaterThanOrEqual(3 - 1e-6); expect(d).toBeLessThanOrEqual(5 + 1e-6) }; expect(reached(k.ring, items)).toBe(true) }
    }
    expect(n).toBeGreaterThan(0)
  })
  it('a playground is 15-30 m and only in a lot of 2,500 m2 or more', () => {
    const p = prog({ structures: ['playground'] })
    let n = 0
    for (const s of seeds(20)) {
      expect(features(sq(0, 0, 49), p, mulberry32(s))).toEqual([])
      for (const g of features(sq(0, 0, 100), p, mulberry32(s))) { n++; for (const d of sides(g.ring)) { expect(d).toBeGreaterThanOrEqual(15 - 1e-6); expect(d).toBeLessThanOrEqual(30 + 1e-6) } }
    }
    expect(n).toBeGreaterThan(0)
  })
  it('a fountain sits where two paths meet', () => {
    const lot = sq(0, 0, 100), cross: Furniture[] = [{ kind: 'path', ring: [{ x: 50, y: 0 }, { x: 50, y: 100 }], open: true, width: 3 }, { kind: 'path', ring: [{ x: 20, y: 40 }, { x: 50, y: 60 }], open: true, width: 3 }]
    for (const s of seeds(5)) {
      const f = fountainAt(lot, cross, mulberry32(s))!
      expect(f.kind).toBe('fountain')
      expect(cross.filter((p) => f.ring.some((q) => distToPolyline(q, p.ring) < 6)).length).toBe(2)
    }
    expect(fountainAt(lot, [{ kind: 'path', ring: [{ x: 10, y: 10 }, { x: 90, y: 90 }], open: true, width: 3 }], mulberry32(1))).toBeNull()
    let n = 0
    for (const s of seeds(60)) for (const x of furnish(lot, 'park', mulberry32(s), { ...o, entrances: [lot[0], lot[2]] })) if (x.kind === 'fountain') n++
    expect(n).toBeGreaterThan(0)
  })
  it('nothing stands on a pond, off the lot or on another structure; woods keep off them', () => {
    for (const ctx of Object.keys(PROGRAMMES) as GreenContext[]) for (const s of seeds(15)) {
      const lot = sq(0, 0, 110, 90), items = furnish(lot, ctx, mulberry32(s), { ...o, entrances: [lot[0], lot[2]] })
      const hard = items.filter((x) => x.kind === 'pond' || ['pavilion', 'kiosk', 'playground', 'fountain', 'shed'].includes(x.kind))
      hard.forEach((a, i) => {
        expect(Math.abs(ringArea(a.ring)) - overlapArea(a.ring, lot)).toBeLessThanOrEqual(0.5)
        hard.slice(i + 1).forEach((b) => expect(overlapArea(a.ring, b.ring)).toBeLessThanOrEqual(0.5))
        for (const w of items.filter((x) => x.kind === 'trees')) expect(overlapArea(a.ring, w.ring)).toBeLessThanOrEqual(0.5)
      })
    }
  })
  it('a lot under the programme minArea gets no structure', () => {
    for (const p of all.filter((q) => q.minArea > 0)) for (const s of seeds(5)) expect(features(sq(0, 0, Math.sqrt(p.minArea) * 0.9), prog({ ...p }), mulberry32(s))).toEqual([])
  })
  it('furnished park, slab and arcology lots pass R20', () => {
    for (const ctx of ['park', 'slab', 'arcology'] as const) for (const s of seeds(15)) {
      const lot = sq(0, 0, 90, 120), m = withLot(emptyModel(), 'L', lot)
      m.lots[0].furniture = furnish(lot, ctx, mulberry32(s), { ...o, entrances: [lot[0], lot[2]] })
      expect(validate(m).filter((v) => v.rule === 'R20')).toEqual([])
    }
  })
  it('every pond-or-structure context draws the kinds its programmes list', () => {
    const kinds = new Set(seeds(40).flatMap((s) => (['park', 'slab', 'arcology'] as const).flatMap((c) => furnish(sq(0, 0, 120), c, mulberry32(s), { ...o, entrances: [sq(0, 0, 120)[0]] }).map((x) => x.kind))))
    for (const k of ['pond', 'pavilion', 'kiosk', 'playground', 'fountain']) expect(kinds.has(k as never), k).toBe(true)
  })
  it('woods cover at least the programme minimum share, from 1,000 to 150,000 m2', () => {
    for (const ctx of ['arcology', 'park', 'slab'] as const) for (const A of [1000, 4000, 16000, 60000, 150000]) for (const s of seeds(4)) {
      const lot = sq(0, 0, Math.sqrt(A)), f = furnish(lot, ctx, mulberry32(s), { ...o, entrances: [lot[0], lot[2]] })
      const share = f.filter((x) => x.kind === 'trees').reduce((t, x) => t + Math.abs(ringArea(x.ring)), 0) / A
      expect(share, `${ctx} ${A} ${f.programme!.id}`).toBeGreaterThanOrEqual(f.programme!.woods[0] * 0.9)
    }
  })
  it('a big arcology ground holds several gathering spots, not one', () => {
    let spread = 0
    for (const s of seeds(12)) {
      const lot = sq(0, 0, 380), f = furnish(lot, 'arcology', mulberry32(s), { ...o, entrances: [lot[0], lot[2]] })
      const spots = f.filter((x) => ['kiosk', 'pavilion', 'pond', 'fountain'].includes(x.kind))
      expect(spots.length).toBeGreaterThanOrEqual(2)
      spread += spots.some((a) => spots.some((b) => Math.hypot(a.ring[0].x - b.ring[0].x, a.ring[0].y - b.ring[0].y) > 100)) ? 1 : 0
    }
    expect(spread).toBeGreaterThan(0)
  })
})
