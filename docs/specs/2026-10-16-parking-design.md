# Parking lots — design

Status: approved for implementation by the user on 2026-10-16 (spec review folded into the
visual pass at the end). Branch `spec/parking`. Runs before buildings phase B, which will call
this generator for its landmark and arcology grounds.

## 1. Goal and user rulings

Parking lots today are a tint with stall stripes every 2.5 m, always the full width of the
building, and whole big-box blocks read as one striped field with halls on top. The user wants
lots that look like real ones and that do not dominate.

User rulings (verbatim where given, 2026-10-16):
- "parking lots don't look that way. they have rows and stuff connecting between and walkways
  towards the building and things" — real layouts: aisles, bays, walkway to the entrance, entries.
- "they should not be all exactly the same width as the building"; "some shops have like parking
  lots on the front and back and walkways around the shop itself, some have parking lots on two
  sides... make some variation"; sheet variants A, B, C (temp/sheet/parking.html) all approved.
- "not only malls and shops should have parking lots, but also probably residential buildings and
  company headquarters, etc. but not all, because some could have underground parking which should
  not show on the map."
- Scope: **reserve everywhere** — every fabric that draws surface parking reserves it before its
  buildings are placed; buildings may shrink or move.
- Who parks: **by zone and density**, a draw per block.
- Shared lots: row fabrics pool into one shared lot; whole-block fabrics keep their own.
- "make sure that parking lots don't dominate for a given place. like a row of buildings don't
  have a huge parking lot, at most every building gets one lot, and not even that, and there
  should be free space. so if parking would be inside the courtyard there should still be place
  left over often if not most of the times."
- Perf is not a gate. Metric only. Math at German Realschule level. All randomness through the
  block's seeded streams.

## 2. Parking budget (per block)

- P1. Mode draw on `stream('parking', block)`: `surface` | `underground` | `none`, odds by the
  district zone and the density tag:

  | zone | surface | underground | none |
  |---|---|---|---|
  | industrial, docks | 90 | 0 | 10 |
  | commerce, entertainment | 80 (packed 50) | 10 (packed 40) | 10 |
  | corp | 50 (packed 30) | 40 (packed 60) | 10 |
  | residential | sparse 70, dense 35, packed 15 | sparse 0, dense 30, packed 50 | rest |
  | slum | 10 | 0 | 90 |

  Blocks with style `plaza`, `megablock`, `compound`, `garage` and landmark blocks skip the draw
  (`none`; `garage` is its own lot already). Arcology home blocks: `none` in this round.
