// Class Queue — classroom song requests for Spotify.
// Students search Spotify and request up to N songs; the teacher approves
// them and sends them to the Spotify queue on their Premium account.

const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

/* ------------------------------------------------------------------ config */
const PORT = process.env.PORT || 3000;
const CLIENT_ID = process.env.SPOTIFY_CLIENT_ID || '';
const CLIENT_SECRET = process.env.SPOTIFY_CLIENT_SECRET || '';
const TEACHER_PASSWORD = process.env.TEACHER_PASSWORD || '';
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const BASE_URL = (process.env.BASE_URL || process.env.RENDER_EXTERNAL_URL || `http://127.0.0.1:${PORT}`).replace(/\/$/, '');
const REDIRECT_URI = BASE_URL + '/auth/callback';
const SECURE = BASE_URL.startsWith('https://');
const ACCOUNTS = process.env.SPOTIFY_ACCOUNTS_URL || 'https://accounts.spotify.com';
const API = process.env.SPOTIFY_API_URL || 'https://api.spotify.com/v1';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'data.json');
const SCOPES = 'user-modify-playback-state user-read-playback-state user-read-currently-playing';

/* ----------------------------------------------------------------- storage */
const defaults = () => ({
  settings: { open: true, blockExplicit: true, autoQueue: false, classCode: '', max: 3, deviceId: '' },
  requests: [],
  students: {},
  spotify: { refreshToken: null, user: '' },
});
let data = defaults();
try {
  const saved = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  data = { ...defaults(), ...saved, settings: { ...defaults().settings, ...(saved.settings || {}) }, spotify: { ...defaults().spotify, ...(saved.spotify || {}) } };
} catch (e) { /* first run */ }

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(DATA_FILE + '.tmp', JSON.stringify(data));
      fs.renameSync(DATA_FILE + '.tmp', DATA_FILE);
    } catch (e) { console.error('Could not save data:', e.message); }
  }, 150);
}

/* ------------------------------------------------------- signing + cookies */
const hmac = v => crypto.createHmac('sha256', SESSION_SECRET).update(v).digest('base64url');
const sign = v => v + '.' + hmac(v);
function unsign(s) {
  if (!s || typeof s !== 'string') return null;
  const i = s.lastIndexOf('.');
  if (i < 1) return null;
  const v = s.slice(0, i), mac = Buffer.from(s.slice(i + 1)), good = Buffer.from(hmac(v));
  return mac.length === good.length && crypto.timingSafeEqual(mac, good) ? v : null;
}
function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function setCookie(res, name, value, maxAgeSec) {
  const bits = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
  if (SECURE) bits.push('Secure');
  res.append('Set-Cookie', bits.join('; '));
}
const id = (n = 12) => crypto.randomBytes(n).toString('base64url');
function safeEqual(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

/* ------------------------------------------------------------ rate limiting */
const buckets = new Map();
function limited(key, max, windowMs) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || now > b.reset) { b = { n: 0, reset: now + windowMs }; buckets.set(key, b); }
  b.n++;
  return b.n > max;
}
setInterval(() => { const now = Date.now(); for (const [k, b] of buckets) if (now > b.reset) buckets.delete(k); }, 60000).unref();

/* ----------------------------------------------------------------- Spotify */
class SpotifyError extends Error {
  constructor(code, message, status) { super(message); this.code = code; this.status = status; }
}
let access = { token: null, exp: 0 };

async function getToken() {
  if (!CLIENT_ID || !CLIENT_SECRET) throw new SpotifyError('not_configured', 'Spotify isn\'t set up yet. Add SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET.');
  if (!data.spotify.refreshToken) throw new SpotifyError('not_connected', 'The teacher hasn\'t connected Spotify yet.');
  if (access.token && Date.now() < access.exp - 60000) return access.token;
  const r = await fetch(ACCOUNTS + '/api/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: 'Basic ' + Buffer.from(CLIENT_ID + ':' + CLIENT_SECRET).toString('base64'),
    },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: data.spotify.refreshToken }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (j.error === 'invalid_grant') { data.spotify.refreshToken = null; save(); }
    throw new SpotifyError('not_connected', 'Spotify sign-in expired. The teacher needs to reconnect Spotify.');
  }
  access = { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  if (j.refresh_token) { data.spotify.refreshToken = j.refresh_token; save(); }
  return access.token;
}

