# Nearest Jisho - Japanese Dictionary: SPEC

Offline Japanese-English dictionary with typo-tolerant ("near-miss") search and results as you type.
One static web app. The same files are wrapped into an Android .apk and Windows / Linux desktop apps by CI.
Public repo: `Nostramadeus/nearest-jisho`. Code licence MIT. Data licence CC BY-SA 4.0 (see section 9).

Decisions here are final. If something needed is not written here, a worker STOPS that part, writes the
question in its PROGRESS file, and continues with parts that do not depend on it.

## 1. Layout

```
nearest-jisho/
  app/                 static site, plain ES modules, NO bundler, NO framework, NO runtime dependencies
    index.html  style.css  main.js  sw.js  manifest.webmanifest  icons/
    search/            pure modules, run in browser Web Worker AND in node (no DOM, no fetch inside)
      romaji.js  fold.js  cost.js  deinflect.js  engine.js  packs.js
    worker.js          Web Worker shell: loads packs, calls engine, posts results
    data/              BUILD OUTPUT, gitignored (packs, section 3)
  build/               node scripts (stdlib only) that download sources and write app/data/
    build-data.mjs     entry: `node build/build-data.mjs [--only words,names,kanji,wikt]`
  tools/query.mjs      CLI: `node tools/query.mjs "jihso"` prints ranked results using app/data + engine
  test/                `node --test test/` (node built-in runner)
  design/look-demo.html   visual reference: Look A
  SPEC.md  README.md  LICENSE (MIT)  DATA-LICENSE.md  .gitignore
  BACKLOG.md AI-HANDOFF.md PROGRESS-*.md  -> gitignored, never pushed
```

Node 24, stdlib only for build and tests. No Python. No npm dependencies in `app/`.
Keep disk use low. Build scripts STREAM downloads (fetch -> gunzip/unzip stream ->
line parser) and never keep more than 600 MB of temporary files; temp goes in `build/.cache/` (gitignored) and
large raw files are deleted when their pack is written. Zip reading: use a small stdlib zip reader
(central directory + zlib inflateRaw) or download the `.tgz` variant and parse tar by hand.

## 2. Sources (all verified free; report in PROGRESS if a URL has moved)

