const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');
const db = require('./db');

const PORT = config.PORT;
const SESSION_TTL = 1000 * 60 * 60 * 8;
const ALLOWED_ORIGIN = config.CORS_ORIGIN;
const ADMIN_PASSWORD = config.ADMIN_PASSWORD || 'admin123';
const passwordHash = db.hashPassword(ADMIN_PASSWORD);
const PUBLIC_DIR = path.join(__dirname, '..', 'production-public');
const RATE_WINDOW = 60 * 1000;
const RATE_LIMIT = 12;
const rateBuckets = new Map();

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 64 * 1024) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
    });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

function clientIp(req) {
  return (req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').toString().split(',')[0].trim();
}

function rateLimited(req) {
  const ip = clientIp(req);
  const now = Date.now();
  const bucket = rateBuckets.get(ip) || [];
  const recent = bucket.filter((t) => now - t < RATE_WINDOW);
  if (recent.length >= RATE_LIMIT) {
    rateBuckets.set(ip, recent);
    return true;
  }
  recent.push(now);
  rateBuckets.set(ip, recent);
  return false;
}

function applyCors(res) {
  res.setHeader('Access-Control-Allow-Origin', ALLOWED_ORIGIN);
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,X-Admin-Token');
}

async function requireAdmin(req, res) {
  await db.deleteExpiredSessions();
  const token = (req.headers['x-admin-token'] || '').toString();
  const session = await db.getSession(token);
  if (!session) {
    json(res, 401, { error: '后台未登录' });
    return false;
  }
  req.adminToken = token;
  return true;
}

function publicFile(res, fileName) {
  const full = path.join(PUBLIC_DIR, fileName);
  fs.readFile(full, (err, data) => {
    if (err) return json(res, 404, { error: '页面不存在' });
    const ext = path.extname(full).toLowerCase();
    const type = ext === '.html' ? 'text/html; charset=utf-8'
      : ext === '.css' ? 'text/css; charset=utf-8'
      : ext === '.js' ? 'application/javascript; charset=utf-8'
      : 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    res.end(data);
  });
}

async function handle(req, res) {
  applyCors(res);
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

  if (p === '/' || p === '/index.html') return publicFile(res, 'index.html');
  if (p === '/admin' || p === '/admin.html') return publicFile(res, 'admin.html');

  if (p === '/api/health' && req.method === 'GET') {
    const summary = await db.overview();
    return json(res, 200, { ok: true, time: new Date().toISOString(), summary });
  }

  if (p === '/api/overview' && req.method === 'GET') {
    return json(res, 200, await db.overview());
  }

  if (p === '/api/codes' && req.method === 'GET') {
    const [codes, summary] = await Promise.all([db.listPending(), db.overview()]);
    return json(res, 200, { codes, summary });
  }

  if (p === '/api/claim' && req.method === 'POST') {
    if (rateLimited(req)) return json(res, 429, { error: '操作过于频繁，请稍后再试' });
    const body = await readBody(req);
    const userKey = String(body.userKey || 'anonymous').trim();
    const requestKey = String(body.requestKey || crypto.randomUUID());
    const existing = await db.findClaim(requestKey);
    if (existing) {
      return json(res, 200, { repeated: true, code: existing.code, status: existing.status });
    }
    const ownerKey = crypto.createHash('sha256').update(userKey).digest('hex');
    const result = await db.claimNext(ownerKey, requestKey);
    if (!result.ok) {
      return json(res, result.status === 'conflict' ? 409 : 409, {
        error: result.status === 'conflict' ? '该码刚被其他人领取，请重试' : '码池暂时为空，请稍后再来或回填一个码',
      });
    }
    await db.audit('anonymous', 'claim', result.code);
    return json(res, 200, { code: result.code, status: result.status, repeated: false });
  }

  if (p === '/api/return' && req.method === 'POST') {
    const body = await readBody(req);
    const code = String(body.code || '').trim();
    const note = String(body.note || '').trim();
    const userKey = String(body.userKey || 'anonymous').trim();
    if (!/^[A-Za-z0-9_-]{4,32}$/.test(code)) {
      return json(res, 400, { error: '邀请码格式不正确（4-32 位字母、数字、下划线或短横线）' });
    }
    const ownerKey = crypto.createHash('sha256').update(userKey).digest('hex');
    const saved = await db.addReturnedCode({ code, ownerKey, note });
    if (!saved.ok) return json(res, 409, { error: '该码已在池中，请勿重复回填' });
    await db.audit('anonymous', 'return', code);
    return json(res, 200, { ok: true, message: '回填成功，已进入待领池' });
  }

  if (p === '/api/admin/login' && req.method === 'POST') {
    const body = await readBody(req);
    const password = String(body.password || '');
    if (!db.verifyPassword(password, passwordHash)) return json(res, 401, { error: '口令不正确' });
    const token = await db.createSession(Date.now() + SESSION_TTL);
    await db.audit('admin', 'login', token.slice(0, 8));
    return json(res, 200, { token, expiresAt: Date.now() + SESSION_TTL });
  }

  if (p.startsWith('/api/admin/')) {
    const authorized = await requireAdmin(req, res);
    if (!authorized) return;

    if (p === '/api/admin/codes' && req.method === 'GET') {
      const [codes, summary] = await Promise.all([db.listAll(), db.overview()]);
      return json(res, 200, { codes, summary });
    }

    if (p === '/api/admin/codes/add' && req.method === 'POST') {
      const body = await readBody(req);
      const list = Array.isArray(body.codes) ? body.codes.map((x) => String(x).trim()).filter(Boolean) : [];
      if (!list.length) return json(res, 400, { error: '请填写要添加的邀请码' });
      const added = await db.addCodes(list, String(body.note || ''));
      await db.audit('admin', 'add', `added=${added}`);
      return json(res, 200, { ok: true, added });
    }

    const m = p.match(/^\/api\/admin\/codes\/(\d+)\/remove$/);
    if (m && req.method === 'POST') {
      await db.disableCode(m[1]);
      await db.audit('admin', 'disable', `id=${m[1]}`);
      return json(res, 200, { ok: true });
    }
  }

  json(res, 404, { error: '接口不存在' });
}

async function start() {
  await db.deleteExpiredSessions();
  http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      console.error('请求处理失败：', error);
      if (!res.headersSent) json(res, 500, { error: '服务器内部错误' });
    });
  }).listen(PORT, '0.0.0.0', () => {
    console.log(`Relay API running: http://127.0.0.1:${PORT}/ admin: http://127.0.0.1:${PORT}/admin`);
  });
}

start().catch((error) => {
  console.error('服务启动失败：', error.message);
  process.exit(1);
});
