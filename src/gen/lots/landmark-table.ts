import { difference, intersection, type Geom } from '../clip'
import { ringArea, ringCentroid, pointInRings, type Pt } from '../geometry'
import type { Rng } from '../rng'
import type { LandmarkKind, LotKind } from '../types'
import { entranceEdge } from './entrance'
import { boxRing, subBox, type FitBox } from './fitbox'
import { parkLot, solids, type Bld, type LotOut } from './layout'
import type { BoxEdge } from './parking'
import { placeBoxes } from './shapes'

/** R41 zone names (`centre` and `any` as R18) */
export type LandmarkZone = 'residential' | 'mixed' | 'commerce' | 'corp' | 'industrial' | 'fringe' | 'centre' | 'any'

interface Def { id: string; ground: [number, number]; zones: LandmarkZone[]; rarity: number; label: string }
const U = 0.35, R = 0.08, V = 0.02
const d = (id: string, ground: [number, number], zones: LandmarkZone[], rarity: number, label: string): Def => ({ id, ground, zones, rarity, label })
/** R42 (m; ground w along the front, d inward); the stadium and arena grounds are the plan's R48 fit (160 x 150, 110 x 140); F24-F26 are local landmarks (§4.6), never drawn by R40 */
export const LANDMARK_DEFS: Record<LandmarkKind, Def> = {
  church: d('F1', [40, 70], ['mixed', 'residential'], U, 'church'),
  cathedral: d('F2', [60, 120], ['centre'], R, 'cathedral'),
  temple: d('F3', [50, 50], ['residential'], U, 'temple'),
  mosque: d('F4', [50, 80], ['mixed'], U, 'mosque'),
  cityhall: d('F5', [80, 80], ['centre', 'commerce'], R, 'city hall'),
  theatre: d('F6', [60, 100], ['commerce'], R, 'theatre'),
  museum: d('F7', [90, 60], ['commerce', 'corp'], R, 'museum'),
  campus: d('F8', [120, 100], ['mixed', 'residential'], U, 'campus'),
  prison: d('F9', [130, 100], ['fringe', 'industrial'], R, 'prison'),
  powerplant: d('F10', [120, 80], ['industrial'], R, 'power plant'),
  waterworks: d('F11', [100, 80], ['industrial'], U, 'waterworks'),
  watertower: d('F12', [40, 40], ['industrial', 'fringe'], U, 'water tower'),
  tvtower: d('F13', [50, 50], ['any'], R, 'TV tower'),
  mall: d('F15', [130, 130], ['commerce', 'fringe'], U, 'mall'),
  stadium: d('F16', [160, 150], ['fringe'], R, 'stadium'),
  arena: d('F17', [110, 140], ['commerce', 'fringe'], R, 'arena'),
  fairground: d('F18', [100, 80], ['fringe'], R, 'fairground'),
  cemetery: d('F19', [150, 110], ['residential', 'fringe'], U, 'cemetery'),
  fortress: d('F20', [130, 130], ['any'], V, 'fortress'),
  datafort: d('F21', [100, 80], ['corp'], U, 'data fort'),
  biodome: d('F22', [100, 100], ['corp', 'fringe'], R, 'biodome'),
  droneport: d('F23', [90, 80], ['industrial', 'corp'], U, 'droneport'),
  supermarket: d('F24', [70, 90], [], 0, 'supermarket'),
  clinic: d('F25', [140, 120], [], 0, 'clinic'),
  park: d('F26', [0, 0], [], 0, 'park'),
}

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
  variant?: 'discounter'
}

/** R25: a circle is 24 points */
export const circle = (cx: number, cy: number, diameter: number): Pt[] =>
  Array.from({ length: 24 }, (_, i) => ({ x: cx + (diameter / 2) * Math.cos((2 * Math.PI * i) / 24), y: cy + (diameter / 2) * Math.sin((2 * Math.PI * i) / 24) }))
/** regular octagon with axis-parallel edges: vertices at 22.5 + 45 i degrees */
const octagon = (cx: number, cy: number, r: number): Pt[] => Array.from({ length: 8 }, (_, i) => { const a = (Math.PI / 8) * (2 * i + 1); return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) } })
const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]

