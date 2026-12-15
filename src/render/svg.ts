import type { Furniture, FurnitureKind, SectorModel } from '../gen/types'
import { polylineLength, type Pt } from '../gen/geometry'
import type { Theme } from './theme'
import { streetTreePaths, treeRowCost } from './streettrees'
import { renderHighway, renderJunctionMarkers } from './highway'
import { renderBanks, renderWaterKinds, renderWaterLabels } from './water'
import { renderCompounds, hiveBuildingIds, stripBuildingIds, renderLandmarks, isTower } from './landmarks'

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const n = (v: number) => String(Math.round(v * 100) / 100)
const ringD = (r: Pt[]) => `M${r.map((p) => `${n(p.x)},${n(p.y)}`).join('L')}Z`

/** an entry ring painted as a 6 m break (the aisle width): the 8 m entry would cover a 1 m corner of the bays beside the aisle */
export function breakOf(r: Pt[]): Pt[] {
  if (r.length !== 4) return r
  const [a, b, c, d] = r, ab = Math.hypot(b.x - a.x, b.y - a.y), bc = Math.hypot(c.x - b.x, c.y - b.y)
  const [p, q, s, t] = ab >= bc ? [a, b, c, d] : [b, c, d, a], len = Math.max(ab, bc), k = Math.min(1, Math.max(0, (len - 6) / 2)) / len
  const ux = (q.x - p.x) * k, uy = (q.y - p.y) * k
  return [{ x: p.x + ux, y: p.y + uy }, { x: q.x - ux, y: q.y - uy }, { x: s.x - ux, y: s.y - uy }, { x: t.x + ux, y: t.y + uy }]
}

/** the parts of a bay's far edge p2-p3 that are no module seam (visual wave B: one lot reads as one lot): what other bays' far edges along the same line (0.05 m) leave of it */
function unseamed(p2: Pt, p3: Pt, bays: Pt[][]): Array<[Pt, Pt]> {
  const len = Math.hypot(p3.x - p2.x, p3.y - p2.y)
  if (len < 1e-9) return []
  const ux = (p3.x - p2.x) / len, uy = (p3.y - p2.y) / len, t = (p: Pt) => (p.x - p2.x) * ux + (p.y - p2.y) * uy, off = (p: Pt) => Math.abs((p.x - p2.x) * uy - (p.y - p2.y) * ux)
  const cover = bays.flatMap(([, , a, b]) => (a === p2 && b === p3) || off(a) > 0.05 || off(b) > 0.05 ? [] : [[Math.min(t(a), t(b)), Math.max(t(a), t(b))] as [number, number]]).sort((x, y) => x[0] - y[0])
  const out: Array<[Pt, Pt]> = [], at = (s: number): Pt => ({ x: p2.x + ux * s, y: p2.y + uy * s })
  let cur = 0
  for (const [c0, c1] of cover) { if (c0 > cur + 0.05) out.push([at(cur), at(Math.min(c0, len))]); cur = Math.max(cur, c1); if (cur >= len) break }
  if (cur < len - 0.05) out.push([at(cur), at(len)])
  return out
}

