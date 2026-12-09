import { pointInRings, ringArea, ringCentroid, type Pt } from '../geometry'
import { distToPolyline } from '../geometry'
import type { Rng } from '../rng'
import type { Block, District, LandmarkKind, ZoneType } from '../types'
import type { DensityClass } from './shapes'
import { parkCount } from './parks'
import { difference } from '../clip'
import { boxRing, holds, subBox, type FitBox } from './fitbox'
import { SETBACK, type Side } from './setback'
import { LANDMARK_DEFS, type LandmarkZone } from './landmark-table'
import * as trig from '../math'

/** R40: landmarks per sector by size */
// sizes are 2, 4 and 6 km plus the overscan, so the cut sits between them
export const slotsFor = (sizeM: number): number => (sizeM <= 3000 ? 1 : sizeM <= 5000 ? 2 : 3)

const ZONES: Record<Exclude<LandmarkZone, 'centre' | 'any'>, ZoneType[]> = {
  residential: ['residential'], mixed: ['slum', 'entertainment'], commerce: ['entertainment'], corp: ['corp'], industrial: ['industrial', 'docks'], fringe: ['slum', 'residential'],
}
/** R41: does a block of district zone `zone` at `at` belong to landmark zone `z` */
export function zoneHit(z: LandmarkZone, zone: ZoneType, at: Pt, sizeM: number): boolean {
  if (z === 'any') return true
  if (z === 'centre') return trig.hypot(at.x - sizeM / 2, at.y - sizeM / 2) <= 0.15 * sizeM
  return ZONES[z].includes(zone)
}

export interface Site { kind: LandmarkKind; block: Block; ground: FitBox; pieces: Pt[][] }

/** the ground (gw along the fit box's front, gd inward) centred in the box, else turned 90 degrees (its x axis inward) and centred; null when neither holds */
export function groundIn(box: FitBox, gw: number, gd: number): FitBox | null {
  if (box.w >= gw && box.d >= gd) return subBox(box, (box.w - gw) / 2, (box.d - gd) / 2, gw, gd)
  if (box.w >= gd && box.d >= gw) {
    const o = subBox(box, (box.w - gd) / 2 + gd, (box.d - gw) / 2, 0, 0).origin
    return { origin: o, angle: box.angle + Math.PI / 2, w: gw, d: gd }
  }
  return null
}

const MIN_APART = 300
const REST_MIN_M2 = 4400
/** R55: F24 centroids at least this far apart; a street side has setback >= STREET_MIN */
const F24_APART = 400, STREET_MIN = 7
const centroid = (b: Block) => ringCentroid(b.footprint)

/**
 * R40/R41: per slot a kind not yet used (weighted by rarity) among those with an eligible block, then the eligible block nearest the
 * area-weighted centroid of all blocks hitting the kind's zones. Eligible: not excluded, in a zone of the kind, centroid 300 m from
 * `centres` and from earlier grounds, `fit` (the block's buildable pieces, the main one first, and its fit box) holds the ground.
 */
export function pickLandmarks(blocks: Block[], districts: District[], sizeM: number, kinds: LandmarkKind[], rng: Rng, o: { excluded: (b: Block) => boolean; centres: Pt[]; fit: (b: Block) => { pieces: Pt[][]; box: FitBox } | null }): Site[] {
  const zoneOf = new Map(districts.map((d) => [d.id, d.zone]))
  const fits = new Map<string, ReturnType<typeof o.fit>>()
  const fitOf = (b: Block) => { if (!fits.has(b.id)) fits.set(b.id, o.fit(b)); return fits.get(b.id)! }
  const sites: Site[] = [], used = new Set<LandmarkKind>()
  const apart = (p: Pt, others: Pt[]) => others.every((q) => trig.hypot(p.x - q.x, p.y - q.y) >= MIN_APART)
  for (let slot = 0; slot < slotsFor(sizeM); slot++) {
    const centres = [...o.centres, ...sites.map((s) => subBox(s.ground, s.ground.w / 2, s.ground.d / 2, 0, 0).origin)]
    const options: Array<[Site, number]> = []
    for (const kind of kinds) {
      const def = LANDMARK_DEFS[kind]
      if (used.has(kind) || !def.zones.length) continue
      const [gw, gd] = def.ground, hit = (b: Block) => zoneOf.has(b.districtId) && def.zones.some((z) => zoneHit(z, zoneOf.get(b.districtId)!, centroid(b), sizeM))
      const inZone = blocks.filter(hit)
      if (!inZone.length) continue
      const w = inZone.map((b) => Math.abs(ringArea(b.footprint))), t = w.reduce((s, v) => s + v, 0)
      const c = { x: inZone.reduce((s, b, i) => s + w[i] * centroid(b).x, 0) / t, y: inZone.reduce((s, b, i) => s + w[i] * centroid(b).y, 0) / t }
      let best: Site | null = null, bd = Infinity
      for (const b of inZone) {
        if (o.excluded(b) || !apart(centroid(b), centres)) continue
        const f = fitOf(b), g = f && holds(f.box, gw, gd) ? groundIn(f.box, gw, gd) : null
        const dd = trig.hypot(centroid(b).x - c.x, centroid(b).y - c.y)
        if (f && g && dd < bd) { best = { kind, block: b, ground: g, pieces: f.pieces }; bd = dd }
      }
      if (best) options.push([best, def.rarity])
    }
    if (!options.length) break
    const site = rng.weighted(options)
    sites.push(site); used.add(site.kind)
  }
  return sites
}

