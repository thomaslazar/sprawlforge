# Water rebuild — design

Date 2026-12-09 · branch `feat/water-rebuild` · replaces terrain v2's water
(`docs/specs/2026-08-04-terrain-v2-design.md`, water parts) ·
`GENERATOR_VERSION` 18 → 19.

## 1. Why

Water today looks unnatural, and a measured audit (2026-12-09, seeds 1..40)
shows why. The causes are structural; no tuning fixes them:

- **There is no metroplex water.** Each sector seeds a private virtual metro
  (`hashSeed(seed, 'metro-ctx')`) and gets one window into it. Two
  neighbouring sectors agree on wet/dry along their shared edge at chance
  level (0.58).
- **The river is traced for the window.** It steers through a point at the
  window centre, so the same metro gives a course that moves a median 333 m
  between a 2 km and a 4 km window, and 10 of 40 inland rivers make a
  hairpin of 120° or more.
- **Every water body is a primitive plus noise.** The coast is a tilted
  plane (fractal dimension 1.016), the bay is a circle of radius 1 800 m in
  endless land (circle-fit residual 1.1 % of the radius), lakes are two
  radial dips at the metro centre (star-shaped every time, exactly two per
  map), and the river is a polyline carved into a height field. There are no
  catchments, confluences or lake outlets.
- **The output is a raster contour per window** (31 m cells at 4 km). The
  drawn river is 2.3 to 5 times its nominal width, and downstream code
  guesses what kind of water a polygon is.

The user's goals:

1. Rivers, coast, bays, lakes and ponds look natural.
2. One or more rivers run coherently through the whole metroplex, across
   many sectors.
3. Lakes and ponds are never round blobs and never ellipses.
4. Bays are never round bites that read as a lake.
5. Scorched earth: the water pipeline is ripped out and rebuilt, not layered
   on or tweaked.

## 2. Goals and non-goals

**Goals (v1 of the rebuild)**

- G1. One vector **hydrography** per metro seed: coastline, river network
  with tributaries and confluences, lakes on that network, estuaries, and
  islands. It is a pure function of the metro seed and the metro water
  parameters.
- G2. A sector, and later a battlemap, **clips** its water from the
  hydrography. Two rectangles that share an edge agree exactly on that edge.
- G3. Every shape passes the metric thresholds in section 10 over 20 metro
  seeds. "Natural" becomes a number that fails CI.
- G4. Variety comes from 4 to 6 distinct **programmes** per element
  (section 9). Random jitter on one recipe does not count as variety.
- G5. Downstream stages (streets, bridges, promenade, zoning, piers,
  landmarks, render) read typed water (body kind, shore type, reach width
  per station) instead of guessing it.
- G6. Waterfronts are **mostly built** by default (user, 2026-12-09):
  60–70 % of the shoreline inside the city is quay, dock basin or channelled
  river. The share follows the district character to a degree (section 8.3).
- G7. The standalone sector tool keeps its tags. `inland`, `coastal`, `bay`,
  `river`, `lakes` and `islands` stay; they now tell a **window search**
  what the frame must contain (user, 2026-12-09: keep `bay`).

**Non-goals (listed in `docs/ROADMAP.md`)**

- The metroplex generator, its UI and the URL parameters that link a sector
  to a metro position. This spec defines the API they will call
  (`sectorWater`).
- The battlemap generator. This spec defines its water API and tests it.
- Deltas with distributaries, tidal states, flow animation, and elevation
  shading on the map.
- Buildable islets with causeways, ships and harbour props, and maritime
  building content on shore blocks. Those are existing ROADMAP entries and
  will read the new shore types.
- Wetlands as a zone or district type. Marsh exists only as a shore type.

## 3. Architecture

```
metro seed + MetroWaterParams
   │
   ▼
buildHydrography()                src/gen/hydro/, memoised per (seed, params)
   1 elevation        128 × 128 cells of 250 m over the 32 km metro
   2 sea mask         coast shape class (section 9.1) applied to the elevation
   3 drainage         priority-flood fill → D8 flow directions → accumulation
   4 network          stream tree where catchment ≥ 4 km²; Strahler order,
                      catchment per reach; metro-edge inflows
   5 lakes            filled depressions on the tree; inlet and outlet
                      reaches by construction; lake programmes (9.3)
   6 reaches          meandered centreline + width per station (9.2)
   7 coast            vector coastline from the 250 m sea contour, refined
                      by arc-length displacement; typed stretches
   8 bodies           sea, estuary, river, lake, canal, basin polygons,
                      built lazily per id at a requested detail
   │
   ├─► sectorWater(hydro, rect, pad)        → Terrain (window-local)
   └─► waterIn(hydro, rect, detailM)        → battlemap water (finer detail)
```

