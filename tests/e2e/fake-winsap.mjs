// Winsap simulado para pruebas: mismo contrato que https://winsap.com.py/api-docs, sin mandar nada a nadie.
// /_ctl permite conectar o cortar la línea, forzar errores y simular mensajes entrantes (con el aviso firmado).
import http from 'node:http'
import { createHmac, randomBytes } from 'node:crypto'
const KEY = process.env.FAKE_KEY ?? 'clave-de-prueba-0001'
const LINE = '595981000111'
const s = { connected: true, receive: false, hooks: [], msgs: [], cursor: 0, fail: null, hook: true, hookLog: [] }
const id = (p) => p + randomBytes(10).toString('hex')
const err = (st, code, error, extra = {}) => [st, { success: false, code, error, ...extra }]
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
async function emit(event, data, { evId = id('evt_'), badSig = false, ageSec = 0 } = {}) {
  if (!s.hook) return []
  const out = []
  for (const h of s.hooks.filter((x) => x.events.includes(event))) {
    const raw = JSON.stringify({ id: evId, event, created_at: new Date().toISOString(), data })
    const ts = String(Math.floor(Date.now() / 1000) - ageSec)
    const sig = 'sha256=' + createHmac('sha256', badSig ? 'otro' : h.secret).update(ts + '.' + raw).digest('hex')
    const st = await fetch(h.url, { method: 'POST', headers: { 'content-type': 'application/json', 'X-Winsap-Timestamp': ts, 'X-Winsap-Signature': sig }, body: raw }).then((r) => r.status).catch(() => 0)
    s.hookLog.push({ event, st }); out.push(st)
  }
  return out
}
const add = (m) => { const x = { id: id('msg_'), cursor: ++s.cursor, channel: 'whatsapp', type: 'text', error: null, name: null, text: null, media: [], reference: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...m }; s.msgs.push(x); return x }
async function route(method, path, q, b, auth) {
  if (path === '/_ctl/state') { Object.assign(s, b); return [200, { ...s, hooks: s.hooks.map((h) => ({ ...h, secret: undefined })) }] }
  if (path === '/_ctl/incoming') { const { opts, silent, ...m } = b; const x = add({ direction: 'incoming', status: 'received', to: LINE, chat_id: (m.from ?? '1') + '@s.whatsapp.net', ...m }); return [200, { message: x, hooks: silent ? [] : await emit('message.received', x, opts) }] }
  if (path === '/_ctl/resend') { const x = s.msgs.find((m) => m.id === b.id); return [200, { hooks: await emit(b.event ?? 'message.received', x, b.opts) }] }
  if (path === '/_ctl/status') { const x = s.msgs.find((m) => m.id === b.id); x.status = b.status; x.error = b.error ?? null; return [200, { hooks: b.silent ? [] : await emit('message.status', x) }] }
  if (!path.startsWith('/api/v1')) return err(404, 'NOT_FOUND', 'no')
  if (auth !== KEY) return err(401, auth ? 'BAD_KEY' : 'NO_KEY', 'clave')
  if (s.fail) return err(s.fail.status, s.fail.code, s.fail.error ?? 'falla forzada', s.fail.extra)
  const p = path.slice(7)
  if (p === '/status') return [200, { success: true, whatsapp: { connected: s.connected, number: s.connected ? LINE : null, via: 'qr', receiving: s.receive }, sms: { connected: false, devices: [] } }]
  if (p === '/whatsapp/settings') { s.receive = b.receive; return [200, { success: true, settings: { enabled: true, receive: s.receive } }] }
  if (p === '/messages/webhooks' && method === 'GET') return [200, { success: true, webhooks: s.hooks.map(({ secret, ...h }) => h) }]
  if (p === '/messages/webhooks') { if (s.hooks.length >= 5) return err(400, 'LIMIT', 'Máximo 5'); const h = { id: s.hooks.length + 1 + Math.floor(Math.random() * 1e6), url: b.url, events: b.events, channels: b.channels, secret: id('whsec_') }; s.hooks.push(h); return [200, { success: true, webhook: h }] }
  if (p.startsWith('/messages/webhooks/') && method === 'DELETE') { s.hooks = s.hooks.filter((h) => String(h.id) !== p.split('/')[3]); return [200, { success: true, deleted: true }] }
  if (p === '/whatsapp/messages' && method === 'POST') {
    const dup = b.reference && s.msgs.find((m) => m.reference === b.reference)
    if (dup) return [202, { success: true, duplicate: true, message: dup, whatsapp_connected: s.connected }]
    if (!/^\d{10,15}$|@/.test(b.to ?? '')) return err(400, 'TO', 'Número inválido')
    if (!b.text) return err(400, 'TEXT', 'Falta el texto')
    return [202, { success: true, message: add({ direction: 'outgoing', status: 'queued', from: LINE, to: b.to, chat_id: b.to + '@s.whatsapp.net', text: b.text, reference: b.reference ?? null, expires_in: b.expires_in }), whatsapp_connected: s.connected }]
  }
  if (p === '/whatsapp/messages') { const l = s.msgs.filter((m) => m.cursor > Number(q.get('after') ?? 0)); const pg = l.slice(0, Number(q.get('limit') ?? 50)); return [200, { success: true, messages: pg, has_more: l.length > pg.length, next: pg.at(-1)?.cursor ?? Number(q.get('after') ?? 0) }] }
  const m = s.msgs.find((x) => x.id === p.split('/')[3])
  if (!m) return err(404, 'NOT_FOUND', 'no existe')
  if (p.endsWith('/media')) return m.media[0]?.ready ? [200, m.media[0].mime_type === 'text/html' ? Buffer.from('<script>alert(1)</script>') : png, m.media[0].mime_type] : err(425, 'MEDIA_NOT_READY', 'espere')
  return [200, { success: true, message: m }]
}
http.createServer((req, res) => {
  const chunks = []; req.on('data', (c) => chunks.push(c)); req.on('end', async () => {
    const u = new URL(req.url, 'http://x'); let b = {}; try { b = JSON.parse(Buffer.concat(chunks).toString() || '{}') } catch { /* vacío */ }
    const [st, body, mime] = await route(req.method, u.pathname, u.searchParams, b, req.headers['x-api-key'])
    res.writeHead(st, { 'content-type': mime ?? 'application/json' }); res.end(Buffer.isBuffer(body) ? body : JSON.stringify(body))
  })
}).listen(Number(process.env.FAKE_PORT ?? 3098), '127.0.0.1', () => console.log('Winsap simulado listo'))