/** R55: supermarkets per district by area in ha */
export const supermarketCount = (ha: number): number => (ha >= 60 ? 2 : ha >= 15 ? 1 : 0)

/** `fit` = the block's buildable pieces (main first), the main piece's fit box and sides; null = water-only or no piece; `claimed` = blocks earlier picks own */
export interface LocalOpts {
  excluded: (b: Block) => boolean
  claimed: Set<string>
  fit: (b: Block) => { pieces: Pt[][]; box: FitBox; sides: Side[] } | null
  sizeM: number
}

const ring = (p: Pt[]) => p.map((q) => [q.x, q.y] as [number, number])
/** R55 / F24: the ground (gw along the side's chord, gd inward), its front on the chord and centred on it, else flush with either end; null when it leaves the piece by more than 1 m2 */
export function frontGround(piece: Pt[], side: Side, gw: number, gd: number): FitBox | null {
  const [a, b] = side.chord, l = trig.hypot(b.x - a.x, b.y - a.y)
  if (l < 1e-9) return null
  // the piece's left is inward when it winds counter-clockwise; the box's y runs left of its x
  const flip = ringArea(piece) < 0, u = { x: ((flip ? -1 : 1) * (b.x - a.x)) / l, y: ((flip ? -1 : 1) * (b.y - a.y)) / l }, from = flip ? b : a
  const outside = (g: FitBox) => difference([ring(boxRing(g))], [ring(piece)]).reduce((t, pg) => t + Math.abs(ringArea(pg[0].slice(0, -1).map(([x, y]) => ({ x, y })))), 0)
  for (const x of [(l - gw) / 2, 0, l - gw]) {
    const g: FitBox = { origin: { x: from.x + u.x * x, y: from.y + u.y * x }, angle: trig.atan2(u.y, u.x), w: gw, d: gd }
    if (outside(g) <= 1 && boxRing(g).every((q) => pointInRings(q, [piece]) || distToPolyline(q, [...piece, piece[0]]) <= 0.05)) return g // and every corner on the piece (T4's 0.05 m)
  }
  return null
}

const areaCentroid = (bs: Block[]): Pt => {
  const w = bs.map((b) => Math.abs(ringArea(b.footprint))), t = w.reduce((s, v) => s + v, 0)
  return { x: bs.reduce((s, b, i) => s + w[i] * centroid(b).x, 0) / t, y: bs.reduce((s, b, i) => s + w[i] * centroid(b).y, 0) / t }
}
const gap = (p: Pt, q: Pt) => trig.hypot(p.x - q.x, p.y - q.y)

/** R56: the eligible residential or slum block nearest those zones' area-weighted centroid, 300 m clear of `centres` (R40 grounds, arcology centres); the ground 140 x 120 centred as R42 */
export function pickClinic(blocks: Block[], districts: District[], centres: Pt[], o: LocalOpts): Site | null {
  const zoneOf = new Map(districts.map((d) => [d.id, d.zone]))
  const inZone = blocks.filter((b) => ['residential', 'slum'].includes(zoneOf.get(b.districtId) as ZoneType))
  if (!inZone.length) return null
  const c = areaCentroid(inZone), [gw, gd] = LANDMARK_DEFS.clinic.ground
  let best: Site | null = null, bd = Infinity
  for (const b of inZone) {
    const dd = gap(centroid(b), c)
    if (dd >= bd || o.claimed.has(b.id) || o.excluded(b) || centres.some((q) => gap(centroid(b), q) < MIN_APART)) continue
    const f = o.fit(b), g = f && holds(f.box, gw, gd) ? groundIn(f.box, gw, gd) : null
    if (f && g) { best = { kind: 'clinic', block: b, ground: g, pieces: f.pieces }; bd = dd }
  }
  if (best) o.claimed.add(best.block.id)
  return best
}

