# Water Rebuild Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the per-window water pipeline (`src/gen/terrain/`) with one vector hydrography per metro seed that sectors clip their water from.

**Architecture:** `src/gen/hydro/` builds a `Hydrography` from a metro seed: coarse elevation, drainage tree, meandered reaches, lakes, typed coast and islands, all in metro metres. `sectorWater(hydro, rect, pad)` clips it into the existing `Terrain` contract plus typed fields. A window search places standalone sectors. Downstream stages read the typed water, and the old heuristics are deleted.

**Tech Stack:** TypeScript 7 (`npx tsc -b`), vitest, clipper2 via `src/gen/clip.ts`, Playwright uicheck.

**Spec:** `docs/specs/2026-12-09-water-rebuild-design.md`. Read it before any task. Section numbers below (§) refer to it.

## Global Constraints

- Metric only: metres, km², ha. No imperial units anywhere.
- Determinism:
  - No `Math.random` anywhere.
  - Every rng comes from `hashSeed(...)` / `mulberry32` (`src/gen/rng.ts`).
  - Trig goes through `src/gen/math.ts` (`trig.*`), never `Math.sin/cos/atan2/hypot`, so node and Chromium agree.
- Coordinates in `src/gen/hydro/`: metro metres, origin at the metro's top-left corner. `METRO_SIZE = 32000`. Coarse grid: 128 × 128 cells of 250 m.
- Ids: `N<cell>`, `R<cell>`, `L<cell>`, `C<index>`, `I<cell>`, derived from coarse-grid cell indices. They never depend on a query rectangle.
- Detail levels by arc length: a sector asks for detail down to 10 m and a battlemap down to 1 m. Coarser levels never change when finer ones are added.
- Body priority for disjointness: sea > estuary > basin > lake > canal > river.
- `GENERATOR_VERSION` becomes 19 in Task 12, once.
- Tests:
  - Hydrography tests never call `sector()`.
  - Sector-level tests use `src/test/sector.mjs` `sector()` / `replay()`, never `generateSector` (except determinism checks).
  - Seed sweeps are `it.skipIf(!FULL)`.
- Dev loop per task:
  - `npx tsc -b`, then `npx vitest run <the task's files>`.
  - uicheck only in Task 19 and Task 24 (cadence rule).
- Commits follow Conventional Commits, with no Co-Authored-By or "Generated with" lines.
- Scratch files go in `temp/`.

## Review Focus

1. **Rectangle overhanging the metro edge.** A sector window, plus its 200 m overscan, may reach past 0 or 32 000. Water stops at the metro edge, beyond it is land, and nothing throws. Tested in Task 10.
2. **Clip slivers.** Clipping at a rectangle edge can leave water or land pieces under 1 m². They must be dropped before lots see them, and no ring may have fewer than 3 points. Tested in Task 10.
3. **Impossible or tight tag sets.** For example `bay,river,lakes,islands,small`: the window search must terminate deterministically through its fallback and return a window. Tested in Task 11.
4. **A stream line meets a road.** Streams drawn as lines are culverted: no bridge and no deck, and the street stays continuous. Tested in Task 15.
5. **Extreme seeds.** Seeds 0 and 4294967295, and the `auto` landform, roll the same tags as before (`resolveTerrain` keeps its draw order) and build a valid hydrography. Tested in Task 2 and Task 11.

---

### Task 1: Stage 0 harness (metrics module, sheet and measure tools)

**Files:**
- Create: `src/gen/hydro/metrics.ts` (ported from `temp/water-audit/lib.mts`: `shape`, `resample`, `divider`, `hull`, `shoreRuns`, `slope`, `q`; typed on `Pt` from `src/gen/geometry.ts`; uses `trig`)
- Create: `src/gen/hydro/metrics.test.ts`
- Create: `tools/water-sheet/sheet.mts` (from `temp/water-audit/render.mts`), `tools/water-sheet/measure.mts` (merges `metrics.mts`, `extra.mts`, `sector.mts`), `tools/water-sheet/README.md` (commands, run one at a time)

**Interfaces:**
- Produces:
  - `shape(r: Pt[]): { areaM2, perimM, iq, sdi, convexity, star, radialCV }`
  - `divider(l: Pt[], rulerM: number): number`
  - `dividerDimension(l: Pt[], rulers = [50, 100, 200, 400, 800]): number`
  - `resample(l: Pt[], stepM: number): Pt[]`
  - `sinuosity(l: Pt[]): number`
  - `circleFit(l: Pt[]): { r: number; rmsRel: number; arcDeg: number }`
  - `meanderWavelength(l: Pt[], minBendDeg = 15): number`
  - `minBendRadius(l: Pt[]): number`
  - `selfApproach(l: Pt[], minApartM: number): number`
  - `iou(a: MultiPolygon, b: MultiPolygon): number`
