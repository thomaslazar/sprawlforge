import { describe, expect, it } from 'vitest'
import { cropToWindow } from './overscan'
import type { SectorModel } from '../types'

const sq = (x: number, y: number, w: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + w }, { x, y: y + w }]

describe('cropToWindow', () => {
  it('keeps the district a kept block names, even when the district polygon is off the window', () => {
    const m = {
      terrain: { water: [], land: [], bodies: [], reaches: [], streams: [], shores: [] },
      blocks: [{ id: 'B1', districtId: 'D1', footprint: sq(190, 190, 20) }],
      districts: [{ id: 'D1', poly: sq(-500, -500, 100) }, { id: 'D2', poly: sq(-500, -500, 100) }],
      roads: [], buildings: [], lots: [], pois: [], piers: [], compounds: [], landmarks: [], arcologies: [], megablocks: [], parks: [],
    } as unknown as SectorModel
    expect(cropToWindow(m, 1000, 200).districts.map((d) => d.id)).toEqual(['D1'])
  })
})
