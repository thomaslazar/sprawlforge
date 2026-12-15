import { bboxOf, boxOf, footprintTouchPoints, bspSplit, nearestOnPolyline, onWindowEdge, pointAtT, pointInRings, polylineLength, ringsContainsFn, ringArea, ringCentroid, rotatePt, type Pt } from '../geometry'
import { RING_ID_PREFIX } from '../landmarks/place'
import { generateName, nameLandmarks } from '../names/names'
import { getPack } from '../names/packs'
import { hashSeed, mulberry32 } from '../rng'
import {
  assignHighwayLevels, buildInterchanges, cutStreetsAtGround, highwayCrossings,
} from '../streets/highway'
import {
  buildPlanarGraph, clipFacesToLand, snapStreets, facesOf, dropSlivers, pruneDanglers, windowRing,
} from '../streets/graph'
import { weldConverging } from '../streets/cleanup'
import { FRONTAGE_ID_PREFIX, RoadIndex, endKey, pruneDangling } from '../streets/trace'
import { distToPolyline } from '../geometry'
import { SIDEWALK, clipSegmentToRing, insetRing, isStripBlock, longestEdgeAngle } from '../streets/lots'
import { fillLots } from '../lots'
import { sampleTerrain } from '../hydro/sample'
import { HIGHWAY_WIDTH, joinFrontageEnds, trimFrontage } from '../streets/highway'
import { GENERATOR_VERSION, type Block, type District, type ParkRegion, type HighwaySegment, type Road, type SectorModel, type SectorParams, type Terrain } from '../types'
import { cropToWindow, OVERSCAN } from './overscan'
import { placePiers } from './piers'
import { placePois } from './pois'
import { selectCompounds } from '../landmarks/compounds'
import { claimGround } from '../landmarks/grounds'
import { difference, intersection } from '../clip'
import { clearShore } from './shoreclear'
import { dryRuns, inWater, landM2 as landM2Of, markWetSpans, nearWater } from './bridges'
import { streetWaterAnchor, traceRoads, type ReserveParks } from './streets'
import { treeRoads } from './streettrees'
import { cutFacesByParks, carveParkBlocks, parkRegions, trimStreetsInParks } from './parkregions'
import { assignZones } from './zoning'
import * as trig from '../math'

/** how green the sector is, 0..1; Task 9 replaces this with the green tag */
const GREENERY = 0.5

/**
 * Districts whose blocks all drowned to waterline clipping have nothing to
 * anchor a label to — drop them (ids simply gap; they're identifiers, not
 * indices — nothing downstream indexes by array position). Survivors get
 * labelAt: the area-weighted centroid of their surviving blocks, so the
 * label sits over land even when the district's bounds rect is mostly sea.
 */
export function deriveDistricts(districts: District[], blocks: Block[]): District[] {
  return districts.flatMap((d) => {
    const dBlocks = blocks.filter((b) => b.districtId === d.id)
    if (dBlocks.length === 0) return []
    let sx = 0, sy = 0, sArea = 0
    for (const b of dBlocks) {
      const area = Math.abs(ringArea(b.footprint))
      const c = ringCentroid(b.footprint)
      sx += c.x * area
      sy += c.y * area
      sArea += area
    }
    return [{ ...d, labelAt: { x: sx / sArea, y: sy / sArea } }]
  })
}

type Face = { poly: Pt[]; footprint: Pt[]; park?: true }

/** roads → cleaned faces clipped to land (dangling stubs pruned, slivers dropped) */
function facesFor(roads: Road[], boundaries: Pt[][], terrain: Terrain): Face[] {
  const g = pruneDanglers(buildPlanarGraph(roads, boundaries))
  return clipFacesToLand(dropSlivers(facesOf(g)), terrain)
}

const FRONTAGE_M = HIGHWAY_WIDTH / 2 + 16
const HIGHWAY_NEAR_M = HIGHWAY_WIDTH / 2 + 12

/** where segments a-b and c-d cross, or null */
function segCross(a: Pt, b: Pt, c: Pt, d: Pt): Pt | null {
  const den = (b.x - a.x) * (d.y - c.y) - (b.y - a.y) * (d.x - c.x)
  if (Math.abs(den) < 1e-9) return null
  const t = ((c.x - a.x) * (d.y - c.y) - (c.y - a.y) * (d.x - c.x)) / den
  const u = ((c.x - a.x) * (b.y - a.y) - (c.y - a.y) * (b.x - a.x)) / den
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) } : null
}

/**
 * The highway never anchors a street, so a face bounded by it gets a frontage street and every cut that would end on the
 * highway stops on that instead. One polyline per run of consecutive ring edges along the highway: each vertex moves inward
 * along the bisector of its two edge normals (FRONTAGE_M / cos(half turn), capped at 2 x FRONTAGE_M), the run's two ends by
 * their single edge normal and 60 m further out. Clipped to the ring (a clip that splits the run gives several polylines).
 */
