// Pantalla de WhatsApp y compra en la tienda, en navegador. Usa la copia y el Winsap simulado; wa.me está interceptado.
import { chromium } from './pw/node_modules/playwright/index.mjs'
import { call, login, ok, summary } from './t-lib.mjs'
const WEB = 'http://127.0.0.1:5199', SHOTS = process.env.SHOTS, MODE = process.argv[2] ?? 'todo'
const ctl = (p, b = {}) => fetch(`http://127.0.0.1:3098/_ctl/${p}`, { method: 'POST', body: JSON.stringify(b) }).then((r) => r.json())
const token = await login('admin', 'admin1234'), A = (m, p, body) => call(m, p, { token, body })
const user = (await A('GET', '/me')).json
const tag = String(Date.now()).slice(-5) + ({ pc: '1', movil: '2', chat: '3', tienda: '4' }[MODE] ?? '5')
const curioso = 'Curioso ' + tag
const browser = await chromium.launch({ executablePath: '/root/.cache/ms-playwright/chromium-1187/chrome-linux/chrome', args: ['--no-sandbox'] })
const errors = []
async function page(opts, logged = true) {
  const ctx = await browser.newContext({ locale: 'es-PY', ...opts })
  await ctx.route(/^https:\/\/(wa\.me|winsap)/, (r) => r.fulfill({ contentType: 'text/html', body: '<title>WhatsApp simulado</title>ok' }))
  if (logged) await ctx.addInitScript(([t, u]) => { localStorage.setItem('samantha.token', t); localStorage.setItem('samantha.user', JSON.stringify(u)) }, [token, user])
  const p = await ctx.newPage()
  p.on('pageerror', (e) => errors.push(e.message)); p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|WebSocket|ServiceWorker/i.test(m.text())) errors.push(m.text()) })
  return p
}
const shot = (p, n) => SHOTS && p.screenshot({ path: `${SHOTS}/wa-${n}.png` })
const products = (await call('GET', '/shop/products?limit=50')).json, prod = (products.items ?? products).find((p) => p.availability !== 'out')
const city = (await call('GET', '/shop/cities')).json[0]
const order = async (phone, name) => (await call('POST', '/shop/orders', { body: { customer: { name, phone, email: 'prueba@example.com' }, items: [{ productId: prod.id, qty: 2 }], delivery: { method: 'delivery', cityId: city.id, address: 'Calle 1 nro 234' }, paymentMethod: 'cod' } })).json.order

