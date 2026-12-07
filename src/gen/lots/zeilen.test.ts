import * as trig from '../math'
import { FULL } from '../../test/sector.mjs'
import { describe, expect, it } from 'vitest'
import { boxOf, ringArea, type Pt } from '../geometry'
import { mulberry32 } from '../rng'
import { accepted } from './fitbox'
import { distToRing, insideOrOn, insideRing, lShape, minWidth, pairOverlapMax, rectPoly, ringGap } from './fixtures'
import { densityClass } from './fabrics'
import type { BlockCtx } from './layout'
import type { SheetZone } from './shapes'
import { offsetSlab, lSlab } from './shapes'
import { entranceFacades, frontLots } from './entrance'
import { layoutPiece } from './layout'
import { sidesOf } from './setback'
import { distToPolyline } from '../terrain/rivers'
import type { Rng } from '../rng'
import { ZEILEN_VARIANTS, drawZeilen, layZeilen, serveFacing, slabDetails, zeilenFronts, type Zeilen, type ZeilenVariant } from './zeilen'

const pc = rectPoly(0, 0, 200, 150), chord: [Pt, Pt] = [pc[0], pc[1]]
const ctx = (seed: number, zone: SheetZone): BlockCtx => ({ zone, density: densityClass(0.5), rng: { lots: mulberry32(seed), shapes: mulberry32(seed + 1000), composites: mulberry32(seed + 2000) } })
const dist = (a: Pt, b: Pt) => trig.hypot(b.x - a.x, b.y - a.y) // the generator's own length: Math.hypot can sit an ulp off it at a whole 20 m
/** `c` with a fabric stream: mulberry32(s + 5000), or with `v` a stub whose weighted() gives `v` and whose pick() gives 12 */
const addFabric = (c: BlockCtx, s: number, v?: ZeilenVariant): BlockCtx => ({ ...c, rng: { ...c.rng, fabric: v ? ({ ...mulberry32(s + 5000), weighted: () => v, pick: () => 12 } as unknown as Rng) : mulberry32(s + 5000) } })
const ccw = (r: Pt[]) => (ringArea(r) < 0 ? [...r].reverse() : r)
const edges = (r: Pt[]) => r.map((p, i): [Pt, Pt] => [p, r[(i + 1) % r.length]])
const len = ([a, b]: [Pt, Pt]) => Math.hypot(b.x - a.x, b.y - a.y)
const longest = (r: Pt[]) => edges(r).reduce((b, e) => (len(e) > len(b) ? e : b))
/** A3: the longest edge; A24: the extent along it (the sum of its segments); A25: the shorter arm's outer edge (the longer is checked by the caller) */
const longSide = (r: Pt[], shape: string): number => {
  if (shape === 'A25') return edges(r).map(len).sort((p, q) => q - p)[1]
  const [a, b] = longest(r), L = len([a, b]), u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L }, xs = r.map((p) => p.x * u.x + p.y * u.y)
  return Math.max(...xs) - Math.min(...xs)
}
/** the A24 extent across its long axis */
const across = (r: Pt[]): number => { const [a, b] = longest(r), L = len([a, b]), ys = r.map((p) => -p.x * (b.y - a.y) / L + p.y * (b.x - a.x) / L); return Math.max(...ys) - Math.min(...ys) }
const rightAngled = (r: Pt[], tol: number) => r.every((p, i) => { const a = r[(i + r.length - 1) % r.length], b = r[(i + 1) % r.length], t = Math.abs(Math.atan2((p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x), (p.x - a.x) * (b.x - p.x) + (p.y - a.y) * (b.y - p.y))) * 180 / Math.PI; return Math.abs(t - 90) <= tol })
/** the sign of the second segment's shift across the slab frame (angle `ang`): the first segment's lower edge sits at the footprint's frame minimum or not */
const shiftSign = (r: Pt[], ang: number): number => { const ys = r.map((p) => -p.x * Math.sin(ang) + p.y * Math.cos(ang)); return Math.abs(ys[0] - Math.min(...ys)) < 1e-6 ? 1 : -1 }
const onGrid = (L: number) => Math.abs(L / 2 - Math.round(L / 2)) < 1e-6

