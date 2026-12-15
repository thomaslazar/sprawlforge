import { describe, expect, it } from 'vitest'
import { REF } from '../../test/sector.mjs'
import { type Pt } from '../geometry'
import * as trig from '../math'

import type { Hydrography } from './types'
import { hydrographyFor } from './window'

/** task 22b (user 2026-12-10): built coast and river banks are mixed stretches, not one long straight kind */
const hyp = (a: Pt, b: Pt) => trig.hypot(a.x - b.x, a.y - b.y)
/** cos of the turn at q (1: straight on, -1: back on itself) */
const cosTurn = (p: Pt, q: Pt, r: Pt) => ((q.x - p.x) * (r.x - q.x) + (q.y - p.y) * (r.y - q.y)) / ((hyp(p, q) * hyp(q, r)) || 1)

// the coastal and bay REF maps' metros
const maps = (): { name: string; h: Hydrography }[] => {
  const out = [REF.arcology, REF.planned, REF.bay, REF.sprawl].map((p, i) => ({ name: `ref ${i}`, h: hydrographyFor(p).h }))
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

})
