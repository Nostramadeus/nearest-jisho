// Pure HTML rendering for result cards (no DOM access), shared by main.js and the tests.
import { POS, MISC, FIELD, DIALECT, NAME_TYPE, SLANG_CODES, label } from './labels.js';
import { entryAddress, entryHash, usuallyKana, shownHead } from './search/entry.js';
import { firstGloss } from './favorites.js';
import { kanaToRomaji } from './search/romaji.js';
import { pitchHtml, readingsFor } from './search/pitch.js';
import { ADDITIONS_SOURCE } from './search/additions.js';

const KANA_ONLY = /^[\p{Script=Hiragana}\p{Script=Katakana}ー・]+$/u;
const SAY_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z"/>' +
  '<path d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';

const COPY_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/>' +
  '<path d="M15 5.5V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';

/** Copy button (SPEC 28.1): one tap puts `text` on the clipboard. */
export function copyHtml(text) {
  return `<button type="button" class="cp" data-copy="${esc(text)}" aria-label="Copy ${esc(text)}" title="Copy">${COPY_SVG}</button>`;
}

const STAR_SVG = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M12 2.8l2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L12 17.2l-5.7 3.1 1.2-6.4-4.7-4.4 6.4-.8z"/></svg>';

/**
 * Favorite star (SPEC 11): aria-pressed true = filled star. data-* carry the entry address and the first gloss.
 * opts.fav(w, r, p) -> bool tells the current state.
 */
export function starHtml(addr, gloss, on, extraClass = '', shown = '') {
  return `<button type="button" class="star${extraClass ? ' ' + extraClass : ''}" aria-pressed="${on ? 'true' : 'false'}" aria-label="Favorite"` +
    ` data-w="${esc(addr.w)}" data-r="${esc(addr.r)}" data-p="${esc(addr.p)}"${addr.n > 0 ? ` data-n="${addr.n}"` : ''} data-g="${esc(gloss || '')}"` +
    `${shown && shown !== addr.w ? ` data-h="${esc(shown)}"` : ''}>${STAR_SVG}</button>`;
}
const isFav = (opts, a) => !!(opts && opts.fav && opts.fav(a.w, a.r, a.p, a.n || 0));

export function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Text with the first `len` characters (or all when len = -1) wrapped in <mark>. */
export function markText(text, len) {
  const chars = Array.from(text || '');
  const n = len === -1 ? chars.length : len == null ? 0 : Math.min(len, chars.length);
  return (n ? `<mark>${esc(chars.slice(0, n).join(''))}</mark>` : '') + esc(chars.slice(n).join(''));
}

const KANA_CHAR_RE = /^[ぁ-ゖゝゞァ-ヺー-ヾ]$/;
const hira = (s) => s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

/**
 * Furigana placement (SPEC 22): split a written form into kana runs and other runs (kanji, 々, digits, letters) and
 * give every other run its own part of the reading. The kana runs of the form are fixed points in the reading:
 * 地団駄を踏む + じだんだをふむ -> 地団駄(じだんだ) を 踏(ふ) む. Returns [[base, rt], ...] (rt '' for a kana run), or
 * null when the form has no non-kana run or the reading does not fit (the caller then shows the plain reading line).
 */
export function furigana(head, reading) {
  if (!head || !reading) return null;
  const runs = [];
  for (const ch of Array.from(head)) {
    const kana = KANA_CHAR_RE.test(ch);
    const last = runs[runs.length - 1];
    if (last && last.kana === kana) last.text += ch; else runs.push({ kana, text: ch });
  }
  if (runs.every((r) => r.kana)) return null;
  const fit = (any) => new RegExp(`^${runs.map((r) => (r.kana ? `(${hira(r.text)})` : any)).join('')}$`, 'u').exec(hira(reading));
  const m = fit('(.+?)'); // shortest parts first
  if (!m) return null;
  // Ruling 2026-11-14: when the longest-parts-first split differs, the reading can be cut in more than one way
  // (物の怪 / もののけ: も-の-のけ or もの-の-け). No guessed breaks then: one reading over the whole word.
  if (fit('(.+)').slice(1).join('\t') !== m.slice(1).join('\t')) return [[head, reading]];
  let pos = 0;
  return runs.map((r, i) => {
    const part = reading.slice(pos, pos + m[i + 1].length); // katakana -> hiragana keeps the length
    pos += part.length;
    return [r.text, r.kana ? '' : part];
  });
}

/** <ruby> markup for furigana() parts; headMark / readMark as in headParts (leading characters marked, -1 = all). */
export function rubyHtml(parts, headMark, readMark) {
  const H = headMark === -1 ? Infinity : headMark || 0, R = readMark === -1 ? Infinity : readMark || 0;
  const cut = (n, len) => Math.max(0, Math.min(n, len));
  let hp = 0, rp = 0, html = '';
  for (const [base, rt] of parts) {
    const len = Array.from(base).length;
    const hm = cut(H - hp, len);
    hp += len;
    if (rt) {
      html += `<ruby>${markText(base, hm)}<rt>${markText(rt, cut(R - rp, rt.length))}</rt></ruby>`;
      rp += rt.length;
    } else { // a kana run is its own reading: a mark on the reading shows on the run itself
      html += markText(base, Math.max(hm, cut(R - rp, len)));
      rp += len;
    }
  }
  return html;
}

