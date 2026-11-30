# REVIEW-b30 — inserted pictures follow the record / missing media is honest (b30)

> **Independent, read-only review.** I am not the author of this diff: it was written by the b30 executor
> lane. My route: `dsh-opencode-go / deepseek-v4.1-flash / reasoning_effort: high` (the only model the
> provider still publishes; `hy4-flash-free` does not exist — see 项目理解.md §3). I did not create any
> commit, did not run any `git` write command, did not rebuild `.build`, and did not run `hvigor`. The only
> file I wrote inside the repo is this one; my evidence is in `.tmp/b30-review/`.
>
> **Tree reviewed:** HEAD `bf50c51` (== `origin/main`) **+ the uncommitted working diff**, which is **15
> paths** — 12 modified (`Handwriting.ets`, `RecordDetailView.ets`, `RecordEditorView.ets`,
> `model/attachments.ts`, `model/pageObjects.ts`, `services/attachmentStore.ets`, 3 app test files,
> `docs/DATA-CONTRACT-v2.md`, `docs/MODULES.md`, **and `docs/FLAKES.md`, which is not in the Lead's tree
> list** — added at 05:06:32 while I was reviewing) and 3 new (`model/mediaView.ts`,
> `tools/test/insertedImageMedia.test.mjs`, `tools/test/mediaMissingHonest.test.mjs`). No `packages/**`,
> `remote/**`, `uu`/`tailscale` change.
>
> **What I did NOT run:** `hvigor`/DevEco (forbidden; Rule 9 is judged from the author's build log and
> artifacts), the plugin suite (`packages/**` untouched ⇒ not owed; a reader of the new duplicate-`file`
> media shape is therefore `unverified`), any device/tablet/second device (`unverified` by construction),
> `tools/doctor-v2.mjs`, and `tsc` in emit mode (I used `--noEmit`, so `.build` was not rewritten by me).
> Everything below is either something I executed myself or a `file:line` code trace; claims I could not
> settle are labelled `unverified`.

## 1. Verified / falsified

| # | Claim under test | How I checked | Result |
| --- | --- | --- | --- |
| V1 | Item 1 root cause is real: at HEAD an inserted picture had **no** repo path and was never in `media[]` | `git diff` of `Handwriting.ets` (only comment text changed around the old ⑦ step); `attachmentStore.saveImageJpeg()` writes only `<filesDir>/attachments-src/` (:224-238); `mediaOf()` at HEAD maps only `result.attachments` | **Confirmed** — root cause real |
| V2 | Item 2 root cause is real: both renderers showed a broken image | HEAD `RecordDetailView.resolveImages()` seeded `attachmentUri(sha)` (= `devices/<id>/attachments/<sha>.png`) and kept it on throw; HEAD `RecordEditorView.AttachmentPreview` rendered `Image(attachmentStore.attachmentUri(sha))` | **Confirmed** — root cause real |
| V3 | Bytes land in `timeline/<date>/media/<sha16>.jpg` and the name is derived from the **content** sha | `saveImageJpeg()` :231-237 computes `sha256Hex(bytes)` over exactly the bytes it stores; `insertImageAt()` :1253-1258 stores that sha on the `PageObject`; `archiveImageRefs()` :362-389 copies `readSourceBytes(sha)` → `mediaPath(day, sha)`; `mediaFileName()` :90-92 is the only filename judge | **Confirmed** (code trace; no executable test writes real bytes) |
| V4 | Dedupe by content hash, skipping an existing target | `archiveImageRefs()` :379-382 (`fileExists(target)` ⇒ skip), same shape as `archiveDay()` :272-275 | **Confirmed** |
| V5 | Pictures reach `media[]` through the same channel as strokes | `finish()` :1464-1466 → `archiveAttachments()` :794-823 (`pages.concat(pictures)`) → `AppStorage['handwriting.attachments']` → `applyPendingInkResult()` :442-452 → `parseAttachmentList()` :324-366 (keeps `archive`/`entry` because `entry` is a legal `page-<N>-<sha8>.jpg`) → `mergeAttachments()` :70-89 → `save()` :705-720 → `mediaOf()` :441-469 | **Confirmed**, no drop at any hop |
| V6 | `mediaOf()` ignoring `attachments` when `media` is present is not reachable from the editor | `save()` builds a **fresh** `ScheduleRecord` literal (:705-714) with no `media` field; the only other writer of a loaded record (detail-page done toggle) re-sends the same `media[]` | **Confirmed** — no round-trip loss |
| V7 | Page-index collisions do not eat references | dedupe key is `(sha256, pageIndex)` (`mergeAttachments` :78; `buildImageAttachmentRefs` :297-305; `imageObjectRefs` :269-273); `validMedia()` (timeline.ts:379-404) accepts repeated `pageIndex` and repeated `file`; `syncProtocol` has no media-specific fold | **Confirmed** — a page screenshot and a picture on the same page both survive |
| V8 | The board is opened with the record's own day (fix for "bytes land in another day") | `openWritingBoard()` :675-677 uses `formDate` (record day, :356) and only falls back to `defaultDate`/today when `formDate` is not a date; `Handwriting.resolveRecordDateKey()` :827-840 reads router `date`; `RecordEditorView` is the only pusher of `handwritingPageRoute()` | **Confirmed** |
| V9 | No `devices/**` media writer was resurrected | `overlay.mjs status` first = `applied=false`/`orphans=0`; `git grep zipUpsert(` → only `GitSyncService` + the rawfile bridge; `attachmentsDir(` → only `attachmentStore`/`scheduleStore`; `attachmentPath(` consumers = 4, all read-only (`attachmentUri`/`hasAttachment`/`readAttachmentSync`/`openMedia`); `node --test …/noDevicesMediaWrite.test.mjs` → **14/14 pass, exit 0** (mine, `.tmp/b30-review/noDevicesMediaWrite-independent.out`) | **Confirmed**; the b30 diff adds no writer |
| V10 | Item 2: no `attachmentUri(...)` seed remains; placeholder is not an `Image`; preview needs a URI; legacy branch still reads when the file exists | `git grep attachmentUri(` → only the definition, `openMedia`'s "file exists" branch (:322), and two comments; detail strip :404-441 branches on `reasonAt(index)` with `Text(MEDIA_PLACEHOLDER)` and no `Image` in that branch; preview gate :587 `previewSha.length > 0 && previewUri.length > 0`; legacy `openMedia` :320-325 = `fileExists(attachmentPath(sha))` ⇒ `attachmentUri(sha)` else `media-attachment-absent` | **Confirmed** — legacy readable when the file exists |
| V11 | The typed reason is real and reused (no invented vocabulary) | `attachments.ts` HEAD throws `附件不存在：…`, `同步桥未就绪：无法解压附件`, `附件条目不存在（共享媒体与旧 zip 均缺失）`; `mediaView.ts` reuses those phrases; `媒体待迁移` is contract §5 P1-5 vocabulary (already in `DATA-CONTRACT-v2.md:120` and code comments at HEAD) | **Confirmed** — with one wording nit (F7) |
| V12 | Assertion ledger: weakened 0 / deleted 0, retargets equivalent-or-stronger | HEAD = **15,017** `assert.` / **164** test files; working tree = **15,117** / **166**; Δ **+100** = 41 + 49 + 4 + 1 + 5; only 5 files changed, all positively; 8 removed `assert` lines, all inside the 4 retargeted cases | **Confirmed exactly** (§5) |
| V13 | Author's numbers | re-ran everything: suite `3569 / 488 / 3569 pass / 0 fail / 0 skip` exit 0; validate `8/8` (70/667/919/13/2) exit 0; `tsc --noEmit` exit 0 (empty output); overlay `applied=false`; targeted 5 files `101/101`; new files `9/9` + `8/8`; `affected-tests.out` `263/263`; Rule 9 log numbers (§7) | **All match** (§6/§7) |
| V14 | Claimed flake is a pre-existing timing flake, not a regression | `.tmp/b30/app-suite-flake-oh3.out` has exactly `1 fail` (`OH3 … TerminateProcess`, `overlayHygiene.test.mjs`) and `3569` tests; I ran that file alone → **7/7 pass, exit 0**, overlay `applied=false` afterwards, `git status` gained nothing; my own full run never reproduced it | **Consistent** — I confirm the file is green alone; the original failure's cause stays `unverified` (timing) |

