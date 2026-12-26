// WhatsApp directo: el sistema se vincula como un dispositivo más (igual que WhatsApp Web) escaneando un QR.
// La sesión vive cifrada en la base. Al publicar conviven un rato la versión vieja y la nueva: un candado de Postgres
// garantiza que una sola tenga la conexión abierta, porque dos con la misma sesión se la quitan entre ellas.
import { pathToFileURL } from 'node:url'
import {
  BufferJSON, DisconnectReason, downloadMediaMessage, extractMessageContent, fetchLatestWaWebVersion, generateMessageIDV2, initAuthCreds, makeCacheableSignalKeyStore, makeWASocket, proto,
  type AuthenticationCreds, type AuthenticationState, type WAMessage, type WASocket, type WAVersion,
} from 'baileys'
import bwipjs from 'bwip-js'
import type { Db, Tx } from './db/client.js'
import { decrypt, encrypt } from './secrets.js'
import { WinsapError, type WinsapMessage } from './winsap.js'

export type LinkMessage = WinsapMessage & { raw?: string; own?: boolean }
interface Handlers {
  wanted: () => Promise<boolean>                       // ¿se usa esta forma de conexión?
  onMessage: (m: LinkMessage) => Promise<void>
  onStatus: (id: string, status: string, error: string | null) => Promise<void>
  onRead: (chat: string, phone: string | null) => Promise<void>
  onLinked: (number: string) => Promise<void>
  onUnlinked: (reason: string) => Promise<void>
  bodyOf: (id: string) => Promise<string | null>
  log: (e: unknown) => void
}

const LOCK = 595_984_462
const QR_WAIT = 45_000 // sin nadie mirando la pantalla se deja de pedir el QR
const link = { state: 'off' as 'off' | 'starting' | 'qr' | 'open', qr: null as string | null, error: null as string | null }
let db: Db, h: Handlers
let leader: Tx | null = null
let sock: WASocket | null = null
let wantedAt = 0, retryAt = 0, fails = 0, ticking = false
let version: WAVersion | undefined
const quiet: any = { level: 'silent', child: () => quiet, trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {} } // los registros de la librería llevan datos de los chats

// ---------------------------------------------------------------- Sesión en la base
const encode = (v: unknown) => encrypt(JSON.stringify(v, BufferJSON.replacer))
const decode = (v: string) => { try { return JSON.parse(decrypt(v), BufferJSON.reviver) } catch { return null } }
const save = (rows: [string, unknown][]) => db.query('INSERT INTO wa_auth (id, value) SELECT * FROM unnest($1::text[], $2::text[]) ON CONFLICT (id) DO UPDATE SET value = EXCLUDED.value', [rows.map((r) => r[0]), rows.map((r) => encode(r[1]))])
async function loadCreds(q: Db): Promise<AuthenticationCreds | null> {
  const { rows } = await q.query(`SELECT value FROM wa_auth WHERE id = 'creds'`)
  return rows[0] ? decode(rows[0].value) : null
}
async function authState(): Promise<AuthenticationState> {
  let creds = await loadCreds(db)
  if (!creds?.me) { await db.query('DELETE FROM wa_auth'); creds = initAuthCreds() } // un QR sin escanear no deja restos
  return {
    creds,
    keys: makeCacheableSignalKeyStore({
      get: async (type, ids) => {
        const { rows } = await db.query('SELECT id, value FROM wa_auth WHERE id = ANY($1)', [ids.map((i) => `${type}:${i}`)])
        const out: any = {}
        for (const r of rows) { const v = decode(r.value); if (v) out[r.id.slice(type.length + 1)] = type === 'app-state-sync-key' ? proto.Message.AppStateSyncKeyData.fromObject(v) : v }
        return out
      },
      set: async (data) => {
        const put: [string, unknown][] = [], del: string[] = []
        for (const [type, items] of Object.entries(data)) for (const [id, v] of Object.entries(items ?? {})) v ? put.push([`${type}:${id}`, v]) : del.push(`${type}:${id}`)
        if (put.length) await save(put)
        if (del.length) await db.query('DELETE FROM wa_auth WHERE id = ANY($1)', [del])
      },
    }, quiet),
  }
}
const numberOf = (id?: string | null) => id?.split('@')[0].split(':')[0] || null
let known: { at: number; number: string | null } | null = null
// Número vinculado (aunque en este momento la conexión esté cortada).
export async function linkedNumber(q: Db) {
  if (!known || Date.now() - known.at > 5000) known = { at: Date.now(), number: numberOf((await loadCreds(q))?.me?.id) }
  return known.number
}
export const linkOpen = () => link.state === 'open' && !!sock

