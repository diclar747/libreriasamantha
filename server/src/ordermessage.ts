import type { Db, Tx } from './db/client.js'
import { PUBLIC_URL } from './payments.js'
import { getSetting } from './services.js'
import { normPhone } from './winsap.js'

const gs = (n: unknown) => 'Gs. ' + Number(n).toLocaleString('es-PY')
export const PAY_TEXT: Record<string, string> = { transfer: 'Transferencia bancaria', cod: 'Contra entrega (efectivo al recibir)', bancard: 'Tarjeta en línea' }
// El enlace de WhatsApp lleva el texto adentro: con pedidos enormes se resume para que el enlace siempre abra.
const MAX_LINES = 25

export interface WaConfig {
  ownerPhone?: string; notifyOwner: boolean; notifyCustomers: boolean; notifyManager: boolean; notifySuppliers: boolean; botReply: boolean; storeRedirect: boolean
}
// Lo que hace falta para vender queda encendido; lo que podría molestar (respuesta automática, alertas de stock, proveedores) lo prende la persona.
export async function waConfig(q: Db | Tx): Promise<WaConfig> {
  return { notifyOwner: true, notifyCustomers: true, notifyManager: false, notifySuppliers: false, botReply: false, storeRedirect: true, ...(await getSetting<Partial<WaConfig>>(q, 'whatsapp')) }
}
export async function storePhones(q: Db | Tx) {
  const [shop, cfg] = [await getSetting(q, 'shop'), await waConfig(q)]
  return { cfg, store: normPhone(shop.whatsapp) ?? normPhone(cfg.ownerPhone), owner: normPhone(cfg.ownerPhone) ?? normPhone(shop.managerPhone) ?? normPhone(shop.whatsapp) }
}

export async function orderDetail(q: Db | Tx, o: any) {
  const { rows: items } = await q.query('SELECT name, qty, unit_price FROM order_items WHERE order_id = $1 ORDER BY id', [o.id])
  const lines = items.slice(0, MAX_LINES).map((i) => `• ${i.qty} x ${String(i.name).slice(0, 90)} — ${gs(Number(i.unit_price) * i.qty)}`)
  if (items.length > MAX_LINES) lines.push(`… y ${items.length - MAX_LINES} productos más`)
  const place = [o.address, o.neighborhood, o.city_name].filter(Boolean).join(', ')
  return [
    ...lines, '',
    Number(o.discount) > 0 ? `Descuento: −${gs(o.discount)}` : null,
    o.delivery_method === 'delivery' ? `Envío: ${Number(o.delivery_fee) ? gs(o.delivery_fee) : 'gratis'}` : null,
    `*Total: ${gs(o.total)}*`, '',
    o.delivery_method === 'pickup' ? '*Entrega:* retiro en el local' : `*Entrega:* delivery a ${place}${o.address_reference ? ` (${o.address_reference})` : ''}`,
    o.recipient_name && o.recipient_name !== o.customer_name ? `*Recibe:* ${o.recipient_name}${o.recipient_phone ? ` · ${o.recipient_phone}` : ''}` : null,
    `*Pago:* ${PAY_TEXT[o.payment_method] ?? o.payment_method}`,
    `*Nombre:* ${o.customer_name}`, `*Teléfono:* ${o.phone}`,
  ].filter((l) => l !== null).join('\n')
}

// Enlace que abre el WhatsApp del cliente con el pedido ya escrito, dirigido al número de la tienda.
export async function orderWhatsappUrl(q: Db | Tx, o: any, base: string): Promise<string | null> {
  const { cfg, store } = await storePhones(q)
  if (!cfg.storeRedirect || !store || o.status === 'cancelled') return null
  // El enlace queda en el chat del cliente: desde ahí vuelve a su pedido para ver las cuentas o subir el comprobante.
  const track = `${o.payment_method === 'transfer' && o.payment_status !== 'approved' ? 'Subir comprobante' : 'Seguimiento'}: ${base}/tienda/pedido/${o.number}?token=${o.lookup_token}`
  return `https://wa.me/${store}?text=${encodeURIComponent(`¡Hola! Hice este pedido en la tienda:\n\n*Pedido ${o.number}*\n${await orderDetail(q, o)}\n\n${track}`)}`
}

export async function ownerOrderText(q: Db | Tx, o: any) {
  const { publicUrl } = await getSetting(q, 'whatsapp_state') // el dominio con el que se conectó WhatsApp
  return `🛒 *Pedido nuevo ${o.number}*\n${await orderDetail(q, o)}\n\nVer en el sistema: ${publicUrl ?? PUBLIC_URL()}/whatsapp?pedido=${o.id}`
}
