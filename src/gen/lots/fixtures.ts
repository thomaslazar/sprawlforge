import { expect } from 'vitest'
import { COMPOSITES, makeComposite } from './composites'
import { mulberry32 } from '../rng'
import { arcEdges, fitBox } from './fitbox'
import { ringGap } from './parking'
import { axisOf, detourOvershoots, drivePoly, entranceFacades } from './entrance'
import type { ParkingLayout } from '../types'
import type { Bld } from './layout'
import type { Side } from './setback'
import * as trig from '../math'
export { ringGap }
// test helpers for the lot pass (not production code)
import { boxOf, pointInRings, ringArea, segHit, segmentsIntersect, type Pt } from '../geometry'
import { difference, intersection } from '../clip'
import type { Terrain } from '../types'
import { distToPolyline } from '../geometry'

export const rectPoly = (x: number, y: number, w: number, h: number): Pt[] => [
  { x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h },
]

export const dryTerrain: Terrain = {
  landform: 'inland', river: false, lakes: false, islands: false, metroSeed: 0,
  water: [],
  land: [[[[0, 0], [4000, 0], [4000, 4000], [0, 4000]]]],
  riverSlice: null, bodies: [], reaches: [], shores: [], streams: [],
}

export const circleRing = (c: Pt, r: number, n: number): Pt[] =>
  Array.from({ length: n }, (_, i) => ({ x: c.x + r * trig.cos((2 * Math.PI * i) / n), y: c.y + r * trig.sin((2 * Math.PI * i) / n) }))

export const distToRing = (p: Pt, ring: Pt[]): number => distToPolyline(p, [...ring, ring[0]])

export const expectBox = (ring: Pt[], box: { x0: number; y0: number; x1: number; y1: number }, tol: number): void => {
  const xs = ring.map((p) => p.x), ys = ring.map((p) => p.y)
  expect(Math.abs(Math.min(...xs) - box.x0)).toBeLessThanOrEqual(tol)
  expect(Math.abs(Math.min(...ys) - box.y0)).toBeLessThanOrEqual(tol)
  expect(Math.abs(Math.max(...xs) - box.x1)).toBeLessThanOrEqual(tol)
  expect(Math.abs(Math.max(...ys) - box.y1)).toBeLessThanOrEqual(tol)
}

/** circular-arc points from a to b (both included) with total angle `degrees`, bulging to the left of a -> b ('inward' for a counter-clockwise lot) */
export const arc = (a: Pt, b: Pt, degrees: number, n: number, _side: 'inward'): Pt[] => {
  const th = (degrees * Math.PI) / 180, L = trig.hypot(b.x - a.x, b.y - a.y), r = L / 2 / trig.sin(th / 2)
  const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L }, nrm = { x: -u.y, y: u.x }
  const c = { x: (a.x + b.x) / 2 + nrm.x * (r * trig.cos(th / 2) * -1), y: (a.y + b.y) / 2 + nrm.y * (r * trig.cos(th / 2) * -1) }
  return Array.from({ length: n }, (_, i) => {
    const f = -th / 2 + (th * i) / (n - 1)
    return { x: c.x + r * (trig.sin(f) * u.x + trig.cos(f) * nrm.x), y: c.y + r * (trig.sin(f) * u.y + trig.cos(f) * nrm.y) }
  })
}

export const insideOrOn = (p: Pt, ring: Pt[], tol: number): boolean => pointInRings(p, [ring]) || distToRing(p, ring) <= tol

/** w x h L with a bite x bite notch at the top right corner, counter-clockwise */
export const lShape = (w: number, h: number, bite: number): Pt[] => [
  { x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h - bite }, { x: w - bite, y: h - bite }, { x: w - bite, y: h }, { x: 0, y: h },
]

