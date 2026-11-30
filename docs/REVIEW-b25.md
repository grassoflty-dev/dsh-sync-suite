# REVIEW-b25 — batch b25 (R7 media scope / R9 refresh path / R8 typed cause)

> **This is NOT an independent review.** It is a **Designer self-review**. Per the mandate the
> reviewer had to be a fresh read-only executor, but every executor spawn in this run died:
> 6 spawns with route `dsh-opencode-go/hy4-flash-free/high` (including an 80-word probe that only
> had to read one file) all ended with `failed before it finished`; one left a half-finished diff
> and no closing message. The route is listed by `list_subagent_models` but no child could run.
> Applying the documented runtime-block exception (`项目理解.md` §3, "Designer executes itself,
> report states that no independent executor review happened"), the Designer performed the work and
> this review. **Lead: treat the verdict as provisional until an independent reviewer re-runs it.**
>
> Tree: `9d11550` + the b25 working diff (uncommitted). No git write, no DSH profile change,
> `packages/**` untouched (no plugin build owed).

## 0. Scope

- **R7** (`.tmp/b24/audit-sync.md` R1): handwriting media never leaves the device.
- **R9** (`audit-sync.md` R6): some refresh/startup pulls run the v1 pull, not the v2 cycle.
- **R8** (`audit-sync.md` R5; `docs/REVIEW-b24.md` R2-2 same family): the typed config-read cause is dropped.
- Fourth module found **while verifying R7's user-visible effect** and required to make R7 observable:
  **`mod-app-record-open-v2`** — detail/editor pages looked records up in `devices/**` only.

Out of scope: `packages/dsh-dots/src/remote/**`, transport docs, `uu`/`tailscale` modes (paused by
the user).

## 1. Baseline re-verified from the tree (pre-change facts)

| # | Fact | Evidence |
| --- | --- | --- |
| B1 | Page JPEGs are zipped into `devices/<id>/attachments/<date>.zip`; the local source JPEGs live in `<filesDir>/attachments-src/`. | `services/attachmentStore.ets:278-304` (pre-change `archiveDay`), `:177-212` |
| B2 | The upload scope admits only `timeline/schema.json`, `timeline/<date>/**` and the literal `chats/index.jsonl`; `devices/**` is excluded. | `model/syncUploadScope.ts:111-120`, `timelineParts()` `:85-102`, comment `:21` |
| B3 | The record already declares v2 media `<sha16>.jpg` — so the bytes were promised at `timeline/<date>/media/` but never written there. | `services/timelineWriteStore.ets:433-460` (`mediaOf`), `docs/DATA-CONTRACT-v2.md` §5 |
| B4 | The only media reader resolves the devices/ zip. | `attachmentStore.resolveImageUri()` (pre-change `:312-332`), caller `components/RecordDetailView.ets:160` |
| B5 | Detail/editor pages looked records up with `scheduleStore.findByIdAny()` → `readAll()` → `devices/<id>/schedules/*.jsonl` only; the list itself comes from `timelineStore`. | `components/RecordDetailView.ets:122`, `components/RecordEditorView.ets:325`, `services/scheduleStore.ets:177-187,281-305`, `pages/Index.ets:435` |
| B6 | Three refresh entry points still ran the v1 pull while the automatic triggers run `globalRefreshCoordinator.runOnce`. | `pages/Index.ets:261`, `pages/panes/SchedulePane.ets:337`, `pages/Chats.ets:189`; automatic: `pages/Home.ets:215,314,387,443` |
| B7 | `Index.onPullRefresh` bypassed the coordinator (direct `runConfiguredCycle`), so a second commit could run in parallel with the coordinator's. | `pages/Index.ets:277-291` (pre-change) |
| B8 | The config-read catch discarded the cause and fell through to the "未配置" guard. | `services/syncProtocolStore.ets:303-311` (pre-change) |

B5 was **not** known before this batch: it means R7 alone (moving bytes) would not have made a
stroke visible on the other device, because the detail page could not even open the record.

## 2. Per-module adversarial read

### M1 `mod-app-handwriting-media-scope` — PASS (static + logic; no device)

- Producer: `archiveDay()` now copies each page source JPEG to
  `<filesDir>/git-repo/timeline/<date>/media/<sha16>.jpg` (`attachmentStore.ets`, `mediaDir()` /
  `mediaPath()`), deduped by sha16, skipping missing sources; it no longer calls `zipUpsert` and no
  longer touches `attachmentsDir()`. No new write under `devices/**` for page JPEGs; old zips are
  still readable and never deleted.
- Reader: `resolveImageUri()` order is cache → shared media (`dateKeyOfArchive(item.archive)` →
  `timeline/<date>/media/<sha16>.jpg`) → legacy devices/ zip → typed throw (caller degrades).
- Filename single source: `model/attachments.ts.mediaFileName()` is used by the writer, the reader
  and by `timelineWriteStore.mediaOf` (the previous inline `slice(0,16)` is gone), so the record's
  `media[].file` and the on-disk name cannot drift.
- Upload scope: no change needed — `timeline/<date>/media/<sha16>.jpg` is inside the uploadable
  range **and** inside the cycle's `days` filter (`stagePathsForCycle` `:256-260`); HW-04/HW-05 pin
  both directions (media in, `devices/**` out, out-of-range day out).
- Mutation-in-mind: re-adding `zipUpsert(archivePath)` to `archiveDay`, writing a `devices/` path,
  or making `devices/**` uploadable each turns HW-04/HW-06 red.

### M2 `mod-app-refresh-v2-path` — PASS (static + logic; no device)

- All three v1 call sites removed; `Chats` no longer imports `syncController` at all; `Index`'s
  direct cycle now goes through the coordinator (single-flight), with a follower-side re-read so a
  gesture that only awaited someone else's cycle still refreshes the list.
- The v1 pull remains only in `services/syncController.ets` itself (no caller in `pages/**`).
- Comments that lied (SchedulePane "③ 回到前台：MISSING / ④ 网络恢复：MISSING") now name the real
  implementations (`Home.ets:314`, `Home.ets:322/387`); no new trigger, no button.
- Mutation-in-mind: RV-01 (whole `pages/**` scan) fails on any `syncController.pullNow/pullOnStartup`
  call; RV-03/RV-04 fail if a page grows a second cycle entry.

### M3 `mod-app-config-read-cause` — PASS (logic + static)

- `repoConfigured.configReadFailure(rawCause)` → `redactSecrets` → path masking → typed
  `E_CONFIG_READ_FAILED` + cause + next step; `syncProtocolStore` returns `ok:false` with that
  message and honest parked counts instead of reporting "未配置".
- Genuinely missing config still yields `E_UNCONFIGURED` via the untouched `repoCycleGuard` (CRC-05).
- No credential or user path can reach the message (CRC-03); bounded single line (CRC-04).

### M4 `mod-app-record-open-v2` — PASS (logic + static; no device)

- `timelineStore.findById()` scans the visible records day by day; `asScheduleRecord(record, date)`
  maps `media[]` → `attachments[]` via the single new conversion point
  `attachmentsFromMedia(media, date)`; detail and editor try v2 first and only then the v1
  compatibility lookup.
- Round-trip: the mapped `Attachment` carries `archive='<date>.zip'`, `entry=<sha16>.jpg`, `name=<sha16>.jpg`,
  which is exactly what `resolveImageUri` needs to find the shared media file, and exactly what
  `mediaOf()` maps back to `media[]` on save — so opening and re-saving a record no longer erases
  its media references (ROV-05).
- Residual: a record whose media file has not arrived yet (e.g. pulled record before its media, or
  legacy record whose bytes only exist in an old devices/ zip on another device) still falls back
  to the scatter-PNG URI, i.e. a broken image instead of the contract's `媒体待迁移` placeholder.
  Registered P2-3 below.

## 3. Gates (re-run on the settled tree)

- **Rule 9**: see `docs/MODULES.md` §7.16 for the final log path, sizes and quoted lines (log
  mtime is after the last source edit; `CompileArkTS` executed with elapsed; 0 `UP-TO-DATE …
  CompileArkTS`; 0 `ERROR`; `BUILD SUCCESSFUL`; console has `✓ 产物验收通过` and
  `[overlay] applied=false`).
- **App suite**: `.tmp/b25/app-suite-final.out` → `tests 3497 / suites 488 / pass 3497 / fail 0 /
  skipped 0`, `APP_SUITE_EXIT=0` (b24 terminal value 3469; Δ +28 = 7 + 7 + 9 + 5 new tests).
- **validate-app / overlay / tsc**: `.tmp/b25/validate.out` 8/8 (70 / 658 / 908 / 13 / 2),
  `VALIDATE_EXIT=0`; `.tmp/b25/overlay.out` `applied=false`, `orphans=0`; `TSC_EXIT=0`.
- **Plugin suite**: `.tmp/b25/plugin-suite.out` → `tests 1182 / pass 1175 / fail 5 / skipped 2`,
  exit 1. The 5 failures are all on the askpass / real-`execFile` path with
  `E_ASKPASS_NODE_MISSING` although `C:\Program Files\nodejs\node.exe` exists; in this sandbox a
  Node process cannot spawn a child with piped stdio (even `spawnSync(process.execPath, …)` from
  `node -e` produced no output and wrote no file). No `packages/**` file is modified in this diff
  and `dist/` was not rebuilt, so this is an **environmental pre-existing red**, not a regression.
- **Assertions**: app `assert.` 14,720 (b24) → 14,828 over 161 files (Δ +108: +107 in the four new
  test files — 35 / 19 / 32 / 21 — plus +1 for the strengthened `assert.doesNotMatch` added by the
  HGR-15 retarget). HGR-15's two old assertions pinned a fact this batch changed ("Chats pulls with
  `pullNow`"); they were retargeted to "Chats goes through the coordinator" + "no v1 pull may
  reappear" — same strength, nothing deleted. Plugin counts unchanged (98 files / 6,934 / 1,256).

## 4. Findings

**P0: none.** No path claims a success that did not happen, no credential leak, no data deletion
(the old devices/ zips are untouched).

**P1: none surviving.** The batch's own P1-class blocker (B5: detail/editor read only `devices/**`,
so no v2 record — local or remote — could be opened) was found during verification and is fixed in
M4 with a regression guard.

