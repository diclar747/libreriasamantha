// Tablero configurable, mensajes por columna, limpieza, archivos, fotos y reporte. Contra la copia con WA_FAKE (ver walink-e2e.mjs).
import { execFileSync } from 'node:child_process'
import { API, call, login, ok, summary } from './t-lib.mjs'
const F = (p, b = {}) => fetch('http://127.0.0.1:3097/' + p, { method: 'POST', body: JSON.stringify(b) }).then((r) => r.json())
const sql = (q) => execFileSync('docker', ['exec', 'libsam-testdb', 'psql', '-U', 'libreria', '-d', 'libreria', '-Atqc', q]).toString().trim()
const token = await login('admin', 'admin1234'), caja = await login('caja', 'caja1234'), A = (m, p, body) => call(m, p, { token, body })
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (fn, ms = 15000) => { const t = Date.now(); let v; while (Date.now() - t < ms) { v = await fn(); if (v) return v; await wait(300) } return v }
const freeing = setInterval(() => { try { sql("update outbox set sent_at = sent_at - interval '2 minutes' where provider_id is not null and sent_at > now() - interval '1 minute'") } catch { /* */ } }, 2500)
const hurry = () => sql("update outbox set next_try_at = null where status = 'queued'") // no esperar los 8 segundos de «Deshacer» cuando no se está probando eso
const tag = String(Date.now()).slice(-5)
if ((await A('GET', '/whatsapp/status')).json.provider !== 'qr') await A('PUT', '/whatsapp/provider', { provider: 'qr' })
if (!(await A('GET', '/whatsapp/status')).json.connected) { await until(async () => (await A('POST', '/whatsapp/qr')).json.qr); await F('scan', { number: '595984462962' }); await until(async () => (await A('GET', '/whatsapp/status')).json.connected) }
sql("delete from settings where key='whatsapp_board'")
const pr = (await call('GET', '/shop/products?limit=50')).json, prod = (pr.items ?? pr).find((p) => p.availability !== 'out'), city = (await call('GET', '/shop/cities')).json[0]
let n = 0; sql(`update products set stock = 500 where id=${prod.id}`)
const mk = async (over = {}) => { const phone = `097${over.d ?? 1}${tag}${n++}`; const r = await call('POST', '/shop/orders', { body: { customer: { name: over.name ?? 'Lucía Prueba', phone, email: 'prueba@example.com' }, items: [{ productId: prod.id, qty: 2 }], delivery: over.pickup ? { method: 'pickup' } : { method: 'delivery', cityId: city.id, address: 'Calle 1 nro 234' }, paymentMethod: over.pay ?? (over.pickup ? 'transfer' : 'cod') } }); if (!r.json.order) throw new Error(r.text); return { ...r.json.order, jid: '595' + phone.slice(1) + '@s.whatsapp.net' } }
const texts = async (o) => (await F('x')).sent.filter((m) => m.jid === o.jid).map((m) => m.text)
const got = (o, re) => until(async () => (await texts(o)).find((t) => re.test(t)))
const queued = (o) => Number(sql(`select count(*) from outbox where status='queued' and channel='whatsapp' and to_phone like '%${o.jid.slice(3, 12)}'`))
const move = (o, to, b = {}) => A('POST', `/orders/${o.id}/move`, { to, ...b })
const card = async (key) => (await A('GET', '/whatsapp/board')).json.cards.find((c) => c.key === key)

console.log('\nPedido completo al cliente')
const o = await mk(), full = await got(o, /Recibimos tu pedido/)
ok('el cliente recibe el pedido completo: productos, total y enlace', !!full && full.includes(o.number) && full.includes('2') && full.includes(prod.name.slice(0, 12)) && /Total/.test(full) && full.includes('/tienda/pedido/' + o.number), full)
ok('sin variables sin completar', !!full && !/[{}]/.test(full)); ok('una sola vez', (await texts(o)).length === 1)
const t = await mk({ pickup: true, d: 2 }); ok('si paga por transferencia, le pide el comprobante', /Para transferir y subir el comprobante/.test((await got(t, /Recibimos tu pedido/)) ?? ''))

