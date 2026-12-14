import { distToPolyline, pointAtT, type Pt } from '../geometry'
import { inWater } from '../sector/bridges'
import { courseTangentAt } from '../streets/trace'
import { endMeetings } from '../streets/endmeetings'
import { highway } from './net'
import type { Rule, Violation } from './types'

const TEE_MIN_DEG = 45, INTERCHANGE_MIN_DEG = 44, MERGE_MIN_DEG = 25
/** an arterial end this near water is a dock end, not a merge (m) */
const WET_M = 25
/** an end this near the window edge runs on beyond it (m) */
const EDGE_M = 1

/** R12: a tee on the highway meets it at 45 degrees or more, an interchange at 44, an arterial end merging into another arterial at 25 */
export const r12Junctions: Rule = {
  id: 'R12',
  severity: 'warn',
  check(m) {
    const out: Violation[] = []
    const v = (at: Pt, ids: string[], msg: string) => out.push({ rule: 'R12', severity: 'warn', at, ids, msg })
    const hw = highway(m)
    for (const c of hw?.head.crossings ?? []) {
      const min = c.tee ? TEE_MIN_DEG : c.interchange ? INTERCHANGE_MIN_DEG : 0
      if (!min) continue
      const at = pointAtT(hw!.pts, c.at)
      const art = m.roads.filter((r) => r.id === c.roadId || r.id.startsWith(c.roadId + '-')).sort((a, b) => distToPolyline(at, a.points) - distToPolyline(at, b.points))[0]
      if (!art) continue // R10 reports a crossing without a road
      const h = courseTangentAt(hw!.pts, at), a = courseTangentAt(art.points, at)
      const deg = (Math.acos(Math.min(1, Math.abs(h.x * a.x + h.y * a.y))) * 180) / Math.PI
      if (deg < min - 1e-6) v(at, [c.roadId], `${c.tee ? 'tee' : 'interchange'} of ${c.roadId} meets the highway at ${deg.toFixed(0)} degrees`)
    }
    // an end that lands on the tip of another road and carries on that way is one bend, not a merge (`through`)
    const S = m.meta.sizeM, arts = m.roads.filter((r) => r.class === 'arterial' && r.points.length > 1)
    for (const x of endMeetings(arts, m.roads.filter((r) => r.class === 'highway'))) {
      if (x.cls !== 'arterial' || x.through || x.deg >= MERGE_MIN_DEG - 1e-6) continue
      const e = x.end
      if (e.x <= EDGE_M || e.y <= EDGE_M || e.x >= S - EDGE_M || e.y >= S - EDGE_M) continue
      if ([0, 1, 2, 3, 4, 5, 6, 7].some((k) => inWater(m.terrain, { x: e.x + WET_M * Math.cos((k * Math.PI) / 4), y: e.y + WET_M * Math.sin((k * Math.PI) / 4) })) || inWater(m.terrain, e)) continue
      v(e, [x.id], `arterial ${x.id} merges at ${x.deg.toFixed(0)} degrees`)
    }
    return out
  },
}
