// Catálogo del POS: usa todo el alto en la computadora, las fotos chiquitas cargan, y suspendidas/presupuestos se abren en una ventana.
// Uso: node pos-catalog-e2e.mjs   (contra la copia aislada de testenv.sh + vite en :5199)
import { chromium } from './pw/node_modules/playwright/index.mjs'
import { call, login, ok, summary } from './t-lib.mjs'
const BASE = 'http://127.0.0.1:5199'
const SHOTS = process.env.SHOTS
const tk = await login('caja', 'caja1234')
await call('POST', '/cash/open', { token: tk, body: { openingFloat: 100000 } })
const LABEL = 'Prueba suspendida catálogo ' + Date.now()
const me = (await call('GET', '/me/profile', { token: tk })).json
// una venta suspendida propia para retomar
const [prod] = (await call('GET', '/products?q=Biblia', { token: tk })).json
const hr = await call('POST', '/held', { token: tk, body: { kind: 'hold', label: LABEL, cart: [{ id: prod.id, name: prod.name, price: Number(prod.price), qty: 1, discount: 0, available: 5, service: false, taxRate: Number(prod.tax_rate) }] } })
ok('se creó una venta suspendida de prueba', hr.status < 300, hr.text.slice(0, 120))
const b = await chromium.launch({ executablePath: '/root/.cache/ms-playwright/chromium-1187/chrome-linux/chrome', args: ['--no-sandbox'] })

for (const [name, vp, mobile] of [['computadora 1366×768', { width: 1366, height: 768 }, false], ['notebook baja 1366×660', { width: 1366, height: 660 }, false], ['celular 390×844', { width: 390, height: 844 }, true]]) {
  console.log(`== ${name}`)
  const ctx = await b.newContext({ viewport: vp, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block' })
  await ctx.addInitScript(([t, u]) => { localStorage.setItem('samantha.token', t); localStorage.setItem('samantha.user', u) }, [tk, JSON.stringify(me)])
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message))
  const imgs = []; p.on('request', (r) => { if (/shop\/img/.test(r.url())) imgs.push(r.url()) })
  await p.goto(BASE + '/pos', { waitUntil: 'networkidle' }); await p.waitForTimeout(600)
  await p.locator('.pos-search input').fill('Biblia'); await p.waitForTimeout(2500)
  const g = await p.evaluate(() => {
    const r = document.querySelector('.pos-results').getBoundingClientRect()
    const vis = [...document.querySelectorAll('.pos-product-visual img')].filter((i) => { const b = i.getBoundingClientRect(); return b.top < innerHeight && b.bottom > 0 && b.top < r.bottom })
    return { h: Math.round(r.height), vis: vis.length, loaded: vis.filter((i) => i.complete && i.naturalWidth > 0).length, below: !!document.querySelector('.pos-extra') }
  })
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/catalogo-${vp.width}x${vp.height}.png` })
  if (!mobile) ok(`la grilla de productos usa el alto de la pantalla (${g.h}px)`, g.h >= vp.height - 330, `${g.h}px`)
  ok('ya no hay listas debajo del catálogo', !g.below)
  ok(`las fotos visibles cargaron (${g.loaded}/${g.vis})`, g.vis > 0 && g.loaded === g.vis)
  ok('se piden miniaturas (s=thumb), no fotos medianas', imgs.length > 0 && imgs.every((u) => /s=thumb/.test(u)), imgs.find((u) => !/s=thumb/.test(u)))
  const btn = p.getByRole('button', { name: /Suspendidas y presupuestos/ })
  ok('botón «Suspendidas y presupuestos» con la cantidad', (await btn.count()) === 1 && /\d/.test(await btn.innerText()))
  await btn.click(); await p.waitForTimeout(300)
  const dlg = p.getByRole('dialog', { name: 'Suspendidas y presupuestos' })
  ok('abre la ventana con la lista', (await dlg.count()) === 1 && (await dlg.getByText(LABEL).count()) === 1)
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/suspendidas-${vp.width}x${vp.height}.png` })
  if (name.startsWith('celular')) {
    await dlg.locator('.pos-pend-row', { hasText: LABEL }).getByRole('button', { name: 'Retomar' }).click(); await p.waitForTimeout(800)
    ok('«Retomar» carga la venta en el carrito y cierra la ventana', (await dlg.count()) === 0 && (await p.locator('.pos-cart-line').count()) === 1)
    const thumb = await p.locator('.pos-cart-thumb img').first().getAttribute('src').catch(() => null)
    ok('la foto del carrito también es miniatura', !thumb || /s=thumb/.test(thumb), thumb)
  } else { await p.keyboard.press('Escape'); await p.waitForTimeout(200); ok('Esc cierra la ventana', (await dlg.count()) === 0) }
  ok('sin errores en la pantalla', errs.length === 0, errs.join(' | '))
  await ctx.close()
}
const cold = await fetch(BASE + '/api/shop/img/' + (prod.image_url ?? '').match(/img\/(\d+)/)?.[1] + '?s=thumb')
const buf = Buffer.from(await cold.arrayBuffer())
ok(`la miniatura pesa poco (${Math.round(buf.length / 1024)} KB)`, cold.status === 200 && buf.length < 15000)
await b.close()
process.exit(summary() ? 1 : 0)