/** n points of a circular arc around c, from angle 0 to `degrees` (counter-clockwise, bulging away from c) */
export const arcSide = (c: Pt, r: number, degrees: number, n: number): Pt[] =>
  Array.from({ length: n }, (_, i) => {
    const a = (degrees * Math.PI / 180 * i) / (n - 1)
    return { x: c.x + r * trig.cos(a), y: c.y + r * trig.sin(a) }
  })

/** largest intersection area over all pairs of polygons */
export const pairOverlapMax = (polys: Pt[][]): number => {
  const boxes = polys.map(boxOf)
  let max = 0
  for (let i = 0; i < polys.length; i++) for (let j = i + 1; j < polys.length; j++) {
    const a = boxes[i], b = boxes[j]
    if (a.x0 >= b.x1 || b.x0 >= a.x1 || a.y0 >= b.y1 || b.y0 >= a.y1) continue
    const ring = (p: Pt[]) => p.map((q) => [q.x, q.y] as [number, number])
    const area = intersection([ring(polys[i])], [ring(polys[j])]).reduce((s, poly) => s + Math.abs(ringArea(poly[0].slice(0, -1).map(([x, y]) => ({ x, y })))), 0)
    max = Math.max(max, area)
  }
  return max
}

/** index pairs whose intersection exceeds `min` m2, with the area (x-sorted sweep over the boxes) */
export const overlapPairs = (polys: Pt[][], min: number): Array<[number, number, number]> => {
  const boxes = polys.map(boxOf), out: Array<[number, number, number]> = []
  const order = polys.map((_, i) => i).sort((i, j) => boxes[i].x0 - boxes[j].x0)
  const ring = (p: Pt[]) => p.map((q) => [q.x, q.y] as [number, number])
  for (let ii = 0; ii < order.length; ii++) for (let jj = ii + 1; jj < order.length; jj++) {
    const i = order[ii], j = order[jj], a = boxes[i], b = boxes[j]
    if (b.x0 >= a.x1) break
    if (a.y0 >= b.y1 || b.y0 >= a.y1) continue
    const area = intersection([ring(polys[i])], [ring(polys[j])]).reduce((s, poly) => s + Math.abs(ringArea(poly[0].slice(0, -1).map(([x, y]) => ({ x, y })))), 0)
    if (area > min) out.push([i, j, area])
  }
  return out
}

/** length of a lot's chord */
export const frontage = (lot: { chord: [Pt, Pt] }): number => trig.hypot(lot.chord[1].x - lot.chord[0].x, lot.chord[1].y - lot.chord[0].y)

/** interior angles in degrees (ring in either orientation) */
export const interiorAngles = (ring: Pt[]): number[] => {
  const s = ringArea(ring) >= 0 ? 1 : -1, n = ring.length
  return ring.map((p, i) => {
    const a = ring[(i + n - 1) % n], b = ring[(i + 1) % n]
    const turn = trig.atan2((p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x), (p.x - a.x) * (b.x - p.x) + (p.y - a.y) * (b.y - p.y))
    return 180 - (s * turn * 180) / Math.PI
  })
}

/** shortest non-arc edge: arc points turn <= 15.5 degrees; an arc edge has both ends arc points, or one and continues an arc run (fitbox arcEdges) */
export const minNonArcEdge = (ring: Pt[]): number => {
  const n = ring.length
  const arcPt = interiorAngles(ring).map((a) => Math.abs(180 - a) <= 15.5)
  const arc = arcEdges(ring, (i) => arcPt[i])
  let m = Infinity
  for (let i = 0; i < n; i++) if (!arc[i]) m = Math.min(m, trig.hypot(ring[(i + 1) % n].x - ring[i].x, ring[(i + 1) % n].y - ring[i].y))
  return m
}

