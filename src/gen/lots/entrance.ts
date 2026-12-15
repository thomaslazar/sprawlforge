import { difference, intersection, union, type MultiPolygon } from '../clip'
import { boxOf, pointInRings, ringArea, ringCentroid, segHit, segmentsIntersect, type Box, type Pt } from '../geometry'
import { distToPolyline } from '../geometry'
import type { Rng } from '../rng'
import type { ParkingLayout } from '../types'
import { boxRing, fitBox, holds, type FitBox } from './fitbox'
import { parkLot, solids, type Bld, type LotOut } from './layout'
import { cleanRing } from './shapes'
import { PARK, nearestEdge, ringGap, type BoxEdge } from './parking'
import type { Side } from './setback'
import { simpleParts } from './strips'
import { clipSegmentToRing } from '../streets/lots'
import * as trig from '../math'

/** R61: parking at the entrance. Each building has an entrance edge; its lot lies in front of it over the full front. */

const GAP = 1                       // lone lots sit 1 m off the facade (R61.3: <= 2 m)
const SINGLE = PARK.single          // 11 m: aisle 6 + bay 5
const DOUBLE = PARK.module          // 16 m: bay 5 + aisle 6 + bay 5
const STEP = PARK.stall             // 2.5 m: the stall grid, also the shortening step (R61.9)
const MIN_LEN = 10                  // a lot shorter than this is dropped (R61.9)
const NARROW = 24                   // an entrance side this short gets a double row (R61.5)
export const CLEAR: [number, number] = [16, 22]
export const MIN_OVERLAP = 10
const SIN5 = trig.sin((5 * Math.PI) / 180), COS5 = trig.cos((5 * Math.PI) / 180)

/** a straight piece of an entrance side with its outward unit normal */
export interface Facade { a: Pt; b: Pt; n: Pt }
/** `corner`: the A25 inner corner square (R61.7) */
export interface Fronted { b: Bld; facades: Facade[]; corner?: Pt[] }

/** the same ring counter-clockwise and where the entrance edge went (edge i runs from fp[i] to fp[i + 1]) */
export function ccwEntrance(fp: Pt[], e: number): { fp: Pt[]; e: number } {
  if (ringArea(fp) >= 0) return { fp, e }
  const n = fp.length
  return { fp: [...fp].reverse(), e: (n - 2 - e + n) % n }
}

/** outward unit normal of edge i, either way round */
function outward(fp: Pt[], i: number): Pt {
  const a = fp[i], b = fp[(i + 1) % fp.length], l = trig.hypot(b.x - a.x, b.y - a.y) || 1, s = ringArea(fp) >= 0 ? 1 : -1
  return { x: (s * (b.y - a.y)) / l, y: (-s * (b.x - a.x)) / l }
}
const facadeOf = (fp: Pt[], i: number): Facade => ({ a: fp[i], b: fp[(i + 1) % fp.length], n: outward(fp, i) })

/** R61.1: the edge whose outward normal points most at `access` (dot product with the unit vector from its midpoint); ties go to the longer edge; edges `skip` names never enter (officepark: chamfers and edges without room for a lot) */
export function entranceEdge(fp: Pt[], access: Pt, skip?: (i: number) => boolean): number {
  let best = 0, bd = -Infinity, bl = 0
  fp.forEach((a, i) => {
    const b = fp[(i + 1) % fp.length]
    if (skip?.(i)) return
    const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, n = outward(fp, i), l = trig.hypot(access.x - m.x, access.y - m.y) || 1
    const d = (n.x * (access.x - m.x) + n.y * (access.y - m.y)) / l, len = trig.hypot(b.x - a.x, b.y - a.y)
    if (d > bd + 1e-9 || (Math.abs(d - bd) <= 1e-9 && len > bl)) { best = i; bd = d; bl = len }
  })
  return best
}

/** the facades of `b`'s entrance side: A3, A11, F*: the edge; A24: every edge within 5 degrees of its normal; A25: both inner legs and the inner corner square */
export function entranceFacades(b: Bld): Fronted {
  const fp = b.footprint, e = b.entrance, n = fp.length
  if (e === undefined) throw new Error('entranceFacades: the building has no entrance')
  if (b.shape === 'A24') {
    const ne = outward(fp, e)
    return { b, facades: fp.flatMap((_, i) => { const f = facadeOf(fp, i); return f.n.x * ne.x + f.n.y * ne.y >= COS5 ? [f] : [] }) }
  }
  if (b.shape === 'A25') {
    const s = ringArea(fp) >= 0 ? 1 : -1
    const r = fp.findIndex((v, i) => { const p = fp[(i + n - 1) % n], q = fp[(i + 1) % n]; return s * ((v.x - p.x) * (q.y - v.y) - (v.y - p.y) * (q.x - v.x)) < 0 })
    if (r >= 0) {
      const f1 = facadeOf(fp, (r + n - 1) % n), f2 = facadeOf(fp, r), v = fp[r], at = (k1: number, k2: number): Pt => ({ x: v.x + SINGLE * (k1 * f1.n.x + k2 * f2.n.x), y: v.y + SINGLE * (k1 * f1.n.y + k2 * f2.n.y) })
      return { b, facades: [f1, f2], corner: [v, at(1, 0), at(1, 1), at(0, 1)] }
    }
  }
  return { b, facades: [facadeOf(fp, e)] }
}

// a facade's frame: x along the facade so that y (left of x) is the outward normal; t / s measured from `a`
const axis = (f: Facade): Pt => ({ x: f.n.y, y: -f.n.x })
const tOf = (f: Facade, p: Pt): number => { const u = axis(f); return (p.x - f.a.x) * u.x + (p.y - f.a.y) * u.y }
const sOf = (f: Facade, p: Pt): number => (p.x - f.a.x) * f.n.x + (p.y - f.a.y) * f.n.y
const ptAt = (f: Facade, t: number, s: number): Pt => { const u = axis(f); return { x: f.a.x + u.x * t + f.n.x * s, y: f.a.y + u.y * t + f.n.y * s } }
const lenOf = (f: Facade): number => trig.hypot(f.b.x - f.a.x, f.b.y - f.a.y)

/** where two entrance facades face each other (R61.2 off-frame rule): clear distance and the overlap interval in `fa`'s frame */
function facing(fa: Facade, fb: Facade): { clear: number; lo: number; hi: number } | null {
  const ua = axis(fa), ub = axis(fb)
  if (Math.abs(ua.x * ub.y - ua.y * ub.x) > SIN5 || fa.n.x * fb.n.x + fa.n.y * fb.n.y > -0.99) return null
  const clear = sOf(fa, { x: (fb.a.x + fb.b.x) / 2, y: (fb.a.y + fb.b.y) / 2 })
  if (clear < CLEAR[0] - 1e-9 || clear > CLEAR[1] + 1e-9) return null
  const [b0, b1, a1] = [tOf(fa, fb.a), tOf(fa, fb.b), tOf(fa, fa.b)]
  const lo = Math.max(Math.min(0, a1), Math.min(b0, b1)), hi = Math.min(Math.max(0, a1), Math.max(b0, b1))
  return hi - lo >= MIN_OVERLAP - 1e-9 ? { clear, lo, hi } : null
}

/** R61.2 off-frame rule: building index pairs whose entrance facades face each other; nearest first, each building once */
export function pairFacing(fs: Fronted[]): Array<[number, number]> {
  const c: Array<[number, number, number]> = []
  for (let i = 0; i < fs.length; i++) for (let j = i + 1; j < fs.length; j++) {
    const m = fs[i].facades.flatMap((fa) => fs[j].facades.flatMap((fb) => facing(fa, fb) ?? []))
    if (m.length) c.push([Math.min(...m.map((x) => x.clear)), i, j])
  }
  const used = new Set<number>(), out: Array<[number, number]> = []
  for (const [, i, j] of c.sort((p, q) => p[0] - q[0] || p[1] - q[1] || p[2] - q[2])) if (!used.has(i) && !used.has(j)) { used.add(i); used.add(j); out.push([i, j]) }
  return out
}

const toRing = (p: Pt[]) => p.map((q) => [q.x, q.y] as [number, number])
const fromRing = (r: [number, number][]): Pt[] => r.slice(0, -1).map(([x, y]) => ({ x, y }))

