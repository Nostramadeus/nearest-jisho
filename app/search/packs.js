// Pack reader (SPEC 3). The ONLY module that knows the data file layout.
// Pure: no fetch, no fs. The caller passes readFile(name, onBytes) -> Promise<ArrayBuffer|Uint8Array>
// (worker: fetch / Cache Storage; node: fs). readFile must reject when a file does not exist.

import { fold, hash32 } from './fold.js';
import { letterMask } from './cost.js';
import { kanaToRomaji, toHiragana } from './romaji.js';
import { ADDITIONS, ADDITION_RANK } from './additions.js';
import { VOCAB, VOCAB_FILE } from './vocab.js';

export const PACKS = ['words', 'names', 'wikt']; // searchable packs
export const SENT = 'sent'; // Tatoeba sentence pack (SPEC 13): no .meta, key space "h" with forms
/** Load order (SPEC 13.4). "kanji" is kanji.json; "vocab" (SPEC 37) is vocab.json, one file without records. */
export const LOAD_ORDER = ['words', 'kanji', 'wikt', 'vocab', 'sent', 'names'];
export const SPACES = { words: ['r', 'k', 'e'], names: ['r', 'k'], wikt: ['r', 'k', 'e'] };
/**
 * SPEC 35.4: key spaces a pack may have (read from keys.json only; older data has none). wikt j: "<written form>\t<reading
 * in hiragana>" of a JMdict word -> the Japanese Wiktionary records holding its definitions (records without other keys).
 */
export const OPTIONAL_SPACES = { wikt: ['j', 'd'] }; // d: the same for English Wiktionary (SPEC 35.7)
/**
 * SPEC 35.7: the text of a definition for "is it the same text?": case, punctuation, spaces and a leading to / a / an / the
 * do not count.
 */
export function normDef(text) {
  return String(text).normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}]+/gu, ' ').replace(/\s+/g, ' ').trim().replace(/^(?:to|a|an|the) /, '');
}

/** Files of one pack in the default layout (used by the worker for progress and by the update downloader). */
export function packFiles(pack) {
  if (pack === SENT) return [`${pack}.dat`, `${pack}.off`, `${pack}.keys.json`];
  return [`${pack}.dat`, `${pack}.off`, `${pack}.meta`, `${pack}.keys.json`];
}
/** Files of the alternative binary key layout (SPEC 3, used when keys.json would exceed 60 MB). */
export function packFilesBinary(pack) {
  if (pack === SENT) return packFiles(pack); // the sentence pack has one layout only
  const out = [`${pack}.dat`, `${pack}.off`, `${pack}.meta`];
  for (const s of SPACES[pack]) out.push(`${pack}.${s}.txt`, `${pack}.${s}.ptr`, `${pack}.${s}.ids`);
  return out;
}
export const KANJI_FILE = 'kanji.json';
export const PITCH_FILE = 'pitch.json'; // pitch pack (SPEC 25): { source, url, license, a: { key: "accent values" } }
export const VERSION_FILE = 'version.json';

const td = new TextDecoder();

function u8(buf) {
  if (buf instanceof Uint8Array) return buf;
  return new Uint8Array(buf);
}
function u32(buf) {
  const b = u8(buf);
  if (b.byteOffset % 4 === 0) return new Uint32Array(b.buffer, b.byteOffset, b.byteLength >>> 2);
  return new Uint32Array(b.slice().buffer);
}

/**
 * One key space: sorted unique keys in ONE string separated by \n, plus typed arrays.
 * keys.get(i) -> string, keys.length; idsOf(i) -> Uint32Array view.
 */