The elevation is only a substrate for drainage and coast placement. It is
never contoured into water and never rendered.

### 3.1 Data types (`src/gen/hydro/types.ts`)

All coordinates are metro metres, origin at the metro's top-left corner.

```ts
interface MetroWaterParams {
  sea: boolean                  // the metro has open sea along one side
  inflows: 0 | 1 | 2 | 3        // through-rivers entering from the metro edge
  lakeBias: number              // 0..1, share of depressions kept as lakes
  islandBias: number            // 0..1, offshore island density
}

interface Hydrography {
  metroSeed: number
  params: MetroWaterParams
  coastClass: CoastClass        // 'none' when !sea
  nodes: HydroNode[]
  reaches: Reach[]
  lakes: Lake[]
  coast: CoastStretch[]
  islands: Island[]
  character: CharacterField     // section 8.3
}

type CoastClass = 'none' | 'shelf' | 'bight' | 'headland' | 'estuary' | 'sound'

interface HydroNode {
  id: string                    // 'N' + coarse cell index
  at: Pt
  kind: 'source' | 'confluence' | 'lakeIn' | 'lakeOut' | 'mouth' | 'metroEdge'
}

interface Reach {
  id: string                    // 'R' + the last cell before its downstream node (unique: dir is single-valued)
  from: string; to: string      // node ids
  order: number                 // Strahler
  catchmentKm2: number
  programme: ReachProgramme     // section 9.2
  centre: Pt[]                  // meandered, ~ W/4 spacing, capped at 10 m
  widthM: number[]              // per centre vertex
  bank: ShoreType               // section 8.3
  asLine: boolean               // true when max width < 8 m: drawn as a stroke
}

interface Lake {
  id: string                    // 'L' + cell index of its spill point
  programme: LakeProgramme      // section 9.3
  ring: Pt[]                    // coarse outline, refined on demand
  islandIds: string[]
  inlets: string[]; outlet: string | null   // reach ids
}

interface CoastStretch {
  id: string                    // 'C' + index along the coast
  line: Pt[]                    // coarse polyline, refined on demand
  type: ShoreType
}

interface Island { id: string; ring: Pt[]; in: string }    // in: body id

type ShoreType = 'beach' | 'rock' | 'cliff' | 'marsh' | 'quay' | 'basin'

interface WaterBody {
  id: string                    // reach, lake or coast-derived id
  kind: 'sea' | 'estuary' | 'river' | 'lake' | 'canal' | 'basin'
  poly: Polygon                 // at the requested detail
  name: string                  // hash(metroSeed, id) via src/gen/names/
}
```

`Terrain` (`src/gen/types.ts`) keeps `water` and `land`, so `inWater`, lot
clipping and land-area code keep working. It gains window-local fields and
loses `riverSlice`:

```ts
interface Terrain {
  landform: Landform; river: boolean; lakes: boolean; islands: boolean
  metroSeed: number
  water: MultiPolygon; land: MultiPolygon        // unchanged contract
  bodies: WaterBody[]                            // clipped, kind-typed
  reaches: ReachSlice[]                          // clipped centre + width per station
  shores: ShoreSlice[]                           // clipped shore lines with type
  streams: ReachSlice[]                          // asLine reaches
}
```

### 3.2 Seeding and stable ids

- One rng stream per concern, all from the metro seed:
  `hashSeed(metroSeed, 'hydro-elev')`, `'hydro-coast'`, `'hydro-inflow'`,
  and per feature `hashSeed(metroSeed, 'reach', id)`,
  `hashSeed(metroSeed, 'lake', id)`, `hashSeed(metroSeed, 'coast', id)`.
- Ids come from coarse-grid cell indices of the drainage (downstream node
  for a reach: the last cell before it, so reaches joining at a confluence
  differ; spill cell for a lake, index along the coast for a stretch).
  They never depend on which rectangle asks. Body ids derive from them: an
  estuary reach's funnel is the body `R<x>e` (its upstream part keeps `R<x>`),
  a harbour basin is `<stretch id>b` (e.g. `C12b`), the sea is `sea`. A body
  that a higher-priority body cuts into pieces is returned as several entries
  with the same id.
- **Detail is a function of arc length, never of the window.** A curve is a
  coarse metro polyline plus a deterministic displacement keyed on
  `(feature id, segment index, level)`. Level k halves the segment length,
  so level 6 on a 250 m coast segment gives about 4 m. A sector asks for the
  levels down to 10 m and a battlemap continues to 1 m. Coarser levels never
  change when finer ones are added.
- All trig goes through the portable `src/gen/math.ts`, so node and Chromium
  roll identical water (the v15 rule).

### 3.3 Sector: `sectorWater(hydro, rect, pad)`

`rect` is the sector window in metro metres, grown by `pad` (the existing
200 m `OVERSCAN`).

