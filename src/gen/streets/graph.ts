import * as clip from '../clip'
import type { MultiPolygon } from '../clip'
import { boxOf, makeNearTieCheck, pointInRings, ringArea, segTouchesBox, type Pt } from '../geometry'
import type { Road, Terrain } from '../types'
import * as trig from '../math'

export interface PlanarGraph {
  vertices: Pt[]
  edges: Array<{ a: number; b: number; roadId: string | null }>
}

type Edge = PlanarGraph['edges'][number]

const CELL = 200
const EPS = 1e-7

const dist = (a: Pt, b: Pt): number => trig.hypot(a.x - b.x, a.y - b.y)
const cellOf = (p: Pt): [number, number] => [Math.floor(p.x / CELL), Math.floor(p.y / CELL)]
const cellKey = (cx: number, cy: number): string => `${cx},${cy}`

/** nearest point to p on segment ab, clamped to the segment */
function nearestOnSegment(p: Pt, a: Pt, b: Pt): { pt: Pt; d: number } {
  const abx = b.x - a.x
  const aby = b.y - a.y
  const len2 = abx * abx + aby * aby || 1
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / len2))
  const pt = { x: a.x + t * abx, y: a.y + t * aby }
  return { pt, d: dist(p, pt) }
}

/** parametric segment-segment intersection; null when parallel/collinear or the hit isn't strictly interior to both */
function segIntersect(a: Pt, b: Pt, c: Pt, d: Pt): { t: number; u: number; pt: Pt } | null {
  const rx = b.x - a.x
  const ry = b.y - a.y
  const sx = d.x - c.x
  const sy = d.y - c.y
  const denom = rx * sy - ry * sx
  if (Math.abs(denom) < 1e-9) return null
  const t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / denom
  const u = ((c.x - a.x) * ry - (c.y - a.y) * rx) / denom
  if (t <= EPS || t >= 1 - EPS || u <= EPS || u >= 1 - EPS) return null
  return { t, u, pt: { x: a.x + t * rx, y: a.y + t * ry } }
}

function bboxCells(a: Pt, b: Pt): Array<[number, number]> {
  const cx0 = Math.floor(Math.min(a.x, b.x) / CELL)
  const cx1 = Math.floor(Math.max(a.x, b.x) / CELL)
  const cy0 = Math.floor(Math.min(a.y, b.y) / CELL)
  const cy1 = Math.floor(Math.max(a.y, b.y) / CELL)
  const cells: Array<[number, number]> = []
  for (let cx = cx0; cx <= cx1; cx++) for (let cy = cy0; cy <= cy1; cy++) cells.push([cx, cy])
  return cells
}

/**
 * Insert every road + boundary segment, welding endpoints (existing vertex within
 * snapTol reused; endpoint within snapTol of a segment interior splits it), then
 * a second pass splits every pair of segments that cross in the welded result.
 * Both passes bucket segments in a 200 m grid so only nearby pairs are tested.
 */
export function buildPlanarGraph(roads: Road[], boundaries: Pt[][], snapTol = 5): PlanarGraph {
  return weldGraph(roads, boundaries, snapTol).graph
}

/** longest cut (m) a chamfered hairpin corner is moved off its vertex */
const CHAMFER_M = 6
const HAIRPIN_COS = -0.1736 // cos 100 deg: a sharper turn than the no-hairpin bound

