// Security sweep of the whole API (SAD section 13 and 19), needs the running server: node server/tests/ts-run.js server/tests/security_test.ts [port]
// Takes every operation of server/api/openapi.json (generated from the routes, so no route is missed) and checks:
// 1. Without a token every protected operation answers 401; only the public ones (health, time, login, register,
//    departments) answer without one.
// 2. A token with a changed body (another user ID), a forged signature and an expired token signed with the server's own
//    secret (server/token.secret, as the test server uses it) are all refused with 401.
// 3. A farmer (farmer7_1) gets 403 from every operation whose permission keys (x-permissions) the account holds none of. Writes are
//    only sent where the refusal is expected, so nothing is changed; path parameters are IDs that do not exist.
// 4. Answers do not reveal the server: no X-Powered-By header, no stack trace in an error answer.
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';

const PORT = Number(process.argv[2] || process.env.APP_PORT || 4000);
const ROOT = path.join(__dirname, '..', '..');
const PUBLIC = ['GET /api/health', 'GET /api/time', 'POST /api/auth/login', 'POST /api/auth/register', 'GET /api/auth/departments'];

interface Res { status: number; body: any; text: string; headers: http.IncomingHttpHeaders }
function call(method: string, p: string, token?: string, body?: unknown): Promise<Res> {
  return new Promise((resolve) => {
    const data = body === undefined ? (method === 'GET' || method === 'DELETE' ? null : '{}') : JSON.stringify(body);
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) h.Authorization = 'Bearer ' + token;
    const req = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers: h }, (res) => {
      let s = '';
      res.setEncoding('utf8');
      res.on('data', (d: string) => { s += d; });
      res.on('end', () => {
        let j: any = null;
        try { j = JSON.parse(s); } catch (e) { j = null; }
        resolve({ status: res.statusCode || 0, body: j, text: s, headers: res.headers });
      });
    });
    req.on('error', (e) => resolve({ status: 0, body: null, text: e.message, headers: {} }));
    if (data) req.write(data);
    req.end();
  });
}
let fails = 0;
function check(label: string, ok: unknown, info?: unknown): void {
  if (!ok) fails++;
  console.log((ok ? 'OK   ' : 'FAIL ') + label + (ok || info === undefined ? '' : ' ' + JSON.stringify(info).slice(0, 1500)));
}

