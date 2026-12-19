import assert from 'node:assert/strict';
import { setCurrency, currencyCode, currencySymbol } from '../src/currency.js';
import { fmtPounds, fmtRate, rateUnit } from '../src/util.js';

assert.equal(currencyCode(), 'GBP');
assert.equal(fmtPounds(123456), '£1,234.56');
assert.equal(fmtRate(48.5), '48.5p');
assert.equal(rateUnit(), 'pence per mile');

setCurrency('EUR');
assert.equal(fmtPounds(1234), '€12.34');
assert.equal(fmtRate(48.5), '48.5c');
assert.equal(rateUnit(), 'cents per mile');
assert.equal(currencySymbol(), '€');

setCurrency('USD');
assert.equal(fmtPounds(1234), '$12.34');
setCurrency('NOPE'); // unknown codes are ignored
assert.equal(currencyCode(), 'USD');
setCurrency('GBP');
assert.equal(fmtPounds(5), '£0.05');
console.log('currency tests passed');
