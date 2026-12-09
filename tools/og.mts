// Renders the link-preview card (public/icons/og.png, 1200 x 630) that chat
// apps show for a pasted link: a print-theme map cut beside the name.
// Run: npx vite-node tools/og.mts
import { chromium } from 'playwright'
import { generateSector } from '../src/gen/sector/generate'
import { renderSector } from '../src/render/svg'
import { getTheme } from '../src/render/theme'
import { resolveTags } from '../src/app/tags'

const [x, y, w] = [Number(process.env.OG_X ?? 1500), Number(process.env.OG_Y ?? 1750), Number(process.env.OG_W ?? 1000)]
const model = generateSector({ ...resolveTags(['coastal', 'medium', 'dense', 'mixed', 'river']), seed: 42, pack: 'generic', theme: 'print' } as never)
model.pois = [] // POI dots and names crowd a card this small
const svg = renderSector(model, getTheme('print'), { labelZoom: 4 })
  .replace(/viewBox="[^"]*"/, `viewBox="${x} ${y} ${w} ${(w * 630) / 680}" width="680" height="630" preserveAspectRatio="xMidYMid slice"`)

const html = `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0}
#c{position:relative;width:1200px;height:630px;overflow:hidden;background:#fff;font-family:Georgia,'Times New Roman',serif;color:#1d1d1f}
#m{position:absolute;right:0;top:0;width:680px;height:630px;border-left:2px solid #1d1d1f}
#p{position:absolute;left:0;top:0;width:520px;height:630px;box-sizing:border-box;padding:150px 48px 0 64px}
h1{margin:0;font-size:72px;line-height:1;letter-spacing:-1px}
p{margin:28px 0 0;font:400 30px/1.35 system-ui,sans-serif;color:#3a3a3c}
small{display:block;margin-top:40px;font:400 22px/1.4 system-ui,sans-serif;color:#6e6e73}
</style><div id="c"><div id="p"><h1>SprawlForge</h1><p>Cyberpunk city maps for tabletop RPGs.</p><small>Free, in your browser.<br>No ads, no accounts.</small></div><div id="m">${svg}</div></div>`

const b = await chromium.launch()
const page = await b.newPage({ viewport: { width: 1200, height: 630 } })
await page.setContent(html)
await page.locator('#c').screenshot({ path: 'public/icons/og.png' })
await b.close()
console.log('wrote public/icons/og.png')
