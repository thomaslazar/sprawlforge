import { difference, union, type Geom } from '../clip'
import { ringArea, type Pt } from '../geometry'
import type { Rng } from '../rng'
import { solids, unionAll } from './layout'
import * as trig from '../math'

/** R57: parks per district by area in ha and sparseness (at most 3) */
export const parkCount = (ha: number, sparse: boolean): number => Math.min(3, (ha >= 40 ? 2 : ha >= 12 ? 1 : 0) + (sparse && ha >= 12 ? 1 : 0))


/** closed corner cutting: every vertex becomes the points at 1/4 and 3/4 of its two edges */
const chaikin = (pts: Pt[], passes: number): Pt[] => {
  let p = pts
  for (let k = 0; k < passes; k++) {
    const out: Pt[] = []
    for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; out.push({ x: 0.75 * a.x + 0.25 * b.x, y: 0.75 * a.y + 0.25 * b.y }, { x: 0.25 * a.x + 0.75 * b.x, y: 0.25 * a.y + 0.75 * b.y }) }
    p = out
  }
  return p
}

/** one rectangle of a lobed pond: length factor, width factor, turn side, turn angle, overlap with the one before */
export interface Lobe { lf: number; wf: number; sg: number; da: number; ov: number }

/** 2-4 lobes: width 0.15-0.35 of the length, each overlapping the one before by 25-40 % of its own length, turning 40-110 degrees */
export function drawLobes(rng: Rng): Lobe[] {
  return Array.from({ length: rng.int(2, 4) }, (_, i) => ({ lf: i ? 0.6 + rng.next() * 0.35 : 0.7 + rng.next() * 0.3, wf: 0.15 + rng.next() * 0.2, sg: rng.next() < 0.5 ? -1 : 1, da: (i ? 40 + rng.next() * 70 : rng.next() * 30) * (Math.PI / 180), ov: 0.25 + rng.next() * 0.15 }))
}

/**
 * A lobed pond (never an ellipse): the lobes' rectangles joined end to end from `c` (first one along `angle`), unioned, the biggest ring, corners cut once.
 * `len` scales every length. Null when fewer than two lobes survive (a lobe poking past the body by less than its own width is a stub and dropped).
 */
export function lobedPond(c: Pt, len: number, angle: number, lobes: Lobe[]): Pt[] | null {
  const lens: number[] = []
  lobes.forEach((l, i) => lens.push(i ? Math.max(lens[i - 1] * l.lf, 0.5 * lens[0]) : len * l.lf)) // no lobe under half the first
  const minW = Math.max(...lens.map((x, i) => x * lobes[i].wf)) / 2 // no lobe narrower than half the widest: a thinner one reads as a worm
  const ring = (p: Pt[]) => p.map((q) => [q.x, q.y] as [number, number])
  let cc = c, pl = 0, pa = 0
  const rects: Geom[] = []
  lobes.forEach((l, i) => {
    const ln = lens[i], wd = Math.max(l.wf * ln, minW)
    const na = i ? pa + l.sg * l.da : angle + l.sg * l.da, nc = i ? { x: cc.x + (pl / 2 - l.ov * ln) * trig.cos(pa), y: cc.y + (pl / 2 - l.ov * ln) * trig.sin(pa) } : cc, ca = trig.cos(na), sa = trig.sin(na)
    const g: Geom = [ring([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => ({ x: nc.x + (x * ln / 2) * ca - (y * wd / 2) * sa, y: nc.y + (x * ln / 2) * sa + (y * wd / 2) * ca })))]
    if (i && solids(difference(g, rects.reduce((u, r) => union(u, r)))).reduce((t, r) => t + Math.abs(ringArea(r)), 0) < wd * wd) return
    rects.push(g); cc = nc; pl = ln; pa = na
  })
  if (rects.length < 2) return null
  const rings = solids(unionAll(rects) as Array<[number, number][][]>)
  if (!rings.length) return null
  return chaikin(rings.reduce((a, b) => (Math.abs(ringArea(b)) > Math.abs(ringArea(a)) ? b : a)), 1)
}
