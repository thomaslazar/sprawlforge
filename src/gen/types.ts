import type { Pt, Rect } from './geometry'
import type { ShoreType, WaterBody } from './hydro/types'

export const GENERATOR_VERSION = 28

export const ZONE_TYPES = [
  'corp', 'residential', 'slum', 'industrial', 'entertainment', 'docks',
] as const

export type ZoneType = (typeof ZONE_TYPES)[number]

export const LANDFORMS = ['inland', 'coastal', 'bay'] as const

export type Landform = (typeof LANDFORMS)[number]

export type RoadClass = 'highway' | 'arterial' | 'street' | 'ramp'

export type HighwayLevel = 'elevated' | 'sunken' | 'ground'

export interface HighwaySegment {
  /** arc-length t range on the highway polyline, 0..1 */
  from: number
  to: number
  level: HighwayLevel
  districtId: string
  /** true for the 150 m slope at the start of this segment */
  transition: boolean
}

export interface HighwayCrossing {
  roadId: string
  /** arc-length t on the highway */
  at: number
  kind: 'over' | 'under'
  interchange: boolean
  /** an arterial ending on the highway (§6.1) */
  tee?: boolean
  /** two ramps on one side of the arterial (§6.2) */
  half?: boolean
}

export interface SectorParams {
  seed: number
  /** 0..1 — how much of every green is woods (default 0.5) */
  greenery?: number
  /** sector edge length in km (map is size × size km) */
  size: number
  /** 0..1 — building coverage / block tightness */
  density: number
  /** 0..1 — how corp-dominated the sector is */
  corpDominance: number
  /** 0..1 — POI frequency */
  poiDensity: number
  /** 0..1 — street-fabric organicness bias (planned ↔ sprawl) */
  irregularity: number
  /** base landform; 'auto' resolves deterministically from the seed */
  landform: Landform | 'auto'
  /** water modifiers — independent of landform and each other */
  river: boolean
  lakes: boolean
  /** offshore islets inside water — independent of landform and each other */
  islands: boolean
  /** pier/harbor decoration pass (spec §4, last task) */
  piers: boolean
  arcology: boolean
  /** forces every arcology ground (tag `parkground`); absent = drawn per R35 */
  arcologyGround?: ArcologyGround
  megablock: boolean
  /** flavor pack id */
  pack: string
  /** theme id (render-side concern, carried in params for URL round-trip) */
  theme: string
}

export interface ReachSlice {
  id: string
  kind: 'river' | 'canal' | 'stream'
  /** Strahler order of the hydrography reach */
  order: number
  /** window-local centre line clipped to the window, with the width at each vertex */
  centre: Pt[]
  widthM: number[]
  bank: ShoreType
}

export interface ShoreSlice {
  id: string
  /** id of the water body this shore bounds */
  bodyId: string
  line: Pt[]
  type: ShoreType
}

export interface Terrain {
  landform: Landform
  /** resolved water modifiers (see SectorParams) */
  river: boolean
  lakes: boolean
  islands: boolean
  metroSeed: number
  /** window-local multipolygons, meters, origin top-left */
  water: Array<Array<Array<[number, number]>>>
  land: Array<Array<Array<[number, number]>>>
  /** typed water bodies clipped to the window (a body cut in pieces repeats its id) */
  bodies: WaterBody[]
  /** clipped centre and width per station of the river and canal reaches */
  reaches: ReachSlice[]
  /** clipped typed shore lines: coast stretches, lake and island shores, river banks, basin edges */
  shores: ShoreSlice[]
  /** reaches narrower than 8 m, drawn as a stroke, not bodies */
  streams: ReachSlice[]
  /** metro character at a window-local point, 0 green .. 1 corp (spec 8.3); a non-enumerable closure, so it is absent from copies, caches and the worker wire */
  characterAt?: (p: Pt) => number
}

export interface Road {
  id: string
  class: RoadClass
  /** centerline, meters */
  points: Pt[]
  /** total paved width, meters */
  width: number
  name: string | null
  /** true for a bridge span crossing water */
  bridge?: boolean
  /** highway only */
  segments?: HighwaySegment[]
  crossings?: HighwayCrossing[]
  /** a row of street trees along both sides (arterials and streets) */
  trees?: true
}

