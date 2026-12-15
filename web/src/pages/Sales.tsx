import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api, downloadKudePdf, gs, openKude, paymentMethodLabel, useApp } from '../api'
import ReceptorPicker from '../components/ReceptorPicker'
import { EmptyRow, Field, fmtDateTime, Modal, Pager, qs, Status, useAsk, useDebounced, useQuery, NumInput } from '../ui'

function SaleDetail({ id, onClose, onChange }: { id: number; onClose: () => void; onChange: () => void }) {
  const { user, toast } = useApp()
  const ask = useAsk()
  const d = useQuery<any>(`/sales/${id}`)
  const [ret, setRet] = useState<any>(null)
  const [billing, setBilling] = useState(false)
  const [billBusy, setBillBusy] = useState(false)
  const [col, setCol] = useState<{ amount: number; method: string; reference: string } | null>(null)
  const [colBusy, setColBusy] = useState(false)
  const s = d.data
  const canVoid = ['owner', 'admin'].includes(user!.role)
  if (!s) return <Modal side title="Venta" onClose={onClose}><p className="muted">Cargando…</p></Modal>
  async function doVoid() {
    const reason = await ask({ title: `Anular la venta ${s.number}`, reason: true, confirm: 'Anular venta', danger: true })
    if (!reason) return
    try { const r = await api(`/sales/${id}/void`, { body: { reason } }); toast(`Venta anulada. ${r.fiscal?.message ?? ''}`); d.reload(); onChange() } catch (e: any) { toast(e.message, true) }
  }
  const pending = Number(s.pending_amount ?? 0)
  const collections = (s.payments ?? []).filter((p: any) => p.kind === 'customer_payment')
  async function doCollect() {
    if (!col || colBusy) return
    setColBusy(true)
    try {
      const r = await api(`/sales/${id}/collect`, { body: { amount: col.amount, method: col.method, reference: col.reference.trim() || null } })
      toast(r.pending > 0 ? `Cobro registrado. Queda pendiente ${gs(r.pending)}` : `Venta ${s.number} cobrada por completo`)
      setCol(null); d.reload(); onChange()
    } catch (e: any) { toast(e.message, true) } finally { setColBusy(false) }
  }
  async function cancelShipment() {
    const reason = await ask({ title: `Cancelar el envío ${s.number}`, reason: true, confirm: 'Cancelar envío', danger: true })
    if (!reason) return
    try { await api(`/sales/${id}/cancel-shipment`, { body: { reason } }); toast('Envío cancelado: los artículos volvieron al stock'); d.reload(); onChange() } catch (e: any) { toast(e.message, true) }
  }
  async function doReturn() {
    const items = Object.entries(ret.qty).filter(([, n]) => Number(n) > 0).map(([saleItemId, qty]) => ({ saleItemId: Number(saleItemId), qty: Number(qty) }))
    try { const r = await api(`/sales/${id}/returns`, { body: { items, reason: ret.reason, restock: ret.restock, refundMethod: ret.method } }); toast(`Devolución registrada por ${gs(r.refunded ?? r.total ?? 0)}`); setRet(null); d.reload(); onChange() } catch (e: any) { toast(e.message, true) }
  }
  // Factura vigente: la última no cancelada. Sin ella (o cancelada para corregir el cliente) se puede emitir una nueva.
  const activeInv = [...(s.invoices ?? [])].reverse().find((i: any) => i.kind === 'invoice' && i.status !== 'cancelled')
  const canBill = s.status === 'completed' && Number(s.returned_total) === 0 && !activeInv
  async function bill(c: { id: number } | null) {
    setBillBusy(true)
    try { const r = await api(`/sales/${id}/invoice`, { body: { customerId: c?.id ?? null } }); toast(r.status === 'approved' ? 'Factura aprobada por SET' : `Factura ${r.status === 'rejected' ? 'rechazada' : 'pendiente'}: ${r.error ?? ''}`, r.status !== 'approved'); setBilling(false); d.reload(); onChange() }
    catch (e: any) { toast(e.message, true) } finally { setBillBusy(false) }
  }
  const pays = s.payments.filter((p: any) => p.kind === 'sale')
  const state = s.status === 'void' ? ['bad', 'Anulada'] : s.return_status === 'full' ? ['warn', 'Devuelta'] : s.return_status === 'partial' ? ['warn', 'Devolución parcial'] : pending > 0 ? ['warn', `Pendiente de cobro · ${gs(pending)}`] : ['ok', 'Completada']
  const units = s.items.reduce((a: number, i: any) => a + Number(i.qty), 0)
  const itemsSum = s.items.reduce((a: number, i: any) => a + Number(i.total), 0)
  return (
    <Modal side title={`Venta ${s.number}`} onClose={onClose} headExtra={<span className={'pill ' + state[0]}>{state[1]}</span>} footer={<>
      <button onClick={() => window.print()}>Imprimir</button>
      {s.status !== 'void' && s.return_status !== 'full' && <button onClick={() => setRet({ qty: {}, reason: '', restock: true, method: 'cash' })}>Devolución</button>}
      {s.shipment && s.status === 'completed' && !collections.length && !activeInv && <button className="danger" onClick={cancelShipment}>Cancelar envío</button>}
      {canVoid && s.status !== 'void' && <button className="danger" onClick={doVoid}>Anular venta</button>}
      {canBill && <button className={pending > 0 ? '' : 'primary'} onClick={() => setBilling(true)}>Emitir factura</button>}
      {pending > 0 && !col && <button className="primary" onClick={() => setCol({ amount: pending, method: 'cash', reference: '' })}>Registrar cobro</button>}</>}>
      <div className="print-area sd">
        <div className="sd-hero">
          <span className="muted">Total</span>
          <b className="sd-total">{gs(s.total)}</b>
          <span className="muted">{units} {units === 1 ? 'artículo' : 'artículos'} · {pays.map((p: any) => paymentMethodLabel(p.method)).join(' + ') || (Number(s.credit_amount) > 0 ? (s.shipment ? 'Pendiente al despachar' : 'A crédito') : '—')}</span>
        </div>
        <dl className="sd-info">
          <div><dt>Fecha</dt><dd>{fmtDateTime(s.created_at)}</dd></div>
          <div><dt>Vendedor</dt><dd>{s.user_name}</dd></div>
          <div className="sd-wide"><dt>Cliente</dt><dd>{s.customer_name ?? 'Consumidor final'}</dd></div>
        </dl>
        {s.shipment && <div className="warnbox" style={{ padding: 10 }}>
          <b>Envío</b> · {s.customer_name ?? '—'}{s.shipment.phone || s.customer_phone ? ` · ${s.shipment.phone ?? s.customer_phone}` : ''}
          {s.shipment.address && <div>{s.shipment.address}</div>}
          {(s.shipment.carrier || s.shipment.tracking) && <div>Transportadora: <b>{s.shipment.carrier ?? '—'}</b>{s.shipment.tracking && <> · guía <b>{s.shipment.tracking}</b></>}</div>}
          {s.shipment.note && <div className="muted">{s.shipment.note}</div>}
        </div>}
        {col && <div className="collect-box no-print">
          <b>Registrar cobro de {s.number}</b>
          <div className="form">
            <Field label="Monto cobrado"><NumInput min={1} max={pending} value={col.amount} onChange={(e) => setCol({ ...col, amount: Math.min(pending, Math.max(0, Math.trunc(Number(e.target.value) || 0))) })} /></Field>
            <Field label="Cómo pagó"><select value={col.method} onChange={(e) => setCol({ ...col, method: e.target.value })}><option value="cash">Efectivo</option><option value="transfer">Transferencia / giro</option><option value="qr">QR</option><option value="card">Tarjeta</option></select></Field>
            <Field label="Referencia (opcional)" span={2}><input value={col.reference} onChange={(e) => setCol({ ...col, reference: e.target.value })} placeholder="N.º de transferencia, giro o comprobante de la transportadora" /></Field>
          </div>
          <p className="muted" style={{ margin: 0 }}>Pendiente: <b>{gs(pending)}</b>{col.amount < pending && col.amount > 0 && <> · después de este cobro quedan <b>{gs(pending - col.amount)}</b></>}. El dinero entra a {col.method === 'cash' ? 'tu caja abierta' : 'la cuenta del medio elegido'} de hoy.</p>
          <div className="row"><button onClick={() => setCol(null)}>Cancelar</button><button className="primary" disabled={colBusy || col.amount <= 0} onClick={doCollect}>{colBusy ? 'Registrando…' : `Cobrar ${gs(col.amount)}`}</button></div>
        </div>}

        <section className="sd-sec">
          <h3>Productos</h3>
          <ul className="sd-items">{s.items.map((i: any) => <li key={i.id}>
            <div className="sd-item-main">
              <span className="sd-item-name">{i.name}{i.promo_label && <span className="pill ok" style={{ marginLeft: 6 }}>{i.promo_label}</span>}</span>
              <span className="muted">{i.qty} × {gs(i.unit_price)}{Number(i.discount) ? ` · desc. ${gs(i.discount)}` : ''}{i.list_price && Number(i.list_price) !== Number(i.unit_price) ? ` · lista ${gs(i.list_price)}` : ''}{i.returned_qty > 0 ? ` · devueltos ${i.returned_qty}` : ''}</span>
            </div>
            <b className="num">{gs(i.total)}</b>
          </li>)}</ul>
          {Number(s.discount) > 0 && <div className="sd-sum">
            <div><span>Subtotal</span><span>{gs(itemsSum)}</span></div><div><span>Descuento general{s.discount_reason ? ` — ${s.discount_reason}` : ''}</span><span>−{gs(s.discount)}</span></div>
            <div className="sd-sum-total"><span>Total</span><span>{gs(s.total)}</span></div>
          </div>}
        </section>

        <section className="sd-sec">
          <h3>Pagos</h3>
          <div className="sd-sum">
            {pays.map((p: any, k: number) => <div key={k}><span>{paymentMethodLabel(p.method)}</span><span>{gs(p.amount)}</span></div>)}
            {Number(s.credit_amount) > 0 && <div><span>{s.shipment ? 'Pendiente al despachar' : 'A crédito'}</span><span>{gs(s.credit_amount)}</span></div>}
            {Number(s.change_given) > 0 && <div className="muted"><span>Vuelto</span><span>{gs(s.change_given)}</span></div>}
            {collections.map((p: any, k: number) => <div key={'c' + k}><span>Cobro {fmtDateTime(p.at)} · {paymentMethodLabel(p.method)}{p.reference ? ` (${p.reference})` : ''}</span><span>{gs(p.amount)}</span></div>)}
            {!pays.length && !collections.length && Number(s.credit_amount) <= 0 && <div className="muted"><span>Sin pagos registrados</span><span /></div>}
          </div>
        </section>

        {!!s.installments?.length && !s.shipment && <section className="sd-sec"><h3>Cuotas</h3><div className="sd-sum">{s.installments.map((i: any) => <div key={i.id}><span>Cuota {i.number} · {new Date(i.due_date).toLocaleDateString('es-PY')}</span><span>{gs(i.amount)} <Status value={i.status === 'open' && Number(i.amount) - Number(i.paid) - Number(i.credited) <= 0 ? 'paid' : i.status} label={i.status === 'void' ? 'Anulada' : Number(i.amount) - Number(i.paid) - Number(i.credited) <= 0 ? 'Pagada' : 'Pendiente'} /></span></div>)}</div></section>}
        {!!s.returns?.length && <section className="sd-sec"><h3>Devoluciones</h3><div className="sd-sum">{s.returns.map((r: any) => <div key={r.id}><span>{fmtDateTime(r.created_at)} · {r.reason} · {r.user_name}</span><span>{gs(r.total)}</span></div>)}</div></section>}
        {s.status === 'void' && <p className="muted">Motivo de anulación: {s.void_reason}</p>}
        {!!s.invoices?.length && <section className="sd-sec no-print"><h3>Facturación electrónica</h3>
          {s.invoices.map((i: any) => <div key={i.id} className="sd-inv">
            <div className="sd-inv-head"><span>{i.kind === 'invoice' ? 'Factura' : i.kind === 'credit_note' ? 'Nota de crédito' : 'Nota de débito'} <b>{i.provider_number ? `N.º ${i.provider_number}` : i.number}</b></span> <span className={'pill ' + (i.status === 'approved' ? 'ok' : i.status === 'rejected' ? 'bad' : i.status === 'cancelled' ? '' : 'warn')}>{i.status === 'approved' ? 'Aprobada' : i.status === 'rejected' ? 'Rechazada' : i.status === 'cancelled' ? 'Cancelada' : 'Pendiente'}</span></div>
            {i.error && <div className="muted">{i.error}</div>}
            <div className="sd-inv-actions">{i.cdc && <><button className="small" onClick={() => downloadKudePdf(i.id).catch((e) => toast(e.message, true))}>Descargar PDF</button><button className="small" onClick={() => openKude(i.id).catch((e) => toast(e.message, true))}>Imprimir factura</button></>}<Link className="small" to={`/facturacion?open=${i.id}`}>Ver en Facturación</Link></div>
          </div>)}
          {s.status === 'void' && s.invoices.some((i: any) => i.kind === 'credit_note') && <p className="muted" style={{ marginTop: 8 }}>La factura se anuló con una nota de crédito electrónica; el monto se descontó del movimiento de ventas.</p>}
          {s.status === 'void' && s.invoices.some((i: any) => i.kind === 'invoice' && i.status === 'cancelled') && !s.invoices.some((i: any) => i.kind === 'credit_note') && <p className="muted" style={{ marginTop: 8 }}>La factura se canceló en SET; el monto se descontó del movimiento de ventas.</p>}
        </section>}
      </div>
      {billing && <Modal title={`Emitir factura de la venta ${s.number}`} onClose={() => setBilling(false)} wide>
        <p className="muted" style={{ marginTop: 0 }}>Se emite la factura electrónica por el total ({gs(s.total)}) al cliente que elijas.</p>
        <ReceptorPicker busy={billBusy} onPick={bill} />
      </Modal>}
      {ret && <Modal title="Devolución de mercadería" onClose={() => setRet(null)} wide footer={<><button onClick={() => setRet(null)}>Cancelar</button><button className="primary" disabled={ret.reason.length < 3 || !Object.values(ret.qty).some((n) => Number(n) > 0)} onClick={doReturn}>Registrar devolución</button></>}>
        <table><thead><tr><th>Producto</th><th className="num">Vendido</th><th className="num">Ya devuelto</th><th className="num">Devolver</th></tr></thead>
          <tbody>{s.items.map((i: any) => <tr key={i.id}><td>{i.name}</td><td className="num">{i.qty}</td><td className="num">{i.returned_qty}</td><td className="num"><NumInput min={0} max={i.qty - i.returned_qty} style={{ width: 80 }} value={ret.qty[i.id] ?? 0} onChange={(e) => setRet({ ...ret, qty: { ...ret.qty, [i.id]: Math.min(i.qty - i.returned_qty, Math.max(0, Number(e.target.value))) } })} /></td></tr>)}</tbody></table>
        <div className="form"><Field label="Motivo" span={2}><input value={ret.reason} onChange={(e) => setRet({ ...ret, reason: e.target.value })} /></Field>
          <Field label="Devolver el dinero en"><select value={ret.method} onChange={(e) => setRet({ ...ret, method: e.target.value })}><option value="cash">Efectivo</option><option value="transfer">Transferencia</option><option value="card">Tarjeta</option><option value="qr">QR</option></select></Field></div>
        <label className="inline"><input type="checkbox" style={{ width: 'auto' }} checked={ret.restock} onChange={(e) => setRet({ ...ret, restock: e.target.checked })} /> La mercadería vuelve al stock (desmarcá si está dañada)</label>
      </Modal>}
    </Modal>
  )
}

