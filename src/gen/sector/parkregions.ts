import { difference, inflateFast as inflate, intersection, strokeFast as stroke, union, type Polygon, type Ring } from '../clip'
import { bboxOf, distToPolyline, nearestOnPolyline, pointAtT, pointInRings, polylineLength, ringArea, ringCentroid, simplifyPolyline, slicePolyline, type Pt } from '../geometry'
import { HIGHWAY_WIDTH } from '../streets/join'
import { domainWarp2D, fractalNoise2D } from '../noise'
import { hashSeed, mulberry32, type Rng } from '../rng'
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
/** a corporate district's formal park (m2), and the corp share from which a sector has no other parks */
const CURATED_M2: [number, number] = [5_000, 20_000], CURATED_FROM = 0.75
/** shore strips: about this share of a river's or lake's eligible bank, in runs of RUN_M, each STRIP_HALF_M wide (6 m of it under the water keep-off, so 20-40 m of green) */
const SHORE_SHARE = 0.3, RUN_M: [number, number] = [150, 400], STRIP_HALF_M: [number, number] = [26, 46]
/** a bank of these kinds is built up or walked (quay, dock basin, promenade beach) or a drop (cliff): no strip there, nor within QUAY_KEEP_M of it */
const BUILT_BANKS = new Set(['quay', 'basin', 'beach', 'cliff'])
const QUAY_KEEP_M = 14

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
  // greenery scales the number of parks (barren 0.15 x 0.4, default 0.5 x 1, leafy 0.85 x 1.6); the city park needs 0.5
  const greenery = params.greenery ?? 0.5, mult = Math.max(0, 1 + (greenery - 0.5) * (1.2 / 0.7))
  // a corp-dominated sector gives its corporate districts curated parks only
  const dominated = params.corpDominance >= CURATED_FROM
  const zoneWeight = (z: ZoneType) => (dominated && z === 'corp' ? 0 : ZONE_WEIGHT[z] ?? 0)
  const out: ParkRegion[] = [], taken: Array<{ box: ReturnType<typeof bboxOf>; geom: ReturnType<typeof inflate> }> = []
  let draws = 0
  const rank: Record<ParkRegion['size'], number> = { pocket: 0, neighbourhood: 1, city: 2 }
  // the highway may not cross or crowd a region (dropped, not split), nor may a frontage street; a landmark's ground is kept clear
  const crowded = (r: Ring, ring: Pt[], box: ReturnType<typeof bboxOf>): boolean => {
    const closed = [...ring, ring[0]], reach = { x: box.x - HIGHWAY_KEEP_M, y: box.y - HIGHWAY_KEEP_M, w: box.w + 2 * HIGHWAY_KEEP_M, h: box.h + 2 * HIGHWAY_KEEP_M }
    return hw.some((q) => q.x >= reach.x && q.x <= reach.x + reach.w && q.y >= reach.y && q.y <= reach.y + reach.h && (pointInRings(q, [ring]) || distToPolyline(q, closed) < q.m)) || avoid.some((p) => touches(box, bboxOf(p)) && intersection([r], [toRing(p)]).length > 0)
  }

  const place = (d: District, size: ParkRegion['size'], curated?: true): boolean => {
    const [lo, hi] = curated ? CURATED_M2 : AREA_M2[size], db = bboxOf(d.poly)
    for (let attempt = 0; attempt < 12; attempt++) {
      const c = { x: db.x + rng.next() * db.w, y: db.y + rng.next() * db.h }
      if (!pointInRings(c, [d.poly]) || c.x < OVERSCAN || c.y < OVERSCAN || c.x > sizeM - OVERSCAN || c.y > sizeM - OVERSCAN || inWater(terrain, c)) continue
      const raw = blob(c, (lo + (hi - lo) * rng.next()) * Math.min(1, 0.8 + 0.4 * greenery), hashSeed(params.seed, 'park-blob', draws++), rng)
      let r = largest(intersection([toRing(raw)], [frame]))
      if (!r) continue
      const box0 = bboxOf(fromRing(r))
      for (const w of water) if (touches(box0, w.box) && r) r = largest(difference([r], w.geom))
      if (!r) continue
      const ring = fromRing(r), box = bboxOf(ring), a = Math.abs(ringArea(ring))
      if (a < 0.5 * lo || a > 1.6 * hi) continue
      if (crowded(r, ring, box)) continue
      if (taken.some((t) => touches(box, t.box) && intersection([r], t.geom).length)) continue
      out.push({ id: `PK${out.length + 1}`, ring, size, ...(curated ? { curated } : {}) })
      taken.push({ box: { x: box.x - 10, y: box.y - 10, w: box.w + 20, h: box.h + 20 }, geom: inflate(r, 10) })
      return true
    }
    return false
  }

  /** green along the banks of rivers and lakes (canals only where it joins a region); a strip meeting a region merges into it */
  function shoreStrips(): void {
    const kind = new Map(terrain.bodies.map((b) => [b.id, b.kind])), srng = mulberry32(hashSeed(params.seed, 'shore-green'))
    const bad = (terrain.shores ?? []).filter((q) => BUILT_BANKS.has(q.type) && q.line.length > 1).map((q) => ({ line: q.line, box: bboxOf(q.line) }))
    const inside = (p: Pt) => p.x > OVERSCAN && p.y > OVERSCAN && p.x < sizeM - OVERSCAN && p.y < sizeM - OVERSCAN // the margin band is only there for the edge to run on
    const zoneAt = (p: Pt) => districts.find((d) => pointInRings(p, [d.poly]))
    const bodies = new Map<string, Pt[][]>()
    for (const q of terrain.shores ?? []) if (q.line.length > 1 && !BUILT_BANKS.has(q.type) && ['river', 'lake', 'canal'].includes(kind.get(q.bodyId) ?? '')) bodies.set(q.bodyId, [...(bodies.get(q.bodyId) ?? []), q.line])
    for (const [id, lines] of bodies) {
      const lens = lines.map(polylineLength), total = lens.reduce((a, b) => a + b, 0), canal = kind.get(id) === 'canal', used: Array<[number, number, number]> = []
      let covered = 0
      for (let attempt = 0; attempt < 24 && covered < SHORE_SHARE * (0.6 + 0.8 * greenery) * total; attempt++) {
        // three candidate runs, the one in the most park-friendly district wins
        const cands = Array.from({ length: 3 }, () => {
          let u = srng.next() * total, i = 0
          while (i < lines.length - 1 && u > lens[i]) u -= lens[i++]
          const len = Math.min(lens[i], RUN_M[0] + srng.next() * (RUN_M[1] - RUN_M[0])), a = srng.next() * (lens[i] - len)
          return { i, a, b: a + len, w: zoneWeight(zoneAt(pointAtT(lines[i], (a + len / 2) / lens[i]))?.zone ?? 'industrial') }
        }).filter((c) => c.b - c.a >= 100 && c.w > 0 && inside(pointAtT(lines[c.i], (c.a + c.b) / 2 / lens[c.i])) && !used.some(([j, a, b]) => j === c.i && c.a < b && a < c.b)).sort((p, q) => q.w - p.w)
        const c = cands[0]
        if (!c) continue
        const run = slicePolyline(lines[c.i], c.a / lens[c.i], c.b / lens[c.i]), depth = STRIP_HALF_M[0] + srng.next() * (STRIP_HALF_M[1] - STRIP_HALF_M[0])
        let r: Ring | null = largest(stroke(toRing(run), depth))
        if (!r) continue
        const b0 = bboxOf(fromRing(r))
        r = largest(intersection([r], [frame]))
        for (const w of water) if (r && touches(b0, w.box)) r = largest(difference([r], w.geom))
        for (const q of bad) if (r && touches(b0, { x: q.box.x - QUAY_KEEP_M, y: q.box.y - QUAY_KEEP_M, w: q.box.w + 2 * QUAY_KEEP_M, h: q.box.h + 2 * QUAY_KEEP_M })) r = largest(difference([r], stroke(toRing(q.line), QUAY_KEEP_M)))
        if (!r || areaOf(r) < 2_000) continue
        const ring = fromRing(r), box = bboxOf(ring), cen = ringCentroid(ring)
        // the opposite bank of a narrow river is not ours: the piece must sit nearer its own bank than a built one
        if (bad.some((q) => distToPolyline(cen, q.line) < distToPolyline(cen, run)) || crowded(r, ring, box)) continue
        const hit = out.filter((o) => touches(box, bboxOf(o.ring)) && intersection([r!], [toRing(o.ring)]).length > 0)
        if (canal && !hit.length) continue
        let merged: Ring | null = r
        if (hit.length) merged = largest(union([r], ...hit.map((o) => [toRing(o.ring)] as Polygon))) ?? r
        const size = hit.reduce<ParkRegion['size']>((m, o) => (rank[o.size] > rank[m] ? o.size : m), 'neighbourhood')
        for (const o of hit) out.splice(out.indexOf(o), 1)
        out.push({ id: '', ring: fromRing(merged), size, ...(hit.some((o) => o.curated) ? { curated: true as const } : {}) })
        used.push([c.i, c.a, c.b]); covered += c.b - c.a
      }
    }
  }

  const ha = (d: District) => Math.abs(ringArea(d.poly)) / 10_000
  const weight = (d: District) => zoneWeight(d.zone)
  const ranked = districts.filter((d) => weight(d) > 0).sort((p, q) => weight(q) * ha(q) - weight(p) * ha(p))
  if (params.size >= 4 && greenery >= 0.5 && rng.chance(ARC_CHANCE)) for (const d of ranked.slice(0, 4)) if (ha(d) >= 20 && place(d, 'city')) break
  for (const d of districts) {
    const w = weight(d), a = ha(d)
    if (dominated && d.zone === 'corp' && a >= 2) for (let i = rng.chance(0.5) ? 2 : 1; i > 0; i--) place(d, 'pocket', true)
    if (!w) continue
    const nb = a >= 8 ? Math.min(Math.ceil(3 * mult), Math.floor((a / 35) * w * mult + rng.next())) : 0
    const pk = a >= 3 ? Math.min(Math.ceil(4 * mult), Math.floor((a / 14) * w * mult + rng.next())) : 0
    for (let i = 0; i < nb; i++) place(d, 'neighbourhood')
    for (let i = 0; i < pk; i++) place(d, 'pocket')
  }
  shoreStrips()
  return out.map((p, i) => ({ ...p, id: `PK${i + 1}` }))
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

