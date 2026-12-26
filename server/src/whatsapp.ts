import { createHmac, timingSafeEqual } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { requirePerm } from './auth.js'
import { BASES, VARS, DEFAULT_COLUMNS, baseOf, boardColumns, chatColumn, chatText, columnOf, columnSchema, type BoardColumn } from './board.js'
import { chatReply } from './chatbot.js'
import { HttpError, withTx, type Db, type Tx } from './db/client.js'
import { notify } from './notifications.js'
import { STAGE_TEXT, stageOf } from './orderflow.js'
import { storePhones, waConfig } from './ordermessage.js'
import { publicBase } from './payments.js'
import { deleteSecret, getSecret, setSecret } from './secrets.js'
import { enqueue, getSetting } from './services.js'
import { linkAvatar, linkError, linkMedia, linkOpen, linkQr, linkRead, linkRevoke, linkSend, linkedNumber, newMessageId, startLink, unlink, type LinkMessage } from './walink.js'
import { waReportRoutes } from './wareport.js'
import { WinsapError, normPhone, winsap, winsapMedia, type WinsapMessage } from './winsap.js'

type Q = Db | Tx
const KEY = 'winsap_api_key'
const HOOK = 'winsap_webhook_secret'
const REF = 'samantha-ob-'
const PER_MINUTE = 15        // Winsap acepta 20 por minuto: se deja lugar para lo que se escribe a mano.
const MAX_AGE_H = 24         // Un aviso de ayer ya no sirve: no se manda tarde.
const RANK: Record<string, number> = { queued: 0, sent: 1, delivered: 2, read: 3 }

// Estado de la conexión (no son preferencias): cursor de lectura, último error, última actividad.
const getState = (q: Q) => getSetting(q, 'whatsapp_state')
const setState = (q: Q, patch: object) => q.query(`INSERT INTO settings (key, value) VALUES ('whatsapp_state', $1) ON CONFLICT (key) DO UPDATE SET value = settings.value || $1`, [JSON.stringify(patch)])
// Dos formas de conectar: el QR propio (la normal) o una cuenta de Winsap. Se usa una sola a la vez.
const viaWinsap = async (q: Q) => (await getState(q)).provider === 'winsap'
const configured = async (db: Db) => (await viaWinsap(db)) ? !!(await getSecret(db, KEY)) : !!(await linkedNumber(db))
const preview = (type: string, text?: string | null) => text?.trim() || ({ image: '📷 Foto', video: '🎬 Video', audio: '🎤 Audio', voice: '🎤 Nota de voz', document: '📎 Documento', sticker: 'Sticker', location: '📍 Ubicación' } as Record<string, string>)[type] || 'Mensaje'

// Columnas donde una consulta ya está terminada.
const closedIds = (cols: BoardColumn[]) => ['done', 'cancelled', ...cols.filter((c) => c.base === 'done' || c.base === 'cancelled').map((c) => c.id)]
// Al contestar, la consulta sale de la espera.
const answered = async (q: Q, id: number) => { const cols = await boardColumns(q), from = cols.filter((c) => c.base === 'waiting').map((c) => c.id); await q.query('UPDATE wa_conversations SET unread = 0, archived = false, stage = CASE WHEN stage = ANY($2) THEN $3 ELSE stage END WHERE id = $1', [id, ['waiting', ...from], chatColumn('processing', cols).id]) }
const KEY_OF_ORDER = 'COALESCE(wa_chat, wa_phone(phone))'

// ---------------------------------------------------------------- Conversaciones
async function conversationFor(q: Q, c: { phone?: string | null; chatId?: string | null; name?: string | null; stage?: string }) {
  const phone = normPhone(c.phone)
  const key = phone ?? c.chatId
  if (!key) return null
  const { rows } = await q.query(
    `INSERT INTO wa_conversations (key, phone, chat_id, name, stage) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (key) DO UPDATE SET chat_id = COALESCE(EXCLUDED.chat_id, wa_conversations.chat_id), name = COALESCE(EXCLUDED.name, wa_conversations.name) RETURNING *`,
    [key, phone, c.chatId ?? null, c.name?.trim() || null, c.stage ?? 'waiting'])
  return rows[0]
}
const touch = (q: Q, id: number, m: { text: string; direction: string; at: string | Date }) => q.query(
  `UPDATE wa_conversations SET last_text = $2, last_direction = $3, last_at = $4 WHERE id = $1 AND (last_at IS NULL OR last_at <= $4)`, [id, m.text.slice(0, 300), m.direction, m.at])

async function updateStatus(q: Q, m: WinsapMessage) {
  const mine = m.reference?.startsWith(REF) ? Number(m.reference.slice(REF.length)) || null : null
  // El estado solo avanza: un aviso atrasado de «salió» no pisa uno de «leído».
  const { rows: ob } = await q.query('SELECT id, delivery FROM outbox WHERE provider_id = $1 OR id = $2 ORDER BY (provider_id = $1) DESC NULLS LAST LIMIT 1', [m.id, mine])
  const { rows: ms } = await q.query('SELECT id, status FROM wa_messages WHERE provider_id = $1 OR outbox_id = $2 LIMIT 1', [m.id, mine])
  const better = (cur?: string | null) => m.status === 'failed' ? !['delivered', 'read'].includes(cur ?? '') : (RANK[m.status] ?? -1) > (RANK[cur ?? ''] ?? -1)
  if (ob[0] && better(ob[0].delivery)) await q.query(`UPDATE outbox SET provider_id = $2, delivery = $3, last_error = $4, status = CASE WHEN $3 = 'failed' THEN 'failed' ELSE 'sent' END, sent_at = COALESCE(sent_at, now()) WHERE id = $1`, [ob[0].id, m.id, m.status, m.error])
  if (ms[0] && better(ms[0].status)) await q.query('UPDATE wa_messages SET provider_id = $2, status = $3, error = $4 WHERE id = $1', [ms[0].id, m.id, m.status, m.error])
  return !!(ob[0] || ms[0])
}

// Guarda un mensaje de Winsap (aviso o lectura de respaldo). Devuelve la conversación solo si es un mensaje entrante nuevo.
export async function storeMessage(q: Q, m: LinkMessage): Promise<{ conversation: any; recent: boolean } | null> {
  const media = JSON.stringify(m.media ?? [])
  if (m.direction === 'outgoing') {
    if (await updateStatus(q, m)) return null
    let { rows } = await q.query('SELECT id FROM wa_conversations WHERE key = $1 OR chat_id = $2 LIMIT 1', [normPhone(m.to), m.chat_id])
    // Escrito desde el teléfono a alguien nuevo: se abre su conversación. Con Winsap no, porque otros programas usan la misma cuenta.
    if (!rows[0] && m.own) rows = [await conversationFor(q, { phone: m.to, chatId: m.chat_id, stage: 'done' })].filter(Boolean)
    if (!rows[0]) return null
    const ins = await q.query(`INSERT INTO wa_messages (conversation_id, provider_id, direction, type, body, media, status, error, created_at, raw) VALUES ($1,$2,'outgoing',$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (provider_id) DO NOTHING RETURNING id`,
      [rows[0].id, m.id, m.type, m.text, media, m.status, m.error, m.created_at, m.raw ?? null])
    if (ins.rows[0]) {
      await touch(q, rows[0].id, { text: preview(m.type, m.text), direction: 'outgoing', at: m.created_at })
      // Ya le contestaron: deja de estar «en espera» y sin leer.
      if ((await q.query('SELECT 1 FROM wa_conversations WHERE id = $1 AND (last_in_at IS NULL OR last_in_at <= $2)', [rows[0].id, m.created_at])).rowCount) await answered(q, rows[0].id)
    }
    return null
  }
  const conv = await conversationFor(q, { phone: m.from, chatId: m.chat_id, name: m.name })
  if (!conv) return null
  const { rows } = await q.query(
    `INSERT INTO wa_messages (conversation_id, provider_id, direction, type, body, media, status, created_at, raw) VALUES ($1,$2,'incoming',$3,$4,$5,'received',$6,$7)
     ON CONFLICT (provider_id) DO UPDATE SET media = EXCLUDED.media RETURNING id, (xmax = 0) AS inserted`, [conv.id, m.id, m.type, m.text, media, m.created_at, m.raw ?? null])
  if (!rows[0].inserted) return null
  // Lo que viene del historial entra ya leído; solo lo de las últimas 24 horas pide atención.
  const recent = Date.now() - new Date(m.created_at).getTime() < 24 * 3600_000
  const cols = await boardColumns(q), closed = closedIds(cols)
  await touch(q, conv.id, { text: preview(m.type, m.text), direction: 'incoming', at: m.created_at })
  await q.query(
    `UPDATE wa_conversations SET last_in_at = GREATEST(last_in_at, $2), unread = unread + $3, archived = archived AND $3 = 0, board_hidden = board_hidden AND $3 = 0,
       board_pos = CASE WHEN $3 = 1 THEN NULL ELSE board_pos END, stage = CASE WHEN $3 = 1 AND stage = ANY($4) THEN $5 WHEN $3 = 0 AND last_in_at IS NULL THEN 'done' ELSE stage END WHERE id = $1`, [conv.id, m.created_at, recent ? 1 : 0, closed, chatColumn('waiting', cols).id])
  await linkOrder(q, conv.key, m.text)
  if (recent) await q.query(`UPDATE orders SET board_pos = NULL WHERE board_pos IS NOT NULL AND ${KEY_OF_ORDER} = $1`, [conv.key]) // un mensaje nuevo sube la tarjeta
  return { conversation: conv, recent }
}