// ---------------------------------------------------------------- Mensajes
const personal = (jid?: string | null) => !!jid && /@(s\.whatsapp\.net|lid)$/.test(jid)
async function convert(m: WAMessage, s: WASocket): Promise<LinkMessage | null> {
  const jid = m.key.remoteJid
  if (!jid || !m.key.id || !personal(jid)) return null
  const c = extractMessageContent(m.message)
  if (!c) return null
  let phone: string | null = jid
  if (jid.endsWith('@lid')) phone = m.key.remoteJidAlt ?? await s.signalRepository.lidMapping.getPNForLID(jid).catch(() => null)
  phone = phone?.endsWith('@s.whatsapp.net') ? numberOf(phone) : null
  if (phone && phone === numberOf(s.user?.id)) return null // «Mensaje a ti mismo»
  const file = c.imageMessage ?? c.videoMessage ?? c.audioMessage ?? c.documentMessage ?? c.stickerMessage
  const type = c.imageMessage ? 'image' : c.videoMessage ? 'video' : c.audioMessage ? (c.audioMessage.ptt ? 'voice' : 'audio') : c.documentMessage ? 'document' : c.stickerMessage ? 'sticker' : c.locationMessage || c.liveLocationMessage ? 'location' : 'text'
  const loc = c.locationMessage ?? c.liveLocationMessage
  const text = c.conversation ?? c.extendedTextMessage?.text ?? c.imageMessage?.caption ?? c.videoMessage?.caption ?? c.documentMessage?.caption ?? c.buttonsResponseMessage?.selectedDisplayText ?? c.listResponseMessage?.title ?? c.templateButtonReplyMessage?.selectedDisplayText
    ?? (loc ? `https://maps.google.com/?q=${loc.degreesLatitude},${loc.degreesLongitude}` : c.contactMessage ? `Contacto: ${c.contactMessage.displayName ?? ''}` : null)
  if (!file && !text) return null // reacciones, ediciones, avisos internos
  let raw: string | undefined
  if (file) { const { jpegThumbnail: _t, ...rest } = file as any; const k = Object.keys(c).find((x) => (c as any)[x] === file)!; raw = JSON.stringify({ key: m.key, message: { [k]: rest } }, BufferJSON.replacer) }
  const out = !!m.key.fromMe
  return {
    id: m.key.id, direction: out ? 'outgoing' : 'incoming', type, status: out ? 'sent' : 'received', error: null, reference: null, from: out ? numberOf(s.user?.id) : phone, to: out ? phone : numberOf(s.user?.id),
    chat_id: jid, name: out ? null : m.pushName ?? null, text: text || null, raw, own: out, created_at: new Date(Number(m.messageTimestamp ?? Date.now() / 1000) * 1000).toISOString(),
    media: file ? [{ ready: true, mime_type: file.mimetype ?? undefined, filename: c.documentMessage?.fileName ?? undefined, size: Number((file as any).fileLength) || undefined }] : [],
  }
}

