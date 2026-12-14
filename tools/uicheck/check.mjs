import { mkdirSync, readFileSync } from 'node:fs'
import { chromium } from 'playwright'

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:4173'
const OUT = process.env.OUT_DIR ?? new URL('./shots', import.meta.url).pathname
mkdirSync(OUT, { recursive: true })

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
// the app's only non-seeded random is crypto.getRandomValues (first-visit seed, Reroll, dice):
// a fixed sequence makes those maps reproducible and small (the surprise roll of seeds 4 and 13
// is coastal,small) — a random roll could land on a 6 km map, ~10 min of generation and exports,
// and made the zoom-label check depend on the luck of the roll
// (every context: no scene rolls a random map)
const fixedRandom = () => {
  const seq = [4, 13, 2, 7]
  let n = 0
  crypto.getRandomValues = (a) => { for (let i = 0; i < a.length; i++) a[i] = seq[n++ % seq.length]; return a }
}
await page.addInitScript(fixedRandom)
// generation of a 6 km sector takes 13-23 s in a throttled devcontainer; the
// Playwright default of 30 s is too tight for the first paint. Perf lives in
// perf.test.ts, this is only a wait cap.
page.setDefaultTimeout(90000)
// per-scene timing: every goto logs the time since the previous one (UICHECK_TIMING=1)
if (process.env.UICHECK_TIMING) {
  const goto = page.goto.bind(page), t0 = Date.now()
  let last = t0, lastUrl = '(start)'
  page.goto = async (url, o) => { const now = Date.now(); console.log(`[timing] ${((now - last) / 1000).toFixed(1)} s  ${lastUrl}`); last = now; lastUrl = url.replace(BASE, ''); return goto(url, o) }
  process.on('exit', () => console.log(`[timing] ${((Date.now() - last) / 1000).toFixed(1)} s  ${lastUrl}\n[timing] total ${((Date.now() - t0) / 1000).toFixed(0)} s`))
}
// sum data-count over matching elements (batched svg geometry)
const countAttr = (pg, sel) =>
  pg.$$eval(sel, (els) => els.reduce((a, e) => a + Number(e.getAttribute('data-count') ?? 0), 0))
const fail = (msg) => {
  console.error(`FAIL: ${msg}`)
  process.exitCode = 1
}
// chip labels are just capitalized tag ids (see strings.ts t.tags) — used to
// assert the pressed chip set matches the url's tags param exactly
const TAG_LABEL = (tag) => (tag === 'parkground' ? 'Park ground' : tag.charAt(0).toUpperCase() + tag.slice(1))
const ALL_TAGS = [
  'inland', 'coastal', 'bay', 'river', 'lakes', 'islands',
  'small', 'medium', 'large', 'sparse', 'dense', 'packed',
  'corp-run', 'balanced', 'fringe', 'quiet', 'normal', 'lively',
  'planned', 'mixed', 'sprawl', 'piers', 'arcology', 'megablock', 'parkground',
]
// generation now round-trips through a worker (async) — an action that
// should regenerate the map needs to wait for the new svg, not assume it
// landed synchronously by the time the next Playwright command runs.
// Measured: large/packed tag combos take up to ~7s worker round-trip under
// CI/sandbox CPU contention — a 5s budget was intermittently too tight,
// and a timed-out wait here doesn't abort, it lets the caller capture a
// stale "after" baseline that the still-in-flight reply then mutates later,
// which surfaces as an unrelated *next* assertion falsely accusing that
// step of an unwanted regenerate.
// 60 s: a wait cap, not a perf assertion (perf.test.ts owns the budget) — a
// 6 km sector takes 13-23 s in a throttled devcontainer
const waitForSvgChange = (prevHtml, timeout = 60000) =>
  page.waitForFunction(
    (prev) => document.querySelector('.map-viewport')?.innerHTML !== prev,
    prevHtml,
    { timeout },
  )

// level of detail (spec M9, M10): on iOS (budget 4000, desktop 40000, in emitted subpaths) one threshold: the svg draws every detail group only when at most that many subpaths fall inside the render window, and none over it, where a canvas layer draws lots and buildings as a bitmap; zoom in with the buttons (1.5 x per click) until the svg groups appear
const toDetail = async (pg) => {
  for (let i = 0; i < 8 && (await pg.locator('svg [data-buildings]').count()) === 0; i++) {
    await pg.getByRole('button', { name: 'Zoom in' }).click()
    await pg.waitForSelector('svg [data-buildings]', { state: 'attached', timeout: 1500 }).catch(() => {})
  }
  if ((await pg.locator('svg [data-buildings]').count()) === 0) fail('lod: no buildings after 8 zoom-in clicks')
}

// fixed seed → reproducible assertions
await page.goto(`${BASE}/?seed=42&tags=coastal,large&pack=generic&theme=neon`)
await page.waitForSelector('svg')

// whole map fits the viewport on load (no initial zoom-in)
const initialFit = await page.evaluate(() => { const m = document.querySelector('.map-viewport svg').getScreenCTM(); const r = document.querySelector('.map').getBoundingClientRect(); return { px: m.a * 4000, side: Math.min(r.width, r.height) } })
if (initialFit.px > initialFit.side + 1) fail(`map does not fit viewport on load: ${initialFit.px} px sector in ${initialFit.side} px`)

// the interactive svg draws no scale bar; the live overlay shows one instead
if ((await page.locator('svg text').allTextContents()).some((t) => /^[\d.]+ ?(m|km)$/.test(t.trim())))
  fail('interactive svg still draws a scale bar')
{
  const bar = page.locator('.scale-bar')
  if (!(await bar.isVisible())) fail('scale overlay not visible')
  const text0 = (await bar.innerText()).trim()
  if (!/^\d+ (m|km)$/.test(text0)) fail(`scale overlay text "${text0}" is not "<n> m|km"`)
  const w0 = (await bar.locator('span').boundingBox()).width
  await page.getByRole('button', { name: 'Zoom in' }).click()
  await page.waitForTimeout(400)
  const text1 = (await bar.innerText()).trim()
  const w1 = (await bar.locator('span').boundingBox()).width
  if (text1 === text0 && Math.abs(w1 - w0) < 1) fail(`scale overlay did not change after Zoom in: "${text0}" ${w0}px`)
  await page.getByRole('button', { name: 'Zoom out' }).click()
  await page.waitForTimeout(400)
}

await toDetail(page)
const buildings = await countAttr(page, 'svg [data-buildings]')
if (buildings < 50) fail(`expected a dense map, got ${buildings} buildings`)

if ((await page.locator('svg path[data-lots]').count()) < 1) fail('expected lot paths')
if ((await page.locator('svg path[data-details]').count()) < 1) fail('expected a building details path')

// POIs are off by default until the POI rework (ROADMAP); the toggle check below turns them on
const pois = await page.locator('svg circle[data-id^="P"]').count()
if (pois !== 0) fail(`POIs rendered by default: ${pois}`)

// cursor-anchored zoom: the world point under the cursor must stay fixed on
// screen — read the map-viewport's translate/scale transform straight from
// the DOM before and after a wheel tick and check it against the formula
// (newX = c.x - (c.x - oldX) * newZoom/oldZoom, same for y) rather than
// relying on hit-testing a specific element.
const ctmOf = () => {
  // the svg's screen matrix (container-relative): valid mid-gesture (CSS transform) and settled (viewBox baked)
  const svg = document.querySelector('.map-viewport svg')
  const r = svg.closest('.map').getBoundingClientRect()
  const m = svg.getScreenCTM()
  return { x: m.e - r.left, y: m.f - r.top, zoom: m.a }
}
const readTransform = () => page.evaluate(ctmOf)
// world metres -> client px via the svg's screen matrix (the svg element is 2x the viewport, so its bounding box says nothing)
const screenOf = (x, y) => page.evaluate(([x, y]) => { const m = document.querySelector('.map-viewport svg').getScreenCTM(); const q = new DOMPoint(x, y).matrixTransform(m); return { x: q.x, y: q.y } }, [x, y])
const mapContainerBox = await page.locator('.map-viewport').locator('xpath=..').boundingBox()
const zx = mapContainerBox.x + 200
const zy = mapContainerBox.y + 150
await page.mouse.move(zx, zy)
const beforeZoom = await readTransform()
await page.mouse.wheel(0, -240)
await page.waitForTimeout(50)
const afterZoom = await readTransform()
if (afterZoom.zoom === beforeZoom.zoom) fail('wheel over the map did not change zoom')
// trackpad pinch arrives as ctrl+wheel: it zooms the map, never the page (user 2026-12-08: a Mac pinch zoomed the whole site)
await page.keyboard.down('Control'); await page.mouse.wheel(0, -40); await page.keyboard.up('Control')
await page.waitForTimeout(50)
const afterPinch = await readTransform()
if (afterPinch.zoom <= afterZoom.zoom) fail('ctrl+wheel (pinch) did not zoom the map')
if ((await page.evaluate(() => window.visualViewport?.scale ?? 1)) !== 1) fail('ctrl+wheel (pinch) zoomed the page')
// a mouse pans with the right button only (user 2026-12-08); the left button picks (read once the zoom has baked: the bake moves the CTM)
await page.waitForTimeout(400)
const t0 = await readTransform()
await page.mouse.down(); await page.mouse.move(zx + 50, zy + 30, { steps: 6 }); await page.mouse.up()
await page.waitForTimeout(300)
const t1 = await readTransform()
if (t1.x !== t0.x || t1.y !== t0.y) fail('a left-button drag panned the map')
await page.keyboard.press('Escape')
await page.mouse.move(zx, zy); await page.mouse.down({ button: 'right' }); await page.mouse.move(zx + 50, zy + 30, { steps: 6 }); await page.mouse.up({ button: 'right' })
await page.waitForTimeout(300)
const t2 = await readTransform()
if (Math.abs(t2.x - t1.x - 50) > 1 || Math.abs(t2.y - t1.y - 30) > 1) fail(`a right-button drag did not pan the map: ${JSON.stringify([t1, t2])}`)
const cx = zx - mapContainerBox.x
const cy = zy - mapContainerBox.y
const ratio = afterZoom.zoom / beforeZoom.zoom
const expectedX = cx - (cx - beforeZoom.x) * ratio
const expectedY = cy - (cy - beforeZoom.y) * ratio
if (Math.abs(afterZoom.x - expectedX) > 1 || Math.abs(afterZoom.y - expectedY) > 1)
  fail(
    `wheel zoom is not cursor-anchored: got (${afterZoom.x}, ${afterZoom.y}), ` +
      `expected (${expectedX}, ${expectedY})`,
  )
