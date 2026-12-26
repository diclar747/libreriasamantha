import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ADMIN_ROLES, api, gs, useApp } from '../api'
import { Icon } from '../components/Icons'
import { Field, Kpi, Modal, Tabs, fmtDateTime, qs, useAsk, useDebounced, useQuery } from '../ui'
import { OrderDetail } from './Orders'

type Tab = 'tablero' | 'chats' | 'conexion'
type Col = 'waiting' | 'pending' | 'processing' | 'sent' | 'done'
const COLS: { id: Col; label: string; hint: string }[] = [
  { id: 'waiting', label: 'En espera', hint: 'Recién llegados, sin atender' },
  { id: 'pending', label: 'Pendiente', hint: 'Confirmados, falta prepararlos' },
  { id: 'processing', label: 'Procesando', hint: 'En preparación o conversando' },
  { id: 'sent', label: 'Enviado', hint: 'En camino o listos para retirar' },
  { id: 'done', label: 'Completado', hint: 'De los últimos 7 días' },
]
const PAY: Record<string, [string, string]> = { pending: ['Sin pagar', 'warn'], in_review: ['Comprobante por revisar', 'warn'], approved: ['Pagado', 'ok'], rejected: ['Pago rechazado', 'bad'], refunded: ['Reembolsado', 'bad'], partially_refunded: ['Reembolso parcial', 'warn'] }
const showPhone = (p?: string | null) => (p && /^595\d{9}$/.test(p) ? `0${p.slice(3, 6)} ${p.slice(6, 9)} ${p.slice(9)}` : p ? '+' + p : 'Número oculto')
const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || '?'
function ago(v?: string | null) {
  if (!v) return ''
  const m = Math.floor((Date.now() - new Date(v).getTime()) / 60_000)
  return m < 1 ? 'ahora' : m < 60 ? `hace ${m} min` : m < 1440 ? `hace ${Math.floor(m / 60)} h` : m < 10080 ? `hace ${Math.floor(m / 1440)} d` : new Date(v).toLocaleDateString('es-PY')
}
// Vuelve a pedir los datos cada tanto, solo con la pestaña a la vista.
function usePoll(fn: () => unknown, ms: number) {
  const ref = useRef(fn); ref.current = fn
  useEffect(() => { const t = setInterval(() => { if (!document.hidden) ref.current() }, ms); return () => clearInterval(t) }, [ms])
}

