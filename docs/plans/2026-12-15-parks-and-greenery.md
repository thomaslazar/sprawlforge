# Parks and Greenery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every green area on a sector map is furnished with varied woods, lawns, paths, water and small structures. Parks grow organically across blocks. Streets get trees, a green tag scales it all, and allotments and derelict lots join as new kinds of green.

**Architecture:** One furnishing engine (`src/gen/lots/furnish/`) turns any green lot into typed `Furniture` items. Each context (park, slab, arcology, open, margin) has its own programme table, and the SVG renderer draws furniture by kind. Park regions are reserved before minor streets are traced: they are obstacles to the minor tracer and are cut out of the faces as `park` blocks. Street trees are a render-time row along chosen roads. The green tag sets `greenery` on `SectorParams`.

**Tech Stack:** TypeScript 7, vitest, vite-node, React 19 app, clipper2 via `src/gen/clip.ts`, Playwright uicheck.

**Spec:** `docs/specs/2026-12-15-parks-and-greenery-design.md`

## Global Constraints

- Read `docs/TESTING.md` before touching tests. It is binding: no ids, exact counts, hashes, coordinates or feature-chosen seeds in tests; no looks tests.
- Every validate error rule must hold on the `REF` maps (`src/gen/validate/ref.test.ts` green after each task).
- Variety: 4–6 distinct programmes per kind of green. Jitter is not variety.
- Ponds and lakes are never ellipses. They are lobed polygons from chained rectangles plus corner cuts (see `lots/parks.ts` ponds).
- Trees are drawn as one cluster outline plus a few dots, never one circle per tree.
- Performance, on seed 42 at 4 km against main: generation time at most +15 %, whole-map `detailCount` at most +30 %. The phone keeps its raster mode, and uicheck's pan check stays clean.
- Determinism: every new random draw comes from its own `hashSeed(seed, '<name>', …)` stream.
- Bump `GENERATOR_VERSION` (`src/gen/types.ts`) once in every task that changes generator output.
- Metric units only. Conventional Commits with no Co-Authored-By line. Never amend, force-push or commit to main.
- One heavy run (vitest full, sweep, uicheck) at a time in the devcontainer.
- `src/gen/validate/` imports only from `src/gen/`.

## Review Focus

1. **A green lot too small for any programme** (sliver under 50 m², or under 4 m wide). It gets no furniture or a few trees, and never throws. → Task 3 test.
2. **A green lot with a hole or several parts** (a park around a pond, a margin ring). Furniture stays inside the ring and out of the hole. → Task 3 test, and the R20 rule (Task 1).
3. **A park region with no arterial crossing, or crossed by the highway** (the highway is wider and on decks). It gets no footbridge across the highway deck itself; it gets an underpass or nothing. → Task 7 test.
4. **The green tag combined with `corp-run` and no residential district.** The sector still gets its curated parks and does not crash on zero candidates. → Task 9 test.
5. **A 6 km map on the phone.** More furniture must not push the zoom-1 view out of raster mode, or crash. → Task 11 measures `detailCount` and runs uicheck.

---

### Task 1: Furniture type, rendering, detail count, rule R20

**Files:**
- Modify: `src/gen/types.ts` (add types, `Lot.furniture`), `src/render/svg.ts` (draw furniture, count it in `detailCount`), `src/render/theme.ts` (colours per kind, every theme)
- Create: `src/gen/validate/r20-furniture.ts`, `src/gen/validate/r20-furniture.test.ts`; register R20 in `src/gen/validate/index.ts`
- Test: `src/render/svg.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type FurnitureKind = 'trees' | 'lawn' | 'path' | 'pond' | 'stream' | 'pavilion' | 'kiosk' | 'playground' | 'fountain' | 'footbridge' | 'underpass' | 'plot' | 'shed'
  export interface Furniture { kind: FurnitureKind; ring: Pt[]; open?: true /* ring is a polyline (path, stream) */; dots?: Pt[] /* tree dots inside a 'trees' outline */; width?: number /* path/stream width, m */ }
  // Lot gains: furniture?: Furniture[]
  ```
- `detailCount` counts one per furniture ring, plus one per 8 dots.