| Pack | Source | Notes |
|---|---|---|
| words | scriptin/jmdict-simplified latest GitHub release, asset `jmdict-examples-eng-*.json.tgz` | 219k entries, English glosses, Tatoeba example sentences attached to senses |
| names | same release, `jmnedict-all-*.json.tgz` | 743k names |
| kanji | same release, `kanjidic2-en-*.json.tgz` | keep: literal, meanings (en), on/kun readings, nanori, stroke count, grade, jlpt, freq. Drop every other field (SKIP codes, dictionary refs, pinyin, Korean) |
| wikt-en | kaikki.org English Wiktionary, Japanese entries JSONL (https://kaikki.org/dictionary/Japanese/) | filter, section 2.1 |
| wikt-ja | https://kaikki.org/dictionary/downloads/ja/ja-extract.jsonl.gz | filter, section 2.1 |
| freq | jiten.moe frequency list, GLOBAL list, from https://jiten.moe/other (CSV preferred) | rank per word -> `ff` (fiction/media rank) |
| jlpt | github.com/stephenmk/yomitan-jlpt-vocab | N5..N1 tag per JMdict entry |

Not in v1 (board ideas): KanjiVG stroke order, Wikipedia titles, pitch accent, SudachiDict, WordNet, Wikidata.

### 2.1 Wiktionary filter
- wikt-en: keep an entry (lang Japanese) when EITHER (a) any sense carries a tag/label/category matching
  (case-insensitive) `slang`, `internet`, `fandom`, `colloquial`, `vulgar`, `derogatory`, `dialect`, `onomatopoei`,
  `men's speech`, `women's speech`, `childish`, `gyaru`, OR (b) neither its headword nor its kana reading exists
  as any JMdict kanji/kana form. Drop senses that are only "form of" / inflection / romanization stubs, and
  entries whose part of speech is `romanization`, `character`, `soft-redirect`. Keep per entry: headword, kana
  readings, POS, up to 6 senses (glosses + labels), page URL `https://en.wiktionary.org/wiki/<headword>#Japanese`.
- wikt-ja: keep lang 日本語 entries where any sense has a tag/category containing `俗語`, `スラング`, `卑語`,
  `隠語`, `若者言葉`, `2ちゃんねる`, `ネット`. Glosses stay Japanese. URL `https://ja.wiktionary.org/wiki/<headword>`.
- Both go into ONE pack `wikt` with a `src` field: `"we"` or `"wj"`.
- If a kaikki URL is gone: build the other packs, skip that source, write it in PROGRESS. Never scrape another site.

### 2.2 Commonness ranks (lower = more common; 999999 = unknown)
- `fn` (news rank, from JMdict priority tags on any kanji/kana form of the entry):
  `nfXX` -> XX*500; else any of news1/ichi1/spec1/gai1 -> 15000; else news2/ichi2/spec2/gai2 -> 35000; else 999999.
- `ff` (fiction rank): jiten.moe global rank matched by (word, reading); if only word matches, use it; else
  `ff = fn` when fn < 999999, else 999999. If the jiten.moe file cannot be fetched or parsed: `ff = fn` for all, note in PROGRESS.
- `c` (common flag): jmdict-simplified `common` true on any form.
- Rulings 2026-11-13 (coordinator, after the first build):
  - A jiten.moe row whose word is written in kana only applies to a record only when the record has NO kanji forms
    or one of its senses has misc `uk`. (Stops 爾 getting the rank of おれ.)
  - The "only the word matches" fallback is used only when no OTHER words-pack record has that written form together
    with the jiten.moe row's reading. (Stops 和気/かき getting the rank of 和気/わき.)
  - Priority tags come from EDRDG `JMdict_e.gz` (jmdict-simplified lacks them). If EDRDG is unreachable the build fails; nothing is deployed.
  - JLPT on two lists: keep the easiest level. Entry-level Wiktionary labels count like sense labels. "Alternative form of" senses are kept.
  - wikt-ja label list: replace `ネット` with `ネットスラング` and `ネット用語` (the bare word matched the internet topic category).
  - English keys and the app's query tokenizer both split on any non-letter using Unicode letters (`\p{L}`), so `café` is one token.
- names pack: `ff` = jiten.moe rank when a row matches a (kanji form, reading) pair of the record exactly, else 999999; `fn = 999999`.
- (superseded line, kept for history) names pack originally: `ff = fn = 999999`. wikt pack: use jiten.moe rank by headword when present, else 999999.

## 3. Pack format (contract between build/ and app/search/packs.js)

Every pack `<p>` (words, names, wikt) is 5 files in `app/data/`:

| File | Content |
|---|---|
| `<p>.dat` | UTF-8. All records concatenated; each record is one compact JSON object, no newline needed |
| `<p>.off` | Uint32Array little-endian, length N+1: byte offset of record i in `.dat` (last = total length) |
| `<p>.meta` | Uint32Array LE, 2 values per record: `ff`, `fn`. Then a Uint8Array section is NOT used; flags live in the record |
| `<p>.keys.json` | `{ "r": {...}, "k": {...}, "e": {...} }` three key spaces, each `{ "keys": "<sorted unique keys joined by \n>", "ptr": [CSR offsets, length K+1], "ids": [record ids] }` |
| (kanji only) `kanji.json` | one object keyed by literal: `{ "m": [meanings], "on": [], "kun": [], "n": [nanori], "s": strokes, "g": grade, "j": jlpt, "f": freq }` (empty/null fields omitted; `n` added by the data lane 2026-11-13 because section 2 keeps nanori) |

Key spaces:
- `r` = reading keys: canonical romaji (section 4.1) of every kana form. Sorted by plain code-unit order.
- `k` = written-form keys: every kanji form and every kana form as written (NFKC; katakana kept as is).
- `e` = English keys: lowercase gloss words (split on non-letters, length >= 2, minus the stop list
  `a an the of to in on at for and or by with as is be it that from`). ids for `e` are packed as
  `recordId * 16 + min(senseIndex, 15)`. Names pack has NO `e` space (key spaces `r` and `k` only). wikt-ja records are not indexed in `e`.

If `.keys.json` for a pack would exceed 60 MB, the build may switch `ptr`/`ids` to separate binary Uint32 files
(`<p>.<space>.ptr`, `<p>.<space>.ids`) and keep only the `keys` strings in separate `.txt` files. Whatever is chosen
is written into this section by the data lane so the app lane reads the same thing. `app/search/packs.js` is the
ONLY module that knows the file layout; it exposes: `getRecord(pack,id)`, `meta(pack,id)`, `keySpace(pack,space)`
-> `{ keys: string[], idsOf(i): number[] }`, and `kanji(literal)`.

Record shapes (short field names, omit empty fields):
- words: `{ "k":[kanji forms], "r":[kana forms], "c":1, "j":5, "s":[ { "p":[pos tags], "g":[glosses], "m":[misc tags e.g. "sl","net-sl","m-sl","vulg","col","on-mim","uk","arch","derog"], "f":[field tags], "d":[dialect tags], "i":"sense info", "x":[ ["Japanese sentence","English sentence"] ] } ] }`
  Max 2 example pairs per sense. POS/misc tags stay as JMdict short codes; `app/` holds the code -> label table.
- names: `{ "k":[], "r":[], "t":[name type codes], "g":[translations] }`
- wikt: `{ "src":"we"|"wj", "k":[headword], "r":[kana], "u":"page url", "s":[ { "p":[pos], "g":[glosses], "m":[labels] } ] }`

`app/data/version.json`: `{ "built": "YYYY-MM-DD" (UTC), "jmdict": "<release tag>", "packs": { "words": {"n": count, "bytes": total}, ... } }`.

## 4. Search engine (`app/search/engine.js`)

`search(query, opts) -> { groups: [ { id, title, note, results:[ { pack, id, tier, cost, via } ] } ], didYouMean }`.
`opts = { ranking: "fiction"|"news", limit: 50, recent: [strings], phase: "fast"|"full" }`.
Phase "fast" = tiers 0-2 only (must return in under 30 ms on desktop for the words pack). Phase "full" adds tier 3.
The worker posts the fast result first, then the full result; a newer query cancels older work.

### 4.1 Canonical romaji (`romaji.js`)
- `kanaToRomaji(kana)`: katakana -> hiragana first. Hepburn base: し shi, ち chi, つ tsu, ふ fu, じ/ぢ ji, ず/づ zu,
  を o, しゃ sha, ちゃ cha, じゃ ja, きゃ kya ... ; ん -> `n` (before a vowel or y: `n'`); っ -> doubles the next
  consonant (っち -> `tchi` is NOT used: write `cchi`); long vowels stay as written kana (おう -> `ou`, おお -> `oo`);
  ー -> repeats the previous vowel. Small ぁぃぅぇぉ combos (ふぁ fa, てぃ ti, うぃ wi, ヴ vu ...) supported.
- `romajiToKana(text)`: standard wapuro input rules, accepts Hepburn, Kunrei and common variants
  (si/shi, ti/chi, tu/tsu, hu/fu, zi/ji, sya/sha, tya/cha, zya/jya/ja, nn/n', xtu/ltu, `-` -> ー).
  Returns `{ kana, clean }` where `clean` is false if any Latin letter is left unconverted.
- `canon(query)`: lowercase, NFKC; if query has kana -> `kanaToRomaji`; if Latin -> `romajiToKana` then
  `kanaToRomaji` when clean, else the raw letters after variant rewrite (si->shi, ti->chi, tu->tsu, hu->fu, zi->ji,
  sy->sh, ty->ch, zy->j) with non-letters removed.

### 4.2 Fold key (`fold.js`)
`fold(romaji)`: remove `'` and `-`; `ou`->`o`; `uu`->`u`; then collapse every run of the same letter to one letter.
Examples: shoujo -> shojo, gakkou -> gako, konnichiwa -> konichiwa, ookii -> oki. Each pack builds a
Map fold(key) -> key indexes for space `r` at load time (lazily, in the worker).

### 4.3 Query kinds
- Has kanji -> KANJI query. Only kana -> KANA query. Only Latin letters/spaces/apostrophe/hyphen -> LATIN query.
  Mixed kanji+kana is a KANJI query.
- LATIN runs BOTH a Japanese-reading search (on `canon(query)`, spaces removed) and an English search.
  Group order: English group first when the query (as typed, single token or phrase) has at least one tier-0
  English hit AND the romaji reading search has no tier-0 hit; if both have tier-0 hits, the group whose best
  result has the lower rank (per `opts.ranking`) goes first; otherwise Japanese group first.
  Group titles: "Japanese words", "English meanings", "Names", "Slang and Wiktionary".
- Ruling 2026-11-14 (all query kinds): when "Slang and Wiktionary" has a tier-0 (exact) hit and "Japanese words"
  has no tier-0 or tier-1 hit, "Slang and Wiktionary" is placed directly above "Japanese words". Case: 地団駄
  (じだんだ). JMdict holds only 地団駄を踏む and 地団駄踏む; the word itself exists only as a Wiktionary record and
  was shown below them. Tier 1 blocks the move so that `sensee` keeps 先生 above the Wiktionary record せんせー.
- Pack order inside the Japanese side: words results, then wikt results (separate group), then names (separate group,
  max 10 shown before "show more"). Names run tiers 0-2 always; tier 3 for names only when words+wikt returned
  fewer than 5 results in total.

### 4.4 Tiers (Japanese reading search, space `r`)
| Tier | Rule | Shown as |
|---|---|---|
| 0 exact | key === canon(query). For KANA queries, records whose kana form equals the typed kana sort before records that only match after romaji conversion | normal |
| 1 fold | fold(key) === fold(canon(query)), key !== canon | normal, small note "long vowel / double letter" (cost 0.2) |
| 2 prefix | key starts with canon(query), query length >= 2. Binary search on sorted keys. Max 200 candidates taken in rank order | normal |
| 3 near | weighted distance (4.5) <= budget(len) | under a "Did you mean" line |

Tier 3 runs only in phase "full" and only when (tier 0 + tier 1 count == 0) OR (query length >= 5 AND tier 0+1+2 count < 5).
Budget by `len = canon(query).length`: len <= 3 -> no tier 3; 4-5 -> 1.0; 6-8 -> 1.5; >= 9 -> 2.0.
Tier-3 candidate pruning, in this order: key length within len-2..len+2; 26-bit letter mask per key
(precomputed Uint32Array), reject when popcount(maskQ XOR maskK) > 4; then the bounded distance with early exit.
`didYouMean` = the tier-3 key with the best (cost, rank) when tiers 0+1 are empty; UI shows
`No exact match for "<typed>". Nearest: <key> (<reason>)` where reason is one of: "letters swapped",
"neighbouring key", "one letter different", "one letter missing", "one extra letter", "long vowel / double letter".

### 4.5 Weighted distance (`cost.js`) - Damerau-Levenshtein, optimal string alignment, these costs
| Edit | Cost |
|---|---|
| Insert or delete a letter equal to its left or right neighbour (doubled letter) | 0.3 |
| Insert or delete `u` directly after `o` or `u`; `o` after `o`; `'` or `-` anywhere | 0.2 |
| Swap two adjacent letters | 0.5 |
| Substitute, the two keys TOUCH on QWERTY | 0.5 |
| Substitute, exactly one key lies between them on QWERTY (grid distance 2) | 0.8 |
| Any other substitute, any other insert or delete | 1.0 |

QWERTY grid: rows `qwertyuiop`, `asdfghjkl`, `zxcvbnm` with x offsets 0, 0.25, 0.75 and y = row index.
Euclidean distance d between key centres: d < 1.3 -> "touch"; 1.3 <= d < 2.3 -> "one between"; else far.
(k-j touch; k-m touch; k-n one between; k-a far.)
For KANA queries the keyboard table is OFF (every substitute costs 1.0); the other rows still apply.
The first letter of the query: a substitute or delete at position 0 costs +0.3 extra.

### 4.6 Ordering inside a group
Sort key, ascending: (tier, costBucket, rank, keyLength, recordId), where
`rank = ff` if opts.ranking == "fiction" else `fn`; costBucket = round(cost * 2) / 2 for tier 3, 0 otherwise.
Tier 2: common-flag records before others, then rank, then shorter key.
Rulings 2026-11-13 (coordinator, after the first acceptance run; they override the sort key above where they differ):
- Tier 3 sorts by EXACT cost, then rank (no cost bucket). `jihso`: jisho costs 0.5, jishou 0.7, so 辞書 is first.
- Tier 3, LATIN queries: the distance is computed for BOTH `canon(query)` and the raw typed letters (lowercase a-z only);
  the lower cost wins. (`tensia`: canon is `tenshia`, which hid the swap; raw `tensia` -> `tensai` costs 0.5, so 天才 is first.)
- LATIN queries only: tiers 0 and 1 are merged into one block ordered by class, then rank:
  class 1 = tier 0 and common flag; class 2 = tier 1 and common flag; class 3 = tier 0 not common; class 4 = tier 1 not common.
  (`gakko`: 学校 is tier 1 common, がっこ is tier 0 not common, so 学校 is first.) KANA and KANJI queries keep tier 0 strictly before tier 1.
Tie-break before recordId: a record whose kanji/kana form or query is in `opts.recent` goes first.
A record is listed once, at its best tier.

### 4.7 KANJI queries (space `k`)
Tier 0 exact key; tier 2 prefix; then "contains" (substring scan over the keys string, max 100; one character is enough since SPEC 28.2)
as tier 3 with cost 1 and no "did you mean" line. Then deinflection (4.8). No fuzzy. KANA queries also check
space `k` tier 0 (katakana words) in addition to space `r`.

### 4.8 Deinflection (`deinflect.js`)
For KANA and KANJI queries (and LATIN queries converted cleanly to kana): produce base-form candidates with a
standard rule table, then keep a candidate only if a words-pack record has that form AND a matching POS
(v1, v5*, vk, vs-i/vs-s, adj-i, v5r-i, v5k-s, vz). Rules to cover: masu-stem forms (ます ました ません ませんでした
ましょう), て/で, た/だ, ない なかった なくて ず ん ぬ (SPEC 28.3), ば-conditional, たら, たり, potential, passive, causative,
causative-passive, volitional, imperative, たい たくない たかった, ている/てる/ていた/てた, ちゃう/じゃう/ちゃった,
すぎる, なさい, adjective く くて かった くない くなかった ければ さ そう. Up to 2 chained rules (e.g. 食べさせられた).
Deinflected hits are tier 0 with `via: "<form name>"`, shown with the note `食べた is the past form of 食べる`,
and sorted after true tier-0 hits.

### 4.9 English search (space `e`)
Tokens = query lowercased, split on non-letters, stop words removed (unless that empties the query).
A record matches when one sense contains ALL tokens (use the packed sense index). Per matching sense compute class:
A = some gloss, after removing parenthesised text and a leading "to ", equals the whole query; B = some gloss
starts with the query followed by a non-letter; C = all tokens present. Tier 0 = A or B, tier 2 = C, and the last
token is also matched as a PREFIX (as-you-type) -> tier 2. Order: (tier, class, senseIndex, rank, recordId).
Fuzzy (phase "full"): for each token with zero exact hits and length >= 4, find vocabulary keys within the 4.5
distance (QWERTY table on, budget from 4.4, the `u` and position-0 rules off), take the 3 best by (cost, number of
ids desc), search again with each -> tier 3, and set didYouMean to the corrected query.

## 5. UI (Look A everywhere; reference `design/look-demo.html`)

- One page. Search box on top, focused on load, never needs a click. Results render on every keystroke
  (debounce 60 ms). `#q=<query>` in the URL is kept in sync (replaceState while typing, pushState after 1 s idle).
- Result card: reading small above, headword large (font stack with Japanese fonts, `lang="ja"`), tags
  (`common`, `N5`..`N1`, slang/vulgar/etc. labels in full words), numbered senses with POS line, other forms line,
  first example pair of the first sense shown inline, a "more examples" toggle for the rest.
  Wiktionary cards carry a "Wiktionary" tag and a link to the page; Japanese-definition cards a "Japanese definition" tag.
- Tapping a kanji in a headword opens an inline panel under the card: meanings, on/kun readings, strokes, grade, JLPT.
- Empty search box: shows "Recent" (last 30 queries that stayed 2 s or were followed by a tap; localStorage; a clear button).
- Settings (gear, inline panel): ranking "Fiction and media (jiten.moe)" default / "Newspapers (JMdict)";
  theme auto / light / dark. Stored in localStorage (wrapped in try/catch).
- Footer on every screen, always visible at page bottom: `Data: JMdict, JMnedict, KANJIDIC2 © EDRDG (CC BY-SA 4.0) ·
  Wiktionary · jiten.moe · Tatoeba · About and licences` (links). When a query is present, a line above it:
  `Search Wikipedia for "<query>"` -> `https://ja.wikipedia.org/w/index.php?search=<query>` (new tab).
- First load: a progress line "Loading dictionary: words 42%". Search works as soon as the words pack is in;
  names and wikt load after it in the background. Loading never blocks typing.
- 50 results per group, then a "show more" button (adds 50).
- Match highlight (added 2026-11-13 after the Takoboto review): the part that matched is wrapped in `<mark>`
  (accent colour, no background): the kana reading for reading matches (whole reading for tier 0/1, the typed
  prefix length for tier 2, whole reading for tier 3), the headword for space-`k` matches, and each matched
  English token inside the glosses for English matches. Deinflected hits show the note line from 4.8.
- Phone layout: no top bar. The search box is `position: sticky; top: 0` and is the only fixed element, so results
  get the whole space above the keyboard. The settings gear sits inside the search row.
- Performance over looks: no animation, no web fonts, no images except icons. Light and dark via CSS variables.
- All labels in full English words. No abbreviations in the UI.

## 6. Data loading and updates (`worker.js`, `sw.js`)

- `DATA_BASE` = `./data/` (same origin, also inside the packaged apps).
- Web: `sw.js` caches the app shell and every data file in Cache Storage; later visits and offline use read the
  cache. No re-download on page open.
- Update check (web and packaged apps): on start, if online, fetch
  `https://nostramadeus.github.io/nearest-jisho/data/version.json` (no-cache). If `built` is newer than the data in
  use, download the new pack files into Cache Storage in the background and use them from the NEXT start.
  A failed or partial download changes nothing. The settings panel shows `Dictionary data: <built date>`.
- The worker picks, per start, the newest complete data set among: bundled `./data/`, Cache Storage.

## 7. Tests (`node --test test/`)
- romaji round trips; fold examples from 4.2; every row of the 4.5 cost table; budget boundaries.
- Engine tests on a hand-made fixture pack (about 30 records, built by a test helper through the SAME writer code
  the build uses, or the same file layout).
- Acceptance queries, run by `tools/query.mjs` against the real packs (data lane and app lane both report them):
  `jihso` -> 辞書 first, did-you-mean "jisho", reason "letters swapped" · `shojo` -> 少女 or 処女 in top 3 with 少女 present
  · `gakko` -> 学校 first · `konichiwa` -> こんにちは / 今日は first · `kaki` -> only exact/prefix, NO did-you-mean line
  · `たべた` -> 食べる with past-form note · `食べさせられた` -> 食べる · `dictonary` -> English, corrected to "dictionary", 辞書 in top 3
  · `hate` -> both groups present · `ore` -> 俺 first under fiction ranking · `てめえ` -> 手前 / てめえ entry
  · `kusa` -> 草 with a slang sense (JMdict or Wiktionary) visible · `tanaka` -> 田中 in Names.

## 8. Packaging (later lane; nothing here is built locally)
Built on GitHub Actions only (`.github/workflows/build.yml`); the details are in `packaging/PLAN.md`. The data build
deploys the web app to GitHub Pages; Capacitor wraps it into a signed Android .apk; Tauri 2 wraps it into a Windows
setup .exe (NSIS, WebView2 bootstrapper) and a Linux .AppImage; the three files go into a GitHub Release, on demand
and by a monthly schedule that also commits a `DATA-VERSION` bump so the schedule is not auto-disabled.

## 9. Public-repo rules (every worker)
- Never commit or push; the coordinator does it. Never put a real name, e-mail, home path (`C:\Users\...`),
  city, country or time zone in any file under `app/`, `build/`, `tools/`, `test/`, README, LICENSE, DATA-LICENSE.
  Dates in files are UTC.
- `DATA-LICENSE.md` lists every source with licence, link and required credit (EDRDG wording:
  "This site uses the JMdict/EDICT and KANJIDIC dictionary files. These files are the property of the Electronic
  Dictionary Research and Development Group, and are used in conformance with the Group's licence."), Wiktionary
  (CC BY-SA 4.0, links to pages), jiten.moe (CC BY-SA 4.0), Tatoeba (CC BY 2.0 FR), JLPT lists
  (stephenmk/yomitan-jlpt-vocab, CC BY-SA 4.0; "JLPT data is sourced from Jonathan Waller's JLPT Resources page
  under the terms of the Creative Commons BY license.").

## 10. Clear button and entry page (added 2026-11-13 after the first real use)

### 10.1 Clear button
- The search row has its own `<button type="button" aria-label="Clear search">` with an X icon. It is ALWAYS visible
  (also when the box is empty and when the box is not focused). Hit area 44x44 CSS px, icon 22 px, placed inside the
  right end of the search box. The browser's native clear control is hidden (`input[type=search]` -> use `type="text"`
  with `inputmode="search"`, or hide `::-webkit-search-cancel-button`).
- Click: empties the box, puts the caret in the box (focus), clears `#q`, shows the Recent list. If an entry page is
  open it returns to the (empty) search view. Pressing Escape in the box does the same.

### 10.2 Entry page
- Clicking a result card anywhere except on a link, a button or the "more examples" toggle opens the entry page for
  that record. The card shows `cursor: pointer`; the headword is a real `<a>` so keyboard and middle-click work.
  The inline kanji panel on result cards is REMOVED (kanji details now live on the entry page).
- Address: `#w=<first written form or first kana form>&r=<first kana form>&p=<pack>` (URL-encoded). It is resolved by
  an exact lookup in key space `k` of that pack (space `r` via canonical romaji when the record has no kanji form),
  then the record whose kana forms include `r`; if several match, the lowest record id. No record ids in addresses
  (ids change on every data build). Opening an entry uses `history.pushState`; the browser Back button (and the
  Android back gesture, and Alt+Left) returns to the result list with the same query and the same scroll position.
  A direct visit to an entry address works after the pack has loaded (show the loading line until then).
- The search box stays on top of the entry page. Typing in it leaves the entry page and shows results as usual.
- Entry page content, top to bottom, all visible without further clicks:
  1. Reading (kana) and under it the romaji from `kanaToRomaji`; headword very large; tags (common, JLPT, labels).
  2. "Other forms": every other kanji and kana form.
  3. "Meanings": every sense, numbered, with part of speech, field / dialect / misc labels in full words, the sense
     note, and EVERY stored example pair of that sense under it (Japanese line, English line).
  4. "Kanji in this word": one block per distinct kanji of the headword, in order: the character large, meanings,
     On readings, Kun readings, Name readings, strokes, school grade, JLPT level (omit a line that has no data).
  5. "Words that start with <headword>": up to 20 records from the words pack whose written form starts with the
     headword (tier-2 prefix rule on space `k`, the record itself excluded), ordered by the usual rank; each is a
     link to its own entry page and shows reading + first gloss. Omitted when there are none. For names and for
     records without a kanji form this section is omitted.
  6. Links: `Search Wikipedia for "<headword>"`; for Wiktionary records the page link; for words records
     `Look up on Jisho.org` -> `https://jisho.org/search/<headword>`. All open in a new tab / the system browser.
  7. The footer credits as on every screen.
- Names records: sections 1, 2, a "Name type" line with the type labels in full words, the translations, 4, 6.
- Wiktionary records: sections 1, 3 (glosses and labels), 4, 6, with the "Wiktionary" or "Japanese definition" tag.
- Worker API: add messages `entry { pack, w, r }` -> the full record + its kanji blocks + the section-5 list, and keep
  search untouched. No ranking rule changes.

## 11. Favorites (added 2026-11-13)

- A star button (`<button aria-pressed>`, hit area 44x44 CSS px, outline star = off, filled star = on) sits at the
  top right of every result card and next to the headword on the entry page. One click toggles. It never opens the
  entry page.
- Storage: localStorage key `nj.favorites`, a JSON array of `{ w, r, p, g, t }`: the entry-address fields `w`, `r`,
  `p` from section 10.2, `g` = the first gloss (or first translation) at the time of starring, `t` = epoch
  milliseconds. Identity = (`w`, `r`, `p`). All access wrapped in try/catch; when storage is unavailable the star
  buttons are hidden.
- A star button in the search row, left of the settings gear (same size as the gear, label "Favorites"), opens the
  Favorites view at `#fav` (pushState; Back returns). The view lists favorites newest first as compact rows:
  headword (link to the entry page), reading, the stored gloss, and a filled star that removes the row (the row stays
  visible, greyed, with the star outlined, until the view is left, so a wrong click can be undone by clicking again).
  Header line: `Favorites (N)` and one button `Copy list`, which writes tab-separated lines `word<TAB>reading<TAB>gloss`
  to the clipboard (`navigator.clipboard.writeText`, fallback: a selected `<textarea>`), then shows "Copied N lines".
- Ruling 2026-11-13: the Favorites button is a TOGGLE. A second click closes the view and returns to the previous
  view and scroll position (`history.back()` when it was opened with the button; otherwise the search view).
  `aria-pressed` and the title (`Favorites` / `Close Favorites`) follow the view.
- Empty state text: `No favorites yet. Click the star on a word to keep it here.`
- The search box stays on top; typing leaves the Favorites view. Favorites never change ranking.
- The settings panel gets one line: `Favorites and recent searches are stored on this device only.`

## 12. App code updates inside the installed apps (added 2026-11-13)

Problem: the installed apps (Android, Windows, Linux) bundle the app files, so a code fix needed a reinstall.
Data already updates by itself (section 6). This section does the same for the app files. All logic lives in
`sw.js`, so even a broken page version can be replaced by the next one.

- CI (`data` job, after stamping): write `app/shell.json` = `{ "built": <epoch seconds of the build, UTC>,
  "version": "<the stamped SHELL_VERSION>", "files": [ every path in the service worker's SHELL list ] }` and stamp a
  second constant in `sw.js`, `SHELL_BUILT = <the same epoch seconds>`. In the repo both constants keep placeholder
  values (`SHELL_BUILT = 0`); the stamping step fails if either line is missing. `shell.json` is deployed with Pages
  and is NOT in the SHELL list.
- Applies only when `self.location.hostname` is `localhost` or `127.0.0.1` (the installed apps). On any other host
  (the website) this section is inactive and the normal service-worker update flow is used.
- Check: on the service worker's `activate` and on every navigation request, at most once per 6 hours (timestamp kept
  in a small Cache Storage entry), fetch `https://nostramadeus.github.io/nearest-jisho/shell.json` with `no-store`.
  If `built` is greater than both `SHELL_BUILT` and the `built` of the newest complete remote shell already stored:
  download every listed file from `https://nostramadeus.github.io/nearest-jisho/<path>` (`no-store`) into a new cache
  `nj-remote-shell-<built>`; only when ALL files answered 200, write a marker entry `__complete__` into it and delete
  older `nj-remote-shell-*` caches. Any failure deletes the partial cache and changes nothing. The check never
  delays a response (`event.waitUntil`, not awaited by the fetch handler).
- Serving: for a shell request, if a complete `nj-remote-shell-<built>` exists with `built` > `SHELL_BUILT`, answer
  from it (match by path relative to the scope); if that file is missing there, fall back to the bundled shell cache,
  then the network. Data requests are untouched. A new shell is therefore used from the NEXT start of the app.
- `sw.js` answers a `postMessage({ type: "shell-info" })` with `{ bundled: SHELL_VERSION, bundledBuilt: SHELL_BUILT,
  active: <version string in use>, remoteBuilt: <built or 0> }`. The settings panel shows two lines:
  `App version: <active> (built in | updated online)` and `Offline cache: active` or `Offline cache: not available`
  (when `navigator.serviceWorker` is missing or has no controller after load).
- `sw.js` must call `self.skipWaiting()` on install and `clients.claim()` on activate (keep if already there).
- Limit, stated in README: changes to the native wrapper itself (Capacitor / Tauri versions, permissions, icons)
  still need a reinstall. Everything in `app/` updates by itself.

## 13. Sentence pack from Tatoeba (added 2026-11-13)

Goal: the entry page shows up to 25 real sentences that use the word, like the phrases tab of other dictionary apps.

### 13.1 Sources (Tatoeba exports, text is CC BY 2.0 FR, part CC0)
- `https://downloads.tatoeba.org/exports/per_language/jpn/jpn_sentences.tsv.bz2` (id, lang, text)
- `https://downloads.tatoeba.org/exports/per_language/eng/eng_sentences.tsv.bz2` (id, lang, text)
- `https://downloads.tatoeba.org/exports/jpn_indices.tar.bz2` (sentence id, meaning id = the paired English
  sentence id, index text). Index text = space-separated tokens `headword(reading)[sense]{form}~`; every part after
  the headword is optional; `{form}` is the word as it appears in the sentence; `~` marks a checked good example.
- bzip2 is not in the node standard library: the build spawns the system `bzip2 -dc` (and `tar` for the .tar.bz2)
  as ONE child process at a time and streams its stdout. If the tools are missing or a URL fails, the build skips
  this pack with a clear warning locally, and FAILS on CI (`process.env.CI`).

### 13.2 Selection
- A sentence is usable when its Japanese text and its English text (by meaning id) both exist.
- Index keys: for every token of a usable sentence, key `headword` when the token has no reading, and key
  `headword<TAB>reading` when it has one (reading in hiragana).
- Per key keep at most 25 sentences, ordered by: tokens marked `~` first; then Japanese text length ascending, but
  sentences shorter than 6 characters go last; then sentence id. Sentences kept by no key are dropped from the pack.

### 13.3 Pack `sent` (files in `app/data/`, listed in `version.json` like the other packs)
- `sent.dat` + `sent.off`: records are compact JSON arrays `["Japanese text","English text",tatoebaId]`.
- `sent.keys.json`: `{ "h": { "keys": "<sorted unique keys joined by \n>", "ptr": [...], "ids": [...], "forms": [...] },
  "formList": [strings] }`. `ids` are record ids in the 13.2 order; `forms` is parallel to `ids` and indexes
  `formList` (the `{form}` of that token, or the headword when the token has none). No `.meta` file.
- `build/verify-data.mjs` checks the pack (offsets, sorted keys, id ranges, 5 samples decode, and that the key `辞書`
  or `辞書<TAB>じしょ` has at least one sentence).

### 13.4 App
- Load order becomes: words, kanji, wikt, sent, names. A missing or failed `sent` pack never blocks anything.
- Lookup for a words or wikt record: the union, in this order, of keys `k<TAB>r` and `k` for every kanji form `k` and
  kana form `r` of the record; for a record with no kanji form, or with a sense marked `uk`, also the keys `r` for
  every kana form. Duplicates removed, order kept, max 25. Sentences whose Japanese text equals an example already
  shown under a meaning are left out. Names records get no sentences.
- Entry page: new section between "Meanings" and "Kanji in this word", title `Sentences with this word (N)`:
  each item = the Japanese line with the stored form wrapped in `<mark>` (first occurrence; no mark when not found),
  the English line, and a small link `Tatoeba #<id>` -> `https://tatoeba.org/sentences/show/<id>` (new tab / system
  browser). All shown without a click. While the pack is still loading the section says `Loading sentences…` and
  fills in when the pack arrives; when the word has none the section is omitted.
- The update check (section 6) treats `sent` like every other pack.
- `DATA-LICENSE.md` and `app/about.html`: Tatoeba entry updated: "Example sentences from the Tatoeba project
  (https://tatoeba.org), CC BY 2.0 FR; each sentence links to its Tatoeba page, which names its authors."

## 14. Small data updates (added 2026-11-13)

Problem: `version.json.built` changes on every CI run, so every published code fix on a new day would make each
installed app download the whole data set again (about 55 MB), although the dictionary data is the same.

### 14.1 CI builds data only when it should
- The `data` job REBUILDS the data from the sources only when: the event is `schedule`; or `workflow_dispatch` with a
  new boolean input `rebuild_data` true (default false); or the push changed a file under `build/`; or reuse failed.
- Otherwise it REUSES the published data: read `https://nostramadeus.github.io/nearest-jisho/data/version.json`,
  download every file it lists (14.2) into `app/data/`, check each pack's hash, run `node build/verify-data.mjs`.
  Any failure (404, hash mismatch, verify failure, no `files` list in the published version.json) -> rebuild.
- The job log says in one line which path was taken and why. Tests and acceptance queries run in both cases.

### 14.2 Per-pack hashes
- `build/build-data.mjs` writes into `version.json`, for every pack (words, names, wikt, sent, kanji):
  `"files": [file names in app/data]` and `"hash": "<first 16 hex of sha256 over the pack's files, in the listed order>"`.
  `built` stays the UTC date of the real data build; it does not change when data is reused.
- `build/verify-data.mjs` checks `files` exist and `hash` matches.

### 14.3 App update check (replaces the "built is newer" rule of section 6)
- For each pack: if the remote `hash` differs from the hash of the pack in use (bundled or downloaded), download only
  that pack's files. A pack with an equal hash is never downloaded again. A data set with no hashes (older build)
  counts as different once.
- A downloaded pack is stored complete or not at all; the newest complete copy of each pack is used from the next
  start, pack by pack. The settings line `Dictionary data: <built date>` shows the remote `built` once every pack
  matches the remote hashes.
- A new settings choice `Download dictionary updates`: `Always` (default) / `Only on Wi-Fi` / `Never`.
  `Only on Wi-Fi` uses `navigator.connection.type` when the browser has it (download when it is `wifi` or
  `ethernet`); when the browser does not report the connection type, the choice shows the note
  `This device does not report its connection type; updates download on any connection.` and behaves as `Always`.
  The same choice does NOT limit app-code updates (they are under 1 MB).

## 15. Ask before downloading dictionary updates (added 2026-11-13)

- The settings choice `Download dictionary updates` becomes four options: `Ask each time` (NEW DEFAULT, also for
  users who never changed the old setting; a stored `Always`, `Only on Wi-Fi` or `Never` is kept), `Always`,
  `Only on Wi-Fi`, `Never`.
- `version.json` gains, per pack, `"gz": <sum of the gzip sizes (zlib level 6) of the pack's files, in bytes>`. The
  build writes it; the CI reuse path adds it when the published file lacks it. Adding `gz` never changes `hash` or
  `built`. `verify-data` checks it is a positive integer when present.
- With `Ask each time`: when the update check (14.3) finds at least one pack whose remote hash differs, nothing is
  downloaded. A bar appears under the search row (above the results, not a blocking dialog, it never takes focus):
  `New dictionary data is available (<remote built date>, about <N> MB).` + three buttons:
  `Download` · `Not now` · `Never ask`. `<N>` = the sum of `gz` over the differing packs, in MB rounded up to a whole
  number; when a differing pack has no `gz`, the text is `up to <N> MB` using its `bytes`.
  - `Download`: the bar becomes `Downloading dictionary data: <pack> <percent>%` with a `Cancel` button; on success
    `Dictionary data updated. It is used the next time the app starts.` with a `Close` button; on failure or cancel
    `The download did not finish. Nothing was changed.` with `Try again` and `Close`. Partial downloads are deleted.
  - `Not now`: the bar closes and this exact update (the set of remote hashes) is remembered in localStorage and not
    offered again; a later, different update is offered again.
  - `Never ask`: sets the setting to `Never` and closes the bar.
- The settings panel always has a button `Check for dictionary updates now`, which runs the check regardless of the
  setting and of a remembered `Not now`, and shows the bar, or the line `Dictionary data is up to date.`, or
  `Could not reach the update server.`
- On `Only on Wi-Fi` when the connection is not Wi-Fi or ethernet: behave like `Ask each time` (show the bar)
  instead of skipping silently.
- App-code updates (section 12) are unchanged and never ask.

## 16. Settings as a view, smaller buttons, small credits (added 2026-11-13 after use on the phone)

### 16.1 Settings is a view, like Favorites
- `S.view` gains `settings`, address `#settings`. The settings content is shown INSTEAD of the results / entry /
  Favorites (not above them). The search row and the update bar stay on top. Typing in the search box leaves the
  view, as with Favorites. A direct visit to `#settings` works.
- Favorites and Settings are mutually exclusive; at most one of the two buttons is active.
- Gear click: in `settings` -> close; in `fav` -> switch to settings with `history.replaceState` (no new history
  step); in `search` or `entry` -> `history.pushState` then show settings. Star click mirrors this exactly
  (in `settings` -> switch to Favorites with `replaceState`).
- Close = `history.back()` when the view was reached by a push from this session, else show the search view (same
  rule as the Favorites toggle ruling in section 11). Therefore the browser Back button and the Android back gesture
  close Settings or Favorites and return to the previous view and scroll position; they leave the app only from the
  first view.
- `aria-pressed` and titles follow the view: `Settings` / `Close Settings`, `Favorites` / `Close Favorites`.
  `aria-expanded` on the gear is removed.

### 16.2 Search row sizes
- Star and gear: no border, no background box. Icon 22 px. Button box 40 px wide, 44 px high (the touch area), 2 px
  gap between them, 6 px gap to the search box. Active state: icon in the accent colour plus a 2 px accent line under
  the icon; inactive: dim icon colour; hover / focus-visible: accent colour.
- Search box: takes all remaining width; height 48 px; font size 18 px below 600 px viewport width, 20 px from 600 px.
  The clear button inside it keeps its 44x44 px touch area and 22 px icon.

### 16.3 Credits footer
- The data credits line (`Data: JMdict, JMnedict, KANJIDIC2 © EDRDG ...`) is set at 11 px, line height 1.4, dim
  colour, one centred paragraph; links take the dim colour and are underlined only on hover / focus. The text and
  the links do not change, and the line stays on every view (the licence asks for it on every screen).
- The `Search Wikipedia for "<query>"` line keeps its current size (it is an action, not a credit).

## 17. Words in a pasted text (added 2026-11-13)

Goal: paste a phrase or a few sentences (彼方の空まで) and see every word in it (彼方, の, 空, まで) in reading order.
No separate mode and no extra click: it is one more result group.

### 17.1 When it appears
- KANA and KANJI queries (LATIN only under the gate of SPEC 35.5: clean romaji of several words), length 3 to 500 characters (code points) after trimming; longer input is
  cut to 500 with the note `Only the first 500 characters are analysed.`
- It appears when the query as a whole has NO tier-0 hit in the words or wikt pack (deinflected hits count as hits).
  Then the group `Words in this text` is the FIRST group; the usual groups (prefix, contains, names) follow.
- It is computed in phase "full" only, so typing stays instant.

### 17.2 Splitting (`app/search/segment.js`, pure module, node + worker)
Scan left to right. Characters that are not kana, kanji, 々 or ー are separators and are skipped.
At position i try lengths L = min(12, rest) down to 1; `s` = that substring. `s` matches when, in this priority:
1. `s` is an exact key in space `k` of the words pack, or (for kana `s`) its hiragana form is an exact kana form;
2. deinflection (4.8) of `s` yields a verified words-pack record;
3. `s` is an exact key in space `k` of the wikt pack;
4. `s` is an exact key in space `k` of the names pack, L >= 2 — used only if no length >= 2 matched by rules 1-3 at i.
A match of ONE kana character is accepted only when a matching record has a first-sense part of speech among
`prt`, `aux`, `aux-v`, `cop`, `conj`, `int`. One kanji character matches normally.
Take the largest L that matches (rule priority only breaks ties at the same L); continue at i + L.
If nothing matches at i, the character joins an "unknown" run and the scan continues at i + 1.
This is a greedy longest-match split; it has no look-ahead and can split a run of hiragana wrongly. That limit is
accepted for this version and stated in the group's note line: `Split automatically; long kana runs can be wrong.`

### 17.3 Choosing the record of a segment
Among the records matched by the winning rule: a true written-form match before a deinflected one, then the usual
rank (`opts.ranking`), then record id. The segment keeps the count of the other matching records.

### 17.4 Display
- Line 1: the text itself with every segment as a tappable chip (unknown runs as plain dim text, separators kept).
  Tapping a chip scrolls to that segment's card and flashes its border once (no animation library; one CSS class
  removed after 600 ms).
- Then one item per segment in text order; a record already shown for an earlier segment is not repeated (its chip
  still scrolls to the first card).
  - Function words (the chosen record's first-sense part of speech is `prt`, `aux`, `aux-v`, `cop` or `conj`, and the
    segment is at most 2 characters): ONE compact row: the segment, its reading, the part of speech in full words,
    the first gloss. The row links to the entry page.
  - Every other segment: the normal result card (with star, entry link, first example), plus, for deinflected
    matches, the note line from 4.8, plus `N other entries for <segment>` as a link that puts the segment into the
    search box, when N > 0.
- At most 60 segments are rendered; beyond that the line `Showing the first 60 words.`
- The match highlight (section 5) marks the segment text in the headword.

### 17.5 Entry page: words that END with the headword
- After "Words that start with <headword>" add "Words that end with <headword>": up to 20 words-pack records whose
  written form ends with the headword (the record itself and records already listed under "start with" excluded),
  ordered by the usual rank, same row format. Same omission rules as the "start with" section (no names, no
  kana-only headwords, omitted when empty). Implementation: substring scan over the `k` keys string filtered to
  keys that end with the headword, capped at 2,000 scanned hits before ranking.

## 18. Typo rules, second generation (added 2026-11-13)

Source: `design/typo-study.md` (a study of mistake kinds, tested on the real data). Its sections 1 (score S, gate,
promotion, group order) and 2.1 to 2.12 (one rule per mistake kind) are the plan of record for this section and
REPLACE the parts of SPEC 4.4, 4.5 and 4.6 they name. Where the study and an older SPEC line disagree, the study
wins; where the study is silent, the older SPEC line stays. Rulings on the study's open questions:

| # | Question | Ruling |
|---|---|---|
| 1 | 内緒 first only by a small margin, and second under news ranking | accepted as designed |
| 2 | Promotion limit | 9, as proposed |
| 3 | A common correction above a rare exact word (`kaisa`: 会社 over 階差) | yes, for LATIN queries, exactly as study 1.4 orders it; KANA keeps tier 0 strictly first |
| 4 | `la li lu le lo` | read as the r-row (study 2.6); small kana only through the `x` prefix |
| 5 | Typos inside unfinished words | not forgiven in this round |
| 6 | Kanji slips | not in this round |
| 7 | Flick versus phone QWERTY | both rule sets are built as specified (study 2.8 and 2.9) |
| 8 | Local list of missed searches | not in this round |
| 9 | Other languages' romanisation habits | not in this round |
| 10 | The "one key between" substitute cost 0.8 | REMOVED: such a substitute costs 1.0 like any other |

- Every non-exact row shows its reason label (study, third principle). Labels are the ones the study names.
- The study's section 3 table is the test list: every row whose "expected after" is stated becomes an acceptance
  query in `tools/query.mjs --accept`, in addition to the existing 14, which must keep passing. A row that cannot
  pass under the rules as written is NOT fixed by changing a rule: it is reported with the actual top 5.
- English plural / -ing / -ed stems (study 2.12) are part of this section.
- Known and accepted: rank and common flag are per record, not per reading (study 4.2); not changed here.

## 19. Better text splitting and kana headwords (added 2026-11-13; revises 17.2 and the headword rule)

### 19.1 Splitting by lowest total weight (replaces the greedy rule of 17.2)
The greedy split failed on kana-only text (`きょうはいいてんきですね` became きょうはい / いてん / きで / すね).
- Build every candidate edge: for each position i and each length L = 1..min(12, rest), `s` is an edge when it
  matches by rule 1, 2, 3 or 4 of section 17.2 (the one-kana rule still applies; rule 4 is now allowed whenever it
  matches with L >= 2, without the "only if nothing else matched" condition).
- Edge weight = `10 + P(rank)` where `rank` is the rank (per `opts.ranking`) of the record section 17.3 would choose
  for that edge and `P` is the table of `design/typo-study.md` section 1.1 (0 to 18); plus 4 when the edge matched
  only by deinflection (rule 2); plus 6 when only by the wikt pack (rule 3); plus 8 when only by the names pack
  (rule 4). A one-kana function-word edge weighs exactly 10.
- A character with no edge starting at it (or any character, as a fallback edge) can be consumed as "unknown" at
  weight 40. Separators cost 0 and always end a segment.
- Choose the path with the lowest total weight (dynamic programming, left to right). Ties: fewer segments, then
  the longer first segment.
- Acceptance (real packs): `きょうはいいてんきですね` -> きょう / は / いい / てんき / です / ね;
  `彼方の空まで` -> 彼方 / の / 空 / まで; `食べさせられた子供たち` -> 食べさせられた / 子供たち;
  `国際宇宙ステーション計画` -> 国際宇宙ステーション / 計画. `今日は学校に行きたくない` may keep 今日は as one segment
  (both readings are real); report what it gives.
- The note line becomes: `Split automatically by the most common words; it can be wrong.`

### 19.2 Kana headwords for words usually written in kana
- Everywhere a record is shown (result cards, text-group rows, entry page, Favorites rows, starts-with and
  ends-with rows): when the record's FIRST sense has misc `uk` (usually written in kana), the headword shown is its
  first kana form, and its kanji forms move to "Other forms". (`まで` shows まで, not 迄; `の` shows の, not 乃.)
- When the user's query or text segment exactly equals one of the record's forms, that form is the headword shown,
  whatever the `uk` flag says (typing 迄 still shows 迄).
- The entry address (section 10.2) keeps using the first written form, so existing favorites and links stay valid.

## 20. Faster app-code updates (added 2026-11-13)

Found on the phone: three versions published within a few hours never arrived, because the service worker checked at
most once per 6 hours.
- `CHECK_EVERY_MS` is 30 minutes.
- The settings panel of the installed apps has a button `Check for app updates now` (hidden on the website). It
  deletes the service worker's time stamp (`__last_check__` in cache `nj-shell-meta`), makes one navigation in a
  hidden frame (`about.html`) so the service worker runs its check, waits up to 40 seconds, and says either
  `A newer app version was downloaded (<version>). Close the app fully and open it again to use it.` or
  `No newer app version was found.` It is page code only, so it also works with an older installed service worker.
- Limit (unchanged from section 12): the service worker file itself is part of the installed app. An app installed
  before this section keeps its 6-hour interval until it is reinstalled, but gets the button through a code update.

## 21. Suggestion chips in the yellow bar; exact matches stay first (added 2026-11-13, owner's idea)

Replaces the single "Nearest: <key>" text and changes one ordering rule of section 18.

### 21.1 Order: what was typed always comes first
- LATIN queries: ALL tier-0 hits come first (common flag first, then S), also the rare ones. The rest of the top
  block (deinflected, tier 1, spelling variants, promoted slips) follows by S, then prefix, then the remaining near
  hits by S. (`kaisa`: the exact かいさ entries first, then 会社, 会話 ... . `naiso` has no tier-0 hit, so 内緒
  stays first. `gakko`: がっこ is tier 0 and now comes before 学校.)
- EXCEPTION kept from the first ranking round: a tier-1 hit (long vowel / double letter only) with the common flag
  still goes ABOVE tier-0 hits that have no common flag (`gakko`: 学校 above がっこ). Leaving out a long vowel is a
  spelling habit, not a typo. So the block order is: tier-0 common; tier-1 common; tier-0 not common; then the rest
  by S.
- KANA and KANJI queries: unchanged (tier 0 strictly first).
- English group: unchanged.

### 21.2 Chips
- A "suggestion" is a KEY that is not what was typed: a tier-1 key, a spelling-variant key, a tier-3 key (Japanese
  side), or a corrected English query (English side). Each suggestion carries: the key, its best record (lowest S
  among the records it brought in), that record's headword as shown (19.2), the reason label, and S.
- The engine returns `suggestions`: Japanese-side suggestions ordered by S (then cost, then rank), at most 5,
  followed by English-side corrections (at most 3, in their existing order). A key whose records are all already
  shown as tier 0 is not a suggestion. `didYouMean` stays in the result object for compatibility.
- Chips are produced only when the near search ran (the gate of study 1.2) or a variant / tier-1 key exists; a
  query that is itself a common word and has no tier-1 or variant key gets no bar.
- The chip shows the key in the script the user typed: LATIN query -> the romaji key (`kaisha`); KANA query -> the
  kana reading of the best record; English correction -> the corrected English text. After it, smaller and dim, the
  best record's headword (`会社`). `title` = the reason label. A chip is a `<button>`; tapping it puts its text into
  the search box and searches (one history step, so Back returns to the previous query).
- Bar text when the typed query has at least one tier-0 or tier-1 hit in any group:
  `Did you mean:` + chips.
  Otherwise: `No exact match for "<typed>". Did you mean:` + chips.
  The bar is one line that wraps; chips have a 36 px minimum height and 8 px gaps.
- The result list under the bar is not shortened: near hits remain listed under the "Did you mean" divider with
  their reason labels, as today. The chips are shortcuts, not a replacement.

### 21.3 Ruling 2026-11-13 (owner): chips show the spelling only
- A chip shows ONLY the key in the script the user typed (`kaisha`, or かいしゃ for kana input, or the corrected
  English text). No headword and no kanji on the chip: one spelling can stand for many words. `title` keeps the
  reason label. This overrides the "After it, smaller and dim, the best record's headword" sentence of 21.2.
- KANJI queries and text input (the "Words in this text" case) get no chips and no yellow bar from this section.
- Tapping a chip searches that spelling, so the list below shows every entry with that reading.

### 21.4 Rulings 2026-11-13 (coordinator, after the first chips build)
- The tier-1 exception of 21.1 applies only when the group also has a tier-0 hit without the common flag (`gakko`).
  Without one, tier-1 hits are ordered by S with the rest (`naiso`: 内緒 before 内装). Confirmed as built.
- English corrections become chips only when the Japanese side has no good guess: no Japanese tier-0 hit and no
  Japanese suggestion with S <= 9. A correction that finds no entry is never offered. (`kaisa` no longer offers
  `laksa`; `dictonary` still offers `dictionary`.)

### 20.1 Ruling 2026-11-13: the app-update button always ends in a final sentence
Verified by the owner on the phone: the button downloaded a newer version. Added so that nobody waits on "Checking":
1. The page first reads the website's `shell.json` (15 s limit). Failure -> `Could not reach the update server. Check
   the internet connection and try again.`
2. If the website's `built` is not newer than what the app has -> `The app is up to date.`, or, when a newer version
   is downloaded but not yet in use, `The newest app version (<version>) is already downloaded. Close the app fully
   and open it again to use it.`
3. Otherwise the download starts and the line shows `Downloading app version <version> (<N> seconds).`, then either
   `A newer app version was downloaded (<version>). Close the app fully and open it again to use it.` or, after 60
   seconds, `The download did not finish within 60 seconds. The connection may be slow. It may still finish in the
   background; press the button again in a minute.`
A second press while a check runs is ignored.

### 21.5 Ruling 2026-11-13 (owner): the suggestion bar is one thin row
- The bar never wraps. One row: 12 px lead text, pills 24 px high with 13 px text and 9 px side padding, 6 px gaps,
  3 px bar padding (total height about 30 px). When the pills do not fit, the row scrolls sideways (no scrollbar shown).
- Each pill's tap area extends 6 px above and below the visible pill.
- Lead text without an exact match is shortened to `No exact match. Did you mean:` (the typed text is visible in the
  search box). This overrides the wrap, 36 px and 8 px values of 21.2.

## 22. Furigana over its own kanji (added 2026-11-14, owner's report on 地団駄踏む)

- Before: the whole reading stood as one line above the whole word. On 地団駄踏む the line じだんだふむ looked like the
  reading of 地団駄 alone.
- Rule: result cards and the entry page header show the reading as furigana (`<ruby>`) over the part it belongs to.
  The written form is split into kana runs and other runs (kanji, 々, digits, letters). The kana runs are fixed
  points in the reading; every other run gets the reading text between them. 地団駄を踏む + じだんだをふむ ->
  地団駄(じだんだ) を 踏(ふ) む. Katakana and hiragana count as equal for the match.
- Granularity: one reading per kanji RUN, not per single kanji (the data has no per-kanji readings).
- Fallback: when the reading does not fit the form (一ヶ月 / いっかげつ) the old plain reading line is shown.
- KNOWN ISSUE (owner's ruling 2026-11-14, left as is): some words can be cut in more than one way, because a kana
  of the word also occurs inside the reading of the kanji next to it (物の怪 / もののけ: も-の-のけ or もの-の-け).
  The app cannot tell which cut is right. For these words it makes no cut: ONE reading over the WHOLE word. Detection:
  the shortest-parts-first split and the longest-parts-first split differ. Proper fix, not planned: ship per-kanji
  readings (JmdictFurigana data file) with the words pack; estimate about 150k tokens plus a bigger data download.
- Highlight marks (typed length) are kept: on the furigana for reading matches, on the base text for written matches.
- Code: `furigana()` and `rubyHtml()` in `app/render.js`. Row lists (Favorites, starts-with) keep reading beside word.

## 23. Back button: one history step per screen state (added 2026-11-14, owner's report: Back closed the app)

- Cause: while typing, the app REPLACED the current history entry, so the first query overwrote the start screen's
  entry; one second later it pushed the same query again. Back then hit a twin entry (nothing changed) and the next
  Back left the app. A query typed less than a second before opening an entry had the same loss.
- Rule: the current entry is "settled" when it is the start screen, a query that stayed 1 second or was confirmed
  (Enter, suggestion chip, recent search), an entry page, Favorites or Settings, or any entry reached by Back /
  Forward. A query change on a settled entry PUSHES a new entry; on an unsettled entry it REPLACES (no step per
  letter). Opening an entry page or a panel settles the query under it.
- Clear button: same rule (it is a query change to the empty query).
- Twin guard: when text is typed and deleted again within a second, the current entry repeats the entry below it;
  Back then takes one more step so that every press changes the screen.
- Result: Back leaves the app only from the first screen of the session. No native code; `app/main.js` only.

## 24. Search-only spellings are not shown (added 2026-11-14, owner's ruling)

- JMdict marks some spellings as search-only (tags `sK` for written forms, `sk` for kana forms). Example: the entry
  地団駄を踏む also lists 地団駄をふむ. They exist so that a search for them finds the word; they are not for display.
- Before: the words pack stored every spelling in `k` / `r`, and a card whose match was a search-only spelling showed
  it as the headword (search 地団駄 showed a card 地団駄をふむ).
- Rule: `build/lib/packs.mjs` puts search-only spellings in `rec.h`. `rec.k` / `rec.r` hold only spellings to show.
  Search keys and frequency ranks still use every spelling, so search results and their order do not change.
- The app never shows `rec.h`. `sentenceKeys()` (`app/search/entry.js`) still uses it, so example sentences written
  with a search-only spelling are still found.
- A record whose kana forms are all search-only keeps them all in `r`.
- Count on 2026-11-14: 20,849 search-only spellings hidden in 219,040 word records.

## 25. Pitch accent (added 2026-11-14, board row pitch-accent)

### 25.1 Source
- UniDic, contemporary written Japanese (`unidic-cwj`), newest release from NINJAL: `unidic-cwj-202512`,
  https://clrd.ninjal.ac.jp/unidic_archive/2512/unidic-cwj-202512.zip (light package, about 660 MB, compiled `sys.dic`).
  Used under the BSD 3-clause option of its triple licence (GPL 2.0 / LGPL 2.1 / BSD). Kanjium is NOT used (its origin
  is disputed).
- Downloaded ONLY inside the CI data job (`build/lib/pitch.mjs`). Never downloaded or built on a local machine.
- `unzip` (system tool, one child process) streams one member of the zip: `lex.csv` when the zip has it, otherwise
  `sys.dic`, whose feature-string section (after the 72-byte header, the double array and the token table) holds one
  UniDic feature line per entry. The BSD licence file of the zip is stored in `pitch.json` ("license"); no zip
  without one is used (the build fails).
- Feature fields used (UniDic 3.x / 2023+ layout, 0-based): orth 8 (written form), kana 20 (reading, katakana),
  aType 24 (accent type, e.g. `2` or `0,3`; `*` = no data). Kana are converted to hiragana.

### 25.2 Join to the words pack
- Kanji records: key `<first kanji form>\t<first kana form in hiragana>`. Value = the accent values of the UniDic
  entries whose (orth, kana) equals (kanji form, first kana form) exactly; the record's kanji forms are tried in order
  and the first one with an exact pair wins (forms of the same JMdict entry, same reading). Values of several UniDic
  rows with the same pair are merged (first seen order, duplicates removed).
- Kana-only records: key = the first kana form in hiragana. Used only when every UniDic entry with that kana has the
  same accent set (はし: 箸 1, 橋 2, 端 0 -> no pitch for a kana-only はし record).
- UniDic rows with part of speech 2 = 固有名詞 (proper nouns: surnames, place names) count for a pair only when the
  pair has no other row: the first CI build gave 橋/はし = "1,2" (a surname row carried 1); skipping proper nouns
  outright lost 東京/とうきょう (place-name rows only). Now 橋 -> 2 and 東京 -> its place-name value.
- No match = no pitch. Never guessed, never another reading's accent. Values larger than the mora count of the
  reading are dropped.
- "First kana form" here and in 25.4 = the first of the record's kana forms after SPEC 27.2 ordering (readings with
  a priority tag first).

### 25.3 Pack `pitch`
- One file `app/data/pitch.json`: `{ "source": "unidic-cwj-202512", "url": ..., "license": "<BSD text>", "a": { key: "2" | "0,3" } }`.
- Listed in `version.json` with `files`, `hash`, `gz` like every pack (SPEC 14.2); app updates download it alone when
  only its hash changed. `tools/reuse-data.mjs` and `build/verify-data.mjs` require it.
- The worker loads it when the first entry page opens (not at start); a failed load only hides the line.
- CI check (`build/verify-data.mjs`, runs on the rebuild and the reuse path): 橋/はし must be 2 and 箸/はし must be 1,
  more than 10,000 keys, BSD text present.

### 25.4 Display (entry page only, section 1, the line after the romaji)
- The first kana form, high morae with a line over them (CSS `border-top`), `ꜜ` after the accent-nucleus mora, then
  `[n]` in muted grey. Several values: one pattern per value, comma-separated.
- Morae: small ゃゅょぁぃぅぇぉゎ (and katakana ャュョァィゥェォヮ) join the mora before them; ー, っ and ん are morae of
  their own.
- Pattern for type n: n=0 -> mora 1 low, the rest high, no ꜜ; n=1 -> mora 1 high, the rest low;
  n>=2 -> mora 1 low, morae 2..n high, the rest low.
- Code: `app/search/pitch.js` (pure; also used by the build), `pitchOf()` in `app/search/entry.js`, CSS `.pitch`.

## 26. Entry extras (added 2026-11-14, board row entry-extras)

### 26.1 Romaji on result cards
- Every result card shows `kanaToRomaji` of its reading (of the headword when the headword is kana) as a small muted
  line (11 px) at the bottom of the word block, under the headword and its furigana.
- Settings: fieldset "Result cards", checkbox "Romaji on result cards", default ON, stored as `nj-card-romaji`.
  Off adds the class `no-card-romaji` to `<html>`, which hides the line (no re-render).

### 26.2 Speaker button (entry page only)
- A speaker button at the end of the romaji line of the entry header (directly under the reading; with furigana the
  reading sits over the headword). It speaks the first kana form, never a kanji form.
- Android app: native TTS via `@capacitor-community/text-to-speech` 8.0.2 (pinned, Capacitor 8), `lang: 'ja-JP'`,
  `rate: 0.9`; shown only when `isLanguageSupported({ lang: 'ja-JP' })` says supported.
- Web and desktop: `speechSynthesis` with the first voice whose `lang` starts with `ja`, rate 0.9 (waits up to 3 s for
  `voiceschanged`).
- No Japanese voice: the button stays hidden (it is rendered `hidden`; `main.js` unhides it once a voice is found).
- No network calls, no recordings, no new data.

### 26.3 Phrases with the headword
- No tabs (SPEC 10.2: everything visible without clicks). One section "Phrases with <headword>" after
  "Words that end with": up to 20 words-pack records whose written form contains the headword somewhere other than its
  start or its end; records listed under "start with" or "end with" (and the record itself) are excluded.
- Same row format, same omission rules (no names, no kana-only headwords, omitted when empty), same substring scan
  over the `k` key string with the 2,000 scanned-hit cap of 17.5, ordered by the usual rank.
- Real data 2026-11-14: 気 -> 一気に, 人気者, お気に入り ...; 学校 -> 小学校区, 中学校区 ...; 気をつける is a
  "start with" row, not a phrase.
- Code: `middleRecords()` in `app/search/entry.js`.

## 27. Typo round 3, parts 2-4 (added 2026-11-14, board row typo-round-3; owner rulings 2026-11-14)

Part 1 of the round (typos inside a half-typed word, design/typo-study.md open question 5) is NOT built: ruled out
by the owner.

### 27.1 Wrong kanji with the same reading (design/typo-study.md 2.13, open question 6)
- Trigger: the query contains kanji (query kind KANJI) AND the whole query (NFKC) is not a key of space `k` of the
  words pack.
- One substitution at a time: for each kanji position, the kanji that share an on or kun reading with it in
  `kanji.json` (on readings and kun readings in hiragana, okurigana dot and dashes removed: か.く -> かく), most
  frequent first (KANJIDIC `f`, unknown last, then code point), at most 30 per position.
- A swapped form is kept only when it is a key of space `k` AND a shown written form (`rec.k`, not `rec.h`) of a
  words record. Each form takes the best rank of its records; forms ordered by that rank (usual commonness).
- At most 3 forms are shown as chips in the suggestion bar (SPEC 21), label "Same reading, other kanji"; they replace
  the bar's other chips for that query and are never mixed into the results. A tap searches the chip text.
- Example (real data 2026-11-14): 講議 -> 抗議, 講義, 区議. 感違い -> 間違い only: 勘 (the intended kanji) is not among
  the 30 most frequent kanji read カン. Known limit of the 30 cap, accepted.
- Look-alike kanji (未/末): NOT built. The only table found was Yencken's stroke edit distance / similarity matrices,
  reported as CC BY 3.0 by the R package kanjistat (GPL 3, which also mixes in Kanjium and KanjiVG data); the licence
  was not confirmed at the original source, so it is not redistributed.
- Code: `kanjiSlipChips()`, `sameReadingKanji()` in `app/search/engine.js`.

### 27.2 Common reading ranks higher (design/typo-study.md 4.2 e)
- Data: `build/lib/sources.mjs` reads, from JMdict_e.gz, every kana form (`reb`) that carries a `re_pri` tag (any
  value). `build/lib/packs.mjs` writes `rec.rp` = indexes into `rec.r` of the shown kana forms with re_pri (omitted
  when none). The words pack changes (one download of the words pack for installed apps).
- Search: in the reading comparator, when two hits have the same tier and the same mistake cost, the hit matched
  through a kana form with re_pri (its canonical romaji equals the hit key) goes first; then the old order (S, rank).
  Records without `rp`, names, Wiktionary and written-form hits count as "without".
- Entry page: readings with re_pri are listed first (`readingsByPriority()` in `app/search/pitch.js`): the reading in
  the header, the romaji, the speaker, the pitch line and "Other forms" follow that order. The entry address keeps
  `rec.r[0]` so favorites and links stay valid. Result cards are unchanged.
- The SPEC 7 acceptance searches must pass unchanged; if one changes, it is reported, not edited.

### 27.3 Searches with no results (design/typo-study.md open question 8)
- Stored on the device only (localStorage `nj-missed`), never sent: the last 100 searches that returned zero results,
  each `{ q, d }` (query text, UTC date YYYY-MM-DD), newest first, one copy per query (a repeat moves to the top).
- A search counts when it is finished (the same moment it enters Recent: stayed 2 seconds, Enter, a chip) and its full
  result had no group while every pack was loaded.
- Settings: fieldset "Searches with no results" with the list, "Copy all" (one line per search, `date<TAB>query`) and
  "Clear".
- Code: `addMissedTo()`, `missedText()` in `app/favorites.js`; UI in `app/main.js`.

## 28. Copying words, one-kanji searches, the -n negative (added 2026-11-17, owner's report)
Owner's report: words and kanji could not be selected or copied on the search screen or the entry page; pasting 覆
alone did not list 覆す; kutsugaesan (覆さん) did not list 覆す.

### 28.1 Copying
- Cause: the card headword was a link. A browser drags a link instead of selecting its text, and a long press on a
  link on Android does not start a text selection.
- The card headword is now `<span class="hw" role="link" tabindex="0">` (plain text). A tap anywhere on the card still
  opens the entry; Enter on the focused headword opens it too. Lost on purpose: Ctrl+click on the headword no longer
  opens a new tab.
- Furigana (`rt`) has `user-select: none`: a selection over a headword copies the word alone (覆す, not 覆くつがえす).
  The reading can be copied from the romaji line and the pitch line.
- Copy button (`copyHtml()` in `app/render.js`, class `cp`, 36x36 px, 18 px icon): after the headword on every result
  card, after the headword on the entry page, and under the big character of every "Kanji in this word" block. One
  tap copies that text (`copyText()` in `app/main.js`); the icon shows a check mark for 1.5 seconds, or a cross when
  the clipboard is blocked. The button never opens the entry page.

### 28.2 One-kanji searches
- A KANJI query of one character now also gets tier 2 (written forms that start with it, max 200 in rank order) and
  "contains" (max 100). Before, both needed 2 characters, so 覆 listed only the word 覆 (ふく).
- Order is unchanged: exact first, then prefix (common first, then rank), then contains. Real data 2026-11-14:
  覆 -> 覆, 覆う, 覆す, 覆る, 覆面.
- KANA and LATIN queries are unchanged (their prefix tier still needs 2 letters).

### 28.3 Negative in -n and -nu
- New deinflection rules: negative stem + ん (`negative (-n)`) and + ぬ (`classical negative (-nu)`) for ichidan,
  godan, 来る and する (覆さん, 知らん, 食べん, 来ん, せん; 覆さぬ).
- Known side effect, accepted: a short kana noun that also parses as such a form lists the verb after the exact
  hits (ねん -> 年, 念, then 寝る with its note). Same behaviour as the existing て / た rules.

## 29. Other ways to split a pasted text (added 2026-11-20, owner's report)

Report: a pasted text can often be cut into words in more than one way (くるまでまつ = くるま / で / まつ or
くる / まで / まつ), and the page showed only the one split it chose. Now the other splits are listed too.

### 29.1 What is listed
`segmentText()` (`app/search/segment.js`) also returns `alts`. The chosen split of 19.1 stays as it is. Two kinds of
alternative are looked for, per run of word characters, only among the first 60 words (the ones shown):
- A. Moved boundary. For every stretch of 2 to 4 neighbouring chosen segments: the lowest-weight paths over the same
  characters that use only allowed word edges (29.2) and cut at none of the chosen cut points inside the stretch.
  So every alternative is the smallest change of its kind, and two stretches never give the same alternative.
  At most 2 per stretch; one that only cuts another kept alternative of the same stretch finer is dropped.
- B. One chosen word cut in two. Only the pattern "word of 2 or more characters matched by rule 1" + "function word",
  in either order, where the function word is one of the particles of 29.2 or a 2-character function word (17.4).
  This is the 今日は -> 今日 / は case. A plain compound is never offered in pieces (学校 is not 学 / 校).

### 29.2 Weights and limits
- Edges matched only by the names pack (rule 4) are not used in alternatives: nearly every short kana string is a name.
- A one-kana piece other than は が を に で と も の へ や か ね よ な weighs 8 more inside an alternative
  (い, ん, き, す and the like made most of the junk rows on real text).
- An alternative is kept when its weight is at most 10 above the chosen weight of its stretch; for kind A, plus 5 for
  every piece it has more than the chosen split (a piece costs at least 10).
- The same change at two places of the text is listed once. At most 5 alternatives per text: the 5 with the smallest
  weight difference, shown in text order.
- Checked on the real packs with 21 sentences (2026-11-20): 13 of them get 1 to 3 rows, 5 get none, the tongue twisters
  hit the limit of 5.

### 29.3 Display
- Directly under line 1 (17.4): the small line `Other ways to split:` and one row per alternative: its pieces as
  chips, then, small and dim, `instead of <the chosen pieces joined by " / ">`.
- A chip of such a row behaves like a chip of line 1: it scrolls to its word's item and flashes it.
- The list stays in text order (ruling 2026-11-20, owner: no second block at the end, so a word from the middle of
  a long text is found in the middle of the list). Every word is placed by the character it starts at; at the same
  character the chosen word comes first (second ruling 2026-11-20: くるまでまつ lists くるま, くる, まで, で, まつ).
  A word that only an alternative uses has a coloured left edge and the small label
  `Other split: <its pieces joined by " / ">` above it, once per run of words of the same alternative. Same card / compact-row rules as 17.4.
  A record the chosen split also uses is shown once, at its chosen place, without the edge.
- The count in the group title stays the word count of the chosen split.

### 29.4 Acceptance (real packs, `tools/query.mjs --accept`)
くるまでまつ lists くる / まで; ここではきものをぬぐ lists で / はきもの; 今日は学校に行きたくない lists only 今日 / は;
彼は人気のない公園にいた lists 人気 / の / ない; ばあさんどれい lists ばあ / さんど / れい;
あなたのことがすきだからです lists nothing; すもももももももものうち lists 5.

## 30. A word typed partly in kana (added 2026-11-21, owner's report on 嵩にきて)
Owner's report: 嵩にきて found nothing but a split into 嵩 / に / き / て, although 嵩に着る and 笠に着て both worked.
Cause: the written-form search and the deinflection only knew the spellings the dictionary lists. A spelling with
one of its kanji typed as kana (着 as き) was no key.

### 30.1 Rule
- A text piece F is "K with part written in kana" when a record has a written form K and a reading R such that:
  every kana of K stands in F and in R; every other character of K is either kept in F, or replaced in F by exactly
  the kana it takes in R; at least one character is replaced; at least one kanji is kept.
  Hiragana and katakana count as equal. 嵩にきる = 嵩に着る (かさにきる), 気もち = 気持ち, こん虫 = 昆虫, 友だち = 友達.
- Inflected forms: the piece is deinflected first (same rules and part-of-speech check as 4.8), so 嵩にきて and
  取りけした are found. Note of such a hit: the usual deinflection note, naming the written form
  (`嵩にきて is the te-form form of 嵩に着る`). Without inflection: `<typed> is <written form> with part written in kana`.
- When several written forms of one record fit, the longest is named (気持ち, not 気持).

### 30.2 Where it applies
- Text splitter (17, 19): rule 5, tried after rules 1 to 3 (words, deinflection, Wiktionary) and before rule 4 (names).
  Edge weight 10 + P(rank) + 8. So a pasted sentence shows 嵩にきて as one piece.
- Search of a KANJI query without a tier-0 hit: when the whole query (2 to 12 characters) is such a word and its edge
  weighs at most 10 more than the best split of the query, the record is a tier-0 hit (after every true hit) and the
  "Words in this text" group is not shown. こん虫 lists 昆虫 although こん / 虫 is the lighter split.
- A true written form always wins: 友だち and 子ども are dictionary spellings and are found as before.

### 30.3 Guard against particles
- A LAST kanji of K typed as ONE kana out of は が を に で と も の へ や か ね よ な is refused:
  首と is 首 + と, never 首都; 彼が is never 彼我; 日ので is never 日の出.

### 30.4 Speed and limits
- The splitter does not test every piece against every key. For each kanji of the text it walks the keys that hold
  that kanji (list built once per kanji, 300 kanji remembered) and lays each key over the text around it. A kanji
  typed as kana is checked first against that kanji's own readings in the kanji data (on, kun stem, name readings;
  voicing ignored; small っ for readings in つ く ち き). Only keys that pass get their record read (6000 remembered).
- Known limit: a word read as a whole (今日 = きょう) is not found when typed partly in kana, because its kana are no
  reading of the single kanji. Without kanji data the check is skipped (slower, same results otherwise).
- A kanji stands for at most 6 kana; an inflected ending is at most 8 kana.
- Measured on the real packs 2026-11-21 (node, PC): 96-character text 45 ms (6 ms before), 500 characters 94 to
  139 ms (18 to 35 ms before).
- Code: `app/search/mixed.js` (`mixedSpans`, `mixedNote`), `segment.js` (rule 5, `mixedWhole`), `engine.js` (`mixedHits`).

### 30.5 Acceptance (real packs, `tools/query.mjs --accept`)
嵩にきて lists 笠に着る first as a te-form; こん虫 lists 昆虫 first; 首と肩 stays 首 / と / 肩.
Checked by hand on the real packs the same day: 30 partly-kana spellings found, 30 kanji + particle inputs unchanged.

## 31. Brackets and the text inside them are left out of a query (added 2026-11-21, owner's request)
- Why: ReadEra copies a word with its furigana as `嵩(かさ)にきて`.
- Setting `Ignore brackets and the text inside them` (Settings > Search, checkbox `ignorebrackets`, storage key
  `nj-ignore-brackets`), ON by default (coordinator's choice: pasted furigana never helps a search).
- When on, `stripBrackets()` in `engine.js` removes every closed pair of round brackets, half or full width, with its
  content, nested pairs too, and Aozora ruby `《...》` together with its start mark `｜`. A bracket that is not closed
  stays. A query that would become empty is kept as typed. The search box keeps showing what was typed.
- When off, the page sends `keepBrackets: true` and the query is searched as typed.

## 32. Owner's bug batch 2026-11-26
Rulings by the coordinator, one line each; acceptance rows in `tools/query.mjs --accept` (rows "32.x"), unit tests in
`test/bugbatch.test.mjs`, page tests in `test/scroll.test.mjs`.

### 32.1 An i-adjective stem in し is a word
- Ruling: 悩ましい without its い (悩まし) is a valid piece in the splitter and in a single-word search (kanji, kana,
  romaji `nayamashi`), labelled "adjective stem". Code: deinflection rule し -> しい (adj-i only; the stem before し
  must not be empty). 悩ましボディを -> 悩まし (悩ましい) / ボディ / を.

### 32.2 A kanji that matches no word gets its kanji row
- Ruling: every kanji of a piece that matches no word (shown as an unknown piece) gets its KANJIDIC entry (meanings,
  on and kun readings) as its row in the word list, at its place in the text. In line 1 that kanji is a chip (dashed
  border) that scrolls to the row. The row links to a search for the kanji alone (28.2: the words that hold it).
  A kanji without KANJIDIC data stays dim text. Result shape: `{ pack: 'kanji', kanji, kd: { m, on, kun } }`;
  `store.getRecord('kanji', ...)` is null.
- Why a single kanji shows alone in a split (owner's question): a kanji is its own piece only when no dictionary
  word starts at that character and fits the text after it; 悩 in 悩ましボディ was alone because 悩まし was no word
  before 32.1.

### 32.3 Kana in brackets after a kanji is a reading
- Ruling: brackets right after a kanji that hold only kana (round, half or full width, and Aozora 《...》) are a
  reading given by the text (game / novel furigana). The split follows the bracket setting as before (31: on =
  left out). When the setting is on, the "Words in this text" group also shows the line
  `Reading given in the text: <the reading>` (its words as chips) and lists the words of that reading after the main
  words, under the label `From the reading in brackets` (a word the main split already lists is not repeated).
  Brackets holding anything else: unchanged (31). With the setting off the text in brackets is part of the split.
  A query that has no "Words in this text" group (one word, e.g. 嵩(かさ)にきて) shows no reading line.
- Code: `bracketReadings()` and `textGroup()` in `engine.js`; `READING_LINE`, `.readline` in `render.js`.

### 32.4 Nearest Jisho additions (words the data lacks)
- Ruling: a small hand-made word list shipped with the APP CODE, not with the data: `app/search/additions.js`
  (`ADDITIONS`), source label `Nearest Jisho additions` (tag on cards and the entry page; field `src: "nj"`). Each
  record has the words-pack shape (SPEC 3) with JMdict part-of-speech codes, so deinflection works. No data rebuild,
  no data release.
- Ranking: common flag set, rank ff = fn = 15000 (a mid-frequency word, P = 7 of the SPEC 18 table).
- Merge: `PackStore.loadPack('words')` appends the records after the last data record (ids n, n + 1, ...) and inserts
  their keys into the r, k and e key spaces (`mergeRecords`, `mergeKeys` in `packs.js`: one pass, keys stay sorted)
  before the lazy indexes are built. So the worker, `tools/query.mjs`, the text splitter, the partly-kana search
  and the entry page all see them. A record is skipped when the pack already has one of its forms with one of its
  readings (a later JMdict that gains the word wins). `new PackStore(readFile, { additions: false })` turns it off.
- First entries: くちい (adj-i; full (stomach); satiated; sated), 血判状 (けっぱんじょう; n; written pledge sealed with
  blood; blood-sealed oath). Neither is in JMdict (jisho.org API) nor in the Wiktionary pack (checked 2026-11-26).
- New deinflection rule for the i-adjective + なる: くなる -> い, "become (-ku naru)" (くちくなった -> くちい).

### 32.5 A one-kanji piece after a noun is read as a suffix
- Ruling: a one-kanji piece directly after a noun piece (a record with a sense tagged n, n-adv, n-t, n-pr or n-suf)
  takes the record whose part of speech includes a suffix tag (suf, n-suf) and whose reading is an on reading of the
  kanji (KANJIDIC), best rank first. Applies to the class (状, 的, 性, 化, 者, 家, 式 ...). Only the record shown
  changes; the split and its weights stay. ゼリー状 -> 状 = じょう, not 様 (さま). Code: `suffixAfterNoun` in
  `segment.js`.

### 32.6 Stem suffixes
- Ruling: deinflection of stem suffixes, each with its own label:
  na-adjective + げ / さ / そう / すぎる / らしい; i-adjective stem + げ / さ / そう / み / すぎる / がる (さ, そう, すぎる
  existed with their old labels); noun + っぽい / らしい.
- Labels (`STEM` in `deinflect.js`): -ge: seeming, looking; -sa: the degree of it (noun); -sou: looks like;
  -sugiru: too much; -rashii: seems, typical of; -mi: the quality of it (noun); -garu: shows signs of feeling;
  -ppoi: -ish, like. Only the -ge label was given by the ruling; the others are the worker's wording.
- Note of such a hit: `<typed> is <base> + <label>` and the other rules of the chain in brackets
  (`うろんげ is 胡乱 + -ge: seeming, looking`, `寒がって is 寒い + -garu: shows signs of feeling (te-form)`).
- A word with its own entry stays first: an exact match (悩ましげ) is a true tier-0 hit as before; among deinflected
  hits, and in the splitter's choice of record, a base + stem suffix comes after an own entry (寒がって: 寒がる, then
  寒い).
- uronge / うろんげ -> 胡乱 first; 胡乱げ is one piece.

### 32.7 A particle before a kanji is not part of a partly-kana word
- Ruling (mirror of 30.3): rule 5 refuses a match whose kana part is a single leading kana that is a particle
  (も は が を に と で の へ や か), when a kanji word ends right before it and the rest is a word by rule 1 to 3.
  尻も掻いて -> 尻 / も / 掻いて (掻く), not 藻掻く. も掻いて alone is still 藻掻く. Code: `refuseAt` in `segment.js`.

### 32.8 Masu-stem endings after derived stems
- Ruling: ながら, つつ, たがる, そう were added to the masu-stem endings (たい, すぎる, なさい, ます ... existed). They
  chain after the derived stems (causative, passive, potential, causative-passive), which conjugate as ichidan verbs.
  shobotsukasenagara / しょぼつかせながら -> しょぼつく, "causative + while (-nagara)".

### 32.9 toranu tanuki
- Works on current code: `toranu tanuki` and `とらぬたぬき` list 捕らぬ狸の皮算用 first in "Japanese words", in
  `tools/query.mjs` and in the page (headless Chrome, 2026-11-26).

### 32.10 Where the result list stands (scroll)
- Ruling: a new result set always shows from the top (scroll 0) unless the query is unchanged (a pack arrived, the
  full result after the fast one). Opening an entry page or expanding "more" scrolls so the opened item's header is
  at the top of the view (below the sticky search row): the entry page opens at its top; "Show more" puts the first
  new card of that group at the top; "More examples" puts its card's header at the top. Back (23) returns to the
  exact scroll position the list had before: from an entry page, a panel, or another query.
- Code (`app/main.js`): `placeList()` after every result; `scrollToTop()`; `writeQuery()` saves the list's scroll
  position in the history entry it leaves; `route()` gives it back when that query's results arrive; a `#q=` link
  inside the list ("N other entries for X", a kanji row) is a history step like a suggestion chip.
- Not changed: a chip of line 1 (17.4) still scrolls only as far as needed to show its whole item.

## 33. Back goes one visible state back (added 2026-11-26, owner's report; extends 23)
Owner's report: after opening a word, or a word from inside a word, the Android back gesture sometimes went to the phone's
home screen, or not to the state he expected.

### 33.1 Cause
- Android app: the shell is generated by `npx cap add android` with no back handling of its own, and Capacitor 8's
  core has none either; only the `@capacitor/app` plugin turns the back gesture into a WebView history step. The
  plugin was not installed (`packaging/android/package.json`), so the gesture never reached the page's history: the
  activity closed (Android 12+ moves the app to the background, which looks like "exits to the home screen", and the
  app shows the same screen when opened again). The JS history model of 23 was therefore never used in the app.
- Page: an entry page reached by Back opened at its top (its scroll position was not kept); a first visit straight to
  an entry or a search had nothing below it, so Back left the page from there.

### 33.2 Rulings
- Every screen state the user can see is one history step, in order: results list (one per committed query; typing
  does not add a step per letter, 23) -> entry page -> another entry or a search from a link -> ... Back goes exactly
  one step back to the previous visible state, with its scroll position (32.10). Back leaves the app only from the
  empty start screen.
- One helper takes every step: `pushStep(url, state)` in `app/main.js` stores the scroll position in the entry it
  leaves, then pushes. Used by: a committed query (typing that settles, Enter, suggestion chip, recent search,
  Clear), an entry page (result card, function-word row, Favorites row, "Words that start / end with", phrases),
  Favorites and Settings, and `followLink()` for every `#w=` / `#q=` link inside the list, the entry page and
  Favorites ("N other entries for X", a kanji row of 32.2). The entry page has no kanji page and no links inside
  glosses; the kanji blocks are not links.
- Back to an entry page, Favorites or Settings restores its scroll position (`storedScroll()`; an entry page after
  its data arrives).
- A first visit straight to an entry, a search or a panel (history length 1) gets the empty start screen put below it.
- Android app: `@capacitor/app` 8.1.2 is a dependency of the shell. `main.js` listens to its `backButton` event:
  when the WebView can go back, `history.back()`; when it cannot and the screen is not the empty start screen, the
  start screen is shown; on the empty start screen, `App.exitApp()`. Without the plugin (browser) nothing changes.
- Checks: `test/history.test.mjs` walks search -> entry -> another entry -> kanji search and presses Back at every
  step (view, query, scroll, history index), until the start screen and then out; the same walk in headless Chrome on
  the real data (2026-11-26) gave the same states and scroll positions. Not checked: the gesture on a real phone.

## 34. Outside audit R-001 (2026-11-26)
Source: `carbon/R-001-answer.md` (19 findings by an outside model that could not run code; every claim was checked
against the code before a change). Rulings by the coordinator; one line per finding. Unit tests `test/audit.test.mjs`,
page tests `test/audit-page.test.mjs`, acceptance rows "34.x" in `tools/query.mjs --accept`.

- 34.1 Kana and kanji pieces with a homophone: the splitter now also tries deinflection when a true match exists. A
  deinflected word wins the piece when its frequency band P is lower than that of every true match (しろ = する, not
  白; くれ = くれる, not 暮れ; 来た = 来る, not the interjection 来た); same band: the true match stays (あれ = 彼, not
  ある). Among such winners a common word goes first (くれ = 呉れる, not 抉る read くる). A stem suffix (32.6) never
  wins this way. New rule: くれる (v1-s) imperative くれ. `te` + subsidiary verb chains were NOT added: the two pieces
  (助けて / くれ) now each show the right word. Not fixed: 部屋にいた still splits にい / た, because にい matches 新
  (さら / あら / にい) at the rank of the written form 新 (P 0); KNOWN row in the acceptance list, needs a ruling.
- 34.2 Conditionals and connectives: i-adjective -kattara, -kattari, -kutemo; te + mo; -naide; te + wa (-cha / -ja).
  With ない / たい they chain: 食べなかったら, 行きたかったら, 食べなくても.
- 34.3 A partly-kana word (30) whose FIRST kanji is typed as one particle kana (もはがをにとでのへやか) with text
  before it in the run is refused (駅で会った is never 駅 + 出会った). At the start of the run it is allowed (32.7). A
  partly-kana (rule 5) or Wiktionary (rule 3) piece that is also deinflected weighs + 4 more (as rule 2 does).
  Consequence: the splitter's own split of も掻いて alone is も / 掻いて; the search still lists 藻掻く first (30.2).
- 34.4 Romaji nn before a vowel or y is ambiguous: both readings are searched (tanni = たんに and たんい), ranked by
  frequency as usual. `nnAltCanon()` in `romaji.js`; deinflection also runs on the second reading.
- 34.5 Nouns tagged vs deinflect through する: 勉強した -> 勉強 (type VSN), note "... is the past form of 勉強する".
  benkyoushita finds 勉強.
- 34.6 Spoken contractions: -toku / -doku (te oku), -chimau / -jimau (te shimau), -te ku / -de ku (te iku, conjugating
  like iku), -nakya, -nakucha, and ai / oi -> ee for i-adjectives (すげえ, 知らねー = 知らない, 行きてえ = 行きたい).
  A run-final っ / ッ / ー / 〜 is a separator (weight 0) when no word takes it (やめろっ！ -> やめろ).
- 34.7 Katakana stems: deinflection also runs on the text as typed when it mixes katakana and hiragana (バグってる ->
  バグる), and with katakana okurigana turned into hiragana (喰ッタ -> 喰う). Words only the Wiktionary pack has are
  deinflected too (part of speech from the Wiktionary label: verb / 動詞, adj / 形容詞), in the splitter after the
  exact Wiktionary match, in search when the words pack has no tier-0 hit (エモかった).
- 34.8 Wiktionary build: a word is dropped only when JMdict has the same written form with the same reading (a
  homophone alone no longer drops it); Japanese Wiktionary also keeps dialect (方言) and colloquial (口語) words, with
  that label as a tag. ON by default since the second ruling of 2026-11-26 (the wikt pack is small next to words and
  names, and it holds the words JMdict lacks); `--no-wikt-wide` turns it off. The CI build of df4340b (rule off) logged
  `would add 57719 records (we 14278, wj 43441) = 266% of the current pack` (21,670 records, 6.6 MB). Every build logs
  the line (`added N records = P% of the old pack` when on). The CI build of 51d2735 logged "added 57719 = 382%", which
  counted entries later dropped for having no gloss; since the third ruling the count is taken after that check
  (real change then: 21,670 -> 72,809 records, 6.6 -> 19.5 MB). Code: `wiktKeep()`, `jmdictPairs()` in
  `build/lib/packs.mjs`.
- 34.9 Deinflection goes up to 3 chained rules (食べられていなかった, 食べすぎちゃった, 読ませたくなかった). Masu-stem
  -sou na / -sou ni (also after i-adjectives: 嬉しそうに), -nikui, -yasui, -ppanashi.
- 34.10 Irrealis + ん is labelled "negative (-n) or literary volitional (-n, 'will / let us')"; for ある (有る, 在る)
  only "literary volitional (-n, 'will / let us')": あらん is never called the negative of ある.
- 34.11 Brackets (narrows 31): left out are only (a) a round bracket right after a kanji whose content is only kana or
  only Latin letters, and (b) Aozora ruby 《...》 with the ｜ that starts its own ruby run. A bracket holding a clause
  (any kanji, punctuation, or one after a non-kanji) stays in the text and is split like the rest.
- 34.12 Entry addresses get `&n=<ordinal>` when several records share (w, r, p) (n = place in id order, kept only when
  > 0). Old addresses and favorites without n keep working (n = 0). The worker adds `n` to every result; favorites
  store it; the star and the entry page use it.
- 34.13 "Words in this text" still renders the first 60 words; a "Show more words (N)" button asks for every word
  (`textAll`) and replaces only the text group.
- 34.14 Worker: a search starts one macrotask after its message, so searches already queued behind it are read first
  and only the newest runs (fast and full). Pack warm-up (fold index, letter masks) runs in slices of 20,000 keys with a
  break between slices (`warmAsync`), so a search can run during the warm-up of the names pack.
- 34.15 Digits right before word characters start the piece: digits + a counter of 1 to 4 characters (a words record
  with a sense tagged ctr) are one piece with the counter's entry (2つ = 箇 つ, 1ヶ月 = ヶ月). Digits alone stay plain
  text (3本 = 本 ほん). Known limit: JMdict tags no counter sense for 分 (ふん), so 10分 stays 10 + 分 (ぶん).
- 34.16 Same-reading kanji chips (27.1) also work for inflected words (振り帰った -> chip 振り返った; the chip is the
  swapped text as typed) and only for queries of at most 12 characters that are not themselves an (inflected) word.
- 34.17 A tier-0 hit found only through a search-only spelling (24, rec.h) gets the note "search-only spelling of
  <word>" and does not close the near-match gate (omiage -> お土産). JMdict <re_restr> is kept in the words pack as
  `rec.rr` = { reading: [written forms] } (next data build); cards, the text splitter's partly-kana check use only the
  readings allowed with the written form (`readingsFor()` in `pitch.js`). Cards show the reading by priority
  (`rec.rp`), like the entry page. Note: ふいんき (雰囲気) and たいく (体育) are shown readings in the current data, not
  search-only ones, so the audit's examples do not trigger the note.
- 34.18 Tapping a Recent search or a suggestion chip does not focus the search box (no keyboard over the results).
  "Show more" appends the new cards to its group (open "More examples" toggles stay open).
- 34.19 Android back gesture: whether there is a step to go back to comes from the page's own step index (`i` in every
  history state, kept by `pushStep()` and `replaceStep()`), never from the WebView's `canGoBack()` (Chromium skips
  entries pushed without a user gesture there, so it could be false while the page had steps and the app closed).
  Replaces the canGoBack rule of 33.2.