- `tools/water-sheet/*` must accept both the old pipeline (stage 0) and `buildHydrography` (from Task 12), selected by flag: `--old` / `--new`.

- [ ] **Step 1:** Write `metrics.test.ts` with known shapes:
  - `shape` of a unit-radius 256-gon: `iq` ≈ 1 ± 0.01, `sdi` ≈ 1 ± 0.01, `convexity` ≈ 1, `star` = 1.
  - A 3 : 1 rectangle: `iq` = π·3/16 ± 0.01.
  - `dividerDimension` of a straight line = 1 ± 0.01.
  - `dividerDimension` of a level-6 Koch curve = 1.26 ± 0.04.
  - `sinuosity` of a half circle = π/2 ± 0.01.
  - `circleFit` of a 120° arc of r = 1 800: `r` 1 800 ± 1, `rmsRel` < 0.001, `arcDeg` 120 ± 1.
  - `meanderWavelength` of `y = 50 sin(2πx/600)` sampled every 5 m over 6 km: 600 ± 60.
- [ ] **Step 2:** Run `npx vitest run src/gen/hydro/metrics.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3:** Port the functions from `temp/water-audit/lib.mts` into `metrics.ts`. Add `circleFit`, `meanderWavelength`, `minBendRadius`, `selfApproach` and `iou` (via `clip.intersection`/`union` areas). Same algorithms as the audit, typed.
- [ ] **Step 4:** Run the test. Expected: PASS.
- [ ] **Step 5:** Copy the tools.
  - Run `npx vite-node tools/water-sheet/measure.mts --old`.
  - Check its aggregates against §10.1, within ±2 %. Save the output as `tools/water-sheet/baseline-v18.txt` (committed: the before numbers).
- [ ] **Step 6:** Commit: `test: water metrics module and sheet tools with the v18 baseline`.

### Task 2: Hydro types, tag roll and elevation

**Files:**
- Create: `src/gen/hydro/types.ts` (all types of §3.1 verbatim, plus `ReachProgramme`, `LakeProgramme`, `CharacterField = (p: Pt) => number`)
- Create: `src/gen/hydro/tags.ts` (moves `resolveTerrain` here unchanged; adds `waterParamsFor(resolved): MetroWaterParams` with the §3.5 values)
- Create: `src/gen/noise.ts` (move `src/gen/terrain/noise.ts` and its test, then update imports)
- Create: `src/gen/hydro/elevation.ts`, `src/gen/hydro/elevation.test.ts`

**Interfaces:**
- Produces:
  - `METRO_SIZE = 32000`, `CELL = 250`, `N = 128` (exported from `types.ts`).
  - `waterParamsFor(r: { landform: Landform; river: boolean; lakes: boolean; islands: boolean }, seed: number): MetroWaterParams`. `inflows` is drawn from 1..3 via `hashSeed(seed, 'inflows')` when `river`.
  - `buildElevation(seed: number, p: MetroWaterParams): { h: Float64Array /* N*N */, coastClass: CoastClass, seaDir: Pt | null }`. Contents:
    - fractal noise;
    - a regional tilt toward the sea side;
    - 1–2 ridge lines;
    - the coast-class sea mask (§9.1) when `p.sea`;
    - `coastClass` drawn uniformly from the five classes via `hashSeed(seed, 'hydro-coast')`, `'none'` when `!p.sea`.

- [ ] **Step 1:** Tests:
  - `resolveTerrain` returns the same result as v18 for seeds 0, 1, 42 and 4294967295 with `landform: 'auto'`. Pin the four results by running the old function before moving it.
  - `buildElevation(1, sea)` is deterministic (deep equal on two calls).
  - With `sea`, cells on the sea side's border are below 0 and the opposite border is above 0.
  - Without `sea`, no border cell is below 0.
  - Over seeds 1..100 every coast class appears at least 10 times.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement. The class masks are low-frequency shapes added to `h`:
  - shelf: a gentle tilt;
  - bight: a concave arc 8–15 km across;
  - headland: a raised lobe into the sea;
  - estuary: a lowered valley toward the trunk;
  - sound: a sea channel behind a raised island chain.
- [ ] **Step 4:** Run. Expected: PASS. `npx tsc -b` is clean.
- [ ] **Step 5:** Commit: `feat: hydro types, tag roll and metro elevation`.

### Task 3: Drainage and stream tree

**Files:**
- Create: `src/gen/hydro/drainage.ts`, `drainage.test.ts`

**Interfaces:**
- Consumes: `buildElevation`.
- Produces: `buildDrainage(seed, p, elev): { filled: Float64Array; dir: Int32Array /* D8 target cell or -1 */; acc: Float64Array /* km² */; depressions: Depression[]; nodes: HydroNode[]; edges: { id: string; from: string; to: string; cells: number[]; order: number; catchmentKm2: number }[] }`. Contents:
  - Priority-flood fill (min-heap on height, seeded from sea cells and metro-border cells).
  - Steepest descent on the filled surface; flat areas are resolved toward the spill.
  - Accumulation in km² (one cell is 0.0625 km²).
  - Inflow cells: `p.inflows` border cells, from `hashSeed(seed, 'hydro-inflow')`, on the side away from the sea, each given a seeded extra catchment of 200–2 000 km².
  - The tree is cut at 4 km².
  - Strahler order.
  - `Depression { spillCell: number; cells: number[]; level: number }` for each filled basin.

- [ ] **Step 1:** Tests over seeds 1..20:
  - Every non-sea cell's flow path ends at sea or the metro border; walking `dir` from any cell terminates in < N·N steps.
  - `acc` is non-decreasing downstream.
  - Each edge's `order` follows Strahler: equal orders meeting give order + 1.
  - With `inflows ≥ 1`, at least one edge has `catchmentKm2 ≥ 200` and touches the border.
  - Confluence nodes: median ≥ 1 per 10 km of the highest-order path (T9, count part).
  - Ids are stable: building with the same seed gives identical ids.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: priority-flood drainage and stream tree`.

