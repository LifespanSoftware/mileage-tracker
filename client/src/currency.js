// The currency the site uses (Site settings → Currency; the server sends it with /auth/me). Kept on the
// device so amounts look the same offline. GBP until the server says otherwise.
// Only currencies with 100 minor units are offered: rates are held in minor units per mile (pence, cents).
const KEY = 'mt.currency';

export const CURRENCIES = {
  GBP: { name: 'Pound sterling', locale: 'en-GB', minor: 'pence', minorOne: 'penny', short: 'p' },
  EUR: { name: 'Euro', locale: 'en-IE', minor: 'cents', minorOne: 'cent', short: 'c' },
  USD: { name: 'US dollar', locale: 'en-US', minor: 'cents', minorOne: 'cent', short: '¢' },
  CAD: { name: 'Canadian dollar', locale: 'en-CA', minor: 'cents', minorOne: 'cent', short: '¢' },
  AUD: { name: 'Australian dollar', locale: 'en-AU', minor: 'cents', minorOne: 'cent', short: 'c' },
  NZD: { name: 'New Zealand dollar', locale: 'en-NZ', minor: 'cents', minorOne: 'cent', short: 'c' },
  CHF: { name: 'Swiss franc', locale: 'de-CH', minor: 'centimes', minorOne: 'centime', short: 'c' },
};

let code = 'GBP';
try { const s = localStorage.getItem(KEY); if (s && CURRENCIES[s]) code = s; } catch { /* storage unavailable */ }
const listeners = new Set();

export const currencyCode = () => code;
export const currencyInfo = () => CURRENCIES[code];
/** The symbol on its own: £, €, $ */
export const currencySymbol = () =>
  new Intl.NumberFormat(currencyInfo().locale, { style: 'currency', currency: code, currencyDisplay: 'narrowSymbol' })
    .formatToParts(0).find((p) => p.type === 'currency')?.value || code;

export function setCurrency(next) {
  if (!next || !CURRENCIES[next] || next === code) return;
  code = next;
  try { localStorage.setItem(KEY, code); } catch { /* storage unavailable */ }
  listeners.forEach((fn) => fn(code));
}

export const onCurrencyChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
