import { difference, intersection, type MultiPolygon } from '../clip'
import { boxOf, ringArea, ringCentroid, type Pt } from '../geometry'
import type { Rng } from '../rng'
import type { ParkingLayout } from '../types'
import { boxRing, type FitBox } from './fitbox'
import { parkLot, type Bld, type LotOut } from './layout'
import { PARK, nearestEdge, type BoxEdge } from './parking'
import type { Side } from './setback'

/** R61: parking at the entrance. Each building has an entrance edge; its lot lies in front of it over the full front. */

const GAP = 1                       // lone lots sit 1 m off the facade (R61.3: <= 2 m)
const SINGLE = PARK.single          // 11 m: aisle 6 + bay 5
const DOUBLE = PARK.module          // 16 m: bay 5 + aisle 6 + bay 5
const STEP = PARK.stall             // 2.5 m: the stall grid, also the shortening step (R61.9)
const MIN_LEN = 10                  // a lot shorter than this is dropped (R61.9)
const NARROW = 24                   // an entrance side this short gets a double row (R61.5)
const CLEAR: [number, number] = [16, 22]
const MIN_OVERLAP = 10
const SIN5 = Math.sin((5 * Math.PI) / 180), COS5 = Math.cos((5 * Math.PI) / 180)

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
  const a = fp[i], b = fp[(i + 1) % fp.length], l = Math.hypot(b.x - a.x, b.y - a.y) || 1, s = ringArea(fp) >= 0 ? 1 : -1
  return { x: (s * (b.y - a.y)) / l, y: (-s * (b.x - a.x)) / l }
}
const facadeOf = (fp: Pt[], i: number): Facade => ({ a: fp[i], b: fp[(i + 1) % fp.length], n: outward(fp, i) })

/** R61.1: the edge whose outward normal points most at `access` (dot product with the unit vector from its midpoint); ties go to the longer edge */
export function entranceEdge(fp: Pt[], access: Pt): number {
  let best = 0, bd = -Infinity, bl = 0
  fp.forEach((a, i) => {
    const b = fp[(i + 1) % fp.length], m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, n = outward(fp, i), l = Math.hypot(access.x - m.x, access.y - m.y) || 1
    const d = (n.x * (access.x - m.x) + n.y * (access.y - m.y)) / l, len = Math.hypot(b.x - a.x, b.y - a.y)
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
const lenOf = (f: Facade): number => Math.hypot(f.b.x - f.a.x, f.b.y - f.a.y)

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

/** R61.3-R61.7 and R61.9: the lots of the fronted buildings; pairs first (nearest first), then lone buildings by footprint area, each lot shortened from its ends until it clears buildings, `obstacles`, earlier lots and the piece's edge */
export function frontLots(fs: Fronted[], pairs: Array<[number, number]>, piece: Pt[], sides: Side[], rng: Rng, obstacles: Pt[][] = []): LotOut[] {
  const out: LotOut[] = []
  const streets = sides.filter((s) => s.setback >= 7)
  const streetFor = (box: FitBox): BoxEdge => {
    const ring = boxRing(box), c = { x: ring.reduce((t, p) => t + p.x, 0) / 4, y: ring.reduce((t, p) => t + p.y, 0) / 4 }
    const side = streets.reduce<{ m: Pt; d: number } | null>((best, s) => {
      const m = { x: (s.chord[0].x + s.chord[1].x) / 2, y: (s.chord[0].y + s.chord[1].y) / 2 }, d = Math.hypot(m.x - c.x, m.y - c.y)
      return !best || d < best.d ? { m, d } : best
    }, null)
    const e = side ? nearestEdge(box, side.m) : 'back'
    return e === 'front' ? 'back' : e
  }
  /** centroid of the largest overlap (> 0.5 m2) with a building, obstacle, earlier lot or the outside of the piece */
  const hit = (ring: Pt[]): Pt | null => {
    let best = 0.5, at: Pt | null = null
    const bx = boxOf(ring), consider = (g: MultiPolygon) => { for (const pg of g) { const r = fromRing(pg[0]), a = Math.abs(ringArea(r)); if (a > best) { best = a; at = ringCentroid(r) } } }
    for (const o of [...fs.map((f) => f.b.footprint), ...obstacles, ...out.map((l) => l.poly)]) {
      const ob = boxOf(o)
      if (bx.x0 < ob.x1 && ob.x0 < bx.x1 && bx.y0 < ob.y1 && ob.y0 < bx.y1) consider(intersection([toRing(ring)], [toRing(o)]))
    }
    consider(difference([toRing(ring)], [toRing(piece)]))
    return at
  }
  /** R61.3: the longest whole number of stalls in [lo, hi], centred (or against the end `abut` names) */
  const fit = (lo: number, hi: number, abut?: 'lo' | 'hi'): [number, number] => {
    const l = Math.floor((hi - lo) / STEP + 1e-9) * STEP
    return abut === 'lo' ? [lo, lo + l] : abut === 'hi' ? [hi - l, hi] : [lo + (hi - lo - l) / 2, lo + (hi - lo + l) / 2]
  }
  /** one lot rectangle over [lo, hi] of the facade, `gap` m off it, `depth` deep (11: a single bay at the front, 16: a double row) */
  const place = (f: Facade, lo: number, hi: number, abut: 'lo' | 'hi' | undefined, gap: number, depth: number, serves: Bld[]): void => {
    let [t0, t1] = fit(lo, hi, abut)
    const u = axis(f), angle = Math.atan2(u.y, u.x)
    for (let k = 0; k < 100 && t1 - t0 >= MIN_LEN - 1e-9; k++) { // each pass cuts 2.5 m, the lot is at most a few hundred metres
      const box: FitBox = { origin: ptAt(f, t0, gap), angle, w: t1 - t0, d: depth }, h = hit(boxRing(box))
      if (h) { if ((t0 + t1) / 2 > tOf(f, h)) t0 += STEP; else t1 -= STEP; continue }
      const l = parkLot(box, 'front', streetFor(box), 'none', serves, rng, depth === SINGLE ? 'front' : false)
      if (l) out.push(l)
      return
    }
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
      const piece = (lo: number, hi: number) => hi > lo && place(f, lo, hi, e.abut === 'lo' && lo === e.lo ? 'lo' : e.abut === 'hi' && hi === e.hi ? 'hi' : undefined, gaps[k], SINGLE, [fr.b])
      for (const [c0, c1] of [...covered[k]].sort((p, q) => p[0] - q[0])) { piece(cur, Math.min(c0, e.hi)); cur = Math.max(cur, c1) }
      piece(cur, e.hi)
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
      cov[0][ka].push([m.lo, m.hi]); cov[1][kb].push([Math.min(t0, t1), Math.max(t0, t1)]); gap[0][ka] = g; gap[1][kb] = g
      place(fa, m.lo, m.hi, undefined, g, DOUBLE, [fs[i].b, fs[j].b])
    }))
    singles(fs[i], cov[0], gap[0]); singles(fs[j], cov[1], gap[1])
  }
  const lone = fs.map((_, i) => i).filter((i) => !done.has(i)).sort((p, q) => Math.abs(ringArea(fs[q].b.footprint)) - Math.abs(ringArea(fs[p].b.footprint)) || p - q)
  for (const i of lone) {
    const fr = fs[i]
    corner(fr)
    fr.facades.forEach((f, k) => { // R61.5: a short entrance side gets the double row
      const e = extent(fr, k), double = lenOf(f) <= NARROW
      place(f, e.lo, e.hi, e.abut, GAP, double ? DOUBLE : SINGLE, [fr.b])
    })
  }
  return out
}
