import { difference, intersection, type Geom } from '../clip'
import { ringArea, ringCentroid, type Pt } from '../geometry'
import { distToPolyline } from '../terrain/rivers'
import type { Rng } from '../rng'
import { boxRing, fitBox, subBox, type FitBox } from './fitbox'
import type { Bld, BlockCtx, LotOut } from './layout'
import { PARK, ringGap } from './parking'
import { CLEAR, MIN_OVERLAP, dist, entranceEdge, entranceFacades, pairFacing, rayHit, type Fronted } from './entrance'
import type { Side } from './setback'
import { fitShape, lSlab, offsetSlab, placeBoxes } from './shapes'
import * as trig from '../math'

/** R49: the zeilen variants (sheet A, B, D, F, G, H, I) with their weights */
export type ZeilenVariant = 'plain' | 'staggered' | 'offset' | 'lpair' | 'angled' | 'parkTower' | 'across'
export const ZEILEN_VARIANTS: ReadonlyArray<readonly [ZeilenVariant, number]> = [['plain', 15], ['staggered', 20], ['offset', 15], ['lpair', 15], ['angled', 15], ['parkTower', 10], ['across', 10]]

/** R49 + R50: the block's variant, then its slab depth, both on the fabric stream; `allowed` spreads the weights over that subset (tests) */
export function drawZeilen(rng: Rng, allowed?: ZeilenVariant[]): { variant: ZeilenVariant; t: 11 | 12 | 13 } {
  const variant = rng.weighted(allowed ? ZEILEN_VARIANTS.filter(([v]) => allowed.includes(v)) : ZEILEN_VARIANTS)
  return { variant, t: rng.pick([11, 12, 13] as const) }
}

/** `b` with its box in the slab frame (x along the lines, y across); `line` = index of its R14 line in y order over every line of the block (a dropped line keeps its index), frame slabs only */
export interface Slab { b: Bld; line?: number; x0: number; x1: number; y0: number; y1: number }
export interface Zeilen { variant: ZeilenVariant; t: number; ang: number; slabs: Slab[] }

const ring = (p: Pt[]) => p.map((q) => [q.x, q.y] as [number, number])
const unring = (r: [number, number][]): Pt[] => r.slice(0, -1).map(([x, y]) => ({ x, y }))
const ev = (x: number) => 2 * Math.floor(x / 2) // the 2 m grid, rounded down
const clampEv = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, 2 * Math.round(x / 2)))
const rad = (deg: number) => (deg * Math.PI) / 180

/** a line of the estate: its centre y and its longest x-run where a band of full depth fits (all in the slab frame) */
interface Line { y: number; a: number; b: number; /** the gap before this line is front-to-front (R50) */ ff: boolean }

/**
 * R14's line pass (clipper snaps the band to 1 mm: a full-depth section may measure 2 mm short, so 2 cm slack, inside T4's 5 cm): lines from `ymin + need / 2 + 0..10 m`, one run each (>= `need` m deep over the whole run).
 * R50 (amended 2026-10-23): the gaps alternate, front-to-front 16-22 m clear (a shared lot, R61.1) and back-to-back 10-14 m clear, the first gap's kind by chance 0.5; centre spacing = slab depth `t` + gap.
 * Fix round 1: an end slab that does not pair takes its row in the margin to the block edge; where no row fits there, the other alternation is laid, else front-to-front first with the gap before
 * the last slab flipped to front-to-front (re-spaced) until it pairs; a two-slab block always pairs.
 * Draws: the first line's offset, the first gap's kind, then one per gap (where R14 drew its 25-35 m spacing; every pattern tried reads the same draws, so the count drawn is the most gaps
 * any pattern tried laid: deterministic, but more patterns tried consume more draws before the variant's later ones).
 */