/** parking lots with a layout (lot fill stays in data-lots): walkways, islands, stall ticks per block style, kerb, entries (the break) */
function renderParking(model: SectorModel, theme: Theme, out: string[], keep: (r: Pt[]) => boolean): void {
  const style = new Map(model.blocks.map((b) => [b.id, b.style]))
  const aprons: string[] = [], walks: string[] = [], isl: string[] = [], kerb: string[] = [], ent: string[] = []
  const bays = new Map<string, string[]>()
  for (const l of model.lots) {
    if (!keep(l.poly)) continue
    if (l.apron) aprons.push(ringD(l.apron))
    const L = l.layout
    if (!L) continue
    kerb.push(ringD(l.poly))
    for (const r of L.walkways) walks.push(ringD(r))
    for (const r of L.islands) isl.push(ringD(r))
    for (const r of L.entries) ent.push(ringD(breakOf(r)))
    const g = bays.get(style.get(l.blockId) ?? '') ?? []
    for (const [p0, p1, p2, p3] of L.bays) {
      const len = Math.hypot(p1.x - p0.x, p1.y - p0.y), k = Math.round(len / 2.5)
      const ux = ((p1.x - p0.x) / len) * 2.5, uy = ((p1.y - p0.y) / len) * 2.5
      for (let i = 0; i <= k; i++) g.push(`M${n(p0.x + ux * i)},${n(p0.y + uy * i)}L${n(p3.x + ux * i)},${n(p3.y + uy * i)}`)
      for (const [a, b] of unseamed(p2, p3, L.bays)) g.push(`M${n(a.x)},${n(a.y)}L${n(b.x)},${n(b.y)}`)
    }
    bays.set(style.get(l.blockId) ?? '', g)
  }
  if (aprons.length) out.push(`<path data-truck-aprons="1" d="${aprons.join(' ')}" fill="${theme.lot.parking}"/>`)
  if (walks.length) out.push(`<path data-parking-walks="1" d="${walks.join(' ')}" fill="${theme.lot.plaza}"/>`)
  if (isl.length) out.push(`<path data-parking-islands="1" d="${isl.join(' ')}" fill="${theme.lot.green}"/>`)
  for (const [st, g] of bays) if (g.length) out.push(`<path data-parking-bays="${st}" d="${g.join(' ')}" fill="none" stroke="${theme.lot.stripe}" stroke-width="0.15"/>`)
  if (kerb.length) out.push(`<path data-parking-kerb="1" d="${kerb.join(' ')}" fill="none" stroke="${theme.lot.stripe}" stroke-width="1" vector-effect="non-scaling-stroke"/>`)
  if (ent.length) out.push(`<path data-parking-entries="1" d="${ent.join(' ')}" fill="${theme.lot.parking}" stroke="${theme.lot.parking}" stroke-width="1.2" vector-effect="non-scaling-stroke"/>`)
}

interface Box {
  x: number
  y: number
  w: number
  h: number
}

type Anchor = 'start' | 'middle' | 'end'

// ponytail: estimated char-width boxes, no leader lines — good enough per
// spec §5; measure real glyphs if estimates still misplace labels
function textBox(x: number, y: number, text: string, fontSize: number, anchor: Anchor): Box {
  const w = text.length * fontSize * 0.6
  const h = fontSize
  const bx = anchor === 'middle' ? x - w / 2 : anchor === 'end' ? x - w : x
  return { x: bx, y: y - h, w, h }
}

function intersects(a: Box, b: Box): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
}

/** shift needed to keep box fully inside [0,S]² so edge labels don't clip */
function clampShift(box: Box, S: number): { dx: number; dy: number } {
  const dx = box.x < 0 ? -box.x : box.x + box.w > S ? S - box.x - box.w : 0
  const dy = box.y < 0 ? -box.y : box.y + box.h > S ? S - box.y - box.h : 0
  return { dx, dy }
}

// ponytail: fixed type ranks — move to PoiTypeDef weight when packs need control
const POI_RANK: Record<string, number> = {
  corp_hq: 0,
  matrix_hub: 1,
  corp_campus: 1,
  corp_office: 2,
  clinic: 3,
  market: 4,
  talismonger: 5,
  warehouse: 6,
  club: 7,
  safehouse: 8,
  bar: 9,
}

/** detail budget in emitted subpaths (interactive map, iOS crashes repainting ~1 MB of SVG per step; the static base is ~324 kB and cannot shrink; 4000 bounds the detail part at ~280 kB, whole svg ~620 kB at the flip on the 4 km map): over the budget the svg draws no detail group; the app draws lots and buildings as a bitmap instead (canvas.ts) */
export const DETAIL_BUDGET = 4000

/** the ring's bounding box meets the window */
function inWindow(r: Pt[], win: { x: number; y: number; w: number; h: number }): boolean {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const p of r) {
    if (p.x < x0) x0 = p.x
    if (p.x > x1) x1 = p.x
    if (p.y < y0) y0 = p.y
    if (p.y > y1) y1 = p.y
  }
  return x1 >= win.x && x0 <= win.x + win.w && y1 >= win.y && y0 <= win.y + win.h
}

