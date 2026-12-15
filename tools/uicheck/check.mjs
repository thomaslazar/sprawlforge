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
  'planned', 'mixed', 'sprawl', 'barren', 'leafy', 'piers', 'arcology', 'megablock', 'parkground',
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

// phone crash guard (user 2026-12-02: React rewrote the map svg's innerHTML every pointermove and iOS died):
// count svg nodes added to or removed from the map root; a pan at zoom 1 must swap none
const watchSvg = (pg) => pg.evaluate(() => {
  window.__swaps = 0
  new MutationObserver((ms) => { for (const m of ms) for (const n of [...m.addedNodes, ...m.removedNodes]) if (n.nodeName.toLowerCase() === 'svg') window.__swaps++ }).observe(document.querySelector('.map-viewport'), { childList: true, subtree: true })
})
const swaps = (pg) => pg.evaluate(() => window.__swaps)

// first ring of the first path matching sel, as its mean point in world metres (targets come from the DOM, never ids or coordinates)
const firstRing = (pg, sel) => pg.evaluate((sel) => {
  const d = document.querySelector(sel)?.getAttribute('d')
  if (!d) return null
  const pts = d.split('M').filter(Boolean)[0].replace('Z', '').split('L').map((q) => q.split(',').map(Number))
  return { x: pts.reduce((a, p) => a + p[0], 0) / pts.length, y: pts.reduce((a, p) => a + p[1], 0) / pts.length }
}, sel)

const APP = 'seed=42&tags=coastal,small&pack=generic&theme=neon'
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
// one fixed 2 km map for the app checks (speed only: no check depends on what lies at a spot of it)
await page.goto(`${BASE}/?${APP}`)
await page.waitForSelector('svg')

// whole map fits the viewport on load (no initial zoom-in)
const initialFit = await page.evaluate(() => { const m = document.querySelector('.map-viewport svg').getScreenCTM(); const r = document.querySelector('.map').getBoundingClientRect(); return { px: m.a * 2000 /* the small tag */, side: Math.min(r.width, r.height) } })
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
if (buildings < 1) fail('expected buildings')

if ((await page.locator('svg path[data-lots]').count()) < 1) fail('expected lot paths')
if ((await page.locator('svg path[data-details]').count()) < 1) fail('expected a building details path')

// POIs are off by default until the POI rework (ROADMAP); the toggle check below turns them on
const pois = await page.locator('svg circle[data-id^="P"]').count()
if (pois !== 0) fail(`POIs rendered by default: ${pois}`)


// phone crash guard on desktop: at zoom 1 the window is the whole map, a pan must not swap the svg (innerHTML rewrite)
await page.locator('svg').first().waitFor({ state: 'visible' })
const map = await page.locator('svg').first().boundingBox()
const mx = map.x + map.width / 2
const my = map.y + map.height / 2
await watchSvg(page)
await page.mouse.move(mx, my)
await page.mouse.down({ button: 'right' })
await page.mouse.move(mx + 60, my + 30, { steps: 30 })
await page.mouse.move(mx, my, { steps: 30 })
await page.mouse.up({ button: 'right' })
await page.waitForTimeout(400)
if ((await swaps(page)) !== 0) fail(`drag: the map svg was replaced ${await swaps(page)}x during a pan (innerHTML rewritten on re-render)`)
if ((await page.locator('svg [data-water]').count()) < 1) fail('coastal,small: no water rendered')

// theme switch: assert each theme renders its distinct bg color, then screenshot
const THEME_BG = { print: '#ffffff', blueprint: '#0b2e59', neon: '#0a0c12', synthwave: '#14091f', 'tokyo-night': '#1a1b26' }
for (const [theme, bgHex] of Object.entries(THEME_BG)) {
  await page.getByLabel(/Theme/).selectOption(theme)
  const svg = await page.locator('.map-viewport').innerHTML()
  if (!svg.includes(bgHex)) fail(`theme ${theme}: bg color ${bgHex} not found in rendered svg`)
  if (theme === 'print' || theme === 'neon') await page.screenshot({ path: `${OUT}/${theme}.png` })
}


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
// piers chip gates on wet terrain: disabled + auto-unstaged when explicitly
// dry (inland, no river, no lakes), re-enabled by any water modifier or
// landform other than inland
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
await page.getByRole('button', { name: 'Lakes' }).click() // unstage lakes again
await page.getByRole('button', { name: 'Coastal' }).click() // back to the loaded landform

