import { describe, expect, it } from 'vitest'
import type { SectorModel } from '../types'
import { emptyModel, withRoad } from './fixture'
import { validate } from '.'

const run = (m: SectorModel) => validate(m, { rules: ['R11'] })
const art = (m: SectorModel, id: string, pts: [number, number][]) => withRoad(m, id, pts.map(([x, y]) => ({ x, y })), { class: 'arterial', name: 'A' })

describe('R11 dangling ends', () => {
  it('passes an empty map', () => expect(run(emptyModel())).toEqual([]))
  it('warns on an arterial that ends in the open, not one that meets another', () => {
    const lone = art(emptyModel(), 'A1', [[100, 250], [400, 250]])
    expect(run(lone).map((x) => x.severity)).toEqual(['warn', 'warn'])
    const tee = art(art(emptyModel(), 'A1', [[100, 250], [400, 250]]), 'A2', [[100, 100], [100, 250]])
    expect(run(tee).filter((x) => x.ids[0] === 'A2')).toHaveLength(1) // its free end at (100, 100) only
  })
  it('passes an arterial that runs to the window edge', () => {
    expect(run(art(emptyModel(), 'A1', [[0, 250], [500, 250]]))).toEqual([])
  })
  it('warns on an arterial end that touches another road again within 120 m', () => {
    const m = art(art(emptyModel(), 'A1', [[100, 250], [400, 250]]), 'A2', [[100, 330], [100, 300], [130, 300], [130, 252]])
    expect(run(m).some((x) => x.ids[0] === 'A2' && x.msg.includes('tail'))).toBe(true)
  })
  it('warns on a street end 20 m short of a frontage road', () => {
    const m = withRoad(withRoad(emptyModel(), 'F1-1', [{ x: 100, y: 250 }, { x: 400, y: 250 }], { name: 'F' }), 's', [{ x: 250, y: 100 }, { x: 250, y: 230 }])
    // the frontage needs a highway to be recognised: without one the rule has nothing to check
    expect(run(m)).toEqual([])
    const hw = withRoad(m, 'H1-1', [{ x: 0, y: 450 }, { x: 500, y: 450 }], { class: 'highway', width: 32, name: 'H' })
    expect(run(hw).filter((x) => x.ids[0] === 's')).toHaveLength(1)
  })
})
