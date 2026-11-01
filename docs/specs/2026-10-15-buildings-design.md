# Buildings: Lots, Shapes, Grounds, Landmarks — Design

Status: draft for review (sheet approved 2026-10-15). A1–A3 are universal (controller: a rectangle is the default everywhere; the zone/density factors of R23 would otherwise make notched fronts dominate dense commerce). Branch: `spec/buildings` (off `main` 5768aab).
Inputs: `docs/specs/2026-10-15-buildings-sheet.html` (catalogue ids A1–F23), `temp/buildings/investigation.md`.

## 1. Goal and scope

Buildings should read like a built city: footprints parallel to their street, closed street fronts where the
fabric has them, houses and villas in many shapes, towers that are towers, open ground that is visibly parking,
plaza, yard or green, and arcologies and landmarks that own their ground.

User rulings: "weird jagged edges which makes no sense for buildings" → none; rounded corners rare; round towers
exist; "only rarely do you have actual triangle houses. if at all they should be merged with the houses sitting
next to them. and if they are triangle then only if the house is actually bigger"; terraces and closed street
fronts; houses in more shapes and sizes, villas diverse; "tower like outcroppings and generally weirder shapes
... doesn't mean they look totally random" → composites from a fixed part list; arcology grounds "always
round-ish, some should just be big plots" and "one district be the arcology with buildings inside"; never two
identical arcologies on a map; parking lots and open spaces drawn. The user judges visually; every rule below is
a distance, angle, chance or weight.

Two phases, each its own plan, branch merge and review:

- **Phase A, lots and shapes** (§3): setback per side, lot strips, fit boxes, fabrics B1–B10 plus the existing
  styles, shapes A1–A23, composites E1–E6, fillers D1–D4, megablock hive inside the core, compound shapes
  fitted. No second clipping of a building, ever. `GENERATOR_VERSION` 9 → 10.
- **Phase B, grounds and landmarks** (§4): arcology grounds C1–C4, landmarks F1–F23 (station and rail yard are
  not in the catalogue; they belong to the transit round), flavour-pack names; amended 2026-10-20 with the
  zeilen rethink (§4.5), local landmarks and parks F24–F26 (§4.6), the `officepark` fabric (§4.7) and landmark and
  arcology lots via `layoutParking` (R48). Keeps version 10 if phase A has
  not been deployed when B merges, else 11.

## 2. Today's mechanisms (investigation, seeds A=42, B=782008753, C=426750495, D=2268324149)

1. **Second cut on corridors**: `corridorRects(road, w/2 + 6)` (generate.ts:454-459) and `subtractNoBuild`
   (lots.ts:204) cut every lot again, 4.5 m (street) / 9 m (arterial) deeper than the 6 m inset, as a staircase
   on curves: 72–75 % of all slanted edges.
2. **One rotated frame per block** (lots.ts:567, BSP 602) on 54–63 % non-rectilinear blocks: non-rectilinear
   footprints A 35.8 %, B 31.0 %, C 45.1 %, D 26.8 %; concave 17.7–25.3 %.
3. **No shape acceptance** (area ≥ 40 m² only, lots.ts:666): < 60 m² A 212, B 409, C 45, D 338; < 4 m wide 77 /
   190 / 19 / 147; triangles 49 / 127 / 37 / 72; up to 95 vertices.
4. **Notches** (10/35/50 %, lots.ts:285) and the 18–26 m **courtyard band** cut concave L/U/crescent pieces.
5. **Arcology plaza = no-build octagon** 16–27° off the lot grid: facets slice lots (A 5, B 11 incl. 2
   triangles); A's band has 1.29× the sector density.
6. **Megablock hive = whole face inset 6 m**: B has 34 of 79 cells outside the core (up to 70 m), spikes.
7. **Plaza/sheds** keep 1–2 BSP cells (median 6,100 m²), 181 of 418 B plaza blocks empty; **random fill** drops
   28 % of rows cells; **mitered insets** without a limit (lots.ts:157).

## 3. Phase A rules

### 3.1 Setback per block side

- R1. The block footprint is simplified at 2 m (`simplifyFace`) before anything else.
- R2. Each footprint edge gets one setback by what bounds it (edge midpoint within 2 m; several → the largest):
  street incl. frontage roads (9 m) 7.5 = 4.5 + 3 m sidewalk; ramp (8 m) 7.0; arterial and K ring (18 m) 12.0;
  sunken highway (32 m) 19.0; ground or elevated highway 26.0 = `STRIP_HALF` (spec choice: keeps today's
  shoulder, which `isStripBlock` relies on); water 5.0; window edge 0; landmark ground (plaza, arcology ground,
  megablock core) 6.0; anything else 7.5 (spec choice, as a street).
- R3. Buildable polygon: each edge line is offset inward by its setback; consecutive offset lines meet at their
  intersection, except at a reflex vertex, a vertex turning < 10°, or an intersection farther than 2 × the
  larger setback from the vertex: there both lines end on the vertex's angle bisector and are joined (two
  points). Self-overlaps go by a positive-fill union; pieces < 200 m² drop; each piece is lotted on its own.
  This replaces `insetRing`, `insetByClipping`, `corridorRects`, `subtractNoBuild` and the `noBuildStrips` input
  of `fillLots`; nothing is clipped afterwards.
- R4. A **side** is a maximal chain of buildable edges turning < 25° between consecutive edges and bounded by
  one road class; its **chord** joins its ends.

### 3.2 Lot strips

- R5. Frontage fabrics lay a strip of depth D (drawn per block, §3.4) behind every side, between the side and
  its inward offset at D; sides go in descending chord length, each strip trimmed by those already laid.
- R6. Strips are cut into lots perpendicular to the local edge (at a vertex: the bisector of the two normals) at
  frontage widths drawn per lot; gapped fabrics leave a drawn gap between lots as a filler lot.
- R7. **Corner lot**: at a convex corner with interior angle θ < 155°, the inner point is where the two offsets
  at D meet; its projections on both sides end the adjacent strips; the quad (corner, projection 1,
  inner point, projection 2) is the corner lot. At θ ≥ 155° (only where the road class changes) the strips just abut.
- R8. Whole-block fabrics use each buildable piece as one lot, chord = its longest side's chord.
- R9. Buildable area not covered by lots (the block interior) is one filler lot per piece.

### 3.3 Fit box and merge

- R10. **Fit box**: in the chord frame (x along, y inward), the largest-area rectangle inside the lot over a 1 m
  grid of x0 < x1, front edge on the innermost frontage point of [x0, x1], deepest that fits; ties → wider.
- R11. Every building is a catalogue shape fitted **into** its fit box (§3.6); a lot is never clipped.
- R12. **Merge**: a lot whose fit box holds no 6 × 8 m rectangle (either orientation) merges into the next lot
  on its side (the previous for the last); the union's fit box is recomputed. One merge per lot; a lot that
  still fits no shape becomes a filler lot (§3.8).

### 3.4 Fabrics (BlockStyle values) and layout parameters

| style | sheet | lot layout | D / size (m) | frontage (m) | gap (m) | shapes allowed |
|---|---|---|---|---|---|---|
| `perimeter` | B1 | strips, continuous | D 14–20 | 10–18 | 0 | A1–A3, A20; corner A4/A15/A16 |
| `terrace` | B2 | strips on 1–2 sides (R13), continuous | D 10–12 | 6–8 | 0 | A1 |
| `shophouse` | B8 | strips, continuous | D 20–30 | 6–8 | 0 | A1, A3; corner A15/A16 |
| `rows` | (today) | strips, gapped | D 15–30 (spec choice) | 12–30 | 2–6 | A1–A8, A10, A17, A20, A23 |
| `zeilen` | B3 | whole block, slabs (R14) | slab 12 × 40–80 | — | spacing 25–35 | A3 |
| `detached` | B4 | strips, gapped | lot depth 25–35 | 20–30 | 0 | A1, A2, A4, A20 |
| `villas` | B10 | strips, gapped | lot depth 30–40 | 25–45 | 0 | A1, A2, A4, A5, A6, A7, A10, A20 |
| `tower-park` | B5 | whole block, 1–3 towers | tower 24–36 | — | ≥ 20 apart | A2, A11, A12, A13, A14 |
| `podium` | B6, A19 | whole block | podium = fit box × 0.9; 1–3 towers 20–30 | — | — | A19 (towers A11/A12/A13 as details) |
| `bigbox` | B7 | whole block | hall = fit box × 0.5–0.7 at the rear | — | — | A1–A3, A18 |
| `sheds` | B7 | whole block, 1–3 halls in a row along the longest side | hall 30–80 per side | — | 8–20 | A1–A3, A18 |
| `plaza` | D2 | whole block, 0–2 buildings | building ≤ 0.4 × fit box per side | — | — | A11, A12, A14, A17, A21, A22, A23 |
| `garage` | F14 | whole block | 60 × 40, ramp spiral 20 / 8 as details | — | — | F14 |
| `strip` | (today) | strips along the frontage road, gapped | D 10–14 | 10–16 (spec choice) | 2–4 | A1, A20 |
| `megablock` | B9 | core hive + perimeter ring (R16) | hive BSP minCell 30, gap 2 | — | — | `hive` |
| `compound` | (today) | frontage grid inside the fence (R17) | lots 30–60 × ≤ 60 | — | 10 | A2, A3, A6, A9, A11 |

- R13. `terrace` builds on the longest side and on a side within 25° of antiparallel to it with chord ≥ 40 m;
  the rest is green (gardens).
- R14. `zeilen`: slab axis = longest side angle + twist 0–15°; centrelines 25–35 m apart; each slab the longest
  12 m-deep rectangle on its line inside the piece, capped at 80 m, dropped under 40 m.
- R15. `tower-park`/`plaza` buildings: up to 40 random tries each in the fit box, ≥ 20 m apart. `bigbox`: rear =
  fit box side away from the longest side; the front band is a parking lot, the rest yard.
- R16. **Megablock** core: a regular octagon of today's radius (`megaRadii`, 150–250 m), one edge on the block's
  longest-side angle, or (50/50, spec choice) the block-aligned rectangle of equal area; scaled down in 0.05
  steps until inside the piece inset by 26 m (6 m edge + 20 m perimeter depth); below 0.6 the core is the fit
  box of that inset. Hive: today's BSP (minCell 30, gap 2, jitter 0.3) in the core frame, cells intersected with
  the core only; a cell < 60 m² or not holding 6 × 8 m becomes plaza; alleys = the 3 longest cuts clipped to the
  core. The ring between the piece and core + 6 m is lotted `perimeter` from both boundaries. `Megablock.core`
  and `.footprint` both become this core.
- R17. **Compound**: fence and gate unchanged. Inside `insetOrLargest(footprint, 14)`, lots of frontage 30–60 m,
  depth min(60, fit depth), 10 m gaps along its longest side; the first 2–4 lots holding 20 × 20 m take a shape,
  the rest yard. Fewer than 2 → normal block, as today.

### 3.5 Fabric choice

- R18. **Sheet zone** of a block, from its district's `ZoneType` and its density class (today's `d = clamp01(0.6
  density + 0.6 neighbourhood − 0.1)`; sparse d < 0.35, dense 0.35 ≤ d < 0.65, packed ≥ 0.65, spec choice):
  `residential` → residential; `slum` sparse → fringe, dense/packed → mixed; `entertainment` sparse → mixed,
  dense/packed → commerce; `corp` → corp; `industrial` and `docks` → industrial. "centre" (landmarks only) =
  block centroid within 0.15 × sector size of the sector centre; "any" = every zone.
- R19. Weights (each row sums to 100):

  | sheet zone (density) | weights |
  |---|---|
  | residential sparse | detached 50, villas 20, rows 30 |
  | residential dense | perimeter 30, terrace 25, rows 25, zeilen 15, tower-park 5 |
  | residential packed | perimeter 50, terrace 20, zeilen 15, tower-park 10, podium 5 |
  | mixed sparse | rows 50, detached 30, shophouse 20 |
  | mixed dense / packed | perimeter 40, shophouse 25, rows 20, podium 15 |
  | commerce | perimeter 30, shophouse 20, podium 25, plaza 10, garage 5, bigbox 10 |
  | corp | podium 40, tower-park 30, perimeter 20, plaza 10 |
  | industrial | bigbox 50, sheds 35, rows 15 |
  | fringe | detached 40, villas 15, sheds 25, rows 20 |

  Phase B (R60): `officepark` joins the as-built rows `corp` (10, taken from shophouse 45 → 35) and `corp packed`
  (5, from shophouse 30 → 25).