/** R7 corner lot quad (corner, projection, inner point, projection) for interior angle theta, depth D 16 */
export const cornerQuad = (thetaDeg: number, D = 16): Pt[] => {
  const th = (thetaDeg * Math.PI) / 180, t = D / trig.tan(th / 2), m = D / trig.sin(th / 2)
  return [{ x: 0, y: 0 }, { x: t, y: 0 }, { x: m * trig.cos(th / 2), y: m * trig.sin(th / 2) }, { x: t * trig.cos(th), y: t * trig.sin(th) }]
}
export const q90 = cornerQuad(90), q65 = cornerQuad(65), q40 = cornerQuad(40)

/** angle is 90 or 270 degrees within 1 */
export const near90or270 = (a: number): boolean => Math.min(Math.abs(a - 90), Math.abs(a - 270)) <= 1

/** first composite with this id on a 60 x 40 box (seeds 0..999), failing loudly when none comes up */
export const firstWith = (id: keyof typeof COMPOSITES) => {
  const c = COMPOSITES[id], box = { origin: { x: 0, y: 0 }, angle: 0, w: 60, d: 40 }
  for (let s = 0; s < 1000; s++) {
    const r = makeComposite(box, c.zones[0], c.density[0], false, mulberry32(s))
    if (r && r.shape === id) return r
  }
  throw new Error(`no ${id} composite within 1000 seeds`)
}

/** every vertex of inner lies inside outer or within tol of its edge */
export const insideRing = (inner: Pt[], outer: Pt[], tol: number): boolean => inner.every((p) => insideOrOn(p, outer, tol))

/** the smaller fit-box side on the ring's longest edge */
export const minWidth = (r: Pt[]): number => {
  const e = r.map((p, i): [Pt, Pt] => [p, r[(i + 1) % r.length]]).reduce((b, x) => (trig.hypot(x[1].x - x[0].x, x[1].y - x[0].y) > trig.hypot(b[1].x - b[0].x, b[1].y - b[0].y) ? x : b))
  const f = fitBox(r, e)
  return Math.min(f.w, f.d)
}

/** the polygons form one component under "touching <= 0.05 m" */
export const connected = (polys: Pt[][]): boolean => {
  const seen = new Set([0]), todo = [0]
  for (let i = todo.pop(); i !== undefined; i = todo.pop()) polys.forEach((p, j) => { if (!seen.has(j) && ringGap(polys[i], p) <= 0.05) { seen.add(j); todo.push(j) } })
  return seen.size === polys.length
}

/** the polygon has an edge parallel (<= 5 degrees) to one of the building's entrance facades, its midpoint within `tol` m of it (R61.3) */
export const nearFacade = (poly: Pt[], b: { shape: string; footprint: Pt[]; details?: Pt[][]; entrance?: number }, tol: number): boolean =>
  entranceFacades({ details: [], ...b } as Bld).facades.some((f) => {
    const u = { x: f.b.x - f.a.x, y: f.b.y - f.a.y }, L = trig.hypot(u.x, u.y)
    return poly.some((p, i) => {
      const q = poly[(i + 1) % poly.length], e = { x: q.x - p.x, y: q.y - p.y }, l = trig.hypot(e.x, e.y)
      if (l <= 1e-6 || Math.abs(u.x * e.y - u.y * e.x) / (L * l) > trig.sin((5 * Math.PI) / 180)) return false
      // the part of the lot edge that runs along the facade (a merged gap lot, visual wave B, runs past a staggered slab's end): its middle within tol of the facade
      const t = (v: Pt) => ((v.x - f.a.x) * u.x + (v.y - f.a.y) * u.y) / L, t0 = Math.max(0, Math.min(t(p), t(q))), t1 = Math.min(L, Math.max(t(p), t(q)))
      if (t1 < t0) return distToPolyline({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }, [f.a, f.b]) <= tol
      const k = (t(q) - t(p)) || 1, m = ((t0 + t1) / 2 - t(p)) / k
      return distToPolyline({ x: p.x + e.x * m, y: p.y + e.y * m }, [f.a, f.b]) <= tol
    })
  })

