import { ringArea, type Pt } from '../geometry'
import { hashSeed, mulberry32, type Rng } from '../rng'
import type { StripProgramme } from '../types'
import { boxRing, fitBox, subBox, type FitBox } from './fitbox'
import { band } from './parking'
import { buildLot, carve, fillerOf, frontPark, layoutBase, lotKind, type BlockCtx, type Bld, type LotOut } from './layout'
import { fitShape, type SheetZone } from './shapes'
import { STRIP_PARAMS, stripLots, type StripLot, type StripParams } from './strips'
import type { Side } from './setback'
import * as trig from '../math'

/**
 * Draw order (R8-R11), all on the block's own streams ('strip-programme' for the programme pick, 'strip-layout' for the layout draws):
 * - drawProgramme: u1 from mulberry32(hashSeed(seed, 'strip-programme', side, k)) (the stretch's, one next()); blockRng: u2 = next(), then, only when u2 >= 0.7, one weighted() pick.
 * - row: STRIP_PARAMS.strip's draws on ctx.rng.lots (depth, gap), then today's strip lots.
 * - mixed / drive-in: ctx.rng.lots: gap int, stripLots' draws; the programme stream (ctx.rng.programme, else lots) as layMixed / layDriveIn say; buildLot / fitShape draws on shapes.
 * - kiosks: ctx.rng.lots: gap int(8, 20), stripLots' own draws, then per non-filler lot chance(0.4) open yard, [yard: chance(0.5) shed, int(10, 20) width, next() x offset, then fitShape's draws on ctx.rng.shapes];
 *   [shed: buildLot's draws].
 */
export type DepthClass = 'thin' | 'mid' | 'deep'
export const depthClass = (d: number): DepthClass => (d <= 20 ? 'thin' : d <= 45 ? 'mid' : 'deep')

export const WEIGHTS: Record<DepthClass, Array<[StripProgramme, number]>> = {
  thin: [['row', 50], ['kiosks', 50]],
  mid: [['mixed', 50], ['drivein', 50]],
  deep: [['bigbox', 40], ['tower', 30], ['yards', 30]],
}

// SheetZone folds entertainment into commerce and docks into industrial; slum is mixed or fringe
const TOWER_ZONES: SheetZone[] = ['corp', 'commerce']
const YARD_ZONES: SheetZone[] = ['industrial', 'fringe']

export function weightsFor(cls: DepthClass, zone: SheetZone): Array<[StripProgramme, number]> {
  const out: Array<[StripProgramme, number]> = []
  let spare = 0
  for (const [p, w] of WEIGHTS[cls]) {
    if ((p === 'tower' && !TOWER_ZONES.includes(zone)) || (p === 'yards' && !YARD_ZONES.includes(zone))) spare += w
    else out.push([p, w])
  }
  if (spare) out.find(([p]) => p === 'bigbox')![1] += spare
  return out
}

export function drawProgramme(seed: number, side: 'L' | 'R', k: number, d: number, zone: SheetZone, blockRng: Rng): StripProgramme {
  const u1 = mulberry32(hashSeed(seed, 'strip-programme', side, k)).next(), u2 = blockRng.next()
  const w = weightsFor(depthClass(d), zone)
  if (u2 >= 0.7) return blockRng.weighted(w)
  const total = w.reduce((t, [, x]) => t + x, 0)
  let acc = 0
  for (const [p, x] of w) { acc += x; if (u1 * total < acc) return p }
  return w[w.length - 1][0]
}

export function programmeParams(p: StripProgramme, d: number, r: Rng): StripParams {
  const own = (s: Side[]) => s.flatMap((x, i) => (x.setback === 7.5 ? [i] : []))
  if (p === 'kiosks') { const g = r.int(8, 20); return { depth: Math.min(d, 18), width: [30, 80], gap: [g, g], sides: own } }
  if (p === 'mixed') { const g = r.int(2, 6); return { depth: Math.min(d, 30), width: [15, 45], wide: true, gap: [g, g], sides: own } }
  if (p === 'drivein') { const g = r.int(4, 10); return { depth: Math.min(d, 32), width: [40, 70], gap: [g, g], sides: own } }
  if (p === 'yards') { const g = r.int(8, 20); return { depth: Math.min(d - 4, 40), width: [30, 80], gap: [g, g], sides: own } } // R19
  return STRIP_PARAMS.strip!(r) // row (bigbox and tower are laid by their fabrics, not here)
}

/** programmes with a layout of their own (the rest lay the row, R9) */
const MIN_FIT: Partial<Record<StripProgramme, [number, number]>> = { kiosks: [30, 14], mixed: [15, 20], drivein: [40, 20], yards: [30, 30], bigbox: [40, 48], tower: [50, 50] }

