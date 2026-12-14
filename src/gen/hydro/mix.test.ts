import { describe, expect, it } from 'vitest'
import { FULL, REF } from '../../test/sector.mjs'
import { polylineLength, type Pt } from '../geometry'
import * as trig from '../math'
import { buildHydrography } from './index'
import { sectorWater } from './clip'
import type { Hydrography } from './types'
import { hydrographyFor } from './window'

/** task 22b (user 2026-12-10): built coast and river banks are mixed stretches, not one long straight kind */
const hyp = (a: Pt, b: Pt) => trig.hypot(a.x - b.x, a.y - b.y)
const BUILT = ['quay', 'riprap', 'basin']
const COS_20 = 0.9396926
/** cos of the turn at q (1: straight on, -1: back on itself) */
const cosTurn = (p: Pt, q: Pt, r: Pt) => ((q.x - p.x) * (r.x - q.x) + (q.y - p.y) * (r.y - q.y)) / ((hyp(p, q) * hyp(q, r)) || 1)

// the fast tier: the coastal and bay REF maps' metros; the full tier adds 50 seeds
const maps = (): { name: string; h: Hydrography }[] => {
  const out = [REF.arcology, REF.planned, REF.bay, REF.sprawl].map((p, i) => ({ name: `ref ${i}`, h: hydrographyFor(p).h }))
  if (FULL) for (let s = 1; s <= 50; s++) out.push({ name: `seed ${s}`, h: buildHydrography(s * 7919, { sea: true, inflows: (1 + (s % 2)) as 1 | 2, lakeBias: 0.15, islandBias: 0.1, ...(s % 2 ? { cove: 4000 } : {}) }) })
  return out
}
const cache: { name: string; h: Hydrography }[] = []
const all = () => cache.length ? cache : (cache.push(...maps()), cache)

/** the coast's chains: stretch indices, each from its start (a stretch's first point is the last point of the one before) */
function chains(h: Hydrography): number[][] {
  const C = h.coast, next = C.map(c => C.findIndex(d => d !== c && hyp(d.line[0], c.line.at(-1)!) < 0.5)), starts = new Set(next.filter(j => j >= 0)), out: number[][] = []
  const seen = new Set<number>()
  for (let i = 0; i < C.length; i++) if (!starts.has(i)) { const ch: number[] = []; for (let k = i; k >= 0 && !seen.has(k); k = next[k]) { seen.add(k); ch.push(k) } out.push(ch) }
  return out
}

describe('built coast as mixed stretches (task 22b)', () => {
  it('built pieces turn by no more than 20 degrees from one to the next, inside a stretch and across a join between built stretches', () => {
    let pieces = 0
    for (const { name, h } of all()) for (const ch of chains(h)) ch.forEach((i, n) => {
      const c = h.coast[i]
      if (!BUILT.includes(c.type)) return
      for (let k = 1; k + 1 < c.line.length; k++) { pieces++; expect(cosTurn(c.line[k - 1], c.line[k], c.line[k + 1]), `${name} ${c.id} vertex ${k}`).toBeGreaterThanOrEqual(COS_20 - 1e-6) }
      const d = h.coast[ch[n + 1]]
      if (d && BUILT.includes(d.type)) expect(cosTurn(c.line.at(-2)!, c.line.at(-1)!, d.line[1]), `${name} join ${c.id}-${d.id}`).toBeGreaterThanOrEqual(COS_20 - 1e-6)
    })
    expect(pieces).toBeGreaterThan(20)
  })

  it('no V notch (a turn over 120 degrees) on any stretch or join, land side or sea side; basin corners are 90 degrees', () => {
    for (const { name, h } of all()) {
      for (const ch of chains(h)) ch.forEach((i, n) => {
        const c = h.coast[i], d = h.coast[ch[n + 1]]
        for (let k = 1; k + 1 < c.line.length; k++) expect(cosTurn(c.line[k - 1], c.line[k], c.line[k + 1]), `${name} ${c.id} vertex ${k}`).toBeGreaterThanOrEqual(-0.5)
        if (d) expect(cosTurn(c.line.at(-2)!, c.line.at(-1)!, d.line[1]), `${name} join ${c.id}-${d.id}`).toBeGreaterThanOrEqual(-0.5)
      })
      for (const b of h.basins) for (let k = 0; k < b.ring.length; k++) expect(Math.abs(cosTurn(b.ring[(k + 3) % 4], b.ring[k], b.ring[(k + 1) % 4])), `${name} ${b.id} corner ${k}`).toBeLessThan(0.0175) // 90 +- 1 degree
    }
  })

  it('no built run of one kind is longer than 1200 m, and a built run is broken by a natural pocket within 3 km', () => {
    let runs = 0
    for (const { name, h } of all()) for (const ch of chains(h)) {
      let kind = '', len = 0, built = 0
      for (const i of ch) {
        const c = h.coast[i], l = polylineLength(c.line)
        if (!BUILT.includes(c.type)) { kind = ''; len = 0; built = 0; continue }
        len = c.type === kind ? len + l : l; kind = c.type; built += l; runs++
        expect(len, `${name} ${c.id} ${c.type} run`).toBeLessThanOrEqual(1200)
        expect(built, `${name} ${c.id} built run`).toBeLessThanOrEqual(3100)
      }
    }
    expect(runs).toBeGreaterThan(20)
  })

  it('a window of 3 km or more that is at least half built shows at least three kinds of shore', () => {
    let wins = 0
    for (const { name, h } of all()) for (const ch of chains(h)) for (let a = 0; a < ch.length; a++) {
      let len = 0, built = 0
      const kinds = new Set<string>()
      for (let b = a; b < ch.length && len < 3000; b++) { const c = h.coast[ch[b]], l = polylineLength(c.line); len += l; kinds.add(c.type); if (BUILT.includes(c.type)) built += l }
      if (len < 3000 || built < 1500) continue
      wins++
      expect(kinds.size, `${name} window at ${h.coast[ch[a]].id}`).toBeGreaterThanOrEqual(3)
    }
    expect(wins).toBeGreaterThan(0)
  })

  it('the coasts show quay, riprap, basin and a natural beach somewhere', () => {
    const seen = new Set<string>()
    for (const { h } of all()) for (const c of h.coast) seen.add(c.type)
    for (const t of ['quay', 'riprap', 'basin', 'beach']) expect(seen.has(t), t).toBe(true)
  })
})

