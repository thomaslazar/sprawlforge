import { pointAtT, polylineLength, type Pt } from '../geometry'
import { nearestOnPolyline } from '../geometry'
import { endMeetings } from './endmeetings'
export { endMeetings }
import * as trig from '../math'

/** cheap reject: bounding boxes (each padded by `pad`) don't even overlap, so no point of `a` can be within `pad` of `b` */
export function bboxesFar(a: Pt[], b: Pt[], pad: number): boolean {
  const box = (pts: Pt[]) => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const p of pts) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y) }
    return { minX, minY, maxX, maxY }
  }
  const ba = box(a)
  const bb = box(b)
  return ba.maxX + pad < bb.minX || bb.maxX + pad < ba.minX || ba.maxY + pad < bb.minY || bb.maxY + pad < ba.minY
}

/** longest contiguous arc-length run (sampled along `a`, 10 m steps) where a's distance to `b` stays under `threshold` */
export function maxCloseRun(a: Pt[], b: Pt[], threshold: number): number {
  const lenA = polylineLength(a)
  const steps = Math.max(1, Math.round(lenA / 10))
  let run = 0
  let maxRun = 0
  for (let s = 0; s <= steps; s++) {
    const pt = pointAtT(a, s / steps)
    const { dist } = nearestOnPolyline(pt, b)
    if (dist < threshold) run += lenA / steps
    else { maxRun = Math.max(maxRun, run); run = 0 }
  }
  return Math.max(maxRun, run)
}

/** largest direction change (degrees) at any interior vertex */
export function maxBendDeg(pts: Pt[]): number {
  let m = 0
  for (let i = 1; i < pts.length - 1; i++) {
    const a = trig.atan2(pts[i].y - pts[i - 1].y, pts[i].x - pts[i - 1].x)
    const b = trig.atan2(pts[i + 1].y - pts[i].y, pts[i + 1].x - pts[i].x)
    let d = Math.abs(b - a)
    if (d > Math.PI) d = 2 * Math.PI - d
    m = Math.max(m, (d * 180) / Math.PI)
  }
  return m
}
