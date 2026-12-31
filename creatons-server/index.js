import express from 'express'
import multer from 'multer'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { gzip } from 'node:zlib'
import { existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { promisify } from 'node:util'
import { openStore } from './store.js'
import { initialize } from './seed.js'
import { check, now, token } from './utils.js'
import { loadUniversalEnv } from './env.js'
import { authRoutes, session, superUser } from './auth.js'
import { context, resolveLink, state } from './state.js'
import { action, maintenance, references } from './actions.js'

const dist = fileURLToPath(new URL('../dist', import.meta.url))
const maxUpload = 10 * 1024 * 1024
const uploads = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: maxUpload, files: 1, parts: 3 },
})
function validateUpload(file) {
  check(file && file.size, 'Choose a document first.')
  const magic = { 'image/png': '89504e470d0a1a0a', 'image/jpeg': 'ffd8ff', 'application/pdf': '255044462d' }[
    file.mimetype
  ]
  check(
    magic && file.buffer.subarray(0, 8).toString('hex').startsWith(magic),
    'Upload a PDF, JPG or PNG file up to 10 MB.',
  )
}
function limits() {
  const buckets = new Map()
  return (req, res, next) => {
    const strict = ['/login', '/reset'].includes(req.path)
    if (!strict && req.path !== '/upload') return next()
    const stamp = Date.now()
    for (const [key, b] of buckets) if (b.end <= stamp) buckets.delete(key)
    const key = req.ip + req.path
    if (!buckets.has(key)) buckets.set(key, { count: 0, end: stamp + 60000 })
    check(
      ++buckets.get(key).count <= (strict ? 15 : 60),
      'Too many attempts. Please try again in one minute.',
      429,
    )
    next()
  }
}