const wide = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)
async function checkout(p, touch) {
  const L = touch ? 'teléfono' : 'computadora', opened = []
  p.context().on('request', (r) => { if (/wa\.me|whatsapp\.com/.test(r.url())) opened.push(r.url()) }); p.context().on('page', (x) => opened.push('pestaña ' + x.url()))
  await p.addInitScript((c) => { if (!sessionStorage.getItem('x')) { localStorage.setItem('samantha.cart', c); sessionStorage.setItem('x', '1') } }, JSON.stringify([{ id: prod.id, name: prod.name, price: prod.price, qty: 2, max: 9 }]))
  await p.goto(WEB + '/tienda/checkout'); await p.getByRole('heading', { name: 'Finalizar compra' }).waitFor({ timeout: 15000 })
  const phone = '0972' + tag.slice(0, 5) + (touch ? 1 : 2)
  await p.getByLabel('Nombre y apellido').fill('Clara Web Ñandú'); await p.getByLabel('Teléfono / WhatsApp').fill(phone); await p.getByLabel(/Correo electrónico/).fill(`clara${tag}${touch ? 'm' : 'p'}@example.com`)
  if (touch) { // teléfono: delivery contra entrega; computadora: retiro por transferencia
    await p.locator('select').filter({ hasText: 'Itapúa' }).first().selectOption({ label: 'Itapúa' }); await p.locator('select').filter({ hasText: 'Elegir ciudad' }).first().selectOption({ index: 1 })
    await p.getByLabel(/^Barrio$/).fill('San Roque'); await p.getByLabel(/Calle y número/).fill('Mcal. López 1234'); await p.getByText(/Pago contra entrega/).click()
  } else { await p.locator('label', { hasText: /^Entrega/ }).locator('select').selectOption('pickup'); await p.getByLabel(/Transferencia bancaria/).check() }
  ok(L + ': ya no anuncia que se abre WhatsApp', !(await p.getByText(/se abre tu WhatsApp/).count()))
  await p.getByRole('button', { name: 'Confirmar pedido' }).click()
  await p.waitForURL(/\/tienda\/gracias\/P-/, { timeout: 15000 }); await p.getByRole('heading', { name: '¡Gracias por tu pedido, Clara!' }).waitFor()
  const url = new URL(p.url()), num = url.pathname.split('/').pop(), code = url.searchParams.get('token')
  await p.getByText(`Te mandamos el detalle por WhatsApp al ${phone}`).waitFor({ timeout: 30000 }).then(() => ok(L + ': dice que el detalle salió, cuando salió', true), () => ok(L + ': dice que el detalle salió, cuando salió', false))
  const text = await p.locator('.op').innerText(), o = (await A('GET', '/orders?q=' + num)).json[0]
  ok(L + ': resumen con producto, cantidad y total', text.includes(prod.name) && /2 × Gs\./.test(text) && text.includes('Gs. ' + Number(o.total).toLocaleString('es-PY')), text)
  ok(L + ': muestra el estado y los pasos', /Pendiente/.test(text) && await p.locator('.acc-progress li').count() === (touch ? 6 : 5) && await p.locator('.acc-progress li.current').count() === 1)
  ok(L + ': no abrió WhatsApp ni otra pestaña', !opened.length, opened.join())
  ok(L + ': arriba de todo y sin desborde', await wide(p) && await p.evaluate(() => scrollY) === 0); await shot(p, touch ? 'm-gracias' : 'gracias'); if (SHOTS) await p.screenshot({ path: `${SHOTS}/wa-${touch ? 'm-' : ''}gracias-full.png`, fullPage: true })
  if (touch) {
    await A('POST', `/orders/${o.id}/confirm`, {}); await A('POST', `/orders/${o.id}/delivery`, { status: 'preparing' })
    await p.locator('.acc-progress li.current', { hasText: 'En preparación' }).waitFor({ timeout: 12000 }).then(() => ok('el estado cambia solo cuando lo mueve el negocio', true), () => ok('el estado cambia solo cuando lo mueve el negocio', false))
    await A('POST', `/orders/${o.id}/delivery`, { status: 'ready' }); await A('POST', `/orders/${o.id}/delivery`, { status: 'dispatched' })
    await p.goto(WEB + '/tienda/pedido'); const row = p.locator('.op-row', { hasText: num }); await row.getByText('Enviado / En camino').waitFor()
    ok('sin cuenta, «Mis pedidos» lo recuerda y dice que va en camino', true); ok('la lista entra en la pantalla', await wide(p)); await shot(p, 'm-mis-pedidos')
    await row.click(); await p.getByRole('heading', { name: 'Pedido ' + num }).waitFor(); await p.locator('.acc-progress li.current', { hasText: 'Enviado' }).waitFor(); ok('se abre el seguimiento', await wide(p)); await shot(p, 'm-seguimiento')
    await p.goto(WEB + `/tienda/pedido/${num}?token=otro`); await p.getByText('No encontramos ese pedido').waitFor(); ok('con un código equivocado no muestra nada', !(await p.getByText('Clara').count()))
    return
  }
  ok('se ven las cuentas y el importe para transferir', await p.getByText('Falta un paso').isVisible() && await p.locator('.acc-bank').count() > 0)
  await p.locator('.op-pay input[type=file]').setInputFiles('avatar.jpg'); await p.getByRole('button', { name: 'Enviar comprobante' }).click(); await p.getByRole('heading', { name: 'Recibimos tu comprobante' }).waitFor({ timeout: 12000 }); ok('sube el comprobante desde la misma página', true)
  await p.getByRole('button', { name: 'Crear mi cuenta' }).click(); await p.getByRole('heading', { name: 'Crear tu cuenta' }).waitFor()
  ok('la cuenta viene con los datos del pedido', await p.getByLabel('Nombre', { exact: true }).inputValue() === 'Clara' && await p.getByLabel('Apellido').inputValue() === 'Web Ñandú' && await p.getByLabel('Correo electrónico').inputValue() === `clara${tag}p@example.com` && await p.getByLabel(/Teléfono/).inputValue() === phone); await shot(p, 'crear-cuenta')
  await p.getByLabel('Contraseña', { exact: true }).fill('prueba1234'); await p.getByLabel('Repetir contraseña').fill('prueba1234'); await p.getByRole('button', { name: 'Crear cuenta' }).click()
  await p.waitForURL(new RegExp('/tienda/cuenta/pedidos/' + num), { timeout: 15000 }); await p.getByRole('heading', { name: 'Pedido ' + num }).waitFor(); ok('el pedido queda guardado en la cuenta nueva', true)
  await p.waitForTimeout(600); ok('la cuenta ya no pide mandarlo por WhatsApp', !(await p.getByText('Enviar por WhatsApp').count())); await shot(p, 'cuenta-pedido')
  await p.goto(WEB + '/tienda/cuenta/pedidos'); await p.locator('.acc-order', { hasText: num }).waitFor(); ok('y aparece en «Mis pedidos»', true)
  // otra persona con su cuenta no puede quedarse con el pedido, ni con el código
  const other = (await call('POST', '/shop/account/register', { body: { firstName: 'Otro', lastName: 'Cliente', email: `otro${tag}@example.com`, password: 'prueba1234', confirm: 'prueba1234' } })).json.token, claim = (n, t) => call('POST', `/shop/account/orders/${n}/claim`, { token: other, body: { token: t } })
  ok('otra cuenta no puede tomarlo', (await claim(num, code)).status === 409 && (await claim(num, 'inventado')).status === 404 && (await call('POST', `/shop/account/orders/${num}/claim`, { body: { token: code } })).status === 401)
  // ya con cuenta, una compra nueva también termina en «gracias» y de ahí va al pedido de la cuenta
  await p.evaluate((c) => localStorage.setItem('samantha.cart', c), JSON.stringify([{ id: prod.id, name: prod.name, price: prod.price, qty: 1, max: 9 }])); await p.goto(WEB + '/tienda/checkout')
  await p.getByText('Comprás como').waitFor(); await p.locator('label', { hasText: /^Entrega/ }).locator('select').selectOption('pickup'); await p.getByLabel(/Transferencia bancaria/).check(); await p.getByRole('button', { name: 'Confirmar pedido' }).click()
  await p.getByRole('heading', { name: '¡Gracias por tu pedido, Clara!' }).waitFor({ timeout: 15000 }); await p.getByRole('button', { name: 'Ver en mi cuenta' }).click(); await p.waitForURL(/\/tienda\/cuenta\/pedidos\/P-/); ok('con cuenta: gracias y «Ver en mi cuenta»', !opened.length, opened.join())
}