- [ ] **Step 1: Write failing tests.**
  - In `r20-furniture.test.ts`, using `emptyModel`, `withLot`, `withWater` and `withRoad`, R20 must:
    - pass an empty map;
    - give an error for a `pond` ring sticking out of its lot by more than 1 m²;
    - give an error for a `trees` outline over water;
    - give an error for a `pavilion` or `kiosk` within half a road's width of a centreline;
    - not flag a `footbridge` crossing a road;
    - not flag a `path` lying inside its lot.
  - In `svg.test.ts`, a hand-built model with one lot carrying one each of `trees` (with dots), `path` (open) and `pond`:
    - the SVG contains `data-furniture="trees"`, `data-furniture="path"` and `data-furniture="pond"`;
    - `detailCount` over the whole map rises by at least 3 against the same model without furniture.
- [ ] **Step 2: Run** `npx vitest run src/gen/validate/r20-furniture.test.ts src/render/svg.test.ts`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement the types.** Add the types and `Lot.furniture` to `types.ts`.
- [ ] **Step 4: Implement R20** (`r20-furniture.ts`, id `R20`, severity `error`):
  - Pieces must lie within their lot, with 1 m² tolerance.
  - Pieces must not lie on water. `pond`, `stream`, `footbridge` and `underpass` are exempt.
  - Structures (`pavilion`, `kiosk`, `playground`, `fountain`, `shed`, `plot`) must not lie on a road's paved width.
  - Use `GridIndex`.
- [ ] **Step 5: Implement rendering.** Draw furniture in `svg.ts`, inside the detail group, batched per kind when `interactive`:
  - `lawn` as a fill;
  - `trees` as a darker fill plus dots;
  - `path` as a stroke of `width`;
  - `pond` and `stream` in the water colour;
  - structures as small filled rings with the building stroke;
  - `footbridge` as a light stroke with an edge line.
  
  Add the `furniture` colours to every theme in `theme.ts`.
- [ ] **Step 6: Run** the same files, then `npx vitest run src/gen/validate/ref.test.ts` and `npx tsc -b`. Expected: PASS. No generator output changes in this task, so no version bump.
- [ ] **Step 7: Commit** `feat: furniture items on green lots, drawn per kind, checked by R20`.

### Task 2: Green context on every green lot

**Files:**
- Modify: `src/gen/types.ts`, `src/gen/lots/layout.ts` (`LotOut.role`), and the green-making sites in `src/gen/lots/index.ts` (around lines 336, 388–394 and 493), `src/gen/lots/zeilen.ts`, `src/gen/lots/arcology.ts`, `src/gen/lots/parks.ts`
- Test: `src/gen/lots/index.test.ts`

**Interfaces:**
- Produces: `export type GreenContext = 'park' | 'slab' | 'arcology' | 'open' | 'margin' | 'edge'`, and `Lot.green?: GreenContext`, set on every lot of kind `green`.
  - `park`: a park landmark's or park block's green.
  - `slab`: green made by the zeilen fabric.
  - `arcology`: green on an arcology ground.
  - `open`: open ground no fabric builds on.
  - `margin`: an arcology ground's setback margin.
  - `edge`: setback or garden green round other lots.