console.log('\nColumnas propias')
const cfg = (await A('GET', '/whatsapp/board/config')).json
ok('seis columnas de fábrica, con mensaje', cfg.columns.length === 6 && cfg.columns.every((c) => c.message.on))
ok('un cajero no cambia la configuración', (await call('PUT', '/whatsapp/board/config', { token: caja, body: { columns: cfg.columns } })).status === 403)
ok('no deja quitar un paso necesario', (await A('PUT', '/whatsapp/board/config', { columns: cfg.columns.filter((c) => c.base !== 'sent') })).status === 400)
const cols = [...cfg.columns.slice(0, 4), { id: 'delivery', name: 'Delivery', color: '#b8579a', base: 'sent', message: { on: true, text: '🛵 {nombre}, salió tu pedido {pedido}. {envio}', pickup: '', chat: 'Hola {nombre}, el delivery ya salió.' } }, { id: 'mudo', name: 'Armado', color: '#5b6b8c', base: 'processing', message: { on: false, text: 'no debe salir', pickup: '', chat: '' } }, ...cfg.columns.slice(4)]
ok('se agregan columnas', (await A('PUT', '/whatsapp/board/config', { columns: cols })).status === 200 && (await A('GET', '/whatsapp/board')).json.columns.map((c) => c.name).includes('Delivery'))
let r = await move(o, 'delivery', { carrier: 'Moto Juan' }); const d = (await A('GET', '/orders/' + o.id)).json
ok('salta de la espera a Delivery haciendo todos los pasos', r.status === 200 && r.json.message && d.delivery_status === 'dispatched' && !!d.confirmed_at && d.carrier === 'Moto Juan', r.text)
ok('la tarjeta queda en Delivery', (await card('o' + o.id))?.column === 'delivery'); await wait(2500)
ok('el mensaje espera unos segundos por si se deshace', (await texts(o)).length === 1 && queued(o) === 1)
r = await move(o, 'waiting', { undo: true }); ok('deshacer vuelve a la espera y el mensaje no sale', r.status === 200 && queued(o) === 0 && (await card('o' + o.id))?.column === 'waiting', r.text)
await move(o, 'delivery', { carrier: 'Moto Juan' }); hurry()
const dl = await got(o, /🛵/); ok('llega el mensaje de esa columna, con sus datos', dl === `🛵 Lucía, salió tu pedido ${o.number}. Lo lleva Moto Juan.`, dl)
ok('y solo ese: los pasos del medio no avisan', (await texts(o)).length === 2, JSON.stringify(await texts(o)))
await move(o, 'sent'); hurry(); ok('entre columnas del mismo paso también avisa', !!(await got(o, /va en camino/)))
r = await move(o, 'mudo'); ok('columna sin mensaje: no manda nada', r.status === 200 && !r.json.message && queued(o) === 0)
r = await move(o, 'done', { receivedBy: 'Lucía' }); if (r.status !== 200 && /caja/i.test(r.json.error)) { await A('POST', '/cash/open', { openingAmount: 0 }); r = await move(o, 'done', { receivedBy: 'Lucía' }) }
ok('completar registra la entrega', r.status === 200 && (await A('GET', '/orders/' + o.id)).json.delivery_status === 'delivered', r.text); hurry(); ok('y agradece al cliente', !!(await got(o, /Gracias por tu compra/)))
ok('lo entregado no vuelve atrás', (await move(o, 'pending')).status === 409)
ok('sin aprobar el pago no avanza', (await move(t, 'pending')).status >= 400 && (await card('o' + t.id))?.column === 'waiting')
const stock = () => sql(`select reservation_active from orders where id=${t.id}`)
ok('cancelar pide motivo', (await move(t, 'cancelled')).status === 400 && stock() === 't')
await move(t, 'cancelled', { reason: 'Sin stock' }); hurry(); ok('cancelar desde el tablero libera el stock y avisa con el motivo', stock() === 'f' && /Sin stock/.test((await got(t, /fue cancelado/)) ?? ''))
ok('un cancelado no se reactiva', (await move(t, 'waiting')).status === 409)
ok('columna que ya no existe: lo dice', (await move(o, 'inventada')).status === 404)

