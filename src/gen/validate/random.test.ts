import { describe, expect, it } from 'vitest'
import { FREE_TAGS, TAG_GROUPS } from '../../app/tags'
import { generateSector } from '../sector/generate'
import { validate } from '.'
import { randomParams, replayLine } from './randomParams'

describe('randomParams / replayLine', () => {
  it('replay line carries seed, size and tags', () => {
    const line = replayLine(randomParams(7))
    expect(line).toContain('--seed 7')
    expect(line).toMatch(/--size [24]/)
    expect(line).toMatch(/--tags \S+/)
  })
  it('is deterministic per seed and covers every tag over 200 seeds', () => {
    expect(randomParams(5)).toEqual(randomParams(5))
    const seen = new Set<string>()
    for (let s = 0; s < 200; s++) randomParams(s).tags.forEach((t) => seen.add(t))
    const all = [...Object.values(TAG_GROUPS).flat(), ...FREE_TAGS].filter((t) => t !== 'large') // maps are 2 or 4 km
    expect(all.filter((t) => !seen.has(t))).toEqual([])
  })
})

// A fresh random 2 km map per run (default 1: two maps pushed npm test over its time budget; VALIDATE_MAPS=N for more).
const env = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env
const randomInt = (n: number) => crypto.getRandomValues(new Uint32Array(1))[0] % n
const seeds = env.VALIDATE_SEEDS ? env.VALIDATE_SEEDS.split(',').map(Number)
  : Array.from({ length: Number(env.VALIDATE_MAPS ?? 1) }, () => randomInt(2 ** 31))
const sizes = (env.VALIDATE_SIZES ?? '2').split(',').map(Number) as (2 | 4)[]

describe('validate on random maps', () => {
  if (!seeds.length) it.skip('skipped: set VALIDATE_MAPS', () => {})
  seeds.forEach((seed, i) => it(`seed ${seed}`, () => {
    const p = randomParams(seed, sizes[i % sizes.length])
    const errors = validate(generateSector(p)).filter((v) => v.severity === 'error')
    const by = new Map<string, string[]>()
    for (const v of errors) by.set(v.rule, [...(by.get(v.rule) ?? []), `${v.msg} @${v.at.x.toFixed(0)},${v.at.y.toFixed(0)}`])
    const msg = [...by].map(([r, l]) => `${r} x${l.length}: ${l.slice(0, 3).join(' | ')}`).join('\n')
    expect(errors.length, `${msg}\nreplay: ${replayLine(p)}`).toBe(0)
  }, 300_000))
})
