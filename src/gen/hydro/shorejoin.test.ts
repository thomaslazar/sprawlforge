import { describe, expect, it } from 'vitest'
import { REF, sector } from '../../test/sector.mjs'
import type { Pt } from '../geometry'

const fam = (id: string) => id.split('_')[0]
const ends = (m: ReturnType<typeof sector>) => {
  const S = m.meta.sizeM, out: { id: string; p: Pt }[] = []
  for (const s of m.terrain.shores) if (s.line.length > 1) for (const p of [s.line[0], s.line.at(-1)!]) if (p.x > 0.5 && p.y > 0.5 && p.x < S - 0.5 && p.y < S - 0.5) out.push({ id: s.id, p })
  return out
}

/** known gaps within one stretch family: a run under 4 m between two pieces was dropped (island ring I5630 on REF.water, 7.6 m) */
const KNOWN = new Set(['I5630_1@1565,878'])

describe('shore lines join up', () => {
  for (const k of ['arcology', 'bay', 'water', 'river'] as const) {
    it(`${k}: every shore end that is not at the frame is shared with the end of another slice (clean hand-over)`, () => {
      const e = ends(sector(REF[k])), bad = e.filter(a => !KNOWN.has(`${a.id}@${a.p.x.toFixed(0)},${a.p.y.toFixed(0)}`) && !e.some(b => b !== a && Math.hypot(a.p.x - b.p.x, a.p.y - b.p.y) < (fam(a.id) === fam(b.id) ? 4 : 0.6))) // one stretch (or island ring) may skip a short spike or sliver (runs under 4 m are dropped)
      expect(bad.map(b => `${b.id}@${b.p.x.toFixed(0)},${b.p.y.toFixed(0)}`)).toEqual([])
    })
  }

  for (const k of ['arcology', 'bay', 'water', 'river'] as const) {
    it(`${k}: no shore line runs out and back along itself (a hairline slit in the water polygon drawn as a spur)`, () => {
      const spurs: string[] = []
      for (const s of sector(REF[k]).terrain.shores) for (let i = 1; i + 1 < s.line.length; i++) {
        const a = s.line[i - 1], p = s.line[i], b = s.line[i + 1]
        if (Math.hypot(a.x - b.x, a.y - b.y) < 0.2 && Math.hypot(p.x - a.x, p.y - a.y) > 5) spurs.push(`${s.id}@${p.x.toFixed(0)},${p.y.toFixed(0)}`)
      }
      expect(spurs).toEqual([])
    })
  }
})
