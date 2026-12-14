import { difference, union, type MultiPolygon, type Polygon, type Ring } from '../clip'
import type { Pt } from '../geometry'
import * as trig from '../math'
import type { Reach } from './types'

const BAR_MIN_W = 60   // point bars from this width up
const FAN_STEP = (9 * Math.PI) / 180 // a round join is straight pieces of 9 degrees: its chords dip under 0.4 % of the radius
const EPS_RAD = 0.05
const HINGE_M = 0.25 // half the length of the strip over a join
const DISC = 12        // vertices per round join

/** Catmull-Rom densify, only where the chord sagitta (about L * turn / 4) exceeds detailM / 8 (detailM / 4 left a 10 m sector bank up to 4.4 m off the 1 m one at a pond neck, T2b: the battlemap must stay within 3 m of the sector's shoreline): meanders are already smooth, so usually not at all. Widths linear. */
function densify(c: Pt[], w: number[], detailM: number): { c: Pt[]; w: number[] } {
  const oc: Pt[] = [c[0]], ow = [w[0]]
  const head = (i: number) => trig.atan2(c[i + 1].y - c[i].y, c[i + 1].x - c[i].x)
  for (let i = 0; i + 1 < c.length; i++) {
    const p0 = c[Math.max(0, i - 1)], p1 = c[i], p2 = c[i + 1], p3 = c[Math.min(c.length - 1, i + 2)]
    const L = trig.hypot(p2.x - p1.x, p2.y - p1.y)
    let turn = 0
    for (const j of [i - 1, i + 1]) if (j >= 0 && j + 1 < c.length) { let d = Math.abs(head(j) - head(i)); if (d > Math.PI) d = 2 * Math.PI - d; turn = Math.max(turn, d) }
    const m = L > 0 ? Math.max(1, Math.min(Math.ceil(L / detailM), Math.ceil(Math.sqrt((L * turn / 4) / (detailM / 8))))) : 0 // at least p2 itself
    for (let j = 1; j <= m; j++) {
      const t = j / m, t2 = t * t, t3 = t2 * t
      const f = (a: number, b: number, c2: number, d: number) => 0.5 * (2 * b + (c2 - a) * t + (2 * a - 5 * b + 4 * c2 - d) * t2 + (3 * b - a - 3 * c2 + d) * t3)
      oc.push(j === m ? p2 : { x: f(p0.x, p1.x, p2.x, p3.x), y: f(p0.y, p1.y, p2.y, p3.y) })
      ow.push(w[i] + (w[i + 1] - w[i]) * t)
    }
  }
  return { c: oc, w: ow }
}

/** inner-bank land holes on the coarse stations: one lens per bend (run of constant turning sign) where the river is wide; `mid` is the coarse station index */
function pointBars(c: Pt[], w: number[]): { mid: number; ring: Ring }[] {
  const bars: { mid: number; ring: Ring }[] = []
  if (c.length < 3) return bars // a two-station reach has no bend
  const turn = (i: number) => (c[i].x - c[i - 1].x) * (c[i + 1].y - c[i].y) - (c[i].y - c[i - 1].y) * (c[i + 1].x - c[i].x)
  let start = 1, sign = Math.sign(turn(1))
  for (let i = 2; i <= c.length - 1; i++) {
    const sg = i < c.length - 1 ? Math.sign(turn(i)) : 0
    if (sg === sign && sg !== 0) continue
    const mid = (start + i - 1) >> 1, W = w[mid]
    if (sign !== 0 && W >= BAR_MIN_W && i - start >= 3) {
      const a = c[mid - 1], b = c[mid + 1], len = trig.hypot(b.x - a.x, b.y - a.y) || 1
      const tx = (b.x - a.x) / len, ty = (b.y - a.y) / len
      // the inner bank is on the side the river turns towards: +normal (-ty, tx) for cross > 0
      const nx = -ty * sign, ny = tx * sign
      const arcs = Math.min(1.2 * W, 0.6 * trig.hypot(c[i - 1].x - c[start].x, c[i - 1].y - c[start].y))
      // narrowest width under the lens, so a narrowing reach cannot push it through the bank
      let Wm = W
      for (const dir of [-1, 1]) for (let j = mid, run = 0; j + dir >= 0 && j + dir < c.length && run < arcs / 2; j += dir) { run += trig.hypot(c[j + dir].x - c[j].x, c[j + dir].y - c[j].y); Wm = Math.min(Wm, w[j + dir]) }
      const off = 0.5 * Wm * 0.7, hw = 0.5 * Wm * 0.14 // spans 0.56..0.84 of the half-width, clear of the bank
      const ring: Ring = []
      for (let j = 0; j < 8; j++) {
        const ang = (2 * Math.PI * j) / 8, ca = trig.cos(ang) * arcs / 2, sa = off + trig.sin(ang) * hw
        ring.push([c[mid].x + tx * ca + nx * sa, c[mid].y + ty * ca + ny * sa])
      }
      ring.push([...ring[0]])
      bars.push({ mid, ring })
    }
    start = i; sign = sg
  }
  return bars
}