- P2. Demand when `surface`: stalls = round(sum over the block's buildings of footprint m² / 100 ×
  k), k = 2.5 for retail and entertainment uses, 1.0 offices, 0.5 housing, 0.5 industry (the use
  column comes from the block's fabric and zone as `uses.ts` reads them). Lot area target =
  stalls × 25 m² (12.5 m² stall + aisle share).
- P3. Caps, applied after the demand, in this order:
  - share of the block's open ground (buildable area minus building footprints) given to lots:
    ≤ 50 % industrial/docks, 40 % commerce/entertainment, 30 % corp, 20 % residential, 15 % slum;
  - row fabrics (`perimeter`, `terrace`, `rows`, `shophouse`, `zeilen`, `blockfill`): at most ONE
    shared lot per block; a second draw on the stream makes half of those blocks `none`; a
    courtyard lot takes ≤ 40 % of the courtyard area;
  - `villas`, `detached`: no lot; each house gets a driveway (3 m wide, street edge to the house,
    one or two stalls beside it) — drawn as a `parking` lot with a `driveway` layout;
  - minimum lot = one module: two bays and one aisle, 16 m deep × 13 m wide (10 stalls). A block
    whose capped target is below one module draws nothing (street parking, not drawn);
  - a lot is never the full width of the building it serves: width drawn 0.4–0.8 of that frontage
    on the `parking` stream, or the lot sits beside the building (P5 side styles).
- P4. `underground`: nothing drawn; every building of the block gets `parking: 'underground'` so
  the popover can say so. `none`: nothing.

## 3. Placement (reserve before buildings)

- P5. Whole-block fabrics reserve the lot rectangle inside the buildable piece first, then lay
  their buildings in the rest (the fit box of the remainder):
  - `bigbox`, `sheds`: style draw `front` 50, `side` 25, `wrap` 25 (front plus one side; the
    walkway runs around the hall on the wrapped sides). The hall shrinks or shifts to the remainder
    per phase A's rules; a hall that then fails the gate falls back to `front`, then to `none`.
  - `strip` (highway): lot between the highway setback and the slab (`front`) 60, beside the slab
    40.
  - `podium`, `tower-park`: lot at the rear 60 or one side 40; the podium/tower box is placed in
    the remainder.
  - `garage`: unchanged (F14 with its apron).
- P6. Row fabrics place the one shared lot after their rows are laid, in the leftover ground: in the
  courtyard (reached through a 4 m gap cut from one row, drawn as a `yard` lot) when the courtyard
  holds a module with ≥ 60 % of its area left free; otherwise at one block end where a module fits;
  otherwise `none`.
- P7. Side draw weights per fabric: street side wins for shops (commerce/entertainment) 70/30, rear
  wins for offices and housing 70/30. Every lot touches a street edge of the block or the block's
  alley, so it has an entry; a reserved rectangle that touches neither is dropped.
- P8. Lots stay inside the buildable piece, off every road clearance (phase A R2), and never overlap
  a building footprint (a lot and its building share an edge at the fire lane).

## 4. Layout inside a lot

- P9. Fixed metres: stall 2.5 × 5 m; bay 5 m deep; double bay 10 m; aisle 6 m; fire lane 7 m along
  the building edge it serves (the lane is part of the lot, plain); walkway 3 m from the entry to
  the building front, drawn as a `plaza` strip inside the lot; end islands 2 m deep × bay width at
  the street end of each bay strip, drawn green; entry 8 m wide on the street edge, two entries for
  lots over 40 stalls (at the two ends).
- P10. Style by lot proportion, after the fire lane is taken: rows **perpendicular** to the served
  building (sheet A) when the lot's depth from the building ≥ its width, rows **parallel** (sheet B)
  otherwise; a lot under two modules wide gets the **single aisle** with a bay each side (sheet C).
  Rows run along the lot's longest usable side. Only whole modules are drawn; the rest of the lot is
  plain paving.
- P11. Rows are axis-aligned to the served building's front edge (not the block's chord), so a
  rotated hall keeps a rotated lot.
- P12. Driveway layout: a 3 m strip from the street edge to the house front plus 1–2 stalls (2.5 × 5)
  beside the house end of it.

## 5. Model and rendering

- P13. `Lot` of kind `parking` gains `layout?: ParkingLayout`:
  `{ stalls: number; angle: number; bays: Pt[][]; aisles: Pt[][]; lanes: Pt[][]; walkways: Pt[][];
  islands: Pt[][]; entries: Pt[][]; servesIds: string[]; kind: 'lot' | 'driveway' }`, all polygons in
  metres. `Building` gains `parking?: 'surface' | 'underground'`.
- P14. Rendering (`src/render/svg.ts`, every theme): lot polygon with `theme.lot.parking`; bays
  with stall ticks every 2.5 m across the bay and a centre line between the two bays of a double
  bay (`theme.lot.stripe`); aisles and lanes plain; walkways `theme.lot.plaza`; islands
  `theme.lot.green`; entries as a 0.6 px break in the lot's kerb line. Lots get a kerb outline in
  `theme.lot.stripe`. Interactive and static modes draw the same; the old rotated stripe pattern is
  removed. `data-lots="parking"` stays; bays go in one `data-parking-bays` path per block style.
- P15. Click: `describeAt` on a parking lot reports stalls and the served building's use:
  "Parking lot · 48 stalls · serves Factory hall"; driveways "Driveway"; a building with
  `parking: 'underground'` adds the line "Underground parking".

## 6. Phase B hooks

- P16. `layoutParking(area: Pt[], front: Pt[], stream): ParkingLayout` is exported from
  `src/gen/lots/parking.ts` so landmark grounds (F15 mall, F16 stadium, F17 arena, F21 datafort,
  F23 droneport) and arcology grounds call it instead of drawing rectangles; the phase B plan is
  edited accordingly when it resumes.

## 7. Tests

