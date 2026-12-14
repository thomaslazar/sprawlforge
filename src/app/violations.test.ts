import { describe, expect, it } from 'vitest'
import { REF, sector } from '../test/sector.mjs'
import { validate, type Violation } from '../gen/validate'
import { MARKER_CAP, markersSvg, violationMarkers, violationSummary } from './violations'

const v = (rule: string, severity: 'error' | 'warn', x: number): Violation => ({ rule, severity, at: { x, y: 2 }, ids: [], msg: '' })

describe('violation overlay helpers', () => {
  const list = [v('R07', 'warn', 1), v('R01', 'error', 2), v('R01', 'error', 3)]
  it('sorts errors first', () => {
    expect(violationMarkers(list).map((m) => m.severity)).toEqual(['error', 'error', 'warn'])
  })
  it('summarises in the greppable format', () => {
    expect(violationSummary(list)).toBe('validate: 2 errors, 1 warns (R07 1, R01 2)')
    expect(violationSummary([])).toBe('validate: 0 errors, 0 warns')
  })
  it('caps the drawn markers', () => {
    const many = Array.from({ length: MARKER_CAP + 5 }, (_, i) => v('R01', 'error', i))
    const svg = markersSvg(many, 4000)
    expect(svg.match(/data-violation/g)).toHaveLength(MARKER_CAP)
    expect(svg).toContain('+5 more')
  })
})

describe('validate on a 6 km map', () => {
  it('runs in a few seconds (budget 1.5 s: reported, not gated; it runs in the worker)', () => {
    const m = sector({ ...REF.inland, size: 6 })
    const best = Math.min(...[0, 1, 2].map(() => { const t = performance.now(); validate(m); return performance.now() - t }))
    console.log(`validate 6 km: ${best.toFixed(0)} ms`)
    expect(best).toBeLessThan(8000) // catches an accidental quadratic loop
  }, 300000)
})
