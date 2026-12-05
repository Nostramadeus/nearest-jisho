// Words in a pasted text (SPEC 17.2 / 17.3). Pure module: runs in the worker and in node.
// Lowest-total-weight split (SPEC 19.1): common words win over rare ones; it can still be wrong (stated in the note).
import { toHiragana, isKana } from './romaji.js';
import { ADJ_CUT, deinflect, posBits, isDerivedLabel, redupWordOk, voicedRedup, REDUP, T } from './deinflect.js';
import { idiomCands } from './idioms.js';
import { doublingAttested, stemNouns } from './stems.js';
import { pRank } from './cost.js';
import { mixedSpans } from './mixed.js';
import { vocabFind } from './vocab.js';

export const TEXT_MAX_CHARS = 500;
export const TEXT_MIN_CHARS = 3;
export const SEGMENT_MAX_LEN = 12;
/** First-sense parts of speech that let ONE kana character be a word (17.2). */
export const ONE_KANA_POS = new Set(['prt', 'aux', 'aux-v', 'cop', 'conj', 'int']);
/** Parts of speech shown as a compact row (17.4), for segments of at most 2 characters. */
export const FUNCTION_POS = new Set(['prt', 'aux', 'aux-v', 'cop', 'conj']);

const KANJI_RE = /[㐀-䶿一-鿿豈-﫿々\u{20000}-\u{3134f}]/u;
/** Part of a word: kana (incl. ー), kanji or 々. Anything else separates words. */
export function isWordChar(ch) {
  const c = ch.codePointAt(0);
  return isKana(c) || KANJI_RE.test(ch);
}
const allKana = (s) => Array.from(s).every((ch) => isKana(ch.codePointAt(0)));
const firstPos = (rec) => ((rec.s && rec.s[0] && rec.s[0].p) || []);

/** Records of `pack` whose written form (space k) is exactly `form`. */
function exact(store, pack, form) {
  const ks = store.keySpace(pack, 'k');
  if (!ks) return [];
  const i = ks.find(form);
  return i < 0 ? [] : Array.from(ks.idsOf(i));
}

const KATA_RE = /[ァ-ヺ]/;
const HIRA_RE = /[ぁ-ゖ]/;
/**
 * SPEC 34.7: the strings deinflection is tried on. Kana: its hiragana form, and as typed when it mixes katakana and
 * hiragana (バグってる -> バグる: the pack has the katakana key only). Kanji + katakana okurigana (喰ッタ): also with
 * the katakana turned into hiragana.
 */
export function deinflectInputs(s) {
  const kana = allKana(s);
  const out = [kana ? toHiragana(s) : s];
  if (KATA_RE.test(s) && (!kana || HIRA_RE.test(s))) {
    const v = kana ? s : toHiragana(s);
    if (!out.includes(v)) { if (kana) out.unshift(v); else out.push(v); } // as typed first: ググった -> ググる
  }
  return out;
}
/** Deinflected candidates of s, for every input of deinflectInputs, each (form, type) once. */
export function deinflectAll(s) {
  const out = [], seen = new Set();
  for (const w of deinflectInputs(s)) {
    for (const c of deinflect(w)) {
      const k = c.form + '|' + c.type;
      if (!seen.has(k)) { seen.add(k); out.push(c); }
    }
  }
  return out;
}
const VERB_BITS = T.V1 | T.V5 | T.VK | T.VS | T.VZ | T.V5KS | T.V5ARU | T.V1S;
/** SPEC 34.7: Wiktionary parts of speech (English or Japanese names) -> deinflection type bits. */
export function wiktPosBits(p) {
  const t = String(p);
  if (/verb|動詞/i.test(t)) return VERB_BITS;
  if (/形容動詞|adjectival noun/i.test(t)) return T.ADJNA;
  if (/^adj|形容詞/i.test(t)) return T.ADJ;
  return 0;
}
const posOk = (pack, rec, type) => (rec.s || []).some((sense) => (sense.p || []).some((p) => (pack === 'wikt' ? wiktPosBits(p) : posBits(p)) & type));
// SPEC 32.6 / 35: a stem suffix, a repeated form or a left-out particle (a derived match) never beats an own entry
const viaIsStem = (via) => String(via || '').split(' + ').some(isDerivedLabel);

/** Deinflected candidates of s in the pack: a record with that form whose part of speech fits the rule chain. */
function deinflectCands(store, pack, s, rule) {
  const out = [];
  const seen = new Set();
  const voiced = voicedRedup(toHiragana(s)); // SPEC 35.2: ときとき is 時々 typed without voicing, no repeated form
  const voicedWord = !!voiced && exact(store, 'words', voiced).length > 0;
  for (const cand of deinflectAll(s)) {
    if (voicedWord && cand.via.includes(REDUP)) continue;
    for (const id of exact(store, pack, cand.form)) {
      if (seen.has(id)) continue;
      // any: SPEC 35.2, X of a repeated XX that is a word of its own (ぴくりぴくり; adverbs, sound words ...)
      if (cand.any ? pack !== 'words' || !redupWordOk(store.getRecord(pack, id)) : !posOk(pack, store.getRecord(pack, id), cand.type)) continue;
      // SPEC 35.8: an unattested doubling (食べ食べ) is never a piece of a split
      if (cand.via.includes(REDUP) && !doublingAttested(store, store.getRecord(pack, id), s, cand)) continue;
      seen.add(id);
      const c = { pack, id, rule, via: cand.via.join(' + '), base: cand.form };
      if (cand.any) c.word = true;
      if (cand.suru) c.suru = true;
      out.push(c);
    }
  }
  return out;
}

/**
 * Rule 1-3 and 5 candidates for substring s: [{ pack, id, rule, via?, base?, ord? }] of the first rule that matches.
 * after = the characters of the run that follow s (rules 7 and 8 look at them; none = the end of the text).
 */
function rulesOneToThree(store, s, mixed, at, ranking = 'fiction', after = []) {
  // 1. written form in words, or for kana its hiragana form as a kana form
  const c1 = new Set(exact(store, 'words', s));
  if (allKana(s)) {
    const h = toHiragana(s);
    if (h !== s) for (const id of exact(store, 'words', h)) if ((store.getRecord('words', id).r || []).includes(h)) c1.add(id);
  }
  // 2. deinflection to a verified words record
  const c2 = deinflectCands(store, 'words', s, 2);
  if (c1.size) {
    const one = Array.from(c1, (id) => ({ pack: 'words', id, rule: 1 }));
    // SPEC 34.1: a deinflected word whose frequency band P is lower than that of every true match wins the segment
    // (しろ: する before 白; いた: いる before 板; 来た: 来る before the interjection 来た). The true matches stay as
    // "other entries". A stem suffix (SPEC 32.6) never wins this way: an own entry stays first.
    const P = (c) => pRank(store.rank(c.pack, c.id, ranking));
    const best1 = Math.min(...one.map(P));
    const win = c2.filter((c) => !viaIsStem(c.via) && P(c) < best1);
    if (!win.length) return one;
    // among the winners a common word first (the common-first rule of SPEC 21.1): くれ = 呉れる (common), not 抉る (くる)
    for (const c of win) c.ord = store.isCommon(c.pack, c.id) ? 0 : 0.5;
    for (const c of one) c.ord = 1;
    const rest = c2.filter((c) => !win.includes(c));
    for (const c of rest) c.ord = 2;
    return [...win, ...one, ...rest];
  }
  if (c2.length) return c2;
  // 7. a noun written without its last kana (SPEC 39.2: 古馴染 = 古馴染み), before Wiktionary (whose stub has no rank)
  const c7 = okuriDropped(store, s, after);
  if (c7.length) return c7;
  // 3. written form in the Wiktionary pack; then deinflected to a Wiktionary record (SPEC 34.7)
  const c3 = store.has('wikt') ? exact(store, 'wikt', s) : [];
  if (c3.length) return c3.map((id) => ({ pack: 'wikt', id, rule: 3 }));
  const c3d = store.has('wikt') ? deinflectCands(store, 'wikt', s, 3) : [];
  if (c3d.length) return c3d;
  // 6. an idiom typed without its を / が (SPEC 35.6: ゴマすって = 胡麻を擂る), as typed or deinflected
  const c6 = idiomCands(store, s, deinflectAll);
  if (c6.length) return c6;
  // 5. a word with part typed in kana (SPEC 30), found for the whole run by mixedSpans(). base = its written form
  const hits = mixed ? mixed.get(at) : null;
  if (hits) {
    const direct = hits.filter((m) => !m.via); // as typed before deinflected
    return (direct.length ? direct : hits).map((m) => ({ pack: 'words', id: m.id, rule: 5, via: m.via, base: m.key }));
  }
  // 8. a kana-only word written with kanji that read that way (SPEC 39.3: お痛 = おいた)
  return kanjiSpelling(store, s, after);
}

