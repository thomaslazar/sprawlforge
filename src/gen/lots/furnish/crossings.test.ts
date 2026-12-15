import { describe, expect, it } from 'vitest'
import type { Pt } from '../../geometry'
import { pointInRings } from '../../geometry'
import type { HighwaySegment, Road } from '../../types'
import { crossings } from './crossings'

const sq = (x: number, y: number, w: number, h: number): Pt[] => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]
// a 300 x 200 m park split by a road at y = 100 (6 m wide) into two lots of 1.4 ha each
const ring = sq(0, 0, 300, 200)
const lots = [{ id: 'a', poly: sq(5, 5, 290, 86) }, { id: 'b', poly: sq(5, 109, 290, 86) }]
const road = (cls: Road['class'], segments?: HighwaySegment[]): Road => ({ id: 'r', class: cls, points: [{ x: -50, y: 100 }, { x: 350, y: 100 }], width: 6, name: null, segments })
const deck = (level: HighwaySegment['level']): HighwaySegment[] => [{ from: 0, to: 1, level, districtId: 'D', transition: false }]

describe('crossings', () => {
  it('puts one footbridge across an arterial, its ends in both parts', () => {
    const r = crossings({ ring, size: 'neighbourhood' }, [road('arterial')], lots)
    expect(r).toHaveLength(1)
    expect(r[0].item.kind).toBe('footbridge')
    const [a, b] = r[0].item.ring
    expect([a, b].map((p) => lots.findIndex((l) => pointInRings(p, [l.poly]))).sort()).toEqual([0, 1])
  })
  it('puts nothing across an at-grade highway, an underpass under a deck', () => {
    expect(crossings({ ring, size: 'city' }, [road('highway', deck('ground'))], lots)).toEqual([])
    expect(crossings({ ring, size: 'city' }, [road('highway', deck('elevated'))], lots).map((c) => c.item.kind)).toEqual(['underpass'])
  })
  it('puts nothing in a region no road crosses, a pocket park, or a part under 1 ha', () => {
    expect(crossings({ ring, size: 'neighbourhood' }, [{ ...road('arterial'), points: [{ x: -50, y: 400 }, { x: 350, y: 400 }] }], lots)).toEqual([])
    expect(crossings({ ring, size: 'pocket' }, [road('arterial')], lots)).toEqual([])
    expect(crossings({ ring, size: 'neighbourhood' }, [{ ...road('arterial'), points: [{ x: -50, y: 20 }, { x: 350, y: 20 }] }], lots)).toEqual([])
  })
})
