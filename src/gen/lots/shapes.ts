import type { Pt } from '../geometry'
import { pointInRings, ringArea, segmentsIntersect } from '../geometry'
import type { Rng } from '../rng'
import type { BlockStyle } from '../types'
import type { FitBox } from './fitbox'
import * as trig from '../math'

export type SheetZone = 'residential' | 'mixed' | 'commerce' | 'corp' | 'industrial' | 'fringe'
export type DensityClass = 'sparse' | 'dense' | 'packed'
export interface ShapeDef { aspect: [number, number] | null; minW: number; minD: number; minArea?: number; zones: SheetZone[] | 'any'; density: DensityClass[] | 'any'; rarity: 1 | 0.35 | 0.08 }

const C = 1, U = 0.35, R = 0.08
const def = (aspect: [number, number] | null, minW: number, minD: number, zones: SheetZone[] | 'any', density: DensityClass[] | 'any', rarity: 1 | 0.35 | 0.08, minArea?: number): ShapeDef =>
  ({ aspect, minW, minD, zones, density, rarity, ...(minArea ? { minArea } : {}) })
const RES: SheetZone = 'residential', MIX: SheetZone = 'mixed', COM: SheetZone = 'commerce', CORP: SheetZone = 'corp', IND: SheetZone = 'industrial'

/** §3.6 table */
export const SHAPES: Record<string, ShapeDef> = {
  A1: def([0.5, 2], 6, 10, 'any', 'any', C),
  A2: def([0.85, 1.15], 10, 10, 'any', 'any', C),
  A3: def([0.15, 0.4], 30, 10, [RES, MIX, COM, CORP, IND], ['dense', 'packed'], U),
  A4: def([0.7, 1.4], 20, 20, [RES, MIX, COM], ['dense'], C),
  A5: def([0.6, 1.2], 26, 22, [RES, MIX, CORP], ['dense'], C),
  A6: def([0.6, 1.2], 24, 20, [COM, CORP], ['dense'], U),
  A7: def([0.6, 1.2], 30, 24, [RES, COM], ['dense'], U),
  A8: def([0.4, 0.8], 40, 20, [RES, MIX], ['dense'], U),
  A9: def([0.6, 1.2], 36, 36, [MIX, COM], ['dense', 'packed'], C),
  A10: def([0.7, 1.2], 30, 28, [RES, MIX], ['dense'], U),
  A11: def([0.85, 1.15], 18, 18, [CORP, COM], ['dense', 'packed'], C),
  A12: def([1, 1], 16, 16, [CORP, COM], ['packed'], R),
  A13: def([0.55, 0.75], 24, 16, [CORP], ['packed'], R),
  A14: def([0.85, 1.15], 30, 30, [CORP, COM], ['dense', 'packed'], R),
  A15: def(null, 0, 0, [MIX, COM], ['dense', 'packed'], U, 150),
  A16: def(null, 0, 0, [COM, CORP, MIX], ['packed'], R, 1500),
  A17: def([0.5, 1], 24, 18, [COM, MIX], ['dense', 'packed'], R),
  A18: def([0.4, 2.5], 24, 24, [IND], ['sparse', 'dense'], C),
  A19: def([0.5, 2], 40, 40, [COM, CORP], ['packed'], U),
  A20: def([0.6, 1.6], 18, 18, [RES, MIX, COM], ['dense'], C),
  A21: def([0.45, 0.75], 30, 18, [CORP, COM], ['dense', 'packed'], R),
  A22: def([0.25, 0.45], 50, 18, [CORP], ['packed'], R),
  A23: def([0.6, 0.9], 30, 24, [COM, CORP], ['dense', 'packed'], R),
  A24: def(null, 44, 14, [], 'any', R), // offset slab (zeilen `offset`): laid by layZeilen, never chosen (R50)
  A25: def(null, 30, 24, [], 'any', R), // slab L (zeilen `lpair`): laid by layZeilen, never chosen (R50)
  B1: def(null, 8, 8, [MIX, COM, CORP], ['dense', 'packed'], C), // block mass (blockfill): the piece's outline between party walls
  B1T: def(null, 8, 8, [COM, CORP], ['packed'], C), // a block mass carrying towers (rendered as towers)
}

