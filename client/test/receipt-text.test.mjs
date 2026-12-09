import assert from 'node:assert/strict';
import { parseReceiptText, cleanNumbers, mergeReceiptFields } from '../src/receipt-text.js';
assert.deepEqual(parseReceiptText('SHELL CARDIFF\n04/11/2026\nDiesel 40.50 L\nPrice 149.9 p/l\nVAT 10.12\nTOTAL £60.71\nVISA 60.71'), {date:'2026-11-04', amount:'60.71', litres:'40.50', description:'SHELL CARDIFF'});
assert.equal(parseReceiptText('TOTAL\n£89.99\nLitres: 61.20').amount,'89.99');
assert.equal(parseReceiptText('31/02/2026\nCard 1234567890123456\nVAT 20.00\nSUBTOTAL 50.00').amount,'');
assert.equal(parseReceiptText('31/02/2026').date,'');
assert.equal(parseReceiptText('TOTAL 60.00\nTOTAL 70.00').amount,'');
assert.equal(parseReceiptText('04/11/26\n05/11/26').date,'');
assert.equal(parseReceiptText('TOTAL 45,67\nVOLUME 30,25').litres,'30.25');
assert.equal(parseReceiptText('TOTAL 45,67').amount,'45.67');
assert.equal(parseReceiptText('Price per litre 1.49').litres,'');
assert.equal(parseReceiptText('unreadable').amount,'');
assert.equal(parseReceiptText('42.31 LITRES @ 139.9 P/L').litres,'42.31');
assert.equal(parseReceiptText('UNLEADED 42.31L 139.9p/l').litres,'42.31');
assert.equal(parseReceiptText('Price 149.9 p/l').litres,'');
// OCR confusions in numbers, but not in words.
assert.equal(cleanNumbers('TOTAL £6O.7l'), 'TOTAL £60.71');
assert.equal(cleanNumbers('Date: 12-Oct-2026'), 'Date: 12-Oct-2026');
assert.equal(cleanNumbers('TOTAL 60. 71'), 'TOTAL 60.71');
assert.equal(parseReceiptText('Date: 12-Oct-2026 Time 08:14').date, '2026-10-12');
assert.equal(parseReceiptText('03 JUL 2026 12:51').date, '2026-07-03');
assert.equal(parseReceiptText('O2NOV26 10:22').date, '2026-11-02');
assert.equal(parseReceiptText('15.08.26 09:03').date, '2026-08-15');
assert.equal(parseReceiptText('01/01/2099').date, '');

// Real OCR output from test photos.
const shell = `~ SHELL CARDIFF ROAD.\n123 Cardiff Road\nNewport NP20 2EH\nVAT No: GB 235 7632 55\n\nPUMP 04            © DIESEL\n40.50 L @ 149.9 p/L £60.71\nL TOTAL        Co £68.71\n VISA DEBIT ~~ £60.71\nVAT@20% 18.12\n04/11/2026 14:32`;
assert.deepEqual({ ...parseReceiptText(shell) }, { date: '2026-11-04', amount: '60.71', litres: '40.50', description: 'SHELL CARDIFF ROAD.' });

// 36.60 is a misread of 30.00: £45.27 at 150.9p is 30 litres. The total includes a coffee.
const sains = `SAINSBURY'S PETROL STATION\n\nPontprennau\n' DIESEL 36.60L              45.27\n|   150.9 PPL\n. COFFEE REG                  2.10\n| TOTAL                      47.37\n\n© VISA                                    47.37\n\nO2NOV26 10:22`;
const s = parseReceiptText(sains);
assert.equal(s.amount, '47.37');
assert.equal(s.litres, '30.00');
assert.match(s.hints.litres, /150\.9p/);

const bp = `BP GLOUCESTER SERVICES\nBristol Road\n\nDate: 12-0ct-2026   Time: 08:14\n\nPump 7 Ultimate Unleaded\nVolume                   45.02 L\nPrice                                £1.429/L\nSale                      £64.33\nTOTAL PAID                 64.33\nMastercard                 64.33\nVAT 20%                    10.72`;
assert.deepEqual({ ...parseReceiptText(bp) }, { date: '2026-10-12', amount: '64.33', litres: '45.02', description: 'BP GLOUCESTER SERVICES' });

const asda = `ASDA PETROL FILLING STATION\nCoryton Way\n\n15.08.26 09:03\n\nUNLEADED PUMP 9\n47.19 Litres x 133.7       63.09\n\n Total                     63.09\n\nCard payment               63.09\n~ Change                     0.00`;
assert.deepEqual({ ...parseReceiptText(asda) }, { date: '2026-08-15', amount: '63.09', litres: '47.19', description: 'ASDA PETROL FILLING STATION' });

// A saving: the amount paid, not litres × price.
const morrisons = 'MORRISONS PETROL\n38.77 L @ 144.9p\nMORE CARD SAVING -0.50\nTO PAY £55.68\nDEBIT CARD £55.68\n30/09/2026 17:45';
assert.equal(parseReceiptText(morrisons).amount, '55.68');

// Litres worked out from the amount when only the price per litre is printed.
const derived = parseReceiptText('TEXACO\nPrice/L 155.9p\nTOTAL\n£39.72');
assert.equal(derived.amount, '39.72');
assert.equal(derived.litres, '25.48');
assert.match(derived.hints.litres, /155\.9p/);

// Several readings: each field from the first that has it.
const merged = mergeReceiptFields(parseReceiptText('ESSO\n2026-11-21 19:02\nLitres\nTOTAL GBP'), parseReceiptText('Litres 51.33\nUnit price 1.539\nTOTAL GBP 79.00'));
assert.equal(merged.date, '2026-11-21');
assert.equal(merged.amount, '79.00');
assert.equal(merged.litres, '51.33');
console.log('Receipt text tests passed');