export class KeySpace {
  constructor(str, ptr, ids) {
    this.str = str;
    // start offset of every key; off[K] = str.length + 1 (virtual)
    let count = str.length ? 1 : 0;
    for (let i = str.indexOf('\n'); i !== -1; i = str.indexOf('\n', i + 1)) count++;
    const off = new Uint32Array(count + 1);
    if (count) {
      let k = 0;
      off[k++] = 0;
      for (let i = str.indexOf('\n'); i !== -1; i = str.indexOf('\n', i + 1)) off[k++] = i + 1;
    }
    off[count] = str.length + 1;
    this.off = off;
    this.count = count;
    this.ptr = ptr instanceof Uint32Array ? ptr : Uint32Array.from(ptr);
    this.ids = ids instanceof Uint32Array ? ids : Uint32Array.from(ids);
    if (this.ptr.length !== this.count + 1) throw new Error(`key space: ptr length ${this.ptr.length} != keys ${this.count} + 1`);
    const self = this;
    this.keys = { get length() { return self.count; }, get: (i) => self.key(i) };
    this._fold = null;
    this._mask = null;
  }
  key(i) { return this.str.slice(this.off[i], this.off[i + 1] - 1); }
  keyStart(i) { return this.off[i]; }
  keyEnd(i) { return this.off[i + 1] - 1; }
  keyLen(i) { return this.off[i + 1] - 1 - this.off[i]; }
  idsOf(i) { return this.ids.subarray(this.ptr[i], this.ptr[i + 1]); }

  /** Compare key i with string s (code-unit order) without allocating. */
  cmp(i, s) {
    const a = this.off[i], b = this.off[i + 1] - 1, str = this.str;
    const n = Math.min(b - a, s.length);
    for (let j = 0; j < n; j++) {
      const d = str.charCodeAt(a + j) - s.charCodeAt(j);
      if (d) return d;
    }
    return (b - a) - s.length;
  }
  /** First index with key >= s. */
  lowerBound(s) {
    let lo = 0, hi = this.count;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.cmp(mid, s) < 0) lo = mid + 1; else hi = mid;
    }
    return lo;
  }
  /** Index of exact key or -1. */
  find(s) {
    const i = this.lowerBound(s);
    return i < this.count && this.cmp(i, s) === 0 ? i : -1;
  }
  /** [lo, hi) range of keys starting with prefix p. */
  prefixRange(p) {
    const lo = this.lowerBound(p);
    // upper bound: first key that does not start with p
    let a = lo, b = this.count;
    while (a < b) {
      const mid = (a + b) >>> 1;
      if (this.startsWith(mid, p)) a = mid + 1; else b = mid;
    }
    return [lo, a];
  }
  startsWith(i, p) {
    const a = this.off[i], len = this.off[i + 1] - 1 - a;
    if (len < p.length) return false;
    for (let j = 0; j < p.length; j++) if (this.str.charCodeAt(a + j) !== p.charCodeAt(j)) return false;
    return true;
  }
  /** Key index containing string position pos. */
  indexAt(pos) {
    let lo = 0, hi = this.count - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (this.off[mid] <= pos) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  /** Fold index (SPEC 4.2): hash buckets in CSR form, built lazily. Returns key indexes whose fold equals fold(s). */
  foldLookup(f) {
    if (!this._fold) this._buildFold();
    const { mask, bptr, bidx } = this._fold;
    const h = hash32(f) & mask;
    const out = [];
    for (let p = bptr[h]; p < bptr[h + 1]; p++) {
      const i = bidx[p];
      if (fold(this.key(i)) === f) out.push(i);
    }
    return out;
  }
  _buildFold() { for (const _ of this.foldSteps()) { /* run to the end */ } }
  /**
   * SPEC 34.14: the fold index built in slices of `slice` keys; yields between slices (warmAsync lets searches run
   * there). A lookup in the meantime builds the index at once; the steps then stop without replacing it.
   */
  *foldSteps(slice = Infinity) {
    if (this._fold) return;
    const K = this.count;
    let size = 1;
    while (size < K) size <<= 1;
    const mask = size - 1;
    const hashes = new Uint32Array(K);
    const bptr = new Uint32Array(size + 1);
    for (let i = 0; i < K; i++) {
      const h = hash32(fold(this.key(i))) & mask;
      hashes[i] = h;
      bptr[h + 1]++;
      if ((i + 1) % slice === 0) { yield; if (this._fold) return; }
    }
    for (let h = 0; h < size; h++) bptr[h + 1] += bptr[h];
    const fill = bptr.slice(0, size);
    const bidx = new Uint32Array(K);
    for (let i = 0; i < K; i++) bidx[fill[hashes[i]]++] = i;
    if (!this._fold) this._fold = { mask, bptr, bidx };
  }

  /** 26-bit letter masks per key (for tier-3 pruning), built lazily. */
  masks() {
    if (!this._mask) for (const _ of this.maskSteps()) { /* run to the end */ }
    return this._mask;
  }
  /** SPEC 34.14: the letter masks in slices (see foldSteps). */
  *maskSteps(slice = Infinity) {
    if (this._mask) return;
    const m = new Uint32Array(this.count);
    for (let i = 0; i < this.count; i++) {
      m[i] = letterMask(this.str, this.off[i], this.off[i + 1] - 1);
      if ((i + 1) % slice === 0) { yield; if (this._mask) return; }
    }
    if (!this._mask) this._mask = m;
  }
}