export function frontageOf(f: { footprint: Pt[] }, highway: Road): Pt[][] {
  const ring = f.footprint
  const n = ring.length
  const along = ring.map((a, i) => {
    const b = ring[(i + 1) % n]
    return [a, b, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }].every((p) => distToPolyline(p, highway.points) <= 6)
  })
  const start = along.findIndex((v, i) => v && !along[(i + n - 1) % n])
  if (start < 0 && !along.every(Boolean)) return []
  const first = Math.max(start, 0)
  const unit = (i: number) => {
    const a = ring[i % n], b = ring[(i + 1) % n]
    const len = trig.hypot(b.x - a.x, b.y - a.y) || 1
    const u = { x: (b.x - a.x) / len, y: (b.y - a.y) / len }
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
    let nm = { x: -u.y, y: u.x }
    if (!pointInRings({ x: mid.x + nm.x, y: mid.y + nm.y }, [ring])) nm = { x: -nm.x, y: -nm.y }
    return { u, nm }
  }
  const out: Pt[][] = []
  for (let i = 0; i < n; i++) {
    const s0 = (first + i) % n
    if (!along[s0] || (along[(s0 + n - 1) % n] && !(start < 0 && i === 0))) continue
    let len = 0
    while (len < n && along[(s0 + len) % n]) len++
    const edges = Array.from({ length: len }, (_, k) => unit(s0 + k))
    const pts: Pt[] = []
    for (let k = 0; k <= len; k++) {
      const p = ring[(s0 + k) % n]
      const e0 = edges[Math.max(k - 1, 0)], e1 = edges[Math.min(k, len - 1)]
      let m = { x: e0.nm.x + e1.nm.x, y: e0.nm.y + e1.nm.y }
      const ml = trig.hypot(m.x, m.y) || 1
      m = { x: m.x / ml, y: m.y / ml }
      const d = Math.min(FRONTAGE_M / Math.max(m.x * e0.nm.x + m.y * e0.nm.y, 1e-6), 2 * FRONTAGE_M)
      const ext = k === 0 ? { k: -60, u: edges[0].u } : k === len ? { k: 60, u: edges[len - 1].u } : null
      pts.push({ x: p.x + m.x * d + (ext ? ext.u.x * ext.k : 0), y: p.y + m.y * d + (ext ? ext.u.y * ext.k : 0) })
    }
    // clip each segment to the ring, re-chain pieces that meet
    let chain: Pt[] = []
    const flush = () => { if (chain.length > 1) out.push(chain); chain = [] }
    for (let k = 0; k < pts.length - 1; k++) {
      const clipped = clipSegmentToRing(pts[k], pts[k + 1], ring)
      if (clipped.length === 0) { flush(); continue }
      for (const [p, q] of clipped) {
        if (chain.length && trig.hypot(chain[chain.length - 1].x - p.x, chain[chain.length - 1].y - p.y) < 0.5) chain.push(q)
        else { flush(); chain = [p, q] }
      }
    }
    flush()
  }
  return out
}

const MAX_BLOCK_M2 = 60000
/** an infill end on a face ring rests this far (m) off the road's centre line: the road's half width + SIDEWALK, what the junction tests (6 m) call joined */
const RING_OFFSET_M = 6
const INFILL_PASSES = 3

const coreIn = new WeakMap<Pt[], (p: Pt) => boolean>() // y-bucketed point test per core ring (park rings run to hundreds of vertices)
const inCoreRing = (p: Pt, core: Pt[]) => { let f = coreIn.get(core); if (!f) { f = ringsContainsFn([core.map((q) => [q.x, q.y] as [number, number])]); coreIn.set(core, f) } return f(p) }
/** a polyline touches a core ring: probed every 10 m, so a small plaza between two probes is not missed (S623 on 1261052327 crossed ARC2 between probes 84 m apart) */
export function touchesCore(pts: Pt[], cores: Pt[][]): boolean {
  return pts.slice(1).some((q, i) => {
    const p = pts[i], n = Math.max(1, Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) / 10))
    for (let k = 0; k <= n; k++) if (cores.some((core) => inCoreRing({ x: p.x + ((q.x - p.x) * k) / n, y: p.y + ((q.y - p.y) * k) / n }, core))) return true
    return false
  })
}

/**
 * Safety net for voids the tracer leaves: every face over MAX_BLOCK_M2 of LAND (water sampled out; skipped when its centroid is
 * within INFILL_NEAR_M of the window edge) is BSP-split into ~100 m cells; the cut
 * centrelines, clipped to the face, become ordinary street-class roads (ids continue the S counter).
 * A cut ending on the highway is dropped (a street never ends there). Only the split face is re-faced (its own ring is the boundary), and a piece still too big goes
 * round again, so the cost stays local instead of re-running the whole planar graph.
 */
