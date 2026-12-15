import { difference, intersection, union, type Geom, type MultiPolygon } from '../clip'
import { boxOf, convexApart, pointInRings, ringArea, ringCentroid, simplifyPolyline, type Pt } from '../geometry'
import type { Rng } from '../rng'
import type { BlockStyle, GreenContext, LotKind, StripProgramme } from '../types'
import { layStripProgramme } from './strip-programmes'
import { compositeChance, makeComposite } from './composites'
import { accepted, boxRing, fitBox, holds, subBox, widthOk, type FitBox } from './fitbox'
import { MIN_FIT } from './fabrics'
import { PARK, band, frontSide, layoutBox, nearestEdge, onStreet, opposite, ringGap, type BoxEdge, type Lane, type ParkPlan } from './parking'
import type { ParkingLayout } from '../types'
import type { Side } from './setback'
import { distToPolyline } from '../geometry'
import { chooseShape, cleanRing, cornerShape, fitShape, placeBoxes, sizeShape, type DensityClass, type SheetZone } from './shapes'
import { STRIP_PARAMS, simpleParts, stripLots, type StripLot } from './strips'
import { sidesOf, simplifyR1 } from './setback'
import { driveLot, driveOk, entranceEdge, entranceFacades, estateDrives, frontLots, pairFacing, rayHit, unionDrives } from './entrance'
import { drawZeilen, layZeilen, serveFacing, slabDetails, zeilenFronts } from './zeilen'
import { insetOrLargest } from '../streets/lots'
import * as trig from '../math'

/*
 * Draw order (rng.lots / rng.shapes / rng.composites), fixed per fabric:
 * - strip fabrics: lots: depth, gap (once per block), then stripLots' own draws, then per non-filler lot the vacancy chance and
 *   (villas only) the pool chance and up to 12 pool tries; a lot repeating its side neighbour's shape and width draws its shape once more; in dense/packed perimeter, terrace, shophouse and rows the interior leftover then draws per
 *   rear ring gap, depth and stripLots' draws (rearRings), its lots' shapes as `building`. Per lot, shapes: chooseShape, sizeShape, (fitShape mirror); composites: chance, then
 *   makeComposite's draws. A composite wins over the drawn shape.
 * - zeilen: fabric (a fresh stream per lay): variant, then t (drawZeilen); then layZeilen (zeilen.ts has the order): lots: twist sign, twist size (angled: none), offset shift sign, angled head end, first offset, the first gap's kind, one gap per further line (R50), parkTower's tower tries; shapes: fitShape per A3 and tower; lpair draws nothing. zeilenFronts draws nothing. With `ctx.park` (entrance form): park.rng: frontLots' layoutParking draws (pairs, then lone buildings by area), then estateDrives' accesses (its a: chances, sides, points); a slab left with no lot lays the pair-less fronts again, up to twice: the same draws again, in the same order, after the first round's; then, when the network dropped a lot, frontLots and estateDrives once more with the slabs of the dropped lots last (the same kinds of draws, after those).
 * - tower-park / plaza: lots: n, then per try size (w, d), x, y; shapes: chooseShape on a successful placement, fitShape.
 * - podium: fabric (when set; a fresh stream per lay, read once): one chance(0.8), then (blockform) the form weighted full 40 / strip 30 / corner 30, then strip: depth fraction 0.55 + 0.2 * next(), chance(0.5) plaza or green; corner: int(0, 3) over the street corners of the fit box (any corner when none), then 0.3 + 0.1 * next() for w and again for d (a part under 40 x 40 falls back to full, the draws spent); then organicEdge on the same stream: per edge >= 30 m (while under 3 notches) chance(0.5), then width 0.2 + 0.2 * next(), depth 6 + 6 * next(), position 0.3 + 0.4 * next(); per convex corner with both edges >= 24 m the treatment weighted none 40 / chamfer 30 / round 30, then one next() (chamfer 4 + 6u; round radius 12 + 4u, or a chamfer when an edge is under 32 m); blockform then draws no lots; blockform shapes: placeBoxes draws (per try kind, side), then fitShape per tower; box: lots: width and depth fractions, x, y; shapes: fitShape (mirror, base template, turn, then per tower kind, size, x, y). bigbox (fit box up to 171 m; longer ones as sheds): lots: hall fraction; then as `building`. sheds: lots: n, gap, per hall w, d.
 * - bigbox / sheds with `ctx.park`: park.rng: style, band side chance, g, offset, (industrial form only) the truck yard multiplier m = 1 + next() (once, before the attempts), then layoutBox's one next() per lot tried (an industrial side lot whose front entry misses the street tries its outer end: a second next()); lots/shapes/composites draw as above for each attempt's halls. Attempts: retail and deck front only, k0..1 modules deep (a deck attempt draws no layoutBox and never falls back to a surface lot); industrial the drawn style then the other, per depth the office end then the other end.
 * - strip with `ctx.park` (before the lots): park.rng: front chance 0.6, side end chance, g, offset; the first non-corner, non-vacant lot on the strip's longest street side (setback 7.5) where the reservation works takes it; retail form only, a deck form draws but parks nothing (a failed try already drew its slab). Then layoutBox's one next().
 * - tower-park with `ctx.park` (before the lots): park.rng: rear chance 0.6, side end chance, offset, then layoutBox's one next() (none for a deck form); rear -> side -> no lot, geometry checked before any building draw. podium draws nothing on park.rng.
 * - gap form (perimeter, shophouse, blockfill; after the whole layout): park.rng: layoutBox's one next() per lot tried (vacant lots by area, then the courtyard's drives); no other draw.
 * - villas / detached with `ctx.park` (after the strips and pools): park.rng: per built lot with a chord, stall count chance 0.5 (true = 2); a driveway that would take the total over capArea is skipped.
 * - garage rows (garageRow form; terrace, rows): after the whole layout, no park.rng draw (garageRow draws none; frontLot / courtyardLot make no layoutBox call).
 * - garage: lots: which short end.
 * `building` (halls, strip lots): shapes chooseShape + sizeShape, composites chance (+ composite), shapes fitShape.
 */

/** `entrance`: the footprint edge (i -> i + 1) the building is entered and parked from (R61) */
export type Bld = { shape: string; footprint: Pt[]; details: Pt[][]; entrance?: number; canopy?: true }
export interface LotOut { poly: Pt[]; kind: LotKind; /** a green lot's context where the fabric does not say it: a landmark whose design makes its open ground a park (the clinic park) */ green?: GreenContext; /** a park's extra path entrance (the clinic door side) */ anchor?: Pt; role?: 'path' | 'walkway' | 'margin' | 'open'; buildings: Bld[]; vacant?: true; parking?: { layout: ParkingLayout; serves: Bld[] }; interior?: true; chord?: [Pt, Pt]; apron?: Pt[] }
export interface BlockCtx { zone: SheetZone; density: DensityClass; rng: { lots: Rng; shapes: Rng; composites: Rng; fabric?: Rng; /** the strip programme's own draws (mixed, drive-in; absent: lots) */ programme?: Rng }; park?: ParkPlan; /** the strip block's programme (absent = row, today's code path) */ programme?: StripProgramme; /** the strip's front chord (set by programmes that need it) */ front?: [Pt, Pt]; /** the block outline R61 drives are clipped to (default: the piece) */ footprint?: Pt[] }