export interface LinkFile { mime: string; name: string; data: Buffer }
export async function linkSend(to: string, text: string, id: string, file?: LinkFile) {
  const s = sock
  if (!s || !linkOpen()) throw new WinsapError(0, 'OFFLINE', 'WhatsApp se está reconectando: se reintenta solo.')
  try {
    let jid = to
    if (!to.includes('@')) {
      const r = (await s.onWhatsApp(to))?.[0]
      if (!r?.exists) throw new WinsapError(400, 'NOT_ON_WHATSAPP', 'Ese número no tiene WhatsApp')
      jid = r.jid
    }
    const caption = text || undefined
    const content = !file ? { text, linkPreview: null } : /^image\/(jpeg|png|webp)$/.test(file.mime) ? { image: file.data, caption, mimetype: file.mime } : file.mime === 'video/mp4' ? { video: file.data, caption, mimetype: file.mime }
      : file.mime.startsWith('audio/') ? { audio: file.data, mimetype: file.mime } : { document: file.data, mimetype: file.mime, fileName: file.name, caption }
    await s.sendMessage(jid, content, { messageId: id })
  } catch (e) { throw e instanceof WinsapError ? e : new WinsapError(0, 'SEND', 'WhatsApp no tomó el mensaje: se reintenta solo.') }
}
// Foto de perfil, si la persona la deja ver. undefined: no se pudo consultar ahora; null: no tiene o la oculta.
export async function linkAvatar(jid: string): Promise<Buffer | null | undefined> {
  const s = sock
  if (!s || !linkOpen()) return undefined
  try {
    const url = await s.profilePictureUrl(jid, 'preview', 8000)
    if (!url) return null
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) })
    const b = r.ok ? Buffer.from(await r.arrayBuffer()) : null
    return b && b.length < 400_000 && b[0] === 0xff && b[1] === 0xd8 ? b : null
  } catch (e: any) { return [401, 403, 404].includes(Number(e?.output?.statusCode ?? e?.data)) ? null : undefined }
}
export const linkRead = async (chat: string, ids: string[]) => { if (sock && linkOpen() && ids.length) await sock.readMessages(ids.map((id) => ({ remoteJid: chat, id, fromMe: false }))) }
export async function linkRevoke(chat: string, id: string) {
  if (!sock || !linkOpen()) throw new WinsapError(409, 'OFFLINE', 'WhatsApp no está conectado en este momento')
  await sock.sendMessage(chat, { delete: { remoteJid: chat, id, fromMe: true } })
}
export const newMessageId = () => generateMessageIDV2(sock?.user?.id)

export async function linkMedia(raw: string) {
  const m = JSON.parse(raw, BufferJSON.reviver) as WAMessage
  const f: any = Object.values(m.message ?? {})[0]
  if (Number(f?.fileLength) > 64 * 1024 * 1024) throw new WinsapError(400, 'TOO_BIG', 'El archivo es muy grande: abrilo desde el teléfono.')
  try {
    const s = sock
    const data = await downloadMediaMessage(m, 'buffer', {}, s && linkOpen() ? { logger: quiet, reuploadRequest: s.updateMediaMessage } : undefined)
    return { mime: String(f?.mimetype ?? 'application/octet-stream').split(';')[0].trim().toLowerCase(), data }
  } catch { throw new WinsapError(400, 'MEDIA', 'WhatsApp ya no tiene este archivo. Buscalo en el teléfono.') }
}

// ---------------------------------------------------------------- Conexión
const STATUS: Record<number, string> = { 0: 'failed', 2: 'sent', 3: 'delivered', 4: 'read', 5: 'read' }
function drop() {
  const s = sock; sock = null; link.qr = null; link.state = 'off'
  if (s) { s.ev.removeAllListeners('connection.update'); s.ev.removeAllListeners('messages.upsert'); s.ev.removeAllListeners('messages.update'); s.ev.removeAllListeners('chats.update'); try { void s.end(undefined) } catch { /* ya estaba cerrada */ } }
}
async function wipe() { await db.query('DELETE FROM wa_auth'); known = null }

