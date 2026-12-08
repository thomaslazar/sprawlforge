import { ringArea, type Pt } from '../geometry'
import type { BlockStyle, ParkingLayout, ZoneType } from '../types'
import type { Rng } from '../rng'
import type { DensityClass } from './shapes'
import { USES } from './uses'
import { fitBox, subBox, type FitBox } from './fitbox'
import type { Side } from './setback'
import { distToPolyline } from '../terrain/rivers'
import * as trig from '../math'

/**
 * Parking: strategy by land value and demand, one plan per block. Draw order on `stream('parking-v2', block)`:
 * strategyFor (sometimes chance, retail multiplier, courtyard chance), then the plan's placement draws.
 * Bay ring convention: [p0, p1, p2, p3], p0->p1 along the aisle (2.5 m per stall),
 * p1->p2 5 m away from the aisle.
 */
/** land value base per zone */
export const LAND_BASE: Record<ZoneType, number> = { corp: 3, entertainment: 3, residential: 2, docks: 1, industrial: 1, slum: 0 }
/** 0-4: zone base, +1 within a quarter of the sector side of the centre, -1 in the outer eighth band, +-1 by density class */
export function landValue(zone: ZoneType, at: Pt, sizeM: number, dc: DensityClass): number {
  const centre = trig.hypot(at.x - sizeM / 2, at.y - sizeM / 2) <= sizeM / 4 ? 1 : 0
  const edge = Math.min(at.x, at.y, sizeM - at.x, sizeM - at.y) < sizeM / 8 ? 1 : 0
  return Math.max(0, Math.min(4, LAND_BASE[zone] + centre - edge + (dc === 'packed' ? 1 : dc === 'sparse' ? -1 : 0)))
}

export const PARK = { stall: 2.5, bay: 5, aisle: 6, module: 16, moduleW: 13, single: 11, singleW: 10, lane: 7, walk: 3, island: 2, islandMin: 14.5, entry: 8, cut: 10, drive: 4, driveway: 3, perStall: 25, twoEntries: 40, minArea: 208 } as const

export const ROW_FABRICS: ReadonlySet<BlockStyle> = new Set<BlockStyle>(['perimeter', 'terrace', 'rows', 'shophouse', 'zeilen', 'blockfill'])

const RETAIL = ['superstore', 'wholesale market', 'mall', 'multiplex', 'arena hall', 'row shops', 'shophouses', 'roadside store', 'motel', 'drive-in', 'filling station', 'hotel', 'hotel tower', 'pavilion', 'kiosk']
const OFFICE = ['office block', 'back-street offices', 'office tower', 'corporate headquarters', 'data centre', 'courtyard block']
const INDUSTRY = ['factory hall', 'warehouse', 'logistics depot', 'workshop', 'storage', 'repair shop', 'boat shed', 'cold store', 'factory block']
const ZERO = ['hive cell', 'parking garage', 'compound building', 'barracks', 'depot']
/** stalls per 100 m2 of footprint, by use name: retail 2.5, offices 1.5, industry 1.0, housing 1.0, no demand 0 */
export const K_OF_USE: Record<string, number> = {}
for (const t of Object.values(USES)) for (const names of Object.values(t)) for (const n of names!) K_OF_USE[n] = 1
/** the names left at the housing default */
export const HOUSING: ReadonlySet<string> = new Set(Object.keys(K_OF_USE).filter((n) => ![...RETAIL, ...OFFICE, ...INDUSTRY, ...ZERO].includes(n)))
for (const n of RETAIL) K_OF_USE[n] = 2.5
for (const n of OFFICE) K_OF_USE[n] = 1.5
for (const n of ZERO) K_OF_USE[n] = 0

/** mean use factor over the fabric's use list for the zone; terrace counts housing at 0.7 */
export function useK(fabric: BlockStyle, zone: ZoneType): number {
  const t = USES[fabric]
  const list = t[zone] ?? t._!
  return list.reduce((a, n) => a + (fabric === 'terrace' && HOUSING.has(n) ? 0.7 : K_OF_USE[n]), 0) / list.length
}

