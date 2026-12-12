// Editar precio y costo de un producto desde el celular: nada se pierde al tocar las fotos ni al cerrar sin querer.
// Uso: node product-edit-e2e.mjs <foto.png|jpg>   (contra la copia aislada de testenv.sh + vite en :5199)
import { chromium } from './pw/node_modules/playwright/index.mjs'
import { call, login, ok, summary } from './t-lib.mjs'
const FOTO = process.argv[2]
const BASE = 'http://127.0.0.1:5199'
const tk = await login('admin', 'admin1234')
const b = await chromium.launch({ executablePath: '/root/.cache/ms-playwright/chromium-1187/chrome-linux/chrome', args: ['--no-sandbox'] })
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
await ctx.addInitScript(([t, u]) => { localStorage.setItem('samantha.token', t); localStorage.setItem('samantha.user', u) }, [tk, JSON.stringify({ id: 3, username: 'admin', name: 'Administrador', role: 'owner' })])
const p = await ctx.newPage(); p.on('pageerror', (e) => console.log('ERR', e.message))
const tipear = async (loc, txt) => { await loc.click(); await loc.fill(''); await loc.pressSequentially(txt, { delay: 60 }) }
const prod = async (id) => (await call('GET', '/products/' + id, { token: tk })).json
const dialog = () => p.getByRole('dialog', { name: /cambios sin guardar/ })
const form = () => p.getByRole('dialog', { name: /^Editar:/ })

// Productos de prueba: los cargados con precio 1 / costo 0 (como en producción)
const all = (await call('GET', '/products?pageSize=500', { token: tk })).json
const list = (Array.isArray(all) ? all : all.rows ?? all.items ?? []).filter((x) => Number(x.price) <= 1 && x.kind === 'product')
if (list.length < 5) { console.log('Faltan productos con precio 1 en la copia', list.length); process.exit(1) }
const [A, B, C, D, E] = list

async function abrir(x) {
  await p.goto(BASE + '/products', { waitUntil: 'networkidle' }); await p.waitForTimeout(400)
  await p.getByPlaceholder(/Nombre, código/).first().fill(x.code); await p.waitForTimeout(1200)
  await p.getByRole('button', { name: 'Editar' }).first().click(); await form().waitFor(); await p.waitForTimeout(600)
}
async function precios(costo, precio) {
  await tipear(p.getByLabel(/Precio de venta/i).first(), precio)
  await p.getByRole('tab', { name: /Precios e IVA/ }).click(); await p.waitForTimeout(300)
  await tipear(p.getByLabel(/^Costo/i).first(), costo)
}
const guardar = async () => { await p.getByRole('button', { name: /^Guardar$/ }).click(); await p.waitForTimeout(2000) }

console.log(`== 1) Precio y costo, después agregar una foto, después Guardar (${A.name})`)
await abrir(A); const fotosA = (await prod(A.id)).images.length
await precios('15000', '30000')
await p.getByRole('tab', { name: /Imágenes/ }).click(); await p.waitForTimeout(300)
const [ch] = await Promise.all([p.waitForEvent('filechooser'), p.getByText(/Sacá una foto/).first().click()]); await ch.setFiles(FOTO); await p.waitForTimeout(2500)
await p.getByRole('tab', { name: /Precios e IVA/ }).click(); await p.waitForTimeout(300)
ok('después de subir la foto el costo tecleado sigue (15.000)', (await p.getByLabel(/^Costo/i).first().inputValue()) === '15.000', await p.getByLabel(/^Costo/i).first().inputValue())
ok('después de subir la foto el precio tecleado sigue (30.000)', (await p.getByLabel(/Precio de venta/i).first().inputValue()) === '30.000')
await guardar()
let r = await prod(A.id)
ok('se guardó costo 15.000 y precio 30.000', Number(r.cost) === 15000 && Number(r.price) === 30000, `cost=${r.cost} price=${r.price}`)
ok('la foto quedó agregada', r.images.length === fotosA + 1, `${fotosA} → ${r.images.length}`)

console.log('== 2) Precio y costo, después quitar una foto y ordenar, después Guardar')
await abrir(A)
await precios('16000', '32000')
await p.getByRole('tab', { name: /Imágenes/ }).click(); await p.waitForTimeout(300)
await p.getByTitle('Quitar esta foto').last().click(); await p.waitForTimeout(1500)
if (await p.getByRole('button', { name: '←' }).count() > 1) { await p.getByRole('button', { name: '←' }).last().click(); await p.waitForTimeout(1200) }
await guardar()
r = await prod(A.id)
ok('se guardó costo 16.000 y precio 32.000 tras quitar/ordenar fotos', Number(r.cost) === 16000 && Number(r.price) === 32000, `cost=${r.cost} price=${r.price}`)
ok('la foto se quitó', r.images.length === fotosA, `${r.images.length}`)
await abrir(A)
ok('al volver a abrir muestra el precio nuevo (32.000)', (await p.getByLabel(/Precio de venta/i).first().inputValue()) === '32.000')
await p.getByRole('button', { name: 'Cerrar' }).click(); await p.waitForTimeout(400)
ok('sin cambios, la X cierra directo (sin preguntar)', (await form().count()) === 0 && (await dialog().count()) === 0)