1. Select the features whose bounding box meets the grown rectangle.
2. Build their polygons at sector detail (10 m), memoised per id.
3. Make them disjoint by priority: sea > estuary > basin > lake > canal >
   river. Each body is differenced against higher-priority bodies it
   touches.
4. Clip each body to the rectangle with `clip.intersection`
   (`src/gen/clip.ts`). `water` is the union of the clipped bodies and
   `land` is the rectangle minus `water`.
5. Shift to window-local coordinates. `cropToWindow`
   (`src/gen/sector/overscan.ts`) shifts and crops `bodies`, `reaches`,
   `shores` and `streams` along with everything else.

Two sectors clip the same metro polygons, so their crossings on a shared
edge come from the same segments and agree to the clipper's snap. Test T1
holds this to 1 mm.

### 3.4 Battlemap: `waterIn(hydro, rect, detailM)`

`waterIn` does the same as `sectorWater` at a finer detail (default 1 m).
Its shoreline stays within the summed amplitude of the extra levels of the
sector's shoreline: at most 3 m (test T2b). The battlemap generator is not
built yet; the API and its test ship now so the contract is fixed.

### 3.5 Standalone sector tool: the window search

A standalone sector keeps a virtual metro. Instead of bending water to a
window, it finds a window that fits the tags.

1. `resolveTerrain(params)` rolls the tags as today (`landform`, `river`,
   `lakes`, `islands`; the auto roll keeps its weights).
2. The tags set `MetroWaterParams`:
   - `sea` = `coastal` or `bay`;
   - `inflows` = 1..3 with `river`, else 0;
   - `lakeBias` = 0.7 with `lakes`, else 0.15;
   - `islandBias` = 0.6 with `islands`, else 0.1.
3. Build the hydrography of `hashSeed(seed, 'metro-ctx', k)` for k = 0.
4. Scan candidate windows of the sector size over the metro: positions on a
   grid of half the window size, visited in a seeded permutation
   (`hashSeed(seed, 'window', k)`). The first window that satisfies every
   constraint wins.
5. If no window fits, try k = 1, 2, 3. After that, drop constraints in a
   fixed order (islands, then lakes, then bay shape) and rescan k = 0. The
   generator never fails. Test T23 requires all constraints met for ≥ 99 %
   of 500 seeds per tag combination.

Constraints, each a function of the clipped water:

| Tag | Window must |
|---|---|
| `coastal` | have sea or estuary covering 15–45 % of the area, with the coastline crossing the window |
| `bay` | contain a cove or estuary whose mouth width / largest inland extent is 0.25–0.8, open to the sea through the frame or visibly connected inside it; water 15–50 % |
| `inland` | contain no sea or estuary |
| `river` | be crossed by a reach of order ≥ 2 through its middle third |
| no `river` | contain no polygon reach; streams drawn as lines are allowed |
| `lakes` | contain a lake ≥ 2 ha |
| no `lakes` | contain no lake ≥ 2 ha |
| `islands` | contain an island ≥ 0.5 ha (offshore, in a lake, or a river bar) |

A sector that belongs to a real metroplex skips the search and uses its
district's rectangle. That parameter lands with the metroplex generator.

## 4. Coast

- **Shape class per metro** (section 9.1), applied as a low-frequency sea
  mask added to the elevation before drainage. Drainage then routes rivers
  to where the sea actually is.
- **Vector coastline**: trace the sea contour of the coarse elevation
  (250 m), split it into stretches of 1–3 km, and refine each by
  displacement in arc length (section 3.2). Roughness depends on the shore
  type: cliff and rock H ≈ 0.75 (rough), beach H ≈ 0.9 with low amplitude
  (smooth arcs), marsh fine and low.
- **Headlands on high ground, coves at stream mouths**: displacement
  amplitude follows the elevation just inland, so high ground gives rough,
  rocky stretches and low ground gives smooth beaches.
- **Rias**: sea level is raised slightly into coarse valleys near the coast,
  so side valleys flood into branching inlets. They need no special
  geometry.
- **Estuaries**: where a reach of order ≥ 3 meets the sea, it widens toward
  the mouth as `W(x) = W0 · e^(x/L)` with L = 1–3 km and a funnel ratio of
  3–8. The river thalweg continues inside.
- **Built waterfront** (section 8.3) overrides the type on stretches the
  character field marks as urban: quays, dock basins cut 80–400 m into the
  land on a rectilinear module aligned to the coast's mean direction,
  breakwaters and reclaimed straight edges. These are metro-level geometry,
  so neighbours agree on them.
- **Islands** come from the same elevation (components above sea level
  beyond the coast) plus seeded rock chains off headlands. Sizes follow a
  power law; shapes use the coast displacement.

