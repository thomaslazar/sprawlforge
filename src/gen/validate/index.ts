import type { SectorModel } from '../types'
import { GridIndex } from './grid'
import { r01Water } from './r01-water'
import { r02RoadsBlocks } from './r02-roads-blocks'
import { r03Overlap } from './r03-overlap'
import { r04Frame } from './r04-frame'
import { r05Containment } from './r05-containment'
import { r07RoadGeometry } from './r07-road-geometry'
import { r08References } from './r08-references'
import type { Ctx, Rule, Violation } from './types'

export type { Ctx, Rule, Severity, Violation } from './types'
export { GridIndex } from './grid'

export const RULES: Rule[] = [r01Water, r02RoadsBlocks, r03Overlap, r04Frame, r05Containment, r07RoadGeometry, r08References]

export function validate(m: SectorModel, opts?: { rules?: string[] }): Violation[] {
  const ctx: Ctx = { grid: new GridIndex(64), sizeM: m.meta.sizeM }
  return RULES.filter((r) => !opts?.rules || opts.rules.includes(r.id)).flatMap((r) => r.check(m, ctx))
}