function lines(geom: Geom, piece: Pt[], ang: number, need: number, t: number, r: Rng): Line[] {
  const c = trig.cos(ang), s = trig.sin(ang), h = need / 2
  const toF = (p: Pt): Pt => ({ x: p.x * c + p.y * s, y: -p.x * s + p.y * c })
  const fromF = (x: number, y: number): Pt => ({ x: x * c - y * s, y: x * s + y * c })
  const F = piece.map(toF), ymin = Math.min(...F.map((p) => p.y)), ymax = Math.max(...F.map((p) => p.y))
  /** the longest x-run where a band `depth` deep centred on `y` lies in the piece */
  const runAt = (y: number, depth: number): [number, number] | null => {
    const band = intersection(geom, [ring([fromF(-1e5, y - depth / 2), fromF(1e5, y - depth / 2), fromF(1e5, y + depth / 2), fromF(-1e5, y + depth / 2)])])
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
      const lo = Math.floor(Math.min(...P.map((p) => p.x))), hi = Math.ceil(Math.max(...P.map((p) => p.x)))
      const xs = [...new Set([...P.map((p) => p.x), ...Array.from({ length: hi - lo + 1 }, (_, k) => lo + k)])].sort((a, b) => a - b)
      let run: [number, number] | null = null
      const close = () => { if (run && (!best || run[1] - run[0] > best[1] - best[0])) best = run; run = null }
      for (let i = 0; i + 1 < xs.length; i++) {
        if (xs[i + 1] - xs[i] < 1e-6) continue
        if (len(xs[i] + 1e-6) >= depth - 0.002 && len(xs[i + 1] - 1e-6) >= depth - 0.002) run = run ? [run[0], xs[i + 1]] : [xs[i], xs[i + 1]]
        else close()
      }
      close()
    }
    return best
  }
  const y0 = ymin + h + r.next() * 10, pref = r.chance(0.5), us: number[] = []
  const u = (k: number): number => { while (us.length <= k) us.push(r.next()); return us[k] } // one draw per gap, shared by every kind pattern tried
  /** the lines for a gap pattern (`front(k)`: gap k front-to-front); a line carries a slab when its run is >= 30 m */
  const stepsFor = (front: (k: number) => boolean) => {
    const steps: Array<{ y: number; run: [number, number] | null }> = []
    for (let y = y0, k = 0; y + h <= ymax && k < 100; y += t + (front(k) ? 16 + 6 * u(k) : 10 + 4 * u(k)), k++) steps.push({ y, run: runAt(y, need) }) // ponytail: 100 lines bound the loop; a block is a few hundred metres
    return steps
  }
  const slab = (x: { run: [number, number] | null }) => !!x.run && x.run[1] - x.run[0] >= 30
  /** a single row (1 + 11 m) fits between the line's band and the block edge on side `dir` (-1 below, +1 above) over the whole run (wherever the variant puts the slab on it) */
  const rowFits = (x: { y: number; run: [number, number] | null }, dir: number): boolean => {
    const [a, b] = x.run!, row = runAt(x.y + dir * (h + ROW / 2), ROW)
    return !!row && row[0] <= a + 0.5 && row[1] >= b - 0.5
  }
  /** every end slab either pairs across a front-to-front gap or has its row in the margin; a two-slab block pairs */
  const ok = (steps: ReturnType<typeof stepsFor>, front: (k: number) => boolean): boolean => {
    const idx = steps.map((x, k) => (slab(x) ? k : -1)).filter((k) => k >= 0)
    if (!idx.length) return true
    const i0 = idx[0], i1 = idx[idx.length - 1], paired = (k: number) => front(k) && slab(steps[k]) && !!steps[k + 1] && slab(steps[k + 1])
    if (idx.length === 1) return rowFits(steps[i0], -1) || rowFits(steps[i0], 1) // a lone slab: its row in either margin
    if (idx.length === 2 && !(i1 === i0 + 1 && front(i0))) return false
    return (paired(i0) || rowFits(steps[i0], -1)) && (paired(i1 - 1) || rowFits(steps[i1], 1))
  }
  // R50 (amended 2026-10-23, fix round 1): the drawn alternation, else the other one; else front-to-front first and every end gap that leaves its slab without a row flipped to front-to-front (re-spaced)
  const alt = (first: boolean) => (k: number) => (k % 2 === 0) === first
  let front = alt(pref), steps = stepsFor(front)
  if (!ok(steps, front)) {
    const other = alt(!pref), s2 = stepsFor(other)
    if (ok(s2, other)) { front = other; steps = s2 }
    else {
      // the alternation in phase with the first slab (its gap front-to-front), then the gap before the last slab flipped to front-to-front where it does not pair
      const flip = new Set<number>()
      let phase = 0
      front = (k) => flip.has(k) || (k - phase) % 2 === 0
      steps = stepsFor(front)
      for (let n = 0; n < 8 && !ok(steps, front); n++) { // 8 passes bound it
        const idx = steps.map((x, k) => (slab(x) ? k : -1)).filter((k) => k >= 0), i0 = idx[0], i1 = idx[idx.length - 1]
        if (idx.length < 2) break
        if (!front(i0)) phase = i0
        else if (!front(i1 - 1)) flip.add(i1 - 1)
        else break
        steps = stepsFor(front)
      }
    }
  }
  return steps.flatMap((x, k) => (x.run ? [{ y: x.y, a: x.run[0], b: x.run[1], ff: k > 0 && front(k - 1) }] : []))
}

