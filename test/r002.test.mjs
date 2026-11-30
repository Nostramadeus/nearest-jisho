// SPEC 35: owner's report R-002 (2026-11-30), six classes of search bugs, on a small fixture.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writePack, fsReader } from './helpers/fixture.mjs';
import { PackStore, mergeRecords } from '../app/search/packs.js';
import { search } from '../app/search/engine.js';
import { segmentText, expressionParts } from '../app/search/segment.js';
import { deinflect, viaNote, T, STEM, REDUP, voicedRedup } from '../app/search/deinflect.js';
import { idiomCands, splitIdiom } from '../app/search/idioms.js';
import { deinflectAll } from '../app/search/segment.js';
import { entryData } from '../app/search/entry.js';
import { cardHtml, entryHtml, jaDefsHtml, partsHtml, onlyRestrictedSenses, PARTS_HEAD, JA_DEFS } from '../app/render.js';
import { jaCandidate, resolveJaDefs } from '../build/lib/packs.mjs';
import { stemNouns, ownRecords, doublingAttested } from '../app/search/stems.js';
import { ATTESTED_DOUBLINGS } from '../app/search/additions.js';
import { normDef } from '../app/search/packs.js';
import { enDefsHtml, stemRowHtml, suggestionBarHtml, EN_DEFS } from '../app/render.js';
import { toHiragana } from '../app/search/romaji.js';