async function spotify(method, p, retry = true) {
  const token = await getToken();
  const r = await fetch(API + p, { method, headers: { Authorization: 'Bearer ' + token } });
  if (r.status === 401 && retry) { access.token = null; return spotify(method, p, false); }
  if (r.status === 204 || r.status === 202) return null;
  const text = await r.text();
  let j = null;
  try { j = text ? JSON.parse(text) : null; } catch (e) { /* non-JSON body */ }
  if (!r.ok) {
    const reason = j?.error?.reason || '';
    let msg = j?.error?.message || `Spotify returned an error (${r.status}).`;
    if (r.status === 429) msg = 'Spotify is getting too many requests. Wait a minute and try again.';
    if (reason === 'NO_ACTIVE_DEVICE' || (r.status === 404 && p.startsWith('/me/player'))) msg = 'No active Spotify device. Start playing something in Spotify, then try again.';
    if (reason === 'PREMIUM_REQUIRED') msg = 'Adding to the queue needs Spotify Premium on the connected account.';
    if (r.status === 403 && !reason) msg = 'Spotify refused this request. Check that your Spotify account is added under User Management in the developer dashboard.';
    throw new SpotifyError('api', msg, r.status);
  }
  return j;
}

const mapTrack = t => {
  const imgs = t.album?.images || [];
  const img = (imgs[1] || imgs[0] || {}).url || '';
  return {
    trackId: t.id,
    uri: t.uri,
    title: t.name || 'Unknown',
    artists: (t.artists || []).map(a => a.name).join(', '),
    album: t.album?.name || '',
    image: img.startsWith('https://') ? img : '',
    explicit: !!t.explicit,
    durationMs: t.duration_ms || 0,
    url: t.external_urls?.spotify || `https://open.spotify.com/track/${t.id}`,
  };
};

async function addToSpotifyQueue(reqItem) {
  const dev = data.settings.deviceId ? `&device_id=${encodeURIComponent(data.settings.deviceId)}` : '';
  await spotify('POST', `/me/player/queue?uri=${encodeURIComponent(reqItem.uri)}${dev}`);
  reqItem.status = 'queued';
  reqItem.queuedAt = Date.now();
  reqItem.updatedAt = Date.now();
}

let nowCache = { at: 0, value: null };
async function nowPlaying() {
  if (!data.spotify.refreshToken || !CLIENT_ID) return null;
  if (Date.now() - nowCache.at < 15000) return nowCache.value;
  nowCache.at = Date.now();
  try {
    const j = await spotify('GET', '/me/player/currently-playing');
    nowCache.value = j && j.item && j.item.type === 'track' ? { ...mapTrack(j.item), isPlaying: !!j.is_playing } : null;
  } catch (e) { nowCache.value = null; }
  return nowCache.value;
}

/* --------------------------------------------------------------- helpers */
const ACTIVE = ['pending', 'approved'];
const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const nextPos = () => Math.max(0, ...data.requests.filter(r => r.status === 'approved').map(r => r.pos || 0)) + 1;
const publicReq = r => ({ id: r.id, title: r.title, artists: r.artists, album: r.album, image: r.image, explicit: r.explicit, durationMs: r.durationMs, url: r.url, status: r.status, note: r.note || '', createdAt: r.createdAt });
function upNext() {
  const approved = data.requests.filter(r => r.status === 'approved').sort((a, b) => a.pos - b.pos)
    .map(r => ({ ...publicReq(r), name: r.name }));
  const queued = data.requests.filter(r => r.status === 'queued').sort((a, b) => b.queuedAt - a.queuedAt).slice(0, 10)
    .map(r => ({ ...publicReq(r), name: r.name }));
  return { approved, queued };
}

// A student's requests: made from this browser, or under the same name on another device.
const mineCheck = (r, s) => r.studentId === s.id || r.name.toLowerCase() === s.name.toLowerCase();