// ---------------------------------------------------------------- Avance de un pedido
// Usa las mismas acciones que «Pedidos en línea»: descuentan stock, registran el cobro y avisan al cliente.
function useOrderMoves(onChange: () => void, openOrder: (id: number) => void) {
  const { toast } = useApp()
  const [form, setForm] = useState<{ kind: 'ship' | 'deliver'; o: any } | null>(null)
  const [f, setF] = useState<any>({})
  const [busy, setBusy] = useState(false)
  const run = async (fn: () => Promise<any>, ok: string) => {
    if (busy) return
    setBusy(true)
    try { await fn(); toast(ok); setForm(null) } catch (e: any) { toast(e.message, true) } finally { setBusy(false); onChange() }
  }
  const to = (o: any, status: string, extra: any = {}) => api(`/orders/${o.id}/delivery`, { body: { status, ...extra } })
  const ship = (o: any) => { setF({ carrier: '', etaDate: '', visibleNote: '' }); setForm({ kind: 'ship', o }) }
  const deliver = (o: any) => { setF({ receivedBy: o.customer }); setForm({ kind: 'deliver', o }) }

  const next = (o: any): { label: string; go: () => void } | null => {
    if (!o || o.status === 'cancelled') return null
    if (o.delivery_status === 'incident' || o.exception || o.cancel_requested) return { label: 'Revisar el pedido', go: () => openOrder(o.id) }
    const pickup = o.method === 'pickup'
    switch (o.stage) {
      case 'pending': return o.payment_method === 'cod' ? { label: 'Confirmar pedido', go: () => run(() => api(`/orders/${o.id}/confirm`, { body: {} }), 'Pedido confirmado') } : { label: o.payment_status === 'in_review' ? 'Revisar comprobante' : 'Ver el pago', go: () => openOrder(o.id) }
      case 'confirmed': return { label: 'Empezar a preparar', go: () => run(() => to(o, 'preparing'), 'En preparación') }
      case 'preparing': return { label: pickup ? 'Listo para retirar' : 'Listo para envío', go: () => run(() => to(o, 'ready'), pickup ? 'Listo para retirar' : 'Listo para envío') }
      case 'ready_to_ship': return { label: 'Registrar envío', go: () => ship(o) }
      case 'shipped': return { label: 'Confirmar entrega', go: () => deliver(o) }
      case 'ready_pickup': return { label: 'Confirmar retiro', go: () => deliver(o) }
    }
    return null
  }
  const drop = (o: any, target: Col) => {
    const from = COLS.findIndex((c) => c.id === o.column), dest = COLS.findIndex((c) => c.id === target)
    if (dest === from) return
    if (dest < from) return toast('Un pedido no vuelve atrás: ya se registró stock, pago o entrega. Para anularlo, abrilo y usá «Cancelar pedido».', true)
    if (dest > from + 1) return toast(`Avanzá de a un paso: primero «${COLS[from + 1].label}».`, true)
    if (o.stage === 'pending' && o.payment_method !== 'cod') { toast('Este pedido se confirma al validar el pago', true); return openOrder(o.id) }
    if (o.stage === 'preparing' && o.method !== 'pickup') return ship(o)
    next(o)?.go()
  }
  const cod = form?.o.payment_method === 'cod' && form.o.payment_status !== 'approved'
  const forms = form && (form.kind === 'ship'
    ? <Modal title={`Enviar el pedido ${form.o.number}`} onClose={() => setForm(null)} footer={<><button onClick={() => setForm(null)}>Cancelar</button><button className="primary" disabled={busy} onClick={() => run(async () => { if (form.o.stage === 'preparing') await to(form.o, 'ready'); await to(form.o, 'dispatched', { carrier: f.carrier || undefined, etaDate: f.etaDate || undefined, visibleNote: f.visibleNote || undefined }) }, 'Pedido enviado')}>{busy ? 'Guardando…' : 'Marcar como enviado'}</button></>}>
        <div className="form"><Field label="Repartidor o transportadora (opcional)"><input autoFocus value={f.carrier} onChange={(e) => setF({ ...f, carrier: e.target.value })} /></Field><Field label="Llega aproximadamente (opcional)"><input type="date" value={f.etaDate} onChange={(e) => setF({ ...f, etaDate: e.target.value })} /></Field>
          <Field label="Mensaje para el cliente (opcional)" span={2}><input value={f.visibleNote} onChange={(e) => setF({ ...f, visibleNote: e.target.value })} /></Field></div></Modal>
    : <Modal title={form.o.method === 'pickup' ? 'Confirmar retiro' : 'Confirmar entrega'} onClose={() => setForm(null)} footer={<><button onClick={() => setForm(null)}>Cancelar</button><button className="primary" disabled={busy || !f.receivedBy?.trim()} onClick={() => run(() => to(form.o, 'delivered', { receivedBy: f.receivedBy }), 'Pedido completado')}>{busy ? 'Guardando…' : 'Confirmar'}</button></>}>
        {cod && <div className="warnbox">Pago contra entrega: se registra el cobro de <b>{gs(form.o.total)}</b> en efectivo en tu caja abierta.</div>}
        <Field label={form.o.method === 'pickup' ? '¿Quién retiró?' : '¿Quién recibió?'}><input autoFocus value={f.receivedBy ?? ''} onChange={(e) => setF({ ...f, receivedBy: e.target.value })} /></Field></Modal>)
  return { next, drop, forms, busy }
}
type Moves = ReturnType<typeof useOrderMoves>

// ---------------------------------------------------------------- Tablero
function Card({ c, moves, onOpen, onDrag }: { c: any; moves: Moves; onOpen: () => void; onDrag: (c: any | null) => void }) {
  const o = c.order, v = c.conversation
  const name = o?.customer ?? v?.name ?? showPhone(v?.phone)
  const next = o && moves.next({ ...o, column: c.column })
  return (
    <article className={'wa-card' + (v?.unread ? ' unread' : '')} draggable onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', c.key); onDrag(c) }} onDragEnd={() => onDrag(null)}>
      <button className="wa-card-open" onClick={onOpen} aria-label={`Abrir ${o ? 'pedido ' + o.number + ' de ' : 'chat de '}${name}`}>
        <span className="wa-card-top"><b>{name}</b>{v?.unread > 0 && <span className="wa-unread" title="Mensajes sin leer">{v.unread}</span>}</span>
        {o ? <>
          <span className="wa-card-sub"><span>{o.number}</span><b>{gs(o.total)}</b></span>
          <span className="wa-card-tags"><span className={'pill ' + PAY[o.payment_status]?.[1]}>{o.payment_method === 'cod' && o.payment_status === 'pending' ? 'Paga al recibir' : PAY[o.payment_status]?.[0]}</span><span className="pill">{o.method === 'pickup' ? 'Retira' : o.city ?? 'Delivery'}</span>{(o.exception || o.cancel_requested || o.delivery_status === 'incident') && <span className="pill bad">{o.cancel_requested ? 'Pide cancelar' : 'Atención'}</span>}</span>
        </> : <span className="wa-card-sub"><span>{showPhone(v?.phone)}</span><span className="pill">Consulta</span></span>}
        {v?.last_text && <span className="wa-card-msg">{v.last_direction === 'outgoing' ? 'Vos: ' : ''}{v.last_text}</span>}
        <span className="wa-card-foot"><small>{ago(c.at)}</small>{o && <small>{o.stage_label}</small>}</span>
      </button>
      {next && <button className="small wa-next" disabled={moves.busy} onClick={next.go}>{next.label} →</button>}
    </article>
  )
}

