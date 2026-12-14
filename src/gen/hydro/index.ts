import { buildCoast } from './coast'
import { characterField } from './character'
import { buildDrainage } from './drainage'
import { buildElevation } from './elevation'
import { buildLakes } from './lakes'
import { buildReaches } from './reach'
import { METRO_SIZE, type Hydrography, type MetroWaterParams } from './types'
import { applyWaterfront } from './waterfront'

export { bodiesIn, riverKey } from './bodies'
export { sectorWater, waterIn } from './clip'

const memo: { key: string; h: Hydrography }[] = []

/** wall time of the stages of the last uncached build, ms (T25 reports it) */
export const lastBuildMs: Record<string, number> = {}

/** The whole metro's hydrography for one seed and parameter set; memoised (LRU of 4). */
export function buildHydrography(metroSeed: number, p: MetroWaterParams): Hydrography {
  const key = `${metroSeed}|${p.sea}|${p.inflows}|${p.lakeBias}|${p.islandBias}|${p.cove ?? false}`
  const hit = memo.findIndex(m => m.key === key)
  if (hit >= 0) { const [m] = memo.splice(hit, 1); memo.unshift(m); return m.h }
  let t = performance.now()
  for (const k of Object.keys(lastBuildMs)) delete lastBuildMs[k]
  const lap = (name: string) => { const n = performance.now(); lastBuildMs[name] = (lastBuildMs[name] ?? 0) + n - t; t = n } // adds up: a bay with a river builds both stages twice
  const cover = p.cove && p.inflows
  let elev = buildElevation(metroSeed, cover ? { ...p, cove: undefined } : p); lap('elevation')
  let d = buildDrainage(metroSeed, p, elev); lap('drainage')
  if (cover) { // the bay tag with a river: the inlet sits at the mouth of the biggest river, found on the cove-free metro
    const mouths = new Set(d.nodes.filter(n => n.kind === 'mouth').map(n => n.id)), at = new Map(d.nodes.map(n => [n.id, n.at]))
    const main = d.edges.filter(e => mouths.has(e.to)).sort((a, b) => b.catchmentKm2 - a.catchmentKm2)[0], dir = elev.seaDir
    const m = main && dir ? at.get(main.to)! : null
    elev = m && dir ? buildElevation(metroSeed, p, 0.5 + (m.y / METRO_SIZE - 0.5) * dir.x - (m.x / METRO_SIZE - 0.5) * dir.y) : buildElevation(metroSeed, p); lap('elevation')
    d = buildDrainage(metroSeed, p, elev); lap('drainage')
  }
  const rs = buildReaches(metroSeed, d); lap('reaches')
  const { lakes, islands: lakeIslands } = buildLakes(metroSeed, p, d, rs, elev.coveHead); lap('lakes')
  const c = buildCoast(metroSeed, p, elev, d, rs, lakes); lap('coast')
  const character = characterField(metroSeed, rs, c.estuaryReachIds); lap('character')
  const islands = [...lakeIslands, ...c.islands]
  const wf = applyWaterfront(metroSeed, character, c.coast, rs, { lakes, islands, estuaryReachIds: c.estuaryReachIds, natural: elev.natural ?? undefined }); lap('waterfront')
  const h: Hydrography = {
    metroSeed, params: { ...p }, coastClass: elev.coastClass, nodes: d.nodes, reaches: wf.reaches, lakes,
    coast: wf.coast, islands, estuaries: c.estuaries, basins: elev.harbour ? [...wf.basins, { id: 'harbour', ring: elev.harbour }] : wf.basins, character, ...(elev.coveAt ? { coveAt: elev.coveAt, coveHead: elev.coveHead!, bayType: elev.bayType! } : {}),
  }
  memo.unshift({ key, h })
  memo.length = Math.min(memo.length, 4)
  return h
}