- Speed (node, PC, real packs, 2026-11-26): 96-character text 48 ms, 500 characters 135 to 140 ms (30.4: 94 to 139 ms).
- 34.20 (second and third rulings, 2026-11-26) A kana-only piece that matches a words record with a written form
  through a reading that is not the record's first reading weighs 8 more in the splitter (`KANA_READING_EXTRA`),
  whether or not the record is tagged uk (the first draft excluded uk words and missed 新 = さら / あら / にい, which is
  uk). 部屋にいた -> 部屋 / に / いた (居る).
- 34.21 (second ruling) Counters JMdict does not tag, used only right after a number (ASCII or full-width digits, or the
  kanji numerals 一 to 九, 十, 百, 千): 分 (ふん / ぷん), 秒, 時, 時間, 日, 週, 週間, ヶ月 / か月 / カ月, 月, 年, 年間,
  人, 回, 個, 本, 枚, 円, 歳 / 才, 階, 匹, 冊, 台, 度, 番, 件, 杯, 点, 着 (`COUNTER_READINGS` in `segment.js`, each with its
  counter reading). The piece points at the record of that written form with that reading (a ctr sense first), and
  its row carries the note `counter`. Sound changes (いっぷん, さんぼん) are not shown: the base counter is. A number +
  counter piece competes with words by weight: 十分 (enough) and 三人 stay words where they are lighter. 10分 = 分 (ふん).