const wa = (a, b = {}) => fetch('http://127.0.0.1:3097/' + a, { method: 'POST', body: JSON.stringify(b) }).then((r) => r.json())
const incoming = (phone, name, text) => wa('msg', { jid: phone + '@s.whatsapp.net', name, text })
const col = (p, l) => p.locator('.wa-col', { has: p.getByRole('heading', { name: l, exact: true }) })
const card = (p, l, t) => col(p, l).locator('.wa-card', { hasText: t })
// Arrastra como una persona: toma la tarjeta, la lleva de a poco y la suelta en la columna (o sobre otra tarjeta).
async function drag(p, from, t, to, over) {
  await card(p, from, t).scrollIntoViewIfNeeded(); await p.waitForTimeout(200)
  const a = await card(p, from, t).locator('.wa-card-name').boundingBox(); await p.mouse.move(a.x + 20, a.y + 10); await p.mouse.down(); await p.mouse.move(a.x + 34, a.y + 16, { steps: 4 })
  const h = await col(p, to).locator('header').boundingBox(), z = over ? await over.boundingBox() : null
  await p.mouse.move(z ? z.x + 30 : h.x + 60, z ? z.y + 8 : h.y + 30, { steps: 14 }); await p.waitForTimeout(250); await p.mouse.move(z ? z.x + 32 : h.x + 64, z ? z.y + 10 : h.y + 34, { steps: 3 }); await p.waitForTimeout(150)
}
const connect = async () => { if ((await A('GET', '/whatsapp/status')).json.provider !== 'qr') await A('PUT', '/whatsapp/provider', { provider: 'qr' }); for (let i = 0; i < 20 && !(await A('GET', '/whatsapp/status')).json.connected; i++) { if ((await A('POST', '/whatsapp/qr')).json.qr) await wa('scan', { number: '595984462962' }); await new Promise((r) => setTimeout(r, 700)) } }