class Pack {
  constructor(name) {
    this.name = name;
    this.dat = null; this.off = null; this.meta = null; this.spaces = {};
    this.n = 0;
    this.cache = new Map();
    this.common = null; // lazily filled: 0 unknown, 1 not common, 2 common
    this.base = Infinity; // first id of the added records (SPEC 32.4); Infinity = none
    this.extra = [];
    this.patch = null; // SPEC 35.4: Map(id -> senses the app code appends to a data record)
  }
  record(id) {
    if (id >= this.base) return this.extra[id - this.base]; // SPEC 32.4: records added by the app code
    let rec = this.cache.get(id);
    if (rec) return rec;
    rec = JSON.parse(td.decode(this.dat.subarray(this.off[id], this.off[id + 1])));
    if (this.patch && this.patch.has(id)) rec.s = [...(rec.s || []), ...this.patch.get(id)]; // SPEC 35.4
    if (this.cache.size > 4000) this.cache.clear();
    this.cache.set(id, rec);
    return rec;
  }
}

/** SPEC 34.14: keys per warm-up slice (about 10 to 30 ms on a phone). */
export const WARM_SLICE = 20000;

const STOP = new Set('a an the of to in on at for and or by with as is be it that from'.split(' '));
/** English keys of one gloss (SPEC 3, space e; same rule as build/lib/packwriter.mjs englishKeys). */
function englishKeys(text) {
  return String(text).toLowerCase().split(/[^\p{L}]+/u).filter((w) => w.length >= 2 && !STOP.has(w));
}

/**
 * SPEC 32.4: append records to a loaded pack (words) and put their keys into its key spaces, before the lazy
 * indexes are built. A record whose written form + reading pair already exists in the pack is skipped.
 * New ids are p.n, p.n + 1, ...; their rank (ff and fn) is `rank`.
 */
export function mergeRecords(p, records, rank) {
  const ks = p.spaces.k;
  /** The first pack record with one of rec's forms and one of its readings, or -1. */
  const match = (rec) => {
    for (const f of [...(rec.k || []), ...(rec.r || [])]) {
      const i = ks ? ks.find(f.normalize('NFKC')) : -1;
      if (i < 0) continue;
      for (const id of ks.idsOf(i)) if ((p.record(id).r || []).some((x) => (rec.r || []).includes(x))) return id;
    }
    return -1;
  };
  const keys = { r: new Map(), k: new Map(), e: new Map() };
  const put = (m, key, val) => { if (!key) return; let a = m.get(key); if (!a) m.set(key, (a = [])); if (!a.includes(val)) a.push(val); };
  const add = [];
  for (const rec of records) {
    const id = match(rec);
    if (id < 0) { add.push(rec); continue; }
    // SPEC 35.11: the data has the word: every item (`append` or not) adds its senses (src "nj") to that record. A sense
    // is left out only when its text is the same as a sense the record has (normDef), never for one shared gloss.
    const old = p.record(id);
    const text = (x) => normDef((x.g || []).join('; '));
    const have = new Set((old.s || []).map(text));
    const senses = (rec.s || []).filter((x) => !have.has(text(x))).map((x) => ({ ...x, src: 'nj' }));
    if (!senses.length) continue;
    const n0 = (old.s || []).length;
    if (!p.patch) p.patch = new Map();
    p.patch.set(id, [...(p.patch.get(id) || []), ...senses]);
    p.cache.delete(id);
    senses.forEach((sense, j) => { for (const g of sense.g || []) for (const w of englishKeys(g)) put(keys.e, w, id * 16 + Math.min(n0 + j, 15)); });
  }
  if (!add.length) {
    for (const s of Object.keys(p.spaces)) if (keys[s] && keys[s].size) p.spaces[s] = mergeKeys(p.spaces[s], keys[s]);
    return 0;
  }
  const base = p.n;
  add.forEach((rec, x) => {
    const id = base + x;
    for (const f of rec.r || []) put(keys.r, kanaToRomaji(f), id);
    for (const f of [...(rec.k || []), ...(rec.r || [])]) put(keys.k, f.normalize('NFKC'), id);
    (rec.s || []).forEach((sense, si) => { for (const g of sense.g || []) for (const w of englishKeys(g)) put(keys.e, w, id * 16 + Math.min(si, 15)); });
  });
  for (const s of Object.keys(p.spaces)) if (keys[s] && keys[s].size) p.spaces[s] = mergeKeys(p.spaces[s], keys[s]);
  const meta = new Uint32Array((base + add.length) * 2);
  meta.set(p.meta);
  for (let x = 0; x < add.length; x++) { meta[(base + x) * 2] = rank; meta[(base + x) * 2 + 1] = rank; }
  p.meta = meta;
  p.base = base;
  p.extra = add;
  p.n = base + add.length;
  return add.length;
}

