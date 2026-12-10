import { hashSeed, mulberry32 } from '../rng'
import type { Pt } from '../geometry'
import * as trig from '../math'
import { minBendRadius } from './metrics'
import type { Drainage } from './drainage'
import type { Ring } from '../clip'
import type { Reach, ReachProgramme } from './types'

/** W = K_W * A^0.4 (A in km2): a 5 km2 brook is 6 m. (The spec's "1000 km2 is about 100 m" contradicts the exponent: 0.4 gives ~50 m.) */
const K_W = 6 / 5 ** 0.4
const SLOPE_HIGH = 0.002, SLOPE_MID = 0.0005 // valley drop per metre of path
const VALLEY_SIGMA = 35        // valley smoothing scale in widths (min 270 m): the valley must bend far more gently than the meanders on it
const VALLEY_STEP = 50         // min valley resample step; grows to sigma/6 so the box window stays small
/** station spacing, m: clamp(W/2, 5, 25). Controller ruling, departs from spec 5's min(W/4, 10) for performance; finer detail comes from refine (Task 5) */
const spacing = (w: number) => Math.min(25, Math.max(5, w / 2))

/** heading profile, peak 1: mostly a triangle wave (constant-radius arcs, like real bends: lowers the tightest radius for a given sinuosity) with a sine blend to round the corners */
const triOf = (phi: number) => { const p = phi / (2 * Math.PI), f = p - Math.floor(p); return f < 0.25 ? 4 * f : f < 0.75 ? 2 - 4 * f : 4 * f - 4 }
const profile = (phi: number, sp: number) => TRI * triOf(phi) + (1 - TRI) * sp
const TRI = 0.3
/** mean cos(omega * profile) over a wave = valley length / path length, tabulated once; omegaFor inverts it (the curve is monotone up to 2.4 rad) */
const OM_STEP = 0.02
let sinTable: number[] | null = null
const omegaFor = (S: number) => {
  sinTable ??= Array.from({ length: 121 }, (_, i) => { let s = 0; for (let k = 0; k < 64; k++) { const phi = 2 * Math.PI * (k + 0.5) / 64; s += trig.cos(i * OM_STEP * profile(phi, trig.sin(phi))) } return s / 64 })
  const t = sinTable, want = 1 / S
  let i = 0
  while (i < t.length - 2 && t[i + 1] > want) i++
  return (i + (t[i] - want) / (t[i] - t[i + 1])) * OM_STEP
}

const SINUOSITY: Record<ReachProgramme, [number, number]> = {
  'lowland-meander': [1.45, 1.75], 'confined-valley': [1.05, 1.25], braided: [1.0, 1.15], anabranch: [1.15, 1.4], canalised: [1, 1],
}

/** smoothed valley line from the coarse cells: 50 m resample, box-blur smoothing, both ends pinned. Returns points cumulative arc length and unit tangents. */
function valleyLine(cells: Pt[], sigmaM: number): { p: Pt[]; cum: Float64Array; tan: Pt[] } {
  const step = Math.max(VALLEY_STEP, sigmaM / 6), pts: Pt[] = [cells[0]]
  for (let i = 1; i < cells.length; i++) {
    const a = cells[i - 1], b = cells[i], n = Math.max(1, Math.round(trig.hypot(b.x - a.x, b.y - a.y) / step))
    for (let k = 1; k <= n; k++) pts.push({ x: a.x + (b.x - a.x) * k / n, y: a.y + (b.y - a.y) * k / n })
  }
  const m = pts.length, sg = sigmaM / step, H = Math.max(1, Math.round((Math.sqrt(4 * sg * sg + 1) - 1) / 2)) // 3 box passes of width 2H+1: variance 3((2H+1)^2-1)/12 = sg^2 (no exp: portable)
  // box average with odd reflection about both ends: the ends stay exactly where they are
  const box = (v: Float64Array): Float64Array => {
    const at = (j: number): number => j < 0 ? 2 * v[0] - at(-j) : j > m - 1 ? 2 * v[m - 1] - at(2 * (m - 1) - j) : v[j]
    return Float64Array.from(v, (_, i) => { let t = 0; for (let k = -H; k <= H; k++) t += at(i + k); return t / (2 * H + 1) })
  }
  const smooth = (v: Float64Array) => box(box(box(v)))
  const xs = smooth(Float64Array.from(pts, p => p.x)), ys = smooth(Float64Array.from(pts, p => p.y))
  const p = Array.from(xs, (x, i) => ({ x, y: ys[i] })), cum = new Float64Array(m)
  for (let i = 1; i < m; i++) cum[i] = cum[i - 1] + trig.hypot(p[i].x - p[i - 1].x, p[i].y - p[i - 1].y)
  const tan = p.map((_, i) => { const a = p[Math.max(0, i - 1)], b = p[Math.min(m - 1, i + 1)], l = trig.hypot(b.x - a.x, b.y - a.y) || 1; return { x: (b.x - a.x) / l, y: (b.y - a.y) / l } })
  return { p, cum, tan }
}