const N = (p, g, extra = {}) => ({ p, g, ...extra });
const WORDS = [
  [{ k: ['思案'], r: ['しあん'], c: 1, s: [N(['n', 'vs'], ['careful thought'])] }, 7971, 7971], // 0
  [{ k: ['躙る'], r: ['にじる'], s: [N(['v5r', 'vi'], ["to shuffle one's feet"], { m: ['uk'] })] }, 112970, 999999], // 1
  [{ r: ['と'], c: 1, s: [N(['prt'], ['and'])] }, 5, 5], // 2
  [{ k: ['後ずさる'], r: ['あとずさる'], s: [N(['v5r'], ['to step back'])] }, 30000, 30000], // 3
  [{ k: ['軍配'], r: ['ぐんばい'], c: 1, s: [N(['n'], ['referee\'s fan'], { f: ['sumo'] })] }, 53219, 53219], // 4
  [{ r: ['が'], c: 1, s: [N(['prt'], ['subject marker'])] }, 3, 3], // 5
  [{ k: ['上がる'], r: ['あがる'], c: 1, s: [N(['v5r', 'vi'], ['to rise'])] }, 475, 475], // 6
  [{ k: ['軍配が上がる'], r: ['ぐんばいがあがる'], s: [N(['exp', 'v5r'], ['to be indicated as the winner'])] }, 38834, 999999], // 7
  [{ k: ['荒事'], r: ['あらごと'], s: [N(['n'], ['(theatrical) fighting scene'])] }, 24101, 18500], // 8
  [{ k: ['吹かす'], r: ['ふかす'], s: [N(['v5s', 'vt'], ['to smoke (a cigarette)'])] }, 25863, 13000], // 9
  [{ k: ['負荷'], r: ['ふか'], c: 1, s: [N(['n', 'vs'], ['burdening'])] }, 10811, 10500], // 10
  [{ k: ['過ぎ'], r: ['すぎ'], c: 1, s: [N(['n', 'n-suf'], ['past', 'after'])] }, 2514, 2514], // 11
  [{ k: ['不可視'], r: ['ふかし'], s: [N(['adj-no', 'n'], ['invisible'])] }, 20000, 20000], // 12
  [{ k: ['真面目'], r: ['まじめ'], c: 1, s: [N(['adj-na', 'n'], ['serious', 'earnest'])] }, 1180, 1180], // 13
  [{ k: ['胡麻'], r: ['ごま', 'ゴマ'], c: 1, s: [N(['n'], ['sesame seeds'], { m: ['uk'] })] }, 27139, 27139], // 14
  [{ k: ['胡麻を擂る'], r: ['ごまをする', 'ゴマをする'], s: [N(['exp', 'v5r'], ['to flatter'], { m: ['id', 'uk'] })] }, 79801, 999999], // 15
  [{ k: ['掏る'], r: ['する'], s: [N(['v5r', 'vt'], ['to pick (a pocket)'], { m: ['uk'] })] }, 30000, 30000], // 16
  [{ r: ['に'], c: 1, s: [N(['prt'], ['at', 'in'])] }, 2, 2], // 17
  [{ k: ['魔族'], r: ['まぞく'], s: [N(['n'], ['demon race'])] }, 20000, 20000], // 18
  [{ r: ['カリカリ'], s: [N(['adv', 'adv-to'], ['crisp', 'crunchy'], { m: ['on-mim'] })] }, 12000, 12000], // 19
  [{ k: ['借りる'], r: ['かりる'], c: 1, s: [N(['v1', 'vt'], ['to borrow'])] }, 900, 900], // 20
  [{ k: ['耳'], r: ['みみ'], c: 1, s: [N(['n'], ['ear'])] }, 1058, 1058], // 21
  [{ k: ['見る'], r: ['みる'], c: 1, s: [N(['v1', 'vt'], ['to see'])] }, 100, 100], // 22
  [{ r: ['ピクリ', 'ぴくり'], s: [N(['adv', 'adv-to'], ['with a twitch'], { m: ['on-mim'] })] }, 10294, 10294], // 23
  [{ k: ['助ける'], r: ['たすける'], c: 1, s: [N(['v1', 'vt'], ['to save', 'to help'])] }, 2000, 2000], // 24
  [{ k: ['呉れる'], r: ['くれる'], c: 1, s: [N(['v1-s', 'vt'], ['to give'], { m: ['uk'] })] }, 300, 300], // 25
  [{ k: ['時々'], r: ['ときどき'], c: 1, s: [N(['adv', 'n'], ['sometimes'])] }, 1804, 1804], // 26
  [{ k: ['時'], r: ['とき'], c: 1, s: [N(['n', 'adv'], ['time', 'hour'])] }, 200, 200], // 27
  [{ k: ['解く'], r: ['とく'], c: 1, s: [N(['v5k', 'vt'], ['to untie'])] }, 5000, 5000], // 28
  [{ k: ['気が付く'], r: ['きがつく'], c: 1, s: [N(['exp', 'v5k'], ['to notice'])] }, 3000, 3000], // 29
  [{ r: ['きつい'], c: 1, s: [N(['adj-i'], ['tight', 'harsh'])] }, 3000, 3000], // 30
  [{ k: ['叱る'], r: ['しかる'], c: 1, s: [N(['v5r', 'vt'], ['to scold'])] }, 3000, 3000], // 31
  [{ k: ['有難う'], r: ['ありがとう'], c: 1, s: [N(['int'], ['thank you'], { m: ['uk'] })] }, 177, 177], // 32
  [{ k: ['睫毛'], r: ['まつげ'], c: 1, s: [N(['n'], ['eyelashes'])] }, 19458, 19458], // 33
  [{ k: ['松'], r: ['まつ'], c: 1, s: [N(['n'], ['pine tree'])] }, 5000, 5000], // 34
  [{ k: ['手を焼く'], r: ['てをやく'], s: [N(['exp', 'v5k'], ['to have difficulty with'], { m: ['id'] })] }, 15318, 999999], // 35
  [{ k: ['手'], r: ['て'], c: 1, s: [N(['n'], ['hand'])] }, 100, 100], // 36
  [{ k: ['焼く'], r: ['やく'], c: 1, s: [N(['v5k', 'vt'], ['to burn', 'to bake'])] }, 2000, 2000], // 37
  [{ r: ['を'], c: 1, s: [N(['prt'], ['object marker'])] }, 2, 2], // 38
  [{ r: ['は'], c: 1, s: [N(['prt'], ['topic marker'])] }, 1, 1], // 39
];
// Japanese Wiktionary pack: one searchable record, then the definitions of JMdict words (no r / k / e keys; key space j)
const WIKT = [
  [{ src: 'wj', k: ['エモい'], r: ['エモい'], s: [{ p: ['形容詞'], g: ['感情が揺さぶられる。'] }], u: 'https://ja.wiktionary.org/wiki/エモい' }, 999999, 999999],
  [{ src: 'wj', u: 'https://ja.wiktionary.org/wiki/あらごと', s: [{ g: ['誇張された派手な演出。'], m: ['歌舞伎'] }, { g: ['荒々しい行為。'] }] }, 999999, 999999],
  [{ src: 'wj', u: 'https://ja.wiktionary.org/wiki/軍配', s: [{ g: ['軍陣の指揮。'] }] }, 999999, 999999],
];
const J = { '荒事\tあらごと': [1], '軍配\tぐんばい': [2] };

