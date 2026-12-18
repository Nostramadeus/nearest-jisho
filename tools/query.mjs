#!/usr/bin/env node
// CLI: node tools/query.mjs "jihso" [more queries] [--news] [--phase fast|full] [--top N] [--data DIR] [--json]
//      node tools/query.mjs --accept     runs the SPEC section 7 acceptance queries, prints pass/fail + top 3
//      node tools/query.mjs --bench      timings of phase fast/full for jisho, jihso, dictonary + peak memory
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PackStore, PACKS, LOAD_ORDER, SENT } from '../app/search/packs.js';
import { search, didYouMeanText } from '../app/search/engine.js';
import { findEntry, addressOrdinal } from '../app/search/entry.js';
import { suggestionBarHtml, lookupWords } from '../app/render.js';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def; };
const optNames = new Set(['--phase', '--top', '--data']);
const queries = args.filter((a, i) => !a.startsWith('--') && !optNames.has(args[i - 1]));
const dataDir = resolve(opt('--data', join(here, '..', 'app', 'data')));
const ranking = flag('--news') ? 'news' : 'fiction';
const top = Number(opt('--top', 10));

let peakRss = 0, peakHeap = 0;
function sampleMem() {
  const m = process.memoryUsage();
  peakRss = Math.max(peakRss, m.rss);
  peakHeap = Math.max(peakHeap, m.heapUsed + m.arrayBuffers);
}
const memTimer = setInterval(sampleMem, 20);

const readFile = async (name, onBytes) => {
  const buf = readFileSync(join(dataDir, name));
  if (onBytes) onBytes(buf.length);
  sampleMem();
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
};

const store = new PackStore(readFile);
const t0 = performance.now();
try {
  await store.loadVersion();
} catch {
  console.error(`No data at ${dataDir} (version.json missing). Build it first: node build/build-data.mjs`);
  process.exit(2);
}
const loadTimes = {};
for (const p of LOAD_ORDER) { // same order as the worker (SPEC 13.4)
  const t = performance.now();
  if (p === 'kanji') { try { await store.loadKanji(); } catch { /* optional */ } loadTimes.kanji = Math.round(performance.now() - t); continue; }
  if (p === SENT) {
    if (store.version.packs && store.version.packs[SENT]) { try { await store.loadSent(); } catch (e) { console.error(`pack sent not loaded: ${e.message}`); } }
    loadTimes[p] = Math.round(performance.now() - t);
    sampleMem();
    continue;
  }
  try { await store.loadPack(p); } catch (e) { console.error(`pack ${p} not loaded: ${e.message}`); }
  loadTimes[p] = Math.round(performance.now() - t);
  const tw = performance.now();
  store.warm(p); // fold index + letter masks, as the worker does after each pack
  loadTimes[p + ' indexes'] = Math.round(performance.now() - tw);
  sampleMem();
}
const loadMs = Math.round(performance.now() - t0);

/** SPEC 35.3: headwords of the parts of an expression hit (the dictionary form of an inflected part). */
const partHeads = (h) => (h.parts || []).map((p) => { const r = store.getRecord(p.pack, p.id); return (r.k && r.k[0]) || (r.r && r.r[0]) || '?'; });
const head = (h) => { if (h.pack === 'vocab') return h.vocab.form; if (h.pack === 'kanji') return h.kanji; const r = store.getRecord(h.pack, h.id); return (r.k && r.k[0]) || (r.r && r.r[0]) || '?'; };
function line(h) {
  const r = store.getRecord(h.pack, h.id);
  const word = (r.k && r.k[0]) || r.r[0];
  const reading = r.k && r.k.length && r.r ? `【${r.r[0]}】` : '';
  const gloss = r.s ? (r.s[h.sense || 0] || r.s[0]).g.slice(0, 3).join('; ') : (r.g || []).slice(0, 3).join('; ');
  const tags = [`t${h.tier}`];
  if (h.tier === 3 && h.cost) tags.push(`cost ${h.cost}`);
  if (h.via) tags.push(`via ${h.via}`);
  const m = store.meta(h.pack, h.id);
  tags.push(`ff ${m.ff} fn ${m.fn}`);
  const parts = h.parts ? `  {parts: ${partHeads(h).join(', ')}}` : ''; // SPEC 35.3
  const jx = h.pack === 'words' ? store.jaDefs(r) : null; // SPEC 35.4
  const ja = jx ? `  {Japanese definitions: ${jx.s.map((x) => x.g.join('; ')).join(' | ').slice(0, 160)}}` : '';
  return `${word}${reading}  ${gloss}  [${tags.join(', ')}]${h.note ? `  -- ${h.note}` : ''}${parts}${ja}`;
}

/** SPEC 42.3: the standard spelling's records of a list word, the first with its senses (shown as a full card). */
function normLine(h) {
  if (!h.stems || !h.stems.length || h.sound) return '';
  return h.stems.map((st, i) => { const r = store.getRecord(st.pack, st.id); const w = (r.k && r.k[0]) || r.r[0]; return `
      ${i === 0 && h.normCard ? 'card' : 'row'}: ${w} (${(r.r || [])[0] || ''}) ${(r.s || []).map((x) => x.g.slice(0, 2).join('; ')).slice(0, i === 0 ? 9 : 1).join(' | ')}`; }).join('');
}

function time(q, phase, n = 5) {
  search(store, q, { ranking, phase }); // warm-up (lazy indexes)
  const ts = [];
  for (let i = 0; i < n; i++) { const t = performance.now(); search(store, q, { ranking, phase }); ts.push(performance.now() - t); }
  ts.sort((a, b) => a - b);
  return ts[Math.floor(ts.length / 2)];
}

function show(q) {
  const t = performance.now();
  const res = search(store, q, { ranking, phase: opt('--phase', 'full'), limit: top });
  const ms = (performance.now() - t).toFixed(1);
  if (flag('--json')) { console.log(JSON.stringify(res)); return; }
  console.log(`\n== ${q}  (${res.kind}, canon "${res.canon}", ${ms} ms, ranking ${ranking})`);
  // SPEC 21: the yellow bar line with its chips (spelling only, 21.3); the reason label in brackets
  if (res.suggestions && res.suggestions.length) {
    console.log(`   ${res.anyExact ? 'Did you mean:' : 'No exact match. Did you mean:'} ${res.suggestions.map((x) => `[${x.chip}]`).join(' ')}`);
    console.log(`   chips: ${res.suggestions.map((x) => `${x.chip} (${x.label}; best ${x.head}${x.S !== null ? `, S ${x.S}` : ''})`).join(' | ')}`);
  }
  if (res.recognized) { const v = res.recognized.vocab; console.log(`  [recognized] ${v.form} (${v.reading}) ${v.pos}${v.norm ? ' = ' + v.norm : ''}${v.via ? ' via ' + v.via : ''}${normLine(res.recognized)}`); }
  for (const g of res.groups) {
    if (g.id === 'text') { // SPEC 17: the split line, then one row per segment: text -> headword (reading)
      console.log(`  [${g.title}] ${g.wordCount} words; ${(g.notes || []).join(' ')}`);
      const line = (list) => list.map((x) => (x.kind === 'word' ? `[${x.text}]` : x.kind === 'unknown' ? `?${x.text}?` : x.text)).join('');
      console.log(`   split: ${line(g.segments)}`);
      for (const a of g.alts || []) console.log(`   or:    ${a.chips.map((x) => `[${x.text}]`).join('')}  instead of ${a.instead.join(' / ')}`);
      for (const rd of g.readings || []) console.log(`   reading given in the text: ${line(rd.chips)}`); // SPEC 32.3
      for (const h of g.results) { // SPEC 32.2: kanji rows
        if (h.pack === 'vocab') { console.log(`   ${h.segment} -> vocab: ${h.vocab.form} (${h.vocab.reading}) ${h.vocab.pos}${h.vocab.norm ? ' = ' + h.vocab.norm : ''}${h.vocab.via ? ' via ' + h.vocab.via : ''}${h.sound ? ' sound word of ' + h.sound : ''}${normLine(h)}`); continue; }
        if (h.pack === 'kanji') console.log(`   ${h.kanji} -> kanji: ${h.kd.m.slice(0, 4).join(', ')}; on ${h.kd.on.join('、')}; kun ${h.kd.kun.join('、')}`);
      }
      for (const x of g.segments) {
        if (x.kind !== 'word') continue;
        const h = g.results[x.item];
        if (h.pack === 'vocab') continue; // SPEC 37
        const r = store.getRecord(h.pack, h.id);
        const hw = (r.k && r.k[0]) || (r.r && r.r[0]);
        if (h.stems) for (const st of h.stems) console.log(`      (other entry of ${x.text}: stem of ${store.getRecord('words', st.id).k?.[0] || st.text}, used as a noun)`);
        const extra = [h.pack !== 'words' ? h.pack : '', h.fn ? 'function word' : '', h.via ? `via ${h.via}` : '', h.others ? `${h.others} other entries` : ''].filter(Boolean).join(', ');
        console.log(`   ${x.text} -> ${hw} (${(r.r || [])[0] || ''})${extra ? `  [${extra}]` : ''}${h.note ? `  -- ${h.note}` : ''}${h.parts ? `  {parts: ${partHeads(h).join(', ')}}` : ''}`);
        // SPEC 39.6: other entries with the same written form, shown as their own cards
        for (let j = x.item + 1; j < g.results.length && g.results[j].homograph; j++) {
          const r2 = store.getRecord(g.results[j].pack, g.results[j].id);
          console.log(`      (same spelling) ${x.text} -> ${(r2.k && r2.k[0]) || r2.r[0]} (${(r2.r || [])[0] || ''})`);
        }
      }
      for (const h of g.results) { // SPEC 32.3: words of the reading in brackets
        if (!h.fromReading) continue;
        const r = store.getRecord(h.pack, h.id);
        console.log(`   (reading) ${h.segment} -> ${(r.k && r.k[0]) || (r.r && r.r[0])} (${(r.r || [])[0] || ''})${h.via ? `  [via ${h.via}]` : ''}`);
      }
      continue;
    }
    console.log(`  [${g.title}] ${g.total} results`);
    g.results.slice(0, top).forEach((h, i) => console.log(`   ${String(i + 1).padStart(2)}. ${line(h)}`));
  }
}

