import { FULL } from '../../test/sector.mjs'
import { describe, expect, it } from 'vitest'
import { boxOf, ringArea, ringCentroid, type Pt } from '../geometry'
import { mulberry32 } from '../rng'
import { boxRing, fitBox } from './fitbox'
import { connectedOrStub, distToRing, droppedEnd, extensionFaults, insideRing, lShape, minWidth, nearFacade, pairOverlapMax, obstructedAt, rectPoly, ringGap, streetSegs, stubDrives } from './fixtures'
import { axisOf, edgeContact, entranceFacades, estateDrives, frontLots, shortEnds } from './entrance'
import { layZeilen, zeilenFronts, type ZeilenVariant } from './zeilen'
import type { Rng } from '../rng'
import { VACANT, buildLot, carve, cleanEstate, courtyardLot, driveways, garageRow, layoutPiece, lotKind, officeParkOk, organicEdge, type BlockCtx, type LotOut } from './layout'
import type { FitBox } from './fitbox'
import { frontSide, planFor, type ParkForm } from './parking'
import { SETBACK, sidesOf } from './setback'
import { distToPolyline } from '../terrain/rivers'
import { simpleParts } from './strips'
import { onStreet } from './parking'
import { densityClass } from './fabrics'
import type { DensityClass, SheetZone } from './shapes'

const piece = rectPoly(0, 0, 160, 120)
const sides = sidesOf(piece, piece.map(() => 7.5))
const ctx = (seed: number, zone: SheetZone): BlockCtx => ({ zone, density: densityClass(0.5), rng: { lots: mulberry32(seed), shapes: mulberry32(seed + 1000), composites: mulberry32(seed + 2000) } })
const FABRICS = ['perimeter', 'terrace', 'shophouse', 'rows', 'zeilen', 'detached', 'villas', 'tower-park', 'podium', 'bigbox', 'sheds', 'plaza', 'garage', 'strip', 'blockfill', 'officepark'] as const
const gapBox = (a: Pt[], b: Pt[]) => { const p = boxOf(a), q = boxOf(b); return Math.hypot(Math.max(0, p.x0 - q.x1, q.x0 - p.x1), Math.max(0, p.y0 - q.y1, q.y0 - p.y1)) }

