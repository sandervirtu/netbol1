import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const filename = process.env.DATABASE || './data/portal.sqlite';
mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
export const db = new DatabaseSync(filename);
db.exec(`
  PRAGMA journal_mode=WAL;
  PRAGMA foreign_keys=ON;
  PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, password TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('admin','seller')),
    balance INTEGER NOT NULL DEFAULT 0 CHECK(balance >= 0)
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS plans (
    id TEXT PRIMARY KEY, price INTEGER NOT NULL CHECK(price > 0)
  );
  INSERT OR IGNORE INTO plans VALUES ('monthly', 60), ('annual', 500);
  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY, seller INTEGER NOT NULL REFERENCES users(id), plan TEXT NOT NULL REFERENCES plans(id),
    quantity INTEGER NOT NULL, total INTEGER NOT NULL, mode TEXT NOT NULL,
    status TEXT NOT NULL, created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS codes (
    code TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id), provider_key TEXT UNIQUE NOT NULL,
    activated INTEGER, claim_day TEXT, used INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS ledger (
    id TEXT PRIMARY KEY, seller INTEGER NOT NULL REFERENCES users(id), amount INTEGER NOT NULL,
    description TEXT NOT NULL, actor INTEGER NOT NULL REFERENCES users(id),
    created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
`);
export function transaction(work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
