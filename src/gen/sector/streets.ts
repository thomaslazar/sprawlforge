import { pointInRings, polylineLength, simplifyPolyline, type Pt } from '../geometry'
import { hashSeed, mulberry32 } from '../rng'
import { placeLandmarks, ringRoad } from '../landmarks/place'
import { buildRoadField, radialBasis, type RoadField } from '../streets/field'
import { frontageRoads, HIGHWAY_WIDTH, traceHighway } from '../streets/highway'
import {
  MAJOR, MINOR, RoadIndex, endKey, poissonSeeds, pruneDangling, crossingSeeds, seedsAlong, traceLayer, trimStubs, type Seed,
} from '../streets/trace'
import type { Arcology, Megablock, Road, SectorParams, Terrain } from '../types'
import { bodyAt, SHORE_BANK_M } from '../hydro/clip'
import { dryStreetPieces, inWater, joinRiverStubs, truncateUnlandableRoads } from './bridges'
import { joinFreeEnds } from '../streets/join'
import { shorePromenade } from '../streets/promenade'
import { offShore } from './shoreclear'
import { dropStreetHairpins } from '../streets/cleanup'
import { distToPolyline } from '../geometry'
import { effectiveIrregularity } from './zoning'
import * as trig from '../math'

export interface TracedRoads {
  /** undefined when every window edge is sea */
  highway: Road | undefined
  arterials: Road[]
  /** arcology K roads (closed rings, open half rings); also present in `arterials` */
  ringRoads: Road[]
  arcologies: Arcology[]
  megablocks: Megablock[]
  /** one queue-grown street set (S prefix), all class 'street' */
  streets: Road[]
  /** highway frontage roads (F prefix, class street, whole highway); also present in `streets` */
  frontage: Road[]
  /** street ends the tracer deliberately left as decay cul-de-sacs (the final street prune keeps them) */
  decayEnds: Pt[]
  /** arterials the last-resort prune dropped or cut (0 when every end is anchored) */
  pruned: number
}

const SIMPLIFY_M = 1
const simplify = (r: Road): Road => ({ ...r, points: simplifyPolyline(r.points, SIMPLIFY_M) })
// streets are skipped by truncateUnlandableRoads' own contract; only arterials can be cut.
// No simplify here: traceLayer already simplified each road before smoothing it, and re-simplifying
// drops every other fillet sample, doubling the turn at the vertices left (smoothed before indexed, never after)
const finalize = (roads: Road[], terrain: Terrain, index: RoadIndex, maxStub = 40) =>
  truncateUnlandableRoads(trimStubs(roads, index, maxStub), terrain)
/** a ~1 km ring gets only 2 seeds at the 400 m arterial spacing, and some die on neighbours: 200 m keeps >= 4 spokes */
const RING_SEED_M = 200
/** a spoke that leaves its ring and snaps back onto it (both ends within 6 m, shorter than half a lap) is a hairpin: drop it; zero-length ones too */
// rings[i] pairs 1:1 with arcologies[i] (both built by arcologies.map(ringRoad)); null = no K road (boulevard / embedded)
const dropHairpins = (roads: Road[], rings: (Road | null)[], arcologies: Arcology[]) => roads.filter((r) => r.points.length > 0 && !rings.some((k, i) =>
  k && (distToPolyline(r.points[0], k.points) <= 6 && distToPolyline(r.points[r.points.length - 1], k.points) <= 6
    && polylineLength(r.points) < Math.PI * (arcologies[i].radius + 60))))
/** a street stub may end at a river/sea shore (never a lake) and only if >= 150 m long, so it reads as a street to the water */
export const streetWaterAnchor = (terrain: Terrain) => (p: Pt, stub: number) => stub >= 150 && bodyAt(terrain, p, SHORE_BANK_M)?.kind !== 'lake'
const ARTERIAL_STUB_M = 0.3 * MAJOR.separation

/** field → highway → arterials → queue-grown streets, in spec §4 order; every polyline simplified */
/** field axis closest to the seed's (highway-normal) direction: a highway seed must cross it, not run along it */
function crossingAxis(field: RoadField, s: Seed): 'major' | 'minor' {
  const m = field.sample(s.at).major
  return Math.abs(m.x * s.dir!.x + m.y * s.dir!.y) >= Math.SQRT1_2 ? 'major' : 'minor'
}

/** every seed forked off a parent road takes the axis that crosses it */
const crossing = (field: RoadField, seeds: Seed[]): Seed[] => seeds.map((x) => ({ ...x, axis: crossingAxis(field, x) }))

/** park rings the minor streets keep out of, asked for once the arterials are final (generate.ts builds the districts and regions there) */
export type ReserveParks = (highway: Road | undefined, arterials: Road[], arcologies: Arcology[], megablocks: Megablock[], frontage: Road[]) => Pt[][]

