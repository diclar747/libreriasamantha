import Fastify, { type FastifyInstance } from 'fastify'
import cors from '@fastify/cors'
import fastifyStatic from '@fastify/static'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { ZodError, z } from 'zod'
import { ROLES, authenticate, can, clientIp, hashPassword, isDefaultPassword, loginBlocked, loginFailed, loginOk, newToken, requirePerm, verifyPassword } from './auth.js'
import { HttpError, type Db } from './db/client.js'
import { catalogRoutes, imageRoutes } from './routes/catalog.js'
import { purchasingRoutes } from './routes/purchasing.js'
import { salesRoutes } from './routes/sales.js'
import { financeRoutes } from './routes/finance.js'
import { workOrderRoutes } from './routes/workorders.js'
import { accountingRoutes } from './accounting.js'
import { serviceRoutes } from './services.js'
import { invoicingRoutes } from './invoicing.js'
import { orderAdminRoutes, printRequestRoutes, shopRoutes, webhookRoutes } from './orders.js'
import { agentRoutes, runAgent } from './agent.js'
import { getSetting } from './services.js'
import { chatRoutes, testChat } from './chatbot.js'
import { whatsappRoutes, winsapWebhookRoutes } from './whatsapp.js'
import { aiCredentials, aiRoutes } from './ai.js'
import { profileRoutes } from './notifications.js'
import { campaignAdminRoutes, campaignPublicRoutes } from './campaigns.js'
import { treasuryRoutes } from './routes/treasury.js'
import { cashRoutes } from './routes/cash.js'
import { reportRoutes } from './reports/routes.js'
import { PUBLIC_URL } from './payments.js'
import { onlineAdminRoutes, onlineShopRoutes } from './online.js'
import { deliveryAdminRoutes } from './routes/delivery.js'
import { scanPublicRoutes, scanRoutes } from './scanning.js'
import { orderAdminRoutes2, orderRefundRoutes } from './orderadmin.js'
import { portalAdminRoutes, portalRoutes } from './portal.js'

// Las fotos del celular llegan en base64 dentro del JSON: el límite por defecto de Fastify (1 MB) las rechazaba.
const BODY_LIMIT = 16 * 1024 * 1024