/** display names (spec §3.6/§3.7); ids missing here (hive, F*) show as the bare id */
export const SHAPE_NAMES: Record<string, string> = {
  A1: 'rectangle', A2: 'square', A3: 'long slab', A4: 'L', A5: 'U', A6: 'T', A7: 'H', A8: 'comb / E', A9: 'courtyard ring',
  A10: 'open courtyard C', A11: 'point tower', A12: 'round tower', A13: 'oval tower', A14: 'cross / plus', A15: 'trapezoid corner',
  A16: 'triangle (flatiron)', A17: 'rounded rectangle', A18: 'hall', A19: 'tower on podium', A20: 'notched rectangle', A21: 'D-shape',
  A22: 'stadium', A23: 'big-radius rounded rect', A24: 'offset slab', A25: 'slab L', B1: 'block mass', B1T: 'block mass with towers',
  E1: 'corner-tower house', E2: 'house with garage', E3: 'slab with roof towers', E4: 'bay composite', E5: 'stepped tower', E6: 'hall with head building', G1: 'garage row',
}

/** R25 */
export const CURVED_OR_SLANTED: ReadonlySet<string> = new Set(['A11', 'A12', 'A13', 'A15', 'A16', 'A17', 'A19', 'A21', 'A22', 'A23', 'B1', 'B1T', 'E4', ...Array.from({ length: 23 }, (_, i) => `F${i + 1}`).filter((id) => id !== 'F14')]) // F1-F23 (landmarks; F14 is the rectangular garage deck); A19: its podium may be a D, stadium or rounded template; E4: the composite with a bay (R25)

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x))
/** clamp(x, lo, hi) snapped to 2 m (lo and hi are even) */
const par = (x: number, lo: number, hi: number) => clamp(Math.round(clamp(x, lo, hi) / 2) * 2, lo, hi)
const P = (x: number, y: number): Pt => ({ x, y })
const rect = (w: number, d: number): Pt[] => [P(0, 0), P(w, 0), P(w, d), P(0, d)]

/** n + 1 points of the arc around (cx, cy) from deg0 to deg1 */
const arcPts = (cx: number, cy: number, rx: number, ry: number, deg0: number, deg1: number, n: number): Pt[] =>
  Array.from({ length: n + 1 }, (_, i) => { const a = ((deg0 + ((deg1 - deg0) * i) / n) * Math.PI) / 180; return P(cx + rx * trig.cos(a), cy + ry * trig.sin(a)) })

const rounded = (w: number, d: number, r: number): Pt[] => [
  ...arcPts(w - r, r, r, r, -90, 0, 6), ...arcPts(w - r, d - r, r, r, 0, 90, 6),
  ...arcPts(r, d - r, r, r, 90, 180, 6), ...arcPts(r, r, r, r, 180, 270, 6),
]

/** U open to the rear: legs l wide, base b deep */
const uShape = (w: number, d: number, l: number, b: number): Pt[] =>
  [P(0, 0), P(w, 0), P(w, d), P(w - l, d), P(w - l, b), P(l, b), P(l, d), P(0, d)]

/** wall thickness of A9 / A10, hole at least 10 m */
const wallOf = (w: number, d: number): number => Math.min(par(0.25 * Math.min(w, d), 8, 14), (Math.min(w, d) - 10) / 2)

/** R50: the offset slab's shift across, and the t of the catalogue A25 */
const SHIFT = 3, CATALOGUE_T = 12
/** zeilen `offset` (R51 D): n segments of 2 x floor(L / 2n) m along x, each t deep, every second one shifted 3 m across (`sign` -1: the others); counter-clockwise from the box corner, box (n x segment) x (t + 3) */
export function offsetSlab(L: number, t: number, n: 2 | 3, sign: 1 | -1): Pt[] {
  const s = 2 * Math.floor(L / (2 * n)), yo = (i: number) => (i % 2 ? (sign > 0 ? SHIFT : 0) : sign > 0 ? 0 : SHIFT), ks = Array.from({ length: n }, (_, i) => i)
  return [...ks.flatMap((i) => [P(i * s, yo(i)), P((i + 1) * s, yo(i))]), ...[...ks].reverse().flatMap((i) => [P((i + 1) * s, yo(i) + t), P(i * s, yo(i) + t)])]
}

