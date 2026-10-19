import { difference, intersection, type Geom } from '../clip'
import { pointInRings, ringArea, ringCentroid, simplifyPolyline, type Pt } from '../geometry'
import type { Rng } from '../rng'
import type { BlockStyle, LotKind } from '../types'
import { compositeChance, makeComposite } from './composites'
import { accepted, boxRing, fitBox, holds, subBox, widthOk, type FitBox } from './fitbox'
import { MIN_FIT } from './fabrics'
import { PARK, band, frontSide, layoutBox, nearestEdge, onStreet, opposite, ringGap, type BoxEdge, type Lane, type ParkPlan } from './parking'
import type { ParkingLayout } from '../types'
import type { Side } from './setback'
import { distToPolyline } from '../terrain/rivers'
import { chooseShape, cornerShape, fitShape, placeBoxes, sizeShape, type DensityClass, type SheetZone } from './shapes'
import { STRIP_PARAMS, simpleParts, stripLots, type StripLot } from './strips'
import { sidesOf } from './setback'
import { insetOrLargest } from '../streets/lots'

/*
 * Draw order (rng.lots / rng.shapes / rng.composites), fixed per fabric:
 * - strip fabrics: lots: depth, gap (once per block), then stripLots' own draws, then per non-filler lot the vacancy chance and
 *   (villas only) the pool chance and up to 12 pool tries; a lot repeating its side neighbour's shape and width draws its shape once more; in dense/packed perimeter, terrace, shophouse and rows the interior leftover then draws per
 *   rear ring gap, depth and stripLots' draws (rearRings), its lots' shapes as `building`. Per lot, shapes: chooseShape, sizeShape, (fitShape mirror); composites: chance, then
 *   makeComposite's draws. A composite wins over the drawn shape.
 * - zeilen: lots: twist sign, twist size, first offset, one spacing per further line; shapes: fitShape per slab. With `ctx.park` (zeilen form): park.rng: layoutBox's one next() per lot tried, in gap order (first margin, gaps, last margin; per gap depth 16 then 11, ends start then end).
 * - tower-park / plaza: lots: n, then per try size (w, d), x, y; shapes: chooseShape on a successful placement, fitShape.
 * - podium: lots: width and depth fractions, x, y; shapes: fitShape (mirror, base template, turn, then per tower kind, size, x, y). bigbox (fit box up to 171 m; longer ones as sheds): lots: hall fraction; then as `building`. sheds: lots: n, gap, per hall w, d.
 * - bigbox / sheds with `ctx.park`: park.rng: style, band side chance, g, offset, (industrial form only) the truck yard multiplier m = 1 + next() (once, before the attempts), then layoutBox's one next() per lot tried (an industrial side lot whose front entry misses the street tries its outer end: a second next()); lots/shapes/composites draw as above for each attempt's halls. Attempts: retail and deck front only, k0..1 modules deep (a deck attempt draws no layoutBox and never falls back to a surface lot); industrial the drawn style then the other, per depth the office end then the other end.
 * - strip with `ctx.park` (before the lots): park.rng: front chance 0.6, side end chance, g, offset; the first non-corner, non-vacant lot on the strip's longest street side (setback 7.5) where the reservation works takes it; retail form only, a deck form draws but parks nothing (a failed try already drew its slab). Then layoutBox's one next().
 * - tower-park with `ctx.park` (before the lots): park.rng: rear chance 0.6, side end chance, offset, then layoutBox's one next() (none for a deck form); rear -> side -> no lot, geometry checked before any building draw. podium draws nothing on park.rng.
 * - gap form (perimeter, shophouse, blockfill; after the whole layout): park.rng: layoutBox's one next() per lot tried (vacant lots by area, then the courtyard's drives); no other draw.
 * - villas / detached with `ctx.park` (after the strips and pools): park.rng: per built lot with a chord, stall count chance 0.5 (true = 2); a driveway that would take the total over capArea is skipped.
 * - garage rows (garageRow form; terrace, rows): after the whole layout, no park.rng draw (garageRow draws none; frontLot / courtyardLot make no layoutBox call). zeilen garage row: no draw.
 * - garage: lots: which short end.
 * `building` (halls, strip lots): shapes chooseShape + sizeShape, composites chance (+ composite), shapes fitShape.
 */

export type Bld = { shape: string; footprint: Pt[]; details: Pt[][] }
export interface LotOut { poly: Pt[]; kind: LotKind; buildings: Bld[]; vacant?: true; parking?: { layout: ParkingLayout; serves: Bld[] }; interior?: true; chord?: [Pt, Pt]; apron?: Pt[] }
export interface BlockCtx { zone: SheetZone; density: DensityClass; rng: { lots: Rng; shapes: Rng; composites: Rng }; park?: ParkPlan }

const dist = (a: Pt, b: Pt) => Math.hypot(b.x - a.x, b.y - a.y)
const ring = (p: Pt[]) => p.map((q) => [q.x, q.y] as [number, number])
const unring = (r: [number, number][]): Pt[] => r.slice(0, -1).map(([x, y]) => ({ x, y }))

/**
 * the outer rings of a clipper result. A part with a hole (a lot a fit-box rounding left 0-0.5 m off the piece edge) is opened by a 0.3 m bridge
 * from the hole's edge nearest the outline to the outline, so no ring swallows the lot; at most 8 nested bridges
 */
function solids(pgs: Array<[number, number][][]>, depth = 0): Pt[][] {
  return pgs.flatMap((pg) => {
    if (pg.length === 1 || depth > 8) return [ccw(unring(pg[0]))]
    const h = unring(pg[1]), o = unring(pg[0])
    // the hole's edge midpoint nearest the outline, and the nearest outline point to it: the bridge runs between them
    let best = { d: Infinity, m: h[0], q: o[0] }
    h.forEach((a, k) => {
      const b = h[(k + 1) % h.length], m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      o.forEach((c, n) => {
        const e = o[(n + 1) % o.length], dx = e.x - c.x, dy = e.y - c.y, t = Math.max(0, Math.min(1, ((m.x - c.x) * dx + (m.y - c.y) * dy) / ((dx * dx + dy * dy) || 1)))
        const q = { x: c.x + t * dx, y: c.y + t * dy }, d = Math.hypot(m.x - q.x, m.y - q.y)
        if (d < best.d) best = { d, m, q }
      })
    })
    const { m, q, d } = best, nx = d > 1e-9 ? (q.x - m.x) / d : 1, ny = d > 1e-9 ? (q.y - m.y) / d : 0, tx = -ny, ty = nx, e = 0.15
    const at = (a: number, t: number) => ({ x: m.x + nx * a + tx * t, y: m.y + ny * a + ty * t })
    const bridge = ring([at(-0.1, -e), at(d + 1, -e), at(d + 1, e), at(-0.1, e)])
    return solids(difference(pg, [bridge]), depth + 1)
  })
}
const ccw = (r: Pt[]) => (ringArea(r) < 0 ? [...r].reverse() : r)
/**
 * a reserved lot as a cutter: its edges on the `outline` or touched by one of its vertices (within 1 cm; every edge without an outline) moved 0.05 m outward, adjacent
 * offset lines meeting (parallel ones keep the normal shift). A lot laid flush on the piece outline or the hall line sits up to
 * 1 mm off it after clipper's 1 mm snap; cutting with the lot itself leaves that sliver, which clipper closes into a
 * self-touching ring that `emit` drops. Edges inside the outline stay flush, so the lot's neighbours keep their ground.
 */
