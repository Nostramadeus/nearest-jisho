// Deinflection (SPEC 4.8): inflected form -> base-form candidates, up to 3 chained rules (SPEC 34.9).
// A candidate is only a hit when a words-pack record has that form AND a POS matching `type` (see posBits).

export const T = {
  INIT: 1,     // the typed word itself (any rule may apply)
  V1: 2,       // ichidan verb (also forms that conjugate like one: -rareru, -saseru, -te iru ...)
  V5: 4,       // godan verb (v5*)
  VK: 8,       // kuru
  VS: 16,      // suru (vs-i, vs-s)
  VZ: 32,      // zuru
  ADJ: 64,     // i-adjective (also -tai, -nai forms)
  V5KS: 128,   // iku / yuku (v5k-s)
  V5ARU: 256, // kudasaru, nasaru ... (v5aru)
  ADJNA: 512,  // na-adjective (adj-na): stem suffixes -ge, -sa, -sou, -sugiru, -rashii (SPEC 32.6)
  N: 1024,     // noun: -ppoi, -rashii (SPEC 32.6)
  VSN: 2048,   // noun that takes する (JMdict "vs"): 勉強した -> 勉強 (SPEC 34.5)
  V1S: 4096,   // kureru (v1-s): imperative くれ (SPEC 34.1)
};
const ALL = 0x7fffffff;
/** Noun tags for the noun + -ppoi / -rashii rules (SPEC 32.6). */
const NOUN_POS = new Set(['n', 'n-adv', 'n-t', 'n-pr', 'n-suf']);

/** POS tag -> type bits. */
export function posBits(tag) {
  if (tag === 'v1') return T.V1;
  if (tag === 'v1-s') return T.V1 | T.V1S;
  if (tag === 'vs') return T.VSN;
  if (tag === 'v5k-s') return T.V5 | T.V5KS;
  if (tag === 'v5aru') return T.V5 | T.V5ARU;
  if (tag.startsWith('v5')) return T.V5;
  if (tag === 'vk') return T.VK;
  if (tag === 'vs-i' || tag === 'vs-s') return T.VS;
  if (tag === 'vz') return T.VZ;
  if (tag === 'adj-i' || tag === 'adj-ix') return T.ADJ;
  if (tag === 'adj-na') return T.ADJNA;
  if (NOUN_POS.has(tag)) return T.N;
  return 0;
}

/** SPEC 41.1: label of an i-adjective cut short with っ (寒っ, うまっ). */
export const ADJ_CUT = 'exclamation (stem + っ)';
const N = {
  polite: 'polite', politePast: 'polite past', politeNeg: 'polite negative', politePastNeg: 'polite past negative',
  politeVol: 'polite volitional', te: 'te-form', past: 'past', neg: 'negative', negPast: 'negative past',
  negTe: 'negative te-form', zu: 'classical negative (-zu)',
  // SPEC 34.10: irrealis + ん is the negative (知らん) or the literary volitional (戦わん, あらんことを)
  negN: "negative (-n) or literary volitional (-n, 'will / let us')", volN: "literary volitional (-n, 'will / let us')", nu: 'classical negative (-nu)', ba: 'conditional (-ba)', tara: 'conditional (-tara)',
  tari: 'listing (-tari)', potential: 'potential', passive: 'passive', potPass: 'potential or passive',
  causative: 'causative', causPass: 'causative-passive', vol: 'volitional', imp: 'imperative', tai: 'want (-tai)',
  taiNeg: 'negative want (-takunai)', taiPast: 'past want (-takatta)', prog: 'progressive (-te iru)',
  chau: 'completed (-chau)', sugiru: 'too much (-sugiru)', nasai: 'command (-nasai)', adv: 'adverb (-ku)',
  sa: 'noun (-sa)', sou: 'looks like (-sou)',
  adjStem: 'adjective stem', // SPEC 32.1: 悩まし = 悩ましい without its い
  kuNaru: 'become (-ku naru)', // SPEC 32.4: くちくなる = くちい + なる
  nagara: 'while (-nagara)', tsutsu: 'while (-tsutsu)', tagaru: 'wants (-tagaru)', // SPEC 32.8
  // SPEC 34.2: conditionals and connectives
  temo: 'even if (-te mo)', naide: 'without doing (-naide)', cha: 'te + wa (-cha)',
  // SPEC 34.6: spoken contractions
  toku: 'do in advance (-toku = -te oku)', chimau: 'completed (-chimau = -te shimau)', teku: 'go on doing (-te ku = -te iku)',
  nakya: 'must (-nakya)', nakucha: 'must (-nakucha)', ee: 'colloquial (-ee)',
  // SPEC 34.9: masu-stem compounds
  nikui: 'hard to (-nikui)', yasui: 'easy to (-yasui)', ppanashi: 'left as it is (-ppanashi)',
  // SPEC 41: spoken, rough, old and Kansai forms
  adjCut: ADJ_CUT, yagaru: 'rude (-yagaru)', zaru: 'cannot help but (-zaru wo enai)',
  neba: 'if not / must (-neba)', mai: "won't / probably not (-mai)", kka: "shall we? (-kka = -ou ka)",
  hen: 'negative, Kansai (-hen)', henPast: 'negative past, Kansai (-hen katta)', mouta: 'completed, Kansai (-te mouta = -te shimatta)',
};
/**
 * Stem suffixes (SPEC 32.6): each has its own label, and the note names the base word + the label
 * (うろんげ is 胡乱 + -ge: seeming, looking) instead of "the ... form of".
 */