- 34.22 English corrections (4.9): the hits of the best correction (the did-you-mean one) come before those of the next
  corrections (`sub` = the correction's place). Found when the rebuilt data (JMdict 2026-11-23) ranked 必死 (for
  "desperate") above 離す for seperate; acceptance row #41.

## 35. Owner's report R-002: six classes of search bugs (2026-11-30)
Source: `carbon/R-002.md` (the six reports) and `carbon/R-002-answer.md` (the plan by an outside model, checked against
the code before each change). Unit tests `test/r002.test.mjs`; acceptance rows "35.x" in `tools/query.mjs --accept`
(the owner's six inputs first, including the full sentence of report 6).

Common rule (35.1, 35.2, 35.6): a "derived" match (a stem suffix of 32.6, a repeated form, a particle left out) always
comes after the typed text's own entry: in search it is a tier-0 hit with sub 2.5 (after every true and plainly
deinflected hit), in the text splitter it never wins over a true match (`isDerivedLabel` in `deinflect.js`).

### 35.1 -げ on nouns and verb stems
- Noun (n, vs) + げ: 思案げ = 思案 + `-ge: seeming, looking`. Masu stem + げ (godan and ichidan): ありげ = ある,
  心得げ = 心得る. i-adjective stem in さ + げ: なさげ = ない, よさげ = よい.
