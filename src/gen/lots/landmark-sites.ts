import { ringArea, ringCentroid, type Pt } from '../geometry'
import type { Rng } from '../rng'
import type { Block, District, LandmarkKind, ZoneType } from '../types'
import { holds, subBox, type FitBox } from './fitbox'
import { LANDMARK_DEFS, type LandmarkZone } from './landmark-table'

/** R40: landmarks per sector by size */
export const slotsFor = (sizeM: number): number => (sizeM <= 2000 ? 1 : sizeM <= 4000 ? 2 : 3)

const ZONES: Record<Exclude<LandmarkZone, 'centre' | 'any'>, ZoneType[]> = {
  residential: ['residential'], mixed: ['slum', 'entertainment'], commerce: ['entertainment'], corp: ['corp'], industrial: ['industrial', 'docks'], fringe: ['slum', 'residential'],
}
/** R41: does a block of district zone `zone` at `at` belong to landmark zone `z` */
export function zoneHit(z: LandmarkZone, zone: ZoneType, at: Pt, sizeM: number): boolean {
  if (z === 'any') return true
  if (z === 'centre') return Math.hypot(at.x - sizeM / 2, at.y - sizeM / 2) <= 0.15 * sizeM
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
  const apart = (p: Pt, others: Pt[]) => others.every((q) => Math.hypot(p.x - q.x, p.y - q.y) >= MIN_APART)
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
        const dd = Math.hypot(centroid(b).x - c.x, centroid(b).y - c.y)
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