// baked zoom: once the gesture settles the zoom lives in the viewBox, the element stays 2x screen-sized
await page.waitForTimeout(400)
{
  const vp = await page.locator('.map-viewport').boundingBox()
  if (Math.abs(vp.width - 2 * mapContainerBox.width) > 2 || Math.abs(vp.height - 2 * mapContainerBox.height) > 2) fail(`viewport grew with zoom: ${JSON.stringify(vp)} vs ${JSON.stringify(mapContainerBox)}`)
  const settled = await readTransform()
  if (Math.abs(settled.zoom / afterPinch.zoom - 1) > 0.001) fail(`bake changed the rendered zoom: ${afterPinch.zoom} -> ${settled.zoom}`) // the pinch is the last zoom
}
// reset pan/zoom (and drop to a 2 km sector: every check below is size-agnostic) for the rest of the checks below (which assume load defaults)
await page.goto(`${BASE}/?seed=42&tags=coastal,small&pack=generic&theme=neon`)
await page.waitForSelector('svg')
await page.waitForSelector('svg [data-buildings]', { state: 'attached' }).catch(() => fail('lod: desktop 2 km map has no buildings at zoom 1'))

// Show POIs toggle (off by default): instant display filter, no reroll/regeneration — url
// stays put and no 'Generating…' busy flip, just the markers appearing
const urlBeforePoiToggle = page.url()
const showPoisToggle = page.getByLabel(/Show POIs/)
await showPoisToggle.click()
if ((await page.locator('svg circle[data-id^="P"]').count()) < 1)
  fail('checking Show POIs did not show poi markers')
if (page.url() !== urlBeforePoiToggle) fail('toggling Show POIs changed the url')
if (await page.getByText('Generating…').isVisible().catch(() => false))
  fail('toggling Show POIs triggered a regenerate busy state')
await showPoisToggle.click()
if ((await page.locator('svg circle[data-id^="P"]').count()) !== 0)
  fail('unchecking Show POIs did not hide poi markers')

// tag chips reflect the URL on load
if (!(await page.getByRole('button', { name: 'Coastal', pressed: true }).isVisible()))
  fail('coastal chip not pressed from URL tags')
if (!(await page.getByRole('button', { name: 'Small', pressed: true }).isVisible()))
  fail('small chip not pressed from URL tags')

// click a chip in another group → stages the tag (pressed) but does NOT
// regenerate: no url change, no map change, until Update
await toDetail(page) // no-op on desktop (desktop has no budget, draws everything); guards a lower budget
const urlBeforeStage = page.url()
const svgBeforeStage = await page.locator('.map-viewport').innerHTML()
await page.getByRole('button', { name: 'Packed' }).click()
if (!(await page.getByRole('button', { name: 'Packed', pressed: true }).isVisible()))
  fail('packed chip not pressed after click')
if (page.url() !== urlBeforeStage) fail('clicking a chip changed the url before update')
if ((await page.locator('.map-viewport').innerHTML()) !== svgBeforeStage)
  fail('clicking a chip regenerated the map before update')

// Update applies the staged tag with the SAME seed: url gains the tag, seed
// unchanged, map changes
const seedBeforeUpdate = new URL(page.url()).searchParams.get('seed')
await page.getByRole('button', { name: 'Update' }).click()
if (!page.url().includes('packed')) fail('update did not apply staged packed tag to url')
if (new URL(page.url()).searchParams.get('seed') !== seedBeforeUpdate)
  fail('update changed the seed in the url')
await waitForSvgChange(svgBeforeStage).catch(() => fail('update did not change map (timed out)'))
const svgAfterUpdate = await page.locator('.map-viewport').innerHTML()

// click the now-active chip again → stages removal (unpressed), again no
// regen/url change until the next Update
await page.getByRole('button', { name: 'Packed' }).click()
if (!(await page.getByRole('button', { name: 'Packed', pressed: false }).isVisible()))
  fail('packed chip still pressed after deselect')
if (!page.url().includes('packed')) fail('deselecting a chip changed the url before update')
if ((await page.locator('.map-viewport').innerHTML()) !== svgAfterUpdate)
  fail('deselecting a chip regenerated the map before update')

// Update applies the staged removal: url loses it, map changes again
await page.getByRole('button', { name: 'Update' }).click()
if (page.url().includes('packed')) fail('update did not apply staged tag removal to url')
await waitForSvgChange(svgAfterUpdate).catch(() => fail('update did not change map (timed out)'))

// Reroll: new random seed AND every tag group freshly re-rolled from it
// (materializeTags from an empty set — the same full surprise-me roll a
// bare URL gets). Staged chips are NOT kept — the pressed set after Reroll
// must equal exactly whatever the fresh roll put in the url, nothing staged
// beforehand survives on its own.
const svgBeforeReroll = await page.locator('.map-viewport').innerHTML()
const seedBeforeReroll = new URL(page.url()).searchParams.get('seed')
await page.getByRole('button', { name: 'Packed' }).click() // stage packed (must NOT survive the reroll)
await page.getByRole('button', { name: 'Reroll' }).click()
const urlAfterReroll = new URL(page.url())
if (urlAfterReroll.searchParams.get('seed') === seedBeforeReroll)
  fail('reroll did not change the seed in the url')
const rerolledTags = (urlAfterReroll.searchParams.get('tags') ?? '').split(',').filter(Boolean)
if (rerolledTags.length === 0) fail('reroll produced no tags in the url')
for (const tag of ALL_TAGS) {
  const pressed =
    (await page.getByRole('button', { name: TAG_LABEL(tag) }).getAttribute('aria-pressed')) === 'true'
  if (pressed !== rerolledTags.includes(tag))
    fail(`reroll: chip "${tag}" pressed=${pressed} but url tags includes=${rerolledTags.includes(tag)}`)
}
await waitForSvgChange(svgBeforeReroll).catch(() => fail('reroll did not change the map (timed out)'))

// Dice: new random seed, tag set in the url untouched
const urlBeforeDice = new URL(page.url())
const svgBeforeDice = await page.locator('.map-viewport').innerHTML()
await page.getByRole('button', { name: 'New random seed, keep tags' }).click()
const urlAfterDice = new URL(page.url())
if (urlAfterDice.searchParams.get('seed') === urlBeforeDice.searchParams.get('seed'))
  fail('dice did not change the seed in the url')
if (urlAfterDice.searchParams.get('tags') !== urlBeforeDice.searchParams.get('tags'))
  fail('dice changed the tag set in the url')
await waitForSvgChange(svgBeforeDice).catch(() => fail('dice did not change the map (timed out)'))

// pan/zoom survives repeated dense drags (regression: ref race unmounted the app)
await page.locator('svg').first().waitFor({ state: 'visible' }) // a dice reroll can leave the svg briefly hidden (flaked 2 of 5 runs)
const map = await page.locator('svg').first().boundingBox()
const mx = map.x + map.width / 2
const my = map.y + map.height / 2

// semantic zoom: zooming in re-renders labels smaller → more of them fit
const labelsAtBase = await page.locator('svg text').count()
await page.mouse.move(mx, my)
for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -240) // deep zoom-in
const labelsZoomed = await page.locator('svg text').count()
if (labelsZoomed < labelsAtBase) fail(`zoom lost labels: ${labelsAtBase} -> ${labelsZoomed}`)
for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 240) // back out
await page.waitForTimeout(400) // settle
// at zoom 1 the window is the whole map, so a drag must not re-render the svg string
const svgNode = await page.locator('.map-layer svg').first().elementHandle()
await page.mouse.move(mx, my)
await page.mouse.down({ button: 'right' })
await page.mouse.move(mx + 60, my + 30, { steps: 30 })
await page.mouse.move(mx, my, { steps: 30 })
await page.mouse.up({ button: 'right' })
if (!(await svgNode.evaluate((el) => el.isConnected))) fail('drag: the svg node was replaced during a drag (innerHTML rewritten on re-render)')
await page.waitForTimeout(400)
if (!(await svgNode.evaluate((el) => el.isConnected))) fail('drag: the svg node was replaced after the drag settled')

await page.mouse.wheel(0, -240)
for (let round = 0; round < 8; round++) {
  await page.mouse.move(mx, my)
  await page.mouse.down({ button: 'right' })
  await page.mouse.move(mx + 80, my + 40, { steps: 12 })
  await page.mouse.up({ button: 'right' })
  await page.mouse.down({ button: 'right' })
  await page.mouse.move(mx, my, { steps: 12 })
  await page.mouse.up({ button: 'right' })
}
if ((await page.locator('.map-viewport').count()) !== 1) fail('map vanished after pan/zoom drags')
if ((await page.locator('#root').textContent()).includes('hit an error')) fail('error boundary tripped during pan')

// theme switch: assert each theme renders its distinct bg color, then screenshot
const THEME_BG = { print: '#ffffff', blueprint: '#0b2e59', neon: '#0a0c12', synthwave: '#14091f', 'tokyo-night': '#1a1b26' }
for (const [theme, bgHex] of Object.entries(THEME_BG)) {
  await page.getByLabel(/Theme/).selectOption(theme)
  const svg = await page.locator('.map-viewport').innerHTML()
  if (!svg.includes(bgHex)) fail(`theme ${theme}: bg color ${bgHex} not found in rendered svg`)
  await page.screenshot({ path: `${OUT}/${theme}.png`, fullPage: true })
}

// png export resolution knob: select exists, defaults to 2x, and can be changed
const pngScaleSelect = page.getByLabel(/PNG resolution/)
if ((await pngScaleSelect.inputValue()) !== '2') fail('png scale select did not default to 2x')
if (!(await pngScaleSelect.locator('option').allTextContents()).every((t, i) => t === `${[1, 2, 4][i]}×`))
  fail('png scale select is missing the 1x/2x/4x options')
await pngScaleSelect.selectOption('4')
if ((await pngScaleSelect.inputValue()) !== '4') fail('png scale select did not change to 4x')

// exports: each button fires a real download with the expected filename
for (const [label, ext] of [
  ['Export SVG', 'svg'],
  ['Export PNG', 'png'],
  ['Export PDF', 'pdf'],
]) {
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: label }).click(),
  ])
  const filename = dl.suggestedFilename()
  if (!filename.startsWith('sprawlforge-sector-')) fail(`${label} filename ${filename} missing prefix`)
  await dl.saveAs(`${OUT}/export.${ext}`)
  if (ext === 'svg' && !/>(\d+ m|\d+ km)</.test(readFileSync(`${OUT}/export.svg`, 'utf8'))) fail('exported svg lost its drawn scale bar')
}

// piers chip gates on wet terrain: disabled + auto-unstaged when explicitly
// dry (inland, no river, no lakes), re-enabled by any water modifier or
// landform other than inland
await page.goto(`${BASE}/?seed=42&tags=coastal,small`)
await page.waitForSelector('svg')
const piersChip = page.getByRole('button', { name: 'Piers' })
await piersChip.click() // stage piers under coastal
if ((await piersChip.getAttribute('aria-pressed')) !== 'true')
  fail('piers chip did not stage under coastal')

await page.getByRole('button', { name: 'Inland' }).click() // dry terrain staged
if (!(await piersChip.isDisabled())) fail('piers chip not disabled when inland staged')
if ((await piersChip.getAttribute('aria-pressed')) !== 'false')
  fail('staging inland did not auto-unstage piers')