// Si alguien escribe desde otro teléfono que el de la compra y reenvía el detalle (número y total) o el enlace de su pedido, el
// chat se une a ese pedido. El número solo no alcanza: nadie se «apropia» de un pedido probando números.
async function linkOrder(q: Q, key: string, text: string | null) {
  const n = /\bP-\d{6,}\b/.exec(text ?? '')?.[0]
  if (!n) return
  const { rows } = await q.query(`SELECT id, total, lookup_token FROM orders WHERE number = $1 AND wa_chat IS NULL AND created_at > now() - interval '3 days' AND wa_phone(phone) IS DISTINCT FROM $2`, [n, key])
  if (rows[0] && (text!.includes(`Total: Gs. ${Number(rows[0].total).toLocaleString('es-PY')}*`) || text!.includes(`token=${rows[0].lookup_token}`))) await q.query('UPDATE orders SET wa_chat = $2 WHERE id = $1', [rows[0].id, key])
}

async function onIncoming(db: Db, m: WinsapMessage, r: { conversation: any; recent: boolean }) {
  if (!r.recent) return
  const c = r.conversation
  if (m.type === 'text' && m.text && c.phone && Date.now() - new Date(m.created_at).getTime() < 5 * 60_000 && (await waConfig(db)).botReply) {
    const answer = await chatReply(db, 'whatsapp', c.phone, m.text.slice(0, 1000)) // ya avisa al equipo
    await enqueue(db, { phone: c.phone, body: answer, kind: 'bot', dedupeKey: 'bot:' + m.id })
    await flushWhatsapp(db)
    return
  }
  await notify(db, { type: 'chat_inquiry', title: `WhatsApp de ${c.custom_name ?? c.name ?? c.phone ?? 'un cliente'}`, body: preview(m.type, m.text).slice(0, 140), link: `/whatsapp?chat=${c.id}`, dedupeKey: `wa:${c.id}:${Math.floor(Date.now() / (30 * 60_000))}` }).catch(() => {})
}

// ---------------------------------------------------------------- Envío
// Manda los WhatsApp en cola. Cada fila se «toma» antes de enviarla, así dos procesos a la vez no la mandan dos veces;
// además Winsap descarta repetidos por `reference`.
export async function flushWhatsapp(db: Db) {
  const direct = !(await viaWinsap(db)), linked = direct && !!(await linkedNumber(db))
  // Vinculado pero reconectando (o la conexión la tiene otro proceso): se espera; solo se cierran los vencidos.
  const wait = linked && !linkOpen()
  const { rows: ids } = await db.query(`SELECT id FROM outbox WHERE status = 'queued' AND channel = 'whatsapp' AND ${wait ? `created_at < now() - interval '${MAX_AGE_H} hours' AND` : ''} (next_try_at IS NULL OR next_try_at <= now()) ORDER BY (kind = 'chat') DESC, id LIMIT 50`)
  const out = { sent: 0, skipped: 0, attempted: ids.length }
  if (!ids.length) return out
  const key = direct ? null : await getSecret(db, KEY)
  const { cfg, owner } = await storePhones(db)
  for (const { id } of ids) {
    const { rows } = await db.query(`UPDATE outbox SET claimed_at = now() WHERE id = $1 AND status = 'queued' AND (claimed_at IS NULL OR claimed_at < now() - interval '1 minute') RETURNING *`, [id])
    const m = rows[0]
    if (!m) continue
    const close = async (status: 'failed' | 'skipped', why: string) => {
      await db.query('UPDATE outbox SET status = $2, last_error = $3, claimed_at = NULL WHERE id = $1', [id, status, why])
      await db.query(`UPDATE wa_messages SET status = 'failed', error = $2 WHERE outbox_id = $1`, [id, why])
      if (status === 'skipped') out.skipped++
    }
    if (!key && !linked) { await close('skipped', 'WhatsApp no está conectado'); continue }
    if (m.kind === 'auto') {
      const on = { owner: cfg.notifyOwner, customer: cfg.notifyCustomers, manager: cfg.notifyManager, supplier: cfg.notifySuppliers }[m.audience as 'owner']
      if (!on) { await close('skipped', 'Este tipo de aviso está apagado'); continue }
    }
    if (Date.now() - new Date(m.created_at).getTime() > MAX_AGE_H * 3600_000) { await close('failed', m.last_error ? `Venció sin poder salir: ${m.last_error}` : 'Venció sin poder salir'); continue }
    const to = String(m.to_phone ?? '').includes('@') ? m.to_phone : normPhone(m.to_phone) ?? (m.audience === 'manager' ? owner : null)
    if (!to) { await close('failed', `El teléfono «${m.to_phone ?? ''}» no es válido`); continue }
    // La cuenta sale de la base e incluye lo que otro proceso está mandando en este momento: el límite es de la cuenta, no de cada proceso.
    const { rows: r } = await db.query(`SELECT COUNT(*)::int AS n FROM outbox WHERE channel = 'whatsapp' AND id <> $1 AND ((provider_id IS NOT NULL AND sent_at > now() - interval '1 minute') OR (status = 'queued' AND claimed_at > now() - interval '1 minute'))`, [id])
    if (r[0].n >= PER_MINUTE + (m.kind === 'chat' ? 4 : 0)) { await db.query(`UPDATE outbox SET claimed_at = NULL, next_try_at = now() + interval '20 seconds' WHERE id = $1`, [id]); continue }
    try {
      if (direct && out.sent) await new Promise((r) => setTimeout(r, 1500)) // de a uno, como lo haría una persona
      const { message } = direct ? { message: await sendDirect(db, m, to) } : await winsap<{ message: WinsapMessage }>(key!, 'POST', '/whatsapp/messages', { to, text: String(m.body).slice(0, 4096), reference: REF + id, expires_in: m.kind === 'auto' ? 21600 : 3600 })
      out.sent++
      await db.query(`UPDATE outbox SET status = 'sent', sent_at = now(), attempts = attempts + 1, last_error = NULL, claimed_at = NULL, provider_id = $2, delivery = COALESCE(delivery, $3) WHERE id = $1`, [id, message.id, message.status])
      if (m.audience === 'customer') await saveOutgoing(db, m, message)
      if (out.sent === 1) await setState(db, { lastError: null })
    } catch (e: any) {
      if (e instanceof WinsapError && !e.temporary) { await close('failed', e.message); continue }
      const wait = e instanceof WinsapError ? Math.min(Math.max(e.retryAfter ?? (e.status === 429 ? 30 : 60), 5), 3600) : 300
      await db.query(`UPDATE outbox SET attempts = attempts + 1, last_error = $2, claimed_at = NULL, next_try_at = now() + make_interval(secs => $3) WHERE id = $1`, [id, e.message, wait])
      if (!(e instanceof WinsapError)) continue
      await setState(db, { lastError: e.message, lastErrorAt: new Date().toISOString() })
      break // la falla es de la conexión, no de este mensaje: insistir con los demás solo la empeora
    }
  }
  return out
}

