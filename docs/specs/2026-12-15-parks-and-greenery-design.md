# Parks and greenery: design

Date: 2026-12-15. Status: draft for the user's approval.
ROADMAP source: "Parks and greenery (user, 2026-10-13)".

## Intent

A reader should see at a glance where a district is green and where it is
not, and every green area should look used, not like empty ground. The
generator is drifting from "cyberpunk sector" toward "fictional city", and
the user is fine with that. A purely corporate sector is still a statement:
it gets only a few curated parks that the executives look at.

The user judges looks by eye: seed 42 first, then a few random rolls. The
round is built so the user can look at the map after each step.

## What the user said (2026-12-15)

**Seed 42 today, three crops:**
- **District park.**
  - The pavilion square reads as a football pitch.
  - The paths are all the same round curves and form a spiderweb.
  - At about 320 m across the park feels long and boring.
  - The green round the park's edge needs some trees and the occasional
    path, but not much.
- **Green between apartment slabs.** It should feel like a
  *Naherholungsgebiet*: trees and walkways, and where there is room a
  playground or a small pond.
- **Arcology ground.** For a company that treats people decently: a
  lunch-break space with kiosks, places to gather, ponds, pavilions and
  fountains. The big grey plaza circle is boring; that belongs to a later
  arcology redo (ROADMAP).

**General rules:**
- Where there is green there is usually something on it.
- Trees along some roads are in this round.
- Purely corporate sectors get only a few highly curated parks.

**References** (looked at on OpenStreetMap):
- **Englischer Garten, Munich:** loose curves, paths along water, a lake
  with a path round it.
- **Klinik-Park, Uniklinik Augsburg:** a big lawn, one pond, winding loops,
  and paths from the entrances to the building doors.
- **Wittelsbacher Park, Augsburg:** an irregular net of straight and
  slightly bent paths crossing at odd angles with no centre, wooded parts
  and open lawns, and one avenue of trees.
- **Siebentisch, Augsburg:** streams through woodland with paths along
  them, allotments and sports fields at the edge.
- **Olympiapark, Munich:** a park spanning two districts, crossed by a
  major road (the Georg-Brauchle-Ring).

Path styles wanted: all of them. Irregular nets, loops round the edge,
paths along water, the odd straight avenue, loose curves. Chaotic is fine.

## Goals

1. **Every green area is furnished.** This covers parks, slab greens,
   arcology grounds, leftover open green and the green at block edges.
   - Woods (tree clusters) and open lawns, not evenly spread dots.
   - Varied paths.
   - Water where there is room: a pond, a small lake, or a stream with a
     path.
   - Small structures: a pavilion as a small roofed building, kiosks,
     playgrounds and fountains.
   - Edge and setback greens get trees and only the occasional path.
2. **Organic parks.**
   - Outlines follow land, water and district borders, not a rectangle in
     a block.
   - Sizes range from pocket parks (one block) through neighbourhood parks
     (a few blocks) to now and then one big city park per map, which spans
     districts.
   - Arterials and the highway may cross a big park. The two sides join by
     a footbridge or underpass where the park is large enough.
   - Ordinary streets keep out of parks.
3. **Green along water.**
   - Some stretches of river and lake shore get a green strip with a path
     along the water.
   - City-centre canals get one only where they run through or past a
     park.
   - Quays, harbours and piers stay built up.
4. **Trees along streets.** Some arterials, some residential streets and
   park approaches are tree-lined. There are none in industrial areas or
   packed corporate cores.
5. **Green tag: barren / some / leafy.**
   - It scales the number and size of parks, the tree-lined streets, how
     dense the woods are, and how much leftover ground turns green.
   - "Some" is the default and today's level.
   - A purely corporate sector gets its few curated parks (formal,
     manicured) under every setting.
6. **New kinds of green.**
   - Allotments: small fenced plots with tiny sheds, at park edges and in
     residential areas.
   - Overgrown derelict lots: scattered trees and a broken outline, in
     slums and at the industrial fringe.

## Non-goals

- Labels for parks. They belong to the POI and label round.
- The arcology plaza redo. Add a ROADMAP line for the boring grey circle.
- Cemeteries beyond the existing landmark.

## Anti-goals (the round fails if)

- Everything looks the same: one recipe per kind of green. The standing
  rule is 4–6 distinct programmes per generated element; jitter is not
  variety.
- Parks look boxed in: rectangles inside one block.
- The city turns into countryside: green has to stay a contrast, not a
  wash.
- The phone crashes, or the desktop slows down noticeably.

## Constraints

- **Phone and map size.** Trees are many shapes.
  - Draw a group of trees as one outline with a few dots inside, not one
    circle per tree.
  - Count the new detail in the existing detail budget (`render/svg.ts`
    `detailCount`), so the phone keeps its raster mode. Never rewrite the
    map's HTML while panning.
