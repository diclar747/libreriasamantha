import { InstallBanner, useOnline } from '../pwa'
import { LogoMark, LogoWord } from '../components/Logo'
import type React from 'react'
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, NavLink, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { gs, useApp } from '../api'
import { fileToBase64, NumInput } from '../ui'
import { Icon } from '../components/Icons'
import ThemePicker from '../components/ThemePicker'
import './store.css'
import { AccountArea, CustomerProvider, ForgotPage, LoginPage, RegisterPage, ResetPage, VerifyPage, cust, fmtDT, uid, useCustomer } from './Account'
import { pushSupported, subscribeOffers } from '../push'

async function shop<T = any>(path: string, body?: unknown): Promise<T> {
  const res = await fetch('/api/shop' + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error ?? `Error ${res.status}`)
  return data
}

interface CartItem { id: number; name: string; price: number; qty: number; max: number; list?: number | null; image?: string | null }
// Cada categoría tiene su color e ícono (trazo de 24 px).
const CAT_ART: Record<string, { d: string; c: [string, string] }> = {
  'Biblias': { d: 'M4 5.5C4 4.7 4.7 4 5.5 4H11v15H5.5C4.7 19 4 18.3 4 17.5v-12zM20 5.5C20 4.7 19.3 4 18.5 4H13v15h5.5c.8 0 1.5-.7 1.5-1.5v-12z', c: ['#2f3aa8', '#4f5fe0'] },
  'Devocionales': { d: 'M12 4v2M5.6 7.6L7 9M18.4 7.6L17 9M3 15h18M7 15a5 5 0 0 1 10 0M5 19h14', c: ['#3b46c4', '#6a78ee'] },
  'Niños': { d: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM8.5 14c.9 1.4 2.1 2 3.5 2s2.6-.6 3.5-2M9 10h.01M15 10h.01', c: ['#13808f', '#35a9b8'] },
  'Adolescentes': { d: 'M13 3L5 13h6l-1 8 8-10h-6l1-8z', c: ['#5b45c0', '#8b78e8'] },
  'Jóvenes': { d: 'M3 19l6-10 4 6 2-3 6 7H3z', c: ['#2a62c4', '#4a8ae8'] },
  'Mujeres': { d: 'M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z', c: ['#7448b4', '#a07fd8'] },
  'Hombres': { d: 'M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6l7-3z', c: ['#1f3a8a', '#3b5fc4'] },
  'Matrimonios': { d: 'M9 8a5 5 0 1 0 0 10 5 5 0 0 0 0-10zM15 8a5 5 0 1 0 0 10 5 5 0 0 0 0-10z', c: ['#5a4bb8', '#8a7fe0'] },
  'Agendas': { d: 'M5 6h14v14H5zM5 10h14M9 3v4M15 3v4', c: ['#177b94', '#3aa6c0'] },
  'Libros': { d: 'M5 4h10a2 2 0 0 1 2 2v14H7a2 2 0 0 1-2-2V4zM7 18h10', c: ['#3440b8', '#5b6fe6'] },
  'Regalos': { d: 'M4 10h16v10H4zM3 7h18v3H3zM12 7v13M12 7c-2 0-4-.5-4-2.2S10 3 12 7zM12 7c2 0 4-.5 4-2.2S14 3 12 7z', c: ['#6a48b8', '#9a82e0'] },
  'Útiles escolares': { d: 'M4 20l1-4L16 5l3 3L8 19l-4 1zM14 7l3 3', c: ['#14806c', '#34a890'] },
  'Oficina': { d: 'M4 8h16v11H4zM9 8V5h6v3M4 13h16', c: ['#475569', '#64748b'] },
}
const catArt = (name: string) => CAT_ART[name] ?? CAT_ART['Libros']

const visualCategory = (category?: string) => category === 'Oficina' ? 'office' : category === 'Útiles escolares' ? 'school' : 'books'
const CartCtx = createContext<{ open: boolean; setOpen(o: boolean): void; items: CartItem[]; add(p: any, qty?: number): void; setQty(id: number, q: number): void; clear(): void; replace(lines: { id: number; name: string; price: number; qty: number; max: number; list: number | null; image: string | null }[]): void; total: number; count: number }>(null as never)
const useCart = () => useContext(CartCtx)

function CartProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<CartItem[]>(() => { try { return JSON.parse(localStorage.getItem('samantha.cart') ?? '[]') } catch { return [] } })
  useEffect(() => { try { localStorage.setItem('samantha.cart', JSON.stringify(items)) } catch { /* modo privado */ } }, [items])
  const value = useMemo(() => ({
    open, setOpen, items,
    add: (p: any, qty = 1) => { setOpen(true); setItems((c) => {
      const ex = c.find((i) => i.id === p.id)
      const max = 99
      if (ex) return c.map((i) => (i.id === p.id ? { ...i, qty: Math.min(i.qty + qty, max) } : i))
      return [...c, { id: p.id, name: p.name, price: Number(p.price), qty: Math.min(qty, max), max, list: p.list_price ?? null, image: p.image_url ?? null }]
    }) },
    setQty: (id: number, q: number) => setItems((c) => (q <= 0 ? c.filter((i) => i.id !== id) : c.map((i) => (i.id === id ? { ...i, qty: Math.min(q, i.max) } : i)))),
    clear: () => setItems([]),
    // El asistente devuelve el carrito ya validado (precios y stock reales): se adopta tal cual, sin abrir el panel del carrito.
    replace: (lines: any[]) => setItems((c) => { const next = lines.map((l) => ({ id: l.id, name: l.name, price: Number(l.price), qty: l.qty, max: l.max ?? 99, list: l.list ?? null, image: l.image ?? null })); return JSON.stringify(c.map((i) => [i.id, i.qty, i.price])) === JSON.stringify(next.map((i) => [i.id, i.qty, i.price])) ? c : next }),
    total: items.reduce((s, i) => s + i.price * i.qty, 0),
    count: items.reduce((s, i) => s + i.qty, 0),
  }), [items, open])
  return <CartCtx.Provider value={value}>{children}<CartDrawer /></CartCtx.Provider>
}

function CartDrawer() {
  const { open, setOpen, items, setQty, total, count } = useCart()
  const nav = useNavigate()
  useEffect(() => {
    if (!open) return
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('keydown', k)
    document.body.style.overflow = 'hidden'
    return () => { window.removeEventListener('keydown', k); document.body.style.overflow = '' }
  }, [open])
  return (
    <div className={'cart-drawer-wrap' + (open ? ' open' : '')} aria-hidden={!open}>
      <div className="cart-backdrop" onClick={() => setOpen(false)} />
      <aside className="cart-drawer" role="dialog" aria-label="Tu carrito">
        <header><div><span className="cart-kicker">TU COMPRA</span><h2>Carrito {count > 0 && <span className="cart-count">{count}</span>}</h2></div><button className="cart-close" onClick={() => setOpen(false)} aria-label="Cerrar carrito">×</button></header>
        <div className="cart-body">
          {!items.length && <div className="cart-empty"><span>🛍</span><b>Tu carrito está vacío</b><p>Sumá productos y aparecen acá.</p><button onClick={() => { setOpen(false); nav('/tienda') }}>Explorar productos</button></div>}
          {items.map((i) => (
            <div className="cart-line" key={i.id}>
              <div className="cart-thumb">{i.image ? <img src={i.image} alt="" /> : <span>{i.name.slice(0, 1)}</span>}</div>
              <div className="cart-info"><b>{i.name}</b><small>{gs(i.price)} c/u{i.list && i.list > i.price ? <s> {gs(i.list)}</s> : null}</small>
                <div className="cart-step"><button onClick={() => setQty(i.id, i.qty - 1)} aria-label="Restar">−</button><span>{i.qty}</span><button onClick={() => setQty(i.id, i.qty + 1)} aria-label="Sumar">+</button></div></div>
              <div className="cart-end"><b>{gs(i.price * i.qty)}</b><button onClick={() => setQty(i.id, 0)} aria-label={'Quitar ' + i.name}>Quitar</button></div>
            </div>
          ))}
        </div>
        {items.length > 0 && <footer>
          <div className="cart-total"><span>Subtotal</span><strong>{gs(total)}</strong></div>
          <small>El envío y los descuentos se calculan al finalizar.</small>
          <button className="primary" onClick={() => { setOpen(false); nav('/tienda/checkout') }}>Finalizar compra</button>
          <button onClick={() => setOpen(false)}>Seguir comprando</button>
        </footer>}
      </aside>
    </div>
  )
}

// Íconos de trazo (24 px) del encabezado, los beneficios y los botones.
const SF: Record<string, string> = {
  truck: 'M3 7h11v9H3zM14 10h4l3 3v3h-7M7 19.5a1.5 1.5 0 1 0 0-.01M17 19.5a1.5 1.5 0 1 0 0-.01',
  card: 'M3 6h18v12H3zM3 10h18M7 15h4',
  shield: 'M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6l7-3zM9 12l2 2 4-4',
  headset: 'M4 14v-2a8 8 0 0 1 16 0v2M4 14h3v5H5a1 1 0 0 1-1-1v-4zM20 14h-3v5h2a1 1 0 0 0 1-1v-4zM17 19c0 1.5-2 2-5 2',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4 3.5-6 8-6s8 2 8 6',
  heart: 'M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z',
  bag: 'M5 8h14l-1 12H6L5 8zM9 8a3 3 0 0 1 6 0',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
  tag: 'M3 12V4h8l10 10-8 8L3 12zM7.5 8h.01',
  chat: 'M4 20l1.3-4A8 8 0 1 1 8.2 18.7L4 20z',
  insta: 'M7 3h10a4 4 0 0 1 4 4v10a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4zM12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM17.5 6.5h.01',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  send: 'M21 3L3 10.5l7.2 2.8L13 21 21 3zM10.2 13.3L21 3',
  refresh: 'M20 11a8 8 0 1 0-2.4 5.7M20 4v7h-7',
  back: 'M15 5l-7 7 7 7',
  close: 'M6 6l12 12M18 6L6 18',
  home: 'M3 11.5L12 4l9 7.5M5.5 10v10h4.5v-6h4v6h4.5V10',
  grid: 'M4 4h6.5v6.5H4zM13.5 4H20v6.5h-6.5zM4 13.5h6.5V20H4zM13.5 13.5H20V20h-6.5z',
  list: 'M5 6h14M5 12h14M5 18h14',
  print: 'M7 9V4h10v5M7 17H5a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-2M7 14h10v6H7z',
  box: 'M3 8l9-4.5L21 8v8.5L12 21l-9-4.5V8zM3 8l9 4.5M21 8l-9 4.5M12 12.5V21',
}
function SfIcon({ n, size = 22 }: { n: string; size?: number }) {
  return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={SF[n] ?? SF.bag} /></svg>
}
const CAT_SUB: Record<string, string> = {
  'Biblias': 'Para toda la familia', 'Devocionales': 'Tu tiempo con Dios', 'Niños': 'Libros y recursos', 'Adolescentes': 'Fe para esta etapa', 'Jóvenes': 'Crecer en fe',
  'Mujeres': 'Palabra y encuentro', 'Hombres': 'Fe y propósito', 'Matrimonios': 'Fortalecé tu hogar', 'Agendas': 'Organizá tu año', 'Libros': 'Autores cristianos',
  'Regalos': 'Detalles con propósito', 'Útiles escolares': 'Para el colegio', 'Oficina': 'Papelería y más',
}
const INSTAGRAM = 'https://www.instagram.com/samanthalatienda/'
// Catálogo completo en memoria (se refresca cada minuto): lo usan el encabezado y el inicio.
let allCache: { at: number; p: Promise<any[]> } | null = null
const loadAll = () => {
  if (!allCache || Date.now() - allCache.at > 60_000) allCache = { at: Date.now(), p: shop('/products').catch(() => { allCache = null; return [] as any[] }) }
  return allCache.p
}
/** La tienda tiene su propia paleta: se activa con una clase en <html> para que también la tomen el carrito y los diálogos. */
function useStorefront() {
  useEffect(() => { document.documentElement.classList.add('storefront'); return () => document.documentElement.classList.remove('storefront') }, [])
}

function useSeo(title: string, description: string) {
  useEffect(() => {
    document.title = title
    let m = document.querySelector('meta[name=description]') as HTMLMetaElement | null
    if (!m) { m = document.createElement('meta'); m.name = 'description'; document.head.appendChild(m) }
    m.content = description
  }, [title, description])
}