### Task 4: Reach width and meander synthesis

**Files:**
- Create: `src/gen/hydro/reach.ts`, `reach.test.ts`

**Interfaces:**
- Consumes: drainage `edges`.
- Produces: `buildReaches(seed, drainage): Reach[]`.
  - Width per §5: `W = k · A^0.4`, with k set so that A = 5 → 6 m and A = 1 000 → ~100 m. Below a confluence, `max(W, sqrt(W1² + W2²) · 1.05)`.
  - Programme picked per §9.2 from valley slope, order and width:
    - lowland meander: slope low, order ≥ 3;
    - confined: slope high;
    - braided: W ≥ 60 m and slope mid;
    - anabranch: order ≥ 4, seeded 1 in 5;
    - canalised: set later by Task 8.
  - Centre: the valley line from the coarse cells, then sine-generated synthesis `θ(s) = ω sin(2πs/λ) + n(s)` with λ = 10–13 · W and ω from the programme's sinuosity target (lowland 1.4–2.2, confined 1.05–1.25, braided 1.0–1.15). Both endpoints are pinned.
  - Spacing: min(W/4, 10 m).
  - Cut-offs when stations more than 6·W apart come within 1.5·W. Each cut is returned as `oxbows: Pt[][]`.
  - `asLine = max(widthM) < 8`.

- [ ] **Step 1:** Tests over seeds 1..20 (the full tier runs 100):
  - T3: lowland reaches ≥ 2 km have median sinuosity 1.4–2.2 and each ≥ 1.25.
  - T3b: confined reaches 1.05–1.3.
  - T4: median `meanderWavelength / median width` 9–15, each 6–20.
  - T5: `minBendRadius / W` median 2–3.5, each ≥ 1.5, and no heading reversal ≥ 120° within 5·W.
  - T6: `selfApproach(centre, 6·W) ≥ 1.5·W`.
  - T7: the fit of log W on log A gives b in 0.3–0.5, and width never drops more than 30 % downstream.
  - Endpoints of every reach equal its nodes' `at`, so adjacent reaches share the exact point.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: reach width from catchment and sine-generated meanders`.

### Task 5: Arc-length detail and bank polygons

**Files:**
- Create: `src/gen/hydro/detail.ts`, `src/gen/hydro/banks.ts`, `detail.test.ts`, `banks.test.ts`

**Interfaces:**
- Produces:
  - `refine(line: Pt[], featureId: string, seed: number, opts: { downToM: number; H: number; ampM: number; closed?: boolean }): Pt[]`. Midpoint displacement per segment; level k uses `hashSeed(seed, featureId, segIndex, k)`. Original vertices are kept.
  - `reachPolygon(r: Reach, detailM: number): Polygon`. Union of segment quads with round joins via `clip.stroke` per run of near-equal width. Bend apex ×1.2–1.5 and crossovers ×0.8 are applied to `widthM` in Task 4, not here. Point bars are land holes on inner banks where W ≥ 60 m.