describe('river banks as slices (task 22b)', () => {
  it('a side of a reach over 2 km has at least two bank kinds, slices are 200-800 m and tile the reach', () => {
    let long = 0
    for (const { name, h } of all()) for (const r of h.reaches) {
      if (r.asLine) { expect(r.banks, `${name} ${r.id}`).toEqual([]); continue }
      const total = polylineLength(r.centre)
      for (const side of ['L', 'R'] as const) {
        const s = r.banks.filter(b => b.side === side)
        expect(s[0].s0, `${name} ${r.id}`).toBe(0); expect(s.at(-1)!.s1, `${name} ${r.id}`).toBeCloseTo(total, 3)
        s.forEach((b, i) => { if (i) expect(b.s0).toBeCloseTo(s[i - 1].s1, 6); if (i + 1 < s.length) { expect(b.s1 - b.s0).toBeGreaterThanOrEqual(200 - 1e-6); expect(b.s1 - b.s0).toBeLessThanOrEqual(800 + 1e-6) } })
        if (total > 2000) { long++; expect(new Set(s.map(b => b.kind)).size, `${name} ${r.id} ${side}`).toBeGreaterThanOrEqual(2) }
      }
    }
    expect(long).toBeGreaterThan(0)
  })

  it('a canalised reach is mostly quay; clipping reads the slice, so one reach shows more than one shore kind in a window', () => {
    let canal = 0, kinds = 0
    for (const { h } of all()) {
      for (const r of h.reaches) if (r.programme === 'canalised' && !r.asLine) { canal++; const q = r.banks.filter(b => b.kind === 'quay').reduce((s, b) => s + b.s1 - b.s0, 0); expect(q, r.id).toBeGreaterThanOrEqual(polylineLength(r.centre)) } // quay on at least half of both banks together
      const r = h.reaches.filter(x => !x.asLine && polylineLength(x.centre) > 2500).sort((a, b) => polylineLength(b.centre) - polylineLength(a.centre))[0]
      if (!r) continue
      const m = r.centre[r.centre.length >> 1], rect = { x: m.x - 2500, y: m.y - 2500, w: 5000, h: 5000 }
      const t = sectorWater(h, rect, 0, { landform: 'coastal', river: true, lakes: false, islands: false })
      const mine = new Set((t.shores ?? []).filter(s => s.bodyId.replace(/e$/, '') === r.id).map(s => s.type))
      kinds = Math.max(kinds, mine.size)
    }
    expect(canal).toBeGreaterThan(0); expect(kinds).toBeGreaterThanOrEqual(2)
  })
})
