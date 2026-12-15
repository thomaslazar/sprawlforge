import { describe, expect, it } from 'vitest'
import type { Pt } from '../geometry'
import type { SectorModel } from '../types'
import { emptyModel, withBlock, withRoad } from './fixture'
import { validate } from '.'

const run = (m: SectorModel) => validate(m, { rules: ['R21'] })
const sq = (x: number, y: number, s: number): Pt[] => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }]
const park = (m: SectorModel) => { const b = withBlock(m, 'B1', sq(100, 100, 200)); return { ...b, blocks: b.blocks.map((x) => ({ ...x, style: 'park' as const })) } }

describe('R21 streets in parks', () => {
  it('passes an empty map', () => expect(run(emptyModel())).toEqual([]))
  it('flags a street through a park block', () => {
    const m = withRoad(park(emptyModel()), 'S1', [{ x: 50, y: 200 }, { x: 350, y: 200 }])
    expect(run(m).map((v) => v.severity)).toEqual(['error'])
  })
  it('passes an arterial crossing the park and a street on its edge', () => {
    const a = withRoad(park(emptyModel()), 'A1', [{ x: 50, y: 200 }, { x: 350, y: 200 }], { class: 'arterial', width: 14 })
    const e = withRoad(a, 'S1', [{ x: 50, y: 100 }, { x: 350, y: 100 }]) // its half width + 1 m (5.5) inside the edge at most
    expect(run(e)).toEqual([])
  })
  it('flags a street just past the half width plus 1 m inside the edge', () => {
    expect(run(withRoad(park(emptyModel()), 'S1', [{ x: 50, y: 106 }, { x: 350, y: 106 }])).length).toBe(1)
    expect(run(withRoad(park(emptyModel()), 'S1', [{ x: 50, y: 105 }, { x: 350, y: 105 }]))).toEqual([])
  })
})
