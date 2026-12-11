import type { Pt } from '../geometry'
import * as trig from '../math'
import { hashSeed, mulberry32 } from '../rng'

/** the sector's detail: levels finer than this never reach a sector, so their displacement is capped (see refine) to keep the battlemap shoreline within about 20 m x FINE_CAP = 1.6 m of the sector's (T2b) */
const SECTOR_DETAIL_M = 10
const FINE_CAP = 0.08

export interface RefineOpts {
  downToM: number
  /** roughness exponent: each level's displacement is 2^-H times the previous one */
  H: number
  /** absolute displacement amplitude in metres at level 1 (the first midpoint of a segment) */
  ampM: number
  closed?: boolean
  /** index of line[0]'s first segment within the feature: lets a sub-range of a feature refine identically to the whole */
  firstSeg?: number
}

/**
 * Midpoint displacement per original segment. Level k halves each sub-segment and draws from
 * hashSeed(seed, featureId, segIndex, k), so original vertices and coarser levels never move when finer
 * levels are added, and refining any run of whole segments (with firstSeg) reproduces the whole-line result.
 */
export function refine(line: Pt[], featureId: string, seed: number, opts: RefineOpts): Pt[] {
  const n = line.length, segs = opts.closed ? n : n - 1
  if (segs < 1) return line.slice()
  const out: Pt[] = [line[0]], ratio = 2 ** -opts.H
  for (let s = 0; s < segs; s++) {
    const b = line[(s + 1) % n]
    let pts = [line[s], b]
    const L0 = trig.hypot(b.x - line[s].x, b.y - line[s].y)
    for (let k = 1; L0 / 2 ** (k - 1) > opts.downToM; k++) {
      const rng = mulberry32(hashSeed(seed, featureId, s + (opts.firstSeg ?? 0), k))
      const next: Pt[] = [pts[0]]
      const nominal = L0 / 2 ** (k - 1), amp = opts.ampM * ratio ** (k - 1)
      for (let i = 1; i < pts.length; i++) {
        const p = pts[i - 1], q = pts[i]
        const dx = q.x - p.x, dy = q.y - p.y, len = trig.hypot(dx, dy) || 1
        const d = (rng.next() * 2 - 1) * (nominal <= SECTOR_DETAIL_M ? Math.min(amp, FINE_CAP * len) : k === 1 && L0 < amp / 4 ? Math.min(amp, L0 / 2) : amp) // a stub (under a quarter of the amplitude) bulges by half its length at most: a stretch end is not a spike
        next.push({ x: (p.x + q.x) / 2 - (dy / len) * d, y: (p.y + q.y) / 2 + (dx / len) * d }, q)
      }
      pts = next
    }
    for (let i = 1; i < pts.length; i++) out.push(pts[i])
  }
  return out
}