## 2. Item 1 — traced end-to-end, and where it still can break

Chain: picker → `insertImageFromUri()` (decode → JPEG q90/≤2048, fallback q60 if >5 MB, :1170-1190) →
`saveImageJpeg()` (sha256 over the stored bytes) → `PageObject.sha256` → **finish** → `imageObjectRefs(objectsByPage, ids)`
(page order = the same `ids` used for the page screenshots) → `archiveAttachments()` → `archiveImageRefs()` (copy →
`timeline/<date>/media/<sha16>.jpg`) → `handwriting.attachments` → `parseAttachmentList` + `mergeAttachments` → `save()`
→ `toTimelineRecord`/`mediaOf` → `records.json media[]` → (upload scope `timeline/<date>/<…>`, syncUploadScope.ts:85-102)
→ other device: `asScheduleRecord`/`attachmentsFromMedia` → `openMedia` → `Image`.

Every hop survives; the three specific breaks the brief asked about do **not** exist:

- `parseAttachmentList()` does **not** drop `archive/entry` here — the entry built by `zipEntryName(page, sha)` is a legal
  legacy entry (`ZIP_ENTRY_RE`), the only shape `parseAttachmentList()` accepts (:355-361).
- `mergeAttachments()` dedupes by `(sha256, pageIndex)`, so a page screenshot and a picture on the same page both stay,
  and the same picture on two pages stays twice.
- `mediaOf()` only ignores `attachments` when the caller passes `media`; the editor never does (fresh literal),
  so a v2 record round-trips its media unchanged.
- Page-index collisions are contract-legal and survive validation; the only consequence is UI wording (§F1, §4-B).

What item 1 does **not** guarantee (registered, not blockers): inserted pictures still have no canvas reload path
(pre-existing, documented), and three edge paths in §4 (F4 date change after the board, F5 partial-failure drop,
F6 dangling ref for a vanished source).

## 3. Item 2 — both renderers, and the one hole

- Detail: `resolveImages()` :168-186 fills two equal-length arrays (`imageUris`, `imageReasons`); the strip :404-441 renders
  `媒体待迁移` for a non-empty reason (a `Column`+`Text`, no `Image`), a tap toasts `mediaPlaceholderLineOf(reason)`;
  the readable branch renders `Image(uriAt(index))` and only then can set `previewSha/previewUri`; the full-screen preview
  requires both (:587). No `attachmentUri` seed anywhere.
- Editor: `refreshAttachmentThumbs()` + `resolveAttachmentThumbs()` :361-415 use the same `openMedia()`; the thumbnail
  builder :820-863 branches the same way; the title is `媒体 N 项` in **both** places (:817, :1010).
- Honest-state evidence for the *dominant* missing-file case is good: with a live bridge, `zipRead` on a non-existent
  archive returns `{chunks: []}` (git-bridge.js:2873-2875) ⇒ `GitSyncService.zipRead` → `null` (:964-990) ⇒ `openMedia`
  returns `media-missing`, not an exception; with no bridge it returns `media-bridge-unready`. So a v2 record whose media
  file is absent shows the contract placeholder, not a broken image.
- **The hole (F2):** `openMedia()` is documented as "失败**不抛**" (:306) but its callees can throw — `sync.zipRead()`
  (bridge error/timeout, `callBridgeJson` GitSyncService:994) and `writeFileSync`/`ensureDir` (:346-347). `RecordDetailView`
  calls `this.resolveImages()` **without** `.catch()` (:157) and the per-item `try/catch` that existed at HEAD was removed;
  if it throws, the arrays stay empty, every thumbnail takes the `else` branch and renders `Image('')`, and the rejection is
  unhandled. The editor has a `.catch()` (:383) but it only logs — same blank thumbnails, no reason. The claim is therefore
  *true for the missing-file path and false as an unconditional statement*.

## 4. Findings

**P0: none.** No data loss, no path that reports success it did not achieve, no credential in UI text, no `devices/**`
writer resurrected, no new sync/export button (the only new UI handlers are two `showToast` on the placeholder).

**P1: none.** Both headline items are closed on the evidence above; I looked for a P1 and could not justify one without
overstating (the F2 hole is an error path whose primary trigger is handled cleanly; F1 is copy).

**P2 (non-blocking, register):**

- **F1 — the third count label was not migrated: `RecordRow.ets:112` still renders `手迹 N` over the very list that now
  contains pictures.** b30's own rationale for `媒体 N 项` ("按「页」计数会把插图算成页") applies verbatim here: the home
  list will print `手迹 3` for 2 pages + 1 inserted picture. No test pins this label (MMH-07 checks only the two renderers'
  labels), so nothing went red. Fix: same `媒体 N 项` phrasing, plus a static assertion.
- **F2 — `openMedia()` can still throw, and the detail renderer calls it unguarded.** `attachmentStore.ets:306` (doc) and
  `docs/MODULES.md:283` claim failure never throws; the code does not enforce it (throw sources `:342`, `:346-347`) and
  `RecordDetailView.ets:157` has no `.catch()`, so a bridge/IO failure yields `Image('')` on every item plus an unhandled
  rejection, with no typed reason. Fix: `try/catch` inside `openMedia` mapping any exception to `media-*` (or wrap the two
  call sites), and either soften the "不抛" wording or make it structurally true.
- **F3 — the default branch is "image", not "placeholder".** Between `load()` (`RecordDetailView.ets:154-157`) and the
  async resolution, `reasonAt(index)` is `''`, so `:428` renders `Image(uriAt(index))` = `Image('')` for every row (editor
  `:850` identical). On a slow bridge this is a visible empty-src frame, i.e. the honest placeholder is not the initial
  state. Safer invariant: branch on `uriAt(index).length > 0` and treat "no URI" as placeholder.
- **F4 — a picture can still land in a different day than the record.** The board takes the day at *open* time
  (`RecordEditorView.ets:675-677`, `Handwriting.ets:827-840`); a **new** record's date row stays editable after the board
  returns (`:520`), so choosing another day before `save()` writes the record to `D2` while the bytes sit in
  `timeline/D1/media/` → placeholder on every device plus an orphan file. b30 narrows the old bug (it used to use the home
  date) but does not close the window; closing it needs either a re-copy on date change or a "date frozen once media
  exists" rule. Registered as pre-existing shape, newly relevant because pictures now travel this path.
