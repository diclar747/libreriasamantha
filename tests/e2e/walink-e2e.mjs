// WhatsApp directo (QR propio) contra la copia y la conexión simulada: levantar con WA_FAKE=/e2e/fake-wa.mjs bash testenv.sh
import { execFileSync } from 'node:child_process'
import { call, login, ok, summary } from './t-lib.mjs'
const F = (p, b = {}) => fetch('http://127.0.0.1:3097/' + p, { method: 'POST', body: JSON.stringify(b) }).then((r) => r.json())
const sql = (q) => execFileSync('docker', ['exec', 'libsam-testdb', 'psql', '-U', 'libreria', '-d', 'libreria', '-Atqc', q]).toString().trim()
const token = await login('admin', 'admin1234'), A = (m, p, body) => call(m, p, { token, body }), st = async () => (await A('GET', '/whatsapp/status')).json
const until = async (fn, ms = 12000) => { const t = Date.now(); let v; while (Date.now() - t < ms) { v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 300)) } return v }
const free = () => sql("update outbox set sent_at = sent_at - interval '2 minutes' where provider_id is not null")
const tag = String(Date.now()).slice(-6), cli = '595971' + tag, LINE = '595984462962'

console.log('\nQR')
ok('sin sesión no se ve el QR', (await call('POST', '/whatsapp/qr')).status === 401)
ok('un cajero no puede ver el QR', (await call('POST', '/whatsapp/qr', { token: await login('caja', 'caja1234') })).status === 403)
if ((await st()).configured) await A('DELETE', '/whatsapp/link')
const qr = await until(async () => { const r = (await A('POST', '/whatsapp/qr')).json; return r.qr && r })
ok('aparece el QR', qr?.state === 'qr' && qr.qr.startsWith('data:image/png;base64,'))
const e0 = await A('POST', '/whatsapp/test'); ok('sin conectar, la prueba lo dice', e0.status === 409 && /conectá/.test(e0.json.error))
await F('scan', { number: LINE })
const c = await until(async () => { const s = await st(); return s.connected && s })
ok('al escanear queda conectado con el número propio', c?.number === LINE && c.provider === 'qr')
ok('la sesión queda guardada y cifrada', !sql("select value from wa_auth where id='creds'").includes('noiseKey') && sql("select value from wa_auth where id='creds'").split('.').length === 3)
ok('ya conectado no se muestra ningún QR', (await A('POST', '/whatsapp/qr')).json.qr === null)

console.log('\nEnvío')
await A('PUT', '/whatsapp/config', { ownerPhone: '0971 000 111' }); free()
ok('mensaje de prueba', (await A('POST', '/whatsapp/test')).status === 200)
const prod = ((await call('GET', '/shop/products?limit=50')).json.items ?? (await call('GET', '/shop/products?limit=50')).json).find((p) => p.availability !== 'out'), city = (await call('GET', '/shop/cities')).json[0]
const mk = async (phone) => (await call('POST', '/shop/orders', { body: { customer: { name: 'Cliente QR', phone, email: 'prueba@example.com' }, items: [{ productId: prod.id, qty: 1 }], delivery: { method: 'delivery', cityId: city.id, address: 'Calle 1' }, paymentMethod: 'cod' } })).json.order
const o = await mk('0' + cli.slice(3))
const sentFor = (n, to) => until(async () => (await F('x')).sent.filter((m) => m.text.includes(n) && m.jid === to + '@s.whatsapp.net')[0], 15000)
ok('el pedido de la tienda llega al dueño', !!(await sentFor(o.number, '595971000111')))
const toCli = await sentFor(o.number, cli)
ok('y el aviso al cliente', !!toCli)
await F('status', { id: toCli.id, status: 3 }); ok('entregado', await until(() => sql(`select delivery from outbox where provider_id='${toCli.id}'`) === 'delivered'))
await F('status', { id: toCli.id, status: 4 }); await F('status', { id: toCli.id, status: 2 }); await new Promise((r) => setTimeout(r, 300)); ok('leído, y un aviso atrasado no lo pisa', sql(`select delivery from outbox where provider_id='${toCli.id}'`) === 'read')
ok('cada mensaje salió una sola vez', await (async () => { const { sent } = await F('x'); return new Set(sent.map((m) => m.id)).size === sent.length })())
const o4 = await mk('0971404404'); ok('un número sin WhatsApp se informa', await until(() => /no tiene WhatsApp/.test(sql(`select last_error from outbox where to_phone like '%404404' and body like '%${o4.number}%' limit 1`)), 20000))