/** Centre-line self-approach cut: where stations > 6 W apart along the line come within 1.5 W, the loop between them is cut off. */
export function cutOffs(c: Pt[], w: number[]): { centre: Pt[]; width: number[]; oxbows: Pt[][] } {
  const oxbows: Pt[][] = []
  let centre = c, width = w
  for (let guard = 0; guard < 8; guard++) {
    const n = centre.length, arc = new Float64Array(n)
    for (let i = 1; i < n; i++) arc[i] = arc[i - 1] + trig.hypot(centre[i].x - centre[i - 1].x, centre[i].y - centre[i - 1].y)
    const cs = 1.5 * Math.max(...width), grid = new Map<number, number[]>()
    const key = (p: Pt) => Math.floor(p.x / cs) * 100003 + Math.floor(p.y / cs)
    let cut: [number, number] | null = null
    for (let i = 0; i < n && !cut; i++) {
      const p = centre[i], gx = Math.floor(p.x / cs), gy = Math.floor(p.y / cs)
      let best = -1
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const j of grid.get((gx + dx) * 100003 + gy + dy) ?? []) {
        if (arc[i] - arc[j] > 6 * width[i] && trig.hypot(p.x - centre[j].x, p.y - centre[j].y) < 1.5 * Math.min(width[i], width[j]) && (best < 0 || j < best)) best = j
      }
      if (best >= 0) cut = [best, i]
      const k = key(p); const cell = grid.get(k); if (cell) cell.push(i); else grid.set(k, [i])
    }
    if (!cut) break
    oxbows.push(centre.slice(cut[0], cut[1] + 1))
    centre = [...centre.slice(0, cut[0] + 1), ...centre.slice(cut[1])]
    width = [...width.slice(0, cut[0] + 1), ...width.slice(cut[1])]
  }
  return { centre, width, oxbows }
}