const dir = mkdtempSync(join(tmpdir(), 'nj-r002-'));
writePack(dir, 'words', WORDS.map((r) => r[0]), WORDS.map((r) => [r[1], r[2]]));
writePack(dir, 'wikt', WIKT.map((r) => r[0]), WIKT.map((r) => [r[1], r[2]]));
{ // the fixture writer knows r / k / e (the definitions records have no forms, so no keys): add space j by hand
  const file = join(dir, 'wikt.keys.json');
  const obj = JSON.parse(readFileSync(file, 'utf8'));
  const jk = Object.keys(J).sort();
  const ptr = [0], ids = [];
  for (const k of jk) { ids.push(...J[k]); ptr.push(ids.length); }
  obj.j = { keys: jk.join('\n'), ptr, ids };
  writeFileSync(file, JSON.stringify(obj));
}
const store = new PackStore(fsReader(dir));
await store.loadPack('words');
await store.loadPack('wikt');
store.warm('words');
test.after(() => rmSync(dir, { recursive: true, force: true }));

const full = (q, o = {}) => search(store, q, { phase: 'full', ...o });
const head = (h) => { const r = store.getRecord(h.pack, h.id); return (r.k && r.k[0]) || r.r[0]; };
const wordsG = (r) => r.groups.find((g) => g.id === 'words');
const first = (r) => (wordsG(r) || r.groups[0]).results[0];
const split = (text) => segmentText(store, text).segments.filter((x) => x.kind === 'word');

test('35.1 deinflection: -げ on a noun and on a verb stem, with the 2-character guard', () => {
  const has = (w, form, type, via) => deinflect(w).some((c) => c.form === form && (c.type & type) && (!via || c.via.join(' + ') === via));
  assert.ok(has('思案げ', '思案', T.N, STEM.ge));
  assert.ok(has('ありげ', 'ある', T.V5, STEM.ge));
  assert.ok(has('心得げ', '心得る', T.V1, STEM.ge));
  assert.ok(has('なさげ', 'ない', T.ADJ, STEM.ge));
  assert.ok(!has('にげ', 'に', T.N), '逃げ is never 煮 + -ge');
  assert.ok(!has('にげ', 'にる', T.V1), '逃げ is never 煮る + -ge');
  assert.ok(!has('かげ', 'か', T.N), '影 is never 蚊 + -ge');
});

test('35.1 search and split: 思案げ is 思案 + -ge; まつげ stays 睫毛 without 松 + -ge', () => {
  const r = full('思案げ');
  assert.equal(head(first(r)), '思案');
  assert.equal(first(r).note, '思案げ is 思案 + -ge: seeming, looking');
  assert.ok(!r.groups.some((g) => g.id === 'text'));
  assert.equal(head(first(full('shiange'))), '思案');
  const m = full('まつげ');
  assert.equal(head(first(m)), '睫毛');
  assert.ok(!wordsG(m).results.some((h) => h.via), 'no derived row after the own entry');
  assert.equal(head(split('まつげ')[0]), '睫毛');
});

test('35.2 repeated forms: にじりにじり = 躙る; 巡り巡って; ぴくりぴくり; never カリカリ = 借りる, ときとき = 解く', () => {
  assert.ok(deinflect('にじりにじり').some((c) => c.form === 'にじる' && c.via[0] === REDUP));
  assert.ok(deinflect('巡り巡って').some((c) => c.form === '巡る' && c.via.join(' + ') === `${REDUP} + te-form`));
  assert.ok(!deinflect('みみ').some((c) => c.via.includes(REDUP)), 'a 1-kana X is never repeated');
  assert.equal(voicedRedup('ときとき'), 'ときどき');
  assert.equal(viaNote('巡り巡って', '巡る', `${REDUP} + te-form`), 'stem of 巡る written twice: doing it again and again (a pattern, not a dictionary entry) (te-form)');
  for (const q of ['にじりにじり', 'nijirinijiri']) {
    const h = first(full(q));
    assert.equal(head(h), '躙る', q);
    assert.equal(h.via, REDUP, q);
  }
  assert.deepEqual(split('にじりにじりと後ずさる').map((x) => x.text), ['にじりにじり', 'と', '後ずさる']);
  const k = full('カリカリ');
  assert.equal(head(first(k)), 'カリカリ');
  assert.ok(!wordsG(k).results.some((h) => h.via === REDUP), 'no 借りる / 刈る');
  assert.ok(!(wordsG(full('ときとき')) || { results: [] }).results.some((h) => h.via === REDUP), 'ときとき is 時々 without voicing');
  assert.equal(head(first(full('みみ'))), '耳');
  assert.ok(!wordsG(full('みみ')).results.some((h) => h.via));
});