/** street edges of a piece's sides (setback >= 7) */
export const streetSegs = (sides: Side[]): Array<[Pt, Pt]> => sides.filter((s) => s.setback >= 7).flatMap((s) => s.pts.slice(1).map((p, i): [Pt, Pt] => [s.pts[i], p]))
/** a lot or drive of an estate network; `entry`: a drive with an entry mouth, `path`: its centreline (`paths`: every drive's of a network lot, `entries` their mouths); `aisles`: a lot's aisle rectangles */
export interface NetLot { poly: Pt[]; drive: boolean; entry?: boolean; path?: Pt[]; paths?: Pt[][]; pathKinds?: Array<'drive' | 'stub' | 'extension' | 'detour'>; entries?: Pt[][]; stub?: boolean; extension?: boolean; aisles?: Pt[][] }
/** a drive lot's drives: its path, or a network lot's paths, each with its kind */
const drivesOf = (l: NetLot): Array<{ p: Pt[]; kind: 'drive' | 'stub' | 'extension' | 'detour' }> => (!l.drive ? [] : l.paths ? l.paths.map((p, i) => ({ p, kind: l.pathKinds?.[i] ?? 'drive' })) : [{ p: l.path ?? [], kind: l.stub ? 'stub' : l.extension ? 'extension' : 'drive' }])
/** a drive lies within 1.25 m of a street edge or is crossed by it (a drive from the block outline crosses the piece's street edge); a lot only by an aisle end within 1.25 m (R61.8d) */
const reaches = (l: NetLot, streets: Array<[Pt, Pt]>) => l.drive
  ? streets.some(([a, b]) => l.poly.some((p, i) => distToPolyline(p, [a, b]) <= 1.25 || segmentsIntersect(p, l.poly[(i + 1) % l.poly.length], a, b)))
  : (l.aisles ?? []).flatMap(axisOf).some((p) => streets.some(([a, b]) => distToPolyline(p, [a, b]) <= 1.25))
const touching = (a: Pt[], b: Pt[]) => ringGap(a, b) <= 0.05
const components = (net: NetLot[]): NetLot[][] => {
  const comp = net.map((_, i) => i), find = (i: number): number => (comp[i] === i ? i : (comp[i] = find(comp[i])))
  net.forEach((a, i) => net.forEach((b, j) => { if (j > i && touching(a.poly, b.poly)) comp[find(j)] = find(i) }))
  const groups = new Map<number, NetLot[]>()
  net.forEach((l, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), l]))
  return [...groups.values()]
}
/** every R61.8e fallback stub, straight legs included: the drives the estate marked `stub` (not detour accesses, not the first entry); a network lot once per stub it holds */
export const stubDrives = (net: NetLot[]): NetLot[] => net.flatMap((l) => drivesOf(l).filter((d) => d.kind === 'stub').map(() => l))
/** the drive accesses of the T34 cap: entry drives that are neither stubs nor straight aisle extensions */
export const accessDrives = (net: NetLot[]): NetLot[] => net.filter((l) => l.drive && l.entry && !l.stub && !l.extension)
/** the access legs' centrelines of `accessDrives`: a drive's path; of a network lot (Task 15b, one outline per network) every path that starts at one of its entry mouths (0.05 m) */
export const accessPaths = (net: NetLot[]): Pt[][] => net.flatMap((l) => (!l.paths ? (accessDrives([l]).length ? [l.path!] : []) : drivesOf(l).filter((d) => (d.kind === 'drive' || d.kind === 'detour') && (l.entries ?? []).some((e) => insideOrOn(d.p[0], e, 0.05))).map((d) => d.p)))
/** every component of the network (lots and drives touching) reaches a street side: through its drives, its stub, or a lot's own aisle end on the street (R61.8d) */
export const connectedOrStub = (net: NetLot[], streets: Array<[Pt, Pt]>): boolean => components(net).every((g) => g.some((l) => reaches(l, streets)))

