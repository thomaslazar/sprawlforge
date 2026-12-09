import type { Pt } from '../geometry'
import * as trig from '../math'
import { hashSeed } from '../rng'
import { fractalNoise2D } from '../noise'
import { METRO_SIZE, type CharacterField, type CoastStretch, type Reach } from './types'

const NOISE_M = 9000       // lattice size of the base noise, m: districts are a few km across
const CORE_M = 16000       // the rise toward the metro centre fades out at this distance
const MOUTH_M = 3000       // and toward an estuary mouth at this one

/**
 * Spec 8.3: low-frequency noise in [0, 1] (0 green, 0.5 residential, 1 corp or industrial) plus a rise toward the metro core and the
 * estuary mouths (ends of `estuaryReachIds`). `coast` is accepted for the spec's signature: the field itself is metro-wide.
 */
export function characterField(seed: number, _coast: CoastStretch[], reaches: Reach[], estuaryReachIds: string[] = []): CharacterField {
  const noise = fractalNoise2D(hashSeed(seed, 'character'), 3)
  const mouths: Pt[] = reaches.filter(r => estuaryReachIds.includes(r.id)).map(r => r.centre[r.centre.length - 1])
  const c0 = METRO_SIZE / 2
  return p => {
    const s = Math.min(1, Math.max(0, (noise(p.x / NOISE_M, p.y / NOISE_M) - 0.3) / 0.4))
    const core = 0.25 * Math.max(0, 1 - trig.hypot(p.x - c0, p.y - c0) / CORE_M)
    let est = 0
    for (const m of mouths) est = Math.max(est, 0.2 * (1 - trig.hypot(p.x - m.x, p.y - m.y) / MOUTH_M))
    return Math.min(1, Math.max(0, 0.8 * s + core + est))
  }
}