const cutter = (r0: Pt[], outline?: Pt[], g = 0.05, avoid: Pt[][] = []): [number, number][] => {
  const r = ccw(r0), n = r.length, rim = outline && [...outline, outline[0]]
  const off = r.map((a, i) => {
    const b = r[(i + 1) % n], l = dist(a, b) || 1, nx = (b.y - a.y) / l, ny = -(b.x - a.x) / l
    // an edge touching a slanted rim at one end (a lot pushed out to the rim, `flushFront`) leaves a wedge that pinches its neighbour's ring at the touch:
    // the edge moves out by its far end's gap too (up to 1.5 m; the wedge is lost ground)
    const da = rim ? distToPolyline(a, rim) : 0, db = rim ? distToPolyline(b, rim) : 0, dm = rim ? distToPolyline({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, rim) : 0
    // (an edge with both ends on the rim but its midpoint off it spans a narrow piece from rim to rim: it stays)
    let d = !rim || dm <= 0.01 || outline!.some((v) => distToPolyline(v, [a, b]) <= 0.01) ? g : Math.min(da, db) <= 0.05 && Math.max(da, db) <= 1.5 && !(Math.max(da, db) <= 0.05 && dm > 0.05) ? Math.max(da, db) + g : 0
    // the wedge must not cut into a building beside this edge (`avoid`, e.g. a strip lot's slab): then this edge alone stays flush
    if (d > g && avoid.some((f) => overlap([a, b, { x: b.x + nx * d, y: b.y + ny * d }, { x: a.x + nx * d, y: a.y + ny * d }], f) > 0.01)) d = 0
    return { x: a.x + nx * d, y: a.y + ny * d, ux: (b.x - a.x) / l, uy: (b.y - a.y) / l, nx: nx * d, ny: ny * d }
  })
  return ring(r.map((p, i) => {
    const e = off[(i + n - 1) % n], f = off[i], den = e.ux * f.uy - e.uy * f.ux
    if (Math.abs(den) < 1e-9) return { x: p.x + f.nx, y: p.y + f.ny }
    const t = ((f.x - e.x) * f.uy - (f.y - e.y) * f.ux) / den
    return { x: e.x + e.ux * t, y: e.y + e.uy * t }
  }))
}
const circle = (c: Pt, r: number): Pt[] => Array.from({ length: 24 }, (_, i) => ({ x: c.x + r * Math.cos((i * Math.PI) / 12), y: c.y + r * Math.sin((i * Math.PI) / 12) }))
const CONTINUOUS = new Set<BlockStyle>(['perimeter', 'terrace', 'shophouse'])
const MODE: Partial<Record<BlockStyle, 'continuous' | 'detached' | 'villas' | 'gapped'>> = { perimeter: 'continuous', terrace: 'continuous', shophouse: 'continuous', detached: 'detached', villas: 'villas', rows: 'gapped', strip: 'gapped' }
const HALLS = ['A1', 'A2', 'A3', 'A18']
const ALLOWED: Partial<Record<BlockStyle, string[]>> = {
  perimeter: ['A1', 'A2', 'A3', 'A20'], terrace: ['A1'], shophouse: ['A1', 'A3'], detached: ['A1', 'A2', 'A4', 'A20'],
  rows: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A10', 'A17', 'A20', 'A23'], villas: ['A1', 'A2', 'A4', 'A5', 'A6', 'A7', 'A10', 'A20'], strip: ['A1', 'A2', 'A3', 'A4', 'A6', 'A8', 'A20'], compound: ['A2', 'A3', 'A6', 'A9', 'A11'],
}

/** R30 */
export function lotKind(lot: Pt[], buildings: Pt[][], filler: LotKind): LotKind {
  const built = buildings.reduce((s, b) => s + Math.abs(ringArea(b)), 0)
  return 1 - built / Math.abs(ringArea(lot)) < 0.15 - 1e-9 ? 'building' : filler
}

/** R29; only the parking generator makes parking (the garage keeps its apron): leftovers are yard, corp leftovers plazas */
export function fillerOf(fabric: BlockStyle, zone: SheetZone, where: 'interior' | 'gap' | 'corner' | 'margin' | 'apron'): LotKind {
  if (where === 'corner' || where === 'margin' || fabric === 'plaza') return 'plaza'
  if (fabric === 'garage') return 'parking'
  if (where === 'apron') return 'yard'
  if (fabric === 'strip') return 'yard'
  if (['terrace', 'zeilen', 'detached', 'villas'].includes(fabric) || (fabric === 'tower-park' && zone === 'residential')) return 'green'
  return zone === 'residential' || zone === 'fringe' ? 'green' : zone === 'corp' ? 'plaza' : 'yard'
}

/** shape choice, sizing (R24 fallback A1 at 0.85), composite chance; `whole` = the box as given */
function building(allowed: string[], fit: FitBox, mode: 'continuous' | 'detached' | 'villas' | 'gapped' | 'whole', fabric: BlockStyle, ctx: BlockCtx): Bld | null {
  const { zone, density, rng } = ctx
  const id = chooseShape(allowed, zone, density, fit, rng.shapes)
  let box = id ? (mode === 'whole' ? fit : sizeShape(id, fit, mode, rng.shapes)) : null
  let shape = id
  if (!id || !box) {
    // strip: highway slivers run 9-12 m deep; keep up to 10 m of their depth and build down to 8 m, and no narrower than 8 m
    const w = Math.floor(0.85 * fit.w), d = fabric === 'strip' ? Math.min(Math.floor(fit.d), Math.max(10, Math.floor(0.85 * fit.d))) : Math.floor(0.85 * fit.d)
    shape = 'A1'; box = w >= (fabric === 'strip' ? 8 : 6) && d >= (fabric === 'strip' ? 8 : 10) ? { ...fit, w, d } : null
  }
  const comp = rng.composites.chance(compositeChance(fabric, zone)) ? makeComposite(fit, zone, density, CONTINUOUS.has(fabric), rng.composites) : null
  return comp ?? (box && shape ? { shape, ...fitShape(shape, box, rng.shapes) } : null)
}

/** the corner quad (corner, projection, inner point, projection) of a four-vertex lot, or null */
function cornerQuad(lot: StripLot): Pt[] | null {
  const p = ccw(lot.poly)
  if (p.length !== 4) return null
  const ang = p.map((v, i) => {
    const a = p[(i + 3) % 4], b = p[(i + 1) % 4]
    return (Math.acos(Math.max(-1, Math.min(1, ((a.x - v.x) * (b.x - v.x) + (a.y - v.y) * (b.y - v.y)) / (dist(a, v) * dist(b, v))))) * 180) / Math.PI
  })
  const k = ang.reduce((b, a, i) => (Math.abs(a - lot.corner!) < Math.abs(ang[b] - lot.corner!) ? i : b), 0)
  return [p[k], p[(k + 1) % 4], p[(k + 2) % 4], p[(k + 3) % 4]]
}

/** continuous fronts: fitBox snaps to a 1 m grid, so stretch the box over the whole chord (party walls touch) when the lot still holds it */
function widen(fit: FitBox, lot: StripLot): FitBox {
  const u = { x: Math.cos(fit.angle), y: Math.sin(fit.angle) }
  const xs = lot.chord.map((p) => (p.x - fit.origin.x) * u.x + (p.y - fit.origin.y) * u.y)
  const x0 = Math.min(...xs), w = Math.max(...xs) - x0
  if (w <= fit.w + 1e-9) return fit
  const box = subBox(fit, x0, 0, w, fit.d)
  return difference([ring(boxRing(box))], [ring(lot.poly)]).every((pg) => Math.abs(ringArea(unring(pg[0]))) < 1e-3) ? box : fit
}

/** per-lot step: corner rule (R26) -> shape -> size -> fit -> composite chance -> filler kind; also used for megablock rings */
export function buildLot(lot: StripLot, fabric: BlockStyle, ctx: BlockCtx, shapes?: string[], avoid?: { shape: string; w: number }, fitOver?: FitBox): LotOut {
  const filler = (w: Parameters<typeof fillerOf>[2]) => fillerOf(fabric, ctx.zone, w)
  const none = (w: Parameters<typeof fillerOf>[2]): LotOut => ({ poly: lot.poly, kind: filler(w), buildings: [], chord: lot.chord, ...(lot.filler && lot.side < 0 ? { interior: true as const } : {}) })
  if (lot.filler) return none(lot.side < 0 ? 'interior' : 'gap')
  let fit = fitOver ?? fitBox(lot.poly, lot.chord)
  if (CONTINUOUS.has(fabric) && !shapes && !fitOver) fit = widen(fit, lot)
  let b: Bld | null = null
  let direct = false
  const quad = lot.corner !== undefined ? cornerQuad(lot) : null
  if (quad) {
    const c = cornerShape(quad, lot.corner!, fabric, CONTINUOUS.has(fabric), Math.abs(ringArea(lot.poly)))
    if (c.id === 'A4' && holds(fit, 10, 10)) { b = { shape: 'A4', ...fitShape('A4', fit, ctx.rng.shapes) }; direct = true }
    else if (c.id && c.id !== 'A4') { b = { shape: c.id, footprint: c.footprint!, details: [] }; direct = true }
    else if (!c.id && !c.fit) return none('corner')
  }
  const draw = () => (shapes ? building(shapes, fit, 'gapped', fabric, ctx) : building(ALLOWED[fabric] ?? ['A1'], fit, MODE[fabric] ?? 'gapped', fabric, ctx))
  if (!direct) b = draw()
  // user review: the same shape at the same width as the previous lot on this side is drawn again, once
  if (!direct && b && avoid && b.shape === avoid.shape && frontWidth(b.footprint, lot.chord) === avoid.w) { const b2 = draw(); if (b2) b = b2 }
  if (!b) return none('interior')
  return { poly: lot.poly, kind: lotKind(lot.poly, [b.footprint], filler('interior')), buildings: [b], chord: lot.chord }
}

/** R29 pool: 4-6 x 8-12 m, 3 m clear of the house and the lot edge, 12 tries */
function pool(lot: LotOut, chord: [Pt, Pt], rng: Rng): LotOut[] {
  if (lot.kind !== 'green' || !lot.buildings.length || !rng.chance(0.4)) return []
  const fit = fitBox(lot.poly, chord), house: Geom = [ring(lot.buildings[0].footprint)]
  for (let t = 0; t < 12; t++) {
    const d = rng.int(4, 6), w = rng.int(8, 12)
    if (w > fit.w || d > fit.d) continue
    const x = rng.next() * (fit.w - w), y = rng.next() * (fit.d - d)
    const wide = ring(boxRing(subBox(fit, x - 3, y - 3, w + 6, d + 6)))
    if (difference([wide], [ring(lot.poly)]).length || intersection([wide], house).length) continue
    return [{ poly: boxRing(subBox(fit, x, y, w, d)), kind: 'pool', buildings: [] }]
  }
  return []
}

const whole = (piece: Pt[], fabric: BlockStyle, ctx: BlockCtx, bs: Bld[], where: Parameters<typeof fillerOf>[2] = 'interior'): LotOut[] =>
  [{ poly: piece, kind: lotKind(piece, bs.map((b) => b.footprint), fillerOf(fabric, ctx.zone, where)), buildings: bs }]

/** R15: up to 40 tries per building, >= `spacing` m apart (20; tower-park 12); `size` draws a candidate w x d */
function scatter(fit: FitBox, n: number, size: () => [number, number] | null, allowed: string[], ctx: BlockCtx, spacing = 20): Bld[] {
  const r = ctx.rng.lots, placed: number[][] = [], out: Bld[] = []
  for (let i = 0; i < n; i++) {
    for (let t = 0; t < 40; t++) {
      const sz = size()
      if (!sz) break
      const [w, d] = sz, x = r.int(0, Math.floor(fit.w - w)), y = r.int(0, Math.floor(fit.d - d))
      if (placed.some((p) => Math.hypot(Math.max(0, x - p[0] - p[2], p[0] - x - w), Math.max(0, y - p[1] - p[3], p[1] - y - d)) < spacing)) continue
      const id = chooseShape(allowed, ctx.zone, ctx.density, { ...fit, w, d }, ctx.rng.shapes)
      if (!id) continue
      const dd = id === 'A13' ? Math.round(w * 0.65) : d
      placed.push([x, y, w, d])
      out.push({ shape: id, ...fitShape(id, subBox(fit, x, y, w, dd), ctx.rng.shapes) })
      break
    }
  }
  return out
}

/** R14 */
function zeilen(piece: Pt[], chord: [Pt, Pt], ctx: BlockCtx): { bs: Bld[]; ang: number; rows: Array<{ y: number; a: number; b: number }>; ymin: number; ymax: number } {
  const r = ctx.rng.lots
  const ang = Math.atan2(chord[1].y - chord[0].y, chord[1].x - chord[0].x) + (r.chance(0.5) ? 1 : -1) * r.next() * (15 * Math.PI) / 180
  const c = Math.cos(ang), s = Math.sin(ang)
  const toF = (p: Pt): Pt => ({ x: p.x * c + p.y * s, y: -p.x * s + p.y * c })
  const fromF = (x: number, y: number): Pt => ({ x: x * c - y * s, y: x * s + y * c })
  const F = piece.map(toF), ymin = Math.min(...F.map((p) => p.y)), ymax = Math.max(...F.map((p) => p.y))
  const out: Bld[] = [], rows: Array<{ y: number; a: number; b: number }> = []
  let y = ymin + 6 + r.next() * 10
  for (; y + 6 <= ymax; y += r.int(25, 35)) {
    const band = intersection([ring(piece)], [ring([fromF(-1e5, y - 6), fromF(1e5, y - 6), fromF(1e5, y + 6), fromF(-1e5, y + 6)])])
    let best: [number, number] | null = null
    for (const pg of band) {
      const P = unring(pg[0]).map(toF)
      const len = (x: number) => {
        const ys: number[] = []
        P.forEach((a, i) => { const b = P[(i + 1) % P.length]; if (a.x <= x !== b.x <= x) ys.push(a.y + ((x - a.x) / (b.x - a.x)) * (b.y - a.y)) })
        ys.sort((p, q) => p - q)
        let l = 0
        for (let i = 0; i + 1 < ys.length; i += 2) l += ys[i + 1] - ys[i]
        return l
      }
      const xs = [...new Set([...P.map((p) => p.x), ...Array.from({ length: Math.ceil(Math.max(...P.map((p) => p.x))) - Math.floor(Math.min(...P.map((p) => p.x))) + 1 }, (_, k) => Math.floor(Math.min(...P.map((p) => p.x))) + k)])].sort((a, b) => a - b)
      let run: [number, number] | null = null
      const close = () => { if (run && (!best || run[1] - run[0] > best[1] - best[0])) best = run; run = null }
      for (let i = 0; i + 1 < xs.length; i++) {
        if (xs[i + 1] - xs[i] < 1e-6) continue
        if (len(xs[i] + 1e-6) >= 12 - 1e-3 && len(xs[i + 1] - 1e-6) >= 12 - 1e-3) run = run ? [run[0], xs[i + 1]] : [xs[i], xs[i + 1]]
        else close()
      }
      close()
    }
    if (!best) continue
    const [a, b] = best as [number, number], L = Math.floor(Math.min(80, b - a))
    if (L < 40) continue
    const x0 = a + (b - a - L) / 2
    out.push({ shape: 'A3', ...fitShape('A3', { origin: fromF(x0, y - 6), angle: ang, w: L, d: 12 }, ctx.rng.shapes) })
    rows.push({ y, a: x0, b: x0 + L })
  }
  return { bs: out, ang, rows, ymin, ymax }
}

/** a hall (or shed) with its box in the fit frame of the piece */
interface Placed { b: Bld; x: number; y: number; w: number; d: number }
type HallAt = 'centre' | 'start' | 'end'

/** P7/T2: one of the lot's entry rings sits on a street side (1.25 m: the fit box snaps to a 1 m grid) */
const opensOnStreet = (lot: LotOut, sides: Side[]): boolean => lot.parking!.layout.entries.some((e) => onStreet(e, sides, 1.25))

/** a parking lot on `box`, served from its `front` edge; null when no stall fits; `single` lets a box too small for a double module take one bay */
export function parkLot(box: FitBox, front: BoxEdge, street: BoxEdge, lane: Lane, serves: Bld[], rng: Rng, single = false): LotOut | null {
  const layout = layoutBox(box, front, street, lane, rng, single)
  return layout.stalls > 0 ? { poly: boxRing(box), kind: 'parking', buildings: [], parking: { layout, serves } } : null
}

/** a parking deck (F14) filling `box`, entered from `street`; null unless the box holds 30 x 24 m. The layout has no bays: stalls 3 per 25 m2 of floor, 3 decks */
export function deckLot(box: FitBox, street: BoxEdge, serves: Bld[]): LotOut | null {
  if (!holds(box, 30, 24)) return null
  const { w, d } = box
  const e = { front: [(w - 8) / 2, 0, 8, 1], back: [(w - 8) / 2, d - 1, 8, 1], start: [0, (d - 8) / 2, 1, 8], end: [w - 1, (d - 8) / 2, 1, 8] }[street]
  const r = Math.min(10, Math.min(w, d) / 2 - 2), at = subBox(box, 16, d / 2, 0, 0).origin
  const layout: ParkingLayout = { stalls: 3 * Math.floor(w * d / 25), angle: box.angle, bays: [], aisles: [], lanes: [], walkways: [], islands: [], entries: [boxRing(subBox(box, e[0], e[1], e[2], e[3]))], servesIds: [], kind: 'deck' }
  return { poly: boxRing(box), kind: 'parking', buildings: [{ shape: 'F14', footprint: boxRing(box), details: [circle(at, r), circle(at, 2)] }], parking: { layout, serves } }
}

export type MakeLot = (box: FitBox, front: BoxEdge, street: BoxEdge) => LotOut | null

/**
 * V6: a Garagenhof in `box`: n' = min(n, 16, floor(len / 3)) boxes of 3 x 6 m behind a 6 m lane on the `lane` edge, the row 3n' x 12 centred
 * (whole metres) along that edge. The entry is 8 m centred on the lane edge when `street` is it, else the 6 m lane mouth at the `street` end.
 * null: under 6 boxes, under 12 m across the lane, or the street opposite the lane.
 */
export function garageRow(box: FitBox, lane: BoxEdge, street: BoxEdge, n: number): LotOut | null {
  const alongX = lane === 'front' || lane === 'back', len = alongX ? box.w : box.d, dep = alongX ? box.d : box.w, m = Math.min(n, 16, Math.floor(len / 3))
  if (m < 6 || dep < 12 || street === opposite(lane)) return null
  const L = 3 * m, off = Math.floor((len - L) / 2)
  // (a along the lane edge, b across it, wa, wb) -> the box frame
  const rect = (a: number, b: number, wa: number, wb: number): Pt[] => boxRing(
    lane === 'front' ? subBox(box, a, b, wa, wb) : lane === 'back' ? subBox(box, a, box.d - b - wb, wa, wb) : lane === 'start' ? subBox(box, b, a, wb, wa) : subBox(box, box.w - b - wb, a, wb, wa))
  // the low end of the lane (a = 0) is the box's front or start edge
  const mouth = street === lane ? null : street === 'front' || street === 'start' ? off : off + L - 1
  const entry = mouth === null ? rect(off + (L - 8) / 2, 0, 8, 1) : rect(mouth, 0, 1, 6)
  const details = Array.from({ length: m }, (_, i) => rect(off + 3 * i, 6, 3, 6))
  const layout: ParkingLayout = { stalls: m, angle: box.angle, bays: [], aisles: [rect(off, 0, L, 6)], lanes: [], walkways: [], islands: [], entries: [entry], servesIds: [], kind: 'garages' }
  return { poly: rect(off, 0, L, 12), kind: 'parking', buildings: [{ shape: 'G1', footprint: rect(off, 6, L, 6), details }], parking: { layout, serves: [] } }
}

/**
 * V7: the truck yard of `hall` (boxes in the fit frame), `m` times its footprint: behind it (the hall's width) first, else beside it on the side away
 * from the employee lot (`at` = that lot's end, the hall's depth). At least 12 m deep, inside the piece, on a street, clear of the other halls.
 * `apron` = the 12 m next to the hall. null = no yard.
 */
function truckYard(fit: FitBox, hall: Placed, at: HallAt, m: number, sides: Side[], piece: Pt[], others: Placed[] = []): LotOut | null {
  // the hall's footprint extent in the fit frame (a shape can stand inside its box): the yard and its apron touch the building, not the box
  const cs = Math.cos(fit.angle), sn = Math.sin(fit.angle), loc = hall.b.footprint.map((p) => ({ x: (p.x - fit.origin.x) * cs + (p.y - fit.origin.y) * sn, y: -(p.x - fit.origin.x) * sn + (p.y - fit.origin.y) * cs }))
  const x0 = Math.min(...loc.map((p) => p.x)), x1 = Math.max(...loc.map((p) => p.x)), y0 = Math.min(...loc.map((p) => p.y)), y1 = Math.max(...loc.map((p) => p.y))
  const left = at === 'end', A = Math.abs(ringArea(hall.b.footprint)) // floor below: m < 2 stays under twice the footprint
  const behind = { x: x0, y: y1, w: x1 - x0, d: Math.min(fit.d - y1, Math.floor(m * A / (x1 - x0))) }
  const dS = Math.min(left ? x0 : fit.w - x1, Math.floor(m * A / (y1 - y0)))
  const beside = { x: left ? x0 - dS : x1, y: y0, w: dS, d: y1 - y0 }
  for (const [c, vertical] of [[behind, true], [beside, false]] as const) {
    const depth = vertical ? c.d : c.w
    if (depth < 12) continue
    const box = subBox(fit, c.x, c.y, c.w, c.d), poly = boxRing(box)
    if (!poly.every((p) => pointInRings(p, [piece]) || distToPolyline(p, [...piece, piece[0]]) <= 0.05) || !onStreet(poly, sides)) continue
    if (others.some((o) => o !== hall && c.x < o.x + o.w && o.x < c.x + c.w && c.y < o.y + o.d && o.y < c.y + c.d)) continue
    const apron = vertical ? subBox(fit, c.x, c.y, c.w, 12) : subBox(fit, left ? c.x + c.w - 12 : c.x, c.y, 12, c.d)
    return { poly, kind: 'yard', buildings: [], apron: boxRing(apron) }
  }
  return null
}

/**
 * the box x..x+w along the fit box front, `d` deep, pushed out over the fit front to the piece rim within its own width: the fit box front sits at
 * the innermost point of the whole chord side, so a lot on a street that bends away from the chord would stand off it (one point of contact stays)
 */
function flushFront(fit: FitBox, piece: Pt[], x: number, w: number, d: number): FitBox {
  const cs = Math.cos(fit.angle), sn = Math.sin(fit.angle), q = piece.map((p) => ({ x: (p.x - fit.origin.x) * cs + (p.y - fit.origin.y) * sn, y: -(p.x - fit.origin.x) * sn + (p.y - fit.origin.y) * cs }))
  // the rim below the box front at a: the highest crossing at or below y = 0
  const rim = (a: number) => Math.max(-Infinity, ...q.flatMap((p, i) => { const o = q[(i + 1) % q.length]; if ((p.x <= a) === (o.x <= a)) return []; const y = p.y + (a - p.x) / (o.x - p.x) * (o.y - p.y); return y <= 1e-6 ? [y] : [] }))
  const y0 = Math.min(0, Math.max(...[x + 1e-6, x + w - 1e-6, ...q.map((p) => p.x).filter((v) => v > x && v < x + w)].map(rim)))
  return Number.isFinite(y0) ? subBox(fit, x, y0, w, d - y0) : subBox(fit, x, 0, w, d)
}

/** R30: the parks, then what is left of the piece, each part holding the buildings whose centroid it contains (the rest `filler`) */
export function carve(piece: Pt[], parks: LotOut[], bs: Bld[], filler: LotKind): LotOut[] {
  const out = [...parks]
  for (const poly of solids(difference([ring(piece)], ...parks.map((p) => [cutter(p.poly, piece, 0.05, bs.map((b) => b.footprint))])))) {
    if (Math.abs(ringArea(poly)) < 1) continue
    const mine = bs.filter((b) => pointInRings(ringCentroid(b.footprint), [poly]))
    out.push({ poly, kind: mine.length ? lotKind(poly, mine.map((b) => b.footprint), filler) : filler, buildings: mine })
  }
  return out
}

/** P5 for strip lots: the lot's fit box gives a 16 m module at the front or one end, the slab goes in the rest; null = lay the lot as before */
function stripPark(l: StripLot, fabric: BlockStyle, ctx: BlockCtx, sides: Side[], d: { front: boolean; at: 'start' | 'end'; g: number; off: number }): { out: LotOut[]; b: Bld } | null {
  const park = ctx.park!, r = park.rng, fit = fitBox(l.poly, l.chord), M = PARK.module
  const rest = d.front ? band(fit, 'front', M).rest : band(fit, d.at, M).rest
  if (d.front ? rest.d < 8 : fit.d < 13 || rest.w < 8) return null
  const b = buildLot(l, fabric, ctx, undefined, undefined, rest).buildings[0]
  if (!b) return null
  let lot: LotOut | null
  if (d.front) {
    const c = Math.cos(fit.angle), sn = Math.sin(fit.angle), xs = b.footprint.map((p) => (p.x - fit.origin.x) * c + (p.y - fit.origin.y) * sn)
    const x0 = Math.min(...xs), F = Math.max(...xs) - x0, w = Math.min(Math.round(d.g * F), Math.floor(park.area / M))
    if (w < Math.max(13, Math.ceil(0.4 * F))) return null
    lot = parkLot(subBox(fit, Math.round(x0 + d.off * (F - w)), 0, w, M), 'back', 'front', 'none', [b], r)
  } else {
    const len = Math.min(Math.floor(fit.d), Math.floor(park.area / M))
    if (len < 13) return null
    lot = parkLot(subBox(fit, d.at === 'start' ? 0 : fit.w - M, 0, M, len), d.at === 'start' ? 'end' : 'start', 'front', 'none', [b], r)
  }
  if (!lot || !onStreet(lot.poly, sides) || !opensOnStreet(lot, sides)) return null
  return { out: carve(l.poly, [lot], [b], fillerOf(fabric, ctx.zone, 'interior')), b }
}

/** P5 for tower-park: a 16k deep lot at the rear, else at a street end, else none (a deck form puts a deck in that box, or nothing); the rest is where the buildings go */
function parkRest(fit: FitBox, fabric: BlockStyle, ctx: BlockCtx, sides: Side[]): { park: LotOut | null; rest: FitBox } {
  const plan = ctx.park
  if (!plan) return { park: null, rest: fit }
  const r = plan.rng, rear = r.chance(0.6), at = r.chance(0.5) ? 'start' as const : 'end' as const, off = r.next()
  const k = Math.min(3, Math.max(1, Math.floor(Math.sqrt(plan.area) / 16))), D = PARK.module * k, [mw, md] = MIN_FIT[fabric]!
  const lotAt = (box: FitBox, rest: FitBox, front: BoxEdge, street: BoxEdge) => {
    if (!holds(rest, mw, md)) return null
    const lot = plan.form.kind === 'deck' ? deckLot(box, street, []) : parkLot(box, front, street, 'none', [], r)
    return lot && onStreet(lot.poly, sides) && opensOnStreet(lot, sides) ? { park: lot, rest } : null
  }
  const tryRear = () => {
    const w = Math.min(Math.floor(fit.w), Math.floor(plan.area / D))
    return w < 13 || fit.d < D ? null : lotAt(subBox(fit, Math.round(off * (fit.w - w)), fit.d - D, w, D), band(fit, 'back', D).rest, 'front', 'back')
  }
  const trySide = () => {
    const l = Math.min(Math.floor(fit.d), Math.floor(plan.area / D))
    return l < 13 ? null : lotAt(subBox(fit, at === 'start' ? 0 : fit.w - D, 0, D, l), band(fit, at, D).rest, at === 'start' ? 'end' : 'start', 'front')
  }
  return (rear ? tryRear() : null) ?? trySide() ?? { park: null, rest: fit }
}

/**
 * V9: the gaps of a slab estate in the slab frame (first margin, between the slabs, last margin). A gap 18 m clear takes a double module 16 deep, one 13 m clear a
 * single bay 11 deep, centred across it, running along the slabs from the gap's end on a street (both ends tried, `start` first) and as long as the remaining
 * `share` of the slabs' footprint allows (>= 13 x 16 or 10 x 11 left). The lot serves the slabs next to the gap. ponytail: the box keeps its full length, so a gap
 * narrower than that at the piece's rim gets no lot; shrink it in steps if that shows. With `garageRow` the first lot keeps 18 m of its gap free, and the row (V6) takes the end opposite the first gap that still holds 18 m.
 */
export function zeilenPark(piece: Pt[], sides: Side[], z: ReturnType<typeof zeilen>, plan: ParkPlan, form: { share: number; garageRow: boolean }): LotOut[] {
  const c = Math.cos(z.ang), s = Math.sin(z.ang)
  const xs = piece.map((p) => p.x * c + p.y * s), x0 = Math.floor(Math.min(...xs)), x1 = Math.ceil(Math.max(...xs))
  const edge = [z.ymin, ...z.rows.flatMap((r) => [r.y - 6, r.y + 6]), z.ymax]
  const inside = (poly: Pt[]) => poly.every((p) => pointInRings(p, [piece]) || distToPolyline(p, [...piece, piece[0]]) <= 0.05) && difference([ring(poly)], [ring(piece)]).every((pg) => Math.abs(ringArea(unring(pg[0]))) < 1e-3)
  // the x extent (slab frame) that a band of depth 2h centred on y shares with the piece: the thin line's extent at both band edges, innermost
  const reach = (y: number, h: number): [number, number] => {
    const line = (v: number): [number, number] => {
      const xs = intersection([ring(piece)], [ring([{ x: x0 - 1, y: v }, { x: x1 + 1, y: v }, { x: x1 + 1, y: v + 0.01 }, { x: x0 - 1, y: v + 0.01 }].map((p) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c })))]).flatMap((pg) => unring(pg[0]).map((p) => p.x * c + p.y * s))
      return xs.length ? [Math.min(...xs), Math.max(...xs)] : [x1, x0]
    }
    const a = line(y - h), b = line(y + h)
    return [Math.ceil(Math.max(a[0], b[0])), Math.floor(Math.min(a[1], b[1]))]
  }
  let left = form.share * z.bs.reduce((t, b) => t + Math.abs(ringArea(b.footprint)), 0)
  const out: LotOut[] = [], at: Array<{ x: number; w: number; end: 'start' | 'end' } | undefined> = []
  for (let i = 0; i <= z.rows.length; i++) {
    const lo = edge[2 * i], g = edge[2 * i + 1] - lo, serves = [z.bs[i - 1], z.bs[i]].filter((b): b is Bld => !!b)
    gap: for (const [d, gMin, wMin] of [[PARK.module, 18, PARK.moduleW], [PARK.single, 13, PARK.singleW]] as const) {
      // the first lot leaves 18 m (6 boxes) of its gap, measured from where the lot can start to where the row can end
      const cap = form.garageRow && !out.length ? reach(lo + g / 2, 6)[1] - reach(lo + g / 2, d / 2)[0] - 18 : Infinity
      const w = Math.min(x1 - x0, Math.floor(left / d), cap)
      if (g < gMin - 1e-9 || w < wMin) continue
      for (const end of ['start', 'end'] as const) {
        for (let k = 0; k <= x1 - x0 - w; k++) { // 1 m steps from the end over the finite width
          const x = end === 'start' ? x0 + k : x1 - w - k, y = lo + (g - d) / 2
          const box: FitBox = { origin: { x: x * c - y * s, y: x * s + y * c }, angle: z.ang, w, d }
          if (!inside(boxRing(box))) continue
          const lot = parkLot(box, 'front', end, 'none', serves, plan.rng, true)
          if (lot && opensOnStreet(lot, sides) && z.bs.every((b) => overlap(lot.poly, b.footprint) < 0.01)) { out.push(lot); at[i] = { x, w, end }; left -= w * d; break gap }
          break // the first fit is the gap end; a lot further in has no entry on the street either
        }
      }
    }
  }
  if (form.garageRow) { // V6: the first gap with 18 m of run left; the row stands flush at the end opposite the lot, its lane mouth on the street
    for (let i = 0; i <= z.rows.length; i++) {
      const lo = edge[2 * i], g = edge[2 * i + 1] - lo, l = at[i]
      if (g < 12) continue
      for (const end of l ? [l.end === 'start' ? 'end' : 'start'] as const : ['start', 'end'] as const) {
        const [r0, r1] = reach(lo + g / 2, 6), f0 = l && l.end === 'start' ? l.x + l.w : r0, f1 = l && l.end === 'end' ? l.x : r1
        const n = Math.min(Math.max(6, Math.min(16, plan.demand)), Math.floor((f1 - f0) / 3))
        if (n < 6) continue
        const x = end === 'start' ? f0 : f1 - 3 * n, y = lo + Math.floor((g - 12) / 2)
        const row = garageRow({ origin: { x: x * c - y * s, y: x * s + y * c }, angle: z.ang, w: 3 * n, d: 12 }, 'front', end, n)
        if (!row || !inside(row.poly) || !opensOnStreet(row, sides) || z.bs.some((b) => overlap(row.poly, b.footprint) >= 0.01) || out.some((o) => overlap(row.poly, o.poly) >= 0.01)) continue
        row.parking!.serves = [z.bs[i - 1], z.bs[i]].filter((b): b is Bld => !!b)
        return [...out, row]
      }
    }
  }
  return out
}