function infillFaces(faces: Face[], roads: Road[], others: Road[], highway: Road | undefined, terrain: Terrain, sizeM: number, centres: Pt[], cores: Pt[][]): { faces: Face[]; infill: Road[]; dropped: Set<string> } {
  const dropped = new Set<string>()
  let next = Math.max(0, ...roads.map((r) => Number(/^S(\d+)/.exec(r.id)?.[1] ?? 0)))
  const rng = mulberry32(hashSeed(terrain.metroSeed, 'infill'))
  const infill: Road[] = []
  const landM2 = (ring: Pt[]) => landM2Of(terrain, ring)
  const tooBig = (f: Face) => {
    if (Math.abs(ringArea(f.footprint)) <= MAX_BLOCK_M2) return false
    // a face holding an arcology / megablock centre is the landmark's ground: nothing is split there
    if (centres.some((c) => pointInRings(c, [f.footprint]))) return false
    // a pond's worth of water (under 5 %) does not make a face smaller than the bound the block check measures (footprint area)
    const land = landM2(f.footprint)
    return land > MAX_BLOCK_M2 || land > 0.95 * Math.abs(ringArea(f.footprint))
  }
  let work = faces
  for (let pass = 0; pass < INFILL_PASSES; pass++) {
    const out: Face[] = []
    let split = false
    for (const f of work) {
      if (!tooBig(f)) { out.push(f); continue }
      const ring = insetRing(f.footprint, SIDEWALK) ?? f.footprint
      const theta = longestEdgeAngle(f.footprint)
      const ctr = ringCentroid(ring)
      const { cuts } = bspSplit(bboxOf(ring.map((p) => rotatePt(p, -theta, ctr))), { minCell: 100, gap: 9, jitter: 0.25, rng })
      const pieces: Road[] = []
      const gaps: Pt[][] = []
      // a face that only overlaps a core (or a non-ring arcology's plaza) keeps its split, minus the cuts that would run through the core
      const segs = (pts: Pt[]) => pts.slice(1).map((q, i): [Pt, Pt] => [pts[i], q])
      const inCore = (pts: Pt[]) => touchesCore(pts, cores)
      const add = (points: Pt[]) => {
        if (inCore(points)) return
        next += 1
        pieces.push({ id: `S${String(next).padStart(3, '0')}`, class: 'street', points, width: 9, name: null })
      }
      // the streets already inside this face (the stranded rule below sorts out which of them stay)
      const inside = roads.filter((r) => !dropped.has(r.id) && r.class === 'street' && pointInRings(r.points[Math.floor(r.points.length / 2)], [f.footprint]))
      // a cut that runs parallel (15 deg) and within 15 m of another piece, a street inside the face or the face ring (its bounding road) over more than 20 m is a twin of it: skipped
      const isTwin = (p: Pt, q: Pt) => {
        const ang = trig.atan2(q.y - p.y, q.x - p.x), len = trig.hypot(q.x - p.x, q.y - p.y)
        const others = [...pieces, ...inside].flatMap((r) => segs(r.points)).concat(segs([...f.footprint, f.footprint[0]])).filter(([c, d]) => {
          let da = Math.abs(trig.atan2(d.y - c.y, d.x - c.x) - ang) % Math.PI
          if (da > Math.PI / 2) da = Math.PI - da
          return da <= Math.PI / 12
        })
        let near = 0
        for (let d = 0; d <= len; d += 5) {
          const x = { x: p.x + ((q.x - p.x) * d) / (len || 1), y: p.y + ((q.y - p.y) * d) / (len || 1) }
          if (others.some(([c, e]) => distToPolyline(x, [c, e]) <= 15)) near += 5
        }
        return near > 20
      }
      // a face's footprint may hold water: its frontage runs only over dry vertices (the longest dry run, at least a segment)
      const dryRun = (pl: Pt[]): Pt[] => {
        let best: Pt[] = [], cur: Pt[] = []
        for (const q of [...pl, null]) { if (q && !inWater(terrain, q)) cur.push(q); else { if (cur.length > best.length) best = cur; cur = [] } }
        return best
      }
      const frontage = highway ? frontageOf(f, highway).map(dryRun).filter((pl) => pl.length >= 2) : []
      const frontIds = new Set<string>()
      for (const pl of frontage) { add(pl); if (pieces.length && pieces[pieces.length - 1].points === pl) frontIds.add(pieces[pieces.length - 1].id) }
      const frontSegs = frontage.flatMap(segs)
      const nearHw = (e: Pt) => !!highway && distToPolyline(e, highway.points) <= HIGHWAY_NEAR_M
      for (const { axis, strip } of cuts) {
        const [a, b] = axis === 'x'
          ? [{ x: strip.x + strip.w / 2, y: strip.y }, { x: strip.x + strip.w / 2, y: strip.y + strip.h }]
          : [{ x: strip.x, y: strip.y + strip.h / 2 }, { x: strip.x + strip.w, y: strip.y + strip.h / 2 }]
        for (const [u, v] of clipSegmentToRing(rotatePt(a, theta, ctr), rotatePt(b, theta, ctr), f.footprint)) {
          const runs = dryRuns(terrain, u, v)
          // the wet stretches between runs are not roads but still divide the face, so a lake never joins its two shores
          let from = u
          for (const [r0, r1] of runs) { if (trig.hypot(r0.x - from.x, r0.y - from.y) > 1) gaps.push([from, r0]); from = r1 }
          if (trig.hypot(v.x - from.x, v.y - from.y) > 1) gaps.push([from, v])
          for (const [p0, q0] of runs) {
          let p = p0, q = q0
          // stop a cut that would end on the highway at the frontage street; none there: drop it
          let ok = true
          for (const end of [0, 1]) {
            const e = end ? q : p, o = end ? p : q
            if (!nearHw(e)) continue
            const hit = frontSegs.map(([c, d]) => segCross(o, e, c, d)).find((x) => x !== null)
            if (hit) { if (end) q = hit; else p = hit } else ok = false
          }
          if (ok && trig.hypot(q.x - p.x, q.y - p.y) > 5 && !isTwin(p, q)) add([p, q])
          }
        }
      }
      // the BSP box is the ring's bbox, so on a concave face a cut can stop short of the ring: run a loose end on
      // until it meets the ring or another piece (nearest hit within 300 m)
      const reach = (e: Pt, from: Pt, self: Road): Pt | null => {
        const len = trig.hypot(e.x - from.x, e.y - from.y) || 1
        const far = { x: e.x + ((e.x - from.x) / len) * 300, y: e.y + ((e.y - from.y) / len) * 300 }
        let best: Pt | null = null, bestD = Infinity
        const consider = (c: Pt, d: Pt, onRing: boolean) => {
          const h = segCross(e, far, c, d)
          const dist = h ? trig.hypot(h.x - e.x, h.y - e.y) : Infinity
          if (dist > 0.5 && dist < bestD && !(onRing && nearHw(h!))) { best = h; bestD = dist }
        }
        for (let i = 0; i < f.footprint.length; i++) consider(f.footprint[i], f.footprint[(i + 1) % f.footprint.length], true)
        for (const o of pieces) if (o !== self) for (const [c, d] of segs(o.points)) consider(c, d, false)
        return best
      }
      // a cut trimmed at the shore ends up to 10 m short of the water: that end is anchored (the shore is the block edge)
      const shore = (e: Pt) => [0, 1, 2, 3, 4, 5, 6, 7].some((k) => inWater(terrain, { x: e.x + 12 * trig.cos((k * Math.PI) / 4), y: e.y + 12 * trig.sin((k * Math.PI) / 4) }))
      const looseAt = (e: Pt, self: Road) => !shore(e) && !pieces.some((o) => o !== self && distToPolyline(e, o.points) <= 8) && distToPolyline(e, [...f.footprint, f.footprint[0]]) > 6
      for (const r of pieces) {
        for (const end of [0, r.points.length - 1]) {
          const e = r.points[end], o = r.points[end ? end - 1 : 1]
          if (!looseAt(e, r)) continue
          const hit = reach(e, o, r)
          // a ring crossing inside a lake is no junction: the run-on would end the street in water
          if (hit && !inWater(terrain, hit)) r.points[end] = hit
        }
      }
      // weld each end that stops within 8 m of another piece onto it exactly (the highway test wants <= 6 m)
      for (const r of pieces) {
        for (const end of [0, r.points.length - 1]) {
          const e = r.points[end]
          let best: Pt | null = null, bd = 8
          for (const [c, d] of pieces.filter((o) => o !== r).flatMap((o) => segs(o.points))) {
            const l2 = (d.x - c.x) ** 2 + (d.y - c.y) ** 2 || 1
            const t = Math.max(0, Math.min(1, ((e.x - c.x) * (d.x - c.x) + (e.y - c.y) * (d.y - c.y)) / l2))
            const q = { x: c.x + t * (d.x - c.x), y: c.y + t * (d.y - c.y) }
            const dist = trig.hypot(q.x - e.x, q.y - e.y)
            if (dist < bd) { bd = dist; best = q }
          }
          if (best) r.points[end] = best
        }
      }
      // welding can pull both ends of a short piece onto the same neighbour: a piece left shorter than a cut may be (add's 5 m) goes
      for (let i = pieces.length - 1; i >= 0; i--) if (polylineLength(pieces[i].points) <= 5) pieces.splice(i, 1)
      // a piece under 80 m whose ends are both on the face ring and under 40 m apart only nicks a corner into a sliver block (S352: a straight 10.9 m nick): it goes
      const ringLine = [...f.footprint, f.footprint[0]]
      for (let i = pieces.length - 1; i >= 0; i--) {
        const pts = pieces[i].points, a = pts[0], z = pts[pts.length - 1]
        if (trig.hypot(a.x - z.x, a.y - z.y) < 40 && polylineLength(pts) < 80 && distToPolyline(a, ringLine) <= 6 && distToPolyline(z, ringLine) <= 6) pieces.splice(i, 1)
      }
      // loose ends were run on above: one that now reaches into a core goes
      for (let i = pieces.length - 1; i >= 0; i--) if (inCore(pieces[i].points)) pieces.splice(i, 1)
      // a piece must be anchored at both ends (another piece, or the face ring away from the highway); dead ends go
      const closed = [...f.footprint, f.footprint[0]]
      // an end near the highway is anchored by another piece only: the face ring there is the corridor edge, and a shore beside it is no junction
      // a frontage piece ends on the ring by construction, where the run along the highway turns away: a ring edge that is no highway edge anchors it even beside the highway
      const crossEdge = (e: Pt) => closed.slice(1).some((q, i) => {
        const p = closed[i]
        return distToPolyline(e, [p, q]) <= 6 && distToPolyline({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }, highway!.points) > 6
      })
      const anchored = (e: Pt, self: Road) => (!nearHw(e) && (shore(e) || distToPolyline(e, closed) <= 6))
        || (frontIds.has(self.id) && !!highway && crossEdge(e))
        || pieces.some((o) => o !== self && distToPolyline(e, o.points) <= 8)
      for (let again = true; again;) {
        again = false
        for (let i = pieces.length - 1; i >= 0; i--) {
          const r = pieces[i]
          if (!anchored(r.points[0], r) || !anchored(r.points[r.points.length - 1], r)) { pieces.splice(i, 1); again = true }
        }
      }
      // a street inside the face whose end rests on nothing (ring, any other road, a piece) would cross a sub-block: it goes, and
      // so does whatever only rested on it. The rest divide the sub-faces like the pieces do.
      const gone = new Set<string>()
      for (let again = true; again;) {
        again = false
        for (const r of inside) {
          // frontage ends on the window, water or an obstacle by construction (pruneDangling exempts it too)
          if (gone.has(r.id) || r.id.startsWith(FRONTAGE_ID_PREFIX)) continue
          // an end on the window edge or at the water is anchored by it (the inset face ring lies ~17 m off there)
          const loose = [r.points[0], r.points[r.points.length - 1]].some((e) => distToPolyline(e, closed) > 6 && !onWindowEdge(e, sizeM, 1) && !nearWater(terrain, e, 15)
            && ![...others, ...roads.filter((o) => !dropped.has(o.id) && !gone.has(o.id)), ...infill, ...pieces].some((o) => o.id !== r.id && distToPolyline(e, o.points) <= 6))
          // a street an earlier piece (or one of this face) ends on stays: dropping it would leave that piece's end resting on nothing
          const carries = loose && [...infill, ...pieces].some((o) => [o.points[0], o.points[o.points.length - 1]].some((e) => distToPolyline(e, r.points) <= 8))
          if (loose && !carries) { gone.add(r.id); again = true }
        }
      }
      const kept = inside.filter((r) => !gone.has(r.id))
      // the face's footprint is its outer ring, so a lake inside it is no hole: each sub-face's footprint is its land (a sub-face out on the lake went as a block on the water, v18)
      const sub: Face[] = pieces.length ? clipFacesToLand(dropSlivers(facesOf(pruneDanglers(buildPlanarGraph([...pieces, ...kept], [f.footprint, ...gaps])))), terrain) : []
      if (sub.length < 2) { out.push(f); continue }
      // the pieces as that graph welds them to the face ring (snapStreets): an end it moved 4 m would run inside its sub-face (P1 B0202)
      const welded = snapStreets([...pieces, ...kept], [f.footprint, ...gaps]).slice(0, pieces.length)
      // the face ring lies SIDEWALK + half a road off the centre line: the polygon offset leaves an end resting on it a hair over that, which the junction tests (6 m) read as free; it rests 1 mm inside
      for (const r of welded) {
        for (const end of [0, r.points.length - 1]) {
          const e = r.points[end]
          let best: { c: Pt; d: number } | null = null
          for (const o of [...others, ...roads, ...(highway ? [highway] : [])]) {
            if (o.id === r.id || dropped.has(o.id)) continue
            const n = nearestOnPolyline(e, o.points), d = n.dist
            if (!(d > RING_OFFSET_M && d < RING_OFFSET_M + 0.01)) continue
            const c = pointAtT(o.points, n.t01)
            if (!best || d < best.d) best = { c, d }
          }
          if (best) { const k = (RING_OFFSET_M - 0.001) / best.d; r.points[end] = { x: best.c.x + (e.x - best.c.x) * k, y: best.c.y + (e.y - best.c.y) * k } }
        }
      }
      infill.push(...welded)
      for (const id of gone) dropped.add(id)
      out.push(...sub)
      split = true
    }
    work = out
    if (!split) break
  }
  return { faces: work, infill, dropped }
}