// click a chip in another group → stages the tag (pressed) but does NOT
// regenerate: no url change, no map change, until Update
await toDetail(page) // no-op on desktop (desktop has no budget, draws everything); guards a lower budget
const urlBeforeStage = page.url()
const svgBeforeStage = await page.locator('.map-viewport').innerHTML()
await page.getByRole('button', { name: 'Sparse' }).click()
if (!(await page.getByRole('button', { name: 'Sparse', pressed: true }).isVisible()))
  fail('sparse chip not pressed after click')
if (page.url() !== urlBeforeStage) fail('clicking a chip changed the url before update')
if ((await page.locator('.map-viewport').innerHTML()) !== svgBeforeStage)
  fail('clicking a chip regenerated the map before update')

// Update applies the staged tag with the SAME seed: url gains the tag, seed
// unchanged, map changes
const seedBeforeUpdate = new URL(page.url()).searchParams.get('seed')
await page.getByRole('button', { name: 'Update' }).click()
if (!page.url().includes('sparse')) fail('update did not apply staged sparse tag to url')
if (new URL(page.url()).searchParams.get('seed') !== seedBeforeUpdate)
  fail('update changed the seed in the url')
await waitForSvgChange(svgBeforeStage).catch(() => fail('update did not change map (timed out)'))
if ((await swaps(page)) === 0) fail('positive control: Update replaced the map svg but the observer saw nothing (dead observer)')
const svgAfterUpdate = await page.locator('.map-viewport').innerHTML()

// click the now-active chip again → stages removal (unpressed), again no
// regen/url change until the next Update
await page.getByRole('button', { name: 'Sparse' }).click()
if (!(await page.getByRole('button', { name: 'Sparse', pressed: false }).isVisible()))
  fail('sparse chip still pressed after deselect')
if (!page.url().includes('sparse')) fail('deselecting a chip changed the url before update')
if ((await page.locator('.map-viewport').innerHTML()) !== svgAfterUpdate)
  fail('deselecting a chip regenerated the map before update')
// the green group: one click on Leafy plus Update puts it in the url and regenerates
const svgBeforeLeafy = await page.locator('.map-viewport').innerHTML()
await page.getByRole('button', { name: 'Leafy' }).click()
await page.getByRole('button', { name: 'Update' }).click()
if (!page.url().includes('leafy')) fail('update did not apply staged leafy tag to url')
await waitForSvgChange(svgBeforeLeafy).catch(() => fail('leafy update did not change map (timed out)'))
// Reroll: new random seed AND every tag group freshly re-rolled from it
// (materializeTags from an empty set — the same full surprise-me roll a
// bare URL gets). Staged chips are NOT kept — the pressed set after Reroll
// must equal exactly whatever the fresh roll put in the url, nothing staged
// beforehand survives on its own.
const svgBeforeReroll = await page.locator('.map-viewport').innerHTML()
const seedBeforeReroll = new URL(page.url()).searchParams.get('seed')
await page.getByRole('button', { name: 'Sparse' }).click() // stage sparse (must NOT survive the reroll)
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