export default function Sales() {
  const [sp, setSp] = useSearchParams()
  const [f, setF] = useState({ from: '', to: '', q: '' })
  const onlyPending = sp.get('pending') === '1'
  const setPending = (on: boolean) => { setPage(1); const n = new URLSearchParams(sp); if (on) n.set('pending', '1'); else n.delete('pending'); n.delete('open'); setSp(n) }
  const q = useDebounced(f.q)
  const [page, setPage] = useState(1)
  const list = useQuery<any[]>('/sales?' + qs(onlyPending ? { pending: 1, limit: 500 } : { from: f.from, to: f.to ? f.to + 'T23:59:59' : '', limit: 300 }))
  const pendingCount = useQuery<any[]>('/sales?pending=1&limit=500')
  const [open, setOpen] = useState<number | null>(sp.get('open') ? Number(sp.get('open')) : null)
  const rows = (list.data ?? []).filter((s) => !q || [s.number, s.customer_name, s.user_name, s.customer_phone, s.shipment?.carrier, s.shipment?.tracking].some((v) => String(v ?? '').toLowerCase().includes(q.toLowerCase())))
  const size = 30
  const view = rows.slice((page - 1) * size, page * size)
  return (
    <>
      <div className="head"><div><h1>Ventas</h1><span className="muted">{rows.length} ventas · para análisis y exportación usá Reportes</span></div></div>
      <div className="card">
        <div className="sales-tabs" role="tablist">
          <button role="tab" aria-selected={!onlyPending} className={!onlyPending ? 'selected' : ''} onClick={() => setPending(false)}>Todas</button>
          <button role="tab" aria-selected={onlyPending} className={onlyPending ? 'selected' : ''} onClick={() => setPending(true)}>Pendientes de cobro{pendingCount.data?.length ? ` (${pendingCount.data.length})` : ''}</button>
          {onlyPending && !!rows.length && <span className="sales-pending-total muted">Total por cobrar: <b>{gs(rows.reduce((a, s) => a + Number(s.pending_amount), 0))}</b></span>}
        </div>
        <div className="toolbar"><Field label="Buscar"><input value={f.q} onChange={(e) => { setF({ ...f, q: e.target.value }); setPage(1) }} placeholder="N.º, cliente, cajero" /></Field>{!onlyPending && <><Field label="Desde"><input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field><Field label="Hasta"><input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field></>}</div>
        <div className="table-wrap"><table><thead><tr><th>N.º</th><th>Fecha</th><th>Canal</th><th>Cliente</th><th>Usuario</th><th className="num">Total</th><th>Estado</th></tr></thead>
          <tbody>{view.map((s) => <tr key={s.id} className={'clickable' + (s.id === open ? ' row-open' : '')} onClick={() => setOpen(s.id)}><td><b>{s.number}</b></td><td>{fmtDateTime(s.created_at)}</td><td>{{ pos: 'Mostrador', web: 'Tienda', whatsapp: 'WhatsApp' }[s.channel as string] ?? s.channel}</td><td>{s.customer_name ?? '—'}{s.shipment && <div className="muted">Envío{s.shipment.carrier ? ` · ${s.shipment.carrier}` : ''}</div>}</td><td>{s.user_name}</td><td className="num">{gs(s.total)}</td>
            <td><span className={'pill ' + (s.status === 'void' ? 'bad' : s.return_status !== 'none' || Number(s.pending_amount) > 0 ? 'warn' : 'ok')}>{s.status === 'void' ? 'Anulada' : s.return_status === 'full' ? 'Devuelta' : s.return_status === 'partial' ? 'Devolución parcial' : Number(s.pending_amount) > 0 ? `Pendiente · ${gs(s.pending_amount)}` : 'Completada'}</span>{onlyPending && <div className="muted">hace {Math.max(0, Math.floor((Date.now() - new Date(s.created_at).getTime()) / 86_400_000))} días</div>}</td></tr>)}
            {!view.length && <EmptyRow cols={7} text={onlyPending ? 'No hay ventas pendientes de cobro' : 'Sin ventas'} />}</tbody></table></div>
        <Pager page={page} pages={Math.max(1, Math.ceil(rows.length / size))} total={rows.length} pageSize={size} onPage={setPage} />
      </div>
      {open && <SaleDetail id={open} onClose={() => { setOpen(null); if (sp.get('open')) { const n = new URLSearchParams(sp); n.delete('open'); setSp(n) } }} onChange={() => { list.reload(); pendingCount.reload() }} />}
    </>
  )
}
