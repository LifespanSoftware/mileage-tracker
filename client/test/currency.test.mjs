import assert from 'node:assert/strict';
import { fmtPounds, fmtRate, getCurrency, setCurrency } from '../src/util.js';

assert.equal(getCurrency().code, 'GBP');
assert.equal(fmtPounds(12345), '£123.45');
assert.equal(fmtRate(45), '45p');
setCurrency('EUR');
assert.equal(fmtPounds(12345), '€123.45');
assert.equal(fmtRate(48.5), '48.5c');
setCurrency('XXX'); // unknown codes are ignored
assert.equal(getCurrency().code, 'EUR');
setCurrency('USD');
assert.equal(fmtPounds(99), '$0.99');
console.log('currency ok');
