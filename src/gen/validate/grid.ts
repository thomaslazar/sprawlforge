import type { Rect } from '../geometry'

const key = (x: number, y: number) => (x + 32768) * 65536 + (y + 32768)
interface Entry { id: string; b: Rect; stamp: number }

/** uniform grid over bboxes: query returns the ids whose bbox intersects the query box */
export class GridIndex {
  private cells = new Map<number, Entry[]>()
  private ids = new Set<string>()
  private stamp = 0
  constructor(private cellM: number) {}

  private range(b: Rect) {
    const c = this.cellM
    return { x0: Math.floor(b.x / c), x1: Math.floor((b.x + b.w) / c), y0: Math.floor(b.y / c), y1: Math.floor((b.y + b.h) / c) }
  }

  /** ids are shared across rules: prefix them by kind (`water:`, `bld:`, `blk:`, `road:`); a repeated add is a no-op */
  add(id: string, bbox: Rect): void {
    if (this.ids.has(id)) return
    this.ids.add(id)
    const e: Entry = { id, b: bbox, stamp: 0 }, r = this.range(bbox)
    for (let x = r.x0; x <= r.x1; x++)
      for (let y = r.y0; y <= r.y1; y++) {
        const k = key(x, y), l = this.cells.get(k)
        if (l) l.push(e); else this.cells.set(k, [e])
      }
  }

  query(bbox: Rect): string[] {
    const r = this.range(bbox), out: string[] = [], s = ++this.stamp
    for (let x = r.x0; x <= r.x1; x++)
      for (let y = r.y0; y <= r.y1; y++)
        for (const e of this.cells.get(key(x, y)) ?? []) {
          if (e.stamp === s) continue
          const b = e.b
          if (b.x <= bbox.x + bbox.w && bbox.x <= b.x + b.w && b.y <= bbox.y + bbox.h && bbox.y <= b.y + b.h) { e.stamp = s; out.push(e.id) }
        }
    return out
  }
}
