// Reading the date, amount paid, litres and retailer from the text of a UK fuel receipt. It errs on the side of
// leaving a field empty: a wrong suggestion is worse than none. Litres × price per litre is used to check the
// amount and litres against each other, and to work one out from the other when only one could be read.

const FIELDS = ['date', 'amount', 'litres', 'description'];

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const BRANDS = /\b(shell|bp|esso|texaco|tesco|sainsbury'?s?|asda|morrisons|jet|gulf|murco|applegreen|costco|moto|welcome\s*break|roadchef|harvest\s*energy|certas|valero|totalenergies|co-?op|mfg|euro\s*garages|rontec|maxol|topaz|circle\s*k|esso\s*express|park\s*garage)\b/i;

/**
 * Undo the usual misreads in numbers: O for 0, l or I for 1, S for 5, B for 8, a space either side of the
 * decimal point, a £ read as E or f. Only in words that are mostly digits already, so words are left alone.
 */
export function cleanNumbers(text) {
  return String(text)
    .split('\n')
    .map((line) => line
      // "60 . 71", "60. 71", "60 ,71" → "60.71"
      .replace(/(\d)\s*([.,])\s+(\d{2})(?!\d)/g, '$1$2$3')
      .replace(/(\d)\s+([.,])(\d{2})(?!\d)/g, '$1$2$3')
      .replace(/[0-9OoIlSB|]*[0-9][0-9OoIlSB|.,:/-]*/g, (w, at, all) => {
        const digits = (w.match(/\d/g) || []).length;
        const letters = (w.match(/[OoIlSB|]/g) || []).length;
        if (!letters || digits < 2 || letters > digits) return w;
        // Not the start or end of a word: "12-Oct", "NP20".
        if (/[A-Za-z]/.test(all[at - 1] || '') || /[A-Za-z]/.test(all[at + w.length] || '')) return w;
        return w.replace(/[Oo]/g, '0').replace(/[Il|]/g, '1').replace(/S/g, '5').replace(/B/g, '8');
      })
      // A £ read as E, f or € in front of a money amount.
      .replace(/(^|\s)[Ef€](\d{1,5}[.,]\d{2})(?!\d)/g, '$1£$2'))
    .join('\n');
}

const num = (s) => Number(String(s).replace(',', '.'));
const p2 = (n) => n.toFixed(2);
// Money: digits, a point (or comma) and exactly two decimals, not part of a longer number.
// Not litres ("42.31L") and not a price per litre ("1.49/L").
const MONEY = /(?<![\d.,])(\d{1,5})[.,](\d{2})(?![\d.,]*\d)(?!\s*(?:litres?|liters?|ltrs?|lts?|l\b|\/))/gi;
const moneyIn = (line) => [...line.matchAll(MONEY)].map((m) => Number(`${m[1]}.${m[2]}`));

// What a line with an amount on it is about.
const NOT_PAID = /\b(sub\s*-?\s*total|vat|tax|net|change|cash\s*back|saving|discount|points?|price|per\s*l(?:itre|tr)?|p\s*\/\s*l|ppl|unit|rate|tip|balance\s*b\/?f|auth)\b|@|\/\s*l\b/i;
const TOTAL = /\b(total|to\s*pay|balance(\s*due)?|amount\s*(due|paid|to\s*pay)|grand\s*total|total\s*paid|sale\s*amount|you\s*paid|total\s*gbp)\b/i;
const PAID_BY = /\b(visa|master\s*card|mastercard|maestro|amex|debit|credit|contactless|card\s*(payment|sale)?|paid\s*by|payment|fuel\s*card|cash)\b/i;
const SALE = /\b(sale|amount|fuel\s*sale)\b/i;

function amountCandidates(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (NOT_PAID.test(line)) continue;
    const priority = TOTAL.test(line) ? 3 : PAID_BY.test(line) ? 2 : SALE.test(line) ? 1 : 0;
    if (!priority) continue;
    let values = moneyIn(line);
    // The amount can be on the next line by itself.
    if (!values.length && lines[i + 1] && /^[£\s]*\d{1,5}[.,]\d{2}\s*$/.test(lines[i + 1])) values = moneyIn(lines[i + 1]);
    // One amount on the line; with two, the last (a column of amounts on the right).
    if (values.length) {
      const v = values[values.length - 1];
      if (v > 0 && v <= 100000) out.push({ value: v, priority });
    }
  }
  return out;
}