/** Gloss text with each matched English token marked (whole word, or word prefix for the last token). */
export function markTokens(text, tokens) {
  if (!tokens || !tokens.length) return esc(text);
  const lower = text.toLowerCase();
  const isL = (c) => /\p{L}/u.test(c || '');
  const spans = [];
  for (let i = 0; i < text.length; i++) {
    if (i > 0 && isL(text[i - 1])) continue;
    for (let t = 0; t < tokens.length; t++) {
      const tok = tokens[t];
      if (!lower.startsWith(tok, i)) continue;
      const after = text[i + tok.length];
      if (isL(after) && t !== tokens.length - 1) continue; // only the last token matches as a prefix
      spans.push([i, i + tok.length]);
      i += tok.length - 1;
      break;
    }
  }
  let out = '', pos = 0;
  for (const [a, b] of spans) { out += esc(text.slice(pos, a)) + `<mark>${esc(text.slice(a, b))}</mark>`; pos = b; }
  return out + esc(text.slice(pos));
}

/**
 * Headword, reading line and marks of a card. SPEC 19.2: a record whose first sense is uk shows its kana form as the
 * headword (kanji forms go to "Other forms"), except when the typed query / segment equals one of its forms (hl k).
 */
export function headParts(rec, hl, base) {
  const kf = rec.k || [], rf = rec.r || [];
  const uk = usuallyKana(rec);
  const kanaHead = !kf.length || uk;
  // SPEC 34.17: the reading line is the first reading by priority (rec.rp, like the entry page) that JMdict allows
  // with the written form shown (rec.rr, re_restr)
  const readOf = (k) => readingsFor(rec, k)[0] || '';
  let head = kanaHead ? (rf[0] || kf[0] || '') : kf[0], reading = kanaHead ? '' : readOf(kf[0]), headMark = null, readMark = null;
  if (hl && hl.space === 'k') {
    const kform = kf.includes(hl.form) ? hl.form : base && kf.includes(base) ? base : null; // SPEC 43.1: 牽かれる -> 牽く
    if (kform) { head = kform; headMark = -1; reading = readOf(kform); }
    else if (rf.includes(hl.form)) {
      if (kanaHead) { head = hl.form; headMark = -1; } else { reading = hl.form; readMark = -1; }
    }
  } else if (hl && hl.space === 'r' && hl.form) {
    if (kanaHead) { head = hl.form; headMark = hl.len; } else { reading = hl.form; readMark = hl.len; }
  }
  if (reading === head) reading = '';
  return { head, reading, headMark, readMark };
}

/** Numbered senses. opts.allExamples: every stored example under its sense (entry page); else only the first one. */
export function sensesHtml(rec, hit, isWikt, opts = {}) {
  const tokens = hit.hl && hit.hl.space === 'e' ? hit.hl.tokens : null;
  const ja = isWikt && rec.src === 'wj';
  let prevPos = '';
  const items = (rec.s || []).map((s, i) => {
    const pos = (s.p || []).map((p) => (isWikt ? p : label(POS, p))).join(' · ');
    const posLine = pos && pos !== prevPos ? `<div class="pos">${esc(pos)}</div>` : '';
    prevPos = pos || prevPos;
    const gl = (s.g || []).map((g) => markTokens(g, tokens)).join('; ');
    const tags = (s.m || []).map((m) => {
      const code = isWikt ? null : m;
      const text = isWikt ? m : label(MISC, m);
      const cls = code && SLANG_CODES.has(code) ? 'tag s' : (isWikt && /slang|vulgar|internet|derogatory|俗語|スラング|卑語|隠語|若者言葉|ネット/i.test(m) ? 'tag s' : 'tag g');
      return ` <span class="${cls}">${esc(text)}</span>`;
    }).join('');
    const extra = [...(s.f || []).map((f) => label(FIELD, f)), ...(s.d || []).map((d) => label(DIALECT, d))];
    const extraHtml = extra.length ? ` <span class="info">(${esc(extra.join(', '))})</span>` : '';
    const info = s.i ? ` <span class="info">${esc(s.i)}</span>` : '';
    const nj = s.src === 'nj' && rec.src !== 'nj' ? ` <span class="tag g">${esc(ADDITIONS_SOURCE)}</span>` : ''; // SPEC 35.4
    let ex = '';
    if (opts.allExamples) ex = (s.x || []).map(exampleHtml).join('');
    else if (i === 0 && s.x && s.x.length) ex = exampleHtml(s.x[0]);
    return `<li>${posLine}<span${ja ? ' lang="ja"' : ''}>${gl}</span>${tags}${nj}${extraHtml}${info}${ex}</li>`;
  });
  return `<ol>${items.join('')}</ol>`;
}

/** SPEC 35.3: label of the words inside an expression. */
export const PARTS_HEAD = 'Words in this expression';
/** One part of an expression (SPEC 35.3): { pack, id, text, base?, rec, n? } -> { addr, head, reading, gloss }. */
export function partRow(pt) {
  const rec = pt.rec || {};
  const forms = [...(rec.k || []), ...(rec.r || [])];
  const head = forms.includes(pt.base) ? pt.base : forms.includes(pt.text) ? pt.text : shownHead(rec);
  const reading = readingsFor(rec, head)[0] || (rec.r || [])[0] || '';
  const gloss = rec.s && rec.s[0] && rec.s[0].g ? rec.s[0].g[0] : '';
  return { addr: entryAddress(pt.pack, rec, pt.n || 0), head, reading: reading !== head ? reading : '', gloss };
}
/** SPEC 35.3: compact rows of the words inside an expression, at the top of its card body; each opens its entry. */
export function partsHtml(parts) {
  if (!parts || !parts.length) return '';
  return `<div class="parts"><p class="parts-h">${PARTS_HEAD}</p>` + parts.map((pt) => {
    const x = partRow(pt);
    return `<a class="fnrow part" href="${esc(entryHash(x.addr))}"><span class="seg" lang="ja">${esc(x.head)}</span>` +
      `${x.reading ? ` <span class="kana" lang="ja">${esc(x.reading)}</span>` : ''}${x.gloss ? ` <span class="info">${esc(x.gloss)}</span>` : ''}</a>`;
  }).join('') + '</div>';
}