- R20. **Coherence**: on a 500 m lattice each cell has a value `hash(seed, 'fabric', i, j)` in [0, 1)
  (unsmoothed). A block's draw u is its cell's value with probability 0.6, else a fresh `'fabric'` rng draw; u
  picks by cumulative weight in row order (spec choice: a mixture of two draws from the same weights keeps the
  shares exact while blocks in one cell agree ≥ 60 % of the time).
- R21. Forced first: ring-access arcology plaza block → `plaza` without buildings; megablock; compound pick;
  `isStripBlock` → `strip`. A whole-block fabric whose minimum fit box (zeilen 40 × 24, tower-park 50 × 50,
  podium 40 × 40, bigbox 50 × 40, sheds 40 × 30, plaza 20 × 20, garage 66 × 46) does not fit falls to the next
  lower weight of its row that fits, finally `rows`. `courtyard` retires (`perimeter` replaces it).
- R22. A non-ring arcology plaza is cut out of its face before R1; its edges are landmark ground edges.

### 3.6 Shape catalogue

Template = polygon built in a w × d box (w along the chord, d inward), parameters in metres. Aspect = d / w.
Rarity weights: common 1, uncommon 0.35, rare 0.08.

| id | shape | template rule | aspect | min w × d | zones | density | rarity |
|---|---|---|---|---|---|---|---|
| A1 | rectangle | full box | 0.5–2.0 | 6 × 10 | any | any | common |
| A2 | square | full box | 0.85–1.15 | 10 × 10 | any | any | common |
| A3 | long slab | full box | 0.15–0.4 | 30 × 10 | residential, mixed, commerce, corp, industrial | dense, packed | uncommon |
| A4 | L | arms clamp(0.35 min(w,d), 8, 16), open corner at the rear | 0.7–1.4 | 20 × 20 | residential, mixed, commerce | dense | common |
| A5 | U | legs clamp(0.3 w, 8, 14), base clamp(0.35 d, 8, 14), open to the rear | 0.6–1.2 | 26 × 22 | residential, mixed, corp | dense | common |
| A6 | T | front bar depth clamp(0.3 d, 10, 16), centred stem clamp(0.3 w, 8, 16) | 0.6–1.2 | 24 × 20 | commerce, corp | dense | uncommon |
| A7 | H | legs clamp(0.25 w, 8, 14), centred bridge clamp(0.3 d, 8, 14) | 0.6–1.2 | 30 × 24 | residential, commerce | dense | uncommon |
| A8 | comb / E | front spine clamp(0.25 d, 8, 14), 3 wings clamp(0.18 w, 8, 12) at ends and centre | 0.4–0.8 | 40 × 20 | residential, mixed | dense | uncommon |
| A9 | courtyard ring | wall clamp(0.25 min(w,d), 8, 14), hole ≥ 10 × 10 as `details` outline | 0.6–1.2 | 36 × 36 | mixed, commerce | dense, packed | common |
| A10 | open courtyard C | A9 with the rear wall removed | 0.7–1.2 | 30 × 28 | residential, mixed | dense | uncommon |
| A11 | point tower | square, 45° chamfers clamp(0.2 side, 3, 6) | 0.85–1.15 | 18 × 18 | corp, commerce | dense, packed | common |
| A12 | round tower | circle Ø min(w, d) | 1 | 16 × 16 | corp, commerce | packed | rare |
| A13 | oval tower | ellipse | 0.55–0.75 | 24 × 16 | corp | packed | rare |
| A14 | cross / plus | arms clamp(0.33 min(w,d), 10, 16) | 0.85–1.15 | 30 × 30 | corp, commerce | dense, packed | rare |
| A15 | trapezoid corner | the corner lot quad (R26) | — | area 150 m² | mixed, commerce | dense, packed | uncommon |
| A16 | triangle (flatiron) | R26 | — | area 1500 m² | commerce, corp, mixed | packed | rare |
| A17 | rounded rectangle | corners r = min(6, 0.2 min(w,d)) | 0.5–1.0 | 24 × 18 | commerce, mixed | dense, packed | rare |
| A18 | sawtooth shed | full box; teeth every 8 m parallel to the short side as `details` | 0.4–2.5 | 24 × 24 | industrial | sparse, dense | common |
| A19 | tower on podium | podium full box; 1–3 towers as `details` | 0.5–2.0 | 40 × 40 | commerce, corp | packed | uncommon |
| A20 | notched rectangle | square notch clamp(0.25 min(w,d), 6, 10) at a rear corner | 0.6–1.6 | 18 × 18 | residential, mixed, commerce | dense | common |
| A21 | D-shape | semicircle r = d / 2 on one short end | 0.45–0.75 | 30 × 18 | corp, commerce | dense, packed | rare |
| A22 | stadium | semicircles on both short ends | 0.25–0.45 | 50 × 18 | corp | packed | rare |
| A23 | big-radius rounded rect | corners r = clamp(0.25 min(w,d), 6, 10) | 0.6–0.9 | 30 × 24 | commerce, corp | dense, packed | rare |

- R23. **Choice**: among the fabric's shapes (§3.4) whose min size fits, weight = rarity × zone factor (1 if the
  sheet zone is listed, else 0.15) × density factor (1 if listed, else 0.3) (spec choice: unlisted pairs stay
  possible but rare, so no fabric runs out of shapes); mirrored with chance 0.5.
- R24. **Sizing** (sizes snap to 1 m, feature parameters to 2 m): continuous fabrics take width = fit width
  (party walls touch), depth = 0.9–1.0 × fit depth, front-aligned, aspect ranges not applied. `detached` sides
  10–16 m, `villas` 14–22 m, both offset randomly sideways and 0–6 m back. Other gapped fabrics: width in
  [max(min w, 0.5 fit w), max(min w, 0.85 fit w)], front-aligned. Depth = width × aspect drawn in range, clamped
  to [min d, fit depth]; a clamp outside the aspect range redraws the shape (3 tries, then A1 at 0.85 × fit
  box).
- R25. Circles are polygonised at 24 segments, arcs proportionally (semicircle 12, quarter 6). A11, A12, A13,
  A15, A16, A17, A21, A22, A23, composites with a bay, `hive` cells cut by an octagon edge and F buildings are
  the **curved or slanted set** for the tests.
- R26. **Corner rule** (corner lots of R7, every fabric, overriding the §3.4 lists): 80° ≤ θ ≤ 100° →
  `perimeter` fills the lot with A4 (arms D), others fit normally; 50° ≤ θ < 80° or 100° < θ < 155° → A15 = the
  corner quad itself (continuous fabrics) or a normal fit (gapped); θ < 50° → A16 if the lot area ≥ 1500 m²
  (corner blunted by a 4 m cut perpendicular to the bisector, legs L = min(70 m, leg length)), else a plaza
  filler. No other footprint has 3 vertices.

### 3.7 Composites

- R27. Chance per lot to make the building a composite: `villas` 0.5, `detached` 0.3, blocks in sheet zone corp
  or commerce 0.25, industrial 0.3, all others 0.1 (first match in this order). The composite is drawn by rarity
  among the E entries whose zone list holds the block's sheet zone and whose body, shrunk by the parts'
  overhang, still fits; none → no composite. Continuous fabrics only take E3 and E5 (inside parts only).

  | id | body | parts (on a 2 m grid, every part ≥ 6 m, all inside the fit box) | zones / density | rarity |
  |---|---|---|---|---|
  | E1 | A1 or A2, ≤ 16 m | 1 corner tower 6–14 m square at a front corner, half outside the body | residential, fringe / sparse | uncommon |
  | E2 | A4 | 1 garage annex 6–8 × 6–10 flush on a side | residential, fringe / sparse | uncommon |
  | E3 | A3 | 2 roof towers 6–14 m square inside the body | corp, commerce / dense, packed | uncommon |
  | E4 | A1, A2 or A20 | 1 semicircular bay, Ø 0.3–0.5 × front width, ≤ 16 m, on the front | corp, commerce / dense, packed | uncommon |
  | E5 | A2 | 2 stepped squares 0.8 and 0.6 of the side, offset to one corner, inside | corp / packed | rare |
  | E6 | A1, A3 or A18 hall | 1 head building 16–20 × 12–16 flush on a short side | industrial / sparse, dense | common |

- R28. A part inside the body is an inner outline (`details`); a part outside is unioned into the footprint
  (rectilinear union of axis-aligned rectangles; the bay arc stays an arc).

### 3.8 Fillers

- R29. Fillers: `parking` (bigbox apron, `garage`, commerce/industrial leftovers), `plaza` (corp/commerce
  leftovers, corner fillers, `plaza`, `podium` margin, hive leftovers), `green` (block interiors, gaps and
  gardens in sheet zones residential and fringe, `terrace`, `zeilen`, `detached`, `villas`, residential
  `tower-park`), `yard` (everything else), `pool` (villas, chance 0.4 per lot, 4–6 × 8–12 m, ≥ 3 m from house
  and lot edge; the only lot allowed inside another).
- R30. A lot's `kind` is `building` when its open ground is < 15 % of its area, else its filler kind.

### 3.9 Model changes (types.ts)

```ts
export const GENERATOR_VERSION = 10
export type BlockStyle = 'perimeter' | 'terrace' | 'shophouse' | 'rows' | 'zeilen' | 'detached' | 'villas'
  | 'tower-park' | 'podium' | 'bigbox' | 'sheds' | 'plaza' | 'garage' | 'strip' | 'megablock' | 'compound'
  | 'blockfill' // user review: dense cores as one built mass split by party walls ('B1', 'B1T' with towers)
export type LotKind = 'building' | 'parking' | 'plaza' | 'yard' | 'green' | 'pool'
export interface Lot { id: string; blockId: string; poly: Pt[]; kind: LotKind; buildingIds: string[] } // id 'LOT00001'
// Building gains: shape: string ('A1'..'A23' | 'E1'..'E6' | 'hive' | 'F1'..'F23'), lotId: string, details?: Pt[][]
// SectorModel gains: lots: Lot[]
// shared with phase B (lots.ts):
export interface FitBox { origin: Pt; angle: number; w: number; d: number }
buildable(footprint: Pt[], setbacks: number[]): Pt[][]
frontageLots(piece: Pt[], fabric: BlockStyle, rng: Rng): Pt[][]
fitBox(lot: Pt[], chord: [Pt, Pt]): FitBox
fitShape(id: string, box: FitBox, rng: Rng): { footprint: Pt[]; details: Pt[][] }
```

New rng streams `'fabric'`, `'lots'`, `'shapes'`, `'composites'`; `'buildings'` and `'notches'` retire.
`Block.alleys` is filled for megablocks only. Footprints are counter-clockwise, no repeated closing vertex,
collinear vertices removed except arc points.

### 3.10 Rendering (svg.ts, themes)

- R31. Lot layer after the district fills, before compounds and buildings: one `<path data-lots="<kind>"
  data-count=N>` per kind except `building`, both modes, fill `theme.lot[kind]`; above it, parking lots grouped
  by chord angle rounded to 5° get one path per group filled with that angle's `<pattern>` (0.3 m lines every
  2.5 m, `theme.lot.stripe`).
- R32. Details layer right after the buildings: one `<path data-details>`, fill none, `theme.building.stroke`,
  width 0.5, `vector-effect="non-scaling-stroke"`.
- R33. All five themes gain `lot: { parking, plaza, yard, green, pool, stripe }`; green is a distinct green tint
  in each, print included.
- R34. Building batching is unchanged (per district interactive, per building static); hive/strip stay put.

### 3.11 As built (phase A)

