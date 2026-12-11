import type { Polygon, Ring } from '../clip'
import type { Pt } from '../geometry'
import type { Estuary } from './coast'
import type { Basin } from './waterfront'

/** Hydrography lives in metro metres, origin at the metro's top-left corner. */
export const METRO_SIZE = 32000
export const N = 128
export const CELL = METRO_SIZE / N // 250 m

export interface MetroWaterParams {
  sea: boolean                  // the metro has open sea along one side
  inflows: 0 | 1 | 2 | 3        // through-rivers entering from the metro edge
  lakeBias: number              // 0..1, share of depressions kept as lakes
  islandBias: number            // 0..1, offshore island density
  cove?: number                 // the bay tag: carve one inlet into the coast, scaled to this window edge in m (elevation.ts)
}

export interface Hydrography {
  metroSeed: number
  params: MetroWaterParams
  coastClass: CoastClass        // 'none' when !sea
  nodes: HydroNode[]
  reaches: Reach[]
  lakes: Lake[]
  coast: CoastStretch[]
  islands: Island[]
  estuaries: Estuary[]          // funnels of the reaches in coast.estuaryReachIds
  basins: Basin[]               // dock cuts of the 'basin' coast stretches (id: stretch id + 'b')
  coveAt?: Pt                   // the bay tag's inlet, metro metres (the window search aims at it)
  coveHead?: Pt                 // just beyond its head, where a river enters
  bayType?: BayType             // which inlet the bay tag cut (section 9.4)
  character: CharacterField     // section 8.3
}

/** Spec 9.4: what the bay tag's inlet is */
export type BayType = 'ria' | 'funnel' | 'bight' | 'harbour' | 'lagoon'

export type CoastClass = 'none' | 'shelf' | 'bight' | 'headland' | 'estuary' | 'sound'

export interface HydroNode {
  id: string                    // 'N' + coarse cell index
  at: Pt
  kind: 'source' | 'confluence' | 'lakeIn' | 'lakeOut' | 'mouth' | 'metroEdge'
}

export interface Reach {
  id: string                    // 'R' + the last cell before its downstream node (unique: dir is single-valued)
  from: string; to: string      // node ids
  order: number                 // Strahler
  catchmentKm2: number
  programme: ReachProgramme     // section 9.2
  centre: Pt[]                  // meandered, spacing clamp(W/2, 5, 25) m
  oxbows: Pt[][]                // abandoned loops cut from the centre line (section 5)
  widthM: number[]              // per centre vertex
  bars: Bar[]                   // braided lens bars and anabranch islands: land holes in the channel (section 9.2)
  bank: ShoreType               // the bank kind most of the reach has (section 8.3); the per-side slices are `banks`
  banks: BankSlice[]            // task 22b: each side as a sequence of 200-800 m slices, each with its own kind; empty for a stream
  asLine: boolean               // true when max width < 8 m: drawn as a stroke
}

/** a stretch of one bank: side L/R of the direction of flow, arc length from the reach start in m */
export interface BankSlice { side: 'L' | 'R'; s0: number; s1: number; kind: ShoreType }

/** a land lens inside the channel between stations lo..hi, pointed at both ends */
export interface Bar { lo: number; hi: number; ring: Ring }

export interface Lake {
  id: string                    // 'L' + cell index of its spill point
  programme: LakeProgramme      // section 9.3
  ring: Pt[]                    // coarse outline, refined on demand
  islandIds: string[]
  ampM: number                  // refine amplitude at level 1, m; 0 = drawn as is (quarry)
  straight?: number[]           // ring segments left unrefined (a reservoir's dam edge)
  inlets: string[]; outlet: string | null   // reach ids
}

export interface CoastStretch {
  id: string                    // 'C' + index along the coast
  line: Pt[]                    // coarse polyline, refined on demand
  type: ShoreType
  ampM: number                  // refine amplitude at level 1, m (H from the type, see coast.ts); 0 = drawn as is
  bay?: true                    // in a lagoon or bight (its inner shore is marsh until the waterfront turns it beach): never smoother than marsh, so no straight run
}

export interface Island { id: string; ring: Pt[]; in: string }    // in: body id

export type ShoreType = 'beach' | 'rock' | 'cliff' | 'marsh' | 'quay' | 'basin' | 'riprap'

export interface WaterBody {
  id: string                    // reach, lake or coast-derived id
  kind: 'sea' | 'estuary' | 'river' | 'lake' | 'canal' | 'basin'
  poly: Polygon                 // at the requested detail
  name: string                  // hash(metroSeed, id) via src/gen/names/
}

/** Spec 9.2 */
export type ReachProgramme = 'lowland-meander' | 'confined-valley' | 'braided' | 'anabranch' | 'canalised'
/** Spec 9.3 */
export type LakeProgramme = 'valley' | 'reservoir' | 'quarry' | 'oxbow' | 'pond-chain' | 'island-lake'

/** Built-waterfront character at a metro point, 0..1 (spec 8.3). */
export type CharacterField = (p: Pt) => number
