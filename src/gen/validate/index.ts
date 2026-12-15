import type { SectorModel } from '../types'
import { GridIndex } from './grid'
import { r01Water } from './r01-water'
import { r02RoadsBlocks } from './r02-roads-blocks'
import { r03Overlap } from './r03-overlap'
import { r04Frame } from './r04-frame'
import { r05Containment } from './r05-containment'
import { r06ForbiddenRoads } from './r06-forbidden-roads'
import { r07RoadGeometry } from './r07-road-geometry'
import { r08References } from './r08-references'
import { r10Bridges } from './r10-bridges'
import { r11Dangling } from './r11-dangling'
import { r12Junctions } from './r12-junctions'
import { r14Sizes } from './r14-sizes'
import { r15Tags } from './r15-tags'
import { r16Parking } from './r16-parking'
import { r18Structure } from './r18-structure'
import { r19Shores } from './r19-shores'
import { r20Furniture } from './r20-furniture'
import { r21ParkStreets } from './r21-park-streets'
import type { Ctx, Rule, Violation } from './types'

export type { Ctx, Rule, Severity, Violation } from './types'
export { GridIndex } from './grid'

export const RULES: Rule[] = [r01Water, r02RoadsBlocks, r03Overlap, r04Frame, r05Containment, r06ForbiddenRoads, r07RoadGeometry, r08References, r10Bridges, r11Dangling, r12Junctions, r14Sizes, r15Tags, r16Parking, r18Structure, r19Shores, r20Furniture, r21ParkStreets]

export function validate(m: SectorModel, opts?: { rules?: string[] }): Violation[] {
  const ctx: Ctx = { grid: new GridIndex(64), sizeM: m.meta.sizeM }
  return RULES.filter((r) => !opts?.rules || opts.rules.includes(r.id)).flatMap((r) => r.check(m, ctx))
}