- [ ] **Step 1: Failing test.** On each `REF` map (`sector()`), every lot with `kind === 'green'` has a `green` context. Over all `REF` maps together, at least one lot has each of `park`, `slab`, `arcology` and `open` (a cumulative assertion).
- [ ] **Step 2: Run** `npx vitest run src/gen/lots/index.test.ts -t "green context"`. Expected: FAIL.
- [ ] **Step 3: Implement.** Set the context where each green lot is made, and pass it through `LotOut` → `Lot`. A green lot with no known maker gets `edge`.
- [ ] **Step 4: Run** the test, `ref.test.ts` and `npx tsc -b`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: record what made each green lot`.

### Task 3: Furnishing engine: woods, lawns, trees per context

**Files:**
- Create: `src/gen/lots/furnish/index.ts`, `src/gen/lots/furnish/trees.ts`, `src/gen/lots/furnish/programmes.ts`, `src/gen/lots/furnish/furnish.test.ts`
- Modify: `src/gen/lots/index.ts` (call `furnish` on every green lot after the lots are final)

**Interfaces:**
- Consumes: `Furniture`, `GreenContext` (Tasks 1–2).
- Produces:
  ```ts
  export interface Programme { id: string; woods: [number, number] /* share of area as tree clusters */; scatter: number /* m² per loose tree, 0 none */; paths: PathStyle[]; water: boolean; structures: FurnitureKind[]; minArea: number }
  export const PROGRAMMES: Record<GreenContext, Programme[]>   // 4–6 per context; 'margin' and 'edge' are trees-first, paths rare
  export function furnish(lot: Pt[], ctx: GreenContext, rng: Rng, o: { greenery: number /* 0..1, default 0.5 */; entrances?: Pt[] }): Furniture[]
  ```
  - `PathStyle` is defined in Task 4. In this task `paths` may be empty and is not acted on.

- [ ] **Step 1: Failing tests** in `furnish.test.ts`, each on hand-built lots:
  - A 40 × 40 m square, context `park`, over 20 rng seeds: every result holds at least one `trees` item; every item lies inside the lot. Use the R20 check, `validate` on a model built with `withLot`.
  - A 3 × 30 m sliver and a 40 m² square: `furnish` returns at most a few `trees` items, never a structure, and does not throw.
  - An L-shaped lot and a square with a square hole: no item overlaps the hole by more than 1 m².
  - For each context, over 30 seeds, at least 4 distinct programme ids are chosen. Expose the choice through an `id` on the result, or a `pickProgramme` export.
  - `greenery` 0.1 versus 0.9 on the same lot and seed: the tree-cluster area at 0.9 is larger than at 0.1.
- [ ] **Step 2: Run** `npx vitest run src/gen/lots/furnish`. Expected: FAIL.
- [ ] **Step 3: Implement `trees.ts`.**
  - Split the lot into woods and lawns: noise-warped clusters covering the programme's `woods` share, times `0.5 + greenery`.
  - Each cluster is one `trees` outline: a lobed ring, simplified to at most 24 points, plus dots spaced 6–9 m apart. Never more than 40 dots per cluster.
  - The remaining area becomes one `lawn` item.
- [ ] **Step 4: Implement `programmes.ts`.**
  - 4–6 programmes per context.
  - `park`: meadow with groves, woodland park, lake park, formal garden, sports edge.
  - `slab`: Naherholungsgebiet with groves and walks, playground green, pond green, tree rows.
  - `arcology`: lunch park with kiosks, water garden with fountain, grove walk, pavilion lawn.
  - `open`: rough meadow, scattered trees, grove.
  - `margin` and `edge`: tree belt, scattered trees, single row. Paths are rare here.
- [ ] **Step 5: Wire the engine in.** In `lots/index.ts`, set `lot.furniture = furnish(...)` for every green lot. Each lot gets its own stream, `hashSeed(seed, 'furnish', lot.id)`. `greenery` comes from `params.greenery ?? 0.5`.
- [ ] **Step 6: Run** the furnish tests, `ref.test.ts`, `src/gen/lots` and `npx tsc -b`. Expected: PASS.
- [ ] **Step 7: Bump the version** to 20 and **commit** `feat: furnish every green lot with woods, lawns and trees per context`.

### Task 4: Path generator

**Files:**
- Create: `src/gen/lots/furnish/paths.ts`, `src/gen/lots/furnish/paths.test.ts`
- Modify: `src/gen/lots/furnish/index.ts`, `src/gen/lots/furnish/programmes.ts`

**Interfaces:**
- Produces:
  ```ts
  export type PathStyle = 'net' | 'loop' | 'water' | 'avenue' | 'curves'
  export function paths(lot: Pt[], styles: PathStyle[], dest: Pt[], entrances: Pt[], rng: Rng): Furniture[]  // kind 'path', open polylines, width 2–5 m
  ```
  - **Entrances:** the points where the lot boundary meets a street side, from `o.entrances`. If none are given, use the 2–4 boundary points nearest the lot's longest street-facing edges.
  - **Destinations:** ponds, structures and the other entrances.

- [ ] **Step 1: Failing tests**, all on hand-built lots:
  - Every path end lies on the lot boundary or on a destination, within 1 m.
  - No path leaves the lot.
  - `net` on a 200 × 150 m lot gives at least one junction of degree 3 or more, and no point that all paths meet. This is the anti-spiderweb check: no vertex shared by more than half the paths.
  - `loop` gives a closed ring inside the boundary.
  - `water` with a pond destination gives a path within 8 m of the pond along at least half its length.
  - `avenue` gives one straight polyline with a tree row each side: two `trees` items along it.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement each style.**
  - `net`: a sparse graph between entrances and destinations. Use minimum-spanning links plus 1–2 extra cross links, each link bent by 1–2 noise-offset midpoints. Not radial.
  - `loop`: an inset of the boundary at 8–15 m, smoothed, with breaks where woods sit.
  - `water`: an offset round the pond, or along the stream, at 4–6 m.
  - `avenue`: the longest straight chord between two entrances.
  - `curves`: Chaikin-smoothed links with large offsets.
  - Programmes mix 1–3 styles.
- [ ] **Step 4: Run** the tests, `ref.test.ts` and `npx tsc -b`. Expected: PASS.
- [ ] **Step 5: Bump the version** to 21 and **commit** `feat: varied park paths from entrances to destinations`.

### Task 5: Water features and structures; retire the old park contents

**Files:**
- Create: `src/gen/lots/furnish/features.ts`, `src/gen/lots/furnish/features.test.ts`
- Modify: `src/gen/lots/furnish/index.ts`, `src/gen/lots/parks.ts` (remove the `pitch` kind and the pavilion square), `src/gen/lots/index.ts` (around lines 332 and 390), `src/gen/lots/landmark-table.ts` (lines 180 and 188), `src/gen/sector/buildings.test.ts` (the park checks move to the new items)

**Interfaces:**
- Produces: `export function features(lot: Pt[], prog: Programme, rng: Rng): Furniture[]`. It returns ponds, streams and structures with their footprints.

- [ ] **Step 1: Failing tests:**
  - A pond is a lobed polygon of at least 2 lobes, built with the existing lobed-pond helper from `parks.ts`, and never an ellipse.
  - A `pavilion` is a roofed footprint of 6–14 m side with a `path` reaching it.
  - A `kiosk` is 3–5 m, beside a path.
  - A `playground` is 15–30 m, only in lots of 2,500 m² or more.
  - A `fountain` sits at a path junction.
  - There is no structure on a pond.
  - Lots under the programme's `minArea` get no structures.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement `features.ts`.**
  - Ponds come first; they become path destinations.
  - Structures follow the programme's list, placed beside paths.
- [ ] **Step 4: Switch the park landmark and the arcology park ground to `furnish`.**
  - Delete the `pitch` programme and the square pavilion. A pavilion is now a structure.
  - Keep `parkContents` only if a caller still needs it; otherwise delete it.
- [ ] **Step 5: Run** `src/gen/lots`, `src/gen/sector/buildings.test.ts`, `ref.test.ts` and `npx tsc -b`. Expected: PASS.
- [ ] **Step 6: Measure.**
  - Measure seed 42 at 4 km against main: generation time and whole-map `detailCount`. Record both in the report.
  - If either is over budget (+15 % / +30 %), cut tree dots or simplify the outlines before committing.
- [ ] **Step 7: Bump the version** to 22 and **commit** `feat: ponds, pavilions, kiosks, playgrounds and fountains in green areas`.

### Task 6: Organic park regions reserved before minor streets

**Files:**
- Create: `src/gen/sector/parkregions.ts`, `src/gen/sector/parkregions.test.ts`; `src/gen/validate/r21-park-streets.ts` with its test, registered in `index.ts`
- Modify: `src/gen/sector/streets.ts` (line 166, MINOR `obstacles`), `src/gen/sector/generate.ts` (cut faces), `src/gen/lots/landmark-sites.ts` (`pickParks`, which park regions replace for district parks), `src/gen/lots/index.ts` (`park` blocks are furnished as context `park`)

**Interfaces:**
- Produces:
  ```ts
  export interface ParkRegion { id: string; ring: Pt[]; size: 'pocket' | 'neighbourhood' | 'city'; curated?: true }
  export function parkRegions(params: SectorParams, terrain: Terrain, districts: District[], arterials: Road[], rng: Rng): ParkRegion[]
  // SectorModel gains: parks: ParkRegion[]
  ```
- Regions:
  - Outline: a noise-warped blob, clipped to land, kept 20 m off the highway centreline and 6 m off water.
  - Sizes:
    - pocket: 0.3–1 ha;
    - neighbourhood: 2–8 ha;
    - city: 15–60 ha, at most one per map, on about 40 % of 4 km and 6 km maps.
  - Placement: residential districts favoured, industrial avoided. Use `parkCount`-like counts per district area.
- Blocks:
  - Faces intersecting a region split into `park` block parts (style `park`) and remainder blocks.
  - Remainder slivers under 400 m² join the park.

- [ ] **Step 1: Failing tests:**
  - `parkRegions` on a fixture is deterministic per seed. No region lies on water. No two regions overlap.
  - R21 (`error`): no `street`-class road point lies inside a park block by more than its half width plus 1 m. Arterials, ramps and the highway are exempt. Fixture: a hit, and an arterial that passes.
  - On every `REF` map, park blocks exist, and none is a rectangle covering one whole original block. Check this structurally: at least one park block has more than 6 vertices, as a cumulative assertion across the REF maps.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Build the regions after the arterials and before the minor trace.
  - Pass the region rings as MINOR obstacles, appended to `[...plazas, ...cores]`.
  - Cut the faces. Retire `pickParks` for district parks; landmark `park` kind remains for compatibility only if still referenced.
- [ ] **Step 4: Run** `src/gen/sector`, `src/gen/streets`, `src/gen/lots`, `ref.test.ts`, `npx tsc -b`, then `npm run validate -- --seeds 10`. Expected: PASS. Sweep errors are reported, not gating.
- [ ] **Step 5: Bump the version** to 23 and **commit** `feat: organic parks reserved before minor streets, spanning blocks`.

### Task 7: Green along water and park crossings

**Files:**
- Modify: `src/gen/sector/parkregions.ts`, `src/gen/lots/furnish/index.ts`
- Test: `src/gen/sector/parkregions.test.ts`

**Interfaces:**
- Consumes: `ParkRegion`, `Furniture` (`footbridge`, `underpass`).
- Produces:
  - `parkRegions` also emits shore strips. Each is a `ParkRegion` of size `neighbourhood`, 20–40 m deep along river and lake banks.
    - Rivers and lakes: on about 30 % of bank length.
    - Canals: only where they touch an existing region.
    - Never along a quay of docks zone, a harbour or a pier.
  - Furnish adds a `water` path along the bank.
  - Where an arterial cuts a region of size `city` or `neighbourhood` into two parts each of 1 ha or more, the park's furniture gets one `footbridge` across the arterial.
  - Across the highway, the park gets an `underpass` where the highway is on a deck, and otherwise nothing.

- [ ] **Step 1: Failing tests:**
  - A fixture with a river and a docks quay: no strip touches the quay.
  - A fixture region split by an arterial: exactly one `footbridge` whose ends lie in both parts.
  - The same fixture split by an at-grade highway: no `footbridge`.
  - A fixture region with no crossing: no footbridge.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests, `ref.test.ts` and `npx tsc -b`. Expected: PASS.
- [ ] **Step 5: Bump the version** to 24 and **commit** `feat: green strips along rivers and lakes, footbridges where roads cross parks`.

### Task 8: Trees along streets

**Files:**
- Modify: `src/gen/types.ts` (`Road.trees?: true`), `src/gen/sector/generate.ts` (choose the roads), `src/render/svg.ts` (draw the rows, count them in `detailCount`)
- Test: `src/gen/sector/streettrees.test.ts`, `src/render/svg.test.ts`

**Interfaces:**
- Produces: `export function treeRoads(roads: Road[], districts: District[], parks: ParkRegion[], greenery: number, rng: Rng): Set<string>` in `src/gen/sector/streettrees.ts`.
  - Chosen roads:
    - arterials in residential, entertainment and mixed districts, with probability `0.3 + 0.4 * greenery`;
    - streets in residential districts, `0.15 + 0.3 * greenery`;
    - every street within 60 m of a park entrance.
  - Never chosen: roads in industrial or docks districts, or in corporate districts when `corpDominance ≥ 0.75`.
- Render:
  - Each tree road gets a row of dots on both sides, at 8–12 m spacing, just outside the carriageway.
  - The whole row is one path element per road.
  - No dots fall on water or on a junction disc.

- [ ] **Step 1: Failing tests:**
  - `treeRoads` on fixture districts: no industrial road chosen, and at least one residential arterial chosen at `greenery` 1.
  - SVG: one road with `trees` yields one `data-street-trees` element.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests, `ref.test.ts` and `npx tsc -b`. Expected: PASS.
- [ ] **Step 5: Bump the version** to 25 and **commit** `feat: tree-lined streets by district and greenery`.

### Task 9: Green tag and curated corporate parks

**Files:**
- Modify: `src/app/tags.ts` (`TAG_GROUPS.green = ['barren', 'leafy']`; `barren` → `greenery: 0.15`, `leafy` → `greenery: 0.85`), `src/gen/types.ts` (`SectorParams.greenery?: number`), `src/gen/validate/randomParams.ts` (random tags include the group), `src/gen/sector/parkregions.ts` (count and size scale with greenery; curated corporate parks), `src/app/KnobPanel.tsx` (if groups are not rendered generically), `tools/uicheck/check.mjs` (one click on Leafy updates the URL)
- Test: `src/app/tags.test.ts`, `src/gen/sector/parkregions.test.ts`

**Interfaces:**
- Produces:
  - `greenery` reaches `furnish`, `treeRoads` and `parkRegions`.
  - A curated park (`curated: true`) is formal: furnished with the `park` programme "formal garden" only.
- Curated parks per corporate district: in a sector with `corpDominance ≥ 0.75`, corporate districts get 1–2 curated parks of 0.5–2 ha each, and no other parks.
- Elsewhere, greenery scales the number of parks per district:
  - barren: × 0.4;
  - leafy: × 1.6;
  - the city park needs greenery ≥ 0.5.

- [ ] **Step 1: Failing tests:**
  - `resolveTags(['leafy']).greenery === 0.85`.
  - `resolveTags([]).greenery` is undefined, and the generator treats it as 0.5.
  - `parkRegions` with `corpDominance` 0.9 on corporate-only fixture districts: every region is `curated`, and there are at least 1 and at most 2 per district.
  - The same call with no residential district does not throw.
  - Barren versus leafy on the same fixture: total park area at leafy > at barren.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Extend uicheck with the Leafy click and the URL check.
- [ ] **Step 4: Run** the tests, `ref.test.ts`, `npx tsc -b`, and `tools/uicheck/run.sh` once (a new scene). Expected: PASS. Look at the screenshots.
- [ ] **Step 5: Bump the version** to 26 and **commit** `feat: green tag scales parks and trees, corporate sectors get curated parks`.

### Task 10: Allotments and derelict lots

**Files:**
- Modify: `src/gen/types.ts` (`BlockStyle` adds `'allotment' | 'derelict'`), the block style choice in `src/gen/lots/index.ts` or `src/gen/sector/zoning.ts` (wherever styles are drawn), `src/gen/lots/furnish/programmes.ts`
- Create: `src/gen/lots/allotments.ts`, `src/gen/lots/allotments.test.ts`

**Interfaces:**
- Produces: `export function allotments(piece: Pt[], rng: Rng): Furniture[]`.
  - It splits the piece into `plot` rings of 200–400 m², each fenced (the ring drawn with a thin stroke) and holding one `shed` of 4–8 m².
  - Paths of 2 m run between the plot rows.
- Derelict blocks:
  - They get one green lot of context `open` with programme "derelict": dense scattered trees and broken outline fragments as `path` items of width 0.5.
- Style odds:
  - Allotments: on 2–6 % of residential and fringe blocks adjacent to a park, or at the sector edge.
  - Derelict: on 3–8 % of slum and industrial-fringe blocks.
  - Both odds scale with greenery.

- [ ] **Step 1: Failing tests:**
  - `allotments` on a 120 × 80 m piece: every plot is 200–400 m², every shed lies inside its plot, and plots don't overlap (R03-style check).
  - On all `REF` maps together, at least one `allotment` or `derelict` block exists (cumulative).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `src/gen/lots`, `ref.test.ts` and `npx tsc -b`. Expected: PASS.
- [ ] **Step 5: Bump the version** to 27 and **commit** `feat: allotments and overgrown derelict lots`.

### Task 11: Budget check, docs and sweep

**Files:**
- Modify: `docs/ROADMAP.md`, `temp/parks/final.md` (not committed)

- [ ] **Step 1: Measure against main.**
  - Seed 42 at 4 km: generation time (median of 3) and whole-map `detailCount`.
  - Seed 42 at 6 km: `detailCount` at zoom 1, and whether the phone view stays in raster mode.
  - Write `temp/parks/final.md`. Anything over budget is fixed in this task, by thinning dots or simplifying outlines.
- [ ] **Step 2: Run** `npm test` (expected green) and `npm run validate -- --seeds 30`. Error hits go to ROADMAP "validate sweep finds" with their replay line.
- [ ] **Step 3: Update the ROADMAP.**
  - Rewrite the "Parks and greenery" section to what is done and what is open.
  - Add "Arcology plaza redo: the grey plaza circle is boring (user, 2026-12-15)".
- [ ] **Step 4: Run** `tools/uicheck/run.sh` once and look at every screenshot.
- [ ] **Step 5: Commit** `docs: parks and greenery roadmap`.