**P2 (registered, not fixed here):**

1. `archiveImages()` (inserted pictures, `image-<sha8>.<ext>`) still writes the private
   `devices/<id>/attachments/<date>.zip`, so inserted images remain device-local while page strokes
   now sync. The v2 media rule only admits `<hex16>.jpg`, so moving them is a schema decision, not a
   rename. Source comment now says this plainly.
2. `archiveDay()` writes the media file directly (`writeFileSync`), not via temp+rename. A crash
   mid-write can leave a truncated `<sha16>.jpg` that the next cycle would commit and every device
   would read (no checksum check on read). Cheap fix later: temp+rename, as the timeline writer does.
3. A missing media file surfaces as a broken scatter-PNG URI instead of the contract §5
   `媒体待迁移` placeholder (`RecordDetailView.resolveImages` catch → `attachmentUri`). Contract
   §5 P1-5 requires the typed placeholder.
4. Same `sha256` used on two different days is stored twice (`timeline/<d1>/media/<sha16>.jpg` and
   `timeline/<d2>/media/...`) — correct per contract (media belongs to the day) but worth a GC note;
   `mod-v2-media-gc` remains the tool.
5. No real-device verification: media visibility across two devices, refresh timing, and the status
   row under a real IO failure are all `unverified` (no `hdc` target, no second device).

