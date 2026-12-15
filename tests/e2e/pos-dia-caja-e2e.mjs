// Un día de caja en el iPad: muchas ventas seguidas (ticket y factura) sin recargar la página.
// Cada venta debe quedar registrada, descontar el stock exacto y aparecer en Ventas y en Facturación.
// Sin internet, la pantalla nunca debe decir «registrada» y la venta no debe perderse en silencio.
import { chromium } from './pw/node_modules/playwright/index.mjs'
import { call, login, ok, summary } from './t-lib.mjs'
const BASE = 'http://127.0.0.1:5199'
const tk = await login('admin', 'admin1234')
const me = (await call('GET', '/me', { token: tk })).json
const cur = (await call('GET', '/cash/current', { token: tk })).json
if (!cur.session) await call('POST', '/cash/open', { token: tk, body: { openingFloat: 100000 } })
const allSales = async () => (await call('GET', '/sales?limit=1000', { token: tk })).json
const stockOf = async (id) => Number((await call('GET', '/products/' + id, { token: tk })).json.stock)
const prods = (await call('GET', '/products?q=', { token: tk })).json
  .filter((p) => Number(p.price) > 1000 && Number(p.stock) >= 4 && !/^MS|IMP-SERV/.test(p.sku ?? '') && p.name.length > 6)
  .slice(0, 8)
ok('hay 8 productos con stock para la prueba', prods.length === 8, String(prods.length))

const b = await chromium.launch({ executablePath: '/root/.cache/ms-playwright/chromium-1187/chrome-linux/chrome', args: ['--no-sandbox'] })
const ctx = await b.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true, deviceScaleFactor: 2, serviceWorkers: 'block' })
await ctx.addInitScript(([t, u]) => { localStorage.setItem('samantha.token', t); localStorage.setItem('samantha.user', u) }, [tk, JSON.stringify(me.user ?? me)])
const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message))
await p.goto(BASE + '/pos', { waitUntil: 'networkidle' }); await p.waitForTimeout(800)
const search = p.locator('.pos-search input')

const before = new Map()
for (const pr of prods) before.set(pr.id, await stockOf(pr.id))
const nBefore = (await allSales()).length
const plan = prods.map((pr, i) => ({ pr, qty: i % 2 ? 2 : 1, invoice: i % 3 === 0 }))