/** removes, in place, every vertex between two equal ones (the walk out to a dead-end graph vertex and back: S216 on S2982258224, v19) and a short near-reversal; chains a-b-c-b-a collapse to a. A hairpin with both legs long is chamfered into two bends, unless its corner is in `junctions` (another street meets it: it stays put). */
export function dropOutAndBack(all: Pt[], junctions?: Set<string>): Pt[] {
  for (let i = 1; i + 1 < all.length;) {
    const a = all[i - 1], b = all[i], c = all[i + 1]
    if (a.x === c.x && a.y === c.y) { all.splice(i, 2); i = Math.max(1, i - 1); continue }
    // a short stub that turns back on itself (a turn over 100 deg, the no-hairpin bound, with one leg under 15 m: S195 on S2982258224, S136 on S3017268931, S047 on S2982258224 beside A013) is cut off at its base
    const ux = b.x - a.x, uy = b.y - a.y, vx = c.x - b.x, vy = c.y - b.y, lu = trig.hypot(ux, uy), lv = trig.hypot(vx, vy)
    if (ux * vx + uy * vy < HAIRPIN_COS * lu * lv) {
      if (Math.min(lu, lv) < 15) { all.splice(i, 1); i = Math.max(1, i - 1); continue }
      if (junctions?.has(`${b.x},${b.y}`)) { i++; continue }
      // both legs long (S122 on 140004095): bend the corner in two, each bend under 90 deg, at most CHAMFER_M off the vertex
      const d = Math.min(CHAMFER_M, lu / 3, lv / 3)
      all.splice(i, 1, { x: b.x - (ux / lu) * d, y: b.y - (uy / lu) * d }, { x: b.x + (vx / lv) * d, y: b.y + (vy / lv) * d })
      i += 2
    } else i++
  }
  return all
}

/**
 * The streets as the planar graph laid them: every point moved to the vertex it welded to, an edge split
 * or cut on the way (another road's end, a crossing) as a vertex of its own, a free end extended to the
 * foreign edge it was linked to. Faces are cut from the graph, so streets drawn this way meet their blocks'
 * edges exactly (a street end welded 4 m away ran inside its block: P1 B0202). Other roads keep their points.
 */
export function snapStreets(roads: Road[], boundaries: Pt[][], snapTol = 5): Road[] {
  const { graph, seqOf, expand, link, onRing } = weldGraph(roads, boundaries, snapTol)
  // a vertex another edge meets (or a ring weld) is a junction: moving it would detach that street
  const deg = new Map<number, number>()
  for (const e of graph.edges) for (const v of [e.a, e.b]) deg.set(v, (deg.get(v) ?? 0) + 1)
  const junctions = new Set<string>()
  for (const [v, d] of deg) if (d > 2) junctions.add(`${graph.vertices[v].x},${graph.vertices[v].y}`)
  return roads.map((r) => {
    const seq = seqOf.get(r)
    if (r.class !== 'street' || !seq) return r
    // (vertex, the street's own point when it welded onto a ring: the street keeps it)
    const own = (i: number): Pt => {
      if (!onRing.has(seq[i])) return graph.vertices[seq[i]]
      junctions.add(`${r.points[i].x},${r.points[i].y}`)
      return r.points[i]
    }
    const pts: Pt[] = [own(0)]
    for (let i = 1; i < seq.length; i++) {
      for (const v of expand(seq[i - 1], seq[i]).slice(1, -1)) if (!onRing.has(v)) pts.push(graph.vertices[v])
      pts.push(own(i))
    }
    // a link is drawn only when it carries the street on: one that doubles back (onto the street itself or behind its end) stays a graph-only weld
    const ext = (v: number | undefined, end: Pt, prev: Pt): Pt[] => {
      if (v === undefined) return []
      const f = graph.vertices[v], ux = end.x - prev.x, uy = end.y - prev.y, wx = f.x - end.x, wy = f.y - end.y
      const turn = Math.abs(trig.atan2(ux * wy - uy * wx, ux * wx + uy * wy))
      return pts.some((q) => q.x === f.x && q.y === f.y) || turn > (100 * Math.PI) / 180 ? [] : [f]
    }
    const n = pts.length
    const all = [...ext(link.get(seq[0]), pts[0], pts[1] ?? pts[0]), ...pts, ...ext(link.get(seq[seq.length - 1]), pts[n - 1], pts[n - 2] ?? pts[n - 1])]
      .filter((q, i, a) => i === 0 || q.x !== a[i - 1].x || q.y !== a[i - 1].y)
    if (all.length < 2) return r
    dropOutAndBack(all, junctions)
    if (all.length < 2) return r
    const points = all.map((q) => ({ x: q.x, y: q.y }))
    return points.length === r.points.length && points.every((q, i) => q.x === r.points[i].x && q.y === r.points[i].y) ? r : { ...r, points }
  })
}