/** R61.3-R61.7 and R61.9: the lots of the fronted buildings; pairs first (nearest first), then lone buildings by footprint area (`late` ones last), each lot shortened from its ends until it clears buildings, `obstacles`, earlier lots and the piece's edge */
export function frontLots(fs: Fronted[], pairs: Array<[number, number]>, piece: Pt[], sides: Side[], rng: Rng, obstacles: Pt[][] = [], late?: Set<Bld>): LotOut[] {
  const out: LotOut[] = []
  const streets = sides.filter((s) => s.setback >= 7)
  const streetFor = (box: FitBox): BoxEdge => {
    const ring = boxRing(box), c = { x: ring.reduce((t, p) => t + p.x, 0) / 4, y: ring.reduce((t, p) => t + p.y, 0) / 4 }
    const side = streets.reduce<{ m: Pt; d: number } | null>((best, s) => {
      const m = { x: (s.chord[0].x + s.chord[1].x) / 2, y: (s.chord[0].y + s.chord[1].y) / 2 }, d = trig.hypot(m.x - c.x, m.y - c.y)
      return !best || d < best.d ? { m, d } : best
    }, null)
    const e = side ? nearestEdge(box, side.m) : 'back'
    return e === 'front' ? 'back' : e
  }
  /** centroid of the largest overlap (> 0.5 m2) with a building, obstacle, earlier lot or the outside of the piece; else a corner off the piece */
  const hit = (ring: Pt[], skip?: Set<LotOut>): Pt | null => {
    let best = 0.5, at: Pt | null = null
    const bx = boxOf(ring), consider = (g: MultiPolygon) => { for (const pg of g) { const r = fromRing(pg[0]), a = Math.abs(ringArea(r)); if (a > best) { best = a; at = ringCentroid(r) } } }
    for (const o of [...fs.map((f) => f.b.footprint), ...obstacles, ...out.filter((l) => !skip?.has(l)).map((l) => l.poly)]) {
      const ob = boxOf(o)
      if (bx.x0 < ob.x1 && ob.x0 < bx.x1 && bx.y0 < ob.y1 && ob.y0 < bx.y1) consider(intersection([toRing(ring)], [toRing(o)]))
    }
    consider(difference([toRing(ring)], [toRing(piece)]))
    // a corner off the piece by more than the 0.05 m T4 tolerance is a hit too, whatever the sliver's area
    return at ?? ring.find((p) => !pointInRings(p, [piece]) && distToPolyline(p, [...piece, piece[0]]) > 0.04) ?? null
  }
  /** R61.3: the longest whole number of stalls in [lo, hi], centred (or against the end `abut` names) */
  const fit = (lo: number, hi: number, abut?: 'lo' | 'hi'): [number, number] => {
    const l = Math.floor((hi - lo) / STEP + 1e-9) * STEP
    return abut === 'lo' ? [lo, lo + l] : abut === 'hi' ? [hi - l, hi] : [lo + (hi - lo - l) / 2, lo + (hi - lo + l) / 2]
  }
  /** one lot rectangle over [lo, hi] of the facade, `gap` m off it, `depth` deep (11: a single bay at the front, 16: a double row) */
  const place = (f: Facade, lo: number, hi: number, abut: 'lo' | 'hi' | undefined, gap: number, depth: number, serves: Bld[]): boolean => {
    let [t0, t1] = fit(lo, hi, abut)
    const u = axis(f), angle = trig.atan2(u.y, u.x)
    for (let k = 0; k < 100 && t1 - t0 >= MIN_LEN - 1e-9; k++) { // each pass cuts 2.5 m, the lot is at most a few hundred metres
      const box: FitBox = { origin: ptAt(f, t0, gap), angle, w: t1 - t0, d: depth }, h = hit(boxRing(box))
      if (h) { if ((t0 + t1) / 2 > tOf(f, h)) t0 += STEP; else t1 -= STEP; continue }
      const l = parkLot(box, 'front', streetFor(box), 'none', serves, rng, depth === SINGLE ? 'front' : false)
      if (l) out.push(l)
      return !!l
    }
    return false
  }
  /** the facade's extent after the A25 corner trim: the first leg ends at the square, the second 1 m further so the two lots do not overlap */
  const extent = (fr: Fronted, k: number): { lo: number; hi: number; abut?: 'lo' | 'hi' } => {
    const f = fr.facades[k], tb = tOf(f, f.b)
    let lo = Math.min(0, tb), hi = Math.max(0, tb), abut: 'lo' | 'hi' | undefined
    if (fr.corner) {
      const trim = SINGLE + k * GAP, tv = tOf(f, fr.corner[0])
      if (Math.abs(tv - lo) < 1e-6) { lo += trim; abut = 'lo' } else { hi -= trim; abut = 'hi' }
    }
    return { lo, hi, abut }
  }
  const corner = (fr: Fronted): void => {
    if (!fr.corner || hit(fr.corner)) return
    const layout: ParkingLayout = { stalls: 0, angle: 0, bays: [], aisles: [fr.corner], lanes: [], walkways: [], islands: [], entries: [], servesIds: [], kind: 'driveway' }
    out.push({ poly: fr.corner, kind: 'plaza', buildings: [], parking: { layout, serves: [fr.b] } })
  }
  /** single rows over what `covered` leaves of every facade of `fr` */
  const singles = (fr: Fronted, covered: Array<Array<[number, number]>>, gaps: number[]): void => {
    fr.facades.forEach((f, k) => {
      const e = extent(fr, k)
      let cur = e.lo
      const row = (lo: number, hi: number) => hi > lo && place(f, lo, hi, e.abut === 'lo' && lo === e.lo ? 'lo' : e.abut === 'hi' && hi === e.hi ? 'hi' : undefined, gaps[k], SINGLE, [fr.b])
      for (const [c0, c1] of [...covered[k]].sort((p, q) => p[0] - q[0])) { row(cur, Math.min(c0, e.hi)); cur = Math.max(cur, c1) }
      row(cur, e.hi)
    })
  }
  const done = new Set<number>()
  for (const [i, j] of pairs) {
    done.add(i); done.add(j)
    const cov = [fs[i], fs[j]].map((fr) => fr.facades.map(() => [] as Array<[number, number]>)), gap = [fs[i], fs[j]].map((fr) => fr.facades.map(() => GAP))
    corner(fs[i]); corner(fs[j])
    fs[i].facades.forEach((fa, ka) => fs[j].facades.forEach((fb, kb) => {
      const m = facing(fa, fb)
      if (!m) return
      const g = (m.clear - DOUBLE) / 2, [t0, t1] = [tOf(fb, ptAt(fa, m.lo, 0)), tOf(fb, ptAt(fa, m.hi, 0))]
      if (!place(fa, m.lo, m.hi, undefined, g, DOUBLE, [fs[i].b, fs[j].b])) return // no shared lot: both fronts keep their own rows 1 m off the facade
      cov[0][ka].push([m.lo, m.hi]); cov[1][kb].push([Math.min(t0, t1), Math.max(t0, t1)]); gap[0][ka] = Math.min(g, 2); gap[1][kb] = Math.min(g, 2) // their own single rows stay <= 2 m off the facade (R61.3), the shared lot sits g (<= 3 m)
    }))
    singles(fs[i], cov[0], gap[0]); singles(fs[j], cov[1], gap[1])
  }
  const lone = fs.map((_, i) => i).filter((i) => !done.has(i)).sort((p, q) => Number(!!late?.has(fs[p].b)) - Number(!!late?.has(fs[q].b)) || Math.abs(ringArea(fs[q].b.footprint)) - Math.abs(ringArea(fs[p].b.footprint)) || p - q)
  for (const i of lone) {
    const fr = fs[i]
    corner(fr)
    const double = fr.facades.reduce((t, f) => t + lenOf(f), 0) <= NARROW // R61.5: a short entrance side (the whole side, an A24's segments together) gets the double row
    fr.facades.forEach((f, k) => {
      const e = extent(fr, k)
      if (!place(f, e.lo, e.hi, e.abut, GAP, double ? DOUBLE : SINGLE, [fr.b]) && double) place(f, e.lo, e.hi, e.abut, GAP, SINGLE, [fr.b]) // no room for 16 m: a single row
    })
  }
  // visual wave B ruling: the lot pieces of one gap (parallel, overlapping across, touching or <= 2.5 m apart along) that serve one pair or one building
  // become one lot: the box over all of them (at most 16 m deep, centred across; the length trimmed to the 2.5 m grid) laid by one layout, when that box clears everything else
  const pairOf = new Set(pairs.map(([i, j]) => `${Math.min(i, j)},${Math.max(i, j)}`)), idx = new Map(fs.map((f, i) => [f.b, i]))
  const sameOwner = (ls: LotOut[]): boolean => {
    const bs = [...new Set(ls.flatMap((l) => l.parking!.serves))]
    if (bs.length === 1) return true
    if (bs.length !== 2) return false
    const [i, j] = bs.map((b) => idx.get(b)!).sort((p, q) => p - q)
    return pairOf.has(`${i},${j}`)
  }
  const isPiece = (l: LotOut) => l.kind === 'parking' && l.poly.length === 4 && !!l.parking?.layout.bays.length
  for (let i = 0; i < out.length; i++) {
    const a = out[i]
    if (!isPiece(a)) continue
    const o = a.poly[0], u = unit(o, a.poly[1]), n = unit(o, a.poly[3]), T = (l: LotOut) => l.poly.map((p) => (p.x - o.x) * u.x + (p.y - o.y) * u.y), S = (l: LotOut) => l.poly.map((p) => (p.x - o.x) * n.x + (p.y - o.y) * n.y)
    const span = (l: LotOut, f: typeof T): [number, number] => { const v = f(l); return [Math.min(...v), Math.max(...v)] }
    const near = (p: LotOut, q: LotOut): boolean => {
      const u2 = unit(q.poly[0], q.poly[1]), [ps, qs, pt, qt] = [span(p, S), span(q, S), span(p, T), span(q, T)]
      return Math.abs(u.x * u2.y - u.y * u2.x) < 1e-6 && Math.min(ps[1], qs[1]) - Math.max(ps[0], qs[0]) > 0.5 && Math.max(pt[0], qt[0]) - Math.min(pt[1], qt[1]) <= STEP + 1e-6
    }
    const group = [a]
    for (let grew = true; grew;) { grew = false; for (const l of out) if (!group.includes(l) && isPiece(l) && group.some((g) => near(g, l)) && sameOwner([...group, l])) { group.push(l); grew = true } }
    if (group.length < 2) continue
    const t = group.flatMap(T), s = group.flatMap(S), t0 = Math.min(...t), t1 = Math.max(...t), len = Math.floor((t1 - t0) / STEP + 1e-9) * STEP
    let s0 = Math.min(...s), d = Math.max(...s) - s0
    const dbl = group.find((l) => { const v = span(l, S); return v[1] - v[0] > SINGLE + 0.01 })
    if (dbl) { s0 = span(dbl, S)[0]; d = DOUBLE } // a double row where the shared lot lies (centred in the gap; single rows may sit nearer their facade)
    else if (d > DOUBLE + 0.01) continue // the pieces span more than a module (a staggered slab's rows beside the other building's): a box over them leaves a facade by 3 m or more (S2268 B3320)
    else if (d > SINGLE + 0.01) { s0 += (d - DOUBLE) / 2; d = DOUBLE } // a double row, centred in the gap
    const box: FitBox = { origin: along(along(o, u, t0 + (t1 - t0 - len) / 2), n, s0), angle: trig.atan2(u.y, u.x), w: len, d }
    if (hit(boxRing(box), new Set(group))) continue // a real obstacle splits the gap: the pieces stay
    const serves = [...new Set(group.flatMap((l) => l.parking!.serves))], l = parkLot(box, 'front', streetFor(box), 'none', serves, rng, d <= SINGLE + 0.01 ? 'front' : false)
    if (!l) continue
    out.splice(i, 1, l)
    for (const g of group) if (g !== a) out.splice(out.indexOf(g), 1)
    i = -1 // the merged lot may grow further with the pieces left
  }
  return out
}

/**
 * T26 / R61.3: where the lots serving `fr.b` stop short of an end of a facade by more than 2 m + the 2.5 m grid (an A25's inner corner end excepted): one probe per short end (the next 2.5 m stall step of a single row, 1-12 m off the facade) with the uncovered length.
 * A facade no lot serves gives its whole strip, gap Infinity. `rest`: the would-be lot rectangle over the whole uncovered stretch (1 m to `outer` off the facade: 12 a single row, 16 a pair's double row).
 */
export function shortEnds(fr: Fronted, lots: LotOut[], outer = 12): Array<{ p: Pt[]; gap: number; rest: Pt[] }> {
  const tol = 2 + STEP + 0.05, out: Array<{ p: Pt[]; gap: number; rest: Pt[] }> = []
  const step = (f: Facade, t0: number, t1: number) => [ptAt(f, t0, 1), ptAt(f, t1, 1), ptAt(f, t1, outer), ptAt(f, t0, outer)]
  for (const f of fr.facades) {
    const tb = tOf(f, f.b), lo0 = Math.min(0, tb), hi0 = Math.max(0, tb)
    // the lot's vertices within 3.5 m in front of the facade's line, clamped to the facade (a merged gap lot runs past a staggered slab's end, visual wave B)
    // (only a lot whose own span along the facade overlaps it: a lot in front of another segment's line stays out)
    const overlaps = (l: LotOut) => { const ts = l.poly.map((p) => tOf(f, p)); return Math.min(...ts) < hi0 && Math.max(...ts) > lo0 }
    const t = lots.filter((l) => l.parking?.serves.includes(fr.b) && overlaps(l)).flatMap((l) => l.poly.filter((p) => sOf(f, p) >= -0.05 && sOf(f, p) <= 3.5).map((p) => Math.max(lo0, Math.min(hi0, tOf(f, p)))))
    if (!t.length) { out.push({ p: step(f, lo0, hi0), gap: Infinity, rest: step(f, lo0, hi0) }); continue } // no lot at this facade: the whole strip
    const tv = fr.corner ? tOf(f, fr.corner[0]) : NaN, lo = Math.min(...t), hi = Math.max(...t)
    if (!(Math.abs(tv - lo0) < 1e-6) && lo > lo0 + tol) out.push({ p: step(f, Math.max(lo0, lo - STEP), lo), gap: lo - lo0, rest: step(f, lo0, lo) })
    if (!(Math.abs(tv - hi0) < 1e-6) && hi < hi0 - tol) out.push({ p: step(f, hi, Math.min(hi0, hi + STEP)), gap: hi0 - hi, rest: step(f, hi, hi0) })
  }
  return out
}
export const frontCovered = (fr: Fronted, lots: LotOut[]): boolean => shortEnds(fr, lots).length === 0