The radial bay is deleted. A bay is what the window search finds: a ria
cove, an estuary funnel, a bight, a harbour basin, or a lagoon behind a
spit (section 9.4).

## 5. Rivers

- **Network**: the stream tree from flow accumulation, kept where the
  catchment is ≥ 4 km². With `inflows` > 0, 1–3 metro-edge cells receive an
  upstream catchment of 200–2 000 km², so the trunk river is already wide
  where it enters and crosses many sectors.
- **Width from catchment**: `W = k · A^0.4` (A in km²), with k set so a
  5 km² brook is 6 m and a 1 000 km² trunk is about 50 m (before confluence widening). The exponent is
  taken from measured bankfull curves (see section 11). Below a confluence
  the width steps up to `sqrt(W1² + W2²)` × 1.05. Width never drops
  downstream by more than 30 %, except into a canal programme.
- **Meanders in arc length**: a sine-generated curve
  `θ(s) = ω · sin(2πs / λ) + n(s)` integrated along the valley line between
  the reach's nodes, with both endpoints pinned. λ = 10–13 · W sets the
  wavelength, and ω comes from the programme's sinuosity target
  (ω ≈ 1.3 rad gives about 1.25, 2.2 rad about 2.0). `n(s)` is
  low-amplitude noise keyed on arc length.
- **Bend tightness**: the curvature radius stays ≥ 1.5 · W at every station,
  with a target median of 2–3 · W.
- **Cut-offs**: where two stations more than 6 · W apart along the river
  come within 1.5 · W, the loop is cut, and the abandoned bend becomes an
  oxbow lake.
- **Banks**: the channel polygon is the centreline offset by half the
  per-station width, built as the union of segment quads with round joins
  (clipper2). Bends are wider at the apex (× 1.2–1.5) and narrower at
  crossovers (× 0.8). Point bars appear as land slivers on inner banks where
  W ≥ 60 m.
- **Confluences**: a tributary joins at 30–70° pointing downstream, trimmed
  to a tangent arc into the main bank.
- **Small streams** (W < 8 m) stay lines with a width. They are drawn as
  strokes and culverted under streets. They give parks and street bends a
  reason without cutting blocks into slivers.

## 6. Lakes and ponds

- **Lakes sit on the network**: a filled depression whose spill level
  contour (refined like the shore, at lower roughness) is the shoreline,
  with inlet and outlet reaches by construction. Arms run up each inlet
  valley. Cells of the basin above spill level become islands or
  peninsulas.
- **Count and size** come from the drainage and `lakeBias`, capped at 0–4
  per window, with areas log-uniform from 0.5 to 60 ha.
- **Programmes per lake** (section 9.3). Ellipses and any r(θ) blob are
  banned by construction and by test T12.
- **Park ponds** (`src/gen/lots/parks.ts`, lot level): the chained-lobe idea
  stays but is tuned to read.
  - 3–6 lobes, each 0.15–0.35 as wide as it is long.
  - Overlap 25–40 % (not 70 %), turning angles of 40–110°, and one Chaikin
    pass.
  - The `formal` programme gets no smoothing: a rectilinear basin with right
    angles.
  - This change is independent of the hydrography and is tested with
    `replay()`.

## 7. What gets deleted

- `src/gen/terrain/field.ts`:
  - the landform gradients (coast plane, bay disc);
  - the lake dips and `basinFalloff`;
  - `applyIslands` and its moat;
  - `sectorWindow`.

  `METRO_SIZE` moves to `src/gen/hydro/`. `noise.ts` stays and moves to
  `src/gen/noise.ts`.
- `src/gen/terrain/rivers.ts`: `traceRiver`, the carve,
  `widthMultiplier` and `makeTerrainField`. `distToPolyline` and
  `nearestOnPolyline` move to `src/gen/geometry.ts`, since 6 non-terrain
  files import them.
- `src/gen/terrain/contour.ts` (marching squares for water).
- `src/gen/terrain/index.ts`: the body of `sampleTerrain`. `resolveTerrain`
  stays as the tag roll and moves to `src/gen/hydro/tags.ts`. The
  `src/gen/terrain/` directory is removed.
- The heuristics that guess water kind:
  - `RIVER_SLACK`, `isLakeShore` and `isRiverCrossing` in
    `src/gen/sector/bridges.ts`;
  - `seaEdges` in `src/gen/streets/promenade.ts`;
  - `streetWaterAnchor` in `src/gen/sector/streets.ts`, as far as it infers
    the kind.
- `RiverSlice` and `Terrain.riverSlice`, with all their readers (23 files
  including tests on 2026-12-09).
- The tests that pin the primitives: `field.test.ts`, `rivers.test.ts`,
  `contour.test.ts`, most of `index.test.ts`, and the water floors in
  `smoke.test.ts`. Section 10 replaces them.
- The decorative river polyline in `src/render/svg.ts`.