export const STEM = {
  ge: '-ge: seeming, looking',
  sa: '-sa: the degree of it (noun)',
  sou: '-sou: looks like',
  sugiru: '-sugiru: too much',
  rashii: '-rashii: seems, typical of',
  mi: '-mi: the quality of it (noun)',
  garu: '-garu: shows signs of feeling',
  ppoi: '-ppoi: -ish, like',
};
const STEM_LABELS = new Set(Object.values(STEM));
export const isStemLabel = (name) => STEM_LABELS.has(name);
/** SPEC 35.2: a word typed twice (にじりにじり = 躙る, あえぎあえぎ = 喘ぐ, ぴくりぴくり = ぴくり). */
export const REDUP = 'repeated form';
/** SPEC 35.8: note of an attested doubling, and label of one that no dictionary or text of ours has. */
export const REDUP_NOTE = (base, word = false) => `${word ? '' : 'stem of '}${base} written twice: doing it again and again (a pattern, not a dictionary entry)`;
export const REDUP_UNKNOWN = (base, word = false) => `Not found in our dictionaries. Possibly ${base}${word ? '' : "'s stem"} written twice (doing it again and again)`;
/** SPEC 35.6: an idiom typed without its particle を or が (ゴマすって = 胡麻を擂る). */
export const leftOutLabel = (particle) => `${particle} left out`;
const LEFT_OUT_RE = /^[をが] left out$/;
export const isLeftOutLabel = (name) => LEFT_OUT_RE.test(String(name));
/**
 * SPEC 35: a "derived" match (stem suffix, repeated form, particle left out): ranked after every own entry of the
 * typed text, in search (sub 2.5) and in the text splitter (never wins over a true match).
 */
export const isDerivedLabel = (name) => STEM_LABELS.has(name) || name === REDUP || isLeftOutLabel(name);

const RULES = []; // [from, to, cin, cout, name]
const ARU = new Set(['ある', '有る', '在る']);
function r(from, to, cin, cout, name) { RULES.push([from, to, cin, cout, name]); }

