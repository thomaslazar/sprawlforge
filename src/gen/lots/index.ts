import { difference, inflateFast as inflate, intersection, strokeFast as stroke, union, type Geom } from '../clip'
import { type Box, boxOf, convexApart, insideConvex, pointInRings, polylineLength, type Pt, ringArea, interiorCentroid, ringCentroid, ringNearPolyline, segmentsIntersect } from '../geometry'
import { distToPolyline } from '../geometry'
import { hashSeed, mulberry32 } from '../rng'
import { inWater } from '../sector/bridges'
import { simplifyFace } from '../streets/graph'
import { RoadIndex } from '../streets/trace'
import { isStripBlock, longestEdgeAngle, megablockOf, ringArcologyOf } from '../streets/lots'
import { fractalNoise2D } from '../noise'
import { R40_KINDS, type Arcology, type Block, type BlockStyle, type Compound, type GreenContext, type District, type Landmark, type Lot, type Building, type Megablock, type Road, type StripProgramme, type SectorParams, type Terrain } from '../types'
import { MIN_FIT, chooseFabric, densityClass, fabricCell, sheetZone } from './fabrics'
import { accepted, boxRing, fitBox, subBox } from './fitbox'
import { districtGroundLots, groundRest, nearestRoadPt, parkGroundLots, squareGroundLots, visitorLot } from './arcology'
import { ccwEntrance, estateDrives } from './entrance'
import { compoundLots, megablockLots, outset } from './landmarks'
import { pickClinic, pickLandmarks, pickSupermarkets, type LocalOpts } from './landmark-sites'
import { CONTENTS, LANDMARK_DEFS, dropoffLot, landmarkLots } from './landmark-table'
import { DERELICT, furnish } from './furnish'
import { allotmentsOr, derelictFragments, greenStyleFor } from './allotments'
import { crossings } from './furnish/crossings'
import { openGround } from './openground'
import type { ParkRegion } from '../types'
import { buildLot, fillerOf, garageFits, layoutPiece, officeParkOk, solids, type BlockCtx, type Bld, type LotOut } from './layout'
import { demandOf, farFromGarages, landValue, planFor, poolGarages, strategyFor, type ParkForm, type PoolBlock } from './parking'
import { STRIP_PARAMS, simpleParts, stripLots } from './strips'
import { drawProgramme, frontChord, programmeFits } from './strip-programmes'
import { nearestT, stretchOf } from '../streets/highway'
import { BEACH_CLEAR, SETBACK, streamClear, buildable, edgeSetbacks, pieceSetbacks, roadClearance, sidesOf, simplifyR1, type SetbackCtx } from './setback'
import * as trig from '../math'

const GREEN_OF: Partial<Record<BlockStyle, GreenContext>> = { park: 'park', zeilen: 'slab', arcology: 'arcology' }

const clamp01 = (v: number) => Math.max(0, Math.min(1, v))
/** the lot holds the footprint: corners on it or in it, and no inlet of the ring biting into the footprint between them (seed 21206494 BLD0169: water under a building) */
export function holdsFootprint(poly: Pt[], fp: Pt[]): boolean {
  const ring = [...poly, poly[0]]
  return fp.every((v) => pointInRings(v, [poly]) || distToPolyline(v, ring) <= 0.05)
    && difference([toRing(ccw(fp))], [toRing(poly)]).reduce((t, pg) => t + Math.abs(ringArea(fromRing(pg[0]))), 0) <= 0.5
}
const toRing = (p: Pt[]) => p.map((q) => [q.x, q.y] as [number, number])
const fromRing = (r: [number, number][]): Pt[] => r.slice(0, -1).map(([x, y]) => ({ x, y }))
const ccw = (r: Pt[]) => (ringArea(r) < 0 ? [...r].reverse() : r)
const dist = (a: Pt, b: Pt) => trig.hypot(b.x - a.x, b.y - a.y)
const WHOLE = new Set<BlockStyle>(Object.keys(MIN_FIT) as BlockStyle[])
const MIN_LOT_AREA = 0.5
/** a park region's part this big (m2) is a landmark (a name and a POI) */
const PARK_LANDMARK_M2 = 2500
const boxesMeet = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1

/** R22: the face minus the plazas that touch or cross its boundary (a plaza wholly inside stays a hole of the piece, see `holesIn`); outer rings only */
/** a block outline cut by the plaza grounds that reach it (exported for the sector tests' piece model) */
export function cutPlazas(fp: Pt[], plazas: Pt[][]): Pt[][] {
  const hit = plazas.filter((pl) => !inside(pl, fp) && (pl.some((p) => pointInRings(p, [fp])) || fp.some((p) => pointInRings(p, [pl])) || pointInRings(ringCentroid(pl), [fp])))
  return hit.length ? difference([toRing(fp)], ...hit.map((pl) => [toRing(pl)] as Geom)).map((pg) => fromRing(pg[0])) : [fp]
}
/** R55 (amended 2026-10-23): a piece less the landmark ground, as pieces; an edge on the ground has setback SETBACK.ground, any other keeps the setback of the piece edge it lies on */
export function cutGround(p: { poly: Pt[]; setbacks: number[]; holes: Pt[][] }, ground: Pt[]): Array<{ poly: Pt[]; setbacks: number[]; holes: Pt[][] }> {
  const onEdge = (m: Pt) => p.poly.findIndex((a, i) => distToPolyline(m, [a, p.poly[(i + 1) % p.poly.length]]) <= 0.05)
  // a ground clear of the piece edge stays a hole of the piece, as a plaza does (piecesOf); the piece's own holes stay holes
  return difference([toRing(p.poly), ...p.holes.map(toRing)] as Geom, [toRing(ccw(ground))] as Geom).flatMap((pg) => {
    const poly = ccw(fromRing(pg[0])), holes = pg.slice(1).map((r) => ccw(fromRing(r)))
    if (Math.abs(ringArea(poly)) < 200) return []
    return [{ poly, holes, setbacks: poly.map((a, j) => { const b = poly[(j + 1) % poly.length], k = onEdge({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }); return k < 0 ? SETBACK.ground : p.setbacks[k] }) }]
  })
}
/**
 * lots that leave their piece (a fabric lays its lots on chords and fit boxes, so a slot the road clearance cuts for a dead-end street inside the block, S782 B14104, is crossed):
 * cut to the piece, a building kept only where it lies inside a part (0.05 m); parking lots and drives keep their own rules (an estate drive crosses the setback band by design)
 */
export function inPiece(out: LotOut[], piece: Pt[]): LotOut[] {
  return out.flatMap((l) => {
    if (l.kind === 'pool' || l.parking) return [l]
    // cheap first: a lot leaves its piece only when a lot vertex lies outside it or an edge of each crosses
    const bx = boxOf(l.poly)
    if (l.poly.every((v) => pointInRings(v, [piece])) && !piece.some((a, i) => { const b = piece[(i + 1) % piece.length]; return Math.max(a.x, b.x) >= bx.x0 && Math.min(a.x, b.x) <= bx.x1 && Math.max(a.y, b.y) >= bx.y0 && Math.min(a.y, b.y) <= bx.y1 && l.poly.some((c, j) => segmentsIntersect(a, b, c, l.poly[(j + 1) % l.poly.length])) })) return [l]
    if (insideConvex(l.poly, piece) || areaOfGeom(difference([toRing(ccw(l.poly))], [toRing(ccw(piece))])) <= 0.5) return [l]
    return solids(intersection([toRing(ccw(l.poly))], [toRing(ccw(piece))])).filter((q) => Math.abs(ringArea(q)) >= MIN_LOT_AREA)
      .map((poly) => ({ ...l, poly, buildings: l.buildings.filter((b) => b.footprint.every((v) => pointInRings(v, [poly]) || distToPolyline(v, [...poly, poly[0]]) <= 0.05)) }))
  })
}
const areaOfGeom = (g: ReturnType<typeof difference>): number => g.reduce((t, pg) => t + Math.abs(ringArea(fromRing(pg[0]))), 0)
const FRONT = 40 // m: the F24 strip in front of the ground, toward its street (a bent street side lies up to its sagitta off the chord the ground sits on)
/** the part of a piece inside a landmark ground (its largest), edges keeping the setback of the piece edge they lie on, SETBACK.ground elsewhere; null when no part has a street side */
function groundPart(p: { poly: Pt[]; setbacks: number[]; holes: Pt[][] }, ground: Pt[]): { poly: Pt[]; setbacks: number[]; holes: Pt[][] } | null {
  const onEdge = (m: Pt) => p.poly.findIndex((a, i) => distToPolyline(m, [a, p.poly[(i + 1) % p.poly.length]]) <= 0.05)
  const poly = intersection([toRing(p.poly)], [toRing(ccw(ground))]).map((pg) => ccw(fromRing(pg[0]))).reduce<Pt[]>((b, r) => (Math.abs(ringArea(r)) > Math.abs(ringArea(b)) ? r : b), [])
  if (poly.length < 3) return null
  const setbacks = poly.map((a, j) => { const b = poly[(j + 1) % poly.length], k = onEdge({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }); return k < 0 ? SETBACK.ground : p.setbacks[k] })
  return setbacks.some((s) => s >= 7) ? { poly, setbacks, holes: [] } : null
}
const inside = (inner: Pt[], outer: Pt[]) => inner.every((p) => pointInRings(p, [outer]))

