import { hashSeed, mulberry32 } from '../rng'
import type { Pt } from '../geometry'
import * as trig from '../math'
import type { Drainage } from './drainage'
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
  return d.edges.map((e, ei) => {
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
      centre: cut.centre, widthM: cut.width, oxbows: cut.oxbows, bank: 'marsh', asLine: Math.max(...wArr) < 8, // by the base width: the apex and crossover factors do not turn a brook into a river
    }
  })
}