/** subpaths the detail groups would emit for the window (same keep rule as the render): what the budget counts, since svg size follows subpaths, not lots */
export function detailCount(model: SectorModel, win: { x: number; y: number; w: number; h: number }, core = false): number {
  let n = 0
  for (const l of model.lots) {
    if (!inWindow(l.poly, win)) continue
    n++
    const L = l.layout
    if (!L) continue
    n += 1 + L.walkways.length + L.islands.length + L.entries.length
    for (const [p0, p1] of L.bays) n += Math.round(Math.hypot(p1.x - p0.x, p1.y - p0.y) / 2.5) + 1
  }
  for (const b of model.buildings) {
    if (!inWindow(b.footprint, win)) continue
    n++
    for (const r of b.details ?? []) if (inWindow(r, win)) n++
  }
  for (const l of model.landmarks) for (const r of l.details) if (inWindow(r, win)) n++
  for (const a of model.arcologies) for (const r of a.details ?? []) if (inWindow(r, win)) n++
  if (core) return n // greenery (furniture, street trees) is decoration: counted only in the full tier
  for (const l of model.lots) for (const f of l.furniture ?? []) if (inWindow(f.ring, win)) n += 1 + Math.floor((f.dots?.length ?? 0) / 8)
  for (const r of model.roads) if (r.trees && !r.bridge && inWindow(r.points, win)) n += treeRowCost(polylineLength(r.points))
  return n
}

/** over the budget the app draws lots and buildings as a bitmap instead (one place for the rule); two tiers: the core (lots, buildings, details) decides the bitmap, `greenery` also counts furniture and street trees, which drop first */
export function overBudget(model: SectorModel, win: { x: number; y: number; w: number; h: number }, budget: number, greenery = false): boolean {
  return detailCount(model, win, !greenery) > budget
}

/** a kept render window must be replaced when either tier's verdict (core: lots/buildings, full: plus greenery) differs for the new one */
export function budgetVerdictChanged(model: SectorModel, a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }, budget: number): boolean {
  return overBudget(model, a, budget) !== overBudget(model, b, budget) || overBudget(model, a, budget, true) !== overBudget(model, b, budget, true)
}

/** interactive svg only: where the detail groups start; splitDetail cuts the svg here so a bitmap can sit between the halves */
export const DETAIL_MARK = '<!--detail-->'

/** everything drawn sits in the frame clip: edge roads, lots and buildings reach into the overscan margin, which a zoomed-out view would otherwise show */
const FRAME_OPEN = '<g clip-path="url(#frame-clip)">'

/** base = everything before the mark (closed); top = the same open tag and defs plus everything after it */
export function splitDetail(svg: string): { base: string; top: string } {
  const i = svg.indexOf(DETAIL_MARK)
  if (i < 0) return { base: svg, top: '' }
  const head = svg.slice(0, i)
  const rest = svg.slice(i + DETAIL_MARK.length)
  const defsEnd = head.indexOf('</defs>') + '</defs>'.length
  return { base: head + '</g></svg>', top: head.slice(0, defsEnd) + FRAME_OPEN + rest }
}

export interface RenderOpts {
  /** viewport zoom band (1|2|4|8): labels shrink in world units so they stay
   * constant on screen, freeing room — more labels appear as you zoom in */
  labelZoom?: number
  /** on-screen view: batched paths and halo strokes instead of blur filters
   * (cheap pan/zoom); export keeps full per-element detail */
  interactive?: boolean
  /** false forces everything off; otherwise over the budget of detail subpaths in the window the svg draws no detail group; the app draws lots and buildings as a bitmap instead (canvas.ts) (no window: everything) */
  detail?: boolean
  /** test hook, default DETAIL_BUDGET */
  detailBudget?: number
  /** world metres; detail elements whose bounding box misses it are skipped (default whole map) */
  window?: { x: number; y: number; w: number; h: number }
}