/** zeilen `lpair` (R51 F): a bar b x t along x and a wing t x l along y from x = 0 (R50: arm = t), counter-clockwise */
export const lSlab = (b: number, l: number, t: number): Pt[] => [P(0, 0), P(b, 0), P(b, t), P(t, t), P(t, l), P(0, l)]

type Built = { footprint: Pt[]; details: Pt[][] }
const plain = (footprint: Pt[]): Built => ({ footprint, details: [] })

function build(id: string, w: number, d: number, rng: Rng): Built {
  switch (id) {
    case 'A1': case 'A2': case 'A3': return plain(rect(w, d))
    case 'A4': { const a = par(0.35 * Math.min(w, d), 8, 16); return plain([P(0, 0), P(w, 0), P(w, a), P(a, a), P(a, d), P(0, d)]) }
    case 'A5': return plain(uShape(w, d, par(0.3 * w, 8, 14), par(0.35 * d, 8, 14)))
    case 'A6': {
      const b = par(0.3 * d, 10, 16), s = par(0.3 * w, 8, 16), x0 = (w - s) / 2
      return plain([P(0, 0), P(w, 0), P(w, b), P(x0 + s, b), P(x0 + s, d), P(x0, d), P(x0, b), P(0, b)])
    }
    case 'A7': {
      const l = par(0.25 * w, 8, 14), br = par(0.3 * d, 8, 14), y0 = (d - br) / 2, y1 = y0 + br
      return plain([P(0, 0), P(l, 0), P(l, y0), P(w - l, y0), P(w - l, 0), P(w, 0), P(w, d), P(w - l, d), P(w - l, y1), P(l, y1), P(l, d), P(0, d)])
    }
    case 'A8': {
      const s = par(0.25 * d, 8, 14), k = par(0.18 * w, 8, 12), c0 = (w - k) / 2
      return plain([P(0, 0), P(w, 0), P(w, d), P(w - k, d), P(w - k, s), P(c0 + k, s), P(c0 + k, d), P(c0, d), P(c0, s), P(k, s), P(k, d), P(0, d)])
    }
    case 'A9': { const t = wallOf(w, d); return { footprint: rect(w, d), details: [[P(t, t), P(w - t, t), P(w - t, d - t), P(t, d - t)]] } }
    case 'A10': { const t = wallOf(w, d); return plain(uShape(w, d, t, t)) }
    case 'A11': {
      const c = par(0.2 * Math.min(w, d), 4, 6)
      return plain([P(c, 0), P(w - c, 0), P(w, c), P(w, d - c), P(w - c, d), P(c, d), P(0, d - c), P(0, c)])
    }
    case 'A12': { const r = Math.min(w, d) / 2; return plain(arcPts(w / 2, d / 2, r, r, 0, 360, 24).slice(0, 24)) }
    case 'A13': { // points at equal normal-angle steps, so the turning stays near 15 degrees at the tight ends
      const a = w / 2, b = d / 2
      return plain(Array.from({ length: 24 }, (_, i) => {
        const c = trig.cos((i * Math.PI) / 12), n = trig.sin((i * Math.PI) / 12), q = trig.hypot(a * c, b * n)
        return P(a + (a * a * c) / q, b + (b * b * n) / q)
      }))
    }
    case 'A14': {
      const a = par(0.33 * Math.min(w, d), 10, 16), x0 = (w - a) / 2, x1 = x0 + a, y0 = (d - a) / 2, y1 = y0 + a
      return plain([P(x0, 0), P(x1, 0), P(x1, y0), P(w, y0), P(w, y1), P(x1, y1), P(x1, d), P(x0, d), P(x0, y1), P(0, y1), P(0, y0), P(x0, y0)])
    }
    case 'A17': return plain(rounded(w, d, Math.min(6, 0.2 * Math.min(w, d))))
    case 'A23': return plain(rounded(w, d, clamp(0.25 * Math.min(w, d), 6, 10)))
    case 'A18': {
      const teeth: Pt[][] = []
      if (w < d) for (let y = 8; y < d - 1e-9; y += 8) teeth.push([P(0, y), P(w, y)])
      else for (let x = 8; x < w - 1e-9; x += 8) teeth.push([P(x, 0), P(x, d)])
      return { footprint: rect(w, d), details: teeth }
    }
    case 'A19': { // user review: a template podium (podiumBase), 1-3 towers 20-30 m drawn anywhere inside it on the 2 m grid, 4 m in, 6 m apart
      const base = podiumBase(w, d, rng)
      const kinds: string[] = []
      const boxes = placeBoxes(base.footprint, rng.int(1, 3), () => { const k = (['A11', 'A12', 'A13'] as const)[rng.int(0, 2)], tw = rng.int(20, 30); kinds.push(k); return [tw, k === 'A13' ? Math.round(0.65 * tw) : tw] }, 4, 6, rng)
      return { footprint: base.footprint, details: boxes.map(([x, y, bw, bd, k]) => build(kinds[k], bw, bd, rng).footprint.map((p) => P(p.x + x, p.y + y))) }
    }
    case 'A20': { const n = par(0.25 * Math.min(w, d), 6, 10); return plain([P(0, 0), P(w, 0), P(w, d - n), P(w - n, d - n), P(w - n, d), P(0, d)]) }
    case 'A24': return plain(offsetSlab(w, d - SHIFT, w < 60 ? 2 : 3, 1))
    case 'A25': return plain(lSlab(w, d, CATALOGUE_T))
    case 'A21': { const r = d / 2; return plain([P(0, 0), ...arcPts(w - r, r, r, r, -90, 90, 12), P(0, d)]) }
    case 'A22': { const r = d / 2; return plain([...arcPts(w - r, r, r, r, -90, 90, 12), ...arcPts(r, r, r, r, 90, 270, 12)]) }
  }
  throw new Error(`no template for ${id} (A15 and A16 come from cornerShape)`)
}