/** a short end of a front (entrance.ts `shortEnds`, the next stall step of a single row) is an R61.9 shortening when that step meets a building or another lot by more than 0.5 m2, or leaves the pieces */
export const obstructedAt = (step: Pt[], buildings: Pt[][], lots: Pt[][], pieces: Pt[][]): boolean => {
  const ring = (r: Pt[]) => r.map((q) => [q.x, q.y] as [number, number]), area = (g: ReturnType<typeof intersection>) => g.reduce((t, pg) => t + Math.abs(ringArea(pg[0].slice(0, -1).map(([x, y]) => ({ x, y })))), 0), P = [ring(step)]
  const hit = (r: Pt[]) => { const b = boxOf(r), c = boxOf(step); return b.x0 < c.x1 && c.x0 < b.x1 && b.y0 < c.y1 && c.y0 < b.y1 && area(intersection(P, [ring(r)])) > 0.5 }
  return buildings.some(hit) || lots.some(hit) || area(difference(P, ...pieces.map((r) => [ring(r)]))) > 0.5
}

/** the least distance from segment a-b to a ring (0 when they cross or the segment starts inside) */
const segRing = (a: Pt, b: Pt, ring: Pt[]): number =>
  pointInRings(a, [ring]) || ring.some((p, i) => segmentsIntersect(a, b, p, ring[(i + 1) % ring.length])) ? 0 : Math.min(distToRing(a, ring), distToRing(b, ring), ...ring.map((p) => distToPolyline(p, [a, b])))
/**
 * T34 (ruling 2026-10-26): a leg's angle to its street, 0-90 degrees. Its mouth is where the leg crosses a street side's edge line (`reach`, one polyline per
 * chord), else its first point; every side within 1.25 m of the mouth is measured by its chord and the best counts; no side so near: the chord nearest the first point
 */
export const legAngle = (a: Pt, b: Pt, chords: Array<[Pt, Pt]>, reach?: Pt[][]): number => {
  const deg = ([c0, c1]: [Pt, Pt]) => (trig.asin(Math.min(1, Math.abs((b.x - a.x) * (c1.y - c0.y) - (b.y - a.y) * (c1.x - c0.x)) / (trig.hypot(b.x - a.x, b.y - a.y) * trig.hypot(c1.x - c0.x, c1.y - c0.y)))) * 180) / Math.PI
  const ts = (reach ?? []).flatMap((r) => r.slice(1).flatMap((q, i) => { const t = segHit(a, b, r[i], q); return t === null ? [] : [t] }))
  const m = ts.length ? { x: a.x + (b.x - a.x) * Math.min(...ts), y: a.y + (b.y - a.y) * Math.min(...ts) } : a
  const near = reach ? chords.filter((_, k) => reach[k] && distToPolyline(m, reach[k]) <= 1.25) : []
  return near.length ? Math.max(...near.map(deg)) : deg(chords.reduce((q, w) => (distToPolyline(a, [w[0], w[1]]) < distToPolyline(a, [q[0], q[1]]) ? w : q)))
}

/**
 * T34 / R61.8d: every straight aisle extension (`extension` drive) is one leg, <= 15 m, its centreline >= 2 m clear of the buildings and of the lots
 * other than those at its inner end, and within 90 +- 15 degrees of its street side (`legAngle`: the best side within 1.25 m of its mouth)
 */
export const extensionFaults = (net: NetLot[], chords: Array<[Pt, Pt]>, buildings: Pt[][], reach?: Pt[][]): string[] => net.flatMap((l) => drivesOf(l).filter((d) => d.kind === 'extension').map((d) => d.p)).flatMap((p, k) => {
  const out: string[] = []
  if (p.length !== 2) return [`${k}: ${p.length - 1} legs`]
  const [a, b] = p, len = trig.hypot(b.x - a.x, b.y - a.y)
  if (len > 15 + 1e-6) out.push(`${k}: ${len.toFixed(1)} m long`)
  const lots = net.filter((x) => !x.drive && !insideOrOn(b, x.poly, 0.05)).map((x) => x.poly), gap = Math.min(Infinity, ...[...buildings, ...lots].map((r) => segRing(a, b, r)))
  if (gap < 2 - 0.05) out.push(`${k}: ${gap.toFixed(2)} m clear`)
  const deg = legAngle(a, b, chords, reach)
  if (deg < 75 - 1e-6) out.push(`${k}: ${deg.toFixed(1)} deg to its street`)
  return out
})

