import { difference, stroke, union, type Polygon, type Ring } from '../clip'
import type { Pt } from '../geometry'
import * as trig from '../math'
import type { Reach } from './types'

const RUN_TOL = 0.04   // a run of one stroke: widths within 4 % of the run's first
const BAR_MIN_W = 60   // point bars from this width up

/** Catmull-Rom densify to at most detailM spacing, width interpolated linearly. Centres are already smooth meanders, so no displacement. */
function densify(c: Pt[], w: number[], detailM: number): { c: Pt[]; w: number[] } {
  const oc: Pt[] = [c[0]], ow = [w[0]]
  for (let i = 0; i + 1 < c.length; i++) {
    const p0 = c[Math.max(0, i - 1)], p1 = c[i], p2 = c[i + 1], p3 = c[Math.min(c.length - 1, i + 2)]
    const m = Math.ceil(trig.hypot(p2.x - p1.x, p2.y - p1.y) / detailM)
    for (let j = 1; j <= m; j++) {
      const t = j / m, t2 = t * t, t3 = t2 * t
      const f = (a: number, b: number, c2: number, d: number) => 0.5 * (2 * b + (c2 - a) * t + (2 * a - 5 * b + 4 * c2 - d) * t2 + (3 * b - a - 3 * c2 + d) * t3)
      oc.push(j === m ? p2 : { x: f(p0.x, p1.x, p2.x, p3.x), y: f(p0.y, p1.y, p2.y, p3.y) })
      ow.push(w[i] + (w[i + 1] - w[i]) * t)
    }
  }
  return { c: oc, w: ow }
}

/** inner-bank land holes: one lens per bend (run of constant turning sign) where the river is wide */
function pointBars(c: Pt[], w: number[]): Ring[] {
  const bars: Ring[] = []
  const turn = (i: number) => (c[i].x - c[i - 1].x) * (c[i + 1].y - c[i].y) - (c[i].y - c[i - 1].y) * (c[i + 1].x - c[i].x)
  let start = 1, sign = Math.sign(turn(1))
  for (let i = 2; i <= c.length - 1; i++) {
    const sg = i < c.length - 1 ? Math.sign(turn(i)) : 0
    if (sg === sign && sg !== 0) continue
    const mid = (start + i - 1) >> 1, W = w[mid]
    if (sign !== 0 && W >= BAR_MIN_W && i - start >= 3) {
      const a = c[Math.max(0, mid - 1)], b = c[Math.min(c.length - 1, mid + 1)], len = trig.hypot(b.x - a.x, b.y - a.y) || 1
      const tx = (b.x - a.x) / len, ty = (b.y - a.y) / len
      // left turn (cross > 0, y-down: clockwise on screen) has its inner bank on the +normal side of the heading
      const nx = -ty * sign, ny = tx * sign
      const arcs = Math.min(1.2 * W, 0.6 * trig.hypot(c[i - 1].x - c[start].x, c[i - 1].y - c[start].y))
      const off = 0.5 * W * 0.76, hw = 0.5 * W * 0.14 // spans 0.62..0.9 of the half-width, clear of the bank
      const ring: Ring = []
      for (let j = 0; j < 8; j++) {
        const ang = (2 * Math.PI * j) / 8, ca = trig.cos(ang) * arcs / 2, sa = off + trig.sin(ang) * hw
        ring.push([c[mid].x + tx * ca + nx * sa, c[mid].y + ty * ca + ny * sa])
      }
      ring.push([...ring[0]])
      bars.push(ring)
    }
    start = i; sign = sg
  }
  return bars
}

/**
 * Water polygon of a reach at detailM: strokes (round joins) over runs of near-equal width, unioned,
 * point bars cut out as holes. Widths already carry the bend/crossover factors. Largest polygon if the union splits.
 */
export function reachPolygon(r: Reach, detailM: number): Polygon {
  const { c, w } = densify(r.centre, r.widthM, detailM)
  const parts = []
  for (let a = 0; a < c.length - 1;) {
    let b = a + 1
    while (b < c.length - 1 && Math.abs(w[b + 1] - w[a]) <= RUN_TOL * w[a]) b++
    let sum = 0
    for (let k = a; k <= b; k++) sum += w[k]
    parts.push(stroke(c.slice(a, b + 1).map((p): [number, number] => [p.x, p.y]), sum / (b - a + 1) / 2))
    a = b
  }
  let water = union(parts[0], ...parts.slice(1))
  if (r.widthM.some(x => x >= BAR_MIN_W)) {
    const bars = pointBars(c, w)
    if (bars.length) water = difference(water, ...bars.map(b => [b]))
  }
  const area = (p: Polygon) => { let s = 0; const q = p[0]; for (let i = 0; i + 1 < q.length; i++) s += q[i][0] * q[i + 1][1] - q[i + 1][0] * q[i][1]; return Math.abs(s) }
  return water.reduce((m, p) => (area(p) > area(m) ? p : m), water[0] ?? [])
}