describe('zeilen', () => {
  it('zeilen variant draw', () => { // T23
    const n: Record<string, number> = {}, t: Record<number, number> = {}
    const rng = mulberry32(7); for (let i = 0; i < 2000; i++) { const d = drawZeilen(rng); n[d.variant] = (n[d.variant] ?? 0) + 1; t[d.t] = (t[d.t] ?? 0) + 1 }
    for (const [v, w] of ZEILEN_VARIANTS) expect(Math.abs(n[v] / 2000 - w / 100), v).toBeLessThanOrEqual(0.02)
    for (const k of [11, 12, 13]) expect(Math.abs(t[k] / 2000 - 1 / 3)).toBeLessThanOrEqual(0.04)
    const sub = ['plain', 'offset', 'across'] as const, m: Record<string, number> = {}, r2 = mulberry32(8) // T23 subset clause: 15 / 15 / 10 spread to 0.375 / 0.375 / 0.25
    for (let i = 0; i < 2000; i++) { const d = drawZeilen(r2, [...sub]); m[d.variant] = (m[d.variant] ?? 0) + 1 }
    expect(Object.keys(m).sort()).toEqual([...sub].sort()); for (const [v, w] of [['plain', 0.375], ['offset', 0.375], ['across', 0.25]] as const) expect(Math.abs(m[v] / 2000 - w), v).toBeLessThanOrEqual(0.03)
  })
  it.skipIf(!FULL)('zeilen variants', () => { // T24
    for (const [v] of ZEILEN_VARIANTS) for (let s = 0; s < 40; s++) for (const t of [11, 12, 13]) {
      const z = layZeilen(pc, chord, ctx(s, 'residential'), { variant: v, t }), bs = z.slabs.map((x) => x.b)
      expect(z.variant, `${v} ${s}`).toBe(v) // a 200 x 150 m piece passes every fit test
      expect(bs.length, v).toBeGreaterThanOrEqual(1); expect(pairOverlapMax(bs.map((b) => b.footprint))).toBeLessThanOrEqual(0.5)
      for (const b of bs) {
        expect(insideRing(b.footprint, pc, 0.05), `${v} ${s}`).toBe(true); expect(accepted(ccw(b.footprint)), `${v} ${s}`).toBe(true)
        if (b.shape === 'A11') { const x = boxOf(b.footprint); expect(x.x1 - x.x0).toBeCloseTo(20, 0); expect(x.y1 - x.y0).toBeCloseTo(20, 0); continue }
        const L = longSide(b.footprint, b.shape)
        expect(L).toBeGreaterThanOrEqual(30 - 1e-6); expect(L).toBeLessThanOrEqual(80 + 1e-6)
        if (b.shape === 'A25') { const [p, q] = edges(b.footprint).map(len).sort((x, y) => y - x); expect(p).toBeLessThanOrEqual(80 + 1e-6); expect(q).toBeGreaterThanOrEqual(30 - 1e-6); expect(minWidth(b.footprint)).toBeCloseTo(t, 2) } // arm = t (R50)
        else if (b.shape === 'A24') { expect(L).toBeGreaterThanOrEqual(44 - 1e-6); expect(rightAngled(b.footprint, 1)).toBe(true); expect(across(b.footprint)).toBeCloseTo(t + 3, 6); expect(edges(b.footprint).filter((e) => Math.abs(len(e) - t) < 1e-6)).toHaveLength(2) } // t per segment, 3 m shift: t + 3 across (fitBox's minWidth reads the common band for 2 segments, t - 3)
        else { expect(minWidth(b.footprint)).toBeCloseTo(t, 2); if (v === 'offset') expect(L, `${s}`).toBeLessThan(44) } // offset: every A3 is a short slab
        if (b.shape === 'A3') expect(onGrid(L), `the 2 m grid ${L}`).toBe(true)
      }
      if (v === 'offset') { const signs = new Set(z.slabs.filter((x) => x.b.shape === 'A24').map((x) => shiftSign(x.b.footprint, z.ang))); expect(signs.size).toBeLessThanOrEqual(1) } // one sign per block (R51)
      if (v === 'lpair') { expect(bs).toHaveLength(2); expect(ringGap(bs[0].footprint, bs[1].footprint)).toBeGreaterThan(0) }
    }
  }, 60000)
  it('zeilen variants sit where R51 puts them', () => {
    const at = (v: Parameters<typeof layZeilen>[3]['variant'], s: number) => layZeilen(pc, chord, ctx(s, 'residential'), { variant: v, t: 12 })
    for (let s = 0; s < 20; s++) {
      // lpair: opposite fit-box corners 6 m in, bar 0.6 w capped 80 (w = 200), wing 0.6 d capped 50 (d = 150)
      const [a, b] = at('lpair', s).slabs.map((x) => boxOf(x.b.footprint))
      expect(a.x0).toBeCloseTo(6, 6); expect(a.y0).toBeCloseTo(6, 6); expect(a.x1 - a.x0).toBeCloseTo(80, 6); expect(a.y1 - a.y0).toBeCloseTo(50, 6)
      expect(b.x1).toBeCloseTo(194, 6); expect(b.y1).toBeCloseTo(144, 6)
      // turned 180 degrees, not mirrored: the first L's wing is on the left / low y, so the second's is on the right / high y
      const [f1, f2] = at('lpair', s).slabs.map((x) => x.b.footprint)
      expect(f1[0]).toEqual({ x: 6, y: 6 }); expect(f2[0].x).toBeCloseTo(194, 6); expect(f2[0].y).toBeCloseTo(144, 6); expect(f1[4].x).toBeCloseTo(6 + 12, 6); expect(f1[4].y).toBeCloseTo(56, 6); expect(f2[4].x).toBeCloseTo(194 - 12, 6); expect(f2[4].y).toBeCloseTo(144 - 50, 6)
      // staggered: an even line's slab starts at its run's start (a corner on the piece edge), an odd line's ends at the run's end; the far end is clear of the edge
      const sz = at('staggered', s), st = sz.slabs.filter((x) => x.line !== undefined).sort((p, q) => p.line! - q.line!), c = Math.cos(sz.ang), sn = Math.sin(sz.ang)
      expect(st.length).toBeGreaterThan(1)
      st.forEach((x, i) => {
        const ends = (lo: boolean) => x.b.footprint.filter((p) => Math.abs(p.x * c + p.y * sn - (lo ? x.x0 : x.x1)) < 1e-6), start = i % 2 === 0
        expect(Math.min(...ends(start).map((p) => distToRing(p, pc))), `${s} line ${i} aligned end`).toBeLessThanOrEqual(0.05)
        if (i >= 1 && i + 2 < st.length) expect((start ? 1 : -1) * (st[i + 1].x0 - x.x0), `${s} line ${i} stagger`).toBeGreaterThan(50) // a full-width line: the next one is shifted by run - L >= 90 m (twist moves a run <= 10 m)
      })
      // parkTower: slabs only on the first and last line, the tower >= 20 m from both
      const pt = at('parkTower', s), tw = pt.slabs.find((x) => x.b.shape === 'A11')!
      expect(pt.variant).toBe('parkTower'); const ln = pt.slabs.filter((x) => x.line !== undefined).map((x) => x.line!); expect(ln).toHaveLength(2); expect(ln[1] - ln[0], `${s}`).toBeGreaterThanOrEqual(3) // first and last of >= 4 lines: the lines between carry no slab but count
      for (const x of pt.slabs) if (x !== tw) expect(ringGap(tw.b.footprint, x.b.footprint)).toBeGreaterThanOrEqual(20 - 1e-6)
      // angled: rows twisted exactly 15 deg, a head slab t x min(80, d - 12) = 80 along y, 6 m in from an end, rows 20 m clear of it
      const an = at('angled', s), head = an.slabs.find((x) => x.line === undefined)!, hb = boxOf(head.b.footprint)
      expect(Math.abs(Math.abs(an.ang) - (15 * Math.PI) / 180)).toBeLessThan(1e-9); expect(hb.x1 - hb.x0).toBeCloseTo(12, 6); expect(hb.y1 - hb.y0).toBeCloseTo(80, 6); expect(hb.y0).toBeCloseTo(6, 6)
      expect(Math.min(hb.x0, 200 - hb.x1)).toBeCloseTo(6, 6)
      for (const x of an.slabs) if (x !== head) { expect(ringGap(head.b.footprint, x.b.footprint)).toBeGreaterThanOrEqual(20 - 1e-6); expect(longSide(x.b.footprint, 'A3')).toBeLessThanOrEqual(60 + 1e-6) }
      // across: the slabs run along y (the chord runs along x), twist 0-15 deg
      for (const x of at('across', s).slabs) { const [p, q] = longest(x.b.footprint), ang = Math.abs(Math.atan2(q.y - p.y, q.x - p.x)); expect(Math.abs(ang - Math.PI / 2), `${s}`).toBeLessThanOrEqual((15 * Math.PI) / 180 + 1e-9) }
      // offset: a slab of L >= 44 is an A24 whose segments are equal (2 m grid)
      for (const x of at('offset', s).slabs.filter((q) => q.b.shape === 'A24')) { const f = x.b.footprint, n = f.length / 4, seg = edges(f).filter((_, i) => i % 2 === 0 && i < 2 * n).map(len); expect(Math.max(...seg) - Math.min(...seg)).toBeLessThan(1e-6); expect(onGrid(seg[0])).toBe(true) }
    }
  })
  it('a piece under a variant fit test is laid plain', () => {
    const small = rectPoly(0, 0, 90, 70)
    for (const v of ['lpair', 'angled', 'parkTower'] as const) expect(layZeilen(small, [small[0], small[1]], ctx(3, 'residential'), { variant: v, t: 12 }).slabs).toEqual(layZeilen(small, [small[0], small[1]], ctx(3, 'residential'), { variant: 'plain', t: 12 }).slabs)
  })
  it.skipIf(!FULL)('zeilen variants on an L-shaped piece stay inside it', () => {
    const L = lShape(200, 150, 80)
    for (const [v] of ZEILEN_VARIANTS) for (let s = 0; s < 20; s++) for (const x of layZeilen(L, [L[0], L[1]], ctx(s, 'residential'), { variant: v, t: 12 }).slabs) expect(insideRing(x.b.footprint, L, 0.05), `${v} ${s}`).toBe(true)
  })
  it('slab details: stairwells on the entrance side, balconies opposite', () => { // T25 unit
    const fp = rectPoly(0, 0, 60, 12), d = slabDetails(fp, 'A3', 2) // entrance north (y = 12); both ring kinds are 6 m2: tell them apart by side
    const stair = d.filter((r) => r.every((p) => p.y >= 6)), balc = d.filter((r) => r.every((p) => p.y < 6))
    expect(stair).toHaveLength(3); expect(balc).toHaveLength(15)
    for (const r of stair) for (const p of r) { expect(p.y).toBeGreaterThanOrEqual(10 - 1e-6); expect(insideOrOn(p, fp, 0.05)).toBe(true) }
    for (const r of balc) for (const p of r) expect(p.y).toBeLessThanOrEqual(1.5 + 1e-6)
  })
  it('slab details: A24 per segment, A25 on both arms', () => {
    const z = layZeilen(pc, chord, ctx(1, 'residential'), { variant: 'offset', t: 12 }), a24 = z.slabs.find((x) => x.b.shape === 'A24')!.b.footprint, n = a24.length / 4
    const d = slabDetails(a24, 'A24', 0)
    expect(d.length).toBeGreaterThan(n); for (const r of d) for (const p of r) expect(insideOrOn(p, a24, 0.05)).toBe(true)
    const l = layZeilen(pc, chord, ctx(1, 'residential'), { variant: 'lpair', t: 12 }).slabs[0].b.footprint, e = slabDetails(l, 'A25', 2)
    for (const r of e) for (const p of r) expect(insideOrOn(p, l, 0.05)).toBe(true)
    const b = boxOf(l) // bar 80, wing 50: 3 + 2 stairwells inside, 20 + 12 balconies outside
    expect(e).toHaveLength(Math.floor((80 - 12) / 20) + Math.floor((50 - 12) / 20) + 20 + 12); expect(b.x1 - b.x0).toBeCloseTo(80, 6)
  })
  it('slab details follow the entrance side (axis-aligned slabs)', () => {
    const stairs = (rs: Pt[][]) => rs.map(boxOf).filter((x) => Math.abs(x.x1 - x.x0 - 3) < 1e-6) // 3 x 2 rings; balconies are 4 wide
    const a = offsetSlab(60, 12, 3, 1), yo = [0, 3, 0] // segment bottoms: 0, 3, 0
    const bottom = stairs(slabDetails(a, 'A24', 0)), top = stairs(slabDetails(a, 'A24', 10)) // n = 3: edge 2k = bottom of segment k, 10 = top of segment 0
    expect(bottom).toHaveLength(3); expect(top).toHaveLength(3)
    bottom.sort((p, q) => p.x0 - q.x0); top.sort((p, q) => p.x0 - q.x0)
    yo.forEach((y, k) => { expect(bottom[k].y0).toBeCloseTo(y, 6); expect(bottom[k].y1).toBeCloseTo(y + 2, 6); expect(top[k].y1).toBeCloseTo(y + 12, 6); expect(top[k].y0).toBeCloseTo(y + 10, 6) })
    const l = lSlab(60, 40, 12), inner = stairs(slabDetails(l, 'A25', 2)), outer = stairs(slabDetails(l, 'A25', 0))
    expect(inner.some((x) => Math.abs(x.y1 - 12) < 1e-6)).toBe(true); expect(outer.some((x) => Math.abs(x.y0) < 1e-6 && x.y1 <= 2 + 1e-6)).toBe(true)
    expect(inner.every((x) => x.y0 > 2 - 1e-6 || x.x1 <= 12 + 1e-6)).toBe(true) // inner stairs sit inside the corner of the L, not on the outer bar edge
    const sg = offsetSlab(60, 12, 3, -1); expect(sg[0]).toEqual({ x: 0, y: 3 }); expect(sg).toContainEqual({ x: 20, y: 0 }) // the other shift
  })
  it('zeilen fronts pair facing lines 16-22 m apart', () => {
    for (let s = 0; s < 40; s++) { const z = layZeilen(pc, chord, ctx(s, 'residential'), { variant: 'plain', t: 12 }), { fronts, pairs } = zeilenFronts(z, pc, sidesOf(pc, pc.map(() => 7.5)))
      for (const [i, j] of pairs) { const a = fronts[i].facades[0], b = fronts[j].facades[0], clear = Math.abs((b.a.x - a.a.x) * a.n.x + (b.a.y - a.a.y) * a.n.y)
        expect(clear).toBeGreaterThanOrEqual(16 - 1e-6); expect(clear).toBeLessThanOrEqual(22 + 1e-6); expect(a.n.x * b.n.x + a.n.y * b.n.y).toBeLessThanOrEqual(-0.99) }
      for (const f of fronts) expect(f.b.entrance).toBeDefined() }
  })
  it('zeilen line gaps alternate front-to-front 16-22 m and back-to-back 10-14 m', () => { // Task 15b (g): R50 amended 2026-10-23 (and fix round 1)
    let gaps = 0, turns = 0, firstFront = 0, firsts = 0
    for (let s = 0; s < 140; s++) {
      const z = layZeilen(pc, chord, ctx(s, 'residential'), { variant: 'plain', t: 12 }), byLine = new Map(z.slabs.filter((x) => x.line !== undefined).map((x) => [x.line!, x]))
      const kind = new Map<number, 'front' | 'back'>()
      for (const [k, a] of byLine) {
        const b = byLine.get(k + 1)
        if (!b) continue
        const clear = b.y0 - a.y1, front = clear >= 16 - 0.01 && clear <= 22 + 0.01, back = clear >= 10 - 0.01 && clear <= 14 + 0.01
        expect(front || back, `seed ${s} line ${k}: ${clear.toFixed(2)} m clear`).toBe(true)
        kind.set(k, front ? 'front' : 'back'); gaps++
      }
      // fix round 1: the kinds alternate, except that the gap before the last slab may flip to front-to-front so that slab pairs; two back-to-back gaps never meet (a slab between them would face one)
      const last = Math.max(...kind.keys())
      for (const [k, v] of kind) if (kind.has(k + 1)) { expect(kind.get(k + 1) !== v || (v === 'front' && k + 1 === last), `seed ${s} gaps ${k}, ${k + 1}: ${v}, ${kind.get(k + 1)}`).toBe(true); turns++ }
      if (kind.has(0)) { firsts++; if (kind.get(0) === 'front') firstFront++ }
    }
    expect(gaps).toBeGreaterThan(300); expect(turns).toBeGreaterThan(100)
    // the first gap's kind is drawn (chance 0.5), but an end slab without room for its row pairs instead (fix round 1): on this 150 m deep piece the first gap comes out front-to-front
    expect(firstFront, `${firstFront} of ${firsts} first gaps front-to-front`).toBeGreaterThan(firsts / 2)
  })
  it.skipIf(!FULL)('zeilenFronts pairs the slabs facing across a front-to-front gap', () => { // Task 15b (h): >= 80 % of the frame slabs with a facing neighbour at a 16-22 m gap pair
    const share = (v?: ZeilenVariant) => {
      let want = 0, got = 0
      for (let s = 0; s < 140; s++) {
        const c = addFabric(ctx(s, 'residential'), s), z = layZeilen(pc, chord, c, v ? { variant: v, t: 12 } : drawZeilen(c.rng.fabric!)), { fronts, pairs } = zeilenFronts(z, pc, sidesOf(pc, pc.map(() => 7.5)))
        const frame = z.slabs.filter((x) => x.line !== undefined && x.b.shape !== 'A11'), paired = new Set(pairs.flatMap(([i, j]) => [fronts[i].b, fronts[j].b]))
        for (const a of frame) {
          for (const n of [frame.find((x) => x.line === a.line! + 1), frame.find((x) => x.line === a.line! - 1)]) {
            if (!n) continue
            const [lo, hi] = n.line! > a.line! ? [a, n] : [n, a], clear = hi.y0 - lo.y1, ov = Math.min(lo.x1, hi.x1) - Math.max(lo.x0, hi.x0)
            if (clear >= 16 - 0.01 && clear <= 22 + 0.01 && ov >= 10) { want++; if (paired.has(a.b)) got++; break }
          }
        }
      }
      return { want, got }
    }
    const plain = share('plain'), all = share()
    console.log(`Task 15b (h): plain ${plain.got} of ${plain.want} paired, all variants ${all.got} of ${all.want}`)
    expect(plain.want).toBeGreaterThan(100); expect(plain.got / plain.want).toBeGreaterThanOrEqual(0.8)
    expect(all.got / all.want).toBeGreaterThanOrEqual(0.8)
  })
  it('a slab facing a lot in its gap is served by it; one left unserved parks the block underground', () => { // Task 15b part 3 (T26 amended 2026-10-23)
    // A (y 0-12) enters on +y and has its single row 1-12 m off; B (y 26-38) enters on -y, 14 m clear of A: the row lies 2 m in front of B
    const A = { shape: 'A3', footprint: rectPoly(0, 0, 60, 12), details: [], entrance: 2 }, B = { shape: 'A3', footprint: rectPoly(0, 26, 60, 12), details: [], entrance: 0 }
    const pc2 = rectPoly(-30, -30, 120, 100), sd = sidesOf(pc2, pc2.map(() => 7.5)), fa = entranceFacades(A), fb = entranceFacades(B)
    const lots = frontLots([fa], [], pc2, sd, mulberry32(1))
    expect(lots).toHaveLength(1); expect(lots[0].parking!.serves).toEqual([A])
    expect(serveFacing([fa, fb], [A, B], lots)).toBe(true)
    expect(lots[0].parking!.serves).toEqual([A, B])
    // C (y 60-72) faces nothing within 3 m: the block cannot park all, so none
    const C = { shape: 'A3', footprint: rectPoly(0, 60, 60, 12), details: [], entrance: 0 }, l2 = frontLots([fa], [], pc2, sd, mulberry32(1))
    expect(serveFacing([fa, fb, entranceFacades(C)], [A, B, C], l2)).toBe(false)
  })
  it('the pairing keeps the grouping with more kept pairs', () => {
    // lines at y-centres 0, 18, 46, 64 (t 12): 1+2 and 3+4 are 6 m and 6 m clear (too close), 2+3 is 16 m: the 2+3 grouping keeps 1 pair, the 1+2 grouping 0
    const z: Zeilen = { variant: 'plain', t: 12, ang: 0, slabs: [0, 18, 46, 64].map((y, k) => ({ b: { shape: 'A3', footprint: rectPoly(0, y, 60, 12), details: [] }, line: k, x0: 0, x1: 60, y0: y, y1: y + 12 })) }
    expect(zeilenFronts(z, rectPoly(-20, -40, 100, 160), sidesOf(rectPoly(-20, -40, 100, 160), [7.5, 7.5, 7.5, 7.5])).pairs).toEqual([[1, 2]])
  })
  it('offset pairs keep an equal gap at every segment', () => {
    let seen = 0
    for (let s = 0; s < 40; s++) { const z = layZeilen(pc, chord, ctx(s, 'residential'), { variant: 'offset', t: 12 }), { fronts, pairs } = zeilenFronts(z, pc, sidesOf(pc, pc.map(() => 7.5)))
      for (const [i, j] of pairs) { const fa = fronts[i].facades, fb = fronts[j].facades
        if (fa.length < 2 || fb.length < 2) continue
        seen++
        const mid = (f: { a: Pt; b: Pt }) => ({ x: (f.a.x + f.b.x) / 2, y: (f.a.y + f.b.y) / 2 })   // facing segment = the one nearest along the facade, by midpoint (the two rings run opposite ways, so their `a` ends are not facing)
        const gaps = fa.map((a) => { const ma = mid(a), off = (x: { a: Pt; b: Pt }) => Math.abs((mid(x).x - ma.x) * a.n.y - (mid(x).y - ma.y) * a.n.x), b = fb.reduce((m, x) => (off(x) < off(m) ? x : m)); return Math.abs((mid(b).x - ma.x) * a.n.x + (mid(b).y - ma.y) * a.n.y) })
        for (const g of gaps) expect(g, `seed ${s}`).toBeCloseTo(gaps[0], 2) } }
    expect(seen).toBeGreaterThan(0)                                                                                     // not vacuous: stepped pairs occur
  })
  it.skipIf(!FULL)('zeilen details sit on the entrance side', () => {                  // T25 unit
    for (let s = 0; s < 40; s++) for (const [v] of ZEILEN_VARIANTS) {
      const out = layoutPiece(pc, sidesOf(pc, pc.map(() => 7.5)), 'zeilen', addFabric(ctx(s, 'residential'), s, v))
      for (const b of out.flatMap((l) => l.buildings)) {
        if (b.shape === 'A11') { expect(b.details).toEqual([]); continue }
        const fs = entranceFacades(b), stairs = b.details.filter((r) => fs.facades.some((f) => r.every((p) => distToPolyline(p, [f.a, f.b]) <= 2.05)))
        expect(stairs.length, `${v} ${s}`).toBe(fs.facades.reduce((n, f) => n + Math.floor(dist(f.a, f.b) / 20), 0))
        for (const r of b.details) for (const p of r) expect(insideOrOn(p, b.footprint, 0.05)).toBe(true) } }
  })
})