// ---------- R61.8 estate drives ----------

const WIDTH = 6                     // a drive is 6 m wide with 3 m square caps
const CAP = WIDTH / 2
const TRIES = 40                    // per drive segment
const STREET_TOL = 1.25             // v1 P7
const MAX_BEND = (14.9 * Math.PI) / 180
const COS15 = trig.cos((15 * Math.PI) / 180) // sin of 75 degrees: a leg within 15 degrees of the street's normal
const MIN_PIECE = 12                // m2: no drive piece under this is kept (ruling 2026-10-23: no sliver joins)
const SQ_OUT = 6                    // a two-bend join's first leg out of the aisle mouth, m
const SNAP = 0.05                   // mergeRings: a vertex this close to an earlier ring lies on it (the touching tolerance: cut rings lie mm to cm apart)

export const dist = (a: Pt, b: Pt): number => trig.hypot(a.x - b.x, a.y - b.y)
const unit = (a: Pt, b: Pt): Pt => { const l = dist(a, b) || 1; return { x: (b.x - a.x) / l, y: (b.y - a.y) / l } }
const along = (p: Pt, u: Pt, s: number): Pt => ({ x: p.x + u.x * s, y: p.y + u.y * s })
const ccw = (r: Pt[]): Pt[] => (ringArea(r) < 0 ? [...r].reverse() : r)
const outerOf = (g: MultiPolygon): Pt[] => ccw(g.reduce<Pt[]>((best, pg) => { const r = fromRing(pg[0]); return Math.abs(ringArea(r)) > Math.abs(ringArea(best)) ? r : best }, []))
const areaOf = (g: MultiPolygon): number => g.reduce((s, pg) => s + pg.reduce((t, r, k) => t + (k ? -1 : 1) * Math.abs(ringArea(fromRing(r))), 0), 0)
const nearBox = (a: Box, b: Box, m: number): boolean => a.x0 < b.x1 + m && b.x0 < a.x1 + m && a.y0 < b.y1 + m && b.y0 < a.y1 + m
/** points every `step` m along a closed ring, and a polyline's length */
const ringPts = (ring: Pt[], step: number): Pt[] => ring.flatMap((a, i) => { const b = ring[(i + 1) % ring.length], n = Math.max(1, Math.ceil(dist(a, b) / step)); return Array.from({ length: n }, (_, k) => ({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n })) })
const pathLen = (path: Pt[]): number => path.slice(1).reduce((t, p, i) => t + dist(path[i], p), 0)
const onSeg = (a: Pt, b: Pt, p: Pt): { q: Pt; t: number; d: number } => {
  const dx = b.x - a.x, dy = b.y - a.y, t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1))), q = { x: a.x + t * dx, y: a.y + t * dy }
  return { q, t, d: dist(p, q) }
}
const segDist = (a: Pt, b: Pt, c: Pt, d: Pt): number => (segmentsIntersect(a, b, c, d) ? 0 : Math.min(onSeg(a, b, c).d, onSeg(a, b, d).d, onSeg(c, d, a).d, onSeg(c, d, b).d))
/** the nearest crossing of the ray p + s u (s > 0) with a ring */
export function rayHit(p: Pt, u: Pt, ring: Pt[]): Pt | null {
  const far = along(p, u, 1e5)
  let best = Infinity
  ring.forEach((c, i) => { const t = segHit(p, far, c, ring[(i + 1) % ring.length]); if (t !== null && t * 1e5 > 1e-6 && t * 1e5 < best) best = t * 1e5 })
  return best < Infinity ? along(p, u, best) : null
}
/** the centreline of an aisle polygon (a rectangle: between the midpoints of its short edges) */
export function axisOf(r: Pt[]): [Pt, Pt] {
  if (r.length === 4) {
    const mid = (i: number): Pt => ({ x: (r[i].x + r[(i + 1) % 4].x) / 2, y: (r[i].y + r[(i + 1) % 4].y) / 2 })
    return dist(r[0], r[1]) >= dist(r[1], r[2]) ? [mid(1), mid(3)] : [mid(0), mid(2)]
  }
  const b = boxOf(r), cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2
  return b.x1 - b.x0 >= b.y1 - b.y0 ? [{ x: b.x0, y: cy }, { x: b.x1, y: cy }] : [{ x: cx, y: b.y0 }, { x: cx, y: b.y1 }]
}
/** centrelines of a lot or drive: a drive network's paths, a drive's path; a lot's aisles' axes and the joins merged into it (`paths`) */
const linesOf = (l: { layout: ParkingLayout }): Pt[][] => (l.layout.path ? l.layout.paths ?? [l.layout.path] : [...l.layout.aisles.map(axisOf), ...(l.layout.paths ?? [])])

/** a drive's polygon: 6 m rectangles round the legs, each leg 3 m longer at both ends (square caps, filled bends) */
export function drivePoly(path: Pt[]): Pt[] {
  const rects = path.slice(1).flatMap((b, i) => {
    const a = path[i], l = dist(a, b)
    if (l < 1e-6) return []
    const u = unit(a, b), p = (s: number, w: number) => ({ x: a.x + u.x * s - u.y * w, y: a.y + u.y * s + u.x * w })
    return [[toRing([p(-CAP, -CAP), p(l + CAP, -CAP), p(l + CAP, CAP), p(-CAP, CAP)])]]
  })
  return rects.length === 1 ? ccw(fromRing([...rects[0][0], rects[0][0][0]])) : rects.length ? outerOf(union(rects[0], ...rects.slice(1))) : []
}

/** a drive lot over `path` (street end first when `entry`), clipped to `clipTo`; `entries` is the 1 m mouth at `path[0]` for an entry, and at the last point too for `'both'` (a loop with two street ends) */
export function driveLot(path: Pt[], clipTo: Pt[], entry: boolean | 'both' = false): LotOut {
  const full = drivePoly(path), poly = isConvex(clipTo) && full.every((v) => leftOf(clipTo, v) >= 0) ? full : outerOf(intersection([toRing(full)], [toRing(clipTo)]))
  const mouth = (a: Pt, b: Pt): Pt[] => {
    const u = unit(a, b), p = (s: number, w: number) => ({ x: a.x + u.x * s - u.y * w, y: a.y + u.y * s + u.x * w })
    return outerOf(intersection([toRing([p(0, -CAP), p(1, -CAP), p(1, CAP), p(0, CAP)])], [toRing(clipTo)]))
  }
  const n = path.length - 1, entries = !entry ? [] : [mouth(path[0], path[1]), ...(entry === 'both' ? [mouth(path[n], path[n - 1])] : [])].filter((e) => e.length)
  const u = unit(path[0], path[1]), layout: ParkingLayout = { stalls: 0, angle: trig.atan2(u.y, u.x), bays: [], aisles: [poly], lanes: [], walkways: [], islands: [], entries, servesIds: [], kind: 'driveway', path }
  return { poly, kind: 'plaza', buildings: [], parking: { layout, serves: [] } }
}

const convex = new WeakMap<Pt[], boolean>()
/** convex ring (cached per ring object): a polygon lies inside it when all its vertices do */
const isConvex = (r: Pt[]): boolean => {
  let c = convex.get(r)
  if (c === undefined) { const s = ringArea(r) >= 0 ? 1 : -1; c = r.every((p, i) => s * ((r[(i + 1) % r.length].x - p.x) * (r[(i + 2) % r.length].y - r[(i + 1) % r.length].y) - (r[(i + 1) % r.length].y - p.y) * (r[(i + 2) % r.length].x - r[(i + 1) % r.length].x)) >= -1e-9); convex.set(r, c) }
  return c
}
/** the smallest distance of `v` inside a convex ring's edges (negative: outside) */
const leftOf = (r: Pt[], v: Pt): number => {
  const s = ringArea(r) >= 0 ? 1 : -1
  return Math.min(...r.map((a, i) => { const b = r[(i + 1) % r.length], l = dist(a, b) || 1; return (s * ((b.x - a.x) * (v.y - a.y) - (b.y - a.y) * (v.x - a.x))) / l }))
}

/** a path vertex lies in `room` (0.05 m): driveLot clips to the room, so a bend outside it would leave a sliver cut off the lot */
const inRoom = (p: Pt, room: Pt[]): boolean => (isConvex(room) ? leftOf(room, p) >= -0.05 : pointInRings(p, [room]) || distToPolyline(p, [...room, room[0]]) <= 0.05)

/**
 * can this drive polygon lie here: inside `piece` and `footprint` (0.05 m; an entry passes the footprint as its piece, so it may cross the setback band),
 * >= 1 m clear of every building, and no more than 0.5 m2 over any lot except within `cap` m of `ends` (3.1: a square cap of an axis-aligned drive; 4.35 covers a cap turned to any angle) (where it meets an aisle or the network).
 * An empty `piece` or `footprint` skips that room check.
 */
export function driveOk(poly: Pt[], piece: Pt[], footprint: Pt[], buildings: Pt[][], lots: Pt[][], ends: Pt[], cap = 3.1, mouths: Pt[][] = []): boolean {
  if (poly.length < 3) return false
  const P = [toRing(poly)], bx = boxOf(poly)
  const inside = (room: Pt[]) => room.length < 3 || (isConvex(room) ? poly.every((v) => leftOf(room, v) >= -0.05) : areaOf(difference(P, [toRing(room)])) <= 0.1)
  if (!inside(piece) || !inside(footprint)) return false
  for (const b of buildings) {
    if (!nearBox(bx, boxOf(b), 1)) continue
    if (areaOf(intersection(P, [toRing(b)])) > 0.01 || ringGap(poly, b) < 1 - 0.05) return false
  }
  const caps = [...ends.map((e) => [toRing([{ x: e.x - cap, y: e.y - cap }, { x: e.x + cap, y: e.y - cap }, { x: e.x + cap, y: e.y + cap }, { x: e.x - cap, y: e.y + cap }])]), ...mouths.map((r) => [toRing(r)])]
  for (const l of lots) {
    if (!nearBox(bx, boxOf(l), 0)) continue
    const o = intersection(P, [toRing(l)])
    if (o.length && areaOf(caps.length ? difference(o, ...caps) : o) > 0.5) return false
  }
  return true
}

/**
 * rings that touch as one simple ring, or null. commit's cuts leave touching rings a few mm apart (the clipper's 1 mm grid), so the union would keep them apart: first every vertex
 * within SNAP of an earlier ring moves onto it, then every ring takes the other rings' vertices that lie on its edges, so both sides of a seam share the same points
 */
