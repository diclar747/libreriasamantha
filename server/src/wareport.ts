// Reporte de los mensajes de WhatsApp enviados y recibidos.
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { requirePerm } from './auth.js'
import type { Db } from './db/client.js'
import { buildXlsx } from './reports/export.js'
import { getSetting } from './services.js'

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const query = z.object({ from: day, to: day, dir: z.enum(['', 'incoming', 'outgoing']).default(''), by: z.enum(['', 'team', 'auto', 'phone']).default(''), type: z.enum(['', 'text', 'file']).default(''), q: z.string().max(100).default(''), page: z.coerce.number().int().min(1).default(1) })
const KIND: Record<string, string> = { image: 'Foto', video: 'Video', audio: 'Audio', voice: 'Nota de voz', document: 'Documento', sticker: 'Sticker', location: 'Ubicación', deleted: 'Mensaje eliminado', text: 'Texto' }
const STATE: Record<string, string> = { received: 'Recibido', queued: 'En espera', sent: 'Enviado', delivered: 'Entregado', read: 'Leído', failed: 'No se envió' }
const FROM = `FROM wa_messages m JOIN wa_conversations c ON c.id = m.conversation_id LEFT JOIN users u ON u.id = m.user_id`
const AUTHOR = `CASE WHEN m.direction = 'incoming' THEN 'Cliente' WHEN u.name IS NOT NULL THEN u.name WHEN m.outbox_id IS NULL THEN 'Desde el teléfono' ELSE 'Aviso automático' END`

export function waReportRoutes(app: FastifyInstance, db: Db) {
  const parse = (req: FastifyRequest) => {
    requirePerm(req, 'whatsapp.use')
    const f = query.parse(req.query), p: unknown[] = [f.from, f.to], w = ['local_date(m.created_at) BETWEEN $1::date AND $2::date']
    if (f.dir) w.push(`m.direction = $${p.push(f.dir)}`)
    if (f.by) w.push(`m.direction = 'outgoing' AND ${f.by === 'team' ? 'm.user_id IS NOT NULL' : f.by === 'phone' ? 'm.outbox_id IS NULL AND m.user_id IS NULL' : 'm.outbox_id IS NOT NULL AND m.user_id IS NULL'}`)
    if (f.type) w.push(f.type === 'text' ? `m.type = 'text'` : `m.type NOT IN ('text','deleted')`)
    if (f.q.trim()) { const n = p.push(`%${f.q.trim()}%`), d = f.q.replace(/\D/g, '').replace(/^0/, ''); w.push(`(m.body ILIKE $${n} OR c.name ILIKE $${n} OR c.custom_name ILIKE $${n}${d.length >= 4 ? ` OR c.phone LIKE $${p.push(`%${d}%`)}` : ''})`) }
    return { f, p, where: 'WHERE ' + w.join(' AND ') }
  }
  const list = async (where: string, p: unknown[], limit: string) => (await db.query(
    `SELECT m.id, m.created_at, m.conversation_id, COALESCE(c.custom_name, c.name, (SELECT o.customer_name FROM orders o WHERE COALESCE(o.wa_chat, wa_phone(o.phone)) = c.key ORDER BY o.id DESC LIMIT 1)) AS name, c.phone, m.direction, ${AUTHOR} AS author, m.type, m.body, m.status, m.error ${FROM} ${where} ORDER BY m.created_at DESC, m.id DESC ${limit}`, p)).rows
    .map((r) => ({ ...r, type_label: KIND[r.type] ?? r.type, status_label: STATE[r.status] ?? r.status }))

  app.get('/whatsapp/report', async (req) => {
    const { f, p, where } = parse(req), size = 50
    const [rows, tot, daily, wait] = await Promise.all([
      list(where, p, `LIMIT ${size} OFFSET ${(f.page - 1) * size}`),
      db.query(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE m.direction = 'incoming')::int AS received, COUNT(*) FILTER (WHERE m.direction = 'outgoing')::int AS sent, COUNT(*) FILTER (WHERE m.direction = 'outgoing' AND m.outbox_id IS NOT NULL AND m.user_id IS NULL)::int AS auto, COUNT(*) FILTER (WHERE m.status = 'failed')::int AS failed, COUNT(DISTINCT m.conversation_id)::int AS chats ${FROM} ${where}`, p),
      db.query(`SELECT to_char(local_date(m.created_at), 'YYYY-MM-DD') AS day, COUNT(*) FILTER (WHERE m.direction = 'incoming')::int AS received, COUNT(*) FILTER (WHERE m.direction = 'outgoing')::int AS sent ${FROM} ${where} GROUP BY 1 ORDER BY 1`, p),
      // Tiempo de respuesta: desde el primer mensaje sin contestar hasta la primera respuesta de una persona (los avisos no cuentan).
      db.query(`WITH h AS (SELECT conversation_id, created_at, direction, lag(direction) OVER (PARTITION BY conversation_id ORDER BY created_at, id) AS prev FROM wa_messages WHERE direction = 'incoming' OR user_id IS NOT NULL OR outbox_id IS NULL)
        SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM a.at - h.created_at) / 60) AS minutes, COUNT(*)::int AS n FROM h
        CROSS JOIN LATERAL (SELECT MIN(created_at) AS at FROM h r WHERE r.conversation_id = h.conversation_id AND r.direction = 'outgoing' AND r.created_at > h.created_at) a
        WHERE h.direction = 'incoming' AND h.prev IS DISTINCT FROM 'incoming' AND a.at IS NOT NULL AND local_date(h.created_at) BETWEEN $1::date AND $2::date`, [f.from, f.to]),
    ])
    const t = tot.rows[0]
    return { rows, totals: { ...t, reply_minutes: wait.rows[0].n ? Math.round(Number(wait.rows[0].minutes)) : null }, daily: daily.rows, page: f.page, pages: Math.max(1, Math.ceil(t.total / size)), pageSize: size }
  })
  app.get('/whatsapp/report.xlsx', async (req, reply) => {
    const { f, p, where } = parse(req)
    const rows = (await list(where, p, 'LIMIT 20000')).map((r) => ({ ...r, name: r.name ?? 'Sin nombre', way: r.direction === 'incoming' ? 'Recibido' : 'Enviado', body: r.body ?? '' }))
    const shop = await getSetting(db, 'shop'), es = (d: string) => d.split('-').reverse().join('/')
    const file = await buildXlsx({ title: 'Mensajes de WhatsApp', subtitle: `Del ${es(f.from)} al ${es(f.to)} · ${rows.length} mensajes`, rows, columns: [
      { key: 'created_at', label: 'Fecha y hora', type: 'datetime' }, { key: 'name', label: 'Contacto', type: 'text' }, { key: 'phone', label: 'Teléfono', type: 'text' }, { key: 'way', label: 'Sentido', type: 'text' }, { key: 'author', label: 'Quién', type: 'text' }, { key: 'type_label', label: 'Tipo', type: 'text' }, { key: 'body', label: 'Mensaje', type: 'text' }, { key: 'status_label', label: 'Estado', type: 'text' }] } as any,
      { shopName: shop.name ?? 'Librería Samantha', user: req.user!.name, generatedAt: new Date(), filtersText: f.q ? `«${f.q}»` : '' })
    return reply.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('Content-Disposition', `attachment; filename="mensajes-whatsapp-${f.from}-a-${f.to}.xlsx"`).send(file)
  })
}
