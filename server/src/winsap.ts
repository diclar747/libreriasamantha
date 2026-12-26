// Cliente de la API de Winsap (https://winsap.com.py/api-docs). La clave viaja solo del servidor a Winsap.
const BASE = () => (process.env.WINSAP_BASE ?? 'https://winsap.com.py/api/v1').replace(/\/+$/, '')

export class WinsapError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly retryAfter?: number) { super(message) }
  // El mensaje en sí está bien: falla la conexión, el plan, el ritmo o la línea. Se reintenta más tarde.
  get temporary() { return this.status === 0 || this.status >= 500 || [401, 402, 403, 409, 425, 429].includes(this.status) }
}

// Lo que se le muestra a la persona, por código. El texto de Winsap puede cambiar; el código no.
const HINT: Record<string, string> = {
  NO_KEY: 'Falta la clave de Winsap.', BAD_KEY: 'La clave de Winsap no es válida o fue borrada. Cargá una nueva en WhatsApp → Conexión.',
  PLAN_INACTIVE: 'El plan de Winsap está vencido.', KEY_SCOPE: 'La clave de Winsap no tiene permiso para WhatsApp.', ACCOUNT: 'La cuenta de Winsap está suspendida.',
  NO_LINE: 'No hay ningún WhatsApp conectado en Winsap. Escaneá el QR en su panel.', RATE_LIMIT: 'Winsap pide ir más despacio: se reintenta solo.', QUEUE_FULL: 'Hay demasiados mensajes en espera en Winsap: se reintenta solo.',
  MEDIA_NOT_READY: 'El archivo todavía se está bajando de WhatsApp. Probá en unos segundos.',
}

async function request(key: string, method: string, path: string, body?: unknown, timeoutMs = 15_000) {
  try {
    return await fetch(BASE() + path, { method, signal: AbortSignal.timeout(timeoutMs), headers: { 'X-API-Key': key, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined })
  } catch { throw new WinsapError(0, 'NETWORK', 'No se pudo hablar con Winsap. Se reintenta solo.') }
}
async function fail(res: Response): Promise<never> {
  const j: any = await res.json().catch(() => ({}))
  const code = String(j.code ?? 'HTTP_' + res.status)
  throw new WinsapError(res.status, code, HINT[code] ?? String(j.error ?? `Winsap respondió ${res.status}`).slice(0, 300), Number(j.retry_after ?? res.headers.get('retry-after')) || undefined)
}
export async function winsap<T = any>(key: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const res = await request(key, method, path, body)
  if (!res.ok) return fail(res)
  const j: any = await res.json().catch(() => null)
  if (!j || j.success === false) throw new WinsapError(502, String(j?.code ?? 'BAD_RESPONSE'), String(j?.error ?? 'Respuesta inesperada de Winsap').slice(0, 300))
  return j
}
export async function winsapMedia(key: string, id: string) {
  const res = await request(key, 'GET', `/whatsapp/messages/${encodeURIComponent(id)}/media`, undefined, 60_000)
  if (!res.ok) return fail(res)
  return { mime: String(res.headers.get('content-type') ?? 'application/octet-stream').split(';')[0].trim().toLowerCase(), data: Buffer.from(await res.arrayBuffer()) }
}

export interface WinsapMessage {
  id: string; cursor?: number; channel?: string; direction: 'incoming' | 'outgoing'; type: string; status: string; error: string | null
  from: string | null; to: string | null; chat_id: string | null; name: string | null; text: string | null
  media?: { ready: boolean; mime_type?: string; filename?: string; size?: number }[]; reference: string | null; created_at: string
}

// Teléfono como lo usa WhatsApp: solo dígitos con código de país. Misma regla que wa_phone() en schema15.sql.
export function normPhone(v?: string | null): string | null {
  const d = String(v ?? '').replace(/\D/g, '').replace(/^00/, '')
  if (/^5950\d{8,9}$/.test(d)) return '595' + d.slice(4)
  if (/^595\d{8,9}$/.test(d)) return d
  if (/^0\d{8,9}$/.test(d)) return '595' + d.slice(1)
  if (/^9\d{8}$/.test(d)) return '595' + d
  return d.length >= 10 && d.length <= 15 && !d.startsWith('0') ? d : null
}
