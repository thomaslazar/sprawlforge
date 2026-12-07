import { difference, inflate, intersection, union, type Geom } from '../clip'
import { insetByClipping } from '../streets/lots'
import { ringArea, ringCentroid, pointInRings, type Pt } from '../geometry'
import type { Rng } from '../rng'
import type { LandmarkKind, LotKind } from '../types'
import { driveLot, entranceEdge, rayHit } from './entrance'
import { boxRing, subBox, type FitBox } from './fitbox'
import { parkLot, solids, type Bld, type LotOut } from './layout'
import type { BoxEdge } from './parking'
import { parkContents } from './parks'
import { isSimple, simpleParts } from './strips'
import { closeShortEdges, fitShape, placeBoxes } from './shapes'
import * as trig from '../math'

export { LANDMARK_DEFS, type LandmarkZone } from './landmark-defs'

/** a landmark's drawn content in its ground frame (x 0..gw along the front, y 0..gd inward, front at y = 0) */
export interface Contents {
  buildings: Array<{ footprint: Pt[]; details: Pt[][] }>
  details: Pt[][]
  subs: Array<{ poly: Pt[]; kind: LotKind }>
  filler: LotKind
  /** R48 parking boxes [x0, y0, x1, y1]; edges in the box's own frame (front = y0, back = y1, start = x0, end = x1) */
  lots?: Array<{ box: [number, number, number, number]; front: BoxEdge; street: BoxEdge }>
  /** R58 park areas (`green` lots) */
  greens?: Pt[][]
  /** the whole block is one park: everything of the main piece but the compound box [x0, y0, x1, y1] (ground frame, taken out to the piece's front edge); `anchor` is an extra path entrance on the compound's edge */
  park?: { compound: [number, number, number, number]; anchor: Pt }
  /** a drop-off loop's centreline (a 6 m driveway), first and last point on the front (y = 0): the site runs both ends on to the block outline (`dropoffLot`) */
  dropoff?: Pt[]
  variant?: 'discounter'
  /** the ground's depth when the draw shortens it (F24's discounter: 49 of the table's 70) */
  depth?: number
}

/** R25: a circle is 24 points */
export const circle = (cx: number, cy: number, diameter: number): Pt[] =>
  Array.from({ length: 24 }, (_, i) => ({ x: cx + (diameter / 2) * trig.cos((2 * Math.PI * i) / 24), y: cy + (diameter / 2) * trig.sin((2 * Math.PI * i) / 24) }))
/** regular octagon with axis-parallel edges: vertices at 22.5 + 45 i degrees */
const octagon = (cx: number, cy: number, r: number): Pt[] => Array.from({ length: 8 }, (_, i) => { const a = (Math.PI / 8) * (2 * i + 1); return { x: cx + r * trig.cos(a), y: cy + r * trig.sin(a) } })
const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]
/** half disc on the flat edge's centre (cx, cy), radius r, bulging toward +y (up = 1) or -y (up = -1): 12 segments */
const semicircle = (cx: number, cy: number, r: number, up: 1 | -1): Pt[] => Array.from({ length: 13 }, (_, i) => ({ x: cx + r * trig.cos((Math.PI * i) / 12), y: cy + up * r * trig.sin((Math.PI * i) / 12) }))
/** the union of the parts as one ring (the parts overlap, so there is one outer ring) */
const merge = (...parts: Pt[][]): Pt[] => {
  const r = solids(union([ring(parts[0])], ...parts.slice(1).map((p) => [ring(p)] as Geom)))
  if (r.length !== 1) throw new Error(`landmark union has ${r.length} rings`)
  return r[0]
}
const box = (x: number, y: number, x1: number, y1: number): FitBox => ({ origin: { x, y }, angle: 0, w: x1 - x, d: y1 - y })

