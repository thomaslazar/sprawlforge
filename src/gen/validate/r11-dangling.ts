import { distToPolyline, polylineLength, pointAtT, type Pt } from '../geometry'
import { inWater } from '../sector/bridges'
import { FRONTAGE_ID_PREFIX } from '../streets/highway'
import type { Road } from '../types'
import { highway, netOf, shoreCutter } from './net'
import type { Rule, Violation } from './types'

/** a road end this near another road is joined (m) */
const JOIN_M = 6
/** an end on the window edge runs on beyond it (m) */
const EDGE_M = 1
/** a frontage or street end this near the edge: its 10 m sampling stops a piece short, more where the offset line meets the edge obliquely (m) */
const FRONTAGE_EDGE_M = 20
/** an arterial end this near water is a dock end (m) */
const WET_M = 15
/** an arterial may not touch another road again within this arc past a free end (m), and touches within TAIL_TOUCH_M count */
const TAIL_M = 120, TAIL_TOUCH_M = 3
/** a frontage end this near a sunken stretch's end is the slope (m, and the reach of the check line) */
const SUNKEN_END_M = 60, SUNKEN_ARC_M = 40
/** a street end within this of a frontage road must land on it, within half its width plus this (m) */
const FRONTAGE_REACH_M = 60, LAND_SLACK_M = 2
const closed = (r: Road) => Math.hypot(r.points[0].x - r.points[r.points.length - 1].x, r.points[0].y - r.points[r.points.length - 1].y) < 1

/** R11: arterial, frontage and street ends near a frontage road are joined, or end at an edge, water, a shore cut or a sunken stretch */
export const r11Dangling: Rule = {
  id: 'R11',
  severity: 'warn',
  check(m) {
    const out: Violation[] = []
    const v = (at: Pt, ids: string[], msg: string) => out.push({ rule: 'R11', severity: 'warn', at, ids, msg })
    const S = m.meta.sizeM, net = netOf(m), cut = shoreCutter(m), hw = highway(m)
    const ring = (p: Pt, r: number) => [[0, 0], ...Array.from({ length: 16 }, (_, a) => [r * Math.cos((a * Math.PI) / 8), r * Math.sin((a * Math.PI) / 8)])].some(([dx, dy]) => inWater(m.terrain, { x: p.x + dx, y: p.y + dy }))
    const grid9 = (p: Pt) => [-15, 0, 15].some((dx) => [-15, 0, 15].some((dy) => inWater(m.terrain, { x: p.x + dx, y: p.y + dy })))
    const roads = m.roads.filter((r) => r.class !== 'ramp' && r.points.length > 1)
    const edge = (p: Pt, pad: number) => p.x < pad || p.y < pad || p.x > S - pad || p.y > S - pad
    for (const r of roads) {
      if (r.class !== 'arterial' || closed(r)) continue
      const own = (h: Road) => h !== r && h.class !== 'ramp' && h.class !== 'street'
      for (const pts of [r.points, r.points.slice().reverse()]) {
        const e = pts[0]
        if (edge(e, EDGE_M) || net.near(e, JOIN_M, own) || ring(e, WET_M) || cut(e, r.width)) continue // an end on the highway is a tee: R12 and R18 own its angle
        v(e, [r.id], `arterial ${r.id} ends in nothing`)
      }
      // a tail under 120 m past a junction: a free-looking end that touches another road again soon
      for (const pts of [r.points, r.points.slice().reverse()]) {
        if (edge(pts[0], EDGE_M) || net.near(pts[0], JOIN_M, own)) continue
        let arc = 0
        for (let i = 1; i < pts.length; i++) {
          arc += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
          if (arc > TAIL_M) break
          if (net.near(pts[i], TAIL_TOUCH_M, own)) { v(pts[0], [r.id], `arterial ${r.id} has a tail of ${arc.toFixed(0)} m past a junction`); break }
        }
      }
    }
    const frontage = roads.filter((r) => r.id.startsWith(FRONTAGE_ID_PREFIX))
    if (!frontage.length || !hw) return out
    const total = polylineLength(hw.pts), sunken = (hw.head.segments ?? []).filter((s) => s.level === 'sunken')
    const nearSunkenEnd = (p: Pt) => sunken.some((s) => [s.from, s.to].some((t) => distToPolyline(p, [pointAtT(hw.pts, Math.max(0, t - SUNKEN_ARC_M / total)), pointAtT(hw.pts, Math.min(1, t + SUNKEN_ARC_M / total))]) < SUNKEN_END_M))
    for (const r of frontage) for (const p of [r.points[0], r.points[r.points.length - 1]])
      if (!edge(p, FRONTAGE_EDGE_M) && !grid9(p) && !cut(p, r.width) && !nearSunkenEnd(p) && !net.near(p, JOIN_M, (h) => h !== r)) v(p, [r.id], `frontage road ${r.id} ends in nothing`)
    // a street end whose nearest road within 60 m is a frontage road must land on it
    for (const r of roads) {
      if (r.class !== 'street' || closed(r)) continue
      for (const e of [r.points[0], r.points[r.points.length - 1]]) {
        if (edge(e, FRONTAGE_EDGE_M) || grid9(e) || cut(e, r.width)) continue
        const near = net.near(e, FRONTAGE_REACH_M, (h) => h !== r && h.class !== 'ramp')
        if (near && near.road.id.startsWith(FRONTAGE_ID_PREFIX) && near.dist > near.road.width / 2 + LAND_SLACK_M) v(e, [r.id, near.road.id], `street ${r.id} ends ${near.dist.toFixed(0)} m short of frontage road ${near.road.id}`)
      }
    }
    return out
  },
}
