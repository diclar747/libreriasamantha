// Cobro con factura desde el celular: señal lenta, respuesta perdida, sin señal, app cerrada en pleno cobro y doble toque.
// Nunca debe quedar una venta o factura duplicada, y la pantalla siempre dice con certeza si se registró.
import { chromium } from './pw/node_modules/playwright/index.mjs'
import { call, login, ok, summary } from './t-lib.mjs'
const BASE = 'http://127.0.0.1:5199'
const tk = await login('caja', 'caja1234')
const me = (await call('GET', '/me', { token: tk })).json
const cur = (await call('GET', '/cash/current', { token: tk })).json
if (!cur.session) { const r = await call('POST', '/cash/open', { token: tk, body: { openingFloat: 0 } }); console.log('caja abierta', r.status, r.text.slice(0, 120)) }
const count = async () => (await call('GET', '/sales?limit=500', { token: tk })).json.length
const lastSale = async () => (await call('GET', '/sales?limit=1', { token: tk })).json[0]
const detail = async (id) => (await call('GET', '/sales/' + id, { token: tk })).json
const prod = (await call('GET', '/products?q=', { token: tk })).json.find((p) => Number(p.price) > 1000 && Number(p.stock) > 5)

console.log('== API: doble envío simultáneo y verificación por clave')
const key = 'k-' + Date.now() + '-abc'
const body = { customerId: null, items: [{ productId: prod.id, qty: 1, discount: 0 }], payments: [{ method: 'cash', amount: Number(prod.price) }], idempotencyKey: key, allowNoStock: true, receipt: 'invoice', email: '' }
let n0 = await count()
const [r1, r2] = await Promise.all([call('POST', '/sales', { token: tk, body }), call('POST', '/sales', { token: tk, body })])
ok('dos toques simultáneos = una sola venta', (await count()) === n0 + 1 && r1.json.id === r2.json.id, `${r1.status} ${r2.status}`)
const dupResp = [r1, r2].find((r) => r.json.duplicate)
ok('la respuesta repetida trae la factura', !!dupResp?.json.invoice?.id, JSON.stringify(dupResp?.json.invoice))
const d1 = await detail(r1.json.id)
ok('una sola factura para la venta', d1.invoices.length === 1)
let bk = await call('GET', '/sales/by-key/' + key, { token: tk })
ok('by-key encuentra la venta con factura', bk.json.found && bk.json.sale.id === r1.json.id && !!bk.json.sale.invoice, bk.text.slice(0, 200))
bk = await call('GET', '/sales/by-key/no-existe-123456', { token: tk })
ok('by-key de clave inexistente = found:false', bk.status === 200 && bk.json.found === false)
const tkAdmin = await login('admin', 'admin1234')
bk = await call('GET', '/sales/by-key/' + key, { token: tkAdmin })
ok('by-key no muestra ventas de otro usuario', bk.json.found === false)
bk = await call('GET', '/sales/by-key/' + key, { token: await login('deposito', 'deposito1234') })
ok('depósito sin permiso → 403', bk.status === 403)

const b = await chromium.launch({ executablePath: '/root/.cache/ms-playwright/chromium-1187/chrome-linux/chrome', args: ['--no-sandbox'] })
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 })
await ctx.addInitScript(([t, u]) => { localStorage.setItem('samantha.token', t); localStorage.setItem('samantha.user', u) }, [tk, JSON.stringify(me.user ?? me)])
const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message))
let posts = 0; p.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/sales') posts++ })

async function cartWithInvoice() {
  await p.goto(BASE + '/pos', { waitUntil: 'networkidle' }); await p.waitForTimeout(800)
  await p.locator('.pos-product').first().tap(); await p.waitForTimeout(300)
  const inv = p.getByRole('button', { name: /Factura electrónica/ }); await inv.scrollIntoViewIfNeeded(); await inv.tap(); await p.waitForTimeout(200)
}
async function openReview() { const btn = p.locator('.pos-charge'); await btn.scrollIntoViewIfNeeded(); await p.waitForTimeout(400); await btn.tap(); await p.waitForTimeout(400) }