// click-to-inspect: the first building and the first parking lot the DOM offers; zoom onto it, click it, a popover opens; Escape and a map drag close it
const fit0 = (await readTransform()).zoom
const popoverText = async () => ((await page.locator('[data-popover]').innerText().then((t) => t.replace(/^×\n/, '')).catch(() => '')) || '')
async function inspect(sel, name) {
  for (let i = 0; i < 80 && (await readTransform()).zoom > fit0 * 1.001; i++) { await page.mouse.wheel(0, 240); await page.waitForTimeout(20) } // back to the fit view
  await page.waitForTimeout(500)
  const w = await firstRing(page, sel)
  if (!w) { fail(`${name}: no ${sel} on the map`); return null }
  const at0 = await screenOf(w.x, w.y)
  await page.mouse.move(at0.x, at0.y)
  const z = (await readTransform()).zoom
  for (let i = 0; i < 60 && (await readTransform()).zoom / z < 10; i++) { await page.mouse.wheel(0, -240); await page.waitForTimeout(30) }
  await page.waitForTimeout(600)
  const at = await screenOf(w.x, w.y)
  await page.mouse.click(at.x, at.y)
  await page.waitForSelector('[data-popover]', { timeout: 3000 }).catch(() => fail(`${name}: no popover`))
  const txt = await popoverText()
  await page.screenshot({ path: `${OUT}/${name}.png` })
  return { at, txt }
}
const bld = await inspect('svg path[data-buildings]', 'click-building')
if (bld) {
  if (!bld.txt.trim()) fail('click-building: empty popover')
  await page.keyboard.press('Escape')
  if ((await page.locator('[data-popover]').count()) !== 0) fail('click-building: Escape did not close the popover')
  await page.waitForTimeout(600) // past the double-tap window, or the second click zooms instead of picking
  await page.mouse.click(bld.at.x, bld.at.y); await page.waitForSelector('[data-popover]', { timeout: 3000 })
  await page.mouse.move(bld.at.x, bld.at.y); await page.mouse.down({ button: 'right' }); await page.mouse.move(bld.at.x + 60, bld.at.y, { steps: 6 }); await page.mouse.up({ button: 'right' })
  if ((await page.locator('[data-popover]').count()) !== 0) fail('click-building: dragging the map did not close the popover')
}
const lot = await inspect('svg path[data-lots="parking"]', 'click-parking')
if (lot) {
  if (!/LOT\d+/.test(lot.txt)) fail(`click-parking: no lot id line in ${JSON.stringify(lot.txt)}`)
  await page.keyboard.press('Escape')
}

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

