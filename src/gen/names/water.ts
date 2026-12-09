import type { WaterBody } from '../hydro/types'
import { hashSeed, mulberry32 } from '../rng'
import { generateName } from './names'
import { getPack } from './packs'

const PATTERN: Record<WaterBody['kind'], string> = {
  sea: '{bayName} Bay', estuary: '{riverName} Estuary', river: '{riverName} River', lake: 'Lake {lakeName}', canal: '{riverName} Canal', basin: '{bayName} Basin',
}

/** the name of a water body: a function of (metro seed, name key, kind, pack) only, so every sector of a metro agrees on it. The key is the hydrography id, or for a river the id of the end of its main stem (riverKey) */
export const waterName = (metroSeed: number, key: string, kind: WaterBody['kind'], packId = 'generic'): string =>
  generateName(PATTERN[kind], getPack(packId).tables, mulberry32(hashSeed(metroSeed, key)))
