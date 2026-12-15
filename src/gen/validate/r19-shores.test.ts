import { describe, expect, it } from 'vitest'
import type { ShoreSlice } from '../types'
import { emptyModel, withWater } from './fixture'
import { validate } from '.'

const P = (x: number, y: number) => ({ x, y })
const run = (m: ReturnType<typeof emptyModel>) => validate(m, { rules: ['R19'] })
const shore = (id: string, ...line: ReturnType<typeof P>[]): ShoreSlice => ({ id, bodyId: 'W', line, type: 'quay' })
const withShores = (m: ReturnType<typeof emptyModel>, ...s: ShoreSlice[]) => ({ ...m, terrain: { ...m.terrain, shores: [...m.terrain.shores, ...s] } })
const lake = [P(100, 100), P(300, 100), P(300, 300), P(100, 300)]

describe('R19 shores', () => {
  it('passes an empty map', () => expect(validate(emptyModel())).toEqual([]))
  it('passes slices that meet end to end, and ends on the frame', () => {
    const m = withShores(emptyModel(), shore('C0', P(0, 200), P(100, 100)), shore('C1', P(100, 100), P(100, 300)), shore('C2', P(100, 300), P(0, 400)))
    expect(run(m)).toEqual([])
  })
  it('flags a slice end in the open', () => {
    const v = run(withShores(emptyModel(), shore('C0', P(0, 200), P(100, 100))))
    expect(v).toHaveLength(1)
    expect(v[0]).toMatchObject({ rule: 'R19', ids: ['C0'] })
  })
  it('flags a shore line over open water, not one along its edge', () => {
    const m = withWater(emptyModel(), lake)
    expect(run(withShores(m, shore('C0', P(150, 200), P(250, 200)))).filter((x) => x.msg.includes('open water'))).toHaveLength(1)
    expect(run(withShores(m, shore('C0', P(100, 100), P(300, 100)))).filter((x) => x.msg.includes('open water'))).toEqual([])
  })
  it('flags a spike, not a right angle', () => {
    const spike = run(withShores(emptyModel(), shore('C0', P(0, 100), P(100, 100), P(0, 110))))
    expect(spike.filter((x) => x.msg.includes('spike'))).toHaveLength(1)
    expect(run(withShores(emptyModel(), shore('C0', P(0, 100), P(100, 100), P(100, 200)))).filter((x) => x.msg.includes('spike'))).toEqual([])
  })
  it('flags a sliver island and a sliver water ring', () => {
    const isl = (id: string) => withShores(emptyModel(), shore(id + '_0', P(100, 100), P(300, 100), P(300, 100.2), P(100, 100.2)))
    expect(run(isl('I1')).filter((x) => x.msg.includes('narrower'))).toHaveLength(1)
    expect(run(withWater(emptyModel(), [P(100, 100), P(300, 100), P(300, 100.4), P(100, 100.4)])).filter((x) => x.msg.includes('narrower'))).toHaveLength(1)
    expect(run(withWater(emptyModel(), lake))).toEqual([])
  })
})
