import { hashSeed, mulberry32 } from '../rng'
import type { Landform, SectorParams, Terrain } from '../types'
import { contourWater } from './contour'
import { sectorWindow } from './field'
import { makeTerrainField } from './rivers'

interface ResolvedTerrain {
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

const GRID_N = 128
const RIVER_MARGIN = 500

/** `pad`: the sector's overscan, m — the terrain covers the window grown by `pad` on every side, in a frame whose origin is the grown window's corner */
export function sampleTerrain(params: SectorParams, windowM: number, pad = 0): Terrain {
  const metroSeed = hashSeed(params.seed, 'metro-ctx')
  const { landform, river, lakes, islands } = resolveTerrain(params)
  const water = { river, lakes, islands }
  const field = makeTerrainField(metroSeed, landform, water, windowM)
  const sizeM = windowM + 2 * pad
  const w0 = sectorWindow(windowM, landform, metroSeed)
  const win = { x: w0.x - pad, y: w0.y - pad, w: w0.w + 2 * pad, h: w0.h + 2 * pad }
  const { water: waterPolys, land } = contourWater(field.height, win, Math.round((GRID_N * sizeM) / windowM))

  let riverSlice: Terrain['riverSlice'] = null
  if (field.river) {
    const local = field.river.course
      .map((p) => ({ x: p.x - win.x, y: p.y - win.y }))
      .filter(
        (p) =>
          p.x > -RIVER_MARGIN && p.x < sizeM + RIVER_MARGIN &&
          p.y > -RIVER_MARGIN && p.y < sizeM + RIVER_MARGIN,
      )
    if (local.length >= 2)
      riverSlice = { course: local, width: (field.river.widthStart + field.river.widthEnd) / 2 }
  }

  return { landform, river, lakes, islands, metroSeed, water: waterPolys, land, riverSlice }
}
