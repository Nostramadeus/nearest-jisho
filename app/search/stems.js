// SPEC 35.8 / 35.9: bare verb stems (masu stems) typed on their own or twice. Pure module: worker and node.
import { toHiragana, isKana } from './romaji.js';
import { masuBases, masuOf, posBits, T, deinflect } from './deinflect.js';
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
const DERIVED_BASE = VERB | T.VK | T.VSN; // 44.3: noun + する (勉強され = 勉強する)
const KANJI_RE = /[一-鿿㐀-䶿々〆]/;
const DERIVED_VIA = new Set(['passive', 'potential', 'potential or passive', 'causative', 'causative-passive']);
export const KANA_DERIVED_MIN = 4; // SPEC 44.4: a kana stem needs 4+ kana (なぐられ yes; かれ, かかれ, よばれ no)

/**
 * SPEC 35.9: the verbs whose bare masu stem is `typed` (ふかし, 吹かし -> 吹かす ...), best rank first: [{ id, base }].
 * The stem has 2 or more kana (its reading, for a kanji spelling). `own` = the records the typed text is an entry of: a
 * verb whose stem noun is one of them (飲み for 飲む), and the other verbs of the same base, are left out. Nouns that take する (JMdict vs) are no verbs here.
 */
export function stemNouns(store, typed, own, ranking = 'fiction', wholeQuery = false) {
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
  // SPEC 44: no verb has this stem, but it is the stem of a passive / potential / causative form (踏みにじられ = stem of
  // 踏みにじられる, passive of 踏みにじる; 殴られ, 書かれ, 食べさせ). Kanji first only (a kana stem like かれ is too loose).
  // The base stays the derived form, so the note reads "stem of 踏みにじられる".
  // 44.2: not when the typed text is itself a dictionary word (生まれ, 知らせ, 組み合わせ: the noun / its own verb wins); one
  // step only (被せられ is not "potential + passive of 被す"); kuru counts (来られ = 来る くる); no を / が expression (錠をかける).
  // 44.4: a kana stem (うちすえられ, uchisuerare) counts only as the WHOLE query and with 4+ kana; the text splitter never uses it.
  const kanaOk = kana && wholeQuery && Array.from(w).length >= KANA_DERIVED_MIN;
  if (!out.size && (kanaOk || (!kana && KANJI_RE.test(w[0]))) && !idsOf(store, 'words', w).length) {
    const derived = w + 'る';
    for (const c of deinflect(derived, 1)) {
      if (!(c.type & DERIVED_BASE) || c.via.length !== 1 || !DERIVED_VIA.has(c.via[0]) || Array.from(c.form).length < 2 || /[をが]/.test(c.form)) continue;
      for (const id of idsOf(store, 'words', c.form)) {
        if (!out.has(id) && hasPos(store.getRecord('words', id), c.type)) out.set(id, derived);
      }
    }
  }
  return Array.from(out, ([id, base]) => ({ id, base })).sort((x, y) => store.rank('words', x.id, ranking) - store.rank('words', y.id, ranking) || x.id - y.id);
}

/**
 * SPEC 44: base = a derived form stemNouns gave (踏みにじられる) for record rec (踏みにじる): the head to show in notes,
 * "踏みにじられる (passive of 踏みにじる)". null when base is a spelling or reading of rec itself.
 */
export function derivedHead(base, rec) {
  const forms = [...(rec.k || []), ...(rec.r || [])];
  if (!base || forms.includes(base)) return null;
  for (const c of deinflect(base, 1)) {
    if (c.via.length === 1 && DERIVED_VIA.has(c.via[0]) && forms.includes(c.form) && hasPos(rec, c.type)) return `${base} (${c.via.join(' + ')} of ${c.form}${c.suru ? 'する' : ''})`;
  }
  return null;
}

/** Records the text is an entry of: its written form, or (kana) its hiragana form. */
export function ownRecords(store, text) {
  const ids = new Set(idsOf(store, 'words', text));
  if (allKana(text)) for (const id of idsOf(store, 'words', toHiragana(text))) ids.add(id);
  return Array.from(ids, (id) => store.getRecord('words', id));
}
