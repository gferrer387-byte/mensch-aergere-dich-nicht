// Mensch ärgere dich nicht – Server ohne Abhängigkeiten (nur Node.js)
// Start: node server.js   (Port über Umgebungsvariable PORT, Standard 3000)
const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 3000;
const INDEX = fs.readFileSync(path.join(__dirname, "index.html"));
const COLOR_NAMES = ["Rot","Blau","Gelb","Grün","Orange","Lila","Pink","Türkis","Braun","Schwarz"];

const rooms = new Map(); // code -> {seats:{}, game:null, clients:Set, touched}

function getRoom(code) {
  let r = rooms.get(code);
  if (!r) { r = { seats: {}, game: null, clients: new Set(), touched: Date.now(), seq: 0 }; rooms.set(code, r); }
  r.touched = Date.now();
  return r;
}

// ---------- Regeln ----------
function trackOf(S, i, p) { return (i * S.L + p) % S.N; }
function occ(S, t) {
  for (let i = 0; i < S.order.length; i++) {
    const c = S.order[i], P = S.pieces[c];
    for (let k = 0; k < 4; k++) { const p = P[k]; if (p >= 0 && p < S.N && trackOf(S, i, p) === t) return { c, k, i }; }
  }
  return null;
}
function stepMoves(S, i, d) {
  const c = S.order[i], P = S.pieces[c], N = S.N, ms = [];
  P.forEach((p, k) => {
    if (p === -1) return;
    const np = p + d; if (np > N + 3) return;
    if (np >= N) { for (let q = Math.max(p + 1, N); q <= np; q++) if (P.includes(q)) return; ms.push({ k, to: np, s: d }); return; }
    const o = occ(S, trackOf(S, i, np)); if (o && o.c === c) return;
    ms.push({ k, to: np, s: d, hit: o ? o.c : null });
  });
  return ms;
}
function movesFor(S, i, d1, d2) {
  const c = S.order[i], P = S.pieces[c], out = [];
  if (d1 === 6 || d2 === 6) P.forEach((p, k) => { if (p === -1) { const o = occ(S, trackOf(S, i, 0)); if (!o || o.c !== c) out.push({ k, to: 0, out: true, s: 0, hit: o ? o.c : null }); } });
  if (out.length) return out; // Mit einer 6 ist Rausbringen Pflicht
  const ms = stepMoves(S, i, d1 + d2); if (ms.length) return ms;
  // Geht mit der Summe nichts, darf mit einem einzelnen Würfel gezogen werden
  const single = stepMoves(S, i, Math.max(d1, d2)); if (d1 !== d2) single.push(...stepMoves(S, i, Math.min(d1, d2)));
  return single;
}
function nextTurn(S) {
  S.rolled = false; S.tries = 0;
  for (let j = 0; j < S.order.length; j++) { S.cur = (S.cur + 1) % S.order.length; if (!S.winners.includes(S.order[S.cur])) break; }
}

