import { sector } from '../test/sector.mjs'
import { describe, expect, it } from 'vitest'
import { resolveTerrain } from '../gen/hydro/tags'
import type { SectorParams } from '../gen/types'
import { DEFAULT_PARAMS, TAG_GROUPS, materializeTags, normalizeTags, resolveTags } from './tags'

describe('green tag', () => {
  it('leafy and barren set greenery, none leaves it to the generator', () => {
    expect(resolveTags(['leafy']).greenery).toBe(0.85)
    expect(resolveTags(['barren']).greenery).toBe(0.15)
    expect(resolveTags([]).greenery).toBeUndefined()
  })
})

describe('resolveTags', () => {
  it('empty tags = defaults', () => {
    expect(resolveTags([])).toEqual(DEFAULT_PARAMS)
  })

  it('resolves one tag per group to exact numerics', () => {
    expect(resolveTags(['coastal', 'large', 'packed', 'corp-run', 'lively', 'piers'])).toEqual({
      landform: 'coastal',
      river: false,
      lakes: false,
      islands: false,
      size: 6,
      density: 0.9,
      corpDominance: 0.85,
      poiDensity: 0.7,
      irregularity: 0.5,
      piers: true,
      arcology: false,
      megablock: false,
    })
  })

  it('last tag of a group wins', () => {
    expect(resolveTags(['small', 'large']).size).toBe(6)
  })

  it('ignores unknown tags', () => {
    expect(resolveTags(['nonsense'])).toEqual(DEFAULT_PARAMS)
  })

  it('river, lakes and a landform all stage together (the estuary combo)', () => {
    expect(resolveTags(['coastal', 'river', 'lakes'])).toEqual({
      ...DEFAULT_PARAMS,
      landform: 'coastal',
      river: true,
      lakes: true,
    })
  })
})

describe('landmark toggles', () => {
  it('tags map to params, keep as free toggles, default off', () => {
    expect(resolveTags(['arcology', 'megablock'])).toEqual({ ...DEFAULT_PARAMS, arcology: true, megablock: true })
    expect(DEFAULT_PARAMS).toMatchObject({ arcology: false, megablock: false })
    expect(normalizeTags(['inland', 'arcology', 'megablock'])).toEqual(['inland', 'arcology', 'megablock'])
  })
  it('parkground forces the arcology ground, stays a free toggle, is never materialized', () => {
    expect(resolveTags(['parkground'])).toEqual({ ...DEFAULT_PARAMS, arcologyGround: 'park' })
    expect(DEFAULT_PARAMS).not.toHaveProperty('arcologyGround')
    expect(normalizeTags(['inland', 'parkground'])).toEqual(['inland', 'parkground'])
    for (const seed of [1, 2, 42, 999]) expect(materializeTags(seed, [])).not.toContain('parkground')
  })
})

describe('normalizeTags', () => {
  it('keeps at most one tag per group (last wins), keeps free toggles, drops unknowns', () => {
    expect(normalizeTags(['small', 'large', 'piers', 'nonsense'])).toEqual(['large', 'piers'])
  })

  it('empty input yields empty output', () => {
    expect(normalizeTags([])).toEqual([])
  })

  it('keeps river, lakes and coastal all staged together', () => {
    expect(normalizeTags(['coastal', 'river', 'lakes'])).toEqual(
      expect.arrayContaining(['coastal', 'river', 'lakes']),
    )
    expect(normalizeTags(['coastal', 'river', 'lakes']).length).toBe(3)
  })
})

describe('materializeTags', () => {
  const groupOf = (tag: string) =>
    Object.entries(TAG_GROUPS).find(([, m]) => (m as readonly string[]).includes(tag))?.[0]

  it('always yields exactly one tag per exclusion group', () => {
    for (const seed of [1, 2, 42, 999]) {
      const result = materializeTags(seed, [])
      for (const group of Object.keys(TAG_GROUPS)) {
        expect(result.filter((t) => groupOf(t) === group).length, `${group}@${seed}`).toBe(1)
      }
    }
  })

  it('is deterministic and idempotent', () => {
    const once = materializeTags(7, [])
    expect(materializeTags(7, [])).toEqual(once)
    expect(materializeTags(7, once)).toEqual(once)
  })

  it('staged tags are never overridden', () => {
    const result = materializeTags(3, ['coastal', 'small', 'quiet'])
    expect(result).toContain('coastal')
    expect(result).toContain('small')
    expect(result).toContain('quiet')
  })

  it('group rolls are independent: staging one group never shifts another', () => {
    const bare = materializeTags(11, [])
    const withSize = materializeTags(11, ['large'])
    const density = (tags: string[]) => tags.find((t) => groupOf(t) === 'density')
    const power = (tags: string[]) => tags.find((t) => groupOf(t) === 'power')
    expect(density(withSize)).toBe(density(bare))
    expect(power(withSize)).toBe(power(bare))
  })

  it('terrain materialization matches the generator resolution', () => {
    const seed = 1
    const { landform, river, lakes, islands } = resolveTerrain({
      ...DEFAULT_PARAMS, seed, pack: '', theme: '',
    } as SectorParams)
    const result = materializeTags(seed, [])
    expect(result).toContain(landform)
    expect(result.includes('river')).toBe(river)
    expect(result.includes('lakes')).toBe(lakes)
    expect(result.includes('islands')).toBe(islands)
  })

  it('partial: river staged with no landform gains a landform and keeps river', () => {
    const seed = 2
    const { landform } = resolveTerrain({
      ...DEFAULT_PARAMS, seed, pack: '', theme: '', river: true,
    } as SectorParams)
    const result = materializeTags(seed, ['river'])
    expect(result).toContain(landform)
    expect(result).toContain('river')
  })
})

describe('materialized tags drive generation honestly', () => {
  it('the generated terrain matches the materialized terrain tags', () => {
    // fast tier: the staged tags of REF.arcology, REF.river and REF.planned
    const cases: Array<[number, string]> = [[42, 'coastal,medium,dense,fringe,lively,mixed,river,arcology'], [426750495, 'inland,small,dense,balanced,quiet,sprawl,river'], [2268324149, 'coastal,medium,packed,balanced,quiet,planned']]
    for (const [seed, staged] of cases) {
      const tags = materializeTags(seed, staged.split(',').filter(Boolean) as Parameters<typeof materializeTags>[1])
      const params: SectorParams = { seed, pack: 'generic', theme: 'neon', ...resolveTags(tags) }
      const model = sector(params)
      expect(tags).toContain(model.terrain.landform)
      expect(tags.includes('river')).toBe(model.terrain.river)
      expect(tags.includes('lakes')).toBe(model.terrain.lakes)
      expect(tags.includes('islands')).toBe(model.terrain.islands)
    }
  }, 180000)
})

describe('streets tags', () => {
  it('streets tags set irregularity', () => {
    expect(resolveTags(['planned']).irregularity).toBe(0.15)
    expect(resolveTags(['mixed']).irregularity).toBe(0.5)
    expect(resolveTags(['sprawl']).irregularity).toBe(0.85)
    expect(resolveTags([]).irregularity).toBe(0.5)
  })

  it('streets tags are mutually exclusive, last wins', () => {
    expect(normalizeTags(['planned', 'sprawl'])).toEqual(['sprawl'])
  })

  it('materializeTags rolls a streets tag when none staged', () => {
    const out = materializeTags(42, ['coastal'])
    expect(out.filter((t) => ['planned', 'mixed', 'sprawl'].includes(t))).toHaveLength(1)
  })
})