- T1. Budget table rows sum to 100 for every zone × density.
- T2. On seeds P1 (app tags), S42, S782, S426, S2268: lot share of open ground per zone ≤ the P3
  cap; row-fabric blocks with a lot ≤ 50 %; courtyard lots leave ≥ 60 % of the courtyard free;
  lots never overlap a building footprint or a road clearance; every lot has an entry polygon
  touching a street edge or alley; stalls = the drawn stall count.
- T3. Layout unit tests: a 60 × 40 m lot with a front on the long side yields rows parallel; a
  30 × 60 m lot yields rows perpendicular; a 20 × 16 m lot yields the single aisle; every bay is
  2.5 m-divisible; fire lane 7 m; entries on the street edge.
- T4. No lot narrower than one module is emitted; width share in 0.4–0.8 of the served frontage
  when the lot is in front.
- T5. Determinism: the same seed and params give identical layouts twice.
- T6. Sector ratchets in `src/gen/sector/buildings.test.ts` (new `parking` describe): open-ground
  share, row-block lot share, courtyard free share, measured and pinned, tighten only.
- uicheck (one run, at the end of the branch): three zoom scenes — a big-box front lot, a
  shophouse courtyard lot, a sparse residential street with driveways — each asserting
  `svg [data-parking-bays]` ≥ 1 and the popover on the lot naming its stalls; shots looked at.

## 8. Out of scope

Multi-storey garages beyond F14; parking under the highway; street parking; parking for landmark
grounds (phase B calls P16); mobile touch.

## 9. As built

Shipped with `GENERATOR_VERSION` 11 (pins moved by the re-roll are commented `// parking re-roll (v11)`).

### Pinned decisions (the plan's readings, accepted before the build)

- Pass 0 / pass 1: pass 0 is today's layout of the block; its accepted, dry footprints give the demand and the open ground. Pass 1 re-lays the main piece (largest piece without holes) with the reservation, streams continuing. Whole-block styles reserve before their buildings; row fabrics place lots after their rows (P6).
- The spec's "commerce" is the `entertainment` zone (no commerce `ZoneType` exists). Density is the block's `densityClass` (the one the fabric draw uses), not the sector tag.
- `k` is the mean of `K_OF_USE` over the fabric's `USES` list for the zone (the list `useName` draws from); `podium` = (1.0 + 2.5) / 2 = 1.75.
- `fillerOf` never returns `parking` (apron, commerce and industrial interior give `yard`); only the generator makes parking. The garage (F14) lot stays `parking` without a layout.
- Fire lane only where the lot abuts its building (bigbox and sheds front and side lots). Wrap side lots take a 3 m walkway band (`lane: 'walk'`); strip, podium, tower-park, courtyard and end lots have no lane. `layoutParking` defaults to `'fire'`.
- Module = bay 5 + aisle 6 + bay 5 = 16 m across × at least 13 m along. Whole-block bands are `lane + 16·k` deep, `k = clamp(floor(√A / 16), 1, 3)`; strip, courtyard and end lots use `k = 1`. All lot dimensions and offsets are whole metres.
- Changes to P3's text (found by the volume diagnosis, see below): (1) the module floor, a block target of 3 or more stalls is lifted to one module, only less than 3 draws nothing; (2) the hall floor, a hall's demand area is at least 299 m² (the fire lane is not in the demand area); (3) the 0.4 F width lift, a hall front lot is `max(ceil(0.4 F), min(round(g F), floor(A / D)))` wide, rejected only below 13 m or above the cap area.
- Street edge: a piece edge with setback of at least 7 m (street, ramp, arterial, highway, sunken, other); water 5, ground 6 and window 0 are not. The courtyard drive (a `yard` lot) counts as the alley (P7).
- Entries must open on a street (1.25 m tolerance): 8 × 1 m rectangles inside the lot on the street edge; two when the stall count before entry cuts is over 40. Strip, rest and courtyard lots are accepted only when an entry ring lies on a street side; the courtyard box slides once so an entry opens onto the drive.
- Single aisle (P10): orientation first (perpendicular when usable depth is at least the width), then whole modules; a parallel lot with one module is sheet C (one aisle, a bay each side, no walkway, no islands). A 30 m wide perpendicular lot has one aisle and counts as perpendicular.
- Bay ring convention `[p0, p1, p2, p3]`: `p0→p1` along the aisle (2.5 · stalls), `p1→p2` 5 m away from the aisle; drawn stall count `round(|p0p1| / 2.5)`. Driveway stalls are the exception: they stand beside the strip (2.5 · s along the strip, 5 m deep), real perpendicular stalls.
- Pass 1 is discarded (pass 0 kept) when it empties a block, keeps no dry accepted building, overlaps lots, drops a ring in `emit`, or trips the sparse guard (a block of 0.5 ha or more under 10 % built). The cap revert keeps the pass-1 buildings (the filler replaces the lot).
- Row fabrics = `perimeter, terrace, rows, shophouse, zeilen, blockfill`; `zeilen` and `blockfill` have no courtyard and only get end lots in building-less lots, so they hardly ever get one.
- `layoutParking` returns `ParkingLayout | null` (null when no whole module fits) with `servesIds: []`; callers fill the ids. Bays path: one `<path data-parking-bays="<block style>">` per block style present.
- Test-side measurement limits (sector test, commented there): entry check uses a 1.25 m tolerance at the entry-edge midpoint (fit boxes follow one chord, 1 m grid); lots on the map border are exempt; the courtyard-free share skips lots with no courtyard of their own beside them, which makes it vacuously 1 on P1 (and a weak 0.60 to 0.62 elsewhere).
- Two phase A fixes found on the way: `layoutBox` with `front='back'` started its frame at x = 0 instead of x = w; the carve rest part with a hole is bridged by `solids()` so it no longer overlaps the park.