- [ ] **Step 1:** Tests:
  - `refine` at 10 m equals the 10 m vertices inside `refine` at 1 m (prefix property). Every vertex of the coarse line is present.
  - Max distance between the 10 m and 1 m lines ≤ 3 m (T2b basis).
  - Refining the halves of a line gives the same points as refining the whole (window independence).
  - T8: across the polygon, measured perpendicular at each station, width is 0.9–1.1 × `widthM`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: arc-length detail and reach bank polygons`.

### Task 6: Lakes

**Files:**
- Create: `src/gen/hydro/lakes.ts`, `lakes.test.ts`

**Interfaces:**
- Consumes: `depressions`, `refine`, `buildReaches` (oxbows).
- Produces: `buildLakes(seed, p, drainage, reaches): { lakes: Lake[]; islands: Island[] }`. Contents:
  - Keep `p.lakeBias` of depressions (seeded per `spillCell`), plus every oxbow.
  - Programme per §9.3, picked per lake with `hashSeed(seed, 'lake', id)`:
    - valley: elongated depression;
    - reservoir: a dam chord across the outlet;
    - quarry: 2–5 rotated rectangles, no refine;
    - oxbow;
    - pond chain: 2–4 small rings along the inlet;
    - island lake: cells above spill become `Island`s.
  - The ring is the spill-level contour of the depression cells, refined (H 0.8, amp 0.15 · local radius) except quarry and reservoir dam edges.
  - Areas are capped to log-uniform 0.5–60 ha by trimming the contour level.

- [ ] **Step 1:** Tests over seeds 1..20:
  - T10: natural programmes, 2–10 ha median sdi ≥ 1.35, 10–60 ha median ≥ 1.5, each ≥ 1.2.
  - T11: median convexity ≤ 0.80.
  - T12: star ≤ 0.9 for ≥ half the lakes, and no lake has an ellipse-fit residual < 3 % of its radius.
  - T14: every lake except oxbow and quarry has `outlet !== null`.
  - T13: over 20 window-sized rects (one per seed, via `bodiesIn`), lake count CV ≥ 0.5 and largest-area CV ≥ 0.8.
  - Every programme appears in seeds 1..100 (full tier).
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: lakes on the drainage with six programmes`.

### Task 7: Coast, estuaries, rias and islands

**Files:**
- Create: `src/gen/hydro/coast.ts`, `coast.test.ts`

**Interfaces:**
- Consumes: elevation, drainage, `refine`.
- Produces: `buildCoast(seed, p, elev, drainage, reaches): { coast: CoastStretch[]; islands: Island[]; estuaryReachIds: string[] }`.
  - The sea contour of the filled elevation at 250 m, split into 1–3 km stretches with ids `C<index>` along the line.
  - Natural shore type from slope and exposure (beach, rock, cliff, marsh). Displacement: rock and cliff H 0.75, beach H 0.9 with low amplitude, marsh fine and low; amplitude scaled by the elevation just inland.
  - Rias: sea level raised by a seeded 0–0.04 into coarse valleys within 3 km of the coast.
  - Estuary: for order ≥ 3 reaching the sea, `W(x) = W0 · e^(x/L)` with L 1–3 km and funnel ratio 3–8; the reach kind becomes `estuary` over that stretch.
  - Islands: components above 0 beyond the coast, plus seeded rock chains off headlands. Areas follow a power law; shapes use `refine`.

- [ ] **Step 1:** Tests over seeds 1..20 with `sea`:
  - T18: rock and cliff stretches have median `dividerDimension` 1.10–1.30.
  - T18b: beach stretches 1.02–1.12.
  - T19: over 4 km windows on the coast, median shore length / chord ≥ 1.25, excluding built stretches.
  - T20: metro scale, largest offset from the end-to-end chord / chord ≥ 0.08 (shelf ≥ 0.04).
  - T17: every sea or estuary inlet has isoperimetric quotient ≤ 0.6.
  - The coast is continuous: consecutive stretches share end points exactly.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: vector coast with typed stretches, rias, estuaries and islands`.

### Task 8: Character field and built waterfront

**Files:**
- Create: `src/gen/hydro/character.ts`, `src/gen/hydro/waterfront.ts`, tests for both

**Interfaces:**
- Produces:
  - `characterField(seed: number, coast: CoastStretch[], reaches: Reach[]): CharacterField` per §8.3: low-frequency noise in [0, 1], a rise toward the metro centre and toward estuaries.
  - `applyWaterfront(seed, character, coast, reaches): { coast: CoastStretch[]; reaches: Reach[]; basins: { id: string; ring: Pt[] }[] }`:
    - A stretch is built (quay, or basin where the coast allows) with probability `0.25 + 0.7 · c` at its midpoint.
    - Basins are rectilinear cuts 80–400 m into the land, aligned to the stretch's mean direction.
    - A reach slice becomes `canalised` with the same probability: chords, fixed width, `bank: 'quay'`. `asLine` reaches never are.

- [ ] **Step 1:** Tests:
  - T24: over 20 seeds, the built share of shoreline where c > 0.3 has median 0.60–0.70.
  - Basins never cut through another body.
  - A canalised reach keeps its end nodes.
  - Waterfront output is deterministic.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: character field and built waterfront`.

