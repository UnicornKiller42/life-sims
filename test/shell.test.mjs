import test from 'node:test';
import assert from 'node:assert/strict';
import { SIMS, parseHash, makeHash, shareUrl } from '../shell-hash.js';

test('parseHash reads the world and the seed', () => {
  assert.deepEqual(parseHash('#sim=cells&seed=4242'), { sim: 'cells', seed: '4242' });
  assert.deepEqual(parseHash('sim=civ'), { sim: 'civ' });
  assert.deepEqual(parseHash(''), {});
  assert.deepEqual(parseHash('#'), {});
});

test('makeHash writes a shareable hash', () => {
  assert.equal(makeHash('cells', '4242'), '#sim=cells&seed=4242');
  assert.equal(makeHash('civ'), '#sim=civ');
  assert.equal(makeHash('civ', ''), '#sim=civ');
  assert.equal(makeHash('nope', '7'), '#sim=civ&seed=7');
});

test('shareUrl puts that hash on the page address', () => {
  assert.equal(
    shareUrl('https://example.com/life-sims/', 'cells', '4242'),
    'https://example.com/life-sims/#sim=cells&seed=4242',
  );
  assert.equal(
    shareUrl('https://example.com/life-sims/#sim=civ&seed=1', 'society', '99'),
    'https://example.com/life-sims/#sim=society&seed=99',
  );
  assert.equal(
    shareUrl('https://example.com/life-sims/#sim=civ', 'civ'),
    'https://example.com/life-sims/#sim=civ',
  );
});

test('the switcher still knows the three worlds', () => {
  assert.deepEqual(SIMS, ['civ', 'society', 'cells']);
});
