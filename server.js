// Schach-Server: liefert die App aus und verbindet Spieler (Socket.IO)
const http = require('http'), fs = require('fs'), path = require('path');
const { Server } = require('socket.io');

const FILES = {
  'index.html': 'text/html; charset=utf-8',
  'config.js': 'text/javascript; charset=utf-8',
  'sw.js': 'text/javascript; charset=utf-8',
  'manifest.webmanifest': 'application/manifest+json',
  'icon-192.png': 'image/png',
  'icon-512.png': 'image/png'
};

const BUILD = require('crypto').createHash('sha1').update(['index.html', 'schach.html', 'server.js', 'sw.js', 'config.js'].map(f => { try { return fs.readFileSync(path.join(__dirname, f)); } catch (e) { return ''; } }).join('')).digest('hex').slice(0, 12);

const web = http.createServer((req, res) => {
  let p = '';
  try { p = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html'; } catch (e) {}
  if (p === 'health') { res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('ok · Version ' + VERSION + ' · Speicher: ' + storageText() + ' · Konten: ' + Object.keys(users).length); }
  if (p === 'setup') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(setupPage()); }
  if (p === 'version') { res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }); return res.end(BUILD); }
  if (p === 'schach.html') FILES[p] = FILES['index.html'];
  if (!FILES[p]) { res.writeHead(404); return res.end('Nicht gefunden'); }
  fs.readFile(path.join(__dirname, p), (err, data) => {
    if (err) { res.writeHead(404); return res.end('Nicht gefunden'); }
    res.writeHead(200, { 'Content-Type': FILES[p], 'Cache-Control': 'no-cache' });
    res.end(p === 'index.html' ? data.toString().replace('__VERSION__', BUILD) : data);
  });
});

const io = new Server(web, { cors: { origin: '*' } });
const rooms = new Map();   // Code -> { code, kind, w, b }  (Socket-IDs)
let queue = [];            // Wartende Spieler: { id, elo }

const num = v => Math.min(3000, Math.max(100, Math.round(+v) || 300));
const sock = id => io.sockets.sockets.get(id);
const code6 = () => { let c; do { c = String(100000 + Math.floor(Math.random() * 900000)); } while (rooms.has(c)); return c; };

