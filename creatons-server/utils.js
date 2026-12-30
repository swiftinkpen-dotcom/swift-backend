import { randomBytes, createHash, scryptSync, timingSafeEqual } from 'node:crypto'

export const token = () => randomBytes(32).toString('base64url')
export const digest = (value) => createHash('sha256').update(value).digest('hex')
export function passwordHash(password, salt = token()) {
  return salt + ':' + scryptSync(password, salt, 64, { N: 32768, maxmem: 64 * 1024 * 1024 }).toString('hex')
}
export function matches(password, stored) {
  if (!stored || typeof password !== 'string' || password.length > 256) return false
  return timingSafeEqual(Buffer.from(passwordHash(password, stored.split(':')[0])), Buffer.from(stored))
}

export const now = () => new Date().toISOString()
export const day = 86400000
export const date = (offset = 0, from = Date.now()) =>
  new Date(new Date(from).valueOf() + offset * day + 19800000).toISOString().slice(0, 10)
export function addMonths(from, n) {
  const d = new Date(from)
  const originalDay = d.getUTCDate()
  d.setUTCDate(1)
  d.setUTCMonth(d.getUTCMonth() + n + 1, 0)
  d.setUTCDate(Math.min(d.getUTCDate(), originalDay))
  return date(0, d)
}
export const money = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100
export function check(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status, publicMessage: message })
}
export function number(value, label, lower = 0, upper = 1000000000, integer = false) {
  const num = Number(value)
  check(
    (typeof value === 'number' || (typeof value === 'string' && value.trim())) &&
      Number.isFinite(num) &&
      num >= lower &&
      num <= upper &&
      (!integer || Number.isInteger(num)),
    'Enter a valid ' + label + ' between ' + lower + ' and ' + upper + '.',
  )
  return integer ? num : money(num)
}
export function string(value, label, max = 200) {
  check(typeof value === 'string' && value.trim() && value.length <= max, 'Enter a valid ' + label + '.')
  return value.trim()
}
export function email(value) {
  const address = string(value, 'email address', 254).toLowerCase()
  check(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address), 'Enter a valid email address.')
  return address
}
export function calendarDate(value, label = 'date') {
  check(
    typeof value === 'string' &&
      /^\d{4}-\d\d-\d\d$/.test(value) &&
      !isNaN(Date.parse(value)) &&
      date(0, value) === value,
    'Enter a valid ' + label + '.',
  )
  return value
}
export function pick(object, keys) {
  return Object.fromEntries(keys.filter((key) => Object.hasOwn(object, key)).map((key) => [key, object[key]]))
}