// SPEC section 7 acceptance queries
const SLANG = new Set(['sl', 'net-sl', 'm-sl', 'col', 'vulg']);
const firstResult = (res) => res.groups[0]?.results[0];
const groupOf = (res, id) => res.groups.find((g) => g.id === id);
const textGroupOf = (r) => r.groups.find((g) => g.id === 'text');
const ACCEPT = [
  ['昔は冒険者としてブイブイ言わせていた者もいるのだ', 'fiction', (r) => textGroupOf(r).segments.map((x) => x.text).join('/') === '昔/は/冒険者/として/ブイブイ/言わせていた/者/も/いる/のだ' && textGroupOf(r).results.some((h) => h.pack === 'vocab' && h.vocab.form === 'ブイブイ'), 'ブイブイ is one recognised word, not 部位 twice (SPEC 37)'],
  ['buibui', 'fiction', (r) => r.recognized && r.recognized.vocab.form === 'ぶいぶい', 'ぶいぶい recognised from romaji (SPEC 37)'],
  ['スワローズ', 'fiction', (r) => !r.groups.some((g) => g.results.some((h) => h.pack === 'vocab')), 'no list word cut out of a katakana word (SPEC 37)'],
  ['彼はスキーと言った', 'fiction', (r) => !textGroupOf(r).results.some((h) => h.pack === 'vocab'), 'スキーと is not a word (SPEC 37)'],
  ['パートタイム労働者が', 'fiction', (r) => textGroupOf(r).segments[0].text === 'パートタイム', 'two defined words stay apart (SPEC 37)'],
  ['ご利用ください', 'fiction', (r) => !textGroupOf(r)?.results.some((h) => h.pack === 'vocab'), 'ご + a defined word is not a list word (SPEC 37)'],
  ['町を去り姿を消した', 'fiction', (r) => !textGroupOf(r).results.some((h) => h.pack === 'vocab' && h.vocab.norm === '然り'), '去り is not 然り (SPEC 37)'],
  ['聞き回る', 'fiction', (r) => r.groups.length > 0 && !textGroupOf(r)?.results.some((h) => h.pack === 'vocab'), 'two defined words (聞く + 回る) beat a list word without a definition (SPEC 37)'],
  ['嵩にきて', 'fiction', (r) => r.groups[0].id === 'words' && head(firstResult(r)) === '笠に着る' && firstResult(r).via === 'te-form', '笠に着る first for the partly-kana te-form (SPEC 30)'],
  ['嵩(かさ)にきて', 'fiction', (r) => r.groups[0].id === 'words' && head(firstResult(r)) === '笠に着る', 'furigana in brackets is left out (SPEC 31)'],
  ['こん虫', 'fiction', (r) => r.groups[0].id === 'words' && head(firstResult(r)) === '昆虫' && firstResult(r).via === 'mixed', '昆虫 first for こん虫 (SPEC 30.2)'],
  ['首と肩', 'fiction', (r) => r.groups[0].id === 'text' && r.groups[0].segments.map((x) => x.text).join('/') === '首/と/肩', '首と stays 首 + と, not 首都 (SPEC 30.3)'],
  ['覆', 'fiction', (r) => groupOf(r, 'words').results.slice(0, 5).map(head).includes('覆す'), '覆す in the top 5 for the single kanji (SPEC 28.2)'],
  ['知らせ', 'fiction', (r) => groupOf(r, 'words').results.every((h) => head(h) !== '知る'), '44.2 知らせ is the noun (and 知らす), never 知る'],
  ['組み合わせ', 'fiction', (r) => groupOf(r, 'words').results.every((h) => head(h) !== '組み合う'), '44.2 組み合わせ: no 組み合う'],
  ['来られ', 'fiction', (r) => { const h = groupOf(r, 'words').results[0]; return head(h) === '来る' && store.getRecord('words', h.id).r[0] === 'くる'; }, '44.2 来られ = 来る (くる), not 来る (きたる)'],
  ['uchisuerare', 'fiction', (r) => head(firstResult(r)) === '打ち据える', '44.4 (owner) uchisuerare = stem of the passive of 打ち据える (romaji)'],
  ['うちすえられ', 'fiction', (r) => head(firstResult(r)) === '打ち据える', '44.4 うちすえられ (kana stem, whole query) = 打ち据える'],
  ['nagurare', 'fiction', (r) => head(firstResult(r)) === '殴る', '44.4 nagurare = 殴る, before the name Nagura'],
  ['kakare', 'fiction', (r) => head(firstResult(r)) === '掛かる' && groupOf(r, 'words').results.every((h) => head(h) !== '書く'), '44.4 kakare: 3 kana, no stem lookup (stays 掛かる imperative, no 書く)'],
  ['覆さん', 'fiction', (r) => head(firstResult(r)) === '覆す' && firstResult(r).via === "negative (-n) or literary volitional (-n, 'will / let us')", '覆す first, as the -n form (SPEC 28.3; label SPEC 34.10)'],
  ['kutsugaesan', 'fiction', (r) => head(firstResult(r)) === '覆す' && firstResult(r).via === "negative (-n) or literary volitional (-n, 'will / let us')", '覆す first, as the -n form (SPEC 28.3; label SPEC 34.10)'],
  ['地団駄', 'fiction', (r) => groupOf(r, 'words').results.every((h) => { const rec = store.getRecord(h.pack, h.id); return !(rec.k || []).includes('地団駄をふむ') && (!(rec.k || []).includes('地団駄を踏む') || (rec.h || []).includes('地団駄をふむ')); }),
    'search-only form 地団駄をふむ is hidden (rec.h), 地団駄を踏む is the shown form (SPEC 24)'],
  ['地団駄', 'fiction', (r) => r.groups[0].id === 'wikt' && head(firstResult(r)) === '地団駄', '地団駄 (Wiktionary, exact) above 地団駄を踏む'],
  ['じだんだ', 'fiction', (r) => r.groups[0].id === 'wikt' && head(firstResult(r)) === '地団駄', '地団駄 (Wiktionary, exact) first'],
  ['jihso', 'fiction', (r) => head(firstResult(r)) === '辞書' && r.didYouMean?.key === 'jisho' && r.didYouMean?.reason === 'letters swapped',
    '辞書 first, did-you-mean "jisho", reason "letters swapped"'],
  ['tensia', 'fiction', (r) => head(firstResult(r)) === '天才' && r.didYouMean?.key === 'tensai',
    '天才 first, did-you-mean "tensai"'],
  ['shojo', 'fiction', (r) => { const t = r.groups[0].results.slice(0, 3).map(head); return t.includes('少女'); },
    '少女 or 処女 in top 3 with 少女 present'],
  ['gakko', 'fiction', (r) => head(firstResult(r)) === '学校', '学校 first'],
  ['konichiwa', 'fiction', (r) => { const h = firstResult(r); const rec = h && store.getRecord(h.pack, h.id); return !!rec && ((rec.k || []).includes('今日は') || (rec.r || []).includes('こんにちは')); },
    'こんにちは / 今日は first'],
  ['kaki', 'fiction', (r) => !r.didYouMean && r.groups.every((g) => g.id === 'en' || g.results.every((h) => h.tier <= 2)),
    'only exact/prefix, no did-you-mean line'],
  ['たべた', 'fiction', (r) => { const h = firstResult(r); return head(h) === '食べる' && /past form/.test(h.note || ''); }, '食べる with past-form note'],
  ['食べさせられた', 'fiction', (r) => head(firstResult(r)) === '食べる', '食べる'],
  ['dictonary', 'fiction', (r) => r.groups[0]?.id === 'en' && r.didYouMean?.query === 'dictionary' && groupOf(r, 'en').results.slice(0, 3).map(head).includes('辞書'),
    'English, corrected to "dictionary", 辞書 in top 3'],
  ['hate', 'fiction', (r) => !!groupOf(r, 'en') && !!groupOf(r, 'words'), 'both groups present'],
  ['ore', 'fiction', (r) => head(firstResult(r)) === '俺', '俺 first under fiction ranking'],
  ['てめえ', 'fiction', (r) => { const h = firstResult(r); const rec = store.getRecord(h.pack, h.id); return (rec.k || []).includes('手前') || (rec.r || []).includes('てめえ'); },
    '手前 / てめえ entry'],
  ['kusa', 'fiction', (r) => {
    const w = groupOf(r, 'words');
    const kusaW = w && w.results.slice(0, 5).find((h) => head(h) === '草');
    const recW = kusaW && store.getRecord('words', kusaW.id);
    const slangW = recW && (recW.s || []).some((s) => (s.m || []).some((m) => SLANG.has(m)));
    const wk = groupOf(r, 'wikt');
    const kusaWk = wk && wk.results.slice(0, 5).some((h) => head(h) === '草');
    return !!(slangW || kusaWk);
  }, '草 with a slang sense (JMdict or Wiktionary) visible'],
  ['tanaka', 'fiction', (r) => !!groupOf(r, 'names')?.results.some((h) => head(h) === '田中'), '田中 in Names'],
];