/** R17: the chord of the frontage side (the longest side with setback 7.5), else the longest side */
export function frontChord(sides: Side[]): [Pt, Pt] {
  const len = (s: Side) => trig.hypot(s.chord[1].x - s.chord[0].x, s.chord[1].y - s.chord[0].y)
  const own = sides.filter((s) => s.setback === 7.5)
  return (own.length ? own : sides).reduce((b, s) => (len(s) > len(b) ? s : b)).chord
}

const depthOf = (piece: Pt[], sides: Side[]): { d: number; fit: ReturnType<typeof fitBox> } => {
  const chord = sides.reduce((b, s) => (trig.hypot(s.chord[1].x - s.chord[0].x, s.chord[1].y - s.chord[0].y) > trig.hypot(b.chord[1].x - b.chord[0].x, b.chord[1].y - b.chord[0].y) ? s : b)).chord
  const fit = fitBox(piece, chord)
  return { d: Math.min(fit.w, fit.d), fit }
}

/** R9 / R20: does the programme have a layout and does the piece hold its minimum fit box */
export function programmeFits(p: StripProgramme, piece: Pt[], sides: Side[]): boolean {
  const m = MIN_FIT[p]
  if (!m) return true
  const fit = p === 'bigbox' || p === 'tower' ? fitBox(piece, frontChord(sides)) : depthOf(piece, sides).fit
  return fit.w >= m[0] && fit.d >= m[1]
}

/** R11: gaps are yard lots; each lot an open yard (40 %, half with a back shed) or a shed */
export function layKiosks(piece: Pt[], sides: Side[], ctx: BlockCtx): LotOut[] {
  const r = ctx.rng.lots, yards = ctx.programme === 'yards' // R19: the same at deep depth, a yard lot is bare
  const lots = stripLots(piece, sides, programmeParams(yards ? 'yards' : 'kiosks', depthOf(piece, sides).d, r), r)
  const halls = ['A1', 'A3', ...(ctx.zone === 'industrial' ? ['A18'] : [])]
  return lots.map((l): LotOut => {
    if (yards && !l.filler && l.corner === undefined) { // R19: a bare yard (40 %) or a shed filling the lot's fit box
      if (r.chance(0.4)) return { poly: l.poly, kind: 'yard', buildings: [], chord: l.chord }
      const shape = r.pick(halls), b: Bld = { shape, ...fitShape(shape, fitBox(l.poly, l.chord), ctx.rng.shapes) }
      return { poly: l.poly, kind: lotKind(l.poly, [b.footprint], fillerOf('strip', ctx.zone, 'interior')), buildings: [b], chord: l.chord }
    }
    if (l.filler || !r.chance(0.4)) return buildLot(l, 'strip', ctx, halls)
    const out: LotOut = { poly: l.poly, kind: 'yard', buildings: [], chord: l.chord }
    if (r.chance(0.5)) {
      const fit = fitBox(l.poly, l.chord), w = Math.min(r.int(10, 20), Math.floor(fit.w)), dd = Math.min(8, Math.floor(fit.d) - 2), x = r.next() * (fit.w - w)
      if (dd >= 6) {
        const box = subBox(band(fit, 'back', dd).lot, x, 0, w, dd), b: Bld = { shape: 'A1', ...fitShape('A1', box, ctx.rng.shapes) }
        out.buildings = [b]
        out.kind = lotKind(l.poly, [b.footprint], 'yard')
      }
    }
    return out
  })
}

/** the building lot cut from `l` to `cut` (its front band), the ground behind it a yard (R12) */
const withYard = (l: StripLot, o: LotOut, cut: FitBox, ctx: BlockCtx): LotOut[] => {
  const poly = boxRing(cut)
  return [{ ...o, poly, kind: lotKind(poly, o.buildings.map((b) => b.footprint), fillerOf('strip', ctx.zone, 'interior')) }, ...carve(l.poly, [{ poly, kind: 'yard', buildings: [] }], [], fillerOf('strip', ctx.zone, 'apron')).slice(1)]
}

/**
 * R12-R13: runs of 1-3 lots alternate shallow (12-16 m, no apron) and deep (22-30 m); pass 1 retail: one deep lot in four gets a front apron.
 * programme stream: first kind chance(0.5) (true = shallow), run int(1, 3) per run; per lot shallow int(12, 16) | deep int(lo, hi), then (every pass, straight) chance(0.25), apron W int(12, 16)
 */
