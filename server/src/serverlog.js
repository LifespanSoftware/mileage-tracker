// What the server printed, for the connector's server_log (ADMIN_STANDARD.md, Claude connector tools). The newest
// lines since the last start are kept in memory. Secrets and personal details are taken out before a line is kept,
// so nothing sensitive can be read back.
const KEEP = 2000;
const LEVELS = { info: 0, warn: 1, error: 2 };
const lines = [];
let installed = false;

/** Takes out emails, keys and tokens, passwords, signed links and IP addresses. */
export function scrub(text) {
  return String(text)
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [secret]')
    .replace(/\b(?:tk|kb)_[A-Za-z0-9_-]+/g, '[key]')
    .replace(/\b(\w+:\/\/)[^\s/:@]+:[^\s/@]+@/g, '$1[secret]@')
    .replace(/\b(password|passphrase|secret|token|key|code|signature|cookie|authorization)(["']?\s*[:=]\s*["']?)[^\s"',;&}]+/gi, '$1$2[secret]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[ip]')
    .replace(/\b(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}\b/gi, '[ip]')
    .replace(/\b[A-Za-z0-9+/_-]{40,}={0,2}/g, '[long value]')
    // The first admin's username is printed once and need not be an email address.
    .replace(/(admin account )"[^"]*"/, '$1"[username]"');
}

const show = (a) => {
  if (a instanceof Error) return `${a.name}: ${a.message}${a.stack ? `\n${a.stack.split('\n').slice(1, 6).join('\n')}` : ''}`;
  if (typeof a === 'string') return a;
  try { return JSON.stringify(a); } catch { return String(a); }
};

export function keepLine(level, args) {
  const text = args.map(show).join(' ');
  if (!text.trim()) return;
  lines.push({ at: new Date().toISOString(), level, text: scrub(text).slice(0, 4000) });
  if (lines.length > KEEP) lines.splice(0, lines.length - KEEP);
}

/** Copies console output into the buffer. Called once, before anything else is printed. */
export function captureConsole() {
  if (installed) return;
  installed = true;
  for (const [name, level] of [['log', 'info'], ['info', 'info'], ['warn', 'warn'], ['error', 'error']]) {
    const print = console[name].bind(console);
    console[name] = (...args) => { print(...args); keepLine(level, args); };
  }
}

/** The kept lines, newest first, filtered by words, lowest level and time. */
export function serverLog({ words = '', level = 'info', since, limit = 100 } = {}) {
  const wanted = String(words).toLowerCase().split(/\s+/).filter(Boolean);
  const after = since ? Date.parse(since) : NaN;
  const out = [];
  for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
    const l = lines[i];
    if (!Number.isNaN(after) && Date.parse(l.at) < after) break;
    if (LEVELS[l.level] < (LEVELS[level] ?? 0)) continue;
    if (wanted.every((w) => l.text.toLowerCase().includes(w))) out.push(l);
  }
  return { keptSince: lines[0]?.at ?? null, kept: lines.length, lines: out };
}