// SPEC 18: the rows of design/typo-study.md section 3 with a stated "after" (position = in "Japanese words",
// English group for rows 41-45), and the SPEC 19.1 splits.
const rowsOf = (r, id = 'words') => (groupOf(r, id) || { results: [] }).results;
const isForm = (h, f) => { const rec = store.getRecord(h.pack, h.id); return (rec.k || []).includes(f) || (rec.r || []).includes(f); };
const posOf = (r, f, id = 'words') => rowsOf(r, id).findIndex((h) => isForm(h, f));
const firstIs = (f, id = 'words') => (r) => posOf(r, f, id) === 0;
const commonRec = (f) => { const k = store.keySpace('words', 'k'); const i = k.find(f); return i >= 0 && Array.from(k.idsOf(i)).some((id) => store.isCommon('words', id)); };
const splitIs = (parts) => (r) => {
  const g = groupOf(r, 'text');
  return !!g && g.segments.filter((x) => x.kind === 'word').map((x) => x.text).join(' / ') === parts.join(' / ');
};
const altsOf = (r) => ((groupOf(r, 'text') || {}).alts || []).map((a) => `${a.chips.map((x) => x.text).join(' / ')} <- ${a.instead.join(' / ')}`);
const hasAlt = (row) => (r) => altsOf(r).includes(row);
const STUDY = [
  ['naiso', (r) => posOf(r, '内緒') === 0 && posOf(r, '内装') === 1 && r.suggestions?.[0]?.chip === 'naisho', '#1 内緒 1st, 内装 2nd, first chip naisho (SPEC 21.1)'],
  ['naisho', firstIs('内緒'), '#2 内緒 1st'],
  ['kaisa', (r) => {
    const rows = rowsOf(r); const t0 = rows.filter((h) => h.tier === 0 && !h.via).length;
    return t0 > 0 && rows[0].tier === 0 && rows[0].key === 'kaisa' && isForm(rows[t0], '会社') && r.suggestions?.[0]?.chip === 'kaisha';
  }, '#3 (SPEC 21.1) a tier-0 かいさ row first; 会社 first after the tier-0 rows; first chip kaisha'],
  ['densa', (r) => { const i = posOf(r, '電車'); return i >= 0 && i <= 1; }, '#4 電車 in the top 2'],
  ['tosokan', (r) => firstIs('図書館')(r) && rowsOf(r)[0].cost === 0.4, '#5 図書館 1st at cost 0.4'],
  ['isso', (r) => firstIs('いっそ')(r) && posOf(r, '一緒') < 0, '#6 いっそ 1st, 一緒 not offered'],
  ['soji', firstIs('掃除'), '#7 掃除 1st'],
  ['sensee', firstIs('先生'), '#8 先生 1st'],
  ['eega', firstIs('映画'), '#9 映画 1st'],
  ['seki', (r) => {
    const rows = rowsOf(r); const i = posOf(r, '世紀');
    const lastCommonT0 = rows.reduce((m, h, k) => (h.tier === 0 && !h.via && store.isCommon(h.pack, h.id) ? k : m), -1);
    return firstIs('席')(r) && i > lastCommonT0;
  }, '#10 席 1st, 世紀 below the common exact rows'],
  ['jitsuwa', (r) => posOf(r, '実話') === 0 && posOf(r, '実は') === 1, '#11 (SPEC 21.1) 実話 (exact) 1st, 実は 2nd'],
  ['matawa', firstIs('又は'), '#12 又は 1st'],
  ['konnichiwa', firstIs('今日は'), '#13 今日は 1st'],
  ['shimbun', (r) => firstIs('新聞')(r) && rowsOf(r)[0].tier === 0 && !r.didYouMean, '#14 新聞 1st as exact, no line'],
  ['sempai', (r) => firstIs('先輩')(r) && rowsOf(r)[0].tier === 0 && !r.didYouMean, '#15 先輩 1st as exact'],
  ['ohsaka', firstIs('大阪'), '#16 大阪 1st'],
  ['ohkii', firstIs('大きい'), '#17 大きい 1st'],
  ['kalaoke', firstIs('カラオケ'), '#18 カラオケ 1st'],
  ['aligatou', (r) => firstIs('有難う')(r) && rowsOf(r)[0].tier === 0, '#19 有難う 1st, exact'],
  ['taksan', firstIs('沢山'), '#20 沢山 1st'],
  ['yoroshku', firstIs('宜しく'), '#21 宜しく 1st'],
  ['gozaimas', firstIs('御座います'), '#22 御座います 1st'],
  ['jihso', firstIs('辞書'), '#23 辞書 1st'],
  ['kawiai', firstIs('可愛い'), '#24 可愛い 1st'],
  ['nrko', firstIs('猫'), '#25 猫 1st'],
  ['arigto', (r) => posOf(r, 'ありがと') === 0 && posOf(r, '有難う') === 1, '#26 ありがと 1st, 有難う 2nd'],
  ['nekjo', firstIs('猫'), '#27 猫 1st'],
  ['watasjhi', firstIs('私'), '#28 私 1st'],
  ['kakik', (r) => firstIs('書き込む')(r) && !rowsOf(r).some((h) => isForm(h, '活気') && h.promoted), '#29 書き込む 1st, 活気 not promoted'],
  ['kakki', (r) => firstIs('活気')(r) && !rowsOf(r).some((h) => h.tier === 3), '#30 活気 1st, gate closed'],
  ['shiko', firstIs('思考'), '#31 思考 1st'],
  ['gakko', (r) => posOf(r, '学校') === 0 && posOf(r, 'がっこ') === 1, '#32 学校 1st, がっこ 2nd'],
  ['byoin', firstIs('病院'), '#33 病院 1st'],
  ['tokitoki', firstIs('時々'), '#34 時々 1st'],
  ['makisushi', firstIs('巻き寿司'), '#35 巻き寿司 1st'],
  ['ないしよ', firstIs('内緒'), '#36 内緒 1st'],
  ['がつこう', firstIs('学校'), '#37 学校 1st'],
  ['たへもの', firstIs('食べ物'), '#38 食べ物 1st'],
  ['たくえ', (r) => { const near = rowsOf(r).filter((h) => h.tier === 3 && !h.promoted); return near.length > 0 && isForm(near[0], '机'); }, '#39 机 = first near row'],
  ['さごと', firstIs('仕事'), '#40 仕事 1st'],
  ['seperate', (r) => firstIs('離す', 'en')(r) && r.didYouMean?.query === 'separate', '#41 corrected, 離す 1st'],
  ['recieve', (r) => firstIs('受ける', 'en')(r) && r.didYouMean?.query === 'receive', '#42 corrected, 受ける 1st'],
  ['apples', (r) => posOf(r, '林檎', 'en') >= 0, '#43 林檎 listed'],
  ['cats', (r) => { const i = posOf(r, '猫', 'en'); return i >= 0 && i <= 1; }, '#44 猫 in the top 2 (English; ruling 2026-11-13)'],
  ['running', (r) => { const h = rowsOf(r, 'en')[0]; return !!h && h.tier === 0 && !(h.note || '').includes('plural'); }, '#45 own exact hits first'],
  ['sense', firstIs('先生'), '#47 先生 1st'],
  ['keiki', (r) => {
    const rows = rowsOf(r); const i = posOf(r, 'ケーキ'); const firstT2 = rows.findIndex((h) => h.tier === 2);
    return firstIs('景気')(r) && i > 0 && (firstT2 < 0 || i < firstT2);
  }, '#48 景気 1st, ケーキ in the top block'],
  ['dewa', (r) => rowsOf(r)[0]?.tier === 0 && isForm(rowsOf(r)[0], '出羽') && posOf(r, 'では') === 1 && r.suggestions?.[0]?.chip === 'deha', '#49 (SPEC 21.1) the exact 出羽 1st, では 2nd, first chip deha'],
  ['rokou', (r) => rowsOf(r)[0]?.tier === 0 && isForm(rowsOf(r)[0], '露光') && posOf(r, '旅行') === 1 && r.suggestions?.[0]?.chip === 'ryokou', '#50 (SPEC 21.1) the exact 露光 1st, 旅行 2nd, first chip ryokou'],
  ['hirakana', firstIs('平仮名'), '#51 平仮名 1st'],
  ['biyoin', (r) => posOf(r, '美容院') === 0 && posOf(r, '病院') > 0, '#52 美容院 1st, 病院 after'],
  ['kaki', (r) => !rowsOf(r).some((h) => h.tier === 3) && !rowsOf(r).some((h) => isForm(h, 'かぎ') || isForm(h, 'かに')), '#53 exact rows only, no kagi / kani'],
  ['きよう', (r) => firstIs('器用')(r) && (commonRec('器用') ? posOf(r, '今日') < 0 : true), '#54 器用 1st, 今日 only if the gate opens'],
  ['きょうはいいてんきですね', splitIs(['きょう', 'は', 'いいてんき', 'です', 'ね']), '19.1 きょう / は / いいてんき / です / ね (ruling 2026-11-13)'],
  ['彼方の空まで', splitIs(['彼方', 'の', '空', 'まで']), '19.1 彼方 / の / 空 / まで'],
  ['食べさせられた子供たち', splitIs(['食べさせられた', '子供たち']), '19.1 食べさせられた / 子供たち'],
  ['国際宇宙ステーション計画', splitIs(['国際宇宙ステーション', '計画']), '19.1 国際宇宙ステーション / 計画'],
  ['くるまでまつ', hasAlt('くる / まで <- くるま / で'), '29 other split くる / まで instead of くるま / で'],
  ['ここではきものをぬぐ', hasAlt('で / はきもの <- では / きもの'), '29 other split で / はきもの instead of では / きもの'],
  ['今日は学校に行きたくない', (r) => altsOf(r).length === 1 && hasAlt('今日 / は <- 今日は')(r), '29 the only other split is 今日 / は instead of 今日は (no 学 / 校)'],
  ['彼は人気のない公園にいた', hasAlt('人気 / の / ない <- 人 / 気のない'), '29 other split 人気 / の / ない instead of 人 / 気のない'],
  ['ばあさんどれい', hasAlt('ばあ / さんど / れい <- ばあさん / どれい'), '29 other split ばあ / さんど / れい (the report\'s example)'],
  ['あなたのことがすきだからです', (r) => altsOf(r).length === 0 && !!groupOf(r, 'text'), '29 no other split (rare-word and names-only splits are not listed)'],
  ['すもももももももものうち', (r) => altsOf(r).length === 5, '29 at most 5 other splits'],
  // SPEC 32: the owner's bug batch of 2026-11-26
  ['悩ましボディを', (r) => splitIs(['悩まし', 'ボディ', 'を'])(r) && textHead(r, '悩まし') === '悩ましい', '32.1 悩まし / ボディ / を, 悩まし -> 悩ましい'],
  ['nayamashi', (r) => firstIs('悩ましい')(r) && rowsOf(r)[0].via === 'adjective stem', '32.1 romaji: 悩ましい 1st as the adjective stem'],
  ['なやまし', (r) => firstIs('悩ましい')(r) && rowsOf(r)[0].via === 'adjective stem', '32.1 kana: 悩ましい 1st as the adjective stem'],
  ['氷霜撃(アイシクルブレイク)', (r) => {
    const g = groupOf(r, 'text');
    return splitIs(['氷', '霜'])(r) && g.results.some((h) => h.pack === 'kanji' && h.kanji === '撃' && h.kd.on.includes('ゲキ'));
  }, '32.2 撃 matches no word: its kanji row (on ゲキ)'],
  ['氷霜撃(アイシクルブレイク)', (r) => {
    const g = groupOf(r, 'text');
    const rd = (g.readings || [])[0];
    const fr = g.results.filter((h) => h.fromReading);
    return !!rd && rd.reading === 'アイシクルブレイク' && rd.chips.map((x) => x.text).join('/') === 'アイシクル/ブレイク' &&
      fr.map((h) => h.segment).join('/') === 'アイシクル/ブレイク' && fr[0].readingHead === 'From the reading in brackets';
  }, '32.3 reading in brackets: line + its words アイシクル, ブレイク after the main words'],
  ['食事を終え、腹がくちくなったところで', (r) => textHead(r, 'くちくなった') === 'くちい', '32.4 くちくなった -> くちい (Nearest Jisho additions)'],
  ['くちく', (r) => { const i = posOf(r, 'くちい'); return i >= 0 && rowsOf(r)[i].via === 'adverb (-ku)'; }, '32.4 くちく lists くちい as its -ku form (after the exact 駆逐, SPEC 4.8)'],
  ['血判状', (r) => firstIs('血判状')(r) && rowsOf(r)[0].tier === 0, '32.4 血判状 exact (Nearest Jisho additions)'],
  ['ゼリー状の物', (r) => { const g = groupOf(r, 'text'); const h = g && g.results.find((x) => x.segment === '状'); return !!h && store.getRecord('words', h.id).r[0] === 'じょう'; },
    '32.5 状 after a noun: じょう (n-suf), not さま'],
  ['uronge', (r) => firstIs('胡乱')(r) && /-ge: seeming, looking$/.test(rowsOf(r)[0].note || ''), '32.6 胡乱 1st, note -ge: seeming, looking'],
  ['うろんげ', (r) => firstIs('胡乱')(r) && rowsOf(r)[0].via === '-ge: seeming, looking', '32.6 kana: 胡乱 1st'],
  ['胡乱げ', (r) => firstIs('胡乱')(r) && !groupOf(r, 'text'), '32.6 胡乱げ one piece: 胡乱 1st, no split'],
  ['悩ましげ', (r) => firstIs('悩ましげ')(r) && !rowsOf(r)[0].via, '32.6 the own entry 悩ましげ stays 1st'],
  ['尻も掻いてほしいのか', (r) => splitIs(['尻', 'も', '掻いて', 'ほしい', 'のか'])(r) && textHead(r, '掻いて') === '掻く', '32.7 尻 / も / 掻いて (掻く), not 藻掻く'],
  ['shobotsukasenagara', (r) => firstIs('しょぼつく')(r) && rowsOf(r)[0].via === 'causative + while (-nagara)', '32.8 しょぼつく via causative + -nagara'],
  ['しょぼつかせながら', (r) => firstIs('しょぼつく')(r) && rowsOf(r)[0].via === 'causative + while (-nagara)', '32.8 kana: しょぼつく'],
  ['toranu tanuki', firstIs('捕らぬ狸の皮算用'), '32.9 捕らぬ狸の皮算用 1st'],
  ['とらぬたぬき', (r) => posOf(r, '捕らぬ狸の皮算用') === 0, '32.9 kana: 捕らぬ狸の皮算用 1st in Japanese words'],
  // SPEC 34: outside audit R-001 (2026-11-26)
  ['部屋にいた', (r) => splitIs(['部屋', 'に', 'いた'])(r) && textHead(r, 'いた') === '居る', '34.1 / 34.20 部屋 / に / いた (居る)'],
  ['静かにしろ', (r) => textHead(r, 'しろ') === '為る' && textItem(r, 'しろ').via === 'imperative', '34.1 しろ = する (imperative), not 白'],
  ['助けてくれ', (r) => splitIs(['助けて', 'くれ'])(r) && textHead(r, 'くれ') === '呉れる', '34.1 くれ = くれる (imperative), not 暮れ'],
  ['車で来た', (r) => splitIs(['車', 'で', '来た'])(r) && textHead(r, '来た') === '来る', '34.1 / 34.3 車 / で / 来た (来る), not 来 = らい'],
  ['駅で会った', (r) => splitIs(['駅', 'で', '会った'])(r) && textHead(r, '会った') === '会う', '34.3 駅 / で / 会った, not 出会う'],
  ['かかってこい', firstIs('かかって来い'), '34.1 かかって来い 1st'],
  ['持ってきた', (r) => firstIs('持ってくる')(r) && rowsOf(r)[0].via === 'past', '34.1 (unchanged) 持ってくる 1st'],
  ['高かったら', (r) => firstIs('高い')(r) && rowsOf(r)[0].via === 'conditional (-tara)', '34.2 高い 1st, -tara'],
  ['食べなかったら', (r) => firstIs('食べる')(r) && rowsOf(r)[0].via === 'negative + conditional (-tara)', '34.2 食べる 1st, negative + -tara'],
  ['行かないで', (r) => firstIs('行く')(r) && rowsOf(r)[0].via === 'without doing (-naide)', '34.2 行く 1st, -naide'],
  ['tanni', (r) => { const t0 = rowsOf(r).filter((h) => h.tier === 0); return t0.some((h) => isForm(h, '単に')) && t0.some((h) => isForm(h, '単位')); }, '34.4 tanni: 単に and 単位 both exact'],
  ['konnya', firstIs('今夜'), '34.4 konnya: 今夜 1st'],
  ['zennin', firstIs('全員'), '34.4 zennin: 全員 1st'],
  ['honnyaku', firstIs('翻訳'), '34.4 honnyaku: 翻訳 1st'],
  ['benkyoushita', (r) => firstIs('勉強')(r) && /of 勉強する$/.test(rowsOf(r)[0].note || ''), '34.5 勉強 1st, note "... of 勉強する"'],
  ['知らねーよ', (r) => splitIs(['知らねー', 'よ'])(r) && textHead(r, '知らねー') === '知る', '34.6 知らねー (知る) / よ'],
  ['やめろっ！', (r) => splitIs(['やめろ'])(r) && textHead(r, 'やめろ') === '止める', '34.6 やめろ (止める), the final っ is no word'],
  ['殺しちまった', (r) => firstIs('殺す')(r), '34.6 (unchanged) 殺す 1st'],
  ['バグってる', (r) => firstIs('バグる')(r) && rowsOf(r)[0].tier === 0, '34.7 バグる 1st, exact (deinflected)'],
  ['ググった', (r) => firstIs('ググる')(r) && /form of ググる$/.test(rowsOf(r)[0].note || ''), '34.7 ググる 1st, note names ググる'],
  ['壊れそうな', (r) => firstIs('壊れる')(r), '34.9 壊れる 1st'],
  ['食べられていなかった', (r) => posOf(r, '食べる') >= 0 && posOf(r, '食べる') <= 1, '34.9 three rules deep: 食べる in the top 2'],
  ['食べすぎちゃった', (r) => posOf(r, '食べ過ぎる') >= 0 && posOf(r, '食べ過ぎる') <= 1, '34.9 (unchanged) 食べ過ぎる in the top 2'],
  ['あらん', (r) => { const i = posOf(r, '有る'); return i >= 0 && rowsOf(r)[i].via === "literary volitional (-n, 'will / let us')"; }, '34.10 あらん: 有る as literary volitional, never negative'],
  ['神の加護があらんことを', (r) => !!groupOf(r, 'text') && textHead(r, 'あらんことを') === 'あらん事を', '34.10 (unchanged) あらんことを is one piece'],
  ['彼は（昨日買ったばかりの）剣を抜いた', (r) => { const g = groupOf(r, 'text'); const w = g ? g.segments.filter((x) => x.kind === 'word').map((x) => x.text) : []; return w.includes('昨日') && w.includes('買った') && w[0] === '彼'; },
    '34.11 a clause in brackets stays in the text'],
  ['ロック', (r) => { const rows = rowsOf(r).filter((h) => { const rec = store.getRecord(h.pack, h.id); return !rec.k && (rec.r || [])[0] === 'ロック'; }); const ids = rows.map((h) => findEntry(store, 'words', 'ロック', 'ロック', addressOrdinal(store, 'words', h.id))); return rows.length >= 2 && new Set(ids).size === rows.length && ids.every((id, i) => id === rows[i].id); },
    '34.12 every ロック record has its own address (n)'],
  ['彼は駅で友達に会った。'.repeat(10), (r) => { const g = groupOf(r, 'text'); if (!g || !(g.moreWords > 0)) return false; const all = groupOf(search(store, '彼は駅で友達に会った。'.repeat(10), { phase: 'full', textAll: true }), 'text'); return all.moreWords === 0 && !all.segments.some((x) => x.kind === 'more'); },
    '34.13 60 words first, textAll lists the rest'],
  ['リンゴを2つ買った', (r) => splitIs(['リンゴ', 'を', '2つ', '買った'])(r) && textHead(r, '2つ') === '箇', '34.15 2つ is one piece: the counter つ (箇)'],
  ['1ヶ月後', (r) => splitIs(['1ヶ月', '後'])(r) && textHead(r, '1ヶ月') === 'ヶ月', '34.15 1ヶ月 is one piece: the counter ヶ月'],
  ['10分待った', (r) => splitIs(['10分', '待った'])(r) && store.getRecord('words', textItem(r, '10分').id).r[0] === 'ふん' && textItem(r, '10分').note === 'counter', '34.21 10分 = 分 (ふん, minute), labelled counter'],
  ['三人の男', (r) => splitIs(['三人', 'の', '男'])(r), '34.21 三人 stays one piece'],
  ['十分だ', (r) => splitIs(['十分', 'だ'])(r) && textHead(r, '十分') === '十分', '34.21 十分 (enough) is not 10 minutes'],
  ['振り帰った', (r) => (r.suggestions || []).some((x) => x.chip === '振り返った'), '34.16 chip 振り返った for the inflected slip'],
  ['omiage', (r) => firstIs('お土産')(r) && rowsOf(r)[0].note === 'search-only spelling of お土産', '34.17 omiage: お土産 with the search-only note (おみあげ)'],
  // SPEC 35: owner's report R-002 (2026-11-30), the six inputs first, then Carbon's rows
  ['思案げ', (r) => firstIs('思案')(r) && rowsOf(r)[0].via === '-ge: seeming, looking' && !groupOf(r, 'text'), '35.1 (owner) 思案げ: 思案 + -ge, no split'],
  ['nijirinijiri', (r) => firstIs('躙る')(r) && rowsOf(r)[0].via === 'repeated form', '35.2 (owner) nijirinijiri: 躙る, repeated form'],
  ['にじりにじり', (r) => firstIs('躙る')(r) && rowsOf(r)[0].note === 'stem of 躙る written twice: doing it again and again (a pattern, not a dictionary entry)' && !groupOf(r, 'text'), '35.2 (owner) にじりにじり: 躙る, no split'],
  ['軍配が上がる', (r) => firstIs('軍配が上がる')(r) && partHeads(rowsOf(r)[0]).join('/') === '軍配/上がる', '35.3 (owner) 軍配が上がる with its parts 軍配, 上がる'],
  ['荒事', (r) => { const rec = firstIs('荒事')(r) && store.getRecord('words', rowsOf(r)[0].id); return !!rec && rec.s.some((s) => s.g.includes('(theatrical) fighting scene')) && rec.s.some((s) => s.src === 'nj' && s.g.includes('violence')); },
    '35.4 (owner) 荒事: the kabuki sense and the added sense rough business / violence'],
  ['fukashisugi', (r) => (firstIs('吹かす')(r) || firstIs('蒸かす')(r)) && rowsOf(r)[0].via === '-sugiru: too much' && suggestionBarHtml(r) === '', '35.5 (owner) fukashisugi: 吹かす (or 蒸かす) + -sugi, and no "Did you mean" bar in the page'],
  ['ふかしすぎ', (r) => (firstIs('吹かす')(r) || firstIs('蒸かす')(r)) && !groupOf(r, 'text'), '35.5 (owner) ふかしすぎ: 吹かす first, no split into 不可視 / 過ぎ'],
  ['守ってくれるという魔族にゴマすって、いざという時のために自分の腕も磨いておく', (r) => textHead(r, 'ゴマすって') === '胡麻を擂る' && /with を left out/.test(textItem(r, 'ゴマすって').note || ''),
    '35.6 (owner) the full sentence: ゴマすって -> 胡麻を擂る (を left out)'],
  ['shiange', (r) => firstIs('思案')(r) && /-ge: seeming, looking$/.test(rowsOf(r)[0].note || ''), '35.1 shiange: 思案 1st'],
  ['思案げに首をかしげた', (r) => splitIs(['思案げ', 'に', '首をかしげた'])(r) && textHead(r, '思案げ') === '思案', '35.1 思案げ / に / 首をかしげた'],
  ['まつげ', (r) => firstIs('睫毛')(r) && !rowsOf(r).some((h) => (h.via || '').includes('-ge')), '35.1 まつげ: 睫毛, no 松 + -ge (unchanged)'],
  ['悩ましげ', (r) => firstIs('悩ましげ')(r) && !rowsOf(r)[0].via, '35.1 the own entry 悩ましげ stays 1st (unchanged)'],
  ['にじりにじりと後ずさる', (r) => splitIs(['にじりにじり', 'と', '後ずさる'])(r) && textHead(r, 'にじりにじり') === '躙る', '35.2 にじりにじり / と / 後ずさる'],
  ['あえぎあえぎ走る', (r) => splitIs(['あえぎあえぎ', '走る'])(r) && ['喘ぎ喘ぎ', '喘ぐ'].includes(textHead(r, 'あえぎあえぎ')), '35.2 あえぎあえぎ / 走る (own entry 喘ぎ喘ぎ first)'],
  ['ぴくりぴくり', (r) => { const h = rowsOf(r).at(-1); return h.tier === 4 && h.note === 'Not found in our dictionaries. Possibly ぴくり written twice (doing it again and again)'; }, '35.8 ぴくりぴくり is in no source: last, labelled as not found'],
  ['カリカリ', (r) => firstIs('カリカリ')(r) && !rowsOf(r).some((h) => h.via === 'repeated form'), '35.2 カリカリ: own entry, no 借りる / 刈る (unchanged)'],
  ['みみ', (r) => firstIs('耳')(r) && !rowsOf(r).some((h) => h.via), '35.2 みみ: 耳, never 見る (unchanged)'],
  ['ときとき', (r) => !rowsOf(r).some((h) => h.via === 'repeated form'), '35.2 ときとき is 時々 without voicing: no repeated form of 解く'],
  ['彼に軍配が上がった', (r) => splitIs(['彼', 'に', '軍配が上がった'])(r) && partHeads(textItem(r, '軍配が上がった')).join('/') === '軍配/上がる', '35.3 the text card of 軍配が上がる has its parts'],
  ['捕らぬ狸の皮算用', (r) => firstIs('捕らぬ狸の皮算用')(r) && partHeads(rowsOf(r)[0]).join('/') === '捕る/狸/皮算用', '35.3 捕らぬ狸の皮算用: parts 捕る, 狸, 皮算用'],
  ['ありがとう', (r) => firstIs('有難う')(r) && !rowsOf(r)[0].parts, '35.3 ありがとう: no parts (kana only; unchanged)'],
  ['思い出す', (r) => firstIs('思い出す')(r) && !rowsOf(r)[0].parts, '35.3 思い出す: no parts (no particle; unchanged)'],
  ['荒事は任せろ', (r) => splitIs(['荒事', 'は', '任せろ'])(r) && store.getRecord('words', textItem(r, '荒事').id).s.some((s) => s.g.includes('violence')), '35.4 荒事 / は / 任せろ, the card has the violence sense'],
  ['真面目すぎ', (r) => firstIs('真面目')(r) && rowsOf(r)[0].via === '-sugiru: too much', '35.5 真面目すぎ: 真面目 + -sugi'],
  ['tasuketekure', (r) => splitIs(['たすけて', 'くれ'])(r) && textHead(r, 'たすけて') === '助ける' && textHead(r, 'くれ') === '呉れる', '35.5 unspaced romaji: たすけて / くれ'],
  ['tasukete kure', (r) => splitIs(['たすけて', 'くれ'])(r), '35.5 spaced romaji: たすけて / くれ'],
  ['jihso', (r) => !groupOf(r, 'text') && r.didYouMean?.key === 'jisho', '35.5 jihso: no split, did-you-mean jisho (unchanged)'],
  ['seperate', (r) => !groupOf(r, 'text'), '35.5 seperate: an English correction, no split'],
  ['守ってくれるという魔族にゴマすって', (r) => { const g = groupOf(r, 'text'); const w = g ? g.segments.filter((x) => x.kind === 'word').map((x) => x.text) : []; return w.slice(-3).join('/') === '魔族/に/ゴマすって' && textHead(r, 'ゴマすって') === '胡麻を擂る'; },
    '35.6 ... 魔族 / に / ゴマすって (胡麻を擂る, not 掏る)'],
  ['gomasutte', (r) => firstIs('胡麻を擂る')(r) && rowsOf(r)[0].via === 'を left out + te-form', '35.6 gomasutte: 胡麻を擂る, te-form, を left out'],
  ['手焼いた', (r) => firstIs('手を焼く')(r) && rowsOf(r)[0].via === 'を left out + past', '35.6 手焼いた: 手を焼く, を left out'],
  ['風邪ひいた', (r) => { const h = rowsOf(r)[0]; return !!h && (isForm(h, '風邪ひく') || isForm(h, '風邪を引く')) && store.getRecord('words', h.id).s[0].g.includes('to catch a cold'); },
    '35.6 風邪ひいた: to catch a cold (JMdict has 風邪ひく as its own entry, which wins)'],
  ['きつく叱る', (r) => splitIs(['きつく', '叱る'])(r) && textHead(r, 'きつく') === 'きつい', '35.6 きつく / 叱る, きつく = きつい, never 気がつく (unchanged)'],
  ['見入る', (r) => firstIs('見入る')(r) && !rowsOf(r)[0].via, '35.6 見入る exact, never 身が入る (unchanged)'],
  // SPEC 35.8: doublings are never invented
  ...['tabetabe', 'たべたべ', '食べ食べ', 'nakinaki', '考え考え', '飲み飲み'].map((q) => [q, (r) => !rowsOf(r).some((h) => h.tier === 0 && /^repeated/.test(h.via || '')) && !(groupOf(r, 'text')?.segments || []).some((x) => x.text === q), '35.8 unattested doubling: no tier-0 row, no piece of a split']),
  ['tabetabe', (r) => { const h = rowsOf(r).at(-1); return isForm(h, '食べる') && h.tier === 4 && h.note === "Not found in our dictionaries. Possibly 食べる's stem written twice (doing it again and again)"; }, '35.8 tabetabe: 食べる last, labelled as not found'],
  ['休み休み', (r) => firstIs('休み休み')(r) && !rowsOf(r)[0].via, '35.8 休み休み: own entry'],
  ['泣く泣く', (r) => firstIs('泣く泣く')(r) && !rowsOf(r)[0].via, '35.8 泣く泣く: own entry'],
  ['繰り返し繰り返し', (r) => firstIs('繰り返す')(r) && rowsOf(r)[0].note === 'stem of 繰り返す written twice: doing it again and again (a pattern, not a dictionary entry)', '35.8 attested in a Tatoeba sentence'],
  // SPEC 35.9: a bare verb stem
  ['fukashi', (r) => ['不可視', 'フカシ', '付加詞', '吹かす', '蒸かす', '更かす'].every((f, i) => posOf(r, f) === i) && rowsOf(r)[3].note === 'stem of 吹かす, used as a noun', '35.9 fukashi: own entries, then 吹かす, 蒸かす, 更かす'],
  ['ふかし', (r) => ['不可視', '付加詞', 'フカシ', '吹かす', '蒸かす', '更かす'].every((f, i) => posOf(r, f) === i), '35.9 ふかし: own entries, then the three verbs'],
  ['ふかしの達人', (r) => splitIs(['ふかし', 'の', '達人'])(r) && textHead(r, 'ふかし') === '不可視' && textItem(r, 'ふかし').stems.map((x) => store.getRecord('words', x.id).k[0]).join('/') === '吹かす/蒸かす/更かす' && textItem(r, 'ふかし').others === 4, '35.9 the split and its choice stay; the verbs are under the other entries'],
  ['ふかして', (r) => firstIs('吹かす')(r) && rowsOf(r)[0].via === 'te-form', '35.9 ふかして: te-form (unchanged)'],
  ['fukashite', (r) => firstIs('吹かす')(r) && rowsOf(r)[0].via === 'te-form', '35.9 fukashite: te-form (unchanged)'],
  ...[['のみ', ['のみ', '鑿', '飲み']], ['よみ', ['読み', '黄泉', '良い']], ['およぎ', ['泳ぎ', '泳ぎ方', '泳ぎ回る']], ['かし', ['菓子', '貸し', '歌詞']], ['はなし', ['話', '放し', '話しかける']]]
    .map(([q, t]) => [q, (r) => rowsOf(r).slice(0, 3).map(head).join('/') === t.join('/'), '35.9 first 3 results unchanged: ' + t.join(', ')]),
  ['み', (r) => !rowsOf(r).some((h) => h.via === 'stem used as a noun'), '35.9 み: a 1-kana stem is out'],
  // SPEC 35.10: no romaji split in crumbs
  ...['taberitaberi', 'nomarinomari', 'kuberukuba', 'ritaberita', 'mogumirata', 'berutaberi'].map((q) => [q, (r) => !groupOf(r, 'text'), '35.10 nonsense romaji: no split']),
  ['haragakuchikunatta', splitIs(['はら', 'が', 'くちくなった']), '35.10 a real sentence in romaji is still split'],
  ['shiange', (r) => suggestionBarHtml(r) === '', '35.10 a derived word closes the "Did you mean" bar'],
  ['jihso', (r) => suggestionBarHtml(r) !== '', '35.10 a typo keeps its bar (unchanged)'],
  // SPEC 39: owner's bug batch 2026-12-02 (the owner's inputs first)
  ['自分はＡランクの冒険者であり、怒れる男たちよりも格上。男が新人にお痛する、それを諌(いさ)める自分。カッコイイ', (r) => textHead(r, 'お痛') === 'おいた' && !(groupOf(r, 'text').readings || []).length, '39.3 (owner) お痛 = おいた; 39.5 no word list for the reading いさ of 諌'],
  ['テレーズは悪びれもせず', (r) => splitIs(['テレーズ', 'は', '悪びれ', 'も', 'せず'])(r) && textHead(r, '悪びれ') === '悪びれる', '39.1 (owner) 悪びれ / も / せず'],
  ['古馴(な)染(じみ)。', (r) => splitIs(['古馴染'])(r) && textHead(r, '古馴染') === '古馴染み' && !(groupOf(r, 'text').readings || []).length, '39.2 (owner) 古馴染 = 古馴染み; 39.5 no reading lines'],
  ['穀米だ', (r) => lookupWords(groupOf(r, 'text').segments).includes('穀米'), '39.8 (owner) 穀米: lookup line for the joined kanji'],
  ['kome wo togu', (r) => splitIs(['こめ', 'を', 'とぐ'])(r) && textHead(r, 'とぐ') === '研ぐ', '39.7 (owner) kome wo togu: こめ / を / とぐ'],
  ['俺のすぐ脇で素振りを始めた', (r) => { const g = groupOf(r, 'text'); const i = g.results.findIndex((h) => h.segment === '素振り'); return i >= 0 && g.results[i + 1]?.homograph && store.getRecord('words', g.results[i + 1].id).r[0] === 'すぶり' && g.results[i].others === 0; }, '39.6 (owner) 素振り: そぶり and すぶり both shown'],
  ['振り向きもせずに去った', (r) => splitIs(['振り向き', 'も', 'せずに', '去った'])(r), '39.1 振り向き / も / せずに'],
  ['見つけさえすればいい', (r) => splitIs(['見つけ', 'さえ', 'すれば', 'いい'])(r), '39.1 見つけ / さえ / すれば (was 見 / つけ)'],
  ['米を買った', (r) => textHead(r, '米') === '米' && store.getRecord('words', textItem(r, '米').id).r[0] === 'こめ', '39.4 米 = こめ, not メートル'],
  ['煙草を減らす', (r) => splitIs(['煙草', 'を', '減らす'])(r), '39.4 煙草 stays one word (タバコ has no common other record)'],
  ['ご都合のよい時に', (r) => !groupOf(r, 'text').segments.some((x) => x.text === 'ご都'), '39.3 ご都合: no ご都 piece'],
  ['お食べ下さい', (r) => !groupOf(r, 'text').segments.some((x) => x.text === 'お食'), '39.3 お食べ: no お食 piece'],
  ['お出になりました', (r) => !groupOf(r, 'text').segments.some((x) => x.text === 'お出'), '39.3 お出: never おい'],
  ['取り引きがある', (r) => splitIs(['取り引き', 'が', 'ある'])(r), '39.2 取り引き stays whole'],
  ['成績の安売りや大学教師のレベルが低い', (r) => !groupOf(r, 'text').alts.some((x) => x.chips.some((c) => c.text === 'のレ')), '39.9 (owner) no のレ / ベル split out of のレベル'],
  ['お痛', (r) => firstIs('おいた')(r) && rowsOf(r)[0].note === 'お痛 is おいた written with kanji that read that way', '39.3 search お痛: おいた'],
  // SPEC 40: short sound words link to their doubled form
  ['ダボッとした小さなメイド服を着ている', (r) => { const h = textItem(r, 'ダボッ'); return !!h && h.sound === 'だぼだぼ' && store.getRecord('words', h.stems[0].id).r.includes('だぼだぼ'); }, '40.1 (owner) ダボッ = short form of だぼだぼ (not だぼ, dowel)'],
  ['ぐんっと伸びた', (r) => textItem(r, 'ぐんっと')?.sound === 'ぐんぐん', '40.1 ぐんっと = ぐんぐん'],
  ['コットを買う', (r) => !rowsOf(r).concat(groupOf(r, 'text')?.results || []).some((h) => h.sound), '40.1 a noun ending in ット (コット) is no sound word'],
  ['他方、成績評価の甘い授業が高く評価されたり、人気取りに走る教師が出たりし', (r) => { const g = groupOf(r, 'text'); return g.results.filter((h) => h.alt).every((h) => h.altIdx >= 0 && h.altIdx < g.alts.length); }, '40.2 (owner) every other-split word knows its split (colour)'],
  // SPEC 41: spoken, rough, old and Kansai forms (owner asked for the class 2026-12-04)
  ['寒っ', (r) => firstIs('寒い')(r), '41.1 寒っ = 寒い cut short'],
  ['うまっ', (r) => rowsOf(r)[0].via === 'exclamation (stem + っ)', '41.1 うまっ = うまい first, before 馬'],
  ['このラーメンうまっ！', splitIs(['この', 'ラーメン', 'うまっ']), '41.1 うまっ takes its run-final っ'],
  ['やめろっ', splitIs(['やめろ']), '41.1 やめろっ: the っ of a verb is still a separator'],
  ['あいつ、言いやがったな', (r) => textHead(r, '言いやがった') === '言う' && String(textItem(r, '言いやがった').via || '').includes('yagaru'), '41.2 言いやがった = 言う'],
  ['食べざるを得ない', (r) => firstIs('食べる')(r), '41.2 食べざるを得ない = 食べる'],
  ['勝たねばならぬ', (r) => textHead(r, '勝たねば') === '勝つ' && String(textItem(r, '勝たねば').via || '').includes('neba'), '41.3 勝たねば = 勝つ'],
  ['負けるまいと走った', (r) => textHead(r, '負けるまい') === '負ける' && String(textItem(r, '負けるまい').via || '').includes('mai'), '41.3 負けるまい = 負ける'],
  ['一緒に行こっか', (r) => textHead(r, '行こっか') === '行く' && String(textItem(r, '行こっか').via || '').includes('kka'), '41.4 行こっか = 行く'],
  ['なんでやねん、行かへんで', (r) => textHead(r, '行かへん') === '行く' && String(textItem(r, '行かへん').via || '').includes('hen'), '41.5 行かへん = 行く'],
  ['行かれへん', (r) => firstIs('行く')(r), '41.5 行かれへん = 行く (passive / potential + -hen)'],
  ['やらかしてもうた', (r) => firstIs('遣らかす')(r), '41.5 やらかしてもうた = やらかす'],
  // SPEC 42: owner's novel reading 2026-12-05 (the owner's inputs first)
  ['私はルーデウスの部屋にとって返した', (r) => { const w = groupOf(r, 'text').segments.filter((x) => x.kind === 'word').map((x) => x.text); return w.slice(-3).join('/') === '部屋/に/とって返した' && textHead(r, 'とって返した') === '取って返す'; }, '42.1 (owner) に / とって返した (取って返す), not にとって / 返した'],
  ['私なんかにかかずらわっていてはいけない', (r) => { const w = groupOf(r, 'text').segments.filter((x) => x.kind === 'word').map((x) => x.text); const v = textItem(r, 'かかずらわっていて'); return w.slice(0, 3).join('/') === '私/なんか/に' && !!v && v.normCard && store.getRecord('words', v.stems[0].id).r.includes('かかずらう'); }, '42.2 (owner) なんか / に, not なん / かに (蟹); 42.3 かかずらわる shows 拘う as a card'],
  ['私なんかに', (r) => { const it = textItem(r, 'なんか'); if (!it) return false; const rec = store.getRecord('words', it.id); return !(rec.k && rec.k.length) && rec.r.includes('なんか'); }, '42.5 (owner) the なんか piece shows the particle なんか, not 何か'],
  ['kakazurawatte', (r) => !!r.recognized && r.recognized.normCard && store.getRecord('words', r.recognized.stems[0].id).k.includes('拘う'), '42.3 (owner) kakazurawatte: かかずらわる with the card of 拘う'],
  ['十二年間の記憶が夢のように薄らぎ、落胆がこみ上げる。', (r) => textHead(r, '薄らぎ') === '薄らぐ' && textItem(r, '薄らぎ').via === 'continuative', '42.4 (owner) 薄らぎ = 薄らぐ (continuative), not 薄 / らぎ'],
  ['「えっ……？」髪だった。真っ赤な毛が、床にバサリと落ちていたのだ。', splitIs(['えっ', '髪', 'だった', '真っ赤', 'な', '毛', 'が', '床', 'に', 'バサリ', 'と', '落ちていた', 'のだ']), '42 (owner) this split stays as it is'],
  ['先生についていった', splitIs(['先生', 'に', 'ついていった']), '42.1 に / ついていった (ついて行く)'],
  ['彼にとって代わった', (r) => splitIs(['彼', 'に', 'とって代わった'])(r) && textHead(r, 'とって代わった') === '取って代わる', '42.1 に / とって代わった (取って代わる)'],
  ['君にとっておきの話がある', (r) => groupOf(r, 'text').segments.some((x) => x.text === 'とっておき'), '42.1 に / とっておき'],
  ['日本にとってもいい', (r) => groupOf(r, 'text').segments.some((x) => x.text === 'にとって'), '42.1 にとって stays (とっても has one kana more only)'],
  ['彼は傘を武器として使った', (r) => groupOf(r, 'text').segments.some((x) => x.text === 'として'), '42.1 として stays (して使 = 熾天使 holds no te-form)'],
  ['彼にどこかで会った記憶がある', (r) => groupOf(r, 'text').segments.some((x) => x.text === '会った'), '42.1 どこか / で / 会った (34.3 still refuses で = 出 after か)'],
  ['この昆虫についていくつか面白い事実を知った', (r) => groupOf(r, 'text').segments.some((x) => x.text === 'について'), '42.1 について / いくつか stays (いくつか runs past ついていく)'],
  ['この問題についてはしばしば論じられてきた', (r) => groupOf(r, 'text').segments.some((x) => x.text === 'について'), '42.1 について / は stays (no stem + particle + する edge counts)'],
  ['彼にとっては大切だ', (r) => groupOf(r, 'text').segments.some((x) => x.text === 'にとって'), '42.1 にとって / は stays (とっては = 取る + は)'],
  ['心が揺らぎ、涙が出た', (r) => textHead(r, '揺らぎ') === '揺らぐ' && textItem(r, '揺らぎ').via === 'continuative', '42.4 揺らぎ、 = 揺らぐ (the noun 揺らぎ follows)'],
  ['雪が積もり、道が消えた', (r) => textHead(r, '積もり') === '積もる', '42.4 積もり、 = 積もる'],
  ['彼の考え、それは正しい', (r) => textHead(r, '考え') === '考え', '42.4 after の the noun stays (考え)'],
  ['海の魔獣によって牽(ひ)かれる船は', (r) => textHead(r, '牽かれる') === '引く' && textItem(r, '牽かれる').base === '牽く', '43.1 牽かれる = 引く record, base 牽く (the card shows 牽く)'],
  ['踏みにじられはしたものの', (r) => textHead(r, '踏みにじられ') === '踏みにじる', '44.1 (owner) 踏みにじられ + は + した: stem of the passive 踏みにじられる = 踏みにじる'],
  ['彼に殴られ、倒れた', (r) => textHead(r, '殴られ') === '殴る' && textItem(r, '殴られ').via === 'continuative', '44.1 殴られ、 = 殴る (passive stem, continuative)'],
  ['書かれはした', (r) => textHead(r, '書かれ') === '書く', '44.1 書かれ + は + した = 書く'],
  ['車を盗まれ、歩くしかなかった。', (r) => textHead(r, '盗まれ') === '盗む', '44.1 盗まれ、 = 盗む'],
  ['犯人は逮捕され、刑務所に入れられた。', (r) => textHead(r, '逮捕され') === '逮捕' && textItem(r, '逮捕され').via === 'continuative', '44.3 逮捕され、 = 逮捕する (noun + する), not 逮捕 / され (去る)'],
  ['犯人は手錠をかけられ、連行された。', (r) => groupOf(r, 'text').segments.some((x) => x.text === '手錠'), '44.2 手錠 stays (no 錠を掛ける expression from a stem)'],
];
/** "Words in this text" item of one segment. */
function textItem(r, seg) {
  const g = groupOf(r, 'text');
  return g && g.results.find((x) => x.segment === seg);
}
/** Headword of the "Words in this text" item of one segment. */
function textHead(r, seg) {
  const g = groupOf(r, 'text');
  const h = g && g.results.find((x) => x.segment === seg);
  return h ? head(h) : null;
}
for (const [q, check, want] of STUDY) ACCEPT.push([q, 'fiction', check, want]);