const turnDeg = (a: Pt, b: Pt, c: Pt): number => {
  const t = trig.atan2(c.y - b.y, c.x - b.x) - trig.atan2(b.y - a.y, b.x - a.x)
  return (Math.abs(trig.atan2(trig.sin(t), trig.cos(t))) * 180) / Math.PI
}

function weldGraph(roads: Road[], boundaries: Pt[][], snapTol: number) {
  const vertices: Pt[] = []
  const vGrid = new Map<number, number[]>()
  const edges = new Map<number, Edge>()
  const eGrid = new Map<string, Set<number>>()
  const dedup = new Map<string, number>()
  let nextId = 0

  // vertices live in a snapTol-sized grid, so a snap query only touches 3x3
  // small cells; ties on distance resolve as the old 200 m 3x3 scan did
  // (last visited wins: cell order dx-major, then insertion order).
  const VCELL = Math.max(snapTol, 1)
  const vCellOf = (p: Pt): [number, number] => [Math.floor(p.x / VCELL), Math.floor(p.y / VCELL)]

  const vAdd = (p: Pt): number => {
    const idx = vertices.length
    vertices.push(p)
    const [cx, cy] = vCellOf(p)
    const k = cx * 100003 + cy
    let arr = vGrid.get(k)
    if (!arr) { arr = []; vGrid.set(k, arr) }
    arr.push(idx)
    return idx
  }

  const vNear = (p: Pt): number => {
    const [cx, cy] = vCellOf(p)
    const [bx, by] = cellOf(p)
    let best = -1
    let bestD = snapTol
    let bestRank = -1
    const r = Math.ceil(snapTol / VCELL)
    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        const arr = vGrid.get((cx + dx) * 100003 + cy + dy)
        if (!arr) continue
        for (const i of arr) {
          const v = vertices[i]
          const d = trig.hypot(v.x - p.x, v.y - p.y)
          if (d > bestD) continue
          const rank = (Math.floor(v.x / CELL) - bx + 1) * 3 + (Math.floor(v.y / CELL) - by + 1)
          if (d < bestD || rank > bestRank || (rank === bestRank && i > best)) { bestD = d; best = i; bestRank = rank }
        }
      }
    }
    return best
  }

  const eKey = (a: number, b: number): string => (a < b ? `${a},${b}` : `${b},${a}`)

  const eGridAdd = (id: number, e: Edge): void => {
    for (const [cx, cy] of bboxCells(vertices[e.a], vertices[e.b])) {
      const k = cellKey(cx, cy)
      let s = eGrid.get(k)
      if (!s) { s = new Set(); eGrid.set(k, s) }
      s.add(id)
    }
  }

  const eGridRemove = (id: number, e: Edge): void => {
    for (const [cx, cy] of bboxCells(vertices[e.a], vertices[e.b])) eGrid.get(cellKey(cx, cy))?.delete(id)
  }

  const addEdge = (a: number, b: number, roadId: string | null): void => {
    if (a === b) return
    const key = eKey(a, b)
    if (dedup.has(key)) return
    const id = nextId++
    const e = { a, b, roadId }
    edges.set(id, e)
    dedup.set(key, id)
    eGridAdd(id, e)
  }

  const removeEdge = (id: number): Edge | undefined => {
    const e = edges.get(id)
    if (!e) return undefined
    eGridRemove(id, e)
    edges.delete(id)
    dedup.delete(eKey(e.a, e.b))
    return e
  }

  // how the graph subdivided an edge (a, b): its interior vertices from a to b; a road's point sequence expands through them
  const sub = new Map<string, { a: number; mid: number[] }>()
  const subdivide = (a: number, b: number, mid: number[]): void => { const m = mid.filter((v) => v !== a && v !== b); if (m.length) sub.set(eKey(a, b), { a, mid: m }) }
  const expand = (p: number, q: number, depth = 0): number[] => {
    const d = sub.get(eKey(p, q))
    if (!d || depth > 64) return [p, q]
    const mid = d.a === p ? d.mid : [...d.mid].reverse(), seq = [p, ...mid, q]
    return seq.slice(1).flatMap((v, i) => expand(seq[i], v, depth + 1).slice(i ? 1 : 0))
  }
  const link = new Map<number, number>() // a free road end -> the foot on the foreign edge it was linked to
  const onRing = new Set<number>() // vertices of the boundary rings (window, land): not roads, so no street is drawn onto them
  const seqOf = new Map<Road, number[]>()

  const splitEdge = (id: number, proj: Pt): number => {
    const e = removeEdge(id)!
    const v = vAdd(proj)
    if (e.roadId === null) onRing.add(v)
    subdivide(e.a, e.b, [v])
    addEdge(e.a, v, e.roadId)
    addEdge(v, e.b, e.roadId)
    return v
  }

  /** vertex for p: reuse a vertex within snapTol, else split a nearby edge interior, else create one */
  const weld = (p: Pt): number => {
    const hitV = vNear(p)
    if (hitV >= 0) return hitV
    const [cx, cy] = cellOf(p)
    let bestId = -1
    let bestD = snapTol
    let bestPt: Pt | null = null
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const ids = eGrid.get(cellKey(cx + dx, cy + dy))
        if (!ids) continue
        for (const id of ids) {
          const e = edges.get(id)
          if (!e) continue
          const { pt, d } = nearestOnSegment(p, vertices[e.a], vertices[e.b])
          if (d <= bestD) { bestD = d; bestId = id; bestPt = pt }
        }
      }
    }
    if (bestId >= 0 && bestPt) return splitEdge(bestId, bestPt)
    return vAdd(p)
  }

  const addPolyline = (points: Pt[], roadId: string | null, closed: boolean): number[] => {
    const n = points.length
    const steps = closed ? n : n - 1
    const seq: number[] = []
    if (closed) {
      for (let i = 0; i < steps; i++) { const a = weld(points[i]), b = weld(points[(i + 1) % n]); addEdge(a, b, roadId); if (!i) seq.push(a); seq.push(b) }
      return seq
    }
    seq.push(weld(points[0]))
    for (let i = 1; i < n; i++) {
      const a = seq[seq.length - 1], b = weld(points[i])
      // an interior point welded (moved) onto a vertex the road would double back through (> 90 deg against its next point) stays on the previous vertex (seq keeps
      // its index per point): the next point carries the road on (S2268 S439 snapped 5 m back onto S323's last bend, v17)
      if (i < n - 1 && b !== a && trig.hypot(vertices[b].x - points[i].x, vertices[b].y - points[i].y) > 1 && turnDeg(vertices[a], vertices[b], points[i + 1]) > 90) { seq.push(a); continue }
      addEdge(a, b, roadId); seq.push(b)
    }
    return seq
  }

  for (const ring of boundaries) addPolyline(ring, null, true)
  for (let i = 0; i < vertices.length; i++) onRing.add(i)
  for (const road of [...roads].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)))
    seqOf.set(road, addPolyline(road.points, road.id, false))

  // weld only looks at edges that already exist, so a vertex inserted before a later
  // road passed by was never joined to it: a free road end within 2 x snapTol of a
  // foreign edge gets linked to its foot, and any vertex lying on a foreign edge
  // splits it (this also folds collinear overlaps onto shared edges). Left
  // alone, pruneDanglers eats the street / a spur lives inside a face and the
  // lots ignore it.
  const degree = new Map<number, number>(), cls = new Map(roads.map((r) => [r.id, r.class]))
  for (const e of edges.values()) for (const v of [e.a, e.b]) degree.set(v, (degree.get(v) ?? 0) + 1)
  for (const v of [...degree.keys()].sort((x, y) => x - y)) {
    const free = degree.get(v) === 1
    const own = free ? [...edges.values()].find((e) => e.a === v || e.b === v) : undefined
    const [cx, cy] = cellOf(vertices[v])
    let bestId = -1
    // an arterial stops up to a trace step short of the water and the smoothing moves its end a little: its link to the land ring reaches 3 x snapTol (A005 on S3017268931 ended 10.4 m off the shore and cut no block)
    const arterialEnd = free && own!.roadId !== null && cls.get(own!.roadId) === 'arterial'
    let bestD = free ? (arterialEnd ? 3 : 2) * snapTol : 0.5
    let bestPt: Pt | null = null
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const id of eGrid.get(cellKey(cx + dx, cy + dy)) ?? []) {
          const e = edges.get(id)
          if (!e || e.a === v || e.b === v) continue
          const { pt, d } = nearestOnSegment(vertices[v], vertices[e.a], vertices[e.b])
          if (d < bestD && (!arterialEnd || d < 2 * snapTol || e.roadId === null)) { bestD = d; bestId = id; bestPt = pt }
        }
      }
    }
    if (bestId < 0 || !bestPt) continue
    const e = removeEdge(bestId)!
    // a free end lying exactly on the edge (a spoke starting on a ring road laid down after it) splits the edge
    // at itself: linking it to a coincident new vertex made a zero-length edge, which has no angle for the face walk
    if (free && bestD >= 1e-3) {
      const end = [e.a, e.b].find((i) => trig.hypot(vertices[i].x - bestPt!.x, vertices[i].y - bestPt!.y) < 1)
      const w = end ?? vAdd(bestPt)
      addEdge(e.a, w, e.roadId)
      addEdge(w, e.b, e.roadId)
      addEdge(v, w, own!.roadId)
      subdivide(e.a, e.b, [w]); if (e.roadId === null) onRing.add(w); else link.set(v, w)
    } else {
      addEdge(e.a, v, e.roadId)
      addEdge(v, e.b, e.roadId)
      subdivide(e.a, e.b, [v])
    }
  }

  // --- intersection pass over the welded snapshot: gather every crossing, then
  // cut each edge once at all of its crossings (sorted along its length) ---
  const wNear = (p: Pt): number => {
    const hit = vNear(p)
    return hit >= 0 ? hit : vAdd(p)
  }
  // a crossing welded onto a vertex within snapTol moves the cut point off the line, so an edge can still cross another after the cut: cut again, on the new edges
  let mark = 0
  for (let pass = 0; pass < 4; pass++) {
    const snapshot = [...edges.entries()]
    const passStart = nextId
    const grid = new Map<string, number[]>()
    snapshot.forEach(([, e], i) => {
      for (const [cx, cy] of bboxCells(vertices[e.a], vertices[e.b])) {
        const k = cellKey(cx, cy)
        let arr = grid.get(k)
        if (!arr) { arr = []; grid.set(k, arr) }
        arr.push(i)
      }
    })

    const cuts: Array<Array<{ t: number; pt: Pt; ring: boolean }>> = snapshot.map(() => [])
    const tested = new Set<number>()
    for (const key of [...grid.keys()].sort()) {
      const ids = grid.get(key)!
      for (let x = 0; x < ids.length; x++) {
        for (let y = x + 1; y < ids.length; y++) {
          const i = ids[x]
          const j = ids[y]
          const pk = i < j ? i * snapshot.length + j : j * snapshot.length + i
          if (pass > 0 && snapshot[i][0] < mark && snapshot[j][0] < mark) continue // only the edges the last pass cut can cross anything new
          if (tested.has(pk)) continue
          tested.add(pk)
          const ei = snapshot[i][1]
          const ej = snapshot[j][1]
          if (ei.a === ej.a || ei.a === ej.b || ei.b === ej.a || ei.b === ej.b) continue
          const hit = segIntersect(vertices[ei.a], vertices[ei.b], vertices[ej.a], vertices[ej.b])
          if (!hit) continue
          cuts[i].push({ t: hit.t, pt: hit.pt, ring: ej.roadId === null })
          cuts[j].push({ t: hit.u, pt: hit.pt, ring: ei.roadId === null })
        }
      }
    }

    let cut = false
    for (let i = 0; i < snapshot.length; i++) {
      if (cuts[i].length === 0) continue
      cut = true
      const [id, e] = snapshot[i]
      removeEdge(id)
      const sorted = cuts[i].slice().sort((p, q) => p.t - q.t), chain = sorted.map((c) => wNear(c.pt))
      sorted.forEach((c, k) => { if (c.ring || e.roadId === null) onRing.add(chain[k]) })
      const seq = [e.a, ...chain, e.b]
      subdivide(e.a, e.b, chain)
      for (let k = 0; k < seq.length - 1; k++) addEdge(seq[k], seq[k + 1], e.roadId)
    }
    if (!cut) break
    mark = passStart
  }

  const finalEdges = [...edges.values()].sort((p, q) => p.a - q.a || p.b - q.b)
  return { graph: { vertices, edges: finalEdges } as PlanarGraph, seqOf, expand, link, onRing }
}