function Board({ board, moves, onOpen, reload }: { board: any; moves: Moves; onOpen: (t: Target) => void; reload: () => void }) {
  const { toast } = useApp()
  const [q, setQ] = useState('')
  const [only, setOnly] = useState<'' | 'order' | 'chat' | 'unread'>('')
  const [drag, setDrag] = useState<any>(null)
  const [over, setOver] = useState<Col | null>(null)
  // Mientras alguien usa el tablero las tarjetas no cambian de lugar: si un mensaje nuevo las reordenara justo debajo del cursor,
  // se movería o confirmaría el pedido equivocado. Lo nuevo entra al final y se ordena cuando el tablero queda quieto.
  const used = useRef(0), order = useRef<string[]>([])
  const touch = () => { used.current = Date.now() }
  const sorted = useMemo(() => {
    const list: any[] = [...(board?.cards ?? [])]
    if (Date.now() - used.current < 5000 && order.current.length) {
      const pos = new Map(order.current.map((k, i) => [k, i]))
      list.sort((a, b) => (pos.get(a.key) ?? 1e9) - (pos.get(b.key) ?? 1e9))
    }
    order.current = list.map((c) => c.key)
    return list
  }, [board])
  const cards = useMemo(() => sorted.filter((c: any) => {
    if (only === 'unread' ? !c.conversation?.unread : only && c.kind !== only) return false
    return !q || [c.order?.number, c.order?.customer, c.order?.phone, c.conversation?.name, c.conversation?.phone, showPhone(c.conversation?.phone)].some((x) => String(x ?? '').toLowerCase().includes(q.toLowerCase().trim()))
  }), [sorted, q, only])
  const onDrop = async (col: Col) => {
    const c = drag; setDrag(null); setOver(null)
    if (!c || c.column === col) return
    if (c.kind === 'order') return moves.drop({ ...c.order, column: c.column }, col)
    try { await api(`/whatsapp/conversations/${c.conversation.id}`, { method: 'PUT', body: { stage: col } }) } catch (e: any) { toast(e.message, true) }
    reload()
  }
  const n = (col: Col) => (board?.cards ?? []).filter((c: any) => c.column === col && c.kind === 'order').length
  return (
    <>
      <div className="grid cols-4 wa-kpis">
        <Kpi label="Pedidos de hoy" value={board?.kpis.today ?? '…'} sub={board ? gs(board.kpis.todayTotal) : ''} />
        <Kpi label="Pedidos por atender" value={board ? n('waiting') + n('pending') : '…'} sub={board ? `${n('processing')} en preparación` : ''} tone={board && n('waiting') ? 'warn' : undefined} />
        <Kpi label="En camino o por retirar" value={board ? n('sent') : '…'} sub={board ? `${n('done')} completados en 7 días` : ''} />
        <Kpi label="Mensajes sin leer" value={board?.kpis.unread ?? '…'} sub={board ? `en ${board.kpis.unreadChats} ${board.kpis.unreadChats === 1 ? 'chat' : 'chats'}` : ''} tone={board?.kpis.unread ? 'warn' : undefined} />
      </div>
      <div className="wa-bar"><input type="search" placeholder="Buscar por nombre, teléfono o pedido…" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="wa-chips">{([['', 'Todo'], ['order', 'Pedidos'], ['chat', 'Consultas'], ['unread', 'Sin leer']] as const).map(([k, l]) => <button key={k} className={'small' + (only === k ? ' primary' : '')} aria-pressed={only === k} onClick={() => setOnly(k)}>{l}</button>)}</div></div>
      <div className="wa-board" onPointerMove={touch} onPointerDown={touch} onDragOver={touch} onScrollCapture={touch} onFocusCapture={touch}>
        {COLS.map((col) => {
          const list = cards.filter((c: any) => c.column === col.id)
          return (
            <section key={col.id} className={`wa-col ${col.id}` + (over === col.id && drag ? ' over' : '')} aria-label={col.label} onDragOver={(e) => { if (drag) { e.preventDefault(); setOver(col.id) } }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null) }} onDrop={(e) => { e.preventDefault(); onDrop(col.id) }}>
              <header><h3>{col.label}</h3><span className="wa-count">{list.length}</span><small>{col.hint}</small></header>
              <div className="wa-list">{list.map((c: any) => <Card key={c.key} c={c} moves={moves} onDrag={setDrag} onOpen={() => onOpen(c.kind === 'order' ? { order: c.order.id } : { chat: c.conversation.id })} />)}
                {!list.length && <p className="wa-empty">{board ? 'Nada por acá' : 'Cargando…'}</p>}</div>
            </section>
          )
        })}
      </div>
    </>
  )
}