/**
 * P5 for bigbox and sheds: draw style, band side, g and offset on park.rng once, then try retail front only, industrial the drawn style
 * then the other (per depth the office end, then the other end), k0 modules deep down to one. An attempt cuts its bands off the fit box, lays the halls in the rest (`halls` returns them in
 * the rest frame) and the lots against the served hall; any failed step ends the attempt. null = lay the block without a plan.
 */
function reserve(piece: Pt[], fit: FitBox, fabric: BlockStyle, ctx: BlockCtx, sides: Side[], halls: (rest: FitBox, at: HallAt) => Placed[]): { parks: LotOut[]; placed: Placed[] } | null {
  const park = ctx.park
  if (!park) return null
  const r = park.rng, kind = park.form.kind, retail = kind === 'retail' || kind === 'deck', ind = kind === 'industrial'
  // user ruling 2026-10-17: no `wrap` (its two lots read as slapped on); one lot per hall block, front 65 / side 35
  const style = r.weighted<'front' | 'side'>([['front', 65], ['side', 35]])
  const at0 = r.chance(0.5) ? 'start' as const : 'end' as const, g = 0.4 + 0.4 * r.next(), off = r.next()
  const m = ind ? 1 + r.next() : 0
  // industrial: the employee lot sits at the end nearer a street corner (the drawn end breaks a tie)
  const corners = sides.filter((s) => s.setback >= 7).flatMap((s) => s.chord)
  const cd = (x: number, y: number) => { const p = subBox(fit, x, y, 0, 0).origin; return Math.min(...corners.map((c) => Math.hypot(c.x - p.x, c.y - p.y))) }
  const nearer = (a: number, b: number, dflt: 'start' | 'end') => (a < b - 1e-9 ? 'start' as const : a > b + 1e-9 ? 'end' as const : dflt)
  const attempt = (st: 'front' | 'side', k: number, flip: boolean) => {
    const A = park.area
    const D = 7 + 16 * k
    const at0f = ind && st === 'side' ? nearer(cd(D / 2, fit.d / 2), cd(fit.w - D / 2, fit.d / 2), at0) : at0, at = flip ? (at0f === 'start' ? 'end' : 'start') : at0f
    const rest = st === 'front' ? band(fit, 'front', D).rest : band(fit, at, D).rest
    const [mw, md] = fabric === 'sheds' ? [30, 30] : MIN_FIT[fabric]! // the rest holds the halls: one 30 m shed (`shedRow`'s floor) or a bigbox's fit
    if (!holds(rest, mw, md)) return null
    const rx = st === 'side' && at === 'start' ? D : 0, ry = st === 'side' ? 0 : D
    const placed = halls(rest, st === 'front' ? 'centre' : at).map((h) => ({ ...h, x: h.x + rx, y: h.y + ry }))
    if (!placed.length) return null
    const big = placed.reduce((a, h) => (h.w * h.d > a.w * a.d ? h : a)), adj = at === 'start' ? placed[0] : placed[placed.length - 1]
    if (!accepted(ccw(big.b.footprint)) || !accepted(ccw(adj.b.footprint))) return null
    const parks: LotOut[] = []
    let served = adj, lotEnd: 'start' | 'end' = at
    if (st === 'front') {
      const c = Math.cos(fit.angle), sn = Math.sin(fit.angle), xs = big.b.footprint.map((p) => (p.x - fit.origin.x) * c + (p.y - fit.origin.y) * sn)
      const x0 = Math.min(...xs), F = Math.max(...xs) - x0 // the served frontage is the footprint's, which can be narrower than its box
      const w = Math.max(Math.ceil(0.4 * F), Math.min(Math.round(g * F), Math.floor(A / D))) // the 0.4 F frontage wins over a small plan area; the cap stays the limit
      if (w < 13 || w * D > park.capArea) return null
      const xl = Math.round(x0), xr = Math.round(x0 + F - w)
      lotEnd = ind ? nearer(cd(xl + w / 2, D / 2), cd(xr + w / 2, D / 2), 'start') : 'start'
      if (flip) lotEnd = lotEnd === 'start' ? 'end' : 'start'
      const box = flushFront(fit, piece, ind ? (lotEnd === 'start' ? xl : xr) : Math.round(x0 + off * (F - w)), w, D)
      const lot = kind === 'deck' ? deckLot(box, 'front', [big.b]) : parkLot(box, 'back', 'front', 'fire', [big.b], r) // a deck form never falls back to a surface lot (controller ruling, Task 8b fix round)
      if (!lot) return null
      parks.push(lot); served = big
    } else {
      const l = Math.min(adj.d, Math.floor(A / D))
      if (l < 13) return null
      // the entry on the front street, else (industrial) on the outer end, which often lies on the corner's cross street
      const box = flushFront(fit, piece, at === 'start' ? 0 : fit.w - D, D, l), toHall = at === 'start' ? 'end' as const : 'start' as const
      let lot = parkLot(box, toHall, 'front', 'fire', [adj.b], r)
      if (ind && lot && !opensOnStreet(lot, sides)) lot = parkLot(box, toHall, at, 'fire', [adj.b], r)
      if (!lot) return null
      parks.push(lot)
    }
    // P7 pins the entry (1.25 m off a street), which lies on the lot's street edge; no 0.5 m test on that edge's midpoint, which a street bending under the lot fails
    if (!parks.every((p) => opensOnStreet(p, sides))) return null
    const yard = ind ? truckYard(fit, served, lotEnd, m, sides, piece, placed) : null
    if (yard) parks.push(yard)
    return { parks, placed }
  }
  // user visual pass 2026-10-16: two modules deep when the cap allows, else one; v2: k counts down from sqrt(A) / 16 (1-3) to 1 per style
  const k0 = Math.min(3, Math.max(1, Math.floor(Math.sqrt(park.area) / 16)))
  // industrial (V7, 90 % of parcels): the drawn style first, then the other one; per depth the office end, then the other end
  for (const st of retail ? ['front' as const] : style === 'front' ? ['front' as const, 'side' as const] : ['side' as const, 'front' as const]) for (let k = k0; k >= 1; k--) for (const flip of ind ? [false, true] : [false]) { const o = attempt(st, k, flip); if (o) return o }
  return null
}