test('35.3 parts of an expression: 軍配が上がる -> 軍配, 上がる (card, text card, entry page)', () => {
  assert.deepEqual(expressionParts(store, '軍配が上がる').map((p) => p.id), [4, 6]);
  assert.deepEqual(expressionParts(store, '有難う'), [], 'no particle piece');
  const h = first(full('軍配が上がる'));
  assert.equal(head(h), '軍配が上がる');
  assert.deepEqual(h.parts.map((p) => p.id), [4, 6]);
  assert.ok(!first(full('ありがとう')).parts, 'kana-only headword: no parts');
  const tg = full('魔族に軍配が上がった').groups[0];
  assert.equal(tg.id, 'text');
  assert.deepEqual(tg.results.find((x) => x.segment === '軍配が上がった').parts.map((p) => p.id), [4, 6]);
  // rendering: compact rows at the top of the card body, each a link to its entry
  const rec = store.getRecord('words', h.id);
  const parts = h.parts.map((p) => ({ ...p, rec: store.getRecord(p.pack, p.id) }));
  const html = cardHtml({ ...h, rec, parts }, 0, 0);
  assert.match(html, new RegExp(`<div class="body"><div class="parts"><p class="parts-h">${PARTS_HEAD}</p><a class="fnrow part" href="#w=%E8%BB%8D%E9%85%8D&amp;r=%E3%81%90%E3%82%93%E3%81%B0%E3%81%84&amp;p=words"><span class="seg" lang="ja">軍配</span> <span class="kana" lang="ja">ぐんばい</span> <span class="info">referee&#39;s fan</span></a>`));
  assert.equal(partsHtml([]), '');
  const d = entryData(store, 'words', h.id);
  assert.deepEqual(d.parts.map((p) => p.id), [4, 6]);
  assert.match(entryHtml(d), new RegExp(`<h3>${PARTS_HEAD}</h3><ul class="starts"><li><a href="#w=%E8%BB%8D%E9%85%8D`));
});

test('35.4 a sense JMdict lacks (additions append) and the Japanese Wiktionary definitions', () => {
  const ks = store.keySpace('words', 'k');
  const id = Array.from(ks.idsOf(ks.find('荒事')))[0];
  const rec = store.getRecord('words', id);
  assert.equal(rec.s.length, 2);
  assert.equal(rec.s[1].src, 'nj');
  assert.deepEqual(rec.s[1].g, ['rough business', 'violence', 'dirty work involving force']);
  assert.ok(!Array.from(ks.idsOf(ks.find('荒事'))).some((x) => x !== id), 'no second 荒事 record');
  const en = full('violence').groups.find((g) => g.id === 'en');
  assert.ok(en.results.some((h) => h.id === id && h.sense === 1), 'the added sense is searchable in English');
  // Japanese definitions through wikt space j: (written form, reading) only
  const jx = store.jaDefs(rec);
  assert.deepEqual(jx.s.map((x) => x.g[0]), ['誇張された派手な演出。', '荒々しい行為。']);
  assert.equal(store.jaDefs(store.getRecord('words', 13)), null);
  assert.ok(!full('あらごと').groups.some((g) => g.id === 'wikt'), 'a definitions record is never a search hit');
  // shown behind the toggle (荒事 has a general JMdict sense), open when every JMdict sense has a field tag (軍配)
  const html = cardHtml({ pack: 'words', id, rec, jx, hl: null }, 0, 0);
  assert.match(html, /<span class="tag g">Nearest Jisho additions<\/span>/);
  assert.match(html, new RegExp(`<button type="button" class="toggle" data-act="jadefs" aria-expanded="false">${JA_DEFS} \\(2\\)</button><div class="jadefs" hidden>`));
  const gun = store.getRecord('words', 4);
  assert.ok(onlyRestrictedSenses(gun));
  assert.match(jaDefsHtml(gun, store.jaDefs(gun)), /^<div class="jadefs"><p class="jadefs-h">Japanese definitions <span class="tag g">Japanese Wiktionary<\/span><\/p>/);
  assert.match(entryHtml(entryData(store, 'words', id)), /<h3>Japanese definitions \(2\) <span class="tag g">Japanese Wiktionary<\/span><\/h3><ol class="jadefs-list">/);
});