/** Turn drainage edges into meandering river centre-lines with per-vertex widths. Reaches come in the drainage's edge order. */
export function buildReaches(seed: number, d: Drainage): Reach[] {
  const at = new Map(d.nodes.map(n => [n.id, n.at]))
  const into = new Map<string, number[]>() // node id -> indices of edges ending there
  d.edges.forEach((e, i) => (into.get(e.to) ?? into.set(e.to, []).get(e.to)!).push(i))
  const cellW: Float64Array[] = []
  const widthsOf = (i: number): Float64Array => {
    if (cellW[i]) return cellW[i]
    const e = d.edges[i], ins = (into.get(e.from) ?? []).map(j => widthsOf(j)), last = e.cells.length - 1
    const start = ins.length > 1 ? 1.05 * Math.sqrt(ins.reduce((s, w) => s + w[w.length - 1] ** 2, 0)) : 0
    // the node cell itself drains its whole confluence: use the cell before the end for the closing width
    return (cellW[i] = Float64Array.from(e.cells, (_c, k) => Math.max(K_W * d.acc[e.cells[Math.min(k, last - 1)]] ** 0.4, start)))
  }
  const rs: Reach[] = d.edges.map((e, ei) => {
    const rng = mulberry32(hashSeed(seed, 'reach', e.id))
    const cw = widthsOf(ei), n = cw.length
    const cellPts = e.cells.map((c, k) => (k === 0 ? at.get(e.from) : k === n - 1 ? at.get(e.to) : undefined) ?? ({ x: (c % 128 + 0.5) * 250, y: (((c / 128) | 0) + 0.5) * 250 }))
    const wAt = (t: number) => { const f = t * (n - 1), k = Math.min(n - 2, Math.floor(f)); return cw[k] + (cw[k + 1] - cw[k]) * (f - k) }
    const wMax = cw[n - 1], slope = (d.filled[e.cells[0]] - d.filled[e.cells[n - 1]]) / ((n - 1) * 250)
    const sinRoll = rng.next(), lamRoll = rng.next(), anab = rng.chance(0.2)
    const programme: ReachProgramme =
      e.order >= 4 && anab ? 'anabranch'
        : wMax >= 60 && slope >= SLOPE_MID && slope < SLOPE_HIGH ? 'braided'
          : slope >= SLOPE_HIGH || e.order < 3 ? 'confined-valley' : 'lowland-meander'
    const [s0, s1] = SINUOSITY[programme], S = s0 + (s1 - s0) * sinRoll
    // valley path is a little longer than its chord: the sine part carries the rest
    const chord = Math.max(1, trig.hypot(cellPts[n - 1].x - cellPts[0].x, cellPts[n - 1].y - cellPts[0].y))
    let sigma = Math.max(270, VALLEY_SIGMA * cw[n - 1]), valley = valleyLine(cellPts, sigma)
    for (let k = 0; k < 3 && valley.cum[valley.cum.length - 1] > S * chord; k++) valley = valleyLine(cellPts, sigma *= 2) // a winding D8 path must not out-meander the programme
    const Lv = valley.cum[valley.cum.length - 1]
    const Sw = Math.max(1, S * chord / Lv), omega = (rng.chance(0.5) ? 1 : -1) * omegaFor(Sw), lamF = (13 + 3 * lamRoll) * Lv / chord // 10-13 W along the chord, which is what meanderWavelength measures
    const L = Lv * Sw
    // stations by arc length
    const sArr: number[] = [0], wArr: number[] = [wAt(0)], F: number[] = [0]
    for (let s = 0; s < L;) {
      const ds = spacing(wArr[wArr.length - 1])
      s = Math.min(L, s + ds)
      const w = wAt(s / L)
      sArr.push(s); wArr.push(w); F.push(F[F.length - 1] + ds / (lamF * w * Sw))
    }
    const m = sArr.length
    // whole waves only (so the ends sit on the valley line); rounding leans long, since a shortened wave is a steeper bend. Under one wave the amplitude shrinks to keep the bend radius.
    const waves = Math.max(1, Math.round(F[m - 1] - 0.25)), amp = omega * Math.min(1, F[m - 1])
    const nA = 0.05 + 0.05 * rng.next(), nM = 2.5 + 3 * rng.next(), nPh = 2 * Math.PI * rng.next() // low-amplitude heading noise, 2.5-5.5 wavelengths long
    const x = new Float64Array(m), y = new Float64Array(m), cosPhi2 = new Float64Array(m)
    let px = 0, py = 0, prevS = 0
    for (let i = 0; i < m; i++) {
      const phi = 2 * Math.PI * waves * F[i] / F[m - 1], sp = trig.sin(phi), g = profile(phi, sp)
      cosPhi2[i] = 1 - sp * sp
      const lam = lamF * wArr[i] * Sw
      const th = amp * g + nA * trig.sin(2 * Math.PI * sArr[i] / (nM * lam) + nPh), st = trig.sin(th)
      const ct = Math.abs(th) > Math.PI / 2 ? -Math.sqrt(Math.max(0, 1 - st * st)) : Math.sqrt(Math.max(0, 1 - st * st)) // cos from sin: one trig call per station
      px += (sArr[i] - prevS) * ct; py += (sArr[i] - prevS) * st; prevS = sArr[i]
      x[i] = px; y[i] = py
    }
    const c = Lv / x[m - 1], yEnd = y[m - 1] * c
    let vi = 0
    const centre: Pt[] = [], widthM: number[] = []
    for (let i = 0; i < m; i++) {
      const u = Math.min(Lv, Math.max(0, x[i] * c)), lat = y[i] * c - yEnd * (u / Lv)
      while (vi < valley.cum.length - 2 && valley.cum[vi + 1] < u) vi++
      while (vi > 0 && valley.cum[vi] > u) vi--
      const a = valley.p[vi], b = valley.p[vi + 1], seg = valley.cum[vi + 1] - valley.cum[vi] || 1, f = (u - valley.cum[vi]) / seg
      const ta = valley.tan[vi], tb = valley.tan[vi + 1]
      let tx = ta.x + (tb.x - ta.x) * f, ty = ta.y + (tb.y - ta.y) * f; const tl = trig.hypot(tx, ty) || 1 // vertex tangents blended: no jump in the offset at valley vertices
      tx /= tl; ty /= tl
      const nx = -ty, ny = tx
      centre.push({ x: a.x + (b.x - a.x) * f + nx * lat, y: a.y + (b.y - a.y) * f + ny * lat })
      const base = wArr[i], taper = Math.min(1, Math.min(sArr[i], L - sArr[i]) / (2 * base))
      widthM.push(base * (1 + (0.8 + 0.55 * cosPhi2[i] - 1) * taper)) // crossover x0.8, apex x1.35, plain at the ends
    }
    centre[0] = { ...cellPts[0] }; centre[m - 1] = { ...cellPts[n - 1] }
    const cut = programme === 'lowland-meander' || programme === 'anabranch' ? cutOffs(centre, widthM) : { centre, width: widthM, oxbows: [] }
    return {
      id: e.id, from: e.from, to: e.to, order: e.order, catchmentKm2: e.catchmentKm2, programme,
      centre: cut.centre, widthM: cut.width, oxbows: cut.oxbows, bars: [], bank: 'marsh', banks: [], asLine: Math.max(...wArr) < 8, // by the base width: the apex and crossover factors do not turn a brook into a river
    }
  })
  trimConfluences(rs)
  for (const r of rs) if (r.programme === 'braided' || r.programme === 'anabranch') addBars(seed, r)
  return rs
}