- **F5 — the partial-failure path drops the pictures and the toast promises a retry that cannot happen.**
  `Handwriting.ets:819-823`: any exception inside `archiveAttachments()` (including from `archiveImageRefs`) returns
  `items` = page refs only, so the picture refs are gone for that session while the toast says
  「手迹已保存，共享媒体写入失败（下次完成时会再试）」 (`:821`) — "next 完成" cannot re-send them because reopening a record
  has no canvas reload path. Cause is visible (toast + console), so not silent, but the promise is not code-provable.
- **F6 — `archiveImageRefs()` returns a reference even when the source is missing, i.e. a new class of dangling `media[]`.**
  `:376-378` skips the *copy* but `:388` still returns the ref; the doc block at `:356-357` reads as if the entry is skipped.
  Pages never hit this (their source was just written); a picture's source is older and could be gone. The UI is honest
  (placeholder), but the record then indexes a byte nobody will ever write. Either drop the ref on a missing source or say
  in the comment that the ref is kept on purpose.
- **F7 — doc/registration precision (small, but this project's ledger style is exact):**
  - `docs/MODULES.md:324` (§2, M2 row) registers only "HW-07 / DWP-03 等价 retarget", but **four** retargets happened in
    three files (HW-07, DWP-03, DWP-12, `handwritingToolbar`). §7.18's ledger has all of them; §2 does not.
  - `项目理解.md` §4.0 / `MODULES.md` §7.18 quote `APP_SUITE_EXIT=0`, `VALIDATE_EXIT=0`, `TSC_EXIT=0` as if they were in
    `.tmp/b30/{app-suite-final,validate,tsc}.out`; none of those captures contains an exit marker (`tsc.out` is 0 B). The
    exit codes are nevertheless **true** — I re-measured 0 on all three. It is a capture-attribution nit, not a false claim.
  - The tree is **15 paths**, not the 14 in the brief: `docs/FLAKES.md:14` (new b30 flake row, added 05:06:32) is not in the
    brief's list and is not mentioned in `MODULES.md` §7.18 or 项目理解.md §4.0. Doc-only; it does not affect any gate.
  - `.tmp/b30/affected-tests.out` "11 份既有测试": the `263/263` figure is verified; the "11 files" sub-claim is not
    evidenced by the capture (`unverified` detail).
  - `model/mediaView.ts:13-15` says the three reason lines are "逐字复用现有错误文案" and then quotes
    `附件条目不存在（共享媒体与旧 zip 均缺失）`; the shipped line is `媒体待迁移：共享媒体与旧 zip 均缺失` — a fragment of that
    sentence, and the joined line is a new composition of existing words. Nothing invented, but "逐字" is imprecise.
  - `docs/DATA-CONTRACT-v2.md:119` calls `pageObjects[].sha256` the "定位键"; no reader locates bytes through it (`media[]`
    is the locator, `sha256` is the shared identity). Wording, not behaviour.
  - Cosmetic: `insertedImageMedia.test.mjs` has no `IIM-07` (numbering gap); `.tmp/b30/app-suite-pre.out` and
    `app-suite-flake-oh3.out` are byte-identical (same SHA-256), i.e. one pre-run capture stored twice.

## 5. Assertion ledger (my numbers)

| Measurement | Value |
| --- | --- |
| HEAD `git grep -o "assert\." HEAD -- apps/arkui-schedule/tools/test` | **15,017** / **164** `.test.mjs` files |
| Working tree (`regex` over `tools/test/*.test.mjs`) | **15,117** / **166** files |
| Δ | **+100** = `insertedImageMedia` 41 + `mediaMissingHonest` 49 + `handwritingMediaScope` +4 + `noDevicesMediaWrite` +5 + `handwritingToolbar` +1 |
| Files with any delta | exactly those 5 (all positive); no other test file changed |
| Removed `assert` lines in the test diff | **8**, all inside the 4 retargeted cases; 0 deleted test files; 0 `test(` cases removed |

Retarget verdicts (equivalence-or-stronger):

- **HW-07** (3 removed → 6 added): used to pin the order inside `resolveImageUri`; now pins `cache → shared media → legacy zip`
  inside the single implementation `openMedia()`, **plus** that `resolveImageUri()` delegates and keeps no second `zipRead`
  path. Stronger (it now also forbids a drifting second implementation).
- **DWP-03** (2 removed → 5 added): `attachmentPath()` consumers 3 → 4 including `openMedia`; the old "detail page still seeds
  with `attachmentUri`" positive assertion is inverted into a **negative** on both components. Stronger.
- **DWP-12** (2 removed → 2 added): the old "must honestly say pictures are local" becomes "must say shared media" + a
  negative against the retired sentence. Equivalent-or-stronger; legitimate because the fact changed.
- **`handwritingToolbar` count case** (1 removed → 2 added): `手迹 N 页` → `媒体 N 项` with `>= 2` kept, plus a negative that
  the old phrasing is gone. Stronger.

Lost coverage: only the two labels the batch deliberately re-scoped. **New gap introduced by the change itself**: no test
pins `RecordRow.ets:112` (F1), i.e. the untouched third label is unguarded.

## 6. Gates I re-ran (my captures in `.tmp/b30-review/`)

| Gate | Capture | Result |
| --- | --- | --- |
| overlay status **first** | `overlay-status.out` | `[overlay] applied=false`, `orphans=0`, exit 0 |
| full app suite `node --test "apps/arkui-schedule/tools/test/*.test.mjs"` | `app-suite-independent.out` | `tests 3569 / suites 488 / pass 3569 / fail 0 / skipped 0`, exit **0** (≈39 s) |
| five touched files | `targeted-five-independent.out` | `tests 101 / pass 101 / fail 0`, exit **0** |
| `noDevicesMediaWrite.test.mjs` alone | `noDevicesMediaWrite-independent.out` | `14/14`, exit **0** |
| `overlayHygiene.test.mjs` alone (flake probe) | `overlayHygiene-single.out` | `7/7`, exit **0**; overlay `applied=false` afterwards |
| `tsc -p apps/arkui-schedule/tools/tsconfig.json --noEmit` | `tsc-noemit-independent.out` | empty diagnostics, `TSC_EXIT=0` |
| `validate-app.mjs` | `validate-independent.out` | `✅ 8/8` (70/667/919/13/2), exit **0** |
| `.build` freshness (tests import it) | `Get-ChildItem tools/.build/model` | rebuilt 05:04:12, `mediaView.js`/`buildImageAttachmentRefs` present ⇒ the suite exercised the final model code |

## 7. Rule 9 (real ArkTS build) — evidence covers the final tree

`apps/arkui-schedule/.build-logs/build-20261201-044852.log`: **103,794 B**, mtime `2026-12-01 04:59:12`, **newer** than the
newest source edit under `entry/src` (`services/attachmentStore.ets`, `04:45:57`; next `RecordEditorView.ets 04:45:28`,
`RecordDetailView.ets 04:44:49`, `mediaView.ts 04:44:37`, `attachments.ts 04:43:51`, `Handwriting.ets 04:39:51`). Verbatim:

- `> hvigor Finished :entry:default@CompileArkTS... after 5 min 289 ms` (**EXECUTED**, with elapsed) — log line 1410
- `> hvigor BUILD SUCCESSFUL in 9 min 32 s 366 ms` — line 1431
- `42 tasks in total: 23 executed, 19 up-to-date` — line 1433
- `UP-TO-DATE.*CompileArkTS` = **0**; `\bERROR\b` = **0** (ripgrep over the whole log)

`.tmp/b30/build-console.out`: `overlay : applied=false（无残留）` at start; build-time `[overlay] applied=true` (documented
practice); `[overlay] applied=false` / `orphans=0` / `[overlay-restore] OK` after; `Exit code: 0`; `Build completed
successfully`; `产物 … entry-default-unsigned.hap（6047486 B，16 个条目）`; `✓ 产物验收通过` (`main_pages.json` 含
`pages/Handwriting`, `modules.abc` 含 `Handwriting`×16 / `OcrBatch`×7). I re-checked the HAP on disk: **6,047,486 B**.
Post-review `overlay.mjs status` is still `applied=false` / `orphans=0`.

Coverage of the final tree: **yes** — every b30 source file predates the build start (04:48:52) and the log's close (04:59:12);
the later churn (05:04 tsc/`.build`, 05:04/05:06 docs) does not change compiled source. Caveat, same as b24–b29: this is the
project's `devecocli` + harmony-overlay build, not a bare `hvigor` invocation, and I did not re-run it myself.

## 8. Docs accuracy (H)

Numbers in `docs/MODULES.md` §7.18 and 项目理解.md §4.0 that I recomputed all match the artifacts: suite
`3569/488/3569/0/0`, validate `8/8 (70/667/919/13/2)`, `tsc` 0 B exit 0, overlay `applied=false`/`orphans=0`, targeted
`9/9` + `8/8` + `263/263`, ledger `15,017 → 15,117 (+100: 41+49+4+1+5)`, test files `164 → 166`, Rule 9 log size/mtime and
all five quoted lines, HAP size/entry count, `✓ 产物验收通过`, flake `3569/1 fail` + single-file green. The contract §5 edit is
**not** overclaiming on the technical points I could test: same directory, same `<sha16>.jpg` naming, same sha16 dedupe,
`pageIndex` = the picture's page order, and the JPEG parameters (insert path q90/≤2048/5 MB→q60: `Handwriting.ets:113-114`,
`pageObjects.ts:64-65`; page screenshots q60/≤1440: `attachments.ts:23,26`) are stated correctly as *different*.

