import {
  addMonths,
  calendarDate,
  check,
  date,
  day,
  digest,
  money,
  now,
  number,
  pick,
  string,
  token,
} from './utils.js'
import { can, requireRight, resetLink, scoped, target } from './auth.js'

const future = (days) => new Date(Date.now() + days * day).toISOString()
const idsOf = (p) => ({ paymentId: p.id, companyId: p.companyId, partnerId: p.partnerId })
const currency = (n) => '₹' + n.toLocaleString('en-IN')
const sum = (rows, field = 'amount') => money(rows.reduce((s, r) => s + r[field], 0))
const billable = ['Unpaid', 'Unbilled', 'Rejected', 'Proof requested']
function bill(store, details) {
  const prefix = store.settings.get('system').payment.invoicePrefix || 'PAY'
  return store.payments.put({
    id: store.next(prefix + '-', 6),
    createdAt: now(),
    date: date(),
    due: date(7),
    expected: 0,
    amount: 0,
    status: 'Unpaid',
    discount: 0,
    partnerShare: 0,
    creatonsShare: 0,
    history: [],
    ...details,
  })
}
export function deposit(ctx, partner) {
  return bill(ctx.store, { partnerId: partner.id, type: 'Deposit', expected: partner.deposit })
}
function calculate(link) {
  const { onboarding, subscription, appliesTo, tax } = link
  const percent = Date.parse(link.offerEndsAt) > Date.now() ? link.percent : 0
  const base = money(onboarding + subscription)
  const discount = money(
    ((appliesTo === 'Both' ? base : appliesTo === 'Onboarding' ? onboarding : subscription) * percent) / 100,
  )
  return { discount, expected: money((base - discount) * (1 + tax / 100)) }
}
export function refreshExpired(store) {
  const expired = store.links.list(
    "WHERE json_extract(data,'$.percent')>0 AND json_extract(data,'$.offerEndsAt')<=? AND json_extract(data,'$.status') NOT IN ('Disabled','Verified','Activated')",
    now(),
  )
  for (const link of expired) {
    const p = store.payments.get(link.paymentId)
    if (!billable.includes(p.status) || !p.discount) continue
    store.payments.put({ ...p, ...calculate(link) })
  }
}
function rewardsFor(store, c, settings) {
  if (settings.referral.renewal === false) return []
  return store.referrals
    .list("WHERE companyId=? AND json_extract(data,'$.status')='Earned'", c.id)
    .filter((r) => !r.expires || r.expires >= date())
    .reverse()
}
export function createLink(ctx, input) {
  const { store, user, settings } = ctx
  requireRight(user, 'payments', 'create')
  check(!user.companyId, 'Only administrators can create payment links.', 403)
  const existing = input.paymentId ? store.payments.get(input.paymentId) : null
  if (input.paymentId)
    check(
      existing && billable.includes(existing.status),
      'This bill is not available for a new payment link.',
    )
  if (existing) target(ctx, existing)
  const companyId = existing?.companyId || input.companyId
  const partnerId = existing?.partnerId
  const company = companyId ? scoped(ctx, 'companies', companyId) : null
  check(company || partnerId, 'Select a company.')
  check(
    !existing || !input.companyId || existing.companyId === input.companyId,
    'This bill belongs to another account.',
  )
  const config = settings.discount
  const kind = input.kind || 'Payment'
  check(['Payment', 'Registration'].includes(kind), 'Invalid link type.')
  if (kind === 'Registration') {
    check(company?.status === 'Pending', 'Registration links require a pending company.')
    requireRight(user, 'companies', 'create')
  }
  const isDeposit = existing?.type === 'Deposit'
  const type = existing?.type || input.type || (company.status === 'Pending' ? 'Subscription' : 'Renewal')
  check(
    isDeposit || ['Subscription', 'Renewal', 'Onboarding', 'Other'].includes(type),
    'Select a valid bill type.',
  )
  const subscription = isDeposit
    ? existing.expected
    : number(input.subscription ?? existing?.expected ?? company.price, 'subscription amount')
  const onboarding = isDeposit ? 0 : number(input.onboarding ?? 0, 'onboarding fee')
  const appliesTo = input.appliesTo || config.appliesTo
  check(['Subscription', 'Onboarding', 'Both'].includes(appliesTo), 'Select a discount category.')
  const hours = number(input.hours ?? config.hours, 'offer duration', 0, 8760)
  const days = number(input.days ?? config.days, 'link validity', 1, 365, true)
  let percent = isDeposit ? 0 : number(input.percent ?? 0, 'discount', 0, 100)
  const tax = isDeposit ? 0 : number(input.tax ?? settings.pricing.tax, 'tax rate', 0, 100)
  const raw = token()
  const link = {
    id: store.next('LNK-'),
    url: '/?token=' + raw,
    hash: digest(raw),
    companyId,
    partnerId,
    status: 'Generated',
    type,
    kind,
    onboarding,
    subscription,
    tax,
    percent,
    appliesTo,
    hours,
    expiresAt: future(days),
    offerEndsAt: future(hours / 24),
    createdAt: now(),
  }
  // Creating a link and overriding prices are independent permissions.
  if (!can(user, 'payments', 'price')) {
    const newAccount = !existing && company?.status === 'Pending'
    const fee = newAccount
      ? company.employees >= 50
        ? settings.pricing.largeOnboarding
        : settings.pricing.onboarding
      : 0
    const standardOffer =
      newAccount && percent === config.percent && appliesTo === config.appliesTo && hours === config.hours
    check(
      subscription === (existing?.expected ?? company.price) &&
        onboarding === fee &&
        (!percent || standardOffer) &&
        tax === (existing ? 0 : settings.pricing.tax) &&
        type === (existing?.type || (newAccount ? 'Subscription' : 'Renewal')),
      'An administrator must approve these custom charges.',
      403,
    )
  }
  const rewards = type === 'Renewal' && input.useReferral ? rewardsFor(store, company, settings) : []
  if (input.useReferral) check(rewards.length, 'No eligible referral rewards are available.')
  if (rewards.length) {
    const reserved = store.links
      .list('WHERE companyId=?', company.id)
      .some(
        (l) =>
          l.rewardIds?.length &&
          l.paymentId !== input.paymentId &&
          !['Disabled', 'Verified', 'Activated'].includes(l.status) &&
          (Date.parse(l.offerEndsAt) > Date.now() || l.status === 'Payment Submitted'),
      )
    check(
      !reserved,
      'An open invoice already uses referral credits. Complete or disable that link first.',
      409,
    )
    check(
      !percent && appliesTo !== 'Onboarding',
      'Use a subscription discount without another offer to apply referral rewards.',
    )
    const award = settings.referral.accumulate ? rewards : rewards.slice(0, 1)
    link.rewardIds = award.map((r) => r.id)
    link.percent = Math.min(settings.referral.maximum, sum(award, 'percent'))
    link.offerEndsAt = link.expiresAt
  }
  const quote = calculate(link)
  check(quote.expected > 0, 'The total payable must be greater than zero.')
  const values = {
    ...quote,
    onboarding,
    subscription,
    tax,
    appliesTo,
    percent: link.percent,
    companyId,
    partnerId,
    type,
    due: date(days),
    status: 'Unpaid',
    date: date(),
    linkId: link.id,
  }
  if (existing) {
    for (const row of store.links.list('WHERE paymentId=?', existing.id))
      store.links.put({ ...row, status: 'Disabled' })
  }
  if (kind === 'Registration') {
    for (const row of store.links.list(
      "WHERE companyId=? AND json_extract(data,'$.kind')='Registration'",
      company.id,
    ))
      store.links.put({ ...row, status: 'Disabled' })
  }
  const payment = existing ? store.payments.put({ ...existing, ...values }) : bill(store, values)
  link.paymentId = payment.id
  store.links.put(link)
  ctx.log(
    kind + ' link generated',
    (company?.name || partnerId) + ' · ' + currency(payment.expected),
    idsOf(payment),
  )
  const { hash, ...record } = link
  return { record, payment }
}
export function updateLink(ctx, { id, operation, days = 7 }) {
  const { user, store } = ctx
  const l = store.links.get(id)
  check(l, 'Link not found.', 404)
  if (ctx.link) {
    check(
      l.id === ctx.link.id &&
        operation === 'complete' &&
        l.kind === 'Registration' &&
        ['Opened', 'Sent', 'Generated'].includes(l.status),
      'This link cannot be changed.',
      403,
    )
  } else {
    requireRight(user, 'payments', 'create')
    check(!user.companyId, 'Only administrators can modify a link.', 403)
    target(ctx, l)
  }
  check(!['Disabled', 'Verified', 'Activated'].includes(l.status), 'This link has already been closed.')
  const changes = {
    extend: () => ({
      expiresAt: new Date(
        Math.max(Date.now(), Date.parse(l.expiresAt)) + day * number(days, 'days', 1, 365, true),
      ).toISOString(),
    }),
    disable: () => ({ status: 'Disabled' }),
    sent: () => ({ status: ['Generated', 'Sent'].includes(l.status) ? 'Sent' : l.status, sentAt: now() }),
    complete: () => ({ status: 'Form Completed', completedAt: now() }),
  }
  check(Object.hasOwn(changes, operation), 'Unknown link action.')
  const { hash, ...record } = store.links.put({ ...l, ...changes[operation]() })
  ctx.log(
    'Link ' +
      { extend: 'extended', disable: 'disabled', sent: 'marked sent', complete: 'completed' }[operation],
    l.id,
    pick(l, ['companyId', 'partnerId', 'paymentId']),
  )
  return { record }
}
function uniqueUtr(store, value, id) {
  const utr = string(value, 'transaction reference', 64).toUpperCase()
  check(/^[A-Z0-9_-]{4,64}$/.test(utr), 'Enter a valid transaction reference using letters and numbers.')
  const duplicate = store
    .query(
      `SELECT id FROM payments WHERE utr=? AND id<>? UNION ALL SELECT id FROM transactions WHERE utr=? AND id<>?`,
    )
    .get(utr, id, utr, id)
  check(!duplicate, 'This UTR is already recorded. Check your transaction reference.', 409)
  return utr
}
export function submit(ctx, input) {
  const { store, user, link } = ctx
  const p = store.payments.get(input.id)
  check(p, 'Payment not found.', 404)
  if (link) {
    check(
      p.id === link.paymentId &&
        (link.kind !== 'Registration' || ['Form Completed', 'Payment Submitted'].includes(link.status)),
      'Complete registration before submitting proof.',
      403,
    )
  } else {
    requireRight(user, 'payments', 'create')
    target(ctx, p)
  }
  check(billable.includes(p.status) && p.status !== 'Unbilled', 'This payment is not awaiting proof.', 409)
  check(
    input.proof?.id &&
      input.proof.url === '/api/file/' + input.proof.id &&
      store.query('SELECT id FROM files WHERE id=? AND owner=?').get(input.proof.id, user.id),
    'Upload your payment screenshot.',
  )
  const amount = number(input.amount, 'paid amount', 0.01)
  const paymentDate = calendarDate(input.date, 'payment date')
  check(paymentDate <= date(), 'The payment date cannot be in the future.')
  const utr = uniqueUtr(store, input.utr, p.id)
  const activeLink = store.links.get(p.linkId)
  const quote = activeLink && activeLink.status !== 'Disabled' ? calculate(activeLink) : {}
  const history = [
    ...(p.history || []),
    {
      status: 'Pending',
      actor: user.name,
      createdAt: now(),
      amount,
      utr,
      proof: input.proof,
      remarks: input.remarks,
    },
  ]
  const record = store.payments.put({
    ...p,
    ...quote,
    amount,
    date: paymentDate,
    utr,
    history,
    mode: input.mode || 'UPI',
    proof: input.proof,
    status: 'Pending',
    remarks: input.remarks || '',
    submittedAt: now(),
  })
  if (activeLink && activeLink.status !== 'Disabled')
    store.links.put({ ...activeLink, status: 'Payment Submitted' })
  const ids = idsOf(record),
    name = target(ctx, record).name
  ctx.log('Payment proof submitted', name + ' · ' + currency(amount), ids)
  ctx.notify(
    'Payments',
    'Payment awaiting verification',
    name + ' submitted ' + currency(amount) + '.',
    ids,
    'high',
  )
  return { record: link ? pick(record, ['id', 'status', 'amount', 'date', 'expected']) : record }
}
function credit(ctx, type, p, partnerId, amount) {
  if (amount <= 0) return
  ctx.store.transactions.put({
    id: ctx.store.next('TX-', 6),
    partnerId,
    type,
    paymentId: p.id,
    status: 'Completed',
    createdAt: now(),
    amount,
  })
}
function shareOf(p, partner) {
  if (!partner) return 0
  const rates = partner.shares || {}
  const split = (part) => (rates[part] ?? partner.share) / 100
  if (p.onboarding > 0 && p.subscription > 0) {
    const on = p.onboarding - (p.appliesTo === 'Onboarding' ? p.discount : 0)
    const sub = p.subscription - (p.appliesTo === 'Subscription' ? p.discount : 0)
    return money((p.amount * (on * split('Onboarding') + sub * split(p.type))) / (on + sub))
  }
  return money(p.amount * split(p.onboarding > 0 ? 'Onboarding' : p.type))
}
function reward(ctx, company, p) {
  const { store, settings } = ctx
  const r = store.referrals.list('WHERE referredId=?', company.id)[0]
  if (!r || r.status !== 'Pending') return
  const verified = store.payments.list("WHERE companyId=? AND status='Verified'", company.id)
  const amount = sum(verified.filter((b) => b.id === p.id || b.id === p.originalId))
  if (amount < settings.referral.minimum) return
  const referrer = store.companies.get(r.companyId)
  const percent = Math.min(settings.referral.percent, settings.referral.maximum)
  store.referrals.put({
    ...r,
    status: 'Earned',
    percent,
    amount: money((referrer.price * percent) / 100),
    paymentId: p.id,
    earnedAt: now(),
    expires: date(settings.referral.days),
  })
  ctx.notify(
    'Referrals',
    'Referral reward earned',
    referrer.name + ' earned a ' + percent + '% renewal discount.',
    { companyId: r.companyId },
  )
  ctx.log('Referral credited', referrer.name + ' · ' + percent + '%', { companyId: r.companyId })
}
function extend(company, activation = false) {
  const frequency =
    { Monthly: 1, Quarterly: 3, 'Half-yearly': 6, 'Half-Yearly': 6, Yearly: 12 }[company.frequency] || 1
  const base = !activation && company.expiry > date() ? company.expiry : date()
  const unlock = company.status === 'Locked' && company.lockedForPayment
  return {
    ...company,
    expiry: addMonths(base, frequency),
    status: activation || unlock || company.status === 'Trial' ? 'Active' : company.status,
    ...(activation ? { activatedAt: now() } : {}),
    ...(unlock ? { lockedForPayment: false } : {}),
  }
}
export function waive(ctx, { id, reason }) {
  const { store, user } = ctx
  requireRight(user, 'payments', 'approve')
  const p = store.payments.get(id)
  check(
    p?.type === 'Renewal' && ['Unpaid', 'Unbilled'].includes(p.status),
    'Only unpaid or unbilled renewals can be waived.',
    409,
  )
  const company = scoped(ctx, 'companies', p.companyId)
  const remarks = string(reason, 'waiver reason', 1000)
  const stamp = now()
  const history = [...(p.history || []), { status: 'Waived', actor: user.name, createdAt: stamp, remarks }]
  const record = store.payments.put({
    ...p,
    history,
    originalExpected: p.expected,
    expected: 0,
    status: 'Waived',
    waivedAt: stamp,
    waivedBy: user.name,
    reason: remarks,
  })
  for (const link of store.links.list('WHERE paymentId=?', p.id))
    store.links.put({ ...link, status: 'Disabled' })
  store.companies.put(extend(company))
  ctx.log('Renewal waived', company.name + ' · ' + currency(p.expected) + ' · ' + remarks, idsOf(p))
  ctx.notify('Renewals', 'Renewal waived', company.name + ' · ' + remarks, idsOf(p))
  return { record }
}
export function verify(ctx, input) {
  const { store, user } = ctx
  requireRight(user, 'payments', 'approve')
  const { decision, remarks = '', confirmed } = input
  const p = store.payments.get(input.id)
  check(p && p.status === 'Pending', 'This payment is no longer awaiting verification.', 409)
  const entity = target(ctx, p)
  check(
    ['Verified', 'Partial', 'Proof requested', 'Rejected'].includes(decision),
    'Select a verification decision.',
  )
  const ids = idsOf(p),
    stamp = now()
  const history = [...(p.history || []), { status: decision, actor: user.name, createdAt: stamp, remarks }]
  const partial = decision === 'Partial'
  if (decision !== 'Verified' && !partial) {
    const record = store.payments.put({ ...p, status: decision, history, reviewRemarks: remarks })
    ctx.log('Payment review · ' + decision, entity.name + ' · ' + remarks, ids)
    ctx.notify('Payments', 'Payment review · ' + decision, entity.name + ' · ' + remarks, ids, 'medium')
    return { record }
  }
  check(confirmed === true, 'Confirm the receipt against actual bank records before approval.')
  check(
    partial ? p.amount < p.expected : p.amount === p.expected,
    'Review the expected and received amounts. Use partial payment only for a smaller receipt.',
  )
  check(p.utr && p.amount > 0 && p.proof, 'A payment reference and proof are required.')
  const isDeposit = p.type === 'Deposit'
  const partner = entity.partnerId ? store.partners.get(entity.partnerId) : null
  const prior = p.originalId ? store.payments.get(p.originalId) : null
  const partnerShare = isDeposit ? 0 : shareOf(prior ? { ...prior, amount: p.amount } : p, partner)
  const record = store.payments.put({
    ...p,
    status: 'Verified',
    expected: partial ? p.amount : p.expected,
    originalExpected: p.expected,
    history,
    partial,
    verifiedAt: stamp,
    verifiedBy: user.name,
    receipt: store.next((ctx.settings.payment.receiptPrefix || 'CR-RC') + '-', 6),
    reviewRemarks: remarks,
    partnerShare,
    creatonsShare: isDeposit ? 0 : money(p.amount - partnerShare),
  })
  const response = { record }
  const link = store.links.get(p.linkId)
  const firstPayment = p.originalId ? store.payments.get(p.originalId) : p
  const referralLink = p.originalId ? store.links.get(firstPayment.linkId) : link
  if (isDeposit) credit(ctx, 'Deposit', p, p.partnerId, p.amount)
  if (partnerShare) credit(ctx, 'Earning', p, partner.id, partnerShare)
  if (partial) {
    response.balance = bill(store, {
      type: p.type,
      companyId: p.companyId,
      partnerId: p.partnerId,
      expected: money(p.expected - p.amount),
      due: p.due,
      originalId: p.originalId || p.id,
    })
  } else {
    let activation = entity.status === 'Pending'
    if (isDeposit) {
      store.partners.put({ ...entity, status: 'Active', activatedAt: stamp })
    } else {
      if (p.type !== 'Other') {
        store.companies.put(extend(entity, activation))
      }
      reward(ctx, entity, p)
      if (referralLink?.rewardIds && firstPayment.discount > 0)
        for (const id of referralLink.rewardIds) {
          const r = store.referrals.get(id)
          check(r && r.status === 'Earned', 'The referral credit has already been used.')
          store.referrals.put({ ...r, status: 'Redeemed', redeemedAt: stamp, redeemedBy: p.id })
        }
    }
    if (activation && p.type !== 'Other') {
      ctx.log((isDeposit ? 'Partner' : 'Company') + ' activated', entity.name, ids)
      ctx.notify(
        isDeposit ? 'White Labels' : 'Companies',
        'Account activated',
        entity.name + ' can now set up access.',
        ids,
      )
      if (entity.email && !store.admins.list('WHERE email=?', entity.email).length) {
        const credentials = resetLink(ctx, entity.id, true)
        if (can(user, isDeposit ? 'partners' : 'companies', 'reset')) Object.assign(response, credentials)
      }
    }
  }
  if (link && link.status !== 'Disabled')
    store.links.put({ ...link, status: partial ? 'Verified' : 'Activated' })
  ctx.log(
    partial ? 'Partial payment verified' : 'Payment verified',
    entity.name + ' · ' + currency(record.amount),
    ids,
  )
  ctx.notify('Payments', 'Payment verified', entity.name + ' · ' + currency(record.amount), ids)
  return response
}

