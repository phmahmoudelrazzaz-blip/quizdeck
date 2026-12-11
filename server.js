// QuizDeck: presentation slides with live audience quizzes.
// Run: npm install && npm start   (set PRESENTER_PASSWORD before going live)
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const QRCode = require('qrcode');

const PORT = process.env.PORT || 3000;
const PASSWORD = process.env.PRESENTER_PASSWORD || 'changeme';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
let store;
try { store = require('./storage')(process.env, DATA_DIR); } catch (e) { console.error('Could not open storage:', e.message); process.exit(1); }

// ---------- storage ----------
let decks = [];
// Writes run one at a time, in order, so the latest state always lands last.
let queue = Promise.resolve();
const enqueue = fn => (queue = queue.then(fn).catch(e => console.error('Save failed:', e.message)));
const saveDecks = () => enqueue(() => store.saveDecks(decks));
const wrap = fn => (req, res) => Promise.resolve(fn(req, res)).catch(e => { console.error(e); res.status(500).json({ error: 'Server error, please try again.' }); });
const newId = (n = 8) => crypto.randomBytes(n).toString('hex').slice(0, n);

function cleanDeck(d) {
  const str = (v, max = 4000) => String(v ?? '').slice(0, max);
  const slides = (Array.isArray(d.slides) ? d.slides : []).slice(0, 300).map(s => {
    if (s && s.type === 'quiz') {
      const options = (Array.isArray(s.options) ? s.options : []).map(o => str(o, 200)).filter(o => o.trim()).slice(0, 6);
      let correct = Number.isInteger(+s.correct) ? +s.correct : 0;
      if (correct < 0 || correct >= options.length) correct = 0;
      return { type: 'quiz', question: str(s.question, 500), options, correct,
        seconds: Math.min(300, Math.max(5, +s.seconds || 20)), points: Math.min(5000, Math.max(0, +s.points || 1000)) };
    }
    return { type: 'content', title: str(s?.title, 300), body: str(s?.body), image: str(s?.image, 2000) };
  });
  return { title: str(d.title, 200) || 'Untitled deck', slides };
}

// ---------- auth ----------
const tokens = new Set();
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const auth = (req, res, next) => tokens.has(req.get('x-token')) ? next() : res.status(401).json({ error: 'Please sign in again.' });

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

app.post('/api/login', (req, res) => {
  if (!safeEq(req.body?.password || '', PASSWORD)) return res.status(401).json({ error: 'Wrong password.' });
  const t = newId(32); tokens.add(t); res.json({ token: t, defaultPassword: PASSWORD === 'changeme' });
});
app.get('/api/health', (req, res) => res.json({ ok: true }));
app.get('/api/check', auth, (req, res) => res.json({ ok: true }));

app.get('/api/decks', auth, (req, res) => res.json(decks.map(d => ({ id: d.id, title: d.title, slides: d.slides.length, quizzes: d.slides.filter(s => s.type === 'quiz').length }))));
app.get('/api/decks/:id', auth, (req, res) => { const d = decks.find(x => x.id === req.params.id); d ? res.json(d) : res.status(404).json({ error: 'Deck not found.' }); });
app.post('/api/decks', auth, wrap(async (req, res) => { const d = { id: newId(), ...cleanDeck(req.body || {}) }; decks.push(d); await saveDecks(); res.json(d); }));
app.put('/api/decks/:id', auth, wrap(async (req, res) => {
  const i = decks.findIndex(x => x.id === req.params.id); if (i < 0) return res.status(404).json({ error: 'Deck not found.' });
  decks[i] = { id: decks[i].id, ...cleanDeck(req.body || {}) }; await saveDecks(); res.json(decks[i]);
}));
app.delete('/api/decks/:id', auth, wrap(async (req, res) => { decks = decks.filter(x => x.id !== req.params.id); await saveDecks(); res.json({ ok: true }); }));

app.get('/api/results', auth, wrap(async (req, res) => {
  await queue;
  const list = (await store.listResults())
    .map(r => ({ id: r.id, deckTitle: r.deckTitle, startedAt: r.startedAt, endedAt: r.endedAt, players: r.players.length, questions: r.questions.length }))
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  res.json(list);
}));
app.get('/api/results/:id', auth, wrap(async (req, res) => { await queue; const r = await store.getResult(req.params.id); r ? res.json(r) : res.status(404).json({ error: 'Not found.' }); }));
app.delete('/api/results/:id', auth, wrap(async (req, res) => { await enqueue(() => store.delResult(req.params.id)); res.json({ ok: true }); }));
app.get('/api/results/:id/csv', wrap(async (req, res) => {
  if (!tokens.has(req.query.token)) return res.status(401).send('Please sign in again.');
  await queue; const r = await store.getResult(req.params.id); if (!r) return res.status(404).send('Not found');
  const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const head = ['Rank', 'Name', 'Score', 'Correct', ...r.questions.map((x, i) => `Q${i + 1}: ${x.question}`)];
  const rows = r.players.map((p, i) => [i + 1, p.name, p.score, p.correct, ...r.questions.map(x => {
    const a = p.answers[x.slide]; return a ? `${x.options[a.choice] ?? ''} (${a.correct ? '+' + a.points : 'wrong'})` : 'no answer'; })]);
  res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', `attachment; filename="results-${r.id}.csv"`)
    .send('\ufeff' + [head, ...rows].map(row => row.map(q).join(',')).join('\r\n'));
}));

