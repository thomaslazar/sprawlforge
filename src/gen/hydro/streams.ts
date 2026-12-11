import { hashSeed, mulberry32 } from '../rng'
import { ringsContainsFn, type Pt } from '../geometry'
import * as trig from '../math'
import type { MultiPolygon } from '../clip'

export const STREAM_AMP_M = 42 // lateral swing at most, well inside the 250 m drainage cell
const KNOT_M = [130, 340] as const // distance between bend apexes
const FADE_M = 150 // the ends are pinned: the offset grows in over this length

/**
 * A stream's grid course (a straight 45-degree staircase once smoothed) bent into meanders: a lateral offset that swings
 * between seeded apexes, 130-340 m apart with their own heights and cosine-eased, so bends differ in length and size (never a sine).
 * Depends on the stream alone, so every window cuts the same line.
 */
export function meanderStream(id: string, seed: number, centre: Pt[]): Pt[] {
  const n = centre.length
  if (n < 3) return centre
  const arc = new Float64Array(n)
  for (let i = 1; i < n; i++) arc[i] = arc[i - 1] + trig.hypot(centre[i].x - centre[i - 1].x, centre[i].y - centre[i - 1].y)
  const L = arc[n - 1], rng = mulberry32(hashSeed(seed, 'stream-meander', id))
  const knots: { s: number; v: number }[] = []
  let sign = rng.chance(0.5) ? 1 : -1
  for (let s = -KNOT_M[1] * rng.next(); s < L + KNOT_M[1]; s += KNOT_M[0] + (KNOT_M[1] - KNOT_M[0]) * rng.next()) {
    knots.push({ s, v: sign * (0.35 + 0.65 * rng.next()) })
    if (rng.chance(0.85)) sign = -sign // mostly alternating, sometimes two bends the same way
  }
  const at = (s: number): number => {
    let k = 0
    while (k < knots.length - 2 && knots[k + 1].s <= s) k++
    const a = knots[k], b = knots[k + 1], t = Math.min(1, Math.max(0, (s - a.s) / (b.s - a.s)))
    return a.v + (b.v - a.v) * (1 - trig.cos(Math.PI * t)) / 2
  }
  const H = 6 // tangent from the vertices 6 either side
  return centre.map((p, i) => {
    const a = centre[Math.max(0, i - H)], b = centre[Math.min(n - 1, i + H)], l = trig.hypot(b.x - a.x, b.y - a.y) || 1
    const d = STREAM_AMP_M * at(arc[i]) * Math.min(1, arc[i] / FADE_M, (L - arc[i]) / FADE_M)
    return { x: p.x - ((b.y - a.y) / l) * d, y: p.y + ((b.x - a.x) / l) * d }
  })
}

/** the parts of a stream outside the water, each cut on the water's edge (a stream stops where it joins a river, lake or the sea) */
export function outsideWater(centre: Pt[], widthM: number[], water: MultiPolygon): { pts: Pt[]; w: number[] }[] {
  const wet = ringsContainsFn(water.flat().map(r => r as unknown as [number, number][]))
  const edge = (a: Pt, b: Pt, wa: number, wb: number, aIn: boolean): { p: Pt; w: number } => {
    let lo = 0, hi = 1 // lo keeps a's side
    for (let k = 0; k < 10; k++) { const m = (lo + hi) / 2; if (wet({ x: a.x + (b.x - a.x) * m, y: a.y + (b.y - a.y) * m }) === aIn) lo = m; else hi = m }
    return { p: { x: a.x + (b.x - a.x) * hi, y: a.y + (b.y - a.y) * hi }, w: wa + (wb - wa) * hi }
  }
  const out: { pts: Pt[]; w: number[] }[] = []
  let cur: { pts: Pt[]; w: number[] } | null = null
  const flush = () => { if (cur && cur.pts.length > 1) out.push(cur); cur = null }
  let prevIn = false
  centre.forEach((p, i) => {
    const inside = wet(p)
    if (i > 0 && inside !== prevIn) {
      const e = edge(centre[i - 1], p, widthM[i - 1], widthM[i], prevIn)
      if (inside) { cur?.pts.push(e.p); cur?.w.push(e.w); flush() } else cur = { pts: [e.p], w: [e.w] }
    }
    if (!inside) { cur ??= { pts: [], w: [] }; cur.pts.push(p); cur.w.push(widthM[i]) }
    prevIn = inside
  })
  flush()
  return out
}