export function traceRoads(params: SectorParams, terrain: Terrain, sizeM: number, reserveParks?: ReserveParks): TracedRoads {
  const baseField = buildRoadField(params, terrain, sizeM)
  const irregularityAt = effectiveIrregularity(params)
  const traced = traceHighway(params, terrain, sizeM).road
  const highway = traced.points.length > 0 ? traced : undefined

  const { arcologies, megablocks } = placeLandmarks(params, terrain, sizeM, traced.points.length > 0 ? traced : undefined, baseField)
  // arterials and streets bend toward each arcology, outside its ring road
  const field = arcologies.length
    ? buildRoadField(params, terrain, sizeM, arcologies.filter((a) => a.access === 'ring' || a.access === 'half').map((a) => radialBasis(a.center, a.radius + 60, 800)))
    : baseField
  const ringsOrNull = arcologies.map(ringRoad)
  const ringRoads = ringsOrNull.filter((r): r is Road => r !== null)
  // spokes are seeded first (nothing later can kill them), each heading straight out from its arcology;
  // a half ring is open, so its two ends are seeded too (seedsAlong skips them)
  const spokeSeeds = arcologies.flatMap((a, i) => {
    const ring = ringsOrNull[i]
    if (!ring) {
      // boulevard: one seed beside the plaza, heading tangentially; embedded: nothing
      if (a.access !== 'boulevard') return []
      const t = a.angle + (a.side ?? 0), r = a.radius + 60
      return crossing(field, [{ at: { x: a.center.x + r * trig.cos(t), y: a.center.y + r * trig.sin(t) }, dir: { x: -trig.sin(t), y: trig.cos(t) } }])
    }
    const ends = a.access === 'half' ? [{ at: ring.points[0] }, { at: ring.points.at(-1)! }] : []
    return [...ends, ...seedsAlong(ring.points, RING_SEED_M, false)].map((x) => {
      const dx = x.at.x - a.center.x, dy = x.at.y - a.center.y, len = trig.hypot(dx, dy) || 1
      // major axis: the radial basis is the field's major there; sampled ON the ring (d ~ R) its weight is 0 and `crossing` would pick the grid's axis
      return { ...x, dir: { x: dx / len, y: dy / len }, axis: 'major' as const, oneWay: true }
    })
  })
  // ponytail: a square ring's inner corners lie outside its octagonal plaza, so the whole ring (shrunk 5 %, so spokes can start on it) is the obstacle there
  const plazas = arcologies.map((a, i) => (a.ringShape === 'square' && a.access === 'ring'
    ? ringsOrNull[i]!.points.map((p) => ({ x: a.center.x + 0.95 * (p.x - a.center.x), y: a.center.y + 0.95 * (p.y - a.center.y) })) : a.plaza))
  const cores = megablocks.map((k) => k.core)

  const frontage = highway ? frontageRoads(highway, terrain, sizeM, [...plazas, ...cores], params.seed) : []
  let index = new RoadIndex(200)
  if (highway) index.add(highway.id, highway.points, 'highway')
  ringRoads.forEach((r) => index.add(r.id, r.points, r.class))

  const arterialRng = mulberry32(hashSeed(params.seed, 'arterials'))
  const MAJOR_OPTS = { ...MAJOR, obstacles: plazas }
  const arterialsRaw = traceLayer(
    field, 'major',
    [
      ...spokeSeeds,
      ...(highway ? crossing(field, seedsAlong(highway.points, 400, false)) : []),
      ...crossingSeeds(terrain, arterialRng, sizeM),
      ...poissonSeeds(sizeM, 400, arterialRng, (p: Pt) => !inWater(terrain, p) && !pointInRings(p, plazas)),
    ],
    terrain, sizeM, index, MAJOR_OPTS, arterialRng, irregularityAt, 'A', 'arterial',
  )
  // cross arterials on the minor axis, seeded from the major-axis ones — without
  // this pass a flat inland grid gets only parallel arterials that never meet
  // (they stop on rule 4 instead of snapping onto a crossing road)
  const crossRaw = traceLayer(
    field, 'minor', finalize(arterialsRaw, terrain, index, ARTERIAL_STUB_M).flatMap((a) => crossing(field, seedsAlong(a.points, 400, true, (p) => !!highway && distToPolyline(p, highway.points) < HIGHWAY_WIDTH / 2))), // no seed inside the highway strip: its road would start there
    terrain, sizeM, index, MAJOR_OPTS, mulberry32(hashSeed(params.seed, 'arterials-2')), irregularityAt, 'B', 'arterial',
  )
  // truncate before seeding so S/L seeds come from the final arterials
  const indexOf = (rs: Road[]) => {
    const idx = new RoadIndex(200)
    if (highway) idx.add(highway.id, highway.points, 'highway')
    frontage.forEach((r) => idx.add(r.id, r.points, r.class))
    rs.forEach((r) => idx.add(r.id, r.points, r.class))
    return idx
  }
  let arterials = [...ringRoads, ...dropHairpins(finalize([...arterialsRaw, ...crossRaw], terrain, index, ARTERIAL_STUB_M), ringsOrNull, arcologies)]
  // stubs facing each other across the river become one road (bridged later by markWetSpans)
  arterials = joinRiverStubs(arterials, terrain, sizeM, indexOf(arterials))
  ;({ roads: arterials } = joinFreeEnds(arterials, terrain, sizeM, indexOf(arterials), plazas, MAJOR.separation))
  // prune, never invent: an arterial ends on an arterial / water / the edge / the highway (a T end, §6.1), or the tail is cut
  const beforePrune = arterials
  arterials = pruneDangling(arterials, indexOf(arterials), terrain, sizeM, {
    accept: (c) => c === 'arterial', minLength: 300,
    anchorEnd: (p) => !!highway && distToPolyline(p, highway.points) <= 1,
  })
  // coast roads carried on (user 2026-12-08): a coast road bending into a junction runs on along the shore to the next one; after the prune so the
  // roads it joins are final, and a short pass after it for an end that sat on a cut-away bend
  const promenaded = shorePromenade(arterials, terrain, sizeM, [...(highway ? [highway.points] : []), ...frontage.map((r) => r.points)])
  if (promenaded !== arterials) arterials = pruneDangling(promenaded, indexOf(promenaded), terrain, sizeM, { accept: (c) => c === 'arterial', minLength: 0, anchorEnd: (p) => !!highway && distToPolyline(p, highway.points) <= 1 })
  const pruned = beforePrune.length - arterials.length + arterials.filter((r) => { const b = beforePrune.find((x) => x.id === r.id); return b && b.points !== r.points }).length
  // an arterial running along a shore keeps its flank off the shore symbol: moved inland here, before streets are traced onto it
  arterials = offShore(arterials, terrain, [...(highway ? [highway.points] : []), ...frontage.map((r) => r.points)], sizeM)
  index = indexOf(arterials)
  const decayEnds: Pt[] = []
  const parkRings = reserveParks?.(highway && simplify(highway), arterials, arcologies, megablocks, frontage) ?? []
  // FIFO seed queue: arterial seeds first, then every kept street seeds its own
  // children (crossing it), so the fabric grows outward until nothing is left
  // a ring road seeds streets outward only (one way, radial; not through `crossing`, which would pick the grid's axis): a both-sides seed
  // inside the ring grows a hook into the band between ring and plaza
  const queue = arterials.flatMap((a) => {
    const i = ringsOrNull.findIndex((r) => r?.id === a.id)
    if (i < 0) return crossing(field, seedsAlong(a.points, 100, true, undefined, { size: sizeM, m: 400 }))
    const c = arcologies[i].center
    return seedsAlong(a.points, 100, false).map((x) => {
      const dx = x.at.x - c.x, dy = x.at.y - c.y, len = trig.hypot(dx, dy) || 1
      return { ...x, dir: { x: dx / len, y: dy / len }, axis: 'major' as const, oneWay: true }
    })
  })
  const raw = traceLayer(
    field, 'minor', queue, terrain, sizeM, index, { ...MINOR, obstacles: [...plazas, ...cores, ...parkRings] }, mulberry32(hashSeed(params.seed, 'streets')), irregularityAt, 'S', 'street', decayEnds,
    (r) => crossing(field, seedsAlong(r.points, 100, true)),
  )
  const streets = dryStreetPieces(finalize(raw, terrain, index), terrain)
  // streets may keep genuine decay cul-de-sacs; every other dangling end is pruned (the highway never anchors a street)
  const all = indexOf([...arterials, ...streets])
  const prunedStreets = pruneDangling(streets, all, terrain, sizeM, { accept: (c) => c !== 'highway', interiorOnly: true, minLength: 60, keep: new Set(decayEnds.filter((p) => !frontage.some((f) => distToPolyline(p, f.points) < 60)).map(endKey)), // a decay end beside a frontage road is a dangle (T14)
    waterAnchor: streetWaterAnchor(terrain),
  })
  const keptStreets = dropStreetHairpins(prunedStreets, all)
  return {
    highway: highway && simplify(highway),
    arterials,
    ringRoads,
    arcologies,
    megablocks,
    streets: [...keptStreets, ...frontage],
    frontage,
    decayEnds,
    pruned,
  }
}
