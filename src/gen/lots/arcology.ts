import { difference, intersection, union, type Geom } from '../clip'
import { boxOf, ringArea, ringCentroid, rotatePt, type Pt } from '../geometry'
import { clipSegmentToRing, longestEdgeAngle } from '../streets/lots'
import type { Rng } from '../rng'
import type { Arcology, Road } from '../types'
import { boxRing, type FitBox } from './fitbox'
import { solids, parkLot, type Bld, type LotOut } from './layout'
import type { BoxEdge } from './parking'
import type { Side } from './setback'
import { fitShape, placeBoxes } from './shapes'
import * as trig from '../math'

/** arcology grounds (R37, R48 C1/C2): the lots a ring block's ground is laid out in */

const ring = (p: Pt[]) => p.map((q) => [q.x, q.y] as [number, number])
const unring = (r: [number, number][]): Pt[] => r.slice(0, -1).map(([x, y]) => ({ x, y }))
const ccw = (r: Pt[]) => (ringArea(r) < 0 ? [...r].reverse() : r)
const dist = (a: Pt, b: Pt) => trig.hypot(b.x - a.x, b.y - a.y)
const areaOf = (g: Array<[number, number][][]>) => g.reduce((t, pg) => t + Math.abs(ringArea(unring(pg[0]))), 0)
const biggest = (g: Array<[number, number][][]>): Pt[] | null => g.map((pg) => unring(pg[0])).sort((a, b) => Math.abs(ringArea(b)) - Math.abs(ringArea(a)))[0] ?? null

/** annex sizes on the 2 m grid (spec table R38, long side along x) */
export const ANNEX_SIZE: Record<'A3' | 'A11' | 'A21' | 'A22', (rng: Rng) => [number, number]> = {
  A11: (rng) => { const s = 2 * rng.int(9, 15); return [s, s] },
  A3: (rng) => { const w = 2 * rng.int(15, 30); return [w, Math.max(10, 2 * Math.round((w * (0.15 + 0.25 * rng.next())) / 2))] },
  A21: (rng) => { const w = 2 * rng.int(15, 25); return [w, Math.max(18, 2 * Math.round((w * (0.45 + 0.3 * rng.next())) / 2))] },
  A22: (rng) => { const w = 2 * rng.int(25, 40); return [w, Math.max(18, 2 * Math.round((w * (0.25 + 0.2 * rng.next())) / 2))] },
}

/** the bounding circle of the design: centre `towerAt`, radius the farthest footprint vertex */
export function towerCircle(a: Arcology): { c: Pt; r: number } {
  return { c: a.towerAt, r: Math.max(0, ...a.footprint.map((p) => dist(a.towerAt, p))) }
}

/**
 * up to n annexes inside `area` (turned by -angle into its frame, then `placeBoxes`): the box at least `margin` inside the area, `apart` from the others,
 * `towerGap` from the tower circle, and with `far` (unit vector toward the shift) every corner on the far side of the area's centre; `avoid` are rings
 * (the visitor lot, the drive) the box keeps 4 m off. The shape id is drawn per try by weight.
 */
export function placeAnnexes(area: Pt[], angle: number, tower: { c: Pt; r: number }, n: number, ids: ReadonlyArray<readonly [string, number]>,
  o: { margin: number; apart: number; towerGap: number; far?: Pt; avoid?: Pt[][] }, rng: Rng): Bld[] {
  const c = ringCentroid(area), rot = (p: Pt, th: number) => rotatePt(p, th, c)
  const base = area.map((p) => rot(p, -angle)), tc = rot(tower.c, -angle), cs = trig.cos(-angle), sn = trig.sin(-angle)
  const far = o.far && { x: o.far.x * cs - o.far.y * sn, y: o.far.x * sn + o.far.y * cs }
  const avoid = o.avoid?.map((r) => ring(r.map((p) => rot(p, -angle))))
  const kinds: string[] = []
  const size = (): [number, number] => { const id = rng.weighted(ids); kinds.push(id); return ANNEX_SIZE[id as keyof typeof ANNEX_SIZE](rng) }
  const ok = (x: number, y: number, w: number, d: number): boolean => {
    if (trig.hypot(Math.max(x - tc.x, 0, tc.x - x - w), Math.max(y - tc.y, 0, tc.y - y - d)) < tower.r + o.towerGap) return false
    if (far && ![[x, y], [x + w, y], [x + w, y + d], [x, y + d]].every(([px, py]) => (px - c.x) * far.x + (py - c.y) * far.y <= 1e-6)) return false
    const grown = [ring([{ x: x - 4, y: y - 4 }, { x: x + w + 4, y: y - 4 }, { x: x + w + 4, y: y + d + 4 }, { x: x - 4, y: y + d + 4 }])]
    return !avoid || avoid.every((r) => areaOf(intersection([r], grown)) < 0.01)
  }
  return placeBoxes(base, n, size, o.margin, o.apart, rng, ok).map(([x, y, w, d, k]) => {
    const fit = fitShape(kinds[k], { origin: rot({ x, y }, angle), angle, w, d }, rng)
    return { shape: kinds[k], footprint: fit.footprint, details: fit.details }
  })
}

