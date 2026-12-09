import { hashSeed } from '../rng'
import type { SectorParams, Terrain } from '../types'
import { resolveTerrain } from '../hydro/tags'
import { contourWater } from './contour'
import { sectorWindow } from './field'
import { makeTerrainField } from './rivers'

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