const TRIM_STEP_M = 2, TRIM_KEEP_M = 7, TRIM_MIN_M = 8
/** R21's slack: a street may stand this far (m) past its half width inside a park block */
const KERB_M = 1
/**
 * Street ends poking into a park block (R21) are cut back to the block edge: from each end, every stretch deeper than TRIM_KEEP_M inside a block goes;
 * a street left under TRIM_MIN_M, or wholly inside, is dropped. Only dangling ends can lie in a block (a block is a face, no street runs through it).
 */
export function trimStreetsInParks<R extends { class: string; points: Pt[] }>(streets: R[], blocks: Pt[][]): R[] {
  if (!blocks.length) return streets
  const boxes = blocks.map((b) => ({ b, box: bboxOf(b), edge: [...b, b[0]] }))
  const deep = (p: Pt) => boxes.some(({ b, box, edge }) => p.x > box.x && p.x < box.x + box.w && p.y > box.y && p.y < box.y + box.h && pointInRings(p, [b]) && distToPolyline(p, edge) > TRIM_KEEP_M)
  return streets.flatMap((r) => {
    if (r.class !== 'street' || r.points.length < 2) return [r]
    const first = r.points[0], last = r.points[r.points.length - 1]
    if (!deep(first) && !deep(last)) return [r]
    const d: Pt[] = [r.points[0]]
    for (let i = 0; i + 1 < r.points.length; i++) {
      const a = r.points[i], c = r.points[i + 1], n = Math.max(1, Math.ceil(trig.hypot(c.x - a.x, c.y - a.y) / TRIM_STEP_M))
      for (let k = 1; k <= n; k++) d.push({ x: a.x + ((c.x - a.x) * k) / n, y: a.y + ((c.y - a.y) * k) / n })
    }
    let s = 0, e = d.length - 1
    if (deep(d[0])) while (s < e && deep(d[s])) s++
    if (deep(d[e])) while (e > s && deep(d[e])) e--
    const cut = simplifyPolyline(d.slice(Math.max(0, s - 1), Math.min(d.length, e + 2)), 0.05)
    return cut.length < 2 || polylineLength(cut) < TRIM_MIN_M ? [] : [{ ...r, points: cut }]
  })
}