function Layout({ children }: { children: ReactNode }) {
  useStorefront()
  const { count, setOpen } = useCart()
  const { profile } = useCustomer()
  const nav = useNavigate()
  const loc = useLocation()
  const buying = /^\/tienda\/(checkout|gracias|pedido)\b/.test(loc.pathname) // mientras compra o mira su pedido, sin carteles encima
  const [sp] = useSearchParams()
  const [info, setInfo] = useState<any>(null)
  const [cats, setCats] = useState<any[]>([])
  const [all, setAll] = useState<any[]>([])
  const [term, setTerm] = useState('')
  const [sheet, setSheet] = useState(false)
  useEffect(() => { setSheet(false) }, [loc.pathname, loc.search])
  useEffect(() => { if (!sheet) return; const k = (e: KeyboardEvent) => e.key === 'Escape' && setSheet(false); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k) }, [sheet])
  useEffect(() => { shop('/info').then(setInfo).catch(() => {}); shop('/categories').then(setCats).catch(() => {}); loadAll().then(setAll) }, [])
  useEffect(() => { setTerm(sp.get('q') ?? '') }, [sp])
  const wa = info?.whatsapp?.replace(/\D/g, '')
  const isHome = loc.pathname.replace(/\/$/, '') === '/tienda'
  const curCat = isHome ? sp.get('cat') ?? '' : ''
  const filtered = isHome && (sp.get('cat') || sp.get('q') || sp.get('oferta'))
  const hasOffers = all.some((p) => p.on_offer)
  const account = profile ? '/tienda/cuenta' : '/tienda/ingresar'
  return (
    <div className="st">
      <div className="sf-util"><span><SfIcon n="truck" size={17} /> Envíos a todo Paraguay</span>
        <nav aria-label="Más">
          <Link to="/tienda/listas">Listas escolares</Link><Link to="/tienda/impresiones">Impresiones</Link><Link to={profile ? '/tienda/cuenta/pedidos' : '/tienda/pedido'}>Mis pedidos</Link>
          {wa && <a href={`https://wa.me/${wa}`} target="_blank" rel="noreferrer" aria-label="WhatsApp" className="sf-soc"><SfIcon n="chat" size={18} /></a>}
          <a href={INSTAGRAM} target="_blank" rel="noreferrer" aria-label="Instagram" className="sf-soc"><SfIcon n="insta" size={18} /></a>
        </nav>
      </div>
      <header className="sf-head">
        <Link to="/tienda" className="sf-logo" aria-label="Samantha, libros y regalos — inicio"><LogoWord height={66} /></Link>
        <form className="sf-search" role="search" onSubmit={(e) => { e.preventDefault(); nav(term.trim() ? `/tienda?q=${encodeURIComponent(term.trim())}` : '/tienda') }}>
          <input aria-label="Buscar productos" placeholder="Buscar libros, Biblias, autores…" value={term} onChange={(e) => setTerm(e.target.value)} />
          <button aria-label="Buscar"><SfIcon n="search" size={20} /></button>
        </form>
        <div className="sf-actions">
          <Link to={account} className="sf-act"><SfIcon n="user" size={26} /><span>{profile ? profile.firstName : 'Mi cuenta'}</span>{profile?.unread > 0 && <b className="sf-dot">{profile.unread}</b>}</Link>
          <Link to={profile ? '/tienda/cuenta/favoritos' : '/tienda/ingresar'} className="sf-act"><SfIcon n="heart" size={26} /><span>Favoritos</span></Link>
          <button className="sf-act sf-cart" onClick={() => setOpen(true)} aria-label={`Carrito, ${count} productos`}><SfIcon n="bag" size={26} /><span>Carrito</span><b className="sf-dot">{count}</b></button>
        </div>
      </header>
      <nav className="sf-nav" aria-label="Categorías">
        <Link to="/tienda" className={'sf-nl' + (isHome && !filtered ? ' on' : '')}>Inicio</Link>
        {cats.filter((c) => c.category !== 'Servicios').map((c) => <Link key={c.category} to={`/tienda?cat=${encodeURIComponent(c.category)}`} className={'sf-nl' + (curCat === c.category ? ' on' : '')}>{c.category}</Link>)}
        {hasOffers && <Link to="/tienda?oferta=1" className={'sf-nl sf-offers' + (isHome && sp.get('oferta') ? ' on' : '')}><SfIcon n="tag" size={16} /> Ofertas</Link>}
      </nav>
      <main className={'st-main' + (isHome ? ' sf-full' : '')}>{children}</main>
      <nav className="sf-tabbar" aria-label="Navegación de la app">
        <NavLink to="/tienda" end className={() => 'sf-tab' + (isHome && !filtered ? ' on' : '')}><SfIcon n="home" size={24} /><span>Inicio</span></NavLink>
        <button className={'sf-tab' + (sheet || curCat ? ' on' : '')} onClick={() => setSheet(true)} aria-haspopup="dialog"><SfIcon n="grid" size={24} /><span>Categorías</span></button>
        <button className="sf-tab sf-tab-cart" onClick={() => setOpen(true)} aria-label={`Carrito, ${count} productos`}><span className="sf-tab-ico"><SfIcon n="bag" size={24} />{count > 0 && <b>{count}</b>}</span><span>Carrito</span></button>
        <NavLink to={profile ? '/tienda/cuenta/favoritos' : '/tienda/ingresar'} className={({ isActive }) => 'sf-tab' + (isActive && profile ? ' on' : '')}><SfIcon n="heart" size={24} /><span>Favoritos</span></NavLink>
        <NavLink to={account} className={({ isActive }) => 'sf-tab' + (isActive && !loc.pathname.includes('favoritos') ? ' on' : '')}><SfIcon n="user" size={24} /><span>{profile ? 'Mi cuenta' : 'Ingresar'}</span></NavLink>
      </nav>
      {sheet && <div className="sf-sheet-backdrop" onClick={() => setSheet(false)}>
        <div className="sf-sheet" role="dialog" aria-label="Categorías y más" onClick={(e) => e.stopPropagation()}>
          <span className="sf-sheet-grip" aria-hidden="true" />
          <div className="sf-sheet-head"><h2>Categorías</h2><button onClick={() => setSheet(false)} aria-label="Cerrar">×</button></div>
          <div className="sf-sheet-cats">
            {cats.filter((c) => c.category !== 'Servicios').map((c) => <Link key={c.category} to={`/tienda?cat=${encodeURIComponent(c.category)}`} className={curCat === c.category ? 'on' : ''}><b>{c.category}</b><small>{CAT_SUB[c.category] ?? `${c.count} productos`}</small></Link>)}
          </div>
          <div className="sf-sheet-more">
            {hasOffers && <Link to="/tienda?oferta=1"><SfIcon n="tag" size={20} /> Ofertas</Link>}
            <Link to="/tienda/listas"><SfIcon n="list" size={20} /> Listas escolares</Link>
            <Link to="/tienda/impresiones"><SfIcon n="print" size={20} /> Impresiones y fotocopias</Link>
            <Link to={profile ? '/tienda/cuenta/pedidos' : '/tienda/pedido'}><SfIcon n="box" size={20} /> Mis pedidos</Link>
            {wa && <a href={`https://wa.me/${wa}`} target="_blank" rel="noreferrer"><SfIcon n="chat" size={20} /> Escribir por WhatsApp</a>}
            <a href={INSTAGRAM} target="_blank" rel="noreferrer"><SfIcon n="insta" size={20} /> Instagram</a>
          </div>
        </div>
      </div>}
      <footer className="st-foot">
        <div className="st-foot-brand"><LogoWord height={64} className="st-foot-word" /><p>Libros y regalos. Historias que transforman vidas. Envíos a todo el país.</p></div>
        <div><b>Tu compra</b><Link to="/tienda">Explorar productos</Link><Link to="/tienda/pedido">Seguir mi pedido</Link><Link to="/tienda/listas">Listas escolares</Link>{profile ? <Link to="/tienda/cuenta">Mi cuenta</Link> : <Link to="/tienda/registro">Crear mi cuenta</Link>}<Link to="/admin">Acceso del personal</Link></div>
        <div><b>Contacto</b>{info?.address && <span>{info.address}</span>}{info?.hours && <span>{info.hours}</span>}{wa && <a href={`https://wa.me/${wa}?text=${encodeURIComponent('Hola, quiero consultar por un producto')}`} target="_blank" rel="noreferrer">Escribinos por WhatsApp</a>}<a href={INSTAGRAM} target="_blank" rel="noreferrer">Seguinos en Instagram</a></div>
      </footer>
      {!buying && <><PushOptIn /><OfferPopup /></>}
      <ChatWidget />
      {!buying && <InstallBanner />}
    </div>
  )
}

// Cartelito suave para pedir permiso de notificaciones (nunca dispara el prompt nativo de entrada: eso quema el permiso).
function PushOptIn() {
  const { toast } = useApp()
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!pushSupported() || Notification.permission !== 'default') return
    let dismissed = 0
    try { dismissed = Number(localStorage.getItem('samantha.push.ask') ?? 0) } catch { /* modo privado */ }
    if (Date.now() - dismissed < 7 * 24 * 3600 * 1000) return // no volver a molestar por una semana
    const t = setTimeout(() => setShow(true), 6000) // recién después de que el cliente mira un rato
    return () => clearTimeout(t)
  }, [])
  const later = () => { try { localStorage.setItem('samantha.push.ask', String(Date.now())) } catch { /* */ } setShow(false) }
  const accept = async () => {
    setBusy(true)
    try { await subscribeOffers(); toast('¡Listo! Te avisaremos de las ofertas 🎉'); try { localStorage.setItem('samantha.push.ask', String(Date.now())) } catch { /* */ } setShow(false) }
    catch (e: any) { toast(e.message, true); later() }
    finally { setBusy(false) }
  }
  if (!show) return null
  return (
    <div className="st-optin" role="dialog" aria-label="Notificaciones de ofertas">
      <div className="st-optin-ico">🔔</div>
      <div className="st-optin-txt"><b>¿Querés enterarte de las ofertas?</b><span>Librería Samantha te avisa de promos y novedades. Podés desactivarlo cuando quieras.</span></div>
      <div className="st-optin-act">
        <button className="st-optin-no" onClick={later} disabled={busy}>Ahora no</button>
        <button className="st-optin-yes" onClick={accept} disabled={busy}>{busy ? 'Activando…' : 'Sí, avisame'}</button>
      </div>
    </div>
  )
}

// Pop-up de oferta al abrir la tienda. Si hay varias campañas vigentes, rotan por visita (round-robin).
function OfferPopup() {
  const nav = useNavigate()
  const [offers, setOffers] = useState<any[]>([])
  const [cur, setCur] = useState<any>(null)
  useEffect(() => {
    let shown = false
    try { shown = sessionStorage.getItem('samantha.offer.seen') === '1' } catch { /* */ }
    if (shown) return
    shop('/offers').then((rows: any[]) => {
      if (!rows?.length) return
      let idx = 0
      try { idx = Number(localStorage.getItem('samantha.offer.idx') ?? 0) % rows.length; localStorage.setItem('samantha.offer.idx', String((idx + 1) % rows.length)) } catch { /* */ }
      setOffers(rows); setCur(rows[idx])
      try { sessionStorage.setItem('samantha.offer.seen', '1') } catch { /* */ }
    }).catch(() => {})
  }, [])
  if (!cur) return null
  const close = () => setCur(null)
  const go = () => { close(); nav((cur.link ?? '/tienda').replace(/^https?:\/\/[^/]+/, '')) }
  const price = cur.product?.price
  return (
    <div className="st-offer-backdrop" onClick={close}>
      <div className="st-offer" role="dialog" aria-label={cur.title} onClick={(e) => e.stopPropagation()}>
        <button className="st-offer-x" onClick={close} aria-label="Cerrar">×</button>
        {cur.image_url && <div className="st-offer-img" onClick={go}><img src={cur.image_url} alt={cur.title} /></div>}
        <div className="st-offer-body">
          <span className="st-offer-tag"><SfIcon n="tag" size={15} /> Oferta</span>
          <h2>{cur.title}</h2>
          {cur.body && <p>{cur.body}</p>}
          {cur.product && <div className="st-offer-prod">
            <span>{cur.product.name}</span>
            {price != null && <b>{gs(price)}{cur.product.list_price && cur.product.list_price !== price ? <s>{gs(cur.product.list_price)}</s> : null}</b>}
          </div>}
          <button className="st-offer-cta" onClick={go}>{cur.product ? 'Ver el producto' : 'Ver la oferta'}</button>
          {offers.length > 1 && <div className="st-offer-dots" aria-hidden="true">{offers.map((o) => <i key={o.id} className={o.id === cur.id ? 'on' : ''} onClick={() => setCur(o)} />)}</div>}
        </div>
      </div>
    </div>
  )
}

function FavButton({ id }: { id: number }) {
  const { favs, toggleFav } = useCustomer()
  const nav = useNavigate()
  const on = favs.includes(id)
  return <button className="st-fav" aria-label={on ? 'Quitar de favoritos' : 'Guardar en favoritos'} title={on ? 'Quitar de favoritos' : 'Guardar en favoritos'} onClick={async (e) => { e.preventDefault(); try { await toggleFav(id) } catch (er: any) { if (er.message === 'login') nav('/tienda/ingresar?next=' + encodeURIComponent(location.pathname)) } }}>{on ? '♥' : '♡'}</button>
}

