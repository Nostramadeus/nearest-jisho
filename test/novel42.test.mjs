// SPEC 42: the owner's novel reading of 2026-12-05 (four classes) on a small fixture.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writePack, fsReader } from './helpers/fixture.mjs';
import { PackStore, KeySpace } from '../app/search/packs.js';
import { search, normRecords } from '../app/search/engine.js';
import { segmentText, CONTINUATIVE } from '../app/search/segment.js';
import { vocabRowHtml, VOCAB_NORM_NOTE } from '../app/render.js';

const N = (p, g, extra = {}) => ({ p, g, ...extra });
const WORDS = [
  [{ k: ['部屋'], r: ['へや'], c: 1, s: [N(['n'], ['room'])] }, 263, 263],
  [{ r: ['に'], c: 1, s: [N(['prt'], ['to'])] }, 3, 3],
  [{ k: ['に取って'], r: ['にとって'], c: 1, s: [N(['exp'], ['to', 'for'], { m: ['uk'] })] }, 327, 327],
  [{ k: ['取る'], r: ['とる'], c: 1, s: [N(['v5r', 'vt'], ['to take'])] }, 247, 247],
  [{ k: ['取って返す'], r: ['とってかえす'], s: [N(['v5s', 'vi'], ['to turn back'])] }, 46501, 999999],
  [{ k: ['返す'], r: ['かえす'], c: 1, s: [N(['v5s', 'vt'], ['to return'])] }, 408, 408],
  [{ k: ['迚も'], r: ['とても', 'とっても'], c: 1, s: [N(['adv'], ['very'], { m: ['uk'] })] }, 426, 426],
  [{ k: ['日本'], r: ['にほん'], c: 1, s: [N(['n'], ['Japan'])] }, 963, 963],
  [{ r: ['も'], c: 1, s: [N(['prt'], ['too'])] }, 4, 4],
  [{ r: ['は'], c: 1, s: [N(['prt'], ['topic'])] }, 2, 2],
  [{ k: ['私'], r: ['わたし'], c: 1, s: [N(['pn'], ['I'])] }, 32, 32],
  [{ r: ['なんか'], c: 1, s: [N(['prt', 'adv'], ['things like ...'])] }, 119687, 999999],
  [{ k: ['何か'], r: ['なにか', 'なんか'], c: 1, s: [N(['pn'], ['something'])] }, 112, 112],
  [{ k: ['何'], r: ['なん'], c: 1, s: [N(['pn'], ['what'])] }, 310, 310],
  [{ k: ['蟹'], r: ['かに', 'カニ'], c: 1, s: [N(['n'], ['crab'], { m: ['uk'] })] }, 12009, 12009],
  [{ r: ['か'], c: 1, s: [N(['prt'], ['question'])] }, 10, 10],
  [{ k: ['拘う'], r: ['かかずらう'], s: [N(['v5u', 'vi'], ['to be mixed up with'], { m: ['uk'] }), N(['v5u', 'vi'], ['to be a stickler about'])] }, 55667, 999999],
  [{ k: ['薄らぐ'], r: ['うすらぐ'], s: [N(['v5g', 'vi'], ['to fade'])] }, 22789, 22000],
  [{ k: ['揺らぐ'], r: ['ゆらぐ'], c: 1, s: [N(['v5g', 'vi'], ['to sway'])] }, 6000, 6000],
  [{ k: ['揺らぎ'], r: ['ゆらぎ'], s: [N(['n'], ['fluctuation'])] }, 16759, 16759],
  [{ k: ['心'], r: ['こころ'], c: 1, s: [N(['n'], ['heart'])] }, 274, 274],
  [{ r: ['が'], c: 1, s: [N(['prt'], ['subject'])] }, 5, 5],
  [{ k: ['考える'], r: ['かんがえる'], c: 1, s: [N(['v1', 'vt'], ['to think'])] }, 300, 300],
  [{ k: ['考え'], r: ['かんがえ'], c: 1, s: [N(['n'], ['idea'])] }, 600, 600],
  [{ k: ['彼'], r: ['かれ'], c: 1, s: [N(['pn'], ['he'])] }, 105, 105],
  [{ r: ['の'], c: 1, s: [N(['prt'], ['of'])] }, 1, 1],
  [{ k: ['夢'], r: ['ゆめ'], c: 1, s: [N(['n'], ['dream'])] }, 346, 346],
];
const KANJI = {
  取: { m: ['take'], on: ['シュ'], kun: ['と.る', '-と.り'] },
  返: { m: ['return'], on: ['ヘン'], kun: ['かえ.す'] },
  薄: { m: ['thin'], on: ['ハク'], kun: ['うす.い', 'うす.らぐ'] },
};
const dir = mkdtempSync(join(tmpdir(), 'nj-42-'));
writePack(dir, 'words', WORDS.map((r) => r[0]), WORDS.map((r) => [r[1], r[2]]));
writeFileSync(join(dir, 'kanji.json'), JSON.stringify(KANJI));
const store = new PackStore(fsReader(dir));
await store.loadPack('words');
await store.loadKanji();
store.warm('words');
// SPEC 37 list: かかずらわる, SudachiDict's standard spelling かかずらう
store.vocab = { space: new KeySpace('かかずらわる', new Uint32Array(2), []), vals: ['||v5|かかずらう'], n: 1 };
test.after(() => rmSync(dir, { recursive: true, force: true }));