- **Determinism.** The same seed and tags give the same map. Every new
  random choice draws from its own `hashSeed` stream, so that adding a
  feature does not reshuffle unrelated parts.
- **Version.** Bump `GENERATOR_VERSION` (19 → 20). Maps change
  noticeably, which is expected.
- **Testing follows `docs/TESTING.md`.**
  - New structure gets validate rules or fixture tests.
  - No pins or looks tests.
  - Every validate error rule must hold on the `REF` maps.
  - Rules worth adding:
    - no tree, path or structure on water or a road;
    - park furniture stays inside its green;
    - an ordinary street does not enter a park.
- **One heavy run at a time** in the devcontainer.
- **Metric units only.**

## Approaches (user picked A)

- **A. Reserve parks before the streets are traced (picked).**
  - Park regions are chosen first, with organic outlines from noise, land,
    water and district borders.
  - The minor street tracer treats them as obstacles, the way arcology
    plazas and megablock cores already are (`sector/streets.ts`, MINOR
    `obstacles`).
  - Arterials and the highway may pass through.
  - Gives organic parks that cross major roads. Changes every map.
- **B. Merge blocks into parks after the streets.**
  - Keeps the street stage untouched.
  - The outline stays blocky, and removed streets leave dead ends.
- **C. Fill whole blocks with park, streets keep running through.**
  - The cheapest option, but it is exactly the "boxed in" failure.

## Build order (each step viewable on its own)

1. **Furnishing.**
   - One furnishing step for every green area: woods and lawns, a path
     generator with the styles above, water features, and small
     structures (pavilion as a roofed building, kiosk, playground,
     fountain).
   - Each kind of green has its own set of programmes:
     - district park;
     - slab green (Naherholungsgebiet);
     - arcology lunch ground;
     - edge or setback green (trees, rare paths);
     - leftover open green.
   - Today's `parkContents` (`lots/parks.ts`), with its spine/star/web
     nets, is replaced or extended.
2. **Organic parks across blocks** (approach A), including green strips
   along water and the footbridge or underpass where a major road crosses
   a big park.
3. **Trees along streets.**
4. **The green tag** and the curated corporate parks.
5. **Allotments and overgrown derelict lots.**

## Left to the builder

- Exact programme recipes, tree-cluster shapes, path-net algorithm,
  thresholds for pond, playground and kiosk by area.
- How park regions are seeded (district centres, low land value, along
  water), and how a crossing arterial becomes a bridge or underpass.
- Theme colours for woods versus lawns in every theme, print included.
- How the existing park landmark (`landmark-sites.ts` `pickParks`,
  `parkCount`) and the arcology park ground fold into the new system.

## Settled after the builder check (my calls, 2026-12-15)

1. **Park regions in the data model.**
   - A park region is cut out of the faces it lies in. The part inside the
     region becomes its own block with style `park` (the style already
     exists); the rest stays normal blocks. The park outline is a block
     edge, not a road.
   - Later stages see an ordinary park block, not a hole.
   - Validate rules need no park exceptions beyond those for park paths
     (below).
2. **Version and REF maps.**
   - Bump `GENERATOR_VERSION` once in every step that changes the output.
     A bump is cheap: it only invalidates the disk cache.
   - The `REF` maps are fixed parameter sets, not pinned outputs. Nothing
     gets re-rolled; `ref.test.ts` just has to stay green after each step.
   - Step 1 leaves streets and blocks unchanged. Only the contents of green
     lots change.
3. **A major road crossing a park.**
   - The road graph is unchanged.
   - The footbridge or underpass is a park path element drawn across the
     road: a path piece with a bridge or tunnel marker, part of the park's
     furnishing.
   - "Nothing on a road" exempts that crossing element only.
4. **Green tag.**
   - A new group `green: ['barren', 'leafy']` in `TAG_GROUPS`; no tag
     means "some". It sets a `greenery` parameter (0..1, default 0.5) on
     `SectorParams`.
   - It reaches the URL and the tag UI the way the other groups do.
   - "Purely corporate" is derived, not a tag: corporate-zone districts in
     a sector with high `corpDominance` (the Corp-run tag) get only the few
     curated parks, under every green setting.
5. **What counts as a green area.**
   - Every lot of kind `green`, whatever made it: park, slab fabric,
     arcology ground, open ground, margin.
   - The making stage records which context it came from (extend `role`),
     and the furnishing step picks its programmes by that context. This is
     a small upstream change, not a classification pass.
6. **Performance budget** (measured on seed 42, 4 km, against main):
   - generation time at most +15 %;
   - detail count (`detailCount`, whole map) at most +30 %;
   - the phone keeps its raster mode, and uicheck's pan check stays clean.
7. **Allotments and derelict lots change land use.**
   - They are new block styles chosen in the lot stage (`allotment`,
     `derelict`) with their own lots.
   - They take a block from the normal fabric choice; they are not drawn
     on top of existing green.
