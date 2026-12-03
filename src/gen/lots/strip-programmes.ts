import type { Pt } from '../geometry'
import { hashSeed, mulberry32, type Rng } from '../rng'
import type { StripProgramme } from '../types'
import { fitBox, subBox } from './fitbox'
import { band } from './parking'
import { buildLot, layoutBase, lotKind, type BlockCtx, type Bld, type LotOut } from './layout'
import { fitShape, type SheetZone } from './shapes'
import { STRIP_PARAMS, stripLots, type StripParams } from './strips'
import type { Side } from './setback'

/**
 * Draw order (R8-R11), all on the block's own streams:
 * - drawProgramme: u1 from mulberry32(hashSeed(seed, 'strip-programme', side, k)) (the stretch's, one next()); blockRng: u2 = next(), then, only when u2 >= 0.7, one weighted() pick.
 * - row: STRIP_PARAMS.strip's draws on ctx.rng.lots (depth, gap), then today's strip lots.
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
  if (p === 'kiosks') {
    const g = r.int(8, 20)
    return { depth: Math.min(d, 18), width: [30, 80], gap: [g, g], sides: (s) => s.flatMap((x, i) => (x.setback === 7.5 ? [i] : [])) }
  }
  return STRIP_PARAMS.strip!(r) // row; the later programmes fall back to it until their task
}

/** programmes with a layout of their own (the rest lay the row, R9) */
const IMPLEMENTED = new Set<StripProgramme>(['row', 'kiosks'])
const KIOSK_MIN: [number, number] = [30, 14]

const depthOf = (piece: Pt[], sides: Side[]): { d: number; fit: ReturnType<typeof fitBox> } => {
  const chord = sides.reduce((b, s) => (Math.hypot(s.chord[1].x - s.chord[0].x, s.chord[1].y - s.chord[0].y) > Math.hypot(b.chord[1].x - b.chord[0].x, b.chord[1].y - b.chord[0].y) ? s : b)).chord
  const fit = fitBox(piece, chord)
  return { d: Math.min(fit.w, fit.d), fit }
}

/** R9 / R20: does the programme have a layout and does the piece hold its minimum fit box */
export function programmeFits(p: StripProgramme, piece: Pt[], sides: Side[]): boolean {
  if (!IMPLEMENTED.has(p)) return false
  if (p !== 'kiosks') return true
  const { fit } = depthOf(piece, sides)
  return fit.w >= KIOSK_MIN[0] && fit.d >= KIOSK_MIN[1]
}

/** R11: gaps are yard lots; each lot an open yard (40 %, half with a back shed) or a shed */
export function layKiosks(piece: Pt[], sides: Side[], ctx: BlockCtx): LotOut[] {
  const r = ctx.rng.lots
  const lots = stripLots(piece, sides, programmeParams('kiosks', depthOf(piece, sides).d, r), r)
  const halls = ['A1', 'A3', ...(ctx.zone === 'industrial' ? ['A18'] : [])]
  return lots.map((l): LotOut => {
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

/** R9: the programme's layout; a programme without one, or a piece under its minimum fit, lays the row */
export function layStripProgramme(piece: Pt[], sides: Side[], ctx: BlockCtx): LotOut[] {
  if (ctx.programme === 'kiosks' && programmeFits('kiosks', piece, sides)) return layKiosks(piece, sides, ctx)
  return layoutBase(piece, sides, 'strip', { ...ctx, programme: 'row' })
}
