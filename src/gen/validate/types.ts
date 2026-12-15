import type { Pt } from '../geometry'
import type { SectorModel } from '../types'
import type { GridIndex } from './grid'

export type Severity = 'error' | 'warn'
export interface Violation { rule: string; severity: Severity; at: Pt; ids: string[]; msg: string }
/** built once per validate call */
export interface Ctx { grid: GridIndex; sizeM: number }
/** a rule with mixed severities sets it per violation */
export type Rule = { id: string; severity: Severity; check(m: SectorModel, ctx: Ctx): Violation[] }
