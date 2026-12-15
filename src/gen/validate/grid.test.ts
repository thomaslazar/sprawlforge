import { describe, expect, it } from 'vitest'
import { GridIndex } from './grid'

describe('GridIndex', () => {
  it('query returns exactly the ids whose bbox intersects', () => {
    const g = new GridIndex(10)
    g.add('a', { x: 0, y: 0, w: 5, h: 5 })
    g.add('b', { x: 8, y: 8, w: 30, h: 30 }) // spans cells
    g.add('c', { x: 100, y: 100, w: 1, h: 1 })
    g.add('d', { x: 6, y: 0, w: 1, h: 1 }) // same cell as a, no overlap with the query
    expect(g.query({ x: 1, y: 1, w: 2, h: 2 }).sort()).toEqual(['a'])
    expect(g.query({ x: 20, y: 20, w: 1, h: 1 })).toEqual(['b'])
    expect(g.query({ x: 4, y: 4, w: 5, h: 5 }).sort()).toEqual(['a', 'b'])
    expect(g.query({ x: 200, y: 200, w: 1, h: 1 })).toEqual([])
  })
})
