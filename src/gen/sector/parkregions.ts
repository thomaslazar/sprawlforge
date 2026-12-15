import { difference, inflate, intersection, stroke, union, type Ring } from '../clip'
import { bboxOf, distToPolyline, nearestOnPolyline, pointAtT, pointInRings, ringArea, ringCentroid, type Pt } from '../geometry'
import { HIGHWAY_WIDTH } from '../streets/join'
import { domainWarp2D, fractalNoise2D } from '../noise'
import { hashSeed, type Rng } from '../rng'
import type { District, ParkRegion, Road, SectorParams, Terrain, ZoneType } from '../types'
import * as trig from '../math'
import { inWater } from './bridges'
import { OVERSCAN } from './overscan'

export type { ParkRegion }

/** region area range per size (m2) */
const AREA_M2: Record<ParkRegion['size'], [number, number]> = { pocket: [3_000, 10_000], neighbourhood: [20_000, 80_000], city: [150_000, 600_000] }
/** a region keeps this far off the highway centre line (m): the frontage street and its sidewalk run at half the deck width + 16, so a bare 20 m would put them inside the park */
const HIGHWAY_KEEP_M = HIGHWAY_WIDTH / 2 + 16 + 12
const WATER_KEEP_M = 6
/** a region keeps this far off a frontage street's centre line: half its width, the sidewalk and some room (m) */
const FRONTAGE_KEEP_M = 18
/** residential districts favoured, industrial avoided */
const ZONE_WEIGHT: Record<ZoneType, number> = { residential: 1, entertainment: 0.8, slum: 0.6, corp: 0.35, industrial: 0, docks: 0 }
/** a cut part under this (m2), or thinner than SLIVER_WIDTH_M, is no block of its own */
const SLIVER_M2 = 400, SLIVER_WIDTH_M = 6
const ARC_CHANCE = 0.4

const toRing = (p: Pt[]): Ring => p.map((q) => [q.x, q.y])
const fromRing = (r: Ring): Pt[] => r.slice(0, -1).map(([x, y]) => ({ x, y }))
const areaOf = (r: Ring) => Math.abs(ringArea(fromRing(r)))
const largest = (mp: ReturnType<typeof union>) => mp.reduce<Ring | null>((m, pg) => (!m || areaOf(pg[0]) > areaOf(m) ? pg[0] : m), null)
const touches = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) => a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h

/** a rough circle of 16-32 points, radius and shape moved by value noise, stretched and then domain-warped: never a rectangle or an ellipse */
function blob(c: Pt, areaM2: number, seed: number, rng: Rng): Pt[] {
  const R = Math.sqrt(areaM2 / Math.PI), n = rng.int(16, 32)
  const stretch = 1 + 0.5 * rng.next(), turn = rng.next() * Math.PI, ox = rng.next() * 50, oy = rng.next() * 50
  const noise = fractalNoise2D(hashSeed(seed, 'radius'), 3), warp = domainWarp2D(hashSeed(seed, 'warp'), 0.3 * R, R)
  return Array.from({ length: n }, (_, k) => {
    const a = (2 * Math.PI * k) / n, ux = trig.cos(a), uy = trig.sin(a)
    const r = R * (0.6 + 0.8 * noise(ux * 1.6 + ox, uy * 1.6 + oy)), x = r * stretch * ux, y = (r / stretch) * uy
    return warp(c.x + x * trig.cos(turn) - y * trig.sin(turn), c.y + x * trig.sin(turn) + y * trig.cos(turn))
  })
}

/**
 * District parks, reserved before the minor streets are traced: noise-warped blobs, clipped to the frame and kept off the water and the highway, none
 * overlapping another. An arterial may cross a region (it is cut into parts by the faces); the highway may not, so a region within HIGHWAY_KEEP_M of it is dropped.
 * Pocket parks (0.3-1 ha) per small district, neighbourhood parks (2-8 ha) per larger one, at most one city park (15-60 ha) on about 40 % of 4 and 6 km maps.
 */
