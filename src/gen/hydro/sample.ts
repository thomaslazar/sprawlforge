import type { SectorParams, Terrain } from '../types'
import { sectorWater } from './clip'
import { resolveTerrain } from './tags'
import { hydrographyFor } from './window'

/** the sector's terrain at 10 m detail, local frame, grown by `pad` (what the generator runs on; tests and tools use it too) */
export function sampleTerrain(params: SectorParams, _windowM?: number, pad = 0): Terrain {
  const { h, rect } = hydrographyFor(params)
  return sectorWater(h, rect, pad, resolveTerrain(params))
}