## 8. Downstream changes

### 8.1 Generator stages

| Consumer | Change |
|---|---|
| `src/gen/sector/generate.ts` (`lotStageInputs`) | `sampleTerrain(...)` → `sectorWater(hydrographyFor(params), window, OVERSCAN)`; `hydrographyFor` runs the window search for standalone sectors and is memoised |
| `src/gen/sector/overscan.ts` | shift and crop `bodies`, `reaches`, `shores`, `streams` |
| `src/gen/streets/field.ts` | shore tangents from `reaches[].centre` and `shores[].line`; influence radius scales with width (trunk 300 m, brook 60 m) instead of one `RIVER_REACH` |
| `src/gen/streets/trace.ts` | crossing band from the reach's width at that station; crossing seeds per reach (8.2) replace `riverCrossingSeeds` and the scalar band |
| `src/gen/streets/highway.ts` | deck limit from the station width; crossing chosen at a narrow |
| `src/gen/sector/bridges.ts` | `body.kind` lookups replace the shore guesses; `joinRiverStubs` pairs stubs across a reach by station |
| `src/gen/streets/promenade.ts` | promenades on `quay` and `beach` stretches of the sea, lakes and rivers; none on `marsh` or `cliff`; the `inland` early return goes |
| `src/gen/sector/zoning.ts` (`isShore`) | returns body kind and shore type: docks only on sea or estuary `quay`/`basin`; lakeshore biased to park, residential and corp; marsh stays open ground; land inside tight meanders biased to green |
| `src/gen/sector/piers.ts` | piers on `quay` and `basin` stretches and estuary banks; none on `marsh` or `cliff` |
| `src/gen/landmarks/place.ts` | the shore slot reads body kind and shore type |
| lots (`graph.ts`, `bridges.ts` `landM2`/`inWater`) | unchanged contract (`terrain.water`/`land`) |
| `src/app/tags.ts`, `src/gen/types.ts` | `bay` stops being a field primitive; the tags feed the window search (3.5); no URL change |
| `src/gen/lots/fixtures.ts`, `src/test/sector.mjs` | new `Terrain` fields; REF maps re-pinned |

### 8.2 Bridges and crossings

- Candidate crossing stations per reach sit at local width minima on the
  straight runs between bends, with the deck perpendicular to the
  centreline.
- Spacing goes by order: trunk every 600–1 200 m, tributary every
  200–400 m.
- No bridge within 2 · W of a confluence, and none seaward of the point
  where an estuary exceeds the deck limit.
- Small streams never need a bridge; streets cross them on culverts.

### 8.3 Built waterfront and the character field

- `CharacterField` is a metro-level field from the metro seed:
  - a low-frequency noise in [0, 1] (0 green, 0.5 residential, 1 corp or
    industrial);
  - plus a rise toward the metro core and toward estuaries.
- It stands in for districts until the metroplex generator exists, which
  will zone from the same field.
- Shore type per stretch, coast and river alike:
  - With `c` the field value, a stretch is built (quay, or basin where the
    coast allows) with probability `0.25 + 0.7 · c`. Across the city this
    gives 60–70 %.
  - Natural types come from slope and exposure: beach on low, exposed
    ground; rock or cliff on high ground; marsh on low, sheltered ground.
- Rivers channel the same way: a reach slice is canalised (quay banks,
  straightened to chords, a weir or lock where it meets a natural slice)
  with the same probability. Small streams never are.
- The sector zoning bias for shore districts reads the field at the
  district centroid, so district and waterfront agree. This is how the
  waterfront "follows the district to a degree" (G6).

### 8.4 Render (`src/render/svg.ts`, `src/render/canvas.ts`, `theme.ts`)

- **Per-kind fill**: sea, estuary, river, lake, canal and basin each get a
  fill from the theme. Every theme gains `waterRiver` and `waterLake`
  tokens; canal and basin reuse river.
- **Depth bands at fixed distances from the shore**: 2–3 inset bands at
  25 m, 80 m and 250 m, each skipped where the body is narrower. This
  replaces the `S · 0.02` band, so scale reads the same at every map size.
- **Bank styling by shore type**:
  - quay and basin: a crisp dark line;
  - beach: a pale strip on the land side;
  - marsh: stipple;
  - cliff: tick marks;
  - rock: a broken line.

  This replaces the single blurred glow.
- **Streams**: a stroke of their width, interrupted under streets.
- **Water labels**:
  - River names follow the centreline, repeated about every 2 km.
  - Lake and bay names sit at the pole of inaccessibility.
  - Names come from `src/gen/names/` keyed on the body id, so one river
    keeps its name across every sector. Flavour packs gain river, lake and
    bay name tables.
- The decorative river polyline is deleted.

### 8.5 Tools

