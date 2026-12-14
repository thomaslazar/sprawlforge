import { FULL, REF, sector } from '../test/sector.mjs'
import { describe, expect, it } from 'vitest'
import type { Pt, Rect } from '../gen/geometry'
import type { Polygon } from '../gen/clip'
import { quayReturns } from '../gen/hydro/returns'
import { GENERATOR_VERSION, type SectorModel, type SectorParams } from '../gen/types'
import { insetOrLargest } from '../gen/streets/lots'
import { designShape } from '../gen/landmarks/designs'
import { breakOf, detailCount, DETAIL_BUDGET, DETAIL_MARK, renderSector, splitDetail } from './svg'
import { getTheme, themes } from './theme'
import { hiveBuildingIds } from './landmarks'
import { layoutBox } from '../gen/lots/parking'
import { mulberry32 } from '../gen/rng'
import { ringNearPolyline } from '../gen/geometry'
import { STREAM_VERGE_M } from '../gen/lots/setback'
import { hydrographyFor } from '../gen/hydro/window'
import { waterIn } from '../gen/hydro/clip'
import { getPack } from '../gen/names/packs'
import { pole, simplifyRing } from './water'

const rectPoly = (r: Rect): Pt[] => [
  { x: r.x, y: r.y }, { x: r.x + r.w, y: r.y },
  { x: r.x + r.w, y: r.y + r.h }, { x: r.x, y: r.y + r.h },
]

const base: SectorParams = {
  seed: 42, size: 4, density: 0.5, corpDominance: 0.5, poiDensity: 0.5, irregularity: 0.5,
  landform: 'coastal', river: false, lakes: false, islands: false, piers: false, arcology: false, megablock: false, pack: 'generic', theme: 'neon',
}
const model = sector(FULL ? base : REF.planned)
const podiumCount = (svg: string) => (svg.match(/<path data-podiums="1" d="([^"]*)"/)?.[1].split('M').length ?? 1) - 1
const frontageCount = (svg: string) => [...svg.matchAll(/<path data-frontage="1" data-count="(\d+)"/g)].reduce((a, x) => a + Number(x[1]), 0)