const unit = (x: number, y: number): Pt => { const l = trig.hypot(x, y) || 1; return { x: x / l, y: y / l } }
const smooth = (s: number) => s * s * (3 - 2 * s)

/**
 * Tributaries meet the main stem at 30-70 degrees, pointing downstream: the last 5 W of the tributary is blended into a straight run
 * (tangent to it at the node) along the junction angle. The main stem is the larger inflow; its direction is the outflow's first 2 W.
 */
const MIN_JOIN = 30 * Math.PI / 180, MAX_JOIN = 70 * Math.PI / 180, TAIL_W = 5, TURN_K = 6
const MAX_REV = 110 * Math.PI / 180 // T5 allows < 120 degrees
/** largest heading change between a station (from `from` on) and any later one within `within` m along the line */
function reversal(c: Pt[], from: number, within: number): number {
  const head = (i: number) => trig.atan2(c[i + 1].y - c[i].y, c[i + 1].x - c[i].x)
  let worst = 0
  for (let i = from; i + 2 < c.length; i++) {
    let arc = 0
    for (let j = i + 1; j + 1 < c.length && arc < within; j++) {
      arc += trig.hypot(c[j].x - c[j - 1].x, c[j].y - c[j - 1].y)
      let d = Math.abs(head(j) - head(i)); if (d > Math.PI) d = 2 * Math.PI - d
      worst = Math.max(worst, d)
    }
  }
  return worst
}

