import { bboxOf, distToPolyline, pointInRings, type Pt } from '../geometry'
import type { Rule, Violation } from './types'

/** a street point may lie this far (m) past the half width inside a park block: the block edge sits at the kerb */
const SLACK_M = 1
/** street points are probed this often (m) */
const STEP_M = 5

/** R21: no street-class road runs through a park block (arterials, ramps and the highway may cross a park region; its blocks stop at them) */
export const r21ParkStreets: Rule = {
  id: 'R21',
  severity: 'error',
  check(m) {
    const out: Violation[] = []
    const parks = m.blocks.filter((b) => b.style === 'park').map((b) => ({ b, box: bboxOf(b.footprint) }))
    if (!parks.length) return out
    for (const r of m.roads) {
      if (r.class !== 'street' || r.points.length < 2) continue
      const probes: Pt[] = []
      for (let i = 0; i < r.points.length - 1; i++) {
        const a = r.points[i], b = r.points[i + 1], n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / STEP_M))
        for (let k = 0; k < n; k++) probes.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n })
      }
      probes.push(r.points[r.points.length - 1])
      const pb = bboxOf(r.points), hw = r.width / 2 + SLACK_M
      for (const { b, box } of parks) {
        if (pb.x > box.x + box.w || pb.x + pb.w < box.x || pb.y > box.y + box.h || pb.y + pb.h < box.y) continue
        const edge = [...b.footprint, b.footprint[0]]
        const at = probes.find((p) => pointInRings(p, [b.footprint]) && distToPolyline(p, edge) > hw)
        if (at) out.push({ rule: 'R21', severity: 'error', at, ids: [r.id, b.id], msg: `street ${r.id} runs through park block ${b.id}` })
      }
    }
    return out
  },
}