console.log('== 1. Señal lenta (4 s) + toques repetidos: pantalla de espera y una sola venta')
await p.route('**/api/sales', async (route) => { if (route.request().method() !== 'POST') return route.continue(); await new Promise((r) => setTimeout(r, 4000)); route.continue() })
await cartWithInvoice(); await openReview()
const confirm = p.getByRole('button', { name: 'Confirmar, cobrar y facturar' })
ok('botón del resumen dice cobrar y facturar', await confirm.isVisible())
n0 = await count(); posts = 0
await confirm.tap()
await p.waitForTimeout(300)
ok('aparece la pantalla «Registrando…»', await p.locator('.pos-processing').isVisible())
await p.screenshot({ path: 'b-processing.png' })
for (let i = 0; i < 5; i++) await p.mouse.click(195, 700).catch(() => {}) // toques nerviosos
await p.waitForTimeout(1500)
ok('pasa a «Emitiendo la factura…»', (await p.locator('.pos-processing').innerText()).includes('factura electrónica'))
await p.locator('.pos-done').waitFor({ timeout: 15000 })
ok('un solo pedido de cobro enviado', posts === 1, 'posts=' + posts)
ok('una sola venta nueva', (await count()) === n0 + 1)
let done = await p.locator('.pos-done').innerText()
const v1 = await lastSale()
ok('confirmación con número de venta', done.includes(`Venta ${v1.number} registrada`), done)
ok('confirmación con factura aprobada', /Factura .+ aprobada por SET/.test(done), done)
ok('ofrece Imprimir factura y Nueva venta', (await p.locator('.pos-done').getByRole('button', { name: /Imprimir factura/ }).count()) === 1 && (await p.getByRole('button', { name: 'Nueva venta' }).count()) === 1)
await p.screenshot({ path: 'b-done.png' })
await p.getByRole('button', { name: 'Nueva venta' }).tap(); await p.waitForTimeout(300)
ok('carrito vacío para la próxima', (await p.locator('.pos-cart-line').count()) === 0 && (await p.locator('.pos-done').count()) === 0)
await p.unroute('**/api/sales')

console.log('== 2. La venta llega al servidor pero la respuesta se pierde (3 veces)')
await p.route('**/api/sales', async (route) => { if (route.request().method() !== 'POST') return route.continue(); await route.fetch(); route.abort('connectionreset') })
await cartWithInvoice(); await openReview(); n0 = await count(); posts = 0
await p.getByRole('button', { name: 'Confirmar, cobrar y facturar' }).tap()
await p.waitForTimeout(1200)
ok('avisa que reintenta sin duplicar', (await p.locator('.pos-processing').innerText()).includes('reintentando'))
await p.unroute('**/api/sales')
await p.locator('.pos-done').waitFor({ timeout: 20000 }).catch(() => {})
done = await p.locator('.pos-done').innerText().catch(() => '')
ok('el reintento confirma la venta ya registrada', done.includes('Ya estaba registrada') && /aprobada por SET/.test(done), done)
ok('sigue siendo una sola venta', (await count()) === n0 + 1)
await p.getByRole('button', { name: 'Nueva venta' }).tap().catch(() => {})

console.log('== 3. Sin señal todos los intentos, pero la venta SÍ llegó: verificar')
await p.route('**/api/sales', async (route) => { if (route.request().method() !== 'POST') return route.continue(); await route.fetch(); route.abort('connectionreset') })
await p.route('**/api/sales/by-key/**', (route) => route.abort('internetdisconnected'))
await cartWithInvoice(); await openReview(); n0 = await count()
await p.getByRole('button', { name: 'Confirmar, cobrar y facturar' }).tap()
await p.locator('.pos-unsure').waitFor({ timeout: 20000 })
await p.waitForTimeout(500)
let un = await p.locator('.pos-unsure').innerText()
ok('dice que no pudo confirmar y que NO cargue de nuevo', un.includes('No pudimos confirmar') && un.includes('No la cargues de nuevo'), un)
await p.screenshot({ path: 'b-unsure.png' })
ok('el carrito sigue cargado', (await p.locator('.pos-cart-line').count()) === 1)
await p.unroute('**/api/sales'); await p.unroute('**/api/sales/by-key/**')
await p.getByRole('button', { name: 'Verificar ahora' }).tap()
await p.locator('.pos-done').waitFor({ timeout: 10000 }).catch(() => {})
done = await p.locator('.pos-done').innerText().catch(() => '')
ok('verificar: la venta sí se registró y facturó', done.includes('registrada') && done.includes('Ya estaba registrada') && /aprobada/.test(done), done)
ok('una sola venta', (await count()) === n0 + 1)
await p.getByRole('button', { name: 'Nueva venta' }).tap().catch(() => {})

