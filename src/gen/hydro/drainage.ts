import { hashSeed, mulberry32 } from '../rng'
import { buildElevation } from './elevation'
import { CELL, N, type HydroNode, type MetroWaterParams } from './types'

export interface Depression { spillCell: number; cells: number[]; level: number }
export interface DrainEdge { id: string; from: string; to: string; cells: number[]; order: number; catchmentKm2: number }
export interface Drainage {
  filled: Float64Array
  dir: Int32Array               // D8 target cell, -1 = outlet (sea or metro border)
  acc: Float64Array             // km2 draining through the cell
  depressions: Depression[]
  nodes: HydroNode[]
  edges: DrainEdge[]
}

const CELL_KM2 = (CELL / 1000) ** 2
const STREAM_KM2 = 4
const EPS = 1e-6      // flats rise by EPS per step from the spill, so they drain toward it
const DEPTH_MIN = 0.05 // filled - h above this counts as a depression (EPS drift stays below it)
const DX = [1, -1, 0, 0, 1, -1, 1, -1], DY = [0, 0, 1, -1, 1, 1, -1, -1]

/** Border cells on the side away from the sea (any side when dry) that receive an upstream catchment. */
function inflowCells(seed: number, p: MetroWaterParams, seaDir: { x: number; y: number } | null): Map<number, number> {
  const rng = mulberry32(hashSeed(seed, 'hydro-inflow'))
  const d = seaDir ? { x: -seaDir.x, y: -seaDir.y } : rng.pick([{ x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 }])
  const out = new Map<number, number>()
  const used: number[] = []
  for (let k = 0; k < p.inflows; k++) {
    let t = rng.int(8, N - 9)
    for (let tries = 0; tries < 20 && used.some(u => Math.abs(u - t) < 12); tries++) t = rng.int(8, N - 9)
    while (used.some(u => Math.abs(u - t) < 12)) t = t >= N - 9 ? 8 : t + 1 // random retries failed: scan on, so inflows stay distinct
    used.push(t)
    const i = d.x > 0 ? N - 1 : d.x < 0 ? 0 : t, j = d.y > 0 ? N - 1 : d.y < 0 ? 0 : t
    out.set(j * N + i, 200 + 1800 * rng.next())
  }
  return out
}

