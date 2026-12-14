import { describe, expect, it } from 'vitest'
import { REF, sector } from '../../test/sector.mjs'
import { ringsContainsFn } from '../geometry'

describe('shore lines join up', () => {
  for (const k of ['arcology', 'bay', 'water', 'river'] as const) {
    it(`${k}: no shore line runs out and back along itself (a hairline slit in the water polygon drawn as a spur)`, () => {
      const spurs: string[] = []
      for (const s of sector(REF[k]).terrain.shores) for (let i = 1; i + 1 < s.line.length; i++) {
        const a = s.line[i - 1], p = s.line[i], b = s.line[i + 1]
        if (Math.hypot(a.x - b.x, a.y - b.y) < 0.2 && Math.hypot(p.x - a.x, p.y - a.y) > 5) spurs.push(`${s.id}@${p.x.toFixed(0)},${p.y.toFixed(0)}`)
      }
      expect(spurs).toEqual([])
    })
  }

  for (const k of ['arcology', 'bay', 'water', 'river'] as const) {
    it(`${k}: no shore line crosses open water (water 0.15 m to both sides: the mouth of a river met by the sea) and none ends in a spike`, () => {
      const t = sector(REF[k]).terrain, inWater = ringsContainsFn(t.water.flat()), bad: string[] = []
      for (const s of t.shores) for (let i = 0; i + 1 < s.line.length; i++) {
        const a = s.line[i], b = s.line[i + 1], l = Math.hypot(b.x - a.x, b.y - a.y)
        if (l < 4) continue // a short piece at a sharp land corner has water to both sides of its normal
        if (s.id.startsWith('I')) continue // island rings: a sliver island (0.2 m wide) puts water on both sides of its own shore; a validate rule candidate
        const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, nx = (b.y - a.y) / l * 0.15, ny = (a.x - b.x) / l * 0.15
        if (inWater({ x: m.x + nx, y: m.y + ny }) && inWater({ x: m.x - nx, y: m.y - ny })) bad.push(`${s.id} over water @${m.x.toFixed(0)},${m.y.toFixed(0)}`)
      }
      for (const s of t.shores) for (let i = 1; i + 1 < s.line.length; i++) {
        const a = s.line[i - 1], p = s.line[i], b = s.line[i + 1], u = Math.hypot(a.x - p.x, a.y - p.y), v = Math.hypot(b.x - p.x, b.y - p.y)
        if (u > 20 && v > 20 && ((a.x - p.x) * (b.x - p.x) + (a.y - p.y) * (b.y - p.y)) / (u * v) > 0.94) bad.push(`${s.id} spike @${p.x.toFixed(0)},${p.y.toFixed(0)}`) // legs 20 deg apart or less
      }
      expect(bad).toEqual([])
    })
  }
})
