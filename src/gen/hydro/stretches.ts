import { polylineLength, type Pt } from '../geometry'
import * as trig from '../math'
import { mulberry32 } from '../rng'

type Rng = ReturnType<typeof mulberry32>
const hyp = (a: Pt, b: Pt) => trig.hypot(a.x - b.x, a.y - b.y)

export const SUB_MIN_M = 300
export const SUB_MAX_M = 1150 // a built sub-stretch is about 4 % longer than its chord: under 1200 m drawn
export const PIECE_MIN_M = 50
export const PIECE_MAX_M = 150
/** cos 20 deg: a built line never turns more than 20 degrees between consecutive pieces */
export const COS_TURN = 0.9396926
const STEP_M = 10

/** arc lengths (ascending) that cut a stretch of `total` m into sub-stretches of 300-1200 m */
export function subCuts(total: number, rng: Rng): number[] {
  const cuts: number[] = []
  let pos = 0
  while (total - pos > SUB_MAX_M) {
    let len = SUB_MIN_M + (SUB_MAX_M - SUB_MIN_M) * rng.next()
    if (total - pos - len < SUB_MIN_M) len = total - pos - SUB_MIN_M
    pos += len; cuts.push(pos)
  }
  return cuts
}

/** the polyline cut at the given arc lengths; the cut points are inserted, so pieces share their end points exactly */
export function splitAt(line: Pt[], cuts: number[]): Pt[][] {
  const out: Pt[][] = []
  let cur: Pt[] = [line[0]], acc = 0, k = 0
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], l = hyp(a, b)
    while (k < cuts.length && cuts[k] <= acc + l && l > 0) {
      const t = (cuts[k] - acc) / l, p = t * l < 1 ? a : (1 - t) * l < 1 ? b : { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t } // a cut within 1 m of a vertex takes the vertex: no stub
      if (p !== cur.at(-1)) cur.push(p)
      out.push(cur); cur = [p]; k++
    }
    if (hyp(b, cur.at(-1)!) > 1e-6) cur.push(b)
    acc += l
  }
  out.push(cur)
  return out
}

/** the line resampled at equal arc-length steps of about `step` m (ends kept) */
function resampleEven(line: Pt[], step: number): Pt[] {
  const total = polylineLength(line), n = Math.max(2, Math.round(total / step)), out: Pt[] = [line[0]]
  let i = 1, acc = 0
  for (let k = 1; k < n; k++) {
    const want = (total * k) / n
    while (i < line.length - 1 && acc + hyp(line[i - 1], line[i]) < want) { acc += hyp(line[i - 1], line[i]); i++ }
    const a = line[i - 1], b = line[i], l = hyp(a, b) || 1, t = Math.min(1, Math.max(0, (want - acc) / l))
    out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
  }
  out.push(line.at(-1)!)
  return out
}

/** Laplacian smoothing, `rounds` passes at half strength: a corner spreads over about 2 sqrt(rounds / 2) steps of 10 m; ends fixed */
function smooth(p: Pt[], rounds: number): Pt[] {
  let cur = p.map(q => ({ ...q }))
  for (let r = 0; r < rounds; r++) {
    const nx = cur.map(q => ({ ...q }))
    for (let i = 1; i + 1 < cur.length; i++) { nx[i].x += 0.5 * ((cur[i - 1].x + cur[i + 1].x) / 2 - cur[i].x); nx[i].y += 0.5 * ((cur[i - 1].y + cur[i + 1].y) / 2 - cur[i].y) }
    cur = nx
  }
  return cur
}

const MOUTH_REACH_M = 250 // a river end this close to the line pulls it inland, over this half-width
const MOUTH_MARGIN_M = 8  // and ends this far inside the sea

/** A river that met the coast must still meet the built shore: where its last point lies on the land side of the line the line moves inland past it (a cosine bump over 250 m each way, the ends of the run fixed). */
function clearMouths(p: Pt[], mouths: Pt[]): Pt[] {
  let cur = p
  for (const e of mouths) {
    let best = Infinity, at = 0, off = 0, foot = 0
    for (let i = 0; i + 1 < cur.length; i++) {
      const a = cur[i], b = cur[i + 1], dx = b.x - a.x, dy = b.y - a.y, l = hyp(a, b) || 1, t = Math.min(1, Math.max(0, ((e.x - a.x) * dx + (e.y - a.y) * dy) / (l * l))), qx = a.x + dx * t, qy = a.y + dy * t, d = hyp(e, { x: qx, y: qy })
      if (d < best) { best = d; at = i; foot = t; off = ((e.x - qx) * -dy + (e.y - qy) * dx) / l } // off: along the sea-side normal (left of travel)
    }
    if (best > MOUTH_REACH_M || off >= MOUTH_MARGIN_M) continue
    const shift = off - MOUTH_MARGIN_M, nxt = cur.map(q => ({ ...q })), acc = [0]
    for (let i = 1; i < cur.length; i++) acc.push(acc[i - 1] + hyp(cur[i], cur[i - 1]))
    const s0 = acc[at] + foot * (acc[at + 1] - acc[at])
    for (let i = 1; i + 1 < cur.length; i++) {
      const d = Math.abs(acc[i] - s0)
      if (d >= MOUTH_REACH_M) continue
      const a = cur[Math.max(0, i - 1)], b = cur[Math.min(cur.length - 1, i + 1)], l = hyp(a, b) || 1, w = 0.5 * (1 + trig.cos((Math.PI * d) / MOUTH_REACH_M))
      nxt[i].x += (-(b.y - a.y) / l) * shift * w; nxt[i].y += ((b.x - a.x) / l) * shift * w
    }
    cur = nxt
  }
  return cur
}