app.get('/api/qr', async (req, res) => {
  res.set('Content-Type', 'image/svg+xml').send(await QRCode.toString(String(req.query.text || '').slice(0, 500), { type: 'svg', margin: 1 }));
});

// ---------- live sessions ----------
const server = http.createServer(app);
const io = new Server(server);
const sessions = new Map(); // code -> session

function newCode() { let c; do { c = String(100000 + crypto.randomInt(900000)); } while (sessions.has(c)); return c; }

app.post('/api/sessions', auth, (req, res) => {
  const deck = decks.find(x => x.id === req.body?.deckId); if (!deck) return res.status(404).json({ error: 'Deck not found.' });
  const code = newCode();
  const s = { code, id: new Date().toISOString().slice(0, 10).replace(/-/g, '') + '-' + newId(6), deck: JSON.parse(JSON.stringify(deck)),
    index: 0, phase: 'slide', players: new Map(), startedAt: new Date().toISOString(), endedAt: null, timer: null, qStart: 0, lastActive: Date.now(),
    lobby: true, privacy: { names: true, results: true } };
  sessions.set(code, s); persist(s); res.json({ code });
});
app.get('/api/sessions/:code', (req, res) => { const s = sessions.get(req.params.code); s && !s.endedAt ? res.json({ ok: true, title: s.deck.title }) : res.status(404).json({ error: 'No live presentation with that code.' }); });

const slideOf = s => s.deck.slides[s.index] || { type: 'content', title: '', body: '' };
function ranking(s) {
  return [...s.players.values()].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}
function persist(s) {
  const questions = s.deck.slides.map((x, i) => ({ ...x, slide: i })).filter(x => x.type === 'quiz')
    .map(x => ({ slide: x.slide, question: x.question, options: x.options, correct: x.correct, asked: [...s.players.values()].some(p => p.answers[x.slide]) || s.asked?.has(x.slide) }));
  const snapshot = JSON.parse(JSON.stringify({ id: s.id, code: s.code, deckTitle: s.deck.title, startedAt: s.startedAt, endedAt: s.endedAt, questions,
    players: ranking(s).map(p => ({ name: p.name, score: p.score, correct: Object.values(p.answers).filter(a => a.correct).length, answers: p.answers })) }));
  enqueue(() => store.putResult(snapshot));
}
function distribution(s) {
  const q = slideOf(s); const counts = q.options.map(() => 0);
  for (const p of s.players.values()) { const a = p.answers[s.index]; if (a) counts[a.choice]++; }
  return counts;
}
function hostState(s) {
  const q = slideOf(s), out = { code: s.code, title: s.deck.title, index: s.index, total: s.deck.slides.length, slide: q, phase: s.phase,
    players: [...s.players.values()].map(p => ({ name: p.name, online: p.sockets.size > 0 })), ended: !!s.endedAt };
  if (q.type === 'quiz') {
    out.answered = [...s.players.values()].filter(p => p.answers[s.index]).length;
    if (s.phase === 'question') out.remaining = Math.max(0, q.seconds * 1000 - (Date.now() - s.qStart));
    out.counts = distribution(s); // the shared screen only draws these after reveal
    out.next = s.deck.slides[s.index + 1] ? (s.deck.slides[s.index + 1].title || s.deck.slides[s.index + 1].question || '') : '';
  }
  out.lobby = s.lobby; out.privacy = s.privacy;
  // Full list for the private console: rank, online, this slide's answer.
  out.roster = ranking(s).map(p => ({ name: p.name, score: p.score, online: p.sockets.size > 0, ans: p.answers[s.index] || null,
    correct: Object.values(p.answers).filter(a => a.correct).length }));
  if (s.phase === 'reveal' || s.endedAt) out.leaderboard = ranking(s).slice(0, 10).map(p => ({ name: p.name, score: p.score, gained: p.answers[s.index]?.points || 0 }));
  return out;
}
function playerState(s, p) {
  const q = slideOf(s), rank = ranking(s).indexOf(p) + 1;
  const out = { title: s.deck.title, name: p.name, score: p.score, rank, of: s.players.size, phase: s.phase, ended: !!s.endedAt, type: q.type };
  if (q.type === 'content') out.slideTitle = q.title;
  else {
    out.question = q.question; out.options = q.options; out.mine = p.answers[s.index] || null;
    if (s.phase === 'question') out.remaining = Math.max(0, q.seconds * 1000 - (Date.now() - s.qStart));
    if (s.phase === 'reveal') out.correct = q.correct;
  }
  return out;
}
function broadcast(s) {
  s.lastActive = Date.now();
  io.to('host:' + s.code).emit('host:state', hostState(s));
  for (const p of s.players.values()) for (const id of p.sockets) io.to(id).emit('play:state', playerState(s, p));
}
function reveal(s) {
  clearTimeout(s.timer); s.timer = null;
  if (s.phase !== 'question') return;
  s.phase = 'reveal'; persist(s); broadcast(s);
}

