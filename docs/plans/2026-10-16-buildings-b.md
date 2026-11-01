# Buildings Phase B (Grounds, Landmarks, Zeilen, Parks, Entrance Parking) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Arcologies own a round, square, district or park ground with annexes; the `podium` fabric fills its block; 22 civic landmarks plus supermarkets, a clinic with its park and neighbourhood parks sit on their own grounds with names and POIs; zeilen estates draw seven variants with stairwells and balconies; corp districts gain office parks; every phase B building parks at its entrance on full-front lots joined by one estate drive network; a click on any of them says what it is.

**Architecture:** One parking-at-the-entrance engine (`src/gen/lots/entrance.ts`: entrance edges, facing pairs, full-front single/shared lots, the estate drive network) is built first and used by every later layout. Ground type, access and the square shift are drawn in `src/gen/landmarks/place.ts`; the district/park claim (blocks merged, streets removed) is `src/gen/landmarks/grounds.ts` called in `generateSector` between `toBlocks` and `markWetSpans`; ground contents (annexes, plaza, drive, green, visitor lot) are `src/gen/lots/arcology.ts`. Landmarks are data (`src/gen/lots/landmark-table.ts`: table + one contents function per kind in a local ground frame) plus site pickers (`src/gen/lots/landmark-sites.ts`) that `fillLots` runs before its block loop; park contents are `src/gen/lots/parks.ts`; zeilen variants move to `src/gen/lots/zeilen.ts`; `officepark` is a `layoutBase` case. Names, POIs and the click popover hang off `SectorModel.landmarks`.

**Tech Stack:** TypeScript, vitest, clipper2-js via `src/gen/clip.ts`, Playwright uicheck (`tools/uicheck/check.mjs`).

**Spec:** `docs/specs/2026-10-15-buildings-design.md` §4 (R35–R61), §5 "Phase B" (T18–T34, uicheck B), §6. §3.11 "As built (phase A)" describes the code this plan starts from; parking v2 as built is `docs/specs/2026-10-18-parking-v2-design.md` §8. House style: `docs/plans/2026-10-15-buildings-a.md`. The zeilen catalogue sheet `temp/sheet/zeilen.html` is reference only.

## Global Constraints

- Branch `spec/buildings-b` (main with parking v1 and v2 merged in); spec edits and implementation land here; no PR, no push.
- Parking v2 is in (`src/gen/lots/parking.ts`: `layoutBox`, `layoutParking`, `planFor`, `strategyFor`; `src/gen/lots/layout.ts`: `parkLot`, `carve`, `cutter`). Ground parking is never a drawn rectangle: every landmark, arcology, F24, F25, zeilen and `officepark` lot is a `LotOut` with `parking.layout` from `layoutBox` (via `parkLot`), areas per R48 and R61.
- Metric only (m, m², ha). No imperial units anywhere.
- No `process.env` (or any Node-only global) in `src/`, not even uncommitted.
- Math at German Realschule level: distances, angles, chances, weights, dot/cross products, path lengths summed along segments. No linear algebra beyond dot/cross, no calculus.
- All randomness through seeded streams: per block `stream(name, block)` = `mulberry32(hashSeed(params.seed, name, block.id))`, per sector or landmark `mulberry32(hashSeed(...))`. Never `Math.random`. New streams: `('landmarks', 'ground')`, `'arcology-annex'` (per arcology id), `'landmark-grounds'` (sector), `'landmark-contents'` (per block); the podium and zeilen variants draw on the block's existing `'fabric'` stream; R61 lots and drives draw on the block's existing `'parking-v2'` stream.
- Every loop that places, retries or clips must provably terminate: fixed try counts (40 per box or drive segment), fixed walks (≤ 4 steps), loops over finite arrays only (lots, ≤ 4 accesses, 3 path shapes); no `while` on a clipper result. Clipping goes through `src/gen/clip.ts` (it wraps the clipper2-js `getIntersectPoint` fix).
- `GENERATOR_VERSION` (`src/gen/types.ts`) 12 → 13 in Task 20 (parking v2 shipped 12). Re-pins in Task 20 carry the comment `// buildings re-roll (v13): old -> new`.
- Ratchets in `src/gen/sector/buildings.test.ts`: inside Tasks 1–19 a ratchet or sector pin that moves stays red and is listed in the task report (old/new, cause), except the `place.test.ts` arcology-sector pins that Tasks 3 and 6 re-pin with the v13 comment (expected moves); Task 20 re-pins rising ratchets itself with the v13 comment and reports every move, significant rises flagged to the user afterwards (user rule 2026-10-18); falling floors stay as they are. A test dodge is never a fix. `GROUND_NEAR` is 0 (spec T20), never a measured pin: a non-zero count is reported BLOCKED. Exact pins this plan introduces (`F24_COUNT`, `PARK_COUNT`) are measured in the task that adds them and re-measured, with the comment, by any later task whose site picks move them.
- "Expected: PASS" in a step means the task's own tests; sector ratchets and pins that move stay red until Task 20 and are listed in the report.
- Vitest: one process at a time, always `npx vitest run --dir <dir> -t '<name>'` (never a bare file path: `temp/` holds copies; never the full suite inside Tasks 1–19). Kill stale `vite-node` by PID, never `pkill -f`. Never `git stash`.
- `npx tsc -b --noEmit` clean before every commit. Conventional Commits, no `Co-Authored-By` / "Generated with" lines (check `git log -1 --format=%B`).
- Implementers do not run uicheck; the controller runs `PORT=4174 tools/uicheck/run.sh` once for the branch (after Task 20) and opens every new shot. Scene coordinates are measured once, in Task 18, after the last generator change (earlier coordinates would drift with every re-roll); Task 19 adds the click scene on Task 18's views. Scratch scripts live in `temp/buildings/` (gitignored). All scene maps are 4 km (`zoomShot` assumes 4000 m).
- Perf is not a gate.
- No generator fixes inside Task 20: a generator defect found there becomes a fix round on the task that owns the code (then Task 20 resumes).
- Road, block and district tests may move only on sectors with an arcology (R35 changes access and ring shape, R38/R47 remove streets); a move elsewhere is a bug in this branch.
- Reference seeds as in `buildings.test.ts`: S42, S782, S426, S2268 (`SEEDS`), plus `P1` where the spec names it.

