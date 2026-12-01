const { spawn } = require('child_process');
const { check } = require('./ssrf');

function classify(raw) {
  let u; try { u = new URL(raw); } catch { throw new Error('Invalid URL'); }
  if (!/^https?:$/.test(u.protocol)) throw new Error('Only http(s) links are allowed');
  const h = u.hostname.toLowerCase().replace(/^(www|m|music)\./, '');
  let id = null;
  if (h === 'youtu.be') id = u.pathname.slice(1, 12);
  else if (h === 'youtube.com') id = u.searchParams.get('v') || (/^\/(embed|shorts|live)\/([\w-]{11})/.exec(u.pathname) || [])[2];
  if (id && /^[\w-]{11}$/.test(id)) return { type: 'youtube', id };
  const p = u.pathname.toLowerCase();
  if (/\.(mp4|webm|ogg|m4v)$/.test(p)) return { type: 'mp4' };
  if (/\.m3u8$/.test(p)) return { type: 'hls' };
  return { type: 'site' };
}

function run(cmd, args, timeoutMs, cap) {
  return new Promise((resolve, reject) => {
    const c = spawn(cmd, args, { windowsHide: true });   // argument array, never a shell
    let out = '', over = false;
    const t = setTimeout(() => { c.kill(); reject(new Error('Extraction timed out')); }, timeoutMs);
    c.stdout.on('data', d => { out += d; if (out.length > cap) { over = true; c.kill(); } });
    c.on('error', e => { clearTimeout(t); reject(new Error(e.code === 'ENOENT' ? 'yt-dlp not found. Install it or set YTDLP_PATH in .env' : e.message)); });
    c.on('close', code => {
      clearTimeout(t);
      if (over) return reject(new Error('Extractor output too large'));
      code === 0 ? resolve(out) : reject(new Error('Extraction failed. Site unsupported or yt-dlp outdated (run scripts\\update-ytdlp.bat)'));
    });
  });
}

async function extract(url, maxH) {
  await check(url);
  const h = +maxH || 720;
  const extra = (process.env.YTDLP_EXTRA_ARGS || '').split(/\s+/).filter(Boolean);
  const args = ['--dump-single-json', '--no-playlist', '--no-warnings', '-f',
    `best[ext=mp4][height<=${h}]/best[height<=${h}]/best`, ...extra, '--', url];
  const j = JSON.parse(await run(process.env.YTDLP_PATH || 'yt-dlp', args, 30000, 5e6));
  const f = j.url ? j : (j.requested_formats && j.requested_formats[0]) || (j.formats && j.formats[j.formats.length - 1]);
  if (!f || !f.url) throw new Error('No playable stream found');
  await check(f.url);   // extractor output is untrusted too
  return {
    title: String(j.title || 'video').slice(0, 120), url: f.url,
    headers: f.http_headers || j.http_headers || {},
    kind: /m3u8/.test(f.protocol || '') || /\.m3u8/.test(f.url) ? 'hls' : 'mp4',
  };
}
module.exports = { classify, extract };