/** spec numbers: R51 corner / head inset, R50 offset shift (shapes.ts), R52 stairwell spacing, A24's minimum L, the A25 catalogue arm */
const STAIR_EVERY = 20 // R52
const INSET = 6, TOWER_CLEAR = 20, A24_MIN = 44
const FACING = 3 // T26: a lot this close in front of a slab's entrance side serves it
const ROW = 12   // a single row and its 1 m gap (R61.3 / PARK.single + 1)
const FIT_NEED: Partial<Record<ZeilenVariant, [number, number]>> = { lpair: [100, 80], angled: [120, 60], parkTower: [100, 80] }

/**
 * R50 / R51. Draws, all on `ctx.rng.lots` unless noted, in order: (a variant failing its own fit test is laid `plain` before any draw) twist sign, twist size
 * (not `angled`: exactly 15 deg), `offset` shift sign, `angled` head end, first line offset, the first gap's kind (chance 0.5), one gap per further line (R50: front-to-front 16-22 m, back-to-back 10-14 m, alternating); `shapes`: fitShape per A3 and
 * the A11 tower; `parkTower` then the tower's placeBoxes draws (a miss lays `plain` on the streams as they stand). `lpair` draws nothing.
 */
export function layZeilen(piece: Pt[], chord: [Pt, Pt], ctx: BlockCtx, v: { variant: ZeilenVariant; t: number }): Zeilen {
  const fit = fitBox(piece, chord), need = FIT_NEED[v.variant]
  const variant = need && !(fit.w >= need[0] && fit.d >= need[1]) ? 'plain' : v.variant
  return lay(piece, chord, fit, ctx, variant, v.t) ?? lay(piece, chord, fit, ctx, 'plain', v.t)!
}

