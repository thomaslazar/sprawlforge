# Mobile-friendly generator — design

Status: draft 2026-11-01, branch `spec/mobile`. ROADMAP item "Mobile-friendly generator" (user, 2026-10-15): the
generator UI has to work on a phone: touch pan/zoom on the map, knob panel as a drawer or bottom sheet, no
hover-only affordances, sane layout under ~400 px wide.

## 1. Scope

In: the generator page (`src/app`): map gestures, panel layout, popover placement, hover-only hints, narrow
layout, a first-load default for phones, the uicheck scene. Out: the generator itself (no model change), the
export formats, offline/PWA, a separate mobile page. Desktop keeps its look: the side panel, wheel zoom, the
popover next to the cursor.

## 2. Breakpoint

One breakpoint, **narrow = viewport width < 700 px** (CSS media query; the React side reads the same query with
`window.matchMedia('(max-width: 699px)')`, updated on change). Everything below applies to narrow only unless
said otherwise.

## 3. Map gestures (`src/app/MapView.tsx`, all widths)

- M1. **Pan** with one pointer as today. The map container gets `touch-action: none` so the browser never
  scrolls or zooms the page instead; `overscroll-behavior: none` on `body`.
- M2. **Pinch zoom** with two pointers (pointer events, tracked by `pointerId`): on every move while two
  pointers are down, zoom = previous zoom × (current distance / previous distance), clamped 0.2..20, anchored at
  the pointers' midpoint (the world point under the midpoint stays put, same formula as the wheel anchor), and
  the pan follows the midpoint's movement. When a pointer lifts, the gesture continues as a pan with the
  remaining one, with no jump. A pinch never counts as a click.
- M3. **Double tap** (two taps within 300 ms and 30 px of each other, pointer type touch or mouse) zooms in
  ×2 at the tap point; a double tap at zoom ≥ 10 zooms out to 1 instead. A double tap never leaves a popover open (the first tap may open one; the second clears it).
- M4. **Zoom buttons**: two round 40 px buttons `+` / `−` in the map's top right corner (all widths; no
  hover-only control on the map), each a ×1.5 step anchored at the map centre, aria-labels "Zoom in" /
  "Zoom out".
- M5. The settle logic (baked zoom and the label re-render after 150 ms) is shared by wheel, pinch, double tap
  and buttons. A gesture also bakes mid-way when its transform passes 2x / 0.5x or half a screen of translation (ruling 2026-12-02).
- M6. The gesture math lives in a pure module `src/app/gesture.ts` (functions over `{x, y, zoom}` views and
  pointer positions: `anchoredZoom`, `pinch`, `isDoubleTap`) with unit tests; MapView only wires events to it.