/** iteratively drops degree-1 vertices (cul-de-sacs do not split faces) */
export function pruneDanglers(g: PlanarGraph): PlanarGraph {
  const n = g.vertices.length
  const incident: number[][] = Array.from({ length: n }, () => [])
  g.edges.forEach((e, i) => { incident[e.a].push(i); incident[e.b].push(i) })
  const degree = incident.map((l) => l.length)
  const removed = new Array(g.edges.length).fill(false)
  const queue: number[] = []
  for (let v = 0; v < n; v++) if (degree[v] === 1) queue.push(v)
  while (queue.length > 0) {
    const v = queue.pop()!
    if (degree[v] !== 1) continue
    const ei = incident[v].find((i) => !removed[i])
    if (ei === undefined) continue
    removed[ei] = true
    const e = g.edges[ei]
    const other = e.a === v ? e.b : e.a
    degree[v] -= 1
    degree[other] -= 1
    if (degree[other] === 1) queue.push(other)
  }
  return { vertices: g.vertices, edges: g.edges.filter((_, i) => !removed[i]) }
}

/**
 * Half-edge walk: at each vertex, outgoing edges are sorted by angle and a
 * directed edge (u,v) continues into the next edge clockwise around v. This
 * partitions every directed edge into exactly one ring per face — every
 * bounded (inner) face plus one unbounded outer-boundary ring PER CONNECTED
 * COMPONENT (R9: a component disconnected from the rest of the graph, e.g. an
 * isolated loop or a dangling stub, gets its own outer ring too, not just the
 * graph's single largest one). Inner faces come out counter-clockwise
 * (ringArea > 0); every component's outer boundary comes out clockwise
 * (ringArea <= 0) — see the filter below.
 */