// Forms built on the masu stem (i-stem), shared by every verb class.
function stemForms(stem, to, cout) {
  r(stem + 'ます', to, T.INIT, cout, N.polite);
  r(stem + 'ました', to, T.INIT, cout, N.politePast);
  r(stem + 'ません', to, T.INIT, cout, N.politeNeg);
  r(stem + 'ませんでした', to, T.INIT, cout, N.politePastNeg);
  r(stem + 'ましょう', to, T.INIT, cout, N.politeVol);
  r(stem + 'たい', to, T.INIT | T.ADJ, cout, N.tai);
  r(stem + 'たくない', to, T.INIT | T.ADJ, cout, N.taiNeg);
  r(stem + 'たかった', to, T.INIT, cout, N.taiPast);
  r(stem + 'すぎる', to, T.V1, cout, N.sugiru);
  r(stem + '過ぎる', to, T.V1, cout, N.sugiru); // SPEC 35.5
  r(stem + 'すぎ', to, T.INIT, cout, STEM.sugiru); // SPEC 35.5: the noun すぎ / 過ぎ (ふかしすぎ = 吹かす)
  r(stem + '過ぎ', to, T.INIT, cout, STEM.sugiru);
  if (cout === T.V1 || cout === T.V5) r(stem + 'げ', to, T.INIT, cout, STEM.ge); // SPEC 35.1: ありげ = ある, 心得げ = 心得る (guard in deinflect)
  r(stem + 'なさい', to, T.INIT, cout, N.nasai);
  r(stem + 'ながら', to, T.INIT, cout, N.nagara); // SPEC 32.8
  r(stem + 'つつ', to, T.INIT, cout, N.tsutsu);
  r(stem + 'たがる', to, T.V5, cout, N.tagaru);
  r(stem + 'そう', to, T.INIT, cout, N.sou);
  r(stem + 'そうな', to, T.INIT, cout, N.sou); // SPEC 34.9: 壊れそうな
  r(stem + 'そうに', to, T.INIT, cout, N.sou);
  r(stem + 'にくい', to, T.INIT | T.ADJ, cout, N.nikui);
  r(stem + 'やすい', to, T.INIT | T.ADJ, cout, N.yasui);
  r(stem + 'っぱなし', to, T.INIT, cout, N.ppanashi);
  r(stem + 'やがる', to, T.V5, cout, N.yagaru); // SPEC 41.2: 食べやがって
}
// Forms built on the te-form / ta-form.
function teForms(te, ta, to, cout) {
  r(te, to, T.INIT, cout, N.te);
  r(ta, to, T.INIT, cout, N.past);
  r(ta + 'ら', to, T.INIT, cout, N.tara);
  r(ta + 'り', to, T.INIT, cout, N.tari);
  r(te + 'いる', to, T.V1, cout, N.prog);
  r(te + 'る', to, T.V1, cout, N.prog);
  const chau = te.endsWith('で') ? te.slice(0, -1) + 'じゃう' : te.slice(0, -1) + 'ちゃう';
  r(chau, to, T.V5, cout, N.chau);
  // SPEC 34.2 / 34.6: te + mo, te + wa (ちゃ / じゃ), spoken -toku, -chimau, -te ku
  const voiced = te.endsWith('で');
  const t0 = te.slice(0, -1);
  r(te + 'も', to, T.INIT, cout, N.temo);
  r(t0 + (voiced ? 'じゃ' : 'ちゃ'), to, T.INIT, cout, N.cha);
  r(t0 + (voiced ? 'どく' : 'とく'), to, T.V5, cout, N.toku);
  r(t0 + (voiced ? 'じまう' : 'ちまう'), to, T.V5, cout, N.chimau);
  r(te + 'く', to, T.V5 | T.V5KS, cout, N.teku);
  r(te + 'もうた', to, T.INIT, cout, N.mouta); // SPEC 41.5: やらかしてもうた
  r(te + 'もた', to, T.INIT, cout, N.mouta);
}
// Forms built on the negative stem (a-stem).
function negForms(a, to, cout) {
  r(a + 'ない', to, T.INIT | T.ADJ, cout, N.neg);
  r(a + 'なかった', to, T.INIT, cout, N.negPast);
  r(a + 'なくて', to, T.INIT, cout, N.negTe);
  r(a + 'ないで', to, T.INIT, cout, N.naide); // SPEC 34.2
  r(a + 'なきゃ', to, T.INIT, cout, N.nakya); // SPEC 34.6
  r(a + 'なくちゃ', to, T.INIT, cout, N.nakucha);
  // SPEC 41.2 / 41.3 / 41.5
  r(a + 'ざるを得ない', to, T.INIT | T.ADJ, cout, N.zaru);
  r(a + 'ざるをえない', to, T.INIT | T.ADJ, cout, N.zaru);
  r(a + 'ねば', to, T.INIT, cout, N.neba);
  r(a + 'へん', to, T.INIT, cout, N.hen);
  r(a + 'へんかった', to, T.INIT, cout, N.henPast);
}

