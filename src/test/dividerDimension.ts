import { divider, slope } from '../gen/hydro/metrics'
import type { Pt } from '../gen/geometry'

/** fractal dimension from the divider lengths: D = 1 - slope(log L over log ruler). Test-only: Math.log is not portable across engines, so it stays out of src/gen. */
export function dividerDimension(l: Pt[], rulers = [50, 100, 200, 400, 800]): number {
  return 1 - slope(rulers.map(Math.log), rulers.map((r) => Math.log(divider(l, r))))
}
