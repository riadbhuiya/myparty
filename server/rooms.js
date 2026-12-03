const crypto = require('crypto');
const rooms = new Map();

const hash = (pw, salt = crypto.randomBytes(16)) => ({ salt: salt.toString('hex'), h: crypto.scryptSync(pw, salt, 32).toString('hex') });
const verify = (pw, { salt, h }) => crypto.timingSafeEqual(crypto.scryptSync(pw, Buffer.from(salt, 'hex'), 32), Buffer.from(h, 'hex'));
const cleanName = n => String(n || '').replace(/[\x00-\x1f\x7f<>]/g, '').trim().slice(0, 24) || 'Guest-' + crypto.randomBytes(2).toString('hex');
const cleanText = t => String(t || '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').trim().slice(0, 500);

function create(password) {
  const id = crypto.randomBytes(8).toString('base64url');
  const r = {
    id, hostKey: crypto.randomBytes(16).toString('base64url'), pw: password ? hash(password) : null,
    locked: false, perm: 'host', fails: [], quality: +process.env.MAX_HEIGHT || 720,
    video: null, vseq: 0, playback: { status: 'paused', position: 0, updatedAt: Date.now(), speed: 1, version: 0 },
    users: new Map(), blocked: new Set(), chat: [], emptySince: Date.now(),
    ids: new Map(), seen: new Map(), mseq: 0, images: new Map(), imageBytes: 0, overlay: null,
  };
  rooms.set(id, r); return r;
}
const position = (pb, now = Date.now()) => pb.status === 'playing' ? pb.position + (now - pb.updatedAt) / 1000 * pb.speed : pb.position;
function setPlayback(r, status, pos) {
  const pb = r.playback; pb.status = status; pb.position = Math.max(0, Number.isFinite(+pos) ? +pos : 0);
  pb.updatedAt = Date.now(); pb.version++;
}
const hostKeyOk = (r, k) => { const a = Buffer.from(String(k || '')), b = Buffer.from(r.hostKey); return a.length === b.length && crypto.timingSafeEqual(a, b); };
// ---- chat: identities, messages, reactions ----
const PALETTE = ['#ff7b7b', '#ffb86b', '#f1e05a', '#7be39a', '#5fd7e8', '#7aa7ff', '#b69cff', '#ff8fd2', '#a3e635', '#f59e0b'];
const EMOJI = ['👍', '❤️', '😂', '😮', '😢', '🔥', '👏', '😍'];
function identity(r, clientId) {   // stable per person in a room; uid is public, clientId never leaves the server
  let i = r.ids.get(clientId);
  if (!i) { i = { uid: crypto.randomBytes(5).toString('hex'), color: PALETTE[r.ids.size % PALETTE.length] }; r.ids.set(clientId, i); }
  return i;
}
function addMsg(r, base) {
  const m = { id: ++r.mseq, ts: Date.now(), reactions: new Map(), ...base };
  r.chat.push(m); if (r.chat.length > 200) r.chat.shift();
  return m;
}
const pub = m => ({
  id: m.id, ts: m.ts, system: !!m.system, edited: !!m.edited, deleted: !!m.deleted, uid: m.uid, from: m.from, color: m.color, text: m.text,
  replyTo: m.replyTo || null, image: m.image || null,
  reactions: Object.fromEntries([...m.reactions].map(([e, s]) => [e, [...s]])),
});
function toggleReaction(r, msgId, emoji, uid) {
  const m = r.chat.find(x => x.id === msgId);
  if (!m || m.system || m.deleted || !EMOJI.includes(emoji)) return null;
  let s = m.reactions.get(emoji); if (!s) { s = new Set(); m.reactions.set(emoji, s); }
  s.has(uid) ? s.delete(uid) : s.add(uid);
  if (!s.size) m.reactions.delete(emoji);
  return pub(m);
}

// reply-quote snapshot, kept in sync when the original is edited or deleted
const snap = m => ({ id: m.id, from: m.from, text: m.deleted ? '' : String(m.text || '').slice(0, 80), image: !m.deleted && !!m.image, deleted: !!m.deleted });
function refreshQuotes(r, m) { const out = []; for (const x of r.chat) if (x.replyTo && x.replyTo.id === m.id) { x.replyTo = snap(m); out.push(x); } return out; }
function editMsg(r, id, uid, text) {   // only the author can edit; returns messages to re-send, or null
  const m = r.chat.find(x => x.id === id);
  if (!m || m.system || m.deleted || m.uid !== uid) return null;
  text = cleanText(text);
  if (!text && !m.image) return null;
  m.text = text; m.edited = true;
  return [m, ...refreshQuotes(r, m)].map(pub);
}
function deleteMsg(r, id, uid, isHost) {   // author or host; really removes text, reactions and the stored image
  const m = r.chat.find(x => x.id === id);
  if (!m || m.system || m.deleted || (m.uid !== uid && !isHost)) return null;
  let overlayCleared = false;
  if (m.image) {
    const im = r.images.get(m.image.id);
    if (im) { r.images.delete(m.image.id); r.imageBytes -= im.buf.length; }
    if (r.overlay && r.overlay.id === m.image.id) { r.overlay = null; overlayCleared = true; }
  }
  m.deleted = true; m.text = ''; m.image = null; m.replyTo = null; m.reactions = new Map();
  return { updates: [m, ...refreshQuotes(r, m)].map(pub), overlayCleared };
}

// read receipts: one "seen up to message N" number per person (only ever increases)
function markSeen(r, uid, upTo) {
  upTo = +upTo;
  if (!Number.isInteger(upTo) || upTo <= 0 || upTo > r.mseq) return null;
  if (upTo <= (r.seen.get(uid) || 0)) return null;
  r.seen.set(uid, upTo); return upTo;
}

// ---- images (memory only) ----
const ROOM_IMG_CAP = 50 * 1024 * 1024;
function sniff(b) {
  if (!Buffer.isBuffer(b) || b.length < 12) return null;
  if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return 'image/jpeg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]))) return 'image/png';
  const h = b.toString('latin1', 0, 6); if (h === 'GIF87a' || h === 'GIF89a') return 'image/gif';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;   // anything else (incl. SVG) is refused
}
function storeImage(r, buf, uid) {
  const mime = sniff(buf);
  if (!mime) throw new Error('Unsupported image (use JPEG, PNG, GIF or WebP)');
  const id = crypto.randomBytes(12).toString('base64url');
  r.images.set(id, { buf, mime, uid, ts: Date.now() }); r.imageBytes += buf.length;
  while (r.imageBytes > ROOM_IMG_CAP && r.images.size > 1) {   // evict oldest first
    const [k, v] = r.images.entries().next().value;
    r.images.delete(k); r.imageBytes -= v.buf.length;
    if (r.overlay && r.overlay.id === k) r.overlay = null;
  }
  return { id, mime };
}
module.exports = { markSeen, snap, editMsg, deleteMsg, identity, addMsg, pub, toggleReaction, sniff, storeImage, EMOJI, PALETTE, rooms, create, hash, verify, cleanName, cleanText, position, setPlayback, hostKeyOk };
