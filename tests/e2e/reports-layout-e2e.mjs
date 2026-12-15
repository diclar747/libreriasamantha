// Reportes ordenados: selector de reporte arriba (sin menú lateral), filtros en grilla, columnas en ventana flotante
// que no se corta, resumen en castellano, y fechas/montos sin partirse. Recorre todos los reportes en PC, iPad y celular.
// Uso: node reports-layout-e2e.mjs   (SHOTS=<dir> para guardar capturas)
import { chromium } from './pw/node_modules/playwright/index.mjs'
import { login, call, ok, summary } from './t-lib.mjs'
const S = process.env.SHOTS ? process.env.SHOTS + '/' : null
const tk = await login('admin', 'admin1234')
const me = (await call('GET', '/me/profile', { token: tk })).json
const catalog = (await call('GET', '/reports/catalog', { token: tk })).json
const b = await chromium.launch({ executablePath: '/root/.cache/ms-playwright/chromium-1187/chrome-linux/chrome', args: ['--no-sandbox'] })
for (const [w, h, mob, label] of [[1473, 724, false, 'PC'], [1180, 820, true, 'iPad'], [390, 844, true, 'Celular']]) {
  const ctx = await b.newContext({ viewport: { width: w, height: h }, isMobile: mob && w < 500, hasTouch: mob, serviceWorkers: 'block' })
  await ctx.addInitScript(([t, u]) => { localStorage.setItem('samantha.token', t); localStorage.setItem('samantha.user', u) }, [tk, JSON.stringify(me)])
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message))
  await p.goto('http://127.0.0.1:5199/reports/sales?range=year&view=detail', { waitUntil: 'networkidle' }); await p.waitForTimeout(800)
  ok(`${label}: no hay menú lateral de reportes`, await p.locator('.report-nav').count() === 0)
  const opts = await p.locator('.report-pick select option').count()
  ok(`${label}: el selector tiene los ${catalog.length} reportes`, opts === catalog.length, `${opts}`)
  const gap = await p.evaluate(() => { const a = document.querySelector('.report-pick').getBoundingClientRect(), s = document.querySelector('.report-pick select').getBoundingClientRect(); return Math.round(a.bottom - s.bottom) })
  ok(`${label}: el selector no deja espacio vacío debajo`, gap <= 2, `${gap}px`)
  ok(`${label}: los reportes van agrupados`, await p.locator('.report-pick select optgroup').count() >= 4)

  // Columnas: ventana flotante, entera dentro de la pantalla y por encima de la tabla
  await p.getByRole('button', { name: /^Columnas/ }).click(); await p.waitForTimeout(700)
  const menu = await p.evaluate(() => {
    const m = document.querySelector('.report-cols-menu'); if (!m) return null
    const r = m.getBoundingClientRect(); const cx = r.left + r.width / 2
    const hit = (y) => { const e = document.elementFromPoint(cx, y); return !!e && m.contains(e) }
    let clipped = false; for (let el = m.parentElement; el; el = el.parentElement) { const cs = getComputedStyle(el); if (cs.overflow !== 'visible' || cs.overflowX !== 'visible' || cs.overflowY !== 'visible') { const b = el.getBoundingClientRect(); if (el !== document.body && el !== document.documentElement && (r.bottom > b.bottom + 1 || r.top < b.top - 1)) clipped = true } }
    return { inside: r.left >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 && r.top >= 0, onTop: hit(r.top + 20) && hit(r.bottom - 20), clipped, n: m.querySelectorAll('input[type=checkbox]').length, h: Math.round(r.height) }
  })
  ok(`${label}: Columnas se abre como ventana flotante entera y visible`, menu && menu.inside && menu.onTop && !menu.clipped && menu.n > 5, JSON.stringify(menu))
  const before = await p.locator('.report-table thead th').count()
  await p.locator('.report-cols-menu label').nth(1).click(); await p.waitForTimeout(200)
  ok(`${label}: quitar una columna la saca de la tabla`, await p.locator('.report-table thead th').count() === before - 1)
  ok(`${label}: el botón muestra cuántas columnas se ven`, /\d+\/\d+/.test(await p.getByRole('button', { name: /^Columnas/ }).innerText()))
  await p.getByRole('button', { name: 'Listo' }).click(); await p.waitForTimeout(150)
  ok(`${label}: «Listo» cierra la ventana`, await p.locator('.report-cols-menu').count() === 0)
  await p.getByRole('button', { name: /^Columnas/ }).click(); await p.locator('.report-cols-menu').waitFor()
  await p.locator('.report-cols-menu').getByRole('button', { name: 'Mostrar todas' }).click(); await p.waitForTimeout(150)
  ok(`${label}: «Mostrar todas» vuelve a poner todas`, await p.locator('.report-table thead th').count() === before)
  await p.keyboard.press('Escape'); await p.waitForTimeout(150)
  ok(`${label}: Esc cierra la ventana`, await p.locator('.report-cols-menu').count() === 0)
  await p.getByRole('button', { name: /^Columnas/ }).click(); await p.locator('.report-cols-menu').waitFor()
  await p.locator('.report-table-head h2').dispatchEvent(mob ? 'touchstart' : 'mousedown'); await p.waitForTimeout(150)
  ok(`${label}: tocar afuera cierra la ventana`, await p.locator('.report-cols-menu').count() === 0)

  // Ventas resumen: columnas predeterminadas; lo que se agrega queda guardado al cambiar de página y al volver a entrar
  await p.goto('http://127.0.0.1:5199/reports/sales?range=year', { waitUntil: 'networkidle' }); await p.waitForTimeout(800)
  await p.evaluate(() => localStorage.removeItem('samantha.report.cols')); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(800)
  const heads = () => p.locator('.report-table thead th').allInnerTexts().then((a) => a.map((x) => x.trim().toUpperCase()).join(','))
  const DEF = 'COMPROBANTE,FECHA,CLIENTE,UNID.,COSTO,MARGEN %,COBRADO,COBRO,ESTADO'
  ok(`${label}: Ventas abre con las columnas predeterminadas`, await heads() === DEF, await heads())
  await p.getByRole('button', { name: /^Columnas/ }).click(); await p.locator('.report-cols-menu').waitFor()
  await p.locator('.report-cols-menu label', { hasText: 'Vendedor' }).click(); await p.getByRole('button', { name: 'Listo' }).click(); await p.waitForTimeout(200)
  ok(`${label}: agregar Vendedor la pone en su lugar`, await heads() === 'COMPROBANTE,FECHA,CLIENTE,VENDEDOR,UNID.,COSTO,MARGEN %,COBRADO,COBRO,ESTADO', await heads())
  const next = p.locator('.pager button[aria-label="Siguiente"]:not([disabled])')
  const paged = await next.count() > 0; if (paged) { await next.scrollIntoViewIfNeeded(); await next.click({ force: true }); await p.waitForFunction(() => /^2 \//.test(document.querySelector('.pager > span:not(.muted):not(.spacer)')?.textContent ?? ''), null, { timeout: 8000 }); await p.waitForTimeout(300) }
  ok(`${label}: al cambiar de página se mantienen las columnas`, paged && (await heads()).includes('VENDEDOR'))
  await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(900)
  ok(`${label}: al volver a entrar se recuerdan las columnas`, (await heads()).includes('VENDEDOR'))
  await p.getByRole('button', { name: /^Columnas/ }).click(); await p.locator('.report-cols-menu').waitFor()
  await p.locator('.report-cols-menu').getByRole('button', { name: 'Predeterminadas' }).click(); await p.keyboard.press('Escape'); await p.waitForTimeout(200)
  ok(`${label}: «Predeterminadas» vuelve a las columnas de siempre`, await heads() === DEF, await heads())
  await p.goto('http://127.0.0.1:5199/reports/sales?range=year&view=detail', { waitUntil: 'networkidle' }); await p.waitForTimeout(800)

  // Fechas arriba: Período, Desde y Hasta en la fila del selector, siempre visibles
  await p.goto('http://127.0.0.1:5199/reports/sales?range=today', { waitUntil: 'networkidle' }); await p.waitForTimeout(900)
  const dates = await p.evaluate(() => {
    const top = document.querySelector('.report-filters-top'); const box = top?.querySelector('.report-dates')
    const lab = [...(box?.querySelectorAll('label') ?? [])].map((l) => l.firstChild?.textContent?.trim())
    const ins = [...(box?.querySelectorAll('input[type=date]') ?? [])].map((i) => i.value)
    const pick = top.querySelector('.report-pick select').getBoundingClientRect(), from = box?.querySelector('input')?.getBoundingClientRect()
    const inGrid = [...document.querySelectorAll('.report-toolbar > label')].some((l) => /Período|Desde|Hasta/.test(l.textContent))
    return { lab, ins, sameRow: from ? Math.abs((from.top + from.height / 2) - (pick.top + pick.height / 2)) < 8 : false, inGrid }
  })
  const today = await p.evaluate(() => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10))
  ok(`${label}: Período, Desde y Hasta están arriba (no en la grilla)`, dates.lab.join(',') === 'Período,Desde,Hasta' && !dates.inGrid, JSON.stringify(dates))
  if (w >= 1000) ok(`${label}: las fechas quedan en la misma fila que el selector`, dates.sameRow, JSON.stringify(dates))
  const spill = await p.evaluate(() => { const el = document.querySelector('.report-filters'), c = el.getBoundingClientRect(), edge = c.right - parseFloat(getComputedStyle(el).paddingRight) + 1; return [...document.querySelectorAll('.report-filters-top input, .report-filters-top select, .report-filters-top button')].filter((e) => e.getBoundingClientRect().right > edge).map((e) => e.outerHTML.slice(0, 40)) })
  ok(`${label}: nada se sale de la tarjeta de filtros`, spill.length === 0, spill.join(' | '))
  ok(`${label}: con «Hoy» Desde y Hasta muestran la fecha de hoy`, dates.ins[0] === today && dates.ins[1] === today, JSON.stringify(dates.ins))
  await p.locator('.report-dates input[type=date]').first().fill('2026-12-01'); await p.waitForTimeout(1200)
  const after = await p.evaluate(() => ({ per: document.querySelector('.report-dates select').value, url: location.search, sub: document.querySelector('.head .muted')?.textContent }))
  ok(`${label}: al poner una fecha Desde pasa a «Personalizado» y filtra`, after.per === 'custom' && after.url.includes('from=2026-12-01') && after.url.includes('to=' + today) && after.sub.includes('Del 2026-12-01 al ' + today), JSON.stringify(after))
  await p.locator('.report-dates input[type=date]').nth(1).fill('2026-12-10'); await p.waitForTimeout(1200)
  ok(`${label}: Hasta también filtra`, (await p.locator('.head .muted').innerText()).includes('Del 2026-12-01 al 2026-12-10'))
  await p.locator('.report-dates select').selectOption('month'); await p.waitForTimeout(1200)
  const m = await p.locator('.report-dates input[type=date]').evaluateAll((a) => a.map((i) => i.value))
  ok(`${label}: al volver a «Este mes» las fechas se actualizan solas`, m[0] === today.slice(0, 8) + '01' && m[1] === today, JSON.stringify(m))
  await p.locator('.report-pick select').selectOption('balance-sheet'); await p.waitForTimeout(1200)
  ok(`${label}: Balance general muestra «A la fecha» arriba`, (await p.locator('.report-dates label').allInnerTexts()).map((x) => x.trim()).join(',') === 'A la fecha')
  if (S) { await p.goto('http://127.0.0.1:5199/reports/sales?range=today', { waitUntil: 'networkidle' }); await p.waitForTimeout(900); await p.screenshot({ path: S + `fechas-${label}.png` }) }
  await p.goto('http://127.0.0.1:5199/reports/sales?range=year&view=detail', { waitUntil: 'networkidle' }); await p.waitForTimeout(800)

  // Fechas y montos en una sola línea
  const wrap = await p.evaluate(() => [...document.querySelectorAll('.report-table td.t-datetime, .report-table td.money')].slice(0, 40).filter((td) => { if (!td.textContent.trim()) return false; const r = document.createRange(); r.selectNodeContents(td); return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size > 1 }).map((td) => td.textContent))
  ok(`${label}: fechas y montos no se parten en varias líneas`, wrap.length === 0, wrap.slice(0, 3).join(' | '))
  if (S) await p.screenshot({ path: S + `rep-${label}.png`, fullPage: false })

  // Recorrer todos los reportes desde el selector
  const bad = []
  for (const d of catalog) {
    await p.locator('.report-pick select').selectOption(d.id)
    await p.waitForFunction((t) => document.querySelector('.report-table-head h2') && !document.querySelector('.card[style*="opacity: 0.6"]'), d.title, { timeout: 15000 }).catch(() => bad.push(d.id + ':timeout'))
    await p.waitForTimeout(250)
    const st = await p.evaluate(() => ({ url: location.pathname, hscroll: document.documentElement.scrollWidth > innerWidth + 1, meta: [...document.querySelectorAll('.report-meta-item span')].map((s) => s.textContent) }))
    if (!st.url.endsWith('/' + d.id)) bad.push(d.id + ':url')
    if (st.hscroll) bad.push(d.id + ':scroll-costado')
    if (st.meta.some((m) => /[a-z][A-Z]|^[a-z]+ [a-z]+ pct/.test(m))) bad.push(d.id + ':meta-ingles')
  }
  ok(`${label}: los ${catalog.length} reportes abren desde el selector, sin scroll de costado`, bad.length === 0, bad.join(' '))
  await p.locator('.report-pick select').selectOption('income-statement'); await p.waitForTimeout(1200)
  const metas = await p.locator('.report-meta-item span').allInnerTexts()
  ok(`${label}: el resumen de Estado de resultados está en castellano`, metas.length === 0 || metas.includes('Margen bruto') || metas.includes('Resultado'), metas.join(','))
  if (S) { await p.locator('.report-pick select').selectOption('online'); await p.waitForTimeout(1200); await p.screenshot({ path: S + `rep-${label}-online.png` }) }
  ok(`${label}: sin errores`, errs.length === 0, errs.join('|'))
  await ctx.close()
}
await b.close()
process.exit(summary() ? 1 : 0)
