import type { LandmarkKind } from '../types'

// split from landmark-table so uses.ts can read the labels without an import cycle (parking.ts reads USES at load)
/** R41 zone names (`centre` and `any` as R18) */
export type LandmarkZone = 'residential' | 'mixed' | 'commerce' | 'corp' | 'industrial' | 'fringe' | 'centre' | 'any'

interface Def { id: string; ground: [number, number]; zones: LandmarkZone[]; rarity: number; label: string }
const U = 0.35, R = 0.08, V = 0.02
const d = (id: string, ground: [number, number], zones: LandmarkZone[], rarity: number, label: string): Def => ({ id, ground, zones, rarity, label })
/** R42 (m; ground w along the front, d inward); the stadium and arena grounds are the plan's R48 fit (160 x 150, 110 x 140); F24-F26 are local landmarks (§4.6), never drawn by R40 */
export const LANDMARK_DEFS: Record<LandmarkKind, Def> = {
  church: d('F1', [40, 70], ['mixed', 'residential'], U, 'church'),
  cathedral: d('F2', [60, 120], ['centre'], R, 'cathedral'),
  temple: d('F3', [50, 50], ['residential'], U, 'temple'),
  mosque: d('F4', [50, 80], ['mixed'], U, 'mosque'),
  cityhall: d('F5', [80, 80], ['centre', 'commerce'], R, 'city hall'),
  theatre: d('F6', [60, 100], ['commerce'], R, 'theatre'),
  museum: d('F7', [90, 60], ['commerce', 'corp'], R, 'museum'),
  campus: d('F8', [120, 100], ['mixed', 'residential'], U, 'campus'),
  prison: d('F9', [130, 100], ['fringe', 'industrial'], R, 'prison'),
  powerplant: d('F10', [120, 80], ['industrial'], R, 'power plant'),
  waterworks: d('F11', [100, 80], ['industrial'], U, 'waterworks'),
  watertower: d('F12', [40, 40], ['industrial', 'fringe'], U, 'water tower'),
  tvtower: d('F13', [50, 50], ['any'], R, 'TV tower'),
  mall: d('F15', [130, 130], ['commerce', 'fringe'], U, 'mall'),
  stadium: d('F16', [160, 150], ['fringe'], R, 'stadium'),
  arena: d('F17', [110, 140], ['commerce', 'fringe'], R, 'arena'),
  fairground: d('F18', [100, 80], ['fringe'], R, 'fairground'),
  cemetery: d('F19', [150, 110], ['residential', 'fringe'], U, 'cemetery'),
  fortress: d('F20', [130, 130], ['any'], V, 'fortress'),
  datafort: d('F21', [100, 80], ['corp'], U, 'data fort'),
  biodome: d('F22', [100, 100], ['corp', 'fringe'], R, 'biodome'),
  droneport: d('F23', [90, 80], ['industrial', 'corp'], U, 'droneport'),
  supermarket: d('F24', [70, 70], [], 0, 'supermarket'),
  clinic: d('F25', [140, 120], [], 0, 'clinic'),
  park: d('F26', [0, 0], [], 0, 'park'),
}
