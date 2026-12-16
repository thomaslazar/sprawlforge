# SprawlForge Roadmap

## Build order

1. **Sector generator** — v1 per `docs/specs/2026-08-03-sprawlforge-design.md` ✅
2. **Terrain v2 + organic map redesign** — all phases ✅; see below
2b. **Tensor-field streets** ✅ — `docs/specs/2026-09-29-tensor-streets-design.md`
   (PR #6): highway levels, field streamlines, planar-graph faces, block
   styles. Open follow-ups below.
2c. **Cyberpunk layer, part 1** (arcologies, megablocks) ✅ —
   `docs/specs/2026-10-02-cyberpunk-layer-design.md`.
   Variation round done: landmark frequency table (power x size) with `arcology`/`megablock` toggles, four surroundings (ring / half ring / boulevard / embedded), seven designs with randomised details and name pools; more designs welcome.
   Known limitations / follow-ups:
   - obstacle and plaza/core tests check road vertices only (10 m step); a segment can clip a corner
   - two megablocks centred in one block face: only the first gets a core building
   - an arterial may cross a megablock core (core clipped to its block, other half gets normal lots)
   - spoke invariant sits at 3 on seed 7
   - `megablock.alley` colour overlaps other theme colours in print/blueprint/tokyo-night
   - obstacle bboxes are rebuilt per streamline half (perf)
   - landmark tests cover two seeds only
   - ring spokes may fall to 1-2 on dense seeds
   - the `no road runs through a block` ratchet counts infill chords and is chaotic under face reshuffles; replace by a per-cause metric (seed 42 cap 17 masks up to 4 hidden regressions)
   - hive cells are individual polygons in interactive mode (batch if hives get huge)
   - `dryStreetPieces` has no length filter
   - `svg.test` design counts are slice-based
   - a dangling half-ring end if its end spoke dies later (K roads are never pruned)
   - boulevard may still meet the plaza when neither side is tangential
   - design/detail/access tests cover a handful of seeds
2d. **Cyberpunk layer, part 2** — *done:* highway frontage strips and walled
   corporate compounds (generator version 7).
   Later idea: markets and stalls under the highway deck.
2e. **Parks and greenery** ✅ (generator version 29) — see the section below.
2f. **River round (next)** — user report from random rolls on the deployed
   build (2026-12-15), e.g. `?seed=718816863&pack=generic&theme=print&tags=coastal,large,packed,balanced,lively,mixed,river,lakes,islands,piers,arcology,megablock,parkground`:
   a straight canal running north-south on the east side; the river looks
   like a drawn snake; darker-blue watery outcroppings branch off the river;
   the river shore is one smooth, non-rugged line; near Solder Flats the
   water colouring starts as a blob in the middle of a lake inside the river.
2g. **Desktop lag check** (after the river round) — user report
   (2026-12-15): the deployed app is "very laggy" on a high-end desktop on
   inland + large + packed maps, e.g. `?seed=463847683&pack=generic&theme=print&tags=inland,large,packed,fringe,quiet,planned,lakes`
   (found by random rolls; not a standing performance target). Plan: measure
   generation time, `detailCount` and pan smoothness on main vs the branch,
   then the user decides.
3. **Metroplex generator** — parent of sectors, proves linkage chain.
   Candidate metroplex-scale landform: **city on an island** — a whole
   metro occupying an island, distinct from the sector-scale `islands`
   water modifier (small uninhabited islets inside a sector's water).
4. **Battlemap generator** — interiors/street combat, seeded from sector buildings
5. **Node map generator** — abstract location graphs

## Terrain v2 + organic map redesign

Phases 1+2 are specced: `docs/specs/2026-08-04-terrain-v2-design.md`
(metro-scale heightfield, one-pass water contouring, carved rivers,
bridges, waterline clipping, shore zoning, piers). Phase 3 (organic
streets) is specced and shipped: `docs/specs/2026-08-06-organic-streets-design.md`.
Additional deferrals recorded in that spec §8: tributaries/confluences,
elevation rendering, shallow-water bands, ships/harbor props.

v1 water is a toy (straight east coast, horizontal river band, coast wins
over river, no bridges, land clipped as rectangle) and the BSP street grid
reads as a treemap. One redesign, three shippable phases, one
`GENERATOR_VERSION` bump if landed as one release. Phases 1+2 and the
organic street patterns share a dependency: an arbitrary-polygon geometry
core (clipping, insetting, filling non-rectangular shapes).

1. **Terrain v2** ✅ — terrain generated first, city adapts. Coast on any
   side with a curved waterline; meandering river that can coexist with
   the coast and flow into it; waterline as first-class polyline. Biggest
   variety win, visible even with rectangular streets.
2. **City adapts to terrain** ✅ — blocks/buildings clipped to the waterline
   (waterfront buildings reach the river's edge), dock zones biased to
   the shore, roads crossing water become bridges (rendered as such,
   network stays connected).
3. **Organic street patterns** ✅ — superseded by the tensor-field street
   rewrite, `docs/specs/2026-09-29-tensor-streets-design.md` (twisted
   bisection replaced by field streamlines + planar-graph faces; original
   spec `docs/specs/2026-08-06-organic-streets-design.md`).

## Water rework from the ground up (user, 2026-10-15)

✅ **Done** on `feat/water-rebuild` (v19): `docs/specs/2026-12-09-water-rebuild-design.md`
(metroplex hydrography, sectors clip their water; built waterfront as a
mix of stretches). Kept out of that v1, do not forget:
- **Metroplex link for sectors**: URL parameters (`metro`, position) that
  open a sector at its place in a real metroplex, skipping the window
  search. Lands with the metroplex generator.
- **Battlemap water**: the battlemap generator calling `waterIn` at 1 m.
- **Deltas** with distributaries, **tidal states**, **flow animation**,
  **elevation shading** on the map.
- **Wetlands as a zone type** (marsh exists only as a shore type in v1).
- Maritime content on shore blocks, ships, buildable islets: the entries
  under Deferred below, now able to read shore types.

**Water rebuild follow-ups (known misses, v19):**
- *Lakes tag variety*: ~89 % of lakes in lakes-tag metros are pond
  chains (the stringing passes in `hydro/lakes.ts` `buildLakes` outnumber
  the weighted lakes); the window check ignores chains, but the largest
  lake sits a median 2.1 km off the window centre, often at the frame edge.
- *Coastal reach programmes*: coastal metros draw only confined-valley
  (66 %) and canalised (34 %) reaches — no lowland meander, braided or
  anabranch; narrow inland rivers repeat one fixed-wavelength wave.
- *Highway on a jagged built coast*: seed 1443928265 stops every highway
  entry on its rock coast; also steer a highway toward a river narrow from
  ~1 km out (today it crosses at ordinary width).
- *Built quays*: no octilinear quay module (quays follow the contour with
  wedge cuts); ~15 % of built pieces are under 50 m; Task 21's 3.06 m
  straightness margin.
- *Lagoon seed 78*: inlet ratio 0.24 reads as a bay (1 of ~20 lagoons).
- *2 km bay + river*: tag constraints met for below 99 % of seeds.
- *Canal stub*: seed 58 2 km keeps a 203 m² yard (LOT00390) inside a 9 m
  wide, 830 m canal stub R12375 at the window edge.
- *River ends*: `joinRiverStubs` allows up to 5 unlanded ends on a canal.
- *Megablocks*: doubled arterials around a megablock (A006/B006 pin
  770 → 1075 m) need a routing round.
- *Pinned exceptions*: S42 B4207 T26, S782 B0328 office-park parking,
  T34 S782 B19205 + seed 4 B3501, S42 B6816 supermarket rest.
- *Fallback water cap*: the last DROP scan in `hydrographyFor`
  (`hydro/window.ts`) keeps the window with the most met names, which can
  still break the land cap (at most 50 % water); prefer windows that meet it.
- *Zoning shore perf*: `isShore` in `sector/zoning.ts` scans every shore
  segment per call (~0.35 ms, software hypot); compare squared distances
  or reuse the field's shore grid.

The current water (terrain v2 coast + river + lakes) is boring and looks the
same every time: one curved coast, one meandering band, round lakes. Redo
it as its own round with a brainstorm first — estuaries and deltas, bays
and headlands, braided or forked rivers, canals and docks basins, islands
that are not blobs, wetlands, reservoirs/dams, varied shore types (cliff,
beach, quay, mudflat), and seed-to-seed variety as the acceptance test.
Everything downstream (bridges, highway water exits, shore zoning, piers,
lots on the waterline) reattaches to the new waterline model.
- Bay + river (user, 2026-10-29): the `bay` tag is a modulated circle of
  radius 1800 m (`src/gen/terrain/field.ts` BAY_RADIUS) and the river leaves
  it as one band — together they read as "a giant sperm". The bay must lose
  the round pocket (lobed/angular shore like the park ponds, R58 lobe chain
  scaled up, headlands) and the river must not attach as a tail.

## Deferred (explicit v1 excludes — do not forget)

- **Structural editing** — moving walls/roads/buildings by hand. v1 is
  generate + knobs + light annotation only.
- **Elevation / terrain height** on sector maps.
- **Tributaries and confluences** — branch networks and river merges. *In scope of the water rebuild (2026-12-09).*
- **Shallow-water bands option** — rendering distinct shallow zones on water. *In scope of the water rebuild (depth bands at fixed distances).*
- **Buildable islets + causeways** — v1 `islands` water modifier islets get
  no dedicated settlement logic (an occasional small district landing on
  one via the generic BSP/clipping pipeline is tolerated, not designed
  for). Deliberately settling an islet, connected back to the mainland by a
  causeway/bridge, is a follow-up.
- **Coastal & water character v2** — *superseded by the water rebuild spec (2026-12-09).* One follow-up spec, all in
  `src/gen/terrain/` (same-seed water shifts → `GENERATOR_VERSION` bump).
  Reference case: seed 2908896298 large/bay/river/lakes/islands.
  - *Coastal detail band*: bare coastlines are one smooth low-frequency
    arc — boring. Add a medium-frequency domain-warped noise octave
    concentrated near the waterline for natural inlets, headlands, coves.
  - *Lakes are inland lakes*: the metro-center radial dip often lands in
    sea/river on coastal maps and merges into the bay (accidental — and
    currently the only thing making coasts interesting). Constrain basins
    to land away from coast gradient and river corridor, and break the
    uniform-blob shape (stronger shore noise, chained sub-basins).
  - *Rivers meander and pool*: courses read as near-straight lines,
    especially on large maps. Meander wavelength control (min
    self-distance; real meanders run ~10× channel width — oxbow-tight
    loop repro: seed 2882370099 inland/small) plus deliberate lake-like
    carve-outs along the course (pools/widenings, the look that today
    only happens when a lake accidentally intersects a river).
  - *Archipelago islands*: islet candidates sample uniformly over all
    water, so a large bay gets one lonely 300 m dot. Sample in an
    offshore band along the coast, scale count with wet area, vary radii
    — islands as a coastal feature with intent, no extra knob.
- **Ships and harbor props** — ocean-going vessels, docks, shipping infrastructure.
  - Docks district content (user, 2026-10-29): the `docks` zone is already
    shore-only (zoning weight 0 inland) and piers only go on shore docks
    districts, but its blocks use the plain industrial fabric; the only
    maritime content is the use label (sheds in a docks zone draw "boat
    shed" / "cold store", e.g. S42Q B2506, 170 m from the water), keyed on
    the zone, not on the block touching the waterline. No shipyard, dry
    dock, quay wall, crane row, fish market or ferry terminal exists, and a
    "boat shed" may sit at the district's inland edge. Give docks its own fabric and uses keyed on the
    waterline (R33-style quay strip, slipways, basins from the water
    rework), so a docks district reads as a harbour, not a renamed
    industrial estate.
  - **Waterfront content everywhere** (user, 2026-10-29: "make more maritime
    focused stuff appear near water things"). Key maritime content on the
    block touching the waterline, in every zone, not on the docks zone
    alone: docks/industrial shore → shipyard, dry dock, slipway, crane
    row, container stack, cold store, fish market, harbour office;
    residential/slum shore → boathouse, houseboat row, fishing jetty,
    riverside allotments, bathing place; entertainment/corp shore →
    marina, promenade, beach club, ferry terminal, river restaurant,
    waterfront plaza; any shore → quay wall or beach strip, lighthouse or
    harbour master on headlands, water police, river lock on rivers.
    Shore blocks draw from these pools first; landmark sites gain a
    "shore" slot like the existing centre/park slots.
- **Transit lines** — rail/metro/monorail layer. Good v2 candidate for
  sector maps.
- **3D anything.**
- **VTT export formats** (Foundry / Universal VTT with walls & lighting
  data) — data model deliberately keeps wall/door semantics so this stays
  possible.
- **Poster-tiling PDF** for printing battlemaps across multiple pages.
- **Better label placement** — v1 ships good-enough overlap heuristics.
- **Annotation layer + JSON override export/import** — user labels, markers,
  renames stored as diffs against generated state (spec §3). Follow-up plan
  after sector v1 ships.
- **Tile-based rendering** for metroplex scale — only if SVG performance
  actually hurts.
- **Zone-mix knob** — spec §4 lists zone mix weights as a district knob;
  v1 UI only exposes corp dominance (zoning derives the rest).
- **Hierarchical per-entity naming** — spec §3 specifies `hash(seed,
  entityId)` per name; v1 draws all names from one sequential RNG stream
  seeded once. Switching later renames everything on existing URLs —
  needs a `GENERATOR_VERSION` bump when it happens.
- **Massively extend flavor-pack name tables** — current tables are ~10
  words each, so names repeat quickly across a map. Grow every table
  (adj/place/corpA/corpB/street/venue) by an order of magnitude in both
  packs, and add more patterns per name kind for variety.
- **Name uniqueness check** — generator draws names independently, so
  duplicates like two "Club Afterlife" on one map happen. Track used
  names per sector and retry (or draw without replacement) so every
  district/POI name is unique within a map. Deterministic retries only —
  same seed must still give same names (`GENERATOR_VERSION` bump).
- **POI category filters** — toggle POI types on/off on the map by
  category (e.g. pleasure/nightlife, corp headquarters, medical,
  commerce, underworld — exact categories to be worked out). Flavor-pack
  poi types get a category field; the UI gets per-category visibility
  toggles. Display-layer only, no generation change.
- **Improved building placement** — lots now follow graph faces (blocks are
  street-bounded faces, lots a rotated grid clipped to them), so organic
  blocks no longer produce huge leftovers from a district-wide partition.
  Block styles with courtyards, plazas, sheds, alleys and L/U footprints
  shipped (tensor-streets). What remains: gap-toothed rows tracing the
  street edge, and POI assignment
  ignores footprint size, so e.g. bars can land in enormous buildings.
  Size/shape-aware building semantics is the follow-up spec's core question.

## POI and label rework (needs a brainstorm run — user, 2026-10-13)

**Revert when this round lands:** the "Show POIs" toggle defaults to off
(`useState(false)` in `src/app/App.tsx`, uicheck expects no POIs on load) since
2026-10-16 at the user's request; set it back to on once POIs are fewer and
readable.

A dedicated system, not a fix inside the current layers. Observed on
print-theme maps: far too many POIs per map, POIs clustered so close that
their labels write over each other, district labels "all over the place",
and both name pools repeating quickly.

- **Fewer, more distinct POIs** — a map should carry a handful of POIs that
  matter, each recognisably different, instead of a sprinkle of similar ones.
  Candidate: tags that say which POI types a map should hold (nightlife,
  corp, medical, underworld, …) so the mix is a user choice, not a draw.
  Ties in with "POI category filters" (display) above but is a generation
  change.
- **POI rendering with text** — zoom-dependent visibility: hide POI labels
  (or whole POIs) when zoomed out, reveal them as the viewer zooms in;
  de-cluster labels so none overlap; the semantic-zoom label logic in the
  map view is the hook (`labelsZoomed` in uicheck shows the mechanism).
- **District label placement** — labels land anywhere inside the district
  bounds; needs a real placement rule (largest inscribed area, away from
  arterials and other labels, consistent size per zoom level). Supersedes
  "Better label placement" above for districts.
- **District labels too small, blend in** ([#9](https://github.com/thomaslazar/sprawlforge/issues/9),
  liorabel, 2026-12-09) — labels read a size too small at every zoom and
  sink into darker map elements; try a size bump plus a halo or backing.
  Close #9 when this ships.
- **More names, less repetition** — POI and district name pools are too small
  and the patterns repeat; see "Massively extend flavor-pack name tables"
  and "Name uniqueness check" above, which this rework should absorb.
  - District suffixes must fit the district (user, 2026-10-29: "so many
    '* Docks' away from water"). Today `{place}` is one flat table drawn
    blind to the zone. Key the suffix on the district's zone and water
    adjacency: Docks/Wharf/Quay only for districts touching water,
    Yards/Works for industrial, Heights/Gardens/Terrace for residential,
    Row/Strip/Quarter for commercial.

Order: brainstorm the POI system first (what a POI is, how many, which
tags), then labels/rendering, then the name tables.

## Outskirts — the city has to end somewhere (user, 2026-10-13)

Today every sector is wall-to-wall city: streets and blocks run to the
window edge on all four sides, so no map ever says "this is where the
sprawl stops". A sector on the edge of the metro needs an outskirts form:
the fabric thins out, arterials become country roads, blocks give way to
fields, wasteland, scrap, industrial fringe or whatever the pack says, and
the reader sees the end of the city.

- **Ties into the metroplex level** (build order step 3): the metroplex
  decides which sectors are core, ring, edge or beyond, and a sector's
  position in the metro sets which of its sides are outskirts. Until the
  metroplex exists, a sector tag (`outskirts` with a side, or a density
  gradient) can stand in.
- **Sector-level mechanics to work out**: a density falloff across the
  window instead of one density per map (the field/seeding already takes a
  per-point irregularity, so a per-point density is the natural hook);
  what fills the thinned-out land (zoning gets a non-urban zone); how the
  highway and arterials behave there (fewer, straighter, leaving the
  window); the `fringe` density tag today is a uniform low density, not an
  edge.
- Needs a brainstorm run together with the metroplex generator design.

## Neighbouring sectors fit together (user, 2026-12-08)

A sector now generates 200 m past its window and crops (v18, `OVERSCAN` in
`src/gen/sector/overscan.ts`): the edge cuts blocks and buildings instead of
closing them off. That only hides the edge; two sectors side by side still
do not match. For the metroplex drill-down they have to:

- **World-anchored fields**: terrain already samples a metro-wide field; the
  street orientation field, the arterial seeds and the noise behind density
  and irregularity move to metro coordinates from the metroplex seed, so a
  river or a grid carries on across a seam.
- **The metroplex owns the primary network**: highway and arterials are laid
  once at metro level; a sector takes the pieces inside its bounds (plus the
  overscan) as fixed input instead of tracing its own.
- **District bounds follow arterials and water**, not a square: the seam
  between two sectors is a shared road, the only thing both must agree on.
- **The margin shows the neighbour**: the overscan generates from the
  neighbour's seed (or draws faded) so the frame shows what lies beyond.
- Brainstorm together with the metroplex generator and the outskirts entry
  above.

## Parks and greenery (user, 2026-10-13)

A map today gives no way to tell whether a district has any green at all:
zoning has no park or green zone, and the only open space is the `plaza`
block style, which reads as paving. A reader should see at a glance where
the parks, green strips, cemeteries, allotments and derelict green lots are,
and where there are none (a packed corp core with no green is itself a
statement).

- **Generation**: a park zone or a per-block `park`/`green` style, drawn by
  density and zone (residential more, industrial less, corp as manicured
  campus green), plus linear green along rivers and shores (ties into the
  arterials phase 2 waterfront work) and leftover slivers as pocket green.
- **Rendering**: a distinct fill in every theme (print included), tree or
  hatch texture, and labels for the larger ones (ties into the POI and
  label rework: a park is a POI type).
- **Tags**: a `green` axis (barren / some / leafy) so the user can ask for it,
  the way density and corp dominance are asked for today.
- **Done (parks round, generator version 29)**: one furnishing engine
  (`src/gen/lots/furnish/`) fills every green lot (park, slab, arcology,
  open ground, margin) with woods, lawns, paths, ponds, fountains,
  pavilions, kiosks and playgrounds, 4-6 programmes per kind; organic park
  regions are reserved before minor streets and span blocks; green strips
  along rivers and lakes; footbridges where roads cross parks; street trees
  by district; the `green` tag scales parks and trees and corporate
  sectors get curated parks; allotments and overgrown derelict lots are new
  kinds of green; under the phone budget greenery drops first, before lots
  and buildings (two-tier `detailCount`). Spec:
  `docs/specs/2026-12-15-parks-and-greenery-design.md`.
- **Open look notes (for the user's review)**: derelict lots read like
  wooded parks (the broken outline is barely visible); street-tree rows on
  arterials are faint at overview zoom; pocket parks dominate in count;
  city-park paths are sparse; some ~6 m pale strips remain between park
  pieces (see the latent lot bugs below); on dense phone views greenery
  drops first under the phone budget.
- **Parks round open items.**
  - Generation time on river+lakes maps: +23.6 % vs main against a +15 %
    budget (seed 42, 4 km, task 11 measurement); remaining cost spread over
    furnish (~1.9 s), openGround (~0.9 s), parkRegions (~0.6 s), blockWater
    (~0.4 s); output-identical candidates: lazy per-body water inflate in
    parkRegions, per-tile blockWater clip cache (~0.5-1 s); beyond that
    needs look changes. Status: awaiting the user's decision.
  - Underpass under the highway is unreachable: parks keep 44 m off the
    highway, so "the highway may cross a big park" (spec goal) is not
    delivered; the underpass branch in `furnish/crossings.ts` is dead.
  - `carveParkBlocks` keeps only the largest piece silently: likely source
    of the remaining pale strips between park pieces.
  - Allotments: plots and sheds don't avoid water (rare; blocks are land
    faces).
  - Corporate districts under 2 ha get no curated park.
  - Desktop overview on river+lakes 4 km is over the 40,000 desktop budget
    at full view: trees, lawns and street trees drop at overview and appear
    on zoom (expected with the two-tier budget).
  - The 3 m setback along a region edge for remainder blocks (latent bug 3)
    was not restored: the R20 false positive it was blamed on is fixed, but
    the setback code was not re-enabled or re-checked in this wave.
- **Arcology plaza redo**: the grey plaza circle is boring (user,
  2026-12-15).
- **Latent lot bugs a re-roll exposed (parks task 7).** (1) A `plaza` lot with a
  `driveway` layout in a shophouse block overlapped four A15/A1 buildings by 14-129 m2
  (`buildings.test.ts` planned, "lots off buildings"); it went quiet when faces were no
  longer left uncut, the layout is not fixed. (2) A thin wedge-shaped remainder block
  beside a park region (a `rows` block, under about 10 m across) still holds no lot: a
  pale strip a few metres wide between two park pieces. Wider ground is green since
  `openGround` (`src/gen/lots/openground.ts`); furnish gives a sliver (under 4 m) trees only.
  (3) The 3 m setback along a region edge for remainder blocks was dropped: it seemed to
  expose a lawn sticking out of an `edge` green lot (R20, REF.inland). That R20 hit was most
  likely the `mayOverlap` false positive fixed in v29 (a ring equal to its concave lot read
  as no overlap); re-enable the setback and re-check the REF maps.

## Transit round (user, 2026-10-15) — next pass after the building pass

A railway station without tracks looks wrong, so rail and public transport
are one round of their own, after the building pass:

- **Railway**: one line through the sector the way the highway is traced
  (enters and leaves at the window edge, bridges over water, cut and
  embankment where it crosses streets), a main station near the centre,
  a rail yard with parallel sidings in industrial, level crossings or
  bridges at arterials. Large sectors may get a second line (S-Bahn).
- **Trams**: on some arterials, drawn as a thin paired line in the road,
  with stops; a depot in industrial.
- **Metro**: no tunnels drawn; entrances as small stair markers on the
  sidewalk (a POI type), clustered in the centre.
- **Landmarks that need the network** (main station, rail yard, mag-lev
  terminal) move here from the building pass.
- **Metroplex link** later: lines continue between sectors.

## Street generator follow-ups (from tensor-streets, §14)

- **Arterial follows the shore instead of dead-ending at water** (user,
  2026-12-11, seed 42 coastal+river): an arterial that reaches a river or
  coast with no bridge stops at the bank. It should turn and run along the
  waterfront (an embankment road) until it meets the network again; a
  bridge only where the crossing is real.
- **Street drawing leaves holes where lines meet** (user, 2026-12-11, seed
  42 West Docks): at some street ends near the shore the casing lines do
  not connect, so the street shows a gap. Needs a change to how street
  casings are joined, not a shore fix.
- **Perf budget unverified** — target 4 km ≤ 1.5 s, 6 km ≤ 4 s on a laptop
  worker; never measured on real hardware. Devcontainer: 3.5-10 s / 13-28 s.
  `src/gen/sector/perf.test.ts` is red at `PERF_SLACK=1` and skipped on CI.
  Floor: Clipper2 (`src/gen/clip.ts`) in the lot pass and face clipping, plus tracing.
  Measure on a laptop and profile before optimizing.
  Highway strip branch (v14): about 25 % slower than main at 4 km and 6 km on the devcontainer
  (main 26.4 / 51.7 s, branch 32.9 / 63.2 s, same host state); perf is not a gate.
  Re-measured 2026-12-07 (v16, clinic drop-off, after the dev-loop rounds): 23.9 / 46.0 s,
  below the pre-strip main (`PERF=1 PERF_SLACK=100 npx vitest run src/gen/sector/perf.test.ts`).
- **Overlapping block faces** — partly fixed 2026-10-17 (parking branch):
  the planar graph emits some faces that also cover other faces (user's
  seed 42: B0211 is exactly B0241 + B0243 + B0249; B0615 likewise), so the
  lot pass filled that ground twice. `cutNestedBlocks` (sector/generate.ts,
  right after `toBlocks`) now cuts a nested block out of the bigger one and
  any other overlap over 50 m2 out of the earlier block; a block left a
  sliver goes. The excused building-pair ratchet (FACE_LAP) fell to 0 on all
  four seeds. Remains: the face extraction itself (why `facesOf` emits the
  covering face) is not fixed; a block wholly inside another without
  touching its edge leaves the outer block uncut (`difference` returns the
  outer ring with a hole, which is not applied), so such a pair would still
  overlap (none seen); overlaps of 50 m2 or less stay. The sector building
  test checks every reference seed for pairs over 50 m2.
- **Shore steer disagrees with the prune** (P3 ratchet raised 20 → 26 on 2026-10-16 to
  unblock the Pages deploy; tighten back to 20 when fixed) — the arterial shore steer, the
  singularity stop and the 15 m water anchor disagree: a steered walker
  parked 20-25 m short of the bank is pruned (P3 seed 42 6 km: prune 26 > 20 after phase 3, 27 before,
  5 of 6 singularity stops are such walkers; arterial A006 lost 790 m).
- **Steer-outrun highway dead ends** — 16 of 200 swept coastal 2 km cases
  (of the 18 that still stop inside the window) end on concave coasts
  (lookahead 300 m against the turn room). User (2026-10-15, seed
  3218087163 `coastal,small,dense,balanced,lively,sprawl,river,lakes`): a
  highway that ends on water with no far shore should bridge the water to
  the window edge instead of stopping.
- **Unwelded lake-shore street ends** on seeds 19, 20, 24; the lake test
  does not run on them.
- **Infill streets are a crutch** — they split blocks the tracer leaves
  > 60 000 m² (hundreds on some seeds). The tracer should cover them.
- **Odd 90° arterial bends** at orientation-patch seams.
- **`trimStubs` is vertex-only** — since streamlines are simplified before
  indexing, a tail that ends between two sparse vertices is not seen, so
  the prune and the end pass absorb it (inflated prune count, connectors
  grown from stubs). Sample along the polyline; a naive version cut real
  junctions (arterials round, Task 7b item 3).
- **`tools/streets-toy`** still runs the old two-pass streets; port to the
  current tracer or delete.
- **`dangerouslyIgnoreUnhandledErrors`** in `vite.config.ts` hides vitest's
  worker heartbeat noise; revisit on a vitest upgrade.
- **Highway v2** — a second highway, highway-to-highway junctions and
  cloverleafs; a tag to force one highway level; ground-level noise walls
  as geometry (render-only today).
- **Tributaries and confluences** — see Deferred.
- **Coast roads carried on** — *done* (fix/garages-coast-pan, 2026-12-08, v17, user):
  a coast road that bent into a junction runs on along the shore to the next
  coast road within 700 m (`shorePromenade`, streets/promenade.ts); roads to
  the coast keep ending short of the water and cross it. A first cut (one
  promenade 100 m inland, every arterial ending on it) was rejected: no roads
  reached the coast. Same branch: one garage block per district, 400 m apart
  map-wide; right-drag pans, a trackpad pinch zooms the map only.
- **Window edge is no boundary** — *done* (feat/edge-overscan, 2026-12-08, v18, user):
  the sector generates on the window grown by 200 m and crops; edge blocks are
  whole blocks cut by the frame. Landmarks, the clinic, markets, garages and
  compounds stay off the margin; a district label sits over its blocks in the
  window (none under 4 ha). Found on the way: an infill sub-face out on a lake
  kept its water as a block (now clipped to land). Fitting sectors together:
  see "Neighbouring sectors fit together".
- **Unexplained short zeilen front** (found 2026-12-08, overscan re-roll v18) —
  P1 (REF.arcology) B6112: the middle slab's lot stops 10.2 m short of the
  facade end (R61.9 floor 10 m) and no building, lot, drive or piece edge the
  T26 check sees explains it; exempted by name in buildings.test.ts.
- **Other cases the overscan re-roll turned up** (2026-12-08, v18), each
  exempted by name in its test: S782 LOT26377 (B7310 rows) has no entry on a
  street edge or its drive; S782 park LMK146 has no path lot; the seed 18
  (arcology, 4 km) park ground has no plaza lot reaching a road (no road comes
  near its plaza); seed 20 2 km coastal frontage has a gap at 1946,1317.

## Cross-cutting

- **validate sweep finds (open errors on random maps).** Random maps report,
  they don't block (docs/TESTING.md); fix these or move them to warn:
  - R01 street S390 runs through water without a bridge:
    `npm run validate -- --seed 868470484 --size 4 --tags medium,coastal,sparse,balanced,lively,mixed,lakes,islands,piers`
  - R06 arterial A002-2 enters the plaza of ARC1:
    `npm run validate -- --seed 405110745 --size 2 --tags small,inland,sparse,corp-run,quiet,sprawl,river,arcology`
- **validate warn rules (test rework, 2026-12-14).** `validate` ships these
  sub-checks as `warn` because the generator cause is not local; each becomes
  an `error` once fixed (sweep1: 30 maps, `temp/test-rework/`).
  - R06 "arterial flank on a shore symbol" (9 of 16 hits on 9 maps): the
    `offShore` fold guard refuses a shift that bends the road over 100 deg
    (`shoreclear.ts:187`); 4 more are the unbridged thin crossing, 3 left over.
  - R03 "lots overlap" (REF: one 2.5 m2 sliver, under the 5 m2 tolerance;
    sweep2: 3 of 30 maps with filler `plaza`/`yard` lots overlapping a
    neighbouring filler or green lot, 124-777 m2; cause suspected, not traced:
    the filler pass in `lots/index.ts` may not clip against the other pieces).
    On seed 992816913 the lot overlaps were a symptom of an arcology ground
    laid over a rows block (fixed in `claimGround`: 33 lot warns gone), so the
    other two maps may share a cause; re-check them first. Buildings in two such filler lots inherit the overlap (R03 "buildings overlap" is a warn then; sweep 2026-12-15: `--seed 1482341997 --size 4 --tags medium,bay,packed,balanced,lively,sprawl,lakes,islands,piers,arcology,parkground`, BLD2147/BLD2148, 59 m2). Pools are exempt
    (drawn over their host lot).
  - R10 "does not cross/end on the highway" (sweep 2026-12-15, 1 map): replay
    `--seed 157762951 --size 4 --tags medium,bay,dense,corp-run,quiet,mixed,river,islands,piers,arcology,parkground`.
    Arterial A008 runs about 100 m along the highway at the river deck
    (offset under 16 m, three "under" crossings 9 m apart), so no point
    of it lies clear of the carriageway on the far side. Suspected: the
    arterial's snap to the highway bridge piece in `bridges.ts` or
    `shoreclear.ts`; not traced.
  - R18 "arterial ends N m from the highway and is no tee" (1 map): replay
    `--seed 1261052327 --size 4 --tags medium,bay,sparse,corp-run,lively,mixed,islands,piers,megablock`.
    A014 ends 6.4 m from the highway axis (inside the strip) 8 m from the
    window edge, where the highway leaves the window; no tee crossing
    recorded. Suspected: the strip-edge join of 956de66 or the overscan
    crop; not traced.
  - R18 "district has no streets" (1 map): replay
    `--seed 2054698264 --size 2 --tags small,bay,packed,balanced,normal,planned,river,lakes,islands`.
    D13 (industrial) is one dry 128 000 m2 perimeter block, no streets, no
    landmark: `infillFaces` left it unsplit although `tooBig` holds.
    Suspected: its cuts dropped by the stranded or twin rule; not traced.
  - R07 "turns more than 100 degrees" on streets (2 maps; arterials stay errors):
    replay `--seed 2054698264 --size 2 --tags small,bay,packed,balanced,normal,planned,river,lakes,islands`
    (S238, 106 deg) and `--seed 1356556780 --size 4 --tags medium,bay,packed,corp-run,quiet,mixed,lakes`
    (S635, 165 deg out-and-back spur beside ramp R008). The hairpin vertex is
    a graph junction, which `dropOutAndBack` keeps in place on purpose
    (`streets/graph.ts`); fix by splitting the street at the junction.
  - R03 "two green lots overlap" (seed 42, 2 km, coastal,small: one green lot
    of B0202 over four others): drawn alike, so warn; cause untraced.
  - R06 "alley enters the plaza of an arcology" (1 of 30 maps, final sweep 2026-12-15,
    pre-existing): `--seed 605809468 --size 2 --tags small,bay,packed,fringe,quiet,sprawl,river,islands,arcology,megablock`; cause untraced.
  - R06 "street ends at the highway" (2 of 30 maps, sweep 2026-12-15):
    S118 ends 25 m from the highway and 6.9 m from arterial A004, just past
    the rule's 6 m JOIN_M (`--seed 331841730 --size 2 --tags small,coastal,dense,corp-run,normal,mixed,arcology,parkground`:
    a join tolerance as wide as the arterial's half width would clear it);
    S576, a 30 m stub 12 m from the highway between two ramps, joins no
    road (`--seed 1560433156 --size 4 --tags medium,coastal,sparse,balanced,quiet,sprawl,river,piers,arcology,megablock`).
    Suspected: the street end pass does not know the highway strip or ramps;
    not traced.
  - R16 "lot is not at the entrance of its building" (1 of 30 maps, zeilen
    block): replay `--seed 1064621180 --size 2 --tags small,inland,packed,corp-run,lively,mixed,piers,arcology,parkground`.
    LOT01679 lies 2.3 m off the facade of BLD1108 (rule: 2.05 m for one
    building), on a turned row. Suspected: a zeilen parking strip placed
    from the unrotated box, or the rule's facade slack too tight on turned
    rows; not traced.
  - R06 "street enters the core of a megablock" (8 streets, 1 map, sweep
    2026-12-15): replay `--seed 236908199 --size 2 --tags small,coastal,packed,fringe,quiet,sprawl,islands,piers,arcology,megablock,parkground`
    (S126-S139, infill ids). Suspected: `infillFaces` gets the arcology
    plazas and ring bands as `cores` but not the megablock cores
    (`sector/generate.ts`, the `infillFaces` call), and its centre guard
    only skips the face that holds the centre.
  - R18 "ramp is named or a bridge" and "N ramps for crossings that need M"
    (1 map, same cause): replay `--seed 1899059556 --size 4 --tags medium,coastal,packed,corp-run,lively,mixed,islands`.
    Ramp R003 crosses water and `markWetSpans` bridges it into R003-b1 and
    R003-b2 (two extra ramps). Suspected: `bridges.ts` does not skip the
    ramp class.
  - R06 "deck crosses highway bridge" and R10 "deck is N m long" (1 map,
    same cause): replay `--seed 1889262722 --size 4 --tags medium,bay,sparse,corp-run,normal,sprawl,river,lakes,islands,piers`.
    Deck A010-b1 is 712 m long and crosses highway bridge H1-b1: an arterial
    that runs along a river beside the highway is bridged in one span.
    Suspected: `markWetSpans` joins wet spans of a road that follows the
    river; not traced.
  - R01 "road ends inside the shore symbol" (1 of 30 maps): replay
    `--seed 843098448 --size 2 --tags small,coastal,sparse,fringe,lively,mixed,arcology,parkground`.
    Arterial A008-1 ends 2 m from a beach with no road within 2 m: `clearShore`
    left the end uncut. Same family as the earlier non-idempotence fix
    (`shoreclear.ts` `clearShore` loop); not traced.
  - R18 "district with no streets": exempts street-poor land districts whose blocks are all unsplit faces (footprint <= 60 000 m2, the generator's first split gate).
  - R10 "deck end with no landing road within JOIN_M" (2 of 20 hits): a deck
    with no landing road, the gap to the neighbouring arterial end never
    joined (`bridges.ts` `markWetSpans`, then `shoreclear.ts`).
  - R19 shore structure (REF smoke, 2026-12-14): `join` "shore end in the open"
    (1 hit, REF.water I5630_1) and `over open water` (3 hits, REF.water
    I5630_0/_1): a 0.2 m sliver island whose shore puts water on both sides;
    `sliver` "water ring narrower than 1 m" (1 hit each on REF.bay and
    REF.planned): a hairline water ring left by the river/sea clip. Cause not
    local (hydro clip + island refine); `spike` has no hits and is an error.
  - R14 "land block street-sized" (1 hit, seed 1668926485 B1702): an untraced
    61 432 m2 face left whole (`generate.ts:134,147-158,321`).
  - R16 "parking entry with no street in reach" (31 hits on 14 maps): entries
    on highway-strip (13 of 27) and beach setback (9 of 27) block sides, which
    the lot stage counts as street sides (`layout.ts:404,858,1007`); 5 more
    untraced.
  - Unreplayable R18 error (sweep during the test rework): seed 435231721, size 2,
    tags not recorded; default tags give no hit. Rerun random sweeps to catch it again.
  - Warn by design: R02 block part (road point inside a block: 218 hits on the last 30-map sweep, suspected infill chords and faces with holes), R11, R12, R14 empty big blocks, R15.

- **Compound draw lost to highway** — highway-hugging largest corp block can waste a compound draw (falls back to normal lots); fix sketch: try up to 3 candidates per draw in a `fillLots` pre-pass without consuming rng.

- **Single tag-cloud UI** — present all tags as one cloud (as popular
  generator tools do) instead of labeled group rows; exclusivity and
  dependency rules (landform group exclusive, piers ⇒ water) enforced
  within the cloud. Pure UI change — the composable tag semantics
  already exist underneath.

- **App styling** — the UI currently has no design at all: components use
  ad-hoc inline `style={{…}}` props (KnobPanel, MapView, App, error
  boundary) and browser-default widgets. Replace with a proper stylesheet
  (plain CSS file is enough — no CSS-in-JS dependency) and give the app
  chrome an actual look (dark cyberpunk panel to match the neon theme,
  styled sliders/selects/buttons). Inline styles should survive only where
  values are computed at runtime (e.g. the map transform).

- **Browser and node models differ slightly** (found 2026-10-15) — the same
  params give ~1 % more buildings in the browser build than under vite-node
  (seed 42: 10166 vs 10043; block styles identical). Deterministic within
  each platform. Likely float/clipper differences between esbuild output and
  node; find the first diverging stage and pin it.

- **Lot pass perf** (2026-10-15) — the lot pass took seed 42 from 4.7 s to
  8.6 s (1.8×, measured on an idle host; fitBox search, strip trimming, road
  clearance per piece). Not a gate
  while the building passes keep changing; revisit once they settle.

- **Building pass follow-ups** (spec §7, 2026-10-15) — alleys and rear lanes
  for fabrics other than megablock; roof details beyond podium towers and
  sawtooth; parking stripes aligned per lot without the 5° rounding;
  landmark variants by flavour pack (e.g. shrine instead of church).
  - Bare block cores behind a shophouse ring (user, 2026-10-30, S42Q B2802
    "weird pink area"): the shophouse fabric builds one row along every
    street side and nothing behind it, so a 10.7 ha entertainment block
    keeps 5.6 ha of bare ground that shows the zone tint (print: pale
    pink). The 10 %-built re-lay does not fire because the rim is 30 %
    built. Fix with the rear lanes above: on blocks ≥ 2 ha, cut a lane
    behind the ring and lay the core with rows/sheds/courtyards, or split
    the block in the street pass.

- **Property fence lines on blocks** (user, 2026-10-16) — draw fence lines
  along property boundaries inside blocks, especially industrial ones, but
  not always around the whole block (gaps, gates, partial runs); residential
  areas get fences too (garden fences along lot lines). A fence is a thin
  detail line in the R32 details layer, drawn per lot from the lot polygon,
  with openings at parking entries and driveways.

- **Podium follows the block form** (user, 2026-10-16) — the podium fabric
  today is a rectangle 0.45-0.65 of the fit box; wanted: a podium that fills
  the buildable block outline (setbacks applied) with 1-3 towers on top, as
  in the user's reference picture. Candidate for phase B.

- **Apartment slabs (zeilen) look boring** — rethink the fabric in building
  phase B (slab shapes, stepped ends, balconies/entrances as details, mixed
  slab lengths, point blocks between slabs; user, 2026-10-19).

- **Supermarkets and discounters are missing** — seed 42 (with arcology) has
  one mall and no supermarket; the only big-box retail uses are superstore /
  wholesale market / mall, drawn by fabric odds (10 % of commerce blocks,
  deep arterial strips). Building phase B: a small-box use (hall of roughly
  1000–2500 m² with its own lot) placed by district demand in residential
  and commerce districts, the way the Stadtbergen reference has discounters
  next to the apartment slabs (user, 2026-10-19).

- **Estate access next to an aisle end** (wave B review, 2026-10-29) — the
  first access of an R61 block is drawn on a street side's chord, blind to
  the lots; on a merged gap lot (S42 B4804) the entry lands beside the lot's
  long side and the join runs a U along it. Rank the access point by the
  join it gets (fewest bends to the nearest aisle end) before drawing it.

- **Park towers without a lot** (Task 15b review, 2026-10-26) — a zeilen
  `parkTower` A11 tower that gets no R61 lot now flips its whole block
  underground (all or none); 5 of 12 no-lot blocks in the unit sweep. Give
  the tower its own single lot or a shared one with the nearest slab.

- **City styles from real references** (later round) — the generator should
  support a variety of real-world styles: German suburb (Stadtbergen: slabs +
  garage courts + single houses + a clinic park), Hong Kong, Chicago,
  Barcelona, as fabric mixes, block sizes, street grids and parking habits
  per style; user, 2026-10-19.

- **Highway strip rework** (user, 2026-10-16) — *done*,
  docs/specs/2026-12-02-highway-strip-design.md. Deferred from it: a second
  service lane behind the lots; elevated-highway looks; a showpiece across
  the frontage road; a stretch-length / extra setting in the UI; city-style
  strips; a modelled tower plinth.

- **Clinic drop-off drive** — *done* (feat/clinic-dropoff, 2026-12-07: a U-shaped 6 m drive from the street to a lane at the main facade round a green island, the building 18 m back; `dropoffLot` in landmark-table.ts, version 16. Skipped where the ground's front reaches no block outline within 40 m: S2268 B5907, whose front faces no street) (user, 2026-12-03): a 6 m driveway lot
  (existing `ParkingLayout` kind `driveway`) from the street to the clinic's
  forecourt plaza, ending in a drop-off loop around a small island in front of
  the entrance, so ambulances and pick-ups drive in, turn and leave. The
  parking lot keeps its own drive; the park paths stay at the back as the
  patients' exit to the park (one-park clinic block, fix/clinic-park).

- **Clinic park loses its main green lot** — *done* (fix/generator-bugs, 2026-12-07: parks keep a self-touching green whole, edge5 only when the split loses area) (found 2026-12-04, S2268
  B5907): the one-park block's big green lot (about 13900 m² from
  `parkContents`) and the ring outside the ground never reach the emitted
  lots; the block shows the clinic in a bare filler lot, F25's park share is
  0.19 (rule 0.4) and `F25 clinic` is red on S2268. The loss sits between
  `parkContents` and the model (landmarkLots' `taken` / filler cut, or `emit`
  dropping a non-simple ring). Add an F25 assertion that the clinic block's
  lots cover >= 98 % of its pieces. Probe: temp/cp-round/clinic2268.mts.

- **Two phase A rule failures left red on main** — *done* (fix/generator-bugs, 2026-12-07: snapStreets for B0202, path-length drive detours for seeds 28 / 34) (highway strip
  merge, 2026-12-04): T34 "parking at the entrance" on P1 B0202 (its
  footprint overlaps road S375 by 2-4 m after a clearance cut; the piece's
  setback inherits 5 instead of 7.5, so the right side is no street side and
  its drive reaches no street — the fix re-rolls every piece cut by a
  clearance strip) and on arcology seeds 24 B3244 (drive opens on a water
  edge), 28 B2504 and 34 B1905 (detour widths 90.6 / 93.5 over the bound).
  Pre-existing fabric weaknesses the v14 re-roll exposed; all pass on the
  pre-strip main by luck of the roll.

- **Node and Chromium roll different lots on the same seed** — *done* (fix/node-chromium-roll, 2026-12-07: engines disagree in the last bit of Math.sin / cos / atan2; the generator computes trig portably, src/gen/math.ts, version 15) (found
  2026-12-04): seed 10 gives 12580 buildings under node (tsx / vitest) and
  12831 in the built app; streets agree, the lot roll diverges. Suspects: V8
  Math.sin / cos / hypot differences between node and Chromium, the esbuild
  bundle vs the tsx transform, parameter resolution in the worker. Until it
  is found, uicheck scene points must be probed in Chromium (esbuild bundle
  and script in temp/gen-bundle.js, temp/cmp.mts of the strip worktree).

- **Highway strip leftovers** — *done* (2026-12-07: nit 13 closed without a
  change, the zeilen secondary-piece rule works and is tested; the clinic's
  front access is the drop-off above; the perf line is re-measured): a
  per-building piece hint for the
  zeilen secondary-piece rule (final review nit 13); the strip branch is
  about 25 % slower than main (see the perf line below); the rear-anchored
  clinic park paths get their front access from the drop-off item above.

- **More variety in what buildings actually are** (user, 2026-10-16) — the
  click popover names a use from fabric × zone × shape (`src/gen/lots/uses.ts`)
  with two or three names per cell, so whole districts repeat ("too many boat
  sheds"). Wanted: longer and more specific lists per cell, weights so the
  plain ones (warehouse, workshop, apartments) dominate and the specific ones
  (boat shed, cold store, multiplex) stay rare, zone-flavoured extras from the
  flavor pack, and a per-block or per-street theme so neighbours relate
  (a row of workshops, not a random draw per building). Ties in with the POI
  rework and the flavor packs.

- **Parking lot generator** (user, 2026-10-16) — *done* (docs/specs/2026-10-16-parking-design.md);
  v2 *done*, docs/specs/2026-10-18-parking-v2-design.md (strategy by land value; zeilen and
  blockfill lots, terrace end lots and lot volume are settled there).
  Follow-ups: street parking is not drawn; lots for landmark grounds come
  in phase B via `layoutParking`; a lot on the map border (S782) is exempt
  from the street-entry test; `carve`/`solids` has no unit test; deferred
  minors from the task reviews (parkingMode landmark skip left to the caller,
  vertex-only containment and whole-module asserts, half-metre side padding,
  driveway test and underground popover line not asserted, vacuous
  `if (lot)` and fallback tests, hall frontage up to 0.5 m over 0.8 F).
  Final review minors still open: M6, the sector describes print an
  unhandled `[vitest-worker]: Timeout calling "onTaskUpdate"` (all tests
  pass) — long synchronous generation (S782 `gen` plus `geo()`) starves
  the worker's RPC heartbeat; it shows in a single long `it` too, so it is
  not parking-specific. Split the per-seed work into separate hooks or
  tests, or raise the worker RPC timeout, before CI reads it as a failure.
  (I3, the flush-cut rings, was fixed in the final fix wave, not parked.)
  Parking v2 follow-ups (spec §7 and the build):
  - Lot size variety: p90/median target 4 (measured 2-3; T2 pins a floor of 2).
    Levers: truck yards on every industrial parcel, retail front lots actually
    reaching 3 ×, fewer one-module gap lots.
  - Truck yards on 30 of 83 industrial parcels with an employee lot, of 112
    industrial parcels in all (P1 = seed 42 with arcology, 2026-10-19): on
    most of the 53 misses neither the box behind the hall nor
    the one beside it touches a street at any size up to the piece rim (the
    hall stands off the back and side streets); the other side would add
    about 12 but is where a side-style employee lot sits. Needs a yard
    beside the employee lot on the front street, or halls placed towards
    a second street.
  - Parked-car marks along kerbs; a transit factor; an era factor.
  - Cyberpunk hooks: gap-site night markets, fenced half-empty industrial lots,
    dead-mall lots, stacker garages as tall windowless towers.
  - The villas amenity lot (a lot at a block with 3 or more non-housing uses)
    needs the uses known before layout; unreachable with today's `USES`.
  - Landmark grounds (phase B via `layoutParking`).

- **Template gate rejections (phase A)** (2026-10-15, updated 2026-10-16) —
  after the final fix wave (E4, A1 and E1 classes gone) the acceptance gate
  still drops 1-9 buildings per reference seed (P1 6, S42 3, S782 9, S426 1,
  S2268 8): A15/shophouse, B1/blockfill, A16 (rows, shophouse) and
  A4/perimeter. The lot falls back to its filler kind. Fix the templates so
  the gate catches 0; expose `fillLots` `rejected` for a ratchet (below).

- **Blocks over water** (2026-10-15) — block cutting lets a block lie in
  water (seed 782008753: B8227, B8232); the lot pass drops every building
  there, so the blocks stay empty. Cut the block by the shore or drop it.

- **Building pass deferred minors** (2026-10-15) — `fixtures.ts` imports
  vitest; holes from the offset union are dropped in `buildable`; hairpin
  reflex direction is arbitrary; clipper near-collinear retry needs a comment
  and a tolerance of about 0.5 m² (and other clip call sites check); E6 is
  null on tall boxes; A4 corner floor 10 × 10 vs the table's 20 × 20;
  `layout.ts` is large (split `wholeblock.ts`); `insetRing` point reflection is
  reachable via compound and infill; `forceStyle` test is weak; lots are drawn
  outside the land clip; interactive lots are one path per kind; the villas
  uicheck scene shows no pools; uicheck hard-codes 4000 m; the sparse-block
  water excusal could excuse a concave dry block. From the final review
  (2026-10-16): plaza and megablock fallback lots use the centreline block
  footprint, not the setback buildable (M5); `ring`/`unring`/`ccw`/`dist`
  are redeclared in five lots files and `simplified()` is copied into the
  sector test (M6); `generate.ts` drops `fillLots` `rejected`, expose it
  for a per-seed rejection ratchet (M9); the block style comes from the
  first piece, so a multi-piece strip block whose second piece drew sheds
  renders as frontage (M10); eight commit subjects on `spec/buildings` run
  over 72 chars, watch it on the next branch (M11).

- **Mobile-friendly generator** (user, 2026-10-15) — the generator UI has
  to work on a phone: touch pan/zoom on the map, knob panel as a drawer or
  bottom sheet, no hover-only affordances, sane layout under ~400 px wide.

- **Multi-language UI** — English first, German second. UI strings are
  externalized from day one (no hardcoded labels in components) so adding
  German is translation work, not refactoring. Generated map content
  (district/POI names) is flavor-pack territory, not UI i18n.

## Open questions

- Custom domain (sprawlforge.*) — Pages deploy exists now (`.github/workflows/deploy.yml`); decide.
- Community flavor packs — loading third-party pack JSON from file/URL.

- **Phase B leftovers** (T20 and the final fix wave, 2026-10-27).
  - Landmark layouts are fixed per kind; variants by flavour pack stay open.
  - Park variety (beyond the four ground types and the lobed ponds and the two park styles),
    street parking drawn and the city styles stay as listed in spec §7.
  - Ratchets re-pinned at the measured value with the cause `gap fix`:
    VISIBLE S782 / S426 / S2268, ROWRES_SHARE S42 / S2268, IND_SHARE
    S2268, CORP_SURF S782 D68. They mark where phase B raised the baseline;
    tightening them is a later pass.
  - SPARSE now counts fabric blocks only (S42 20, S782 54). Its earlier
    rise to 40 / 125 was the R57 park blocks.
  - The seed 42 / 500 street reds in `generate.test.ts` were caused by the
    four-type ground draw (embedded access re-traces the streets), not
    pre-existing:
    - The K road tests force a round ground.
    - The doubled pair is fixed: a second weld after the final prune.
    - Free ends, decay ends and roadless block sides are re-pinned to the
      re-traced network.
  - Red and untouched: the perf budgets (4 km 16.1 s, 6 km 41 s measured on
    a stalled, loaded machine; the gap fix measured 14.4 s and 40.6 s
    unloaded).
  - Refactor before the next round touches them:
    - Split `fillLots` along its three ground branches.
    - Split `estateDrives` (about 310 lines) along its steps a–f.
    - One helper each for the "estate drives, then cut the rest" sequence
      and for the `plazas` filter (index.ts, buildings.test.ts,
      generate.test.ts).
  - A join merged into a lot keeps its centreline in `paths` but no
    `pathKinds` / `pathLegs` entry, so a two-bend merged join escapes the
    zeilen two-bend check.
  - Untested:
    - R41 zone eligibility: a `zoneHit` unit test and a zone clause in T21.
    - The C4 park-ground trees in `Arcology.details`: an svg render test.
  - Dead-end street stubs (`-g` runs) are left at a district or park ground
    edge (seed 42: S112-g2, S248-g1, S292-g1, S326-g1).
