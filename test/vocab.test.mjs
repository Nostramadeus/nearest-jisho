// SPEC 37: words our dictionaries lack (SudachiDict list) and the lookup links.
import test from 'node:test';
import assert from 'node:assert/strict';
import { vocabRow, vocabTable, unzipSingle } from '../build/lib/vocab.mjs';
import { vocabKey, vocabFind } from '../app/search/vocab.js';
import { segmentText } from '../app/search/segment.js';
import { search } from '../app/search/engine.js';
import { PackStore, KeySpace } from '../app/search/packs.js';
import { lookupLineHtml, vocabRowHtml, groupsHtml, VOCAB_NOTE } from '../app/render.js';
import { filesOf, DATA_PACKS } from '../app/datasets.js';
import { toHiragana } from '../app/search/romaji.js';
import { loadFixtureStore } from './helpers/fixture.mjs';

const row = (form, pos, reading, norm, { p2 = '*', type = '*', conj = '*' } = {}) =>
  [form, '0', '0', '0', form, pos, p2, '*', '*', type, conj, reading, norm, '*', 'A', '*', '*', '*', '*'];
const ROWS = [
  row('ぶいぶい', '副詞', 'ブイブイ', 'ぶいぶい'),
  row('サンニオ', '名詞', 'サンニオ', 'サンニオ', { p2: '普通名詞' }),
  row('スワロー', '名詞', 'スワロー', 'スワロー', { p2: '普通名詞' }),
  row('スキーと', '名詞', 'スキート', 'スキーと', { p2: '普通名詞' }),
  row('埋め隠す', '動詞', 'ウメカクス', '埋め隠す', { type: '五段-サ行', conj: '終止形-一般' }),
  row('辞書学校', '名詞', 'ジショガッコウ', '辞書学校', { p2: '普通名詞' }),
  row('ご学校', '名詞', 'ゴガッコウ', 'ご学校', { p2: '普通名詞' }),
  row('ジショ', '名詞', 'ジショ', '辞書', { p2: '普通名詞' }),
];
const list = ROWS.map(vocabRow);

const openFixture = async () => { const x = await loadFixtureStore(); return x.store ? x : { store: x }; };
/** The fixture store plus a vocab list built from ROWS. */
async function storeWith() {
  const { store } = await openFixture();
  const t = vocabTable(list, { known: (f) => f === '辞書', toHiragana });
  store.vocab = { space: new KeySpace(t.keys.join('\n'), new Uint32Array(t.keys.length + 1), []), vals: t.vals, n: t.keys.length };
  return store;
}
const kinds = (store, text) => segmentText(store, text).segments.filter((x) => x.kind === 'vocab').map((x) => x.text);

test('rows: proper nouns, particles, one-character words and inflected forms are left out', () => {
  assert.equal(vocabRow(row('東京', '名詞', 'トウキョウ', '東京', { p2: '固有名詞' })), null);
  assert.equal(vocabRow(row('とォ', '助詞', 'トオ', 'と')), null);
  assert.equal(vocabRow(row('埋め隠し', '動詞', 'ウメカクシ', '埋め隠す', { type: '五段-サ行', conj: '連用形-一般' })), null);
  assert.equal(vocabRow(row('あ', '感動詞', 'ア', 'あ')), null);
  assert.deepEqual(vocabRow(ROWS[0]), { form: 'ぶいぶい', reading: 'ブイブイ', pos: 'adv', norm: 'ぶいぶい' });
  assert.equal(vocabRow(ROWS[4]).pos, 'v5');
  assert.equal(vocabRow(row('去り', '動詞', 'サリ', '然り', { type: '文語ラ行変格', conj: '終止形-一般' })), null);
});

test('table: known words are left out, keys are sorted, a standard spelling is kept only when known', () => {
  const t = vocabTable([...list, vocabRow(row('辞書', '名詞', 'ジショ', '辞書', { p2: '普通名詞' }))], { known: (f) => f === '辞書', toHiragana });
  assert.ok(!t.keys.includes('辞書'));
  assert.deepEqual(t.keys, t.keys.slice().sort());
  assert.equal(t.vals[t.keys.indexOf('ぶいぶい')], '||adv|');
  assert.equal(t.vals[t.keys.indexOf('じしょ')], 'ジショ||n|辞書');
});

test('a zip without a zip end record is refused', () => { assert.throws(() => unzipSingle(Buffer.from('not a zip at all, really not'))); });