function bigbox(piece: Pt[], chord: [Pt, Pt], sides: Side[], fabric: BlockStyle, ctx: BlockCtx): LotOut[] {
  const fit = fitBox(piece, chord), f = 0.5 + 0.2 * ctx.rng.lots.next()
  const place = (rest: FitBox, at: HallAt, rear = false): Placed[] => {
    const hw = Math.floor(rest.w * f), hd = Math.floor(rest.d * f)
    const x = at === 'start' ? 0 : at === 'end' ? Math.floor(rest.w - hw) : Math.floor((rest.w - hw) / 2), y = rear ? rest.d - hd : 0
    const b = building(HALLS, subBox(rest, x, y, hw, hd), 'whole', fabric, ctx)
    return b ? [{ b, x, y, w: hw, d: hd }] : []
  }
  const res = reserve(piece, fit, fabric, ctx, sides, place), parks = res?.parks ?? []
  const h = (res?.placed ?? place(fit, 'centre', true))[0], hall = h?.b
  // the hall half starts 0.05 m before the hall line, so a front lot ending flush on that line overlaps it (no 1 mm sliver between them)
  const half = ring(boxRing(subBox(fit, -1e4, (h ? h.y : fit.d - Math.floor(fit.d * f)) - 0.05, 2e4, 1e4)))
  const out: LotOut[] = [...parks], cuts = parks.map((p) => [cutter(p.poly, piece, 0.05, hall ? [hall.footprint] : [])])
  const hc = hall ? ringCentroid(hall.footprint) : null
  for (const poly of solids(difference([ring(piece)], [half], ...cuts))) if (Math.abs(ringArea(poly)) >= 1) out.push({ poly, kind: fillerOf(fabric, ctx.zone, 'apron'), buildings: [] })
  for (const poly of solids(difference(intersection([ring(piece)], [half]), ...cuts))) {
    if (Math.abs(ringArea(poly)) < 1) continue
    const mine = hall && hc && pointInRings(hc, [poly]) ? [hall] : []
    out.push(mine.length ? { poly, kind: lotKind(poly, [hall!.footprint], 'yard'), buildings: mine } : { poly, kind: fillerOf(fabric, ctx.zone, 'apron'), buildings: [] })
  }
  return out
}