/** SPEC 39.2: label and note of a noun written without its last kana (古馴染 for 古馴染み). */
export const OKURI_DROPPED = 'last kana left out';
const OKURI_KANA = new Set(Array.from('みりきしちひいえけせてねめれべげじびぎ'));
/** SPEC 39.2: what may follow a noun written without its last kana: the end of the run or one of these particles. */
const OKURI_NEXT = new Set(Array.from('のをがにはともでへやか'));
/**
 * SPEC 39.2: s (2 or more kanji, no kana) + one kana of OKURI_KANA is the written form of a words record that is a noun:
 * that record (rule 7). Only reached when s has no entry and no deinflection of its own, and only when the run ends after
 * s or a particle of OKURI_NEXT follows (骨抜きに, 髭剃ったら, 取り引きが are no such nouns).
 */
function okuriDropped(store, s, after = []) {
  const ch = Array.from(s);
  if (ch.length < 2 || !ch.every((c) => !isKana(c.codePointAt(0)) && KANJI_RE.test(c))) return [];
  if (after.length && !OKURI_NEXT.has(after[0])) return [];
  const out = [];
  for (const k of OKURI_KANA) {
    for (const id of exact(store, 'words', s + k)) {
      if (firstPos(store.getRecord('words', id)).some((p) => NOUN_POS.has(p))) out.push({ pack: 'words', id, rule: 7, via: OKURI_DROPPED, base: s + k });
    }
  }
  return out;
}

/** SPEC 39.2 / 39.3 for a whole query (search): the records of rule 7, else of rule 8. */
export function spellingCands(store, s) {
  const c7 = okuriDropped(store, s);
  return c7.length ? c7 : kanjiSpelling(store, s);
}

/** SPEC 39.3: label of a kana-only word written with kanji that read that way (お痛 for おいた). */
export const KANJI_SPELLING = 'kanji spelling of a kana word';
const PREFIX_READINGS = { お: ['お'], ご: ['ご'], 御: ['お', 'ご', 'み'] };
export const KANJI_SPELLING_MAX_RANK = 100000;
/** KANJIDIC on and kun readings of one kanji in hiragana (kun: the part before the okurigana dot). */
function kanjiReadings(store, ch) {
  const d = store.kanji ? store.kanji(ch) : null;
  if (!d) return [];
  const out = new Set();
  for (const r of [...(d.on || []), ...(d.kun || [])]) {
    const x = toHiragana(String(r).split('.')[0].replace(/-/g, ''));
    if (x) out.add(x);
  }
  return Array.from(out);
}
/**
 * SPEC 39.3: s = お / ご / 御 + ONE kanji. Every way to read it with the KANJIDIC readings of the kanji of 2 or more kana; a
 * reading that is a noun record WITHOUT a written form (kana-only), of rank up to KANJI_SPELLING_MAX_RANK, gives it (rule 8).
 * Only reached when s matches nothing else. Not when the kanji starts a longer word of the text: a kanji follows (ご都合),
 * or the kanji + the kana after it is a word, a form of one or a verb stem (お食べ, お吸い, お過ごし).
 */
function kanjiSpelling(store, s, after = []) {
  const ch = Array.from(s);
  const pre = PREFIX_READINGS[ch[0]];
  if (ch.length !== 2 || !pre || isKana(ch[1].codePointAt(0)) || !KANJI_RE.test(ch[1])) return [];
  if (after.length && !isKana(after[0].codePointAt(0))) return [];
  for (let m = 1; m <= 3 && m <= after.length && isKana(after[m - 1].codePointAt(0)); m++) {
    const t = ch[1] + after.slice(0, m).join('');
    if (exact(store, 'words', t).length || deinflectCands(store, 'words', t, 2).length || stemNouns(store, t, []).length) return [];
  }
  const rest = ch.slice(1);
  let combos = pre;
  for (const c of rest) {
    const rd = kanjiReadings(store, c).filter((r) => charLen(r) >= 2); // お出 is never おい, お姑 never おこ
    if (!rd.length) return [];
    combos = combos.flatMap((a) => rd.map((r) => a + r));
    if (combos.length > 400) return [];
  }
  const out = [], seen = new Set();
  for (const r of combos) {
    for (const id of exact(store, 'words', r)) {
      if (seen.has(id)) continue;
      const rec = store.getRecord('words', id);
      if ((rec.k && rec.k.length) || !(rec.r || []).some((x) => toHiragana(x) === r)) continue;
      if (!firstPos(rec).some((p) => NOUN_POS.has(p))) continue; // a noun, not an interjection or a particle
      if (store.rank('words', id, 'fiction') > KANJI_SPELLING_MAX_RANK) continue;
      seen.add(id);
      out.push({ pack: 'words', id, rule: 8, via: KANJI_SPELLING, base: r });
    }
  }
  return out;
}

/**
 * SPEC 39.1: verb stem + particle + a form of する (悪びれもせず, 振り向きもしない, 読みさえすれば). The particle that
 * follows position `at` when a form of する comes right after it, else null.
 */
export const STEM_PARTICLE = 'stem before a particle and する';
const STEM_PARTICLES = ['さえ', 'すら', 'こそ', 'でも', 'も', 'は'];
const SURU_START_RE = /^(し|せ|さ[れせ]|す[るれ])/;
function stemParticleAt(chars, at, to) {
  for (const p of STEM_PARTICLES) {
    const n = p.length;
    if (at + n >= to || chars.slice(at, at + n).join('') !== p) continue;
    if (SURU_START_RE.test(chars.slice(at + n, Math.min(to, at + n + 2)).join(''))) return p;
  }
  return null;
}

/** One-kana rule (17.2): keep only records whose first sense is a function word; none -> no match. */
function oneKanaFilter(store, s, cands) {
  if (Array.from(s).length !== 1 || !allKana(s)) return cands;
  return cands.filter((c) => firstPos(store.getRecord(c.pack, c.id)).some((p) => ONE_KANA_POS.has(p)));
}

/**
 * SPEC 39.4: a katakana word with a kanji spelling marked uk (米 for メートル, 頁 for ページ): its rank belongs to the
 * katakana, so a match through that kanji comes after the other records of the same text (米 = こめ, not メートル).
 */