function mergeRings(rs0: Pt[][]): Pt[] | null {
  const rs = rs0.map(unspike)
  const one = (ps: Pt[][]): Pt[] | null => { const parts = solids(union([toRing(ccw(ps[0]))], ...ps.slice(1).map((r) => [toRing(ccw(r))]))), ring = parts.length === 1 ? simpleParts(ccw(cleanRing(parts[0]))) : []; return ring.length === 1 ? ring[0] : null }
  const raw = one(rs)
  if (raw) return raw // rings that already meet stay exactly as they are (a lot cut against them keeps its edge)
  // each ring in turn snaps to the rings before it (a vertex first, else an edge), so two rings never trade places
  const snapped: Pt[][] = []
  for (const r of rs) snapped.push(r.map((v) => {
    const w = snapped.flat().reduce<{ d: number; q: Pt }>((b, p) => (dist(p, v) < b.d ? { d: dist(p, v), q: p } : b), { d: SNAP, q: v })
    if (w.q !== v) return w.q
    let best = { d: SNAP, q: v }
    for (const o of snapped) o.forEach((a, k) => { const h = onSeg(a, o[(k + 1) % o.length], v); if (h.d < best.d) best = { d: h.d, q: h.q } })
    return best.q
  }))
  const tied = snapped.map((r, i) => r.flatMap((a, k) => {
    const b = r[(k + 1) % r.length], on = snapped.flatMap((o, j) => (j === i ? [] : o)).map((v) => ({ v, h: onSeg(a, b, v) })).filter(({ v, h }) => h.d <= SNAP && dist(v, a) > 1e-6 && dist(v, b) > 1e-6)
    return [a, ...on.sort((x, y) => x.h.t - y.h.t).map((x) => x.v)]
  }))
  return one(tied)
}
/** the ring's longest edge as a chord */
const longestEdge = (r: Pt[]): [Pt, Pt] => r.reduce<[Pt, Pt]>((b, a, i) => { const c = r[(i + 1) % r.length]; return dist(a, c) > dist(b[0], b[1]) ? [a, c] : b }, [r[0], r[1]])
/** a ring without its spikes: a vertex where the ring turns back on itself (within 1 degree) goes, until none is left */
const unspike = (r0: Pt[]): Pt[] => {
  const r = r0.slice()
  for (let i = 0, quiet = 0; r.length > 3 && quiet < r.length; i = (i + 1) % r.length) {
    const a = r[(i + r.length - 1) % r.length], b = r[i], c = r[(i + 1) % r.length], ux = b.x - a.x, uy = b.y - a.y, vx = c.x - b.x, vy = c.y - b.y
    if (trig.hypot(ux, uy) < 1e-6 || Math.abs(trig.atan2(ux * vy - uy * vx, ux * vx + uy * vy)) > Math.PI - Math.PI / 180) { r.splice(i, 1); i = Math.max(-1, i - 2); quiet = 0 } else quiet++
  }
  return r
}
/** how far two rings run along each other (0.05 m), m: the area of `b` within 0.05 m of `a`'s edges over 0.05 (two drives meeting at a corner point give ~0) */
export function edgeContact(a: Pt[], b: Pt[]): number {
  const rects = a.flatMap((p, k) => { const q = a[(k + 1) % a.length], l = dist(p, q); if (l < 1e-6) return []; const u = unit(p, q), r = (s: number, w: number) => ({ x: p.x + u.x * s - u.y * w, y: p.y + u.y * s + u.x * w }); return [[toRing([r(0, -0.05), r(l, -0.05), r(l, 0.05), r(0, 0.05)])]] })
  return rects.length ? areaOf(intersection(union(rects[0], ...rects.slice(1)), [toRing(b)])) / 0.05 : 0
}
/**
 * R61.8 (ruling 2026-10-23): one outline per network. Drives that touch (0.05 m) along >= 1 m become one `plaza` driveway lot (two that meet at a corner point stay apart: no one ring holds them): `paths` holds every drive's centreline (`path` the first, `pathKinds` which were stubs and extensions),
 * `entries` and `servesIds` all of theirs, `stub` / `extension` only when every drive was one, `legs` 3 when one was a two-bend join. A drive that touches no other stays as it is;
 * a component whose union is not one simple ring keeps its drives.
 */
export function unionDrives(drives: LotOut[]): LotOut[] {
  const root = drives.map((_, i) => i), find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i]))), boxes = drives.map((d) => boxOf(d.poly))
  for (let i = 0; i < drives.length; i++) for (let j = i + 1; j < drives.length; j++) if (nearBox(boxes[i], boxes[j], 0.05) && ringGap(drives[i].poly, drives[j].poly) <= 0.05 && edgeContact(drives[i].poly, drives[j].poly) >= 1) root[find(j)] = find(i)
  const groups = new Map<number, LotOut[]>()
  drives.forEach((d, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), d]))
  return [...groups.values()].flatMap((g) => {
    if (g.length === 1) return g
    const ring = mergeRings(g.map((d) => d.poly))
    if (!ring) return g
    const L = g.map((d) => d.parking!.layout), paths = L.flatMap((x) => x.paths ?? [x.path!]), pathKinds = L.flatMap((x) => x.pathKinds ?? [x.stub ? 'stub' as const : x.extension ? 'extension' as const : 'drive' as const]), pathLegs = L.flatMap((x) => x.pathLegs ?? [x.legs ?? 0])
    const layout: ParkingLayout = {
      stalls: 0, angle: L[0].angle, bays: [], aisles: [ring], lanes: [], walkways: [], islands: [], entries: L.flatMap((x) => x.entries), servesIds: [...new Set(L.flatMap((x) => x.servesIds))], kind: 'driveway', path: paths[0], paths, pathKinds, pathLegs,
      ...(L.every((x) => x.stub) ? { stub: true as const } : {}), ...(L.every((x) => x.extension) ? { extension: true as const } : {}), ...(L.some((x) => x.legs === 3) ? { legs: 3 } : {}),
    }
    return [{ poly: ring, kind: 'plaza' as const, buildings: [], parking: { layout, serves: [...new Set(g.flatMap((d) => d.parking!.serves))] } }]
  })
}

export interface Access { kind: 'drawn' | 'detour' | 'extension'; at: Pt }
/** `lots`: the kept lots; `drives`: the drive lots (entries, joins, stubs, detours), cut out of the lots and of each other, one lot per touching network (`unionDrives`) */
export interface Estate { lots: LotOut[]; drives: LotOut[]; accesses: Access[]; stubs: number; dropped: LotOut[] }

interface WItem { poly: Pt[]; lines: Pt[][]; srcs?: Pt[]; drive?: true }
/** a drive's street end (its path's first point when it has an entry mouth); a network's: the first point of every path that starts at an entry mouth (0.05 m) */
const wItem = (l: { poly: Pt[]; layout: ParkingLayout }): WItem => ({ poly: l.poly, lines: linesOf(l), ...(l.layout.path ? { drive: true as const } : {}), srcs: !l.layout.path ? [] : !l.layout.paths ? (l.layout.entries.length ? [l.layout.path[0]] : []) : l.layout.paths.filter((p) => l.layout.entries.some((e) => pointInRings(p[0], [e]) || distToPolyline(p[0], [...e, e[0]]) <= 0.05)).map((p) => p[0]) })

/**
 * w per item (`touch`: the estate and T34 both link touching items): the shortest way along the items' centrelines from a street (a node within 1.25 m of a chord, or an item's `src`, or `extra`) to the item.
 * Touching items are joined at the nearest centreline points (<= 3.5 m), which become nodes of the line they lie on.
 * ponytail: O(n^2) Dijkstra over the nodes, fine for the few hundred of one block; a heap if blocks ever hold thousands.
 */
function wayLengths(items: WItem[], chords: Pt[][], extra: Pt[], touch = false): number[] {
  const nodes: Pt[] = [], key = new Map<string, number>(), adj: Array<Array<[number, number]>> = [], mine: number[][] = items.map(() => [])
  const node = (p: Pt, i = -1): number => {
    const k = `${Math.round(p.x * 50)},${Math.round(p.y * 50)}`
    let id = key.get(k)
    if (id === undefined) { id = nodes.length; key.set(k, id); nodes.push(p); adj.push([]) }
    if (i >= 0) mine[i].push(id)
    return id
  }
  const link = (a: number, b: number, w: number) => { if (a !== b) { adj[a].push([b, w]); adj[b].push([a, w]) } }
  const split = new Map<string, Pt[]>(), joins: Array<[Pt, number, Pt, number, number]> = []
  const boxes = items.map((it) => boxOf(it.poly))
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
    if (!nearBox(boxes[i], boxes[j], 0.05) || ringGap(items[i].poly, items[j].poly) > 0.05) continue
    for (const [a, b] of [[i, j], [j, i]]) for (const line of items[a].lines) for (const v of line) {
      let best: { d: number; q: Pt; li: number; si: number } | null = null
      items[b].lines.forEach((l2, li) => l2.slice(1).forEach((p, si) => { const r = onSeg(l2[si], p, v); if (!best || r.d < best.d) best = { d: r.d, q: r.q, li, si } }))
      const hit = best as { d: number; q: Pt; li: number; si: number } | null
      if (!hit || hit.d > 3.5) continue
      const k = `${b}:${hit.li}:${hit.si}`
      split.set(k, [...(split.get(k) ?? []), hit.q]); joins.push([v, a, hit.q, b, hit.d])
    }
    if (!touch) continue
    // `touch` (T34 harness): touching items are neighbours whatever their aisles' gap, the way runs through a touching point: every vertex within 0.05 m of the other ring (both ends of a shared edge), else the closest pair
    const ts: Array<{ d: number; p: Pt }> = []
    for (const [A, B] of [[items[i].poly, items[j].poly], [items[j].poly, items[i].poly]]) for (const v of A) {
      const r = B.map((p, k) => onSeg(p, B[(k + 1) % B.length], v)).reduce((x, y) => (y.d < x.d ? y : x))
      ts.push({ d: r.d, p: { x: (v.x + r.q.x) / 2, y: (v.y + r.q.y) / 2 } })
    }
    const close = ts.filter((x) => x.d <= 0.05)
    for (const { p: t } of close.length ? close : [ts.reduce((x, y) => (y.d < x.d ? y : x))]) for (const a of [i, j]) {
      let best: { d: number; q: Pt; li: number; si: number } | null = null
      items[a].lines.forEach((l2, li) => l2.slice(1).forEach((p, si) => { const r = onSeg(l2[si], p, t); if (!best || r.d < best.d) best = { d: r.d, q: r.q, li, si } }))
      const hit = best as { d: number; q: Pt; li: number; si: number } | null
      if (!hit) continue
      const k = `${a}:${hit.li}:${hit.si}`
      split.set(k, [...(split.get(k) ?? []), hit.q]); joins.push([t, -1, hit.q, a, hit.d])
    }
  }
  // a network lot's own drives meet where one ends on another (<= 3.5 m): the same split and join as between items
  items.forEach((it, i) => it.lines.forEach((la, ka) => la.forEach((v) => {
    let best: { d: number; q: Pt; li: number; si: number } | null = null
    it.lines.forEach((l2, li) => { if (li !== ka) l2.slice(1).forEach((p, si) => { const r = onSeg(l2[si], p, v); if (!best || r.d < best.d) best = { d: r.d, q: r.q, li, si } }) })
    const hit = best as { d: number; q: Pt; li: number; si: number } | null
    if (!hit || hit.d > 3.5) return
    const k = `${i}:${hit.li}:${hit.si}`
    split.set(k, [...(split.get(k) ?? []), hit.q]); joins.push([v, i, hit.q, i, hit.d])
  })))
  items.forEach((it, i) => it.lines.forEach((line, li) => {
    const pts: Pt[] = []
    line.forEach((p, si) => { pts.push(p); if (si + 1 < line.length) pts.push(...(split.get(`${i}:${li}:${si}`) ?? []).sort((x, y) => dist(x, p) - dist(y, p))) })
    pts.forEach((p, k) => { const id = node(p, i); if (k) link(node(pts[k - 1], i), id, dist(pts[k - 1], p)) })
  }))
  const mid = new Set<number>() // touching points are passages, not street nodes
  for (const [v, a, q, b, d] of joins) { const n = node(v, a); if (a < 0 && !mine.some((m) => m.includes(n))) mid.add(n); link(n, node(q, b), d) }
  const d = nodes.map(() => Infinity), done = nodes.map(() => false)
  // a street node is a lot's aisle end on a street side (R61.8d); a drive's access is its mouth (`srcs`), never a bend or split that happens to lie near the side's edge line
  items.forEach((it, i) => { if (!it.drive) for (const id of mine[i]) if (!mid.has(id) && chords.some((c) => distToPolyline(nodes[id], c) <= STREET_TOL)) d[id] = 0 })
  for (const p of [...extra, ...items.flatMap((it) => it.srcs ?? [])]) d[node(p)] = 0
  for (let n = 0; n < nodes.length; n++) {
    let u = -1
    nodes.forEach((_, id) => { if (!done[id] && (u < 0 || d[id] < d[u])) u = id })
    if (u < 0 || d[u] === Infinity) break
    done[u] = true
    for (const [v, w] of adj[u]) if (d[u] + w < d[v]) d[v] = d[u] + w
  }
  return mine.map((ids) => Math.min(Infinity, ...ids.map((id) => d[id])))
}