test('35.11 an addition to a word the data has: only identical text is left out', () => {
  const merge = (items) => {
    const old = { k: ['荒事'], r: ['あらごと'], s: [{ g: ['violence'] }, { g: ['to fight', 'to brawl'] }] };
    const p = { spaces: { k: { find: (f) => (f === '荒事' ? 0 : -1), idsOf: () => [0] } }, record: () => old, cache: new Map(), n: 1 };
    mergeRecords(p, items, 15000);
    return ((p.patch && p.patch.get(0)) || []).map((x) => x.g.join('; '));
  };
  const item = (g, extra = {}) => ({ k: ['荒事'], r: ['あらごと'], src: 'nj', s: [{ p: ['n'], g }], ...extra });
  assert.deepEqual(merge([item(['rough business', 'violence'], { append: true })]), ['rough business; violence'], 'one shared gloss does not drop the sense');
  assert.deepEqual(merge([item(['dirty work'])]), ['dirty work'], 'an item without append is added too');
  assert.deepEqual(merge([item(['Violence.'], { append: true }), item(['to fight', 'to brawl'])]), [], 'the same text is left out');
});

test('35.4 build: Japanese Wiktionary entries matched to JMdict records by (written form, reading)', () => {
  const formIndex = new Map([
    ['荒事', [{ k0: '荒事', r: ['あらごと'], kanaOnly: false }]],
    ['あらごと', [{ k0: '荒事', r: ['あらごと'], kanaOnly: false }]],
    ['上がる', [{ k0: '上がる', r: ['あがる'], kanaOnly: false }]],
    ['角', [{ k0: '角', r: ['かど'], kanaOnly: false }, { k0: '角', r: ['つの'], kanaOnly: false }]],
    ['思案', [{ k0: '思案', r: ['しあん'], kanaOnly: false }]],
    ['かき', [{ k0: '柿', r: ['かき'], kanaOnly: false }, { k0: '牡蠣', r: ['かき'], kanaOnly: false }]],
  ]);
  const cand = (e, readings = []) => jaCandidate(e, readings, toHiragana);
  const arag = cand({ word: 'あらごと', pos: 'noun', forms: [{ form: '荒事', tags: ['kanji'] }], senses: [{ glosses: ['誇張された派手な演出。'], raw_tags: ['歌舞伎'] }, { glosses: ['荒々しい行為。'] }] }, ['あらごと']);
  const stub = cand({ word: '荒事', pos: 'character', tags: ['form-of'], senses: [{ glosses: ['あらごとの漢字表記。'], form_of: [{ word: 'あらごと' }] }] });
  assert.equal(stub, null, 'a form-of stub is no candidate');
  const agaru = cand({ word: 'あがる', pos: 'verb', senses: [{ glosses: ['高い位置に移動する。'] }, { glosses: ['高い位置に移動する。', '【挙がる】挙手する。'] }] }, ['あがる']);
  assert.deepEqual(agaru.senses.map((x) => x.g), [['高い位置に移動する。'], ['【挙がる】挙手する。']], 'a sub-sense loses the parent gloss it repeats');
  const kado = cand({ word: '角', pos: 'noun', forms: [{ form: 'かど', tags: ['transliteration', 'kun'] }, { form: 'つの', tags: ['transliteration', 'kun'] }], senses: [{ glosses: ['（つの）動物の頭部のもの。'] }, { glosses: ['（かど）ものの尖ったところ。'] }, { glosses: ['道の曲がったところ。'] }] });
  const shian = cand({ word: '思案', pos: 'noun', senses: [{ glosses: ['あれこれと考えること。'] }] });
  const kaki = cand({ word: 'かき', pos: 'noun', senses: [{ glosses: ['果樹の一種。'] }] }, ['かき']);
  const name = cand({ word: '角', pos: 'name', senses: [{ glosses: ['（すみ）日本人の姓の一つ。'] }] });
  assert.equal(name, null, 'a name entry is no candidate');
  const { out, rest } = resolveJaDefs([arag, agaru, kado, shian, kaki], [['上がる', 'あがる']], formIndex);
  assert.deepEqual(rest.map(([c, s]) => [c.word, s.map((x) => x.g[0])]), [['かき', ['果樹の一種。']]], 'what fits no record is kept, not dropped');
  const byKey = new Map(out.flatMap(([rec, keys]) => keys.j.map((k) => [k, rec.s.map((x) => x.g.join(' / '))])));
  assert.deepEqual(byKey.get('荒事\tあらごと'), ['誇張された派手な演出。', '荒々しい行為。']);
  assert.ok(!byKey.has('あらごと\tあらごと'), 'no kana-only key for an entry with a kanji form');
  assert.deepEqual(byKey.get('上がる\tあがる'), ['高い位置に移動する。', '【挙がる】挙手する。'], 'linked through the kanji-spelling stub');
  assert.deepEqual(byKey.get('角\tつの'), ['動物の頭部のもの。']);
  assert.deepEqual(byKey.get('角\tかど'), ['ものの尖ったところ。', '道の曲がったところ。'], 'each reading gets its own senses');
  assert.deepEqual(byKey.get('思案\tしあん'), ['あれこれと考えること。'], 'no reading: the only JMdict record of the form');
  assert.ok(!byKey.has('かき\tかき'), 'a kana entry never attaches to a word that has kanji (柿, 牡蠣 ...)');
});