- `temp/water-audit/lib.mts` (shape, divider, resample and shoreline-run
  metrics) becomes `src/gen/hydro/metrics.ts`, which the tests use.
- `temp/water-audit/render.mts` (contact sheets and whole-metro views)
  becomes `tools/water-sheet/`, run as `npx vite-node tools/water-sheet/sheet.mts`.
- The baseline measurement scripts (`metrics.mts`, `extra.mts`,
  `sector.mts`) become `tools/water-sheet/measure.mts`, so before and after
  can be re-run.
- uicheck gains one scene per water kind:
  - an estuary;
  - a meandering trunk river with a confluence;
  - a lake on a river;
  - a built waterfront with dock basins;
  - a natural coast with beach and cliff stretches.

## 9. Variety programmes

Each element draws one programme per feature from its own rng stream.
Programmes differ in structure (topology, construction, edge character), not
in jittered parameters. Every programme has a test that tells it apart from
the others (T22).

### 9.1 Coast shape class (per metro, when `sea`)

1. **Shelf**: a long, gently curving coast with alternating beach and rock.
2. **Bight**: a large concave bay 8–15 km across, sheltered water, marsh at
   its head.
3. **Headland**: a peninsula or promontory with cliffs, and coves on both
   flanks.
4. **Estuary**: the trunk river reaches the sea through a funnel, with
   spits and marsh at the mouth.
5. **Sound**: a coast screened by a chain of offshore islands, with a calm
   channel behind it.

### 9.2 River reach programme (per reach, from valley slope, order and character)

1. **Lowland meander**: sinuosity 1.4–2.2, cut-offs and oxbows, point bars.
2. **Confined valley**: sinuosity 1.05–1.25, regular bends, no bars.
3. **Braided or barred**: wide (W ≥ 60 m) and low sinuosity, with lens bars
   4–8 · W long and up to 0.6 · W wide, pointed up- and downstream.
4. **Anabranch**: splits around one or two long river islands, then
   rejoins.
5. **Canalised**: chords, fixed width, quay banks, weir or lock at the
   ends (8.3).

### 9.3 Lake programme (per lake)

1. **Valley lake**: elongated along the reach, with arms up the inlet
   valleys.
2. **Reservoir**: a straight dam edge across the valley at the outlet,
   dendritic upstream.
3. **Quarry or gravel pits**: a cluster of 2–5 angular basins from rotated
   rectangles, no smoothing.
4. **Oxbow**: a cut-off bend (5).
5. **Pond chain**: 2–4 small ponds strung along a stream.
6. **Island lake**: a broad basin with islands and peninsulas from cells
   above spill level.

### 9.4 Bay type (what the `bay` window search accepts)

1. **Ria cove**: a flooded side valley with arms.
2. **Estuary funnel**.
3. **Bight interior** (9.1, class 2).
4. **Harbour basin**: built, rectilinear, behind a breakwater.
5. **Lagoon**: behind a spit or barrier, with a narrow inlet.

### 9.5 Shore type (per stretch)

`beach`, `rock`, `cliff`, `marsh` (natural) and `quay`, `basin` (built).
Each has its own displacement character (section 4) and its own rendering
(8.4).

### 9.6 Park pond programme (lot level)

The existing park programmes keep their ponds, with the lobe rules of
section 6. `formal` is rectilinear, and the others use chained lobes. None
is ever elliptical.

## 10. Metric tests and thresholds

Metrics live in `src/gen/hydro/metrics.ts`. Hydrography tests run on the
hydrography alone (milliseconds), so they fit the fast tier without
`sector()`: 20 metro seeds in the fast tier and 100 in the full tier.
Thresholds are starting values; once met, they ratchet. The median is over
seeds, and a "hard" bound holds per feature.