Overclaims / imprecision are the ones in **F7** (plus the "不抛" claim in F2): none of them misstate a passed gate, and none
change a verdict.

## 9. Direct answers

- **Does item 1 work end-to-end?** Yes at code level, through every hop the brief named (bytes → `timeline/<date>/media/`
  → `media[]` → read path), with content-hash coherence (`sha256` is computed over exactly the bytes copied) and no writer
  under `devices/**`. It is **not** device-verified, and three edge paths remain (F4 date change after the board, F5
  partial-failure drop, F6 dangling ref when a source vanished).
- **Does item 2 eliminate broken images in both renderers?** For the contract's scenario — media file missing — yes, in both
  the detail and the editor: no `attachmentUri` seed, placeholder instead of an `Image`, typed reason on tap, preview gated
  on a URI, and the legacy no-archive branch still readable when the file exists. Not unconditional: if `openMedia()` throws
  (bridge/IO), the detail renderer falls back to `Image('')` rows with an unhandled rejection and no reason (F2), and there
  is a transient empty-src frame before reasons resolve (F3).
- **Is the assertion ledger exact?** Yes. `15,017 → 15,117` (+100), 164 → 166 files, **weakened 0 / deleted 0**, every one of
  the 8 removed assertions replaced inside an equivalent-or-stronger case, and I re-ran the suite to confirm the counts.
- **Does the Rule 9 evidence cover the final tree?** Yes (§7): log newer than every changed source file, `CompileArkTS`
  executed with elapsed, 0 up-to-date compile tasks, 0 `ERROR`, HAP verified, overlay restored.
- **Any overclaim in docs?** Three: "`openMedia` never throws" (present in the code doc and `MODULES.md:283` and not true
  structurally), the §2 retarget list being incomplete (one M2 row names 2 of 4 retargets), and the exit codes being
  attributed to captures that do not contain them. All are wording/registration issues; no numeric claim is false.

```
Independent verdict: freeze — P0 0 / P1 0 / P2 7
```

**Why freeze:** both mandated items are real gaps really closed on a traceable path, all gates pass on the final tree
(re-measured by me), the assertion ledger is exact with no loosening, `devices/**` stays writer-free, and no user-visible
string makes a claim the code breaks. The seven P2s are copy/robustness/registration issues; the three I would fix first
are **F2** (make `openMedia` structurally throw-free and guard `RecordDetailView.resolveImages()`), **F1** (the 「手迹 N」
home-row label), and **F3** (branch on URI presence so the placeholder is the default state). `unverified` boundaries:
device rendering/toast feel, cross-device visibility of an inserted picture, real IO failure behaviour, and the plugin-side
reader for a record that indexes the same `file` on two pages.

## Delta review (r2)

> **Independent, read-only delta review.** I am not the author of this diff and I did not write the r1 review
> above either (different agent). Route: `dsh-opencode-go / deepseek-v4.1-flash / reasoning_effort: high`.
> I created no commit, ran no `git` write command, ran no `hvigor` / `devecocli` build, started no subagent; the
> only file I wrote inside the repo is this appended section, my captures are in `.tmp/b30-review-r2/`.
> `node apps/arkui-schedule/tools/overlay.mjs status` was run **first** (`applied=false` / `orphans=0`) and again
> after every gate. Tree: HEAD `bf50c51` (== `origin/main`) + the uncommitted diff = **17** `git status
> --porcelain` paths (13 modified + 4 untracked: `model/mediaView.ts`, the two new tests, and this review file);
> the author's own r2 change set is **16** — r2 added `components/RecordRow.ets` (F1) on top of the 15 paths r1 saw.

### 1. Per-finding delta (claim → what the code now does → status)

