import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const appDir = fileURLToPath(new URL('..', import.meta.url))

function parseEnvContent(text) {
  const out = {}
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const clean = line.startsWith('export ') ? line.slice(7).trim() : line
    const eq = clean.indexOf('=')
    if (eq <= 0) continue
    const key = clean.slice(0, eq).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
    let val = clean.slice(eq + 1).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1)
    } else {
      val = val.replace(/\s+#.*$/, '').trim()
    }
    out[key] = val
  }
  return out
}

export function loadUniversalEnv(target = process.env) {
  if (target.NODE_ENV === 'test' || target.CREATONS_DB === ':memory:') return target
  const file = resolve(appDir, '.env')
  if (!existsSync(file)) return target
  try {
    const parsed = parseEnvContent(readFileSync(file, 'utf8'))
    for (const [k, v] of Object.entries(parsed)) {
      if (target[k] === undefined || target[k] === '') target[k] = v
    }
  } catch {}
  return target
}