/** block -> district by centroid containment, else the first district its footprint touches; a block in no district (a dropped sliver district) is dropped */
export function toBlocks(faces: Face[], districts: District[]): Block[] {
  const perDistrict = new Map<string, number>()
  return faces.flatMap((f) => {
    const c = ringCentroid(f.poly)
    let di = districts.findIndex((d) => pointInRings(c, [d.poly]))
    const touch = footprintTouchPoints(f.footprint)
    if (di < 0) di = districts.findIndex((d) => touch.some((p) => pointInRings(p, [d.poly])))
    if (di < 0) return []
    const districtId = districts[di].id
    const n = (perDistrict.get(districtId) ?? 0) + 1
    perDistrict.set(districtId, n)
    return { id: `B${districtId.slice(1)}${String(n).padStart(2, '0')}`, districtId, poly: f.poly, footprint: f.footprint, style: f.park ? 'park' : 'rows', alleys: [], flags: {} }
  })
}

/**
 * ROADMAP "Overlapping block faces": the planar graph can emit a face that also covers other faces (seed 42, user tags: B0211
 * is exactly B0241 + B0243 + B0249), so the lot pass fills that ground twice. One pass over the block pairs (bbox prefilter):
 * a block lying inside another (shared area >= 95 % of the smaller) is cut out of the bigger one, any other overlap over
 * 50 m2 is cut out of the earlier block. A cut keeps the largest ring and drops holes (as `buildable` does); a block whose rest
 * is a sliver (`dropSlivers`) or nothing goes.
 * A block wholly inside another without touching its edge would leave the outer one with a hole: the inner one goes.
 */
