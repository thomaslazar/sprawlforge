import { difference, intersection, type Geom } from '../../clip'
import { bboxOf, ringArea, type Pt } from '../../geometry'
import { hashSeed, mulberry32, type Rng } from '../../rng'
import type { Furniture, GreenContext } from '../../types'
import { pickProgramme, type Programme } from './programmes'
import { paths, streetEntrances } from './paths'
import { fitTo, woodsAndLawn } from './trees'

export { PROGRAMMES, pickProgramme } from './programmes'
export type { PathStyle, Programme } from './programmes'

/** under this area, or with a mean width under MIN_WIDTH, a lot only gets a patch of trees */
const MIN_AREA = 50, MIN_WIDTH = 4
const pts = (r: [number, number][]): Pt[] => r.map(([x, y]) => ({ x, y }))
const ring = (r: Pt[]) => r.map((q) => [q.x, q.y] as [number, number])

/**
 * Furniture of one green lot: woods and a lawn drawn from the context's programme.
 * `holes` are rings inside the lot that stay empty (a lot is one ring; a pond cut leaves none, so this is only for callers that have them).
 * Draws: the programme, the woods share, then the clusters; paths come from their own stream.
 */
export function furnish(lot: Pt[], ctx: GreenContext, rng: Rng, o: { greenery: number; entrances?: Pt[]; /** the lot's block outline: where no entrances are given, the street side is where the lot meets it */ block?: Pt[]; holes?: Pt[][]; /** water and other ground the furniture keeps off */ avoid?: Geom[] }): Furniture[] & { programme?: Programme } {
  const area = Math.abs(ringArea(lot))
  const perim = lot.reduce((s, q, i) => s + Math.hypot(lot[(i + 1) % lot.length].x - q.x, lot[(i + 1) % lot.length].y - q.y), 0)
  const prog = pickProgramme(ctx, rng, area), share = prog.woods[0] + rng.next() * (prog.woods[1] - prog.woods[0])
  const done = (f: Furniture[]) => Object.assign(f, { programme: prog })
  // a speck gets nothing; shortcut: a sliver is one tree patch over the whole lot, no dots, enough until slivers need more
  if (area < MIN_AREA) return done([])
  const off = [...(o.holes ?? []).map((h) => [ring(h)] as Geom), ...(o.avoid ?? [])]
  let geom: Geom = [ring(lot)]
  if (off.length) {
    // the biggest dry piece; a lot cut in several keeps only that (the rest stays plain green)
    const dry = difference(geom, ...off).filter((pg) => pg.length >= 1).sort((a, b) => Math.abs(ringArea(pts(b[0]))) - Math.abs(ringArea(pts(a[0]))))[0]
    if (!dry || Math.abs(ringArea(pts(dry[0]))) < MIN_AREA) return done([])
    geom = dry as Geom
  }
  if ((2 * area) / perim < MIN_WIDTH) { const patch = fitTo(geom, lot, MIN_AREA / 10); return done(patch ? [{ kind: 'trees', ring: patch }] : []) }
  const items = woodsAndLawn(geom, lot, area, share * (0.5 + o.greenery), prog.scatter, rng)
  // paths: rare on a margin or an edge; entrances default to the street side
  if (prog.paths.length && (ctx !== 'margin' && ctx !== 'edge' || rng.chance(0.3))) {
    const pr = mulberry32(hashSeed('paths', Math.floor(rng.next() * 1e9)))
    const ent = o.entrances ?? (o.block ? streetEntrances(lot, o.block, pr) : [])
    let water: Pt[][] | undefined
    if (prog.paths.includes('water')) {
      const b = bboxOf(lot), box: Geom = [[[b.x - 10, b.y - 10], [b.x + b.w + 10, b.y - 10], [b.x + b.w + 10, b.y + b.h + 10], [b.x - 10, b.y + b.h + 10]]]
      water = (o.avoid ?? []).flatMap((g) => intersection(g, box)).map((pg) => pts(pg[0]))
    }
    items.push(...paths(lot, prog.paths, [], ent, pr, { water, off }))
  }
  return done(items)
}
