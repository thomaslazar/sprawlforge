import { describe, expect, it } from 'vitest'
import { culverts } from './water'

describe('stream culverts', () => {
  const line = [{ x: 0, y: 0 }, { x: 300, y: 0 }]
  const inX = (a: number, b: number) => (p: { x: number }) => p.x >= a && p.x < b
  it('buries the stretch under built lots, a street gap between two buried stretches too, leaves green and unbuilt open', () => {
    const r = culverts(line, (p) => inX(50, 120)(p) || inX(130, 200)(p), inX(200, 250))
    expect(r.map((x) => x.buried)).toEqual([false, true, false])
    expect(r[1].pts[0].x).toBeGreaterThan(40); expect(r[1].pts.at(-1)!.x).toBeLessThan(210)
    expect(r[1].pts.at(-1)!.x).toBeGreaterThan(195) // the gap at 120-130 did not split the culvert
  })
  it('a stream with no built lot beside it stays one open run', () => {
    expect(culverts(line, () => false, () => false)).toHaveLength(1)
  })
})
