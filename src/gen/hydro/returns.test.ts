import { describe, expect, it } from 'vitest'
import type { Polygon } from '../clip'
import type { ShoreSlice } from '../types'
import { quayReturns } from './returns'

const land: Polygon[] = [[[[0, 0], [200, 0], [200, 100], [0, 100], [0, 0]]]] // land y 0..100, water below zero
const sl = (id: string, type: ShoreSlice['type'], line: [number, number][]): ShoreSlice => ({ id, bodyId: 'b', type, line: line.map(([x, y]) => ({ x, y })) })

describe('quayReturns', () => {
  it('a quay that ends on a beach turns 8 m inland, square to the wall', () => {
    const r = quayReturns([sl('q', 'quay', [[0, 0], [100, 0]]), sl('b', 'beach', [[100, 0], [200, 0]])], land)
    expect(r).toEqual([[{ x: 100, y: 0 }, { x: 100, y: 8 }]])
  })
  it('works on the start of a line too, and from the other side of the water', () => {
    const r = quayReturns([sl('b', 'riprap', [[0, 100], [100, 100]]), sl('q', 'quay', [[100, 100], [200, 100]])], land)
    expect(r).toEqual([[{ x: 100, y: 100 }, { x: 100, y: 92 }]])
  })
  it('no return where quay meets quay, or at a free end', () => {
    expect(quayReturns([sl('a', 'quay', [[0, 0], [100, 0]]), sl('b', 'basin', [[100, 0], [200, 0]])], land)).toEqual([])
    expect(quayReturns([sl('a', 'quay', [[0, 0], [100, 0]])], land)).toEqual([])
  })
})
