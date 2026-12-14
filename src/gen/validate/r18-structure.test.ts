import { describe, expect, it } from 'vitest'
import type { SectorModel } from '../types'
import { emptyModel, withRoad } from './fixture'
import { validate } from '.'

const run = (m: SectorModel) => validate(m, { rules: ['R18'] })
const hw = (crossings: object[]) => withRoad(emptyModel(), 'H1-1', [{ x: 0, y: 100 }, { x: 500, y: 100 }], { class: 'highway', width: 32, name: 'H', crossings: crossings as never })
const ramp = (m: SectorModel, id: string, name: string | null) => withRoad(m, id, [{ x: 0, y: 0 }, { x: 50, y: 50 }], { class: 'ramp', name })

describe('R18 structure', () => {
  it('passes an empty map', () => expect(run(emptyModel())).toEqual([]))
  it('flags a named ramp', () => {
    expect(run(ramp(emptyModel(), 'R1', 'Ramp Road'))).toHaveLength(1)
    expect(run(ramp(emptyModel(), 'R1', null))).toEqual([])
  })
  it('flags a ramp count that does not match the interchanges', () => {
    const ic = { roadId: 'A', at: 0.5, kind: 'over', interchange: true }
    expect(run(hw([ic]))).toHaveLength(1) // 4 ramps wanted, none drawn
    const four = ['R1', 'R2', 'R3', 'R4'].reduce((m, id) => ramp(m, id, null), hw([ic]))
    expect(run(four)).toEqual([])
  })
  it('flags the pieces of one road under two names', () => {
    const m = withRoad(withRoad(emptyModel(), 'A1-1', [{ x: 0, y: 5 }, { x: 50, y: 5 }], { class: 'arterial', name: 'X' }), 'A1-b1', [{ x: 50, y: 5 }, { x: 90, y: 5 }], { class: 'arterial', name: 'Y', bridge: true })
    expect(run(m)).toHaveLength(1)
  })
  it('flags an arterial that ends near the highway but not on it', () => {
    const m = hw([])
    const near = withRoad(m, 'A1', [{ x: 250, y: 300 }, { x: 250, y: 120 }], { class: 'arterial', name: 'A' })
    expect(run(near)).toHaveLength(1)
  })
})
