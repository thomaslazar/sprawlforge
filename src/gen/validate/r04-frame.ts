import { OVERSCAN } from '../sector/overscan'
import type { Pt } from '../geometry'
import type { Rule, Violation } from './types'

const EPS = 1e-6

/** R04: everything lies within OVERSCAN of the window, every block reaches into the window */
export const r04Frame: Rule = {
  id: 'R04',
  severity: 'error',
  check(m) {
    const lim = m.meta.sizeM, out: Violation[] = []
    const v = (at: Pt, id: string, msg: string) => out.push({ rule: 'R04', severity: 'error', at, ids: [id], msg })
    const far = (p: Pt) => p.x < -OVERSCAN - EPS || p.x > lim + OVERSCAN + EPS || p.y < -OVERSCAN - EPS || p.y > lim + OVERSCAN + EPS
    const check = (kind: string, id: string, pts: Pt[]) => { const p = pts.find(far); if (p) v(p, id, `${kind} ${id} lies beyond the overscan`) }
    for (const r of m.roads) check('road', r.id, r.points)
    for (const b of m.buildings) check('building', b.id, b.footprint)
    for (const b of m.blocks) {
      check('block', b.id, [...b.poly, ...b.footprint])
      const r = b.footprint
      if (r.length && (r.every((q) => q.x < 0) || r.every((q) => q.y < 0) || r.every((q) => q.x > lim) || r.every((q) => q.y > lim))) v(r[0], b.id, `block ${b.id} does not reach into the window`)
    }
    for (const d of m.districts) check('district', d.id, d.poly)
    return out
  },
}