/** SPEC 35.9: a verb whose bare stem a piece of the text is, as a row above "N other entries". */
export function stemRowHtml(st) {
  const x = partRow(st);
  const head = (st.rec.k || [])[0] || x.head; // the written form: 吹かす, 蒸かす and 更かす all read ふかす
  return `<a class="fnrow part" href="${esc(entryHash(x.addr))}"><span class="seg" lang="ja">${esc(head)}</span>` +
    ` <span class="pos">stem of <span lang="ja">${esc(head)}</span>, used as a noun</span>${x.gloss ? ` <span class="info">${esc(x.gloss)}</span>` : ''}</a>`;
}

/** SPEC 35.4: the Japanese Wiktionary definitions of a JMdict word (hit.jx / entry jx = { s: [senses], u }). */
export const JA_DEFS = 'Japanese definitions';
export const JA_DEFS_SOURCE = 'Japanese Wiktionary';
const RESTRICTED_MISC = new Set(['arch', 'obs', 'hist', 'obsc', 'rare']);
/** No JMdict sense of general use: every one has a field (kabuki, Buddh, sumo ...) or an archaic / historical tag. */
export function onlyRestrictedSenses(rec) {
  const own = (rec.s || []).filter((x) => x.src !== 'nj');
  return own.length > 0 && own.every((x) => (x.f && x.f.length) || (x.m || []).some((m) => RESTRICTED_MISC.has(m)));
}
/** SPEC 35.7: the English Wiktionary definitions of a JMdict word. */
export const EN_DEFS = 'More English definitions (Wiktionary)';
function jaDefsList(jx, en = false) {
  return '<ol class="jadefs-list">' + jx.s.map((x) => `<li><span${en ? '' : ' lang="ja"'}>${esc((x.g || []).join('; '))}</span>` +
    `${(x.m || []).map((m) => ` <span class="tag g">${esc(m)}</span>`).join('')}</li>`).join('') + '</ol>' +
    (jx.u ? `<div class="link"><a href="${esc(jx.u)}" target="_blank" rel="noopener">Open in ${en ? '' : 'Japanese '}Wiktionary</a></div>` : '');
}
/**
 * SPEC 35.4: in a card: shown open when every JMdict sense is restricted (onlyRestrictedSenses), else behind the toggle
 * "Japanese definitions (N)". opts.open: always open (entry page).
 */
export function jaDefsHtml(rec, jx, opts = {}) {
  if (!jx || !jx.s || !jx.s.length) return '';
  const tag = ` <span class="tag g">${JA_DEFS_SOURCE}</span>`;
  if (opts.open || onlyRestrictedSenses(rec)) return `<div class="jadefs"><p class="jadefs-h">${JA_DEFS}${tag}</p>${jaDefsList(jx)}</div>`;
  return `<button type="button" class="toggle" data-act="jadefs" aria-expanded="false">${JA_DEFS} (${jx.s.length})</button>` +
    `<div class="jadefs" hidden>${jaDefsList(jx)}</div>`;
}

/** SPEC 35.7: English Wiktionary definitions, same rules as jaDefsHtml. */
export function enDefsHtml(rec, ex, opts = {}) {
  if (!ex || !ex.s || !ex.s.length) return '';
  if (opts.open || onlyRestrictedSenses(rec)) return `<div class="jadefs"><p class="jadefs-h">${EN_DEFS} (${ex.s.length})</p>${jaDefsList(ex, true)}</div>`;
  return `<button type="button" class="toggle" data-act="jadefs" aria-expanded="false">${EN_DEFS} (${ex.s.length})</button>` +
    `<div class="jadefs" hidden>${jaDefsList(ex, true)}</div>`;
}

export function exampleHtml(pair) {
  return `<div class="ex"><span class="ja" lang="ja">${esc(pair[0])}</span><span class="en">${esc(pair[1])}</span></div>`;
}