/** a row of halls 30-80 m at rest y = 0: centred, or flush to the start or end of the rest */
function shedRow(fit: FitBox, fabric: BlockStyle, ctx: BlockCtx, at: HallAt): Placed[] {
  const r = ctx.rng.lots
  let n = r.int(1, 3), g = r.int(8, 20)
  while (n > 1 && n * 30 + (n - 1) * 8 > fit.w) n--
  if (n * 30 + (n - 1) * g > fit.w) g = 8
  const maxW = Math.floor((fit.w - (n - 1) * g) / n), maxD = Math.floor(fit.d)
  if (maxW < 30 || maxD < 30) return []
  const ws = Array.from({ length: n }, () => [r.int(30, Math.min(80, maxW)), r.int(30, Math.min(80, maxD))])
  const free = fit.w - ws.reduce((s, w) => s + w[0], 0) - (n - 1) * g
  let x = Math.floor(at === 'start' ? 0 : at === 'end' ? free : free / 2)
  const out: Placed[] = []
  for (const [w, d] of ws) {
    const b = building(HALLS, subBox(fit, x, 0, w, d), 'whole', fabric, ctx)
    if (b) out.push({ b, x, y: 0, w, d })
    x += w + g
  }
  return out
}

function sheds(piece: Pt[], chord: [Pt, Pt], sides: Side[], fabric: BlockStyle, ctx: BlockCtx): LotOut[] {
  const fit = fitBox(piece, chord), res = reserve(piece, fit, fabric, ctx, sides, (rest, at) => shedRow(rest, fabric, ctx, at))
  if (res) return carve(piece, res.parks, res.placed.map((p) => p.b), fillerOf(fabric, ctx.zone, 'interior'))
  return whole(piece, fabric, ctx, shedRow(fit, fabric, ctx, 'centre').map((p) => p.b))
}

