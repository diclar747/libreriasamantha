import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ADMIN_ROLES, api, gs, useApp } from '../api'
import { Modal, fileToBase64, qs, useAsk, useDebounced, useQuery } from '../ui'
import { Avatar, PAY, ago, showPhone, usePoll, type Moves } from './WhatsAppBoard'

const PATHS = {
  search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM15.5 15.5 20 20', clip: 'M20 11.5 12 19.5a5 5 0 0 1-7-7l8.5-8.5a3.4 3.4 0 0 1 4.8 4.8L10 17a1.7 1.7 0 0 1-2.4-2.4L15 7.2',
  smile: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM8.5 14.5a4.4 4.4 0 0 0 7 0M9 9.5v.5M15 9.5v.5', send: 'M4 12 3.5 4.5 21 12 3.5 19.5 4 12Zm0 0h8', info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 11v5M12 7.8v.2',
  calendar: 'M5 5h14v15H5zM5 10h14M9 3v4M15 3v4', back: 'M14.5 5 8 12l6.5 7', close: 'M6 6l12 12M18 6 6 18', down: 'M6 9.5l6 6 6-6', check: 'M5 12.5l4.5 4.5L19 7', trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13',
}
export const Ico = ({ n }: { n: keyof typeof PATHS }) => <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={PATHS[n]} /></svg>
export const contactName = (c: { name?: string | null; phone?: string | null }) => c.name ?? showPhone(c.phone)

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
  if (src && mime.startsWith('image/')) return <a href={src} target="_blank" rel="noreferrer"><img src={src} alt={file.filename ?? 'Foto'} /></a>
  if (src && mime.startsWith('audio/')) return <audio controls src={src} />
  if (src && mime.startsWith('video/')) return <video controls src={src} />
  if (src) return <a className="chip" href={src} download={file.filename ?? 'archivo'}>⬇ Guardar {file.filename ?? 'archivo'}</a>
  return <span className="wa-file"><button className="small" disabled={busy} onClick={load}>{busy ? 'Bajando…' : mime.startsWith('audio/') ? '▶ Escuchar audio' : mime.startsWith('image/') ? 'Ver foto' : mime.startsWith('video/') ? '▶ Ver video' : `📄 ${file?.filename ?? 'Abrir archivo'}`}</button>{err && <small className="err">{err}</small>}</span>
}

const TICK: Record<string, [string, string]> = { queued: ['🕓', 'Esperando para salir'], sent: ['✓', 'Enviado'], delivered: ['✓✓', 'Entregado'], read: ['✓✓', 'Leído'], failed: ['⚠', 'No se envió'] }
export const Tick = ({ s }: { s: string }) => (TICK[s] ? <span className={'wa-tick ' + s} title={TICK[s][1]} aria-label={TICK[s][1]}>{TICK[s][0]}</span> : null)
// WhatsApp marca *negrita*, _cursiva_ y ~tachado~; los enlaces se pueden tocar.
export function Rich({ text }: { text: string }) {
  return <>{text.split(/(https?:\/\/[^\s]+|\*[^*\n]+\*|~[^~\n]+~)/g).map((p, i) => /^https?:/.test(p) ? <a key={i} href={p} target="_blank" rel="noreferrer noopener">{p}</a> : /^\*[^*]+\*$/.test(p) ? <b key={i}>{p.slice(1, -1)}</b> : /^~[^~]+~$/.test(p) ? <s key={i}>{p.slice(1, -1)}</s> : p)}</>
}
const EMOJI = '😀 😊 😉 😍 🤗 🙏 👍 👌 👏 🙌 💪 🎉 ✨ ❤️ 🔥 ✅ ❌ ⚠️ ⏰ 📦 🚚 🛍️ 💳 🧾 📚 ✏️ 📏 🎒 🎁 📍 📞 😅 😢 🤔 👋 🇵🇾'.split(' ')
const ACCEPT = 'image/jpeg,image/png,image/webp,video/mp4,audio/*,application/pdf,.doc,.docx,.xls,.xlsx,.txt'
const QUICK = (o?: any): [string, string][] => [
  ['Saludo', '¡Hola! Gracias por escribir a Librería Samantha. ¿En qué te ayudamos?'],
  ...(o ? [['Recibido', `¡Hola ${o.customer.split(' ')[0]}! Recibimos tu pedido ${o.number} por ${gs(o.total)}. Ya lo estamos revisando.`],
    o.payment_method === 'transfer' && o.payment_status !== 'approved' ? ['Pedir comprobante', `Para confirmar tu pedido ${o.number} falta el comprobante de la transferencia de ${gs(o.total)}. Podés mandarlo por acá.`] : null,
    o.method === 'pickup' ? ['Listo para retirar', `Tu pedido ${o.number} ya está listo para retirar en el local. ¡Te esperamos!`] : ['Confirmar dirección', `¿Nos confirmás la dirección de entrega del pedido ${o.number}?${o.address ? ` Tenemos: ${o.address}${o.city ? ', ' + o.city : ''}.` : ''}`]].filter(Boolean) as [string, string][] : []),
]