await page.getByRole('button', { name: 'Coastal' }).click() // back to wet terrain
if (await piersChip.isDisabled()) fail('piers chip stayed disabled after staging a wet terrain')

await page.getByRole('button', { name: 'Inland' }).click() // dry again
if (!(await piersChip.isDisabled())) fail('piers chip not disabled when inland re-staged')
await page.getByRole('button', { name: 'Lakes' }).click() // inland + lakes: no longer dry
if (await piersChip.isDisabled()) fail('piers chip stayed disabled for inland+lakes')

// reroll busy feedback: catching the transient overlay reliably in headless
// CI is racy, so this only checks the observable end state — the map
// actually changed and the overlay is gone once it settles.
const svgBeforeBusyReroll = await page.locator('.map-viewport').innerHTML()
await page.getByRole('button', { name: 'Reroll' }).click()
await waitForSvgChange(svgBeforeBusyReroll).catch(() => fail('reroll did not change the map (timed out)'))
if (await page.getByText('Generating…').isVisible().catch(() => false))
  fail('busy overlay still visible after reroll settled')

// terrain sweep: the 3 landforms alone, plus composable combos —
// every entry renders buildings, wet entries show water, river combos
// have bridges (composable terrain: landform + independent water toggles).
// islands is a water modifier now (islets inside water), not a landform —
// `coastal,islands` replaces the old standalone `island` entry.
const TERRAIN_SWEEP = [
  { tags: 'inland', shot: 'inland', wet: false, bridge: false },
  { tags: 'coastal', shot: 'coastal', wet: true, bridge: false },
  { tags: 'bay', shot: 'bay', wet: true, bridge: false },
  { tags: 'coastal,islands', shot: 'coastal-islands', wet: true, bridge: false },
  // seed 42 coastal only ever had artefact street decks (no arterials, so no real bridge); seed 20 has a real arterial span
  { tags: 'coastal,river', shot: 'coastal-river', wet: true, bridge: true, seed: 20 },
  { tags: 'inland,lakes', shot: 'inland-lakes', wet: true, bridge: false },
  // honest bridge geometry (no sideways "pull onto network" hack — see
  // bridges.ts) means not every river/coast crossing is bridgeable; seed 42
  // happens to have no genuinely two-bank-landable crossing on this bay
  // shape, so this entry pins a seed known to produce one instead
  { tags: 'bay,river', shot: 'bay-river', wet: true, bridge: true, seed: 12 },
]
for (const { tags, shot, wet, bridge, seed = 42 } of TERRAIN_SWEEP) {
  await page.goto(`${BASE}/?seed=${seed}&tags=${tags},small`)
  await page.waitForSelector('svg')
  await page.screenshot({ path: `${OUT}/terrain-${shot}.png` })

  await toDetail(page)
  const bld = await countAttr(page, 'svg [data-buildings]')
  if (bld < 1) fail(`terrain ${tags}: no buildings rendered`)

  if (wet) {
    const water = await page.locator('svg [data-water]').count()
    if (water < 1) fail(`terrain ${tags}: no water rendered`)
    // presence alone isn't enough (rec 4) — [data-water] is a <use> onto
    // #water-shape; a real multi-ring water body serializes to a long path,
    // an empty/degenerate one wouldn't
    const waterD = await page.locator('svg #water-shape').first().getAttribute('d')
    if (!waterD || waterD.length <= 100)
      fail(`terrain ${tags}: water-shape path looks empty (${waterD?.length ?? 0} chars)`)
  }

  if (bridge) {
    const bridges = await page.locator('svg [data-bridge]').count()
    if (bridges < 1) fail(`terrain ${tags}: no bridge rendered`)
  }
}

// water rebuild (v19): one scene per water kind. Windows found with temp/wprobe.mts (hydrography only, 2 km window); the screenshots are the check, the asserts name what each window must show.
const WATER_SCENES = [
  // seed 13 medium: a wide estuary into the sea, banks a mix of beach, riprap, quay and marsh (built coast, task 22b: seed 4 small lost its estuary)
  { shot: 'water-estuary', q: 'seed=13&tags=coastal,river,medium', kinds: ['sea', 'estuary'], shores: ['marsh'] },
  // seed 23 (inland): a meandering trunk with two confluences of river reaches wider than 8 m (temp/wprobe2.mts)
  { shot: 'water-confluence', q: 'seed=23&tags=inland,river,small', kinds: ['river'], shores: ['marsh'] },
  // seed 2 (inland): lake L1493 on a river (a wide reach in or out) and two confluences
  { shot: 'water-lake-on-river', q: 'seed=2&tags=inland,river,lakes,small', kinds: ['lake', 'river'], shores: ['marsh'] },
  // seed 4 (coastal, river): built waterfront with the Neon Basin dock cut into it (built coast, task 22b: seed 16 has no basin left)
  { shot: 'water-docks', q: 'seed=4&tags=coastal,river,small', kinds: ['sea', 'basin'], shores: ['basin'] },
  // seed 12 (bay): natural coast, about 1 km of beach and 1 km of cliff round the cove
  { shot: 'water-natural-coast', q: 'seed=12&tags=bay,small', kinds: ['sea'], shores: ['beach', 'cliff'] },
]
for (const { shot, q, kinds, shores } of WATER_SCENES) {
  await page.goto(`${BASE}/?${q}`)
  await page.waitForSelector('svg')
  await page.waitForTimeout(600)
  await page.screenshot({ path: `${OUT}/${shot}.png` })
  for (const k of kinds)
    if ((await page.locator(`svg [data-water-kind="${k}"]`).count()) < 1) fail(`${shot}: no ${k} body rendered`)
  for (const s of shores)
    if ((await page.locator(`svg [data-shore="${s}"]`).count()) < 1) fail(`${shot}: no ${s} shore rendered`)
}

// overscan: edge roads, lots and buildings reach 200 m past the window; the
// frame clip keeps a zoomed-out view from showing them outside the map
if ((await page.locator('.map-viewport svg > g[clip-path="url(#frame-clip)"]').count()) < 1)
  fail('frame clip: map content is not wrapped in the frame clip')

// link preview: chat apps read the Open Graph tags; the card image ships with the build
const ogImage = await page.locator('meta[property="og:image"]').getAttribute('content')
if (!ogImage?.endsWith('/icons/og.png')) fail(`link preview: og:image is ${ogImage}`)
const ogRes = await page.request.get(`${BASE}/icons/og.png`)
if (!ogRes.ok() || !(ogRes.headers()['content-type'] ?? '').includes('png')) fail(`link preview: icons/og.png not served (${ogRes.status()})`)

// street-style tags: planned vs sprawl must both render dense fabric and differ
// 4 km kept: ramps >= 1 and crossroads >= 20 need the larger area (fail at 2 km)
await page.goto(`${BASE}/?seed=42&tags=coastal,planned`)
await page.waitForSelector('svg')
await page.screenshot({ path: `${OUT}/streets-planned.png` })
await toDetail(page)
const svgPlanned = await page.locator('.map-viewport').innerHTML()
if ((await countAttr(page, 'svg [data-buildings]')) < 50)
  fail('planned: too few buildings')
if (!(await page.getByRole('button', { name: 'Planned', pressed: true }).isVisible()))
  fail('planned chip not pressed from URL tags')
if ((await countAttr(page, 'svg [data-ramps]')) < 1) fail('planned: no ramps')
if ((await countAttr(page, 'svg [data-junctions]')) < 20) fail('planned: too few crossroads')

await page.goto(`${BASE}/?seed=42&tags=coastal,sprawl,small`)
await page.waitForSelector('svg')
await page.screenshot({ path: `${OUT}/streets-sprawl.png` })
await toDetail(page)
if ((await countAttr(page, 'svg [data-buildings]')) < 50)
  fail('sprawl: too few buildings')
if ((await page.locator('.map-viewport').innerHTML()) === svgPlanned)
  fail('planned and sprawl render identically')

// cyberpunk landmarks: corp-run inland has arcologies, fringe bay has megablocks
await page.goto(`${BASE}/?seed=42&tags=inland,corp-run,arcology`)
await page.waitForSelector('svg')
await page.screenshot({ path: `${OUT}/landmarks-arcology.png` })
if ((await page.locator('svg [data-arcology]').count()) < 1) fail('corp-run: no arcology rendered')
if ((await page.locator('svg [data-design]').count()) < 1) fail('corp-run: no arcology design attribute')
if (!(await page.getByRole('button', { name: 'Arcology', pressed: true }).isVisible()))
  fail('arcology chip not pressed from URL tags')
const arcSig = (await page.locator('svg [data-arcology]').evaluateAll((els) => els.map((e) => `${e.dataset.design}/${e.dataset.access ?? ''}`))).sort().join()

// parkground tag: forces park arcology grounds on any seed
await page.goto(`${BASE}/?seed=42&tags=inland,corp-run,arcology,parkground`)
await page.waitForSelector('svg')
await page.screenshot({ path: `${OUT}/landmarks-park-ground.png` })
if ((await page.locator('svg [data-arcology][data-ground="park"]').count()) < 1) fail('parkground: no park-ground arcology rendered')
if (!(await page.getByRole('button', { name: 'Park ground', pressed: true }).isVisible()))
  fail('park ground chip not pressed from URL tags')

await page.goto(`${BASE}/?seed=7&tags=bay,fringe,megablock`)
await page.waitForSelector('svg')
await page.screenshot({ path: `${OUT}/landmarks-megablock.png` })
if ((await page.locator('svg [data-megablock]').count()) < 1) fail('fringe: no megablock rendered')
if (!(await page.getByRole('button', { name: 'Megablock', pressed: true }).isVisible()))
  fail('megablock chip not pressed from URL tags')
// the two landmark shots must differ in arcology design/access (megablock map has none, so any arcology there would also differ)
const megSig = (await page.locator('svg [data-arcology]').evaluateAll((els) => els.map((e) => `${e.dataset.design}/${e.dataset.access ?? ''}`))).sort().join()
if (arcSig === megSig) fail('landmark shots do not differ in arcology design/access')

// cyberpunk part 2: highway frontage strips and walled corporate compounds
await page.goto(`${BASE}/?seed=42&tags=coastal,river`)
await page.waitForSelector('svg')
await page.screenshot({ path: `${OUT}/frontage.png` })
if ((await page.locator('svg [data-frontage]').count()) < 1) fail('coastal,river: no frontage strip rendered')

await page.goto(`${BASE}/?seed=42&tags=inland,corp-run`)
await page.waitForSelector('svg')
await page.screenshot({ path: `${OUT}/compound.png` })
if ((await page.locator('svg [data-compound]').count()) < 1) fail('corp-run: no compound rendered')

