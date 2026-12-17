import assert from 'node:assert/strict';
import { updateBanner } from '../src/update-banner.js';

const u = (over = {}) => ({
  present: true, state: 'idle', available: true,
  current: { version: '1.2.8', sha: 'aaa' }, latest: { version: '1.2.9', sha: 'bbb' }, whatsNew: 'A bright bar', repo: 'o/r', ...over,
});

assert.deepEqual(updateBanner(u(), null, '1.2.8'),
  { key: 'bbb', newVersion: '1.2.9', currentVersion: '1.2.8', whatsNew: 'A bright bar', canInstall: true, newsUrl: 'https://github.com/o/r/blob/main/CHANGELOG.md' },
  'both versions, what is new, and Update now on an install with the updater');
assert.equal(updateBanner(u({ available: false }), null), null, 'nothing newer: no bar');
assert.equal(updateBanner(u({ state: 'installing' }), null), null, 'already installing: no bar');
assert.equal(updateBanner(null, null), null, 'not read yet (or not an admin): no bar');
assert.equal(updateBanner(u(), 'bbb'), null, 'hidden for this version');
assert.equal(updateBanner(u({ latest: { version: '1.2.10', sha: 'ccc' } }), 'bbb')?.newVersion, '1.2.10', 'the next version brings it back');

const manual = updateBanner(u({ present: false, current: { version: '1.2.8' }, latest: { version: '1.2.9' }, whatsNew: '' }), null);
assert.equal(manual.key, '1.2.9', 'without the updater the version is the key');
assert.equal(manual.canInstall, false, 'and the bar says how to update instead of Update now');

console.log('update-banner ok');