console.log('== 4. Sin señal y la venta NO llegó: lo dice y deja cobrar de nuevo sin duplicar')
await p.route('**/api/sales', (route) => route.request().method() === 'POST' ? route.abort('internetdisconnected') : route.continue())
await cartWithInvoice(); await openReview(); n0 = await count(); posts = 0
await p.getByRole('button', { name: 'Confirmar, cobrar y facturar' }).tap()
await p.locator('.pos-unsure').waitFor({ timeout: 20000 })
await p.getByRole('heading', { name: 'La venta NO se registró' }).waitFor({ timeout: 8000 }).catch(() => {})
un = await p.locator('.pos-unsure').innerText()
ok('verifica solo y dice que NO se registró', un.includes('NO se registró') && un.includes('no se vendió ni se facturó'), un)
ok('no hay venta nueva', (await count()) === n0)
await p.screenshot({ path: 'b-notfound.png' })
await p.unroute('**/api/sales')
await p.getByRole('button', { name: 'Cobrar de nuevo' }).tap()
await p.locator('.pos-done').waitFor({ timeout: 10000 }).catch(() => {})
ok('cobrar de nuevo registra una sola venta con factura', (await count()) === n0 + 1 && /aprobada/.test(await p.locator('.pos-done').innerText().catch(() => '')))
await p.getByRole('button', { name: 'Nueva venta' }).tap().catch(() => {})

console.log('== 5. Se cerró la app en pleno cobro: al volver al POS verifica sola')
const k5 = 'k5-' + Date.now() + '-xyz'
const r5 = await call('POST', '/sales', { token: tk, body: { ...body, idempotencyKey: k5 } })
await p.evaluate(([k, t]) => localStorage.setItem('pos.pendingSale', JSON.stringify({ key: k, total: t, at: Date.now() - 60000, invoice: true })), [k5, Number(r5.json.total)])
await p.goto(BASE + '/pos', { waitUntil: 'networkidle' })
await p.locator('.pos-done').waitFor({ timeout: 8000 }).catch(() => {})
done = await p.locator('.pos-done').innerText().catch(() => '')
ok('al abrir el POS muestra la venta que quedó en el aire', done.includes(`Venta ${r5.json.number} registrada`), done)
ok('la marca de cobro pendiente se borra', (await p.evaluate(() => localStorage.getItem('pos.pendingSale'))) === null)
await p.getByRole('button', { name: 'Nueva venta' }).tap().catch(() => {})
await p.evaluate(() => localStorage.setItem('pos.pendingSale', JSON.stringify({ key: 'nunca-llego-12345', total: 1, at: Date.now() - 60000, invoice: true })))
await p.goto(BASE + '/pos', { waitUntil: 'networkidle' }); await p.waitForTimeout(1500)
ok('si no llegó, avisa que no se registró', (await p.locator('.toast').innerText().catch(() => '')).includes('no se registró'))

console.log('== 6. RUC escrito sin Buscar: el resumen lo dice arriba, no un botón muerto')
await cartWithInvoice()
await p.getByLabel('RUC o cédula').fill('80012345'); await openReview()
const rvText = await p.locator('.pos-review').innerText()
ok('aviso del documento arriba del resumen', rvText.trim().startsWith('Escribiste el documento'), rvText.slice(0, 80))
ok('el botón explica por qué no cobra', (await p.getByRole('button', { name: /Primero aplicá el documento/ }).count()) === 1)
await p.screenshot({ path: 'b-pendingdoc.png' })
await p.getByRole('button', { name: 'Facturar como consumidor final' }).tap(); await p.waitForTimeout(300)
ok('con consumidor final ya deja cobrar', await p.getByRole('button', { name: 'Confirmar, cobrar y facturar' }).isEnabled())
await p.getByRole('button', { name: 'Volver' }).tap()

console.log('== 7. Los avisos de error se ven por encima de las ventanas')
const z = await p.evaluate(() => { const d = document.createElement('div'); d.className = 'toast'; document.body.appendChild(d); const v = getComputedStyle(d).zIndex; d.remove(); return Number(v) })
ok('toast por encima de los modales (z>60)', z > 60, String(z))

console.log('== 8. Venta con ticket sigue igual')
await p.goto(BASE + '/pos', { waitUntil: 'networkidle' }); await p.waitForTimeout(600)
await p.locator('.pos-product').first().tap(); await openReview(); n0 = await count()
await p.getByRole('button', { name: 'Confirmar y cobrar' }).tap()
await p.locator('.pos-done').waitFor({ timeout: 8000 }).catch(() => {})
done = await p.locator('.pos-done').innerText().catch(() => '')
ok('ticket: confirmación sin factura e Imprimir ticket', done.includes('Ticket sin factura') && (await p.getByRole('button', { name: /Imprimir ticket/ }).count()) >= 1, done)
ok('una venta', (await count()) === n0 + 1)

ok('sin errores de JavaScript', errs.length === 0, errs.join(' | '))
await b.close()
process.exit(summary() ? 1 : 0)