/** furniture of green lots, one path per kind (inside the detail part, so the budget counts it) */
function renderFurniture(model: SectorModel, theme: Theme, out: string[], keep: (r: Pt[]) => boolean, crossings = false): void {
  const by = new Map<FurnitureKind, Furniture[]>()
  for (const l of model.lots) for (const f of l.furniture ?? []) if (keep(f.ring) && (f.kind === 'footbridge' || f.kind === 'underpass') === crossings) { const a = by.get(f.kind); if (a) a.push(f); else by.set(f.kind, [f]) }
  const c = theme.furniture
  const line = (fs: Furniture[]) => fs.map((f) => `M${f.ring.map((p) => `${n(p.x)},${n(p.y)}`).join('L')}`).join(' ')
  for (const [kind, fs] of by) {
    const a = `data-furniture="${kind}" data-count="${fs.length}"`
    if (kind === 'path' || kind === 'stream' || kind === 'footbridge' || kind === 'underpass') {
      const stroke = kind === 'stream' ? theme.waterRiver : kind === 'path' ? c.path : kind === 'footbridge' ? c.footbridge : theme.building.stroke
      // a deck has an edge: a darker casing under its surface
      if (kind === 'footbridge') for (const w of new Set(fs.map((f) => f.width ?? 2))) out.push(`<path ${a} d="${line(fs.filter((f) => (f.width ?? 2) === w))}" fill="none" stroke="${theme.building.stroke}" stroke-width="${n(w + 1.6)}"/>`)
      for (const w of new Set(fs.map((f) => f.width ?? 2))) out.push(`<path ${a} d="${line(fs.filter((f) => (f.width ?? 2) === w))}" fill="none" stroke="${stroke}" stroke-width="${n(w)}"/>`)
      continue
    }
    const d = fs.map((f) => ringD(f.ring)).join(' ')
    if (kind === 'lawn') out.push(`<path ${a} d="${d}" fill="${c.lawn}"/>`)
    else if (kind === 'trees') {
      out.push(`<path ${a} d="${d}" fill="${c.trees}"/>`)
      const dots = fs.flatMap((f) => f.dots ?? []).map((p) => `M${n(p.x)},${n(p.y)}h0`).join('')
      if (dots) out.push(`<path data-furniture-dots="trees" d="${dots}" stroke="${c.treeDot}" stroke-width="3" stroke-linecap="round"/>`)
    } else if (kind === 'pond') out.push(`<path ${a} d="${d}" fill="${theme.waterLake}"/>`)
    else out.push(`<path ${a} d="${d}" fill="${kind === 'plot' ? c.plot : c.structure}" stroke="${theme.building.stroke}" stroke-width="0.5" vector-effect="non-scaling-stroke"/>`)
  }
}