| # | Metric | Today | Threshold |
|---|---|---|---|
| T1 | Seam: wet/dry crossings of two adjacent 4 km rectangles on the shared edge | agreement 0.58 (sibling seeds) | identical: positions within 0.001 m, same body ids |
| T2 | Window independence: a reach clipped by a 2 km and a 6 km rectangle | course moves median 333 m | identical inside the overlap |
| T2b | Battlemap vs sector: `waterIn` 1 m vs `sectorWater` shoreline | n/a | Hausdorff distance ≤ 3 m |
| T3 | Sinuosity, lowland-meander reaches ≥ 2 km (centreline / valley line) | 1.02 with sea, 1.53 inland | median 1.4–2.2; hard ≥ 1.25 |
| T3b | Sinuosity, confined-valley reaches | n/a | 1.05–1.3 |
| T4 | Meander wavelength / local width | ≈ 4.8 inland | median 9–15; hard 6–20 (canalised exempt) |
| T5 | Bend radius / width | 10/40 maps with a ≥ 120° hairpin within 300 m | median 2–3.5; hard ≥ 1.5; 0 reversals ≥ 120° within 5 · W |
| T6 | Self-approach of a centreline (stations > 6 · W apart) | 35 % under 250 m, min 1 m | ≥ 1.5 · W, else cut to an oxbow |
| T7 | Width vs catchment: fit `W = k · A^b` over all reaches | no relation | b in 0.3–0.5; width never drops > 30 % downstream (into canal exempt) |
| T8 | Drawn width vs model width (bank polygon measured across) | 2.3–5.0 × nominal | 0.9–1.1 × `widthM` at every station |
| T9 | Confluences per 10 km of trunk river inside the metro | 0 | median ≥ 1; junction angle 25–80° |
| T10 | Lake shoreline development P / (2√(πA)) by size, natural programmes | 1.16 (max 1.22) at 7–47 ha | 2–10 ha median ≥ 1.35; 10–60 ha median ≥ 1.5; every lake ≥ 1.2 |
| T11 | Lake convexity (area / hull), natural programmes | 0.92 | median ≤ 0.80 |
| T12 | Lake star-shaped fraction | 1.00 for every lake | ≤ 0.9 for at least half the lakes; no lake has a best-fit-ellipse residual < 3 % of its radius |
| T13 | Lake variety over 20 seeds: CV of count per window, CV of largest area | count CV 0, area CV ≈ 0.1 | count CV ≥ 0.5; area CV ≥ 0.8 |
| T14 | Lakes on drainage (outlet reach present; oxbow and quarry exempt) | 5/40 maps fully connected | 100 % |
| T15 | Bay: circle-fit rms residual / radius of the bay shoreline | 0.011 | ≥ 0.08 |
| T16 | Bay: mouth / largest inland extent; sea contact | 0.88–1.49; no sea | 0.25–0.8; body is `sea`/`estuary` connected to the open sea |
| T17 | Bay at metro scale: isoperimetric quotient of any sea or estuary inlet | 0.98 | ≤ 0.6 |
| T18 | Coast divider dimension, rulers 50–800 m, rock and cliff stretches | 1.016 | median 1.10–1.30 |
| T18b | Coast divider dimension, beach stretches | 1.016 | 1.02–1.12 (smooth arcs are natural) |
| T19 | Coast shore length / chord over a 4 km window, built stretches excluded | 1.06 | median ≥ 1.25 |
| T20 | Coast at metro scale: largest offset from the end-to-end chord / chord | 0.02 | ≥ 0.08 (shelf class exempt: ≥ 0.04) |
| T21 | Park pond (`lake` programme): isoperimetric quotient, convexity | 0.70, 0.93 | median ≤ 0.5; median ≤ 0.8 |
| T22 | Sameness guard: over 12 seeds of one tag set, pairwise IoU of the window water masks after aligning centroids; and every programme of section 9 appears in a 100-seed sweep | not measured | median IoU ≤ 0.5; every programme seen ≥ 3 times |
| T23 | Window search success: all tag constraints met, 500 seeds per tag combination (full tier) | n/a | ≥ 99 % |
| T24 | Built share of shoreline inside the city (character > 0.3) over 20 seeds | 0 | median 0.60–0.70 |
| T25 | Determinism and budget | n/a | same seed and params → deep-equal hydrography; build ≤ 150 ms; `sectorWater` ≤ 30 ms (laptop; CI × 2) |

### 10.1 Starting numbers to beat (audit 2026-12-09, seeds 1..40, 4 km)

| Element | Measured today |
|---|---|
| River, inland | sinuosity median 1.53 (min 1.07); 15.1° per 100 m; wavelength 594 m; wavelength / drawn width ≈ 4.8; drawn width 123 m vs nominal 42 m; hairpin ≥ 120° in 10/40; self-approach < 250 m in 35 %, min 1 m; 0 confluences |
| River, coastal | sinuosity 1.02 (max 1.25); wavelength 2 482 m; drawn width 243 m vs nominal 76 m; course 8.5 km |
| River, bay | sinuosity 1.01; drawn width 227 m vs nominal 79 m |
| River window dependence | same metro, 2 km vs 4 km window: course moves median 333 m (max 971 m); same source in 0/40 |
| Lakes | exactly 2 per map; largest 316–387 m equivalent radius; isoperimetric quotient 0.74; shoreline development 1.16; convexity 0.92; star-shaped 1.00; islands 0 %; closed basins without inflow or outflow in 35/40 maps |
| Park ponds | 34 ponds in 5 maps: isoperimetric quotient 0.62–0.81 (median 0.70), shoreline development 1.11–1.27, convexity median 0.93, median radius 13 m |
| Bay | circle radius 1 807 m, residual 1.1 %; arc in frame 128° at 4 km and 238° at 6 km; convexity 1.00; at metro scale isoperimetric quotient 0.97–0.99 with 0 wet samples on the metro border |
| Coast | shore / chord 1.06; fractal dimension 1.016; rms offset from chord 103 m; at metro scale largest offset 0.76 km over 33.8 km; islands 0 |
| Seams | sibling-sector wet/dry agreement 0.58 (chance 0.5) |
| Raster | shore vertex spacing 29.2 m (grid cell 31.25 m) |
| Sectors | bay+river s7 4 km: 42 s, 7 bridges; coastal+river s42 4 km: 22 s, 6 bridges; inland+river+lakes s3 4 km: 30 s, 9 bridges |