/** stalls a block asks for: villas and detached 2 per building, else footprint / 100 x the use factor */
export function demandOf(footprintM2: number, buildings: number, fabric: BlockStyle, zone: ZoneType): number {
  return fabric === 'villas' || fabric === 'detached' ? 2 * buildings : Math.round(footprintM2 / 100 * useK(fabric, zone))
}

export type ParkForm = { kind: 'retail'; mult: number } | { kind: 'deck' } | { kind: 'industrial' } | { kind: 'entrance' } | { kind: 'tower' } | { kind: 'garageRow' } | { kind: 'gap'; court: boolean } | { kind: 'driveway' } | { kind: 'hidden' } | { kind: 'street' } | { kind: 'none' }
export type StrategyRow = 'retail' | 'industrial' | 'zeilen' | 'tower-park' | 'officepark' | 'rows' | 'courtyard' | 'houses' | 'podium' | 'none'

const ROW_OF: Partial<Record<BlockStyle, StrategyRow>> = { strip: 'retail', sheds: 'industrial', terrace: 'rows', rows: 'rows', perimeter: 'courtyard', shophouse: 'courtyard', blockfill: 'courtyard', villas: 'houses', detached: 'houses', zeilen: 'zeilen', officepark: 'officepark', 'tower-park': 'tower-park', podium: 'podium' }
export function strategyRow(fabric: BlockStyle, zone: ZoneType): StrategyRow {
  if (fabric === 'bigbox') return zone === 'industrial' || zone === 'docks' ? 'industrial' : 'retail'
  return ROW_OF[fabric] ?? 'none'
}

/** `p` = odds of `form` (else `alt`); `mult` = retail multiplier range; `courtP` = paved-courtyard odds */
export interface Cell { form: ParkForm; p?: number; alt?: ParkForm; mult?: readonly [number, number]; courtP?: number }
const c = (form: ParkForm, o: Omit<Cell, 'form'> = {}): Cell => ({ form, ...o })
const five = (x: Cell, y: Cell, z: Cell, u: Cell, v: Cell) => [x, y, z, u, v] as const
const all = (x: Cell) => five(x, x, x, x, x)
const DECK_OR_1X = c({ kind: 'deck' }, { p: 0.3, alt: { kind: 'retail', mult: 1 }, mult: [1, 1] })
/** retail at land value 3-4 in a corp or entertainment district (controller ruling, Task 8b): a deck or hidden, never a surface front lot (T2 corp) */
export const DECK_OR_HIDDEN = c({ kind: 'deck' }, { p: 0.3, alt: { kind: 'hidden' } })
const retail = (lo: number, hi: number) => c({ kind: 'retail', mult: lo }, { mult: [lo, hi] })
const HIDDEN = c({ kind: 'hidden' }), STREET = c({ kind: 'street' })
const rowsCell = (p: number) => c({ kind: 'garageRow' }, { p, alt: { kind: 'street' } })
/** fabric row x land value 0-4 -> parking form. `strategyFor` lays one override on top: retail at land value 3-4 in corp and entertainment districts takes DECK_OR_HIDDEN */
export const STRATEGY: Record<StrategyRow, readonly [Cell, Cell, Cell, Cell, Cell]> = {
  retail: five(retail(1, 3), retail(1, 3), retail(1, 2), DECK_OR_1X, DECK_OR_1X),
  industrial: all(c({ kind: 'industrial' }, { p: 0.9, alt: { kind: 'street' } })),
  zeilen: all(c({ kind: 'entrance' })), // R61: full-front lots at the entrances, whatever the land value
  officepark: all(c({ kind: 'entrance' })), // R60: the same, no hidden share
  'tower-park': five(c({ kind: 'tower' }), c({ kind: 'tower' }), c({ kind: 'deck' }, { p: 0.5, alt: { kind: 'hidden' } }), HIDDEN, HIDDEN),
  rows: five(rowsCell(0.4), rowsCell(0.4), rowsCell(0.2), STREET, HIDDEN),
  courtyard: five(c({ kind: 'gap', court: false }, { courtP: 0.3 }), c({ kind: 'gap', court: false }, { courtP: 0.3 }), c({ kind: 'gap', court: false }), HIDDEN, HIDDEN),
  houses: all(c({ kind: 'driveway' })),
  podium: all(HIDDEN),
  none: all(c({ kind: 'none' })),
}