function lay(piece: Pt[], chord: [Pt, Pt], fit: FitBox, ctx: BlockCtx, variant: ZeilenVariant, t: number): Zeilen | null {
  const r = ctx.rng.lots, sh = ctx.rng.shapes
  const out: Slab[] = []
  const done = (ang: number): Zeilen => {
    const c = trig.cos(ang), s = trig.sin(ang)
    for (const sl of out) { // the slab frame box of every footprint
      const xs = sl.b.footprint.map((p) => p.x * c + p.y * s), ys = sl.b.footprint.map((p) => -p.x * s + p.y * c)
      sl.x0 = Math.min(...xs); sl.x1 = Math.max(...xs); sl.y0 = Math.min(...ys); sl.y1 = Math.max(...ys)
    }
    return { variant, t, ang, slabs: out }
  }
  const slab = (b: Bld, line?: number) => out.push({ b, ...(line === undefined ? {} : { line }), x0: 0, x1: 0, y0: 0, y1: 0 })
  const world = (f: FitBox, x: number, y: number): Pt => subBox(f, x, y, 0, 0).origin

  if (variant === 'lpair') { // R51 F: two A25 in opposite fit-box corners, 6 m in; b is capped at 80 (R50 lengths)
    const b = Math.min(80, ev(0.6 * fit.w)), l = ev(Math.min(50, 0.6 * fit.d)), L = lSlab(b, l, t)
    slab({ shape: 'A25', footprint: L.map((p) => world(fit, INSET + p.x, INSET + p.y)), details: [] })
    slab({ shape: 'A25', footprint: L.map((p) => world(fit, fit.w - INSET - p.x, fit.d - INSET - p.y)), details: [] }) // turned 180 degrees
    return done(fit.angle)
  }

  const chordAng = trig.atan2(chord[1].y - chord[0].y, chord[1].x - chord[0].x)
  const sign = r.chance(0.5) ? 1 : -1
  const ang = chordAng + (variant === 'across' ? Math.PI / 2 : 0) + sign * (variant === 'angled' ? rad(15) : r.next() * rad(15))
  const shift = variant === 'offset' ? (r.chance(0.5) ? 1 : -1) as 1 | -1 : 1
  const headStart = variant === 'angled' ? r.chance(0.5) : false
  const c = trig.cos(ang), s = trig.sin(ang), fromF = (x: number, y: number): Pt => ({ x: x * c - y * s, y: x * s + y * c })
  const a3 = (x0: number, y0: number, L: number) => ({ shape: 'A3', ...fitShape('A3', { origin: fromF(x0, y0), angle: ang, w: L, d: t }, sh) })

  let geom: Geom = [ring(piece)], head: Bld | null = null
  if (variant === 'angled') { // the head slab t x min(80, d - 12) along the fit box's y, 6 m in from the drawn end; rows keep 20 m past it
    const L = ev(Math.min(80, fit.d - 12)), x = headStart ? INSET : fit.w - INSET - t
    const q = (px: number, py: number) => world(fit, px, py)
    head = { shape: 'A3', footprint: [q(x, INSET), q(x + t, INSET), q(x + t, INSET + L), q(x, INSET + L)], details: [] }
    const k = headStart ? [-1e4, INSET + t + TOWER_CLEAR] : [fit.w - INSET - t - TOWER_CLEAR, 1e4]
    geom = difference(geom, [ring([q(k[0], -1e4), q(k[1], -1e4), q(k[1], 1e4), q(k[0], 1e4)])])
  }
  const ls = lines(geom, piece, ang, variant === 'offset' ? t + 3 : t, t, r)
  const cap = variant === 'angled' ? 60 : 80
  const add = (i: number, ln: Line, L: number, x0: number) => {
    if (L < 30) return
    slab(a3(x0, ln.y - t / 2, L), i)
  }
  const lenOf = (ln: Line) => Math.min(ev(ln.b - ln.a), clampEv(0.5 * (ln.b - ln.a), 40, 80))
  let prev: { line: number; x0: number; L: number } | undefined // offset: the last A24 laid
  const usable = ls.filter((ln) => lenOf(ln) >= 30) // parkTower: the first and last line that carries a slab
  ls.forEach((ln, i) => {
    const k = out.length // slabs placed so far: staggered parity counts placed lines
    const run = ln.b - ln.a
    if (variant === 'staggered') { const L = Math.min(ev(run), clampEv(0.6 * run, 40, 80)); add(i, ln, L, k % 2 ? ln.b - L : ln.a) }
    else if (variant === 'parkTower') { if (ln === usable[0] || ln === usable[usable.length - 1]) { const L = lenOf(ln); add(i, ln, L, ln === usable[0] ? ln.a : ln.b - L) } else return }
    else {
      let L = ev(Math.min(cap, run)), x0 = ln.a + (run - L) / 2
      // R51 D: a slab across a front-to-front gap takes the previous A24's segments when they fit its run, so the two of an R61 pair keep an equal gap at every segment
      if (variant === 'offset' && ln.ff && prev && prev.line === i - 1 && prev.x0 >= ln.a - 1e-9 && prev.x0 + prev.L <= ln.b + 1e-9) { L = prev.L; x0 = prev.x0 }
      prev = undefined
      if (variant === 'offset' && L >= A24_MIN) { // R51 D: an A24 for L >= 44 m, the band's low edge at the slab's
        prev = { line: i, x0, L }
        const n = L < 60 ? 2 : 3
        slab({ shape: 'A24', footprint: offsetSlab(L, t, n, shift).map((p) => fromF(x0 + p.x, ln.y - (t + 3) / 2 + p.y)), details: [] }, i)
      } else if (variant === 'offset') { if (L >= 30) slab({ shape: 'A3', ...fitShape('A3', { origin: fromF(x0, ln.y - (t + 3) / 2), angle: ang, w: L, d: t }, sh) }, i) }
      else add(i, ln, L, x0)
    }
  })
  if (head) slab(head)
  if (variant === 'parkTower') {
    if (out.length < 2) return null
    const placed = out.map((x) => x.b.footprint)
    const base = [{ x: 0, y: 0 }, { x: fit.w, y: 0 }, { x: fit.w, y: fit.d }, { x: 0, y: fit.d }]
    const [bx] = placeBoxes(base, 1, () => [20, 20], 6, 6, r, (x, y, w, d) => { const q = boxRing(subBox(fit, x, y, w, d)); return placed.every((p) => ringGap(q, p) >= TOWER_CLEAR) })
    if (!bx) return null
    slab({ shape: 'A11', ...fitShape('A11', subBox(fit, bx[0], bx[1], 20, 20), sh) })
  }
  return out.length || variant === 'plain' ? done(ang) : null
}