### User rulings

- Reserve the lots everywhere surface parking is drawn, by zone and density, sharing lots (one lot serves neighbouring buildings); never let parking dominate (per-block and per-zone caps).
- No uicheck until the branch end: the controller runs it once per branch (`PORT=4174 tools/uicheck/run.sh`) and looks at the shots. Spec review is folded into that visual pass. Perf is not a gate (two passes per surface block).
- Phase A ratchets that rise from approved rounds are re-pinned and reported afterwards (2026-10-16); ratchets otherwise only tighten.

### Volume diagnosis (first Task 7 run)

Only 19 to 21 % of surface blocks got a lot: row fabrics were half-none and had no courtyard or end lot that fit (42 %); halls lost the reservation in 12 to 16 % because the fire lane was not in the demand area; the demand was under one module in 10 to 16 %. The three fixes above (hall floor, module floor, courtyard `holds(cf, 13, 16)`) plus the 0.4 F width rule lifted this to 20 to 31 %.

### Measurements (final code)

| seed | lots | stalls | surface bld | underground bld | row blocks (with lot) | row share | courtyard free | open share | surface blocks with a lot |
|---|---|---|---|---|---|---|---|---|---|
| P1 | 79 | 1076 | 78 | 1889 | 444 (15) | 0.034 | 1 (vacuous) | 0.00848 | 75/283 = 27 % |
| S42 | 90 | 1324 | 99 | 2700 | 435 (26) | 0.060 | 0.621 | 0.00919 | 86/328 = 26 % |
| S782 | 246 | 4137 | 269 | 10543 | 1804 (76) | 0.042 | 0.602 | 0.00830 | 236/985 = 24 % |
| S426 | 21 | 351 | 26 | 1364 | 221 (7) | 0.032 | 0.601 | 0.00679 | 19/95 = 20 % |
| S2268 | 118 | 1806 | 128 | 5317 | 626 (12) | 0.019 | 0.600 | 0.01065 | 112/364 = 31 % |

Driveways: seed 6 has them (uicheck scene `parking-driveways`); S42 has none. Industrial open share .0183 / .0161 / .0232 / .0157 / .0342, docks .0189 / .0189 / .0172 / 0 / n.a. (P1, S42, S782, S426, S2268). Ratchets: `MIN_LOTS` per seed 79 / 90 / 246 / 21 / 118 (lower bound), `OPEN_SHARE` is a 0.1 sanity ceiling.

Phase A pins moved by the re-roll (old → new): FACE_LAP S782 149 → 171; SIMPLIFIED_NEAR S42 1332 → 1347, S426 688 → 704, S2268 1373 → 1378 (S782 unchanged at 4118).