function accept() {
  let pass = 0;
  const rows = [];
  for (const [q, rk, check, want] of ACCEPT) {
    const res = search(store, q, { ranking: rk, phase: 'full' });
    let ok = false;
    try { ok = !!check(res); } catch { ok = false; }
    if (ok) pass++;
    const n = flag('--top5') ? 5 : 3;
    const top3 = res.groups.map((g) => `${g.title}: ${g.results.slice(0, n).map(head).join(', ')}`).join(' | ');
    rows.push({ q, ok, want, top3, dym: res.didYouMean ? didYouMeanText(res.didYouMean) : '' });
  }
  let known = 0;
  for (const r of rows) {
    const k = !r.ok && KNOWN[r.q];
    if (k) known++;
    console.log(`${r.ok ? 'PASS' : k ? 'KNOWN' : 'FAIL'}  ${r.q}  (want: ${r.want})`);
    console.log(`      ${r.top3}${r.dym ? `\n      ${r.dym}` : ''}${k ? `\n      known difference: ${k}` : ''}`);
  }
  console.log(`\n${pass}/${rows.length - known} pass`);
  if (known) console.log(`${known} known differences (reported, rules unchanged; not counted)`);
}

// Rows that cannot pass under the rules as written (SPEC 18: reported, the rule is NOT changed). They are run and
// printed as KNOWN with the diagnosis, and not counted. Remove a row from here when a ruling changes the outcome.
const KNOWN = {}; // empty again since SPEC 34.20 (third ruling 2026-11-26): 部屋にいた passes

function bench() {
  for (const q of ['jisho', 'jihso', 'dictonary', 'naiso', 'kaisa', 'ないしよ']) {
    console.log(`${q.padEnd(10)} fast ${time(q, 'fast').toFixed(1)} ms   full ${time(q, 'full').toFixed(1)} ms`);
  }
}

if (flag('--accept')) accept();
if (flag('--bench')) bench();
for (const q of queries) show(q);
sampleMem();
clearInterval(memTimer);
if (flag('--accept') || flag('--bench') || flag('--mem')) {
  const v = store.version || {};
  console.log(`\ndata built ${v.built} (${v.jmdict}); load ${loadMs} ms ${JSON.stringify(loadTimes)}; records ${[...PACKS, SENT].map((p) => `${p} ${store.size(p)}`).join(', ')}`);
  console.log(`peak memory: rss ${(peakRss / 1048576).toFixed(0)} MB, heap+arrayBuffers ${(peakHeap / 1048576).toFixed(0)} MB; ` +
    `now heap ${(process.memoryUsage().heapUsed / 1048576).toFixed(0)} MB, arrayBuffers ${(process.memoryUsage().arrayBuffers / 1048576).toFixed(0)} MB`);
}
