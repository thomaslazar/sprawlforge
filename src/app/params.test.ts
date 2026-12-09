import { describe, expect, it } from 'vitest'
import type { AppState } from './params'
import { firstLoadTags, stateFromSearch, stateToSearch } from './params'
import { materializeTags } from './tags'

describe('AppState codec', () => {
  it('round-trips', () => {
    const s: AppState = { seed: 4711, tags: ['coastal', 'large', 'piers'], pack: 'shadowrunish', theme: 'print' }
    expect(stateFromSearch(stateToSearch(s), 0)).toEqual(s)
  })

  it('round-trips the landmark toggles', () => {
    const s: AppState = { seed: 1, tags: ['inland', 'arcology', 'megablock'], pack: 'generic', theme: 'neon' }
    expect(stateFromSearch(stateToSearch(s), 0)).toEqual(s)
  })

  it('empty search uses fallback seed and no tags', () => {
    expect(stateFromSearch('', 123)).toEqual({ seed: 123, tags: [], pack: 'generic', theme: 'print' })
  })

  it('drops garbage tags', () => {
    const s = stateFromSearch('?seed=1&tags=nonsense,large,piers', 0)
    expect(s.tags).toEqual(['large', 'piers'])
  })

  it('ignores legacy numeric params entirely', () => {
    const s = stateFromSearch('?coast=1&density=0.7&size=8&corp=0.9&poi=0.9&terrain=coastal', 55)
    expect(s).toEqual({ seed: 55, tags: [], pack: 'generic', theme: 'print' })
  })

  it('omits tags param from url when empty', () => {
    expect(stateToSearch({ seed: 1, tags: [], pack: 'generic', theme: 'neon' })).not.toContain('tags')
  })
})

describe('firstLoadTags', () => {
  it('forces small only on a bare narrow URL', () => {
    expect(firstLoadTags('', true)).toEqual(['small'])
    expect(firstLoadTags('?', true)).toEqual(['small'])
    expect(firstLoadTags('', false)).toEqual([])
    expect(firstLoadTags('?seed=5', true)).toEqual([])
    expect(firstLoadTags('?tags=large', true)).toEqual([])
  })
  it('survives materialisation without a rolled size', () => {
    const t = materializeTags(7, firstLoadTags('', true))
    expect(t).toContain('small')
    expect(t).not.toContain('medium')
    expect(t).not.toContain('large')
  })
  it('honours a tags-only URL without a size tag', () => {
    expect(firstLoadTags('?tags=coastal', true)).toEqual([])
  })
  it('rolls every non-size group on narrow exactly as on wide', () => {
    const sizes = ['small', 'medium', 'large']
    for (const seed of [7, 42, 1234]) {
      const narrow = materializeTags(seed, firstLoadTags('', true)).filter((t) => !sizes.includes(t))
      const wide = materializeTags(seed, firstLoadTags('', false)).filter((t) => !sizes.includes(t))
      expect(narrow).toEqual(wide)
    }
  })
})