async function open() {
  link.state = 'starting'
  const auth = await authState()
  // Solo pruebas: reemplaza la conexión por una simulada. En producción no existe.
  const make: typeof makeWASocket = process.env.WA_FAKE && process.env.NODE_ENV !== 'production' ? (await import(pathToFileURL(process.env.WA_FAKE).href)).makeWASocket : makeWASocket
  const s = make({
    auth, logger: quiet, ...(version ? { version } : {}), syncFullHistory: false, shouldSyncHistoryMessage: () => false, emitOwnEvents: false,
    markOnlineOnConnect: false, // si figura «en línea» acá, el teléfono deja de sonar
    shouldIgnoreJid: (jid) => !personal(jid), getMessage: async (k) => { const t = k.id ? await h.bodyOf(k.id) : null; return t ? { conversation: t } : undefined },
  })
  sock = s
  let jobs = Promise.resolve()
  const queue = (fn: () => Promise<unknown>) => { jobs = jobs.then(fn).then(() => {}, h.log) } // en orden, y una falla no frena al resto
  s.ev.on('creds.update', (patch) => { Object.assign(auth.creds, patch); queue(() => sock === s ? save([['creds', auth.creds]]) : Promise.resolve()) })
  s.ev.on('messages.upsert', ({ messages }) => { for (const m of messages) queue(async () => { const x = await convert(m, s); if (x) await h.onMessage(x) }) })
  s.ev.on('messages.update', (list) => { for (const { key, update } of list) if (key.fromMe && key.id && update.status != null && STATUS[update.status]) queue(() => h.onStatus(key.id!, STATUS[update.status!], update.status === 0 ? 'WhatsApp no lo entregó' : null)) })
  s.ev.on('chats.update', (list) => { for (const c of list) if (c.id && c.unreadCount === 0 && personal(c.id)) queue(() => h.onRead(c.id!, c.id!.endsWith('@lid') ? null : numberOf(c.id))) }) // leído en el teléfono
  s.ev.on('connection.update', (u) => {
    if (sock !== s) return
    if (u.qr) { link.qr = u.qr; link.state = 'qr'; link.error = null; fails = 0 }
    if (u.connection === 'open') {
      Object.assign(link, { state: 'open', qr: null, error: null }); fails = 0; known = null
      const n = numberOf(s.user?.id)
      if (n) queue(() => h.onLinked(n))
    }
    if (u.connection !== 'close') return
    const code = Number((u.lastDisconnect?.error as any)?.output?.statusCode) || 0
    const wasQr = link.state === 'qr'
    // Los datos de la vinculación recién hecha se guardan antes de volver a abrir (WhatsApp pide reconectar apenas se escanea).
    queue(async () => {
      if (sock !== s) return
      drop()
      if (code === DisconnectReason.loggedOut || code === DisconnectReason.forbidden) {
        const had = await linkedNumber(db)
        await wipe()
        link.error = code === DisconnectReason.forbidden ? 'WhatsApp rechazó este número. Revisá en el teléfono si la cuenta tiene algún aviso.' : had ? 'Se cerró la sesión desde el teléfono. Escaneá el QR de nuevo.' : null
        if (had && link.error) await h.onUnlinked(link.error)
        retryAt = Date.now() + 3000
      } else if (code === DisconnectReason.restartRequired) { retryAt = 0; void tick() }
      else if (wasQr) retryAt = Date.now() + 1000 // el QR venció: se pide otro si alguien sigue mirando
      else {
        if (code === 405) version = (await fetchLatestWaWebVersion().catch(() => null))?.version // WhatsApp exige una versión más nueva
        fails++; link.error = 'Sin conexión con WhatsApp: se reintenta solo.'
        retryAt = Date.now() + Math.min(2000 * 2 ** Math.min(fails, 7), 300_000)
      }
    })
  })
}

async function tick() {
  if (ticking) return
  ticking = true
  try {
    if (!leader) {
      const c = await db.connect()
      const { rows } = await c.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK]).catch((e) => { c.release(true); throw e })
      if (!rows[0].ok) { c.release(); return }
      leader = c
      c.on('error', () => { if (leader === c) { leader = null; c.release(true); drop() } })
    } else {
      const c = leader // además mantiene viva la conexión que sostiene el candado
      try { await c.query('SELECT 1') } catch { if (leader === c) { leader = null; c.release(true); drop() } return }
    }
    if (!(await h.wanted())) { if (sock) drop(); link.error = null; return }
    const linked = await linkedNumber(db)
    if (sock) { if (!linked && link.state === 'qr' && Date.now() - wantedAt > QR_WAIT) drop(); return }
    if (Date.now() < retryAt || (!linked && Date.now() - wantedAt > QR_WAIT)) return
    await open()
  } catch (e) { drop(); link.error = 'No se pudo abrir la conexión con WhatsApp: se reintenta solo.'; retryAt = Date.now() + 10_000; h.log(e) } finally { ticking = false }
}

export function startLink(pool: Db, handlers: Handlers) {
  db = pool; h = handlers
  void tick()
  setInterval(() => void tick(), 5000)
}

// Lo que ve la pantalla de Conexión. Pedirlo mantiene vivo el QR mientras alguien lo mira.
let drawn: { qr: string; img: string } | null = null
export async function linkQr() {
  wantedAt = Date.now()
  if (h && !sock) void tick()
  if (link.qr && drawn?.qr !== link.qr) drawn = { qr: link.qr, img: 'data:image/png;base64,' + (await bwipjs.toBuffer({ bcid: 'qrcode', text: link.qr, scale: 5, eclevel: 'L', padding: 4, backgroundcolor: 'FFFFFF' } as any)).toString('base64') }
  return { state: link.state, qr: link.qr ? drawn!.img : null, error: link.error }
}
export const linkError = () => link.error

export async function unlink() {
  const s = sock
  if (s && linkOpen()) await Promise.race([s.logout().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]) // también lo saca de «Dispositivos vinculados»
  drop(); await wipe()
  link.error = null; fails = 0; retryAt = 0
}
