import type { FurnitureKind, GreenContext } from '../../types'
import type { Rng } from '../../rng'

/** how a path network runs (drawn by Task 4; furnish does not act on it yet) */
export type PathStyle = 'net' | 'loop' | 'water' | 'avenue' | 'curves'

export interface Programme {
  id: string
  /** share of the area under tree clusters (scaled by 0.5 + greenery) */
  woods: [number, number]
  /** m2 of lawn per loose tree, 0 none */
  scatter: number
  paths: PathStyle[]
  water: boolean
  structures: FurnitureKind[]
  /** the programme is drawn only for a lot at least this big, m2 */
  minArea: number
}

const p = (id: string, woods: [number, number], scatter: number, paths: PathStyle[], water: boolean, structures: FurnitureKind[], minArea: number): Programme => ({ id, woods, scatter, paths, water, structures, minArea })

export const PROGRAMMES: Record<GreenContext, Programme[]> = {
  park: [
    p('meadow-groves', [0.15, 0.3], 900, ['net', 'curves'], false, ['pavilion'], 0),
    p('woodland-park', [0.5, 0.7], 0, ['curves'], false, ['kiosk'], 3000),
    p('lake-park', [0.2, 0.35], 600, ['loop', 'water'], true, ['pavilion'], 6000),
    p('formal-garden', [0.05, 0.12], 0, ['avenue', 'loop'], true, ['fountain', 'pavilion'], 2500),
    p('sports-edge', [0.1, 0.2], 1200, ['loop'], false, ['pavilion', 'playground'], 3000),
  ],
  slab: [
    p('walks-and-groves', [0.25, 0.4], 700, ['net'], false, [], 0),
    p('playground-green', [0.1, 0.2], 1000, ['net'], false, ['playground'], 1500),
    p('pond-green', [0.15, 0.3], 500, ['water'], true, [], 3000),
    p('tree-rows', [0.2, 0.3], 0, ['avenue'], false, [], 0),
    p('wild-lawn', [0.05, 0.12], 1500, [], false, [], 0),
  ],
  arcology: [
    p('lunch-park', [0.1, 0.2], 800, ['net'], true, ['kiosk', 'pavilion', 'fountain'], 0),
    p('water-garden', [0.1, 0.2], 0, ['loop', 'water'], true, ['fountain', 'kiosk'], 1500),
    p('grove-walk', [0.4, 0.55], 0, ['curves'], false, ['kiosk', 'pavilion'], 0),
    p('pavilion-lawn', [0.05, 0.1], 1200, ['loop', 'net'], false, ['pavilion', 'kiosk', 'fountain'], 1000),
  ],
  open: [
    p('rough-meadow', [0.05, 0.15], 2000, [], false, [], 0),
    p('scattered-trees', [0.05, 0.1], 400, [], false, [], 0),
    p('grove', [0.4, 0.6], 0, [], false, [], 0),
    p('thicket-edge', [0.25, 0.4], 1200, [], false, ['shed'], 0),
  ],
  margin: [
    p('tree-belt', [0.55, 0.75], 0, [], false, [], 0),
    p('scattered-trees', [0.1, 0.2], 250, [], false, [], 0),
    p('single-row', [0.3, 0.4], 0, ['avenue'], false, [], 0),
    p('clipped-lawn', [0.02, 0.06], 600, [], false, [], 0),
  ],
  edge: [
    p('tree-belt', [0.5, 0.7], 0, [], false, [], 0),
    p('scattered-trees', [0.1, 0.2], 300, [], false, [], 0),
    p('single-row', [0.3, 0.4], 0, ['avenue'], false, [], 0),
    p('verge-copses', [0.2, 0.35], 800, ['curves'], false, [], 0),
  ],
}

/** a derelict lot's: dense scattered trees (not drawn at random: lots/index.ts forces it) */
export const DERELICT: Programme = p('derelict', [0.4, 0.6], 300, [], false, [], 0)

/** the programme a lot draws: uniform over those that fit its area (always at least one) */
export function pickProgramme(ctx: GreenContext, rng: Rng, area: number, curated?: boolean): Programme {
  if (curated) return PROGRAMMES.park.find((q) => q.id === 'formal-garden')!
  const fit = PROGRAMMES[ctx].filter((q) => q.minArea <= area)
  return rng.pick(fit.length ? fit : PROGRAMMES[ctx].filter((q) => q.minArea === 0))
}