type Shared = { moves: Moves; onOrder: (id: number) => void; onChange: () => void; connected: boolean }
export function Chat({ id, orderId, moves, onOrder, onChange, connected, onClose, back }: Shared & { id: number; orderId?: number; onClose: () => void; back?: boolean }) {
  const { toast, user } = useApp()
  const admin = ADMIN_ROLES.includes(user!.role)
  const ask = useAsk()
  const [find, setFind] = useState<{ q: string; date: string } | null>(null)
  const [info, setInfo] = useState(false)
  const [menu, setMenu] = useState<number | null>(null)
  const [emoji, setEmoji] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [thumb, setThumb] = useState('')
  const [drop, setDrop] = useState(false)
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [below, setBelow] = useState(false)
  const fq = useDebounced(find?.q.trim() ?? ''), date = find?.date ?? ''
  const d = useQuery<any>(`/whatsapp/conversations/${id}?` + qs({ q: fq, date }))
  const sendKey = useRef(''), box = useRef<HTMLDivElement>(null), input = useRef<HTMLTextAreaElement>(null), picker = useRef<HTMLInputElement>(null), shown = useRef('')
  usePoll(d.reload, 4000)
  const c = d.data
  const last = c?.messages.at(-1)?.id
  // Al abrir y con cada mensaje nuevo baja al final, salvo que se esté leyendo más arriba.
  useEffect(() => {
    const el = box.current, view = `${fq}|${date}`
    if (!el || !last) return
    if (date && shown.current !== view) el.scrollTo({ top: 0 })
    else if (!date && (shown.current !== view || el.scrollHeight - el.scrollTop - el.clientHeight < 260)) el.scrollTo({ top: el.scrollHeight })
    shown.current = view
  }, [last, c?.messages.length])
  useEffect(() => { if (c?.unread) api(`/whatsapp/conversations/${id}/read`, { method: 'POST' }).then(onChange).catch(() => {}) }, [c?.unread, last])
  useEffect(() => { if (!file?.type.startsWith('image/')) return setThumb(''); const u = URL.createObjectURL(file); setThumb(u); return () => URL.revokeObjectURL(u) }, [file])
  useEffect(() => { if (menu === null) return; const off = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest('.wa-menu, .wa-more')) setMenu(null) }; document.addEventListener('mousedown', off); return () => document.removeEventListener('mousedown', off) }, [menu])
  if (!c) return <p className="wa-empty">Cargando…</p>
  const active = c.orders.filter((o: any) => o.status !== 'cancelled' && o.delivery_status !== 'delivered')
  const o = c.orders.find((x: any) => x.id === orderId) ?? active[0]
  const name = contactName(c), colName = (x: any) => c.columns.find((k: any) => k.id === x.column)?.name ?? x.stage_label
  const act = async (fn: () => Promise<any>, ok?: string) => { try { await fn(); if (ok) toast(ok); return true } catch (e: any) { toast(e.message, true); return false } finally { d.reload(); onChange() } }
  const put = (body: any) => act(() => api(`/whatsapp/conversations/${id}`, { method: 'PUT', body }))
  const change = (t: string) => { setText(t); sendKey.current = '' }
  const attach = (f?: File | null) => { if (!f) return; if (f.size > 25 * 1024 * 1024) return toast('El archivo pesa demasiado: hasta 10 MB', true); setFile(f); sendKey.current = ''; input.current?.focus() }
  const send = async () => {
    if ((!text.trim() && !file) || sending) return
    const draft = text, att = file
    setSending(true)
    sendKey.current ||= `${Date.now()}-${Math.random().toString(36).slice(2)}` // si se corta la conexión, el reintento no lo manda dos veces
    try {
      let f: any
      if (file) { const data = await fileToBase64(file); f = { name: file.name, mime: data.slice(5, data.indexOf(';')).split(',')[0], data } }
      setText(''); setFile(null); setEmoji(false)
      const r = await api(`/whatsapp/conversations/${id}/messages`, { body: { text: draft, key: sendKey.current, ...(f ? { file: f } : {}) } })
      sendKey.current = ''; setFind(null)
      if (r.status !== 'sent') toast(r.error ?? 'Queda en espera y sale solo', r.status === 'failed')
    } catch (e: any) { toast(e.message, true); setText(draft); setFile(att) } finally { setSending(false); await d.reload(); onChange(); box.current?.scrollTo({ top: box.current.scrollHeight }) }
  }
  const removeMsg = async (m: any, all: boolean) => {
    setMenu(null)
    if (await ask({ title: all ? '¿Eliminar para todos?' : '¿Eliminar del sistema?', message: all ? 'Se borra también del teléfono del cliente. No se puede deshacer.' : 'Se borra de este sistema. En los teléfonos el mensaje sigue. No se puede deshacer.', confirm: 'Eliminar', danger: true })) act(() => api(`/whatsapp/messages/${m.id}${all ? '?todos=1' : ''}`, { method: 'DELETE' }), 'Mensaje eliminado')
  }
  const removeChat = async () => {
    if (await ask({ title: `¿Eliminar el chat de ${name}?`, message: 'Se borran del sistema todos sus mensajes. En el teléfono el chat sigue y los pedidos no se tocan. No se puede deshacer.', confirm: 'Eliminar chat', danger: true }) && await act(() => api('/whatsapp/inbox/clean', { body: { action: 'delete', ids: [id] } }), 'Chat eliminado')) onClose()
  }
  const step = o && moves.next(o)
  let day = '', prev = ''
  return (
    <div className={'wa-chat' + (info ? ' with-info' : '')} onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDrop(true) } }} onDragLeave={(e) => { if (e.currentTarget === e.target) setDrop(false) }} onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); setDrop(false); attach(e.dataTransfer.files[0]) } }}>
      <div className="wa-main">
        <header className="wa-top">
          {back && <button className="wa-ico wa-back" aria-label="Volver a los chats" onClick={onClose}><Ico n="back" /></button>}
          <button className="wa-who" onClick={() => setInfo(!info)} title="Ver datos del contacto"><Avatar name={name} id={id} v={c.avatar} /><span><b>{name}</b><small>{c.name ? showPhone(c.phone) : c.last_in_at ? `Escribió ${ago(c.last_in_at)}` : 'Sin nombre guardado'}</small></span></button>
          <button className={'wa-ico' + (find ? ' on' : '')} aria-label="Buscar en el chat" title="Buscar por texto o fecha" onClick={() => setFind(find ? null : { q: '', date: '' })}><Ico n="search" /></button>
          <button className={'wa-ico' + (info ? ' on' : '')} aria-label="Datos del contacto" title="Datos del contacto" aria-expanded={info} onClick={() => setInfo(!info)}><Ico n="info" /></button>
          {!back && <button className="wa-ico" aria-label="Cerrar" onClick={onClose}><Ico n="close" /></button>}
        </header>
        {find && <div className="wa-find"><input autoFocus type="search" placeholder="Buscar en este chat…" value={find.q} onChange={(e) => setFind({ ...find, q: e.target.value })} /><label>Desde el día<input type="date" value={find.date} onChange={(e) => setFind({ ...find, date: e.target.value })} /></label><small className="muted">{fq || date ? `${c.messages.length} ${c.messages.length === 1 ? 'mensaje' : 'mensajes'}` : ''}</small></div>}
        {o && <div className="wa-pin"><button className="link" onClick={() => onOrder(o.id)}>{o.number}</button><span className="pill">{colName(o)}</span><span className={'pill ' + PAY[o.payment_status]?.[1]}>{PAY[o.payment_status]?.[0]}</span><b>{gs(o.total)}</b>{step && <button className="small primary" disabled={moves.busy} onClick={step.go}>{step.label}</button>}</div>}
        <div className="wa-msgs" ref={box} aria-live="polite" onScroll={(e) => { const el = e.currentTarget; setBelow(el.scrollHeight - el.scrollTop - el.clientHeight > 260) }}>
          {c.messages.map((m: any) => {
            const dd = new Date(m.created_at).toLocaleDateString('es-PY', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
            const sep = dd !== day, first = sep || prev !== m.direction; day = dd; prev = m.direction
            const err = m.error ?? (m.status === 'queued' ? m.last_error : null), out = m.direction === 'outgoing', gone = m.type === 'deleted'
            const who = m.user_name ?? (m.from_phone ? 'Desde el teléfono' : m.kind === 'bot' ? 'Asistente' : 'Aviso automático')
            const recent = Date.now() - new Date(m.created_at).getTime() < 48 * 3600_000
            return <div key={m.id} className="wa-row">{sep && <span className="wa-day">{dd}</span>}
              <div className={'wa-bubble ' + m.direction + (first ? ' first' : '') + (gone ? ' gone' : '')}>
                {!gone && m.media?.length > 0 && <Media m={m} />}{gone ? <i>🚫 Mensaje eliminado</i> : m.body ? <span><Rich text={m.body} /></span> : !m.media?.length && <i className="muted">Mensaje que WhatsApp no deja mostrar acá ({m.type})</i>}
                <small>{out && <em>{who}</em>}<time dateTime={m.created_at}>{new Date(m.created_at).toLocaleTimeString('es-PY', { hour: '2-digit', minute: '2-digit' })}</time>{out && !gone && <Tick s={m.status} />}</small>
                {err && <small className="err">{err}</small>}
                {(m.body || admin || out) && <button className="wa-more" aria-label="Opciones del mensaje" aria-expanded={menu === m.id} onClick={() => setMenu(menu === m.id ? null : m.id)}><Ico n="down" /></button>}
                {menu === m.id && <div className="wa-menu" role="menu">{m.body && <button role="menuitem" onClick={() => { navigator.clipboard?.writeText(m.body).then(() => toast('Copiado')).catch(() => toast('No se pudo copiar', true)); setMenu(null) }}>Copiar texto</button>}{out && !gone && recent && <button role="menuitem" onClick={() => removeMsg(m, true)}>Eliminar para todos</button>}{admin && <button role="menuitem" onClick={() => removeMsg(m, false)}>Eliminar del sistema</button>}</div>}
              </div></div>
          })}
          {!c.messages.length && <p className="wa-empty">{fq || date ? 'No hay mensajes con esa búsqueda.' : 'Todavía no hay mensajes con este contacto.'}</p>}
        </div>
        {below && <button className="wa-down" aria-label="Ir al último mensaje" onClick={() => box.current?.scrollTo({ top: box.current.scrollHeight, behavior: 'smooth' })}><Ico n="down" /></button>}
        {drop && <div className="wa-drop">Soltá el archivo para adjuntarlo</div>}
        <div className="wa-compose">
          {!connected && <div className="warnbox">WhatsApp no está conectado: lo que escribas no va a salir hasta conectarlo.</div>}
          {file && <div className="wa-attach">{thumb ? <img src={thumb} alt="" /> : <span>📄</span>}<span><b>{file.name}</b><small>{(file.size / 1024 / 1024).toLocaleString('es-PY', { maximumFractionDigits: 1 })} MB</small></span><button className="wa-ico" aria-label="Quitar archivo" onClick={() => setFile(null)}><Ico n="close" /></button></div>}
          {emoji && <div className="wa-emoji">{EMOJI.map((e) => <button key={e} onClick={() => { change(text + e); input.current?.focus() }}>{e}</button>)}</div>}
          <div className="wa-quick">{QUICK(o).map(([l, t]) => <button key={l} className="small" onClick={() => { change(t); input.current?.focus() }}>{l}</button>)}</div>
          <div className="wa-send">
            <button className={'wa-ico' + (emoji ? ' on' : '')} aria-label="Emojis" aria-expanded={emoji} onClick={() => setEmoji(!emoji)}><Ico n="smile" /></button>
            <button className="wa-ico" aria-label="Adjuntar archivo" title="Foto, video, audio o documento (hasta 10 MB)" onClick={() => picker.current?.click()}><Ico n="clip" /></button>
            <input ref={picker} type="file" hidden accept={ACCEPT} onChange={(e) => { attach(e.target.files?.[0]); e.target.value = '' }} />
            <textarea ref={input} rows={Math.min(6, Math.max(1, text.split('\n').length))} aria-label="Escribir mensaje" placeholder="Escribir un mensaje…" value={text} readOnly={sending} onChange={(e) => change(e.target.value)} onPaste={(e) => { const f = e.clipboardData.files[0]; if (f) { e.preventDefault(); attach(f) } }} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send() } }} />
            <button className="wa-go" aria-label="Enviar" title="Enviar" disabled={(!text.trim() && !file) || sending} onClick={send}><Ico n="send" /></button></div>
        </div>
      </div>
      {info && <aside className="wa-info" aria-label="Datos del contacto">
        <div className="wa-info-top"><button className="wa-ico" aria-label="Cerrar datos" onClick={() => setInfo(false)}><Ico n="close" /></button><Avatar name={name} id={id} v={c.avatar} size="xl" /><b>{name}</b><span className="muted">{showPhone(c.phone)}</span></div>
        <div className="wa-tools">{c.phone && <a className="btn small" href={`https://wa.me/${c.phone}`} target="_blank" rel="noreferrer">Abrir en WhatsApp</a>}
          <button className="small" onClick={async () => { const v = await ask({ title: 'Nombre del contacto', reason: true, label: `Ahora: ${c.name ?? 'sin nombre'}`, confirm: 'Guardar' }); if (v) put({ name: v }) }}>Cambiar nombre</button>
          <button className="small" onClick={async () => { const v = await ask({ title: 'Nota interna', reason: true, label: 'Solo la ve tu equipo', confirm: 'Guardar' }); if (v) put({ note: v }) }}>{c.note ? 'Cambiar nota' : 'Agregar nota'}</button></div>
        {c.note && <div className="warnbox wa-note"><b>Nota:</b> {c.note}{' '}<button className="link" onClick={() => put({ note: '' })}>Quitar</button></div>}
        {!active.length && <label>Columna del tablero<select value={c.stage} onChange={(e) => act(() => api('/whatsapp/cards/c' + id, { method: 'PUT', body: { stage: e.target.value } }))}>{c.columns.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>}
        <div><h4>Pedidos</h4>{c.orders.map((x: any) => <button key={x.id} className="wa-order" onClick={() => onOrder(x.id)}><span><b>{x.number}</b><b>{gs(x.total)}</b></span><small>{colName(x)} · {(x.items ?? []).slice(0, 3).map((i: any) => `${i.qty} × ${i.name}`).join(', ')}{x.items?.length > 3 ? '…' : ''}</small></button>)}{!c.orders.length && <p className="muted">Todavía no compró en la tienda.</p>}</div>
        <div className="wa-tools"><button className="small" onClick={() => put({ archived: !c.archived })}>{c.archived ? 'Desarchivar' : 'Archivar chat'}</button>{admin && <button className="small danger" onClick={removeChat}>Eliminar chat</button>}</div>
      </aside>}
    </div>
  )
}

