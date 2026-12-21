// Email authentication (ADMIN_STANDARD.md, Email authentication): SPF, DKIM and DMARC for the domain mail is sent
// from. The records live in DNS, so the app can't create them; it reads them and says what is missing.
import dns from 'node:dns/promises';
import { setting } from './settings.js';

export const DMARC_START = (domain) => `v=DMARC1; p=none; rua=mailto:dmarc-reports@${domain}; fo=1; adkim=r; aspf=r`;
const COMMON_SELECTORS = ['default', 'mail', 's1', 's2', 'selector1', 'selector2', 'google', 'k1', 'dkim', 'mandrill', 'mailjet'];

/** The domain of SMTP_FROM ("Name <a@b.com>" or "a@b.com"), else of the user name, else ''. */
export function sendingDomain() {
  const from = String(setting('SMTP_FROM') || setting('SMTP_USER') || '');
  const m = /@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\s*>?\s*$/.exec(from.trim());
  return m ? m[1].toLowerCase() : '';
}

const txt = async (resolver, name) => {
  try { return (await resolver.resolveTxt(name)).map((parts) => parts.join('')); } catch { return []; }
};

/** Judge the records. `records` is { spf: string[], dmarc: string[], dkim: [{selector, record}] }. */
export function judge(domain, records) {
  const spf = records.spf.find((r) => /^v=spf1\b/i.test(r)) || '';
  const dmarc = records.dmarc.find((r) => /^v=DMARC1\b/i.test(r)) || '';
  const policy = (/;\s*p=(\w+)/i.exec(dmarc) || /^v=DMARC1\s*;?\s*p=(\w+)/i.exec(dmarc) || [])[1]?.toLowerCase() || '';
  const dkim = records.dkim.filter((d) => /v=DKIM1|k=rsa|p=/.test(d.record));
  const checks = [
    { name: 'SPF', ok: !!spf, detail: spf || `No SPF record on ${domain}. Add a TXT record that lists your mail provider, e.g. "v=spf1 include:your-provider ~all".` },
    { name: 'DKIM', ok: dkim.length > 0, detail: dkim.length ? `Found for selector ${dkim.map((d) => d.selector).join(', ')}.` : `No DKIM key found at the usual selectors on ${domain}. Your mail provider gives you the selector and record: publish it, or set DKIM_SELECTOR if it is a different one.` },
    { name: 'DMARC', ok: !!dmarc, detail: dmarc || `No DMARC record. Add a TXT record at _dmarc.${domain}: ${DMARC_START(domain)}` },
    { name: 'DMARC policy', ok: policy === 'quarantine' || policy === 'reject', detail: !dmarc ? 'Needs a DMARC record first.' : policy === 'none' ? 'Policy is p=none (monitoring). Once the reports are clean, change it to p=quarantine.' : `Policy is p=${policy}.` },
  ];
  return { domain, checks, allGood: checks.every((c) => c.ok) };
}

/** Look the records up in DNS. `resolver` can be replaced in tests. */
export async function checkEmailAuth(resolver = dns, domain = sendingDomain()) {
  if (!domain) return { domain: '', checks: [], allGood: false, note: 'Set the "From" address under Email first.' };
  const selectors = [setting('DKIM_SELECTOR'), ...COMMON_SELECTORS].filter(Boolean);
  const [spf, dmarc, ...dk] = await Promise.all([txt(resolver, domain), txt(resolver, `_dmarc.${domain}`), ...selectors.map((s) => txt(resolver, `${s}._domainkey.${domain}`).then((r) => r.map((record) => ({ selector: s, record }))))]);
  return judge(domain, { spf, dmarc, dkim: dk.flat() });
}