describe('layoutPiece', () => {
  it.skipIf(!FULL)('every fabric keeps buildings inside their lots and lots inside the piece', () => {
    for (const f of FABRICS) for (let s = 0; s < 10; s++) {
      const out = layoutPiece(piece, sides, f, ctx(s, f === 'bigbox' || f === 'sheds' ? 'industrial' : 'residential'))
      for (const l of out) { expect(insideRing(l.poly, piece, 0.05), f).toBe(true); for (const b of l.buildings) expect(insideRing(b.footprint, l.poly, 0.05), `${f} ${b.shape}`).toBe(true) }
      expect(pairOverlapMax(out.filter((l) => l.kind !== 'pool').map((l) => l.poly)), f).toBeLessThanOrEqual(0.5)
    }
  })
  it.skipIf(!FULL)('non-rectangular pieces keep buildings inside their lots and lots inside the piece', () => {
    const P = (...a: number[][]): Pt[] => a.map(([x, y]) => ({ x, y }))
    const trap = P([0, 0], [160, 0], [160 - 120 / Math.tan((70 * Math.PI) / 180), 120], [0, 120]) // one 70 degree end
    const reflex = P([0, 0], [160, 0], [160, 60], [90, 60], [90, 120], [0, 120])
    for (const pc of [trap, reflex]) for (const f of FABRICS) for (let s = 0; s < 5; s++) {
      const out = layoutPiece(pc, sidesOf(pc, pc.map(() => 7.5)), f, ctx(s, f === 'bigbox' || f === 'sheds' ? 'industrial' : 'residential'))
      for (const l of out) { expect(insideRing(l.poly, pc, 0.05), f).toBe(true); for (const b of l.buildings) expect(insideRing(b.footprint, l.poly, 0.05), `${f} ${b.shape}`).toBe(true) }
    }
  })
  it('perimeter 90 degree corners carry an A4', () => {
    for (let s = 0; s < 5; s++) {
      const a4 = layoutPiece(piece, sides, 'perimeter', ctx(s, 'residential')).flatMap((l) => l.buildings).filter((b) => b.shape === 'A4')
      expect(a4.length, `seed ${s}`).toBe(4)
    }
  })
  it('podium keeps a 40 m floor on a small piece', () => {
    const small = rectPoly(0, 0, 42, 42)
    for (let s = 0; s < 5; s++) {
      const b = layoutPiece(small, sidesOf(small, small.map(() => 7.5)), 'podium', ctx(s, 'corp'))[0].buildings[0], x = boxOf(b.footprint)
      expect(x.x1 - x.x0, `seed ${s}`).toBeGreaterThanOrEqual(40 - 1e-6); expect(x.y1 - x.y0).toBeGreaterThanOrEqual(40 - 1e-6)
    }
  })
  it('podium: a template whose box is 0.2-0.45 of the fit box, at most 90 m a side, towers inside it, the rest plaza or green (user review)', () => {
    const big = rectPoly(0, 0, 220, 200)
    for (const [pc, zone, rest] of [[piece, 'corp', 'plaza'], [big, 'commerce', 'plaza'], [piece, 'residential', 'green']] as const) for (let s = 0; s < 10; s++) {
      const out = layoutPiece(pc, sidesOf(pc, pc.map(() => 7.5)), 'podium', ctx(s, zone)), b = out[0].buildings[0], x = boxOf(b.footprint), fb = boxOf(pc)
      expect(b.shape).toBe('A19')
      expect(Math.max(x.x1 - x.x0, x.y1 - x.y0), `seed ${s}`).toBeLessThanOrEqual(90 + 1e-6)
      const share = ((x.x1 - x.x0) * (x.y1 - x.y0)) / ((fb.x1 - fb.x0) * (fb.y1 - fb.y0)) // the podium's box; an L, U or D fills less of it
      if (pc === piece) { expect(share, `seed ${s}`).toBeGreaterThanOrEqual(0.2); expect(share).toBeLessThanOrEqual(0.45) }
      for (const t of b.details) expect(insideRing(t, b.footprint, 0.05), `seed ${s}`).toBe(true)
      expect(out[0].kind).toBe(rest)
    }
  })
  it('podium follows the block form', () => {
    const withFabric = (s: number, zone: SheetZone): BlockCtx => ({ ...ctx(s, zone), rng: { ...ctx(s, zone).rng, fabric: mulberry32(s + 5000) } })
    const pc = rectPoly(0, 0, 100, 80), area = 96 * 76 // inset 2 m: 2 towers
    let form = 0
    for (let s = 0; s < 200; s++) {
      const out = layoutPiece(pc, sidesOf(pc, pc.map(() => 7.5)), 'podium', withFabric(s, 'corp')), b = out[0].buildings[0]
      expect(b.shape).toBe('A19')
      if (out.length === 1 && Math.abs(ringArea(b.footprint)) < 0.6 * area) continue // the box variant: one lot, a small podium (a notched full form keeps well over 0.6)
      form++; expect(insideRing(b.footprint, pc, 0.05)).toBe(true)
      expect(b.details.length).toBeGreaterThanOrEqual(1); expect(b.details.length).toBeLessThanOrEqual(2)
      for (const t of b.details) for (const p of t) expect(distToRing(p, b.footprint)).toBeGreaterThanOrEqual(4 - 0.05)
    }
    expect(Math.abs(form / 200 - 0.8)).toBeLessThanOrEqual(0.06)
  })
  it('podium blockform: full, strip or corner, the rest a plaza or park (R45, user 2026-10-23)', () => {
    const withFabric = (s: number): BlockCtx => ({ ...ctx(s, 'corp'), rng: { ...ctx(s, 'corp').rng, fabric: mulberry32(s + 5000) } })
    const pc = rectPoly(0, 0, 120, 100), sd = sidesOf(pc, pc.map(() => 7.5)), chord: [Pt, Pt] = [{ x: 0, y: 0 }, { x: 120, y: 0 }]
    const fc = frontSide(sd).chord, L = Math.hypot(fc[1].x - fc[0].x, fc[1].y - fc[0].y), u = { x: (fc[1].x - fc[0].x) / L, y: (fc[1].y - fc[0].y) / L }, inward = ringCentroid(pc)
    const nrm = { x: -u.y, y: u.x }, sgn = (inward.x - fc[0].x) * nrm.x + (inward.y - fc[0].y) * nrm.y < 0 ? -1 : 1
    const along = (p: Pt) => (p.x - fc[0].x) * u.x + (p.y - fc[0].y) * u.y, deep = (p: Pt) => sgn * ((p.x - fc[0].x) * nrm.x + (p.y - fc[0].y) * nrm.y) // frontage frame of frontSide's chord
    const span = (q: Pt[], f: (p: Pt) => number) => [Math.min(...q.map(f)), Math.max(...q.map(f))]
    const n = { full: 0, strip: 0, corner: 0, plaza: 0, green: 0 }
    const fitCorners = boxRing(fitBox(rectPoly(2, 2, 116, 96), chord))
    for (let s = 0; s < 60; s++) {
      const out = layoutPiece(pc, sd, 'podium', withFabric(s)), b = out[0].buildings[0]
      expect(b.shape).toBe('A19')
      for (const t of b.details) expect(insideRing(t, b.footprint, 0.05), `seed ${s}`).toBe(true)
      for (const l of out) expect(insideRing(l.poly, pc, 0.05), `seed ${s}`).toBe(true)
      if (out.length === 1) { n.full++; continue }
      expect(out, `seed ${s}`).toHaveLength(2)
      const rest = out[1], r = boxOf(rest.poly), fb = fitBox(b.footprint, chord)
      expect(rest.buildings, `seed ${s}`).toHaveLength(0)
      expect(fb.w, `seed ${s}`).toBeGreaterThanOrEqual(40 - 1e-6); expect(fb.d).toBeGreaterThanOrEqual(40 - 1e-6)
      const [a0, a1] = span(rest.poly, along), [d0, d1] = span(rest.poly, deep), far = span(b.footprint, deep)[1]
      if (a1 - a0 > 119) { // strip: the rest spans the frontage and lies on the far side of it
        n.strip++
        expect(['plaza', 'green'], `seed ${s}`).toContain(rest.kind); n[rest.kind as 'plaza' | 'green']++
        expect(d1, `seed ${s}`).toBeGreaterThan(99.95)
        expect(far / 100, `seed ${s}`).toBeGreaterThanOrEqual(0.55 - 0.02); expect(far / 100).toBeLessThanOrEqual(0.75 + 0.02)
        expect(Math.abs(d0 - far), `seed ${s}`).toBeLessThan(0.1)
      } else { // corner: a plaza in a corner of the piece, 0.3-0.4 of the fit box (116 x 96) a side, at a fit-box corner standing on two street sides
        n.corner++
        expect(rest.kind, `seed ${s}`).toBe('plaza')
        const hit = fitCorners.filter((p) => p.x >= r.x0 - 0.1 && p.x <= r.x1 + 0.1 && p.y >= r.y0 - 0.1 && p.y <= r.y1 + 0.1)
        expect(hit, `seed ${s}`).toHaveLength(1)
        expect(Math.min(hit[0].x, 120 - hit[0].x), `seed ${s}`).toBeLessThanOrEqual(2.5); expect(Math.min(hit[0].y, 100 - hit[0].y)).toBeLessThanOrEqual(2.5)
        const w = r.x1 - r.x0 - 2, d = r.y1 - r.y0 - 2 // the 2 m inset ring lies in the rest too
        expect(w, `seed ${s}`).toBeGreaterThanOrEqual(0.3 * 116 - 2); expect(w).toBeLessThanOrEqual(0.4 * 116 + 2)
        expect(d, `seed ${s}`).toBeGreaterThanOrEqual(0.3 * 96 - 2); expect(d).toBeLessThanOrEqual(0.4 * 96 + 2)
      }
    }
    expect(n.plaza).toBeGreaterThan(0); expect(n.green).toBeGreaterThan(0)
    expect(n.full).toBeGreaterThan(0); expect(n.strip).toBeGreaterThan(0); expect(n.corner).toBeGreaterThan(0)
    const small = rectPoly(0, 0, 50, 50)
    for (let s = 0; s < 30; s++) expect(layoutPiece(small, sidesOf(small, small.map(() => 7.5)), 'podium', withFabric(s)), `seed ${s}`).toHaveLength(1)
  })
  it('organicEdge: notches, chamfers and rounds on a rectangle (R45, user 2026-10-23)', () => {
    const rc = rectPoly(0, 0, 100, 80), chord: [Pt, Pt] = [{ x: 0, y: 0 }, { x: 100, y: 0 }]
    const reflex = (q: Pt[]) => q.filter((p, i) => { const a = q[(i + q.length - 1) % q.length], b = q[(i + 1) % q.length]; return (p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x) < -1e-6 })
    const lineD = (p: Pt, a: Pt, b: Pt) => Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / Math.hypot(b.x - a.x, b.y - a.y)
    const offLines = (p: Pt) => rc.every((a, i) => lineD(p, a, rc[(i + 1) % 4]) > 0.05)
    let differ = 0, rounded = 0, chamfered = 0
    for (let s = 0; s < 60; s++) {
      const q = organicEdge(rc, chord, mulberry32(s)), k = q.length
      if (k !== 4) differ++
      expect(insideRing(q, rc, 0.05), `seed ${s}`).toBe(true)
      const fb = fitBox(q, chord); expect(fb.w, `seed ${s}`).toBeGreaterThanOrEqual(40 - 1e-6); expect(fb.d).toBeGreaterThanOrEqual(40 - 1e-6)
      const rx = reflex(q); expect(rx.length % 2, `seed ${s}`).toBe(0); expect(rx.length, `seed ${s}`).toBeLessThanOrEqual(6)
      for (const p of rx) { expect(distToRing(p, rc), `seed ${s}`).toBeGreaterThanOrEqual(6 - 0.05); expect(distToRing(p, rc)).toBeLessThanOrEqual(12 + 0.05) }
      expect(Math.max(...q.map((p) => distToRing(p, rc))), `seed ${s}`).toBeLessThanOrEqual(12 + 0.05)
      // an arc vertex: on no input edge line and not next to a notch wall (a reflex vertex)
      const arc = q.filter((p, i) => offLines(p) && !rx.includes(q[(i + k - 1) % k]) && !rx.includes(q[(i + 1) % k]) && !rx.includes(p))
      if (arc.length) { rounded++; for (const p of arc) for (const o of q) if (o !== p) expect(Math.hypot(p.x - o.x, p.y - o.y), `seed ${s}`).toBeGreaterThanOrEqual(3 - 1e-6) }
      // a chamfer: a new edge from one input edge to another, 4-10 m along both sides
      const onEdge = (p: Pt) => rc.findIndex((a, i) => lineD(p, a, rc[(i + 1) % 4]) < 0.05)
      if (q.some((p, i) => { const o = q[(i + 1) % k], l = Math.hypot(o.x - p.x, o.y - p.y); return onEdge(p) >= 0 && onEdge(o) >= 0 && onEdge(p) !== onEdge(o) && l >= 4 * Math.SQRT2 - 0.05 && l <= 10 * Math.SQRT2 + 0.05 })) chamfered++
    }
    expect(differ).toBeGreaterThanOrEqual(40); expect(rounded).toBeGreaterThanOrEqual(5); expect(chamfered).toBeGreaterThanOrEqual(10)
    for (const side of [30, 42]) {
      const tiny = rectPoly(0, 0, side, side)
      for (let s = 0; s < 20; s++) expect(organicEdge(tiny, [{ x: 0, y: 0 }, { x: side, y: 0 }], mulberry32(s))).toEqual(tiny)
    }
  })
  it('podium towers are sized to the podium (R45)', () => {
    const withFabric = (s: number): BlockCtx => ({ ...ctx(s, 'corp'), rng: { ...ctx(s, 'corp').rng, fabric: mulberry32(s + 5000) } })
    const pc = rectPoly(0, 0, 120, 110), sd = sidesOf(pc, pc.map(() => 7.5)) // inset fit box 116 x 106: a podium of 8000+ m2 when full
    let big = 0, seen = 0
    for (let s = 0; s < 60; s++) {
      const out = layoutPiece(pc, sd, 'podium', withFabric(s)), b = out[0].buildings[0], a = Math.abs(ringArea(b.footprint)), [lo, hi] = a < 4000 ? [20, 26] : a < 8000 ? [24, 32] : [28, 40]
      if (out.length === 1 && a < 0.6 * 116 * 106) continue // the box variant: a template podium with its own 20-30 m towers
      for (const t of b.details) {
        expect(insideRing(t, b.footprint, 0.05), `seed ${s}`).toBe(true)
        const bx = boxOf(t), side = Math.max(bx.x1 - bx.x0, bx.y1 - bx.y0); seen++
        expect(side, `seed ${s} area ${a}`).toBeGreaterThanOrEqual(lo - 0.05); expect(side, `seed ${s} area ${a}`).toBeLessThanOrEqual(hi + 0.05)
        if (side >= 28) big++
        expect((side - lo) % 2, `seed ${s}`).toBe(0)
      }
    }
    expect(seen).toBeGreaterThan(0); expect(big).toBeGreaterThan(0)
  })
  it('the same block lays the same podium form every time', () => {
    const pc = rectPoly(0, 0, 100, 80), mk = (s: number): BlockCtx => ({ ...ctx(s, 'corp'), rng: { ...ctx(s, 'corp').rng, get fabric() { return mulberry32(s + 5000) } } })
    for (let s = 0; s < 30; s++) { const c = mk(s), run = () => Math.abs(ringArea(layoutPiece(pc, sidesOf(pc, pc.map(() => 7.5)), 'podium', c)[0].buildings[0].footprint)) >= 0.95 * 96 * 76; const a = run(), b = run(); expect(b, `seed ${s}`).toBe(a) }
  })
  it('a piece over 120 m or 2 ha takes the box podium', () => {
    const pc = rectPoly(0, 0, 200, 150)
    for (let s = 0; s < 50; s++) { const x = boxOf(layoutPiece(pc, sidesOf(pc, pc.map(() => 7.5)), 'podium', { ...ctx(s, 'corp'), rng: { ...ctx(s, 'corp').rng, fabric: mulberry32(s + 5000) } })[0].buildings[0].footprint); expect(Math.max(x.x1 - x.x0, x.y1 - x.y0)).toBeLessThanOrEqual(90 + 0.05) }
  })
  it('an L-shaped piece gives one podium with towers inside', () => {
    const L = lShape(110, 110, 50)
    let form = 0
    for (let s = 0; s < 50; s++) {
      const out = layoutPiece(L, sidesOf(L, L.map(() => 7.5)), 'podium', { ...ctx(s, 'corp'), rng: { ...ctx(s, 'corp').rng, fabric: mulberry32(s + 5000) } }), bs = out.flatMap((l) => l.buildings)
      expect(bs).toHaveLength(1); expect(insideRing(bs[0].footprint, L, 0.05)).toBe(true); for (const t of bs[0].details) expect(insideRing(t, bs[0].footprint, 0.05)).toBe(true)
      if (bs[0].footprint.length > 4) form++ // the box podium is a 4-corner rectangle, the L keeps its 6
    }
    expect(form).toBeGreaterThan(20)
  })
  it('dense frontage blocks lot their interior in rear rings; sparse ones keep one ring (user review)', () => {
    const fromSides = (c: Pt) => Math.min(c.x, c.y, 160 - c.x, 120 - c.y)
    for (const f of ['perimeter', 'terrace', 'shophouse', 'rows'] as const) for (let s = 0; s < 5; s++) {
      const dense = layoutPiece(piece, sides, f, ctx(s, 'residential'))
      const bs = dense.flatMap((l) => l.buildings)
      if (f === 'perimeter') expect(bs.some((b) => fromSides(ringCentroid(b.footprint)) >= 30), `${f} seed ${s}`).toBe(true) // fronts are <= 20 m deep
      else expect(bs.length, `${f} seed ${s}`).toBeGreaterThan(layoutPiece(piece, sides, f, { ...ctx(s, 'residential'), density: 'sparse' }).flatMap((l) => l.buildings).length)
      expect(pairOverlapMax(dense.map((l) => l.poly)), `${f} seed ${s}`).toBeLessThanOrEqual(0.5)
      for (const l of dense) { expect(insideRing(l.poly, piece, 0.05)).toBe(true); for (const b of l.buildings) expect(insideRing(b.footprint, l.poly, 0.05)).toBe(true) }
      if (f !== 'perimeter') continue
      const sparse = layoutPiece(piece, sides, f, { ...ctx(s, 'residential'), density: 'sparse' }).flatMap((l) => l.buildings)
      expect(sparse.every((b) => fromSides(ringCentroid(b.footprint)) < 30), `sparse seed ${s}`).toBe(true)
    }
  })
  it('blockfill: unequal masses fill the piece, lightwells inside them (user review)', () => {
    const P = (...a: number[][]): Pt[] => a.map(([x, y]) => ({ x, y }))
    const odd = P([0, 0], [150, 10], [170, 90], [60, 130], [-10, 70])
    let qualifying = 0
    for (const pc of [rectPoly(0, 0, 150, 110), odd]) for (let s = 0; s < 10; s++) {
      const out = layoutPiece(pc, sidesOf(pc, pc.map(() => 7.5)), 'blockfill', { ...ctx(s, 'corp'), density: 'packed' })
      const bs = out.flatMap((l) => l.buildings)
      expect(bs.length, `seed ${s}`).toBeGreaterThanOrEqual(2)
      expect(bs.reduce((t, b) => t + ringArea(b.footprint), 0) / ringArea(pc), `seed ${s}`).toBeGreaterThanOrEqual(0.85)
      expect(pairOverlapMax(bs.map((b) => b.footprint))).toBeLessThanOrEqual(0.5)
      const widths = bs.map((b) => Math.round(ringArea(b.footprint)))
      expect(new Set(widths).size, `seed ${s}`).toBe(widths.length) // unequal masses
      for (const b of bs) {
        expect(['B1', 'B1T']).toContain(b.shape)
        for (const d of b.details) { expect(insideRing(d, b.footprint, 0.05)).toBe(true); for (const p of d) expect(distToRing(p, b.footprint)).toBeGreaterThanOrEqual(4 - 0.05) }
        const fp = b.footprint, e = fp.map((p, k) => [p, fp[(k + 1) % fp.length]] as [Pt, Pt]).sort((u, v) => Math.hypot(v[1].x - v[0].x, v[1].y - v[0].y) - Math.hypot(u[1].x - u[0].x, u[1].y - u[0].y))[0], fb = fitBox(fp, e) // fit box along the longest edge
        if (b.shape === 'B1' && ringArea(b.footprint) > 900 && Math.min(fb.w, fb.d) >= 14) { qualifying++; expect(b.details.length, `seed ${s}`).toBeGreaterThanOrEqual(1) }
      }
      for (const l of out) for (const b of l.buildings) expect(insideRing(b.footprint, l.poly, 0.05)).toBe(true)
    }
    expect(qualifying).toBeGreaterThan(0)
  })
  it.skipIf(!FULL)('variation along fronts (user review): ragged back line, vacant lots, few repeats', () => {
    // depth along the front side of a perimeter block varies
    const depths = Array.from({ length: 10 }, (_, s) => layoutPiece(piece, sides, 'perimeter', { ...ctx(s, 'residential'), density: 'sparse' })
      .flatMap((l) => l.buildings).map((b) => boxOf(b.footprint)).filter((b) => Math.abs(b.y0) < 1e-6 && b.x0 > 20 && b.x1 < 140).map((b) => b.y1 - b.y0)).flat()
    const mean = depths.reduce((a, b) => a + b, 0) / depths.length
    expect(Math.sqrt(depths.reduce((a, b) => a + (b - mean) ** 2, 0) / depths.length)).toBeGreaterThanOrEqual(1.5)
    // vacancy share per density class over >= 2000 strip lots
    for (const [dc, p] of Object.entries(VACANT) as Array<[DensityClass, number]>) {
      let n = 0, v = 0
      const thin = rectPoly(0, 0, 300, 50) // no interior left for rear rings, so every lot is a frontage lot
      for (let s = 0; n < 2000; s++) for (const l of layoutPiece(thin, sidesOf(thin, thin.map(() => 7.5)), 'rows', { ...ctx(s, 'mixed'), density: dc })) {
        if (l.vacant) v++
        if (l.vacant || l.buildings.length) n++
      }
      expect(Math.abs(v / n - p), `${dc} ${v / n}`).toBeLessThanOrEqual(0.01)
    }
    // consecutive lots on one side rarely repeat shape and width
    let pairs = 0, same = 0
    for (let s = 0; s < 200; s++) {
      const bs = layoutPiece(piece, sides, 'rows', ctx(s, 'mixed')).flatMap((l) => l.buildings).map((b) => ({ b: boxOf(b.footprint), shape: b.shape })).filter((x) => Math.abs(x.b.y0) < 1e-6).sort((p, q) => p.b.x0 - q.b.x0)
      for (let i = 1; i < bs.length; i++) { pairs++; if (bs[i].shape === bs[i - 1].shape && Math.round(bs[i].b.x1 - bs[i].b.x0) === Math.round(bs[i - 1].b.x1 - bs[i - 1].b.x0)) same++ }
    }
    expect(same / pairs).toBeLessThanOrEqual(0.02)
  }, 30000)
  it('continuous fronts touch', () => {
    for (let s = 0; s < 10; s++) {
      const out = layoutPiece(piece, sides, 'perimeter', ctx(s, 'residential'))
      const fronts = out.flatMap((l) => l.buildings).map((b) => boxOf(b.footprint)).filter((b) => Math.abs(b.y0) < 1e-6).sort((a, b) => a.x0 - b.x0)
      const vacant = out.filter((l) => l.vacant).map((l) => boxOf(l.poly)) // a vacant lot (user review) is the only gap allowed
      expect(fronts.length).toBeGreaterThan(5)
      const coveredBy = (a: number, b: number) => vacant.reduce((t, v) => t + Math.max(0, Math.min(b, v.x1) - Math.max(a, v.x0)), 0)
      for (let i = 1; i < fronts.length; i++) {
        const gap = fronts[i].x0 - fronts[i - 1].x1
        expect(Math.abs(gap) - coveredBy(fronts[i - 1].x1, fronts[i].x0), `seed ${s}`).toBeLessThanOrEqual(0.05)
      }
    }
  })
  it('terrace builds on two antiparallel sides and leaves green', () => {
    for (let s = 0; s < 10; s++) {
      const out = layoutPiece(piece, sides, 'terrace', { ...ctx(s, 'residential'), density: 'sparse' }) // dense ones lot their interior (rear rings)
      const bs = out.flatMap((l) => l.buildings)
      expect(bs.length).toBeGreaterThan(0)
      for (const b of bs) { const x = boxOf(b.footprint); expect(x.y1 <= 12.01 || x.y0 >= 107.99, `seed ${s}`).toBe(true) }
      expect(out.some((l) => l.kind === 'green')).toBe(true)
    }
  })
  it('zeilen slabs are 12 m deep, 30-80 m long on the 2 m grid, 22-26 or 28-34 m apart (R50: 12 m + a 10-14 or 16-22 m gap)', () => {
    for (let s = 0; s < 10; s++) {
      const slabs = layoutPiece(piece, sides, 'zeilen', ctx(s, 'residential')).flatMap((l) => l.buildings)
      expect(slabs.length, `seed ${s}`).toBeGreaterThan(1)
      const rows = slabs.map((b) => {
        const r = b.footprint
        const e = r.map((p, i) => [p, r[(i + 1) % r.length]] as [Pt, Pt]).reduce((m, x) => (Math.hypot(x[1].x - x[0].x, x[1].y - x[0].y) > Math.hypot(m[1].x - m[0].x, m[1].y - m[0].y) ? x : m))
        if (e[1].x < e[0].x) e.reverse() // slabs are near-horizontal; mirrored ones come out reversed
        const f = fitBox(r, e)
        expect(f.d).toBeCloseTo(12, 1); expect(f.w).toBeLessThanOrEqual(80 + 1e-6)
        const L = Math.hypot(e[1].x - e[0].x, e[1].y - e[0].y); expect(L, `seed ${s}`).toBeGreaterThanOrEqual(30 - 1e-6); expect(Math.abs(L / 2 - Math.round(L / 2)), `seed ${s} grid`).toBeLessThan(1e-6) // fitBox's w is on a 1 m grid: the edge length is the slab's
        const c = ringCentroid(r)
        return -c.x * ((e[1].y - e[0].y) / L) + c.y * ((e[1].x - e[0].x) / L)
      }).sort((a, b) => a - b)
      for (let i = 1; i < rows.length; i++) { const d = rows[i] - rows[i - 1]; expect((d >= 22 - 0.01 && d <= 26 + 0.01) || (d >= 28 - 0.01 && d <= 34 + 0.01), `seed ${s}: ${d.toFixed(2)} m`).toBe(true) } // a dropped line between two slabs would show as a wider spacing; none on this piece
    }
  })
  it('bigbox without a plan has a yard front and a yard rear', () => {
    for (let s = 0; s < 10; s++) {
      const out = layoutPiece(piece, sides, 'bigbox', ctx(s, 'industrial'))
      expect(out.filter((l) => l.kind === 'yard').length).toBe(2)
      expect(out.some((l) => l.kind === 'parking')).toBe(false)
      expect(out.flatMap((l) => l.buildings).length).toBe(1)
    }
  })
  it('plaza: 1-2 pavilions, 16 m to half the fit box a side, 20 m apart (user review)', () => {
    for (const [w, d] of [[40, 40], [60, 45], [160, 120]]) for (let s = 0; s < 10; s++) {
      const pc = rectPoly(0, 0, w, d), bs = layoutPiece(pc, sidesOf(pc, pc.map(() => 7.5)), 'plaza', ctx(s, 'corp')).flatMap((l) => l.buildings)
      expect(bs.length, `${w}x${d} seed ${s}`).toBeGreaterThanOrEqual(1); expect(bs.length).toBeLessThanOrEqual(2)
      for (const b of bs) { const x = boxOf(b.footprint); expect(x.x1 - x.x0).toBeLessThanOrEqual(w / 2 + 1e-6); expect(x.y1 - x.y0).toBeLessThanOrEqual(d / 2 + 1e-6) }
      if (bs.length === 2) expect(gapBox(bs[0].footprint, bs[1].footprint)).toBeGreaterThanOrEqual(20 - 1e-6)
    }
  })
  it('plaza: a fit box of 20-31 m a side still holds one pavilion, 16 m up to the side less 4 m', () => {
    for (const [w, d] of [[20, 20], [24, 31], [31, 26]]) for (let s = 0; s < 10; s++) {
      const pc = rectPoly(0, 0, w, d), bs = layoutPiece(pc, sidesOf(pc, pc.map(() => 7.5)), 'plaza', ctx(s, 'corp')).flatMap((l) => l.buildings)
      expect(bs.length, `${w}x${d} seed ${s}`).toBe(1)
      const x = boxOf(bs[0].footprint); expect(x.x1 - x.x0).toBeLessThanOrEqual(w - 4 + 1e-6); expect(x.y1 - x.y0).toBeLessThanOrEqual(d - 4 + 1e-6)
    }
  })
  it('strip: the A1 fallback builds nothing under 8 m wide', () => {
    // a 9 m deep sliver fits no shape: the fallback keeps 9 m of depth and 0.85 of the width (7 m off a 9 m front, 6 m off 8 m)
    for (const w of [8, 9, 10]) for (let s = 0; s < 40; s++) {
      const lot = rectPoly(0, 0, w, 9), out = buildLot({ poly: lot, chord: [lot[0], lot[1]], side: 0 }, 'strip', ctx(s, 'industrial'))
      for (const b of out.buildings) { const x = boxOf(b.footprint); expect(Math.min(x.x1 - x.x0, x.y1 - x.y0), `${w} m seed ${s} ${b.shape}`).toBeGreaterThanOrEqual(8 - 1e-6) }
    }
  })
  it('bigbox and sheds halls stay within 120 m a side on a 300 x 100 m piece', () => {
    const pc = rectPoly(0, 0, 300, 100)
    for (const f of ['bigbox', 'sheds'] as const) for (let s = 0; s < 10; s++) {
      const bs = layoutPiece(pc, sidesOf(pc, pc.map(() => 7.5)), f, ctx(s, 'industrial')).flatMap((l) => l.buildings)
      expect(bs.length, `${f} seed ${s}`).toBeGreaterThanOrEqual(1)
      for (const b of bs) { const x = boxOf(b.footprint); expect(Math.max(x.x1 - x.x0, x.y1 - x.y0), `${f} seed ${s}`).toBeLessThanOrEqual(120 + 1e-6) }
    }
  })
  it('tower-park towers stand 12 m apart', () => {
    for (let s = 0; s < 10; s++) {
      const bs = layoutPiece(piece, sides, 'tower-park', ctx(s, 'corp')).flatMap((l) => l.buildings)
      expect(bs.length).toBeGreaterThanOrEqual(2); expect(bs.length).toBeLessThanOrEqual(8)
      for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) expect(gapBox(bs[i].footprint, bs[j].footprint)).toBeGreaterThanOrEqual(12 - 1e-6)
    }
    const count = (w: number, s: number) => { const pc = rectPoly(0, 0, w, w); return layoutPiece(pc, sidesOf(pc, pc.map(() => 7.5)), 'tower-park', ctx(s, 'corp')).flatMap((l) => l.buildings).length }
    for (let s = 0; s < 5; s++) expect(count(100, s), `100 m ${s}`).toBeGreaterThanOrEqual(2)
    for (let s = 0; s < 5; s++) { expect(count(140, s), `big ${s}`).toBeGreaterThanOrEqual(4); expect(count(65, s), `small ${s}`).toBeLessThanOrEqual(2) }
  })
  it('villas pools sit inside green lots, 3 m clear', () => {
    let pools = 0
    for (let s = 0; s < 20; s++) {
      const out = layoutPiece(piece, sides, 'villas', ctx(s, 'residential'))
      for (const p of out.filter((l) => l.kind === 'pool')) {
        pools++
        const host = out.find((l) => l.kind === 'green' && l.buildings.length && insideRing(p.poly, l.poly, 0.05))
        expect(host, `seed ${s}`).toBeTruthy()
        const house = host!.buildings[0].footprint
        for (const q of p.poly) { expect(distToRing(q, house)).toBeGreaterThanOrEqual(3 - 1e-6); expect(distToRing(q, host!.poly)).toBeGreaterThanOrEqual(3 - 1e-6) }
        for (const q of house) expect(distToRing(q, p.poly)).toBeGreaterThanOrEqual(3 - 1e-6)
      }
    }
    expect(pools).toBeGreaterThan(0)
  })
  it('lot kind by open ground', () => {
    expect(lotKind(rectPoly(0, 0, 10, 10), [rectPoly(0, 0, 10, 9)], 'yard')).toBe('building')
    expect(lotKind(rectPoly(0, 0, 10, 10), [rectPoly(0, 0, 10, 8)], 'yard')).toBe('yard')
  })
  it('garage is one 60 x 40 building on a parking lot', () => {
    const out = layoutPiece(piece, sides, 'garage', ctx(1, 'residential'))
    expect(out.length).toBe(1); expect(out[0].kind).toBe('parking')
    expect(Math.abs(ringArea(out[0].buildings[0].footprint))).toBeCloseTo(2400, 3); expect(out[0].buildings[0].details.length).toBe(2)
  })
})

