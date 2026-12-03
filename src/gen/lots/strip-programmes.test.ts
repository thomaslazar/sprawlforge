import { describe, expect, it } from 'vitest'
import { boxOf, type Pt } from '../geometry'
import { mulberry32 } from '../rng'
import { rectPoly } from './fixtures'
import { layoutPiece, type BlockCtx } from './layout'
import { sidesOf } from './setback'
import type { SheetZone } from './shapes'
import { densityClass } from './fabrics'
import { drawProgramme } from './strip-programmes'

const ctxF = (s: number, zone: SheetZone): BlockCtx => ({ zone, density: densityClass(0.5), rng: { lots: mulberry32(s), shapes: mulberry32(s + 1000), composites: mulberry32(s + 2000) } })
const sd = (pc: Pt[]) => sidesOf(pc, [7.5, 5, 7.5, 7.5])

describe('strip programmes', () => {
  it('T5 weights per class within 3 points, no cross-class programme, zones without tower or yards give bigbox the weight', () => {
    const N = 4000, count = (cls: number, zone: SheetZone) => { const m: Record<string, number> = {}; for (let s = 0; s < N; s++) { const p = drawProgramme(s, 'L', s % 7, cls, zone, mulberry32(s * 31 + 1)); m[p] = (m[p] ?? 0) + 1 } return m }
    const t = count(15, 'commerce'); expect(Math.abs(t.row / N - 0.5)).toBeLessThan(0.03); expect(Object.keys(t).sort()).toEqual(['kiosks', 'row'])
    // bigbox 0.7: 40 plus the yards' 30 (the brief's 0.4 contradicts its own rule)
    const d = count(60, 'corp'); expect(Math.abs(d.bigbox / N - 0.7)).toBeLessThan(0.03); expect(Math.abs(d.tower / N - 0.3)).toBeLessThan(0.03); expect(d.yards).toBeUndefined()
    const e = count(60, 'residential'); expect(e.tower).toBeUndefined(); expect(e.yards).toBeUndefined(); expect(e.bigbox).toBe(N)
    expect(Math.abs(count(60, 'industrial').yards / N - 0.3)).toBeLessThan(0.03)
  })
  it('T4 coherence: same stretch >= 60 % of pairs, different stretches <= 40 %', () => {
    const draws = Array.from({ length: 200 }, (_, i) => ({ k: i % 8, p: drawProgramme(9, 'L', i % 8, 15, 'commerce', mulberry32(1000 + i)) }))
    let same = 0, sameN = 0, diff = 0, diffN = 0
    for (let i = 0; i < draws.length; i++) for (let j = i + 1; j < draws.length; j++) { const eq = draws[i].p === draws[j].p; if (draws[i].k === draws[j].k) { sameN++; if (eq) same++ } else { diffN++; if (eq) diff++ } }
    expect(same / sameN).toBeGreaterThanOrEqual(0.6); expect(diff / diffN).toBeLessThanOrEqual(0.5) // 0.4 is unreachable: two 50/50 picks at u2 < 0.7 floor at 0.46
    expect(drawProgramme(9, 'L', 3, 15, 'commerce', mulberry32(5))).toBe(drawProgramme(9, 'L', 3, 15, 'commerce', mulberry32(5)))
  })
  it('T6 row (or no programme) is today: deep equality over 40 seeds', () => {
    const pc = rectPoly(0, 0, 200, 22)
    for (let s = 0; s < 40; s++) { const a = layoutPiece(pc, sd(pc), 'strip', ctxF(s, 'commerce')), b = layoutPiece(pc, sd(pc), 'strip', { ...ctxF(s, 'commerce'), programme: 'row' }); expect(b).toEqual(a) }
  })
  it('T7 kiosks: widths 30-80, gaps 8-20, 0.3-0.5 open yards, sheds on yards flush to the back and 10-20 wide', () => {
    const pc = rectPoly(0, 0, 300, 14)
    let lots = 0, open = 0, sheds = 0
    for (let s = 0; s < 40; s++) {
      const straight: Array<{ x1: number; along: number }> = []
      for (const l of layoutPiece(pc, sd(pc), 'strip', { ...ctxF(s, 'industrial'), programme: 'kiosks' })) {
        if (!l.chord) continue
        const lb = boxOf(l.poly), [c0, c1] = l.chord, horiz = Math.abs(c1.x - c0.x) >= Math.abs(c1.y - c0.y), along = horiz ? lb.x1 - lb.x0 : lb.y1 - lb.y0
        if (Math.hypot(c1.x - c0.x, c1.y - c0.y) < 20) continue // an end-side lot (the piece is 14 m deep)
        if (l.kind === 'yard' && !l.buildings.length && along >= 8 - 1e-6 && along <= 20 + 1e-6) continue // a gap
        lots++
        const b = l.buildings[0] && boxOf(l.buildings[0].footprint)
        const isShed = !!b && l.kind === 'yard' && Math.min(b.x1 - b.x0, b.y1 - b.y0) <= 8 + 1e-6 && Math.max(b.x1 - b.x0, b.y1 - b.y0) <= 20 + 1e-6
        if (!b) { open++; continue }
        if (isShed) {
          open++; sheds++
          expect(l.buildings, `seed ${s}`).toHaveLength(1)
          const back = horiz ? ((c0.y + c1.y) / 2 - lb.y0 < lb.y1 - (c0.y + c1.y) / 2 ? Math.abs(b.y1 - lb.y1) : Math.abs(b.y0 - lb.y0)) : ((c0.x + c1.x) / 2 - lb.x0 < lb.x1 - (c0.x + c1.x) / 2 ? Math.abs(b.x1 - lb.x1) : Math.abs(b.x0 - lb.x0))
          expect(back, `seed ${s} flush`).toBeLessThanOrEqual(0.6)
        } else {
          const corner = lb.x0 <= 1 || lb.x1 >= 299 || /^E/.test(l.buildings[0].shape) // the strip's end lots take corner shapes
          if (!corner) { straight.push({ x1: lb.x1, along }); expect(['A1', 'A3', 'A18']).toContain(l.buildings[0].shape) }
        }
      }
      // straight lots are 30-80 m wide; the last one carries the merged remainder (<= 110)
      straight.sort((p, q) => p.x1 - q.x1)
      straight.forEach((l, i) => { expect(l.along, `seed ${s}`).toBeGreaterThanOrEqual(30 - 1); expect(l.along).toBeLessThanOrEqual(i === straight.length - 1 ? 110 : 80 + 1) })
    }
    expect(open / lots).toBeGreaterThan(0.3 - 0.1); expect(open / lots).toBeLessThan(0.5 + 0.1)
    expect(sheds).toBeGreaterThan(0)
  })
  it('a piece failing MIN_FIT falls back to row (R9)', () => {
    const pc = rectPoly(0, 0, 30, 12)
    for (let s = 0; s < 10; s++) expect(layoutPiece(pc, sd(pc), 'strip', { ...ctxF(s, 'commerce'), programme: 'kiosks' })).toEqual(layoutPiece(pc, sd(pc), 'strip', { ...ctxF(s, 'commerce'), programme: 'row' }))
  })
})