console.log('\nConsultas')
const cj = `59597${3}${tag}9@s.whatsapp.net`, conv = async (x = cj) => (await A('GET', '/whatsapp/conversations?q=' + x.slice(3, 12))).json[0]
await F('msg', { jid: cj, name: 'Nora Consulta', text: 'Hola, ¿tienen témperas?', id: 'NC' + tag }); const c = await until(() => conv())
ok('entra al tablero', (await card('c' + c.id))?.column === 'waiting')
r = await A('PUT', '/whatsapp/cards/c' + c.id, { stage: 'delivery', pos: 5 }); ok('mover una consulta manda su mensaje', !!r.json.message)
await A('PUT', '/whatsapp/cards/c' + c.id, { stage: 'waiting', undo: true, dropMessage: r.json.message }); ok('deshacer no lo manda', sql(`select count(*) from outbox where id=${r.json.message}`) === '0' && (await card('c' + c.id)).column === 'waiting')
await A('PUT', '/whatsapp/cards/c' + c.id, { stage: 'delivery' }); hurry(); ok('sin deshacer, sale', await until(async () => (await F('x')).sent.some((m) => m.jid === cj && m.text === 'Hola Nora, el delivery ya salió.')))
const meta = (await A('GET', '/whatsapp/board/meta')).json; r = await A('PUT', '/whatsapp/cards/c' + c.id, { tags: [meta.tags[0].id], star: true, assignedTo: meta.staff[0].id }); const k = await card('c' + c.id); ok('etiqueta, destacar y asignar', k.star === true && k.assigned?.id === meta.staff[0].id && k.tags.join() === meta.tags[0].id, r.text)
await A('POST', `/whatsapp/conversations/${c.id}/read`); ok('al leer acá queda leído en el teléfono', await until(async () => (await F('x')).read.includes('NC' + tag)))

console.log('\nFotos y archivos')
const c2j = `59598${1}${tag}8@s.whatsapp.net`; await F('msg', { jid: c2j, name: 'Con Foto', text: 'hola', id: 'CF' + tag }); await until(() => conv(c2j))
const withPhoto = await until(async () => { const x = await conv(c2j); return x.avatar && x }); ok('trae la foto de perfil', !!withPhoto)
const img = await fetch(`${API}/whatsapp/conversations/${withPhoto?.id}/avatar`, { headers: { authorization: 'Bearer ' + token } }); ok('y se ve', img.status === 200 && img.headers.get('content-type') === 'image/jpeg')
ok('sin sesión no se ve', (await fetch(`${API}/whatsapp/conversations/${withPhoto?.id}/avatar`)).status === 401); ok('sin foto quedan las iniciales', (await conv()).avatar === null)
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
r = await A('POST', `/whatsapp/conversations/${c.id}/messages`, { text: 'Mirá', key: 'f' + tag, file: { name: 'tempera.png', mime: 'image/png', data: png } })
ok('manda una foto con texto', r.json.status === 'sent' && (await F('x')).sent.some((m) => m.jid === cj && m.kind === 'image' && m.text === 'Mirá' && m.size > 50), r.text)
r = await A('POST', `/whatsapp/conversations/${c.id}/messages`, { key: 'g' + tag, file: { name: 'lista.pdf', mime: 'application/pdf', data: Buffer.from('%PDF-1.4 x').toString('base64') } }); ok('manda un documento sin texto', r.json.status === 'sent' && (await F('x')).sent.some((m) => m.file === 'lista.pdf'), r.text)
ok('un programa no se puede mandar', (await A('POST', `/whatsapp/conversations/${c.id}/messages`, { file: { name: 'x.exe', mime: 'application/x-msdownload', data: 'AAAA' } })).status === 400)
let det = (await A('GET', '/whatsapp/conversations/' + c.id)).json; const foto = det.messages.find((m) => m.type === 'image')
ok('la foto enviada se ve en el chat', (await fetch(`${API}/whatsapp/messages/${foto.id}/media`, { headers: { authorization: 'Bearer ' + token } })).headers.get('content-type')?.startsWith('image/png'))