const VOL_UNIT = '(?:litres?|liters?|ltrs?|lts?|ltr|l)';
function litreCandidates(lines) {
  const out = [];
  for (const raw of lines) {
    // Leave out the price per litre ("@ 139.9 p/L", "136.9p/ltr", "£1.429/L") so its number isn't taken.
    const line = raw.replace(/@.*$/, '').replace(/£?\d+(?:[.,]\d+)?\s*p?\s*\/\s*(?:litres?|ltrs?|ltr|l)\b/gi, ' ').replace(/\b(?:ppl|p\/l|price|unit\s*price|per\s*litre)\b.*$/i, ' ');
    const after = line.match(new RegExp(`(?<![\\d.,£])(\\d{1,4}[.,]\\d{1,3})\\s*${VOL_UNIT}\\b`, 'i'));
    const before = line.match(/\b(?:litres?|liters?|ltrs?|ltr|volume|vol|qty|quantity)\b\s*(?:\(\s*l\s*\))?\s*[:=]?\s*(\d{1,4}[.,]\d{1,3})(?!\d)/i);
    // "47.19 Litres x 133.7", "40.50 1 @" (an L read as 1) are covered by the first two forms or the @ below.
    const at = raw.match(/(?<![\d.,£])(\d{1,3}[.,]\d{2,3})\s*[lI1|]?\s*@/);
    const m = after || before || at;
    if (!m) continue;
    const n = num(m[1]);
    if (n > 0 && n <= 2000) out.push(Number(n.toFixed(2)));
  }
  return out;
}

// Price per litre, in pence: "149.9p/l", "149.9 PPL", "PRICE/LTR 136.9p", "£1.429/L", "Unit price 1.539", "@ 139.9".
function pricePerLitre(lines) {
  const found = new Set();
  const add = (s) => {
    let v = num(s);
    if (v > 0 && v < 10) v *= 100;
    if (v >= 50 && v <= 400) found.add(Math.round(v * 10) / 10);
  };
  for (const line of lines) {
    for (const m of line.matchAll(/£?(\d{1,3}[.,]\d{1,3})\s*p?\s*(?:\/|per)\s*(?:litres?|ltrs?|ltr|l)\b/gi)) add(m[1]);
    // A label before the price; "PPL" after a number is the unit, not a label.
    for (const m of line.matchAll(/(?<!\d\s*)\b(?:ppl|price\s*\/\s*(?:l|ltr|litre)|price\s*per\s*litre|unit\s*price|price)\b\s*[:=]?\s*£?(\d{1,3}[.,]\d{1,3})(?!\d)/gi)) add(m[1]);
    for (const m of line.matchAll(/(\d{1,3}[.,]\d{1,3})\s*(?:ppl|p\/l)\b/gi)) add(m[1]);
    for (const m of line.matchAll(/[@x×]\s*£?(\d{1,3}[.,]\d{1,3})\s*p?\b/gi)) add(m[1]);
  }
  return [...found];
}

