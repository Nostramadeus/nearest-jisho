// Pack builders: words, names, kanji, wikt (SPEC sections 2 and 3).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { PackWriter, englishKeys } from './packwriter.mjs';
import { OUT, download, rmCache, jmdictSimplifiedRecords, fetchOk, lines, log, mb } from './util.mjs';

const UNKNOWN = 999999;
const nfkc = (s) => String(s).normalize('NFKC');
const uniq = (a) => [...new Set(a)];

const KANA_RE = /^[ぁ-ゟ゠-ヿー]+$/u;
const isKanaStr = (s) => KANA_RE.test(s);

/**
 * ff from jiten.moe (SPEC 2.2 with the 2026-11-13 rulings):
 * - (word, reading) pair match, readings compared in hiragana;
 * - else word-only match, using only jiten rows whose (word, reading) pair no OTHER words record has
 *   (`allPairs` = every (form, hiragana reading) pair of the words pack);
 * - a jiten row whose word is kana only applies only when `kanaRowsOk` (no kanji forms, or a sense has misc uk);
 * - else fn when known, else 999999.
 */
function fictionRank(jiten, words, readingsHira, kanaRowsOk, fn, allPairs) {
  if (!jiten) return fn;
  const usable = words.filter((w) => kanaRowsOk || !isKanaStr(w));
  let best = Infinity;
  for (const w of usable) for (const r of readingsHira) {
    const v = jiten.pair.get(w + '\t' + r);
    if (v !== undefined && v < best) best = v;
  }
  if (best === Infinity) {
    for (const w of usable) {
      for (const [r, rank] of jiten.byWord.get(w) || []) {
        if (rank < best && !allPairs.has(w + '\t' + r)) best = rank;
      }
    }
  }
  if (best !== Infinity) return best;
  return fn < UNKNOWN ? fn : UNKNOWN;
}

// ---------------------------------------------------------------- words

export const MISC_COUNT_TAGS = ['sl', 'net-sl', 'm-sl', 'vulg', 'col', 'on-mim'];

/**
 * SPEC 34.17: JMdict <re_restr> as { reading: [written forms] } for the shown readings (`shownR`) whose
 * appliesToKanji is a list (not "*"), keeping only shown written forms (`shownK`); null when no reading is restricted.
 * kana = jmdict-simplified kana objects ({ text, appliesToKanji }).
 */
export function restrictedReadings(kana, shownR, shownK) {
  let out = null;
  for (const x of kana || []) {
    const ak = x.appliesToKanji || ['*'];
    if (ak.includes('*') || !shownR.includes(x.text)) continue;
    const ks = ak.filter((f) => shownK.includes(f));
    if (!ks.length) continue;
    (out ||= {})[x.text] = ks;
  }
  return out;
}

