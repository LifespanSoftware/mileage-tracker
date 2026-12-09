import { createWorker } from 'tesseract.js';
import { parseReceiptText, mergeReceiptFields } from './receipt-text.js';
import { prepareReceipt } from './receipt-image.js';

// The worker, WASM core and English data are copied here by build.mjs so nothing is fetched from a CDN.
const OCR_PATH = new URL(__TESSERACT_PATH__, location.origin).href;
const WANTED = ['date', 'amount', 'litres', 'description'];
// The readings to try, until every field is found: the black-on-white picture and then the grey one, each as
// one column of lines of different sizes (page mode 4); then the black-on-white one as a single block of lines
// (mode 6), which keeps a line's columns together when mode 4 has read the amounts on the right separately.
// In that order they read 40 of 40 amounts and litres on test photos, against 27 and 18 before.
const PASSES = [{ variant: 0, psm: '4' }, { variant: 1, psm: '4' }, { variant: 0, psm: '6' }];

/**
 * Read a receipt photo: clean it up (find the receipt, straighten it, even out the light), read it, and if
 * anything is missing read it again another way and put the two together. Use the original photo, not the
 * smaller copy kept as the receipt: small print needs every pixel.
 */
export async function scanReceipt(blob, onProgress, signal, { modes = PASSES } = {}) {
  if (!blob.type.startsWith('image/')) throw new Error('Choose a receipt photo. PDF receipts can still be attached manually.');
  if (signal?.aborted) throw new Error('Scan cancelled');
  let worker;
  let finished = false;
  let timer;
  let abort;
  const stopped = new Promise((_, reject) => {
    abort = () => reject(new Error('Scan cancelled'));
    signal?.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => reject(new Error('Scan timed out. Try a clearer photo or enter the details manually.')), 120000);
  });
  let pass = '';
  try {
    const work = (async () => {
      onProgress?.('Preparing the photo…');
      // If the photo can't be cleaned up (a format the browser can't draw), read it as it is.
      const prepared = prepareReceipt(blob).catch(() => ({ variants: [blob], notes: [] }));
      worker = await createWorker('eng', 1, {
        workerPath: `${OCR_PATH}/worker.min.js`,
        corePath: OCR_PATH,
        langPath: OCR_PATH,
        workerBlobURL: false,
        logger: (m) => onProgress?.(m.status === 'recognizing text' ? `Reading receipt${pass}: ${Math.round((m.progress || 0) * 100)}%` : 'Preparing receipt scanner…'),
      });
      if (finished || signal?.aborted) throw new Error('Scan cancelled');
      const { variants, notes } = await prepared;
      const texts = [];
      let fields = null;
      for (let i = 0; i < modes.length; i++) {
        if (finished || signal?.aborted) throw new Error('Scan cancelled');
        pass = i ? ' again' : '';
        await worker.setParameters({ tessedit_pageseg_mode: modes[i].psm, preserve_interword_spaces: '1', user_defined_dpi: '300' });
        const { data } = await worker.recognize(variants[Math.min(modes[i].variant, variants.length - 1)]);
        texts.push(data.text);
        fields = fields ? mergeReceiptFields(fields, parseReceiptText(data.text)) : parseReceiptText(data.text);
        if (WANTED.every((k) => fields[k])) break;
      }
      // Which fields were worked out rather than read, and how: shown under them on the review screen.
      return { text: texts.join('\n\n──────── read again ────────\n\n'), fields: { ...fields }, hints: { ...fields.hints }, notes };
    })();
    return await Promise.race([work, stopped]);
  } finally {
    finished = true;
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    await worker?.terminate();
  }
}
