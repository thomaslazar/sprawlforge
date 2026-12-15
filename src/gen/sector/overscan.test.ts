import { describe, expect, it } from 'vitest'
import { cropToWindow } from './overscan'
import type { SectorModel } from '../types'
import { slabDetails } from '../lots/zeilen'
import * as trig from '../math'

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

  it('counts a slab\'s stairs on the footprint the shift leaves', () => {
    // a 40 m slab whose long edge is 20 m x 2 to the ulp in the frame and a hair under it once the frame is shifted
    const footprint = [{ x: 54.151648665273925, y: 101.33004034015218 }, { x: 14.153766812048831, y: 100.9184006245674 }, { x: 14.287549719613887, y: 87.91908902226925 }, { x: 54.28543157283898, y: 88.33072873785403 }]
    const m = {
      terrain: { water: [], land: [], bodies: [], reaches: [], streams: [], shores: [] },
      blocks: [{ id: 'B1', districtId: 'D1', footprint: sq(0, 0, 900) }], districts: [{ id: 'D1', poly: sq(0, 0, 900) }],
      roads: [], buildings: [{ id: 'b', blockId: 'B1', districtId: 'D1', footprint, shape: 'A3', lotId: 'L', entrance: 0, details: slabDetails(footprint, 'A3', 0) }],
      lots: [], pois: [], piers: [], compounds: [], landmarks: [], arcologies: [], megablocks: [], parks: [],
    } as unknown as SectorModel
    const [b] = cropToWindow(m, 1000, 200).buildings, [p, q] = b.footprint, e = trig.hypot(q.x - p.x, q.y - p.y)
    const onEdge = b.details!.filter((r) => r.every((v) => Math.abs((q.x - p.x) * (p.y - v.y) - (p.x - v.x) * (q.y - p.y)) / e <= 2.05))
    expect(onEdge.length).toBe(Math.floor(e / 20))
  })
})