/** A new KeySpace = ks plus `adds` (Map key -> ids, ids larger than every id of ks). Keys stay sorted. */
function mergeKeys(ks, adds) {
  const list = Array.from(adds.keys()).sort(); // code-unit order, like the build
  const at = list.map((k) => ks.lowerBound(k));
  const isOld = list.map((k, x) => at[x] < ks.count && ks.cmp(at[x], k) === 0);
  const newKeys = isOld.filter((b) => !b).length;
  const extraIds = list.reduce((n, k) => n + adds.get(k).length, 0);
  const K = ks.count + newKeys;
  const ptr = new Uint32Array(K + 1);
  const ids = new Uint32Array(ks.ids.length + extraIds);
  const pieces = [];
  let oi = 0, ni = 0, ip = 0;
  const copyOld = (upto) => { // old keys [oi, upto)
    if (upto <= oi) return;
    pieces.push(ks.str.slice(ks.off[oi], ks.off[upto] - 1));
    for (; oi < upto; oi++) {
      const a = ks.ptr[oi], b = ks.ptr[oi + 1];
      ptr[ni++] = ip;
      ids.set(ks.ids.subarray(a, b), ip);
      ip += b - a;
    }
  };
  list.forEach((k, x) => {
    copyOld(at[x]);
    const add = adds.get(k);
    ptr[ni++] = ip;
    if (isOld[x]) { // the key exists: its old ids, then the new ones
      const a = ks.ptr[oi], b = ks.ptr[oi + 1];
      ids.set(ks.ids.subarray(a, b), ip);
      ip += b - a;
      pieces.push(k);
      oi++;
    } else pieces.push(k);
    for (const id of add) ids[ip++] = id;
  });
  copyOld(ks.count);
  ptr[ni] = ip;
  return new KeySpace(pieces.join('\n'), ptr, ids);
}

export class PackStore {
  /**
   * @param readFile (name, onBytes?) => Promise<ArrayBuffer|Uint8Array>
   * @param opts.additions false = do not merge the Nearest Jisho additions into the words pack (SPEC 32.4)
   */
  constructor(readFile, opts = {}) {
    this.readFile = readFile;
    this.additions = opts.additions !== false;
    this.packs = {};
    this.kanjiData = null;
    this.pitchData = null;
    this.vocab = null;
    this.version = null;
  }

  async loadVersion() {
    const buf = await this.readFile(VERSION_FILE);
    this.version = JSON.parse(td.decode(u8(buf)));
    return this.version;
  }

