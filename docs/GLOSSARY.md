# SprawlForge glossary

What each word means in this project, from the biggest scale to the
smallest. Sizes are typical, not limits.

## The levels at a glance

| Level | Size | Tool | Status |
|---|---|---|---|
| **Metroplex** | ~32 × 32 km | Metroplex generator | not built (ROADMAP step 3) |
| **Sector** | 2, 4 or 6 km square | Sector generator: **the tool we build today** | live |
| **District** | a few hundred m to ~2 km, inside a sector | part of the sector map | live |
| **Block** | ~50–400 m, between streets | part of the sector map | live |
| **Lot** | one parcel of a block | part of the sector map | live |
| **Building** | one footprint on a lot | part of the sector map | live |
| **Battlemap** | tens of m: one building or street corner | Battlemap generator | not built (step 4) |
| **Node map** | abstract graph of places | Node map generator | not built (step 5) |

Each level's seed is a hash of its parent's seed and the child's id, so one
metroplex seed defines every sector, building and battlemap below it
(`docs/specs/2026-08-03-sprawlforge-design.md`, "Hierarchical seeds").

## Levels

**Metroplex**: the whole city. When built, it lays out the coast, rivers,
highways and arterials once, splits the city into sector-sized regions, and
links each region to the sector generator. Today a sector invents a private
"virtual metro" around itself (`metroSeed`) so its water and terrain have a
wider world to come from.

**Sector**: one square map of the city, 2 km (`small`), 4 km (`medium`) or
6 km (`large`) on a side. The current app (thomaslazar.github.io/sprawlforge) is the
**sector generator**: one seed plus tags gives one sector map. It
contains everything below.

**District**: a named area *inside* a sector, such as "Black Strip" or
"Neon Gardens", with one zone type (corp, residential, slum, industrial,
entertainment, docks). Ids look like `D13`. Districts drive the land value,
building fabric and POIs of their blocks.

> **Naming clash.** The 2026-08-03 design spec calls the metroplex's
> sector-sized regions "districts" (`hash(4711, "D07")` → sector seed). In
> the code and on the map, *district* means the named zone areas inside a
> sector. Recommendation: on the metroplex, call those regions **sectors**
> (a sector map is a sector), and keep *district* for the areas inside a
> sector. Until the metroplex is designed, "district" here always means the
> inside-a-sector meaning.

**Block**: land enclosed by streets (a face of the street graph). Ids look
like `B4107`. Each block has a **style** (building fabric), such as
perimeter, terrace, zeilen, bigbox, sheds, villas or park.

**Lot**: a parcel inside a block, with a kind: building, parking, plaza,
yard, green or pool. Ids look like `LOT12313`.

**Building**: a footprint on a lot, with a use ("Factory hall") and a
shape class (A2, A19 and so on). Ids look like `BLD2786`. Clicking one in
the app shows its popover.

**Battlemap**: a tabletop-scale map (1 m detail) of one building's interior
or a street scene, seeded from a sector's building id. Not built yet.

**Node map**: an abstract graph of locations and connections, such as a
corp network or a run plan. Not built yet.

## Things on a sector map

- **Highway**: the one grade-separated motorway through a sector:
  elevated, sunken or at ground level, with ramps and a **frontage strip**
  of drive-in blocks.
- **Arterial**: a main road between districts, wider than a street; the
  roads most likely to cross water on a bridge.
- **Street**: the local roads that cut blocks.
- **Bridge, deck**: a road segment over water, or a highway section over
  another road.
- **Promenade**: a road that follows the shore.
- **Landmark**: a one-off site with its own ground, such as a clinic,
  stadium, cemetery or supermarket (`LMK7`).
- **Arcology**: a city-in-a-building megastructure with its own grounds
  (`ARC1`).
- **Megablock**: a huge single housing block with an inner core.
- **Compound**: a walled corporate enclave.
- **POI**: a point of interest, such as a bar, clinic or HQ, shown as a
  marker with a name.
- **Zeilen** (German "rows"): parallel apartment slabs standing in open
  green, a block style.
- **Fabric**: how a block is built up; same as its block style.
- **Overscan**: the 200 m margin a sector generates past its edge and crops
  away, so the edge cuts blocks instead of closing them off.

## Water (from the water rebuild, `docs/specs/2026-12-09-water-rebuild-design.md`)

- **Hydrography**: all water of a metroplex as vector data, made once from
  the metro seed; sectors clip their water out of it.
- **Reach**: one stretch of river between two junctions; it has a width per
  point along its centreline.
- **Confluence**: where two rivers join. **Estuary**: a river mouth
  widening into the sea.
- **Shore type**: beach, rock, cliff, marsh (natural) or quay, basin
  (built).
- **Window search**: how the standalone sector tool picks where in its
  virtual metro the map frame sits, so the frame contains what the tags ask
  for (coast, bay, river, lakes, islands).

## Seeds, tags, versions

- **Seed**: the number that defines a map. Same seed and tags give the same
  map, always.
- **Tags**: the knobs in the URL and the panel (`coastal`, `medium`,
  `dense`, `river`, and so on).
- **Generator version**: bumped whenever the same seed would draw a
  different map (`GENERATOR_VERSION` in `src/gen/types.ts`).
- **Flavor pack**: the name tables and wording, such as generic cyberpunk
  or Shadowrun-ish.
- **Theme**: how the map is drawn: print (default), neon, blueprint,
  synthwave or tokyo night.
