// Watch Party client. Core (players + sync engine) is plain JS; the UI below is thin DOM code.
const $ = (s, r = document) => r.querySelector(s);
const app = document.getElementById('app');
const rid = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const btn = (text, cls, fn) => { const b = el('button', cls, text); b.type = 'button'; if (fn) b.onclick = fn; return b; };
const fmtTime = ts => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const REACT = ['👍', '❤️', '😂', '😮', '😢', '🔥', '👏', '😍'];
const EMOJIS = ('😀 😃 😄 😁 😆 😅 😂 🤣 😊 😇 🙂 😉 😍 🥰 😘 😋 😜 🤪 😎 🤩 🥳 😏 😒 😞 😔 😢 😭 😤 😡 😱 😨 😴 🤔 🙄 😬 🤗 🤫 🥵 🥶 😈 ' +
  '👍 👎 👏 🙌 🙏 💪 👀 ❤️ 🧡 💛 💚 💙 💜 🖤 💔 🔥 ✨ 🎉 🍿 🍻 🍆 🍑 💦 😏 😳 🥺 😩').split(' ');

/* ---------------- players (common interface) ---------------- */
class NativePlayer {
  constructor(stage, v, emit) {
    const e = this.v = document.createElement('video');
    e.controls = true; e.playsInline = true; e.preload = 'auto'; stage.append(e);
    this.ready = false;
    e.addEventListener('loadedmetadata', () => { this.ready = true; emit('ready'); });
    e.addEventListener('play', () => emit('play'));
    e.addEventListener('pause', () => emit('pause'));
    e.addEventListener('seeked', () => emit('seek'));
    e.addEventListener('error', () => emit('error'));
    if (v.kind === 'hls' && window.Hls && Hls.isSupported()) {
      const h = this.hls = new Hls(); h.loadSource(v.playableUrl); h.attachMedia(e);
      h.on(Hls.Events.ERROR, (ev, d) => { if (d.fatal) emit('error'); });
    } else e.src = v.playableUrl;
  }
  play() { return this.v.play(); }
  pause() { this.v.pause(); }
  seek(s) { this.v.currentTime = s; }
  getTime() { return this.v.currentTime || 0; }
  setRate(r) { this.v.playbackRate = r; }
  destroy() { if (this.hls) this.hls.destroy(); this.v.removeAttribute('src'); this.v.load(); this.v.remove(); }
}

let ytLoading;
const loadYT = () => ytLoading ||= new Promise(ok => {
  if (window.YT && YT.Player) return ok();
  window.onYouTubeIframeAPIReady = ok;
  const s = document.createElement('script'); s.src = 'https://www.youtube.com/iframe_api'; document.head.append(s);
});
class YouTubePlayer {
  constructor(stage, v, emit) {
    this.ready = false; this.emit = emit; this.dead = false;
    const d = document.createElement('div'); stage.append(d);
    loadYT().then(() => {
      if (this.dead) return;
      this.yt = new YT.Player(d, {
        videoId: v.youtubeId, width: '100%', height: '100%', playerVars: { playsinline: 1, rel: 0 },
        events: {
          onReady: () => { this.ready = true; this.poll = setInterval(() => this.tick(), 500); emit('ready'); },
          onStateChange: e => { if (e.data === 1) emit('play'); else if (e.data === 2) emit('pause'); },
          onError: () => emit('error'),
        },
      });
    });
  }
  tick() {
    const t = this.getTime(), n = Date.now();
    if (this.last) {
      const exp = this.last.t + (this.playing ? (n - this.last.n) / 1000 : 0);
      if (Math.abs(t - exp) > 1.5) this.emit('seek');
    }
    this.last = { t, n }; this.playing = this.yt.getPlayerState() === 1;
  }
  play() { this.yt.playVideo(); }
  pause() { this.yt.pauseVideo(); }
  seek(s) { this.yt.seekTo(s, true); this.last = null; }
  getTime() { return this.yt.getCurrentTime() || 0; }
  setRate(r) { try { this.yt.setPlaybackRate(r); } catch {} }
  destroy() { this.dead = true; clearInterval(this.poll); if (this.yt && this.yt.destroy) this.yt.destroy(); }
}

