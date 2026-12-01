// SSRF guard: validate URL + DNS, connect to the validated IP, re-check every redirect.
const dns = require('dns').promises, net = require('net'), http = require('http'), https = require('https');

function privateV4(ip) {
  const [a, b] = ip.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}
function isPrivate(ip) {
  if (net.isIPv4(ip)) return privateV4(ip);
  const l = ip.toLowerCase();
  if (l === '::' || l === '::1') return true;
  if (l.startsWith('::ffff:')) { const t = l.slice(7); return net.isIPv4(t) ? privateV4(t) : true; }
  return /^f[cd]/.test(l) || /^fe[89ab]/.test(l) || l.startsWith('ff');
}
const PORTS = new Set(['', '80', '443', '8080', '8443']);

async function check(urlStr) {
  const u = new URL(urlStr);
  if (!/^https?:$/.test(u.protocol)) throw new Error('Only http(s) links are allowed');
  if (!PORTS.has(u.port)) throw new Error('Port not allowed');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [{ address: host, family: net.isIP(host) }] : await dns.lookup(host, { all: true });
  if (!addrs.length) throw new Error('Host not found');
  if (process.env.ALLOW_PRIVATE_IPS !== 'true' && addrs.some(a => isPrivate(a.address))) throw new Error('Blocked address');
  return { u, ip: addrs[0].address, family: addrs[0].family };
}

async function safeGet(urlStr, headers = {}, hops = 0) {
  const { u, ip, family } = await check(urlStr);
  const mod = u.protocol === 'https:' ? https : http;
  const res = await new Promise((resolve, reject) => {
    const req = mod.request(u, {
      method: 'GET', headers, timeout: 15000,
      lookup: (h, o, cb) => (o && o.all ? cb(null, [{ address: ip, family }]) : cb(null, ip, family)),
    }, r => { req.setTimeout(0); resolve(r); });   // 15s limit applies to connecting/headers only, not to a paused stream
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject); req.end();
  });
  if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
    res.resume();
    if (hops >= 5) throw new Error('Too many redirects');
    return safeGet(new URL(res.headers.location, u).href, headers, hops + 1);
  }
  return res;
}
module.exports = { check, safeGet, isPrivate };