export function parkRegions(params: SectorParams, terrain: Terrain, districts: District[], _arterials: Road[], rng: Rng, highway?: Road, avoid: Pt[][] = [], frontage: Road[] = []): ParkRegion[] {
  const sizeM = params.size * 1000 + 2 * OVERSCAN
  const frame: Ring = [[0, 0], [sizeM, 0], [sizeM, sizeM], [0, sizeM]]
  const water = terrain.water.filter((p) => p[0]?.length > 2).map((p) => ({ box: bboxOf(p[0].map(([x, y]) => ({ x, y }))), geom: inflate(p[0], WATER_KEEP_M) }))
  // the highway and its frontage streets, sampled every 15 m, each with the margin a region keeps from it
  const hw: Array<Pt & { m: number }> = []
  for (const [road, m] of [...(highway ? [[highway, HIGHWAY_KEEP_M] as const] : []), ...frontage.map((f) => [f, FRONTAGE_KEEP_M] as const)])
    for (let i = 0; i < road.points.length - 1; i++) {
      const a = road.points[i], b = road.points[i + 1], l = trig.hypot(b.x - a.x, b.y - a.y), k = Math.max(1, Math.ceil(l / 15))
      for (let j = 0; j < k; j++) hw.push({ x: a.x + ((b.x - a.x) * j) / k, y: a.y + ((b.y - a.y) * j) / k, m })
    }
  const out: ParkRegion[] = [], taken: Array<{ box: ReturnType<typeof bboxOf>; geom: ReturnType<typeof inflate> }> = []
  let draws = 0

  const place = (d: District, size: ParkRegion['size']): boolean => {
    const [lo, hi] = AREA_M2[size], db = bboxOf(d.poly)
    for (let attempt = 0; attempt < 12; attempt++) {
      const c = { x: db.x + rng.next() * db.w, y: db.y + rng.next() * db.h }
      if (!pointInRings(c, [d.poly]) || c.x < OVERSCAN || c.y < OVERSCAN || c.x > sizeM - OVERSCAN || c.y > sizeM - OVERSCAN || inWater(terrain, c)) continue
      const raw = blob(c, lo + (hi - lo) * rng.next(), hashSeed(params.seed, 'park-blob', draws++), rng)
      let r = largest(intersection([toRing(raw)], [frame]))
      if (!r) continue
      const box0 = bboxOf(fromRing(r))
      for (const w of water) if (touches(box0, w.box) && r) r = largest(difference([r], w.geom))
      if (!r) continue
      const ring = fromRing(r), box = bboxOf(ring), a = Math.abs(ringArea(ring))
      if (a < 0.5 * lo || a > 1.6 * hi) continue
      const closed = [...ring, ring[0]], reach = { x: box.x - HIGHWAY_KEEP_M, y: box.y - HIGHWAY_KEEP_M, w: box.w + 2 * HIGHWAY_KEEP_M, h: box.h + 2 * HIGHWAY_KEEP_M }
      // the highway may not cross or crowd a region (dropped, not split), nor may a frontage street
      if (hw.some((s) => s.x >= reach.x && s.x <= reach.x + reach.w && s.y >= reach.y && s.y <= reach.y + reach.h && (pointInRings(s, [ring]) || distToPolyline(s, closed) < s.m))) continue
      if (avoid.some((p) => touches(box, bboxOf(p)) && intersection([r], [toRing(p)]).length)) continue
      if (taken.some((t) => touches(box, t.box) && intersection([r], t.geom).length)) continue
      out.push({ id: `PK${out.length + 1}`, ring, size })
      taken.push({ box: { x: box.x - 10, y: box.y - 10, w: box.w + 20, h: box.h + 20 }, geom: inflate(r, 10) })
      return true
    }
    return false
  }

  const weight = (d: District) => ZONE_WEIGHT[d.zone] ?? 0
  const ha = (d: District) => Math.abs(ringArea(d.poly)) / 10_000
  const ranked = districts.filter((d) => weight(d) > 0).sort((p, q) => weight(q) * ha(q) - weight(p) * ha(p))
  if (params.size >= 4 && rng.chance(ARC_CHANCE)) for (const d of ranked.slice(0, 4)) if (ha(d) >= 20 && place(d, 'city')) break
  for (const d of districts) {
    const w = weight(d), a = ha(d)
    if (!w) continue
    const nb = a >= 8 ? Math.min(3, Math.floor((a / 35) * w + rng.next())) : 0
    const pk = a >= 3 ? Math.min(4, Math.floor((a / 14) * w + rng.next())) : 0
    for (let i = 0; i < nb; i++) place(d, 'neighbourhood')
    for (let i = 0; i < pk; i++) place(d, 'pocket')
  }
  return out
}