## 5. Direct answers

- **(a) Any user-visible claim the code cannot prove?** No new claim was added. Removed claims:
  the SchedulePane comment that foreground/network triggers were missing (false), and the
  `attachmentStore` header that said only per-day zips may enter the repo (false). The new failure
  message is derived from a real caught cause.
- **(b) Is the media path contract-conformant and actually uploadable?** Yes: bare
  `timeline/<YYYY-MM-DD>/media/<sha256[0:16]>.jpg`, `media[].file` a bare filename, inside
  `isUploadableTimelinePath()` **and** inside `stagePathsForCycle()`'s day filter (pinned by HW-01,
  HW-04, HW-05).
- **(c) Any assertion weakened or deleted?** No. weakened 0 / deleted 0; one equivalent retarget
  (HGR-15, 2 assertions), one strengthened (the added `assert.doesNotMatch`).
- **(d) Do the new tests fail on regression?** Yes for every module (mutation-in-mind above): reverting
  the producer path, re-adding a v1 pull call, re-opening the bare catch, or re-pointing the detail
  lookup at v1 each turns at least one named test red.

## 6. Verdict

**Provisional freeze — P0 0 / P1 0 / P2 5**, with the explicit caveat that this is a **self-review**.
The three mandated items are closed at the level this environment can prove (source + logic +
tests + a real ArkTS build); device behaviour remains `unverified`. An independent reviewer must
re-run §3 and re-read §2 before the Lead records a freeze.

