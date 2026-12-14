// Routine API — Cloudflare Worker: đồng bộ dữ liệu + gửi thông báo nhắc giờ (Web Push)
// Không cần secret: khoá VAPID tự sinh lần đầu và lưu trong D1.
const ORIGINS = ['https://min-t-design.github.io', 'http://localhost:8765'];
const SUB = 'https://min-t-design.github.io/routine/';
const te = new TextEncoder();

/* ---------- helpers ---------- */
const b64u = {
  enc: buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
  dec: s => { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), c => c.charCodeAt(0)); }
};
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
async function hkdf(salt, ikm, info, len) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8));
}

/* ---------- RFC 8291 payload encryption (aes128gcm) ---------- */
export async function encrypt(keys, payload) {
  const uaPub = b64u.dec(keys.p256dh), auth = b64u.dec(keys.auth);
  const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, kp.privateKey, 256));
  const ikm = await hkdf(auth, secret, cat(te.encode('WebPush: info\0'), uaPub, asPub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, te.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, cat(te.encode(payload), new Uint8Array([2]))));
  return cat(salt, new Uint8Array([0, 0, 16, 0]), new Uint8Array([65]), asPub, ct);
}

/* ---------- VAPID ---------- */
async function vapid(env) {
  let row = await env.DB.prepare('SELECT v FROM meta WHERE k=?').bind('vapid').first();
  if (!row) {
    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const v = { jwk: await crypto.subtle.exportKey('jwk', kp.privateKey), pub: b64u.enc(await crypto.subtle.exportKey('raw', kp.publicKey)) };
    await env.DB.prepare('INSERT OR IGNORE INTO meta(k,v) VALUES(?,?)').bind('vapid', JSON.stringify(v)).run();
    row = await env.DB.prepare('SELECT v FROM meta WHERE k=?').bind('vapid').first();
  }
  return JSON.parse(row.v);
}
export async function vapidJWT(v, aud) {
  const h = b64u.enc(te.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const p = b64u.enc(te.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SUB })));
  const key = await crypto.subtle.importKey('jwk', { ...v.jwk, key_ops: ['sign'] }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, te.encode(h + '.' + p));
  return h + '.' + p + '.' + b64u.enc(sig);
}
async function sendPush(env, sub, msg) {
  const v = await vapid(env);
  const body = await encrypt(sub.keys, JSON.stringify(msg));
  const jwt = await vapidJWT(v, new URL(sub.endpoint).origin);
  const r = await fetch(sub.endpoint, { method: 'POST', body, headers: {
    'Content-Type': 'application/octet-stream', 'Content-Encoding': 'aes128gcm', TTL: '86400', Urgency: 'high',
    Authorization: `vapid t=${jwt}, k=${v.pub}` } });
  if (r.status === 404 || r.status === 410) await env.DB.prepare('DELETE FROM subs WHERE endpoint=?').bind(sub.endpoint).run();
  return r.status;
}
async function pushUser(env, uid, msg) {
  const { results } = await env.DB.prepare('SELECT json FROM subs WHERE uid=?').bind(uid).all();
  const out = [];
  for (const r of results) { try { out.push(await sendPush(env, JSON.parse(r.json), msg)); } catch (e) { out.push(String(e)); } }
  return out;
}

/* ---------- cron: gửi các nhắc nhở đến giờ ---------- */
async function sendDue(env) {
  const now = Date.now();
  const { results } = await env.DB.prepare('SELECT * FROM rems WHERE sent=0 AND at<=? ORDER BY at LIMIT 50').bind(now).all();
  for (const r of results) {
    await env.DB.prepare('UPDATE rems SET sent=1 WHERE uid=? AND tid=? AND at=?').bind(r.uid, r.tid, r.at).run();
    if (now - r.at > 6 * 3600e3) continue; // quá cũ, bỏ qua
    const ev = String(r.tid).startsWith('ev-'); // nhắc sự kiện lịch: mở tab Lịch
    await pushUser(env, r.uid, { title: r.title, body: r.body, tag: ev ? r.tid : 'task-' + r.tid, url: ev ? './#cal' : './#task' });
  }
  await env.DB.prepare('DELETE FROM rems WHERE sent=1 AND at<?').bind(now - 7 * 864e5).run();
}

/* ---------- lịch: tải hộ file iCal (ICS) ----------
   Trình duyệt không tự tải được link iCal của Google/iCloud vì các trang đó không gửi header CORS.
   Worker chỉ chuyển tiếp: không lưu link, không lưu nội dung lịch. Chỉ trả về nội dung bắt đầu bằng
   BEGIN:VCALENDAR nên không dùng được làm proxy cho trang web bất kỳ. */