/** draws: chance(p) if the cell has p; next() for a retail multiplier range; chance(courtP) if > 0. Nothing else. */
export function strategyFor(b: { fabric: BlockStyle; zone: ZoneType }, landValue: number, rng: Rng): ParkForm {
  const row = strategyRow(b.fabric, b.zone)
  const cell = row === 'retail' && landValue >= 3 && (b.zone === 'corp' || b.zone === 'entertainment') ? DECK_OR_HIDDEN : STRATEGY[row][landValue]
  let form = cell.p === undefined || rng.chance(cell.p) ? cell.form : cell.alt!
  if (form.kind === 'retail' && cell.mult && cell.mult[0] < cell.mult[1]) form = { kind: 'retail', mult: cell.mult[0] + (cell.mult[1] - cell.mult[0]) * rng.next() }
  if (form.kind === 'gap' && cell.courtP) form = { kind: 'gap', court: rng.chance(cell.courtP) }
  return form
}

/** the highest-class side: largest setback >= 7 (highway or sunken > arterial > street > ramp), the longest chord on a tie; no street at all: the longest chord */
export function frontSide(sides: Side[]): Side {
  const key = (s: Side): [number, number] => [s.setback >= 7 ? s.setback : 0, trig.hypot(s.chord[1].x - s.chord[0].x, s.chord[1].y - s.chord[0].y)]
  return sides.reduce((b, s) => { const [a, l] = key(s), [ba, bl] = key(b); return a > ba || (a === ba && l > bl) ? s : b })
}

/** `area` = lot area allowed, `capArea` = the open ground */
export interface ParkPlan { rng: Rng; area: number; capArea: number; form: ParkForm; demand: number; maxFp: number }

/** v2 plan: lot area by form, capped by the open ground; null for forms without a lot and for demand under 3 (driveways aside) */
export function planFor(form: ParkForm, demand: number, footprintM2: number, maxFp: number, openM2: number, rng: Rng): ParkPlan | null {
  if (form.kind === 'hidden' || form.kind === 'street' || form.kind === 'none') return null
  if (form.kind !== 'driveway' && demand < 3) return null
  const area = {
    retail: () => form.kind === 'retail' ? form.mult * footprintM2 : 0,
    deck: () => footprintM2,
    industrial: () => Math.max(25 * demand, 507),
    entrance: () => openM2, // R61 sizes the lots itself (full front); the open ground is only the cap
    tower: () => Math.min(25 * demand, 2 * maxFp),
    garageRow: () => 36 * Math.max(6, Math.min(16, demand)),
    gap: () => 25 * demand,
    driveway: () => 0,
  }[form.kind]()
  return { rng, area: Math.min(area, openM2), capArea: openM2, form, demand, maxFp }
}

export type BoxEdge = 'front' | 'back' | 'start' | 'end'
export type Lane = 'fire' | 'walk' | 'none'
const OPP: Record<BoxEdge, BoxEdge> = { front: 'back', back: 'front', start: 'end', end: 'start' }
export const opposite = (e: BoxEdge): BoxEdge => OPP[e]

/** frame point (a along the box x axis, b along its y axis) in world meters */
const boxPt = (box: FitBox, a: number, b: number): Pt => {
  const c = trig.cos(box.angle), s = trig.sin(box.angle)
  return { x: box.origin.x + c * a - s * b, y: box.origin.y + s * a + c * b }
}

export function edgeOf(box: FitBox, e: BoxEdge): [Pt, Pt] {
  const { w, d } = box
  const q: Record<BoxEdge, [number, number, number, number]> = { front: [0, 0, w, 0], back: [0, d, w, d], start: [0, 0, 0, d], end: [w, 0, w, d] }
  const [a, b, c, f] = q[e]
  return [boxPt(box, a, b), boxPt(box, c, f)]
}