io.on('connection', socket => {
  let host = null, player = null, sess = null;

  socket.on('host:attach', ({ token, code } = {}, ack) => {
    const s = sessions.get(String(code)); if (!tokens.has(token) || !s) return ack?.({ error: 'Session not found. Start it again from the dashboard.' });
    host = s; socket.join('host:' + s.code); ack?.({ ok: true }); socket.emit('host:state', hostState(s));
  });
  socket.on('host:goto', ({ index } = {}) => {
    const s = host; if (!s || s.endedAt) return;
    const i = Math.max(0, Math.min(s.deck.slides.length - 1, +index || 0));
    if (s.phase === 'question') reveal(s);
    s.lobby = false; s.index = i; s.phase = slideOf(s).type === 'quiz' && [...s.players.values()].some(p => p.answers[i]) ? 'reveal' : 'slide'; broadcast(s);
  });
  socket.on('host:start', () => {
    const s = host; if (!s || s.endedAt || slideOf(s).type !== 'quiz' || s.phase !== 'slide') return;
    (s.asked ||= new Set()).add(s.index);
    s.lobby = false; s.phase = 'question'; s.qStart = Date.now(); s.timer = setTimeout(() => reveal(s), slideOf(s).seconds * 1000 + 300); broadcast(s);
  });
  socket.on('host:reveal', () => host && reveal(host));
  socket.on('host:lobby', ({ on } = {}) => { const s = host; if (!s || s.endedAt) return; s.lobby = !!on; broadcast(s); });
  socket.on('host:privacy', ({ names, results } = {}) => {
    const s = host; if (!s) return; s.privacy = { names: !!names, results: !!results }; broadcast(s);
  });
  socket.on('host:end', () => {
    const s = host; if (!s || s.endedAt) return; if (s.phase === 'question') reveal(s);
    s.endedAt = new Date().toISOString(); persist(s); broadcast(s);
  });

  socket.on('play:join', ({ code, name, pid } = {}, ack) => {
    const s = sessions.get(String(code || '').trim()); if (!s || s.endedAt) return ack?.({ error: 'No live presentation with that code.' });
    let p = pid && s.players.get(String(pid));
    if (!p) {
      name = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 24);
      if (!name) return ack?.({ error: 'Please type your name.' });
      if ([...s.players.values()].some(x => x.name.toLowerCase() === name.toLowerCase())) return ack?.({ error: 'That name is taken. Try adding an initial.' });
      if (s.players.size >= 200) return ack?.({ error: 'This presentation is full.' });
      p = { id: newId(16), name, score: 0, answers: {}, sockets: new Set() }; s.players.set(p.id, p); persist(s);
    }
    player = p; sess = s; p.sockets.add(socket.id);
    ack?.({ ok: true, pid: p.id, name: p.name }); broadcast(s);
  });
  socket.on('play:answer', ({ choice } = {}) => {
    const s = sess, p = player; if (!s || !p || s.phase !== 'question' || p.answers[s.index]) return;
    const q = slideOf(s); choice = +choice; if (!Number.isInteger(choice) || choice < 0 || choice >= q.options.length) return;
    const ms = Date.now() - s.qStart, limit = q.seconds * 1000; if (ms > limit + 500) return;
    const correct = choice === q.correct, points = correct ? Math.round(q.points * (0.5 + 0.5 * Math.max(0, 1 - ms / limit))) : 0;
    p.answers[s.index] = { choice, correct, points, ms }; p.score += points;
    if ([...s.players.values()].every(x => x.answers[s.index])) reveal(s); else broadcast(s);
  });
  socket.on('disconnect', () => { if (player) { player.sockets.delete(socket.id); if (sess) broadcast(sess); } });
});

// Forget finished or idle sessions after 12 hours (their results stay saved).
setInterval(() => { for (const [c, s] of sessions) if (Date.now() - s.lastActive > 12 * 3600e3) sessions.delete(c); }, 3600e3).unref();

store.init().then(() => store.loadDecks()).then(d => { decks = d; server.listen(PORT, () => {
  console.log(`QuizDeck running on http://localhost:${PORT}  (presenter: /host), saving to ${store.kind}`);
  if (PASSWORD === 'changeme') console.log('Warning: set PRESENTER_PASSWORD; the default password is "changeme".');
});
}).catch(e => { console.error('Could not open storage:', e.message); process.exit(1); });