export function facesOf(g: PlanarGraph): Pt[][] {
  const n = g.vertices.length
  const neighborSet: Array<Set<number>> = Array.from({ length: n }, () => new Set())
  for (const e of g.edges) {
    if (e.a === e.b) continue
    neighborSet[e.a].add(e.b)
    neighborSet[e.b].add(e.a)
  }
  const sortedAdj: number[][] = neighborSet.map((set, v) => {
    const p = g.vertices[v]
    return [...set].sort((i, j) => {
      const ai = trig.atan2(g.vertices[i].y - p.y, g.vertices[i].x - p.x)
      const aj = trig.atan2(g.vertices[j].y - p.y, g.vertices[j].x - p.x)
      return ai - aj
    })
  })
  const indexIn: Array<Map<number, number>> = sortedAdj.map((list) => new Map(list.map((w, i) => [w, i])))

  const visited = new Set<string>()
  const rings: Pt[][] = []
  for (const e of g.edges) {
    if (e.a === e.b) continue
    for (const [u0, v0] of [[e.a, e.b], [e.b, e.a]] as const) {
      if (visited.has(`${u0},${v0}`)) continue
      const ringIdx: number[] = []
      let u = u0
      let v = v0
      let guard = g.edges.length * 2 + 4
      while (guard-- > 0) {
        visited.add(`${u},${v}`)
        ringIdx.push(u)
        const list = sortedAdj[v]
        const idx = indexIn[v].get(u)!
        const w = list[(idx - 1 + list.length) % list.length]
        u = v
        v = w
        if (u === u0 && v === v0) break
      }
      rings.push(ringIdx.map((i) => g.vertices[i]))
    }
  }
  // Each CONNECTED COMPONENT gets its own outer-boundary ring from this walk,
  // not just the graph's single largest one (R9) — a component disconnected
  // from everything else (an isolated loop, a dangling stub) still produces
  // a real ring for its own outside. With this turn rule every inner face
  // comes out CCW (ringArea > 0) and every component's outer boundary comes
  // out CW (ringArea <= 0, confirmed empirically for both bounded outer
  // rings and the degenerate zero-area "slit" rings a dangling stub leaves),
  // so drop every ring that isn't strictly positive-area instead of hunting
  // for "the" outer ring. Do not try to subtract hole rings (an isolated
  // loop's own footprint) from the faces around it — out of scope here.
  return rings.filter((r) => new Set(r.map((p) => `${p.x},${p.y}`)).size >= 3 && ringArea(r) > 0)
}

