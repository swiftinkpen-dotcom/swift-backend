import { check, digest, now, pick } from './utils.js'
import { can, cookies, superUser } from './auth.js'

export const publicFields = [
  'name',
  'tradeName',
  'pan',
  'mobile',
  'contactMobile',
  'email',
  'contact',
  'address',
  'operatingAddress',
  'sameAddress',
  'pin',
  'district',
  'state',
  'city',
  'country',
  'designation',
  'whatsapp',
  'altContact',
  'contactEmail',
  'industry',
  'type',
  'establishment',
  'branches',
  'website',
  'factory',
  'panFile',
  'logo',
]
const blank = () => ({
  companies: [],
  partners: [],
  payments: [],
  documents: [],
  transactions: [],
  links: [],
  notifications: [],
  logs: [],
  admins: [],
  offers: [],
  drafts: [],
  referrals: [],
  history: [],
})
const brandFields = [
  'id',
  'name',
  'brand',
  'brandName',
  'logo',
  'primary',
  'secondary',
  'supportEmail',
  'supportPhone',
]
const paymentSettings = (s) => pick(s, ['upi', 'holder', 'bank', 'instructions'])
const publicSettings = (s) => ({
  ...pick(s, ['pricing', 'discount', 'checklist']),
  general: pick(s.general || {}, ['name', 'logo', 'email', 'mobile']),
  payment: paymentSettings(s.payment),
})
const audience = {
  Payments: 'payments',
  Companies: 'companies',
  'White Labels': 'partners',
  Renewals: 'companies',
  Referrals: 'companies',
  Compliance: 'compliance',
  Security: 'admins',
}
export function resolveLink(store, token) {
  const link = store.links.list('WHERE hash=?', digest(token))[0]
  check(
    link && !['Disabled', 'Expired'].includes(link.status) && Date.parse(link.expiresAt) > Date.now(),
    'This link has expired or is no longer available.',
    410,
  )
  return link
}
export function context(store, req, demo, user, link) {
  const settings = store.settings.get('system')
  if (link)
    user = {
      id: 'link:' + link.id,
      name: 'Registration guest',
      role: 'Guest',
      companyId: link.companyId,
      partnerId: link.partnerId,
      permissions: {},
    }
  const sessionHash = digest(cookies(req).cr_session || '')
  const log = (title, message, ids = {}) =>
    store.logs.put({
      id: store.next('LOG-'),
      title,
      message,
      actor: user.name,
      adminId: link ? undefined : user.id,
      createdAt: now(),
      ...ids,
    })
  const notify = (category, title, message, ids = {}, priority = 'low') =>
    store.notifications.put({
      id: store.next('NOT-'),
      title,
      message,
      category,
      priority,
      read: false,
      archived: false,
      createdAt: now(),
      ...ids,
    })
  return { store, demo, user, link, settings, sessionHash, log, notify }
}
function optionalRows(allowed, records, condition, ...args) {
  return allowed ? records.list(condition, ...args) : []
}
function scopedRows(ctx, area) {
  const { user, store } = ctx
  const clauses = [],
    params = []
  function add(condition, value) {
    clauses.push(condition)
    params.push(value)
  }
  const byCompany = (field) => {
    if (user.companyId) add(field + '=?', user.companyId)
    if (user.partnerId) add(field + ' IN (SELECT id FROM companies WHERE partnerId=?)', user.partnerId)
    if (user.region)
      add(
        field +
          " IN (SELECT id FROM companies WHERE ? IN (state,json_extract(data,'$.district'),json_extract(data,'$.city')))",
        user.region,
      )
  }
  if (area === 'companies' || area === 'partners') {
    if (area === 'companies') byCompany('id')
    else {
      if (user.partnerId) add('id=?', user.partnerId)
      if (user.companyId) add('id IN (SELECT partnerId FROM companies WHERE id=?)', user.companyId)
      if (user.region)
        add(
          "id IN (SELECT partnerId FROM companies WHERE ? IN (state,json_extract(data,'$.district'),json_extract(data,'$.city')))",
          user.region,
        )
    }
  } else if (area === 'transactions') {
    if (user.companyId || user.region) return []
    if (user.partnerId) add('partnerId=?', user.partnerId)
  } else {
    if (user.partnerId && !user.region && ['payments', 'notifications', 'logs', 'links'].includes(area))
      (add('(partnerId=? OR companyId IN (SELECT id FROM companies WHERE partnerId=?))', user.partnerId),
        params.push(user.partnerId))
    else byCompany('companyId')
  }
  return store[area].list(clauses.length ? 'WHERE ' + clauses.join(' AND ') : '', ...params)
}
function forLink({ store, demo, user, link, settings }) {
  const result = { ...blank(), demo, user, settings: publicSettings(settings) }
  const company = store.companies.get(link.companyId)
  const payment = store.payments.get(link.paymentId)
  const registering =
    company?.status === 'Pending' &&
    link.kind === 'Registration' &&
    ['Generated', 'Opened', 'Sent'].includes(link.status)
  const companyData =
    company &&
    pick(company, [
      'id',
      'name',
      'employees',
      'package',
      'price',
      'frequency',
      'partnerId',
      ...(registering ? publicFields : []),
    ])
  if (companyData) result.companies.push(companyData)
  const partner = store.partners.get(link.partnerId || company?.partnerId)
  if (partner) result.partners.push(pick(partner, brandFields))
  const { hash, ...view } = link
  result.link = view
  result.links = [view]
  if (payment)
    result.payments = [
      pick(payment, [
        'id',
        'companyId',
        'partnerId',
        'type',
        'expected',
        'date',
        'createdAt',
        'due',
        'status',
        'amount',
        'discount',
        'receipt',
        'verifiedAt',
        'partial',
        'reviewRemarks',
      ]),
    ]
  if (registering) {
    result.drafts = store.drafts.list('WHERE owner=?', user.id)
    result.documents = store.documents.list(
      "WHERE companyId=? AND json_extract(data,'$.owner')=?",
      link.companyId,
      user.id,
    )
  }
  return result
}
export function state(ctx) {
  const { store, demo, user, link, settings } = ctx
  if (link) return forLink(ctx)
  const root = superUser(user)
  const view = (...areas) => areas.some((a) => can(user, a))
  const result = { ...blank(), demo, user }
  const load = (area, ...areas) => (view(...areas) ? scopedRows(ctx, area) : [])
  result.settings =
    root || can(user, 'settings')
      ? settings
      : {
          ...publicSettings(settings),
          ...pick(settings, ['plans', 'referral', 'agreement']),
        }
  const companies = load('companies', 'companies', 'payments', 'partners', 'compliance', 'revenue')
  result.companies = view('companies')
    ? companies
    : companies.map((c) =>
        pick(c, [
          'id',
          'name',
          'employees',
          'price',
          'package',
          'frequency',
          'expiry',
          'createdAt',
          'pin',
          'district',
          'city',
          'state',
          'partnerId',
          'status',
        ]),
      )
  const partners = load('partners', 'partners', 'wallets', 'companies', 'payments', 'revenue')
  result.partners = view('partners')
    ? partners
    : partners.map((p) => pick(p, [...brandFields, 'status', 'capacity', 'plan', 'restrictions']))
  result.documents = load('documents', 'compliance')
  result.payments = load('payments', 'payments', 'revenue', 'wallets')
  if (!view('payments'))
    result.payments = result.payments.map((p) =>
      pick(p, [
        'id',
        'partnerId',
        'companyId',
        'expected',
        'status',
        'type',
        'amount',
        'date',
        'due',
        'verifiedAt',
        'partnerShare',
        'creatonsShare',
        'createdAt',
        'discount',
      ]),
    )
  if (user.companyId) result.payments = result.payments.map(({ partnerShare, creatonsShare, ...p }) => p)
  result.transactions = load('transactions', 'wallets')
  result.referrals = load('referrals', 'companies')
  result.links =
    !user.companyId && (can(user, 'payments', 'create') || can(user, 'companies', 'create'))
      ? scopedRows(ctx, 'links').map(({ hash, ...l }) => l)
      : []
  result.admins = optionalRows(
    view('admins') && !user.partnerId && !user.companyId && !user.region,
    store.admins,
    "WHERE id NOT LIKE 'TEN-%'",
  )
  result.logs = root
    ? store.logs.list()
    : scopedRows(ctx, 'logs').filter(
        (l) =>
          l.adminId === user.id ||
          (l.companyId && can(user, 'companies')) ||
          (l.partnerId && can(user, 'partners')),
      )
  result.offers = optionalRows(view('settings', 'companies', 'payments'), store.offers)
  result.history = optionalRows(view('settings'), store.history)
  result.drafts = store.drafts.list('WHERE owner=?', user.id)
  const flags = new Map(
    store
      .query('SELECT notificationId,data FROM notificationStates WHERE adminId=?')
      .all(user.id)
      .map((r) => [r.notificationId, JSON.parse(r.data)]),
  )
  result.notifications = scopedRows(ctx, 'notifications')
    .filter((n) => root || (audience[n.category] && can(user, audience[n.category])))
    .map((n) => ({ ...n, ...flags.get(n.id) }))
  return result
}

export function notificationFlag(ctx, id, patch) {
  const allowed = pick(patch, ['read', 'archived', 'snoozeUntil'])
  const current = ctx.store
    .query('SELECT data FROM notificationStates WHERE notificationId=? AND adminId=?')
    .get(id, ctx.user.id)
  ctx.store
    .query('INSERT OR REPLACE INTO notificationStates VALUES (?,?,?)')
    .run(id, ctx.user.id, JSON.stringify({ ...JSON.parse(current?.data || '{}'), ...allowed }))
}