test('35.5 -sugi: ふかしすぎ = 吹かす (before 負荷する), 真面目すぎ = 真面目; romaji goes through the splitter', () => {
  assert.ok(deinflect('ふかしすぎ').some((c) => c.form === 'ふかす' && c.via[0] === STEM.sugiru));
  assert.ok(deinflect('食べすぎる').some((c) => c.form === '食べる' && c.via.join(' + ') === 'too much (-sugiru)'), 'unchanged');
  assert.ok(!deinflect('すぎ').length, 'a bare ending is not a word');
  for (const q of ['ふかしすぎ', 'fukashisugi']) {
    const r = full(q);
    assert.equal(head(first(r)), '吹かす', q);
    assert.equal(first(r).note, 'ふかしすぎ is 吹かす + -sugiru: too much', q);
    assert.ok(!r.groups.some((g) => g.id === 'text'), q);
  }
  assert.equal(head(split('ふかしすぎ')[0]), '吹かす');
  assert.equal(head(first(full('真面目すぎ'))), '真面目');
  for (const q of ['tasuketekure', 'tasukete kure']) {
    const g = full(q).groups[0];
    assert.equal(g.id, 'text', q);
    assert.deepEqual(g.segments.filter((x) => x.kind === 'word').map((x) => x.text), ['たすけて', 'くれ'], q);
  }
  assert.ok(!full('tasuketekure', { phase: 'fast' }).groups.some((g) => g.id === 'text'), 'phase full only');
  assert.ok(!full('scene').groups.some((g) => g.id === 'text'), 'an English word is never split');
  assert.ok(!full('jisho').groups.some((g) => g.id === 'text'), 'too short / no clean split');
});

test('35.6 particle left out: only を / が, a kana noun part of 2 or more kana', () => {
  assert.deepEqual(splitIdiom('胡麻を擂る'), ['胡麻', 'を', '擂る']);
  assert.equal(splitIdiom('目に物を見せる')?.[0], '目に物');
  assert.equal(splitIdiom('気が付くが'), null, 'two particles: no split');
  const c = idiomCands(store, 'ごますって', deinflectAll);
  assert.deepEqual(c.map((x) => [x.id, x.via]), [[15, 'を left out + te-form']]);
  for (const q of ['ゴマすって', 'gomasutte']) {
    const h = first(full(q));
    assert.equal(head(h), '胡麻を擂る', q);
    assert.match(h.note, /is 胡麻を擂る with を left out \(te-form\)$/, q);
  }
  assert.deepEqual(split('魔族にゴマすって').map((x) => x.text), ['魔族', 'に', 'ゴマすって']);
  assert.equal(head(split('魔族にゴマすって')[2]), '胡麻を擂る');
  assert.equal(head(first(full('手焼いた'))), '手を焼く');
  // never: a 1-kana noun part (き + つく is never 気がつく), never に / で / と / の / は
  assert.deepEqual(idiomCands(store, 'きつく', deinflectAll), []);
  assert.deepEqual(split('きつく叱る').map((x) => [x.text, head(x)]), [['きつく', 'きつい'], ['叱る', '叱る']]);
  assert.equal(head(first(full('気付く'))), '気が付く', 'a kanji noun part of 1 kanji is fine');
  assert.ok(!first(full('手焼いた')).via.includes('に'));
});