### Task 9: `buildHydrography` and bodies

**Files:**
- Create: `src/gen/hydro/index.ts`, `src/gen/hydro/bodies.ts`, `index.test.ts`

**Interfaces:**
- Produces:
  - `buildHydrography(metroSeed: number, p: MetroWaterParams): Hydrography`, memoised (LRU of 4 keyed on seed + params).
  - `bodiesIn(h: Hydrography, rect: Rect, detailM: number): WaterBody[]`. Contents:
    - features whose bbox meets `rect`;
    - polygons at `detailM`, memoised per (id, detailM);
    - disjoint by the priority in Global Constraints;
    - names from `src/gen/names/` keyed `hash(metroSeed, id)`.

- [ ] **Step 1:** Tests:
  - T25: deep-equal on rebuild; build ≤ 150 ms (median of 5 runs, × 2 on CI via `process.env.CI`).
  - No two bodies from `bodiesIn` overlap by more than 1 m².
  - The same id gets the same name every time.
  - Bodies on the 32 km metro cover the same water as the union of all features.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: buildHydrography and typed water bodies`.

### Task 10: `sectorWater` and `waterIn`

**Files:**
- Create: `src/gen/hydro/clip.ts`, `clip.test.ts`
- Modify: `src/gen/types.ts`: `Terrain` per §3.1. Add `bodies`, `reaches: ReachSlice[]`, `shores: ShoreSlice[]`, `streams: ReachSlice[]`. Keep `riverSlice` for now, as the shim. Add `ReachSlice { id; kind; centre: Pt[]; widthM: number[]; bank: ShoreType }` and `ShoreSlice { id; bodyId; line: Pt[]; type: ShoreType }`.

**Interfaces:**
- Produces:
  - `sectorWater(h: Hydrography, rect: Rect, pad: number, resolved: ResolvedTerrain): Terrain`. Window-local, origin at the grown rect's corner, same frame as today's `sampleTerrain(..., pad)`. Detail 10 m.
  - `waterIn(h, rect, detailM = 1): Terrain`.
- Pieces under 1 m² are dropped, rings need ≥ 3 points, and land past the metro edge counts as land.

- [ ] **Step 1:** Tests over 20 seeds:
  - T1: two adjacent 4 km rects. Every crossing of the water boundary with the shared edge appears in both, positions within 0.001 m, same body ids.
  - T2: a reach clipped by 2 km and 6 km rects with the same centre is identical inside the 2 km rect.
  - T2b: Hausdorff distance of the `waterIn` 1 m vs `sectorWater` shoreline ≤ 3 m.
  - Review Focus 1: a rect at x = 31 000 with pad 200 does not throw, and `water` stays inside x < 32 000 - x0.
  - Review Focus 2: no ring under 1 m², every ring ≥ 3 points.
  - `water ∪ land` = the rect (area within 1 m²).
  - Budget: `sectorWater` ≤ 30 ms.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: sector and battlemap water clipped from the hydrography`.

### Task 11: Window search

**Files:**
- Create: `src/gen/hydro/window.ts`, `window.test.ts`

**Interfaces:**
- Consumes: `resolveTerrain`, `waterParamsFor`, `buildHydrography`, `bodiesIn`.
- Produces: `hydrographyFor(params: SectorParams): { h: Hydrography; rect: Rect; met: string[] /* constraint names met */ }`.
  - Candidate rects of size `params.size*1000` on a half-size grid inside the metro, visited in the permutation `hashSeed(seed, 'window', k)`.
  - Constraints from the §3.5 table. The bay shape check uses `circleFit` and mouth / extent (T15, T16).
  - Metro seeds `hashSeed(seed, 'metro-ctx', k)` for k = 0..3, then drop constraints in the order islands, lakes, bay shape, and rescan k = 0.
  - Memoised per (seed, tags).