| # | r2 claim | Verified in the tree | Status | New hole? |
| --- | --- | --- | --- | --- |
| F1 | list row now `媒体 ${this.attachmentCount()} 项` | `RecordRow.ets:112-113` (comment + new label); no `手迹 N` count label survives (`git grep '手迹 '` only finds the OCR placeholder `查看手迹 · 第N页`); pinned by `mediaMissingHonest.test.mjs:186-188` (MMH-09) | **CLOSED** | no |
| F2 | `openMedia()` try/catch around `zipRead` and around `ensureDir`+cache write; detail `load()` calls `resolveImages().catch(...)` | `attachmentStore.ets:342-349` (`zip read rejected` → `media-bridge-unready`), `:353-360` (`cache write failed` → `media-bridge-unready`); `RecordDetailView.ets:157-160` `.catch(...)`; `RecordEditorView.ets:383` `.catch(...)`; pinning: MMH-04 (`mediaMissingHonest.test.mjs:94-107`, "no `throw` in the openMedia body"), MMH-09 `:175-185` (try precedes `zipRead`, both log strings). Every remaining call on that path is non-throwing by construction: `scheduleStore.getFilesDir()` returns `''` when not ready, `dateKeyOfArchive`/`mediaDayKey` guard non-strings, `fileExists` catches, `ensureDir`/`writeFileSync` are inside the guarded block | **CLOSED** (static + source proof; a real bridge/IO fault on device stays `unverified`) | no |
| F3 | both renderers branch on "reason non-empty **or** uri empty" → placeholder; tap line uses `mediaPlaceholderLineOf(reason)` only when a reason exists | `RecordDetailView.ets:410-443` (`reasonAt>0 \|\| uriAt===''` → `Text(MEDIA_PLACEHOLDER)`, `else` → `Image`), preview gate `:592` (`previewSha>0 && previewUri>0`); `RecordEditorView.ets:829-849` same shape; first frame has empty arrays ⇒ `uriAt===''` ⇒ placeholder; pinning MMH-05:119-120 / MMH-06:139-140 | **CLOSED** — the readable path is **not** swallowed (the `Image` branch needs a URI *and* an empty reason) and the preview gate is intact | yes — **N1** (first frame now shows a *false* `媒体待迁移`) |
| F4 | registered, not fixed | still open: `RecordEditorView.ets:669-676` passes the record day at board-open time and a new record's date stays editable after the board returns; the ref keeps the *original* `archive` day, so the writing device still reads the bytes while every other device derives the day from the record date (§5) | **STILL OPEN** (as registered) | n/a |
| F5 | `archiveAttachments()` keeps `pages` and returns it on failure; toast drops the retry promise | `Handwriting.ets:796` (`pages` initialised to `items`), `:812` early return when no pictures, `:821` `pages.concat(pictures)`, `:824` toast `手迹已保存，共享媒体写入失败`, `:825` `return pages`; no `下次完成时会再试` anywhere in code; pinned by IIM-07 (`insertedImageMedia.test.mjs:175-189`) | **CLOSED** (archived page refs are never dropped) | narrow residual, §2 |
| F6 | no ref when neither `attachments-src/<sha>.jpg` nor `timeline/<day>/media/<sha16>.jpg` exists; log `images=<written> refs=<archived>/<candidates>` | `attachmentStore.ets:387-408`: `if (!sourceExists && !targetExists) continue;` (`:393-397`), push on both the `targetExists` and the just-written paths, log `:407` `[hw] media <day> images=… refs=…/…`; pinned IIM-07:178-182 | **CLOSED** (no dangling `media[]` for pictures) | narrow residual, §2 |
| F7 | docs precision | fixed: exit-code wording (`MODULES.md:1118`, `项目理解.md:188-189`), `affected-tests.out` header naming the 11 files (verified), `mediaView.ts:13-15` now says 复用短语/句子 instead of 逐字, contract §5 `定位键` → `同一个内容摘要`, FLAKES b30 row (accurate: `overlayHygiene.test.mjs:263`, failure at `delay=20ms`). **Not fixed**: §2 M2 row still counts **三条** retarget where four happened; §1 rows keep the r1 test counts (**9** / **8** vs the real **10** / **9**); both narrative docs name `RecordRow.ets 05:19:57` as newest source (it is `model/mediaView.ts 05:19:57`; `RecordRow.ets` = 05:19:42); §1 M2's rollback line omits `RecordRow.ets` and the toolbar test although §2 assigns `RecordRow.ets` to M2 | **PARTIAL** (doc-only) | no |

### 2. New findings

**P0: none. P1: none.** All four substantive r1 holes (F2, F3, F5, F6) are closed without introducing a
data-loss, false-success or `devices/**`-writer path. Five P2s:

- **N1 (P2) — the placeholder is also the "still resolving" state, so readable media is briefly labelled `媒体待迁移`.**
  `RecordDetailView.ets:558-562` renders `AttachmentStrip()` as soon as `attachments.length > 0` (right after
  `load()` sets `loaded = true`), while `resolveImages()` fills `imageUris`/`imageReasons` only **after** the whole
  sequential loop (`:175-187`). Same in the editor: `refreshAttachmentThumbs()` (`RecordEditorView.ets:372-390`)
  resets both arrays to `''` and resolves asynchronously. So for a record whose media *is* readable the user sees
  `媒体待迁移` on the first frame(s), and a tap in that window toasts the bare placeholder (`:425-431`, `:833-840`)
  instead of opening the preview. r1's F3 was "empty `Image('')` frame"; r2 replaced it with a *wrong label* rather
  than a neutral one. Cheapest fix: a tri-state (`uri | reason | resolving`), or resolve before the strip renders,
  or assign per item so the strip fills in progressively. How long the window lasts on device is `unverified`.
- **N2 (P2) — §1 rows still carry the r1 test counts.** `docs/MODULES.md:282` says `（9 tests）` and `:283` says
  `（8 tests）`; the files now hold **10** and **9** (as §7.18:1112-1113 says, and as my reruns show — r2 added
  IIM-07 and MMH-09). Only §7.18 was updated, so §1 and §7.18 now disagree inside one document.
- **N3 (P2) — Rule 9 names the wrong "newest source" file.** `docs/MODULES.md:1115` and `项目理解.md:191` both say
  `mtime 05:23:18 > newest source entry/src/main/ets/components/RecordRow.ets 05:19:57`; the newest source is
  `entry/src/main/ets/model/mediaView.ts` at **05:19:57** (`RecordRow.ets` = **05:19:42**). The evidence still holds
  (build started 05:20:50, after both files), so this is attribution only — but it is exactly the F7 class r2 was
  meant to clean up.
- **N4 (P2) — the fourth retarget is still unregistered and the M2 rollback list is incomplete.**
  `docs/MODULES.md:324` says `HW-07 / DWP-03 / DWP-12 … 共三条 retarget`; there are **four**
  (`handwritingToolbar` count case, +1). `docs/MODULES.md:283`'s 回滚 list omits `components/RecordRow.ets` (and the
  toolbar test) even though `:324` assigns `RecordRow.ets` to M2 — reverting exactly as written would leave the
  「媒体 N 项」 row behind.
- **N5 (P2) — F6's drop is silent to the user.** `attachmentStore.ets:393-397`: a picture whose bytes are absent on
  this device is removed from the row entirely, so the strip just shows fewer items and no placeholder — the r1
  review's alternative ("keep the ref, stay honest") was traded for "no dangling refs". The cause is only logged
  (`:407`), not shown. Deliberate and explained in the code comment; I register it so the trade-off is a recorded
  decision rather than an accident.

Two narrower residuals (not counted as findings):

- **F5 partial write**: if `archiveImageRefs()` throws mid-loop (`ensureDir`/`writeFileSync`, `:402-403`), pictures
  already copied in that call are orphaned and their refs are lost with the throw (only `pages` is returned, the
  partial `archived` list is not). The toast is honest, so it is visible; these new writes also inherit b25 P2-2
  (no temp+rename).
- **F6 cache**: the filter never consults `cache/attachments/<sha>.jpg`, so a ref whose bytes exist **only** in the
  cache would be dropped while `openMedia()` could still read it. I could not construct a reachable case: the cache
  is only written after a successful legacy-zip `zipRead`, and a picture's `entry` (`page-<N>-<sha8>.jpg`) is not
  the name older writers used for inserted pictures (`image-<sha8>.<ext>`), so a picture sha can be cache-only only
  if its bytes equal a page screenshot's. `unverified` by construction (needs real IO).

### 3. The brief's specific traps

- **Does the placeholder branch swallow the readable-image path or break the preview gate?** No. `Image` is only in
  the `else` of `reasonAt>0 || uriAt===''`, `previewSha`/`previewUri` are only set inside that `Image` branch
  (`RecordDetailView.ets:439-442`), and the preview still needs both (`:592`). The cost is N1.
- **Does F6 ever drop a ref whose bytes exist only in the cache?** Not on a reachable path (above). It does drop
  refs whose bytes are genuinely absent from both `attachments-src/` and that day's `media/` — silently (N5).