function trimConfluences(rs: Reach[]): void {
  const into = new Map<string, Reach[]>(), out = new Map<string, Reach>()
  for (const r of rs) { (into.get(r.to) ?? into.set(r.to, []).get(r.to)!).push(r); out.set(r.from, r) }
  for (const [node, ins] of into) {
    const o = out.get(node)
    if (ins.length < 2 || !o) continue
    const main = ins.reduce((a, b) => (b.catchmentKm2 > a.catchmentKm2 || (b.catchmentKm2 === a.catchmentKm2 && b.id < a.id) ? b : a))
    let k = 1
    while (k < o.centre.length - 1 && trig.hypot(o.centre[k].x - o.centre[0].x, o.centre[k].y - o.centre[0].y) < 2 * o.widthM[0]) k++
    const D = unit(o.centre[k].x - o.centre[0].x, o.centre[k].y - o.centre[0].y)
    for (const t of ins) {
      if (t === main) continue
      const c = t.centre, n = c.length, E = c[n - 1]
      let L = 0
      for (let i = 1; i < n; i++) L += trig.hypot(c[i].x - c[i - 1].x, c[i].y - c[i - 1].y)
      const W = t.widthM[n - 1], arc = [0]
      let j = n - 1, u = 0, T = Math.min(TAIL_W * W, 0.45 * L)
      const walk = () => { j = n - 1; u = 0; arc.length = 1; while (j > 0 && u < T) { u += trig.hypot(c[j].x - c[j - 1].x, c[j].y - c[j - 1].y); j--; arc.push(u) } }
      walk()
      let je = n - 1, ue = 0
      while (je > 0 && ue < 0.5 * W) { ue += trig.hypot(c[je].x - c[je - 1].x, c[je].y - c[je - 1].y); je-- }
      const a = unit(E.x - c[je].x, E.y - c[je].y), cross = D.x * a.y - D.y * a.x, side = cross < 0 ? -1 : 1
      const phi = trig.atan2(Math.abs(cross), D.x * a.x + D.y * a.y), want = Math.min(MAX_JOIN, Math.max(MIN_JOIN, phi))
      if (Math.abs(want - phi) < 0.05) continue // already inside 30-70: the reach keeps its own shape
      const th = side * want, ct = trig.cos(th), st = trig.sin(th)
      const dt = { x: D.x * ct - D.y * st, y: D.x * st + D.y * ct }
      // the blend turns the tail by up to `turn`: over T it keeps a bend radius of about T / turn, which must stay >= 1.5 W, so a sharper turn takes a longer tail
      const turn = trig.acos(Math.max(-1, Math.min(1, a.x * dt.x + a.y * dt.y))), need = TURN_K * W * turn
      if (need > 0.45 * L) continue // a short tributary keeps its own heading
      const T0 = Math.max(T, need), orig = c.slice(), r0 = minBendRadius(c), Wm = [...t.widthM].sort((x, y) => x - y)[n >> 1]
      for (const mult of [1, 2, 3, 5, 8]) { // a blend that bends the reach tighter than 1.5 W is retried over a longer tail, then dropped (the reach keeps its own shape)
        T = Math.min(T0 * mult, 0.7 * L); walk()
        for (let i = n - 1; i >= j; i--) {
          const uu = arc[n - 1 - i], b = smooth(Math.max(0, 1 - uu / T))
          c[i] = { x: orig[i].x * (1 - b) + (E.x - uu * dt.x) * b, y: orig[i].y * (1 - b) + (E.y - uu * dt.y) * b }
        }
        c[n - 1] = { ...E }
        if (Wm < 15 || (minBendRadius(c) >= Math.min(r0, 1.6 * Wm) && reversal(c, Math.max(0, j - 40), 5 * Wm) < MAX_REV)) break
        for (let i = j; i < n; i++) c[i] = orig[i]
      }
    }
  }
}