export function cardHtml(hit, gi, ri, opts = {}) {
  const rec = hit.rec;
  const isWikt = hit.pack === 'wikt';
  const isName = hit.pack === 'names';
  const { head, reading, headMark, readMark } = headParts(rec, hit.hl, hit.base);
  const tags = [];
  if (rec.c) tags.push('<span class="tag">common</span>');
  if (rec.j) tags.push(`<span class="tag g">N${esc(rec.j)}</span>`);
  if (isWikt) tags.push(rec.src === 'wj' ? '<span class="tag g">Japanese definition</span>' : '<span class="tag g">Wiktionary</span>');
  if (isName) for (const t of rec.t || []) tags.push(`<span class="tag g">${esc(label(NAME_TYPE, t))}</span>`);
  if (rec.src === 'nj') tags.push(`<span class="tag g">${esc(ADDITIONS_SOURCE)}</span>`); // SPEC 32.4
  const notes = hit.note ? `<div class="note">${esc(hit.note)}</div>` : '';
  let body;
  if (isName) {
    body = `<ol><li>${(rec.g || []).map(esc).join('; ')}</li></ol>`;
  } else {
    body = sensesHtml(rec, hit, isWikt);
  }
  // examples beyond the first one of the first sense
  const rest = [];
  (rec.s || []).forEach((s, si) => (s.x || []).forEach((x, xi) => { if (!(si === 0 && xi === 0)) rest.push([si, x]); }));
  const moreEx = rest.length
    ? `<button type="button" class="toggle" data-act="examples" aria-expanded="false">More examples (${rest.length})</button>` +
      `<div class="moreex" hidden>${rest.map(([si, x]) => `<div class="ex"><span class="info">Meaning ${si + 1}</span>${exampleHtml(x).slice(16, -6)}</div>`).join('')}</div>`
    : '';
  const otherK = (rec.k || []).filter((f) => f !== head);
  const otherR = (rec.r || []).filter((f) => f !== reading && f !== head);
  const forms = otherK.length || otherR.length
    ? `<div class="forms">Other forms: <span lang="ja">${esc([...otherK, ...otherR].join('、'))}</span></div>` : '';
  const link = isWikt && rec.u
    ? `<div class="link"><a href="${esc(rec.u)}" target="_blank" rel="noopener">Open in Wiktionary</a></div>` : '';
  const addr = entryAddress(hit.pack, rec, hit.n || 0); // SPEC 34.12
  const href = entryHash(head !== addr.w && (rec.k || []).includes(head) ? { ...addr, f: head } : addr); // SPEC 43.2
  const fu = reading ? furigana(head, reading) : null; // SPEC 22: reading over its own kanji; else the plain line
  // SPEC 26.1: romaji of the reading (of the headword when it is kana) under the word; a setting hides it via CSS
  const romaSrc = reading || (KANA_ONLY.test(head || '') ? head : '');
  const roma = romaSrc ? kanaToRomaji(romaSrc) : '';
  return `<article class="card" data-g="${gi}" data-r="${ri}" data-entry="${esc(href)}">` +
    starHtml(addr, firstGloss(rec), isFav(opts, addr), '', head) +
    `<div class="word">${reading && !fu ? `<div class="kana" lang="ja">${markText(reading, readMark)}</div>` : ''}` +
    `<div class="kanji${fu ? ' fu' : ''}" lang="ja"><span class="hw" role="link" tabindex="0">${fu ? rubyHtml(fu, headMark, readMark) : markText(head, headMark)}</span>${copyHtml(head)}</div>` +
    `${roma ? `<div class="romaji">${esc(roma)}</div>` : ''}` +
    `${tags.length ? `<div class="tags">${tags.join('')}</div>` : ''}</div>` +
    `<div class="body">${notes}${partsHtml(hit.parts)}${body}${enDefsHtml(rec, hit.ex)}${jaDefsHtml(rec, hit.jx)}${moreEx}${forms}${link}</div></article>`;
}


/** One "Kanji in this word" block (SPEC 10.2 section 4); lines without data are omitted. */
export function kanjiBlockHtml(literal, k) {
  const row = (t, v) => (v === '' || v == null ? '' : `<dt>${t}</dt><dd>${v}</dd>`);
  const ja = (list) => (list && list.length ? `<span lang="ja">${esc(list.join('、'))}</span>` : '');
  k = k || {};
  return `<div class="kblock"><div class="kcol"><div class="big" lang="ja">${esc(literal)}</div>${copyHtml(literal)}</div><dl>` +
    row('Meanings', k.m && k.m.length ? esc(k.m.join(', ')) : '') +
    row('On readings', ja(k.on)) +
    row('Kun readings', ja(k.kun)) +
    row('Name readings', ja(k.n)) +
    row('Strokes', k.s != null ? esc(k.s) : '') +
    row('School grade', k.g != null ? esc(k.g <= 6 ? k.g : k.g <= 8 ? 'secondary school' : 'used in names') : '') +
    row('JLPT level (old four-level test)', k.j != null ? esc(k.j) : '') +
    '</dl></div>';
}