export function cutNestedBlocks(blocks: Block[]): Block[] {
  const R = (p: Pt[]) => [[...p.map((q) => [q.x, q.y] as [number, number]), [p[0].x, p[0].y] as [number, number]]]
  const area = (p: Pt[]) => Math.abs(ringArea(p))
  const out: Array<Block | null> = blocks.map((b) => ({ ...b }))
  const boxes = blocks.map((b) => boxOf(b.footprint))
  const cut = (k: number, by: Pt[]) => {
    const b = out[k]!, rest = (r: Pt[]) => difference([R(r)], [R(by)]).map((pg) => pg[0].slice(0, -1).map(([x, y]) => ({ x, y }))).reduce<Pt[] | null>((m, q) => (!m || area(q) > area(m) ? q : m), null)
    const fp = rest(b.footprint)
    if (!fp || !dropSlivers([fp]).length) { out[k] = null; return }
    out[k] = { ...b, footprint: fp, poly: rest(b.poly) ?? fp }
  }
  for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length && out[i]; j++) {
    const a = boxes[i], c = boxes[j]
    if (!out[j] || a.x0 >= c.x1 || c.x0 >= a.x1 || a.y0 >= c.y1 || c.y0 >= a.y1) continue
    const fi = out[i]!.footprint, fj = out[j]!.footprint
    const lap = intersection([R(fi)], [R(fj)]).reduce((t, pg) => t + area(pg[0].slice(0, -1).map(([x, y]) => ({ x, y }))), 0)
    if (lap <= 50) continue
    if (lap >= 0.95 * Math.min(area(fi), area(fj))) {
      const [big, small, bi, si] = area(fi) >= area(fj) ? [fi, fj, i, j] : [fj, fi, j, i]
      // a block wholly inside another leaves a hole a footprint cannot hold: the inner one goes, the outer fills the ground once (S42 B7128 / B7141, v19)
      if (difference([R(big)], [R(small)]).some((pg) => pg.length > 1)) out[si] = null
      else cut(bi, small)
    } else cut(i, fj)
  }
  return out.filter((b): b is Block => b !== null)
}