---

# Independent review — b25 (second section, added 2026-12-01)

> **Reviewer**: `planner-b26`, independent and read-only. **Not** the author of the batch and **not**
> the author of the self-review above. Nothing in the tree was modified except appending this section;
> no commit, no build, no `packages/**` touch.
>
> **Routing note (disclosed as required)**: I spawned **no** helper. The mandated route
> `dsh-opencode-go/hy4-flash-free/high` is reported dead for this run (self-review header, `项目理解.md`
> §3 b25 note), so every check below was executed by hand in this shell rather than burning the batch
> on a route that dies instantly.
>
> **Tree**: `9d11550` (== origin/main) + the 21 working-tree entries of b25 (16 modified, 5 untracked).
> The section above is treated as a *claim set* and tested against the tree; where it is accurate I say
> so, where it overstates I say that too.

## A. What I independently verified (method → result)

| # | Claim | How I checked it | Result |
| --- | --- | --- | --- |
| A1 | `devices/**` still excluded from upload scope | read `model/syncUploadScope.ts` (`timelineParts()` :85-102, `isUploadableTimelinePath()` :111-120) + executed the compiled model | **CONFIRMED**. `isUploadableTimelinePath('devices/phone-a/attachments/2026-12-01.zip') === false`; `partitionDirtyPaths` puts it in `notUploadable` |
| A2 | New producer path is inside the synced scope | executed `.build/model/*` with `mediaRepoPath('2026-12-01', sha)` | **CONFIRMED**. `timeline/2026-12-01/media/ab12cd34ef567890.jpg` → `uploadable=true`, `timelineDayOfPath=2026-12-01`, `stagePathsForCycle([], [media], ['2026-12-01'])` = `[media]`, and `[]` for `['2026-11-30']` (day filter) |
| A3 | Reader order = cache → shared media → legacy zip → typed error | `services/attachmentStore.ets:346-373` (`:350-353` cache, `:354-360` shared, `:361-369` zip, `:368` typed throw) + HW-07 (`handwritingMediaScope.test.mjs:111-120`) | **CONFIRMED** (order is exactly that; the brief's "shared → zip → error" omits the cache short-circuit in front of it, which is harmless) |
| A4 | Producer writes only shared media | `archiveDay()` `attachmentStore.ets:307-334` — no `zipUpsert`, no `attachmentsDir()`; HW-06 slices exactly this method body (`:99-105`) | **CONFIRMED for page JPEGs** |
| A5 | **"No path can still write media under `devices/**`"** | full grep of `attachmentsDir(` / `zipUpsert(` / `devices/` writers + caller grep | **FALSIFIED** — see P2-1: `archiveImages()` still writes the day zip *and has a live caller in the built artifact*; `savePageAttachment()` still writes `<sha256>.png` there (currently uncalled). The correctly scoped claim is "no **page JPEG** is written under `devices/**`" |
| A6 | R7b: pre-existing lookup was v1-only | HEAD `scheduleStore.ets:177-187` (`readAll` → `listDates` → `schedulesDir` = `devices/<id>/schedules`), `:281-305` (`findById`/`findByIdAny` → `readAllDevices`); the two components' HEAD code called only `findByIdAny`; `pages/Index.ets:435` reads `timelineStore.readDay` | **CONFIRMED**. The list and all writes were v2, the detail/editor read v1 only — a real pre-existing P1-class defect, as the self-review says |
| A7 | R7b: v2 first, v1 fallback intact | `components/RecordDetailView.ets:126-130`, `components/RecordEditorView.ets:328-332`; `timelineStore.ets:305-322` catches everything → `null` | **CONFIRMED**. Old v1-only records still open (fallback unchanged); `timelineStore` is ensured before the list renders (`panes/SchedulePane.ets:538`, `pages/Index.ets:395`) |
| A8 | R7b: editing preserves media refs | `RecordEditorView.ets:640-655` (fresh record, `:653-654` writes `attachments` = the mapped refs) → `timelineWriteStore.ets:372` + `mediaOf()` `:435-459` (`mediaFileName()` now the single judge) | **CONFIRMED** (round-trip `media[] → attachments[] → media[]` keeps `<sha16>.jpg` + `pageIndex`) |
| A9 | R9: cycle path is single-flight | `model/homeGlobalRefresh.ts:227-257` (`inFlight` shared promise + `beginExclusive`), `:267-327` (`execute()` = one cycle, four read-backs in `finally`) | **CONFIRMED** |
| A10 | R9: same gestures, no new buttons | `.onRefreshing` handlers unchanged (`Index.ets:1759,1798`; `panes/SchedulePane.ets:1811,1864`; `Home.ets:630`); the diff adds no UI markup | **CONFIRMED** |
| A11 | R9: `syncController` dropped from `Chats` with no dead import | grep `syncController` in `pages/Chats.ets` → comments only; RV-02 (`refreshV2Path.test.mjs:48-51`) | **CONFIRMED**. And no `pullNow`/`pullOnStartup` **caller** is left anywhere: only `services/syncController.ets:303-345` (definition) and `GitSyncService.ets:1270`. `Index`/`SchedulePane` keep the import for `ensureStarted`/`isReady`, which are still used — not dead |
| A12 | R8: typed cause instead of 未配置 | `services/syncProtocolStore.ets:305-319` (catch → `configReadFailure` → `ok:false` + parked counts) | **CONFIRMED** |
| A13 | R8: genuinely-unconfigured still `E_UNCONFIGURED` | `model/repoConfigured.ts` `repoCycleGuard` untouched; CRC-05 (`configReadCause.test.mjs:85-93`) | **CONFIRMED** |
| A14 | R8: redaction leaks nothing | executed `configReadFailure()` from `.build` on 9 inputs | **PARTLY FALSIFIED** — see P2-5. Paths are masked and `token=`/`ghp_`/`sk-`/`Bearer`/`x-access-token:` are masked, but a fine-grained `github_pat_…` token passes through verbatim, and `/opt`-style roots and UNC paths are only partly masked |
| A15 | Assertions 14,720 → 14,828, weakened 0 / deleted 0 | `git grep -o "assert\." HEAD` vs worktree over `apps/arkui-schedule/tools/test`; per-file delta for all 157/161 files | **CONFIRMED EXACTLY**. HEAD 14,720 → 14,828 (+108). Per-file: only `homeGlobalRefresh.test.mjs` +1, plus new files `handwritingMediaScope` 35 / `recordOpenV2` 21 / `refreshV2Path` 19 / `configReadCause` 32 = 108. No file lost an assertion; `git status` shows **no deletions** at all. Plugin `assert.` 6,934 on both sides. Files-with-≥1-assert 157 → 161 (the self-review's "161 files" is the post-change count; my 164 counts helper `.mjs` files too) |
| A16 | HGR-15 retarget is equivalent/stronger | read the whole diff of `tools/test/homeGlobalRefresh.test.mjs` | **CONFIRMED**. One `assert.match(/syncController\.pullNow\(\)/)` (a fact the batch invalidated) became one `assert.match(/globalRefreshCoordinator\.runOnce\(\{/)` **plus** one `assert.doesNotMatch(/syncController\s*\.\s*(pullNow|pullOnStartup)\s*\(/)` on comment-stripped source — net +1 and strictly stronger (the negative pins the regression direction) |
| A17 | Rule 9 log | `apps/arkui-schedule/.build-logs/build-20261201-003244.log`, 1,431 lines, 103,247 B, mtime 00:32:54 | **CONFIRMED**. `Finished :entry:default@CompileArkTS... after 2 s 304 ms` (executed), `BUILD SUCCESSFUL in 6 s 113 ms`, `UP-TO-DATE.*CompileArkTS` = 0, `\bERROR\b` = 0. **Coverage**: the build started 00:32:44 and every one of the 14 changed `.ets`/`.ts` sources is older (newest = `services/attachmentStore.ets` 00:32:36) → the gate really covers the final tree. The log also references `entry/src/main/ets/pages/Handwriting.ets` (i.e. the `src/harmony` overlay page, because `entry/build-profile.json5` declares `sourceRoots: ["./src/main","./src/harmony"]`), so `archiveDay()`'s caller **was** compiled — worth stating because `src/main` alone has no Handwriting page and a reviewer could wrongly conclude the producer is outside the artifact. No warning in the log points into the new code (only pre-existing `configStore.ets` / `readSourceBytes` / `attachmentStore.ets:441` lines) |
| A18 | App suite 3497/3497/0 | **I re-ran it myself** (`node --test "apps/arkui-schedule/tools/test/*.test.mjs"`) | **CONFIRMED**: `tests 3497 / suites 488 / pass 3497 / fail 0 / skipped 0`, exit 0 — byte-for-byte the same totals the batch claims |
| A19 | No `packages/**` in the diff | `git status --porcelain` (16 M + 5 ??) | **CONFIRMED**. Nothing under `packages/**`, no `dist/` change → the plugin gate is not owed, and the author's 5 askpass failures cannot be a regression from this diff |
| A20 | Review §3 gate citations | compared §3 with `.tmp/b25/*` | **Partly stale** — see P2-7 |

## B. What I could not verify (unchanged `unverified`)

- **No tablet / no second device / no `hdc` target**: cross-device stroke visibility, the detail-page
  render, real refresh timing, and the status row under a real IO failure are all static-only here.
  Nothing in this batch can promote them. `unverified`.
- **"The shared repo had 0 media files"** (self-review §M1 / `项目理解.md` §4.0): no access to the
  remote from this shell; cannot confirm the "no migration needed" premise.
- **Media volume in git** (`timeline/<date>/media/` growth) was not measured; P2-2 (temp+rename) and
  P2-4 (placeholder) are reasoned from code, not from a crash or a device run.
- **Plugin suite**: not re-run here (the Lead already re-ran it: 1182 / 1180 pass / 0 fail / 2 skip,
  exit 0). I only confirm the diff cannot have caused its 5 reds.

## C. Findings

**P0: none.** No path claims a success that did not happen; no credential reaches a UI surface in a
realistic flow; nothing deletes or rewrites the legacy `devices/**` zips; no assertion was loosened
or removed.

**P1: none.** The two candidates I chased both resolved to P2: the missing-media placeholder (P2-4,
author-registered, low-probability and pre-existing component behaviour) and the Chats typed-failure
visibility (P2-6, only reachable from the legacy `pages/Index` shell, not from the entry page).

**P2 (7) — all `file:line`, none of them caught by the self-review except where noted:**

1. **`devices/**` media writers still exist, so the batch must not be described as "no `devices/**`
   media write remains".** `services/attachmentStore.ets:244-269` `archiveImages()` still builds
   `devices/<id>/attachments/<date>.zip` (`:252`) and `zipUpsert`s it (`:266`), and it has a **live
   caller in the compiled tree**: `entry/src/harmony/ets/pages/Handwriting.ets:1198`. This is the
   author's P2-1 — I confirm it is real and reachable, and I add: `savePageAttachment()`
   (`attachmentStore.ets:128-150`, writing `<sha256>.png` through `attachmentPath()` `:111-113`) is
   also still a `devices/**` writer, currently **uncalled** (`saveAttachment()` `:153-155` is its only
   caller and is itself uncalled). That dead writer directly contradicts the file header added by this
   batch (`attachmentStore.ets:7`: "旧 … `<sha256>.png` **只读兼容**，不再新写"). Recommend deleting the
   dead pair (or renaming it `legacy…`) in the next batch so no future caller can resurrect the private
   path, and using the scoped sentence "no page JPEG goes to `devices/**`" in the commit message.
2. **New: the batch keeps writing a dangling legacy `attachments[]` into shared v2 records.**
   `components/RecordEditorView.ets:653-654` sets `record.attachments` on save;
   `services/timelineWriteStore.ets:394-400` copies every field not listed in `writtenFieldNames()`
   (`:405-429`, which omits `attachments`), so `timeline/<date>/records.json` now stores
   `attachments:[{archive:'<date>.zip', entry:'<sha16>.jpg'}]` — pointing at zip entries that
   `archiveDay()` (`attachmentStore.ets:307-334`) will never write again. Display survives only because
   `resolveImageUri()` tries shared media first (`:354-360`); any future reader that trusts
   `archive/entry` (export, `mod-v2-media-migration`) inherits a broken reference. Either drop
   `attachments` in `writtenFieldNames()` or state the dependency in the contract. Not registered by
   the self-review.
3. **No temp+rename, and the dedupe check makes a truncated file permanent.** `attachmentStore.ets:328-329`
   writes the shared media with `ensureDir` + `writeFileSync`, and `:325-327` skips any target that
   already exists — so a crash mid-write leaves a truncated `<sha16>.jpg` that is then **never**
   rewritten and gets committed by the next cycle. (Author's P2-2; I confirm and sharpen: the
   existence-based dedupe, not just the non-atomic write, is what makes it unrecoverable.)
4. **A missing media file still renders a broken image, contradicting contract §5 P1-5 and a comment
   shipped by this batch.** `components/RecordDetailView.ets:161-175` seeds `uri` with
   `attachmentStore.attachmentUri(item.sha256)` (`:165` = `devices/<id>/attachments/<sha256>.png`) and
   only overlays it on success, so a shared media file that has not arrived renders a broken `file://`
   URI instead of the typed `媒体待迁移` placeholder that `docs/DATA-CONTRACT-v2.md` §5 P1-5 requires
   "绝不显示破图". Worse, this batch's own comment at `attachmentStore.ets:344` asserts the opposite
   ("调用方按「媒体待迁移」形状降级，不返回破图 URI"). M4 is what makes the path reachable (v2 records
   could not be opened at all before), so this is the author's P2-3 — confirmed, with the added
   comment/behaviour contradiction and with the note that this is the default experience for any v2
   record whose media file is absent (e.g. a page whose source JPEG was cleaned before `archiveDay`).
5. **Redaction claim is stronger than the code: `github_pat_…` is not redacted.** `model/syncError.ts:63-70`
   covers `Basic`/`Bearer`/`x-access-token:`/`token=`/`secret=`/`password=`/`gh[pousr]_`/`sk-`, but not
   GitHub's fine-grained `github_pat_` prefix. Executed proof via `.build/model/repoConfigured.js`:
   `configReadFailure('fine-grained github_pat_11ABCDEFG0123456789_abc… rejected')` returns the token
   unmodified in the user-visible message. Path masking (`model/repoConfigured.ts:75-80`) also only
   matches drive letters plus a fixed root list, so `/opt/...` keeps its first segment and a UNC
   `\\server\share` is untouched. Practical risk is low (a preferences read error will not contain a
   token), but the self-review's "No credential or user path can reach the message (CRC-03)" and CRC-03's
   test title are both absolute claims that the code does not prove; CRC-03 (`configReadCause.test.mjs:61-73`)
   only pins the five shapes it names.
6. **Chats' typed cycle failure is only visible if `Home.configure()` already ran.** `pages/Chats.ets:200-207`
   passes just `{markSyncing, runCycle}` to `runOnce`; the rest of the hooks are inherited from
   `globalRefreshCoordinator.configure()` (`model/homeGlobalRefresh.ts:198-219`), which is called from
   `pages/Home.ets:161` only. Chats renders no `SyncStatusRow`, so on the legacy route
   `pages/Index.ets:573` → Chats (Index is not the entry page and never configures the coordinator) a
   returned `ok:false` cycle writes nothing user-visible and only a *thrown* error toasts
   (`Chats.ets:208-214`). Entry is `pages/Home` (`entryability/EntryAbility.ets:108`) so the shipped
   flow is fine, but the new comment at `Chats.ets:192-194` ("周期自己返回 typed 结果（由三态行显示）")
   is not guaranteed, and RV-05 (`refreshV2Path.test.mjs:80-90`) only asserts the catch toast, so no
   test pins the claim.
7. **Gate citation is from an earlier snapshot.** Self-review §3/§"Gates" cites `.tmp/b25/validate.out`
   `8/8 (70 / 658 / 908 / 13 / 2)` and `.tmp/b25/app-suite-final.out`; the final tree's numbers are
   `validate2.out` `70 / 662 / 912 / 13 / 2` (4 more relative imports, 4 more static imports — i.e. the
   final tree has more, so this is not a regression, just a stale citation), and `项目理解.md` §4.0 names
   `app-suite.out` where the self-review names `app-suite-final.out`. Both files exist and agree on
   3497; only the labels/timestamps are inconsistent. Cosmetic, but the batch's own rule is that gate
   evidence must name the artifact covering the **final** tree.

**Direct answers to the brief's questions**

- *Can the redaction leak a path or a token?* A token: yes for `github_pat_…`-shaped credentials
  (P2-5); a path: only partially (unknown roots / UNC keep a segment). No realistic config-read error
  carries either, so this is a robustness gap, not a live leak.
- *Does any user-visible string claim more than the code proves?* Two: `Chats.ets:192-194` (P2-6) and
  the `attachmentStore.ets:344` "不返回破图 URI" comment (P2-4 — a comment, not UI copy, but it is the
  sentence a maintainer would trust). All other new copy is derived from a real caught cause.
- *Is the pre-existing lookup really v1-only?* Yes (A6). *Does v2-first break v1 records?* No (A7).
  *Does editing preserve media refs?* Yes (A8), with the dangling-field caveat in P2-2.
- *Is `syncController` genuinely dropped from `Chats` with no dead import?* Yes (A11), and no page
  calls `pullNow`/`pullOnStartup` any more.

## D. Should anything in this diff not ship?

Nothing is blocking. Three things must **not** be repeated as fact by the Lead, because they are
false or unproven as stated: (i) "no path can still write media under `devices/**`" (P2-1),
(ii) "no credential can reach the message" (P2-5), (iii) "the typed cycle result shows on the status
row from Chats" (P2-6). P2-2 (dangling `attachments[]` in new v2 records) is the one I would fix
before the next feature touches media or export, because it is the only finding the batch *introduces*
and the self-review did not see.

## E. Independent verdict

```
Independent verdict: freeze — P0 0 / P1 0 / P2 7
```

Scope of this verdict: the four modules do what the batch says at the level source + logic + tests + a
real ArkTS build can prove, the assertion ledger is exact, the app suite reproduces 3497/3497/0 in my
own shell, and no `packages/**` file is in the diff. Device behaviour, cross-device stroke visibility
and the timing/status-row claims remain `unverified`, and the three overstatements listed in §D must
not be carried into the commit message or the next status report.
