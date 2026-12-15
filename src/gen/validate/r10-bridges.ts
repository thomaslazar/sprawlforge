import { distToPolyline, pointAtT, polylineLength, type Pt } from '../geometry'
import { inWater } from '../sector/bridges'
import { HIGHWAY_WIDTH } from '../streets/highway'
import { highway, netOf } from './net'
import { along } from './poly'
import type { Road } from '../types'
import type { Rule, Violation } from './types'

/** a deck's dry stretch at either end: the 15 m landing plus the 10 m water sampling step (m) */
const LANDING_M = 26
/** a deck end rests on a road within this (m) */
const JOIN_M = 1
/** a river deck is shorter than this (m) */
const MAX_DECK_M = 600
/** a crossing is judged on the road points this near it (m); a road that crosses at a shallow angle hugs the highway for ~60 m (side 0) */
const NEAR_M = 100
/** a road end on the window edge runs on beyond it (m) */
const EDGE_M = 1

const family = (id: string) => id.replace(/-(b?\d+)$/, '')

/** R10: an arterial deck covers the water plus a short landing, ends on a road (warn), is short, and every highway crossing deck crosses */
export const r10Bridges: Rule = {
  id: 'R10',
  severity: 'error',
  check(m) {
    const out: Violation[] = []
    const v = (at: Pt, ids: string[], msg: string, severity: Violation['severity'] = 'error') => out.push({ rule: 'R10', severity, at, ids, msg })
    const S = m.meta.sizeM, net = netOf(m)
    const decks = m.roads.filter((r) => r.class === 'arterial' && r.bridge && r.points.length > 1)
    const edge = (p: Pt) => p.x < EDGE_M || p.y < EDGE_M || p.x > S - EDGE_M || p.y > S - EDGE_M
    for (const d of decks) {
      const len = polylineLength(d.points)
      if (len >= MAX_DECK_M) v(d.points[0], [d.id], `deck ${d.id} is ${len.toFixed(0)} m long`, 'warn')
      for (const [i, e] of [d.points[0], d.points[d.points.length - 1]].entries()) {
        const pts = i ? d.points.slice().reverse() : d.points
        let walked = 0
        while (walked <= LANDING_M + 14 && !inWater(m.terrain, pointAtT(pts, Math.min(1, walked / len)))) walked++
        if (walked > LANDING_M) v(e, [d.id], `deck ${d.id} has ${walked} m of dry road before the water`)
        // landed: a road of another family within JOIN_M, or the deck's own dry stub whose far end reaches one
        const other = (r: Road) => family(r.id) !== family(d.id)
        const stub = m.roads.find((r) => !r.bridge && r.points.length > 1 && family(r.id) === family(d.id) && r !== d && [r.points[0], r.points[r.points.length - 1]].some((q) => Math.hypot(q.x - e.x, q.y - e.y) < JOIN_M))
        const far = stub && [stub.points[0], stub.points[stub.points.length - 1]].sort((a, b) => Math.hypot(b.x - e.x, b.y - e.y) - Math.hypot(a.x - e.x, a.y - e.y))[0]
        if (!edge(e) && !net.near(e, JOIN_M, other) && !(far && (edge(far) || net.near(far, JOIN_M, other)))) v(e, [d.id], `deck ${d.id} has no landing road`, 'warn')
      }
    }
    // every deck of a highway crossing belongs to a road that reaches both sides (a tee: one side)
    const hw = highway(m)
    if (hw) {
      const side = (p: Pt) => {
        if (distToPolyline(p, hw.pts) < HIGHWAY_WIDTH / 2) return 0
        let best = Infinity, sgn = 1
        for (let i = 1; i < hw.pts.length; i++) {
          const a = hw.pts[i - 1], b = hw.pts[i], l2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2 || 1
          const t = Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l2))
          const dd = Math.hypot(p.x - a.x - t * (b.x - a.x), p.y - a.y - t * (b.y - a.y))
          if (dd < best) { best = dd; sgn = Math.sign((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) }
        }
        return sgn
      }
      for (const c of hw.head.crossings ?? []) {
        const rs = m.roads.filter((r) => r.id === c.roadId || r.id.startsWith(c.roadId + '-'))
        const at = pointAtT(hw.pts, c.at)
        if (!rs.length) { v(at, [c.roadId], `crossing of ${c.roadId} has no road`); continue }
        // an empty `sides` (no road point within NEAR_M) is reported as a crossing violation on purpose
        const sides = new Set(rs.flatMap((r) => along(r.points, 10).filter((p) => Math.hypot(p.x - at.x, p.y - at.y) <= NEAR_M).map(side)))
        if (c.tee) sides.delete(0)
        if (c.tee ? sides.has(-1) === sides.has(1) : !(sides.has(-1) && sides.has(1))) v(at, [c.roadId], `${c.roadId} does not ${c.tee ? 'end on' : 'cross'} the highway`, 'warn')
      }
    }
    return out
  },
}