/* ---------------- pages ---------------- */
const m = /^\/room\/([\w-]+)/.exec(location.pathname);
m ? roomPage(m[1]) : homePage();

function homePage() {
  app.innerHTML = `<div class="card"><h1>Watch Party</h1><p>Create a room and share the link with your friends.</p>
    <input id="admin" type="password" placeholder="Admin password"><input id="pw" type="password" placeholder="Room password (8+ chars, blank = auto)"><button id="go">Create room</button><p id="err" class="err"></p></div>`;
  $('#go').onclick = async () => {
    const r = await fetch('/api/rooms', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ adminPassword: $('#admin').value, password: $('#pw').value }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return $('#err').textContent = d.error || 'Could not create a room.';
    localStorage.setItem('hk:' + d.roomId, d.hostKey); localStorage.setItem('rp:' + d.roomId, d.password); location.href = '/room/' + d.roomId;
  };
}

async function roomPage(id) {
  const info = await fetch(`/api/rooms/${id}/public`).then(r => r.json()).catch(() => ({}));
  if (!info.exists) { app.innerHTML = '<div class="card"><h1>Room not found</h1><a href="/">Create a new room</a></div>'; return; }
  const hostKey = localStorage.getItem('hk:' + id) || '';
  const clientId = localStorage.cid || (localStorage.cid = rid());
  app.innerHTML = `<div class="card"><h1>Join the party</h1>
    <input id="name" maxlength="24" placeholder="Your name" value="">
    ${info.needsPassword && !hostKey ? '<input id="pw" type="password" placeholder="Room password">' : ''}
    <label><input id="age" type="checkbox" style="min-height:0"> I am 18 or older and want to enter</label>
    <button id="join">Click to join</button><p id="err" class="err"></p></div>`;
  $('#name').value = localStorage.name || '';
  $('#join').onclick = () => {
    if (!$('#age').checked) return $('#err').textContent = 'You must confirm you are 18 or older.';
    localStorage.name = $('#name').value;
    connect({ roomId: id, name: $('#name').value, password: $('#pw') ? $('#pw').value : '', clientId, hostKey }, e => $('#err').textContent = e);
  };
}

