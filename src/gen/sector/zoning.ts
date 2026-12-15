import type { Pt } from '../geometry'
import { bboxOf, pointInRings, ringCentroid, ringsContainsFn } from '../geometry'
import { irregularityField } from '../streets/irregularity'
import { shoreNear } from '../hydro/clip'
import { insideMeander } from '../hydro/reaches'
import type { ShoreType, WaterBody } from '../hydro/types'
import { hashSeed, mulberry32 } from '../rng'
import type { District, LandmarkFlags, SectorParams, Terrain, ZoneType } from '../types'

const SHORE_DIST = 150

/** per-zone irregularity base — overlapping means any zone can land anywhere */
export const ZONE_IRREGULARITY: Record<ZoneType, number> = {
  corp: 0.15, industrial: 0.25, residential: 0.35,
  entertainment: 0.45, docks: 0.55, slum: 0.75,
}

const clamp = (lo: number, hi: number, v: number) => Math.max(lo, Math.min(hi, v))

/**
 * One irregularity field per sector, shifted by the tag bias: arterials
 * (roads.ts), zoning (below) and streets (roads.ts) all sample this exact
 * function so organic/planned regions read as coherent through-lines across
 * the whole road hierarchy instead of each layer rolling its own look.
 */
export function effectiveIrregularity(params: SectorParams): (p: Pt) => number {
  const field = irregularityField(hashSeed(params.seed, 'irregularity-field'))
  const bias = (params.irregularity - 0.5) * 0.6
  return (p: Pt) => clamp(0.05, 0.95, field(p) + bias)
}

// per terrain: the water rings as points (isShore runs per district vertex and edge midpoint)
const waterCache = new WeakMap<Terrain, Array<(p: Pt) => boolean>>()
/** per water polygon a y-bucketed point test (the shores run to thousands of vertices) */
function waterPolys(terrain: Terrain) {
  let w = waterCache.get(terrain)
  if (!w) { w = terrain.water.map((poly) => ringsContainsFn(poly)); waterCache.set(terrain, w) }
  return w
}

/** the water a district touches: the kind of the body and the type of its shore */
export type ShoreInfo = { kind: WaterBody['kind']; type: ShoreType }

/** the nearest typed shore to the polygon (its vertices and edge midpoints) within SHORE_DIST, or from inside the water; null when dry */
export function isShore(poly: Pt[], terrain: Terrain): ShoreInfo | null {
  const points: Pt[] = [...poly]
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length]
    points.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
  }
  const polys = waterPolys(terrain)
  let best: { dist: number; info: ShoreInfo } | null = null
  for (const p of points) {
    const near = shoreNear(terrain, p, polys.some((inside) => inside(p)) ? Infinity : SHORE_DIST)
    if (near && (!best || near.dist < best.dist)) best = { dist: near.dist, info: { kind: near.kind, type: near.shore.type } }
  }
  return best?.info ?? null
}

/**
 * irr: the district's effective irregularity; planned (< 0.4) favours corp, organic (>= 0.6) favours slum and residential; planned also industrial.
 * shore: docks only on a sea, estuary or basin quay or basin edge; a lakeshore leans to residential (the greenest zone: its lots are parks) and corp;
 * a marsh shore keeps the built zones down (open ground). character: the metro field at the district centroid (0 green .. 1 corp) tilts a shore district.
 * meander: the district lies inside a tight meander, which leans to green.
 */
export function zoneWeights(params: SectorParams, shore: ShoreInfo | null, irr: number, character = 0.5, meander = false): Record<ZoneType, number> {
  const c = params.corpDominance
  const w: Record<ZoneType, number> = {
    corp: (0.5 + 3 * c) * (irr < 0.4 ? 2 : 1),
    residential: (3 - 1.5 * c) * (irr >= 0.6 ? 1.5 : 1),
    slum: (2.5 - 2 * c) * (irr >= 0.6 ? 2 : 1),
    industrial: 1.5 * (irr < 0.4 ? 1.5 : 1),
    entertainment: 1,
    docks: 0,
  }
  if (shore) {
    if ((shore.kind === 'sea' || shore.kind === 'estuary' || shore.kind === 'basin') && (shore.type === 'quay' || shore.type === 'basin')) w.docks = 1.5 * (0.5 + character)
    w.corp *= 0.5 + character; w.industrial *= 0.5 + character; w.residential *= 1.5 - character
    if (shore.kind === 'lake') { w.residential *= 1.5; w.corp *= 1.5; w.industrial *= 0.5; w.slum *= 0.7 }
    if (shore.type === 'marsh') { w.corp *= 0.4; w.industrial *= 0.4; w.entertainment *= 0.4 }
  }
  if (meander) { w.residential *= 2; w.corp *= 0.5; w.industrial *= 0.3 }
  return w
}

export function assignZones(districtPolys: Pt[][], params: SectorParams, terrain: Terrain,
  forced: Array<{ at: Pt; zone: ZoneType; flag: LandmarkFlags }> = [],
): District[] {
  const rng = mulberry32(hashSeed(params.seed, 'zones'))
  const effective = effectiveIrregularity(params)
  const withBounds = districtPolys.map((poly) => ({ poly, bounds: bboxOf(poly) }))
  const sorted = withBounds.sort((a, b) => a.bounds.y - b.bounds.y || a.bounds.x - b.bounds.x)
  return sorted.map(({ poly, bounds }, i) => {
    const shore = isShore(poly, terrain), at = ringCentroid(poly)
    const eff = effective(at)
    const weights = Object.entries(zoneWeights(params, shore, eff, terrain.characterAt?.(at), insideMeander(terrain, at))) as Array<[ZoneType, number]>
    const drawn = rng.weighted(weights) // always drawn so unforced districts keep their sequence
    const hits = forced.filter((f) => pointInRings(f.at, [poly]))
    const zone = hits.length ? hits[hits.length - 1].zone : drawn
    // field-primary: spatial coherence (effective field at the district's
    // centroid) dominates, zone base is a secondary bias, jitter only breaks
    // ties — floor > 0 so no district is a perfect grid (spec §4.3)
    const irregularity = clamp(
      0.05, 0.95,
      eff * 0.7 + ZONE_IRREGULARITY[zone] * 0.3 + (rng.next() - 0.5) * 0.1,
    )
    return {
      id: `D${String(i + 1).padStart(2, '0')}`,
      zone, name: '', bounds, poly, shore: shore !== null, irregularity,
      labelAt: { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 },
      flags: Object.assign({}, ...hits.map((f) => f.flag)),
    }
  })
}