function ProductCard({ p }: { p: any }) {
  const { add } = useCart()
  const out = p.availability === 'out'
  return (
    <div className="st-card">
      <FavButton id={p.id} />
      <Link to={`/tienda/producto/${p.id}`} className={`st-img visual-${visualCategory(p.category)}`}>{p.image_url ? <img src={p.image_url} alt={p.name} loading="lazy" /> : <span>{p.name.slice(0, 1)}</span>}</Link>
      <span className="st-category">{p.category || 'Librería'}</span>
      <Link to={`/tienda/producto/${p.id}`} className="st-name">{p.name}</Link>
      {p.author && <div className="muted">{p.author}</div>}
      <div className="st-price"><span>{gs(p.price)}</span>{p.on_offer && <s className="muted" style={{ marginLeft: 8, fontSize: 13 }}>{gs(p.list_price)}</s>}</div>
      {p.on_offer && <span className="pill ok">{p.offer_label} · −{p.saving_pct}%</span>}{p.availability === 'low' && <span className="pill warn">Quedan pocas unidades</span>}
      {out ? <span className="pill bad">Agotado</span> : <button className="primary sf-add" onClick={() => add(p)}><SfIcon n="bag" size={17} /> Agregar al carrito</button>}
    </div>
  )
}

// Versículos de aliento (Reina Valera). Uno por día, el mismo durante todo el día, rota con el calendario.
const VERSES: [string, string][] = [
  ['Todo lo puedo en Cristo que me fortalece.', 'Filipenses 4:13'],
  ['Esfuérzate y sé valiente; no temas ni desmayes, porque Jehová tu Dios estará contigo dondequiera que vayas.', 'Josué 1:9'],
  ['Jehová es mi pastor; nada me faltará.', 'Salmos 23:1'],
  ['Yo sé los pensamientos que tengo acerca de vosotros, pensamientos de paz, para daros un futuro y una esperanza.', 'Jeremías 29:11'],
  ['No temas, porque yo estoy contigo; no desmayes, porque yo soy tu Dios que te esfuerzo.', 'Isaías 41:10'],
  ['Fíate de Jehová de todo tu corazón, y no te apoyes en tu propia prudencia.', 'Proverbios 3:5'],
  ['Dios es nuestro amparo y fortaleza, nuestro pronto auxilio en las tribulaciones.', 'Salmos 46:1'],
  ['Venid a mí todos los que estáis trabajados y cargados, y yo os haré descansar.', 'Mateo 11:28'],
  ['A los que aman a Dios, todas las cosas les ayudan a bien.', 'Romanos 8:28'],
  ['Encomienda a Jehová tu camino, y confía en él; y él hará.', 'Salmos 37:5'],
  ['Los que esperan a Jehová tendrán nuevas fuerzas; levantarán alas como las águilas.', 'Isaías 40:31'],
  ['Por fe andamos, no por vista.', '2 Corintios 5:7'],
  ['Este es el día que hizo Jehová; nos gozaremos y alegraremos en él.', 'Salmos 118:24'],
  ['Por nada estéis afanosos, sino sean conocidas vuestras peticiones delante de Dios.', 'Filipenses 4:6'],
  ['Mi socorro viene de Jehová, que hizo los cielos y la tierra.', 'Salmos 121:2'],
  ['Esforzaos y cobrad ánimo; no temáis, porque Jehová tu Dios es el que va contigo.', 'Deuteronomio 31:6'],
  ['Echa sobre Jehová tu carga, y él te sustentará.', 'Salmos 55:22'],
  ['La paz os dejo, mi paz os doy; no se turbe vuestro corazón, ni tenga miedo.', 'Juan 14:27'],
  ['Encomienda a Jehová tus obras, y tus pensamientos serán afirmados.', 'Proverbios 16:3'],
  ['Gustad, y ved que es bueno Jehová; dichoso el hombre que confía en él.', 'Salmos 34:8'],
  ['Jehová es mi fortaleza y mi escudo; en él confió mi corazón, y fui ayudado.', 'Salmos 28:7'],
  ['Buscad primeramente el reino de Dios y su justicia, y todas estas cosas os serán añadidas.', 'Mateo 6:33'],
  ['Jehová es mi luz y mi salvación; ¿de quién temeré?', 'Salmos 27:1'],
  ['El Dios de esperanza os llene de todo gozo y paz en el creer.', 'Romanos 15:13'],
  ['Nuevas son cada mañana sus misericordias; grande es su fidelidad.', 'Lamentaciones 3:23'],
  ['Es la fe la certeza de lo que se espera, la convicción de lo que no se ve.', 'Hebreos 11:1'],
  ['El que habita al abrigo del Altísimo morará bajo la sombra del Omnipotente.', 'Salmos 91:1'],
  ['No nos cansemos de hacer bien; porque a su tiempo segaremos, si no desmayamos.', 'Gálatas 6:9'],
  ['La roca de mi corazón y mi porción es Dios para siempre.', 'Salmos 73:26'],
  ['Torre fuerte es el nombre de Jehová; a él correrá el justo, y será levantado.', 'Proverbios 18:10'],
  ['Echando toda vuestra ansiedad sobre él, porque él tiene cuidado de vosotros.', '1 Pedro 5:7'],
  ['El gozo de Jehová es vuestra fuerza.', 'Nehemías 8:10'],
  ['Cuando pases por las aguas, yo estaré contigo.', 'Isaías 43:2'],
  ['Todo lo que hagáis, hacedlo de corazón, como para el Señor.', 'Colosenses 3:23'],
  ['Mira que te mando que te esfuerces y seas valiente; no temas ni desmayes.', 'Josué 1:9'],
  ['Clama a mí, y yo te responderé, y te enseñaré cosas grandes y ocultas.', 'Jeremías 33:3'],
  ['Bueno es Jehová para los que en él esperan, para el alma que le busca.', 'Lamentaciones 3:25'],
  ['Confía en Jehová, y haz el bien; y tendrás por heredad la tierra.', 'Salmos 37:3'],
  ['El amor es sufrido, es benigno; todo lo cree, todo lo espera, todo lo soporta.', '1 Corintios 13:4-7'],
  ['Lámpara es a mis pies tu palabra, y lumbrera a mi camino.', 'Salmos 119:105'],
]

function DailyVerse() {
  const todayKey = useMemo(() => { const n = new Date(); return `${n.getFullYear()}-${n.getMonth() + 1}-${n.getDate()}` }, [])
  const [text, ref] = useMemo(() => {
    const now = new Date()
    const day = Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86400000)
    return VERSES[((day % VERSES.length) + VERSES.length) % VERSES.length]
  }, [])
  // Cerrado solo por el día de hoy: mañana vuelve con el versículo nuevo.
  const [closed, setClosed] = useState(() => { try { return localStorage.getItem('samantha.verse.closed') === todayKey } catch { return false } })
  const [pos, setPos] = useState<{ x: number; y: number } | null>(() => { try { const s = localStorage.getItem('samantha.verse.pos'); return s ? JSON.parse(s) : null } catch { return null } })
  const box = useRef<HTMLElement>(null)
  const drag = useRef<{ dx: number; dy: number; moved: boolean; last: { x: number; y: number } | null }>({ dx: 0, dy: 0, moved: false, last: null })
  const { toast } = useApp()
  const reactKey = `samantha.verse.react.${ref}`
  const [reaction, setReaction] = useState<string | null>(() => { try { return localStorage.getItem(reactKey) } catch { return null } })
  const [shareOpen, setShareOpen] = useState(false)
  if (closed) return null
  const close = () => { setClosed(true); try { localStorage.setItem('samantha.verse.closed', todayKey) } catch { /* modo privado */ } }
  const react = (r: string) => { const nv = reaction === r ? null : r; setReaction(nv); try { nv ? localStorage.setItem(reactKey, nv) : localStorage.removeItem(reactKey) } catch { /* */ } }
  const shareText = `“${text}” — ${ref}`
  const shareUrl = 'https://libreriasamantha.com.py/tienda'
  const full = `${shareText}\n\n${shareUrl}`
  const share = async () => {
    if (navigator.share) { try { await navigator.share({ title: 'Versículo del día — Samantha', text: shareText, url: shareUrl }) } catch { /* el usuario canceló */ } return }
    setShareOpen((o) => !o)
  }
  const copy = async () => { try { await navigator.clipboard.writeText(full); toast('Versículo copiado ✓') } catch { toast('No se pudo copiar', true) } setShareOpen(false) }
  const onDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('button, a')) return        // los botones/links no arrastran
    if (window.matchMedia('(max-width: 719px)').matches) return       // en teléfono queda fijo debajo del hero
    const r = box.current!.getBoundingClientRect()
    drag.current = { dx: e.clientX - r.left, dy: e.clientY - r.top, moved: false, last: null }
    box.current!.setPointerCapture(e.pointerId)
  }
  const onMove = (e: React.PointerEvent) => {
    if (!box.current!.hasPointerCapture?.(e.pointerId)) return
    const parent = (box.current!.offsetParent as HTMLElement).getBoundingClientRect()
    const w = box.current!.offsetWidth, h = box.current!.offsetHeight
    const x = Math.max(0, Math.min(e.clientX - parent.left - drag.current.dx, parent.width - w))
    const y = Math.max(0, Math.min(e.clientY - parent.top - drag.current.dy, parent.height - h))
    drag.current.moved = true; drag.current.last = { x, y }
    setPos({ x, y })
  }
  const onUp = () => { if (drag.current.moved && drag.current.last) { try { localStorage.setItem('samantha.verse.pos', JSON.stringify(drag.current.last)) } catch { /* */ } } drag.current.moved = false }
  const style = pos ? { left: pos.x, top: pos.y, right: 'auto' as const, transform: 'none' } : undefined
  return (
    <aside ref={box} className="sf-verse" style={style} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} aria-label="Versículo del día">
      <button type="button" className="sf-verse-x" onClick={close} aria-label="Cerrar el versículo del día">×</button>
      <span className="sf-verse-label">✝ Versículo del día</span>
      <p className="sf-verse-text">{text}</p>
      <span className="sf-verse-ref">{ref}</span>
      <div className="sf-verse-acts">
        <button type="button" className={'sf-verse-act' + (reaction === 'like' ? ' on' : '')} onClick={() => react('like')} aria-label="Me gusta" title="Me gusta">👍</button>
        <button type="button" className={'sf-verse-act' + (reaction === 'dislike' ? ' on' : '')} onClick={() => react('dislike')} aria-label="No me gusta" title="No me gusta">👎</button>
        <button type="button" className="sf-verse-act sf-verse-share" onClick={share} aria-label="Compartir" title="Compartir">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3" /><circle cx="6" cy="12" r="3" /><circle cx="18" cy="19" r="3" /><path d="M8.6 10.6l6.8-4M8.6 13.4l6.8 4" /></svg>
          Compartir
        </button>
      </div>
      {shareOpen && <div className="sf-verse-share-menu" role="menu">
        <a href={`https://wa.me/?text=${encodeURIComponent(full)}`} target="_blank" rel="noreferrer" onClick={() => setShareOpen(false)}><SfIcon n="chat" size={16} /> WhatsApp</a>
        <a href={`https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(shareUrl)}&quote=${encodeURIComponent(shareText)}`} target="_blank" rel="noreferrer" onClick={() => setShareOpen(false)}>f Facebook</a>
        <a href={`https://twitter.com/intent/tweet?text=${encodeURIComponent(shareText)}&url=${encodeURIComponent(shareUrl)}`} target="_blank" rel="noreferrer" onClick={() => setShareOpen(false)}>𝕏 X</a>
        <button type="button" onClick={copy}>⧉ Copiar</button>
      </div>}
    </aside>
  )
}