// ---------------------------------------------------------------- Conversación
function Media({ m }: { m: any }) {
  const [src, setSrc] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const file = m.media[0]
  const mime = String(file?.mime_type ?? '')
  const load = async () => {
    setBusy(true); setErr('')
    try {
      const res = await fetch(`/api/whatsapp/messages/${m.id}/media`, { headers: { authorization: `Bearer ${localStorage.getItem('samantha.token')}` } })
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? 'No se pudo bajar el archivo')
      setSrc(URL.createObjectURL(await res.blob()))
    } catch (e: any) { setErr(e.message) } finally { setBusy(false) }
  }
  useEffect(() => { if (mime.startsWith('image/') && file?.ready) load() }, [m.id, file?.ready])
  useEffect(() => () => { if (src) URL.revokeObjectURL(src) }, [src])
  if (src && mime.startsWith('image/')) return <a href={src} target="_blank" rel="noreferrer"><img src={src} alt={file.filename ?? 'Foto recibida'} /></a>
  if (src && mime.startsWith('audio/')) return <audio controls src={src} />
  if (src && mime.startsWith('video/')) return <video controls src={src} />
  if (src) return <a className="chip" href={src} download={file.filename ?? 'archivo'}>⬇ Guardar {file.filename ?? 'archivo'}</a>
  return <span className="wa-file"><button className="small" disabled={busy} onClick={load}>{busy ? 'Bajando…' : mime.startsWith('audio/') ? '▶ Escuchar audio' : mime.startsWith('image/') ? 'Ver foto' : `Abrir ${file?.filename ?? 'archivo'}`}</button>{err && <small className="err">{err}</small>}</span>
}

const TICK: Record<string, [string, string]> = { queued: ['🕓', 'Esperando para salir'], sent: ['✓', 'Enviado'], delivered: ['✓✓', 'Entregado'], read: ['✓✓', 'Leído'], failed: ['⚠', 'No se envió'] }
const QUICK = (o?: any): [string, string][] => [
  ['Saludo', '¡Hola! Gracias por escribir a Librería Samantha. ¿En qué te ayudamos?'],
  ...(o ? [['Recibido', `¡Hola ${o.customer.split(' ')[0]}! Recibimos tu pedido ${o.number} por ${gs(o.total)}. Ya lo estamos revisando.`],
    o.payment_method === 'transfer' && o.payment_status !== 'approved' ? ['Pedir comprobante', `Para confirmar tu pedido ${o.number} falta el comprobante de la transferencia de ${gs(o.total)}. Podés mandarlo por acá.`] : null,
    o.method === 'pickup' ? ['Listo para retirar', `Tu pedido ${o.number} ya está listo para retirar en el local. ¡Te esperamos!`] : ['Confirmar dirección', `¿Nos confirmás la dirección de entrega del pedido ${o.number}?${o.address ? ` Tenemos: ${o.address}${o.city ? ', ' + o.city : ''}.` : ''}`]].filter(Boolean) as [string, string][] : []),
]