function validDate(y, m, d) {
  const date = new Date(y, m - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) return null;
  // Not in the future, nor from before this app could have been used.
  if (y < 2000 || date > new Date(Date.now() + 86400000)) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
const fullYear = (y) => Number(y) + (String(y).length === 2 ? 2000 : 0);

function dateCandidates(lines) {
  const out = [];
  lines.forEach((line, i) => {
    const near = /\b\d{1,2}:\d{2}\b/.test(line) || /\bdate\b/i.test(line);
    const add = (v) => { if (v) out.push({ v, near, i }); };
    for (const m of line.matchAll(/(?<!\d)(\d{1,2})\s*[/.\-]\s*(\d{1,2})\s*[/.\-]\s*(\d{4}|\d{2})(?!\d)/g)) add(validDate(fullYear(m[3]), Number(m[2]), Number(m[1])));
    for (const m of line.matchAll(/(?<!\d)(\d{4})[/.\-](\d{1,2})[/.\-](\d{1,2})(?!\d)/g)) add(validDate(Number(m[1]), Number(m[2]), Number(m[3])));
    for (const m of line.matchAll(/(?<!\d)(\d{1,2})\s*[-\s/.]?\s*(jan|feb|mar|apr|may|jun|jul|aug|sept?|[o0]ct|n[o0]v|dec)[a-z]*\.?\s*[-\s/.,]?\s*(\d{4}|\d{2})(?!\d)/gi)) {
      add(validDate(fullYear(m[3]), MONTHS[m[2].toLowerCase().replace('0', 'o')], Number(m[1])));
    }
  });
  return out;
}

function pickDate(cands) {
  const distinct = [...new Set(cands.map((c) => c.v))];
  if (distinct.length === 1) return distinct[0];
  // Several dates (a card's expiry, an offer's end): the one printed with a time or labelled as the date.
  const marked = [...new Set(cands.filter((c) => c.near).map((c) => c.v))];
  return marked.length === 1 ? marked[0] : '';
}

function pickDescription(lines) {
  const top = lines.slice(0, 8);
  const clean = (l) => l.replace(/[^A-Za-z0-9&'.,\- ]/g, ' ').replace(/\s+/g, ' ').trim();
  const brand = top.find((l) => BRANDS.test(l) && (clean(l).match(/[A-Za-z]/g) || []).length >= 2);
  if (brand) return clean(brand).slice(0, 300);
  const plain = lines.slice(0, 5).find((l) => {
    const c = clean(l);
    const letters = (c.match(/[A-Za-z]/g) || []).length;
    return letters >= 4 && letters >= c.replace(/\s/g, '').length * 0.7 && /[A-Za-z]{3}/.test(c)
      && !/receipt|welcome|thank|vat|tel|date|time|www\.|https?:|copy|invoice/i.test(c) && !/\d{5}/.test(c);
  });
  return plain ? clean(plain).slice(0, 300) : '';
}

const close = (a, b) => Math.abs(a - b) <= 0.02 + a * 0.002;

export function parseReceiptText(text) {
  const lines = cleanNumbers(text).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const out = { date: '', amount: '', litres: '', description: '' };
  const hints = {};

  out.date = pickDate(dateCandidates(lines));

  const ppls = pricePerLitre(lines);
  const ppl = ppls.length === 1 ? ppls[0] : null;
  const litres = [...new Set(litreCandidates(lines))];
  const amounts = amountCandidates(lines);

  const printed = lines.flatMap(moneyIn);
  // Litres × price per litre is printed somewhere (the fuel line, or the total): the two agree.
  const agrees = (litresValue) => ppl && printed.some((v) => close(v, (litresValue * ppl) / 100));

  // Litres: the one value, or the one that agrees with the price per litre.
  let l = litres.length === 1 ? litres[0] : null;
  if (litres.length > 1 && ppl) {
    const fits = litres.filter(agrees);
    if (fits.length === 1) l = fits[0];
  }
  // A litres reading that doesn't agree with the money on its own line ("DIESEL 36.60L 45.27" at 150.9p) is a
  // misread: the litres are worked out from the money instead.
  if (l && ppl && !agrees(l)) {
    const line = lines.find((x) => litreCandidates([x]).includes(l));
    const m = line && moneyIn(line).at(-1);
    if (m) {
      l = Math.round((m / ppl) * 10000) / 100;
      hints.litres = `Worked out from £${p2(m)} at ${ppl}p per litre`;
    }
  }

  // Amount: from the strongest kind of line. When the lines disagree (one of them misread), the value that
  // agrees with litres × price per litre wins, then one both a total and a card payment show.
  let a = null;
  const values = [...new Set(amounts.filter((x) => x.priority >= 2).map((x) => x.value))];
  if (amounts.length) {
    const top = Math.max(...amounts.map((x) => x.priority));
    const best = [...new Set(amounts.filter((x) => x.priority === top).map((x) => x.value))];
    const fuelOnly = l && ppl ? values.filter((v) => close(v, (l * ppl) / 100)) : [];
    const paid = new Set(amounts.filter((x) => x.priority === 2).map((x) => x.value));
    const both = values.filter((v) => paid.has(v) && amounts.some((x) => x.priority === 3 && x.value === v));
    if (best.length === 1 && (values.length <= 1 || fuelOnly.length === 0 || fuelOnly[0] === best[0])) a = best[0];
    else if (fuelOnly.length === 1) a = fuelOnly[0];
    else if (both.length === 1) a = both[0];
    else if (best.length === 1 && !values.length) a = best[0];
  }
  // No total read: the amount printed that matches litres × price per litre, unless something was taken off.
  if (!a && l && ppl && !/\b(saving|discount|coupon|voucher|off)\b/i.test(lines.join(' '))) {
    const match = printed.find((v) => close(v, Math.round(l * ppl) / 100));
    if (match) { a = match; hints.amount = 'Matched to the litres × price per litre'; }
  }
  if (!l && a && ppl) {
    l = Math.round((a / ppl) * 10000) / 100;
    hints.litres = `Worked out from the amount and ${ppl}p per litre`;
  }
  if (a) out.amount = p2(a);
  if (l) out.litres = p2(l);
  out.description = pickDescription(lines);
  if (Object.keys(hints).length) Object.defineProperty(out, 'hints', { value: hints, enumerable: false });
  return out;
}

/** Two readings of the same receipt: each field from the first that has it. */
export function mergeReceiptFields(a, b) {
  const out = {};
  const hints = {};
  for (const k of FIELDS) {
    out[k] = a[k] || b[k] || '';
    const h = a[k] ? a.hints?.[k] : b.hints?.[k];
    if (h) hints[k] = h;
  }
  if (Object.keys(hints).length) Object.defineProperty(out, 'hints', { value: hints, enumerable: false });
  return out;
}