// Ichidan
stemForms('', 'る', T.V1);
teForms('て', 'た', 'る', T.V1);
negForms('', 'る', T.V1);
r('ず', 'る', T.INIT, T.V1, N.zu);
r('ん', 'る', T.INIT, T.V1, N.negN); // SPEC 28.3: 食べん, 見ん
r('ぬ', 'る', T.INIT, T.V1, N.nu);
r('れば', 'る', T.INIT, T.V1, N.ba);
r('られる', 'る', T.V1, T.V1, N.potPass);
r('れる', 'る', T.V1, T.V1, N.potential);
r('させる', 'る', T.V1, T.V1, N.causative);
r('させられる', 'る', T.V1, T.V1, N.causPass);
r('よう', 'る', T.INIT, T.V1, N.vol);
r('ろ', 'る', T.INIT, T.V1, N.imp);
r('よ', 'る', T.INIT, T.V1, N.imp);
r('れ', 'れる', T.INIT, T.V1S, N.imp); // SPEC 34.1: くれる -> くれ
r('るまい', 'る', T.INIT, T.V1, N.mai); // SPEC 41.3: 食べるまい, 食べまい
r('まい', 'る', T.INIT, T.V1, N.mai);
r('よっか', 'る', T.INIT, T.V1, N.kka); // SPEC 41.4: 食べよっか
r('ひん', 'る', T.INIT, T.V1, N.hen); // SPEC 41.5: 見ひん

// Godan: [u, i, a, e, o, te, ta]
const GODAN = [
  ['う', 'い', 'わ', 'え', 'お', 'って', 'った'],
  ['く', 'き', 'か', 'け', 'こ', 'いて', 'いた'],
  ['ぐ', 'ぎ', 'が', 'げ', 'ご', 'いで', 'いだ'],
  ['す', 'し', 'さ', 'せ', 'そ', 'して', 'した'],
  ['つ', 'ち', 'た', 'て', 'と', 'って', 'った'],
  ['ぬ', 'に', 'な', 'ね', 'の', 'んで', 'んだ'],
  ['ぶ', 'び', 'ば', 'べ', 'ぼ', 'んで', 'んだ'],
  ['む', 'み', 'ま', 'め', 'も', 'んで', 'んだ'],
  ['る', 'り', 'ら', 'れ', 'ろ', 'って', 'った'],
];
for (const [u, i, a, e, o, te, ta] of GODAN) {
  stemForms(i, u, T.V5);
  teForms(te, ta, u, T.V5);
  negForms(a, u, T.V5);
  r(a + 'ず', u, T.INIT, T.V5, N.zu);
  r(a + 'ん', u, T.INIT, T.V5, N.negN); // SPEC 28.3: 覆さん, 知らん
  r(a + 'ぬ', u, T.INIT, T.V5, N.nu);
  r(e + 'ば', u, T.INIT, T.V5, N.ba);
  r(e + 'る', u, T.V1, T.V5, N.potential);
  r(a + 'れる', u, T.V1, T.V5, N.passive);
  r(a + 'せる', u, T.V1, T.V5, N.causative);
  r(a + 'せられる', u, T.V1, T.V5, N.causPass);
  if (u !== 'す') r(a + 'される', u, T.V1, T.V5, N.causPass);
  r(o + 'う', u, T.INIT, T.V5, N.vol);
  r(e, u, T.INIT, T.V5, N.imp);
  r(u + 'まい', u, T.INIT, T.V5, N.mai); // SPEC 41.3: 行くまい
  r(o + 'っか', u, T.INIT, T.V5, N.kka); // SPEC 41.4: 行こっか
  r(e + 'へん', u, T.INIT, T.V5, N.hen); // SPEC 41.5: 行けへん (Kansai, = 行かへん)
}
// iku / yuku: itte, itta
teForms('って', 'った', 'く', T.V5KS);
// kudasaru, nasaru, irassharu, gozaru, ossharu: i-stem and imperative in -i
stemForms('い', 'る', T.V5ARU);
r('い', 'る', T.INIT, T.V5ARU, N.imp);