- Guard: a noun or verb -げ needs at least 2 characters before げ (逃げ is never 煮る + -ge, 影 never 蚊 + -ge).
- In search, a kana noun + げ is not offered when the typed text is a word of its own (まつげ = 睫毛, never 松 + -ge).
- Not added: げな / げに as one piece (思案げに stays 思案げ / に).

### 35.2 A word typed twice
- XX with X of 2 or more characters: X is a verb masu stem (にじりにじり = 躙る, あえぎあえぎ = 喘ぐ), or X is itself a word
  whose part of speech is an adverb, a sound word (on-mim), an interjection or an adjective (ぴくりぴくり = ピクリ). X + an
  inflected X (巡り巡って = 巡る, te-form). Narrowed by 35.8: only attested doublings count.
- Not offered: when the text is a word of its own (カリカリ, 時々); when XX with the second X voiced is a word
  (ときとき, tokitoki = 時々 typed without voicing: never 解く); a repeated noun (時 + 時) is never a repeated form.
- A word with its own entry wins: あえぎあえぎ lists 喘ぎ喘ぎ (JMdict has it).

### 35.3 The words inside an expression
- Which hits: a words or Wiktionary record whose shown headword has a kanji, at least 4 characters, and part of speech
  exp (or misc id / proverb; Wiktionary: phrase, idiom, proverb, 成句 ...) or one of をがにでとのはへも inside it.