console.log(`== 3) Tocar la X con cambios sin guardar → pregunta; «Cancelar» vuelve al formulario (${B.name})`)
await abrir(B)
await precios('20000', '45000')
await p.getByRole('button', { name: 'Cerrar' }).first().click(); await p.waitForTimeout(400)
ok('aparece «Hay cambios sin guardar»', (await dialog().count()) === 1)
await dialog().getByRole('button', { name: 'Cancelar' }).click(); await p.waitForTimeout(300)
ok('el formulario sigue abierto con lo tecleado', (await form().count()) === 1 && (await p.getByLabel(/^Costo/i).first().inputValue()) === '20.000')
await guardar()
r = await prod(B.id)
ok('se guardó costo 20.000 y precio 45.000', Number(r.cost) === 20000 && Number(r.price) === 45000, `cost=${r.cost} price=${r.price}`)

console.log(`== 4) Cancelar con cambios → «Salir sin guardar» no guarda (${C.name})`)
await abrir(C)
await precios('9000', '18000')
await p.getByRole('button', { name: /^Cancelar$/ }).click(); await p.waitForTimeout(400)
ok('pregunta antes de salir', (await dialog().count()) === 1)
await dialog().getByRole('button', { name: 'Salir sin guardar' }).click(); await p.waitForTimeout(500)
r = await prod(C.id)
ok('se cerró y no cambió nada', (await form().count()) === 0 && Number(r.price) === Number(C.price), `price=${r.price}`)

console.log('== 5) Tocar afuera del formulario con cambios → también pregunta')
await abrir(C)
await tipear(p.getByLabel(/Precio de venta/i).first(), '18000')
await p.mouse.click(5, 5); await p.waitForTimeout(400)
ok('tocar afuera no pierde los cambios: pregunta', (await dialog().count()) === 1 || (await form().count()) === 1)
if (await dialog().count()) await dialog().getByRole('button', { name: 'Cancelar' }).click()
await guardar()
r = await prod(C.id)
ok('se guardó precio 18.000', Number(r.price) === 18000, `price=${r.price}`)

console.log(`== 6) Costo + margen 50% calcula el precio y se guarda (${D.name})`)
await abrir(D)
await p.getByRole('tab', { name: /Precios e IVA/ }).click(); await p.waitForTimeout(300)
await tipear(p.getByLabel(/^Costo/i).first(), '10000')
await tipear(p.getByLabel(/Margen sobre costo/i), '50'); await p.waitForTimeout(1200)
const shown = await p.getByLabel(/Precio de venta/i).first().inputValue()
await guardar()
r = await prod(D.id)
ok('costo 10.000 y precio calculado con margen guardados', Number(r.cost) === 10000 && Number(r.price) > 10000 && r.price.toLocaleString?.() !== undefined && Number(shown.replace(/\./g, '')) === Number(r.price), `cost=${r.cost} price=${r.price} pantalla=${shown}`)

console.log(`== 7) Cambiar una foto («Cambiar») después de teclear el precio (${E.name})`)
await abrir(E)
await precios('5000', '12000')
await p.getByRole('tab', { name: /Imágenes/ }).click(); await p.waitForTimeout(300)
const [ch2] = await Promise.all([p.waitForEvent('filechooser'), p.getByText(/Sacá una foto/).first().click()]); await ch2.setFiles(FOTO); await p.waitForTimeout(2000)
const [ch3] = await Promise.all([p.waitForEvent('filechooser'), p.getByTitle('Cambiar por otra foto').first().click()]); await ch3.setFiles(FOTO); await p.waitForTimeout(2500)
await guardar()
r = await prod(E.id)
ok('se guardó costo 5.000 y precio 12.000 tras cambiar la foto', Number(r.cost) === 5000 && Number(r.price) === 12000, `cost=${r.cost} price=${r.price}`)

console.log('== 8) Historial: cada cambio de precio quedó registrado')
const h = (await call('GET', `/products/${A.id}/history`, { token: tk })).json
ok('el historial de precios muestra 1 → 30.000 → 32.000', h.prices.some((x) => Number(x.new_value) === 30000) && h.prices.some((x) => Number(x.new_value) === 32000))

await b.close()
process.exit(summary() ? 1 : 0)
