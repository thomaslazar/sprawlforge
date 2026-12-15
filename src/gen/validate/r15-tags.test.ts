import { describe, expect, it } from 'vitest'
import type { SectorModel } from '../types'
import { emptyModel } from './fixture'
import { validate } from '.'

const run = (m: SectorModel) => validate(m, { rules: ['R15'] })
const tagged = (t: Partial<SectorModel['terrain']>) => { const m = emptyModel(); return { ...m, terrain: { ...m.terrain, ...t } } }

describe('R15 tags', () => {
  it('passes an empty map', () => expect(run(emptyModel())).toEqual([]))
  it('warns on a coastal tag with no sea, a river tag with no river, a lakes tag with no lake', () => {
    for (const t of [{ landform: 'coastal' }, { river: true }, { lakes: true }] as const) {
      const w = run(tagged(t))
      expect(w).toHaveLength(1)
      expect(w[0]).toMatchObject({ rule: 'R15', severity: 'warn' })
    }
  })
  it('passes a coastal tag with a sea body', () => {
    const poly = [[[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]]] as [number, number][][]
    expect(run(tagged({ landform: 'coastal', bodies: [{ id: 'S', kind: 'sea', poly, name: 'S' }], water: [poly] }))).toEqual([])
  })
})