- How: the text splitter runs over the headword without the edge of the whole headword and without rule 5 (30);
  kept only when every piece is a word and at least one is a function word (17.4); the parts are the other pieces, in
  text order, each record once, an inflected piece by its dictionary form (捕らぬ = 捕る). 軍配が上がる -> 軍配, 上がる;
  捕らぬ狸の皮算用 -> 捕る, 狸, 皮算用. ありがとう (no kanji) and 思い出す (no particle) get none.
- Display: compact rows at the top of the card body (`Words in this expression`; each row: word, reading, first gloss;
  a tap opens its entry page, one history step as in 33), in "Japanese words" and in "Words in this text"; the entry
  page has the section `Words in this expression` after Meanings. The idiom stays one card and one chip.
- Code: `expressionParts` (`segment.js`), `partsFor` (`engine.js`, cached, 2,000 entries), `partsHtml` (`render.js`).

### 35.4 Senses JMdict lacks
- Finding (checked 2026-11-30 in the Kaikki extract `ja-extract.jsonl.gz` of 2026-10-30): Japanese Wiktionary has the
  sense. Entry あらごと (noun, kanji form 荒事): 1. 誇張された派手な演出。… (歌舞伎); 2. 荒々しい行為。 The entry 荒事 itself
  is only the stub "あらごとの漢字表記".