/** SPEC 37: links that look a word up in dictionaries we may not ship. */
export const LOOKUP_SITES = [
  ['Weblio', 'https://www.weblio.jp/content/'],
  ['Kotobank', 'https://kotobank.jp/search?q='],
];
const lookupLinks = (word) => LOOKUP_SITES.map(([name, url]) => ext(url + encodeURIComponent(word), `Try to search on ${name}`));
/** A query longer than this is a sentence: no dictionary has an entry for it (its words have their own links). */
export const LOOKUP_MAX_CHARS = 14;
/** "Try to search on Weblio · Kotobank" for one word (the link names alone). */
export function lookupLineHtml(word) {
  return 'Try to search on ' + LOOKUP_SITES.map(([name, url]) => ext(url + encodeURIComponent(word), name)).join(' · ');
}
export const VOCAB_NOTE = 'A real word, but our dictionaries have no definition for it.';
export const VOCAB_NORM_NOTE = 'Not in our dictionaries. SudachiDict gives this standard spelling:';
/** SPEC 40: a short sound word (ダボッ) with its doubled form (だぼだぼ) in the dictionary. */
export const vocabSoundNote = (form, dbl) => `Not in our dictionaries. <span lang="ja">${esc(form)}</span> is the short, one-time form of the sound word <span lang="ja">${esc(dbl)}</span>; the meaning is close:`;
const VOCAB_POS = { n: 'Noun', pn: 'Pronoun', na: 'Na-adjective', adv: 'Adverb', int: 'Interjection', adn: 'Pre-noun adjectival', conj: 'Conjunction', v: 'Verb', v1: 'Ichidan verb', v5: 'Godan verb', adj: 'I-adjective' };
/** SPEC 37: row of a word our dictionaries lack, with the lookup links in normal size. */
export function vocabRowHtml(h, opts = {}) {
  const v = h.vocab;
  const kana = v.reading && v.reading !== v.form && kanaToRomaji(v.reading) !== kanaToRomaji(v.form) ? ` <span class="kana" lang="ja">${esc(v.reading)}</span>` : '';
  const known = (h.stems || []).length > 0;
  return `<div class="vrow"><p><span class="seg" lang="ja">${esc(v.form)}</span>${kana} <span class="pos">${esc(VOCAB_POS[v.pos] || '')}</span></p>` +
    (v.via ? `<p class="info"><span lang="ja">${esc(h.segment)}</span> is the ${esc(v.via)} form of <span lang="ja">${esc(v.form)}</span></p>` : '') +
    `<p>${h.sound ? vocabSoundNote(v.form, h.sound) : known ? VOCAB_NORM_NOTE : VOCAB_NOTE}</p>` +
    // SPEC 42.3: the standard spelling's first record as a full card (every sense), the others as rows
    (h.normCard && h.stems[0].rec ? cardHtml({ ...h.stems[0], hl: null }, 'v', 0, opts) : '') +
    (h.stems || []).slice(h.normCard && h.stems[0].rec ? 1 : 0).map((st) => { const x = partRow(st); return `<a class="fnrow part" href="${esc(entryHash(x.addr))}"><span class="seg" lang="ja">${esc(x.head)}</span>${x.reading ? ` <span class="kana" lang="ja">${esc(x.reading)}</span>` : ''}${x.gloss ? ` <span class="info">${esc(x.gloss)}</span>` : ''}</a>`; }).join('') +
    `<p class="lookup">${lookupLineHtml(v.form)}</p></div>`;
}

const ext = (href, text) => `<a href="${esc(href)}" target="_blank" rel="noopener">${text}</a>`;

export const SENT_LOADING = 'Loading sentences…';

/** Japanese text with the first occurrence of form wrapped in <mark> (no mark when absent). */
export function markForm(text, form) {
  const i = form ? text.indexOf(form) : -1;
  if (i < 0) return esc(text);
  return esc(text.slice(0, i)) + `<mark>${esc(form)}</mark>` + esc(text.slice(i + form.length));
}

/** One Tatoeba sentence (SPEC 13.4). */
export function sentenceHtml(s) {
  return `<li class="sent"><span class="ja" lang="ja">${markForm(s.ja, s.form)}</span>` +
    `<span class="en">${esc(s.en)}</span>` +
    `<a class="tatoeba" href="https://tatoeba.org/sentences/show/${encodeURIComponent(s.id)}" target="_blank" rel="noopener">Tatoeba #${esc(s.id)}</a></li>`;
}