/** a pointed lens (parabolic taper) along stations lo..hi, `wid` wide at most, shifted `off` to the left of the centre line */
function lens(c: Pt[], lo: number, hi: number, wid: number, off: number): Ring {
  const tot = [0]
  for (let i = lo + 1; i <= hi; i++) tot.push(tot[tot.length - 1] + trig.hypot(c[i].x - c[i - 1].x, c[i].y - c[i - 1].y))
  const left: Ring = [], right: Ring = []
  for (let i = lo; i <= hi; i++) {
    const a = c[Math.max(0, i - 1)], b = c[Math.min(c.length - 1, i + 1)], nn = unit(-(b.y - a.y), b.x - a.x), t = tot[i - lo] / tot[tot.length - 1], h = 0.5 * wid * 4 * t * (1 - t)
    left.push([c[i].x + nn.x * (off + h), c[i].y + nn.y * (off + h)]); right.push([c[i].x + nn.x * (off - h), c[i].y + nn.y * (off - h)])
  }
  const ring = [...left, ...right.slice(1, -1).reverse()]
  return [...ring, [...ring[0]]]
}

/**
 * Braided: lens bars 4-8 W long, at most 0.6 W wide, in a row down the reach. Anabranch: one or two long islands (10-18 W) with the
 * channel widened by 40 % around them, so the water visibly splits and rejoins. All hold 4.5 W clear of both ends (junction trim, node widths).
 */
function addBars(seed: number, r: Reach): void {
  const c = r.centre, w = r.widthM, n = c.length, rng = mulberry32(hashSeed(seed, 'bars', r.id)), arc = [0]
  for (let i = 1; i < n; i++) arc.push(arc[i - 1] + trig.hypot(c[i].x - c[i - 1].x, c[i].y - c[i - 1].y))
  const W = w.reduce((x, y) => x + y, 0) / n, margin = 4.5 * W, L = arc[n - 1]
  const idxAt = (s: number) => { let i = 0; while (i < n - 1 && arc[i] < s) i++; return i }
  const wmin = (lo: number, hi: number) => Math.min(...w.slice(lo, hi + 1))
  const add = (s0: number, len: number, widF: number, off: number) => {
    const lo = idxAt(s0), hi = idxAt(arc[lo] + len)
    if (hi - lo < 8) return false
    r.bars.push({ lo, hi, ring: lens(c, lo, hi, widF * wmin(lo, hi), off * wmin(lo, hi)) })
    return true
  }
  if (r.programme === 'braided') {
    for (let s = margin + W * 2 * rng.next(); ;) {
      const len = (4 + 4 * rng.next()) * W
      if (s + len > L - margin) break
      add(s, len, 0.4 + 0.2 * rng.next(), (rng.chance(0.5) ? 1 : -1) * 0.08)
      s += len + (1.5 + 3 * rng.next()) * W
    }
    return
  }
  const two = rng.chance(0.5), len0 = (10 + 8 * rng.next()) * W
  const spots = two ? [0.3, 0.7] : [0.5 + 0.1 * (rng.next() - 0.5)]
  const wide = new Float64Array(n).fill(1)
  const isl: [number, number][] = []
  for (const f of spots) {
    const len = Math.min(len0, 0.3 * L), s0 = f * L - len / 2, ramp = 3 * W
    if (s0 < margin + ramp || s0 + len > L - margin - ramp) continue
    isl.push([s0, len])
    for (let i = 0; i < n; i++) wide[i] = Math.max(wide[i], 1 + 0.4 * smooth(Math.min(1, Math.max(0, (Math.min(arc[i] - (s0 - ramp), s0 + len + ramp - arc[i])) / ramp))))
  }
  for (let i = 0; i < n; i++) w[i] *= wide[i]
  for (const [s0, len] of isl) add(s0, len, 0.55, 0)
}
