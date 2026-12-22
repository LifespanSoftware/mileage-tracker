// A tiny HTTP layer on node:http — routing, JSON bodies, static files, security headers.
import fs from 'node:fs';
import path from 'node:path';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  // Always https in use (Cloudflare or the proxy), so browsers are told to insist on it for a year.
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
  // Nothing here is public: every page is the app or a sign-in, so search engines are told to leave it all out.
  'X-Robots-Tag': 'noindex, nofollow',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' https://cdn.tavvi.app; img-src 'self' data: blob: https://cdn.tavvi.app; style-src 'self' 'unsafe-inline'; " +
    "worker-src 'self' blob:; connect-src 'self' https://api.tavvi.app; manifest-src 'self'; frame-ancestors 'none'; " +
    "base-uri 'self'; form-action 'self'",
};

/** A server-rendered page. `formAction` adds origins a form on it may end up at (an OAuth redirect). */
export function sendHtml(res, status, html, { formAction = '', index = false } = {}) {
  const csp = SECURITY_HEADERS['Content-Security-Policy'].replace("form-action 'self'", `form-action 'self' ${formAction}`.trim());
  const headers = { ...SECURITY_HEADERS };
  if (index) delete headers['X-Robots-Tag'];   // the landing page is the one page meant to be found
  res.writeHead(status, {
    ...headers, 'Content-Security-Policy': csp,
    'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(html), 'Cache-Control': 'no-store',
  });
  res.end(html);
}

// Only the landing page is for search engines; the app and everything behind a sign-in stay out (ADMIN_STANDARD.md, Search engines: kept out of search).
const ROBOTS_TXT = 'User-agent: *\nAllow: /welcome\nDisallow: /\n';

export function sendRobots(res, method) {
  res.writeHead(200, {
    ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(ROBOTS_TXT), 'Cache-Control': 'public, max-age=3600',
  });
  res.end(method === 'HEAD' ? undefined : ROBOTS_TXT);
}

export function sendJson(res, status, body, extraHeaders = {}) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    ...(res.getHeader('Connection') ? { Connection: res.getHeader('Connection') } : {}),
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(data);
}

export async function readRaw(req, limit) {
  if (Number(req.headers['content-length']) > limit) {
    throw new HttpError(413, `File too large (max ${Math.round(limit / 1048576)} MB)`);
  }
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, `File too large (max ${Math.round(limit / 1048576)} MB)`);
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

export function sendBytes(res, mime, data) {
  // node-postgres gives a Buffer; accept hex text ("\\x…") too.
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data).replace(/^\\x/, ''), 'hex');
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': mime,
    'Content-Length': buf.length,
    'Cache-Control': 'private, max-age=31536000, immutable',
  });
  res.end(buf);
}

export async function readJson(req, limit = 5 * 1024 * 1024) {
  if (req.method === 'GET' || req.method === 'HEAD') return {};
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, 'Request too large');
    chunks.push(c);
  }
  if (!size) return {};
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return body && typeof body === 'object' ? body : {};
  } catch {
    throw new HttpError(400, 'Invalid JSON');
  }
}

export function createRouter() {
  const routes = [];
  const add = (method) => (pattern, handler) => {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '/?$');
    routes.push({ method, re, keys, handler });
  };
  return {
    get: add('GET'), post: add('POST'), put: add('PUT'), patch: add('PATCH'), delete: add('DELETE'),
    match(method, pathname) {
      let pathMatched = false;
      for (const r of routes) {
        const m = r.re.exec(pathname);
        if (!m) continue;
        pathMatched = true;
        if (r.method !== method) continue;
        const params = {};
        r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])));
        return { handler: r.handler, params };
      }
      return pathMatched ? { methodNotAllowed: true } : null;
    },
  };
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
  '.gz': 'application/gzip',
};

/** Serve the built PWA with an index.html fallback for client-side routes. */
export function serveStatic(root, req, res, pathname) {
  let rel = path.normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, '');
  let file = path.join(root, rel);
  // The app is one page (it keeps its place in the #fragment), so only the front door is index.html. Any other
  // address that isn't a file is a real 404, not a 200 with the app in it.
  const front = pathname === '/' || pathname === '/index.html';
  if (!file.startsWith(root + path.sep) && file !== root) return false;
  let stat = fs.existsSync(file) ? fs.statSync(file) : null;
  if (!stat || stat.isDirectory()) {
    if (!front) return false;
    file = path.join(root, 'index.html');
    stat = fs.existsSync(file) ? fs.statSync(file) : null;
    if (!stat) return false;
  }
  // Bundles in /assets have content hashes in their names, so they never change.
  const hashed = path.relative(root, file).startsWith('assets' + path.sep);
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
    'Content-Length': stat.size,
    // Hashed bundles never change; everything else (index, sw.js, manifest) must revalidate.
    'Cache-Control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  if (req.method === 'HEAD') return res.end(), true;
  fs.createReadStream(file).pipe(res);
  return true;
}

export function sendFile(res, file, downloadName) {
  const stat = fs.statSync(file);
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/octet-stream',
    'Content-Length': stat.size,
    'Content-Disposition': `attachment; filename="${downloadName.replace(/"/g, '')}"`,
    'Cache-Control': 'no-store',
  });
  return new Promise((resolve, reject) => {
    const s = fs.createReadStream(file);
    s.on('error', reject);
    res.on('finish', resolve);
    s.pipe(res);
  });
}