function Home() {
  useSeo('Samantha — Libros y regalos | Historias que transforman vidas', 'Biblias, devocionales, libros y regalos cristianos para niños, mujeres, hombres y matrimonios. Comprá en línea con envíos a todo Paraguay.')
  const [sp] = useSearchParams()
  const q = sp.get('q') ?? ''
  const cat = sp.get('cat') ?? ''
  const onlyOffers = sp.get('oferta') === '1'
  const filtered = !!(q || cat || onlyOffers)
  const [cats, setCats] = useState<any[]>([])
  const [all, setAll] = useState<any[]>([])
  const [rows, setRows] = useState<any[]>([])
  const [info, setInfo] = useState<any>(null)
  const [more, setMore] = useState(false)
  useEffect(() => { shop('/categories').then(setCats).catch(() => {}); shop('/info').then(setInfo).catch(() => {}); loadAll().then(setAll) }, [])
  useEffect(() => {
    if (!q && !cat) { setRows(all); return }
    const t = setTimeout(() => shop(`/products?q=${encodeURIComponent(q)}&category=${encodeURIComponent(cat)}`).then(setRows).catch(() => {}), 150)
    return () => clearTimeout(t)
  }, [q, cat, all])
  useEffect(() => { if (filtered) document.getElementById('catalogo')?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }, [q, cat, onlyOffers])
  const list = onlyOffers ? all.filter((p) => p.on_offer) : rows
  const shown = !filtered && !more ? list.slice(0, 10) : list
  const title = onlyOffers ? 'Ofertas' : cat ? cat : q ? `Resultados para “${q}”` : 'Productos destacados'
  const thumb = (c: string) => all.find((p) => p.category === c && p.image_url)?.image_url as string | undefined
  const wa = info?.whatsapp?.replace(/\D/g, '')
  const visibleCats = cats.filter((c) => c.category !== 'Servicios')
  return (
    <>
      {!filtered && <section className="sf-hero">
        <div className="sf-wrap sf-hero-in">
          <div className="sf-hero-copy">
            <span className="sf-kicker">Biblias, libros y recursos para</span>
            <h1>Crecer en tu fe cada día</h1>
            <p>Encontrá todo lo que necesitás para tu vida espiritual y la de tu familia.</p>
            <a href="#catalogo" className="sf-btn" onClick={(e) => { e.preventDefault(); document.getElementById('catalogo')?.scrollIntoView({ behavior: 'smooth' }) }}>Ver productos <SfIcon n="arrow" size={18} /></a>
          </div>
          <div className="sf-hero-art"><img src="/images/hero-cristiano.png" alt="Biblia abierta, libros y una cruz con ramas de olivo" /></div>
          <DailyVerse />
        </div>
      </section>}

      <section className="sf-wrap sf-circles" aria-label="Categorías">
        <div className="sf-circle-row">
          {visibleCats.map((c) => { const t = thumb(c.category); const a = catArt(c.category); return (
            <Link key={c.category} to={`/tienda?cat=${encodeURIComponent(c.category)}`} className={'sf-circle' + (cat === c.category ? ' on' : '')}>
              <span className="sf-circle-img">{t ? <img src={t.replace('s=md', 's=thumb')} alt="" loading="lazy" /> : <svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={a.d} /></svg>}</span>
              <b>{c.category}</b><small>{CAT_SUB[c.category] ?? `${c.count} productos`}</small>
            </Link>) })}
        </div>
      </section>

      <section className="sf-wrap sf-products" id="catalogo">
        <div className="sf-sec-head"><h2>{title}</h2>{(filtered || list.length > 10) && (filtered ? <Link to="/tienda" className="sf-link">Ver todo el catálogo ›</Link> : <button className="sf-link" onClick={() => setMore(!more)}>{more ? 'Ver menos' : 'Ver todos'} ›</button>)}</div>
        <div className="st-grid sf-grid">{shown.map((p) => <ProductCard key={p.id} p={p} />)}</div>
        {!shown.length && <p className="muted sf-empty">No encontramos productos con ese criterio. Probá con otra palabra o elegí una categoría.</p>}
      </section>

      {!filtered && <section className="sf-wrap sf-banners">
        <div className="sf-banner sf-banner-photo"><div><h3>Todo lo puedo en Cristo que me fortalece</h3><span>Filipenses 4:13</span></div></div>
        <div className="sf-banner sf-banner-green"><div><h3>Devocionales para cada etapa de tu vida</h3><Link to="/tienda?cat=Devocionales" className="sf-btn sf-btn-forest">Ver colección</Link></div><img src="/images/hero-cristiano.png" alt="" loading="lazy" /></div>
      </section>}

      {!filtered && <section className="sf-wrap sf-benefits">
        <div><SfIcon n="truck" size={38} /><span><b>Envíos a todo Paraguay</b><small>Rápidos y seguros</small></span></div>
        <div><SfIcon n="card" size={38} /><span><b>Varios medios de pago</b><small>Tarjeta, transferencia y más</small></span></div>
        <div><SfIcon n="shield" size={38} /><span><b>Compra segura</b><small>Tus datos protegidos</small></span></div>
        <div><SfIcon n="headset" size={38} /><span><b>Atención personalizada</b><small>Estamos para ayudarte</small></span></div>
      </section>}

      {wa && <section className="sf-band"><div className="sf-wrap sf-band-in">
        <div><h3>¿Buscás algo en particular?</h3><p>Escribinos por WhatsApp y te ayudamos a elegir: Biblias, devocionales, regalos y más.</p></div>
        <a className="sf-btn" href={`https://wa.me/${wa}?text=${encodeURIComponent('Hola, quiero consultar por un producto')}`} target="_blank" rel="noreferrer"><SfIcon n="chat" size={18} /> Escribir por WhatsApp</a>
      </div></section>}
    </>
  )
}
function ProductPage() {
  const { id } = useParams()
  const { add } = useCart()
  const [p, setP] = useState<any>(null)
  const [qty, setQty] = useState(1)
  const [img, setImg] = useState<number | null>(null)
  useEffect(() => { setP(null); setImg(null); shop('/products/' + id).then(setP).catch(() => setP(false)) }, [id])
  useSeo(p ? `${p.name} — Librería Samantha` : 'Producto — Librería Samantha', p ? (p.description || `${p.name} a ${gs(p.price)}. Retiro en local o delivery.`) : '')
  if (p === false) return <p>No encontramos este producto. <Link to="/tienda">Volver a la tienda</Link></p>
  if (!p) return <p className="muted">Cargando…</p>
  const out = p.availability === 'out'
  return (
    <>
      <p><Link to="/tienda">← Productos</Link></p>
      <div className="st-detail">
        <div><div className={`st-img big visual-${visualCategory(p.category)}`}>{(p.images?.[img ?? 0] ?? p.image_url) ? <img src={p.images?.[img ?? 0] ?? p.image_url} alt={p.name} /> : <span>{p.name.slice(0, 1)}</span>}</div>{p.images?.length > 1 && <div className="row" style={{ marginTop: 8 }}>{p.images.map((u: string, i: number) => <button key={u} onClick={() => setImg(i)} aria-label={`Ver imagen ${i + 1}`} style={{ padding: 0, width: 58, height: 58, borderRadius: 10, overflow: 'hidden', borderColor: (img ?? 0) === i ? 'var(--brand)' : undefined }}><img src={u.replace('s=full', 's=thumb')} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /></button>)}</div>}</div>
        <div style={{ display: 'grid', gap: 10, alignContent: 'start' }}>
          <h1>{p.name}</h1>
          <div className="muted">{[p.author, p.publisher, p.brand, p.category].filter(Boolean).join(' · ')}</div>
          <div className="st-price big">{gs(p.price)}{p.on_offer && <s className="muted" style={{ marginLeft: 10, fontSize: 18 }}>{gs(p.list_price)}</s>}</div>
          {p.on_offer && <span className="pill ok">{p.offer_label} · ahorrás {p.saving_pct}%</span>}
          {p.short_description && <p><b>{p.short_description}</b></p>}<p>{p.description}</p>{(p.edition || p.language || p.subcategory) && <p className="muted">{[p.subcategory, p.edition && 'Edición ' + p.edition, p.language].filter(Boolean).join(' · ')}</p>}
          {out ? <span className="pill bad">Agotado</span> : <>
            <span className={'pill ' + (p.availability === 'low' ? 'warn' : 'ok')}>{p.availability === 'low' ? 'Quedan pocas unidades' : 'Disponible'}</span>
            <div className="row"><NumInput min={1} max={99} value={qty} onChange={(e) => setQty(Math.max(1, Number(e.target.value)))} style={{ width: 90 }} /><button className="primary" onClick={() => add(p, qty)}>Agregar al carrito</button></div></>}
        </div>
      </div>
      {p.related?.length > 0 && <><h2 style={{ marginTop: 28 }}>También te puede interesar</h2><div className="st-grid">{p.related.map((r: any) => <ProductCard key={r.id} p={r} />)}</div></>}
    </>
  )
}

function CartPage() {
  const { items, setQty, total } = useCart()
  useSeo('Tu carrito — Librería Samantha', 'Revisá tu carrito')
  return (
    <>
      <h1>Tu carrito</h1>
      {!items.length ? <p className="muted">Está vacío. <Link to="/tienda">Ver productos</Link></p> : (
        <div className="card st-cart-page">
          {items.map((i) => (
            <div key={i.id} className="st-line st-cart-item"><span>{i.name}</span><NumInput min={0} max={i.max} value={i.qty} onChange={(e) => setQty(i.id, Number(e.target.value))} style={{ width: 80 }} aria-label={`Cantidad de ${i.name}`} /><b>{gs(i.price * i.qty)}</b><button onClick={() => setQty(i.id, 0)} aria-label={`Quitar ${i.name}`}>×</button></div>
          ))}
          <div className="st-line"><b>Total productos</b><span /><b>{gs(total)}</b><span /></div>
          <Link to="/tienda/checkout"><button className="primary" style={{ marginTop: 12 }}>Continuar con la compra</button></Link>
        </div>
      )}
    </>
  )
}

