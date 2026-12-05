require('dotenv').config();
const crypto = require('crypto'), path = require('path'), http = require('http'), express = require('express'), { Server } = require('socket.io');
const R = require('./rooms'), P = require('./proxy'), { classify, extract } = require('./resolver');

const app = express(), server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e4 });
const PUB = path.join(__dirname, '..', 'public');

// Only the admin can create rooms. If ADMIN_PASSWORD is missing/short, a random one is generated for this run.
let ADMIN = process.env.ADMIN_PASSWORD || '';
if (ADMIN.length >= 8) console.log(`Admin password loaded from environment (${ADMIN.length} characters).`);
if (ADMIN.length < 8) {
  ADMIN = crypto.randomBytes(9).toString('base64url');
  console.log(`\n  ADMIN_PASSWORD not set (or under 8 chars). Temporary admin password for this run:\n  ${ADMIN}\n  Put ADMIN_PASSWORD=... (8+ chars) in .env to keep one.\n`);
}
const sha = x => crypto.createHash('sha256').update(String(x)).digest();
const safeEq = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
const genPw = () => crypto.randomBytes(8).toString('base64url');

const CSP = "default-src 'self'; script-src 'self' https://www.youtube.com https://s.ytimg.com https://cdnjs.cloudflare.com; " +
  "worker-src 'self' blob:; frame-src https://www.youtube.com https://www.youtube-nocookie.com; media-src * blob: data:; img-src * data: blob:; " +
  "style-src 'self' 'unsafe-inline'; connect-src 'self' http: https: ws: wss:";