console.log('== 8 ventas seguidas en el iPad, sin recargar')
const numbers = []
for (const [i, s] of plan.entries()) {
  await search.fill(''); await search.fill(s.pr.name); await p.waitForTimeout(900)
  const tile = p.locator('.pos-product').filter({ has: p.locator('.pos-product-name', { hasText: new RegExp('^' + s.pr.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$') }) }).first()
  await tile.tap(); await p.waitForTimeout(250)
  ok(`venta ${i + 1}: el carrito tiene el producto exacto`, (await p.locator('.pos-cart-line b').first().innerText().catch(() => '')).trim() === s.pr.name.trim())
  if (s.qty === 2) { await p.locator('.pos-cart-line .pos-stepper button').last().tap(); await p.waitForTimeout(150) }
  if (s.invoice) { const inv = p.getByRole('button', { name: /Factura electrónica/ }); await inv.scrollIntoViewIfNeeded(); await inv.tap(); await p.waitForTimeout(200) }
  await p.locator('.pos-charge').tap(); await p.waitForTimeout(300)
  await p.getByRole('button', { name: s.invoice ? 'Confirmar, cobrar y facturar' : 'Confirmar y cobrar' }).tap()
  await p.locator('.pos-done').waitFor({ timeout: 15000 }).catch(() => {})
  const txt = await p.locator('.pos-done').innerText().catch(() => '')
  const m = txt.match(/Venta (V-\d+) registrada/)
  numbers.push(m?.[1])
  ok(`venta ${i + 1}: «${m?.[1]} registrada» ${s.invoice ? 'con factura aprobada' : 'con ticket'}`, !!m && (s.invoice ? /aprobada por SET/.test(txt) : /Ticket sin factura/.test(txt)), txt.slice(0, 160))
  await p.getByRole('button', { name: 'Nueva venta' }).tap().catch(() => {}); await p.waitForTimeout(250)
}
ok('números de venta distintos y seguidos', new Set(numbers).size === 8 && numbers.every(Boolean))

console.log('== Lo que quedó guardado en el servidor')
const after = await allSales()
ok('el servidor tiene exactamente 8 ventas nuevas', after.length === nBefore + 8, `${nBefore} → ${after.length}`)
for (const s of plan) {
  const now = await stockOf(s.pr.id)
  ok(`stock de «${s.pr.name.slice(0, 30)}» bajó ${s.qty}`, now === before.get(s.pr.id) - s.qty, `${before.get(s.pr.id)} → ${now}`)
}
const mine = after.filter((s) => numbers.includes(s.number))
let invOk = 0
for (const s of mine) { const d = (await call('GET', '/sales/' + s.id, { token: tk })).json; if (d.invoices.length === (plan[numbers.indexOf(s.number)].invoice ? 1 : 0)) invOk++ }
ok('cada venta con factura tiene una sola factura y las de ticket ninguna', invOk === 8, String(invOk))

console.log('== Ventas y Facturación muestran todo')
await p.goto(BASE + '/sales', { waitUntil: 'networkidle' }); await p.waitForTimeout(900)
const salesTxt = await p.locator('main').innerText()
ok('la lista de Ventas muestra las 8 ventas de hoy', numbers.every((n) => salesTxt.includes(n)), numbers.filter((n) => !salesTxt.includes(n)).join(','))
await p.goto(BASE + '/facturacion', { waitUntil: 'networkidle' }); await p.locator('table tbody tr').first().waitFor({ timeout: 10000 }).catch(() => {}); await p.waitForTimeout(500)
const invTxt = await p.locator('table').first().innerText()
const invSales = numbers.filter((_, i) => plan[i].invoice)
ok('Facturación lista las 3 facturas de hoy, aprobadas', invSales.length === 3 && invSales.every((n) => invTxt.includes(n)) && (invTxt.match(/Aprobad[oa]/g) ?? []).length >= 3, invTxt.slice(0, 300))

console.log('== Sin internet: nunca dice «registrada»')
await p.goto(BASE + '/pos', { waitUntil: 'networkidle' }); await p.waitForTimeout(800)
await search.fill(prods[0].name); await p.waitForTimeout(900)
await p.locator('.pos-product').first().tap(); await p.waitForTimeout(250)
const n1 = (await allSales()).length
await ctx.setOffline(true)
await p.locator('.pos-charge').tap(); await p.waitForTimeout(300)
await p.getByRole('button', { name: 'Confirmar y cobrar' }).tap()
await p.locator('.pos-unsure, .toast').first().waitFor({ timeout: 40000 }).catch(() => {})
await p.waitForTimeout(500)
const offTxt = await p.locator('body').innerText()
ok('sin señal no aparece «Venta registrada»', (await p.locator('.pos-done').count()) === 0)
ok('avisa que no pudo confirmar la venta', /No pudimos confirmar|Sin conexión|conexión/i.test(offTxt), offTxt.slice(0, 200))
ok('el carrito sigue cargado', (await p.locator('.pos-cart-line').count()) === 1)
await ctx.setOffline(false); await p.waitForTimeout(500)
const verify = p.getByRole('button', { name: 'Verificar ahora' })
if (await verify.count()) await verify.tap()
await p.locator('#pos-unsure-title').filter({ hasText: 'NO se registró' }).waitFor({ timeout: 15000 }).catch(() => {})
ok('al volver la señal confirma «La venta NO se registró»', (await p.locator('#pos-unsure-title').innerText().catch(() => '')).includes('NO se registró'))
ok('el servidor no tiene ninguna venta de más', (await allSales()).length === n1)
await p.getByRole('button', { name: 'Cobrar de nuevo' }).tap().catch(() => {})
await p.locator('.pos-done').waitFor({ timeout: 15000 }).catch(() => {})
ok('cobrar de nuevo la registra una sola vez', (await allSales()).length === n1 + 1 && /registrada/.test(await p.locator('.pos-done').innerText().catch(() => '')))
ok('sin errores de pantalla', errs.length === 0, errs.join(' | '))
await b.close()
process.exit(summary() ? 1 : 0)
