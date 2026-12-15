import { distToPolyline, inWindow, polylineLength, type Pt } from '../geometry'
import { RING_ID_PREFIX } from '../landmarks/place'
import type { Rule, Violation } from './types'

/** a turn above this (rad) is a hairpin */
const MAX_TURN = (100 * Math.PI) / 180
/** a turn between MAX_TURN and this (rad) is a warn: the street tracer keeps the corner of a junction vertex in place (ROADMAP) */
const SOFT_TURN = (115 * Math.PI) / 180
/** a segment shorter than this (m) has no meaningful heading */
const MIN_SEG_M = 1
/** a ring-hook street: both ends within RING_NEAR_M of one ring, HOOK_GAP_M apart, shorter than HOOK_LEN_M (longer crescents are legitimate) */
const RING_NEAR_M = 6, HOOK_GAP_M = 40, HOOK_LEN_M = 80

/** R07: roads have a heading, no hairpins, no street hooks back onto one ring */
export const r07RoadGeometry: Rule = {
  id: 'R07',
  severity: 'error',
  check(m) {
    const out: Violation[] = []
    const v = (at: Pt, ids: string[], msg: string, severity: Violation['severity'] = 'error') => out.push({ rule: 'R07', severity, at, ids, msg })
    const rings = m.roads.filter((r) => r.id.startsWith(RING_ID_PREFIX) && r.points.length > 1)
    for (const r of m.roads) {
      const pts = r.points
      if (pts.length < 2 || !(polylineLength(pts) > 0)) { v(pts[0] ?? { x: 0, y: 0 }, [r.id], `road ${r.id} is degenerate`); continue }
      if (r.class === 'arterial' || r.class === 'street') {
        for (let i = 2; i < pts.length; i++) {
          const a = pts[i - 2], b = pts[i - 1], c = pts[i]
          if (Math.hypot(b.x - a.x, b.y - a.y) < MIN_SEG_M || Math.hypot(c.x - b.x, c.y - b.y) < MIN_SEG_M || !inWindow(b, m.meta.sizeM)) continue
          const t = Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(b.y - a.y, b.x - a.x)
          const turn = Math.abs(Math.atan2(Math.sin(t), Math.cos(t)))
          if (turn > MAX_TURN) { v(b, [r.id], `road ${r.id} turns more than 100 degrees`, turn > SOFT_TURN ? 'error' : 'warn'); break }
        }
      }
      if (r.class === 'street' && rings.length) {
        const a = pts[0], z = pts[pts.length - 1]
        const k = rings.find((k) => distToPolyline(a, k.points) <= RING_NEAR_M && distToPolyline(z, k.points) <= RING_NEAR_M)
        if (k && Math.hypot(a.x - z.x, a.y - z.y) < HOOK_GAP_M && polylineLength(pts) < HOOK_LEN_M) v(a, [r.id, k.id], `street ${r.id} has both ends on ring ${k.id}`)
      }
    }
    return out
  },
}
