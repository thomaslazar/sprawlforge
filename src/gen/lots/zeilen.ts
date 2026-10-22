import { difference, intersection, type Geom } from '../clip'
import { ringArea, type Pt } from '../geometry'
import type { Rng } from '../rng'
import { boxRing, fitBox, subBox, type FitBox } from './fitbox'
import type { Bld, BlockCtx } from './layout'
import { ringGap } from './parking'
import { fitShape, lSlab, offsetSlab, placeBoxes } from './shapes'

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
interface Line { y: number; a: number; b: number }

/** R14's line pass (clipper snaps the band to 1 mm: a full-depth section may measure 2 mm short, so 2 cm slack, inside T4's 5 cm): lines from `ymin + need / 2 + 0..10 m`, 25-35 m apart, one run each (>= `need` m deep over the whole run) */
function lines(geom: Geom, piece: Pt[], ang: number, need: number, r: Rng): Line[] {
  const c = Math.cos(ang), s = Math.sin(ang), h = need / 2
  const toF = (p: Pt): Pt => ({ x: p.x * c + p.y * s, y: -p.x * s + p.y * c })
  const fromF = (x: number, y: number): Pt => ({ x: x * c - y * s, y: x * s + y * c })
  const F = piece.map(toF), ymin = Math.min(...F.map((p) => p.y)), ymax = Math.max(...F.map((p) => p.y))
  const out: Line[] = []
  for (let y = ymin + h + r.next() * 10; y + h <= ymax; y += r.int(25, 35)) {
    const band = intersection(geom, [ring([fromF(-1e5, y - h), fromF(1e5, y - h), fromF(1e5, y + h), fromF(-1e5, y + h)])])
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
        if (len(xs[i] + 1e-6) >= need - 0.02 && len(xs[i + 1] - 1e-6) >= need - 0.02) run = run ? [run[0], xs[i + 1]] : [xs[i], xs[i + 1]]
        else close()
      }
      close()
    }
    if (best) out.push({ y, a: (best as [number, number])[0], b: (best as [number, number])[1] })
  }
  return out
}

/** spec numbers: R51 corner / head inset, R50 offset shift (shapes.ts), R52 stairwell spacing, A24's minimum L, the A25 catalogue arm */
const STAIR_EVERY = 20 // R52
const INSET = 6, TOWER_CLEAR = 20, A24_MIN = 44
const FIT_NEED: Partial<Record<ZeilenVariant, [number, number]>> = { lpair: [100, 80], angled: [120, 60], parkTower: [100, 80] }

/**
 * R50 / R51. Draws, all on `ctx.rng.lots` unless noted, in order: (a variant failing its own fit test is laid `plain` before any draw) twist sign, twist size
 * (not `angled`: exactly 15 deg), `offset` shift sign, `angled` head end, first line offset, one spacing per further line; `shapes`: fitShape per A3 and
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
    const c = Math.cos(ang), s = Math.sin(ang)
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

  const chordAng = Math.atan2(chord[1].y - chord[0].y, chord[1].x - chord[0].x)
  const sign = r.chance(0.5) ? 1 : -1
  const ang = chordAng + (variant === 'across' ? Math.PI / 2 : 0) + sign * (variant === 'angled' ? rad(15) : r.next() * rad(15))
  const shift = variant === 'offset' ? (r.chance(0.5) ? 1 : -1) as 1 | -1 : 1
  const headStart = variant === 'angled' ? r.chance(0.5) : false
  const c = Math.cos(ang), s = Math.sin(ang), fromF = (x: number, y: number): Pt => ({ x: x * c - y * s, y: x * s + y * c })
  const a3 = (x0: number, y0: number, L: number) => ({ shape: 'A3', ...fitShape('A3', { origin: fromF(x0, y0), angle: ang, w: L, d: t }, sh) })

  let geom: Geom = [ring(piece)], head: Bld | null = null
  if (variant === 'angled') { // the head slab t x min(80, d - 12) along the fit box's y, 6 m in from the drawn end; rows keep 20 m past it
    const L = ev(Math.min(80, fit.d - 12)), x = headStart ? INSET : fit.w - INSET - t
    const q = (px: number, py: number) => world(fit, px, py)
    head = { shape: 'A3', footprint: [q(x, INSET), q(x + t, INSET), q(x + t, INSET + L), q(x, INSET + L)], details: [] }
    const k = headStart ? [-1e4, INSET + t + TOWER_CLEAR] : [fit.w - INSET - t - TOWER_CLEAR, 1e4]
    geom = difference(geom, [ring([q(k[0], -1e4), q(k[1], -1e4), q(k[1], 1e4), q(k[0], 1e4)])])
  }
  const ls = lines(geom, piece, ang, variant === 'offset' ? t + 3 : t, r)
  const cap = variant === 'angled' ? 60 : 80
  const add = (i: number, ln: Line, L: number, x0: number) => {
    if (L < 30) return
    slab(a3(x0, ln.y - t / 2, L), i)
  }
  const lenOf = (ln: Line) => Math.min(ev(ln.b - ln.a), clampEv(0.5 * (ln.b - ln.a), 40, 80))
  const usable = ls.filter((ln) => lenOf(ln) >= 30) // parkTower: the first and last line that carries a slab
  ls.forEach((ln, i) => {
    const k = out.length // slabs placed so far: staggered parity counts placed lines
    const run = ln.b - ln.a
    if (variant === 'staggered') { const L = Math.min(ev(run), clampEv(0.6 * run, 40, 80)); add(i, ln, L, k % 2 ? ln.b - L : ln.a) }
    else if (variant === 'parkTower') { if (ln === usable[0] || ln === usable[usable.length - 1]) { const L = lenOf(ln); add(i, ln, L, ln === usable[0] ? ln.a : ln.b - L) } else return }
    else {
      const L = ev(Math.min(cap, run)), x0 = ln.a + (run - L) / 2
      if (variant === 'offset' && L >= A24_MIN) { // R51 D: an A24 for L >= 44 m, the band's low edge at the slab's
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
  const a = fp[i], b = fp[(i + 1) % fp.length], L = Math.hypot(b.x - a.x, b.y - a.y)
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
