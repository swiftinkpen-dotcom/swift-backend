import os from 'node:os'
import { TOTP, Secret } from 'otpauth'
import { check, date, day, digest, email, matches, now, passwordHash, string, token } from './utils.js'

export const rootId = 'super-admin'
export const superUser = (user) => user.role === 'Super Admin' && user.id === rootId
export const can = (user, area, action = 'view') =>
  superUser(user) || user.permissions?.[area]?.includes(action) === true

export function requireRight(user, area, action = 'view') {
  check(can(user, area, action), 'You do not have permission for this action.', 403)
}
export function scope(user, record, area = 'companies') {
  if (superUser(user)) return true
  if (user.companyId && user.companyId !== (area === 'companies' ? record.id : record.companyId)) return false
  if (user.partnerId && user.partnerId !== (area === 'partners' ? record.id : record.partnerId)) return false
  if (user.region && ![record.state, record.district, record.city].includes(user.region)) return false
  return true
}
export function scoped(ctx, area, id) {
  const record = ctx.store[area].get(id)
  check(record && scope(ctx.user, record, area), 'Record unavailable.', 404)
  return record
}
export function target(ctx, record) {
  if (record.companyId) return scoped(ctx, 'companies', record.companyId)
  if (record.partnerId) return scoped(ctx, 'partners', record.partnerId)
  check(false, 'Select a company or partner.')
}

export function allowLogin(store, user) {
  check(
    user && user.status === 'Active' && (!user.expiry || user.expiry >= date()),
    'Your access is inactive or expired.',
    403,
  )
  if (user.companyId) {
    const c = store.companies.get(user.companyId)
    check(c && ['Active', 'Trial'].includes(c.status), 'Company access is restricted.', 403)
  }
  if (user.partnerId) {
    const p = store.partners.get(user.partnerId)
    check(
      p && (p.status === 'Active' || (p.status === 'Hold' && !p.restrictions?.includes('portal'))),
      'Partner access is restricted.',
      403,
    )
  }
}
export const cookies = (req) =>
  Object.fromEntries((req.headers.cookie || '').split(';').map((kv) => kv.trim().split('=')))
export function cookie(req, res, name, value, ms) {
  res.cookie(name, value, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: ms,
    secure: req.secure || req.headers['x-forwarded-proto'] === 'https',
  })
}
function newSession(store, req, res, user) {
  const t = token(),
    ttl = 12 * 60 * 60 * 1000
  store
    .query('DELETE FROM sessions WHERE hash=? OR expires <= ?')
    .run(digest(cookies(req).cr_session || ''), Date.now())
  store.query('INSERT INTO sessions VALUES (?,?,?)').run(digest(t), user.id, Date.now() + ttl)
  cookie(req, res, 'cr_session', t, ttl)
  return user
}
export function session(store, req, res, demo, env = process.env) {
  const raw = cookies(req).cr_session
  const autoLoginInTestOrFlag =
    env.NODE_ENV === 'test' || env.CREATONS_DB === ':memory:' || env.CREATONS_AUTO_LOGIN === 'true'
  if (demo && autoLoginInTestOrFlag && !raw) {
    const user = store.admins.get(rootId)
    if (!user.twoFactor) return newSession(store, req, res, user)
  }
  const row =
    raw && store.query('SELECT userId FROM sessions WHERE hash=? AND expires>?').get(digest(raw), Date.now())
  check(row, 'Please sign in.', 401)
  const user = store.admins.get(row.userId)
  allowLogin(store, user)
  return user
}