/** The entry page (SPEC 10.2). d = entryData() from search/entry.js. */
export function entryHtml(d, opts = {}) {
  const { rec, pack, head } = d;
  const isWikt = pack === 'wikt', isName = pack === 'names';
  const tags = [];
  if (rec.c) tags.push('<span class="tag">common</span>');
  if (rec.j) tags.push(`<span class="tag g">N${esc(rec.j)}</span>`);
  if (isWikt) tags.push(rec.src === 'wj' ? '<span class="tag g">Japanese definition</span>' : '<span class="tag g">Wiktionary</span>');
  if (rec.src === 'nj') tags.push(`<span class="tag g">${esc(ADDITIONS_SOURCE)}</span>`); // SPEC 32.4
  if (!isWikt) {
    const seen = new Set();
    for (const s of rec.s || []) for (const m of s.m || []) {
      if (SLANG_CODES.has(m) && !seen.has(m)) { seen.add(m); tags.push(`<span class="tag s">${esc(label(MISC, m))}</span>`); }
    }
  }
  const reading = d.reading && d.reading !== head ? d.reading : '';
  const fu = reading ? furigana(head, reading) : null;
  let html = '<article class="entry">' +
    `<header class="entry-head">${reading && !fu ? `<div class="kana" lang="ja">${esc(reading)}</div>` : ''}` +
    `${d.romaji ? `<div class="romaji">${esc(d.romaji)}${d.reading ? ` <button type="button" class="say" data-say="${esc(d.reading)}" aria-label="Play the reading" title="Play the reading" hidden>${SAY_SVG}</button>` : ''}</div>` : ''}` +
    `${d.pitch ? `<div class="pitch">${pitchHtml(d.pitch.kana, d.pitch.values)}</div>` : ''}` +
    `<div class="entry-title"><h2 class="entry-word${fu ? ' fu' : ''}" lang="ja">${fu ? rubyHtml(fu, null, null) : esc(head)}</h2>${copyHtml(head)}` +
    `${starHtml(entryAddress(pack, rec, d.n || 0), firstGloss(rec), isFav(opts, entryAddress(pack, rec, d.n || 0)), 'entry-star', head)}</div>` +
    `${tags.length ? `<div class="tags">${tags.join('')}</div>` : ''}</header>`;
  const sec = (title, body) => `<section class="entry-sec"><h3>${title}</h3>${body}</section>`;
  if (!isWikt) {
    const others = [...(rec.k || []), ...(d.readings || rec.r || [])].filter((f) => f !== head && f !== reading);
    if (others.length) html += sec('Other forms', `<p lang="ja">${esc(others.join('、'))}</p>`);
  }
  if (isName) {
    if (rec.t && rec.t.length) html += sec('Name type', `<p>${esc(rec.t.map((t) => label(NAME_TYPE, t)).join(', '))}</p>`);
    html += sec('Translations', `<ol>${(rec.g || []).map((g) => `<li>${esc(g)}</li>`).join('')}</ol>`);
  } else {
    html += sec('Meanings', sensesHtml(rec, {}, isWikt, { allExamples: true }));
  }
  // SPEC 35.3: the words inside an expression
  if (d.parts && d.parts.length) html += sec(PARTS_HEAD, `<ul class="starts">${d.parts.map((pt) => { const x = partRow(pt); return `<li><a href="${esc(entryHash(x.addr))}"><span lang="ja">${esc(x.head)}</span>${x.reading ? ` <span class="kana" lang="ja">${esc(x.reading)}</span>` : ''}</a>${x.gloss ? ` <span class="info">${esc(x.gloss)}</span>` : ''}</li>`; }).join('')}</ul>`);
  if (d.ex && d.ex.s && d.ex.s.length) html += sec(`${EN_DEFS} (${d.ex.s.length})`, jaDefsList(d.ex, true)); // SPEC 35.7
  // SPEC 35.4: Japanese Wiktionary definitions of a JMdict word, open on the entry page
  if (d.jx && d.jx.s && d.jx.s.length) html += sec(`${JA_DEFS} (${d.jx.s.length}) <span class="tag g">${JA_DEFS_SOURCE}</span>`, jaDefsList(d.jx));
  if (d.sentences === null) html += sec('Sentences with this word', `<p class="dim">${SENT_LOADING}</p>`);
  else if (d.sentences && d.sentences.length) {
    html += sec(`Sentences with this word (${d.sentences.length})`, `<ol class="sents">${d.sentences.map(sentenceHtml).join('')}</ol>`);
  }
  if (d.kanji.length) html += sec('Kanji in this word', d.kanji.map((b) => kanjiBlockHtml(b.literal, b.data)).join(''));
  const wordRows = (list) => `<ul class="starts">${list.map((x) =>
    `<li><a href="${esc(entryHash(x))}"><span lang="ja">${esc(x.head)}</span>${x.reading ? ` <span class="kana" lang="ja">${esc(x.reading)}</span>` : ''}</a>` +
    `${x.gloss ? ` <span class="info">${esc(x.gloss)}</span>` : ''}</li>`).join('')}</ul>`;
  const base = d.written || head;
  if (d.startsWith.length) html += sec(`Words that start with <span lang="ja">${esc(base)}</span>`, wordRows(d.startsWith));
  if (d.endsWith && d.endsWith.length) html += sec(`Words that end with <span lang="ja">${esc(base)}</span>`, wordRows(d.endsWith));
  if (d.phrases && d.phrases.length) html += sec(`Phrases with <span lang="ja">${esc(base)}</span>`, wordRows(d.phrases));
  const links = [...lookupLinks(head), ext(`https://ja.wikipedia.org/w/index.php?search=${encodeURIComponent(head)}`, `Search Wikipedia for "${esc(head)}"`)];
  if (isWikt && rec.u) links.push(ext(rec.u, rec.src === 'wj' ? 'Open in Japanese Wiktionary' : 'Open in Wiktionary'));
  if (pack === 'words') links.push(ext(`https://jisho.org/search/${encodeURIComponent(head)}`, 'Look up on Jisho.org'));
  html += `<section class="entry-sec links"><h3>Links</h3><ul>${links.map((l) => `<li>${l}</li>`).join('')}</ul></section>`;
  return html + '</article>';
}

/** All groups of one search result as HTML (SPEC 4.4 "Did you mean" line before tier-3 near results). */
export function groupsHtml(groups, opts = {}) {
  return groups.map((g, gi) => {
    if (g.id === 'text') return textGroupHtml(g, gi, opts);
    const html = `<section class="group" data-group="${esc(g.id)}"><h2>${esc(g.title)} <span class="count">${g.total}</span></h2>`;
    return html + groupCardsHtml(g, gi, 0, opts) + '</section>';
  }).join('');
}

/**
 * Cards of group g from result index `from` on, then its "Show more" button when more results exist. SPEC 34.18:
 * "Show more" appends this part to the group already on the page (cards above it, and their open toggles, stay).
 */
export function groupCardsHtml(g, gi, from = 0, opts = {}) {
  const isNear = (h) => h.tier === 3 && h.via !== 'contains';
  let html = '';
  let nearShown = g.results.slice(0, from).some(isNear);
  g.results.forEach((h, ri) => {
    if (ri < from) return;
    if (isNear(h) && !nearShown) {
      html += '<div class="near">Did you mean</div>';
      nearShown = true;
    }
    html += cardHtml(h, gi, ri, opts);
  });
  if (g.total > g.results.length) html += `<button type="button" class="more" data-more="${esc(g.id)}">Show more</button>`;
  return html;
}

export const FAV_EMPTY = 'No favorites yet. Click the star on a word to keep it here.';

/**
 * Favorites view (SPEC 11). list: favorites newest first. removed: Set of "w	r	p" keys clicked off during this
 * visit; those rows stay, greyed, with an outlined star, so a second click restores them.
 */