const ctxP = (s: number, zone: SheetZone): BlockCtx => ({ ...ctx(s, zone), park: { rng: mulberry32(s + 3000), area: 4000, capArea: 4000, form: { kind: 'industrial' }, demand: 160, maxFp: 4000 } })
const ctxF = (s: number, zone: SheetZone, form: ParkForm): BlockCtx => { const c = ctxP(s, zone); return { ...c, park: { ...c.park!, form } } }
const along = (poly: Pt[], u: Pt) => { const t = poly.map((p) => p.x * u.x + p.y * u.y); return Math.max(...t) - Math.min(...t) }

describe('parking reservation: bigbox, sheds', () => {
  it('lots inside the piece, off the halls, on a street, within the area', () => {
    for (const f of ['bigbox', 'sheds'] as const) for (let s = 0; s < 30; s++) {
      const out = layoutPiece(piece, sides, f, ctxP(s, 'industrial')), parks = out.filter((l) => l.parking), bs = out.flatMap((l) => l.buildings)
      expect(bs.length, `${f} ${s}`).toBeGreaterThanOrEqual(1)
      expect(parks.reduce((t, l) => t + Math.abs(ringArea(l.poly)), 0)).toBeLessThanOrEqual(4000 + 1e-6)
      for (const l of parks) { expect(insideRing(l.poly, piece, 0.05)).toBe(true); expect(onStreet(l.poly, sides)).toBe(true); for (const b of bs) expect(pairOverlapMax([l.poly, b.footprint])).toBeLessThanOrEqual(0.5) }
    }
  })
  it('front lots are 0.4-0.8 of the served frontage, lane 7 m on the hall (T4)', () => {
    let fronts = 0
    for (let s = 0; s < 40; s++) for (const l of layoutPiece(piece, sides, 'bigbox', ctxP(s, 'industrial')).filter((x) => x.parking && x.parking.layout.lanes.length)) {
      const hall = l.parking!.serves[0].footprint, u = { x: 1, y: 0 }
      if (boxOf(l.poly).y1 > boxOf(hall).y0 + 1e-6) continue // a side lot
      fronts++; const r = along(l.poly, u) / along(hall, u); expect(r).toBeGreaterThanOrEqual(0.4 - 0.02); expect(r).toBeLessThanOrEqual(0.8 + 0.02)
    }
    expect(fronts).toBeGreaterThan(0)
  })
  it('front and side both occur, never two lots (user ruling 2026-10-17: no wrap)', () => {
    const seen = new Set<string>()
    for (let s = 0; s < 60; s++) {
      const out = layoutPiece(piece, sides, 'bigbox', ctxP(s, 'industrial')), parks = out.filter((l) => l.parking), hall = out.flatMap((l) => l.buildings)[0]
      expect(parks.length).toBeLessThanOrEqual(1)
      if (parks.length === 1) seen.add(boxOf(parks[0].poly).y1 <= boxOf(hall.footprint).y0 + 1e-6 ? 'front' : 'side')
    }
    expect([...seen].sort()).toEqual(['front', 'side'])
  })
  it('a piece too small for any band keeps its hall and draws no lot', () => {
    const pc = rectPoly(0, 0, 60, 50) // parking v2: k counts down to 1, so 70 x 60 now holds a one-module side lot
    for (let s = 0; s < 10; s++) { const out = layoutPiece(pc, sidesOf(pc, pc.map(() => 7.5)), 'bigbox', ctxP(s, 'industrial')); expect(out.some((l) => l.parking)).toBe(false); expect(out.flatMap((l) => l.buildings).length).toBe(1) }
  })
})