// kuru (kana and kanji)
for (const [ki, ko, ku, base] of [['き', 'こ', 'く', 'くる'], ['来', '来', '来', '来る']]) {
  stemForms(ki, base, T.VK);
  teForms(ki + 'て', ki + 'た', base, T.VK);
  negForms(ko, base, T.VK);
  r(ko + 'ず', base, T.INIT, T.VK, N.zu);
  r(ko + 'ん', base, T.INIT, T.VK, N.negN);
  r(ko + 'ぬ', base, T.INIT, T.VK, N.nu);
  r(ku + 'れば', base, T.INIT, T.VK, N.ba);
  r(ko + 'られる', base, T.V1, T.VK, N.potPass);
  r(ko + 'れる', base, T.V1, T.VK, N.potential);
  r(ko + 'させる', base, T.V1, T.VK, N.causative);
  r(ko + 'させられる', base, T.V1, T.VK, N.causPass);
  r(ko + 'よう', base, T.INIT, T.VK, N.vol);
  r(ko + 'い', base, T.INIT, T.VK, N.imp);
  // SPEC 41: kuru
  r(ko + 'ざるを得ない', base, T.INIT | T.ADJ, T.VK, N.zaru);
  r(ko + 'ねば', base, T.INIT, T.VK, N.neba);
  r(ku + 'るまい', base, T.INIT, T.VK, N.mai);
  r(ko + 'まい', base, T.INIT, T.VK, N.mai);
  r(ko + 'よっか', base, T.INIT, T.VK, N.kka);
}
for (const h of ['こおへん', 'けえへん', 'きいひん', 'こーへん', 'けーへん']) r(h, 'くる', T.INIT, T.VK, N.hen); // SPEC 41.5

// suru
stemForms('し', 'する', T.VS);
teForms('して', 'した', 'する', T.VS);
negForms('し', 'する', T.VS);
r('せず', 'する', T.INIT, T.VS, N.zu);
r('せん', 'する', T.INIT, T.VS, N.negN);
r('せぬ', 'する', T.INIT, T.VS, N.nu);
r('すれば', 'する', T.INIT, T.VS, N.ba);
r('される', 'する', T.V1, T.VS, N.passive);
r('させる', 'する', T.V1, T.VS, N.causative);
r('させられる', 'する', T.V1, T.VS, N.causPass);
r('しよう', 'する', T.INIT, T.VS, N.vol);
r('しろ', 'する', T.INIT, T.VS, N.imp);
r('せよ', 'する', T.INIT, T.VS, N.imp);
// SPEC 41: suru
r('せざるを得ない', 'する', T.INIT | T.ADJ, T.VS, N.zaru);
r('せざるをえない', 'する', T.INIT | T.ADJ, T.VS, N.zaru);
r('せねば', 'する', T.INIT, T.VS, N.neba);
for (const m of ['するまい', 'すまい']) r(m, 'する', T.INIT, T.VS, N.mai);
r('しよっか', 'する', T.INIT, T.VS, N.kka);
for (const h of ['せえへん', 'しいひん', 'しやへん']) r(h, 'する', T.INIT, T.VS, N.hen);

// zuru
stemForms('じ', 'ずる', T.VZ);
teForms('じて', 'じた', 'ずる', T.VZ);
negForms('じ', 'ずる', T.VZ);
r('ずれば', 'ずる', T.INIT, T.VZ, N.ba);
r('じられる', 'ずる', T.V1, T.VZ, N.potPass);
r('じさせる', 'ずる', T.V1, T.VZ, N.causative);
r('じよう', 'ずる', T.INIT, T.VZ, N.vol);
r('じろ', 'ずる', T.INIT, T.VZ, N.imp);