test('lookup: either kana, inflected verbs, nouns only in their own kana when asked', async () => {
  const store = await storeWith();
  assert.equal(vocabKey('ブイブイ'), 'ぶいぶい');
  assert.equal(vocabFind(store, 'ブイブイ').form, 'ブイブイ');
  assert.equal(vocabFind(store, '埋め隠した').form, '埋め隠す');
  assert.ok(vocabFind(store, '埋め隠した').via);
  assert.equal(vocabFind(store, 'さんにお').form, 'さんにお');
  assert.equal(vocabFind(store, 'さんにお', { sameScript: true }), null);
  assert.equal(vocabFind(store, 'ほげほげ'), null);
});

test('splitter: ブイブイ is one piece; glued particles and cut-out katakana are not taken', async () => {
  const store = await storeWith();
  assert.deepEqual(kinds(store, '俺はブイブイ食べる'), ['ブイブイ']);
  assert.deepEqual(kinds(store, 'スキーと食べる'), []);
  assert.deepEqual(kinds(store, 'スワローズ'), []);
  assert.deepEqual(kinds(store, 'さんにお'), []);
  // words with a definition win: 辞書 + 学校, and 学校 after ご
  assert.deepEqual(kinds(store, '辞書学校を食べる'), []);
  assert.deepEqual(kinds(store, 'ご学校を食べる'), []);
  store.vocab = null;
  assert.deepEqual(kinds(store, '俺はブイブイ食べる'), []);
});

test('search: the text group has a row for it, a whole query is `recognized`, romaji too', async () => {
  const store = await storeWith();
  const tg = search(store, '俺はブイブイ食べる', { phase: 'full' }).groups.find((g) => g.id === 'text');
  const hit = tg.results.find((h) => h.pack === 'vocab');
  assert.equal(hit.vocab.form, 'ブイブイ');
  assert.equal(tg.segments.find((x) => x.text === 'ブイブイ').item, tg.results.indexOf(hit));
  for (const q of ['ぶいぶい', 'ブイブイ', 'buibui']) assert.equal(vocabKey(search(store, q, { phase: 'full' }).recognized.vocab.form), 'ぶいぶい', q);
  assert.equal(search(store, '辞書', { phase: 'full' }).recognized, undefined);
  assert.equal(search(store, 'ほげほげ', { phase: 'full' }).recognized, undefined);
});

test('a standard spelling our dictionaries have is offered with its record', async () => {
  const store = await storeWith();
  const v = vocabFind(store, 'ジショ');
  assert.equal(v.norm, '辞書');
});

test('rows link to Weblio and Kotobank and escape what was typed', async () => {
  const store = await storeWith();
  const html = vocabRowHtml(search(store, 'ブイブイ', { phase: 'full' }).recognized);
  assert.ok(html.includes(VOCAB_NOTE));
  assert.ok(html.includes('https://www.weblio.jp/content/' + encodeURIComponent('ブイブイ')));
  assert.ok(html.includes('https://kotobank.jp/search?q=' + encodeURIComponent('ブイブイ')));
  assert.ok(!lookupLineHtml('"><script>').includes('<script>'));
  const g = search(store, '俺はブイブイ食べる', { phase: 'full' }).groups;
  for (const x of g) for (const h of x.results) h.rec = store.getRecord(h.pack, h.id);
  const page = groupsHtml(g);
  assert.ok(page.includes('class="vrow"'));
  assert.match(page, /class="chip unk" data-item="\d+">ブイブイ</);
  const lost = search(store, '辞書ほげほげ', { phase: 'full' }).groups;
  for (const x of lost) for (const h of x.results) h.rec = store.getRecord(h.pack, h.id);
  assert.match(groupsHtml(lost), /Not found: <span lang="ja">[^<]{2,}<\/span>\. Try to search on/);
});

test('the pack is one file, and a store without it works as before', async () => {
  assert.ok(DATA_PACKS.includes('vocab'));
  assert.deepEqual(filesOf('vocab', null), ['vocab.json']);
  const s = new PackStore(async () => new TextEncoder().encode(JSON.stringify({ keys: 'ぶいぶい', vals: '||adv|' })));
  await s.loadPack('vocab');
  assert.equal(vocabFind(s, 'ぶいぶい').pos, 'adv');
  const bad = new PackStore(async () => new TextEncoder().encode(JSON.stringify({ keys: 'a\nb', vals: 'x' })));
  await assert.rejects(bad.loadPack('vocab'));
});