Decisions the plan pinned where the spec was open:
- Setback lookup: an edge's class comes from its midpoint (roads within 2 m via `RoadIndex`, highway by `levelAt`/`nearestT`, water 3 m outward, window, landmark ground); several: the largest; none: 7.5 m.
- Positive-fill union: `clip.ts` `unionPositive(ring)` (FillRule.Positive, no reorientation); `buildable` makes the ring counter-clockwise first.
- Sides of a piece: each buildable edge takes the setback of the footprint edge whose offset line holds its midpoint (+-0.05 m); chains break at turns >= 25 degrees and at setback changes.
- Strip cutting: widths drawn along the arc length; a rest >= the minimum width is the last lot, a smaller rest widens the previous one; single-edge lots of an untrimmed strip are quads, the rest go through `clip.intersection`.
- Fit box search: chord-frame cross-section sampled at every 1 m and at every vertex x; O(G*V + G^2); lots wider than 120 m use a 2 m grid, then refine.
- Acceptance gate in `index.ts` (`fitbox.ts` `accepted`): drops any building with a non-arc edge < 3 m, T5 width < 6 m or area < 60 m2; its lot becomes its filler kind. Floors take a 1e-6 tolerance (a rotated 6 x 10 m A1 comes back at 59.99999 m2, an exact 3 m edge at 2.99999 m).
- T4 clarification (arc runs): an edge under 3 m is an arc edge when both ends are arc points (turn <= 15.5 degrees), or one end is an arc point and the neighbouring edge on that side is an arc edge (the first and last edge of a bay that meets a straight front). T4 and the gate share this rule (`arcEdges`) and the 3 m floor's 1e-6 tolerance.
- Curved-or-slanted set (R25, T9 exclusion): B1/B1T, A19 (its podium may be a D, stadium or rounded template) and E4 (the bay) added.
- Continuous fabrics: building depth 0.6-1.0 x fit depth (R24 says 0.9-1.0), a ragged back line (user review, D11).
- Frontage ranges widened about 25 % (user review): perimeter 8-22, terrace 5-9, shophouse 5-10, rows 10-36 (§3.4: 10-18, 6-8, 6-8, 12-30); the rows gap (2-6 m) is drawn once per block.
- Fabric weights: separate `commerce packed` and `corp packed` rows (§3.5 has one row per zone); corp has no perimeter; `blockfill` MIN_FIT 30 x 30.
- Megablock: pieces other than the main one are laid out as `rows`.
- Static export (R34 deviation): A19 podiums are merged into one `data-podiums` path, not a per-building `<polygon data-id>`.
- Fabric order: cumulative draw in the R19 row order; R21 fallback by descending weight, then `rows`.
- Arcs polygonised per R25 (24 per circle, 12 per semicircle, 6 per quarter; ellipse 24).
- Whole-block lots: each buildable piece is one lot; `bigbox` splits into `parking` (front) and `yard` (hall).
- Strip fabric only on sides with setback 7.5 m; the rest of the piece is one `yard`.
- Megablock: hive BSP fills the whole buildable piece (user ruling below); cells failing the gate become `plaza`; `Megablock.core` and `.footprint` are the buildable.
- Garage (F14): 60 x 40 front-aligned, details circles O 20 and O 4, lot `parking`.
- Parking stripes: angle = longest lot edge rounded to 5 degrees.
- `Block.alleys` filled for megablocks only; the generic alley path in `svg.ts` is gone.
- Kept from `lots.ts`: `SIDEWALK`, `insetRing`, `insetByClipping`, `insetOrLargest`, `longestEdgeAngle`, `clipSegmentToRing`, `isStripBlock`, `isLandmarkBlock`.

User rulings made during implementation (2026-10-15):
- Podiums hatched and towers solid in the building fill (V3).
- Fabric weights lowered for podium and perimeter (freed weight to rows/terrace/shophouse).
- Podium template 0.45-0.65 of the fit box capped at 90 m, with 1-3 towers of 20-30 m placed anywhere.
- Megablock: the hive fills the whole block again (the old chaotic look).
- Coherence 0.6 -> 0.4.
- Rear rings of buildings in dense interiors (4 m lane).
- New `blockfill` fabric (party-wall mass with lightwells, B1/B1T).
- Vacant lots and no identical neighbours (0.15/0.05/0.02).
- Tower-park count = clamp(round(fit area / 3000), 2, 8), towers 12 m apart.
- Arcologies without a ring road keep a built ring only 8 %; otherwise open grounds (`plaza` lot).
- Highway strips 14-30 m deep, 15-60 m wide, skewed wide; deep strip blocks may draw sheds/bigbox; no hall > 120 m (bigbox over a 171 m fit box takes sheds); strip blocks never empty.
- Plaza blocks hold 1-2 pavilions, never 0.
- Sparse-block guard: a block >= 0.5 ha under 10 % built is re-laid with sheds/rows, then perimeter (gap fix 2026-10-26; never on arcology blocks); a block where every fabric builds nothing is laid as open ground, one `green` lot over the piece, and the empty-block check counts it as laid (S42 B5201: a 10 m bent sliver between water and an arterial).
- R22 plaza outset fallback 6 -> 4 -> 2 -> 0 m on tight pieces.
- T8 road-clearance tolerance: setback - 2 m simplification budget.
- T7 cross-block overlap excusal (FACE_LAP ratchet) for overlapping block faces.
- Perf is not a gate while the passes keep changing ("i expect the performance to drop if we do the other passes").
- D0 clipper2-js fix: `getIntersectPoint` returned input vertices by reference; `clip.ts` wraps it with a copy.

Measurement (vite-node, dev container, timings unreliable under load; before = main 5768aab, after = this branch; non-rectilinear excludes arc/slanted catalogue shapes after, > 8-vertex footprints before):

| seed | buildings before / after | cover % | non-rect % | < 60 m2 | min width < 6 m | triangles non-A16 | hive cells outside core | gate rejections |
|---|---|---|---|---|---|---|---|---|
| P1 (app tags) | 4780 / 10368 | 34.8 / 30.2 | 49.1 / 0.0 | 213 / 0 | 1094 / 0 | 45 / 0 | 0 / 0 | n/a / 37 -> 6 |
| S42 | 3394 / 10042 | 32.0 / 28.5 | 53.8 / 0.0 | 173 / 0 | 956 / 0 | 45 / 0 | 0 / 0 | n/a / 75 -> 3 |
| S782 | 13858 / 40242 | 34.6 / 30.5 | 43.4 / 0.0 | 409 / 0 | 2883 / 0 | 116 / 0 | 0 / 0 | n/a / 306 -> 9 |
| S426 | 1840 / 4310 | 35.0 / 32.3 | 55.4 / 0.0 | 45 / 0 | 394 / 0 | 34 / 0 | 0 / 0 | n/a / 37 -> 1 |
| S2268 | 8054 / 15017 | 39.3 / 32.6 | 37.3 / 0.0 | 338 / 0 | 1461 / 0 | 64 / 0 | 0 / 0 | n/a / 156 -> 8 |

Gate rejections (x -> y): before and after the final fix wave (arc-run rule, 1e-6 floors, E1 overhang >= 4 m), which removed the E4, A1 and E1 classes; buildings after it P1 10399, S42 10127, S782 40537, S426 4345, S2268 15165. The residue (1-9 per seed) is A15/shophouse, B1/blockfill, A16 and A4/perimeter; left for a template fix.

Median area per fabric, lots per kind and area share, fabric mix per sheet zone and P1 timing were not measured in phase A beyond the P1 median (HEAD 8648 ms vs main 4700 ms, idle host, 1.8x). With the plain > 8-vertex filter non-rectilinear reads 1.8-2.5 % (S426 2.50 %), above the 2 % target; the table uses the catalogue exclusion.

Known:
- Template gate rejections: the gate still drops 1-9 buildings per seed (A15/shophouse, B1/blockfill, A16, A4/perimeter); the lot falls back to its filler kind (ROADMAP).
- Packed draws fewer buildings than dense (12643 / 16813 / 16336 sparse/dense/packed) because packed fabrics are larger masses; the density test compares built coverage (0.2449 / 0.2972 / 0.3111).
- Browser and node models differ by about 1 % for the same params (ROADMAP).
- S782 blocks B8227 and B8232 lie over water and stay empty (ROADMAP).
- The compound scene reads weakly until phase B grounds it.

## 4. Phase B rules