console.log('\nBúsqueda por fecha y reporte')
sql(`update wa_messages set created_at = now() - interval '40 days' where provider_id = 'NC${tag}'`)
const day = (x) => new Date(Date.now() - x * 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Asuncion' })
ok('chats por fecha', (await A('GET', `/whatsapp/conversations?from=${day(41)}&to=${day(39)}`)).json.some((x) => x.id === c.id) && !(await A('GET', `/whatsapp/conversations?from=${day(41)}&to=${day(39)}`)).json.some((x) => x.id === withPhoto.id))
ok('buscar dentro de los mensajes', (await A('GET', '/whatsapp/conversations?q=' + encodeURIComponent('témperas'))).json.some((x) => x.id === c.id))
ok('un chat desde un día', !(await A('GET', `/whatsapp/conversations/${c.id}?date=${day(1)}`)).json.messages.some((m) => /témperas/.test(m.body ?? '')) && (await A('GET', `/whatsapp/conversations/${c.id}?q=mir%C3%A1`)).json.messages.length === 1)
const rep = async (q = '') => (await A('GET', `/whatsapp/report?from=${day(0)}&to=${day(0)}${q}`)).json, R = await rep()
ok('totales = recibidos + enviados, y coinciden con la base', R.totals.total === R.totals.received + R.totals.sent && R.totals.total === Number(sql(`select count(*) from wa_messages where local_date(created_at) = '${day(0)}'`)))
ok('filtros por sentido y por quién', (await rep('&dir=incoming')).rows.every((x) => x.direction === 'incoming') && (await rep('&by=team')).rows.every((x) => !['Aviso automático', 'Cliente', 'Desde el teléfono'].includes(x.author)) && (await rep('&by=auto')).totals.total === R.totals.auto)
ok('fechas mal puestas no rompen', (await A('GET', '/whatsapp/report?from=x&to=y')).status === 400)
const x = await fetch(`${API}/whatsapp/report.xlsx?from=${day(41)}&to=${day(0)}`, { headers: { authorization: 'Bearer ' + token } }), xb = Buffer.from(await x.arrayBuffer()); ok('Excel', x.status === 200 && xb.subarray(0, 2).toString() === 'PK' && xb.length > 5000)

console.log('\nEliminar y limpiar')
r = await call('DELETE', `/whatsapp/messages/${foto.id}?todos=1`, { token }); det = (await A('GET', '/whatsapp/conversations/' + c.id)).json
ok('eliminar para todos', r.status === 200 && (await F('x')).removed.length > 0 && det.messages.find((m) => m.id === foto.id).type === 'deleted', r.text)
const inc = (await A('GET', '/whatsapp/conversations/' + withPhoto.id)).json.messages[0]
ok('lo que mandó el cliente no se elimina para todos', (await call('DELETE', `/whatsapp/messages/${inc.id}?todos=1`, { token })).status === 409)
ok('solo el administrador borra del sistema', (await call('DELETE', `/whatsapp/messages/${inc.id}`, { token: caja })).status === 403 && (await call('DELETE', `/whatsapp/messages/${inc.id}`, { token })).status === 200)
const live = await mk({ d: 4 }); r = await A('POST', '/whatsapp/board/clean', { columns: cols.map((x) => x.id) })
ok('limpiar el tablero no esconde pedidos en curso', !!(await card('o' + live.id)) && !(await card('o' + o.id)) && !(await card('c' + c.id)), JSON.stringify(r.json)); ok('los pedidos quitados siguen en Pedidos', (await A('GET', '/orders/' + o.id)).status === 200)
await F('msg', { jid: cj, text: 'Hola de nuevo' }); ok('si vuelve a escribir, vuelve al tablero', !!(await until(() => card('c' + c.id))))
ok('archivar', (await A('POST', '/whatsapp/inbox/clean', { action: 'archive', ids: [withPhoto.id] })).json.count === 1 && !(await conv(c2j)) )
ok('solo el administrador elimina chats', (await call('POST', '/whatsapp/inbox/clean', { token: caja, body: { action: 'delete', ids: [c.id] } })).status === 403)
ok('eliminar un chat', (await A('POST', '/whatsapp/inbox/clean', { action: 'delete', ids: [c.id] })).json.count === 1 && sql(`select count(*) from wa_messages where conversation_id=${c.id}`) === '0')
ok('por antigüedad no toca lo reciente', (await A('POST', '/whatsapp/inbox/clean', { action: 'delete', olderThan: 3000 })).json.count === 0)
await F('msg', { jid: cj, text: 'Sigo acá', name: 'Nora Consulta' }); ok('si escribe después de eliminado, se crea de nuevo', !!(await until(() => conv())))
sql("delete from settings where key='whatsapp_board'"); clearInterval(freeing); process.exit(summary() ? 1 : 0)
