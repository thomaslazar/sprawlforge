import { bboxOf, distToPolyline, pointInRings, polylineLength, segmentsIntersect, type Pt } from '../geometry'
import { SYMBOL_LAND_M } from '../hydro/symbols'
import { inWater } from '../sector/bridges'
import { SHORE_GAP_M } from '../sector/shoreclear'
import { FRONTAGE_ID_PREFIX, HIGHWAY_WIDTH, nearestT } from '../streets/highway'
import { RING_ID_PREFIX } from '../landmarks/place'
import { OVERSCAN } from '../sector/overscan'
import { GridIndex } from './grid'
import { highway, netOf } from './net'
import { along, mid } from './poly'
import type { Rule, Violation } from './types'

/** an alley or road is tested against the plaza shrunk to this share: an alley clipped to the plaza edge has vertices on it, a road grazing a corner by under a metre (B045 on 1777452273) is not inside */
const PLAZA_SHRINK = 0.98
/** road points are tested every this many m (a plaza is wider) */
const STEP_M = 10
/** a street end this close to the highway edge must be joined to a road (m beyond half the highway width) */
const HIGHWAY_REACH_M = 10
/** a street or arterial end this near another road (or ring) is joined (m) */
const JOIN_M = 6
/** an arterial shorter than half a ring of this much more than the plaza radius, with both ends on the ring, is a hairpin spoke (m) */
const RING_SLACK_M = 60
/** frontage points this close to a sunken stretch's ends (arc-length share) are the stretch's slopes */
const SUNKEN_EDGE = 0.003
/** an arterial segment heading within this cosine of a shore edge runs along it (about 40 degrees) */
const ALONG_COS = 0.75
/** slack for junction snaps and tapers when an arterial flank meets a shore symbol (m) */
const FLANK_SLACK_M = 3
/** a piece under this is a deck's landing or an islet's stub, not a road along a shore (m) */
const MIN_ALONG_M = 150
/** a deck's landing rests on the bank by design: a road point this close to a deck is exempt (m) */
const DECK_NEAR_M = 30

/** an end on the frame's edge (the overscan limit) was cut there with the highway beside it: where the street met it lies past the frame */
const FRAME_EPS_M = 1
const shrink = (ring: Pt[], c: Pt) => ring.map((p) => ({ x: c.x + PLAZA_SHRINK * (p.x - c.x), y: c.y + PLAZA_SHRINK * (p.y - c.y) }))