const KATA_ONLY_RE = /^[ァ-ヺー]+$/;
function atejiMatch(store, c, s) {
  if (!s || c.pack !== 'words' || c.via || !hasKanji(s)) return false;
  const rec = store.getRecord(c.pack, c.id);
  return KATA_ONLY_RE.test((rec.r || [])[0] || '') && ((rec.s && rec.s[0] && rec.s[0].m) || []).includes('uk');
}
/** SPEC 39.4: only when another true match of the same text is a common word (煙草 has no such other record). */
const atejiOrder = (store, cands, s) => cands.some((c) => c.pack === 'words' && !c.via && store.isCommon(c.pack, c.id) && !atejiMatch(store, c, s));
/** 17.3: true written-form match before a deinflected one, then rank, then record id. s = the text (SPEC 39.4). */
function choose(store, cands, ranking, s = '') {
  const ateji = !!s && atejiOrder(store, cands, s);
  // SPEC 34.1: ord (set by rulesOneToThree when a deinflected word outranks the true matches) comes first
  const key = (c) => [c.ord || 0, c.via ? (viaIsStem(c.via) ? 2 : 1) : 0, // SPEC 32.6 / 35: an own entry (寒がる) before base + stem suffix (寒い)
    c.suru ? 1 : 0, // SPEC 35.5: a verb before a noun + する of the same text (ふかしすぎ = 吹かす, not 負荷する)
    ateji && atejiMatch(store, c, s) ? 1 : 0, // SPEC 39.4
    store.rank(c.pack, c.id, ranking), c.pack === 'words' ? 0 : c.pack === 'wikt' ? 1 : 2, c.id];
  return cands.slice().sort((a, b) => {
    const x = key(a), y = key(b);
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i];
    return 0;
  });
}

export const UNKNOWN_WEIGHT = 40;
/**
 * SPEC 34.20: extra weight of a kana-only piece that matches a words record with a written (kanji) form through a
 * reading that is not the record's first reading, whether or not it is tagged uk (third ruling) (にい for 新 = さら /
 * あら / にい: the record's frequency belongs to its written form, not to this kana spelling).
 */
export const KANA_READING_EXTRA = 8;
function laterKanaReading(store, c, s) {
  if (c.pack !== 'words' || !allKana(s)) return false;
  const rec = store.getRecord(c.pack, c.id);
  if (!rec.k || !rec.k.length || !rec.r || !rec.r.length) return false;
  return toHiragana(rec.r[0]) !== toHiragana(s);
}
// SPEC 19.1: + 4 deinflection only, + 6 wikt only, + 8 names only; SPEC 30: + 8 part typed in kana; SPEC 35.6: + 4 particle left out
// SPEC 39.2: + 4 last kana left out (rule 7); SPEC 39.3: + 2 kanji spelling of a kana-only word (rule 8)
// SPEC 42.4: + 4 continuative (masu stem) of a verb (rule 9), as a deinflection
const EXTRA = { 1: 0, 2: 4, 3: 6, 4: 8, 5: 8, 6: 4, 7: 4, 8: 2, 9: 4 };

/**
 * Candidate records of one edge: the first matching rule 1, 2, 3, 5 (one-kana rule applied), else 4 (names, L >= 2).
 * refuse5(cands): the rule-5 candidates to drop (SPEC 32.7); when none is left, rule 4 is tried.
 */
/**
 * SPEC 39.9: a piece that holds both hiragana and katakana is mostly a particle glued to a katakana word (のレ out of
 * のレベル, はイ out of はイタリア, にブラシ, シロと, アの out of ドアの). It is taken
 * (a) as its own entry spelled exactly so (おバカ; not through its hiragana form: シロと is not 素人);
 * (b) by another rule (バグってる, 臭いものにフタ) only when it does not start inside a katakana run, and, when hiragana runs into
 *     katakana in it, when it cuts no katakana run at its end and has 2 or more characters before its first katakana.
 */
const HIRA_KATA_RE = /[ぁ-ゖ][ァ-ヺ]/;
const KATA_CH_RE = /^[ァ-ヺー]$/;
const mixedKana = (s) => HIRA_RE.test(s) && KATA_RE.test(s);
function mixedKanaOk(store, s, before, after, c) {
  if (c.rule === 1) return c.pack === 'words' && ['k', 'r'].some((f) => (store.getRecord(c.pack, c.id)[f] || []).includes(s));
  const ch = Array.from(s);
  if (KATA_CH_RE.test(before || '') && KATA_CH_RE.test(ch[0])) return false;
  if (!HIRA_KATA_RE.test(s)) return true;
  return !KATA_CH_RE.test(after[0] || '') && ch.findIndex((x) => KATA_CH_RE.test(x)) >= 2;
}
function edgeCands(store, s, L, mixed, at, refuse5, ranking, after = [], before = '') {
  const hk = mixedKana(s);
  let c = oneKanaFilter(store, s, rulesOneToThree(store, s, mixed, at, ranking, after));
  if (hk) c = c.filter((x) => mixedKanaOk(store, s, before, after, x));
  // SPEC 41.1: an adjective cut short (うまっ) ends its run: 気分がいっそう is no 気分がいい cut short
  // and it is never combined with another rule (得たって is no 得がたい with が left out, cut short)
  c = c.filter((x) => !String(x.via || '').includes(ADJ_CUT) || (x.via === ADJ_CUT && !after.length));
  if (c.length && c[0].rule === 5 && refuse5) c = refuse5(c);
  if (c.length) return c;
  if (!hk && L >= 2 && store.has('names')) return exact(store, 'names', s).map((id) => ({ pack: 'names', id, rule: 4 }));
  return [];
}

/**
 * SPEC 37: weight of a word our dictionaries lack (the vocab list). Kana only, 3 or more characters: VOCAB_KANA_WEIGHT, so
 * that ブイブイ beats 部位 + 部位. Any other: just under one unknown character, so it never beats two defined words
 * (聞き + 回る), only a split with an unknown piece. + 4 when it is inflected.
 */
export const VOCAB_KANA_WEIGHT = 24;
export const VOCAB_KANA_MIN = 3;
export const VOCAB_WEIGHT = UNKNOWN_WEIGHT - 1;
/** A list noun that is one of these + a word of our dictionaries is not taken (ご + 利用, は + しっぽ): the word has a definition. */
const VOCAB_LEADS = new Set([...'もはがをにでとのへやかごお御']);
/**
 * Not taken (kana only): a piece that mixes katakana and hiragana (スキーと, はインド: list entries with a particle glued
 * on), a piece cut out of a longer katakana run (スワロー in スワローズ), and a noun written in the other kana (さんにお =
 * サンニオ); sound words, adverbs, verbs and adjectives are written in either kana.
 */
function vocabEdge(store, s, L, chars, from, k) {
  const kana = allKana(s);
  if (kana) {
    if (L < VOCAB_KANA_MIN) return null;
    const kata = KATA_RE.test(s);
    if (kata && HIRA_RE.test(s)) return null;
    const isKata = (ch) => !!ch && (KATA_RE.test(ch) || ch === 'ー');
    if (kata && (isKata(chars[from + k - 1]) || isKata(chars[from + k + L]))) return null;
  }
  const v = vocabFind(store, s, { sameScript: kana });
  if (!v) return null;
  if ((v.pos === 'n' || v.pos === 'na') && L > 2 && VOCAB_LEADS.has(chars[from + k]) && exact(store, 'words', chars.slice(from + k + 1, from + k + L).join('')).length) return null;
  const w = (kana ? VOCAB_KANA_WEIGHT : VOCAB_WEIGHT) + (v.via ? EXTRA[2] : 0);
  return { L, w, seg: { kind: 'vocab', text: s, start: from + k, end: from + k + L, vocab: v, weight: w } };
}

