import { describe, expect, it } from 'vitest'
import type { SectorModel } from '../types'
import { emptyModel, withRoad } from './fixture'
import { validate } from '.'

const run = (m: SectorModel) => validate(m, { rules: ['R12'] })
const art = (m: SectorModel, id: string, pts: [number, number][]) => withRoad(m, id, pts.map(([x, y]) => ({ x, y })), { class: 'arterial', name: 'A' })
const base = () => art(emptyModel(), 'A1', [[0, 250], [500, 250]])
const hwWith = (m: SectorModel, c: object) => withRoad(m, 'H1-1', [{ x: 0, y: 100 }, { x: 500, y: 100 }], { class: 'highway', width: 32, name: 'H', crossings: [c as never] })

describe('R12 junction angles', () => {
  it('passes an empty map', () => expect(run(emptyModel())).toEqual([]))
  it('warns on an arterial end merging at 10 degrees, not at 90', () => {
    const acute = run(art(base(), 'A2', [[400, 280], [200, 250]]))
    expect(acute).toHaveLength(1)
    expect(acute[0]).toMatchObject({ rule: 'R12', severity: 'warn', ids: ['A2'] })
    expect(run(art(base(), 'A2', [[200, 400], [200, 250]]))).toEqual([])
  })
  it('passes an end that carries on the other road in the same direction', () => {
    expect(run(art(art(emptyModel(), 'A1', [[100, 250], [300, 250]]), 'A2', [[300, 250], [450, 290]]))).toEqual([])
  })
  it('warns on a tee under 45 degrees to the highway, not at right angles', () => {
    const tee = { roadId: 'A2', at: 0.3, kind: 'over', interchange: false, tee: true }
    const slant = withRoad(hwWith(emptyModel(), tee), 'A2', [{ x: 400, y: 300 }, { x: 150, y: 100 }], { class: 'arterial', name: 'A' })
    expect(run(slant)).toHaveLength(1)
    const square = withRoad(hwWith(emptyModel(), tee), 'A2', [{ x: 150, y: 300 }, { x: 150, y: 100 }], { class: 'arterial', name: 'A' })
    expect(run(square)).toEqual([])
  })
})