export async function buildWords({ release, romaji, jiten, jlpt, priority }) {
  const file = await download(release.url('jmdict-examples-eng'), 'jmdict-examples-eng.json.tgz');
  const w = new PackWriter(OUT, 'words', ['r', 'k', 'e']);
  const miscCount = Object.fromEntries(MISC_COUNT_TAGS.map((t) => [t, 0]));
  let header = null, examples = 0, withFf = 0, withFn = 0, withJ = 0, hiddenForms = 0;
  let withRp = 0, withRr = 0;
  const searchOnly = (x) => (x.tags || []).some((t) => t === 'sK' || t === 'sk');
  const forRank = []; // per record: [forms, hiragana readings, kanaRowsOk, fn]; ff is computed after all pairs are known
  const allPairs = new Set();
  for await (const item of jmdictSimplifiedRecords(file, 'words')) {
    if (item.header) { header = item.header; continue; }
    const e = item;
    // SPEC 24: search-only forms (JMdict tags sK / sk, e.g. 地団駄をふむ) stay in the search keys and the rank data
    // (kAll / rAll) but are not shown: rec.k / rec.r hold the forms to show, rec.h the hidden ones
    const kAll = e.kanji.map((x) => x.text);
    const rAll = e.kana.map((x) => x.text);
    const k = e.kanji.filter((x) => !searchOnly(x)).map((x) => x.text);
    let r = e.kana.filter((x) => !searchOnly(x)).map((x) => x.text);
    if (!r.length) r = rAll;
    const hid = uniq([...kAll, ...rAll]).filter((f) => !k.includes(f) && !r.includes(f));
    const rec = {};
    if (k.length) rec.k = k;
    if (r.length) rec.r = r;
    if (hid.length) { rec.h = hid; hiddenForms += hid.length; }
    // SPEC 34.17: JMdict <re_restr>: a shown reading that goes only with some written forms -> rec.rr[reading] = those
    const rr = restrictedReadings(e.kana, r, k);
    if (rr) { rec.rr = rr; withRr++; }
    if (e.kanji.some((x) => x.common) || e.kana.some((x) => x.common)) rec.c = 1;
    const seq = Number(e.id);
    // SPEC 27.2: indexes of the shown kana forms that carry a JMdict reading priority tag (re_pri)
    const rePri = priority.rePri && priority.rePri.get(seq);
    if (rePri && rec.r) {
      const rp = rec.r.map((f, i) => (rePri.has(f) ? i : -1)).filter((i) => i >= 0);
      if (rp.length) { rec.rp = rp; withRp++; }
    }
    const j = jlpt.map.get(seq);
    if (j) { rec.j = j; withJ++; }
    const senses = [];
    const eKeys = [];
    const seen = new Set();
    e.sense.forEach((s, si) => {
      const o = {};
      if (s.partOfSpeech.length) o.p = s.partOfSpeech;
      const g = s.gloss.filter((x) => !x.lang || x.lang === 'eng').map((x) => x.text);
      if (g.length) o.g = g;
      if (s.misc.length) o.m = s.misc;
      if (s.field.length) o.f = s.field;
      if (s.dialect.length) o.d = s.dialect;
      if (s.info.length) o.i = s.info.join('; ');
      const x = [];
      for (const ex of s.examples || []) {
        if (x.length >= 2) break;
        const ja = ex.sentences.find((t) => t.lang === 'jpn');
        const en = ex.sentences.find((t) => t.lang === 'eng');
        if (ja && en) x.push([ja.text, en.text]);
      }
      if (x.length) { o.x = x; examples += x.length; }
      senses.push(o);
      for (const gl of g) for (const word of englishKeys(gl)) {
        const key = word + '\u0000' + si;
        if (!seen.has(key)) { seen.add(key); eKeys.push([word, si]); }
      }
      for (const t of s.misc) if (t in miscCount) seen.add('misc:' + t);
    });
    for (const t of MISC_COUNT_TAGS) if (seen.has('misc:' + t)) miscCount[t]++;
    rec.s = senses;
    const fn = priority.get(seq) ?? UNKNOWN;
    if (fn < UNKNOWN) withFn++;
    const forms = uniq([...kAll, ...rAll]);
    const readingsHira = uniq(rAll.map((x) => romaji.toHiragana(x)));
    for (const f of forms) for (const rh of readingsHira) allPairs.add(f + '\t' + rh);
    const kanaRowsOk = kAll.length === 0 || e.sense.some((s) => s.misc.includes('uk'));
    forRank.push([forms, readingsHira, kanaRowsOk, fn]);
    w.add(rec, UNKNOWN, fn, {
      r: uniq(rAll.map((x) => romaji.kanaToRomaji(x)).filter(Boolean)),
      k: uniq([...kAll, ...rAll].map(nfkc)),
      e: eKeys,
    });
  }
  forRank.forEach(([forms, readingsHira, kanaRowsOk, fn], id) => {
    const ff = fictionRank(jiten, forms, readingsHira, kanaRowsOk, fn, allPairs);
    if (ff < UNKNOWN) withFf++;
    w.setFf(id, ff);
  });
  const res = w.finish();
  rmCache(file);
  log(`words: ${res.n} records, ${mb(res.bytes)} (${res.layout}); examples ${examples}; fn known ${withFn}; ff known ${withFf}; jlpt ${withJ}; search-only forms hidden ${hiddenForms}; readings with re_pri in ${withRp} records; restricted readings (re_restr) in ${withRr} records`);
  return { ...res, dictDate: header?.dictDate, miscCount, examples, withFn, withFf, withJ };
}

// ---------------------------------------------------------------- names

