# Parking v2 — strategy by demand and land value

Status: as built (v12), see §8 (2026-10-18). Branch `spec/parking-v2`, built on parking v1
(docs/specs/2026-10-16-parking-design.md, merged a16cdf1). Replaces v1 §2 (budget) and §3
(placement); keeps v1 §4 (layout inside a lot), §5 (model, rendering, popover) and the block-stage
nested-block cut.

## 1. Why v2

The user's visual pass on v1: "uniform random signature. The lots are small and roughly the same
size, and they're sprinkled at similar density across Upper Junction, Neon Gardens and Carbon Yards.
Carbon Yards, which should be full of parking, gets about as much as the residential areas."

v1 draws a parking mode per block by zone odds, then caps and a one-module minimum flatten every
lot to the same size, and nothing pools demand. v2 makes parking follow from demand per building
and from land value: cheap land gets surface lots, expensive land hides parking in or under
buildings, and demand in dense areas pools into a few large garages. The result is meant to be
uneven: most blocks show no lot at all, a few show large ones.

User rulings carried over from v1: real layouts (v1 §4), lots never the building's width, metric
only, Realschule math, seeded streams only, perf not a gate, uicheck once per branch, ratchets
re-pinned and reported afterwards, spec review folded into the visual pass unless the user says
otherwise (this time the user reviews the spec first).

## 2. Land value (per block)

- V1. `landValue(block) ∈ {0, 1, 2, 3, 4}` = zone base (corp 3, entertainment 3, residential 2,
  docks 1, industrial 1, slum 0) + 1 if the block centre lies within a quarter of the sector side
  from the sector centre − 1 if it lies in the outer quarter + density tag (packed +1, sparse −1),
  clamped to 0–4. Stored on the block as `block.landValue` for the popover ("Land value: 3 of 4").
- V2. Nothing else in the generator reads land value in this round.

## 3. Demand (per building, kept from v1 P2 with new rates)

- V3. stalls = round(footprint m² / 100 × k), k by use (from `uses.ts`): retail and entertainment
  2.5, offices 1.5, industry 1.0, housing 1.0 (one space per flat: rows, zeilen, perimeter,
  blockfill, terrace at 0.7), villas and detached 2 (as driveway stalls), hive cells 0.
- V4. Block demand D = sum over the block's buildings. Lot area target = D × 25 m². There is no
  cap on the share of open ground any more; the strategy decides what is visible.

## 4. Strategy (per block, by fabric × land value)

The block draws nothing by chance; the strategy is fixed per fabric and land value, with one seeded
draw only where the table says "sometimes". "Hidden" means underground or inside: nothing drawn,
`Building.parking = 'underground'`, popover says so. "Street" means on-street, nothing drawn.

| fabric | land value 0–1 (cheap) | 2 | 3–4 (expensive) |
|---|---|---|---|
| bigbox, strip (retail/commerce) | front lot 1–3 × footprint, facing the arterial or highway | same, 1–2 × | front lot 1 ×; sometimes (30 %) a parking deck as F14 instead (in corp/entertainment districts: deck 30 %, else hidden) |
| sheds, bigbox in industrial/docks | employee lot (D stalls) at the office end + truck yard and loading apron at the back or side, on nearly every parcel (90 %) | same | same |
| zeilen (slab estates) | lots beside the slabs, flush to them, area 0.5 × footprint, rest hidden; no garage row | same | lots at 0.35 × footprint, rest hidden |
| tower-park | one lot beside the towers (D stalls, capped at 2 × the largest tower footprint) | parking deck (F14) sometimes (50 %), else hidden | hidden |
| terrace, rows | garage row (Garagenhof) at a block end or in the interior lane, 40 % of blocks; else street | garage row 20 %; else street | street / hidden |
| perimeter, shophouse, blockfill | gap-site lot where a vacant lot exists (v1 vacancy draw), else paved courtyard (≤ 40 % of the courtyard) 30 % | gap-site lot only | hidden (ramp only, not drawn) |
| villas, detached | driveway + 1–2 stalls per house; a surface lot only at an amenity cluster (a block with ≥ 3 non-housing uses: lot of D stalls at the amenity) | same | same |
| podium | hidden | hidden | hidden |
| plaza, garage, megablock, compound, landmark, arcology | unchanged / none | | |

- V5. Pooled garages (CBD rule): for every corp or entertainment district with land value ≥ 3, sum
  the hidden demand of its blocks; for every 600 stalls place one multi-storey garage: the block
  nearest an arterial whose fit box holds 60 × 40 m becomes the `garage` fabric (F14, v1), 4 decks
  (popover "Parking garage · ~600 stalls on 4 decks"); at most 3 per district; the rest stays hidden.
- V6. Garage row (Garagenhof): a row of 3 × 6 m garage boxes with a 6 m lane in front, 6–16 boxes,
  along a block end or the interior lane, drawn as one `B1`-like mass with box lines as details
  (`shape: 'G1'`, use "garage row"); it replaces nothing and is placed only where v1's end lot or
  courtyard fit succeeds; never more than one per block.
