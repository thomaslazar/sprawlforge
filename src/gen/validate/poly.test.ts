import { describe, expect, it } from 'vitest'
import { mayOverlap, overlapArea } from './poly'

describe('overlap of rings sharing their outline', () => {
  // a thin concave ring: the centroid falls outside and no vertex tests strictly inside itself
  const ring = [[1086.109, 1308.648], [1086.109, 1720.856], [1098.726, 1749.153], [1113.429, 1757.614], [1113.514, 1757.67], [1114.173, 1758.328], [1115.944, 1759.062], [1125.814, 1764.742], [1130.484, 1765.021], [1127.333, 1792.905], [1127.497, 1886.305], [1081.827, 1886.305], [1081.827, 1234.507]]
    .map(([x, y]) => ({ x, y }))
  it('a concave ring against itself overlaps', () => {
    expect(mayOverlap(ring, ring)).toBe(true)
    expect(overlapArea(ring, ring)).toBeGreaterThan(1000)
  })
})
