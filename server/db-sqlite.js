const crypto = require('crypto');
const path = require('path');
const sqlite = require('node:sqlite');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'relay.db');
const db = new sqlite.DatabaseSync(DB_PATH);

function initDb() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'pending',
      owner_key TEXT NOT NULL DEFAULT '',
      claimed_at TEXT,
      returned_at TEXT,
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE IF NOT EXISTS claims (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      request_key TEXT NOT NULL UNIQUE,
      code_id INTEGER NOT NULL,
      result TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor TEXT NOT NULL DEFAULT 'admin',
      action TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
    CREATE INDEX IF NOT EXISTS idx_codes_status ON codes(status);
    CREATE INDEX IF NOT EXISTS idx_claims_request_key ON claims(request_key);
  `);
}

initDb();

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 32);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  const candidate = crypto.scryptSync(password, Buffer.from(salt, 'hex'), 32);
  return crypto.timingSafeEqual(candidate, Buffer.from(hash, 'hex'));
}

function overview() {
  const pending = db.prepare("SELECT COUNT(*) AS n FROM codes WHERE status='pending'").get().n;
  const claimed = db.prepare("SELECT COUNT(*) AS n FROM codes WHERE status='claimed'").get().n;
  const returned = db.prepare("SELECT COUNT(*) AS n FROM codes WHERE status='returned'").get().n;
  const disabled = db.prepare("SELECT COUNT(*) AS n FROM codes WHERE status='disabled'").get().n;
  return { pending, claimed, returned, disabled };
}

function listPending() {
  return db.prepare('SELECT id, code, status, note, created_at FROM codes WHERE status=\'pending\' ORDER BY id ASC').all();
}

function listAll() {
  return db.prepare('SELECT id, code, status, owner_key, claimed_at, returned_at, note, created_at FROM codes ORDER BY id DESC').all();
}

function findClaim(requestKey) {
  return db.prepare(`
    SELECT c.id, c.code, c.status, cl.result
    FROM claims cl
    JOIN codes c ON c.id = cl.code_id
    WHERE cl.request_key = ?
  `).get(requestKey);
}

function claimNext(ownerKey, requestKey) {
  const row = db.prepare("SELECT id, code FROM codes WHERE status='pending' ORDER BY id ASC LIMIT 1").get();
  if (!row) return { ok: false, status: 'empty' };

  const upd = db.prepare(`
    UPDATE codes
    SET status='claimed', owner_key=?, claimed_at=datetime('now','localtime')
    WHERE id=? AND status='pending'
  `).run(ownerKey, row.id);

  if (upd.changes === 0) return { ok: false, status: 'conflict' };

  db.prepare('INSERT INTO claims(request_key, code_id, result) VALUES(?,?,?)')
    .run(requestKey, row.id, 'claimed');

  return { ok: true, code: row.code, status: 'claimed' };
}

function addReturnedCode({ code, ownerKey, note }) {
  const dup = db.prepare('SELECT id FROM codes WHERE code=?').get(code);
  if (dup) return { ok: false, reason: 'duplicate' };
  db.prepare(`
    INSERT INTO codes(code, status, owner_key, note, created_at)
    VALUES(?, 'pending', ?, ?, datetime('now','localtime'))
  `).run(code, ownerKey, note || '');
  return { ok: true };
}

function addCodes(codes, note) {
  const ins = db.prepare("INSERT OR IGNORE INTO codes(code, status, note) VALUES(?, 'pending', ?)");
  let added = 0;
  for (const code of codes) added += ins.run(code, note || '').changes;
  return added;
}

function disableCode(id) {
  db.prepare("UPDATE codes SET status='disabled' WHERE id=?").run(Number(id));
}

function createSession(expiresAt) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions(token, expires_at) VALUES(?,?)').run(token, expiresAt);
  return token;
}

function getSession(token) {
  const row = db.prepare('SELECT token, expires_at FROM sessions WHERE token=?').get(token);
  if (!row || row.expires_at <= Date.now()) return null;
  return row;
}

function deleteExpiredSessions() {
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
}

function audit(actor, action, detail) {
  db.prepare('INSERT INTO audit_logs(actor, action, detail) VALUES(?,?,?)').run(actor, action, detail || '');
}

module.exports = {
  db,
  hashPassword,
  verifyPassword,
  overview,
  listPending,
  listAll,
  findClaim,
  claimNext,
  addReturnedCode,
  addCodes,
  disableCode,
  createSession,
  getSession,
  deleteExpiredSessions,
  audit,
};
