import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { DndContext, DragOverlay, KeyboardSensor, MouseSensor, TouchSensor, closestCenter, closestCorners, pointerWithin, useDroppable, useSensor, useSensors, type CollisionDetection, type DragEndEvent, type DragOverEvent } from '@dnd-kit/core'
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { api, gs, useApp } from '../api'
import { Field, Kpi, Modal, useAsk, useQuery } from '../ui'

export type Base = 'waiting' | 'pending' | 'processing' | 'sent' | 'done' | 'cancelled'
export interface Column { id: string; name: string; color: string; base: Base; sends?: boolean }
export const BASES: Base[] = ['waiting', 'pending', 'processing', 'sent', 'done', 'cancelled']
const HINT: Record<Base, string> = { waiting: 'Recién llegados, sin atender', pending: 'Confirmados, falta prepararlos', processing: 'En preparación o conversando', sent: 'En camino o listos para retirar', done: 'De los últimos 7 días', cancelled: 'De los últimos 7 días' }
export const PAY: Record<string, [string, string]> = { pending: ['Sin pagar', 'warn'], in_review: ['Comprobante por revisar', 'warn'], approved: ['Pagado', 'ok'], rejected: ['Pago rechazado', 'bad'], refunded: ['Reembolsado', 'bad'], partially_refunded: ['Reembolso parcial', 'warn'] }
export const showPhone = (p?: string | null) => (p && /^595\d{9}$/.test(p) ? `0${p.slice(3, 6)} ${p.slice(6, 9)} ${p.slice(9)}` : p ? '+' + p : 'Número oculto')
export const initials = (n: string) => n.split(/\s+/).filter((w) => /[\p{L}]/u.test(w)).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || '#'
const mins = (v?: string | null) => (v ? Math.floor((Date.now() - new Date(v).getTime()) / 60_000) : 0)
const span = (m: number) => (m < 1 ? 'recién' : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} d`)
export function ago(v?: string | null) {
  if (!v) return ''
  const m = mins(v)
  return m < 1 ? 'ahora' : m < 10080 ? 'hace ' + span(m) : new Date(v).toLocaleDateString('es-PY')
}
// Vuelve a pedir los datos cada tanto, solo con la pestaña a la vista.
export function usePoll(fn: () => unknown, ms: number) {
  const ref = useRef(fn); ref.current = fn
  useEffect(() => { const t = setInterval(() => { if (!document.hidden) ref.current() }, ms); return () => clearInterval(t) }, [ms])
}
function useStored<T>(key: string, initial: T) {
  const [v, setV] = useState<T>(() => { try { return JSON.parse(localStorage.getItem(key) ?? '') } catch { return initial } })
  return [v, (n: T) => { setV(n); try { localStorage.setItem(key, JSON.stringify(n)) } catch { /* sin espacio */ } }] as const
}

// Foto de perfil de WhatsApp o, si la persona no la muestra, sus iniciales con un color propio.
const photos = new Map<string, Promise<string>>()
const hue = (s: string) => [...s].reduce((h, x) => (h * 31 + x.charCodeAt(0)) % 360, 7)
export function Avatar({ name, id, v, size = 'md', title }: { name: string; id?: number | null; v?: number | null; size?: 'xs' | 'sm' | 'md' | 'xl'; title?: string }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    setSrc('')
    if (!id || !v) return
    const k = `${id}:${v}`; let live = true
    if (!photos.has(k)) photos.set(k, fetch(`/api/whatsapp/conversations/${id}/avatar?v=${v}`, { headers: { authorization: `Bearer ${localStorage.getItem('samantha.token')}` } }).then(async (r) => { if (!r.ok) throw new Error(); return URL.createObjectURL(await r.blob()) }))
    photos.get(k)!.then((u) => { if (live) setSrc(u) }).catch(() => photos.delete(k))
    return () => { live = false }
  }, [id, v])
  return <span className={'wa-avatar ' + size} style={{ '--h': hue(name) } as CSSProperties} title={title} aria-hidden={!title}>{src ? <img src={src} alt="" draggable={false} /> : initials(name)}</span>
}

// ---------------------------------------------------------------- Movimiento de un pedido
// Mover una tarjeta mueve el pedido de verdad: descuenta stock, registra el cobro y le avisa al cliente.
const UNDO_MS = 8000
type Undo = { name: string; to: string; message: boolean; run: () => Promise<unknown> }
export function useOrderMoves(onChange: () => unknown, openOrder: (id: number) => void, cols: Column[]) {
  const baseOf = (id: string) => cols.find((c) => c.id === id)?.base ?? 'waiting', first = (b: Base) => cols.find((c) => c.base === b)?.id ?? b
  const at = (id: string) => BASES.indexOf(baseOf(id)), nameOfCol = (id: string) => cols.find((c) => c.id === id)?.name ?? ''
  const { toast } = useApp()
  const ask = useAsk()
  const [form, setForm] = useState<{ kind: 'ship' | 'deliver'; o: any; to: string; done: (ok: boolean) => void } | null>(null)
  const [f, setF] = useState<any>({})
  const [busy, setBusy] = useState(false)
  const [undo, setUndo] = useState<Undo | null>(null)
  const lock = useRef(false)
  useEffect(() => { if (!undo) return; const t = setTimeout(() => setUndo(null), UNDO_MS); return () => clearTimeout(t) }, [undo])
  const run = async (fn: () => Promise<any>, ok?: string) => {
    if (lock.current) return false
    lock.current = true; setBusy(true)
    try { await fn(); if (ok) toast(ok); return true } catch (e: any) { toast(e.message, true); return false } finally { lock.current = false; setBusy(false); await onChange() }
  }
  const send = async (o: any, to: string, extra: any = {}) => {
    const b = baseOf(to), final = b === 'done' || b === 'cancelled'
    let r: any
    const ok = await run(async () => { r = await api(`/orders/${o.id}/move`, { body: { to, ...extra } }) }, b === 'done' ? 'Pedido completado' : b === 'cancelled' ? 'Pedido cancelado' : undefined)
    if (ok) setUndo(final || !r?.moved ? null : { name: o.number, to: nameOfCol(to), message: !!r.message, run: () => api(`/orders/${o.id}/move`, { body: { to: o.column, undo: true } }) })
    return ok
  }
  const openForm = (kind: 'ship' | 'deliver', o: any, to: string) => new Promise<boolean>((done) => { setF(kind === 'ship' ? { carrier: '', etaDate: '', visibleNote: '' } : { receivedBy: o.customer }); setForm({ kind, o, to, done }) })
  const finish = (ok: boolean) => { form?.done(ok); setForm(null) }

  // Devuelve si se movió, para que el tablero deje la tarjeta en su lugar nuevo o la devuelva.
  const moveTo = async (o: any, to: string): Promise<boolean> => {
    const from = at(o.column), dest = at(to), base = baseOf(to)
    if (o.column === to) return true
    if (o.status === 'cancelled') { toast('Un pedido cancelado no se reactiva: hace falta uno nuevo', true); return false }
    if (base === 'cancelled') { const reason = await ask({ title: `Cancelar el pedido ${o.number}`, message: 'Se libera el stock y se le avisa al cliente. No se puede deshacer.', reason: true, label: 'Motivo (lo ve el cliente)', confirm: 'Cancelar pedido', danger: true }); return reason ? send(o, to, { reason }) : false }
    if (o.delivery_status === 'incident' || o.exception || o.cancel_requested) { toast('Este pedido necesita que lo revises antes de moverlo', true); openOrder(o.id); return false }
    if (o.stage === 'pending' && o.payment_method !== 'cod' && o.payment_status !== 'approved') { toast('Primero hay que aprobar el pago de este pedido', true); openOrder(o.id); return false }
    if (dest === from) return send(o, to)
    if (dest < from && baseOf(o.column) === 'sent' && !(await ask({ title: `¿Volver atrás ${o.number}?`, message: 'El cliente ya recibió el aviso de que salió. Al volver atrás no se le manda nada: si hace falta, escribile.', confirm: 'Volver atrás' }))) return false
    if (base === 'sent' && o.method !== 'pickup' && dest > from) return openForm('ship', o, to)
    if (base === 'done') return openForm('deliver', o, to)
    return send(o, to)
  }
  const next = (o: any): { label: string; go: () => void } | null => {
    if (!o || o.status === 'cancelled') return null
    if (o.delivery_status === 'incident' || o.exception || o.cancel_requested) return { label: 'Revisar el pedido', go: () => openOrder(o.id) }
    const pickup = o.method === 'pickup'
    switch (o.stage) {
      case 'pending': return o.payment_method === 'cod' ? { label: 'Confirmar pedido', go: () => moveTo(o, first('pending')) } : { label: o.payment_status === 'in_review' ? 'Revisar comprobante' : 'Ver el pago', go: () => openOrder(o.id) }
      case 'confirmed': return { label: 'Empezar a preparar', go: () => moveTo(o, first('processing')) }
      case 'preparing': return pickup ? { label: 'Listo para retirar', go: () => moveTo(o, first('sent')) } : { label: 'Listo para envío', go: () => run(() => api(`/orders/${o.id}/delivery`, { body: { status: 'ready' } }), 'Listo para envío') }
      case 'ready_to_ship': return { label: 'Registrar envío', go: () => moveTo(o, first('sent')) }
      case 'shipped': return { label: 'Confirmar entrega', go: () => moveTo(o, first('done')) }
      case 'ready_pickup': return { label: 'Confirmar retiro', go: () => moveTo(o, first('done')) }
    }
    return null
  }
  const cod = form?.o.payment_method === 'cod' && form.o.payment_status !== 'approved'
  const submit = async (extra: any) => { if (await send(form!.o, form!.to, extra)) finish(true) }
  const forms = <>
    {form?.kind === 'ship' && <Modal title={`Enviar el pedido ${form.o.number}`} onClose={() => finish(false)} footer={<><button onClick={() => finish(false)}>Cancelar</button><button className="primary" disabled={busy} onClick={() => submit({ carrier: f.carrier || undefined, etaDate: f.etaDate || undefined, visibleNote: f.visibleNote || undefined })}>{busy ? 'Guardando…' : 'Marcar como enviado'}</button></>}>
      <div className="form"><Field label="Repartidor o transportadora (opcional)"><input autoFocus value={f.carrier} onChange={(e) => setF({ ...f, carrier: e.target.value })} /></Field><Field label="Llega aproximadamente (opcional)"><input type="date" value={f.etaDate} onChange={(e) => setF({ ...f, etaDate: e.target.value })} /></Field>
        <Field label="Mensaje para el cliente (opcional)" span={2}><input value={f.visibleNote} onChange={(e) => setF({ ...f, visibleNote: e.target.value })} /></Field></div></Modal>}
    {form?.kind === 'deliver' && <Modal title={form.o.method === 'pickup' ? 'Confirmar retiro' : 'Confirmar entrega'} onClose={() => finish(false)} footer={<><button onClick={() => finish(false)}>Cancelar</button><button className="primary" disabled={busy || !f.receivedBy?.trim()} onClick={() => submit({ receivedBy: f.receivedBy })}>{busy ? 'Guardando…' : 'Confirmar'}</button></>}>
      {cod && <div className="warnbox">Pago contra entrega: se registra el cobro de <b>{gs(form.o.total)}</b> en efectivo en tu caja abierta.</div>}
      <Field label={form.o.method === 'pickup' ? '¿Quién retiró?' : '¿Quién recibió?'}><input autoFocus value={f.receivedBy ?? ''} onChange={(e) => setF({ ...f, receivedBy: e.target.value })} /></Field>
      <p className="muted">Después de confirmar no se puede volver atrás.</p></Modal>}
    {undo && <div className="wa-undo" role="status"><span><b>{undo.name}</b> pasó a <b>{undo.to}</b>{undo.message && <small>El mensaje al cliente sale en unos segundos</small>}</span><button className="small" disabled={busy} onClick={async () => { const u = undo; setUndo(null); await run(u.run, u.message ? 'Deshecho: el mensaje no salió' : 'Movimiento deshecho') }}>Deshacer</button><i style={{ animationDuration: UNDO_MS + 'ms' }} /></div>}
  </>
  return { next, moveTo, forms, busy, setUndo }
}
export type Moves = ReturnType<typeof useOrderMoves>

// ---------------------------------------------------------------- Tarjeta
type Tag = { id: string; name: string; color: string }
type Meta = { tags: Tag[]; staff: { id: number; name: string }[] }
const nameOf = (c: any): string => c.order?.customer ?? c.conversation?.name ?? showPhone(c.conversation?.phone)
// Cuánto hace que alguien espera algo de nosotros: una respuesta o que se atienda su pedido.
function waiting(c: any): { m: number; label: string } | null {
  const v = c.conversation
  if (c.closed) return null
  if (v?.last_direction === 'incoming' || (v?.unread > 0 && v.last_in_at)) { const m = mins(v.last_in_at ?? v.last_at); return { m, label: `Sin responder · ${span(m)}` } }
  if (c.order && c.base === 'waiting') { const m = mins(c.order.created_at); return { m, label: `Sin atender · ${span(m)}` } }
  return null
}

function CardBody({ c, meta, moves, onOpen, onEdit, onStar, handle }: { c: any; meta?: Meta; moves: Moves; onOpen?: () => void; onEdit?: () => void; onStar?: () => void; handle?: any }) {
  const o = c.order, v = c.conversation, name = nameOf(c)
  const next = o && moves.next({ ...o, column: c.column }), w = waiting(c)
  const tags = (c.tags as string[]).map((t) => meta?.tags.find((x) => x.id === t)).filter(Boolean) as Tag[]
  return <>
    <div className="wa-card-head">
      <Avatar name={name} id={v?.id} v={v?.avatar} size="sm" />
      <span className="wa-card-name"><b>{name}</b><small>{o ? `${o.number} · ${o.units} ${o.units === 1 ? 'artículo' : 'artículos'}` : showPhone(v?.phone)}</small></span>
      {v?.unread > 0 && <span className="wa-unread" title="Mensajes sin leer">{v.unread}</span>}
      <button className={'wa-ico star' + (c.star ? ' on' : '')} aria-pressed={c.star} aria-label={c.star ? 'Quitar destacado' : 'Destacar'} title={c.star ? 'Quitar destacado' : 'Destacar'} onClick={onStar}>{c.star ? '★' : '☆'}</button>
    </div>
    <button className="wa-card-open" onClick={onOpen} aria-label={`Abrir ${o ? 'pedido ' + o.number + ' de ' : 'chat de '}${name}`}>
      {o ? <><b className="wa-total">{gs(o.total)}</b>
        <span className="wa-card-tags"><span className={'pill ' + PAY[o.payment_status]?.[1]}>{o.payment_method === 'cod' && o.payment_status === 'pending' ? 'Paga al recibir' : PAY[o.payment_status]?.[0]}</span><span className="pill">{o.method === 'pickup' ? 'Retira' : o.city ?? 'Delivery'}</span>{o.stage === 'ready_to_ship' && <span className="pill ok">Listo para envío</span>}{(o.exception || o.cancel_requested || o.delivery_status === 'incident') && <span className="pill bad">{o.cancel_requested ? 'Pide cancelar' : 'Atención'}</span>}</span></> : <span className="wa-card-tags"><span className="pill">Consulta</span></span>}
      {tags.length > 0 && <span className="wa-card-tags">{tags.map((t) => <span key={t.id} className="wa-tag" style={{ '--t': t.color } as CSSProperties}>{t.name}</span>)}</span>}
      {/* siempre ocupa un renglón: si apareciera al llegar un mensaje, correría las tarjetas de abajo justo al ir a tocarlas */}
      <span className="wa-card-msg">{v?.last_text ? (v.last_direction === 'outgoing' ? 'Vos: ' : '') + v.last_text : 'Sin mensajes todavía'}</span>
    </button>
    <div className="wa-card-foot">{w ? <span className={'wa-wait ' + (w.m >= 60 ? 'late' : w.m >= 15 ? 'soon' : 'good')} title={w.label} aria-label={w.label}>⏱ {span(w.m)}</span> : <small>{ago(c.at)}</small>}
      <span className="wa-card-acts">{c.assigned && <Avatar name={c.assigned.name} size="xs" title={`A cargo de ${c.assigned.name}`} />}
        <button className="wa-ico" aria-label={`Organizar tarjeta de ${name}`} title="Etiquetas, responsable y mover" onClick={onEdit}>⋯</button>
        <button className="wa-ico grip" aria-label={`Arrastrar tarjeta de ${name}`} title="Arrastrar" {...handle}>⠿</button></span></div>
    {next && <button className="small wa-next" disabled={moves.busy} onClick={next.go}>{next.label} →</button>}
  </>
}
const cardClass = (c: any, extra = '') => 'wa-card' + (c.conversation?.unread ? ' unread' : '') + (c.star ? ' star' : '') + extra
function Card({ c, fresh, ...rest }: { c: any; fresh: boolean; meta?: Meta; moves: Moves; onOpen: () => void; onEdit: () => void; onStar: () => void }) {
  const s = useSortable({ id: c.key, data: { col: c.column } })
  return <article ref={s.setNodeRef} {...s.listeners} className={cardClass(c, (s.isDragging ? ' ghost' : '') + (fresh ? ' fresh' : ''))} style={{ transform: CSS.Translate.toString(s.transform), transition: s.transition }}>
    <CardBody c={c} {...rest} handle={{ ref: s.setActivatorNodeRef, ...s.attributes }} />
  </article>
}

function Lane({ col, keys, total, open, onToggle, loading, active, children }: { col: Column; keys: string[]; total: number; open: boolean; onToggle: () => void; loading: boolean; active: boolean; children: ReactNode }) {
  const d = useDroppable({ id: 'col:' + col.id })
  return (
    <section ref={d.setNodeRef} className={'wa-col' + (active ? ' over' : '') + (open ? '' : ' shut')} style={{ '--c': col.color } as CSSProperties} aria-label={col.name}>
      <header><h3>{col.name}</h3><span className="wa-count">{keys.length}</span><button className="wa-ico" aria-expanded={open} aria-label={`${open ? 'Achicar' : 'Abrir'} ${col.name}`} title={open ? 'Achicar columna' : 'Abrir columna'} onClick={onToggle}>{open ? '–' : '+'}</button>
        {open && <small>{total ? gs(total) : HINT[col.base]}{col.sends && <span title="Al llegar acá, el cliente recibe un mensaje"> · 💬 avisa</span>}</small>}</header>
      {open && <SortableContext items={keys} strategy={verticalListSortingStrategy}><div className="wa-list">{children}{!keys.length && <p className="wa-empty">{loading ? 'Cargando…' : 'Soltá una tarjeta acá'}</p>}</div></SortableContext>}
    </section>
  )
}

// Con el puntero sobre una tarjeta cuenta esa; en un hueco, la más cercana de la columna; debajo de todas, el final.
const collide: CollisionDetection = (a) => {
  const hits = pointerWithin(a)
  const card = hits.find((h) => !String(h.id).startsWith('col:'))
  if (card) return [card]
  const col = hits[0]
  if (!col) return a.pointerCoordinates ? [] : closestCorners(a)
  const inside = a.droppableContainers.filter((c) => 'col:' + c.data.current?.col === col.id && c.id !== a.active.id)
  const bottom = Math.max(...inside.map((c) => a.droppableRects.get(c.id)?.bottom ?? 0))
  const near = inside.length && a.pointerCoordinates!.y < bottom ? closestCenter({ ...a, droppableContainers: inside }) : []
  return near.length ? [near[0]] : [col]
}

function EditCard({ c, meta, moves, admin, cols, onHide, onClose, onMove, save, reloadMeta }: { c: any; meta: Meta; moves: Moves; admin: boolean; cols: Column[]; onHide: () => void; onClose: () => void; onMove: (to: string) => void; save: (b: any) => void; reloadMeta: () => void }) {
  const { toast } = useApp()
  const [edit, setEdit] = useState<Tag[] | null>(null)
  const has = (t: string) => c.tags.includes(t)
  const saveTags = async () => { try { await api('/whatsapp/board/tags', { method: 'PUT', body: { tags: edit!.filter((t) => t.name.trim()) } }); setEdit(null); reloadMeta() } catch (e: any) { toast(e.message, true) } }
  return (
    <Modal title={nameOf(c)} onClose={onClose} headExtra={c.order && <span className="muted">{c.order.number}</span>}>
      <div className="stack wa-edit">
        <div><h4>Mover a</h4><div className="wa-chips">{cols.map((x) => <button key={x.id} className={'small' + (x.id === c.column ? ' primary' : '')} disabled={x.id === c.column || moves.busy} onClick={() => { onClose(); onMove(x.id) }}>{x.name}</button>)}</div></div>
        <div><h4>Etiquetas</h4>{edit ? <div className="stack">{edit.map((t, i) => <div className="row" key={t.id}><input type="color" aria-label="Color" value={t.color} onChange={(e) => setEdit(edit.map((x, n) => (n === i ? { ...x, color: e.target.value } : x)))} /><input aria-label="Nombre de la etiqueta" maxLength={24} value={t.name} onChange={(e) => setEdit(edit.map((x, n) => (n === i ? { ...x, name: e.target.value } : x)))} /><button className="small" onClick={() => setEdit(edit.filter((_, n) => n !== i))}>Quitar</button></div>)}
            <div className="row"><button className="small" disabled={edit.length >= 20} onClick={() => setEdit([...edit, { id: 't' + Date.now(), name: '', color: '#2f7bd9' }])}>Agregar etiqueta</button><button className="small primary" onClick={saveTags}>Guardar etiquetas</button><button className="small" onClick={() => setEdit(null)}>Cancelar</button></div></div>
          : <div className="wa-chips">{meta.tags.map((t) => <button key={t.id} className={'wa-tag pick' + (has(t.id) ? ' on' : '')} style={{ '--t': t.color } as CSSProperties} aria-pressed={has(t.id)} onClick={() => save({ tags: has(t.id) ? c.tags.filter((x: string) => x !== t.id) : [...c.tags, t.id] })}>{t.name}</button>)}{admin && <button className="small" onClick={() => setEdit(meta.tags)}>Editar etiquetas</button>}</div>}</div>
        <label>Responsable<select value={c.assigned?.id ?? ''} onChange={(e) => save({ assignedTo: Number(e.target.value) || null })}><option value="">Sin asignar</option>{meta.staff.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label>
        {(c.kind === 'chat' || c.closed) && <div><button className="small" onClick={() => { onClose(); onHide() }}>Quitar del tablero</button> <small className="muted">{c.kind === 'chat' ? 'El chat sigue en «Conversaciones» y vuelve si te escribe.' : 'El pedido sigue en «Pedidos en línea».'}</small></div>}
      </div>
    </Modal>
  )
}

let audio: AudioContext | null = null
function ding() {
  try {
    audio ??= new AudioContext()
    const t = audio.currentTime, g = audio.createGain(); g.connect(audio.destination)
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.18, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.6)
    ;[880, 1318].forEach((hz, i) => { const o = audio!.createOscillator(); o.frequency.value = hz; o.connect(g); o.start(t + i * 0.12); o.stop(t + 0.6) })
  } catch { /* el navegador no deja sonar hasta que se toque la página */ }
}

// ---------------------------------------------------------------- Tablero
type Lanes = Record<string, string[]>
const NONE: Column[] = []
function CleanBoard({ cols, cards, onClose, onDone }: { cols: Column[]; cards: any[]; onClose: () => void; onDone: () => void }) {
  const { toast } = useApp()
  const [pick, setPick] = useState(() => cols.filter((c) => c.base === 'done' || c.base === 'cancelled').map((c) => c.id))
  const [busy, setBusy] = useState(false)
  const count = (id: string) => cards.filter((c) => c.column === id && (c.kind === 'order' ? c.closed : !c.conversation.unread)).length
  const total = pick.reduce((t, id) => t + count(id), 0)
  const go = async () => { setBusy(true); try { const r = await api('/whatsapp/board/clean', { body: { columns: pick } }); toast(`Listo: ${r.hidden} ${r.hidden === 1 ? 'tarjeta quitada' : 'tarjetas quitadas'}`); onDone(); onClose() } catch (e: any) { toast(e.message, true) } finally { setBusy(false) } }
  return <Modal title="Limpiar el tablero" onClose={onClose} footer={<><button onClick={onClose}>Cancelar</button><button className="primary" disabled={busy || !total} onClick={go}>Quitar {total} {total === 1 ? 'tarjeta' : 'tarjetas'}</button></>}>
    <div className="stack"><p>Elegí las columnas. Los pedidos en curso y los mensajes sin leer no se tocan.</p>
      {cols.map((c) => <label key={c.id} className="wa-toggle"><input type="checkbox" checked={pick.includes(c.id)} onChange={() => setPick(pick.includes(c.id) ? pick.filter((x) => x !== c.id) : [...pick, c.id])} /><span><b>{c.name}</b><small>{count(c.id)} para quitar</small></span></label>)}
      <p className="muted">No se borra nada: los pedidos siguen en «Pedidos en línea» y los chats en «Conversaciones».</p></div></Modal>
}
export function Board({ board, moves, admin, onOpen, reload }: { board: any; moves: Moves; admin: boolean; onOpen: (t: { chat?: number; order?: number }) => void; reload: () => Promise<unknown> | void }) {
  const { toast, user } = useApp()
  const meta = useQuery<Meta>('/whatsapp/board/meta')
  const COLS: Column[] = board?.columns ?? NONE
  const [cleaning, setCleaning] = useState(false)
  const [q, setQ] = useState('')
  const [only, setOnly] = useState<'' | 'order' | 'chat' | 'unread' | 'mine' | 'star'>('')
  const [tag, setTag] = useState('')
  const [shut, setShut] = useStored<string[]>('samantha.wa-columnas', [])
  const [sound, setSound] = useStored('samantha.wa-sonido', true)
  const [active, setActive] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState<Lanes | null>(null) // orden mientras se arrastra y hasta que el servidor lo confirma
  const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 6 } }), useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  // Mientras alguien usa el tablero las tarjetas no cambian de lugar: si un mensaje nuevo las reordenara justo debajo del cursor,
  // se movería o confirmaría el pedido equivocado. Lo nuevo entra al final y se ordena cuando el tablero queda quieto.
  const used = useRef(0), order = useRef<string[]>([])
  const touch = () => { used.current = Date.now() }
  const sorted = useMemo(() => {
    const base = new Map((board?.columns ?? []).map((c: Column) => [c.id, c.base]))
    const list: any[] = (board?.cards ?? []).map((c: any) => { const b = base.get(c.column) as Base; return { ...c, base: b, closed: b === 'done' || b === 'cancelled' } })
    if (Date.now() - used.current < 5000 && order.current.length) {
      const pos = new Map(order.current.map((k, i) => [k, i]))
      list.sort((a, b) => (pos.get(a.key) ?? 1e9) - (pos.get(b.key) ?? 1e9))
    }
    order.current = list.map((c) => c.key)
    return list
  }, [board])
  const byKey = useMemo(() => new Map(sorted.map((c) => [c.key as string, c])), [sorted])
  const lanes = useMemo(() => {
    const s = q.toLowerCase().trim()
    const out = Object.fromEntries(COLS.map((c) => [c.id, [] as string[]])) as Lanes
    for (const c of sorted) {
      if (only === 'unread' ? !c.conversation?.unread : only === 'mine' ? c.assigned?.id !== user?.id : only === 'star' ? !c.star : only && c.kind !== only) continue
      if (tag && !c.tags.includes(tag)) continue
      if (s && ![c.order?.number, c.order?.customer, c.order?.phone, c.conversation?.name, c.conversation?.phone, showPhone(c.conversation?.phone)].some((x) => String(x ?? '').toLowerCase().includes(s))) continue
      out[c.column]?.push(c.key)
    }
    return out
  }, [sorted, q, only, tag])
  const view = draft ?? lanes

  // Lo que acaba de entrar (pedido o mensaje) se ilumina y suena.
  const seen = useRef<Map<string, number> | null>(null)
  const [fresh, setFresh] = useState<string[]>([])
  useEffect(() => {
    if (!board) return
    const now = new Map<string, number>(board.cards.map((c: any) => [c.key, c.conversation?.unread ?? 0]))
    const news = seen.current ? [...now].filter(([k, n]) => (seen.current!.has(k) ? n > seen.current!.get(k)! : n > 0 || byKey.get(k)?.base === 'waiting')).map(([k]) => k) : []
    seen.current = now
    if (!news.length) return
    setFresh(news); if (sound) ding()
    const t = setTimeout(() => setFresh([]), 4000); return () => clearTimeout(t)
  }, [board])

  const laneOf = (id: unknown, l: Lanes): string | null => { const s = String(id); return s.startsWith('col:') ? s.slice(4) : COLS.find((c) => l[c.id]?.includes(s))?.id ?? null }
  const over = active && draft ? laneOf(active, draft) : null
  const onOver = ({ active: a, over: o }: DragOverEvent) => {
    if (!o) return
    setDraft((d) => {
      if (!d) return d
      const key = String(a.id), from = laneOf(key, d), to = laneOf(o.id, d)
      if (!from || !to || from === to) return d
      const i = d[to].indexOf(String(o.id)), dest = [...d[to]]
      dest.splice(i < 0 ? dest.length : i, 0, key)
      return { ...d, [from]: d[from].filter((k) => k !== key), [to]: dest }
    })
  }
  const put = (key: string, body: any) => api('/whatsapp/cards/' + key, { method: 'PUT', body })
  const place = (list: string[], key: string) => {
    const i = list.indexOf(key), up = byKey.get(list[i - 1])?.pos, down = byKey.get(list[i + 1])?.pos
    return up != null && down != null ? (up + down) / 2 : up != null ? up - 1 : down != null ? down + 1 : Date.now() / 1000
  }
  const commit = async (key: string, to: string, l: Lanes) => {
    const c = byKey.get(key)
    if (!c) return setDraft(null)
    setDraft(l); order.current = COLS.flatMap((x) => l[x.id]).concat(order.current.filter((k) => !COLS.some((x) => l[x.id].includes(k)))); touch()
    const pos = place(l[to], key)
    try {
      if (c.kind === 'chat') {
        const r = await put(key, { pos, ...(c.column !== to ? { stage: to } : {}) })
        if (c.column !== to) moves.setUndo({ name: nameOf(c), to: COLS.find((x) => x.id === to)?.name ?? '', message: !!r.message, run: () => put(key, { stage: c.column, undo: true, ...(r.message ? { dropMessage: r.message } : {}) }) })
      }
      else if (c.column === to || (await moves.moveTo({ ...c.order, column: c.column }, to))) await put(key, { pos })
    } catch (e: any) { toast(e.message, true) }
    await reload(); setDraft(null)
  }
  const onEnd = ({ active: a, over: o }: DragEndEvent) => {
    setActive(null)
    const key = String(a.id), d = draft
    if (!d || !o) return setDraft(null)
    const to = laneOf(key, d)!
    const i = d[to].indexOf(key), j = String(o.id).startsWith('col:') ? d[to].length - 1 : d[to].indexOf(String(o.id))
    const l = j >= 0 && i !== j ? { ...d, [to]: arrayMove(d[to], i, j) } : d
    if (byKey.get(key)?.column === to && l[to].join() === lanes[to].join()) return setDraft(null)
    commit(key, to, l)
  }
  const edit = async (key: string, body: any) => { try { await put(key, body) } catch (e: any) { toast(e.message, true) } reload() }
  const moveKey = (key: string, to: string) => { const l = Object.fromEntries(COLS.map((x) => [x.id, lanes[x.id].filter((k) => k !== key)])) as Lanes; l[to] = [key, ...l[to]]; commit(key, to, l) }

  const n = (...b: Base[]) => sorted.filter((c) => c.kind === 'order' && b.includes(c.base)).length
  const unanswered = sorted.filter((c) => !c.closed && c.conversation?.last_direction === 'incoming')
  const oldest = Math.max(0, ...unanswered.map((c) => mins(c.conversation.last_in_at)))
  const drag = active ? byKey.get(active) : null, cur = editing ? byKey.get(editing) : null
  const label = (id: unknown) => { const c = byKey.get(String(id)); return c ? nameOf(c) : 'la tarjeta' }
  const where = (id: unknown) => COLS.find((c) => c.id === laneOf(id, view))?.name ?? ''
  return (
    <>
      <div className="grid cols-4 wa-kpis">
        <Kpi label="Pedidos de hoy" value={board?.kpis.today ?? '…'} sub={board ? gs(board.kpis.todayTotal) : ''} />
        <Kpi label="Pedidos por atender" value={board ? n('waiting', 'pending') : '…'} sub={board ? `${n('processing')} en preparación` : ''} tone={n('waiting') ? 'warn' : undefined} />
        <Kpi label="Esperan respuesta" value={board ? unanswered.length : '…'} sub={unanswered.length ? `el más antiguo, hace ${span(oldest)}` : 'Todo contestado'} tone={oldest >= 60 ? 'bad' : unanswered.length ? 'warn' : undefined} />
        <Kpi label="En camino o por retirar" value={board ? n('sent') : '…'} sub={board ? `${n('done')} completados en 7 días` : ''} />
      </div>
      <div className="wa-bar"><input type="search" placeholder="Buscar por nombre, teléfono o pedido…" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="wa-chips">{([['', 'Todo'], ['order', 'Pedidos'], ['chat', 'Consultas'], ['unread', 'Sin leer'], ['mine', 'A mi cargo'], ['star', '★ Destacados']] as const).map(([k, l]) => <button key={k} className={'small' + (only === k ? ' primary' : '')} aria-pressed={only === k} onClick={() => setOnly(k)}>{l}</button>)}</div>
        <select className="wa-tagsel" aria-label="Filtrar por etiqueta" value={tag} onChange={(e) => setTag(e.target.value)}><option value="">Todas las etiquetas</option>{meta.data?.tags.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
        <button className={'small wa-sound' + (sound ? ' on' : '')} aria-pressed={sound} onClick={() => { setSound(!sound); if (!sound) ding() }}>{sound ? '🔔 Sonido activado' : '🔕 Sin sonido'}</button><button className="small" onClick={() => setCleaning(true)}>🧹 Limpiar</button></div>
      <DndContext sensors={sensors} collisionDetection={collide}
        accessibility={{ screenReaderInstructions: { draggable: 'Apretá espacio para levantar la tarjeta, las flechas para moverla y espacio para soltarla. Escape cancela.' }, announcements: { onDragStart: ({ active: a }) => `Levantaste la tarjeta de ${label(a.id)}`, onDragOver: ({ active: a }) => `Está en ${where(a.id)}`, onDragEnd: ({ active: a }) => `Soltaste la tarjeta de ${label(a.id)} en ${where(a.id)}`, onDragCancel: () => 'Movimiento cancelado' } }}
        onDragStart={({ active: a }) => { setActive(String(a.id)); setDraft(lanes) }} onDragOver={onOver} onDragEnd={onEnd} onDragCancel={() => { setActive(null); setDraft(null) }}>
        <div className={'wa-board' + (active ? ' dragging' : '')} style={{ '--cols': COLS.map((c) => (shut.includes(c.id) ? '58px' : 'var(--col)')).join(' ') } as CSSProperties} onPointerMove={touch} onPointerDown={touch} onScrollCapture={touch} onFocusCapture={touch}>
          {COLS.map((col) => (
            <Lane key={col.id} col={col} keys={view[col.id] ?? []} loading={!board} active={over === col.id} open={!shut.includes(col.id)} onToggle={() => setShut(shut.includes(col.id) ? shut.filter((x) => x !== col.id) : [...shut, col.id])} total={(view[col.id] ?? []).reduce((t, k) => t + (byKey.get(k)?.order?.total ?? 0), 0)}>
              {(view[col.id] ?? []).map((k) => { const c = byKey.get(k); return c && <Card key={k} c={c} fresh={fresh.includes(k)} meta={meta.data ?? undefined} moves={moves} onStar={() => edit(k, { star: !c.star })} onEdit={() => setEditing(k)} onOpen={() => onOpen(c.kind === 'order' ? { order: c.order.id } : { chat: c.conversation.id })} /> })}
            </Lane>))}
        </div>
        <DragOverlay>{drag && <article className={cardClass(drag, ' lifted')}><CardBody c={drag} meta={meta.data ?? undefined} moves={moves} /></article>}</DragOverlay>
      </DndContext>
      {cur && meta.data && <EditCard c={cur} cols={COLS} onHide={() => edit(cur.key, { hidden: true })} meta={meta.data} moves={moves} admin={admin} onClose={() => setEditing(null)} onMove={(to) => moveKey(cur.key, to)} save={(b) => edit(cur.key, b)} reloadMeta={meta.reload} />}
      {cleaning && <CleanBoard cols={COLS} cards={sorted} onClose={() => setCleaning(false)} onDone={reload} />}
    </>
  )
}