export type Target = { chat?: number; order?: number }
export function ChatPanel({ target, onClose, ...rest }: Shared & { target: Target; onClose: () => void }) {
  const [id, setId] = useState<number | null>(target.chat ?? null)
  const [err, setErr] = useState('')
  useEffect(() => { if (!target.chat && target.order) api(`/whatsapp/orders/${target.order}/conversation`, { method: 'POST' }).then((r) => setId(r.id)).catch((e) => setErr(e.message)) }, [target.order])
  return (
    <Modal side className={'wa-panel' + (id ? ' chat' : '')} title="WhatsApp" onClose={onClose}>
      {id ? <Chat id={id} orderId={target.order} onClose={onClose} {...rest} /> : err ? <div className="stack"><div className="errbox">{err}</div><button className="primary" onClick={() => rest.onOrder(target.order!)}>Ver el pedido</button></div> : <p className="muted">Cargando…</p>}
    </Modal>
  )
}

function CleanInbox({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { toast, user } = useApp()
  const ask = useAsk()
  const [action, setAction] = useState<'read' | 'archive' | 'delete'>('archive')
  const [days, setDays] = useState(30)
  const [busy, setBusy] = useState(false)
  const OPT = [['read', 'Marcar como leídos', 'Los chats quedan donde están, sin el número verde.'], ['archive', 'Archivar', 'Salen de la bandeja y quedan en «Archivados». Vuelven si te escriben.'], ...(ADMIN_ROLES.includes(user!.role) ? [['delete', 'Eliminar del sistema', 'Se borran los mensajes guardados acá. En el teléfono siguen. No se puede deshacer.']] : [])] as ['read' | 'archive' | 'delete', string, string][]
  const go = async () => {
    if (action === 'delete' && !(await ask({ title: days ? `¿Eliminar los chats sin movimiento hace más de ${days} días?` : '¿Eliminar TODOS los chats?', message: 'Se borran del sistema con todos sus mensajes y dejan de contar en el reporte. En el teléfono siguen. No se puede deshacer.', confirm: 'Eliminar', danger: true }))) return
    setBusy(true)
    try { const r = await api('/whatsapp/inbox/clean', { body: { action, olderThan: days } }); toast(r.count ? `Listo: ${r.count} ${r.count === 1 ? 'chat' : 'chats'}` : 'No había chats para limpiar'); onDone(); onClose() } catch (e: any) { toast(e.message, true) } finally { setBusy(false) }
  }
  return (
    <Modal title="Limpiar la bandeja" onClose={onClose} footer={<><button onClick={onClose}>Cancelar</button><button className={action === 'delete' ? 'danger' : 'primary'} disabled={busy} onClick={go}>{OPT.find((x) => x[0] === action)![1]}</button></>}>
      <div className="stack">{OPT.map(([k, l, h]) => <label key={k} className="wa-toggle"><input type="radio" name="limpiar" checked={action === k} onChange={() => setAction(k)} /><span><b>{l}</b><small>{h}</small></span></label>)}
        <label>¿Cuáles?<select value={days} onChange={(e) => setDays(Number(e.target.value))}><option value={7}>Sin movimiento hace más de 7 días</option><option value={30}>Sin movimiento hace más de 30 días</option><option value={90}>Sin movimiento hace más de 90 días</option><option value={0}>Todos los chats</option></select></label></div>
    </Modal>
  )
}

export function Conversations({ selected, onSelect, chat }: { selected: number | null; onSelect: (id: number | null) => void; chat: (id: number) => ReactNode }) {
  const [q, setQ] = useState('')
  const [view, setView] = useState<'' | 'unread' | 'archived'>('')
  const [dates, setDates] = useState<{ from: string; to: string } | null>(null)
  const [cleaning, setCleaning] = useState(false)
  const dq = useDebounced(q)
  const list = useQuery<any[]>('/whatsapp/conversations?' + qs({ q: dq.trim(), unread: view === 'unread', archived: view === 'archived', from: dates?.from, to: dates?.to }))
  usePoll(list.reload, 5000)
  return (
    <div className={'wa-inbox' + (selected ? ' open' : '')}>
      <aside><div className="wa-inbox-head">
        <div className="wa-inbox-bar"><h2>Chats</h2><button className={'wa-ico' + (dates ? ' on' : '')} aria-label="Filtrar por fecha" title="Filtrar por fecha" aria-expanded={!!dates} onClick={() => setDates(dates ? null : { from: '', to: '' })}><Ico n="calendar" /></button><button className="wa-ico" aria-label="Limpiar la bandeja" title="Limpiar la bandeja" onClick={() => setCleaning(true)}><Ico n="trash" /></button></div>
        <label className="wa-searchbox"><Ico n="search" /><input type="search" aria-label="Buscar chat" placeholder="Buscar nombre, teléfono o mensaje…" value={q} onChange={(e) => setQ(e.target.value)} /></label>
        {dates && <div className="wa-dates"><label>Desde<input type="date" max={dates.to || undefined} value={dates.from} onChange={(e) => setDates({ ...dates, from: e.target.value })} /></label><label>Hasta<input type="date" min={dates.from || undefined} value={dates.to} onChange={(e) => setDates({ ...dates, to: e.target.value })} /></label></div>}
        <div className="wa-chips">{([['', 'Todos'], ['unread', 'Sin leer'], ['archived', 'Archivados']] as const).map(([k, l]) => <button key={k} className={'wa-chip' + (view === k ? ' on' : '')} aria-pressed={view === k} onClick={() => setView(k)}>{l}</button>)}</div></div>
        <div className="wa-inbox-list">{(list.data ?? []).map((c) => { const name = contactName(c); return (
          <button key={c.id} className={'wa-item' + (c.id === selected ? ' on' : '') + (c.unread ? ' unread' : '')} onClick={() => onSelect(c.id)}><Avatar name={name} id={c.id} v={c.avatar} /><span className="wa-item-main"><span><b>{name}</b><small>{ago(c.last_at)}</small></span><span><span className="wa-item-msg">{c.last_direction === 'outgoing' && <Tick s={c.last_status} />} {c.last_text ?? 'Sin mensajes'}</span>{c.unread > 0 && <span className="wa-unread">{c.unread}</span>}</span>{c.order_number && <small className="wa-item-order">🧾 {c.order_number}</small>}</span></button>) })}
          {list.data && !list.data.length && <p className="wa-empty">{q || view || dates?.from || dates?.to ? 'Sin resultados.' : 'Todavía no hay chats. Cuando alguien escriba al WhatsApp conectado, aparece acá.'}</p>}</div></aside>
      <section>{selected ? chat(selected) : <div className="wa-blank"><span aria-hidden>💬</span><b>Tus conversaciones</b><p>Elegí un chat para leerlo y contestar. Lo que contestes desde el teléfono también aparece acá.</p></div>}</section>
      {cleaning && <CleanInbox onClose={() => setCleaning(false)} onDone={() => { onSelect(null); list.reload() }} />}
    </div>
  )
}