The rebuild must not make full sectors slower: the s42 coastal+river 4 km
time stays within +10 %.

## 11. Reference values (checked 2026-12-09)

- **Bend radius / width**: 2–3 for most river bends (Leopold & Wolman 1960;
  Williams 1986, modal 2–3).
- **Meander wavelength / width**: λ ≈ 10.9 · W^1.01 (Leopold & Wolman 1960),
  about 11 at typical widths; Williams gives λ = 7.5 · W^1.12. The
  sine-generated curve gives λ / Rc ≈ 4.7 (Langbein & Leopold 1966).
  Hence T4's 9–15.
- **Sinuosity**: below 1.05 is straight and 1.5 or more is meandering, by
  common convention (Shen et al. 1981; standard references). Hence T3's
  1.4–2.2 for the meander programme and 1.05–1.3 for confined reaches.
- **Coastline fractal dimension**: west coast of Britain 1.25, Australia
  1.13, South Africa 1.02 (Mandelbrot 1967 from Richardson's data); a box
  count of southern Norway gives about 1.52. Smooth coasts are natural too,
  hence T18 for rough stretches and T18b for beaches.
- **Shoreline development**: no survey gives a typical range. A circle is 1;
  oxbows are high and crater lakes near 1; the index rises about 14 % per
  doubling of area (Seekell et al. 2022); lake shoreline fractal dimension
  is about 1.28. The audit's "typically ≥ 1.5" was not supported, so T10 is
  split by size class and leans on convexity (T11) and star-shapedness
  (T12) as the main shape tests.
- **Width vs drainage area**: bankfull width ∝ A^b with b of 0.22–0.38
  across nine US ecoregions (EPA, 1 588 sites) and 0.36–0.5 in France. The
  audit's 0.4–0.6 was too high, so the model uses 0.4 and T7 accepts
  0.3–0.5.

## 12. Generator version and re-pinning

- `GENERATOR_VERSION` goes to 19. Every same-seed map changes.
- The `src/test/sector.mjs` disk cache keys on generator source, so it
  invalidates itself. REF maps are re-generated.
- Stored test values (ratchets, pinned ids and coordinates, the export SVG
  hash, uicheck scene coordinates) are re-pinned in one pass at the end of
  stage 2. Each rising ratchet is reported with its old and new value, and
  significant rises are flagged (standing rule). Pins that only exist to
  test deleted primitives are deleted, not re-pinned.
- uicheck scenes that point at map positions are re-derived with
  `tools/uicheck/probe.mts`, as for v18.

## 13. Order of work

The whole rebuild lands on `feat/water-rebuild` and merges as one unit.
Nothing in `src/gen/terrain/` is patched along the way.

**Stage 0: harness**

- Move the metrics to `src/gen/hydro/metrics.ts` and the tools to
  `tools/water-sheet/`.
- Re-run the baseline on the current code, before anything is deleted, and
  check it against 10.1.

**Stage 1: hydrography core and sector derivation**

1. Types and builder skeleton; elevation, sea mask, priority-flood,
   accumulation and stream tree (one unit).
2. Width from catchment; metro-edge inflows.
3. Meander synthesis, cut-offs and bank polygons.
4. Vector coast with typed stretches, estuaries and rias.
5. Lakes from depressions.
6. `sectorWater`, `waterIn` and the window search.
7. Tests T1–T2b, T3–T20, T23 and T25.
8. Switch `generateSector` over, delete `src/gen/terrain/`, bump to 19.

During stage 1 only, a shim fills the old `riverSlice` from the widest
reach in the window, so downstream keeps running. Stage 2 deletes it.

**Stage 2: downstream reattach**

- Bridges and crossings, field, tracer, highway, promenade, zoning, piers,
  landmarks (8.1–8.3); delete the shim.
- Render (8.4) and the name tables.
- Re-pin (12), new uicheck scenes, uicheck run.

**Stage 3: character and variety**

- All programmes of section 9 and the built waterfront (8.3).
- Islands, spits and braid bars; park ponds (section 6).
- Tests T21, T22 and T24; final uicheck run, then the merge request.

Park ponds (section 6) are independent and may move earlier if convenient.