describe('parking reservation: strip, podium, tower-park', () => {
  it('a strip block gets at most one lot, before or beside one slab', () => {
    const pc = rectPoly(0, 0, 200, 30), sb = [7.5, 7.5, 5, 7.5] // strips lay on 7.5 m streets only; edge 0 (y = 0) is the longest of them, so retail parks there
    // front or side is judged against the served slab: other lots' buildings stand at y = 0
    let front = 0, side = 0
    for (let s = 0; s < 40; s++) {
      const out = layoutPiece(pc, sidesOf(pc, sb), 'strip', ctxF(s, 'commerce', { kind: 'retail', mult: 1 })), parks = out.filter((l) => l.parking), bs = out.flatMap((l) => l.buildings)
      expect(parks.length).toBeLessThanOrEqual(1)
      for (const l of parks) { expect(onStreet(l.poly, sidesOf(pc, sb))).toBe(true); for (const b of bs) expect(pairOverlapMax([l.poly, b.footprint])).toBeLessThanOrEqual(0.5); (boxOf(l.poly).y1 <= boxOf(l.parking!.serves[0].footprint).y0 + 1e-6 ? front++ : side++) }
    }
    expect(front).toBeGreaterThan(0); expect(side).toBeGreaterThan(0)
  })
  it('tower-park: rear or side, buildings in the rest', () => {
    for (const f of ['tower-park'] as const) for (let s = 0; s < 30; s++) {
      const out = layoutPiece(piece, sides, f, ctxP(s, 'corp')), parks = out.filter((l) => l.parking), bs = out.flatMap((l) => l.buildings)
      expect(parks.length).toBeLessThanOrEqual(1); expect(bs.length, `${f} ${s}`).toBeGreaterThanOrEqual(1)
      for (const l of parks) { expect(insideRing(l.poly, piece, 0.05)).toBe(true); expect(onStreet(l.poly, sides)).toBe(true); for (const b of bs) expect(pairOverlapMax([l.poly, b.footprint])).toBeLessThanOrEqual(0.5) }
    }
  })
  it('rear lot falls back when the rear is no street', () => {
    const sb = [7.5, 7.5, 5, 7.5] // edge 2 (y = 120) is water
    for (const f of ['tower-park'] as const) for (let s = 0; s < 30; s++)
      for (const l of layoutPiece(piece, sidesOf(piece, sb), f, ctxP(s, 'corp')).filter((x) => x.parking)) expect(boxOf(l.poly).y0, `${f} ${s}`).toBeLessThan(1e-6) // a side lot from the front street
  })
})

const ctxS = (s: number, zone: SheetZone): BlockCtx => ({ ...ctxF(s, zone, { kind: 'gap', court: true }), density: 'sparse' })