/** the nearest point of an arterial centreline within `maxArterial` of `c`, else of any road */
export function nearestRoadPt(c: Pt, roads: Road[], maxArterial = Infinity): Pt {
  const near = (rs: Road[]): { p: Pt; d: number } => {
    let best = { p: c, d: Infinity }
    for (const r of rs) for (let i = 0; i + 1 < r.points.length; i++) {
      const a = r.points[i], b = r.points[i + 1], dx = b.x - a.x, dy = b.y - a.y, l = dx * dx + dy * dy
      const t = l ? Math.max(0, Math.min(1, ((c.x - a.x) * dx + (c.y - a.y) * dy) / l)) : 0, p = { x: a.x + t * dx, y: a.y + t * dy }
      if (dist(c, p) < best.d) best = { p, d: dist(c, p) }
    }
    return best
  }
  const art = near(roads.filter((r) => r.class === 'arterial'))
  return art.d <= maxArterial ? art.p : near(roads).p
}

const VISITOR_W = 60, VISITOR_D = 27
const SLIDES = [0, 4, -4, 8, -8, 12, -12, 16, -16, 20, -20, 24, -24, 28, -28, 32, -32, 36, -36, 40, -40] // along the side, m
const PUSH = 8 // inward, m: a smooth ring piece curves away from its tangent box

/**
 * R48 C1/C2/C3: the pinned 60 x 27 box on the side nearest `toward` (with null, on the sides longest first; only sides with setback >= 7 when one exists),
 * long side along the edge nearest the point, `parkLot(box, the edge facing the tower, the side's edge, 'none', [], rng)`. The box slides along the edge
 * and moves inward in whole metres until it leaves the piece by <= 1 m2; null when none fits or no stall does.
 */
export function visitorLot(piece: Pt[], sides: Side[], toward: Pt | null, tower: Pt, rng: Rng): LotOut | null {
  const sign = ringArea(piece) >= 0 ? 1 : -1, streets = sides.filter((s) => s.setback >= 7), cand = streets.length ? streets : sides
  const len = (s: Side) => dist(s.chord[0], s.chord[1])
  const edgeAt = (s: Side, q: Pt) => {
    let best = { a: s.pts[0], b: s.pts[1], p: s.pts[0], d: Infinity }
    for (let i = 0; i + 1 < s.pts.length; i++) {
      const a = s.pts[i], b = s.pts[i + 1], dx = b.x - a.x, dy = b.y - a.y, l = dx * dx + dy * dy
      const t = l ? Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / l)) : 0, p = { x: a.x + t * dx, y: a.y + t * dy }
      if (dist(q, p) < best.d) best = { a, b, p, d: dist(q, p) }
    }
    return best
  }
  const order = toward ? [...cand].sort((p, q) => edgeAt(p, toward).d - edgeAt(q, toward).d) : [...cand].sort((p, q) => len(q) - len(p))
  for (const s of order) {
    const e = edgeAt(s, toward ?? { x: (s.chord[0].x + s.chord[1].x) / 2, y: (s.chord[0].y + s.chord[1].y) / 2 }), l = dist(e.a, e.b) || 1
    const u = { x: (sign * (e.b.x - e.a.x)) / l, y: (sign * (e.b.y - e.a.y)) / l }, n = { x: -u.y, y: u.x }
    for (let push = 0; push <= PUSH; push++) for (const slide of SLIDES) {
      const o = { x: e.p.x + u.x * (slide - VISITOR_W / 2) + n.x * push, y: e.p.y + u.y * (slide - VISITOR_W / 2) + n.y * push }
      const box: FitBox = { origin: o, angle: trig.atan2(u.y, u.x), w: VISITOR_W, d: VISITOR_D }, poly = boxRing(box)
      if (areaOf(difference([ring(poly)], [ring(ccw(piece))])) > 1) continue
      const mid = { x: o.x + u.x * VISITOR_W / 2 + n.x * VISITOR_D / 2, y: o.y + u.y * VISITOR_W / 2 + n.y * VISITOR_D / 2 }
      const t = { x: tower.x - mid.x, y: tower.y - mid.y }
      const dirs: Array<[BoxEdge, Pt]> = [['back', n], ['start', { x: -u.x, y: -u.y }], ['end', u]]
      const front = dirs.reduce((b, d) => (d[1].x * t.x + d[1].y * t.y > b[1].x * t.x + b[1].y * t.y ? d : b))[0]
      const lot = parkLot(box, front, 'front', 'none', [], rng, false, true) // one lot, no walkway (visual wave B)
      if (lot) return lot
    }
  }
  return null
}