function Chat({ id, orderId, moves, onOrder, onChange, connected }: { id: number; orderId?: number; moves: Moves; onOrder: (id: number) => void; onChange: () => void; connected: boolean }) {
  const { toast } = useApp()
  const ask = useAsk()
  const d = useQuery<any>('/whatsapp/conversations/' + id)
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const sendKey = useRef('')
  const box = useRef<HTMLDivElement>(null)
  usePoll(d.reload, 4000)
  const c = d.data
  const last = c?.messages.at(-1)?.id
  useEffect(() => { box.current?.scrollTo({ top: box.current.scrollHeight }) }, [last])
  useEffect(() => { if (c?.unread) api(`/whatsapp/conversations/${id}/read`, { method: 'POST' }).then(onChange).catch(() => {}) }, [c?.unread, last])
  if (!c) return <p className="muted">Cargando…</p>
  const active = c.orders.filter((o: any) => o.status !== 'cancelled' && o.delivery_status !== 'delivered')
  const o = c.orders.find((x: any) => x.id === orderId) ?? active[0]
  const put = async (body: any) => { try { await api(`/whatsapp/conversations/${id}`, { method: 'PUT', body }); d.reload(); onChange() } catch (e: any) { toast(e.message, true) } }
  const send = async () => {
    if (!text.trim() || sending) return
    setSending(true)
    sendKey.current ||= `${Date.now()}-${Math.random().toString(36).slice(2)}` // si se corta la conexión, el reintento no lo manda dos veces
    try {
      const r = await api(`/whatsapp/conversations/${id}/messages`, { body: { text, key: sendKey.current } })
      sendKey.current = ''; setText('')
      if (r.status !== 'sent') toast(r.error ?? 'Queda en espera y sale solo', r.status === 'failed')
    } catch (e: any) { toast(e.message, true) } finally { setSending(false); d.reload(); onChange() }
  }
  const step = o && moves.next(o)
  let day = ''
  return (
    <div className="wa-chat">
      <div className="wa-chat-info">
        {o ? <div className="wa-order">
          <div className="wa-order-top"><button className="link" onClick={() => onOrder(o.id)}>{o.number}</button><span className="pill">{o.stage_label}</span><span className={'pill ' + PAY[o.payment_status]?.[1]}>{PAY[o.payment_status]?.[0]}</span><b>{gs(o.total)}</b></div>
          <div className="wa-order-items">{(o.items ?? []).slice(0, 4).map((i: any, n: number) => <span key={n}>{i.qty} × {i.name}</span>)}{o.items?.length > 4 && <span className="muted">y {o.items.length - 4} más</span>}</div>
          <div className="row">{step && <button className="small primary" disabled={moves.busy} onClick={step.go}>{step.label}</button>}<button className="small" onClick={() => onOrder(o.id)}>Ver pedido completo</button>{active.length > 1 && <span className="muted">Tiene {active.length} pedidos en curso</span>}</div>
        </div> : <label className="wa-stage">Estado de la consulta<select value={c.stage} onChange={(e) => put({ stage: e.target.value })}>{COLS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select></label>}
        <div className="wa-tools">
          {c.phone && <a className="btn small" href={`https://wa.me/${c.phone}`} target="_blank" rel="noreferrer">Abrir en WhatsApp</a>}
          <button className="small" onClick={async () => { const v = await ask({ title: 'Nombre del contacto', reason: true, label: `Ahora: ${c.name ?? 'sin nombre'}`, confirm: 'Guardar' }); if (v) put({ name: v }) }}>Cambiar nombre</button>
          <button className="small" onClick={async () => { const v = await ask({ title: 'Nota interna', reason: true, label: 'Solo la ve tu equipo', confirm: 'Guardar' }); if (v) put({ note: v }) }}>{c.note ? 'Cambiar nota' : 'Agregar nota'}</button>
          <button className="small" onClick={() => put({ archived: !c.archived })}>{c.archived ? 'Desarchivar' : 'Archivar'}</button></div>
        {c.note && <div className="warnbox wa-note"><b>Nota:</b> {c.note}</div>}
      </div>
      <div className="wa-msgs" ref={box} aria-live="polite">
        {c.messages.map((m: any) => {
          const dd = new Date(m.created_at).toLocaleDateString('es-PY', { weekday: 'long', day: 'numeric', month: 'long' })
          const sep = dd !== day; day = dd
          const err = m.error ?? (m.status === 'queued' ? m.last_error : null)
          return <div key={m.id} className="wa-row">{sep && <span className="wa-day">{dd}</span>}
            <div className={'wa-bubble ' + m.direction}>{m.media?.length > 0 && <Media m={m} />}{m.body ? <span>{m.body}</span> : !m.media?.length && <i className="muted">Mensaje que WhatsApp no deja mostrar acá ({m.type})</i>}
              <small>{m.direction === 'outgoing' && (m.user_name ?? (m.kind === 'bot' ? 'Asistente' : 'Aviso automático')) + ' · '}{new Date(m.created_at).toLocaleTimeString('es-PY', { hour: '2-digit', minute: '2-digit' })} {m.direction === 'outgoing' && <span className={'wa-tick ' + m.status} title={TICK[m.status]?.[1]}>{TICK[m.status]?.[0]}</span>}</small>
              {err && <small className="err">{err}</small>}</div></div>
        })}
        {!c.messages.length && <p className="wa-empty">Todavía no hay mensajes con este contacto.</p>}
      </div>
      <div className="wa-compose">
        {!connected && <div className="warnbox">WhatsApp no está conectado: lo que escribas no va a salir hasta conectarlo.</div>}
        <div className="wa-quick">{QUICK(o).map(([l, t]) => <button key={l} className="small" onClick={() => { setText(t); sendKey.current = '' }}>{l}</button>)}</div>
        <div className="wa-send"><textarea rows={2} aria-label="Escribir mensaje" placeholder="Escribir un mensaje…" value={text} onChange={(e) => { setText(e.target.value); sendKey.current = '' }} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send() } }} />
          <button className="primary" disabled={!text.trim() || sending} onClick={send}>{sending ? 'Enviando…' : 'Enviar'}</button></div>
      </div>
    </div>
  )
}

type Target = { chat?: number; order?: number }
function ChatPanel({ target, onClose, ...rest }: { target: Target; onClose: () => void; moves: Moves; onOrder: (id: number) => void; onChange: () => void; connected: boolean }) {
  const [id, setId] = useState<number | null>(target.chat ?? null)
  const [err, setErr] = useState('')
  const head = useQuery<any>(id ? '/whatsapp/conversations/' + id : null)
  useEffect(() => { if (!target.chat && target.order) api(`/whatsapp/orders/${target.order}/conversation`, { method: 'POST' }).then((r) => setId(r.id)).catch((e) => setErr(e.message)) }, [target.order])
  const name = head.data ? head.data.name ?? showPhone(head.data.phone) : 'WhatsApp'
  return (
    <Modal side className="wa-panel" title={name} onClose={onClose} headExtra={head.data && <span className="muted">{showPhone(head.data.phone)}</span>}>
      {id ? <Chat id={id} orderId={target.order} {...rest} /> : err ? <div className="stack"><div className="errbox">{err}</div><button className="primary" onClick={() => rest.onOrder(target.order!)}>Ver el pedido</button></div> : <p className="muted">Cargando…</p>}
    </Modal>
  )
}

