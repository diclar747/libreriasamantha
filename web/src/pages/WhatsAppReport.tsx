import { useState } from 'react'
import { useApp } from '../api'
import { EmptyRow, Field, Kpi, Pager, fmtDateTime, openAuthed, qs, useDebounced, useQuery } from '../ui'
import { Series } from './Dashboard'
import { showPhone } from './WhatsAppBoard'
import { Rich } from './WhatsAppChat'

const iso = (d: Date) => d.toLocaleDateString('en-CA')
const back = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return iso(d) }
const RANGES: [string, string, () => [string, string]][] = [['today', 'Hoy', () => [back(0), back(0)]], ['yesterday', 'Ayer', () => [back(1), back(1)]], ['7', '7 días', () => [back(6), back(0)]], ['30', '30 días', () => [back(29), back(0)]], ['month', 'Este mes', () => [back(0).slice(0, 8) + '01', back(0)]]]
const dur = (m: number | null) => (m === null ? '—' : m < 1 ? 'Menos de 1 min' : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.round(m / 1440)} días`)
const int = (n: number) => Number(n ?? 0).toLocaleString('es-PY')

export function MessageReport({ onOpen }: { onOpen: (id: number) => void }) {
  const { toast } = useApp()
  const [f, setF] = useState({ from: back(6), to: back(0), dir: '', by: '', type: '', q: '' })
  const [page, setPage] = useState(1)
  const [busy, setBusy] = useState(false)
  const set = (p: Partial<typeof f>) => { setF({ ...f, ...p }); setPage(1) }
  const q = useDebounced(f.q.trim()), filters = { ...f, q }
  const ok = f.from && f.to && f.from <= f.to
  const { data: d, loading } = useQuery<any>(ok ? '/whatsapp/report?' + qs({ ...filters, page }) : null)
  const t = d?.totals
  const excel = async () => { setBusy(true); try { await openAuthed('/whatsapp/report.xlsx?' + qs(filters), { download: `mensajes-whatsapp-${f.from}-a-${f.to}.xlsx` }) } catch (e: any) { toast(e.message, true) } finally { setBusy(false) } }
  return (
    <div className="stack wa-report">
      <div className="wa-chips">{RANGES.map(([k, l, r]) => { const [a, b] = r(), on = f.from === a && f.to === b; return <button key={k} className={'wa-chip' + (on ? ' on' : '')} aria-pressed={on} onClick={() => set({ from: a, to: b })}>{l}</button> })}</div>
      <div className="toolbar">
        <Field label="Desde"><input type="date" max={f.to} value={f.from} onChange={(e) => set({ from: e.target.value })} /></Field><Field label="Hasta"><input type="date" min={f.from} value={f.to} onChange={(e) => set({ to: e.target.value })} /></Field>
        <Field label="Sentido"><select value={f.dir} onChange={(e) => set({ dir: e.target.value, by: '' })}><option value="">Todos</option><option value="incoming">Recibidos</option><option value="outgoing">Enviados</option></select></Field>
        <Field label="Quién lo mandó"><select value={f.by} onChange={(e) => set({ by: e.target.value, dir: e.target.value ? 'outgoing' : f.dir })}><option value="">Todos</option><option value="team">Equipo, desde el sistema</option><option value="phone">Desde el teléfono</option><option value="auto">Avisos automáticos</option></select></Field>
        <Field label="Tipo"><select value={f.type} onChange={(e) => set({ type: e.target.value })}><option value="">Todos</option><option value="text">Texto</option><option value="file">Fotos, audios y archivos</option></select></Field>
        <label className="grow">Buscar<input type="search" placeholder="Contacto, teléfono o texto…" value={f.q} onChange={(e) => set({ q: e.target.value })} /></label>
        <button disabled={!ok || busy} onClick={excel}>{busy ? 'Preparando…' : 'Bajar Excel'}</button>
      </div>
      <div className="grid cols-4 wa-kpis">
        <Kpi label="Recibidos" value={t ? int(t.received) : '…'} sub={t ? `en ${int(t.chats)} ${t.chats === 1 ? 'conversación' : 'conversaciones'}` : ''} />
        <Kpi label="Enviados" value={t ? int(t.sent) : '…'} sub={t ? `${int(t.auto)} automáticos` : ''} />
        <Kpi label="Tiempo de respuesta" value={t ? dur(t.reply_minutes) : '…'} sub="lo habitual, sin contar avisos" />
        <Kpi label="No enviados" value={t ? int(t.failed) : '…'} sub={t?.failed ? 'mirá el motivo en la lista' : 'todo salió bien'} tone={t?.failed ? 'bad' : undefined} />
      </div>
      {d?.daily.length > 1 && <div className="card chart-card"><h2>Mensajes por día</h2><Series rows={d.daily} a={(r) => r.received} b={(r) => r.sent} labelA="Recibidos" labelB="Enviados" fmt={int} /></div>}
      <div className="card table-wrap" aria-busy={loading}><table><thead><tr><th>Fecha</th><th>Contacto</th><th>Sentido</th><th>Mensaje</th><th>Estado</th></tr></thead><tbody>
        {(d?.rows ?? []).map((r: any) => { const name = r.name ?? showPhone(r.phone); return <tr key={r.id} className="clickable" onClick={() => onOpen(r.conversation_id)}><td className="nowrap">{fmtDateTime(r.created_at)}</td><td><button className="link" onClick={(e) => { e.stopPropagation(); onOpen(r.conversation_id) }}>{name}</button><br /><small className="muted">{showPhone(r.phone)}</small></td><td><span className={'pill ' + (r.direction === 'incoming' ? 'ok' : '')}>{r.direction === 'incoming' ? '↙ Recibido' : '↗ Enviado'}</span><br /><small className="muted">{r.direction === 'incoming' ? '' : r.author}</small></td><td className="wa-cell"><span title={r.body ?? ''}>{r.type !== 'text' && <b>{r.type_label}{r.body ? ': ' : ''}</b>}{r.body && <Rich text={r.body} />}</span></td><td>{r.status_label}{r.error && <small className="err"><br />{r.error}</small>}</td></tr> })}
        {d && !d.rows.length && <EmptyRow cols={5} text="No hay mensajes con esos filtros" />}</tbody></table></div>
      {d && <Pager page={d.page} pages={d.pages} total={t.total} pageSize={d.pageSize} onPage={setPage} />}
    </div>
  )
}
