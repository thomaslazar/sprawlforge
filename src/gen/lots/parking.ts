import type { BlockStyle, ZoneType } from '../types'
import type { Rng } from '../rng'
import type { DensityClass } from './shapes'
import { USES } from './uses'

/**
 * Parking budget: mode draw, demand, caps. Draw order on `stream('parking', block)`:
 * mode; row fabrics: the half-none chance; then the placement draws of the fabric;
 * then `layoutBox`'s one `next()` per lot.
 * Bay ring convention: [p0, p1, p2, p3], p0->p1 along the aisle (2.5 m per stall),
 * p1->p2 5 m away from the aisle.
 */
export type ParkMode = 'surface' | 'underground' | 'none'

export const PARK = { stall: 2.5, bay: 5, aisle: 6, module: 16, moduleW: 13, lane: 7, walk: 3, island: 2, islandMin: 14.5, entry: 8, cut: 10, drive: 4, driveway: 3, perStall: 25, twoEntries: 40, minArea: 208 } as const

const row = (s: number, u: number, n: number) => [s, u, n] as const
const IND = { sparse: row(90, 0, 10), dense: row(90, 0, 10), packed: row(90, 0, 10) }
const ENT = { sparse: row(80, 10, 10), dense: row(80, 10, 10), packed: row(50, 40, 10) }
const CORP = { sparse: row(50, 40, 10), dense: row(50, 40, 10), packed: row(30, 60, 10) }
/** (surface, underground, none) per zone and density class, each row sums to 100 */
export const PARK_ODDS: Record<ZoneType, Record<DensityClass, readonly [number, number, number]>> = {
  industrial: IND, docks: IND, entertainment: ENT, corp: CORP,
  residential: { sparse: row(70, 0, 30), dense: row(35, 30, 35), packed: row(15, 50, 35) },
  slum: { sparse: row(10, 0, 90), dense: row(10, 0, 90), packed: row(10, 0, 90) },
}

/** share of the open ground a zone may give to parking */
export const CAP_SHARE: Record<ZoneType, number> = { industrial: 0.5, docks: 0.5, entertainment: 0.4, corp: 0.3, residential: 0.2, slum: 0.15 }

export const ROW_FABRICS: ReadonlySet<BlockStyle> = new Set<BlockStyle>(['perimeter', 'terrace', 'rows', 'shophouse', 'zeilen', 'blockfill'])

const HIGH = ['superstore', 'wholesale market', 'mall', 'multiplex', 'arena hall', 'row shops', 'shophouses', 'roadside store', 'motel', 'drive-in', 'filling station', 'hotel', 'hotel tower', 'pavilion', 'kiosk']
const MID = ['office block', 'back-street offices', 'office tower', 'corporate headquarters', 'data centre', 'courtyard block']
/** stalls per 100 m2 of footprint, by use name; every other name is 0.5 */
export const K_OF_USE: Record<string, number> = {}
for (const t of Object.values(USES)) for (const names of Object.values(t)) for (const n of names!) K_OF_USE[n] = 0.5
for (const n of HIGH) K_OF_USE[n] = 2.5
for (const n of MID) K_OF_USE[n] = 1.0

/** mean use factor over the fabric's use list for the zone */
export function useK(fabric: BlockStyle, zone: ZoneType): number {
  const t = USES[fabric]
  const list = t[zone] ?? t._!
  return list.reduce((a, n) => a + K_OF_USE[n], 0) / list.length
}

const SKIP: ReadonlySet<BlockStyle> = new Set<BlockStyle>(['plaza', 'megablock', 'compound', 'garage'])

export function parkingMode(zone: ZoneType, dc: DensityClass, fabric: BlockStyle, home: boolean, rng: Rng): ParkMode {
  if (home || SKIP.has(fabric)) return 'none'
  const [s, u, n] = PARK_ODDS[zone][dc]
  return rng.weighted<ParkMode>([['surface', s], ['underground', u], ['none', n]])
}

/** `area` = lot area allowed, `capArea` = cap x open ground, `street` = shops prefer the street side */
export interface ParkPlan { rng: Rng; area: number; capArea: number; street: boolean }

export function parkPlan(footprintM2: number, openM2: number, fabric: BlockStyle, zone: ZoneType, rng: Rng): ParkPlan | null {
  const capArea = CAP_SHARE[zone] * openM2
  const area = Math.min(Math.round(footprintM2 / 100 * useK(fabric, zone)) * PARK.perStall, capArea)
  if (area < PARK.minArea && fabric !== 'villas' && fabric !== 'detached') return null
  return { rng, area, capArea, street: zone === 'entertainment' }
}
