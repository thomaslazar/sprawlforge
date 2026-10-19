/**
 * Scene probe for tools/uicheck/check.mjs: prints the view centre and click points of one block,
 * or (no block id) candidate blocks for each parking scene.
 *
 *   npx vite-node tools/uicheck/probe.mts -- '<url query>' [BLOCKID]
 *   npx vite-node tools/uicheck/probe.mts -- 'seed=42&tags=coastal,medium,dense,fringe,lively,mixed,river,arcology&pack=generic&theme=print' B0734
 *
 * Every scene in check.mjs carries a `// <seed/url> <block id>` comment; re-derive a moved scene with the line above.
 * One sector generation takes ~17 s. All points are map metres (x, y), rounded to 0.1 m.
 */
import { ringCentroid, type Pt } from '../../src/gen/geometry'
import { distToPolyline } from '../../src/gen/terrain/rivers'
import { generateSector } from '../../src/gen/sector/generate'
import { useName } from '../../src/gen/lots/uses'
import { stateFromSearch } from '../../src/app/params'
import { materializeTags, resolveTags } from '../../src/app/tags'
import type { Lot, SectorModel } from '../../src/gen/types'

const args = process.argv.slice(2).filter((a) => a !== '--')
const query = args[0] ?? ''
const blockId = args[1]
const s = stateFromSearch(`?${query}`, 42)
const m: SectorModel = generateSector({ seed: s.seed, pack: s.pack, theme: s.theme, ...resolveTags(materializeTags(s.seed, s.tags)) })

const at = (r: Pt[]) => { const c = ringCentroid(r); return `${c.x.toFixed(1)}, ${c.y.toFixed(1)}` }
const kind = (l: Lot) => (l.apron && !l.layout ? 'truck yard' : l.layout ? l.layout.kind : l.kind)
const block = (id: string) => m.blocks.find((b) => b.id === id)!
const serves = (l: Lot) => m.buildings.filter((b) => l.layout?.servesIds.includes(b.id)).map((b) => useName(b, block(b.blockId), m.districts.find((d) => d.id === b.districtId)!))
const arterials = m.roads.filter((r) => r.class === 'arterial')
const touchesArterial = (id: string) => block(id).poly.some((p) => arterials.some((r) => distToPolyline(p, r.points) <= r.width / 2 + 4))

if (blockId) {
  const b = block(blockId), d = m.districts.find((x) => x.id === b.districtId)!
  console.log(`${blockId} ${b.style} ${d.zone} land value ${b.landValue} arterial ${touchesArterial(blockId)}\nview centre ${at(b.footprint)}`)
  for (const l of m.lots.filter((x) => x.blockId === blockId && (x.layout || x.apron))) {
    console.log(`  ${l.id} ${kind(l)}: lot ${at(l.poly)}${l.apron ? `  apron ${at(l.apron)}` : ''}${l.layout ? `  serves ${serves(l).join('/')}` : ''}`)
  }
  for (const x of m.buildings.filter((q) => q.blockId === blockId && q.parking && q.parking !== 'surface')) console.log(`  ${x.id} ${x.shape} parking ${x.parking}: ${at(x.footprint)}`)
  for (const x of m.buildings.filter((q) => q.blockId === blockId && q.shape === 'G1')) console.log(`  ${x.id} G1 centroid ${at(x.footprint)}`)
  const bs = m.buildings.filter((q) => q.blockId === blockId)
  if (bs.length <= 6) for (const x of bs) console.log(`  ${x.id} ${x.shape} (${useName(x, b, d)}): ${at(x.footprint)}`)
  const garage = m.buildings.find((q) => q.blockId === blockId && q.parking === 'garage')
  if (garage) {
    const u = m.buildings.find((q) => q.districtId === b.districtId && q.parking === 'underground')
    if (u) console.log(`  underground in the district: ${u.id} (block ${u.blockId}) ${at(u.footprint)}`)
  }
} else {
  const byBlock = new Map<string, Lot[]>()
  for (const l of m.lots) if (l.layout || l.apron) byBlock.set(l.blockId, [...(byBlock.get(l.blockId) ?? []), l])
  const show = (title: string, ids: string[]) => console.log(`${title}: ${ids.slice(0, 8).join(' ') || '(none)'}`)
  const ids = [...byBlock.keys()]
  show('industrial (lot + truck yard)', ids.filter((id) => byBlock.get(id)!.some((l) => l.apron) && byBlock.get(id)!.some((l) => l.layout?.kind === 'lot')))
  show('zeilen (lot + garage row)', ids.filter((id) => block(id).style === 'zeilen' && byBlock.get(id)!.some((l) => l.layout?.kind === 'lot') && byBlock.get(id)!.some((l) => l.layout?.kind === 'garages')))
  show('pooled garage', [...new Set(m.buildings.filter((b) => b.parking === 'garage').map((b) => b.blockId))])
  show('retail front lot at an arterial', ids.filter((id) => touchesArterial(id) && byBlock.get(id)!.some((l) => l.layout?.kind === 'lot' && serves(l).some((u) => /roadside store|drive-in|filling station|motel|superstore|wholesale|row shops|mall/.test(u)))))
}