const head = (seg) => { const r = store.getRecord(seg.pack, seg.id); return (r.k && r.k[0]) || r.r[0]; };
const words = (text) => segmentText(store, text).segments.filter((x) => x.kind === 'word' || x.kind === 'vocab');
const texts = (text) => words(text).map((x) => x.text);

test('42.1 a compound particle does not cut a word that starts at its second kana', () => {
  assert.deepEqual(texts('部屋にとって返した'), ['部屋', 'に', 'とって返した']);
  assert.equal(head(words('部屋にとって返した')[2]), '取って返す');
  // not cut: とっても (迚も) has only one kana more than とって; とっては is 取る + は
  assert.deepEqual(texts('日本にとっても'), ['日本', 'にとって', 'も']);
  assert.deepEqual(texts('日本にとっては'), ['日本', 'にとって', 'は']);
});

test('42.2 a kana piece that is a common kana-only word is no later reading of a kanji word', () => {
  assert.deepEqual(texts('私なんかに'), ['私', 'なんか', 'に']);
  // 42.5: the piece shows the kana-only particle なんか, not 何か
  const rec = store.getRecord('words', words('私なんかに')[1].id);
  assert.ok(!(rec.k && rec.k.length) && rec.r.includes('なんか'));
});

test('42.3 a list word whose standard spelling we define shows that entry as a full card', () => {
  const r = search(store, 'かかずらわって', { phase: 'full' });
  const h = r.recognized;
  assert.ok(h && h.normCard);
  assert.equal(head(h.stems[0]), '拘う');
  assert.deepEqual(normRecords(store, { ranking: 'fiction' }, { norm: 'かかずらう', pos: 'v5' }).ids, [h.stems[0].id]);
  for (const st of h.stems) st.rec = store.getRecord(st.pack, st.id);
  const html = vocabRowHtml(h);
  assert.ok(html.includes(VOCAB_NORM_NOTE));
  assert.match(html, /<article class="card"/);
  assert.ok(html.includes('to be a stickler about'), 'every sense, not only the first gloss');
});

test('42.4 a verb continuative (masu stem) is a piece; before 、 a stem noun shows the verb first', () => {
  const ws = words('夢のように薄らぎ');
  const u = ws.find((x) => x.text === '薄らぎ');
  assert.ok(u);
  assert.equal(head(u), '薄らぐ');
  assert.equal(u.via, CONTINUATIVE);
  const g = search(store, '心が揺らぎ、夢', { phase: 'full' }).groups.find((x) => x.id === 'text');
  const i = g.results.findIndex((x) => x.segment === '揺らぎ');
  assert.equal(head(g.results[i]), '揺らぐ');
  assert.match(g.results[i].note, /^揺らぎ is the continuative form of 揺らぐ/);
  assert.equal(head(g.results[i + 1]), '揺らぎ');
  assert.ok(g.results[i + 1].homograph);
  // after の the noun stays
  const s2 = words('彼の考え、夢').find((x) => x.text === '考え');
  assert.equal(head(s2), '考え');
  assert.ok(!s2.via);
});