/* ---------------- room: socket + sync engine + UI ---------------- */
function connect(creds, fail) {
  const sock = io(), roomId = creds.roomId;
  let built = false, cur = null, curVid = undefined, me = null, perm = 'everyone', lastVideo = null, lastOverlay = null;
  const canCtl = () => me.isHost || perm === 'everyone';
  const msgs = new Map(), typers = new Map();
  let replyId = null, unread = 0, lastTyping = 0;

  const sync = {
    off: 0, pb: null, applying: false, tm: 0,
    now() { return Date.now() + this.off; },
    async clock() {
      let best = null;
      for (let i = 0; i < 6; i++) {
        const t0 = Date.now(), r = await new Promise(ok => sock.emit('ping', t0, ok)), t1 = Date.now(), rtt = t1 - t0;
        if (!best || rtt < best.rtt) best = { rtt, off: r.serverTime + rtt / 2 - t1 };
      }
      this.off = best.off;
    },
    target(pb) { return pb.status === 'playing' ? pb.position + (this.now() - pb.updatedAt) / 1000 * (pb.speed || 1) : pb.position; },
    remote(fn) { this.applying = true; clearTimeout(this.tm); fn(); this.tm = setTimeout(() => this.applying = false, 700); },
    apply() {
      const p = cur, pb = this.pb; if (!p || !p.ready || !pb) return;
      this.remote(() => {
        const t = this.target(pb);
        if (Math.abs(p.getTime() - t) > 0.3) p.seek(t);
        if (pb.status === 'playing') { const r = p.play(); if (r && r.catch) r.catch(() => {}); } else p.pause();
      });
    },
    local(type) { if (!this.applying && cur && cur.ready) sock.emit(type, { position: cur.getTime() }); },
    drift() {
      const p = cur, pb = this.pb; if (!p || !p.ready || !pb || pb.status !== 'playing' || this.applying) return;
      const d = p.getTime() - this.target(pb);
      if (Math.abs(d) > 2) this.remote(() => p.seek(this.target(pb)));
      else if (Math.abs(d) > 0.3) { p.setRate(d > 0 ? 0.95 : 1.05); setTimeout(() => p.setRate(1), 3000); }
    },
  };
  setInterval(() => sync.drift(), 5000);
  setInterval(() => sock.connected && sync.clock(), 60000);

  /* ---- chat UI ---- */
  const logEl = () => $('#log');
  const note = text => { const l = logEl(); if (!l) return; l.append(el('div', 'sys', text)); l.scrollTop = l.scrollHeight; };
  const imgUrl = id => `/img/${roomId}/${id}`;
  function lightbox(src) { const d = el('div', 'lb'); const i = new Image(); i.src = src; d.append(i); d.onclick = () => d.remove(); document.body.append(d); }

  function renderReactions(m, box) {
    box.textContent = '';
    for (const [e, uids] of Object.entries(m.reactions || {})) {
      const b = btn(e + ' ' + uids.length, uids.includes(me.uid) ? 'me' : '', () => sock.emit('react', { id: m.id, emoji: e }));
      box.append(b);
    }
  }
  function buildActions(m, act) {
    act.textContent = '';
    act.append(btn('☺', '', () => {
      act.textContent = '';
      for (const e of REACT) act.append(btn(e, '', () => { sock.emit('react', { id: m.id, emoji: e }); buildActions(m, act); }));
    }), btn('↩', '', () => setReply(m)));
  }
  function renderMsg(m) {
    if (m.system) return el('div', 'sys', m.text);
    const mine = m.uid === me.uid, row = el('div', 'msg' + (mine ? ' mine' : '')), b = el('div', 'bubble');
    if (!mine) { b.style.borderLeftColor = m.color; b.style.background = m.color + '26'; const n = el('div', 'name', m.from); n.style.color = m.color; b.append(n); }
    if (m.replyTo) b.append(el('div', 'quote', m.replyTo.from + ': ' + (m.replyTo.text || (m.replyTo.image ? '📷 Photo' : ''))));
    if (m.image) {
      const i = el('img', 'pic'); i.src = imgUrl(m.image.id); i.loading = 'lazy'; i.alt = 'photo';
      i.onclick = () => lightbox(i.src); i.onload = () => { if (row.dataset.stick) logEl().scrollTop = logEl().scrollHeight; };
      b.append(i, btn('Show to everyone', 'mini', () => canCtl() ? sock.emit('showimage', m.image.id) : note('Only the host can show photos to everyone')));
    }
    if (m.text) b.append(el('div', 'txt', m.text));
    b.append(el('div', 'meta', fmtTime(m.ts)));
    const rx = el('div', 'rx'), act = el('div', 'act'); renderReactions(m, rx); buildActions(m, act);
    const line = el('div', 'line'); line.append(b, act); row.append(line, rx); row.rx = rx;
    return row;
  }
  function addChat(m) {
    const l = logEl(); if (!l) return;
    const stick = (m.uid === me.uid) || l.scrollHeight - l.scrollTop - l.clientHeight < 150;
    const node = renderMsg(m); if (stick) node.dataset.stick = '1';
    msgs.set(m.id, { m, node }); l.append(node);
    if (stick) l.scrollTop = l.scrollHeight;
    if (!m.system && m.uid !== me.uid) { typers.delete(m.uid); renderTyping(); bump(); }
  }
  function loadHistory(list) { const l = logEl(); l.textContent = ''; msgs.clear(); for (const m of list) { const node = renderMsg(m); msgs.set(m.id, { m, node }); l.append(node); } l.scrollTop = l.scrollHeight; }
  function renderTyping() {
    const t = $('#typing'); if (!t) return;
    const now = Date.now(); for (const [k, v] of typers) if (v.exp < now) typers.delete(k);
    const n = [...typers.values()].map(v => v.name);
    t.textContent = !n.length ? '' : n.length === 1 ? n[0] + ' is typing…' : n.slice(0, 2).join(' and ') + (n.length > 2 ? ' and others' : '') + ' are typing…';
  }
  setInterval(renderTyping, 1000);
  const collapsed = () => $('#side') && $('#side').classList.contains('collapsed');
  function badge() { const b = $('#chatbadge'); if (b) { b.textContent = unread || ''; b.hidden = !unread; } document.title = (unread ? `(${unread}) ` : '') + 'Watch Party'; }
  function bump() { if (document.hidden || collapsed()) { unread++; badge(); } }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !collapsed()) { unread = 0; badge(); } });

  function setReply(m) {
    replyId = m ? m.id : null;
    const bar = $('#replybar'); bar.hidden = !m; bar.textContent = '';
    if (m) { bar.append(el('span', '', 'Replying to ' + m.from + ': ' + (m.text || '📷 Photo').slice(0, 60)), btn('✕', '', () => setReply(null))); $('#msg').focus(); }
  }
  async function shrink(file) {   // re-encoding strips EXIF/GPS and shrinks phone photos
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => { throw new Error('Could not read that file as an image'); });
    const s = Math.min(1, 1600 / Math.max(bmp.width, bmp.height)), c = document.createElement('canvas');
    c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height);
    return new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error('Could not process image')), 'image/jpeg', 0.85));
  }
  async function sendImage(file) {
    const ab = $('#attach'); ab.disabled = true; ab.textContent = '⏳';
    try {
      const blob = file.type === 'image/gif' ? file : await shrink(file);   // GIFs are sent as-is to stay animated
      if (blob.size > 8 * 1024 * 1024) throw new Error('Image too large (max 8 MB)');
      const r = await fetch(`/api/rooms/${roomId}/upload`, { method: 'POST', headers: { 'Content-Type': blob.type, 'X-Upload-Token': me.uploadToken }, body: blob });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Upload failed');
      sock.emit('chat', { text: $('#msg').value.trim(), imageId: d.id, replyTo: replyId }); $('#msg').value = ''; setReply(null);
    } catch (e) { note(e.message); }
    ab.disabled = false; ab.textContent = '📎';
  }

  /* ---- video + overlay ---- */
  function loadVideo(v) {
    if (cur) cur.destroy(); cur = null; $('#stage').innerHTML = ''; if (!v) return;
    const emit = e => {
      if (e === 'ready') sync.apply();
      else if (e === 'error') { sock.emit('loadfailed', v.vid); note('Video had a problem loading'); }
      else sync.local(e);
    };
    cur = v.kind === 'youtube' ? new YouTubePlayer($('#stage'), v, emit) : new NativePlayer($('#stage'), v, emit);
  }
  function renderOverlay(o) {
    let ov = $('#ov');
    if (!o) { if (ov) ov.remove(); return; }
    if (ov && ov.dataset.id === o.id) return;
    if (ov) ov.remove();
    ov = el('div', 'ov'); ov.id = 'ov'; ov.dataset.id = o.id;
    const i = new Image(); i.src = imgUrl(o.id);
    const bar = el('div', 'obar'); bar.append(el('span', '', 'Showing photo from ' + o.by), btn('Close', '', () => canCtl() ? sock.emit('closeimage') : note('Only the host can close it')));
    ov.append(i, bar); $('#stage').append(ov);
  }

  function build(res) {
    me = res.you;
    app.innerHTML = `<div id="room"><div id="main"><div id="stage"></div>
      <form class="row" id="lf"><input id="url" placeholder="Paste a video link (YouTube, .mp4, .m3u8, or a site)" autocomplete="off"><button>Load</button></form>
      <div id="tools"><button type="button" class="sec" id="copy">Copy link</button><button type="button" class="sec" id="reload">Reload</button><button type="button" class="sec" id="clear">Remove video</button>
        <button type="button" class="sec" id="chatbtn">Chat<span id="chatbadge" hidden></span></button></div></div>
      <div id="resizer" title="Drag to resize chat (double-click to reset)"></div>
      <aside id="side"><div id="users"></div><div id="log"></div><div id="typing"></div><div id="replybar" hidden></div>
      <form class="row" id="cf"><button type="button" class="icon" id="attach" title="Send photo or GIF">📎</button><button type="button" class="icon" id="emojibtn" title="Emoji">😀</button>
        <input id="msg" maxlength="500" placeholder="Message" autocomplete="off"><button>Send</button><input type="file" id="file" accept="image/*" hidden></form>
      <div id="emojis" hidden></div>
      <details id="host" hidden><summary>Host settings</summary><div class="hg">
        <div style="width:100%">Room password: <code id="pwshow"></code></div>
        <select id="perm"><option value="host">Host only</option><option value="everyone">Everyone controls</option></select>
        <select id="q"><option>480</option><option>720</option><option>1080</option><option value="4320">Best</option></select>
        <label><input type="checkbox" id="lock" style="min-height:0"> Lock</label>
        <input id="npw" type="password" placeholder="New password"><button type="button" class="sec" id="setpw">Set</button>
      </div></details></aside></div>`;
    loadHistory(res.chat);
    // resizable chat (desktop): drag the handle; width is remembered
    const root = $('#room'), rz = $('#resizer'); let chatW = +localStorage.chatw || 340;
    const setW = w => { chatW = Math.max(260, Math.min(w, 700, window.innerWidth - 320)); root.style.setProperty('--chatw', chatW + 'px'); };
    setW(chatW);
    rz.ondblclick = () => { setW(340); localStorage.chatw = 340; };
    rz.onpointerdown = e => {
      e.preventDefault(); rz.setPointerCapture(e.pointerId); rz.classList.add('drag');
      const move = ev => setW(window.innerWidth - ev.clientX);
      const up = () => { rz.classList.remove('drag'); rz.removeEventListener('pointermove', move); rz.removeEventListener('pointerup', up); try { localStorage.chatw = chatW; } catch {} };
      rz.addEventListener('pointermove', move); rz.addEventListener('pointerup', up);
    };
    $('#lf').onsubmit = e => { e.preventDefault(); const u = $('#url').value.trim(); if (u) { sock.emit('load', u); $('#url').value = ''; } };
    $('#cf').onsubmit = e => { e.preventDefault(); const t = $('#msg').value.trim(); if (t) sock.emit('chat', { text: t, replyTo: replyId }); $('#msg').value = ''; setReply(null); $('#emojis').hidden = true; };
    $('#msg').addEventListener('input', () => { if ($('#msg').value && Date.now() - lastTyping > 2500) { lastTyping = Date.now(); sock.emit('typing'); } });
    $('#attach').onclick = () => $('#file').click();
    $('#file').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) sendImage(f); };
    const ep = $('#emojis'); for (const e of EMOJIS) ep.append(btn(e, '', () => { const i = $('#msg'), s = i.selectionStart ?? i.value.length; i.setRangeText(e, s, i.selectionEnd ?? s, 'end'); i.focus(); }));
    $('#emojibtn').onclick = () => ep.hidden = !ep.hidden;
    $('#chatbtn').onclick = () => { $('#side').classList.toggle('collapsed'); if (!collapsed()) { unread = 0; badge(); logEl().scrollTop = logEl().scrollHeight; } };
    $('#reload').onclick = () => {
      if (!lastVideo) return note('No video to reload');
      if (canCtl()) { sock.emit('reload'); note('Reloading for everyone...'); }
      else { loadVideo(lastVideo); note('Reloaded on your device only (host-only room)'); }
    };
    $('#clear').onclick = () => {   // closes a shown photo first; otherwise removes the video
      if (!canCtl()) return note('Only the host can do that');
      if (lastOverlay) sock.emit('closeimage'); else if (lastVideo) sock.emit('clear');
    };
    $('#copy').onclick = () => { navigator.clipboard ? navigator.clipboard.writeText(location.href).then(() => note('Invite link copied')) : prompt('Copy this link', location.href); };
    if (me.isHost) {
      $('#host').hidden = false; $('#host').open = window.innerWidth > 800 && window.innerHeight >= 800;
      $('#pwshow').textContent = localStorage.getItem('rp:' + creds.roomId) || '(set earlier)';
      $('#perm').onchange = e => sock.emit('perm', e.target.value);
      $('#q').onchange = e => sock.emit('quality', e.target.value);
      $('#lock').onchange = e => sock.emit('lock', e.target.checked);
      $('#setpw').onclick = () => {
        const v = $('#npw').value; if (v.length < 8) return note('Password must be at least 8 characters');
        sock.emit('password', v); localStorage.setItem('rp:' + creds.roomId, v); $('#pwshow').textContent = v; note('Password updated'); $('#npw').value = '';
      };
    }
    built = true;
  }

  sock.on('connect', () => {
    sync.clock().then(() => sync.apply());
    sock.emit('join', creds, res => {
      if (res.error) { if (!built) { fail(res.error); sock.close(); } else note('Disconnected: ' + res.error); return; }
      if (!built) build(res); else { me = res.you; loadHistory(res.chat); }   // re-sync history after a reconnect
    });
  });
  sock.on('state', s => {
    if (!built) return;
    sync.pb = s.playback; perm = s.perm; lastVideo = s.video; lastOverlay = s.overlay;
    if ($('#perm')) { $('#perm').value = s.perm; $('#lock').checked = s.locked; $('#q').value = String(s.quality); }
    const vid = s.video ? s.video.vid : null;
    if (vid !== curVid) { curVid = vid; loadVideo(s.video); } else sync.apply();
    renderOverlay(s.overlay);
    $('#clear').textContent = s.overlay ? 'Close photo' : 'Remove video';
  });
  sock.on('users', list => {
    if (!built) return;
    const box = $('#users'); box.innerHTML = '';
    for (const u of list) {
      const c = el('span', 'chip', u.name); c.style.borderLeftColor = u.color;
      if (u.isHost) c.append(el('b', '', 'host'));
      else if (me.isHost) { const k = btn('x', '', () => sock.emit('kick', u.id)); k.title = 'Kick and change room password'; c.append(k); }
      box.append(c);
    }
  });
  sock.on('chat', c => built && addChat(c));
  sock.on('reaction', ({ id, reactions }) => { const e = msgs.get(id); if (e) { e.m.reactions = reactions; renderReactions(e.m, e.node.rx); } });
  sock.on('typing', p => { typers.set(p.uid, { name: p.name, exp: Date.now() + 4000 }); renderTyping(); });
  sock.on('error', e => note((e && e.message) || 'Something went wrong'));
  sock.on('newpw', pw => { localStorage.setItem('rp:' + creds.roomId, pw); creds.password = pw; if ($('#pwshow')) $('#pwshow').textContent = pw; note('User removed. New room password: ' + pw); });
  sock.on('kicked', () => { app.innerHTML = '<div class="card"><h1>You were removed from the room</h1></div>'; sock.close(); });
}