/** the edge whose midpoint is nearest p */
export function nearestEdge(box: FitBox, p: Pt): BoxEdge {
  let best: BoxEdge = 'front', bd = Infinity
  for (const e of ['front', 'back', 'start', 'end'] as const) {
    const [a, b] = edgeOf(box, e), t = trig.hypot((a.x + b.x) / 2 - p.x, (a.y + b.y) / 2 - p.y)
    if (t < bd) { bd = t; best = e }
  }
  return best
}

interface Strip { lo: number; hi: number; s0: number; s1: number; aisle: number; away: 1 | -1; island: 'lo' | 'hi' | null; first: number; n: number }

/**
 * P9/P10: modules (bay 5 | aisle 6 | bay 5), fire lane or walkway, islands, entries inside a rectangle.
 * Works in a frame where `front` is y = 0; `street` is the edge the entries open on.
 * `single`: when no double module fits, one single bay (aisle 6 | bay 5 = 11 m across, >= 4 stalls along, user ruling 2026-10-17).
 * `'front'` (R61): the same bay lies against the `front` edge, the aisle on the far side; the entry is at the aisle's end on `street`, or flush along it when that is `back`.
 * `whole` (landmark ground lots, visual wave B ruling): one lot, no walkway between modules or across the rows, the modules side by side with the rest at the margins.
 */
