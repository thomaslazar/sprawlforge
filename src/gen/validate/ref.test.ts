import { describe, expect, it } from 'vitest'
import { REF, sector } from '../../test/sector.mjs'
import { validate } from '.'

// The blocking validate gate: every error rule holds on the REF maps. Deterministic, so a red run is a real
// regression from this change; random maps only report (random.test.ts).
describe('validate on the REF maps', () => {
  for (const id of Object.keys(REF)) it(id, () => {
    const errors = validate(sector(REF[id as keyof typeof REF])).filter((v) => v.severity === 'error')
    expect(errors.map((v) => `${v.rule} ${v.msg}`), `REF.${id}`).toEqual([])
  }, 180_000)
})
