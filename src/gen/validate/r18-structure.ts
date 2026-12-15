import { distToPolyline, pointAtT, pointInRings, ringArea, type Pt } from '../geometry'
import { inWater } from '../sector/bridges'
import type { District } from '../types'
import { highway, netOf } from './net'
import type { Rule, Violation } from './types'

/** an arterial end within this of the highway must rest on it (m); one within TEE_REACH_M of it is meant to */
const TEE_NEAR_M = 30, TEE_REST_M = 1, TEE_REPORT_M = 2
/** an arterial end this near another road is joined, not a tee (m) */
const JOIN_M = 6
/** a land district over LAND_M2 with fewer street km per km2 of land than MIN_DENSITY, and a block big enough to be split, is left without streets */
const LAND_M2 = 1e5, MIN_DENSITY = 3, GRID_M = 20, SAMPLE_M = 10
/** the generator splits a face above this (m2), as sector/generate.ts MAX_BLOCK_M2 */
const MAX_BLOCK_M2 = 60000

const family = (id: string) => id.split('-')[0]

/** R18: structure no other rule owns: ramps, pieces of one road, an arterial's end on the highway, streets in every land district */
export const r18Structure: Rule = {
  id: 'R18',
  severity: 'error',
  check(m) {
    const out: Violation[] = []
    const v = (at: Pt, ids: string[], msg: string, severity: Violation['severity'] = 'error') => out.push({ rule: 'R18', severity, at, ids, msg })
    const hw = highway(m), S = m.meta.sizeM
    const ramps = m.roads.filter((r) => r.class === 'ramp')
    for (const r of ramps) if (r.name !== null || r.bridge) v(r.points[0], [r.id], `ramp ${r.id} is named or a bridge`, 'warn')
    if (hw) {
      const c = hw.head.crossings ?? [], want = 4 * c.filter((x) => x.interchange).length + 2 * c.filter((x) => x.half).length
      if (ramps.length !== want) v(hw.pts[0], [hw.head.id], `${ramps.length} ramps for crossings that need ${want}`, 'warn')
    }
    const names = new Map<string, Set<string | null>>()
    for (const r of m.roads) if (/-b\d+$/.test(r.id)) names.set(family(r.id), new Set())
    for (const r of m.roads) names.get(family(r.id))?.add(r.name)
    for (const [f, n] of names) if (n.size > 1) v({ x: 0, y: 0 }, [f], `the pieces of ${f} carry ${n.size} names`)
    if (hw) {
      const net = netOf(m)
      for (const r of m.roads) {
        if (r.class !== 'arterial') continue
        for (const e of [r.points[0], r.points[r.points.length - 1]]) {
          if (e.x < 1 || e.y < 1 || e.x > S - 1 || e.y > S - 1 || net.near(e, JOIN_M, (h) => h !== r && h.class !== 'highway' && h.class !== 'ramp')) continue
          const d = distToPolyline(e, hw.pts)
          if (d > TEE_NEAR_M) continue
          // the end rests on the highway and is reported as a tee crossing of that arterial
          const tee = (hw.head.crossings ?? []).some((c) => family(c.roadId) === family(r.id) && c.tee && Math.hypot(pointAtT(hw.pts, c.at).x - e.x, pointAtT(hw.pts, c.at).y - e.y) < TEE_REPORT_M)
          if (d > TEE_REST_M || !tee) v(e, [r.id], `arterial ${r.id} ends ${d.toFixed(0)} m from the highway and is no tee`, 'warn')
        }
      }
    }
    const samples = streetSamples(m)
    for (const d of m.districts) if (emptyOfStreets(m, d, samples)) v(d.labelAt, [d.id], `district ${d.id} has no streets`, 'warn')
    return out
  },
}

/** street sample points every 10 m: a straight street is one long segment whose midpoint may lie outside the district */
function streetSamples(m: Parameters<Rule['check']>[0]): Pt[] {
  const out: Pt[] = []
  for (const r of m.roads) if (r.class === 'street') for (let i = 1; i < r.points.length; i++) {
    const a = r.points[i - 1], b = r.points[i], n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / SAMPLE_M))
    for (let k = 0; k < n; k++) out.push({ x: a.x + ((b.x - a.x) * (k + 0.5)) / n, y: a.y + ((b.y - a.y) * (k + 0.5)) / n })
  }
  return out
}

function emptyOfStreets(m: Parameters<Rule['check']>[0], d: District, samples: Pt[]): boolean {
  if (d.zone === 'docks' || d.flags.arcology || d.flags.megablock || d.offMap) return false // offMap: its streets lie off the map (overscan)
  const xs = d.poly.map((p) => p.x), ys = d.poly.map((p) => p.y), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys)
  const len = samples.filter((p) => p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1 && pointInRings(p, [d.poly])).length * SAMPLE_M
  if (len / 1000 / (Math.abs(ringArea(d.poly)) / 1e6) >= MIN_DENSITY) return false
  // blocks the generator does not split (it cuts only above MAX_BLOCK_M2) need no street of their own: faces between arterials
  const own = m.blocks.filter((b) => b.districtId === d.id)
  if (own.length && own.every((b) => Math.abs(ringArea(b.footprint)) <= MAX_BLOCK_M2)) return false
  let land = 0 // the land check is the slow one: only a district short of streets pays it
  for (let x = x0; x < x1; x += GRID_M) for (let y = y0; y < y1; y += GRID_M) {
    const q = { x: x + GRID_M / 2, y: y + GRID_M / 2 }
    if (pointInRings(q, [d.poly]) && !inWater(m.terrain, q)) land += GRID_M * GRID_M
  }
  // the polygon may be mostly sea: street km per km2 of its land
  return land > LAND_M2 && len / 1000 / (land / 1e6) < MIN_DENSITY
}
