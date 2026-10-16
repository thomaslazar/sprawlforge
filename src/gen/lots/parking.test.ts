import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../rng'
import { ZONE_TYPES, type ZoneType } from '../types'
import { CAP_SHARE, K_OF_USE, PARK_ODDS, parkPlan, parkingMode, useK } from './parking'
import type { DensityClass } from './shapes'
import { USES } from './uses'

describe('parking budget', () => {
  it('budget table rows sum to 100', () => { for (const z of ZONE_TYPES) for (const d of ['sparse', 'dense', 'packed'] as const) expect(PARK_ODDS[z][d].reduce((a, b) => a + b, 0), `${z} ${d}`).toBe(100) }) // T1
  it('skipped styles draw nothing', () => {
    for (const f of ['plaza', 'megablock', 'compound', 'garage'] as const) { const r = mulberry32(5); expect(parkingMode('industrial', 'dense', f, false, r)).toBe('none'); expect(r.next()).toBe(mulberry32(5).next()) }
    expect(parkingMode('industrial', 'dense', 'bigbox', true, mulberry32(5))).toBe('none')
  })
  it('residential sparse never parks underground, slum mostly not at all', () => {
    const draw = (z: ZoneType, d: DensityClass) => Array.from({ length: 1000 }, (_, s) => parkingMode(z, d, 'rows', false, mulberry32(s)))
    expect(draw('residential', 'sparse')).not.toContain('underground')
    expect(draw('slum', 'dense').filter((m) => m === 'none').length).toBeGreaterThan(800)
  })
  it('use factor by the fabric use list', () => {
    expect(useK('bigbox', 'industrial')).toBe(0.5); expect(useK('shophouse', 'corp')).toBe(2.5); expect(useK('podium', 'corp')).toBeCloseTo(1.75, 9)
    for (const t of Object.values(USES)) for (const names of Object.values(t)) for (const n of names!) expect(K_OF_USE[n], n).toBeDefined()
    expect(CAP_SHARE.slum).toBe(0.15)
  })
  it('demand, cap and minimum', () => {
    expect(parkPlan(4000, 10000, 'bigbox', 'industrial', mulberry32(1))!.area).toBe(500)
    const p = parkPlan(20000, 2000, 'shophouse', 'residential', mulberry32(1))!
    expect(p.area).toBe(400); expect(p.capArea).toBe(400); expect(p.street).toBe(false)
    expect(parkPlan(1000, 1000, 'rows', 'residential', mulberry32(1))).toBeNull()
    expect(parkPlan(1000, 1000, 'villas', 'residential', mulberry32(1))).not.toBeNull()
    expect(parkPlan(4000, 10000, 'shophouse', 'entertainment', mulberry32(1))!.street).toBe(true)
  })
})