function Conversations({ selected, onSelect, chat }: { selected: number | null; onSelect: (id: number | null) => void; chat: (id: number) => ReactNode }) {
  const [q, setQ] = useState('')
  const [view, setView] = useState<'' | 'unread' | 'archived'>('')
  const dq = useDebounced(q)
  const list = useQuery<any[]>('/whatsapp/conversations?' + qs({ q: dq.trim(), unread: view === 'unread', archived: view === 'archived' }))
  usePoll(list.reload, 6000)
  const cur = list.data?.find((c) => c.id === selected)
  return (
    <div className={'wa-inbox' + (selected ? ' open' : '')}>
      <aside><div className="wa-inbox-head"><input type="search" placeholder="Buscar chat…" value={q} onChange={(e) => setQ(e.target.value)} /><div className="wa-chips">{([['', 'Todos'], ['unread', 'Sin leer'], ['archived', 'Archivados']] as const).map(([k, l]) => <button key={k} className={'small' + (view === k ? ' primary' : '')} aria-pressed={view === k} onClick={() => setView(k)}>{l}</button>)}</div></div>
        <div className="wa-inbox-list">{(list.data ?? []).map((c) => { const name = c.name ?? showPhone(c.phone); return (
          <button key={c.id} className={'wa-item' + (c.id === selected ? ' on' : '')} onClick={() => onSelect(c.id)}><span className="wa-avatar">{initials(c.name ?? '#')}</span><span className="wa-item-main"><span><b>{name}</b><small>{ago(c.last_at)}</small></span><span><span className="wa-item-msg">{c.last_direction === 'outgoing' ? 'Vos: ' : ''}{c.last_text ?? 'Sin mensajes'}</span>{c.unread > 0 && <span className="wa-unread">{c.unread}</span>}</span>{c.order_number && <small className="muted">{c.order_number}</small>}</span></button>) })}
          {list.data && !list.data.length && <p className="wa-empty">{q || view ? 'Sin resultados.' : 'Todavía no hay chats. Cuando alguien escriba al WhatsApp conectado, aparece acá.'}</p>}</div></aside>
      <section>{selected ? <><div className="wa-inbox-title"><button className="small wa-back" onClick={() => onSelect(null)}>← Chats</button><b>{cur ? cur.name ?? showPhone(cur.phone) : ''}</b>{cur && <span className="muted">{showPhone(cur.phone)}</span>}</div>{chat(selected)}</> : <p className="wa-empty">Elegí un chat para leerlo y contestar.</p>}</section>
    </div>
  )
}

// ---------------------------------------------------------------- Conexión
const TOGGLES: [string, string, string][] = [
  ['notifyOwner', 'Avisarme cada pedido nuevo', 'El pedido completo llega al teléfono de avisos apenas el cliente lo confirma.'],
  ['storeRedirect', 'Abrir el WhatsApp del cliente al confirmar', 'La tienda le abre WhatsApp con el pedido escrito para que lo mande a tu número.'],
  ['notifyCustomers', 'Avisarle al cliente cómo va su pedido', 'Recibido, pagado, en preparación, enviado y entregado.'],
  ['notifyManager', 'Alertas internas', 'Stock bajo, pagos con problemas y pedidos de impresión.'],
  ['notifySuppliers', 'Mandar las órdenes de compra a proveedores', 'Al aprobar una reposición en Automatización.'],
  ['botReply', 'Responder solo con el asistente', 'Contesta automáticamente a todos los que escriban, también a tus contactos personales.'],
]
// QR propio: se pide mientras esta pantalla está a la vista; al escanearlo, el estado cambia solo.
function QrBox({ onOpen }: { onOpen: () => void }) {
  const [d, setD] = useState<{ state: string; qr: string | null; error: string | null } | null>(null)
  const load = async () => { try { const r = await api('/whatsapp/qr', { method: 'POST' }); setD(r); if (r.state === 'open') onOpen() } catch (e: any) { setD({ state: 'off', qr: null, error: e.message }) } }
  useEffect(() => { load() }, [])
  usePoll(load, 2500)
  return (
    <div className="wa-qr">
      <div className="wa-qr-img" aria-live="polite">{d?.qr ? <img src={d.qr} alt="Código QR para conectar WhatsApp" /> : <span className="muted">{d?.error ?? 'Preparando el QR…'}</span>}</div>
      <ol>
        <li>Abrí <b>WhatsApp</b> en el teléfono que querés conectar.</li>
        <li>Tocá <b>Menú ⋮</b> (Android) o <b>Configuración</b> (iPhone) y entrá a <b>Dispositivos vinculados</b>.</li>
        <li>Tocá <b>Vincular un dispositivo</b> y apuntá la cámara a este QR.</li>
      </ol>
      <p className="muted">El QR se renueva solo. Escanealo únicamente con el teléfono del negocio y no lo compartas.</p>
    </div>
  )
}
function WinsapBox({ st, busy, act }: { st: any; busy: string; act: (name: string, fn: () => Promise<any>, ok: string) => Promise<boolean> }) {
  const [key, setKey] = useState('')
  const on = st.provider === 'winsap'
  const saveKey = async () => { if (await act('key', () => api('/whatsapp/key', { method: 'PUT', body: { apiKey: key.trim() } }), 'Clave guardada (cifrada en el servidor)')) setKey('') }
  return (
    <div className="stack">
      {on && <p>{st.connected ? <>Conectado por Winsap: <b>{showPhone(st.number)}</b>.</> : <span className="err">{st.error ?? 'Winsap no tiene ningún WhatsApp conectado.'}</span>}</p>}
      {on && st.connected && !(st.receiving && st.webhook) && <>{st.setupError && <p className="err">{st.setupError}</p>}<button disabled={!!busy} onClick={() => act('setup', () => api('/whatsapp/setup', { method: 'POST' }), 'Recepción activada')}>{busy === 'setup' ? 'Activando…' : 'Activar recepción'}</button></>}
      {st.hasKey && <p className="muted">Clave cargada, termina en <b>{st.last4}</b>.{!on && ' No se está usando.'}</p>}
      <label>{st.hasKey ? 'Reemplazar la clave' : 'Clave de Winsap'}<input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} /></label>
      <div className="row"><button disabled={key.trim().length < 8 || !!busy} onClick={saveKey}>{busy === 'key' ? 'Conectando…' : 'Guardar y usar Winsap'}</button>
        {st.hasKey && !on && <button disabled={!!busy} onClick={() => act('prov', () => api('/whatsapp/provider', { method: 'PUT', body: { provider: 'winsap' } }), 'Ahora se usa Winsap')}>Usar Winsap</button>}
        {st.hasKey && <button className="danger" disabled={!!busy} onClick={() => act('del', () => api('/whatsapp/key', { method: 'DELETE' }), 'Clave borrada')}>Borrar la clave</button>}</div>
    </div>
  )
}