export function layoutBox(box: FitBox, front: BoxEdge, street: BoxEdge, lane: Lane, rng: Rng, single: boolean | 'front' = false, whole = false): ParkingLayout {
  if (street === front) throw new Error('street edge equals the served edge')
  const { stall, bay, aisle, module: M, lane: LANE, walk, island: ISL } = PARK
  const c = trig.cos(box.angle), s = trig.sin(box.angle)
  const un = { x: -s, y: c }, u0 = { x: c, y: s }
  const neg = (p: Pt) => ({ x: -p.x, y: -p.y })
  const fr = {
    front: { o: box.origin, u: u0, v: un, W: box.w, D: box.d },
    back: { o: boxPt(box, box.w, box.d), u: neg(u0), v: neg(un), W: box.w, D: box.d },
    start: { o: boxPt(box, 0, box.d), u: neg(un), v: u0, W: box.d, D: box.w },
    end: { o: boxPt(box, box.w, 0), u: un, v: neg(u0), W: box.d, D: box.w },
  }[front]
  const { W, D } = fr
  const W2 = (x: number, y: number): Pt => ({ x: fr.o.x + fr.u.x * x + fr.v.x * y, y: fr.o.y + fr.u.y * x + fr.v.y * y })
  const ring = (pts: Array<[number, number]>): Pt[] => pts.map(([x, y]) => W2(x, y))
  const rect = (x0: number, y0: number, x1: number, y1: number) => ring([[x0, y0], [x1, y0], [x1, y1], [x0, y1]])
  const out: ParkingLayout = { stalls: 0, angle: trig.atan2(fr.u.y, fr.u.x), bays: [], aisles: [], lanes: [], walkways: [], islands: [], entries: [], servesIds: [], kind: 'lot' }
  const r = rng.next() // always drawn

  const y0 = lane === 'fire' ? LANE : lane === 'walk' ? walk : 0
  const Dp = D - y0
  // box sizes come out of float arithmetic (a 10 m lot can be 9.999999999999998 wide): every size gate and count allows 1e-9
  const fitsPerp = W >= 16 - 1e-9 && Dp >= 13 - 1e-9, fitsPar = W >= 13 - 1e-9 && Dp >= 16 - 1e-9
  // E in the frame
  let E: BoxEdge = 'back'
  for (const e of ['back', 'start', 'end'] as const) if (nearestEdge(box, W2(e === 'back' ? W / 2 : e === 'start' ? 0 : W, e === 'back' ? D : e === 'start' ? D / 2 : D / 2)) === street) E = e
  const ent = (c0: number, c1: number) => out.entries.push(E === 'back' ? rect(c0, D - 1, c1, D) : E === 'start' ? rect(0, c0, 1, c1) : rect(W - 1, c0, W, c1))
  if (!fitsPerp && !fitsPar) return single ? singleBay() : out
  const perp = Dp >= W ? fitsPerp : !fitsPar
  if (y0 > 0) (lane === 'fire' ? out.lanes : out.walkways).push(rect(0, 0, W, y0))

  // axis 'y' (perpendicular) or 'x' (parallel); pt(t, s): t along the axis, s across it
  const pt = (t: number, sc: number): [number, number] => (perp ? [sc, t] : [t, sc])
  const aLo = perp ? y0 : 0, aHi = perp ? D : W // axis extent
  const across = perp ? E === 'back' : E !== 'back' // E across the strips' axis
  const mods: number[] = [] // cross-axis start of each module
  let walkAt: number | null = null, halves: Array<[number, number]> = [[aLo, aHi]]
  if (perp) {
    let n = Math.floor((W - (whole ? 0 : 3)) / M), wk = !whole
    if (n === 0) { n = 1; wk = false }
    const pad = (W - M * n - (wk ? walk : 0)) / 2, after = Math.ceil(n / 2)
    for (let i = 0; i < n; i++) mods.push(pad + M * i + (wk && i >= after ? walk : 0))
    if (wk) { walkAt = pad + M * after; out.walkways.push(rect(walkAt, y0, walkAt + walk, D)) }
  } else {
    const n = Math.floor(Dp / M), rest = whole ? (Dp - M * n) / 2 : 0
    for (let i = 0; i < n; i++) mods.push(y0 + rest + M * i)
    if (n >= 2 && !whole) {
      const h = (W - walk) / 2
      halves = [[0, h], [W - h, W]]
      out.walkways.push(rect(h, y0, W - h, D))
    }
  }
  const strips: Strip[] = []
  const aisles: number[] = []
  for (const m of mods) {
    aisles.push(m + bay + aisle / 2)
    const [a, b, d, e] = [m, m + bay, m + bay + aisle, m + M]
    out.aisles.push(perp ? rect(b, aLo, d, aHi) : rect(aLo, b, aHi, d))
    for (const [s0, s1, edge, away] of [[a, b, b, -1], [d, e, d, 1]] as const) {
      for (let k = 0; k < halves.length; k++) {
        const [lo, hi] = halves[k], L = hi - lo
        let isl: 'lo' | 'hi' | null = null
        if (L >= PARK.islandMin) isl = across ? (E === 'start' ? 'lo' : 'hi') : halves.length === 2 ? (k === 0 ? 'hi' : 'lo') : null
        const n = Math.floor((L - (isl ? ISL : 0)) / stall)
        const first = isl === 'lo' ? lo + ISL : isl === 'hi' ? hi - ISL - n * stall : lo
        if (isl) { const t = isl === 'lo' ? lo : hi - ISL; const [t0, t1] = [t, t + ISL]; out.islands.push(perp ? rect(s0, t0, s1, t1) : rect(t0, s0, t1, s1)) }
        strips.push({ lo, hi, s0, s1, aisle: edge, away, island: isl, first, n })
      }
    }
  }

  // entries
  const total = strips.reduce((t, x) => t + x.n, 0)
  const two = total > PARK.twoEntries
  const keep = strips.map((x) => [0, x.n] as [number, number]) // stall index range kept
  if (across) {
    const picks = aisles.length === 1 ? [aisles[0]] : two ? [aisles[0], aisles[aisles.length - 1]] : [r < 0.5 ? aisles[0] : aisles[aisles.length - 1]]
    for (const a of picks) ent(a - PARK.entry / 2, a + PARK.entry / 2)
  } else {
    const hiE = perp ? E === 'end' : true // E on the high cross side
    const near = hiE ? Math.max(...strips.map((x) => x.s1)) : Math.min(...strips.map((x) => x.s0))
    const ends: Array<'lo' | 'hi'> = two ? ['lo', 'hi'] : [r < 0.5 ? 'lo' : 'hi']
    for (const end of ends) {
      const [c0, c1] = end === 'lo' ? [aLo, aLo + PARK.cut] : [aHi - PARK.cut, aHi]
      ent(end === 'lo' ? aLo : aHi - PARK.entry, end === 'lo' ? aLo + PARK.entry : aHi)
      strips.forEach((x, i) => {
        if ((hiE ? x.s1 : x.s0) !== near) return
        const [i0, i1] = keep[i]
        let a = i0, b = i1
        for (let j = i0; j < i1; j++) {
          const t0 = x.first + j * stall, t1 = t0 + stall
          if (t0 < c1 - 1e-9 && t1 > c0 + 1e-9) { if (j === a) a++; else b = Math.min(b, j) }
        }
        keep[i] = [a, b]
      })
    }
  }
  strips.forEach((x, i) => {
    const [i0, i1] = keep[i]
    if (i1 <= i0) return
    const t0 = x.first + i0 * stall, t1 = x.first + i1 * stall
    // p0 -> p1 along the aisle, p1 -> p2 away from it, counter-clockwise
    const fwd = perp ? x.away === -1 : x.away === 1
    const [ta, tb] = fwd ? [t0, t1] : [t1, t0]
    const far = x.aisle + x.away * bay
    out.bays.push([pt(ta, x.aisle), pt(tb, x.aisle), pt(tb, far), pt(ta, far)].map(([px, py]) => W2(px, py)))
    out.stalls += i1 - i0
  })
  return out

  /**
   * one bay beside one aisle, rows along the longer usable side; no islands, no walkway. The entry is at the aisle's end when the
   * rows point at E, else the aisle runs flush along E and the entry is 8 m at one end of it (no stall is cut).
   * ponytail: one entry even past 40 stalls (100 m of bay); a second at the far end when such lots show up
   */
  function singleBay(): ParkingLayout {
    const S = PARK.single, atFront = single === 'front', opts = ([['y', W, Dp], ['x', Dp, W]] as const).filter(([ax, cr, al]) => (!atFront || ax === 'x') && cr >= S - 1e-9 && al >= PARK.singleW - 1e-9).sort((a, b) => b[2] - a[2])
    if (!opts.length) return out
    if (y0 > 0) (lane === 'fire' ? out.lanes : out.walkways).push(rect(0, 0, W, y0))
    const ax = opts[0][0], P = (t: number, c: number) => (ax === 'y' ? W2(c, t) : W2(t, c))
    const [aLo, aHi] = ax === 'y' ? [y0, D] : [0, W], [cLo, cHi] = ax === 'y' ? [0, W] : [y0, D]
    const across = (ax === 'y') === (E === 'back'), hiE = E === 'back' || E === 'end' // E at the rows' end / E on the high cross side
    const a0 = atFront || (!across && hiE) ? cHi - aisle : across ? cLo + (cHi - cLo - S) / 2 : cLo, a1 = a0 + aisle // the aisle across
    const low = atFront || (!across && hiE), bA = low ? a0 : a1, bF = low ? a0 - bay : a1 + bay // the bay's edge on the aisle and its far edge (below the aisle when it is flush on a high E)
    out.aisles.push(ax === 'y' ? rect(a0, aLo, a1, aHi) : rect(aLo, a0, aHi, a1))
    const n = Math.floor((aHi - aLo) / stall + 1e-9), t1 = aLo + n * stall
    let bayRing = [P(aLo, bA), P(t1, bA), P(t1, bF), P(aLo, bF)]
    if (ringArea(bayRing) < 0) bayRing = [P(t1, bA), P(aLo, bA), P(aLo, bF), P(t1, bF)]
    out.bays.push(bayRing); out.stalls = n
    if (atFront && across) ent(a0, a1)
    else if (across) { const m = (a0 + a1) / 2; ent(Math.max(cLo, m - PARK.entry / 2), Math.min(cHi, m + PARK.entry / 2)) }
    else ent(r < 0.5 ? aLo : aHi - PARK.entry, r < 0.5 ? aLo + PARK.entry : aHi)
    return out
  }
}