// ---- Konten (Datei oder dauerhaft über Upstash Redis) ----
const crypto = require('crypto');
const DIR = process.env.DATA_DIR || path.join(__dirname, 'data'), FILE = path.join(DIR, 'users.json');
const clean = v => String(v || '').trim().replace(/^["']|["']$/g, '').trim();
let UP = clean(process.env.UPSTASH_REDIS_REST_URL).replace(/\/+$/, '');
const UT = clean(process.env.UPSTASH_REDIS_REST_TOKEN);
if (UP && !/^https?:\/\//i.test(UP)) UP = 'https://' + UP;
const USE_UP = !!(UP && UT);
const SHOP = { fire: 300, bolt: 400, ice: 250, gold: 350, neon: 300, rainbow: 600, lava: 200, storm: 300, night: 100,
  ghost: 200, toxic: 350, sakura: 500, thunder: 900, diamond: 1500, phoenix: 5000, ocean: 250, forest: 250, rose: 300, galaxy: 1500 };
const THI = { 5: 'lava', 6: 'storm', 7: 'night', 8: 'ocean', 9: 'forest', 10: 'rose', 11: 'galaxy' };   // Brett-Index -> Shop-Artikel
const COMP = { win: 'loss', loss: 'win', draw: 'draw' };
const LOOK_COLORS = new Set(['#ffffff', '#1a1a1a', '#ff1744', '#2979ff', '#00c853', '#ffd600', '#aa00ff', '#ff6d00']);
function cleanGameLook(d, u, side) {
  const rawT = Number(d && d.t), t0 = Number.isInteger(rawT) ? rawT : 4;
  const t = t0 >= 0 && t0 < 12 && (!THI[t0] || (u.owned || []).includes(THI[t0])) ? t0 : 4;
  const rawC = String((d && d.c) || '').toLowerCase(), c = LOOK_COLORS.has(rawC) ? rawC : (side === 'w' ? '#ffffff' : '#1a1a1a');
  const rawX = String((d && d.x) || ''), x = SHOP[rawX] && (u.owned || []).includes(rawX) ? rawX : '';
  return { t, c, x };
}
const KEY = 'chess:users';
const VERSION = '2026-12-01-4p-look';
// Admin-Konto: nur der Hash steht im Code, nicht das Passwort
const ADMIN_SALT = '440cabe36be8390b', ADMIN_HASH = 'f18077da311796a9c04d74de5eceaa4bf4d20a3e35652ee6afc8efa3bb0d369a', ADMIN_COINS = Number.MAX_SAFE_INTEGER;
// Unterschrift (HMAC): der Server erkennt echte, unveränderte Profile und Bestenlisten-Einträge auch nach einem Neustart.
// Schlüssel: SESSION_SECRET oder bei Render automatisch die Service-ID (bleibt bei Neustarts gleich).
const KSEC = clean(process.env.SESSION_SECRET) || clean(process.env.RENDER_SERVICE_ID);
const sig = (...a) => KSEC ? crypto.createHmac('sha256', KSEC).update(a.join('|')).digest('hex').slice(0, 32) : '';
const pSig = u => sig('p', u.name, u.coins | 0, u.elo | 0, [...(u.owned || [])].sort().join(','), [...(u.bots || [])].sort().join(','));
const lSig = (n, e, a) => sig('l', n, e | 0, a | 0);
let users = {}, saved = {}, timer = null, dbError = '', dbOk = !USE_UP, deleted = new Set(), ghosts = {};
const persistOK = () => (USE_UP ? dbOk : !!process.env.DATA_DIR);

async function up(cmd) {
  const r = await fetch(UP, { method: 'POST', headers: { Authorization: 'Bearer ' + UT, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j.error || 'HTTP ' + r.status);
  return j.result;
}
async function loadUsers() {
  try {
    if (USE_UP) {
      const r = await up(['HGETALL', KEY]), a = Array.isArray(r) ? r : Object.entries(r || {}).flat();
      for (let i = 0; i + 1 < a.length; i += 2) { try { const u = JSON.parse(a[i + 1]); if (!users[a[i]]) users[a[i]] = u; saved[a[i]] = a[i + 1]; } catch (e) {} }
      await up(['SET', 'chess:ping', String(Date.now())]);   // Schreibtest: der Token darf nicht „read-only“ sein
      dbOk = true; dbError = '';
    } else { users = JSON.parse(fs.readFileSync(FILE, 'utf8')); for (const k in users) saved[k] = JSON.stringify(users[k]); }
  } catch (e) { if (USE_UP) { dbOk = false; dbError = String((e && e.message) || e); console.error('Upstash-Fehler:', dbError); } }
}
function saveUsers() { clearTimeout(timer); timer = setTimeout(flush, 200); }
async function flush() {
  clearTimeout(timer);
  if (USE_UP && !dbOk) await loadUsers();             // nach einem Fehler erst neu verbinden
  const ch = {};
  for (const k in users) { const j = JSON.stringify(users[k]); if (saved[k] !== j) ch[k] = j; }
  const keys = Object.keys(ch), del = [...deleted];
  if (!keys.length && !del.length) return;
  try {
    if (USE_UP) {
      if (!dbOk) throw new Error(dbError || 'Upstash nicht erreichbar');
      if (del.length) await up(['HDEL', KEY, ...del]);
      if (keys.length) await up(['HSET', KEY, ...keys.flatMap(k => [k, ch[k]])]);
    } else { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(FILE + '.tmp', JSON.stringify(users)); fs.renameSync(FILE + '.tmp', FILE); }
    for (const k of keys) saved[k] = ch[k];
    for (const k of del) deleted.delete(k);
  } catch (e) {
    if (USE_UP) { dbOk = false; dbError = String((e && e.message) || e); }
    console.error('Speichern fehlgeschlagen:', (e && e.message) || e);
    timer = setTimeout(flush, 15000);
  }
}
process.on('SIGTERM', async () => { await Promise.race([flush(), new Promise(r => setTimeout(r, 8000))]); process.exit(0); });   // Render beendet den Server: vorher noch speichern

const hx = s => String(s).replace(/[&<>"]/g, c => '&#' + c.charCodeAt(0) + ';');
const storageText = () => USE_UP ? (dbOk ? 'Upstash (dauerhaft)' : 'Upstash FEHLER: ' + dbError) : process.env.DATA_DIR ? 'Datenträger' : 'Datei (geht bei Neustart verloren)';
function setupPage() {
  const n = Object.keys(users).length;
  const st = USE_UP ? (dbOk ? ['ok', '✅ Dauerhaft gespeichert (Upstash). Konten: ' + n + '.']
    : ['er', '❌ Upstash ist eingetragen, aber es klappt nicht: ' + hx(dbError) + '<br>Prüfe URL und Token (ohne Leerzeichen, kein „read-only“-Token) und speichere in Render noch einmal.'])
    : process.env.DATA_DIR ? ['ok', '✅ Speicher auf Datenträger. Konten: ' + n + '.']
    : ['no', '⚠️ Der Server speichert nur vorübergehend. Nach jedem Neustart oder Einschlafen sind alle Konten, Namen und Münzen weg, und jemand anderes kann deinen Namen nehmen. Konten gerade: ' + n + '.'];
  return '<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Schach – Speicher</title>'
    + '<style>body{font:16px/1.5 system-ui,sans-serif;margin:0 auto;padding:20px;max-width:560px;color:#1a1a1a}.b{padding:14px;border-radius:14px;margin:14px 0}.ok{background:#e8f5e9}.no{background:#fff3e0}.er{background:#ffebee}code{background:#eee;padding:2px 6px;border-radius:6px;word-break:break-all}li{margin:10px 0}a{color:#2979ff}</style>'
    + '<h1>Server-Speicher</h1><div class="b ' + st[0] + '">' + st[1] + '</div>'
    + '<h2>Dauerhaft speichern (kostenlos, ca. 5 Minuten)</h2><ol>'
    + '<li>Öffne <a href="https://console.upstash.com">console.upstash.com</a> und registriere dich (zum Beispiel mit Google).</li>'
    + '<li>Oben auf <b>Redis</b> tippen, dann <b>Create database</b>. Name <code>schach</code>, Region in Europa, Gratis-Tarif, dann <b>Create</b>.</li>'
    + '<li>Auf der Datenbank-Seite im Bereich <b>Connect</b> den Tab <b>REST</b> öffnen. Kopiere dort <code>UPSTASH_REDIS_REST_URL</code> und <code>UPSTASH_REDIS_REST_TOKEN</code> mit den Kopier-Knöpfen.</li>'
    + '<li>Öffne <a href="https://dashboard.render.com">dashboard.render.com</a>, dein Service, links <b>Environment</b>, dann <b>+ Add Environment Variable</b>. Lege zwei Variablen mit genau diesen Namen an und füge die kopierten Werte ein.</li>'
    + '<li>Speichere mit <b>Save, rebuild, and deploy</b> und warte, bis „Live“ steht.</li>'
    + '<li>Lade diese Seite neu. Oben muss „Dauerhaft gespeichert“ stehen.</li></ol>'
    + '<p>Danach bleiben Konten, Namen, Münzen und Käufe erhalten, und ein vergebener Name kann nicht von jemand anderem genommen werden.</p>'
    + '<p><a href="/">← Zurück zum Spiel</a></p></html>';
}

const hash = (p, salt) => crypto.scryptSync(p, salt, 32).toString('hex');
const pub = u => ({ name: u.name, coins: u.coins, elo: u.elo, owned: u.owned, presets: u.presets, av: u.av | 0, v: 3, bots: u.bots || [], sg: pSig(u), adm: !!u.admin, fq: u.fq !== false });
const nm = x => (x.data.user && x.data.user.name) || 'Gast';
const av = x => (x.data.user && x.data.user.av) | 0;
const admS = x => !!(x.data.user && x.data.user.admin), admK = k => !!(users[k] && users[k].admin);
const pn = o => ({ w: Number(o && o.w) | 0, b: Number(o && o.b) | 0 }), ps = o => ({ w: String((o && o.w) || '').slice(0, 12), b: String((o && o.b) || '').slice(0, 12) });
const cleanPresets = a => (Array.isArray(a) ? a : []).slice(0, 8).map(p => ({ n: String((p && p.n) || 'Preset').slice(0, 14), th: pn(p && p.th), col: ps(p && p.col), ef: ps(p && p.ef) }));

// Spieler aus Warteschlange und Raum entfernen, Gegner informieren
function leave(s) {
  queue = queue.filter(q => q.id !== s.id);
  const code = s.data.room;
  if (!code) return;
  s.data.room = null; s.leave(code);
  const r = rooms.get(code);
  if (!r) return;
  if (r.kind === 'match' && (r.moves || 0) >= 8 && !r.done) {   // wer geht, verliert
    const oid = s.id === r.w ? r.b : r.w;
    if (!r.res[s.id]) r.res[s.id] = r.res[oid] ? COMP[r.res[oid]] : 'loss';
    if (!r.res[oid]) r.res[oid] = COMP[r.res[s.id]];
    settle(r);
  }
  if (!r.over) { r.over = true; r.sres = { win: null, reason: 'Ein Spieler hat die Partie verlassen' }; }
  specPushRoom(r);
  clearTimeout(r.t);
  rooms.delete(code);
  for (const id of [r.w, r.b]) {
    const o = id && id !== s.id && sock(id);
    if (o && o.data.room === code) { o.data.room = null; o.leave(code); o.emit('opponent:left'); }
  }
}

function start(r) {
  const a = sock(r.w), b = sock(r.b);
  if (!a || !b) return;
  const ms = (r.tc || 5) * 60000;
  r.ck = { w: ms, b: ms }; r.turn = 'w'; r.last = 0; r.over = false; r.S = CH.init(); r.lm = null; r.sres = null;   // die Uhr startet nach dem ersten Zug von Weiß
  a.emit('game:start', { code: r.code, side: 'w', kind: r.kind, tc: r.tc || 5, look: r.looks && r.looks.b || null, opp: { e: b.data.elo, n: nm(b), a: av(b), adm: admS(b) } });
  b.emit('game:start', { code: r.code, side: 'b', kind: r.kind, tc: r.tc || 5, look: r.looks && r.looks.w || null, opp: { e: a.data.elo, n: nm(a), a: av(a), adm: admS(a) } });
}

// Wertung: Elo und Münzen nur, wenn beide Spieler dasselbe Ergebnis melden (oder einer das Spiel verlässt)
function settle(r) {
  if (r.done || r.kind !== 'match') return;
  const ra = r.res[r.w], rb = r.res[r.b];
  if (!ra || !rb) return;
  r.done = true;
  const good = COMP[ra] === rb;
  for (const [id, res] of [[r.w, ra], [r.b, rb]]) {
    const u = r.u[id]; if (!u) continue;
    const oid = id === r.w ? r.b : r.w;
    if (good) {
      const sc = res === 'win' ? 1 : res === 'draw' ? 0.5 : 0;
      u.elo = Math.max(100, u.elo + Math.round(32 * (sc - 1 / (1 + Math.pow(10, (r.e[oid] - r.e[id]) / 400)))));
    }
    const gold = good && res === 'win' ? 50 : 0;   // nur Siege in Online-Spielen bringen Gold
    u.coins += gold;
    const x = sock(id);
    if (x) { x.data.elo = u.elo; x.emit('profile:update', { profile: pub(u), reward: gold ? { g: gold, t: 'Sieg' } : undefined }); }
  }
  saveUsers();
}
function claim(r, s, res) {
  const u = s.data.user;
  if (!u || (r.moves || 0) < 8 || !COMP[res]) return;
  if (r.kind !== 'match') return;   // Party, Freunde und lokale Spiele: weder Elo noch Gold
  if (!r.res[s.id]) { r.res[s.id] = res; settle(r); }
}

// ---- Uhren: Der Server zählt die Zeit, nicht die Handys. So sehen beide Spieler dieselbe Zeit, und nur der Server entscheidet, wann sie abgelaufen ist. ----
function flag(r, side) {
  if (r.over || Object.keys(r.res || {}).length) return;
  r.over = true; clearTimeout(r.t);
  io.to(r.code).emit('game:timeout', { loser: side });
  r.sres = { win: side === 'w' ? 'b' : 'w', reason: 'Zeit abgelaufen' }; specPushRoom(r);
}
const clocks = r => {                       // verbleibende Zeit jetzt, die laufende Uhr eingerechnet
  const c = { w: r.ck.w, b: r.ck.b };
  if (r.last && !r.over) c[r.turn] = Math.max(0, c[r.turn] - (Date.now() - r.last));
  return { w: Math.round(c.w), b: Math.round(c.b) };
};
const NAME_RE = /^[\wäöüÄÖÜß.-]{3,16}$/;
const TCS = [1, 3, 5, 10];                       // Bedenkzeiten in Minuten
const BOT_R = [20, 60, 120, 250, 500];           // Gold beim ersten Sieg gegen Bot-Stufe 1 bis 5
const byKey = {};                                // Name (klein) -> Sockets (für Online-Status)
const invites = new Map();
const low = u => u.name.toLowerCase();
const tcOf = v => (TCS.includes(+v) ? +v : 5);
const int = (v, lo, hi, def) => Math.min(hi, Math.max(lo, Math.round(+v) || def));
const onSocks = k => (byKey[k] || []).filter(x => x.connected !== false);
const offline = s => { const u = s.data.user; if (!u) return; const a = byKey[low(u)]; if (a) { const i = a.indexOf(s); if (i >= 0) a.splice(i, 1); } };
const friendRows = u => (u.fr || []).map(k => { const f = users[k]; if (!f) return null; const so = onSocks(k); return { n: f.name, e: f.elo, a: f.av | 0, adm: !!f.admin, h: f.hub || null, on: so.length > 0, busy: so.length > 0 && so.every(x => x.data.room || x.data.gid) }; }).filter(Boolean);
function newRoom(kind, tc, a, b) {
  const code = code6();
  rooms.set(code, { code, kind, tc, w: a.id, b: b.id, res: {}, looks: {}, e: { [a.id]: a.data.elo, [b.id]: b.data.elo }, u: { [a.id]: a.data.user, [b.id]: b.data.user } });
  for (const x of [a, b]) { x.data.room = code; x.join(code); }
  return rooms.get(code);
}

// ================= Schach-Engine auf dem Server (gleiche Regeln wie im Client) =================
const CH = (() => {
  const D = [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [-1, 1], [1, -1], [1, 1]], NN = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
  const CR = { 0: 'q', 7: 'k', 56: 'Q', 63: 'K', 4: 'kq', 60: 'KQ' };
  const W = p => p < 'a', ok = (r, c) => r >= 0 && r < 8 && c >= 0 && c < 8, kp = (b, w) => b.indexOf(w ? 'K' : 'k');
  const key = S => S.b.map(x => x || '-').join('') + S.t + S.cs + S.ep;
  const init = () => ({ b: ('rnbqkbnrpppppppp' + ' '.repeat(32) + 'PPPPPPPPRNBQKBNR').split('').map(x => x === ' ' ? '' : x), t: 'w', cs: 'KQkq', ep: -1, hm: 0, mv: null });
  function atk(b, s, w) {
    const r = s >> 3, c = s & 7, g = (y, x) => ok(y, x) ? b[y * 8 + x] : '';
    const pr = w ? r + 1 : r - 1, P = w ? 'P' : 'p', N = w ? 'N' : 'n', K = w ? 'K' : 'k';
    if (g(pr, c - 1) === P || g(pr, c + 1) === P) return true;
    for (const [a, d] of NN) if (g(r + a, c + d) === N) return true;
    for (const [a, d] of D) if (g(r + a, c + d) === K) return true;
    for (let i = 0; i < 8; i++) {
      let y = r + D[i][0], x = c + D[i][1];
      while (ok(y, x)) { const p = b[y * 8 + x]; if (p) { if (W(p) === w) { const t = p.toLowerCase(); if (t === 'q' || (i < 4 ? t === 'r' : t === 'b')) return true; } break; } y += D[i][0]; x += D[i][1]; }
    }
    return false;
  }
  function pseudo(S) {
    const b = S.b, w = S.t === 'w', o = [];
    for (let s = 0; s < 64; s++) {
      const p = b[s]; if (!p || W(p) !== w) continue;
      const t = p.toLowerCase(), r = s >> 3, c = s & 7, P = (to, x) => o.push({ f: s, t: to, ...x });
      if (t === 'p') {
        const d = w ? -1 : 1, last = r + d === (w ? 0 : 7), A = (to, x) => { if (last) for (const q of 'qrbn') P(to, { pr: q, ...x }); else P(to, x); };
        if (!b[s + d * 8]) { A(s + d * 8); if (r === (w ? 6 : 1) && !b[s + d * 16]) P(s + d * 16, { dp: 1 }); }
        for (const dc of [-1, 1]) { const x = c + dc; if (x < 0 || x > 7) continue; const to = s + d * 8 + dc; if (b[to] && W(b[to]) !== w) A(to); else if (to === S.ep) P(to, { ep: 1 }); }
      } else if (t === 'n' || t === 'k') {
        for (const [a, d] of t === 'n' ? NN : D) { const y = r + a, x = c + d; if (!ok(y, x)) continue; const q = b[y * 8 + x]; if (!q || W(q) !== w) P(y * 8 + x); }
        if (t === 'k' && s === (w ? 60 : 4) && !atk(b, s, !w)) {
          const R = w ? 56 : 0;
          if (S.cs.includes(w ? 'K' : 'k') && !b[R + 5] && !b[R + 6] && !atk(b, R + 5, !w) && !atk(b, R + 6, !w)) P(R + 6, { ca: 1 });
          if (S.cs.includes(w ? 'Q' : 'q') && !b[R + 1] && !b[R + 2] && !b[R + 3] && !atk(b, R + 3, !w) && !atk(b, R + 2, !w)) P(R + 2, { ca: -1 });
        }
      } else {
        for (let i = t === 'b' ? 4 : 0; i < (t === 'r' ? 4 : 8); i++) { let y = r + D[i][0], x = c + D[i][1]; while (ok(y, x)) { const q = b[y * 8 + x]; if (q) { if (W(q) !== w) P(y * 8 + x); break; } P(y * 8 + x); y += D[i][0]; x += D[i][1]; } }
      }
    }
    return o;
  }
  function mk(S, m) {
    const b = S.b.slice(), p = b[m.f], w = W(p), cap = S.b[m.t];
    b[m.t] = m.pr ? (w ? m.pr.toUpperCase() : m.pr) : p; b[m.f] = '';
    if (m.ep) b[m.t + (w ? 8 : -8)] = '';
    if (m.ca === 1) { b[m.f + 1] = b[m.f + 3]; b[m.f + 3] = ''; }
    if (m.ca === -1) { b[m.f - 1] = b[m.f - 4]; b[m.f - 4] = ''; }
    let cs = S.cs; for (const q of [m.f, m.t]) if (CR[q]) for (const h of CR[q]) cs = cs.replace(h, '');
    return { b, t: w ? 'b' : 'w', cs, ep: m.dp ? (m.f + m.t) / 2 : -1, hm: (p.toLowerCase() === 'p' || cap || m.ep) ? 0 : S.hm + 1, mv: m };
  }
  const legal = S => { const w = S.t === 'w'; return pseudo(S).filter(m => { const n = mk(S, m); return !atk(n.b, kp(n.b, w), !w); }); };
  // keys: Stellungen der bisherigen Partie (inklusive der aktuellen) für die Dreifach-Wiederholung
  function info(S, keys) {
    const w = S.t === 'w', L = legal(S), chk = atk(S.b, kp(S.b, w), !w);
    if (!L.length) return chk ? { L, chk, end: 'Schachmatt', win: w ? 'b' : 'w', mate: 1 } : { L, chk, end: 'Patt', win: null };
    const np = S.b.filter(p => p && p.toLowerCase() !== 'k');
    if (!np.length || (np.length === 1 && 'nb'.includes(np[0].toLowerCase()))) return { L, chk, end: 'Remis (zu wenig Material)', win: null };
    if (S.hm >= 100) return { L, chk, end: 'Remis (50-Züge-Regel)', win: null };
    const k = key(S); if ((keys || []).filter(x => x === k).length >= 3) return { L, chk, end: 'Remis (Stellungswiederholung)', win: null };
    return { L, chk };
  }
  return { init, pseudo, mk, legal, info, key, atk, kp, W };
})();
// ---- Uno-Schach: gemeinsame Regeln wie im Client ----
const UNO=(E=>{
const W=E.W,clone=o=>JSON.parse(JSON.stringify(o)),mineP=(p,t)=>!!p&&W(p)==(t=='w'),
deck=()=>{const b=[];[5,5,4,3].forEach((n,i)=>{for(let j=0;j<n;j++)b.push(i+1)});['+2','-2'].forEach(c=>{for(let j=0;j<5;j++)b.push(c)});for(let j=0;j<3;j++)b.push('sw');
let d;do{d=b.slice();for(let i=d.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[d[i],d[j]]=[d[j],d[i]]}}while(!d.slice(-6).some(c=>c=='+2'||c=='-2'));return d},
okRev=(p,sq,t)=>t=='w'?(p.toLowerCase()=='p'?sq>=48&&sq<56:sq>=48):(p.toLowerCase()=='p'?sq>=8&&sq<16:sq<16),
hitK=(b,t)=>E.atk(b,E.kp(b,t=='w'),t!='w'),
inChk=S=>hitK(S.b,S.t),
fixCs=S=>{if(typeof S.cs!='string')return;const b=S.b;S.cs=S.cs.split('').filter(f=>f=='K'?b[60]=='K'&&b[63]=='R':f=='Q'?b[60]=='K'&&b[56]=='R':f=='k'?b[4]=='k'&&b[7]=='r':b[4]=='k'&&b[0]=='r').join('')},
init=()=>({S:E.init(),ph:'draw',card:null,left:0,made:0,fx:null,lost:{w:[],b:[]},deck:deck(),win:null,why:'',msg:'',lm:null,lm2:null}),
fin=G=>{if(G.ph=='over')return G;
for(let i=0;i<2;i++){const S=G.S;if(!(G.ph=='draw'||(G.ph=='move'&&!G.made))||E.legal(S).length)return G;
if(inChk(S)){G.ph='over';G.win=S.t=='w'?'b':'w';G.why='Schachmatt';return G}
if(i)break;G.msg=(S.t=='w'?'Weiß':'Schwarz')+' kann nicht ziehen und setzt aus.';G.S={...S,t:S.t=='w'?'b':'w',ep:-1};G.ph='draw';G.card=null;G.left=0;G.made=0}
G.ph='over';G.win='d';G.why='Patt';return G},
act=(G0,sd,a)=>{if(!a)return{err:'Ungültige Aktion.'};const G=clone(G0),S=G.S,me=S.t,op=me=='w'?'b':'w',k=a.k,e=m=>({err:m});
if(G.ph=='over')return e('Das Spiel ist vorbei.');
if(k=='resign'){G.ph='over';G.win=sd=='w'?'b':'w';G.why='Aufgabe';return{G}}
if(sd!=me)return e('Du bist nicht dran.');
G.lm2=null;
const nk=t=>S.b.filter(p=>mineP(p,t)&&p.toLowerCase()!='k').length,toMove=()=>{G.ph='move';G.left=1;G.fx=null},bad=b=>!inChk(S)&&hitK(b,me),
done=()=>{if(hitK(G.S.b,op)){G.S={...G.S,t:op,ep:-1};G.ph='draw';G.card=null;G.left=0;G.made=0;G.fx=null;G.msg='Schach! '+(op=='w'?'Weiß':'Schwarz')+' ist sofort dran.'}return{G:fin(G)}};
if(k=='draw'){if(G.ph!='draw')return e('Du hast schon eine Karte gezogen.');if(!G.deck.length)G.deck=deck();const c=G.deck.pop();G.card=c;G.made=0;G.msg='';
 if(typeof c=='number'){G.ph='move';G.left=c}
 else{const n=c=='+2'?Math.min(2,G.lost[me].length):c=='-2'?Math.min(2,nk(op)):(nk(me)&&nk(op)?1:0);
  if(n){G.ph='fx';G.fx={k:c=='+2'?'rev':c=='-2'?'rm':'sw',n}}else{G.ph='move';G.left=1;G.msg='Die Karte hatte keine Wirkung.'}}
 return{G:fin(G)}}
if(k=='rev'){if(G.ph!='fx'||G.fx.k!='rev')return e('Gerade keine +2-Wirkung.');const i=G.lost[me].indexOf(a.p);
 if(i<0||!Number.isInteger(a.to)||a.to<0||a.to>63||S.b[a.to]||!okRev(a.p,a.to,me))return e('Dort kann die Figur nicht zurückkehren.');
 G.lost[me].splice(i,1);S.b[a.to]=a.p;G.lm=a.to;if(--G.fx.n<=0||!G.lost[me].length)toMove();fixCs(S);return done()}
if(k=='rm'){if(G.ph!='fx'||G.fx.k!='rm')return e('Gerade keine −2-Wirkung.');const p=S.b[a.sq];
 if(!p||!mineP(p,op)||p.toLowerCase()=='k')return e('Wähle eine gegnerische Figur (nicht den König).');
 const b2=S.b.slice();b2[a.sq]='';if(bad(b2))return e('Das würde deinen König in Schach setzen.');
 G.lost[op].push(p);S.b=b2;G.lm=a.sq;if(--G.fx.n<=0||!nk(op))toMove();fixCs(S);return done()}
if(k=='sw'){if(G.ph!='fx'||G.fx.k!='sw')return e('Gerade kein Tausch.');const p=S.b[a.a],q=S.b[a.b];
 if(!p||!q||!mineP(p,me)||!mineP(q,op)||p.toLowerCase()=='k'||q.toLowerCase()=='k')return e('Wähle eine eigene und eine gegnerische Figur (keine Könige).');
 if(p.toLowerCase()==q.toLowerCase())return e('Gleiche Figuren zu tauschen bringt nichts. Wähle eine andere.');
 const tint=(x,c)=>c=='w'?x.toUpperCase():x.toLowerCase(),b2=S.b.slice();b2[a.a]=tint(q,me);b2[a.b]=tint(p,op);   // Platz UND Team: jede Figur geht aufs Feld der anderen und gehört danach dem anderen
 b2.forEach((x,i)=>{if(x=='P'&&i<8)b2[i]='Q';if(x=='p'&&i>=56)b2[i]='q'});
 if(bad(b2))return e('Das würde deinen König in Schach setzen.');
 S.b=b2;G.lm=a.b;G.lm2=a.a;toMove();fixCs(S);return done()}
if(k=='skip'){if(G.ph!='fx')return e('Nichts zu überspringen.');toMove();return{G:fin(G)}}
if(k=='mv'){if(G.ph!='move'||G.left<1)return e('Du musst erst eine Karte ziehen.');
 const ms=E.legal(S).filter(m=>m.f==a.f&&m.t==a.t),m=ms.find(x=>x.pr=='q')||ms[0];if(!m)return e('Dieser Zug ist nicht erlaubt.');
 const cp=S.b[m.t]||(m.ep?S.b[m.t+(W(S.b[m.f])?8:-8)]:''),n=E.mk(S,m);G.lm=m.t;
 if(cp&&cp.toLowerCase()=='k'){G.S=n;G.ph='over';G.win=me;G.why='König geschlagen';return{G}}
 if(cp)G.lost[W(cp)?'w':'b'].push(cp);G.made++;G.left--;
 const gc=hitK(n.b,op);                                   // Schach gegeben? Dann ist der Gegner sofort dran
 if(!gc&&G.left>0&&E.legal({...n,t:me,ep:-1}).length)G.S={...n,t:me,ep:-1};
 else{G.S=n;G.ph='draw';G.card=null;G.left=0;G.made=0;if(gc)G.msg='Schach! '+(op=='w'?'Weiß':'Schwarz')+' ist sofort dran.'}
 return{G:fin(G)}}
if(k=='end'){if(G.ph!='move'||G.made<1)return e('Mache erst mindestens einen Zug.');G.S={...S,t:op,ep:-1};G.ph='draw';G.card=null;G.left=0;G.made=0;return{G:fin(G)}}
return e('Unbekannte Aktion.')};
return{init,act,ok:okRev,chk:inChk,legal:S=>E.legal(S),pub:G=>{const g=clone(G);g.dn=g.deck.length;delete g.deck;return g}}})(CH);
const unos = new Map(), unoOf = {};
const unoSide = (g, k) => (g.w === k ? 'w' : 'b');
function unoView(g, side) {
  return { id: g.id, G: UNO.pub(g.G), w: { n: nameOf(g.w), a: avOf(g.w) }, b: { n: nameOf(g.b), a: avOf(g.b) }, side };
}
function unoPush(g) {
  [g.w, g.b].forEach(k => toUser(k, 'uno:state', unoView(g, unoSide(g, k))));
  io.to('u:' + g.id).emit('uno:state', unoView(g, 's'));         // Zuschauer
}
function unoStart(ka, kb, fixed) {
  if (unoOf[ka] || unoOf[kb]) return null;
  const w = fixed || Math.random() < 0.5 ? ka : kb, b = w === ka ? kb : ka, g = { id: gid8(), w, b, G: UNO.init() };
  unos.set(g.id, g); unoOf[w] = unoOf[b] = g.id; unoPush(g); return g;
}

// ================= Alle gegen Alle: Vier-Spieler-Kreuzbrett =================
// Jeder Spieler hat 16 Figuren (8 Grundfiguren und 8 Bauern). Es gibt kein Schach: Wer den König eines anderen schlägt, wirft ihn aus dem Spiel.
const AV = (() => {
  // 4-Spieler-Schach wie auf der Vorlage: 12x12-Kreuzbrett, vier Eckbereiche bleiben leer.
  // Sitzreihenfolge und Farben: Blau unten, Rot links, Gelb oben, Grün rechts.
  const D = [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [-1, 1], [1, -1], [1, 1]];
  const NN = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
  const N = 12;
  const BACK = ['R', 'N', 'B', 'Q', 'K', 'B', 'N', 'R'];
  const SEATS = [
    { name: 'Unten', dir: [-1, 0], home: 10, promo: 2, color: '#1746b8' }, // Blau
    { name: 'Links', dir: [0, 1], home: 1, promo: 9, color: '#e53935' },  // Rot
    { name: 'Oben', dir: [1, 0], home: 1, promo: 9, color: '#f4c430' },   // Gelb
    { name: 'Rechts', dir: [0, -1], home: 10, promo: 2, color: '#00bd63' } // Grün
  ];
  const SEATS_FOR_COUNT = { 2: [0, 2], 3: [0, 1, 2], 4: [0, 1, 2, 3] };
  const o36 = i => i.toString(12), own = c => parseInt(c[1], 12);
  const playable = (r, c) => r >= 0 && r < N && c >= 0 && c < N && ((r >= 2 && r <= 9) || (c >= 2 && c <= 9));

  function layout(players) {
    if (!Array.isArray(players) || players.length < 2 || players.length > 4) throw new Error('Das Kreuzbrett ist für 2 bis 4 Spieler ausgelegt.');
    const seats = SEATS_FOR_COUNT[players.length];
    const b = Array(N * N).fill(''), info = [];
    players.forEach((p, pi) => {
      const seat = seats[pi], cfg = SEATS[seat];
      info[pi] = { seat, side: seat, dir: cfg.dir, home: cfg.home, promo: cfg.promo };
      for (let k = 0; k < 8; k++) {
        let br, bc, pr, pc;
        if (seat === 0) {          // unten, zieht nach oben
          br = 11; bc = 2 + k; pr = 10; pc = 2 + k;
        } else if (seat === 1) {   // links, zieht nach rechts
          br = 2 + k; bc = 0; pr = 2 + k; pc = 1;
        } else if (seat === 2) {   // oben, zieht nach unten; Aufstellung aus Sicht des Spielers gespiegelt
          br = 0; bc = 9 - k; pr = 1; pc = 9 - k;
        } else {                  // rechts, zieht nach links; Aufstellung aus Sicht des Spielers gespiegelt
          br = 9 - k; bc = 11; pr = 9 - k; pc = 10;
        }
        b[br * N + bc] = BACK[k] + o36(pi);
        b[pr * N + pc] = 'P' + o36(pi);
      }
    });
    return { N, b, info, shape: 'cross' };
  }

  function moves(g, s) {
    const n = g.N, b = g.b, c = b[s]; if (!c) return [];
    const t = c[0], o = own(c), r = (s / n) | 0, q = s % n, out = [];
    const inb = (y, x) => playable(y, x);
    const add = (y, x) => {
      if (!inb(y, x)) return;
      const d = b[y * n + x];
      if (!d || own(d) !== o) out.push(y * n + x);
    };
    if (t === 'P') {
      const [dy, dx] = g.info[o].dir, y1 = r + dy, x1 = q + dx;
      if (inb(y1, x1) && !b[y1 * n + x1]) {
        out.push(y1 * n + x1);
        const y2 = r + 2 * dy, x2 = q + 2 * dx;
        if ((dy ? r : q) === g.info[o].home && inb(y2, x2) && !b[y2 * n + x2]) out.push(y2 * n + x2);
      }
      for (const e of [-1, 1]) {
        const y = dy ? y1 : r + e, x = dy ? q + e : x1;
        if (inb(y, x)) { const d = b[y * n + x]; if (d && own(d) !== o) out.push(y * n + x); }
      }
    } else if (t === 'N') {
      for (const [a, d] of NN) add(r + a, q + d);
    } else if (t === 'K') {
      for (const [a, d] of D) add(r + a, q + d);
    } else {
      for (let i = t === 'B' ? 4 : 0; i < (t === 'R' ? 4 : 8); i++) {
        let y = r + D[i][0], x = q + D[i][1];
        while (inb(y, x)) {
          const d = b[y * n + x];
          if (d) { if (own(d) !== o) out.push(y * n + x); break; }
          out.push(y * n + x); y += D[i][0]; x += D[i][1];
        }
      }
    }
    return out;
  }

  function apply(g, from, to) {
    const n = g.N, b = g.b, c = b[from], o = own(c), cap = b[to];
    b[to] = c; b[from] = '';
    let promo = false;
    if (c[0] === 'P') {
      const cfg = g.info[o], r = (to / n) | 0, q = to % n;
      const reached = cfg.dir[0] ? r === cfg.promo : q === cfg.promo;
      if (reached) { b[to] = 'Q' + c[1]; promo = true; }
    }
    return { cap: cap || '', promo, killed: cap && cap[0] === 'K' ? own(cap) : -1 };
  }
  const eliminate = (g, o) => { for (let i = 0; i < g.b.length; i++) if (g.b[i] && own(g.b[i]) === o) g.b[i] = ''; };
  const canMove = (g, o) => { for (let i = 0; i < g.b.length; i++) if (g.b[i] && own(g.b[i]) === o && moves(g, i).length) return true; return false; };

  function create(players) {
    const L = layout(players);
    return { N: L.N, b: L.b, info: L.info, shape: L.shape, turn: 0, over: false, winner: -1, last: null, quiet: 0, log: [],
      players: players.map((p, i) => ({ k: p.k, n: p.n, seat: L.info[i].seat, col: SEATS[L.info[i].seat].color, alive: true, miss: 0 })) };
  }
  const alive = g => g.players.filter(p => p.alive).length;
  function advance(g) {
    if (alive(g) <= 1) { g.over = true; g.winner = g.players.findIndex(p => p.alive); return; }
    if (g.quiet >= 100) { g.over = true; g.winner = -1; g.log.push('Remis: 100 Züge ohne Schlagen'); return; }
    const n = g.players.length;
    for (let i = 1; i <= n; i++) {
      const j = (g.turn + i) % n;
      if (!g.players[j].alive) continue;
      if (canMove(g, j)) { g.turn = j; return; }
      g.log.push(g.players[j].n + ' kann nicht ziehen und setzt aus');
    }
    g.over = true; g.winner = -1; g.log.push('Remis: niemand kann ziehen');
  }
  function play(g, pi, from, to) {
    if (g.over) return { err: 'Das Spiel ist vorbei.' };
    if (g.turn !== pi || !g.players[pi].alive) return { err: 'Du bist nicht dran.' };
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || from >= g.b.length || to >= g.b.length) return { err: 'Ungültiger Zug.' };
    const c = g.b[from];
    if (!c || own(c) !== pi || !moves(g, from).includes(to)) return { err: 'Dieser Zug ist nicht erlaubt.' };
    const r = apply(g, from, to);
    g.last = { f: from, t: to }; g.players[pi].miss = 0;
    g.quiet = r.cap ? 0 : g.quiet + 1;
    if (r.killed >= 0) { g.players[r.killed].alive = false; eliminate(g, r.killed); g.log.push(g.players[r.killed].n + ' wurde von ' + g.players[pi].n + ' ausgeschaltet'); }
    advance(g);
    return { ok: true, ...r };
  }
  function drop(g, pi, why) {
    const p = g.players[pi]; if (!p || !p.alive || g.over) return false;
    p.alive = false; eliminate(g, pi); g.log.push(p.n + ' ' + (why || 'scheidet aus'));
    if (g.turn === pi || alive(g) <= 1) { if (alive(g) <= 1) { g.over = true; g.winner = g.players.findIndex(q => q.alive); } else advance(g); }
    return true;
  }
  return { layout, moves, create, play, drop, advance, alive, canMove, own, playable, SEATS };
})();

// ================= Partys 2.0: Normal, Turnier, Alle gegen Alle, Team =================
const parties = new Map();   // Code -> Party
const games = new Map();     // Spiel-ID -> Duell oder Team-Spiel (Server prüft jeden Zug)
const avas = new Map();      // Spiel-ID -> Alle-gegen-Alle-Spiel
const partyOf = {};          // Spieler (klein) -> Party-Code
const inGame = {};           // Spieler (klein) -> Spiel-ID
const MODES = ['normal', 'tournament', 'ava', 'team', 'uno'];
const TEAM_COLORS = ['#ffffff', '#1a1a1a', '#e53935', '#1e88e5', '#43a047', '#fdd835', '#8e24aa', '#fb8c00', '#00acc1', '#d81b60'];
const colDist = (a, b) => { const p = [1, 3, 5].map(i => parseInt(a.substr(i, 2), 16)), q = [1, 3, 5].map(i => parseInt(b.substr(i, 2), 16)), m = (p[0] + q[0]) / 2; return Math.sqrt((2 + m / 256) * (p[0] - q[0]) ** 2 + 4 * (p[1] - q[1]) ** 2 + (2 + (255 - m) / 256) * (p[2] - q[2]) ** 2); };
const ABSENT_MS = 90000;
const TCP = v => Math.max(1, Math.min(180, Math.round(+v) || 5));          // Bedenkzeit in Minuten, 1 bis 180
const gid8 = () => crypto.randomBytes(4).toString('hex');
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const nameOf = k => (users[k] && users[k].name) || k, avOf = k => (users[k] && users[k].av) | 0;
const socksOf = k => (byKey[k] || []).filter(x => x.connected !== false);
const online = k => socksOf(k).length > 0;
const toUser = (k, ev, d) => socksOf(k).forEach(x => x.emit(ev, d));
const strip = o => { const c = { ...o }; delete c.t; delete c.autoT; return c; };

function pcode() { let c; do { c = String(100000 + Math.floor(Math.random() * 900000)); } while (parties.has(c) || rooms.has(c)); return c; }
function newParty(leader) {
  const p = { code: pcode(), leader, mode: 'normal', members: [leader], settings: { tc: 5, auto: false, move: 60 }, pairs: [], pid: 1, tour: null,
    team: { teams: [{ id: 'w', name: 'Team Weiß', color: '#ffffff', members: [] }, { id: 'b', name: 'Team Schwarz', color: '#1a1a1a', members: [] }], gid: null, last: null },
    ava: { gid: null, last: null }, created: Date.now() };
  parties.set(p.code, p); return p;
}
const liveGames = p => [...games.values()].filter(g => g.party === p.code && !g.over);
function autoCancel(p) { clearTimeout(p.autoT); p.autoT = null; p.autoAt = 0; if (p.settings) p.settings.auto = false; p.pairs = (p.pairs || []).filter(x => !(x.auto && x.st === 'plan')); }
const partyBusy = p => liveGames(p).length > 0 || !!(p.tour && !p.tour.done) || !!p.ava.gid;

// ---------- Darstellung für die Spieler ----------
function gNames(g) {
  if (g.kind === 'team') return { w: g.tn.w, b: g.tn.b };
  return { w: nameOf(g.pl.w), b: nameOf(g.pl.b) };
}
function pubParty(p) {
  const keys = new Set([...p.members, p.leader]);
  const add = k => { if (k) keys.add(k); };
  p.pairs.forEach(x => { add(x.w); add(x.b); });
  if (p.tour) { p.tour.players.forEach(add); add(p.tour.champion); p.tour.rounds.forEach(r => { add(r.bye); r.matches.forEach(m => { add(m.a); add(m.b); add(m.win); }); }); }
  p.team.teams.forEach(t => t.members.forEach(add));
  const names = {}; keys.forEach(k => { names[k] = nameOf(k); });
  const a = p.ava.gid && avas.get(p.ava.gid);
  return { code: p.code, leader: p.leader, mode: p.mode, settings: p.settings, names, auto: p.autoAt || 0,
    members: p.members.map(k => ({ k, n: nameOf(k), a: avOf(k), adm: admK(k), on: online(k), g: inGame[k] || null })),
    pairs: p.pairs.map(x => ({ id: x.id, w: x.w, b: x.b, st: x.st, gid: x.gid, res: x.res })),
    tour: p.tour && { tc: p.tour.tc, players: p.tour.players, champion: p.tour.champion, done: p.tour.done, cancelled: !!p.tour.cancelled, out: p.tour.out,
      rounds: p.tour.rounds.map(r => ({ n: r.n, bye: r.bye, matches: r.matches.map(m => ({ id: m.id, a: m.a, b: m.b, st: m.st, win: m.win, gid: m.gid, draws: m.draws, why: m.why })) })) },
    team: { teams: p.team.teams, gid: p.team.gid, last: p.team.last },
    ava: { gid: p.ava.gid, last: p.ava.last, live: !!(a && !a.E.over) },
    live: liveGames(p).map(g => ({ gid: g.id, kind: g.kind, ...gNames(g), n: g.mv.length })) };
}
function gpush(p) { io.to('party:' + p.code).emit('party:state', pubParty(p)); saveParties(); }

// ---------- Schachspiele (Duell und Team) ----------
function mkGame(p, kind, tcMin) {
  const ms = tcMin * 60000, g = { id: gid8(), party: p.code, kind, tc: tcMin, S: CH.init(), keys: [], mv: [], ck: { w: ms, b: ms }, turn: 'w', last: 0, over: false, res: null, t: null, tag: {}, looks: {} };
  g.keys.push(CH.key(g.S)); games.set(g.id, g); return g;
}
const gPlayers = g => g.kind === 'team' ? [...g.team.w, ...g.team.b] : [g.pl.w, g.pl.b];
const nextKey = (g, side) => g.team[side][g.ptr[side] % g.team[side].length];
const nextInfo = g => g.kind === 'team' ? { w: nameOf(nextKey(g, 'w')), b: nameOf(nextKey(g, 'b')) } : null;
const sideOf = (g, k) => g.kind === 'team' ? (g.team.w.includes(k) ? 'w' : g.team.b.includes(k) ? 'b' : null) : (g.pl.w === k ? 'w' : g.pl.b === k ? 'b' : null);
function gSync(g) { return { mvs: g.mv, ck: clocks(g), nx: nextInfo(g) }; }
function sendStart(g, k, resume, only) {
  const side = sideOf(g, k), o = side === 'w' ? 'b' : 'w';
  const d = { code: g.id, side, kind: g.kind === 'team' ? 'team' : 'pgame', tc: g.tc, ck: clocks(g), nx: nextInfo(g), mvs: resume ? g.mv : undefined, look: g.looks && g.looks[o] || null };
  if (g.kind === 'team') { d.opp = { n: g.tn[o], e: 0, a: 0 }; d.team = { w: { n: g.tn.w, col: g.tcol.w, m: g.team.w.map(nameOf) }, b: { n: g.tn.b, col: g.tcol.b, m: g.team.b.map(nameOf) } }; }
  else { const ok = g.pl[o]; d.opp = { n: nameOf(ok), e: users[ok] ? users[ok].elo : 300, a: avOf(ok), adm: admK(ok) }; }
  (only ? [only] : socksOf(k)).forEach(x => x.emit(resume ? 'game:resume' : 'game:start', d));
}
function enter(g, k) {
  inGame[k] = g.id;
  for (const x of socksOf(k)) { if (x.data.room) leave(x); x.data.gid = g.id; x.join('g:' + g.id); }
}
function startDuel(p, w, b, tcMin, tag) {
  const g = mkGame(p, 'duel', tcMin); g.pl = { w, b }; g.tag = tag || {};
  [w, b].forEach(k => { enter(g, k); sendStart(g, k); });
  gpush(p); return g;
}
function specState(g) {
  const lm = g.mv[g.mv.length - 1];
  return { gid: g.id, kind: g.kind, b: g.S.b, t: g.S.t, last: lm ? { f: lm.f, t: lm.t } : null, ck: clocks(g), names: gNames(g), nx: nextInfo(g), over: g.over, res: g.res, n: g.mv.length, tc: g.tc, looks: g.looks || {} };
}
const specPush = g => io.to('s:' + g.id).emit('spec:state', specState(g));
// Zuschauen bei Online-/Freunde-Partien: der Server führt die Stellung mit (die Räume leiten sonst nur Züge weiter)
function specStateRoom(r) {
  const nm2 = id => ((r.u && r.u[id]) || {}).name;
  return { gid: r.code, kind: 'room', b: r.S.b, t: r.S.t, last: r.lm || null, ck: r.ck ? clocks(r) : { w: 0, b: 0 }, names: { w: nm2(r.w) || 'Weiß', b: nm2(r.b) || 'Schwarz' }, nx: null, over: !!r.over, res: r.sres || null, n: r.moves || 0, tc: r.tc, looks: r.looks || {} };
}
function specPushRoom(r) { if (r && r.S) io.to('s:' + r.code).emit('spec:state', specStateRoom(r)); }
function specTrack(r, from, to, pr) {
  if (!r.S) return;
  const m = CH.legal(r.S).find(x => x.f === from && x.t === to && (x.pr || '') === (pr || ''));
  if (!m) { r.S = null; return; }                       // unerwarteter Zug: Stellung nicht mehr sicher, Zuschauen für diese Partie endet
  r.S = CH.mk(r.S, m); r.lm = { f: from, t: to };
  specPushRoom(r);
}
function armClock(g) { clearTimeout(g.t); if (g.over || !g.last) return; g.t = setTimeout(() => finishGame(g, g.turn === 'w' ? 'b' : 'w', 'Zeit abgelaufen'), Math.max(0, g.ck[g.turn]) + 150); }
function finishGame(g, win, reason) {
  if (g.over) return;
  g.over = true; clearTimeout(g.t); g.res = { win, reason };
  io.to('g:' + g.id).emit('game:end', { win, reason });
  specPush(g);
  for (const k of gPlayers(g)) { if (inGame[k] === g.id) delete inGame[k]; for (const x of socksOf(k)) if (x.data.gid === g.id) { x.data.gid = null; x.leave('g:' + g.id); } }
  setTimeout(() => games.delete(g.id), 600000);
  const p = parties.get(g.party); if (p) gameEnded(p, g);
  saveParties();
}
function gameMove(g, s, d) {
  const u = s.data.user; if (!u || g.over || !d || !Number.isInteger(d.from) || !Number.isInteger(d.to)) return;
  const k = low(u), side = g.turn, who = g.kind === 'team' ? nextKey(g, side) : g.pl[side];
  const rej = why => s.emit('game:reject', { why, ...gSync(g) });
  if (k !== who) return rej(sideOf(g, k) ? 'Du bist nicht dran.' : 'Du spielst hier nicht mit.');
  const pr = ['q', 'r', 'b', 'n'].includes(d.promotion) ? d.promotion : '';
  const m = CH.legal(g.S).find(x => x.f === d.from && x.t === d.to && (x.pr || '') === pr);
  if (!m) return rej('Dieser Zug ist nicht erlaubt.');
  const now = Date.now();
  if (g.last) { g.ck[side] -= now - g.last; if (g.ck[side] <= 0) { g.ck[side] = 0; return finishGame(g, side === 'w' ? 'b' : 'w', 'Zeit abgelaufen'); } }
  g.S = CH.mk(g.S, m); g.keys.push(CH.key(g.S)); g.mv.push({ f: m.f, t: m.t, pr: m.pr || '' });
  g.turn = g.S.t; g.last = now; if (g.kind === 'team') g.ptr[side]++;
  const inf = CH.info(g.S, g.keys), ck = { w: Math.round(g.ck.w), b: Math.round(g.ck.b) };
  s.to('g:' + g.id).emit('game:move', { from: m.f, to: m.t, promotion: m.pr || '', by: s.id, ck, nx: nextInfo(g) });
  s.emit('game:clock', { ck, nx: nextInfo(g) });
  specPush(g);
  if (inf.end) return finishGame(g, inf.win, inf.end);
  armClock(g); saveParties();
}
function gameResign(g, s) {
  const k = s.data.user && low(s.data.user), side = sideOf(g, k);
  if (!side || g.over || (g.kind === 'team' && g.team[side][0] !== k)) return;
  finishGame(g, side === 'w' ? 'b' : 'w', 'Aufgegeben');
}
// Ein Spieler verlässt die Party mitten im Spiel
function forfeitPlayer(p, k) {
  const id = inGame[k]; delete inGame[k];
  const g = id && games.get(id), a = id && avas.get(id);
  for (const x of socksOf(k)) { x.data.gid = null; if (id) { x.leave('g:' + id); x.leave('s:' + id); } }
  if (g && !g.over) {
    const side = sideOf(g, k); if (!side) return;
    if (g.kind === 'duel') return finishGame(g, side === 'w' ? 'b' : 'w', 'hat die Party verlassen');
    g.team[side] = g.team[side].filter(x => x !== k);
    if (!g.team[side].length) return finishGame(g, side === 'w' ? 'b' : 'w', 'Team ist leer');
    io.to('g:' + g.id).emit('game:next', { nx: nextInfo(g) }); specPush(g);
  } else if (a && !a.E.over) {
    const i = a.E.players.findIndex(x => x.k === k); if (i >= 0) { AV.drop(a.E, i, 'hat die Party verlassen'); avaAfter(p, a); }
  }
}

// ---------- Normal: Paarungen, mehrere Partien gleichzeitig ----------
function pairStart(p, pr) {
  if (pr.st !== 'plan') return 'Diese Partie läuft schon.';
  for (const k of [pr.w, pr.b]) { if (!p.members.includes(k)) return nameOf(k) + ' ist nicht mehr in der Party.'; if (!online(k)) return nameOf(k) + ' ist nicht online.'; if (inGame[k]) return nameOf(k) + ' spielt gerade.'; }
  const g = startDuel(p, pr.w, pr.b, p.settings.tc, { pair: pr.id }); pr.gid = g.id; pr.st = 'live'; return '';
}
function pairEnd(p, g) {
  const pr = p.pairs.find(x => x.id === g.tag.pair); if (!pr) return;
  pr.st = 'done'; pr.res = { win: g.res.win === 'w' ? pr.w : g.res.win === 'b' ? pr.b : null, why: g.res.reason };
  if (p.pairs.filter(x => x.st === 'done').length > 30) p.pairs.splice(p.pairs.findIndex(x => x.st === 'done'), 1);
}

// ---------- Turnier (K.-o.) ----------
function tourRound(p, list, first) {
  const t = p.tour; let L = first ? shuffle([...list]) : [...list], bye = null;
  if (L.length % 2) {                                         // ungerade Zahl: ein Freilos
    const cand = L.filter(k => !t.hadBye.includes(k)), pool = cand.length ? cand : L;
    bye = pool[Math.floor(Math.random() * pool.length)]; L = L.filter(k => k !== bye); t.hadBye.push(bye);
  }
  const matches = [];
  for (let i = 0; i < L.length; i += 2) matches.push({ id: t.mid++, a: L[i], b: L[i + 1], gid: null, st: 'wait', win: null, draws: 0, since: Date.now(), why: '' });
  t.rounds.push({ n: t.rounds.length + 1, matches, bye });
}
function tourPump(p) {
  const t = p.tour; if (!t || t.done || t.cancelled) return;
  const r = t.rounds[t.rounds.length - 1]; let ch = false;
  for (const m of r.matches) {
    if (m.st !== 'wait') continue;
    const ao = online(m.a), bo = online(m.b);
    if (ao && bo && !inGame[m.a] && !inGame[m.b]) { const wh = m.draws % 2 ? m.b : m.a, g = startDuel(p, wh, wh === m.a ? m.b : m.a, t.tc, { match: m.id }); m.gid = g.id; m.st = 'live'; ch = true; continue; }
    if (Date.now() - m.since > ABSENT_MS && (!ao || !bo)) { m.win = !ao && !bo ? (Math.random() < 0.5 ? m.a : m.b) : (ao ? m.a : m.b); m.st = 'done'; m.why = 'nicht erschienen'; ch = true; }
  }
  if (ch) { tourAdvance(p); gpush(p); }
}
function tourAdvance(p) {
  const t = p.tour; if (!t || t.done || t.cancelled) return;
  const r = t.rounds[t.rounds.length - 1];
  if (r.matches.some(m => m.st !== 'done')) return;
  for (const m of r.matches) for (const k of [m.a, m.b]) if (k !== m.win && !t.out.includes(k)) t.out.push(k);
  const winners = [...r.matches.map(m => m.win), ...(r.bye ? [r.bye] : [])].filter(k => p.members.includes(k));
  if (winners.length <= 1) { t.champion = winners[0] || null; t.done = true; return; }
  tourRound(p, winners, false); tourPump(p);
}
function tourEnd(p, g) {
  const t = p.tour, m = t && t.rounds[t.rounds.length - 1].matches.find(x => x.id === g.tag.match); if (!m || t.cancelled) return;
  if (!g.res.win) {                                           // Remis: neue Partie mit getauschten Farben, nach 3 Remis entscheidet das Los
    m.draws++; m.gid = null;
    if (m.draws >= 3) { m.win = Math.random() < 0.5 ? m.a : m.b; m.st = 'done'; m.why = 'Los nach 3 Remis'; } else { m.st = 'wait'; m.since = Date.now(); }
  } else { m.win = g.pl[g.res.win]; m.st = 'done'; m.why = g.res.reason; }
  tourAdvance(p); tourPump(p);
}
function tourLeave(p, k) {                                    // wer die Party verlässt, verliert offene Turnierspiele
  const t = p.tour; if (!t || t.done) return;
  const r = t.rounds[t.rounds.length - 1];
  for (const m of r.matches) if (m.st === 'wait' && (m.a === k || m.b === k)) { m.win = m.a === k ? m.b : m.a; m.st = 'done'; m.why = 'hat die Party verlassen'; }
  tourAdvance(p);
}

function gameEnded(p, g) {
  if (g.tag.pair) pairEnd(p, g); else if (g.tag.match) tourEnd(p, g);
  else if (g.kind === 'team') { p.team.gid = null; p.team.last = { win: g.res.win, why: g.res.reason, names: g.tn }; }
  gpush(p);
}

// ---------- Team ----------
function teamStart(p) {
  const [tw, tb] = p.team.teams;
  const g = mkGame(p, 'team', p.settings.tc);
  g.team = { w: [...tw.members], b: [...tb.members] }; g.ptr = { w: 0, b: 0 }; g.tn = { w: tw.name, b: tb.name }; g.tcol = { w: tw.color, b: tb.color };
  p.team.gid = g.id; p.team.last = null;
  gPlayers(g).forEach(k => { enter(g, k); sendStart(g, k); });
  gpush(p); return g;
}

// ---------- Alle gegen Alle ----------
const avaState = a => ({ id: a.id, N: a.E.N, shape: a.E.shape || 'cross', b: a.E.b, info: a.E.info.map(x => ({ seat: x.seat, dir: x.dir, home: x.home, promo: x.promo })), now: Date.now(), turn: a.E.turn, over: a.E.over, winner: a.E.winner, last: a.E.last, log: a.E.log.slice(-6), deadline: a.deadline, move: a.move,
  players: a.E.players.map(x => ({ k: x.k, n: nameOf(x.k), a: avOf(x.k), seat: x.seat, col: x.col, alive: x.alive })) });
function avaPush(a) { io.to('party:' + a.party).emit('ava:state', avaState(a)); saveParties(); }
function avaArm(a) {
  clearTimeout(a.t); a.deadline = 0; if (a.E.over || !a.move) return;
  a.deadline = Date.now() + a.move * 1000;
  a.t = setTimeout(() => { const pl = a.E.players[a.E.turn]; pl.miss++; if (pl.miss >= 2) AV.drop(a.E, a.E.turn, 'war zu lange nicht dran'); else { a.E.log.push(pl.n + ' hat zu lange gebraucht'); AV.advance(a.E); } avaAfter(parties.get(a.party), a); }, a.move * 1000 + 100);
}
function avaAfter(p, a) {
  if (a.E.over) {
    clearTimeout(a.t); a.deadline = 0;
    a.E.players.forEach(x => { if (inGame[x.k] === a.id) delete inGame[x.k]; for (const s of socksOf(x.k)) if (s.data.gid === a.id) s.data.gid = null; });
    if (p) { p.ava.gid = null; p.ava.last = { id: a.id, winner: a.E.winner >= 0 ? a.E.players[a.E.winner].k : null, at: Date.now() }; }
    avaPush(a); if (p) gpush(p); setTimeout(() => avas.delete(a.id), 600000); return;
  }
  avaArm(a); avaPush(a);
}
function avaStart(p, keys, move) {
  const order = shuffle([...keys]), E = AV.create(order.map(k => ({ k, n: nameOf(k) })));
  const a = { id: gid8(), party: p.code, E, move, deadline: 0, t: null };
  avas.set(a.id, a); p.ava.gid = a.id; p.ava.last = null;
  order.forEach(k => { inGame[k] = a.id; for (const x of socksOf(k)) { if (x.data.room) leave(x); x.data.gid = a.id; } });
  avaArm(a); avaPush(a); gpush(p); return a;
}

// ---------- Party verlassen / schließen ----------
function partyClose(p) {
  for (const g of liveGames(p)) { g.over = true; clearTimeout(g.t); gPlayers(g).forEach(k => delete inGame[k]); }
  const a = p.ava.gid && avas.get(p.ava.gid); if (a) { clearTimeout(a.t); a.E.over = true; a.E.players.forEach(x => delete inGame[x.k]); }
  parties.delete(p.code); saveParties();
}
function partyLeave(k, reason) {
  const p = parties.get(partyOf[k]); delete partyOf[k];
  if (!p) return;
  autoCancel(p);
  p.members = p.members.filter(x => x !== k);
  p.pairs = p.pairs.filter(x => x.st !== 'plan' || (x.w !== k && x.b !== k));
  p.team.teams.forEach(t => { if (!p.team.gid) t.members = t.members.filter(x => x !== k); });
  for (const x of socksOf(k)) { x.leave('party:' + p.code); x.emit('party:gone', { why: reason || 'Du hast die Party verlassen.' }); }
  if (!p.members.length) { forfeitPlayer(p, k); return partyClose(p); }
  tourLeave(p, k);
  forfeitPlayer(p, k);
  if (p.leader === k) p.leader = p.members.find(online) || p.members[0];
  gpush(p);
}

// ---------- Speichern der Partys (Datei oder Upstash) ----------
const PFILE = path.join(DIR, 'parties.json'), PKEY = 'chess:parties';
let psaved = '', ptimer = null;
const snapshot = () => JSON.stringify({ parties: [...parties.values()].map(strip), games: [...games.values()].filter(g => !g.over).map(strip), avas: [...avas.values()].filter(a => !a.E.over).map(strip) });
function saveParties() { clearTimeout(ptimer); ptimer = setTimeout(flushParties, 200); }
async function flushParties() {
  clearTimeout(ptimer);
  const j = snapshot(); if (j === psaved) return;
  try {
    if (USE_UP) { if (!dbOk) throw new Error(dbError || 'Upstash nicht erreichbar'); await up(['SET', PKEY, j]); }
    else { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(PFILE + '.tmp', j); fs.renameSync(PFILE + '.tmp', PFILE); }
    psaved = j;
  } catch (e) { console.error('Partys speichern fehlgeschlagen:', (e && e.message) || e); ptimer = setTimeout(flushParties, 15000); }
}
async function loadParties() {
  try {
    const j = USE_UP ? await up(['GET', PKEY]) : (fs.existsSync(PFILE) ? fs.readFileSync(PFILE, 'utf8') : null);
    if (!j) return;
    const d = JSON.parse(j); psaved = j;
    for (const p of d.parties || []) { p.settings = p.settings || { tc: 5, move: 60 }; p.pairs = Array.isArray(p.pairs) ? p.pairs : []; autoCancel(p); parties.set(p.code, p); p.members.forEach(k => { partyOf[k] = p.code; }); }
    for (const g of d.games || []) { g.t = null; if (g.last) g.last = Date.now(); games.set(g.id, g); gPlayers(g).forEach(k => { inGame[k] = g.id; }); armClock(g); }   // die Zeit während des Neustarts zählt nicht
    for (const a of d.avas || []) { a.t = null; avas.set(a.id, a); a.E.players.forEach(x => { if (x.alive) inGame[x.k] = a.id; }); avaArm(a); }
    for (const p of parties.values()) if (p.tour && !p.tour.done) {   // Spiele, die beim Neustart nicht gerettet wurden, starten neu
      const r = p.tour.rounds[p.tour.rounds.length - 1];
      for (const m of r.matches) if (m.st === 'live' && !games.has(m.gid)) { m.st = 'wait'; m.gid = null; m.since = Date.now(); }
    }
    for (const p of parties.values()) for (const x of p.pairs) if (x.st === 'live' && !games.has(x.gid)) { x.st = 'plan'; x.gid = null; }
  } catch (e) { console.error('Partys laden fehlgeschlagen:', (e && e.message) || e); }
}

// ---------- Ereignisse der Spieler ----------
function leaveRooms(s) { for (const r of [...(s.rooms || s.rm || [])]) if (/^(party|g|s):/.test(r)) s.leave(r); }
function partyEvents(s) {
  const U = () => s.data.user, K = () => (U() ? low(U()) : null);
  const myParty = () => (K() ? parties.get(partyOf[K()]) : null);
  const err = m => s.emit('party:error', { message: m });
  const lead = () => {
    if (!K()) { err('Bitte zuerst anmelden.'); return null; }
    const p = myParty(); if (!p) { err('Du bist in keiner Party.'); return null; }
    if (p.leader !== K()) { err('Das darf nur der Party-Leiter.'); return null; }
    return p;
  };
  s.on('party:create', () => {
    const k = K(); if (!k) return err('Bitte zuerst anmelden.');
    if (inGame[k]) return err('Du bist gerade in einem Spiel.');
    if (partyOf[k]) partyLeave(k, 'Du hast eine neue Party erstellt.');
    leave(s);
    const p = newParty(k); partyOf[k] = p.code;
    socksOf(k).forEach(x => x.join('party:' + p.code));
    s.emit('party:created', { code: p.code }); gpush(p);
  });
  s.on('uno:act', d => {                           // Uno-Schach: Aktion eines Spielers
    const k = K(), g = k && unos.get(unoOf[k]); if (!g || !d) return;
    const r = UNO.act(g.G, unoSide(g, k), d.act);
    if (r.err) return s.emit('uno:err', { why: r.err });
    g.G = r.G; unoPush(g);
    if (g.G.ph === 'over') { delete unoOf[g.w]; delete unoOf[g.b]; setTimeout(() => unos.delete(g.id), 600000); }
  });
  s.on('uno:rematch', d => {                       // Revanche: beide müssen zustimmen, Farben werden getauscht
    const k = K(), g = k && d && unos.get(String(d.id)); if (!g || g.G.ph !== 'over' || (k !== g.w && k !== g.b)) return;
    g.rm = g.rm || {}; g.rm[k] = true;
    const o = k === g.w ? g.b : g.w;
    if (g.rm[o]) { unos.delete(g.id); unoStart(g.b, g.w, true); }
    else toUser(o, 'uno:rematch', { n: nameOf(k) });
  });
  s.on('uno:resume', () => { const k = K(), g = k && unos.get(unoOf[k]); if (g) unoPush(g); });
  s.on('uno:pstart', d => {                        // Party-Leiter startet Uno-Schach mit zwei Mitspielern
    const k = K(); if (!k) return err('Bitte zuerst anmelden.');
    const p = parties.get(partyOf[k]); if (!p || p.leader !== k) return err('Nur der Leiter kann starten.');
    const ks = [...new Set(((d && d.keys) || []).map(x => String(x).toLowerCase()))].filter(x => p.members.includes(x));
    if (ks.length !== 2) return err('Wähle genau zwei Mitspieler.');
    if (!ks.every(online)) return err('Beide Spieler müssen online sein.');
    if (ks.some(x => unos.get(unoOf[x]))) return err('Ein Spieler ist schon in einer Uno-Partie.');
    unoStart(ks[0], ks[1]);
  });
  s.on('party:invite', d => {                      // Freund in die eigene Party einladen
    const k = K(); if (!k) return err('Bitte zuerst anmelden.');
    const p = parties.get(partyOf[k]), t = String((d && d.name) || '').toLowerCase(), res = (ok2, msg) => s.emit('invite:result', { ok: ok2, msg });
    if (!p) return res(false, 'Du bist in keiner Party.');
    if (!users[t] || !(U().fr || []).includes(t)) return res(false, 'Nur Freunde können eingeladen werden.');
    if (p.members.includes(t)) return res(false, nameOf(t) + ' ist schon in der Party.');
    if (!online(t)) return res(false, nameOf(t) + ' ist gerade offline.');
    if (inGame[t]) return res(false, nameOf(t) + ' ist gerade in einem Spiel.');
    toUser(t, 'party:invited', { code: p.code, n: U().name, a: U().av | 0 });
    res(true, 'Einladung an ' + nameOf(t) + ' gesendet.');
  });
  s.on('party:join', d => {
    const k = K(); if (!k) return err('Bitte zuerst anmelden.');
    const code = String((d && d.code) || '').trim(), p = parties.get(code);
    if (!/^\d{6}$/.test(code) || !p) return err('Diese Party gibt es nicht.');
    if (partyOf[k] === code) { socksOf(k).forEach(x => x.join('party:' + code)); return gpush(p); }
    if (inGame[k]) return err('Du bist gerade in einem Spiel.');
    if (p.members.length >= 64) return err('Die Party ist voll.');
    if (partyOf[k]) partyLeave(k, 'Du bist einer anderen Party beigetreten.');
    leave(s);
    p.members.push(k); partyOf[k] = code;
    socksOf(k).forEach(x => x.join('party:' + code));
    autoCancel(p);
    gpush(p);
  });
  s.on('party:leave', () => { if (K() && partyOf[K()]) partyLeave(K()); });
  s.on('party:set', d => {
    const p = lead(); if (!p || !d) return;
    if (d.mode && MODES.includes(d.mode) && d.mode !== p.mode) { if (partyBusy(p)) return err('Erst laufende Spiele beenden.'); autoCancel(p); p.mode = d.mode; }
    const st = d.settings || {};
    if (st.tc !== undefined) { if (p.tour && !p.tour.done) return err('Die Zeit lässt sich während des Turniers nicht ändern.'); p.settings.tc = TCP(st.tc); }
    if (st.auto !== undefined) { p.settings.auto = false; autoCancel(p); }
    if (st.move !== undefined) p.settings.move = [0, 30, 60, 120].includes(+st.move) ? +st.move : 60;
    gpush(p);
  });
  s.on('party:kick', d => { const p = lead(); if (!p) return; const k = String((d && d.k) || ''); if (p.members.includes(k) && k !== p.leader) partyLeave(k, 'Du wurdest aus der Party entfernt.'); });
  s.on('party:leader', d => { const p = lead(); if (!p) return; const k = String((d && d.k) || ''); if (p.members.includes(k)) { p.leader = k; gpush(p); } });

  // Normal: Paarungen
  s.on('pairs:set', d => {
    const p = lead(); if (!p || !d || !Array.isArray(d.pairs) || p.mode !== 'normal') return;
    autoCancel(p);
    const used = new Set(p.pairs.filter(x => x.st === 'live').flatMap(x => [x.w, x.b])), plan = [];
    for (const x of d.pairs.slice(0, 40)) {
      const w = String((x && x.w) || ''), b = String((x && x.b) || '');
      if (!w || !b || w === b || !p.members.includes(w) || !p.members.includes(b)) continue;
      if (used.has(w) || used.has(b)) return err(nameOf(used.has(w) ? w : b) + ' ist schon eingeteilt.');
      used.add(w); used.add(b); plan.push({ id: p.pid++, w, b, st: 'plan', gid: null, res: null });
    }
    p.pairs = [...p.pairs.filter(x => x.st !== 'plan'), ...plan]; gpush(p);
  });
  s.on('pairs:auto', () => {
    const p = lead(); if (!p || p.mode !== 'normal') return;
    autoCancel(p);
    const busy = new Set(p.pairs.filter(x => x.st === 'live').flatMap(x => [x.w, x.b]));
    const free = shuffle(p.members.filter(k => !busy.has(k) && !inGame[k])), plan = [];
    for (let i = 0; i + 1 < free.length; i += 2) plan.push({ id: p.pid++, w: free[i], b: free[i + 1], st: 'plan', gid: null, res: null });
    p.pairs = [...p.pairs.filter(x => x.st !== 'plan'), ...plan]; gpush(p);
  });
  s.on('pairs:start', d => {
    const p = lead(); if (!p || p.mode !== 'normal') return;
    clearTimeout(p.autoT); p.autoT = null; p.autoAt = 0; p.pairs.forEach(x => { delete x.auto; });
    const list = d && d.id === 'all' ? p.pairs.filter(x => x.st === 'plan') : p.pairs.filter(x => x.st === 'plan' && x.id === (d && d.id));
    const msgs = []; for (const pr of list) { const e = pairStart(p, pr); if (e) msgs.push(e); }
    if (msgs.length) err(msgs[0]); gpush(p);
  });

  // Turnier
  s.on('tour:start', d => {
    const p = lead(); if (!p || p.mode !== 'tournament' || !d) return;
    if (p.tour && !p.tour.done) return err('Es läuft schon ein Turnier.');
    if (liveGames(p).length) return err('Erst laufende Spiele beenden.');
    const players = [...new Set((Array.isArray(d.players) ? d.players : []).map(String))].filter(k => p.members.includes(k)).slice(0, 64);
    if (players.length < 2) return err('Für ein Turnier braucht man mindestens 2 Spieler.');
    const bad = players.find(k => inGame[k]); if (bad) return err(nameOf(bad) + ' spielt gerade.');
    p.tour = { tc: TCP(d.tc !== undefined ? d.tc : p.settings.tc), players, rounds: [], hadBye: [], mid: 1, champion: null, done: false, cancelled: false, out: [] };
    p.settings.tc = p.tour.tc;
    tourRound(p, players, true); tourPump(p); gpush(p);
  });
  s.on('tour:stop', () => {
    const p = lead(); if (!p || !p.tour || p.tour.done) return;
    p.tour.cancelled = true; p.tour.done = true;
    for (const g of liveGames(p)) finishGame(g, null, 'Turnier abgebrochen');
    gpush(p);
  });

  // Team
  s.on('team:move', d => {
    const p = lead(); if (!p || p.mode !== 'team' || !d) return;
    if (p.team.gid) return err('Während des Spiels kann der Leiter Spieler nur ersetzen.');
    const k = String(d.k || ''), to = String(d.to || ''); if (!p.members.includes(k) || !['w', 'b', 'x'].includes(to)) return;
    p.team.teams.forEach(t => { t.members = t.members.filter(x => x !== k); });
    if (to !== 'x') p.team.teams.find(t => t.id === to).members.push(k);
    gpush(p);
  });
  s.on('team:name', d => {
    const p = lead(); if (!p || p.mode !== 'team' || !d || p.team.gid) return;
    const t = p.team.teams.find(x => x.id === d.id), n = String(d.name || '').replace(/[<>&"']/g, '').trim().slice(0, 20);
    if (t && n) { t.name = n; gpush(p); }
  });
  s.on('team:color', d => {
    const p = lead(); if (!p || p.mode !== 'team' || !d || p.team.gid) return;
    const t = p.team.teams.find(x => x.id === d.id), o = p.team.teams.find(x => x.id !== d.id);
    if (t && TEAM_COLORS.includes(d.color)) { if (o && colDist(d.color, o.color) < 140) return err('Die Teams brauchen deutlich verschiedene Farben.'); t.color = d.color; gpush(p); }
  });
  s.on('team:start', () => {
    const p = lead(); if (!p || p.mode !== 'team') return;
    const cur = p.team.gid && games.get(p.team.gid); if (cur && !cur.over) return err('Das Spiel läuft schon.');
    const [a, b] = p.team.teams; if (!a.members.length || !b.members.length) return err('In jedem Team muss mindestens ein Spieler sein.');
    if (colDist(a.color, b.color) < 140) { a.color = '#ffffff'; b.color = '#1a1a1a'; }
    const all = [...a.members, ...b.members], bad = all.find(k => inGame[k]); if (bad) return err(nameOf(bad) + ' spielt gerade.');
    const off = all.find(k => !online(k)); if (off) return err(nameOf(off) + ' ist nicht online.');
    teamStart(p);
  });
  s.on('team:replace', d => {
    const p = lead(); if (!p || p.mode !== 'team' || !d) return;
    const g = p.team.gid && games.get(p.team.gid); if (!g || g.over) return err('Es läuft kein Team-Spiel.');
    const out = String(d.out || ''), inn = String(d.in || ''), side = g.team.w.includes(out) ? 'w' : g.team.b.includes(out) ? 'b' : null;
    if (!side || !p.members.includes(inn) || inGame[inn] || gPlayers(g).includes(inn)) return err('Dieser Ersatzspieler ist nicht möglich.');
    g.team[side][g.team[side].indexOf(out)] = inn;
    const tm = p.team.teams.find(t => t.id === side); tm.members = tm.members.map(x => (x === out ? inn : x));
    delete inGame[out]; for (const x of socksOf(out)) { x.data.gid = null; x.leave('g:' + g.id); x.emit('game:left', {}); }
    enter(g, inn); sendStart(g, inn, true);
    io.to('g:' + g.id).emit('game:next', { nx: nextInfo(g) }); specPush(g); gpush(p);
  });

  // Alle gegen Alle
  s.on('ava:start', d => {
    const p = lead(); if (!p || p.mode !== 'ava') return;
    if (p.ava.gid) return err('Das Spiel läuft schon.');
    let keys = Array.isArray(d && d.players) ? d.players.map(String).filter(k => p.members.includes(k)) : p.members.filter(online);
    keys = [...new Set(keys)];
    if (keys.length < 2) return err('Für Alle gegen Alle braucht man mindestens 2 Spieler.');
    if (keys.length > 4) return err('Das Vier-Spieler-Brett unterstützt maximal 4 Teilnehmer.');
    const bad = keys.find(k => inGame[k]); if (bad) return err(nameOf(bad) + ' spielt gerade.');
    const mv = +((d && d.move) !== undefined ? d.move : p.settings.move);
    avaStart(p, keys, [0, 30, 60, 120].includes(mv) ? mv : 60);
  });
  s.on('ava:move', d => {
    const k = K(), id = k && inGame[k], a = id && avas.get(id); if (!a || !d) return;
    const pi = a.E.players.findIndex(x => x.k === k), r = AV.play(a.E, pi, d.from, d.to);
    if (r.err) return s.emit('ava:reject', { why: r.err, ...avaState(a) });
    avaAfter(parties.get(a.party), a);
  });
  s.on('ava:resign', () => {
    const k = K(), id = k && inGame[k], a = id && avas.get(id); if (!a) return;
    if (AV.drop(a.E, a.E.players.findIndex(x => x.k === k), 'hat aufgegeben')) avaAfter(parties.get(a.party), a);
  });
  s.on('ava:sync', () => { const p = myParty(), a = p && p.ava.gid && avas.get(p.ava.gid); if (a) s.emit('ava:state', avaState(a)); });

  // Zuschauen
  s.on('spec:join', d => {
    const k = K(), p = myParty(), g = p && games.get(String((d && d.gid) || ''));
    if (!g || g.party !== p.code) return err('Diese Partie gibt es nicht mehr.');
    if (sideOf(g, k) && !g.over) return err('Du spielst in dieser Partie mit.');
    s.join('s:' + g.id); s.emit('spec:state', specState(g));
  });
  // ---- Allgemeines Zuschauen: offene Spiele auflisten, per Liste oder Spielername beitreten ----
  s.on('watch:list', () => {
    if (!K()) return err('Bitte zuerst anmelden.');
    const out = [];
    for (const r of rooms.values()) if (r.S && !r.over && r.ck) out.push({ gid: r.code, t: 'room', w: ((r.u[r.w] || {}).name) || 'Weiß', b: ((r.u[r.b] || {}).name) || 'Schwarz', n: r.moves || 0, k: r.kind, tc: r.tc });
    for (const g of games.values()) if (!g.over) { const n = gNames(g); out.push({ gid: g.id, t: 'party', w: n.w, b: n.b, n: g.mv.length, k: g.kind, tc: g.tc }); }
    for (const g of unos.values()) if (g.G.ph !== 'over') out.push({ gid: g.id, t: 'uno', w: nameOf(g.w), b: nameOf(g.b), n: 0, k: 'uno' });
    s.emit('watch:list', { list: out.slice(0, 40) });
  });
  const watchGo = (t, id, k) => {                      // gibt '' bei Erfolg oder eine Fehlermeldung zurück
    if (t === 'uno') {
      const g = unos.get(id); if (!g || g.G.ph === 'over') return 'Diese Partie gibt es nicht mehr.';
      if (k === g.w || k === g.b) return 'Du spielst in dieser Partie mit.';
      s.join('u:' + g.id); s.emit('uno:state', unoView(g, 's')); return '';
    }
    if (t === 'room') {
      const r = rooms.get(id); if (!r || !r.S || r.over) return 'Diese Partie gibt es nicht mehr.';
      if (s.id === r.w || s.id === r.b) return 'Du spielst in dieser Partie mit.';
      s.join('s:' + r.code); s.emit('spec:state', specStateRoom(r)); return '';
    }
    const g = games.get(id); if (!g || g.over) return 'Diese Partie gibt es nicht mehr.';
    if (sideOf(g, k)) return 'Du spielst in dieser Partie mit.';
    s.join('s:' + g.id); s.emit('spec:state', specState(g)); return '';
  };
  s.on('watch:join', d => { const k = K(); if (!k) return err('Bitte zuerst anmelden.'); const m = watchGo(d && d.t, String((d && d.gid) || ''), k); if (m) err(m); });
  s.on('watch:name', d => {
    const k = K(); if (!k) return err('Bitte zuerst anmelden.');
    const n = String((d && d.name) || '').trim().toLowerCase(); if (!n) return err('Gib einen Spielernamen ein.');
    let hit = null;
    for (const r of rooms.values()) if (r.S && !r.over && r.ck && [r.w, r.b].some(i => r.u[i] && r.u[i].name.toLowerCase() === n)) hit = ['room', r.code];
    if (!hit) for (const g of games.values()) if (!g.over) { const nn = gNames(g); if ([nn.w, nn.b].some(x => String(x).toLowerCase() === n)) hit = ['party', g.id]; }
    if (!hit) for (const g of unos.values()) if (g.G.ph !== 'over' && (g.w === n || g.b === n)) hit = ['uno', g.id];
    if (!hit) return err('Für diesen Namen läuft gerade keine Partie.');
    const m = watchGo(hit[0], hit[1], k); if (m) err(m);
  });
  s.on('uno:unwatch', d => { s.leave('u:' + String((d && d.id) || '')); });
  s.on('spec:leave', d => { s.leave('s:' + String((d && d.gid) || '')); });
}
// Spieler meldet sich an (auch nach Neuladen der Seite oder Verbindungsabbruch): Party und laufendes Spiel wiederherstellen
function partyAuthed(s, u) {
  const k = low(u), p = parties.get(partyOf[k]); if (!p) return;
  s.join('party:' + p.code); s.emit('party:state', pubParty(p));
  const id = inGame[k], g = id && games.get(id);
  if (g && !g.over) { s.data.gid = id; s.join('g:' + id); sendStart(g, k, true, s); }
  const a = id && avas.get(id); if (a && !a.E.over) s.data.gid = id;
  const pa = p.ava.gid && avas.get(p.ava.gid); if (pa) s.emit('ava:state', avaState(pa));
  if (p.tour && !p.tour.done) tourPump(p);
  gpush(p);
}
function partyDisconnect(s) { const u = s.data.user; if (!u) return; const k = low(u), p = parties.get(partyOf[k]); if (p && !socksOf(k).length) gpush(p); }
setInterval(() => {
  for (const p of parties.values()) {
    if (p.tour && !p.tour.done) tourPump(p);
    if (p.members.some(online)) p.idle = 0; else if (!p.idle) p.idle = Date.now(); else if (Date.now() - p.idle > 12 * 3600e3) partyClose(p);
  }
}, 5000);


const hubQ = new Map();   // Spielecenter: Warteschlange pro Spiel
io.on('connection', s => {
  const hubLeave = () => { if (hubQ.get(s.hubG) === s) hubQ.delete(s.hubG); if (s.hubR) { s.to(s.hubR).emit('hub:end'); s.leave(s.hubR); s.hubR = null; } };
  s.on('hub:join', g => { hubLeave(); s.hubG = String(g).slice(0, 8); const o = hubQ.get(s.hubG);
    if (o && o.connected) { hubQ.delete(s.hubG); const r = 'hub' + o.id + s.id; o.join(r); s.join(r); o.hubR = s.hubR = r; o.emit('hub:start', 0); s.emit('hub:start', 1); } else hubQ.set(s.hubG, s); });
  s.on('hub:move', m => { if (s.hubR && Number.isInteger(m)) s.to(s.hubR).emit('hub:move', m); });
  s.on('hub:leave', hubLeave); s.on('disconnect', hubLeave);
  s.on('hub:sync', d => {   // Profil: Icon, Spiele, Spielzeit
    const u = s.data.user; if (!u || !d) return;
    const h = u.hub = u.hub || { own: [], time: {} };
    if (!h.f1) { h.own = h.own.filter(k => k !== 'ttt' && k !== 'flags'); h.f1 = 1; }
    h.icon = int(d.icon, 0, 11, 0);
    for (const k of ['chess', 'ttt', 'c4', 'g5', 'flags', 'pong', 'snake', 'g2048', 'memo', 'brk', 'lines', 'mole']) {
      if (Array.isArray(d.own) && d.own.includes(k) && !h.own.includes(k)) h.own.push(k);
      const t = int((d.time || {})[k], 0, 1e8, 0); if (t > (h.time[k] || 0)) h.time[k] = t;
    }
    saveUsers(); s.emit('hub:me', h);
  });
  s.data.room = null; s.data.elo = 300;
  s.emit('server:info', { persist: persistOK(), v: VERSION });
  partyEvents(s);
  const U = () => s.data.user, room = () => rooms.get(s.data.room);
  const need = () => { if (U()) return true; s.emit('room:error', { message: 'Bitte zuerst anmelden.' }); return false; };

  const ok = u => {
    if (u.admin) { u.coins = ADMIN_COINS; u.owned = Object.keys(SHOP); }
    u.fr = Array.isArray(u.fr) ? u.fr : []; u.rq = Array.isArray(u.rq) ? u.rq : []; if (u.fq === undefined) u.fq = true;
    if (u.v !== 3) { if (!(u.v >= 2)) u.elo = 300; u.v = 3; u.coins = 0; u.bots = u.bots || []; u.fr = u.fr || []; u.av = u.av | 0; saveUsers(); }   // Gold startet bei 0
    s.data.user = u; s.data.elo = u.elo;
    const k = low(u); byKey[k] = byKey[k] || []; if (!byKey[k].includes(s)) byKey[k].push(s);
    s.emit('auth:ok', { token: u.tok, profile: pub(u), shop: SHOP, cred: { salt: u.salt, hash: u.hash }, persist: persistOK(), fr: u.fr });
    partyAuthed(s, u);
  };

  // ---- Konto ----
  s.on('auth:register', d => {
    const n = String((d && d.name) || '').trim(), p = String((d && d.pass) || ''), k = n.toLowerCase();
    if (!NAME_RE.test(n)) return s.emit('auth:fail', { message: 'Name: 3 bis 16 Zeichen (Buchstaben, Zahlen, _ . -).' });
    if (p.length < 4) return s.emit('auth:fail', { message: 'Passwort: mindestens 4 Zeichen.' });
    if (users[k] || ghosts[k]) return s.emit('auth:fail', { message: 'Dieser Name ist schon vergeben. Ist es dein Name? Dann melde dich an.' });
    const salt = crypto.randomBytes(8).toString('hex');
    const u = users[k] = { name: n, salt, hash: hash(p, salt), tok: crypto.randomBytes(24).toString('hex'), coins: 0, elo: 300, owned: [], presets: [], av: 0, v: 3, bots: [], fr: [] };
    saveUsers(); ok(u);
  });
  s.on('auth:login', d => {
    const u = users[String((d && d.name) || '').trim().toLowerCase()];
    if (!u || hash(String(d.pass || ''), u.salt) !== u.hash) return s.emit('auth:fail', { message: 'Name oder Passwort stimmt nicht.' });
    ok(u);
  });
  s.on('auth:token', d => {
    const t = String((d && d.token) || '');
    let u = users[String((d && d.name) || '').toLowerCase()];
    // Name wurde auf einem anderen Gerät geändert: Konto über den Token finden
    if ((!u || u.tok !== t) && t.length === 48) u = Object.values(users).find(x => x.tok === t) || u;
    if (!u || u.tok !== t) return s.emit('auth:fail', { silent: true });
    ok(u);
  });
  s.on('auth:logout', () => { leave(s); offline(s); leaveRooms(s); s.data.gid = null; s.data.user = null; });

  // Konto nach Server-Neustart vom Gerät wiederherstellen (Name muss frei sein)
  s.on('auth:restore', d => {
    d = d || {};
    const n = String(d.name || '').trim(), k = n.toLowerCase(), p = d.profile || {};
    if (!NAME_RE.test(n) || !/^[0-9a-f]{16}$/.test(d.salt) || !/^[0-9a-f]{64}$/.test(d.hash) || !/^[0-9a-f]{48}$/.test(d.token))
      return s.emit('auth:fail', { message: 'Konto konnte nicht wiederhergestellt werden.' });
    if (users[k]) return users[k].tok === d.token ? ok(users[k]) : s.emit('auth:fail', { message: 'Dein Name ist inzwischen vergeben. Melde dich an oder wähle einen neuen Namen.' });
    const owned = [...new Set((Array.isArray(p.owned) ? p.owned : []).filter(id => SHOP[id]))];
    const bots = [...new Set((Array.isArray(p.bots) ? p.bots : []).map(Number).filter(x => Number.isInteger(x) && x >= 0 && x < BOT_R.length))];
    const cand = { name: n, coins: Math.max(0, Math.round(+p.coins) || 0), elo: int(p.elo, 100, 3000, 300), owned, bots };
    const good = !!KSEC && p.sg === pSig(cand);     // vom Server unterschrieben: nichts wurde verändert, alles wird 1:1 wiederhergestellt
    const u = users[k] = { name: n, salt: d.salt, hash: d.hash, tok: d.token,
      coins: p.v === 3 ? (good ? cand.coins : Math.min(cand.coins, 1000)) : 0, elo: p.v >= 2 ? (good ? cand.elo : Math.min(cand.elo, 600)) : 300,
      owned, bots: p.v === 3 || good ? bots : [], presets: cleanPresets(p.presets), av: int(p.av, 0, 23, 0), v: 3,
      fr: [...new Set((Array.isArray(d.fr) ? d.fr : []).map(x => String(x).toLowerCase()).filter(x => NAME_RE.test(x) && x !== k))].slice(0, 100) };
    delete ghosts[k]; saveUsers(); ok(u);
  });

  s.on('profile:save', d => {
    const u = U(); if (!u || !d) return;
    if (Array.isArray(d.presets)) u.presets = cleanPresets(d.presets);
    if (Number.isInteger(d.av) && d.av >= 0 && d.av < 24) u.av = d.av;
    saveUsers();
  });
  s.on('profile:rename', d => {
    const u = U(); if (!u) return;
    const n = String((d && d.name) || '').trim(), k = n.toLowerCase(), old = low(u);
    if (!NAME_RE.test(n)) return s.emit('profile:error', { message: 'Name: 3 bis 16 Zeichen (Buchstaben, Zahlen, _ . -).' });
    if (n === u.name) return;
    if (u.admin) return s.emit('profile:error', { message: 'Der Admin-Name ist fest.' });
    if (partyOf[old]) return s.emit('profile:error', { message: 'Verlasse zuerst deine Party, dann kannst du den Namen ändern.' });
    if (k !== old) {
      if (users[k] || ghosts[k]) return s.emit('profile:error', { message: 'Dieser Name ist schon vergeben.' });
      delete users[old]; delete saved[old]; deleted.add(old); users[k] = u;
      for (const x of Object.values(users)) if (x.fr) x.fr = x.fr.map(f => (f === old ? k : f));
      byKey[k] = byKey[old] || []; delete byKey[old];
    }
    u.name = n; saveUsers();
    s.emit('profile:update', { profile: pub(u), reward: { t: 'Name geändert' } });
  });

  // ---- Shop und Belohnungen ----
  s.on('shop:buy', d => {
    const u = U(), id = String((d && d.id) || ''), price = SHOP[id];
    if (!u || !price || u.owned.includes(id)) return;
    if (!u.admin && u.coins < price) return s.emit('shop:error', { message: 'Nicht genug Gold.' });
    if (!u.admin) u.coins -= price;
    u.owned.push(id); saveUsers();
    s.emit('profile:update', { profile: pub(u) });
  });
  s.on('bot:win', d => {                         // erster Sieg gegen eine Bot-Stufe
    const u = U(), lv = Number(d && d.lv);
    if (!u || !Number.isInteger(lv) || lv < 0 || lv >= BOT_R.length) return;
    if ((u.bots || []).includes(lv)) {                // Wiederholte Meister-Siege geben jedes Mal 10 Münzen.
      if (lv !== BOT_R.length - 1) return;
      u.coins += 10; saveUsers();
      return s.emit('profile:update', { profile: pub(u), reward: { g: 10, t: 'Meister erneut besiegt' } });
    }
    u.bots = [...(u.bots || []), lv]; u.coins += BOT_R[lv]; saveUsers();
    s.emit('profile:update', { profile: pub(u), reward: { g: BOT_R[lv], t: 'Bot Stufe ' + (lv + 1) + ' besiegt' } });
  });

  // ---- Bestenliste (Top 100). Unterschriebene Einträge, die Spieler von früher kennen, füllen sie nach einem Neustart wieder auf ----
  s.on('lb:seed', d => {
    if (!KSEC || !d || !Array.isArray(d.rows)) return;
    for (const r of d.rows.slice(0, 110)) {
      const n = String((r && r.n) || ''), k = n.toLowerCase();
      if (!NAME_RE.test(n) || users[k] || !r.s || r.s !== lSig(n, r.e, r.a) || Object.keys(ghosts).length >= 600) continue;
      ghosts[k] = { name: n, elo: int(r.e, 100, 3000, 300), av: int(r.a, 0, 23, 0) };
    }
  });
  s.on('lb:get', () => {
    const rows = Object.values(users).map(u => ({ k: low(u), n: u.name, e: u.elo, a: u.av | 0 }))
      .concat(Object.entries(ghosts).filter(([k]) => !users[k]).map(([k, g]) => ({ k, n: g.name, e: g.elo, a: g.av })));
    rows.sort((a, b) => b.e - a.e || a.n.localeCompare(b.n));
    const me = U() ? low(U()) : '';
    s.emit('lb:data', { top: rows.slice(0, 100).map(r => ({ n: r.n, e: r.e, a: r.a, s: lSig(r.n, r.e, r.a), adm: admK(r.k) })), rank: me ? rows.findIndex(r => r.k === me) + 1 : 0, total: rows.length });
  });

  // ---- Private Party ----
  s.on('room:create', d => {
    if (!need()) return;
    if (inGame[low(U())]) return s.emit('room:error', { message: 'Du bist gerade in einem Party-Spiel.' });
    leave(s); s.data.elo = U().elo;
    const code = code6();
    rooms.set(code, { code, kind: 'party', tc: tcOf(d && d.tc), w: s.id, b: null, res: {} });
    s.data.room = code; s.join(code);
    s.emit('room:created', { code });
  });
  s.on('room:join', d => {
    if (!need()) return;
    if (inGame[low(U())]) return s.emit('room:error', { message: 'Du bist gerade in einem Party-Spiel.' });
    leave(s); s.data.elo = U().elo;
    const code = String((d && d.code) || ''), r = rooms.get(code);
    if (!/^\d{6}$/.test(code) || !r) return s.emit('room:error', { message: 'Diesen Code gibt es nicht.' });
    if (r.b) return s.emit('room:error', { message: 'Die Party ist schon voll.' });
    r.b = s.id; s.data.room = code; s.join(code);
    s.emit('room:joined', { code });
    const host = sock(r.w); if (host) host.emit('room:ready', { code });
    start(r);
  });
  s.on('room:leave', () => leave(s));

  // ---- Gegnersuche je Bedenkzeit (1, 3, 5 oder 10 Minuten), Elo-nah ----
  s.on('match:join', d => {
    if (!need()) return;
    if (inGame[low(U())]) return s.emit('room:error', { message: 'Du bist gerade in einem Party-Spiel.' });
    leave(s); s.data.elo = U().elo;
    const tc = tcOf(d && d.tc);
    let best = -1;
    queue.forEach((q, i) => { if (q.tc === tc && (best < 0 || Math.abs(q.elo - s.data.elo) < Math.abs(queue[best].elo - s.data.elo))) best = i; });
    const q = best >= 0 ? queue.splice(best, 1)[0] : null, o = q && sock(q.id);
    if (!o) { queue.push({ id: s.id, elo: s.data.elo, tc }); return s.emit('queue:waiting'); }
    const [w, b] = Math.random() < 0.5 ? [s, o] : [o, s];
    s.emit('queue:matched', { elo: o.data.elo }); o.emit('queue:matched', { elo: s.data.elo });
    start(newRoom('match', tc, w, b));
  });
  s.on('match:leave', () => { queue = queue.filter(q => q.id !== s.id); });

  // ---- Im Spiel ----
  s.on('game:move', d => {
    const pg = s.data.gid && games.get(s.data.gid); if (pg) return gameMove(pg, s, d);
    const r = room();
    if (!r || !d || r.over || !Number.isInteger(d.from) || !Number.isInteger(d.to)) return;
    if (d.from < 0 || d.from > 63 || d.to < 0 || d.to > 63) return;
    const promotion = ['q', 'r', 'b', 'n'].includes(d.promotion) ? d.promotion : '';
    let ck;
    if (r.ck) {
      const side = s.id === r.w ? 'w' : 'b';
      if (side !== r.turn) return;                                  // nicht dein Zug
      const now = Date.now();
      if (r.last) { r.ck[side] -= now - r.last; if (r.ck[side] <= 0) { r.ck[side] = 0; return flag(r, side); } }   // Zeit war schon abgelaufen
      r.turn = side === 'w' ? 'b' : 'w'; r.last = now;
      clearTimeout(r.t); r.t = setTimeout(() => flag(r, r.turn), r.ck[r.turn] + 150);
      ck = { w: Math.round(r.ck.w), b: Math.round(r.ck.b) };
    }
    r.moves = (r.moves || 0) + 1;
    s.to(r.code).emit('game:move', { from: d.from, to: d.to, promotion, by: s.id, ck });
    specTrack(r, d.from, d.to, promotion);
    if (ck) s.emit('game:clock', { ck });                           // auch der ziehende Spieler bekommt die genaue Zeit
  });
  s.on('game:resign', () => { const pg = s.data.gid && games.get(s.data.gid); if (pg) return gameResign(pg, s); const r = room(); if (r) { r.over = true; clearTimeout(r.t); s.to(r.code).emit('game:resign'); r.sres = { win: s.id === r.w ? 'b' : 'w', reason: 'Aufgabe' }; specPushRoom(r); } });
  s.on('ping:t', cb => { if (typeof cb !== 'function') return; const pg = s.data.gid && games.get(s.data.gid); if (pg) return cb({ t: Date.now(), ck: clocks(pg), nx: nextInfo(pg) }); const r = room(); cb({ t: Date.now(), ck: r && r.ck ? clocks(r) : null }); });   // Laufzeit messen und Uhren abgleichen
  s.on('game:look', d => {
    const u = U(); if (!u || !d) return;
    const pg = s.data.gid && games.get(s.data.gid);
    if (pg) {
      const side = sideOf(pg, low(u)); if (!side) return;
      const other = side === 'w' ? 'b' : 'w';
      const look = cleanGameLook(d, u, side);
      pg.looks = pg.looks || {}; pg.looks[side] = look;
      s.to('g:' + pg.id).emit('game:look', look);
      if (pg.looks[other]) s.emit('game:look', pg.looks[other]);
      return;
    }
    const r = room(); if (!r) return;
    const side = s.id === r.w ? 'w' : s.id === r.b ? 'b' : null; if (!side) return;
    const other = side === 'w' ? 'b' : 'w';
    const look = cleanGameLook(d, u, side);
    r.looks = r.looks || {}; r.looks[side] = look;
    s.to(r.code).emit('game:look', look);
    if (r.looks[other]) s.emit('game:look', r.looks[other]);
  });
  s.on('game:over', d => { if (s.data.gid) return; const r = room(); if (r) { r.over = true; clearTimeout(r.t); if (!r.sres) { const sd = s.id === r.w ? 'w' : 'b', rs = d && d.res; r.sres = { win: rs === 'win' ? sd : rs === 'loss' ? (sd === 'w' ? 'b' : 'w') : null, reason: 'Partie beendet' }; } specPushRoom(r); claim(r, s, d && d.res); } });

  // ---- Freunde und Herausforderungen ----
  const sendList = () => {
    const u = U(); if (!u) return;
    const me = low(u), sent = Object.values(users).filter(x => (x.rq || []).includes(me)).map(x => x.name);
    s.emit('friend:list', { list: friendRows(u), keys: u.fr, req: (u.rq || []).map(k => users[k]).filter(Boolean).map(x => ({ n: x.name, a: x.av | 0, adm: !!x.admin })), sent });
  };
  const befriend = (u, k) => { const t = users[k]; if (!t) return; const me = low(u); if (!u.fr.includes(k)) u.fr.push(k); if (!t.fr.includes(me)) t.fr.push(me); u.rq = (u.rq || []).filter(x => x !== k); t.rq = (t.rq || []).filter(x => x !== me); saveUsers(); };
  const pushList = k => (byKey[k] || []).forEach(x => { if (x.connected !== false) x.emit('friend:refresh', {}); });
  s.on('friend:list', sendList);
  s.on('friend:add', d => {
    const u = U(); if (!u) return;
    const k = String((d && d.name) || '').trim().toLowerCase(), t = users[k], me = low(u), err = m => s.emit('friend:error', { message: m });
    if (!k) return err('Bitte einen Namen eingeben.');
    if (!t) return err('Diesen Spieler gibt es nicht.');
    if (t === u) return err('Das bist du selbst.');
    if (u.fr.includes(k)) return err('Der Spieler ist schon in deiner Liste.');
    if ((u.rq || []).includes(k)) return err(t.name + ' hat dir bereits eine Anfrage geschickt. Nimm sie unter „Anfragen“ an.');
    if (u.fr.length >= 100) return err('Maximal 100 Freunde.');
    if (t.fq === false) return err(t.name + ' nimmt keine Freundschaftsanfragen an.');
    t.rq = Array.isArray(t.rq) ? t.rq : [];
    if (t.rq.includes(me)) return err('Die Anfrage an ' + t.name + ' wurde schon gesendet.');
    t.rq.push(me); saveUsers();
    socksOf(k).forEach(x => { x.emit('friend:request', { n: u.name }); x.emit('friend:refresh', {}); });
    sendList(); s.emit('friend:ok', { message: 'Anfrage an ' + t.name + ' gesendet.' });
  });
  s.on('friend:accept', d => {
    const u = U(); if (!u) return;
    const k = String((d && d.name) || '').toLowerCase();
    if (!(u.rq || []).includes(k) || !users[k]) return s.emit('friend:error', { message: 'Diese Anfrage gibt es nicht mehr.' });
    befriend(u, k); sendList(); pushList(k); socksOf(k).forEach(x => x.emit('friend:accepted', { n: u.name }));
    s.emit('friend:ok', { message: users[k].name + ' ist jetzt dein Freund.' });
  });
  s.on('friend:decline', d => { const u = U(); if (!u) return; const k = String((d && d.name) || '').toLowerCase(); u.rq = (u.rq || []).filter(x => x !== k); saveUsers(); sendList(); });
  s.on('friend:cancel', d => { const u = U(); if (!u) return; const k = String((d && d.name) || '').toLowerCase(), t = users[k]; if (t) { t.rq = (t.rq || []).filter(x => x !== low(u)); saveUsers(); pushList(k); } sendList(); });
  s.on('friend:del', d => {
    const u = U(); if (!u) return;
    const k = String((d && d.name) || '').toLowerCase(), t = users[k];
    u.fr = u.fr.filter(x => x !== k); if (t) t.fr = t.fr.filter(x => x !== low(u));
    saveUsers(); sendList(); if (t) pushList(k);
  });
  s.on('settings:set', d => { const u = U(); if (!u || !d) return; if (d.fq !== undefined) u.fq = !!d.fq; saveUsers(); s.emit('profile:update', { profile: pub(u) }); });
  s.on('party:sync', () => { const k = U() && low(U()), p = k && parties.get(partyOf[k]); if (p) s.emit('party:state', pubParty(p)); });
  s.on('invite:send', d => {
    const u = U(); if (!u) return;
    const k = String((d && d.name) || '').toLowerCase(), t = users[k], res = (ok2, msg) => s.emit('invite:result', { ok: ok2, msg });
    if (!t || !u.fr.includes(k)) return res(false, 'Nur Freunde können herausgefordert werden.');
    if (s.data.room || s.data.gid) return res(false, 'Du bist gerade in einem Spiel.');
    const targets = onSocks(k).filter(x => !x.data.room && !x.data.gid);
    if (!targets.length) return res(false, t.name + ' ist gerade offline oder im Spiel.');
    const id = crypto.randomBytes(6).toString('hex'), tc = tcOf(d && d.tc), mode = d && d.mode === 'uno' ? 'uno' : 'chess';
    if (mode === 'uno' && (unoOf[low(u)] || unoOf[k])) return res(false, 'Ihr seid gerade in einer Uno-Partie.');
    invites.set(id, { from: s.id, tk: k, tc, mode });
    targets.forEach(x => x.emit('invite:incoming', { id, n: u.name, a: u.av | 0, e: u.elo, tc, mode }));
    res(true, 'Anfrage an ' + t.name + ' gesendet …');
    setTimeout(() => { if (invites.delete(id)) res(false, t.name + ' hat nicht geantwortet.'); }, 60000);
  });
  s.on('invite:reply', d => {
    const id = String((d && d.id) || ''), u = U(), inv = invites.get(id);
    if (!u || !inv || low(u) !== inv.tk) return;
    invites.delete(id);
    const a = sock(inv.from);
    if (!d.accept) return a && a.emit('invite:result', { ok: false, msg: u.name + ' hat abgelehnt.' });
    if (!a || !a.data.user || a.data.room || s.data.room || a.data.gid || s.data.gid) {
      s.emit('invite:result', { ok: false, msg: 'Die Anfrage ist nicht mehr gültig.' });
      return a && a.emit('invite:result', { ok: false, msg: 'Die Anfrage ist nicht mehr gültig.' });
    }
    if (inv.mode === 'uno') return unoStart(low(a.data.user), low(u));
    const [w, b] = Math.random() < 0.5 ? [a, s] : [s, a];
    start(newRoom('friend', inv.tc, w, b));      // Freundes-Spiel: kein Elo, kein Gold
  });

  s.on('disconnect', () => { leave(s); offline(s); partyDisconnect(s); });
});

const PORT = process.env.PORT || 3000;
function ensureAdmin() {
  const tok = KSEC ? (sig('admintok') + sig('admintok2')).slice(0, 48) : crypto.randomBytes(24).toString('hex');
  let u = users.admin;
  if (!u) u = users.admin = { name: 'Admin', coins: 0, elo: 300, owned: [], presets: [], av: 14, v: 3, bots: [], fr: [], rq: [], fq: true };
  Object.assign(u, { name: 'Admin', salt: ADMIN_SALT, hash: ADMIN_HASH, tok, admin: true, coins: ADMIN_COINS, owned: Object.keys(SHOP) });
  saveUsers();
}
loadUsers().then(ensureAdmin).then(loadParties).then(() => web.listen(PORT, () => console.log('Schach läuft auf Port ' + PORT)));

module.exports = { web };
