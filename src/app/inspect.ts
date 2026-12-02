import { bboxOf, pointInRings, ringArea, type Pt } from '../gen/geometry'
import { t } from './strings'
import { LANDMARK_DEFS } from '../gen/lots/landmark-defs'
import { useName } from '../gen/lots/uses'
import type { Arcology, Landmark, Block, Building, District, Lot, Megablock, SectorModel } from '../gen/types'

export interface Pick { building?: Building; lot?: Lot; block?: Block; district?: District; arcology?: Arcology; landmark?: Landmark; megablock?: Megablock }

const hit = (poly: Pt[], p: Pt) => {
  const b = bboxOf(poly)
  return p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h && pointInRings(p, [poly])
}

/** what is at map point p (metres): building > landmark > arcology > megablock > lot > block, with its district; null off every block */
export function describeAt(model: SectorModel, p: Pt): Pick | null {
  // ponytail: linear scans (a few thousand polys per click); index if it ever lags
  const building = model.buildings.find((b) => hit(b.footprint, p))
  const landmark = model.landmarks.find((l) => hit(l.ground, p))
  const arcology = building || landmark ? undefined : model.arcologies.find((a) => hit(a.footprint, p))
  const megablock = building || landmark || arcology ? undefined : model.megablocks.find((m) => hit(m.footprint, p))
  const lot = arcology || megablock ? undefined : building ? model.lots.find((l) => l.id === building.lotId) : model.lots.find((l) => hit(l.poly, p))
  const block = model.blocks.find((b) => b.id === (building?.blockId ?? lot?.blockId)) ?? model.blocks.find((b) => hit(b.footprint, p))
  if (!building && !landmark && !arcology && !megablock && !lot && !block) return null
  const dId = building?.districtId ?? block?.districtId
  const district = model.districts.find((d) => d.id === dId) ?? model.districts.find((d) => hit(d.poly, p))
  return { building, lot, block, district, arcology, megablock, landmark }
}

/** garage decks: the stall count shown is decks x footprint / 25 m2 */
const GARAGE_DECKS = 4

/** bold first line: the pooled garage with its computed stalls, else the capitalised use */
export function buildingTitle(b: Building, block: Block, district: District): string {
  if (b.parking === 'garage') return `${t.inspect.pooledGarage} · ~${Math.round(GARAGE_DECKS * Math.abs(ringArea(b.footprint)) / 25 / 10) * 10} ${t.inspect.stalls} on ${GARAGE_DECKS} ${t.inspect.decks}`
  const u = useName(b, block, district)
  return u[0].toUpperCase() + u.slice(1)
}

/** popover line for a block's land value; null without one */
export function landValueLine(block: Block): string | null {
  return block.landValue === undefined ? null : `${t.inspect.landValue}: ${block.landValue} of 4`
}

/** popover line for a parking lot: stalls and the first served use, Driveway, garage row, deck or truck yard; null without any */
export function parkingLine(lot: Lot, model: SectorModel): string | null {
  const L = lot.layout
  if (!L) return lot.apron ? t.inspect.truckYard : null
  if (L.kind === 'driveway') return t.inspect.driveway
  if (L.kind === 'garages') return `${t.inspect.garageRow} · ${L.stalls} ${t.inspect.garages}`
  if (L.kind === 'deck') return `${t.inspect.parkingDeck} · ${L.stalls} ${t.inspect.stalls}`
  const b = model.buildings.find((x) => L.servesIds.includes(x.id)), block = b && model.blocks.find((k) => k.id === b.blockId), d = b && model.districts.find((k) => k.id === b.districtId)
  const use = b && block && d ? useName(b, block, d) : ''
  return `${t.inspect.parkingLot} · ${L.stalls} ${t.inspect.stalls}${use ? ` · ${t.inspect.serves} ${use[0].toUpperCase()}${use.slice(1)}` : ''}`
}

/** popover line for a building standing on its own deck or garage-row lot: that lot's parking line; null otherwise */
export function ownLotLine(b: Building, lot: Lot | undefined, model: SectorModel): string | null {
  return lot && lot.id === b.lotId && (lot.layout?.kind === 'deck' || lot.layout?.kind === 'garages') ? parkingLine(lot, model) : null
}

/** popover line for a building's parking when no lot draws it: underground or on the street; null otherwise */
export function buildingParkingLine(b: Building): string | null {
  return b.parking === 'underground' ? t.inspect.underground : b.parking === 'street' ? t.inspect.onStreet : null
}

/** bold first line of a landmark pick: its variant (discounter) or kind label, capitalised */
export const landmarkTitle = (l: Landmark): string => { const u = l.variant ?? LANDMARK_DEFS[l.kind].label; return u[0].toUpperCase() + u.slice(1) }

/** copyable ids line: block, building or landmark, lot, then the picked map position in whole metres */
export function idLine(pick: Pick, p: Pt): string {
  const ids = [pick.block?.id, pick.building?.id ?? pick.landmark?.id ?? pick.arcology?.id ?? pick.megablock?.id, pick.lot?.id].filter(Boolean)
  return [...ids, `${Math.round(p.x)}, ${Math.round(p.y)} m`].join(' · ')
}

/** copy text; navigator.clipboard is undefined on plain-http origins, so fall back to a hidden textarea + execCommand */
export async function copyText(text: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return }
  } catch { /* fall through */ }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0'
    document.body.appendChild(ta)
    ta.select()
    ta.setSelectionRange(0, text.length) // iOS: select() alone selects nothing
    document.execCommand('copy')
    ta.remove()
  } catch { /* no error UI */ }
}
