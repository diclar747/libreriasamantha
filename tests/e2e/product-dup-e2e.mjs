// Producto con nombre repetido: al crear o renombrar con un nombre que ya existe, avisa antes de guardar
// (dos productos iguales se confunden en la caja y el stock se descuenta del equivocado).
import { chromium } from './pw/node_modules/playwright/index.mjs'
import { call, login, ok, summary } from './t-lib.mjs'
const BASE = 'http://127.0.0.1:5199'
const tk = await login('admin', 'admin1234')
const all = (await call('GET', '/products?q=', { token: tk })).json.filter((x) => x.kind === 'product' && Number(x.price) > 1000)
const X = all[0], Y = all[1]
const count = async (name) => (await call('GET', '/products?q=' + encodeURIComponent(name), { token: tk })).json.filter((p) => p.name.trim().toLowerCase() === name.trim().toLowerCase()).length
const b = await chromium.launch({ executablePath: '/root/.cache/ms-playwright/chromium-1187/chrome-linux/chrome', args: ['--no-sandbox'] })
const ctx = await b.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true })
await ctx.addInitScript(([t, u]) => { localStorage.setItem('samantha.token', t); localStorage.setItem('samantha.user', u) }, [tk, JSON.stringify({ id: 3, username: 'admin', name: 'Administrador', role: 'owner' })])
const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message))
const warn = () => p.getByRole('dialog', { name: /Ya exist/ })

async function nuevo(nombre) {
  await p.goto(BASE + '/products', { waitUntil: 'networkidle' }); await p.waitForTimeout(400)
  await p.getByRole('button', { name: 'Nuevo producto' }).click(); await p.waitForTimeout(500)
  await p.getByPlaceholder('Como lo va a ver el cliente').fill(nombre)
  await p.getByLabel(/Precio de venta/i).first().fill('45000')
  await p.getByRole('button', { name: /^Guardar$/ }).click(); await p.waitForTimeout(1500)
}
console.log('== 1) Nuevo producto con el mismo nombre (otra mayúscula y espacios)')
const n0 = await count(X.name)
await nuevo('  ' + X.name.toUpperCase() + ' ')
ok('aparece el aviso «Ya existe…»', await warn().isVisible())
const txt = await warn().innerText().catch(() => '')
ok('muestra el código y el stock del existente', txt.includes(X.code) && /stock/.test(txt), txt.slice(0, 200))
ok('explica qué hacer si es el mismo o si es otro modelo', /mismo producto/.test(txt) && /otro modelo/.test(txt))
await warn().getByRole('button', { name: 'Cancelar' }).click(); await p.waitForTimeout(600)
ok('Cancelar no crea nada y deja el formulario abierto', (await count(X.name)) === n0 && await p.getByRole('dialog', { name: 'Nuevo producto' }).isVisible())
await p.getByPlaceholder('Como lo va a ver el cliente').fill(X.name + ' prueba variante rosa ' + Date.now())
await p.getByRole('button', { name: /^Guardar$/ }).click(); await p.waitForTimeout(1500)
ok('con un nombre distinto guarda sin preguntar', (await warn().count()) === 0 && (await p.getByRole('dialog', { name: 'Nuevo producto' }).count()) === 0)

console.log('== 2) «Guardar igual» lo crea (por si de verdad hace falta)')
const dupName = 'Prueba duplicado ' + Date.now()
await nuevo(dupName); ok('el primero se crea sin aviso', (await warn().count()) === 0 && (await count(dupName)) === 1)
await nuevo(dupName); ok('el segundo avisa', await warn().isVisible())
await warn().getByRole('button', { name: 'Guardar igual' }).click(); await p.waitForTimeout(1500)
ok('Guardar igual lo crea', (await count(dupName)) === 2)

console.log('== 3) Renombrar un producto con el nombre de otro')
await p.goto(BASE + '/products', { waitUntil: 'networkidle' }); await p.waitForTimeout(400)
await p.getByPlaceholder(/Nombre, código/).first().fill(Y.code); await p.waitForTimeout(1200)
await p.getByRole('button', { name: 'Editar' }).first().click(); await p.waitForTimeout(800)
await p.getByRole('button', { name: /^Guardar$/ }).click(); await p.waitForTimeout(1500)
ok('guardar sin cambiar el nombre no pregunta', (await warn().count()) === 0)
await p.getByPlaceholder(/Nombre, código/).first().fill(Y.code); await p.waitForTimeout(1200)
await p.getByRole('button', { name: 'Editar' }).first().click(); await p.waitForTimeout(800)
await p.getByPlaceholder('Como lo va a ver el cliente').fill(X.name)
await p.getByRole('button', { name: /^Guardar$/ }).click(); await p.waitForTimeout(1200)
ok('renombrar con el nombre de otro avisa', await warn().isVisible())
await warn().getByRole('button', { name: 'Cancelar' }).click(); await p.waitForTimeout(400)
ok('Cancelar no cambia el nombre', (await call('GET', '/products/' + Y.id, { token: tk })).json.name === Y.name)
ok('sin errores de pantalla', errs.length === 0, errs.join(' | '))
await b.close()
process.exit(summary() ? 1 : 0)
