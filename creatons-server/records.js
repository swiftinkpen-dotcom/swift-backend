import { calendarDate, check, date, email, money, now, number, pick, string, token } from './utils.js'
import { can, requireRight, rootId, scope, scoped, superUser } from './auth.js'
import { notificationFlag, publicFields, state } from './state.js'
import { createLink, deposit } from './finance.js'

const list = (value, label) => {
  check(Array.isArray(value), 'Choose valid ' + label + '.')
  return value
}
function percent(n) {
  return number(n, 'percentage', 0, 100)
}
function statusChange(ctx, area, record, previous, reason) {
  if (!previous || previous.status === record.status) return
  const isCompany = area === 'companies'
  requireRight(ctx.user, area, 'suspend')
  const statuses = isCompany
    ? ['Active', 'Inactive', 'Trial', 'Suspended', 'Locked']
    : ['Active', 'Hold', 'Suspended']
  check(statuses.includes(record.status), 'Choose a valid account status.')
  if (!isCompany && previous.status === 'Pending')
    check(false, 'Verify the refundable deposit before changing partner access.')
  if (['Locked', 'Suspended', 'Hold'].includes(record.status))
    record.reason = string(reason || record.statusReason, 'reason', 1024)
  else record.reason = reason || ''
  if (isCompany) record.lockedForPayment = false
  record.statusAt = now()
  const target = { [isCompany ? 'companyId' : 'partnerId']: record.id }
  const message = record.name + (record.reason ? ' · ' + record.reason : '')
  ctx.log((isCompany ? 'Company' : 'Partner') + ' status changed to ' + record.status, message, target)
  ctx.notify(
    isCompany ? 'Companies' : 'White Labels',
    'Account ' + record.status.toLowerCase(),
    message,
    target,
  )
  const login = ctx.store.admins
    .list('WHERE ' + (isCompany ? 'companyId' : 'partnerId') + '=?', record.id)
    .find((a) => a.id.startsWith('TEN-'))
  if (login) ctx.store.query('DELETE FROM sessions WHERE userId=?').run(login.id)
}
function contact(record) {
  record.name = string(record.name, 'name')
  record.email = email(record.email)
  if (record.pin) check(/^[1-9]\d{5}$/.test(record.pin), 'Enter a valid six-digit PIN code.')
  if (record.pan) check(/^[A-Z]{5}\d{4}[A-Z]$/.test(record.pan), 'Enter a valid PAN.')
}
function registrationAccess(ctx, companyId) {
  check(
    ctx.link?.kind === 'Registration' &&
      ctx.link.companyId === companyId &&
      ['Generated', 'Opened', 'Sent'].includes(ctx.link.status) &&
      ctx.store.companies.get(companyId)?.status === 'Pending',
    'This registration can no longer be edited.',
    403,
  )
}
function saveDocument(ctx, fields, companyId = fields.companyId, embedded = false) {
  const { store, user, link } = ctx
  const company = scoped(ctx, 'companies', companyId)
  const previous = fields.id ? store.documents.get(fields.id) : null
  if (fields.id) check(previous?.companyId === company.id, 'Document not found.', 404)
  if (link) {
    registrationAccess(ctx, companyId)
    check(!previous || previous.owner === user.id, 'This document cannot be edited.', 403)
  } else if (!embedded) {
    requireRight(user, 'compliance', previous ? 'edit' : 'create')
  }
  const stamp = now()
  const record = {
    ...previous,
    ...fields,
    companyId,
    id: previous?.id || store.next('DOC-'),
    createdAt: previous?.createdAt || stamp,
    owner: previous?.owner || user.id,
    status: fields.status || 'Pending',
    versions: previous?.versions || [],
    updatedAt: stamp,
  }
  record.name = string(record.name, 'document name')
  if (record.expiry) calendarDate(record.expiry, 'expiry date')
  if (record.status !== 'Pending') {
    requireRight(user, 'compliance', 'approve')
    check(['Verified', 'Rejected'].includes(record.status), 'Invalid review status.')
    if (record.status === 'Rejected') record.reason = string(record.reason, 'rejection reason', 1000)
    else check(record.file?.id, 'Upload the document before verifying.')
    record.reviewedAt = stamp
    record.reviewedBy = user.name
  }
  if (previous?.file && previous.file.id !== record.file?.id)
    record.versions = [
      { file: previous.file, status: previous.status, createdAt: previous.updatedAt || previous.createdAt },
      ...record.versions,
    ]
  ctx.log(
    'Document ' + (record.status === 'Pending' ? 'saved' : record.status.toLowerCase()),
    company.name + ' · ' + record.name,
    { companyId },
  )
  return { record: store.documents.put(record) }
}
function saveCompany(ctx, input) {
  const { store, user, link, settings } = ctx
  let fields = input.record
  const previous = fields.id ? scoped(ctx, 'companies', fields.id) : null
  if (link) {
    registrationAccess(ctx, fields.id)
    fields = pick(fields, publicFields)
  } else {
    requireRight(user, 'companies', previous ? 'edit' : 'create')
    if (user.companyId) fields = pick(fields, [...publicFields.filter((k) => k !== 'email'), 'setup'])
    if (user.partnerId) fields = { ...fields, partnerId: user.partnerId, source: 'White-Label Partner' }
    if (
      previous &&
      ['package', 'frequency', 'price', 'customPrice'].some(
        (k) => Object.hasOwn(fields, k) && previous[k] !== fields[k],
      )
    ) {
      requireRight(user, 'companies', 'price')
      const partner = store.partners.get(previous.partnerId)
      check(!partner?.restrictions?.includes('packages'), 'Package changes are on hold for this partner.')
    }
    if (previous && user.partnerId)
      check(
        !fields.expiry || fields.expiry === previous.expiry,
        'Only an administrator may extend subscriptions.',
        403,
      )
  }
  const pricing = settings.pricing
  const record = {
    partnerId: '',
    package: pricing.name,
    frequency: pricing.frequency,
    setup: {},
    expiry: '',
    ...previous,
    ...fields,
    id: previous?.id || store.next('CR-C', 3),
    createdAt: previous?.createdAt || now(),
    updatedAt: now(),
    status: previous ? fields.status || previous.status : 'Pending',
    referralCode: previous?.referralCode || store.next('CR-REF-', 5),
  }
  contact(record)
  record.employees = number(record.employees, 'employee count', 1, 10000000, true)
  const last = pricing.slabs.at(-1)
  const basic =
    (pricing.slabs.find((s) => record.employees <= s.max) || last).price +
    Math.max(0, record.employees - last.max) * pricing.extra
  const standard = money(
    basic *
      ({
        Monthly: 1,
        Quarterly: 3,
        'Half-yearly': 6,
        'Half-Yearly': 6,
        Yearly: 12 * (1 - pricing.yearlyDiscount / 100),
      }[record.frequency] || 1),
  )
  record.price = number(record.price ?? standard, 'subscription price')
  if (!previous && !can(user, 'companies', 'price'))
    check(record.price === standard, 'An administrator must authorise custom pricing.', 403)
  check(
    ['Monthly', 'Quarterly', 'Half-yearly', 'Half-Yearly', 'Yearly'].includes(record.frequency),
    'Select a valid subscription frequency.',
  )
  if (!previous && !can(user, 'companies', 'price')) record.expiry = ''
  if (record.expiry) calendarDate(record.expiry, 'subscription expiry')
  check(scope(user, record), 'This company is outside your assigned area.', 403)
  if (record.partnerId && previous?.partnerId !== record.partnerId) {
    const partner = scoped(ctx, 'partners', record.partnerId)
    check(
      partner.status === 'Active' ||
        (partner.status === 'Hold' && !partner.restrictions?.includes('registrations')),
      'This partner is not accepting new registrations.',
    )
    const used = store
      .query('SELECT count(*) AS total FROM companies WHERE partnerId=?')
      .get(record.partnerId).total
    check(used < partner.capacity, 'This partner has reached its company limit.')
    if (used < partner.capacity * 0.9 && used + 1 >= partner.capacity * 0.9)
      ctx.notify(
        'White Labels',
        'Partner capacity alert',
        partner.name + ' has reached 90% of its limit.',
        { partnerId: partner.id },
        'medium',
      )
  }
  statusChange(ctx, 'companies', record, previous, input.reason)
  if (previous) record.referredBy = previous.referredBy
  const referrer = record.referredBy && store.companies.list('WHERE referralCode=?', record.referredBy)[0]
  if (record.referredBy) {
    check(
      referrer &&
        referrer.email !== record.email &&
        referrer.id !== record.id &&
        (!record.pan || referrer.pan !== record.pan),
      'Check the referral code. Self-referrals are not eligible.',
    )
    if (!previous)
      check(
        !store
          .query("SELECT id FROM companies WHERE json_extract(data,'$.email')=? LIMIT 1")
          .get(record.email),
        'That business is already registered and cannot receive a second referral.',
      )
  }
  store.companies.put(record)
  if (!previous && referrer)
    store.referrals.put({
      id: store.next('REF-'),
      companyId: referrer.id,
      referredId: record.id,
      status: 'Pending',
      percent: settings.referral.percent,
      amount: 0,
      createdAt: now(),
    })
  if (!previous || record.status === previous.status)
    ctx.log(previous ? 'Company updated' : 'Company registered', record.name, { companyId: record.id })
  const result = { record: link ? pick(record, ['id', 'name']) : record }
  if (input.documents)
    for (const fields of list(input.documents, 'documents')) {
      check(!fields.id || link, 'Only attach new documents to registration.')
      if (previous && !link) requireRight(user, 'compliance', 'create')
      saveDocument(ctx, fields, record.id, true)
    }
  if (input.link && !link) {
    const created = createLink(ctx, { ...input.link, companyId: record.id })
    result.link = created.record
    result.payment = created.payment
  }
  return result
}
function validatePlan(record) {
  record.capacity = number(record.capacity, 'company limit', 1, 10000000, true)
  record.share = percent(record.share)
  record.deposit = number(record.deposit, 'refundable deposit', 0.01)
  if (record.creatonsShare != null)
    check(
      money(record.share + percent(record.creatonsShare)) === 100,
      'Combined revenue shares must total 100%.',
    )
  if (record.shares)
    for (const [k, v] of Object.entries(record.shares)) {
      if (v === '' || v == null) delete record.shares[k]
      else record.shares[k] = percent(v)
    }
}
function savePartner(ctx, input) {
  const { store, user, settings } = ctx
  const fields = input.record
  const previous = fields.id ? scoped(ctx, 'partners', fields.id) : null
  requireRight(user, 'partners', previous ? 'edit' : 'create')
  const plan = settings.plans.find((p) => p.name === (fields.plan || previous?.plan)) || settings.plans[0]
  const id = previous?.id || store.next('CR-WL-')
  const record = {
    plan: plan.name,
    capacity: plan.capacity,
    share: plan.share,
    restrictions: [],
    ...previous,
    ...fields,
    id,
    createdAt: previous?.createdAt || now(),
    updatedAt: now(),
    reference: id.slice(3),
    deposit: previous?.deposit ?? fields.deposit ?? plan.deposit,
    status: previous ? fields.status || previous.status : 'Pending',
  }
  contact(record)
  string(record.contact, 'contact person')
  validatePlan(record)
  check(scope(user, record, 'partners'), 'This partner is outside your assigned area.', 403)
  check(Array.isArray(record.restrictions), 'Choose valid partner restrictions.')
  if (!previous) {
    const a = fields.agreement
    check(
      a?.version === settings.agreement.version &&
        Array.isArray(a.accepted) &&
        a.accepted.length === 4 &&
        a.accepted.every((v) => v === true),
      'Accept all terms of the current partnership agreement.',
    )
    record.agreement = {
      version: a.version,
      text: a.text || settings.agreement.terms,
      accepted: a.accepted,
      actor: user.name,
      signedAt: now(),
    }
  } else {
    record.agreement = previous.agreement
    if (previous.restrictions?.includes('packages'))
      check(record.plan === previous.plan && record.capacity === previous.capacity, 'This plan is on hold.')
    check(
      record.capacity >=
        store.query('SELECT count(*) AS n FROM companies WHERE partnerId=?').get(record.id).n,
      'Capacity cannot be below the current company count.',
    )
  }
  statusChange(ctx, 'partners', record, previous, input.reason)
  store.partners.put(record)
  if (!previous || record.status === previous.status)
    ctx.log(previous ? 'Partner updated' : 'Partner registered', record.name, { partnerId: id })
  return { record, payment: previous ? undefined : deposit(ctx, record) }
}
function saveAdmin(ctx, fields) {
  const { store, user } = ctx
  check(superUser(user), 'Only the super admin can manage staff access.', 403)
  const previous = fields.id ? store.admins.get(fields.id) : null
  if (fields.id) check(previous && !previous.id.startsWith('TEN-'), 'Administrator not found.', 404)
  if (previous?.id === rootId)
    fields = pick(fields, ['name', 'mobile', 'photo', 'picture', 'avatar', 'image'])
  const record = {
    permissions: {},
    status: 'Active',
    ...previous,
    ...fields,
    id: previous?.id || store.next('ADM-'),
    createdAt: previous?.createdAt || now(),
    twoFactor: previous?.twoFactor || false,
  }
  contact(record)
  check(record.id === rootId || record.role !== 'Super Admin', 'Only one super admin is allowed.')
  check(
    !record.companyId && !record.password && !record.secret,
    'Use a password creation link for account access.',
  )
  if (record.partnerId) scoped(ctx, 'partners', record.partnerId)
  if (record.expiry) calendarDate(record.expiry)
  if (previous?.email && previous.email !== record.email) {
    store.query('DELETE FROM credentials WHERE userId=?').run(record.id)
    record.twoFactor = false
  }
  if (previous && (previous.email !== record.email || record.status === 'Inactive')) {
    store.query('DELETE FROM sessions WHERE userId=?').run(record.id)
    store.query('DELETE FROM resetTokens WHERE userId=?').run(record.id)
  }
  store.admins.put(record)
  ctx.log(previous ? 'Administrator updated' : 'Sub-admin created', record.name + ' · ' + record.role)
  return { record }
}
function saveDraft(ctx, fields) {
  const { user, store } = ctx
  const id = fields.id || token()
  check(typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id), 'Invalid draft ID.')
  const previous = store.drafts.get(id)
  check(['Company', 'Partner'].includes(fields.kind), 'Choose the registration type.')
  requireRight(user, fields.kind === 'Company' ? 'companies' : 'partners', 'create')
  check(!previous || previous.owner === user.id, 'Draft not available.', 403)
  return {
    record: store.drafts.put({
      id,
      kind: fields.kind,
      data: fields.data,
      owner: user.id,
      createdAt: previous?.createdAt || now(),
      updatedAt: now(),
    }),
  }
}
export function save(ctx, input) {
  const { store, user } = ctx
  const { record: fields, entity } = input
  check(fields && typeof fields === 'object' && !Array.isArray(fields), 'Record is missing.')
  switch (entity) {
    case 'companies':
      return saveCompany(ctx, input)
    case 'partners':
      return savePartner(ctx, input)
    case 'documents':
      return saveDocument(ctx, fields)
    case 'drafts':
      return saveDraft(ctx, fields)
    case 'admins':
      return saveAdmin(ctx, fields)
    case 'notifications': {
      if (fields.id) {
        const previous = state(ctx).notifications.find((n) => n.id === fields.id)
        check(previous, 'Notification unavailable.', 404)
        notificationFlag(ctx, fields.id, fields)
        return { record: { ...previous, ...pick(fields, ['read', 'archived', 'snoozeUntil']) } }
      }
      check(superUser(user), 'Only administrators can create notifications.', 403)
      const record = ctx.notify(
        fields.category,
        string(fields.title, 'title'),
        string(fields.message, 'message', 4000),
        pick(fields, ['companyId', 'partnerId', 'paymentId']),
        fields.priority,
      )
      ctx.log('Notification created', record.title, pick(record, ['companyId', 'partnerId']))
      return { record }
    }
    case 'offers': {
      requireRight(user, 'settings', fields.id ? 'edit' : 'create')
      const old = fields.id ? store.offers.get(fields.id) : null
      if (fields.id) check(old, 'Offer not found.', 404)
      const record = {
        status: 'Active',
        ...old,
        ...fields,
        id: old?.id || store.next('OFF-'),
        createdAt: old?.createdAt || now(),
      }
      string(record.name, 'offer name')
      record.percent = percent(record.percent)
      record.hours = number(record.hours, 'offer duration', 1, 8760)
      ctx.log(old ? 'Offer updated' : 'Offer created', record.name)
      return { record: store.offers.put(record) }
    }
    case 'payments': {
      requireRight(user, 'payments', 'edit')
      const previous = store.payments.get(fields.id)
      check(
        previous && ['Unpaid', 'Unbilled', 'Rejected'].includes(previous.status),
        'This bill cannot be edited.',
      )
      const company = previous.companyId && scoped(ctx, 'companies', previous.companyId)
      check(company && !previous.linkId, 'Generate a new link to adjust this bill.')
      const record = { ...previous, ...pick(fields, ['due', 'remarks', 'expected', 'status']) }
      check(['Unpaid', 'Unbilled'].includes(record.status), 'Only unverified bills can be issued.')
      if (record.expected !== previous.expected) requireRight(user, 'payments', 'price')
      record.expected = number(record.expected, 'bill amount', 0.01)
      calendarDate(record.due)
      ctx.log('Bill updated', company.name, { companyId: company.id, paymentId: record.id })
      return { record: store.payments.put(record) }
    }
    case 'referrals': {
      requireRight(user, 'companies', 'approve')
      const previous = store.referrals.get(fields.id)
      check(
        previous?.status === 'Earned' && ['Redeemed', 'Reversed'].includes(fields.status),
        'This reward is not available.',
      )
      const company = scoped(ctx, 'companies', previous.companyId)
      ctx.log('Referral ' + fields.status.toLowerCase(), company.name, { companyId: company.id })
      return { record: store.referrals.put({ ...previous, status: fields.status, updatedAt: now() }) }
    }
    default:
      check(false, 'Unsupported record type.')
  }
}
export function configure(ctx, patch) {
  const { store, user, settings } = ctx
  check(patch && typeof patch === 'object' && !Array.isArray(patch), 'Choose valid settings.')
  const keys = Object.keys(patch)
  requireRight(user, 'settings', 'edit')
  if (patch.pricing) requireRight(user, 'settings', 'price')
  const record = { ...settings }
  for (const [key, value] of Object.entries(patch)) {
    check(key !== 'id' && value != null, 'Invalid configuration.')
    record[key] = Array.isArray(value) || typeof value !== 'object' ? value : { ...settings[key], ...value }
  }
  if (patch.pricing) {
    const p = record.pricing
    let last = 0
    for (const slab of list(p.slabs, 'pricing slabs')) {
      slab.max = number(slab.max, 'employee count', last + 1, 10000000, true)
      slab.price = number(slab.price, 'subscription price')
      last = slab.max
    }
    check(last > 0, 'Set at least one employee slab.')
    for (const key of ['extra', 'onboarding', 'largeOnboarding', 'grace']) p[key] = number(p[key], key)
    p.tax = percent(p.tax)
    p.yearlyDiscount = percent(p.yearlyDiscount)
    string(p.name, 'package name')
  }
  if (patch.payment)
    for (const key of ['invoicePrefix', 'receiptPrefix']) {
      if (record.payment[key]) {
        check(
          /^[A-Za-z0-9][A-Za-z0-9-]{0,19}$/.test(record.payment[key]),
          'Use up to 20 letters, numbers or dashes for document prefixes.',
        )
        record.payment[key] = record.payment[key].toUpperCase().replace(/-+$/, '')
      }
    }
  if (patch.payment?.upi)
    check(/^[a-z0-9_.-]+@[a-z0-9.-]+$/i.test(patch.payment.upi), 'Enter a valid UPI ID.')
  if (patch.plans) {
    check(list(record.plans, 'plans').length > 0, 'Set at least one partner plan.')
    record.plans.forEach(validatePlan)
  }
  if (patch.referral) {
    const r = record.referral
    r.percent = percent(r.percent)
    r.maximum = percent(r.maximum)
    r.minimum = number(r.minimum, 'referral payment minimum')
    r.days = number(r.days, 'reward validity', 1, 3650, true)
  }
  if (patch.discount) {
    const d = record.discount
    d.percent = percent(d.percent)
    d.hours = number(d.hours, 'offer duration', 1, 8760)
    d.days = number(d.days, 'link validity', 1, 365, true)
  }
  if (patch.mfa) {
    record.mfa = {
      ...(settings.mfa || {}),
      ...record.mfa,
      enabled: Boolean(record.mfa.enabled),
      googleAuthenticator: record.mfa.googleAuthenticator !== false,
    }
  }
  store.history.put({
    id: store.next('HIST-'),
    createdAt: now(),
    actor: user.name,
    keys,
    previous: pick(settings, keys),
    current: pick(record, keys),
  })
  ctx.log('Settings updated', keys.join(', '))
  store.settings.put(record)
  return { record: can(user, 'settings') ? record : pick(record, keys) }
}