function totp(user, secret) {
  return new TOTP({ issuer: 'Creatons', label: user.email, secret: Secret.fromBase32(secret) })
}
function verifyCode(store, user, code, pending = false) {
  const row = store.query('SELECT * FROM credentials WHERE userId=?').get(user.id)
  const secret = pending ? row?.pendingSecret : row?.secret
  if (!secret) {
    check(!pending && !user.twoFactor, 'Set up your authenticator first.')
    return
  }
  const delta = code ? totp(user, secret).validate({ token: String(code), window: 1 }) : null
  const slot = Math.floor(Date.now() / 30000) + delta
  if (delta === null || (!pending && slot <= row.lastCodeAt)) {
    throw Object.assign(new Error(), {
      status: 401,
      publicMessage: 'Enter a new six-digit code from your authenticator.',
      requiresCode: true,
    })
  }
  store.query('UPDATE credentials SET lastCodeAt=? WHERE userId=?').run(slot, user.id)
}
export function manageFactor(ctx, input) {
  const { store, user, settings } = ctx
  check(!ctx.link, 'Sign in to manage security.', 403)
  const row = store.query('SELECT * FROM credentials WHERE userId=?').get(user.id)
  check(row?.password, 'Set a password before enabling two-factor authentication.')
  if (input.action === 'enroll2fa') {
    check(!user.twoFactor, 'Two-factor authentication is already enabled.')
    const secret = new Secret({ size: 20 }).base32
    store.query('UPDATE credentials SET pendingSecret=? WHERE userId=?').run(secret, user.id)
    return { secret, uri: totp(user, secret).toString() }
  }
  const enable = input.action === 'confirm2fa'
  check(Boolean(user.twoFactor) !== enable, 'Two-factor authentication is already configured this way.')
  verifyCode(store, user, input.code, enable)
  store
    .query('UPDATE credentials SET secret=?,pendingSecret=NULL WHERE userId=?')
    .run(enable ? row.pendingSecret : null, user.id)
  const record = store.admins.put({ ...user, twoFactor: enable })
  if (superUser(user) && settings) {
    store.settings.put({
      ...settings,
      mfa: { ...(settings.mfa || {}), googleAuthenticator: true, enabled: enable },
    })
  }
  store.query('DELETE FROM sessions WHERE userId=? AND hash<>?').run(user.id, ctx.sessionHash)
  ctx.log('Two-factor authentication ' + (enable ? 'enabled' : 'disabled'), user.name)
  return { record }
}

function ensurePrincipal(ctx, id) {
  const { store, user } = ctx
  let admin = store.admins.get(id)
  if (admin) {
    check(superUser(user) || (admin.id === user.id && !ctx.link), 'Access denied.', 403)
    return admin
  }
  const isCompany = !!store.companies.get(id)
  const area = isCompany ? 'companies' : 'partners'
  const company = scoped(ctx, area, id)
  requireRight(user, area, 'reset')
  const field = isCompany ? 'companyId' : 'partnerId'
  const address = email(company.email)
  admin = store.admins.list('WHERE ' + field + '=?', id).find((a) => a.id.startsWith('TEN-'))
  if (admin) {
    check(
      admin.email === address,
      'The login email has changed. Restore the original email before resetting access.',
    )
    return admin
  }
  check(
    !store.admins.list('WHERE email=?', address).length,
    'That login email is already assigned to another account.',
  )
  const permissions = isCompany
    ? { companies: ['view', 'edit'], payments: ['view', 'create'], compliance: ['view', 'create', 'edit'] }
    : {
        companies: ['view', 'create', 'edit'],
        payments: ['view', 'create'],
        partners: ['view'],
        wallets: ['view'],
        compliance: ['view'],
      }
  return store.admins.put({
    id: store.next('TEN-'),
    [field]: id,
    role: isCompany ? 'Company Admin' : 'Partner Admin',
    permissions,
    name: company.contact || company.name,
    email: address,
    status: 'Active',
    createdAt: now(),
  })
}
export function resetLink(ctx, id, automatic = false) {
  const { store } = ctx
  const admin = ensurePrincipal(automatic ? { ...ctx, user: store.admins.get(rootId) } : ctx, id)
  allowLogin(store, admin)
  const raw = token()
  store
    .query('INSERT OR REPLACE INTO resetTokens VALUES (?,?,?)')
    .run(digest(raw), admin.id, Date.now() + day)
  ctx.log('Password setup link created', admin.name, {
    companyId: admin.companyId,
    partnerId: admin.partnerId,
  })
  return { url: '/?reset=' + raw, email: admin.email, loginId: admin.id }
}