function Checkout() {
  const { items, total, clear } = useCart()
  const { profile } = useCustomer()
  const nav = useNavigate()
  const [cities, setCities] = useState<any[]>([])
  const [opts, setOpts] = useState<any>(null)
  const [addrs, setAddrs] = useState<any[]>([])
  const [addrId, setAddrId] = useState<string>('')
  const [newAddr, setNewAddr] = useState(false)
  const [f, setF] = useState({ name: '', phone: '', email: '', ruc: '', billName: '', method: 'delivery', cityId: '', zone: '', address: '', reference: '', neighborhood: '', pay: 'bancard', coupon: '', recName: '', recPhone: '', other: false })
  const [quote, setQuote] = useState<any>(null)
  const [coupon, setCoupon] = useState<{ code: string; discount: number } | null>(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [idem] = useState(() => uid())
  const [dep, setDep] = useState('')
  useSeo('Finalizar compra — Librería Samantha', 'Completá tus datos y pagá online')
  useEffect(() => {
    if (!opts || opts.card?.enabled !== false || f.pay !== 'bancard') return
    const next = opts.transfer?.enabled ? 'transfer' : opts.cod?.enabled && f.method === 'delivery' ? 'cod' : ''
    if (next) setF((x: any) => ({ ...x, pay: next }))
  }, [opts, f.pay, f.method])
  useEffect(() => { shop('/cities').then(setCities).catch(() => {}); shop('/payment-options').then(setOpts).catch(() => {}) }, [])
  // con cuenta, los datos se completan solos y se pueden revisar o cambiar antes de confirmar
  useEffect(() => {
    if (!profile) return
    setF((c) => ({ ...c, name: c.name || `${profile.firstName} ${profile.lastName}`, phone: c.phone || profile.whatsapp || profile.phone || '', email: c.email || profile.email, ruc: c.ruc || profile.billingDoc || profile.document || '', billName: c.billName || profile.billingName || '' }))
    cust('/addresses').then((a: any[]) => { setAddrs(a); const d = a.find((x) => x.isDefault) ?? a[0]; if (d) setAddrId(String(d.id)) }).catch(() => {})
  }, [profile?.id])
  const saved = addrs.find((a) => String(a.id) === addrId)
  const useSaved = f.method === 'delivery' && !!saved && !newAddr
  const cityId = useSaved ? String(saved.cityId ?? '') : f.cityId
  const discount = coupon?.discount ?? 0
  // El costo lo calcula el servidor con la ciudad y el importe de la compra (para saber si corresponde delivery gratis).
  useEffect(() => {
    if (f.method !== 'delivery' || !cityId) { setQuote(null); return }
    shop(`/delivery/quote?cityId=${cityId}&subtotal=${Math.max(total - discount, 0)}` + (f.zone ? '&zone=' + encodeURIComponent(f.zone) : '')).then(setQuote).catch(() => setQuote(null))
  }, [f.method, cityId, f.zone, total, discount])
  const fee = f.method === 'delivery' && quote?.covered ? Number(quote.fee) : 0
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value })
  const deps = [...new Set(cities.map((c) => c.department as string))]
  const depLabel = (d: string) => (d === 'Capital' ? 'Capital (Asunción)' : d)
  const covered = cities.filter((c) => !dep || c.department === dep)
  const addressText = useSaved ? `${saved.street} ${saved.houseNumber ?? ''}`.trim() : f.address
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(f.email.trim())
  const deliveryOk = f.method === 'pickup' || (quote?.covered && addressText.trim().length >= 5)
  const rec = useSaved ? { name: saved.recipientName, phone: saved.recipientPhone } : { name: f.other ? f.recName : null, phone: f.other ? f.recPhone : null }

  async function applyCoupon() {
    try { const c = await shop('/coupons/validate', { code: f.coupon, subtotal: total }); setCoupon(c); setErr('') } catch (e: any) { setCoupon(null); setErr(e.message) }
  }
  async function submit() {
    setBusy(true); setErr('')
    const body = {
      customer: { name: f.name, phone: f.phone, email: f.email.trim(), ruc: f.ruc || null },
      items: items.map((i) => ({ productId: i.id, qty: i.qty })),
      delivery: { method: f.method, cityId: f.method === 'delivery' ? Number(cityId) : null, zone: f.zone || null, address: addressText || null, reference: (useSaved ? saved.reference : f.reference) || null, neighborhood: (useSaved ? saved.neighborhood : f.neighborhood) || null },
      paymentMethod: f.pay, couponCode: coupon?.code ?? null, billing: f.billName || f.ruc ? { name: f.billName || null, ruc: f.ruc || null } : undefined,
      recipient: rec.name ? rec : undefined, idempotencyKey: idem,
    }
    try {
      const r = profile ? await cust('/orders', { body }) : await shop('/orders', body)
      rememberOrder(r.order.number, r.order.lookup_token)
      if (!profile) try { sessionStorage.setItem('samantha.buyer', JSON.stringify({ name: f.name.trim(), email: f.email.trim(), phone: f.phone.trim() })) } catch { /* sin almacenamiento */ }
      clear()
      if (f.pay === 'bancard' && r.payment) { window.location.href = r.payment.url; return }
      nav(orderPath(r.order.number, r.order.lookup_token, true), { replace: true }) // «atrás» no vuelve a un formulario ya enviado
    } catch (e: any) { setErr(e.message); setBusy(false) }
  }
  if (!items.length) return <p className="muted">Tu carrito está vacío. <Link to="/tienda">Ver productos</Link></p>
  return (
    <div className="st-checkout">
      <div className="card" style={{ display: 'grid', gap: 12 }}>
        <h1>Finalizar compra</h1>
        {!profile && <div className="acc-banner">¿Ya tenés cuenta? <Link to="/tienda/ingresar?next=/tienda/checkout">Ingresá</Link> o <Link to="/tienda/registro?next=/tienda/checkout">creá una</Link> para guardar tus datos y seguir tus pedidos. Tu carrito se conserva. También podés comprar sin cuenta.</div>}
        {profile && <div className="acc-banner ok">Comprás como <b>{profile.firstName} {profile.lastName}</b>. Revisá tus datos antes de confirmar.</div>}
        <div className="form">
          <label>Nombre y apellido<input value={f.name} onChange={set('name')} /></label>
          <label>Teléfono / WhatsApp<input value={f.phone} onChange={set('phone')} placeholder="+595…" /></label>
          <label><span>Correo electrónico <span className="st-req" aria-hidden="true">*</span></span><input type="email" inputMode="email" autoComplete="email" required value={f.email} onChange={set('email')} placeholder="tu@correo.com" aria-invalid={!!f.email && !emailOk} /><small className="muted">Obligatorio: ahí te enviamos la factura electrónica.</small></label>
          <label>RUC o CI para la factura (opcional)<input value={f.ruc} onChange={set('ruc')} /></label>
          {f.ruc && <label>Nombre o razón social en la factura<input value={f.billName} onChange={set('billName')} /></label>}
        </div>
        <label>Entrega<select value={f.method} onChange={set('method')}><option value="delivery">Delivery a domicilio</option><option value="pickup">Retiro en el local (gratis, sin dirección)</option></select></label>
        {f.method === 'delivery' && profile && addrs.length > 0 && !newAddr && <div className="acc-stack-s"><b>Dirección de entrega</b>
          {addrs.map((a) => <label key={a.id} className="inline acc-bank" style={{ cursor: 'pointer' }}><input type="radio" style={{ width: 'auto' }} checked={String(a.id) === addrId} onChange={() => setAddrId(String(a.id))} /><span><b>{a.label || 'Dirección'}</b> · {a.street} {a.houseNumber}, {[a.neighborhood, a.cityName].filter(Boolean).join(', ')}{a.recipientName ? ` · recibe ${a.recipientName}` : ''}</span></label>)}
          <button className="small" onClick={() => setNewAddr(true)}>Usar otra dirección</button></div>}
        {f.method === 'delivery' && (!profile || !addrs.length || newAddr) && <div className="form">
          <label>Departamento<select value={dep} onChange={(e) => { setDep(e.target.value); setF({ ...f, cityId: '', zone: '' }) }}><option value="">Elegir departamento…</option>{deps.map((d) => <option key={d} value={d}>{depLabel(d)}</option>)}</select></label>
          <label>Ciudad<select value={f.cityId} disabled={!dep} onChange={(e) => setF({ ...f, cityId: e.target.value, zone: '' })}><option value="">{dep ? 'Elegir ciudad…' : 'Primero elegí el departamento'}</option>{covered.map((c) => <option key={c.id} value={c.id}>{c.name} — {gs(c.fee)}</option>)}</select></label>
          {quote?.specialZones?.length > 0 && <label>Barrio o zona<select value={f.zone} onChange={set('zone')}><option value="">Otro barrio</option>{quote.specialZones.map((z: any) => <option key={z.name} value={z.name}>{z.name} — {gs(z.fee)}</option>)}</select></label>}
          <label>Barrio<input value={f.neighborhood} onChange={set('neighborhood')} /></label>
          <label>Calle y número<input value={f.address} onChange={set('address')} placeholder="Calle, número de casa" /></label>
          <label>Referencia (opcional)<input value={f.reference} onChange={set('reference')} placeholder="Portón verde, frente a la plaza…" /></label>
          <label className="inline" style={{ gridColumn: '1 / -1' }}><input type="checkbox" style={{ width: 'auto' }} checked={f.other} onChange={(e) => setF({ ...f, other: e.target.checked })} /> Lo recibe otra persona</label>
          {f.other && <><label>Nombre de quien recibe<input value={f.recName} onChange={set('recName')} /></label><label>Teléfono de quien recibe<input value={f.recPhone} onChange={set('recPhone')} /></label></>}
          {newAddr && <button className="small" onClick={() => setNewAddr(false)}>Volver a mis direcciones</button>}
          <p className="muted" style={{ gridColumn: '1 / -1', margin: 0 }}>Hacemos delivery a todo el país. ¿No encontrás tu ciudad? Escribinos por WhatsApp.</p></div>}
        {f.method === 'delivery' && quote && (quote.covered
          ? <div className={'acc-banner' + (quote.free ? ' ok' : '')} style={{ margin: 0 }}>Envío a <b>{quote.city}</b>: {quote.free ? <><b>¡Gratis!</b> <s className="muted">{gs(quote.baseFee)}</s></> : <b>{gs(quote.fee)}</b>}{quote.eta ? ` · ${quote.eta}` : ''}{quote.notes ? ` · ${quote.notes}` : ''}
              {!quote.free && quote.missingForFree > 0 && <><br />Sumá {gs(quote.missingForFree)} más a tu compra y el delivery es gratis.</>}</div>
          : <p className="pill bad" style={{ padding: 10, margin: 0 }}>Por ahora no hacemos entregas en {quote.city}. Elegí otra ciudad o retirá en el local.</p>)}
        <div><b>Forma de pago</b>
          <div style={{ display: 'grid', gap: 8, marginTop: 8 }}>
            {opts?.card?.enabled !== false && <label className="inline"><input type="radio" style={{ width: 'auto' }} checked={f.pay === 'bancard'} onChange={() => setF({ ...f, pay: 'bancard' })} /> Tarjeta de crédito o débito (pago seguro en línea){opts?.card?.demo ? <span className="pill warn">modo de prueba</span> : null}</label>}
            {opts?.transfer?.enabled && <label className="inline"><input type="radio" style={{ width: 'auto' }} checked={f.pay === 'transfer'} onChange={() => setF({ ...f, pay: 'transfer' })} /> Transferencia bancaria (subís el comprobante y lo revisamos)</label>}
            {opts?.cod?.enabled && f.method === 'delivery' && <label className="inline"><input type="radio" style={{ width: 'auto' }} checked={f.pay === 'cod'} onChange={() => setF({ ...f, pay: 'cod' })} /> Pago contra entrega (efectivo al recibir)</label>}
          </div></div>
        <div className="row"><input placeholder="Cupón de descuento" value={f.coupon} onChange={set('coupon')} style={{ maxWidth: 220 }} /><button onClick={applyCoupon} disabled={!f.coupon}>Aplicar</button>{coupon && <span className="pill ok">{coupon.code}: −{gs(coupon.discount)}</span>}</div>
        {err && <p className="pill bad" style={{ padding: 10 }}>{err}</p>}
      </div>
      <div className="card" style={{ display: 'grid', gap: 8, alignContent: 'start' }}>
        <h2>Resumen</h2>
        {items.map((i) => <div key={i.id} className="st-line"><span>{i.qty} x {i.name}</span><b>{gs(i.price * i.qty)}</b></div>)}
        {discount > 0 && <div className="st-line"><span>Descuento</span><b>−{gs(discount)}</b></div>}
        <div className="st-line"><span>Envío</span><b>{f.method === 'delivery' && !quote ? 'Elegí tu ciudad' : quote?.free && f.method === 'delivery' ? 'Gratis' : gs(fee)}</b></div>
        <div className="st-line"><b>Total</b><b className="st-price">{gs(total - discount + fee)}</b></div>
        <p className="muted">{f.pay === 'transfer' ? 'Reservamos tu pedido por un tiempo para que hagas la transferencia y subas el comprobante.' : f.pay === 'cod' ? 'Pagás en efectivo cuando recibís tu pedido. Lo confirmamos antes de enviarlo.' : 'Reservamos tu stock mientras pagás. Al confirmarse el pago te avisamos por WhatsApp.'}</p>
        {!emailOk && <p className="st-warn">{f.email.trim() ? 'Revisá el correo: no parece válido.' : 'Falta tu correo electrónico: ahí te enviamos la factura.'}</p>}
        <button className="primary" disabled={busy || f.name.length < 2 || f.phone.length < 6 || !deliveryOk || !emailOk} onClick={submit}>{busy ? 'Procesando…' : f.pay === 'bancard' ? 'Pagar ahora' : 'Confirmar pedido'}</button>
      </div>
    </div>
  )
}

// Los pedidos hechos desde este equipo: así quien compró sin cuenta los vuelve a encontrar sin anotar ningún código.
interface MyOrder { number: string; token: string; at: number }
function myOrders(): MyOrder[] {
  try {
    const list: MyOrder[] = JSON.parse(localStorage.getItem('samantha.orders') ?? '[]')
    const old = JSON.parse(localStorage.getItem('samantha.last-order') ?? 'null') // compras de antes de tener la lista
    return old?.number && !list.some((o) => o.number === old.number) ? [...list, { ...old, at: 0 }] : list
  } catch { return [] }
}
function rememberOrder(number: string, token: string) {
  try { localStorage.setItem('samantha.orders', JSON.stringify([{ number, token, at: Date.now() }, ...myOrders().filter((o) => o.number !== number)].slice(0, 10))); localStorage.removeItem('samantha.last-order') } catch { /* sin almacenamiento */ }
}
const orderPath = (number: string, token: string, thanks = false) => `/tienda/${thanks ? 'gracias' : 'pedido'}/${number}?token=${encodeURIComponent(token)}`

// Pantalla de pago simulada: en producción se reemplaza por el checkout de Bancard (vPOS).
export function PayPage() {
  const { ref } = useParams()
  const [p, setP] = useState<any>(null)
  const [done, setDone] = useState('')
  useSeo('Pago — Librería Samantha', 'Pago seguro')
  useEffect(() => { shop('/pay/' + ref).then(setP).catch(() => setP(false)) }, [ref])
  async function simulate(approved: boolean) {
    const r = await shop(`/pay/${ref}/simulate`, { approved }).catch((e) => ({ error: e.message }))
    setDone((r as any).error ?? (approved ? 'ok' : 'rejected'))
  }
  const last = p && myOrders().find((o) => o.number === p.number)
  if (p === false) return <div className="st-pay card">Pago no encontrado.</div>
  if (!p) return <div className="st-pay card">Cargando…</div>
  return (
    <div className="st-pay card">
      <h1>Pago del pedido {p.number}</h1>
      <div className="st-price big">{gs(p.amount)}</div>
      {done === 'ok' && <><p className="pill ok" style={{ padding: 10 }}>¡Pago aprobado!</p>{last && <Link to={orderPath(last.number, last.token, true)}>Ver mi pedido</Link>}</>}
      {done === 'rejected' && <><p className="pill bad" style={{ padding: 10 }}>Pago rechazado. Podés intentar de nuevo.</p>{last && <Link to={orderPath(last.number, last.token)}>Ver mi pedido</Link>}</>}
      {!done && (p.status !== 'pending' ? <p>Este pago ya fue procesado.</p> : p.mock ? (
        <><p className="muted">Entorno de pruebas: simulá la respuesta de la pasarela de pagos.</p>
          <div className="row"><button className="primary" onClick={() => simulate(true)}>Simular pago aprobado</button><button className="danger" onClick={() => simulate(false)}>Simular rechazo</button></div></>
      ) : <p>Redirigiendo a la pasarela…</p>)}
    </div>
  )
}

const PAY_NAME: Record<string, string> = { transfer: 'Transferencia bancaria', cod: 'Efectivo al recibir', bancard: 'Tarjeta en línea' }
const payState = (o: any) => o.payment_status === 'pending' && o.payment_method === 'cod' ? 'Pagás al recibir'
  : ({ pending: 'Pendiente de pago', in_review: 'Comprobante en revisión', approved: 'Pago confirmado', rejected: 'Pago rechazado', refunded: 'Reembolsado' } as Record<string, string>)[o.payment_status]
const stageKind = (o: any) => o.stage === 'cancelled' ? 'bad' : ['delivered', 'picked_up'].includes(o.stage) ? 'ok' : 'warn'

