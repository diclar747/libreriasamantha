import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core'
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { api, useApp } from '../api'
import { Field, useAsk, useQuery } from '../ui'
import { BASES, type Base, type Column } from './WhatsAppBoard'
import { Rich } from './WhatsAppChat'

type Msg = { on: boolean; text: string; pickup: string; chat: string }
type Cfg = Column & { message: Msg }
const BASE: Record<Base, [string, string]> = {
  waiting: ['Pedido recién llegado', 'Sale apenas el cliente hace el pedido en la tienda.'], pending: ['Pedido confirmado', 'Sale al confirmar el pedido.'], processing: ['En preparación', 'Sale al empezar a prepararlo.'],
  sent: ['Enviado o listo para retirar', 'Sale cuando el pedido sale del local o queda listo para retirar.'], done: ['Entregado', 'Registra la entrega y el cobro. No vuelve atrás.'], cancelled: ['Cancelado', 'Cancela el pedido y libera el stock. No vuelve atrás.'],
}
const VAR: Record<string, string> = { nombre: 'Nombre', pedido: 'N.º de pedido', total: 'Total', detalle: 'Pedido completo', enlace: 'Enlace para seguirlo', accion: 'Pagar o seguir', entrega: 'Dirección', envio: 'Repartidor y fecha', motivo: 'Motivo', negocio: 'Tu negocio' }
const SAMPLE: Record<string, string> = { nombre: 'María', pedido: 'P-000123', total: 'Gs. 85.000', detalle: '• 2 × Cuaderno universitario — Gs. 50.000\n• 1 × Cartuchera — Gs. 35.000\n\n*Total: Gs. 85.000*\nEntrega: delivery', enlace: 'https://libreriasamantha.com.py/tienda/pedido/…', accion: '📦 *Seguí tu pedido*', entrega: 'Av. Central 123', envio: 'Lo lleva Juan.', motivo: 'Sin stock', negocio: 'Librería Samantha' }
const fill = (t: string) => t.replace(/\{(\w+)\}/g, (a, k) => SAMPLE[k] ?? a)
const msg = (text: string, pickup = ''): Msg => ({ on: true, text, pickup, chat: '' })
const IDEAS: { name: string; color: string; base: Base; message: Msg }[] = [
  { name: 'Delivery', color: '#b8579a', base: 'sent', message: msg('🛵 {nombre}, el delivery ya salió con tu pedido *{pedido}*. {envio}') },
  { name: 'En camino', color: '#1f86c7', base: 'sent', message: msg('🚚 ¡{nombre}, tu pedido *{pedido}* está en camino! {envio}\n\nSeguilo acá: {enlace}') },
  { name: 'Listo para retirar', color: '#5a8f29', base: 'sent', message: msg('🛍️ ¡{nombre}, tu pedido *{pedido}* ya está listo para retirar en el local!') },
  { name: 'Entregado', color: '#17805a', base: 'done', message: msg('🎉 Entregamos tu pedido *{pedido}*. ¡Gracias por tu compra, {nombre}!') },
  { name: 'Esperando proveedor', color: '#8a6d3b', base: 'processing', message: msg('⏳ {nombre}, estamos esperando un producto de tu pedido *{pedido}*. Te avisamos apenas llegue.') },
  { name: 'Cancelado', color: '#c2413b', base: 'cancelled', message: msg('Tu pedido *{pedido}* fue cancelado. {motivo}\n\nSi tenés alguna duda, respondé este mensaje.') },
]

