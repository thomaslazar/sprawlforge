import { difference, inflate, intersection, stroke, union, type Geom } from '../clip'
import { pointInRings, ringArea, ringCentroid, type Pt } from '../geometry'
import type { Rng } from '../rng'
import { distToPolyline } from '../geometry'
import { fitBox, subBox } from './fitbox'
import { solids, type LotOut } from './layout'
import { simpleParts } from './strips'
import * as trig from '../math'

const ring = (p: Pt[]) => p.map((q) => [q.x, q.y] as [number, number])
const geom = (p: Pt[]): Geom => [ring(p)]
const distToRing = (p: Pt, r: Pt[]) => distToPolyline(p, [...r, r[0]])
const MIN_AREA = 0.5, CLEAR = 3, TREE_SPACE = 3, TRIES = 30
// R58: spots for the pond (first SPOTS) and the pavilion (PAV_SPOTS: those, then the four side midpoints and four corners of the outer band, half + 1 m + 0.3 x 6 m in from the box edge)
const SPOTS = 9, PAV_SPOTS = 17, LOOP_INSET = 0.25, MIN_SIDE = 40, SHRINK = [1, 0.75, 0.5, 0.35], RHO = 6, TOL = 0.4

/** R57: parks per district by area in ha and sparseness (at most 3) */
export const parkCount = (ha: number, sparse: boolean): number => Math.min(3, (ha >= 40 ? 2 : ha >= 12 ? 1 : 0) + (sparse && ha >= 12 ? 1 : 0))

/** Douglas-Peucker (tolerance in m) on an open chain; kept points are on the chain */
const dp = (t: Pt[], tol: number): Pt[] => {
  const dev = (p: Pt, a: Pt, b: Pt) => { const l = trig.hypot(b.x - a.x, b.y - a.y) || 1; return Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / l }
  const keep = (a: number, b: number): Pt[] => { let k = -1, m = tol; for (let i = a + 1; i < b; i++) { const d = dev(t[i], t[a], t[b]); if (d > m) { m = d; k = i } } return k < 0 ? [] : [...keep(a, k), t[k], ...keep(k, b)] }
  return [t[0], ...keep(0, t.length - 1), t[t.length - 1]]
}
/** a closed ring with the points that deviate < tol from the chord of their neighbours dropped: the shore has 40-100 points and the offset unions cost per point */
const simplify = (r: Pt[], tol: number): Pt[] => {
  const far = r.reduce((b, p, i) => (trig.hypot(p.x - r[0].x, p.y - r[0].y) > trig.hypot(r[b].x - r[0].x, r[b].y - r[0].y) ? i : b), 0)
  return [...dp(r.slice(0, far + 1), tol), ...dp([...r.slice(far), r[0]], tol).slice(1, -1)]
}

/** closed (ring) or open (polyline, ends kept) corner cutting: every vertex becomes the points at 1/4 and 3/4 of its two edges */
const chaikin = (pts: Pt[], closed: boolean, passes = 2): Pt[] => {
  let p = pts
  for (let k = 0; k < passes; k++) {
    const out: Pt[] = closed ? [] : [p[0]], n = closed ? p.length : p.length - 1
    for (let i = 0; i < n; i++) { const a = p[i], b = p[(i + 1) % p.length]; out.push({ x: 0.75 * a.x + 0.25 * b.x, y: 0.75 * a.y + 0.25 * b.y }, { x: 0.25 * a.x + 0.75 * b.x, y: 0.25 * a.y + 0.75 * b.y }) }
    if (!closed) out.push(p[p.length - 1])
    p = out
  }
  return p
}

/**
 * R58: the contents of a park area in its fit-box frame (the fit box of the area against its longest edge). Each park draws a programme first (weights 0.25 / 0.25 / 0.20 / 0.15 / 0.15, normalised over what the box allows):
 * `lake` (box >= 80 x 80: a lobed pond inside a shore loop inflated 5..9 m, a full ring or, in a compact park, half a ring), `meadow` (no pond, a hub point near the centre, with chance 0.5 an 8 m plaza on it), `formal` (box >= 60 x 60: a
 * 4 m ring inset 0.25 w x 0.25 d with rounded corners, the lobed pond inside with chance 0.5), `grove` (no pond, many large clusters, a hub point), `pitch` (box >= 70 x 50: a 60 x 40 m pitch, 40 x 25 m in a box under 90 x 60,
 * centred, drawn as the outline and the halfway line in `details`, with a 3 m loop round it 6..10 m off, rounded corners; 2-3 tree clusters). A lake that fits no pond continues as a meadow.
 * Paths (every programme, one network step): n = clamp(round(perimeter / 80), 3, 12) entrances (2..6 when the short side is under 40 m), spread evenly round the perimeter with jitter, 10 m off the corners and 20 m apart.
 * A long park (long / short side >= 1.8, or short side < 40 m) gets a spine (4 m, 3 m when narrow): from the entrance nearest one end of the long axis to the one nearest the other, through a waypoint every 80 m shifted sideways
 * 0.1..0.2 short sides with alternating sign, two Chaikin passes, cut by the hub's inner edge (pond, ring, pitch) so the loop carries it round; every other entrance gets a 3 m rib to the nearest spine or hub point (two ribs on
 * opposite sides within 15 m of each other share one join). A compact park draws a star (0.6; always for lake, formal, pitch): every entrance to the hub (the loop, the ring, the hub point), or a web: entrance i to i + n/2,
 * the odd one to the nearest path. A path that would overlap an earlier lot's 5 m inflation by over 230 m2 tries other targets, so no two paths run side by side. Lots: `plaza` strips (each less what is before it, the orphan
 * pieces dropped so the network is one piece), `pool` pond, `green` rest, `details`: the pitch, the pavilion (when asked) and the Ø 2 m hexagon trees. Also returns the entrances, the path centrelines, the spine, the hub and the network kind.
 * Draws in order: the programme; formal: the pond chance, the lobes; lake: the start spot, the lobes, the shore offset, the ring chance, the half-ring angle (half ring only); pitch: the loop offset; meadow and grove: the hub shift
 * (two), the plaza chance (meadow); the entrances (start, then one per entrance); a compact park: the star / web chance; a long park: the first sideways sign and one size per waypoint; per path the bend (sign, size).
 * Then the pavilion shape and start 0..16 (the nine spots, then the eight outer-band points; a formal park without a pond tries its centre first; only with a pavilion), the trees: the cluster count, per cluster its centre (up
 * to 30 tries; a meadow keeps it, and its scattered trees, within 25 m of the edge), radius and per tree up to 30 tries (angle, radius), then the scattered trees (one per 600 m² of green for lake and formal, 1 000 meadow
 * and pitch, 300 grove; up to 30 tries each: x, y).
 */