// La página de un pedido, con su código en el enlace. Con «thanks» es la que aparece apenas se confirma la compra.
function OrderPage({ thanks }: { thanks?: boolean }) {
  const { number = '' } = useParams()
  const [sp] = useSearchParams()
  const nav = useNavigate()
  const { toast } = useApp()
  const { profile, ready } = useCustomer()
  const token = sp.get('token') ?? ''
  const [o, setO] = useState<any>(null)
  const [err, setErr] = useState('')
  const [proof, setProof] = useState<{ file: File | null; amount: string; ref: string; accountId: string }>({ file: null, amount: '', ref: '', accountId: '' })
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState('')
  const [proofErr, setProofErr] = useState('')
  useSeo(thanks ? '¡Gracias por tu pedido! — Librería Samantha' : 'Seguimiento de pedido — Librería Samantha', 'Consultá el estado de tu pedido')
  const load = () => shop(`/orders/${number}?token=${encodeURIComponent(token)}`)
    .then((r) => { setO(r); setErr(''); setProof((p) => (p.accountId || !r.transfer_accounts?.length ? p : { ...p, accountId: String(r.transfer_accounts[0].id), amount: String(r.total) })) })
    // un corte de internet no borra lo que ya se está viendo
    .catch((e) => setErr(/no encontrado/i.test(e.message) ? 'missing' : 'offline'))
  useEffect(() => { window.scrollTo(0, 0); load(); const t = setInterval(load, 8000); return () => clearInterval(t) }, [number, token])

  // Guarda el pedido en la cuenta con la que se entró (si ya es de esa cuenta, solo lo abre).
  async function toAccount() {
    try { sessionStorage.removeItem('samantha.claim') } catch { /* sin almacenamiento */ }
    try { await cust(`/orders/${number}/claim`, { body: { token } }); nav(`/tienda/cuenta/pedidos/${number}`) } catch (e: any) { toast(e.message, true) }
  }
  // Volvió de crear la cuenta o de ingresar desde esta misma página: el pedido se guarda solo.
  useEffect(() => { if (profile && sessionStorage.getItem('samantha.claim') === number) toAccount() }, [profile?.id])
  const goAuth = (to: string) => { try { sessionStorage.setItem('samantha.claim', number) } catch { /* sin almacenamiento */ } nav(`/tienda/${to}?next=${encodeURIComponent(orderPath(number, token))}`) }

  async function sendProof() {
    if (!proof.file) return
    setSending(true); setSent(''); setProofErr('')
    try {
      const r = await shop(`/orders/${number}/proof`, { token, accountId: proof.accountId ? Number(proof.accountId) : null, amount: proof.amount ? Number(proof.amount.replace(/\D/g, '')) : null, reference: proof.ref || null, filename: proof.file.name, mime: proof.file.type, dataBase64: await fileToBase64(proof.file) })
      setSent(r.message); setProof({ ...proof, file: null }); load()
    } catch (e: any) { setProofErr(e.message) } finally { setSending(false) }
  }

  if (!o) return err === 'missing' ? <FindOrder start={number} missing /> : <p className="muted">{err ? 'No pudimos cargar tu pedido. Revisá tu conexión: volvemos a probar solos.' : 'Cargando tu pedido…'}</p>
  const cancelled = o.status === 'cancelled'
  const canUpload = o.payment_method === 'transfer' && ['pending', 'rejected'].includes(o.payment_status) && !cancelled
  const subtotal = o.items.reduce((s: number, i: any) => s + i.unit_price * i.qty, 0)
  const first = String(o.customer_name ?? '').trim().split(/\s+/)[0]
  return (
    <div className="op">
      {thanks && !cancelled
        ? <header className="card op-hero">
            <span className="op-check" aria-hidden="true"><svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.6 4.6L19 7.5" /></svg></span>
            <h1>¡Gracias por tu pedido{first ? `, ${first}` : ''}!</h1>
            <p>Ya lo recibimos. Tu número de pedido es <b style={{ whiteSpace: 'nowrap' }}>{o.number}</b>.</p>
            <p className="muted">{o.notice === 'sent' ? <>Te mandamos el detalle por WhatsApp al <b>{o.phone}</b>.</> : o.notice === 'queued' ? <>Te estamos mandando el detalle por WhatsApp al <b>{o.phone}</b>.</> : 'En esta página ves cómo va tu pedido: se actualiza sola.'}</p>
          </header>
        : <header className="op-head"><div><h1>Pedido {o.number}</h1><span className="muted">Realizado el {fmtDT(o.created_at)}</span></div><span className={'pill big ' + stageKind(o)}>{o.stage_label}</span></header>}

      <section className="card"><div className="op-title"><h2>Estado de tu pedido</h2>{thanks && <span className={'pill ' + stageKind(o)}>{o.stage_label}</span>}</div>
        <p className="op-text">{o.stage_text}{cancelled && o.cancel_reason ? ` Motivo: ${o.cancel_reason}.` : ''}{o.exception && !cancelled ? ` ${o.exception}.` : ''}</p>
        {!cancelled && <ol className="acc-progress">{o.progress.map((p: any) => <li key={p.stage} className={(p.done ? 'done ' : '') + (p.current ? 'current' : '')} aria-current={p.current ? 'step' : undefined}><i>{p.done ? '✓' : ''}</i><b>{p.label}</b><small>{p.at ? fmtDT(p.at) : ''}</small></li>)}</ol>}
        {o.carrier && !cancelled && <p className="op-text">Transporte: <b>{o.carrier}</b>{o.tracking_number && <> · Guía {o.tracking_url ? <a href={o.tracking_url} target="_blank" rel="noreferrer">{o.tracking_number}</a> : o.tracking_number}</>}</p>}
      </section>

      {o.pending_payment_ref && o.payment_status !== 'approved' && !cancelled && o.payment_method === 'bancard' && <section className="card op-pay"><h2>Falta el pago</h2><p className="op-text">Tu pedido se confirma cuando se aprueba el pago con tarjeta.</p><Link to={`/pay/${o.pending_payment_ref}`} className="btn primary">Ir a pagar</Link></section>}
      {o.payment_method === 'transfer' && o.payment_status === 'in_review' && !cancelled && <section className="card op-pay"><h2>Recibimos tu comprobante</h2><p className="op-text">Lo estamos revisando. Mientras tanto, tu pedido queda reservado.</p></section>}
      {canUpload && <section className="card op-pay">
        <h2>{o.payment_status === 'rejected' ? 'Subí un comprobante nuevo' : 'Falta un paso: transferí y subí el comprobante'}</h2>
        {o.proof_rejected_reason && <p className="pill bad acc-msg">No pudimos validar tu comprobante: {o.proof_rejected_reason}.</p>}
        <p className="op-text">Transferí <b>{gs(o.total)}</b> y poné <b>{o.number}</b> en el concepto.{o.reserve_expires_at && new Date(o.reserve_expires_at) > new Date() ? ` Los productos quedan reservados para vos hasta esta fecha: ${fmtDT(o.reserve_expires_at)}` : ''}</p>
        {o.transfer_accounts.map((a: any) => <div key={a.id} className="acc-bank"><span><b>{a.bank_name ?? a.name}</b>{a.is_demo && <span className="pill warn" style={{ marginLeft: 8 }}>Cuenta de demostración</span>}</span>
          <span>N.º de cuenta: <b>{a.account_number}</b>{a.account_type ? ' · ' + a.account_type : ''}</span><span>Titular: <b>{a.holder}</b>{a.holder_document ? ' · ' + a.holder_document : ''}</span>{a.alias && <span>Alias: <b>{a.alias}</b></span>}
          {a.instructions && <span className="muted">{a.instructions}</span>}</div>)}
        <div className="form">
          {o.transfer_accounts.length > 1 && <label>Cuenta a la que transferiste<select value={proof.accountId} onChange={(e) => setProof({ ...proof, accountId: e.target.value })}>{o.transfer_accounts.map((a: any) => <option key={a.id} value={a.id}>{a.bank_name ?? a.name}</option>)}</select></label>}
          <label>Importe transferido<input inputMode="numeric" value={proof.amount} onChange={(e) => setProof({ ...proof, amount: e.target.value })} /></label>
          <label>N.º de operación (opcional)<input value={proof.ref} onChange={(e) => setProof({ ...proof, ref: e.target.value })} /></label>
          <label>Comprobante (foto o PDF)<input type="file" accept="image/*,application/pdf" onChange={(e) => setProof({ ...proof, file: e.target.files?.[0] ?? null })} /></label>
        </div>
        {proofErr && <p className="pill bad acc-msg">{proofErr}</p>}
        <button className="primary" disabled={!proof.file || sending} onClick={sendProof}>{sending ? 'Enviando…' : 'Enviar comprobante'}</button>
      </section>}
      {sent && <p className="pill ok acc-msg" role="status">{sent}</p>}

      <div className="acc-two">
        <section className="card"><h2>Resumen</h2>
          {o.items.map((i: any, n: number) => <div key={n} className="acc-item">{i.image_url ? <img src={i.image_url.replace('s=md', 's=thumb')} alt="" /> : <span className="acc-noimg">▣</span>}<span><b>{i.name}</b><small className="muted">{i.qty} × {gs(i.unit_price)}</small></span><b>{gs(i.qty * i.unit_price)}</b></div>)}
          <div className="acc-sum"><div><span>Productos</span><b>{gs(subtotal)}</b></div>{o.discount > 0 && <div><span>Descuento{o.coupon ? ` (${o.coupon})` : ''}</span><b>−{gs(o.discount)}</b></div>}
            {o.delivery_method === 'delivery' && <div><span>Envío</span><b>{o.delivery_fee ? gs(o.delivery_fee) : 'Gratis'}</b></div>}<div className="t"><span>Total</span><b>{gs(o.total)}</b></div></div></section>
        <section className="card"><h2>Entrega y pago</h2>
          <dl className="op-data">
            <dt>Entrega</dt><dd>{o.delivery_method === 'pickup' ? 'Retiro en el local' : <>Delivery a {[o.address, o.neighborhood, o.city].filter(Boolean).join(', ')}{o.reference && <small className="muted">{o.reference}</small>}</>}</dd>
            <dt>Forma de pago</dt><dd>{PAY_NAME[o.payment_method] ?? o.payment_method}<span className={'pill ' + (o.payment_status === 'approved' ? 'ok' : o.payment_status === 'rejected' ? 'bad' : 'warn')}>{payState(o)}</span></dd>
            <dt>A nombre de</dt><dd>{o.customer_name}<small className="muted">{o.phone}</small></dd>
            {o.recipient_name && o.recipient_name !== o.customer_name && <><dt>Recibe</dt><dd>{o.recipient_name}</dd></>}
          </dl></section>
      </div>

      {ready && (profile
        ? <div className="op-actions"><button className="primary" onClick={toAccount}>{o.has_account ? 'Ver en mi cuenta' : 'Guardar en mi cuenta'}</button><Link className="btn" to="/tienda">Seguir comprando</Link></div>
        : <>
            <section className="card op-account"><div><h2>{o.has_account ? 'Este pedido está en tu cuenta' : 'Guardá este pedido en tu cuenta'}</h2><p className="op-text muted">{o.has_account ? 'Ingresá para ver todos tus pedidos, consultas y facturas.' : 'Vas a ver todos tus pedidos en un solo lugar y la próxima compra es más rápida.'}</p></div>
              <div className="op-actions">{!o.has_account && <button className="primary" onClick={() => goAuth('registro')}>Crear mi cuenta</button>}<button className={o.has_account ? 'primary' : ''} onClick={() => goAuth('ingresar')}>{o.has_account ? 'Ingresar' : 'Ya tengo cuenta'}</button></div></section>
            <div className="op-actions">{thanks && <Link className="btn" to={orderPath(number, token)}>Seguir mi pedido</Link>}<Link className="btn" to="/tienda">Seguir comprando</Link></div>
          </>)}
    </div>
  )
}

// «Mis pedidos» sin cuenta: los hechos desde este equipo, o cualquiera con su número y código.
function FindOrder({ start = '', missing }: { start?: string; missing?: boolean }) {
  const nav = useNavigate()
  const { profile } = useCustomer()
  const [num, setNum] = useState(start)
  const [tok, setTok] = useState('')
  const [list, setList] = useState(myOrders)
  const [info, setInfo] = useState<Record<string, any>>({})
  useSeo('Mis pedidos — Librería Samantha', 'Consultá el estado de tus pedidos')
  useEffect(() => { list.forEach((m) => shop(`/orders/${m.number}?token=${encodeURIComponent(m.token)}`).then((r) => setInfo((x) => ({ ...x, [m.number]: r }))).catch(() => {})) }, [])
  const forget = () => { if (!confirm('¿Borrar esta lista de este equipo? Tus pedidos siguen en marcha.')) return; localStorage.removeItem('samantha.orders'); localStorage.removeItem('samantha.last-order'); setList([]) }
  return (
    <div className="op">
      <h1>Mis pedidos</h1>
      {missing && <p className="pill bad acc-msg">No encontramos ese pedido. Revisá el número y el código.</p>}
      {list.length > 0 && <section className="op-list"><div className="op-title"><h2>Hechos desde este equipo</h2><button className="link" onClick={forget}>Borrar la lista</button></div>
        {list.map((m) => { const r = info[m.number]; return <Link key={m.number} className="card op-row" to={orderPath(m.number, m.token)}><span><b>{m.number}</b><small className="muted">{r ? fmtDT(r.created_at) : m.at ? fmtDT(new Date(m.at).toISOString()) : ''}</small></span>{r && <span className="op-row-r"><b>{gs(r.total)}</b><span className={'pill ' + stageKind(r)}>{r.stage_label}</span></span>}</Link> })}</section>}
      <form className="card op-find" onSubmit={(e) => { e.preventDefault(); nav(orderPath(num.trim().toUpperCase(), tok.trim())) }}>
        <h2>Buscar un pedido</h2><p className="op-text muted">Lo más fácil es abrir el enlace que te mandamos por WhatsApp. También podés escribir el número y el código del pedido.</p>
        <div className="form"><label>Número de pedido<input value={num} onChange={(e) => setNum(e.target.value)} placeholder="P-000123" /></label><label>Código<input value={tok} onChange={(e) => setTok(e.target.value)} /></label></div>
        <button className="primary" disabled={!num.trim() || !tok.trim()}>Buscar</button></form>
      <p className="muted">{profile ? <Link to="/tienda/cuenta/pedidos">Ver los pedidos de mi cuenta</Link> : <><Link to="/tienda/ingresar?next=/tienda/cuenta/pedidos">Ingresá a tu cuenta</Link> para ver todos tus pedidos.</>}</p>
    </div>
  )
}