// semantic zoom: zooming in re-renders labels smaller → more of them fit
for (let i = 0; i < 80 && (await readTransform()).zoom > fit0 * 1.001; i++) { await page.mouse.wheel(0, 240); await page.waitForTimeout(20) }
await page.waitForTimeout(400)
const labelsAtBase = await page.locator('svg text').count()
await page.mouse.move(mx, my)
for (let i = 0; i < 8; i++) await page.mouse.wheel(0, -240) // deep zoom-in
const labelsZoomed = await page.locator('svg text').count()
if (labelsZoomed < labelsAtBase) fail(`zoom lost labels: ${labelsAtBase} -> ${labelsZoomed}`)
// pan/zoom survives repeated dense drags (regression: ref race unmounted the app)
for (let round = 0; round < 3; round++) {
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

// png export resolution knob: select exists, defaults to 2x, and can be changed
const pngScaleSelect = page.getByLabel(/PNG resolution/)
if ((await pngScaleSelect.inputValue()) !== '2') fail('png scale select did not default to 2x')
if (!(await pngScaleSelect.locator('option').allTextContents()).every((t, i) => t === `${[1, 2, 4][i]}×`))
  fail('png scale select is missing the 1x/2x/4x options')
await pngScaleSelect.selectOption('4')
if ((await pngScaleSelect.inputValue()) !== '4') fail('png scale select did not change to 4x')
await pngScaleSelect.selectOption('1') // a 4x export of the whole map is 20 MB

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

// overscan: edge roads, lots and buildings reach 200 m past the window; the
// frame clip keeps a zoomed-out view from showing them outside the map
if ((await page.locator('.map-viewport svg > g[clip-path="url(#frame-clip)"]').count()) < 1)
  fail('frame clip: map content is not wrapped in the frame clip')

// link preview: chat apps read the Open Graph tags; the card image ships with the build
const ogImage = await page.locator('meta[property="og:image"]').getAttribute('content')
if (!ogImage?.endsWith('/icons/og.png')) fail(`link preview: og:image is ${ogImage}`)
const ogRes = await page.request.get(`${BASE}/icons/og.png`)
if (!ogRes.ok() || !(ogRes.headers()['content-type'] ?? '').includes('png')) fail(`link preview: icons/og.png not served (${ogRes.status()})`)

// debug overlay: the validate summary reaches the log, its counts parse, and the markers drawn match them (the random-map sweeps gate the errors, not uicheck)
await page.goto(`${BASE}/?${APP}&debug=1`)
await page.goto(`${BASE}/?${APP}&debug=1`)
await page.waitForSelector('svg [data-streets]', { state: 'attached' })
const logOf = () => page.locator('.debug-log').innerText()
await page.waitForFunction(() => /validate: \d+ errors/.test(document.querySelector('.debug-log')?.textContent ?? ''), null, { timeout: 60000 }).catch(() => fail('debug: no validate line in the log'))
{
  const m = /validate: (\d+) errors, (\d+) warns/.exec(await logOf())
  if (!m) fail('debug: validate line not parseable')
  else {
    const total = Number(m[1]) + Number(m[2]), drawn = await page.locator('svg g[data-violation]').count()
    if (drawn !== Math.min(total, 200)) fail(`debug: ${drawn} markers drawn for ${total} violations (cap 200)`)
    const more = await page.locator('svg g.violations > text').allTextContents()
    if (total > 200 ? !more.some((t) => t === `+${total - 200} more`) : more.length) fail(`debug: "+K more" label ${JSON.stringify(more)} for ${total} violations`)
    console.log(`debug: ${(await logOf()).match(/validate: .*/)?.[0]}; ${await page.locator('svg g[data-violation]').count()} markers drawn`)
  }
  // a marker's screen position must match its world position through the svg's matrix (also after the zoom re-slice) and lie over the map
  const markers = () => page.evaluate(() => {
    const svg = document.querySelector('.map-viewport svg'), ctm = svg.getScreenCTM(), box = document.querySelector('.map').getBoundingClientRect()
    return [...svg.querySelectorAll('g[data-violation] circle')].slice(0, 30).map((c) => {
      const r = c.getBoundingClientRect(), q = new DOMPoint(+c.getAttribute('cx'), +c.getAttribute('cy')).matrixTransform(ctm)
      const x = r.x + r.width / 2, y = r.y + r.height / 2
      const shown = x >= box.left && x <= box.right && y >= box.top && y <= box.bottom
      return { drift: Math.hypot(x - q.x, y - q.y), shown, over: shown && document.elementsFromPoint(x, y).some((e) => svg.contains(e) && e !== svg) }
    })
  })
  const check = async (when) => {
    const ms = await markers()
    for (const k of ms) if (k.drift > 1 || (k.shown && !k.over)) fail(`debug: marker off the map ${when}: ${JSON.stringify(k)}`)
    return ms.length
  }
  if ((await page.locator('svg g[data-violation]').count()) > 0) {
    await check('at zoom 1')
    const b = await page.locator('.map').boundingBox()
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -240)
    await page.waitForTimeout(900)
    await check('after the zoom re-slice')
  }
  await page.screenshot({ path: `${OUT}/debug-overlay.png` })
}
// mobile scene (spec 2026-11-01 T3): 390 x 844 touch context, own page so the desktop flow above is untouched
{
  const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1' }) // the iOS detail budget applies
  await mctx.addInitScript(fixedRandom)
  const m = await mctx.newPage()
  m.setDefaultTimeout(90000)
  // synthetic PointerEvents with made-up pointerIds are not "active" pointers, so setPointerCapture throws NotFoundError; stub it
  await m.addInitScript(() => { Element.prototype.setPointerCapture = () => {} })
  const MQ = APP
  const readTransformM = () => m.evaluate(ctmOf)
  // dispatch a touch PointerEvent on the map container
  const ptr = (type, id, x, y) =>
    m.evaluate(([type, id, x, y]) => {
      document.querySelector('.map').dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', clientX: x, clientY: y, bubbles: true, button: 0, isPrimary: id === 1 }))
    }, [type, id, x, y])
  const loadM = async (url) => {
    await m.goto(`${BASE}/?${url}`)
    await m.waitForSelector('svg [data-streets]', { state: 'attached' }) // no buildings below zoom 2
    await m.waitForTimeout(800)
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
  // rotation: 390 x 844 -> 844 x 390 at the load view keeps the map fitted and centred (the world point at the screen centre stays put)
  {
    const a = await readTransformM()
    await m.setViewportSize({ width: 844, height: 390 })
    await m.waitForTimeout(800)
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
  // 5f. crash guard: a touch pan at zoom 1 never swaps the map svg
  {
    await watchSvg(m)
    await ptr('pointerdown', 1, 195, 300)
    for (let i = 1; i <= 30; i++) await ptr('pointermove', 1, 195 + 2 * i, 300 + i)
    await ptr('pointerup', 1, 255, 330)
    await m.waitForTimeout(400)
    if ((await swaps(m)) !== 0) fail(`mobile: the map svg was replaced ${await swaps(m)}x during a touch pan (innerHTML rewritten)`)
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
  }
  // 9. tap a building: reset, zoom buttons to ~x8 at the centre, tap the map centre (the batched building path's bbox is the whole map, so no per-building centre exists)
  // a 4 km map is over the iOS detail budget (2 km is not): zoom 1 is a raster layer with no svg buildings, and the svg takes over when zoomed in
  await loadM('seed=42&tags=inland,medium,dense&pack=generic&theme=neon') // dry: open water at the centre gives no tap target
  if ((await m.locator('svg [data-buildings]').count()) !== 0) fail('mobile: svg buildings at zoom 1 (over the iOS budget the raster draws them)')
  if ((await rasterPixels(m)) === 0) fail('mobile: raster detail missing at zoom 1')
  await m.screenshot({ path: `${OUT}/mobile-raster.png` })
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
  for (let n = 0; n < 12 && (await m.locator('svg [data-buildings]').count()) === 0; n++) { await m.getByRole('button', { name: 'Zoom in' }).click(); await m.waitForTimeout(700) }
  await m.waitForTimeout(1000)
  if ((await rasterPixels(m)) !== 0) fail('mobile: raster not cleared under budget')
  if ((await m.locator('svg [data-buildings]').count()) === 0) fail('mobile: no svg buildings once zoomed in (iOS budget never lets detail appear)')
  {
    // target from the DOM: the building ring whose centre lies nearest the screen centre, tapped at its on-screen position
    const at = await m.evaluate(() => {
      const svg = document.querySelector('.map-viewport svg'), ctm = svg.getScreenCTM(), r = document.querySelector('.map').getBoundingClientRect()
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2
      let best = null
      for (const d of [...document.querySelectorAll('svg path[data-buildings]')].map((e) => e.getAttribute('d') ?? ''))
        for (const ring of d.split('M').filter(Boolean)) {
          const pts = ring.replace('Z', '').split('L').map((q) => q.split(',').map(Number))
          const q = new DOMPoint(pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length).matrixTransform(ctm)
          const dist = Math.hypot(q.x - cx, q.y - cy)
          if (!best || dist < best.dist) best = { x: q.x, y: q.y, dist }
        }
      return best
    })
    if (!at) fail('mobile: no building ring in the DOM')
    else await m.touchscreen.tap(at.x, at.y)
    await m.waitForSelector('[data-popover]', { timeout: 3000 }).catch(() => {})
    if ((await m.locator('[data-popover]').count()) === 0) fail('mobile: tapping a building opened no popover')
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
    await watchSvg(m)
    for (let g = 0; g < 2; g++) {
      await ptr('pointerdown', 1, 350, 400)
      for (let i = 1; i <= 5; i++) await ptr('pointermove', 1, 350 - 50 * i, 400)
      await ptr('pointerup', 1, 100, 400)
      await m.waitForTimeout(400)
    }
    await m.waitForTimeout(600)
    if ((await m.locator('.map-viewport').evaluate((e) => e.innerHTML)) === before) fail('mobile: svg content unchanged after a pan of more than one screen at zoom >= 2')
    if ((await swaps(m)) === 0) fail('positive control: the re-render replaced the map svg but the phone observer saw nothing (dead observer)')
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
  await m.goto(`${BASE}/?debug=1`)
  await m.waitForSelector('svg')
  if (!/tags=[^&]*small/.test(decodeURIComponent(m.url()))) fail(`mobile: bare url did not default to small: ${m.url()}`)
  await m.locator('.sheet-toggle').click()
  if (!(await m.getByRole('button', { name: 'Small', pressed: true }).isVisible())) fail('mobile: Small chip not pressed on a bare narrow load')
  await m.locator('.sheet-toggle').click()
  // 12. the debug overlay must not cover the zoom buttons: a real click, Playwright refuses one another element intercepts
  await m.waitForTimeout(800)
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