/** the ground `footprint` minus `cut`, as `plaza` lots (a hole is opened by a bridge, so each lot is one ring) */
export function groundRest(footprint: Pt[], cut: Pt[][]): LotOut[] {
  const pgs = difference([ring(ccw(footprint))], ...cut.map((c) => [ring(ccw(c))] as Geom))
  return solids(pgs).filter((p) => Math.abs(ringArea(p)) >= 0.5).map((poly) => ({ poly, kind: 'plaza' as const, buildings: [] }))
}

/** C2: 1-2 annexes (A11 / A3) in the half opposite the shift, the visitor lot, and the rest of `footprint` as one plaza */
export function squareGroundLots(a: Arcology, footprint: Pt[], rng: Rng, visitor?: LotOut | null): LotOut[] {
  const area = biggest(intersection([ring(ccw(a.plaza))], [ring(ccw(footprint))]))
  const u = { x: trig.cos(a.angle), y: trig.sin(a.angle) }, s = (a.towerAt.x - a.center.x) * u.x + (a.towerAt.y - a.center.y) * u.y >= 0 ? 1 : -1
  const annex = area ? placeAnnexes(area, a.angle, towerCircle(a), rng.int(1, 2), [['A11', 1], ['A3', 0.35]], { margin: 6, apart: 10, towerGap: 10, far: { x: s * u.x, y: s * u.y }, avoid: visitor ? [visitor.poly] : undefined }, rng) : []
  const lots: LotOut[] = annex.map((b) => ({ poly: b.footprint, kind: 'building' as const, buildings: [b] }))
  if (visitor) lots.push(visitor)
  return [...lots, ...groundRest(footprint, lots.map((l) => l.poly))]
}

/** a rectangle `w` wide around the segment a-b */
const strip = (a: Pt, b: Pt, w: number): Pt[] => {
  const l = dist(a, b) || 1, nx = (-(b.y - a.y) / l) * (w / 2), ny = ((b.x - a.x) / l) * (w / 2)
  return [{ x: a.x + nx, y: a.y + ny }, { x: b.x + nx, y: b.y + ny }, { x: b.x - nx, y: b.y - ny }, { x: a.x - nx, y: a.y - ny }]
}

/**
 * R38/R48 C3: the main piece of a district ground. 3-6 annexes (the visitor lot is placed first and kept clear), plaza within r + 60 of the centre,
 * green beyond, 4 m walkways from the tower to each annex cut out of the green; every lot is cut from the piece, so the lots add up to it.
 * `ground` is the block outline (the annexes' frame), `pieces[0]` the main piece, `sides` its sides.
 */