export function layMixed(piece: Pt[], sides: Side[], ctx: BlockCtx): LotOut[] {
  const r = ctx.rng.lots, pr = ctx.rng.programme ?? r, d = depthOf(piece, sides).d
  let shallow = pr.chance(0.5), run = pr.int(1, 3), budget = ctx.park?.area ?? 0
  const retail = ctx.park?.form.kind === 'retail'
  return stripLots(piece, sides, programmeParams('mixed', d, r), r).flatMap((l) => {
    if (l.filler) return buildLot(l, 'strip', ctx)
    if (run === 0) { shallow = !shallow; run = pr.int(1, 3) }
    run--
    if (l.corner !== undefined) return buildLot(l, 'strip', ctx)
    const fit = fitBox(l.poly, l.chord), hi = Math.min(30, Math.floor(d) - 2), D = shallow ? pr.int(12, 16) : pr.int(Math.min(22, hi), Math.max(22, hi))
    const cut = band(fit, 'front', Math.min(D, fit.d)).lot
    const apron = pr.chance(0.25), aw = pr.int(12, 16) // drawn in every pass, so pass 1's runs and depths stay those of pass 0
    if (!shallow && retail && apron) {
      const cl: StripLot = { ...l, poly: boxRing(cut) }, ap = frontPark(cl, { ...ctx, park: { ...ctx.park!, area: budget } }, sides, aw, ctx.park!.rng)
      if (ap) { budget -= Math.abs(ringArea(ap.out[0].poly)); return [...ap.out, ...carve(l.poly, [{ poly: cl.poly, kind: 'yard', buildings: [] }], [], fillerOf('strip', ctx.zone, 'apron')).slice(1)] }
    }
    const o = buildLot(l, 'strip', ctx, undefined, undefined, cut)
    return o.buildings.length ? withYard(l, o, cut, ctx) : [o]
  })
}

/**
 * R14: a 15-30 x 10-14 m hall at the back of each lot; pass 1 retail: every lot reserves a 12-18 m front apron against the plan's area, and a roomy apron may carry a canopy.
 * programme stream: per straight lot hall w int(15, 30), d int(10, 14), x next(), apron W int(12, 18), canopy chance(1/3) (all passes; the canopy sits on a 14 x 12 apron, pass 1 only)
 * (the hall is an A1 filling its box, so it is exactly 15-30 x 10-14; against an apron it sits flush with it)
 */
export function layDriveIn(piece: Pt[], sides: Side[], ctx: BlockCtx): LotOut[] {
  const r = ctx.rng.lots, pr = ctx.rng.programme ?? r, d = depthOf(piece, sides).d
  let budget = ctx.park?.area ?? 0
  const retail = ctx.park?.form.kind === 'retail'
  return stripLots(piece, sides, programmeParams('drivein', d, r), r).flatMap((l) => {
    if (l.filler || l.corner !== undefined) return buildLot(l, 'strip', ctx)
    const fit = fitBox(l.poly, l.chord), w = Math.min(pr.int(15, 30), Math.floor(fit.w)), dd = Math.min(pr.int(10, 14), Math.floor(fit.d)), x = pr.next() * (fit.w - w), W = pr.int(12, 18), canopy = pr.chance(1 / 3) // every pass, as W
    if (retail) {
      const hall = (rest: FitBox) => subBox(band(rest, 'front', Math.min(dd, rest.d)).lot, Math.min(x, rest.w - w), 0, Math.min(w, rest.w), Math.min(dd, rest.d))
      const ap = frontPark(l, { ...ctx, park: { ...ctx.park!, area: budget } }, sides, W, ctx.park!.rng, hall)
      if (ap) {
        budget -= Math.abs(ringArea(ap.out[0].poly))
        if (ap.box.w >= 14 && ap.box.d >= 12 && canopy) { ap.b.details.push(boxRing(subBox(ap.box, (ap.box.w - 12) / 2, (ap.box.d - 8) / 2, 12, 8))); ap.b.canopy = true }
        return ap.out
      }
    }
    const cut = band(fit, 'back', dd).lot, box = subBox(cut, x, 0, w, dd), b: Bld = { shape: 'A1', ...fitShape('A1', box, ctx.rng.shapes) }, poly = boxRing(cut)
    return [{ poly, kind: lotKind(poly, [b.footprint], fillerOf('strip', ctx.zone, 'interior')), buildings: [b], chord: l.chord }, ...carve(l.poly, [{ poly, kind: 'yard', buildings: [] }], [], fillerOf('strip', ctx.zone, 'apron')).slice(1)]
  })
}

/** R9: the programme's layout; a programme without one, or a piece under its minimum fit, lays the row */
export function layStripProgramme(piece: Pt[], sides: Side[], ctx: BlockCtx): LotOut[] {
  if ((ctx.programme === 'kiosks' || ctx.programme === 'yards') && programmeFits(ctx.programme, piece, sides)) return layKiosks(piece, sides, ctx)
  if (ctx.programme === 'mixed' && programmeFits('mixed', piece, sides)) return layMixed(piece, sides, ctx)
  if (ctx.programme === 'drivein' && programmeFits('drivein', piece, sides)) return layDriveIn(piece, sides, ctx)
  return layoutBase(piece, sides, 'strip', { ...ctx, programme: 'row' })
}