export type ArcologyDesign = 'rings' | 'ziggurat' | 'cluster' | 'satellites' | 'twins' | 'crescent' | 'stack'
/** how the street network meets an arcology: full K ring, open half ring, a boulevard passing by, or none (plaza sits in ordinary fabric) */
export type ArcologyAccess = 'ring' | 'half' | 'boulevard' | 'embedded'
/** R35: round, square (ring road, shifted tower) district or park (embedded; claimed blocks) */
export type ArcologyGround = 'round' | 'square' | 'district' | 'park'
export type RingShape = 'circle' | 'square' | 'octagon'
export interface Arcology {
  id: string; name: string; design: ArcologyDesign; angle: number; center: Pt; radius: number
  footprint: Pt[]; plaza: Pt[]; ringRoadId: string
  access: ArcologyAccess
  ground: ArcologyGround
  /** where the design stands: the ground centre, shifted along the ground's x axis on square grounds */
  towerAt: Pt
  /** set when a district claim found no block and the ground fell back to round */
  groundFallback?: true
  /** ring access only */
  ringShape?: RingShape
  /** half / boulevard: 0 or PI, which side of the field angle the road lies on */
  side?: number
  /** randomised design detail: count per design (cluster 5-8, satellites 4-7, ziggurat 3-4, stack 3-4), twist in radians added to the rotation */
  detail: { count: number; twist: number }
  /** R58: the tree rings of a `park` ground's green (no pavilion) */
  details?: Pt[][]
}
export interface Megablock { id: string; name: string; center: Pt; core: Pt[]; footprint: Pt[] }
/** the highway strip's programme of a block's main piece */
export type StripProgramme = 'row' | 'kiosks' | 'mixed' | 'drivein' | 'bigbox' | 'tower' | 'yards'
export type LandmarkFlags = Partial<{ arcology: string; /** the effective strip programme of the block's main piece */ stripProgramme: StripProgramme; megablock: string; compound: string; /** fit depth (m) of each piece of a strip block as laid */ stripDepths: number[] }>

export interface District {
  id: string
  zone: ZoneType
  name: string
  bounds: Rect
  /** district shape; bounds is its bbox */
  poly: Pt[]
  shore: boolean
  /** 0.05..0.95 — this district's street-fabric organicness */
  irregularity: number
  /** area-weighted centroid of the district's surviving blocks — where the
   * label anchors; unlike bounds' center, never falls in open water. */
  labelAt: Pt
  flags: LandmarkFlags
  /** too little of it lies in the window to carry a label (overscan) */
  offMap?: true
}

export type BlockStyle = 'arcology' | 'perimeter' | 'terrace' | 'shophouse' | 'rows' | 'zeilen' | 'detached' | 'villas'
  | 'tower-park' | 'podium' | 'bigbox' | 'sheds' | 'plaza' | 'garage' | 'strip' | 'megablock' | 'compound' | 'blockfill' | 'officepark' | 'landmark' | 'park' | 'allotment' | 'derelict'

/** which stage made a green lot (lots/index.ts emit): the furnishing engine picks its programmes by it */
export type GreenContext = 'park' | 'slab' | 'arcology' | 'open' | 'margin' | 'edge'
export type LotKind = 'building' | 'parking' | 'plaza' | 'yard' | 'green' | 'pool'
/** a parking lot's drawn parts, meters (bay ring convention: see lots/parking.ts) */
export interface ParkingLayout { stalls: number; angle: number; bays: Pt[][]; aisles: Pt[][]; lanes: Pt[][]; walkways: Pt[][]; islands: Pt[][]; entries: Pt[][]; servesIds: string[]; kind: 'lot' | 'driveway' | 'garages' | 'deck'; /** a drive's centreline, street end first (R61.8) */ path?: Pt[]; /** the drive is an R61.8e fallback stub */ stub?: true; /** the drive is a lot's straight aisle extension to the street (R61.8d): an access that is not a drive access */ extension?: true; /** the rows R61.8e dropped from the fronts this lot's buildings face, one ring each, carried by one kept lot (T26 exempts an uncovered end over such a ring at its own facade; T34 counts them with the stubs) */ droppedRows?: Pt[][]; /** a drive network unioned from several drives (R61.8, one outline per network): every drive's centreline, an entry's street end first, `path` the first of them; on a lot: the centrelines of joins under 12 m2 its ring took in */ paths?: Pt[][]; /** a network's `paths` one by one: an R61.8e stub, an R61.8d extension, an R61.8f detour access, or any other drive (entry, join) */ pathKinds?: Array<'drive' | 'stub' | 'extension' | 'detour'>; /** a network's `paths` one by one: 3 where that drive's search took its two-bend path only after every straight and one-bend candidate failed `driveOk` (as `legs`), else 0 */ pathLegs?: number[]; /** R61.8 fewest bends: set to 3 on a drive (or the network holding it) whose two-bend path the search took only after every straight and one-bend candidate failed `driveOk` */ legs?: number }
/** what a furnished green lot holds (lots/furnish): drawn per kind by render/svg.ts, checked by validate R20 */
export type FurnitureKind = 'trees' | 'lawn' | 'path' | 'pond' | 'stream' | 'pavilion' | 'kiosk' | 'playground' | 'fountain' | 'footbridge' | 'underpass' | 'plot' | 'shed'
export interface Furniture { kind: FurnitureKind; ring: Pt[]; /** ring is a polyline (path, stream) */ open?: true; /** tree dots inside a 'trees' outline */ dots?: Pt[]; /** path/stream width, m */ width?: number }