const dist = (a: Pt, b: Pt) => trig.hypot(b.x - a.x, b.y - a.y)
const ring = (p: Pt[]) => p.map((q) => [q.x, q.y] as [number, number])
const unring = (r: [number, number][]): Pt[] => r.slice(0, -1).map(([x, y]) => ({ x, y }))

/** the union of one or more shapes as a multipolygon: a lone shape is no polygon list, `reduce` would hand it back as it came and `solids` would crash on it (park lobes, seed 1586883554) */
export const unionAll = (gs: Geom[]): MultiPolygon => union(gs[0], ...gs.slice(1))

/**
 * the outer rings of a clipper result. A part with a hole (a lot a fit-box rounding left 0-0.5 m off the piece edge) is opened by a 0.3 m bridge
 * from the hole's edge nearest the outline to the outline, so no ring swallows the lot; at most 8 nested bridges
 */
export function solids(pgs: Array<[number, number][][]>, depth = 0): Pt[][] {
  return pgs.flatMap((pg) => {
    if (pg.length === 1 || depth > 8) return [ccw(unring(pg[0]))]
    const h = unring(pg[1]), o = unring(pg[0])
    // the hole's edge midpoint nearest the outline, and the nearest outline point to it: the bridge runs between them
    let best = { d: Infinity, m: h[0], q: o[0] }
    h.forEach((a, k) => {
      const b = h[(k + 1) % h.length], m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      o.forEach((c, n) => {
        const e = o[(n + 1) % o.length], dx = e.x - c.x, dy = e.y - c.y, t = Math.max(0, Math.min(1, ((m.x - c.x) * dx + (m.y - c.y) * dy) / ((dx * dx + dy * dy) || 1)))
        const q = { x: c.x + t * dx, y: c.y + t * dy }, d = trig.hypot(m.x - q.x, m.y - q.y)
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
const cutter = (r0: Pt[], outline?: Pt[], g = 0.05, avoid: Pt[][] = [], inner = 0): [number, number][] => {
  const r = ccw(r0), n = r.length, rim = outline && [...outline, outline[0]]
  const off = r.map((a, i) => {
    const b = r[(i + 1) % n], l = dist(a, b) || 1, nx = (b.y - a.y) / l, ny = -(b.x - a.x) / l
    // an edge touching a slanted rim at one end (a lot pushed out to the rim, `flushFront`) leaves a wedge that pinches its neighbour's ring at the touch:
    // the edge moves out by its far end's gap too (up to 1.5 m; the wedge is lost ground)
    const da = rim ? distToPolyline(a, rim) : 0, db = rim ? distToPolyline(b, rim) : 0, dm = rim ? distToPolyline({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, rim) : 0
    // (an edge with both ends on the rim but its midpoint off it spans a narrow piece from rim to rim: it stays)
    let d = !rim || dm <= 0.01 || outline!.some((v) => distToPolyline(v, [a, b]) <= 0.01) ? g : Math.min(da, db) <= 0.05 && Math.max(da, db) <= 1.5 && !(Math.max(da, db) <= 0.05 && dm > 0.05) ? Math.max(da, db) + g : inner
    // the wedge must not cut into a building beside this edge (`avoid`, e.g. a strip lot's slab): then this edge alone stays flush
    if (d > g && avoid.some((f) => overlap([a, b, { x: b.x + nx * d, y: b.y + ny * d }, { x: a.x + nx * d, y: a.y + ny * d }], f) > 0.01)) d = 0
    return { x: a.x + nx * d, y: a.y + ny * d, ux: (b.x - a.x) / l, uy: (b.y - a.y) / l, nx: nx * d, ny: ny * d }
  })
  return ring(r.map((p, i) => {
    const e = off[(i + n - 1) % n], f = off[i], den = e.ux * f.uy - e.uy * f.ux
    if (Math.abs(den) < 1e-9) return { x: p.x + f.nx, y: p.y + f.ny }
    const t = ((f.x - e.x) * f.uy - (f.y - e.y) * f.ux) / den, q = { x: e.x + e.ux * t, y: e.y + e.uy * t }
    // two near-parallel edges meet far off (REF.planned B4706: 25 km): the needle would cut a strip through the lots beside; the corner keeps its own offset
    return dist(q, p) > 2 + 2 * Math.max(trig.hypot(e.nx, e.ny), trig.hypot(f.nx, f.ny)) ? { x: p.x + f.nx, y: p.y + f.ny } : q
  }))
}
const circle = (c: Pt, r: number): Pt[] => Array.from({ length: 24 }, (_, i) => ({ x: c.x + r * trig.cos((i * Math.PI) / 12), y: c.y + r * trig.sin((i * Math.PI) / 12) }))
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
  if (['terrace', 'zeilen', 'detached', 'villas', 'officepark'].includes(fabric) || (fabric === 'tower-park' && zone === 'residential')) return 'green'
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
  const comp = !(ctx.front && fabric === 'bigbox') && rng.composites.chance(compositeChance(fabric, zone)) ? // R17: a strip hall is a plain 40-80 x 25-40 m box
    makeComposite(fit, zone, density, CONTINUOUS.has(fabric), rng.composites) : null
  return comp ?? (box && shape ? { shape, ...fitShape(shape, box, rng.shapes) } : null)
}

/** the corner quad (corner, projection, inner point, projection) of a four-vertex lot, or null */
function cornerQuad(lot: StripLot): Pt[] | null {
  const p = ccw(lot.poly)
  if (p.length !== 4) return null
  const ang = p.map((v, i) => {
    const a = p[(i + 3) % 4], b = p[(i + 1) % 4]
    return (trig.acos(Math.max(-1, Math.min(1, ((a.x - v.x) * (b.x - v.x) + (a.y - v.y) * (b.y - v.y)) / (dist(a, v) * dist(b, v))))) * 180) / Math.PI
  })
  const k = ang.reduce((b, a, i) => (Math.abs(a - lot.corner!) < Math.abs(ang[b] - lot.corner!) ? i : b), 0)
  return [p[k], p[(k + 1) % 4], p[(k + 2) % 4], p[(k + 3) % 4]]
}

/** continuous fronts: fitBox snaps to a 1 m grid, so stretch the box over the whole chord (party walls touch) when the lot still holds it */
function widen(fit: FitBox, lot: StripLot): FitBox {
  const u = { x: trig.cos(fit.angle), y: trig.sin(fit.angle) }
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
      if (placed.some((p) => trig.hypot(Math.max(0, x - p[0] - p[2], p[0] - x - w), Math.max(0, y - p[1] - p[3], p[1] - y - d)) < spacing)) continue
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

/** a hall (or shed) with its box in the fit frame of the piece */
interface Placed { b: Bld; x: number; y: number; w: number; d: number }
type HallAt = 'centre' | 'start' | 'end'

/** P7/T2: one of the lot's entry rings sits on a street side (1.25 m: the fit box snaps to a 1 m grid) */
const opensOnStreet = (lot: LotOut, sides: Side[]): boolean => lot.parking!.layout.entries.some((e) => onStreet(e, sides, 1.25))

/** a parking lot on `box`, served from its `front` edge; null when no stall fits; `single` lets a box too small for a double module take one bay; `whole`: one lot, no walkway (layoutBox) */
export function parkLot(box: FitBox, front: BoxEdge, street: BoxEdge, lane: Lane, serves: Bld[], rng: Rng, single: boolean | 'front' = false, whole = false): LotOut | null {
  const layout = layoutBox(box, front, street, lane, rng, single, whole)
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
  const cs = trig.cos(fit.angle), sn = trig.sin(fit.angle), loc = hall.b.footprint.map((p) => ({ x: (p.x - fit.origin.x) * cs + (p.y - fit.origin.y) * sn, y: -(p.x - fit.origin.x) * sn + (p.y - fit.origin.y) * cs }))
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
  const cs = trig.cos(fit.angle), sn = trig.sin(fit.angle), q = piece.map((p) => ({ x: (p.x - fit.origin.x) * cs + (p.y - fit.origin.y) * sn, y: -(p.x - fit.origin.x) * sn + (p.y - fit.origin.y) * cs }))
  // the rim below the box front at a: the highest crossing at or below y = 0
  const rim = (a: number) => Math.max(-Infinity, ...q.flatMap((p, i) => { const o = q[(i + 1) % q.length]; if ((p.x <= a) === (o.x <= a)) return []; const y = p.y + (a - p.x) / (o.x - p.x) * (o.y - p.y); return y <= 1e-6 ? [y] : [] }))
  const y0 = Math.min(0, Math.max(...[x + 1e-6, x + w - 1e-6, ...q.map((p) => p.x).filter((v) => v > x && v < x + w)].map(rim)))
  return Number.isFinite(y0) ? subBox(fit, x, y0, w, d - y0) : subBox(fit, x, 0, w, d)
}

/** R30: the parks, then what is left of the piece, each part holding the buildings whose centroid it contains (the rest `filler`) */
export function carve(piece: Pt[], parks: LotOut[], bs: Bld[], filler: LotKind, seam = 0): LotOut[] {
  const out = [...parks]
  for (const poly of solids(difference([ring(piece)], ...parks.map((p) => [cutter(p.poly, piece, 0.05, bs.map((b) => b.footprint), seam)])))) {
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
    const c = trig.cos(fit.angle), sn = trig.sin(fit.angle), xs = b.footprint.map((p) => (p.x - fit.origin.x) * c + (p.y - fit.origin.y) * sn)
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

/**
 * R16: a front apron `W` m deep on the lot's front edge, the building in the rest (holds 15 x 10); the apron spans the building's frontage, at least 14 m (`w >= max(13, ceil(0.4 F))`,
 * capped by `ctx.park.area`); `hall` boxes the building inside the rest (an A1 filling that box); a double module when W >= 16, else single bays. null unless the apron opens on a street. `box` is the apron's box (the canopy sits in it).
 */
export function frontPark(l: StripLot, ctx: BlockCtx, sides: Side[], W: number, rng: Rng, hall?: (rest: FitBox) => FitBox): { out: LotOut[]; b: Bld; box: FitBox } | null {
  const fit = fitBox(l.poly, l.chord), rest = band(fit, 'front', W).rest
  if (rest.w < 15 || rest.d < 10) return null
  const b: Bld | undefined = hall ? { shape: 'A1', ...fitShape('A1', hall(rest), ctx.rng.shapes) } : buildLot(l, 'strip', ctx, undefined, undefined, rest).buildings[0]
  if (!b) return null
  const c = trig.cos(fit.angle), sn = trig.sin(fit.angle), xs = b.footprint.map((p) => (p.x - fit.origin.x) * c + (p.y - fit.origin.y) * sn)
  const F = Math.max(...xs) - Math.min(...xs), w = Math.min(Math.max(Math.ceil(F), 14), Math.floor(fit.w), Math.floor(ctx.park!.area / W))
  if (w < Math.max(13, Math.ceil(0.4 * F))) return null
  const x0 = Math.min(Math.max(0, Math.round((Math.min(...xs) + Math.max(...xs)) / 2 - w / 2)), Math.floor(fit.w) - w), box = subBox(fit, x0, 0, w, W), lot = parkLot(box, 'back', 'front', 'none', [b], rng, W < 16)
  if (!lot || !onStreet(lot.poly, sides) || !opensOnStreet(lot, sides)) return null
  return { out: carve(l.poly, [lot], [b], fillerOf('strip', ctx.zone, 'interior')), b, box }
}

/** P5 for tower-park: a 16k deep lot at the rear, else at a street end, else none (a deck form puts a deck in that box, or nothing); the rest is where the buildings go */
function parkRest(fit: FitBox, fabric: BlockStyle, ctx: BlockCtx, sides: Side[]): { park: LotOut | null; rest: FitBox } {
  const plan = ctx.park
  if (!plan) return { park: null, rest: fit }
  const r = plan.rng, rear = r.chance(0.6), at = r.chance(0.5) ? 'start' as const : 'end' as const, off = r.next()
  const k = Math.min(3, Math.max(1, Math.floor(Math.sqrt(plan.area) / 16))), D = PARK.module * k, [mw, md] = ctx.front && fabric === 'tower-park' ? [24, 24] : MIN_FIT[fabric]! // a strip tower: one 24 m tower is the least
  const lotAt = (box: FitBox, rest: FitBox, front: BoxEdge, street: BoxEdge) => {
    if (!holds(rest, mw, md)) return null
    const lot = plan.form.kind === 'deck' ? deckLot(box, street, []) : parkLot(box, front, street, 'none', [], r)
    return lot && onStreet(lot.poly, sides) && opensOnStreet(lot, sides) ? { park: lot, rest } : null
  }
  const tryRear = () => {
    const w = Math.min(Math.floor(fit.w), Math.floor(plan.area / D))
    return w < 13 || fit.d < D ? null : lotAt(subBox(fit, Math.round(off * (fit.w - w)), fit.d - D, w, D), band(fit, 'back', D).rest, 'front', 'back')
  }
  // R18: a strip tower's lot lies in front, toward the frontage road, as many modules deep as leave room for the tower
  const tryFront = () => {
    for (let kk = k; kk >= 1; kk--) {
      const Dk = PARK.module * kk, w = Math.min(Math.floor(fit.w), Math.floor(plan.area / Dk))
      if (w < 13 || fit.d < Dk) continue
      const o = lotAt(subBox(fit, Math.round(off * (fit.w - w)), 0, w, Dk), band(fit, 'front', Dk).rest, 'back', 'front')
      if (o) return o
    }
    return null
  }
  const trySide = () => {
    const l = Math.min(Math.floor(fit.d), Math.floor(plan.area / D))
    return l < 13 ? null : lotAt(subBox(fit, at === 'start' ? 0 : fit.w - D, 0, D, l), band(fit, at, D).rest, at === 'start' ? 'end' : 'start', 'front')
  }
  return (ctx.front ? tryFront() : rear ? tryRear() : null) ?? trySide() ?? { park: null, rest: fit }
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
  const cd = (x: number, y: number) => { const p = subBox(fit, x, y, 0, 0).origin; return Math.min(...corners.map((c) => trig.hypot(c.x - p.x, c.y - p.y))) }
  const nearer = (a: number, b: number, dflt: 'start' | 'end') => (a < b - 1e-9 ? 'start' as const : a > b + 1e-9 ? 'end' as const : dflt)
  const attempt = (st: 'front' | 'side', k: number, flip: boolean) => {
    const A = park.area
    const D = 7 + 16 * k
    const at0f = ind && st === 'side' ? nearer(cd(D / 2, fit.d / 2), cd(fit.w - D / 2, fit.d / 2), at0) : at0, at = flip ? (at0f === 'start' ? 'end' : 'start') : at0f
    const rest = st === 'front' ? band(fit, 'front', D).rest : band(fit, at, D).rest
    const [mw, md] = fabric === 'sheds' ? [30, 30] : ctx.front ? [40, 25] : MIN_FIT[fabric]! // (a strip bigbox: its 40 x 25 hall) // the rest holds the halls: one 30 m shed (`shedRow`'s floor) or a bigbox's fit
    if (!holds(rest, mw, md)) return null
    const rx = st === 'side' && at === 'start' ? D : 0, ry = st === 'side' ? 0 : D
    const placed = halls(rest, st === 'front' ? 'centre' : at).map((h) => ({ ...h, x: h.x + rx, y: h.y + ry }))
    if (!placed.length) return null
    const big = placed.reduce((a, h) => (h.w * h.d > a.w * a.d ? h : a)), adj = at === 'start' ? placed[0] : placed[placed.length - 1]
    if (!accepted(ccw(big.b.footprint)) || !accepted(ccw(adj.b.footprint))) return null
    const parks: LotOut[] = []
    let served = adj, lotEnd: 'start' | 'end' = at
    if (st === 'front') {
      const c = trig.cos(fit.angle), sn = trig.sin(fit.angle), xs = big.b.footprint.map((p) => (p.x - fit.origin.x) * c + (p.y - fit.origin.y) * sn)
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
    let hw = Math.floor(rest.w * f), hd = Math.floor(rest.d * f)
    if (ctx.front) { hw = Math.min(Math.floor(rest.w), Math.max(40, Math.min(80, hw))); hd = Math.min(Math.floor(rest.d), Math.max(25, Math.min(40, hd))) } // R17: a strip hall is 40-80 x 25-40 m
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
  const turn = (i: number) => { const n = r.length, a = r[(i + n - 1) % n], b = r[i], c = r[(i + 1) % n]; return trig.atan2((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x), (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y)) }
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
  const r = ctx.rng.lots, ang = trig.atan2(chord[1].y - chord[0].y, chord[1].x - chord[0].x), c = trig.cos(ang), sn = trig.sin(ang)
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

export function layoutBase(piece: Pt[], sides: Side[], fabric: BlockStyle, ctx: BlockCtx): LotOut[] {
  if (fabric === 'strip' && ctx.programme && ctx.programme !== 'row') return layStripProgramme(piece, sides, ctx)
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
  // R17-R18: a strip piece's bigbox and tower-park take the frontage side's chord (ctx.front); no ctx.front = today
  const chord = ctx.front && (fabric === 'bigbox' || fabric === 'tower-park') ? ctx.front : (ctx.park && ['retail', 'deck', 'industrial'].includes(ctx.park.form.kind) && (fabric === 'bigbox' || fabric === 'sheds') ? frontSide(sides) : sides.reduce((b, s) => (dist(...s.chord) > dist(...b.chord) ? s : b))).chord
  const fit = () => fitBox(piece, chord), r = ctx.rng.lots
  switch (fabric) {
    case 'zeilen': {
      const z = layZeilen(piece, chord, ctx, ctx.rng.fabric ? drawZeilen(ctx.rng.fabric) : { variant: 'plain', t: 12 }), bs = z.slabs.map((x) => x.b), { fronts, pairs } = zeilenFronts(z, piece, sides)
      for (const x of z.slabs) if (x.b.shape !== 'A11') x.b.details = slabDetails(x.b.footprint, x.b.shape as 'A3' | 'A24' | 'A25', x.b.entrance!) // R52 on the entrance side
      if (ctx.park?.form.kind !== 'entrance') return whole(piece, fabric, ctx, bs)
      // R61: full-front lots, then the estate's drives; the drives may reach the block outline past the piece
      const fps = bs.map((b) => b.footprint)
      // R61.9: a lot shortened against a building, an earlier lot or a drive stays (its slab stays served); one the network dropped (R61.8e) vanishes. A slab left with no lot at all
      // is laid again as a lone front (its pair is undone), at most twice; then T26's all or none
      let ps = pairs, e = estateDrives(piece, sides, frontLots(fronts, ps, piece, sides, ctx.park.rng, fps), fps, ctx.park.rng, { footprint: ctx.footprint ?? piece, strict: true })
      for (let k = 0; k < 2; k++) {
        const none = new Set(fronts.filter((fr) => !e.lots.some((l) => l.parking!.serves.includes(fr.b))).map((fr) => fr.b)), next = ps.filter(([i, j]) => !none.has(fronts[i].b) && !none.has(fronts[j].b))
        if (next.length === ps.length) break
        ps = next
        e = estateDrives(piece, sides, frontLots(fronts, ps, piece, sides, ctx.park.rng, fps), fps, ctx.park.rng, { footprint: ctx.footprint ?? piece, strict: true })
      }
      // R61.9 then R61.8e: a lone slab whose lot the network dropped lays last, once, so the fronts its lot had shortened keep their rows (kept when no slab loses its last lot)
      const late = new Set(e.dropped.flatMap((l) => l.parking!.serves))
      if (late.size) {
        const again = estateDrives(piece, sides, frontLots(fronts, ps, piece, sides, ctx.park.rng, fps, late), fps, ctx.park.rng, { footprint: ctx.footprint ?? piece, strict: true })
        const served = (x: typeof e) => fronts.filter((fr) => x.lots.some((l) => l.parking!.serves.includes(fr.b))).length
        if (served(again) >= served(e)) e = again
      }
      // T26 (amended 2026-10-23): a slab facing a lot in its gap is served by it; a slab still unserved and the block parks all underground: no lot, no drive
      if (!serveFacing(fronts, bs, e.lots)) return whole(piece, fabric, ctx, bs)
      // T26's exception the harness cannot measure: a row R61.8e dropped; one kept lot of its buildings carries its ring (`droppedRows`; T26 exempts only the ends over it at its own facade, T34 counts it with the stubs)
      for (const d of e.dropped) {
        const l = e.lots.find((x) => x.parking!.serves.some((b) => d.parking!.serves.includes(b)))
        if (l) l.parking!.layout.droppedRows = [...(l.parking!.layout.droppedRows ?? []), d.poly]
      }
      return carve(piece, [...e.lots, ...e.drives], bs, fillerOf(fabric, ctx.zone, 'interior'))
    }
    case 'officepark': return layOfficePark(piece, sides, fit(), ctx)
    case 'tower-park': {
      const run = (f: FitBox) => { const cap = Math.floor(Math.min(f.w, f.d)); return scatter(f, ctx.front ? 1 : Math.min(8, Math.max(2, Math.round(f.w * f.d / 3000))), () => { const s = Math.min(r.int(24, 36), cap); return [s, s] }, ['A2', 'A11', 'A12', 'A13', 'A14'], ctx, 12) }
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
      const f = fit()
      const fab = ctx.rng.fabric // a getter: one fresh stream per lay, read once
      if (fab?.chance(0.8)) { // R45
        const bf = blockFormPodium(piece, f, chord, sides, fab, ctx), where = ctx.zone === 'residential' ? 'interior' : 'margin'
        if (bf) {
          if (!bf.rest) return whole(piece, fabric, ctx, [bf.b], where)
          const fill = fillerOf(fabric, ctx.zone, where)
          return [{ poly: bf.podium, kind: lotKind(bf.podium, [bf.b.footprint], fill), buildings: [bf.b] }, { poly: bf.rest, kind: bf.restKind, buildings: [] }]
        }
      }
      const side = (v: number) => Math.min(v, Math.max(40, Math.min(90, Math.floor(v * (0.45 + 0.2 * r.next())))))
      const w = side(f.w), d = side(f.d), x = 2 * r.int(0, Math.floor((f.w - w) / 2)), y = 2 * r.int(0, Math.floor((f.d - d) / 2))
      const bs = [{ shape: 'A19', ...fitShape('A19', subBox(f, x, y, w, d), ctx.rng.shapes) }], where = ctx.zone === 'residential' ? 'interior' : 'margin'
      return whole(piece, fabric, ctx, bs, where) // podium parks hidden at every land value
    }
    case 'blockfill': return blockfill(piece, chord, ctx)
    case 'bigbox': { // a hall is 0.5-0.7 of the fit box a side: past 171 m it could top 120 m, so that box takes sheds (halls of 30-80 m)
      const f = fit()
      return !ctx.front && Math.max(f.w, f.d) * 0.7 > 120 ? sheds(piece, chord, sides, fabric, ctx) : bigbox(piece, chord, sides, fabric, ctx)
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
  const LD = size.d, D = PARK.drive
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
  let wedged: { res: LotOut[]; lot: LotOut } | undefined
  const u = { x: trig.cos(cf.angle), y: trig.sin(cf.angle) }
  for (const c of drives()) {
    const cen = ringCentroid(c.strip), px = (cen.x - cf.origin.x) * u.x + (cen.y - cf.origin.y) * u.y
    for (const y of cf.d > LD ? [0, cf.d - LD] : [0]) for (let w = size.w; w >= size.mw; w -= 2) { // narrower only while a wedge (below) remains
      const x = Math.min(Math.floor(cf.w - w), Math.max(0, Math.round(px - w / 2)))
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
      if (!lot || !opens(lot)) break
      const hostParts = carve(c.host.poly, [{ poly: c.strip, kind: 'yard', buildings: [] }], c.drop ? [] : c.host.buildings, c.host.kind === 'building' ? 'yard' : c.host.kind)
      const courtParts = carve(court.poly, [lot], [], court.kind).map((l, i) => (i ? { ...l, interior: true as const } : l))
      const found = { res: [...out.filter((l) => l !== court && l !== c.host), ...hostParts, ...courtParts], lot }
      // a lot whose far edge sits off a slanted courtyard rim leaves cutter's wedge (up to 1.5 m of lost ground) between it and the courtyard beyond: try the other end, other drives and a lot narrower by 2 m steps first (S782 B2704); no clean one left = the first wedged one
      if (courtParts.every((p, i) => !i || Math.abs(ringArea(p.poly)) < 20 || ringGap(lot.poly, p.poly) <= 0.5)) return found
      wedged ??= found
    }
  }
  return wedged ?? null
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
    const px = near ? (near.x - ef.origin.x) * trig.cos(ef.angle) + (near.y - ef.origin.y) * trig.sin(ef.angle) : ef.w / 2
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

/** P12: per house, a 3 m strip beside it from the street to its front plus 1-2 stalls on the strip's outer side; with `sides`, only one whose mouth lies on a street side (setback >= 7, 1.25 m) is drawn (a cut edge, e.g. a landmark ground's, is no street; a bent side may lie off its chord) */
export function driveways(out: LotOut[], plan: ParkPlan, sides?: Side[]): LotOut[] {
  const r = plan.rng, pools = out.filter((l) => l.kind === 'pool').map((l) => l.poly)
  let total = 0
  return out.flatMap((l) => {
    if (!l.chord || !l.buildings.length) return [l]
    const s = r.chance(0.5) ? 2 : 1
    const fit = fitBox(l.poly, l.chord), c = trig.cos(fit.angle), sn = trig.sin(fit.angle)
    const fp = l.buildings[0].footprint.map((p) => ({ x: (p.x - fit.origin.x) * c + (p.y - fit.origin.y) * sn, y: -(p.x - fit.origin.x) * sn + (p.y - fit.origin.y) * c }))
    const hx0 = Math.min(...fp.map((p) => p.x)), hx1 = Math.max(...fp.map((p) => p.x)), hy0 = Math.min(...fp.map((p) => p.y))
    const left = hx0 >= fit.w - hx1, free = left ? hx0 : fit.w - hx1, L = hy0 + PARK.bay
    if (free < PARK.driveway + PARK.bay || L - PARK.bay < 1 || L > fit.d) return [l] // stalls run along the strip, 5 m deep beside it
    const W = (x: number, y: number): Pt => ({ x: fit.origin.x + c * x - sn * y, y: fit.origin.y + sn * x + c * y })
    const f = (...q: number[][]) => q.map(([x, y]) => W(x, y))
    const T = PARK.driveway, sw = PARK.bay, B = L - PARK.stall * s
    const [a0, a1] = left ? [hx0 - T, hx0] : [hx1, hx1 + T], [s0, s1] = left ? [a0 - sw, a0] : [a1, a1 + sw]
    if (sides && !sides.some((x) => x.setback >= 7 && distToPolyline(W((a0 + a1) / 2, 0), x.pts) <= 1.25)) return [l] // the mouth on a street side (v1 P7, 1.25 m)
    const poly = ccw(left ? f([s0, B], [s1, B], [s1, 0], [a1, 0], [a1, L], [s0, L]) : f([a0, 0], [a1, 0], [a1, B], [s1, B], [s1, L], [a0, L]))
    if (total + Math.abs(ringArea(poly)) > plan.capArea) return [l] // the cap holds per driveway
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

/** an office park's lots as emit keeps them: every ring simple and whole, every building inside its lot, no lots over each other (0.5 m2) */
export const cleanEstate = (out: LotOut[]): boolean => {
  const bx = out.map((l) => boxOf(l.poly)), meet = (i: number, k: number) => bx[i].x0 < bx[k].x1 && bx[k].x0 < bx[i].x1 && bx[i].y0 < bx[k].y1 && bx[k].y0 < bx[i].y1
  return out.every((l, a) => {
  const ps = simpleParts(ccw(l.poly)) // emit mends a ring to these parts: one part, holding every building, is what it keeps whole
  return ps.length === 1 && l.buildings.every((b) => b.footprint.every((p) => pointInRings(p, [ps[0]]) || distToPolyline(p, [...ps[0], ps[0][0]]) <= 0.05))
    && out.every((o, k) => k <= a || !meet(a, k) || convexApart(l.poly, o.poly) || intersection([ring(ccw(l.poly))], [ring(ccw(o.poly))]).reduce((t, pg) => t + Math.abs(ringArea(unring(pg[0]))), 0) <= 0.5)
  })
}

/** R60 / R61 numbers of an office park, named once */
const OP = {
  n: [2, 4] as const, perBox: 2500,              // R60: n = clamp(round(fit area / 2500), 2, 4)
  margin: 10, apart: 15,                         // R60: placeBoxes margin and spacing
  cap: 3, wallGap: 0.03,                         // the drive's square cap, and the 3 cm short of the wall (carve's cutter grows a drive by 5 cm)
  touch: 0.05, lengthen: 5, overlapOk: 0.1,      // a drive touches a building within 5 cm; chamfer lengthening steps; overlap allowed with the met building
  steps: 40, step: 2,                            // R60: chord points 2 m, 4 m, ... from the midpoint, at most 40
  longEdge: 0.6, room: 12, pairClear: [16, 22] as const, twoLots: 23, // R61.1: entrance edge at least 0.6 of the longest, 12 m in front (1 m gap + 11 m single row); facing buildings 16-22 m (shared lot) or 23 m (two lots)
  rounds: 2, draws: 4,                           // entrance retries for a building without a lot; estate draws (the first plus 3)
  seam: 0.01,                                    // carve: the estate cutters' inner edges grow 1 cm (Task 15b)
} as const

/** an office-park layout the index keeps: `keep` buildings (dry, accepted) at least two, a drive to them, and (`strict`, a parking re-lay) lots as emit keeps them */
export const officeParkOk = (out: LotOut[], keep: (b: Bld) => boolean = () => true, strict = false): boolean =>
  out.reduce((t, l) => t + l.buildings.filter(keep).length, 0) >= OP.n[0] && out.some((l) => l.parking?.layout.path !== undefined) && (!strict || cleanEstate(out))

/**
 * R60: n = clamp(round(fit area / 2500), 2, 4) office blocks (A3) and towers (A11) in the fit box (placeBoxes, margin 10, 15 m apart), one straight 6 m drive from the front side's chord midpoint
 * to the first building (else the nearest chord point, 2 m steps alternating, whose inward ray meets one), then R61 lots at the entrances. Draws (`ctx.rng.fabric` when set, else shapes): per try kind, size (A3: half-length, depth; A11: side), x, y; then fitShape per building.
 * With an entrance `ctx.park`: park.rng as zeilen (frontLots, then estateDrives' further accesses). Fewer than 2 buildings: index.ts lays the piece as rows.
 */
function layOfficePark(piece: Pt[], sides: Side[], f: FitBox, ctx: BlockCtx): LotOut[] {
  const r = ctx.rng.fabric ?? ctx.rng.shapes, kinds: string[] = [], footprint = ctx.footprint ?? piece // the fabric stream (fresh per lay) when set: the parking re-lay keeps the same buildings, so one the water drops is dropped in both passes
  const n = Math.max(OP.n[0], Math.min(OP.n[1], Math.round((f.w * f.d) / OP.perBox)))
  const base: Pt[] = [{ x: 0, y: 0 }, { x: f.w, y: 0 }, { x: f.w, y: f.d }, { x: 0, y: f.d }]
  const boxes = placeBoxes(base, n, () => {
    const k = r.weighted([['A3', 1], ['A11', 0.35]] as const), a = k === 'A11' ? r.int(18, 24) : 0
    kinds.push(k)
    return k === 'A3' ? [r.int(15, 30) * 2, r.int(12, 16)] : [a, a]
  }, OP.margin, OP.apart, r)
  const bs: Bld[] = boxes.map(([x, y, w, d, k]) => ({ shape: kinds[k], ...fitShape(kinds[k], subBox(f, x, y, w, d), r) }))
  const fps = bs.map((b) => b.footprint)
  // the drive: along the inward normal of the front chord, 3 m (the cap) short of the first building; a point 1 m in decides which normal is inward
  const [c0, c1] = frontSide(sides).chord, span = dist(c0, c1), along = { x: (c1.x - c0.x) / span, y: (c1.y - c0.y) / span }
  const mid = { x: (c0.x + c1.x) / 2, y: (c0.y + c1.y) / 2 }
  let nrm = { x: -along.y, y: along.x }
  if (!pointInRings({ x: mid.x + nrm.x, y: mid.y + nrm.y }, [piece])) nrm = { x: -nrm.x, y: -nrm.y }
  const tryAt = (t: number): { path: Pt[]; lot: LotOut } | null => {
    if (Math.abs(t) > span / 2) return null
    const p = { x: mid.x + along.x * t, y: mid.y + along.y * t }
    let best: { h: Pt; i: number } | null = null
    fps.forEach((fp, i) => { const h = rayHit(p, nrm, fp); if (h && (!best || dist(p, h) < dist(p, best.h))) best = { h, i } })
    if (!best) return null
    const { h, i } = best as { h: Pt; i: number }, e = { x: h.x - (OP.cap + OP.wallGap) * nrm.x, y: h.y - (OP.cap + OP.wallGap) * nrm.y } // a drive meeting the wall would be notched by carve's cutter
    const q = { x: p.x + 0.01 * nrm.x, y: p.y + 0.01 * nrm.y }, S = rayHit(q, { x: -nrm.x, y: -nrm.y }, footprint) ?? p
    if (dist(S, e) < 1) return null
    let lot = driveLot([S, e], footprint, true)
    // a chamfered tower is met by the cap's corners later than by its centre: lengthen by the gap left (at most OP.lengthen times) until the drive touches
    for (let step = 0; step < OP.lengthen; step++) {
      const g = ringGap(lot.poly, fps[i])
      if (g <= OP.touch) break
      e.x += (g - OP.wallGap) * nrm.x; e.y += (g - OP.wallGap) * nrm.y
      lot = driveLot([S, e], footprint, true)
    }
    // the centre ray can run along a wall (a collinear edge is no hit): the drive may not overlap the building it meets
    const over = intersection([ring(lot.poly)], [ring(fps[i])]).reduce((t, pg) => t + Math.abs(ringArea(unring(pg[0]))), 0)
    return over <= OP.overlapOk && driveOk(lot.poly, footprint, footprint, fps.filter((_, j) => j !== i), [], [S, e]) ? { path: [S, e], lot } : null
  }
  let drive = tryAt(0)
  for (let k = 1; k <= OP.steps && !drive; k++) drive = tryAt((k % 2 ? 1 : -1) * OP.step * Math.ceil(k / 2))
  if (!drive) return whole(piece, 'officepark', ctx, bs)
  const filler = fillerOf('officepark', ctx.zone, 'interior')
  // spec choice (R61.1 leaves it open): an entrance edge is one of at least OP.longEdge of the longest (an A3's long sides, a tower's flat sides: a chamfer or a short end holds no lot) with
  // OP.room clear to the piece edge in front; when none has the room the best long edge still enters. `banned`: edges that already failed
  const banned = bs.map(() => new Set<number>())
  const enter = (k: number): boolean => {
    const fp = bs[k].footprint, edgeLen = (i: number) => dist(fp[i], fp[(i + 1) % fp.length]), top = Math.max(...fp.map((_, i) => edgeLen(i)))
    const long = (i: number) => edgeLen(i) >= OP.longEdge * top && !banned[k].has(i)
    // a facing building must be OP.pairClear off (a shared lot) or OP.twoLots and more (two lots), the piece edge OP.room
    const room = (i: number) => {
      const a = fp[i], c = fp[(i + 1) % fp.length], m = { x: (a.x + c.x) / 2, y: (a.y + c.y) / 2 }, l = edgeLen(i), sg = ringArea(fp) >= 0 ? 1 : -1, normal = { x: (sg * (c.y - a.y)) / l, y: (-sg * (c.x - a.x)) / l }
      const hp = rayHit(m, normal, piece), hb = Math.min(...fps.filter((_, j) => j !== k).map((o) => { const h = rayHit(m, normal, o); return h ? dist(m, h) : Infinity }))
      return Math.min(hp ? dist(m, hp) : Infinity, hb >= OP.pairClear[0] && hb <= OP.pairClear[1] ? Infinity : hb < OP.twoLots ? 0 : hb)
    }
    if (!fp.some((_, i) => long(i))) return false
    const e = entranceEdge(fp, drive.path[0], (i) => !long(i) || room(i) < OP.room)
    bs[k].entrance = long(e) && room(e) >= OP.room ? e : entranceEdge(fp, drive.path[0], (i) => !long(i))
    return true
  }
  bs.forEach((_, k) => enter(k))
  if (ctx.park?.form.kind !== 'entrance') return carve(piece, [drive.lot], bs, filler)
  // R61: a building the first round leaves without a lot takes its next entrance edge, at most twice; no lot at all after that is left (the index parks it on the street)
  const lay = () => { const fronts = bs.map((b) => entranceFacades(b)); return estateDrives(piece, sides, frontLots(fronts, pairFacing(fronts), piece, sides, ctx.park!.rng, [...fps, drive.lot.poly]), fps, ctx.park!.rng, { seed: drive.path, footprint, strict: true }) }
  // the estate's drives can leave a sliver the carve turns into a ring that is not simple, lots over each other, or drives that close round a building (it ends outside its lot): the whole estate is drawn again (the park stream goes on), at most 3 more times; still unclean: the last draw (index.ts tests the same and lays the piece as rows)
  let last: LotOut[] = []
  for (let attempt = 0; attempt < OP.draws; attempt++) {
    bs.forEach((_, k) => { banned[k].clear(); enter(k) })
    let e = lay()
    for (let round = 0; round < OP.rounds; round++) {
      const none = bs.flatMap((b, k) => (e.lots.some((l) => l.parking!.serves.includes(b)) ? [] : [k]))
      if (!none.length) break
      for (const k of none) { banned[k].add(bs[k].entrance!); if (!enter(k)) banned[k].delete(bs[k].entrance!) }
      e = lay()
    }
    // the front drive and the estate's drives: one outline per network (R61.8, Task 15b), the front drive's network first; where that outline leaves the rest unclean, the front drive stays apart
    // (the cutters' inner edges grow 1 cm: the mm seams between drives and lots leave no slit of green that would pinch the rest)
    const [front, ...drives] = unionDrives([drive.lot, ...e.drives]), joint = carve(piece, [front, ...e.lots, ...drives], bs, filler, OP.seam)
    const out = cleanEstate(joint) ? joint : carve(piece, [drive.lot, ...e.lots, ...e.drives], bs, filler, OP.seam)
    last = out
    if (cleanEstate(out)) break
  }
  return last
}

/** R45 podium forms: strip depth 0.55 + 0.2u of the frontage fit box; corner cut 0.3 + 0.1u of the fit box a side; the podium part keeps a 40 x 40 fit box; the cut region runs 2000 m past the piece;
 * 7 = the street setback class (a side with setback >= 7 is a street side); 2.5 m = how far a fit-box corner may stand from a street side (the 2 m inset plus slack) to count as a street corner */
const PODIUM_FORM = { depth: [0.55, 0.2], corner: [0.3, 0.1], fit: 40, far: 2000, street: 7, cornerTol: 2.5 } as const

/**
 * R45: cut the inset podium `fp` into the part on the street side of the strip line (strip) or less a corner rectangle (corner); the piece splits the same way, the rest being the plaza or park lot.
 * Draws on `fab`: strip: depth, plaza-or-green chance; corner: corner index, w, d. null (draws spent) when a part is not one ring, fails accepted() or has no 40 x 40 fit box: the caller keeps the full form
 */
function cutPodium(form: 'strip' | 'corner', fp: Pt[], piece: Pt[], chord: [Pt, Pt], sides: Side[], fab: Rng): { fp: Pt[]; podium: Pt[]; rest: Pt[]; kind: LotKind } | null {
  const { depth, corner, fit, far, street, cornerTol } = PODIUM_FORM
  const at = (g: FitBox, x0: number, x1: number, y0: number, y1: number): Pt[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([a, b]) => ({ x: g.origin.x + trig.cos(g.angle) * a - trig.sin(g.angle) * b, y: g.origin.y + trig.sin(g.angle) * a + trig.cos(g.angle) * b }))
  let cut: Pt[], kind: LotKind = 'plaza'
  if (form === 'strip') {
    const g = fitBox(fp, frontSide(sides).chord), line = (depth[0] + depth[1] * fab.next()) * g.d
    kind = fab.chance(0.5) ? 'plaza' : 'green'
    cut = at(g, -far, far, line, far)
  } else {
    const g = fitBox(fp, chord), corners = [[0, 0], [g.w, 0], [g.w, g.d], [0, g.d]], c = trig.cos(g.angle), sn = trig.sin(g.angle)
    const onStreetSide = corners.filter(([a, b]) => { const p = { x: g.origin.x + c * a - sn * b, y: g.origin.y + sn * a + c * b }; return sides.some((sd) => sd.setback >= street && distToPolyline(p, sd.pts) <= cornerTol) })
    const [cx, cy] = (onStreetSide.length ? onStreetSide : corners)[fab.int(0, 3) % (onStreetSide.length || 4)], w = (corner[0] + corner[1] * fab.next()) * g.w, d = (corner[0] + corner[1] * fab.next()) * g.d
    cut = at(g, cx === 0 ? -far : g.w - w, cx === 0 ? w : far, cy === 0 ? -far : g.d - d, cy === 0 ? d : far)
  }
  const part = solids(difference([ring(fp)], [ring(cut)])), pod = solids(difference([ring(piece)], [ring(cut)])), rst = solids(intersection([ring(piece)], [ring(cut)]))
  if (part.length !== 1 || pod.length !== 1 || rst.length !== 1) return null
  const q = ccw(simplifyR1(part[0]))
  return accepted(q) && holds(fitBox(q, chord), fit, fit) ? { fp: q, podium: pod[0], rest: rst[0], kind } : null
}

/**
 * R45 organic edge constants: notch: edge >= 30 m, chance 0.5, at most 3, width 0.2 + 0.2u of the edge, depth 6 + 6u (2 m grid), centre 0.3 + 0.4u;
 * corner: both edges >= 24 m, none 40 / chamfer 30 / round 30, chamfer 4 + 6u; a round has radius 12 + 4u (2 m grid), 7 points (15 degree steps: chords >= 3.1 m pass accepted()) and needs both edges >= 32 m, else it takes a chamfer (same draw)
 */
const ORGANIC = { notchEdge: 30, notches: 3, notchChance: 0.5, notchW: [0.2, 0.2], notchD: [6, 6], notchAt: [0.3, 0.4], cornerEdge: 24, roundEdge: 32, corners: [['none', 40], ['chamfer', 30], ['round', 30]], chamfer: [4, 6], radius: [12, 4], arc: 7, eps: 1e-6 } as const

/** tower side range (m) for a podium of area a (R45) */
const towerSide = (a: number): [number, number] => (a < 4000 ? [20, 26] : a < 8000 ? [24, 32] : [28, 40])

/**
 * R45: notches cut into the edges, then chamfered or rounded convex corners. Draws on `fab` in ring order: per edge >= 30 m chance(0.5) (while under 3 notches) then width, depth, position;
 * per convex corner of the notched ring with both edges >= 24 m the treatment, then (chamfer, round) its size. The notch draws never depend on the result; the corner draws walk the notched ring,
 * or the plain ring when the notches fail (an island), so only then does their count differ.
 * Not one simple ring, not accepted() or a fit box under 40 x 40: `poly` itself
 */
export function organicEdge(poly: Pt[], chord: [Pt, Pt], fab: Rng): Pt[] {
  const { notchEdge, notches, notchChance, notchW, notchD, notchAt, cornerEdge, roundEdge, corners, chamfer, radius, arc, eps } = ORGANIC, base = cleanRing(ccw(poly)), n = base.length
  const rects: Array<[number, number][]> = []
  base.forEach((a, i) => {
    const b = base[(i + 1) % n], l = trig.hypot(b.x - a.x, b.y - a.y)
    if (l < notchEdge || rects.length >= notches || !fab.chance(notchChance)) return
    const w = (notchW[0] + notchW[1] * fab.next()) * l, d = 2 * Math.round((notchD[0] + notchD[1] * fab.next()) / 2), m = (notchAt[0] + notchAt[1] * fab.next()) * l
    const u = { x: (b.x - a.x) / l, y: (b.y - a.y) / l }, at = (t: number, k: number): [number, number] => [a.x + u.x * t - u.y * k, a.y + u.y * t + u.x * k] // k inward (left of a ccw edge)
    rects.push([at(m - w / 2, -1), at(m + w / 2, -1), at(m + w / 2, d), at(m - w / 2, d)])
  })
  const one = (g: Array<[number, number][][]>) => { const q = solids(g); return q.length === 1 ? cleanRing(q[0]) : null }
  const notched = (rects.length && one(difference([ring(base)], rects))) || base
  const m = notched.length, out: Pt[] = []
  notched.forEach((p, i) => {
    const a = notched[(i + m - 1) % m], c = notched[(i + 1) % m], la = trig.hypot(p.x - a.x, p.y - a.y), lc = trig.hypot(c.x - p.x, c.y - p.y)
    const convex = (p.x - a.x) * (c.y - p.y) - (p.y - a.y) * (c.x - p.x) > eps
    if (!convex || la < cornerEdge || lc < cornerEdge) { out.push(p); return }
    const drawn = fab.weighted(corners), kind = drawn === 'round' && Math.min(la, lc) < roundEdge ? 'chamfer' : drawn
    if (kind === 'none') { out.push(p); return }
    const ua = { x: (a.x - p.x) / la, y: (a.y - p.y) / la }, uc = { x: (c.x - p.x) / lc, y: (c.y - p.y) / lc }
    if (kind === 'chamfer') { const t = chamfer[0] + chamfer[1] * fab.next(); out.push({ x: p.x + ua.x * t, y: p.y + ua.y * t }, { x: p.x + uc.x * t, y: p.y + uc.y * t }); return }
    // arc of radius r tangent to both edges (a quarter circle at 90 degrees): tangent points t = r / tan(theta / 2) from the corner, centre on the bisector
    const r = 2 * Math.round((radius[0] + radius[1] * fab.next()) / 2), theta = trig.acos(Math.max(-1, Math.min(1, ua.x * uc.x + ua.y * uc.y))), t = r / trig.tan(theta / 2)
    const bx = ua.x + uc.x, by = ua.y + uc.y, bl = trig.hypot(bx, by) || 1, h = r / trig.sin(theta / 2), o = { x: p.x + (bx / bl) * h, y: p.y + (by / bl) * h }
    const a0 = trig.atan2(p.y + ua.y * t - o.y, p.x + ua.x * t - o.x) // ccw ring, convex corner: the arc turns left, the angle round the centre grows by pi - theta
    for (let j = 0; j < arc; j++) { const g = a0 + (j / (arc - 1)) * (Math.PI - theta); out.push({ x: o.x + r * trig.cos(g), y: o.y + r * trig.sin(g) }) }
  })
  const q = one(intersection([ring(base)], [ring(cleanRing(out))]))
  return q && accepted(q) && holds(fitBox(q, chord), PODIUM_FORM.fit, PODIUM_FORM.fit) ? q : poly
}

/**
 * R45: the podium (piece inset 2 m, simplified) is the whole block, a strip of it on the frontage side or the block less a corner rectangle; 1-3 towers sized to its area inside it, its edge made organic.
 * The strip / corner rest is a plaza or park lot of its own. null when the fit box tops 120 m or the footprint 2 ha, fails accepted(), or no tower fits
 */
function blockFormPodium(piece: Pt[], f: FitBox, chord: [Pt, Pt], sides: Side[], fab: Rng, ctx: BlockCtx): { b: Bld; podium: Pt[]; rest?: Pt[]; restKind: LotKind } | null {
  if (f.w > 120 || f.d > 120) return null
  const inner = insetOrLargest(piece, 2)
  if (!inner) return null
  let fp = ccw(simplifyR1(ccw(inner))), podium = piece, rest: Pt[] | undefined, restKind: LotKind = 'plaza'
  if (Math.abs(ringArea(fp)) > 20000 || !accepted(fp)) return null
  const form = fab.weighted([['full', 40], ['strip', 30], ['corner', 30]] as const)
  if (form !== 'full') {
    const cut = cutPodium(form, fp, piece, chord, sides, fab)
    if (cut) ({ fp, podium, rest, kind: restKind } = cut)
  }
  fp = organicEdge(fp, chord, fab)
  if (fp.length < 4) return null // a corner cut can leave a triangle: triangles are A16 only (T10)
  const area = Math.abs(ringArea(fp)), r = ctx.rng.shapes, c = trig.cos(f.angle), s = trig.sin(f.angle)
  const local = fp.map((p) => ({ x: c * (p.x - f.origin.x) + s * (p.y - f.origin.y), y: -s * (p.x - f.origin.x) + c * (p.y - f.origin.y) })) // the fit-box frame
  const [lo, hi] = towerSide(area), kinds: string[] = []
  const boxes = placeBoxes(local, Math.max(1, Math.min(3, Math.round(area / 4000))), () => {
    const k = (['A11', 'A12', 'A13'] as const)[r.int(0, 2)], side = lo + 2 * r.int(0, (hi - lo) / 2)
    kinds.push(k)
    return [side, k === 'A13' ? Math.round(0.65 * side) : side]
  }, 4, 6, r)
  if (!boxes.length) return null
  return { b: { shape: 'A19', footprint: fp, details: boxes.map(/* placeBoxes' 5th element is the index of the size draw, which kinds[] shares */ ([x, y, w, d, k]) => fitShape(kinds[k], subBox(f, x, y, w, d), r).footprint) }, podium, rest, restKind }
}

/** §3.4 / R13-R15, R23-R30 for every fabric but megablock and compound; the parking plan adds the row lot or the driveways */
export function layoutPiece(piece: Pt[], sides: Side[], fabric: BlockStyle, ctx: BlockCtx): LotOut[] {
  const out = layoutBase(piece, sides, fabric, ctx)
  if (!ctx.park) return out
  if ((fabric === 'zeilen' || fabric === 'officepark') && ctx.park.form.kind === 'entrance') return out
  if (ctx.park.form.kind === 'garageRow') return garageRowLot(out, sides, ctx.park)
  if (ctx.park.form.kind === 'gap') return gapLot(out, sides, ctx.park, ctx.park.form.court)
  if (ctx.park.form.kind === 'driveway') return driveways(out, ctx.park, sides)
  return out
}