/**
 * A ground-level cut leaves street ends at the corridor edge; the highway never
 * anchors a street, so cut those back to a real junction. Ends outside the
 * corridor were already validated by traceRoads and are kept as they are.
 */
function pruneCutStreets(streets: Road[], arterials: Road[], highway: Road, terrain: Terrain, sizeM: number): Road[] {
  const index = new RoadIndex(200)
  for (const r of [...arterials, ...streets]) index.add(r.id, r.points, r.class)
  const keep = new Set<string>()
  for (const r of streets) {
    for (const p of [r.points[0], r.points[r.points.length - 1]]) {
      if (distToPolyline(p, highway.points) > HIGHWAY_WIDTH / 2 + 10) keep.add(endKey(p))
    }
  }
  return pruneDangling(streets, index, terrain, sizeM, { accept: (c) => c !== 'highway', interiorOnly: true, minLength: 60, keep })
}

/**
 * Frontage roads were traced along the whole highway; drop the stretches beside sunken segments, then cut back
 * streets that ended on a dropped stretch. Every street end not resting on a dropped stretch is kept as is
 * (decay cul-de-sacs included); the final street prune in generateSector protects them by their real set.
 */
function withTrimmedFrontage(
  traced: Road[], frontage: Road[], highway: Road, segments: HighwaySegment[], arterials: Road[], terrain: Terrain, sizeM: number,
): Road[] {
  const kept = trimFrontage(frontage, highway, segments)
  // frontage is exempt from pruning inside traceRoads (ends on window/water/obstacle cuts), but here a trimmed remnant is an ordinary street
  const fids = new Set(frontage.map((r) => r.id))
  const streets = traced.filter((r) => !fids.has(r.id))
  const onAny = (rs: Road[], p: Pt) => rs.some((r) => distToPolyline(p, r.points) <= 6)
  const orphan = (p: Pt) => onAny(frontage, p) && !onAny(kept, p)
  const endsOf = (rs: Road[]) => rs.flatMap((r) => [r.points[0], r.points[r.points.length - 1]])
  const origEnds = endsOf(frontage)
  const cutEnd = (p: Pt) => !origEnds.some((q) => trig.hypot(p.x - q.x, p.y - q.y) < 1) // a trim made this end: it hangs at a sunken boundary
  if (!endsOf(streets).some(orphan) && !endsOf(kept).some(cutEnd)) return [...streets, ...kept]
  const all = [...streets, ...kept]
  const index = new RoadIndex(200)
  for (const r of [...arterials, ...all]) index.add(r.id, r.points, r.class)
  return pruneDangling(all, index, terrain, sizeM, {
    accept: (c) => c !== 'highway', interiorOnly: true, minLength: 60, exemptPrefixes: [RING_ID_PREFIX],
    keep: new Set([...endsOf(streets).filter((p) => !orphan(p)), ...endsOf(kept).filter((p) => !cutEnd(p))].map(endKey)), waterAnchor: streetWaterAnchor(terrain),
  })
}

/**
 * Infill and the stranded-street rule can leave street ends resting on nothing: prune once against the complete
 * road set (the highway never anchors; an end resting on another street's end anchors: that chain is a block edge). Decay cul-de-sacs, being intended, stay.
 */
function finalStreetPrune(streets: Road[], others: Road[], terrain: Terrain, sizeM: number, decayEnds: Pt[], infillIds: Set<string>): Road[] {
  const index = new RoadIndex(200)
  for (const r of [...others, ...streets]) index.add(r.id, r.points, r.class)
  // infill pieces are block edges (blocks were cut along them, infillFaces anchored their ends): never trimmed
  const keep = new Set(decayEnds.map(endKey))
  for (const r of streets) if (infillIds.has(r.id.split('-')[0])) for (const p of [r.points[0], r.points[r.points.length - 1]]) keep.add(endKey(p))
  return pruneDangling(streets, index, terrain, sizeM, {
    accept: (c) => c !== 'highway', minLength: 60, keep, waterAnchor: streetWaterAnchor(terrain),
  })
}

/** converge-and-weld on the final street set against every road (the index is rebuilt by the prune after) */
function weldAll(streets: Road[], others: Road[], infillIds: Set<string>): Road[] {
  const index = new RoadIndex(200)
  for (const r of [...others, ...streets]) index.add(r.id, r.points, r.class)
  return weldConverging(streets, index, { keepShort: (id) => infillIds.has(id.split('-')[0]) })
}

