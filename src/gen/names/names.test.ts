import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../rng'
import { generateName, nameLandmarks } from './names'
import { getPack, packs } from './packs'
import { LANDMARK_KINDS } from '../types'

describe('generateName', () => {
  const tables = { adj: ['Neon', 'Iron'], noun: ['Heights', 'Row'] }
  it('fills placeholders deterministically', () => {
    expect(generateName('{adj} {noun}', tables, mulberry32(1)))
      .toBe(generateName('{adj} {noun}', tables, mulberry32(1)))
  })
  it('output contains only table words', () => {
    const n = generateName('{adj} {noun}', tables, mulberry32(2))
    const [a, b] = n.split(' ')
    expect(tables.adj).toContain(a)
    expect(tables.noun).toContain(b)
  })
  it('throws on unknown key', () => {
    expect(() => generateName('{nope}', tables, mulberry32(1))).toThrow()
  })
})

describe('nameLandmarks', () => {
  it('a single pattern gives equal names, no suffix', () => {
    const pack = { ...getPack('generic'), tables: { x: ['A'] }, landmarkPatterns: { ...getPack('generic').landmarkPatterns, park: ['{x} Park'] } }
    const names = nameLandmarks([{ kind: 'park' as const }, { kind: 'park' as const }, { kind: 'park' as const }], pack, mulberry32(1)).map((l) => l.name)
    expect(names).toEqual(['A Park', 'A Park', 'A Park'])
  })
  it('a duplicate is redrawn at most 5 times (R44): 6 draws in all', () => { // M9
    const pack = { ...getPack('generic'), tables: { x: ['A'] }, landmarkPatterns: { ...getPack('generic').landmarkPatterns, park: ['{x} Park'] } }
    const r = mulberry32(1), patterns = pack.landmarkPatterns.park
    let draws = 0
    const spy = { ...r, pick: <T,>(a: readonly T[]): T => { if (a === (patterns as unknown)) draws++; return r.pick(a) } }
    nameLandmarks([{ kind: 'park' as const }, { kind: 'park' as const }], pack, spy)
    expect(draws).toBe(1 + 6)
  })
})

describe('flavor packs', () => {
  it('ships generic and shadowrunish', () => {
    expect(Object.keys(packs).sort()).toEqual(['generic', 'shadowrunish'])
  })
  it('getPack falls back to generic', () => {
    expect(getPack('unknown').id).toBe('generic')
  })
  it('getPack falls back to generic for prototype-polluting ids', () => {
    expect(getPack('__proto__').id).toBe('generic')
  })
  for (const pack of Object.values(packs)) {
    it(`${pack.id}: every pattern placeholder resolves against its tables`, () => {
      const rng = mulberry32(3)
      const allPatterns = [
        ...pack.districtPatterns,
        ...pack.streetPatterns,
        ...pack.arcologyPatterns,
        ...pack.megablockPatterns,
        ...pack.compoundPatterns,
        ...pack.poiTypes.flatMap((p) => p.namePatterns),
        ...[...LANDMARK_KINDS, 'discounter' as const].flatMap((k) => pack.landmarkPatterns[k]),
      ]
      for (const pattern of allPatterns) {
        expect(() => generateName(pattern, pack.tables, rng)).not.toThrow()
      }
    })
    it(`${pack.id}: has landmark patterns and poi types`, () => {
      expect(pack.arcologyPatterns.length).toBeGreaterThanOrEqual(4)
      expect(pack.megablockPatterns.length).toBeGreaterThanOrEqual(4)
      const types = pack.poiTypes.map((p) => p.type)
      expect(types).toContain('arcology')
      expect(types).toContain('megablock')
      expect(types).toContain('corp_campus')
      expect(pack.compoundPatterns.length).toBeGreaterThanOrEqual(3)
    })
    it(`${pack.id}: every landmark kind has two name patterns`, () => {
      for (const k of [...LANDMARK_KINDS, 'discounter' as const]) expect(pack.landmarkPatterns[k].length, k).toBeGreaterThanOrEqual(2)
    })
    it(`${pack.id}: every zone type has at least one poi type`, () => {
      const zones = new Set(pack.poiTypes.flatMap((p) => p.zones))
      for (const z of ['corp', 'residential', 'slum', 'industrial', 'entertainment', 'docks'])
        expect(zones.has(z as never)).toBe(true)
    })
  }
})