// El id se decide y se guarda antes de mandar: así la confirmación encuentra su mensaje aunque llegue enseguida,
// y un reintento usa el mismo id, que WhatsApp no muestra dos veces.
async function sendDirect(db: Db, m: any, to: string): Promise<WinsapMessage> {
  const id = m.provider_id ?? newMessageId()
  await db.query('UPDATE outbox SET provider_id = $2 WHERE id = $1', [m.id, id])
  const file = m.file_id ? (await db.query('SELECT name, mime, data FROM wa_files WHERE id = $1', [m.file_id])).rows[0] : undefined
  await linkSend(to, String(m.body).slice(0, 4096), id, file)
  const { rows } = await db.query('SELECT delivery FROM outbox WHERE id = $1', [m.id])
  return { id, direction: 'outgoing', type: 'text', status: rows[0]?.delivery ?? 'queued', error: null, from: null, to, chat_id: to.includes('@') ? to : null, name: null, text: m.body, reference: null, created_at: new Date().toISOString() }
}

// Lo que sale hacia un cliente también se ve en su conversación.
async function saveOutgoing(db: Db, m: any, w: WinsapMessage) {
  const { rows } = await db.query(`UPDATE wa_messages SET provider_id = $2, status = CASE WHEN status IN ('delivered','read') THEN status ELSE $3 END, error = NULL WHERE outbox_id = $1 RETURNING id`, [m.id, w.id, w.status])
  if (rows[0]) return
  const conv = await conversationFor(db, { phone: m.to_phone, chatId: String(m.to_phone).includes('@') ? m.to_phone : w.chat_id, stage: 'done' })
  if (!conv) return
  await db.query(`INSERT INTO wa_messages (conversation_id, provider_id, outbox_id, direction, body, status) VALUES ($1,$2,$3,'outgoing',$4,$5) ON CONFLICT DO NOTHING`, [conv.id, w.id, m.id, m.body, w.status])
  // Un aviso automático no tapa el mensaje del cliente que todavía nadie leyó.
  if (!(m.kind === 'auto' && conv.unread > 0)) await touch(db, conv.id, { text: m.body, direction: 'outgoing', at: new Date() })
}

// Respaldo de los avisos: si alguno se perdió (servidor reiniciando, corte), se lee lo que falta. También repasa lo que quedó sin confirmar.
let syncing = false
export async function syncWhatsapp(db: Db) {
  const key = await getSecret(db, KEY)
  if (!key || syncing || !(await viaWinsap(db))) return
  syncing = true
  try {
    let after = Number((await getState(db)).cursor ?? 0)
    for (let page = 0; page < 10; page++) {
      const r = await winsap<{ messages: WinsapMessage[]; has_more: boolean; next: number }>(key, 'GET', `/whatsapp/messages?limit=200&after=${after}`)
      for (const m of r.messages) {
        const got = await withTx(db, (tx) => storeMessage(tx, m))
        if (got) await onIncoming(db, m, got).catch(() => {})
      }
      if (Number(r.next) > after) { after = Number(r.next); await setState(db, { cursor: after }) }
      if (!r.has_more) break
    }
    const { rows } = await db.query(`SELECT provider_id FROM outbox WHERE provider_id IS NOT NULL AND delivery IN ('queued','sent') AND sent_at BETWEEN now() - interval '12 hours' AND now() - interval '2 minutes' ORDER BY id DESC LIMIT 10`)
    for (const o of rows) await updateStatus(db, (await winsap<{ message: WinsapMessage }>(key, 'GET', '/whatsapp/messages/' + o.provider_id)).message)
    await setState(db, { lastSyncAt: new Date().toISOString(), lastError: null })
    await db.query(`DELETE FROM wa_events WHERE received_at < now() - interval '7 days'`)
  } catch (e: any) {
    if (!(e instanceof WinsapError)) throw e
    await setState(db, { lastError: e.message, lastErrorAt: new Date().toISOString() })
  } finally { syncing = false }
}

// ---------------------------------------------------------------- Avisos de Winsap (webhook firmado)
export function winsapWebhookRoutes(parent: FastifyInstance, db: Db) {
  parent.register(async (app) => {
    // La firma se calcula sobre el cuerpo tal cual llegó, antes de interpretarlo.
    app.removeContentTypeParser('application/json')
    app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => done(null, body))
    app.post('/winsap', async (req, reply) => {
      const secret = await getSecret(db, HOOK)
      const ts = String(req.headers['x-winsap-timestamp'] ?? '')
      const given = Buffer.from(String(req.headers['x-winsap-signature'] ?? ''))
      const raw = typeof req.body === 'string' ? req.body : ''
      if (!secret) return reply.code(403).send({ error: 'WhatsApp no está conectado' })
      const good = Buffer.from('sha256=' + createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex'))
      if (given.length !== good.length || !timingSafeEqual(given, good) || !(Math.abs(Date.now() / 1000 - Number(ts)) <= 300)) return reply.code(401).send({ error: 'Firma inválida' })
      let ev: { id?: string; event?: string; data?: WinsapMessage }
      try { ev = JSON.parse(raw) } catch { return reply.code(400).send({ error: 'Cuerpo inválido' }) }
      const m = ev.data
      if (!(await viaWinsap(db))) return { ok: true } // se usa el QR propio: lo de la otra línea no entra
      await setState(db, { lastEventAt: new Date().toISOString() })
      if (!ev.id || !m?.id || !m.direction || (m.channel && m.channel !== 'whatsapp')) return { ok: true } // aviso de prueba u otro canal
      // Marca y mensaje van juntos: si algo falla no queda marcado y el reintento de Winsap lo procesa.
      const got = await withTx(db, async (tx) => {
        const { rowCount } = await tx.query('INSERT INTO wa_events (id) VALUES ($1) ON CONFLICT DO NOTHING', [ev.id])
        return rowCount ? storeMessage(tx, m) : null
      })
      if (got) void onIncoming(db, m, got).catch((e) => req.log.error(e)) // Winsap espera 10 s como mucho: el asistente responde aparte
      return { ok: true }
    })
  })
}

// ---------------------------------------------------------------- Conexión
export function startWhatsapp(db: Db, log: (e: unknown) => void) {
  startLink(db, {
    log,
    wanted: async () => !(await viaWinsap(db)),
    onMessage: async (m) => {
      await setState(db, { lastEventAt: new Date().toISOString() })
      const got = await withTx(db, (tx) => storeMessage(tx, m))
      if (got) void onIncoming(db, m, got).catch(log)
    },
    onStatus: async (id, status, error) => {
      const { rows } = await db.query('SELECT id FROM outbox WHERE provider_id = $1', [id])
      await updateStatus(db, { id, status, error, reference: rows[0] ? REF + rows[0].id : null } as WinsapMessage)
    },
    onLinked: async (number) => {
      if ((await getState(db)).linked !== number) await db.query(`INSERT INTO audit_log (user_id, action, entity, detail) VALUES (NULL,'whatsapp.link','settings',$1)`, [JSON.stringify({ number })])
      await setState(db, { linked: number, lastError: null })
      await flushWhatsapp(db)
    },
    onUnlinked: async (reason) => {
      await setState(db, { linked: null, lastError: reason, lastErrorAt: new Date().toISOString() })
      await notify(db, { type: 'chat_inquiry', title: 'WhatsApp se desconectó', body: reason, link: '/whatsapp?ver=conexion', dedupeKey: `wa-off:${Math.floor(Date.now() / 3600_000)}` })
    },
    onRead: async (chat, phone) => { await db.query('UPDATE wa_conversations SET unread = 0 WHERE unread > 0 AND (chat_id = $1 OR key = $2)', [chat, normPhone(phone)]) },
    bodyOf: async (id) => (await db.query('SELECT body FROM outbox WHERE provider_id = $1 UNION ALL SELECT body FROM wa_messages WHERE provider_id = $1 LIMIT 1', [id])).rows[0]?.body ?? null,
  })
}