- [ ] **Step 1:** Tests:
  - Deterministic.
  - T23 (full tier): 500 seeds per tag combination (inland, coastal, bay, each ± river ± lakes ± islands, at 4 km) meet all constraints ≥ 99 %.
  - Fast tier: 10 seeds per combination all return.
  - T15 and T16 on `bay` windows: circle residual ≥ 0.08, mouth / extent 0.25–0.8, body connected to sea.
  - Review Focus 3: `bay,river,lakes,islands` at 2 km terminates for seeds 1..20.
  - Review Focus 5: seeds 0 and 4294967295 with `auto` return a window.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: window search places standalone sectors`.

### Task 12: Switch the generator over, delete `src/gen/terrain/`, version 19

**Files:**
- Modify: `src/gen/sector/generate.ts` (`lotStageInputs`: replace `sampleTerrain(params, params.size * 1000, OVERSCAN)` with `sectorWater(h, rect, OVERSCAN, resolved)` from `hydrographyFor`)
- Modify: `src/gen/sector/overscan.ts` (shift and crop `bodies`, `reaches`, `shores`, `streams`)
- Modify: `src/gen/hydro/clip.ts` (fill the shim `riverSlice` from the widest reach in the window: `{ course: centre, width: median widthM }`)
- Move: `distToPolyline`, `nearestOnPolyline` → `src/gen/geometry.ts`; update the 6 importers
- Move: `METRO_SIZE` importers → `src/gen/hydro/types.ts`
- Delete: `src/gen/terrain/` (field, rivers, contour, index and all their tests); the water floors in `smoke.test.ts` move into hydro tests or go
- Modify: `src/gen/types.ts` `GENERATOR_VERSION = 19`; `src/app/tags.ts` imports `resolveTerrain` from `src/gen/hydro/tags.ts`
- Modify: `src/gen/lots/fixtures.ts` (new `Terrain` fields, empty arrays)

- [ ] **Step 1:** `npx tsc -b`. Expected: clean.
- [ ] **Step 2:** `npm test`. Expected: water-independent tests pass. Water-pinned ratchets and ids fail: list them in `temp/repin-v19.txt` and do **not** re-pin yet (Task 18).
- [ ] **Step 3:** Render seed 42 coastal+river 4 km and seed 3 inland+river+lakes 4 km with `temp/render.ts`, and look at them. Rivers meander, lakes are not blobs, and the coast is not a ruler.
- [ ] **Step 4:** Commit: `feat!: sectors take their water from the metroplex hydrography (v19)`.

### Task 13: Street field and tracer read reaches

**Files:**
- Modify: `src/gen/streets/field.ts` (`shoreLines`/`shoreTangent` read `terrain.reaches[].centre` and `terrain.shores[].line`; influence radius `clamp(3·W, 60, 300)` replaces `RIVER_REACH`)
- Modify: `src/gen/streets/trace.ts` (crossing band from the station width; `riverCrossingSeeds` → `crossingSeeds(terrain)` per §8.2: stations at local width minima on straight runs, spacing trunk 600–1 200 m and tributary 200–400 m, none within 2·W of a confluence, none seaward of the deck limit)
- Modify: `src/gen/streets/highway.ts` (deck limit from the station width; crossing at a narrow)
- Test: the existing `field.test.ts`, `trace.test.ts` and `highway.test.ts`, with assertions moved from `riverSlice` to `reaches`

- [ ] **Step 1:** Write new failing tests:
  - `crossingSeeds` on `REF.river`: every seed sits at a station with width ≤ the reach's median, at least 2·W from any confluence, and spacing matches the order.
  - Highway deck length ≤ the deck limit at its crossing station.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npx vitest run src/gen/streets`. Expected: PASS (except ratchets listed for Task 18).
- [ ] **Step 5:** Commit: `feat: streets align to and cross reaches by station width`.

### Task 14: Bridges read body kind

**Files:**
- Modify: `src/gen/sector/bridges.ts`. Delete `RIVER_SLACK`, `isLakeShore` and `isRiverCrossing`; use `bodyAt(terrain, p): WaterBody | null` (new, in `src/gen/hydro/clip.ts`). `joinRiverStubs` pairs stubs across a reach by station.
- Modify: `src/gen/sector/streets.ts` (`streetWaterAnchor` uses `bodyAt`)
- Test: `src/gen/sector/bridges.test.ts`

