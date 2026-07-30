// Base de donnees locale (SQLite integre a Node, aucune dependance a installer).
// Tout reste dans data/chatmate.db, sur la machine. Rien n'est envoye ailleurs.

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DATA_DIR = join(ROOT, 'data');
mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(join(DATA_DIR, 'chatmate.db'));

db.exec(`
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS fans (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    handle        TEXT NOT NULL,
    display_name  TEXT DEFAULT '',
    notes         TEXT DEFAULT '',
    kinks         TEXT DEFAULT '',
    timezone      TEXT DEFAULT '',
    total_spent   REAL DEFAULT 0,
    blocked       INTEGER DEFAULT 0,
    block_reason  TEXT DEFAULT '',
    created_at    TEXT NOT NULL,
    last_activity TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS messages (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    fan_id     INTEGER NOT NULL REFERENCES fans(id) ON DELETE CASCADE,
    role       TEXT NOT NULL,           -- 'fan' | 'creator'
    content    TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_messages_fan ON messages(fan_id, id);

  CREATE TABLE IF NOT EXISTS purchases (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    fan_id     INTEGER NOT NULL REFERENCES fans(id) ON DELETE CASCADE,
    amount     REAL NOT NULL,
    label      TEXT DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_purchases_fan ON purchases(fan_id);

  CREATE TABLE IF NOT EXISTS media (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT NOT NULL,
    tags       TEXT DEFAULT '',
    price      REAL DEFAULT 0,
    notes      TEXT DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS media_sent (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    fan_id   INTEGER NOT NULL REFERENCES fans(id) ON DELETE CASCADE,
    media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
    price    REAL DEFAULT 0,
    sent_at  TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_media_sent_fan ON media_sent(fan_id);
`);

export const nowISO = () => new Date().toISOString();

/* ------------------------------- Reglages -------------------------------- */

export const DEFAULT_CONFIG = {
  personaName: '',
  tone: 'warm, teasing, playful. Short messages, loose punctuation, lowercase.',
  styleSamples: '',
  exampleConversations: '',
  hardLimits: '',
  forbiddenWords: [],
  priceList: '',
  currency: 'USD',
  whaleThreshold: 200,
  silentDays: 5,
  explicitness: 'direct',
  language: 'en',
  llmProvider: 'mock',
  llmBaseUrl: 'https://openrouter.ai/api/v1',
  llmModel: '',
  llmApiKey: ''
};

