import type { Rng } from '../rng'
import type { ArcologyDesign, LandmarkKind, ZoneType } from '../types'

export interface PoiTypeDef {
  type: string
  label: string
  zones: ZoneType[]
  namePatterns: string[]
}

export interface FlavorPack {
  id: string
  label: string
  tables: Record<string, string[]>
  districtPatterns: string[]
  streetPatterns: string[]
  arcologyPatterns: string[]
  arcologyPatternsByDesign: Partial<Record<ArcologyDesign, string[]>>
  megablockPatterns: string[]
  compoundPatterns: string[]
  /** R44/R59: one list per landmark kind; the F24 discounter has its own */
  landmarkPatterns: Record<LandmarkKind | 'discounter', string[]>
  poiTypes: PoiTypeDef[]
}

export function generateName(
  pattern: string,
  tables: Record<string, string[]>,
  rng: Rng,
): string {
  return pattern.replace(/\{(\w+)\}/g, (_, key: string) => {
    const table = tables[key]
    if (!table || table.length === 0) throw new Error(`unknown name table: ${key}`)
    return rng.pick(table)
  })
}