// building fabrics (spec 2026-10-15): wheel-zoom to ~sizeM visible at a map point (all maps here are 4000 m), assert lots and buildings render
// non-transparent pixels of the raster detail layer, sampled every 16th pixel (0 when empty or unsized)
const rasterPixels = (pg) =>
  pg.evaluate(() => {
    const c = document.querySelector('canvas.map-detail')
    if (!c || !c.width || !c.height) return 0
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
    let n = 0
    for (let i = 3; i < d.length; i += 64) if (d[i]) n++
    return n
  })
// a 4 km map generates in ~17 s here: back-to-back scenes on the same url reuse the loaded page
// (popover closed, wheeled back out to the fit zoom) instead of reloading; a reload when that fails
let fit = null, opened = null // opened: [the url asked for, the url the app rewrote it to]; fit: the view right after load
async function openMap(url) {
  if (fit && opened && opened[0] === url && opened[1] === page.url()) {
    await page.keyboard.press('Escape')
    const c = await page.locator('.map-viewport').locator('xpath=..').boundingBox()
    await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2)
    for (let i = 0; i < 80 && (await readTransform()).zoom > fit.zoom * 1.001; i++) { await page.mouse.wheel(0, 240); await page.waitForTimeout(20) }
    const t = await readTransform() // zoomed out, but the scene's drags left a pan: drag it back
    if (Math.abs(t.x - fit.x) > 0.5 || Math.abs(t.y - fit.y) > 0.5) {
      await page.mouse.down({ button: 'right' }); await page.mouse.move(c.x + c.width / 2 + fit.x - t.x, c.y + c.height / 2 + fit.y - t.y, { steps: 8 }); await page.mouse.up({ button: 'right' })
      await page.waitForTimeout(400)
    }
    const u = await readTransform()
    if (Math.abs(u.zoom / fit.zoom - 1) < 0.001 && Math.abs(u.x - fit.x) <= 1 && Math.abs(u.y - fit.y) <= 1) { await page.waitForTimeout(700); return } // past the double-tap window
  }
  await page.goto(`${BASE}/?${url}`)
  await page.waitForSelector('svg [data-streets]', { state: 'attached' })
  await page.waitForTimeout(1500) // the worker result lands and the view settles
  fit = await readTransform()
  opened = [url, page.url()]
}
async function zoomShot(url, x, y, sizeM, name) {
  await openMap(url)
  await page.getByLabel('Show POIs').uncheck()
  const at0 = await screenOf(x, y)
  await page.mouse.move(at0.x, at0.y)
  const z = (await readTransform()).zoom
  for (let i = 0; i < 60 && (await readTransform()).zoom / z < 4000 / sizeM; i++) { await page.mouse.wheel(0, -240); await page.waitForTimeout(30) }
  await page.waitForSelector('svg [data-buildings]', { state: 'attached', timeout: 5000 }).catch(() => fail(`buildings-${name}: no detail at ${sizeM} m (over the detail budget?)`))
  await page.waitForTimeout(600)
  const view = await page.locator('.map-viewport').locator('xpath=..').boundingBox() // drag the point (still under the cursor) to the view centre
  await page.mouse.down({ button: 'right' }); await page.mouse.move(view.x + view.width / 2, view.y + view.height / 2, { steps: 8 }); await page.mouse.up({ button: 'right' })
  await page.waitForTimeout(600)
  // these exists-asserts cannot fail (the paths always exist, whatever the view shows); the screenshots are the check
  if ((await page.locator('svg [data-lots]').count()) < 1) fail(`buildings-${name}: no lots rendered`)
  if ((await page.locator('svg [data-buildings]').count()) < 1) fail(`buildings-${name}: no buildings rendered`)
  await page.screenshot({ path: `${OUT}/buildings-${name}.png` })
}
const S42Q = 'seed=42&tags=coastal,medium,dense,fringe,lively,mixed,river,arcology&pack=generic&theme=print'
const S42U = 'seed=42&tags=coastal,medium,dense,fringe,lively,mixed,river&pack=generic&theme=print' // the user's URL: no arcology tag
// M9: desktop budget is 40000: the 4 km map (about 34k subpaths) is drawn as vector in full at zoom 1, no raster layer (the iOS budget is pinned in the mobile scene)
// water rebuild (v19): was S42Q (40642 subpaths), then S42U; the built coast (task 22b) took S42U to 43847, over the 40000 budget; seed 42 coastal without the river holds 37078
await page.goto(`${BASE}/?seed=42&tags=coastal,medium,dense,fringe,lively,mixed&pack=generic&theme=print`)
await page.waitForSelector('svg [data-buildings]', { state: 'attached' }).catch(() => fail('lod: desktop 4 km map has no buildings at zoom 1'))
await page.waitForTimeout(1500)
if ((await rasterPixels(page)) !== 0) fail('lod: desktop 4 km map drew a raster layer at zoom 1')
{
  const len = await page.locator('.map-viewport').evaluate((e) => e.innerHTML.length)
  if (len <= 2000000) fail(`lod: desktop zoom-1 svg is ${len} chars, expected > 2000000`)
}
await zoomShot(S42Q, 957.3, 442.2, 300, 'perimeter') // S42 B2106 (water rebuild (v19): was B0701 at 2031, 1379; the window moved with the water, every id changed)
await zoomShot(S42Q, 3779.8, 1378, 300, 'terrace') // S42 B4601 (water rebuild (v19): was B3601 at 1613, 2613)
await zoomShot(S42U, 1014, 242.3, 300, 'zeilen') // S42U B1107 (water rebuild (v19): was B4107 at 2375, 2899; variant lpair: a pair of L slabs, shape A25; overscan re-roll (v18): was S42Q B4107 at 1420, 3131; S42Q has no A25 left, the only lpair on seed 42 is on the user's URL; the other S42 variants are plain, staggered, angled, across, parkTower)
await zoomShot(S42Q, 452.7, 2187.8, 300, 'podium') // S42 B7404 (water rebuild (v19): was B6619 at 318, 3850; block-form podium, full form: one lot, one A19 slab with an organic 25-vertex edge and 2 towers, fills 69 % of the block; overscan re-roll (v18): was B5013 at 775, 3442 with a 14-vertex edge, 89 %)
await zoomShot(S42Q, 1422.4, 1296.8, 300, 'bigbox') // S42 B4004 (water rebuild (v19): was B1203 at 423, 2019; a bigbox block with a hall A2 and a front lot; overscan re-roll (v18): was B4308 at 2098, 3433; probe: tools/uicheck/probe.mts)
// click-to-inspect: the view is on S42 B4004 — click its factory hall (BLD3740, an A1 at 1427.9,1297.4 m; water rebuild (v19): was BLD2786, an A2 at 432.5,2012.3 m; overscan re-roll (v18): was S42 B4308's BLD2832 at 2069.4,3459.0 m)
{
  const at = await page.evaluate(() => { const svg = document.querySelector('.map-viewport svg'); const q = new DOMPoint(1427.9, 1297.4).matrixTransform(svg.getScreenCTM()); return { x: q.x, y: q.y } })
  await page.mouse.click(at.x, at.y)
  await page.waitForSelector('[data-popover]', { timeout: 3000 }).catch(() => fail('click-building: no popover'))
  const txt = (await page.locator('[data-popover]').innerText().then((s) => s.replace(/^×\n/, '')).catch(() => '')) || ''
  if (!/(A|B|E)\d+/.test(txt) || !txt.includes('bigbox') || !/factory hall|warehouse|logistics depot|superstore|wholesale market|data centre|mall|multiplex|arena hall/i.test(txt.split('\n')[0])) fail(`click-building: popover text ${JSON.stringify(txt)}`)
  if (!txt.split('\n').some((l) => /^B\d+ · BLD\d+/.test(l))) fail(`click-building: no id line in ${JSON.stringify(txt)}`)
  await page.screenshot({ path: `${OUT}/click-building.png` })
  await page.keyboard.press('Escape')
  if ((await page.locator('[data-popover]').count()) !== 0) fail('click-building: Escape did not close the popover')
  await page.waitForTimeout(600) // past the double-tap window, or the second click zooms instead of picking
  await page.mouse.click(at.x, at.y); await page.waitForSelector('[data-popover]', { timeout: 3000 })
  await page.mouse.move(at.x, at.y); await page.mouse.down({ button: 'right' }); await page.mouse.move(at.x + 60, at.y, { steps: 6 }); await page.mouse.up({ button: 'right' })
  if ((await page.locator('[data-popover]').count()) !== 0) fail('click-building: dragging the map did not close the popover')
}
await zoomShot(S42Q, 1546.3, 1251.3, 300, 'supermarket') // S42 LMK14 B2718 (water rebuild (v19): was LMK7 B0722 at 2041, 1599; supermarket landmark, hall + lot, block keeps its fabric; overscan re-roll (v18): was LMK4 B0233 at 1019, 1514)
await zoomShot(S42Q, 2752.3, 1774.2, 300, 'clinic') // S42 LMK3 B6004 (water rebuild (v19): was B5709 at 2366, 3446; clinic landmark with its drop-off loop, v16; overscan re-roll (v18): was B1905 at 3198, 2254)
await zoomShot(S42Q, 1823, 2176, 800, 'arcology-park') // S42 ARC1 (water rebuild (v19): was at 2077, 2671; park ground, twins, embedded; drawn on S42, no parkground tag needed)
// phase B arcology grounds and a landmark on other seeds (same tags as S42Q): first 4 km seed with the ground (scratch: temp/buildings/scenes-b.mts)
const SQ = (seed) => `seed=${seed}&tags=coastal,medium,dense,fringe,lively,mixed,river,arcology&pack=generic&theme=print`
await zoomShot(SQ(3), 1925, 2167, 600, 'arcology-round') // seed 3 ARC1 (water rebuild (v19): was at 1480, 1614; round ground, satellites, half ring road)
await zoomShot(SQ(2), 2135, 2112, 600, 'arcology-square') // seed 2 ARC1 (water rebuild (v19): was at 2063, 2362; square ground, crescent, ring road)
await zoomShot(SQ(4), 2146, 2095, 800, 'arcology-district') // seed 4 ARC1 (water rebuild (v19): was at 2430, 2449; district ground, ziggurat, claimed blocks; overscan re-roll (v18): was at 1488, 2447; seeds 2 and 3 and S42 kept their ARC1)
await zoomShot(SQ(5), 1768.1, 2721.3, 400, 'landmark') // seed 5 LMK2 B4301 (water rebuild (v19): was B3309 at 612, 1375; cemetery with drawn details; overscan re-roll (v18): was B1810 at 1020, 1698; generator-bugs re-roll: was B2501 at 888, 1922)
if ((await page.locator('svg [data-details]').count()) < 1) fail('landmark: no details rendered')
// click-landmark: seed 5 LMK2 is a cemetery, the click is its centre (1768.1, 2721.3 m; water rebuild (v19): was 611.8, 1374.6; overscan re-roll (v18): was 1020.3, 1697.6)
{
  const at = await page.evaluate(() => { const svg = document.querySelector('.map-viewport svg'); const q = new DOMPoint(1768.1, 2721.3).matrixTransform(svg.getScreenCTM()); return { x: q.x, y: q.y } })
  await page.mouse.click(at.x, at.y)
  await page.waitForSelector('[data-popover]', { timeout: 3000 }).catch(() => fail('click-landmark: no popover'))
  const lines = ((await page.locator('[data-popover]').innerText().then((s) => s.replace(/^×\n/, '')).catch(() => '')) || '').split('\n')
  if (!/^cemetery$/i.test(lines[0]) || !lines[1]?.trim()) fail(`click-landmark: popover lines ${JSON.stringify(lines)}`)
  await page.screenshot({ path: `${OUT}/click-landmark.png` })
  await page.keyboard.press('Escape')
  if ((await page.locator('[data-popover]').count()) !== 0) fail('click-landmark: Escape did not close the popover')
}
await zoomShot(SQ(17), 3122, 2788, 300, 'villas') // seed 17 B5104 (12 villas, the biggest villa block on seeds 1-36; water rebuild (v19): was seed 15 B2903 at 2552, 1388 with 21 villas, which no seed has any more;  overscan re-roll (v18): was B0483 at 1710, 1477 with 10 villas; seeds 1-14 had none that big, none on S42/S2268/S426)
// parking lots (spec 2026-10-16): zoom on a lot, assert the bays render, click it, the popover's first line names it
async function parkShot(url, x, y, bx, by, name, re) {
  await zoomShot(url, x, y, 300, name)
  if ((await page.locator('svg [data-parking-bays]').count()) < 1) fail(`${name}: no parking bays rendered`)
  const at = await page.evaluate(([px, py]) => { const svg = document.querySelector('.map-viewport svg'); const q = new DOMPoint(px, py).matrixTransform(svg.getScreenCTM()); return { x: q.x, y: q.y } }, [bx, by])
  await page.mouse.click(at.x, at.y)
  await page.waitForSelector('[data-popover]', { timeout: 3000 }).catch(() => fail(`${name}: no popover`))
  const txt = (await page.locator('[data-popover]').innerText().then((s) => s.replace(/^×\n/, '')).catch(() => '')) || ''
  if (!re.test(txt.split('\n')[0])) fail(`${name}: popover text ${JSON.stringify(txt)}`)
  await page.screenshot({ path: `${OUT}/${name}-popover.png` })
  await page.keyboard.press('Escape')
}
await parkShot(S42Q, 1422.4, 1296.8, 1474.4, 1284.2, 'parking-bigbox', /^Parking lot · \d+ stalls/) // S42Q B4004 (hall A1, front lot LOT05957, 24 stalls; water rebuild (v19): was B1203's LOT04443 at 430.1, 2040; overscan re-roll (v18): was B4308's LOT04343 at 2038.3, 3419.3)
await parkShot(S42Q, 1632.9, 2485.4, 1652.5, 2504.9, 'parking-courtyard', /^Parking lot · \d+ stalls/) // S42Q B7132 (shophouse courtyard lot LOT03624, 4 stalls, 27 m from the block centre; water rebuild (v19): was B3904's LOT03016 at 401.5, 2705.5; overscan re-roll (v18): was B0408 at 452, 1569)
await parkShot(S42Q, 1904.8, 1746.8, 1893.5, 1752.1, 'parking-driveways', /^Driveway$/) // S42Q B5402 (zeilen block: four lots plus three driveways, LOT00734 at the click point; water rebuild (v19): was B6112's LOT13970 at 3363.6, 3566.9; overscan re-roll (v18): was B3002 at 3735, 3340, a perimeter block, and no S42Q perimeter block has two driveways any more (their only drives are supermarket ones, one each); the app's seed 42 URL has none, this one does)
// parking v2 scenes on the user's URL (S42U, no arcology): zoom, then popShot per click point; popover line checks. Re-derive with tools/uicheck/probe.mts
async function popShot(bx, by, name, re, extra, land = true) { // land: false on a landmark block (its popover names the landmark, no land value)
  const at = await page.evaluate(([px, py]) => { const svg = document.querySelector('.map-viewport svg'); const q = new DOMPoint(px, py).matrixTransform(svg.getScreenCTM()); return { x: q.x, y: q.y } }, [bx, by])
  await page.mouse.click(at.x, at.y)
  await page.waitForSelector('[data-popover]', { timeout: 3000 }).catch(() => fail(`${name}: no popover`))
  const lines = ((await page.locator('[data-popover]').innerText().then((s) => s.replace(/^×\n/, '')).catch(() => '')) || '').split('\n')
  if (!re.test(lines[0])) fail(`${name}: first line ${JSON.stringify(lines[0])}`)
  if (extra && !lines.some((l) => extra.test(l))) fail(`${name}: no line ${extra} in ${JSON.stringify(lines)}`)
  if (land && !lines.some((l) => /^Land value: [0-4] of 4$/.test(l))) fail(`${name}: no land value line in ${JSON.stringify(lines)}`)
  await page.screenshot({ path: `${OUT}/${name}-popover.png` })
  await page.keyboard.press('Escape')
}
await zoomShot(S42Q, 2752.3, 1774.2, 300, 'clinic-dropoff') // S42Q LMK3 B6004: the drop-off drive LOT07952, a U with four path points (LOT07951 is the lot's street drive, outside the ground: its popover says Driveway; water rebuild (v19): was B5709's LOT12313), clicked on its lane inside the ground
await popShot(2756, 1705, 'clinic-dropoff', /^Clinic$/, /LOT07952/, false) // a landmark lot's popover is the landmark's; the lot id line names the drop-off
await zoomShot(S42U, 366.6, 869, 300, 'parking-industrial') // S42U B2302 (bigbox hall A1: employee lot LOT04585 + truck yard LOT04586; water rebuild (v19): was B1208 at 860, 1970)
await popShot(432.9, 842.1, 'parking-industrial-lot', /^Parking lot · \d+ stalls · serves /) // LOT04585
await popShot(312.9, 874.3, 'parking-industrial-yard', /^Truck yard$/) // LOT04586
await zoomShot(S42U, 2069.6, 1079.4, 300, 'parking-zeilen') // S42U B3603 (zeilen estate: five lots beside its A3 slabs, every slab parks on the surface; water rebuild (v19): was B0502 at 465, 1451)
await popShot(2053.2, 1078.4, 'parking-zeilen-lot', /^Parking lot · \d+ stalls/) // LOT05648
await zoomShot(S42U, 1014, 242.3, 300, 'parking-zeilen-underground') // S42U B1107 (zeilen estate with no lots: both A25 slabs park underground; water rebuild (v19): was B4107; the same block as the zeilen scene)
await popShot(984.5, 210.5, 'parking-zeilen-slab', /./, /^Underground parking$/) // BLD8887
await zoomShot(S42U, 3286.5, 1253.8, 500, 'parking-pooled') // S42U B3801 (pooled garage F14 BLD4743 at 3338.4,1143.9; hidden parking in B3802's BLD4786 at 3234.7,1363.7, same district, 220 m away so the window is 500 m; water rebuild (v19): was B0906 at 2165, 1667)
await popShot(3338.4, 1143.9, 'parking-pooled-garage', /^Parking garage · ~\d+ stalls on 4 decks$/)
await popShot(3234.7, 1363.7, 'parking-pooled-hidden', /./, /^Underground parking$/)
await zoomShot(S42Q, 1953.1, 1508.3, 300, 'parking-retail') // S42Q B5202 (bigbox block, retail lot LOT02370 at the arterial; water rebuild (v19): was B1701's LOT08196 at 2580, 2005)
await popShot(1967.5, 1534.6, 'parking-retail-lot', /^Parking lot · \d+ stalls/)
await zoomShot(S42Q, 1550.9, 1989.8, 220, 'park') // S42Q B6406 (park with a pond, 10 plaza lots, trees and a pavilion: shore path round a lobed pond, a star spoke per entrance, clustered trees (check the screenshot); water rebuild (v19): was B2007 at 436, 2377.5)
{ // scoped to B6406 (centre 1550.9, 1989.8; window 80 x 85 m): the subpaths of the merged lot / detail paths that start inside it
  const inBlock = await page.evaluate(() => {
    const sub = (sel) => [...document.querySelectorAll(sel)].flatMap((el) => (el.getAttribute('d') ?? '').split('M').filter(Boolean)).map((r) => r.replace('Z', '').split('L').map((q) => q.split(',').map(Number))).filter((r) => Math.abs(r[0][0] - 1550.9) < 80 && Math.abs(r[0][1] - 1989.8) < 85)
    return { pool: sub('svg path[data-lots="pool"]').length, plaza: sub('svg path[data-lots="plaza"]').length, trees: sub('svg path[data-details]').filter((r) => r.length === 6).length, pavilions: sub('svg path[data-details]').filter((r) => r.length !== 6).length }
  })
  if (inBlock.pool < 1) fail(`park: no pool lot in B6406 (${JSON.stringify(inBlock)})`)
  if (inBlock.plaza < 5) fail(`park: fewer than 5 plaza lots in B6406 (${JSON.stringify(inBlock)})`) // wave D: the shore path plus one star spoke per entrance (5 entrances, model check 6 lots: B2007's: 6 plaza lots in the model)
  if (inBlock.trees < 10) fail(`park: fewer than 10 trees in B6406 (${JSON.stringify(inBlock)})`)
  if (inBlock.pavilions < 1) fail(`park: no pavilion in B6406 (${JSON.stringify(inBlock)})`)
}
// highway strip (spec 2026-12-02 §6): S42Q has no canopy; the mixed runs B1701 and B1303 carry the apron and yards, seed 30 B6308 the canopy
const hwWin = (cx, cy, r) => page.evaluate(([cx, cy, r]) => {
  const rings = (sel) => [...document.querySelectorAll(sel)].flatMap((el) => (el.getAttribute('d') ?? '').split('M').filter(Boolean).map((q) => q.replace('Z', '').split('L').map((v) => v.split(',').map(Number))))
  const near = (rg) => rg.some((v) => Math.abs(v[0] - cx) < r && Math.abs(v[1] - cy) < r)
  const hw = [...document.querySelectorAll('g[data-level] > polyline:first-child')].map((e) => e.getAttribute('points').split(' ').map((v) => v.split(',').map(Number)))
  const dseg = (p, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1))); return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy) }
  const dhw = (p) => Math.min(...hw.flatMap((l) => l.slice(1).map((v, i) => dseg(p, l[i], v))))
  const far = rings('svg path[data-strip]').filter(near).map((rg) => Math.max(...rg.map(dhw)))
  const sides = (rg) => rg.map((v, i) => Math.hypot(v[0] - rg[(i + 1) % rg.length][0], v[1] - rg[(i + 1) % rg.length][1])).sort((a, b) => a - b)
  const canopy = rings('svg path[data-details]').filter((rg) => { if (rg.length !== 4) return false; const s = sides(rg); return Math.abs(s[0] - 8) < 0.5 && Math.abs(s[1] - 8) < 0.5 && Math.abs(s[2] - 12) < 0.5 && Math.abs(s[3] - 12) < 0.5 }).length
  return { far, yard: rings('svg path[data-lots="yard"]').filter(near).length, bays: rings('svg path[data-parking-bays]').filter(near).length, apron: rings('svg path[data-lots="parking"]').filter(near).length, canopy }
}, [cx, cy, r])
await zoomShot(S42Q, 2550, 1370, 300, 'highway-strip') // water rebuild (v19): was 2480, 2010; the strip blocks B3102 (53 m from the highway) and B3109 (88 m) lie at 2582, 1383 and 2513, 1351; overscan re-roll (v18): was 400, 2060 (B0903); S42Q B1701 (mixed, 33 m deep: halls behind stall aprons LOT08196 / LOT08199 and yards) and B1303 (mixed, 44 m deep, 122 m from the highway); the row run B0903 is gone and the drive-in runs B0726 / B0728 have no canopy
{
  const w = await hwWin(2550, 1370, 150)
  if (!w.far.some((f) => f >= 52 + 20)) fail(`highway-strip: no strip block reaches 72 m from the highway (${JSON.stringify(w.far)})`)
  if (w.yard < 1) fail(`highway-strip: no yard lot in the window (${JSON.stringify(w)})`)
  if (w.apron < 1 || w.bays < 1) fail(`highway-strip: no parking apron with stall ticks (${JSON.stringify(w)})`)
}
await zoomShot(SQ(43), 2163.9, 1021.2, 140, 'highway-strip-canopy') // seed 43 B2906 (strip; 12 x 8 m canopy on BLD3824 at 2163.9, 1021.2 m, apron LOT05956; water rebuild (v19): was seed 30 B6308 at 822, 3150, which has no canopy now (scan of seeds 1-43: only 40 and 43 have one); apron with stall ticks; overscan re-roll (v18): was seed 10 B3115 at 972, 2066, which has no canopy now; seeds 1-29 other than 30 have none either, scan: temp/sweep1.ts)
{
  const w = await hwWin(2164, 1021, 60)
  if (w.canopy < 1) fail(`highway-strip-canopy: no 12 x 8 m canopy ring (${JSON.stringify(w)})`)
  if (w.apron < 1 || w.bays < 1) fail(`highway-strip-canopy: no apron with stall ticks (${JSON.stringify(w)})`)
  await popShot(2163.9, 1021.2, 'highway-strip-canopy-hall', /fuel station|drive-through/i)
}
await zoomShot('seed=14&tags=coastal,medium,dense,fringe,lively,mixed,river,arcology&pack=generic&theme=print', 1041.1, 718.4, 300, 'megablock') // seed 14 B1801 (water rebuild (v19): was B1101 at 2730, 415; overscan re-roll (v18): was B1301 at 3003, 409)
await zoomShot('seed=2268324149&tags=coastal,medium,packed,balanced,quiet,planned&pack=generic&theme=print', 618.3, 1437.6, 300, 'compound') // S2268 B3801 (water rebuild (v19): was B5302 at 1931, 1386; overscan re-roll (v18): was B2707 at 2824, 1260)