- **Does F5 drop page refs that were archived?** No — `pages` is captured before the picture step and returned on
  both the success and the failure path; only pictures written before a mid-loop throw lose their refs.
- **Any path left where a user sees `Image('')` or a broken image for missing media?** In the two renderers and the
  full-screen preview, no. The canvas renders inserted images from a `PixelMap` map and falls back to a drawn
  placeholder box (`Handwriting.ets:2290-2303`), not an empty `Image`. Two "already broken file" cases remain
  outside this batch: a target that exists but is truncated (b25 P2-2 — now also true of the new picture writes) and
  `fileExists`-true-but-unreadable files; both `unverified` here.

### 4. Gates I re-ran (my captures in `.tmp/b30-review-r2/`)

| Gate | Capture | Result |
| --- | --- | --- |
| overlay status **first** | shell | `applied=false` / `orphans=0`; re-checked after every run, `git status` still 17 paths |
| full app suite `node --test "apps/arkui-schedule/tools/test/*.test.mjs"` | `app-suite-r2.out` | tests **3571** / suites **488** / pass **3571** / fail **0** / skipped **0**, exit **0** (≈40 s) |
| the two new files | `new-two.out` | **19/19** (10 + 9), exit **0** |
| the three touched existing files + `noDevicesMediaWrite` | `targeted-three.out` | **84/84** (9 + 61 + 14), exit **0** |
| `overlayHygiene.test.mjs` alone (flake probe) | `overlayHygiene-single.out` | **7/7**, exit **0**; overlay `applied=false`/`orphans=0` after, no new working-tree path |
| `tsc -p apps/arkui-schedule/tools/tsconfig.json --noEmit` | `tsc-noemit-note.txt` | empty stdout/stderr, `TSC_EXIT=0` |
| `node apps/arkui-schedule/tools/validate-app.mjs` | `validate.out` | `✅ 8/8` (70/667/919/13/2), exit **0** |

**Capture-provenance nit on the author's r2 numbers (not a gate failure):** `.tmp/b30/app-suite-r2.out` is stamped
05:32:03 and the single bulk `.build` emit is 05:32:18 (every file under `tools/.build/**` shares that mtime), i.e.
the author's r2 suite ran against the *previous* `.build`. For r2 that is harmless — of the files compiled into
`.build/model` only `mediaView.ts` changed, and its delta is comments (the old build still satisfied MMH-01's exact
strings). My own suite run used the 05:32:18 build, which is newer than every source (05:19:57), so "the final
model code is green" is verified by **my** capture, not by the author's.

### 5. Assertion ledger + Rule 9 (my measurements)

**Ledger — matches the claim exactly.** HEAD `git grep -o "assert\." HEAD -- apps/arkui-schedule/tools/test` →
**15,017** matches / **164** files; working tree → **15,131** / **166** files; Δ **+114** =
`insertedImageMedia` **48** + `mediaMissingHonest` **56** + **10** in four strengthened existing cases
(`handwritingMediaScope` +4, `noDevicesMediaWrite` +5, `handwritingToolbar` +1, per-file measured). Removed
`assert` lines in the test diff: **8**, all inside those four cases; no test case or file deleted; the removals are
inversions/strengthenings (HW-07 now also forbids a second `zipRead` path; DWP-03 `pathCalls` 3 → 4 and both
components must **not** seed with `attachmentUri`; DWP-12 inverts the retired sentence; the toolbar case adds a
negative on the old phrasing). **Weakened 0 / deleted 0 — confirmed.**

**Rule 9 — evidence covers the final tree.** `apps/arkui-schedule/.build-logs/build-20261201-052050.log`,
**103,799 B**, mtime **2026-12-01 05:23:18**, later than build start 05:20:50, which is later than every source
edit (newest 05:19:57 — see N3 for the file name). Verbatim: `Finished :entry:default@CompileArkTS... after
1 min 41 s 148 ms` (line 1410), `BUILD SUCCESSFUL in 2 min 17 s 314 ms` (1431), `42 tasks in total: 23 executed,
19 up-to-date` (1433); `UP-TO-DATE.*CompileArkTS` = **0**, `\bERROR\b` = **0**. `.tmp/b30/build-console-r2.out`:
`Exit code: 0`, `Build completed successfully`, `[overlay] applied=false` / `orphans=0`, HAP `6050329 B，16 个条目`,
`✓ 产物验收通过`. I opened the HAP myself: **16 entries**, **6,050,329 B**, mtime 05:23:08. Stronger than mtimes:
the packaged `ets/modules.abc` (3,485,568 B) contains `媒体待迁移` ×1, `共享媒体与旧 zip 均缺失` ×2,
`同步桥未就绪` ×1 and `项）` ×1 — the r2 UI text really is in the built artifact (the single `手迹 ` occurrence in
the bytecode is the OCR placeholder `查看手迹 · 第N页`, not a count label). The older
`build-20261201-044852.log` is correctly excluded in both docs.

### 6. Docs precision vs artifacts

Recomputed and matching: suite `3571/488/3571/0/0`, validate `8/8 (70/667/919/13/2)`, `tsc` 0 B exit 0, overlay
`applied=false`/`orphans=0`, targeted `10/10` + `9/9` + `263/263` over the 11 files named in the
`affected-tests.out` header, ledger `15,017 → 15,131` / `164 → 166` files, Rule 9 log size/mtime/lines/HAP, the
FLAKES b30 row (`overlayHygiene.test.mjs:263`, `delay=20ms`, `3569 / 1 fail` capture), the contract §5 inserted-
picture paragraph (q90/≤2048/5 MB→q60 vs page q60/≤1440 — matches the code constants) and the removed `定位键`
wording. Mismatches are N2–N4, plus the residual "逐字/verbatim" wording for the three reason lines in
`docs/MODULES.md:283` and `项目理解.md:177-178`: each line is a verbatim *fragment*, but the joined
`媒体待迁移：…` sentence is this batch's new composition — the file comment (`model/mediaView.ts:13-15`) was
corrected, those two rows were not.

### 7. Is F4 acceptable as "registered, not fixed"?

For this batch, yes — but it needs an owner. It is a pre-existing shape (the record date is still editable after
the board returns) that r2 neither introduced nor widened, and closing it needs a product decision (freeze the date
once media exists, or re-copy on date change). Two things the follow-up module should carry: (a) a regression test
that a re-dated record's `media[]` is either re-homed or refused, and (b) an explicit note that the failure is
**asymmetric** — the writing device still finds the bytes (its ref keeps the original `archive` day) while every
other device derives the day from the record date (§5) and shows placeholders, so "it looked fine on my phone" is
the expected report. It is registered in `docs/MODULES.md:1133` and `项目理解.md:208-210`; nothing in r2 depends on
it staying open.

```
Delta verdict: freeze — P0 0 / P1 0 / P2 5
```

**Why freeze:** all five substantive r2 fixes are real and pinned (F1/F2/F3/F5/F6 CLOSED with no regression), every
gate I re-ran is green on the final tree (3571/3571 suite, 84/84 + 19/19 targeted, 8/8 validate, tsc 0, overlay
clean, 7/7 flake probe), the assertion ledger is exact with no loosening, and the built HAP provably carries the r2
text. The five P2s are one UX trade-off (N1), one silent-drop decision (N5) and three registration/precision nits
(N2–N4) — the same class r1 froze with, none of them affecting behaviour or a gate. I would fix N1 (or explicitly
register the first-frame label as accepted) and N2–N4 (one-line doc edits) in the same commit; F7 stays PARTIAL
until then.