describe('parking: row fabrics and driveways', () => {
  it('a courtyard lot leaves 60 % free and is reached by a 4 m drive', () => {
    let seen = 0
    for (let s = 0; s < 60; s++) {
      const out = layoutPiece(piece, sides, 'shophouse', ctxS(s, 'residential')), lot = out.find((l) => l.parking && !onStreet(l.poly, sides))
      if (!lot) continue
      seen++
      const court = out.filter((l) => l.interior).reduce((t, l) => t + Math.abs(ringArea(l.poly)), 0) + Math.abs(ringArea(lot.poly))
      expect(Math.abs(ringArea(lot.poly)) / court).toBeLessThanOrEqual(0.4 + 1e-6)
      const drive = out.find((l) => l.kind === 'yard' && !l.interior && onStreet(l.poly, sides) && ringGap(l.poly, lot.poly) <= 0.5)!
      expect(drive).toBeTruthy(); expect(minWidth(drive.poly)).toBeCloseTo(4, 1)
    }
    expect(seen).toBeGreaterThan(0)
  })
  it.skipIf(!FULL)('the drive never clips a building', () => {
    let seen = 0
    for (const f of ['perimeter', 'terrace', 'shophouse'] as const) for (let s = 0; s < 30; s++) {
      const out = layoutPiece(piece, sides, f, ctxS(s, 'residential')), open = out.filter((l) => l.parking || (l.kind === 'yard' && !l.interior))
      if (out.some((l) => l.parking && !onStreet(l.poly, sides))) seen++
      for (const l of out) for (const b of l.buildings) { expect(insideRing(b.footprint, l.poly, 0.05)).toBe(true); for (const o of open) expect(pairOverlapMax([o.poly, b.footprint])).toBeLessThanOrEqual(0.5) }
    }
    expect(seen).toBeGreaterThan(0)
  })
  it.skipIf(!FULL)('an end lot is building-less, on a street, and its host keeps the remainder', () => {
    let seen = 0
    for (const f of ['terrace', 'rows', 'perimeter'] as const) for (let s = 0; s < 40; s++) {
      const out = layoutPiece(piece, sides, f, ctxS(s, 'residential')), lot = out.find((l) => l.parking && onStreet(l.poly, sides))
      if (!lot) continue
      seen++
      expect(lot.buildings.length).toBe(0)
      for (const b of out.flatMap((l) => l.buildings)) expect(pairOverlapMax([lot.poly, b.footprint])).toBeLessThanOrEqual(0.5)
      expect(pairOverlapMax(out.filter((l) => l.kind !== 'pool').map((l) => l.poly))).toBeLessThanOrEqual(0.5)
    }
    expect(seen).toBeGreaterThan(0)
  })
  it('a house driveway opens on a street side, never on a cut edge (a landmark ground, setback 6)', () => {
    const sd = sidesOf(piece, piece.map((_, i) => (i === 0 ? 7.5 : SETBACK.ground))), street = sd.filter((x) => x.setback >= 7)
    let n = 0
    for (const f of ['villas', 'detached'] as const) for (let s = 0; s < 20; s++) for (const l of layoutPiece(piece, sd, f, ctxF(s, 'residential', { kind: 'driveway' })).filter((x) => x.parking)) {
      n++
      const e = l.parking!.layout.entries[0], m = { x: (e[0].x + e[1].x) / 2, y: (e[0].y + e[1].y) / 2 }
      expect(street.some((x) => distToPolyline(m, x.pts) <= 1.25), `${f} ${s}`).toBe(true)
    }
    expect(n).toBeGreaterThan(0)
  })
  it('villas and detached houses get a 3 m driveway with 1-2 stalls', () => {
    let n = 0
    for (const f of ['villas', 'detached'] as const) for (let s = 0; s < 20; s++) {
      const out = layoutPiece(piece, sides, f, ctxF(s, 'residential', { kind: 'driveway' })), houses = out.flatMap((l) => l.buildings), pools = out.filter((l) => l.kind === 'pool')
      for (const l of out.filter((x) => x.parking)) {
        n++; expect(l.parking!.layout.kind).toBe('driveway'); expect([1, 2]).toContain(l.parking!.layout.stalls); { const [p0, p1, p2] = l.parking!.layout.bays[0], a = l.parking!.layout.aisles[0]; expect(Math.hypot(p1.x - p0.x, p1.y - p0.y)).toBeCloseTo(2.5 * l.parking!.layout.stalls, 6); expect(Math.hypot(p2.x - p1.x, p2.y - p1.y)).toBeCloseTo(5, 6); expect(ringGap([p0, p1], a)).toBeLessThan(1e-6); expect(((p2.x - p1.x) * (p1.x - p0.x) + (p2.y - p1.y) * (p1.y - p0.y))).toBeCloseTo(0, 6) } expect(minWidth(l.parking!.layout.aisles[0])).toBeCloseTo(3, 3)
        for (const o of [...houses.map((h) => h.footprint), ...pools.map((p) => p.poly)]) expect(pairOverlapMax([l.poly, o])).toBeLessThanOrEqual(0.5)
      }
    }
    expect(n).toBeGreaterThan(0)
  })
})

describe('parking volume fixes', () => {
  it('a 60 m hall at k 0.5 gets a front lot on most seeds (0.4 F frontage lifts the plan width)', () => {
    const pc = rectPoly(0, 0, 100, 100), sd = sidesOf(pc, pc.map(() => 7.5))
    let n = 0
    for (let s = 0; s < 40; s++) {
      const plan = planFor({ kind: 'industrial' }, 30, 2000, 2000, 10000, mulberry32(s + 3000))! // k 1.5: 30 stalls
      n += layoutPiece(pc, sd, 'bigbox', { ...ctx(s, 'industrial'), park: plan }).some((l) => l.parking) ? 1 : 0
    }
    expect(n).toBeGreaterThan(20)
  })
  it('a 2000 m2 hall at k 0.5 gets a lot on a bigbox piece', () => {
    let n = 0
    for (let s = 0; s < 40; s++) {
      const plan = planFor({ kind: 'industrial' }, 30, 2000, 2000, 10000, mulberry32(s + 3000))! // k 1.5: 30 stalls
      n += layoutPiece(piece, sides, 'bigbox', { ...ctx(s, 'industrial'), park: plan }).filter((l) => l.parking).length > 0 ? 1 : 0
    }
    expect(n).toBeGreaterThan(10)
  })
  it('a 16-wide courtyard only 13 m deep (a 40 x 14 m court) gets a lot across it', () => {
    const pc = rectPoly(0, 0, 60, 50), sd = sidesOf(pc, pc.map(() => 7.5))
    const out: LotOut[] = [{ poly: rectPoly(0, 0, 60, 36), kind: 'yard', buildings: [] }, { poly: rectPoly(10, 36, 40, 14), kind: 'yard', buildings: [], interior: true }]
    const r = courtyardLot(out, sd, { rng: mulberry32(1), area: 400, capArea: 400, form: { kind: 'industrial' }, demand: 160, maxFp: 4000 })
    expect(r).not.toBeNull()
    expect(r!.lot.parking!.layout.stalls).toBeGreaterThan(0)
    expect(insideRing(r!.lot.poly, out[1].poly, 0.05)).toBe(true)
  })
})

describe('parking: single bays (user ruling 2026-10-17)', () => {
  it('a courtyard too shallow for a double module (40 x 12 m) gets a single bay', () => {
    const pc = rectPoly(0, 0, 60, 50), sd = sidesOf(pc, pc.map(() => 7.5))
    const out: LotOut[] = [{ poly: rectPoly(0, 0, 60, 38), kind: 'yard', buildings: [] }, { poly: rectPoly(10, 38, 40, 12), kind: 'yard', buildings: [], interior: true }]
    const r = courtyardLot(out, sd, { rng: mulberry32(1), area: 400, capArea: 400, form: { kind: 'industrial' }, demand: 160, maxFp: 4000 })
    expect(r).not.toBeNull()
    const l = r!.lot.parking!.layout
    expect(l.bays).toHaveLength(1); expect(l.stalls).toBeGreaterThanOrEqual(4)
    expect(insideRing(r!.lot.poly, out[1].poly, 0.05)).toBe(true)
    expect(Math.abs(ringArea(r!.lot.poly)) / 480).toBeLessThanOrEqual(0.4) // the 40 % rule holds
  })
})

describe('parking final fix wave', () => {
  it('a lot flush with a rotated piece front leaves every ring simple (I3)', () => {
    let n = 0
    for (const deg of [13, 37, 61]) for (const [W, H] of [[160, 120], [130, 110]]) {
      const a = (deg * Math.PI) / 180, R = (x: number, y: number) => ({ x: 1000 + x * Math.cos(a) - y * Math.sin(a), y: 2000 + x * Math.sin(a) + y * Math.cos(a) })
      const pc = [R(0, 0), R(W, 0), R(W, H), R(0, H)], sd = sidesOf(pc, pc.map(() => 7.5))
      for (let s = 0; s < 20; s++) for (const f of ['bigbox', 'sheds'] as const) {
        const out = layoutPiece(pc, sd, f, { ...ctx(s, 'industrial'), park: { rng: mulberry32(s + 3000), area: 2000, capArea: 4000, form: { kind: 'industrial' }, demand: 160, maxFp: 4000 } })
        if (!out.some((l) => l.parking)) continue
        n++
        for (const l of out) { const p = simpleParts(ringArea(l.poly) < 0 ? [...l.poly].reverse() : l.poly); expect(p.length === 1 && p[0].length === l.poly.length, `${f} ${deg} ${W} ${s} ${l.kind}`).toBe(true) }
      }
    }
    expect(n).toBeGreaterThan(20)
  })
  it('driveways stop before the cap, never past it (M2)', () => {
    let some = 0
    for (let s = 0; s < 20; s++) {
      const out = layoutPiece(piece, sides, 'detached', ctx(s, 'residential'))
      const cap = 60, d = driveways(out, { rng: mulberry32(s), area: 0, capArea: cap, form: { kind: 'industrial' }, demand: 160, maxFp: 4000 }).filter((l) => l.parking)
      const total = d.reduce((t, l) => t + Math.abs(ringArea(l.poly)), 0)
      expect(total).toBeLessThanOrEqual(cap + 1e-6); some += d.length
    }
    expect(some).toBeGreaterThan(0)
  })
  it('a hall lot is two modules deep behind its lane when the cap allows (user visual pass)', () => {
    let two = 0, one = 0
    for (let s = 0; s < 40; s++) {
      const plan = { ...planFor({ kind: 'industrial' }, 8, 500, 500, 10000, mulberry32(s + 3000))!, area: 1024 } // sqrt(1024) / 16 = 2: two modules (v2 counts k down from the plan area)
      for (const l of layoutPiece(piece, sides, 'bigbox', { ...ctx(s, 'industrial'), park: plan }).filter((x) => x.parking?.layout.lanes.length)) {
        const b = boxOf(l.poly), h = boxOf(l.parking!.serves[0].footprint), d = b.y1 <= h.y0 + 1e-6 ? b.y1 - b.y0 : b.x1 - b.x0 // a front lot is deep along y, a side lot across x
        if (d >= 39 - 1e-6) two++; else one++
      }
    }
    expect(two).toBeGreaterThan(one)
  })
})