/** a 3 x 2 stairwell ring per 20 m of the edge, or a 4 x 1.5 balcony ring per whole 4 m, inside edge `i` of `fp` (stairs centred at L / n spacing, balconies centred as a row) */
function strip(fp: Pt[], i: number, kind: 'stair' | 'balcony'): Pt[][] {
  const ccwSign = ringArea(fp) >= 0 ? 1 : -1
  const a = fp[i], b = fp[(i + 1) % fp.length], L = dist(a, b)
  const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L }, n = { x: -ccwSign * u.y, y: ccwSign * u.x }
  const [w, d] = kind === 'stair' ? [3, 2] : [4, 1.5], m = kind === 'stair' ? Math.floor(L / STAIR_EVERY) : Math.floor(L / 4)
  const at = (s: number, e: number): Pt => ({ x: a.x + u.x * s + n.x * e, y: a.y + u.y * s + n.y * e })
  return Array.from({ length: m }, (_, k) => {
    const s0 = kind === 'stair' ? ((k + 0.5) * L) / m - w / 2 : (L - 4 * m) / 2 + 4 * k
    const r = [at(s0, 0), at(s0 + w, 0), at(s0 + w, d), at(s0, d)]
    return ccwSign > 0 ? r : r.reverse()
  })
}

/**
 * R52: stairwell rings inside the entrance edge `entrance` (edge i -> i + 1 of `fp`), balcony rings inside the opposite long side. A24 (canonical ring: bottom edge of segment k
 * is edge 2k, its top edge 4n - 2 - 2k; `entrance` picks the side): per segment. A25 (canonical ring, bar edges 0 outer / 2 inner, wing edges 5 outer / 3 inner):
 * entrance 2 or 3 puts the stairwells on the inner sides and the balconies outside, any other entrance the other way round.
 */
export function slabDetails(fp: Pt[], shape: 'A3' | 'A24' | 'A25', entrance: number): Pt[][] {
  const pair = (stairs: number[], balconies: number[]) => [...stairs.flatMap((i) => strip(fp, i, 'stair')), ...balconies.flatMap((i) => strip(fp, i, 'balcony'))]
  if (shape === 'A3') return pair([entrance], [(entrance + 2) % 4]) // the A3 path: a 4-vertex rectangle, the opposite long side is two edges on
  if (shape === 'A25') return entrance === 2 || entrance === 3 ? pair([2, 3], [0, 5]) : pair([0, 5], [2, 3])
  const n = fp.length / 4, bottom = entrance < 2 * n, own = (k: number) => (bottom ? 2 * k : 4 * n - 2 - 2 * k), other = (k: number) => (bottom ? 4 * n - 2 - 2 * k : 2 * k)
  const ks = Array.from({ length: n }, (_, k) => k)
  return pair(ks.map(own), ks.map(other))
}