// water-heavy organic fabric: crooked streets + bridges coexist
await page.goto(`${BASE}/?seed=42&tags=coastal,river,sprawl,small`)
await page.waitForSelector('svg')
await page.screenshot({ path: `${OUT}/streets-sprawl-river.png` })

// arterials: planned grids carry crossroads, the coast scene keeps a bridge (spec 2026-10-12 §7)
await page.goto(`${BASE}/?seed=42&tags=inland,planned,corp-run`)
await page.waitForSelector('svg'); await page.screenshot({ path: `${OUT}/arterials-grid.png` })
if ((await countAttr(page, 'svg [data-junctions]')) < 20) fail('arterials-grid: too few crossroads')
if ((await countAttr(page, 'svg [data-ramps]')) < 6) fail('arterials-grid: fewer than 6 ramps (spec 2026-10-12 §7 phase 3)')
// half interchange (spec §6): seed 42's planned grid has one on the arterial B004 that meets the highway at map metres x 1576, y 297 (ramps R013/R014 lie south-west of it); wheel-zoom there to ~900 m visible (the top map edge clamps the view)
await page.getByLabel('Show POIs').uncheck()
const atH = await screenOf(1576, 297)
await page.mouse.move(atH.x, atH.y)
const zh = (await readTransform()).zoom
for (let i = 0; i < 40 && (await readTransform()).zoom / zh < 4000 / 900; i++) { await page.mouse.wheel(0, -240); await page.waitForTimeout(30) }
await page.waitForTimeout(600)
await page.screenshot({ path: `${OUT}/half-interchange.png` })
await page.goto(`${BASE}/?seed=42&tags=coastal,river,arcology`)
await page.waitForSelector('svg'); await page.screenshot({ path: `${OUT}/arterials-coast.png` })
if ((await page.locator('svg [data-bridge]').count()) < 1) fail('arterials-coast: no bridge rendered')