describe('parking v2: retail and industrial', () => {
  const art = sidesOf(piece, [12, 7.5, 7.5, 7.5]) // edge 0 (y = 0) is an arterial
  const cornerDist = (r: Pt[]) => { const c = ringCentroid(r); return Math.min(...sides.filter((x) => x.setback >= 7).flatMap((x) => x.chord).map((p) => Math.hypot(p.x - c.x, p.y - c.y))) }
  // the lot reflected across the piece's centre line perpendicular to the frontage (the hall's own centre line mirrors a wide side lot past the hall onto the other corner)
  const mirrored = (r: Pt[]) => r.map((p) => ({ x: 160 - p.x, y: p.y }))
  it('retail lots face the arterial', () => {
    let n = 0
    for (let s = 0; s < 30; s++) for (const l of layoutPiece(piece, art, 'bigbox', ctxF(s, 'commerce', { kind: 'retail', mult: 2 })).filter((x) => x.parking)) {
      n++; expect(onStreet(l.poly, art.filter((x) => x.setback >= 12)), `bigbox ${s}`).toBe(true)
    }
    expect(n).toBeGreaterThan(10)
  })
  it('a retail strip block parks on its own longest street side only, also beside an arterial (V8; controller ruling, Task 8b)', () => {
    const pc = rectPoly(0, 0, 200, 30), sb = sidesOf(pc, [7.5, 7.5, 5, 7.5]) // strips lay on 7.5 m streets only; edge 0 is the longest
    let n = 0
    for (let s = 0; s < 40; s++) for (const l of layoutPiece(pc, sb, 'strip', ctxF(s, 'commerce', { kind: 'retail', mult: 1 })).filter((x) => x.parking)) {
      n++; expect(onStreet(l.poly, [sb[0]]), `${s}`).toBe(true)
    }
    expect(n).toBeGreaterThan(5)
    const ar = sidesOf(pc, [12, 7.5, 7.5, 7.5]) // the arterial side carries no strip lots: the strip parks on the street it fronts (edge 2)
    let k = 0
    for (let s = 0; s < 40; s++) for (const l of layoutPiece(pc, ar, 'strip', ctxF(s, 'commerce', { kind: 'retail', mult: 1 })).filter((x) => x.parking)) {
      k++; expect(onStreet(l.poly, [ar[2]]), `${s}`).toBe(true); expect(onStreet(l.poly, [ar[0]]), `${s}`).toBe(false)
    }
    expect(k).toBeGreaterThan(5)
    // a deck form parks no surface lot on a strip (no deck fits its 16 m band)
    for (let s = 0; s < 40; s++) expect(layoutPiece(pc, sb, 'strip', ctxF(s, 'corp', { kind: 'deck' })).some((x) => x.parking), `${s}`).toBe(false)
  })
  it('retail lot never faces a lesser street', () => {
    const pc = rectPoly(0, 0, 60, 160), sb = sidesOf(pc, [12, 7.5, 7.5, 7.5]) // the arterial side is 60 m: too short for the front band and the hall
    let parked = 0
    for (let s = 0; s < 20; s++) {
      const ls = layoutPiece(pc, sb, 'bigbox', ctxF(s, 'commerce', { kind: 'retail', mult: 3 })).filter((x) => x.parking)
      if (ls.length) parked++
      for (const l of ls) expect(onStreet(l.poly, sb.filter((x) => x.setback >= 12))).toBe(true)
    }
    expect(parked).toBeGreaterThan(0)
    // an arterial side too short for any lot: no lot at all, not one on a lesser street (the buildings then park 'street' in `fillLots`, V11 case above)
    const nr = rectPoly(0, 0, 25, 160), ns = sidesOf(nr, [12, 7.5, 7.5, 7.5])
    let bare = 0
    for (let s = 0; s < 20; s++) if (!layoutPiece(nr, ns, 'bigbox', ctxF(s, 'commerce', { kind: 'retail', mult: 3 })).some((x) => x.parking)) bare++
    expect(bare).toBe(20)
  })
  it('a deck is one F14 on a parking lot, never a surface lot (controller ruling, Task 8b fix round)', () => {
    let decks = 0, none = 0
    for (let s = 0; s < 30; s++) {
      const ps = layoutPiece(piece, art, 'bigbox', ctxF(s, 'corp', { kind: 'deck' })).filter((x) => x.parking)
      if (!ps.length) none++
      for (const l of ps) { expect(l.parking!.layout.kind).toBe('deck'); decks++; expect(l.buildings.map((b) => b.shape)).toEqual(['F14']); expect(l.parking!.layout.stalls).toBeGreaterThan(0) }
    }
    expect(decks).toBeGreaterThan(0); expect(decks + none).toBe(30) // every seed: one deck, or nothing at all
    // a plan too small for two modules (a one-module band is 23 m deep, a deck needs 24): no deck fits, and no surface lot either
    const small = (s: number): BlockCtx => { const c = ctxF(s, 'corp', { kind: 'deck' }); return { ...c, park: { ...c.park!, area: 600 } } }
    for (let s = 0; s < 30; s++) expect(layoutPiece(piece, art, 'bigbox', small(s)).some((x) => x.parking), `${s}`).toBe(false)
  })
  it('industrial: employee lot at the corner end, truck yard with a 12 m apron', () => {
    let yards = 0
    for (const f of ['bigbox', 'sheds'] as const) for (let s = 0; s < 30; s++) {
      const out = layoutPiece(piece, sides, f, ctxF(s, 'industrial', { kind: 'industrial' })), lot = out.find((l) => l.parking), yard = out.find((l) => l.apron)
      if (!lot) continue
      const hall = lot.parking!.serves[0].footprint
      expect(cornerDist(lot.poly)).toBeLessThanOrEqual(cornerDist(mirrored(lot.poly)) + 1e-6) // the corner end
      if (!yard) continue
      yards++; expect(yard.kind).toBe('yard'); expect(minWidth(yard.apron!)).toBeCloseTo(12, 1); expect(ringGap(yard.apron!, hall)).toBeLessThanOrEqual(0.5)
      expect(Math.abs(ringArea(yard.poly))).toBeLessThanOrEqual(2 * Math.abs(ringArea(hall)) + 1e-6); expect(onStreet(yard.poly, sides)).toBe(true)
      for (const o of out) if (o !== yard && o.kind !== 'pool') expect(pairOverlapMax([yard.poly, o.poly])).toBeLessThanOrEqual(0.5)
    }
    expect(yards).toBeGreaterThan(15)
  })
  it('no room for the truck yard keeps the employee lot', () => {
    let kept = 0
    for (const [w, d] of [[70, 50], [80, 55], [90, 50], [110, 75]]) for (const sb of [[7.5, 5, 5, 5], [7.5, 5, 7.5, 5]]) { // a yard must touch a street: the front is the only one
      const pc = rectPoly(0, 0, w, d)
      for (let s = 0; s < 20; s++) {
        const out = layoutPiece(pc, sidesOf(pc, sb), 'bigbox', ctxF(s, 'industrial', { kind: 'industrial' }))
        if (!out.some((l) => l.parking) || out.some((l) => l.apron)) continue
        kept++; expect(pairOverlapMax(out.map((l) => l.poly).filter((_, i) => out[i].kind !== 'pool')), `${w}x${d} ${s}`).toBeLessThanOrEqual(0.5)
      }
    }
    expect(kept).toBeGreaterThan(0) // an employee lot and no yard: the no-room path is hit
  })
  it('a big plan shrinks k until the band fits', () => {
    const pc = rectPoly(0, 0, 120, 100)
    expect(Array.from({ length: 20 }, (_, s) => layoutPiece(pc, sidesOf(pc, pc.map(() => 7.5)), 'bigbox', { ...ctxF(s, 'industrial', { kind: 'industrial' }), park: { ...ctxF(s, 'industrial', { kind: 'industrial' }).park!, area: 9000 } }).some((l) => l.parking)).filter(Boolean).length).toBeGreaterThan(5)
  })
})

describe('parking v2: tower-park', () => {
  it('tower lot <= 2 x the largest tower; deck or nothing', () => {
    let lots = 0, decks = 0
    for (let s = 0; s < 30; s++) {
      const t = ctxF(s, 'residential', { kind: 'tower' }); t.park!.area = Math.min(t.park!.area, 2 * 900)
      for (const l of layoutPiece(piece, sides, 'tower-park', t).filter((x) => x.parking)) expect(Math.abs(ringArea(l.poly))).toBeLessThanOrEqual(1800 + 1e-6)
      lots += layoutPiece(piece, sides, 'tower-park', t).filter((x) => x.parking).length
      for (const l of layoutPiece(piece, sides, 'tower-park', ctxF(s, 'corp', { kind: 'deck' })).filter((x) => x.kind === 'parking')) { decks++; expect(l.parking!.layout.kind).toBe('deck') }
    }
    expect(lots).toBeGreaterThan(0); expect(decks).toBeGreaterThan(0)
  })
  it('podium draws no lot', () => { for (let s = 0; s < 10; s++) expect(layoutPiece(piece, sides, 'podium', ctxF(s, 'corp', { kind: 'hidden' })).some((l) => l.kind === 'parking')).toBe(false) })
})

