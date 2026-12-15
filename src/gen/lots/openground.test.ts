import { describe, expect, it } from 'vitest'
import { intersection } from '../clip'
import { pointInRings, type Pt } from '../geometry'
import { openGround } from './openground'

const sq = (x: number, y: number, w: number, h: number): Pt[] => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]

describe('openGround', () => {
  it('a lot that touches the outline at one vertex stays out of every piece', () => {
    const diamond: Pt[] = [{ x: 100, y: 0 }, { x: 140, y: 40 }, { x: 100, y: 80 }, { x: 60, y: 40 }]
    const g = openGround(sq(0, 0, 200, 200), [diamond], 0, [])
    expect(g.length).toBeGreaterThan(0)
    expect(g.some((poly) => pointInRings({ x: 100, y: 40 }, [poly]))).toBe(false)
  })
  it('no piece overlaps a lot held inside the block, whatever lies round it', () => {
    const held = [sq(100, 100, 50, 30), sq(180, 150, 20, 20), sq(60, 200, 40, 40)]
    const area = (p: Pt[]) => Math.abs(p.reduce((t, q, i) => t + (p[(i + 1) % p.length].x - q.x) * (p[(i + 1) % p.length].y + q.y) / 2, 0))
    const g = openGround(sq(0, 0, 300, 300), held, 0, [])
    expect(g.length).toBeGreaterThan(0)
    for (const poly of g) for (const h of held) {
      const ov = intersection([[...poly, poly[0]].map((q) => [q.x, q.y] as [number, number])], [[...h, h[0]].map((q) => [q.x, q.y] as [number, number])])
      expect(ov.reduce((t, pg) => t + area(pg[0].map(([x, y]) => ({ x, y }))), 0)).toBeLessThan(0.5)
    }
  })
  it('keeps the ground round an island lot as pieces without a hole', () => {
    const g = openGround(sq(0, 0, 300, 300), [sq(120, 120, 60, 60)])
    expect(g.length).toBeGreaterThan(0)
    for (const poly of g) expect(poly.some((p) => p.x > 120.5 && p.x < 179.5 && p.y > 120.5 && p.y < 179.5)).toBe(false)
    expect(g.some((poly) => pointInRings({ x: 150, y: 150 }, [poly]))).toBe(false)
  })
  const block = sq(0, 0, 200, 200)
  it('is the hole in the middle of a block, off the outline and off the lots', () => {
    // lots along the bottom and the left, nothing in the middle
    const g = openGround(block, [sq(0, 0, 200, 40), sq(0, 40, 40, 160)])
    expect(g.length).toBeGreaterThan(0)
    for (const poly of g) for (const p of poly) { expect(p.x).toBeGreaterThanOrEqual(11.9); expect(p.y).toBeGreaterThanOrEqual(39.9); expect(p.x).toBeLessThanOrEqual(188.1); expect(p.y).toBeLessThanOrEqual(188.1) }
    expect(g.some((poly) => pointInRings({ x: 120, y: 120 }, [poly]))).toBe(true)
  })
  it('leaves nothing where lots fill the block, a sliver, or a piece round a lot', () => {
    expect(openGround(block, [sq(0, 0, 200, 200)])).toEqual([])
    expect(openGround(sq(0, 0, 200, 20), [])).toEqual([]) // a strip narrower than twice the 12 m setback: nothing left
  })
})