const disc = (p: Pt, r: number): Polygon => [Array.from({ length: DISC + 1 }, (_, j): [number, number] => {
  const a = (2 * Math.PI * (j % DISC)) / DISC
  return [p.x + r * trig.cos(a), p.y + r * trig.sin(a)]
})]

/**
 * Water polygon of a reach at detailM: one flat union of a trapezoid per segment and a disc per vertex
 * (round joins, exact radius at every station), point bars cut out as holes. Widths already carry the
 * bend/crossover factors. `range` is a station index range (inclusive) for callers that need a window only;
 * bars follow their coarse station, so the polygon does not depend on detailM for them.
 * Throws if the union is not a single polygon (WaterBody.poly cannot hold several).
 */
export function reachPolygon(r: Reach, detailM: number, range?: { from: number; to: number }): Polygon {
  const water = reachWater(r, detailM, range)
  if (water.length > 1) throw new Error(`reach ${r.id}: water union has ${water.length} pieces`)
  return water[0] ?? []
}

/** `reachPolygon` without the single-piece rule: a station range can come out in several pieces (a tight meander pinching a chunk) */
export function reachWater(r: Reach, detailM: number, range?: { from: number; to: number }): MultiPolygon {
  const from = Math.max(0, range?.from ?? 0), to = Math.min(r.centre.length - 1, range?.to ?? r.centre.length - 1)
  if (to - from < 1) return []
  const cc = r.centre.slice(from, to + 1), cw = r.widthM.slice(from, to + 1)
  const { c, w } = densify(cc, cw, detailM)
  const parts: Polygon[] = []
  // a trapezoid per segment; at every join a fan of exact radius from one trapezoid's corner to the next one's (a disc polygon dips up to 3.4 % of the radius between its vertices, and a trapezoid corner stuck out of that dip as a knob on the bank every station); a half disc caps each end
  const dirs: { i: number; ang: number; nx: number; ny: number }[] = []
  for (let i = 0; i + 1 < c.length; i++) {
    const a = c[i], b = c[i + 1], len = trig.hypot(b.x - a.x, b.y - a.y)
    if (len < 1e-9) continue
    const nx = -(b.y - a.y) / len, ny = (b.x - a.x) / len, ra = w[i] / 2, rb = w[i + 1] / 2
    dirs.push({ i, ang: trig.atan2(b.y - a.y, b.x - a.x), nx, ny })
    parts.push([[[a.x + nx * ra, a.y + ny * ra], [b.x + nx * rb, b.y + ny * rb], [b.x - nx * rb, b.y - ny * rb], [a.x - nx * ra, a.y - ny * ra], [a.x + nx * ra, a.y + ny * ra]]])
  }
  // an arc of exact radius about `at` from corner `p0` to corner `p1` (the trapezoids' own corner points), `sweep` radians from angle `from`; it runs on EPS_RAD into the trapezoids at both ends, so no rounding gap can leave a hairline slit between the pieces in the union
  const fan = (at: Pt, r: number, from: number, sweep: number, p0: [number, number], p1: [number, number]): void => {
    const steps = Math.max(1, Math.ceil(Math.abs(sweep) / FAN_STEP)), sg = Math.sign(sweep), pt = (t: number): [number, number] => [at.x + r * trig.cos(t), at.y + r * trig.sin(t)]
    const ring: Ring = [[at.x, at.y], pt(from - sg * EPS_RAD), p0]
    for (let k = 1; k < steps; k++) ring.push(pt(from + (sweep * k) / steps))
    ring.push(p1, pt(from + sweep + sg * EPS_RAD), [at.x, at.y]); parts.push([sweep < 0 ? ring.reverse() : ring])
  }
  const corner = (at: Pt, r: number, d: { nx: number; ny: number }, side: number): [number, number] => [at.x + side * d.nx * r, at.y + side * d.ny * r]
  if (!dirs.length) parts.push(disc(c[0], w[0] / 2))
  else {
    const first = dirs[0], last = dirs.at(-1)!, a0 = c[first.i], a1 = c[last.i + 1], r0 = w[first.i] / 2, r1 = w[last.i + 1] / 2
    parts.push(disc(a0, r0 / 2), disc(a1, r1 / 2))
    fan(a0, r0, first.ang + Math.PI / 2, Math.PI, corner(a0, r0, first, 1), corner(a0, r0, first, -1)) // start cap
    fan(a1, r1, last.ang - Math.PI / 2, Math.PI, corner(a1, r1, last, -1), corner(a1, r1, last, 1)) // end cap
    for (let k = 1; k < dirs.length; k++) {
      const p = dirs[k - 1], q = dirs[k], at = c[q.i], r = w[q.i] / 2
      let d = q.ang - p.ang; d -= 2 * Math.PI * Math.round(d / (2 * Math.PI))
      parts.push(disc(at, r / 2)) // solid ground under the hinge of the pieces: inside the water anyway, it keeps rounding from opening a pinhole where their edges meet
      if (Math.abs(d) < 0.02) { // (and only there: past that the pieces overlap on the inner side and the fan covers the outer)
      const tx = -p.ny * HINGE_M, ty = p.nx * HINGE_M // and a strip across the whole width: the end edges of two almost straight pieces coincide, and rounding leaves a hairline slit along them (a 15 m spur of the bank)
      parts.push([[[at.x + p.nx * r - tx, at.y + p.ny * r - ty], [at.x + p.nx * r + tx, at.y + p.ny * r + ty], [at.x - p.nx * r + tx, at.y - p.ny * r + ty], [at.x - p.nx * r - tx, at.y - p.ny * r - ty], [at.x + p.nx * r - tx, at.y + p.ny * r - ty]]])
      }
      if (Math.abs(d) < 1e-3) continue // under 0.06 degrees the corners are 3 cm apart at 50 m radius: no fan
      const side = d > 0 ? -1 : 1 // the outer side of the turn: the inner one is covered by both trapezoids
      fan(at, r, p.ang + side * Math.PI / 2, d, corner(at, r, p, side), corner(at, r, q, side))
    }
  }
  let water = union(parts[0], ...parts.slice(1))
  // lens bars span many stations, so every chunk that overlaps one cuts it whole (the chunks' union then keeps the hole)
  const holes: Ring[] = (r.bars ?? []).filter(b => b.hi >= from && b.lo <= to).map(b => b.ring)
  if (r.widthM.some(x => x >= BAR_MIN_W) && r.programme !== 'confined-valley' && r.programme !== 'braided' && r.programme !== 'canalised') {
    holes.push(...pointBars(r.centre, r.widthM).filter(b => b.mid >= from && b.mid <= to).map(b => b.ring))
  }
  return holes.length ? difference(water, ...holes.map(h => [h])) : water
}