/** SPEC 29: other ways to split. An alternative may weigh at most this much more than the chosen split of its span. */
export const ALT_MARGIN = 10;
/** SPEC 29: an alternative replaces at most this many neighbouring segments of the chosen split. */
export const ALT_SPAN_SEGMENTS = 4;
/** SPEC 29: at most this many alternatives for one span, and this many for one text. */
export const ALT_PER_SPAN = 2;
export const ALT_MAX = 5;
/** SPEC 29: the one-kana particles an alternative may use at their normal weight; any other one-kana piece weighs 8 more. */
export const ALT_PARTICLES = new Set(Array.from('はがをにでとものへやかねよな'));
export const ALT_ONE_KANA_EXTRA = 8;
/** SPEC 29: every piece more than the chosen split has raises the margin by this much (a piece costs at least 10). */
export const ALT_MARGIN_PER_PIECE = 5;
/** SPEC 32.7: a rule-5 word whose kana part is ONE leading kana of these, after a kanji word, is refused (尻も掻いて). */
export const LEAD_PARTICLES = new Set(Array.from('もはがをにとでのへやか'));
/** SPEC 32.5: parts of speech of a "noun piece", and the suffix tags preferred for a one-kanji piece after it. */
export const NOUN_POS = new Set(['n', 'n-adv', 'n-t', 'n-pr', 'n-suf']);
export const SUFFIX_POS = new Set(['suf', 'n-suf']);
const hasKanji = (s) => Array.from(s).some((ch) => !isKana(ch.codePointAt(0)));

/**
 * Split a text into segments (SPEC 19.1, replacing the greedy rule of 17.2): every substring of up to 12 word
 * characters that matches rule 1-4 is an edge of weight 10 + P(rank of the record 17.3 chooses) (+4 deinflection only,
 * +6 wikt only, +8 names only; a one-kana function word weighs exactly 10); any character can be "unknown" at 40.
 * Separators cost 0 and end a segment. The path with the lowest total weight wins; ties: fewer segments, then the
 * longer first segment. Returns { segments, truncated, alts }; a segment is
 * { kind: 'word', text, start, end, pack, id, rule, via?, base?, others, weight } | { kind: 'unknown' | 'sep', text }.
 * alts (SPEC 29) = other ways to split, in text order:
 * [{ start, end, segments: [word segments], instead: [texts of the chosen segments it replaces], delta }].
 * opts.wordLimit: alternatives are only looked for among the first N word segments (the ones the page shows).
 */
export function segmentText(store, text, { ranking = 'fiction', wordLimit = Infinity, margin = ALT_MARGIN, altMax = ALT_MAX } = {}) {
  let chars = Array.from(String(text));
  const truncated = chars.length > TEXT_MAX_CHARS;
  if (truncated) chars = chars.slice(0, TEXT_MAX_CHARS);
  const segments = [];
  let alts = [];
  let wordCount = 0;
  // SPEC 37: kind 'vocab' = { kind, text, start, end, vocab: { form, reading, pos, norm, via? } }: a word without a record
  const push = (kind, str) => {
    const last = segments[segments.length - 1];
    if (last && last.kind === kind && kind !== 'word') last.text += str; else segments.push({ kind, text: str });
  };
  let i = 0;
  while (i < chars.length) {
    // SPEC 34.15: digits directly before word characters start the run (2つ, 10分): the counter is read with them
    let digits = 0;
    if (isDigit(chars[i])) {
      let d = i;
      while (d < chars.length && isDigit(chars[d])) d++;
      if (d < chars.length && isWordChar(chars[d])) digits = d - i;
      else { push('sep', chars.slice(i, d).join('')); i = d; continue; }
    }
    if (!digits && !isWordChar(chars[i])) { push('sep', chars[i]); i++; continue; }
    let end = i + digits;
    while (end < chars.length && isWordChar(chars[end])) end++;
    const edges = runEdges(store, chars, i, end, ranking, digits);
    const path = preferDefined(store, edges, bestPath(edges, end - i));
    suffixAfterNoun(store, path);
    clauseLink(store, path, chars[end], ranking); // SPEC 42.4
    if (wordCount < wordLimit) {
      // only the part of the run whose words are shown
      let room = wordLimit - wordCount, upto = 0;
      for (const e of path) { if (e.seg.kind === 'word') { if (room === 0) break; room--; } upto++; }
      for (const a of altSplits(store, edges, path.slice(0, upto), i, margin)) alts.push(a);
    }
    for (const e of path) {
      if (e.seg.kind === 'unknown' || e.seg.kind === 'sep') push(e.seg.kind, e.seg.text); else { segments.push(e.seg); wordCount++; }
      if (e.tail) { segments.push(e.tail); wordCount++; } // SPEC 39.1: the particle of a stem + particle edge
    }
    i = end;
  }
  // the same change at two places of the text (a repeated phrase) is listed once
  const seenAlt = new Set();
  alts = alts.filter((a) => { const k = a.segments.map((x) => x.text).join('/') + '|' + a.instead.join('/'); return seenAlt.has(k) ? false : (seenAlt.add(k), true); });
  if (alts.length > altMax) { // keep the closest ones, shown in text order
    alts = alts.slice().sort((x, y) => x.delta - y.delta || x.start - y.start).slice(0, altMax);
  }
  alts.sort((x, y) => x.start - y.start || x.end - y.end || x.delta - y.delta);
  return { segments, truncated, alts };
}

/**
 * SPEC 30.2: is the whole text ONE word with part typed in kana (嵩にきて, こん虫)? Returns that word segment when
 * its single edge weighs at most `margin` more than the lowest-weight split of the text, else null.
 */
export function mixedWhole(store, text, { ranking = 'fiction', margin = ALT_MARGIN } = {}) {
  const chars = Array.from(String(text));
  const n = chars.length;
  if (n < 2 || n > SEGMENT_MAX_LEN || !chars.every(isWordChar)) return null;
  const edges = runEdges(store, chars, 0, n, ranking, 0, { noVocab: true });
  const whole = edges[0].find((e) => e.L === n && e.seg.kind === 'word');
  if (!whole || whole.seg.rule !== 5) return null;
  const best = bestPath(edges, n).reduce((sum, e) => sum + e.w, 0);
  return whole.w <= best + margin ? whole.seg : null;
}

/** On readings of a kanji (KANJIDIC) in hiragana; empty without kanji data. */
function onReadings(store, ch) {
  const d = store.kanji ? store.kanji(ch) : null;
  return new Set(((d && d.on) || []).map((r) => toHiragana(String(r).replace(/[.\-]/g, ''))));
}

/**
 * SPEC 32.5: a one-kanji piece directly after a noun piece takes the record whose part of speech includes a suffix
 * tag (suf, n-suf) and whose reading is an on reading of the kanji (血判 + 状 = じょう, not さま), best rank first.
 * The path and its weights stay as they are; only the record shown for the piece changes.
 */
function suffixAfterNoun(store, path) {
  for (let x = 1; x < path.length; x++) {
    const seg = path[x].seg, prev = path[x - 1].seg;
    if (seg.kind !== 'word' || prev.kind !== 'word' || path[x].L !== 1 || !seg.cands || !hasKanji(seg.text)) continue;
    const pr = store.getRecord(prev.pack, prev.id);
    if (!(pr.s || []).some((sense) => (sense.p || []).some((p) => NOUN_POS.has(p)))) continue;
    const on = onReadings(store, seg.text);
    if (!on.size) continue;
    const pick = seg.cands.find((c) => {
      if (c.rule !== 1 || c.pack !== 'words') return false;
      const rec = store.getRecord(c.pack, c.id);
      return (rec.s || []).some((sense) => (sense.p || []).some((p) => SUFFIX_POS.has(p))) && (rec.r || []).some((r) => on.has(toHiragana(r)));
    });
    if (pick && pick.id !== seg.id) { seg.id = pick.id; seg.suffix = true; }
  }
}