function Connection({ st, reload }: { st: any; reload: () => void }) {
  const { toast } = useApp()
  const ask = useAsk()
  const [busy, setBusy] = useState('')
  const [phone, setPhone] = useState<string | null>(null)
  const act = async (name: string, fn: () => Promise<any>, ok: string) => { setBusy(name); try { await fn(); toast(ok); return true } catch (e: any) { toast(e.message, true); return false } finally { setBusy(''); reload() } }
  if (!st) return <p className="muted">Cargando…</p>
  const config = (b: any) => act('config', () => api('/whatsapp/config', { method: 'PUT', body: b }), 'Guardado')
  const qr = st.provider === 'qr'
  const line = String(st.number ?? '').replace(/\D/g, '')
  const otherLine = st.connected && !!line && !!st.storePhone && line !== st.storePhone
  const unlink = async () => { if (await ask({ title: 'Desconectar WhatsApp', message: 'Dejan de salir los avisos y de llegar los mensajes hasta que escanees el QR de nuevo, con este número o con otro. Los chats guardados se conservan.', confirm: 'Desconectar', danger: true })) act('unlink', () => api('/whatsapp/link', { method: 'DELETE' }), 'WhatsApp desconectado') }
  return (
    <div className="grid cols-2 wa-conn">
      <div className="card stack">
        <h2>{qr && !st.configured ? 'Conectá tu WhatsApp' : 'Tu WhatsApp'}</h2>
        {!qr ? <><p>Ahora se está usando la cuenta de Winsap.</p><button className="primary" disabled={!!busy} onClick={() => act('prov', () => api('/whatsapp/provider', { method: 'PUT', body: { provider: 'qr' } }), 'Listo: escaneá el QR')}>Conectar mi número con QR</button></>
          : !st.configured ? <QrBox onOpen={reload} />
          : <>
            <div className="wa-line"><span className={'pill ' + (st.connected ? 'ok' : 'warn')}>{st.connected ? 'Conectado' : 'Reconectando'}</span><b>{showPhone(st.number)}</b></div>
            {!st.connected && <p className="err">{st.error}</p>}
            <p className="muted">Desde este número salen los avisos, y sus chats con clientes se ven acá, también lo que contestes desde el teléfono. Los grupos no se muestran.</p>
            <div className="row"><button className="danger" disabled={!!busy} onClick={unlink}>{busy === 'unlink' ? 'Desconectando…' : 'Desconectar o cambiar de número'}</button></div>
          </>}
        {otherLine && <div className="warnbox">La tienda manda a los clientes al <b>{showPhone(st.storePhone)}</b>, pero está conectado el <b>{showPhone(st.number)}</b>: lo que escriban a la tienda no aparece en este tablero.</div>}
        {st.lastError && !(qr && !st.configured) && <div className="warnbox"><b>Último problema:</b> {st.lastError}</div>}
        <details className="wa-alt" open={!qr}><summary>Usar una cuenta de Winsap en su lugar</summary><WinsapBox st={st} busy={busy} act={act} /></details>
      </div>
      <div className="card stack">
        <h2>Avisos</h2>
        <Field label="Teléfono que recibe los pedidos" hint={`Ahora: ${st.ownerPhone ? showPhone(st.ownerPhone) : 'ninguno'}`}><div className="row"><input inputMode="tel" style={{ flex: 1 }} value={phone ?? (st.ownerPhone ? showPhone(st.ownerPhone) : '')} onChange={(e) => setPhone(e.target.value)} /><button disabled={phone === null || !!busy} onClick={async () => { if (await config({ ownerPhone: phone })) setPhone(null) }}>Guardar</button><button disabled={!st.configured || !!busy} onClick={() => act('test', () => api('/whatsapp/test', { method: 'POST' }), 'Prueba enviada')}>{busy === 'test' ? 'Enviando…' : 'Enviar prueba'}</button></div></Field>
        {st.ownerIsLine && <div className="warnbox">El número conectado es el mismo que recibe los avisos: WhatsApp los muestra en «Mensaje a ti mismo» y no hace sonar el teléfono. Para que suene, poné otro número acá. El mensaje que manda el cliente al confirmar sí llega como un chat normal.</div>}
        {TOGGLES.map(([k, l, h]) => <label key={k} className="wa-toggle"><input type="checkbox" checked={!!st.config[k]} disabled={!!busy} onChange={(e) => config({ [k]: e.target.checked })} /><span><b>{l}</b><small>{h}</small></span></label>)}
      </div>
    </div>
  )
}