/** l: the shortest straight way (a perpendicular to a street chord, from a point of the lot's aisle, every 2.5 m) for which `valid` gives a drive path */
function straightWay(lot: { layout: ParkingLayout }, chords: Array<[Pt, Pt]>, valid: (p: Pt, f: Pt) => Pt[] | null): { l: number; path: Pt[] } | null {
  const cands: Array<{ d: number; p: Pt; f: Pt }> = []
  for (const [a, b] of lot.layout.aisles.map(axisOf)) {
    const len = dist(a, b), m = Math.max(1, Math.ceil(len / STEP - 1e-9))
    for (let k = 0; k <= m; k++) for (const [c0, c1] of chords) {
      const p = along(a, unit(a, b), (len * k) / m), r = onSeg(c0, c1, p)
      if (r.t > 0 && r.t < 1 && r.d >= 0.5) cands.push({ d: r.d, p, f: r.q })
    }
  }
  cands.sort((x, y) => x.d - y.d)
  for (const c of cands.slice(0, TRIES)) { const path = valid(c.p, c.f); if (path) return { l: pathLen(path), path } } // l is the drive drawn: a curved side's chord can lie metres from an aisle whose ray meets the outline far beyond
  return null
}

/** the lots (indices into `net`, as "i: w > 2 l + 60") whose drive way is longer than R61.8f allows; rebuilt from the aisles and the drives' `path`s */
export function detourViolations(net: Array<{ poly: Pt[]; layout: ParkingLayout }>, streets: Array<[Pt, Pt]>, footprints: Pt[][], o: { footprint?: Pt[]; cap?: number; reach?: Pt[][]; touch?: boolean } = {}): string[] {
  return detourOvershoots(net, streets, footprints, o).map((x) => x.msg)
}
/** detourViolations with the numbers: the lot's index into `net` and its overshoot w - (2 l + 60) */
export function detourOvershoots(net: Array<{ poly: Pt[]; layout: ParkingLayout }>, streets: Array<[Pt, Pt]>, footprints: Pt[][], o: { footprint?: Pt[]; cap?: number; reach?: Pt[][]; touch?: boolean } = {}): Array<{ i: number; over: number; msg: string }> {
  const w = wayLengths(net.map(wItem), o.reach ?? streets, [], o.touch ?? false), lotPolys = net.filter((n) => !n.layout.path).map((n) => n.poly), out: Array<{ i: number; over: number; msg: string }> = []
  net.forEach((n, i) => {
    if (n.layout.path || w[i] <= 60) return
    // with `footprint` the way is judged as estateDrives does: out to the block outline, inside it, `cap` m caps
    const sw = straightWay(n, streets, (p, f) => {
      if (!o.footprint) return driveOk(drivePoly([f, p]), [], [], footprints, lotPolys, [p, f]) ? [f, p] : null
      const S = rayHit(p, unit(p, f), o.footprint)
      return S && driveOk(driveLot([S, p], o.footprint, true).poly, o.footprint, o.footprint, footprints, lotPolys, [S, p], o.cap) ? [S, p] : null
    })
    if (sw && w[i] > 2 * sw.l + 60) out.push({ i, over: w[i] - 2 * sw.l - 60, msg: `${i}: w ${w[i].toFixed(1)} > 2 * ${sw.l.toFixed(1)} + 60` })
  })
  return out
}

/**
 * T34: the leg path[0]-path[1] meets its street within 15 degrees of the normal, measured as `legAngle` does: its mouth is where it first crosses a street side's edge
 * line, and the best side within STREET_TOL of the mouth counts (none so near: the side nearest its first point)
 */
export function squareToStreet(path: Pt[], streets: Array<{ pts: Pt[]; chord: [Pt, Pt] }>): boolean {
  if (!streets.length) return true
  const a = path[0], b = path[1], u = unit(a, b)
  const ts = streets.flatMap((st) => st.pts.slice(1).flatMap((q, i) => { const t = segHit(a, b, st.pts[i], q); return t === null ? [] : [t] }))
  const m = ts.length ? along(a, u, Math.min(...ts) * dist(a, b)) : a
  const near = streets.filter((st) => distToPolyline(m, st.pts) <= STREET_TOL)
  const sides = near.length ? near : [streets.reduce((q, w) => (distToPolyline(a, w.pts) < distToPolyline(a, q.pts) ? w : q))]
  return Math.max(...sides.map((st) => { const c = unit(st.chord[0], st.chord[1]); return Math.abs(u.x * c.y - u.y * c.x) })) >= COS15 - 1e-9
}

/**
 * R61.8: the drives of one block as one small road network. `piece` is the buildable piece, `footprint` (default `piece`) the block outline the entries reach and the drives are clipped to;
 * `seed` is a drive already on the ground (officepark): the first access, so only the further ones are drawn;
 * Every caller (zeilen, office parks, landmark sites, arcology grounds; ruling 2026-10-26) gets the R61.8 network as ruled 2026-10-23: one outline per touching network (`unionDrives`), no drive lot
 * under 12 m2 (a small join goes into the touching outline or its lot's ring, as a copy: a caller's lot is never changed in place), joins square to their aisle with the fewest bends,
 * a lot already on the network gets no join, and detours go to the largest overshoot first.
 * `strict` (every caller: zeilen, office parks, landmark and arcology grounds): a join may also bend in the block's chord frame (R61.8c), a path keeps all its vertices inside the room, and a drive ring is cleaned (T11) so the lot pass keeps it, a drive cut in two keeps its lot-end part, a lot the straight extension cannot reach tries one bend to the street, and drives may overlap a lot within 4.35 m of their ends (a 3 m square cap turned to any angle: 3 * sqrt 2 = 4.24, + 0.1) instead of 3.1;
 * `keep` lots are never dropped: one the network cannot reach gets a stub from its entry's outward normal (the stub rule), and stays even when none fits. Draws on `rng` only in a: accesses (chances, sides, points).
 */