async function setup(db: Db, key: string, publicUrl: string) {
  const hookUrl = publicUrl + '/api/webhooks/winsap', old = (await getState(db)).webhookId
  await winsap(key, 'PUT', '/whatsapp/settings', { receive: true })
  const { webhooks } = await winsap<{ webhooks: { id: number; url: string }[] }>(key, 'GET', '/messages/webhooks')
  // El secreto se entrega una sola vez, al crear: se quita la dirección vieja (solo la nuestra) y se agrega de nuevo.
  for (const w of (webhooks ?? []).filter((x) => x.url === hookUrl || x.id === old)) await winsap(key, 'DELETE', '/messages/webhooks/' + w.id)
  const { webhook } = await winsap<{ webhook: { id: number; secret: string } }>(key, 'POST', '/messages/webhooks', { url: hookUrl, events: ['message.received', 'message.status', 'message.media'], channels: ['whatsapp'] })
  await setSecret(db, HOOK, webhook.secret)
  await setState(db, { webhookId: webhook.id, publicUrl, setupError: null })
}
const asHttp = (e: any): never => { if (e instanceof WinsapError) throw new HttpError(e.status === 429 ? 429 : 409, e.message); throw e }

let cached: { at: number; key: string; data: any } | null = null
async function liveStatus(key: string) {
  if (cached && cached.key === key && Date.now() - cached.at < 4000) return cached.data
  let data: any
  try { const s = await winsap(key, 'GET', '/status'); data = { reachable: true, connected: !!s.whatsapp?.connected, number: s.whatsapp?.number ?? null, via: s.whatsapp?.via ?? null, receiving: !!s.whatsapp?.receiving, error: null } }
  catch (e: any) { data = { reachable: false, connected: false, number: null, via: null, receiving: false, error: e instanceof WinsapError ? e.message : 'No se pudo consultar Winsap' } }
  cached = { at: Date.now(), key, data }
  return data
}

// ---------------------------------------------------------------- Tablero
// Las columnas de un pedido salen de su estado real; mover una tarjeta usa las mismas acciones que «Pedidos en línea».
const FILE_OK = /^(image\/(jpeg|png|webp)|video\/mp4|audio\/(mpeg|mp4|ogg|aac)|application\/(pdf|msword|vnd\.ms-excel|vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet))|text\/plain)$/
const DEFAULT_TAGS = [['urgente', 'Urgente', '#d64545'], ['mayorista', 'Mayorista', '#7a5cd6'], ['escolar', 'Escolar', '#2f7bd9'], ['regalo', 'Regalo', '#c2478f'], ['reclamo', 'Reclamo', '#d98a10'], ['frecuente', 'Cliente frecuente', '#2c9a5b']].map(([id, name, color]) => ({ id, name, color }))
const ORDER_KEY = 'COALESCE(o.wa_chat, wa_phone(o.phone))'
const orderCard = (o: any, cols: BoardColumn[]) => {
  const stage = stageOf(o)
  return { id: o.id, number: o.number, customer: o.customer_name, phone: o.phone, total: Number(o.total), units: o.units, items: o.items ?? undefined, method: o.delivery_method, city: o.city_name, address: o.address, payment_method: o.payment_method, payment_status: o.payment_status, delivery_status: o.delivery_status,
    status: o.status, confirmed: !!o.confirmed_at, stage, stage_label: STAGE_TEXT[stage].label, column: columnOf(o, cols)?.id ?? null, created_at: o.created_at, exception: o.exception, cancel_requested: !!o.cancel_requested_at, channel: o.channel }
}

// Fotos de perfil: se piden de a una y con pausa, y se guardan tres días.
const avatarOf = (x: any) => (x.has_avatar ? Math.floor(new Date(x.avatar_at).getTime() / 1000) : null)
const waitingAvatars = new Set<number>()
let avatarsRunning = false
function wantAvatars(db: Db, list: { id: number; avatar_at: Date | null }[]) {
  if (!linkOpen()) return
  for (const c of list) if (!c.avatar_at || Date.now() - new Date(c.avatar_at).getTime() > 3 * 86400_000) waitingAvatars.add(c.id)
  if (avatarsRunning || !waitingAvatars.size) return
  avatarsRunning = true
  void (async () => {
    for (const id of waitingAvatars) {
      waitingAvatars.delete(id)
      const { rows } = await db.query('SELECT phone, chat_id FROM wa_conversations WHERE id = $1', [id])
      const jid = rows[0]?.chat_id ?? (rows[0]?.phone ? rows[0].phone + '@s.whatsapp.net' : null)
      const img = jid ? await linkAvatar(jid) : null
      if (img !== undefined) await db.query('UPDATE wa_conversations SET avatar = $2, avatar_at = now() WHERE id = $1', [id, img])
      await new Promise((r) => setTimeout(r, 600))
    }
  })().catch(() => {}).finally(() => { avatarsRunning = false })
}

