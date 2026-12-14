import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api, gs, NetworkError, openKude, useApp } from '../api'
import { Icon, type IconName } from '../components/Icons'
import QRCode from 'qrcode'
import { Scanner, useKeyboardScanner } from '../components/Scanner'
import { Field, Modal, Money, NumInput } from '../ui'

interface Line { id: number; name: string; price: number; qty: number; discount: number; available: number | null; service: boolean; image_url?: string | null; list?: number; promo?: string | null; reason?: string; taxRate?: number; productTax?: number }
const METHODS: { key: string; label: string; icon: IconName; detail: string }[] = [
  { key: 'cash', label: 'Efectivo', icon: 'wallet', detail: 'Billetes y monedas' },
  { key: 'card', label: 'Tarjeta', icon: 'card', detail: 'Débito o crédito' },
  { key: 'transfer', label: 'Transferencia', icon: 'transfer', detail: 'Pago bancario' },
  { key: 'check', label: 'Cheque', icon: 'check', detail: 'Pago con cheque' },
]
const uid = () => (typeof globalThis.crypto?.randomUUID === 'function' ? crypto.randomUUID() : `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`)
const productIcon = (name: string, service: boolean): IconName => service ? 'print' : /libro|biblia|quijote|lectura/i.test(name) ? 'book' : 'box'

// IVA de cada línea: libros = exenta (0); útiles, mochilas, impresiones = 10%.
const TAX_LABEL: Record<number, string> = { 0: 'Exenta', 5: 'IVA 5%', 10: 'IVA 10%' }
// Desglose como en la factura: el descuento general se reparte proporcional entre las líneas.
function taxBreakdown(lines: { total: number; rate: number }[], discount: number) {
  const subtotal = lines.reduce((s, l) => s + l.total, 0)
  const out = { exempt: 0, g10: 0, iva10: 0, g5: 0, iva5: 0 }
  let rest = discount
  lines.forEach((l, i) => {
    const share = i === lines.length - 1 ? rest : Math.round((discount * l.total) / (subtotal || 1)); rest -= share
    const net = l.total - share
    if (l.rate === 10) { out.g10 += net; out.iva10 += Math.round(net / 11) } else if (l.rate === 5) { out.g5 += net; out.iva5 += Math.round(net / 21) } else out.exempt += net
  })
  return out
}
function TaxSummary({ t }: { t: ReturnType<typeof taxBreakdown> }) {
  return <div className="pos-tax-sum" aria-label="Desglose de IVA">
    {t.exempt > 0 && <div><span>Exentas</span><b>{gs(t.exempt)}</b></div>}
    {t.g5 > 0 && <div><span>Gravadas 5% <small>(IVA {gs(t.iva5)})</small></span><b>{gs(t.g5)}</b></div>}
    {t.g10 > 0 && <div><span>Gravadas 10% <small>(IVA {gs(t.iva10)})</small></span><b>{gs(t.g10)}</b></div>}
    <div className="pos-tax-total"><span>Total IVA</span><b>{gs(t.iva5 + t.iva10)}</b></div>
  </div>
}

const isEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim())
// Celular/tablet: no se abre el teclado solo (después de cada venta saltaba el teclado y movía toda la pantalla).
const isTouch = () => typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches
// En el celular se dibujan menos productos de una vez (200 fichas con foto ponen lento a un teléfono sencillo).
const PHONE_TILES = 40
// La foto del catálogo y del carrito es chiquita: se pide la miniatura (≈4 KB) en lugar de la mediana (≈22 KB).
const thumbUrl = (u: string) => u.replace(/([?&]s=)md\b/, '$1thumb')
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))

