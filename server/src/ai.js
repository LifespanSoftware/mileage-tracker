// AI, only through the Knowledge Bank hub: the app holds no AI key. Claude reads a fuel receipt photo when the
// on-phone scanner needs help and someone asks for it ("Read it with AI" on the review sheet).
import Anthropic from '@anthropic-ai/sdk';
import { HttpError } from './http.js';
import { config, aiAvailable } from './knowledgebank.js';
import { feature } from './settings.js';

const MODEL = 'claude-opus-5-5';
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

/** Whether "Read it with AI" can be offered: the hub is set up, lets this app use Claude, and the feature is on. */
export async function receiptAiReady({ wait = true } = {}) {
  return feature('receiptAi') && feature('receiptScan') && (await aiAvailable({ wait }));
}

const FIELDS = {
  type: 'object',
  additionalProperties: false,
  required: ['date', 'amount', 'litres', 'pricePerLitre', 'retailer'],
  properties: {
    date: { type: 'string', description: 'Date of the purchase as YYYY-MM-DD, or "" if it cannot be read.' },
    amount: { type: 'string', description: 'Total paid in pounds, like "60.71", or "".' },
    litres: { type: 'string', description: 'Litres of fuel bought, like "40.50", or "".' },
    pricePerLitre: { type: 'string', description: 'Price per litre in pence, like "149.9", or "".' },
    retailer: { type: 'string', description: 'The fuel station as printed at the top, like "SHELL CARDIFF ROAD", or "".' },
  },
};

const PROMPT = `This is a photo of a UK fuel receipt. Read the fuel purchase from it.
- amount: the total actually paid (after any discount), in pounds.
- litres: the litres of fuel; pricePerLitre: the price per litre in pence (convert £1.499 to 149.9).
- date: the date of the sale. UK receipts write the day first (04/11/2026 is 4 November 2026).
- retailer: the station name as printed at the top, without the address.
Use "" for anything you can't read clearly. Never guess a number.`;

const money = (v) => { const n = Number(String(v || '').replace(/[£,\s]/g, '')); return Number.isFinite(n) && n > 0 && n < 10000 ? n.toFixed(2) : ''; };
function validDate(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v || ''));
  if (!m) return '';
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (d.getUTCDate() !== +m[3] || +m[1] < 2000 || d.getTime() > Date.now() + 86400000) return '';
  return v;
}

/** Read a receipt photo (or PDF) with Claude. Returns { fields: { date, amount, litres, description }, pricePerLitre }. */
export async function readReceipt(data, mime) {
  if (!(await receiptAiReady())) throw new HttpError(409, 'Reading receipts with AI needs the Knowledge Bank set up on Site settings, with Claude allowed for this app');
  const isPdf = mime === 'application/pdf';
  if (!isPdf && !IMAGE_TYPES.has(mime)) throw new HttpError(415, 'AI can read JPEG, PNG, WebP or PDF receipts');
  const { url, key } = config();
  const client = new Anthropic({ apiKey: key, baseURL: `${url}/anthropic`, timeout: 60000, maxRetries: 1 });
  const source = { type: 'base64', media_type: mime, data: data.toString('base64') };
  let response;
  try {
    response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low', format: { type: 'json_schema', schema: FIELDS } },
      messages: [{
        role: 'user',
        content: [isPdf ? { type: 'document', source } : { type: 'image', source }, { type: 'text', text: PROMPT }],
      }],
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) throw new HttpError(502, "The Knowledge Bank didn't let this app use Claude");
    if (e instanceof Anthropic.RateLimitError) throw new HttpError(429, 'The Knowledge Bank says this app has used its AI allowance for now. Try again later.');
    if (e instanceof Anthropic.APIError) throw new HttpError(502, `The AI couldn't read it: ${e.message}`);
    throw new HttpError(502, `Couldn't reach the Knowledge Bank: ${e.message}`);
  }
  if (response.stop_reason === 'refusal') throw new HttpError(422, "The AI wouldn't read this picture");
  const text = response.content.find((b) => b.type === 'text')?.text || '';
  let out;
  try { out = JSON.parse(text); } catch { throw new HttpError(502, "The AI's answer couldn't be read"); }
  const litres = (() => { const n = Number(String(out.litres || '').replace(/[,\s]/g, '')); return Number.isFinite(n) && n > 0 && n < 1000 ? n.toFixed(2) : ''; })();
  const ppl = (() => { const n = Number(String(out.pricePerLitre || '').replace(/[p\s]/gi, '')); return Number.isFinite(n) && n >= 50 && n <= 400 ? String(n) : ''; })();
  return {
    fields: { date: validDate(out.date), amount: money(out.amount), litres, description: String(out.retailer || '').trim().slice(0, 120) },
    pricePerLitre: ppl,
  };
}
