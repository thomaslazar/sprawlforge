import { describe, expect, it } from 'vitest'
import { REF, sector } from '../../test/sector.mjs'
import { validate } from '.'

describe('validate speed', () => {
  it('checks the 4 km arcology map with every rule in under 1 s', () => {
    const m = sector(REF.arcology)
    const run = () => { const t = performance.now(); validate(m); return performance.now() - t }
    // best of five: the first runs pay the JIT (a browser session pays it once too), and files run in parallel
    expect(Math.min(run(), run(), run(), run(), run())).toBeLessThan(1000)
  }, 120000)
})