async function ics(raw, cors) {
  const bad = (e, s = 400) => new Response(JSON.stringify({ error: e }), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
  let url;
  try { url = new URL(String(raw || '').trim().replace(/^webcals?:\/\//i, 'https://')); } catch (e) { return bad('bad_url'); }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) return bad('bad_url');
  let up;
  try {
    up = await fetch(url.href, { redirect: 'follow', signal: AbortSignal.timeout(20000),
      headers: { 'User-Agent': 'routine-api/1 (calendar subscription)', Accept: 'text/calendar, text/plain;q=0.8, */*;q=0.5' } });
  } catch (e) { return bad('fetch_failed', 502); }
  if (!up.ok) return bad('upstream_' + up.status, 502);
  if (Number(up.headers.get('content-length') || 0) > 10e6) return bad('too_large', 413);
  const t = await up.text();
  if (t.length > 10e6) return bad('too_large', 413);
  if (!/^\s*BEGIN:VCALENDAR/i.test(t.slice(0, 300).replace(/^\uFEFF/, ''))) return bad('not_ics', 422);
  return new Response(t, { headers: { ...cors, 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'no-store' } });
}

/* ---------- đăng nhập tài khoản ----------
   idents(provider,subject) -> token: token là chính "mã đồng bộ" dùng ở mọi endpoint khác (Bearer), sinh ngẫu nhiên lần đầu.
   Có Authorization hợp lệ khi đăng nhập thì coi là "liên kết": gắn danh tính mới vào mã đồng bộ hiện có thay vì tạo mã mới. */
const genToken = () => b64u.enc(crypto.getRandomValues(new Uint8Array(24)));
async function identToken(env, req, provider, subject, email) {
  const row = await env.DB.prepare('SELECT token FROM idents WHERE provider=? AND subject=?').bind(provider, subject).first();
  if (row) return row.token;
  const linkTok = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const token = (linkTok.length >= 32 && linkTok.length <= 128) ? linkTok : genToken();
  await env.DB.prepare('INSERT OR IGNORE INTO idents(provider,subject,token,email,created) VALUES(?,?,?,?,?)').bind(provider, subject, token, email || null, Date.now()).run();
  return token;
}
async function loginGoogle(env, req, cors, json, body) {
  if (!env.GOOGLE_CLIENT_ID) return json({ error: 'google_not_configured' }, 501);
  const b = await body(); const idToken = String(b.idToken || '');
  if (!idToken) return json({ error: 'missing_token' }, 400);
  let info;
  try { const r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken)); info = await r.json(); if (!r.ok) return json({ error: 'invalid_token' }, 401); }
  catch (e) { return json({ error: 'verify_failed' }, 502); }
  if (info.aud !== env.GOOGLE_CLIENT_ID) return json({ error: 'bad_audience' }, 401);
  if (!/^(https:\/\/)?accounts\.google\.com$/.test(info.iss || '')) return json({ error: 'bad_issuer' }, 401);
  if (Number(info.exp) * 1000 < Date.now()) return json({ error: 'expired' }, 401);
  const token = await identToken(env, req, 'google', info.sub, info.email);
  return json({ token, email: info.email });
}
async function sendOtpEmail(env, email, code) {
  if (!env.RESEND_API_KEY) return false;
  try {
    const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'Daily Routine <onboarding@resend.dev>', to: [email], subject: 'Mã đăng nhập Daily Routine',
        text: `Mã đăng nhập của bạn là ${code}. Mã có hiệu lực trong 5 phút. Nếu không phải bạn yêu cầu, hãy bỏ qua email này.` }) });
    return r.ok;
  } catch (e) { return false; }
}
function normEmail(s) { return String(s || '').trim().toLowerCase(); }
async function loginEmailStart(env, req, cors, json, body) {
  const b = await body(); const email = normEmail(b.email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: 'bad_email' }, 400);
  const prev = await env.DB.prepare('SELECT sentAt FROM otps WHERE email=?').bind(email).first();
  if (prev && Date.now() - prev.sentAt < 45000) return json({ error: 'too_soon' }, 429);
  const code = String(Math.floor(100000 + Math.random() * 900000));
  const exp = Date.now() + 5 * 60000, now = Date.now();
  await env.DB.prepare('INSERT INTO otps(email,code,exp,attempts,sentAt) VALUES(?,?,?,0,?) ON CONFLICT(email) DO UPDATE SET code=?,exp=?,attempts=0,sentAt=?')
    .bind(email, code, exp, now, code, exp, now).run();
  const sent = await sendOtpEmail(env, email, code);
  if (!sent) return json({ error: 'send_failed' }, 502);
  return json({ ok: true });
}
async function loginEmailVerify(env, req, cors, json, body) {
  const b = await body(); const email = normEmail(b.email), code = String(b.code || '').trim();
  const row = await env.DB.prepare('SELECT * FROM otps WHERE email=?').bind(email).first();
  if (!row) return json({ error: 'not_found' }, 400);
  if (row.attempts >= 5) return json({ error: 'too_many' }, 429);
  if (row.exp < Date.now()) return json({ error: 'expired' }, 400);
  if (row.code !== code) { await env.DB.prepare('UPDATE otps SET attempts=attempts+1 WHERE email=?').bind(email).run(); return json({ error: 'bad_code' }, 400); }
  await env.DB.prepare('DELETE FROM otps WHERE email=?').bind(email).run();
  const token = await identToken(env, req, 'email', email, email);
  return json({ token, email });
}