// Uso: node whatsapp-ui-e2e.mjs [pc|chat|movil|conexion|tienda]. «conexion» cambia de número: va sola, las otras pueden ir a la vez.
if (['pc', 'chat', 'movil', 'tienda', 'todo'].includes(MODE)) await connect()
if (MODE === 'pc' || MODE === 'todo') {
  console.log('\nTablero')
  const n1 = await order('0973' + tag, 'Rosa Benítez'), n3 = await order('0976' + tag, 'Omar Acosta')
  await incoming('595973' + tag, 'Rosa', 'Hola, quería confirmar mi pedido'); await incoming('595974' + tag, curioso, '¿Hasta qué hora atienden?')
  const p = await page({ viewport: { width: 1600, height: 950 } }); await p.goto(WEB + '/whatsapp'); await card(p, 'En espera', n1.number).waitFor()
  const stage = async (o) => (await A('GET', '/orders/' + o.id)).json
  ok('columnas de fábrica, con Cancelado', (await p.locator('.wa-col h3').allTextContents()).join() === 'En espera,Pendiente,Procesando,Enviado,Completado,Cancelado')
  await card(p, 'En espera', n1.number).locator('.wa-unread').waitFor({ timeout: 9000 }); ok('la tarjeta muestra el mensaje y el sin leer', (await card(p, 'En espera', n1.number).textContent()).includes('confirmar mi pedido'))
  ok('la página no desborda', await wide(p)); await p.waitForTimeout(2500); await shot(p, 'tablero')
  const box0 = await card(p, 'En espera', n1.number).boundingBox(); await p.mouse.move(box0.x + 40, box0.y + 30)
  await incoming('595974' + tag, curioso, 'Hola??'); for (let i = 0; i < 8; i++) { await p.waitForTimeout(850); await p.mouse.move(box0.x + 40 + i, box0.y + 30) }
  ok('un mensaje nuevo no mueve las tarjetas mientras se usa el tablero', (await p.getByText('Hola??').count()) > 0 && Math.abs((await card(p, 'En espera', n1.number).boundingBox()).y - box0.y) < 2)
  await drag(p, 'En espera', n1.number, 'Procesando'); ok('al arrastrar se marca la columna de destino', await col(p, 'Procesando').evaluate((e) => e.classList.contains('over'))); await shot(p, 'arrastre'); await p.mouse.up()
  await p.locator('.wa-undo').waitFor(); ok('se puede saltear columnas: confirma y prepara de verdad', (await stage(n1)).delivery_status === 'preparing' && await card(p, 'Procesando', n1.number).isVisible()); await shot(p, 'deshacer')
  await p.getByRole('button', { name: 'Deshacer' }).click(); await p.getByText('Deshecho: el mensaje no salió').waitFor(); await card(p, 'En espera', n1.number).waitFor(); ok('Deshacer la devuelve y frena el mensaje', !(await stage(n1)).confirmed_at)
  await drag(p, 'En espera', n1.number, 'Pendiente'); await p.mouse.up(); await p.locator('.wa-undo').waitFor(); await drag(p, 'En espera', n3.number, 'Pendiente', card(p, 'Pendiente', n1.number)); await p.mouse.up(); await p.waitForTimeout(1500)
  const top = async () => (await card(p, 'Pendiente', n3.number).boundingBox()).y < (await card(p, 'Pendiente', n1.number).boundingBox()).y
  ok('se suelta en el lugar elegido de la columna', await top()); await p.reload(); await card(p, 'Pendiente', n3.number).waitFor(); ok('y queda así al recargar', await top())
  await p.mouse.move(5, 5); await drag(p, 'Pendiente', n1.number, 'Pendiente', card(p, 'Pendiente', n3.number)); await p.mouse.up(); await p.waitForTimeout(1500); ok('se ordena dentro de la misma columna', !(await top()) && (await stage(n1)).delivery_status === 'pending')
  await drag(p, 'Pendiente', n1.number, 'Enviado'); await p.mouse.up(); await p.getByRole('dialog', { name: /Enviar el pedido/ }).waitFor(); await p.getByLabel(/Repartidor/).fill('Moto Juan'); await p.getByRole('button', { name: 'Marcar como enviado' }).click()
  await card(p, 'Enviado', n1.number).waitFor(); await p.locator('.wa-undo').waitFor(); const d = await stage(n1); ok('enviar registra el despacho', d.delivery_status === 'dispatched' && d.carrier === 'Moto Juan')
  await drag(p, 'Enviado', n1.number, 'Procesando'); await p.mouse.up(); await p.getByRole('dialog', { name: /Volver atrás/ }).getByRole('button', { name: 'Cancelar' }).click(); await p.waitForTimeout(900); ok('volver atrás desde Enviado pregunta; al cancelar no se mueve', await card(p, 'Enviado', n1.number).isVisible())
  await drag(p, 'Enviado', n1.number, 'Completado'); await p.mouse.up(); await p.getByText(/se registra el cobro/).waitFor(); ok('al entregar avisa del cobro en caja', true); await p.getByRole('button', { name: 'Cancelar' }).click()
  await drag(p, 'Pendiente', n3.number, 'Cancelado'); await p.mouse.up(); const cx = p.getByRole('dialog', { name: /Cancelar el pedido/ }); await cx.getByLabel(/Motivo/).fill('Sin stock'); await cx.getByRole('button', { name: 'Cancelar pedido' }).click(); await p.getByText('Pedido cancelado', { exact: true }).waitFor(); await card(p, 'Cancelado', n3.number).waitFor(); ok('arrastrar a Cancelado pide el motivo y cancela', (await stage(n3)).status === 'cancelled')
  await drag(p, 'En espera', curioso, 'Completado'); await p.mouse.up(); await card(p, 'Completado', curioso).waitFor(); ok('una consulta se mueve a cualquier columna', true)
  const g = card(p, 'Completado', curioso); await g.getByRole('button', { name: /Organizar/ }).click(); const ed = p.getByRole('dialog', { name: curioso }); await ed.locator('.wa-tag.pick').first().click(); await ed.locator('.wa-tag.pick.on').waitFor(); await ed.getByLabel('Responsable').selectOption({ index: 1 }); await p.waitForTimeout(700); await shot(p, 'organizar'); await p.keyboard.press('Escape')
  await g.locator('.wa-tag').waitFor(); await g.getByRole('button', { name: 'Destacar' }).click(); await g.getByRole('button', { name: 'Quitar destacado' }).waitFor(); ok('etiqueta, responsable y destacado quedan en la tarjeta', await g.locator('.wa-avatar.xs').isVisible())
  await p.getByRole('button', { name: '★ Destacados' }).click(); ok('filtro de destacados', await p.locator('.wa-card', { hasText: n1.number }).count() === 0 && await g.isVisible()); await p.getByRole('button', { name: 'Todo', exact: true }).click()
  await p.getByRole('button', { name: 'Achicar Cancelado' }).click(); ok('las columnas se achican', (await col(p, 'Cancelado').boundingBox()).width < 80); await p.getByRole('button', { name: 'Abrir Cancelado' }).click()
  const grip = card(p, 'Enviado', n1.number).getByRole('button', { name: /Arrastrar/ }); await grip.focus(); await p.keyboard.press('Space'); await p.waitForTimeout(300); await p.keyboard.press('Escape'); ok('también con el teclado, y Escape cancela', await card(p, 'Enviado', n1.number).isVisible())

  console.log('\nColumnas y mensajes')
  await p.goto(WEB + '/whatsapp?ver=columnas'); await p.getByRole('button', { name: '+ Delivery' }).click(); const dl = p.locator('.wa-cfg', { hasText: 'Delivery' }); await dl.getByLabel('Mensaje al cliente').fill('🛵 {nombre}, sale tu pedido'); await dl.getByRole('button', { name: '+ N.º de pedido' }).first().click()
  ok('la vista previa se arma con los datos', (await dl.locator('.wa-sample').textContent()).includes('María')); ok('sin desborde', await wide(p)); await p.waitForTimeout(300); await shot(p, 'columnas')
  await p.getByRole('button', { name: 'Guardar cambios' }).click(); await p.getByText('Tablero guardado').waitFor(); await p.goto(WEB + '/whatsapp'); await col(p, 'Delivery').waitFor(); ok('la columna nueva aparece en el tablero', true)
  await card(p, 'Enviado', n1.number).waitFor(); await drag(p, 'Enviado', n1.number, 'Delivery'); await p.mouse.up(); await p.getByText('El mensaje al cliente sale en unos segundos').waitFor(); ok('y al mover ahí avisa que manda el mensaje', await card(p, 'Delivery', n1.number).isVisible()); await shot(p, 'tablero-delivery')
  await card(p, 'Completado', curioso).locator('.wa-card-open').click(); await p.locator('.wa-panel .wa-bubble').first().waitFor(); await p.waitForTimeout(700); await p.keyboard.press('Escape'); await card(p, 'Completado', curioso).locator('.wa-unread').waitFor({ state: 'detached' })
  await p.getByRole('button', { name: '🧹 Limpiar' }).click(); await p.getByRole('dialog', { name: 'Limpiar el tablero' }).getByRole('button', { name: /Quitar \d+ tarjeta/ }).click(); await card(p, 'Completado', curioso).waitFor({ state: 'detached' }); ok('limpiar el tablero quita lo terminado y deja lo demás', await card(p, 'Delivery', n1.number).isVisible())
}
if (MODE === 'chat' || MODE === 'todo') {
  console.log('\nConversaciones y reporte')
  const ph = '595981' + tag; const o = await order('0981' + tag, 'Paula Giménez'); await incoming(ph, 'Paula', 'Hola, ¿ya sale mi pedido?'); await incoming('595973' + tag.slice(1) + '7', 'Beto Chat', 'Mirá https://ejemplo.com *gracias*')
  const p = await page({ viewport: { width: 1500, height: 900 } }); await p.goto(WEB + '/whatsapp?ver=chats'); const it = p.locator('.wa-item', { hasText: o.number }); await it.waitFor(); await it.locator('.wa-avatar img').waitFor({ timeout: 25000 }); ok('foto de perfil en la lista', true)
  await it.click(); const box = p.locator('.wa-inbox .wa-chat'); await box.locator('.wa-bubble.incoming').first().waitFor(); const pc = box.locator('.wa-bubble.outgoing', { hasText: 'Recibimos tu pedido' }); await pc.waitFor({ timeout: 25000 }); ok('se ve el pedido completo que recibió el cliente', (await pc.textContent()).includes('Total'))
  await box.getByLabel('Escribir mensaje').fill('¡Sí! Sale hoy'); await box.getByRole('button', { name: 'Enviar', exact: true }).click(); const mine = box.locator('.wa-bubble.outgoing', { hasText: 'Sale hoy' }); await mine.waitFor(); ok('el cuadro para escribir queda a la vista', await box.getByLabel('Escribir mensaje').evaluate((e) => e.getBoundingClientRect().bottom <= innerHeight)); ok('se contesta', await box.getByLabel('Escribir mensaje').inputValue() === '')
  const id = (await wa('x')).sent.filter((m) => m.jid.startsWith(ph) && /Sale hoy/.test(m.text)).at(-1).id; await wa('status', { id, status: 4 }); await mine.locator('.wa-tick.read').waitFor({ timeout: 9000 }); ok('el tilde azul se actualiza solo', true)
  await box.locator('input[type=file]').setInputFiles('avatar.jpg'); await box.locator('.wa-attach img').waitFor(); await box.getByLabel('Escribir mensaje').press('Enter'); await box.locator('.wa-bubble.outgoing img').waitFor({ timeout: 9000 }); ok('se adjunta una foto y se ve', (await wa('x')).sent.at(-1).kind === 'image')
  await p.waitForTimeout(500); await shot(p, 'bandeja'); await box.getByRole('button', { name: 'Datos del contacto' }).click(); await box.locator('.wa-info .wa-order').waitFor(); await p.waitForTimeout(300); ok('datos del contacto con sus pedidos', await wide(p)); await shot(p, 'contacto'); await box.getByRole('button', { name: 'Cerrar datos' }).click()
  await box.getByRole('button', { name: 'Buscar en el chat' }).click(); await box.getByPlaceholder('Buscar en este chat…').fill('ya sale'); await box.getByText('1 mensaje', { exact: true }).waitFor(); ok('busca dentro del chat', await box.locator('.wa-bubble').count() === 1); await box.getByRole('button', { name: 'Buscar en el chat' }).click(); await mine.waitFor()
  await mine.hover(); await mine.getByRole('button', { name: 'Opciones del mensaje' }).click(); await p.waitForTimeout(150); await shot(p, 'menu'); await mine.getByRole('menuitem', { name: 'Eliminar para todos' }).click(); await p.getByRole('dialog').getByRole('button', { name: 'Eliminar', exact: true }).click(); await box.getByText('Mensaje eliminado').first().waitFor(); ok('eliminar un mensaje para todos', (await wa('x')).removed.includes(id))
  await p.getByRole('button', { name: 'Filtrar por fecha' }).click(); await p.locator('.wa-dates input').first().fill('2020-01-01'); await p.locator('.wa-dates input').last().fill('2020-01-02'); await p.getByText('Sin resultados.').waitFor(); ok('chats filtrados por fecha', true); await p.getByRole('button', { name: 'Filtrar por fecha' }).click()
  await p.locator('.wa-item', { hasText: 'Beto Chat' }).first().click(); const link = box.locator('.wa-bubble a', { hasText: 'https://ejemplo.com' }); await link.waitFor(); ok('enlaces y negrita', await box.locator('.wa-bubble b', { hasText: 'gracias' }).isVisible())
  await box.getByRole('button', { name: 'Datos del contacto' }).click(); await box.getByRole('button', { name: 'Eliminar chat' }).click(); await p.getByRole('dialog', { name: /Eliminar el chat/ }).getByRole('button', { name: 'Eliminar chat' }).click(); await p.locator('.wa-blank').waitFor(); ok('eliminar un chat', true)
  await p.getByRole('button', { name: 'Limpiar la bandeja' }).click(); await p.waitForTimeout(300); await shot(p, 'limpiar'); await p.keyboard.press('Escape')
  await p.goto(WEB + '/whatsapp?ver=reporte'); await p.locator('.wa-report tbody tr').first().waitFor(); ok('reporte de mensajes', await wide(p) && !(await p.locator('.wa-report .kpi').first().textContent()).includes('…')); await p.waitForTimeout(300); await shot(p, 'reporte')
  await p.getByLabel('Buscar').fill('ya sale mi'); await p.waitForTimeout(1200); ok('se filtra por texto', await p.locator('.wa-report tbody tr').count() >= 1 && (await p.locator('.wa-report tbody tr').first().textContent()).includes('ya sale mi'))
  const [dw] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: 'Bajar Excel' }).click()]); ok('baja el Excel', /mensajes-whatsapp-.*\.xlsx/.test(dw.suggestedFilename()))
  await p.locator('.wa-report tbody tr').first().click(); await p.locator('.wa-panel .wa-bubble').first().waitFor(); ok('desde el reporte se abre el chat', true); await p.waitForTimeout(400); await shot(p, 'chat-panel')
  await p.goto(`${WEB}/whatsapp?pedido=${o.id}`); await p.locator('.wa-panel .wa-pin', { hasText: o.number }).waitFor(); ok('el enlace del aviso abre el pedido', true)
}
if (MODE === 'movil' || MODE === 'todo') {
  console.log('\nTeléfono')
  const mob = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }
  const n2 = await order('0975' + tag, 'Mario Duarte'); await incoming('595975' + tag, 'Mario', 'Listo, confirmo')
  const m = await page(mob); await m.goto(WEB + '/whatsapp'); const mc = m.locator('.wa-card', { hasText: n2.number }); await mc.waitFor()
  ok('el tablero entra en la pantalla', await wide(m)); await shot(m, 'm-tablero')
  await mc.getByRole('button', { name: /Confirmar pedido/ }).tap(); await card(m, 'Pendiente', n2.number).waitFor(); ok('se avanza con el botón, sin arrastrar', true)
  await m.locator('.wa-undo').waitFor({ state: 'detached', timeout: 12000 }); await mc.getByRole('button', { name: /Organizar/ }).tap(); await m.getByRole('dialog').getByRole('button', { name: 'Procesando' }).tap(); await card(m, 'Procesando', n2.number).waitFor(); ok('o eligiendo la columna', true)
  await mc.locator('.wa-card-open').tap(); await m.locator('.wa-panel .wa-bubble').first().waitFor(); await m.waitForTimeout(500)
  ok('el chat ocupa la pantalla y se puede escribir', await m.getByLabel('Escribir mensaje').evaluate((e) => { const r = e.getBoundingClientRect(); return r.bottom <= innerHeight && r.right <= innerWidth })); await shot(m, 'm-chat')
  await m.goto(WEB + '/whatsapp?ver=chats'); await m.locator('.wa-item').first().waitFor(); await shot(m, 'm-lista'); await m.locator('.wa-item', { hasText: n2.number }).first().tap(); await m.locator('.wa-inbox .wa-bubble').first().waitFor(); ok('bandeja en el teléfono: el chat ocupa la pantalla y se puede escribir', await wide(m) && await m.getByLabel('Escribir mensaje').evaluate((e) => { const r = e.getBoundingClientRect(), t = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return r.bottom <= innerHeight && t === e })); await shot(m, 'm-bandeja')
  await m.getByRole('button', { name: 'Datos del contacto' }).tap(); await m.getByRole('button', { name: 'Cambiar nombre' }).tap(); const dg = m.getByRole('dialog', { name: 'Nombre del contacto' }); ok('las ventanas se ven por encima del chat', await dg.getByRole('button', { name: 'Cancelar' }).evaluate((e) => { const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) }))
  for (const [v, w] of [['reporte', '.wa-report tbody tr'], ['columnas', '.wa-cfg'], ['conexion', '.wa-line']]) { await m.goto(WEB + '/whatsapp?ver=' + v); await m.locator(w).first().waitFor(); if (v === 'columnas') await m.locator('.wa-cfg-name').first().tap(); await m.waitForTimeout(300); ok(`${v} en el teléfono`, await wide(m)); await shot(m, 'm-' + v) }
}
if (MODE === 'conexion' || MODE === 'todo') {
  console.log('\nConexión')
  const p = await page({ viewport: { width: 1440, height: 900 } }); await A('PUT', '/whatsapp/provider', { provider: 'winsap' }); await A('PUT', '/whatsapp/key', { apiKey: 'clave-de-prueba' })
  await p.goto(WEB + '/whatsapp?ver=conexion'); await p.getByText('Conectado por Winsap:').waitFor(); ok('avisa si el número conectado no es el de la tienda', await p.getByText(/no aparece en este tablero/).isVisible()); ok('la clave nunca se muestra', !(await p.content()).includes('clave-de-prueba')); await shot(p, 'conexion')
  await p.getByRole('button', { name: 'Enviar prueba' }).click(); await p.getByText('Prueba enviada').waitFor(); ok('mensaje de prueba', true)
  await ctl('state', { connected: false }); await p.getByText('WhatsApp está desconectado').or(p.getByText(/Winsap no tiene ningún/)).first().waitFor({ timeout: 12000 }); ok('Winsap sin línea: lo dice', true); await ctl('state', { connected: true })
  await p.getByRole('button', { name: 'Conectar mi número con QR' }).click(); const img = p.getByAltText('Código QR para conectar WhatsApp'), line = p.locator('.wa-line'); await img.or(line).waitFor({ timeout: 15000 })
  if (await line.isVisible()) { await p.getByRole('button', { name: /cambiar de número/ }).click(); await p.getByRole('dialog').getByRole('button', { name: 'Desconectar', exact: true }).click(); await img.waitFor({ timeout: 20000 }) }
  ok('el QR se ve en la pantalla', (await img.boundingBox()).width > 200 && await wide(p)); await shot(p, 'conexion-qr')
  await wa('scan', { number: '595991222333' }); await p.locator('.wa-line', { hasText: '0991 222 333' }).locator('.pill.ok').waitFor({ timeout: 15000 }); ok('al escanear cambia solo a conectado', !(await img.isVisible())); await shot(p, 'conexion-lista')
  await p.getByRole('button', { name: /cambiar de número/ }).click(); await p.getByRole('dialog').getByRole('button', { name: 'Desconectar', exact: true }).click(); await img.waitFor({ timeout: 20000 }); ok('al desconectar vuelve a mostrar un QR para otro número', true)
}
if (MODE === 'tienda' || MODE === 'todo') {
  console.log('\nTienda')
  await Promise.all([checkout(await page({ viewport: { width: 1280, height: 900 } }, false), false), checkout(await page({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, false), true)])
}
ok('sin errores en la consola', !errors.length, errors.join('\n'))
await browser.close(); process.exit(summary() ? 1 : 0)
