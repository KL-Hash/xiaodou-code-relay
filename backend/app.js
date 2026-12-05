/**
 * 邀请码接力池 - 完整示例站点
 * 前端：/public/index.html（访客页），/public/admin.html（后台管理页）
 * 后端：Node.js + 内置 http，SQLite 存数据，零第三方依赖即可运行。
 *
 * 接口：
 *  GET  /api/overview        前端首页概览（剩余池数量、累计回填等）
 *  POST /api/claim           领取一个待领邀请码（原子占用，幂等）
 *  POST /api/return          回填自己的新邀请码到池中
 *  GET  /api/admin/login     后台登录（口令校验，返回简单会话标识）
 *  GET  /api/admin/codes     后台：码池列表与状态
 *  POST /api/admin/codes/add 后台：批量添加码
 *  POST /api/admin/codes/:id/remove 后台：下架/失效指定码
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Node 22+ 内置 node:sqlite，零第三方依赖
let db;
const DB_PATH = path.join(__dirname, '..', 'data', 'relay.db');

function initDb() {
  const nodeSqlite = require('node:sqlite');
  db = new nodeSqlite.DatabaseSync(DB_PATH);
  db.exec(`
    CREATE TABLE IF NOT EXISTS codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'pending', -- pending / claimed / returned / disabled
      owner_key TEXT NOT NULL DEFAULT '',
      claimed_at TEXT,
      returned_at TEXT,
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
    CREATE TABLE IF NOT EXISTS claims (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
    request_key TEXT NOT NULL,
    code_id INTEGER NOT NULL,
    result TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
    CREATE INDEX IF NOT EXISTS idx_codes_status ON codes(status);
    CREATE UNIQUE INDEX IF NOT EXISTS uq_request_key ON claims(request_key);
  `);
}

const PORT = Number(process.env.PORT || 8090);
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';
const SESSION_TTL = 1000 * 60 * 60 * 8;
const sessions = new Map();

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

function hashKey(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex');
}

function newSession() {
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, { expires: Date.now() + SESSION_TTL });
  return token;
}

function isAdmin(req) {
  const token = (req.headers['x-admin-token'] || '').toString();
  const s = sessions.get(token);
  return Boolean(s && s.expires > Date.now());
}

function publicFile(res, filePath) {
  const full = path.join(__dirname, '..', 'public', filePath);
  fs.readFile(full, (err, data) => {
    if (err) { json(res, 404, { error: '页面不存在' }); return; }
    const ext = path.extname(full).toLowerCase();
    const type = ext === '.html' ? 'text/html; charset=utf-8'
      : ext === '.css' ? 'text/css; charset=utf-8'
      : ext === '.js' ? 'application/javascript; charset=utf-8'
      : 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    res.end(data);
  });
}

function overview() {
  const pending = db.prepare("SELECT COUNT(*) AS n FROM codes WHERE status='pending'").get().n;
  const claimed = db.prepare("SELECT COUNT(*) AS n FROM codes WHERE status='claimed'").get().n;
  const returned = db.prepare("SELECT COUNT(*) AS n FROM codes WHERE status='returned'").get().n;
  const disabled = db.prepare("SELECT COUNT(*) AS n FROM codes WHERE status='disabled'").get().n;
  return { pending, claimed, returned, disabled };
}

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;

  if (p === '/' || p === '/index.html') return publicFile(res, 'index.html');
  if (p === '/admin' || p === '/admin.html') return publicFile(res, 'admin.html');

  if (p === '/api/overview' && req.method === 'GET') {
    return json(res, 200, overview());
  }

  if (p === '/api/claim' && req.method === 'POST') {
    const body = await readBody(req);
    const requestKey = hashKey(body.userKey || 'anonymous' + '::' + Date.now());
    const existing = db.prepare('SELECT * FROM claims WHERE request_key=?').get(requestKey);
    if (existing) {
      const code = db.prepare('SELECT code,status FROM codes WHERE id=?').get(existing.code_id);
      return json(res, 200, { repeated: true, code: code ? code.code : null, status: code ? code.status : null });
    }
    // 原子占用：条件更新 pending -> claimed，避免并发重复领取
    const row = db.prepare("SELECT id,code FROM codes WHERE status='pending' ORDER BY id ASC LIMIT 1").get();
    if (!row) return json(res, 409, { error: '码池暂时为空，请稍后再来或回填一个码' });
    const upd = db.prepare("UPDATE codes SET status='claimed', owner_key=?, claimed_at=datetime('now','localtime') WHERE id=? AND status='pending'")
      .run(hashKey(body.userKey || 'anonymous'), row.id);
    if (upd.changes === 0) return json(res, 409, { error: '该码刚被其他人领取，请重试' });
    db.prepare('INSERT INTO claims(request_key,code_id,result) VALUES(?,?,?)').run(requestKey, row.id, 'claimed');
    return json(res, 200, { code: row.code, status: 'claimed' });
  }

  if (p === '/api/return' && req.method === 'POST') {
    const body = await readBody(req);
    const code = String(body.code || '').trim();
    if (!/^[A-Za-z0-9_-]{4,32}$/.test(code)) return json(res, 400, { error: '邀请码格式不正确（4-32位字母、数字、下划线或短横线）' });
    const dup = db.prepare('SELECT id FROM codes WHERE code=?').get(code);
    if (dup) return json(res, 409, { error: '该码已在池中，请勿重复回填' });
    db.prepare("INSERT INTO codes(code,status,owner_key,note,created_at) VALUES(?,?,?,?,datetime('now','localtime'))")
      .run(code, 'pending', hashKey(body.userKey || 'anonymous'), String(body.note || ''));
    return json(res, 200, { ok: true, message: '回填成功，已进入待领池' });
  }

  if (p === '/api/admin/login' && req.method === 'POST') {
    const body = await readBody(req);
    if (String(body.password || '') !== ADMIN_PASSWORD) return json(res, 401, { error: '口令不正确' });
    const token = newSession();
    return json(res, 200, { token });
  }

  if (p.startsWith('/api/admin/')) {
    if (!isAdmin(req)) return json(res, 401, { error: '后台未登录' });

    if (p === '/api/admin/codes' && req.method === 'GET') {
      const rows = db.prepare('SELECT id,code,status,owner_key,claimed_at,returned_at,note,created_at FROM codes ORDER BY id DESC').all();
      return json(res, 200, { codes: rows, summary: overview() });
    }

    if (p === '/api/admin/codes/add' && req.method === 'POST') {
      const body = await readBody(req);
      const list = Array.isArray(body.codes) ? body.codes.map((x) => String(x).trim()).filter(Boolean) : [];
      if (!list.length) return json(res, 400, { error: '请填写要添加的邀请码' });
    const ins = db.prepare("INSERT OR IGNORE INTO codes(code,status,note) VALUES(?,?,?)");
      let added = 0;
      for (const c of list) { const r = ins.run(c, 'pending', String(body.note || '')); added += r.changes; }
      return json(res, 200, { ok: true, added });
    }

    const m = p.match(/^\/api\/admin\/codes\/(\d+)\/remove$/);
    if (m && req.method === 'POST') {
      db.prepare("UPDATE codes SET status='disabled' WHERE id=?").run(Number(m[1]));
      return json(res, 200, { ok: true });
    }
  }

  json(res, 404, { error: '接口不存在' });
}

initDb();
http.createServer(handle).listen(PORT, '0.0.0.0', () => {
  console.log(`Relay site running: http://127.0.0.1:${PORT}/  admin: http://127.0.0.1:${PORT}/admin`);
});