/** P11/P16: the same layout on any polygon, rows aligned to the served front; whole modules inside the fit box, null when none fits; throws when `opts.street` is the served front (phase B must pass another edge) */
export function layoutParking(area: Pt[], front: Pt[], stream: Rng, opts: { lane?: Lane; street?: [Pt, Pt] } = {}): ParkingLayout | null {
  const fit = fitBox(area, [front[0], front[front.length - 1]])
  const st = opts.street ? nearestEdge(fit, { x: (opts.street[0].x + opts.street[1].x) / 2, y: (opts.street[0].y + opts.street[1].y) / 2 }) : 'back'
  if (st === 'front') throw new Error('layoutParking: the street is the served front') // entries open on the street, never on the served front
  const l = layoutBox(fit, 'front', st, opts.lane ?? 'fire', stream)
  return l.stalls > 0 ? l : null
}

/** cut `depth` m off one edge of the fit box: the lot and what is left */
export function band(fit: FitBox, at: BoxEdge, depth: number): { lot: FitBox; rest: FitBox } {
  const { w, d } = fit
  switch (at) {
    case 'front': return { lot: subBox(fit, 0, 0, w, depth), rest: subBox(fit, 0, depth, w, d - depth) }
    case 'back': return { lot: subBox(fit, 0, d - depth, w, depth), rest: subBox(fit, 0, 0, w, d - depth) }
    case 'start': return { lot: subBox(fit, 0, 0, depth, d), rest: subBox(fit, depth, 0, w - depth, d) }
    case 'end': return { lot: subBox(fit, w - depth, 0, depth, d), rest: subBox(fit, 0, 0, w - depth, d) }
  }
}