test('35.7 nothing is thrown away: English definitions, no cap, only the same text is dropped', () => {
  const ix = new Map([['角', [{ k0: '角', r: ['かど'], kanaOnly: false }]]]);
  const many = Array.from({ length: 9 }, (_, i) => ({ glosses: ['sense ' + i] }));
  const c = jaCandidate({ word: '角', pos: 'noun', senses: [...many, { glosses: ['x'], alt_of: [{ word: 'y' }] }] }, ['かど'], toHiragana, 'we');
  assert.equal(c.senses.length, 9);
  const { out } = resolveJaDefs([c], [], ix);
  assert.deepEqual(out[0][1], { d: ['角\tかど'] });
  assert.equal(out[0][0].s.length, 9);
  // a kana bracket that is no reading of the entry is text; a definition that ends in "see ..." is no stub
  const m = jaCandidate({ word: '角', pos: 'noun', senses: [{ glosses: ['（まれ）尖ったところ。'] }, { glosses: ['尖った部分。詳しくは角度を参照。'] }, { glosses: ['角度を参照。'] }] }, ['かど'], toHiragana);
  assert.deepEqual(m.senses.map((x) => x.g[0]), ['（まれ）尖ったところ。', '尖った部分。詳しくは角度を参照。']);
  assert.equal(normDef('To eat!'), normDef('eat'));
  assert.notEqual(normDef('to eat'), normDef('to eat up'));
  const rec = { k: ['角'], r: ['かど'], s: [{ p: ['n'], g: ['corner'] }] };
  assert.match(enDefsHtml(rec, { s: [{ g: ['a corner of a desk'] }], u: '' }), new RegExp('data-act="jadefs" aria-expanded="false">' + EN_DEFS.replace(/[()]/g, '.') + ' \\(1\\)</button><div class="jadefs" hidden>'));
});

test('35.8 a doubling is never invented: tier 0 only when attested', () => {
  assert.ok(ATTESTED_DOUBLINGS.has('にじりにじり'));
  const eat = WORDS.findIndex((x) => x[0].k && x[0].k[0] === '借りる');
  assert.ok(!doublingAttested(store, store.getRecord('words', eat), 'かりかり', { type: T.V1 }));
  for (const q of ['たすけたすけ', 'tasuketasuke', '助け助け']) {
    const r = full(q);
    const list = wordsG(r).results;
    const h = list[list.length - 1];
    assert.equal(head(h), '助ける', q);
    assert.equal(h.tier, 4, q);
    assert.equal(h.note, "Not found in our dictionaries. Possibly 助ける's stem written twice (doing it again and again)", q);
    assert.ok(!r.groups.some((g) => g.id === 'text' && g.segments.some((x) => x.text === q)), q);
  }
  const p = wordsG(full('ぴくりぴくり')).results;
  assert.equal(p[p.length - 1].tier, 4, 'a sound word twice: not attested either');
});

test('35.9 a bare verb stem is listed after the own entries; the chosen split never changes', () => {
  const r = wordsG(full('ふかし')).results;
  assert.deepEqual(r.slice(0, 2).map(head), ['不可視', '吹かす']);
  assert.equal(r[1].note, 'stem of 吹かす, used as a noun');
  assert.equal(head(wordsG(full('fukashi')).results[1]), '吹かす');
  assert.equal(head(wordsG(full('吹かし')).results[0]), '吹かす');
  const g = full('ふかしの達人').groups[0];
  assert.equal(g.id, 'text');
  const it = g.results.find((x) => x.segment === 'ふかし');
  assert.equal(head(it), '不可視');
  assert.deepEqual(it.stems.map((x) => x.id), [9]);
  assert.match(stemRowHtml({ ...it.stems[0], rec: store.getRecord('words', 9) }), /<span class="seg" lang="ja">吹かす<\/span>/);
  assert.deepEqual(stemNouns(store, 'み', ownRecords(store, 'み')), [], 'a 1-kana stem is out');
});

test('35.10 romaji split: never in crumbs; a derived word closes the did-you-mean bar', () => {
  for (const q of ['tonitoni', 'hanihani', 'niwoniwo']) assert.ok(!full(q).groups.some((g) => g.id === 'text'), q);
  assert.equal(full('tasuketekure').groups[0].id, 'text');
  assert.equal(suggestionBarHtml(full('fukashisugi')), '');
});