/** SPEC 34.15: ASCII or full-width digit. */
export const isDigit = (ch) => /^[0-9０-９]$/.test(ch);
/** SPEC 41.1: the run ends in one っ / ッ, and the 1 to 4 characters before it + っ are an i-adjective cut short. */
function adjCutTail(store, chars, from, k, to) {
  if (to - (from + k) !== 1 || !/^[っッ]$/.test(chars[from + k])) return false;
  for (let L = 1; L <= Math.min(4, k); L++) {
    const s = chars.slice(from + k - L, to).join('');
    if (deinflectCands(store, 'words', s, 2).some((c) => c.via === ADJ_CUT)) return true;
  }
  return false;
}
/** SPEC 34.6: a run-final glottal stop or lengthening mark (やめろっ, 待ってー) is a separator when no word takes it. */
const TAIL_RE = /^[っッーｰ〜～]+$/;
/** SPEC 34.15 / 34.21: kanji numerals that start a number + counter piece like digits do (三人, 十分 -> also 十 + 分). */
export const KANJI_NUMERALS = new Set(Array.from('一二三四五六七八九十百千'));
/**
 * SPEC 34.21: counters JMdict does not tag as ctr (or tags only on another reading), used only right after a number:
 * counter -> its counter reading(s). The piece points at the record of that written form with that reading.
 */
export const COUNTER_READINGS = {
  分: ['ふん', 'ぷん'], 秒: ['びょう'], 時: ['じ'], 時間: ['じかん'], 日: ['にち'], 週: ['しゅう'], 週間: ['しゅうかん'],
  ヶ月: ['かげつ'], か月: ['かげつ'], カ月: ['かげつ'], 月: ['がつ'], 年: ['ねん'], 年間: ['ねんかん'], 人: ['にん'],
  回: ['かい'], 個: ['こ'], 本: ['ほん'], 枚: ['まい'], 円: ['えん'], 歳: ['さい'], 才: ['さい'], 階: ['かい'], 匹: ['ひき'],
  冊: ['さつ'], 台: ['だい'], 度: ['ど'], 番: ['ばん'], 件: ['けん'], 杯: ['はい'], 点: ['てん'], 着: ['ちゃく'],
};
export const COUNTER_NOTE = 'counter';
/**
 * SPEC 34.15 / 34.21: the counter records of a counter text after a number. A counter of the list above: the records
 * of that written form with a listed reading (a ctr sense first, then rank); none (or not listed): the records with a
 * sense tagged ctr.
 */
function counterCands(store, s) {
  const ids = exact(store, 'words', s);
  const isCtr = (id) => (store.getRecord('words', id).s || []).some((x) => (x.p || []).includes('ctr'));
  const listed = COUNTER_READINGS[s];
  if (listed) {
    const withReading = ids.filter((id) => (store.getRecord('words', id).r || []).some((r) => listed.includes(toHiragana(r))));
    if (withReading.length) return withReading.map((id) => ({ pack: 'words', id, rule: 1, ord: isCtr(id) ? 0 : 1 }));
  }
  return ids.filter(isCtr).map((id) => ({ pack: 'words', id, rule: 1 }));
}
/** Edges number + counter from position k of the run (the number is numLen characters long). */
function counterEdges(store, chars, from, k, numLen, n, ranking, edges) {
  const num = chars.slice(from + k, from + k + numLen).join('');
  for (let m = 1; m <= COUNTER_MAX_LEN && k + numLen + m <= n; m++) {
    const ctr = chars.slice(from + k + numLen, from + k + numLen + m).join('');
    const cands = counterCands(store, ctr);
    if (!cands.length) continue;
    const sorted = choose(store, cands, ranking);
    const best = sorted[0];
    const w = 10 + pRank(store.rank(best.pack, best.id, ranking));
    edges[k].push({ L: numLen + m, w, seg: { kind: 'word', text: num + ctr, start: from + k, end: from + k + numLen + m, pack: best.pack, id: best.id, rule: 1, others: sorted.length - 1, weight: w, counter: ctr } });
  }
}
export const COUNTER_MAX_LEN = 4;
export const DIGITS_WEIGHT = 10;

/**
 * edges[k] = every edge { L, w, seg } that starts at chars[from + k] (the last one is the "unknown" edge).
 * digits (SPEC 34.15): the run starts with that many digits. From its first character: an edge digits + counter for
 * every counter of 1 to 4 characters right after them (weight 10 + P), and the digits alone as a separator (weight 10).
 */
