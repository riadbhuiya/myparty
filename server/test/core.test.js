const test = require('node:test'), assert = require('node:assert');
const { check, isPrivate } = require('../ssrf');
const { classify } = require('../resolver');
const { rewrite } = require('../proxy');
const R = require('../rooms');

test('ssrf blocks private targets', async () => {
  for (const u of ['http://127.0.0.1/', 'http://localhost/', 'http://169.254.169.254/latest', 'http://192.168.1.1/', 'http://[::1]/', 'http://10.0.0.5/', 'http://[::ffff:127.0.0.1]/', 'http://example.com:22/', 'file:///etc/passwd'])
    await assert.rejects(check(u), u);
});
test('isPrivate', () => { assert.ok(isPrivate('172.16.0.1')); assert.ok(isPrivate('fd00::1')); assert.ok(!isPrivate('8.8.8.8')); });
test('classify', () => {
  assert.deepEqual(classify('https://youtu.be/dQw4w9WgXcQ'), { type: 'youtube', id: 'dQw4w9WgXcQ' });
  assert.equal(classify('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=5').type, 'youtube');
  assert.equal(classify('https://x.com/a/b.mp4?x=1').type, 'mp4');
  assert.equal(classify('https://x.com/live/a.m3u8').type, 'hls');
  assert.equal(classify('https://example.com/video/123').type, 'site');
  assert.throws(() => classify('javascript:alert(1)')); assert.throws(() => classify('nope'));
});
test('position math', () => {
  const pb = { status: 'playing', position: 10, updatedAt: 1000, speed: 1 };
  assert.equal(R.position(pb, 4000), 13); assert.equal(R.position({ ...pb, status: 'paused' }, 4000), 10);
});
test('hls rewrite', () => {
  const out = rewrite('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k.key"\n#EXTINF:4,\nseg1.ts\nhttps://cdn.example.com/seg2.ts\n', 'https://a.example.com/v/index.m3u8', { roomId: 'r', headers: {} }, 720);
  assert.ok(!out.includes('seg1.ts') && !out.includes('k.key')); assert.equal((out.match(/\/proxy\//g) || []).length, 3);
});
test('new rooms default to host-only with a lockout list', () => {
  const r = R.create('password123');
  assert.equal(r.perm, 'host'); assert.deepEqual(r.fails, []); assert.ok(R.verify('password123', r.pw));
});
test('image sniffing refuses non-images and SVG', () => {
  const jpg = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(20)]);
  assert.equal(R.sniff(jpg), 'image/jpeg');
  assert.equal(R.sniff(Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(20)])), 'image/gif');
  assert.equal(R.sniff(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')), null);
  assert.equal(R.sniff(Buffer.from('MZ' + 'x'.repeat(30))), null);
});
test('room image cap evicts oldest and clears overlay', () => {
  const r = R.create('password123'), big = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF]), Buffer.alloc(8 * 1024 * 1024)]);
  const first = R.storeImage(r, big, 'u1'); r.overlay = { id: first.id, by: 'x' };
  for (let i = 0; i < 7; i++) R.storeImage(r, big, 'u1');
  assert.ok(r.imageBytes <= 50 * 1024 * 1024); assert.ok(!r.images.has(first.id)); assert.equal(r.overlay, null);
});
test('reactions toggle and only allow listed emoji', () => {
  const r = R.create('password123'), m = R.addMsg(r, { uid: 'a', from: 'A', text: 'hi' });
  assert.deepEqual(R.toggleReaction(r, m.id, '👍', 'u1').reactions, { '👍': ['u1'] });
  assert.deepEqual(R.toggleReaction(r, m.id, '👍', 'u2').reactions['👍'], ['u1', 'u2']);
  assert.deepEqual(R.toggleReaction(r, m.id, '👍', 'u1').reactions, { '👍': ['u2'] });
  assert.equal(R.toggleReaction(r, m.id, '<b>', 'u1'), null);
});
test('user colors are stable per client and differ between clients', () => {
  const r = R.create('password123'), a = R.identity(r, 'c1'), b = R.identity(r, 'c2');
  assert.equal(R.identity(r, 'c1').uid, a.uid); assert.notEqual(a.color, b.color); assert.notEqual(a.uid, b.uid);
});

test('edit: only the author, keeps quotes in sync', () => {
  const r = R.create('password123'), a = R.addMsg(r, { uid: 'a', from: 'A', text: 'first' });
  const b = R.addMsg(r, { uid: 'b', from: 'B', text: 'reply', replyTo: R.snap(a) });
  assert.equal(R.editMsg(r, a.id, 'b', 'hacked'), null);
  const ups = R.editMsg(r, a.id, 'a', '  fixed  ');
  assert.equal(ups[0].text, 'fixed'); assert.equal(ups[0].edited, true);
  assert.equal(ups.find(u => u.id === b.id).replyTo.text, 'fixed');
  assert.equal(R.editMsg(r, a.id, 'a', '   '), null);   // can't blank a text-only message
});
test('delete: author or host, scrubs text, quotes, reactions and the image', () => {
  const r = R.create('password123'), img = R.storeImage(r, Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF]), Buffer.alloc(50)]), 'a');
  const m = R.addMsg(r, { uid: 'a', from: 'A', text: 'secret', image: { id: img.id, mime: img.mime } });
  const q = R.addMsg(r, { uid: 'b', from: 'B', text: 'ok', replyTo: R.snap(m) });
  R.toggleReaction(r, m.id, '👍', 'b'); r.overlay = { id: img.id, by: 'A' };
  assert.equal(R.deleteMsg(r, m.id, 'zzz', false), null);              // stranger
  const res = R.deleteMsg(r, m.id, 'x', true);                          // host
  assert.ok(res.overlayCleared); assert.equal(r.overlay, null);
  assert.ok(!r.images.has(img.id)); assert.equal(r.imageBytes, 0);
  const pm = res.updates.find(u => u.id === m.id);
  assert.equal(pm.deleted, true); assert.equal(pm.text, ''); assert.equal(pm.image, null); assert.deepEqual(pm.reactions, {});
  const pq = res.updates.find(u => u.id === q.id); assert.equal(pq.replyTo.deleted, true); assert.equal(pq.replyTo.text, '');
  assert.equal(R.toggleReaction(r, m.id, '🔥', 'b'), null);             // no reacting to deleted
  assert.equal(R.editMsg(r, m.id, 'a', 'x'), null); assert.equal(R.deleteMsg(r, m.id, 'a', false), null);
});

test('read receipts only move forward and reject bad values', () => {
  const r = R.create('password123'); R.addMsg(r, { uid: 'a', from: 'A', text: '1' }); R.addMsg(r, { uid: 'a', from: 'A', text: '2' }); R.addMsg(r, { uid: 'a', from: 'A', text: '3' });
  assert.equal(R.markSeen(r, 'b', 2), 2); assert.equal(R.markSeen(r, 'b', 1), null); assert.equal(R.markSeen(r, 'b', 2), null);
  assert.equal(R.markSeen(r, 'b', 3), 3); assert.equal(R.markSeen(r, 'b', 99), null); assert.equal(R.markSeen(r, 'b', 'x'), null); assert.equal(R.markSeen(r, 'b', -1), null);
  assert.equal(r.seen.get('b'), 3);
});