function SchoolLists() {
  const { add } = useCart()
  const nav = useNavigate()
  const [lists, setLists] = useState<any[]>([])
  const [open, setOpen] = useState<any>(null)
  useSeo('Listas escolares — Librería Samantha', 'Comprá la lista completa de útiles de tu colegio y grado en un solo paso')
  useEffect(() => { shop('/school-lists').then(setLists).catch(() => {}) }, [])
  const total = open?.items.reduce((s: number, i: any) => s + i.price * i.qty, 0) ?? 0
  return (
    <>
      <h1>Listas escolares</h1><p className="muted">Elegí tu colegio y grado y llevá la lista completa.</p>
      <div className="st-chips">{lists.map((l) => <button key={l.id} className={open?.id === l.id ? 'primary' : ''} onClick={() => shop('/school-lists/' + l.id).then(setOpen)}>{l.school} — {l.grade}</button>)}</div>
      {!lists.length && <p className="muted">Todavía no cargamos listas. Escribinos por WhatsApp con la foto de tu lista.</p>}
      {open && <div className="card">
        {open.items.map((i: any) => <div key={i.id} className="st-line"><span>{i.qty} x {i.name} {i.availability === 'out' && <span className="pill bad">Agotado</span>}</span><b>{gs(i.price * i.qty)}</b></div>)}
        <div className="st-line"><b>Total de la lista</b><b className="st-price">{gs(total)}</b></div>
        <button className="primary" style={{ marginTop: 12 }} onClick={() => { open.items.filter((i: any) => i.availability !== 'out').forEach((i: any) => add(i, i.qty)); nav('/tienda/carrito') }}>Agregar toda la lista al carrito</button>
      </div>}
    </>
  )
}

function PrintRequest() {
  useSeo('Impresiones y fotocopias — Librería Samantha', 'Pedí tu presupuesto de impresión, copias, anillado y plastificado')
  const [f, setF] = useState({ customerName: '', phone: '', description: '', copies: 1, pages: 1, color: false, finishing: '' })
  const [done, setDone] = useState<any>(null)
  const [err, setErr] = useState('')
  const set = (k: string, num = false) => (e: any) => setF({ ...f, [k]: num ? Number(e.target.value) : e.target.value })
  async function send() { try { setDone(await shop('/print-requests', { ...f, finishing: f.finishing || null })); setErr('') } catch (e: any) { setErr(e.message) } }
  if (done) return <div className="card" style={{ maxWidth: 520, margin: '0 auto' }}><h1>¡Solicitud enviada!</h1><p>Número <b>{done.number}</b>. Presupuesto estimado <b>{gs(done.estimatedPrice)}</b>. Te confirmamos por WhatsApp antes de cobrar; enviá el archivo a nuestro WhatsApp.</p></div>
  return (
    <div className="card" style={{ maxWidth: 620, margin: '0 auto', display: 'grid', gap: 12 }}>
      <h1>Impresiones y fotocopias</h1>
      <div className="form">
        <label>Nombre<input value={f.customerName} onChange={set('customerName')} /></label>
        <label>Teléfono / WhatsApp<input value={f.phone} onChange={set('phone')} /></label>
        <label>¿Qué necesitás imprimir?<input value={f.description} onChange={set('description')} /></label>
        <label>Copias<NumInput min={1} value={f.copies} onChange={set('copies', true)} /></label>
        <label>Páginas por copia<NumInput min={1} value={f.pages} onChange={set('pages', true)} /></label>
        <label>Terminación<select value={f.finishing} onChange={set('finishing')}><option value="">Ninguna</option><option value="anillado">Anillado</option><option value="plastificado">Plastificado</option></select></label>
      </div>
      <label className="row" style={{ flexDirection: 'row' }}><input type="checkbox" style={{ width: 'auto' }} checked={f.color} onChange={(e) => setF({ ...f, color: e.target.checked })} /> A color</label>
      {err && <p className="pill bad" style={{ padding: 10 }}>{err}</p>}
      <button className="primary" onClick={send} disabled={f.customerName.length < 2 || f.phone.length < 6 || f.description.length < 3}>Pedir presupuesto</button>
    </div>
  )
}

const CHIPS = ['Biblias', 'Devocionales', 'Costos de envío', 'Formas de pago', 'Ver mi carrito', 'Seguir mi pedido']
const CHAT_WELCOME = '¡Hola! Soy el asistente de Samantha. Te ayudo a elegir Biblias, devocionales y regalos, armar tu pedido, pagarlo y seguirlo. ¿Qué necesitás?'
type ChatMsg = { from: 'me' | 'bot'; text: string; at: number; error?: boolean; blocks?: any[] }
const hhmm = (t: number) => new Date(t).toLocaleTimeString('es-PY', { hour: '2-digit', minute: '2-digit' })

/** Conversa con el agente: la respuesta llega en líneas JSON (estados de progreso y resultado final). */
async function callAgent(sid: string, payload: { message?: string; action?: any; cart: { id: number; qty: number }[] }, onStatus: (t: string) => void): Promise<any> {
  let token: string | null = null
  try { token = localStorage.getItem('samantha.ctoken') } catch { /* sin almacenamiento */ }
  const res = await fetch('/api/shop/chat/agent', { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify({ sessionId: sid, ...payload }) })
  if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error ?? `Error ${res.status}`) }
  let fin: any = null
  const eat = (line: string) => { if (!line.trim()) return; try { const ev = JSON.parse(line); if (ev.t === 'status') onStatus(ev.text); else if (ev.t === 'final') fin = ev } catch { /* línea incompleta */ } }
  if (res.body) {
    const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = ''
    for (;;) { const { done, value } = await reader.read(); if (done) break; buf += dec.decode(value, { stream: true }); let i; while ((i = buf.indexOf('\n')) >= 0) { eat(buf.slice(0, i)); buf = buf.slice(i + 1) } }
    eat(buf)
  } else (await res.text()).split('\n').forEach(eat)
  if (!fin) throw new Error('sin respuesta')
  return fin
}

function ChatBlocks({ blocks, msgIndex, live, busy, act, say, go }: { blocks: any[]; msgIndex: number; live: { cart: number; checkout: number }; busy: boolean; act: (a: any) => void; say: (t: string) => void; go: (href: string, external?: boolean) => void }) {
  return <div className="sf-blocks">{blocks.map((b, i) => {
    switch (b.type) {
      case 'products': return (
        <div key={i} className="sf-pcards">{b.items.map((p: any) => (
          <div key={p.id} className="sf-pcard">
            <button className="sf-pcard-img" onClick={() => go(`/tienda/producto/${p.id}`)} aria-label={`Ver ${p.name}`}>{p.image ? <img src={p.image} alt="" loading="lazy" /> : <span>{p.name.slice(0, 1)}</span>}</button>
            <b className="sf-pcard-name">{p.name}</b>
            {p.author && <small>{p.author}</small>}
            <div className="sf-pcard-price"><strong>{gs(p.price)}</strong>{p.list_price && <s>{gs(p.list_price)}</s>}</div>
            {p.availability === 'low' && <em>Quedan pocas</em>}
            {p.availability === 'out' ? <span className="sf-pill bad">Agotado</span> : <button className="sf-mini-primary" disabled={busy} onClick={() => act({ type: 'add', productId: p.id })}>Agregar</button>}
          </div>))}
        </div>)
      case 'cart': {
        const isLive = live.cart === msgIndex
        if (!isLive) return <div key={i} className="sf-chip-note">Carrito: {b.count} {b.count === 1 ? 'producto' : 'productos'} · {gs(b.subtotal)}</div>
        return (
          <div key={i} className="sf-ccard">
            <div className="sf-ccard-head"><b>Tu carrito</b><small>{b.count} {b.count === 1 ? 'producto' : 'productos'}</small></div>
            {!b.lines.length && <p className="muted">Todavía no agregaste nada.</p>}
            {b.lines.map((l: any) => (
              <div key={l.id} className="sf-cline">
                <span className="sf-cline-img">{l.image ? <img src={l.image} alt="" loading="lazy" /> : l.name.slice(0, 1)}</span>
                <span className="sf-cline-info"><b>{l.name}</b><small>{gs(l.price)} c/u</small></span>
                <span className="sf-step"><button disabled={busy} onClick={() => act({ type: 'set', productId: l.id, qty: l.qty - 1 })} aria-label="Restar">−</button><i>{l.qty}</i><button disabled={busy || l.qty >= l.max} onClick={() => act({ type: 'set', productId: l.id, qty: l.qty + 1 })} aria-label="Sumar">+</button></span>
                <strong className="sf-cline-total">{gs(l.price * l.qty)}</strong>
              </div>))}
            {b.lines.length > 0 && <>
              <div className="sf-ctotal"><span>Productos</span><strong>{gs(b.subtotal)}</strong></div>
              <div className="sf-cactions"><button className="sf-mini-primary" disabled={busy} onClick={() => say('Quiero finalizar mi compra')}>Finalizar compra</button><button className="sf-mini-ghost" disabled={busy} onClick={() => act({ type: 'clear' })}>Vaciar</button></div></>}
          </div>)
      }
      case 'checkout': {
        const isLive = live.checkout === msgIndex && live.cart <= msgIndex + 1
        return (
          <div key={i} className={'sf-ocard' + (isLive ? '' : ' stale')}>
            <div className="sf-ccard-head"><b>Resumen de tu pedido</b>{!isLive && <small>Ya no vigente</small>}</div>
            {b.lines.map((l: any) => <div key={l.id} className="sf-oline"><span>{l.qty} × {l.name}</span><span>{gs(l.price * l.qty)}</span></div>)}
            <div className="sf-oline sub"><span>Productos</span><span>{gs(b.subtotal)}</span></div>
            {b.discount > 0 && <div className="sf-oline sub"><span>Descuento{b.coupon ? ` (${b.coupon})` : ''}</span><span>−{gs(b.discount)}</span></div>}
            <div className="sf-oline sub"><span>{b.delivery.method === 'pickup' ? 'Retiro en el local' : `Envío a ${b.delivery.city}`}</span><span>{b.fee ? gs(b.fee) : 'Sin costo'}</span></div>
            <div className="sf-oline total"><span>Total</span><span>{gs(b.total)}</span></div>
            <dl className="sf-odata"><dt>Forma de pago</dt><dd>{b.payment.label}</dd>
              {b.delivery.method === 'delivery' && <><dt>Entrega en</dt><dd>{b.delivery.address}{b.delivery.reference ? ` (${b.delivery.reference})` : ''}</dd>{b.delivery.eta && <><dt>Plazo</dt><dd>{b.delivery.eta}</dd></>}</>}
              <dt>A nombre de</dt><dd>{b.customer.name} · {b.customer.phone}</dd></dl>
            {isLive && <div className="sf-cactions"><button className="sf-mini-primary big" disabled={busy} onClick={() => act({ type: 'confirm_checkout', draftId: b.draftId })}>Confirmar pedido</button><button className="sf-mini-ghost" disabled={busy} onClick={() => act({ type: 'cancel_checkout' })}>Cambiar</button></div>}
          </div>)
      }
      case 'order': {
        const o = b.order
        return (
          <div key={i} className="sf-ocard">
            <div className="sf-ccard-head"><b>Pedido {o.number}</b><span className={'sf-pill ' + (o.cancelled ? 'bad' : o.stage === 'delivered' || o.stage === 'picked_up' ? 'ok' : 'warn')}>{o.stageLabel}</span></div>
            <ol className="sf-steps">{o.progress.map((p: any) => <li key={p.stage} className={(p.done ? 'done ' : '') + (p.current ? 'current' : '')}><i /><span>{p.label}</span></li>)}</ol>
            <p className="sf-ostage">{o.stageText}</p>
            {o.items.slice(0, 4).map((it: any, n: number) => <div key={n} className="sf-oline"><span>{it.qty} × {it.name}</span><span>{gs(it.price * it.qty)}</span></div>)}
            {o.items.length > 4 && <div className="sf-oline sub"><span>y {o.items.length - 4} más</span><span /></div>}
            {o.money.shipping > 0 && <div className="sf-oline sub"><span>Envío</span><span>{gs(o.money.shipping)}</span></div>}
            <div className="sf-oline total"><span>Total</span><span>{gs(o.money.total)}</span></div>
            <dl className="sf-odata">
              <dt>Pago</dt><dd><span className={'sf-pill ' + (o.payment.status === 'approved' ? 'ok' : o.payment.status === 'rejected' ? 'bad' : 'warn')}>{o.payment.label}</span> · {o.payment.methodLabel}</dd>
              <dt>Entrega</dt><dd>{o.delivery.method === 'pickup' ? 'Retiro en el local' : `Delivery${o.delivery.city ? ' a ' + o.delivery.city : ''}`}</dd>
              {o.delivery.address && <><dt>Dirección</dt><dd>{o.delivery.address}</dd></>}
              {o.delivery.carrier && <><dt>Transportista</dt><dd>{o.delivery.carrier}</dd></>}
              {o.delivery.trackingNumber && <><dt>Guía</dt><dd>{o.delivery.trackingUrl ? <a href={o.delivery.trackingUrl} target="_blank" rel="noreferrer">{o.delivery.trackingNumber}</a> : o.delivery.trackingNumber}</dd></>}
              {o.delivery.eta && <><dt>Llegada estimada</dt><dd>{o.delivery.eta}</dd></>}
            </dl>
            {o.pay?.kind === 'transfer' && o.pay.accounts?.length > 0 && <div className="sf-bank">{o.pay.accounts.slice(0, 2).map((a: any, n: number) => <div key={n}><b>{a.bank_name}</b><span>{a.holder}{a.holder_document ? ` · ${a.holder_document}` : ''}</span><span>{a.account_type ? a.account_type + ' · ' : ''}{a.account_number}{a.alias ? ` · alias ${a.alias}` : ''}</span></div>)}<small>Después de transferir, subí el comprobante en la página del pedido.</small></div>}
            <div className="sf-cactions">
              {o.pay?.kind === 'card' && <button className="sf-mini-primary big" onClick={() => go(o.pay.href)}>Pagar con tarjeta</button>}
              <button className={o.pay?.kind === 'transfer' ? 'sf-mini-primary' : 'sf-mini-ghost'} onClick={() => go(o.link)}>{o.pay?.kind === 'transfer' ? 'Subir comprobante' : 'Ver pedido completo'}</button>
            </div>
          </div>)
      }
      case 'orders': return (
        <div key={i} className="sf-ocard">
          <div className="sf-ccard-head"><b>Tus pedidos</b></div>
          {b.items.map((o: any) => <button key={o.number} className="sf-orow" disabled={busy} onClick={() => say('Ver el pedido ' + o.number)}><span><b>{o.number}</b><small>{new Date(o.createdAt).toLocaleDateString('es-PY')} · {o.units} {o.units === 1 ? 'producto' : 'productos'}</small></span><span className="sf-orow-r"><strong>{gs(o.total)}</strong><span className={'sf-pill ' + (o.stage === 'cancelled' ? 'bad' : o.stage === 'delivered' || o.stage === 'picked_up' ? 'ok' : 'warn')}>{o.stageLabel}</span></span></button>)}
        </div>)
      case 'links': return <div key={i} className="sf-links">{b.items.map((l: any, n: number) => <button key={n} className={l.primary ? 'sf-mini-primary' : 'sf-mini-ghost'} onClick={() => (l.action === 'open-cart' ? go('#cart') : go(l.href, l.external))}>{l.label}</button>)}</div>
      default: return null
    }
  })}</div>
}