export function districtGroundLots(a: Arcology, ground: Pt[], pieces: Pt[][], sides: Side[], rng: Rng, lotRng: Rng): LotOut[] {
  const piece = pieces[0], vis = visitorLot(piece, sides, null, a.towerAt, lotRng)
  const n = rng.int(3, 6), t = towerCircle(a)
  const annex = placeAnnexes(piece, longestEdgeAngle(ground), t, n, [['A11', 1], ['A3', 0.35], ['A21', 0.08], ['A22', 0.08]], { margin: 6, apart: 20, towerGap: 20, avoid: vis ? [vis.poly] : undefined }, rng)
  const fixed: LotOut[] = annex.map((b) => ({ poly: b.footprint, kind: 'building' as const, buildings: [b] }))
  if (vis) fixed.push(vis)
  const fx = fixed.map((l) => [ring(ccw(l.poly))] as Geom)
  const near: Geom = [ring(Array.from({ length: 32 }, (_, k) => ({ x: a.center.x + (a.radius + 60) * trig.cos((k * Math.PI) / 16), y: a.center.y + (a.radius + 60) * trig.sin((k * Math.PI) / 16) })))]
  const walks: Geom = annex.length ? union([ring(ccw(strip(a.towerAt, ringCentroid(annex[0].footprint), 4)))], ...annex.slice(1).map((b) => [ring(ccw(strip(a.towerAt, ringCentroid(b.footprint), 4)))] as Geom)) : []
  const base: Geom = [ring(ccw(piece))]
  const green = difference(base, near)
  // a hole (an annex standing in the green) would need a bridge that eats area: cut the rest in bands along the fixed lots' centres instead, so no ring has a hole
  const ys = fixed.map((l) => ringCentroid(l.poly).y).sort((p, q) => p - q), bb = boxOf(piece)
  const edges = [bb.y0 - 1, ...ys, bb.y1 + 1]
  const lots = (g: Geom[], kind: LotOut['kind']): LotOut[] => edges.slice(1).flatMap((y1, k) => {
    const band: Geom = [ring([{ x: bb.x0 - 1, y: edges[k] }, { x: bb.x1 + 1, y: edges[k] }, { x: bb.x1 + 1, y: y1 }, { x: bb.x0 - 1, y: y1 }])]
    return solids(g.flatMap((pg) => intersection(pg, band))).filter((p) => Math.abs(ringArea(p)) >= 0.5).map((poly) => ({ poly, kind, buildings: [] }))
  })
  const minus = (pgs: Array<[number, number][][]>, extra: Geom[] = []): Geom[] => pgs.flatMap((pg) => difference(pg, ...fx, ...extra))
  return [
    ...fixed,
    ...lots(minus(intersection(base, near)), 'plaza'),
    ...lots(minus(green, annex.length ? [walks] : []), 'green'),
    ...lots(annex.length ? minus(green.flatMap((pg) => intersection(pg, walks))) : [], 'plaza'),
  ]
}

/** the point on the segment a-b nearest `q` */
const footOn = (a: Pt, b: Pt, q: Pt): Pt => {
  const dx = b.x - a.x, dy = b.y - a.y, l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / l)) : 0
  return { x: a.x + t * dx, y: a.y + t * dy }
}

/**
 * R48 C4: a 60 x 27 box against the piece edge where the segment centre -> `toward` leaves the piece, 4 m beside the drive on the drawn side (the other
 * side when that leaves the piece or meets the drive); `parkLot(box, the edge along the drive, the edge on the piece side, 'none', [], rng)`.
 */
function driveVisitor(piece: Pt[], from: Pt, toward: Pt, driveStrip: Pt[], rng: Rng): LotOut | null {
  const p = ccw(piece), seg = clipSegmentToRing(from, toward, p).sort((x, y) => dist(from, x[0]) - dist(from, y[0]))[0]
  if (!seg) return null
  const q = seg[1]
  let e: { a: Pt; b: Pt; d: number } = { a: p[0], b: p[1], d: Infinity }
  for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length], d = dist(q, footOn(a, b, q)); if (d < e.d) e = { a, b, d } }
  const l = dist(e.a, e.b) || 1, u = { x: (e.b.x - e.a.x) / l, y: (e.b.y - e.a.y) / l }, n = { x: -u.y, y: u.x }, first = rng.chance(0.5) ? 1 : -1
  for (const sg of [first, -first]) for (let push = 0; push <= PUSH; push++) {
    // the box's x axis runs away from the drive; for sg = -1 its y axis points out of the piece, so the origin sits at the far side
    const o = { x: q.x + sg * u.x * 4 + n.x * (push + (sg < 0 ? VISITOR_D : 0)), y: q.y + sg * u.y * 4 + n.y * (push + (sg < 0 ? VISITOR_D : 0)) }
    const box: FitBox = { origin: o, angle: trig.atan2(sg * u.y, sg * u.x), w: VISITOR_W, d: VISITOR_D }, poly = boxRing(box)
    if (areaOf(difference([ring(poly)], [ring(p)])) > 1 || areaOf(intersection([ring(poly)], [ring(ccw(driveStrip))])) > 0.5) continue
    const lot = parkLot(box, 'start', sg > 0 ? 'front' : 'back', 'none', [], rng, false, true)
    if (lot) return lot
  }
  return null
}

