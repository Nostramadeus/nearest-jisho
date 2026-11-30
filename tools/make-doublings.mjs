#!/usr/bin/env node
// SPEC 35.8: which doubled verb stems / sound words are attested outside the dictionary keys.
//   node tools/make-doublings.mjs <jiten.csv> [--write]
// Reads app/data (words, wikt, sent) and the jiten.moe list (the CSV the data build uses). A doubled form XX, in kanji or
// kana spelling, is attested when the jiten list has it as a word or a form, or a Tatoeba sentence contains it. Forms
// that are keys of the words or wikt pack are known at run time and are not listed. --write updates
// app/search/doublings.js (ATTESTED only; the hand list lives in additions.js).
import fs from 'node:fs';
import { PackStore } from '../app/search/packs.js';
import { posBits, masuOf, redupWordOk, T } from '../app/search/deinflect.js';
import { isKana } from '../app/search/romaji.js';

const root = new URL('..', import.meta.url);
const store = new PackStore(async (n) => { const b = fs.readFileSync(new URL(`app/data/${n}`, root)); return new Uint8Array(b.buffer, b.byteOffset, b.byteLength); });
for (const p of ['words', 'wikt']) await store.loadPack(p);
await store.loadSent();
const jiten = new Set();
for (const line of fs.readFileSync(process.argv[2], 'utf8').split('\n').slice(1)) {
  const parts = line.trim().split(',');
  if (parts.length < 3) continue;
  jiten.add(parts.slice(0, -2).join(','));
  jiten.add(parts[parts.length - 2]);
}
const text = [];
for (let i = 0; i < store.sent.n; i++) text.push(store.sentence(i)[0]);
const corpus = text.join('\n');
const isKey = (f) => ['words', 'wikt'].some((p) => store.keySpace(p, 'k').find(f.normalize('NFKC')) >= 0);

// every candidate X -> the headword it belongs to
const cands = new Map();
const add = (x, head) => { if (x && Array.from(x).length >= 2 && !cands.has(x)) cands.set(x, head); };
for (let id = 0; id < store.size('words'); id++) {
  const rec = store.getRecord('words', id);
  const bits = (rec.s || []).reduce((b, s) => (s.p || []).reduce((c, p) => c | posBits(p), b), 0) & (T.V1 | T.V5 | T.VS);
  const forms = [...(rec.k || []), ...(rec.r || [])];
  for (const t of [T.V1, T.V5, T.VS]) if (bits & t) for (const f of forms) add(masuOf(f, t), forms[0]);
  if (redupWordOk(rec)) for (const f of forms) add(f, forms[0]);
}
const listed = [], known = [];
for (const [x, head] of cands) {
  const xx = x + x;
  if (isKey(xx)) { known.push(xx); continue; }
  const src = [];
  if (jiten.has(xx)) src.push('jiten');
  // in running text a 2-kana X is mostly a coincidence of word boundaries: kana needs 3 or more
  const kana = Array.from(x).every((c) => isKana(c.codePointAt(0)));
  if ((!kana || Array.from(x).length >= 3) && corpus.includes(xx)) src.push('tatoeba: ' + text.find((s) => s.includes(xx)));
  if (src.length) listed.push([xx, head, src.join('; ')]);
}
for (const l of listed) console.log(l.join(' | '));
console.log(`candidates ${cands.size}; already dictionary keys ${known.length}; attested outside the dictionaries ${listed.length} (${Buffer.byteLength(listed.map((l) => l[0]).join(''), 'utf8')} bytes)`);
if (process.argv.includes('--write')) {
  const file = new URL('app/search/doublings.js', root);
  const src = fs.readFileSync(file, 'utf8');
  const body = `export const ATTESTED = new Set(${JSON.stringify(listed.map((l) => l[0]).sort())});`;
  const next = src.replace(/export const ATTESTED = new Set\(\[[^\]]*\]\);/, () => body);
  if (!next.includes(body)) throw new Error('ATTESTED line not found in doublings.js');
  fs.writeFileSync(file, next);
}
