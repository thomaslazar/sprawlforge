import { bboxOf, distToPolyline, pointInRings, type Pt } from '../geometry'
import { SHORE_GAP_M } from '../sector/shoreclear'
import { SYMBOL_LAND_M } from '../hydro/symbols'
import { GridIndex } from './grid'
import { mid, segDist, within } from './poly'
import type { Rule, Violation } from './types'

/** a building vertex nearer a road centreline than half its width less this is on the paving (m) */
const PAVED_SLACK_M = 0.5
/** a road point inside a block may sit this far (m) beyond half the road width from the block outline */
const BLOCK_SLACK_M = 1
/** a road end this close to a shore symbol was cut back on purpose (m), as in sector/shoreclear.ts */
const CUT_SLACK_M = 2.5

/** distance test with an early exit: most road points sit on a block edge */
const box = (pts: Pt[], pad: number) => { const b = bboxOf(pts); return { x: b.x - pad, y: b.y - pad, w: b.w + 2 * pad, h: b.h + 2 * pad } }

/** R02: no building on a road's paving (error); no road runs through a block (warn, generator defect: infill chords, faces with holes) */
export const r02RoadsBlocks: Rule = {
  id: 'R02',
  severity: 'error',
  check(m) {
    const out: Violation[] = []
    const grid = new GridIndex(64) // own grid: the shared one also holds water edges and buildings, which slow every query
    if (!m.roads.length) return out
    // one grid entry per road segment: a long diagonal road has a huge bbox
    const seg = new Map<string, { id: string; a: Pt; b: Pt; half: number }>()
    for (const r of m.roads) {
      if (r.class === 'highway') continue
      r.points.slice(1).forEach((b, i) => {
        const a = r.points[i], k = `road:${r.id}:${i}`
        seg.set(k, { id: r.id, a, b, half: r.width / 2 })
        grid.add(k, box([a, b], r.width / 2))
      })
    }
    for (const b of m.buildings) {
      const hit = b.footprint.find((p) => grid.query({ x: p.x, y: p.y, w: 0, h: 0 }).some((k) => { const s = seg.get(k); return s && segDist(p, s.a, s.b) < s.half - PAVED_SLACK_M }))
      if (hit) out.push({ rule: 'R02', severity: 'error', at: hit, ids: [b.id], msg: `building ${b.id} stands on a road's paved width` })
    }
    // shore lines with their bbox grown by the widest reach: most road ends are nowhere near one
    const maxW = Math.max(...m.roads.map((r) => r.width))
    const shores = m.terrain.shores.filter((s) => s.line.length > 1).map((s) => {
      const b = bboxOf(s.line), pad = maxW / 2 + SYMBOL_LAND_M[s.type] + SHORE_GAP_M + CUT_SLACK_M
      return { s, x0: b.x - pad, y0: b.y - pad, x1: b.x + b.w + pad, y1: b.y + b.h + pad }
    })
    const shoreCut = (p: Pt, w: number) => shores.some((q) => p.x >= q.x0 && p.x <= q.x1 && p.y >= q.y0 && p.y <= q.y1 && distToPolyline(p, q.s.line) <= w / 2 + SYMBOL_LAND_M[q.s.type] + SHORE_GAP_M + CUT_SLACK_M)
    for (const b of m.blocks) grid.add(`blk:${b.id}`, bboxOf(b.footprint))
    const blocks = new Map(m.blocks.map((b) => [b.id, b]))
    const seen = new Set<string>()
    for (const r of m.roads) {
      if (r.class === 'ramp' || r.points.length < 2) continue
      if ([r.points[0], r.points[r.points.length - 1]].some((e) => shoreCut(e, r.width))) continue
      const pts = [...r.points, ...r.points.slice(1).map((p, i) => mid(r.points[i], p))]
      const lim = r.width / 2 + BLOCK_SLACK_M
      for (const p of pts) for (const id of grid.query({ x: p.x, y: p.y, w: 0, h: 0 })) {
        if (!id.startsWith('blk:')) continue
        const b = blocks.get(id.slice(4))!, key = `${b.id}:${r.id}`
        if (seen.has(key) || within(p, b.footprint, lim) || !pointInRings(p, [b.footprint])) continue
        seen.add(key)
        out.push({ rule: 'R02', severity: 'warn', at: p, ids: [b.id, r.id], msg: `road ${r.id} runs through block ${b.id}` })
      }
    }
    return out
  },
}