describe('parking at the entrance: zeilen', () => {
  const pc = rectPoly(0, 0, 200, 150), sides = sidesOf(pc, pc.map(() => 7.5)), streets = streetSegs(sides)
  const addFabric = (c: BlockCtx, s: number, v?: ZeilenVariant): BlockCtx => ({ ...c, rng: { ...c.rng, fabric: v ? ({ ...mulberry32(s + 5000), weighted: () => v, pick: () => 12 } as unknown as Rng) : mulberry32(s + 5000) } })
  const net = (out: LotOut[]) => out.filter((l) => l.parking && l.kind !== 'pool').map((l) => ({ poly: l.poly, drive: l.parking!.layout.path !== undefined, entry: l.parking!.layout.entries.length > 0, path: l.parking!.layout.path, paths: l.parking!.layout.paths, pathKinds: l.parking!.layout.pathKinds, stub: l.parking!.layout.stub === true, extension: l.parking!.layout.extension === true, aisles: l.parking!.layout.aisles }))
  it.skipIf(!FULL)('every zeilen lot runs a full front and the block is one network', () => {   // T26/T34 unit
    const miss: string[] = []
    for (let s = 0; s < 140; s++) {                                     // the 'fabric' draw covers all seven variants over these seeds
      const out = layoutPiece(pc, sides, 'zeilen', addFabric(ctxF(s, 'residential', { kind: 'entrance' }), s)), lots = out.filter((l) => l.kind === 'parking'), drives = out.filter((l) => l.parking?.layout.kind === 'driveway')
      expect(pairOverlapMax(out.filter((l) => l.kind !== 'pool').map((l) => l.poly))).toBeLessThanOrEqual(0.5)
      for (const l of lots) for (const b of l.parking!.serves) expect(nearFacade(l.poly, b, l.parking!.serves.length === 2 ? 3.05 : 2.05), `${s}`).toBe(true)   // T34: single 2.05 m, shared 3.05 m
      expect(connectedOrStub(net(out), streets), `${s}`).toBe(true)
      expect(extensionFaults(net(out), sides.filter((x) => x.setback >= 7).map((x) => x.chord), out.flatMap((l) => l.buildings.map((b) => b.footprint))), `${s}`).toEqual([])
      expect(out.flatMap((l) => l.buildings).filter((b) => b.shape !== 'A11').every((b) => b.details.length > 0)).toBe(true)
      expect(drives.every((d) => d.kind === 'plaza')).toBe(true)
      // T26 / R61.9: a served slab's front is covered, except where the would-be lot over the uncovered stretch meets a building, another lot or a drive, or leaves the piece; measured here (the generator's `droppedRows` only says which row R61.8e dropped)
      const builds = out.flatMap((l) => l.buildings.map((b) => b.footprint)), paved = out.filter((l) => l.parking).map((l) => l.poly)
      // (ruling, Task 15 round 5) or the stretch is under R61.9's 10 m floor, or the would-be lot lies over a row R61.8e dropped at that facade (`droppedRows`, counted with the stubs); the would-be lot of a pair's slab is 16 m deep
      for (const b of new Set(lots.flatMap((l) => l.parking!.serves))) {
        const own = lots.filter((l) => l.parking!.serves.includes(b)), rows = lots.flatMap((l) => l.parking!.layout.droppedRows ?? [])
        for (const e of shortEnds(entranceFacades(b), lots, own.some((l) => l.parking!.serves.length === 2) ? 16 : 12)) if (!droppedEnd(e.rest, rows, b) && Math.hypot(e.rest[1].x - e.rest[0].x, e.rest[1].y - e.rest[0].y) >= 10 - 1e-6 && !obstructedAt(e.rest, builds, paved, [pc])) miss.push(`${s} ${b.shape} gap ${e.gap.toFixed(1)}`)
      }
    }
    expect(miss, 'T26: short ends no building, lot, drive or piece edge explains').toEqual([])
  }, 120000)
  it('a lot whose join failed is tried again once the network has grown', () => { // gap-fix class 3: seeds 11, 30, 31 drew stubs for lots a later join brought within reach
    for (const s of [11, 30, 31]) expect(stubDrives(net(layoutPiece(pc, sides, 'zeilen', addFabric(ctxF(s, 'residential', { kind: 'entrance' }), s)))), `seed ${s}`).toEqual([])
  })
  it('a dropped row exempts only the ends over it at its own facade (T26 ruling)', () => { // review I2
    const A = { shape: 'A3', footprint: rectPoly(0, 0, 60, 12), entrance: 2 }, B = { shape: 'A3', footprint: rectPoly(0, 40, 60, 12), entrance: 0 } // facades at y = 12 and y = 40, 28 m apart
    const row = rectPoly(10, 13, 30, 11), restA = rectPoly(10, 13, 30, 11), restB = rectPoly(10, 28, 30, 11)                     // the row dropped 1-12 m off A; B's would-be lot 1-12 m off B overlaps it too
    expect(droppedEnd(restA, [row], A)).toBe(true); expect(droppedEnd(restB, [row], B)).toBe(false); expect(droppedEnd(rectPoly(45, 13, 10, 11), [row], A)).toBe(false)
  })
  it.skipIf(!FULL)('R61.8e stubs are at most 10 % of the lots, and a real stub occurs', () => { // T34
    let total = 0, stubs = 0
    for (let s = 0; s < 140; s++) { const out = layoutPiece(pc, sides, 'zeilen', addFabric(ctxF(s, 'residential', { kind: 'entrance' }), s)); total += out.filter((l) => l.kind === 'parking').length; stubs += stubDrives(net(out)).length + out.reduce((t, l) => t + (l.parking?.layout.droppedRows?.length ?? 0), 0) } // a dropped row counts with the stubs
    expect(total).toBeGreaterThan(200); expect(stubs, 'no stub at all: the stub path is untested').toBeGreaterThan(0)
    expect(stubs / total, `${stubs} stubs of ${total} lots`).toBeLessThanOrEqual(0.1)                      // T34: fallback stubs <= 10 % of lots
  }, 120000)
  it.skipIf(!FULL)('estate drives: one outline per network, no sliver, square joins, two bends only where the search says why', () => { // Task 15b (a)(b)(d)(e) over the sweep
    const d = (a: Pt, b: Pt) => Math.hypot(b.x - a.x, b.y - a.y), bad: string[] = []
    let joins = 0, three = 0, nets = 0
    for (let s = 0; s < 140; s++) {
      const out = layoutPiece(pc, sides, 'zeilen', addFabric(ctxF(s, 'residential', { kind: 'entrance' }), s)), lots = out.filter((l) => l.kind === 'parking')
      const drives = out.filter((l) => l.parking?.layout.kind === 'driveway' && l.parking.layout.path)          // the A25 corner square has no path
      drives.forEach((x, i) => {
        const L = x.parking!.layout, paths = L.paths ?? [L.path!]
        if (Math.abs(ringArea(x.poly)) < 12) bad.push(`${s} sliver ${Math.abs(ringArea(x.poly)).toFixed(1)} m2`)
        if (drives.some((y, j) => j > i && ringGap(x.poly, y.poly) <= 0.05 && edgeContact(x.poly, y.poly) >= 1)) bad.push(`${s} two drive lots touch along an edge`) // a corner point is no seam
        if (paths.length > 1) nets++
        for (const [pi, p] of paths.entries()) {
          if (p.length > 4) bad.push(`${s} ${p.length - 1} legs`)
          if (p.length === 4) { three++; if ((L.pathLegs ? L.pathLegs[pi] : L.legs) !== 3) bad.push(`${s} three legs, no reason`) } // per path (pathLegs) in a network lot
          // a join starts at a lot's aisle mouth and leaves it along the aisle (90 +- 15 to the mouth)
          const ax = lots.flatMap((l) => l.parking!.layout.aisles.map(axisOf)).find(([a, b]) => d(a, p[0]) <= 0.05 || d(b, p[0]) <= 0.05)
          if (!ax) continue
          joins++
          const [o, m] = d(ax[1], p[0]) <= 0.05 ? ax : [ax[1], ax[0]], u = { x: (m.x - o.x) / d(o, m), y: (m.y - o.y) / d(o, m) }, v = { x: (p[1].x - p[0].x) / d(p[0], p[1]), y: (p[1].y - p[0].y) / d(p[0], p[1]) }
          if (u.x * v.x + u.y * v.y < Math.cos((15 * Math.PI) / 180) - 1e-9) bad.push(`${s} join leaves its aisle at ${(Math.acos(Math.min(1, u.x * v.x + u.y * v.y)) * 180 / Math.PI).toFixed(1)} deg`)
        }
      })
    }
    expect(bad).toEqual([])
    expect(joins, 'no join at all: the square clause is untested').toBeGreaterThan(0); expect(nets, 'no network lot at all: the union is untested').toBeGreaterThan(0)
    console.log(`Task 15b sweep: ${joins} joins, ${nets} network lots, ${three} two-bend paths`)
  }, 120000)
  it.skipIf(!FULL)('a zeilen block parks all or none', () => {                      // Task 15b part 3 (T26 amended 2026-10-23): no block with a slab no lot serves and a lot
    let none = 0, all = 0
    for (let s = 0; s < 140; s++) {
      const out = layoutPiece(pc, sides, 'zeilen', addFabric(ctxF(s, 'residential', { kind: 'entrance' }), s)), lots = out.filter((l) => l.kind === 'parking'), bs = out.flatMap((l) => l.buildings)
      const unserved = bs.filter((b) => !lots.some((l) => l.parking!.serves.includes(b)))
      expect(lots.length === 0 || unserved.length === 0, `seed ${s}: ${unserved.length} of ${bs.length} slabs unserved beside ${lots.length} lots`).toBe(true)
      if (lots.length) all++; else none++
      expect(out.some((l) => l.parking?.layout.kind === 'driveway' && l.parking.layout.path) && !lots.length, `seed ${s}: a drive without a lot`).toBe(false)
    }
    console.log(`Task 15b part 3 sweep: ${all} blocks park all, ${none} none`)
    expect(all).toBeGreaterThan(0)
  }, 120000)
  it.skipIf(!FULL)('access shares on 400 synthetic blocks', () => {                     // T34 shares (controller ruling 20: synthetic blocks through the real estateDrives; +-0.075 = 3 sd of a 0.3 share at 400 draws)
    const share = (w: number, d: number) => { const pc2 = rectPoly(0, 0, w, d), sd = sidesOf(pc2, pc2.map(() => 7.5)), extra: number[] = []
      for (let s = 0; s < 400; s++) { const z = layZeilen(pc2, [pc2[0], pc2[1]], ctx(s, 'residential'), { variant: 'plain', t: 12 }), { fronts, pairs } = zeilenFronts(z, pc2, sd)
        const e = estateDrives(pc2, sd, frontLots(fronts, pairs, pc2, sd, mulberry32(s)), z.slabs.map((x) => x.b.footprint), mulberry32(s))
        extra.push(Math.max(0, e.accesses.filter((a) => a.kind === 'drawn').length - 1)) } // no -1 when the first entry served nothing and was removed
      return extra }
    const mid = share(150, 100); expect(Math.abs(mid.filter((x) => x >= 1).length / 400 - 0.3)).toBeLessThanOrEqual(0.075); expect(Math.max(...mid)).toBeLessThanOrEqual(1)   // 1.5 ha: the 0.3 draw only
    const big = share(200, 150); expect(Math.abs(big.reduce((a, x) => a + x, 0) / 400 - 0.4)).toBeLessThanOrEqual(0.075)                                           // 3 ha: 0.3 + 0.1 extra accesses on average
  }, 300000)
})

describe('parking v2: garage rows', () => {
  it('garageRow: 3 x 6 boxes, 6 m lane, 6-16 boxes', () => {
    const B = (w: number, d: number): FitBox => ({ origin: { x: 0, y: 0 }, angle: 0, w, d })
    const r = garageRow(B(30, 12), 'front', 'front', 16)!
    expect(r.buildings[0].shape).toBe('G1'); expect(r.buildings[0].details).toHaveLength(10); expect(r.parking!.layout.kind).toBe('garages'); expect(r.parking!.layout.stalls).toBe(10)
    for (const d of r.buildings[0].details) { const b = boxOf(d); expect(b.x1 - b.x0).toBeCloseTo(3, 6); expect(b.y1 - b.y0).toBeCloseTo(6, 6) }
    expect(minWidth(r.parking!.layout.aisles[0])).toBeCloseTo(6, 6); expect(boxOf(r.parking!.layout.aisles[0]).y0).toBeCloseTo(0, 6)
    expect(garageRow(B(17, 12), 'front', 'front', 16)).toBeNull(); expect(garageRow(B(30, 11), 'front', 'front', 16)).toBeNull()
    expect(garageRow(B(80, 12), 'front', 'front', 20)!.buildings[0].details).toHaveLength(16)
    const side = garageRow(B(30, 12), 'front', 'start', 8)!; expect(boxOf(side.parking!.layout.entries[0]).x0).toBeCloseTo(boxOf(side.poly).x0, 6) // the lane mouth
    expect(garageRow(B(30, 12), 'front', 'back', 8)).toBeNull() // the street is opposite the lane
  })
  it.skipIf(!FULL)('terrace and rows: at most one garage row, on a street or the courtyard drive', () => {
    let n = 0
    for (const f of ['terrace', 'rows'] as const) for (let s = 0; s < 40; s++) {
      const out = layoutPiece(piece, sides, f, ctxF(s, 'residential', { kind: 'garageRow' })), rows = out.filter((l) => l.parking?.layout.kind === 'garages')
      expect(rows.length).toBeLessThanOrEqual(1)
      for (const r of rows) { n++; expect(r.parking!.layout.entries.some((e) => onStreet(e, sides, 1.25)) || out.some((y) => y.kind === 'yard' && !y.interior && ringGap(y.poly, r.poly) <= 0.5)).toBe(true); for (const b of out.flatMap((l) => (l === r ? [] : l.buildings))) expect(pairOverlapMax([r.poly, b.footprint])).toBeLessThanOrEqual(0.5) }
    }
    expect(n).toBeGreaterThan(5)
  })
})