console.log('\nMensajes que llegan')
const conv = async (q) => (await A('GET', '/whatsapp/conversations?q=' + q)).json[0]
await F('msg', { jid: cli + '@s.whatsapp.net', name: 'Clienta QR', text: 'Hola, ¿ya sale?', id: 'IN' + tag }); await F('msg', { jid: cli + '@s.whatsapp.net', text: 'Hola, ¿ya sale?', id: 'IN' + tag })
const k = await until(async () => { const x = await conv(cli.slice(3)); return x?.unread && x })
ok('entra al chat del pedido, sin repetirse', k?.unread === 1 && k.order_number === o.number)
await F('msg', { jid: '777@lid', name: 'Oculto', text: 'Soy de número oculto ' + tag }); ok('número oculto: se reconoce el teléfono', !!(await until(() => conv('971777777'))))
const before = sql('select count(*) from wa_messages')
await F('msg', { jid: '123-456@g.us', text: 'grupo' }); await F('msg', { jid: 'status@broadcast', text: 'estado' }); await F('msg', { jid: LINE + '@s.whatsapp.net', text: 'yo', fromMe: true }); await F('msg', { jid: '595971999888@s.whatsapp.net', text: 'personal', fromMe: true }); await F('msg', { jid: cli + '@s.whatsapp.net', message: { reactionMessage: { text: '👍' } } }); await new Promise((r) => setTimeout(r, 500))
ok('grupos, estados, reacciones y charlas personales no entran', sql('select count(*) from wa_messages') === before)
await F('msg', { jid: cli + '@s.whatsapp.net', text: 'Le contesto desde el teléfono', fromMe: true })
ok('lo contestado desde el teléfono se ve y lo marca atendido', await until(async () => { const x = await conv(cli.slice(3)); return x.unread === 0 && x.last_direction === 'outgoing' }))
await F('msg', { jid: cli + '@s.whatsapp.net', message: { imageMessage: { mimetype: 'image/jpeg', caption: 'comprobante', fileLength: 99, url: 'https://mmg.whatsapp.net/no-existe', mediaKey: { type: 'Buffer', data: 'AAAA' } } } })
const det = await until(async () => { const d = (await A('GET', '/whatsapp/conversations/' + k.id)).json; return d.messages.find((m) => m.type === 'image') && d })
const foto = det?.messages.find((m) => m.type === 'image'); ok('foto con su texto', foto?.body === 'comprobante' && foto.media.length === 1)
ok('no se entregan las llaves del archivo a la pantalla', !JSON.stringify(det).includes('mediaKey'))
ok('archivo que WhatsApp ya no tiene: mensaje claro', /ya no tiene/.test((await A('GET', `/whatsapp/messages/${foto.id}/media`)).json?.error ?? ''))
free(); const r = await A('POST', `/whatsapp/conversations/${k.id}/messages`, { text: 'Sale hoy ' + tag, key: 'a' + tag }); ok('se contesta desde el sistema', r.json.status === 'sent' && (await F('x')).sent.at(-1).text === 'Sale hoy ' + tag)
ok('el tilde llega al chat', await until(async () => (await A('GET', '/whatsapp/conversations/' + k.id)).json.messages.at(-1).status === 'sent'))

console.log('\nCortes')
await F('fail', { on: true }); free(); const f = await A('POST', `/whatsapp/conversations/${k.id}/messages`, { text: 'Con corte ' + tag, key: 'b' + tag }); ok('si falla queda en cola, no perdido', f.json.status === 'queued'); await F('fail', { on: false })
await F('close', { code: 428 }); const off = await st(); ok('corte: sigue vinculado y avisa que reconecta', off.configured && !off.connected && !!off.error)
sql(`update outbox set next_try_at = null where status='queued'`)
ok('se reconecta solo, sin otro QR', !!(await until(async () => (await st()).connected, 20000)))
ok('y manda lo pendiente', !!(await until(async () => (await F('x')).sent.find((m) => m.text === 'Con corte ' + tag), 20000)))
await F('close', { code: 401 })
const gone = await until(async () => { const s = await st(); return !s.configured && s }); ok('cerrada desde el teléfono: pide QR y borra la sesión', !!gone && sql('select count(*) from wa_auth') === '0')
ok('avisa en la campanita', Number(sql("select count(*) from notifications where title='WhatsApp se desconectó'")) > 0)
ok('vuelve a mostrar un QR nuevo', !!(await until(async () => (await A('POST', '/whatsapp/qr')).json.qr)))

console.log('\nCambio de número')
await F('scan', { number: '595991222333' }); ok('se conecta otro número', (await until(async () => { const s = await st(); return s.connected && s }))?.number === '595991222333')
ok('desconectar desde el sistema', (await A('DELETE', '/whatsapp/link')).status === 200 && !(await st()).configured && (await F('x')).opened.loggedOut)
ok('la conexión de Winsap no se usa', (await st()).provider === 'qr')
await A('PUT', '/whatsapp/config', { ownerPhone: '' })
summary()
