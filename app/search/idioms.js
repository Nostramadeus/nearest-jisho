// SPEC 35.6: idioms typed without their particle を or が (ゴマすって = 胡麻を擂る, 風邪ひいた = 風邪を引く).
// Pure module: runs in the worker and in node.
import { toHiragana, isKana } from './romaji.js';
import { posBits, leftOutLabel, isDerivedLabel, T } from './deinflect.js';

/** The only particles that may be left out (ruling: never に, で, と, の, は). */
export const LEFT_OUT_PARTICLES = ['を', 'が'];
/** A kana noun part needs at least this many kana (き + つく is never 気がつく). */
export const LEFT_OUT_MIN_KANA = 2;
const PRED_BITS = T.V1 | T.V5 | T.VK | T.VS | T.VZ | T.V5KS | T.V5ARU | T.V1S | T.ADJ;

const allKana = (s) => Array.from(s).every((ch) => isKana(ch.codePointAt(0)));
const posFits = (rec, type) => (rec.s || []).some((s) => (s.p || []).some((p) => posBits(p) & type));

/** form = noun + を / が + predicate, with exactly one を or が in the form: [noun, particle, predicate] or null. */
export function splitIdiom(form) {
  const ch = Array.from(String(form));
  const at = [];
  ch.forEach((c, i) => { if (LEFT_OUT_PARTICLES.includes(c)) at.push(i); });
  if (at.length !== 1 || at[0] === 0 || at[0] === ch.length - 1) return null;
  return [ch.slice(0, at[0]).join(''), ch[at[0]], ch.slice(at[0] + 1).join('')];
}

const cache = new WeakMap(); // words key space k -> Map(key without particle, in hiragana -> [{ id, particle, base }])

/**
 * Index of the idioms (lazily, once per words pack): every words record with a verb or i-adjective sense and a written
 * form or reading noun + を / が + predicate. Keys: noun + predicate for every written / kana spelling of each part
 * (胡麻擂る, 胡麻する, ごま擂る, ごまする), in hiragana. A kana noun part of 1 kana is no key.
 */
export function idiomIndex(store) {
  const ks = store.keySpace('words', 'k');
  if (!ks) return null;
  if (!cache.has(ks)) for (const _ of idiomSteps(store)) { /* run to the end */ }
  return cache.get(ks);
}
/** SPEC 35.10: the index in slices of `slice` records, so that the worker's warm-up leaves room for searches. */
export function* idiomSteps(store, slice = Infinity) {
  const ks = store.keySpace('words', 'k');
  if (!ks || cache.has(ks)) return;
  const ix = new Map();
  let done = 0;
  const ids = new Set();
  // only keys with a kanji right before or after the particle (胡麻を擂る, 気がつく): a kana word with が / を inside
  // (ありがとう, ながい) is no idiom, and the record of an idiom is found through its written form
  const str = ks.str;
  const kanjiAt = (i) => i >= 0 && i < str.length && str[i] !== '\n' && !isKana(str.codePointAt(i));
  for (const p of LEFT_OUT_PARTICLES) {
    for (let pos = str.indexOf(p); pos !== -1; pos = str.indexOf(p, pos + 1)) {
      if (!kanjiAt(pos - 1) && !kanjiAt(pos + 1)) continue;
      for (const id of ks.idsOf(ks.indexAt(pos))) ids.add(id);
    }
  }
  for (const id of ids) {
    if (++done % slice === 0) { yield; if (cache.has(ks)) return; }
    const rec = store.getRecord('words', id);
    if (!posFits(rec, PRED_BITS)) continue;
    const forms = [...(rec.k || []), ...(rec.h || []), ...(rec.r || [])];
    for (const p of LEFT_OUT_PARTICLES) {
      const nouns = new Set(), preds = new Set();
      let base = null;
      for (const f of forms) {
        const sp = splitIdiom(f);
        if (!sp || sp[1] !== p) continue;
        nouns.add(sp[0]); preds.add(sp[2]);
        if (!base && (rec.k || []).includes(f)) base = f;
      }
      if (!nouns.size) continue;
      base = base || (rec.k || []).find((f) => f.includes(p)) || (rec.k || [])[0] || (rec.r || [])[0];
      for (const n of nouns) {
        if (allKana(n) && Array.from(n).length < LEFT_OUT_MIN_KANA) continue;
        for (const v of preds) {
          const key = toHiragana(n + v);
          let list = ix.get(key);
          if (!list) ix.set(key, (list = []));
          if (!list.some((x) => x.id === id)) list.push({ id, particle: p, base });
        }
      }
    }
  }
  cache.set(ks, ix);
}

/**
 * Candidates of text piece s (as typed, or deinflected: deinflectAll of segment.js is passed in to avoid an import
 * cycle): [{ pack: 'words', id, rule: 6, via, base }]. via = "を left out" (+ the inflection rules).
 */
export function idiomCands(store, s, deinflectAll) {
  const ix = idiomIndex(store);
  if (!ix || !ix.size) return [];
  const out = [], seen = new Set();
  const forms = [{ form: s, type: 0, via: [] }, ...deinflectAll(s).filter((c) => !c.any && !c.via.some(isDerivedLabel))];
  for (const c of forms) {
    const list = ix.get(toHiragana(c.form));
    if (!list) continue;
    for (const x of list) {
      if (seen.has(x.id)) continue;
      const rec = store.getRecord('words', x.id);
      if (c.via.length && !posFits(rec, c.type)) continue;
      seen.add(x.id);
      out.push({ pack: 'words', id: x.id, rule: 6, via: [leftOutLabel(x.particle), ...c.via].join(' + '), base: x.base });
    }
  }
  return out;
}