/** a counter-clockwise ring with its edges under 3 m cut away at a convex end (the cut stays inside); arc runs keep theirs */
function trimShortEdges(r0: Pt[]): Pt[] {
  const r = r0.slice()
  const turn = (i: number) => { const n = r.length, a = r[(i + n - 1) % n], b = r[i], c = r[(i + 1) % n]; return Math.atan2((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x), (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y)) }
  const arc = (i: number) => Math.abs(turn(i)) <= (15.5 * Math.PI) / 180
  for (let guard = r0.length; guard > 0 && r.length > 4; guard--) {
    const n = r.length
    const i = r.findIndex((p, k) => dist(p, r[(k + 1) % n]) < 3 && !(arc(k) && arc((k + 1) % n)) && (turn(k) > 0 || turn((k + 1) % n) > 0))
    if (i < 0) break
    r.splice(turn(i) > 0 ? i : (i + 1) % n, 1)
  }
  return r
}

/**
 * User review (D10): a dense core block as one built mass. The piece is cut by 2-6 lines across it, perpendicular to its
 * longest side, 15-45 m apart, into unequal masses (party walls); a mass under 60 m2, narrower than 8 m or a triangle merges
 * into its neighbour (its cut goes). Masses over 900 m2 get 1-3 lightwells 6-14 m, over 2500 m2 one courtyard 14-30 m
 * (4 m in, 4 m apart, 2 m grid), drawn as details; in packed corp/commerce a block carries 1-2 towers 20-30 m on its
 * largest mass (shape 'B1T') with probability 0.3. Draw order: lots: cut count, spacings, tower chance, tower count;
 * shapes: per mass lightwell or courtyard count and sizes and positions, then the towers.
 */
function blockfill(piece: Pt[], chord: [Pt, Pt], ctx: BlockCtx): LotOut[] {
  const r = ctx.rng.lots, ang = Math.atan2(chord[1].y - chord[0].y, chord[1].x - chord[0].x), c = Math.cos(ang), sn = Math.sin(ang)
  const toF = (p: Pt): Pt => ({ x: p.x * c + p.y * sn, y: -p.x * sn + p.y * c })
  const fromF = (p: Pt): Pt => ({ x: p.x * c - p.y * sn, y: p.x * sn + p.y * c })
  const F = piece.map(toF), x0 = Math.min(...F.map((p) => p.x)), x1 = Math.max(...F.map((p) => p.x)), y0 = Math.min(...F.map((p) => p.y)) - 1, y1 = Math.max(...F.map((p) => p.y)) + 1
  const n = r.int(2, 6), cuts: number[] = []
  for (let x = x0 + 15 + 30 * r.next(); cuts.length < n && x < x1 - 15; x += 15 + 30 * r.next()) cuts.push(x)
  const ok = (m: Pt[]) => m.length > 3 && ringArea(m) >= 60 && widthOk(m, 8)
  const massesOf = (cs: number[]) => {
    const xs = [x0 - 1, ...cs, x1 + 1]
    return xs.slice(1).flatMap((b, i) => intersection([ring(piece)], [ring([{ x: xs[i], y: y0 }, { x: b, y: y0 }, { x: b, y: y1 }, { x: xs[i], y: y1 }].map(fromF))])
      .flatMap((pg) => simpleParts(ccw(unring(pg[0])))).map((poly) => ({ band: i, poly })))
  }
  let cs = cuts, ms = massesOf(cs)
  for (let bad = ms.find((m) => !ok(m.poly)); bad && cs.length; bad = ms.find((m) => !ok(m.poly))) { // each pass drops a cut: bounded by n
    const drop = Math.min(bad.band, cs.length - 1) // band i lies between cut i - 1 and cut i: merge it across cut i, the last band across the last cut
    cs = cs.filter((_, k) => k !== drop)
    ms = massesOf(cs)
  }
  const towered = (ctx.zone === 'corp' || ctx.zone === 'commerce') && ctx.density === 'packed' && r.chance(0.3)
  const nt = towered ? r.int(1, 2) : 0
  const big = ms.reduce((b, m, i) => (ringArea(m.poly) > ringArea(ms[b].poly) ? i : b), 0)
  const rs = ctx.rng.shapes
  return ms.map((m, i): LotOut => {
    if (!ok(m.poly)) return { poly: m.poly, kind: fillerOf('blockfill', ctx.zone, 'interior'), buildings: [] }
    const fp = trimShortEdges(m.poly), local = fp.map(toF), a = ringArea(fp)
    const lw = Math.max(...local.map((p) => p.x)) - Math.min(...local.map((p) => p.x)), ld = Math.max(...local.map((p) => p.y)) - Math.min(...local.map((p) => p.y))
    let k = 0
    const fitW = (v: number, side: number) => Math.min(v, Math.max(6, 2 * Math.floor((side - 8) / 2))) // a well needs 4 m of wall each side: shrink to what the slab holds (not below 6)
    const boxes = i === big && nt ? placeBoxes(local, nt, () => { const t = rs.int(20, 30); return [t, t] }, 4, 6, rs)
      : a > 2500 ? placeBoxes(local, 1, () => { const sh = 2 * Math.floor(k++ / 4); return [Math.max(6, fitW(2 * rs.int(7, 15), lw) - sh), Math.max(6, fitW(2 * rs.int(7, 15), ld) - sh)] }, 4, 4, rs) // courtyard, shrinking to a lightwell on thin slabs
        : a > 900 ? placeBoxes(local, rs.int(1, 3), () => { const sh = 2 * Math.floor(k++ / 8); return [Math.max(6, fitW(2 * rs.int(3, 7), lw) - sh), Math.max(6, fitW(2 * rs.int(3, 7), ld) - sh)] }, 4, 4, rs) : []
    const details = boxes.map(([x, y, w, d]) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + d }, { x, y: y + d }].map(fromF))
    return { poly: m.poly, kind: lotKind(m.poly, [fp], fillerOf('blockfill', ctx.zone, 'interior')), buildings: [{ shape: i === big && nt ? 'B1T' : 'B1', footprint: fp, details }] }
  })
}

/** user review: the chance a strip lot stays vacant, per density class */
export const VACANT: Record<DensityClass, number> = { sparse: 0.15, dense: 0.05, packed: 0.02 }
/** a footprint's extent along the chord, whole metres */
export const frontWidth = (fp: Pt[], chord: [Pt, Pt]): number => {
  const l = dist(...chord) || 1, ux = (chord[1].x - chord[0].x) / l, uy = (chord[1].y - chord[0].y) / l, xs = fp.map((p) => p.x * ux + p.y * uy)
  return Math.round(Math.max(...xs) - Math.min(...xs))
}

const REAR = new Set<BlockStyle>(['perimeter', 'terrace', 'shophouse', 'rows'])
const REAR_SHAPES = ['A1', 'A2', 'A3', 'A20']
/** inset by d and simplified at 1 m (the offset leaves slivers and doubled vertices), or null when the inset is gone or point-reflected */
const insetBy = (r: Pt[], d: number): Pt[] | null => {
  const q = insetOrLargest(r, d)
  if (!q || q.length < 3 || ringArea(ccw(q)) <= 1 || !q.every((p) => pointInRings(p, [r]))) return null
  const c = ccw(q), s = simplifyPolyline([...c, c[0]], 1).slice(0, -1)
  const parts = simpleParts(s.length >= 3 ? s : c)
  return parts.length ? parts.reduce((b, p) => (ringArea(p) > ringArea(b) ? p : b)) : null
}
/**
 * User review (D7): in dense and packed blocks the interior left by the frontage strips is lotted again behind a 4 m lane,
 * ring after ring (depth 10-16, frontage 8-20, gap 2-4, A1/A2/A3/A20 sized 'gapped'), while the leftover holds a
 * 20 x 20 m box and 600 m2; the last leftover is yard (green in residential). The lane stays unlotted.
 */
function rearRings(leftover: Pt[], fabric: BlockStyle, ctx: BlockCtx): LotOut[] {
  const yard = (poly: Pt[]): LotOut => ({ poly, kind: ctx.zone === 'residential' ? 'green' : 'yard', buildings: [], interior: true })
  const out: LotOut[] = []
  let rest = [ccw(leftover)]
  for (let ring = 0; ring < 6 && rest.length; ring++) { // ponytail: 6 rings bound the loop; a 600 m2 floor ends it long before
    const next: Pt[][] = []
    for (const poly of rest) {
      const inner = Math.abs(ringArea(poly)) >= 600 && holds(fitBox(poly, longestEdge(poly)), 20, 20) ? insetBy(poly, 4) : null
      if (!inner) { out.push(yard(poly)); continue }
      const r = ctx.rng.lots, g = r.int(2, 4)
      for (const l of stripLots(inner, sidesOf(inner), { depth: r.int(10, 16), width: [8, 20], gap: [g, g] }, r)) {
        if (l.filler && l.side < 0) { next.push(l.poly); continue }
        out.push(buildLot({ ...l, corner: undefined }, fabric, ctx, REAR_SHAPES))
      }
    }
    rest = next
  }
  for (const poly of rest) out.push(yard(poly))
  return out
}
const longestEdge = (r: Pt[]): [Pt, Pt] => r.map((p, i): [Pt, Pt] => [p, r[(i + 1) % r.length]]).reduce((b, e) => (dist(...e) > dist(...b) ? e : b))

