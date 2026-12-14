import type { Rect } from '../geometry'

/** uniform grid over bboxes: query returns the ids whose bbox intersects the query box */
export class GridIndex {
  private cells = new Map<string, string[]>()
  private boxes = new Map<string, Rect>()
  constructor(private cellM: number) {}

  private range(b: Rect) {
    const c = this.cellM
    return { x0: Math.floor(b.x / c), x1: Math.floor((b.x + b.w) / c), y0: Math.floor(b.y / c), y1: Math.floor((b.y + b.h) / c) }
  }

  /** ids are shared across rules: prefix them by kind (`water:`, `bld:`, `blk:`, `road:`); a repeated add is a no-op */
  add(id: string, bbox: Rect): void {
    if (this.boxes.has(id)) return
    this.boxes.set(id, bbox)
    const r = this.range(bbox)
    for (let x = r.x0; x <= r.x1; x++)
      for (let y = r.y0; y <= r.y1; y++) {
        const k = `${x},${y}`
        const l = this.cells.get(k)
        if (l) l.push(id); else this.cells.set(k, [id])
      }
  }

  query(bbox: Rect): string[] {
    const r = this.range(bbox), out = new Set<string>()
    for (let x = r.x0; x <= r.x1; x++)
      for (let y = r.y0; y <= r.y1; y++)
        for (const id of this.cells.get(`${x},${y}`) ?? []) {
          const b = this.boxes.get(id)!
          if (b.x <= bbox.x + bbox.w && bbox.x <= b.x + b.w && b.y <= bbox.y + bbox.h && bbox.y <= b.y + b.h) out.add(id)
        }
    return [...out]
  }
}