export const CONTENTS: Partial<Record<LandmarkKind, (gw: number, gd: number, rng: Rng) => Contents>> = {
  watertower: (gw, gd) => ({ buildings: [{ footprint: circle(20, 20, 30), details: [] }], details: [rect(0, 0, gw, gd)], subs: [], filler: 'yard' }),
  temple: () => ({ buildings: [{ footprint: octagon(25, 25, 16.24), details: [] }], details: [], subs: [], filler: 'green' }),
  cityhall: () => ({ buildings: [{ footprint: [[5, 15], [19, 15], [19, 51], [61, 51], [61, 15], [75, 15], [75, 65], [5, 65]].map(([x, y]) => ({ x, y })), details: [] }], details: [], subs: [], filler: 'plaza' }),
  tvtower: () => ({ buildings: [{ footprint: circle(25, 25, 9), details: [] }, { footprint: rect(15, 38, 35, 50), details: [] }], details: [circle(25, 25, 30)], subs: [], filler: 'plaza' }),
  mall: () => ({ buildings: [{ footprint: rect(5, 45, 125, 125), details: [] }], details: [], subs: [], filler: 'yard', lots: [{ box: [20, 0, 110, 40], front: 'back', street: 'front' }] }),
  arena: () => ({ buildings: [{ footprint: circle(55, 85, 90), details: [circle(55, 85, 50)] }], details: [], subs: [], filler: 'plaza', lots: [{ box: [25, 11, 85, 38], front: 'back', street: 'front' }] }),
  fairground: (_gw, _gd, rng) => ({
    buildings: placeBoxes(rect(56, 0, 100, 80), 6, () => { const s = rng.int(10, 15); return [s, s] }, 3, 4, rng).map(([x, y, w]) => ({ footprint: circle(x + w / 2, y + w / 2, w), details: [] })),
    details: [circle(28, 40, 50), ...Array.from({ length: 8 }, (_, k) => [{ x: 28, y: 40 }, { x: 28 + 25 * Math.cos((k * Math.PI) / 4), y: 40 + 25 * Math.sin((k * Math.PI) / 4) }])],
    subs: [], filler: 'plaza',
  }),
  biodome: () => ({ buildings: [{ footprint: circle(50, 50, 80), details: [circle(50, 50, 50)] }], details: [], subs: [], filler: 'green' }),
  droneport: () => ({
    buildings: [{ footprint: rect(50, 4, 80, 24), details: [] }],
    details: [32, 48, 64].flatMap((y) => [6, 27, 48, 69].map((x) => rect(x, y, x + 12, y + 12))),
    subs: [], filler: 'plaza', lots: [{ box: [8, 0, 48, 16], front: 'end', street: 'front' }],
  }),
}

const MIN_AREA = 0.5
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
  const main = blds.reduce<Bld | null>((m, b) => (!m || area(b.footprint) > area(m.footprint) ? b : m), null)
  if (main) main.entrance = entranceEdge(main.footprint, at({ x: ground.w / 2, y: 0 }))
  const lots: LotOut[] = [], taken: Pt[][] = []
  const parking: LotOut[] = []
  for (const { box: [x0, y0, x1, y1], front, street } of c.lots ?? []) {
    const l = parkLot(subBox(ground, x0, y0, x1 - x0, y1 - y0), front, street, 'none', main ? [main] : [], rng)
    if (l) { parking.push(l); taken.push(l.poly) }
  }
  const subLots: LotOut[] = []
  for (const s of [...c.subs, ...(c.greens ?? []).map((poly) => ({ poly, kind: 'green' as const }))]) {
    if (s.kind === c.filler) continue
    for (const part of both(ringCcw(world(s.poly)), G).flatMap((p) => cut(p, [...blds.map((b) => b.footprint), ...taken]))) { taken.push(part); subLots.push({ poly: part, kind: s.kind, buildings: [] }) }
  }
  for (const poly of cut(G, taken)) lots.push({ poly, kind: c.filler, buildings: blds.filter((b) => pointInRings(ringCentroid(b.footprint), [poly])) })
  lots.push(...parking, ...subLots)
  // the rest of the pieces: yard
  const L = 20000, band = (x0: number, y0: number, x1: number, y1: number) => world(rect(x0, y0, x1, y1))
  const bands = [band(-L, -L, L, 0), band(-L, ground.d, L, L), band(-L, 0, 0, ground.d), band(ground.w, 0, L, ground.d)]
  for (const piece of pieces) {
    const parts = both(piece, G).length ? bands.flatMap((b) => both(piece, b)) : [ringCcw(piece)]
    for (const poly of parts) lots.push({ poly, kind: 'yard', buildings: [] })
  }
  return { lots, details }
}
const ringCcw = (r: Pt[]) => (ringArea(r) < 0 ? [...r].reverse() : r)