/* ---------- HTTP API ---------- */
export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const cors = { 'Access-Control-Allow-Origin': ORIGINS.includes(origin) ? origin : ORIGINS[0], 'Vary': 'Origin',
      'Access-Control-Allow-Methods': 'GET,PUT,POST,DELETE,OPTIONS', 'Access-Control-Allow-Headers': 'Authorization,Content-Type', 'Access-Control-Max-Age': '86400' };
    const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const { pathname } = new URL(req.url);
    try {
      if (pathname === '/' ) return json({ ok: true, app: 'routine-api' });
      if (pathname === '/vapid' && req.method === 'GET') return json({ key: (await vapid(env)).pub });
      if (pathname === '/ics' && req.method === 'GET') return await ics(new URL(req.url).searchParams.get('u'), cors);
      const body = async () => { const t = await req.text(); if (t.length > 3e6) throw new Error('too_large'); return t ? JSON.parse(t) : {}; };

      /* ---------- đăng nhập: gắn một danh tính (Google/email) vào một "mã đồng bộ".
         Nếu đã có Authorization hợp lệ (máy đang dùng mã đồng bộ cũ) thì liên kết danh tính vào đúng mã đó,
         không tạo mã mới — nhờ vậy nhiều cách đăng nhập có thể trỏ về cùng một tài khoản. */
      if (pathname === '/login/google' && req.method === 'POST') return await loginGoogle(env, req, cors, json, body);
      if (pathname === '/login/email/start' && req.method === 'POST') return await loginEmailStart(env, req, cors, json, body);
      if (pathname === '/login/email/verify' && req.method === 'POST') return await loginEmailVerify(env, req, cors, json, body);

      const tok = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
      if (tok.length < 32 || tok.length > 128) return json({ error: 'unauthorized' }, 401);
      const uid = hex(await crypto.subtle.digest('SHA-256', te.encode(tok)));

      if (pathname === '/sync') {
        if (req.method === 'GET') { const r = await env.DB.prepare('SELECT data,u FROM users WHERE id=?').bind(uid).first();
          return json(r ? { data: JSON.parse(r.data), u: r.u } : { data: null, u: 0 }); }
        if (req.method === 'PUT') { const b = await body(); const u = Number(b.u) || 0;
          if (!b.data || typeof b.data !== 'object') return json({ error: 'bad_data' }, 400);
          await env.DB.prepare('INSERT INTO users(id,data,u) VALUES(?1,?2,?3) ON CONFLICT(id) DO UPDATE SET data=?2,u=?3 WHERE excluded.u>users.u').bind(uid, JSON.stringify(b.data), u).run();
          const r = await env.DB.prepare('SELECT u FROM users WHERE id=?').bind(uid).first();
          return json({ u: r.u, applied: r.u === u }); }
      }
      if (pathname === '/push') {
        const b = await body();
        if (req.method === 'PUT') { const s = b.sub; if (!s || !s.endpoint || !s.keys || !s.keys.p256dh || !s.keys.auth || !/^https:\/\//.test(s.endpoint)) return json({ error: 'bad_sub' }, 400);
          await env.DB.prepare('INSERT INTO subs(endpoint,uid,json,created) VALUES(?1,?2,?3,?4) ON CONFLICT(endpoint) DO UPDATE SET uid=?2,json=?3').bind(s.endpoint, uid, JSON.stringify(s), Date.now()).run();
          return json({ ok: true }); }
        if (req.method === 'DELETE') { await env.DB.prepare('DELETE FROM subs WHERE endpoint=? AND uid=?').bind(String(b.endpoint || ''), uid).run(); return json({ ok: true }); }
      }
      if (pathname === '/rems' && req.method === 'PUT') {
        const items = (await body()).items; if (!Array.isArray(items) || items.length > 500) return json({ error: 'bad_items' }, 400);
        const st = [env.DB.prepare('DELETE FROM rems WHERE uid=? AND sent=0').bind(uid)];
        for (const it of items) { const at = Number(it.at); if (!it.tid || !at) continue;
          st.push(env.DB.prepare('INSERT OR IGNORE INTO rems(uid,tid,at,title,body,sent) VALUES(?,?,?,?,?,0)').bind(uid, String(it.tid).slice(0, 64), at, String(it.title || 'Nhắc việc').slice(0, 200), String(it.body || '').slice(0, 400))); }
        await env.DB.batch(st); return json({ ok: true, count: st.length - 1 });
      }
      if (pathname === '/test' && req.method === 'POST') {
        return json({ results: await pushUser(env, uid, { title: 'Routine', body: 'Thông báo đã hoạt động 🎉', tag: 'test', url: './' }) });
      }
      return json({ error: 'not_found' }, 404);
    } catch (e) { return json({ error: String(e.message || e) }, 500); }
  },
  async scheduled(ev, env, ctx) { ctx.waitUntil(sendDue(env)); }
};