describe('parking v2: gap sites and courtyards', () => {
  it('a gap-site lot fills a vacant lot, entry on the street, one per block', () => {
    let n = 0
    for (const f of ['perimeter', 'shophouse'] as const) for (let s = 0; s < 80; s++) {
      const c = { ...ctxF(s, 'residential', { kind: 'gap', court: false }), density: 'sparse' as const } // VACANT sparse 0.15
      const out = layoutPiece(piece, sides, f, c), lots = out.filter((l) => l.parking)
      expect(lots.length).toBeLessThanOrEqual(1)
      for (const l of lots) { n++; expect(l.parking!.layout.entries.some((e) => onStreet(e, sides, 1.25))).toBe(true); expect(insideRing(l.poly, piece, 0.05)).toBe(true) }
    }
    expect(n).toBeGreaterThan(5)
  })
  it('no vacant lot and no courtyard draw: street', () => {
    let seen = 0
    for (let s = 0; s < 20; s++) {
      const mk = (form: ParkForm) => ({ ...ctxF(s, 'residential', form), density: 'packed' as const }) // fresh streams per lay
      const out = layoutPiece(piece, sides, 'perimeter', mk({ kind: 'gap', court: false })), base = layoutPiece(piece, sides, 'perimeter', mk({ kind: 'street' })) // the lot consumes its vacancy, so read it from a street-form lay of the same seed
      if (!base.some((l) => l.vacant)) { seen++; expect(out.some((l) => l.parking)).toBe(false) }
    }
    expect(seen).toBeGreaterThan(5)
  })
  it.skipIf(!FULL)('a paved courtyard keeps >= 60 % free', () => {
    let n = 0
    for (let s = 0; s < 60; s++) {
      const out = layoutPiece(piece, sides, 'shophouse', { ...ctxF(s, 'residential', { kind: 'gap', court: true }), density: 'sparse' }), lot = out.find((l) => l.parking && !onStreet(l.poly, sides))
      if (!lot) continue
      n++; const court = out.filter((l) => l.interior).reduce((t, l) => t + Math.abs(ringArea(l.poly)), 0) + Math.abs(ringArea(lot.poly))
      expect(Math.abs(ringArea(lot.poly)) / court).toBeLessThanOrEqual(0.4 + 1e-6)
    }
    expect(n).toBeGreaterThan(0)
  })
  it('villas and detached keep their driveways', () => {
    expect(Array.from({ length: 20 }, (_, s) => layoutPiece(piece, sides, 'detached', ctxF(s, 'residential', { kind: 'driveway' })).some((l) => l.parking?.layout.kind === 'driveway')).filter(Boolean).length).toBeGreaterThan(5)
  })
})

describe('carve: the cutter wedge rule', () => {
  // the back rim slants from (0, 16) to (100, 17): the lot's inner edge x = 16 touches the front rim at one end and ends 0.16 m short of the back rim
  const piece: Pt[] = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 17 }, { x: 0, y: 16 }]
  const lot: LotOut = { poly: rectPoly(0, 0, 16, 16), kind: 'parking', buildings: [] }
  const holder = (out: LotOut[], p: Pt) => out.slice(1).find((l) => pointInRing(p, l.poly))
  const pointInRing = (p: Pt, r: Pt[]) => r.reduce((c, a, i) => { const b = r[(i + 1) % r.length]; return (a.y > p.y) !== (b.y > p.y) && p.x < a.x + (p.y - a.y) / (b.y - a.y) * (b.x - a.x) ? !c : c }, false)
  it('an edge touching the rim at one end within 1.5 m moves out by its far gap: the wedge is lost ground', () => {
    const out = carve(piece, [lot], [], 'yard')
    expect(holder(out, { x: 16.1, y: 8 })).toBeUndefined()
    expect(holder(out, { x: 16.3, y: 8 })).toBeDefined()
  })
  it('the edge stays flush when the wedge would cut a building beside the lot', () => {
    const b = { shape: 'A1', footprint: rectPoly(16, 0, 24, 15), details: [] }
    const out = carve(piece, [lot], [b], 'yard'), h = holder(out, { x: 28, y: 8 })!
    expect(h.buildings).toEqual([b])
    expect(insideRing(b.footprint, h.poly, 0.05)).toBe(true)
    expect(holder(out, { x: 16.1, y: 8 })).toBe(h)
  })
  it('the flush fallback is per edge: the edge beside a building stays, a pinching edge still moves', () => {
    // the front rim bends down past x = 50, so the lot pushed out to it touches it at (60, -0.2) only: its front edge leaves a pinching wedge;
    // the back rim slants from (0, 16) to (100, 17), so the lot's left edge (a building beside it) ends 0.6 m short of it
    const pc: Pt[] = [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 100, y: -1 }, { x: 100, y: 17 }, { x: 0, y: 16 }]
    const lt: LotOut = { poly: [{ x: 60, y: -0.2 }, { x: 76, y: -0.2 }, { x: 76, y: 16 }, { x: 60, y: 16 }], kind: 'parking', buildings: [] }
    const b = { shape: 'A1', footprint: rectPoly(44, 0, 16, 15), details: [] }
    const out = carve(pc, [lt], [b], 'yard'), h = out.find((l) => l.buildings.length)!
    expect(insideRing(b.footprint, h.poly, 0.05)).toBe(true)
    for (const l of out.slice(1)) expect(simpleParts(ringArea(l.poly) < 0 ? [...l.poly].reverse() : l.poly)).toHaveLength(1)
    expect(holder(out, { x: 70, y: -0.3 })).toBeUndefined() // the wedge under the front edge is lost ground
  })
})

describe('officepark (R60, T32)', () => {
  it.skipIf(!FULL)('officepark: 2-4 office buildings, one drive, entrance lots, green rest', () => {   // T32 unit
    const op = rectPoly(0, 0, 160, 110), sd = sidesOf(op, [12, 7.5, 7.5, 7.5])                  // the arterial side is the front
    for (let s = 0; s < 40; s++) {
      const out = layoutPiece(op, sd, 'officepark', ctxF(s, 'corp', { kind: 'entrance' })), bs = out.flatMap((l) => l.buildings)
      expect(bs.length).toBeGreaterThanOrEqual(2); expect(bs.length).toBeLessThanOrEqual(4); for (const b of bs) expect(['A3', 'A11']).toContain(b.shape)
      const drive = out.filter((l) => l.kind === 'plaza' && l.parking?.layout.path && l.parking.layout.path[0].y <= 1e-6 && bs.some((x) => ringGap(l.poly, x.footprint) <= 0.05))          // the drive from the front that ends at a building (estate extensions and stubs to the front street end at lots)
      expect(drive).toHaveLength(1); const [a, b] = drive[0].parking!.layout.path!; expect(Math.abs(a.x - b.x)).toBeLessThanOrEqual(1e-6)          // straight inward (the front runs along x)
      expect(bs.some((x) => ringGap(drive[0].poly, x.footprint) <= 0.05)).toBe(true)
      const lots = out.filter((l) => l.kind === 'parking' && l.parking!.layout.stalls > 0); expect(lots.length).toBeGreaterThanOrEqual(1)
      for (const l of lots) for (const x of l.parking!.serves) expect(nearFacade(l.poly, x, l.parking!.serves.length === 2 ? 3.05 : 2.05)).toBe(true)
      for (const x of bs) expect(lots.some((l) => l.parking!.serves.includes(x) && nearFacade(l.poly, x, 3.05)), `seed ${s}`).toBe(true)          // T32 with R61: a lot at every office building's entrance
      expect(out.filter((l) => !l.buildings.length && !l.parking && l.kind !== 'plaza').every((l) => l.kind === 'green')).toBe(true)
    }
  })
  // R60: n = clamp(round(fit area / 2500), 2, 4); sizes on the 2 m grid, 15 m apart (a 100 x 75 piece has n = 3, 85 x 65 has n = 2)
  it.each([[160, 110, 4], [100, 75, 3], [85, 65, 2]])('officepark %i x %i: at most %i buildings, one reaching it, sizes and spacing as R60', (w, d, n) => {
    const op = rectPoly(0, 0, w, d), sd = sidesOf(op, [12, 7.5, 7.5, 7.5]); let most = 0
    for (let s = 0; s < 60; s++) {
      const bs = layoutPiece(op, sd, 'officepark', ctxF(s, 'corp', { kind: 'entrance' })).flatMap((l) => l.buildings)
      expect(bs.length, `seed ${s}`).toBeLessThanOrEqual(n); most = Math.max(most, bs.length)
      for (const b of bs) {
        const bx = boxOf(b.footprint), lo = Math.min(bx.x1 - bx.x0, bx.y1 - bx.y0), hi = Math.max(bx.x1 - bx.x0, bx.y1 - bx.y0)
        if (b.shape === 'A11') { expect(lo, `${s} A11`).toBeGreaterThanOrEqual(18 - 1e-6); expect(hi, `${s} A11`).toBeLessThanOrEqual(24 + 1e-6) }
        else { expect(hi, `${s} A3`).toBeGreaterThanOrEqual(30 - 1e-6); expect(hi, `${s} A3`).toBeLessThanOrEqual(60 + 1e-6); expect(Math.round(hi) % 2, `${s} A3 grid`).toBe(0); expect(lo, `${s} A3`).toBeGreaterThanOrEqual(12 - 1e-6); expect(lo, `${s} A3`).toBeLessThanOrEqual(16 + 1e-6) }
      }
      bs.forEach((a, i) => bs.slice(i + 1).forEach((c) => expect(ringGap(a.footprint, c.footprint), `seed ${s}`).toBeGreaterThanOrEqual(15 - 1e-6)))
    }
    expect(most).toBe(n)
  })
  it('officeParkOk: fewer than two buildings, no drive, and an unclean estate each refuse a layout (the index lays rows)', () => {
    const op = rectPoly(0, 0, 160, 110), sd = sidesOf(op, [12, 7.5, 7.5, 7.5]), good = layoutPiece(op, sd, 'officepark', ctxF(3, 'corp', { kind: 'entrance' }))
    expect(officeParkOk(good, () => true, true)).toBe(true); expect(cleanEstate(good)).toBe(true)
    // fewer than two kept buildings: the dry / accepted filter drops all but one
    const first = good.flatMap((l) => l.buildings)[0]
    expect(officeParkOk(good, (b) => b === first)).toBe(false)
    // no drive: the drive's lot is gone
    expect(officeParkOk(good.filter((l) => !l.parking?.layout.path))).toBe(false)
    // unclean: a building outside its lot, a lot over another
    const out = good.map((l) => (l.buildings.length ? { ...l, poly: rectPoly(0, 0, 5, 5) } : l))
    expect(officeParkOk(out, () => true, true)).toBe(false); expect(officeParkOk(out)).toBe(true) // only a parking re-lay is judged strictly
    expect(cleanEstate([good[0], good[0]])).toBe(false)
  })
  it.skipIf(!FULL)('officepark: a long block can leave the drive no building to reach: no drive plaza, officeParkOk refuses', () => {
    const op = rectPoly(0, 0, 400, 70), sd = sidesOf(op, [12, 7.5, 7.5, 7.5]); let none = 0
    for (let s = 0; s < 60; s++) {
      const out = layoutPiece(op, sd, 'officepark', ctxF(s, 'corp', { kind: 'entrance' })), has = out.some((l) => l.parking?.layout.path)
      expect(officeParkOk(out), `seed ${s}`).toBe(has && out.flatMap((l) => l.buildings).length >= 2)
      if (!has) none++
    }
    expect(none).toBeGreaterThan(0)
  })
})