/**
 * Cut every face a region overlaps into park parts (`park: true`) and remainder parts. Remainder slivers (under SLIVER_M2 or thinner than SLIVER_WIDTH_M)
 * join the park; a face whose park would leave the remainder a hole (a region wholly inside it) gets a slit to its ring, so the remainder stays one ring.
 * A face `skip` names (a landmark ground) is left whole. Both outlines of a part are its ring.
 */
export function cutFacesByParks<F extends { poly: Pt[]; footprint: Pt[] }>(faces: F[], parks: ParkRegion[], skip: (f: F) => boolean): Array<F & { park?: true }> {
  if (!parks.length) return faces
  const regions = parks.map((p) => ({ box: bboxOf(p.ring), r: toRing(p.ring) }))
  const sliver = (r: Ring) => { const p = fromRing(r), per = p.reduce((s, q, i) => s + trig.hypot(p[(i + 1) % p.length].x - q.x, p[(i + 1) % p.length].y - q.y), 0); return areaOf(r) < SLIVER_M2 || (2 * areaOf(r)) / per < SLIVER_WIDTH_M }
  const part = (f: F, r: Ring, park: boolean): F & { park?: true } => { const ring = fromRing(r); return { ...f, poly: ring, footprint: ring, ...(park ? { park: true as const } : {}) } }
  return faces.flatMap((f) => {
    const fb = bboxOf(f.footprint), near = regions.filter((g) => touches(fb, g.box))
    if (!near.length || skip(f)) return [f]
    const F: Ring = [...toRing(f.footprint), [f.footprint[0].x, f.footprint[0].y]]
    let park = intersection([F], ...near.map((g) => [g.r])).filter((pg) => !sliver(pg[0]))
    if (!park.length) return [f]
    // ext: the park, plus slits poking out past the ring (a slit ending exactly on it would leave a hole touching the outer ring) and filled holes. Each pass
    // derives the remainder (slivers join the park), then repairs what it finds: a remainder with a hole gets a slit to the ring, a park with a hole (a pinched-off
    // wedge of remainder) is filled
    let ext: ReturnType<typeof union> = park
    const closed = [...f.footprint, f.footprint[0]]
    for (let pass = 0; pass < 4; pass++) {
      const keep = difference([F], ext).filter((pg) => !sliver(pg[0]))
      if (!keep.length) return [part(f, F, true)]
      park = difference([F], ...keep)
      const slits = keep.flatMap((pg) => pg.slice(1)).map((h) => {
        const c = ringCentroid(fromRing(h)), q = pointAtT(closed, nearestOnPolyline(c, closed).t01)
        return stroke([[c.x, c.y], [q.x, q.y]], 8)
      })
      const filled = park.filter((pg) => pg.length > 1).map((pg) => [pg[0]])
      if (!slits.length && !filled.length) return [...park.map((pg) => part(f, pg[0], true)), ...keep.map((pg) => part(f, pg[0], false))]
      ext = union(ext, ...slits, ...filled)
    }
    return [f] // shortcut: a hole or wedge the repairs missed leaves the face uncut, region unused there
  })
}