export function wallet(ctx, input) {
  const { user, store } = ctx
  const previous = input.id ? store.transactions.get(input.id) : undefined
  if (input.id) check(previous, 'Transaction not found.', 404)
  const type = previous?.type || input.type
  check(['Settlement', 'Refund'].includes(type), 'Select a settlement or deposit refund.')
  requireRight(user, 'wallets', type === 'Refund' ? 'refund' : 'settle')
  const partner = scoped(ctx, 'partners', previous?.partnerId || input.partnerId)
  const rows = store.transactions.list('WHERE partnerId=?', partner.id)
  const refund = type === 'Refund',
    status = input.status
  const amount = number(previous?.amount ?? input.amount, 'amount', 0.01)
  if (status !== 'Rejected') {
    check(
      partner.status !== 'Suspended' &&
        !(partner.status === 'Hold' && partner.restrictions?.includes('settlements')),
      'Settlement processing is restricted for this partner.',
    )
    const balance = sum(
      rows.filter((t) => t.type === (refund ? 'Deposit' : 'Earning') && t.status === 'Completed'),
    )
    const used = sum(rows.filter((t) => t.type === type && t.status !== 'Rejected' && t.id !== previous?.id))
    check(money(balance - used) >= amount, 'This amount exceeds the available balance.')
  }
  if (previous && status === 'Approved') requireRight(user, 'wallets', 'approve')
  const legal =
    previous?.status === 'Approved'
      ? ['Completed', 'Rejected']
      : previous?.status === 'Pending'
        ? ['Approved', 'Rejected']
        : previous
          ? []
          : ['Pending']
  check(legal.includes(status), 'This transaction is no longer eligible for this action.', 409)
  const next = {
    ...previous,
    id: previous?.id || store.next('TX-', 6),
    createdAt: previous?.createdAt || now(),
    status,
    type,
    amount,
    partnerId: partner.id,
    remarks: input.remarks || '',
    actor: user.name,
  }
  if (status === 'Rejected') next.reason = string(input.reason || input.remarks, 'reason')
  if (status === 'Approved') next.approvedAt = now()
  if (status === 'Completed') {
    next.completedAt = now()
    next.utr = uniqueUtr(store, input.utr, next.id)
    next.proof = input.proof
  }
  ctx.log(type + ' · ' + status, partner.name + ' · ' + currency(amount), { partnerId: partner.id })
  return { record: store.transactions.put(next) }
}