/**
 * Up to n boxes (w x d from `size`, drawn per try) inside `base` (its own axis-aligned frame), at least `margin` inside it
 * and `apart` from each other, at independent random positions on the 2 m grid (and passing `ok`, when given); 40 tries per box. Returns [x, y, w, d, try index of the size draw].
 */
export function placeBoxes(base: Pt[], n: number, size: () => [number, number], margin: number, apart: number, rng: Rng, ok?: (x: number, y: number, w: number, d: number) => boolean): Array<[number, number, number, number, number]> {
  const xs = base.map((p) => p.x), ys = base.map((p) => p.y), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys)
  const closed = [...base, base[0]], out: Array<[number, number, number, number, number]> = []
  let draws = 0
  const inside = (x: number, y: number, w: number, d: number) => {
    const m = margin - 1e-6 // a margin box may touch the base edge (rectangular slabs): nudge it in
    const q = [P(x - m, y - m), P(x + w + m, y - m), P(x + w + m, y + d + m), P(x - m, y + d + m)]
    return q.every((c) => pointInRings(c, [base])) && !base.some((v) => v.x > q[0].x && v.x < q[2].x && v.y > q[0].y && v.y < q[2].y)
      && !q.some((a, i) => { const b = q[(i + 1) % 4]; return base.some((c, j) => segmentsIntersect(a, b, c, closed[j + 1])) })
  }
  for (let i = 0; i < n; i++) for (let t = 0; t < 40; t++) {
    const [w, d] = size(), k = draws++
    if (w > x1 - x0 - 2 * margin || d > y1 - y0 - 2 * margin) continue
    const x = x0 + margin + 2 * rng.int(0, Math.floor((x1 - x0 - 2 * margin - w) / 2)), y = y0 + margin + 2 * rng.int(0, Math.floor((y1 - y0 - 2 * margin - d) / 2))
    if (out.some(([bx, by, bw, bd]) => Math.max(bx - x - w, x - bx - bw, by - y - d, y - by - bd) < apart)) continue
    if (!inside(x, y, w, d) || (ok && !ok(x, y, w, d))) continue
    out.push([x, y, w, d, k])
    break
  }
  return out
}