  /**
   * Load one pack. onProgress(fraction 0..1) is called while bytes arrive when the total is known
   * (from version.json packs[name].bytes).
   */
  async loadPack(name, onProgress) {
    if (name === VOCAB) return this.loadVocab();
    const total = this.version?.packs?.[name]?.bytes || 0;
    let got = 0;
    const onBytes = (n) => { got += n; if (onProgress && total) onProgress(Math.min(1, got / total)); };
    const p = new Pack(name);
    const dat = this.readFile(`${name}.dat`, onBytes);
    const off = this.readFile(`${name}.off`, onBytes);
    const meta = this.readFile(`${name}.meta`, onBytes);
    for (const pr of [dat, off, meta]) pr.catch(() => {}); // rejections are re-thrown at the awaits below
    let keysJson = null;
    try {
      keysJson = await this.readFile(`${name}.keys.json`, onBytes);
    } catch {
      keysJson = null;
    }
    if (keysJson) {
      const obj = JSON.parse(td.decode(u8(keysJson)));
      keysJson = null;
      for (const s of [...SPACES[name], ...(OPTIONAL_SPACES[name] || [])]) {
        if (obj[s]) p.spaces[s] = new KeySpace(obj[s].keys, obj[s].ptr, obj[s].ids);
        obj[s] = null;
      }
    } else {
      for (const s of SPACES[name]) {
        const [txt, ptr, ids] = await Promise.all([
          this.readFile(`${name}.${s}.txt`, onBytes),
          this.readFile(`${name}.${s}.ptr`, onBytes),
          this.readFile(`${name}.${s}.ids`, onBytes),
        ]);
        p.spaces[s] = new KeySpace(td.decode(u8(txt)), u32(ptr), u32(ids));
      }
    }
    p.dat = u8(await dat);
    p.off = u32(await off);
    p.meta = u32(await meta);
    p.n = p.off.length - 1;
    if (name === 'words' && this.additions) mergeRecords(p, ADDITIONS, ADDITION_RANK);
    p.common = new Uint8Array(p.n);
    this.packs[name] = p;
    if (onProgress) onProgress(1);
    return p;
  }

  /** Build the lazy indexes of a pack (fold index, letter masks) ahead of the first query. */
  warm(pack) {
    const p = this.packs[pack];
    if (!p) return;
    const r = p.spaces.r;
    if (r) { r.foldLookup(''); r.masks(); }
    if (p.spaces.e) p.spaces.e.masks();
  }

  /**
   * SPEC 34.14: the same work as warm(), in slices of `slice` keys with `await pause()` between them, so that a
   * search message waiting in the worker runs between two slices instead of after the whole pack.
   */
  async warmAsync(pack, pause, slice = WARM_SLICE) {
    const p = this.packs[pack];
    if (!p) return;
    const steps = [];
    if (p.spaces.r) steps.push(p.spaces.r.foldSteps(slice), p.spaces.r.maskSteps(slice));
    if (p.spaces.e) steps.push(p.spaces.e.maskSteps(slice));
    for (const gen of steps) for (const _ of gen) await pause();
  }

  has(pack) { return pack === SENT ? !!this.sent : pack === VOCAB ? !!this.vocab : !!this.packs[pack]; }
  size(pack) { return pack === SENT ? (this.sent ? this.sent.n : 0) : this.packs[pack]?.n || 0; }
  /** A record; null for a kanji row of "Words in this text" (pack "kanji", SPEC 32.2: its data travels in the hit). */
  getRecord(pack, id) { return pack === 'kanji' || pack === VOCAB ? null : this.packs[pack].record(id); }
  meta(pack, id) { const m = this.packs[pack].meta; return { ff: m[id * 2], fn: m[id * 2 + 1] }; }
  /** rank per SPEC 4.6: ff for "fiction", fn for "news". */
  rank(pack, id, ranking) { return this.packs[pack].meta[id * 2 + (ranking === 'news' ? 1 : 0)]; }
  keySpace(pack, space) { return this.packs[pack]?.spaces[space] || null; }
  /** Common flag of a record, cached. */
  isCommon(pack, id) {
    const p = this.packs[pack];
    let c = p.common[id];
    if (!c) { c = p.record(id).c ? 2 : 1; p.common[id] = c; }
    return c === 2;
  }

  /**
   * Load the sentence pack (SPEC 13.3): sent.dat + sent.off (records ["Japanese", "English", tatoebaId]) and
   * sent.keys.json { h: { keys, ptr, ids, forms }, formList }.
   */
  async loadSent(onProgress) {
    const total = this.version?.packs?.[SENT]?.bytes || 0;
    let got = 0;
    const onBytes = (n) => { got += n; if (onProgress && total) onProgress(Math.min(1, got / total)); };
    const [dat, off, keys] = await Promise.all([
      this.readFile(`${SENT}.dat`, onBytes), this.readFile(`${SENT}.off`, onBytes), this.readFile(`${SENT}.keys.json`, onBytes),
    ]);
    const obj = JSON.parse(td.decode(u8(keys)));
    const h = obj.h;
    const space = new KeySpace(h.keys, h.ptr, h.ids);
    const forms = h.forms instanceof Uint32Array ? h.forms : Uint32Array.from(h.forms || []);
    if (forms.length !== space.ids.length) throw new Error(`sent: forms length ${forms.length} != ids ${space.ids.length}`);
    const offs = u32(off);
    this.sent = { dat: u8(dat), off: offs, n: offs.length - 1, space, forms, formList: obj.formList || [], cache: new Map() };
    if (onProgress) onProgress(1);
    return this.sent;
  }