export function estateDrives(piece: Pt[], sides: Side[], lots: LotOut[], buildings: Pt[][], rng: Rng, o: { seed?: Pt[]; footprint?: Pt[]; keep?: LotOut[]; strict?: boolean } = {}): Estate {
  const CAPH = o.strict ? 4.35 : 3.1, // drive-end cap half-size for driveOk: 3.1 fits an axis-aligned 3 m cap; strict 4.35 = the 3 m cap's half-diagonal 4.24 + 0.1, any angle
    keep = new Set(o.keep ?? []), footprint = o.footprint ?? piece, out: Estate = { lots: [], drives: [], accesses: [], stubs: 0, dropped: [] }
  if (!lots.length) return out
  const streets = sides.filter((s) => s.setback >= 7), chords = streets.map((s) => s.chord), reach: Pt[][] = o.strict ? streets.map((s) => s.pts) : chords, // strict: a way ends on the side's own edge line, as 'served' (d) reads it
    chordAng = streets.length ? trig.atan2(chords[0][1].y - chords[0][0].y, chords[0][1].x - chords[0][0].x) : 0, lotPolys = lots.map((l) => l.poly), sign = ringArea(piece) >= 0 ? 1 : -1
  const onStreetPt = (p: Pt) => streets.some((s) => distToPolyline(p, s.pts) <= STREET_TOL)
  const lay = (l: LotOut): ParkingLayout | undefined => l.parking?.layout
  const aisleLines = (l: LotOut): Pt[][] => (lay(l) ? linesOf({ layout: lay(l)! }) : [])

  // lots that touch share one fate: a component
  const root = lots.map((_, i) => i), find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i])))
  const boxes = lots.map((l) => boxOf(l.poly))
  for (let i = 0; i < lots.length; i++) for (let j = i + 1; j < lots.length; j++) if (nearBox(boxes[i], boxes[j], 0.05) && ringGap(lots[i].poly, lots[j].poly) <= 0.05) root[find(j)] = find(i)
  const groups = new Map<number, number[]>()
  lots.forEach((_, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), i]))
  const comps = [...groups.values()]
  const endsOf = (c: number[]) => c.flatMap((i) => aisleLines(lots[i]).flatMap(([p, q]) => [{ p, dir: unit(q, p), ang: lay(lots[i])?.angle ?? 0, i }, { p: q, dir: unit(p, q), ang: lay(lots[i])?.angle ?? 0, i }]))
  /** R61.8f's straight way l of a lot (a 6 m drive square to a street side from its aisle), or null */
  const swOf = (lot: LotOut) => straightWay({ layout: lay(lot)! }, chords, (p, f) => {
    const S = rayHit(p, unit(p, f), footprint)
    if (!S) return null
    const d = driveLot([S, p], footprint, true)
    return driveOk(d.poly, footprint, footprint, buildings, lotPolys, [S, p], CAPH) ? [S, p] : null
  })
  const served = comps.map((c) => endsOf(c).some((e) => onStreetPt(e.p)))      // d: a lot on a street side is an access of its own
  if (!o.seed && !o.strict && served.every(Boolean)) return { ...out, lots }
  lots = lots.slice() // a lot that takes in a small join is replaced by a copy here, never changed in place

  // a: the draws
  const area = Math.abs(ringArea(piece)), n = 1 + (area >= 1e4 && rng.chance(0.3) ? 1 : 0) + (area >= 2e4 && rng.chance(0.1) ? 1 : 0)
  const usedSides = new Set<Side>(), picks: Array<{ side: Side; f: number }> = []
  const drawSide = (): Side | null => {
    const items = streets.map((s) => [s, dist(s.chord[0], s.chord[1])] as const)
    let s = rng.weighted(items)
    for (let k = 1; k < 3 && usedSides.has(s); k++) s = rng.weighted(items)
    return usedSides.has(s) ? (streets.find((x) => !usedSides.has(x)) ?? null) : s
  }
  if (o.seed && streets.length) usedSides.add(streets.reduce((p, q) => (distToPolyline(o.seed![0], q.pts) < distToPolyline(o.seed![0], p.pts) ? q : p))) // the seed drive's side is taken: a further access draws another side
  for (let k = o.seed ? 1 : 0; k < n && streets.length; k++) { const side = drawSide(); if (side) { usedSides.add(side); picks.push({ side, f: 0.2 + 0.6 * rng.next() }) } }

  // the network: centreline segments; an entry leg joins only at its inner end
  interface Seg { a: Pt; b: Pt; entry?: true }
  const bboxes = buildings.map(boxOf)
  const segs: Seg[] = [], cutters: Pt[][] = o.seed ? [drivePoly(o.seed)] : []
  const addLines = (ls: Pt[][]) => ls.forEach((l) => l.slice(1).forEach((p, k) => segs.push({ a: l[k], b: p })))
  /** the distance from `p` to the network */
  const nearNet = (p: Pt): number => segs.reduce((d, s) => Math.min(d, s.entry ? dist(p, s.b) : onSeg(s.a, s.b, p).d), Infinity)
  /** the nearest point of each of the 3 nearest segments and points 2k m either side of it along the segment (k = 1..6), the nearest of these 39 first */
  const attach = (a: Pt): Pt[] => {
    const near = segs.map((s) => (s.entry ? { s, q: s.b, d: dist(a, s.b) } : { s, ...onSeg(s.a, s.b, a) })).sort((x, y) => x.d - y.d).slice(0, 3)
    const pts: Array<{ q: Pt; d: number }> = []
    for (const { s, q } of near) {
      pts.push({ q, d: dist(a, q) })
      if (s.entry) continue
      const len = dist(s.a, s.b), u = unit(s.a, s.b), t0 = dist(s.a, q)
      for (let k = 1; k <= 6; k++) for (const t of [t0 + 2 * k, t0 - 2 * k]) if (t >= 0 && t <= len) { const p = along(s.a, u, t); pts.push({ q: p, d: dist(a, p) }) }
    }
    return pts.sort((x, y) => x.d - y.d).map((x) => x.q)
  }
  /** straight, then the two one-bend orders in the frame `ang` */
  const shapes = (a: Pt, q: Pt, ang: number): Pt[][] => {
    const u = { x: trig.cos(ang), y: trig.sin(ang) }, v = { x: -u.y, y: u.x }, s = (q.x - a.x) * u.x + (q.y - a.y) * u.y, t = (q.x - a.x) * v.x + (q.y - a.y) * v.y
    return Math.abs(s) > 0.5 && Math.abs(t) > 0.5 ? [[a, q], [a, along(a, u, s), q], [a, along(a, v, t), q]] : [[a, q]]
  }
  /** cheap reject before any clipping: a centreline within 3 m of a building (or inside one) leaves no 6 m drive */
  const lineFree = (path: Pt[]): boolean => path.slice(1).every((q, i) => {
    const p = path[i], bx = boxOf([p, q]), m = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }
    return buildings.every((b, k) => !nearBox(bx, bboxes[k], 3) || (!pointInRings(m, [b]) && b.every((v, j) => segDist(p, q, v, b[(j + 1) % b.length]) >= 3 - 0.01)))
  })
  /** two bends from `a` leaving along `dir` to `q`: a Z (the turn halfway along `dir`), and out 6 m, across, then along `dir` (a U when `q` lies level with or behind `a`: two lot ends side by side) */
  const zShapes = (a: Pt, q: Pt, dir: Pt): Pt[][] => {
    const v = { x: -dir.y, y: dir.x }, s = (q.x - a.x) * dir.x + (q.y - a.y) * dir.y, t = (q.x - a.x) * v.x + (q.y - a.y) * v.y
    if (Math.abs(t) <= 0.5) return []
    const z = (k: number): Pt[] => { const p = along(a, dir, k); return [a, p, along(p, v, t), q] }
    return [...(s > 1 ? [z(s / 2)] : []), ...(Math.abs(s - SQ_OUT) > 0.5 ? [z(SQ_OUT)] : [])]
  }
  /** R61.8 (ruling 2026-10-23): a lot's join leaves its aisle mouth square, its first leg within 15 degrees of the aisle's outward direction (90 +- 15 to the mouth, as an entry meets its street) */
  const square = (path: Pt[], dir: Pt): boolean => { const u = unit(path[0], path[1]); return u.x * dir.x + u.y * dir.y >= COS15 - 1e-9 }
  /**
   * R61.8 fewest bends (ruling 2026-10-23): every attach point straight first, then every one-bend path (the lots' frame, then, strict, the block's chord frame), then, for a lot's join
   * (`dir`: its aisle's outward direction) only, two bends: a path with more legs is taken only when no path with fewer legs passes `driveOk`. A two-bend join is marked `legs: 3`.
   */
  const connect = (a: Pt, ang: number, dir?: Pt): LotOut | null => {
    const qs = attach(a)
    const tiers: Array<(q: Pt) => Pt[][]> = [(q) => [[a, q]], (q) => [...shapes(a, q, ang), ...(o.strict ? shapes(a, q, chordAng) : [])].filter((p) => p.length === 3), (q) => (dir ? zShapes(a, q, dir) : [])]
    for (const [k, tier] of tiers.entries()) for (const q of qs) for (const path of tier(q)) {
      if ((dir && !square(path, dir)) || !lineFree(path) || (o.strict && !path.every((p) => inRoom(p, piece)))) continue
      const l = driveLot(path, piece)
      // visual wave B (a drive ends on the aisle, the stalls cut round its mouth): a join that meets a lot's aisle line may cross that lot's bay row to it
      const z = path[path.length - 2], onAisle = lots.some((x) => aisleLines(x).some((ln) => distToPolyline(q, ln) <= 0.05)), mouth = onAisle ? [drivePoly([along(q, unit(q, z), PARK.bay + PARK.aisle / 2 + 0.1), q])] : []
      if (!holdsEnds(l.poly, path) || !driveOk(l.poly, piece, footprint, buildings, lotPolys, [a, q], CAPH, mouth)) continue
      if (k === 2) l.parking!.layout.legs = 3
      return l
    }
    return null
  }
  /** the clip to the room keeps only the largest part of a strip a notch of the room cuts in two: both ends of the path must still lie on the ring, or the leg joins nothing */
  const holdsEnds = (poly: Pt[], path: Pt[]): boolean => [path[0], path[path.length - 1]].every((p) => pointInRings(p, [poly]) || distToPolyline(p, [...poly, poly[0]]) <= 0.05)
  /** keep a drive: cut out of the lots and the drives before it */
  const commit = (l: LotOut, near?: Pt, lotAt = -1): boolean => {
    const bx = boxOf(l.poly), others = [...lotPolys, ...out.drives.map((d) => d.poly), ...cutters].filter((p) => nearBox(boxOf(p), bx, 0.01))
    const diff = others.length ? difference([toRing(l.poly)], ...others.map((p) => [toRing(p)])) : null
    // the lot pass keeps a ring only when it is simple (T11): one with spikes would come out as green and cut the network, so strict cleans it here;
    // a drive another drive cuts in two keeps the part at its lot end (`near`), which the other drive joins to the network (the largest part otherwise)
    const parts = !o.strict ? [diff ? outerOf(diff) : l.poly] : (diff ? diff.flatMap((pg) => simpleParts(ccw(fromRing(pg[0])))) : simpleParts(ccw(l.poly))), at = (q: Pt[]) => (near ? (pointInRings(near, [q]) ? 0 : distToPolyline(near, [...q, q[0]])) : -Math.abs(ringArea(q)))
    const poly = parts.reduce<Pt[]>((best, q) => (!best.length || at(q) < at(best) ? q : best), [])
    if (poly.length < 3) return false
    // no sliver (ruling 2026-10-23): no drive lot under 12 m2. Such a piece that touches an earlier drive goes into that network's outline (unionDrives); a lot's join under 12 m2
    // (the lot stands 1-2 m off the network's lot) becomes part of the lot: its ring takes the piece in, its centreline joins the lot's lines (`paths`); else the search goes on
    if (Math.abs(ringArea(poly)) < MIN_PIECE && !out.drives.some((d) => ringGap(poly, d.poly) <= 0.05)) {
      const i = lotAt, ring = i >= 0 ? mergeRings([lots[i].poly, poly]) : null
      if (!ring) return false
      // the merged ring must still hold what the lot held: a notch where the piece meets the lot's edge cuts the fit box (P1 B5402 LOT00732 held 11 x 10, the merge only 11 x 9.7, v19)
      // box for box, not by area: a 6 x 0.8 m piece beside the aisle shaved the 11 m bay lot to 10.99 (S2268 LOT14223), 0.1 m2 under the lot's box
      const was = fitBox(lots[i].poly, longestEdge(lots[i].poly))
      if (!holds(fitBox(ring, longestEdge(ring)), was.w - 0.002, was.d - 0.002)) return false
      // the lot (the one whose aisle end the join leaves) is replaced by a copy holding the piece; the join's centreline is kept where it runs inside that ring
      const old = lots[i], L = lay(old)!, path = l.parking!.layout.path!, inside = path.slice(1).flatMap((q, k) => clipSegmentToRing(path[k], q, ring)).map(([a, b]) => [a, b])
      const copy: LotOut = { ...old, poly: ring, parking: { ...old.parking!, layout: { ...L, paths: [...(L.paths ?? []), ...inside] } } }
      if (keep.has(old)) keep.add(copy)
      lots[i] = copy; lotPolys[i] = ring; boxes[i] = boxOf(ring)
      return true
    }
    l.poly = poly; l.parking!.layout.aisles = [poly]; out.drives.push(l)
    return true
  }
  const addPath = (l: LotOut) => addLines([l.parking!.layout.path!])
  const order: LotOut[] = []

  /** a stub for component `ci`: the shortest candidate drive (6 m wide, 2 m off the buildings) from the lot to the footprint edge; `onlyKept`: from a kept lot's entries only */
  /** `ext` (strict): only the straight aisle extension, <= 15 m, drawn as an access of its own (R61.8d); else R61.8e's stub */
  const stubComp = (ci: number, onlyKept: boolean, ext = false): boolean => {
    const c = comps[ci]
    if (onlyKept && !c.some((i) => keep.has(lots[i]))) return false
    const cands: Array<{ len: number; S: Pt; at: Pt; path?: Pt[] }> = []
    for (const i of c) {
      if (onlyKept && !keep.has(lots[i])) continue
      const mouths = lay(lots[i])?.entries ?? []
      if (!onlyKept) for (const e of endsOf([i])) {                // the straight aisle extension
        if (ext && keep.has(lots[i]) && mouths.length && !mouths.some((en) => distToPolyline(e.p, [...en, en[0]]) <= 1)) continue // a kept lot (a landmark or ground lot, mouths drawn by its design) is extended at one of its mouths: from another aisle end none would touch a drive (P1 B1905, v17)
        const hp = rayHit(e.p, e.dir, piece), S = hp && streets.some((s) => distToPolyline(hp, s.pts) <= 0.05) ? rayHit(e.p, e.dir, footprint) : null
        // an extension is an access: <= 15 m and at 90 +- 15 degrees to the street side's chord (T34); a slanted one stays a stub
        const side = hp && streets.find((s) => distToPolyline(hp, s.pts) <= 0.05), cu = side ? unit(side.chord[0], side.chord[1]) : e.dir, sq = Math.abs(e.dir.x * cu.y - e.dir.y * cu.x)
        if (S && (!ext || (dist(S, e.p) <= 15 && sq >= COS15))) cands.push({ len: dist(S, e.p), S, at: e.p })
        if (ext) continue
        // strict (zeilen): else one bend round the neighbours to the nearest points of the block outline that lie on a street (within a setback band of a street side)
        // R61.8e (amended): a strict stub may bend once round its neighbours
        if (o.strict) for (const T of ringPts(footprint, 3).filter((t) => streets.some((s) => distToPolyline(t, s.pts) <= 12)).sort((x, y) => dist(x, e.p) - dist(y, e.p)).slice(0, 60)) for (const path of shapes(e.p, T, e.ang).slice(1)) cands.push({ len: pathLen(path), S: T, at: e.p, path: [...path].reverse() })
      }
      if (ext) continue
      if (keep.has(lots[i])) for (const en of lay(lots[i])?.entries ?? []) {   // a kept lot: out of its entry edge, along the outward normal
        const cen = ringCentroid(en), ring = lots[i].poly
        const mids = en.map((p, j) => ({ x: (p.x + en[(j + 1) % en.length].x) / 2, y: (p.y + en[(j + 1) % en.length].y) / 2 }))
        const m = mids.reduce((b, q) => (distToPolyline(q, [...ring, ring[0]]) < distToPolyline(b, [...ring, ring[0]]) ? q : b))
        const S = dist(m, cen) > 1e-6 ? rayHit(m, unit(cen, m), footprint) : null
        if (S) cands.push({ len: dist(S, m), S, at: m })
        // the lot's own nearest edge: straight, or round the lot by one bend (an entry facing inward has no straight way)
        for (const T of ringPts(footprint, 3).sort((x, y) => dist(x, m) - dist(y, m)).slice(0, 120)) for (const path of shapes(m, T, lay(lots[i])?.angle ?? 0)) cands.push({ len: pathLen(path), S: T, at: m, path: [...path].reverse() })
      }
      const poly = lots[i].poly
      if (!onlyKept && poly.length === 4) {                                      // an end-edge midpoint to a street side
        const edges = [0, 1, 2, 3].sort((x, y) => dist(poly[x], poly[(x + 1) % 4]) - dist(poly[y], poly[(y + 1) % 4])).slice(0, 2)
        for (const k of edges) {
          const m = { x: (poly[k].x + poly[(k + 1) % 4].x) / 2, y: (poly[k].y + poly[(k + 1) % 4].y) / 2 }
          for (const [c0, c1] of chords) { const r = onSeg(c0, c1, m), S = r.t > 0 && r.t < 1 && r.d > 0.1 ? rayHit(m, unit(m, r.q), footprint) : null; if (S) cands.push({ len: dist(S, m), S, at: m }) }
        }
      }
    }
    const legs = (k: { path?: Pt[] }) => (k.path ? k.path.length - 1 : 1)
    cands.sort((x, y) => x.len - y.len)
    // T34: a kept lot's own way out meets its street within 15 degrees of the normal, measured as `legAngle` does (the best side within STREET_TOL of the mouth); one bending only to the nearest edge point came out at 74.9
    if (onlyKept && streets.length) {
      const square = cands.filter((x) => squareToStreet(x.path ?? [x.S, x.at], streets))
      if (square.length) cands.splice(0, cands.length, ...square)
    }
    for (const k of [1, 2].flatMap((n) => cands.filter((x) => legs(x) === n).slice(0, TRIES))) { // R61.8 fewest bends: the straight stubs first (shortest first, up to 40), then the one-bend ones
      const path = k.path ?? [k.S, k.at], l = driveLot(path, footprint, true)
      const clear = (!o.strict || path.every((p) => inRoom(p, footprint))) && path.slice(1).every((q, n) => buildings.every((b) => b.every((v, j) => segDist(path[n], q, v, b[(j + 1) % b.length]) >= 2 - 0.05)))
      if (clear && driveOk(l.poly, footprint, footprint, buildings, lotPolys, [k.S, k.at], CAPH) && commit(l, k.at)) {
        if (ext) { out.accesses.push({ kind: 'extension', at: k.S }); l.parking!.layout.extension = true } else { out.stubs++; l.parking!.layout.stub = true }
        served[ci] = true; addPath(l); c.forEach((i) => { addLines(aisleLines(lots[i])); order.push(lots[i]) })
        return true
      }
    }
    return false
  }

  // f: detour accesses (also run when a–e are skipped: lots served by aisle extensions alone still get R61.8f's check)
  const detours = (): void => {
    const kept = out.lots, ways = (): number[] => wayLengths([...kept, ...unionDrives(out.drives)].map((l) => wItem({ poly: l.poly, layout: lay(l)! })).concat(o.seed ? [{ poly: drivePoly(o.seed), lines: [o.seed], drive: true }] : []), reach, o.seed ? [o.seed[0]] : [], true) // touching items linked, as T34 measures (gap-fix 2026-10-26)
    let w = ways()
    // the lot whose way overshoots 2 l + 60 the most first, w recomputed after each (R61.8f as amended 2026-10-26: with the 4-access cap the nearest-first order of c spent the detours on small overshoots)
    const tried = new Set<LotOut>()
    for (let n = 0; n < kept.length && out.accesses.filter((a) => a.kind !== 'extension').length < 4; n++) { // extension accesses do not count (R61.8d); each lot is tried once
      let pick: { lot: LotOut; sw: { l: number; path: Pt[] }; over: number } | null = null
      for (const lot of [...order, ...kept.filter((l) => !order.includes(l))]) {
        const i = kept.indexOf(lot)
        if (tried.has(lot) || w[i] <= 60) continue
        const sw = swOf(lot)
        if (sw && w[i] > 2 * sw.l + 60 && (!pick || w[i] - 2 * sw.l > pick.over)) pick = { lot, sw, over: w[i] - 2 * sw.l }
      }
      if (!pick) break
      tried.add(pick.lot)
      const d = driveLot(pick.sw.path, footprint, true)
      if (commit(d, pick.sw.path[pick.sw.path.length - 1])) { out.accesses.push({ kind: 'detour', at: pick.sw.path[0] }); d.parking!.layout.paths = [d.parking!.layout.path!]; d.parking!.layout.pathKinds = ['detour']; w = ways() } // marked, so T34 can tell a detour from a drawn access
    }
  }

  // kept lots first: a stub of their own, then the network may join it
  if (o.strict) { comps.forEach((_, ci) => { if (!served[ci]) stubComp(ci, false, true) }); if (!o.seed && served.every(Boolean)) { out.lots = lots; detours(); out.lots = clearMouths(out.lots, out.drives); out.drives = unionDrives(out.drives); return out } }
  comps.forEach((_, ci) => { if (!served[ci]) stubComp(ci, true) })

  // b: an entry: perpendicular to the piece edge at the point (<= 15 degrees off the chord's normal), 6 m inside the buildable edge, out to the street edge
  const entryAt = (s: Side, f: number, want: (e: { l: LotOut; S: Pt; pin: Pt; ang: number }) => boolean): { l: LotOut; S: Pt; pin: Pt; ang: number } | null => {
    const [c0, c1] = s.chord, len = dist(c0, c1), u = unit(c0, c1), base = { x: sign * u.y, y: -sign * u.x }, p0 = f * len
    const pos = [p0]
    for (let k = 1; k <= 10; k++) pos.push(p0 + 4 * k, p0 - 4 * k)
    for (const t of pos) {
      if (t < 0.2 * len - 1e-9 || t > 0.8 * len + 1e-9) continue
      const P = along(c0, u, t)
      let near = { d: Infinity, e: [c0, c1] as [Pt, Pt] }
      for (let i = 0; i + 1 < s.pts.length; i++) { const r = onSeg(s.pts[i], s.pts[i + 1], P); if (r.d < near.d) near = { d: r.d, e: [s.pts[i], s.pts[i + 1]] } }
      const eu = unit(near.e[0], near.e[1]), en = { x: sign * eu.y, y: -sign * eu.x }
      const turn = Math.max(-MAX_BEND, Math.min(MAX_BEND, trig.atan2(base.x * en.y - base.y * en.x, base.x * en.x + base.y * en.y)))
      const out_ = { x: base.x * trig.cos(turn) - base.y * trig.sin(turn), y: base.x * trig.sin(turn) + base.y * trig.cos(turn) }
      const pin = along(P, out_, -WIDTH)
      if (!pointInRings(pin, [piece])) continue
      const S = rayHit(pin, out_, footprint)
      if (!S || !lineFree([S, pin])) continue
      const l = driveLot([S, pin], footprint, true)
      if (!driveOk(l.poly, footprint, footprint, buildings, lotPolys, [S, pin], CAPH)) continue
      const e = { l, S, pin, ang: trig.atan2(-out_.y, -out_.x) }
      if (want(e)) return e
    }
    return null
  }
  /** the first entry (the drawn point, then +-4k m, then the other sides) that passes `want`; none passes: the first valid one when `any` */
  const place = (pk: { side: Side; f: number }, want: (e: { l: LotOut; S: Pt; pin: Pt; ang: number }) => boolean, any: boolean) => {
    const order_ = [pk.side, ...streets.filter((x) => x !== pk.side).sort((x, y) => dist(y.chord[0], y.chord[1]) - dist(x.chord[0], x.chord[1]))]
    for (const w of any ? [want, () => true] : [want]) for (const s of order_) { const e = entryAt(s, s === pk.side ? pk.f : 0.5, w); if (e) return e }
    return null
  }
  const addEntry = (e: { l: LotOut; S: Pt; pin: Pt }): boolean => {
    if (!commit(e.l)) return false
    segs.push({ a: e.S, b: e.pin, entry: true }); out.accesses.push({ kind: 'drawn', at: e.S })
    return true
  }

  if (o.seed) { addLines([o.seed]); out.accesses.push({ kind: 'drawn', at: o.seed[0] }) }
  comps.forEach((c, ci) => { if (served[ci]) addLines(c.flatMap((i) => aisleLines(lots[i]))) })
  const pk0 = o.seed ? undefined : picks.shift(), first = pk0 ? place(pk0, (e) => { // the entry must let the nearest unserved lot join
    segs.push({ a: e.S, b: e.pin, entry: true })
    let best: { c: number; d: number } = { c: -1, d: Infinity }
    comps.forEach((c, ci) => { if (!served[ci]) for (const x of endsOf(c)) { const d = nearNet(x.p); if (d < best.d) best = { c: ci, d } } })
    const ok = best.c >= 0 && endsOf(comps[best.c]).some((x) => !!connect(x.p, x.ang, x.dir))
    segs.pop()
    return ok
  }, true) : null
  const firstOk = first ? addEntry(first) : false

  // c: spine and branches
  const failed = new Set<number>()
  let joins = 0
  /** ruling 2026-10-23 (no sliver joins): a lot that already touches a drive (0.05 m) is on the network, it gets no join */
  let entryUsed = false // visual wave B: the first entry is kept only when a lot or a join meets its inner end (a join may reach the extension's network instead)
  const absorb = (loose = false): void => comps.forEach((c, ci) => {
    // visual wave B: a touch counts where the drive meets an aisle's mouth (an aisle end on or in the drive), not where it runs past a row of stalls; `loose` (no join found): any touch
    const touch = (p: Pt[]) => c.some((i) => nearBox(boxes[i], boxOf(p), 0.05) && ringGap(lots[i].poly, p) <= 0.05 && (loose || aisleLines(lots[i]).some((ln) => [ln[0], ln[ln.length - 1]].some((e) => pointInRings(e, [p]) || distToPolyline(e, [...p, p[0]]) <= 0.5))))
    if (served[ci] || ![...out.drives.map((d) => d.poly), ...cutters].some(touch)) return
    if (first && touch(first.l.poly)) entryUsed = true
    served[ci] = true; joins++; failed.clear()
    for (const i of c) { addLines(aisleLines(lots[i])); order.push(lots[i]) }
  })
  for (let r = 0; r < comps.length * (comps.length + 1) && segs.length; r++) { // a failed lot is tried again after each join (the network grew): at most comps + 1 rounds per join
    absorb()
    let pick: { ci: number; es: Array<ReturnType<typeof endsOf>[number]> } | null = null, bd = Infinity
    for (let ci = 0; ci < comps.length; ci++) {
      if (served[ci] || failed.has(ci)) continue
      const es = endsOf(comps[ci]).map((e) => ({ e, d: nearNet(e.p) })).sort((x, y) => x.d - y.d)
      if (es.length && es[0].d < bd) { bd = es[0].d; pick = { ci, es: es.map((x) => x.e) } }
    }
    if (!pick) break
    // each end's join (its own search: the fewest bends first). Ruling 2026-10-26: among the ends whose join keeps every lot of the comp within R61.8f's cap (w <= 2 l + 60) the fewest bends win,
    // the shorter way breaks a tie; when no end keeps the cap, the fewest bends, then the shorter way
    const joinsOf = pick.es.flatMap((e) => { const l = connect(e.p, e.ang, e.dir); return l ? [{ l, i: e.i }] : [] })
    let best: { l: LotOut; i: number } | null = joinsOf[0] ?? null
    if (joinsOf.length > 1) {
      const mineLots = comps[pick.ci].map((i) => lots[i]), cap = mineLots.map((x) => { const sw = swOf(x); return sw ? 2 * sw.l + 60 : Infinity })
      const scored = joinsOf.map((j) => {
        const base = [...comps.flatMap((c, ci) => (served[ci] ? c.map((i) => lots[i]) : [])), ...out.drives].map((x) => wItem({ poly: x.poly, layout: lay(x)! })), mine = mineLots.map((x) => wItem({ poly: x.poly, layout: lay(x)! }))
        const w = wayLengths([...base, wItem({ poly: j.l.poly, layout: lay(j.l)! }), ...mine].concat(o.seed ? [{ poly: drivePoly(o.seed), lines: [o.seed], drive: true }] : []), reach, o.seed ? [o.seed[0]] : [], true).slice(base.length + 1, base.length + 1 + mine.length)
        return { j, legs: j.l.parking!.layout.path!.length, wc: Math.max(...w), keeps: w.every((x, k) => x <= Math.max(60, cap[k])), under: leavesUnder4(j.l.parking!.layout.path!, lots) }
      })
      // the cap first, then (ruling, fix round 1) a join that leaves no lot under 4 stalls, then the fewest bends, then the shorter way
      const pool0 = scored.some((x) => x.keeps) ? scored.filter((x) => x.keeps) : scored, pool = pool0.some((x) => !x.under) ? pool0.filter((x) => !x.under) : pool0
      best = pool.reduce((b, x) => (x.legs < b.legs || (x.legs === b.legs && x.wc < b.wc - 1e-6) ? x : b)).j
    }
    if (!best || !commit(best.l, best.l.parking!.layout.path![0], best.i)) { failed.add(pick.ci); continue }
    const joined = best.l, jp = joined.parking!.layout.path!
    if (first && dist(jp[jp.length - 1], first.pin) <= 0.05) entryUsed = true
    addPath(joined)
    served[pick.ci] = true; joins++; failed.clear()
    for (const i of comps[pick.ci]) { addLines(aisleLines(lots[i])); order.push(lots[i]) }
  }
  absorb(true) // a lot no join reached keeps a touch at its side (as before visual wave B) rather than a stub or a drop
  if (firstOk && !entryUsed) {                                      // the entry served nothing (no join meets it): no drive for it
    const l = first!.l
    // its own records only: an extension access may come first (R61.8d)
    out.drives.splice(out.drives.indexOf(l), 1); out.accesses.splice(out.accesses.findIndex((a) => a.kind === 'drawn' && a.at === first!.S), 1); segs.splice(segs.findIndex((x) => x.entry && x.a === first!.S), 1)
  }

  // e: stubs, else dropped
  const dropped = new Set<LotOut>()
  comps.forEach((c, ci) => { if (!served[ci]) absorb(true); if (!served[ci] && !stubComp(ci, false)) c.forEach((i) => { if (!keep.has(lots[i])) dropped.add(lots[i]) }) })
  out.dropped = lots.filter((l) => dropped.has(l)); out.lots = lots.filter((l) => !dropped.has(l))

  // further accesses join at the nearest aisle (a loop or a second dead end)
  if (segs.length) for (const pk of picks) {
    const e = place(pk, (x) => !!connect(x.pin, x.ang), false), l = e ? connect(e.pin, e.ang) : null
    if (!e || !l || !commit(e.l)) continue
    if (commit(l, l.parking!.layout.path![0])) { segs.push({ a: e.S, b: e.pin, entry: true }); addPath(l); out.accesses.push({ kind: 'drawn', at: e.S }) } else out.drives.pop()
  }

  detours()
  out.lots = clearMouths(out.lots, out.drives)
  out.drives = unionDrives(out.drives)
  return out
}