// i-adjectives
r('く', 'い', T.INIT, T.ADJ, N.adv);
r('くて', 'い', T.INIT, T.ADJ, N.te);
r('かった', 'い', T.INIT, T.ADJ, N.past);
r('くない', 'い', T.INIT | T.ADJ, T.ADJ, N.neg);
r('くなかった', 'い', T.INIT, T.ADJ, N.negPast);
r('ければ', 'い', T.INIT, T.ADJ, N.ba);
r('かったら', 'い', T.INIT, T.ADJ, N.tara); // SPEC 34.2: 高かったら; with ない / たい: 食べなかったら, 行きたかったら
r('かったり', 'い', T.INIT, T.ADJ, N.tari);
r('くても', 'い', T.INIT, T.ADJ, N.temo); // 食べなくても
r('そうな', 'い', T.INIT, T.ADJ, N.sou); // SPEC 34.9: 嬉しそうに
r('そうに', 'い', T.INIT, T.ADJ, N.sou);
// SPEC 34.6: ai / oi -> ee (すげえ, うるせー, 知らねー = 知らない, 行きてえ = 行きたい)
for (const [a, o, e] of [['か', 'こ', 'け'], ['が', 'ご', 'げ'], ['さ', 'そ', 'せ'], ['ざ', 'ぞ', 'ぜ'], ['た', 'と', 'て'], ['だ', 'ど', 'で'],
  ['な', 'の', 'ね'], ['ば', 'ぼ', 'べ'], ['ぱ', 'ぽ', 'ぺ'], ['ま', 'も', 'め'], ['ら', 'ろ', 'れ'], ['わ', 'を', 'え']]) {
  for (const tail of ['え', 'ー']) {
    r(e + tail, a + 'い', T.INIT, T.ADJ, N.ee);
    if (o !== 'を') r(e + tail, o + 'い', T.INIT, T.ADJ, N.ee);
  }
}
r('さ', 'い', T.INIT, T.ADJ, N.sa);
r('っ', 'い', T.INIT, T.ADJ, N.adjCut); // SPEC 41.1: 寒っ, うまっ (guard in deinflect: a stem of 1+ characters)
r('そう', 'い', T.INIT, T.ADJ, N.sou);
r('すぎる', 'い', T.V1, T.ADJ, N.sugiru);
r('くなる', 'い', T.V5, T.ADJ, N.kuNaru); // SPEC 32.4: くちくなった
r('し', 'しい', T.INIT, T.ADJ, N.adjStem); // SPEC 32.1: 悩まし (needs a stem: see deinflect)
// SPEC 32.6: stem suffixes. i-adjective stem + げ / み / がる (さ, そう, すぎる above)
r('げ', 'い', T.INIT, T.ADJ, STEM.ge);
r('さげ', 'い', T.INIT, T.ADJ, STEM.ge); // SPEC 35.1: なさげ = ない, よさげ = よい
r('み', 'い', T.INIT, T.ADJ, STEM.mi);
r('がる', 'い', T.V5, T.ADJ, STEM.garu);
// SPEC 35.5: i-adjective stem + すぎ / 過ぎ (the noun) and 過ぎる
r('すぎ', 'い', T.INIT, T.ADJ, STEM.sugiru);
r('過ぎ', 'い', T.INIT, T.ADJ, STEM.sugiru);
r('過ぎる', 'い', T.V1, T.ADJ, N.sugiru);
// na-adjective + げ / さ / そう / すぎる / らしい
r('げ', '', T.INIT, T.ADJNA, STEM.ge);
r('げ', '', T.INIT, T.N | T.VSN, STEM.ge); // SPEC 35.1: noun + げ (思案げ = 思案); guard in deinflect
r('さ', '', T.INIT, T.ADJNA, STEM.sa);
r('そう', '', T.INIT, T.ADJNA, STEM.sou);
r('すぎる', '', T.V1, T.ADJNA, STEM.sugiru);
r('過ぎる', '', T.V1, T.ADJNA, STEM.sugiru); // SPEC 35.5: 真面目すぎ, 真面目過ぎる
r('すぎ', '', T.INIT, T.ADJNA, STEM.sugiru);
r('過ぎ', '', T.INIT, T.ADJNA, STEM.sugiru);
r('らしい', '', T.INIT | T.ADJ, T.ADJNA, STEM.rashii);
// noun + っぽい / らしい
r('っぽい', '', T.INIT | T.ADJ, T.N, STEM.ppoi);
r('らしい', '', T.INIT | T.ADJ, T.N, STEM.rashii);

// index rules by the last character of `from`
const BY_LAST = new Map();
for (const rule of RULES) {
  const last = rule[0].slice(-1);
  if (!BY_LAST.has(last)) BY_LAST.set(last, []);
  BY_LAST.get(last).push(rule);
}

export const RULE_COUNT = RULES.length;

/**
 * Base-form candidates of `word` (hiragana or kanji+kana).
 * Returns [{ form, type, via: [rule names, base first], suru? }], at most 3 chained rules, original word excluded.
 * suru: the form is a noun that takes する (type VSN); the note names it as <noun>する.
 */
export function deinflect(word, maxDepth = 3) {
  const out = rules(word, maxDepth);
  for (const c of redupCandidates(word, maxDepth)) out.push(c); // SPEC 35.2
  return out;
}

const PARTICLE_STEM = new Set(Array.from('はもとがをにでへやのか'));
const NEW41 = new Set([N.mai, N.kka, N.neba, N.hen, N.henPast, N.yagaru, N.zaru, N.mouta]);
const allKanaStr = (x) => /^[ぁ-ゖァ-ヺー]+$/.test(x);
/** SPEC 35.1: -げ on a noun or a verb stem needs at least 2 characters before げ (逃げ is never 煮る + -ge). */
const GE_GUARD = T.N | T.VSN | T.V1 | T.V5;