function ChatWidget() {
  const loc = useLocation()
  const nav = useNavigate()
  const online = useOnline()
  const cartCtx = useCart()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState('')
  const [info, setInfo] = useState<any>(null)
  const [msgs, setMsgs] = useState<ChatMsg[]>(() => {
    try { const j = sessionStorage.getItem('samantha.chat.msgs'); if (j) { const m = JSON.parse(j); if (Array.isArray(m) && m.length) return m } } catch { /* sin almacenamiento */ }
    return [{ from: 'bot', text: CHAT_WELCOME, at: Date.now() }]
  })
  const [text, setText] = useState('')
  const sid = useRef((() => { try { let s = localStorage.getItem('samantha.chat'); if (!s) { s = crypto.randomUUID(); localStorage.setItem('samantha.chat', s) } return s } catch { return crypto.randomUUID() } })())
  const box = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { try { sessionStorage.setItem('samantha.chat.msgs', JSON.stringify(msgs.slice(-40))) } catch { /* sin almacenamiento */ } }, [msgs])
  useEffect(() => { body.current?.scrollTo({ top: body.current.scrollHeight, behavior: 'smooth' }) }, [msgs, busy, progress, open])
  useEffect(() => { if (open && !info) shop('/info').then(setInfo).catch(() => {}) }, [open])
  // En el teléfono el chat ocupa toda la pantalla visible: sigue al teclado y bloquea el scroll de la página.
  useEffect(() => {
    if (!open) return
    document.documentElement.classList.add('chat-open')
    const vv = window.visualViewport
    const fit = () => { if (box.current && vv) { box.current.style.setProperty('--vvh', vv.height + 'px'); box.current.style.setProperty('--vvt', vv.offsetTop + 'px') } body.current?.scrollTo({ top: body.current.scrollHeight }) }
    fit(); vv?.addEventListener('resize', fit); vv?.addEventListener('scroll', fit)
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    window.addEventListener('keydown', esc)
    if (!window.matchMedia('(pointer: coarse)').matches) setTimeout(() => input.current?.focus(), 60)
    return () => { document.documentElement.classList.remove('chat-open'); vv?.removeEventListener('resize', fit); vv?.removeEventListener('scroll', fit); window.removeEventListener('keydown', esc) }
  }, [open])
  const wa = info?.whatsapp?.replace(/\D/g, '')
  const waLink = wa ? `https://wa.me/${wa}?text=${encodeURIComponent('Hola, quiero consultar por un producto')}` : ''
  const grow = () => { const el = input.current; if (el) { el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 120) + 'px' } }
  const go = (href: string, external?: boolean) => {
    if (href === '#cart') { setOpen(false); cartCtx.setOpen(true); return }
    if (external || /^https?:/.test(href)) { window.open(href, '_blank', 'noopener'); return }
    setOpen(false); nav(href)
  }
  // Una consulta al agente: mensaje de texto o acción de un botón. El carrito de la tienda viaja y vuelve validado.
  const send = async (p: { message?: string; action?: any }, shown?: string) => {
    if (busy) return
    if (shown) setMsgs((m) => [...m, { from: 'me', text: shown, at: Date.now() }])
    setBusy(true); setProgress('')
    try {
      const fin = await callAgent(sid.current, { ...p, cart: cartCtx.items.map((i) => ({ id: i.id, qty: i.qty })) }, setProgress)
      if (Array.isArray(fin.cart)) cartCtx.replace(fin.cart)
      setMsgs((m) => [...m, { from: 'bot', text: fin.reply, at: Date.now(), blocks: fin.blocks?.length ? fin.blocks : undefined }])
    } catch (e: any) {
      setMsgs((m) => [...m, { from: 'bot', text: e?.message && !/^Error \d+|Failed to fetch|NetworkError|sin respuesta/.test(e.message) ? e.message : 'No pude responder ahora. Revisá tu conexión y probá de nuevo' + (wa ? ', o escribinos por WhatsApp.' : '.'), at: Date.now(), error: true }])
    }
    setBusy(false); setProgress('')
  }
  const say = (raw: string) => { const t = raw.trim(); if (!t) return; setText(''); requestAnimationFrame(grow); send({ message: t }, t) }
  const act = (action: any) => send({ action })
  const newChat = () => {
    try { const s = crypto.randomUUID(); localStorage.setItem('samantha.chat', s); sid.current = s } catch { sid.current = crypto.randomUUID() }
    setMsgs([{ from: 'bot', text: CHAT_WELCOME, at: Date.now() }]); setText('')
  }
  const render = (t: string) => t.split('\n').map((line, i) => <div key={i} className="bline">{line.split(/(https?:\/\/\S+)/).map((p, j) => (/^https?:/.test(p) ? <a key={j} href={p} target="_blank" rel="noreferrer">{p}</a> : p))}</div>)
  if (loc.pathname.startsWith('/tienda/checkout')) return null
  const first = msgs.length <= 1
  const lastWith = (type: string) => { for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].blocks?.some((b) => b.type === type)) return i; return -1 }
  const live = { cart: lastWith('cart'), checkout: lastWith('checkout') }
  const count = cartCtx.count
  return (
    <>
      {!open && <button className="st-chat-fab sf-chat-fab" onClick={() => setOpen(true)} aria-label="Abrir el asistente virtual"><SfIcon n="chat" size={24} /><span>Asistente</span>{count > 0 && <b>{count}</b>}</button>}
      {open && <div className="sf-chat" ref={box} role="dialog" aria-modal="true" aria-label="Asistente virtual">
        <header className="sf-chat-head">
          <button className="sf-chat-ico" onClick={() => setOpen(false)} aria-label="Cerrar el chat"><span className="i-back"><SfIcon n="back" size={22} /></span><span className="i-close"><SfIcon n="close" size={20} /></span></button>
          <LogoMark size={40} />
          <div className="sf-chat-who"><b>Asistente Samantha</b><small><i className={online ? 'on' : ''} />{online ? <>En línea<span className="hide-s"> · compras y pedidos</span></> : 'Sin conexión'}</small></div>
          <button className="sf-chat-ico" onClick={() => go('#cart')} aria-label={`Abrir el carrito, ${count} productos`} title="Carrito"><SfIcon n="bag" size={20} />{count > 0 && <b className="sf-chat-badge">{count}</b>}</button>
          <button className="sf-chat-ico sf-hide-d" onClick={newChat} aria-label="Nueva conversación" title="Nueva conversación"><SfIcon n="refresh" size={19} /></button>
          {waLink && <a className="sf-chat-ico" href={waLink} target="_blank" rel="noreferrer" aria-label="Hablar con una persona por WhatsApp" title="Hablar con una persona"><SfIcon n="chat" size={20} /></a>}
        </header>
        <div className="sf-chat-body" ref={body} role="log" aria-live="polite">
          {msgs.map((m, i) => <div key={i} className={'sf-msg ' + m.from + (m.error ? ' err' : '') + (m.blocks ? ' has-blocks' : '')}>
            <div className="bubble">{render(m.text)}</div>
            {m.blocks && <ChatBlocks blocks={m.blocks} msgIndex={i} live={live} busy={busy} act={act} say={say} go={go} />}
            <time>{hhmm(m.at)}</time></div>)}
          {first && <div className="sf-chat-chips">{CHIPS.map((c) => <button key={c} onClick={() => say(c)}>{c}</button>)}{waLink && <a href={waLink} target="_blank" rel="noreferrer">Hablar con una persona</a>}</div>}
          {busy && <div className="sf-msg bot"><div className="bubble typing" aria-label="Escribiendo"><i /><i /><i />{progress && <span>{progress}</span>}</div></div>}
        </div>
        {!online && <div className="sf-chat-off" role="status">Sin conexión. Cuando vuelva internet podés seguir la conversación.</div>}
        {!first && <div className="sf-chat-quick">{CHIPS.map((c) => <button key={c} onClick={() => say(c)} disabled={busy}>{c}</button>)}{waLink && <a href={waLink} target="_blank" rel="noreferrer">Persona</a>}</div>}
        <form className="sf-chat-in" onSubmit={(e) => { e.preventDefault(); say(text) }}>
          <textarea ref={input} rows={1} value={text} enterKeyHint="send" autoComplete="off" placeholder="Escribí tu consulta…" aria-label="Mensaje"
            onChange={(e) => { setText(e.target.value); grow() }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !window.matchMedia('(pointer: coarse)').matches) { e.preventDefault(); say(text) } }} />
          <button className="sf-send" disabled={busy || !online || !text.trim()} aria-label="Enviar"><SfIcon n="send" size={21} /></button>
        </form>
      </div>}
    </>
  )
}

export default function Store() {
  return (
    <CustomerProvider><CartProvider>
      <Layout>
        <Routes>
          <Route path="ingresar" element={<LoginPage />} />
          <Route path="registro" element={<RegisterPage />} />
          <Route path="verificar" element={<VerifyPage />} />
          <Route path="recuperar" element={<ForgotPage />} />
          <Route path="restablecer" element={<ResetPage />} />
          <Route path="cuenta/*" element={<AccountArea />} />
          <Route index element={<Home />} />
          <Route path="producto/:id" element={<ProductPage />} />
          <Route path="carrito" element={<CartPage />} />
          <Route path="checkout" element={<Checkout />} />
          <Route path="pedido" element={<FindOrder />} />
          <Route path="pedido/:number" element={<OrderPage key="pedido" />} />
          <Route path="gracias/:number" element={<OrderPage key="gracias" thanks />} />
          <Route path="listas" element={<SchoolLists />} />
          <Route path="impresiones" element={<PrintRequest />} />
        </Routes>
      </Layout>
    </CartProvider></CustomerProvider>
  )
}