/** everything up to the lot stage: fillLots' inputs (`lots`) and what the model needs after it */
export function lotStageInputs(params: SectorParams) {
  // the whole stage runs on the window grown by OVERSCAN, in that frame (generateSector crops)
  const sizeM = params.size * 1000 + 2 * OVERSCAN
  const pack = getPack(params.pack)

  const terrain = sampleTerrain(params, OVERSCAN)
  const boundaries = [windowRing(sizeM), ...terrain.land.map((poly) => poly[0].map(([x, y]) => ({ x, y })))]
  // the districts and the park regions are built once the arterials are final, before the minor streets are traced (the regions are the tracer's obstacles)
  let pre: { districts: District[]; parks: ParkRegion[] } | undefined
  const reserve: ReserveParks = (hwy, arts, arcs, megas, front) => {
    const faces = facesFor([...(hwy ? [hwy] : []), ...arts], boundaries, terrain)
    const districts = assignZones(faces.map((f) => f.poly), params, terrain, [
      ...arcs.map((a) => ({ at: a.center, zone: 'corp' as const, flag: { arcology: a.id } })),
      ...megas.map((m) => ({ at: m.center, zone: 'slum' as const, flag: { megablock: m.id } })),
    ])
    // a landmark's ground keeps clear of the regions: a circle round each centre
    const disc = (c: Pt, r: number) => Array.from({ length: 16 }, (_, k) => ({ x: c.x + r * trig.cos((k * Math.PI) / 8), y: c.y + r * trig.sin((k * Math.PI) / 8) }))
    const avoid = [...arcs.map((a) => disc(a.center, a.radius + 80)), ...megas.map((m) => disc(m.center, Math.max(...m.core.map((p) => trig.hypot(p.x - m.center.x, p.y - m.center.y))) + 40))]
    const parks = parkRegions(params, terrain, districts, arts, mulberry32(hashSeed(params.seed, 'park-regions')), hwy, avoid, front)
    pre = { districts, parks }
    return parks.map((p) => p.ring)
  }
  const { highway, arterials, streets: tracedStreets, frontage, arcologies, megablocks, decayEnds } = traceRoads(params, terrain, sizeM, reserve)
  const { districts, parks } = pre!

  // highway levels decide where streets stop at the ground-level highway
  const levelRng = mulberry32(hashSeed(params.seed, 'highway-levels'))
  const segments = highway ? assignHighwayLevels(highway, districts, terrain, levelRng) : []
  const streets = highway ? joinFrontageEnds(withTrimmedFrontage(tracedStreets, frontage, highway, segments, arterials, terrain, sizeM), sizeM) : tracedStreets
  const minorCut = highway ? pruneCutStreets(cutStreetsAtGround(streets, highway, segments), arterials, highway, terrain, sizeM) : streets
  const crossings = highway ? highwayCrossings(highway, [...arterials, ...minorCut], segments, levelRng) : []
  const { crossings: finalCrossings, ramps } = highway
    ? buildInterchanges(highway, crossings, arterials, segments, terrain, sizeM, mulberry32(hashSeed(params.seed, 'half-interchanges')))
    : { crossings, ramps: [] as Road[] }
  const hw = highway ? [{ ...highway, segments, crossings: finalCrossings }] : []
  // the streets as the block faces' graph welds them (snapStreets): a street end the graph moves would otherwise run inside its block
  const snapped = snapStreets([...hw, ...arterials, ...minorCut], boundaries).slice(hw.length + arterials.length)
  // street ends keep clear of the shore symbols before any face is traced, so the blocks are bounded by the roads that stay (a cut street leaves no lot fronting it); the ends it is cut to are kept by the final prune
  const snappedIds = new Set(snapped.map((r) => r.id)), endsBefore = new Map(snapped.map((r) => [r.id, new Set([endKey(r.points[0]), endKey(r.points[r.points.length - 1])])]))
  const minorAll = clearShore([...hw, ...arterials, ...snapped], terrain, (r) => r.class === 'street').filter((r) => snappedIds.has(r.id))
  const cutEnds = minorAll.flatMap((r) => [r.points[0], r.points[r.points.length - 1]].filter((p) => !endsBefore.get(r.id)!.has(endKey(p))))

  // a K road's band (its ring or half ring closed over the plaza) takes no infill cut: a cut there runs inside the ring without leaving it (seed 42 S342, v17)
  const ringBands = arcologies.filter((a) => a.access === 'ring' || a.access === 'half').flatMap((a) => arterials.filter((r) => r.id === a.ringRoadId).map((r) => r.points))
  // no megablock core here: the megablock is the block holding its centre (its face is never split), so its octagon in a neighbour face only starved that face of streets (D60 on REF.arcology, v19)
  const { faces, infill, dropped } = infillFaces(facesFor([...hw, ...arterials, ...minorAll], boundaries, terrain), minorAll, arterials, highway, terrain, sizeM, [...arcologies.filter((a) => a.access === 'ring'), ...megablocks].map((l) => l.center), [...arcologies.filter((a) => a.access !== 'ring').map((a) => a.plaza), ...ringBands, ...parks.map((p) => p.ring)])
  const infillIds = new Set(infill.map((r) => r.id))
  const welded = weldAll([...minorAll.filter((r) => !dropped.has(r.id)), ...infill], [...hw, ...arterials, ...ramps], infillIds)
  // the prune trims a dangling end back to its last crossing: a shallow crossing then leaves the trimmed street running beside the other one (seed 42 S243~S327), so weld once more
  const prunedStreets = weldAll(finalStreetPrune(welded, [...hw, ...arterials, ...ramps], terrain, sizeM, [...decayEnds, ...cutEnds], infillIds), [...hw, ...arterials, ...ramps], infillIds)
  const minor = prunedStreets.filter((r) => !infillIds.has(r.id.split('-')[0]))
  const infillKept = prunedStreets.filter((r) => infillIds.has(r.id.split('-')[0]))
  // R38: a district ground claims its blocks and clears its streets before anything is laid on them
  const centres = [...arcologies.map((a) => a.center), ...megablocks.map((m) => m.center)]
  const cut = toBlocks(cutFacesByParks(faces, parks, (f) => centres.some((c) => pointInRings(c, [f.footprint]))), districts)
  let rawBlocks = cutNestedBlocks(cut)
  // a street end poking into a park block is cut back to its edge (R21)
  const parkRings = rawBlocks.filter((b) => b.style === 'park').map((b) => b.footprint)
  let minorKept = trimStreetsInParks([...minor, ...infillKept], parkRings)
  rawBlocks = carveParkBlocks(rawBlocks, minorKept)
  const arcs = arcologies.map((a) => {
    const r = claimGround(a, rawBlocks, districts, minorKept)
    rawBlocks = r.blocks; minorKept = r.streets
    return r.arcology
  })

  // street ends and tails keep clear of the shore symbols (shoreclear.ts)
  const roads = clearShore(markWetSpans([...hw, ...arterials, ...minorKept, ...ramps], terrain), terrain)

  const nameRng = mulberry32(hashSeed(params.seed, 'names'))
  const namedDistricts = districts.map((d) => ({
    ...d,
    name: generateName(nameRng.pick(pack.districtPatterns), pack.tables, nameRng),
  }))
  // one name per arterial/highway, shared by every piece markWetSpans split it into
  const roadNames = new Map<string, string>()
  const treed = treeRoads(roads, districts, parks, GREENERY, mulberry32(hashSeed(params.seed, 'streettrees')), params.corpDominance)
  const namedRoads = roads.map((r0) => {
    const r = treed.has(r0.id) ? { ...r0, trees: true as const } : r0
    if (r.class === 'street' || r.class === 'ramp') return r
    const base = r.id.split('-')[0]
    if (!roadNames.has(base)) roadNames.set(base, generateName(nameRng.pick(pack.streetPatterns), pack.tables, nameRng))
    return { ...r, name: roadNames.get(base)! }
  })

  // last draws on the names stream, so district and street names stay as they were
  const namedArcologies = arcs.map((a) => ({ ...a, name: generateName(nameRng.pick(pack.arcologyPatternsByDesign[a.design] ?? pack.arcologyPatterns), pack.tables, nameRng) }))
  const namedMegablocks = megablocks.map((m) => ({ ...m, name: generateName(nameRng.pick(pack.megablockPatterns), pack.tables, nameRng) }))

  // compound names, then the landmark names (R44): the last draws on the names stream
  const compoundNames = (n: number) => Array.from({ length: n }, () => generateName(nameRng.pick(pack.compoundPatterns), pack.tables, nameRng))

  const frontageRoads = roads.filter((r) => r.id.startsWith(FRONTAGE_ID_PREFIX))
  const compoundPicks = selectCompounds(namedDistricts, rawBlocks.filter((b) => { if (b.style === 'park') return false; const c = ringCentroid(b.footprint); return Math.min(c.x, c.y, sizeM - c.x, sizeM - c.y) >= OVERSCAN }), params, terrain, (b) => isStripBlock(b, highway, frontageRoads), roads.filter((r) => r.class !== 'highway'), { arcologies: arcs, megablocks })
  return {
    lots: { districts: namedDistricts, blocks: rawBlocks, terrain, roads, landmarks: { arcologies: arcs, megablocks }, highway: hw[0] as Road | undefined, frontage: frontageRoads, compounds: compoundPicks, parks },
    parks, sizeM, pack, nameRng, compoundNames, namedRoads, namedArcologies, namedMegablocks,
  }
}

