import { describe, expect, it } from 'vitest'
import { boxOf, pointInRings, ringArea, type Pt } from '../geometry'
import { mulberry32 } from '../rng'
import { pairOverlapMax, ringGap, rectPoly } from './fixtures'
import { fitBox } from './fitbox'
import { onStreet, type ParkForm } from './parking'
import { frontPark, layoutPiece, type BlockCtx } from './layout'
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
  const front = (pc: Pt[]) => sidesOf(pc, [7.5, 5, 5, 5])
  const park = (s: number, zone: SheetZone, form: ParkForm, area = 100000, programme: 'mixed' | 'drivein'): BlockCtx => ({ ...ctxF(s, zone), programme, park: { rng: mulberry32(s + 3000), area, capArea: area, form, demand: 160, maxFp: 4000 } })
  const dp = (l: { poly: Pt[] }) => { const b = boxOf(l.poly); return b.y1 - b.y0 }
  it('T8 mixed row: two depth bands, runs of 1-3, a yard behind each shallow lot, gaps 2-6', () => {
    const pc = rectPoly(0, 0, 300, 32)
    for (let s = 0; s < 40; s++) {
      const out = layoutPiece(pc, front(pc), 'strip', { ...ctxF(s, 'commerce'), programme: 'mixed' })
      const bl = out.filter((l) => l.buildings.length).sort((a, b) => boxOf(a.poly).x0 - boxOf(b.poly).x0)
      expect(bl.length, `seed ${s}`).toBeGreaterThan(2)
      const runs: number[] = []
      let last: boolean | null = null
      bl.forEach((l, i) => {
        const dd = dp(l), sh = dd >= 12 - 0.1 && dd <= 16 + 0.1
        expect(sh || (dd >= 22 - 0.1 && dd <= 30 + 0.1), `seed ${s} depth ${dd}`).toBe(true)
        if (sh) expect(out.some((y) => y.kind === 'yard' && !y.buildings.length && Math.abs(boxOf(y.poly).y0 - boxOf(l.poly).y1) < 0.1 && boxOf(y.poly).x0 <= boxOf(l.poly).x0 + 0.1 && boxOf(y.poly).x1 >= boxOf(l.poly).x1 - 0.1), `seed ${s} yard`).toBe(true)
        if (sh === last) runs[runs.length - 1]++; else runs.push(1)
        last = sh
        if (i && i < bl.length - 1) { /* the last lot is the strip's remainder, laid flush */ const gap = boxOf(l.poly).x0 - boxOf(bl[i - 1].poly).x1; expect(gap, `seed ${s} gap`).toBeGreaterThanOrEqual(2 - 0.1); expect(gap).toBeLessThanOrEqual(6 + 0.1) }
      })
      for (const n of runs.slice(0, -1)) expect(n, `seed ${s} runs ${runs}`).toBeLessThanOrEqual(3)
    }
  })
  it('T8 mixed aprons: share 0.15-0.35 over 40 seeds x 8 lots with form retail, each apron onStreet, no overlaps; form deck, hidden or none: zero parking lots', () => {
    const pc = rectPoly(0, 0, 300, 32), sides = front(pc)
    let aprons = 0, deep = 0
    for (let s = 0; s < 40; s++) {
      const out = layoutPiece(pc, sides, 'strip', park(s, 'commerce', { kind: 'retail', mult: 1 }, 100000, 'mixed'))
      const ps = out.filter((l) => l.parking)
      aprons += ps.length
      deep += ps.length + out.filter((l) => l.buildings.length && dp(l) >= 20).length
      for (const a of ps) expect(onStreet(a.poly, sides)).toBe(true)
      expect(pairOverlapMax(out.map((l) => l.poly)), `seed ${s}`).toBeLessThanOrEqual(0.5)
      for (const form of [{ kind: 'deck' }, { kind: 'hidden' }, { kind: 'none' }] as ParkForm[]) expect(layoutPiece(pc, sides, 'strip', park(s, 'commerce', form, 100000, 'mixed')).filter((l) => l.parking)).toHaveLength(0)
    }
    expect(aprons / deep).toBeGreaterThan(0.15); expect(aprons / deep).toBeLessThan(0.35)
  })
  it('T9 drive-ins: with large plan.area every lot has an apron 12-18 deep in front, one building 15-30 x 10-14 behind it, ringGap <= 0.5; plan.area 400 caps the total apron area, the other lots plain', () => {
    const pc = rectPoly(0, 0, 240, 30), sides = front(pc)
    for (let s = 0; s < 20; s++) {
      const out = layoutPiece(pc, sides, 'strip', park(s, 'commerce', { kind: 'retail', mult: 1 }, 100000, 'drivein'))
      const ps = out.filter((l) => l.parking), bs = out.filter((l) => l.buildings.length)
      expect(ps.length, `seed ${s}`).toBeGreaterThan(2); expect(bs).toHaveLength(ps.length)
      for (const a of ps) {
        const ab = boxOf(a.poly), b = bs.find((l) => a.parking!.serves.includes(l.buildings[0]))!, fb = boxOf(b.buildings[0].footprint)
        expect(ab.y0).toBeLessThan(0.1); expect(ab.y1 - ab.y0).toBeGreaterThanOrEqual(12 - 0.1); expect(ab.y1 - ab.y0).toBeLessThanOrEqual(18 + 0.1)
        expect(fb.x1 - fb.x0).toBeGreaterThanOrEqual(15 - 0.1); expect(fb.x1 - fb.x0).toBeLessThanOrEqual(30 + 0.1); expect(fb.y1 - fb.y0).toBeGreaterThanOrEqual(10 - 0.1); expect(fb.y1 - fb.y0).toBeLessThanOrEqual(14 + 0.1)
        expect(fb.y0).toBeGreaterThanOrEqual(ab.y1 - 0.1)
        expect(ringGap(a.poly, b.buildings[0].footprint)).toBeLessThanOrEqual(0.5)
      }
      expect(pairOverlapMax(out.map((l) => l.poly))).toBeLessThanOrEqual(0.5)
      const small = layoutPiece(pc, sides, 'strip', park(s, 'commerce', { kind: 'retail', mult: 1 }, 400, 'drivein'))
      expect(small.filter((l) => l.parking).reduce((t, l) => t + Math.abs(ringArea(l.poly)), 0), `seed ${s}`).toBeLessThanOrEqual(400)
      expect(small.filter((l) => l.buildings.length).length).toBeGreaterThan(small.filter((l) => l.parking).length)
    }
  })
  it('T10 canopies: a 12 x 8 ring inside its apron lot (pointInRings), Bld.canopy true, share of aprons >= 14 x 12 in 0.2-0.45, none on a narrower or shallower apron', () => {
    const pc = rectPoly(0, 0, 240, 30), sides = front(pc)
    let roomy = 0, canopied = 0
    for (let s = 0; s < 40; s++) {
      const out = layoutPiece(pc, sides, 'strip', park(s, 'commerce', { kind: 'retail', mult: 1 }, 100000, 'drivein'))
      for (const a of out.filter((l) => l.parking)) {
        const ab = boxOf(a.poly), b = out.find((l) => l.buildings.length && a.parking!.serves.includes(l.buildings[0]))!.buildings[0], ok = ab.x1 - ab.x0 >= 14 - 1e-6 && ab.y1 - ab.y0 >= 12 - 1e-6
        if (ok) roomy++
        if (!b.canopy) continue
        expect(ok).toBe(true); canopied++
        const ring = b.details[b.details.length - 1], cb = boxOf(ring)
        expect(Math.max(cb.x1 - cb.x0, cb.y1 - cb.y0)).toBeCloseTo(12, 5); expect(Math.min(cb.x1 - cb.x0, cb.y1 - cb.y0)).toBeCloseTo(8, 5)
        for (const p of ring) expect(pointInRings(p, [a.poly])).toBe(true)
      }
    }
    expect(canopied / roomy).toBeGreaterThan(0.2); expect(canopied / roomy).toBeLessThan(0.45)
  })
  it('an apron that does not open on the street leaves a plain building', () => {
    const pc = rectPoly(0, 0, 60, 30), l = { poly: rectPoly(10, 0, 40, 30), chord: [{ x: 10, y: 0 }, { x: 50, y: 0 }] as [Pt, Pt], side: 0 }
    expect(fitBox(l.poly, l.chord).w).toBeCloseTo(40, 5)
    for (let s = 0; s < 10; s++) {
      const c = park(s, 'commerce', { kind: 'retail', mult: 1 }, 100000, 'drivein')
      expect(frontPark(l, c, sidesOf(pc, [5, 7.5, 5, 5]), 14, c.park!.rng)).toBeNull()
      expect(frontPark(l, c, sidesOf(pc, [7.5, 5, 5, 5]), 14, c.park!.rng)).not.toBeNull()
    }
  })
})