## Delta review (r3)

> **Independent, read-only delta review.** I am not the author of this diff and I did not write either section
> above (r1 and r2 were different agents). Route: `dsh-opencode-go / deepseek-v4.1-flash / reasoning_effort: high`
> (verified as the parent's configured route; I changed nothing about it). I created no commit, ran no `git`
> write command, ran no `hvigor` / `devecocli` build, started no subagent; the only file I wrote inside the repo
> is this appended section, and my captures are in `.tmp/b30-review-r3/`.
> `node apps/arkui-schedule/tools/overlay.mjs status` was run **first** (`applied=false` / `orphans=0`) and again
> after every gate. Tree: HEAD `bf50c51` (== `origin/main`) + the uncommitted diff = **17** `git status
> --porcelain` paths (13 modified + 4 untracked) — the **same path set** r2 saw, so r3 is a same-tree content
> delta: no file was added or removed, no path moved between modules.

### 1. N1–N5 — status

| # | r3 claim under test | What the tree actually does (evidence) | Status |
| --- | --- | --- | --- |
| N1 | Both renderers gained a "resolution finished" flag; nothing is rendered before it; a readable item is never labelled `媒体待迁移` | Detail: `@State mediaResolved` (`RecordDetailView.ets:66`); `resolveImages()` sets it `false` **synchronously in the first statement** (`:178`), `true` after the loop (`:193`) and in `.catch` (`:163-166`); the strip is only rendered when `loaded && attachments.length > 0` (`:579-583`), the placeholder branch is `reasonAt(index)>0 \|\| (mediaResolved && uriAt(index)==='')` (`:199-204`, used at `:431`), the image branch is `reasonAt==='' && uriAt!==''` (`:207-209`, used at `:453`), so on the first frame both predicates are false and **no image and no label** is drawn. Editor: `@State attachmentResolved` (`RecordEditorView.ets:140`), `false` at `:375`, `true` at `:402` and in `.catch` (`:388`); the placeholder predicate is `:406-411`, the image predicate `:414-416`, render `:847-876`. Pinned statically by MMH-09 (`mediaMissingHonest.test.mjs:175-196`). | **CLOSED** (for the reported first-frame path) |
| N2 | §1 rows now carry the real per-file counts | `docs/MODULES.md:282` = `（10 tests，r2 新增 IIM-07）`, `:283` = `（9 tests，r2 新增 MMH-09）`. Measured: `insertedImageMedia.test.mjs` has **10** `test(` cases, `mediaMissingHonest.test.mjs` has **9** — and §7.18 (`:1112-1113`) agrees. | **CLOSED** |
| N3 | §7.18 / 项目理解 §4.0 now name `components/RecordEditorView.ets 05:43:52` as the newest source | `docs/MODULES.md:1115` and `项目理解.md:191-192` both say `mtime 05:45:09 > newest source entry/src/main/ets/components/RecordEditorView.ets 05:43:52`. Measured over `entry/src/**` + `tools/test/**`: `RecordEditorView.ets` **05:43:52** is indeed the newest **compiled** source (`RecordDetailView.ets` 05:43:39, `mediaView.ts` 05:19:57, `RecordRow.ets` 05:19:42); the only later file is `tools/test/mediaMissingHonest.test.mjs` 05:44:08, which is not compiled into the HAP. | **CLOSED** |
| N4 | §2 M2 row says four retargets; §1 M2 rollback lists `RecordRow.ets` + the toolbar case | `docs/MODULES.md:324` now lists `HW-07 / DWP-03 / DWP-12 / handwritingToolbar 计数用例` and says `共四条等价强化 retarget`; `:283`'s 回滚 now names `components/{RecordDetailView,RecordEditorView,RecordRow}.ets` and `handwritingToolbar.test.mjs` 计数用例. Both halves present. Residual count nit in the same row ("两份既有测试", four retargets in **three** files) → **N7**. | **CLOSED** |
| N5 | The silent drop is registered as a known boundary instead of silently accepted | `docs/MODULES.md:1138` (r3 paragraph) records it: 宁可不写悬空 `media[]`, cost = the item does not appear in the strip, only `console.info refs=a/b`; and states that a UI notice would need a new user-facing string, outside the "no new copy" boundary. Matches the code (`attachmentStore.ets:393-397`, log `:407`). | **CLOSED** (as a registration) |

**The brief's four sub-questions, answered directly**

- **(a) A readable item is never rendered as the placeholder before resolution** — true **on the first load**
  (both arrays empty + flag false ⇒ neither branch, `RecordDetailView.ets:199-209`). **Not true on a reload**:
  see N6.
- **(b) The placeholder still appears for a known-missing item** — yes; a typed reason short-circuits the flag
  (`:200-201`, editor `:407-408`), so a resolved-missing item still says `媒体待迁移` and the tap line is
  `mediaPlaceholderLineOf(reason)` (`:447-451`, editor `:863-867`), falling back to the bare title only when
  there is a resolved-no-URI item with no reason.
- **(c) The preview gate still requires a URI** — yes. `previewUri` is assigned only inside the image branch
  (`:461-462`), the full-screen branch requires `previewSha.length > 0 && previewUri.length > 0` (`:613`), and
  `load()` clears both (`:118`), as does the end of `resolveImages()` (`:194-195`).
- **(d) The flags are set on every path** — success (`:193` / `:402`), catch (`:165` / `:388`), and the
  zero-item path (loop body never runs, execution still reaches `:191-193` / `:400-402`). No path returns early
  between the `false` and the `true`.
- **(e) New hole: an item that never gets a flag because `attachments` changed without a refresh?** — **No** in
  the editor: the only writers of `attachments` are `load()` (`:353`, immediately followed by
  `refreshAttachmentThumbs()` at `:364`) and `mergeAttachments()` inside `applyPendingInkResult` (`:464`,
  immediately followed by the same refresh at `:469`), and `refreshAttachmentThumbs()` resets **both arrays**
  to the new length (`:378-385`) before the async work. In the detail view the arrays are **not** reset — that
  is N6, a narrower residual of the same class, not a new failure to flag.

### 2. New findings

**P0: none.** No write path changed in r3 (the only diff lines are two `.ets` renderers + one test file); no
`devices/**` writer, no new button, no new user-visible string (`MEDIA_PLACEHOLDER` and the tap line are
unchanged, the new state members are not rendered).

**P1: none.** The N1 fix closes the reported hole without touching the readable path, the preview gate, or the
`openMedia()` contract; I looked for a P1 and the two candidates below are transient or documentation-only.

**P2 (register; both cheap):**

- **N6 — the detail view does not reset its per-index arrays at the start of a re-resolution, so a *reload*
  can still show the previous resolution's answer while the new one is in flight.** `RecordDetailView.ets:177-196`
  sets `mediaResolved = false` (`:178`) but assigns `imageUris` / `imageReasons` only **after** the whole loop
  (`:191-192`); the editor does clear them first (`RecordEditorView.ets:378-385`). `load()` is re-entered on the
  same component instance from `onRefreshTick()` (`:93-95`) — e.g. the container's tick after a done-toggle or a
  row re-selection — and from `saveAiText()` (`:246`). Two consequences, both limited to the resolution window
  (self-correcting): (i) if the previous resolution produced a **reason** for index *i* (bridge was not ready)
  and the item is now readable, `:200-201` renders `媒体待迁移` for a readable item — the exact N1 symptom, on
  the reload path only; (ii) if the previous answer was a **URI** whose file has since vanished, `:207-209`
  renders that dead URI as an `Image`. It is pre-existing (r2 had the same stale arrays) and r3 neither
  introduced nor widened it, but the r3 sentences "解析中不渲染占位" (`docs/MODULES.md:1138`) and "a readable
  image is never falsely labelled" are unconditional in a way the code is not. Fix = move the two resets to the
  top of `resolveImages()` (same two lines the editor already has). Cause is visible only to the user as a
  one-frame flicker; no data effect.
- **N7 — two doc-precision residuals of the F7 class survive.** (i) `项目理解.md:177-178` still says the three
  reason lines are "the existing error sentences **verbatim**"; r2 flagged this exact phrase, `mediaView.ts:13-15`
  was corrected ("复用既有错误文案的短语/句子" + "`媒体待迁移：<原因>` 是本批的拼接格式") and `docs/MODULES.md:283`
  was corrected, but this file was not — the joined `媒体待迁移：…` sentence is this batch's composition.
  (ii) `docs/MODULES.md:324` counts "**两份**既有测试" for the four retargets, which live in **three** files
  (`handwritingMediaScope.test.mjs` HW-07, `noDevicesMediaWrite.test.mjs` DWP-03/DWP-12,
  `handwritingToolbar.test.mjs` count case) — the "四条" half of N4 is fixed, the "两份" half is not. Neither
  misstates a gate or a behaviour.

**`unverified` (cannot be settled without a device):** that ArkUI re-evaluates the `ForEach` item branch when
`mediaResolved` / `imageUris` change. If it did not, the strip would draw neither branch after resolution. The
same dependency shape already existed for `imageUris` in r2, so the risk class is not new to r3, but r3 adds one
more observed state — `unverified` by construction, and the one thing I would put on the first-device checklist.

### 3. Gates I re-ran (my captures in `.tmp/b30-review-r3/`)

| Gate | Capture | Result |
| --- | --- | --- |
| overlay status **first** | shell (`git status` 17 paths after every run) | `[overlay] applied=false`, `orphans=0`; still `applied=false` at the end |
| `tsc -p apps/arkui-schedule/tools/tsconfig.json --noEmit` | `tsc-noemit-note.txt` (`tsc-noemit.out` would be 0 B) | empty stdout+stderr, `TSC_EXIT=0` |
| five files: `mediaMissingHonest` + `insertedImageMedia` + `handwritingMediaScope` + `noDevicesMediaWrite` + `handwritingToolbar` | `targeted-five.out` | `tests 103 / suites 11 / pass 103 / fail 0 / skipped 0`, exit **0** (= 9 + 10 + 9 + 14 + 61) |
| `node apps/arkui-schedule/tools/validate-app.mjs` | `validate.out` | `✅ 全部通过：8/8 条规则（JSON5/JSON 70 个、相对 import 667 条、main 静态 import 919 条、页面 13 个、rawfile/git 2 个文件）`, exit **0** |
| assertion ledger, HEAD vs worktree | shell (`git grep -o "assert\." HEAD`, per-file regex on the worktree) | HEAD **15,017 / 164** files → worktree **15,138 / 166**, Δ **+121** = `insertedImageMedia` 48 + `mediaMissingHonest` 63 + `handwritingMediaScope` +4 + `noDevicesMediaWrite` +5 + `handwritingToolbar` +1 (exact); removed `assert` lines **8**, all inside the four retargeted cases; test-case counts unchanged per file (9 / 61 / 14 at both HEAD and worktree; 3 case **titles** retargeted in place) ⇒ **weakened 0 / deleted 0** |
| `.build` freshness (the suite imports it) | shell | emitted **05:46:20**, newer than every `model/*.ts` source (`mediaView.ts` 05:19:57) and every test file (05:44:08) ⇒ my targeted run exercised the final model code |

### 4. Rule 9 — re-measured, and stronger than mtimes

`apps/arkui-schedule/.build-logs/build-20261201-054453.log`: **103,671 B**, mtime **2026-12-01 05:45:09**,
1437 lines; build start **05:44:53** (from the filename) ⇒ later than the newest compiled source
(`RecordEditorView.ets` **05:43:52**). Verbatim:

- `> hvigor Finished :entry:default@CompileArkTS... after 6 s 868 ms` — line **1408** (EXECUTED, with elapsed)
- `> hvigor BUILD SUCCESSFUL in 10 s 968 ms` — line **1429**
- `42 tasks in total: 23 executed, 19 up-to-date` — line **1431**
- `UP-TO-DATE.*CompileArkTS` = **0**; `\bERROR\b` = **0** (my own regex over the whole log)

`.tmp/b30/build-console-r3.out`: `overlay : applied=false（无残留）` at start (L3), build-time `[overlay]
applied=true` (L16, documented practice), then `overlay(finally): applied=false（已断言）` (L24),
`[overlay] applied=false` / `orphans=0` (L22-23), `Exit code: 0` (L26), `✓ 产物验收通过` (L68).

A 6 s 868 ms `CompileArkTS` is short next to r2's 1 min 41 s, so I did not rely on mtimes alone: the HAP on
disk is **6,055,271 B / 16 entries**, mtime **05:45:05**, and its `ets/modules.abc` (**3,489,208 B**) contains
the r3-only identifiers `mediaResolved`×4, `attachmentResolved`×4, `showMediaPlaceholder`×2,
`showAttachmentImage`×2 (plus `媒体待迁移`×1, `媒体 `×5, and the single `手迹 ` that is the OCR placeholder) —
the incremental compile really did put the r3 renderers into the artifact. The r1 (`…044852`) and r2
(`…052050`) logs are correctly excluded in both docs. Caveat unchanged from r1/r2: this is the project's
`devecocli` + harmony-overlay build, not a bare `hvigor` call, and I did not re-run it.

### 5. Verdict

All five r2 items are genuinely addressed; the N1 fix is real code (not a doc edit) and does not swallow the
readable path or the preview gate. The two remaining P2s are one two-line code symmetry fix (N6) and two
wording/count fixes (N7); neither changes behaviour, a gate, or a user-visible string, and neither is a
regression introduced by r3. F7 is now **PARTIAL with one item left** (the `项目理解.md:177-178` "verbatim"
sentence) — it should stop being carried as PARTIAL once that line is fixed.

```
Delta verdict: freeze — P0 0 / P1 0 / P2 2
```

**Why freeze rather than conditional:** r3's mandate was narrow (close N1, correct N2–N4, register N5) and it
did exactly that on evidence I re-measured myself — targeted `103/103`, validate `8/8`, `tsc` 0, overlay clean,
ledger `15,017 → 15,138 / 164 → 166` with weakened 0 / deleted 0, and a Rule 9 log whose artifact provably
contains the r3 code. What is left is my N6 (a pre-existing reload-path staleness, self-correcting, fixable in
two lines by copying the editor's reset) and N7 (two doc sentences). I would fold both into the same commit
rather than hold the batch: N6 because the same two lines are already written in the sibling renderer, and N7
because this project's ledger style is exact. `unverified` boundaries are unchanged from r1/r2: no device,
no second device, no real IO fault, and the ArkUI `ForEach` re-render question above.