export default function WhatsApp() {
  const { user } = useApp()
  const admin = ADMIN_ROLES.includes(user!.role)
  const [sp, setSp] = useSearchParams()
  const tab = ((['tablero', 'chats', 'conexion'] as const).find((t) => t === sp.get('ver')) ?? 'tablero') as Tab
  const [target, setTarget] = useState<Target | null>(() => (Number(sp.get('chat')) ? { chat: Number(sp.get('chat')) } : Number(sp.get('pedido')) ? { order: Number(sp.get('pedido')) } : null))
  const [sel, setSel] = useState<number | null>(null)
  const [orderId, setOrderId] = useState<number | null>(null)
  const st = useQuery<any>('/whatsapp/status')
  const board = useQuery<any>('/whatsapp/board')
  const reload = () => { board.reload() }
  usePoll(reload, 8000)
  usePoll(st.reload, tab === 'conexion' ? 5000 : 30_000)
  // Un aviso de la campanita con esta pantalla ya abierta cambia la dirección, no la vuelve a montar.
  useEffect(() => { const c = Number(sp.get('chat')), p = Number(sp.get('pedido')); if (c || p) { setTarget(c ? { chat: c } : { order: p }); setSp({}, { replace: true }) } }, [sp])
  const moves = useOrderMoves(reload, setOrderId)
  const s = st.data
  const shared = { moves, onOrder: setOrderId, onChange: reload, connected: !!s?.connected }
  return (
    <>
      <div className="head"><div><h1>WhatsApp</h1><span className="muted">Pedidos y consultas en un solo tablero.</span></div>
        {s && <span style={{ justifySelf: 'start' }} className={'pill ' + (s.connected ? 'ok' : s.configured ? 'bad' : 'warn')}>{s.connected ? `Conectado · ${showPhone(s.number)}` : s.configured ? 'Desconectado' : 'Sin conectar'}</span>}</div>
      {s && !s.connected && tab !== 'conexion' && <div className="warnbox wa-off">{s.configured ? s.error ?? 'WhatsApp está desconectado: los mensajes no salen ni llegan.' : 'Todavía no conectaste WhatsApp. El tablero ya muestra los pedidos de la tienda; al conectarlo se suman los chats.'} {admin ? <button className="small primary" onClick={() => setSp({ ver: 'conexion' })}>Conectar</button> : 'Avisale al administrador.'}</div>}
      <Tabs<Tab> tabs={[['tablero', 'Tablero'], ['chats', 'Conversaciones', board.data?.kpis.unread || undefined], ...(admin ? [['conexion', 'Conexión']] as [Tab, string][] : [])]} value={tab} onChange={(t) => setSp(t === 'tablero' ? {} : { ver: t })} />
      {tab === 'tablero' && <Board board={board.data} moves={moves} onOpen={setTarget} reload={reload} />}
      {tab === 'chats' && <Conversations selected={sel} onSelect={setSel} chat={(id) => <Chat key={id} id={id} {...shared} />} />}
      {tab === 'conexion' && admin && <Connection st={s} reload={st.reload} />}
      {target && <ChatPanel key={`${target.chat}-${target.order}`} target={target} onClose={() => setTarget(null)} {...shared} />}
      {orderId && <OrderDetail id={orderId} onClose={() => setOrderId(null)} onChange={reload} />}
      {moves.forms}
    </>
  )
}