export function renderSector(model: SectorModel, theme: Theme, opts: RenderOpts = {}): string {
  const S = model.meta.sizeM
  const out: string[] = []
  const labelZoom = Math.min(8, Math.max(1, opts.labelZoom ?? 1))
  const fontD = (S * 0.018) / labelZoom
  const fontP = (S * 0.011) / labelZoom
  const interactive = !!opts.interactive
  const win = opts.window
  const keep = (r: Pt[]): boolean => !win || inWindow(r, win)
  const budget = opts.detailBudget ?? DETAIL_BUDGET
  const detail = opts.detail !== false && (!win || !overBudget(model, win, budget))
  const greenery = detail && (!win || !overBudget(model, win, budget, true))

  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${S} ${S}" font-family="system-ui, sans-serif">`,
  )

  // Build water and land paths for defs
  const waterD = model.terrain.water
    .map((poly) => poly.map((ring) => `M${ring.map(([x, y]) => `${n(x)},${n(y)}`).join('L')}Z`).join(' '))
    .join(' ')
  const landD = model.terrain.land
    .map((poly) => poly.map((ring) => `M${ring.map(([x, y]) => `${n(x)},${n(y)}`).join('L')}Z`).join(' '))
    .join(' ')

  out.push('<defs>')
  out.push(`<pattern id="podium-hatch" patternUnits="userSpaceOnUse" width="2" height="2" patternTransform="rotate(45)"><rect width="2" height="2" fill="${theme.building.podiumBase}"/><rect width="2" height="0.3" fill="${theme.building.podium}"/></pattern>`)
  out.push(`<path id="water-shape" d="${waterD}" fill-rule="evenodd"/>`)
  out.push(`<clipPath id="water-clip"><use href="#water-shape"/></clipPath>`)
  out.push(`<clipPath id="land-clip"><path d="${landD}" fill-rule="evenodd"/></clipPath>`)
  // the [0,S]² viewport itself — clips features (river) that would
  // otherwise overrun the frame edge (I3)
  out.push(`<clipPath id="frame-clip"><rect x="0" y="0" width="${n(S)}" height="${n(S)}"/></clipPath>`)
  if (theme.glow && !interactive) {
    out.push(
      '<filter id="glow" x="-50%" y="-50%" width="200%" height="200%">',
      '<feGaussianBlur stdDeviation="8" result="b"/>',
      '<feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>',
      '</filter>',
    )
  }
  // highway hachures: elevated +45deg, sunken -45deg
  for (const [id, deg] of [['elevated', 45], ['sunken', -45]] as const)
    out.push(`<pattern id="hachure-${id}" patternUnits="userSpaceOnUse" width="12" height="12" patternTransform="rotate(${deg})"><line x1="6" y1="0" x2="6" y2="12" stroke="${theme.highway.hatch}" stroke-width="1"/></pattern>`)
  out.push('</defs>')

  // glow is a hero accent for highway/arterial road strokes only — never on
  // labels or POI markers, which use plain fill/luminance contrast instead
  // (dense label text blooms into an indistinct mass under a blur filter)
  const glowAttr = theme.glow && !interactive ? ' filter="url(#glow)"' : ''

  out.push(FRAME_OPEN)
  out.push(`<rect x="0" y="0" width="${S}" height="${S}" fill="${theme.bg}"/>`)

  // Water fill — reuses the water-shape path already built for the clips
  // above instead of re-serializing the same rings a second time
  out.push(`<use href="#water-shape" fill="${theme.water}" fill-rule="evenodd" data-water=""/>`)

  // per-kind fills and depth bands over the merged fill
  renderWaterKinds(model, theme, out)

  // district polys include filled lakes and the river corridor (districts
  // are faces cut from the land domain), so the land
  // clip still earns its keep against any straggling water sliver at the
  // shoreline (C2)
  out.push('<g clip-path="url(#land-clip)">')
  for (const d of model.districts) {
    const pts = d.poly.map((p) => `${n(p.x)},${n(p.y)}`).join(' ')
    out.push(`<polygon data-id="${d.id}" points="${pts}" fill="${theme.districtFill[d.zone]}"/>`)
  }
  out.push('</g>')

  // Bridge shadows go under the bank symbols (the deck still crosses them)
  for (const road of model.roads) {
    if (!road.bridge) continue
    const shadowPts = road.points.map((p) => `${n(p.x)},${n(p.y + S * 0.002)}`).join(' ')
    out.push(
      `<polyline data-bridge-shadow="" points="${shadowPts}" fill="none" stroke="${theme.bridge.shadow}" stroke-width="${n(road.width * 1.3)}" clip-path="url(#water-clip)"/>`,
    )
  }

  const streamEls = renderBanks(model, theme, out)

  if (interactive) out.push(DETAIL_MARK)
  for (const k of detail ? (['yard', 'plaza', 'green', 'pool', 'parking'] as const) : []) {
    const ls = model.lots.filter((l) => l.kind === k && keep(l.poly))
    if (ls.length) out.push(`<path data-lots="${k}" data-count="${ls.length}" d="${ls.map((l) => ringD(l.poly)).join(' ')}" fill="${theme.lot[k]}"/>`)
  }
  if (detail) renderParking(model, theme, out, keep)
  // strip blocks (highway strip): programme and piece depths for the uicheck, invisible
  if (detail && interactive) for (const b of model.blocks) if (b.flags.stripDepths && keep(b.footprint)) out.push(`<path data-strip="${b.flags.stripProgramme ?? ''}" data-depths="${b.flags.stripDepths.join(',')}" d="${ringD(b.footprint)}" fill="none" stroke="none"/>`)

  // open streams over the lots, under compounds, buildings and landmarks (the lots stand clear of the corridor; a landmark ground is drawn over it)
  out.push(...streamEls)

  renderCompounds(model, theme, out)

  const hive = hiveBuildingIds(model)
  const strip = stripBuildingIds(model)
  const notLandmark = hive.size || strip.size ? model.buildings.filter((b) => !hive.has(b.id) && !strip.has(b.id)) : model.buildings
  // podiums (A19) are hatched, drawn in one path in both modes; their towers follow as ordinary building fill
  const podiums = notLandmark.filter((b) => b.shape === 'A19')
  const generic = (podiums.length ? notLandmark.filter((b) => b.shape !== 'A19') : notLandmark).filter((b) => detail && keep(b.footprint))
  if (interactive) {
    const byDistrict = new Map<string, string[]>()
    for (const b of generic) {
      const ring = `M${b.footprint.map((p) => `${n(p.x)},${n(p.y)}`).join('L')}Z`
      const l = byDistrict.get(b.districtId)
      if (l) l.push(ring)
      else byDistrict.set(b.districtId, [ring])
    }
    for (const [, rings] of byDistrict)
      out.push(
        `<path data-buildings="1" data-count="${rings.length}" d="${rings.join(' ')}" fill="${theme.building.fill}" stroke="${theme.building.stroke}" stroke-width="1"/>`,
      )
  } else {
    for (const b of generic) {
      const pts = b.footprint.map((p) => `${n(p.x)},${n(p.y)}`).join(' ')
      out.push(
        `<polygon data-id="${b.id}" points="${pts}" fill="${theme.building.fill}" stroke="${theme.building.stroke}" stroke-width="1"/>`,
      )
    }
  }

  const shownPodiums = detail ? podiums.filter((b) => keep(b.footprint)) : []
  if (shownPodiums.length)
    out.push(`<path data-podiums="1" d="${shownPodiums.map((b) => ringD(b.footprint)).join(' ')}" fill="url(#podium-hatch)" stroke="${theme.building.stroke}" stroke-width="1"/>`)
  const ringsD = (bs: typeof model.buildings) => bs.flatMap((b) => (b.details ?? []).filter(keep).map(ringD)).join(' ')
  const towerD = detail ? ringsD(model.buildings.filter(isTower)) : ''
  const detailD = !detail ? '' : [ringsD(model.buildings.filter((b) => !isTower(b))), ...model.landmarks.flatMap((l) => l.details).filter(keep).map(ringD), ...model.arcologies.flatMap((a) => a.details ?? []).filter(keep).map(ringD)].filter(Boolean).join(' ')
  if (towerD)
    out.push(`<path data-towers="1" d="${towerD}" fill="${theme.building.fill}" stroke="${theme.building.stroke}" stroke-width="0.5" vector-effect="non-scaling-stroke"/>`)
  if (detailD)
    out.push(`<path data-details="1" d="${detailD}" fill="none" stroke="${theme.building.stroke}" stroke-width="0.5" vector-effect="non-scaling-stroke"/>`)

  if (greenery) renderFurniture(model, theme, out, keep)
  if (greenery) for (const t of streetTreePaths(model, keep)) out.push(`<path data-street-trees="${t.id}" d="${t.d}" stroke="${theme.furniture.treeDot}" stroke-width="3" stroke-linecap="round"/>`)

  renderLandmarks(model, theme, out, interactive)

  // streets → arterials → ramps; the highway itself is drawn per level by
  // renderHighway once it has segments
  const hasLevels = model.roads.some((r) => r.class === 'highway' && r.segments?.length)
  const rank = (c: string) => (c === 'ramp' ? 2 : c === 'street' ? 0 : 1)
  const ordered = model.roads.map((r, i) => [r, i] as const).sort((a, b) => (rank(a[0].class) - rank(b[0].class)) || a[1] - b[1])
  // interactive: streets and ramps (each one shared style) batch into a path
  const batch: Record<'street' | 'ramp', string[]> = { street: [], ramp: [] }
  const flush = (c: 'street' | 'ramp') => {
    if (!batch[c].length) return
    const w = c === 'street' ? ' data-streets="1"' : ' data-ramps="1"'
    const width = ordered.find(([r]) => r.class === c)![0].width
    out.push(
      `<path${w} data-count="${batch[c].length}" d="${batch[c].join(' ')}" fill="none" stroke="${theme.road[c]}" stroke-width="${width}"/>`,
    )
    batch[c] = []
  }
  // one translucent path per class: overlapping round caps composite once, no blotches
  const halo: Array<{ col: string; w: number | string; d: string }> = []
  let haloAt = 0
  for (const [road] of ordered) {
    // bridge decks are drawn in their own pass below (deck + shadow) — the
    // road-class color never renders for a bridge span, or it'd double-draw
    if (road.bridge) continue
    if (hasLevels && road.class === 'highway') continue
    const pts = road.points.map((p) => `${n(p.x)},${n(p.y)}`).join(' ')
    if (interactive && (road.class === 'street' || road.class === 'ramp')) {
      batch[road.class].push(`M${road.points.map((p) => `${n(p.x)},${n(p.y)}`).join('L')}`)
      continue
    }
    flush('street')
    const glows = road.class !== 'street' && road.class !== 'ramp'
    const glow = glows ? glowAttr : ''
    const cls = road.class === 'ramp' ? ' data-class="ramp"' : ''
    const col = theme.road[road.class]
    if (interactive && theme.glow && glows) {
      if (!halo.length) haloAt = out.length
      halo.push({ col, w: n(road.width * 2.2), d: `M${pts.replace(/ /g, 'L')}` })
    }
    out.push(
      `<polyline${cls} points="${pts}" fill="none" stroke="${col}" stroke-width="${road.width}"${glow}/>`,
    )
  }
  flush('street')
  flush('ramp')
  if (halo.length)
    out.splice(haloAt, 0, `<path data-halo="arterial" d="${halo.map((h) => h.d).join(' ')}" fill="none" stroke="${halo[0].col}" stroke-width="${halo[0].w}" stroke-opacity="0.35" stroke-linecap="round" stroke-linejoin="round"/>`)
  renderHighway(model, theme, out, glowAttr, interactive && theme.glow)

  // Bridge decks above roads
  for (const road of model.roads) {
    if (!road.bridge) continue
    const pts = road.points.map((p) => `${n(p.x)},${n(p.y)}`).join(' ')
    // Deck (square caps)
    out.push(
      `<polyline data-bridge="" points="${pts}" fill="none" stroke="${theme.bridge.deck}" stroke-width="${road.width}" stroke-linecap="square"/>`,
    )
  }

  // footbridges and underpasses cross a road, so they lie above the roads
  if (greenery) renderFurniture(model, theme, out, keep, true)

  // Pier decks, above water, below labels
  for (const pier of model.piers) {
    const [a, b] = pier.points
    out.push(
      `<line data-id="${pier.id}" x1="${n(a.x)}" y1="${n(a.y)}" x2="${n(b.x)}" y2="${n(b.y)}" stroke="${theme.bridge.deck}" stroke-width="${n(pier.width)}"/>`,
    )
  }

  renderJunctionMarkers(model, out)

  const placedLabels: Box[] = []

  for (const d of model.districts) {
    // a landmark district's label is replaced by the landmark name below
    if (d.flags.arcology || d.flags.megablock || d.offMap) continue
    const cx = d.labelAt.x
    const cy = d.labelAt.y
    // district labels always render — they anchor the map — but still
    // occupy space so later poi labels avoid them
    const raw = textBox(cx, cy, d.name, fontD, 'middle')
    const { dx, dy } = clampShift(raw, S)
    placedLabels.push({ ...raw, x: raw.x + dx, y: raw.y + dy })
    out.push(
      `<text x="${n(cx + dx)}" y="${n(cy + dy)}" fill="${theme.districtLabel}" font-size="${n(fontD)}" text-anchor="middle" opacity="0.85">${esc(d.name)}</text>`,
    )
  }

  // landmark names at their centres, always shown, one size up; registered
  // before the poi contest so poi labels avoid them
  for (const l of [...model.arcologies, ...model.megablocks]) {
    const fs = fontD * 1.25
    const raw = textBox(l.center.x, l.center.y, l.name, fs, 'middle')
    const { dx, dy } = clampShift(raw, S)
    placedLabels.push({ ...raw, x: raw.x + dx, y: raw.y + dy })
    out.push(
      `<text data-landmark-label="" x="${n(l.center.x + dx)}" y="${n(l.center.y + dy)}" fill="${theme.districtLabel}" font-size="${n(fs)}" text-anchor="middle" opacity="0.85">${esc(l.name)}</text>`,
    )
  }

  renderWaterLabels(model, theme, fontP, placedLabels, out)

  // markers first (all pois, model order, hover tooltip carries the name even
  // when the visible label loses the placement contest)
  const markerR = (S * 0.004) / labelZoom
  for (const p of model.pois) {
    out.push(
      `<circle data-id="${p.id}" cx="${n(p.at.x)}" cy="${n(p.at.y)}" r="${n(markerR)}" fill="${theme.poi.marker}"><title>${esc(p.name)}</title></circle>`,
    )
  }

  // labels by importance: when space runs out, the corp HQ wins over the bar
  const byRank = [...model.pois].sort(
    (a, b) => (POI_RANK[a.type] ?? 5) - (POI_RANK[b.type] ?? 5),
  )
  const off = (S * 0.006) / labelZoom
  for (const p of byRank) {
    // landmark label already prints this name at the same spot
    if (p.type === 'arcology' || p.type === 'megablock') continue
    const candidates: Array<{ x: number; y: number; anchor: Anchor }> = [
      { x: p.at.x + off, y: p.at.y - markerR, anchor: 'start' },
      { x: p.at.x - off, y: p.at.y - markerR, anchor: 'end' },
      { x: p.at.x, y: p.at.y - off * 1.5, anchor: 'middle' },
      { x: p.at.x, y: p.at.y + off * 1.5 + fontP, anchor: 'middle' },
    ]
    for (const c of candidates) {
      const raw = textBox(c.x, c.y, p.name, fontP, c.anchor)
      const { dx, dy } = clampShift(raw, S)
      const box = { ...raw, x: raw.x + dx, y: raw.y + dy }
      if (placedLabels.some((b) => intersects(box, b))) continue
      placedLabels.push(box)
      const anchorAttr = c.anchor === 'start' ? '' : ` text-anchor="${c.anchor}"`
      out.push(
        `<text x="${n(c.x + dx)}" y="${n(c.y + dy)}" fill="${theme.poi.label}" font-size="${n(fontP)}"${anchorAttr}>${esc(p.name)}</text>`,
      )
      break
    }
  }

  // the interactive map shows a live overlay (MapView) instead; exports keep the drawn bar
  if (!interactive) {
    const barM = model.meta.params.size < 5 ? 500 : 1000
    const barLabel = barM === 500 ? '500 m' : '1 km'
    const bx = S * 0.03
    const by = S * 0.97
    out.push(
      `<line x1="${n(bx)}" y1="${n(by)}" x2="${n(bx + barM)}" y2="${n(by)}" stroke="${theme.scaleBar}" stroke-width="${n(S * 0.003)}"/>`,
      `<text x="${n(bx)}" y="${n(by - S * 0.008)}" fill="${theme.scaleBar}" font-size="${n(fontP)}">${barLabel}</text>`,
    )
  }

  out.push('</g></svg>')
  return out.join('')
}