/* ------------------------------------------------------------------- app */
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '20kb' }));
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'same-origin');
  res.set('X-Frame-Options', 'DENY');
  next();
});

const asyncH = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const fail = (res, status, error) => res.status(status).json({ error });

function student(req) {
  const sid = unsign(cookies(req).cq_student);
  return sid && data.students[sid] ? { id: sid, ...data.students[sid] } : null;
}
function isTeacher(req) {
  const v = unsign(cookies(req).cq_teacher);
  if (!v || !v.startsWith('teacher:')) return false;
  return Number(v.slice(8)) > Date.now();
}
const needStudent = (req, res, next) => { const s = student(req); if (!s) return fail(res, 401, 'Join the class first.'); req.student = s; next(); };
const needTeacher = (req, res, next) => isTeacher(req) ? next() : fail(res, 401, 'Teacher sign-in required.');

/* ---- student API ---- */
app.get('/api/state', asyncH(async (req, res) => {
  const s = student(req);
  const st = data.settings;
  res.json({
    settings: { open: st.open, max: st.max, blockExplicit: st.blockExplicit, needsCode: !!st.classCode },
    me: s ? { name: s.name } : null,
    mine: s ? data.requests.filter(r => mineCheck(r, s)).sort((a, b) => a.createdAt - b.createdAt).map(publicReq) : [],
    upNext: upNext(),
    spotifyReady: !!(CLIENT_ID && CLIENT_SECRET && data.spotify.refreshToken),
    nowPlaying: await nowPlaying(),
  });
}));

app.post('/api/join', (req, res) => {
  if (limited('join:' + req.ip, 20, 60000)) return fail(res, 429, 'Too many tries. Wait a minute.');
  const name = clean(req.body?.name, 40);
  if (name.length < 2) return fail(res, 400, 'Enter your name.');
  if (data.settings.classCode && !safeEqual(clean(req.body?.code, 40).toLowerCase(), data.settings.classCode.toLowerCase())) {
    return fail(res, 403, 'That class code isn\'t right. Ask your teacher.');
  }
  const existing = student(req);
  const sid = existing ? existing.id : id();
  data.students[sid] = { name, joinedAt: existing?.joinedAt || Date.now() };
  for (const r of data.requests) if (r.studentId === sid) r.name = name;
  save();
  setCookie(res, 'cq_student', sign(sid), 60 * 60 * 24 * 180);
  res.json({ ok: true });
});

app.get('/api/search', needStudent, asyncH(async (req, res) => {
  const q = clean(req.query.q, 100);
  if (q.length < 2) return res.json({ tracks: [] });
  if (limited('search:' + req.student.id, 15, 60000) || limited('searchip:' + req.ip, 120, 60000)) {
    return fail(res, 429, 'You\'re searching too fast. Wait a moment.');
  }
  const j = await spotify('GET', `/search?type=track&limit=10&q=${encodeURIComponent(q)}`);
  res.json({ tracks: (j?.tracks?.items || []).filter(Boolean).map(mapTrack) });
}));

app.post('/api/requests', needStudent, asyncH(async (req, res) => {
  const st = data.settings;
  if (!st.open) return fail(res, 403, 'Requests are closed right now.');
  if (limited('req:' + req.student.id, 10, 60000)) return fail(res, 429, 'Slow down a little.');
  const trackId = String(req.body?.trackId || '');
  if (!/^[A-Za-z0-9]{22}$/.test(trackId)) return fail(res, 400, 'That isn\'t a valid song.');
  const mineActive = data.requests.filter(r => ACTIVE.includes(r.status) && mineCheck(r, req.student));
  if (mineActive.length >= st.max) return fail(res, 400, `You already have ${st.max} songs waiting or approved.`);
  if (data.requests.some(r => r.trackId === trackId && ACTIVE.includes(r.status))) {
    return fail(res, 409, 'Someone already requested that song. Pick another one!');
  }
  const t = mapTrack(await spotify('GET', `/tracks/${trackId}`));
  if (st.blockExplicit && t.explicit) return fail(res, 400, 'Explicit songs aren\'t allowed. Try the clean version.');
  const item = { id: id(9), studentId: req.student.id, name: req.student.name, ...t, status: 'pending', note: '', pos: 0, createdAt: Date.now(), updatedAt: Date.now() };
  data.requests.push(item);
  save();
  res.json({ ok: true, request: publicReq(item) });
}));