function runEdges(store, chars, from, to, ranking, digits = 0, { noMixed = false, noVocab = false } = {}) {
  const n = to - from;
  const edges = Array.from({ length: n }, () => []);
  if (digits) {
    const num = chars.slice(from, from + digits).join('');
    counterEdges(store, chars, from, 0, digits, n, ranking, edges);
    edges[0].push({ L: digits, w: DIGITS_WEIGHT, seg: { kind: 'sep', text: num } });
    for (let k = 1; k < digits; k++) edges[k].push({ L: 1, w: UNKNOWN_WEIGHT, seg: { kind: 'unknown', text: chars[from + k] } });
  }
  // SPEC 30: partly-kana words of the run, Map(start * 64 + length -> hits); positions count from the run's start
  const mixed = noMixed ? new Map() : mixedSpans(store, 'words', from === 0 && to === chars.length ? chars : chars.slice(from, to));
  // (digits are no kana or kanji, so mixedSpans never matches across them; positions still count from the run start)
  /**
   * SPEC 32.7 (mirror of 30.3): a rule-5 word whose kana part is one leading particle kana (も掻いて = 藻掻いて) is
   * refused when a kanji word ends right before it (尻) and the rest (掻いて) is a word by rule 1 to 3.
   */
  const refuseAt = (k, s, L) => (cands) => {
    const ch = Array.from(s);
    if (L < 2 || k === 0 || !LEAD_PARTICLES.has(toHiragana(ch[0])) || isKana(ch[1].codePointAt(0))) return cands;
    let kanjiBefore = false;
    for (let j = 0; j < k && !kanjiBefore; j++) {
      kanjiBefore = edges[j].some((e) => j + e.L === k && e.seg.kind === 'word' && hasKanji(e.seg.text));
    }
    if (!kanjiBefore) return cands;
    const rest = ch.slice(1).join('');
    if (!oneKanaFilter(store, rest, rulesOneToThree(store, rest, null, 0)).length) return cands;
    return cands.filter((c) => isKana(Array.from(c.base || '')[0]?.codePointAt(0) || 0x3042)); // drop: the kana stands for a kanji
  };
  let tailAt = n;
  while (tailAt > 0 && TAIL_RE.test(chars[from + tailAt - 1])) tailAt--;
  for (let k = digits; k < n; k++) {
    // SPEC 34.21: a kanji numeral sequence (三, 十二) followed by a counter: number + counter edges, competing with words
    if (KANJI_NUMERALS.has(chars[from + k]) && (k === 0 || !KANJI_NUMERALS.has(chars[from + k - 1]))) {
      let e = k;
      while (e < n && KANJI_NUMERALS.has(chars[from + e])) e++;
      counterEdges(store, chars, from, k, e - k, n, ranking, edges);
    }
    // SPEC 34.6: the run-final tail as a separator (weight 0)
    // SPEC 41.1: not when the tail is one っ that an i-adjective takes (うまっ, すごっ = うまい, すごい cut short)
    if (k > digits && k === tailAt && !adjCutTail(store, chars, from, k, to)) edges[k].push({ L: n - k, w: 0, seg: { kind: 'sep', text: chars.slice(from + k, to).join('') } });
    const maxL = Math.min(SEGMENT_MAX_LEN, n - k);
    for (let L = 1; L <= maxL; L++) {
      const s = chars.slice(from + k, from + k + L).join('');
      const cands = edgeCands(store, s, L, mixed.size ? mixed : null, k * 64 + L, refuseAt(k, s, L), ranking, chars.slice(from + k + L, to), k > 0 ? chars[from + k - 1] : '');
      // SPEC 37: no word by rule 1, 2, 3, 5, 6 (a name does not count): a word of the vocab list
      // SPEC 42.4: a verb's continuative (masu stem) written kanji + kana (薄らぎ) that ends its run and is nothing else but a name: rule 9
      if (L >= 2 && k + L === n && (!cands.length || cands[0].rule === 4)) {
        const ce = continuativeEdge(store, s, from + k, ranking);
        if (ce) edges[k].push(ce);
      }
      if (!noVocab && store.vocab && L >= 2 && (!cands.length || cands[0].rule === 4)) {
        const ve = vocabEdge(store, s, L, chars, from, k);
        if (ve) edges[k].push(ve);
      }
      // SPEC 39.1: a verb stem right before も / は / さえ ... + a form of する (悪びれ + も + せず): one edge over stem +
      // particle that gives two pieces (tail = the particle); it weighs what the stem weighs as a deinflected word (10 + P + 4)
      if (L >= 2 && !cands.some((c) => c.rule === 1)) {
        const particle = stemParticleAt(chars, from + k + L, to);
        const st = particle ? stemNouns(store, s, [], ranking) : [];
        const pc = st.length ? choose(store, oneKanaFilter(store, particle, rulesOneToThree(store, particle, null, 0, ranking)).filter((c) => c.rule === 1), ranking) : [];
        if (pc.length) {
          const w = 10 + pRank(store.rank('words', st[0].id, ranking)) + EXTRA[2];
          const pl = particle.length, end = from + k + L;
          const tail = { kind: 'word', text: particle, start: end, end: end + pl, pack: pc[0].pack, id: pc[0].id, rule: 1, others: pc.length - 1, weight: 0 };
          edges[k].push({ L: L + pl, w, tail, seg: { kind: 'word', text: s, start: from + k, end, pack: 'words', id: st[0].id, rule: 2, via: STEM_PARTICLE, base: st[0].base, particle, others: st.length - 1, weight: w } });
        }
      }
      if (!cands.length) continue;
      const sorted = choose(store, cands, ranking, s);
      const best = sorted[0];
      const oneKanaFn = L === 1 && allKana(s);
      // SPEC 34.3: a partly-kana (rule 5) or Wiktionary (rule 3) word that is also deinflected adds the +4 of rule 2.
      // SPEC 34.20: a kana piece that is a later reading of a kanji word adds KANA_READING_EXTRA.
      // SPEC 35.6: a left-out particle (rule 6) that is also inflected adds the +4 of rule 2 too
      const inflected6 = best.rule === 6 && String(best.via).split(' + ').length > 1;
      // SPEC 42.2: a kana piece that is also a common kana-only word spelled so (なんか) is no later reading of a kanji word.
      const w = oneKanaFn ? 10 : 10 + pRank(store.rank(best.pack, best.id, ranking)) + EXTRA[best.rule] + (((best.rule === 5 || best.rule === 3) && best.via) || inflected6 ? EXTRA[2] : 0)
        + (best.rule === 1 && laterKanaReading(store, best, s) && !ownKanaWord(store, sorted, s) ? KANA_READING_EXTRA : 0);
      // SPEC 42.5: the piece shows that kana-only word (なんか "things like"), not the kanji word it is a later reading of
      // (何か なにか); the weight above stays that of the kanji word, so the split does not change
      const own = best.rule === 1 && laterKanaReading(store, best, s) ? ownKanaCand(store, sorted, s) : undefined;
      const shown = own || best;
      const seg = { kind: 'word', text: s, start: from + k, end: from + k + L, pack: shown.pack, id: shown.id, rule: shown.rule, others: sorted.length - 1, weight: w };
      if (best.via) { seg.via = best.via; seg.base = best.base; if (best.suru) seg.suru = true; if (best.word) seg.word = true; }
      if (best.rule === 5) { seg.base = best.base; seg.cands = sorted; } // SPEC 30: every record of this reading
      else if (L === 1 && sorted.length > 1 && hasKanji(s)) seg.cands = sorted; // SPEC 32.5: suffixAfterNoun
      edges[k].push({ L, w, seg });
    }
    edges[k].push({ L: 1, w: UNKNOWN_WEIGHT, seg: { kind: 'unknown', text: chars[from + k] } });
  }
  // SPEC 42.1: a compound particle (にとって) that cuts a longer word starting at its second kana (とって返した) is replaced by
  // its particle + that word (two pieces), weighing at most what the compound + the best split of the rest of the word weighs
  for (let k = 0; k + 1 < n; k++) {
    const out = [];
    for (const c of edges[k]) {
      const vs = compoundCut(store, c, edges[k + 1]);
      const p = vs.length ? edges[k].find((e) => e.L === 1 && e.seg.kind === 'word') : null;
      if (!p) { out.push(c); continue; }
      // only a word that ends where the best split after the compound also cuts (昆虫についていくつか: after について comes
      // いくつか, which runs past ついていく: the compound stays)
      const a = k + c.L;
      const cuts = new Set();
      let at = a;
      for (const x of bestPath(edges.slice(a), n - a)) { at += x.L; cuts.add(at); }
      const v = vs.find((x) => cuts.has(k + 1 + x.L));
      if (!v) { out.push(c); continue; }
      const b = k + 1 + v.L;
      const inside = edges.slice(a, b).map((list, j) => list.filter((x) => j + x.L <= b - a));
      const w = Math.min(p.w + v.w, c.w + bestPath(inside, b - a).reduce((sum, x) => sum + x.w, 0));
      out.push({ L: 1 + v.L, w, tail: v.seg, seg: { ...p.seg, weight: w } });
    }
    edges[k] = out;
  }
  return edges;
}

/**
 * SPEC 42.1: the word edges that compound particle c cuts (lightest first, then longest), or []. c = a compound particle (particle kana + te-form:
 * にとって, について, によって, として, にかけて; a words record with first-sense part of speech exp, typed in kana). It cuts
 * an edge of `next` (from c's second character) that is a word of rule 1, 2 or 5, ends after c and starts with c's te-form
 * (teCompound): とって返した (取って返す), ついていった (ついて行く), とって代わった (取って代わる), とっておき (取って置き).
 * Not: とっても (迚も), とっては (= 取る + は), して使 (熾天使).
 */
