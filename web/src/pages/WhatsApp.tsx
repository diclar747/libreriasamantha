import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ADMIN_ROLES, api, useApp } from '../api'
import { Field, Tabs, useAsk, useQuery } from '../ui'
import { OrderDetail } from './Orders'
import { Board, showPhone, useOrderMoves, usePoll } from './WhatsAppBoard'
import { Chat, ChatPanel, Conversations, type Target } from './WhatsAppChat'
import { BoardConfig } from './WhatsAppColumns'
import { MessageReport } from './WhatsAppReport'

type Tab = 'tablero' | 'chats' | 'reporte' | 'columnas' | 'conexion'
const TABS: Tab[] = ['tablero', 'chats', 'reporte', 'columnas', 'conexion']

// ---------------------------------------------------------------- Conexión
const TOGGLES: [string, string, string][] = [
  ['notifyOwner', 'Avisarme cada pedido nuevo', 'El pedido completo llega al teléfono de avisos apenas el cliente lo confirma.'],
  ['storeRedirect', 'Abrir el WhatsApp del cliente al confirmar', 'La tienda le abre WhatsApp con el pedido escrito para que lo mande a tu número.'],
  ['notifyCustomers', 'Avisarle al cliente cómo va su pedido', 'El pedido completo al comprar y un mensaje en cada paso. Los textos se cambian en «Columnas y mensajes».'],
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
  const tab = TABS.find((t) => t === sp.get('ver')) ?? 'tablero'
  const [target, setTarget] = useState<Target | null>(() => (Number(sp.get('chat')) ? { chat: Number(sp.get('chat')) } : Number(sp.get('pedido')) ? { order: Number(sp.get('pedido')) } : null))
  const [sel, setSel] = useState<number | null>(null)
  const [orderId, setOrderId] = useState<number | null>(null)
  const st = useQuery<any>('/whatsapp/status')
  const board = useQuery<any>('/whatsapp/board')
  const reload = () => { board.reload() }
  usePoll(reload, 5000)
  usePoll(st.reload, tab === 'conexion' ? 5000 : 30_000)
  // Un aviso de la campanita con esta pantalla ya abierta cambia la dirección, no la vuelve a montar.
  useEffect(() => { const c = Number(sp.get('chat')), p = Number(sp.get('pedido')); if (c || p) { setTarget(c ? { chat: c } : { order: p }); setSp({}, { replace: true }) } }, [sp])
  const moves = useOrderMoves(board.reload, setOrderId, board.data?.columns ?? [])
  const s = st.data
  const shared = { moves, onOrder: setOrderId, onChange: reload, connected: !!s?.connected }
  return (
    <>
      {tab !== 'chats' && <div className="head"><div><h1>WhatsApp</h1><span className="muted">Pedidos, chats y mensajes de tu número en un solo lugar.</span></div>
        {s && <span style={{ justifySelf: 'start' }} className={'pill ' + (s.connected ? 'ok' : s.configured ? 'bad' : 'warn')}>{s.connected ? `Conectado · ${showPhone(s.number)}` : s.configured ? 'Desconectado' : 'Sin conectar'}</span>}</div>}
      {s && !s.connected && tab !== 'conexion' && <div className="warnbox wa-off">{s.configured ? s.error ?? 'WhatsApp está desconectado: los mensajes no salen ni llegan.' : 'Todavía no conectaste WhatsApp. El tablero ya muestra los pedidos de la tienda; al conectarlo se suman los chats.'} {admin ? <button className="small primary" onClick={() => setSp({ ver: 'conexion' })}>Conectar</button> : 'Avisale al administrador.'}</div>}
      <Tabs<Tab> tabs={[['tablero', 'Tablero'], ['chats', 'Conversaciones', board.data?.kpis.unread || undefined], ['reporte', 'Reporte'], ...(admin ? [['columnas', 'Columnas y mensajes'], ['conexion', 'Conexión']] as [Tab, string][] : [])]} value={tab} onChange={(t) => setSp(t === 'tablero' ? {} : { ver: t })} />
      {tab === 'tablero' && <Board board={board.data} moves={moves} admin={admin} onOpen={setTarget} reload={board.reload} />}
      {tab === 'chats' && <Conversations selected={sel} onSelect={setSel} chat={(id) => <Chat key={id} id={id} back onClose={() => setSel(null)} {...shared} />} />}
      {tab === 'reporte' && <MessageReport onOpen={(id) => setTarget({ chat: id })} />}
      {tab === 'columnas' && admin && <BoardConfig onSaved={board.reload} />}
      {tab === 'conexion' && admin && <Connection st={s} reload={st.reload} />}
      {target && <ChatPanel key={`${target.chat}-${target.order}`} target={target} onClose={() => setTarget(null)} {...shared} />}
      {orderId && <OrderDetail id={orderId} onClose={() => setOrderId(null)} onChange={reload} />}
      {moves.forms}
    </>
  )
}
