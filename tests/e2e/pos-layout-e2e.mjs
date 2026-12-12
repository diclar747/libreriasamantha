// POS ordenado en cada tamaño de pantalla: catálogo hasta 4 columnas y, en el carrito, IVA · cantidad · descuento · quitar en UNA fila.
// Uso: node pos-layout-e2e.mjs   (SHOTS=<dir> para guardar capturas)
import { chromium } from './pw/node_modules/playwright/index.mjs'
import { login, call, ok, summary } from './t-lib.mjs'
const S = process.env.SHOTS ? process.env.SHOTS + '/' : null
const tk = await login('admin', 'admin1234'); await call('POST', '/cash/open', { token: tk, body: { openingFloat: 100000 } })
const me = (await call('GET', '/me/profile', { token: tk })).json
const b = await chromium.launch({ executablePath: '/root/.cache/ms-playwright/chromium-1187/chrome-linux/chrome', args: ['--no-sandbox'] })
for (const [w, h, mob, nav] of [[1508, 744, false, '1'], [1366, 768, false, '1'], [1280, 720, false, '0'], [1024, 768, false, '1'], [390, 844, true], [360, 740, true]]) {
  const ctx = await b.newContext({ viewport: { width: w, height: h }, isMobile: mob, hasTouch: mob, serviceWorkers: 'block' })
  await ctx.addInitScript(([t, u, n]) => { localStorage.setItem('samantha.token', t); localStorage.setItem('samantha.user', u); if (n) localStorage.setItem('samantha.nav.v2', n) }, [tk, JSON.stringify(me), nav ?? null])
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message))
  await p.goto('http://127.0.0.1:5199/pos', { waitUntil: 'networkidle' }); await p.waitForTimeout(700)
  await p.locator('.pos-search input').fill('devocionales'); await p.waitForTimeout(1500)
  const tiles = p.locator('.pos-product'); await tiles.nth(0).click(); await tiles.nth(1).click(); await tiles.nth(1).click(); await p.waitForTimeout(400)
  await p.locator('.pos-cart-line').nth(1).locator('select').selectOption('10'); await p.waitForTimeout(300)
  const r = await p.evaluate(() => {
    const cols = getComputedStyle(document.querySelector('.pos-results')).gridTemplateColumns.split(' ').length
    const lines = [...document.querySelectorAll('.pos-line-controls')].map((c) => { const kids = [c.querySelector('select'), c.querySelector('.pos-stepper'), ...c.querySelectorAll('.pos-line-actions button')].filter(Boolean).map((k) => k.getBoundingClientRect()); const mids = kids.map((k) => Math.round(k.top + k.height / 2)); return { n: kids.length, mids, spread: Math.max(...mids) - Math.min(...mids), right: Math.round(Math.max(...kids.map((k) => k.right))), box: Math.round(c.getBoundingClientRect().right) } })
    return { cols, cart: Math.round(document.querySelector('.pos-cart').getBoundingClientRect().width), lines, hscroll: document.documentElement.scrollWidth > innerWidth }
  })
  const tag = `${w}x${h}${nav === '0' ? ' (menú abierto)' : ''}`
  ok(`${tag}: catálogo con ${r.cols} columnas (máx. 4${w >= 1300 ? ', y 4 en pantalla ancha' : ''})`, r.cols <= 4 && r.cols >= 2 && (w < 1300 || r.cols === 4))
  ok(`${tag}: controles del carrito en una fila y alineados`, r.lines.length === 2 && r.lines.every((l) => l.n === 4 && l.spread <= 1), JSON.stringify(r.lines))
  ok(`${tag}: nada se sale del carrito ni hay scroll de costado`, r.lines.every((l) => l.right <= l.box) && !r.hscroll)
  ok(`${tag}: sin errores`, errs.length === 0, errs.join('|'))
  if (S) await p.screenshot({ path: S + `pos-${w}.png` })
  await ctx.close()
}
await b.close()
process.exit(summary() ? 1 : 0)
