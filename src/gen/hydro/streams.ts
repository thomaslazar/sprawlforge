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

export const OPEN_CHAR = 0.5 // a stream is open where the metro character is below this (green, low density, fringe), buried above (dense built fabric)
export const OPEN_MIN_M = 150 // an open run shorter than this is buried: a stream reads as a few runs, not flicker

/**
 * The open parts of a stream, decided once on the whole meandered course (so every window agrees): runs of vertices with
 * character below OPEN_CHAR, at least OPEN_MIN_M long. The rest is buried and not kept at all.
 */
export function openRuns(centre: Pt[], widthM: number[], character: (p: Pt) => number): { pts: Pt[]; w: number[] }[] {
  const out: { pts: Pt[]; w: number[] }[] = []
  let from = -1
  const flush = (to: number) => {
    if (from < 0) return
    const pts = centre.slice(from, to), w = widthM.slice(from, to)
    let len = 0
    for (let i = 1; i < pts.length; i++) len += trig.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
    if (len >= OPEN_MIN_M) out.push({ pts, w })
    from = -1
  }
  centre.forEach((p, i) => {
    if (character(p) < OPEN_CHAR) { if (from < 0) from = i } else flush(Math.min(centre.length, i + 1)) // the run ends on the first buried vertex
  })
  flush(centre.length)
  return out
}

const MOUTH_TOL_M = 2.5 // a stream end this near a shore line is its mouth
const BANK_M = 1 // the bank drawn each side of a stream, beyond half its width

/** the shore lines with a gap where an open stream joins the water (its width and bank each side): no bank line across a mouth */
export function breakAtMouths<S extends { line: Pt[] }>(shores: S[], streams: { centre: Pt[]; widthM: number[] }[]): S[] {
  const mouths: { p: Pt; h: number }[] = []
  for (const s of streams) for (const i of [0, s.centre.length - 1]) mouths.push({ p: s.centre[i], h: s.widthM[i] / 2 + BANK_M })
  const out: S[] = []
  for (const sh of shores) {
    let parts: Pt[][] = [sh.line]
    for (const m of mouths) {
      const next: Pt[][] = []
      for (const line of parts) next.push(...cutGap(line, m.p, m.h))
      parts = next
    }
    for (const line of parts) out.push({ ...sh, line })
  }
  return out
}

/** a polyline less the stretch within h (along the line) of the point on it nearest p, when p lies within MOUTH_TOL_M of it */
function cutGap(line: Pt[], p: Pt, h: number): Pt[][] {
  const cum = [0]
  let best = MOUTH_TOL_M, s0 = -1
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i], b = line[i + 1], dx = b.x - a.x, dy = b.y - a.y, L = dx * dx + dy * dy, len = Math.sqrt(L)
    const u = L ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L)) : 0
    const d = trig.hypot(p.x - a.x - u * dx, p.y - a.y - u * dy)
    if (d < best) { best = d; s0 = cum[i] + u * len }
    cum.push(cum[i] + len)
  }
  if (s0 < 0) return [line]
  const at = (s: number): Pt => {
    let i = 0
    while (i < line.length - 2 && cum[i + 1] < s) i++
    const t = (s - cum[i]) / ((cum[i + 1] - cum[i]) || 1)
    return { x: line[i].x + (line[i + 1].x - line[i].x) * t, y: line[i].y + (line[i + 1].y - line[i].y) * t }
  }
  const piece = (a: number, b: number): Pt[] => b - a < 0.5 ? [] : [at(a), ...line.filter((_, i) => cum[i] > a && cum[i] < b), at(b)]
  return [piece(0, s0 - h), piece(s0 + h, cum[cum.length - 1])].filter(l => l.length > 1)
}