export function buildApp(db: Db, opts: { https?: { key: Buffer; cert: Buffer } } = {}) {
  const logger = process.env.NODE_ENV !== 'test'
  const app = (opts.https ? Fastify({ logger, https: opts.https, bodyLimit: BODY_LIMIT }) : Fastify({ logger, bodyLimit: BODY_LIMIT })) as unknown as FastifyInstance
  // El navegador manda `content-type: application/json` también en DELETE y otras llamadas sin cuerpo; Fastify las rechazaba con
  // "Body cannot be empty..." y por eso no se podían borrar fotos ni productos. Un cuerpo vacío se toma como "sin datos".
  const jsonParse = app.getDefaultJsonParser('error', 'error')
  app.removeContentTypeParser('application/json')
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    if (typeof body !== 'string' || body.trim() === '') return done(null, undefined)
    jsonParse(req, body, done)
  })
  app.register(cors, { origin: true })
  // Cabeceras de seguridad. La cámara se permite solo a la propia app (escáner de códigos).
  app.addHook('onSend', async (req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff')
    reply.header('X-Frame-Options', 'SAMEORIGIN')
    reply.header('Referrer-Policy', 'strict-origin-when-cross-origin')
    reply.header('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()')
    if (req.headers['x-forwarded-proto'] === 'https' || opts.https) reply.header('Strict-Transport-Security', 'max-age=15552000')
    if (req.url.startsWith('/api/') && !reply.hasHeader('cache-control')) reply.header('Cache-Control', 'no-store')
  })

  // Un filtro vacío (?from=&to=) significa "sin filtro": se descarta antes de que llegue a las consultas.
  app.addHook('preValidation', async (req) => {
    const q = req.query as Record<string, unknown> | undefined
    if (q && typeof q === 'object') for (const k of Object.keys(q)) if (q[k] === '') delete q[k]
  })

  app.setErrorHandler((err: any, _req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message })
    if (err instanceof ZodError) return reply.code(400).send({ error: 'Datos inválidos', issues: err.issues })
    // Texto/fecha/número con formato inválido que llega desde un filtro o un enlace: es un error del pedido, no del servidor.
    if (['22P02', '22007', '22008', '22003', '22001'].includes(err.code)) return reply.code(400).send({ error: 'Datos inválidos' })
    // Choque de un valor único (código, código de barras, etc.): es un conflicto, no un error del servidor.
    if (err.code === '23505') return reply.code(409).send({ error: 'Ese dato ya está en uso por otro registro (por ejemplo el código o el código de barras). Revisá y probá de nuevo.' })
    if (err.code === '23514' || err.code === '23503') return reply.code(400).send({ error: 'Datos inválidos: ' + err.detail })
    app.log.error(err)
    if (process.env.DEBUG_ERRORS) console.error(err)
    return reply.code(err.statusCode ?? 500).send({ error: err.statusCode ? err.message : 'Error interno' })
  })

  // Identificador de la versión publicada: el hash del bundle principal que referencia el index.html que sirve este servidor.
  // La app compara su propio bundle con este valor (por una ruta sin caché) y así detecta una versión nueva aunque Cloudflare
  // retenga el service worker. Se calcula una vez al iniciar.
  const buildId = (() => {
    try { const html = readFileSync(fileURLToPath(new URL('../../web/dist/index.html', import.meta.url)), 'utf8'); return (html.match(/assets\/index-([A-Za-z0-9_-]+)\.js/) ?? [])[1] ?? 'dev' } catch { return 'dev' }
  })()

  app.register(async (api) => {
    api.get('/version', async (_req, reply) => { reply.header('Cache-Control', 'no-store'); return { build: buildId } })
    api.post('/login', async (req) => {
      const b = z.object({ username: z.string().max(80), password: z.string().max(200) }).parse(req.body)
      const ip = clientIp(req)
      loginBlocked(ip, b.username)
      const { rows } = await db.query('SELECT * FROM users WHERE username = $1 AND active', [b.username])
      if (!rows[0] || !verifyPassword(b.password, rows[0].password_hash)) { loginFailed(ip, b.username); throw new HttpError(401, 'Usuario o contraseña incorrectos') }
      loginOk(ip, b.username)
      const token = newToken()
      const mustChange = isDefaultPassword(b.password)
      await db.query('INSERT INTO sessions (token, user_id, must_change) VALUES ($1,$2,$3)', [token, rows[0].id, mustChange])
      const { id, username, name, role } = rows[0]
      return { token, user: { id, username, name, role, mustChange } }
    })

    // Rutas públicas (tienda, chat, webhooks): sin sesión de usuario.
    api.register(async (pub) => { shopRoutes(pub, db); onlineShopRoutes(pub, db); scanPublicRoutes(pub, db); portalRoutes(pub, db); imageRoutes(pub, db); chatRoutes(pub, db); agentRoutes(pub, db); printRequestRoutes(pub, db); campaignPublicRoutes(pub, db) }, { prefix: '/shop' })
    api.register(async (hooks) => { webhookRoutes(hooks, db); winsapWebhookRoutes(hooks, db) }, { prefix: '/webhooks' })

    api.register(async (priv) => {
      priv.addHook('onRequest', (req) => authenticate(db, req))
      priv.get('/me', async (req) => req.user)
      priv.post('/logout', async (req) => {
        await db.query('DELETE FROM sessions WHERE token = $1', [req.headers.authorization?.replace(/^Bearer /, '')])
        return { ok: true }
      })
      priv.get('/users', async (req) => {
        requirePerm(req, 'users.manage')
        return (await db.query('SELECT id, username, name, role, active FROM users ORDER BY name')).rows
      })
      priv.post('/users', async (req, reply) => {
        requirePerm(req, 'users.manage')
        const b = z.object({ username: z.string().min(3), name: z.string().min(1), role: z.enum(ROLES), password: z.string().min(8) }).parse(req.body)
        try {
          const { rows } = await db.query(
            'INSERT INTO users (username, name, role, password_hash) VALUES ($1,$2,$3,$4) RETURNING id, username, name, role',
            [b.username, b.name, b.role, hashPassword(b.password)])
          return reply.code(201).send(rows[0])
        } catch (e: any) {
          if (e.code === '23505') throw new HttpError(409, 'El usuario ya existe')
          throw e
        }
      })
      priv.get('/permissions', async (req) => ({ role: req.user!.role, costs: can(req.user!.role, 'costs.view') }))
      catalogRoutes(priv, db)
      purchasingRoutes(priv, db)
      salesRoutes(priv, db)
      financeRoutes(priv, db)
      workOrderRoutes(priv, db)
      accountingRoutes(priv, db)
      serviceRoutes(priv, db)
      invoicingRoutes(priv, db)
      orderAdminRoutes(priv, db)
      onlineAdminRoutes(priv, db)
      deliveryAdminRoutes(priv, db)
      orderAdminRoutes2(priv, db)
      orderRefundRoutes(priv, db)
      portalAdminRoutes(priv, db)
      scanRoutes(priv, db)
      // La prueba del área de prompts usa el mismo agente que la tienda (sin carrito ni sesión de cliente).
      aiRoutes(priv, db, async (m, u) => {
        if ((await getSetting(db, 'ai')).enabled && (await aiCredentials(db, 'niro'))) {
          const out = await runAgent(db, { sid: `admin-test-${u}-prueba`, message: m, cart: [], account: null })
          if (out.source === 'agent') return { reply: out.reply + (out.blocks.length ? `\n\n[Además muestra: ${[...new Set(out.blocks.map((b) => ({ products: 'tarjetas de productos', cart: 'el carrito', checkout: 'el resumen del pedido', order: 'el estado del pedido', orders: 'la lista de pedidos', links: 'botones' } as Record<string, string>)[b.type]))].join(', ')}]` : ''), source: 'ai' as const }
        }
        return testChat(db, m, u)
      })
      profileRoutes(priv, db)
      campaignAdminRoutes(priv, db)
      treasuryRoutes(priv, db)
      cashRoutes(priv, db)
      reportRoutes(priv, db)
      whatsappRoutes(priv, db)
    })
  }, { prefix: '/api' })

  // SEO: mapa del sitio y robots para que los buscadores encuentren las páginas de producto.
  app.get('/sitemap.xml', async (_req, reply) => {
    const { rows } = await db.query('SELECT id, name FROM products WHERE active AND online_visible ORDER BY id')
    const base = PUBLIC_URL()
    const urls = [`${base}/tienda`, ...rows.map((p) => `${base}/tienda/producto/${p.id}`)]
    reply.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((u) => `<url><loc>${u}</loc></url>`).join('')}</urlset>`)
  })
  app.get('/robots.txt', async (_req, reply) => {
    reply.type('text/plain').send(`User-agent: *
Allow: /tienda
Disallow: /api
Disallow: /pos
Disallow: /admin
Sitemap: ${PUBLIC_URL()}/sitemap.xml
`)
  })

  const webDist = fileURLToPath(new URL('../../web/dist', import.meta.url))
  if (existsSync(webDist)) {
    // Caché: lo versionado (assets con hash) para siempre; el service worker, el manifiesto y las páginas se revalidan siempre,
    // así una app instalada o un teléfono nunca se queda con el ícono o los archivos viejos.
    app.register(fastifyStatic, {
      root: webDist,
      setHeaders: (res, filePath) => {
        const p = filePath.replace(/\\/g, '/')
        if (p.includes('/assets/')) res.header('Cache-Control', 'public, max-age=31536000, immutable')
        else if (/\/(sw\.js|offline\.html|index\.html)$|\.webmanifest$/.test(p)) res.header('Cache-Control', 'no-cache')
        else if (/\/(icons|brand|splash|screenshots|images)\//.test(p)) res.header('Cache-Control', 'public, max-age=86400')
      },
    })
    app.setNotFoundHandler((req, reply) =>
      req.url.startsWith('/api') ? reply.code(404).send({ error: 'No encontrado' }) : reply.sendFile('index.html'))
  }
  return app
}