function layoutBase(piece: Pt[], sides: Side[], fabric: BlockStyle, ctx: BlockCtx): LotOut[] {
  const strips = STRIP_PARAMS[fabric]
  if (strips) {
    const rng = ctx.rng.lots
    const lots = stripLots(piece, sides, strips(rng), rng)
    const rear = REAR.has(fabric) && ctx.density !== 'sparse'
    let prev: { side: number; shape: string; w: number } | null = null
    const pr = fabric === 'strip' ? ctx.park?.rng : undefined
    const draw = pr ? { front: pr.chance(0.6), at: pr.chance(0.5) ? 'start' as const : 'end' as const, g: 0.4 + 0.4 * pr.next(), off: pr.next() } : null
    let taken = false
    // retail parks on the side the strip fronts: its longest street side (strips build only there, never on the arterial; controller ruling, Task 8b).
    // A deck form parks no surface lot: a deck (30 x 24) does not fit a strip's 16 m band, and a deck block must not fall back to a surface lot (T2 corp)
    const own = sides.filter((s) => s.setback === 7.5)
    const frontIdx = pr && ctx.park!.form.kind === 'retail' && own.length ? sides.indexOf(own.reduce((b, s) => (dist(...s.chord) > dist(...b.chord) ? s : b))) : -1
    return lots.flatMap((l) => {
      if (rear && l.filler && l.side < 0) return rearRings(l.poly, fabric, ctx)
      // user review: a strip lot stays vacant now and then (R29 filler)
      if (!l.filler && rng.chance(VACANT[ctx.density])) { prev = null; return [{ poly: l.poly, kind: fillerOf(fabric, ctx.zone, 'interior'), buildings: [], vacant: true as const, chord: l.chord }] }
      const sp = draw && ctx.park!.form.kind !== 'deck' && !taken && !l.filler && l.corner === undefined && (frontIdx < 0 || l.side === frontIdx) ? stripPark(l, fabric, ctx, sides, draw) : null
      if (sp) { taken = true; prev = { side: l.side, shape: sp.b.shape, w: frontWidth(sp.b.footprint, l.chord) }; return sp.out }
      const o = buildLot(l, fabric, ctx, undefined, prev && prev.side === l.side ? prev : undefined)
      const b = o.buildings[0]
      prev = b ? { side: l.side, shape: b.shape, w: frontWidth(b.footprint, l.chord) } : null
      return [o, ...(fabric === 'villas' ? pool(o, l.chord, rng) : [])]
    })
  }
  const chord = (ctx.park && ['retail', 'deck', 'industrial'].includes(ctx.park.form.kind) && (fabric === 'bigbox' || fabric === 'sheds') ? frontSide(sides) : sides.reduce((b, s) => (dist(...s.chord) > dist(...b.chord) ? s : b))).chord
  const fit = () => fitBox(piece, chord), r = ctx.rng.lots
  switch (fabric) {
    case 'zeilen': {
      const z = zeilen(piece, chord, ctx), f = ctx.park?.form
      return f?.kind === 'zeilen' ? carve(piece, zeilenPark(piece, sides, z, ctx.park!, f), z.bs, fillerOf(fabric, ctx.zone, 'interior')) : whole(piece, fabric, ctx, z.bs)
    }
    case 'tower-park': {
      const run = (f: FitBox) => { const cap = Math.floor(Math.min(f.w, f.d)); return scatter(f, Math.min(8, Math.max(2, Math.round(f.w * f.d / 3000))), () => { const s = Math.min(r.int(24, 36), cap); return [s, s] }, ['A2', 'A11', 'A12', 'A13', 'A14'], ctx, 12) }
      let { park, rest } = parkRest(fit(), fabric, ctx, sides), bs = run(rest)
      if (park && !bs.length) { park = null; bs = run(fit()) } // no tower fits beside the lot: no lot
      if (!park) return whole(piece, fabric, ctx, bs)
      park.parking!.serves = bs
      return carve(piece, [park], bs, fillerOf(fabric, ctx.zone, 'interior'))
    }
    case 'plaza': {
      // user review: 1-2 pavilions up to half the fit box a side, so a corp plaza reads as built, not as a park with a gazebo; 16 m at least while 4 m stay free (any box of 20 m holds one)
      const f = fit(), top = (v: number) => Math.min(Math.floor(v) - 4, Math.max(16, Math.floor(0.5 * v))), hw = top(f.w), hd = top(f.d)
      return whole(piece, fabric, ctx, scatter(f, r.int(1, 2), () => (hw < 16 || hd < 16 ? null : [r.int(16, hw), r.int(16, hd)]), ['A11', 'A12', 'A14', 'A17', 'A21', 'A22', 'A23'], ctx))
    }
    case 'podium': { // user review: 0.45-0.65 of the fit box a side (40 m floor, 90 m cap), anywhere in it on the 2 m grid; the rest plaza, green in residential
      const f = fit(), side = (v: number) => Math.min(v, Math.max(40, Math.min(90, Math.floor(v * (0.45 + 0.2 * r.next())))))
      const w = side(f.w), d = side(f.d), x = 2 * r.int(0, Math.floor((f.w - w) / 2)), y = 2 * r.int(0, Math.floor((f.d - d) / 2))
      const bs = [{ shape: 'A19', ...fitShape('A19', subBox(f, x, y, w, d), ctx.rng.shapes) }], where = ctx.zone === 'residential' ? 'interior' : 'margin'
      return whole(piece, fabric, ctx, bs, where) // podium parks hidden at every land value
    }
    case 'blockfill': return blockfill(piece, chord, ctx)
    case 'bigbox': { // a hall is 0.5-0.7 of the fit box a side: past 171 m it could top 120 m, so that box takes sheds (halls of 30-80 m)
      const f = fit()
      return Math.max(f.w, f.d) * 0.7 > 120 ? sheds(piece, chord, sides, fabric, ctx) : bigbox(piece, chord, sides, fabric, ctx)
    }
    case 'sheds': return sheds(piece, chord, sides, fabric, ctx)
    case 'garage': {
      const f = fit()
      if (!garageFits(piece, sides)) return [{ poly: piece, kind: 'parking', buildings: [] }]
      const box = subBox(f, Math.floor((f.w - 60) / 2), 0, 60, 40), cx = r.chance(0.5) ? 16 : 44, at = (x: number, y: number) => subBox(box, x, y, 0, 0).origin
      const ringAt = (rad: number) => circle(at(cx, 20), rad)
      return [{ poly: piece, kind: 'parking', buildings: [{ shape: 'F14', footprint: boxRing(box), details: [ringAt(10), ringAt(2)] }] }]
    }
  }
  throw new Error(`layoutPiece: no layout for ${fabric}`)
}

/** area shared by two rings */
const overlap = (a: Pt[], b: Pt[]): number => intersection([ring(a)], [ring(b)]).reduce((t, pg) => t + Math.abs(ringArea(unring(pg[0]))), 0)

/** the longest edge of the ring that lies on a street, or null */
function streetEdge(poly: Pt[], sides: Side[]): [Pt, Pt] | null {
  const es = poly.map((p, i): [Pt, Pt] => [p, poly[(i + 1) % poly.length]]).filter((e) => onStreet(e, sides))
  return es.length ? es.reduce((b, e) => (dist(...e) > dist(...b) ? e : b)) : null
}

/** P6: the courtyard lot, reached by a 4 m drive cut from a street lot; null = no room */
export function courtyardLot(out: LotOut[], sides: Side[], plan: ParkPlan, opts: LotOpts = {}): { res: LotOut[]; lot: LotOut } | null {
  const empty = out.filter((l) => l.interior && !l.buildings.length)
  if (!empty.length) return null
  const court = empty.reduce((b, l) => (Math.abs(ringArea(l.poly)) > Math.abs(ringArea(b.poly)) ? l : b))
  const cf = fitBox(court.poly, longestEdge(court.poly))
  const Ac = Math.min(plan.area, 0.4 * Math.abs(ringArea(court.poly)) - 1) // 1 m2 slack: a lot of exactly 40 % fell under it once clipper snapped the rest to 1 mm
  // 16 deep (>= 13 wide), or a 16-wide courtyard only 13 deep: a 13 m deep lot, laid across; else one single bay 11 deep, >= 10 wide (user ruling 2026-10-17)
  const size = (opts.sizes ?? SIZES).map(([d, mw]) => ({ d, mw, w: Math.min(Math.floor(cf.w), Math.floor(Ac / d)) })).find((o) => cf.d >= o.d && o.w >= o.mw)
  if (!size) return null
  const LD = size.d, w = size.w, D = PARK.drive
  const hosts = out.filter((l) => !l.interior && l.kind !== 'pool' && !l.parking && onStreet(l.poly, sides) && ringGap(l.poly, court.poly) <= 0.5)
  const fitOf = (l: LotOut) => fitBox(l.poly, l.chord ?? streetEdge(l.poly, sides)!)
  const stripAt = (l: LotOut, fit: FitBox, x0: number): Pt[] | null => {
    const parts = intersection([ring(l.poly)], [ring(boxRing(subBox(fit, x0, -1e3, D, 2e3)))]).map((pg) => ccw(unring(pg[0]))).filter((p) => Math.abs(ringArea(p)) >= 1)
    return parts.length ? parts.reduce((b, p) => (Math.abs(ringArea(p)) > Math.abs(ringArea(b)) ? p : b)) : null
  }
  const fits = new Map(hosts.map((l) => [l, fitOf(l)]))
  const bare = hosts.filter((l) => !l.buildings.length).sort((a, b) => fits.get(b)!.w - fits.get(a)!.w)
  const built = hosts.filter((l) => l.buildings.length)
  const narrow = built.length ? built.reduce((b, l) => (fits.get(l)!.w < fits.get(b)!.w ? l : b)) : null
  function* drives(): Generator<{ host: LotOut; strip: Pt[]; drop: boolean }> {
    for (const l of bare) { const s = stripAt(l, fits.get(l)!, Math.floor((fits.get(l)!.w - D) / 2)); if (s) yield { host: l, strip: s, drop: false } }
    for (const l of built) {
      const fit = fits.get(l)!, bs = l.buildings.map((b) => b.footprint)
      for (let x0 = 0; x0 <= fit.w - D; x0++) { // ponytail: 1 m steps over the fit width; a coarser scan would miss narrow gaps
        const s = stripAt(l, fit, x0)
        if (s && bs.every((b) => overlap(s, b) < 0.01)) yield { host: l, strip: s, drop: false }
      }
    }
    if (narrow) { const s = stripAt(narrow, fits.get(narrow)!, Math.floor((fits.get(narrow)!.w - D) / 2)); if (s) yield { host: narrow, strip: s, drop: true } }
  }
  const u = { x: Math.cos(cf.angle), y: Math.sin(cf.angle) }
  for (const c of drives()) {
    const cen = ringCentroid(c.strip), px = (cen.x - cf.origin.x) * u.x + (cen.y - cf.origin.y) * u.y
    const x = Math.min(Math.floor(cf.w - w), Math.max(0, Math.round(px - w / 2)))
    for (const y of cf.d > LD ? [0, cf.d - LD] : [0]) {
      const at = (x0: number): LotOut | null => {
        const box = subBox(cf, x0, y, w, LD)
        if (ringGap(boxRing(box), c.strip) > 0.5) return null
        const st = nearestEdge(box, cen)
        return (opts.make ?? defaultMake(plan))(box, opposite(st), st)
      }
      // an entry must open onto the drive (its outer edge midpoint on the strip): else slide the box once so the entry meets the strip's centre
      const opens = (lt: LotOut) => lt.parking!.layout.entries.some((e) => e.some((p, i) => distToPolyline({ x: (p.x + e[(i + 1) % e.length].x) / 2, y: (p.y + e[(i + 1) % e.length].y) / 2 }, [...c.strip, c.strip[0]]) <= 0.5))
      let lot = at(x)
      if (lot && !opens(lot)) {
        const ec = ringCentroid(lot.parking!.layout.entries[0]), ex = (ec.x - cf.origin.x) * u.x + (ec.y - cf.origin.y) * u.y
        const x2 = Math.min(Math.floor(cf.w - w), Math.max(0, Math.round(x + px - ex)))
        lot = x2 !== x ? at(x2) : null
      }
      if (!lot || !opens(lot)) continue
      const hostParts = carve(c.host.poly, [{ poly: c.strip, kind: 'yard', buildings: [] }], c.drop ? [] : c.host.buildings, c.host.kind === 'building' ? 'yard' : c.host.kind)
      const courtParts = carve(court.poly, [lot], [], court.kind).map((l, i) => (i ? { ...l, interior: true as const } : l))
      return { res: [...out.filter((l) => l !== court && l !== c.host), ...hostParts, ...courtParts], lot }
    }
  }
  return null
}