function compoundCut(store, c, next) {
  const seg = c.seg;
  if (c.tail || seg.kind !== 'word' || seg.pack !== 'words' || seg.rule !== 1 || seg.via || c.L < 3) return [];
  const ch = Array.from(seg.text);
  if (!allKana(seg.text) || !LEAD_PARTICLES.has(toHiragana(ch[0])) || !/[てで]$/.test(seg.text)) return [];
  if (!firstPos(store.getRecord(seg.pack, seg.id)).includes('exp')) return [];
  const te = toHiragana(ch.slice(1).join('')), teLen = ch.length - 1;
  const vs = next.filter((v) => v.L > teLen && !v.tail && v.seg.kind === 'word' && v.seg.pack === 'words' && [1, 2, 5].includes(v.seg.rule) &&
    teCompound(store.getRecord('words', v.seg.id), te, teLen));
  return vs.sort((x, y) => x.w - y.w || y.L - x.L); // the lightest such word first, then the longest
}
/**
 * SPEC 42.1: is rec a word that starts with the te-form te (とって, ついて) of a verb? A written form of one kanji + kana ending
 * in that te-form's kana + 2 or more characters (取って返す, 付いて行く, 取って置き), or, for a kana-only word, a reading te + 2 or
 * more kana. Not: 熾天使 (してんし: its reading starts with して, but it holds no te-form), 迚も (とっても: one kana more),
 * 就いては (ついては: te-form + one particle; について / は stays).
 */
function teCompound(rec, te, teLen) {
  if (rec.k && rec.k.length) return rec.k.some((k) => { const m = TE_KEY_RE.exec(k); return !!m && te.endsWith(m[2]) && charLen(m[2]) < teLen && charLen(m[3]) >= 2; });
  return (rec.r || []).some((r) => { const h = toHiragana(r); return h.startsWith(te) && charLen(h) >= teLen + 2; });
}

/** SPEC 42.1: a written form of one kanji + kana ending in て / で + more (取って返す, 付いて行く). */
const TE_KEY_RE = /^([^ぁ-ゖァ-ヺー])([ぁ-ゖ]*[てで])(.+)$/u;

/** SPEC 42.2: one of the records of a kana piece of 3 or more kana is a common kana-only word spelled exactly so (なんか, prt). */
export const OWN_KANA_MIN = 3;
function ownKanaWord(store, cands, s) { return !!ownKanaCand(store, cands, s); }
/** SPEC 42.5: that kana-only candidate itself, or undefined. */
function ownKanaCand(store, cands, s) {
  if (charLen(s) < OWN_KANA_MIN) return undefined; // two kana are too often a fragment (かい out of からかい, あったかい)
  const h = toHiragana(s);
  return cands.find((c) => {
    if (c.pack !== 'words' || c.rule !== 1 || c.via) return false;
    const rec = store.getRecord(c.pack, c.id);
    return !(rec.k && rec.k.length) && (rec.r || []).some((r) => toHiragana(r) === h) && store.isCommon(c.pack, c.id);
  });
}

/** SPEC 42.4: label of a verb's continuative form (masu stem) used to link clauses (薄らぎ、 = 薄らぐ). */
export const CONTINUATIVE = 'continuative';
/**
 * SPEC 42.4: s = a kanji + kanji or kana ... ending in kana, the masu stem of a verb of the words pack (薄らぎ for 薄らぐ):
 * an edge of rule 9 for the best-ranked such verb, weight 10 + P + 4 (as a deinflection). Only called when s matches
 * nothing but a name.
 */
function continuativeEdge(store, s, start, ranking) {
  const ch = Array.from(s);
  if (!hasKanji(ch[0]) || !isKana(ch[ch.length - 1].codePointAt(0)) || mixedKana(s)) return null;
  const st = stemNouns(store, s, [], ranking);
  if (!st.length) return null;
  const w = 10 + pRank(store.rank('words', st[0].id, ranking)) + EXTRA[9];
  return { L: ch.length, w, seg: { kind: 'word', text: s, start, end: start + ch.length, pack: 'words', id: st[0].id, rule: 9, via: CONTINUATIVE, base: st[0].base, others: st.length - 1, weight: w } };
}

/**
 * SPEC 42.4: a noun that is a verb's masu stem, last piece of its run and followed by 、 (心が揺らぎ、 / 彼は走り、), links two
 * clauses: the verb is shown (continuative form) and the noun stays as the same-spelling entry (seg.nounId). Only right after a
 * particle other than の.
 */
const CLAUSE_LINK = new Set(['、', '，', ',']);
function clauseLink(store, path, next, ranking) {
  const e = path[path.length - 1];
  if (!e || !CLAUSE_LINK.has(next || '')) return;
  const seg = e.seg;
  if (seg.kind !== 'word' || seg.pack !== 'words' || seg.rule !== 1 || seg.via || seg.counter) return;
  const ch = Array.from(seg.text);
  if (ch.length < 2 || !hasKanji(ch[0]) || !isKana(ch[ch.length - 1].codePointAt(0))) return;
  if (!firstPos(store.getRecord('words', seg.id)).some((p) => NOUN_POS.has(p))) return;
  // only right after a particle (other than の) of the same run: 心が揺らぎ、 / 彼は立ち上がり、. Not at the start of a run (理解、喜び、:
  // a list of nouns), after a noun (予報通り、, 学校嫌い、), after a verb (しない限り、) or after の (彼の考え、)
  const pe = path.length > 1 ? path[path.length - 2] : null;
  const prev = pe ? (pe.tail || pe.seg) : null;
  if (!prev || prev.kind !== 'word' || prev.text === 'の' || !firstPos(store.getRecord(prev.pack, prev.id)).includes('prt')) return;
  const st = stemNouns(store, seg.text, [], ranking);
  if (!st.length) return;
  seg.nounId = seg.id;
  seg.id = st[0].id;
  seg.rule = 9;
  seg.via = CONTINUATIVE;
  seg.base = st[0].base;
  seg.others += st.length;
}

/** Lowest-weight path over a run of n characters: the list of its edges. */
function bestPath(edges, n) {
  // dynamic programming from the right: best[k] = best path from k to the end of the run
  const best = new Array(n + 1);
  best[n] = { w: 0, count: 0, edge: null };
  for (let k = n - 1; k >= 0; k--) {
    let pick = null;
    for (const e of edges[k]) {
      const rest = best[k + e.L];
      const w = e.w + rest.w, count = 1 + rest.count;
      if (!pick || w < pick.w || (w === pick.w && (count < pick.count || (count === pick.count && e.L > pick.edge.L)))) {
        pick = { w, count, edge: e };
      }
    }
    best[k] = pick;
  }
  const out = [];
  for (let k = 0; k < n; k += best[k].edge.L) out.push(best[k].edge);
  return out;
}

/**
 * SPEC 37: words with a definition win over a list word without one: a list word with kanji in the path is replaced by the
 * best split of the same characters when every piece of that split is a word (names do not count) and none is a fragment:
 * 2 or more characters, a particle, or one kanji that is not followed by kana of another word (カルタゴ + 人, but not 静 + まり).
 */
function preferDefined(store, edges, path) {
  if (!path.some((e) => e.seg.kind === 'vocab' && hasKanji(e.seg.text))) return path;
  const out = [];
  let at = 0;
  for (const e of path) {
    const a = at;
    at += e.L;
    if (e.seg.kind !== 'vocab' || !hasKanji(e.seg.text)) { out.push(e); continue; }
    const inside = edges.slice(a, a + e.L).map((list, k) => list.filter((x) => k + x.L <= e.L && x.seg.kind !== 'vocab'));
    const alt = bestPath(inside, e.L);
    const ok = alt.every((x, j) => {
      if (x.seg.kind !== 'word' || x.seg.rule === 4) return false;
      if (charLen(x.seg.text) >= 2) return true;
      if (!hasKanji(x.seg.text)) return ALT_PARTICLES.has(x.seg.text);
      const next = alt[j + 1];
      return !next || hasKanji(next.seg.text) || ALT_PARTICLES.has(next.seg.text);
    });
    if (ok) out.push(...alt); else out.push(e);
  }
  return out;
}