/**
 * Masu-stem -> dictionary forms (SPEC 35.2): godan i-row -> u-row (にじり -> にじる), ichidan + る (見せ -> 見せる),
 * suru (勉強し -> 勉強する). [{ form, type }]
 */
export function masuBases(x) {
  const last = x.slice(-1), stem = x.slice(0, -1);
  const out = [];
  if (!stem) return out;
  for (const row of GODAN) if (row[1] === last) out.push({ form: stem + row[0], type: T.V5 });
  out.push({ form: x + 'る', type: T.V1 });
  if (last === 'し') out.push({ form: stem + 'する', type: T.VS });
  return out;
}
/** The masu stem of a base form of `type` (inverse of masuBases), or null. */
export function masuOf(base, type) {
  if (type & T.V5) {
    const row = GODAN.find((g) => g[0] === base.slice(-1));
    return row ? base.slice(0, -1) + row[1] : null;
  }
  if ((type & T.V1) && base.endsWith('る')) return base.slice(0, -1);
  if ((type & T.VS) && base.endsWith('する')) return base.slice(0, -2) + 'し';
  return null;
}
export const REDUP_MIN = 2; // characters of the repeated part
/**
 * SPEC 35.2: X of a repeated XX that is a word of its own must be an adverb, a sound word, an interjection or an
 * adjective (ぴくりぴくり). A repeated noun is a word of its own with voicing (時々 = ときどき), never 時 + 時.
 */
const VOICED = { か: 'が', き: 'ぎ', く: 'ぐ', け: 'げ', こ: 'ご', さ: 'ざ', し: 'じ', す: 'ず', せ: 'ぜ', そ: 'ぞ', た: 'だ', ち: 'ぢ', つ: 'づ', て: 'で', と: 'ど', は: 'ば', ひ: 'び', ふ: 'ぶ', へ: 'べ', ほ: 'ぼ' };
/**
 * SPEC 35.2: XX with the first kana of the second X voiced (ときとき -> ときどき), or null. When that is a word (時々),
 * the text is that word typed without its voicing, and no repeated form is offered.
 */
export function voicedRedup(word) {
  const ch = Array.from(word);
  const n = ch.length;
  if (n < 2 * REDUP_MIN || n % 2 || ch.slice(0, n / 2).join('') !== ch.slice(n / 2).join('')) return null;
  const v = VOICED[ch[n / 2]];
  return v ? [...ch.slice(0, n / 2), v, ...ch.slice(n / 2 + 1)].join('') : null;
}
const REDUP_POS = new Set(['adv', 'adv-to', 'int', 'adj-na', 'adj-i', 'adj-t', 'adj-f', 'adj-no']);
export const redupWordOk = (rec) => (rec.s || []).some((s) => (s.p || []).some((p) => REDUP_POS.has(p)) || (s.m || []).includes('on-mim'));

/**
 * SPEC 35.2: a word typed twice. word = X + X with X of 2 or more characters: X is a verb masu stem (にじりにじり ->
 * 躙る, あえぎあえぎ -> 喘ぐ), or X itself is a word (ぴくりぴくり -> ぴくり; `any`: every part of speech fits).
 * word = X + X' where X' is an inflected form of the verb whose masu stem is X (巡り巡って -> 巡る, te-form).
 * via = [REDUP, ...rules of X'].
 */
export function redupCandidates(word, maxDepth = 3) {
  const ch = Array.from(word);
  const n = ch.length;
  const out = [];
  if (n < 2 * REDUP_MIN || n > 24) return out;
  if (n % 2 === 0) {
    const x = ch.slice(0, n / 2).join('');
    if (x === ch.slice(n / 2).join('')) {
      for (const b of masuBases(x)) out.push({ form: b.form, type: b.type, via: [REDUP] });
      out.push({ form: x, type: ALL, via: [REDUP], any: true });
      return out;
    }
  }
  for (let i = REDUP_MIN; i <= n - REDUP_MIN; i++) {
    const x = ch.slice(0, i).join(''), y = ch.slice(i).join('');
    const head = ch.slice(0, i - 1).join('');
    if (!y.startsWith(head) || y === x) continue;
    for (const c of rules(y, maxDepth - 1)) {
      if (!(c.type & (T.V5 | T.V1 | T.VS)) || masuOf(c.form, c.type) !== x) continue;
      out.push({ form: c.form, type: c.type, via: [REDUP, ...c.via] });
    }
  }
  return out;
}

