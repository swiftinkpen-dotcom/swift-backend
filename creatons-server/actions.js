import { check, date, now } from './utils.js'
import { manageFactor, resetLink, superUser } from './auth.js'
import { createLink, refreshExpired, submit, updateLink, verify, waive, wallet } from './finance.js'
import { configure, save } from './records.js'
import { notificationFlag, state } from './state.js'

// Only an actual, authorized file object confers access. A text field
// containing a path must never be enough to attach another tenant's upload.
export function references(data, id) {
  return (
    data &&
    typeof data === 'object' &&
    ((data.id === id && data.url === '/api/file/' + id) ||
      Object.values(data).some((value) => references(value, id)))
  )
}
function validateInput(ctx, input) {
  let visible
  function inspect(value, depth = 0) {
    if (!value || typeof value !== 'object') return
    check(depth < 30, 'This request is too deeply nested.')
    for (const key of Object.keys(value)) {
      check(!['__proto__', 'prototype', 'constructor'].includes(key), 'Invalid property.')
      inspect(value[key], depth + 1)
    }
    if (value.url != null) {
      check(
        typeof value.id === 'string' && value.url === '/api/file/' + value.id,
        'Use a file uploaded to this portal.',
      )
      const row = ctx.store.query('SELECT owner,name FROM files WHERE id=?').get(value.id)
      if (row && row.owner !== ctx.user.id && !superUser(ctx.user)) visible ??= state(ctx)
      check(
        row && (row.owner === ctx.user.id || superUser(ctx.user) || references(visible, value.id)),
        'This upload is not available.',
        403,
      )
      value.name = row.name
    }
  }
  inspect(input)
}

export function action(ctx, input) {
  const { store, user, link } = ctx
  const { action: key, id } = input
  if (link) {
    check(
      ['submit', 'updateLink'].includes(key) ||
        (key === 'save' && ['companies', 'documents'].includes(input.entity)),
      'This link does not permit that action.',
      403,
    )
  }
  validateInput(ctx, input)
  switch (key) {
    case 'save':
      return save(ctx, input)
    case 'submit':
      return submit(ctx, input)
    case 'verify':
      return verify(ctx, input)
    case 'waive':
      return waive(ctx, input)
    case 'link':
      return createLink(ctx, input)
    case 'updateLink':
      return updateLink(ctx, input)
    case 'transaction':
      return wallet(ctx, input.record)
    case 'settings':
      return configure(ctx, input.patch)
    case 'resetLink':
      return resetLink(ctx, id)
    case 'enroll2fa':
    case 'confirm2fa':
    case 'disable2fa':
      return manageFactor(ctx, input)
    case 'revoke': {
      const admin = store.admins.get(id)
      check(admin && (superUser(user) || id === user.id), 'Administrator unavailable.', 403)
      store.query('DELETE FROM sessions WHERE userId=?').run(id)
      store.query('DELETE FROM resetTokens WHERE userId=?').run(id)
      ctx.log('Sessions revoked', admin.name)
      return { ok: true }
    }
    case 'deleteDraft': {
      const draft = store.drafts.get(id)
      check(draft?.owner === user.id, 'Draft not found.', 404)
      store.drafts.remove(id)
      return { ok: true }
    }
    case 'readAll': {
      for (const n of state(ctx).notifications) notificationFlag(ctx, n.id, { read: true })
      return { ok: true }
    }
    default:
      check(false, 'Unsupported action.')
  }
}

// Deferred schedules are evaluated on portal activity. One daily record per event
// avoids duplicate reminders across restarts and multiple active administrators.
export function maintenance(store) {
  refreshExpired(store)
  const today = date()
  const current = store.query("SELECT value FROM metadata WHERE key='day'").get()
  if (current?.value === today) return
  store.query("INSERT OR REPLACE INTO metadata VALUES ('day',?)").run(today)
  if (!current && store.query("SELECT value FROM metadata WHERE key='mode'").get().value === 'demo') return
  const settings = store.settings.get('system')
  const days = (expires) => Math.round((Date.parse(expires) - Date.parse(today)) / 86400000)
  const notify = (category, title, message, ids, priority = 'medium') =>
    store.notifications.put({
      id: store.next('NOT-'),
      createdAt: now(),
      category,
      title,
      message,
      read: false,
      archived: false,
      priority,
      ...ids,
    })
  const schedule = settings.renewal?.days || settings.pricing.reminders || [30, 15, 7, 3, 1, 0]
  for (const c of store.companies.list("WHERE status IN ('Active','Trial')")) {
    if (!c.expiry) continue
    const n = days(c.expiry)
    if ((Array.isArray(schedule) ? schedule : String(schedule).split(',').map(Number)).includes(n))
      notify(
        'Renewals',
        n ? 'Renewal upcoming' : 'Subscription expiring today',
        c.name + ' · ' + c.expiry,
        { companyId: c.id },
        n < 4 ? 'high' : 'medium',
      )
    if (n < -settings.pricing.grace && (settings.pricing.autoLock || settings.renewal?.autoLock)) {
      store.companies.put({
        ...c,
        status: 'Locked',
        reason: 'Past the payment grace period',
        lockedForPayment: true,
        statusAt: now(),
      })
      store.logs.put({
        id: store.next('LOG-'),
        createdAt: now(),
        actor: 'System',
        title: 'Account locked',
        message: c.name,
        companyId: c.id,
      })
      notify(
        'Renewals',
        'Subscription locked',
        c.name + ' exceeded its grace period.',
        { companyId: c.id },
        'high',
      )
    }
  }
  for (const d of store.documents.list()) {
    if (!d.expiry) continue
    const n = days(d.expiry)
    if (n === 0 || (Array.isArray(d.reminders) ? d.reminders : [90, 60, 30, 15, 7]).includes(n))
      notify(
        'Compliance',
        d.name + (n ? ' expiring soon' : ' expires today'),
        store.companies.get(d.companyId).name + ' · ' + d.expiry,
        { companyId: d.companyId },
        n <= 7 ? 'high' : 'medium',
      )
  }
  for (const p of store.partners.list("WHERE status='Active'")) {
    const schedule = p.schedule
    if (!schedule) continue
    const week = new Date(today).toLocaleString('en-US', { weekday: 'long', timeZone: 'UTC' })
    if (
      (schedule.frequency === 'Weekly' && schedule.day === week) ||
      (schedule.frequency === 'Monthly' && Number(schedule.day) === Number(today.slice(-2))) ||
      (schedule.frequency === 'Custom' && schedule.next === today)
    )
      notify('White Labels', 'Review partner settlement', p.name + ' has a scheduled settlement review.', {
        partnerId: p.id,
      })
  }
}