export function buildDrainage(seed: number, p: MetroWaterParams, elev: ReturnType<typeof buildElevation>): Drainage {
  const { h } = elev
  const NN = N * N
  const inflowKm2 = inflowCells(seed, p, elev.seaDir)
  const inflow = new Uint8Array(NN), border = new Uint8Array(NN)
  for (const c of inflowKm2.keys()) inflow[c] = 1
  for (let c = 0; c < NN; c++) { const i = c % N, j = (c / N) | 0; border[c] = i === 0 || j === 0 || i === N - 1 || j === N - 1 ? 1 : 0 }

  // --- priority flood (min-heap, each cell pushed once); the claiming cell becomes the flow target
  const filled = new Float64Array(NN), dir = new Int32Array(NN).fill(-1)
  const seen = new Uint8Array(NN), sea = new Uint8Array(NN)
  const order = new Int32Array(NN) // pop order: a cell always pops after its flow target
  const hk = new Float64Array(NN), hv = new Int32Array(NN)
  const hs = new Int32Array(1) // heap size
  let popped = 0
  const push = (c: number) => {
    const k = filled[c]
    let i = hs[0]++
    while (i > 0) { const q = (i - 1) >> 1; if (hk[q] <= k) break; hk[i] = hk[q]; hv[i] = hv[q]; i = q }
    hk[i] = k; hv[i] = c
  }
  const pop = (): number => {
    const n = --hs[0], top = hv[0], k = hk[n], v = hv[n]
    let i = 0
    for (;;) {
      let l = 2 * i + 1
      if (l >= n) break
      if (l + 1 < n && hk[l + 1] < hk[l]) l++
      if (hk[l] >= k) break
      hk[i] = hk[l]; hv[i] = hv[l]; i = l
    }
    hk[i] = k; hv[i] = v
    return top
  }
  for (let c = 0; c < NN; c++) {
    if (!border[c] || inflow[c]) continue
    seen[c] = 1; filled[c] = h[c]; sea[c] = h[c] < 0 ? 1 : 0
    push(c)
  }
  while (hs[0]) {
    const c = pop()
    order[popped++] = c
    const ci = c % N, cj = (c / N) | 0, cb = border[c]
    for (let k = 0; k < 8; k++) {
      const i = ci + DX[k], j = cj + DY[k]
      if (i < 0 || j < 0 || i >= N || j >= N) continue
      const n = j * N + i
      if (seen[n] || (cb && inflow[n])) continue // an inflow cell drains inward, never along the border
      seen[n] = 1
      if (sea[c] && h[n] < 0) { sea[n] = 1; filled[n] = h[n] } else { dir[n] = c; filled[n] = Math.max(h[n], filled[c] + EPS) }
      push(n)
    }
  }

  // --- accumulation, upstream first
  const acc = new Float64Array(NN).fill(CELL_KM2)
  for (const [c, km2] of inflowKm2) acc[c] += km2
  for (let k = popped - 1; k >= 0; k--) { const c = order[k]; if (dir[c] >= 0) acc[dir[c]] += acc[c] }

  // --- depressions: connected components of cells raised by the fill
  const depressions: Depression[] = []
  const mark = new Uint8Array(NN)
  for (let c = 0; c < NN; c++) if (filled[c] - h[c] > DEPTH_MIN) mark[c] = 1
  for (let s = 0; s < NN; s++) {
    if (mark[s] !== 1) continue
    const cells = [s]; mark[s] = 2
    for (let q = 0; q < cells.length; q++) {
      const ci = cells[q] % N, cj = (cells[q] / N) | 0
      for (let k = 0; k < 8; k++) {
        const i = ci + DX[k], j = cj + DY[k]
        if (i < 0 || j < 0 || i >= N || j >= N) continue
        const n = j * N + i
        if (mark[n] === 1) { mark[n] = 2; cells.push(n) }
      }
    }
    // the entry cell is the one whose flow target lies outside the basin
    const spillCell = cells.find(c => dir[c] < 0 || mark[dir[c]] !== 2) ?? cells[0]
    depressions.push({ spillCell, cells, level: filled[spillCell] })
  }

  // --- stream tree: land cells draining >= 4 km2, nodes at sources, confluences, mouths, border exits
  const stream = new Uint8Array(NN), indeg = new Uint8Array(NN)
  for (let c = 0; c < NN; c++) stream[c] = !sea[c] && acc[c] >= STREAM_KM2 ? 1 : 0
  for (let c = 0; c < NN; c++) if (stream[c] && dir[c] >= 0 && stream[dir[c]]) indeg[dir[c]]++
  const at = (c: number) => ({ x: (c % N + 0.5) * CELL, y: (((c / N) | 0) + 0.5) * CELL })
  const nodes: HydroNode[] = []
  const nodeOf = new Int32Array(NN).fill(-1)
  const nodeKind = (c: number): HydroNode['kind'] | null => {
    if (dir[c] < 0) return 'metroEdge'
    if (sea[dir[c]]) return 'mouth'
    if (inflow[c]) return 'metroEdge'
    return indeg[c] === 0 ? 'source' : indeg[c] > 1 ? 'confluence' : null
  }
  for (let c = 0; c < NN; c++) {
    if (!stream[c]) continue
    const kind = nodeKind(c)
    if (kind) { nodeOf[c] = nodes.length; nodes.push({ id: 'N' + c, at: at(c), kind }) }
  }
  const rank = new Int32Array(NN) // pop rank; larger = further upstream
  for (let k = 0; k < popped; k++) rank[order[k]] = k
  const edges: DrainEdge[] = []
  const starts = nodes.map(n => +n.id.slice(1)).filter(c => dir[c] >= 0 && !sea[dir[c]]).sort((a, b) => rank[b] - rank[a])
  const inOrders = new Map<string, number[]>() // node id -> orders of edges ending there
  for (const c of starts) {
    const cells = [c]
    let cur = dir[c]
    for (;;) { cells.push(cur); if (nodeOf[cur] >= 0) break; cur = dir[cur] }
    const from = 'N' + c, to = 'N' + cur
    const ins = inOrders.get(from)
    const m = ins ? Math.max(...ins) : 1
    const ord = ins && ins.filter(o => o === m).length > 1 ? m + 1 : m
    ;(inOrders.get(to) ?? inOrders.set(to, []).get(to)!).push(ord)
    const id = 'R' + cells[cells.length - 2] // downstream-most cell before the node: unique even where reaches join
    edges.push({ id, from, to, cells, order: ord, catchmentKm2: acc[cells[cells.length - 2]] })
  }
  return { filled, dir, acc, depressions, nodes, edges }
}