// ---------- Aktionen ----------
function cleanName(n) { return String(n || "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 16); }

function act(room, pid, a) {
  const S = room.game;
  switch (a.type) {
    case "join": {
      const c = Number(a.color), name = cleanName(a.name);
      if (!(c >= 0 && c < 10)) return "Ungültige Farbe";
      if (!name) return "Bitte Namen eingeben";
      if (S && S.phase !== "lobby") return "Das Spiel läuft schon";
      if (room.seats[c] && room.seats[c].pid !== pid) return "Farbe ist schon vergeben";
      for (const k in room.seats) if (room.seats[k].pid === pid) delete room.seats[k];
      room.seats[c] = { pid, name };
      return null;
    }
    case "rename": {
      const name = cleanName(a.name); if (!name) return null;
      for (const k in room.seats) if (room.seats[k].pid === pid) room.seats[k].name = name;
      return null;
    }
    case "leave": {
      if (S && S.phase !== "lobby") return "Das Spiel läuft schon";
      for (const k in room.seats) if (room.seats[k].pid === pid) delete room.seats[k];
      return null;
    }
    case "start": {
      if (S && S.phase === "play") return "Das Spiel läuft schon";
      const order = Object.keys(room.seats).map(Number).sort((x, y) => x - y);
      if (order.length < 2) return "Mindestens 2 Spieler nötig";
      if (!order.some(c => room.seats[c].pid === pid)) return "Nur Mitspieler können starten";
      const n = order.length, L = 2 * Math.min(7, Math.max(3, Math.round((56 / n - 2) / 2))) + 2, N = n * L, pieces = {}, names = {}, pids = {};
      order.forEach(c => { pieces[c] = [-1, -1, -1, -1]; names[c] = room.seats[c].name; pids[c] = room.seats[c].pid; });
      room.game = { phase: "play", order, n, L, N, pieces, names, pids, cur: 0, die: 0, dice: [6, 6], rolls: 0, rolled: false, tries: 0, winners: [],
        msg: "Los geht's! " + names[order[0]] + " (" + COLOR_NAMES[order[0]] + ") beginnt." };
      return null;
    }
    case "roll": {
      if (!S || S.phase !== "play") return "Kein Spiel aktiv";
      const i = S.cur, c = S.order[i], nm = S.names[c];
      if (S.pids[c] !== pid) return "Du bist nicht dran";
      if (S.rolled) return "Erst eine Figur ziehen";
      const d1 = 1 + Math.floor(Math.random() * 6), d2 = 1 + Math.floor(Math.random() * 6);
      S.dice = [d1, d2]; S.die = d1 + d2; S.rolls = (S.rolls || 0) + 1;
      const ms = movesFor(S, i, d1, d2), t = nm + " würfelt " + d1 + " + " + d2;
      if (ms.length) { S.rolled = true; S.msg = t + (ms[0].out ? " – eine 6! Figur rausbringen." : (ms[0].s === S.die ? " = " + S.die + ". Figur wählen." : " – mit der Summe geht nichts, ein einzelner Würfel zählt.")); }
      else if (d1 === d2) { S.msg = t + ": Pasch, aber kein Zug möglich. Nochmal würfeln!"; }
      else {
        const three = !S.pieces[c].some(p => p >= 0 && p < S.N);
        S.tries = (S.tries || 0) + 1;
        if (three && S.tries < 3) { const r = 3 - S.tries; S.msg = t + " – noch " + r + (r > 1 ? " Versuche" : " Versuch") + " für eine 6."; }
        else { S.msg = t + " – kein Zug möglich."; nextTurn(S); S.msg += " Jetzt ist " + S.names[S.order[S.cur]] + " dran."; }
      }
      return null;
    }
    case "move": {
      if (!S || S.phase !== "play") return "Kein Spiel aktiv";
      const i = S.cur, c = S.order[i], nm = S.names[c];
      if (S.pids[c] !== pid) return "Du bist nicht dran";
      if (!S.rolled) return "Erst würfeln";
      const all = movesFor(S, i, S.dice[0], S.dice[1]).filter(x => x.k === Number(a.k)); const m = all.find(x => x.s === Number(a.s)) || all[0];
      if (!m) return "Dieser Zug geht nicht";
      let msg = nm + (m.out ? " bringt eine Figur raus." : " zieht Figur " + (m.k + 1) + ".");
      if (m.to < S.N) { const o = occ(S, trackOf(S, i, m.to)); if (o && o.c !== c) { S.pieces[o.c][o.k] = -1; msg += " " + S.names[o.c] + " wurde rausgeworfen! 😈"; } }
      S.pieces[c][m.k] = m.to;
      if (S.pieces[c].every(p => p >= S.N) && !S.winners.includes(c)) { S.winners.push(c); msg += " 🎉 " + nm + " ist komplett im Ziel – Platz " + S.winners.length + "!"; }
      const rest = S.order.filter(x => !S.winners.includes(x));
      if (rest.length <= 1) { if (rest.length) S.winners.push(rest[0]); S.phase = "end"; S.rolled = false; msg += " Spiel vorbei! Gewonnen hat " + S.names[S.winners[0]] + "."; }
      else if ((S.dice[0] === S.dice[1] || m.out) && !S.winners.includes(c)) { S.rolled = false; S.tries = 0; msg += " " + nm + " darf nochmal würfeln" + (m.out ? "." : " (Pasch)."); }
      else { nextTurn(S); msg += " " + S.names[S.order[S.cur]] + " ist dran."; }
      S.msg = msg;
      return null;
    }
    case "reset": {
      const isPlayer = Object.values(room.seats).some(s => s.pid === pid);
      if (!isPlayer) return "Nur Mitspieler können neu starten";
      room.game = null;
      return null;
    }
  }
  return "Unbekannte Aktion";
}

// Zustand für Clients (ohne die geheimen Spieler-IDs anderer)
function view(room, pid) {
  const seats = {};
  for (const c in room.seats) seats[c] = { name: room.seats[c].name, me: room.seats[c].pid === pid };
  let game = null;
  if (room.game) {
    const g = room.game, mine = {};
    for (const c in g.pids) mine[c] = g.pids[c] === pid;
    game = Object.assign({}, g, { pids: undefined, mine });
  }
  return { seats, game, seq: room.seq };
}

function broadcast(room) {
  room.seq++;
  for (const cl of room.clients) {
    try { cl.res.write("data: " + JSON.stringify(view(room, cl.pid)) + "\n\n"); } catch (e) {}
  }
}

function roomCode(s) { return /^[a-z0-9]{3,12}$/.test(s || "") ? s : null; }

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
    return res.end(INDEX);
  }
  if (req.method === "GET" && url.pathname === "/events") {
    const code = roomCode(url.searchParams.get("r")), pid = String(url.searchParams.get("pid") || "").slice(0, 40);
    if (!code || !pid) { res.writeHead(400); return res.end(); }
    const room = getRoom(code);
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no" });
    res.write("retry: 2000\n\n");
    const cl = { res, pid };
    room.clients.add(cl);
    res.write("data: " + JSON.stringify(view(room, pid)) + "\n\n");
    req.on("close", () => room.clients.delete(cl));
    return;
  }
  if (req.method === "POST" && url.pathname === "/api") {
    let body = "";
    req.on("data", ch => { body += ch; if (body.length > 4000) req.destroy(); });
    req.on("end", () => {
      let a; try { a = JSON.parse(body); } catch (e) { res.writeHead(400); return res.end(); }
      const code = roomCode(a.room), pid = String(a.pid || "").slice(0, 40);
      if (!code || !pid) { res.writeHead(400); return res.end(); }
      const room = getRoom(code);
      const err = act(room, pid, a);
      if (!err) broadcast(room);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: !err, error: err || undefined }));
    });
    return;
  }
  if (url.pathname === "/health") { res.writeHead(200); return res.end("ok"); }
  res.writeHead(404); res.end("Nicht gefunden");
});

// Verbindungen wach halten und alte Räume aufräumen
setInterval(() => {
  const now = Date.now();
  for (const [code, r] of rooms) {
    for (const cl of r.clients) { try { cl.res.write(": ping\n\n"); } catch (e) {} }
    if (r.clients.size === 0 && now - r.touched > 12 * 3600 * 1000) rooms.delete(code);
  }
}, 25000);

server.listen(PORT, () => console.log("Mensch ärgere dich nicht läuft auf Port " + PORT));