/** podium footprints (user review, D9): big-shape templates by weight */
export const PODIUM_BASES: ReadonlyArray<readonly [string, number]> = [['A3', 25], ['A4', 15], ['A5', 10], ['A21', 15], ['A22', 15], ['A23', 10], ['A1', 10]]
/** the podium's footprint in its w x d box: a drawn template, turned 90 degrees half the time (the D, stadium and slab always run along the longer side) */
export function podiumBase(w: number, d: number, rng: Rng): { id: string; footprint: Pt[] } {
  const id = rng.weighted(PODIUM_BASES)
  const long = ['A3', 'A21', 'A22'].includes(id), turn = long ? d > w : rng.chance(0.5)
  const f = build(id, turn ? d : w, turn ? w : d, rng).footprint
  return { id, footprint: turn ? f.map((p) => P(p.y, p.x)).reverse() : f }
}

/**
 * Closes every edge shorter than `min` m (a corner sticking out between two wings): its two ends become the crossing of the neighbouring edges.
 * An edge stays when the neighbours are (near) parallel or the crossing would move an end by more than `maxMove` m (the 2 m rule). At most one pass per vertex.
 */
export function closeShortEdges(r: Pt[], min = 3, maxMove = 2): Pt[] {
  let f = r
  for (let n = r.length; n > 0 && f.length > 3; n--) {
    const m = f.length
    let next: Pt[] | null = null
    for (let i = 0; i < m && !next; i++) {
      const a = f[(i + m - 1) % m], b = f[i], c = f[(i + 1) % m], e = f[(i + 2) % m]
      if (trig.hypot(b.x - c.x, b.y - c.y) >= min) continue
      const d1x = b.x - a.x, d1y = b.y - a.y, d2x = e.x - c.x, d2y = e.y - c.y, den = d1x * d2y - d1y * d2x
      if (Math.abs(den) < 1e-6 * trig.hypot(d1x, d1y) * trig.hypot(d2x, d2y)) continue
      const t = ((c.x - a.x) * d2y - (c.y - a.y) * d2x) / den, q = { x: a.x + t * d1x, y: a.y + t * d1y }
      if (trig.hypot(q.x - b.x, q.y - b.y) > maxMove || trig.hypot(q.x - c.x, q.y - c.y) > maxMove) continue
      next = f.filter((_, j) => j !== i && j !== (i + 1) % m); next.splice(i + 1 === m ? next.length : i, 0, q)
    }
    if (!next) break
    f = next
  }
  return f
}

/** drops repeated and collinear vertices */
export function cleanRing(ring: Pt[]): Pt[] {
  let r = ring.filter((p, i) => { const q = ring[(i + ring.length - 1) % ring.length]; return trig.hypot(p.x - q.x, p.y - q.y) > 1e-9 })
  for (let again = true; again;) {
    again = false
    r = r.filter((p, i) => {
      const a = r[(i + r.length - 1) % r.length], b = r[(i + 1) % r.length]
      const cross = (p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x)
      const dot = (p.x - a.x) * (b.x - p.x) + (p.y - a.y) * (b.y - p.y)
      const drop = Math.abs(cross) < 1e-9 && dot > 0
      if (drop) again = true
      return !drop
    })
    if (again) continue
  }
  return r
}

export function fitShape(id: string, box: FitBox, rng: Rng): { footprint: Pt[]; details: Pt[][] } {
  const mirror = rng.chance(0.5)
  const b = build(id, box.w, box.d, rng)
  const u = { x: trig.cos(box.angle), y: trig.sin(box.angle) }
  const to = (p: Pt): Pt => {
    const x = mirror ? box.w - p.x : p.x
    return P(box.origin.x + u.x * x - u.y * p.y, box.origin.y + u.y * x + u.x * p.y)
  }
  const ring = (r: Pt[]) => (mirror ? [...r].reverse() : r).map(to)
  return { footprint: cleanRing(ring(b.footprint)), details: b.details.map((r) => (mirror && r.length > 2 ? ring(r) : r.map(to))) }
}