  /** Sentences stored under one key: [{ id, form }] in pack order (empty when the key does not exist). */
  sentencesOf(key) {
    const S = this.sent;
    if (!S) return [];
    const i = S.space.find(key);
    if (i < 0) return [];
    const out = [];
    for (let p = S.space.ptr[i]; p < S.space.ptr[i + 1]; p++) out.push({ id: S.space.ids[p], form: S.formList[S.forms[p]] || '' });
    return out;
  }

  /** One sentence record: ["Japanese text", "English text", tatoebaId]. */
  sentence(id) {
    const S = this.sent;
    let rec = S.cache.get(id);
    if (rec) return rec;
    rec = JSON.parse(td.decode(S.dat.subarray(S.off[id], S.off[id + 1])));
    if (S.cache.size > 2000) S.cache.clear();
    S.cache.set(id, rec);
    return rec;
  }

  /** SPEC 37: the words our dictionaries lack (vocab.js reads it). */
  async loadVocab() {
    const o = JSON.parse(td.decode(u8(await this.readFile(VOCAB_FILE))));
    const n = o.keys.length ? o.keys.split('\n').length : 0;
    const vals = o.vals.split('\n');
    if (vals.length !== n) throw new Error(`vocab: ${vals.length} values for ${n} keys`);
    this.vocab = { space: new KeySpace(o.keys, new Uint32Array(n + 1), new Uint32Array(0)), vals, n };
    return this.vocab;
  }

  async loadKanji() {
    const buf = await this.readFile(KANJI_FILE);
    this.kanjiData = JSON.parse(td.decode(u8(buf)));
    return this.kanjiData;
  }
  kanji(literal) { return this.kanjiData ? this.kanjiData[literal] || null : null; }

  /**
   * SPEC 35.4: Japanese Wiktionary definitions of a words record: { s: [senses], u: page link } or null. Looked up by
   * (written form, reading) pairs of the record (a record without written form: its readings), never by a reading alone
   * of a word that has kanji (かき of Japanese Wiktionary is not 柿, 牡蠣 ...). Every sense (SPEC 35.7).
   */
  jaDefs(rec) { return this.defsOf(rec, 'j'); }
  /** SPEC 35.7: English Wiktionary definitions of a words record, same shape. */
  enDefs(rec) { return this.defsOf(rec, 'd'); }
  defsOf(rec, space) {
    const ks = this.keySpace('wikt', space);
    if (!ks || !rec || !rec.r) return null;
    const forms = rec.k && rec.k.length ? rec.k : rec.r;
    const seen = new Set(), glosses = new Set((rec.s || []).flatMap((x) => [(x.g || []).join('; '), ...(x.g || [])]).map(normDef)), s = [];
    let u = '';
    for (const f of forms) {
      for (const r of rec.r) {
        const i = ks.find(f.normalize('NFKC') + '\t' + toHiragana(r.normalize('NFKC')));
        if (i < 0) continue;
        for (const id of ks.idsOf(i)) {
          if (seen.has(id)) continue;
          seen.add(id);
          const w = this.getRecord('wikt', id);
          if (!u && w.u) u = w.u;
          for (const x of w.s || []) {
            const g = normDef((x.g || []).join('; ')); // dropped only when this very text is already shown on the record
            if (!g || glosses.has(g)) continue;
            glosses.add(g);
            s.push(x);
          }
        }
      }
    }
    return s.length ? { s, u } : null;
  }

  /** Pitch pack (SPEC 25), loaded when the first entry page opens. */
  async loadPitch() {
    const buf = await this.readFile(PITCH_FILE);
    this.pitchData = JSON.parse(td.decode(u8(buf))).a || {};
    return this.pitchData;
  }
  /** Accent value string ("2", "0,3") of a pitch key (search/pitch.js pitchKey), '' when there is none. */
  pitch(key) { return this.pitchData && key ? this.pitchData[key] || '' : ''; }
}
