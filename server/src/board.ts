// Columnas del tablero de WhatsApp. Cada una tiene una «base»: el paso real del pedido que representa. Puede haber varias con la
// misma base (por ejemplo «En camino» y «Delivery»), con su nombre, su color y el mensaje que recibe el cliente al llegar ahí.
import { z } from 'zod'
import type { Db, Tx } from './db/client.js'
import { orderDetail } from './ordermessage.js'
import { stageOf } from './orderflow.js'
import { PUBLIC_URL } from './payments.js'
import { getSetting } from './services.js'

export const BASES = ['waiting', 'pending', 'processing', 'sent', 'done', 'cancelled'] as const
export type Base = (typeof BASES)[number]
const text = z.string().max(2000).default('')
export const columnSchema = z.object({ id: z.string().regex(/^[a-z0-9-]{1,40}$/), name: z.string().trim().min(1, 'Falta el nombre de la columna').max(30), color: z.string().regex(/^#[0-9a-f]{6}$/i), base: z.enum(BASES),
  message: z.object({ on: z.boolean(), text, pickup: text, chat: text }) })
export type BoardColumn = z.infer<typeof columnSchema>

const col = (id: Base, name: string, color: string, t: string, pickup = '', chat = ''): BoardColumn => ({ id, name, color, base: id, message: { on: true, text: t, pickup, chat } })
export const DEFAULT_COLUMNS: BoardColumn[] = [
  col('waiting', 'En espera', '#d98a10', '¡Hola, {nombre}! 🙌 Recibimos tu pedido en {negocio}.\n\n🧾 *Pedido {pedido}*\n{detalle}\n\n{accion}:\n{enlace}\n\nTe avisamos por acá cada novedad. Si algo no está bien, respondé este mensaje.'),
  col('pending', 'Pendiente', '#7a5cd6', '✅ ¡{nombre}, confirmamos tu pedido *{pedido}*! Enseguida lo preparamos.\n\nSeguilo acá: {enlace}'),
  col('processing', 'Procesando', '#2f7bd9', '📦 {nombre}, ya estamos preparando tu pedido *{pedido}*.'),
  col('sent', 'Enviado', '#0f97a8', '🚚 ¡Tu pedido *{pedido}* va en camino, {nombre}! {envio}\n\nSeguilo acá: {enlace}', '🛍️ ¡{nombre}, tu pedido *{pedido}* ya está listo para retirar en el local!'),
  col('done', 'Completado', '#2c9a5b', '🎉 Entregamos tu pedido *{pedido}*. ¡Gracias por tu compra, {nombre}!', '🎉 Retiraste tu pedido *{pedido}*. ¡Gracias por tu compra, {nombre}!'),
  col('cancelled', 'Cancelado', '#c2413b', 'Tu pedido *{pedido}* fue cancelado. {motivo}\n\nSi tenés alguna duda, respondé este mensaje.'),
]
export const boardColumns = async (q: Db | Tx): Promise<BoardColumn[]> => (await getSetting(q, 'whatsapp_board')).columns ?? DEFAULT_COLUMNS

const OF_STAGE: Record<string, Base> = { pending: 'waiting', confirmed: 'pending', preparing: 'processing', ready_to_ship: 'processing', shipped: 'sent', ready_pickup: 'sent', delivered: 'done', picked_up: 'done', cancelled: 'cancelled' }
export const baseOf = (o: any): Base => OF_STAGE[stageOf(o)]
// La columna elegida a mano vale mientras el pedido siga en ese paso; si avanza desde otra pantalla, va a la primera de su paso.
export const columnOf = (o: any, cols: BoardColumn[]) => { const b = baseOf(o); return cols.find((c) => c.id === o.board_col && c.base === b) ?? cols.find((c) => c.base === b) }
export const chatColumn = (stage: string, cols: BoardColumn[]) => cols.find((c) => c.id === stage) ?? cols.find((c) => c.base === stage) ?? cols[0]

export const VARS = ['nombre', 'pedido', 'total', 'detalle', 'enlace', 'accion', 'entrega', 'envio', 'motivo', 'negocio']
const fill = (t: string, v: Record<string, string>) => t.replace(/\{(\w+)\}/g, (all, k) => v[k] ?? all).replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim()
const first = (n?: string | null) => String(n ?? '').trim().split(/\s+/)[0] ?? ''

// Mensaje para el cliente de un pedido al llegar a una columna. null: esa columna no manda nada.
export async function columnText(q: Db | Tx, c: BoardColumn | undefined, o: any, extra: { envio?: string; motivo?: string } = {}): Promise<string | null | undefined> {
  if (!c) return undefined
  const t = o.delivery_method === 'pickup' && c.message.pickup.trim() ? c.message.pickup : c.message.text
  if (!c.message.on || !t.trim()) return null
  const [{ publicUrl }, shop] = [await getSetting(q, 'whatsapp_state'), await getSetting(q, 'shop')]
  return fill(t, {
    nombre: first(o.customer_name), pedido: o.number, total: 'Gs. ' + Number(o.total).toLocaleString('es-PY'), negocio: shop.name ?? 'Librería Samantha',
    detalle: t.includes('{detalle}') ? await orderDetail(q, o) : '', enlace: `${publicUrl ?? PUBLIC_URL()}/tienda/pedido/${o.number}?token=${o.lookup_token}`,
    accion: o.payment_method === 'transfer' && o.payment_status !== 'approved' ? '💳 *Para transferir y subir el comprobante*' : '📦 *Seguí tu pedido*',
    entrega: o.delivery_method === 'pickup' ? 'retiro en el local' : [o.address, o.city_name].filter(Boolean).join(', '), envio: extra.envio ?? '', motivo: extra.motivo ?? '',
  })
}
export async function chatText(q: Db | Tx, c: BoardColumn, name: string | null) {
  if (!c.message.on || !c.message.chat.trim()) return null
  return fill(c.message.chat, { nombre: first(name), negocio: (await getSetting(q, 'shop')).name ?? 'Librería Samantha' }).replace(/\{\w+\}/g, '') || null
}
