// Conexión de WhatsApp simulada (WA_FAKE=/e2e/fake-wa.mjs): mismos eventos que la librería real, sin hablar con WhatsApp.
// Se maneja por HTTP en :3097. No existe en producción.
import http from 'node:http'
import { EventEmitter } from 'node:events'
let cur = null, n = 0
const sent = [], opened = { count: 0 }
export function makeWASocket(cfg) {
  const ev = new EventEmitter(), c = cfg.auth.creds
  const s = {
    ev, cfg, user: c.me ? { id: c.me.id } : undefined, signalRepository: { lidMapping: { getPNForLID: async (l) => (l === '777@lid' ? '595971777777:0@s.whatsapp.net' : null) } },
    onWhatsApp: async (p) => (String(p).endsWith('404404') ? [] : [{ exists: true, jid: p + '@s.whatsapp.net' }]),
    sendMessage: async (jid, content, o) => { if (s.fail) throw new Error('corte'); sent.push({ jid, text: content.text, id: o.messageId }); setTimeout(() => status(o.messageId, 2), 30); return { key: { id: o.messageId } } },
    updateMediaMessage: async (m) => m, logout: async () => { opened.loggedOut = true; close(401) }, end: () => { if (cur === s) cur = null },
  }
  cur = s; opened.count++
  setTimeout(() => (c.me ? ev.emit('connection.update', { connection: 'open' }) : ev.emit('connection.update', { qr: 'qr-de-prueba-' + ++n })), 50)
  return s
}
const close = (code) => cur?.ev.emit('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: code } } } })
const status = (id, st) => cur?.ev.emit('messages.update', [{ key: { id, fromMe: true }, update: { status: st } }])
http.createServer((req, res) => {
  let d = ''; req.on('data', (x) => { d += x }); req.on('end', () => {
    const b = JSON.parse(d || '{}'), a = req.url.slice(1)
    if (a === 'scan') { cur.cfg.auth.creds.me = { id: b.number + ':7@s.whatsapp.net' }; cur.ev.emit('creds.update', { me: { id: b.number + ':7@s.whatsapp.net' } }); close(515) }
    if (a === 'close') close(b.code)
    if (a === 'status') status(b.id, b.status)
    if (a === 'fail') cur.fail = b.on
    if (a === 'msg') cur.ev.emit('messages.upsert', { type: 'notify', messages: [{ key: { remoteJid: b.jid, remoteJidAlt: b.alt, id: b.id ?? 'M' + Date.now() + Math.random(), fromMe: !!b.fromMe }, pushName: b.name, messageTimestamp: Math.floor(Date.now() / 1000), message: b.message ?? { conversation: b.text } }] })
    res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ sent, opened, active: !!cur, qr: n }))
  })
}).on('error', () => {}).listen(3097, '127.0.0.1')
