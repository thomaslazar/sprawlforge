import { bboxOf, distToPolyline, pointInRings, type Pt } from '../geometry'
import { SHORE_GAP_M } from '../sector/shoreclear'
import { SYMBOL_LAND_M } from '../hydro/symbols'
import { mid } from './poly'
import type { Rule, Violation } from './types'

/** a building vertex nearer a road centreline than half its width less this is on the paving (m) */
const PAVED_SLACK_M = 0.5
/** a road point inside a block may sit this far (m) beyond half the road width from the block outline */
const BLOCK_SLACK_M = 1
/** a road end this close to a shore symbol was cut back on purpose (m), as in sector/shoreclear.ts */
const CUT_SLACK_M = 2.5

const box = (pts: Pt[], pad: number) => { const b = bboxOf(pts); return { x: b.x - pad, y: b.y - pad, w: b.w + 2 * pad, h: b.h + 2 * pad } }

/** R02: no building on a road's paving (error); no road runs through a block (warn, generator defect: infill chords, faces with holes) */
export const r02RoadsBlocks: Rule = {
  id: 'R02',
  severity: 'error',
  check(m, ctx) {
    const out: Violation[] = []
    if (!m.roads.length) return out
    const road = new Map(m.roads.map((r) => [r.id, r]))
    for (const r of m.roads) if (r.points.length) ctx.grid.add(`road:${r.id}`, box(r.points, r.width / 2))
    for (const b of m.buildings) {
      const hit = b.footprint.find((p) => ctx.grid.query({ x: p.x, y: p.y, w: 0, h: 0 }).some((id) => {
        const r = id.startsWith('road:') ? road.get(id.slice(5))! : undefined
        return r && r.class !== 'highway' && r.points.length > 1 && distToPolyline(p, r.points) < r.width / 2 - PAVED_SLACK_M
      }))
      if (hit) out.push({ rule: 'R02', severity: 'error', at: hit, ids: [b.id], msg: `building ${b.id} stands on a road's paved width` })
    }
    const shoreCut = (p: Pt, w: number) => m.terrain.shores.some((s) => s.line.length > 1 && distToPolyline(p, s.line) <= w / 2 + SYMBOL_LAND_M[s.type] + SHORE_GAP_M + CUT_SLACK_M)
    for (const b of m.blocks) ctx.grid.add(`blk:${b.id}`, bboxOf(b.footprint))
    const blocks = new Map(m.blocks.map((b) => [b.id, b]))
    const seen = new Set<string>()
    for (const r of m.roads) {
      if (r.class === 'ramp' || r.points.length < 2) continue
      if ([r.points[0], r.points[r.points.length - 1]].some((e) => shoreCut(e, r.width))) continue
      const pts = [...r.points, ...r.points.slice(1).map((p, i) => mid(r.points[i], p))]
      const lim = r.width / 2 + BLOCK_SLACK_M
      for (const p of pts) for (const id of ctx.grid.query({ x: p.x, y: p.y, w: 0, h: 0 })) {
        if (!id.startsWith('blk:')) continue
        const b = blocks.get(id.slice(4))!, key = `${b.id}:${r.id}`
        if (seen.has(key) || !pointInRings(p, [b.footprint]) || distToPolyline(p, [...b.footprint, b.footprint[0]]) <= lim) continue
        seen.add(key)
        out.push({ rule: 'R02', severity: 'warn', at: p, ids: [b.id, r.id], msg: `road ${r.id} runs through block ${b.id}` })
      }
    }
    return out
  },
}