/**
 * visual wave B ruling (a drive that enters a lot ends on its aisle): no stall lies under a drive's mouth. The stalls a drive's full 6 m polygon (caps included) covers by > 0.5 m2
 * are cut from the lot's bays, so the drive opens onto the aisle; a lot is replaced by a copy, never changed in place.
 */
function clearMouths(lots: LotOut[], drives: LotOut[]): LotOut[] {
  // a path end inside a lot but off its aisle line (an entry's inner end 6 m inside the buildable edge) runs on along its last leg to the aisle line
  const pathsOf = (d: LotOut) => d.parking!.layout.paths ?? [d.parking!.layout.path!]
  for (const d of drives) {
    const L = d.parking!.layout, others = drives.filter((x) => x !== d).flatMap(pathsOf)
    L.paths = L.paths?.map((p) => cutAtLot(toAisle(p, lots), lots, others))
    if (L.path) L.path = L.paths?.[0] ?? cutAtLot(toAisle(L.path, lots), lots, others)
  }
  const polys = drives.flatMap((d) => d.parking!.layout.paths ?? [d.parking!.layout.path!]).map(drivePoly).filter((p) => p.length >= 3)
  return lots.map((lot) => {
    const L = lot.parking?.layout, bx = boxOf(lot.poly), near = polys.filter((p) => nearBox(boxOf(p), bx, 0))
    if (!L?.bays.length || !near.length) return lot
    const { bays, cut } = cutStalls(L, near)
    return cut ? { ...lot, parking: { ...lot.parking!, layout: { ...L, bays, stalls: L.stalls - cut } } } : lot
  })
}