/** some ring edge midpoint lies within `tol` (0.5) m of a side polyline whose setback is >= 7 (a street, not water or ground) */
export function onStreet(ring: Pt[], sides: Side[], tol = 0.5): boolean {
  return ring.some((a, i) => {
    const b = ring[(i + 1) % ring.length], m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
    return sides.some((s) => s.setback >= 7 && distToPolyline(m, s.pts) <= tol)
  })
}

/** smallest vertex-to-ring distance, either way round (0 for rings that share an edge) */
export function ringGap(a: Pt[], b: Pt[]): number {
  const d = (p: Pt[], q: Pt[]) => Math.min(...p.map((v) => distToPolyline(v, [...q, q[0]])))
  return Math.min(d(a, b), d(b, a))
}

export interface PoolBlock { id: string; districtId: string; zone: ZoneType; landValue: number; hidden: boolean; demand: number; arterialDist: number; fits: boolean; at?: Pt }

/** two garage blocks stand at least this far apart (m, block centroids), across districts too (user 2026-12-08) */
export const GARAGE_GAP = 400
export const farFromGarages = (p: Pt | undefined, garages: Pt[]): boolean => !p || garages.every((g) => trig.hypot(g.x - p.x, g.y - p.y) >= GARAGE_GAP)

/** V5: per corp or entertainment district, the hidden demand of blocks with land value >= 3 buys one garage per 600 stalls (<= 3): the fitting blocks within 150 m of an arterial, nearest first (array order on ties); only hidden land value >= 3 blocks are candidates, so a non-hidden block nearer the arterial never becomes the garage */
export function poolGarages(blocks: PoolBlock[], placed: Pt[] = []): Set<string> {
  const out = new Set<string>(), by = new Map<string, PoolBlock[]>(), at = [...placed]
  for (const b of blocks) if ((b.zone === 'corp' || b.zone === 'entertainment') && b.landValue >= 3 && b.hidden) by.set(b.districtId, [...(by.get(b.districtId) ?? []), b])
  for (const bs of by.values()) {
    const n = Math.min(1, Math.floor(bs.reduce((t, b) => t + b.demand, 0) / 600)) // one garage block per district (user 2026-12-08; was 3)
    // GARAGE_GAP: a candidate too near a garage already placed gives way to the next one
    let k = 0
    for (const b of bs.filter((b) => b.fits && b.arterialDist <= 150).sort((a, b) => a.arterialDist - b.arterialDist)) {
      if (k >= n) break
      if (!farFromGarages(b.at, at)) continue
      out.add(b.id); k++; if (b.at) at.push(b.at)
    }
  }
  return out
}
