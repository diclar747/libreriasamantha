// PDF del comprobante (KUDE). OñeTema solo entrega el KUDE en HTML, así que lo dibujamos con el
// Chromium del sistema (headless) y devolvemos un PDF A4 vectorial (texto seleccionable, QR nítido).
// El navegador se abre la primera vez que se pide un PDF y se cierra solo tras un rato sin uso.
import type { Browser } from 'puppeteer-core'

const CHROME = process.env.CHROMIUM_PATH || '/usr/bin/chromium'
const IDLE_MS = 90_000
let browser: Promise<Browser> | null = null
let idle: NodeJS.Timeout | null = null
let active = 0

async function getBrowser(): Promise<Browser> {
  if (!browser) {
    const { launch } = await import('puppeteer-core')
    browser = launch({
      executablePath: CHROME, headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--font-render-hinting=none'],
    }).catch((e) => { browser = null; throw new Error(`No se pudo abrir el generador de PDF: ${e.message}`) })
    browser.then((b) => b.on('disconnected', () => { browser = null })).catch(() => {})
  }
  return browser
}
function scheduleClose() {
  if (idle) clearTimeout(idle)
  idle = setTimeout(() => { if (!active && browser) { const b = browser; browser = null; b.then((x) => x.close()).catch(() => {}) } }, IDLE_MS)
}

// Cloudflare (delante de OñeTema) ofusca los correos y los descifra con un script. El PDF se dibuja sin JavaScript,
// así que los desciframos acá: el primer byte del hex es la clave XOR del resto.
export function decodeCfEmails(html: string): string {
  const decode = (hex: string) => {
    const key = parseInt(hex.slice(0, 2), 16)
    let out = ''
    for (let i = 2; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key)
    return out
  }
  return html
    .replace(/<a[^>]*class="__cf_email__"[^>]*data-cfemail="([0-9a-f]+)"[^>]*>[\s\S]*?<\/a>/gi, (_, h) => decode(h))
    .replace(/<span[^>]*class="__cf_email__"[^>]*data-cfemail="([0-9a-f]+)"[^>]*>[\s\S]*?<\/span>/gi, (_, h) => decode(h))
    .replace(/<script[^>]*email-decode[^>]*><\/script>/gi, '')
}

export async function kudeToPdf(html: string): Promise<Buffer> {
  active++
  try {
    const b = await getBrowser()
    const page = await b.newPage()
    try {
      await page.setJavaScriptEnabled(false)
      page.setDefaultTimeout(20_000)
      // waitUntil 'load': espera el logo (las rutas relativas bajan de OñeTema gracias al <base> de fetchKude).
      await page.setContent(decodeCfEmails(html), { waitUntil: 'load', timeout: 20_000 })
      await page.emulateMediaType('print') // oculta el botón "Imprimir" del KUDE (.no-print)
      const pdf = await page.pdf({ format: 'A4', printBackground: true, preferCSSPageSize: true, margin: { top: '0', right: '0', bottom: '0', left: '0' } })
      return Buffer.from(pdf)
    } finally { await page.close().catch(() => {}) }
  } finally { active--; scheduleClose() }
}