app.delete('/api/requests/:id', needStudent, (req, res) => {
  const i = data.requests.findIndex(r => r.id === req.params.id && mineCheck(r, req.student));
  if (i < 0) return fail(res, 404, 'Not found.');
  if (!['pending', 'rejected'].includes(data.requests[i].status)) return fail(res, 400, 'Approved songs can only be removed by your teacher.');
  data.requests.splice(i, 1);
  save();
  res.json({ ok: true });
});

/* ---- teacher API ---- */
app.post('/api/teacher/login', (req, res) => {
  if (!TEACHER_PASSWORD) return fail(res, 500, 'TEACHER_PASSWORD isn\'t set on the server.');
  if (limited('login:' + req.ip, 8, 5 * 60000)) return fail(res, 429, 'Too many tries. Wait a few minutes.');
  if (!safeEqual(String(req.body?.password || ''), TEACHER_PASSWORD)) return fail(res, 401, 'Wrong password.');
  setCookie(res, 'cq_teacher', sign('teacher:' + (Date.now() + 30 * 864e5)), 30 * 86400);
  res.json({ ok: true });
});
app.post('/api/teacher/logout', (req, res) => { setCookie(res, 'cq_teacher', '', 0); res.json({ ok: true }); });

app.get('/api/teacher/state', needTeacher, asyncH(async (req, res) => {
  res.json({
    settings: data.settings,
    requests: data.requests.map(r => ({ ...publicReq(r), name: r.name, pos: r.pos, queuedAt: r.queuedAt || 0 })),
    students: Object.keys(data.students).length,
    spotify: {
      configured: !!(CLIENT_ID && CLIENT_SECRET),
      connected: !!data.spotify.refreshToken,
      user: data.spotify.user || '',
      redirectUri: REDIRECT_URI,
    },
    nowPlaying: await nowPlaying(),
    studentLink: BASE_URL + '/',
  });
}));

app.get('/api/teacher/devices', needTeacher, asyncH(async (req, res) => {
  const j = await spotify('GET', '/me/player/devices');
  res.json({ devices: (j?.devices || []).map(d => ({ id: d.id, name: d.name, type: d.type, active: d.is_active })) });
}));

app.post('/api/teacher/requests/:id', needTeacher, asyncH(async (req, res) => {
  const r = data.requests.find(x => x.id === req.params.id);
  if (!r) return fail(res, 404, 'That request is gone.');
  const action = req.body?.action;
  const note = clean(req.body?.note, 140);
  let warning = '';
  if (action === 'approve') {
    r.status = 'approved'; r.pos = nextPos(); r.note = note; r.updatedAt = Date.now();
    if (data.settings.autoQueue) {
      try { await addToSpotifyQueue(r); } catch (e) { warning = 'Approved, but not sent to Spotify: ' + e.message; }
    }
  } else if (action === 'reject') {
    r.status = 'rejected'; r.note = note; r.updatedAt = Date.now();
  } else if (action === 'queue') {
    await addToSpotifyQueue(r);
  } else if (action === 'reopen') {
    r.status = 'pending'; r.updatedAt = Date.now();
  } else if (action === 'remove') {
    data.requests = data.requests.filter(x => x !== r);
  } else return fail(res, 400, 'Unknown action.');
  save();
  res.json({ ok: true, warning });
}));

app.post('/api/teacher/queue-all', needTeacher, asyncH(async (req, res) => {
  const list = data.requests.filter(r => r.status === 'approved').sort((a, b) => a.pos - b.pos);
  let sent = 0;
  try {
    for (const r of list) { await addToSpotifyQueue(r); sent++; save(); }
  } catch (e) {
    save();
    return res.status(502).json({ error: `Sent ${sent} of ${list.length}. ${e.message}`, sent });
  }
  res.json({ ok: true, sent });
}));

