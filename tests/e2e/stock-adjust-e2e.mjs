// Ajustar stock desde Productos: "Cuántas hay" deja el total contado; "Sumar o restar" suma/resta.
// Uso: node stock-adjust-e2e.mjs   (contra la copia aislada de testenv.sh + vite en :5199)
import { chromium } from './pw/node_modules/playwright/index.mjs'
import { call, login, ok, summary } from './t-lib.mjs'
const BASE = 'http://127.0.0.1:5199'
const SHOTS = process.env.SHOTS ?? '.'
const tk = await login('admin', 'admin1234')
const b = await chromium.launch({ executablePath: '/root/.cache/ms-playwright/chromium-1187/chrome-linux/chrome', args: ['--no-sandbox'] })
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
await ctx.addInitScript(([t, u]) => { localStorage.setItem('samantha.token', t); localStorage.setItem('samantha.user', u) }, [tk, JSON.stringify({ id: 3, username: 'admin', name: 'Administrador', role: 'owner' })])
const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message))
const all = (await call('GET', '/products?pageSize=500', { token: tk })).json
const list = (Array.isArray(all) ? all : all.rows ?? all.items ?? []).filter((x) => x.kind === 'product' && Number(x.reserved ?? 0) === 0)
const X = list.find((x) => /Taza Mujer Virtuosa/i.test(x.name)) ?? list[0]
const stock = async () => Number((await call('GET', '/products/' + X.id, { token: tk })).json.stock)
const start = await stock()
console.log('Producto', X.id, X.name, 'stock', start)

async function abrir() {
  await p.goto(BASE + '/products', { waitUntil: 'networkidle' }); await p.waitForTimeout(400)
  await p.getByPlaceholder(/Nombre, código/).first().fill(X.code); await p.waitForTimeout(1200)
  await p.getByRole('button', { name: 'Ajustar' }).first().click()
  return p.getByRole('dialog', { name: /^Stock de/ })
}
let d = await abrir()
ok('muestra el stock actual', (await d.textContent()).includes(`Ahora el sistema tiene ${start}`))
ok('por defecto "Cuántas hay"', (await d.getByRole('radio', { name: /Cuántas hay/ }).getAttribute('aria-checked')) === 'true')
ok('motivo precargado', (await d.getByLabel('Motivo').inputValue()) === 'Conteo físico')
await d.getByLabel(/Cantidad que hay en total/).fill('11')
ok('vista previa del total', (await d.textContent()).includes(`Va a quedar en 11 (${11 - start > 0 ? '+' : ''}${11 - start})`))
await p.screenshot({ path: SHOTS + '/stock-count.png' })
await d.getByRole('button', { name: 'Guardar stock' }).click(); await p.waitForTimeout(900)
ok('contó 11 → queda 11 (no suma)', (await stock()) === 11, String(await stock()))

d = await abrir()
await d.getByRole('radio', { name: /Sumar o restar/ }).click()
ok('motivo vacío al cambiar a sumar', (await d.getByLabel('Motivo').inputValue()) === '')
await d.getByLabel(/Unidades/).fill('2'); await d.getByLabel('Motivo').fill('Llegó mercadería')
ok('vista previa al sumar', (await d.textContent()).includes('Va a quedar en 13 (+2)'))
await p.screenshot({ path: SHOTS + '/stock-delta.png' })
await d.getByRole('button', { name: 'Guardar stock' }).click(); await p.waitForTimeout(900)
ok('sumar 2 → 13', (await stock()) === 13)

d = await abrir()
await d.getByLabel(/Cantidad que hay en total/).fill('13')
ok('mismo total → queda igual', (await d.textContent()).includes('Queda igual'))
await d.getByRole('button', { name: 'Confirmar' }).click(); await p.waitForTimeout(900)
ok('sin movimiento nuevo', (await stock()) === 13)

d = await abrir()
await d.getByLabel(/Cantidad que hay en total/).fill('0')
await d.getByRole('button', { name: 'Guardar stock' }).click(); await p.waitForTimeout(900)
ok('contó 0 → 0', (await stock()) === 0)

const h = (await call('GET', `/products/${X.id}/history`, { token: tk })).json
const last = (h?.movements ?? []).slice(0, 3).map((m) => `${m.type}:${m.qty}`)
console.log('movimientos', last.join(' '))
ok('historial en orden', last.join(' ') === 'count:-13 adjustment:2 ' + `count:${11 - start}`)
await p.goto(BASE + '/products', { waitUntil: 'networkidle' })
ok('sin errores JS', errs.length === 0, errs.join(' | '))
await b.close(); process.exit(summary() ? 1 : 0)