/** R55/R56 local landmarks: F24 hall at the rear with the lot in front, F25 clinic with its lot and park */
const supermarket = (rng: Rng): Contents => {
  const variant = rng.weighted([['supermarket', 1], ['discounter', 0.35]] as const)
  // R55 (amended 2026-10-23): 16 m per parking module (two / one) from the street, 4 m walkway, the hall, 4 m margin at the rear (a margin before the lot would make the yard a ring round it)
  const [x0, x1, hd, modules] = variant === 'supermarket' ? [12.5, 57.5, 30, 2] : [15, 55, 25, 1]
  const lotEnd = 16 * modules, y0 = lotEnd + 4, depth = y0 + hd + 4
  return {
    buildings: [{ footprint: rect(x0, y0, x1, y0 + hd), details: [] }], details: [], subs: [{ poly: rect(0, lotEnd, 70, y0), kind: 'plaza' }], filler: 'yard', depth,
    lots: [{ box: [0, 0, 70, lotEnd], front: 'back', street: 'front' }], ...(variant === 'discounter' ? { variant } : {}),
  }
}

export const CONTENTS: Partial<Record<LandmarkKind, (gw: number, gd: number, rng: Rng) => Contents>> = {
  church: () => ({
    buildings: [{ footprint: merge(rect(11, 11, 29, 61), rect(3, 41, 37, 53), semicircle(20, 61, 9, 1), rect(15, 5, 25, 15)), details: [] }],
    details: [], subs: [{ poly: rect(0, 0, 40, 14), kind: 'plaza' }], filler: 'green',
  }),
  cathedral: () => ({
    buildings: [{ footprint: merge(rect(16.5, 31.5, 43.5, 106.5), rect(4.5, 76.5, 55.5, 94.5), semicircle(30, 106.5, 13.5, 1), rect(9, 24, 24, 39), rect(36, 24, 51, 39)), details: [] }],
    details: [], subs: [], filler: 'plaza',
  }),
  mosque: () => ({ buildings: [{ footprint: rect(5, 35, 45, 75), details: [circle(25, 55, 20)] }], details: [rect(5, 5, 45, 35), circle(46, 6, 6)], subs: [], filler: 'plaza' }),
  theatre: () => ({
    buildings: [{ footprint: merge(rect(10, 30, 50, 42), semicircle(30, 60, 20, -1), rect(10, 60, 50, 70), rect(15, 70, 45, 100)), details: [] }],
    details: [], subs: [], filler: 'plaza',
  }),
  museum: () => ({
    buildings: [{ footprint: merge(rect(5, 16, 85, 36), rect(5, 36, 25, 56), rect(65, 36, 85, 56)), details: [] }],
    details: Array.from({ length: 8 }, (_, k) => circle(10 + 10 * k, 8, 2)), subs: [], filler: 'plaza',
  }),
  campus: (_gw, _gd, rng) => ({
    buildings: [{ footprint: fitShape('A8', box(15, 10, 105, 60), rng).footprint, details: [] }, ...[15, 50, 85].map((x) => ({ footprint: rect(x, 72, x + 20, 92), details: [] }))],
    details: [23, 58, 93].map((x) => rect(x, 60, x + 4, 72)), subs: [], filler: 'green',
  }),
  stadium: (_gw, _gd, rng) => ({
    buildings: [{ footprint: fitShape('A22', box(5, 35, 155, 145), rng).footprint, details: [rect(27.5, 56, 132.5, 124), [{ x: 80, y: 56 }, { x: 80, y: 124 }], circle(80, 90, 18)] }],
    details: [], subs: [], filler: 'yard', lots: [{ box: [50, 6, 110, 33], front: 'back', street: 'front' }],
  }),
  watertower: (gw, gd) => ({ buildings: [{ footprint: circle(20, 20, 30), details: [] }], details: [rect(0, 0, gw, gd)], subs: [], filler: 'yard' }),
  temple: () => ({ buildings: [{ footprint: octagon(25, 25, 16.24), details: [] }], details: [], subs: [], filler: 'green' }),
  cityhall: () => ({ buildings: [{ footprint: [[5, 15], [19, 15], [19, 51], [61, 51], [61, 15], [75, 15], [75, 65], [5, 65]].map(([x, y]) => ({ x, y })), details: [] }], details: [], subs: [], filler: 'plaza' }),
  tvtower: () => ({ buildings: [{ footprint: circle(25, 25, 9), details: [] }, { footprint: rect(15, 38, 35, 50), details: [] }], details: [circle(25, 25, 30)], subs: [], filler: 'plaza' }),
  mall: () => ({ buildings: [{ footprint: rect(5, 45, 125, 125), details: [] }], details: [], subs: [], filler: 'yard', lots: [{ box: [20, 0, 110, 40], front: 'back', street: 'front' }] }),
  arena: () => ({ buildings: [{ footprint: circle(55, 85, 90), details: [circle(55, 85, 50)] }], details: [], subs: [], filler: 'plaza', lots: [{ box: [25, 11, 85, 38], front: 'back', street: 'front' }] }),
  fairground: (_gw, _gd, rng) => ({
    buildings: placeBoxes(rect(56, 0, 100, 80), 6, () => { const s = rng.int(10, 15); return [s, s] }, 3, 4, rng).map(([x, y, w]) => ({ footprint: circle(x + w / 2, y + w / 2, w), details: [] })),
    details: [circle(28, 40, 50), ...Array.from({ length: 8 }, (_, k) => [{ x: 28, y: 40 }, { x: 28 + 25 * trig.cos((k * Math.PI) / 4), y: 40 + 25 * trig.sin((k * Math.PI) / 4) }])],
    subs: [], filler: 'plaza',
  }),
  prison: () => {
    const wing = (k: number): Pt[] => { const a = (-90 + 72 * k) * (Math.PI / 180), ux = trig.cos(a), uy = trig.sin(a), at = (l: number, w: number) => ({ x: 65 + l * ux - w * uy, y: 50 + l * uy + w * ux }); return [at(0, -6), at(40, -6), at(40, 6), at(0, 6)] }
    return { buildings: [{ footprint: closeShortEdges(merge(rect(55, 40, 75, 60), ...[0, 1, 2, 3, 4].map(wing)), 3), details: [] }], details: [rect(5, 5, 125, 95), rect(11, 11, 119, 89)], subs: [], filler: 'yard' }
  },
  powerplant: (gw, gd) => ({ buildings: [rect(10, 30, 70, 70), circle(92, 22, 35), circle(92, 58, 35)].map((footprint) => ({ footprint, details: [] })), details: [circle(20, 15, 6), rect(0, 0, gw, gd)], subs: [], filler: 'yard' }),
  waterworks: (gw, gd) => ({
    buildings: [rect(75, 8, 95, 20), ...[[20, 45], [50, 45], [80, 45], [35, 68], [65, 68]].map(([x, y]) => circle(x, y, 20))].map((footprint) => ({ footprint, details: [] })), // the control building first: it is the main one
    details: [rect(0, 0, gw, gd)], subs: [{ poly: rect(5, 5, 35, 25), kind: 'pool' }, { poly: rect(40, 5, 70, 25), kind: 'pool' }], filler: 'yard',
  }),
  cemetery: (gw, gd) => ({
    buildings: [{ footprint: rect(82, 2, 97, 27), details: [] }], details: [rect(0, 0, gw, gd)],
    subs: [rect(0, 27, 150, 33), rect(0, 57, 150, 63), rect(0, 87, 150, 93), rect(72, 0, 78, 110)].map((poly) => ({ poly, kind: 'plaza' as const })), filler: 'green',
  }),
  fortress: () => ({
    buildings: [{ footprint: rect(53, 53, 77, 77), details: [] }],
    details: [Array.from({ length: 10 }, (_, i) => { const a = ((-90 + 36 * i) * Math.PI) / 180, r = i % 2 ? 40 : 60; return { x: 65 + r * trig.cos(a), y: 65 + r * trig.sin(a) } })],
    subs: [{ poly: rect(40, 40, 90, 90), kind: 'plaza' }], filler: 'yard',
  }),
  datafort: (gw, gd) => ({
    buildings: [{ footprint: rect(15, 17, 85, 67), details: [] }], details: [rect(0, 0, gw, gd), rect(10, 10, 90, 70), rect(47, 2, 53, 8)],
    subs: [], filler: 'yard', lots: [{ box: [56, 0, 86, 16], front: 'back', street: 'front' }],
  }),
  biodome: () => ({ buildings: [{ footprint: circle(50, 50, 80), details: [circle(50, 50, 50)] }], details: [], subs: [], filler: 'green' }),
  supermarket: (_gw, _gd, rng) => supermarket(rng),
  // the drop-off (user 2026-12-03): a U drive from the street to a lane at the main facade round a green island (the ground's filler); the forecourt plaza round it
  clinic: () => ({
    buildings: [{ footprint: merge(rect(20, 28, 80, 46), rect(62, 46, 80, 76)), details: [] }], details: [],
    subs: [rect(20, 0, 80, 8), rect(20, 8, 38, 28), rect(62, 8, 80, 28), rect(38, 22, 62, 28)].map((poly) => ({ poly, kind: 'plaza' as const })),
    filler: 'green', lots: [{ box: [90, 0, 140, 56], front: 'start', street: 'front' }],
    park: { compound: [20, 0, 140, 78], anchor: { x: 71, y: 78 } }, // the wing's rear, on the compound's back edge: always open to the park behind
    dropoff: [{ x: 35, y: 0 }, { x: 35, y: 25 }, { x: 65, y: 25 }, { x: 65, y: 0 }],
  }),
  droneport: () => ({
    buildings: [{ footprint: rect(50, 4, 80, 24), details: [] }],
    details: [32, 48, 64].flatMap((y) => [6, 27, 48, 69].map((x) => rect(x, y, x + 12, y + 12))),
    subs: [], filler: 'plaza', lots: [{ box: [8, 0, 48, 16], front: 'end', street: 'front' }],
  }),
}