Note for the phase B plan (parking spec P16): landmark grounds (F15 mall, F16 stadium, F17 arena, F21 datafort, F23 droneport) and arcology grounds call `layoutParking` from `src/gen/lots/parking.ts` instead of drawing parking rectangles. Parking v2: they size their lots by v2 demand (`demandOf`, the landmark's use) and the block's `landValue`, laid out with `layoutParking`. The mall (F15) takes the retail front-lot rule, and a land value of 3 or more hides it. Amended 2026-10-20: R48 fixes the areas and `front` edges and withdraws the land-value hiding.

### 4.1 Arcology grounds (C1–C3)

- R35. Each arcology draws a ground type first, stream `('landmarks', 'ground')`: `round` 30, `square` 25,
  `district` 20, `park` 25 (amended 2026-10-20, was 40/35/25 without `park`); a `(design, ground)` pair already
  in the sector walks on round → square → district → park → round. Access follows from the ground (R36–R38,
  R47); the `(design, access)` walk applies to `round` only. `Arcology` gains `ground: 'round' | 'square' |
  'district' | 'park'`; `plaza` becomes the ground polygon. The `parkground` tag (amended 2026-10-22, user: "a tag that
  forces parks creation"; free tag, KnobPanel "Park ground", `TAG_EFFECTS.parkground = { arcologyGround: 'park' }`)
  forces `park` for every arcology of the sector; the ground draw is still consumed so the later streams keep their values.
- R36. `round` (C1): today's access draw, ring shape circle or octagon, plaza octagon r + 40, cut per R22.
- R37. `square` (C2): access `ring`, ring shape `square` with 30 m corner radius (spec choice, was 0.3 r);
  ground = square of half side r + 40 on the field angle; the design footprint shifted min(0.25 r, 30 m) along
  the ground's x axis (side drawn); 1–2 annexes (A3 or A11 by rarity) in the far band, ≥ 10 m from the tower's
  bounding circle, ≥ 6 m inside the ground edge; rest plaza.
- R38. `district` (C3): access `embedded`. Between `toBlocks` and `markWetSpans` the arcology claims every block
  with centroid within r + 200 m in the arterial/highway/water face holding the centre; ground = union of their
  footprints (largest ring, no holes). Streets ≥ 50 % inside are removed; crossing streets are cut at the edge,
  outside pieces < 30 m dropped. Contents: design footprint at the centre; 3–6 annexes (A3, A21, A11, A22 by
  rarity, §3.6 sizes, 40 tries each, ≥ 20 m from tower and each other, ≥ 6 m inside the edge, aligned to the
  ground's longest side); plaza within r + 60, green beyond; 4 m walkways tower → annex as plaza lots cut out of
  the green.
- R39. The R22 edge is a side like any other (setback 6), so lots align to the ground without wedges; a
  whole-block fabric drawn there becomes `perimeter` (spec choice) so the ground gets a built front.

- R47. `park` (C4, user 2026-10-20: "an arcology inside a park with one main road going to it"): access
  `embedded`. The ground is claimed exactly as R38 (blocks with centroid within r + 200 m in the face, streets
  ≥ 50 % inside removed, same fallback to `round` when no block is claimed); `BlockStyle` `'arcology'`.
  Contents: design footprint at the centre; plaza only within r + 30 (24-gon); 2–4 annexes (R38's list and
  rules: 40 tries each, ≥ 20 m from the tower and each other, ≥ 6 m inside the edge) standing in the green;
  **one drive**: a 6 m `plaza` strip on the straight line from the centre to the nearest point of the nearest
  arterial centreline (no arterial within 600 m of the centre: the nearest street), clipped to the ground,
  minus the tower; 4 m walkways from the drive to each annex (shortest straight line to the drive's
  centreline); one visitor lot per R48 where the drive meets the ground edge; the rest is park ground with the
  R58 contents (paths, pond, trees; no pavilion). No other street enters the ground.

### 4.2 Landmarks (F1–F23)

- R40. Count: sector ≤ 2 km 1, ≤ 4 km 2, larger 3. Per slot a kind is drawn by rarity (common 1, uncommon 0.35,
  rare 0.08, very rare 0.02 (spec choice)) among kinds with an eligible block; each kind at most once (spec
  choice), so one stadium at most. Stream `'landmark-grounds'`; picked after `selectCompounds`.
- R41. Eligible block: in the kind's zones (residential → residential; mixed → slum, entertainment; commerce →
  entertainment; corp → corp; industrial → industrial, docks; fringe → slum, residential (spec choice); centre,
  any per R18); not arcology, megablock, compound or strip; ≥ 300 m from other landmark and arcology centres
  (spec choice); fit box (R10) holds the ground in either orientation. Nearest first to the area-weighted
  centroid of that zone's blocks.
- R42. Style `landmark`: the ground rectangle centred and aligned in the fit box, contents per the table (m),
  open ground = the filler, the rest of the block yard; elements < 60 m² are `details`. F14 is phase A's
  `garage` fabric, not drawn here.

  | id | kind | ground | buildings | details | filler | zones | rarity |
  |---|---|---|---|---|---|---|---|
  | F1 | church | 40 × 70 | nave 18 × 50 + transept 34 × 12 + apse r 9 + tower 10 × 10, one union | — | plaza forecourt 40 × 14, green | mixed, residential | uncommon |
  | F2 | cathedral | 60 × 120 | F1 scaled 1.5, two 15 × 15 front towers | — | plaza forecourt 60 × 40 | centre | rare |
  | F3 | temple | 50 × 50 | octagon 30 across | — | green | residential | uncommon |
  | F4 | mosque | 50 × 80 | hall 40 × 40 | dome Ø 20, minaret Ø 6, courtyard wall 40 × 30 | plaza | mixed | uncommon |
  | F5 | cityhall | 80 × 80 | U 70 × 50 open to the street | — | plaza | centre, commerce | rare |
  | F6 | theatre | 60 × 100 | horseshoe 40 + stage house 30 × 30 + foyer 40 × 12, one union | — | plaza 60 × 30 front | commerce | rare |
  | F7 | museum | 90 × 60 | slab 80 × 20 + two 20 × 20 end wings | trees 2 m dots | plaza | commerce, corp | rare |
  | F8 | campus | 120 × 100 | comb 90 × 50 (A8), three 20 × 20 pavilions | 4 m paths | green | mixed, residential | uncommon |
  | F9 | prison | 130 × 100 | hub 20 × 20 + five 12 × 40 radial wings | wall 120 × 90 and a second 6 m inside | yard | fringe, industrial | rare |
  | F10 | powerplant | 120 × 80 | box 60 × 40, two cooling towers Ø 35 | chimney Ø 6, fence on the ground edge | yard | industrial | rare |
  | F11 | waterworks | 100 × 80 | five tanks Ø 20, control 20 × 12 | fence | yard, two pool basins 30 × 20 | industrial | uncommon |
  | F12 | watertower | 40 × 40 | circle Ø 30 | fence | yard | industrial, fringe | uncommon |
  | F13 | tvtower | 50 × 50 | shaft Ø 9 (60 m² floor; sheet 8), annex 20 × 12 | base ring Ø 30 | plaza | any | rare |
  | F15 | mall | 130 × 130 | box 120 × 80 at the rear | — | parking 90 × 40 front, yard | commerce, fringe | uncommon |
  | F16 | stadium | 160 × 150 | stadium shape 150 × 110 | pitch 105 × 68 with centre line and circle | yard | fringe | rare |
  | F17 | arena | 110 × 140 | circle Ø 90 | inner ring Ø 50 | plaza | commerce, fringe | rare |
  | F18 | fairground | 100 × 80 | six rides Ø 10–15 | wheel Ø 50 with 8 spokes | plaza | fringe | rare |
  | F19 | cemetery | 150 × 110 | chapel 15 × 25 by the gate | wall | green, 6 m plaza lanes every 30 m | residential, fringe | uncommon |
  | F20 | fortress | 130 × 130 | keep 24 × 24 | star fort outline, five bastions, 120 across | yard star, plaza courtyard | any | very rare |
  | F21 | datafort | 100 × 80 | windowless box 70 × 50 | double fence 10 m apart, guard hut 6 × 6 | yard | corp | uncommon |
  | F22 | biodome | 100 × 100 | circle Ø 80 | inner ring Ø 50 | green | corp, fringe | rare |
  | F23 | droneport | 90 × 80 | control 30 × 20 | 4 × 3 pads 12 m (squares) | plaza | industrial, corp | uncommon |

- R48. **Lots via `layoutParking`** (parking v1 P16, amended 2026-10-20): ground parking is never a drawn
  rectangle; each lot is `layoutParking(area, front, stream, { street })` from `src/gen/lots/parking.ts`
  (`front` = the served building's edge the rows align to; `street` = the area edge the entry opens on, never
  `front`), stream `'landmark-contents'` of the block; a `null` result leaves the area its filler kind. The areas:

  | ground | area (m, ground frame) | `front` | `street` |
  |---|---|---|---|
  | F15 mall | the 90 × 40 band between the box front and the ground's street side | the box's front edge | the ground's street-side edge |
  | F16 stadium, F17 arena | a 60 × 27 box centred on the ground's street side, cut out of the yard / plaza | the box edge facing the building | the ground's street-side edge |
  | F21 datafort | a 30 × 16 box beside the guard hut, inside the outer fence | the box edge facing the box building | the edge on the gate side |
  | F23 droneport | a 40 × 16 box beside the control building on the street side | the control building's facing edge | the ground's street-side edge |
  | C1 round, C2 square | a 60 × 27 box inside the ground, centred on the ground edge nearest the nearest arterial (else street), cut out of the plaza | the box edge facing the tower | the ground edge |
  | C3 district | the same box on the ground's longest street-side edge | the box edge facing the tower | the ground edge |
  | C4 park | the same box beside the drive where it meets the ground edge (drive side drawn) | the box edge along the drive | the ground edge |
  | F24, F25 | see R55, R56 | | |

  Plan ruling 2026-10-20 (R48 fit): the stadium ground grew 160 × 120 → 160 × 150 and the arena's 110 × 110 → 110 × 140 so the 60 × 27 lot box fits beside the building; the data fort's box building and the droneport's control building sit where the plan pins them so their lot boxes fit inside the fence / on the street side. Eligibility (R41) follows the larger grounds.

  Each box sits per R61: full front, in front of the served building's entrance side (the side toward the ground's street
  edge or, for C4, the drive), so the table's "street side" boxes are where R61 puts them when that side faces
  the street; a box that does not reach the street gets an R61 driveway.
  The lot area is not demand-sized (v2 `demandOf` gives landmark uses 0): the box is the cap, `layoutParking`
  lays whole modules inside it (the one-module check reads the fit box with a 2 mm tolerance: a merged-join ring
  passes the clipper's 1 mm grid, gap fix 2026-10-26). Land value does not hide these lots (spec choice; the parking v2 note "a land
  value of 3 or more hides the mall's lot" is withdrawn: a mall without a visible lot reads as a warehouse).
- R43. Model: `LandmarkKind` = the 22 kinds above in table order, then `supermarket`, `clinic`, `park` (§4.6);
  `interface Landmark { id; kind; name; blockId;
  districtId; center: Pt; angle: number; ground: Pt[]; details: Pt[][] }`; `SectorModel.landmarks`; `BlockStyle`
  gains `'landmark'`, `'arcology'` (C3, C4), `'park'` (F26) and `'officepark'` (R60); landmark buildings `shape:
  'F<n>'`, annexes their A id.
- R44. `FlavorPack.landmarkPatterns: Record<LandmarkKind, string[]>` in `generic` and `shadowrunish`, drawn on
  `'names'` after the compound names (amended 2026-10-26: a name already used by a landmark of the same kind in the
  sector is redrawn, at most 5 times; after that the duplicate stands, never a number suffix); one POI per landmark
  (`type` = kind, at its main building; a park's at its centre) before the
  lottery, whose candidates exclude landmark and arcology ground blocks. Rendering: `theme.building`, details in
  the R32 layer, grounds as lots.

### 4.3 Podium follows the block form (user ruling, 2026-10-16)

- R45. The `podium` fabric draws a variant on the block's `fabric` stream: `blockform` 80, `box` 20. `box` is
  phase A's rectangle (0.45–0.65 of the fit box, 40–90 m). `blockform`: the podium footprint is the buildable
  piece itself (R2 setbacks already applied) inset a further 2 m and simplified per R1, so the podium fills the
  block the way the user's reference picture shows; a piece whose fit box exceeds 120 m on a side, or whose area
  exceeds 2 ha, falls back to `box` (a podium is not a megablock). Towers: count = clamp(round(podium area /
  4000), 1, 3), 20–30 m a side (A11/A12/A13 by the phase A draw), placed by `placeBoxes` inside the podium with
  a 4 m margin and 6 m apart; a podium that holds no tower after 40 tries becomes `box`. Amended 2026-10-23
  (user: "not always the complete block, mix in park area or plaza"): `blockform` draws a form on the same
  stream — `full` 40 (as above), `strip` 30 (the podium is the part of the inset piece on the street side of a
  line parallel to the frontage side's chord (`frontSide`) at a drawn 0.55–0.75 of the inset piece's fit-box depth; the rest
  is one lot, `plaza` or `green` by chance 0.5), `corner` 30 (a rectangle of drawn 0.3–0.4 w × 0.3–0.4 d cut out
  of the inset piece at a drawn street corner of the fit box; the cut is one `plaza` lot). The podium part must
  keep a fit box ≥ 40 × 40 m, else the form falls back to `full`; towers by the podium part's area. Amended
  2026-10-23 (user: "more organic, not one rectangle or another; towers sized to the podium"): after the form
  cut the podium ring gets an **organic edge**, drawn on the same stream in ring order: (i) every edge ≥ 30 m
  takes a notch with chance 0.5, at most 3 per podium — a rectangle cut into the podium from that edge, width
  drawn 0.2–0.4 of the edge, depth drawn 6–12 m (2 m grid), centred at a drawn 0.3–0.7 along the edge; (ii) every
  convex corner whose two edges are both ≥ 24 m draws a treatment: none 40, chamfer 30 (a straight cut of drawn
  4–10 m along both edges), round 30 (a quarter circle of drawn radius 12–16 m, 7 points — 15° steps and
  chords ≥ 3 m keep the phase A edge rules; only on corners whose two edges are both ≥ 32 m, else chamfer). A podium that is not
  one simple ring afterwards, or whose fit box drops under 40 × 40 m, keeps the un-notched ring. **Tower size**
  follows the podium area A (m²): side range 20–26 m for A < 4000, 24–32 m for 4000 ≤ A < 8000, 28–40 m for
  A ≥ 8000 (2 m grid, A11/A12/A13 as before); count stays clamp(round(A / 4000), 1, 3); towers placed inside
  the organic ring. Rendering is phase A's
  V3 (hatched podium, solid towers). The podium is one A19 building with the towers as `details`, so the click
  popover reads "Corporate headquarters · A19 tower on podium" as today.

### 4.4 Click pass hooks

- R46. `useName` (src/gen/lots/uses.ts) returns the landmark kind for `F<n>` shapes ("church", "power plant",
  "data fort"…), and arcology annexes their A-id use in the `corp` column. `describeAt` returns the `Landmark`
  for a point in its ground (after buildings, before arcologies); the popover leads with the kind and the
  landmark's name, then the district.

### 4.5 Zeilen rethink (amended 2026-10-20)

User: "the apartment slabs look boring" (ROADMAP). Catalogue sheet `temp/sheet/zeilen.html` (dev server
`/temp/sheet/zeilen.html`), panels A–I at 2 px/m on a 160 × 110 m block; A is R14 as built. **User pick (2026-10-20)**: A, B, D, F, G,
H, I kept; C (mixed lengths + point blocks) dropped; E (entrances + balcony strips) goes on every slab of every
variant; parking is full-front (R61). The sheet is redrawn to match.

- R49. **Variant draw**: after R19 picks `zeilen`, the block draws a variant on its existing `'fabric'` stream
  (as R45): `plain` (A) 15, `staggered` (B) 20, `offset` (D) 15, `lpair` (F) 15, `angled` (G) 15, `parkTower`
  (H) 10, `across` (I) 10 (sum 100). E is not a variant: its details (R52) go on every slab of every
  variant. A variant whose own fit test fails (stated per rule) is laid as `plain`; `plain` failing is R21's
  fall as today.
- R50. **Shared parameters**: slab depth t drawn once per block from {11, 12, 13} m (`'fabric'` stream, after
  the variant); twist 0–15° as R14; line spacing (amended 2026-10-23, user: facing slabs should share one lot;
  R14's 25–35 m with 12 m slabs gave 13–23 m clear gaps, mostly under the 16 m pair minimum): gaps alternate,
  front-to-front 16–22 m clear (drawn, one shared lot per R61.1) and back-to-back 10–14 m clear (drawn), the
  kind of the first gap drawn by chance 0.5 (amended 2026-10-26, Task 15b, end slabs: an end slab pairs across a front-to-front gap or takes its single row in the block-edge margin when 12 m fit there, else its gap is drawn front-to-front; a two-slab block is always front-to-front; no slab's front faces a back-to-back gap; the drawn alternation is tried first, then the other kind first, then front-to-front first with the gap before the last slab flipped to front-to-front); centre spacing = t + gap; "line run" = R14's longest x-run on a line where a
  band of depth t (D: t + 3) fits in the piece; slab lengths on the 2 m grid, 30–80 m, a slab
  under 30 m is dropped. New shapes, both rectilinear, outside the R25 set: **A24 offset slab** (2–3 segments,
  every second shifted 3 m across) and **A25 slab L** (bar + wing, arm = t). Park towers are A11 20 × 20. Every placement is a fixed loop over the finite lines or ≤ 40 tries; no new maths
  beyond R14's band test.
- R51. **Variant rules** (slab frame: x along the line, y across, as R14):

  | variant | rule | own fit test |
  |---|---|---|
  | `plain` (A) | R14 (L = min(80, run), centred) | — |
  | `staggered` (B) | every line L = clamp(round(0.6 run), 40, 80); even lines start at the run's start + 0, odd lines end at the run's end | — |
  | `offset` (D) | `plain` lengths on a t + 3 band; a slab of L < 60 m has 2 segments, else 3, each floor(L / n) m (2 m grid); odd segments shifted 3 m across; one A24 footprint. The two slabs of an R61 pair take the same segment lengths and the same shift sign (drawn per block), so the clear gap is equal at every segment and the shared lot steps with both slabs | — |
  | `lpair` (F) | two A25 in opposite fit-box corners 6 m in: bar b = min(80, 0.6 w) (80: the R50/T24 slab cap; was 90, amended 2026-10-22) along x, wing l = min(50, 0.6 d) along y; the second turned 180° (with w ≥ 100 and d ≥ 80 they never touch: 6 + l ≤ d − 18 and 6 + b ≤ w − 18) | fit box ≥ 100 × 80 |
  | `angled` (G) | twist exactly 15° (sign drawn); a head slab A3 t × min(80, d − 12) along y, 6 m in from the fit box end (end drawn); rows as R14 with L capped 60 in the piece minus the band from that end to 20 m past the head slab | fit box ≥ 120 × 60 |
  | `parkTower` (H) | only the first and last R14 line: L = clamp(round(0.5 run), 40, 80), the first start-aligned, the last end-aligned; one A11 20 × 20 by `placeBoxes` in the fit box (margin 6, 40 tries) ≥ 20 m from both slabs | fit box ≥ 100 × 80 and the tower placed |
  | `across` (I) | R14 with slab axis = chord angle + 90° (twist still 0–15°), L capped 80 | — |

- R52. **Details** (sheet E, `Building.details`, drawn in the R32 layer): on every A3/A24/A25 slab of a zeilen
  block (every variant, user pick), stairwell entrances = 3 × 2 m rings inside the R61 entrance side, n =
  floor(L / 20), centred at L / n spacing; on the opposite long side a balcony strip of 4 × 1.5 m bay rings
  inside the footprint, one per whole 4 m of length (A25: on both arms, entrances on the inner sides; A24: per
  segment). Park towers get none. The rings are details, so T4–T7 do not see them.
- R53. **Parking and uses**: R61 (parking at the entrance, full front, user rulings 2026-10-20) decides where
  the lots go and how big they are; it replaces parking v2's 0.5 / 0.5 / 0.35 × footprint sizing and V9's
  "lots in the gaps, flush to the slab, from the gap's end on a street" for zeilen. Every served building parks
  `surface`; no garage rows (v2 §8); no underground rest. `useName`: zeilen A11 → "residential tower", every
  other zeilen shape "apartment slabs" as today.

### 4.6 Local landmarks and parks (amended 2026-10-20)

User: supermarkets and discounters are missing (seed 42 with the arcology tag has one mall, no supermarket);
the Stadtbergen reference has a clinic with a park beside it (Klinik-Park, Uniklinikum); "parks are a general
thing ... not everything is doom and gloom and desert". Measured district sizes (2026-10-20, S42 / P1 / S2268):
built districts are 2–78 ha, median about 15 ha; S42 has 15 residential/slum/entertainment districts of 15 ha or
more.

- R54. **Placement order and eligibility** (stream `'landmark-grounds'`, continued after R40): R40 landmarks
  first, then F25, then F24, then F26 parks; every pick claims its block for the later passes. Eligible block
  for all three: not arcology, megablock, compound, strip, landmark, garage (V5) or water-only; R41's fit-box
  test with the kind's ground (either orientation); district zone per kind. Distances are centroid to
  centroid. **No eligible block → that pick is skipped: zero of that kind, no error, no retry elsewhere.**
- R55. **F24 supermarket / discounter**: one per district of zone residential, slum or entertainment with area
  ≥ 15 ha (district polygon), two when ≥ 60 ha. Candidates: eligible blocks with a side of setback 12 (an
  arterial, R2), nearest first to the district's area-weighted block centroid, ≥ 400 m from every other F24;
  none touches an arterial → the same order over blocks with any street side (setback ≥ 7). Ground 70 × 90 m,
  the 70 m side on the chosen street side's chord, front-aligned (not centred, unlike R42). Contents (ground
  frame, x along the front, y inward): hall at the rear, centred, 45 × 30 (`supermarket`) or 40 × 25
  (`discounter`); name draw supermarket 1 / discounter 0.35 on `'landmark-contents'`; the band in front of the
  hall is the lot (R61: the hall's entrance side faces the street, so the lot needs no driveway), R48 with
  `front` = the hall's front edge, `street` = the ground's front edge; a 4 m `plaza` walkway between lot and
  hall; ground rest `yard`. Amended 2026-10-23 (user: "huge lots with one small thing in them", seed 42 B4904:
  136 stalls for a 1 350 m² hall and 20 000 m² of yard): the lot is 16 m deep per R48 double-row module, two
  modules for `supermarket` (≈ 90 stalls as laid: 88), one for `discounter` (≈ 50: 48); the ground depth follows: hall depth +
  4 (walkway) + 16 × modules + 4 (street margin), i.e. 70 × 70 m supermarket, 70 × 49 m discounter, front-aligned
  as before; the block rest is NOT yard: the ground is cut out of the block like a plaza cut (`cutPlazas`) and
  the remaining pieces are laid with the block's own fabric (R42's yard rule stays for F1–F23).
  Shape `F24`; hall 1000–1350 m² (ROADMAP's 1000–2500 band, low end: neighbourhood size).
  *Amended 2026-10-29 (user: the clinic lot "like 6 ugly parking lots stacked together"; applies to every
  R48/R55/R56 landmark ground lot and the arcology ground lots):* a landmark ground lot is ONE lot — one
  outline, no walkway across the rows or between modules, modules side by side with the grid rest at the
  margins (`layoutParking` flag `whole`); module seams (back-to-back bay edges) carry no stroke. Stalls as
  laid: clinic 126 (was 108), supermarket within the 80–120 band, discounter unchanged.
- R56. **F25 clinic with park**: one per sector, zones residential or slum, nearest eligible block to the
  area-weighted centroid of those zones' blocks, ≥ 300 m from R40 landmarks and arcology centres. Ground
  140 × 120 m, centred as R42. Contents (ground frame): main block 60 × 18 at x 20–80, y 10–28; wing 18 × 30 at
  x 62–80, y 28–58 (one F25 union, 1620 m²); forecourt `plaza` x 20–80, y 0–10; lot area x 90–140, y 0–56, R48
  with `front` = its west edge (facing the clinic), `street` = the ground's front edge; the park = y 60–120 the
  full width (8400 m², 50 % of the ground; a lot test asks ≥ 40 %) with the R58 contents including the
  pavilion; the rest of the ground `green`.
- R57. **F26 park** (`BlockStyle` `'park'`, one `Landmark` of kind `park` per park for its name, details and
  POI): per district of zone residential, slum or entertainment, or any non-industrial, non-docks district whose
  centroid is "centre" (R18): 1 park at ≥ 12 ha, 2 at ≥ 40 ha, +1 when most of its blocks are sparse (R18
  density class), at most 3. Candidates: eligible blocks with buildable area ≥ 0.6 ha, nearest first to the
  district centroid, ≥ 300 m from another park. The whole block is the park: no buildings.
- R58. **Park contents** (shared by F26, F25's park half and C4's green), in the area's fit-box frame (w × d,
  S/L = short/long side), drawn on `'landmark-contents'`. Rewritten 2026-10-29 after the user's visual pass (oval
  ponds and cross walkways rejected; reference: real ponds near Augsburg — elongated bodies with straight-ish
  sides, rounded corners, bends and lobes, a shore path with spokes to the roads; some parks keep the formal
  square ring the user liked), and again 2026-10-30 ("now all parks look the same … carbon copy"): every park
  draws one of five programmes, and water is only certain in `lake`. Draw order: programme, pond, paths,
  pavilion, trees.
  - programme (first draw), weights normalised over what the fit box allows: `lake` 0.25 (S ≥ 80 m), `meadow`
    0.25, `formal` 0.20 (S ≥ 60 m), `grove` 0.15, `pitch` 0.15 (L ≥ 70 m and S ≥ 50 m). Measured on 200 seeds
    at 120 × 100: lake 28 / meadow 21 / formal 22 / grove 17 / pitch 12 %. A fit box with S < 40 m keeps the
    draw (so the stream stays aligned) but lays only one 3 m `plaza` path between the two points where the
    long axis crosses the area edge, bent like a spoke (below), with the drawn programme's trees (meadow or
    grove are the only ones possible there). A `lake` whose pond fits nowhere continues as `meadow`.
  - pond (`lake`, and `formal` with chance 0.5, drawn after the spoke side), lot kind `pool`: a lobed polygon in
    a pond box of half axes 0.2 w × 0.16 d — the union of 2..4 (drawn) rotated rectangles chained along a bent
    spine: lobe 1 has length L₁ drawn 0.7..1.0 of the pond box's full long axis, width 0.35..0.6 L₁, angle = the
    long axis ± a drawn 0..30°, centred at the spot; lobe k+1 has length 0.5..0.9 of the previous, width as
    above, angle = the previous ± a drawn 20..70° (sign drawn), centre = the previous lobe's far end moved back
    along its axis by 0.3 of the new length (the lobes overlap). Union (largest ring if it splits), then two
    corner cuts (each vertex replaced by the points at ¼ and ¾ of its two edges; ≤ 64 vertices). `lake`:
    centred at the first of the nine candidates (drawn start, in turn) — the four quarter centres, the box
    centre and the four points midway between the centre and each edge — where the ring lies inside the area
    and ≥ d + 4.5 m from the edge (d the shore-loop offset below), falling back to ≥ 8 m; `formal`: the box
    centre only, ≥ 3 m off the ring. When the full size fits nowhere the spots are tried again at 0.75 and 0.5
    of every lobe length and width; skipped if none.
  - entrances (every programme; rewritten 2026-10-31, user: "can't you make it so that longer parks have more
    walkways? … why is it only 4 walkways tops"): n = clamp(round(perimeter / 80), 3, 12) (S < 40 m: clamp(…, 2, 6)),
    placed evenly with jitter so a long park is covered end to end: a drawn start fraction f₀ in 0..1/n, entrance i
    at perimeter fraction f₀ + (i + 0.25 + 0.5 · draw) / n; each slides along its edge up to 10 m to get ≥ 10 m from
    a corner, else is dropped, as is a point < 20 m from an earlier one (every draw is made whatever is dropped).
  - hub: `lake` the shore loop = the pond ring inflated by a drawn 5..9 m (3 m band), a full ring with chance 0.5,
    else a half ring (the band clipped to the half-plane through the pond centroid whose direction is a drawn
    0..360°; the angle is drawn whenever the chance says half, long parks below ignore it and keep the full ring);
    `formal` the 4 m ring along the rectangle inset 0.25 w × 0.25 d with corners rounded at radius 0.12 of the
    smaller inset side (the 2026-10-21 loop, kept because the user liked it on B5609); `pitch` a loop around the
    pitch: the pitch rectangle inflated by a drawn 6..10 m, 3 m band, corners rounded at that offset; `meadow`
    and `grove` a hub point = the box centre shifted by a drawn ±0.15 w and ±0.15 d, in `meadow` with chance 0.5
    an 8-gon `plaza` of Ø 8 m on it.
  - a path between two points is a `plaza` strip clipped to the area inset 3 m: start → midpoint shifted sideways
    by a drawn ±0.1..0.25 of the distance → end, two corner cuts, straight under 10 m; a path that would leave
    the area bends the other way, else runs straight. Each strip is cut by the ones before it, so path lots
    never overlap; after clipping, path pieces not connected to the main network are dropped (one network).
  - long parks (L/S ≥ 1.8, and every S < 40 m box): a spine, 4 m wide (3 m when S < 40), from the entrance
    nearest one end crossing of the long axis to the entrance nearest the other (the crossings themselves when
    none lies within 30 m), through max(1, round(L / 80) − 1) waypoints spaced along the axis, each shifted
    sideways by a drawn 0.1..0.2 · S with alternating sign (first sign drawn), smoothed by two corner cuts. In
    `lake`, `pitch` and `formal` parks the spine strip is cut by the hub's inner edge, so it ends on the loop
    from both sides and the loop carries it past. Every other entrance gets a 3 m rib to the nearest point of
    the spine ∪ hub centreline; two ribs joining within 15 m from opposite sides snap to one join point (a cross
    path); an entrance within 20 m of a spine end gets none.
  - compact parks (L/S < 1.8, S ≥ 40): a drawn `star` (0.6) or `web` (0.4); `lake`, `formal` and `pitch` always
    use `star` (the draw is made). `star`: every entrance gets a path to the nearest hub-centreline point (in
    `lake` parks the nearest loop point the path reaches while staying 3 m + half its width off the pond; none →
    no path). `web`: entrances sorted by perimeter fraction, entrance i paired with entrance i + ⌊n/2⌋ (each in
    one pair), the leftover one to the nearest existing path point; the paths cross where they cross.
  - `pitch`: a sports pitch 60 × 40 m (40 × 25 m when the fit box is under 90 × 60) centred in the fit box, long
    side on the long axis, in `Landmark.details` as its outline (4 vertices) and halfway line (2 vertices); the
    lot under it stays `green`; nothing else inside its loop; trees and the pavilion keep 3 m off it.
  - pavilion (F26, F25): one ring ≤ 60 m² (a 7 × 7 square or an 8.5 m octagon, chance 0.5) at the first of the
    nine candidates (drawn start, in turn) that lies inside the area, ≥ 3 m from every path and off the pond
    and pitch; a pond-less `formal` park takes the ring centre as the first candidate; when none clears, the
    eight outer-band points in fixed order (the four side midpoints, then the four corners, each half the
    pavilion size + 1 m + 1.8 m in from the box edge; no extra draw); in `Landmark.details` (no building: the
    R30 gate drops < 60 m²); skipped if none;
  - trees (amended 2026-10-29, user: "just a grid … that is not how trees are distributed"): Ø 2 m hexagon
    rings in `Landmark.details`, cluster centres each with a radius and round(radius) trees drawn inside it
    (30 tries each), then scattered trees per area of green; every tree ≥ 3 m from the others and ≥ 3 m from
    paths, pond, pavilion, pitch and area edge. By programme: `lake` and `formal` 3–6 clusters r 8–20 m, scatter
    1 per 600 m², cap 200; `meadow` 2–4 clusters r 8–20 m with centres within 25 m of the area edge, scatter
    1 per 1 000 m² also within 25 m of the edge, cap 200; `grove` 6–10 clusters r 10–20 m, scatter 1 per
    300 m², cap 300; `pitch` 2–3 clusters r 8–20 m off the pitch, scatter 1 per 1 000 m² off the pitch, cap
    200.
  - the rest `green`; a green lot that pinches on itself is split into its simple parts.
  - Implementation note: clipper2-js 1.2.4 `ClipperOffset` returns self-crossing rings, so `inflate`/`stroke`
    in `src/gen/clip.ts` are unions of edge rectangles and 8-gon discs (shore loop ≥ 3 m off the pond, not the
    nominal d − 1.5 m). A lake park costs ≈ 100 ms; the path network adds ≈ 40 ms on 120 × 100.
- R59. **Names, POIs, clicks**: `landmarkPatterns` gains `supermarket`, `discounter` (the F24 name draw picks
  the pattern list), `clinic`, `park` in both packs (e.g. generic "{surname} Market", "Q-Mart", "{place}
  Clinic", "{place} Park"; shadowrunish "Stuffer Shack", "DocWagon Clinic {place}", "{place} Green"). One POI
  each as R44 (`type` = kind; for a park at the area centre). `useName`: F24 "supermarket" / "discounter", F25
  "clinic"; `describeAt` returns the landmark for a park point as for any ground.

### 4.7 Office park fabric (`officepark`) (amended 2026-10-20)

User: "corp buildings" standing in a park.

- R60. **`officepark`** (BlockStyle, whole block, min fit 80 × 60; weights: `corp` 10, `corp packed` 5, see §3.5):
  n = clamp(round(fit area / 2500), 2, 4) office buildings, each A3 (w 30–60, d 12–16) or A11 (side 18–24) by
  rarity (A3 1, A11 0.35), placed by `placeBoxes` in the fit box (margin 10, 15 m apart, 40 tries each); fewer
  than 2 placed → R21 fall. Fallbacks (amended 2026-10-23): the office park is kept when ≥ 2 buildings pass the build
  gate and the drive reaches one, and when the parking re-lay leaves a clean estate; else the piece is laid as rows (R21).
  The drive starts at the chord midpoint, else at chord points 2, 4, … m from it alternating sides (≤ 40), the first
  whose inward ray meets a building; it is unioned with the estate drives; estate draws: the first access plus 3. **Drive**: a 6 m `plaza` strip from the frontage side's chord midpoint (the side of
  highest class, `frontSide`) straight inward to the nearest building, stopping at it. **Lots**: per R61 (entrance side toward the drive),
  full front, facing pairs share; the drive is the street R61's driveways may join; drawn at
  every land value (spec choice: an office park is
  suburban, its lot is the look). Rest `green` (R29 green list gains `officepark`). `useName`: A3
  "office block", A11 "office tower". Parking v2 strategy row: `officepark` = this rule, no `Building.parking` hidden
  share.

### 4.8 Parking at the entrance (user ruling, 2026-10-20)

User: "generally the parking lots are in front of the building. that might mean a road would need to go to
them however small ... if you have like three buildings, two might share double row parking lots (one towards
each side of the building) and the third gets a lot with single parking places facing the entrance".

- R61. **Scope**: buildings laid out by phase B — zeilen (R49–R53), `officepark` (R60), F24, F25 and the R48
  landmark and arcology ground lots. Not: `strip`, `bigbox`, `sheds` (parking v2 as is; their entrance already
  faces the street), `rows`, `terrace`, `perimeter`, `blockfill`, `villas`, `detached`, `tower-park`, `podium`.
  1. **Entrance side**: every building in scope gets one footprint edge as its entrance, stored as
     `Building.entrance?: number` (edge index). Slabs (A3, A24's longest outer edge per side, A25's bar): one
     long side, chosen by the pairing in 2. Office blocks, towers, halls and landmark main
     buildings: the edge whose outward unit normal has the largest dot product with the unit vector from the
     edge midpoint to the access point (the drive's start for `officepark` and C4, else the midpoint of the
     nearest street-side chord); ties go to the longer edge. Amended 2026-10-23 (office blocks and towers): only edges
     ≥ 0.6 of the longest are candidates; the chosen edge needs 12 m clear in front (1 m gap + an 11 m single row); a
     building facing it across that edge sits 16–22 m away (shared lot) or ≥ 23 m (two lots); a building that gets
     no lot retries its entrance on the next-best edge, twice.
  2. **Pairs**: on one shared frame (zeilen lines) the lines pair up as 1+2, 3+4, … or as 2+3, 4+5, … (the
     option with more kept pairs; ties: the first); a pair faces each other (the lower line enters on its +y
     side, the upper on its −y side). A pair is kept when the clear distance between the two facades is 16–22 m
     (spec choice: a 16 m lot then sits ≤ 3 m from each facade) and they overlap along x by ≥ 10 m; otherwise
     both are lone. Off-frame buildings (F's Ls, G's head slab, office blocks, landmark buildings) pair when
     their entrance edges are parallel within 5°, their outward normals point at each other (dot product ≤
     −0.99), clear distance 16–22 m, overlap ≥ 10 m. Each building is in at most one pair, nearest pairs first.
     A lone slab's entrance is the long side with more clear room in front of it (≥ 11 m), else no lot.
  3. **Full front** (user ruling 2026-10-20, replaces every share-of-footprint sizing for R61 lots, including
     zeilen 0.5 / 0.35 and `officepark` 0.6): a lot runs the whole entrance side, from ≤ 2 m inside one end to
     ≤ 2 m inside the other (trimmed to the 2.5 m stall grid), and sits snug, ≤ 2 m from the facade (shared
     lots ≤ 3 m, see 2). Demand does not size it.
  4. **Shared lot** (pair): a double row, 16 m (bay 5, aisle 6, bay 5), one stall row facing each entrance,
     only over the x-overlap of the two fronts; the rest of each front (staggered rows, B) gets its own single
     row (4) joined to the shared aisle, so the lot steps like the buildings. Laid with `layoutParking(box, front
     = the box edge facing the first building, stream, { street })`, one call per rectangle.
     *Amended 2026-10-29 (user: B4804's gap lot "in three pieces … with space in between"):* the pieces of one
     gap merge into ONE lot when they are parallel 4-vertex boxes, overlap across the gap by > 0.5 m, touch or
     lie ≤ 2.5 m apart along it, and together serve one pair (or one lone building). The merged lot is the box
     over the pieces — the shared row's 16 m band (without one: 16 m centred in the gap, or 11 m for single
     rows), its length trimmed to the 2.5 m grid and centred — laid by one `layoutParking` call (one aisle,
     continuous rows); `servesIds` is the union. The merge is taken only when the box clears every building,
     obstacle, other lot and the piece edge; otherwise the pieces stay (a building or R61.9 clear in the gap).
     The merge runs before R61.8, so drives join the merged lot. (B4804: 12 + 14 + 24 → one lot of 84.)
  5. **Single lot** (lone building): 11 m (bay 5 on the building side, aisle 6 on the far side) along the full
     entrance side; `layoutParking` with `front` = the edge along the building. Exception: a lone A11 tower or
     other building whose entrance side is ≤ 24 m long gets a 16 m double row (stalls both sides of one aisle;
     user ruling for the H tower: its ground is small). *Amended 2026-10-27:* the length is the whole entrance
     side (an A24's segments together, not one segment); a lone narrow building whose 16 m double row does not
     fit falls back to an 11 m single row (forced by the detour geometry).
  6. **Stepped facades** (A24, user correction 2026-10-20): the lot is staggered like the building. Each
     segment gets its own lot rectangle over the segment's length, snug to that segment (≤ 2 m), 11 m (single)
     or 16 m (double) deep, so the stall rows and the aisle shift 3 m with the segments and the lot outline steps
     on both edges (inner edge along the facade, outer edge along the aisle side). A shared lot is, per segment
     pair, the double row between the two facing segments (R51 `offset` keeps the gap equal); the lot is the
     union of these rectangles. No stall-free paved strips. The per-segment aisles join at the 3 m steps.
  7. **L slabs** (A25): the lot runs along the inside of both legs (single rows, full front each); the inner
     corner square (side = the lot depth) stays free of stalls, paved, and joins the two aisles, so one
     driveway serves the L.
  8. **Estate drive** (user ruling 2026-10-20): the drives of one block form one small internal road network,
     so the buildings read as one estate. Drives are 6 m `plaza` lots with layout kind `'driveway'` (the type
     parking v2 already has), cut from the green, drawn with the R32-layer kerb line like parking v2 lots; every
     lot's aisle is part of the network. Amended 2026-10-26 (Task 15b): the drives of one network are emitted as one
     outline (union; drives touching only at a point stay separate lots); a join under 12 m² is never a lot of its own —
     touching a drive it joins that outline, from a lot's aisle end it is merged into the lot and its centreline is kept
     in the lot's `paths`; a join's first leg leaves an aisle within 15° of the aisle's outward direction; joins have at
     most two bends (straight, one bend, then a U); across a lot's two ends the join that keeps the way under R61.8f's
     cap wins, then the fewest bends, then the shorter way (no end under the cap: fewest bends, then shorter way).
     a. **Accesses** (stream `'parking-v2'` of the block, after the lots): 1; a second with chance 0.3 on blocks
        ≥ 1 ha; a third with chance 0.1 on blocks ≥ 2 ha. Each access draws a street side (weights = side
        length; a side already used is drawn again, ≤ 3 draws, then any unused side) and a point uniformly in
        the middle 60 % of that side's chord. *Amended 2026-10-27:* the entry may leave the drawn side when that
        side cannot reach a lot (reachability wins; the drawn side is tried first), so no entry serves nothing.
     b. **Entry**: a drive leaves the street at a right angle to the side's chord (± 15° where the piece edge
        bends), never at the slabs' angle; it bends only inside the block, ≥ 6 m in from the buildable edge.
     c. **Spine and branches**: start set = the first access's entry segment. Repeat while a lot is unserved
        (at most once per lot): take the unserved lot whose aisle end is nearest to the network (point-to-segment
        distance); connect that aisle end to the nearest network point with a straight drive or one bend (two
        legs, each along the block's chord frame or the lots' frame; straight first, then the two leg orders).
        A candidate is valid inside the piece, ≥ 1 m clear of every building and of lots other than through
        their aisle ends; up to 40 tries per segment, the attach point moving along the network in 2 m steps.
        Further accesses join the network at its nearest aisle the same way (a loop or a second dead end).
     d. A lot whose aisle end lies within 1.25 m of a street side (v1 P7) is an access of its own and needs no
        drive; it still joins the network when it is the nearest network point. Amended 2026-10-22: so is a lot
        whose straight aisle extension reaches a street side within 15 m (the setback band plus the lot's inset
        from the piece edge), ≥ 2 m clear of buildings and other lots; that extension is drawn as a 6 m
        `'driveway'` lot, is an access for reach and detour purposes but does not count against T34's 1–3
        drive accesses (every court may open onto the street), lies within 90 ± 15° of the street chord (else it
        stays a stub), and is not an R61.8e stub (the Stadtbergen form).
     e. **Fallback**: a lot the network cannot reach within the tries gets its own stub (the straight aisle
        extension, or the shortest straight line from an end-edge midpoint to a street side, ≥ 2 m clear; zeilen,
        amended 2026-10-22: then the same with one bend inside the block, R61.8b's rules);
        none → the lot is dropped and its demand is underground (zeilen) or street (others), as v2 V11.
     f. **Detour access** (user ruling 2026-10-20): after a–e, for each lot (amended 2026-10-26: largest overshoot w − (2 l + 60 m) first, while the cap allows; was the nearest-first order of c) compare
        its drive way w (length along drives and aisles from the nearest access to the nearest point of its
        aisle) with its straight way l (the shortest straight 6 m drive square to a street side, ± 15°, from a
        point of its aisle, valid as in c; none valid → no check). When w > 2 l + 60 m the lot gets that straight
        drive as an access of its own, joined to the network at its aisle (existing drives stay, so the network
        stays connected); w is recomputed for the later lots. At most 4 accesses per block (a's draw included);
        a lot still over the cap once the 4 are spent keeps its long way (gap fix 2026-10-26, S782 B15702).
     g. **Drive mouths** (2026-10-29, user: a drive "ending nowhere in that lot"): a drive that enters a lot ends
        on its aisle. No stall lies under a drive's 6 m polygon (caps included, overlap > 0.5 m²): those stalls
        are cut from the rows and `stalls` drops with them (the lot is copied, not changed in place). An end
        inside a lot but off its aisle line runs on along its last leg to the aisle line (≤ 8 m). A join whose
        end meets a lot's aisle line may cross that lot's bay row (the cut opens the way). A lot is on the
        network by touch only where a drive meets an aisle mouth (an aisle end on or in the drive); a side
        touch counts only when no join reaches the lot (then as before, R61.8e). The first access is kept only
        when a join ends on its inner end or a lot meets it; else it is dropped (no dead entry in the green).
        The ≥ 4-stall floor (user ruling 2026-10-17) holds after the cut: in the join ranking a join whose
        mouth cut would leave a lot under 4 stalls ranks after R61.8f's cap criterion and before the bend
        count; a lot that still ends under 4 keeps its stalls and is counted (T harness: ≤ 2 % of lots per seed).
        Known blemish (ROADMAP): the first access is drawn on the street side, not next to an aisle end, so a
        join can run a U along a merged lot's long side (B4804).
     All loops run over finite lists (lots, ≤ 4 accesses, 40 tries, 3 path shapes), so the build ends. The
     street-entry invariant (parking v2 §5) holds through the network: every lot reaches a street side along
     aisles and drives.
  9. **Order and overlaps**: pairs first (nearest first), then lone buildings in footprint-area order; a lot
     rectangle or driveway that overlaps a building, an earlier lot or driveway (> 0.5 m²) is shortened from its
     ends in 2.5 m steps down to 10 m, then dropped. Lots and driveways are cut out of the green before R30.
     R48 grounds whose table box is deeper than 16 m (F15 mall, 40 m) stack floor(depth / 16) double rows
     along the full front (spec choice: a mall keeps its big lot).
  10. **Sheet**: `temp/sheet/zeilen.html` draws panels A, B, D–I by this rule ("sizes: full front").

### 4.9 As built (phase B)

Plan `docs/plans/2026-10-16-buildings-b.md`, generator version 13. Decisions the plan pinned where this spec left room:

- Access stream: drawn for every arcology as before (access, ring shape, side); a `square` ground overrides to `ring` / `square` / no side, a `district` or `park` ground to `embedded`. The ground has its own stream `('landmarks', 'ground')`: round 0.30, square 0.55, district 0.75, else park, walked over the four types (at most 4 steps) on a type that does not fit.
- Square shift: side drawn right after the ground, `towerAt = center + s * min(0.25 r, 30)` along the ground's x axis; `center` stays the ground and ring centre.
- District and park claim: the district holding the centre, its blocks with centroid within r + 200 m, the largest outer ring of their union; the merged block keeps the id of the block holding the centre.
- Annexes: sizes on a 2 m grid, weights A11 1, A3 0.35, A21 0.08, A22 0.08; use names office tower, office block, conference hall, atrium hall.
- R48 visitor lot: 60 x 27 m, a `parkLot` on the table box (lane `none`); R61 adds the entrance edge and the estate drive when the box does not open on a street.
- Drives (R61, C4, officepark) are clipped to the block footprint; the entry leg crosses the setback band to the street edge, every other leg and lot stays inside the buildable piece.
- R61 lots: single lot 11 m, shared 16 m, `single: 'front'` layout; lengths on the 2.5 m grid; pairing tries 1+2, 3+4 and 2+3, 4+5, keeps the one with more pairs.
- Estate network: centreline segments (entry legs, drive legs, every lot's aisles), drive polygon = 6 m rectangles with 3 m square caps; `ParkingLayout.path`, `paths`, `pathKinds` carry it. A lot whose join failed is tried again once the network grows; a lot the network drops lays last, once.
- Landmark sites: ground in the largest buildable piece, fit box on its longest chord; F24 is front-aligned on the chosen street side (R55). Landmark layouts are fixed per kind (variants by flavour pack stay on the ROADMAP); `Landmark.variant` is `discounter` only.
- Details split: roof marks are `Building.details`, ground marks `Landmark.details` (F25 and F26 park trees included), a C4 park ground's trees `Arcology.details`.
- A block no fabric builds on is open ground: one `green` lot per piece with `role: 'open'` (ruling 2026-10-26).

Spec gaps resolved while building:

- Church and cathedral: each one building ring (nave, transept, apse and towers merged by union); the church has a plaza forecourt of 40 x 14 m, the cathedral none.
- Prison: hub and five 12 x 40 m wings merged into one ring, short edges under 3 m closed by `closeShortEdges`.
- F16, F17, F21, F23 take the R48 fixes (a parking lot from `layoutBox` on the table box, front and street edges as the table says; F21 lot front `back`, street `front`).
- Round grounds with no ring block (the R22 plaza is a hole between blocks) have no visitor lot.
- Drives reach the street edge: clipped to the block footprint, not the setback piece (controller ruling 5).
- Gap fix (2026-10-26): F24 drives lie on the ground plus a 40 m strip in front of it, house driveways only open on a street side, lot corners more than 0.04 m off the piece are a hit, fabric lots are cut to their piece, an R61.8e dropped row is carried by one lot (`droppedRows`).

T20 outcome (2026-10-27): the full suite ran 32141 s (about 9 h) with one worker stall (02:37 to 07:07); every hard rule green on all reference seeds. Ratchets re-pinned with the cause `gap fix` in `buildings.test.ts`:

| ratchet | seed | old | new |
|---|---|---|---|
| SPARSE | S42 | 17 | 20 |
| SPARSE | S782 | 60 | 54 |
| VISIBLE | S782 | 0.238 | 0.2567 |
| VISIBLE | S426 | 0.171 | 0.1743 |
| VISIBLE | S2268 | 0.208 | 0.2243 |
| ROWRES_SHARE | S42 | 0.092 | 0.0958 |
| ROWRES_SHARE | S2268 | 0.059 | 0.0646 |
| IND_SHARE | S2268 | 0.79 | 0.7872 |
| CORP_SURF | S782 | 0 | 0.0098 |

SPARSE counts fabric blocks only (final fix wave): park, landmark and arcology ground blocks are open by design. With them counted it read 40 / 125, a rise that was the R57 parks, not the gap fix. Falling floors (`MIN_LOTS`, `P90_RATIO`, `COURT_FREE`) stayed green. `perf.test.ts` (4 km 16.1 s, 6 km 41.0 s against 5.6 / 14.2 s budgets, measured while the machine was stalled) stays red and untouched.

Street pins (final fix wave, 2026-10-27): five seed 42 / 500 reds in `generate.test.ts` were caused by this phase, not pre-existing. The four-type ground draw gives seed 42's ARC1 a park ground (and seed 500's an embedded one), so access is `embedded`, no K road is traced, and the streets re-trace (443 streets against 363).
- The `ring streets run outward` tests force a round ground, their premise.
- The doubled pair S243~S327 came from the final prune, which trims a dangling end back to its last crossing; at a shallow crossing the trimmed street then runs beside the other one. A second weld after the prune removes it.
- Free ends (12 / 3 stray → 24 / 17), decay ends kept (11 → 9) and roadless block sides (4 → 67) re-pinned. Measured on seeds 1–10 with each ground forced, embedded and ring grounds spread alike. Free ends: embedded 10–18, the others 4–21. Roadless sides: embedded 7–55, the others 0–105.
- Two `generate.test.ts` timeouts are environment: polygon-clipping 25 s against 20 s, arcology names 136 s against 90 s.

Measurement (`temp/buildings/an-b.mts`; before = main 4316fcc, after = HEAD; times are medians of 3 runs on a loaded machine, not a gate; the zeilen variant is not stored on the model and was not counted; gate rejections have no counter in the build; the non-rectilinear share reads 0.00 % under the current shape set on both sides):

| seed | buildings before / after | cover % | < 60 m2 | F24 / F25 / F26 | park area % | officepark blocks | R61 lots (blocks) | accesses per block (mean, max; counts every non-stub drive path of every lot in the block, entries, joins, extensions and detours, not T34's accesses, which are green) | stubs / dropped | arcology ground; in r + 210 m; cut by edge | time ms before / after |
|---|---|---|---|---|---|---|---|---|---|---|---|
| P1 | 10346 / 9691 | 29.5 / 27.1 | 12 / 15 | 14 / 1 / 22 | 4.43 | 3 | 90 (18) | 1.72, 4 | 0 / 0 | park; 278 -> 67; 0 | 12655 / 13022 |
| S42 | 9933 / 8325 | 27.7 / 25.8 | 25 / 13 | 10 / 1 / 17 | 3.21 | 5 | 118 (23) | 1.70, 8 | 0 / 0 | park; 316 -> 77; 0 | 11051 / 12185 |
| S782 | 39255 / 36302 | 29.6 / 29.4 | 59 / 49 | 46 / 1 / 67 | 3.74 | 10 | 352 (76) | 1.54, 9 | 1 / 2 | district; 300 -> 28; 0 | 44996 / 50905 |
| S426 | 4245 / 4165 | 31.5 / 31.6 | 6 / 7 | 6 / 1 / 7 | 3.06 | 0 | 17 (3) | 1.00, 2 | 0 / 0 | none | 5066 / 5425 |
| S2268 | 14240 / 12993 | 31.1 / 30.3 | 19 / 19 | 21 / 1 / 31 | 4.43 | 5 | 129 (20) | 2.60, 6 | 0 / 2 | none | 13717 / 14841 |

Landmarks placed (kind counts, after): P1 prison, power plant, clinic, 14 supermarkets, 22 parks; S42 prison, power plant, clinic, 10 supermarkets, 17 parks; S782 water tower, cathedral, drone port, clinic, 46 supermarkets, 67 parks; S426 temple, clinic, 6 supermarkets, 7 parks; S2268 mall, cathedral, clinic, 21 supermarkets, 31 parks. Names and blocks per seed: `temp/t20/an-after.txt`.

## 5. Tests

Reference seeds: **S42** `seed=42&tags=coastal,river,arcology` (4 km), **S782** the `seed 782008753 inland 6 km`
set in generate.test.ts, **S426** `inland,small,dense,balanced,quiet,sprawl,river`, **S2268**
`coastal,medium,packed,balanced,quiet,planned`. Ratchets are pinned at merge and only tighten; existing pins
re-pin once per phase as "buildings re-roll (v10)" with old → new in the comment. Phase A: `lots.test.ts`
units and a new `buildings.test.ts` on the four seeds.

- T1 `setback per side`: synthetic block with street, arterial, water and window edges → buildable edges at 7.5
  / 12 / 5 / 0 m (± 0.01); a reflex vertex joins on its bisector; a 175° vertex makes no spike > 2 × setback.
- T2 `fit box`: a 20 × 30 m lot with a 10° arc front gives a box within 1 m of the inscribed one.
- T3 `templates are rectilinear`: every A template outside the R25 set, fitted into 20 random boxes above its
  min size, has only 90° / 270° angles (± 1°).
- T4 `min edge`: every footprint edge ≥ 3 m, except arc edges (both end vertices turning ≤ 15.5°).
- T5 `min width`: from every edge midpoint the inward normal runs ≥ 6 m before meeting another edge.
- T6 `no small buildings`: < 60 m² = 0. T7 `no overlap`: pairwise intersection ≤ 0.5 m² (party walls touch).
- T8 `road strips › lots never overlap a road strip` (kept name): no footprint vertex closer than its R2 setback
  − 0.5 m to a road centreline.
- T9 `non-rectilinear share`: buildings outside the R25 set with an angle > 1° off 90/180/270: ≤ 2 % per seed
  (ratchet, pinned lower if measured lower).
- T10 `triangles`: every 3-vertex footprint is A16 on a corner lot with θ < 50° and lot area ≥ 1500 m².
- T11 `lots`: simple polygons inside the block's buildable (0.05 m); buildings inside their lot (0.05 m); lots
  of a block overlap ≤ 0.5 m² pairwise, except a `pool` in its green lot.
- T12 `fabric mix`: pooled over the seeds, each sheet-zone row with ≥ 20 blocks holds every fabric of weight ≥
  20 at ≥ 0.5 × its weight share (floors); measured table in the comment.
- T13 `megablock`: every hive cell inside the core (0.05 m), i.e. outside cells 0 (B was 34).
- T14 `compound`: 2–4 buildings, each ≥ 8 m inside the fence, ≤ 12 vertices unless a composite.
- T15 `deterministic`: two runs give equal `buildings` and `lots`.
- T16 svg: lot and details paths in both modes; the `data-count` tests (svg.test.ts ~405–430) count buildings as
  before plus lots per kind. T17 perf: P1 within +15 % of main (median of 3, container).
- uicheck A: eight scenes at ~300 m visible — `perimeter`, `terrace`, `zeilen`, `villas`, `podium`, `bigbox`,
  `megablock`, `compound` — on reference seeds, coordinates pinned in `check.mjs` at implementation; each
  asserts ≥ 1 `data-lots` path and the buildings path; screenshots looked at.

Phase B:

- T18 `ground types`: seeds 1–200 with the arcology tag give round/square/district/park 30/25/20/25 ± 6 points
  (amended 2026-10-20, was 40/35/25); no sector repeats `(design, ground)`.
- T19 `district ground`: no street point inside a C3 ground farther than 1 m from its edge; C3 buildings inside
  it (0.05 m).
- T20 `ground edge`: outside a C1/C2 ground no building vertex within 5.5 m of it and no 3-vertex footprint
  within 50 m (A 5, B 11 facet cuts → 0).
- T21 `landmarks`: count per size; unique kinds; ground inside the block's buildable (0.05 m); one POI each with
  a non-empty name in both packs; never on arcology, megablock, compound or strip blocks.
- T22: `non-ring arcology blocks keep lots outside the plaza` holds for `round` grounds.
- T23 `zeilen variant draw` (unit): 2000 draws of R49 give each weight ± 2 points; with a picked subset the
  shares follow the spread weights.
- T24 `zeilen variants` (unit, `layout.test.ts`): a 200 × 150 m piece, seeds 0–39 per forced variant (A, B,
  D, F, G, H, I): ≥ 1 building; slab depth t ∈ {11, 12, 13}, slab lengths 30–80 (tower 20 × 20); every
  building inside the piece (0.05 m); T4, T5 and T7 hold; `offset` footprints are A24 with all angles 90/270
  (± 1°); `lpair` Ls never touch; a piece under a variant's own fit test gives `plain`.
- T25 `zeilen details`: every slab of a zeilen block has floor(L / 20) entrance rings and its balcony bays, all
  inside the footprint (0.05 m), stairwells on the R61 entrance side; towers have none.
- T26 `zeilen parking` (S42, S782, P1): every parking lot of a zeilen block is placed per R61 (T34) and opens
  on a street directly or through its driveway; each served slab's lots cover its entrance side to within
  2 m of each end plus the 2.5 m grid rest, except where R61.9 shortened a lot against a building, an earlier
  lot or a drive (amended 2026-10-22: R61.9 governs, a shortened lot stays and its slab stays served); a slab
  with no lot of its own whose entrance front faces a lot of the block within 3 m (the lot lies in its gap) is
  served by that lot (`servesIds` gains it); a zeilen block parks all or none (user 2026-10-23: "underground for
  all or none at all"): when any slab is still unserved after that, the whole block parks `underground` and
  draws no lot; mixed blocks = 0; garage rows in zeilen blocks = 0; all-underground zeilen blocks ≤ 25 % of the zeilen blocks per reference seed (amended 2026-10-26, `zeilen all or none`; was 20 %: S782 measures 20.2 %, its flips are R61.2 slabs without 11 m of room); an `emit` drop flips the whole block, never one slab.
- T27 `F24 supermarkets` (all reference seeds and P1): count = the R55 district count minus districts with no
  eligible block (measured per seed in the comment; S42 ≥ 1, the user's complaint); every F24 has exactly one
  parking lot with stalls > 0 opening on its street side; hall inside the ground; F24s ≥ 400 m apart; a sector
  with no qualifying district gives 0 and no error (unit, synthetic).
- T28 `F25 clinic`: ≤ 1 per sector; S42 and S2268 have one; the park part (green, plaza paths and pool lots of
  the ground in y 60–120) ≥ 40 % of the ground area; one lot with stalls > 0; buildings inside the ground.
- T29 `parks` (all reference seeds and P1): park count per seed = the R57 count minus districts with no
  eligible block (measured, pinned exactly); every `park` block holds no building, its `green` lot area ≥ 60 %
  of its lots; every pond inside a green lot and ≥ 3 m from a path; tree and pavilion rings inside the block
  buildable; parks ≥ 300 m apart.
- T30 `local landmarks never overlap`: no two landmark grounds (F1–F26, C1–C4) overlap (≤ 0.5 m²); F24–F26 never
  on arcology, megablock, compound, strip or garage blocks; one POI each with a non-empty name in both packs.
- T31 `park ground drive` (seeds 1–200 with the arcology tag, `park` grounds): the drive is one plaza polygon
  that touches the tower plaza (≤ 0.05 m) and ends within 1 m of a road centreline (arterial unless none within
  600 m); no other street point inside the ground farther than 1 m from its edge (as T19); no plaza lot beyond r
  + 30 except the drive and walkways.
- T32 `officepark` (unit and seeds): every `officepark` block holds 2–4 A3/A11 buildings, one drive plaza touching the
  frontage chord and a building, exactly one parking lot with stalls > 0 opening on a street, rest `green`;
  the fabric-mix test T12 gains the officepark weight in its corp rows.
  *Amended 2026-10-27 (T20):* T32 reads "at least 1 lot with stalls > 0 and a lot at every office building's entrance (R61)"; R61 puts a lot at each entrance, so "exactly one" no longer holds.
- T34 `parking at the entrance` (R61; all reference seeds, P1 and seeds 1–40 with the arcology tag): every
  lot of a building in R61's scope has an edge parallel (≤ 5°) to its served building's entrance edge within
  2.05 m (single lot, 11 m deep; stepped facades: per segment, each segment's own rectangle) or within 3.05 m of both entrance
  edges of its pair (shared lot, 16 m deep, only over the fronts' overlap); the lots of a building cover its
  entrance side to within 2 m of each end (+ the 2.5 m grid rest; L inner corners excepted); the lots and `'driveway'` lots of a block form one connected network (touching ≤ 0.05 m, aisles included)
  that reaches a street side (≤ 1.25 m) at 1–3 accesses, except fallback stubs (R61.8e, counted, ≤ 10 % of lots
  per seed); every access leg is at 90 ± 15° to its street side's chord; no lot has a drive way w > 2 l + 60 m (R61.8f) unless the block's 4 accesses are spent on lots whose
  overshoot was at least its own, and no block more than 4 accesses; no drive overlaps a building (≤ 0.5
  m²); access counts over seeds 1–40 follow 0.3 / 0.1 (± 0.08).
  *Amended 2026-10-27 (T20):* the facade clause applies to zeilen and officepark lots (R48 boxes are table-placed and F24's lot keeps its 4 m walkway); the network, 90 ± 15° and detour clauses apply to every block with drive lots; the access shares are measured on 40 synthetic blocks through `estateDrives` (± 0.08).
  Unit (`layout.test.ts`): two 60 × 12 slabs 30 m apart (18 m clear) with entrances facing give one shared 16
  m lot over the full front; the same pair staggered by 30 m gives a 30 m double row plus two 30 m single rows;
  a lone slab gives one 11 m lot along its entrance side; a lone 20 × 20 tower gets a 16 m double row; three lots in an H layout get one access and one connected drive network; a lot the network cannot reach gets a stub or is dropped.
- T33 `ground lots via layoutParking`: every F15, F16, F17, F21, F23 and arcology ground lot carries a
  `ParkingLayout` (stalls > 0) or is absent; none is a bare rectangle without a layout.
- uicheck B: `arcology-round`, `arcology-square`, `arcology-district`, `arcology-park`, `landmark` (stadium or
  cemetery), `zeilen` (one block of a picked variant, A/B/D/F/G/H/I), `supermarket`, `clinic`, pinned as above; screenshots
  looked at.

## 6. Measurement

Per reference seed, before (main 5768aab) and after each phase (`temp/buildings/an*.mts`): building count, cover
%, non-rectilinear and concave share, < 60 m², min width < 6 m, 3-vertex and > 8-vertex counts, median area per
fabric, lots per kind and area share, fabric mix per sheet zone, megablock cells outside the core, P1 time
(median of 3). Expected after A: non-rectilinear ≤ 2 %, < 60 m² 0, triangles A16 only, outside-core 0. Phase B
adds per seed the zeilen variant mix, F24/F25/F26 counts and park area share, officepark blocks, and per arcology the ground type, buildings in the r + 210 m band and cut by the ground edge (expected 0), and
landmarks placed per seed.

## 7. Out of scope and follow-ups

- City styles round (Stadtbergen suburb, Hong Kong, Chicago, Barcelona as fabric mixes, block sizes, grids and
  parking habits; ROADMAP, user 2026-10-19): phase B's zeilen variants and local landmarks are its first
  ingredients, not the round itself.
- Street parking drawn (kerbside bays along streets; today on-street demand draws nothing, parking v2 V11).
- Park variety (playgrounds, sports pitches, allotments), clinic sizes by sector population, floors/heights of
  point blocks and towers (no height model).
- ~~Phase C: wobbled ponds~~ — superseded: lobed ponds and the five park programmes (lake, meadow, formal, grove, pitch) shipped in phase B (R58, 2026-10-30).
- Transit round (station, rail yard, lines; ROADMAP); parks zone (D4 green is the hook); POI rework (the
  lottery stays, only landmark POIs are added).
- Follow-ups for ROADMAP: alleys/rear lanes for fabrics other than megablock; roof details beyond podium towers
  and sawtooth; parking stripes aligned per lot without the 5° rounding; landmark variants by flavour pack (e.g.
  shrine instead of church).