export interface Lot { id: string; blockId: string; furniture?: Furniture[]; green?: GreenContext; poly: Pt[]; kind: LotKind; buildingIds: string[]; layout?: ParkingLayout; apron?: Pt[]; /** R47/R58: a park path or a C4 walkway (plaza lots), or the setback margin of a C4 park ground (green, no contents); 'open': the open ground of a block no fabric builds on (one green lot per piece, ruling 2026-10-26) */ role?: 'path' | 'walkway' | 'margin' | 'open' | 'remainder' } // 'remainder': the ground a park cut leaves unbuilt (openGround), not part of the buildable piece

export interface Block {
  id: string
  districtId: string
  /** block outline, meters, in its local street-fabric orientation */
  poly: Pt[]
  /** outer ring, meters; equals poly unless clipped by water */
  footprint: Pt[]
  /** how the block is built up (set by fillLots) */
  style: BlockStyle
  /** hive alley centrelines, meters; megablocks only */
  alleys: Array<[Pt, Pt]>
  flags: LandmarkFlags
  /** 0-4, from zone, distance to the sector centre and density class (set by fillLots) */
  landValue?: number
}

export interface Building {
  id: string
  blockId: string
  districtId: string
  /** outer ring, meters, counter-clockwise */
  footprint: Pt[]
  /** catalogue id: 'A1'..'A23' | 'B1' | 'B1T' | 'E1'..'E6' | 'hive' | 'F1'..'F23' */
  shape: string
  lotId: string
  /** extra rings drawn on the roof (courtyards, pools, parking rings) */
  details?: Pt[][]
  /** edge index of the entrance side (edge i runs footprint[i] -> footprint[i + 1]); phase B buildings only */
  entrance?: number
  /** a canopy ring sits in `details` (highway strip drive-ins) */
  canopy?: true
  /** how the building parks its cars, when it is told (popover) */
  parking?: 'surface' | 'underground' | 'street' | 'garage'
}

export interface Pier {
  id: string
  /** deck centerline, land -> water */
  points: [Pt, Pt]
  width: number
}

export interface Poi {
  id: string
  buildingId: string
  districtId: string
  /** poi type id from the flavor pack, e.g. 'corp_hq' */
  type: string
  name: string
  /** marker position (building center), meters */
  at: Pt
}

export interface Compound {
  id: string
  name: string
  blockId: string
  districtId: string
  center: Pt
  /** the wall ring, meters */
  fence: Pt[]
  /** the 12 m gap in the fence */
  gate: [Pt, Pt]
}

export const LANDMARK_KINDS = ['church', 'cathedral', 'temple', 'mosque', 'cityhall', 'theatre', 'museum', 'campus', 'prison', 'powerplant', 'waterworks', 'watertower', 'tvtower', 'mall', 'stadium', 'arena', 'fairground', 'cemetery', 'fortress', 'datafort', 'biodome', 'droneport', 'supermarket', 'clinic', 'park'] as const
export type LandmarkKind = (typeof LANDMARK_KINDS)[number]
/** the kinds the R40 draw may pick (the rest are local landmarks, §4.6) */
export const R40_KINDS: LandmarkKind[] = LANDMARK_KINDS.slice(0, 22)

/** a landmark ground (R43): one block, one ground rectangle `ground` with x axis `angle` */
export interface Landmark { id: string; kind: LandmarkKind; variant?: 'discounter'; name: string; blockId: string; districtId: string; center: Pt; angle: number; ground: Pt[]; details: Pt[][] }

/** a district park reserved before the minor streets: a blob outline the street tracer keeps out of and the faces are cut by */
export interface ParkRegion { id: string; ring: Pt[]; size: 'pocket' | 'neighbourhood' | 'city'; curated?: true }

export interface SectorModel {
  meta: {
    seed: number
    generatorVersion: number
    params: SectorParams
    /** sector edge length in meters */
    sizeM: number
    metroSeed: number
  }
  terrain: Terrain
  roads: Road[]
  districts: District[]
  blocks: Block[]
  buildings: Building[]
  lots: Lot[]
  pois: Poi[]
  piers: Pier[]
  arcologies: Arcology[]
  megablocks: Megablock[]
  compounds: Compound[]
  landmarks: Landmark[]
  parks: ParkRegion[]
}