/**
 * R61.1 / R61.2 for a zeilen estate; sets every `b.entrance` (A3 / A24 / A25 slabs, the A11 tower) and returns the buildings that get a lot, in slab order, with the pairs (indices into `fronts`).
 * Frame slabs on consecutive R14 lines pair 1+2, 3+4, ... or 2+3, 4+5, ... (the grouping with more kept pairs, a tie the first): a pair is kept when every facing facade pair is 16-22 m
 * clear the same at every segment of two stepped slabs, which must face segment for segment, and the overlap along x is >= 10 m; the lower line enters on +y, the upper on -y. Any other slab (off-frame head slab, a frame slab left lone) takes the long side with more clear
 * room in front of it (the least of the rays from both facade ends and the midpoint), and no front (no lot) when that is under 11 m. A25 enter on the inner legs; two of them pair by `pairFacing`. The tower enters toward the midpoint of the nearest street-side chord.
 * ponytail: an off-frame A3 (the `angled` head slab) never pairs: its long sides face along the rows, no frame slab's facade is parallel to them. No rng.
 */
export function zeilenFronts(z: Zeilen, piece: Pt[], sides: Side[]): { fronts: Fronted[]; pairs: Array<[number, number]> } {
  const c = trig.cos(z.ang), s = trig.sin(z.ang), up: Pt = { x: -s, y: c }, down: Pt = { x: s, y: -c }
  const toward = (b: Bld, d: Pt) => entranceEdge(b.footprint, { x: b.footprint[0].x + d.x * 1e5, y: b.footprint[0].y + d.y * 1e5 })
  /** the facades `b` would enter toward `d`; `set` also stores the entrance (scoring a pairing must not) */
  const face = (b: Bld, d: Pt, set = false) => { const e = toward(b, d); if (set) b.entrance = e; return { ...entranceFacades({ ...b, entrance: e }), b } }
  const fx = (p: Pt) => p.x * c + p.y * s, fy = (p: Pt) => -p.x * s + p.y * c
  const slabs = z.slabs, byLine = new Map(slabs.flatMap((x, i) => (x.line !== undefined && x.b.shape !== 'A11' ? [[x.line, i] as const] : [])))
  const kept = (lo: number, hi: number): boolean => {
    const a = face(slabs[lo].b, up), b = face(slabs[hi].b, down) // lo: the lower line, enters +y
    let tot = 0, gap: number | undefined
    const met = new Set<unknown>()
    for (const fa of a.facades) for (const fb of b.facades) {
      const ov = Math.min(Math.max(fx(fa.a), fx(fa.b)), Math.max(fx(fb.a), fx(fb.b))) - Math.max(Math.min(fx(fa.a), fx(fa.b)), Math.min(fx(fb.a), fx(fb.b)))
      if (ov <= 0.5) continue
      const clear = fy(fb.a) - fy(fa.a)
      if (clear < CLEAR[0] - 1e-9 || clear > CLEAR[1] + 1e-9) return false
      if (gap !== undefined && Math.abs(clear - gap) > 0.01) return false // stepped slabs of a pair keep an equal gap at every segment (R51 D)
      gap = clear; tot += ov; met.add(fa); met.add(fb)
    }
    if (a.facades.length > 1 && b.facades.length > 1 && met.size < a.facades.length + b.facades.length) return false // two stepped slabs pair segment for segment
    return tot >= MIN_OVERLAP - 1e-9
  }
  const keptBy = (par: number) => [...byLine.keys()].filter((k) => k % 2 === par && byLine.has(k + 1) && kept(byLine.get(k)!, byLine.get(k + 1)!))
  const g0 = keptBy(0), g1 = keptBy(1), pairLines = g1.length > g0.length ? g1 : g0
  const mate = new Map<number, number>()
  for (const k of pairLines) { mate.set(byLine.get(k)!, byLine.get(k + 1)!); mate.set(byLine.get(k + 1)!, byLine.get(k)!) }
  const fronted = new Map<number, Fronted>(), done = (i: number, f: Fronted) => void fronted.set(i, f)
  const streets = sides.filter((x) => x.setback >= 7), cand = streets.length ? streets : sides
  const others = (i: number) => [piece, ...slabs.filter((_, j) => j !== i).map((x) => x.b.footprint)]
  slabs.forEach((sl, i) => {
    const b = sl.b
    if (b.shape === 'A25') { b.entrance = 2; done(i, entranceFacades(b)); return }
    if (b.shape === 'A11') {
      const m = ringCentroid(b.footprint), chord = cand.map((x) => x.chord).reduce((p, q) => (distToPolyline(m, [...q]) < distToPolyline(m, [...p]) ? q : p))
      b.entrance = entranceEdge(b.footprint, { x: (chord[0].x + chord[1].x) / 2, y: (chord[0].y + chord[1].y) / 2 }); done(i, entranceFacades(b)); return
    }
    const m = mate.get(i)
    if (m !== undefined) { done(i, face(b, (sl.line ?? 0) < (slabs[m].line ?? 0) ? up : down, true)); return }
    // lone: the side with more room (the +y side on a tie); room = the least of the rays from 4 m in from both ends and the midpoint of every facade (each segment of an A24).
    // No front faces a back-to-back gap (R50, fix round 1): a side where another slab stands closer than the 16 m pair clear has no room
    // (the end rays start 4 m in from the facade's ends: a slab whose corner touches a slanted piece edge loses only its row's end to R61.9)
    const room = (d: Pt) => Math.min(...face(b, d).facades.flatMap((f) => {
      const L = dist(f.a, f.b), q = Math.min(4, L / 2) / (L || 1), at = (k: number): Pt => ({ x: f.a.x + (f.b.x - f.a.x) * k, y: f.a.y + (f.b.y - f.a.y) * k })
      return [at(q), at(0.5), at(1 - q)].flatMap((p) => others(i).map((r, k) => { const h = rayHit(p, f.n, r), l = h ? dist(h, p) : Infinity; return k > 0 && l < CLEAR[0] - 0.05 ? 0 : l }))
    }))
    const ru = room(up), rd = room(down), f = face(b, rd > ru ? down : up, true)
    if (Math.max(ru, rd) >= PARK.single) done(i, f)
  })
  const ids = [...fronted.keys()].sort((p, q) => p - q), at = new Map(ids.map((i, k) => [i, k]))
  const fronts = ids.map((i) => fronted.get(i)!), pairs: Array<[number, number]> = []
  for (const k of pairLines) pairs.push([at.get(byLine.get(k)!)!, at.get(byLine.get(k + 1)!)!])
  const off = ids.filter((i) => slabs[i].b.shape === 'A25')
  for (const [p, q] of pairFacing(off.map((i) => fronted.get(i)!))) pairs.push([at.get(off[p])!, at.get(off[q])!])
  return { fronts, pairs }
}