app.post('/api/teacher/move', needTeacher, (req, res) => {
  const list = data.requests.filter(r => r.status === 'approved').sort((a, b) => a.pos - b.pos);
  const i = list.findIndex(r => r.id === req.body?.id);
  const j = req.body?.dir === 'up' ? i - 1 : i + 1;
  if (i < 0 || j < 0 || j >= list.length) return res.json({ ok: true });
  [list[i], list[j]] = [list[j], list[i]];
  list.forEach((r, k) => { r.pos = k + 1; });
  save();
  res.json({ ok: true });
});

app.post('/api/teacher/settings', needTeacher, (req, res) => {
  const b = req.body || {}, st = data.settings;
  if ('open' in b) st.open = !!b.open;
  if ('blockExplicit' in b) st.blockExplicit = !!b.blockExplicit;
  if ('autoQueue' in b) st.autoQueue = !!b.autoQueue;
  if ('classCode' in b) st.classCode = clean(b.classCode, 40);
  if ('max' in b) st.max = Math.min(10, Math.max(1, parseInt(b.max, 10) || 3));
  if ('deviceId' in b) st.deviceId = clean(b.deviceId, 100);
  save();
  res.json({ ok: true, settings: st });
});

app.post('/api/teacher/new-round', needTeacher, (req, res) => {
  data.requests = [];
  if (req.body?.forgetStudents) data.students = {};
  save();
  res.json({ ok: true });
});

app.post('/api/teacher/spotify/disconnect', needTeacher, (req, res) => {
  data.spotify = { refreshToken: null, user: '' };
  access = { token: null, exp: 0 };
  nowCache = { at: 0, value: null };
  save();
  res.json({ ok: true });
});

/* ---- Spotify sign-in (teacher only) ---- */
app.get('/auth/spotify', (req, res) => {
  if (!isTeacher(req)) return res.redirect('/teacher');
  if (!CLIENT_ID || !CLIENT_SECRET) return res.redirect('/teacher?spotify=not_configured');
  const state = id(16);
  setCookie(res, 'cq_oauth', sign(state), 600);
  const q = new URLSearchParams({ response_type: 'code', client_id: CLIENT_ID, scope: SCOPES, redirect_uri: REDIRECT_URI, state, show_dialog: 'true' });
  res.redirect(ACCOUNTS + '/authorize?' + q);
});

app.get('/auth/callback', asyncH(async (req, res) => {
  const expected = unsign(cookies(req).cq_oauth);
  setCookie(res, 'cq_oauth', '', 0);
  if (!isTeacher(req)) return res.redirect('/teacher');
  if (req.query.error) return res.redirect('/teacher?spotify=denied');
  if (!expected || req.query.state !== expected || !req.query.code) return res.redirect('/teacher?spotify=bad_state');
  const r = await fetch(ACCOUNTS + '/api/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: 'Basic ' + Buffer.from(CLIENT_ID + ':' + CLIENT_SECRET).toString('base64'),
    },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: String(req.query.code), redirect_uri: REDIRECT_URI }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.refresh_token) return res.redirect('/teacher?spotify=token_failed');
  data.spotify.refreshToken = j.refresh_token;
  access = { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  try { const me = await spotify('GET', '/me'); data.spotify.user = clean(me?.display_name || me?.id, 60); } catch (e) { data.spotify.user = ''; }
  nowCache = { at: 0, value: null };
  save();
  res.redirect('/teacher?spotify=connected');
}));

/* ---- pages ---- */
app.get('/teacher', (req, res) => res.sendFile(path.join(__dirname, 'public', 'teacher.html')));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

app.use((err, req, res, next) => {
  if (err instanceof SpotifyError) return fail(res, err.code === 'api' && err.status === 429 ? 429 : 503, err.message);
  console.error(err);
  fail(res, 500, 'Something went wrong. Try again.');
});

app.listen(PORT, () => {
  console.log(`Class Queue running on ${BASE_URL}`);
  console.log(`Spotify redirect URI to register: ${REDIRECT_URI}`);
  if (!TEACHER_PASSWORD) console.warn('Warning: TEACHER_PASSWORD is not set — the teacher page will not let anyone in.');
  if (!CLIENT_ID || !CLIENT_SECRET) console.warn('Warning: SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET are not set.');
});
