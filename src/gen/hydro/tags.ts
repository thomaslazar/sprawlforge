import { hashSeed, mulberry32 } from '../rng'
import type { Landform, SectorParams } from '../types'
import type { MetroWaterParams } from './types'

export interface ResolvedTerrain {
  landform: Landform
  river: boolean
  lakes: boolean
  islands: boolean
}

// M4/composable-terrain: weighted toward wet landforms — an unweighted pick
// gave 'auto' a 1-in-4 shot at 'inland', which never shows off the
// water/river rendering the tool exists to demo. Explicit staging (any
// landform chosen, or any water toggle set) is always exact — the seeded
// rolls below only fire for a fully-auto request.
//
// Draw order (rng call ordinal) is fixed: landform, river, lakes, islands.
// islands is appended LAST specifically so it never shifts the river/lakes
// draws to a different call ordinal — they read the exact same rng calls as
// before islands existed.
export function resolveTerrain(params: SectorParams): ResolvedTerrain {
  const rng = mulberry32(hashSeed(params.seed, 'terrain-kind'))
  if (params.landform !== 'auto')
    return { landform: params.landform, river: params.river, lakes: params.lakes, islands: params.islands }
  const landform = rng.weighted<Landform>([
    ['inland', 1.5], ['coastal', 2], ['bay', 1.5],
  ])
  if (params.river || params.lakes || params.islands)
    return { landform, river: params.river, lakes: params.lakes, islands: params.islands }
  return { landform, river: rng.chance(0.35), lakes: rng.chance(0.25), islands: rng.chance(0.2) }
}

/** Spec 3.5: the resolved tags set the virtual metro's water parameters (`windowM`: the sector frame edge, which sizes a bay's cove). */
export function waterParamsFor(r: ResolvedTerrain, seed: number, windowM = 4000): MetroWaterParams {
  return {
    sea: r.landform === 'coastal' || r.landform === 'bay',
    inflows: r.river ? (mulberry32(hashSeed(seed, 'inflows')).int(1, 3) as 1 | 2 | 3) : 0,
    lakeBias: r.lakes || (r.islands && r.landform === 'inland') ? 0.7 : 0.15, // inland islands live in lakes
    islandBias: r.islands ? 0.6 : 0.1,
    ...(r.landform === 'bay' ? { cove: windowM } : {}),
  }
}