/**
 * R47/R48 C4: the main piece of a park ground. Plaza = main piece within the 24-gon r + 30 round the centre; 2-4 annexes outside it (R38's list and rules);
 * `drive`: a 6 m strip centre -> `toward`, within the ground, minus the tower, one plaza lot; 4 m walkways from each annex centroid to the drive's centreline;
 * the visitor lot beside the drive where it leaves the piece; `annexOk` is the build gate; `green` is the rest of every piece (Task 13 fills it), also returned as `green` lots.
 */
export function parkGroundLots(a: Arcology, ground: Pt[], pieces: Pt[][], toward: Pt, rng: Rng, lotRng: Rng, annexOk: (footprint: Pt[]) => boolean = () => true): { lots: LotOut[]; green: Pt[][]; drive: Pt[] } {
  const piece = pieces[0], t = towerCircle(a), c = a.center
  // the strip runs 4 m past `toward` (the ground edge cuts it) so both its corners reach a slanted or curved edge
  const l = dist(c, toward) || 1, past = { x: toward.x + (4 * (toward.x - c.x)) / l, y: toward.y + (4 * (toward.y - c.y)) / l }
  const driveRing = biggest(difference(intersection([ring(ccw(strip(c, past, 6)))], [ring(ccw(ground))]), [ring(ccw(a.footprint))])) ?? []
  const vis = driveVisitor(piece, c, toward, strip(c, toward, 6), lotRng)
  const n = rng.int(2, 4)
  // outside the plaza, so they stand in the green (and a tower circle larger than the plaza still keeps them 20 m off)
  const annex = placeAnnexes(piece, longestEdgeAngle(ground), { c, r: Math.max(a.radius + 30, t.r + 20) }, n, [['A11', 1], ['A3', 0.35], ['A21', 0.08], ['A22', 0.08]],
    { margin: 6, apart: 20, towerGap: 0, avoid: [strip(c, toward, 6), ...(vis ? [vis.poly] : [])] }, rng)
  const kept = annex.filter((b) => annexOk(b.footprint)) // the gate (water, shape) drops the rest here, so no walkway leads to nothing
  const fixed: LotOut[] = [...kept.map((b) => ({ poly: b.footprint, kind: 'building' as const, buildings: [b] })), ...(vis ? [vis] : [])]
  const g = (r: Pt[]): Geom => [ring(ccw(r))]
  const cut = [...fixed.map((l) => g(l.poly)), ...(driveRing.length ? [g(driveRing)] : [])]
  const disc: Geom = [ring(Array.from({ length: 24 }, (_, k) => ({ x: c.x + (a.radius + 30) * trig.cos((k * Math.PI) / 12), y: c.y + (a.radius + 30) * trig.sin((k * Math.PI) / 12) })))]
  const lotsOf = (pgs: Array<[number, number][][]>, kind: LotOut['kind']): LotOut[] => solids(pgs).filter((q) => Math.abs(ringArea(q)) >= 0.5).map((poly) => ({ poly, kind, buildings: [] }))
  const minus = (pgs: Array<[number, number][][]>, ...extra: Geom[]) => pgs.flatMap((pg) => difference(pg, ...cut, ...extra))
  // the drive's centreline ends where the drive does (the ground edge cuts it); a walkway never leaves the ground
  const tEnd = Math.max(0, ...driveRing.map((v) => ((v.x - c.x) * (toward.x - c.x) + (v.y - c.y) * (toward.y - c.y)) / l)), end = { x: c.x + ((toward.x - c.x) * tEnd) / l, y: c.y + ((toward.y - c.y) * tEnd) / l }
  const walkG: Geom[] = kept.map((b) => { const m = ringCentroid(b.footprint); return g(strip(m, footOn(c, end, m), 4)) })
  const drive: LotOut[] = driveRing.length ? [{ poly: ccw(driveRing), kind: 'plaza', buildings: [] }] : []
  const walkLots = walkG.length ? lotsOf(minus(union(walkG[0], ...walkG.slice(1)).flatMap((pg) => intersection(pg, g(ground))), disc), 'plaza').map((l) => ({ ...l, role: 'walkway' as const })) : []
  const green = pieces.flatMap((pc) => lotsOf(minus(difference(g(pc), disc), ...walkG), 'green'))
  return {
    lots: [...fixed, ...drive, ...lotsOf(minus(intersection(g(piece), disc)), 'plaza'), ...walkLots, ...green],
    green: green.map((l) => l.poly), drive: driveRing,
  }
}