/** The inflection rules of deinflect() (without SPEC 35.2). */
function rules(word, maxDepth) {
  const out = [];
  const seen = new Map(); // form -> type bits already produced
  let frontier = [{ form: word, type: ALL, via: [] }];
  for (let depth = 0; depth < maxDepth; depth++) {
    const next = [];
    for (const cand of frontier) {
      const rules = BY_LAST.get(cand.form.slice(-1));
      if (!rules) continue;
      for (const [from, to, cin, cout, name] of rules) {
        if (!(cand.type & cin)) continue;
        if (!cand.form.endsWith(from)) continue;
        const stem = cand.form.slice(0, cand.form.length - from.length);
        const form = stem + to;
        if (!stem && (to.length <= 1 || name === N.adjStem)) continue; // a bare ending is not a word
        if (name === STEM.ge && (cout & GE_GUARD) && Array.from(cand.form).length < 3) continue; // SPEC 35.1
        if (form === word) continue;
        // SPEC 41.1: only the typed word itself is cut short, the result is not deinflected further (過ごしたっ is not
        // 過ごしたい cut short), and a kana stem needs 2 characters (よっ, なっ, いっ are no よい, ない, いい)
        if (name === ADJ_CUT && (depth > 0 || (allKanaStr(stem) && Array.from(stem).length < 2))) continue;
        // SPEC 41.3: ichidan + まい never on a te-form (向かってまい is not 向かってる + まい)
        if (name === N.mai && from === 'まい' && /[てで]$/.test(stem)) continue;
        // SPEC 41.6: a stem that is one particle kana is no verb (彼はうまい: は + うまい, not 這う + まい; と + おっかさん; も + すまい)
        if (NEW41.has(name) && PARTICLE_STEM.has(stem)) continue;
        // SPEC 41.5: ichidan + へん / ひん needs a kanji stem or 2 kana (にひん is no 煮る + ひん)
        if (name === N.hen && (from === 'へん' || from === 'ひん') && to === 'る' && allKanaStr(stem) && Array.from(stem).length < 2) continue;
        const prevType = seen.get(form) || 0;
        if ((prevType & cout) === cout) continue;
        seen.set(form, prevType | cout);
        // SPEC 34.10: ある + ん is never the negative (that is ない / あらぬ): あらん = literary volitional
        const nm = name === N.negN && ARU.has(form) ? N.volN : name;
        const item = { form, type: cout, via: [nm, ...cand.via] };
        out.push(item);
        if (name !== ADJ_CUT) next.push(item);
        // SPEC 34.5: a suru form also stands for the noun that takes する (勉強した -> 勉強, JMdict "vs")
        if (cout === T.VS && to === 'する' && stem && !seen.has('vsn:' + stem)) {
          seen.set('vsn:' + stem, 1);
          out.push({ form: stem, type: T.VSN, via: item.via, suru: true });
        }
      }
    }
    frontier = next;
  }
  return out;
}

/**
 * Human note, e.g. "食べた is the past form of 食べる". via = rule names joined by " + ", base side first.
 * A stem suffix (SPEC 32.6) is named after the base: "うろんげ is 胡乱 + -ge: seeming, looking"; other rules of the
 * same chain follow in brackets ("寒がって is 寒い + -garu: shows signs of feeling (te-form)").
 */
export function viaNote(typed, base, via) {
  const parts = String(via).split(' + ');
  // SPEC 35.2 / 35.6: "にじりにじり is the repeated form of 躙る", "ゴマすって is 胡麻を擂る with を left out (te-form)"
  const special = parts.find((x) => x === REDUP || isLeftOutLabel(x));
  if (special) {
    const rest = parts.filter((x) => x !== special);
    const tail = rest.length ? ` (${rest.join(' + ')})` : '';
    return special === REDUP ? `${REDUP_NOTE(base)}${tail}` : `${typed} is ${base} with ${special}${tail}`;
  }
  const stem = parts.filter(isStemLabel);
  if (!stem.length) return `${typed} is the ${via} form of ${base}`;
  const rest = parts.filter((x) => !isStemLabel(x));
  return `${typed} is ${base} + ${stem.join(' + ')}${rest.length ? ` (${rest.join(' + ')})` : ''}`;
}