export function getConfig() {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get('config');
  if (!row) return { ...DEFAULT_CONFIG };
  try {
    return { ...DEFAULT_CONFIG, ...JSON.parse(row.value) };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveConfig(patch) {
  const merged = { ...getConfig(), ...patch };
  db.prepare(
    'INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run('config', JSON.stringify(merged));
  return merged;
}

/* --------------------------------- Fans ---------------------------------- */

export function listFans() {
  return db.prepare(`
    SELECT f.*,
           (SELECT COUNT(*) FROM messages m WHERE m.fan_id = f.id)  AS message_count,
           (SELECT COUNT(*) FROM purchases p WHERE p.fan_id = f.id) AS purchase_count,
           (SELECT m.role FROM messages m WHERE m.fan_id = f.id ORDER BY m.id DESC LIMIT 1) AS last_role,
           (SELECT m.content FROM messages m WHERE m.fan_id = f.id ORDER BY m.id DESC LIMIT 1) AS last_message
    FROM fans f
    ORDER BY f.last_activity DESC
  `).all();
}

export function getFan(id) {
  return db.prepare(`
    SELECT f.*,
           (SELECT COUNT(*) FROM messages m WHERE m.fan_id = f.id)  AS message_count,
           (SELECT COUNT(*) FROM purchases p WHERE p.fan_id = f.id) AS purchase_count
    FROM fans f WHERE f.id = ?
  `).get(id);
}

export function createFan({ handle, display_name = '', notes = '', kinks = '', timezone = '' }) {
  const ts = nowISO();
  const info = db.prepare(`
    INSERT INTO fans(handle, display_name, notes, kinks, timezone, created_at, last_activity)
    VALUES(?, ?, ?, ?, ?, ?, ?)
  `).run(handle, display_name, notes, kinks, timezone, ts, ts);
  return getFan(Number(info.lastInsertRowid));
}

const FAN_FIELDS = ['handle', 'display_name', 'notes', 'kinks', 'timezone', 'blocked', 'block_reason'];

export function updateFan(id, patch) {
  const keys = Object.keys(patch).filter((k) => FAN_FIELDS.includes(k));
  if (keys.length) {
    const sql = `UPDATE fans SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`;
    db.prepare(sql).run(...keys.map((k) => patch[k]), id);
  }
  return getFan(id);
}

export function deleteFan(id) {
  db.prepare('DELETE FROM media_sent WHERE fan_id = ?').run(id);
  db.prepare('DELETE FROM purchases WHERE fan_id = ?').run(id);
  db.prepare('DELETE FROM messages WHERE fan_id = ?').run(id);
  db.prepare('DELETE FROM fans WHERE id = ?').run(id);
}

function touchFan(fanId) {
  db.prepare('UPDATE fans SET last_activity = ? WHERE id = ?').run(nowISO(), fanId);
}

/* ------------------------------- Messages -------------------------------- */

export function listMessages(fanId, limit = 400) {
  return db.prepare(
    'SELECT * FROM messages WHERE fan_id = ? ORDER BY id DESC LIMIT ?'
  ).all(fanId, limit).reverse();
}

export function addMessage(fanId, role, content) {
  const info = db.prepare(
    'INSERT INTO messages(fan_id, role, content, created_at) VALUES(?, ?, ?, ?)'
  ).run(fanId, role, content, nowISO());
  touchFan(fanId);
  return db.prepare('SELECT * FROM messages WHERE id = ?').get(Number(info.lastInsertRowid));
}

export function deleteMessage(id) {
  db.prepare('DELETE FROM messages WHERE id = ?').run(id);
}

/* ------------------------------- Achats ---------------------------------- */

export function listPurchases(fanId) {
  return db.prepare('SELECT * FROM purchases WHERE fan_id = ? ORDER BY id DESC').all(fanId);
}

export function addPurchase(fanId, amount, label = '') {
  db.prepare(
    'INSERT INTO purchases(fan_id, amount, label, created_at) VALUES(?, ?, ?, ?)'
  ).run(fanId, amount, label, nowISO());
  db.prepare('UPDATE fans SET total_spent = total_spent + ? WHERE id = ?').run(amount, fanId);
  touchFan(fanId);
  return getFan(fanId);
}

/* -------------------------------- Medias --------------------------------- */

export function listMedia() {
  return db.prepare('SELECT * FROM media ORDER BY id DESC').all();
}

export function createMedia({ title, tags = '', price = 0, notes = '' }) {
  const info = db.prepare(
    'INSERT INTO media(title, tags, price, notes, created_at) VALUES(?, ?, ?, ?, ?)'
  ).run(title, tags, price, notes, nowISO());
  return db.prepare('SELECT * FROM media WHERE id = ?').get(Number(info.lastInsertRowid));
}

export function deleteMedia(id) {
  db.prepare('DELETE FROM media_sent WHERE media_id = ?').run(id);
  db.prepare('DELETE FROM media WHERE id = ?').run(id);
}

export function listMediaSent(fanId) {
  return db.prepare(`
    SELECT ms.*, m.title, m.tags
    FROM media_sent ms JOIN media m ON m.id = ms.media_id
    WHERE ms.fan_id = ? ORDER BY ms.id DESC
  `).all(fanId);
}

export function markMediaSent(fanId, mediaId, price = 0) {
  db.prepare(
    'INSERT INTO media_sent(fan_id, media_id, price, sent_at) VALUES(?, ?, ?, ?)'
  ).run(fanId, mediaId, price, nowISO());
  touchFan(fanId);
  return listMediaSent(fanId);
}
