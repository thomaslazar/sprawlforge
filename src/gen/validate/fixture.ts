import type { Pt } from '../geometry'
import type { Block, Building, Lot, Road, SectorModel } from '../types'

/** hand-built models for rule tests: empty window, no roads, no water */
export function emptyModel(sizeM = 500): SectorModel {
  return {
    meta: { seed: 1, generatorVersion: 0, params: {} as SectorModel['meta']['params'], sizeM, metroSeed: 1 },
    terrain: { landform: 'inland', river: false, lakes: false, islands: false, metroSeed: 1, water: [], land: [], bodies: [], reaches: [], shores: [], streams: [] },
    roads: [], districts: [], blocks: [], buildings: [], lots: [], pois: [], piers: [], arcologies: [], megablocks: [], compounds: [], landmarks: [], parks: [],
  }
}

const ring = (poly: Pt[]): [number, number][] => poly.map((p) => [p.x, p.y])

export function withWater(m: SectorModel, poly: Pt[]): SectorModel {
  return { ...m, terrain: { ...m.terrain, water: [...m.terrain.water, [ring(poly)]] } }
}
export function withBuilding(m: SectorModel, id: string, footprint: Pt[]): SectorModel {
  const b: Building = { id, blockId: 'B', districtId: 'D', footprint, shape: 'A1', lotId: 'L' }
  return { ...m, buildings: [...m.buildings, b] }
}
export function withRoad(m: SectorModel, id: string, points: Pt[], o: Partial<Road> = {}): SectorModel {
  return { ...m, roads: [...m.roads, { id, class: 'street', points, width: 9, name: null, ...o }] }
}
export function withBlock(m: SectorModel, id: string, poly: Pt[]): SectorModel {
  const b: Block = { id, districtId: 'D', poly, footprint: poly, style: 'rows', alleys: [], flags: {} }
  return { ...m, blocks: [...m.blocks, b] }
}
export function withLot(m: SectorModel, id: string, poly: Pt[]): SectorModel {
  const l: Lot = { id, blockId: 'B', poly, kind: 'building', buildingIds: [] }
  return { ...m, lots: [...m.lots, l] }
}
