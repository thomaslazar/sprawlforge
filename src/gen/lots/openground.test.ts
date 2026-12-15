import { describe, expect, it } from 'vitest'
import { pointInRings, type Pt } from '../geometry'
import { openGround } from './openground'

const sq = (x: number, y: number, w: number, h: number): Pt[] => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]

describe('openGround', () => {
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