export function favoritesHtml(list, removed = new Set()) {
  const key = (f) => `${f.w}	${f.r}	${f.p}${f.n > 0 ? `	${f.n}` : ''}`; // SPEC 34.12
  const active = list.filter((f) => !removed.has(key(f))).length;
  let html = `<div class="fav-head"><h2>Favorites (${active})</h2>` +
    `<button type="button" class="copy" data-act="copy-favorites"${active ? '' : ' disabled'}>Copy list</button>` +
    '<span class="copied" role="status"></span></div>';
  if (!list.length) return html + `<p class="empty">${esc(FAV_EMPTY)}</p>`;
  html += '<ul class="favs">';
  for (const f of list) {
    const off = removed.has(key(f));
    html += `<li class="fav${off ? ' removed' : ''}" data-t="${esc(f.t || 0)}">` +
      `<a href="${esc(entryHash(f))}" lang="ja" class="fav-word">${esc(f.h || f.w)}</a>` +
      `${f.r && f.r !== (f.h || f.w) ? ` <span class="kana" lang="ja">${esc(f.r)}</span>` : ''}` +
      `${f.g ? ` <span class="info">${esc(f.g)}</span>` : ''}` +
      starHtml(f, f.g, !off, 'fav-star', f.h) + '</li>';
  }
  return html + '</ul>';
}

const PACK_WORDS = { words: 'words', names: 'names', wikt: 'Wiktionary', sent: 'sentences', kanji: 'kanji', vocab: 'word list' };

/**
 * The update bar under the search row (SPEC 15). state:
 * { kind: 'offer', text } | { kind: 'progress', pack, pct } | { kind: 'done', text } | { kind: 'failed', text }
 */
export function updateBarHtml(state) {
  const btn = (act, label) => `<button type="button" data-update="${act}">${label}</button>`;
  switch (state.kind) {
    case 'offer':
      return `<span class="msg">${esc(state.text)}</span>${btn('download', 'Download')}${btn('notnow', 'Not now')}${btn('never', 'Never ask')}`;
    case 'progress':
      return `<span class="msg">Downloading dictionary data: ${esc(PACK_WORDS[state.pack] || state.pack)} ${esc(state.pct)}%</span>${btn('cancel', 'Cancel')}`;
    case 'done':
      return `<span class="msg">${esc(state.text)}</span>${btn('close', 'Close')}`;
    case 'failed':
      return `<span class="msg">${esc(state.text)}</span>${btn('retry', 'Try again')}${btn('close', 'Close')}`;
  }
  return '';
}

/**
 * "Words in this text" (SPEC 17.4): line 1 = the text with a chip per word (unknown runs dim, separators kept),
 * then one item per distinct record in text order: a compact row for function words, else the normal card plus
 * the deinflection note and "N other entries for <segment>".
 * SPEC 29: under line 1, one row of chips per other way to split; a word only such a row uses sits in the list where
 * it starts in the text (class "alt"), under the small label "Other split: <pieces>" (once per run of such words).
 */
export const ALT_HEAD = 'Other ways to split:';
/** SPEC 40.2: one colour per other split (4 colours, then they repeat); none of them is the green of the main split. */
export const ALT_COLOURS = 4;
const altCls = (i) => `ac${(i || 0) % ALT_COLOURS}`;
export const ALT_WORDS_HEAD = 'Other split:';
export function textGroupHtml(g, gi, opts = {}) {
  const words = g.wordCount || g.results.length;
  let html = `<section class="group textgroup" data-group="text"><h2>${esc(g.title)} <span class="count">${words}</span></h2>`;
  const chips = (list) => list.map((x) => {
    if (x.kind === 'word') return `<button type="button" class="chip${g.results[x.item] && g.results[x.item].pack === 'vocab' ? ' unk' : ''}" data-item="${x.item}">${esc(x.text)}</button>`;
    // SPEC 32.2: a kanji that matches no word is a chip to its kanji row
    if (x.kind === 'unknown' && x.item !== undefined) return `<button type="button" class="chip unk" data-item="${x.item}">${esc(x.text)}</button>`;
    if (x.kind === 'unknown') return `<span class="unk">${esc(x.text)}</span>`;
    return esc(x.text); // separators, and text after the first 60 words
  }).join('');
  html += '<p class="textline" lang="ja">' + chips(g.segments || []) + '</p>';
  if (g.alts && g.alts.length) {
    html += `<div class="altsplits"><p class="althead">${ALT_HEAD}</p>` + g.alts.map((a, ai) =>
      `<p class="altline ${altCls(ai)}"><span lang="ja">` +
      a.chips.map((x) => `<button type="button" class="chip" data-item="${x.item}">${esc(x.text)}</button>`).join('') +
      `</span> <span class="instead">instead of <span lang="ja">${esc(a.instead.join(' / '))}</span></span></p>`).join('') + '</div>';
  }
  // SPEC 32.3: a kana reading given in brackets, as chips of its words
  for (const rd of g.readings || []) html += `<p class="readline">${esc(READING_LINE)} <span lang="ja">${chips(rd.chips)}</span></p>`;
  for (const n of g.notes || (g.note ? [g.note] : [])) html += `<p class="textnote">${esc(n)}</p>`;
  // SPEC 37.3: the pieces nothing knows, each with its lookup links (small)
  const lost = lookupWords(g.segments || []);
  for (const w of lost) html += `<p class="textnote lookup">Not found: <span lang="ja">${esc(w)}</span>. ${lookupLineHtml(w)}</p>`;
  g.results.forEach((h, i) => {
    if (h.altHead) html += `<p class="altsub ${altCls(h.altIdx)}">${ALT_WORDS_HEAD} <span lang="ja">${esc(h.altHead)}</span></p>`;
    if (h.readingHead) html += `<p class="altsub">${esc(h.readingHead)}</p>`;
    html += `<div class="titem${h.alt ? ' alt ' + altCls(h.altIdx) : ''}${h.fromReading ? ' reading' : ''}" id="t-${i}">`;
    if (h.pack === 'kanji') html += kanjiRowHtml(h);
    else if (h.pack === 'vocab') html += vocabRowHtml(h, opts);
    else if (h.fn) html += functionRowHtml(h);
    else {
      html += cardHtml(h, gi, i, opts);
      if (h.others > 0) {
        for (const st of h.stems || []) html += stemRowHtml(st); // SPEC 35.9
        html += `<p class="others"><a href="#q=${encodeURIComponent(h.segment)}">${h.others} other entr${h.others === 1 ? 'y' : 'ies'} for <span lang="ja">${esc(h.segment)}</span></a></p>`;
      }
    }
    html += '</div>';
  });
  // SPEC 34.13: the words after the first 60 come on request
  if (g.moreWords > 0) html += `<button type="button" class="more" data-textmore="1">${esc(TEXT_MORE_BUTTON)} (${g.moreWords})</button>`;
  return html + '</section>';
}
export const TEXT_MORE_BUTTON = 'Show more words';