type Kind = 'lake' | 'meadow' | 'formal' | 'grove' | 'pitch'
const KINDS: [Kind, number][] = [['lake', 0.25], ['meadow', 0.25], ['formal', 0.2], ['grove', 0.15], ['pitch', 0.15]]
// trees per programme: cluster count, radius range (m), m² of green per scattered tree (0: none), cap, centre within this distance of the edge
const TREES: Record<Kind, { c: [number, number]; r: [number, number]; scatter: number; cap: number; edge?: number }> = {
  lake: { c: [3, 6], r: [8, 20], scatter: 600, cap: 200 }, formal: { c: [3, 6], r: [8, 20], scatter: 600, cap: 200 },
  meadow: { c: [2, 4], r: [8, 20], scatter: 1000, cap: 200, edge: 25 }, grove: { c: [6, 10], r: [10, 20], scatter: 300, cap: 300 },
  pitch: { c: [2, 3], r: [8, 20], scatter: 1000, cap: 200 },
}
export function parkContents(area: Pt[], rng: Rng, o: { pavilion: boolean; anchors?: Pt[] }): { lots: LotOut[]; details: Pt[][]; kind: Kind; entrances: Pt[]; lines: Pt[][]; spine?: Pt[]; hub?: Pt; net: 'spine' | 'star' | 'web' } {
  const draw0 = rng.next()
  const [ea, eb] = area.map((p, i): [Pt, Pt] => [p, area[(i + 1) % area.length]]).reduce((x, y) => (trig.hypot(y[1].x - y[0].x, y[1].y - y[0].y) > trig.hypot(x[1].x - x[0].x, x[1].y - x[0].y) ? y : x))
  const box = fitBox(area, [ea, eb]), at = (x: number, y: number) => subBox(box, x, y, 0, 0).origin, world = (r: Pt[]) => r.map((p) => at(p.x, p.y))
  const u = { x: trig.cos(box.angle), y: trig.sin(box.angle) }
  const q = area.map((p) => ({ x: (p.x - box.origin.x) * u.x + (p.y - box.origin.y) * u.y, y: -(p.x - box.origin.x) * u.y + (p.y - box.origin.y) * u.x }))
  const x0 = Math.min(...q.map((p) => p.x)) - 1, x1 = Math.max(...q.map((p) => p.x)) + 1, y0 = Math.min(...q.map((p) => p.y)) - 1, y1 = Math.max(...q.map((p) => p.y)) + 1
  const cx = box.w / 2, cy = box.d / 2, S = Math.min(box.w, box.d), L = Math.max(box.w, box.d), small = S < MIN_SIDE
  const allowed = (k: Kind) => (k === 'lake' ? S >= 80 : k === 'formal' ? S >= 60 : k === 'pitch' ? L >= 70 && S >= 50 : true)
  const opts = KINDS.filter(([k]) => allowed(k))
  let kind: Kind = opts[opts.length - 1][0], rest = draw0 * opts.reduce((t, [, w]) => t + w, 0)
  for (const [k, w] of opts) { if (rest < w) { kind = k; break } rest -= w }
  const formal = kind === 'formal', h = (formal ? 4 : 3) / 2
  const rect = (ax: number, ay: number, bx: number, by: number): Pt[] => [{ x: ax, y: ay }, { x: bx, y: ay }, { x: bx, y: by }, { x: ax, y: by }]
  const G = (r: Pt[]): Geom => geom(world(r))
  const areaG = geom(area)
  const rrect = (ax: number, ay: number, bx: number, by: number, r: number): Pt[] => [[bx - r, by - r, 0], [ax + r, by - r, 1], [ax + r, ay + r, 2], [bx - r, ay + r, 3]].flatMap(([mx, my, qd]) => Array.from({ length: 7 }, (_, j) => ({ x: mx + r * trig.cos((Math.PI / 2) * (qd + j / 6)), y: my + r * trig.sin((Math.PI / 2) * (qd + j / 6)) })))
  const bend = (a: Pt, b: Pt, sg: number, mag: number): Pt[] => { // entrance a to target b through a midpoint shifted sideways by mag of the distance; two corner cuts; straight under 10 m
    const l = trig.hypot(b.x - a.x, b.y - a.y)
    if (l < 10) return [a, b]
    const m = { x: (a.x + b.x) / 2 - ((b.y - a.y) / l) * sg * mag * l, y: (a.y + b.y) / 2 + ((b.x - a.x) / l) * sg * mag * l }
    return chaikin([a, m, b], false)
  }
  const bendDraw = () => { const sg = rng.next() < 0.5 ? -1 : 1; return { sg, mag: 0.1 + rng.next() * 0.15 } }
  const hr = 1.5, hs = small ? 1.5 : 2 // half widths: ribs and star paths 3 m, the spine 4 m (3 m in a narrow park), the hub 3 m (4 m for the formal ring)
  const strokeG = (line: Pt[], w: number): Geom => stroke(ring(line), w)
  const lobeDraws: { lf: number; wf: number; sg: number; da: number; ov: number }[] = []
  // 2-4 rectangles along a bent spine (user's rule; the brief said 3-6; the formal figure reads three draws): width 0.15-0.35 of the length, each overlapping the one before by 25-40 % of its own length, turning 40-110 degrees (the formal basin turns 90 exactly)
  const drawLobes = () => {
    for (let n = Math.max(rng.int(2, 4), formal ? 3 : 0), i = 0; i < n; i++) { const lf = i ? 0.6 + rng.next() * 0.35 : 0.7 + rng.next() * 0.3, wf = 0.15 + rng.next() * 0.2, sg = rng.next() < 0.5 ? -1 : 1, da = (i ? 40 + rng.next() * 70 : rng.next() * 30) * (Math.PI / 180), ov = 0.25 + rng.next() * 0.15; lobeDraws.push({ lf, wf, sg, da, ov }) }
  }
  // the formal basin: one clear figure in the middle of the ring, right angles only, no smoothing. Four figures: a rectangle, a rectangle with a cross arm, an L in one corner, two parallel arms joined at one end (fill 40-60 % of the inside of the ring)
  const formalFigure = (f: number): Pt[] | null => {
    const m = h + CLEAR + 0.3, x0 = LOOP_INSET * box.w + m, x1 = box.w - LOOP_INSET * box.w - m, y0 = LOOP_INSET * box.d + m, y1 = box.d - LOOP_INSET * box.d - m
    const W = (x1 - x0) * f, D = (y1 - y0) * f, k = (lobeDraws[0].sg > 0 ? 2 : 0) + (lobeDraws[1].sg > 0 ? 1 : 0), u = lobeDraws[2].lf // u 0.7..1.0
    const R = (ax: number, ay: number, bx: number, by: number): Geom => [ring(rect(ax, ay, bx, by))]
    const X = cx - W / 2, Y = cy - D / 2
    const parts: Geom[] = k === 0 ? [R(cx - 0.45 * W * u, cy - 0.4 * D * u, cx + 0.45 * W * u, cy + 0.4 * D * u)]
      : k === 1 ? [R(cx - W / 2, cy - 0.17 * D, cx + W / 2, cy + 0.17 * D), R(cx - 0.17 * W, cy - D / 2, cx + 0.17 * W, cy + D / 2)]
      : k === 2 ? [R(X, (lobeDraws[0].sg * lobeDraws[2].sg) > 0 ? Y : Y + 0.6 * D, X + W, (lobeDraws[0].sg * lobeDraws[2].sg) > 0 ? Y + 0.4 * D : Y + D), R(lobeDraws[2].sg > 0 ? X : X + 0.6 * W, Y, lobeDraws[2].sg > 0 ? X + 0.4 * W : X + W, Y + D)]
      : [R(X, Y, X + W, Y + 0.3 * D), R(X, Y + 0.7 * D, X + W, Y + D), R(X, Y, X + 0.3 * W, Y + D)]
    const rings = solids(parts.reduce((a, b) => union(a, b), parts[0]) as Array<[number, number][][]>)
    return rings.length ? world(rings.reduce((a, b) => (Math.abs(ringArea(b)) > Math.abs(ringArea(a)) ? b : a))) : null
  }
  // the lobed shore at spot (mx, my), every length scaled by f: rotated rectangles joined end to end, unioned, the largest ring, one corner cut (none for the formal basin: its rectangles turn 90 degrees, so every corner stays right-angled)
  const lobed = (f: number, mx: number, my: number): Pt[] | null => {
    if (formal) return formalFigure(f)
    const A = 2 * Math.max(0.2 * box.w, 0.16 * box.d), long = 0.2 * box.w >= 0.16 * box.d ? 0 : Math.PI / 2
    const lens: number[] = []
    lobeDraws.forEach((l, i) => lens.push(i ? Math.max(lens[i - 1] * l.lf, 0.5 * lens[0]) : f * l.lf * A)) // no lobe under half the first
    const minW = Math.max(...lens.map((x, i) => x * lobeDraws[i].wf)) / 2 // no lobe narrower than half the widest: a thinner one reads as a worm (Task 22 fix round 1)
    let c = { x: mx, y: my }, pl = 0, pa = 0
    const rects: Geom[] = []
    lobeDraws.forEach((l, i) => {
      const len = lens[i], wd = Math.max(l.wf * len, minW)
      const na = i ? pa + l.sg * l.da : long + l.sg * l.da, nc = i ? { x: c.x + (pl / 2 - l.ov * len) * trig.cos(pa), y: c.y + (pl / 2 - l.ov * len) * trig.sin(pa) } : c, ca = trig.cos(na), sa = trig.sin(na)
      const g: Geom = [ring([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => ({ x: nc.x + (x * len / 2) * ca - (y * wd / 2) * sa, y: nc.y + (x * len / 2) * sa + (y * wd / 2) * ca })))]
      // a lobe that pokes past the body by less than its own width is a stub: dropped
      if (i && solids(difference(g, rects.reduce((u, r) => union(u, r)))).reduce((t, r) => t + Math.abs(ringArea(r)), 0) < wd * wd) return
      rects.push(g); c = nc; pl = len; pa = na
    })
    const rings = solids(rects.reduce((a, b) => union(a, b)) as Array<[number, number][][]>)
    if (!rings.length) return null
    const big = rings.reduce((a, b) => (Math.abs(ringArea(b)) > Math.abs(ringArea(a)) ? b : a))
    return world(formal ? big : chaikin(big, true, 1))
  }
  const spot = (k: number): [number, number] => k < 4 ? [(k % 2 ? 3 : 1) * (box.w / 4), (k < 2 ? 1 : 3) * (box.d / 4)] : k === 4 ? [cx, cy] : [[cx, box.d / 4], [cx, 3 * box.d / 4], [box.w / 4, cy], [3 * box.w / 4, cy]][k - 5] as [number, number]
  const outside = (r: Pt[]) => solids(difference(geom(r), areaG)).reduce((t, x) => t + Math.abs(ringArea(x)), 0) // m² of the ring beyond the area (a reflex corner can poke between two vertices)
  const edgeOk = (r: Pt[], margin: number) => r.every((p) => pointInRings(p, [area]) && distToRing(p, area) >= margin) && outside(r) < 1


  let strips: Geom[] = [], pond: Pt[] | null = null, pitchR: Pt[] | null = null, pitchLine: Pt[] | null = null, pitchIn: Pt[] | null = null
  const bendIn = (a: Pt, b: Pt, bd: { sg: number; mag: number }): Pt[] => { // the bent path when it stays in the area, else bent the other way, else straight (entrances on one edge)
    for (const sg of [bd.sg, -bd.sg]) { const pl = bend(a, b, sg, bd.mag); if (pl.slice(1, -1).every((p) => pointInRings(p, [area]))) return pl }
    return [a, b]
  }
  const axisEnds = () => { // the area edge crossings of the long axis through the box centre, in the box frame
    const alongX = box.w >= box.d, ts: number[] = []
    for (let i = 0; i < q.length; i++) {
      const a = q[i], b = q[(i + 1) % q.length], [pa, pb, ca, cb, c0] = alongX ? [a.y, b.y, a.x, b.x, cy] : [a.x, b.x, a.y, b.y, cx]
      if (pa !== pb && pa > c0 !== pb > c0) ts.push(ca + ((c0 - pa) / (pb - pa)) * (cb - ca))
    }
    return ts.length ? { lo: Math.min(...ts), hi: Math.max(...ts), alongX } : null // the axis misses the area (a sliver): no spine
  }
  const perim = area.map((p, i) => trig.hypot(area[(i + 1) % area.length].x - p.x, area[(i + 1) % area.length].y - p.y)), total = perim.reduce((t, v) => t + v, 0)
  const entranceSet = (n: number): { p: Pt; f: number }[] => { // n entrances spread evenly round the perimeter (one draw each, plus the start), 10 m off the corners, 20 m apart
    const f0 = rng.next() / n, got: { p: Pt; f: number }[] = []
    for (let i = 0; i < n; i++) {
      const f = (f0 + (i + 0.25 + 0.5 * rng.next()) / n) % 1
      let r = f * total, k = 0; while (r > perim[k] && k < perim.length - 1) r -= perim[k++]
      if (perim[k] < 20) continue
      const o = Math.min(Math.max(r, 10), perim[k] - 10), a = area[k], b = area[(k + 1) % area.length], p = { x: a.x + ((b.x - a.x) * o) / perim[k], y: a.y + ((b.y - a.y) * o) / perim[k] }
      if (area.every((v) => trig.hypot(v.x - p.x, v.y - p.y) >= 10) && got.every((e) => trig.hypot(e.p.x - p.x, e.p.y - p.y) >= 20)) got.push({ p, f })
    }
    return got.sort((a, b) => a.f - b.f)
  }
  const sampleLine = (pl: Pt[], closed: boolean): Pt[] => { // a point every 2 m or less. ponytail: targets are these samples, so a join is placed to 2 m; exact projection if a join ever looks off
    const out: Pt[] = []
    for (let i = 0; i < pl.length - (closed ? 0 : 1); i++) { const a = pl[i], b = pl[(i + 1) % pl.length], n = Math.max(1, Math.ceil(trig.hypot(b.x - a.x, b.y - a.y) / 2)); for (let j = 0; j < n; j++) out.push({ x: a.x + ((b.x - a.x) * j) / n, y: a.y + ((b.y - a.y) * j) / n }) }
    if (!closed) out.push(pl[pl.length - 1])
    return out
  }
  const long = small || L / S >= 1.8, usable = (p: Pt) => pointInRings(p, [area]) && distToRing(p, area) >= CLEAR
  const insetG = () => difference(areaG, stroke(ring([...area, area[0]]), CLEAR))
  let kPond = 0, wantPond = false, hubSamples: Pt[] = [], inner: Pt[] | null = null, hubPt: Pt | null = null, plaza = false
  const place = (margin: number): Pt[] | null => { for (const f of SHRINK) for (let i = 0; i < SPOTS; i++) { const r = lobed(f, ...spot((kPond + i) % SPOTS)); if (r && edgeOk(r, margin)) return r } return null }
  // 1. the hub, built before the network
  if (!small && formal) {
    const ix = LOOP_INSET * box.w, iy = LOOP_INSET * box.d, rho = RHO
    wantPond = rng.next() < 0.5
    strips = [difference(G(rrect(ix - h, iy - h, box.w - ix + h, box.d - iy + h, rho + h)), G(rrect(ix + h, iy + h, box.w - ix - h, box.d - iy - h, rho - h)))]
    hubSamples = sampleLine(world(rrect(ix, iy, box.w - ix, box.d - iy, rho)), true).filter(usable)
    inner = world(rrect(ix + h, iy + h, box.w - ix - h, box.d - iy - h, rho - h))
    if (wantPond) drawLobes()
  } else if (!small && kind === 'lake') {
    kPond = rng.int(0, SPOTS - 1); drawLobes()
    const d = 5 + rng.next() * 4 // the shore offset; the pond keeps the whole loop (offset + path + 3 m) inside the area, else 8 m off the edge (the edge then cuts the loop)
    pond = place(d + h + CLEAR) ?? place(8)
    if (!pond) kind = 'meadow'
    else {
      const cm = simplify(pond, TOL) // offsets by d + TOL: the simplified ring is off the shore by at most TOL, so the loop keeps its distance
      const centre = solids(inflate(ring(cm), d + TOL) as Array<[number, number][][]>)[0]
      const outerG = inflate(ring(cm), d + TOL + h), innerG = inflate(ring(cm), d + TOL - h)
      const wantFull = rng.next() < 0.5, th = rng.next() * 2 * Math.PI, fullRing = wantFull || long, pc = ringCentroid(pond) // both draws are always made; a long park always takes the full ring (the angle is then ignored)
      const  nx = trig.cos(th), ny = trig.sin(th), far = 2000
      const side = (p: Pt) => fullRing || (p.x - pc.x) * nx + (p.y - pc.y) * ny >= 0 // the kept half of the ring: the side the drawn direction points to
      const halfG: Geom[] = fullRing ? [] : [geom([{ x: pc.x - far * -ny, y: pc.y - far * nx }, { x: pc.x - far * -ny + far * nx, y: pc.y - far * nx + far * ny }, { x: pc.x + far * -ny + far * nx, y: pc.y + far * nx + far * ny }, { x: pc.x + far * -ny, y: pc.y + far * nx }])]
      strips.push(halfG.reduce((a, b) => intersection(a, b), intersection(difference(outerG, innerG), insetG()))) // intersection(a, b, c) clips by the union of b and c
      hubSamples = sampleLine(centre, true).filter((p) => side(p) && usable(p))
      inner = solids(innerG as Array<[number, number][][]>)[0]
    }
  } else if (!small && kind === 'pitch') {
    const big = L >= 90 && S >= 60, pl = big ? 60 : 40, ps = big ? 40 : 25, [pw, pd] = box.w >= box.d ? [pl, ps] : [ps, pl]
    const [ax, ay, bx, by] = [cx - pw / 2, cy - pd / 2, cx + pw / 2, cy + pd / 2]
    pitchR = world(rect(ax, ay, bx, by)); pitchLine = world(pw >= pd ? [{ x: cx, y: ay }, { x: cx, y: by }] : [{ x: ax, y: cy }, { x: bx, y: cy }])
    const o = Math.max(h + CLEAR, Math.min(6 + rng.next() * 4, (S - Math.min(pw, pd)) / 2 - h - CLEAR)) // the loop runs a drawn 6..10 m off the pitch, nearer when the box is narrow (the edge then cuts it); 4.5 m at the least, the path 3 m off the pitch
    strips.push(intersection(difference(G(rrect(ax - o - h, ay - o - h, bx + o + h, by + o + h, o + h)), G(rrect(ax - o + h, ay - o + h, bx + o - h, by + o - h, o - h))), insetG()))
    hubSamples = sampleLine(world(rrect(ax - o, ay - o, bx + o, by + o, o)), true).filter(usable)
    pitchIn = inner = world(rrect(ax - o + h, ay - o + h, bx + o - h, by + o - h, o - h))
  }
  if (kind === 'meadow' || kind === 'grove') { // a hub point near the centre; a meadow's gets a plaza with chance 0.5
    hubPt = at(cx + (2 * rng.next() - 1) * 0.15 * box.w, cy + (2 * rng.next() - 1) * 0.15 * box.d)
    if (kind === 'meadow') plaza = rng.next() < 0.5
    if (!long) hubSamples = [hubPt]
  }
  // 2. the network: entrances, then a spine (long park) or a star / web (compact)
  const es = entranceSet(small ? Math.min(6, Math.max(2, Math.round(total / 80))) : Math.min(12, Math.max(3, Math.round(total / 80))))
  for (const a of o.anchors ?? []) { // an anchor is one more entrance on the perimeter point nearest it (no draw); entrances within 20 m of it give way
    let best = { d: Infinity, f: 0, p: a }, c = 0
    for (let k = 0; k < area.length; k++) {
      const u = area[k], v = area[(k + 1) % area.length], t = Math.min(1, Math.max(0, ((a.x - u.x) * (v.x - u.x) + (a.y - u.y) * (v.y - u.y)) / (perim[k] ** 2 || 1))), p = { x: u.x + (v.x - u.x) * t, y: u.y + (v.y - u.y) * t }, d = trig.hypot(p.x - a.x, p.y - a.y)
      if (d < best.d) best = { d, f: (c + t * perim[k]) / total, p }
      c += perim[k]
    }
    for (let i = es.length - 1; i >= 0; i--) if (trig.hypot(es[i].p.x - best.p.x, es[i].p.y - best.p.y) < 20) es.splice(i, 1)
    es.push({ p: best.p, f: best.f }); es.sort((x, y) => x.f - y.f)
  }
  const net: 'spine' | 'star' | 'web' = long ? 'spine' : rng.next() < 0.6 || !(kind === 'meadow' || kind === 'grove') ? 'star' : 'web' // the draw is made for every compact park
  const innerG: Geom | null = inner ? geom(inner) : null; let lines: Pt[][] = []
  const hasPond = kind === 'lake' && pond
  const shy = (pl: Pt[]) => hasPond && pl.some((p, i) => distToRing(p, pond!) < CLEAR + h + 0.3 || distToRing({ x: (p.x + pl[(i + 1) % pl.length].x) / 2, y: (p.y + pl[(i + 1) % pl.length].y) / 2 }, pond!) < CLEAR + h + 0.3)
  const reach = (pl: Pt[]): Pt[] => { // an end on the area edge runs 1.5 m on, outside: the strip then crosses the edge, it does not end exactly on it (a stroke ending on the edge leaves the green a ring that touches itself)
    const out = (p: Pt, q: Pt) => { const l = trig.hypot(p.x - q.x, p.y - q.y) || 1; return distToRing(p, area) < 0.01 ? [{ x: p.x + ((p.x - q.x) / l) * 1.5, y: p.y + ((p.y - q.y) / l) * 1.5 }] : [] }
    return [...out(pl[0], pl[1]), ...pl, ...out(pl[pl.length - 1], pl[pl.length - 2])]
  }
  const add = (pl: Pt[], w: number): boolean => { const g = innerG ? difference(strokeG(reach(pl), w), innerG) : strokeG(reach(pl), w); if (!g.length) return false; lines.push(pl); strips.push(g); return true }
  const nearest = (e: Pt, ts: Pt[]) => [...ts].sort((a, b) => trig.hypot(a.x - e.x, a.y - e.y) - trig.hypot(b.x - e.x, b.y - e.y))
  const pathTo = (e: Pt, bd: { sg: number; mag: number }, cands: Pt[], more: Pt[] = []): boolean => { // the bent path to the first candidate (nearest first) that keeps off the pond; then the nearest points of the network so far. ponytail: at most 6 targets 12 m apart, then 6 network points; a rib that finds none is dropped, a spatial index if parks ever need more
    const spread = (ts: Pt[]) => { const out: Pt[] = []; for (const c of ts) if (out.length < 6 && out.every((o) => trig.hypot(o.x - c.x, o.y - c.y) >= 12)) out.push(c); return out }
    for (const t of [...spread(cands), ...spread(nearest(e, more))]) { const pl = bendIn(e, t, bd); if (!shy(pl) && add(pl, hr)) return true }
    return false
  }
  let spine: Pt[] | undefined, hub: Pt | undefined = !long && hubPt ? hubPt : undefined
  const ends = long ? axisEnds() : null
  if (ends) {
    const cr = ends.alongX ? [at(ends.lo, cy), at(ends.hi, cy)] : [at(cx, ends.lo), at(cx, ends.hi)]
    const pick = (c: Pt, not?: Pt): Pt => { const e = es.filter((x) => x.p !== not).sort((a, b) => trig.hypot(a.p.x - c.x, a.p.y - c.y) - trig.hypot(b.p.x - c.x, b.p.y - c.y))[0]; return e && trig.hypot(e.p.x - c.x, e.p.y - c.y) <= 30 ? e.p : c }
    const e0 = pick(cr[0]), e1 = pick(cr[1], e0), k = Math.max(1, Math.round(L / 80) - 1)
    let sg = rng.next() < 0.5 ? -1 : 1
    const wps = Array.from({ length: k }, (_, j) => { const t = ends.lo + ((ends.hi - ends.lo) * (j + 1)) / (k + 1), s = (0.1 + 0.1 * rng.next()) * S * sg; sg = -sg; return ends.alongX ? at(t, cy + s) : at(cx + s, t) })
    spine = chaikin([e0, ...wps, e1], false)
    add(spine, hs)
    const sp = sampleLine(spine, false), tg = sp.map((p, i) => { const a = sp[Math.max(0, i - 1)], b = sp[Math.min(sp.length - 1, i + 1)]; return { x: p.x, y: p.y, tx: b.x - a.x, ty: b.y - a.y } })
      .filter((p) => !(inner && pointInRings(p, [inner])))
    if (hubPt && kind === 'meadow' && plaza && tg.length) hubPt = nearest(hubPt, tg)[0]
    hub = hubPt ?? undefined
    // ribs: every other entrance to the nearest point of the spine or the hub, two on opposite sides of the spine that land within 15 m of each other share one join
    const jobs = es.filter((e) => e.p !== e0 && e.p !== e1).map((e) => ({ e: e.p, bd: bendDraw() })).filter(({ e }) => [e0, e1].every((s) => trig.hypot(s.x - e.x, s.y - e.y) >= 20)).map((j) => ({ ...j, c: nearest(j.e, [...tg, ...hubSamples]), paired: false }))
    const side = (j: { e: Pt }, t: { x: number; y: number; tx: number; ty: number }) => Math.sign(t.tx * (j.e.y - t.y) - t.ty * (j.e.x - t.x))
    jobs.forEach((a, i) => {
      const ta = a.c[0] as (typeof tg)[number]
      if (!ta || ta.tx === undefined) return
      for (let n = 0; n < i; n++) { const b = jobs[n], tb = b.c[0] as (typeof tg)[number]; if (!b.paired && tb && tb.tx !== undefined && trig.hypot(ta.x - tb.x, ta.y - tb.y) <= 15 && side(a, ta) !== side(b, tb)) { a.c = [tb, ...a.c]; a.paired = b.paired = true; break } }
    })
    for (const j of jobs) pathTo(j.e, j.bd, j.c, lines.flatMap((l) => sampleLine(l, false)))
  } else if (net === 'web') {
    const m = es.length >> 1
    for (let i = 0; i < m; i++) add(bendIn(es[i].p, es[i + m].p, bendDraw()), hr) // the pairs cross where they cross
    if (es.length >= 2 && es.length % 2) { const bd = bendDraw(); pathTo(es[es.length - 1].p, bd, nearest(es[es.length - 1].p, lines.flatMap((l) => sampleLine(l, false)))) }
  } else for (const e of es) pathTo(e.p, bendDraw(), nearest(e.p, hubSamples), lines.flatMap((l) => sampleLine(l, false)))
  if (kind === 'meadow' && plaza && hub) strips.unshift(geom(Array.from({ length: 8 }, (_, j) => ({ x: hub!.x + 4 * trig.cos((Math.PI * j) / 4), y: hub!.y + 4 * trig.sin((Math.PI * j) / 4) })))) // the meadow's plaza, an 8-gon of 8 m across, before every path
  // lots: each strip clipped to the area and less the strips before it, so the plaza lots do not overlap
  const keep = (r: Pt[]) => Math.abs(ringArea(r)) >= MIN_AREA
  const all = (gs: Geom[]): Geom => (gs.length ? union(gs[0], ...gs.slice(1)) : []) // one clipper run for all of them
  let pathGeom: Geom = all(strips)
  let paths: Pt[][] = []; const seen: Geom[] = []
  for (const g of strips) {
    const cut = intersection(difference(g, ...seen), areaG)
    paths.push(...solids(cut).filter(keep)); seen.push(g)
  }
  if (paths.length > 1) { // the edge can cut a hub or a spine in two with no rib on one piece: that piece is dropped, the rest is one network
    // ponytail: O(n^2) pairs with distToRing scans; fine for the <= ~30 lots of a park, bbox prefilter if it grows
    const touch = (r: Pt[], s: Pt[]) => r.some((p) => pointInRings(p, [s]) || distToRing(p, s) <= 0.1) || s.some((p) => distToRing(p, r) <= 0.1)
    const grp = paths.map((_, i) => i), root = (i: number): number => (grp[i] === i ? i : (grp[i] = root(grp[i])))
    for (let i = 0; i < paths.length; i++) for (let j = i + 1; j < paths.length; j++) if (root(i) !== root(j) && touch(paths[i], paths[j])) grp[root(i)] = root(j)
    const sizes = new Map<number, number>(); paths.forEach((r, i) => sizes.set(root(i), (sizes.get(root(i)) ?? 0) + Math.abs(ringArea(r))))
    if (sizes.size > 1) { const best = [...sizes].reduce((x, y) => (y[1] > x[1] ? y : x))[0]; paths = paths.filter((_, i) => root(i) === best); pathGeom = all(paths.map(geom)); lines = lines.filter((l) => l.some((p) => paths.some((r) => pointInRings(p, [r]) || distToRing(p, r) <= 0.5))) }
  }
  // a green ring that still touches itself along the area edge (the clipper's T-touch: simpleParts keeps less than the ring, or nothing) loses a 5 mm band at the edge, which separates the touch
  const edge5 = stroke(ring([...area, area[0]]), 0.005)
  const whole = (r: Pt[]) => simpleParts(r).reduce((t, p) => t + Math.abs(ringArea(p)), 0) >= Math.abs(ringArea(r)) - 1
  const green = solids(difference(areaG, pathGeom)).flatMap((r) => (whole(r) ? [r] : solids(difference(geom(r), edge5)))).filter(keep)
  const lots: LotOut[] = paths.map((poly) => ({ poly, kind: 'plaza', role: 'path', buildings: [] }))
  const pathU = all(paths.map(geom))
  const near = (p: Pt, r: Pt[]) => pointInRings(p, [r]) || distToRing(p, r) < CLEAR
  const clear = (r: Pt[]) => r.every((p) => pointInRings(p, [area]) && !paths.some((qq) => near(p, qq)) && !(pitchR && near(p, pitchR)) && !(pitchIn && pointInRings(p, [pitchIn]))) && outside(r) < 1 && !(pathU.length && intersection(geom(r), pathU).length)
  if (formal && wantPond) for (const f of SHRINK) { if (pond) break; const r = lobed(f, cx, cy); if (r && clear(r)) pond = r }
  if (pond) lots.push({ poly: pond, kind: 'pool', buildings: [] })
  lots.push(...green.map((poly) => ({ poly, kind: 'green' as const, buildings: [] })))
  // the clipper's round-offs leave repeated points and spikes; emit() would then split a lot and take its overlap with the pond away, so every ring is made simple here
  for (const l of [...lots]) { const ps = simpleParts(l.poly); if (ps.length === 1) l.poly = ps[0]; else if (ps.length > 1 && l.kind === 'green') { l.poly = ps[0]; lots.push(...ps.slice(1).map((poly) => ({ ...l, poly }))) } } // a green that pinches on itself (two paths ending on one point) is its parts

  const details: Pt[][] = []
  if (pitchR && pitchLine) details.push(pitchR, pitchLine) // the outline and the halfway line
  let pav: Pt[] | undefined
  if (o.pavilion) {
    const square = rng.next() < 0.5, k0 = rng.int(0, PAV_SPOTS - 1), R = 4.25 / trig.cos(Math.PI / 8), half = square ? 3.5 : 4.25
    const shape = (mx: number, my: number): Pt[] => world(square ? rect(mx - 3.5, my - 3.5, mx + 3.5, my + 3.5) : Array.from({ length: 8 }, (_, j) => ({ x: mx + R * trig.cos((Math.PI / 8) * (2 * j + 1)), y: my + R * trig.sin((Math.PI / 8) * (2 * j + 1)) })))
    const e = half + 1 + 0.3 * RHO // the outer band: eight points (side midpoints, corners) this far in from the box edge
    const band: [number, number][] = [[e, cy], [box.w - e, cy], [cx, e], [cx, box.d - e], [e, e], [box.w - e, e], [e, box.d - e], [box.w - e, box.d - e]]
    const order = Array.from({ length: PAV_SPOTS }, (_, i) => (k0 + i) % PAV_SPOTS)
    if (formal && !pond) order.unshift(4) // the ring centre is free: the first spot
    for (const k of order) {
      const p = shape(...(k < SPOTS ? spot(k) : band[k - SPOTS]))
      if (clear(p) && !(pond && intersection(geom(p), geom(pond)).length)) { details.push(p); pav = p; break }
    }
  }
  const blocked = [...paths, ...(pond ? [pond] : []), ...(pav ? [pav] : []), ...(pitchR ? [pitchR] : [])], centres: Pt[] = []
  const T = TREES[kind]
  const ok = (c: Pt) => pointInRings(c, [area]) && !(pitchIn && pointInRings(c, [pitchIn])) && distToRing(c, area) >= CLEAR && !blocked.some((r) => near(c, r)) && centres.every((t) => trig.hypot(t.x - c.x, t.y - c.y) >= TREE_SPACE)
  const plant = (draw: () => Pt, lim = Infinity): boolean => {
    for (let i = 0; i < TRIES && centres.length < T.cap; i++) {
      const c = draw()
      if (ok(c) && distToRing(c, area) <= lim) { centres.push(c); details.push(Array.from({ length: 6 }, (_, j) => ({ x: c.x + trig.cos(box.angle + (Math.PI * j) / 3), y: c.y + trig.sin(box.angle + (Math.PI * j) / 3) }))); return true }
    }
    return false
  }
  const anywhere = () => at(x0 + rng.next() * (x1 - x0), y0 + rng.next() * (y1 - y0))
  for (let k = rng.int(...T.c); k > 0; k--) {
    let c: Pt | null = null
    for (let i = 0; i < TRIES && !c; i++) { const p = anywhere(); if (pointInRings(p, [area]) && distToRing(p, area) >= CLEAR && (T.edge === undefined || distToRing(p, area) <= T.edge) && !blocked.some((r) => near(p, r))) c = p }
    const radius = T.r[0] + rng.next() * (T.r[1] - T.r[0])
    if (c) for (let n = Math.round(radius); n > 0; n--) plant(() => { const a = rng.next() * 2 * Math.PI, d = radius * Math.sqrt(rng.next()); return { x: c!.x + d * trig.cos(a), y: c!.y + d * trig.sin(a) } })
  }
  if (T.scatter) for (let n = Math.floor(green.reduce((t, r) => t + Math.abs(ringArea(r)), 0) / T.scatter); n > 0; n--) plant(anywhere, T.edge)
  return { lots, details, kind, entrances: es.map((e) => e.p), lines, spine, hub, net }
}