// streets cleanup (spec 2026-10-13): highway landing east of the river bridge, zoomed (map metres x 1850-2450, y 1900-2350)
await page.goto(`${BASE}/?seed=42&tags=coastal,medium,dense,fringe,lively,mixed,river,arcology&pack=generic&theme=print`)
await page.waitForSelector('svg')
await page.getByLabel('Show POIs').uncheck()
// wheel-zoom (semantic zoom: labels re-render smaller) at the map point x 2150, y 2125 until ~600 m of the 4000 m map are visible
const at1 = await screenOf(2150, 2125)
await page.mouse.move(at1.x, at1.y)
const z0 = (await readTransform()).zoom
for (let i = 0; i < 40 && (await readTransform()).zoom / z0 < 4000 / 600; i++) { await page.mouse.wheel(0, -240); await page.waitForTimeout(30) }
await page.waitForTimeout(600) // gesture settles, labels re-render
await page.screenshot({ path: `${OUT}/streets-highway.png` })

// highway levels (task 6): seed 23 has ground, elevated and sunken; full map, then zoom on the sunken->ground transition (map metres ~1709, 1111; seed 3 lost its sunken stretch when phase 2 re-rolled the highway)
// water rebuild (v19): S42Q replaces seed 23 (which lost its sunken stretch): sunken -> ground at 739, 1881 m
await page.goto(`${BASE}/?${S42Q}`)
await page.waitForSelector('svg')
await page.getByLabel('Show POIs').uncheck()
await page.screenshot({ path: `${OUT}/highway-levels-full.png` })
for (const lv of ['sunken', 'ground', 'elevated'])
  if ((await page.locator(`svg [data-level="${lv}"]`).count()) < 1) fail(`highway-levels: no ${lv} stretch rendered`)
const at2 = await screenOf(739, 1881)
await page.mouse.move(at2.x, at2.y)
const zz = (await readTransform()).zoom
for (let i = 0; i < 40 && (await readTransform()).zoom / zz < 4000 / 600; i++) { await page.mouse.wheel(0, -240); await page.waitForTimeout(30) }
await page.waitForTimeout(600)
await page.screenshot({ path: `${OUT}/highway-levels.png` })

// shores (spec 2026-10-12 §5.3): the highway reaches the window edge at both ends and decks no river mouth
const highwayEnds = () => page.evaluate(() => {
  const runs = [...document.querySelectorAll('svg [data-level] > polyline:first-child')]
    .map((el) => el.getAttribute('points').trim().split(/\s+/).map((s) => s.split(',').map(Number)))
  return runs.length ? [runs[0][0], runs.at(-1).at(-1)] : []
})
for (const [name, seed, tags, S] of [['highway-coast', 3, 'coastal,medium,dense,balanced,normal,mixed,river', 4000], ['highway-coast-small', 1584279735, 'coastal,small,sparse,corp-run,normal,mixed,river', 2000]]) {
  await page.goto(`${BASE}/?seed=${seed}&tags=${tags}&pack=generic&theme=print`)
  await page.waitForSelector('svg'); await page.getByLabel('Show POIs').uncheck()
  await page.screenshot({ path: `${OUT}/${name}.png` })
  const ends = await highwayEnds()
  const onEdge = ([x, y]) => x <= 2 || y <= 2 || x >= S - 2 || y >= S - 2
  if (ends.length !== 2 || !ends.every(onEdge)) fail(`${name}: highway ends inside the window ${JSON.stringify(ends)}`)
  const decks = await page.evaluate(() => [...document.querySelectorAll('svg polyline[data-bridge][stroke-width="32"]')]
    .map((el) => el.getAttribute('points').trim().split(/\s+/).map((s) => s.split(',').map(Number)))
    .map((p) => p.slice(1).reduce((L, q, i) => L + Math.hypot(q[0] - p[i][0], q[1] - p[i][1]), 0)))
  if (decks.some((L) => L > 380)) fail(`${name}: highway deck over 380 m (${decks.map(Math.round)})`)
}

// bare URL (no tags) still auto-resolves a landform via resolveTerrain, but
// the chips/URL must materialize that roll instead of showing nothing staged
await page.goto(`${BASE}/?seed=42`)
await page.waitForSelector('svg')
const LANDFORM_LABELS = ['Inland', 'Coastal', 'Bay']
let pressedLandform = null
for (const label of LANDFORM_LABELS) {
  if ((await page.getByRole('button', { name: label }).getAttribute('aria-pressed')) === 'true') {
    pressedLandform = label
    break
  }
}
if (!pressedLandform) fail('bare url: no landform chip pressed after materialization')
if (!page.url().includes('tags=')) fail('bare url: url was not materialized with tags=')

// small windows are the tight case for C3's window placement — confirm the
// smallest size tag still shows water for a wet kind
await page.goto(`${BASE}/?seed=42&tags=coastal,small`)
await page.waitForSelector('svg')
if ((await page.locator('svg [data-water]').count()) < 1) fail('coastal,small: no water rendered')