/**
 * R55: per district of residential, slum or entertainment zone its supermarketCount blocks, nearest the district's block centroid first,
 * 400 m from every earlier F24; arterial sides (setback 12) when any eligible block of the district has one with a ground, else sides of setback 7 or more.
 */
export function pickSupermarkets(blocks: Block[], districts: District[], o: LocalOpts): Site[] {
  const [gw, gd] = LANDMARK_DEFS.supermarket.ground, sites: Site[] = []
  for (const d of districts) {
    if (!['residential', 'slum', 'entertainment'].includes(d.zone)) continue
    const n = supermarketCount(Math.abs(ringArea(d.poly)) / 10000), mine = blocks.filter((b) => b.districtId === d.id)
    if (!n || !mine.length) continue
    const c = areaCentroid(mine)
    const cands = mine.filter((b) => !o.claimed.has(b.id) && !o.excluded(b)).sort((p, q) => gap(centroid(p), c) - gap(centroid(q), c)).flatMap((b) => {
      const f = o.fit(b)
      if (!f || !holds(f.box, gw, gd)) return []
      // the block rest keeps its fabric (Task 15c): under ~4400 m2 it holds no building (P1 B6211: 4109 m2 left nothing, 4589 m2 left one; v19)
      if (Math.abs(ringArea(b.footprint)) - gw * gd < REST_MIN_M2) return []
      const sides = [...f.sides].filter((s) => s.setback >= STREET_MIN).sort((p, q) => gap(...q.chord) - gap(...p.chord))
      return sides.flatMap((s) => { const g = frontGround(f.pieces[0], s, gw, gd); return g ? [{ b, f, arterial: s.setback === SETBACK.arterial, g }] : [] })
    })
    const tier = cands.some((x) => x.arterial) ? cands.filter((x) => x.arterial) : cands
    let got = 0
    for (const x of tier) {
      if (got >= n) break
      if (o.claimed.has(x.b.id) || sites.some((s) => gap(centroid(s.block), centroid(x.b)) < F24_APART)) continue
      o.claimed.add(x.b.id); got++
      sites.push({ kind: 'supermarket', block: x.b, ground: x.g, pieces: x.f.pieces })
    }
  }
  return sites
}

export { parkCount }

/**
 * R57: per district of residential, slum or entertainment zone, or of any other non-industrial, non-docks zone whose label lies within 0.15 x sizeM of the
 * sector centre, its parkCount blocks (a sparse majority adds one): eligible blocks whose largest piece holds 6000 m2, nearest the district's label first,
 * 300 m from every earlier park. The ground is that piece's fit box.
 */
export function pickParks(blocks: Block[], districts: District[], density: (b: Block) => DensityClass, o: LocalOpts): Site[] {
  const sites: Site[] = []
  for (const d of districts) {
    if (!['residential', 'slum', 'entertainment'].includes(d.zone) && (['industrial', 'docks'].includes(d.zone) || !zoneHit('centre', d.zone, d.labelAt, o.sizeM))) continue
    const mine = blocks.filter((b) => b.districtId === d.id)
    const n = parkCount(Math.abs(ringArea(d.poly)) / 10000, mine.filter((b) => density(b) === 'sparse').length * 2 > mine.length)
    if (!n) continue
    let got = 0
    for (const b of mine.filter((x) => !o.claimed.has(x.id) && !o.excluded(x)).sort((p, q) => gap(centroid(p), d.labelAt) - gap(centroid(q), d.labelAt))) {
      if (got >= n) break
      const f = o.fit(b)
      if (!f || Math.abs(ringArea(f.pieces[0])) < 6000 || sites.some((s) => gap(centroid(s.block), centroid(b)) < MIN_APART)) continue
      o.claimed.add(b.id); got++
      sites.push({ kind: 'park', block: b, ground: f.box, pieces: f.pieces })
    }
  }
  return sites
}