- [ ] **Step 1:** Tests:
  - A street end on a lake shore is classed lake via `bodyAt`, including a lake cut by the window edge.
  - Stub pairs across a reach join at matching stations (|Δstation| ≤ W).
  - No bridge lands within 2·W of a confluence.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: `refactor: bridges read water body kinds instead of guessing`.

### Task 15: Streams as lines

**Files:**
- Modify: `src/gen/streets/trace.ts` / `graph.ts` (streams never block streets: no crossing seed, no deck), `src/gen/lots/parks.ts` (a stream through a park keeps its line), `src/gen/sector/generate.ts` (pass `terrain.streams` to render)
- Test: `src/gen/streets/trace.test.ts`

- [ ] **Step 1:** Test (Review Focus 4): on a map with a stream crossing a street, the street is continuous, there is no bridge and no deck at the crossing, and the stream id is in `terrain.streams`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: small streams are lines culverted under streets`.

### Task 16: Promenade, zoning, piers, landmarks; delete the shim

**Files:**
- Modify: `src/gen/streets/promenade.ts`. Delete `seaEdges` and the `inland` early return. Promenades follow `quay`/`beach` shores of sea, lake and river, offset 15–40 m; none on `marsh`/`cliff`.
- Modify: `src/gen/sector/zoning.ts`:
  - `isShore` returns `{ kind, type } | null`;
  - docks only on sea/estuary `quay`/`basin`;
  - lakeshore biased to park, residential and corp;
  - marsh left open;
  - tight-meander interiors biased to green;
  - shore districts biased by `character` at the district centroid (the field travels as a sampled value per district in `Terrain`: `characterAt(p)` closure, not serialised).
- Modify: `src/gen/sector/piers.ts` (piers on `quay`/`basin` and estuary banks only)
- Modify: `src/gen/landmarks/place.ts` (shore slot by body kind and shore type)
- Delete: `riverSlice`, `RiverSlice` and the shim; update all 23 referencing files
- Tests: `zoning.test.ts`, `piers.test.ts`, `place.test.ts`, `promenade` cases in `join.test.ts`

- [ ] **Step 1:** Tests:
  - No docks district faces a lake.
  - No pier on a marsh or cliff shore.
  - An inland map with a lake on a quay stretch gets a promenade.
  - `grep -rn riverSlice src` returns nothing (as a test: read the source files and assert).
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS apart from the Task 18 list.
- [ ] **Step 5:** Commit: `feat: promenade, zoning, piers and landmarks read shore types`.

### Task 17: Render water by kind

**Files:**
- Modify: `src/render/theme.ts` (each theme gains `waterRiver`, `waterLake`, `bank: { quay, beach, marsh, cliff, rock }`; print first)
- Modify: `src/render/svg.ts`:
  - per-kind fill;
  - depth bands as insets at 25, 80 and 250 m, skipped where the body is narrower;
  - bank styling per shore type;
  - streams as strokes interrupted under roads;
  - water labels: river names along the centreline every ~2 km, lake and bay names at the pole of inaccessibility;
  - delete the decorative river polyline and the `S · 0.02` band.
- Modify: `src/render/canvas.ts` (same fills for the raster layer)
- Modify: `src/gen/names/packs/*.ts` (river, lake and bay name tables, ≥ 30 each per pack)
- Test: `src/render/svg.test.ts`

- [ ] **Step 1:** Tests:
  - On `REF.river`, each body kind present renders with its own fill token.
  - Band count per body ≤ 3, and a band is absent where the body is narrower than its inset.
  - One river keeps its label text across two adjacent sectors (same metro, two rects).
  - The export hash test is updated in Task 18, not here.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npx vitest run src/render`. Expected: PASS except the hash.
- [ ] **Step 5:** Commit: `feat: draw water by kind with depth bands, banks and names`.

### Task 18: Re-pin v19

**Files:**
- Modify: every test listed in `temp/repin-v19.txt`, `src/test/sector.mjs` REF comments, `src/render/svg.test.ts` hash

- [ ] **Step 1:** Run `npm test`, then push the branch, so the full tier runs on CI (`gh run watch`).
- [ ] **Step 2:** Re-pin each failing ratchet or id with a comment `water rebuild (v19): <old> -> <new>`. Delete pins that only tested deleted primitives. Keep a table of rising ratchets (old, new) for the report and flag significant rises.
- [ ] **Step 3:** `npm test` and CI full tier: green.
- [ ] **Step 4:** Commit: `test: re-pin stored values for the v19 water`.

### Task 19: uicheck water scenes (end of stage 2)

**Files:**
- Modify: `tools/uicheck/check.mjs`:
  - re-derive pinned scenes with `tools/uicheck/probe.mts`, comment `water rebuild (v19): was <old>`;
  - add scenes: estuary, meandering trunk with a confluence, lake on a river, built waterfront with dock basins, natural coast with beach and cliff.

  Each scene asserts the body kinds it shows via `[data-water-kind]` attributes (added to the svg in Task 17 if missing).

- [ ] **Step 1:** Run `tools/uicheck/run.sh`. Expected: `uicheck passed`.
- [ ] **Step 2:** Look at every new screenshot and at the terrain sweep shots.
- [ ] **Step 3:** Commit: `test: uicheck scenes for each water kind`.

### Task 20: River programmes and features (stage 3)

**Files:**
- Modify: `src/gen/hydro/reach.ts`, `banks.ts`:
  - braided lens bars 4–8·W long, ≤ 0.6·W wide, pointed both ends;
  - anabranch split around 1–2 long islands;
  - confluence trim to a tangent arc at 30–70°;
  - point bars;
  - bend apex and crossover width factors.
- Test: `reach.test.ts`, `banks.test.ts`

- [ ] **Step 1:** Tests:
  - T9 angle part: junction angles 25–80°.
  - Bars lie inside the channel and are lens-shaped (both ends tapered: end width < 0.2 × max width).
  - Every §9.2 programme appears ≥ 3 times in seeds 1..100 (full tier).
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: braided, anabranch and confluence geometry`.

### Task 21: Coast and bay programmes and features (stage 3)

**Files:**
- Modify: `src/gen/hydro/coast.ts`:
  - spits and marsh at estuary mouths;
  - lagoon behind a spit;
  - sound island chain;
  - headland cliffs.
- Modify: `window.ts`: the bay types of §9.4 are all accepted.
- Test: `coast.test.ts`, `window.test.ts`

- [ ] **Step 1:** Tests:
  - Every §9.1 class and §9.4 bay type appears ≥ 3 times in 100 seeds (full tier).
  - A lagoon connects to the sea through one inlet narrower than 0.2 × its extent.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: spits, lagoons, sounds and headland coasts`.

### Task 22: Park ponds

**Files:**
- Modify: `src/gen/lots/parks.ts` (`drawLobes`: 3–6 lobes, `wf` 0.15–0.35, overlap 25–40 % instead of `0.3 * len`, turn 40–110°, one Chaikin pass; `formal` programme: rectilinear basin, no smoothing)
- Test: `src/gen/lots/parks.test.ts` (with `replay()`)

- [ ] **Step 1:** Tests:
  - T21: `lake`-programme ponds over the REF maps have median iq ≤ 0.5 and median convexity ≤ 0.8.
  - `formal` ponds have only right angles (±1°).
  - No pond has an ellipse-fit residual < 3 %.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: park ponds with slim lobes and formal basins`.

### Task 23: Sameness guard and after-numbers

**Files:**
- Create: `src/gen/hydro/variety.test.ts`
- Modify: `tools/water-sheet/measure.mts` (`--new` path); write `tools/water-sheet/after-v19.txt`

- [ ] **Step 1:** Test T22: for each tag set, 12 seeds give a median pairwise centroid-aligned IoU of window water ≤ 0.5. Every programme of §9 appears ≥ 3 times in 100 seeds (full tier).
- [ ] **Step 2:** Run. Expected: PASS. If it fails, fix the programme that dominates, not the threshold.
- [ ] **Step 3:** Run `npx vite-node tools/water-sheet/measure.mts --new` and `tools/water-sheet/sheet.mts --new`. Compare against `baseline-v18.txt` and look at every sheet.
- [ ] **Step 4:** Commit: `test: sameness guard and v19 water numbers`.

### Task 24: Final pass and merge request

- [ ] **Step 1:** Re-pin anything stage 3 moved (Task 18 rules) and run `npm test`.
- [ ] **Step 2:** Push and wait for the branch CI full tier to go green on the last commit.
- [ ] **Step 3:** Run `tools/uicheck/run.sh` and look at the screenshots.
- [ ] **Step 4:** Check sector time: s42 coastal+river 4 km within +10 % of 22 s, measured with `tools/water-sheet/measure.mts`.
- [ ] **Step 5:** Update `docs/ROADMAP.md`: mark the water rework done and keep the v1 excludes.
- [ ] **Step 6:** Report the re-pin table and flagged rises, then ask about merging.
