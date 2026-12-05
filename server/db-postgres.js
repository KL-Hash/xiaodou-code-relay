const crypto = require('crypto');
const { Pool } = require('pg');
const { DATABASE_URL } = require('./config');

const pool = new Pool({
  connectionString: DATABASE_URL,
  max: Number(process.env.PG_POOL_MAX || 10),
  ssl: DATABASE_URL.includes('sslmode=require') ? { rejectUnauthorized: true } : false,
});

const ready = initDb();

async function readyQuery(...args) {
  await ready;
  return pool.query(...args);
}

function initDb() {
  return pool.query(`
    CREATE TABLE IF NOT EXISTS codes (
      id SERIAL PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'pending',
      owner_key TEXT NOT NULL DEFAULT '',
      claimed_at TIMESTAMPTZ,
      returned_at TIMESTAMPTZ,
      note TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS claims (
      id SERIAL PRIMARY KEY,
      request_key TEXT NOT NULL UNIQUE,
      code_id INTEGER NOT NULL REFERENCES codes(id),
      result TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      expires_at BIGINT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS audit_logs (
      id SERIAL PRIMARY KEY,
      actor TEXT NOT NULL DEFAULT 'admin',
      action TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS idx_codes_status ON codes(status);
    CREATE INDEX IF NOT EXISTS idx_claims_request_key ON claims(request_key);
  `);
}

initDb().catch((error) => {
  console.error('PostgreSQL 初始化失败：', error.message);
  process.exit(1);
});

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

async function overview() {
  const result = await readyQuery(`
    SELECT
      COUNT(*) FILTER (WHERE status='pending') AS pending,
      COUNT(*) FILTER (WHERE status='claimed') AS claimed,
      COUNT(*) FILTER (WHERE status='returned') AS returned,
      COUNT(*) FILTER (WHERE status='disabled') AS disabled
    FROM codes
  `);
  const row = result.rows[0];
  return {
    pending: Number(row.pending),
    claimed: Number(row.claimed),
    returned: Number(row.returned),
    disabled: Number(row.disabled),
  };
}

async function listPending() {
  const result = await readyQuery(
    'SELECT id, code, status, note, created_at FROM codes WHERE status=$1 ORDER BY id ASC',
    ['pending'],
  );
  return result.rows;
}

async function listAll() {
  const result = await readyQuery(
    'SELECT id, code, status, owner_key, claimed_at, returned_at, note, created_at FROM codes ORDER BY id DESC',
  );
  return result.rows;
}

async function findClaim(requestKey) {
  const result = await readyQuery(`
    SELECT c.id, c.code, c.status, cl.result
    FROM claims cl
    JOIN codes c ON c.id = cl.code_id
    WHERE cl.request_key = $1
  `, [requestKey]);
  return result.rows[0] || null;
}

async function claimNext(ownerKey, requestKey) {
  await ready;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query(
      'SELECT id, code FROM codes WHERE status=$1 ORDER BY id LIMIT 1 FOR UPDATE',
      ['pending'],
    );
    const row = found.rows[0];
    if (!row) {
      await client.query('COMMIT');
      return { ok: false, status: 'empty' };
    }

    const upd = await client.query(
      `UPDATE codes
       SET status='claimed', owner_key=$1, claimed_at=now()
       WHERE id=$2 AND status='pending'`,
      [ownerKey, row.id],
    );

    if (upd.rowCount === 0) {
      await client.query('COMMIT');
      return { ok: false, status: 'conflict' };
    }

    await client.query(
      'INSERT INTO claims(request_key, code_id, result) VALUES($1,$2,$3)',
      [requestKey, row.id, 'claimed'],
    );
    await client.query('COMMIT');
    return { ok: true, code: row.code, status: 'claimed' };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function addReturnedCode({ code, ownerKey, note }) {
  const dup = await readyQuery('SELECT id FROM codes WHERE code=$1', [code]);
  if (dup.rows.length) return { ok: false, reason: 'duplicate' };
  await readyQuery(
    `INSERT INTO codes(code, status, owner_key, note, created_at)
     VALUES($1, 'pending', $2, $3, now())`,
    [code, ownerKey, note || ''],
  );
  return { ok: true };
}

async function addCodes(codes, note) {
  let added = 0;
  for (const code of codes) {
    const result = await readyQuery(
      'INSERT INTO codes(code, status, note) VALUES($1, $2, $3) ON CONFLICT (code) DO NOTHING',
      [code, 'pending', note || ''],
    );
    added += result.rowCount;
  }
  return added;
}

async function disableCode(id) {
  await readyQuery("UPDATE codes SET status='disabled' WHERE id=$1", [Number(id)]);
}

async function createSession(expiresAt) {
  const token = crypto.randomBytes(32).toString('hex');
  await readyQuery('INSERT INTO sessions(token, expires_at) VALUES($1,$2)', [token, expiresAt]);
  return token;
}

async function getSession(token) {
  const result = await readyQuery('SELECT token, expires_at FROM sessions WHERE token=$1', [token]);
  const row = result.rows[0];
  if (!row || Number(row.expires_at) <= Date.now()) return null;
  return row;
}

async function deleteExpiredSessions() {
  await readyQuery('DELETE FROM sessions WHERE expires_at <= $1', [Date.now()]);
}

async function audit(actor, action, detail) {
  await readyQuery(
    'INSERT INTO audit_logs(actor, action, detail) VALUES($1,$2,$3)',
    [actor, action, detail || ''],
  );
}

module.exports = {
  pool,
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
