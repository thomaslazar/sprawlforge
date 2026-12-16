import { difference, inflateFast as inflate, intersection, type Geom, type Polygon } from '../../clip'
import { bboxOf, interiorCentroid, ringArea, type Pt } from '../../geometry'
import { hashSeed, mulberry32, type Rng } from '../../rng'
import type { Furniture, GreenContext } from '../../types'
import { pickProgramme, type Programme } from './programmes'
import { fountainAt, features, spurs } from './features'
import { paths, streetEntrances } from './paths'
import { fitTo, woodsAndLawn } from './trees'

export { DERELICT, PROGRAMMES, pickProgramme } from './programmes'
export type { PathStyle, Programme } from './programmes'

/** under this area, or with a mean width under MIN_WIDTH, a lot only gets a patch of trees */
const MIN_AREA = 50, MIN_WIDTH = 4
const pts = (r: [number, number][]): Pt[] => r.map(([x, y]) => ({ x, y }))
const ring = (r: Pt[]) => r.map((q) => [q.x, q.y] as [number, number])

/**
 * Furniture of one green lot: woods and a lawn drawn from the context's programme.
 * `holes` are rings inside the lot that stay empty (a lot is one ring; a pond cut leaves none, so this is only for callers that have them).
 * Draws: the programme, the woods share, then the clusters; features and paths come from their own streams.
 * Order: ponds and structures first (woods keep 3 m off them, paths run to them), then woods, paths, spurs to what no path reaches, a fountain at a junction.
 */
export function furnish(lot: Pt[], ctx: GreenContext, rng: Rng, o: { greenery: number; /** a forced programme (a derelict lot) */ programme?: Programme; /** a curated corporate park: the formal garden only */ curated?: boolean; entrances?: Pt[]; /** entrances added to whatever the street side gives (a landmark's door side) */ extraEntrances?: Pt[]; /** the lot's block outline: where no entrances are given, the street side is where the lot meets it */ block?: Pt[]; holes?: Pt[][]; /** water and other ground the furniture keeps off */ avoid?: Geom[] }): Furniture[] & { programme?: Programme } {
  const area = Math.abs(ringArea(lot))
  const perim = lot.reduce((s, q, i) => s + Math.hypot(lot[(i + 1) % lot.length].x - q.x, lot[(i + 1) % lot.length].y - q.y), 0)
  const prog = o.programme ?? pickProgramme(ctx, rng, area, o.curated), share = prog.woods[0] + rng.next() * (prog.woods[1] - prog.woods[0])
  const done = (f: Furniture[]) => Object.assign(f, { programme: prog })
  // a speck gets nothing; shortcut: a sliver is one tree patch over the whole lot, no dots, enough until slivers need more
  if (area < MIN_AREA) return done([])
  // water is clipped to the lot's box once: a shore polygon has thousands of points and every later clip would read them all
  const bb = bboxOf(lot), box: Geom = [[[bb.x - 10, bb.y - 10], [bb.x + bb.w + 10, bb.y - 10], [bb.x + bb.w + 10, bb.y + bb.h + 10], [bb.x - 10, bb.y + bb.h + 10]]]
  const near: Polygon[] = (o.avoid ?? []).flatMap((g) => intersection(g, box))
  const off0 = [...(o.holes ?? []).map((h) => [ring(h)] as Geom), ...near]
  const sliver = (2 * area) / perim < MIN_WIDTH
  const feat = !sliver && (prog.water || prog.structures.length) ? features(lot, prog, mulberry32(hashSeed('features', Math.floor(rng.next() * 1e9))), { off: off0 }) : []
  // woods keep 3 m off ponds and structures
  const off = [...off0, ...feat.map((f) => inflate(ring(f.ring), 3))]
  let geom: Geom = [ring(lot)]
  if (off.length) {
    // the biggest dry piece; a lot cut in several keeps only that (the rest stays plain green)
    const dry = difference(geom, ...off).filter((pg) => pg.length >= 1).sort((a, b) => Math.abs(ringArea(pts(b[0]))) - Math.abs(ringArea(pts(a[0]))))[0]
    if (!dry || Math.abs(ringArea(pts(dry[0]))) < MIN_AREA) return done([])
    geom = dry as Geom
  }
  if (sliver) { const patch = fitTo(geom, lot, MIN_AREA / 10); return done(patch ? [{ kind: 'trees', ring: patch }] : []) }
  const items = woodsAndLawn(geom, lot, area, share * (ctx === 'park' ? 0.5 + o.greenery : (0.5 + o.greenery) ** 2), prog.scatter, rng, (o.greenery / 0.5) ** 1.5) // leftover ground reacts harder than parks: barren x0.4, leafy x1.8 woods; copses x0.16 / x2.2
  items.push(...feat)
  // paths: rare on a margin or an edge; entrances default to the street side
  // a park lot on a bank gets a path along the water whatever its programme
  const styles = ctx === 'park' && near.length && prog.paths.length && !prog.paths.includes('water') ? [...prog.paths, 'water' as const] : prog.paths
  if (styles.length && (ctx !== 'margin' && ctx !== 'edge' || rng.chance(0.3))) {
    const pr = mulberry32(hashSeed('paths', Math.floor(rng.next() * 1e9)))
    const ent = [...(o.entrances ?? (o.block ? streetEntrances(lot, o.block, pr) : [])), ...(o.extraEntrances ?? [])]
    const water: Pt[][] | undefined = styles.includes('water') ? [...near.map((pg) => pts(pg[0])), ...feat.filter((f) => f.kind === 'pond').map((f) => f.ring)] : undefined
    // ponds and structures are where paths lead; a path stops at their edge
    const dest = feat.filter((f) => f.kind !== 'shed').map((f) => interiorCentroid(f.ring))
    const mine = paths(lot, styles, dest, ent, pr, { water, off: [...off0, ...feat.map((f) => [ring(f.ring)] as Geom)] })
    items.push(...mine, ...spurs(lot, [...items, ...mine]))
    // a fountain per 40,000 m2 (at most 3), each at the junction farthest from the other spots
    if (prog.structures.includes('fountain')) for (let n = Math.min(3, 1 + Math.floor(area / 40000)); n > 0; n--) { const fountain = fountainAt(lot, items, pr); if (!fountain) break; items.push(fountain) }
  }
  return done(items)
}