export function fillLots(
  districts: District[],
  blocks: Block[],
  params: SectorParams,
  terrain: Terrain,
  roads: Road[],
  landmarks?: { arcologies: Arcology[]; megablocks: Megablock[] },
  highway?: Road,
  frontage: Road[] = [],
  compoundsIn: Array<{ blockId: string; gateToward: Pt }> = [],
  forceStyle?: BlockStyle,
  withLandmarks = true, // unit tests of the fabrics switch the R40 pass off
  only?: ReadonlySet<string>, // test replay (src/test/replay.ts): lay only these blocks; the site picks still see every block
  pad = 0, // the sector's overscan: the blocks lie on the window grown by `pad` on every side
  parks: ParkRegion[] = [], // the park regions: footbridges and underpasses where a road crosses one
): { buildings: Building[]; lots: Lot[]; blocks: Block[]; megablockCores: Map<string, Pt[]>; compounds: Compound[]; landmarks: Landmark[]; arcologyDetails: Map<string, Pt[][]>; rejected: number } {
  const sizeM = params.size * 1000 + 2 * pad
  const margin = (b: Block) => { const c = ringCentroid(b.footprint); return Math.min(c.x, c.y, sizeM - c.x, sizeM - c.y) < pad } // no landmark, clinic or market off the map
  const snapWindow = (q: Pt): Pt => { const f = (v: number) => (v < 0 && v > -1e-3 ? 0 : v > sizeM && v < sizeM + 1e-3 ? sizeM : v); return { x: f(q.x), y: f(q.y) } }
  // a beach keeps a no-build strip: the setback leaves it free, a building that still reaches within BEACH_CLEAR of the sand is dropped (its lot turns to filler)
  const beaches = (terrain.shores ?? []).filter((s) => s.type === 'beach').map((s) => ({ line: s.line, box: boxOf(s.line) }))
  const onBeach = (fp: Pt[]): boolean => beaches.some((b) => fp.some((v) => v.x > b.box.x0 - BEACH_CLEAR && v.x < b.box.x1 + BEACH_CLEAR && v.y > b.box.y0 - BEACH_CLEAR && v.y < b.box.y1 + BEACH_CLEAR && distToPolyline(v, b.line) < BEACH_CLEAR))
  // an open stream keeps a no-build corridor (water, bank and a green verge): a building within it is dropped, its lot turns to filler
  const brooks = (terrain.streams ?? []).filter((s) => s.centre.length > 1).map((s) => ({ line: s.centre, clear: streamClear(s) }))
  const onStream = (fp: Pt[]): boolean => brooks.some((b) => ringNearPolyline(fp, b.line, b.clear))
  const neighbourhood = fractalNoise2D(hashSeed(params.seed, 'neighbourhood'), 2)
  const districtById = new Map(districts.map((d) => [d.id, d]))
  const plazas = (landmarks?.arcologies ?? []).filter((a) => a.access !== 'ring' && a.ground !== 'district' && a.ground !== 'park').map((a) => a.plaza)
  const index = new RoadIndex(100)
  for (const r of roads) if (r.class !== 'highway') index.add(r.id, r.points, r.class)
  const sctx: SetbackCtx = { index, highway, terrain, sizeM, grounds: plazas }
  // buildable pieces minus the strip of every road crossing them (a ramp runs through a block's face, no edge of it)
  const groundPieces = (fp: Pt[], sb: number[]): Pt[][] => buildable(fp, sb).flatMap((b) => {
    const clear = roadClearance(b, sctx)
    return clear.length ? difference([toRing(b)], ...clear.map((h) => [toRing(h)] as Geom)).flatMap((pg) => simpleParts(ccw(fromRing(pg[0])))) : [b]
  })
  const stream = (name: string, block: Block) => mulberry32(hashSeed(params.seed, name, block.id))

  const buildings: Building[] = []
  const lots: Lot[] = [], lotsOf = new Map<string, Lot[]>() // lotsOf: lots by block, so the per-block finish scans its own lots, not all
  const outBlocks: Block[] = []
  const megablockCores = new Map<string, Pt[]>()
  const compounds: Compound[] = []
  const arcologyDetails = new Map<string, Pt[][]>()
  const anchorOf = new Map<string, Pt>()
  let rejected = 0

  /** numbers the lots, gates their buildings and appends everything */
  const emit = (block: Block, district: District, fabric: BlockStyle, ctx: BlockCtx, out: LotOut[]): void => {
    // a building stays only if its whole footprint lies in the cut lot; a cut parking lot loses its layout (stalls were laid on the whole) and becomes filler
    const cutLot = (l: LotOut, poly: Pt[]): LotOut => {
      const bs = l.buildings.filter((b) => holdsFootprint(poly, b.footprint))
      const { parking: _p, ...rest } = l
      return { ...rest, poly, buildings: bs, kind: l.parking || (l.buildings.length && !bs.length) ? fillerOf(fabric, ctx.zone, 'interior') : l.kind }
    }
    // a lot never leaves its block's footprint (the block ∩ land): one with a vertex past it is cut back to it (a yard 72 m out over the sea, S42 B15902)
    const closed = [...block.footprint, block.footprint[0]]
    const within = (q: Pt) => pointInRings(q, [block.footprint]) || distToPolyline(q, closed) <= 0.05
    out = out.flatMap((l): LotOut[] => {
      // vertices and edge midpoints: an edge can cross a concave inlet of the footprint with both ends inside
      if (l.poly.every((q, i) => within(q) && within({ x: (q.x + l.poly[(i + 1) % l.poly.length].x) / 2, y: (q.y + l.poly[(i + 1) % l.poly.length].y) / 2 }))) return [l]
      return intersection([toRing(ccw(l.poly))], [toRing(ccw(block.footprint))]).flatMap((pg) => simpleParts(ccw(fromRing(pg[0])))).filter((poly) => Math.abs(ringArea(poly)) >= MIN_LOT_AREA).map((poly) => cutLot(l, poly))
    })
    // a lake or pond inside the face is no hole in the footprint: each lot is cut back to the dry part (a lot swallowing the water whole is dropped, its ring has no hole to carry)
    // only the water within the block's box can cut a lot (a lot chord may leave the footprint through an inlet, but not the box): one clip per block, not one per lot against the whole sea
    const fb = boxOf(block.footprint), box = [[[fb.x0, fb.y0], [fb.x1, fb.y0], [fb.x1, fb.y1], [fb.x0, fb.y1]]] as Geom
    const wet = terrain.water.filter((w) => boxesMeet(boxOf(w[0].map(([x, y]) => ({ x, y }))), fb)).flatMap((w) => intersection(box, w as Geom)).filter((pg) => pg.length > 0)
    const wetBoxes = wet.map((pg) => boxOf(pg[0].map(([x, y]) => ({ x, y }))))
    if (wet.length) out = out.flatMap((l): LotOut[] => {
      const lb = boxOf(l.poly), near = wet.filter((_, i) => boxesMeet(lb, wetBoxes[i])) // water off the lot's box cannot cut it
      if (!near.length || !intersection([toRing(ccw(l.poly))], ...near).length) return [l]
      return difference([toRing(ccw(l.poly))], ...near).filter((pg) => pg.length === 1).flatMap((pg) => simpleParts(ccw(fromRing(pg[0])))).filter((poly) => Math.abs(ringArea(poly)) >= MIN_LOT_AREA).map((poly) => cutLot(l, poly))
    })
    // every lot ring made simple; a ring that falls apart keeps its buildings on the part holding their centroid, the other parts become fillers
    const parts = out.flatMap((l): Array<LotOut & { dirty?: boolean }> => {
      const ps = simpleParts(ccw(l.poly))
      if (ps.length === 1 && ps[0].length === l.poly.length) return [l]
      return ps.map((poly) => {
        const bs = l.buildings.filter((b) => pointInRings(ringCentroid(b.footprint), [poly]))
        return { poly, kind: (l.buildings.length && !bs.length) || l.parking ? fillerOf(fabric, ctx.zone, 'interior') : l.kind, ...(l.role ? { role: l.role } : {}), buildings: bs, dirty: true }
      })
    })
    // a mended ring came from a degenerate clipper result and may claim a neighbour's ground: an empty one gives it back
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i]
      // an empty plain lot that still overlaps a neighbour is a sliver (S42 B8015 LOT16, a 3-corner yard 0.3 m wide, v19): it gives the ground back too (a pond lies on its green by design)
      if (p.buildings.length || p.parking || p.apron || (!p.dirty && p.kind !== 'yard')) continue
      const pb = boxOf(p.poly)
      const hit = parts.filter((q, j) => j !== i && (!q.dirty || j < i || q.buildings.length > 0) && boxesMeet(boxOf(q.poly), pb) && (p.dirty || (q.kind !== 'pool' && intersection([toRing(ccw(p.poly))], [toRing(ccw(q.poly))]).length))).map((q) => [toRing(q.poly)] as Geom)
      if (!hit.length) continue
      const rest = difference([toRing(p.poly)], ...hit)
      const fixed = rest.some((pg) => pg.length > 1) ? [] : rest.flatMap((pg) => simpleParts(ccw(fromRing(pg[0]))))
      parts.splice(i, 1, ...fixed.map((poly) => ({ ...p, poly, dirty: false })))
      i += fixed.length - 1
    }
    // a mended ring splits at a pinch (T11) and a slab can lie across it (S2268 B2106 half in each lobe, S42 B4207 a corner 0.2 m out, v19): the lot takes the footprint and the
    // mended lobes it lies in (their buildings come along); the empty parts beside it give the ground back
    for (const p of parts) {
      if (!p.dirty) continue
      const out = p.buildings.filter((b) => !b.footprint.every((v) => pointInRings(v, [p.poly]) || distToPolyline(v, [...p.poly, p.poly[0]]) <= 0.05))
      if (!out.length) continue
      const mates = parts.filter((q) => q !== p && q.dirty && out.some((b) => intersection([toRing(ccw(b.footprint))], [toRing(ccw(q.poly))]).length))
      const u = union([toRing(ccw(p.poly))], ...out.map((b) => [toRing(ccw(b.footprint))] as Geom), ...mates.map((q) => [toRing(ccw(q.poly))] as Geom))
      if (u.length !== 1 || u[0].length !== 1) continue
      p.poly = ccw(fromRing(u[0][0]))
      for (const q of mates) { p.buildings = [...p.buildings, ...q.buildings]; q.buildings = []; q.poly = [] }
      for (const q of parts) {
        if (q === p || q.buildings.length || q.poly.length < 3 || !boxesMeet(boxOf(q.poly), boxOf(p.poly))) continue
        const rest = difference([toRing(q.poly)], [toRing(p.poly)])
        if (!rest.some((pg) => pg.length > 1)) q.poly = rest.flatMap((pg) => simpleParts(ccw(fromRing(pg[0]))))[0] ?? []
      }
    }
    const idOf = new Map<Bld, string>(), bldOf = new Map<string, Building>(), parked: Array<[Lot, LotOut]> = []
    for (const l of parts) {
      const poly = ccw(l.poly)
      if (Math.abs(ringArea(poly)) < MIN_LOT_AREA) continue
      const lotId = `LOT${String(lots.length + 1).padStart(5, '0')}`
      const ids: string[] = []
      for (const b of l.buildings) {
        const fp = ccw(b.footprint).map(snapWindow) // a vertex a fraction of a millimetre outside the window (rotation noise at a block on the edge) sits on it
        if (inWater(terrain, ringCentroid(fp)) || onBeach(fp) || onStream(fp)) continue
        if (!accepted(fp)) { rejected++; continue }
        const id = `BLD${String(buildings.length + 1).padStart(4, '0')}`
        ids.push(id)
        const bld: Building = { id, blockId: block.id, districtId: district.id, footprint: fp, shape: b.shape, lotId, ...(b.details.length ? { details: b.details } : {}), ...(b.entrance !== undefined ? { entrance: ccwEntrance(b.footprint, b.entrance).e } : {}), ...(b.canopy ? { canopy: true as const } : {}) }
        buildings.push(bld)
        idOf.set(b, id); bldOf.set(id, bld)
      }
      const kind = l.buildings.length && !ids.length ? fillerOf(fabric, ctx.zone, 'interior') : l.kind
      const lot: Lot = { id: lotId, blockId: block.id, poly, kind, buildingIds: ids }
      lots.push(lot)
      const mine = lotsOf.get(block.id); if (mine) mine.push(lot); else lotsOf.set(block.id, [lot])
      if (l.apron) lot.apron = l.apron
      if (l.role) lot.role = l.role
      if (kind === 'green') lot.green = l.green ?? (l.role === 'margin' ? 'margin' : l.role === 'open' ? 'open' : GREEN_OF[fabric] ?? 'edge')
      if (l.anchor) anchorOf.set(lotId, l.anchor)
      if (l.parking) parked.push([lot, l])
    }
    // P4: the served buildings are numbered now (a gate-dropped one is simply missing)
    for (const [lot, l] of parked) {
      const servesIds = l.parking!.serves.flatMap((b) => idOf.get(b) ?? [])
      lot.layout = { ...l.parking!.layout, servesIds }
      for (const id of servesIds) bldOf.get(id)!.parking = 'surface'
    }
  }

  /** R22 cut, R1 simplify, R2 setbacks, R3 buildable: the pieces of a block (memoised: the ring branch and the fabric branch ask alike) */
  type Piece = { poly: Pt[]; setbacks: number[]; holes: Pt[][] }
  const pieceMemo = new Map<string, Piece[]>()
  const piecesOf = (block: Block): Piece[] => {
    const memo = pieceMemo.get(block.id)
    if (memo) return memo
    const pieces: Piece[] = []
    for (const cut of cutPlazas(ccw(simplifyR1(block.footprint)), plazas)) {
      const fp = ccw(cut), sb = edgeSetbacks(fp, sctx, simplifyFace(block.footprint))
      for (const poly0 of buildable(fp, sb)) {
        // a plaza clear of the piece edge stays a hole the lots face, 6 m (the ground setback) out, less where the piece is too tight; one reaching the edge is cut out
        const covered = (pl: Pt[], d: number) => difference([toRing(ccw(outset(ccw(pl), d + 1.5)))], [toRing(poly0)]).length === 0 // 1.5 m to spare: the clipper misreads a hole that nearly touches its piece
        const grounds = plazas.map((pl) => ccw(outset(ccw(pl), [SETBACK.ground, 4, 2, 0].find((d) => covered(pl, d)) ?? SETBACK.ground)))
          .filter((h) => h.some((p) => pointInRings(p, [poly0])) || poly0.some((p) => pointInRings(p, [h])))
        const clear = roadClearance(poly0, sctx)
        const polys = grounds.length || clear.length ? difference([toRing(poly0)], ...[...grounds, ...clear].map((h) => [toRing(h)] as Geom)) : [[[...toRing(poly0), toRing(poly0)[0]]]]
        for (const pg of polys) for (const poly of simpleParts(ccw(fromRing(pg[0])))) { // a road strip's disc can pinch a piece
          const holes = pg.slice(1).map((r) => ccw(fromRing(r))).filter((h) => pointInRings(h[0], [poly]))
          if (ringArea(poly) >= 200) pieces.push({ poly, setbacks: pieceSetbacks(poly, fp, sb), holes })
        }
      }
    }
    pieceMemo.set(block.id, pieces)
    return pieces
  }

  // R40: the landmark sites, picked before any block is laid; their blocks are forced after the arcology branches
  const stripMemo = new Map<string, boolean>(), isStrip = (b: Block) => { if (!stripMemo.has(b.id)) stripMemo.set(b.id, isStripBlock(b, highway, frontage)); return stripMemo.get(b.id)! }
  const excluded = (b: Block) => !!(b.style === 'park' || ringArcologyOf(b, landmarks) || megablockOf(b, landmarks) || compoundsIn.some((k) => k.blockId === b.id) || isStrip(b) || b.flags.arcology || margin(b)
    || landmarks?.arcologies.some((a) => a.access !== 'ring' && pointInRings(a.center, [b.footprint])))
  const fit = (b: Block) => {
    const ps = piecesOf(b).filter((p) => !p.holes.length).sort((p, q) => ringArea(q.poly) - ringArea(p.poly))
    if (!ps.length) return null
    const sides = sidesOf(ps[0].poly, ps[0].setbacks), streets = sides.filter((x) => x.setback >= 7) // the ground faces a street: a window edge (setback 0) is no front (seed 4 B5302)
    if (!streets.length) return null
    const box = fitBox(ps[0].poly, streets.reduce((s, x) => (dist(...x.chord) > dist(...s.chord) ? x : s)).chord)
    const at = boxRing(box).reduce((t, p) => ({ x: t.x + p.x / 4, y: t.y + p.y / 4 }), { x: 0, y: 0 })
    // a crescent piece wrapped round a bay has its centroid (the park's centre, its POI) in the water too
    return inWater(terrain, at) || inWater(terrain, ringCentroid(ps[0].poly)) ? null : { pieces: ps.map((p) => p.poly), box, sides }
  }
  const on = withLandmarks && !forceStyle
  const centres = (landmarks?.arcologies ?? []).map((a) => a.center)
  const r40 = !on ? [] : pickLandmarks(blocks, districts, sizeM, R40_KINDS.filter((k) => CONTENTS[k]), mulberry32(hashSeed(params.seed, 'landmark-grounds')), { excluded, centres, fit })
  // R54: then the clinic, then the supermarkets, every pick claiming its block; landmark blocks are forced before the garage pool
  const local: LocalOpts = { excluded, claimed: new Set(r40.map((s) => s.block.id)), fit, sizeM }
  const clinic = !on ? null : pickClinic(blocks, districts, [...centres, ...r40.map((s) => subBox(s.ground, s.ground.w / 2, s.ground.d / 2, 0, 0).origin)], local)
  const supers = !on ? [] : pickSupermarkets(blocks, districts, local)
  const sites = [...r40, ...(clinic ? [clinic] : []), ...supers]
  const siteOf = new Map(sites.map((s, i) => [s.block.id, { ...s, id: `LMK${i + 1}` }]))
  const landmarksOut: Landmark[] = []
  let parkSeq = 0
  const greenBlocks = new Map<string, 'allotment' | 'derelict'>() // blocks laid as allotments or derelict ground
  const parkRings = blocks.filter((b) => b.style === 'park').map((b) => { const ring = [...b.footprint, b.footprint[0]]; return { ring, box: { ...boxOf(b.footprint), x0: boxOf(b.footprint).x0 - 40, y0: boxOf(b.footprint).y0 - 40, x1: boxOf(b.footprint).x1 + 40, y1: boxOf(b.footprint).y1 + 40 } } })

  // every block collects (pass 0 and the sparse guard), then V5 pools garages, then the closures finish and emit in block order
  const finish: Array<() => void> = [], pool: PoolBlock[] = [], landmarkOwn = new Set<Lot>(), garageDistricts = new Set<string>(), garageAt: Pt[] = []
  const arterials = roads.filter((r) => r.class === 'arterial')
  const hwLen = highway ? polylineLength(highway.points) : 0
  for (const block of blocks) {
    if (only && !only.has(block.id)) continue
    const district = districtById.get(block.districtId)
    if (!district) { finish.push(() => { outBlocks.push({ ...block, landValue: 0 }) }); continue }
    const cc = ringCentroid(block.footprint)
    const d = clamp01(0.6 * params.density + 0.6 * neighbourhood(cc.x / 500, cc.y / 500) - 0.1)
    const dc = densityClass(d)
    const lv = landValue(district.zone, { x: cc.x - pad, y: cc.y - pad }, sizeM - 2 * pad, dc) // the window's centre and edge, not the overscan's
    const ctx: BlockCtx = {
      zone: sheetZone(district.zone, dc), density: dc, footprint: block.footprint,
      rng: { lots: stream('lots', block), shapes: stream('shapes', block), composites: stream('composites', block),
        get fabric() { return stream('variant', block) } }, // a fresh stream per read: every lay of the block draws the same form, and no fabric draw moves
    }
    const dArc = block.style === 'arcology' ? landmarks?.arcologies.find((a) => a.ground === 'district' && a.id === block.flags.arcology) : undefined
    if (dArc) {
      // R38 / R48 C3: the claimed ground: annexes, plaza, green and the visitor lot on the main piece; the estate drive joins the lot to the street
      const fp = ccw(simplifyR1(block.footprint)), sb = edgeSetbacks(fp, sctx, simplifyFace(block.footprint))
      const ps = groundPieces(fp, sb).map((poly) => ({ poly, setbacks: pieceSetbacks(poly, fp, sb) })).sort((p, q) => ringArea(q.poly) - ringArea(p.poly))
      let groundLots: LotOut[] = [{ poly: block.footprint, kind: 'plaza', buildings: [] }]
      if (ps.length) {
        const sides = sidesOf(ps[0].poly, ps[0].setbacks)
        const out = districtGroundLots(dArc, block.footprint, ps.map((p) => p.poly), sides, mulberry32(hashSeed(params.seed, 'arcology-annex', dArc.id)), stream('landmark-contents', block))
        const vis = out.find((l) => l.parking && l.parking.layout.stalls > 0)
        const est = vis ? estateDrives(ps[0].poly, sides, [vis], out.filter((l) => l.buildings.length).map((l) => l.poly), stream('parking-v2', block), { footprint: block.footprint, keep: [vis], strict: true }) : null
        const drives = (est?.drives ?? []).map((l) => [toRing(ccw(l.poly))] as Geom)
        const rest = out.filter((l) => l !== vis).flatMap((l): LotOut[] => l.buildings.length || !drives.length ? [l] : solids(difference([toRing(ccw(l.poly))], ...drives)).filter((q) => Math.abs(ringArea(q)) >= MIN_LOT_AREA).map((poly) => ({ ...l, poly })))
        const fixed = [...rest, ...(est ? [...est.lots, ...est.drives] : vis ? [vis] : [])]
        groundLots = [...fixed, ...groundRest(block.footprint, fixed.map((l) => l.poly))]
      }
      finish.push(() => {
        emit(block, district, 'arcology', ctx, groundLots)
        outBlocks.push({ ...block, style: 'arcology', alleys: [], flags: { ...block.flags, arcology: dArc.id }, landValue: lv })
      })
      continue
    }
    const pArc = block.style === 'arcology' ? landmarks?.arcologies.find((a) => a.ground === 'park' && a.id === block.flags.arcology) : undefined
    if (pArc) {
      // R47 / R48 C4: the claimed ground: plaza within r + 30, annexes in the green, one drive to the road, the visitor lot beside it; the setback margin is green too
      const fp = ccw(simplifyR1(block.footprint)), sb = edgeSetbacks(fp, sctx, simplifyFace(block.footprint))
      const ps = groundPieces(fp, sb).map((poly) => ({ poly, setbacks: pieceSetbacks(poly, fp, sb) })).sort((p, q) => ringArea(q.poly) - ringArea(p.poly))
      let groundLots: LotOut[] = [{ poly: block.footprint, kind: 'green', buildings: [] }]
      if (ps.length) {
        const cr = stream('landmark-contents', block)
        const res = parkGroundLots(pArc, block.footprint, ps.map((p) => p.poly), nearestRoadPt(pArc.center, roads, 600), mulberry32(hashSeed(params.seed, 'arcology-annex', pArc.id)), cr, (fp) => !inWater(terrain, ringCentroid(fp)) && accepted(ccw(fp)))
        // R47 / R58: the greens are plain green lots; the furnishing engine fills them (a sliver stays near-bare there)
        const greens = new Set(res.green), out = res.lots.filter((l) => !greens.has(l.poly))
        for (const g of res.green) out.push({ poly: g, kind: 'green', buildings: [] })
        groundLots = [...out, ...groundRest(block.footprint, out.map((l) => l.poly)).map((l) => ({ ...l, kind: 'green' as const, role: 'margin' as const }))]
      }
      finish.push(() => {
        emit(block, district, 'arcology', ctx, groundLots)
        outBlocks.push({ ...block, style: 'arcology', alleys: [], flags: { ...block.flags, arcology: pArc.id }, landValue: lv })
      })
      continue
    }
    const arc = ringArcologyOf(block, landmarks)
    if (arc) {
      // R48 C1/C2: the main piece holds the visitor lot (and, on a square ground, the annexes); the estate drive joins the lot to the street; the rest is plaza
      let groundLots: LotOut[] = [{ poly: block.footprint, kind: 'plaza', buildings: [] }]
      const main = piecesOf(block).filter((p) => !p.holes.length).reduce<Piece | null>((b, p) => (!b || ringArea(p.poly) > ringArea(b.poly) ? p : b), null)
      if (main) {
        const sides = sidesOf(main.poly, main.setbacks)
        const vis = visitorLot(main.poly, sides, nearestRoadPt(arc.center, roads), arc.towerAt, stream('landmark-contents', block))
        // the annexes are drawn first so the drive keeps clear of them
        const annex = arc.ground === 'square' ? squareGroundLots(arc, block.footprint, mulberry32(hashSeed(params.seed, 'arcology-annex', arc.id)), vis).filter((l) => l.buildings.length) : []
        // the visitor lot is kept: an unreachable one gets the estate's own stub
        const est = vis ? estateDrives(main.poly, sides, [vis], annex.map((l) => l.poly), stream('parking-v2', block), { footprint: block.footprint, keep: [vis], strict: true }) : null
        const fixed = [...annex, ...(est ? [...est.lots, ...est.drives] : [])]
        if (fixed.length) groundLots = [...fixed, ...groundRest(block.footprint, fixed.map((l) => l.poly))]
      }
      finish.push(() => {
        emit(block, district, 'plaza', ctx, groundLots)
        outBlocks.push({ ...block, style: 'plaza', alleys: [], flags: { ...block.flags, arcology: arc.id }, landValue: lv })
      })
      continue
    }
    const mega = megablockOf(block, landmarks)
    const comp = mega ? undefined : compoundsIn.find((k) => k.blockId === block.id)
    if (comp) {
      const fp = ccw(simplifyR1(block.footprint))
      const within = buildable(fp, edgeSetbacks(fp, sctx, simplifyFace(block.footprint))).flatMap((b) => {
        const clear = roadClearance(b, sctx)
        return clear.length ? difference([toRing(b)], ...clear.map((h) => [toRing(h)] as Geom)).map((pg) => ccw(fromRing(pg[0]))) : [b]
      })
      const res = compoundLots(block.footprint, comp.gateToward, ctx, stream('compound-lots', block), within)
      // a crescent block's fence centroid can fall in the bay: no compound there (its POI would sit in water)
      const dry = res ? res.lots.reduce((t, l) => t + l.buildings.filter((b) => !inWater(terrain, ringCentroid(b.footprint))).length, 0) : 0
      if (res && dry >= 2 && !inWater(terrain, ringCentroid(res.fence))) { // fewer than 2 dry buildings: a normal block
        finish.push(() => {
          emit(block, district, 'compound', ctx, res.lots)
          const cid = `CMP${compounds.length + 1}`
          compounds.push({ id: cid, name: '', blockId: block.id, districtId: district.id, center: ringCentroid(res.fence), fence: res.fence, gate: res.gate })
          outBlocks.push({ ...block, style: 'compound', alleys: [], flags: { ...block.flags, compound: cid }, landValue: lv })
        })
        continue
      }
    }

    const site = siteOf.get(block.id)
    if (block.style === 'park') {
      // a park region's part (sector/parkregions.ts): the whole block is the park, one green lot per hole-free piece, furnished at the end
      const ps = piecesOf(block).filter((p) => !p.holes.length).sort((p, q) => ringArea(q.poly) - ringArea(p.poly)).map((p) => p.poly)
      const lotsOut: LotOut[] = ps.map((poly): LotOut => ({ poly, kind: 'green', buildings: [] }))
      if (ps.length && Math.abs(ringArea(ps[0])) >= PARK_LANDMARK_M2) landmarksOut.push({ id: `LMK${sites.length + (parkSeq += 1)}`, kind: 'park', name: '', blockId: block.id, districtId: district.id, center: interiorCentroid(ps[0]), angle: longestEdgeAngle(ps[0]), ground: ccw(ps[0]), details: [] })
      finish.push(() => {
        emit(block, district, 'park', ctx, lotsOut)
        outBlocks.push({ ...block, alleys: [], landValue: lv })
      })
      continue
    }
    if (site?.kind === 'park') {
      // R57 / R58: the whole block is the park: one green lot per piece, furnished at the end
      const [big, ...others] = site.pieces
      const lotsOut: LotOut[] = [big, ...others].map((poly): LotOut => ({ poly, kind: 'green', buildings: [] }))
      landmarksOut.push({ id: site.id, kind: 'park', name: '', blockId: block.id, districtId: district.id, center: interiorCentroid(big), angle: site.ground.angle, ground: ccw(big), details: [] })
      finish.push(() => {
        emit(block, district, 'park', ctx, lotsOut)
        outBlocks.push({ ...block, style: 'park', alleys: [], landValue: lv })
      })
      continue
    }
    // allotments and derelict lots: a few residential, slum and industrial blocks become open ground of one green lot per piece (furnished at the end)
    if (!site && !excluded(block)) {
      const c = ringCentroid(block.footprint), edge = Math.min(c.x - pad, c.y - pad, sizeM - pad - c.x, sizeM - pad - c.y) < 150
      const style = greenStyleFor(district.zone, edge || parkRings.some((q) => boxesMeet(q.box, boxOf(block.footprint)) && block.footprint.some((v) => distToPolyline(v, q.ring) <= 40)), params.greenery ?? 0.5, mulberry32(hashSeed(params.seed, 'green-style', block.id)))
      const all = style ? piecesOf(block) : [], ps = all.some((q) => q.holes.length) ? [] : all.map((q) => q.poly) // a holed piece would be dropped and leave unlotted ground
      if (style && ps.reduce((t, q) => t + Math.abs(ringArea(q)), 0) >= 800) {
        greenBlocks.set(block.id, style)
        finish.push(() => {
          emit(block, district, style, ctx, ps.map((poly): LotOut => ({ poly, kind: 'green', green: 'open', role: 'open', buildings: [] })))
          outBlocks.push({ ...block, style, alleys: [], landValue: lv })
        })
        continue
      }
    }
    let rest: Piece[] | null = null // F24: what the block keeps of its fabric once the ground is cut out
    if (site) {
      // R42 / R48: the ground and its contents, the rest of the pieces yard (F24: the rest keeps the block's fabric); the estate drive joins the parking lots to the street, carving the green and yard it crosses
      const def = LANDMARK_DEFS[site.kind], cr = stream('landmark-contents', block), [gw, gd] = def.ground
      const c = CONTENTS[site.kind]!(gw, gd, cr), ground = c.depth ? { ...site.ground, d: c.depth } : site.ground
      const f24 = site.kind === 'supermarket'
      // F24: the ground and the strip in front of it out to the piece edge (the ground sits on the side's chord, the edge may bend away from it) leave the fabric
      const front = f24 ? boxRing({ ...ground, origin: { x: ground.origin.x + trig.sin(ground.angle) * FRONT, y: ground.origin.y - trig.cos(ground.angle) * FRONT }, d: ground.d + FRONT }) : []
      if (f24) rest = piecesOf(block).flatMap((p) => cutGround(p, front))
      const out = landmarkLots(def.id, c, ground, rest?.length ? [] : site.pieces, cr) // no rest piece: the remnants stay yard lots
      const main0 = piecesOf(block).find((p) => p.poly === site.pieces[0])!
      // so the drives stay on the ground and that strip (the block rest keeps its fabric), the strip's open part a yard
      const gp = rest?.length ? groundPart(main0, front) : null, main = gp ?? main0
      if (gp) out.lots.push(...solids(difference([toRing(gp.poly)], [toRing(ccw(boxRing(ground)))])).filter((q) => Math.abs(ringArea(q)) >= MIN_LOT_AREA).map((poly): LotOut => ({ poly, kind: 'yard', buildings: [] })))
      const parked = out.lots.filter((l) => l.parking), drop = dropoffLot(c, ground, block.footprint, sidesOf(main.poly, main.setbacks).filter((x) => x.setback >= 7)) // the clinic's drop-off loop: the estate drives keep off it, the other lots are carved round it
      const est = parked.length ? estateDrives(main.poly, sidesOf(main.poly, main.setbacks), parked, [...out.lots.flatMap((l) => l.buildings.map((b) => b.footprint)), ...(drop ? [drop.poly] : [])], stream('parking-v2', block), { footprint: block.footprint, keep: parked, strict: true }) : null // a landmark's R48 lots are part of its design: never dropped
      const drives = [...(est?.drives ?? []), ...(drop ? [drop] : [])].map((l) => [toRing(ccw(l.poly))] as Geom)
      // an entry at a ground corner may cross into the rest, and with no ground part (the strip has no street side) the drives run on the whole piece: the rest's fabric is laid round them
      if (rest?.length && est) rest = est.drives.reduce((ps, d) => ps.flatMap((p) => cutGround(p, d.poly)), rest!)
      const lotsOut = [...out.lots.filter((l) => !l.parking).flatMap((l): LotOut[] => {
        if (!drives.length) return [l]
        return solids(difference([toRing(ccw(l.poly))], ...drives)).filter((q) => Math.abs(ringArea(q)) >= MIN_LOT_AREA).map((poly) => ({ ...l, poly, buildings: l.buildings.filter((b) => pointInRings(ringCentroid(b.footprint), [poly])) }))
      }), ...(est ? [...est.lots, ...est.drives] : parked), ...(drop ? [drop] : [])]
      landmarksOut.push({ id: site.id, kind: site.kind, ...(c.variant ? { variant: c.variant } : {}), name: '', blockId: block.id, districtId: district.id, center: ringCentroid(boxRing(ground)), angle: ground.angle, ground: boxRing(ground), details: out.details })
      if (rest?.length) {
        finish.push(() => {
          const b0 = lots.length
          emit(block, district, 'landmark', ctx, lotsOut)
          for (const l of lots.slice(b0)) landmarkOwn.add(l)
        })
      } else {
        finish.push(() => {
          emit(block, district, 'landmark', ctx, lotsOut)
          outBlocks.push({ ...block, style: 'landmark', alleys: [], landValue: lv })
        })
        continue
      }
    }

    const home = landmarks?.arcologies.find((a) => a.access !== 'ring' && pointInRings(a.center, [block.footprint]))
    // an arcology without a ring road keeps a built ring round its grounds in 8 % of cases (once per arcology), else the grounds stay open
    const rim = !home || mulberry32(hashSeed(params.seed, 'arcology-rim', home.id)).next() < 0.08
    const pieces = rest ?? piecesOf(block)
    const strip = !mega && isStrip(block)
    // R7: the side of the nearest frontage road and the stretch holding the centroid's foot on the highway key the programme draw
    const stripSide = strip && highway ? (() => {
      const near = frontage.reduce((b, f) => (distToPolyline(cc, f.points) < distToPolyline(cc, b.points) ? f : b), frontage[0])
      const side = /^F\d+([LR])/.exec(near?.id ?? '')?.[1] as 'L' | 'R' | undefined ?? 'L'
      return { side, k: stretchOf(params.seed, side, nearestT(cc, highway.points).t * hwLen, hwLen).k }
    })() : undefined

    if (mega) {
      // the piece holding the centre, else the biggest; a block with no piece at all lots its footprint
      const fallback = ccw(block.footprint)
      const all = pieces.length ? pieces : [{ poly: fallback, setbacks: [] as number[], holes: [] as Pt[][] }]
      const area = (p: { poly: Pt[] }) => Math.abs(ringArea(p.poly))
      const main = all.find((p) => pointInRings(mega.center, [p.poly])) ?? all.reduce((b, p) => (area(p) > area(b) ? p : b))
      const r = megablockLots(main.poly, stream('megablocks', block))
      const rest = all.filter((p) => p !== main).map((p) => layoutPiece(p.poly, sidesOf(p.poly, p.setbacks), 'rows', ctx))
      finish.push(() => {
        megablockCores.set(mega.id, r.core)
        emit(block, district, 'megablock', ctx, r.lots)
        for (const out of rest) emit(block, district, 'rows', ctx, out)
        outBlocks.push({ ...block, style: 'megablock', alleys: r.alleys, flags: { ...block.flags, megablock: mega.id, ...(home ? { arcology: home.id } : {}) }, landValue: lv })
      })
    } else {
      const fabricRng = stream('fabric', block)
      /** the footprint area emit will keep (dry, accepted) */
      const kept = (out: LotOut[]) => out.reduce((u, l) => u + l.buildings.reduce((v, b) => {
        const fp = ccw(b.footprint)
        return v + (!inWater(terrain, ringCentroid(fp)) && accepted(fp) ? Math.abs(ringArea(fp)) : 0)
      }, 0), 0)
      /** the buildings emit will keep (dry, accepted): fewer than two make no office park */
      const dryB = (b: Bld) => { const fp = ccw(b.footprint); return !inWater(terrain, ringCentroid(fp)) && accepted(fp) }
      /** every piece laid out with its drawn fabric, or `fb` for all of them (the sparse-block fallback) */
      const lay = (fb?: BlockStyle) => {
        let st: BlockStyle = 'rows', grounds = false
        const depths: number[] = []
        // stripDepths' main piece (the largest hole-free one, as picked for the parking pass); its programme is drawn on 'strip-programme', its layout on 'strip-layout' (no shared draws)
        let mk = -1
        pieces.forEach((p, k) => { if (!p.holes.length && (mk < 0 || ringArea(p.poly) > ringArea(pieces[mk].poly))) mk = k })
        const progRng = stream('strip-programme', block)
        let programme: StripProgramme = 'row'
        const res = pieces.map((p, k): [BlockStyle, LotOut[]] => {
          const sides = sidesOf(p.poly, p.setbacks)
          const longest = sides.reduce((b, s) => (dist(...s.chord) > dist(...b.chord) ? s : b)).chord
          const box = fitBox(p.poly, longest)
          depths[k] = Math.round(Math.min(box.w, box.d) * 10) / 10 // every piece, a plaza piece too; only a strip block's are flagged
          if (!rim && p.holes.length) { st = 'plaza'; grounds = true; return ['plaza', [{ poly: p.poly, kind: 'plaza', buildings: [] }]] }
          const fits = (f: BlockStyle) => { if (f === 'garage' && (garageDistricts.has(district.id) || margin(block) || !farFromGarages(cc, garageAt))) return false; const m = MIN_FIT[f]; return !m || (box.w >= m[0] && box.d >= m[1]) || (box.w >= m[1] && box.d >= m[0]) } // one garage block per district, GARAGE_GAP apart (user 2026-12-08)
          let fabric: BlockStyle = fb ?? (strip ? 'strip' : forceStyle ?? chooseFabric(ctx.zone, dc, fabricCell(params.seed, cc), fabricRng, fits))
          // R39: a piece with an edge on a ground gets a built front; a piece around a plaza hole needs a fabric that builds every side (terrace keeps two)
          // T25: a zeilen block (its first piece) has no terrace or rows house without an entrance and balconies: its other pieces are slabs too, or open ground where no slab fits
          if (!fb && !strip && !forceStyle && k > 0 && st === 'zeilen' && !p.holes.length && fabric !== 'zeilen') {
            if (!fits('zeilen')) return ['zeilen', [{ poly: p.poly, kind: 'green', role: 'open', buildings: [] }]]
            fabric = 'zeilen'
          }
          if (!strip && !forceStyle && p.setbacks.some((v) => v === SETBACK.ground) && (WHOLE.has(fabric) || fabric === 'terrace')) fabric = 'perimeter'
          if (p.holes.length && (!STRIP_PARAMS[fabric] || fabric === 'terrace')) fabric = 'perimeter'
          // R8-R9: the main piece of a strip block takes the drawn programme; a fabric that is not the strip, or a programme without a layout or fit, is the row
          let pctx = ctx
          if (strip && k === mk) {
            const drawn = stripSide ? drawProgramme(params.seed, stripSide.side, stripSide.k, depths[k], ctx.zone, progRng) : 'row'
            programme = fabric === 'strip' && programmeFits(drawn, p.poly, sides) ? drawn : 'row'
            // R17-R18: the deep programmes lay their own fabric, on the frontage chord
            if (programme === 'bigbox' || programme === 'tower') fabric = programme === 'bigbox' ? 'bigbox' : 'tower-park'
            pctx = { ...ctx, programme, front: programme === 'bigbox' || programme === 'tower' ? frontChord(sides) : undefined, rng: { ...ctx.rng, programme: stream('strip-layout', block) } }
          }
          let out = p.holes.length
            ? stripLots(p.poly, sides, STRIP_PARAMS[fabric]!(ctx.rng.lots), ctx.rng.lots, p.holes).map((l) => buildLot(l, fabric, ctx))
            : layoutPiece(p.poly, sides, fabric, pctx)
          if (pctx.programme && pctx.programme !== 'row' && !p.holes.length && !out.some((l) => l.buildings.length)) { programme = 'row'; fabric = 'strip'; out = layoutPiece(p.poly, sides, fabric, ctx) }
          // R60: fewer than two office buildings, or none to drive to, is no office park: the piece is laid as rows
          if (fabric === 'officepark' && !officeParkOk(out, dryB)) { fabric = 'rows'; out = layoutPiece(p.poly, sides, fabric, ctx) }
          out = inPiece(out, p.poly)
          // a strip block never comes out empty: the strip layout, then lots on its longest side whatever its setback (no vacancy draw); a fallback piece takes the latter too
          const built = () => out.some((l) => l.buildings.length)
          if ((strip || fb) && !p.holes.length && !built()) {
            if (!fb && fabric !== 'strip') { fabric = 'strip'; programme = 'row'; out = inPiece(layoutPiece(p.poly, sides, fabric, ctx), p.poly) }
            if (!built()) { programme = 'row'; out = inPiece(stripLots(p.poly, sides, { ...STRIP_PARAMS.strip!(ctx.rng.lots), sides: () => [sides.findIndex((s) => s.chord === longest)] }, ctx.rng.lots).map((l) => buildLot(l, 'strip', ctx)), p.poly) }
          }
          if (k === 0 && st !== 'plaza') st = fabric
          return [fabric, out]
        })
        const area = res.reduce((t, [, out]) => t + kept(out), 0)
        // stripDepths: the main piece first, then the rest in piece order
        return { res, st, grounds, area, programme, depths: mk < 0 ? depths : [depths[mk], ...depths.filter((_, k) => k !== mk)] }
      }
      let laid = lay()
      // a block of 0.5 ha or more under 10 % built reads as a hole in the city: lay it out again as sheds (industrial, docks) or rows, keep the fuller one
      const blockArea = Math.abs(ringArea(block.footprint))
      if (!forceStyle && !laid.grounds && blockArea >= 5000 && laid.area < 0.1 * blockArea) {
        // still under it (a triangle no row fits, S782 B10411): perimeter, which builds every side
        for (const fb of [ctx.zone === 'industrial' ? 'sheds' : 'rows', ...(home ? [] : ['perimeter'] as const)] as const) { // not round an arcology ground: it stays open (R39)
          if (laid.area >= 0.1 * blockArea) break
          const again = lay(fb)
          if (again.area > laid.area) laid = again
        }
        // every fabric, the perimeter step included, builds nothing (S42 B5201, a 10 m sliver): open ground, one green lot over each piece (ruling 2026-10-26)
        if (!home && !laid.res.some(([, out]) => out.some((l) => l.buildings.length))) laid = { ...laid, res: laid.res.map(([f], k): [BlockStyle, LotOut[]] => [f, [{ poly: pieces[k].poly, kind: 'green', role: 'open', buildings: [] }]]) }
      }
      if (laid.res.some(([f]) => f === 'garage')) { garageDistricts.add(district.id); garageAt.push(cc) }
      // parking: the form on its own stream (v2), pass 1 re-lays the main piece with the plan (P2)
      let form: ParkForm = { kind: 'none' }, demand = 0, maxFp = 0
      const rngP = stream('parking-v2', block)
      let main = -1
      if (!laid.grounds) {
        pieces.forEach((p, k) => { if (!p.holes.length && (main < 0 || ringArea(p.poly) > ringArea(pieces[main].poly))) main = k })
      }
      const keptN = (out: LotOut[]) => out.reduce((u, l) => u + l.buildings.filter((b) => { const fp = ccw(b.footprint); return !inWater(terrain, ringCentroid(fp)) && accepted(fp) }).length, 0)
      if (main >= 0) {
        const f = laid.res[main][0], mp = pieces[main]
        // V5 collect: the form and demand also feed the plan; the pool needs whether the block parks hidden, how much, and whether a garage fits
        if (!home) form = strategyFor({ fabric: f, zone: district.zone }, lv, rngP)
        demand = demandOf(laid.area, laid.res.reduce((n, [, o]) => n + keptN(o), 0), f, district.zone)
        maxFp = Math.max(0, ...laid.res.flatMap(([, o]) => o.flatMap((l) => l.buildings.map((b) => Math.abs(ringArea(b.footprint))))))
        const arterialDist = arterials.reduce((m, r) => Math.min(m, distToPolyline(cc, r.points)), Infinity)
        if (!rest) pool.push({ id: block.id, districtId: district.id, zone: district.zone, landValue: lv, hidden: form.kind === 'hidden', demand, arterialDist, fits: garageFits(mp.poly, sidesOf(mp.poly, mp.setbacks)), at: cc })
      }
      finish.push(() => {
      if (main >= 0 && garages.has(block.id)) {
        const mp = pieces[main]
        laid.res[main] = ['garage', layoutPiece(mp.poly, sidesOf(mp.poly, mp.setbacks), 'garage', ctx)]
        const b0 = buildings.length
        for (const [fabric, out] of laid.res) emit(block, district, fabric, ctx, out)
        for (const b of buildings.slice(b0)) b.parking = b.shape === 'F14' ? 'garage' : 'underground'
        outBlocks.push({ ...block, style: 'garage', alleys: [], flags: { ...block.flags, ...(home ? { arcology: home.id } : {}), ...(strip ? { stripDepths: laid.depths, stripProgramme: laid.programme } : {}) }, landValue: lv })
        return
      }
      if (main >= 0) {
        const f = laid.res[main][0], mp = pieces[main]
        const open = pieces.reduce((t, p) => t + Math.abs(ringArea(p.poly)) - p.holes.reduce((u, h) => u + Math.abs(ringArea(h)), 0), 0)
        const plan = planFor(form, demand, laid.area, maxFp, open - laid.area, rngP)
        // an open-ground piece (a zeilen secondary no slab fits, or the all-green fallback) that is the largest piece is not re-laid with the plan: stray slabs would come back on ground pass 0 left open
        const openMain = laid.res[main][1].length > 0 && laid.res[main][1].every((l) => l.kind === 'green' && l.role === 'open')
        const again = plan && !openMain ? inPiece(layoutPiece(mp.poly, sidesOf(mp.poly, mp.setbacks), f, { ...ctx, park: plan, programme: strip ? laid.programme : undefined, front: strip && (f === 'bigbox' || f === 'tower-park') ? frontChord(sidesOf(mp.poly, mp.setbacks)) : undefined, rng: { ...ctx.rng, programme: stream('strip-layout', block) } }), mp.poly) : null
        // discarded when it leaves no building where pass 0 had one, or takes a 0.5 ha block under 10 % built (the sparse-block guard's floor)
        const after = laid.area - kept(laid.res[main][1]) + (again ? kept(again) : 0)
        // ground the re-lay paves (lots, truck yards; decks and garage rows count as their buildings) is in use, not a hole: it counts toward the guard's floor, for at most half of it
        const paved = again ? again.reduce((t, l) => t + (!l.buildings.length && (l.parking || l.apron) ? Math.abs(ringArea(l.poly)) : 0), 0) : 0
        const gone = !!again && kept(again) === 0 // no dry, accepted building left: no lot without a building
        // a re-lay whose lots overlap, or whose ring `emit` would drop (a hole bridged shut), is not kept;
        // a villas pool lies inside its house lot by design (the only lot drawn on top of another), so pool pairs are skipped
        const boxes = again ? again.map((l) => boxOf(l.poly)) : []
        const sound = !again || again.every((l, i) => {
          const ps = simpleParts(ccw(l.poly))
          return ps.length >= 1 && again.every((o, k) => k <= i || l.kind === 'pool' || o.kind === 'pool' || !boxesMeet(boxes[i], boxes[k]) || convexApart(l.poly, o.poly) || intersection([toRing(ccw(l.poly))], [toRing(ccw(o.poly))]).reduce((t, pg) => t + Math.abs(ringArea(fromRing(pg[0]))), 0) <= 0.5)
        })
        // pass 1 replaces pass 0 only when it parks: a re-lay without a lot would re-roll the buildings for nothing (streams continue)
        const parks = !!again && again.some((l) => l.parking)
        // R60: an office park whose parking re-lay is unusable (see officeParkOk); a null `again` or the sparse-block guard's rejection keep pass 0
        const opBad = f === 'officepark' && !!again && !officeParkOk(again, dryB, true)
        if (again && parks && sound && !gone && !opBad && !(blockArea >= 5000 && (after + paved < Math.min(laid.area, 0.1 * blockArea) || after < 0.5 * Math.min(laid.area, 0.1 * blockArea)))) laid.res[main] = [f, again]
        // an office park whose parking re-lay fails is not kept bare (T32: a lot at every entrance): the piece is laid as rows
        else if (opBad) { laid.res[main] = ['rows', inPiece(layoutPiece(mp.poly, sidesOf(mp.poly, mp.setbacks), 'rows', ctx), mp.poly)]; if (main === 0) laid.st = 'rows' }
      }
      const b0 = buildings.length
      for (const [fabric, out] of laid.res) emit(block, district, fabric, ctx, out)
      // what no lot serves: hidden and zeilen blocks (R61: a lone slab without room, a dropped lot) park underground, any other form but none on the street
      // a deck's F14 and a garage row's G1 stand on their own lot: that lot says how they park
      const own = new Set((lotsOf.get(block.id) ?? []).filter((l) => (l.layout?.kind === 'deck' || l.layout?.kind === 'garages')).map((l) => l.id))
      if (main >= 0) for (const b of buildings.slice(b0)) {
        if (own.has(b.lotId)) continue
        // a deck form whose deck fits nowhere parks nothing on the surface: its buildings park hidden (lv 3-4 branch)
        if (form.kind === 'hidden' || (form.kind === 'deck' && !laid.res[main][1].some((l) => l.parking))) b.parking = 'underground'
        else if (!b.parking && form.kind !== 'none') b.parking = form.kind === 'entrance' && laid.res[main][0] === 'zeilen' ? 'underground' : 'street'
      }
      // T26 (amended 2026-10-23): a zeilen block parks all or none, here too: where emit dropped a lot after the layout (a ring it could not mend, a lot under MIN_LOT_AREA) the block flips as a whole
      const mine = buildings.slice(b0)
      if (main >= 0 && form.kind === 'entrance' && laid.res[main][0] === 'zeilen' && mine.some((b) => b.parking === 'underground') && mine.some((b) => b.parking === 'surface')) {
        for (const b of mine) b.parking = 'underground'
        const room = piecesOf(block).map((p) => [toRing(p.poly)] as Geom)
        for (const l of lotsOf.get(block.id) ?? []) if (l.layout && !landmarkOwn.has(l)) {
          l.kind = fillerOf('zeilen', ctx.zone, 'interior'); if (l.kind === 'green') l.green = 'slab'; delete l.layout
          // an estate drive crosses the setback band by design; as filler it stays on the pieces
          const cut = room.length ? intersection([toRing(ccw(l.poly))], ...room).map((pg) => ccw(fromRing(pg[0]))).sort((p, q) => Math.abs(ringArea(q)) - Math.abs(ringArea(p)))[0] : undefined
          if (cut && Math.abs(ringArea(cut)) >= MIN_LOT_AREA) l.poly = cut
        }
      }
      outBlocks.push({ ...block, style: laid.st, alleys: [], flags: { ...block.flags, ...(home ? { arcology: home.id } : {}), ...(strip ? { stripDepths: laid.depths, stripProgramme: laid.programme } : {}) }, landValue: lv })
      })
    }
  }
  const garages = poolGarages(pool.filter((b) => !garageDistricts.has(b.districtId) && !(b.at && Math.min(b.at.x, b.at.y, sizeM - b.at.x, sizeM - b.at.y) < pad)), garageAt) // a district with a garage fabric block pools none
  for (const f of finish) f()
  // the part a park cut left of a face can come out of the fabric with a hole in its middle (a wedge the rows do not fit): the open ground no lot holds is green,
  // kept OPEN_SETBACK_M off the block outline (the street side) where a real road runs
  // the strips of the roads that reach a block's box: only the stretches within reach are stroked (a long road is cheap this way)
  const roadStrips = (bb: Box): Geom[] => {
    const reach = { x0: bb.x0 - 20, y0: bb.y0 - 20, x1: bb.x1 + 20, y1: bb.y1 + 20 }, out: Geom[] = []
    for (const r of [...roads, ...(highway ? [{ ...highway, width: 2 * SETBACK.highway }] : [])]) {
      let run: Pt[] = []
      const flush = () => { if (run.length > 1) out.push(stroke(run.map((q) => [q.x, q.y] as [number, number]), r.width / 2 + 3)); run = [] }
      for (let i = 0; i + 1 < r.points.length; i++) {
        const a = r.points[i], c = r.points[i + 1]
        if (boxesMeet({ x0: Math.min(a.x, c.x), y0: Math.min(a.y, c.y), x1: Math.max(a.x, c.x), y1: Math.max(a.y, c.y) }, reach)) { if (!run.length) run.push(a); run.push(c) } else flush()
      }
      flush()
    }
    return out
  }
  // an edge no road, water or ground sets back (the default setback) is no street: on a park block, or within 10 m of a region, it keeps no rim.
  // The road strips cut out of the open ground stay clear whatever the rim says.
  const rimRegions = parks.map((r) => ({ box: boxOf(r.ring), closed: [...r.ring, r.ring[0]] })) // a region's box grown by 10 m holds every point within 10 m of it
  const openRim = (fp: Pt[], park: boolean): number[] => edgeSetbacks(fp, sctx).map((v, i) => {
    const a = fp[i], c = fp[(i + 1) % fp.length], m = { x: (a.x + c.x) / 2, y: (a.y + c.y) / 2 }
    return v === SETBACK.other && (park || rimRegions.some((r) => m.x >= r.box.x0 - 10 && m.x <= r.box.x1 + 10 && m.y >= r.box.y0 - 10 && m.y <= r.box.y1 + 10 && distToPolyline(m, r.closed) <= 10)) ? 0 : v
  })
  // every lot that reaches into the block (a neighbour's drive or apron over the shared edge, a lot the block lists elsewhere) keeps its ground
  const CELL = 250
  const lotGrid = new Map<string, Lot[]>()
  const cellsOf = (bx: Box): string[] => { const out: string[] = []; for (let i = Math.floor(bx.x0 / CELL); i <= Math.floor(bx.x1 / CELL); i++) for (let j = Math.floor(bx.y0 / CELL); j <= Math.floor(bx.y1 / CELL); j++) out.push(`${i},${j}`); return out }
  const addToGrid = (l: Lot) => { for (const k of cellsOf(boxOf(l.poly))) { const a = lotGrid.get(k); if (a) a.push(l); else lotGrid.set(k, [l]) } }
  for (const l of lots) addToGrid(l)
  const neighbourLots = (bb: Box, own: Lot[]): Geom[] => [...new Set(cellsOf(bb).flatMap((k) => lotGrid.get(k) ?? []))].filter((l) => !own.includes(l) && boxesMeet(boxOf(l.poly), bb)).map((l) => [toRing(l.poly.concat(l.poly[0]))] as Geom)
  const bldsOf = new Map<string, Building[]>()
  for (const x of buildings) { const a = bldsOf.get(x.blockId); if (a) a.push(x); else bldsOf.set(x.blockId, [x]) }
  const regionBoxes = parks.map((r) => { const bx = boxOf(r.ring); let g: Geom | undefined; return { box: { x0: bx.x0 - 8, y0: bx.y0 - 8, x1: bx.x1 + 8, y1: bx.y1 + 8 }, get geom(): Geom { return g ??= inflate(toRing(r.ring.concat(r.ring[0])), 6) } } }) // grown only when a block asks // a remainder block shares its edge with the region: grown by a few metres
  for (const b of outBlocks) {
    if (b.style === 'arcology' || b.style === 'compound' || b.style === 'strip' || b.style === 'garage' || b.style === 'allotment' || b.style === 'derelict' || b.flags.arcology || b.flags.megablock || b.flags.compound) continue
    const bb = boxOf(b.footprint), near = b.style === 'park' ? [] : regionBoxes.filter((r) => boxesMeet(r.box, bb) && intersection([toRing(b.footprint.concat(b.footprint[0]))], r.geom).length)
    if (b.style !== 'park' && !near.length) continue
    const mine = lotsOf.get(b.id) ?? [], blds = bldsOf.get(b.id) ?? []
    // a block the fabric built (its buildings cover a good part of it) has no wedge left over; the unbuilt remainders hold green lots only
    if (b.style !== 'park' && blds.reduce((t, x) => t + Math.abs(ringArea(x.footprint)), 0) > 0.2 * Math.abs(ringArea(b.footprint))) continue
    for (const poly of openGround(ccw(b.footprint), [...mine.map((l) => l.poly), ...blds.map((x) => x.footprint)], openRim(ccw(b.footprint), b.style === 'park'), [...roadStrips(bb), ...neighbourLots(bb, mine)])) {
      const lot: Lot = { id: `LOT${String(lots.length + 1).padStart(5, '0')}`, blockId: b.id, poly, kind: 'green', buildingIds: [], green: b.style === 'park' ? 'park' : 'open', role: 'remainder' }
      lots.push(lot); mine.push(lot); lotsOf.set(b.id, mine); addToGrid(lot)
    }
  }
  // every green lot is furnished once its ring is final
  const greenery = params.greenery ?? 0.5, curatedRings = parks.filter((p) => p.curated).map((p) => p.ring), blockOf = new Map(blocks.map((b) => [b.id, b]))
  // water is clipped to each block's box once (shore polygons have thousands of points; every lot of the block then clips the small pieces)
  const wb = terrain.water.map((w) => ({ w: w as Geom, box: boxOf(w[0].map(([x, y]) => ({ x, y }))) })), waterOf = new Map<string, { g: Geom; box: Box }[]>()
  const blockWater = (id: string) => {
    let r = waterOf.get(id)
    if (!r) {
      const b = boxOf(blockOf.get(id)!.footprint), g = { x0: b.x0 - 12, y0: b.y0 - 12, x1: b.x1 + 12, y1: b.y1 + 12 }
      r = wb.filter((q) => boxesMeet(q.box, g)).flatMap((q) => intersection(q.w, [[[g.x0, g.y0], [g.x1, g.y0], [g.x1, g.y1], [g.x0, g.y1]]])).map((pg) => ({ g: pg as Geom, box: boxOf(pg[0].map(([x, y]) => ({ x, y }))) }))
      waterOf.set(id, r)
    }
    return r
  }
  // below 0.5 greenery a share of the open, remainder and plain edge ground stays bare yard, not green (its own stream per lot)
  const yardShare = greenery < 0.5 ? 0.6 * (1 - greenery / 0.5) : 0
  for (const l of lots) if (l.kind === 'green' && l.green && l.role !== 'path' && l.role !== 'walkway') {
    const lb = boxOf(l.poly), gb = greenBlocks.get(l.blockId)
    if (yardShare && (l.green === 'open' ? l.role === 'open' || l.role === 'remainder' : l.green === 'edge' && !l.role) && !gb && mulberry32(hashSeed(params.seed, 'yard', l.id)).next() < yardShare) { l.kind = 'yard'; delete l.green; continue }
    const fur = (derelict: boolean) => furnish(l.poly, l.green!, mulberry32(hashSeed(params.seed, 'furnish', l.id)), { greenery, ...(derelict ? { programme: DERELICT } : {}), curated: l.green === 'park' && curatedRings.length > 0 && curatedRings.some((r) => pointInRings(interiorCentroid(l.poly), [r])), block: blockOf.get(l.blockId)?.footprint, extraEntrances: anchorOf.has(l.id) ? [anchorOf.get(l.id)!] : undefined, avoid: blockWater(l.blockId).filter((q) => boxesMeet(q.box, lb)).map((q) => q.g) })
    if (gb === 'allotment') { l.furniture = allotmentsOr(l.poly, mulberry32(hashSeed(params.seed, 'allotments', l.id)), () => fur(false)); continue }
    l.furniture = fur(gb === 'derelict')
    if (gb === 'derelict') l.furniture.push(...derelictFragments(l.poly, mulberry32(hashSeed(params.seed, 'derelict', l.id))))
  }

  // a road crossing a park region gets a footbridge (arterial) or an underpass (highway deck), furniture of the lot at its first end
  const parkLots = lots.filter((l) => l.kind === 'green' && l.green === 'park' && l.furniture && l.role !== 'path' && l.role !== 'walkway')
  const xRoads = roads.filter((r) => r.class === 'arterial').concat(highway ? [highway] : [])
  for (const pr of parks) if (pr.size !== 'pocket') for (const c of crossings(pr, xRoads, parkLots.filter((l) => pointInRings(interiorCentroid(l.poly), [pr.ring])))) parkLots.find((l) => l.id === c.lotId)!.furniture!.push(c.item)

  return { buildings, lots, blocks: outBlocks, megablockCores, compounds, landmarks: landmarksOut.sort((a, b) => Number(a.id.slice(3)) - Number(b.id.slice(3))), arcologyDetails, rejected }
}