export function whatsappRoutes(app: FastifyInstance, db: Db) {
  const use = (req: FastifyRequest) => requirePerm(req, 'whatsapp.use')
  const admin = (req: FastifyRequest) => requirePerm(req, 'settings.write')
  const conv = async (id: number) => {
    const { rows } = await db.query('SELECT * FROM wa_conversations WHERE id = $1', [id])
    if (!rows[0]) throw new HttpError(404, 'Conversación no encontrada')
    return rows[0]
  }
  const idOf = (req: FastifyRequest) => z.coerce.number().int().positive().max(2147483647).parse((req.params as any).id)

  app.get('/whatsapp/status', async (req) => {
    use(req)
    const key = await getSecret(db, KEY), winsapOn = await viaWinsap(db), number = winsapOn ? null : await linkedNumber(db)
    const [{ cfg, owner, store }, st, live] = [await storePhones(db), await getState(db), winsapOn ? (key ? await liveStatus(key) : null) : { reachable: true, connected: !!number && linkOpen(), number, via: 'qr', receiving: !!number && linkOpen(), error: number && !linkOpen() ? linkError() ?? 'Reconectando con WhatsApp…' : null }]
    return { provider: winsapOn ? 'winsap' : 'qr', configured: winsapOn ? !!key : !!number, hasKey: !!key, last4: key ? key.slice(-4) : null, ...(live ?? { reachable: null, connected: false, number: null, via: null, receiving: false, error: null }), webhook: !!(await getSecret(db, HOOK)), setupError: st.setupError ?? null,
      ownerPhone: owner, storePhone: store, ownerIsLine: !!owner && normPhone(live?.number) === owner, lastEventAt: st.lastEventAt ?? null, lastSyncAt: st.lastSyncAt ?? null, lastError: st.lastError ?? null, config: cfg }
  })
  // El QR da acceso al WhatsApp de quien lo escanee: solo para administradores y sin guardarse en ningún lado.
  app.post('/whatsapp/qr', async (req, reply) => {
    admin(req)
    reply.header('Cache-Control', 'no-store')
    await setState(db, { publicUrl: publicBase(req) })
    return linkQr()
  })
  app.put('/whatsapp/provider', async (req) => {
    admin(req)
    const { provider } = z.object({ provider: z.enum(['qr', 'winsap']) }).parse(req.body)
    if (provider === 'winsap' && !(await getSecret(db, KEY))) throw new HttpError(409, 'Primero cargá la clave de Winsap')
    await setState(db, { provider, lastError: null })
    await db.query(`INSERT INTO audit_log (user_id, action, entity, detail) VALUES ($1,'whatsapp.provider','settings',$2)`, [req.user!.id, JSON.stringify({ provider })])
    return { ok: true }
  })
  app.delete('/whatsapp/link', async (req) => {
    admin(req)
    await unlink()
    await setState(db, { linked: null, lastError: null })
    await db.query(`INSERT INTO audit_log (user_id, action, entity, detail) VALUES ($1,'whatsapp.unlink','settings','{}')`, [req.user!.id])
    return { ok: true }
  })
  app.put('/whatsapp/key', async (req) => {
    admin(req)
    const { apiKey } = z.object({ apiKey: z.string().trim().min(8, 'Pegá la clave completa').max(300).regex(/^\S+$/, 'La clave no lleva espacios') }).parse(req.body)
    await winsap(apiKey, 'GET', '/status').catch(asHttp) // una clave mala no reemplaza a la que ya anda
    const prev = await getSecret(db, KEY)
    await setSecret(db, KEY, apiKey)
    await setState(db, { provider: 'winsap', lastError: null, ...(prev !== apiKey ? { cursor: 0 } : {}) })
    cached = null
    try { await setup(db, apiKey, publicBase(req)) } catch (e: any) { if (!(e instanceof WinsapError)) throw e; await setState(db, { setupError: e.message }) }
    await db.query(`INSERT INTO audit_log (user_id, action, entity, detail) VALUES ($1,'whatsapp.key','settings',$2)`, [req.user!.id, JSON.stringify({ last4: apiKey.slice(-4) })])
    void syncWhatsapp(db).catch((e) => req.log.error(e))
    return { ok: true }
  })
  app.delete('/whatsapp/key', async (req) => {
    admin(req)
    const key = await getSecret(db, KEY)
    const id = (await getState(db)).webhookId
    if (key && id) await winsap(key, 'DELETE', '/messages/webhooks/' + id).catch(() => {}) // si Winsap no responde se desconecta igual
    await deleteSecret(db, KEY); await deleteSecret(db, HOOK)
    await setState(db, { provider: 'qr', webhookId: null, lastError: null, setupError: null })
    cached = null
    await db.query(`INSERT INTO audit_log (user_id, action, entity, detail) VALUES ($1,'whatsapp.disconnect','settings','{}')`, [req.user!.id])
    return { ok: true }
  })
  app.post('/whatsapp/setup', async (req) => {
    admin(req)
    const key = await getSecret(db, KEY)
    if (!key) throw new HttpError(409, 'Primero cargá la clave de Winsap')
    await setup(db, key, publicBase(req)).catch(asHttp)
    cached = null
    await syncWhatsapp(db)
    return { ok: true }
  })
  app.put('/whatsapp/config', async (req) => {
    admin(req)
    const b = z.object({ ownerPhone: z.string().max(40), notifyOwner: z.boolean(), notifyCustomers: z.boolean(), notifyManager: z.boolean(), notifySuppliers: z.boolean(), botReply: z.boolean() }).partial().parse(req.body)
    if (b.ownerPhone?.trim()) { const p = normPhone(b.ownerPhone); if (!p) throw new HttpError(400, 'Ese teléfono no es válido. Ejemplo: 0981 123 456'); b.ownerPhone = p }
    await db.query(`INSERT INTO settings (key, value) VALUES ('whatsapp', $1) ON CONFLICT (key) DO UPDATE SET value = settings.value || $1`, [JSON.stringify(b)])
    return waConfig(db)
  })
  app.post('/whatsapp/test', async (req) => {
    admin(req)
    const { owner } = await storePhones(db)
    if (!owner) throw new HttpError(409, 'Falta el teléfono que recibe los avisos')
    if (!(await configured(db))) throw new HttpError(409, 'Primero conectá un WhatsApp')
    const dedupeKey = `wa-test:${Date.now()}`
    await enqueue(db, { phone: owner, audience: 'owner', kind: 'test', dedupeKey, body: '✅ Prueba de Librería Samantha: los avisos de pedidos llegan a este WhatsApp.' })
    await flushWhatsapp(db)
    const { rows } = await db.query('SELECT status, last_error FROM outbox WHERE dedupe_key = $1', [dedupeKey])
    if (rows[0].status !== 'sent') throw new HttpError(409, rows[0].last_error ?? 'No salió todavía: se reintenta solo')
    return { ok: true, to: owner }
  })

  app.get('/whatsapp/board', async (req) => {
    use(req)
    const cols = await boardColumns(db)
    const { rows: orders } = await db.query(
      `SELECT o.*, (SELECT COALESCE(SUM(qty), 0)::int FROM order_items WHERE order_id = o.id) AS units, c.id AS conv_id, c.unread, c.last_text, c.last_direction, c.last_at, c.last_in_at, c.avatar_at, c.avatar IS NOT NULL AS has_avatar, u.name AS assigned_name
       FROM orders o LEFT JOIN users u ON u.id = o.assigned_to LEFT JOIN wa_conversations c ON c.key = ${ORDER_KEY}
       WHERE NOT o.board_hidden AND CASE WHEN o.status = 'cancelled' THEN o.cancelled_at > now() - interval '7 days' ELSE o.delivery_status <> 'delivered' OR o.delivered_at > now() - interval '7 days' END ORDER BY o.id DESC LIMIT 400`)
    // Un chat cuyo dueño tiene un pedido en curso se ve en la tarjeta del pedido, no dos veces.
    const { rows: chats } = await db.query(
      `SELECT c.id, c.name, c.custom_name, c.phone, c.unread, c.last_text, c.last_direction, c.last_at, c.last_in_at, c.stage, c.board_pos, c.board_tags, c.board_star, c.assigned_to, c.avatar_at, c.avatar IS NOT NULL AS has_avatar, u.name AS assigned_name FROM wa_conversations c LEFT JOIN users u ON u.id = c.assigned_to WHERE NOT c.archived AND NOT c.board_hidden AND c.last_in_at IS NOT NULL AND (c.stage <> ALL($1) OR c.last_at > now() - interval '7 days')
         AND NOT EXISTS (SELECT 1 FROM orders o WHERE ${ORDER_KEY} = c.key AND o.status <> 'cancelled' AND (o.delivery_status <> 'delivered' OR o.delivered_at >= c.last_in_at))
       ORDER BY c.last_at DESC LIMIT 300`, [closedIds(cols)])
    const { rows: k } = await db.query(
      `SELECT (SELECT COUNT(*) FROM orders WHERE status <> 'cancelled' AND local_date(created_at) = local_date(now()))::int AS today, (SELECT COALESCE(SUM(total), 0) FROM orders WHERE status <> 'cancelled' AND local_date(created_at) = local_date(now())) AS today_total,
         (SELECT COALESCE(SUM(unread), 0) FROM wa_conversations WHERE NOT archived)::int AS unread, (SELECT COUNT(*) FROM wa_conversations WHERE NOT archived AND unread > 0)::int AS unread_chats`)
    const extra = (x: any) => ({ board_pos: x.board_pos as number | null, tags: x.board_tags as string[], star: x.board_star as boolean, assigned: x.assigned_to ? { id: x.assigned_to as number, name: x.assigned_name as string } : null })
    const cards = [
      ...orders.map((o) => ({ kind: 'order' as const, key: 'o' + o.id, column: columnOf(o, cols)?.id ?? null, order: orderCard(o, cols), conversation: o.conv_id ? { id: o.conv_id, avatar: avatarOf(o), unread: o.unread, last_text: o.last_text, last_direction: o.last_direction, last_at: o.last_at, last_in_at: o.last_in_at } : null, ...extra(o), at: o.last_in_at && o.last_in_at > o.created_at ? o.last_in_at : o.created_at })),
      ...chats.map((c) => ({ kind: 'chat' as const, key: 'c' + c.id, column: chatColumn(c.stage, cols).id, order: null, conversation: { id: c.id, avatar: avatarOf(c), name: c.custom_name ?? c.name, phone: c.phone, unread: c.unread, last_text: c.last_text, last_direction: c.last_direction, last_at: c.last_at, last_in_at: c.last_in_at }, ...extra(c), at: c.last_in_at })),
    ].map(({ board_pos, ...c }) => ({ ...c, pos: board_pos ?? new Date(c.at).getTime() / 1000 })).sort((a, b) => b.pos - a.pos)
    wantAvatars(db, [...orders.filter((o) => o.conv_id).map((o) => ({ id: o.conv_id, avatar_at: o.avatar_at })), ...chats])
    return { columns: cols.map(({ message, ...c }) => ({ ...c, sends: message.on && !!(message.text || message.pickup || message.chat) })), cards: cards.filter((c) => c.column), kpis: { today: k[0].today, todayTotal: Number(k[0].today_total), unread: k[0].unread, unreadChats: k[0].unread_chats } }
  })

  app.get('/whatsapp/board/config', async (req) => { admin(req); return { columns: await boardColumns(db), defaults: DEFAULT_COLUMNS, vars: VARS } })
  app.put('/whatsapp/board/config', async (req) => {
    admin(req)
    const { columns } = z.object({ columns: z.array(columnSchema).min(5).max(14) }).parse(req.body)
    if (new Set(columns.map((c) => c.id)).size !== columns.length) throw new HttpError(400, 'Hay columnas repetidas')
    const NAME: Record<string, string> = { waiting: 'recién llegado', pending: 'confirmado', processing: 'en preparación', sent: 'enviado o listo para retirar', done: 'entregado' }
    for (const b of BASES) if (b !== 'cancelled' && !columns.some((c) => c.base === b)) throw new HttpError(400, `Tiene que quedar al menos una columna para «${NAME[b]}»`)
    await db.query(`INSERT INTO settings (key, value) VALUES ('whatsapp_board', $1) ON CONFLICT (key) DO UPDATE SET value = $1`, [JSON.stringify({ columns })])
    await db.query(`INSERT INTO audit_log (user_id, action, entity, detail) VALUES ($1,'whatsapp.board','settings',$2)`, [req.user!.id, JSON.stringify({ columns: columns.map((c) => c.name) })])
    return { ok: true }
  })
  // Quitar tarjetas del tablero: los pedidos siguen en «Pedidos en línea» y los chats en «Conversaciones».
  app.post('/whatsapp/board/clean', async (req) => {
    use(req)
    const { columns } = z.object({ columns: z.array(z.string().max(40)).min(1, 'Elegí qué limpiar').max(14) }).parse(req.body)
    const cols = await boardColumns(db), pick = cols.filter((c) => columns.includes(c.id))
    let n = 0
    const { rows } = await db.query(`SELECT * FROM orders WHERE NOT board_hidden AND (status = 'cancelled' OR delivery_status = 'delivered')`)
    const ids = rows.filter((o) => pick.some((c) => c.id === columnOf(o, cols)?.id)).map((o) => o.id) // un pedido en curso nunca se esconde
    if (ids.length) n += (await db.query('UPDATE orders SET board_hidden = true WHERE id = ANY($1)', [ids])).rowCount ?? 0
    const { rows: chats } = await db.query('SELECT id, stage FROM wa_conversations WHERE NOT board_hidden AND NOT archived AND unread = 0')
    const cids = chats.filter((c) => pick.some((x) => x.id === chatColumn(c.stage, cols).id)).map((c) => c.id)
    if (cids.length) n += (await db.query('UPDATE wa_conversations SET board_hidden = true WHERE id = ANY($1)', [cids])).rowCount ?? 0
    return { hidden: n }
  })
  // Limpiar la bandeja. Eliminar borra la copia del sistema; en el teléfono los chats siguen.
  app.post('/whatsapp/inbox/clean', async (req) => {
    const b = z.object({ action: z.enum(['read', 'archive', 'delete']), ids: z.array(z.number().int().positive()).max(5000).optional(), olderThan: z.number().int().min(0).max(3650).default(0) }).parse(req.body)
    if (b.action === 'delete') admin(req); else use(req)
    const where = `($1::int[] IS NULL OR id = ANY($1)) AND ($2 = 0 OR COALESCE(last_at, created_at) < now() - make_interval(days => $2))`, p = [b.ids ?? null, b.olderThan]
    const { rowCount } = await db.query(b.action === 'read' ? `UPDATE wa_conversations SET unread = 0 WHERE unread > 0 AND ${where}` : b.action === 'archive' ? `UPDATE wa_conversations SET archived = true, unread = 0 WHERE NOT archived AND ${where}` : `DELETE FROM wa_conversations WHERE ${where}`, p)
    if (b.action === 'delete') {
      await db.query('DELETE FROM wa_files f WHERE NOT EXISTS (SELECT 1 FROM wa_messages m WHERE m.file_id = f.id) AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.file_id = f.id AND o.status = \'queued\')')
      await db.query(`INSERT INTO audit_log (user_id, action, entity, detail) VALUES ($1,'whatsapp.delete_chats','whatsapp',$2)`, [req.user!.id, JSON.stringify({ chats: rowCount, ids: b.ids?.slice(0, 50), olderThan: b.olderThan })])
    }
    return { count: rowCount }
  })
  // Eliminar un mensaje: solo del sistema o, si lo mandamos nosotros, también del teléfono del cliente.
  app.delete('/whatsapp/messages/:id', async (req) => {
    const forAll = (req.query as any).todos === '1'
    if (forAll) use(req); else admin(req)
    const { rows } = await db.query('SELECT m.*, c.chat_id, c.phone FROM wa_messages m JOIN wa_conversations c ON c.id = m.conversation_id WHERE m.id = $1', [idOf(req)])
    const m = rows[0]
    if (!m) throw new HttpError(404, 'Mensaje no encontrado')
    if (m.status === 'queued' && m.outbox_id) await db.query(`UPDATE outbox SET status = 'skipped', last_error = 'Eliminado antes de salir' WHERE id = $1 AND status = 'queued'`, [m.outbox_id])
    if (forAll) {
      if (m.direction !== 'outgoing') throw new HttpError(409, 'Solo se eliminan para todos los mensajes que mandaste vos')
      if (Date.now() - new Date(m.created_at).getTime() > 48 * 3600_000) throw new HttpError(409, 'WhatsApp solo deja eliminar para todos los mensajes de los últimos dos días')
      if (await viaWinsap(db)) throw new HttpError(409, 'Con Winsap hay que eliminarlo desde el teléfono')
      if (m.provider_id && m.status !== 'queued') await linkRevoke(m.chat_id ?? m.phone + '@s.whatsapp.net', m.provider_id).catch(asHttp)
      await db.query(`UPDATE wa_messages SET type = 'deleted', body = NULL, media = '[]', raw = NULL, file_id = NULL WHERE id = $1`, [m.id])
    } else await db.query('DELETE FROM wa_messages WHERE id = $1', [m.id])
    const { rows: l } = await db.query('SELECT type, body, direction FROM wa_messages WHERE conversation_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1', [m.conversation_id])
    await db.query('UPDATE wa_conversations SET last_text = $2, last_direction = $3 WHERE id = $1', [m.conversation_id, l[0] ? (l[0].type === 'deleted' ? 'Mensaje eliminado' : preview(l[0].type, l[0].body).slice(0, 300)) : null, l[0]?.direction ?? null])
    await db.query(`INSERT INTO audit_log (user_id, action, entity, detail) VALUES ($1,'whatsapp.delete_message','whatsapp',$2)`, [req.user!.id, JSON.stringify({ message: m.id, conversation: m.conversation_id, forAll })])
    return { ok: true }
  })
  app.get('/whatsapp/conversations/:id/avatar', async (req, reply) => {
    use(req)
    const { rows } = await db.query('SELECT avatar FROM wa_conversations WHERE id = $1', [idOf(req)])
    if (!rows[0]?.avatar) throw new HttpError(404, 'Sin foto')
    return reply.header('Cache-Control', 'private, max-age=259200').type('image/jpeg').send(rows[0].avatar)
  })
  waReportRoutes(app, db)

  // Lo que se organiza a mano en una tarjeta (sea pedido o consulta): lugar, etiquetas, destacado y responsable.
  app.get('/whatsapp/board/meta', async (req) => { use(req); return { tags: (await getSetting(db, 'whatsapp_tags')).list ?? DEFAULT_TAGS, staff: (await db.query(`SELECT id, name FROM users WHERE active AND role IN ('owner','admin','cashier','support') ORDER BY name`)).rows } })
  app.put('/whatsapp/board/tags', async (req) => {
    admin(req)
    const { tags } = z.object({ tags: z.array(z.object({ id: z.string().regex(/^[a-z0-9-]{1,40}$/), name: z.string().trim().min(1, 'Falta el nombre').max(24), color: z.string().regex(/^#[0-9a-f]{6}$/i) })).max(20) }).parse(req.body)
    await db.query(`INSERT INTO settings (key, value) VALUES ('whatsapp_tags', $1) ON CONFLICT (key) DO UPDATE SET value = $1`, [JSON.stringify({ list: tags })])
    return { ok: true }
  })
  app.put('/whatsapp/cards/:key', async (req) => {
    use(req)
    const m = /^([oc])(\d{1,9})$/.exec(String((req.params as any).key))
    if (!m) throw new HttpError(404, 'Tarjeta no encontrada')
    const b = z.object({ pos: z.number().finite(), tags: z.array(z.string().max(40)).max(10), star: z.boolean(), assignedTo: z.number().int().positive().nullable(), stage: z.string().max(40), undo: z.boolean(), dropMessage: z.number().int(), hidden: z.boolean() }).partial().parse(req.body)
    if (b.assignedTo && !(await db.query('SELECT 1 FROM users WHERE id = $1 AND active', [b.assignedTo])).rowCount) throw new HttpError(404, 'Usuario inexistente')
    if (b.stage && m[1] === 'o') throw new HttpError(400, 'Un pedido se mueve con sus propios pasos')
    const sets: string[] = [], params: unknown[] = [Number(m[2])]
    const set = (col: string, v: unknown) => { if (v !== undefined) { params.push(v); sets.push(`${col} = $${params.length}`) } }
    set('board_pos', b.pos); set('board_tags', b.tags); set('board_star', b.star); set('assigned_to', b.assignedTo); set('board_hidden', b.hidden)
    let messageId: number | null = null
    if (m[1] === 'c' && b.stage) {
      const column = (await boardColumns(db)).find((c) => c.id === b.stage)
      if (!column) throw new HttpError(404, 'Esa columna ya no existe: actualizá la página')
      set('stage', column.id)
      const c = await conv(Number(m[2])), text = b.undo ? null : await chatText(db, column, c.custom_name ?? c.name)
      if (b.dropMessage) await db.query(`DELETE FROM outbox WHERE id = $1 AND status = 'queued' AND claimed_at IS NULL AND kind = 'auto' AND dedupe_key LIKE $2`, [b.dropMessage, `wa:chat-col:${c.id}:%`])
      if (text && c.stage !== column.id) messageId = (await db.query(`INSERT INTO outbox (to_phone, audience, body, dedupe_key, next_try_at) VALUES ($1,'customer',$2,$3, now() + interval '8 seconds') RETURNING id`, [c.phone ?? c.chat_id, text, `wa:chat-col:${c.id}:${Date.now()}`])).rows[0].id
    }
    if (sets.length && !(await db.query(`UPDATE ${m[1] === 'o' ? 'orders' : 'wa_conversations'} SET ${sets.join(', ')} WHERE id = $1`, params)).rowCount) throw new HttpError(404, 'Tarjeta no encontrada')
    return { ok: true, message: messageId }
  })

  app.get('/whatsapp/conversations', async (req) => {
    use(req)
    const q = req.query as Record<string, string | undefined>
    const p: unknown[] = []
    const w = [q.archived === '1' ? 'c.archived' : 'NOT c.archived']
    if (q.unread === '1') w.push('c.unread > 0')
    const day = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null)
    if (day(q.from) || day(q.to)) { const a = `$${p.push(day(q.from))}::date`, b = `$${p.push(day(q.to))}::date`; w.push(`EXISTS (SELECT 1 FROM wa_messages m WHERE m.conversation_id = c.id AND (${a} IS NULL OR local_date(m.created_at) >= ${a}) AND (${b} IS NULL OR local_date(m.created_at) <= ${b}))`) }
    if (q.q) {
      const digits = q.q.replace(/\D/g, '').replace(/^0/, ''), a = `$${p.push(`%${q.q}%`)}`, b = `$${p.push(digits.length >= 4 ? `%${digits}%` : '\u0001')}`
      w.push(`(c.custom_name ILIKE ${a} OR c.name ILIKE ${a} OR c.phone LIKE ${b} OR EXISTS (SELECT 1 FROM orders o WHERE ${ORDER_KEY} = c.key AND (o.number ILIKE ${a} OR o.customer_name ILIKE ${a})) OR EXISTS (SELECT 1 FROM wa_messages m WHERE m.conversation_id = c.id AND m.body ILIKE ${a}))`)
    }
    const { rows } = await db.query(
      `SELECT c.id, COALESCE(c.custom_name, c.name, (SELECT o.customer_name FROM orders o WHERE ${ORDER_KEY} = c.key ORDER BY o.id DESC LIMIT 1)) AS name, c.phone, c.avatar_at, c.avatar IS NOT NULL AS has_avatar, (SELECT m.status FROM wa_messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_status, c.stage, c.archived, c.unread, c.last_text, c.last_direction, c.last_at, (SELECT o.number FROM orders o WHERE ${ORDER_KEY} = c.key ORDER BY o.id DESC LIMIT 1) AS order_number
       FROM wa_conversations c WHERE ${w.join(' AND ')} ORDER BY c.last_at DESC NULLS LAST LIMIT 150`, p)
    wantAvatars(db, rows)
    return rows.map(({ avatar_at, has_avatar, ...c }) => ({ ...c, avatar: avatarOf({ avatar_at, has_avatar }) }))
  })

  app.get('/whatsapp/conversations/:id', async (req) => {
    use(req)
    const c = await conv(idOf(req)), f = req.query as Record<string, string | undefined>
    // Sin filtro: lo último. Con fecha: desde ese día. Con texto: solo los que lo contienen.
    const date = f.date && /^\d{4}-\d{2}-\d{2}$/.test(f.date) ? f.date : null, find = f.q?.trim() ? `%${f.q.trim()}%` : null
    const [msgs, orders, cols] = await Promise.all([
      db.query(`SELECT * FROM (SELECT m.id, m.direction, m.type, m.body, m.media, m.status, m.error, m.created_at, m.outbox_id IS NULL AS from_phone, u.name AS user_name, ob.kind, ob.last_error FROM wa_messages m LEFT JOIN users u ON u.id = m.user_id LEFT JOIN outbox ob ON ob.id = m.outbox_id WHERE m.conversation_id = $1 AND ($2::date IS NULL OR local_date(m.created_at) >= $2::date) AND ($3::text IS NULL OR m.body ILIKE $3) ORDER BY m.created_at ${date ? 'ASC' : 'DESC'}, m.id ${date ? 'ASC' : 'DESC'} LIMIT 300) x ORDER BY created_at, id`, [c.id, date, find]),
      db.query(`SELECT o.*, (SELECT json_agg(json_build_object('name', name, 'qty', qty, 'price', unit_price) ORDER BY id) FROM order_items WHERE order_id = o.id) AS items FROM orders o WHERE ${ORDER_KEY} = $1 ORDER BY o.id DESC LIMIT 10`, [c.key]),
      boardColumns(db),
    ])
    wantAvatars(db, [c])
    return { id: c.id, name: c.custom_name ?? c.name ?? orders.rows[0]?.customer_name ?? null, wa_name: c.name, phone: c.phone, avatar: avatarOf({ has_avatar: !!c.avatar, avatar_at: c.avatar_at }), created_at: c.created_at, stage: chatColumn(c.stage, cols).id, columns: cols.map(({ id, name }) => ({ id, name })), note: c.note, archived: c.archived, unread: c.unread, messages: msgs.rows, orders: orders.rows.map((o) => orderCard(o, cols)) }
  })
  app.post('/whatsapp/conversations/:id/read', async (req) => {
    use(req)
    const c = await conv(idOf(req))
    await db.query('UPDATE wa_conversations SET unread = 0 WHERE id = $1', [c.id])
    // También queda leído en el teléfono, igual que en WhatsApp Web.
    if (c.unread > 0 && !(await viaWinsap(db))) {
      const { rows } = await db.query(`SELECT provider_id FROM wa_messages WHERE conversation_id = $1 AND direction = 'incoming' AND provider_id IS NOT NULL ORDER BY created_at DESC, id DESC LIMIT $2`, [c.id, Math.min(c.unread, 50)])
      void linkRead(c.chat_id ?? c.phone + '@s.whatsapp.net', rows.map((r) => r.provider_id)).catch(() => {})
    }
    return { ok: true }
  })
  app.put('/whatsapp/conversations/:id', async (req) => {
    use(req)
    const c = await conv(idOf(req))
    const b = z.object({ name: z.string().trim().max(120), note: z.string().trim().max(1000), archived: z.boolean() }).partial().parse(req.body)
    await db.query('UPDATE wa_conversations SET custom_name = CASE WHEN $2::text IS NULL THEN custom_name ELSE NULLIF($2, \'\') END, note = CASE WHEN $3::text IS NULL THEN note ELSE NULLIF($3, \'\') END, archived = COALESCE($4, archived) WHERE id = $1',
      [c.id, b.name ?? null, b.note ?? null, b.archived ?? null])
    return { ok: true }
  })
  app.post('/whatsapp/conversations/:id/messages', async (req, reply) => {
    use(req)
    const c = await conv(idOf(req))
    const b = z.object({ text: z.string().trim().max(4000).default(''), key: z.string().max(60).optional(), file: z.object({ name: z.string().trim().min(1).max(150), mime: z.string().regex(FILE_OK, 'Ese tipo de archivo no se puede mandar'), data: z.string().min(1) }).optional() }).parse(req.body)
    if (!b.text && !b.file) throw new HttpError(400, 'Escribí un mensaje o elegí un archivo')
    const data = b.file ? Buffer.from(b.file.data.replace(/^data:[^,]*,/, ''), 'base64') : null
    if (data && (!data.length || data.length > 10 * 1024 * 1024)) throw new HttpError(400, 'El archivo pesa demasiado: hasta 10 MB')
    if (data && (await viaWinsap(db))) throw new HttpError(409, 'Los archivos se mandan con el número conectado por QR')
    if (!(await configured(db))) throw new HttpError(409, 'WhatsApp no está conectado: escaneá el QR en la pestaña Conexión')
    // Doble clic o reintento con la misma clave: no se manda dos veces.
    const outboxId = await withTx(db, async (tx) => {
      const ob = await tx.query(`INSERT INTO outbox (to_phone, audience, body, kind, dedupe_key) VALUES ($1,'customer',$2,'chat',$3) ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`, [c.phone ?? c.chat_id, b.text, b.key ? `chat:${c.id}:${b.key}` : null])
      if (!ob.rows[0]) return null
      const type = !b.file ? 'text' : b.file.mime.startsWith('image/') ? 'image' : b.file.mime.startsWith('video/') ? 'video' : b.file.mime.startsWith('audio/') ? 'audio' : 'document'
      const fileId = b.file ? (await tx.query('INSERT INTO wa_files (name, mime, data) VALUES ($1,$2,$3) RETURNING id', [b.file.name, b.file.mime, data])).rows[0].id : null
      if (fileId) await tx.query('UPDATE outbox SET file_id = $2 WHERE id = $1', [ob.rows[0].id, fileId])
      await tx.query(`INSERT INTO wa_messages (conversation_id, outbox_id, direction, body, status, user_id, type, media, file_id) VALUES ($1,$2,'outgoing',$3,'queued',$4,$5,$6,$7)`, [c.id, ob.rows[0].id, b.text || null, req.user!.id, type, JSON.stringify(b.file ? [{ ready: true, mime_type: b.file.mime, filename: b.file.name, size: data!.length }] : []), fileId])
      await touch(tx, c.id, { text: preview(type, b.text), direction: 'outgoing', at: new Date() })
      // Al contestar, la consulta deja de estar «en espera».
      await answered(tx, c.id)
      return ob.rows[0].id as number
    })
    await flushWhatsapp(db)
    const { rows } = outboxId ? await db.query('SELECT status, last_error FROM outbox WHERE id = $1', [outboxId]) : { rows: [] as any[] }
    return reply.code(201).send({ status: rows[0]?.status ?? 'sent', error: rows[0]?.last_error ?? null })
  })
  // Abrir (o empezar) la conversación con el cliente de un pedido.
  app.post('/whatsapp/orders/:id/conversation', async (req) => {
    use(req)
    const { rows } = await db.query(`SELECT o.*, ${ORDER_KEY} AS key FROM orders o WHERE o.id = $1`, [idOf(req)])
    if (!rows[0]) throw new HttpError(404, 'Pedido no encontrado')
    const o = rows[0]
    if (!o.key) throw new HttpError(409, `El teléfono del pedido (${o.phone ?? 'vacío'}) no sirve para WhatsApp`)
    const c = await conversationFor(db, { phone: o.key.includes('@') ? null : o.key, chatId: o.key.includes('@') ? o.key : null, stage: 'done' })
    if (!c.name && !c.custom_name) await db.query('UPDATE wa_conversations SET custom_name = $2 WHERE id = $1', [c.id, o.customer_name])
    return { id: c.id }
  })
  app.get('/whatsapp/messages/:id/media', async (req, reply) => {
    use(req)
    const { rows } = await db.query('SELECT provider_id, media, raw, file_id FROM wa_messages WHERE id = $1', [idOf(req)])
    const key = await getSecret(db, KEY)
    const own = rows[0]?.file_id ? (await db.query('SELECT mime, data FROM wa_files WHERE id = $1', [rows[0].file_id])).rows[0] : null
    if (!own && (!rows[0]?.provider_id || !rows[0].media.length)) throw new HttpError(404, 'Este mensaje no tiene archivo')
    if (!own && !key && !rows[0].raw) throw new HttpError(409, 'WhatsApp no está conectado')
    const f = own ?? await (rows[0].raw ? linkMedia(rows[0].raw) : winsapMedia(key!, rows[0].provider_id)).catch(asHttp)
    // El archivo viene de un desconocido: solo se muestran los tipos que el navegador no ejecuta; el resto se descarga.
    const safe = /^(image\/(jpeg|png|webp|gif)|audio\/[\w.+-]+|video\/[\w.+-]+|application\/pdf)$/.test(f!.mime)
    reply.header('Cache-Control', 'private, max-age=86400')
    if (!safe) reply.header('Content-Disposition', 'attachment')
    return reply.type(safe ? f!.mime : 'application/octet-stream').send(f!.data)
  })
}