/** R06: roads stay out of plazas, cores and ring bands, streets do not end on the highway, no frontage beside a sunken stretch, no arterial flank on a shore symbol */
export const r06ForbiddenRoads: Rule = {
  id: 'R06',
  severity: 'error',
  check(m) {
    const out: Violation[] = []
    const v = (at: Pt, ids: string[], msg: string, severity: Violation['severity'] = 'error') => out.push({ rule: 'R06', severity, at, ids, msg })
    // a district or park ground is a claimed block: its edge runs on the arterials, other rules own its streets
    const plazas = m.arcologies.filter((a) => a.ground !== 'district' && a.ground !== 'park')
    for (const r of m.roads) {
      const pts = along(r.points, STEP_M)
      const pl = plazas.find((a) => pts.some((p) => pointInRings(p, [shrink(a.plaza, a.center)])))
      if (pl) v(pts.find((p) => pointInRings(p, [shrink(pl.plaza, pl.center)]))!, [r.id, pl.id], `road ${r.id} enters the plaza of ${pl.id}`)
      if (r.class !== 'street') continue
      const k = m.megablocks.find((k) => pts.some((p) => pointInRings(p, [k.core])))
      if (k) v(pts.find((p) => pointInRings(p, [k.core]))!, [r.id, k.id], `street ${r.id} enters the core of ${k.id}`, 'warn')
    }
    for (const a of m.arcologies.filter((x) => x.access !== 'ring')) {
      const inner = shrink(a.plaza, a.center)
      for (const bl of m.blocks) for (const [p, q] of bl.alleys ?? [])
        for (const pt of [p, q, mid(p, q)]) if (pointInRings(pt, [inner])) { v(pt, [bl.id, a.id], `alley of ${bl.id} enters the plaza of ${a.id}`, 'warn'); break }
    }
    // the ring band: inside the K road and outside the plaza, a street may only cross the ring
    for (const a of m.arcologies) {
      const ring = m.roads.find((r) => r.id === a.ringRoadId && r.id.startsWith(RING_ID_PREFIX) && r.points.length > 1)
      if (!ring) continue
      const rb = bboxOf(ring.points)
      for (const r of m.roads) {
        if (r.class !== 'street') continue
        const b = bboxOf(r.points)
        if (b.x > rb.x + rb.w || rb.x > b.x + b.w || b.y > rb.y + rb.h || rb.y > b.y + b.h) continue
        let band: Pt | null = null, inside = false, outside = false
        for (const q of along(r.points, STEP_M)) {
          if (pointInRings(q, [ring.points])) { inside = true; if (!pointInRings(q, [a.plaza])) band ??= q } else outside = true
        }
        if (band && !(inside && outside)) v(band, [r.id, ring.id], `street ${r.id} enters the ring band of ${ring.id}`)
      }
    }
    // no arterial loops back onto the ring it spokes from
    for (const a of m.arcologies.filter((x) => x.access === 'ring' || x.access === 'half')) {
      const ring = m.roads.filter((r) => r.id === a.ringRoadId || r.id.startsWith(`${a.ringRoadId}-`))
      const pts = ring.flatMap((r) => r.points)
      if (!pts.length) continue
      const closed = [...pts, pts[0]]
      for (const r of m.roads) {
        if (r.class !== 'arterial' || ring.includes(r) || !r.points.length) continue
        if ([r.points[0], r.points[r.points.length - 1]].every((e) => distToPolyline(e, closed) <= JOIN_M) && polylineLength(r.points) < Math.PI * (a.radius + RING_SLACK_M)) v(r.points[0], [r.id, a.ringRoadId], `arterial ${r.id} loops back onto ring ${a.ringRoadId}`)
      }
    }
    const hw = highway(m), net = netOf(m)
    const cutByFrame = (p: Pt) => Math.min(p.x, p.y, m.meta.sizeM - p.x, m.meta.sizeM - p.y) <= -OVERSCAN + FRAME_EPS_M
    if (hw) {
      for (const r of m.roads) {
        if (r.class !== 'street') continue
        for (const p of [r.points[0], r.points[r.points.length - 1]])
          if (!cutByFrame(p) && distToPolyline(p, hw.pts) <= HIGHWAY_WIDTH / 2 + HIGHWAY_REACH_M && !net.near(p, JOIN_M, (o) => o !== r && (o.class === 'street' || o.class === 'arterial')))
            v(p, [r.id], `street ${r.id} ends at the highway`, 'warn')
      }
      const sunken = (hw.head.segments ?? []).filter((s) => s.level === 'sunken')
      if (sunken.length) for (const r of m.roads.filter((x) => x.id.startsWith(FRONTAGE_ID_PREFIX))) {
        const p = r.points.find((q) => { const t = nearestT(q, hw.pts).t; return sunken.some((s) => t > s.from + SUNKEN_EDGE && t < s.to - SUNKEN_EDGE) })
        if (p) v(p, [r.id], `frontage road ${r.id} runs along a sunken stretch`)
      }
      // no arterial deck crosses a highway bridge
      const hb = m.roads.filter((r) => r.class === 'highway' && r.bridge)
      for (const a of m.roads) if (a.class === 'arterial' && a.bridge) for (const h of hb)
        if (a.points.some((p, i) => i && h.points.some((q, j) => j && segmentsIntersect(a.points[i - 1], p, h.points[j - 1], q)))) v(a.points[0], [a.id, h.id], `deck ${a.id} crosses highway bridge ${h.id}`, 'warn')
    }
    // an arterial running along a shore keeps its flank off the shore symbol
    const shoreGrid = new GridIndex(64), edges = new Map<string, { a: Pt; b: Pt; reach: number; id: string }>()
    m.terrain.shores.forEach((s, i) => s.line.slice(1).forEach((b, k) => {
      const a = s.line[k], reach = SYMBOL_LAND_M[s.type] + SHORE_GAP_M, id = `shore:${i}:${k}`
      edges.set(id, { a, b, reach, id: s.id })
      shoreGrid.add(id, { x: Math.min(a.x, b.x) - 40, y: Math.min(a.y, b.y) - 40, w: Math.abs(b.x - a.x) + 80, h: Math.abs(b.y - a.y) + 80 })
    }))
    const decks = m.roads.filter((r) => r.bridge).map((r) => r.points)
    for (const r of m.roads) {
      if (r.class !== 'arterial' || r.bridge || r.id.startsWith(RING_ID_PREFIX) || !edges.size) continue
      if (polylineLength(r.points) < MIN_ALONG_M) continue
      let hit: Pt | null = null
      for (let i = 1; i < r.points.length && !hit; i++) {
        const a = r.points[i - 1], b = r.points[i], l = Math.hypot(b.x - a.x, b.y - a.y)
        if (l < 1) continue
        const c = mid(a, b)
        if (c.x < 0 || c.y < 0 || c.x > m.meta.sizeM || c.y > m.meta.sizeM) continue // the overscan band is cropped away
        for (const id of shoreGrid.query({ x: c.x, y: c.y, w: 0, h: 0 })) {
          const e = edges.get(id)!, sl = Math.hypot(e.b.x - e.a.x, e.b.y - e.a.y) || 1
          if (Math.abs(((b.x - a.x) * (e.b.x - e.a.x) + (b.y - a.y) * (e.b.y - e.a.y)) / (l * sl)) < ALONG_COS) continue
          if (distToPolyline(c, [e.a, e.b]) < r.width / 2 + e.reach - FLANK_SLACK_M && !inWater(m.terrain, c) && distToPolyline(a, [e.a, e.b]) > 0.5 && !decks.some((q) => distToPolyline(c, q) < DECK_NEAR_M)) { hit = c; break }
        }
      }
      if (hit) v(hit, [r.id], `arterial ${r.id} runs over a shore symbol`, 'warn') // warn: shoreclear.ts offShore refuses folds over 100 deg
    }
    return out
  },
}