export async function buildNames({ release, romaji, jiten }) {
  const file = await download(release.url('jmnedict-all'), 'jmnedict-all.json.tgz');
  const w = new PackWriter(OUT, 'names', ['r', 'k']);
  let withFf = 0;
  for await (const item of jmdictSimplifiedRecords(file, 'words')) {
    if (item.header) continue;
    const e = item;
    const k = e.kanji.map((x) => x.text);
    const r = e.kana.map((x) => x.text);
    const t = [];
    const g = [];
    for (const tr of e.translation) {
      for (const ty of tr.type || []) t.push(ty);
      for (const x of tr.translation || []) if (!x.lang || x.lang === 'eng') g.push(x.text);
    }
    const rec = {};
    if (k.length) rec.k = k;
    if (r.length) rec.r = r;
    if (t.length) rec.t = uniq(t);
    if (g.length) rec.g = uniq(g);
    // ruling 2026-11-13: ff = jiten rank when a row matches a (kanji form, reading) pair exactly; fn = 999999
    let ff = UNKNOWN;
    if (jiten) for (const kf of k) for (const rd of r) {
      const v = jiten.exact.get(kf + '\t' + rd);
      if (v !== undefined && v < ff) ff = v;
    }
    if (ff < UNKNOWN) withFf++;
    w.add(rec, ff, UNKNOWN, {
      r: uniq(r.map((x) => romaji.kanaToRomaji(x)).filter(Boolean)),
      k: uniq([...k, ...r].map(nfkc)),
    });
  }
  const res = w.finish();
  rmCache(file);
  log(`names: ${res.n} records, ${mb(res.bytes)} (${res.layout}); ff known ${withFf}`);
  return { ...res, withFf };
}

// ---------------------------------------------------------------- kanji

export async function buildKanji({ release }) {
  const file = await download(release.url('kanjidic2-en'), 'kanjidic2-en.json.tgz');
  const out = {};
  let n = 0;
  for await (const item of jmdictSimplifiedRecords(file, 'characters')) {
    if (item.header) continue;
    const c = item;
    const o = {};
    const m = [], on = [], kun = [];
    for (const grp of c.readingMeaning?.groups || []) {
      for (const x of grp.meanings || []) if (x.lang === 'en') m.push(x.value);
      for (const x of grp.readings || []) {
        if (x.type === 'ja_on') on.push(x.value);
        else if (x.type === 'ja_kun') kun.push(x.value);
      }
    }
    const nanori = c.readingMeaning?.nanori || [];
    if (m.length) o.m = m;
    if (on.length) o.on = on;
    if (kun.length) o.kun = kun;
    if (nanori.length) o.n = nanori;
    const misc = c.misc || {};
    if (misc.strokeCounts?.length) o.s = misc.strokeCounts[0];
    if (misc.grade != null) o.g = misc.grade;
    if (misc.jlptLevel != null) o.j = misc.jlptLevel;
    if (misc.frequency != null) o.f = misc.frequency;
    out[c.literal] = o;
    n++;
  }
  const dest = path.join(OUT, 'kanji.json');
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(dest, JSON.stringify(out));
  rmCache(file);
  const bytes = fs.statSync(dest).size;
  log(`kanji: ${n} characters, ${mb(bytes)}`);
  return { n, bytes, files: ['kanji.json'] };
}

// ---------------------------------------------------------------- wikt

const EN_LABEL_RE = /slang|internet|fandom|colloquial|vulgar|derogatory|dialect|onomatopoei|men's speech|women's speech|childish|gyaru/i;
// SPEC 2.1 + ruling 2026-11-13: bare ネット replaced by ネットスラング / ネット用語
const JA_LABEL_RE = /俗語|スラング|卑語|隠語|若者言葉|2ちゃんねる|ネットスラング|ネット用語/;
const EN_DROP_POS = new Set(['romanization', 'character', 'soft-redirect']);
const STRUCT_TAGS = new Set(['alt-of', 'form-of', 'no-gloss']);
const JA_READING_TAGS = new Set(['go-on', 'kan-on', 'to-on', 'kan-yo-on', 'kun', 'ko-kun', 'on', 'nanori']);

const catNames = (cats) => (cats || []).map((c) => (typeof c === 'string' ? c : c.name)).filter(Boolean);
const senseLabels = (s) => [...(s.tags || []), ...(s.raw_tags || []), ...catNames(s.categories)];
const displayLabels = (s) => uniq([...(s.tags || []), ...(s.raw_tags || [])].filter((t) => !STRUCT_TAGS.has(t)));