// Ticket simple de la venta (no es factura): 80 mm, se abre listo para imprimir.
function printTicket(sale: any, shop: any) {
  const w = window.open('', '_blank')
  if (!w) throw new Error('El navegador bloqueó la ventana. Permití las ventanas emergentes para imprimir.')
  const when = new Date(sale.created_at ?? Date.now()).toLocaleString('es-PY', { dateStyle: 'short', timeStyle: 'short' })
  const lines = (sale.lines ?? []).map((l: any) => `<tr><td colspan="2">${esc(l.name)}</td></tr><tr><td>${l.qty} × ${esc(gs(l.price))}${l.discount ? ` <small>(−${esc(gs(l.discount))})</small>` : ''}</td><td class="n">${esc(gs(l.price * l.qty - l.discount))}</td></tr>`).join('')
  const pays = (sale.pays ?? []).map((p: any) => `<tr><td>${esc(p.label)}</td><td class="n">${esc(gs(p.amount))}</td></tr>`).join('')
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Ticket ${esc(sale.number)}</title>
<style>@page{size:80mm auto;margin:3mm}body{font:13px/1.35 ui-monospace,Menlo,Consolas,monospace;width:72mm;margin:0 auto;color:#000}h1{font-size:16px;text-align:center;margin:4px 0}p{margin:2px 0;text-align:center}table{width:100%;border-collapse:collapse}td{padding:1px 0;vertical-align:top}.n{text-align:right;white-space:nowrap}.t td{border-top:1px dashed #000;padding-top:4px;font-weight:700;font-size:15px}hr{border:0;border-top:1px dashed #000;margin:6px 0}small{font-size:11px}</style></head>
<body><h1>${esc(shop?.name ?? 'Ticket')}</h1>${shop?.address ? `<p>${esc(shop.address)}</p>` : ''}${shop?.whatsapp ? `<p>${esc(shop.whatsapp)}</p>` : ''}<hr>
<p>Venta ${esc(sale.number)} · ${esc(when)}</p><hr><table>${lines}${Number(sale.discount) > 0 ? `<tr><td>Descuento</td><td class="n">−${esc(gs(sale.discount))}</td></tr>` : ''}<tr class="t"><td>TOTAL</td><td class="n">${esc(gs(sale.total))}</td></tr>${pays}${Number(sale.change_given) > 0 ? `<tr><td>Vuelto</td><td class="n">${esc(gs(sale.change_given))}</td></tr>` : ''}${Number(sale.credit_amount) > 0 ? `<tr><td>${sale.shipment ? 'PENDIENTE DE COBRO' : 'A crédito'}</td><td class="n">${esc(gs(sale.credit_amount))}</td></tr>` : ''}</table><hr>
${sale.shipment ? `<p style="text-align:left"><b>ENVÍO</b><br>${esc(sale.customer ?? '')}${sale.shipment.phone ? ' · ' + esc(sale.shipment.phone) : ''}${sale.shipment.address ? '<br>' + esc(sale.shipment.address) : ''}${sale.shipment.carrier ? '<br>Transportadora: ' + esc(sale.shipment.carrier) : ''}${sale.shipment.tracking ? '<br>Guía: ' + esc(sale.shipment.tracking) : ''}${sale.shipment.note ? '<br>' + esc(sale.shipment.note) : ''}</p><hr>` : ''}
<p><small>Comprobante interno, no válido como factura.</small></p><p>¡Gracias por su compra!</p>
<script>window.onload=function(){setTimeout(function(){window.print()},300)}</script></body></html>`)
  w.document.close()
}

// Transportadoras usadas en este equipo, para elegirlas rápido la próxima vez.
const CARRIERS_KEY = 'pos.carriers'
// Venta en curso: la clave se guarda ANTES de mandar el cobro. Si la respuesta no vuelve (señal cortada, app cerrada,
// cambio de pantalla) el POS pregunta al servidor con esa clave y dice con certeza si la venta y la factura quedaron hechas.
const PENDING_KEY = 'pos.pendingSale'
type PendingSale = { key: string; total: number; at: number; invoice: boolean }
const readPending = (): PendingSale | null => { try { return JSON.parse(localStorage.getItem(PENDING_KEY) ?? 'null') } catch { return null } }
const savePending = (p: PendingSale) => { try { localStorage.setItem(PENDING_KEY, JSON.stringify(p)) } catch { /* sin almacenamiento */ } }
const clearPending = () => { try { localStorage.removeItem(PENDING_KEY) } catch { /* sin almacenamiento */ } }
// Sin respuesta clara del servidor: error de red, o un 5xx del proxy (la venta pudo haberse grabado igual).
const isUnsure = (e: any) => e instanceof NetworkError || Number(e?.status) >= 500
type ChargePhase = 'sale' | 'invoice' | 'slow' | 'retry'
const PHASE_TEXT: Record<ChargePhase, string> = {
  sale: 'Registrando la venta…',
  invoice: 'Emitiendo la factura electrónica en SET…',
  slow: 'La conexión está lenta. Esperá, no cierres ni vuelvas a tocar: la venta no se duplica.',
  retry: 'Se cortó la señal: reintentando el mismo cobro (no se duplica)…',
}

function recentCarriers(): string[] { try { return JSON.parse(localStorage.getItem(CARRIERS_KEY) ?? '[]') } catch { return [] } }
function rememberCarrier(c: string) { try { localStorage.setItem(CARRIERS_KEY, JSON.stringify([c, ...recentCarriers().filter((x) => x.toLowerCase() !== c.toLowerCase())].slice(0, 8))) } catch { /* sin almacenamiento */ } }

export default function Pos() {
  const { toast, user } = useApp()
  const [q, setQ] = useState('')
  const [results, setResults] = useState<any[]>([])
  const [cart, setCart] = useState<Line[]>([])
  const [pays, setPays] = useState<Record<string, string>>({})
  // Efectivo viene elegido por defecto y sigue al total mientras el cajero no toque los medios de pago.
  const [autoCash, setAutoCash] = useState(true)
  const [customers, setCustomers] = useState<any[]>([])
  const [customerId, setCustomerId] = useState('')
  const [docLookup, setDocLookup] = useState('')
  const [docResult, setDocResult] = useState<any>(null) // {source:'set'|'none'|'addemail', ...}
  const [docName, setDocName] = useState('')
  const [docAddress, setDocAddress] = useState('')
  const [docEmail, setDocEmail] = useState('')
  // Correo al que se envía la factura electrónica de esta venta: OBLIGATORIO (sin correo no se cobra).
  const [saleEmail, setSaleEmail] = useState('')
  // Comprobante: 'ticket' = venta directa sin factura (no pide correo ni datos); 'invoice' = factura electrónica.
  const [receipt, setReceipt] = useState<'ticket' | 'invoice'>('ticket')
  const [posCfg, setPosCfg] = useState<{ invoicing: boolean; emailRequired: boolean }>({ invoicing: true, emailRequired: true })
  const [shop, setShop] = useState<any>(null)
  const [tileLimit, setTileLimit] = useState(PHONE_TILES)
  const [cartInView, setCartInView] = useState(false)
  const [docBusy, setDocBusy] = useState(false)
  const [onCredit, setOnCredit] = useState(false)
  // Envío con cobro pendiente: el artículo sale del stock ya y el saldo se cobra cuando el cliente paga (contra entrega, giro…).
  const [ship, setShip] = useState<null | { name: string; phone: string; address: string; carrier: string; tracking: string; note: string }>(null)
  const [cashOpen, setCashOpen] = useState<boolean | null>(null)
  const [last, setLast] = useState<any>(null)
  const [held, setHeld] = useState<any[]>([])
  const [pendOpen, setPendOpen] = useState<null | 'held' | 'ready'>(null) // suspendidas / impresiones: en una ventana, no debajo del catálogo
  const [wo, setWo] = useState<any>(null)
  const [ready, setReady] = useState<any[]>([])
  const [busy, setBusy] = useState(false)
  const navigate = useNavigate()
  const busyRef = useRef(false) // bloquea el doble toque antes de que React redibuje el botón
  const [phase, setPhase] = useState<ChargePhase | null>(null)
  const [done, setDone] = useState<any>(null) // venta recién confirmada: pantalla clara con número y factura
  const [unsure, setUnsure] = useState<null | { message: string; checking: boolean; notFound?: boolean }>(null)
  const [review, setReview] = useState(false)
  const saleKey = useRef(uid())
  const [confirmCancel, setConfirmCancel] = useState(false)
  const [activeHeldId, setActiveHeldId] = useState<number | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const [cam, setCam] = useState<'off' | 'single' | 'continuous'>('off')
  const [phone, setPhone] = useState<{ id: number; token: string; qr: string; status: string } | null>(null)
  const [disc, setDisc] = useState<any>(null)
  const [auth, setAuth] = useState<any>(null)
  const [approval, setApproval] = useState<string | null>(null)
  const [saleReason, setSaleReason] = useState('')
  const [globalDisc, setGlobalDisc] = useState(0)
  const cancelTrigger = useRef<HTMLButtonElement>(null)
  const cancelBack = useRef<HTMLButtonElement>(null)

  const loadHeld = () => api('/held').then(setHeld).catch(() => {})
  // Al abrir el POS: si quedó un cobro sin respuesta (se cerró la app o se cambió de pantalla), se verifica en el servidor.
  useEffect(() => {
    const p = readPending()
    if (!p) return
    if (Date.now() - p.at > 2 * 86400_000) { clearPending(); return }
    const t = setTimeout(verifyPending, Math.max(0, 6000 - (Date.now() - p.at))) // un cobro recién mandado puede estar terminando
    return () => clearTimeout(t)
  }, [])
  // Mientras se cobra, el navegador avisa antes de cerrar o recargar la página.
  useEffect(() => {
    if (!busy) return
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', warn); return () => window.removeEventListener('beforeunload', warn)
  }, [busy])
  useEffect(() => {
    api('/cash/current').then((c) => setCashOpen(!!c.session)).catch(() => setCashOpen(false))
    api('/customers').then(setCustomers).catch(() => {})
    loadHeld()
    api('/workorders?status=ready').then(setReady).catch(() => {})
    api('/pos/config').then(setPosCfg).catch(() => {})
    api('/shop/info').then(setShop).catch(() => {})
  }, [])
  // La barra flotante «Ver carrito» se oculta cuando el carrito ya está en pantalla: tapaba el botón Cobrar
  // y al tocarlo se iba arriba del carrito en vez de cobrar.
  useEffect(() => {
    const el = document.getElementById('cart')
    if (!el || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(([e]) => setCartInView(e.isIntersecting), { threshold: 0.05 })
    io.observe(el); return () => io.disconnect()
  }, [cashOpen])
  useEffect(() => {
    setTileLimit(PHONE_TILES)
    const t = setTimeout(() => api('/products?q=' + encodeURIComponent(q)).then(setResults).catch(() => {}), 200)
    return () => clearTimeout(t)
  }, [q])
  useEffect(() => {
    if (!confirmCancel) return
    cancelBack.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setConfirmCancel(false); cancelTrigger.current?.focus() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [confirmCancel])

  const subtotal = useMemo(() => cart.reduce((s, l) => s + l.price * l.qty - l.discount, 0), [cart])
  const total = Math.max(0, subtotal - globalDisc)
  const taxes = useMemo(() => taxBreakdown(cart.map((l) => ({ total: l.price * l.qty - l.discount, rate: l.taxRate ?? 10 })), Math.min(globalDisc, subtotal)), [cart, globalDisc, subtotal])
  const canEditProducts = ['owner', 'admin'].includes(user?.role ?? '')
  const tendered = Object.values(pays).reduce((s, v) => s + (Number(v) || 0), 0)
  const due = Math.max(0, total - Number(wo?.deposit ?? 0))
  const diff = tendered - due
  const creditAmount = Math.max(0, -diff)
  const change = Math.max(0, diff)
  const cashGiven = Number(pays.cash) || 0
  const invalidOverpayment = change > cashGiven
  const selectedCustomer = customers.find((c) => String(c.id) === customerId)
  const needsCustomer = onCredit && creditAmount > 0 && !customerId
  const availableCredit = selectedCustomer ? Math.max(0, Number(selectedCustomer.credit_limit) - Number(selectedCustomer.balance)) : 0
  const creditExceedsLimit = onCredit && creditAmount > availableCredit && !!selectedCustomer
  // Se escribió un RUC/CI pero no se aplicó a la venta (no se tocó Buscar o «Usar para la factura»): la factura saldría sin nombre.
  const pendingDoc = docLookup.replace(/\D/g, '').length >= 5 && docResult?.source !== 'addemail'
  const emailOk = isEmail(saleEmail)
  const invoice = posCfg.invoicing && receipt === 'invoice' && !ship
  // Envío sin cliente elegido: hace falta al menos el nombre de quien lo recibe.
  const shipNameMissing = !!ship && !customerId && ship.name.trim().length < 2
  // Correo: solo para la factura electrónica (OñeTema la envía por correo). Con ticket no se pide nada.
  const emailMissing = invoice && (posCfg.emailRequired ? !emailOk : !!saleEmail.trim() && !emailOk)
  // Al elegir un cliente se trae su correo guardado (el cajero lo puede cambiar para esta venta) y se pasa a factura.
  useEffect(() => { setSaleEmail(selectedCustomer?.email ?? ''); if (customerId) setReceipt('invoice') }, [customerId])
  useEffect(() => { if (autoCash) setPays(cart.length && due > 0 ? { cash: String(due) } : {}) }, [autoCash, due, cart.length])
  const canCharge = cart.length > 0 && !busy && !invalidOverpayment && (diff >= 0 || onCredit || !!ship) && !needsCustomer && !creditExceedsLimit && !emailMissing && !shipNameMissing

  function add(p: any) {
    if (wo) { toast('Terminá el cobro de la impresión antes de agregar otros productos', true); return }
    setCart((c) => {
      const i = c.findIndex((l) => l.id === p.id)
      // Se puede sumar aunque supere el stock: si el producto no tiene existencias se vende igual y el stock queda en negativo.
      if (i >= 0) return c.map((l, j) => j === i ? { ...l, qty: l.qty + 1 } : l)
      return [...c, { id: p.id, name: p.name, price: Number(p.sell_price ?? p.price), qty: 1, discount: 0, available: p.available ?? null, service: p.kind === 'service', image_url: p.image_url, list: Number(p.price), promo: p.on_offer ? p.offer_label_now : null, taxRate: Number(p.tax_rate ?? 10), productTax: Number(p.tax_rate ?? 10) }]
    })
  }
  function changeQty(id: number, by: number) {
    setCart((current) => current.flatMap((line) => {
      if (line.id !== id) return [line]
      const qty = line.qty + by
      if (qty < 1) return []
      return [{ ...line, qty }]
    }))
  }
  function togglePayment(method: string) {
    setAutoCash(false)
    setPays((current) => {
      if (method in current) { const next = { ...current }; delete next[method]; return next }
      return { ...current, [method]: String(Math.max(0, due - tendered)) }
    })
  }
  function setPaymentAmount(method: string, raw: string) {
    const amount = raw === '' ? '' : String(Math.max(0, Math.trunc(Number(raw) || 0)))
    setAutoCash(false)
    // Con dos medios, el otro se completa solo con lo que falta (efectivo + tarjeta, por ejemplo).
    setPays((current) => {
      const keys = Object.keys(current)
      if (keys.length === 2 && amount !== '') { const other = keys.find((k) => k !== method)!; return { ...current, [method]: amount, [other]: String(Math.max(0, due - Number(amount))) } }
      return { ...current, [method]: amount }
    })
  }
  function onEnter() {
    // Lector de códigos de barras: coincidencia exacta agrega directo
    const exact = results.find((r) => r.barcode === q || r.isbn === q || r.code === q) ?? (results.length === 1 ? results[0] : null)
    if (exact) { add(exact); setQ('') }
  }
  const addByCode = async (code: string, source = 'lector') => {
    try { const p = await api('/products/lookup?code=' + encodeURIComponent(code)); if (!p.active) { toast(`"${p.name}" está inactivo`, true); return } add(p); if (p.kind === 'product' && p.available <= 0) toast(`+1 ${p.name} · sin stock, se vende igual`, true); else toast(`+1 ${p.name}`) } catch { toast(`No existe un producto con el código ${code} (${source})`, true) }
  }
  useKeyboardScanner((code) => addByCode(code, 'lector USB'), cashOpen === true && !wo)
  async function linkPhone() {
    try {
      const l = await api('/scan/links', { body: { purpose: 'sale' } })
      const url = location.origin.replace(/^http:/, location.hostname === 'localhost' ? 'http:' : 'https:') + l.path
      setPhone({ id: l.id, token: l.token, qr: await QRCode.toDataURL(url, { margin: 1, width: 240 }), status: 'pending' })
    } catch (e: any) { toast(e.message, true) }
  }
  useEffect(() => {
    if (!phone) return
    const t = setInterval(async () => {
      try {
        const st = await api('/scan/links/' + phone.id)
        if (st.status !== phone.status) setPhone((p) => (p ? { ...p, status: st.status } : p))
        if (st.status === 'expired' || st.status === 'closed') { setPhone(null); toast('El celular se desvinculó (venció el enlace)', true); return }
        for (const ev of await api(`/scan/links/${phone.id}/events`)) await addByCode(ev.code, 'celular')
      } catch { /* sin conexión: reintenta */ }
    }, 1500)
    return () => clearInterval(t)
  }, [phone?.id])
  useEffect(() => () => { if (phone) api('/scan/links/' + phone.id, { method: 'DELETE' }).catch(() => {}) }, [])

  async function loadWorkOrder(w: any) {
    const [svc] = await api('/products?q=IMP-SERV')
    setWo(w); setCart([{ id: svc.id, name: `${w.number} · ${w.description}`, price: Number(w.price), qty: 1, discount: 0, available: 1, service: true, taxRate: Number(svc.tax_rate ?? 10), productTax: Number(svc.tax_rate ?? 10) }])
  }
  const reset = () => { setReceipt('ticket'); setGlobalDisc(0); setSaleReason(''); setApproval(null); setWo(null); setCart([]); setPays({}); setAutoCash(true); setCustomerId(''); setOnCredit(false); setShip(null); setActiveHeldId(null); setConfirmCancel(false); setReview(false); setDocLookup(''); setDocResult(null); setDocName(''); setDocEmail(''); setDocAddress(''); setSaleEmail(''); saleKey.current = uid(); if (!isTouch()) input.current?.focus() }

  async function charge() {
    if (!canCharge || busyRef.current || (invoice && pendingDoc)) return
    busyRef.current = true
    setReview(false); setUnsure(null)
    setBusy(true); setPhase('sale')
    const key = saleKey.current
    savePending({ key, total: due, at: Date.now(), invoice })
    const timers = [
      invoice ? setTimeout(() => setPhase((p) => (p === 'sale' ? 'invoice' : p)), 1200) : 0,
      setTimeout(() => setPhase((p) => (p && p !== 'retry' ? 'slow' : p)), 10_000),
    ]
    try {
      const payments = Object.entries(pays).filter(([, v]) => Number(v) > 0).map(([method, v]) => ({ method, amount: Number(v) }))
      const body = {
        customerId: customerId ? Number(customerId) : null, onCredit, workOrderId: wo?.id,
        items: cart.map((l) => ({ productId: l.id, qty: l.qty, discount: l.discount, ...(l.taxRate !== undefined ? { taxRate: l.taxRate } : {}) })), payments, discount: globalDisc, discountReason: saleReason || cart.map((l) => l.reason).find(Boolean) || undefined, approvalToken: approval ?? undefined, idempotencyKey: key, allowNoStock: true,
        receipt: invoice ? 'invoice' : 'ticket', email: invoice ? saleEmail.trim() : '',
        ...(ship ? { onCredit: false, shipment: { customerName: customerId ? undefined : ship.name.trim(), phone: ship.phone.trim() || undefined, address: ship.address.trim() || undefined, carrier: ship.carrier.trim() || undefined, tracking: ship.tracking.trim() || undefined, note: ship.note.trim() || undefined } } : {}),
      }
      // Si la señal se corta, se reintenta con la misma clave: el servidor devuelve la venta ya registrada y nunca la duplica.
      let s: any
      for (let attempt = 1; ; attempt++) {
        try { s = await api('/sales', { body, timeoutMs: 30_000 }); break } catch (e) {
          if (!isUnsure(e) || attempt >= 3) throw e
          setPhase('retry')
          await new Promise((ok) => setTimeout(ok, 1500 * attempt))
        }
      }
      clearPending()
      finishSale(s)
    } catch (e: any) {
      if (isUnsure(e)) {
        // No sabemos si llegó: el carrito queda tal cual y se pregunta al servidor con la misma clave.
        setUnsure({ message: e.message, checking: false })
        verifyPending()
      } else {
        clearPending() // el servidor respondió con un error: la venta NO se registró
        // un responsable puede autorizar descuentos grandes o ventas bajo costo con su clave
        if (/autorizaci|por debajo del costo|autorizaste|motivo del descuento/i.test(e.message)) setAuth({ message: e.message, username: '', password: '' })
        else toast(e.message, true)
      }
    } finally { timers.forEach((t) => t && clearTimeout(t)); busyRef.current = false; setBusy(false); setPhase(null) }
  }
  // Venta confirmada por el servidor (al cobrar o al verificar después): se muestra con número y estado de la factura.
  async function finishSale(s: any) {
    if (ship?.carrier.trim()) rememberCarrier(ship.carrier.trim())
    const snapshot = { customer: selectedCustomer?.name ?? ship?.name.trim(), lines: cart.map((l) => ({ name: l.name, qty: l.qty, price: l.price, discount: l.discount })), pays: METHODS.filter(({ key }) => Number(pays[key]) > 0).map(({ key, label }) => ({ label, amount: Number(pays[key]) })) }
    let heldCleanupFailed = false
    if (activeHeldId) await api('/held/' + activeHeldId, { method: 'DELETE' }).catch(() => { heldCleanupFailed = true })
    const full = { ...s, ...snapshot }
    setLast(full); setDone(full); setUnsure(null); reset(); loadHeld()
    document.querySelector('.pos-cart')?.scrollTo({ top: 0 }) // el carrito vuelve arriba para la próxima venta
    if (isTouch()) window.scrollTo({ top: 0, behavior: 'smooth' }) // en el celular: arriba, a la última venta y al buscador
    if (heldCleanupFailed) toast(`Venta ${s.number} registrada; revisá la lista de suspendidas`, true)
    api('/products?q=' + encodeURIComponent(q)).then(setResults).catch(() => {})
    if (s.shipment) api('/customers').then(setCustomers).catch(() => {}) // el cliente del envío pudo crearse recién
  }
  // ¿Llegó la venta? Pregunta al servidor por la clave guardada antes de cobrar.
  async function verifyPending() {
    const p = readPending()
    if (!p) { setUnsure(null); return }
    setUnsure((u) => ({ message: u?.message ?? '', checking: true }))
    try {
      const r = await api('/sales/by-key/' + encodeURIComponent(p.key), { timeoutMs: 15_000 })
      if (r.found) { clearPending(); await finishSale({ ...r.sale, recovered: true }) }
      else if (!cart.length) { clearPending(); setUnsure(null); toast('La venta que había quedado en proceso no llegó al servidor: no se registró. Cargala de nuevo.', true) }
      else setUnsure({ message: '', checking: false, notFound: true })
    } catch (e: any) { setUnsure({ message: e.message, checking: false }) }
  }
  async function hold(kind: 'hold' | 'quote') {
    if (!cart.length || busy) return
    setBusy(true)
    try {
      await api('/held', { body: { kind, label: cart.map((l) => l.name).slice(0, 2).join(', '), cart } })
      let heldCleanupFailed = false
      if (activeHeldId) await api('/held/' + activeHeldId, { method: 'DELETE' }).catch(() => { heldCleanupFailed = true })
      toast(heldCleanupFailed ? 'Guardado, pero el registro anterior sigue en la lista' : kind === 'hold' ? 'Venta suspendida' : 'Presupuesto guardado', heldCleanupFailed); reset(); loadHeld()
    } catch (e: any) { toast(e.message, true) } finally { setBusy(false) }
  }
  async function resume(h: any) {
    if (cart.length) { toast('Terminá o cancelá la venta actual antes de retomar otra', true); return }
    setCart(h.cart); setActiveHeldId(h.id); setPays({}); setAutoCash(true); setOnCredit(false); setShip(null)
    // Ventas guardadas antes de que el carrito llevara el IVA: se completa con el del producto.
    const missing = (h.cart as Line[]).filter((l) => l.taxRate === undefined)
    if (missing.length) {
      const got = await Promise.all(missing.map((l) => api('/products/' + l.id).catch(() => null)))
      const rate = new Map(got.filter(Boolean).map((p: any) => [p.id, Number(p.tax_rate)]))
      setCart((c) => c.map((l) => (l.taxRate === undefined && rate.has(l.id) ? { ...l, taxRate: rate.get(l.id), productTax: rate.get(l.id) } : l)))
    }
  }
  // Cambia el IVA de una línea solo para esta venta.
  const setLineTax = (id: number, rate: number) => setCart((c) => c.map((l) => (l.id === id ? { ...l, taxRate: rate } : l)))
  // Guarda el IVA elegido en el producto, para las próximas ventas (solo administración).
  async function saveTaxToProduct(line: Line) {
    try {
      await api('/products/' + line.id, { method: 'PUT', body: { tax_rate: line.taxRate } })
      setCart((c) => c.map((l) => (l.id === line.id ? { ...l, productTax: line.taxRate } : l)))
      setResults((r) => r.map((p) => (p.id === line.id ? { ...p, tax_rate: line.taxRate } : p)))
      toast(`${line.name}: ahora es ${TAX_LABEL[line.taxRate ?? 10]} en el producto`)
    } catch (e: any) { toast(e.message, true) }
  }
  function removeLine(id: number) {
    if (wo && cart.some((line) => line.id === id)) { reset(); return }
    setCart((current) => current.filter((line) => line.id !== id))
  }
  // Documento del cliente para facturar: busca primero local, si no está consulta a SET y permite crear/enriquecer.
  // Siempre se pide el correo: SET no lo trae y OñeTema envía la factura por correo.
  const clearDoc = () => { setDocResult(null); setDocLookup(''); setDocName(''); setDocEmail(''); setDocAddress('') }
  const pickCustomer = (c: any) => { setCustomers((list) => (list.some((x) => x.id === c.id) ? [c, ...list.filter((x) => x.id !== c.id)] : [c, ...list])); setCustomerId(String(c.id)); setReceipt('invoice') }
  async function lookupDoc() {
    const doc = docLookup.trim()
    if (doc.replace(/\D/g, '').length < 5) { toast('Ingresá un RUC o cédula válido', true); return }
    setDocBusy(true); setDocResult(null)
    try {
      const r = await api('/customers/lookup?doc=' + encodeURIComponent(doc))
      if (r.source === 'local') {
        pickCustomer(r.customer); toast('Cliente: ' + r.customer.name)
        // Si al cliente guardado le falta el correo o la dirección, se ofrece completarlos (quedan guardados para la próxima).
        if (!r.customer.email || !r.customer.address) { setDocResult({ source: 'addemail', customer: r.customer }); setDocEmail(''); setDocAddress('') } else clearDoc()
      } else if (r.source === 'set') { setDocResult(r); setDocName(r.taxpayer.razonSocial); setDocEmail(''); setDocAddress('') }
      else { setDocResult(r); setDocName(''); setDocEmail(''); setDocAddress('') }
    } catch (e: any) { toast(e.message, true) } finally { setDocBusy(false) }
  }
  async function createFromLookup() {
    try {
      const digits = docLookup.replace(/\D/g, '')
      const email = docEmail.trim() || null
      const address = docAddress.trim() || null
      const body = docResult.source === 'set'
        ? { name: docName.trim(), ruc: docResult.taxpayer.ruc, document: docResult.taxpayer.ruc, doc_type: 'ruc', taxpayer: true, persona: docName.includes(',') ? 'FISICA' : 'JURIDICA', email, address }
        : { name: docName.trim(), ruc: digits, document: digits, doc_type: 'ci', taxpayer: false, persona: 'FISICA', email, address }
      if (body.name.length < 2) { toast('Escribí el nombre del cliente', true); return }
      if (!isEmail(email ?? '')) { toast('Escribí el correo del cliente: es obligatorio para enviarle la factura', true); return }
      const c = await api('/customers', { body })
      pickCustomer(c); setSaleEmail(c.email ?? email ?? ''); clearDoc(); toast('Cliente agregado para la factura')
    } catch (e: any) { toast(e.message, true) }
  }
  // Completa el correo y/o la dirección de un cliente ya existente; quedan guardados para las próximas facturas.
  async function saveCustomerData(id: number) {
    const email = docEmail.trim(), address = docAddress.trim()
    if (email && !isEmail(email)) { toast('Escribí un correo válido', true); return }
    if (!email && !docResult?.customer?.email) { toast('Escribí el correo del cliente: es obligatorio para enviarle la factura', true); return }
    if (!email && !address) { toast('Escribí el correo o la dirección', true); return }
    const body: Record<string, string> = {}
    if (email) body.email = email
    if (address) body.address = address
    try { const c = await api('/customers/' + id, { method: 'PUT', body }); setCustomers((list) => list.map((x) => (x.id === id ? c : x))); if (c.email) setSaleEmail(c.email); clearDoc(); toast('Datos del cliente guardados') } catch (e: any) { toast(e.message, true) }
  }

  const units = cart.reduce((s, l) => s + l.qty, 0)
  const narrow = typeof window !== 'undefined' && window.innerWidth < 420
  if (cashOpen === false) return <div className="card"><h1>Caja cerrada</h1><p className="muted">Abrí la caja en la sección <b>Caja</b> para empezar a vender.</p></div>

  return (
    <>
      <div className="pos pos-modern">
        <div className="pos-left">
          {last && <div className="pos-last-bar" role="status"><span className="pill ok">Última venta {last.number} · {gs(last.total)}{last.change_given > 0 && ` · vuelto ${gs(last.change_given)}`}</span>{last.shipment && Number(last.credit_amount) > 0 && <span className="pill warn">Envío · pendiente de cobro {gs(last.credit_amount)}</span>}{!last.invoice && <span className="pos-last-receptor">Ticket <b>sin factura</b></span>}{!last.invoice && <button className="primary small" onClick={() => { try { printTicket(last, shop) } catch (e: any) { toast(e.message, true) } }}>🧾 Imprimir ticket</button>}{last.invoice && <span className="pos-last-receptor" title="A nombre de quién salió la factura">Factura a: <b>{last.invoice.customer_ruc ? `${last.invoice.customer_name} · ${last.invoice.customer_ruc}` : 'Consumidor final (sin nombre)'}</b></span>}{last.invoice?.cdc && <button className="primary small" onClick={() => openKude(last.invoice.id).catch((e) => toast(e.message, true))}>🖨 Imprimir factura</button>}{last.invoice && last.invoice.status !== 'approved' && <Link className="pill warn" title={last.invoice.error || ''} to={`/facturacion?open=${last.invoice.id}`}>factura {last.invoice.status === 'rejected' ? 'rechazada' : 'pendiente'}</Link>}{last.shipment && Number(last.credit_amount) > 0 && <Link to="/sales?pending=1">Pendientes de cobro</Link>}<Link to="/sales">{['owner', 'admin'].includes(user?.role ?? '') ? 'Ver o anular venta' : 'Ver venta'}</Link>{last.invoice && <Link to={`/facturacion?open=${last.invoice.id}`}>Ver factura</Link>}<button type="button" className="pos-last-close" aria-label="Ocultar última venta" onClick={() => setLast(null)}>×</button></div>}
          <section className="card pos-catalog" aria-label="Catálogo de productos">
            <div className="pos-section-heading"><div><span className="pos-kicker">SELECCIONÁ PRODUCTOS</span><h2>Catálogo</h2></div><div className="pos-heading-side">
              {held.length > 0 && <button type="button" className="small pos-pend-btn" onClick={() => setPendOpen('held')}>Suspendidas y presupuestos <b>{held.length}</b></button>}
              {ready.length > 0 && !wo && <button type="button" className="small pos-pend-btn" onClick={() => setPendOpen('ready')}>Impresiones listas <b>{ready.length}</b></button>}
              <span className="pos-catalog-count">{results.length} disponibles para elegir</span></div></div>
            <div className="pos-search"><Icon name="search" size={19} /><input ref={input} autoFocus={!isTouch()} enterKeyHint="search" aria-label="Buscar productos" placeholder="Buscar por nombre, código o escanear código de barras…" value={q}
              onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && onEnter()} /><button type="button" className="small" onClick={() => setCam('single')} title="Escanear con la cámara de esta pantalla" aria-label="Escanear con la cámara">📷</button><button type="button" className="small" onClick={linkPhone} title="Usar el celular como lector" aria-label="Usar el celular como lector">📱</button></div>
            <div className="results pos-results">
              {(isTouch() ? results.slice(0, tileLimit) : results).map((p) => (
                <button key={p.id} className="tile pos-product" onClick={() => { add(p); if (p.kind === 'product' && p.available <= 0) toast(`+1 ${p.name} · sin stock, se vende igual`, true) }} aria-label={`${p.name}, ${gs(p.sell_price ?? p.price)}. Agregar al carrito`}>
                  <span className="pos-product-visual">{p.image_url ? <img src={thumbUrl(p.image_url)} alt="" width={96} height={96} loading={isTouch() ? 'eager' : 'lazy'} /> : <Icon name={productIcon(p.name, p.kind === 'service')} size={29} />}</span>
                  <span className="pos-product-body"><span className="pos-product-name">{p.name}</span><span className="pos-product-code">{p.code}</span><span className="pos-product-bottom"><strong>{gs(p.sell_price ?? p.price)}{p.on_offer && <s className="muted" style={{ marginLeft: 6, fontWeight: 400, fontSize: 12 }}>{gs(p.price)}</s>}</strong>{p.kind === 'product' && <small className={p.available <= p.min_stock ? 'low' : ''}>{p.available} disp.</small>}</span></span>
                  <span className="pos-product-add" aria-hidden="true"><Icon name="plus" size={16} /></span>
                </button>
              ))}
            </div>
            {isTouch() && results.length > tileLimit && <button type="button" className="pos-more" onClick={() => setTileLimit((n) => n + PHONE_TILES)}>Ver más productos ({results.length - tileLimit})</button>}
            {!results.length && <p className="pos-no-results muted">No hay productos con esa búsqueda.</p>}
          </section>
          {pendOpen === 'held' && held.length > 0 && (
            <Modal title="Suspendidas y presupuestos" onClose={() => setPendOpen(null)}>
              {!!cart.length && <div className="warnbox">Terminá o cancelá la venta actual para retomar otra.</div>}
              {held.map((h) => <div key={h.id} className="row pos-pend-row">
                <span><span className="pill">{h.kind === 'quote' ? 'Presupuesto' : 'Suspendida'}</span> {h.label}</span>
                <button onClick={() => { setPendOpen(null); resume(h) }} disabled={!!cart.length || busy}>Retomar</button></div>)}
            </Modal>
          )}
          {pendOpen === 'ready' && ready.length > 0 && !wo && (
            <Modal title="Trabajos de impresión listos para entregar" onClose={() => setPendOpen(null)}>
              {!!cart.length && <div className="warnbox">Terminá o cancelá la venta actual para cobrar un trabajo.</div>}
              {ready.map((w) => <div key={w.id} className="row pos-pend-row">
                <span><b>{w.number}</b> {w.customer_name} · {w.description} · {gs(w.price)}{Number(w.deposit) > 0 && <span className="pill ok" style={{ marginLeft: 6 }}>anticipo {gs(w.deposit)}</span>}</span>
                <button onClick={() => { setPendOpen(null); loadWorkOrder(w) }} disabled={!!cart.length || busy}>Cobrar</button></div>)}
            </Modal>
          )}
        </div>
        <section className="card pos-cart" id="cart" aria-label="Venta actual">
          <div className="pos-cart-head"><div className="pos-cart-icon"><Icon name="bag" size={22} /></div><div><span className="pos-kicker">VENTA ACTUAL</span><h2>Carrito <span>{units}</span></h2></div><button ref={cancelTrigger} className="pos-clear" onClick={() => setConfirmCancel(true)} disabled={!cart.length || busy}><Icon name="trash" size={16} /> Cancelar venta</button></div>
          <div className="pos-cart-items">
            {cart.map((line) => (
              <div className="pos-cart-line" key={line.id}>
                <span className="pos-cart-thumb">{line.image_url ? <img src={thumbUrl(line.image_url)} alt="" decoding="async" /> : <Icon name={productIcon(line.name, line.service)} size={21} />}</span>
                <div className="pos-line-main"><b>{line.name}</b><small>{gs(line.price)} por unidad{!line.service && line.available !== null && line.available <= 0 && <span className="pill bad" style={{ marginLeft: 6 }}>sin stock</span>}{line.promo && <span className="pill ok" style={{ marginLeft: 6 }}>{line.promo}</span>}{line.discount > 0 && <span className="pill warn" style={{ marginLeft: 6 }}>desc. {gs(line.discount)}</span>}</small></div>
                <strong className="pos-line-total">{gs(line.price * line.qty - line.discount)}</strong>
                {/* Controles de la línea, todos en una fila y a la misma altura: IVA · cantidad · descuento · quitar */}
                <div className="pos-line-controls">
                  {line.taxRate !== undefined && <select className={'pos-tax-select tax-' + line.taxRate} value={line.taxRate} onChange={(e) => setLineTax(line.id, Number(e.target.value))} aria-label={`IVA de ${line.name}`} title="IVA de este producto en la factura">
                    {/* En el celular el texto corto entra junto a la cantidad sin cortarse */}
                    <option value={0}>Exenta</option><option value={5}>{narrow ? '5%' : 'IVA 5%'}</option><option value={10}>{narrow ? '10%' : 'IVA 10%'}</option>
                  </select>}
                  <div className="pos-stepper"><button onClick={() => changeQty(line.id, -1)} disabled={!!wo} aria-label={`Restar una unidad de ${line.name}`}><Icon name="minus" size={14} /></button><span aria-label={`${line.qty} unidades`}>{line.qty}</span><button onClick={() => changeQty(line.id, 1)} disabled={!!wo} aria-label={`Sumar una unidad de ${line.name}`}><Icon name="plus" size={14} /></button></div>
                  <div className="pos-line-actions">
                    <button className={line.discount > 0 ? 'on' : ''} onClick={() => setDisc({ id: line.id, name: line.name, base: line.price * line.qty, kind: 'pct', value: line.discount ? Math.round((line.discount / (line.price * line.qty)) * 100) : 0, reason: line.reason ?? '' })} aria-label={`Descuento a ${line.name}`} title="Descuento" disabled={!!wo}>%</button>
                    <button className="danger-ghost" onClick={() => removeLine(line.id)} aria-label={`Quitar ${line.name}`} title="Quitar producto"><Icon name="trash" size={15} /></button>
                  </div>
                </div>
                {line.taxRate !== undefined && line.taxRate !== line.productTax && <div className="pos-line-note">{canEditProducts
                  ? <>IVA cambiado solo en esta venta · <button type="button" className="link small" onClick={() => saveTaxToProduct(line)}>Guardar en el producto</button></>
                  : <small className="muted">IVA cambiado solo en esta venta</small>}</div>}
              </div>
            ))}
            {!cart.length && <div className="pos-empty"><span><Icon name="bag" size={34} /></span><b>Tu carrito está vacío</b><p>Elegí un producto del catálogo para empezar una venta.</p></div>}
          </div>
          {globalDisc > 0 && <div className="pos-deposit"><span>Descuento general</span><b>− {gs(globalDisc)}</b><span>{saleReason}</span><button className="small" onClick={() => { setGlobalDisc(0); setSaleReason('') }}>Quitar</button></div>}
          <div className="pos-cart-total"><span>{units} {units === 1 ? 'producto' : 'productos'}{cart.length > 0 && !wo && <button className="small" style={{ marginLeft: 8 }} onClick={() => setDisc({ id: 0, name: 'toda la venta', base: subtotal, kind: 'pct', value: 0, reason: saleReason })}>Descuento general</button>}</span><div><small>Total de la venta</small><strong>{gs(total)}</strong></div></div>
          {cart.length > 0 && <TaxSummary t={taxes} />}
          {wo && Number(wo.deposit) > 0 && <div className="pos-deposit"><span>Anticipo ya cobrado</span><b>− {gs(wo.deposit)}</b><span>Saldo pendiente</span><b>{gs(due)}</b></div>}
          <div className="pos-payment">
            <div className="pos-payment-heading"><div><span className="pos-kicker">COBRO</span><h3>Forma de pago</h3></div><span>Podés combinar medios</span></div>
            {posCfg.invoicing && !ship && <div className="pos-receipt" role="group" aria-label="Comprobante de la venta">
              <button type="button" className={receipt === 'ticket' ? 'selected' : ''} aria-pressed={receipt === 'ticket'} onClick={() => setReceipt('ticket')}><Icon name="ticket" size={20} /><span><b>Ticket</b><small>Venta directa, sin datos</small></span></button>
              <button type="button" className={receipt === 'invoice' ? 'selected' : ''} aria-pressed={receipt === 'invoice'} onClick={() => setReceipt('invoice')}><Icon name="receipt" size={20} /><span><b>Factura electrónica</b><small>Con RUC o cédula y correo</small></span></button>
            </div>}
            <label className="pos-customer">Cliente<select value={customerId} onChange={(e) => setCustomerId(e.target.value)}><option value="">Consumidor final</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}{c.ruc ? ` · ${c.ruc}` : ''}</option>)}</select></label>
            {invoice && <>
            <div className={'pos-receptor' + (selectedCustomer?.ruc ? ' ok' : '')}>Factura a nombre de: <b>{selectedCustomer ? `${selectedCustomer.name}${selectedCustomer.ruc ? ' · ' + selectedCustomer.ruc : ''}` : 'Consumidor final (sin nombre)'}</b>{selectedCustomer && <small className="pos-receptor-addr">{selectedCustomer.address ? `Dirección: ${selectedCustomer.address}` : 'Sin dirección cargada'}</small>}</div>
            <div className="pos-doc">
              <div className="row" style={{ gap: 6 }}>
                <input style={{ flex: 1 }} value={docLookup} onChange={(e) => { setDocLookup(e.target.value); setDocResult(null) }} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), lookupDoc())} placeholder="RUC o cédula para facturar" inputMode="numeric" aria-label="RUC o cédula" />
                <button type="button" onClick={lookupDoc} disabled={docBusy || !docLookup.trim()}>{docBusy ? '…' : 'Buscar'}</button>
              </div>
              {pendingDoc && !docResult && <p className="pos-payment-warning" style={{ margin: '6px 0 0' }}>Tocá <b>Buscar</b> para poner este documento en la factura.</p>}
              {docResult?.source === 'set' && <div className="okbox" style={{ padding: 8 }}>
                <b>Encontrado en SET:</b> {docResult.taxpayer.ruc}
                <input style={{ width: '100%', marginTop: 6 }} value={docName} onChange={(e) => setDocName(e.target.value)} aria-label="Razón social" />
                <input style={{ width: '100%', marginTop: 6 }} value={docAddress} onChange={(e) => setDocAddress(e.target.value)} placeholder="Dirección del cliente (opcional)" aria-label="Dirección del cliente" autoComplete="off" />
                <input type="email" style={{ width: '100%', marginTop: 6 }} value={docEmail} onChange={(e) => setDocEmail(e.target.value)} placeholder="Correo del cliente (obligatorio)" aria-label="Correo del cliente" required aria-invalid={!!docEmail && !isEmail(docEmail)} />
                <div className="row" style={{ marginTop: 6 }}><button type="button" className="primary small" onClick={createFromLookup} disabled={!isEmail(docEmail)}>Usar para la factura</button><button type="button" className="small" onClick={clearDoc}>Cancelar</button></div>
              </div>}
              {docResult?.source === 'none' && <div className="warnbox" style={{ padding: 8 }}>
                Ese documento no está en SET (cédula de no contribuyente). Escribí el nombre:
                <input style={{ width: '100%', marginTop: 6 }} value={docName} onChange={(e) => setDocName(e.target.value)} placeholder="Nombre y apellido" aria-label="Nombre del cliente" />
                <input style={{ width: '100%', marginTop: 6 }} value={docAddress} onChange={(e) => setDocAddress(e.target.value)} placeholder="Dirección del cliente (opcional)" aria-label="Dirección del cliente" autoComplete="off" />
                <input type="email" style={{ width: '100%', marginTop: 6 }} value={docEmail} onChange={(e) => setDocEmail(e.target.value)} placeholder="Correo del cliente (obligatorio)" aria-label="Correo del cliente" required aria-invalid={!!docEmail && !isEmail(docEmail)} />
                <div className="row" style={{ marginTop: 6 }}><button type="button" className="primary small" onClick={createFromLookup} disabled={docName.trim().length < 2 || !isEmail(docEmail)}>Agregar y usar</button><button type="button" className="small" onClick={clearDoc}>Cancelar</button></div>
              </div>}
              {docResult?.source === 'addemail' && <div className="okbox" style={{ padding: 8 }}>
                <b>{docResult.customer.name}</b> ya está seleccionado. Completá sus datos para la factura (quedan guardados):
                {!docResult.customer.address && <input style={{ width: '100%', marginTop: 6 }} value={docAddress} onChange={(e) => setDocAddress(e.target.value)} placeholder="Dirección del cliente" aria-label="Dirección del cliente" autoComplete="off" />}
                {!docResult.customer.email && <input type="email" style={{ width: '100%', marginTop: 6 }} value={docEmail} onChange={(e) => setDocEmail(e.target.value)} placeholder="Correo del cliente (obligatorio)" aria-label="Correo del cliente" required />}
                <div className="row" style={{ marginTop: 6 }}><button type="button" className="primary small" onClick={() => saveCustomerData(docResult.customer.id)} disabled={!docResult.customer.email && !isEmail(docEmail)}>Guardar datos</button><button type="button" className="small" onClick={clearDoc}>Ahora no</button></div>
              </div>}
            </div>
            <label className="pos-invoice-email"><span>Correo para la factura {posCfg.emailRequired ? <span className="req" aria-hidden="true">*</span> : <small>(opcional)</small>}</span>
              <input type="email" value={saleEmail} onChange={(e) => setSaleEmail(e.target.value)} placeholder="cliente@correo.com" aria-label="Correo para enviar la factura" required={posCfg.emailRequired} aria-invalid={!!saleEmail && !emailOk} autoComplete="off" inputMode="email" />
            </label>
            {cart.length > 0 && emailMissing && <p className="pos-payment-warning" style={{ marginTop: 4 }}>{saleEmail.trim() ? 'El correo no es válido.' : <>Escribí el correo del cliente para la factura electrónica, o elegí <b>Ticket</b> para vender sin datos.</>}</p>}
            </>}
            <div className="pos-pay-label">Pago al contado</div>
            <div className="pos-methods">{METHODS.map(({ key, label, icon, detail }) => <button key={key} type="button" className={'pos-method' + (key in pays ? ' selected' : '')} aria-pressed={key in pays} onClick={() => togglePayment(key)} disabled={!cart.length}><Icon name={icon} size={21} /><span><b>{label}</b><small>{detail}</small></span></button>)}</div>
            {METHODS.filter(({ key }) => key in pays).map(({ key, label, icon }) => <label className="pos-pay-input" key={key}><span><Icon name={icon} size={17} /> {label}</span><div><small>Gs.</small><NumInput min={0} step={1} inputMode="numeric" aria-label={`Monto en ${label.toLowerCase()}`} value={pays[key]} onChange={(e) => setPaymentAmount(key, e.target.value)} /></div></label>)}
            <button type="button" className={'pos-credit' + (onCredit ? ' selected' : '')} aria-pressed={onCredit} onClick={() => { if (!onCredit && autoCash) { setAutoCash(false); setPays({}) } setShip(null); setOnCredit((current) => !current) }} disabled={!cart.length}><Icon name="credit" size={22} /><span><b>Venta a crédito</b><small>Dejar el saldo pendiente al cliente</small></span><span className="pos-credit-check">{onCredit ? '✓' : ''}</span></button>
            {onCredit && <div className="pos-credit-info">{creditAmount > 0 ? <><span>Saldo a crédito</span><b>{gs(creditAmount)}</b></> : <span>El pago seleccionado cubre el total.</span>}{selectedCustomer && <small>Cupo disponible: {gs(availableCredit)}</small>}</div>}
            {needsCustomer && <p className="pos-payment-warning">Elegí un cliente para registrar el saldo a crédito.</p>}
            {creditExceedsLimit && <p className="pos-payment-warning">El saldo supera el cupo disponible del cliente.</p>}
            <button type="button" className={'pos-credit pos-ship' + (ship ? ' selected' : '')} aria-pressed={!!ship} disabled={!cart.length || !!wo} onClick={() => {
              if (ship) { setShip(null); setAutoCash(true); return }
              setOnCredit(false); setAutoCash(false); setPays({})
              setShip({ name: selectedCustomer?.name ?? '', phone: selectedCustomer?.phone ?? '', address: selectedCustomer?.address ?? '', carrier: '', tracking: '', note: '' })
            }}><Icon name="truck" size={22} /><span><b>Envío – cobro pendiente</b><small>Sale del stock ya; se cobra cuando el cliente paga</small></span><span className="pos-credit-check">{ship ? '✓' : ''}</span></button>
            {ship && <div className="pos-ship-form">
              <div className="pos-credit-info">{creditAmount > 0 ? <><span>Queda pendiente de cobro</span><b>{gs(creditAmount)}</b></> : <span>El pago cargado cubre el total: se registra como envío ya cobrado.</span>}<small>Si te pagaron una parte (seña), cargala arriba en «Pago al contado».</small></div>
              {selectedCustomer ? <p className="pos-ship-who">Cliente: <b>{selectedCustomer.name}</b></p>
                : <input value={ship.name} onChange={(e) => setShip({ ...ship, name: e.target.value })} placeholder="Nombre de quien recibe *" aria-label="Nombre de quien recibe" autoComplete="off" aria-invalid={shipNameMissing} />}
              <input value={ship.phone} onChange={(e) => setShip({ ...ship, phone: e.target.value })} placeholder="Teléfono / WhatsApp" aria-label="Teléfono del cliente" inputMode="tel" autoComplete="off" />
              <input value={ship.address} onChange={(e) => setShip({ ...ship, address: e.target.value })} placeholder="Ciudad / dirección de entrega" aria-label="Dirección de entrega" autoComplete="off" />
              <div className="pos-ship-row">
                <input value={ship.carrier} onChange={(e) => setShip({ ...ship, carrier: e.target.value })} placeholder="Transportadora" aria-label="Transportadora" list="pos-carriers" autoComplete="off" />
                <input value={ship.tracking} onChange={(e) => setShip({ ...ship, tracking: e.target.value })} placeholder="N.º de guía" aria-label="Número de guía" autoComplete="off" />
              </div>
              <datalist id="pos-carriers">{recentCarriers().map((c) => <option key={c} value={c} />)}</datalist>
              <input value={ship.note} onChange={(e) => setShip({ ...ship, note: e.target.value })} placeholder="Nota (ej.: paga al recibir)" aria-label="Nota del envío" autoComplete="off" />
              {shipNameMissing && <p className="pos-payment-warning" style={{ margin: 0 }}>Escribí el nombre de quien recibe el envío.</p>}
              <small className="muted">Sale con ticket. La factura se emite al cobrar, desde Ventas → Pendientes de cobro.</small>
            </div>}
            {invalidOverpayment && <p className="pos-payment-warning">El vuelto solo puede salir del efectivo recibido. Revisá los importes.</p>}
            {!onCredit && !ship && creditAmount > 0 && cart.length > 0 && <p className="pos-payment-hint">Faltan {gs(creditAmount)} para completar el pago.</p>}
            {change > 0 && !invalidOverpayment && <div className="pos-change"><span>Vuelto en efectivo</span><b>{gs(change)}</b></div>}
          </div>
          <button className="primary pos-charge" disabled={!canCharge} onClick={() => setReview(true)}><Icon name="tick" size={20} />{busy ? 'Procesando…' : ship ? 'Despachar envío' : onCredit && creditAmount > 0 ? 'Confirmar venta a crédito' : 'Cobrar venta'}</button>
          <div className="pos-secondary-actions"><button disabled={!cart.length || busy || !!wo} onClick={() => hold('hold')}><Icon name="pause" size={16} /> Suspender</button><button disabled={!cart.length || busy || !!wo} onClick={() => hold('quote')}><Icon name="receipt" size={16} /> Presupuesto</button></div>
        </section>
      </div>
      {cam !== 'off' && <Modal title={cam === 'continuous' ? 'Escaneo continuo' : 'Escanear producto'} onClose={() => setCam('off')} footer={<button className="primary" onClick={() => setCam('off')}>Listo</button>}>
        <Scanner continuous={cam === 'continuous'} onClose={() => setCam('off')} onScan={(r) => addByCode(r.code, 'cámara')} hint={cam === 'continuous' ? 'Cada lectura suma 1 al carrito' : undefined} />
        <p className="muted">{cart.reduce((a, l) => a + l.qty, 0)} unidades en el carrito · {gs(total)}</p></Modal>}
      {phone && <Modal title="Celular como lector" onClose={() => { api('/scan/links/' + phone.id, { method: 'DELETE' }).catch(() => {}); setPhone(null) }} footer={<button onClick={() => { api('/scan/links/' + phone.id, { method: 'DELETE' }).catch(() => {}); setPhone(null) }}>Desvincular</button>}>
        <div style={{ textAlign: 'center' }}><img src={phone.qr} alt="Código QR para vincular el celular" width={240} height={240} />
          <p><span className={'pill ' + (phone.status === 'linked' ? 'ok' : 'warn')}>{phone.status === 'linked' ? 'Celular vinculado' : 'Esperando al celular'}</span></p>
          <p className="muted">Escaneá este QR con el celular. Cada código que lea con su cámara se suma a este carrito. El enlace vence a los 15 minutos. Podés dejar esta ventana abierta y seguir vendiendo.</p></div></Modal>}
      {disc && <Modal title={'Descuento a ' + disc.name} onClose={() => setDisc(null)} footer={<><button onClick={() => setDisc(null)}>Cancelar</button><button className="primary" disabled={!disc.value} onClick={() => {
        const amount = disc.kind === 'pct' ? Math.round(disc.base * Math.min(disc.value, 100) / 100) : Math.min(disc.value, disc.base)
        if (disc.id === 0) { setGlobalDisc(amount); setSaleReason(disc.reason) } else setCart((c) => c.map((l) => (l.id === disc.id ? { ...l, discount: amount, reason: disc.reason } : l)))
        setDisc(null) }}>Aplicar</button></>}>
        <div className="form"><Field label="Tipo"><select value={disc.kind} onChange={(e) => setDisc({ ...disc, kind: e.target.value, value: 0 })}><option value="pct">Porcentaje</option><option value="amt">Monto en Gs.</option></select></Field>
          <Field label={disc.kind === 'pct' ? 'Porcentaje' : 'Monto'}>{disc.kind === 'pct' ? <NumInput min={0} max={100} value={disc.value} onChange={(e) => setDisc({ ...disc, value: Number(e.target.value) })} /> : <Money value={disc.value} onChange={(n) => setDisc({ ...disc, value: n })} />}</Field>
          <Field label="Motivo" span={2}><input value={disc.reason} onChange={(e) => setDisc({ ...disc, reason: e.target.value })} placeholder="Cliente frecuente, envase dañado…" /></Field></div>
        <p className="muted">Descuento: <b>{gs(disc.kind === 'pct' ? Math.round(disc.base * Math.min(disc.value, 100) / 100) : Math.min(disc.value, disc.base))}</b> sobre {gs(disc.base)}. Hasta el 10% lo aplica el cajero; más requiere la clave de un responsable.</p></Modal>}
      {auth && <Modal title="Requiere autorización" onClose={() => setAuth(null)} footer={<><button onClick={() => setAuth(null)}>Cancelar</button><button className="primary" disabled={!auth.username || !auth.password} onClick={async () => {
        try { const r = await api('/sales/authorize', { body: { username: auth.username, password: auth.password } }); setApproval(r.token); if (!saleReason) setSaleReason(cart.find((l) => l.reason)?.reason ?? 'Autorizado por ' + r.approver); toast('Autorizado por ' + r.approver + ': volvé a cobrar'); setAuth(null) } catch (e: any) { toast(e.message, true) } }}>Autorizar</button></>}>
        <div className="warnbox">{auth.message}</div><p className="muted">Un responsable (administrador) ingresa su usuario y contraseña. Queda registrado quién autorizó y por qué.</p>
        <div className="form"><Field label="Usuario del responsable"><input autoFocus value={auth.username} onChange={(e) => setAuth({ ...auth, username: e.target.value })} /></Field><Field label="Contraseña"><input type="password" value={auth.password} onChange={(e) => setAuth({ ...auth, password: e.target.value })} /></Field>
          <Field label="Motivo" span={2}><input value={saleReason} onChange={(e) => setSaleReason(e.target.value)} placeholder="Motivo del descuento" /></Field></div></Modal>}
      {review && <Modal title="Confirmá la venta" onClose={() => setReview(false)} footer={<><button onClick={() => setReview(false)}>Volver</button><button className="primary" disabled={busy || !canCharge || (invoice && pendingDoc)} onClick={charge}>{busy ? 'Procesando…' : invoice && pendingDoc ? 'Primero aplicá el documento ↑' : ship ? 'Confirmar y despachar' : invoice ? 'Confirmar, cobrar y facturar' : 'Confirmar y cobrar'}</button></>}>
        <div className="pos-review">
          {invoice && pendingDoc && <div className="warnbox" style={{ padding: 10 }}>
            Escribiste el documento <b>{docLookup}</b> pero todavía no se aplicó a la venta: la factura saldría <b>sin nombre</b>.
            <div className="row" style={{ marginTop: 8 }}><button type="button" className="primary small" onClick={() => { setReview(false); if (!docResult) lookupDoc() }}>Volver y aplicarlo</button><button type="button" className="small" onClick={clearDoc}>Facturar como consumidor final</button></div>
          </div>}
          <div className="pos-review-items">
            {cart.map((l) => <div className="pos-review-item" key={l.id}>
              <div className="pos-review-name"><b>{l.name}</b><small>{l.qty} × {gs(l.price)}{l.discount ? ` · desc. −${gs(l.discount)}` : ''} · <span className={'pos-tax-tag tax-' + (l.taxRate ?? 10)}>{TAX_LABEL[l.taxRate ?? 10]}</span></small></div>
              <b className="pos-review-line">{gs(l.price * l.qty - l.discount)}</b>
            </div>)}
          </div>
          <div className="pos-review-sum">
            {globalDisc > 0 && <div><span>Descuento general</span><b>− {gs(globalDisc)}</b></div>}
            {wo && Number(wo.deposit) > 0 && <div><span>Anticipo ya cobrado</span><b>− {gs(wo.deposit)}</b></div>}
            <div className="pos-review-taxes"><TaxSummary t={taxes} /></div>
            <div className="pos-review-total"><span>Total a cobrar</span><b>{gs(due)}</b></div>
            {METHODS.filter(({ key }) => key in pays && Number(pays[key]) > 0).map(({ key, label }) => <div key={key}><span>{label} recibido</span><b>{gs(Number(pays[key]))}</b></div>)}
            {change > 0 && <div><span>Vuelto en efectivo</span><b>{gs(change)}</b></div>}
            {onCredit && creditAmount > 0 && <div><span>A crédito{selectedCustomer ? ' · ' + selectedCustomer.name : ''}</span><b>{gs(creditAmount)}</b></div>}
            {ship && <>
              <div className="pos-review-pending"><span>Pendiente de cobro</span><b>{gs(creditAmount)}</b></div>
              <div><span>Envío a</span><b>{selectedCustomer?.name ?? ship.name}{ship.phone ? ' · ' + ship.phone : ''}</b></div>
              {ship.carrier && <div><span>Transportadora</span><b>{ship.carrier}{ship.tracking ? ' · guía ' + ship.tracking : ''}</b></div>}
            </>}
            {invoice ? <>
              {saleEmail.trim() && <div><span>Factura por correo a</span><b>{saleEmail.trim()}</b></div>}
              <div><span>Factura a nombre de</span><b>{selectedCustomer ? `${selectedCustomer.name}${selectedCustomer.ruc ? ' · ' + selectedCustomer.ruc : ''}` : 'Consumidor final (sin nombre)'}</b></div>
            </> : <div><span>Comprobante</span><b>Ticket (sin factura)</b></div>}
          </div>
          <p className="muted" style={{ margin: 0 }}>{ship ? 'Al confirmar, el artículo sale del stock y la venta queda pendiente de cobro hasta que registres el pago en Ventas.' : 'Revisá los datos: al confirmar se registra la venta y se descuenta el stock.'}</p>
        </div></Modal>}
      {busy && phase && <div className="pos-processing" role="alertdialog" aria-modal="true" aria-live="assertive" aria-label="Procesando el cobro">
        <div className="pos-processing-card card"><span className="pos-spinner" aria-hidden="true" /><b>{PHASE_TEXT[phase]}</b>
          <small>{invoice ? 'Venta con factura electrónica' : 'Venta con ticket'} · {gs(due)}</small></div></div>}
      {unsure && <div className="pos-dialog-backdrop"><div className="pos-dialog card pos-unsure" role="dialog" aria-modal="true" aria-labelledby="pos-unsure-title">
        {unsure.checking ? <><span className="pos-spinner" aria-hidden="true" /><h2 id="pos-unsure-title">Verificando si la venta llegó…</h2><p>Estamos preguntando al servidor. No vuelvas a cobrar todavía.</p></>
          : unsure.notFound ? <><span className="pos-dialog-icon"><Icon name="close" size={23} /></span><h2 id="pos-unsure-title">La venta NO se registró</h2>
            <p>El servidor confirma que este cobro no llegó: <b>no se vendió ni se facturó</b>. El carrito sigue cargado; podés cobrar de nuevo.</p>
            <div><button onClick={() => { clearPending(); setUnsure(null) }}>Revisar el carrito</button><button className="primary" onClick={() => { setUnsure(null); charge() }}>Cobrar de nuevo</button></div></>
          : <><span className="pos-dialog-icon"><Icon name="wifioff" size={23} /></span><h2 id="pos-unsure-title">No pudimos confirmar la venta</h2>
            <p>{unsure.message} Puede que se haya registrado. <b>No la cargues de nuevo</b>: tocá Verificar y te decimos con certeza si se vendió y facturó.</p>
            <div><button className="primary" onClick={verifyPending}>Verificar ahora</button></div></>}
      </div></div>}
      {done && <div className="pos-dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setDone(null)}><div className="pos-dialog card pos-done" role="dialog" aria-modal="true" aria-labelledby="pos-done-title">
        <span className="pos-done-icon"><Icon name="tick" size={30} /></span>
        <h2 id="pos-done-title">Venta {done.number} registrada</h2>
        <p className="pos-done-total">{gs(done.total)}{Number(done.change_given) > 0 && <> · vuelto <b>{gs(done.change_given)}</b></>}</p>
        {(done.duplicate || done.recovered) && <p className="muted">Ya estaba registrada: no se cobró ni se facturó dos veces.</p>}
        {done.shipment && Number(done.credit_amount) > 0 && <p className="pill warn">Envío · pendiente de cobro {gs(done.credit_amount)}</p>}
        {done.invoice ? (done.invoice.status === 'approved'
          ? <div className="okbox pos-done-inv"><b>Factura {done.invoice.provider_number || done.invoice.number} aprobada por SET</b><small>A nombre de {done.invoice.customer_ruc ? `${done.invoice.customer_name} · ${done.invoice.customer_ruc}` : 'consumidor final'}</small></div>
          : <div className="warnbox pos-done-inv"><b>La venta está hecha, pero la factura quedó {done.invoice.status === 'rejected' ? 'rechazada' : 'pendiente'}.</b><small>{done.invoice.error ? done.invoice.error + ' · ' : ''}No cobres de nuevo: corregila o reenviala desde Facturación.</small></div>)
          : <p className="muted">Ticket sin factura</p>}
        <div>
          {done.invoice?.cdc ? <button onClick={() => openKude(done.invoice.id).catch((e) => toast(e.message, true))}><Icon name="print" size={16} /> Imprimir factura</button>
            : done.invoice ? <button onClick={() => navigate(`/facturacion?open=${done.invoice.id}`)}>Ver factura</button>
            : <button onClick={() => { try { printTicket(done, shop) } catch (e: any) { toast(e.message, true) } }}><Icon name="print" size={16} /> Imprimir ticket</button>}
          <button className="primary" autoFocus onClick={() => setDone(null)}>Nueva venta</button>
        </div>
      </div></div>}
      {confirmCancel && <div className="pos-dialog-backdrop"><div className="pos-dialog card" role="dialog" aria-modal="true" aria-labelledby="pos-cancel-title"><span className="pos-dialog-icon"><Icon name="trash" size={23} /></span><h2 id="pos-cancel-title">¿Cancelar esta venta?</h2><p>Se quitarán los {units} {units === 1 ? 'producto' : 'productos'} del carrito y los importes cargados. La venta todavía no fue registrada.</p><div><button ref={cancelBack} onClick={() => { setConfirmCancel(false); cancelTrigger.current?.focus() }}>Seguir vendiendo</button><button className="danger" onClick={() => { reset(); toast('Venta actual cancelada') }}>Sí, cancelar venta</button></div></div></div>}
      {cart.length > 0 && !cartInView && <button type="button" className="pos-bar" onClick={() => document.getElementById('cart')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}><span>{units} {units === 1 ? 'artículo' : 'artículos'}</span><b>{gs(total)}</b><span>Ver carrito ›</span></button>}
    </>
  )
}