app.disable('x-powered-by');
app.use((q, s, n) => { s.set({ 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin' }); n(); });
app.use(express.json({ limit: '2kb' }));
app.use(express.static(PUB));

// rate limiting
const hits = new Map();
const hit = (key, max, win) => { const n = Date.now(), a = (hits.get(key) || []).filter(t => n - t < win); a.push(n); hits.set(key, a); return a.length <= max; };
setInterval(() => hits.clear(), 600000).unref();
const isLoop = a => /^(::1|127\.|::ffff:127\.)/.test(a || '');
const ipOf = (addr, h) => (isLoop(addr) && h['cf-connecting-ip']) || addr;   // trust the tunnel header only from loopback
const bucket = () => { let t = 10, last = Date.now(); return (cost = 1) => { const n = Date.now(); t = Math.min(10, t + (n - last) / 1000 * 2); last = n; if (t < cost) return false; t -= cost; return true; }; };

app.post('/api/rooms', (req, res) => {
  const ip = ipOf(req.socket.remoteAddress, req.headers);
  if (!hit('admin:' + ip, 8, 60000)) { console.log(`[create] refused: too many attempts from ${ip}`); return res.status(429).json({ error: 'Too many attempts. Wait a minute.' }); }
  const b = req.body || {};
  if (!safeEq(b.adminPassword || '', ADMIN)) { console.log(`[create] refused: wrong admin password from ${ip}`); return res.status(401).json({ error: 'Wrong admin password' }); }
  let pw = typeof b.password === 'string' ? b.password.slice(0, 100) : '';
  if (pw && pw.length < 8) { console.log('[create] refused: room password under 8 characters'); return res.status(400).json({ error: 'Room password must be at least 8 characters' }); }
  if (!pw) pw = genPw();   // every room always has a password
  const r = R.create(pw);
  console.log(`[create] room ${r.id.slice(0, 4)}... created`);
  res.json({ roomId: r.id, hostKey: r.hostKey, password: pw });
});
app.get('/api/rooms/:id/public', (req, res) => {
  const r = R.rooms.get(req.params.id);
  res.json(r ? { exists: true, needsPassword: !!r.pw, locked: r.locked } : { exists: false });
});
app.get('/proxy/:token', P.handler);

// Uploads: kept in memory only, per room. Needs the per-session token issued at join.
app.post('/api/rooms/:id/upload', express.raw({ type: 'image/*', limit: '8mb' }), (req, res) => {
  if (!hit('up:' + ipOf(req.socket.remoteAddress, req.headers), 30, 60000)) return res.status(429).json({ error: 'Slow down' });
  const r = R.rooms.get(req.params.id), tok = String(req.headers['x-upload-token'] || '');
  const u = r && tok && [...r.users.values()].find(x => x.token === tok);
  if (!u) return res.status(403).json({ error: 'Not allowed' });
  try { res.json(R.storeImage(r, req.body, u.uid)); } catch (e) { res.status(400).json({ error: e.message }); }
});
app.get('/img/:rid/:id', (req, res) => {   // ids are unguessable (96 bits); links exist only in that room's chat
  const r = R.rooms.get(req.params.rid), im = r && r.images.get(req.params.id);
  if (!im) return res.sendStatus(404);
  res.set({ 'Content-Type': im.mime, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=3600', 'Content-Security-Policy': "default-src 'none'; sandbox" });
  res.send(im.buf);
});
app.get('/healthz', (q, s) => s.send('ok'));
app.get('/room/:id', (q, s) => s.sendFile(path.join(PUB, 'index.html')));
app.use((err, req, res, next) => res.status(err.status || 400).json({ error: err.type === 'entity.too.large' ? 'File too large (max 8 MB)' : 'Bad request' }));

const stateOf = r => ({ video: r.video, playback: r.playback, serverTime: Date.now(), perm: r.perm, locked: r.locked, quality: r.quality, overlay: r.overlay });
const usersOf = r => [...r.users.values()].map(u => ({ id: u.id, uid: u.uid, color: u.color, name: u.name, isHost: u.isHost }));

async function loadVideo(r, url, keep) {
  const c = classify(url);
  let v;
  if (c.type === 'youtube') v = { mode: 'embed', kind: 'youtube', youtubeId: c.id, title: 'YouTube video' };
  else if (c.type === 'mp4' || c.type === 'hls') v = { mode: 'direct', kind: c.type, playableUrl: url, title: 'Video' };
  else {
    const d = await extract(url, r.quality);
    const token = P.makeToken(r, d.url, d.headers, () => extract(url, r.quality));
    v = { mode: 'proxied', kind: d.kind, playableUrl: '/proxy/' + token, title: d.title };
  }
  const pos = keep ? R.position(r.playback) : 0;
  r.video = { ...v, vid: ++r.vseq, sourceUrl: url };
  r.overlay = null;
  R.setPlayback(r, 'paused', pos);
}

io.on('connection', sock => {
  const ip = ipOf(sock.handshake.address, sock.handshake.headers);
  const ok = bucket();
  let room = null, user = null;
  const push = () => io.to(room.id).emit('state', stateOf(room));
  const pushUsers = () => io.to(room.id).emit('users', usersOf(room));
  const say = text => io.to(room.id).emit('chat', R.pub(R.addMsg(room, { system: true, text })));
  const can = () => user.isHost || room.perm === 'everyone';
  const deny = () => sock.emit('error', { message: 'Only the host can do that (this room is host-only).' });
  const guard = (fn, cost = 1) => (...a) => {
    if (!room || !user || !room.users.has(sock.id) || !ok(cost)) return;
    Promise.resolve().then(() => fn(...a)).catch(e => sock.emit('error', { message: e.message }));
  };

  sock.on('ping', (t0, cb) => typeof cb === 'function' && cb({ t0, serverTime: Date.now() }));

  sock.on('join', (p, ack) => {
    if (typeof ack !== 'function' || !p || room) return;
    if (!hit('join:' + ip, 15, 60000)) return ack({ error: 'Too many attempts. Wait a minute.' });
    const r = R.rooms.get(String(p.roomId));
    if (!r) return ack({ error: 'Room not found' });
    const clientId = String(p.clientId || '').slice(0, 40), isHost = R.hostKeyOk(r, p.hostKey);
    if (r.blocked.has(clientId)) return ack({ error: 'You were removed from this room' });
    if (!isHost) {
      if (r.locked) return ack({ error: 'Room is locked' });
      r.fails = r.fails.filter(t => Date.now() - t < 600000);
      if (r.fails.length >= 10) return ack({ error: 'Too many wrong passwords. Room is closed to new joins for a few minutes.' });
      if (r.pw && !R.verify(String(p.password || ''), r.pw)) { r.fails.push(Date.now()); return ack({ error: 'Wrong password' }); }
    }
    for (const [id, u] of r.users) if (u.clientId === clientId) {
      r.users.delete(id);
      const old = io.sockets.sockets.get(id);
      if (old && old !== sock) { old.emit('replaced'); old.disconnect(true); }
    }
    const idn = R.identity(r, clientId);
    room = r; user = { id: sock.id, clientId, uid: idn.uid, color: idn.color, name: R.cleanName(p.name), isHost, token: crypto.randomBytes(16).toString('base64url') };
    r.users.set(sock.id, user); sock.join(r.id);
    ack({ ok: true, you: { id: sock.id, uid: user.uid, color: user.color, isHost, uploadToken: user.token }, chat: r.chat.map(R.pub), emoji: R.EMOJI, seen: Object.fromEntries(r.seen) });
    say(user.name + ' joined'); pushUsers(); sock.emit('state', stateOf(r));
  });

  for (const type of ['play', 'pause', 'seek']) {
    sock.on(type, guard(p => {
      if (!can()) return sock.emit('state', stateOf(room));   // revert the sender
      R.setPlayback(room, type === 'play' ? 'playing' : type === 'pause' ? 'paused' : room.playback.status, p && p.position);
      push();
    }));
  }
  sock.on('load', guard(async url => {
    if (!can()) return deny();
    await loadVideo(room, String(url).slice(0, 2000), false); push();
  }, 4));
  sock.on('clear', guard(() => {
    if (!can()) return deny();
    room.video = null; room.overlay = null; R.setPlayback(room, 'paused', 0); push();
  }));
  sock.on('reload', guard(async () => {   // re-resolve (fresh links) and keep the current position, paused
    if (!can()) return deny();
    if (!room.video || !room.video.sourceUrl) return;
    await loadVideo(room, room.video.sourceUrl, true); push();
  }, 4));
  sock.on('loadfailed', guard(vid => {
    const v = room.video;
    if (!v || v.vid !== vid || v.mode !== 'direct') return;
    const t = P.makeToken(room, v.playableUrl, { Referer: new URL(v.playableUrl).origin + '/' });
    room.video = { ...v, mode: 'proxied', playableUrl: '/proxy/' + t, vid: ++room.vseq };
    push();
  }, 3));
  sock.on('chat', guard(p => {
    if (typeof p === 'string') p = { text: p };
    if (!p || typeof p !== 'object') return;
    const text = R.cleanText(p.text); let image = null, replyTo = null;
    if (p.imageId) {
      const im = room.images.get(String(p.imageId));
      if (!im || im.uid !== user.uid) return;
      image = { id: String(p.imageId), mime: im.mime };
    }
    if (!text && !image) return;
    const t = p.replyTo && room.chat.find(x => x.id === +p.replyTo && !x.system && !x.deleted);
    if (t) replyTo = R.snap(t);
    io.to(room.id).emit('chat', R.pub(R.addMsg(room, { uid: user.uid, from: user.name, color: user.color, text, image, replyTo })));
  }));
  sock.on('edit', guard(p => {   // authors edit their own messages
    const ups = R.editMsg(room, +(p && p.id), user.uid, p && p.text);
    if (ups) for (const u of ups) io.to(room.id).emit('msgupdate', u);
  }));
  sock.on('delete', guard(p => {   // authors delete their own; the host can delete any
    const r = R.deleteMsg(room, +(p && p.id), user.uid, user.isHost);
    if (!r) return;
    for (const u of r.updates) io.to(room.id).emit('msgupdate', u);
    if (r.overlayCleared) push();
  }));
  sock.on('seen', guard(upTo => {   // "I have seen messages up to N"
    const v = R.markSeen(room, user.uid, upTo);
    if (v) sock.to(room.id).emit('seen', { uid: user.uid, upTo: v });
  }, 0.5));
  sock.on('typing', guard(() => sock.to(room.id).emit('typing', { uid: user.uid, name: user.name }), 0.5));
  sock.on('react', guard(p => {
    const m = p && R.toggleReaction(room, +p.id, String(p.emoji), user.uid);
    if (m) io.to(room.id).emit('reaction', { id: m.id, reactions: m.reactions });
  }));
  sock.on('showimage', guard(id => {   // put a chat photo on everyone's player (needs control permission)
    if (!can()) return deny();
    if (!room.images.has(String(id))) return;
    if (room.playback.status === 'playing') R.setPlayback(room, 'paused', R.position(room.playback));
    room.overlay = { id: String(id), by: user.name }; push();
  }));
  sock.on('closeimage', guard(() => { if (!can()) return deny(); room.overlay = null; push(); }));

  const host = (name, fn, cost) => sock.on(name, guard(a => { if (user.isHost) return fn(a); }, cost));
  host('perm', m => { room.perm = m === 'host' ? 'host' : 'everyone'; push(); });
  host('lock', v => { room.locked = !!v; push(); });
  host('password', pw => {
    pw = typeof pw === 'string' ? pw.slice(0, 100) : '';
    if (pw.length < 8) throw new Error('Password must be at least 8 characters');
    room.pw = R.hash(pw);
  });
  host('quality', async q => {
    room.quality = [480, 720, 1080, 4320].includes(+q) ? +q : 720; push();
    if (room.video && room.video.mode === 'proxied' && room.video.sourceUrl) { await loadVideo(room, room.video.sourceUrl, true); push(); }
  }, 4);
  host('kick', id => {
    const u = room.users.get(id); if (!u || u.isHost) return;
    room.blocked.add(u.clientId);
    const npw = genPw(); room.pw = R.hash(npw); sock.emit('newpw', npw);   // kicking also rotates the room password
    const s = io.sockets.sockets.get(id); if (s) { s.emit('kicked'); s.disconnect(true); }
  });

  sock.on('disconnect', () => {
    if (!room) return;
    if (room.users.delete(sock.id)) { say(user.name + ' left'); pushUsers(); }
    if (!room.users.size) room.emptySince = Date.now();
  });
});

setInterval(() => {
  for (const [id, r] of R.rooms) if (!r.users.size && Date.now() - r.emptySince > 600000) { R.rooms.delete(id); P.dropRoom(id); }
}, 60000).unref();

const port = +process.env.PORT || 8080, hostAddr = process.env.HOST || '0.0.0.0';
server.listen(port, hostAddr, () => console.log(`MyParty running on http://${hostAddr}:${port}`));