function Editor({ label, hint, value, vars, onChange }: { label: string; hint?: string; value: string; vars: string[]; onChange: (v: string) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const add = (v: string) => { const el = ref.current!, a = el.selectionStart ?? value.length, b = el.selectionEnd ?? a, t = (a && !/\s/.test(value[a - 1]) ? ' ' : '') + `{${v}}`; onChange(value.slice(0, a) + t + value.slice(b)); setTimeout(() => { el.focus(); el.selectionStart = el.selectionEnd = a + t.length }) }
  return <div className="wa-ed"><Field label={label} hint={hint}><textarea ref={ref} rows={Math.min(9, Math.max(3, value.split('\n').length + 1))} maxLength={2000} value={value} onChange={(e) => onChange(e.target.value)} /></Field>
    <div className="wa-chips">{vars.map((v) => <button key={v} className="wa-var" title={`Agrega {${v}}`} onClick={() => add(v)}>+ {VAR[v] ?? v}</button>)}</div></div>
}
function Item({ c, open, vars, canRemove, onOpen, onChange, onRemove }: { c: Cfg; open: boolean; vars: string[]; canRemove: boolean; onOpen: () => void; onChange: (p: Partial<Cfg>) => void; onRemove: () => void }) {
  const s = useSortable({ id: c.id })
  const m = c.message, set = (p: Partial<Msg>) => onChange({ message: { ...m, ...p } })
  return (
    <article ref={s.setNodeRef} className={'wa-cfg' + (open ? ' open' : '') + (s.isDragging ? ' ghost' : '')} style={{ '--c': c.color, transform: CSS.Translate.toString(s.transform), transition: s.transition } as CSSProperties}>
      <header><button className="wa-ico grip" aria-label={`Mover ${c.name}`} title="Arrastrar para ordenar" ref={s.setActivatorNodeRef} {...s.attributes} {...s.listeners}>⠿</button><i className="wa-dot" />
        <button className="wa-cfg-name" aria-expanded={open} onClick={onOpen}><b>{c.name || 'Sin nombre'}</b><small>{BASE[c.base][0]}</small></button>
        <label className="wa-switch" title={m.on ? 'Manda un mensaje al cliente' : 'No manda nada'}><input type="checkbox" checked={m.on} aria-label={`Mandar mensaje al pasar a ${c.name}`} onChange={(e) => set({ on: e.target.checked })} /><span />{m.on ? 'Avisa' : 'No avisa'}</label></header>
      {open && <div className="wa-cfg-body">
        <div className="wa-cfg-row"><Field label="Nombre"><input maxLength={30} value={c.name} onChange={(e) => onChange({ name: e.target.value })} /></Field><Field label="Color"><input type="color" value={c.color} onChange={(e) => onChange({ color: e.target.value })} /></Field>
          <Field label="Qué significa para el pedido" hint={BASE[c.base][1]}><select value={c.base} onChange={(e) => onChange({ base: e.target.value as Base })}>{BASES.map((b) => <option key={b} value={b}>{BASE[b][0]}</option>)}</select></Field></div>
        {m.on && <div className="wa-cfg-msg"><div className="stack">
          <Editor label="Mensaje al cliente" value={m.text} vars={vars} onChange={(text) => set({ text })} />
          {(c.base === 'sent' || c.base === 'done' || m.pickup) && <Editor label="Si retira en el local" hint="Vacío: se usa el mensaje de arriba." value={m.pickup} vars={vars} onChange={(pickup) => set({ pickup })} />}
          <Editor label="Para consultas sin pedido" hint="Vacío: al mover una consulta a esta columna no se manda nada." value={m.chat} vars={['nombre', 'negocio']} onChange={(chat) => set({ chat })} /></div>
          <div className="wa-sample" aria-label="Así lo ve el cliente"><small>Así lo ve el cliente</small>{[m.text, m.pickup, m.chat].filter((t) => t.trim()).map((t, i) => <div key={i} className="wa-bubble incoming first"><span><Rich text={fill(t)} /></span></div>)}</div></div>}
        <button className="small danger" disabled={!canRemove} title={canRemove ? undefined : 'Tiene que quedar una columna para este paso'} onClick={onRemove}>Quitar columna</button>
      </div>}
    </article>
  )
}

export function BoardConfig({ onSaved }: { onSaved: () => void }) {
  const { toast } = useApp()
  const ask = useAsk()
  const q = useQuery<{ columns: Cfg[]; defaults: Cfg[]; vars: string[] }>('/whatsapp/board/config')
  const [cols, setCols] = useState<Cfg[] | null>(null)
  const [open, setOpen] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (q.data) setCols(q.data.columns) }, [q.data])
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  const dirty = !!cols && !!q.data && JSON.stringify(cols) !== JSON.stringify(q.data.columns)
  useEffect(() => { if (!dirty) return; const stop = (e: BeforeUnloadEvent) => e.preventDefault(); window.addEventListener('beforeunload', stop); return () => window.removeEventListener('beforeunload', stop) }, [dirty])
  if (!cols || !q.data) return <p className="muted">Cargando…</p>
  const add = (x: (typeof IDEAS)[number]) => {
    const id = 'c' + Date.now().toString(36), at = cols.reduce((n, c, i) => (BASES.indexOf(c.base) <= BASES.indexOf(x.base) ? i + 1 : n), 0)
    setCols([...cols.slice(0, at), { ...x, id }, ...cols.slice(at)]); setOpen(id)
  }
  const save = async () => { setBusy(true); try { await api('/whatsapp/board/config', { method: 'PUT', body: { columns: cols.map(({ id, name, color, base, message }) => ({ id, name, color, base, message })) } }); toast('Tablero guardado'); await q.reload(); onSaved() } catch (e: any) { toast(e.message, true) } finally { setBusy(false) } }
  return (
    <div className="stack wa-config">
      <p className="muted">Armá tus columnas y escribí qué mensaje recibe el cliente por WhatsApp cuando su pedido llega a cada una. Si dos columnas significan lo mismo, los pedidos entran solos a la primera y vos los pasás a la otra.</p>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={({ active, over }) => { if (over && over.id !== active.id) setCols(arrayMove(cols, cols.findIndex((c) => c.id === active.id), cols.findIndex((c) => c.id === over.id))) }}>
        <SortableContext items={cols.map((c) => c.id)} strategy={verticalListSortingStrategy}><div className="wa-cfg-list">{cols.map((c) => <Item key={c.id} c={c} vars={q.data!.vars} open={open === c.id} canRemove={c.base === 'cancelled' || cols.filter((x) => x.base === c.base).length > 1} onOpen={() => setOpen(open === c.id ? '' : c.id)} onChange={(p) => setCols(cols.map((x) => (x.id === c.id ? { ...x, ...p } : x)))} onRemove={() => setCols(cols.filter((x) => x.id !== c.id))} />)}</div></SortableContext>
      </DndContext>
      <div className="card stack"><h3>Agregar columna</h3><div className="wa-chips">{IDEAS.filter((x) => !cols.some((c) => c.name.toLowerCase() === x.name.toLowerCase())).map((x) => <button key={x.name} className="small" disabled={cols.length >= 14} onClick={() => add(x)}>+ {x.name}</button>)}<button className="small" disabled={cols.length >= 14} onClick={() => add({ name: 'Nueva columna', color: '#5b6b8c', base: 'processing', message: { on: false, text: '', pickup: '', chat: '' } })}>+ Otra</button></div></div>
      <div className="wa-savebar"><button className="primary" disabled={!dirty || busy} onClick={save}>{busy ? 'Guardando…' : 'Guardar cambios'}</button>{dirty && <button disabled={busy} onClick={() => setCols(q.data!.columns)}>Descartar</button>}<button className="link" onClick={async () => { if (await ask({ title: '¿Volver a las columnas originales?', message: 'Se reemplazan tus columnas y mensajes. No se aplica hasta que toques Guardar.', confirm: 'Volver a las originales' })) setCols(q.data!.defaults) }}>Volver a las originales</button></div>
    </div>
  )
}