- V7. Industrial parcel: the employee lot (v1 front/side reservation, D stalls, two modules
  minimum) sits at the office end (the end nearest the street corner); the truck yard is a plain
  `yard` lot behind or beside the hall sized 1–2 × footprint with a loading apron strip of 12 m
  along the hall (drawn as the lot's plain paving with no bays); 90 % of parcels, the rest street.
- V8. Retail front lot: 1–3 × footprint (draw on the block stream) but never over the block's
  open ground; rows aligned to the hall front, facing the street of highest class touching the
  block (highway > arterial > street).
- V9. Zeilen lots lie in the gaps between slabs (the v1 `interior` pieces), rows parallel to the
  slabs, one entry from the access side; each lot is flush to the slab below its gap (first margin: the slab above); no garage row.
- V10. Gap-site lot: a v1 vacant lot (`LotOut.vacant`) in perimeter/shophouse/blockfill becomes a
  parking lot (single or double bay as fits) with entry on the street; at most one per block.
- V11. Overflow (demand not met by the chosen form) is on-street and draws nothing; the popover
  shows "Parking: on street" for buildings with no lot and no hidden parking.
- V12. Size variety is a goal, not a side effect: T2 pins the distribution (see §6).

## 5. Placement rules (kept from v1, binding)

- Every lot touches a street with an entry gap (v1 P7, entry on a street within 1.25 m).
- Lots are rectangles aligned to the street or the served building, in multiples of the module.
- Commercial and industrial lots go between the building and the street; residential lots beside
  or behind buildings or between slabs.
- A lot never overlaps a building or a road clearance; pass 1 is discarded on overlap (v1).

## 6. Tests

- T1. Land value: the five reference seeds have blocks at every value 0–4; corp near the centre is
  ≥ 3; slum at the edge is 0.
- T2. Distribution, per reference seed: share of blocks with a visible lot ≤ 35 % and ≥ 8 %;
  the lot-size distribution (lots, decks and truck yards; not driveways or garage rows) has
  p90 ≥ 2 × median (measured 2026-10-19: ~2–3; the 4 × goal moved to ROADMAP) (variety); industrial/docks
  blocks with a lot ≥ 70 % of their surface-eligible parcels; residential rows/terrace blocks with a
  lot ≤ 30 %; corp districts with land value ≥ 3: at most 3 garages and ≤ 10 % of blocks with a
  surface lot. Pinned at measured values, tighten only.
- T3. Pooled garages: every garage block is within 150 m of an arterial, fit box holds 60 × 40.
- T4. Garage rows: boxes 3 × 6 m, lane 6 m, 6–16 boxes, on a street or the interior lane.
- T5. v1 invariants stay: no lot overlaps a building/road/water/another lot; every lot has an entry;
  determinism; the nested-block test.
- uicheck (once at the branch end): an industrial parcel (employee lot + truck yard), a zeilen
  estate with a lot beside its slab, a corp district with one pooled garage and
  hidden parking, a retail front lot facing an arterial; popover on each; shots looked at.

## 7. Out of scope (ROADMAP)

Parked-car marks along kerbs; transit factor; era factor; cyberpunk hooks (gap-site night markets,
fenced half-empty industrial lots, dead-mall lots, stacker garages as tall windowless towers);
landmark grounds (phase B via `layoutParking`).

## 8. As built

Shipped with `GENERATOR_VERSION` 12 (pins moved by the re-roll are commented `// parking v2 re-roll (v12)`). The stream is `'parking-v2'` per block (replaces v1's `'parking'`); v1's never-dominate caps are gone.

### Pinned decisions (the plan's readings)

- V1: zone base from `district.zone`; density is the block's `densityClass`, not the sector tag; centre +1 within S / 4 of the middle, outer quarter -1 within S / 8 of the border (S = size in m).
- V3 per building is a per-block mean, because building ids (and so uses) come after layout: `D = round(F0 / 100 · useK)`, terrace housing 0.7.
- Strategy rows: `bigbox` in industrial/docks and every `sheds` block = industrial; other `bigbox` and `strip` = retail; `terrace`, `rows` = rows; `perimeter`, `shophouse`, `blockfill` = courtyard; `villas`, `detached` = houses; everything else and arcology homes = none. Rows at land value 3 = street, 4 = hidden.
- Deck (F14): one `parking` lot with layout kind `'deck'`, stalls 3 · floor(w · d / 25), one 8 × 1 m entry, box at least 30 × 24 m. Tower-park deck that does not fit leaves the block hidden.
- Retail (V8): front style only, on the side with the highest class (highway or sunken > arterial > street > ramp), area `mult · F0` capped by open ground.
- Industrial (V7): employee lot at the end nearer a street corner, area `max(25 · D, 507)`; truck yard is a `yard` lot (1 to 2 × hall) with a 12 m apron (`Lot.apron`).
- Reservation depth: `k` counts down from `clamp(floor(√A / 16), 1, 3)` to 1 per style (v1 jumped to a floor).
- Zeilen (V9): gaps between consecutive slabs plus the margins; clearance of 18 m or more takes a double module (16 m), 13 m or more a single bay (11 m).
- Tower-park lot area `min(25 · D, 2 · maxFp)`; podium is hidden at every land value.
- User visual pass 2026-10-19: zeilen no garage rows, share 0.5/0.5/0.35, lots hug the slabs (lot serves the one slab it touches).
- Garage row (V6): `n = clamp(D, 6, 16)` boxes, `G1` building, layout kind `'garages'`; end lot first, then courtyard; never an end house.
- Gap-site (V10): v1 `endLot` on vacant lots only; `blockfill` parks on the street.
- Villas amenity rule: unreachable (`USES` gives villas only housing names, uses are drawn after layout); not built, on the ROADMAP.
- V5 pooled garages run in `fillLots` between pass 0 and the first emit: per block (not per district) with land value 3 or more, in corp and entertainment districts, in fixed order; `n = min(3, floor(pool / 600))`. The popover stall count is computed (4 decks × footprint / 25 m², rounded to tens), not the fixed "~600".
- `Building.parking`: served = surface; hidden (and the unserved rest of a zeilen block at share < 1) = underground; every other building of a block with a form = street; pooled garage = garage.
- T2 terms: visible lot = layout kind `lot`, `garages` or `deck`; industrial parcels = industrial/docks `bigbox` or `sheds` blocks.

### Rules changed in the build

- Task 8b rulings: variety counts truck yards and the floor is 2 (the 4 × goal is on the ROADMAP); retail strips park on their own street (the side they build on); retail at land value 3 or more in corp and entertainment districts is deck 30 %, else hidden; a deck form never falls back to a surface lot (a deck or nothing, the buildings go underground).
- Industrial fix wave: employee lots are pushed out to the piece rim, the entry (P7) is checked instead of the lot-edge midpoint, `front` and `side` styles are both tried, sheds' rest floor is 30 × 30, pass 1 counts paved ground (lots, decks, truck yards) toward the sparse floor for at most half of it.
- Truck-yard finding (re-measured 2026-10-19 on P1, seed 42 with the arcology tag set of the sector tests): of 112 industrial parcels (industrial/docks `bigbox` or `sheds` blocks), 83 get an employee lot and 30 of those a yard; the 53 misses mostly have no street-touching box behind or beside the hall (reason found in Task 9, count not re-measured; ROADMAP).
- Popover: truck yard, garage row (`Garage row · N garages`) and deck (`Parking deck · N stalls`) lines; an apron lot shows no `Lot:` line.

### Measurement (Task 8 fix wave, all five reference seeds)

| | P1 | S42 | S782 | S426 | S2268 |
|---|---|---|---|---|---|
| blocks counted | 621 | 627 | 2377 | 264 | 913 |
| visible share (8-35 %) | 0.274 | 0.270 | 0.235 | 0.171 | 0.211 |
| lots | 151 | 148 | 519 | 42 | 180 |
| garage rows | 28 | 29 | 122 | 5 | 19 |
| decks | 2 | 1 | 18 | 0 | 3 |
| pooled garages | 10 | 17 | 62 | 7 | 41 |
| driveways | 0 | 15 | 2 | 0 | 0 |
| industrial share (>= 0.70) | 0.741 | 0.773 | 0.797 | 0.708 | 0.790 |
| residential rows/terrace share (<= 0.30) | 0.048 | 0.092 | 0.045 | 0 | 0.058 |
| worst corp lv >= 3 surface share (<= 0.10) | 0 | 0 | 0 | 0 | 0 |
| max garages per corp district (<= 3) | 2 | 3 | 3 | 3 | 3 |

After Task 8b: p90/median (lots, decks, truck yards) 2.55 / 2.57 / 2.62 / 2.79 / 2.23; truck yards 30 / 27 / 78 / 4 / 56.

### Moved pins (v12)

- SPARSE: S42 11 -> 17, S782 29 -> 58 (significant rise, flagged: the paved-ground credit).
- MIN_LOTS: P1 126 -> 181 -> 187 -> 186, S42 146 -> 193 -> 199 -> 198, S782 394 -> 661 -> 666, S426 34 -> 47, S2268 164 -> 202 -> 198 -> 197.
- VISIBLE (Task 8b): P1 0.274 -> 0.284, S42 0.27 -> 0.28, S782 0.236 -> 0.238, S2268 0.212 -> 0.208.
- P90_RATIO: new measure, pinned as measured (see above).
- Not moved: OPEN_SHARE, COURT_FREE, FACE_LAP, SIMPLIFIED_NEAR, IND_SHARE, ROWRES_SHARE, CORP_SURF.

### uicheck

Scenes `parking-industrial`, `parking-zeilen`, `parking-pooled`, `parking-retail`; each scene's comment in `tools/uicheck/check.mjs` names its seed and block, and `tools/uicheck/probe.mts` re-derives the points.
