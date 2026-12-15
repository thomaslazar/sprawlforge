import { hashSeed, mulberry32 } from '../rng'
import { ringArea } from '../geometry'
import { LANDMARK_DEFS } from './landmark-defs'
import type { Block, BlockStyle, Building, District, StripProgramme, ZoneType } from '../types'

type Z = ZoneType
/** names per fabric; a zone entry wins over `_` (the fallback for every other zone) */
export const USES: Record<BlockStyle, Partial<Record<Z | '_', string[]>>> = {
  bigbox: { _: ['superstore', 'wholesale market'], industrial: ['factory hall', 'warehouse', 'logistics depot'], docks: ['factory hall', 'warehouse', 'logistics depot'], entertainment: ['mall', 'multiplex', 'arena hall'], corp: ['data centre', 'superstore'] },
  sheds: { _: ['workshop', 'storage', 'repair shop'], docks: ['boat shed', 'cold store', 'storage'] },
  rows: { _: ['apartment row', 'terraced houses'], slum: ['tenements'], corp: ['back-street offices', 'row shops'], entertainment: ['back-street offices', 'row shops'], industrial: ["workers' housing"], docks: ["workers' housing"] },
  terrace: { _: ['apartment row', 'terraced houses'], slum: ['tenements'], corp: ['back-street offices', 'row shops'], entertainment: ['back-street offices', 'row shops'], industrial: ["workers' housing"], docks: ["workers' housing"] },
  perimeter: { _: ['apartment block'], corp: ['office block'], entertainment: ['hotel'], slum: ['tenement block'], industrial: ['company housing'], docks: ['company housing'] },
  zeilen: { _: ['apartment slabs'] },
  villas: { _: ['villa', 'townhouse'] },
  detached: { _: ['house'] },
  shophouse: { _: ['shophouses'] },
  strip: { _: ['roadside store', 'motel', 'drive-in', 'filling station'] },
  'tower-park': { _: ['residential tower'], corp: ['office tower'], entertainment: ['hotel tower'] },
  podium: { _: ['corporate headquarters', 'hotel tower'] },
  officepark: { _: ['office block'] },
  blockfill: { _: ['courtyard block'], industrial: ['factory block'] },
  garage: { _: ['parking garage'] },
  plaza: { _: ['pavilion', 'kiosk'] },
  arcology: { _: ['arcology annex'] },
  megablock: { _: ['hive cell'] },
  compound: { _: ['compound building', 'barracks', 'depot'] },
  landmark: { _: ['landmark'] },
  park: { _: ['park'] },
  allotment: { _: ['allotments'] },
  derelict: { _: ['derelict lot'] },
}

/** R15: names by strip programme; `row` is `USES.strip`, the deep programmes read the fabric they lay (yards: sheds) */
const STRIP_USES: Partial<Record<StripProgramme, string[]>> = {
  kiosks: ['kiosk row', 'roadside store', 'scrap yard', 'plant hire', 'timber yard', 'workshop', 'storage'],
  mixed: ['roadside store', 'trade counter', 'tyre shop', 'motel'],
  drivein: ['diner', 'motel', 'car wash', 'tyre shop'],
}
const STRIP_FABRIC: Partial<Record<StripProgramme, BlockStyle>> = { bigbox: 'bigbox', tower: 'tower-park', yards: 'sheds' }
/** a drive-in hall under a canopy */
const CANOPY_USES = ['fuel station', 'drive-through']

// the labels come from landmark-defs, not landmark-table: landmark-table imports layout, layout imports parking, and parking imports uses (and reads USES at load)
const label = (id: string) => Object.values(LANDMARK_DEFS).find((d) => d.id === id)?.label
/** R46 annex names in an arcology block */
const ANNEX: Record<string, string> = { A11: 'office tower', A3: 'office block', A21: 'conference hall', A22: 'atrium hall' }
/** F24 hall area below which the supermarket is a discounter (m2) */
const DISCOUNTER_M2 = 1100

/** plain-language use of a building, deterministic from its id (lowercase; capitalise for display) */
export function useName(b: Building, block: Block, district: District): string {
  if (/^F\d+$/.test(b.shape) && b.shape !== 'F14') return b.shape === 'F24' && Math.abs(ringArea(b.footprint)) < DISCOUNTER_M2 ? 'discounter' : label(b.shape) ?? 'landmark'
  if ((block.style === 'arcology' || block.style === 'plaza') && block.flags?.arcology && ANNEX[b.shape]) return ANNEX[b.shape] // a ground block, not a non-ring arcology's built rim
  const shape: string[] | undefined = b.shape === 'A19' ? ['corporate headquarters', 'hotel tower'] : b.shape === 'F14' ? ['parking garage'] : b.shape === 'A11' && block.style === 'zeilen' ? ['residential tower'] : b.shape === 'A11' && block.style === 'officepark' ? ['office tower'] : b.shape === 'G1' ? ['garage row'] : b.shape === 'hive' ? ['hive cell'] : undefined
  const prog = block.flags?.stripProgramme
  const t = USES[(prog && STRIP_FABRIC[prog]) || block.style]
  const list = shape ?? (prog === 'drivein' && b.canopy ? CANOPY_USES : prog && STRIP_USES[prog]) ?? t[district.zone] ?? t._!
  return mulberry32(hashSeed(0, 'use', b.id)).pick(list)
}
