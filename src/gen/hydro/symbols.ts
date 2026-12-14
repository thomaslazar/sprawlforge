import type { ShoreType } from './types'

/** stroke width (m) of each shore symbol as drawn by src/render/water.ts: the one table the renderer and the road clearing (sector/shoreclear.ts) share */
export const SHORE_STROKE_M: Record<ShoreType, number> = { quay: 2.2, basin: 2.2, riprap: 3.4, rock: 2.4, beach: 9, marsh: 14, cliff: 20 }

/** the land side of a symbol (m): half its stroke (cliff ticks and marsh tufts are 10 and 7 m long on the land) */
export const SYMBOL_LAND_M: Record<ShoreType, number> = Object.fromEntries(Object.entries(SHORE_STROKE_M).map(([k, w]) => [k, w / 2])) as Record<ShoreType, number>