// mobile scene (spec 2026-11-01 T3): 390 x 844 touch context, own page so the desktop flow above is untouched
{
  const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1' }) // the iOS detail budget applies
  await mctx.addInitScript(fixedRandom)
  const m = await mctx.newPage()
  m.setDefaultTimeout(90000)
  // synthetic PointerEvents with made-up pointerIds are not "active" pointers, so setPointerCapture throws NotFoundError; stub it
  await m.addInitScript(() => { Element.prototype.setPointerCapture = () => {} })
  const MQ = S42Q.replace(',medium,', ',small,')
  const readTransformM = () => m.evaluate(ctmOf)
  // dispatch a touch PointerEvent on the map container
  const ptr = (type, id, x, y) =>
    m.evaluate(([type, id, x, y]) => {
      document.querySelector('.map').dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', clientX: x, clientY: y, bubbles: true, button: 0, isPrimary: id === 1 }))
    }, [type, id, x, y])
  const loadM = async (url) => {
    await m.goto(`${BASE}/?${url}`)
    await m.waitForSelector('svg [data-streets]', { state: 'attached' }) // no buildings below zoom 2
    await m.waitForTimeout(1500)
  }
  const mapBoxM = () => m.locator('.map').boundingBox()
  await loadM(MQ)

  // 1. fits
  {
    const b = await mapBoxM()
    if (b.x < -1 || b.y < -1 || b.x + b.width > 391 || b.y + b.height > 845) fail(`mobile: map box outside 390x844: ${JSON.stringify(b)}`)
    if ((await m.evaluate(() => document.documentElement.scrollWidth)) > 390) fail('mobile: horizontal overflow at 390')
  }
  // 2. collapsed
  const toggle = m.locator('.sheet-toggle')
  {
    const bar = await m.locator('.sheet-bar').boundingBox().catch(() => null)
    if (!bar || Math.abs(bar.height - 56) > 1) fail(`mobile: sheet bar height ${bar?.height}, expected 56`)
    if ((await toggle.getAttribute('aria-expanded')) !== 'false' || (await toggle.innerText()) !== 'Settings') fail('mobile: collapsed toggle is not Settings/aria-expanded=false')
    if (await m.locator('.panel-body').isVisible()) fail('mobile: panel body visible while collapsed')
    if (await m.getByRole('button', { name: 'Update' }).isVisible()) fail('mobile: Update visible on the collapsed bar')
    const sb = await m.locator('.scale-bar').boundingBox().catch(() => null)
    if (!sb || !(await m.locator('.scale-bar').isVisible())) fail('mobile: scale overlay not visible')
    else if (sb.y + sb.height > bar.y + 0.5) fail(`mobile: scale overlay bottom ${sb.y + sb.height} not above sheet bar top ${bar.y}`)
    await m.screenshot({ path: `${OUT}/mobile-collapsed.png` })
  }
  // 3. open
  await toggle.click()
  {
    if (!(await m.locator('.panel-body').isVisible())) fail('mobile: panel body not visible after Settings')
    const p = await m.locator('.panel').boundingBox()
    if (p.height > 0.7 * 844 + 1) fail(`mobile: open sheet ${p.height} px > 70 %`)
    if ((await toggle.getAttribute('aria-expanded')) !== 'true' || (await toggle.innerText()) !== 'Close') fail('mobile: open toggle is not Close/aria-expanded=true')
    if (!(await m.getByRole('button', { name: 'Update' }).isVisible())) fail('mobile: Update not visible in the open sheet')
    await m.screenshot({ path: `${OUT}/mobile-open.png` })
  }
  // 4. Update collapses the sheet
  await m.getByRole('button', { name: 'Update' }).click()
  if ((await m.locator('.panel-open').count()) !== 0) fail('mobile: sheet did not collapse after Update')
  await m.getByText(/Generating/).waitFor({ state: 'hidden', timeout: 60000 }).catch(() => fail('mobile: generation did not finish'))
  await m.waitForTimeout(500)
  // 5. pinch: (145,420)/(245,420) -> (95,420)/(295,420), midpoint (195,420) fixed
  {
    const box = await mapBoxM()
    const before = await readTransformM()
    await ptr('pointerdown', 1, 145, 420); await ptr('pointerdown', 2, 245, 420)
    for (let i = 1; i <= 5; i++) { await ptr('pointermove', 1, 145 - 10 * i, 420); await ptr('pointermove', 2, 245 + 10 * i, 420) }
    await ptr('pointerup', 1, 95, 420); await ptr('pointerup', 2, 295, 420)
    await m.waitForTimeout(400)
    const after = await readTransformM()
    const r = after.zoom / before.zoom
    if (r < 1.8 || r > 2.2) fail(`mobile: pinch zoom ratio ${r}, expected ~2`)
    const cx = 195 - box.x, cy = 420 - box.y
    const ex = cx - (cx - before.x) * r, ey = cy - (cy - before.y) * r
    if (Math.abs(after.x - ex) > 2 || Math.abs(after.y - ey) > 2) fail(`mobile: pinch not anchored: got (${after.x}, ${after.y}), expected (${ex}, ${ey})`)
    if ((await m.locator('[data-popover]').count()) !== 0) fail('mobile: pinch opened a popover')
  }
  // 5b. hand-over: lift pointer 1, pointer 2 continues as a pan with no jump
  {
    await ptr('pointerdown', 1, 145, 420); await ptr('pointerdown', 2, 245, 420)
    await ptr('pointermove', 1, 135, 420); await ptr('pointermove', 2, 255, 420)
    const b0 = await readTransformM()
    await ptr('pointerup', 1, 135, 420)
    await ptr('pointermove', 2, 265, 425); await ptr('pointermove', 2, 275, 430)
    await m.waitForTimeout(200)
    const b1 = await readTransformM()
    if (Math.abs(b1.x - b0.x - 20) > 1 || Math.abs(b1.y - b0.y - 10) > 1) fail(`mobile: hand-over pan moved (${b1.x - b0.x}, ${b1.y - b0.y}), expected (20, 10)`)
    if (Math.abs(b1.zoom / b0.zoom - 1) > 0.001) fail(`mobile: hand-over changed zoom ${b0.zoom} -> ${b1.zoom}`)
    await ptr('pointerup', 2, 275, 430)
    if ((await m.locator('[data-popover]').count()) !== 0) fail('mobile: hand-over opened a popover')
  }
  // 5c. pointercancel on both clears the gesture; a one-finger drag is then a plain 1:1 pan
  {
    await ptr('pointerdown', 1, 145, 420); await ptr('pointerdown', 2, 245, 420)
    await ptr('pointercancel', 1, 145, 420); await ptr('pointercancel', 2, 245, 420)
    const c0 = await readTransformM()
    await ptr('pointerdown', 1, 195, 300)
    for (let i = 1; i <= 3; i++) await ptr('pointermove', 1, 195 + 10 * i, 300)
    await ptr('pointerup', 1, 225, 300)
    await m.waitForTimeout(200)
    const c1 = await readTransformM()
    if (Math.abs(c1.x - c0.x - 30) > 1 || Math.abs(c1.y - c0.y) > 1) fail(`mobile: pan after pointercancel moved (${c1.x - c0.x}, ${c1.y - c0.y}), expected (30, 0)`)
    if (Math.abs(c1.zoom / c0.zoom - 1) > 0.001) fail(`mobile: pan after pointercancel changed zoom ${c0.zoom} -> ${c1.zoom}`)
  }
  // 5d. overscan: a quick one-finger drag (+120, +80, inside the 150 ms settle) never exposes an edge
  {
    const mb = await mapBoxM()
    await ptr('pointerdown', 1, 150, 300)
    for (let i = 1; i <= 4; i++) await ptr('pointermove', 1, 150 + 30 * i, 300 + 20 * i)
    const vp = await m.locator('.map-viewport').boundingBox()
    if (vp.x > mb.x + 0.5 || vp.y > mb.y + 0.5 || vp.x + vp.width < mb.x + mb.width - 0.5 || vp.y + vp.height < mb.y + mb.height - 0.5) fail(`mobile: blank strip mid-drag: viewport ${JSON.stringify(vp)} vs map ${JSON.stringify(mb)}`)
    await ptr('pointerup', 1, 270, 380)
    await m.waitForTimeout(400)
  }
  // 5e. mid-gesture bake: a long pinch (past 2x) and a long drag (past half a screen) re-bake with the fingers still down
  {
    const vbM = () => m.locator('.map-viewport svg').first().getAttribute('viewBox')
    const v0 = await vbM()
    await ptr('pointerdown', 1, 170, 420); await ptr('pointerdown', 2, 220, 420)
    for (let i = 1; i <= 8; i++) { await ptr('pointermove', 1, 170 - (110 * i) / 8, 420); await ptr('pointermove', 2, 220 + (110 * i) / 8, 420) }
    await m.waitForTimeout(100)
    if ((await vbM()) === v0) fail('mobile: no bake during a long pinch')
    await ptr('pointerup', 1, 60, 420); await ptr('pointerup', 2, 330, 420)
    await m.waitForTimeout(400)
    const v1 = await vbM()
    await ptr('pointerdown', 1, 195, 700)
    for (let i = 1; i <= 10; i++) await ptr('pointermove', 1, 195, 700 - 60 * i)
    await m.waitForTimeout(100)
    if ((await vbM()) === v1) fail('mobile: no bake during a long drag')
    await ptr('pointerup', 1, 195, 100)
    await m.waitForTimeout(400)
    await loadM(MQ) // back to zoom 1: a double tap at zoom >= 10 returns to 1 by design (doubleTapZoom)
  }
  // 6. double tap on bare map
  {
    const before = await readTransformM()
    await ptr('pointerdown', 1, 195, 300); await ptr('pointerup', 1, 195, 300)
    await m.waitForTimeout(100)
    await ptr('pointerdown', 1, 195, 300); await ptr('pointerup', 1, 195, 300)
    await m.waitForTimeout(400)
    const r = (await readTransformM()).zoom / before.zoom
    if (r < 1.9 || r > 2.1) fail(`mobile: double tap zoom ratio ${r}, expected ~2`)
    if ((await m.locator('[data-popover]').count()) !== 0) fail('mobile: double tap left a popover')
  }
  // 7. zoom button, anchored at the centre
  {
    const box = await mapBoxM()
    const before = await readTransformM()
    await m.getByRole('button', { name: 'Zoom in' }).click()
    await m.waitForTimeout(400)
    const after = await readTransformM()
    const r = after.zoom / before.zoom
    if (r < 1.4 || r > 1.6) fail(`mobile: zoom button ratio ${r}, expected ~1.5`)
    const cx = box.width / 2, cy = box.height / 2
    if (Math.abs(after.x - (cx - (cx - before.x) * r)) > 2 || Math.abs(after.y - (cy - (cy - before.y) * r)) > 2) fail('mobile: zoom button not anchored at the centre')
  }
  // 8. one-finger pan after the pinch moves the view by the drag distance
  {
    const before = await readTransformM()
    await ptr('pointerdown', 1, 195, 300)
    for (let i = 1; i <= 4; i++) await ptr('pointermove', 1, 195 + 10 * i, 300 + 5 * i)
    await ptr('pointerup', 1, 235, 320)
    await m.waitForTimeout(200)
    const after = await readTransformM()
    if (Math.abs(after.x - before.x - 40) > 2 || Math.abs(after.y - before.y - 20) > 2) fail(`mobile: pan after pinch moved (${after.x - before.x}, ${after.y - before.y}), expected (40, 20)`)
  }
  // 9. tap a building: reset, zoom buttons to ~x8 at the centre, tap the map centre (the batched building path's bbox is the whole map, so no per-building centre exists)
  await loadM(MQ.replace('coastal', 'inland').replace(',river', '')) // dry map: seed 42's coast puts open water at the centre
  for (let i = 0; i < 3; i++) { await m.getByRole('button', { name: 'Zoom in' }).click(); await m.waitForTimeout(60) }
  await m.waitForTimeout(600)
  {
    // M8: the element stays 2x screen-sized and the zoom lives in the viewBox
    const vp = await m.locator('.map-viewport').boundingBox()
    const mb = await mapBoxM()
    if (Math.abs(vp.width - 2 * mb.width) > 2 || Math.abs(vp.height - 2 * mb.height) > 2) fail(`mobile: viewport not 2x screen-sized after 3 zoom-ins: ${JSON.stringify(vp)} vs ${JSON.stringify(mb)}`)
    const vb = (await m.locator('.map-viewport svg').first().getAttribute('viewBox')).split(' ').map(Number)
    if (vb[0] === 0 && vb[1] === 0 && vb[2] === vb[3]) fail('mobile: svg viewBox still the full sector after zooming')
  }
  for (let i = 0; i < 3; i++) { await m.getByRole('button', { name: 'Zoom in' }).click(); await m.waitForTimeout(60) }
  await m.waitForTimeout(600)
  {
    const b = await mapBoxM()
    // streets and water give no pick: probe a grid around the centre until a tap lands on a lot or building
    for (const [dx, dy] of [[0, 0], [30, 0], [-30, 0], [0, 30], [0, -30], [60, 60], [-60, -60], [60, -60], [-60, 60], [100, 0], [-100, 0], [0, 100], [0, -100]]) {
      await m.touchscreen.tap(b.x + b.width / 2 + dx, b.y + b.height / 2 + dy)
      if (await m.waitForSelector('[data-popover]', { timeout: 700 }).then(() => true).catch(() => false)) break
      await m.waitForTimeout(350) // keep taps apart: no accidental double tap
    }
    if ((await m.locator('[data-popover]').count()) === 0) fail('mobile: no tap in the grid opened a popover')
    const card = await m.locator('[data-popover]').boundingBox().catch(() => null)
    if (!card) fail('mobile: popover has no bounding box')
    else {
      if (card.y + card.height > 844 - 56 + 1) fail(`mobile: popover overlaps the bar (bottom ${card.y + card.height})`)
      if (Math.abs(card.x - 8) > 1 || Math.abs(card.x + card.width - 382) > 1) fail(`mobile: popover not 8 px from the sides: ${JSON.stringify(card)}`)
      if (card.height > 0.4 * 844 + 1) fail(`mobile: popover height ${card.height} > 40 %`)
    }
    if (!(await m.locator('[data-popover] [data-popover-close]').isVisible().catch(() => false))) fail('mobile: popover close button not visible')
    await m.screenshot({ path: `${OUT}/mobile-popover.png` })
    await m.locator('[data-popover-close]').click()
    if ((await m.locator('[data-popover]').count()) !== 0) fail('mobile: popover close did not dismiss')
  }
  // M9: at zoom >= 2 a pan of more than one screen leaves the render window, so the svg content is re-rendered
  {
    const before = await m.locator('.map-viewport').evaluate((e) => e.innerHTML)
    for (let g = 0; g < 2; g++) {
      await ptr('pointerdown', 1, 350, 400)
      for (let i = 1; i <= 5; i++) await ptr('pointermove', 1, 350 - 50 * i, 400)
      await ptr('pointerup', 1, 100, 400)
      await m.waitForTimeout(400)
    }
    await m.waitForTimeout(600)
    if ((await m.locator('.map-viewport').evaluate((e) => e.innerHTML)) === before) fail('mobile: svg content unchanged after a pan of more than one screen at zoom >= 2')
  }
  // M9: the 4 km map on a phone, four zoom-ins (zoom ~ 5): the svg stays under 1 MB
  await loadM(S42Q)
  await m.waitForTimeout(1000)
  if ((await m.locator('svg [data-buildings]').count()) !== 0) fail('mobile: buildings rendered at zoom 1 on the 4 km map')
  if ((await rasterPixels(m)) === 0) fail('mobile: raster detail missing at zoom 1')
  await m.screenshot({ path: `${OUT}/mobile-raster.png` })
  {
    const len = await m.locator('.map-viewport').evaluate((e) => e.innerHTML.length)
    if (len >= 460000) fail(`mobile: zoom-1 4 km svg is ${len} chars, expected < 460000`) // water rebuild (v19): the water raised the static svg of S42 from just under 400000 to 440616 chars; cap re-pinned
  }
  // the ~200 m scale (0.75 css px per metre) is still over the budget (raster mode), yet the raster draws the detail rings (S42 ARC1 park, 1823, 2176; water rebuild (v19): was 2077, 2671)
  {
    const toScreen = () => m.evaluate(([x, y]) => { const c = document.querySelector('.map-viewport svg'); const q = new DOMPoint(x, y).matrixTransform(c.getScreenCTM()); return { x: q.x, y: q.y } }, [1823, 2176])
    const box = await mapBoxM()
    const at = await toScreen()
    await ptr('pointerdown', 1, at.x, at.y) // drag the park point to the screen centre; zoom-in buttons then keep it there
    for (let i = 1; i <= 5; i++) await ptr('pointermove', 1, at.x + ((box.x + box.width / 2 - at.x) * i) / 5, at.y + ((box.y + box.height / 2 - at.y) * i) / 5)
    await ptr('pointerup', 1, box.x + box.width / 2, box.y + box.height / 2)
    await m.waitForTimeout(800)
    for (let n = 0; n < 12 && (await readTransformM()).zoom < 0.75; n++) { await m.getByRole('button', { name: 'Zoom in' }).click(); await m.waitForTimeout(700) }
    await m.waitForTimeout(1000)
    const z = (await readTransformM()).zoom
    if (z < 0.75) fail(`mobile: could not reach 0.75 px/m (zoom ${z})`)
    if ((await m.locator('svg [data-buildings]').count()) !== 0) fail('mobile: svg buildings at the 200 m scale (budget no longer binds, the raster-details check is moot)')
    const d = await m.evaluate(() => document.querySelector('canvas.map-detail').dataset.details)
    if (!(Number(d) > 0)) fail(`mobile: raster drew ${d} detail rings at the 200 m scale in the arcology park`)
    await m.screenshot({ path: `${OUT}/mobile-raster-details.png` })
  }
  // zoom (buttons) until the iOS budget lets the detail appear, then the svg must still be under the ~1 MB crash line
  {
    let n = 0
    for (; n < 12 && (await m.locator('svg [data-buildings]').count()) === 0; n++) { await m.getByRole('button', { name: 'Zoom in' }).click(); await m.waitForTimeout(700) }
    await m.waitForTimeout(1000)
    if ((await rasterPixels(m)) !== 0) fail('mobile: raster not cleared under budget')
    if ((await m.locator('svg [data-buildings]').count()) === 0) fail('mobile: no buildings after 12 zoom-in clicks on the 4 km map (iOS budget never lets detail appear)')
    const len = await m.locator('.map-viewport').evaluate((e) => e.innerHTML.length)
    if (len >= 1000000) fail(`mobile: 4 km svg is ${len} chars when detail appears (after ${n} clicks), expected < 1000000`)
  }
  // rotation: 390 x 844 -> 844 x 390 at the load view keeps the map fitted and centred (the world point at the screen centre stays put)
  await loadM(MQ)
  {
    const a = await readTransformM()
    await m.setViewportSize({ width: 844, height: 390 })
    await m.waitForTimeout(1500)
    const b = await readTransformM()
    const c = await mapBoxM() // the wide layout has a side panel, so the container is narrower than the viewport
    const side = Math.min(c.width, c.height) // = 390 here, so the scale is unchanged
    if (Math.abs(b.zoom / a.zoom - side / 390) > 0.001) fail(`mobile: rotation changed the scale ${a.zoom} -> ${b.zoom} (container ${JSON.stringify(c)})`)
    if (Math.abs(b.x - (c.width - side) / 2) > 2 || Math.abs(b.y - (c.height - side) / 2) > 2) fail(`mobile: rotation did not re-centre: (${a.x}, ${a.y}) -> (${b.x}, ${b.y}) in ${c.width} x ${c.height}`)
    if ((await m.locator('svg [data-streets]').count()) < 1) fail('mobile: no svg content after rotation')
    await m.screenshot({ path: `${OUT}/mobile-landscape.png` })
    await m.setViewportSize({ width: 390, height: 844 })
    await m.waitForTimeout(1000)
  }
  // 10. 360 px
  await m.setViewportSize({ width: 360, height: 800 })
  await m.locator('.sheet-toggle').click()
  for (const n of ['Inland', 'River', 'Lakes']) if (((await m.getByRole('button', { name: n }).getAttribute('aria-pressed')) === 'true') !== (n === 'Inland')) await m.getByRole('button', { name: n }).click() // Inland on, River and Lakes off
  {
    if ((await m.evaluate(() => document.documentElement.scrollWidth)) > 360) fail('mobile: horizontal overflow at 360')
    if (!(await m.locator('.piers-note').isVisible())) fail('mobile: piers-note not visible at 360')
    if ((await m.locator('.panel-body input[type=number]').evaluate((el) => getComputedStyle(el).fontSize)) !== '16px') fail('mobile: seed input font-size is not 16px')
    const hs = await m.locator('.panel button').evaluateAll((els) => els.filter((e) => e.offsetParent).map((e) => ({ t: e.textContent, h: e.getBoundingClientRect().height })))
    for (const x of hs) if (x.h < 36) fail(`mobile: panel button "${x.t}" only ${x.h} px high`)
    await m.screenshot({ path: `${OUT}/mobile-360.png` })
  }
  // 11. bare URL on a narrow viewport defaults to small
  await m.setViewportSize({ width: 390, height: 844 })
  await m.goto(`${BASE}/`)
  await m.waitForSelector('svg')
  if (!/tags=[^&]*small/.test(decodeURIComponent(m.url()))) fail(`mobile: bare url did not default to small: ${m.url()}`)
  await m.locator('.sheet-toggle').click()
  if (!(await m.getByRole('button', { name: 'Small', pressed: true }).isVisible())) fail('mobile: Small chip not pressed on a bare narrow load')
  // 12. the debug overlay must not cover the zoom buttons: a real click, Playwright refuses one another element intercepts
  await m.goto(`${BASE}/?${MQ}&debug=1`)
  await m.waitForSelector('svg [data-streets]', { state: 'attached' })
  await m.waitForTimeout(1500)
  {
    const vbOf = () => m.locator('.map-viewport svg').first().getAttribute('viewBox')
    const vb0 = await vbOf()
    await m.getByRole('button', { name: 'Zoom in' }).click({ timeout: 3000 }).catch(() => fail('mobile: the debug overlay covers the zoom buttons'))
    await m.waitForTimeout(600)
    if ((await vbOf()) === vb0) fail('mobile: zoom in with the debug overlay open did not change the viewBox')
  }
  await mctx.close()
}

await browser.close()
console.log(process.exitCode ? 'uicheck FAILED' : 'uicheck passed')
