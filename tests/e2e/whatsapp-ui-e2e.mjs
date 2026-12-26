// Pantalla de WhatsApp y confirmación en la tienda, en navegador. Usa la copia y el Winsap simulado; wa.me está interceptado.
import { chromium } from './pw/node_modules/playwright/index.mjs'
import { call, login, ok, summary } from './t-lib.mjs'
const WEB = 'http://127.0.0.1:5199', SHOTS = process.env.SHOTS, MODE = process.argv[2] ?? 'todo'
const ctl = (p, b = {}) => fetch(`http://127.0.0.1:3098/_ctl/${p}`, { method: 'POST', body: JSON.stringify(b) }).then((r) => r.json())
const token = await login('admin', 'admin1234'), A = (m, p, body) => call(m, p, { token, body })
const user = (await A('GET', '/me')).json
const tag = String(Date.now()).slice(-5) + (MODE === 'movil' ? '2' : '1')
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
  await p.addInitScript((c) => { if (!sessionStorage.getItem('x')) { localStorage.setItem('samantha.cart', c); sessionStorage.setItem('x', '1') } }, JSON.stringify([{ id: prod.id, name: prod.name, price: prod.price, qty: 1, max: 9 }]))
  await p.goto(WEB + '/tienda/checkout'); await p.getByRole('heading', { name: 'Finalizar compra' }).waitFor({ timeout: 15000 }).catch(async (e) => { console.log('pantalla:', p.url(), (await p.locator('body').innerText()).slice(0, 400)); throw e })
  await p.getByLabel('Nombre y apellido').fill('Cliente Web'); await p.getByLabel('Teléfono / WhatsApp').fill('0972' + tag); await p.getByLabel(/Correo electrónico/).fill('prueba@example.com')
  await p.locator('label', { hasText: /^Entrega/ }).locator('select').selectOption('pickup')
  await p.getByLabel(/Transferencia bancaria/).check()
  ok('avisa antes que se va a abrir WhatsApp', await p.getByText('Al confirmar se abre tu WhatsApp').isVisible())
  await shot(p, touch ? 'm-checkout' : 'checkout')
  if (touch) {
    await p.getByRole('button', { name: 'Confirmar pedido' }).click()
    await p.waitForURL(/wa\.me/, { timeout: 15000 })
    ok('en el teléfono pasa directo a WhatsApp con el pedido', /595984462962\?text=/.test(p.url()) && decodeURIComponent(p.url()).includes('Pedido P-'))
    await p.goBack(); await p.waitForURL(/\/tienda\/pedido\//)
  } else {
    const [pop] = await Promise.all([p.context().waitForEvent('page'), p.getByRole('button', { name: 'Confirmar pedido' }).click()])
    await pop.waitForURL(/wa\.me/, { timeout: 15000 })
    ok('en la computadora abre WhatsApp en otra pestaña con el pedido', /595984462962\?text=/.test(pop.url()) && decodeURIComponent(pop.url()).includes('Pedido P-'))
    await p.waitForURL(/\/tienda\/pedido\//); await p.bringToFront()
  }
  const btn = p.getByRole('link', { name: 'Enviar por WhatsApp' }); await btn.waitFor()
  ok('en la página del pedido queda el botón de respaldo', /wa\.me\/595984462962\?text=/.test(await btn.getAttribute('href')))
  ok('y se ven las cuentas para transferir', await p.getByText('Pagá por transferencia').isVisible())
  ok('sin desborde horizontal', await wide(p)); await shot(p, touch ? 'm-pedido' : 'pedido')
}

// Uso: node whatsapp-ui-e2e.mjs [pc|movil|tienda]
if (MODE === 'pc' || MODE === 'todo') {
  console.log('\nComputadora')
  const n1 = await order('0973' + tag, 'Rosa Benítez'), ph = '595973' + tag
  await ctl('incoming', { from: ph, name: 'Rosa', text: 'Hola, quería confirmar mi pedido' })
  await ctl('incoming', { from: '595974' + tag, name: curioso, text: '¿Hasta qué hora atienden?' })
  await ctl('incoming', { from: '595974' + tag, name: curioso, type: 'image', text: 'Miren', media: [{ ready: true, mime_type: 'image/png', filename: 'c.png' }] })
  const p = await page({ viewport: { width: 1440, height: 900 } })
  await p.goto(WEB + '/whatsapp')
  const col = (l) => p.locator('.wa-col', { has: p.getByRole('heading', { name: l, exact: true }) })
  const card = (l, t) => col(l).locator('.wa-card', { hasText: t })
  await card('En espera', n1.number).waitFor()
  ok('cinco columnas con los nombres pedidos', (await p.locator('.wa-col h3').allTextContents()).join() === 'En espera,Pendiente,Procesando,Enviado,Completado')
  ok('la tarjeta muestra el mensaje y el sin leer', (await card('En espera', n1.number).textContent()).includes('confirmar mi pedido') && await card('En espera', n1.number).locator('.wa-unread').textContent() === '1')
  ok('la página no desborda', await wide(p)); await shot(p, 'tablero')
  // Entra un mensaje de otro cliente justo cuando se está por usar una tarjeta: nada cambia de lugar
  const box0 = await card('En espera', n1.number).boundingBox(); await p.mouse.move(box0.x + 40, box0.y + 30)
  await ctl('incoming', { from: '595974' + tag, name: curioso, text: 'Hola??' }); for (let i = 0; i < 11; i++) { await p.waitForTimeout(850); await p.mouse.move(box0.x + 40 + i, box0.y + 30) }
  ok('un mensaje nuevo no mueve las tarjetas mientras se usa el tablero', (await p.getByText('Hola??').count()) > 0 && Math.abs((await card('En espera', n1.number).boundingBox()).y - box0.y) < 2)
  // la vista se acomoda antes: dragTo hace scroll con el botón ya apretado y agarraría otra tarjeta
  const drag = async (from, t, to) => { await p.evaluate(() => scrollTo(0, document.body.scrollHeight)); await card(from, t).scrollIntoViewIfNeeded(); await p.waitForTimeout(300); await card(from, t).dragTo(col(to)) }
  await drag('En espera', n1.number, 'Enviado'); await p.getByText(/Avanzá de a un paso/).waitFor({ timeout: 6000 }).catch(async (e) => { await shot(p, 'falla'); throw e }); ok('no deja saltear pasos', await card('En espera', n1.number).isVisible())
  await drag('En espera', n1.number, 'Pendiente'); await card('Pendiente', n1.number).waitFor(); ok('arrastrar confirma el pedido de verdad', !!(await A('GET', '/orders/' + n1.id)).json.confirmed_at)
  await drag('Pendiente', n1.number, 'En espera'); await p.getByText(/no vuelve atrás/).waitFor(); ok('no deja volver atrás', await card('Pendiente', n1.number).isVisible())
  await card('Pendiente', n1.number).getByRole('button', { name: /Empezar a preparar/ }).click(); await card('Procesando', n1.number).waitFor(); ok('el botón de la tarjeta avanza', true)
  await drag('Procesando', n1.number, 'Enviado'); await p.getByRole('dialog', { name: /Enviar el pedido/ }).waitFor(); await p.getByLabel(/Repartidor/).fill('Moto Juan'); await p.getByRole('button', { name: 'Marcar como enviado' }).click()
  await card('Enviado', n1.number).waitFor(); const d = (await A('GET', '/orders/' + n1.id)).json; ok('enviar registra el despacho', d.delivery_status === 'dispatched' && d.carrier === 'Moto Juan')
  await card('Enviado', n1.number).getByRole('button', { name: /Confirmar entrega/ }).click(); await p.getByText(/se registra el cobro/).waitFor(); ok('al entregar avisa del cobro en caja', true); await p.getByRole('button', { name: 'Cancelar' }).click()
  await drag('En espera', curioso, 'Completado'); await card('Completado', curioso).waitFor(); ok('una consulta se mueve a cualquier columna', true)

  await card('Completado', curioso).locator('.wa-card-open').click()
  const panel = p.locator('.modal.panel-right'); await panel.locator('.wa-bubble').first().waitFor()
  await panel.locator('.wa-bubble img').waitFor(); ok('la foto se ve en el chat', true)
  await panel.getByRole('button', { name: 'Saludo' }).click(); await panel.getByLabel('Escribir mensaje').press('Enter')
  await panel.locator('.wa-bubble.outgoing', { hasText: 'Gracias por escribir' }).waitFor(); ok('se contesta y aparece en el chat', (await ctl('state')).msgs.some((m) => m.to === '595974' + tag && /Gracias por escribir/.test(m.text)))
  await ctl('status', { id: (await ctl('state')).msgs.filter((m) => m.to === '595974' + tag).at(-1).id, status: 'read' }); await panel.locator('.wa-tick.read').waitFor({ timeout: 9000 }); ok('el tilde de leído se actualiza solo', true)
  ok('el cuadro para escribir queda a la vista', await panel.getByLabel('Escribir mensaje').evaluate((e) => e.getBoundingClientRect().bottom <= innerHeight)); await p.waitForTimeout(400); await shot(p, 'chat'); await p.keyboard.press('Escape')
  await card('Enviado', n1.number).locator('.wa-card-open').click(); await panel.locator('.wa-order').waitFor(); await p.waitForTimeout(500); await shot(p, 'chat-pedido')
  await panel.getByRole('button', { name: 'Ver pedido completo' }).click(); await p.getByRole('dialog', { name: new RegExp('Pedido ' + n1.number) }).waitFor(); ok('se abre el pedido completo', true)

  await p.goto(WEB + '/whatsapp?ver=chats'); await p.locator('.wa-item', { hasText: curioso }).first().click(); await p.locator('.wa-inbox .wa-bubble').first().waitFor()
  ok('bandeja de conversaciones', await wide(p)); await p.waitForTimeout(400); await shot(p, 'bandeja')
  await p.goto(`${WEB}/whatsapp?pedido=${n1.id}`); await panel.locator('.wa-order', { hasText: n1.number }).waitFor(); ok('el enlace del aviso abre el pedido', true)
  await p.goto(WEB + '/whatsapp?ver=conexion'); await p.getByText('Conectado por Winsap:').waitFor(); ok('avisa si el número conectado no es el de la tienda', await p.getByText(/no aparece en este tablero/).isVisible()); ok('la clave nunca se muestra', !(await p.content()).includes('clave-de-prueba')); await shot(p, 'conexion')
  await p.getByRole('button', { name: 'Enviar prueba' }).click(); await p.getByText('Prueba enviada').waitFor(); ok('mensaje de prueba', true)
  await ctl('state', { connected: false }); await p.getByText('WhatsApp está desconectado').or(p.getByText(/Winsap no tiene ningún/)).first().waitFor({ timeout: 12000 }); ok('Winsap sin línea: lo dice', true); await ctl('state', { connected: true })
  // QR propio, con la conexión simulada (fake-wa.mjs)
  const wa = (a, b = {}) => fetch('http://127.0.0.1:3097/' + a, { method: 'POST', body: JSON.stringify(b) })
  await p.getByRole('button', { name: 'Conectar mi número con QR' }).click(); const img = p.getByAltText('Código QR para conectar WhatsApp'); await img.waitFor({ timeout: 15000 })
  ok('el QR se ve en la pantalla', (await img.boundingBox()).width > 200 && await wide(p)); await shot(p, 'conexion-qr')
  await wa('scan', { number: '595991222333' }); await p.locator('.wa-line', { hasText: '0991 222 333' }).locator('.pill.ok').waitFor({ timeout: 15000 }); ok('al escanear cambia solo a conectado', !(await img.isVisible())); await shot(p, 'conexion-lista')
  await p.getByRole('button', { name: /cambiar de número/ }).click(); await p.getByRole('dialog').getByRole('button', { name: 'Desconectar', exact: true }).click(); await img.waitFor({ timeout: 20000 }); ok('al desconectar vuelve a mostrar un QR para otro número', true)
  await A('PUT', '/whatsapp/provider', { provider: 'winsap' })
}
if (MODE === 'movil' || MODE === 'todo') {
  console.log('\nTeléfono')
  const mob = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }
  const n2 = await order('0975' + tag, 'Mario Duarte')
  await ctl('incoming', { from: '595975' + tag, name: 'Mario', text: 'Listo, confirmo' })
  const m = await page(mob); await m.goto(WEB + '/whatsapp'); const mc = m.locator('.wa-card', { hasText: n2.number }); await mc.waitFor()
  ok('el tablero entra en la pantalla', await wide(m)); await shot(m, 'm-tablero')
  await mc.getByRole('button', { name: /Confirmar pedido/ }).tap(); await m.locator('.wa-col.pending .wa-card', { hasText: n2.number }).waitFor(); ok('se avanza con el botón, sin arrastrar', true)
  await m.locator('.wa-card', { hasText: n2.number }).locator('.wa-card-open').tap(); await m.locator('.wa-panel .wa-bubble').first().waitFor(); await m.waitForTimeout(500)
  ok('el chat ocupa la pantalla y se puede escribir', await m.getByLabel('Escribir mensaje').evaluate((e) => { const r = e.getBoundingClientRect(); return r.bottom <= innerHeight && r.right <= innerWidth })); await shot(m, 'm-chat')
  await m.goto(WEB + '/whatsapp?ver=chats'); await m.locator('.wa-item', { hasText: 'Mario' }).first().tap(); await m.locator('.wa-inbox .wa-bubble').first().waitFor(); ok('bandeja en el teléfono', await wide(m)); await shot(m, 'm-bandeja')
  await m.goto(WEB + '/whatsapp?ver=conexion'); await m.getByText('Conectado por Winsap:').waitFor(); ok('conexión en el teléfono', await wide(m)); await shot(m, 'm-conexion')
}
if (MODE === 'tienda' || MODE === 'todo') {
  console.log('\nTienda')
  await Promise.all([checkout(await page({ viewport: { width: 1280, height: 900 } }, false), false), checkout(await page({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, false), true)])
}
ok('sin errores en la consola', !errors.length, errors.join('\n'))
await browser.close(); process.exit(summary() ? 1 : 0)
