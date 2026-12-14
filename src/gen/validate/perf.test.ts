import { describe, expect, it } from 'vitest'
import { REF, sector } from '../../test/sector.mjs'
import { RULES, validate } from '.'
import { GridIndex } from './grid'

describe('validate speed', () => {
  it('checks the 4 km arcology map with every rule in under 3 s (the budget is 1 s: reported, not gated)', () => {
    const m = sector(REF.arcology)
    const run = () => { const t = performance.now(); validate(m); return performance.now() - t }
    const best = Math.min(run(), run())
    console.log(`validate 4 km arcology: ${best.toFixed(0)} ms (budget 1000)`)
    const ctx = { grid: new GridIndex(64), sizeM: m.meta.sizeM }
    console.log('validate per rule (ms): ' + RULES.map((r) => { const t = performance.now(); r.check(m, ctx); return `${r.id} ${(performance.now() - t).toFixed(0)}` }).join(', '))
    // a gate at the budget flaked under parallel load; this catches an accidental quadratic loop
    expect(best).toBeLessThan(3000)
  }, 120000)
})
