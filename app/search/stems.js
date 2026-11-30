// SPEC 35.8 / 35.9: bare verb stems (masu stems) typed on their own or twice. Pure module: worker and node.
import { toHiragana, isKana } from './romaji.js';
import { masuBases, masuOf, posBits, T } from './deinflect.js';
import { ATTESTED_DOUBLINGS } from './additions.js';

const allKana = (s) => Array.from(s).every((c) => isKana(c.codePointAt(0)));
const idsOf = (store, pack, form) => {
  const ks = store.has(pack) ? store.keySpace(pack, 'k') : null;
  const i = ks ? ks.find(form.normalize('NFKC')) : -1;
  return i < 0 ? [] : Array.from(ks.idsOf(i));
};
const hasPos = (rec, bits) => (rec.s || []).some((s) => (s.p || []).some((p) => posBits(p) & bits));

/**
 * SPEC 35.8: is a doubled form known? cand = a repeated-form candidate (redupCandidates) that fits record rec. Yes when the
 * typed text, or the doubled stem (the doubled word) of one of the record's spellings, is in the checked list
 * (additions.js), or when that doubled spelling WITH kanji is a dictionary key. A kana key proves nothing: きりきり is a
 * word, but not 切り twice.
 */
export function doublingAttested(store, rec, typed, cand) {
  if (ATTESTED_DOUBLINGS.has(typed) || ATTESTED_DOUBLINGS.has(toHiragana(typed))) return true;
  for (const f of [...(rec.k || []), ...(rec.r || [])]) {
    const x = cand.any ? f : masuOf(f, cand.type);
    if (!x) continue;
    const xx = x + x;
    if (ATTESTED_DOUBLINGS.has(xx)) return true;
    if (!allKana(xx) && ['words', 'wikt'].some((p) => idsOf(store, p, xx).length)) return true;
  }
  return false;
}

export const STEM_NOUN = 'stem used as a noun';
export const stemNounNote = (head) => `stem of ${head}, used as a noun`;
export const STEM_NOUN_MIN = 2;
const VERB = T.V1 | T.V5 | T.VS;

/**
 * SPEC 35.9: the verbs whose bare masu stem is `typed` (ふかし, 吹かし -> 吹かす ...), best rank first: [{ id, base }].
 * The stem has 2 or more kana (its reading, for a kanji spelling). `own` = the records the typed text is an entry of: a
 * verb whose stem noun is one of them (飲み for 飲む), and the other verbs of the same base, are left out. Nouns that take する (JMdict vs) are no verbs here.
 */
export function stemNouns(store, typed, own, ranking = 'fiction') {
  const kana = allKana(typed);
  const w = kana ? toHiragana(typed) : typed;
  const out = new Map();
  const ownForms = new Set(own.flatMap((r) => [...(r.k || []), ...(r.h || [])]));
  const ownKana = new Set(own.filter((r) => !(r.k && r.k.length)).flatMap((r) => (r.r || []).map(toHiragana)));
  for (const b of masuBases(w)) {
    if (!(b.type & VERB)) continue;
    const verbs = idsOf(store, 'words', b.form).map((id) => [id, store.getRecord('words', id)]).filter(([, rec]) => hasPos(rec, b.type));
    const stemsOf = (rec) => (rec.k || []).map((k) => masuOf(k, b.type)).filter(Boolean);
    // the stem noun of one of the verbs of this base is shown (放し for はなす): its other spellings (離す) add nothing
    if (verbs.some(([, rec]) => stemsOf(rec).some((x) => ownForms.has(x)))) continue;
    for (const [id, rec] of verbs) {
      if (out.has(id)) continue;
      const readings = kana ? [w] : (rec.r || []).map((r) => masuOf(toHiragana(r), b.type)).filter(Boolean);
      if (!readings.some((r) => Array.from(r).length >= STEM_NOUN_MIN)) continue;
      if (!stemsOf(rec).length && ownKana.has(w)) continue;
      out.set(id, b.form);
    }
  }
  return Array.from(out, ([id, base]) => ({ id, base })).sort((x, y) => store.rank('words', x.id, ranking) - store.rank('words', y.id, ranking) || x.id - y.id);
}

/** Records the text is an entry of: its written form, or (kana) its hiragana form. */
export function ownRecords(store, text) {
  const ids = new Set(idsOf(store, 'words', text));
  if (allKana(text)) for (const id of idsOf(store, 'words', toHiragana(text))) ids.add(id);
  return Array.from(ids, (id) => store.getRecord('words', id));
}