/** greedy pieces of 50-150 m (lengths drawn per piece) over a smooth evenly sampled line, each shortened until it turns by no more than 20 degrees from the one before; the last piece is never a stub */
function pieces(p: Pt[], rng: Rng): Pt[] {
  const last = p.length - 1, out = [p[0]], at = (i: number, j: number) => hyp(p[i], p[j])
  const turnOk = (i: number, j: number) => {
    if (out.length < 2) return true
    const a = out.at(-2)!, ax = p[i].x - a.x, ay = p[i].y - a.y, bx = p[j].x - p[i].x, by = p[j].y - p[i].y
    return (ax * bx + ay * by) >= COS_TURN * trig.hypot(ax, ay) * trig.hypot(bx, by)
  }
  let i = 0
  while (i < last) {
    const want = PIECE_MIN_M + (PIECE_MAX_M - PIECE_MIN_M) * rng.next()
    let j = i + 1
    while (j < last && at(i, j) < want) j++
    if (at(j, last) < PIECE_MIN_M) { // not a stub at the end: the rest in one piece, or the piece before it shortened
      if (at(i, last) <= PIECE_MAX_M) j = last
      else while (j > i + 1 && at(j, last) < PIECE_MIN_M) j--
    }
    while (j > i + 1 && !turnOk(i, j)) j-- // a bend takes shorter pieces
    out.push(p[j]); i = j
  }
  return out
}

/** the sharpest turn of a line as cos(turn): the smallest dot product of consecutive unit directions */
export function sharpestCos(l: Pt[]): number {
  let m = 1
  for (let i = 1; i + 1 < l.length; i++) {
    const ax = l[i].x - l[i - 1].x, ay = l[i].y - l[i - 1].y, bx = l[i + 1].x - l[i].x, by = l[i + 1].y - l[i].y
    m = Math.min(m, (ax * bx + ay * by) / ((trig.hypot(ax, ay) * trig.hypot(bx, by)) || 1))
  }
  return m
}

/**
 * A built shore from the (refined) natural line: smoothed until straight pieces of 50-150 m turn by no more than 20 degrees from one to the next,
 * then those pieces. Ends stay put. A line too short to hold two pieces is returned as its chord. `seed` draws the piece lengths.
 */
export function builtLine(dense: Pt[], seed: number, mouths: Pt[] = []): Pt[] {
  if (polylineLength(dense) < 2 * PIECE_MIN_M) return [dense[0], dense.at(-1)!]
  const even = resampleEven(dedupe(dense), STEP_M)
  let best: Pt[] = [], bestCos = -2
  for (let rounds = 8; rounds <= 1000; rounds = Math.ceil(rounds * 1.6)) {
    const cand = pieces(clearMouths(smooth(even, rounds), mouths), mulberry32(seed)), c = sharpestCos(cand)
    if (c > bestCos) { best = cand; bestCos = c }
    if (c >= COS_TURN) return dedupe(best)
  }
  for (let pass = 0; pass < 3 && sharpestCos(best) < COS_TURN; pass++) best = chamfer(best) // a corner the smoothing could not spread (next to a fixed end) becomes an arc
  return dedupe(best)
}

const dedupe = (l: Pt[]): Pt[] => l.filter((p, i) => i === 0 || hyp(p, l[i - 1]) > 0.01)

/** every corner turning more than 20 degrees becomes an arc (a quadratic curve over half the shorter edge each side) of pieces that turn about 9 degrees; pieces beside it stay as they were */
function chamfer(l: Pt[]): Pt[] {
  const out: Pt[] = [l[0]]
  for (let i = 1; i + 1 < l.length; i++) {
    const p = l[i - 1], q = l[i], r = l[i + 1], ax = q.x - p.x, ay = q.y - p.y, bx = r.x - q.x, by = r.y - q.y, la = trig.hypot(ax, ay), lb = trig.hypot(bx, by), cos = (ax * bx + ay * by) / ((la * lb) || 1)
    if (cos >= COS_TURN || la * lb === 0) { out.push(q); continue }
    const n = Math.max(2, Math.ceil(trig.atan2(Math.abs(ax * by - ay * bx), ax * bx + ay * by) / 0.157)), d = Math.min(la, lb) / 2
    const A = { x: q.x - (ax / la) * d, y: q.y - (ay / la) * d }, B = { x: q.x + (bx / lb) * d, y: q.y + (by / lb) * d }
    for (let k = 0; k <= n; k++) {
      const t = k / n, u = 1 - t
      out.push({ x: u * u * A.x + 2 * u * t * q.x + t * t * B.x, y: u * u * A.y + 2 * u * t * q.y + t * t * B.y })
    }
  }
  out.push(l.at(-1)!)
  return out
}
