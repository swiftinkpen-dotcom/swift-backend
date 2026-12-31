import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { check } from './utils.js'

const schema = {
  // JSON holds the evolving onboarding and checklist fields. Stored generated
  // columns give relationships, uniqueness and indexed tenant lookups in SQL.
  partners: { status: '' },
  companies: { partnerId: 'REFERENCES partners(id)', status: '', state: '', referralCode: 'UNIQUE' },
  admins: {
    email: 'UNIQUE NOT NULL',
    companyId: 'REFERENCES companies(id)',
    partnerId: 'REFERENCES partners(id)',
  },
  payments: {
    companyId: 'REFERENCES companies(id)',
    partnerId: 'REFERENCES partners(id)',
    status: '',
    utr: 'UNIQUE',
    receipt: 'UNIQUE',
  },
  transactions: {
    partnerId: 'NOT NULL REFERENCES partners(id)',
    paymentId: 'REFERENCES payments(id)',
    utr: 'UNIQUE',
  },
  referrals: {
    companyId: 'NOT NULL REFERENCES companies(id)',
    referredId: 'UNIQUE NOT NULL REFERENCES companies(id)',
  },
  documents: { companyId: 'NOT NULL REFERENCES companies(id)' },
  links: {
    companyId: 'REFERENCES companies(id)',
    partnerId: 'REFERENCES partners(id)',
    paymentId: 'REFERENCES payments(id)',
    hash: 'UNIQUE NOT NULL',
  },
  notifications: {
    companyId: 'REFERENCES companies(id)',
    partnerId: 'REFERENCES partners(id)',
    paymentId: 'REFERENCES payments(id)',
  },
  logs: {
    companyId: 'REFERENCES companies(id)',
    partnerId: 'REFERENCES partners(id)',
    paymentId: 'REFERENCES payments(id)',
  },
  drafts: { owner: '' },
  settings: {},
  offers: {},
  history: {},
}

export function openStore(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(path)
  db.exec(`PRAGMA foreign_keys=ON;
    PRAGMA busy_timeout=5000;
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS sequences(prefix TEXT PRIMARY KEY, counter INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `)
  for (const [name, columns] of Object.entries(schema)) {
    const keys = Object.entries(columns).map(
      ([key, constraint]) =>
        `, ${key} TEXT GENERATED ALWAYS AS (nullif(json_extract(data, '$.${key}'), '')) STORED ${constraint}`,
    )
    db.exec(`CREATE TABLE IF NOT EXISTS ${name} (
      id TEXT PRIMARY KEY NOT NULL,
      data TEXT NOT NULL CHECK (json_valid(data) AND json_extract(data,'$.id') IS id)
      ${keys.join('')}
    );`)
    for (const key of Object.keys(columns)) {
      db.exec(`CREATE INDEX IF NOT EXISTS ${name}_${key} ON ${name}(${key});`)
    }
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS credentials(
      userId TEXT PRIMARY KEY NOT NULL REFERENCES admins(id),
      password TEXT, secret TEXT, pendingSecret TEXT, lastCodeAt INTEGER
    );
    CREATE TABLE IF NOT EXISTS sessions(
      hash TEXT PRIMARY KEY, userId TEXT NOT NULL REFERENCES admins(id), expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS resetTokens(
      hash TEXT PRIMARY KEY, userId TEXT NOT NULL UNIQUE REFERENCES admins(id), expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS files(
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, bytes BLOB NOT NULL,
      createdAt TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS notificationStates(
      notificationId TEXT NOT NULL REFERENCES notifications(id),
      adminId TEXT NOT NULL REFERENCES admins(id), data TEXT NOT NULL,
      PRIMARY KEY(notificationId, adminId)
    );
    CREATE TRIGGER IF NOT EXISTS immutable_logs_update BEFORE UPDATE ON logs
      BEGIN SELECT RAISE(ABORT,'Audit logs cannot be modified'); END;
    CREATE TRIGGER IF NOT EXISTS immutable_logs_delete BEFORE DELETE ON logs
      BEGIN SELECT RAISE(ABORT,'Audit logs cannot be deleted'); END;
  `)
  const statements = new Map()
  function query(sql) {
    if (!statements.has(sql)) statements.set(sql, db.prepare(sql))
    return statements.get(sql)
  }
  function records(name) {
    check(Object.hasOwn(schema, name), 'Unknown table.')
    const select = 'SELECT data FROM ' + name
    return {
      get(id) {
        if (typeof id !== 'string') return undefined
        const row = query(select + ' WHERE id=?').get(id)
        return row && JSON.parse(row.data)
      },
      list(where = '', ...args) {
        return query(select + ' ' + where + ' ORDER BY rowid DESC')
          .all(...args)
          .map((row) => JSON.parse(row.data))
      },
      put(row) {
        check(typeof row.id === 'string' && row.id.length, 'Missing record identifier.')
        query(
          `INSERT INTO ${name}(id,data) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data`,
        ).run(row.id, JSON.stringify(row))
        return row
      },
      remove(id) {
        query('DELETE FROM ' + name + ' WHERE id=?').run(id)
      },
    }
  }
  function next(prefix, width = 4) {
    const { counter } = query(
      'INSERT INTO sequences(prefix,counter) VALUES (?,1) ON CONFLICT(prefix) DO UPDATE SET counter=counter+1 RETURNING counter',
    ).get(prefix)
    return prefix + String(counter).padStart(width, '0')
  }
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  return {
    db,
    query,
    transaction,
    next,
    ...Object.fromEntries(Object.keys(schema).map((k) => [k, records(k)])),
  }
}
