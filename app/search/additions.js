// Nearest Jisho additions (SPEC 32.4): a small hand-made word list shipped with the APP CODE, for words the
// dictionary data lacks (checked 2026-11-26: not in JMdict, not in the Wiktionary pack). No data rebuild needed.
// PackStore.loadPack('words') merges these records into the words pack (packs.js mergeRecords): every search path
// (worker, tools/query.mjs, the text splitter, deinflection) then finds them like any other record.
// Record shape = a words record (SPEC 3) plus src "nj". Parts of speech are JMdict codes, so deinflection works.
// A record is skipped when the words pack already has the same written form with the same reading (a later JMdict
// that gains the word wins). SPEC 35.4: an item with append: true instead adds its senses (src "nj") to that record
// (senses JMdict lacks), unless the record already has one of their glosses.

export const ADDITIONS_SOURCE = 'Nearest Jisho additions';
/** Rank of every addition (SPEC 32.4: treated as a common, mid-frequency word; P = 7 of the SPEC 18 table). */
export const ADDITION_RANK = 15000;

/**
 * SPEC 35.8: doubled stems and words that are no dictionary entry but are known. From tools/make-doublings.mjs (jiten.moe
 * list and Tatoeba sentences, 2026-11-30), every line read by hand: coincidences (いないいない = peekaboo, not 以内;
 * 馴れ馴れ = part of 馴れ馴れしい; kana readings of names) are left out. にじりにじり: owner's report.
 */
export const ATTESTED_DOUBLINGS = new Set([
  'にじりにじり', '繰り返し繰り返し',
  'ずっとずっと', 'もっともっと', 'どうぞどうぞ', 'ちんたらちんたら', 'ワンワンワンワン', '何度も何度も', '何回も何回も',
  '幾晩も幾晩も', '毎年毎年', '結構結構', '長い長い', 'かわいいかわいい',
]);

export const ADDITIONS = [
  { r: ['くちい'], c: 1, src: 'nj', s: [{ p: ['adj-i'], g: ['full (stomach)', 'satiated', 'sated'] }] },
  { k: ['血判状'], r: ['けっぱんじょう'], c: 1, src: 'nj', s: [{ p: ['n'], g: ['written pledge sealed with blood', 'blood-sealed oath'] }] },
  // SPEC 35.4: senses JMdict lacks (owner's report 2026-11-30; ja.wiktionary あらごと sense 2: 荒々しい行為)
  { k: ['荒事'], r: ['あらごと'], src: 'nj', append: true, s: [{ p: ['n'], g: ['rough business', 'violence', 'dirty work involving force'] }] },
];
