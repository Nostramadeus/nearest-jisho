// SPEC 43: a later written form (牽く of 引く・曳く・牽く) stays the headword on the card and on the entry page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { headParts, cardHtml } from '../app/render.js';
import { entryHash, parseEntryHash } from '../app/search/entry.js';

const rec = { k: ['引く', '曳く', '牽く'], r: ['ひく'], c: 1, s: [{ p: ['v5k', 'vt'], g: ['to pull'] }] };
const hit = { pack: 'words', id: 1, rec, hl: { space: 'k', form: '牽かれる', len: -1 }, base: '牽く', via: 'passive' };

test('43.1 an inflected hit shows the written form of its base', () => {
  assert.equal(headParts(rec, hit.hl, hit.base).head, '牽く');
  assert.equal(headParts(rec, hit.hl).head, '引く'); // without base: the first form, as before
  assert.equal(headParts(rec, { space: 'k', form: '引かれる', len: -1 }, '引く').head, '引く');
});

test('43.2 the card link carries f; the hash round-trips', () => {
  const html = cardHtml(hit, 0, 0, {});
  assert.match(html, /&amp;f=%E7%89%BD%E3%81%8F|&f=%E7%89%BD%E3%81%8F/);
  const plain = cardHtml({ ...hit, hl: { space: 'k', form: '引かれる', len: -1 }, base: '引く' }, 0, 0, {});
  assert.doesNotMatch(plain, /[&;]f=/);
  const a = parseEntryHash(entryHash({ w: '引く', r: 'ひく', p: 'words', f: '牽く' }));
  assert.deepEqual(a, { w: '引く', r: 'ひく', p: 'words', f: '牽く' });
  assert.equal(entryHash({ w: '引く', r: 'ひく', p: 'words' }), '#w=%E5%BC%95%E3%81%8F&r=%E3%81%B2%E3%81%8F&p=words');
});
