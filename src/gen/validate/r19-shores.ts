import { ringArea, ringsContainsFn, type Pt } from '../geometry'
import type { Rule, Severity, Violation } from './types'

/** a shore end not at the frame must meet another slice's end: within this (m) of one of its own stretch, JOIN_OTHER_M of another stretch */
const JOIN_SAME_M = 4, JOIN_OTHER_M = 0.6, FRAME_M = 0.5
/** the water probe either side of a shore segment (m); a shorter segment sits at a sharp corner and is no witness */
const PROBE_M = 0.15, MIN_SEG_M = 4
/** a spike: both legs over SPIKE_LEG_M and within about 20 degrees (cos above SPIKE_COS) */
const SPIKE_LEG_M = 20, SPIKE_COS = 0.94
/** a ring whose mean width (2 A / perimeter) is under this (m) is a sliver */
const SLIVER_M = 1
/** per sub-check severity: a sub-check that hits a REF map ships as warn (ROADMAP "validate warn rules") */
const SEV: Record<'join' | 'water' | 'spike' | 'sliver', Severity> = { join: 'warn', water: 'warn', spike: 'error', sliver: 'warn' }

const family = (id: string) => id.split('_')[0]
const width = (ring: Pt[]) => {
  let per = 0
  for (let i = 0; i < ring.length; i++) { const a = ring[i], b = ring[(i + 1) % ring.length]; per += Math.hypot(b.x - a.x, b.y - a.y) }
  return per > 0 ? (2 * Math.abs(ringArea(ring))) / per : 0
}

/** R19: shore structure: slices join up, none crosses open water or ends in a spike, no sliver island or water ring */
export const r19Shores: Rule = {
  id: 'R19',
  severity: 'error',
  check(m) {
    const out: Violation[] = []
    const v = (k: keyof typeof SEV, at: Pt, ids: string[], msg: string) => out.push({ rule: 'R19', severity: SEV[k], at, ids, msg })
    const S = m.meta.sizeM, shores = m.terrain.shores ?? []
    const inWater = ringsContainsFn(m.terrain.water.flat())
    // a) joins
    const ends: { id: string; p: Pt }[] = []
    for (const s of shores) if (s.line.length > 1) for (const p of [s.line[0], s.line.at(-1)!]) if (p.x > FRAME_M && p.y > FRAME_M && p.x < S - FRAME_M && p.y < S - FRAME_M) ends.push({ id: s.id, p })
    const mouth = (p: Pt) => m.terrain.streams.some((s) => [0, s.centre.length - 1].some((i) => Math.hypot(p.x - s.centre[i].x, p.y - s.centre[i].y) < s.widthM[i] / 2 + 1.5))
    for (const a of ends) {
      if (mouth(a.p) || ends.some((b) => b !== a && Math.hypot(a.p.x - b.p.x, a.p.y - b.p.y) < (family(a.id) === family(b.id) ? JOIN_SAME_M : JOIN_OTHER_M))) continue
      v('join', a.p, [a.id], `shore ${a.id} ends in the open`)
    }
    for (const s of shores) {
      // b) over open water
      for (let i = 0; i + 1 < s.line.length; i++) {
        const a = s.line[i], b = s.line[i + 1], l = Math.hypot(b.x - a.x, b.y - a.y)
        if (l < MIN_SEG_M) continue
        const c = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, nx = ((b.y - a.y) / l) * PROBE_M, ny = ((a.x - b.x) / l) * PROBE_M
        if (inWater({ x: c.x + nx, y: c.y + ny }) && inWater({ x: c.x - nx, y: c.y - ny })) v('water', c, [s.id], `shore ${s.id} runs over open water`)
      }
      // c) spikes
      for (let i = 1; i + 1 < s.line.length; i++) {
        const a = s.line[i - 1], p = s.line[i], b = s.line[i + 1], u = Math.hypot(a.x - p.x, a.y - p.y), w = Math.hypot(b.x - p.x, b.y - p.y)
        if (u > SPIKE_LEG_M && w > SPIKE_LEG_M && ((a.x - p.x) * (b.x - p.x) + (a.y - p.y) * (b.y - p.y)) / (u * w) > SPIKE_COS) v('spike', p, [s.id], `shore ${s.id} ends in a spike`)
      }
    }
    // d) slivers: island rings (their shore slices joined in order) and water polygon outer rings
    const isl = new Map<string, Pt[]>()
    for (const s of shores) if (s.id.startsWith('I')) isl.set(family(s.id), [...(isl.get(family(s.id)) ?? []), ...s.line])
    for (const [id, ring] of isl) if (ring.length > 2 && width(ring) < SLIVER_M) v('sliver', ring[0], [id], `island ${id} is narrower than ${SLIVER_M} m`)
    for (const poly of m.terrain.water) {
      const ring = poly[0]?.slice(0, -1).map(([x, y]) => ({ x, y })) ?? []
      if (ring.length > 2 && width(ring) < SLIVER_M) v('sliver', ring[0], [], `water ring narrower than ${SLIVER_M} m`)
    }
    return out
  },
}