const charLen = (s) => Array.from(s).length;
const oneKana = (seg) => charLen(seg.text) === 1 && allKana(seg.text);

/** Weight of an edge inside an alternative (SPEC 29.2); null = not allowed there (unknown, or matched by names only). */
function altWeight(e) {
  if (e.seg.kind !== 'word' || e.seg.rule === 4) return null;
  return e.w + (oneKana(e.seg) && !ALT_PARTICLES.has(e.seg.text) ? ALT_ONE_KANA_EXTRA : 0);
}

/**
 * Other ways to split (SPEC 29). `path` = the chosen edges of a run (from its first character).
 * A. Moved boundary: for every stretch of 2 to ALT_SPAN_SEGMENTS neighbouring chosen segments, the lowest-weight
 *    paths over the same characters that use only allowed word edges and cut at none of the chosen cut points inside
 *    the stretch (so each alternative is the smallest change of its kind and two stretches never give the same one).
 *    One that only cuts another kept alternative of the same stretch into smaller pieces is dropped.
 * B. One chosen word cut in two: only "word of 2+ characters (rule 1) + function word" in either order, where the
 *    function word is a particle of ALT_PARTICLES or a 2-character function word (今日は -> 今日 / は).
 * Both: kept when the weight is at most `margin` above the chosen weight of the stretch (A: plus ALT_MARGIN_PER_PIECE
 * for every piece more than the chosen split has); at most ALT_PER_SPAN each.
 */
function altSplits(store, edges, path, from, margin) {
  const cuts = [0];
  for (const e of path) cuts.push(cuts[cuts.length - 1] + e.L);
  const isCut = new Set(cuts);
  // SPEC 39.1 / 42.1: an edge of two pieces (seg + tail) is cut between them too: no alternative repeats its pieces
  path.forEach((e, x) => { if (e.tail) isCut.add(cuts[x] + charLen(e.seg.text)); });
  const out = [];
  const mk = (i, j, segs, delta) => ({ start: from + cuts[i], end: from + cuts[j], segments: segs, instead: path.slice(i, j).flatMap((e) => (e.tail ? [e.seg.text, e.tail.text] : [e.seg.text])), delta });
  const fnPiece = (seg) => (oneKana(seg) ? ALT_PARTICLES.has(seg.text) : charLen(seg.text) === 2 && isFunctionWord(store, seg));
  const wordPiece = (seg) => seg.rule === 1 && charLen(seg.text) >= 2;
  for (let i = 0; i < path.length; i++) {
    // B. the chosen word i cut in two
    if (path[i].seg.kind === 'word' && !path[i].tail) {
      const a = cuts[i], b = cuts[i + 1];
      const found = [];
      for (let p = a + 1; p < b; p++) {
        const e1 = edges[a].find((e) => e.L === p - a && e.seg.kind === 'word');
        const e2 = edges[p].find((e) => e.L === b - p && e.seg.kind === 'word');
        if (!e1 || !e2 || altWeight(e1) === null || altWeight(e2) === null) continue;
        if (!((wordPiece(e1.seg) && fnPiece(e2.seg)) || (fnPiece(e1.seg) && wordPiece(e2.seg)))) continue;
        const delta = e1.w + e2.w - path[i].w;
        if (delta <= margin) found.push(mk(i, i + 1, [e1.seg, e2.seg], delta));
      }
      found.sort((x, y) => x.delta - y.delta);
      for (const x of found.slice(0, ALT_PER_SPAN)) out.push(x);
    }
    // A. moved boundaries over the chosen segments i .. j-1
    let chosenW = path[i].w;
    for (let j = i + 2; j <= path.length && j - i <= ALT_SPAN_SEGMENTS; j++) {
      chosenW += path[j - 1].w;
      const a = cuts[i], b = cuts[j];
      // tops[k] = the lowest-weight allowed paths from k to b
      const K = ALT_PER_SPAN + 2;
      const tops = new Map([[b, [{ w: 0, edge: null, rest: null }]]]);
      for (let k = b - 1; k >= a; k--) {
        if (k !== a && isCut.has(k)) continue; // a chosen cut point inside the stretch: not allowed
        const list = [];
        for (const e of edges[k]) {
          const w = k + e.L <= b ? altWeight(e) : null;
          const rests = w === null ? null : tops.get(k + e.L);
          if (!rests) continue;
          for (const r of rests) list.push({ w: w + r.w, edge: e, rest: r });
        }
        if (!list.length) continue;
        list.sort((x, y) => x.w - y.w);
        tops.set(k, list.slice(0, K));
      }
      const kept = [];
      for (const p of tops.get(a) || []) {
        if (kept.length >= ALT_PER_SPAN) break;
        const segs = [];
        const inner = new Set();
        for (let q = p; q.edge; q = q.rest) { for (const x of [q.edge.seg, q.edge.tail]) if (x) { segs.push(x); inner.add(x.end); } }
        if (p.w - chosenW > margin + ALT_MARGIN_PER_PIECE * Math.max(0, segs.length - (j - i))) continue;
        if (kept.some((x) => [...x.inner].every((c) => inner.has(c)))) continue; // only a finer cut of a kept one
        kept.push({ inner, alt: mk(i, j, segs, p.w - chosenW) });
      }
      for (const x of kept) out.push(x.alt);
    }
  }
  return out;
}

/** Function word (17.4): first-sense part of speech prt / aux / aux-v / cop / conj and at most 2 characters. */
export function isFunctionWord(store, seg) {
  if (seg.kind !== 'word' || Array.from(seg.text).length > 2 || seg.pack === 'names') return false;
  return firstPos(store.getRecord(seg.pack, seg.id)).some((p) => FUNCTION_POS.has(p));
}

/**
 * SPEC 35.3: the words inside a multi-word expression (軍配が上がる -> 軍配, 上がる; 捕らぬ狸の皮算用 -> 捕る, 狸,
 * 皮算用). `head` = the headword shown. The splitter runs over it without the edge of the whole headword (and without
 * the partly-kana rule 5: a headword is a dictionary spelling). Kept only when every piece is a word and at least one is
 * a function word (17.4); the result is the other pieces, in text order, each record once:
 * [{ pack, id, text, base? }] (base: the dictionary form of an inflected piece). Empty for anything else.
 */
export const PARTS_MIN_CHARS = 4;
export function expressionParts(store, head, { ranking = 'fiction', self = null } = {}) {
  const chars = Array.from(String(head || ''));
  const n = chars.length;
  if (n < PARTS_MIN_CHARS || n > 2 * SEGMENT_MAX_LEN || !hasKanji(head) || !chars.every(isWordChar) || !store.has('words')) return [];
  if (chars.some((ch) => isDigit(ch))) return [];
  const edges = runEdges(store, chars, 0, n, ranking, 0, { noMixed: true, noVocab: true });
  edges[0] = edges[0].filter((e) => e.L !== n);
  const path = bestPath(edges, n);
  if (path.some((e) => e.seg.kind !== 'word')) return [];
  const fn = (e) => isFunctionWord(store, e.seg);
  if (!path.some(fn)) return [];
  const out = [], seen = new Set();
  for (const e of path) {
    if (fn(e)) continue;
    const key = `${e.seg.pack}:${e.seg.id}`;
    if (seen.has(key) || (self && self.pack === e.seg.pack && self.id === e.seg.id)) continue;
    seen.add(key);
    const part = { pack: e.seg.pack, id: e.seg.id, text: e.seg.text };
    if (e.seg.via && e.seg.base) part.base = e.seg.base;
    out.push(part);
  }
  return out;
}