/** T26 (ruling, Task 15 round 5): an uncovered end is a dropped row's when its would-be lot overlaps (> 0.5 m2) a ring R61.8e dropped in front of that building's own entrance facade (`nearFacade`, 3.05 m) */
export const droppedEnd = (rest: Pt[], rows: Pt[][], b: { shape: string; footprint: Pt[]; entrance?: number }): boolean =>
  rows.some((r) => nearFacade(r, b, 3.05) && pairOverlapMax([rest, r]) > 0.5)

/**
 * T34 / R61.8f as written (ruling 2026-10-26, S782 B15702): a lot's way may exceed 2 l + 60 only when the block's 4 accesses (drawn and detour; extensions and stubs aside) are spent
 * and every detoured lot's overshoot was at least the uncovered lot's. A detoured lot's overshoot is measured with its detour taken out (path and ring), the other detours kept.
 */
export const detourFaults = (net: Array<{ poly: Pt[]; layout: ParkingLayout }>, streets: Array<[Pt, Pt]>, footprints: Pt[][], o: Parameters<typeof detourOvershoots>[3] = {}): string[] => {
  const over = detourOvershoots(net, streets, footprints, o)
  if (!over.length) return []
  const kinds = (l: ParkingLayout) => l.pathKinds ?? [l.stub ? 'stub' : l.extension ? 'extension' : 'drive']
  const all = net.flatMap((n) => (n.layout.path ? (n.layout.paths ?? [n.layout.path]).map((p, k) => ({ n, p, k, kind: kinds(n.layout)[k] ?? 'drive' })) : []))
  const acc = all.filter((x) => (x.kind === 'drive' || x.kind === 'detour') && x.n.layout.entries.some((e) => insideOrOn(x.p[0], e, 0.05)))
  if (acc.length < 4) return over.map((x) => `${x.msg} with ${acc.length} accesses`)
  const worst = Math.max(...over.map((x) => x.over)), out: string[] = []
  for (const d of all.filter((x) => x.kind === 'detour')) {
    const end = d.p[d.p.length - 1], lot = net.find((n) => !n.layout.path && insideOrOn(end, n.poly, 0.5))
    if (!lot) { out.push(`detour ending at ${end.x.toFixed(1)},${end.y.toFixed(1)} in no lot`); continue }
    const without = net.flatMap((n) => {
      if (n !== d.n) return [n]
      const ps = n.layout.paths ?? [n.layout.path!], rest = ps.filter((_, k) => k !== d.k)
      if (!rest.length) return []
      const cut = difference([n.poly.map((q) => [q.x, q.y] as [number, number])], [drivePoly(d.p).map((q) => [q.x, q.y] as [number, number])]).map((pg) => pg[0].slice(0, -1).map(([x, y]) => ({ x, y })))
      const poly = cut.reduce((b, r) => (Math.abs(ringArea(r)) > Math.abs(ringArea(b)) ? r : b), [] as Pt[])
      return poly.length < 3 ? [] : [{ poly, layout: { ...n.layout, path: rest[0], paths: rest, pathKinds: n.layout.pathKinds?.filter((_, k) => k !== d.k) } }]
    })
    const mine = detourOvershoots(without, streets, footprints, o).find((x) => without[x.i] === lot)?.over ?? 0
    if (mine < worst - 1e-6) out.push(`detour to a lot with overshoot ${mine.toFixed(1)} while one of ${worst.toFixed(1)} is uncovered`)
  }
  return out
}