- (a) Nearest Jisho additions (32.4) may add senses to a JMdict word: an item with `append: true` adds its senses with
  `src: "nj"` to the record with the same written form and reading (`Pack.patch`; English keys too), unless that record
  already has one of their glosses. Such a sense carries the tag `Nearest Jisho additions`. First item: 荒事 (あらごと)
  "rough business; violence; dirty work involving force" (the owner's words).
- (b) Data: the wikt build keeps the Japanese Wiktionary definitions of words JMdict has, as wikt records without
  r / k / e keys (never a search hit) and a new key space `j`: `<written form>\t<reading in hiragana>` (`jaCandidate`,
  `resolveJaDefs` in `build/lib/packs.mjs`; build flag `--no-ja-defs` turns it off). Matching: the entry's headword, its
  forms tagged kanji, and for a kana headword with one entry only, the kanji spellings whose "kanji spelling of" stub
  points to it (上がる -> あがる); for each such form, the JMdict records with it; no reading of its own -> the readings
  its senses name in brackets (（くさ）), else the form's only JMdict record; exactly one record must fit; an entry whose
  readings come from its senses (角: （つの）, （かど）) gives one record per reading. A kana form only for JMdict words
  without a written form, and never when the entry has a kanji form (かき is not 柿, 牡蠣). Senses: no form-of / alt-of
  stubs, no repeated parent gloss. Name entries (角 = すみ, a surname) are left out. (Matching and limits: see 35.7.)
- App: `PackStore.jaDefs(rec)` looks up the record's (written form, reading) pairs (a record without written form: its
  readings) and returns every sense (35.7). Older data without space j: nothing shown.
- Display: block `Japanese definitions` with the tag `Japanese Wiktionary` and the page link, after the senses of the
  card: open when every JMdict sense is restricted (a field tag such as kabuki, Buddh, sumo, or arch / obs / hist / obsc
  / rare); else behind the toggle `Japanese definitions (N)`. Always open on the entry page (section after Meanings and
  Words in this expression).
- Size, measured 2026-11-30 on the mini PC with the extract above and the local words pack (English Wiktionary left
  out): +69,901 records, +14.67 MB raw, +3.93 MB gzip; 64,717 of 219,040 words records get definitions, 6,437 of them
  shown open. The release build logs `wikt Japanese definitions of JMdict words (ON): N records, M keys`.

### 35.5 -すぎ and romaji of several words
- Masu stem + すぎ / 過ぎ (the noun, label `-sugiru: too much`) and + 過ぎる; the same after i- and na-adjectives
  (真面目すぎ = 真面目). ふかしすぎ = 吹かす. A verb comes before a noun + する of the same text (ふかしすぎ: 吹かす, then
  負荷する; search sub + 0.25, splitter choice).
- Romaji (spaced or not) goes through the text splitter in phase full when: it converts cleanly to kana of 4 or more kana;
  no tier-0 / tier-1 Japanese hit; no English hit at all (a hit of an English correction counts: seperate); no Japanese
  suggestion with S <= 12; the split has 2 or more words and no unknown piece; narrowed by 35.10. The group comes first.
  tasuketekure / tasukete kure -> たすけて / くれ. Replaces "never LATIN" of 17.1.

### 35.6 An idiom typed without を or が
- Only を and が may be left out (never に, で, と, の, は). Index (lazy, once): every words record with a verb or
  i-adjective sense whose written form, search-only form or reading is noun + を / が + predicate with exactly one を / が
  (only keys with a kanji next to the particle are scanned: 93 ms on the PC); keys = every spelling of the noun + every
  spelling of the predicate, in hiragana. A kana noun part needs 2 or more kana (きつく is never 気がつく, みいる never
  身が入る).
- Matched as typed or deinflected, only when there is no true or deinflected match (search: no tier-0 hit; splitter:
  after rules 1 to 3 as rule 6, weight 10 + P + 4, + 4 more when inflected). Label `を left out`; note
  `ゴマすって is 胡麻を擂る with を left out (te-form)`. 手焼いた = 手を焼く.
- 風邪ひいた lists 風邪ひく (JMdict has the particle-less form as its own entry, which wins).
- Code: `app/search/idioms.js`.

### 35.7 No definition is thrown away (added 2026-11-30, owner: "we shouldn't throw away definitions to avoid duplicates")
- English Wiktionary entries of words JMdict has were still dropped, and round 1 capped Japanese definitions at 4 (6 for
  Wiktionary records). Now: English entries are attached like the Japanese ones (wikt key space `d`); no cap anywhere.
- A definition is left out of the display only when its text is already shown on that record (`normDef`: case,
  punctuation, spaces and a leading to / a / an / the do not count). The data keeps it.
- Every JMdict record that shares a written form and a reading gets the definitions. An entry with no reading goes to a
  written form only when one record has it; a kana entry without a kanji form only to a word without one, or to the only
  record with that kana. Senses that fit no record (かき: 柿, 牡蠣 or 垣?) become searchable Wiktionary records.
- Still left out: form-of, alt-of and one-sentence "see ..." stubs, name entries, kanji-page entries, romanizations.
- Fixed from round 1: a kana bracket at the start of a sense was always cut off as a reading; now only when the entry
  lists that reading (（まれ） stays). A definition that only ENDS in "を参照。" is no stub.
- Display: toggle `More English definitions (Wiktionary) (N)` before the Japanese one; same open / closed rules.
- Size (mini PC, words pack of 2026-11-14, both Wiktionaries, old code f52e3d2 against new): wikt 142,754 -> 217,137
  records, +15.56 MB raw, 9.09 -> 12.93 MB gzip (+3.84 MB). 39,856 words get English definitions (60,229 senses), 68,675
  Japanese ones (110,263 senses); 7,391 entries fit no record and are records of their own.

### 35.8 Doublings are never invented (added 2026-11-30, owner: "you can't just invent doublings")
- A doubled stem or word counts only when attested: its own entry, a dictionary key in a spelling with kanji, or the list
  `ATTESTED_DOUBLINGS` (`additions.js`). Note: `stem of 躙る written twice: doing it again and again (a pattern, not a
  dictionary entry)` (a doubled word: `ずっと written twice: ...`).
- The list is made with `tools/make-doublings.mjs` (jiten.moe list, Tatoeba sentences of the sent pack) and read by hand:
  28 hits, 13 kept, plus にじりにじり. A blind check would certify chance: いないいない (peekaboo) as 以内, おきおき as 起きる.
- Not attested: tier 4, the last row, never a piece of a split, closes no gate, hides no suggestion: `Not found in our
  dictionaries. Possibly 食べる's stem written twice (doing it again and again)`. ぴくりぴくり is one.

### 35.9 A bare verb stem used as a noun (added 2026-11-30)
- The masu stem of a verb (v1, v5, vs-i / vs-s), 2 or more kana, in kana or kanji spelling: ふかし, fukashi, 吹かし -> 吹かす ...;
  note `stem of 吹かす, used as a noun`. After the own entries and the deinflected words of the typed text, before names and
  typo matches. Left out: a base one of whose verbs has its stem noun shown (飲み, 読み, 貸し, 放し); 1-kana stems; nouns
  that only take する.
- In a text the chosen split and its choice stay; the verbs stand as rows above "N other entries" and count in N.

### 35.10 Romaji split and did-you-mean bar (added 2026-11-30)
- The romaji split of 35.5 is shown only when: at least one content word; every content word has 2 or more kana, is not
  only a name, and has rank up to 20,000 (an attested doubling is exempt); at least one function word or inflected word;
  a one-kana piece is one of は が を に へ で と も の か よ ね や, is not the first piece and never follows another one.
- When the query itself is a derived word (stem suffix, attested doubling, particle left out), the "Did you mean" bar keeps
  only suggestions with S <= 12 (fukashisugi, shiange: no bar).
- The idiom index (35.6) is built in warm-up slices in the worker.

### 35.11 The additions list never loses a definition (added 2026-11-30, owner: "this should be done for all dictionary sources")
- Before: an addition without `append` was skipped when JMdict had the word, and an appended sense was skipped when it
  shared any one gloss with the record. Now both add their senses; a sense is left out only when its whole text is the
  same (`normDef`). Replaces that part of 32.4 and 35.4.