function urlPart(headword) {
  return headword.replace(/ /g, '_').replace(/[%#?]/g, (c) => encodeURIComponent(c));
}

function rubyReading(form, ruby) {
  if (!ruby || !ruby.length) return null;
  let out = '', i = 0;
  for (const [base, rt] of ruby) {
    const j = form.indexOf(base, i);
    if (j < 0 || !rt) return null;
    out += form.slice(i, j) + rt;
    i = j + base.length;
  }
  out += form.slice(i);
  return isKanaStr(out) ? out : null;
}

function enReadings(e) {
  const r = [];
  if (isKanaStr(e.word)) r.push(e.word);
  for (const f of e.forms || []) {
    const tags = f.tags || [];
    if (tags.includes('canonical')) {
      const rr = rubyReading(f.form, f.ruby);
      if (rr) r.push(rr);
      else if (isKanaStr(f.form)) r.push(f.form);
    } else if ((tags.includes('hiragana') || tags.includes('katakana')) && isKanaStr(f.form)) {
      r.push(f.form);
    }
  }
  return uniq(r);
}

function jaReadings(e) {
  const r = [];
  if (isKanaStr(e.word)) r.push(e.word);
  for (const f of e.forms || []) {
    const tags = f.tags || [];
    if (!tags.includes('transliteration')) continue;
    if (tags.some((t) => JA_READING_TAGS.has(t))) continue;
    if (isKanaStr(f.form)) r.push(f.form);
  }
  return uniq(r);
}

/**
 * Stream a JSONL URL (optionally gzip file) through fn(entry); restarts on network failure. A source that is not an
 * http(s) URL is a local file (SPEC 35.4: tests and size checks on a downloaded copy).
 */
async function streamJsonl(url, gz, onStart, fn) {
  for (let attempt = 0; ; attempt++) {
    try {
      onStart();
      let src;
      if (/^https?:/.test(url)) src = Readable.fromWeb((await fetchOk(url)).body);
      else src = fs.createReadStream(url);
      if (gz) src = src.pipe(zlib.createGunzip());
      let n = 0, bad = 0;
      for await (const line of lines(src)) {
        if (!line) continue;
        let e;
        try { e = JSON.parse(line); } catch { bad++; continue; }
        n++;
        fn(e);
      }
      return { n, bad };
    } catch (err) {
      if (attempt >= 2) throw err;
      log(`  stream failed (${err.message}); restarting`);
    }
  }
}

/** All JMdict kanji/kana forms, read back from the words pack (space k). */
export function jmdictForms() {
  const j = path.join(OUT, 'words.keys.json');
  if (fs.existsSync(j)) return new Set(JSON.parse(fs.readFileSync(j, 'utf8')).k.keys.split('\n'));
  const t = path.join(OUT, 'words.k.txt');
  if (fs.existsSync(t)) return new Set(fs.readFileSync(t, 'utf8').split('\n'));
  throw new Error('wikt needs the words pack (build words first)');
}

/**
 * SPEC 34.8: every (written form, reading) pair of the words pack, read back from words.dat / words.off:
 * Set of "<NFKC form>\t<hiragana reading>" over k, r and the hidden forms h; kana forms of r and h are the readings.
 */
export function jmdictPairs(toHiragana, dir = OUT) {
  const dat = fs.readFileSync(path.join(dir, 'words.dat'));
  const offBuf = fs.readFileSync(path.join(dir, 'words.off'));
  const off = new Uint32Array(offBuf.buffer, offBuf.byteOffset, offBuf.byteLength / 4);
  const td = new TextDecoder();
  const pairs = new Set();
  for (let i = 0; i + 1 < off.length; i++) {
    const rec = JSON.parse(td.decode(dat.subarray(off[i], off[i + 1])));
    const all = [...(rec.k || []), ...(rec.r || []), ...(rec.h || [])];
    const readings = all.filter(isKanaStr).map((x) => toHiragana(nfkc(x)));
    for (const f of all) for (const r of readings) pairs.add(nfkc(f) + '\t' + r);
  }
  return pairs;
}

/** SPEC 35.4: Japanese Wiktionary senses that only point to another entry (kanji spelling of, see ...). */
export const JA_STUB_RE = /(漢字|旧字体|新字体|異体字|異|別|かな|仮名|ひらがな|平仮名|カタカナ|片仮名|ローマ字)表記。?$|を(参照|見よ)。?$|の(誤記|誤字|俗字|略字)。?$/;
export const JA_DEFS_MAX = 4;
/** A sense that starts with its reading in brackets: （くさ）草本植物の総称 -> [readings], rest. */
const READING_PREFIX_RE = /^[（(]([ぁ-ゖァ-ヺー・、,]+)[）)]\s*/u;

/**
 * SPEC 35.4: written form -> the JMdict records that have it: [{ r: [readings in hiragana], kanaOnly }], read back from
 * words.dat / words.off (forms k, r and h; a kana form names only records without a written form as kanaOnly).
 */
export function jmdictFormIndex(toHiragana, dir = OUT) {
  const dat = fs.readFileSync(path.join(dir, 'words.dat'));
  const offBuf = fs.readFileSync(path.join(dir, 'words.off'));
  const off = new Uint32Array(offBuf.buffer, offBuf.byteOffset, offBuf.byteLength / 4);
  const td = new TextDecoder();
  const index = new Map();
  for (let i = 0; i + 1 < off.length; i++) {
    const rec = JSON.parse(td.decode(dat.subarray(off[i], off[i + 1])));
    const r = uniq((rec.r || []).map((x) => toHiragana(nfkc(x))));
    if (!r.length) continue;
    const item = { r, kanaOnly: !(rec.k && rec.k.length) };
    for (const f of uniq([...(rec.k || []), ...(rec.h || []), ...(rec.r || [])].map(nfkc))) {
      let list = index.get(f);
      if (!list) index.set(f, (list = []));
      list.push(item);
    }
  }
  return index;
}

/**
 * SPEC 35.4: one Japanese Wiktionary entry as a candidate for the definitions of a JMdict word (before matching):
 * { word, readings (hiragana), kanjiForms, senses: [{ g, m?, rd? }], u } or null. Senses: no form-of / alt-of stubs
 * (JA_STUB_RE); rd = the readings a sense names in brackets at its start (the brackets are cut off); a sub-sense loses the
 * parent gloss it repeats. No reading of its own (only on / kun readings): the readings the senses name.
 */
export function jaCandidate(e, readings, toHiragana) {
  if (['character', 'symbol', 'romanization', 'name', 'proper noun'].includes(e.pos)) return null; // 角 (すみ) the surname
  const tags = e.tags || [];
  if (tags.includes('form-of') || tags.includes('alt-of')) return null;
  const senses = [];
  let parent = null; // a sub-sense repeats its parent's gloss first (軍配団扇の略。 / 相撲の勝敗の判定。): cut it off
  for (const x of e.senses || []) {
    const st = x.tags || [];
    if (x.form_of || x.alt_of || st.includes('form-of') || st.includes('alt-of') || st.includes('no-gloss')) continue;
    let g = (x.glosses || []).filter(Boolean);
    if (!g.length || g.some((t) => JA_STUB_RE.test(t))) continue;
    if (g.length > 1 && g[0] === parent) g = g.slice(1);
    else parent = g[0];
    const o = {};
    const m0 = READING_PREFIX_RE.exec(g[0]);
    if (m0) { o.rd = m0[1].split(/[・、,]/).filter(Boolean).map((t) => toHiragana(t)); g = [g[0].slice(m0[0].length), ...g.slice(1)].filter(Boolean); }
    if (!g.length) continue;
    o.g = g;
    const m = displayLabels(x);
    if (m.length) o.m = m;
    senses.push(o);
  }
  if (!senses.length) return null;
  // an entry without a reading of its own (猫, 草: only on / kun readings) takes the readings its senses name (（ねこ）)
  let own = uniq(readings.map((x) => toHiragana(nfkc(x))));
  const fromSenses = !own.length && senses.some((x) => x.rd);
  if (fromSenses) {
    own = uniq(senses.flatMap((x) => x.rd || []));
    let last = null; // a sense without its reading in brackets continues the reading of the sense before it
    for (const x of senses) { if (x.rd) last = x.rd; else if (last) x.rd = last; }
  }
  return {
    word: nfkc(e.word),
    readings: own,
    fromSenses,
    kanjiForms: uniq((e.forms || []).filter((f) => (f.tags || []).includes('kanji') && f.form).map((f) => nfkc(f.form))),
    senses,
    u: `https://ja.wiktionary.org/wiki/${urlPart(e.word)}`,
  };
}

/**
 * SPEC 35.4: match the candidates to JMdict records. Written forms of a candidate: its headword, its forms tagged kanji,
 * and for a kana headword that has only ONE candidate entry, the kanji spellings whose "kanji spelling of" stub points to
 * it (上がる -> あがる). For each written form W, the JMdict records with W (for a kana W: only records without a written
 * form, and only when the candidate has no kanji form): the candidate has no reading -> W must have exactly one record;
 * else exactly one record must share a reading with it. Key "W\t<that reading>". A sense that names its reading in
 * brackets is kept only when that reading is a key reading. An entry whose readings come only from its senses (角:
 * （つの）..., （かど）...) gives one record per JMdict record of W, each with the senses of its readings. At most
 * JA_DEFS_MAX senses per record. Returns [[record, { j: keys }]].
 */
export function resolveJaDefs(cands, stubs, formIndex) {
  const perWord = new Map();
  for (const c of cands) perWord.set(c.word, (perWord.get(c.word) || 0) + 1);
  const stubOf = new Map(); // kana word -> kanji spellings
  for (const [kanji, kana] of stubs) { let s = stubOf.get(kana); if (!s) stubOf.set(kana, (s = new Set())); s.add(kanji); }
  const out = [];
  for (const c of cands) {
    const written = new Set([c.word, ...c.kanjiForms]);
    if (isKanaStr(c.word) && perWord.get(c.word) === 1) for (const k of stubOf.get(c.word) || []) written.add(k);
    const hasKanji = [...written].some((w) => !isKanaStr(w));
    const keys = [], keyReadings = new Set();
    for (const w of written) {
      const kana = isKanaStr(w);
      if (kana && hasKanji) continue;
      const recs = (formIndex.get(w) || []).filter((x) => !kana || x.kanaOnly);
      if (c.fromSenses) {
        for (const rec of recs) {
          const rs = rec.r.filter((y) => c.readings.includes(y));
          if (!rs.length) continue;
          const senses = c.senses.filter((x) => x.rd && x.rd.some((y) => rec.r.includes(y))).slice(0, JA_DEFS_MAX).map(slim);
          if (senses.length) out.push([{ src: 'wj', u: c.u, s: senses }, { j: [w + '\t' + rs[0]] }]);
        }
        continue;
      }
      let pick = null, r = null;
      if (!c.readings.length) { if (recs.length === 1) { pick = recs[0]; r = pick.r[0]; } }
      else {
        const m = recs.filter((x) => x.r.some((y) => c.readings.includes(y)));
        if (m.length === 1) { pick = m[0]; r = pick.r.find((y) => c.readings.includes(y)); }
      }
      if (!pick) continue;
      keys.push(w + '\t' + r);
      for (const y of pick.r) keyReadings.add(y);
    }
    if (!keys.length) continue;
    const senses = c.senses.filter((x) => !x.rd || x.rd.some((y) => keyReadings.has(y))).slice(0, JA_DEFS_MAX).map(slim);
    if (!senses.length) continue;
    out.push([{ src: 'wj', u: c.u, s: senses }, { j: uniq(keys) }]);
  }
  return out;
}
const slim = (x) => (x.m ? { g: x.g, m: x.m } : { g: x.g });

/** SPEC 34.8: Japanese Wiktionary labels kept with the wide rule: dialect and colloquial words. */
export const JA_WIDE_LABEL_RE = /方言|口語/;

/**
 * SPEC 2.1 / 34.8: is a Wiktionary entry kept? `slang`: it has a slang-type label; `labelled`: (ja) a 方言 / 口語 label.
 * Old rule (wide = false): English entries are kept when slang or "missing" (neither the headword nor any of its
 * readings is a JMdict form); Japanese entries only when slang.
 * Wide rule (SPEC 34.8, ON by default; build flag --no-wikt-wide turns it off): kept when slang, labelled, or when JMdict has no record with the same
 * written form AND the same reading (an entry without readings: the same written form). A homophone alone no longer
 * drops a word (魔導師 is kept although JMdict has まどうし for 魔道士).
 */
export function wiktKeep({ src, hw, readings, slang, labelled }, { forms, pairs, toHiragana }, wide) {
  if (slang) return true;
  if (!wide) return src === 'we' && !forms.has(nfkc(hw)) && !readings.some((x) => forms.has(nfkc(x)));
  if (labelled) return true;
  if (!readings.length) return !forms.has(nfkc(hw));
  return !readings.some((x) => pairs.has(nfkc(hw) + '\t' + toHiragana(nfkc(x))));
}

/**
 * opts.jaDefs (SPEC 35.4, ON by default; build flag --no-ja-defs): also keep the Japanese definitions of words JMdict has
 * (jaCandidate, resolveJaDefs). opts.out / jaSrc / enSrc: another output folder and sources (a local file, or 'skip'), for size checks.
 */
export async function buildWikt({ romaji, jiten, wide = true, jaDefs = true, out = OUT, jaSrc = null, enSrc = null }) {
  const forms = jmdictForms();
  // SPEC 34.8: the wide rule needs the JMdict form + reading pairs; they are also read when the flag is off, so the
  // build log reports how many records the wide rule would add
  const pairs = jmdictPairs(romaji.toHiragana);
  const keepCtx = { forms, pairs, toHiragana: romaji.toHiragana };
  const formIndex = jaDefs ? jmdictFormIndex(romaji.toHiragana) : null; // SPEC 35.4
  const wideExtra = { we: 0, wj: 0 };
  const recs = []; // [record, rank, keys]
  const stats = { we: { lines: 0, kept: 0, bySlang: 0, byMissing: 0, available: false }, wj: { lines: 0, kept: 0, available: false } };
  const rankOf = (hw) => (jiten && jiten.word.has(hw) ? jiten.word.get(hw) : UNKNOWN);

  // ---- English Wiktionary (kaikki), Japanese entries
  const enUrl = enSrc || 'https://kaikki.org/dictionary/Japanese/kaikki.org-dictionary-Japanese.jsonl';
  let enRecs = [];
  try {
    if (enUrl === 'skip') throw new Error('skipped by option');
    log(`wikt-en ${enUrl}`);
    const r = await streamJsonl(enUrl, false, () => { enRecs = []; }, (e) => {
      if (e.lang !== 'Japanese' && e.lang_code !== 'ja') return;
      if (EN_DROP_POS.has(e.pos)) return;
      const entryCats = catNames(e.categories);
      const senses = e.senses || [];
      const slang = senses.some((s) => senseLabels(s).some((t) => EN_LABEL_RE.test(t))) || entryCats.some((t) => EN_LABEL_RE.test(t));
      const hw = nfkc(e.word);
      const readings = enReadings(e);
      const entry = { src: 'we', hw, readings, slang, labelled: false };
      const keepOld = wiktKeep(entry, keepCtx, false);
      const keepWide = wiktKeep(entry, keepCtx, true);
      if (!keepWide && !keepOld) return;
      const kept = [];
      for (const s of senses) {
        const tags = s.tags || [];
        if (s.form_of || tags.includes('form-of') || tags.includes('romanization')) continue;
        const g = (s.glosses || []).filter(Boolean);
        if (!g.length) continue;
        const o = { p: [e.pos] };
        o.g = g;
        const m = displayLabels(s);
        if (m.length) o.m = m;
        kept.push(o);
        if (kept.length >= 6) break;
      }
      if (!kept.length) return;
      // SPEC 34.8: counted only for records that are really written (an entry without glosses is never one)
      if (keepWide && !keepOld) wideExtra.we++;
      if (!(wide ? keepWide : keepOld)) return;
      const rec = { src: 'we', k: [e.word] };
      if (readings.length) rec.r = readings;
      rec.u = `https://en.wiktionary.org/wiki/${urlPart(e.word)}#Japanese`;
      rec.s = kept;
      const eKeys = [];
      kept.forEach((s, si) => {
        const seen = new Set();
        for (const gl of s.g) for (const wd of englishKeys(gl)) if (!seen.has(wd)) { seen.add(wd); eKeys.push([wd, si]); }
      });
      enRecs.push([rec, rankOf(e.word), { r: uniq(readings.map((x) => romaji.kanaToRomaji(x)).filter(Boolean)), k: uniq([e.word, ...readings].map(nfkc)), e: eKeys }, slang]);
    });
    stats.we.lines = r.n;
    stats.we.available = true;
  } catch (err) {
    log(`  wikt-en SKIPPED: ${err.message}`);
    stats.we.error = err.message;
    enRecs = [];
  }
  for (const x of enRecs) { if (x[3]) stats.we.bySlang++; else stats.we.byMissing++; recs.push(x); }
  stats.we.kept = enRecs.length;
  enRecs = null;

  // ---- Japanese Wiktionary (kaikki ja extract)
  const jaUrl = jaSrc || 'https://kaikki.org/dictionary/downloads/ja/ja-extract.jsonl.gz';
  let jaRecs = [];
  let supRecs = [], jaCands = [], jaStubs = []; // SPEC 35.4: Japanese definitions of JMdict words
  try {
    if (jaUrl === 'skip') throw new Error('skipped by option');
    log(`wikt-ja ${jaUrl}`);
    const r = await streamJsonl(jaUrl, true, () => { jaRecs = []; jaCands = []; jaStubs = []; }, (e) => {
      if (e.lang !== '日本語') return;
      // SPEC 35.4: "kanji spelling of <kana word>" stubs link a kanji form to its kana entry (上がる -> あがる)
      if (jaDefs && (e.tags || []).includes('form-of') && !isKanaStr(nfkc(e.word))) {
        for (const s of e.senses || []) for (const f of s.form_of || []) if (f.word && isKanaStr(nfkc(f.word))) jaStubs.push([nfkc(e.word), nfkc(f.word)]);
      }
      const entryCats = catNames(e.categories);
      const senses = e.senses || [];
      const slang = senses.some((s) => senseLabels(s).some((t) => JA_LABEL_RE.test(t))) || entryCats.some((t) => JA_LABEL_RE.test(t));
      // SPEC 34.8: dialect / colloquial label of the entry or a sense (kept with the wide rule, shown as a tag)
      const wideLabel = (labels) => { for (const t of labels) { const m = JA_WIDE_LABEL_RE.exec(t); if (m) return m[0]; } return null; };
      const entryLabel = wideLabel(entryCats);
      const labelled = !!entryLabel || senses.some((s) => wideLabel(senseLabels(s)));
      const readings = jaReadings(e);
      const entry = { src: 'wj', hw: nfkc(e.word), readings, slang, labelled };
      const keepOld = wiktKeep(entry, keepCtx, false);
      const keepWide = wiktKeep(entry, keepCtx, true);
      // SPEC 35.4: an entry that is not written as its own record may hold definitions of a JMdict word
      if (jaDefs && !(wide ? keepWide : keepOld)) { const c = jaCandidate(e, readings, romaji.toHiragana); if (c) jaCands.push(c); }
      if (!keepWide && !keepOld) return;
      const kept = [];
      for (const s of senses) {
        const g = (s.glosses || []).filter(Boolean);
        if (!g.length) continue;
        const o = {};
        if (e.pos) o.p = [e.pos];
        o.g = g;
        const m = displayLabels(s);
        const tag = wide && !slang ? (wideLabel(senseLabels(s)) || entryLabel) : null;
        if (tag && !m.some((x) => x.includes(tag))) m.push(tag); // the label shows as a tag on the card
        if (m.length) o.m = m;
        kept.push(o);
      }
      if (!kept.length) return;
      if (keepWide && !keepOld) wideExtra.wj++;
      if (!(wide ? keepWide : keepOld)) return;
      const rec = { src: 'wj', k: [e.word] };
      if (readings.length) rec.r = readings;
      rec.u = `https://ja.wiktionary.org/wiki/${urlPart(e.word)}`;
      rec.s = kept;
      jaRecs.push([rec, rankOf(e.word), { r: uniq(readings.map((x) => romaji.kanaToRomaji(x)).filter(Boolean)), k: uniq([e.word, ...readings].map(nfkc)) }]);
    });
    stats.wj.lines = r.n;
    stats.wj.available = true;
  } catch (err) {
    log(`  wikt-ja SKIPPED: ${err.message}`);
    stats.wj.error = err.message;
    jaRecs = [];
  }
  stats.wj.kept = jaRecs.length;
  for (const x of jaRecs) recs.push(x);
  jaRecs = null;
  if (jaDefs) supRecs = resolveJaDefs(jaCands, jaStubs, formIndex);
  jaCands = null; jaStubs = null;

  const w = new PackWriter(out, 'wikt', jaDefs ? ['r', 'k', 'e', 'j'] : ['r', 'k', 'e']);
  for (const [rec, rank, keys] of recs) w.add(rec, rank, rank, keys);
  // SPEC 35.4: the Japanese definitions after every searchable record (no r / k / e keys: never a search hit)
  for (const [rec, keys] of supRecs) w.add(rec, UNKNOWN, UNKNOWN, keys);
  stats.jaDefs = { on: jaDefs, records: supRecs.length, keys: supRecs.reduce((n, x) => n + x[1].j.length, 0) };
  log(`wikt Japanese definitions of JMdict words (${jaDefs ? 'ON' : 'off: --no-ja-defs'}): ${supRecs.length} records, ${stats.jaDefs.keys} keys`);
  supRecs = null;
  const res = w.finish();
  log(`wikt: ${res.n} records (we ${stats.we.kept}: slang ${stats.we.bySlang}, not in JMdict ${stats.we.byMissing}; wj ${stats.wj.kept}), ${mb(res.bytes)} (${res.layout})`);
  // SPEC 34.8: size estimate of the wide rule (records it keeps that the old rule drops)
  const extra = wideExtra.we + wideExtra.wj;
  const nSearch = res.n - stats.jaDefs.records; // SPEC 35.4: the definitions records are not counted here
  log(`wikt wide rule (${wide ? 'ON' : 'off: --no-wikt-wide'}): ${wide ? 'added' : 'would add'} ${extra} records (we ${wideExtra.we}, wj ${wideExtra.wj}) = ${nSearch ? Math.round((extra / (wide ? nSearch - extra : nSearch)) * 100) : 0}% of the ${wide ? 'old' : 'current'} pack`);
  stats.wide = { on: wide, ...wideExtra };
  return { ...res, wiktStats: stats };
}
