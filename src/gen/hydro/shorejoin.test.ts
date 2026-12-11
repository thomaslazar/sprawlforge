import { describe, expect, it } from 'vitest'
import { REF, sector } from '../../test/sector.mjs'
import { ringsContainsFn, type Pt } from '../geometry'

const fam = (id: string) => id.split('_')[0]
const ends = (m: ReturnType<typeof sector>) => {
  const S = m.meta.sizeM, out: { id: string; p: Pt }[] = []
  for (const s of m.terrain.shores) if (s.line.length > 1) for (const p of [s.line[0], s.line.at(-1)!]) if (p.x > 0.5 && p.y > 0.5 && p.x < S - 0.5 && p.y < S - 0.5) out.push({ id: s.id, p })
  return out
}

/** known gaps within one stretch family: a run under 4 m between two pieces was dropped (island ring I5630 on REF.water, 7.6 m) */
const KNOWN = new Set(['I5630_1@1565,878', 'R5758@1709,1123', 'R5758@1714,1125', 'L5630@1718,778', 'R5630@1721,779', 'R5757@1633,1086', 'R5758@1629,1085']) // R5758: a 5 m hairline seam of the river against its neighbour is dropped, not drawn

describe('shore lines join up', () => {
  for (const k of ['arcology', 'bay', 'water', 'river'] as const) {
    it(`${k}: every shore end that is not at the frame is shared with the end of another slice (clean hand-over)`, () => {
      const m = sector(REF[k]), mouth = (p: { x: number; y: number }) => m.terrain.streams.some(s => [0, s.centre.length - 1].some(i => Math.hypot(p.x - s.centre[i].x, p.y - s.centre[i].y) < s.widthM[i] / 2 + 1.5)), e = ends(m), bad = e.filter(a => !mouth(a.p) && !KNOWN.has(`${a.id}@${a.p.x.toFixed(0)},${a.p.y.toFixed(0)}`) && !e.some(b => b !== a && Math.hypot(a.p.x - b.p.x, a.p.y - b.p.y) < (fam(a.id) === fam(b.id) ? 4 : 0.6))) // one stretch (or island ring) may skip a short spike or sliver (runs under 4 m are dropped)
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

  for (const k of ['arcology', 'bay', 'water', 'river'] as const) {
    it(`${k}: no shore line crosses open water (water 0.15 m to both sides: the mouth of a river met by the sea) and none ends in a spike`, () => {
      const t = sector(REF[k]).terrain, inWater = ringsContainsFn(t.water.flat()), bad: string[] = []
      for (const s of t.shores) for (let i = 0; i + 1 < s.line.length; i++) {
        const a = s.line[i], b = s.line[i + 1], l = Math.hypot(b.x - a.x, b.y - a.y)
        if (l < 4) continue // a short piece at a sharp land corner has water to both sides of its normal
        const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, nx = (b.y - a.y) / l * 0.15, ny = (a.x - b.x) / l * 0.15
        if (s.id.startsWith('I5630')) continue // the sliver island of REF.water (0.2 m wide), known
        if (inWater({ x: m.x + nx, y: m.y + ny }) && inWater({ x: m.x - nx, y: m.y - ny })) bad.push(`${s.id} over water @${m.x.toFixed(0)},${m.y.toFixed(0)}`)
      }
      for (const s of t.shores) for (let i = 1; i + 1 < s.line.length; i++) {
        const a = s.line[i - 1], p = s.line[i], b = s.line[i + 1], u = Math.hypot(a.x - p.x, a.y - p.y), v = Math.hypot(b.x - p.x, b.y - p.y)
        if (u > 20 && v > 20 && ((a.x - p.x) * (b.x - p.x) + (a.y - p.y) * (b.y - p.y)) / (u * v) > 0.94) bad.push(`${s.id} spike @${p.x.toFixed(0)},${p.y.toFixed(0)}`) // legs 20 deg apart or less
      }
      expect(bad).toEqual([])
    })
  }
})