const samePt = (a: Pt, b: Pt): boolean => trig.hypot(a.x - b.x, a.y - b.y) < 1e-6

/** repeated-vertex spans v[i..j] (i < j) of a ring */
export function repeatSpans(ring: Pt[]): Array<[number, number]> {
  // vertices bucketed on a 1 mm grid (samePt is 1e-6 m): a pair can only share a bucket or touch a neighbour, so the scan is not quadratic
  const out: Array<[number, number]> = [], cell = new Map<string, number[]>(), at = (p: Pt) => [Math.round(p.x * 1e3), Math.round(p.y * 1e3)]
  ring.forEach((p, i) => { const [cx, cy] = at(p), k = `${cx},${cy}`, a = cell.get(k); if (a) a.push(i); else cell.set(k, [i]) })
  for (let i = 0; i < ring.length; i++) {
    const [cx, cy] = at(ring[i]), js: number[] = []
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const j of cell.get(`${cx + dx},${cy + dy}`) ?? []) if (j > i && samePt(ring[i], ring[j])) js.push(j)
    for (const j of js.sort((a, b) => a - b)) out.push([i, j])
  }
  return out
}

/** out-and-back filament (cul-de-sac / bridge street): span reads the same both ways */
export function isPalindromeSpan(ring: Pt[], i: number, j: number): boolean {
  for (let k = 0; i + k < j - k; k++) if (!samePt(ring[i + k], ring[j - k])) return false
  return true
}