/**
 * A park block where a street still lies inside it past its half width plus a metre (a face edge that sits over the street at a neck of the face) is cut back
 * from that street: the street's corridor leaves the block. Returns the blocks whole where no street is inside.
 */
export function carveParkBlocks<B extends { style: string; poly: Pt[]; footprint: Pt[] }>(blocks: B[], streets: Array<{ class: string; points: Pt[]; width: number }>): B[] {
  const ss = streets.filter((r) => r.class === 'street' && r.points.length > 1).map((r) => ({ r, box: bboxOf(r.points) }))
  return blocks.map((b) => {
    if (b.style !== 'park') return b
    const bb = bboxOf(b.footprint), edge = [...b.footprint, b.footprint[0]]
    const hit = ss.filter(({ r, box }) => box.x <= bb.x + bb.w && bb.x <= box.x + box.w && box.y <= bb.y + bb.h && bb.y <= box.y + box.h && r.points.some((p, i) => {
      const q = r.points[i + 1] ?? p, n = Math.max(1, Math.ceil(trig.hypot(q.x - p.x, q.y - p.y) / 2))
      return Array.from({ length: n }, (_, k) => ({ x: p.x + ((q.x - p.x) * k) / n, y: p.y + ((q.y - p.y) * k) / n })).some((c) => pointInRings(c, [b.footprint]) && distToPolyline(c, edge) > r.width / 2 + KERB_M)
    }))
    if (!hit.length) return b
    const rest = largest(difference([toRing(b.footprint)], ...hit.map(({ r }) => stroke(toRing(r.points), r.width / 2 + KERB_M + 0.5))))
    if (!rest) return b
    const ring = fromRing(rest)
    return { ...b, poly: ring, footprint: ring }
  })
}