/** `sizes` = (depth, min width) tried in order, `make` replaces `parkLot`, `pick` filters `endLot`'s lots */
export interface LotOpts { sizes?: ReadonlyArray<readonly [number, number]>; make?: MakeLot; pick?: (l: LotOut) => boolean }
const SIZES: ReadonlyArray<readonly [number, number]> = [[PARK.module, PARK.moduleW], [PARK.moduleW, PARK.module], [PARK.single, PARK.singleW]]
const FRONT_SIZES: ReadonlyArray<readonly [number, number]> = [[PARK.module, PARK.moduleW], [PARK.single, PARK.singleW]]
const defaultMake = (plan: ParkPlan): MakeLot => (box, front, street) => parkLot(box, front, street, 'none', [], plan.rng, true)

/**
 * a lot at the street front of `l`: a double module 16 deep (>= 13 wide), else one single bay 11 deep (>= 10 wide, user ruling 2026-10-17);
 * centred, or centred on `near` along the front; it must open on a street and stay off the `keep` buildings
 */
function frontLot(l: LotOut, sides: Side[], plan: ParkPlan, keep: Bld[] = [], near?: Pt, opts: LotOpts = {}): LotOut | null {
  const ef = fitBox(l.poly, l.chord ?? streetEdge(l.poly, sides)!)
  for (const [D, mw] of opts.sizes ?? FRONT_SIZES) {
    const w = Math.min(Math.floor(ef.w), Math.floor(plan.area / D))
    if (ef.d < D || w < mw) continue
    const px = near ? (near.x - ef.origin.x) * Math.cos(ef.angle) + (near.y - ef.origin.y) * Math.sin(ef.angle) : ef.w / 2
    const box = subBox(ef, Math.min(Math.floor(ef.w - w), Math.max(0, Math.round(px - w / 2))), 0, w, D), lot = (opts.make ?? defaultMake(plan))(box, 'back', 'front')
    if (lot && opensOnStreet(lot, sides) && keep.every((b) => overlap(lot.poly, b.footprint) < 0.01)) return lot
  }
  return null
}

/** P6: the lot at a block end, in the largest building-less street lot that holds one */
function endLot(out: LotOut[], sides: Side[], plan: ParkPlan, opts: LotOpts = {}): { res: LotOut[]; lot: LotOut } | null {
  const cands = out.filter((l) => (opts.pick?.(l) ?? true) && !l.buildings.length && !l.interior && l.kind !== 'pool' && !l.parking && onStreet(l.poly, sides))
    .map((l) => ({ l, a: Math.abs(ringArea(l.poly)) })).sort((a, b) => b.a - a.a)
  for (const { l } of cands) {
    const lot = frontLot(l, sides, plan, [], undefined, opts)
    if (lot) return { res: [...out.filter((x) => x !== l), ...carve(l.poly, [lot], [], l.kind)], lot }
  }
  return null
}

/** V6: one Garagenhof at a block end, else on the courtyard drive; served = the buildings of the lots within 0.5 m. `out` unchanged when neither fits */
export function garageRowLot(out: LotOut[], sides: Side[], plan: ParkPlan): LotOut[] {
  const n = Math.max(6, Math.min(16, plan.demand)), opts: LotOpts = { sizes: [[12, 18]], make: (box, _f, st) => garageRow(box, st, st, n) }
  const o = endLot(out, sides, plan, opts) ?? courtyardLot(out, sides, plan, opts)
  if (!o) return out
  o.lot.parking!.serves = o.res.filter((l) => l !== o.lot && ringGap(o.lot.poly, l.poly) <= 0.5).flatMap((l) => l.buildings)
  return o.res
}

/** V10: a gap-site lot on a vacant lot (street entry), else when `court` the paved courtyard (<= 40 %); at most one, served = the lots within 0.5 m */
export function gapLot(out: LotOut[], sides: Side[], plan: ParkPlan, court: boolean): LotOut[] {
  const o = endLot(out, sides, plan, { pick: (l) => !!l.vacant }) ?? (court ? courtyardLot(out, sides, plan) : null)
  if (!o) return out
  o.lot.parking!.serves = o.res.filter((l) => l !== o.lot && ringGap(o.lot.poly, l.poly) <= 0.5).flatMap((l) => l.buildings)
  return o.res
}

/** P12: per house, a 3 m strip beside it from the street to its front plus 1-2 stalls on the strip's outer side */
export function driveways(out: LotOut[], plan: ParkPlan): LotOut[] {
  const r = plan.rng, pools = out.filter((l) => l.kind === 'pool').map((l) => l.poly)
  let total = 0
  return out.flatMap((l) => {
    if (!l.chord || !l.buildings.length) return [l]
    const s = r.chance(0.5) ? 2 : 1
    const fit = fitBox(l.poly, l.chord), c = Math.cos(fit.angle), sn = Math.sin(fit.angle)
    const fp = l.buildings[0].footprint.map((p) => ({ x: (p.x - fit.origin.x) * c + (p.y - fit.origin.y) * sn, y: -(p.x - fit.origin.x) * sn + (p.y - fit.origin.y) * c }))
    const hx0 = Math.min(...fp.map((p) => p.x)), hx1 = Math.max(...fp.map((p) => p.x)), hy0 = Math.min(...fp.map((p) => p.y))
    const left = hx0 >= fit.w - hx1, free = left ? hx0 : fit.w - hx1, L = hy0 + PARK.bay
    if (free < PARK.driveway + PARK.bay || L - PARK.bay < 1 || L > fit.d) return [l] // stalls run along the strip, 5 m deep beside it
    const W = (x: number, y: number): Pt => ({ x: fit.origin.x + c * x - sn * y, y: fit.origin.y + sn * x + c * y })
    const f = (...q: number[][]) => q.map(([x, y]) => W(x, y))
    const T = PARK.driveway, sw = PARK.bay, B = L - PARK.stall * s
    const [a0, a1] = left ? [hx0 - T, hx0] : [hx1, hx1 + T], [s0, s1] = left ? [a0 - sw, a0] : [a1, a1 + sw]
    const poly = ccw(left ? f([s0, B], [s1, B], [s1, 0], [a1, 0], [a1, L], [s0, L]) : f([a0, 0], [a1, 0], [a1, B], [s1, B], [s1, L], [a0, L]))
    if (total + Math.abs(ringArea(poly)) > plan.capArea) return [l] // the cap holds per driveway, so the block's hard cap never reverts them all
    if (difference([ring(poly)], [ring(l.poly)]).some((pg) => Math.abs(ringArea(unring(pg[0]))) > 1e-3) || pools.some((p) => overlap(poly, p) >= 0.01)) return [l]
    const layout: ParkingLayout = { stalls: s, angle: fit.angle, bays: [left ? f([a0, B], [a0, L], [s0, L], [s0, B]) : f([a1, B], [a1, L], [s1, L], [s1, B])], aisles: [f([a0, 0], [a1, 0], [a1, L], [a0, L])], lanes: [], walkways: [], islands: [], entries: [f([a0, 0], [a1, 0], [a1, 1], [a0, 1])], servesIds: [], kind: 'driveway' }
    const drive: LotOut = { poly, kind: 'parking', buildings: [], parking: { layout, serves: l.buildings } }
    total += Math.abs(ringArea(poly))
    return carve(l.poly, [drive], l.buildings, 'green')
  })
}

/** the F14 garage's test: the longest-chord fit box holds 60 x 40 m, at least 60 m along */
export function garageFits(piece: Pt[], sides: Side[]): boolean {
  const f = fitBox(piece, sides.reduce((b, s) => (dist(...s.chord) > dist(...b.chord) ? s : b)).chord)
  return holds(f, 60, 40) && f.w >= 60
}

/** §3.4 / R13-R15, R23-R30 for every fabric but megablock and compound; the parking plan adds the row lot or the driveways */
export function layoutPiece(piece: Pt[], sides: Side[], fabric: BlockStyle, ctx: BlockCtx): LotOut[] {
  const out = layoutBase(piece, sides, fabric, ctx)
  if (!ctx.park) return out
  if (fabric === 'zeilen' && ctx.park.form.kind === 'zeilen') return out
  if (ctx.park.form.kind === 'garageRow') return garageRowLot(out, sides, ctx.park)
  if (ctx.park.form.kind === 'gap') return gapLot(out, sides, ctx.park, ctx.park.form.court)
  if (ctx.park.form.kind === 'driveway') return driveways(out, ctx.park)
  return out
}