/**
 * Excise zero-area zig-zags (a ring that runs forward, back and forward again
 * along one line), innermost first. Spans with real area and palindromic
 * filaments (cul-de-sacs, bridge streets) are never touched.
 */
const faceMemo = new WeakMap<Pt[], Pt[]>() // per ring object: the lot stage asks again for every piece of a block; the result is shared, never edited
export function simplifyFace(ring: Pt[]): Pt[] {
  const memo = faceMemo.get(ring)
  if (memo) return memo
  const res = simplifyFaceRaw(ring)
  faceMemo.set(ring, res)
  return res
}
function simplifyFaceRaw(ring: Pt[]): Pt[] {
  let out = [...ring]
  const keep = (rot: Pt[], i: number, j: number) => !isPalindromeSpan(rot, i, j) && Math.abs(ringArea(rot.slice(i, j))) < 1
  search: for (;;) {
    // no span (either way round) can be cut: skip the rotation scan below, which is quadratic on long rings
    const pairs = repeatSpans(out)
    if (!pairs.some(([i, j]) => keep(out, i, j) || keep([...out.slice(j), ...out.slice(0, j)], 0, out.length - (j - i)))) return out
    // spans may wrap the ring start, so look from every rotation
    for (let r = 0; r < out.length; r++) {
      const rot = [...out.slice(r), ...out.slice(0, r)]
      let best: [number, number] | null = null
      for (const [i, j] of repeatSpans(rot)) {
        if (best && j - i >= best[1] - best[0]) continue
        if (!keep(rot, i, j)) continue
        best = [i, j]
      }
      if (best) {
        rot.splice(best[0] + 1, best[1] - best[0])
        out = rot
        continue search
      }
    }
    return out
  }
}