function cleanText(v, max = 120) {
  if (v == null) return ''
  return String(v).replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, max)
}

function parseUserAgentInfo(ua = '') {
  const s = String(ua || '')
  let browser = 'Unknown Browser'
  if (/Edg\//i.test(s)) browser = 'Microsoft Edge ' + (s.match(/Edg\/([\d.]+)/)?.[1] || '')
  else if (/OPR\//i.test(s)) browser = 'Opera ' + (s.match(/OPR\/([\d.]+)/)?.[1] || '')
  else if (/Chrome\//i.test(s) && !/Chromium/i.test(s)) browser = 'Google Chrome ' + (s.match(/Chrome\/([\d.]+)/)?.[1] || '')
  else if (/Firefox\//i.test(s)) browser = 'Mozilla Firefox ' + (s.match(/Firefox\/([\d.]+)/)?.[1] || '')
  else if (/Safari\//i.test(s) && !/Chrome/i.test(s)) browser = 'Apple Safari ' + (s.match(/Version\/([\d.]+)/)?.[1] || '')
  else if (/node|undici|curl|playwright/i.test(s)) browser = s.split('/')[0]

  let osName = 'Unknown OS'
  if (/Windows NT 10\.0/i.test(s)) osName = 'Windows 10 / 11'
  else if (/Windows NT/i.test(s)) osName = 'Windows'
  else if (/Mac OS X ([\d_]+)/i.test(s)) osName = 'macOS ' + s.match(/Mac OS X ([\d_]+)/i)[1].replaceAll('_', '.')
  else if (/Android ([\d.]+)/i.test(s)) osName = 'Android ' + s.match(/Android ([\d.]+)/i)[1]
  else if (/iPhone OS ([\d_]+)|iPad; CPU OS ([\d_]+)/i.test(s)) osName = 'iOS'
  else if (/Linux/i.test(s)) osName = 'Linux'

  const deviceType = /Mobile|Android|iPhone/i.test(s)
    ? 'Mobile'
    : /iPad|Tablet/i.test(s)
      ? 'Tablet'
      : /node|undici|curl|playwright/i.test(s)
        ? 'Automated / API'
        : 'Desktop'

  return { browser: browser.trim(), os: osName.trim(), deviceType }
}

function getHostNetworkSummary() {
  try {
    const nets = os.networkInterfaces()
    for (const [iface, addrs] of Object.entries(nets)) {
      for (const addr of addrs || []) {
        if (!addr.internal && addr.family === 'IPv4' && addr.mac && addr.mac !== '00:00:00:00:00:00') {
          return {
            mac: addr.mac.toUpperCase(),
            iface,
            localIp: addr.address,
            hostname: os.hostname(),
            hostOs: `${os.type()} ${os.release()} (${os.arch()})`,
          }
        }
      }
    }
    return {
      mac: 'Unavailable',
      iface: '',
      localIp: '',
      hostname: os.hostname(),
      hostOs: `${os.type()} ${os.release()} (${os.arch()})`,
    }
  } catch {
    return { mac: 'Unavailable', iface: '', localIp: '', hostname: '', hostOs: '' }
  }
}

export function collectSystemTelemetry(req, clientMeta = {}) {
  const fwd = cleanText(req.headers['x-forwarded-for'], 200).split(',')[0].trim()
  const rawIp = fwd || cleanText(req.headers['x-real-ip'], 80) || cleanText(req.ip || req.socket?.remoteAddress, 80)
  const ip = rawIp.replace(/^::ffff:/i, '') || 'Unknown'
  const isLoopback = ip === '127.0.0.1' || ip === '::1' || ip === 'localhost'
  const isPrivateLan =
    isLoopback ||
    /^10\./.test(ip) ||
    /^192\.168\./.test(ip) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(ip)

  const ua = cleanText(req.headers['user-agent'], 300)
  const parsed = parseUserAgentInfo(ua)
  const timezone = cleanText(clientMeta?.timezone, 64) || 'Asia/Kolkata'
  const locale =
    cleanText(clientMeta?.locale || clientMeta?.language, 32) ||
    cleanText(req.headers['accept-language'], 32).split(',')[0]

  const city = cleanText(req.headers['cf-ipcity'] || req.headers['x-vercel-ip-city'], 80)
  const region = cleanText(req.headers['cf-region'] || req.headers['x-vercel-ip-country-region'], 80)
  const country = cleanText(req.headers['cf-ipcountry'] || req.headers['x-vercel-ip-country'], 80)
  const headerGeo = [city, region, country].filter(Boolean).join(', ')
  const rawGeo = clientMeta?.geo || clientMeta?.geoCoords || {}
  const lat = Number(rawGeo?.lat)
  const lng = Number(rawGeo?.lng ?? rawGeo?.lon)
  const hasGps =
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  const gpsAccuracy = Number.isFinite(Number(rawGeo?.accuracy))
    ? Math.round(Number(rawGeo.accuracy))
    : undefined
  const gpsLabel = hasGps ? `${lat.toFixed(4)}, ${lng.toFixed(4)}` : ''

  const location = headerGeo
    ? headerGeo
    : gpsLabel
      ? `GPS (${gpsLabel}${gpsAccuracy ? ` ±${gpsAccuracy}m` : ''}) · ${timezone}`
      : isLoopback
        ? `Local Workstation · ${timezone}`
        : isPrivateLan
          ? `Private LAN · ${timezone}`
          : `Remote Network · ${timezone}`

  const hostNet = isLoopback ? getHostNetworkSummary() : null
  const clientMac = cleanText(clientMeta?.mac, 48)
  const mac = clientMac || (isLoopback && hostNet?.mac ? hostNet.mac : 'Browser-restricted (remote IP)')
  const macNote = clientMac
    ? 'Reported by client agent'
    : isLoopback && hostNet?.mac
      ? `Local host adapter (${hostNet.iface || 'primary'})`
      : 'Web browsers block hardware MAC addresses over HTTP for security'

  const rawCores = clientMeta?.cpuCores ?? clientMeta?.cores
  const cpuCores = Number.isFinite(Number(rawCores)) ? Number(rawCores) : undefined

  return {
    ip,
    location,
    gps: gpsLabel || undefined,
    gpsLat: hasGps ? Number(lat.toFixed(5)) : undefined,
    gpsLng: hasGps ? Number(lng.toFixed(5)) : undefined,
    gpsAccuracy,
    hasGps,
    mac,
    macNote,
    hostname: hostNet?.hostname || undefined,
    hostOs: hostNet?.hostOs || undefined,
    browser: cleanText(clientMeta?.browser, 80) || parsed.browser,
    os: cleanText(clientMeta?.platform, 80) || parsed.os,
    deviceType: parsed.deviceType,
    screen: cleanText(clientMeta?.screen, 48) || undefined,
    timezone,
    locale: locale || undefined,
    cpuCores,
    memoryGb: Number.isFinite(Number(clientMeta?.memoryGb)) ? Number(clientMeta.memoryGb) : undefined,
    connection: cleanText(clientMeta?.connection, 32) || undefined,
    origin: cleanText(req.headers.origin || req.headers.host, 120) || undefined,
    userAgent: ua || undefined,
  }
}

const geoCache = new Map()
async function resolveGpsPlaceName(lat, lng) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return ''
  const key = `${lat.toFixed(3)},${lng.toFixed(3)}`
  if (geoCache.has(key)) return geoCache.get(key)
  try {
    const res = await fetch(
      `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lng)}&localityLanguage=en`,
      { signal: AbortSignal.timeout(900) },
    )
    if (!res.ok) return ''
    const data = await res.json().catch(() => null)
    const place = [data?.locality || data?.city, data?.principalSubdivision, data?.countryName]
      .filter(Boolean)
      .join(', ')
    if (place) {
      if (geoCache.size >= 200) geoCache.delete(geoCache.keys().next().value)
      geoCache.set(key, place)
    }
    return place
  } catch {
    return ''
  }
}

export function authRoutes(app, store, demo, env = process.env) {
  function log(title, user, extra = {}) {
    store.logs.put({
      id: store.next('LOG-'),
      title,
      message: extra.detail || user?.email || 'Unknown user',
      actor: user?.name || extra.actor || 'Unknown',
      adminId: user?.id,
      category: extra.category || 'auth',
      createdAt: now(),
      companyId: user?.companyId,
      partnerId: user?.partnerId,
      meta: extra.meta,
    })
  }
  const swiftBackendBase = String(
    env.SWIFT_BACKEND_URL || env.BACKEND_URL || env.VITE_BACKEND_URL || env.VITE_API_URL || 'http://127.0.0.1:5000',
  ).replace(/\/+$/, '')

  const requireLoginLocation =
    env.NODE_ENV !== 'test' &&
    env.CREATONS_DB !== ':memory:' &&
    env.ALLOW_LOGIN_WITHOUT_LOCATION !== 'true'

  app.post('/api/login', async (req, res, next) => {
    const telemetry = collectSystemTelemetry(req, req.body?.clientMeta)
    let matchedUser = null
    let attemptedEmail = ''
    try {
      const { email: address, password, code } = req.body
      const demoLogin = demo && req.body.demo === true
      attemptedEmail = demoLogin ? 'demo@creatons.local' : cleanText(address, 254).toLowerCase()
      let user = demoLogin ? store.admins.get(rootId) : store.admins.list('WHERE email=?', email(address))[0]
      matchedUser = user
      if (requireLoginLocation && !telemetry.hasGps) {
        check(
          false,
          'Location access is required for security audit verification. Please allow location permission in your browser and try again.',
          403,
        )
      }
      if (telemetry.hasGps) {
        const place = await resolveGpsPlaceName(telemetry.gpsLat, telemetry.gpsLng)
        if (place) {
          telemetry.location = `${place} (${telemetry.gps}${telemetry.gpsAccuracy ? ` ±${telemetry.gpsAccuracy}m` : ''})`
        }
      }
      let verifiedByMainBackend = false

      if (!demoLogin && env.NODE_ENV !== 'test' && env.CREATONS_DB !== ':memory:') {
        const normalizedEmail = email(address)
        const rootUser = store.admins.get(rootId)
        if (!user || user.id === rootId || normalizedEmail === (rootUser?.email || 'superadmin@creatons.in')) {
          try {
            const backendRes = await fetch(`${swiftBackendBase}/api/super-admin/login`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                email: normalizedEmail,
                password,
                clientMeta: req.body?.clientMeta,
                telemetry,
              }),
              signal: AbortSignal.timeout(3000),
            })
            if (backendRes.ok) {
              const payload = await backendRes.json().catch(() => null)
              if (payload?.success && payload?.user) {
                verifiedByMainBackend = true
                if (!user) {
                  user = store.admins.put({
                    ...(rootUser || {}),
                    id: rootId,
                    name: payload.user.name || rootUser?.name || 'Super Admin',
                    email: normalizedEmail,
                    role: 'Super Admin',
                    permissions: {},
                    status: 'Active',
                    createdAt: rootUser?.createdAt || now(),
                  })
                  matchedUser = user
                }
              }
            } else if (backendRes.status === 401 || backendRes.status === 403) {
              const errData = await backendRes.json().catch(() => ({}))
              check(false, errData?.error || 'Email or password is incorrect.', backendRes.status)
            }
          } catch (netErr) {
            if (netErr?.status) throw netErr
            // Existing backend unreachable locally — fall back to local SQLite credential check
          }
        }
      }

      if (!demoLogin && !verifiedByMainBackend) {
        const row = store.query('SELECT password FROM credentials WHERE userId=?').get(user?.id || '')
        // Keep missing logins on the same slow password-verification path.
        const valid = matches(password, row?.password || 'unavailable:' + 'x'.repeat(128))
        check(user && valid, 'Email or password is incorrect.', 401)
      }
      allowLogin(store, user)
      const sysSettings = store.settings.get('system')
      const mfaPolicyEnabled = sysSettings?.mfa?.enabled !== false
      const usedMfa = Boolean(!demoLogin && user.twoFactor && mfaPolicyEnabled)
      if (usedMfa) verifyCode(store, user, code)
      const updated = store.admins.put({ ...user, lastLogin: now() })
      newSession(store, req, res, updated)
      const sessionHash = digest(String(res.getHeader('set-cookie') || '')).slice(0, 8)
      log('Signed in', updated, {
        detail: `${updated.email} · ${telemetry.ip} (${telemetry.location})`,
        meta: {
          ...telemetry,
          email: updated.email,
          role: updated.role,
          outcome: 'Success',
          method: demoLogin
            ? 'Demo Workspace'
            : usedMfa
              ? 'Password + Google Authenticator'
              : 'Password',
          sessionPrefix: sessionHash,
        },
      })
      res.json({ user: updated })
    } catch (err) {
      const outcome = err?.requiresCode ? '2FA Challenge' : 'Failed'
      const title = err?.requiresCode
        ? (req.body?.code ? 'Two-factor code rejected' : 'Two-factor verification required')
        : 'Sign-in failed'
      try {
        log(title, matchedUser, {
          actor: matchedUser?.name || attemptedEmail || 'Unknown visitor',
          detail: `${attemptedEmail || 'Unknown'} · ${err?.publicMessage || err?.message || 'Denied'}`,
          meta: {
            ...telemetry,
            email: attemptedEmail || matchedUser?.email || '',
            role: matchedUser?.role || 'Unknown',
            outcome,
            method: err?.requiresCode ? 'Google Authenticator' : 'Password',
            reason: err?.publicMessage || err?.message || 'Authentication rejected',
          },
        })
      } catch {}
      next(err)
    }
  })
  app.post('/api/logout', (req, res) => {
    const raw = cookies(req).cr_session || ''
    const hash = digest(raw)
    const row = raw && store.query('SELECT userId FROM sessions WHERE hash=?').get(hash)
    const user = row ? store.admins.get(row.userId) : null
    store.query('DELETE FROM sessions WHERE hash=?').run(hash)
    cookie(req, res, 'cr_session', 'out', 365 * day)
    if (user) {
      const telemetry = collectSystemTelemetry(req, req.body?.clientMeta)
      log('Signed out', user, {
        detail: `${user.email} · ${telemetry.ip} (${telemetry.location})`,
        meta: {
          ...telemetry,
          email: user.email,
          role: user.role,
          outcome: 'Signed Out',
          method: 'Session Logout',
          sessionPrefix: hash.slice(0, 8),
        },
      })
    }
    res.json({ ok: true })
  })
  app.post('/api/reset', (req, res) => {
    const { token: raw, password, code } = req.body
    check(
      typeof password === 'string' && password.trim().length >= 12 && password.length <= 256,
      'Use 12 to 256 characters for your password.',
    )
    const hash = digest(string(raw, 'reset link'))
    const row = store.query('SELECT userId FROM resetTokens WHERE hash=? AND expires>?').get(hash, Date.now())
    check(row, 'This link has expired or has already been used.', 410)
    const user = store.admins.get(row.userId)
    allowLogin(store, user)
    store.transaction(() => {
      if (user.twoFactor) verifyCode(store, user, code)
      store
        .query(
          'INSERT INTO credentials(userId,password) VALUES (?,?) ON CONFLICT(userId) DO UPDATE SET password=excluded.password,pendingSecret=NULL',
        )
        .run(user.id, passwordHash(password))
      store.query('DELETE FROM resetTokens WHERE hash=?').run(hash)
      store.query('DELETE FROM sessions WHERE userId=?').run(user.id)
      log('Password created', user)
      newSession(store, req, res, user)
    })
    res.json({ ok: true, user })
  })
}