/** the lot stage alone, on lotStageInputs(params).lots; `only` lays just those blocks (test replay) */
export const lotStage = (params: SectorParams, i: ReturnType<typeof lotStageInputs>['lots'], only?: ReadonlySet<string>) =>
  fillLots(i.districts, i.blocks, params, i.terrain, i.roads, i.landmarks, i.highway, i.frontage, i.compounds, undefined, true, only, OVERSCAN, i.parks)

export function generateSector(params: SectorParams): SectorModel {
  const { lots: input, parks, pack, nameRng, compoundNames, namedRoads, namedArcologies, namedMegablocks } = lotStageInputs(params)
  const { terrain } = input, namedDistricts = input.districts
  const { buildings, lots, blocks, megablockCores: cores, compounds, landmarks, arcologyDetails } = lotStage(params, input)
  const names = compoundNames(compounds.length)
  const compoundsOut = compounds.map((c, i) => ({ ...c, name: names[i] }))
  const landmarksOut = nameLandmarks(landmarks, pack, nameRng)
  const megablocksOut = namedMegablocks.map((m) => ({ ...m, core: cores.get(m.id) ?? m.core, footprint: cores.get(m.id) ?? [] }))
  const finalDistricts = deriveDistricts(namedDistricts, blocks)
  const pois = placePois(finalDistricts, buildings, pack, params, { arcologies: namedArcologies, megablocks: megablocksOut }, compoundsOut, landmarksOut)
  const piers = placePiers(finalDistricts, terrain, params)

  return cropToWindow({
    meta: {
      seed: params.seed,
      generatorVersion: GENERATOR_VERSION,
      params,
      sizeM: params.size * 1000,
      metroSeed: terrain.metroSeed,
    },
    terrain,
    roads: namedRoads,
    districts: finalDistricts,
    blocks,
    buildings,
    lots,
    pois,
    piers,
    arcologies: namedArcologies.map((a) => (arcologyDetails.has(a.id) ? { ...a, details: arcologyDetails.get(a.id) } : a)),
    megablocks: megablocksOut,
    compounds: compoundsOut,
    landmarks: landmarksOut,
    parks,
  }, params.size * 1000, OVERSCAN)
}