// Vite asset names contain content hashes. Keep one compressed copy per
// current bundle and fall through to express.static for the other formats.
const compress = promisify(gzip)
function compressedAssets() {
  const cache = new Map()
  return async (req, res, next) => {
    const name = req.params.file
    if (!/^[a-zA-Z0-9_.-]+-[a-zA-Z0-9_-]{8,}\.(js|css)$/.test(name)) return next()
    res.vary('Accept-Encoding')
    if (!req.acceptsEncodings('gzip')) return next()
    const path = resolve(dist, 'assets', name)
    const metadata = await stat(path).catch(() => null)
    if (!metadata?.isFile() || metadata.size > 10 * 1024 * 1024) return next()
    let cached = cache.get(name)
    if (!cached || cached.mtime !== metadata.mtimeMs) {
      if (cache.size >= 16) cache.delete(cache.keys().next().value)
      cached = { mtime: metadata.mtimeMs, body: readFile(path).then((bytes) => compress(bytes)) }
      cache.set(name, cached)
    }
    const body = await cached.body
    res
      .set({ 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Encoding': 'gzip' })
      .type(name.endsWith('.js') ? 'js' : 'css')
      .send(body)
  }
}
export function createApp(env) {
  const activeEnv = env || loadUniversalEnv({ ...process.env })
  check(
    !activeEnv.CREATONS_MODE || ['production', 'demo'].includes(activeEnv.CREATONS_MODE),
    'Set CREATONS_MODE to production or demo.',
  )
  const demo = activeEnv.CREATONS_MODE
    ? activeEnv.CREATONS_MODE === 'demo'
    : activeEnv.NODE_ENV !== 'production'
  const store = openStore(activeEnv.CREATONS_DB || './data/' + (demo ? 'demo' : 'live') + '.sqlite')
  try {
    initialize(store, demo, activeEnv)
  } catch (error) {
    store.db.close()
    throw error
  }
  const app = express()
  app.locals.store = store
  app.set('trust proxy', 1)
  app.disable('x-powered-by')
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy':
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' data:; object-src 'none'; frame-ancestors 'self'; base-uri 'none'",
    })
    next()
  })
  app.use(
    '/api',
    limits(),
    (req, res, next) => {
      res.set('Cache-Control', 'no-store')
      if (req.method === 'POST') {
        const originHeader = req.headers.origin
        const allowVercelCross =
          activeEnv.CREATONS_ALLOW_VERCEL === '1' &&
          originHeader &&
          URL.canParse(originHeader) &&
          new URL(originHeader).protocol === 'https:' &&
          new URL(originHeader).host.toLowerCase().endsWith('.vercel.app')
        check(
          allowVercelCross || !['cross-site', 'same-site'].includes(req.headers['sec-fetch-site']),
          'The request must originate from this portal.',
          403,
        )
        if (originHeader) {
          check(URL.canParse(req.headers.origin), 'Invalid request origin.', 403)
          const origin = new URL(req.headers.origin)
          const originHost = origin.host.toLowerCase()
          const hostHeader = String(req.headers.host || '').toLowerCase()
          const forwardedHosts = String(req.headers['x-forwarded-host'] || '')
            .split(',')
            .map((h) => h.trim().toLowerCase())
            .filter(Boolean)
          const allowedHosts = String(activeEnv.CREATONS_ALLOWED_HOSTS || '')
            .split(',')
            .map((h) => h.trim().toLowerCase())
            .filter(Boolean)
          check(
            originHost === hostHeader ||
              (origin.protocol === 'https:' && forwardedHosts.includes(originHost)) ||
              (origin.protocol === 'https:' && origin.host === activeEnv.CODEX_PREVIEW_HOST) ||
              (origin.protocol === 'https:' && allowedHosts.includes(originHost)) ||
              (origin.protocol === 'https:' &&
                activeEnv.CREATONS_ALLOW_VERCEL === '1' &&
                originHost.endsWith('.vercel.app')),
            'Invalid request origin.',
            403,
          )
        }
        if (req.path !== '/upload') check(req.is('application/json'), 'Expected a JSON request.', 415)
      }
      next()
    },
    express.json({ limit: '1mb' }),
  )
  app.use('/api', (req, res, next) => {
    if (req.method === 'POST' && req.path !== '/upload')
      check(req.body && typeof req.body === 'object' && !Array.isArray(req.body), 'Expected an object.')
    next()
  })
  app.get('/api/meta', (req, res) => res.json({ demo }))
  authRoutes(app, store, demo, activeEnv)
  let lastCheck = 0
  app.use('/api', (req, res, next) => {
    if (Date.now() - lastCheck > 60000) {
      store.transaction(() => maintenance(store))
      lastCheck = Date.now()
    }
    const raw = req.query.token
    let link, user
    if (raw !== undefined) {
      check(typeof raw === 'string' && raw.length > 20, 'Invalid link.', 410)
      link = resolveLink(store, raw)
      if (req.path === '/state' && ['Generated', 'Sent'].includes(link.status)) {
        link = store.links.put({ ...link, status: 'Opened', openedAt: now() })
      }
    } else user = session(store, req, res, demo, activeEnv)
    req.ctx = context(store, req, demo, user, link)
    next()
  })
  app.get('/api/state', (req, res, next) => {
    const payload = state(req.ctx)
    if (!superUser(req.ctx.user) || !req.acceptsEncodings('gzip')) return res.json(payload)
    gzip(JSON.stringify(payload), { level: 4 }, (error, bytes) => {
      if (error) return next(error)
      res.vary('Accept-Encoding').set('Content-Encoding', 'gzip').type('json').send(bytes)
    })
  })
  app.post('/api/action', (req, res) => res.json(store.transaction(() => action(req.ctx, req.body))))
  app.post('/api/upload', uploads.single('file'), (req, res) => {
    const file = req.file
    const { link, user } = req.ctx
    if (link) {
      const current = resolveLink(store, req.query.token)
      const invoice = store.payments.get(current.paymentId)
      check(
        ['Unpaid', 'Rejected', 'Proof requested'].includes(invoice?.status),
        'This invoice does not accept more uploads.',
        403,
      )
    } else
      check(
        superUser(user) ||
          Object.values(user.permissions || {}).some(
            (actions) =>
              actions.includes('edit') ||
              actions.includes('create') ||
              actions.includes('settle') ||
              actions.includes('refund'),
          ),
        'Upload access is restricted.',
        403,
      )
    validateUpload(file)
    const id = token(),
      base = file.originalname.replace(/[\x00-\x1f/\\]/g, '').slice(0, 180)
    const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'application/pdf': 'pdf' }[file.mimetype]
    const name =
      base.toLowerCase().endsWith('.' + extension) ||
      (extension === 'jpg' && base.toLowerCase().endsWith('.jpeg'))
        ? base
        : base + '.' + extension
    store
      .query('INSERT INTO files VALUES (?,?,?,?,?,?)')
      .run(id, req.ctx.user.id, name, file.mimetype, file.buffer, now())
    res.json({ id, name, url: '/api/file/' + id })
  })
  app.get('/api/file/:id', (req, res) => {
    const { id } = req.params
    const row = store.query('SELECT owner,mime,name FROM files WHERE id=?').get(id)
    check(
      row && (superUser(req.ctx.user) || row.owner === req.ctx.user.id || references(state(req.ctx), id)),
      'File not found.',
      404,
    )
    const { bytes } = store.query('SELECT bytes FROM files WHERE id=?').get(id)
    res.set('Content-Disposition', "inline; filename*=UTF-8''" + encodeURIComponent(row.name))
    res.type(row.mime).send(Buffer.from(bytes))
  })
  app.use('/api', (req, res) => res.status(404).json({ error: 'Unknown endpoint.' }))
  if (existsSync(resolve(dist, 'index.html'))) {
    app.get('/assets/:file', compressedAssets())
    app.use(express.static(dist))
    app.get('/{*path}', (req, res) => res.sendFile(resolve(dist, 'index.html')))
  } else {
    app.get('/{*path}', (req, res) => res.json({ ok: true, service: 'Creatons HR API' }))
  }
  app.use((err, req, res, next) => {
    if (err instanceof multer.MulterError)
      return res.status(400).json({ error: 'Upload a single file up to 10 MB.' })
    if (err.errcode === 2067)
      return res
        .status(409)
        .json({ error: 'This record already exists. Check your email address or transaction reference.' })
    if (!err.status) console.error(err)
    res
      .status(err.status || 500)
      .json({
        error:
          err.publicMessage || (err.status === 400 ? 'Invalid request.' : 'Unable to process this request.'),
        requiresCode: err.requiresCode,
        demo,
      })
  })
  return app
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.umask(0o077)
  loadUniversalEnv(process.env)
  const portArg = process.argv.find((arg) => arg.startsWith('--port='))?.split('=')[1]
  const port = Number(portArg || process.env.PORT) || 3000
  createApp().listen(port, process.env.HOST || '0.0.0.0', () =>
    console.log('Creatons HR listening on ' + port),
  )
}