/**
 * SPEC 37.3 / 39.8: the pieces of line 1 that get a "Not found: X. Try to search on ..." line, at most 5: every unknown
 * piece of 2 or more characters, and every run of 2 or more neighbouring one-kanji words (穀 + 米: mostly a compound we lack).
 */
export function lookupWords(segments) {
  const out = segments.filter((x) => x.kind === 'unknown' && Array.from(x.text).length >= 2).map((x) => x.text);
  let run = '';
  for (const x of [...segments, { kind: 'end', text: '' }]) {
    if (x.kind === 'word' && /^\p{Script=Han}$/u.test(x.text)) { run += x.text; continue; }
    if (Array.from(run).length >= 2) out.push(run);
    run = '';
  }
  return [...new Set(out)].slice(0, 5);
}

export const READING_LINE = 'Reading given in the text:';

/**
 * SPEC 32.2: row of a kanji that matches no word: the kanji, its meanings and its on / kun readings (KANJIDIC).
 * It links to a search for the kanji alone (SPEC 28.2: the words that hold it).
 */
export function kanjiRowHtml(h) {
  const d = h.kd || {};
  const rd = [];
  if (d.on && d.on.length) rd.push(`On <span lang="ja">${esc(d.on.join('、'))}</span>`);
  if (d.kun && d.kun.length) rd.push(`Kun <span lang="ja">${esc(d.kun.join('、'))}</span>`);
  return `<a class="fnrow krow" href="#q=${encodeURIComponent(h.kanji)}"><span class="seg" lang="ja">${esc(h.kanji)}</span>` +
    ' <span class="pos">kanji</span>' +
    `${d.m && d.m.length ? ` <span class="info">${esc(d.m.join(', '))}</span>` : ''}` +
    `${rd.length ? ` <span class="kread">${rd.join(' · ')}</span>` : ''}</a>`;
}

/** Compact row for a function word: segment, reading, part of speech in full words, first gloss; links to the entry. */
export function functionRowHtml(h) {
  const rec = h.rec;
  const reading = (rec.r || [])[0] || '';
  const pos = ((rec.s && rec.s[0] && rec.s[0].p) || []).map((x) => label(POS, x)).join(' · ');
  const gloss = rec.s && rec.s[0] && rec.s[0].g ? rec.s[0].g[0] : '';
  const href = entryHash(entryAddress(h.pack, rec, h.n || 0));
  return `<a class="fnrow" href="${esc(href)}"><span class="seg" lang="ja">${esc(h.segment)}</span>` +
    `${reading && reading !== h.segment ? ` <span class="kana" lang="ja">${esc(reading)}</span>` : ''}` +
    `${pos ? ` <span class="pos">${esc(pos)}</span>` : ''}${gloss ? ` <span class="info">${esc(gloss)}</span>` : ''}</a>`;
}

/**
 * The yellow bar (SPEC 21.2, 21.3): "Did you mean:" (or "No exact match for ... Did you mean:" when no group has a
 * tier-0 / tier-1 hit) and one chip per suggestion showing ONLY the spelling in the typed script (no headword, 21.3);
 * title = reason label. Empty string when there are no suggestions (no bar).
 */
export function suggestionBarHtml(r) {
  const list = (r && r.suggestions) || [];
  if (!list.length) return '';
  const lead = r.anyExact ? 'Did you mean:' : 'No exact match. Did you mean:'; // short: the typed text is in the search box
  return `<span class="dymtext">${esc(lead)}</span>` + list.map((x) => {
    const ja = x.side === 'ja' && /[^\x00-\x7f]/.test(x.chip); // a kana chip
    return `<button type="button" class="sugg" data-q="${esc(x.chip)}"${x.label ? ` title="${esc(x.label)}"` : ''}>` +
      `<span${ja ? ' lang="ja"' : ''}>${esc(x.chip)}</span></button>`;
  }).join('');
}

/**
 * Where to scroll so that an element (viewport rectangle top..bottom) ends fully visible below the sticky area
 * (bottom edge `sticky`), 8 px under it. null = it is already fully visible there: do not scroll.
 */
export function scrollTargetY({ scrollY, top, bottom, sticky, viewport }) {
  if (top >= sticky && bottom <= viewport) return null;
  return Math.max(0, Math.round(scrollY + top - sticky - 8));
}