interface Op { method: string; path: string; url: string; perms: string[]; device: boolean; isPublic: boolean }
function operations(): Op[] {
  const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'server', 'api', 'openapi.json'), 'utf8'));
  const out: Op[] = [];
  for (const p of Object.keys(spec.paths)) {
    for (const m of Object.keys(spec.paths[p])) {
      const op = spec.paths[p][m];
      if (!op || typeof op !== 'object' || !op.responses) continue;
      const method = m.toUpperCase();
      const sec = JSON.stringify(op.security || []);
      out.push({ method, path: p, url: p.replace(/\{[^}]+\}/g, '999999'), perms: op['x-permissions'] || [],
        device: sec.indexOf('deviceKey') >= 0, isPublic: sec === '[]' });
    }
  }
  return out;
}
function b64(s: string): string { return Buffer.from(s).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_'); }

async function main(): Promise<void> {
  const ops = operations();
  check('the OpenAPI description lists the operations', ops.length > 400, ops.length);

  // ---------------------------------------------------------------- 1. without a token
  const open = ops.filter((o) => o.isPublic).map((o) => o.method + ' ' + o.path).sort();
  check('only the five intended operations are public', JSON.stringify(open) === JSON.stringify(PUBLIC.slice().sort()), open);
  const leaks: string[] = [];
  for (const o of ops.filter((x) => !x.isPublic)) {
    const r = await call(o.method, o.url);
    const ok = o.device ? r.status === 401 || r.status === 403 : r.status === 401;
    if (!ok) leaks.push(o.method + ' ' + o.path + ' -> ' + r.status);
  }
  check('every protected operation refuses a request without a token (' + ops.filter((x) => !x.isPublic).length + ' operations)', !leaks.length, leaks);
  const sock = await call('GET', '/api/time');
  check('a public answer works without a token', sock.status === 200);

  // ---------------------------------------------------------------- 2. changed, forged and expired tokens
  const login = await call('POST', '/api/auth/login', undefined, { username: 'farmer7_1', password: '1234' });
  const farmer: string = login.body && login.body.token;
  check('farmer7_1 signs in', !!farmer);
  if (!farmer) return;
  const me = await call('GET', '/api/auth/me', farmer);
  check('a valid token is accepted', me.status === 200 && me.body && me.body.user, me.status);
  const user = (me.body && me.body.user) || {};
  const perms: string[] = user.permissions || [];
  const [body, sig] = farmer.split('.');
  const claims = JSON.parse(Buffer.from(body.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString());
  const asAdmin = b64(JSON.stringify(Object.assign({}, claims, { uid: 1 }))) + '.' + sig;
  check('a token whose body was changed to another user is refused', (await call('GET', '/api/auth/me', asAdmin)).status === 401);
  const forged = body + '.' + crypto.createHmac('sha256', 'a-guessed-secret').update(body).digest('hex');
  check('a token signed with another secret is refused', (await call('GET', '/api/auth/me', forged)).status === 401);
  check('a token without a signature is refused', (await call('GET', '/api/auth/me', body)).status === 401);
  const secretFile = process.env.TOKEN_SECRET_FILE || path.join(ROOT, 'server', 'token.secret');
  const secret = process.env.TOKEN_SECRET || (fs.existsSync(secretFile) ? fs.readFileSync(secretFile, 'utf8').trim() : '');
  if (secret) {
    const oldBody = b64(JSON.stringify({ uid: claims.uid, iat: Date.now(), exp: Date.now() - 60000 }));
    const expired = oldBody + '.' + crypto.createHmac('sha256', secret).update(oldBody).digest('hex');
    check('an expired token with a valid signature is refused', (await call('GET', '/api/auth/me', expired)).status === 401);
    const freshBody = b64(JSON.stringify({ uid: claims.uid, iat: Date.now(), exp: Date.now() + 60000 }));
    const fresh = freshBody + '.' + crypto.createHmac('sha256', secret).update(freshBody).digest('hex');
    check('(control: the same token not yet expired is accepted, so the secret is the server\'s)', (await call('GET', '/api/auth/me', fresh)).status === 200);
  } else console.log('SKIP expired token: the server\'s secret is not in server/token.secret');

  // ---------------------------------------------------------------- 3. a farmer and the permission keys
  check('the farmer is not an administrator and holds some permissions', user.role !== 'admin' && perms.length > 0, { role: user.role, perms });
  const key = (k: string): string => k.replace(/ \(any\)$/, '');
  const denied = ops.filter((o) => !o.isPublic && !o.device && o.perms.length && o.perms.every((k) => perms.indexOf(key(k)) < 0));
  const wrong: string[] = [];
  for (const o of denied) {
    const r = await call(o.method, o.url, farmer);
    if (r.status !== 403) wrong.push(o.method + ' ' + o.path + ' [' + o.perms.join(', ') + '] -> ' + r.status);
  }
  check('the farmer gets 403 from every operation needing a permission the farmer lacks (' + denied.length + ' operations)', !wrong.length, wrong);
  const adminOnly = ops.filter((o) => o.perms.length === 1 && o.perms[0] === 'admin');
  const adminWrong: string[] = [];
  for (const o of adminOnly) {
    const r = await call(o.method, o.url, farmer);
    if (r.status !== 403) adminWrong.push(o.method + ' ' + o.path + ' -> ' + r.status);
  }
  check('administrator-only operations refuse the farmer (' + adminOnly.length + ')', !adminWrong.length, adminWrong);

  // ---------------------------------------------------------------- 4. what answers reveal
  const h = await call('GET', '/api/health');
  check('no X-Powered-By header', !h.headers['x-powered-by'], h.headers['x-powered-by']);
  const bad = await call('POST', '/api/auth/login', undefined, { username: { $gt: '' }, password: ['x'] });
  check('a malformed login is refused without a stack trace', bad.status >= 400 && bad.status < 500 && !/\bat [\w.]+ \(|node_modules|\.js:\d+/.test(bad.text), { status: bad.status, text: bad.text.slice(0, 300) });
  const broken = await new Promise<Res>((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/api/auth/login', method: 'POST', headers: { 'Content-Type': 'application/json' } }, (res) => {
      let s = '';
      res.on('data', (d) => { s += d; });
      res.on('end', () => resolve({ status: res.statusCode || 0, body: null, text: s, headers: res.headers }));
    });
    req.on('error', (e) => resolve({ status: 0, body: null, text: e.message, headers: {} }));
    req.end('{"username": ');
  });
  check('broken JSON is answered with 400 and no stack trace', broken.status === 400 && !/\bat [\w.]+ \(|node_modules|\.js:\d+/.test(broken.text), { status: broken.status, text: broken.text.slice(0, 300) });
}

main().then(() => {
  console.log(fails ? fails + ' FAILED' : 'ALL SECURITY CHECKS PASSED');
  process.exitCode = fails ? 1 : 0;
}, (e) => { console.error(e); process.exitCode = 1; });
