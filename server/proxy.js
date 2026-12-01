// Token-only media proxy (never accepts raw URLs). Range support, HLS rewriting, re-resolve on expiry.
const crypto = require('crypto');
const { safeGet } = require('./ssrf');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const tokens = new Map();
let active = 0;

function clean(h) {
  const o = {};
  for (const [k, v] of Object.entries(h || {})) if (!/^(accept-encoding|host|range|content-length|connection)$/i.test(k)) o[k] = v;
  return o;
}
function makeToken(room, url, headers = {}, refresh = null) {
  const t = crypto.randomBytes(16).toString('base64url');
  tokens.set(t, { url, headers: clean(headers), roomId: room.id, exp: Date.now() + 6 * 3600e3, refresh });
  return t;
}
const dropRoom = id => { for (const [k, v] of tokens) if (v.roomId === id) tokens.delete(k); };
setInterval(() => { const n = Date.now(); for (const [k, v] of tokens) if (v.exp < n) tokens.delete(k); }, 600000).unref();

async function readText(s, max = 2e6) {
  let n = 0; const c = [];
  for await (const x of s) { n += x.length; if (n > max) throw new Error('too big'); c.push(x); }
  return Buffer.concat(c).toString('utf8');
}

function rewrite(text, base, tok, maxH) {
  const mk = u => '/proxy/' + makeToken({ id: tok.roomId }, new URL(u, base).href, tok.headers);
  const lines = text.split(/\r?\n/);
  const hs = lines.map(l => l.startsWith('#EXT-X-STREAM-INF') && /RESOLUTION=\d+x(\d+)/.exec(l)).filter(Boolean).map(m => +m[1]);
  const canDrop = hs.length && Math.min(...hs) <= maxH;
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    let l = lines[i];
    if (canDrop && l.startsWith('#EXT-X-STREAM-INF')) { const m = /RESOLUTION=\d+x(\d+)/.exec(l); if (m && +m[1] > maxH) { i++; continue; } }
    if (l.startsWith('#')) l = l.replace(/URI="([^"]+)"/g, (_, u) => `URI="${mk(u)}"`);
    else if (l.trim()) l = mk(l.trim());
    out.push(l);
  }
  return out.join('\n');
}

async function handler(req, res) {
  const tok = tokens.get(req.params.token);
  if (!tok || tok.exp < Date.now()) return res.sendStatus(404);
  if (active >= (+process.env.MAX_PROXY_STREAMS || 20)) return res.status(503).send('Server busy');
  active++;
  let up, done = false;
  const finish = () => { if (!done) { done = true; active--; if (up) up.destroy(); } };
  res.on('close', finish);
  const hdrs = () => ({ 'User-Agent': UA, ...tok.headers, ...(req.headers.range ? { Range: req.headers.range } : {}) });
  try {
    up = await safeGet(tok.url, hdrs());
    if ([401, 403, 410].includes(up.statusCode) && tok.refresh && Date.now() - (tok.refreshedAt || 0) > 30000) {
      up.resume(); tok.refreshedAt = Date.now();
      const d = await tok.refresh();
      tok.url = d.url; tok.headers = clean(d.headers);
      up = await safeGet(tok.url, hdrs());
    }
    const ct = String(up.headers['content-type'] || '');
    if (/mpegurl/i.test(ct) || /\.m3u8(\?|$)/i.test(tok.url)) {
      const text = await readText(up);
      const body = text.startsWith('#EXTM3U') ? rewrite(text, tok.url, tok, +process.env.MAX_HEIGHT || 720) : text;
      return res.status(up.statusCode).set({ 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-store' }).send(body);
    }
    res.status(up.statusCode);
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) if (up.headers[h]) res.set(h, up.headers[h]);
    up.on('error', () => {});
    // if upstream dies early, close the viewer's connection too so the player re-requests (Range) instead of hanging
    up.on('close', () => { if (!up.complete && !res.writableEnded) res.destroy(); });
    up.pipe(res);
  } catch (e) {
    if (!res.headersSent) res.status(502).send('Upstream error'); else res.destroy();
    finish();
  }
}
module.exports = { makeToken, dropRoom, handler, rewrite };