/** vertices with exactly four incident edges, all belonging to roads (not boundary pseudo-edges) */
export function degree4Vertices(g: PlanarGraph): Pt[] {
  const n = g.vertices.length
  const incident: Edge[][] = Array.from({ length: n }, () => [])
  for (const e of g.edges) {
    if (e.a === e.b) continue
    incident[e.a].push(e)
    incident[e.b].push(e)
  }
  const out: Pt[] = []
  for (let v = 0; v < n; v++) {
    const es = incident[v]
    if (es.length === 4 && es.every((e) => e.roadId !== null)) out.push(g.vertices[v])
  }
  return out
}

/** clip rings are closed; ours are open (no repeated first point) */
function openRing(ring: Pt[]): Pt[] {
  const a = ring[0]
  const b = ring[ring.length - 1]
  return ring.length > 3 && a.x === b.x && a.y === b.y ? ring.slice(0, -1) : ring
}

/** largest-by-area polygon in a clip result, its outer ring only (holes ignored) */
function largestRing(result: MultiPolygon): Pt[] | null {
  let best: Pt[] | null = null
  let bestArea = 0
  for (const poly of result) {
    const outer = poly[0]
    if (!outer) continue
    const pts = outer.map(([x, y]) => ({ x, y }))
    const area = Math.abs(ringArea(pts))
    if (area > bestArea) { bestArea = area; best = openRing(pts) }
  }
  return best
}

/**
 * face ∩ land; faces with no land dropped, a face split by water keeps only its largest piece.
 * A face no land edge comes near is wholly on land or wholly at sea: sea drops it, land only
 * needs the clipper's own normalisation of the ring (a lone-ring union), not the
 * intersection against the whole coastline.
 */
export function clipFacesToLand(faces: Pt[][], terrain: Terrain): Array<{ poly: Pt[]; footprint: Pt[] }> {
  const out: Array<{ poly: Pt[]; footprint: Pt[] }> = []
  const landEdges: Array<[Pt, Pt]> = []
  for (const poly of terrain.land) {
    for (const ring of poly) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i]
        const b = ring[(i + 1) % ring.length]
        landEdges.push([{ x: a[0], y: a[1] }, { x: b[0], y: b[1] }])
      }
    }
  }
  const nearTie = makeNearTieCheck(terrain.land.flat(2))
  const landRings = terrain.land.map((poly) => poly.map((ring) => ring.map(([x, y]) => ({ x, y }))))
  for (const poly of faces) {
    const ring = poly.map((p) => [p.x, p.y] as [number, number])
    const box = boxOf(poly)
    let result: MultiPolygon | undefined
    // a near-tie would snap face coordinates to the coastline's: clip for real
    if (!landEdges.some(([a, b]) => segTouchesBox(a, b, box)) && !nearTie(ring)) {
      const c = { x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2 }
      if (!landRings.some((rings) => pointInRings(c, rings))) continue
      result = clip.union([ring])
    }
    result ??= clip.intersection([ring], terrain.land)
    const footprint = largestRing(result)
    if (footprint) out.push({ poly: openRing(poly), footprint })
  }
  return out
}

function ringPerimeter(ring: Pt[]): number {
  let p = 0
  for (let i = 0; i < ring.length; i++) p += dist(ring[i], ring[(i + 1) % ring.length])
  return p
}

function isSliver(ring: Pt[], minArea: number, minWidth: number): boolean {
  const area = Math.abs(ringArea(ring))
  const perim = ringPerimeter(ring)
  const width = perim > 0 ? (2 * area) / perim : 0
  return area < minArea || width < minWidth
}

/**
 * Drops a face below minArea or minWidth (= 2×area/perimeter). Nothing is
 * unioned into a neighbour, so no block ever spans the street that bounded
 * the sliver.
 */
export function dropSlivers(faces: Pt[][], minArea = 2000, minWidth = 20): Pt[][] {
  return faces.filter((f) => !isSliver(f, minArea, minWidth))
}

export function windowRing(sizeM: number): Pt[] {
  return [{ x: 0, y: 0 }, { x: sizeM, y: 0 }, { x: sizeM, y: sizeM }, { x: 0, y: sizeM }]
}
