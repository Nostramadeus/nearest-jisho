// Pack `vocab` (SPEC 37): words SudachiDict knows and our words / wikt packs lack. No definitions: the app only uses it to
// say "this is a real word" and to offer other dictionaries. Source: SudachiDict small + core + notcore (Apache 2.0; holds
// parts of UniDic, BSD, and of NEologd, Apache 2.0), without proper nouns. The licence notices ship in vocab.json.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { OUT, CACHE, download, rmCache, fetchOk, log, mb } from './util.mjs';
import { csvFields } from './pitch.mjs';
import { vocabKey, VOCAB_FILE } from '../../app/search/vocab.js';

export const SUDACHI = {
  name: 'SudachiDict 20261015 (small + core + notcore)',
  page: 'https://github.com/WorksApplications/SudachiDict',
  base: 'http://sudachi.s3-website-ap-northeast-1.amazonaws.com/sudachidict-raw/20261015/',
  layers: ['small_lex', 'core_lex', 'notcore_lex'],
  legal: 'https://raw.githubusercontent.com/WorksApplications/SudachiDict/develop/LEGAL',
  // the server does not answer: the copy published with the app (its filter may be one data refresh old)
  fallback: 'https://nostramadeus.github.io/nearest-jisho/data/',
};

/** The single file of a zip, unpacked (node stdlib; the lexicons are 65 to 140 MB unpacked). */
export function unzipSingle(b) {
  let e = b.length - 22;
  while (e >= 0 && b.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('not a zip file');
  const p = b.readUInt32LE(e + 16);
  const method = b.readUInt16LE(p + 10), size = b.readUInt32LE(p + 20), at = b.readUInt32LE(p + 42);
  const s = at + 30 + b.readUInt16LE(at + 26) + b.readUInt16LE(at + 28);
  const raw = b.subarray(s, s + size);
  return method === 0 ? raw : zlib.inflateRawSync(raw);
}

function* linesOf(buf) {
  for (let a = 0; a < buf.length;) {
    let i = buf.indexOf(10, a);
    if (i < 0) i = buf.length;
    yield buf.toString('utf8', a, i).replace(/\r$/, '');
    a = i + 1;
  }
}

const WORD_RE = /^[ぁ-ゖァ-ヺー㐀-䶿一-鿿豈-﫿々〆\u{20000}-\u{3134f}]+$/u;
const POS = { 名詞: 'n', 代名詞: 'pn', 形状詞: 'na', 副詞: 'adv', 感動詞: 'int', 連体詞: 'adn', 接続詞: 'conj', 動詞: 'v', 形容詞: 'adj' };

/**
 * One SudachiDict row -> { form, reading, pos, norm } or null when it is not wanted: proper nouns, numerals, particles,
 * auxiliaries, affixes, symbols, forms that are not the dictionary form, one-character words.
 * Columns: surface, left, right, cost, display form, pos 1-4, conjugation type, conjugation form, reading, normalized form.
 */
export function vocabRow(c) {
  if (c.length < 13) return null;
  const [p1, p2] = [c[5], c[6]], type = c[9], conj = c[10];
  let pos = POS[p1];
  if (!pos || (p1 === '名詞' && p2 !== '普通名詞')) return null;
  if (conj !== '*' && conj !== '終止形-一般') return null;
  if (/^文語/.test(type)) return null; // classical forms look like modern stems (去り: not 去る but さり = 然り)
  if (pos === 'v') pos = /^五段/.test(type) ? 'v5' : /^[上下]一段/.test(type) ? 'v1' : 'v';
  const form = c[4].normalize('NFKC');
  if (!WORD_RE.test(form) || Array.from(form).length < 2) return null;
  return { form, reading: c[11].normalize('NFKC'), pos, norm: c[12].normalize('NFKC') };
}

/**
 * Rows -> { keys, vals }: keys = sorted search keys (vocabKey), vals[i] = 'form|reading|pos|norm' entries joined by ';'.
 * Empty fields: form = the key, reading = the key in kana, norm = none. known(form): our packs have the word (then the row
 * is left out); a normalized form is kept only when they have it.
 */
export function vocabTable(rows, { known, toHiragana }) {
  const map = new Map();
  for (const r of rows) {
    if (known(r.form) || known(toHiragana(r.form))) continue;
    const key = vocabKey(r.form);
    const reading = toHiragana(r.reading);
    const norm = r.norm !== r.form && vocabKey(r.norm) !== key && known(r.norm) ? r.norm : '';
    const val = [r.form === key ? '' : r.form, reading === key ? '' : reading, r.pos, norm].join('|');
    const list = map.get(key);
    if (!list) map.set(key, [val]);
    else if (!list.includes(val)) list.push(val);
  }
  const keys = [...map.keys()].sort(); // code-unit order, like the other packs
  return { keys, vals: keys.map((k) => map.get(k).join(';')) };
}

/** The forms of a built pack (its key space k in keys.json). */
function formsOf(pack) {
  const obj = JSON.parse(fs.readFileSync(path.join(OUT, `${pack}.keys.json`), 'utf8'));
  return new Set(obj.k.keys.split('\n'));
}

async function reusePublished() {
  const v = await (await fetchOk(SUDACHI.fallback + 'version.json')).json();
  const entry = v.packs && v.packs.vocab;
  if (!entry) throw new Error('the published data has no vocab pack to fall back on');
  const text = await (await fetchOk(SUDACHI.fallback + VOCAB_FILE)).text();
  const o = JSON.parse(text);
  if (!o.keys || !o.legal) throw new Error('the published vocab pack is not valid');
  fs.writeFileSync(path.join(OUT, VOCAB_FILE), text);
  return { n: entry.n, bytes: Buffer.byteLength(text), reused: true };
}

export async function buildVocab({ toHiragana }) {
  const t0 = Date.now();
  const files = [];
  let legal;
  try {
    for (const l of SUDACHI.layers) files.push(await download(`${SUDACHI.base}${l}.zip`, `sudachi-${l}.zip`));
    legal = await (await fetchOk(SUDACHI.legal)).text();
    if (!/Apache License/.test(legal) || !/UniDic Consortium/.test(legal)) throw new Error('SudachiDict LEGAL text not recognised');
  } catch (e) {
    for (const l of SUDACHI.layers) rmCache(path.join(CACHE, `sudachi-${l}.zip`));
    log(`  SudachiDict unreachable (${e.message}): using the published vocab pack`);
    return reusePublished();
  }
  const words = formsOf('words'), wikt = formsOf('wikt');
  const known = (f) => words.has(f) || wikt.has(f);
  let seen = 0;
  const rows = [];
  for (const f of files) {
    for (const l of linesOf(unzipSingle(fs.readFileSync(f)))) {
      seen++;
      const r = vocabRow(l.includes('"') ? csvFields(l) : l.split(','));
      if (r) rows.push(r);
    }
    rmCache(f);
  }
  const { keys, vals } = vocabTable(rows, { known, toHiragana });
  if (seen < 2000000 || keys.length < 50000) throw new Error(`SudachiDict: only ${seen} rows, ${keys.length} words kept`);
  fs.mkdirSync(OUT, { recursive: true });
  const file = path.join(OUT, VOCAB_FILE);
  fs.writeFileSync(file + '.tmp', JSON.stringify({ source: SUDACHI.name, url: SUDACHI.page, legal, keys: keys.join('\n'), vals: vals.join('\n') }));
  fs.renameSync(file + '.tmp', file);
  const bytes = fs.statSync(file).size;
  const withNorm = vals.filter((v) => v.split(';').some((x) => x.split('|')[3])).length;
  log(`vocab: ${seen} rows, ${rows.length} dictionary forms, ${keys.length} words our packs lack (${withNorm} with a standard spelling they have), ${mb(bytes)}, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  return { n: keys.length, bytes, seen, withNorm };
}