/** the bays of `L` less every stall one of `near` covers by > 0.5 m2 (runs split round it), and how many stalls that cut */
function cutStalls(L: ParkingLayout, near: Pt[][]): { bays: Pt[][]; cut: number } {
  let cut = 0
  const bays = L.bays.flatMap((b) => {
    const [p0, p1, , p3] = b, k = Math.round(dist(p0, p1) / STEP), u = unit(p0, p1), w = { x: p3.x - p0.x, y: p3.y - p0.y }
    const run = (j0: number, j1: number): Pt[] => { const a = along(p0, u, j0 * STEP), c = along(p0, u, j1 * STEP); return [a, c, { x: c.x + w.x, y: c.y + w.y }, { x: a.x + w.x, y: a.y + w.y }] }
    const bb = boxOf(b), mine = near.filter((p) => nearBox(boxOf(p), bb, 0))
    const free = Array.from({ length: k }, (_, j) => mine.every((p) => areaOf(intersection([toRing(run(j, j + 1))], [toRing(p)])) <= 0.5))
    if (free.every(Boolean)) return [b]
    const out: Pt[][] = []
    for (let j = 0; j < k;) {
      if (!free[j]) { cut++; j++; continue }
      let e = j
      while (e < k && free[e]) e++
      out.push(run(j, e)); j = e
    }
    return out
  })
  return { bays, cut }
}
/** ruling (fix round 1): a join whose mouth cut would leave a lot of >= 4 stalls under 4 (the user's 2026-10-17 floor) */
const leavesUnder4 = (path: Pt[], lots: LotOut[]): boolean => {
  const d = drivePoly(path), bx = boxOf(d)
  return lots.some((l) => { const L = l.parking?.layout; return !!L?.bays.length && L.stalls >= 4 && nearBox(boxOf(l.poly), bx, 0) && L.stalls - cutStalls(L, [d]).cut < 4 })
}

/** `path` with an end that lies inside a lot (0.05 m off its ring), > 0.5 m off its aisle lines and off the `others` drive paths (no leg reached an aisle: toAisle) cut back to where its last leg enters the lot (S42 B7905: 1.4 m in, 1.1 m off the axis; the drive polygon is cut at the lot's ring anyway) */
export function cutAtLot(path: Pt[], lots: LotOut[], others: Pt[][]): Pt[] {
  const out = path.slice()
  for (const [e, n] of [[out.length - 1, out.length - 2], [0, 1]] as const) {
    const p = out[e], q = out[n]
    const lot = lots.find((l) => l.parking && pointInRings(p, [l.poly]) && distToPolyline(p, [...l.poly, l.poly[0]]) > 0.05 && linesOf({ layout: l.parking.layout }).every((a) => distToPolyline(p, a) > 0.5) && others.every((o) => distToPolyline(p, o) > 0.5))
    const hit = lot && clipSegmentToRing(q, p, lot.poly).at(-1)
    if (hit && dist(hit[0], q) > 0.01) out[e] = hit[0]
  }
  return out
}

/** `path` with each end that lies inside a lot (0.05 m off its ring) but > 0.5 m off its aisle lines moved along its leg's line onto the nearest aisle line it crosses (<= 8 m away) */
export function toAisle(path: Pt[], lots: LotOut[]): Pt[] {
  const out = path.slice()
  for (const [e, n] of [[out.length - 1, out.length - 2], [0, 1]] as const) {
    const p = out[e], q = out[n]
    for (const l of lots) {
      if (!l.parking || !pointInRings(p, [l.poly]) || distToPolyline(p, [...l.poly, l.poly[0]]) <= 0.05) continue
      const axes = linesOf({ layout: l.parking.layout })
      if (axes.some((a) => distToPolyline(p, a) <= 0.5)) break
      const u = unit(q, p), far = along(p, u, 8), back = along(p, u, -8)
      let best: Pt | null = null
      for (const a of axes) for (let k = 0; k + 1 < a.length; k++) for (const [s0, s1] of [[p, far], [p, back]] as const) {
        const t = segHit(s0, s1, a[k], a[k + 1])
        if (t !== null) { const x = along(s0, unit(s0, s1), t * 8); if (!best || dist(x, p) < dist(best, p)) best = x }
      }
      if (best) out[e] = best
      break
    }
  }
  return out
}