/** R23 */
export function chooseShape(allowed: string[], zone: SheetZone, density: DensityClass, fit: FitBox, rng: Rng): string | null {
  const cand = allowed.filter((id) => { const s = SHAPES[id]; return s && s.aspect && fit.w >= s.minW && fit.d >= s.minD })
  const wt = cand.map((id) => {
    const s = SHAPES[id]
    return s.rarity * (s.zones === 'any' || s.zones.includes(zone) ? 1 : 0.15) * (s.density === 'any' || s.density.includes(density) ? 1 : 0.3)
  })
  const total = wt.reduce((a, b) => a + b, 0)
  if (!total) return null
  let roll = rng.next() * total
  for (let i = 0; i < cand.length; i++) { roll -= wt[i]; if (roll < 0) return cand[i] }
  return cand[cand.length - 1]
}

/** R24 */
export function sizeShape(id: string, fit: FitBox, mode: 'continuous' | 'detached' | 'villas' | 'gapped', rng: Rng): FitBox | null {
  const s = SHAPES[id]
  if (!s || !s.aspect) return null
  const at = (x: number, y: number, w: number, d: number): FitBox => {
    const ux = trig.cos(fit.angle), uy = trig.sin(fit.angle)
    return { origin: P(fit.origin.x + ux * x - uy * y, fit.origin.y + uy * x + ux * y), angle: fit.angle, w, d }
  }
  if (mode === 'continuous') {
    const d = clamp(Math.round(fit.d * (0.6 + 0.4 * rng.next())), Math.min(s.minD, fit.d), fit.d) // user review: 0.6-1.0 (was 0.9-1.0), a ragged back line
    return fit.w >= s.minW && d >= s.minD ? at(0, 0, fit.w, d) : null
  }
  const [lo, hi] = s.aspect
  for (let t = 0; t < 3; t++) {
    const w = Math.round(mode === 'detached' ? rng.int(10, 16) : mode === 'villas' ? rng.int(14, 22)
      : clamp(Math.max(s.minW, 0.5 * fit.w) + rng.next() * (Math.max(s.minW, 0.85 * fit.w) - Math.max(s.minW, 0.5 * fit.w)), 0, fit.w))
    const wc = Math.max(w, s.minW)
    if (wc > fit.w) continue
    const d = Math.min(Math.round(wc * (lo + rng.next() * (hi - lo))), Math.floor(fit.d)) // whole metres, never past the fit box
    if (d < s.minD) continue
    if (d / wc < lo - 1e-6 || d / wc > hi + 1e-6) continue
    if (mode === 'gapped') return at(0, 0, wc, d)
    return at(Math.floor(rng.next() * (fit.w - wc)), rng.int(0, Math.floor(Math.min(6, fit.d - d))), wc, d)
  }
  return null
}

/** R26; `quad` = (corner, projection, inner point, projection). `fit: true` = fit normally, no id and no fit = plaza filler */
export function cornerShape(quad: Pt[], thetaDeg: number, fabric: BlockStyle, continuous: boolean, area: number): { id: 'A4' | 'A15' | 'A16' | null; footprint?: Pt[]; fit?: true } {
  if (thetaDeg >= 155) return { id: null, fit: true } // not a corner lot (R7)
  if (area < 150) return { id: null }
  if (thetaDeg >= 80 && thetaDeg <= 100) return fabric === 'perimeter' ? { id: 'A4' } : { id: null, fit: true }
  if (thetaDeg < 50) {
    if (area < 1500) return { id: null }
    const v = quad[0], a = quad[1], b = quad[3], la = trig.hypot(a.x - v.x, a.y - v.y), lb = trig.hypot(b.x - v.x, b.y - v.y)
    const k = 4 / trig.cos((thetaDeg * Math.PI) / 360) // blunt: leg length where the bisector projection is 4 m
    const at = (p: Pt, l: number, t: number) => P(v.x + ((p.x - v.x) / l) * t, v.y + ((p.y - v.y) / l) * t)
    const L = Math.min(70, la, lb)
    const f = [at(a, la, k), at(a, la, L), at(b, lb, L), at(b, lb, k)]
    return { id: 'A16', footprint: ringArea(f) < 0 ? f.reverse() : f }
  }
  if (!continuous) return { id: null, fit: true }
  return { id: 'A15', footprint: ringArea(quad) < 0 ? [...quad].reverse() : quad }
}