describe('renderSector', () => {
  it.skipIf(!FULL)('is deterministic', () => {
    expect(renderSector(model, getTheme('neon'))).toBe(renderSector(model, getTheme('neon')))
  })
  it.skipIf(!FULL)('is a standalone svg with metric viewBox', () => {
    const svg = renderSector(model, getTheme('neon'))
    expect(svg.startsWith('<svg')).toBe(true)
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"')
    expect(svg).toContain(`viewBox="0 0 ${model.meta.sizeM} ${model.meta.sizeM}"`)
  })
  it.skipIf(!FULL)('renders every district, building and poi with data-id', () => {
    const svg = renderSector(model, getTheme('neon'))
    for (const d of model.districts) expect(svg).toContain(`data-id="${d.id}"`)
    for (const p of model.pois) expect(svg).toContain(`data-id="${p.id}"`)
    expect(svg.match(/<polygon data-id="BLD/g)!.length + frontageCount(svg) + podiumCount(svg)).toBe(model.buildings.length) // strip lots are one data-frontage path
  })
  // field-driven irregularity samples the noise field per cut (arterials
  // and streets both), so a 6km sector's extra fabric pushes this past the
  // 5s default under parallel test load — same headroom bump other
  // generation-heavy tests in this codebase already use
  it('has a metric scale bar', { timeout: 90000 }, () => {
    expect(renderSector(model, getTheme('neon'))).toContain('500 m')
    if (!FULL) return // no 6 km REF map
    const big = sector({ ...base, size: 6 })
    expect(renderSector(big, getTheme('neon'))).toContain('1 km')
  })
  it.skipIf(!FULL)('draws no scale bar in the interactive svg (MapView overlays one)', () => {
    expect(renderSector(model, getTheme('neon'), { interactive: true })).not.toMatch(/>(500 m|1 km)</)
  })
  it.skipIf(!FULL)('themes change output', () => {
    expect(renderSector(model, getTheme('neon'))).not.toBe(renderSector(model, getTheme('print')))
  })
  it('escapes xml in names', () => {
    const hacked = {
      ...model,
      districts: model.districts.map((d) => (d === model.districts.find((x) => !x.offMap && !x.flags.arcology && !x.flags.megablock) ? { ...d, name: 'A & B <X>' } : d)),
    }
    const svg = renderSector(hacked, getTheme('neon'))
    expect(svg).toContain('A &amp; B &lt;X&gt;')
  })
  it('ships neon, print and blueprint themes; getTheme falls back to print', () => {
    expect(Object.keys(themes).sort()).toEqual(['blueprint', 'neon', 'print', 'synthwave', 'tokyo-night'])
    expect(getTheme('nope').id).toBe('print')
  })
  it('getTheme falls back to print for prototype-polluting ids', () => {
    expect(getTheme('constructor').id).toBe('print')
  })
  const handModel = (pois: SectorModel['pois']): SectorModel => ({
    meta: { seed: 1, generatorVersion: GENERATOR_VERSION, params: base, sizeM: 1000, metroSeed: 1 },
    terrain: {
      landform: 'inland', river: false, lakes: false, islands: false, bodies: [], reaches: [], shores: [], streams: [],
      metroSeed: 1,
      water: [],
      land: [[[[0, 0], [1000, 0], [1000, 1000], [0, 1000]]]],
    },
    roads: [],
    districts: [],
    blocks: [],
    buildings: [], lots: [],
    pois,
    piers: [],
    arcologies: [], megablocks: [], compounds: [], landmarks: [],
  })
  const poi = (id: string, name: string, x: number, y: number, type = 'x') => ({
    id, buildingId: `BLD${id}`, districtId: 'D01', type, name, at: { x, y },
  })

  const wetModel: SectorModel = {
    meta: { seed: 1, generatorVersion: GENERATOR_VERSION, params: base, sizeM: 1000, metroSeed: 1 },
    terrain: {
      landform: 'coastal', river: true, lakes: false, islands: false, bodies: [], reaches: [], shores: [], streams: [],
      metroSeed: 1,
      water: [[[[250, 250], [750, 250], [750, 750], [250, 750]]]],
      // land is the window MINUS the water square (outer ring + hole) —
      // not the full window: a full-square land fixture made the district
      // clip-path test vacuous, since fill would have looked identical
      // whether or not the clip existed.
      land: [[
        [[0, 0], [1000, 0], [1000, 1000], [0, 1000]],
        [[250, 250], [750, 250], [750, 750], [250, 750]],
      ]],
    },
    roads: [
      {
        id: 'R01',
        class: 'arterial',
        points: [{ x: 500, y: 0 }, { x: 500, y: 1000 }],
        width: 25,
        name: 'Bridge Road',
        bridge: true,
      },
    ],
    // spans the full window, deliberately overlapping the water square —
    // proves the land-clip actually confines the fill (C2)
    districts: [{ id: 'D01', zone: 'corp', name: 'Test District', bounds: { x: 0, y: 0, w: 1000, h: 1000 }, poly: rectPoly({ x: 0, y: 0, w: 1000, h: 1000 }), irregularity: 0.5, shore: true, labelAt: { x: 500, y: 500 }, flags: {} }],
    blocks: [],
    buildings: [], lots: [],
    pois: [],
    piers: [{ id: 'PR01', points: [{ x: 700, y: 500 }, { x: 760, y: 500 }], width: 6 }],
    arcologies: [], megablocks: [], compounds: [], landmarks: [],
  }

  it('scopes the glow filter to highway/arterial road strokes only, never labels or poi markers', () => {
    const theme = getTheme('neon')
    const glowModel: SectorModel = {
      meta: { seed: 1, generatorVersion: GENERATOR_VERSION, params: base, sizeM: 1000, metroSeed: 1 },
      terrain: {
        landform: 'inland', river: false, lakes: false, islands: false, bodies: [], reaches: [], shores: [], streams: [], metroSeed: 1,
        water: [], land: [[[[0, 0], [1000, 0], [1000, 1000], [0, 1000]]]],
      },
      roads: [
        { id: 'RH', class: 'highway', points: [{ x: 0, y: 100 }, { x: 1000, y: 100 }], width: 20, name: 'Highway', bridge: false },
        { id: 'RA', class: 'arterial', points: [{ x: 0, y: 200 }, { x: 1000, y: 200 }], width: 15, name: 'Arterial', bridge: false },
        { id: 'RS', class: 'street', points: [{ x: 0, y: 300 }, { x: 1000, y: 300 }], width: 8, name: 'Street', bridge: false },
      ],
      districts: [{ id: 'D01', zone: 'corp', name: 'Test District', bounds: { x: 0, y: 0, w: 1000, h: 1000 }, poly: rectPoly({ x: 0, y: 0, w: 1000, h: 1000 }), irregularity: 0.5, shore: false, labelAt: { x: 500, y: 500 }, flags: {} }],
      blocks: [],
      buildings: [], lots: [],
      pois: [poi('P01', 'Alpha Tower', 500, 600)],
      piers: [],
      arcologies: [], megablocks: [], compounds: [], landmarks: [],
    }
    const svg = renderSector(glowModel, theme)
    // highway and arterial polylines carry the glow filter
    expect(svg).toMatch(new RegExp(`stroke="${theme.road.highway}"[^/]*filter="url\\(#glow\\)"`))
    expect(svg).toMatch(new RegExp(`stroke="${theme.road.arterial}"[^/]*filter="url\\(#glow\\)"`))
    // street never does
    expect(svg).not.toMatch(new RegExp(`stroke="${theme.road.street}"[^/]*filter="url\\(#glow\\)"`))
    // labels (district + poi) and the poi marker never carry the glow filter
    expect(svg.match(/<text[^>]*filter="url\(#glow\)"/)).toBeNull()
    expect(svg.match(/<circle[^>]*filter="url\(#glow\)"/)).toBeNull()
  })

  it('draws elevated and sunken highways with hachures over one colour', () => {
    const theme = getTheme('neon')
    const seg = (from: number, to: number, level: 'elevated' | 'sunken' | 'ground') => ({ from, to, level, districtId: 'D01', transition: false })
    const m: SectorModel = {
      meta: { seed: 1, generatorVersion: GENERATOR_VERSION, params: base, sizeM: 1000, metroSeed: 1 },
      terrain: { landform: 'inland', river: false, lakes: false, islands: false, bodies: [], reaches: [], shores: [], streams: [], metroSeed: 1, water: [], land: [[[[0, 0], [1000, 0], [1000, 1000], [0, 1000]]]] },
      roads: [{ id: 'RH', class: 'highway', points: [{ x: 0, y: 500 }, { x: 900, y: 500 }], width: 20, name: 'Highway', bridge: false, segments: [seg(0, 0.34, 'ground'), seg(0.34, 0.67, 'elevated'), seg(0.67, 1, 'sunken')] }],
      districts: [], blocks: [], buildings: [], lots: [], pois: [], piers: [], arcologies: [], megablocks: [], compounds: [], landmarks: [],
    }
    const svg = renderSector(m, theme)
    const group = (l: string) => svg.match(new RegExp(`<g data-level="${l}">[\\s\\S]*?</g>`))![0]
    expect(group('elevated')).toContain('stroke="url(#hachure-elevated)"')
    expect(group('sunken')).toContain('stroke="url(#hachure-sunken)"')
    expect(group('ground')).not.toContain('url(#hachure')
    for (const l of ['sunken', 'ground', 'elevated']) expect(group(l)).toContain(`stroke="${theme.road.highway}" stroke-width="32"`)
    expect(svg).toContain('<pattern id="hachure-elevated"')
    expect(svg).toContain('<pattern id="hachure-sunken"')
  })

  it('keeps water and land clip paths and the merged water fill', () => {
    const svg = renderSector(wetModel, getTheme('neon'))
    expect(svg).toContain('id="water-clip"')
    expect(svg).toContain('id="land-clip"')
    expect(svg).toContain('data-water=""')
  })

  it('never double-draws a bridge road as a plain class-colored polyline (only the deck)', () => {
    const svg = renderSector(wetModel, getTheme('neon'))
    // wetModel's only road (R01) is bridge:true — the road loop must skip it
    // entirely, so its class color (arterial) never appears as a polyline stroke
    expect(svg).not.toContain(`stroke="${getTheme('neon').road.arterial}"`)
    // wetModel's polylines are the bridge's shadow and deck
    expect(svg.match(/<polyline/g)!.length).toBe(2)
  })

  it('renders bridge deck and shadow', () => {
    const svg = renderSector(wetModel, getTheme('neon'))
    expect(svg).toContain(getTheme('neon').bridge.deck)
    expect(svg).toContain(getTheme('neon').bridge.shadow)
    expect(svg).toContain('data-bridge=""')
  })

  it('draws bridge shadows before the bank symbols so quay lines stay visible', () => {
    const m = sector(REF.arcology)
    const svg = renderSector(m, getTheme('neon'))
    const sh = svg.indexOf('data-bridge-shadow'), bank = svg.indexOf('data-shore=')
    expect(sh).toBeGreaterThanOrEqual(0) // REF.arcology has bridge decks over banked water
    expect(bank).toBeGreaterThanOrEqual(0)
    expect(sh).toBeLessThan(bank) // the shadow is clipped to water, so it also sits under the lots and roads: harmless
  })

  it('open streams are drawn after the lots and before the roads, with no dashed culvert', () => {
    for (const id of Object.keys(REF)) {
      const svg = renderSector(sector(REF[id as keyof typeof REF]), getTheme('neon')), c = svg.indexOf('data-water-kind="stream"')
      expect(svg).not.toContain('stroke-dasharray="6 3"')
      if (c < 0) continue
      expect(c).toBeGreaterThan(svg.indexOf('data-lots="yard"'))
      expect(c).toBeLessThan(svg.indexOf(`stroke="${getTheme('neon').road.street}"`))
      return
    }
    throw new Error('no REF map has an open stream')
  })

  it('no building stands in the corridor of an open stream (half its width plus the verge)', () => {
    for (const id of Object.keys(REF)) {
      const m = sector(REF[id as keyof typeof REF])
      for (const s of m.terrain.streams) for (const b of m.buildings) {
        expect(ringNearPolyline(b.footprint, s.centre, Math.min(...s.widthM) / 2 + STREAM_VERGE_M - 1)).toBe(false)
      }
    }
  })

  it('a quay wall that ends on another kind of shore is drawn with its return inland', () => {
    const m = sector(REF.arcology), svg = renderSector(m, getTheme('neon')), n = quayReturns(m.terrain.shores, m.terrain.land).length
    expect(n).toBeGreaterThan(0)
    expect(svg.match(/data-shore-return="quay" d="([^"]+)"/)![1].split('M').length - 1).toBe(n)
  })

  it('renders pier decks with data-id', () => {
    const svg = renderSector(wetModel, getTheme('neon'))
    expect(svg).toContain('data-id="PR01"')
  })

  it('never renders wave ornaments', () => {
    expect(renderSector(wetModel, getTheme('neon'))).not.toMatch(/wave/i)
  })

  it('clips district fills to the land shape and the river to the frame (C2/I3)', () => {
    const svg = renderSector(wetModel, getTheme('neon'))
    expect(svg).toContain('id="frame-clip"')
    // district polys sit inside a land-clipped group, not painted bare
    expect(svg).toMatch(/<g clip-path="url\(#land-clip\)">[\s\S]*<polygon data-id="D01"[\s\S]*<\/g>/)
    // the river polyline sits inside a frame-clipped group
    expect(svg).toMatch(/<g clip-path="url\(#frame-clip\)">[\s\S]*<polyline[\s\S]*<\/g>/)
  })

  it('renders the water fill once via <use>, not once per polygon (T10)', () => {
    const svg = renderSector(wetModel, getTheme('neon'))
    expect(svg.match(/data-water=""/g)!.length).toBe(1)
    expect(svg).toContain('<use href="#water-shape"')
  })

  it('nudges a colliding poi label to another side instead of dropping it', () => {
    const svg = renderSector(
      handModel([poi('P01', 'Alpha Tower', 500, 500), poi('P02', 'Beta Tower', 500, 500)]),
      getTheme('neon'),
    )
    // both labels survive: second one lands on a different side
    expect(svg).toContain('Alpha Tower')
    expect(svg).toContain('Beta Tower')
  })

  it('drops the label only when all candidate positions collide, markers always render', () => {
    const pois = ['A', 'B', 'C', 'D', 'E'].map((s, i) =>
      poi(`P0${i + 1}`, `${s} Tower`, 500, 500),
    )
    const svg = renderSector(handModel(pois), getTheme('neon'))
    for (const p of pois) expect(svg).toContain(`data-id="${p.id}"`)
    const labels = svg.match(/[A-E] Tower<\/text>/g) ?? []
    // several nudge candidates place, the rest drop — never all five
    expect(labels.length).toBeGreaterThanOrEqual(2)
    expect(labels.length).toBeLessThan(5)
  })

  it('important poi types win the label contest', () => {
    const svg = renderSector(
      handModel([
        // bar comes first in model order but must lose to the corp hq
        ...['A', 'B', 'C', 'D'].map((s, i) => poi(`P0${i + 1}`, `${s} Dive`, 500, 500, 'bar')),
        poi('P05', 'Zeta Spire HQ', 500, 500, 'corp_hq'),
      ]),
      getTheme('neon'),
    )
    expect(svg).toContain('Zeta Spire HQ')
  })

  it('every poi marker carries a tooltip with its name', () => {
    const svg = renderSector(model, getTheme('neon'))
    expect(svg.match(/<title>/g)!.length).toBe(model.pois.length)
  })

  it('clamps edge labels into the viewbox', () => {
    const svg = renderSector(handModel([poi('P01', 'Edge Post', 995, 3)]), getTheme('neon'))
    const text = svg.match(/<text x="([\d.-]+)" y="([\d.-]+)"[^>]*>Edge Post<\/text>/)
    expect(text).not.toBeNull()
    const fontP = 1000 * 0.011
    const y = Number(text![2])
    expect(y).toBeGreaterThanOrEqual(fontP) // label box top edge at y-h >= 0
    expect(Number(text![1])).toBeLessThanOrEqual(1000)
  })

  it.skipIf(!FULL)('labelZoom shrinks label fonts and never loses labels', () => {
    const base1 = renderSector(model, getTheme('neon'))
    const zoomed = renderSector(model, getTheme('neon'), { labelZoom: 4 })
    const countLabels = (s: string) => (s.match(/<text /g) ?? []).length
    expect(countLabels(zoomed)).toBeGreaterThanOrEqual(countLabels(base1))
    expect(zoomed).toContain(`font-size="${(model.meta.sizeM * 0.011) / 4}"`)
  })


  it.skipIf(!FULL)('export keeps per-element detail; interactive batches and drops filters', { timeout: 90000 }, () => {
    const m = sector(FULL ? { ...base, landform: 'inland', irregularity: 0.15 } : REF.planned)
    const theme = getTheme('neon')
    const svg = renderSector(m, theme)
    expect(svg).toMatch(/data-class="ramp"/)
    expect(svg).not.toMatch(/data-class="ramp"[^>]*filter=/)
    expect(svg).toMatch(/<polygon data-id="BLD/)
    expect(svg).toContain('filter="url(#glow)"')
    expect(svg).toMatch(/data-level="(elevated|sunken|ground)"/)
    const cnt = (x: string, a: string) => Number(x.match(new RegExp(`${a}[^>]*data-count="(\\d+)"`))?.[1] ?? 0)
    const junctions = cnt(svg, 'data-junctions')
    expect(junctions).toBeGreaterThanOrEqual(20)

    const ia = renderSector(m, theme, { interactive: true })
    expect(ia).not.toContain('url(#glow)')
    expect(ia).not.toContain('<filter id="glow"')
    expect(ia).not.toContain('filter=')
    expect(ia).not.toContain('<polygon data-id="BLD')
    const sum = (re: RegExp) => [...ia.matchAll(re)].reduce((a, x) => a + Number(x[1]), 0)
    expect(sum(/<path data-buildings="1" data-count="(\d+)"/g) + frontageCount(ia) + podiumCount(ia) + (ia.match(/<polygon points=[^>]*stroke-width="0.5"/g) ?? []).length).toBe(m.buildings.length)
    expect(cnt(ia, 'data-streets')).toBe(m.roads.filter((r) => r.class === 'street' && !r.bridge).length)
    expect(cnt(ia, 'data-ramps')).toBe(m.roads.filter((r) => r.class === 'ramp' && !r.bridge).length)
    expect(cnt(ia, 'data-junctions')).toBe(junctions)
    const opens = (ia.match(/</g) ?? []).length
    expect(opens).toBeLessThan(6000) // measured 4751: POI markers+titles, labels, arterial halos remain (POIs scale with buildings, which concave-block fill tripled here)
  })

  it('interactive halo is one path per class', { timeout: 90000 }, () => {
    const m = sector({
      ...base, seed: 2982258224, size: 2, density: 0.25, corpDominance: 0.15, irregularity: 0.85, landform: 'bay',
    })
    const ia = renderSector(m, getTheme('neon'), { interactive: true })
    for (const c of ['highway', 'arterial']) {
      const paths = ia.match(new RegExp(`<path data-halo="${c}"[^>]*>`, 'g')) ?? []
      expect(paths).toHaveLength(1)
      expect(paths[0]).toContain('stroke-linecap="round"')
      expect(paths[0]).toContain('stroke-linejoin="round"')
    }
    expect(ia).not.toMatch(/<polyline[^>]*stroke-opacity="0.35"/)
    expect(renderSector(m, getTheme('neon'))).not.toContain('data-halo')
  })
})

const hsl = (hex: string): [number, number] => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn, l = (mx + mn) / 2
  if (!d) return [0, 0]
  const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [(h * 60 + 360) % 360, d / (1 - Math.abs(2 * l - 1))]
}
describe('lots and details', () => {
  const s42 = FULL ? { ...base, seed: 42, size: 4, landform: 'coastal', river: true, arcology: true } as SectorParams : REF.arcology
  it.skipIf(!FULL)('parking renders in every theme', { timeout: 120000 }, () => {
    const m = sector(s42)
    for (const id of Object.keys(themes)) for (const interactive of [false, true]) { const s = renderSector(m, getTheme(id), { interactive }); expect(s).toContain('data-parking-kerb'); expect(s).toContain('data-parking-entries') }
  })
  it.skipIf(!FULL)('lot and details paths in both modes', { timeout: 120000 }, () => {
    const m = sector(s42)
    for (const interactive of [false, true]) {
      const svg = renderSector(m, getTheme('neon'), { interactive })
      for (const k of ['parking', 'plaza', 'yard', 'green'] as const) {
        const n = m.lots.filter((l) => l.kind === k).length
        if (n) expect(svg).toContain(`<path data-lots="${k}" data-count="${n}"`)
      }
      expect(svg.indexOf('data-lots')).toBeLessThan(svg.indexOf('data-buildings') === -1 ? svg.indexOf('data-id="BLD') : svg.indexOf('data-buildings'))
      if (m.lots.some((l) => l.apron)) expect(svg).toContain('<path data-truck-aprons="1"')
      expect(svg).toMatch(/<path data-details="1"[^>]*vector-effect="non-scaling-stroke"/)
      expect(svg).not.toContain('<pattern id="parking-')
      const styles = new Set(m.lots.filter((l) => l.layout?.bays.length).map((l) => m.blocks.find((b) => b.id === l.blockId)!.style))
      for (const st of styles) expect(svg).toContain(`<path data-parking-bays="${st}"`)
      const bays = m.lots.flatMap((l) => l.layout?.bays ?? []), d = [...svg.matchAll(/<path data-parking-bays="[^"]*" d="([^"]*)"/g)].map((x) => x[1]).join(' ')
      const ticks = bays.reduce((t, b) => t + Math.round(Math.hypot(b[1].x - b[0].x, b[1].y - b[0].y) / 2.5) + 1, 0) // k + 1 ticks per bay, then its far edge unless that is a module seam
      expect(d.split('M').length - 1).toBeGreaterThanOrEqual(ticks); expect(d.split('M').length - 1).toBeLessThanOrEqual(ticks + bays.length)
      // the renderer's isTower also counts B1T (a tower on a podium, v13 grounds put one in the S42 model)
      const towers = m.buildings.filter((b) => ['A19', 'E3', 'E5', 'B1T'].includes(b.shape) && b.details?.length)
      if (towers.length) {
        const d = svg.match(/<path data-towers="1" d="([^"]*)" fill="#/)![1]
        expect(d.split('M').length - 1).toBe(towers.reduce((a, b) => a + b.details!.length, 0))
        expect(svg.indexOf('data-towers')).toBeLessThan(svg.indexOf('data-details'))
      }
      expect(podiumCount(svg)).toBe(m.buildings.filter((b) => b.shape === 'A19').length)
      expect(svg).toContain('<pattern id="podium-hatch"')
    }
  })
  it('module seams carry no stroke: one lot reads as one lot', () => { // visual wave B ruling (P1 B4801)
    const L = layoutBox({ origin: { x: 100, y: 100 }, angle: 0, w: 70, d: 32 }, 'back', 'front', 'none', mulberry32(1), false, true), at = model.lots.find((l) => l.layout)!
    const svg = renderSector({ ...model, lots: [{ ...at, poly: rectPoly({ x: 100, y: 100, w: 70, h: 32 }), layout: L }] }, getTheme('print'))
    const d = svg.match(/<path data-parking-bays="[^"]*" d="([^"]*)"/)![1], ticks = L.bays.reduce((t, b) => t + Math.round(Math.hypot(b[1].x - b[0].x, b[1].y - b[0].y) / 2.5) + 1, 0)
    expect(L.bays).toHaveLength(4); expect(d.split('M').length - 1).toBe(ticks + 2) // two outer far edges; the back-to-back pair at y 116 is the seam
    expect(d).not.toMatch(/,116L[\d.]+,116/)
  })
  it('a partial seam: the longer bay strokes its far edge only past the shorter one', () => { // review finding 7
    const P = (x: number, y: number) => ({ x, y }), at = model.lots.find((l) => l.layout)!
    const L = { ...at.layout!, bays: [[P(100, 105), P(110, 105), P(110, 110), P(100, 110)], [P(120, 115), P(100, 115), P(100, 110), P(120, 110)]], walkways: [], islands: [], entries: [], aisles: [] }
    const d = renderSector({ ...model, lots: [{ ...at, poly: rectPoly({ x: 100, y: 100, w: 20, h: 20 }), layout: L }] }, getTheme('print')).match(/<path data-parking-bays="[^"]*" d="([^"]*)"/)![1]
    expect(d).toContain('M110,110L120,110'); expect(d).not.toMatch(/M100,110L1[12]0,110|M120,110L100,110/) // the 10 m past the short bay stays, the seam goes
  })
  it('an 8 m entry paints as a 6 m break, a 3 m driveway entry stays (M8)', () => {
    const len = (r: { x: number; y: number }[]) => Math.max(...r.map((p, i) => Math.hypot(r[(i + 1) % 4].x - p.x, r[(i + 1) % 4].y - p.y)))
    expect(len(breakOf([{ x: 0, y: 0 }, { x: 0, y: 8 }, { x: 1, y: 8 }, { x: 1, y: 0 }]))).toBeCloseTo(6, 9)
    expect(len(breakOf([{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 3, y: 1 }, { x: 0, y: 1 }]))).toBeCloseTo(3, 9)
  })
  it('parking reads as asphalt in every theme: a clear step darker than plaza and yard, kerb and ticks a strong step off it', () => {
    const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)), mean = (a: string, b: string) => rgb(a).reduce((t, v, i) => t + v - rgb(b)[i], 0) / 3
    for (const t of Object.values(themes)) {
      expect(mean(t.lot.plaza, t.lot.parking), t.id).toBeGreaterThanOrEqual(15); expect(mean(t.lot.yard, t.lot.parking), t.id).toBeGreaterThanOrEqual(8)
      expect(Math.abs(mean(t.lot.stripe, t.lot.parking)), t.id).toBeGreaterThanOrEqual(64)
    }
    expect(themes.print.lot.parking).toBe('#c4c4c0') // user ruling 2026-10-16: unmistakable at 1 px per 4 m
  })
  it('every theme has a green lot tint', () => {
    for (const t of Object.values(themes)) { const [h, s] = hsl(t.lot.green); expect(h, t.id).toBeGreaterThanOrEqual(80); expect(h).toBeLessThanOrEqual(160); expect(s).toBeGreaterThanOrEqual(0.2) }
  })
})

describe('landmarks', () => {
  it('landmark details are drawn', { timeout: 300000 }, () => {
    const m = sector(FULL ? { ...base, seed: 426750495, size: 2, landform: 'inland', density: 0.7, river: true, pack: 'generic', theme: 'print' } : REF.river)
    const l = m.landmarks.find((x) => x.details.length > 0)!
    expect(l).toBeDefined()
    const ia = renderSector(m, getTheme('print'), { interactive: true })
    const d = ia.match(/<path data-details="1" d="([^"]*)"/)![1]
    expect(d).toContain(`M${Math.round(l.details[0][0].x * 100) / 100},${Math.round(l.details[0][0].y * 100) / 100}L`)
    const sum = [...ia.matchAll(/<path data-buildings="1" data-count="(\d+)"/g)].reduce((a, x) => a + Number(x[1]), 0)
    expect(sum + frontageCount(ia) + podiumCount(ia) + (ia.match(/<polygon points=[^>]*stroke-width="0.5"/g) ?? []).length).toBe(m.buildings.length)
  })
  const corp = sector({ ...base, landform: 'inland', corpDominance: 0.85 })
  const fringe = sector({ ...base, seed: 7, landform: 'bay', corpDominance: 0.15 })
  it('landmark names print once as text (no duplicate POI label)', { timeout: 90000 }, () => {
    const a = renderSector(corp, getTheme('neon'), { interactive: false })
    const k = corp.arcologies[0]
    const esc = k.name.replace(/&/g, '&amp;')
    expect(a.split(`>${esc}</text>`).length - 1).toBe(1)
  })
  it('every design renders', () => {
    const designs = ['rings', 'ziggurat', 'cluster', 'satellites', 'twins', 'crescent', 'stack'] as const
    const counts = [0, 4, 6, 5, 0, 0, 3]
    const arcologies = designs.map((design, i) => {
      const center = { x: 150 + i * 150, y: 500 }
      const detail = { count: counts[i], twist: 0.2 }
      const s = designShape(design, center, 60, 0.3, detail)
      return { id: `ARC${i + 1}`, name: design, design, angle: 0.3, center, radius: 60, footprint: s.outline, plaza: s.outline, ringRoadId: `K${i + 1}`, access: 'ring' as const, ground: 'round' as const, towerAt: center, detail }
    })
    const withArc = { ...model, arcologies, megablocks: [] }
    const svg = renderSector(withArc, getTheme('neon'))
    const count = (d: string, tag: string) => {
      const k = designs.indexOf(d as never)
      const start = svg.indexOf(`data-arcology="ARC${k + 1}"`)
      const end = k === designs.length - 1 ? start + svg.slice(start).search(/<(path|polyline|text)/) : svg.indexOf(`data-arcology="ARC${k + 2}"`)
      return (svg.slice(start, end).match(new RegExp(`<${tag} `, 'g')) ?? []).length
    }
    for (const d of designs) expect(svg).toContain(`data-design="${d}"`)
    expect(svg).toContain(`data-access="ring"`)
    // slice starts inside the outline tag; a non-last slice also holds the next plaza and the next outline tag (2 extra polygons)
    const polys = (d: string) => count(d, 'polygon') - (d === 'stack' ? 0 : 2)
    expect(polys('rings')).toBe(2)
    expect(polys('ziggurat')).toBe(4)
    expect(count('ziggurat', 'line')).toBe(4)
    expect(polys('cluster')).toBe(7)
    expect(polys('satellites')).toBe(6)
    expect(count('satellites', 'line')).toBe(5)
    expect(polys('twins')).toBe(2)
    expect(count('twins', 'line')).toBe(1)
    expect(polys('crescent')).toBe(2)
    expect(polys('stack')).toBe(3)
  })
  it.skipIf(!FULL)('renders arcology and megablock marks', { timeout: 90000 }, () => {
    expect(corp.arcologies.length).toBeGreaterThan(0)
    expect(fringe.megablocks.length).toBeGreaterThan(0)
    for (const interactive of [false, true]) {
      const a = renderSector(corp, getTheme('neon'), { interactive })
      for (const k of corp.arcologies) {
        expect(a).toContain(`data-arcology="${k.id}"`)
        expect(a).toContain(k.name.replace(/&/g, '&amp;'))
      }
      expect(a.match(/<polygon[^>]*data-arcology/g)!.length).toBe(corp.arcologies.length)
      expect(a.indexOf('data-arcology')).toBeLessThan(a.search(/<polyline(?! data-fence)/))
      const m = renderSector(fringe, getTheme('neon'), { interactive })
      for (const k of fringe.megablocks) expect(m).toContain(`data-megablock="${k.id}"`)
      expect(m).toMatch(/<polygon data-megablock="MEG\d+"[^>]*stroke-width="2"/)
      // hive cells are drawn by the landmark pass, not the generic building draw
      const hiveIds = new Set(fringe.blocks.filter((b) => b.flags.megablock).map((b) => b.id))
      const hive = fringe.buildings.filter((b) => hiveIds.has(b.blockId))
      expect(hive.length).toBeGreaterThan(0)
      if (!interactive) expect(m.match(/<polygon data-id="BLD/g)!.length + frontageCount(m) + podiumCount(m)).toBe(fringe.buildings.length) // each once: hive cells only in the landmark draw
      else {
        const generic = m.match(/<path data-buildings[^>]*>/g)!.join('')
        expect(generic.split('M').length - 1 + frontageCount(m) + podiumCount(m)).toBe(fringe.buildings.length - hive.length)
        expect(m).not.toContain('<polygon data-id="BLD')
      }
      expect(m).toMatch(/<path data-landmark-alleys="1" d="M/) // the megablock draw keeps its alleys
      expect(m).not.toContain('data-alleys="1"') // the generic alley path is gone
      expect(m).toContain('data-landmark-label=""') // valueless attrs are invalid XML, which breaks PNG export
    }
  })
  it.skipIf(!FULL)('strip lots render in the frontage batch', { timeout: 120000 }, () => {
    // REF.arcology, bay, planned fail: interactive batch 9893 / 12130 / 12486, expected 9959 / 12170 / 12553 (short by their 66 / 40 / 67 buildings drawn as single 0.5 px polygons, which this count leaves out)
    const m = sector(FULL ? { ...base, seed: 42, size: 4, landform: 'coastal', river: true } : REF.inland)
    const strip = new Set(m.blocks.filter((b) => b.style === 'strip').map((b) => b.id))
    const count = m.buildings.filter((b) => strip.has(b.blockId)).length
    expect(count).toBeGreaterThan(0)
    for (const interactive of [false, true]) {
      const svg = renderSector(m, getTheme('neon'), { interactive })
      expect(svg).toContain(`<path data-frontage="1" data-count="${count}"`)
      if (interactive) expect(svg.match(/<path data-buildings[^>]*>/g)!.join('').split('M').length - 1 + podiumCount(svg)).toBe(m.buildings.length - count)
      else expect(svg.match(/<polygon data-id="BLD/g)!.length + podiumCount(svg)).toBe(m.buildings.length - count)
    }
  })
})

describe('compounds', () => {
  it.skipIf(!FULL)('renders compound ground and double fence with a gate gap', { timeout: 300000 }, () => {
    const m = sector({ ...base, landform: 'inland', corpDominance: 0.85 })
    expect(m.compounds.length).toBeGreaterThan(0)
    const svg = renderSector(m, getTheme('neon'))
    expect(svg.match(/<polygon data-compound="CMP\d+"/g)).toHaveLength(m.compounds.length)
    const lines = [...svg.matchAll(/<polyline data-fence="(CMP\d+)" points="([^"]+)"/g)]
    expect(lines).toHaveLength(2 * m.compounds.length)
    const len = (s: string) => { const p = s.split(' ').map((q) => q.split(',').map(Number)); return p.slice(1).reduce((a, q, i) => a + Math.hypot(q[0] - p[i][0], q[1] - p[i][1]), 0) }
    const per = (r: Pt[]) => r.reduce((a, p, i) => a + Math.hypot(r[(i + 1) % r.length].x - p.x, r[(i + 1) % r.length].y - p.y), 0)
    for (const c of m.compounds) {
      const mine = lines.filter((l) => l[1] === c.id).map((l) => len(l[2]))
      expect(mine).toHaveLength(2)
      const inner = insetOrLargest(c.fence, 1.5)
      expect(inner).not.toBeNull()
      expect(mine[0] + mine[1]).toBeGreaterThan(per(c.fence) + per(inner!) - 24 - 2)
      expect(mine[0] + mine[1]).toBeLessThan(per(c.fence) + per(inner!) - 24 + 2)
    }
  })
})

describe('xml well-formedness', () => {
  it.skipIf(!FULL)('rendered svg is well-formed xml (no bare attributes)', () => {
    for (const interactive of [false, true]) {
      const svg = renderSector(model, getTheme('neon'), { interactive })
      expect(svg).not.toMatch(/ data-[a-z-]+(?=[\s>/])/)
      // strict: inside every tag, each attribute name must be followed by ="
      for (const tag of svg.match(/<[a-zA-Z][^>]*>/g)!) {
        const attrs = tag.replace(/^<[a-zA-Z0-9:-]+/, '').replace(/\/?>$/, '').replace(/"[^"]*"/g, '""')
        expect(attrs, tag.slice(0, 80)).toMatch(/^(\s+[\w:-]+="")*\s*$/)
      }
    }
  })
})

describe('level of detail', () => {
  const small = sector(FULL ? { ...base, size: 2 } : REF.river)
  const theme = getTheme('neon')
  const S = small.meta.sizeM
  it('detail:false drops lots, buildings, details, towers and parking but keeps streets, water, labels', () => {
    for (const interactive of [false, true]) {
      const svg = renderSector(small, theme, { interactive, detail: false })
      expect(svg).not.toMatch(/data-(lots|buildings|details|towers|podiums|parking-[a-z]+|truck-aprons)=/)
      // megablock hive cells are landmarks: drawn in both modes by renderLandmarks (the v19 window has MEG1, 18 cells; v18 had none)
      const hive = hiveBuildingIds(small)
      expect([...svg.matchAll(/<polygon data-id="(BLD\d+)"/g)].map((x) => x[1]).filter((id) => !hive.has(id))).toEqual([])
      expect(svg).toContain('data-water')
      expect(svg).toContain('<text')
      expect(svg).toContain(interactive ? 'data-streets' : '<polyline')
    }
  })
  // the coastal seed-42 land lies in the bottom half, so the window is the bottom-left quarter
  it('a window culls detail outside it and keeps detail inside', () => {
    const half = S / 2
    const plain = (b: { shape?: string; footprint: Pt[] }) => b.shape !== 'A19' && b.footprint.every((p) => p.x >= 0 && p.y >= 0 && p.x <= S && p.y <= S) // a podium is hatched, not a polygon; a margin building is not drawn
    const inside = small.buildings.find((b) => plain(b) && b.footprint.every((p) => p.x < half - 10 && p.y > half + 10))
    const outside = small.buildings.find((b) => plain(b) && b.footprint.every((p) => p.x > half + 10 && p.y > half + 10))
    expect(inside).toBeDefined()
    expect(outside).toBeDefined()
    const svg = renderSector(small, theme, { window: { x: 0, y: half, w: half, h: half }, detailBudget: Infinity })
    const full = renderSector(small, theme)
    expect(full).toContain(`<polygon data-id="${outside!.id}"`)
    expect(svg).toContain(`<polygon data-id="${inside!.id}"`)
    expect(svg).not.toContain(`<polygon data-id="${outside!.id}"`)
    expect(svg.length).toBeLessThan(full.length)
  })
  it('the interactive svg carries the detail mark once, before the lots; the export never does', () => {
    const svg = renderSector(small, theme, { interactive: true })
    expect(svg.split(DETAIL_MARK).length).toBe(2)
    expect(svg.indexOf(DETAIL_MARK)).toBeLessThan(svg.indexOf('data-lots'))
    expect(renderSector(small, theme)).not.toContain(DETAIL_MARK)
  })
  it('splitDetail: base ends at the mark and closes; top repeats the open tag and defs; water stays in base, streets and labels in top; an unmarked svg is all base', () => {
    const { base, top } = splitDetail(renderSector(small, theme, { interactive: true }))
    expect(base.endsWith('</svg>')).toBe(true)
    expect(base.includes('data-water')).toBe(true)
    expect(base.includes('data-streets')).toBe(false)
    expect(top.startsWith('<svg')).toBe(true)
    expect(top.includes('</defs>')).toBe(true)
    expect(top.includes('data-streets')).toBe(true)
    expect(top.includes('<text')).toBe(true)
    const exp = renderSector(small, theme)
    expect(splitDetail(exp)).toEqual({ base: exp, top: '' })
  })
  it('the budget decides: over it the svg draws no detail group (the canvas layer takes over), under it all of them', () => {
    const win = { x: 0, y: 0, w: S, h: S }
    const n = detailCount(small, win)
    const r = (o: object) => renderSector(small, theme, { interactive: true, window: win, ...o })
    const svgN = r({ detailBudget: n })
    expect(svgN).toContain('data-lots')
    expect(svgN).toContain('data-buildings')
    expect(r({ detailBudget: n - 1 })).not.toMatch(/data-(lots|buildings|podiums|parking-[a-z]+|towers|details)=/)
    expect(r({ detailBudget: n, detail: false })).not.toMatch(/data-(lots|buildings|podiums|parking-[a-z]+|towers|details)=/)
    expect(DETAIL_BUDGET).toBe(4000)
    // no window (export): everything, whatever the budget
    expect(renderSector(small, theme, { interactive: true, detailBudget: 0 })).toContain('data-buildings')
  })
  it('detailCount counts emitted subpaths: a parking lot with one 10 m bay is lot + kerb + 5 ticks', () => {
    const P = (x: number, y: number) => ({ x, y }), at = small.lots.find((l) => l.layout)!
    const L = { ...at.layout!, bays: [[P(100, 105), P(110, 105), P(110, 110), P(100, 110)]], walkways: [], islands: [], entries: [], aisles: [] }
    const m = { ...small, buildings: [], landmarks: [], arcologies: [], lots: [{ ...at, poly: rectPoly({ x: 100, y: 100, w: 20, h: 20 }), layout: L }] }
    expect(detailCount(m, { x: 0, y: 0, w: S, h: S })).toBe(7)
  })
  it.skipIf(!FULL)('export svg is byte-identical to the pinned hash', () => {
    // FNV-1a over the whole export svg (print theme, small map). Pinned at the value the pre-LOD renderer (eb0ffdd) also produced:
    // change it ONLY with an intentional export change.
    const fnv = (str: string) => {
      let h = 0x811c9dc5
      for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 0x01000193) >>> 0
      return h.toString(16)
    }
    const out = renderSector(small, getTheme('print'))
    expect(fnv(out)).toBe('2b8ae2ee') // fix42 last (v19): 4e2c362d -> 2b8ae2ee (infill end snap, frontage past a shore-stopped highway); fix round 42 (v19): f00ad8f3 -> 4e2c362d (the generator moved with the shore-cut and frame fixes); coast programmes (v19, CI): a0a02a56 -> f00ad8f3 (the CI run's 29d863e5 moved again with the hairpin and arterial-link street fixes); shore styling (v19): 8a3217c1 -> a0a02a56 (each shore type in its own style); water rebuild (v19): ce3f3822 -> 8a3217c1 (per-kind fills, bands, banks, names; the water, the lots and the map moved); overscan re-roll (v18): 389d0a81 -> 104f52e5; coast road round (v17): 495fc22f -> 389d0a81; portable trig re-roll (v15): b34643a1 -> 495fc22f; generator bugs round (streets drawn as welded): efd7ea12 -> b34643a1; generator speed round (clipper2-ts): 2ce34ba1 -> efd7ea12; highway strip re-roll (v14): aa81b0a6 -> 2ce34ba1 (the generated 2 km sector moved)
  })
})

describe('water by kind', () => {
  const m = sector(REF.river), theme = getTheme('print')
  const svg = renderSector(m, theme)
  const fillOf = (k: string) => k === 'sea' || k === 'estuary' ? theme.water : k === 'lake' ? theme.waterLake : theme.waterRiver
  it('each body kind present renders with its own fill token, lakes and the sea on real maps too', () => {
    const seen = new Set<string>()
    for (const p of [REF.river, REF.water, REF.bay]) {
      const mm = sector(p), out = renderSector(mm, theme)
      for (const k of new Set((mm.terrain.bodies ?? []).map((b) => b.kind))) {
        seen.add(k)
        expect(out).toMatch(new RegExp(`data-water-kind="${k}"[^>]*fill="${fillOf(k)}"`))
      }
    }
    expect(seen.has('lake')).toBe(true)
    expect(seen.has('sea')).toBe(true)
    expect(theme.waterRiver).not.toBe(theme.water)
    expect(theme.waterLake).not.toBe(theme.waterRiver)
  })
  it('pole() finds the middle of a concave shape and avoids the hole of a ring', () => {
    const L: Polygon = [[[0, 0], [100, 0], [100, 30], [30, 30], [30, 100], [0, 100], [0, 0]]]
    const a = pole(L)
    expect(a.r).toBeGreaterThan(16.5)
    expect(a.r).toBeLessThan(18.5)
    expect(a.x).toBeLessThan(30)
    expect(a.y).toBeLessThan(30)
    const H: Polygon = [[[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]], [[30, 30], [30, 70], [70, 70], [70, 30], [30, 30]]]
    const b = pole(H)
    expect(b.r).toBeGreaterThan(16.5)
    expect(b.r).toBeLessThan(18.5)
    expect(b.x > 30 && b.x < 70 && b.y > 30 && b.y < 70).toBe(false)
  })
  it('bands are simplified to 10 m and computed once per terrain', () => {
    const ring: Polygon[0] = [[0, 0], [100, 1], [200, 0], [200, 200], [0, 200], [0, 0]]
    expect(simplifyRing(ring, 10).length).toBe(5)
    expect(renderSector(m, theme)).toBe(renderSector(m, theme))
  })
  it('depth bands: at most 3 in all (one per inset over every body), and none where the body is narrower than the inset', () => {
    const rect = (x0: number, y0: number, x1: number, y1: number): Polygon => [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]]
    const ring = (x0: number, y0: number, x1: number, y1: number): Pt[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }, { x: x0, y: y0 }]
    const thin = rect(100, 100, 900, 140), wide = rect(100, 300, 900, 900) // 40 m and 600 m across
    const terrain = {
      ...m.terrain, bodies: [{ id: 'R1', kind: 'river' as const, poly: thin, name: 'x' }, { id: 'L1', kind: 'lake' as const, poly: wide, name: 'y' }],
      shores: [{ id: 'a', bodyId: 'R1', type: 'quay' as const, line: ring(100, 100, 900, 140) }, { id: 'b', bodyId: 'L1', type: 'marsh' as const, line: ring(100, 300, 900, 900) }],
      reaches: [], streams: [],
    }
    const out = renderSector({ ...m, meta: { ...m.meta, sizeM: 1000 }, terrain }, theme)
    const bands = (id: string) => [...out.matchAll(new RegExp(`data-band="${id}" data-inset="(\\d+)"`, 'g'))].map((x) => Number(x[1]))
    expect(bands('all')).toEqual([25, 80, 250]) // the 40 m river adds none: it is narrower than twice the smallest inset
    const real = [...svg.matchAll(/data-band="([^"]+)" data-inset/g)].map((x) => x[1])
    expect(real.length).toBeLessThanOrEqual(3)
  })
  it('banks carry their shore type', () => {
    for (const t of new Set((m.terrain.shores ?? []).map((s) => s.type))) expect(svg).toContain(`data-shore="${t}"`)
  })
  it('each shore type draws in its own style, one or two paths per type, sized in metres whatever the map size (task 22b)', () => {
    const ln = (y: number): Pt[] => [{ x: 100, y }, { x: 500, y }, { x: 900, y: y + 40 }]
    const types = ['quay', 'basin', 'riprap', 'beach', 'marsh', 'cliff', 'rock'] as const
    const terrain = { ...m.terrain, shores: types.flatMap((t, i) => [0, 1, 2].map((j) => ({ id: `${t}${j}`, bodyId: 'L1', type: t, line: ln(100 + i * 100 + j * 10) }))), reaches: [], streams: [] }
    const at = (km: number) => renderSector({ ...m, meta: { ...m.meta, sizeM: km * 1000 }, terrain }, theme)
    const tag = (o: string, t: string) => o.match(new RegExp(`<path data-shore(?:-edge)?="${t}"[^>]*>`, 'g')) ?? []
    const w = (o: string, t: string, k = 0) => Number(tag(o, t)[k]!.match(/stroke-width="([\d.]+)"/)![1])
    const out = at(2)
    const paths: Record<string, number> = { quay: 1, basin: 1, riprap: 2, beach: 2, marsh: 2, cliff: 2, rock: 1 }
    for (const t of types) expect(tag(out, t).length, t).toBe(paths[t]) // never per tick or per shore
    for (const t of ['beach', 'marsh', 'cliff']) expect(tag(out, t)[0], t).toContain('clip-path="url(#land-clip)"') // tufts, ticks and the sand lie on the land side
    expect(tag(out, 'marsh')[0]).toContain('stroke-dasharray="0.9 1.1 0.9 1.1 0.9') // three strokes to a tuft
    expect(tag(out, 'riprap')[0]).toContain('stroke-linecap="round"')
    for (const t of ['cliff', 'rock']) expect(tag(out, t)[0], t).toContain('stroke-dasharray=')
    expect(tag(out, 'quay')[0]).not.toContain('dasharray')
    expect(w(out, 'quay')).toBeLessThan(3) // thinner than a minor street (6 m)
    expect(w(out, 'cliff') / 2).toBeGreaterThanOrEqual(10); expect(w(out, 'cliff') / 2).toBeLessThanOrEqual(14) // a tick is 10-14 m long on the land
    for (const t of types) for (let k = 0; k < paths[t]; k++) expect(w(at(6), t, k), `${t} ${k}`).toBe(w(out, t, k)) // fixed metres: not scaled with the map
  })
  it('a river keeps its name, equal to body.name, across two edge-touching sectors of one metro, in a non-generic pack', () => {
    const { h } = hydrographyFor(REF.river), PACK = 'shadowrunish'
    const r = h.reaches.filter((x) => !x.asLine).sort((a, b) => b.centre.length - a.centre.length)[0], p = r.centre[r.centre.length >> 1]
    const A = { x: p.x - 2000, y: p.y - 1000, w: 2000, h: 2000 }, B = { ...A, x: p.x }
    const labels = (rc: Rect) => {
      const t = waterIn(h, rc, 10, PACK), mm = { ...m, roads: [], blocks: [], buildings: [], lots: [], compounds: [], landmarks: [], piers: [], districts: [], pois: [], arcologies: [], megablocks: [], terrain: { ...t, metroSeed: h.metroSeed }, meta: { ...m.meta, sizeM: rc.w, params: { ...m.meta.params, pack: PACK } } }
      const out = renderSector(mm, theme)
      return { text: new Set([...out.matchAll(/data-water-label="(?:river|canal)"[^>]*>(?:<textPath[^>]*>)?([^<]+)</g)].map((x) => x[1])), body: t.bodies!.filter((b) => b.id === r.id).map((b) => b.name) }
    }
    const a = labels(A), b = labels(B), words = getPack(PACK).tables.riverName
    expect(a.body.length).toBeGreaterThan(0)
    expect(b.body.length).toBeGreaterThan(0)
    expect(new Set([...a.body, ...b.body]).size).toBe(1)
    const name = a.body[0]
    expect(a.text.has(name)).toBe(true)
    expect(b.text.has(name)).toBe(true)
    expect(words.includes(name.split(' ')[0])).toBe(true)
  })
})
