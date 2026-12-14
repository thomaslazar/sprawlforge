import type { SectorModel } from '../types'
import { GridIndex } from './grid'
import { r01Water } from './r01-water'
import type { Ctx, Rule, Violation } from './types'

export type { Ctx, Rule, Severity, Violation } from './types'
export { GridIndex } from './grid'

export const RULES: Rule[] = [r01Water]

export function validate(m: SectorModel, opts?: { rules?: string[] }): Violation[] {
  const ctx: Ctx = { grid: new GridIndex(64), sizeM: m.meta.sizeM }
  return RULES.filter((r) => !opts?.rules || opts.rules.includes(r.id)).flatMap((r) => r.check(m, ctx))
}
