import type { WaterBody } from '../hydro/types'
import { hashSeed, mulberry32 } from '../rng'
import { generateName } from './names'
import { getPack } from './packs'

const PATTERN: Record<WaterBody['kind'], string> = {
  sea: '{bayName} Bay', estuary: '{riverName} Estuary', river: '{riverName} River', lake: 'Lake {lakeName}', canal: '{riverName} Canal', basin: '{bayName} Basin',
}

/** the name of a water body: a function of (metro seed, hydrography id) only, so every sector of a metro agrees on it */
export const waterName = (kind: WaterBody['kind'], metroSeed: number, id: string, packId = 'generic'): string =>
  generateName(PATTERN[kind], getPack(packId).tables, mulberry32(hashSeed(metroSeed, id)))
