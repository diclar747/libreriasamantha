// Detalle de venta en panel a la derecha (no ventana centrada): posición, contenido, cierre, ventanas encima e impresión.
// Uso: node sales-panel-e2e.mjs   (SHOTS=<dir> para guardar capturas)
import { chromium } from './pw/node_modules/playwright/index.mjs'
import { login, call, ok, summary } from './t-lib.mjs'
const S = process.env.SHOTS ? process.env.SHOTS + '/' : null
const tk = await login('admin', 'admin1234')
const me = (await call('GET', '/me/profile', { token: tk })).json
const b = await chromium.launch({ executablePath: '/root/.cache/ms-playwright/chromium-1187/chrome-linux/chrome', args: ['--no-sandbox'] })
const gsNum = (t) => Number(String(t).replace(/\D/g, ''))
for (const [w, h, mob, label] of [[1447, 748, false, 'PC'], [1180, 820, true, 'iPad'], [390, 844, true, 'Celular']]) {
  const ctx = await b.newContext({ viewport: { width: w, height: h }, isMobile: mob && w < 500, hasTouch: mob, serviceWorkers: 'block' })
  await ctx.addInitScript(([t, u]) => { localStorage.setItem('samantha.token', t); localStorage.setItem('samantha.user', u) }, [tk, JSON.stringify(me)])
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message))
  await p.goto('http://127.0.0.1:5199/sales', { waitUntil: 'networkidle' }); await p.waitForTimeout(800)
  const row = p.locator('tbody tr.clickable').first()
  const num = (await row.locator('td').first().innerText()).trim()
  const listTotal = gsNum(await row.locator('td.num').innerText())
  await row.click(); await p.locator('.modal.panel-right .sd').waitFor({ timeout: 10000 }); await p.waitForTimeout(450)
  const g = await p.evaluate(() => {
    const m = document.querySelector('.modal.panel-right').getBoundingClientRect(), body = document.querySelector('.modal.panel-right .modal-body')
    const foot = [...document.querySelectorAll('.modal.panel-right .modal-foot button')].map((x) => x.getBoundingClientRect())
    return { left: Math.round(m.left), right: Math.round(m.right), top: Math.round(m.top), bottom: Math.round(m.bottom), w: Math.round(m.width), vw: innerWidth, vh: innerHeight,
      centered: !!document.querySelector('.modal:not(.panel-right)'), hOverflow: body.scrollWidth > body.clientWidth + 1,
      footIn: foot.every((r) => r.left >= m.left - 1 && r.right <= m.right + 1 && r.bottom <= m.bottom + 1), title: document.querySelector('.modal.panel-right .modal-head h2').textContent,
      pill: document.querySelector('.modal.panel-right .modal-head .pill')?.textContent, total: document.querySelector('.sd-total')?.textContent,
      items: document.querySelectorAll('.sd-items li').length, info: [...document.querySelectorAll('.sd-info dt')].map((d) => d.textContent).join(','),
      openRow: document.querySelector('tr.row-open td')?.textContent }
  })
  ok(`${label}: el detalle se abre como panel pegado a la derecha y de alto completo`, g.right === g.vw && g.top === 0 && g.bottom === g.vh && !g.centered, JSON.stringify(g))
  if (w >= 1000) ok(`${label}: el panel ocupa el costado y deja ver la lista (ancho ${g.w}px)`, g.w <= 560 && g.left > g.vw / 2)
  else ok(`${label}: en el celular el panel ocupa toda la pantalla`, g.left === 0 && g.w === g.vw)
  ok(`${label}: título, estado y total correctos`, g.title === 'Venta ' + num && !!g.pill && gsNum(g.total) === listTotal, JSON.stringify([g.title, g.pill, g.total, listTotal]))
  ok(`${label}: muestra fecha, vendedor, cliente y productos`, g.info === 'Fecha,Vendedor,Cliente' && g.items > 0, g.info)
  ok(`${label}: nada se sale del panel (sin scroll de costado, botones adentro)`, !g.hOverflow && g.footIn)
  if (w >= 1000) ok(`${label}: la venta abierta queda marcada en la lista`, (g.openRow ?? '').includes(num))
  if (S) await p.screenshot({ path: S + `panel-${label}.png` })

  // Ventanas que se abren encima del panel (Devolución) y vuelven al panel
  await p.locator('.modal.panel-right .modal-foot button', { hasText: 'Devolución' }).click(); await p.waitForTimeout(300)
  const over = await p.evaluate(() => { const d = [...document.querySelectorAll('.modal')].find((m) => m.getAttribute('aria-label') === 'Devolución de mercadería'); if (!d) return null; const r = d.getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width / 2, r.top + 30); return d.contains(e) })
  ok(`${label}: «Devolución» se abre encima del panel`, over === true, String(over))
  await p.locator('.modal[aria-label="Devolución de mercadería"] .modal-foot button', { hasText: 'Cancelar' }).click(); await p.waitForTimeout(250)
  ok(`${label}: al cancelar vuelve al panel de la venta`, await p.locator('.modal[aria-label="Devolución de mercadería"]').count() === 0 && await p.locator('.modal.panel-right').count() === 1)

  // Imprimir: solo el comprobante, sin la lista ni los botones
  await p.emulateMedia({ media: 'print' })
  const pr = await p.evaluate(() => ({ list: getComputedStyle(document.querySelector('.main > .card')).display, panel: getComputedStyle(document.querySelector('.modal.panel-right')).display, foot: getComputedStyle(document.querySelector('.modal.panel-right .modal-foot')).display, side: getComputedStyle(document.querySelector('.modal-backdrop.panel-right')).display }))
  ok(`${label}: al imprimir sale solo el comprobante`, pr.list === 'none' && pr.panel !== 'none' && pr.side !== 'none' && pr.foot === 'none', JSON.stringify(pr))
  await p.emulateMedia({ media: 'screen' })

  // Cerrar: con la ×, con Esc y tocando afuera
  await p.locator('.modal.panel-right .icon-x').click(); await p.waitForTimeout(250)
  ok(`${label}: la × cierra el panel`, await p.locator('.modal.panel-right').count() === 0)
  await row.click(); await p.locator('.modal.panel-right .sd').waitFor()
  if (!mob) { await p.keyboard.press('Escape'); await p.waitForTimeout(250); ok(`${label}: Esc cierra el panel`, await p.locator('.modal.panel-right').count() === 0); await row.click(); await p.locator('.modal.panel-right .sd').waitFor() }
  if (w >= 1000) {
    await p.mouse.click(60, h / 2); await p.waitForTimeout(250)
    ok(`${label}: tocar afuera (sobre la lista) cierra el panel`, await p.locator('.modal.panel-right').count() === 0)
    // abrir otra venta después de cerrar
    const row2 = p.locator('tbody tr.clickable').nth(1); const num2 = (await row2.locator('td').first().innerText()).trim()
    await row2.click(); await p.locator('.modal.panel-right .sd').waitFor()
    ok(`${label}: se puede abrir otra venta`, (await p.locator('.modal.panel-right .modal-head h2').innerText()) === 'Venta ' + num2)
  }
  // Una venta con factura muestra la sección de facturación con sus botones
  const withInv = (await call('GET', '/sales?limit=300', { token: tk })).json.find((x) => x.status === 'completed')
  if (withInv) {
    await p.goto('http://127.0.0.1:5199/sales?open=' + withInv.id, { waitUntil: 'networkidle' }); await p.locator('.modal.panel-right .sd').waitFor(); await p.waitForTimeout(300)
    const inv = await p.locator('.sd-inv').count()
    const det = (await call('GET', '/sales/' + withInv.id, { token: tk })).json
    ok(`${label}: la sección de facturación aparece cuando la venta tiene factura`, inv === (det.invoices?.length ?? 0), `${inv} vs ${det.invoices?.length}`)
  }
  ok(`${label}: sin errores`, errs.length === 0, errs.join('|'))
  await ctx.close()
}
await b.close()
process.exit(summary() ? 1 : 0)