const MIN_AREA = 0.5, SLIVER = 400
const ring = (p: Pt[]) => p.map((q) => [q.x, q.y] as [number, number])
const area = (p: Pt[]) => Math.abs(ringArea(p))
/** `poly` less `away`, as simple rings (a hole is bridged) */
const cut = (poly: Pt[], away: Pt[][]): Pt[][] => (away.length ? solids(difference([ring(poly)], ...away.map((a) => [ring(a)] as Geom))) : [poly]).filter((p) => area(p) >= MIN_AREA)
const both = (a: Pt[], b: Pt[]): Pt[][] => solids(intersection([ring(a)], [ring(b)])).filter((p) => area(p) >= MIN_AREA)

/**
 * The lots of a landmark block (R42, R48): the ground lot (the filler kind, holding every building) = the ground less its sub-lots;
 * sub-lots in table order = (sub ∩ ground) − buildings − earlier lots; each R48 box a parking lot (null: stays filler);
 * the rest of every piece is `yard`, the piece holding the ground split by the ground frame's four bands so no yard ring holds a hole.
 * Buildings under 60 m2 and the ground's own marks go to `details`.
 */
export function landmarkLots(id: string, c: Contents, ground: FitBox, pieces: Pt[][], rng: Rng): { lots: LotOut[]; details: Pt[][] } {
  const at = (p: Pt) => subBox(ground, p.x, p.y, 0, 0).origin, world = (r: Pt[]) => r.map(at)
  const G = boxRing(ground), details = c.details.map(world), blds: Bld[] = []
  for (const b of c.buildings) {
    const fp = world(b.footprint)
    if (area(fp) < 60) details.push(fp)
    else blds.push({ shape: id, footprint: fp, details: b.details.map(world) })
  }
  const main = blds[0] ?? null // Contents[0] is the main building: entrance, POI anchor (pois.ts) and the R48 lots' served building
  if (main) main.entrance = entranceEdge(main.footprint, at({ x: ground.w / 2, y: 0 }))
  const lots: LotOut[] = [], taken: Pt[][] = []
  const parking: LotOut[] = []
  for (const { box: [x0, y0, x1, y1], front, street } of c.lots ?? []) {
    const l = parkLot(subBox(ground, x0, y0, x1 - x0, y1 - y0), front, street, 'none', main ? [main] : [], rng, false, true) // one lot, no walkway (visual wave B)
    if (l) { parking.push(l); taken.push(l.poly) }
  }
  const subLots: LotOut[] = []
  for (const s of c.subs) {
    if (s.kind === c.filler) continue
    for (const part of both(ringCcw(world(s.poly)), G).flatMap((p) => cut(p, [...blds.map((b) => b.footprint), ...taken]))) { taken.push(part); subLots.push({ poly: part, kind: s.kind, buildings: [] }) }
  }
  // R58: every park area with its paths, pond, pavilion and trees (the pieces of the area inside the ground, minus what stands there)
  for (const gr of c.greens ?? []) {
    // a split area: its largest piece is the park (one pavilion), a piece under 400 m2 stays plain green
    const parts = both(ringCcw(world(gr)), G).flatMap((p) => cut(p, [...blds.map((b) => b.footprint), ...taken])).sort((p, q) => area(q) - area(p))
    parts.forEach((g, k) => {
      if (area(g) < SLIVER) { taken.push(g); subLots.push({ poly: g, kind: 'green', buildings: [] }); return }
      const park = parkContents(g, rng, { pavilion: k === 0 })
      details.push(...park.details)
      for (const l of park.lots) { if (l.kind !== 'pool') taken.push(l.poly); subLots.push(l) }
    })
  }
  if (c.park) { // the whole block is one park: the main piece less the compound (out to the front edge); the largest part gets the paths from the anchor, the rest of the block is plain green
    const [x0, , x1, y1] = c.park.compound, L = 20000
    const parts = cut(ringCcw(pieces[0]), [world(rect(x0, -L, x1, y1))]).sort((p, q) => area(q) - area(p))
    const park = parkContents(parts[0], rng, { pavilion: true, anchors: [at(c.park.anchor)] })
    details.push(...park.details)
    for (const l of park.lots) { if (l.kind !== 'pool') taken.push(l.poly); subLots.push(l) }
    for (const g of [...parts.slice(1), ...pieces.slice(1), ...cut(ringCcw(pieces[0]), [G, ...parts])]) subLots.push({ poly: g, kind: 'green', buildings: [] })
  }
  // a remainder that touches itself (a zero-width pinch where a sub-lot meets the ground's edge) is opened by a 5 cm inset and grown back: emit would drop the ring with its buildings
  const mend = (poly: Pt[]): Pt[][] => isSimple(poly) ? [poly] : insetByClipping(poly, 0.05).flatMap((q) => solids(inflate(ring(q), 0.05)))
  for (const poly of cut(G, taken).flatMap(mend)) lots.push({ poly, kind: c.filler, buildings: blds.filter((b) => pointInRings(ringCentroid(b.footprint), [poly])) })
  lots.push(...parking, ...subLots)
  // the rest of the pieces: yard
  const L = 20000, band = (x0: number, y0: number, x1: number, y1: number) => world(rect(x0, y0, x1, y1))
  const bands = [band(-L, -L, L, 0), band(-L, ground.d, L, L), band(-L, 0, 0, ground.d), band(ground.w, 0, L, ground.d)]
  for (const piece of c.park ? [] : pieces) {
    const parts = both(piece, G).length ? bands.flatMap((b) => both(piece, b)) : [ringCcw(piece)]
    for (const poly of parts) lots.push({ poly, kind: 'yard', buildings: [] })
  }
  return { lots, details }
}
/** `c.dropoff` on the site as a driveway lot: both front ends run out to the block outline (`footprint`), entries at both; null when an end finds it more than 40 m off (P1 B1905: a 28 m band; S2268 B5907: the front faces no street) */
export function dropoffLot(c: Contents, ground: FitBox, footprint: Pt[]): LotOut | null {
  if (!c.dropoff) return null
  const at = (p: Pt) => subBox(ground, p.x, p.y, 0, 0).origin, o = at({ x: 0, y: 0 }), f = at({ x: 0, y: -1 }), u = { x: f.x - o.x, y: f.y - o.y }
  const path = c.dropoff.map(at), n = path.length - 1, a = rayHit(path[0], u, footprint), b = rayHit(path[n], u, footprint)
  if (!a || !b || trig.hypot(a.x - path[0].x, a.y - path[0].y) > 40 || trig.hypot(b.x - path[n].x, b.y - path[n].y) > 40) return null
  const d = driveLot([a, ...path.slice(1, n), b], footprint, 'both'), ps = simpleParts(ringCcw(d.poly)) // the lot pass keeps a drive ring only as it is simple (T11, as estateDrives' strict)
  return ps.length === 1 ? { ...d, poly: ps[0] } : null
}
const ringCcw = (r: Pt[]) => (ringArea(r) < 0 ? [...r].reverse() : r)