Decisions this plan pins (the spec leaves them open):
- **Access stream alignment:** the access stream draws for every arcology exactly as today (access, then ring shape if the drawn access is `ring`, then side if `half`/`boulevard`); a `square` ground then overrides to `ring` / `square` / no side, a `district` or `park` ground to `embedded` / no ring shape / no side. Round with `ring` maps the ring-shape draw to `circle` (< 0.5) or `octagon`. The `(design, access)` walk and its `used` set apply to round grounds only.
- **Ground draw:** `u = groundRng.next()`. Tasks 3–5 draw over `['round', 'square', 'district']` with R35's weights renormalised (round `u < 0.40`, square `< 0.40 + 1/3`, else district; walk `k = (k + 1) % 3`, ≤ 3 steps); Task 6 adds park: round `u < 0.30`, square `< 0.55`, district `< 0.75`, else park, walk `% 4` over `['round', 'square', 'district', 'park']` (≤ 4 steps). No ground type exists before its layout does.
- **Square shift:** side `s = groundRng.chance(0.5) ? 1 : -1`, drawn right after that arcology's ground draw, square only. `Arcology.towerAt = center + s * min(0.25 r, 30) * (cos angle, sin angle)`; `center` stays the ground and ring centre; `footprint` is the design at `towerAt`.
- **Tower circle:** centre `towerAt`, radius = the largest distance from `towerAt` to a `footprint` vertex.
- **Annex sizes (m, 2 m grid):** A11 side `2 * int(9, 15)`; A3 `w = 2 * int(15, 30)`, `d = max(10, 2 * round(w * (0.15 + 0.25 u) / 2))`; A21 `w = 2 * int(15, 25)`, `d = max(18, 2 * round(w * (0.45 + 0.30 u) / 2))`; A22 `w = 2 * int(25, 40)`, `d = max(18, 2 * round(w * (0.25 + 0.20 u) / 2))`. Long side along the frame x. Weights by rarity: A11 1, A3 0.35, A21 0.08, A22 0.08.
- **Square annexes (C2):** 1–2, area = the ground square, frame angle = `angle`, margin 6, apart 10, ≥ 10 m from the tower circle, the whole box in the half of the ground opposite the shift.
- **District and park ground claim (C3, C4):** the face = the `District` whose `poly` holds the centre; claimed = its blocks with centroid ≤ r + 200 m from the centre; ground = largest outer ring of their union; only blocks whose centroid lies in that ring are claimed. The merged block keeps the id of the claimed block holding the centre (else the first claimed) and its array position, `style: 'arcology'`, `flags.arcology`. No claimed block → the arcology becomes `round` (embedded, octagon plaza) with `groundFallback: true` (new optional `Arcology` field); T18's `(design, ground)` uniqueness skips fallback arcologies. The octagon r + 40 stays the obstacle during tracing; `plaza` becomes the ground after the claim.
- **District contents:** "≥ 6 m inside the edge" is measured from the ground's R2 buildable (the ground ring's street edges are centrelines); annexes 3–6, margin 6, apart 20, ≥ 20 m from the tower circle, frame angle = `longestEdgeAngle(ground)`. Plaza = main piece ∩ 24-gon of radius r + 60 round `center`; walkways = 4 m wide rectangles from `center` to each annex centroid, minus plaza and annexes; green = the rest; other buildable pieces green. Every annex is its own lot (kind `building`, poly = footprint) cut out of the others.
- **Drives reach the street (controller ruling 5):** every drive polygon (C4 drive, R61 drives, `officepark` drive) is clipped to the BLOCK footprint, not the setback piece; the entry leg crosses the setback band to the street edge (the footprint edge, a road centreline); every other leg and every lot stays inside the buildable piece. The C4 drive runs from `center` to the nearest point of the nearest arterial centreline within 600 m of `center` (else of the nearest road); T31 holds as written (ends within 1 m of a road centreline). The C4 visitor lot touches the ground edge, so C4 needs no estate drive.
- **Arcology visitor lots (R48):** the 60 × 27 box sits inside the main buildable piece, centred on the piece side nearest `nearestRoadPt(center, roads)` (C1/C2) or on the piece's longest side with setback ≥ 7 (C3), long side along that side's chord; `front` = the box edge facing the tower, `street` = the box edge on the side. Round grounds without a ring block (the R22 plaza is a hole between blocks, not a block) get no visitor lot (T33 "or absent").
- **R48 lots are `parkLot(box, front, street, 'none', serves, rng)` on the table box** (lane `none`: R61.3 keeps lots snug; `layoutBox` already stacks floor(depth / 16) modules from the front edge, which is R61.9's stacking). The table box is the cap and keeps its size; R61 adds the entrance edge of the main building and the estate drive when the box does not open on a street. The F15 mall lot is the R48 90 × 40 band on the street side (box [20, 0, 110, 40]). Spec gaps the table leaves, fixed here: F16 ground 160 × 150 and F17 ground 110 × 140 (contents moved 30 m back; a 27 m box fits nowhere in front of a 150 × 110 stadium or a Ø 90 arena in their R42 grounds); F21 box building at y 17–67 and lot [56, 86] × [0, 16] (the 10 m band between the fences cannot hold 16 m); F23 control moved to [50, 80] × [4, 24] beside the lot [8, 48] × [0, 16] (40 m does not fit beside the R42 position).
- **R61 lots:** single lot = `layoutBox(box, 'front', street, 'none', rng, 'front')` (new `single` value `'front'`: the bay on the facade, the aisle on the far side); shared and double = `parkLot(box, 'front', street, 'none', serves, rng)`; lot length = 2.5 × floor(L / 2.5) centred on the facade; single lots 1 m off the facade, shared lots centred in the clear gap; `street` = the box edge (`start`, `end` or `back`) whose midpoint is nearest a street side (setback ≥ 7) of the piece. Overlap shortening (R61.9): each 2.5 m step cuts the end whose last 2.5 m slice overlaps more (`start` on a tie).
- **Estate drive network (R61.8):** the network is a list of centreline segments (entry legs, drive legs, the aisle centrelines of every lot's `layout.aisles`); a drive path's polygon is the union of 6 m rectangles round its legs with 3 m square caps, clipped to the block footprint; every drive lot keeps its centreline in `ParkingLayout.path` (new optional field) so seed tests can rebuild the network; entry candidates = the drawn point, then ±4k m along the chord inside the middle 60 % (k = 1..10, alternating); an entry leg is 6 m long, perpendicular to the piece edge at the point and clamped to 90 ± 15° of the side chord; attach points on an entry leg are its inner end only; the 40 tries per segment are the nearest network point, then points ±2k m along the network (k = 1..20, alternating), each with the 3 path shapes; w = shortest path along the segment graph (endpoints and attach points as nodes); `Estate.accesses` lists every access as `{ kind: 'drawn' | 'detour'; at: Pt }` (a `seed` drive counts as drawn), not lots opening on a street themselves (d), total ≤ 4; a block without a street side (setback ≥ 7) gets no access and its lots go to the stub rule.
- **Pairing (R61.2, as the spec says):** over the placed frame slabs in y order, try the grouping 1+2, 3+4, … and the grouping 2+3, 4+5, …, keep the one with more kept pairs (tie: the first); "clear room" of a lone slab's side = the smallest free distance along the side's normal, sampled every 2 m along it, to a building or the piece edge, capped at 30 m.
- **ParkForm `entrance`:** `{ kind: 'entrance' }` replaces `{ kind: 'zeilen'; share }`; `STRATEGY.zeilen` and the new `STRATEGY.officepark` are `all(entrance)`; `planFor` gives it `area = openM2` (the cap only). `zeilenPark` and the V9 gap lots are deleted. Unserved buildings of an `entrance` block park `underground` (zeilen) or `street` (officepark).
- **Entrance through emit:** `Bld.entrance` is an edge index; `emit` makes rings counter-clockwise, so it maps the index through `ccwEntrance` (reversed ring: edge e becomes edge `(n - 2 - e + n) % n`).
- **Landmark sites:** a block's ground goes in its largest buildable piece; fit box on the piece's longest side chord (as whole-block fabrics); ground first number along the chord, second inward; else rotated 90°; centred. `Landmark.center` = ground centre, `angle` = ground x axis. F24 is front-aligned instead (R55): the ground's x axis on the chosen side's chord, centred on its midpoint, y = 0 on the piece edge, the side's qualifying chords longest first.
- **Landmark lots:** ground lot (kind = the kind's filler) = ground − sub-lots; sub-lots in table order = (sub ∩ ground) − buildings − earlier sub-lots (so a building may reach into a forecourt); a sub whose kind equals the filler is skipped; R48 parking boxes and R58 park areas are sub-lots of their own; rest of every piece = `yard`. All landmark buildings sit in the ground lot. Elements < 60 m² move to `Landmark.details`. The largest landmark building gets `entrance` toward the ground's front midpoint (R61.1).
- **Detail split:** roof marks (dome, pitch, inner rings) are `Building.details`; ground marks (fences, walls, paths, pads, trees, wheel, star, chimney, minaret, courtyard wall, base ring, guard hut, pavilions) are `Landmark.details`; C4 trees are `Arcology.details`; all render in the R32 details path.
- **Local landmarks:** `LANDMARK_KINDS` holds 25 kinds (R43 order); `R40_KINDS` = its first 22 (the R40 draw never picks F24–F26). F24's discounter is `Landmark.variant: 'discounter'` (the name pattern list is `variant ?? kind`; the POI `type` is always the kind, R59); `useName` tells it by hall area (< 1100 m² discounter). District "centroid" = `District.labelAt`; district area = `|ringArea(poly)|`; a park block's buildable area = its largest piece; "most blocks sparse" = more than half of the district's blocks of density class `sparse`.
- **Park contents (R58):** frame = the area's fit box on its longest chord; pond quarter drawn `rng.int(0, 3)` then walked in order 0..3; pavilion shape `rng.chance(0.5)` (square 7 × 7, else octagon 8.5 m across flats), corner `rng.int(0, 3)`, centre 3 m + half its size off both path edges; trees: the keep chance is drawn for every 12 m grid point in row order, then tested; the pond is a `pool` lot inside the green lot (as villas pools).
- **Zeilen draws:** `'fabric'`: variant (`rng.weighted`), then t (`rng.pick([11, 12, 13])`); `rng.lots`: R14's order (twist sign, twist size, first offset, spacings) for every frame variant, `angled` using the sign only and then drawing the head end (`chance(0.5)`), `offset` then drawing the shift sign once per block (R51); `rng.shapes`: `placeBoxes` for the H tower, `fitShape` per A3 slab. A24 and A25 footprints come from `offsetSlab`/`lSlab` with the block's t (A25 arm = t, R50) and sign; `offset` lays an A24 only where L ≥ 44 m (two segments ≥ 22 m), a shorter slab of that row stays an A3. Without `ctx.rng.fabric` the layout is `plain` with t = 12. Fit tests run before any `lots` draw so a fallback `plain` equals a forced one. Slab lengths are on the 2 m grid for every variant (plain included, 30 m floor). T23's subset clause is tested: `drawZeilen(rng, allowed?)` draws among `allowed` by the R49 weights renormalised (production passes none = all seven).
- **Spec test wording fixed by later rulings (Task 20 amends spec T32 and T34 openly):** T32's "exactly one parking lot" yields to R61: T32 asserts ≥ 1 lot with stalls > 0 AND a lot at every office building's entrance. T34's facade clause (2.05 m single, 3.05 m shared) covers zeilen and `officepark` lots (R48 boxes are table-placed and F24's lot keeps its 4 m walkway); T34's network, 90 ± 15° and detour checks run over EVERY block that has drive lots (zeilen, officepark, F24, F25, landmark and arcology grounds), the detour check through `detourViolations` on the stored `path`s. The 0.3 / 0.1 access shares are measured on 40 synthetic blocks through the real `estateDrives` (± 0.08, drawn accesses only), not on 40 generated sectors. The two access draws are independent (`chance(0.3)` on ≥ 1 ha, `chance(0.1)` on ≥ 2 ha).
- **Annex use names (R46 "corp column"):** A11 `office tower`, A3 `office block`, A21 `conference hall`, A22 `atrium hall`.
- **POI exclusion:** lottery candidates exclude buildings with shape `F1`–`F25` except `F14` (a landmark block holds no others; a park block holds none) and, as today, buildings in an arcology `plaza` (now the ground).

## Review Focus

1. A block whose pieces have no street side (water and window edges only) must lay its R61 lots without an access: stubs or dropped lots, never a crash or a drive across the water: Task 2 test `a piece without a street side drops or stubs its lots`.
2. `emit` turns clockwise rings counter-clockwise; the stored entrance must stay on the same physical edge, or every stairwell and T34 check lands on the wrong side: Task 1 test `ccwEntrance keeps the edge of a reversed ring`.
3. A zeilen variant on an L-shaped or slanted piece must fall back to `plain` or stay inside the piece, never place a slab across the notch: Task 14 test `zeilen variants on an L-shaped piece stay inside it`.
4. A district or park arcology whose face holds no block within r + 200 m (drowned, at the window edge) must fall back to a round ground: Task 5 test `a district ground with no block in reach falls back to round`, Task 6 test `a park ground with no block in reach falls back to round`.
5. A sector with no qualifying district or no eligible block gives zero supermarkets, clinics or parks and no error: Task 12 test `no qualifying district gives no F24 or F25`, Task 13 test `no eligible block gives no park`.

---

### Task 1: parking at the entrance, entrance edges and full-front lots (R61.1–R61.7, R61.9)

**Files:**
- Create: `src/gen/lots/entrance.ts`, `src/gen/lots/entrance.test.ts`
- Modify: `src/gen/lots/layout.ts` (`Bld` gains `entrance?: number`), `src/gen/types.ts` (`Building.entrance?: number`), `src/gen/lots/index.ts` (`emit` copies `entrance` through `ccwEntrance`), `src/gen/lots/parking.ts` (`layoutBox` `single` accepts `'front'`), `src/gen/lots/parking.test.ts`

**Interfaces:**
- Consumes: `layoutBox`, `parkLot`, `boxRing`, `subBox`, `FitBox`, `BoxEdge`, `Side`, `PARK` (parking v2).
- Produces:
  - `Bld = { shape; footprint; details; entrance?: number }`; `Building.entrance?: number` (edge i runs from `footprint[i]` to `footprint[i + 1]`).
  - `layoutBox(box, front, street, lane, rng, single: boolean | 'front' = false)`: `'front'` = when no double module fits, one single bay against the `front` edge, aisle on the far side, entry at the aisle end on `street` (or flush along it when `street` is `back`); `true` keeps today's behaviour.
  - `export function ccwEntrance(fp: Pt[], e: number): { fp: Pt[]; e: number }` (pinned mapping)
  - `export function entranceEdge(fp: Pt[], access: Pt): number` (R61.1: the edge whose outward unit normal has the largest dot product with the unit vector from its midpoint to `access`; ties → the longer edge)
  - `export interface Facade { a: Pt; b: Pt; n: Pt }` (a straight piece of an entrance side, outward unit normal `n`)
  - `export interface Fronted { b: Bld; facades: Facade[]; corner?: Pt[] }` (`corner`: the A25 inner corner square, R61.7)
  - `export function entranceFacades(b: Bld): Fronted` (needs `b.entrance`: A3, A11, F*: that edge; A24: every edge on that side whose normal is within 5° of the entrance edge's (one per segment); A25: both inner legs and the inner corner square of side 11)
  - `export function pairFacing(fs: Fronted[]): Array<[number, number]>` (R61.2 off-frame rule: entrance edges parallel ≤ 5°, normals' dot ≤ −0.99, clear 16–22 m, overlap along the edge ≥ 10 m; nearest pairs first; each building once)
  - `export function frontLots(fs: Fronted[], pairs: Array<[number, number]>, piece: Pt[], sides: Side[], rng: Rng, obstacles: Pt[][] = []): LotOut[]` (R61.3–R61.7 and R61.9; lots of kind `parking` with `parking.serves`; the A25 corner square is a `plaza` lot with a `'driveway'` layout (stalls 0, `aisles: [square]`); pairs first (nearest first), then lone buildings by footprint area descending; a rectangle overlapping a building, `obstacles` or an earlier lot by > 0.5 m² is shortened per the pinned rule down to 10 m, then dropped)

- [ ] **Step 1: Write the failing tests**

`parking.test.ts`:
```ts
it('a single front bay lies on the front edge', () => {
  const box = { origin: { x: 0, y: 0 }, angle: 0, w: 60, d: 11 }
  for (const street of ['start', 'end', 'back'] as const) {
    const l = layoutBox(box, 'front', street, 'none', mulberry32(1), 'front')
    expect(l.stalls).toBeGreaterThan(0); for (const b of l.bays) expect(Math.max(...b.map((p) => p.y))).toBeLessThanOrEqual(5 + 1e-6)
    for (const a of l.aisles) expect(Math.min(...a.map((p) => p.y))).toBeGreaterThanOrEqual(5 - 1e-6)
  }
})
```
`entrance.test.ts` (`A3 = (x, y, w, d): Bld` = `{ shape: 'A3', footprint: rectPoly(x, y, w, d), details: [] }`; edges of `rectPoly` 0 south, 1 east, 2 north, 3 west; `piece = rectPoly(-30, -30, 160, 110)`, `sides = sidesOf(piece, piece.map(() => 7.5))`; `xs(l)` = `[min x, max x]` of the lot ring (every facade here runs along x), `off(l, f)` = the smallest and largest distance of the lot ring's vertices from the facade's line):
```ts
it('the entrance faces the access point', () => {
  const fp = rectPoly(0, 0, 40, 20)
  expect(entranceEdge(fp, { x: 20, y: -50 })).toBe(0); expect(entranceEdge(fp, { x: 100, y: 10 })).toBe(1); expect(entranceEdge(fp, { x: 20, y: 80 })).toBe(2)
})
it('ccwEntrance keeps the edge of a reversed ring', () => {
  const cw = [...rectPoly(0, 0, 40, 20)].reverse()                     // compared by end points, not by index
  for (let e = 0; e < 4; e++) { const r = ccwEntrance(cw, e), a = cw[e], b = cw[(e + 1) % 4], c = r.fp[r.e], d = r.fp[(r.e + 1) % 4]
    expect(ringArea(r.fp)).toBeGreaterThan(0); expect(new Set([`${a.x},${a.y}`, `${b.x},${b.y}`])).toEqual(new Set([`${c.x},${c.y}`, `${d.x},${d.y}`])) }
  expect(ccwEntrance(rectPoly(0, 0, 40, 20), 2)).toEqual({ fp: rectPoly(0, 0, 40, 20), e: 2 })
})
it('a facing pair shares one 16 m lot over the full front', () => {   // T34 unit: 60 x 12 slabs 30 m apart, 18 m clear
  const a = { ...A3(0, 0, 60, 12), entrance: 2 }, b = { ...A3(0, 30, 60, 12), entrance: 0 }, fs = [a, b].map(entranceFacades)
  expect(pairFacing(fs)).toEqual([[0, 1]])
  const lots = frontLots(fs, [[0, 1]], piece, sides, mulberry32(1))
  expect(lots).toHaveLength(1); expect(lots[0].parking!.layout.stalls).toBeGreaterThan(0)
  expect(xs(lots[0])).toEqual([0, 60]); expect(off(lots[0], fs[0].facades[0])).toEqual([expect.closeTo(1, 3), expect.closeTo(17, 3)])
})
it('a staggered pair gets a 30 m double row and two 30 m single rows', () => {
  const fs = [{ ...A3(0, 0, 60, 12), entrance: 2 }, { ...A3(30, 30, 60, 12), entrance: 0 }].map(entranceFacades)
  const lots = frontLots(fs, pairFacing(fs), piece, sides, mulberry32(1))
  expect(lots.map((l) => Math.round(Math.abs(ringArea(l.poly)))).sort((x, y) => x - y)).toEqual([330, 330, 480])
  expect(pairOverlapMax(lots.map((l) => l.poly))).toBeLessThanOrEqual(0.5)                    // the single rows' aisles line up with the shared aisle (y 18-24)
})
it('a lone slab gets one 11 m lot along its entrance side, a lone tower a 16 m double row', () => {
  const slab = entranceFacades({ ...A3(0, 0, 61, 12), entrance: 2 }), l = frontLots([slab], [], piece, sides, mulberry32(1))
  expect(l).toHaveLength(1); expect(xs(l[0])).toEqual([0.5, 60.5]); expect(off(l[0], slab.facades[0])).toEqual([expect.closeTo(1, 3), expect.closeTo(12, 3)])
  const tw = entranceFacades({ shape: 'A11', footprint: rectPoly(0, 0, 20, 20), details: [], entrance: 2 }), t = frontLots([tw], [], piece, sides, mulberry32(1))
  expect(off(t[0], tw.facades[0])[1]).toBeCloseTo(17, 3)
})
it('a stepped facade gets one lot rectangle per segment', () => {      // hand-made A24: two 30 m segments 12 deep, the second 3 m further north
  const fp = [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 3 }, { x: 60, y: 3 }, { x: 60, y: 15 }, { x: 30, y: 15 }, { x: 30, y: 12 }, { x: 0, y: 12 }]
  const f = entranceFacades({ shape: 'A24', footprint: fp, details: [], entrance: 4 }), lots = frontLots([f], [], piece, sides, mulberry32(1))
  expect(f.facades).toHaveLength(2); expect(lots).toHaveLength(2)
  lots.forEach((l, i) => expect(off(l, f.facades[i])[0]).toBeLessThanOrEqual(2))
})
it('an L slab parks along both inner legs, the corner paved', () => {
  const fp = [{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 12 }, { x: 12, y: 12 }, { x: 12, y: 40 }, { x: 0, y: 40 }]   // A25: bar 60 x 12, wing 12 x 40; inner legs = edges 2 and 3
  const f = entranceFacades({ shape: 'A25', footprint: fp, details: [], entrance: 2 }), out = frontLots([f], [], piece, sides, mulberry32(1))
  expect(f.facades).toHaveLength(2)
  const lots = out.filter((l) => l.kind === 'parking'), corner = out.filter((l) => l.kind === 'plaza' && l.parking?.layout.kind === 'driveway')
  expect(lots).toHaveLength(2); for (const l of lots) expect(l.parking!.layout.stalls).toBeGreaterThan(0)
  expect(corner).toHaveLength(1); expect(Math.abs(ringArea(corner[0].poly))).toBeCloseTo(121, 0); expect(corner[0].parking!.layout.stalls).toBe(0)
  expect(lots.map((l) => Math.min(off(l, f.facades[0])[0], off(l, f.facades[1])[0])).every((d) => d <= 2)).toBe(true)
  expect(pairOverlapMax(out.map((l) => l.poly))).toBeLessThanOrEqual(0.5); for (const l of out) expect(pairOverlapMax([l.poly, fp])).toBeLessThanOrEqual(0.5)
})
it('a lot that hits a building is shortened in 2.5 m steps, then dropped', () => {
  const s = entranceFacades({ ...A3(0, 0, 60, 12), entrance: 2 })
  expect(xs(frontLots([s], [], piece, sides, mulberry32(1), [rectPoly(55, 13, 20, 20)])[0])).toEqual([0, 55])
  expect(frontLots([s], [], piece, sides, mulberry32(1), [rectPoly(5, 13, 50, 20)])).toEqual([])
})
```
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/lots -t 'single front bay|faces the access|ccwEntrance|facing pair|staggered pair|lone slab|stepped facade|L slab parks|shortened in 2.5'`. Expected: FAIL (`entranceEdge` not defined).
- [ ] **Step 3: Implement** `entrance.ts`, the `layoutBox` value and the `emit` copy (`entrance` survives the gate; buildings without it are unchanged).
- [ ] **Step 4: Run** the same, then `npx vitest run --dir src/gen/lots -t 'parking'`. Expected: PASS (no parking v2 pin moves: no caller passes `'front'` or sets `entrance` yet).
- [ ] **Step 5: Commit** `feat: buildings park at their entrance on full-front lots`

### Task 2: estate drive network (R61.8)

**Files:**
- Modify: `src/gen/lots/entrance.ts`, `src/gen/lots/entrance.test.ts`, `src/gen/lots/fixtures.ts` (`connected`), `src/gen/types.ts` (`ParkingLayout.path?: Pt[]`)

**Interfaces:**
- Consumes: `frontLots`, `Fronted` (Task 1); `clip.union/difference/intersection`; `onStreet` (parking.ts).
- Produces:
  - `export function drivePoly(path: Pt[]): Pt[]` (6 m wide, 3 m square caps)
  - `export function driveLot(path: Pt[], clipTo: Pt[], entry?: boolean): LotOut` (kind `plaza`, `parking.layout` kind `'driveway'`, stalls 0, `aisles: [poly]`, `path`, polygon clipped to `clipTo`; `entries`: a 1 m strip at `path[0]` when `entry`)
  - `export function driveOk(poly: Pt[], piece: Pt[], footprint: Pt[], buildings: Pt[][], lots: Pt[][], ends: Pt[]): boolean` (entry legs inside `footprint`, every other leg inside the piece (0.05 m), ≥ 1 m clear of every building, overlap ≤ 0.5 m² with every lot except within 3 m of `ends`)
  - `export interface Access { kind: 'drawn' | 'detour'; at: Pt }`; `export interface Estate { lots: LotOut[]; drives: LotOut[]; accesses: Access[]; stubs: number; dropped: LotOut[] }` (`lots` = the kept lots, stub drives included in `drives`; callers carve `[...lots, ...drives]`, never the raw `frontLots` result)
  - `export function estateDrives(piece: Pt[], sides: Side[], lots: LotOut[], buildings: Pt[][], rng: Rng, o: { seed?: Pt[]; footprint?: Pt[] } = {}): Estate` (R61.8 a–f with the pinned network; `footprint` (default `piece`) = the block footprint the entry legs reach and the drives are clipped to; `seed`: a drive polyline already on the ground (officepark), counted as the first (drawn) access, so a's draw adds only the further accesses; no lots → no draws, empty estate; drives are cut out of each other in creation order so they touch, never overlap)
  - `export function detourViolations(net: Array<{ poly: Pt[]; layout: ParkingLayout }>, streets: Array<[Pt, Pt]>, footprints: Pt[][]): string[]` (rebuilds the segment graph from the lots' aisles and the drives' `path`s and returns the indices of lots with w > 2 l + 60 m; seed tests use it)

- [ ] **Step 1: Write the failing tests** (`describe('estate drives')`; `connected(polys)` = one component under "touching ≤ 0.05 m", added to `fixtures.ts`; `angleDeg(a, b, c, d)` = the unsigned angle 0–180° between a→b and c→d, local)

```ts
it('three lots in an H layout get one access and one connected drive network', () => {   // T34 unit
  const pc = rectPoly(0, 0, 95, 100), sd = sidesOf(pc, pc.map(() => 7.5))                 // 0.95 ha: one access only
  const bs = [{ ...A3(10, 10, 12, 80), entrance: 1 }, { ...A3(73, 10, 12, 80), entrance: 3 }, { ...A3(38, 44, 20, 12), entrance: 2 }]
  for (let s = 0; s < 20; s++) { const fs = bs.map(entranceFacades), lots = frontLots(fs, pairFacing(fs), pc, sd, mulberry32(s))
    const fp = rectPoly(-7.5, -7.5, 110, 115), e = estateDrives(pc, sd, lots, bs.map((b) => b.footprint), mulberry32(s), { footprint: fp })
    expect(e.accesses).toHaveLength(1); expect(e.lots).toHaveLength(lots.length); expect(connected([...e.lots, ...e.drives].map((l) => l.poly))).toBe(true)
    expect(e.drives.some((d) => d.poly.some((p) => distToRing(p, fp) <= 0.05))).toBe(true)                    // the entry reaches the street edge
    for (const d of e.drives) { expect(insideRing(d.poly, fp, 0.05)).toBe(true); for (const b of bs) expect(pairOverlapMax([d.poly, b.footprint])).toBeLessThanOrEqual(0.5) } }
})
it('every access leaves its street at 90 +- 15 degrees', () => {
  const pc = rectPoly(0, 0, 200, 150), sd = sidesOf(pc, pc.map(() => 7.5)), fp = rectPoly(-7.5, -7.5, 215, 165)
  const bs = [{ ...A3(30, 20, 12, 110), entrance: 1 }, { ...A3(158, 20, 12, 110), entrance: 3 }, { ...A3(80, 60, 40, 12), entrance: 2 }]
  for (let s = 0; s < 40; s++) { const fs = bs.map(entranceFacades), e = estateDrives(pc, sd, frontLots(fs, pairFacing(fs), pc, sd, mulberry32(s)), bs.map((b) => b.footprint), mulberry32(s), { footprint: fp })
    expect(e.accesses.length).toBeGreaterThanOrEqual(1); expect(e.accesses.length).toBeLessThanOrEqual(4)
    for (const a of e.accesses) { const d = e.drives.find((x) => dist(x.parking!.layout.path![0], a.at) <= 0.05)!, [p0, p1] = d.parking!.layout.path!
      const side = sd.reduce((b, x) => (distToPolyline(a.at, x.chord) < distToPolyline(a.at, b.chord) ? x : b)), ang = angleDeg(p0, p1, side.chord[0], side.chord[1])   // 0-180
      expect(ang, `seed ${s}`).toBeGreaterThanOrEqual(75); expect(ang, `seed ${s}`).toBeLessThanOrEqual(105) } }
})
it('access counts follow 0.3 and 0.1', () => {
  const pc = rectPoly(0, 0, 250, 100), sd = sidesOf(pc, pc.map(() => 7.5)), b = { ...A3(95, 44, 60, 12), entrance: 2 }   // 2.5 ha, one lot near the middle
  const n = [0, 0, 0, 0]                                                                   // drawn accesses: 1-3
  for (let s = 0; s < 1000; s++) { const lots = frontLots([entranceFacades(b)], [], pc, sd, mulberry32(s)); n[estateDrives(pc, sd, lots, [b.footprint], mulberry32(s)).accesses.filter((a) => a.kind === 'drawn').length]++ }
  expect(n[0]).toBe(0)
  expect(Math.abs((n[2] + n[3]) / 1000 - (0.3 + 0.1 - 0.03))).toBeLessThanOrEqual(0.05); expect(Math.abs(n[3] / 1000 - 0.03)).toBeLessThanOrEqual(0.02)
})
it('a lot on a street side needs no drive', () => {                     // R61.8d: its aisle end lies on the west side
  const pc = rectPoly(0, 0, 120, 80), sd = sidesOf(pc, pc.map(() => 7.5)), b = { ...A3(0, 20, 60, 12), entrance: 2 }
  const lots = frontLots([entranceFacades(b)], [], pc, sd, mulberry32(1)), e = estateDrives(pc, sd, lots, [b.footprint], mulberry32(1))
  expect(e.lots).toHaveLength(1); expect(e.stubs).toBe(0); expect(e.dropped).toEqual([])
  expect(e.lots[0].parking!.layout.entries.some((en) => onStreet(en, sd, 1.25))).toBe(true)
})
it('a detour access is added when the drive way is long', () => {   // R61.8f
  const pc = rectPoly(0, 0, 300, 30), sd = sidesOf(pc, pc.map(() => 7.5)), b = { ...A3(270, 2, 24, 12), entrance: 2 }   // 0.9 ha: no drawn extras
  const lots = frontLots([entranceFacades(b)], [], pc, sd, mulberry32(1))
  const e = estateDrives(pc, sd, lots, [b.footprint], mulberry32(1), { seed: [{ x: 3, y: 0 }, { x: 3, y: 15 }] })
  expect(e.accesses.map((a) => a.kind)).toEqual(['drawn', 'detour']); expect(connected([...e.lots, ...e.drives].map((l) => l.poly))).toBe(true)
  expect(detourViolations([...e.lots, ...e.drives].map((l) => ({ poly: l.poly, layout: l.parking!.layout })), sd.map((x) => x.chord), [b.footprint])).toEqual([])
})
it('a piece without a street side drops or stubs its lots', () => {
  const pc = rectPoly(0, 0, 120, 80), sd = sidesOf(pc, pc.map(() => 5)), b = { ...A3(30, 30, 60, 12), entrance: 2 }   // water on every side
  const e = estateDrives(pc, sd, frontLots([entranceFacades(b)], [], pc, sd, mulberry32(1)), [b.footprint], mulberry32(1))
  expect(e.accesses).toEqual([]); expect(e.drives).toEqual([]); expect(e.lots.length + e.dropped.length).toBe(1)
})
it('a lot the network cannot reach gets a stub or is dropped', () => {
  const pc = rectPoly(0, 0, 120, 80), sd = sidesOf(pc, pc.map(() => 7.5)), b = { ...A3(30, 30, 60, 12), entrance: 2 }            // lot x 30-90, y 43-54
  const walls = [rectPoly(20, 40, 9.5, 20), rectPoly(90.5, 40, 10, 20), rectPoly(25, 54.5, 70, 10)]                          // west, east, north, 0.5 m off the lot
  const e = estateDrives(pc, sd, frontLots([entranceFacades(b)], [], pc, sd, mulberry32(1), walls), [b.footprint, ...walls], mulberry32(1))
  expect(e.lots).toEqual([]); expect(e.dropped).toHaveLength(1); expect(e.stubs).toBe(0)
})
it('a lot with only an aisle extension to the street gets a stub', () => {
  const pc = rectPoly(0, 0, 120, 80), sd = sidesOf(pc, pc.map(() => 7.5)), b = { ...A3(30, 30, 60, 12), entrance: 2 }
  const walls = [rectPoly(20, 40, 9.5, 40), rectPoly(25, 55.5, 64, 24.5)]                                                       // west closed, north 1.5 m off (no 6 m drive fits); east open to the east side
  const e = estateDrives(pc, sd, frontLots([entranceFacades(b)], [], pc, sd, mulberry32(1), walls), [b.footprint, ...walls], mulberry32(5))
  expect(e.lots).toHaveLength(1); expect(e.stubs + e.drives.length).toBeGreaterThanOrEqual(1); expect(connected([...e.lots, ...e.drives].map((l) => l.poly))).toBe(true)
  for (const d of e.drives) for (const w of walls) expect(ringGap(d.poly, w)).toBeGreaterThanOrEqual(1 - 0.05)
})
```
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/lots -t 'estate drives'`. Expected: FAIL.
- [ ] **Step 3: Implement** `drivePoly`, `driveLot`, `driveOk`, `estateDrives`, `detourViolations` (a: accesses on `rng` after the lots: `chance(0.3)` when the piece ≥ 1 ha, then `chance(0.1)` when ≥ 2 ha, side by `rng.weighted` over street-side chord lengths (≤ 3 redraws, then the first unused), point `0.2 + 0.6 * rng.next()` along the chord; b–f per spec and the pinned network; the w graph is a plain shortest-path search over ≤ a few hundred nodes, `ponytail:` comment naming that ceiling).
- [ ] **Step 4: Run** the same, then `npx vitest run --dir src/gen/lots -t 'entrance|facing pair|lone slab'`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: estate drives join every lot of a block into one network`

### Task 3: arcology ground draw, square ground and ring (R35–R37)

**Files:**
- Modify: `src/gen/types.ts` (`ArcologyGround`, `Arcology.ground`, `Arcology.towerAt`, `Arcology.groundFallback?: true`), `src/gen/landmarks/place.ts`, `src/render/landmarks.ts` (design drawn at `towerAt`), every `Arcology` literal in tests (tsc lists them), `src/gen/sector/generate.test.ts` (T22), `src/gen/sector/buildings.test.ts` (`open grounds` test)
- Test: `src/gen/landmarks/place.test.ts`

**Interfaces:**
- Produces: `export type ArcologyGround = 'round' | 'square' | 'district'` (Task 6 adds `'park'`); `Arcology` gains `ground: ArcologyGround; towerAt: Pt; groundFallback?: true` (set by Task 5's claim). `plaza`: round → `octagon(center, r + 40, angle)`; square → the 4-point square of half side r + 40 rotated by `angle`, counter-clockwise; district → the octagon (replaced in Task 5). The draw is the pinned three-type variant. `ringRoad` square: half side r + 60, corner radius 30 (was 0.3 r).

- [ ] **Step 1: Write the failing tests** (`describe('arcology grounds')`)

```ts
it('ground types', () => {                                        // T18
  const n = { round: 0, square: 0, district: 0 }                   // T18 runs on placeLandmarks (before any claim), so no fallback arcology appears here
  for (let seed = 1; seed <= 200; seed++) {
    const as = run(mk({ seed, arcology: true })).out.arcologies
    const pairs = as.map((a) => `${a.design}/${a.ground}`); expect(new Set(pairs).size, `seed ${seed}`).toBe(pairs.length)
    for (const a of as) n[a.ground]++
  }
  const t = n.round + n.square + n.district
  for (const [g, w] of [['round', 0.40], ['square', 1 / 3], ['district', 4 / 15]] as const) expect(Math.abs(n[g] / t - w), g).toBeLessThanOrEqual(0.06)   // R35 renormalised until Task 6
}, 1_800_000)
it('access follows the ground', () => {
  for (let seed = 1; seed <= 60; seed++) for (const a of run(mk({ seed, arcology: true })).out.arcologies) {
    if (a.ground === 'square') { expect(a.access).toBe('ring'); expect(a.ringShape).toBe('square'); expect(a.side).toBeUndefined()
      const sh = Math.min(0.25 * a.radius, 30), dx = a.towerAt.x - a.center.x, dy = a.towerAt.y - a.center.y
      expect(Math.abs(Math.abs(dx * Math.cos(a.angle) + dy * Math.sin(a.angle)) - sh)).toBeLessThan(0.01); expect(Math.abs(-dx * Math.sin(a.angle) + dy * Math.cos(a.angle))).toBeLessThan(0.01)
      expect(a.plaza).toHaveLength(4); for (const p of a.plaza) expect(Math.abs(d(p, a.center) - (a.radius + 40) * Math.SQRT2)).toBeLessThan(0.01) }
    else { expect(a.towerAt).toEqual(a.center) }
    if (a.ground === 'district') { expect(a.access).toBe('embedded'); expect(a.ringShape).toBeUndefined() }
    if (a.ground === 'round' && a.access === 'ring') expect(['circle', 'octagon']).toContain(a.ringShape)
  }
}, 1_800_000)
it('square ring has 30 m corners and holds the ground', () => {
  const a = { ...someSquareArcology }                            // from the seeds above: first with ground 'square'
  const ring = ringRoad(a)!.points, r = a.radius
  expect(Math.max(...ring.map((p) => d(p, a.center)))).toBeCloseTo((r + 30) * Math.SQRT2 + 30, 1)
  for (const p of a.plaza) expect(pointInRings(p, [ring])).toBe(true)
})
```
`generate.test.ts` T22: both loops of `non-ring arcology blocks keep lots outside the plaza` filter `a.ground === 'round'` (comment: `// phase B: square, district and park grounds hold annexes (R37, R38, R47); the rule holds for round grounds (T22)`). `buildings.test.ts`: restrict `arcologies without a ring road mostly get open grounds` to `a.ground === 'round'` (both now, before district grounds get their layout in Task 5).
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/landmarks -t 'arcology grounds'`. Expected: FAIL (`ground` undefined).
- [ ] **Step 3: Implement** in `place.ts`: `groundRng = mulberry32(hashSeed(params.seed, 'landmarks', 'ground'))`; per arcology in order the pinned ground draw and walk, then the square side draw; access per the pinned alignment; `towerAt`, `plaza`, footprint per Interfaces; `ringRoad` corner radius 30. `renderLandmarks` calls `designShape(a.design, a.towerAt, …)`.
- [ ] **Step 4: Run** the same, then `npx vitest run --dir src/gen/landmarks -t 'placeLandmarks'`, then `npx vitest run --dir src/gen/sector -t 'keep lots outside the plaza|open grounds'`. Expected: the new tests PASS. `place.test.ts` pins on arcology sectors move (access override, square ring corner 30 m): re-pin them with `// buildings re-roll (v13): old -> new` and list them in the report (expected per Global Constraints); a move on a sector without an arcology is a bug.
- [ ] **Step 5: Commit** `feat: arcologies draw a round, square or district ground`

### Task 4: square ground annexes, visitor lots, ground edges build a front (R37, R39, R48 C1/C2, T20)

**Files:**
- Create: `src/gen/lots/arcology.ts`, `src/gen/lots/arcology.test.ts`
- Modify: `src/gen/lots/shapes.ts` (`placeBoxes` gains `ok`), `src/gen/lots/index.ts` (memoised `piecesOf`, ring branch, R39 rule), `src/gen/sector/buildings.test.ts` (new `describe('buildings phase B')`, T20; the parking describe's `G.entryOk` accepts an entry within 0.5 m of a `plaza` lot with a `'driveway'` layout in the same block: the R61 network, whose street reach T34 checks)

**Interfaces:**
- Consumes: `Arcology.ground`, `towerAt`, `plaza` (Task 3); `estateDrives` (Task 2); `parkLot`, `fitShape`, `placeBoxes`; `LotOut`, `Bld` (layout.ts).
- Produces:
  - `placeBoxes(base, n, size, margin, apart, rng, ok?: (x: number, y: number, w: number, d: number) => boolean)` (extra acceptance test per candidate; existing callers unchanged)
  - `export const ANNEX_SIZE: Record<'A3' | 'A11' | 'A21' | 'A22', (rng: Rng) => [number, number]>` (pinned sizes)
  - `export function towerCircle(a: Arcology): { c: Pt; r: number }`
  - `export function placeAnnexes(area: Pt[], angle: number, tower: { c: Pt; r: number }, n: number, ids: ReadonlyArray<readonly [string, number]>, o: { margin: number; apart: number; towerGap: number; far?: Pt }, rng: Rng): Bld[]` (`area` rotated by −angle into its frame, `placeBoxes` with `ok` = tower gap (distance from `tower.c` to the box ≥ r + towerGap) and, with `far` (unit vector toward the shift), every box corner `c` with `dot(c − centre of area, far) ≤ 0`; shape id drawn per try by weight; footprint `fitShape(id, box)`)
  - `export function nearestRoadPt(c: Pt, roads: Road[], maxArterial = Infinity): Pt` (nearest point of an arterial centreline within `maxArterial` of `c`, else of any road)
  - `export function visitorLot(piece: Pt[], sides: Side[], toward: Pt | null, tower: Pt, rng: Rng): LotOut | null` (the pinned 60 × 27 box on the side nearest `toward`, or with `toward === null` on the longest side with setback ≥ 7; `parkLot(box, front facing tower, the side's edge, 'none', [], rng)`; null when the box leaves the piece by > 1 m² or no stall fits)
  - `export function squareGroundLots(a: Arcology, footprint: Pt[], rng: Rng, visitor?: LotOut | null): LotOut[]` (annex lots + the visitor lot + one `plaza` lot = footprint − annexes − visitor lot)
  - Drive lots (`plaza` with a `'driveway'` layout) get the kerb line from `svg.ts` `renderParking` unchanged (it draws every lot with a `layout`, R61.8).
  - `index.ts`: `piecesOf(block)` memoises today's R22 cut + R1 + R2 + R3 piece code (unchanged); the ring branch lays the ring block's main piece: `visitorLot(piece, sides, nearestRoadPt(arc.center, roads), arc.towerAt, stream('landmark-contents', block))`, then `estateDrives(piece, sides, [lot], [], stream('parking-v2', block), { footprint: block.footprint })`, then for `square` `squareGroundLots(arc, block.footprint, mulberry32(hashSeed(params.seed, 'arcology-annex', arc.id)), lot)`, for round the plaza rest; the style stays `plaza`. R39: a piece with an edge setback equal to `SETBACK.ground` turns a whole-block fabric (or `terrace`) into `perimeter`, for every block (generalises today's `home && rim` rule; `!strip && !forceStyle` kept; `officepark` joins `WHOLE` in Task 16, so it is covered).

- [ ] **Step 1: Write the failing tests**

`arcology.test.ts` (synthetic square arcology: radius 120, angle 0.3, centre (500, 500), `towerAt` shifted +30 along the angle, ring block = `ringRoad(a)!.points`):
```ts
it('square annexes sit in the far band', () => {
  for (let s = 0; s < 50; s++) {
    const out = squareGroundLots(arc, ringBlock, mulberry32(s)), annex = out.flatMap((l) => l.buildings), t = towerCircle(arc)
    expect(annex.length).toBeGreaterThanOrEqual(1); expect(annex.length).toBeLessThanOrEqual(2)
    for (const b of annex) {
      expect(['A3', 'A11']).toContain(b.shape)
      for (const p of b.footprint) {
        expect(insideOrOn(p, arc.plaza, 0.05)).toBe(true); expect(insideOrOn(p, ringBlock, 0.05)).toBe(true)
        expect(distToRing(p, arc.plaza)).toBeGreaterThanOrEqual(6 - 0.05); expect(dist(p, t.c)).toBeGreaterThanOrEqual(t.r + 10 - 0.05)
        expect((p.x - arc.center.x) * Math.cos(arc.angle) + (p.y - arc.center.y) * Math.sin(arc.angle)).toBeLessThanOrEqual(0.05)
      }
    }
    expect(pairOverlapMax(out.map((l) => l.poly))).toBeLessThanOrEqual(0.5)
    for (const l of out.filter((x) => x.buildings.length)) expect(l.kind).toBe('building')
  }
})
it('placeBoxes honours ok', () => { expect(placeBoxes(rectPoly(0, 0, 100, 100), 3, () => [10, 10], 0, 2, mulberry32(1), (x) => x >= 50).every(([x]) => x >= 50)).toBe(true) })
it('the visitor lot sits on the side toward the road', () => {           // R48 C1/C2, T33 unit
  const pc = rectPoly(0, 0, 300, 300), sd = sidesOf(pc, pc.map(() => 7.5))
  const l = visitorLot(pc, sd, { x: 150, y: -40 }, { x: 150, y: 150 }, mulberry32(1))!
  expect(l.parking!.layout.stalls).toBeGreaterThan(0); expect(boxOf(l.poly)).toMatchObject({ x0: expect.closeTo(120, 3), x1: expect.closeTo(180, 3), y0: expect.closeTo(0, 3), y1: expect.closeTo(27, 3) })
  expect(visitorLot(rectPoly(0, 0, 50, 20), sidesOf(rectPoly(0, 0, 50, 20), [7.5, 7.5, 7.5, 7.5]), null, { x: 25, y: 10 }, mulberry32(1))).toBeNull()
})
```
`index.test.ts`:
```ts
it('a block cut by an arcology ground takes perimeter, not a whole-block fabric', () => {
  for (let seed = 1; seed <= 20; seed++) {   // corp district, a 300 × 200 block whose east part an embedded round plaza (octagon r 160) covers
    const st = fillLots([corpDistrict], [blockBeside], { ...base, seed }, dryTerrain, [], { arcologies: [embeddedRound], megablocks: [] }).blocks[0].style
    expect(['zeilen', 'tower-park', 'podium', 'bigbox', 'sheds', 'plaza', 'garage', 'blockfill', 'terrace', 'officepark']).not.toContain(st)   // officepark joins WHOLE in Task 16
  }
})
```
`buildings.test.ts` (`describe('buildings phase B')` → `describe.each(SEEDS)`; spec T20 is 0, no pin):
```ts
it('ground edge', () => {                                          // T20
  const near: string[] = [], tri: string[] = []
  for (const a of m.arcologies.filter((x) => x.ground === 'round' || x.ground === 'square')) for (const b of m.buildings) {
    if (b.footprint.some((p) => pointInRings(p, [a.plaza]))) continue
    const dmin = Math.min(...b.footprint.map((p) => distToPolyline(p, [...a.plaza, a.plaza[0]])))
    if (dmin < 5.5) near.push(`${b.id}/${a.id} ${dmin.toFixed(1)} m`); if (b.footprint.length === 3 && dmin < 50) tri.push(b.id)
  }
  none('3-vertex footprints within 50 m of a ground', tri); none('buildings within 5.5 m of a ground', near)
})
```
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/lots -t 'far band|honours ok|toward the road|cut by an arcology ground'`. Expected: FAIL.
- [ ] **Step 3: Implement** `arcology.ts`, the `placeBoxes` parameter, `piecesOf` and the two `index.ts` changes.
- [ ] **Step 4: Run** the same, then `npx vitest run --dir src/gen/sector -t 'buildings phase B'`, then `npx vitest run --dir src/gen/sector -t 'keep lots outside the plaza'`. Expected: PASS. If `ground edge` finds buildings within 5.5 m (phase A's R22 outset fallback 6 → 4 → 2 → 0 m allows 2 m), report BLOCKED with the count per seed and the cause; never pin a non-zero count (the controller rules).
- [ ] **Step 5: Commit** `feat: square arcology grounds hold annexes and a visitor lot; ground edges get a built front`

### Task 5: district grounds (R38, R48 C3, T19)

**Files:**
- Create: `src/gen/landmarks/grounds.ts`, `src/gen/landmarks/grounds.test.ts`
- Modify: `src/gen/types.ts` (`BlockStyle` gains `'arcology'`), `src/gen/sector/generate.ts`, `src/gen/lots/arcology.ts` (+ test), `src/gen/lots/index.ts`, `src/gen/lots/uses.ts` + `uses.test.ts` (`arcology: { _: ['arcology annex'] }`, STYLES list), `src/gen/sector/buildings.test.ts`

**Interfaces:**
- Consumes: `placeAnnexes`, `towerCircle`, `ANNEX_SIZE`, `visitorLot` (Task 4); `estateDrives` (Task 2); `clipSegmentToRing`, `longestEdgeAngle` (streets/lots.ts); `clip.union/intersection/difference`; `simpleParts`.
- Produces:
  - `export function claimGround(a: Arcology, blocks: Block[], districts: District[], streets: Road[]): { arcology: Arcology; blocks: Block[]; streets: Road[] }` (pinned claim, for `district` grounds (Task 6 adds `park`); streets with ≥ 50 % of their length inside the ground removed; crossing streets keep their outside runs, split exactly at the ground edge, ids `<id>-g<k>`, runs < 30 m dropped; no claimed block → `{ ...a, ground: 'round', groundFallback: true }` and inputs unchanged)
  - `generateSector`: after `rawBlocks`, fold `claimGround` over the `district` arcologies with `[...minor, ...infillKept]`; the results feed `markWetSpans`, `fillLots` and the model.
  - `export function districtGroundLots(a: Arcology, ground: Pt[], pieces: Pt[][], sides: Side[], rng: Rng, lotRng: Rng): LotOut[]` (pinned contents; annex ids `[['A11', 1], ['A3', 0.35], ['A21', 0.08], ['A22', 0.08]]`, n = `rng.int(3, 6)`; then `visitorLot(pieces[0], sides, null, a.towerAt, lotRng)` cut out of plaza and green; `sides` = the main piece's)
  - `index.ts`: a block with `style === 'arcology'` input and `arc.ground === 'district'` is forced first: pieces = `buildable` of its R1-simplified footprint (no R22 cut), `districtGroundLots(arc, block.footprint, pieces, sidesOf(main), mulberry32(hashSeed(params.seed, 'arcology-annex', arc.id)), stream('landmark-contents', block))`, then `estateDrives` over its parking lot on `stream('parking-v2', block)` with `{ footprint: block.footprint }`; output style `arcology`; the R22 `plazas` list skips `district` grounds.

- [ ] **Step 1: Write the failing tests**

`grounds.test.ts` (a 5 × 5 grid of 100 m blocks with 9 m streets between them in one 600 × 600 m district; arcology r 100 at the grid centre):
```ts
it('a district ground claims the blocks in reach', () => {
  const r = claimGround(arc, blocks, [district], streets)
  expect(r.arcology.ground).toBe('district'); expect(r.blocks.filter((b) => b.style === 'arcology')).toHaveLength(1)
  const g = r.blocks.find((b) => b.style === 'arcology')!
  expect(g.footprint).toEqual(r.arcology.plaza); expect(pointInRings(arc.center, [g.footprint])).toBe(true)
  expect(r.blocks.length).toBe(blocks.length - claimedCount + 1)  // claimedCount = blocks with centroid within 300 m
  for (const s of r.streets) for (const p of s.points) if (pointInRings(p, [g.footprint])) expect(distToRing(p, g.footprint)).toBeLessThanOrEqual(1)   // T19
  for (const s of r.streets) expect(polylineLength(s.points)).toBeGreaterThanOrEqual(30)
})
it('a district ground with no block in reach falls back to round', () => {
  const r = claimGround({ ...arc, center: { x: 5000, y: 5000 } }, blocks, [district], streets)
  expect(r.arcology.ground).toBe('round'); expect(r.arcology.groundFallback).toBe(true); expect(r.blocks).toBe(blocks); expect(r.streets).toBe(streets)
})
```
`arcology.test.ts`:
```ts
it('district ground holds 3-6 annexes, plaza within r + 60, green beyond, one visitor lot', () => {
  const ground = rectPoly(0, 0, 800, 700), pieces = [insetRing(ground, 7.5)!], sd = sidesOf(pieces[0], pieces[0].map(() => 7.5))   // arcology r 120 at (400, 350)
  for (let s = 0; s < 30; s++) {
    const out = districtGroundLots(arc, ground, pieces, sd, mulberry32(s), mulberry32(s + 99)), annex = out.flatMap((l) => l.buildings), t = towerCircle(arc)
    expect(annex.length).toBeGreaterThanOrEqual(3); expect(annex.length).toBeLessThanOrEqual(6)
    for (const b of annex) { expect(['A3', 'A11', 'A21', 'A22']).toContain(b.shape)
      for (const p of b.footprint) { expect(distToRing(p, pieces[0])).toBeGreaterThanOrEqual(6 - 0.05); expect(insideOrOn(p, pieces[0], 0)).toBe(true); expect(dist(p, t.c)).toBeGreaterThanOrEqual(t.r + 20 - 0.05) } }
    for (let i = 0; i < annex.length; i++) for (let j = i + 1; j < annex.length; j++) expect(polyDist(annex[i].footprint, annex[j].footprint)).toBeGreaterThanOrEqual(20 - 0.05)
    expect(pairOverlapMax(out.map((l) => l.poly))).toBeLessThanOrEqual(0.5)
    expect(Math.abs(out.reduce((a, l) => a + Math.abs(ringArea(l.poly)), 0) - Math.abs(ringArea(pieces[0])))).toBeLessThan(1)
    expect(out.some((l) => l.kind === 'green')).toBe(true)
    expect(out.filter((l) => l.parking && l.parking.layout.stalls > 0)).toHaveLength(1)
  }
})
```
(`polyDist` = smallest vertex-to-ring distance either way, a local helper.) `buildings.test.ts`: `const C3: SectorParams = tagged([...], <seed>, 4)` — the first 4 km seed with the S42 tags whose model has a `district` arcology (found by a scratch script, comment names it); `it('district ground')` (T19): no street point inside the ground farther than 1 m from its edge, every building of that block inside the ground (0.05 m), ≥ 3 of them; and `it('no repeated (design, ground)')` (T18 on the model): per seed the `(design, ground)` pairs of arcologies without `groundFallback` are unique.
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/landmarks -t 'district ground'`, then `npx vitest run --dir src/gen/lots -t 'district ground holds'`. Expected: FAIL.
- [ ] **Step 3: Implement** `grounds.ts`, `districtGroundLots`, the `generate.ts` fold and the `index.ts` branch.
- [ ] **Step 4: Run** the same, then `npx vitest run --dir src/gen/lots -t 'use'`, then `npx vitest run --dir src/gen/sector -t 'district ground|repeated|open grounds|is deterministic'`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: district arcology grounds claim their blocks and streets`

### Task 6: park grounds (R35 park weight, R47, R48 C4, T18, T31)

**Files:**
- Modify: `src/gen/types.ts` (`ArcologyGround` gains `'park'`), `src/gen/landmarks/place.ts` (+ test: the four-type draw), `src/gen/landmarks/grounds.ts` (+ test), `src/gen/sector/generate.ts` (the fold covers `park`), `src/gen/lots/arcology.ts` (+ test), `src/gen/lots/index.ts`, `src/gen/sector/buildings.test.ts`

**Interfaces:**
- Consumes: `claimGround` (Task 5), `placeAnnexes`, `towerCircle`, `nearestRoadPt` (Task 4); `parkLot`.
- Produces:
  - The R35 draw with park (pinned four-type variant); park access `embedded`, no ring shape, no side; `claimGround` and the `generate.ts` fold cover `park` grounds (same claim, same `groundFallback`); the R22 `plazas` list skips `park` grounds.
  - `export function parkGroundLots(a: Arcology, ground: Pt[], pieces: Pt[][], toward: Pt, rng: Rng, lotRng: Rng): { lots: LotOut[]; green: Pt[][]; drive: Pt[] }` (plaza = main piece ∩ 24-gon r + 30 round `center`; annexes `rng.int(2, 4)` with R38's list and rules; drive = 6 m strip on the segment `center` → `toward`, ∩ the block footprint `ground` (ruling 5: it crosses the setback band to the street edge), minus the tower footprint, as one `plaza` lot; walkways 4 m from each annex centroid to the nearest point of the drive's centreline, `plaza`, minus annexes; visitor lot: a 60 × 27 box against the piece edge where the drive leaves it, beside the drive on the side `lotRng.chance(0.5)` picks (the other side when that one leaves the piece), `parkLot(box, the edge along the drive, the edge on the piece side, 'none', [], lotRng)`; `green` = the rest of every piece, returned as polygons so Task 13 can fill them with R58 contents; `lots` holds the green as `green` lots until then)
  - `index.ts`: a block with `style === 'arcology'` and `arc.ground === 'park'` is laid by `parkGroundLots(arc, block.footprint, pieces, nearestRoadPt(arc.center, roads, 600), mulberry32(hashSeed(params.seed, 'arcology-annex', arc.id)), stream('landmark-contents', block))`, output style `arcology`.

- [ ] **Step 1: Write the failing tests**

`grounds.test.ts`:
```ts
it('a park ground with no block in reach falls back to round', () => { const r = claimGround({ ...arc, ground: 'park', center: { x: 5000, y: 5000 } }, blocks, [district], streets).arcology; expect(r.ground).toBe('round'); expect(r.groundFallback).toBe(true) })
it('a park ground claims like a district ground', () => { const r = claimGround({ ...arc, ground: 'park' }, blocks, [district], streets); expect(r.arcology.ground).toBe('park'); expect(r.blocks.filter((b) => b.style === 'arcology')).toHaveLength(1) })
```
`place.test.ts`: `ground types` (T18) becomes the four-type test: `n` gains `park`, the weights are round 0.30, square 0.25, district 0.20, park 0.25 (± 0.06); `access follows the ground` expects `embedded` and no ring shape for `district` and `park`.
`arcology.test.ts` (ground 800 × 700 = the block footprint, its edges on the street centrelines; piece inset 7.5 m; arcology r 120 at (400, 350); `toward` (400, 0) on the south street centreline):
```ts
it('a park ground has one drive to the road, annexes in the green and a visitor lot', () => {
  for (let s = 0; s < 30; s++) {
    const r = parkGroundLots(arc, ground, pieces, { x: 400, y: 0 }, mulberry32(s), mulberry32(s + 99)), annex = r.lots.flatMap((l) => l.buildings)
    expect(annex.length).toBeGreaterThanOrEqual(2); expect(annex.length).toBeLessThanOrEqual(4)
    const plaza = r.lots.filter((l) => l.kind === 'plaza')
    const walk = annex.map((b) => { const c = ringCentroid(b.footprint); return [c, { x: 400, y: Math.min(c.y, 350) }] })   // the drive runs along x = 400
    for (const l of plaza) for (const p of l.poly) expect(dist(p, arc.center) <= arc.radius + 30 + 0.05 || Math.abs(p.x - 400) <= 3 + 0.05 || walk.some((w) => distToPolyline(p, w) <= 2 + 0.05)).toBe(true)   // T31: r + 30 plaza, drive or walkway
    expect(Math.min(...r.drive.map((p) => p.y))).toBeLessThanOrEqual(1)                       // T31: ends within 1 m of the road centreline (the footprint edge)
    expect(r.lots.filter((l) => l.parking && l.parking.layout.stalls > 0)).toHaveLength(1)
    expect(pairOverlapMax(r.lots.map((l) => l.poly))).toBeLessThanOrEqual(0.5)
  }
})
it('no arterial within 600 m: the drive goes to the nearest street', () => {
  const art = { class: 'arterial', points: [{ x: 0, y: 2000 }, { x: 800, y: 2000 }] }, st = { class: 'street', points: [{ x: 900, y: 0 }, { x: 900, y: 700 }] }
  expect(nearestRoadPt({ x: 400, y: 350 }, [art, st] as Road[], 600)).toEqual({ x: 900, y: 350 })
})
```
`buildings.test.ts` phase B: `it('park ground drive')` (T31) on the seeds 1–200 with the arcology tag (4 km, timeout 1 800 000), for every `park` ground: one plaza lot touching the r + 30 plaza (≤ 0.05 m) reaches within 1 m of a road centreline; no street point inside the ground farther than 1 m from its edge; no plaza lot vertex beyond r + 30 except the drive's and the walkways'.
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/landmarks -t 'park ground|ground types|access follows'`, then `npx vitest run --dir src/gen/lots -t 'park ground has one drive|nearest street'`. Expected: FAIL.
- [ ] **Step 3: Implement** the four-type draw, the `park` claim, `parkGroundLots` and the `index.ts` branch.
- [ ] **Step 4: Run** the same, then `npx vitest run --dir src/gen/sector -t 'park ground drive|district ground|repeated|is deterministic'`. Expected: the task's tests PASS; arcology-sector pins that move again are re-pinned with the v13 comment and listed (expected, arcology seeds only).
- [ ] **Step 5: Commit** `feat: park arcology grounds with one drive and a visitor lot`

### Task 7: podium follows the block form (R45)

**Files:**
- Modify: `src/gen/lots/layout.ts` (`BlockCtx.rng.fabric?`, `podium` case), `src/gen/lots/setback.ts` (gains `simplifyR1`, moved from `index.ts`'s private `simplified`), `src/gen/lots/index.ts` (passes `fabric: fabricRng` in `ctx.rng`; imports `simplifyR1`), `src/gen/lots/layout.test.ts`

**Interfaces:**
- Produces: `BlockCtx.rng.fabric?: Rng` (absent → the `box` variant, so existing unit tests keep the box; Task 14's zeilen variants draw on it too); `export function simplifyR1(fp: Pt[]): Pt[]`. `podium`: `variant = ctx.rng.fabric?.chance(0.8) ? 'blockform' : 'box'`; blockform footprint = `simplifyR1(insetOrLargest(piece, 2))`; falls back to `box` when the fit box exceeds 120 m on a side, the area exceeds 20 000 m², the footprint fails `accepted()`, or no tower is placed. Towers: n = clamp(round(area / 4000), 1, 3), per try kind `['A11', 'A12', 'A13'][rng.shapes.int(0, 2)]`, side `rng.shapes.int(20, 30)` (A13 depth round(0.65 side)), `placeBoxes(podium in the fit-box frame, n, size, 4, 6, ctx.rng.shapes)`, tower ring = `fitShape(kind, box)`; one `A19` building, towers as `details`; filler as phase A.

- [ ] **Step 1: Write the failing tests**

```ts
const withFabric = (s: number, zone: SheetZone): BlockCtx => ({ ...ctx(s, zone), rng: { ...ctx(s, zone).rng, fabric: mulberry32(s + 5000) } })
it('podium follows the block form', () => {
  const pc = rectPoly(0, 0, 100, 80), inner = insetRing(pc, 2)!, area = Math.abs(ringArea(inner)) // 96 × 76: 2 towers
  let form = 0
  for (let s = 0; s < 200; s++) {
    const b = layoutPiece(pc, sidesOf(pc, pc.map(() => 7.5)), 'podium', withFabric(s, 'corp'))[0].buildings[0]
    expect(b.shape).toBe('A19')
    if (Math.abs(ringArea(b.footprint)) < 0.95 * area) continue
    form++; expect(insideRing(b.footprint, pc, 0.05)).toBe(true)
    expect(b.details!.length).toBeGreaterThanOrEqual(1); expect(b.details!.length).toBeLessThanOrEqual(2)
    for (const t of b.details!) for (const p of t) expect(distToRing(p, b.footprint)).toBeGreaterThanOrEqual(4 - 0.05)
  }
  expect(Math.abs(form / 200 - 0.8)).toBeLessThanOrEqual(0.06)
})
it('a piece over 120 m or 2 ha takes the box podium', () => {
  const pc = rectPoly(0, 0, 200, 150)
  for (let s = 0; s < 50; s++) { const x = boxOf(layoutPiece(pc, sidesOf(pc, pc.map(() => 7.5)), 'podium', withFabric(s, 'corp'))[0].buildings[0].footprint); expect(Math.max(x.x1 - x.x0, x.y1 - x.y0)).toBeLessThanOrEqual(90 + 0.05) }
})
it('an L-shaped piece gives one podium with towers inside', () => {
  const L = lShape(110, 110, 50)
  for (let s = 0; s < 50; s++) { const out = layoutPiece(L, sidesOf(L, L.map(() => 7.5)), 'podium', withFabric(s, 'corp')); const bs = out.flatMap((l) => l.buildings)
    expect(bs).toHaveLength(1); expect(insideRing(bs[0].footprint, L, 0.05)).toBe(true); for (const t of bs[0].details!) expect(insideRing(t, bs[0].footprint, 0.05)).toBe(true) }
})
```
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/lots -t 'block form|takes the box podium|L-shaped piece'`. Expected: FAIL.
- [ ] **Step 3: Implement** per Interfaces.
- [ ] **Step 4: Run** the same, then `npx vitest run --dir src/gen/lots -t 'podium|every fabric keeps|forceStyle drives'`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: podiums fill their block (block-form variant)`

### Task 8: landmark model, sites and lots (R40–R43, R48), watertower as the pilot kind

**Files:**
- Create: `src/gen/lots/landmark-table.ts`, `src/gen/lots/landmark-table.test.ts`, `src/gen/lots/landmark-sites.ts`, `src/gen/lots/landmark-sites.test.ts`
- Modify: `src/gen/types.ts`, `src/gen/lots/index.ts`, `src/gen/sector/generate.ts`, `src/gen/lots/shapes.ts` (`CURVED_OR_SLANTED` gains `F1`–`F23`), `src/gen/lots/uses.ts` + `uses.test.ts` (`landmark: { _: ['landmark'] }`), every `SectorModel` literal in tests (`landmarks: []`), `src/gen/sector/buildings.test.ts`

**Interfaces:**
- Consumes: `piecesOf` (Task 4), `parkLot`, `entranceEdge`, `estateDrives` (Tasks 1–2).
- Produces (`types.ts`):
  - `export const LANDMARK_KINDS = ['church', 'cathedral', 'temple', 'mosque', 'cityhall', 'theatre', 'museum', 'campus', 'prison', 'powerplant', 'waterworks', 'watertower', 'tvtower', 'mall', 'stadium', 'arena', 'fairground', 'cemetery', 'fortress', 'datafort', 'biodome', 'droneport', 'supermarket', 'clinic', 'park'] as const`; `export type LandmarkKind = (typeof LANDMARK_KINDS)[number]`; `export const R40_KINDS = LANDMARK_KINDS.slice(0, 22)`
  - `export interface Landmark { id: string; kind: LandmarkKind; variant?: 'discounter'; name: string; blockId: string; districtId: string; center: Pt; angle: number; ground: Pt[]; details: Pt[][] }` (id `LMK1`, `LMK2`, …); `SectorModel.landmarks: Landmark[]`; `BlockStyle` gains `'landmark'`
- Produces (`landmark-table.ts`):
  - `export type LandmarkZone = 'residential' | 'mixed' | 'commerce' | 'corp' | 'industrial' | 'fringe' | 'centre' | 'any'`
  - `export const LANDMARK_DEFS: Record<LandmarkKind, { id: string; ground: [number, number]; zones: LandmarkZone[]; rarity: number; label: string }>` — the R42 table verbatim (ids F1–F13, F15–F23 in kind order; uncommon 0.35, rare 0.08, very rare 0.02) except the pinned grounds stadium 160 × 150 and arena 110 × 140, then `supermarket` F24 70 × 90, `clinic` F25 140 × 120, `park` F26 0 × 0 (zones `[]`, rarity 0: never drawn by R40); labels `church, cathedral, temple, mosque, city hall, theatre, museum, campus, prison, power plant, waterworks, water tower, TV tower, mall, stadium, arena, fairground, cemetery, fortress, data fort, biodome, droneport, supermarket, clinic, park`
  - `export interface Contents { buildings: Array<{ footprint: Pt[]; details: Pt[][] }>; details: Pt[][]; subs: Array<{ poly: Pt[]; kind: LotKind }>; filler: LotKind; lots?: Array<{ box: [number, number, number, number]; front: BoxEdge; street: BoxEdge }>; greens?: Pt[][]; variant?: 'discounter' }` (ground frame: x 0..gw along the front, y 0..gd inward, front at y = 0; `lots`: R48 boxes `[x0, y0, x1, y1]`, edges in the box's own frame (`front` = y0 edge, `back` = y1, `start` = x0, `end` = x1); `greens`: R58 park areas (Task 13 fills them; until then `green` lots))
  - `export const CONTENTS: Partial<Record<LandmarkKind, (gw: number, gd: number, rng: Rng) => Contents>>` (this task: `watertower` = circle Ø 30 at (20, 20), details: the ground ring as fence, filler `yard`)
  - `export function landmarkLots(id: string, c: Contents, ground: FitBox, pieces: Pt[][], rng: Rng): { lots: LotOut[]; details: Pt[][] }` (pinned lot rule; buildings `shape: id`; < 60 m² → details; arcs per R25: circles 24, semicircles 12; each `c.lots` box → `parkLot(subBox(ground, …), front, street, 'none', [largest building], rng)` as a sub-lot, null → the filler; the largest building gets `entrance = entranceEdge(fp, ground front midpoint)`)
- Produces (`landmark-sites.ts`):
  - `export const slotsFor = (sizeM: number): number => (sizeM <= 2000 ? 1 : sizeM <= 4000 ? 2 : 3)`
  - `export function zoneHit(z: LandmarkZone, zone: ZoneType, at: Pt, sizeM: number): boolean` (R41: residential → residential; mixed → slum, entertainment; commerce → entertainment; corp → corp; industrial → industrial, docks; fringe → slum, residential; centre → `at` within 0.15 × sizeM of the sector centre; any → true)
  - `export interface Site { kind: LandmarkKind; block: Block; ground: FitBox; pieces: Pt[][] }`
  - `export function groundIn(box: FitBox, gw: number, gd: number): FitBox | null` (the pinned centred placement; Task 12 reuses it for F25)
  - `export function pickLandmarks(blocks: Block[], districts: District[], sizeM: number, kinds: LandmarkKind[], rng: Rng, o: { excluded: (b: Block) => boolean; centres: Pt[]; fit: (b: Block) => { pieces: Pt[][]; box: FitBox } | null }): Site[]` (per slot: kinds not yet used with an eligible block, `rng.weighted` by rarity; block = the eligible one nearest the area-weighted centroid of all blocks hitting any of the kind's zones; eligible = not excluded, centroid ≥ 300 m from `o.centres` and earlier sites, fit box holds the ground either way)
- `fillLots`: a pre-pass `pickLandmarks(blocks, districts, sizeM, R40_KINDS with CONTENTS, mulberry32(hashSeed(params.seed, 'landmark-grounds')), { excluded: ring arcology, megablock, compound pick, strip block, `flags.arcology`, home arcology block; centres: all arcology centres; fit: largest `piecesOf` piece, fit box on its longest side chord })`, then site blocks are forced (after the arcology branches): `const cr = stream('landmark-contents', block)`, `landmarkLots(def.id, CONTENTS[kind](gw, gd, cr), ground, pieces, cr)`, then `estateDrives(main piece, its sides, the parking lots, the buildings' footprints, stream('parking-v2', block), { footprint: block.footprint })` (drives are carved out of the green/yard they cross), style `landmark`. Returns `landmarks: Landmark[]` (`name: ''`). `generateSector` puts them on the model.

- [ ] **Step 1: Write the failing tests**

`landmark-table.test.ts`:
```ts
it('landmark table', () => {
  expect(LANDMARK_KINDS).toHaveLength(25); expect(R40_KINDS).toHaveLength(22); expect(LANDMARK_KINDS.map((k) => LANDMARK_DEFS[k].id)).toEqual(['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12', 'F13', 'F15', 'F16', 'F17', 'F18', 'F19', 'F20', 'F21', 'F22', 'F23', 'F24', 'F25', 'F26'])
  expect(LANDMARK_DEFS.stadium).toMatchObject({ ground: [160, 150], zones: ['fringe'], rarity: 0.08 }); expect(LANDMARK_DEFS.arena.ground).toEqual([110, 140]); expect(LANDMARK_DEFS.fortress.rarity).toBe(0.02); expect(LANDMARK_DEFS.church.zones).toEqual(['mixed', 'residential'])
})
it('landmark contents stay in their ground', () => {                // every kind in CONTENTS; later tasks extend it for free
  for (const [k, fn] of Object.entries(CONTENTS)) for (let s = 0; s < 20; s++) {
    const [gw, gd] = LANDMARK_DEFS[k as LandmarkKind].ground, c = fn!(gw, gd, mulberry32(s)), g = rectPoly(0, 0, gw, gd)
    const boxes = (c.lots ?? []).map(({ box: [x0, y0, x1, y1] }) => rectPoly(x0, y0, x1 - x0, y1 - y0))
    for (const p of [...c.buildings.flatMap((b) => [...b.footprint, ...b.details.flat()]), ...c.details.flat(), ...c.subs.flatMap((x) => x.poly), ...(c.greens ?? []).flat(), ...boxes.flat()]) expect(insideOrOn(p, g, 0.05), k).toBe(true)
    for (const b of boxes) expect(pairOverlapMax([b, ...c.buildings.map((x) => x.footprint)]), `${k} lot`).toBeLessThanOrEqual(0.5)
    for (const b of c.buildings) expect(Math.abs(ringArea(b.footprint)) < 60 || accepted(ccw(b.footprint)), `${k} building`).toBe(true)
    expect(pairOverlapMax(c.buildings.map((b) => b.footprint)), k).toBeLessThanOrEqual(0.5)
  }
})
it('landmark lots tile the piece and keep buildings in the ground lot', () => {
  const piece = rectPoly(0, 0, 200, 160), ground = { origin: { x: 80, y: 60 }, angle: 0, w: 40, d: 40 }
  const c: Contents = { buildings: [{ footprint: rectPoly(0, 4, 30, 30), details: [] }], details: [], subs: [{ poly: rectPoly(0, 0, 40, 14), kind: 'plaza' }], filler: 'green' }
  const { lots } = landmarkLots('F1', c, ground, [piece], mulberry32(1))
  expect(pairOverlapMax(lots.map((l) => l.poly))).toBeLessThanOrEqual(0.5)
  expect(Math.abs(lots.reduce((a, l) => a + Math.abs(ringArea(l.poly)), 0) - 200 * 160)).toBeLessThan(1)
  const home = lots.find((l) => l.buildings.length)!; expect(home.kind).toBe('green'); expect(insideRing(home.buildings[0].footprint, home.poly, 0.05)).toBe(true)
  expect(lots.filter((l) => l.kind === 'plaza')).toHaveLength(1); expect(lots.filter((l) => l.kind === 'yard').length).toBeGreaterThanOrEqual(1)
  expect(home.buildings[0].entrance).toBe(0)                                  // its y = 0 edge faces the ground front
})
it('a landmark parking box becomes a laid-out lot serving the main building', () => {   // R48, T33 unit
  const piece = rectPoly(0, 0, 200, 160), ground = { origin: { x: 30, y: 10 }, angle: 0, w: 130, d: 130 }
  const c: Contents = { buildings: [{ footprint: rectPoly(5, 45, 120, 80), details: [] }], details: [], subs: [], filler: 'yard', lots: [{ box: [20, 0, 110, 40], front: 'back', street: 'front' }] }
  const park = landmarkLots('F15', c, ground, [piece], mulberry32(1)).lots.filter((l) => l.parking)
  expect(park).toHaveLength(1); expect(park[0].parking!.layout.stalls).toBeGreaterThan(0); expect(park[0].parking!.serves).toHaveLength(1)
})
```
`landmark-sites.test.ts` (a 20 × 20 grid of 180 m blocks, ids `R<row>C<col>`; 6 districts as column bands, district k = columns floor(20k / 6) … floor(20(k + 1) / 6) − 1, zones residential, slum, entertainment, corp, industrial, docks; `opts` = `{ excluded: () => false, centres: [], fit: the block inset 7.5 m and its fit box }`; `zoneCentroid(...zones)` = the area-weighted centroid of those zones' blocks; `zoneOfBlock(b)` = its district's zone; each district's `labelAt` = its blocks' centroid):
```ts
it('one site per slot, kinds unique, 300 m apart', () => {
  for (const sizeM of [2000, 4000, 6000]) { const s = pickLandmarks(grid, districts, sizeM, [...R40_KINDS], mulberry32(1), opts)
    expect(s).toHaveLength(slotsFor(sizeM)); expect(new Set(s.map((x) => x.kind)).size).toBe(s.length)
    for (let i = 0; i < s.length; i++) for (let j = i + 1; j < s.length; j++) expect(dist(centreOf(s[i].ground), centreOf(s[j].ground))).toBeGreaterThanOrEqual(300) }
})
it('the site is the eligible block nearest its zone centroid', () => {
  const [site] = pickLandmarks(grid, districts, 2000, ['watertower'], mulberry32(1), opts), c = zoneCentroid('industrial', 'docks', 'slum', 'residential')   // watertower zones: industrial (industrial, docks), fringe (slum, residential)
  const cands = grid.filter((b) => ['industrial', 'docks', 'slum', 'residential'].includes(zoneOfBlock(b)))
  expect(site.kind).toBe('watertower'); expect(dist(ringCentroid(site.block.footprint), c)).toBeCloseTo(Math.min(...cands.map((b) => dist(ringCentroid(b.footprint), c))), 6)
})
it('no eligible block gives no landmark', () => { expect(pickLandmarks(tinyBlocks /* 50 m */, districts, 4000, [...R40_KINDS], mulberry32(1), opts)).toEqual([]) })
it('a two-piece block keeps the ground in the larger piece', () => {
  const big = rectPoly(0, 0, 120, 100), small = rectPoly(140, 0, 60, 60), one = { ...grid[0], footprint: rectPoly(-10, -10, 220, 120) }
  const [site] = pickLandmarks([one], districts, 2000, ['watertower'], mulberry32(1), { ...opts, fit: () => ({ pieces: [big, small], box: fitBox(big, [big[0], big[1]]) }) })
  expect(insideRing(boxRing(site.ground), big, 0.05)).toBe(true)
  const { lots } = landmarkLots('F12', CONTENTS.watertower!(40, 40, mulberry32(1)), site.ground, site.pieces, mulberry32(1))
  expect(lots.filter((l) => insideRing(l.poly, small, 0.05)).every((l) => l.kind === 'yard')).toBe(true); expect(pairOverlapMax(lots.map((l) => l.poly))).toBeLessThanOrEqual(0.5)
})
it('excluded blocks and arcology centres are respected', () => {
  const [first] = pickLandmarks(grid, districts, 2000, ['watertower'], mulberry32(1), opts)
  const [other] = pickLandmarks(grid, districts, 2000, ['watertower'], mulberry32(1), { ...opts, excluded: (b) => b.id === first.block.id })
  expect(other.block.id).not.toBe(first.block.id)
  const c = ringCentroid(first.block.footprint)
  for (const x of pickLandmarks(grid, districts, 6000, [...R40_KINDS], mulberry32(1), { ...opts, centres: [c] })) expect(dist(ringCentroid(x.block.footprint), c)).toBeGreaterThanOrEqual(300)
})
```
`buildings.test.ts` phase B `describe.each(SEEDS)`: `it('landmarks')` (T21 part): R40 landmarks (`R40_KINDS.includes(kind)`) ≤ `slotsFor(sizeM)`, unique kinds, ground inside one of the block's recomputed buildable pieces (0.05 m, as the `lots` test computes them), block style `landmark`, no `arcology`/`megablock`/`compound` flag, not `isStripBlock`.
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/lots -t 'landmark table|landmark contents|landmark lots tile|parking box becomes|one site per slot|nearest its zone|no eligible block|two-piece block|are respected'`. Expected: FAIL.
- [ ] **Step 3: Implement** the types, the table, `landmarkLots`, `groundIn`, `pickLandmarks`, the `fillLots` pre-pass and branch, the model field.
- [ ] **Step 4: Run** the same, then `npx vitest run --dir src/gen/lots`, then `npx vitest run --dir src/gen/sector -t 'buildings phase B'`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: landmark sites and grounds, the water tower first`

### Task 9: landmark layouts, boxes and circles (F3, F5, F13, F15, F17, F18, F22, F23)

**Files:** Modify `src/gen/lots/landmark-table.ts`, `src/gen/lots/landmark-table.test.ts`

**Interfaces:**
- Consumes: `Contents`, `CONTENTS` (Task 8). Produces eight `CONTENTS` entries, ground frame in m; rect `[x0, x1] × [y0, y1]`, circle (cx, cy, Ø), 24 points per circle. Positions may move ≤ 2 m to pass the gate; sizes never.

| kind (ground) | buildings | building details | landmark details | subs | filler |
|---|---|---|---|---|---|
| temple F3 (50 × 50) | octagon across flats 30 (circumradius 16.24, edges axis-parallel) at (25, 25) | — | — | — | green |
| cityhall F5 (80 × 80) | U = [5, 75] × [15, 65] minus [19, 61] × [15, 51] (legs 14, base 14, open to y = 0) | — | — | — | plaza |
| tvtower F13 (50 × 50) | shaft (25, 25, Ø 9); annex [15, 35] × [38, 50] | — | base ring (25, 25, Ø 30) | — | plaza |
| mall F15 (130 × 130) | box [5, 125] × [45, 125] | — | — | lots: [20, 0, 110, 40] (the R48 90 × 40 band on the street side), front `back`, street `front` | yard |
| arena F17 (110 × 140) | (55, 85, Ø 90) | inner ring (55, 85, Ø 50) | — | lots: [25, 11, 85, 38], front `back`, street `front` | plaza |
| fairground F18 (100 × 80) | up to 6 rides: `placeBoxes([56, 100] × [0, 80], 6, () => { const s = rng.int(10, 15); return [s, s] }, 3, 4, rng)`, each the inscribed circle | — | wheel (28, 40, Ø 50) + 8 spokes (2-point rings from the centre at k × 45°) | — | plaza |
| biodome F22 (100 × 100) | (50, 50, Ø 80) | inner ring (50, 50, Ø 50) | — | — | green |
| droneport F23 (90 × 80) | control [50, 80] × [4, 24] | — | 12 pads 12 × 12 at x0 ∈ {6, 27, 48, 69}, y0 ∈ {32, 48, 64} | lots: [8, 0, 48, 16], front `end`, street `front` | plaza |

(F13: a 12 m annex cannot clear a Ø 30 base ring in a 50 m ground; it crosses the ring by 2 m. F17 and F23 follow the pinned R48 fixes.)

- [ ] **Step 1: Write the failing test**

```ts
const circleArea = (dia: number) => 12 * (dia / 2) ** 2 * Math.sin(Math.PI / 12)   // 24-gon
it('landmark layouts: boxes and circles', () => {
  const c = (k: LandmarkKind, s = 1) => CONTENTS[k]!(...LANDMARK_DEFS[k].ground, mulberry32(s)), area = (p: Pt[]) => Math.abs(ringArea(p))
  expect(area(c('temple').buildings[0].footprint)).toBeCloseTo(2 * Math.SQRT2 * 16.24 ** 2, 0)
  expect(area(c('cityhall').buildings[0].footprint)).toBeCloseTo(70 * 50 - 42 * 36, 3)
  expect(c('tvtower').buildings.map((b) => area(b.footprint)).sort((a, b) => a - b)).toEqual([expect.closeTo(circleArea(9), 2), 240])
  expect(area(c('mall').buildings[0].footprint)).toBe(9600); expect(c('mall').subs).toEqual([]); expect(c('mall').lots).toEqual([{ box: [20, 0, 110, 40], front: 'back', street: 'front' }])
  expect(area(c('arena').buildings[0].footprint)).toBeCloseTo(circleArea(90), 1); expect(c('arena').buildings[0].details).toHaveLength(1)
  for (let s = 0; s < 20; s++) { const f = c('fairground', s); expect(f.buildings.length).toBeGreaterThanOrEqual(1); expect(f.buildings.length).toBeLessThanOrEqual(6); expect(f.details).toHaveLength(9) }
  expect(area(c('biodome').buildings[0].footprint)).toBeCloseTo(circleArea(80), 1)
  expect(c('droneport').buildings).toHaveLength(1); expect(c('droneport').details).toHaveLength(12)
  for (const k of ['arena', 'droneport'] as const) expect(c(k).lots, k).toHaveLength(1)
})
```
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/lots -t 'boxes and circles'`. Expected: FAIL.
- [ ] **Step 3: Implement** the eight entries per the table.
- [ ] **Step 4: Run** `npx vitest run --dir src/gen/lots -t 'boxes and circles|landmark contents'`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: landmark layouts for temple, city hall, tv tower, mall, arena, fairground, biodome, droneport`

### Task 10: landmark layouts, unions (F1, F2, F4, F6, F7, F8, F16)

**Files:** Modify `src/gen/lots/landmark-table.ts`, `src/gen/lots/landmark-table.test.ts`

**Interfaces:**
- Consumes: `CONTENTS`; `clip.union` (one footprint per "one union" row), `fitShape` (A8, A22). Same frame and ≤ 2 m rule as Task 9. A semicircle is 12 segments.

| kind (ground) | buildings | building details | landmark details | subs | filler |
|---|---|---|---|---|---|
| church F1 (40 × 70) | one union: nave [11, 29] × [11, 61], transept [3, 37] × [41, 53], apse semicircle r 9 on (20, 61) toward +y, tower [15, 25] × [5, 15] | — | — | plaza forecourt [0, 40] × [0, 14] | green |
| cathedral F2 (60 × 120) | one union: nave [16.5, 43.5] × [31.5, 106.5], transept [4.5, 55.5] × [76.5, 94.5], apse r 13.5 on (30, 106.5) toward +y, towers [9, 24] × [24, 39] and [36, 51] × [24, 39] | — | — | plaza forecourt [0, 60] × [0, 40] (= filler, skipped) | plaza |
| mosque F4 (50 × 80) | hall [5, 45] × [35, 75] | dome (25, 55, Ø 20) | courtyard wall [5, 45] × [5, 35]; minaret (46, 6, Ø 6) | — | plaza |
| theatre F6 (60 × 100) | one union: foyer [10, 50] × [30, 42], auditorium semicircle r 20 on (30, 60) toward −y plus [10, 50] × [60, 70], stage house [15, 45] × [70, 100] | — | — | plaza [0, 60] × [0, 30] (= filler, skipped) | plaza |
| museum F7 (90 × 60) | one union: slab [5, 85] × [16, 36], wings [5, 25] × [36, 56] and [65, 85] × [36, 56] | — | trees (10 + 10k, 8, Ø 2), k = 0..7 | — | plaza |
| campus F8 (120 × 100) | comb `fitShape('A8', box [15, 105] × [10, 60])`; pavilions [15, 35], [50, 70], [85, 105] × [72, 92] | — | paths [23, 27], [58, 62], [93, 97] × [60, 72] | — | green |
| stadium F16 (160 × 150) | `fitShape('A22', box [5, 155] × [35, 145])` (r 55) | pitch [27.5, 132.5] × [56, 124], centre line (80, 56)–(80, 124), centre circle (80, 90, Ø 18) | — | lots: [50, 6, 110, 33], front `back`, street `front` (pinned R48 fix) | yard |

(F1 and F2: the table's nave + apse + forecourt runs 73 m / 128.5 m in a 70 m / 120 m ground; the nave starts 3 m / 8.5 m inside the forecourt, which the lot rule cuts around.)

- [ ] **Step 1: Write the failing test**

```ts
it('landmark layouts: unions', () => {
  const c = (k: LandmarkKind, s = 1) => CONTENTS[k]!(...LANDMARK_DEFS[k].ground, mulberry32(s))
  for (const k of ['church', 'cathedral', 'theatre', 'museum'] as const) { expect(c(k).buildings, k).toHaveLength(1); expect(accepted(ccw(c(k).buildings[0].footprint)), k).toBe(true) }
  expect(c('church').subs).toEqual([{ poly: expect.anything(), kind: 'plaza' }]); expect(c('cathedral').subs).toEqual([])
  expect(Math.abs(ringArea(c('museum').buildings[0].footprint))).toBeCloseTo(80 * 20 + 2 * 20 * 20, 3)
  expect(c('mosque').buildings[0].details).toHaveLength(1); expect(c('mosque').details).toHaveLength(2)
  expect(c('campus').buildings).toHaveLength(4); expect(c('campus').details).toHaveLength(3)
  expect(c('stadium').buildings[0].details).toHaveLength(3); expect(c('museum').details).toHaveLength(8); expect(c('stadium').lots).toHaveLength(1)
})
```
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/lots -t 'unions'`. Expected: FAIL.
- [ ] **Step 3: Implement** the seven entries per the table.
- [ ] **Step 4: Run** `npx vitest run --dir src/gen/lots -t 'unions|landmark contents'`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: landmark layouts for church, cathedral, mosque, theatre, museum, campus, stadium`

### Task 11: landmark layouts, fenced and walled grounds (F9, F10, F11, F19, F20, F21)

**Files:** Modify `src/gen/lots/landmark-table.ts`, `src/gen/lots/landmark-table.test.ts`, `src/gen/sector/buildings.test.ts` (T33)

**Interfaces:**
- Consumes: `CONTENTS`, `clip.union`. Same frame and ≤ 2 m rule. "fence"/"wall" = the ground ring `[0, gw] × [0, gd]` as a landmark detail.

| kind (ground) | buildings | landmark details | subs | filler |
|---|---|---|---|---|
| prison F9 (130 × 100) | one union: hub [55, 75] × [40, 60]; five 12 × 40 wings from the hub centre (65, 50) to 40 m out (R42), at −90° + k × 72° (k = 0..4; −90° points to the front) | walls [5, 125] × [5, 95] and [11, 119] × [11, 89] | — | yard |
| powerplant F10 (120 × 80) | box [10, 70] × [30, 70]; cooling towers (92, 22, Ø 35), (92, 58, Ø 35) | chimney (20, 15, Ø 6); fence | — | yard |
| waterworks F11 (100 × 80) | tanks Ø 20 at (20, 45), (50, 45), (80, 45), (35, 68), (65, 68); control [75, 95] × [8, 20] | fence | pool [5, 35] × [5, 25], pool [40, 70] × [5, 25] | yard |
| cemetery F19 (150 × 110) | chapel [82, 97] × [2, 27] | wall | plaza lanes [0, 150] × [27, 33], [0, 150] × [57, 63], [0, 150] × [87, 93], [72, 78] × [0, 110] | green |
| fortress F20 (130 × 130) | keep [53, 77] × [53, 77] | star: 10 points round (65, 65), radius alternating 60 (bastion tips, the first at −90°) and 40 | plaza courtyard [40, 90] × [40, 90] | yard |
| datafort F21 (100 × 80) | box [15, 85] × [17, 67] | fence; inner fence [10, 90] × [10, 70]; guard hut [47, 53] × [2, 8] | lots: [56, 0, 86, 16], front `back`, street `front` (pinned R48 fix) | yard |

(F9: the 40 m wings cross the inner wall line (a detail) and stay inside the ground; a wing that would leave the ground is shortened to fit and the report says so.)

- [ ] **Step 1: Write the failing test**

```ts
it('landmark layouts: fenced grounds', () => {
  const c = (k: LandmarkKind, s = 1) => CONTENTS[k]!(...LANDMARK_DEFS[k].ground, mulberry32(s))
  const p = c('prison'); expect(p.buildings).toHaveLength(1); expect(accepted(ccw(p.buildings[0].footprint))).toBe(true); expect(p.details).toHaveLength(2)
  for (const q of p.buildings[0].footprint) expect(insideOrOn(q, rectPoly(0, 0, 130, 100), 0.05)).toBe(true)
  expect(Math.min(...p.buildings[0].footprint.map((q) => q.y))).toBeCloseTo(10, 1)                       // the front wing reaches 40 m from the hub centre
  expect(c('powerplant').buildings).toHaveLength(3); expect(c('powerplant').details).toHaveLength(2)
  expect(c('waterworks').buildings).toHaveLength(6); expect(c('waterworks').subs.map((s) => s.kind)).toEqual(['pool', 'pool'])
  expect(c('cemetery').subs).toHaveLength(4); expect(c('cemetery').subs.every((s) => s.kind === 'plaza')).toBe(true)
  expect(c('fortress').details[0]).toHaveLength(10); expect(c('datafort').details).toHaveLength(3)
})
```
`landmark-table.test.ts` also gains `it('every kind has contents', () => { for (const k of R40_KINDS) expect(CONTENTS[k], k).toBeDefined() })` and `expect(c('datafort').lots).toHaveLength(1)` in the test above.
`buildings.test.ts` phase B, on `P1` and `SEEDS` plus seeds 1–40 with the arcology tag (4 km, timeout 1 800 000):
```ts
it('ground lots via layoutParking', () => {                           // T33
  const gb = new Set([...m.landmarks.filter((l) => ['mall', 'stadium', 'arena', 'datafort', 'droneport'].includes(l.kind)).map((l) => l.blockId), ...m.blocks.filter((b) => b.flags.arcology && (b.style === 'arcology' || b.style === 'plaza')).map((b) => b.id)])
  const bad = m.lots.filter((l) => gb.has(l.blockId) && l.kind === 'parking' && !(l.layout && l.layout.stalls > 0)).map((l) => l.id)
  none('ground parking lots without a layout', bad)
})
```
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/lots -t 'fenced grounds|every kind has contents'`. Expected: FAIL.
- [ ] **Step 3: Implement** the six entries per the table.
- [ ] **Step 4: Run** `npx vitest run --dir src/gen/lots -t 'fenced grounds|every kind has contents|landmark contents|landmark lots tile'`, then `npx vitest run --dir src/gen/sector -t 'ground lots via layoutParking|landmarks'`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: landmark layouts for prison, power plant, waterworks, cemetery, fortress, data fort`

### Task 12: supermarkets, discounters and the clinic (R54–R56, T27, T28)

**Files:**
- Modify: `src/gen/lots/landmark-table.ts` (+ test), `src/gen/lots/landmark-sites.ts` (+ test), `src/gen/lots/index.ts`, `src/gen/sector/buildings.test.ts`

**Interfaces:**
- Consumes: `CONTENTS`, `Contents`, `landmarkLots`, `Site`, `groundIn`, `pickLandmarks` (Task 8); `estateDrives` (Task 2); `SETBACK` (setback.ts).
- Produces:
  - `CONTENTS.supermarket(70, 90, rng)`: variant `rng.weighted([['supermarket', 1], ['discounter', 0.35]])`; hall `[12.5, 57.5] × [60, 90]` (45 × 30) or `[15, 55] × [65, 90]` (40 × 25); walkway sub `plaza` `[0, 70] × [y0 − 4, y0]` (y0 = the hall's front); `lots: [{ box: [0, 0, 70, y0 − 4], front: 'back', street: 'front' }]`; filler `yard`; `variant: 'discounter'` for the discounter.
  - `CONTENTS.clinic(140, 120, rng)`: one union of main `[20, 80] × [10, 28]` and wing `[62, 80] × [28, 58]` (1620 m²); sub `plaza` forecourt `[20, 80] × [0, 10]`; `lots: [{ box: [90, 0, 140, 56], front: 'start', street: 'front' }]`; `greens: [rect [0, 140] × [60, 120]]`; filler `green`.
  - `landmark-sites.ts`: `export const supermarketCount = (ha: number): number => (ha >= 60 ? 2 : ha >= 15 ? 1 : 0)`; `export interface LocalOpts { excluded: (b: Block) => boolean; claimed: Set<string>; fit: (b: Block) => { pieces: Pt[][]; box: FitBox; sides: Side[] } | null; sizeM: number }` (`fit` null = water-only or no piece; `claimed` = blocks earlier picks own, updated by every pick); `export function frontGround(piece: Pt[], side: Side, gw: number, gd: number): FitBox | null` (the pinned F24 front alignment; null when the ground leaves the piece by > 1 m²); `export function pickClinic(blocks: Block[], districts: District[], centres: Pt[], o: LocalOpts): Site | null` (R56; `centres` = R40 site and arcology centres); `export function pickSupermarkets(blocks: Block[], districts: District[], o: LocalOpts): Site[]` (R55: districts in array order, per district its count; arterial sides (`setback === SETBACK.arterial`) first, else sides with setback ≥ 7; ≥ 400 m from every earlier F24).
  - `fillLots`: `claimed` starts with the R40 site blocks; after `pickLandmarks`, `pickClinic` then `pickSupermarkets` with that shared set and `excluded` as R40's plus every landmark block (R54 "not landmark") (landmark site blocks are forced before the garage pool, so they are never garages); their blocks are forced like R40 sites (`landmarkLots` + `estateDrives`), the landmark carrying `variant` from the contents.

- [ ] **Step 1: Write the failing tests**

`landmark-table.test.ts`:
```ts
it('supermarket and clinic contents', () => {
  let disc = 0
  for (let s = 0; s < 400; s++) { const c = CONTENTS.supermarket!(70, 90, mulberry32(s)), a = Math.abs(ringArea(c.buildings[0].footprint))
    expect([1000, 1350]).toContain(a); if (c.variant === 'discounter') { disc++; expect(a).toBe(1000) }
    expect(c.lots![0].box).toEqual([0, 0, 70, a === 1350 ? 56 : 61]); expect(c.subs.map((x) => x.kind)).toEqual(['plaza']) }
  expect(Math.abs(disc / 400 - 0.35 / 1.35)).toBeLessThanOrEqual(0.06)
  const k = CONTENTS.clinic!(140, 120, mulberry32(1))
  expect(k.buildings).toHaveLength(1); expect(Math.abs(ringArea(k.buildings[0].footprint))).toBeCloseTo(1620, 3); expect(accepted(ccw(k.buildings[0].footprint))).toBe(true)
  expect(Math.abs(ringArea(k.greens![0])) / (140 * 120)).toBeCloseTo(0.5, 3); expect(k.lots![0]).toEqual({ box: [90, 0, 140, 56], front: 'start', street: 'front' })
})
```
`landmark-sites.test.ts` (Task 8's grid; `fit` stub = the block inset 7.5 m with sides of setback 7.5, except blocks on row 0 whose south side is 12):
```ts
it('supermarket count by district size', () => { expect([14.9, 15, 59.9, 60].map(supermarketCount)).toEqual([0, 1, 1, 2]) })
it('F24 grounds face an arterial and keep 400 m apart', () => {
  const s = pickSupermarkets(grid, districts, opts())
  for (const d of districts) expect(s.filter((x) => x.block.districtId === d.id).length, d.zone).toBeLessThanOrEqual(['residential', 'slum', 'entertainment'].includes(d.zone) ? supermarketCount(Math.abs(ringArea(d.poly)) / 10000) : 0)
  for (let i = 0; i < s.length; i++) for (let j = i + 1; j < s.length; j++) expect(dist(ringCentroid(s[i].block.footprint), ringCentroid(s[j].block.footprint))).toBeGreaterThanOrEqual(400)
  for (const x of s.filter((x) => x.block.id.startsWith('R0'))) expect(frontOn(x.ground, opts().fit(x.block)!.sides.find((sd) => sd.setback === 12)!)).toBe(true)   // arterial side first
  for (const x of s) expect(Math.abs(ringArea(boxRing(x.ground)))).toBeCloseTo(6300, 1)
})
it('the clinic is the eligible block nearest the residential and slum centroid, 300 m clear', () => {
  const c = zoneCentroid('residential', 'slum'), rs = grid.filter((b) => ['residential', 'slum'].includes(zoneOfBlock(b))), d = (b: Block) => dist(ringCentroid(b.footprint), c)
  const first = pickClinic(grid, districts, [], opts())!; expect(first.kind).toBe('clinic'); expect(d(first.block)).toBeCloseTo(Math.min(...rs.map(d)), 6)
  const at = ringCentroid(first.block.footprint), next = pickClinic(grid, districts, [at], opts())!
  expect(dist(ringCentroid(next.block.footprint), at)).toBeGreaterThanOrEqual(300)
  expect(d(next.block)).toBeCloseTo(Math.min(...rs.filter((b) => dist(ringCentroid(b.footprint), at) >= 300).map(d)), 6)
})
it('landmark blocks are never F24 or F25 sites', () => { const lm = grid[0]; const o = { ...opts(), excluded: (b: Block) => b.id === lm.id }; expect(pickSupermarkets(grid, districts, o).some((x) => x.block.id === lm.id)).toBe(false); expect(pickClinic(grid, districts, [], o)!.block.id).not.toBe(lm.id) })
it('no qualifying district gives no F24 or F25', () => {
  const ind = districts.map((d) => ({ ...d, zone: 'industrial' as const }))
  expect(pickSupermarkets(grid, ind, opts())).toEqual([]); expect(pickClinic(grid, ind, [], opts())).toBeNull()
  expect(pickSupermarkets(tinyBlocks, districts, opts())).toEqual([])                                // 50 m blocks: no ground fits
})
it('a pick claims its block for the later passes', () => { const o = opts(); const c = pickClinic(grid, districts, [], o)!; expect(o.claimed.has(c.block.id)).toBe(true); expect(pickSupermarkets(grid, districts, o).some((x) => x.block.id === c.block.id)).toBe(false) })
```
`buildings.test.ts`, inside the parking `describe.each` that owns `G` (P1 and `SEEDS`), `F24_COUNT: Record<string, number>` measured with `// measured (buildings B Task 12): R55 count minus districts with no eligible block`:
```ts
it('F24 supermarkets', () => {                                        // T27
  const f = m.landmarks.filter((l) => l.kind === 'supermarket')
  expect(f.length).toBe(F24_COUNT[name]); if (name === 'S42') expect(f.length).toBeGreaterThanOrEqual(1)
  for (const l of f) { const ls = (G.byBlock.get(l.blockId) ?? []).filter((x) => x.kind === 'parking' && x.layout!.stalls > 0)
    expect(ls, l.id).toHaveLength(1); expect(ls[0].layout!.entries.some((e) => G.entryOk(e, ls[0])), l.id).toBe(true)
    for (const b of G.bldBy.get(l.blockId) ?? []) expect(insideRing(b.footprint, l.ground, 0.05), b.id).toBe(true) }
  for (let i = 0; i < f.length; i++) for (let j = i + 1; j < f.length; j++) expect(dist(bc(f[i]), bc(f[j]))).toBeGreaterThanOrEqual(400)   // bc = the landmark block's footprint centroid (R54: centroid to centroid)
})
it('F25 clinic', () => {                                              // T28
  const c = m.landmarks.filter((l) => l.kind === 'clinic'); expect(c.length).toBeLessThanOrEqual(1); if (name === 'S42' || name === 'S2268') expect(c).toHaveLength(1)
  for (const l of c) { const ls = G.byBlock.get(l.blockId) ?? [], g = area(l.ground)
    expect(ls.filter((x) => x.kind === 'parking' && x.layout!.stalls > 0)).toHaveLength(1)
    const park = ls.filter((x) => ['green', 'plaza', 'pool'].includes(x.kind) && inGroundBand(x.poly, l, 60, 120)).reduce((t, x) => t + area(x.poly), 0)   // ground frame y 60-120
    expect(park / g).toBeGreaterThanOrEqual(0.4)
    for (const b of G.bldBy.get(l.blockId) ?? []) expect(insideRing(b.footprint, l.ground, 0.05)).toBe(true) }
})
```
(`frontOn(g, side)` = both ends of the ground's y = 0 edge within 0.05 m of the side's chord line; `inGroundBand(poly, l, y0, y1)` = the polygon's centroid, rotated into the landmark's frame (`center`, `angle`, ground 140 × 120 centred), has y0 ≤ y ≤ y1.) The `entryOk` helper already accepts an entry touching a block's drive (Task 4).
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/lots -t 'supermarket and clinic contents|supermarket count|face an arterial|clinic is the eligible|never F24 or F25|no qualifying district|claims its block'`. Expected: FAIL.
- [ ] **Step 3: Implement** the contents, the pickers and the `fillLots` passes.
- [ ] **Step 4: Run** the same, then `npx vitest run --dir src/gen/sector -t 'F24 supermarkets|F25 clinic|landmarks|ground lots via layoutParking'`. Expected: PASS once `F24_COUNT` is pinned at the measured counts (S42 ≥ 1; if S42 has none, stop and report the seed's districts, sizes and why no block qualified).
- [ ] **Step 5: Commit** `feat: supermarkets, discounters and a clinic with its park`

### Task 13: parks and park contents (R57, R58, R47 green, T29, T30)

**Files:**
- Create: `src/gen/lots/parks.ts`, `src/gen/lots/parks.test.ts`
- Modify: `src/gen/types.ts` (`BlockStyle` gains `'park'`; `Arcology.details?: Pt[][]`), `src/gen/lots/landmark-sites.ts` (+ test), `src/gen/lots/landmark-table.ts` (`landmarkLots` fills `greens`), `src/gen/lots/arcology.ts` (C4 green), `src/gen/lots/index.ts`, `src/gen/lots/uses.ts` + `uses.test.ts` (`park: { _: ['park'] }`, STYLES), `src/gen/sector/buildings.test.ts`

**Interfaces:**
- Consumes: `LocalOpts`, `Site` (Tasks 8, 12); `parkGroundLots().green` (Task 6); `Contents.greens` (Task 8).
- Produces:
  - `export function parkContents(area: Pt[], rng: Rng, o: { pavilion: boolean }): { lots: LotOut[]; details: Pt[][] }` (R58 with the pinned draws: one `plaza` lot per part of (both 4 m path strips ∩ area), one `green` lot = area − paths, the pond a `pool` lot inside it; pavilion and trees in `details`; draw order: pond quarter, pavilion shape and corner (when `o.pavilion`), tree chances)
  - `export const parkCount = (ha: number, sparse: boolean): number => Math.min(3, (ha >= 40 ? 2 : ha >= 12 ? 1 : 0) + (sparse && ha >= 12 ? 1 : 0))`
  - `export function pickParks(blocks: Block[], districts: District[], density: (b: Block) => DensityClass, o: LocalOpts): Site[]` (R57: districts in array order; zone residential, slum or entertainment, or non-industrial non-docks with `labelAt` within 0.15 × `sizeM` of the sector centre; candidates with a largest piece ≥ 6000 m², nearest `labelAt` first, ≥ 300 m from every earlier park; `ground` = the largest piece's fit box)
  - `fillLots`: `pickParks` after `pickSupermarkets` (same `claimed`); a park block: `parkContents(largest piece, stream('landmark-contents', block), { pavilion: true })`, other pieces `green`, style `park`, one `Landmark` of kind `park` (ground = the largest piece, center = its centroid, details = the contents' details); `landmarkLots` fills each `greens` area with `parkContents(..., { pavilion: true })` (F25); the C4 branch fills `parkGroundLots().green` with `parkContents(..., { pavilion: false })`, details to `Arcology.details`.

- [ ] **Step 1: Write the failing tests**

`parks.test.ts` (`sq = rectPoly(0, 0, 120, 100)`):
```ts
it('park contents: two paths, pond off the paths, pavilion and trees', () => {
  for (let s = 0; s < 40; s++) {
    const { lots, details } = parkContents(sq, mulberry32(s), { pavilion: true }), paths = lots.filter((l) => l.kind === 'plaza'), pond = lots.filter((l) => l.kind === 'pool')
    expect(paths.reduce((t, l) => t + Math.abs(ringArea(l.poly)), 0)).toBeCloseTo(4 * 120 + 4 * 100 - 16, 0)
    expect(pond.length).toBeLessThanOrEqual(1); for (const p of pond) { expect(p.poly).toHaveLength(24); for (const q of p.poly) for (const x of paths) expect(distToRing(q, x.poly)).toBeGreaterThanOrEqual(3 - 0.05) }
    const pav = details.filter((d) => d.length !== 6)                                       // trees are hexagons
    expect(pav).toHaveLength(1); expect(Math.abs(ringArea(pav[0]))).toBeLessThanOrEqual(60)
    const trees = details.filter((d) => d.length === 6); expect(trees.length).toBeLessThanOrEqual(200)
    for (const t of trees) for (const q of t) { expect(insideOrOn(q, sq, 0)).toBe(true); for (const x of [...paths, ...pond]) expect(distToRing(q, x.poly)).toBeGreaterThanOrEqual(3 - 1 - 0.05) }   // centre 3 m clear, ring radius 1
    expect(pairOverlapMax(lots.filter((l) => l.kind !== 'pool').map((l) => l.poly))).toBeLessThanOrEqual(0.5)
  }
})
it('a small park has no pond and a C4 green no pavilion', () => {
  expect(parkContents(rectPoly(0, 0, 80, 50), mulberry32(1), { pavilion: true }).lots.some((l) => l.kind === 'pool')).toBe(false)
  expect(parkContents(sq, mulberry32(1), { pavilion: false }).details.every((d) => d.length === 6)).toBe(true)
})
```
`landmark-sites.test.ts`:
```ts
it('park count by district size and sparseness', () => { expect([[11.9, false], [12, false], [40, false], [12, true], [40, true]].map(([h, s]) => parkCount(h as number, s as boolean))).toEqual([0, 1, 2, 2, 3]) })
it('parks: whole blocks, 300 m apart, nearest the district centroid', () => {
  const o = opts(), ps = pickParks(grid, districts, () => 'dense', o)
  expect(ps.length).toBeGreaterThan(0)
  for (const x of ps) { expect(x.kind).toBe('park'); expect(Math.abs(ringArea(o.fit(x.block)!.pieces[0]))).toBeGreaterThanOrEqual(6000); expect(o.claimed.has(x.block.id)).toBe(true) }
  for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) expect(dist(ringCentroid(ps[i].block.footprint), ringCentroid(ps[j].block.footprint))).toBeGreaterThanOrEqual(300)
  for (const d of districts.filter((x) => ['residential', 'slum', 'entertainment'].includes(x.zone))) {
    const mine = ps.filter((x) => x.block.districtId === d.id); expect(mine.length).toBe(parkCount(Math.abs(ringArea(d.poly)) / 10000, false))
    const near = Math.min(...grid.filter((b) => b.districtId === d.id).map((b) => dist(ringCentroid(b.footprint), d.labelAt)))
    expect(dist(ringCentroid(mine[0].block.footprint), d.labelAt)).toBeCloseTo(near, 6) }
})
it('no eligible block gives no park', () => { expect(pickParks(tinyBlocks, districts, () => 'dense', opts())).toEqual([]) })
```
`buildings.test.ts` phase B, on P1 and `SEEDS`, `PARK_COUNT: Record<string, number>` measured with `// measured (buildings B Task 13): R57 count minus districts with no eligible block`:
```ts
it('parks', () => {                                                    // T29
  const ps = m.landmarks.filter((l) => l.kind === 'park'); expect(ps.length).toBe(PARK_COUNT[name])
  for (const p of ps) { const ls = m.lots.filter((l) => l.blockId === p.blockId), total = ls.filter((l) => l.kind !== 'pool').reduce((t, l) => t + area(l.poly), 0)
    expect(m.buildings.filter((b) => b.blockId === p.blockId)).toEqual([]); expect(m.blocks.find((b) => b.id === p.blockId)!.style).toBe('park')
    expect(ls.filter((l) => l.kind === 'green').reduce((t, l) => t + area(l.poly), 0) / total).toBeGreaterThanOrEqual(0.6)
    for (const pond of ls.filter((l) => l.kind === 'pool')) { expect(ls.some((g) => g.kind === 'green' && insideRing(pond.poly, g.poly, 0.05))).toBe(true); for (const x of ls.filter((l) => l.kind === 'plaza')) for (const q of pond.poly) expect(distToRing(q, x.poly)).toBeGreaterThanOrEqual(3 - 0.05) }
    for (const d of p.details) for (const q of d) expect(insideOrOn(q, p.ground, 0.05)).toBe(true) }
  for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) expect(dist(bc(ps[i]), bc(ps[j]))).toBeGreaterThanOrEqual(300)
})
it('local landmarks never overlap', () => {                            // T30
  const grounds = [...m.landmarks.map((l) => l.ground), ...m.arcologies.map((a) => a.plaza)]
  expect(pairOverlapMax(grounds)).toBeLessThanOrEqual(0.5)
  for (const l of m.landmarks.filter((x) => ['supermarket', 'clinic', 'park'].includes(x.kind))) { const b = m.blocks.find((x) => x.id === l.blockId)!
    expect(b.flags.arcology ?? b.flags.megablock ?? b.flags.compound).toBeUndefined(); expect(['strip', 'garage']).not.toContain(b.style) }
})
```
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/lots -t 'park contents|small park|park count|parks: whole blocks|no eligible block gives no park'`. Expected: FAIL.
- [ ] **Step 3: Implement** `parks.ts`, `pickParks`, the `fillLots` pass and the F25 and C4 wiring.
- [ ] **Step 4: Run** the same, then `npx vitest run --dir src/gen/sector -t 'parks|never overlap|F25 clinic|park ground drive|F24 supermarkets|lots'`. Expected: PASS once `PARK_COUNT` is pinned at the measured counts. `F24_COUNT` must not move (parks are picked after F24).
- [ ] **Step 5: Commit** `feat: neighbourhood parks with paths, ponds and trees`

### Task 14: zeilen variants, slabs and details (R49–R52, T23, T24)

**Files:**
- Create: `src/gen/lots/zeilen.ts`, `src/gen/lots/zeilen.test.ts`
- Modify: `src/gen/lots/layout.ts` (the R14 `zeilen()` moves to `zeilen.ts`; the `zeilen` case calls `layZeilen`; the draw-order comment), `src/gen/lots/shapes.ts` (`A24`, `A25` in `SHAPES` with zones `[]` so `chooseShape` never picks them, templates in `build`), `src/gen/lots/shapes.test.ts` (T3 covers them), `src/gen/lots/layout.test.ts` (`zeilen slabs` test: lengths 30–80 on the 2 m grid)

**Interfaces:**
- Consumes: `BlockCtx.rng.fabric` (Task 7); `placeBoxes(…, ok)` (Task 4); `fitShape`.
- Produces:
  - `export type ZeilenVariant = 'plain' | 'staggered' | 'offset' | 'lpair' | 'angled' | 'parkTower' | 'across'`; `export const ZEILEN_VARIANTS: ReadonlyArray<readonly [ZeilenVariant, number]>` = R49's weights in that order
  - `export function drawZeilen(rng: Rng, allowed?: ZeilenVariant[]): { variant: ZeilenVariant; t: 11 | 12 | 13 }` (`allowed`: draw among those by the R49 weights renormalised, T23's subset clause; production passes none)
  - `export interface Slab { b: Bld; line?: number; x0: number; x1: number; y0: number; y1: number }` (slab frame box; `line` = index of its R14 line in y order, frame slabs only (A, B, D, G rows, H, I); off-frame slabs (F's Ls, G's head slab, H's tower) have none)
  - `export interface Zeilen { variant: ZeilenVariant; t: number; ang: number; slabs: Slab[] }`
  - `export function layZeilen(piece: Pt[], chord: [Pt, Pt], ctx: BlockCtx, v: { variant: ZeilenVariant; t: number }): Zeilen` (R50/R51 with the pinned draws; a failed own fit test → `plain`; `offset`: the shift sign drawn once per block on `rng.lots`, an A24 only for L ≥ 44 m (two segments ≥ 22 m), a shorter slab of the row stays an A3; A25 and A24 footprints from `lSlab`/`offsetSlab` with the block's t, not from `fitShape`)
  - `shapes.ts`: `export function offsetSlab(L: number, t: number, n: 2 | 3, sign: 1 | -1): Pt[]` (segments 2 × floor(L / (2n)) m, odd ones shifted 3 m across, counter-clockwise, origin at the box corner) and `export function lSlab(b: number, l: number, t: number): Pt[]` (bar b × t along x, wing t × l along y from x = 0); `build('A24', w, d)` = `offsetSlab(w, d − 3, w < 60 ? 2 : 3, 1)` and `build('A25', w, d)` = `lSlab(w, d, 12)` serve the catalogue (T3) only
  - `export function slabDetails(fp: Pt[], shape: 'A3' | 'A24' | 'A25', entrance: number): Pt[][]` (R52: floor(L / 20) stairwell rings 3 × 2 inside the entrance side at L / n spacing, a 4 × 1.5 balcony ring per whole 4 m inside the opposite long side; A24 per segment; A25 on both arms, entrances on the inner sides)
  - `layout.ts` `zeilen` case: `layZeilen(piece, chord, ctx, ctx.rng.fabric ? drawZeilen(ctx.rng.fabric) : { variant: 'plain', t: 12 })`; buildings carry no details until Task 15 sets the entrances.

- [ ] **Step 1: Write the failing tests**

`zeilen.test.ts` (`pc = rectPoly(0, 0, 200, 150)`, `chord = [pc[0], pc[1]]`; `slabsOf(z)` = the A3/A24/A25 buildings):
```ts
it('zeilen variant draw', () => {                                      // T23
  const n: Record<string, number> = {}, t: Record<number, number> = {}
  const rng = mulberry32(7); for (let i = 0; i < 2000; i++) { const d = drawZeilen(rng); n[d.variant] = (n[d.variant] ?? 0) + 1; t[d.t] = (t[d.t] ?? 0) + 1 }
  for (const [v, w] of ZEILEN_VARIANTS) expect(Math.abs(n[v] / 2000 - w / 100), v).toBeLessThanOrEqual(0.02)
  for (const k of [11, 12, 13]) expect(Math.abs(t[k] / 2000 - 1 / 3)).toBeLessThanOrEqual(0.04)
  const sub = ['plain', 'offset', 'across'] as const, m: Record<string, number> = {}, r2 = mulberry32(8)                  // T23 subset clause: 15 / 15 / 10 spread to 0.375 / 0.375 / 0.25
  for (let i = 0; i < 2000; i++) { const d = drawZeilen(r2, [...sub]); m[d.variant] = (m[d.variant] ?? 0) + 1 }
  expect(Object.keys(m).sort()).toEqual([...sub].sort()); for (const [v, w] of [['plain', 0.375], ['offset', 0.375], ['across', 0.25]] as const) expect(Math.abs(m[v] / 2000 - w), v).toBeLessThanOrEqual(0.03)
})
it('zeilen variants', () => {                                           // T24
  for (const [v] of ZEILEN_VARIANTS) for (let s = 0; s < 40; s++) for (const t of [11, 12, 13]) {
    const z = layZeilen(pc, chord, ctx(s, 'residential'), { variant: v, t }), bs = z.slabs.map((x) => x.b)
    expect(bs.length, v).toBeGreaterThanOrEqual(1); expect(pairOverlapMax(bs.map((b) => b.footprint))).toBeLessThanOrEqual(0.5)
    for (const b of bs) { expect(insideRing(b.footprint, pc, 0.05), `${v} ${s}`).toBe(true); expect(accepted(ccw(b.footprint)), `${v} ${s}`).toBe(true)
      if (b.shape === 'A11') { expect(boxOf(b.footprint).x1 - boxOf(b.footprint).x0).toBeCloseTo(20, 0); continue }
      expect(minWidth(b.footprint)).toBeCloseTo(t, 2); const L = longSide(b.footprint); expect(L).toBeGreaterThanOrEqual(30 - 1e-6); expect(L).toBeLessThanOrEqual(80 + 1e-6)   // A25: per arm
      if (b.shape === 'A24') { expect(longSide(b.footprint)).toBeGreaterThanOrEqual(44 - 1e-6); expect(rightAngled(b.footprint, 1)).toBe(true) }
      if (v === 'offset' && longSide(b.footprint) >= 44) expect(b.shape).toBe('A24')
      if (b.shape === 'A25') expect(minWidth(b.footprint)).toBeCloseTo(t, 2) }                             // arm = t (R50)
    if (v === 'offset') { const signs = new Set(z.slabs.filter((x) => x.b.shape === 'A24').map((x) => shiftSign(x.b.footprint, z.ang))); expect(signs.size).toBeLessThanOrEqual(1) }   // one sign per block (R51)
    if (v === 'lpair') expect(ringGap(bs[0].footprint, bs[1].footprint)).toBeGreaterThan(0)
  }
})
it('a piece under a variant fit test is laid plain', () => {
  const small = rectPoly(0, 0, 90, 70)
  for (const v of ['lpair', 'angled', 'parkTower'] as const) expect(layZeilen(small, [small[0], small[1]], ctx(3, 'residential'), { variant: v, t: 12 }).slabs).toEqual(layZeilen(small, [small[0], small[1]], ctx(3, 'residential'), { variant: 'plain', t: 12 }).slabs)
})
it('zeilen variants on an L-shaped piece stay inside it', () => {
  const L = lShape(200, 150, 80)
  for (const [v] of ZEILEN_VARIANTS) for (let s = 0; s < 20; s++) for (const x of layZeilen(L, [L[0], L[1]], ctx(s, 'residential'), { variant: v, t: 12 }).slabs) expect(insideRing(x.b.footprint, L, 0.05), `${v} ${s}`).toBe(true)
})
it('slab details: stairwells on the entrance side, balconies opposite', () => {   // T25 unit
  const fp = rectPoly(0, 0, 60, 12), d = slabDetails(fp, 'A3', 2)                    // entrance north (y = 12); both ring kinds are 6 m2: tell them apart by side
  const stair = d.filter((r) => r.every((p) => p.y >= 6)), balc = d.filter((r) => r.every((p) => p.y < 6))
  expect(stair).toHaveLength(3); expect(balc).toHaveLength(15)
  for (const r of stair) for (const p of r) { expect(p.y).toBeGreaterThanOrEqual(10 - 1e-6); expect(insideOrOn(p, fp, 0.05)).toBe(true) }
  for (const r of balc) for (const p of r) expect(p.y).toBeLessThanOrEqual(1.5 + 1e-6)
})
```
(`longSide` = the longest edge, for A24 the sum of its segments, for A25 each arm's outer edge; `shiftSign(fp, ang)` = the sign of the second segment's shift across the slab frame; `rightAngled(fp, tol)` = every turn 90° or 270° within `tol` degrees; `lShape` from `fixtures.ts`.)
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/lots -t 'zeilen variant draw|zeilen variants|laid plain|L-shaped piece stay|slab details'`. Expected: FAIL.
- [ ] **Step 3: Implement** `zeilen.ts`, the two shapes, `slabDetails`, the `layout.ts` call.
- [ ] **Step 4: Run** the same, then `npx vitest run --dir src/gen/lots -t 'zeilen|templates are rectilinear|every fabric keeps'`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: zeilen estates draw seven variants`

### Task 15: zeilen park at their entrances (R53, R61 for zeilen, T25, T26, T34)

**Files:**
- Modify: `src/gen/lots/zeilen.ts` (+ test), `src/gen/lots/layout.ts` (delete `zeilenPark`; `zeilen` case with the plan; `BlockCtx.footprint?: Pt[]`, set by `index.ts` to the block footprint), `src/gen/lots/parking.ts` (`ParkForm` `entrance`, `STRATEGY.zeilen`, `planFor`), `src/gen/lots/parking.test.ts`, `src/gen/lots/layout.test.ts` (the `parking v2: zeilen` describe becomes R61 tests), `src/gen/lots/index.ts` (unserved rule), `src/gen/lots/index.test.ts`, `src/gen/lots/uses.ts` (+ test: zeilen A11 → `residential tower`), `src/gen/sector/buildings.test.ts`

**Interfaces:**
- Consumes: `Zeilen`, `Slab`, `slabDetails` (Task 14); `entranceEdge`, `entranceFacades`, `pairFacing`, `frontLots`, `estateDrives`, `Fronted` (Tasks 1–2); `carve`.
- Produces:
  - `ParkForm` gains `{ kind: 'entrance' }` and loses `{ kind: 'zeilen'; share }`; `STRATEGY.zeilen = all(c({ kind: 'entrance' }))`; `planFor` `entrance` → `area = openM2`.
  - `export function zeilenFronts(z: Zeilen, piece: Pt[], sides: Side[]): { fronts: Fronted[]; pairs: Array<[number, number]> }` (R61.1–R61.2: frame slabs paired per the spec's choice (groupings 1+2, 3+4, … and 2+3, 4+5, …; the one with more kept pairs, tie the first), the lower line entering on +y, the upper on −y; off-frame slabs by `pairFacing`; lone slabs by clear room (≥ 11 m, else no front: no lot); towers by `entranceEdge` toward the nearest street-side chord midpoint; sets every `b.entrance`; no rng)
  - `layout.ts` `zeilen` case: `zeilenFronts` always runs and every slab gets `slabDetails(fp, shape, entrance)` (towers none); with `ctx.park?.form.kind === 'entrance'`: `lots = frontLots(fronts, pairs, piece, sides, ctx.park.rng, footprints)`, `e = estateDrives(piece, sides, lots, footprints, ctx.park.rng, { footprint: ctx.footprint ?? piece })`, `carve(piece, [...e.lots, ...e.drives], bs, filler)` (the network's kept lots: dropped lots vanish, stubs stay, R61.8e; drives may reach past the piece into the setback band, ruling 5). Slabs whose lot was dropped get no surface parking.
  - `index.ts` unserved rule: `form.kind === 'entrance'` → `underground` for `zeilen` (and `street` for `officepark`, Task 16).

- [ ] **Step 1: Write the failing tests**

`zeilen.test.ts`:
```ts
it('zeilen fronts pair facing lines 16-22 m apart', () => {
  for (let s = 0; s < 40; s++) { const z = layZeilen(pc, chord, ctx(s, 'residential'), { variant: 'plain', t: 12 }), { fronts, pairs } = zeilenFronts(z, pc, sidesOf(pc, pc.map(() => 7.5)))
    for (const [i, j] of pairs) { const a = fronts[i].facades[0], b = fronts[j].facades[0], clear = Math.abs((b.a.x - a.a.x) * a.n.x + (b.a.y - a.a.y) * a.n.y)
      expect(clear).toBeGreaterThanOrEqual(16 - 1e-6); expect(clear).toBeLessThanOrEqual(22 + 1e-6); expect(a.n.x * b.n.x + a.n.y * b.n.y).toBeLessThanOrEqual(-0.99) }
    for (const f of fronts) expect(f.b.entrance).toBeDefined() }
})
it('the pairing keeps the grouping with more kept pairs', () => {
  // lines at y-centres 0, 18, 46, 64 (t 12): 1+2 and 3+4 are 6 m and 6 m clear (too close), 2+3 is 16 m: the 2+3 grouping keeps 1 pair, the 1+2 grouping 0
  const z: Zeilen = { variant: 'plain', t: 12, ang: 0, slabs: [0, 18, 46, 64].map((y, k) => ({ b: { shape: 'A3', footprint: rectPoly(0, y, 60, 12), details: [] }, line: k, x0: 0, x1: 60, y0: y, y1: y + 12 })) }
  expect(zeilenFronts(z, rectPoly(-20, -40, 100, 160), sidesOf(rectPoly(-20, -40, 100, 160), [7.5, 7.5, 7.5, 7.5])).pairs).toEqual([[1, 2]])
})
it('offset pairs keep an equal gap at every segment', () => {
  for (let s = 0; s < 40; s++) { const z = layZeilen(pc, chord, ctx(s, 'residential'), { variant: 'offset', t: 12 }), { fronts, pairs } = zeilenFronts(z, pc, sidesOf(pc, pc.map(() => 7.5)))
    for (const [i, j] of pairs) { const fa = fronts[i].facades, fb = fronts[j].facades
      if (fa.length < 2 || fb.length < 2) continue
      const gaps = fa.map((a) => { const b = fb.reduce((m, x) => (Math.abs((x.a.x - a.a.x) * a.n.y - (x.a.y - a.a.y) * a.n.x) < Math.abs((m.a.x - a.a.x) * a.n.y - (m.a.y - a.a.y) * a.n.x) ? x : m)); return Math.abs((b.a.x - a.a.x) * a.n.x + (b.a.y - a.a.y) * a.n.y) })   // facing segment = the one nearest along the facade
      for (const g of gaps) expect(g, `seed ${s}`).toBeCloseTo(gaps[0], 2) } }
})
it('zeilen details sit on the entrance side', () => {                  // T25 unit
  for (let s = 0; s < 40; s++) for (const [v] of ZEILEN_VARIANTS) {
    const out = layoutPiece(pc, sidesOf(pc, pc.map(() => 7.5)), 'zeilen', addFabric(ctx(s, 'residential'), s, v))
    for (const b of out.flatMap((l) => l.buildings)) {
      if (b.shape === 'A11') { expect(b.details).toEqual([]); continue }
      const fs = entranceFacades(b), stairs = b.details.filter((r) => fs.facades.some((f) => r.every((p) => distToPolyline(p, [f.a, f.b]) <= 2.05)))
      expect(stairs.length, `${v} ${s}`).toBe(fs.facades.reduce((n, f) => n + Math.floor(dist(f.a, f.b) / 20), 0))
      for (const r of b.details) for (const p of r) expect(insideOrOn(p, b.footprint, 0.05)).toBe(true) } }
})
```
`layout.test.ts` (`describe('parking at the entrance: zeilen')`, `ctxF(s, zone, { kind: 'entrance' })`, piece 200 × 150 all streets):
```ts
it('every zeilen lot runs a full front and the block is one network', () => {   // T26/T34 unit
  for (let s = 0; s < 140; s++) {                                     // the 'fabric' draw covers all seven variants over these seeds
    const out = layoutPiece(pc, sides, 'zeilen', addFabric(ctxF(s, 'residential', { kind: 'entrance' }), s)), lots = out.filter((l) => l.kind === 'parking'), drives = out.filter((l) => l.parking?.layout.kind === 'driveway')
    expect(pairOverlapMax(out.filter((l) => l.kind !== 'pool').map((l) => l.poly))).toBeLessThanOrEqual(0.5)
    for (const l of lots) for (const b of l.parking!.serves) expect(nearFacade(l.poly, b, l.parking!.serves.length === 2 ? 3.05 : 2.05), `${s}`).toBe(true)   // T34: single 2.05 m, shared 3.05 m
    expect(connectedOrStub([...lots, ...drives], sides)).toBe(true); total += lots.length; stubs += stubCount([...lots, ...drives], sides)
    expect(out.flatMap((l) => l.buildings).filter((b) => b.shape !== 'A11').every((b) => b.details.length > 0)).toBe(true)
  }
  expect(stubs / total).toBeLessThanOrEqual(0.1)                      // T34: fallback stubs <= 10 % of lots
})
it('access shares on 40 synthetic blocks', () => {                     // T34 shares (controller ruling 20: synthetic blocks through the real estateDrives, +-0.08)
  const share = (w: number, d: number) => { const pc2 = rectPoly(0, 0, w, d), sd = sidesOf(pc2, pc2.map(() => 7.5)), extra: number[] = []
    for (let s = 0; s < 40; s++) { const z = layZeilen(pc2, [pc2[0], pc2[1]], ctx(s, 'residential'), { variant: 'plain', t: 12 }), { fronts, pairs } = zeilenFronts(z, pc2, sd)
      const e = estateDrives(pc2, sd, frontLots(fronts, pairs, pc2, sd, mulberry32(s)), z.slabs.map((x) => x.b.footprint), mulberry32(s))
      extra.push(e.accesses.filter((a) => a.kind === 'drawn').length - 1) }
    return extra }
  const mid = share(150, 100); expect(Math.abs(mid.filter((x) => x >= 1).length / 40 - 0.3)).toBeLessThanOrEqual(0.08); expect(Math.max(...mid)).toBeLessThanOrEqual(1)   // 1.5 ha: the 0.3 draw only
  const big = share(200, 150); expect(Math.abs(big.reduce((a, x) => a + x, 0) / 40 - 0.4)).toBeLessThanOrEqual(0.08)                                           // 3 ha: 0.3 + 0.1 extra accesses on average
})
```
(`let total = 0, stubs = 0` before the loop; `addFabric(c, s, v?)` (local to `layout.test.ts` and `zeilen.test.ts`; Task 7's `withFabric(s, zone)` stays as it is) returns `c` with `rng.fabric: mulberry32(s + 5000)`, or with `v` a stub whose `weighted` returns `v` and whose `pick` returns 12; `connectedOrStub(lots, sides)` = the lots and drives form one component touching a street side (≤ 1.25 m), or every extra component is one lot with its stub; `stubCount` = the drive lots that touch exactly one lot and a street side but no other drive; `nearFacade(poly, b, tol)` = the polygon has an edge parallel (≤ 5°) to `b`'s entrance edge within `tol` m of it, added to `fixtures.ts` next to Task 2's `connected`.) `parking.test.ts`: the strategy test's zeilen row expects `{ kind: 'entrance' }` at every land value; `planFor({ kind: 'entrance' }, 10, 1000, 500, 800, rng)!.area === 800`. `index.test.ts`: the parked-forms test's zeilen case expects unserved slabs `underground`.
`buildings.test.ts` (the parking `describe.each` owning `G`, P1 and `SEEDS`):
```ts
it('zeilen parking', () => {                                            // T26
  for (const b of m.blocks.filter((x) => x.style === 'zeilen')) { const ls = G.byBlock.get(b.id) ?? []
    expect(ls.filter((l) => l.layout?.kind === 'garages')).toEqual([])
    for (const s of (G.bldBy.get(b.id) ?? []).filter((x) => x.parking === 'surface' && x.entrance !== undefined)) expect(frontCovered(s, ls.filter((l) => l.layout?.servesIds.includes(s.id))), s.id).toBe(true) }
})
it('parking at the entrance', () => {                                  // T34: facade clause on zeilen (+ officepark, Task 16) lots; network clauses on EVERY block with drive lots (ruling 21)
  const facadeLots = m.blocks.filter((b) => FACADE_STYLES.has(b.style)).flatMap((b) => (G.byBlock.get(b.id) ?? []).filter((l) => l.kind === 'parking' && l.layout))
  for (const l of facadeLots) for (const id of l.layout!.servesIds) expect(nearFacade(l.poly, m.buildings.find((b) => b.id === id)!, l.layout!.servesIds.length === 2 ? 3.05 : 2.05), l.id).toBe(true)
  const r61 = m.blocks.filter((b) => (G.byBlock.get(b.id) ?? []).some((l) => l.kind === 'plaza' && l.layout?.kind === 'driveway'))
  for (const b of r61) { const net = (G.byBlock.get(b.id) ?? []).filter((l) => l.layout); if (!net.length) continue
    expect(detourViolations(net.map((l) => ({ poly: l.poly, layout: l.layout! })), G.streets.get(b.id)!, (G.bldBy.get(b.id) ?? []).map((x) => x.footprint)), b.id).toEqual([])
    expect(connectedOrStub(net), b.id).toBe(true); expect(accessLegs(net, G.streets.get(b.id)!).every((a) => a >= 75 && a <= 105), b.id).toBe(true)
    const n = accessCount(net, G.streets.get(b.id)!); expect(n).toBeLessThanOrEqual(4); if (!net.every((l) => l.layout!.entries.some((e) => G.streetEntry(e, l)))) expect(n).toBeGreaterThanOrEqual(1)
    for (const d of net.filter((l) => l.kind === 'plaza')) for (const x of G.bldBy.get(b.id) ?? []) expect(pairOverlapMax([d.poly, x.footprint])).toBeLessThanOrEqual(0.5) }
  expect(stubShare(r61, G)).toBeLessThanOrEqual(0.1)
})
```
```ts
it('zeilen details', () => {                                            // T25
  for (const b of m.blocks.filter((x) => x.style === 'zeilen')) for (const x of G.bldBy.get(b.id) ?? []) {
    if (x.shape === 'A11') { expect(x.details ?? []).toEqual([]); continue }
    const fs = entranceFacades({ shape: x.shape, footprint: x.footprint, details: x.details ?? [], entrance: x.entrance }), d = x.details ?? []
    expect(d.filter((r) => fs.facades.some((f) => r.every((p) => distToPolyline(p, [f.a, f.b]) <= 2.05))).length, x.id).toBe(fs.facades.reduce((n, f) => n + Math.floor(dist(f.a, f.b) / 20), 0))
    expect(d.length, x.id).toBeGreaterThan(fs.facades.reduce((n, f) => n + Math.floor(dist(f.a, f.b) / 20), 0))      // balconies on the far side as well
    for (const r of d) expect(insideRing(r, x.footprint, 0.05), x.id).toBe(true) }
})
```
(`FACADE_STYLES = new Set(['zeilen'])`, Task 16 adds `officepark`; `frontCovered(b, lots)` = the lots' extent along the entrance edge reaches within 2 m + 2.5 m of each end (A25 inner corner excepted); `connectedOrStub` as in the unit test, with the block's street edges; `accessLegs`/`accessCount` read the drive lots whose `entries` lie on a street edge; `stubShare` = stub lots / all lots.) The `underground blocks draw no lot` exception comment becomes `// zeilen: a lone slab without 11 m of room, or a lot dropped by R61.8e, parks underground`.
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/lots -t 'zeilen fronts|more kept pairs|equal gap|details sit on|full front and the block|access shares|strategy|planFor|parked'`. Expected: FAIL.
- [ ] **Step 3: Implement** `zeilenFronts`, the `zeilen` case, the form change, delete `zeilenPark` and its tests.
- [ ] **Step 4: Run** the same, then `npx vitest run --dir src/gen/lots`, then `npx vitest run --dir src/gen/sector -t 'zeilen parking|zeilen details|parking at the entrance|every lot has an entry|stalls = drawn|underground blocks'`. Expected: the task's own tests PASS; sector ratchets (`MIN_LOTS`, `VISIBLE`, `P90_RATIO`) that move stay red, listed in the report for Task 20.
- [ ] **Step 5: Commit** `feat: zeilen estates park at their entrances`

### Task 16: office parks (R60, T32)

**Files:**
- Modify: `src/gen/types.ts` (`BlockStyle` gains `'officepark'`), `src/gen/lots/fabrics.ts` (weights, `MIN_FIT.officepark = [80, 60]`) + `fabrics.test.ts`, `src/gen/lots/layout.ts` (`officepark` case, `fillerOf` green list), `src/gen/lots/index.ts` `WHOLE` gains `officepark` (R39 turns it into `perimeter` on a ground side), `src/gen/lots/parking.ts` (`ROW_OF.officepark`, `STRATEGY.officepark`), `src/gen/lots/index.ts` (fall to `rows` under 2 buildings; unserved → `street`), `src/gen/lots/uses.ts` + `uses.test.ts`, `src/gen/lots/layout.test.ts`, `src/gen/lots/index.test.ts` + `layout.test.ts` FABRICS lists, `src/gen/sector/buildings.test.ts`

**Interfaces:**
- Consumes: `frontSide` (parking.ts); `entranceEdge`, `entranceFacades`, `pairFacing`, `frontLots`, `estateDrives`, `drivePoly`, `driveLot`, `driveOk` (Tasks 1–2); `placeBoxes`.
- Produces:
  - `FABRIC_WEIGHTS.corp`: shophouse 45 → 35, `['officepark', 10]` appended; `'corp packed'`: shophouse 30 → 25, `['officepark', 5]` appended.
  - `officepark` case: fit box on the longest chord; n = clamp(round(w · d / 2500), 2, 4); per try `rng.shapes.weighted([['A3', 1], ['A11', 0.35]])`, A3 `[rng.shapes.int(15, 30) * 2, rng.shapes.int(12, 16)]`, A11 side `rng.shapes.int(18, 24)`; `placeBoxes(fit frame, n, size, 10, 15, ctx.rng.shapes)`; drive (R60, straight inward): from the `frontSide` chord midpoint along the inward chord normal, stopping at the first building it meets; when that line meets none (or `driveOk` fails), the chord points 2 m, 4 m, … from the midpoint, alternating sides (≤ 40 tries), whose inward normal meets a building; none → no drive; the drive polygon reaches back across the setback band to the block footprint edge (ruling 5); every building `entrance = entranceEdge(fp, drive start)`; with an `entrance` plan: `frontLots`, `estateDrives(…, { seed: drive path, footprint: ctx.footprint ?? piece })`, carve `[...e.lots, ...e.drives]`; rest `green`. Fewer than 2 buildings → `index.ts` lays the piece as `rows`.
  - `useName`: `officepark` A3 `office block`, A11 `office tower`.

- [ ] **Step 1: Write the failing tests**

`fabrics.test.ts`: every row sums to 100; `corp` holds `officepark` 10, `corp packed` 5.
`layout.test.ts`:
```ts
it('officepark: 2-4 office buildings, one drive, entrance lots, green rest', () => {   // T32 unit
  const op = rectPoly(0, 0, 160, 110), sd = sidesOf(op, [12, 7.5, 7.5, 7.5])                  // the arterial side is the front
  for (let s = 0; s < 40; s++) {
    const out = layoutPiece(op, sd, 'officepark', ctxF(s, 'corp', { kind: 'entrance' })), bs = out.flatMap((l) => l.buildings)
    expect(bs.length).toBeGreaterThanOrEqual(2); expect(bs.length).toBeLessThanOrEqual(4); for (const b of bs) expect(['A3', 'A11']).toContain(b.shape)
    const drive = out.filter((l) => l.kind === 'plaza' && l.parking?.layout.path && l.parking.layout.path[0].y <= 1e-6)
    expect(drive).toHaveLength(1); const [a, b] = drive[0].parking!.layout.path!; expect(Math.abs(a.x - b.x)).toBeLessThanOrEqual(1e-6)          // straight inward (the front runs along x)
    expect(bs.some((x) => ringGap(drive[0].poly, x.footprint) <= 0.05)).toBe(true)
    const lots = out.filter((l) => l.kind === 'parking' && l.parking!.layout.stalls > 0); expect(lots.length).toBeGreaterThanOrEqual(1)
    for (const l of lots) for (const x of l.parking!.serves) expect(nearFacade(l.poly, x, l.parking!.serves.length === 2 ? 3.05 : 2.05)).toBe(true)
    for (const x of bs) expect(lots.some((l) => l.parking!.serves.includes(x) && nearFacade(l.poly, x, 3.05)), `seed ${s}`).toBe(true)          // T32 with R61: a lot at every office building's entrance
    expect(out.filter((l) => !l.buildings.length && !l.parking && l.kind !== 'plaza').every((l) => l.kind === 'green')).toBe(true)
  }
})
```
`uses.test.ts`: `useName(bld('x', 'A11'), blk('officepark'), dis('corp'))` is `office tower`, A3 `office block`. `buildings.test.ts`: `FACADE_STYLES` gains `officepark`; phase B `it('officepark')` (T32 seeds, P1 and `SEEDS`): every `officepark` block holds 2–4 A3/A11 buildings, a plaza drive touching a street edge (≤ 1.25 m via `G.streets`) and a building, ≥ 1 parking lot with stalls > 0, and every building `servesIds`-listed by a lot with an edge within 3.05 m of its entrance edge (`nearFacade`); the `fabric mix` comment's corp rows gain the measured officepark share.
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/lots -t 'officepark|row sums|use'`. Expected: FAIL.
- [ ] **Step 3: Implement** per Interfaces.
- [ ] **Step 4: Run** the same, then `npx vitest run --dir src/gen/lots`, then `npx vitest run --dir src/gen/sector -t 'officepark|parking at the entrance|fabric mix'`. Expected: the task's own tests PASS (fabric-mix floors only cover weights ≥ 20; officepark is 10); sector ratchets that move stay red, listed for Task 20.
- [ ] **Step 5: Commit** `feat: office parks stand in the green with their own drive`

### Task 17: landmark names, POIs and drawing (R44, R59, T21, T30)

**Files:**
- Modify: `src/gen/names/names.ts` (`FlavorPack.landmarkPatterns`), `src/gen/names/packs/generic.ts`, `src/gen/names/packs/shadowrunish.ts`, `src/gen/names/names.test.ts`, `src/gen/sector/generate.ts`, `src/gen/sector/pois.ts`, `src/render/svg.ts`, `src/render/svg.test.ts`, `src/gen/sector/buildings.test.ts`

**Interfaces:**
- Consumes: `Landmark`, `LANDMARK_KINDS`, `R40_KINDS`, `LANDMARK_DEFS` (Task 8); `Landmark.variant` (Task 12); `Arcology.details` (Task 13).
- Produces:
  - `FlavorPack.landmarkPatterns: Record<LandmarkKind | 'discounter', string[]>`, ≥ 2 patterns per key in both packs, placeholders from the pack's own tables (e.g. generic `'{place} Church'`, `'St. {street} Church'`, `'{surname} Market'`, `'Q-Mart'`, `'{place} Clinic'`, `'{place} Park'`; shadowrunish `'Stuffer Shack'`, `'DocWagon Clinic {place}'`, `'{place} Green'`, and its corp names for datafort, droneport, powerplant).
  - `generateSector`: landmark names drawn on `nameRng` after the compound names, in landmark order, `generateName(nameRng.pick(pack.landmarkPatterns[l.variant ?? l.kind]), pack.tables, nameRng)`.
  - `placePois(districts, buildings, pack, params, landmarks, compounds, sites: Landmark[] = [])`: after the compound POIs, before the lottery, one POI per site `{ type: kind, name, buildingId, at }` (R59: the type is the kind; a discounter's name carries the difference) where the building is the site's largest-area building (its block, shape `F*`), `at` its centroid (none, as for a park: `''` and `center`); lottery candidates exclude per the pinned rule and every building on a `park` block (none) or landmark block.
  - `svg.ts`: `model.landmarks.flatMap((l) => l.details)` and `model.arcologies.flatMap((a) => a.details ?? [])` join the `data-details` path.

- [ ] **Step 1: Write the failing tests**

`names.test.ts`: add `...[...LANDMARK_KINDS, 'discounter' as const].flatMap((k) => pack.landmarkPatterns[k])` to the resolve list; `it(\`${pack.id}: every landmark kind has two name patterns\`, () => { for (const k of [...LANDMARK_KINDS, 'discounter' as const]) expect(pack.landmarkPatterns[k].length, k).toBeGreaterThanOrEqual(2) })`.
`buildings.test.ts` phase B, per seed (extends T21):
```ts
it('landmark POIs and names', () => {                                  // T21, T30
  expect(m.landmarks.filter((l) => R40_KINDS.includes(l.kind)).length, 'slots').toBe(slotsFor(params.size * 1000))       // short of the slots: report the seed and the missing count
  for (const l of m.landmarks) { expect(l.name.length).toBeGreaterThan(0)
    expect(m.pois.filter((p) => p.type === l.kind && p.name === l.name)).toHaveLength(1)
    expect(m.pois.filter((p) => p.buildingId && m.buildings.find((b) => b.id === p.buildingId)?.blockId === l.blockId && p.type !== l.kind)).toEqual([]) }
})
```
plus one `it('landmark names and POIs in shadowrunish')` on S426 with `pack: 'shadowrunish'`: every landmark name non-empty and exactly one POI with `type === l.kind && name === l.name` per landmark (T21, T30); and the phase A `deterministic` test also compares `landmarks`.
`svg.test.ts`: `it('landmark details are drawn')` on the first reference seed with a landmark: the `data-details` path contains the first point of `m.landmarks[0].details[0]` (formatted as `svg.ts` formats points), and `data-count` sums over `data-buildings` still equal the non-hive, non-strip, non-A19 building count in interactive mode.
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/names -t 'landmark'`, then `npx vitest run --dir src/render -t 'landmark details'`. Expected: FAIL.
- [ ] **Step 3: Implement** patterns, naming, POIs, the details join.
- [ ] **Step 4: Run** the same, then `npx vitest run --dir src/gen/sector -t 'buildings phase B'`, then `npx vitest run --dir src/gen/sector -t 'pois'`. Expected: PASS except POI pins moved by the new POIs and lottery candidates: list them for Task 20, do not re-pin here.
- [ ] **Step 5: Commit** `feat: landmarks get names, a POI each and their details drawn`

### Task 18: uicheck B scenes (uicheck B)

**Files:**
- Modify: `tools/uicheck/check.mjs`
- Create (gitignored): `temp/buildings/scenes-b.mts` (scratch: finds the scenes on the final generator)

**Interfaces:**
- Consumes: every generator change of Tasks 3–17 (Tasks 19–20 change no generator code, so the coordinates hold until the merge; a later fix round on an earlier task re-runs Steps 1–3 here).
- Produces: scenes `arcology-round`, `arcology-square` (600 m), `arcology-district`, `arcology-park` (800 m), `landmark` (a stadium or cemetery, 400 m), `zeilen` (re-pinned to a block of a variant other than `plain`, 300 m), `supermarket`, `clinic` (300 m), `podium` (re-pinned to a block-form podium, 300 m), each `zoomShot(url, x, y, sizeM, name)` with a comment naming seed, block or arcology id and what it shows; the `landmark` scene also asserts `svg [data-details]`; the parking scenes (`parking-*`, `popShot`) re-derived with `tools/uicheck/probe.mts` where their blocks moved.

- [ ] **Step 1: Write the scratch script** `temp/buildings/scenes-b.mts`: for S42 first, then 4 km seeds 1–200 with the S42 tags, print the first hit per scene (arcology centre per ground type; stadium or cemetery ground centre; a zeilen block whose slabs include an A24, A25 or a pair of staggered lines; the first supermarket and clinic ground centres; a podium block whose A19 fills ≥ 95 % of its piece) and, for every existing parking scene, whether its block still holds what the comment says.
- [ ] **Step 2: Run** `npx vite-node temp/buildings/scenes-b.mts`. Expected: one line per scene with seed, id and coordinates; a scene with no hit in 200 seeds is reported, not faked.
- [ ] **Step 3: Write the scenes** in `check.mjs` per Interfaces.
- [ ] **Step 4: Check** `node --check tools/uicheck/check.mjs`. Expected: no output. (The controller runs uicheck after Task 20.)
- [ ] **Step 5: Commit** `test: uicheck scenes for phase B grounds, landmarks, zeilen, supermarket and clinic`

### Task 19: click hooks for landmarks, annexes and parks (R46, R59)

**Files:** Modify `src/gen/lots/uses.ts`, `src/gen/lots/uses.test.ts`, `src/app/inspect.ts`, `src/app/inspect.test.ts`, `src/app/App.tsx`, `tools/uicheck/check.mjs`

**Interfaces:**
- Consumes: `LANDMARK_DEFS`, `Landmark`, `SectorModel.landmarks` (Task 8); the `landmark` view (Task 18).
- Produces:
  - `useName`: shape `F<n>` (not `F14`) → `LANDMARK_DEFS[kind].label` for the kind with that id, except `F24` → `discounter` when its footprint is < 1100 m², else `supermarket`; a building in a block with `flags.arcology` and shape A3/A11/A21/A22 → the pinned annex name; everything else unchanged.
  - `Pick` gains `landmark?: Landmark`; `describeAt`: `landmark = model.landmarks.find((l) => hit(l.ground, p))` after the building lookup; arcology and megablock only when neither a building nor a landmark is hit; lot/block/district as today.
  - Popover: with `pick.landmark`: line 1 bold `cap(variant ?? LANDMARK_DEFS[kind].label)`, line 2 the landmark's name, then the district line (no fabric/shape lines); a park point (no building) shows the same.

- [ ] **Step 1: Write the failing tests**

```ts
it('landmark shapes name their kind', () => {
  expect(useName(bld('x', 'F10'), blk('landmark'), dis('industrial'))).toBe('power plant'); expect(useName(bld('x', 'F21'), blk('landmark'), dis('corp'))).toBe('data fort')
  expect(useName(bld('x', 'F14'), blk('garage'), dis('corp'))).toBe('parking garage')
  expect(useName({ ...bld('x', 'F24'), footprint: rectPoly(0, 0, 40, 25) }, blk('landmark'), dis('residential'))).toBe('discounter'); expect(useName({ ...bld('x', 'F24'), footprint: rectPoly(0, 0, 45, 30) }, blk('landmark'), dis('residential'))).toBe('supermarket'); expect(useName(bld('x', 'F25'), blk('landmark'), dis('slum'))).toBe('clinic')
  expect(useName(bld('x', 'A11'), { style: 'plaza', flags: { arcology: 'ARC1' } } as Block, dis('corp'))).toBe('office tower')
})
```
`inspect.test.ts`: `it('a point in a landmark ground picks the landmark')` on a generated model with a landmark and a park: `describeAt(model, l.center)` has `landmark.id === l.id` and no `arcology`; a point on its main building also carries the `building`; the park's centre picks the park landmark.
- [ ] **Step 2: Run** `npx vitest run --dir src/gen/lots -t 'name their kind'`, then `npx vitest run --dir src/app -t 'landmark ground'`. Expected: FAIL.
- [ ] **Step 3: Implement** per Interfaces.
- [ ] **Step 4: Run** the same, then `npx vitest run --dir src/app -t 'describeAt|inspect'`. Expected: PASS.
- [ ] **Step 5: Add uicheck scene** `click-landmark`: on the Task 18 `landmark` view, click the main building's centroid (via `getScreenCTM`, as `click-building`), wait for `[data-popover]`, fail unless line 1 equals the kind label (case-insensitive) and line 2 is non-empty; screenshot `click-landmark.png`; Escape closes it.
- [ ] **Step 6: Commit** `feat: clicking a landmark names its kind and title`

### Task 20: version, re-pins, measurement, docs

**Files:** Modify `src/gen/types.ts` (`GENERATOR_VERSION` 12 → 13), any test with a moved pin, `docs/specs/2026-10-15-buildings-design.md` (§4 "As built (phase B)"), `docs/ROADMAP.md`

- [ ] **Step 1: Version.** `GENERATOR_VERSION = 13`; `npx vitest run --dir src -t 'GENERATOR_VERSION|version'` (whatever pins it). Expected: PASS after its own pin moves.
- [ ] **Step 2: Full suite** `npx vitest run --dir src` (about 10 min, alone). Expected moves: POI ids/names, svg counts, building/lot counts, arcology-seed road and block pins, `fabric mix` (podium, zeilen, officepark), the parking v2 ratchets listed by Task 15 (`MIN_LOTS`, `VISIBLE`, `P90_RATIO`). Every re-pin carries `// buildings re-roll (v13): old -> new` with the cause. Rising ratchets (`FACE_LAP`, `SIMPLIFIED_NEAR`, `SPARSE`, `NONRECT`, `VISIBLE`) are re-pinned here (user rule 2026-10-18: approved re-rolls re-pin, report after); the report lists every move with old/new and cause, significant rises flagged for the user. Falling floors (`MIN_LOTS`, `P90_RATIO`, `COURT_FREE`) stay as they are and are reported. `GROUND_NEAR` does not exist (T20 is 0). No generator code changes in this task: a road/block/district move on a sector without an arcology, or any other generator defect, is reported and becomes a fix round on the task that owns the code (then this step reruns).
- [ ] **Step 3: Measurement** (§6). `temp/buildings/an-b.mts` prints per reference seed and P1, before (main worktree `git worktree add temp/buildings/main-b main`, removed afterwards) and after: building count, cover %, non-rectilinear share, < 60 m², gate rejections, lots per kind; the zeilen variant mix; F24/F25/F26 counts and the park area share; `officepark` blocks; R61 lots, accesses per block, stubs and dropped lots; per arcology the ground type, buildings in the r + 210 m band and buildings cut by the ground edge (expected 0); landmarks placed per seed (kind, block, name); P1 time (median of 3, not a gate).
- [ ] **Step 4: Docs.** Spec §4 gains "As built (phase B)": this plan's pinned decisions, one line each; the spec gaps resolved here (church/cathedral depth, tv tower annex over the base ring, any prison wing shortened to fit, the F16/F17/F21/F23 R48 fixes, round grounds without a visitor lot, drives clipped to the block footprint); the T20 outcome; the measurement table. §5 is amended openly, each with a dated note: T32 reads "≥ 1 lot with stalls > 0 and a lot at every office building's entrance (R61)"; T34 reads "facade clause on zeilen and officepark lots; network, 90 ± 15° and detour clauses on every block with drive lots; access shares measured on 40 synthetic blocks through `estateDrives` (± 0.08)". ROADMAP: landmark layouts are fixed per kind (variants by flavour pack stay listed); park variety, street parking and city styles stay listed (§7); any ratchet left red. Then `npx tsc -b --noEmit`.
- [ ] **Step 5: Commit** in three:
  - `chore: generator version 13 for buildings phase B`
  - `test: phase B re-pins (buildings re-roll v13)`
  - `docs: spec records buildings phase B as built and amends T32 and T34`
