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
if (typeof module !== 'undefined') module.exports = AV;