- M7. The interactive map draws no scale bar in the SVG; MapView shows a live scale overlay bottom left (round lengths 1/2/5 × 10ⁿ m, ≤ 150 px, labelled in m or km, from the SVG's screen CTM) on all widths; exports keep the drawn bar. Ruling 2026-11-03 (user).
- M8. Zoom is baked into the SVG viewBox after the settle; the map element stays at twice the viewport size (half a screen of overscan on every side) at every zoom (Safari runs out of tile memory and kills the page when the element grows with the zoom — iPhone 12 mini, 2026-11-03). Ruling 2026-11-03 (user).
- M9. The interactive map has one detail threshold, a budget on the render window (the visible area plus one screen on every side). Under the budget of subpaths the detail groups emit for the window (lots, buildings, parking kerbs, walkways, islands, entries and stall ticks, detail rings) the svg draws every detail group; over it the svg draws none (blocks, streets, water, landmarks and labels only) and M10 draws lots and buildings as a bitmap. The window is re-rendered when the view leaves it or the label band changes. Exports draw everything. Reason: iOS's GPU process crashes repainting more than about 1 MB of SVG per step (iPhone 12 mini, 2026-11-03); a 2 km map of ~6000 lots and buildings survived; lots and buildings alone undercounted, since parking stalls and detail rings dominate the svg size (4 km map, phone window: 1003 kB at 9609 subpaths, 382 kB at 846). Ruling 2026-11-03. The budget is 4000 on iOS/iPadOS WebKit (user agent or Mac platform with touch points; the static base is ~324 kB and cannot shrink, so the budget bounds the detail part at ~280 kB, whole svg ~620 kB at the flip on the 4 km map) and 40000 elsewhere (`src/app/platform.ts`; the window culling still applies).
- M10. Raster detail. Over the budget the interactive map draws the window's lots and buildings into a canvas layer between the base svg (ground, water, districts) and the top svg (landmarks, streets, labels), at device resolution capped at 2× and 8 Mpx, redrawn at every settle and scaled with the map in between. Exports unchanged. Desktop budget 40000 (the 4 km map is about 34k subpaths), iOS 4000. Ruling 2026-11-06: hiding the buildings made the map look empty.

## 4. Panel as a bottom sheet (narrow)

- P1. Layout becomes a column: the map fills the viewport (100 dvh, falling back to 100 vh); the panel
  (`src/app/KnobPanel.tsx`) is a bottom sheet fixed to the bottom edge.
- P2. **Collapsed** (default): a 56 px bar with `Reroll`, `Update` and a `Settings` toggle button (aria-expanded),
  plus the seed in small text. **Expanded**: the full panel scrolls inside a sheet of at most 70 % of the viewport
  height, with a 4 px handle on top; the toggle reads `Close`.
  Ruling 2026-11-03: Update is hidden on the collapsed bar and shown in the bar only while the sheet is open (tags can only be staged inside the sheet); desktop unchanged.
- P3. The sheet collapses after `Reroll` or `Update` (the user wants to see the map) and on a tap on the map.
- P4. Wide (≥ 700 px): unchanged side panel 260 px, always open whatever the sheet state (a resize across the
  breakpoint needs no reset); the toggle and handle are hidden.
- P5. The layout styles move out of inline `style` into `src/app/app.css` (classes `app`, `panel`, `panel-open`,
  `sheet-bar`, `map`, `zoom-buttons`, `popover`); the media query lives there. Component-local styles that do
  not depend on the breakpoint may stay inline.

## 5. Popover (narrow)

- O1. The pick popover becomes a fixed card across the bottom, above the sheet bar (`left: 8px; right: 8px;
  bottom: 64px`), max height 40 % of the viewport, scrollable; same content. Wide keeps the cursor-anchored
  card.
- O2. Dismiss: a tap on the map elsewhere picks anew or clears as today; a `×` button (36 px) in the card's
  corner clears it (both widths).

## 6. No hover-only affordances (all widths)

- H1. The piers chip's `title` ("piers need water") gets a visible one-line note under the Water row whenever
  the chip is disabled; the `title` stays for desktop.
- H2. The dice button keeps its aria-label; buttons and chips have a 36 px minimum hit height on narrow
  (padding, not font size).
- H3. Inputs and selects use `font-size: 16px` on narrow (iOS zooms the page into any smaller input on focus).

## 7. Narrow layout (< 400 px)

- N1. No horizontal page scroll at 360 px: chips wrap, selects and the seed row are `width: 100%`, the export
  buttons wrap, the PNG scale select sits on its own row.
- N2. The generating overlay shows the elapsed seconds after 2 s ("Generating… 12 s") so a slow phone is not
  mistaken for a hang (all widths).

## 8. First load on a phone

- F1. With no URL parameters and a narrow viewport the first load uses `size: small` (2 km): the size tag is
  forced to `small` before the tags are materialised (a bare URL otherwise rolls small/medium/large); a URL
  with parameters is honoured as is (links stay deterministic). Measured on this dev box
  (2026-11-01, quiet, node): see §10; a phone is slower still, so the small default keeps the first map under
  the wait a user tolerates.

## 9. Tests and uicheck

- T1. `src/app/gesture.test.ts`: anchored zoom keeps the anchor's world point fixed (wheel, pinch, button
  centre); pinch ratio and clamp; a pinch that lifts one pointer continues as a pan without a jump; double tap
  timing/distance; the ≥ 10 double-tap rule.
- T2. `src/app/params.test.ts` (or tags): narrow first-load default is `small` only without URL params.
- T3. uicheck scene `mobile` (viewport 390 × 844, S42Q with `small`): the map fits; `document.scrollWidth`
  ≤ 390; the sheet bar is visible and the panel hidden; `Settings` opens the sheet (panel visible, height ≤ 70 %
  of 844); `Update` collapses it; a synthetic two-pointer pinch (dispatched pointer events) changes the
  map-viewport scale; a double tap doubles the zoom; a tap on a building shows the bottom card with its `×`;
  shots `mobile-collapsed.png`, `mobile-open.png`, `mobile-popover.png`. The existing desktop scenes stay green
  at 1400 × 900.

## 10. Measured generation time (dev box, node, quiet machine, 2026-11-01)

Filled from `temp/time-mobile.mts` / `temp/time-2km.mts` (node, load < 1.5, generation + SVG render):

| sector | generate | render | SVG |
|---|---|---|---|
| seed 42, 4 km, S42Q tags | 17.1 / 20.8 / 22.8 s (three runs) | 0.5–1.5 s | 3.4 MB |
| seed 3939236013, 4 km, parkground | 15.8 s | 0.5 s | 3.4 MB |
| seed 42, 6 km, coastal large | 56.0 s | 1.3 s | 9.7 MB |
| seed 42 2 km | 3.4 s | 0.1 s | 0.3 MB |
| seed 7 2 km | 2.0 s | 0.0 s | 0.2 MB |
| seed 3939236013 2 km | 3.7 s | 0.1 s | 0.3 MB |

After the perf round (2026-10-14) seed 42 at 4 km took 3.0 s on this box; the buildings and parking rounds
cost the rest (ROADMAP "Lot pass perf"). A phone is 2–4× slower than this box, so the 2 km default (F1) is
what keeps a first load on a phone under about half a minute; the 4 km size stays available behind the size
chips and the URL. Generator performance itself is a separate round, not part of this one.