## 36. Smaller text (added 2026-11-30, owner)
- Main text and definitions 15 -> 14 px; secondary dictionaries (the Wiktionary definitions on a word's card and entry page)
  14 -> 12 px; headword 28 -> 25 px on phones, 32 -> 28 px from 561 px; search box 18 -> 16 px, 20 -> 18 px from 600 px.
- The search box is never under 16 px (iPhone Safari zooms the page in on a smaller field). Labels of 11 to 13 px keep their size.
- Replaces the text size in 16.2.

## 37. Words our dictionaries lack (added 2026-12-01, owner)
Report: 昔は冒険者としてブイブイ言わせていた者もいるのだ was split into 部位 + 部位 + 言わせていた. JMdict and both Wiktionaries have
no ぶいぶい, and no open dictionary found on 2026-12-01 defines it. Owner's ruling: no one-word patch, a solution for the class.

### 37.1 Pack `vocab` (`build/lib/vocab.mjs`, one file `vocab.json`)
- Source: SudachiDict small + core + notcore (raw lexicon 20261015, Apache 2.0; parts of UniDic, BSD, and of NEologd, Apache
  2.0). The LEGAL text ships in the file (`legal`). The server does not answer: the published copy is reused.
- Kept: nouns (普通名詞), pronouns, verbs, adjectives, 形状詞, adverbs, interjections, 連体詞, conjunctions; dictionary form; 2 or
  more kana / kanji; not in the k keys of the words and wikt packs. Left out: proper nouns, numerals, particles, auxiliaries,
  affixes, classical conjugations. Headword, reading and part of speech only: SudachiDict has no definitions.
- Why all three sizes: measured 2026-12-01, the words our data lacks, without proper nouns: small 81,427, core + 18,111, notcore
  + 34,991. Proper nouns would add about 1,546,000, mostly addresses and people (+ 16 MB gzip); the names pack is there for names.
- Result: 135,262 words, 5.2 MB, 1.4 MB gzip; 23,523 carry a standard spelling that our packs have.
- `keys` = sorted keys (kana-only words in hiragana), `vals` = `form|reading|pos|norm` entries joined by `;`.

### 37.2 Splitter (`vocabEdge`, `preferDefined` in `segment.js`)
- A piece that no rule 1, 2, 3, 5, 6 matches and the list has (as written, or an inflected v1 / v5 / i-adjective of it) is a
  segment of kind `vocab`. Kana only: 3 or more characters, weight 24. With kanji: weight 39 (one under an unknown character).
  Inflected + 4.
- Not taken: kana pieces mixing katakana and hiragana (スキーと); pieces cut out of a longer katakana run (スワロー in
  スワローズ); a noun in the other kana (さんにお for サンニオ); a noun that is も は が を に で と の へ や か ご お 御 + a word we
  define (ご利用).
- Words with a definition win: a list word with kanji is dropped for the best split of its characters when all pieces are words
  and none is a fragment (パートタイム + 労働者; 静まり stays, because 静 + まり is made of fragments).
- Checked on every third Tatoeba sentence of the sent pack (36,729): 43 splits changed, all read by hand.

### 37.3 Display
- Row of such a word: the word, reading, part of speech, "A real word, but our dictionaries have no definition for it.", then in
  normal size "Try to search on Weblio · Kotobank". With a known standard spelling: that word's row instead of the note.
- The whole query is such a word (kana, kanji, clean romaji without an English hit; no tier-0 hit): the row stands above the
  groups (`result.recognized`).
- Every search of up to 14 characters: the footer line "Search Wikipedia" also has the two links, small. Entry pages: in Links.
- In a pasted text: the chip of such a word has the dashed border; every piece of 2 or more characters that nothing knows gets
  a small line "Not found: X. Try to search on Weblio · Kotobank" (at most 5).
- Not shown inside the app: Kotobank and Weblio send no CORS header, Kotobank refuses frames, and their terms forbid copying.
- Pack missing or not loaded: everything works as before.

## 38. New code, older data (added 2026-12-01, owner's report)
- Report: with the code of SPEC 37 and the data of the day before, ブイブイ was still split, and nothing said why: the
  word list waited in the 63 MB update that the green bar offers. Code and data update separately, so every new pack can
  meet this.
- After the packs in use are loaded, the worker looks for packs the published data has and this app has NO copy of. The ones
  of at most 3 MB (gzip) are downloaded in the background and used at once, without a restart; the search on screen is
  repeated. A newer version of a pack in use is a normal update and still follows the user's choice.
- "Never" fetches nothing; "Only on Wi-Fi" nothing off Wi-Fi; "Ask each time" and "Always" fetch. A failed pack leaves nothing
  behind; the next start tries again. No message: searches simply get better.
- Rule for later features: a new pack must be at most 3 MB, or the feature must say on screen that its data is missing.

## 39. Owner's bug batch 2026-12-02
Inputs: 自分は...新人にお痛する、それを諌(いさ)める自分。 / テレーズは悪びれもせず / 古馴(な)染(じみ)。 / 穀米だ / kome wo togu /
俺のすぐ脇で素振りを始めた. Acceptance rows "39.x" in `tools/query.mjs --accept` (the owner's inputs first).
Checked old against new splits on every third Tatoeba sentence of the sent pack (36,730): 6 changed, all better
(見/つけ/さえすれば -> 見つけ/さえ/すれば, ?殴?/り -> 殴り, 米/国全土 -> 米国/全土).

### 39.1 Verb stem + particle + する
- A verb stem (35.9 `stemNouns`) right before さえ, すら, こそ, でも, も or は that is followed by a form of する (し, せ, され, させ, する,
  すれ) is a piece: 悪びれ / も / せず, 振り向き / も / せずに, 見つけ / さえ / すれば. Only when the stem has no entry of its own.
- One splitter edge covers stem + particle and gives two pieces; it weighs 10 + P(verb) + 4 (the particle is part of the pattern).
- Note: `stem of 悪びれる; verb stem + も + する stresses the verb (with a negative: "not even ...")`.

### 39.2 A noun written without its last kana (rule 7)
- 2 or more kanji, no kana, with no entry or deinflection of its own: + one of み り き し ち ひ い え け せ て ね め れ べ げ じ び ぎ
  is a noun record: that record (古馴染 = 古馴染み). Before Wiktionary (rule 3), weight + 4.
- Only at the end of the run or before の を が に は と も で へ や か (骨抜きに, 髭剃ったら, 取り引きが stay as they were).
- Note: `古馴染 is 古馴染み written without its last kana`. Search: tier 0 after every true hit when nothing else is tier 0.

### 39.3 A kana-only word written with kanji (rule 8)
- お / ご / 御 + ONE kanji, with nothing else matching: every KANJIDIC reading of 2 or more kana of the kanji; a noun record
  with no written form, rank up to 100,000, whose reading that is: that record (お痛 = おいた). Weight + 2.
- Not when a kanji follows (ご都合) or the kanji + the next 1 to 3 kana is a word, a form of one or a verb stem (お食べ, お吸い).
- Note: `お痛 is おいた written with kanji that read that way`. Search: as 39.2.
- Tried and dropped: 2 or 3 kanji without a prefix (何代 = なんだい, 今金, 田氏), and 1-kana readings (お出 = おい, お姑 = おこ).

### 39.4 Katakana words with a kanji spelling
- A record whose first reading is katakana and whose first sense is uk (米 = メートル) comes after the other records of the same
  text when one of them is common (米 = こめ). 煙草 (タバコ) has no such other record and stays.

### 39.5 Readings in brackets of part of a word
- A bracket reading whose kanji are only part of a piece of the split (諌(いさ)める, 古馴(な)染(じみ)) gets no
  "Reading given in the text" line and no words: it is furigana of a word that is already listed. `bracketReadings` returns
  `at` / `len` (position in the text without brackets).

### 39.6 Same spelling, other entries
- In "Words in this text", the other records with the piece as a written form (2 or more characters, a true match, frequency
  band P up to 11, at most 2) are shown as cards right after it (素振り: そぶり, then すぶり); "N other entries" counts the rest.

### 39.7 Romaji with a lone particle
- A spaced romaji query with a lone wo / ga / ni / wa / mo / de / he / no / to is Japanese: an English correction ("Did you
  mean") no longer stops the romaji split of 35.5 (kome wo togu = こめ / を / とぐ). A real English hit still does.

### 39.8 Neighbouring one-kanji words
- Two or more one-kanji pieces next to each other (穀 + 米) get the line `Not found: 穀米. Try to search on Weblio · Kotobank`
  like an unknown piece (`lookupWords` in render.js; at most 5 lines).

### 39.9 Pieces that mix hiragana and katakana (added 2026-12-03, owner's screenshot)
- 大学教師のレベル offered "Other split: のレ / ベル" (のレ as the imperative of 乗る). A piece holding both hiragana and katakana is
  mostly a particle glued to a katakana word (のレ, はイ, にブラシ, シロと, アの out of ドアの). It is taken only
  (a) as its own entry spelled exactly so (おバカ; not through its hiragana form: シロと is not 素人), or
  (b) by another rule (バグってる, 臭いものにフタ) when it does not start inside a katakana run, and, when hiragana runs into
  katakana in it, when it cuts no katakana run at its end and has 2 or more characters before its first katakana. No name match.
- Tatoeba (36,730, against 2b3b699): 390 splits changed; pieces of a particle + katakana 232 -> 0 (の / レンガ, に / ブラシ,
  は / オレンジ were のレン / ガ, にブラシ, はオレン / ジ). 23 still look poor: foreign names no pack has (リ / ンダ, ス / ミス), as before.

## 40. Short sound words; one colour per other split (added 2026-12-04, owner)

### 40.1 Short sound words (`soundWordOf` in engine.js)
- Report: ダボッとした小さなメイド服を着ている. ダボッ was recognised (SudachiDict) but had no meaning; its standard spelling
  だぼ led to 太枘 (dowel), a different word. JMdict has だぼだぼ (loose-fitting) but not ダボッ / ダボッと.
- Rule: a SudachiDict list word tagged adverb or interjection, all kana, written X + っ or X + っと, links to XX when the words
  pack has XX with a sense tagged on-mim (onomatopoeic or mimetic). Only those records are shown (at most 3). The link replaces
  the standard-spelling link. The row says: "Not in our dictionaries. ダボッ is the short, one-time form of the sound word
  だぼだぼ; the meaning is close:".
- This is no invented doubling (35.8): the short word is attested (SudachiDict) and XX is a dictionary entry.
- Size (data of 2026-12-04): 955 list words have the shape, 276 get a link. Every 5th one was read by hand: all related
  (がばっ = がばがば, ぶるっ = ぶるぶる, ぎりっ = ぎりぎり, こりっ = こりこり). Nouns (コット, イカット) and kanji doublings
  without on-mim (刻々 for こくっ, 暗々 for あんっ) are left out.
- Not covered: a short sound word that SudachiDict lacks too (it is not recognised at all).

### 40.2 One colour per other way to split
- Owner: the green bar felt like "this is the right one". Green now means only the main split.
- Other split number i (0-based) uses colour i mod 4: blue, orange, purple, pink (lighter in dark mode). The colour is the left bar
  of its line under "Other ways to split", of its "Other split:" label, and of each word card only it uses. `altIdx` on the
  result = the split's index in `alts`.

## 41. Spoken, rough, old and Kansai forms (added 2026-12-04, owner)
Found by testing 45 common grammar shapes (Tae Kim level and manga speech) with `tools/query.mjs`; most already worked
(食べとく, 食べれる, 飲んじゃった, 知らねえ, 高すぎ, 行っちまった). These did not. New rules in `deinflect.js`; each covers its whole class.

### 41.1 An i-adjective cut short with っ (寒っ, うまっ, すごっ)
- Rule: adjective stem + っ = the adjective (label `ADJ_CUT`, "exclamation (stem + っ)").
- Limits (from the Tatoeba check): only the typed word itself, never deinflected further (過ごしたって is not 過ごしたい cut
  short + て); a kana stem needs 2 characters (よっ, なっ, いっ, うっ stay よ / な / ... + separator); in a text only at the end of
  its run (気分がいっそう is not 気分がいい cut short), never combined with another rule (得たって is no 得がたい with が left
  out), and never for a word of the vocab list (はじっ is not はじい).
- A kana search (うまっ) puts that hit first (block 0.5): the reading うま only matches because the っ is dropped.
- In a text, a run-final っ is a separator (34.6) only when no i-adjective takes it (`adjCutTail` in segment.js):
  このラーメンうまっ！ = この / ラーメン / うまっ. やめろっ, 待てっ keep the separator (verbs are not cut short this way).

### 41.2 Masu stem + やがる; -zaru wo enai
- 食べやがって, 言いやがった: masu stem + やがる (godan; then te / past as usual). Label "rude (-yagaru)".
- 食べざるを得ない / ざるをえない, せざるを得ない, こざるを得ない: label "cannot help but (-zaru wo enai)"; inflects as an adjective.

### 41.3 Old written forms: -neba, -mai
- Negative stem + ねば (行かねば, 食べねば, せねば, こねば): "if not / must (-neba)".
- Dictionary form + まい (行くまい, 負けるまい), ichidan stem + まい (食べまい), するまい / すまい, くるまい / こまい:
  "won't / probably not (-mai)". Ichidan + まい never right after て / で (向かってまいしん is no 向かってる + まい). しまい stays 姉妹 / 仕舞い: an own entry beats a deinflection.

### 41.4 Casual "shall we": volitional + っか
- 行こっか, 食べよっか, しよっか, こよっか: "shall we? (-kka = -ou ka)".

### 41.5 Kansai
- Negative: negative stem + へん (行かへん, 食べへん), godan e-stem + へん (行けへん), ichidan + ひん (見ひん),
  (ichidan: a kanji stem or 2 kana; 危機にひんしている is no 煮る + ひん) せえへん / しいひん / しやへん, こおへん / けえへん / きいひん; past + へんかった. Label "negative, Kansai (-hen)".
  It chains: 行かれへん = 行かれる (passive / potential) + へん = 行く.
- te-form + もうた / もた (やらかしてもうた, 食べてもた): "completed, Kansai (-te mouta = -te shimatta)".

### 41.6 No lone particle as a stem
- A new form of 41.2-41.5 whose stem is one particle kana (は も と が を に で へ や の か) is refused: 彼はうまい is は + うまい,
  not 這う + まい; と + おっかさん, not a "shall we" form; も + すまい. あるまい, なるまい, いくまい stay.
- Tatoeba (36,730 sentences, live data, against a9a8e69): 289 splits changed; all read for the risky rules, 2 left as they are
  (あいたっ = あ / いたっ; いたっ is read as 痛い cut short).

## 42. Owner's novel reading 2026-12-05 (four classes)
Inputs (Mushoku Tensei): 私はルーデウスの部屋にとって返した / 私なんかにかかずらわっていてはいけない / 十二年間の記憶が夢のように薄らぎ、落胆がこみ上げる。
Kept as it was: 「えっ……？」髪だった。真っ赤な毛が、床にバサリと落ちていたのだ。 Unit tests `test/novel42.test.mjs`, acceptance rows "42.x".

### 42.1 A compound particle does not cut a longer word (`compoundCut`, `teCompound` in segment.js; mixed.js)
- Report: にとって + 返した instead of に + とって返した (取って返す). Same class: について + いった (ついて行く), にとって + 代わった
  (取って代わる), にとって + おき (取って置き).
- Rule: a compound particle edge (a words record typed in kana, first-sense part of speech exp, first kana one of
  もはがをにとでのへやか, ends in て / で: にとって, について, によって, として, にして ...) is replaced when a word of rule 1, 2 or 5
  starts at its second kana, ends after it, and starts with the compound's te-form: a written form of one kanji + kana ending
  in the te-form's kana + 2 or more characters (取って返す, 付いて行く, 取って代わる, 取って置き, 為て遣る), or for a kana-only word a
  reading of the te-form + 2 or more kana. Not replaced: にとっても (迚も), にとっては (とっては = 取る + は), について / は (就いては:
  te-form + one particle), として使った (熾天使 reads してんし but holds no te-form).
- Only when the best split of the text after the compound also cuts where that word ends (昆虫についていくつか keeps について:
  いくつか runs past ついていく). The replacement is one edge of two pieces, the particle + that word (among the words that end
  on such a cut the lightest, then the longest; never a two-piece edge of 39.1), weighing min(10 + the word, the compound + the
  best split of the rest of the word): the split the compound stood for, with the word the text holds. No other way to split
  repeats the two pieces.
- 34.3 is narrowed: a particle kana standing for a word's first kanji is allowed right after the hiragana に or を (に + 取って返す:
  two particles in a row are rare). After か (どこかで会った) it stays refused, and katakana never counts (プレゼントに本).

### 42.2 A kana piece that is a common kana-only word (`ownKanaWord` in segment.js)
- Report: 私なんかに = なん / かに (蟹). Cause: なんか matched 何か (なにか, なんか) through its second reading, + 8 by 34.20, and
  なん + かに was 2 lighter. 蟹 itself is tagged uk (usually kana), so its weight was not the fault.
- Rule: the + 8 of 34.20 is not added when the piece has 3 or more kana and one of its records is a common kana-only word spelled
  exactly so (なんか, prt). Two kana are left out: かい (prt) made から / かい out
  of からかい and にあった / かい out of にあったかい in the Tatoeba check.

### 42.5 That kana-only word is the record shown (`ownKanaCand` in segment.js; owner 2026-12-06)
- Owner: なんか in 私なんかに should show the particle (things like ...) first, not 何か (something).
- Rule: when the best record of a kana piece is a kanji word matched by a later reading (34.20) and 42.2 finds a common kana-only
  word spelled exactly so, the piece shows that kana-only word; the kanji word stays among its other entries. The piece's weight
  stays that of the kanji word, so no split changes.

### 42.3 A list word whose standard spelling we define (`normRecords` in engine.js, `vocabRowHtml`)
- Report: かかずらわっていて was "recognised" (SudachiDict) and showed one gloss line of かかずらう. Now the first record of
  the standard spelling is a full card (every sense, examples, star, entry link) under "Not in our dictionaries. SudachiDict
  gives this standard spelling:"; further records stay rows. Records whose part of speech fits the list word come first.
- Lookup of the standard spelling: words pack as written, else NFKC or hiragana, else the Wiktionary pack.
- Size (live data): 24,555 list entries name a standard spelling; 23,995 resolve in the words pack (one gloss row before, a full
  card now); 560 resolve only in the Wiktionary pack or by kana folding and had nothing before.

### 42.4 A verb's continuative form (rule 9; `continuativeEdge`, `clauseLink` in segment.js)
- Report: 薄らぎ、 = 薄 / らぎ (らぎ a name). The masu stem used to link two clauses (連用中止形) was no piece.
- Rule 9: a piece of a kanji + more characters ending in kana, at the END of its run (before 、, 。, a bracket or the end), that is
  the masu stem of a words verb (stemNouns, 35.9) and that nothing but a name matches is a piece with label `continuative`,
  weight 10 + P(verb) + 4. Inside a run it would beat compound verbs (言い / 足りない, 殴り / 返した in the Tatoeba check).
  Note: `薄らぎ is the continuative form of 薄らぐ (its masu stem, used to link two clauses: "..., and ...")`.
- A noun that is a verb's masu stem (揺らぎ, 走り, 積もり), last piece of its run and followed by 、, shows the verb first (same
  label) and the noun as the same-spelling card after it. Only right after a particle other than の in the same run (心が揺らぎ、,
  彼は立ち上がり、); not at the start of a run (理解、喜び、: a list), after a noun (予報通り、, 学校嫌い、), after a verb (しない限り、)
  or after の (彼の考え、).

## 43. A word written with a later spelling keeps that spelling (owner 2026-12-08)

Owner's report: 海の魔獣によって牽(ひ)かれる船は. 牽かれる is the passive of 牽く, the third written form of the record 引く・曳く・牽く.
The card and the opened entry both showed 引く, so the kanji 牽 was not on screen.

### 43.1 Card headword (`headParts` in render.js)
- A hit found through a verb form (via passive, past, ...) carries `base` (牽く). When the highlighted form (牽かれる) is not a
  written form of the record but `base` is, the card shows `base` as its headword, marked like an exact spelling match.

### 43.2 Entry page (`entryHash`, `parseEntryHash`, `entryData` in search/entry.js)
- When a card's headword is a written form other than the record's first, its link adds `&f=<form>` (#w=引く&r=ひく&p=words&f=牽く).
  The address still resolves through w / r / n; f only picks what is shown.
- The entry page then shows f as the headword, lists the other written forms (引く、曳く) under "Other forms", and shows the kanji
  of f first (牽, then 引). Start / end lists still use the first written form. Favorites keep the address without f.

## 44. Stem of a passive, potential or causative form (owner 2026-12-18)

Owner's report: 踏みにじられはしたものの split as 踏 / みに / じ / られ / は / した / ものの. 踏みにじられ is the stem of
踏みにじられる (passive of 踏みにじる). The bare-stem lookup (`stemNouns`, SPEC 35.9) only looked for a dictionary verb with that
stem, and 踏みにじられる is not a dictionary entry. Same for 殴られ, 書かれ, 食べさせ, 踏まれ.

### 44.1 Lookup (`stemNouns` in search/stems.js)
- When no dictionary verb has the stem, the text starts with a kanji, and stem + る deinflects (at most 2 steps, only passive,
  potential, potential or passive, causative, causative-passive) to a verb of the words pack of the matching class: that verb.
  Base = the derived form (踏みにじられる). Kana-only stems are left out (かれ would give く).
- Every caller gains it: the whole query (stem hit, tier 0 sub 4), stem + particle + する (39.1), continuative (42.4).
- Note (`derivedHead`): "stem of 踏みにじられる (passive of 踏みにじる)", not "used as a noun".

### 44.2 Guards (Sonnet check 2026-12-18: 12 wrong of 152 edge cases, 1 worse of 110,186 Tatoeba sentences)
- Not when the typed text is itself a words-pack form (生まれ, 合わせ, 知らせ, 組み合わせ, 嫌がらせ, 気づかれ: about 100 such nouns
  gained an unrelated verb card or a false "stem of 知る, used as a noun" row).
- One deinflection step only (被せられ gave "potential + potential or passive of 被す").
- Kuru counts (来られ = 来る くる first; before, only 来る きたる matched).
- No verb form with を or が (手錠をかけられ split as 手 / 錠をかけられ = 錠を掛ける).
- Rerun of the 43 affected Tatoeba sentences after the guards: 19 changed, all better, 0 worse.

### 44.3 Noun + する (owner 2026-12-18: "fix those")
- A noun that takes する counts as the verb (勉強され = 勉強する, 逮捕され、, 向上させ). Note: "stem of 逮捕される (passive of 逮捕する)".
- Check: the 2,419 Tatoeba sentences with a kanji before され / させ: 13 changed, all better (され was 去る imperative), 0 worse.
- Left open: 呼ばれ shows the rare 呼ばる imperative before 呼ばれる (a ranking ruling); stem + 続ける / 始める compounds
  (使われ続けた, 使い続けた); 愛され shows only its Wiktionary form entry; した after stem + は shows 下.

### 44.4 Kana and romaji stems, whole query only (owner 2026-12-19: "uchisuerare doesn't seem to be processed properly")
- uchisuerare / うちすえられ gave nothing / a split うち + す + えられ; 打ち据えられ already worked (44.1 needed a kanji first).
- The 44.1 lookup now also runs for a kana stem (romaji turns into kana first) when it is the WHOLE query and has 4 or more
  kana (`KANA_DERIVED_MIN`): なぐられ = 殴る, たべさせ = 食べる. 3 kana or fewer stay out (かかれ, よばれ, かれ). The 44.2 guards apply.
- The text splitter never uses it (`stemNouns(..., wholeQuery)` is true only from engine `stemHits`), so sentence splits do not change.
- The note shows the kana head for kana input: "stem of うちすえられる (potential or passive of うちすえる)".
