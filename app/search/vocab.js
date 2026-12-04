// Words our dictionaries lack (SPEC 37): the list of SudachiDict words without a definition. Pure: worker and node.
import { toHiragana, isKana } from './romaji.js';
import { deinflect, isDerivedLabel, ADJ_CUT, T } from './deinflect.js';

export const VOCAB = 'vocab';
export const VOCAB_FILE = 'vocab.json';

export const allKana = (s) => Array.from(s).every((ch) => isKana(ch.codePointAt(0)));
/** Search key of a word: NFKC; a kana-only word in hiragana (ブイブイ and ぶいぶい are one key). */
export function vocabKey(s) {
  const t = String(s).normalize('NFKC');
  return allKana(t) ? toHiragana(t) : t;
}

const BITS = { v1: T.V1, v5: T.V5, adj: T.ADJ };

/** Entries of one exact word: [{ form, reading, pos, norm }], [] when the list does not have it (or is not loaded). */
export function vocabExact(store, s) {
  const V = store.vocab;
  if (!V) return [];
  const key = vocabKey(s);
  const i = V.space.find(key);
  if (i < 0) return [];
  return V.vals[i].split(';').map((x) => {
    const [form, reading, pos, norm] = x.split('|');
    return { form: form || key, reading: reading || (allKana(key) ? key : ''), pos, norm };
  });
}

/**
 * The word s, as written or as an inflected verb / adjective of the list: { form, reading, pos, norm, via? } or null.
 * sameScript: a noun counts only in the kana it is listed in (サンニオ is not さんにお).
 */
export function vocabFind(store, s, { sameScript = false } = {}) {
  if (!store.vocab) return null;
  const own = vocabExact(store, s).filter((x) => !sameScript || x.pos !== 'n' || x.form === s);
  if (own.length) {
    const e = own.find((x) => x.form === s) || own[0];
    return { ...e, form: vocabKey(e.form) === vocabKey(s) ? s : e.form };
  }
  const input = allKana(s) ? toHiragana(s) : s;
  for (const c of deinflect(input)) {
    // SPEC 41.1: no cut-short adjective of the list (はじっ is not はじい): the list has no meanings to check it against
    if (!c.via.length || c.any || c.suru || c.via.some(isDerivedLabel) || c.via.includes(ADJ_CUT) || Array.from(c.form).length < 3) continue;
    const e = vocabExact(store, c.form).find((x) => (BITS[x.pos] || 0) & c.type);
    if (e) return { ...e, via: c.via.join(' + ') };
  }
  return null;
}