/**
 * T26 (amended 2026-10-23, user: "underground for all or none at all"): a slab with no lot of its own whose entrance front faces a lot of the block within 3 m (the lot lies in its gap,
 * over >= 10 m of the front) is served by that lot (`serves` gains it); true when every slab of `bs` is served then, else the block parks all underground (the caller drops its lots and drives).
 */
export function serveFacing(fronts: Fronted[], bs: Bld[], lots: LotOut[]): boolean {
  const served = (b: Bld) => lots.some((l) => l.parking?.serves.includes(b))
  for (const fr of fronts) {
    if (served(fr.b)) continue
    const l = lots.find((x) => x.parking && fr.facades.some((f) => {
      const L = dist(f.a, f.b), u = { x: (f.b.x - f.a.x) / L, y: (f.b.y - f.a.y) / L }, s = x.poly.map((p) => (p.x - f.a.x) * f.n.x + (p.y - f.a.y) * f.n.y), t = x.poly.map((p) => (p.x - f.a.x) * u.x + (p.y - f.a.y) * u.y)
      return Math.min(...s) >= -0.05 && Math.min(...s) <= FACING + 0.05 && Math.min(L, Math.max(...t)) - Math.max(0, Math.min(...t)) >= MIN_OVERLAP - 1e-9
    }))
    if (l) l.parking!.serves.push(fr.b)
  }
  return bs.every(served)
}
