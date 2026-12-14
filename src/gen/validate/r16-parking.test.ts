import { describe, expect, it } from 'vitest'
import type { Lot, ParkingLayout, SectorModel } from '../types'
import { emptyModel, withRoad } from './fixture'
import { validate } from '.'

const run = (m: SectorModel) => validate(m, { rules: ['R16'] })
const poly = [{ x: 100, y: 100 }, { x: 114, y: 100 }, { x: 114, y: 120 }, { x: 100, y: 120 }]
// one bay 10 m long = 4 stalls
const bay = [{ x: 102, y: 102 }, { x: 112, y: 102 }, { x: 112, y: 104.5 }, { x: 102, y: 104.5 }]
const lot = (stalls: number, entries = [[{ x: 100, y: 100 }, { x: 114, y: 100 }, { x: 114, y: 99 }, { x: 100, y: 99 }]]): Lot => ({
  id: 'L1', blockId: 'B', poly, kind: 'parking', buildingIds: [],
  layout: { stalls, angle: 0, bays: [bay], aisles: [], lanes: [], walkways: [], islands: [], entries, servesIds: [], kind: 'lot' } as ParkingLayout,
})
const withParked = (l: Lot, street: number) => withRoad({ ...emptyModel(1000), lots: [l] }, 's', [{ x: 0, y: street }, { x: 500, y: street }])

describe('R16 parking', () => {
  it('passes an empty map', () => expect(run(emptyModel())).toEqual([]))
  it('passes a lot whose stalls are drawn and whose entry opens on a street', () => expect(run(withParked(lot(4), 95))).toEqual([]))
  it('flags stalls counted other than drawn', () => {
    const bad = run(withParked(lot(5), 95))
    expect(bad).toHaveLength(1)
    expect(bad[0]).toMatchObject({ rule: 'R16', severity: 'error', ids: ['L1'] })
  })
  it('warns on a lot with no entry near any road', () => {
    const bad = run(withParked(lot(4), 600))
    expect(bad).toHaveLength(1)
    expect(bad[0].severity).toBe('warn')
  })
  it('flags an underground building in a block that draws a lot', () => {
    const m = withParked(lot(4), 95)
    const b = { id: 'b', blockId: 'B', districtId: 'D', footprint: poly, shape: 'A1', lotId: 'x', parking: 'underground' as const }
    expect(run({ ...m, buildings: [b] })).toHaveLength(1)
  })
})
