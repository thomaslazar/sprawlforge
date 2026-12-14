import { describe, expect, it } from 'vitest'
import { generateSector } from './sector/generate'
import { randomParams, replayLine } from './validate/randomParams'

// a fresh random seed per run; the replay line is in the failure message
describe('determinism', () => {
  it('a random 2 km map is the same twice', () => {
    const p = randomParams(crypto.getRandomValues(new Uint32Array(1))[0] % 2 ** 31, 2)
    expect(JSON.stringify(generateSector(p)) === JSON.stringify(generateSector(p)), replayLine(p)).toBe(true)
  }, 300_000)
})
