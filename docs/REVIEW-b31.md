# REVIEW-b31 — v1 schedule/dead-code removal + atomic media write (b31)

> **Independent, read-only review.** I did not write any part of this diff. The b31 diff was produced by
> three executor lanes (`A` dead merge removal, `B` atomic media write, `C` plugin v1 removal) plus the
> Designer's integration pass; I am a separate agent that only read the tree.
> **Route actually used:** `dsh-opencode-go / deepseek-v4.1-flash / reasoning_effort: high`. The originally
> mandated `hy4-flash-free` no longer exists in the provider catalogue (项目理解.md §3, b27/b30 records);
> the Lead authorised this available route, which is the same substitution the b30 reviewer ran on.
>
> **I created no commit, ran no `git` write command, rebuilt nothing, and ran no `hvigor`/ArkTS build.**
> The only file I wrote inside the repo is this one; my evidence lives in `.tmp/b31/review/`
> (`head-evidence.txt`, `baseline.md`, `fold-equivalence.txt`, `count.mjs`, `distcheck/`,
> `aws-independent.out`, `targeted-plugin.out`).
>
> **Tree reviewed:** HEAD `798daa9` (`[mod-doc-review-b30] …`) **+ the uncommitted working diff**, 36 paths
> (`git status --short`): 8 deletions of app sources/tests/sample dirs, 4 deletions + 2 additions in the
> plugin's `src/schedule`, 4 deletions + 5 modifications in its committed `dist/`, 3 doc-prose files,
> `docs/MODULES.md`, `README.md`, and `项目理解.md` (outside the repo). `packages/dsh-dots/src/remote/**`
> and the transport docs are untouched.
>
> **What I did NOT run:** the full app suite and any ArkTS build (forbidden — three lanes plus the Designer's
> integration used that tree; overlay tests mutate `entry/build`), so the app-suite / validate / overlay /
> Rule 9 numbers below are **the Designer's captures, re-read by me, not re-executed by me**. I did run:
> targeted test files (plugin `dots`/`schedule-jsonl`/`plugin-tools-v2`/`repo-root`, and
> `tools/test/atomicMediaWrite.test.mjs`), `tsc --noEmit` for the plugin, a fresh `tsc` emit into
> `.tmp/b31/review/distcheck/` to byte-compare `dist/`, and read-only `git show`/`git grep` against `HEAD`.

## 0. Method note: I reviewed against `HEAD`, not against the moving tree

Phase 1 ran while the lanes were still writing (a file I had grepped 40 s earlier was already deleted), so
every "HEAD fact" in this review comes from `git show` / `git grep … HEAD`, never from the live filesystem.
That is also why the b31 claim that mattered most could be answered precisely: in phase 1 I falsified the
brief's premise that "the v1 files have no production importer" and reported that **`foldById` is a third
live symbol** (`jsonl.ts` → `dots.ts:187` inside `digestDay()`, reached from `aggregateDotsV2()` at `:572`,
i.e. the live `dsh_dots` tool). The Designer acted on it: `foldById` was relocated rather than dropped. §4
verifies that relocation byte-for-byte.

## 1. Verified / falsified

| # | Claim under test | How I checked | Result |
| --- | --- | --- | --- |
| V1 | `services/gitMerge.ets` had **0 importers** at HEAD, so deleting it changes no behaviour | `git grep -n "gitMerge" HEAD` → 3 hits only: its own header, one comment in `model/attachmentMerge.ts:18`, and the DWP-13 guard's own string/regex; 963 lines at HEAD | **Confirmed** |
| V2 | `model/attachmentMerge.ts`'s only importer was `gitMerge.ets` (transitive dead code, not a live module) | `git grep -n "attachmentMerge" HEAD` → import sites only at `gitMerge.ets:32` and `:39`; the three other test files that mention it do so in prose comments (no import); 547 lines at HEAD | **Confirmed** |
| V3 | The batch removed exactly those files and the sample dirs | `git status --short`: ` D` for `gitMerge.ets`, `attachmentMerge.ts`, `attachmentMerge.test.mjs`, `devices/{pc-a,pc-b,phone-a}/README.md`; `devices/` has no tracked file left (`git ls-tree HEAD -- devices` had exactly those 3 READMEs) | **Confirmed** |
| V4 | DWP-13 was **inverted** into an absence guard and DWP-14's exemption was **removed** | `noDevicesMediaWrite.test.mjs:267-287`: `DEAD_V1_MERGE_FILES = ['main/ets/services/gitMerge.ets','main/ets/model/attachmentMerge.ts']` asserted absent from `SOURCES`; importer regex now covers **both** names; `liveArchivePath(`/`writeBytesFile(` must appear nowhere; DWP-14's `if (item.rel === DEAD_DEVICES_MEDIA_WRITER) continue;` is gone (`:293-300`) so the scan covers every source file | **Confirmed — strictly stronger than HEAD** (40 → 41 `assert.`) |
| V5 | No other media-writing path regressed behind the new guard | my run: `node --test …/noDevicesMediaWrite.test.mjs` → **14/14 pass**, exit 0 | **Confirmed** |
| V6 | The media byte writer is now same-dir temp + `renameSync`, never `TRUNC` on the final path | `attachmentStore.ets`: `TMP_INFIX = '.tmp-'` (:54), `writeFileSync()` (:527) opens `tmpPath` (`` `${path}${TMP_INFIX}${suffix}` ``, :530), writes, closes, then `fs.renameSync(tmpPath, path)` (:546); fallback renames the original to `.bak-` (:553-580) and restores it on failure — `unlinkSync(path)` appears nowhere in the file (:491-501 only ever removes a *side* file) | **Confirmed** |
| V7 | The failure path keeps the old user-facing sentence and never destroys the original | `mediaWriteError(path, detail)` (:503-505) returns `` `写入附件失败（${path}）：${detail}` ``, identical to HEAD's; `closeQuietly`/`removeSideQuietly` only touch the handle and the side files; the one branch that can leave the final path empty (backup restore also failed) throws with the backup path and keeps the现场 | **Confirmed** |
| V8 | The new guard is **structural**, not a `includes('renameSync')` string match | read `atomicMediaWrite.test.mjs:63-156`: brace-matched method body via `matchBrace`, TRUNC-target identity, temp path derived from `${path}` (exact template regex :199), write-before-rename ordering, exact failure-sequence regex, `unlinkSync(path)` ban, single byte-write site, and the 5 call-site argument names in order | **Confirmed** — it would fail on any of: direct write, `%TEMP%` temp, missing rename, renamed-var drift |
| V9 | The negative control really rejects HEAD's code (same guard, same input) | I re-ran the author's test: `AWS-05 负控版本 HEAD：拒绝 9 条，代码 AWS-01/AWS-02/AWS-03`; details: TRUNC on final `path`, writer opens `path`, no `TMP_INFIX`, no `${path}`-derived temp, no `renameSync(tmpPath, path)`, failure path neither cleans nor throws. 5/5 pass, exit 0 (`.tmp/b31/review/aws-independent.out`). The test also falls back to ancestors once the fix is committed, so it cannot rot | **Confirmed independently** |
| V10 | Side-file residue cannot pollute the shared repo | `model/syncUploadScope.ts:63-79` `isTempLeftoverPath()` matches `.tmp-`/`.bak-` in any segment; `isUploadableTimelinePath()` (:111-120) ANDs it with the `timeline/**` shape, so `timeline/<date>/media/<sha16>.jpg.tmp-…` is not uploadable; the exporter filters by filename shape (`exportService.ets:703-721` `V2_MEDIA_FILE_RE`) so a leftover never lands in an export either | **Confirmed** (app side; the plugin has its own working copy, so app residue never reaches it) |
| V11 | The plugin's v1 files had no production importer beyond the two relocated symbols | `git grep -nE "from '(\./|\.\./)+schedule/" HEAD -- packages/dsh-dots/src` → only `src/index.ts:26-27` → `./schedule/tools.js`; `src/schedule/index.ts` barrel had **0** importers; `bridge.ts` held exactly `aiOptionsFromEnv`/`ScheduleAiOptions` for live use (`v2Bridge.ts:54-55`, `tools.ts:17`); after the deletion `tsc --noEmit` → `TSC_EXIT=0` (no residual importer) | **Confirmed** |
| V12 | The relocated `foldById` rule is **byte-identical** to HEAD's `jsonl.ts` | I extracted `tsMillis`/`sortRecords`/`foldById` from `git show HEAD:…/jsonl.ts` and from `dots.ts:182/188/205` with a brace-matcher, normalised the `export` keyword, and compared: **`IDENTICAL = True`** (`.tmp/b31/review/fold-equivalence.txt`) | **Confirmed byte-for-byte**, not "equivalent by inspection" |
| V13 | `dist/` has no stale v1 artefact and is the real build output | on disk `dist/schedule` = **8** files (no `bridge.js`/`jsonl.js`/`paths.js`/`index.js`); fresh `tsc -p tsconfig.json --outDir …/distcheck` → **77 files, 0 mismatch, 0 missing**; the only non-tsc file in `dist/` is `client.js` (generated by `build.mjs`); `dist/schedule/dots.js` exports only the v2 set (`clampDays`/`recentDateKeys`/`digestDay`/`buildDshStatus`/`emptyDotsSnapshot`/`aggregateDotsV2`/`collectDotsSnapshotV2`/`dotsSnapshotFromV2`) | **Confirmed** — the "tsc does not delete outputs of deleted inputs" trap was actually handled |
| V14 | `test/plugin-tools-v2.test.mjs` (the T10 file-set / forced-push heuristic) was **not** touched | `git diff --stat packages/dsh-dots/test/plugin-tools-v2.test.mjs` → empty; its HEAD/disk ledger identical (14 tests / 75 `assert.`); forbidden-pattern list (`unlink(`, `rm -r`, `reset --hard`) unchanged | **Confirmed** — the guard I pre-registered was not weakened |
| V15 | Test-file ledger: deletions are reported with their assertion counts, kept cases are not weakened | I read every changed test file's full diff and recounted per file with `count.mjs` (§5). Only `dots.test.mjs` and `schedule-jsonl.test.mjs` kept cases; all their edits are v1→v2 retargets, one appended assertion (`buildDaySummaryPayload`), and two deleted cases whose subject no longer exists | **Confirmed, with one coverage exception → P1-1** |
| V16 | The `.ets` change is ArkTS-clean | Designer capture re-read: `apps/arkui-schedule/.build-logs/build-20261201-064540.log` (103,561 B, mtime **06:47:49** > newest app source **06:23:57**), `Finished :entry:default@CompileArkTS... after 1 min 24 s 778 ms` (executed, with elapsed), `BUILD SUCCESSFUL in 1 min 58 s 547 ms`, `42 tasks in total: 23 executed, 19 up-to-date`, `UP-TO-DATE … CompileArkTS` **0**, `\bERROR\b` **0**; console `[overlay] applied=false`, `Exit code: 0`, HAP 6,060,965 B / 16 entries, `✓ 产物验收通过` | **Consistent, but not executed by me → `unverified by reviewer`** |

## 2. Lane A — dead merge chain + sample dirs (reviewed, accepted)

The deletion order is the right one (`attachmentMerge.ts` is only reachable through `gitMerge.ets`, so removing
the model first would have been a live-module deletion; the report states the order explicitly in §7.19).
The guard rework is an upgrade rather than a replacement:

- HEAD's DWP-13 was a *reachability* pin (`importers === []` **and** "the file still contains `writeBytesFile(`");
  that second assertion demanded the dead code keep existing, which is exactly what b31 removes. It is now
  three absence guards — the two files must not exist, nobody may import either name, and the two v1 write
  primitives (`liveArchivePath(`, `writeBytesFile(`) must not appear anywhere. That keeps the anti-resurrection
  property and adds the missing "the code itself is gone" property.
- DWP-14's exemption was the only reason the dead file was ever allowed to write `devices/**`. With the file
  gone the exemption is deleted and the ±4-line "write API near a devices path builder" scan now covers every
  source file — equivalent on today's tree, strictly wider on any future one.
- `MEASURED`: `assert.` 40 → 41, tests 14 → 14; no assertion narrowed (I compared the 12 untouched DWP-01…12
  cases line by line).

Sample dirs: no code reads a cwd-relative `devices/` (`git grep README` over `entry/src` and the plugin's `src`
returns nothing; the app's runtime paths are built under `<filesDir>/git-repo/`), and the three READMEs were the
only tracked files under `devices/`. Removing them is a documentation change with no runtime surface.

## 3. Lane B — atomic media write (reviewed, accepted)

The implementation follows the two in-tree precedents instead of inventing a third discipline
(`timelineWriteStore.atomicWriteIn`, `packages/dsh-dots/src/timeline/write.ts:atomicReplace`): same-dir temp →
overwriting rename → backup-then-rename fallback → delete backup last, and never `unlink` the final path.
Two details worth crediting because they are where this kind of change usually goes wrong:

1. **Bytes stay bytes.** HEAD's writer moved an `ArrayBuffer` and never decoded text; the new one still does
   (`fs.writeSync(file.fd, bytes)`), so a file's BOM/byte order is untouched. (b25's regression was exactly a
   text rewrite in this area.)
2. **The failure branch was inverted carefully.** The old code's only failure mode was "throw, file may be
   truncated"; the new one must not silently swallow, so the write branch does
   `closeQuietly → removeSideQuietly(tmp) → throw mediaWriteError(path, describeError(error))` and preserves
   the original sentence. AWS-03 pins that *order* with an exact regex, not just the presence of the calls.

The residue argument is real and I verified both halves of it (§1 V10): the app's upload scope excludes
`.tmp-`/`.bak-` by segment, and the exporter filters `media/` entries by filename shape. So "even if cleanup
fails it will not pollute the repo" is a checkable statement here, not a hope.

**Residual, registered as P2-4:** the fix protects *future* writes only. A media file that the old code already
truncated is still skipped forever by both writers (`fileExists(target) ⇒ continue`, `archiveDay`/`archiveImageRefs`),
so the self-healing gap that motivated the fix is closed for new bytes and unchanged for old ones. Nobody can
detect a truncated JPEG without decoding it, so this is a fair boundary — but it should be written down rather
than implied by "permanently committed" being solved.

## 4. Lane C — plugin v1 removal (reviewed; one P1)

What is right:

- The v1 half of `dots.ts` (`listDeviceDirs`, `aggregateDots`, `collectDotsSnapshot`, `dotsSnapshotFromBridge`,
  `DotsScanOptions`, `DotsBridgeOptions`) is gone; the surviving surface is exactly the live v2 set plus the
  shared helpers (`digestDay`, `clampDays`, `recentDateKeys`, `buildDshStatus`, `emptyDotsSnapshot`).
- `aiOptions.ts` (new) carries `aiOptionsFromEnv` + `ScheduleAiOptions` with the env-var names, defaults and
  label unchanged; both live importers now point at it; no duplicate definition remains.
- The three comment stales outside `schedule/` that I predicted in phase 1 were actually fixed
  (`sync/bootstrap.ts`, `timeline/paths.ts`, `timeline/write.ts`, and `v2Bridge.ts`'s "v1 原样保留" header).
- `plugin-tools-v2.test.mjs` untouched (V14) — the T10 file-set list names only live files, so it stayed green
  without editing it, which is the correct outcome.
- `dist` hygiene (V13) is the strongest part of this lane: deleting a source does not delete its `dist` twin,
  and the lane deleted them by hand and verified an 8-file, 0-orphan build.

**P1-1 (the only blocking finding): the surviving copy of the fold rule lost its only pinning test, and the
stated replacement coverage does not cover it.**

- Live code: `packages/dsh-dots/src/schedule/dots.ts:205` (`foldById`), `:188` (`sortRecords`), `:182`
  (`tsMillis`) — byte-identical to HEAD (`V12`), consumed by `digestDay()` (`:243` region) which
  `aggregateDotsV2()` calls at `dots.ts:572`.
- Deleted assertion: `packages/dsh-dots/test/schedule-jsonl.test.mjs` at HEAD had
  `jsonl：foldById 同 id 取较晚 ts，不同 id 全保留且按 ts 升序` (the same-id/later-ts invariant **plus** the
  `sortRecords` ordering). It was deleted with the rest of the file's jsonl/paths cases.
- Why the header's justification does not hold: `schedule-jsonl.test.mjs:9-10` now says "折叠与日期归属的不变式
  由活路径承担：`timeline_list` 的 `parseTimelineDay` … 与 `dsh_dots` 的 `digestDay`". `parseTimelineDay`
  does pin its **own** fold (`timeline/records.ts:559-604`, tested in `plugin-timeline-v2.test.mjs` cases
  10/11/12) — a different implementation with a different tie-break rule — and `digestDay`'s retained case
  (`dots.test.mjs:260-284`) feeds **only distinct ids** (`t1…t5`, `m1…m4`), so it passes identically if
  `foldById` were replaced by `return records`. There is no test that fails if the relocated rule regresses.
- Why this is P1 and not a papercut: the batch's own standing constraint is "never weaken a **live**
  assertion", and this is the one place where a rule that still ships lost the only assertion that pinned it,
  while the file that used to pin it now claims coverage that does not exist.
- Minimal fix (≈6 lines, no revert): in `dots.test.mjs`'s `digestDay` case, add one pair of records with the
  **same id** and different `ts` (e.g. `{id:'dup', ts:…T09:00…, title:'旧'}` and
  `{id:'dup', ts:…T12:00…, title:'新'}`) and assert `total`/`topTitles` reflect the later one. That pins the
  relocated rule where it now lives. If instead the Designer prefers to delete the redundant fold from
  `digestDay` (its production input is already folded by `parseTimelineDay`), that also resolves the finding —
  but then `schedule-jsonl.test.mjs:9-10` must stop claiming `digestDay` covers folding, and MODULES §7.19 /
  项目理解 §4.0 must say the rule was dropped rather than relocated.

Coverage I checked and found **acceptable** (deleted with a genuine subject): `aggregateDots：单设备 3 天数据`
and `aggregateDots：多设备同日合并…` — both exercised only the removed `aggregateDots()`. Their invariants
(days ordered by dateKey desc, per-day `total/open/done`, `totals`, topTitles ordering) are carried by the live
path through `dots.test.mjs:415-470` (real repo + real tool, two days, totals `{2,4,2,2,0}`, topTitles) and
`plugin-tools-v2.test.mjs:302-319`. The window-clamp, bad-line and `E_DOTS_IO` cases were retargeted to
`aggregateDotsV2`/`collectDotsSnapshotV2` with equal-or-stronger assertions (the `E_DOTS_IO` case now covers
both an `EISDIR`-style failure **and** an injected non-`ENOENT` read error, with a comment explaining the
Windows `ENOENT` nuance).

## 5. Assertion ledger — re-derived, and it adds up

Per file, from `git show HEAD:` vs the working tree (`count.mjs`):

| file | HEAD | now | Δ |
| --- | --- | --- | --- |
| `apps/…/tools/test/attachmentMerge.test.mjs` | 20 tests / 82 `assert.` | deleted | −20 / −82 |
| `apps/…/tools/test/atomicMediaWrite.test.mjs` | — | 5 / 18 | +5 / +18 |
| `apps/…/tools/test/noDevicesMediaWrite.test.mjs` | 14 / 40 | 14 / 41 | 0 / **+1** (stricter) |
| `packages/dsh-dots/test/schedule-bridge.test.mjs` | 9 / 125 | deleted | −9 / −125 |
| `packages/dsh-dots/test/schedule-jsonl.test.mjs` | 10 / 76 | 5 / 45 | −5 / −31 |
| `packages/dsh-dots/test/dots.test.mjs` | 10 / 115 | 8 / 102 | −2 / −13 |
| `packages/dsh-dots/test/plugin-tools-v2.test.mjs` | 14 / 75 | 14 / 75 | 0 / 0 |

App: 3,433 → **3,418** tests / 15,139 → **15,076** `assert.` (= −82 −20 +18 +1). Plugin: 1,051 → **1,035**
tests / 6,934 → **6,765** `assert.` (= −125 −31 −13). The report's arithmetic is exact; test-file counts also
match (`*.test.mjs`: app 166 → 166, plugin 98 → 97).

**Weakened assertions: 0.** I read every changed case: the kept cases that changed are v1→v2 retargets with
1:1 assertions (plus one appended `buildDaySummaryPayload` assertion replacing a deleted `recordDateKey` call,
which is an equivalent-or-stronger retarget because it exercises a live consumer instead of a deleted
function). The only "lost" coverage for a live rule is P1-1.

## 6. Gates (Designer's captures, re-read by me)

| Gate | Captured value | My check |
| --- | --- | --- |
| app suite `.tmp/b31/integration/app-suite.out` | 3556 tests / 488 suites / 3556 pass / 0 fail / 0 skip | tail re-read; `app-suite.exit` = `APP_SUITE_EXIT=0`; b30 3571 −20 +5 = 3556 consistent |
| `validate.out` | 8/8 (JSON5/JSON 70, relative import 659, main static import 906, pages 13, rawfile/git 2), exit 0 | re-read; deltas vs HEAD's 70/667/919 are consistent with deleting two importing files |
| `tsc.out` | `TSC_EXIT=0` | re-read **and** independently re-ran `tsc -p tsconfig.json --noEmit` for the plugin → exit 0 |
| `overlay.out` | `applied=false` / `orphans=0` | re-read |
| plugin suite `.tmp/b31/integration/plugin-suite.out` | 1166 / 1164 pass / 0 fail / 2 skip | tail re-read; `plugin-suite.exit` = `PLUGIN_SUITE_EXIT=0`; 1182 −9 −5 −2 = 1166 consistent |
| my targeted plugin run | `node --test test/{dots,schedule-jsonl,plugin-tools-v2,repo-root}.test.mjs` → **38/38 pass, 0 fail** | executed by me |
| my targeted AWS run | `node --test …/atomicMediaWrite.test.mjs` → **5/5 pass**, negative control rejects HEAD with 9 violations | executed by me |

Rule 9 (V16) is a real build log with an ordered mtime and a non-up-to-date `CompileArkTS`; I did not run
`hvigor`, so the compile claim is `unverified by reviewer` while the log itself is self-consistent.

## 7. Findings

**P0: none.** No path claims a success that did not happen; nothing deletes user data; the one behavioural
change (temp+rename) is narrower than the old behaviour on every branch, and its failure path still surfaces
the original sentence.

**P1:**

1. **P1-1 — the relocated `foldById`/`sortRecords` rule has no test that would fail on a regression, and the
   file that used to pin it now claims coverage that does not exist.**
   `packages/dsh-dots/src/schedule/dots.ts:182/188/205` (live, byte-identical relocation);
   `packages/dsh-dots/test/schedule-jsonl.test.mjs:9-10` (claim); `packages/dsh-dots/test/dots.test.mjs:260-284`
   (retained `digestDay` case, distinct ids only). Fix: one duplicate-id pair in that `digestDay` case, or
   delete the redundant fold and say so in the two docs — §4 has the exact wording.

**P2 (registered, non-blocking):**

1. **P2-1 — two test-file comments still cite the deleted `attachmentMerge.test.mjs` as the canonical
   example.** `apps/arkui-schedule/tools/test/exportImport.test.mjs:12` and
   `apps/arkui-schedule/tools/test/remoteAccess.test.mjs:13` ("与 … attachmentMerge.test.mjs 同一套写法").
   Trivial wording fix; the batch fixed eight doc sites but missed these two, and the file they name no longer
   exists.
2. **P2-2 — a stale "cross-device" label in `dots.test.mjs`.** `:463` asserts with the message
   `跨设备（pc-a + pad-1）聚合`, and the fixture at `:127` uses `id: 'pad-1'`; in v2 there is one shared
   timeline, so the sentence describes a v1 concept. The numbers are still right (they are just two records in
   one day file); only the label is stale.
3. **P2-3 — the handover line in `项目理解.md` still points at b30.** Line 6: "Designer handover: batch **b30**
   is **delivered but uncommitted**". §4.0 was correctly renumbered for b31 (b30 → §4.0a), so the one sentence
   that states *which batch is in flight* is now the only stale part of the handover block — and that file is
   the context-handover载体, so it is the sentence a fresh Designer would read first.
4. **P2-4 — the residual half of b25 P2-2 is not stated.** Both media writers skip when the target exists
   (`attachmentStore.ets` `archiveDay`/`archiveImageRefs`, `fileExists(target) ⇒ continue`), so a media file
   truncated by the *old* code stays truncated forever; the fix protects only new bytes. Worth one sentence in
   MODULES §7.19 / 项目理解 rather than leaving "permanently committed" reading as fully solved.
5. **P2-5 — doc-prose repetition and two half-annotated rows.** The deleted-service note is repeated verbatim
   eight times inline in tables (`docs/FAILURE-MODES.md:16,158,177,178,218`;
   `docs/PERSISTENCE.md:25,48`; `docs/FEATURE-BACKLOG.md:97,332-337,346,355,466`). It is truthful, but the two
   `FAILURE-MODES.md:177-178` rows keep the bare strings `services/gitMerge.ets:233` / `:256/:283` inside the
   line-number column, so a line-pointer scanner still resolves them to a file that no longer exists. A single
   footnote row would read better and scan clean.
6. **P2-6 — `atomicMediaWrite.test.mjs:38` pins argument *names* in order** (`['path','path','target','cached','target']`).
   That is a fine anti-silence device, but a benign local-variable rename inside `attachmentStore.ets` will turn
   it red; the failure message says what to do, so this is a maintenance note, not a defect.

## 8. Unverified (cannot be settled from this machine)

- **Device filesystem semantics of `renameSync` over an existing target** (the whole point of Lane B) — no
  tablet, no `hdc`, no second device. `draftStore.ets:14` already records the same caveat for its own atomic
  replace. The suite proves *shape*, not *atomicity*.
- **Power-loss / kill window**: no `fsync` is issued, so "rename then durable" is not claimed and cannot be
  tested here. The temp/backup residue behaviour under a real crash is `unverified`.
- **`.tmp-*`/`.bak-*` visibility to every reader** — I verified the two readers I could find (upload scope,
  exporter). A reader I did not think of would need a device or a broader audit.
- **The plugin's new `dist` inside a real, restarted DSH** — the tools' runtime behaviour is covered only by the
  suite; no DSH restart was performed (same boundary b24/b30 recorded for preset rows).
- **ArkTS compile**: judged from the author's Rule 9 log (V16), not re-run.
- **b25 §C P2-6 (Chats typed-failure visibility)** and **b30 F4 (a new record can still be re-dated after media
  was written)** remain open and are outside this batch.

## 9. Revert-path review

All three modules are registered in `docs/MODULES.md` §1 (3 rows) / §2 (1 row) / §7.19, each with a pre-commit
rollback and a `git revert` path, and each is an independent leaf. I checked the three paths against the tree:

- `mod-app-dead-devices-merge-removal`: `git checkout -- devices apps/…/gitMerge.ets apps/…/attachmentMerge.ts
  apps/…/attachmentMerge.test.mjs` + restore DWP-13/14 **does** restore the pre-batch state, because those four
  paths are the only ones this module touched; the note that `RecordEditorView.mergeAttachments()` must not be
  deleted is correct (a same-named local array dedupe, unrelated).
- `mod-app-atomic-media-write`: reverting `attachmentStore.ets` + deleting the new test is complete — no other
  file references the new helpers (`TMP_INFIX`/`BAK_INFIX` are file-local constants, `sideSuffix`/`closeQuietly`/
  `removeSideQuietly`/`mediaWriteError` are private).
- `mod-plugin-v1-schedule-removal`: the registration is right that restoring `src` alone leaves stale `dist`
  (and that the suite then goes red) and that `node scripts/build.mjs` is the rebuild step; restoring the four
  `src` + four `dist` files and the v1 halves of `dots.ts`/`types.ts` is exactly the inverse of this diff.
  One nit: the v1 half of `dots.ts` is ~220 lines of restored code, so "revert by hand" is only realistic
  within the same batch window; after the Lead commits, `git revert` is the sane path, which is what the table
  says anyway.

**Missing from the registration (P2-level, same family as P2-3):** the reviewer section of `docs/MODULES.md`
§7.19 already points at this file, so no edit is needed there; only the `项目理解.md` handover line and the two
stale comments (P2-1/P2-2) remain to be trued up.

## 10. Verdict

```
Independent verdict: freeze-with-fixes — P0 0 / P1 1 / P2 6
```

> **This is the r1 verdict and it is superseded.** The author fixed every r1 finding; see
> **§11 Delta review (r2)** at the end of this file for the re-verification, the falsification of the P1 fix,
> and the final verdict (`freeze — P0 0 / P1 0 / P2 1`).

The batch is exactly what it claims to be: three independent leaves, zero behavioural change outside atomicity,
deletions that are provably unreachable at `HEAD`, a guard rework that is strictly stronger, an atomic writer
that follows the two existing in-tree disciplines and ships with a negative control that genuinely fails on the
old code, and a `dist` that is byte-identical to a fresh emit with no stale artefacts. The gates I could re-read
are self-consistent and the ledger arithmetic is exact.

The single P1 is a coverage/truthfulness defect, not a behavioural one: a relocated **live** rule lost the only
assertion that pinned it, and the header sentence that replaces it does not hold (`digestDay`'s retained case
has no duplicate ids; `parseTimelineDay` pins a different implementation). It is closeable with ~6 added lines in
`dots.test.mjs`, or by deleting the redundant fold and correcting the two documents — I will re-review either
delta and nothing else in this batch needs to move.

## 11. Delta review (r2)

> **Delta re-verified independently.** HEAD is still `798daa9`; the r2 tree is the r1 tree plus **five** edits:
> `packages/dsh-dots/test/dots.test.mjs` (the P1 pin), two app test files (comment-only, P2-1), `docs/` prose
> (P2-5) and `项目理解.md` (P2-3/P2-4, outside the repo). No production source changed — newest app source is
> still `attachmentStore.ets` **06:23:57** < the Rule 9 log **06:47:49**, and newest plugin `src/*.ts` is
> **06:44:10** < `dist/schedule/dots.js` **06:58:27**, so the r1 build/gate evidence still covers this tree.

### 11.1 Falsification attempt on the P1 fix — it fails for the right reasons

The fix adds one duplicate-id pair to the retained `digestDay` case (`dots.test.mjs:283-291`):
`{id:'dup', T09:00, 旧标题, done:true}` + `{id:'dup', T12:00, 新标题, open}`, asserting `total===1`,
`open===1`, `done===0`, `topTitles===['新标题']`. On the real tree the built `digestDay` returns exactly
`{total:1, open:1, done:0, topTitles:["new"]}` (my probe), so all four hold.

I did not take the executor's mutation on trust. I copied `dist/` + `test/` + `package.json` **outside the repo
sources** into `.tmp/b31/review/mut/{mutantA,mutantB}`, patched only the copied `dist/schedule/dots.js`, and ran
the copied `dots.test.mjs` (`mutate.mjs`, outputs `.tmp/b31/review/mut-*.out`):

| mutant | what it does | result |
| --- | --- | --- |
| **A — no fold** | `foldById` body → `return records.slice()` | ✖ fails: `同 id 只算一条` — **actual `2`, expected `1`** |
| **B — wrong winner** | fold keeps the **earliest** version (`sortRecords(...).reverse()`), count still collapses to 1 | ✖ fails: `open/done 也按折叠后的集合算：较早版本的 done:true 不生效` — **actual `0`, expected `1`**; `total` passes (still 1) |

Mutant B is the one that matters for "not merely counting": a fold that keeps the *older* version produces the
right `total` and is caught only by the open/done/topTitles trio — i.e. the assertion pins **which version
survived**, not just how many rows there are. (`done===0` and `topTitles===['新标题']` are two further
discriminators behind it: the older row is `done:true` with title `旧标题`, so keeping it flips both.) Two
independent mutation mechanisms (the executor patched `src` + rebuilt; I patched the copied `dist`) agree.

`test/schedule-jsonl.test.mjs` is unchanged (still 5 tests / 45 `assert.`), so its header claim now rests on a
case that demonstrably fails without the relocated fold. **P1-1: CLOSED.**

### 11.2 Finding-by-finding status

| finding | fix | my check | status |
| --- | --- | --- | --- |
| **P1-1** fold coverage | duplicate-id pin added at `dots.test.mjs:283-291` | mutant A fails on `total`; mutant B (count correct, wrong winner) fails on `open`; real tree matches all four assertions; `schedule-jsonl.test.mjs` untouched | **CLOSED** |
| **P2-1** stale comment refs | `exportImport.test.mjs:12` → `remoteAccess.test.mjs / handwritingMediaScope.test.mjs`; `remoteAccess.test.mjs:13` → `handwritingMediaScope.test.mjs` | diffs are exactly one comment line each (no assertion touched); `handwritingMediaScope.test.mjs` really uses `registerHooks` (`:7`,`:14`) and `noDevicesMediaWrite.test.mjs` really does not (**0** hits) — so the new citation is true, which the old one had stopped being | **CLOSED** |
| **P2-2** stale cross-device label | `dots.test.mjs:473` → `共享时间线聚合，按 dateKey 倒序` | message changed; fixture and assertions untouched (`pad-1` is a seed record id; the API call at `:426` passes `pc-a`) | **CLOSED** |
| **P2-3** handover line | `项目理解.md:6` → "batch **b31** is delivered but uncommitted" | re-read; §4.0 = b31, b30 → §4.0a, older sections renumbered | **CLOSED** |
| **P2-4** residual boundary | stated in `项目理解.md` §4.0 unverified and `MODULES.md` §7.19 | both sentences say "atomic writing protects new bytes only; files truncated by the pre-fix code are never repaired — a verify/GC pass is a separate decision, registered not built" | **CLOSED** |
| **P2-5** note duplication | FAILURE-MODES 5→**4**, PERSISTENCE 2→**1**, FEATURE-BACKLOG 6→**4** (my counts: 4 / 1 / 4, matching); `FAILURE-MODES.md:177-178` pointers now carry `（文件已于 b31 删除）` at the pointer | mostly good — **one site still dangles**, see §11.4 | **PARTIAL** |
| **P2-6** argument-name pinning | deliberately unchanged | I graded it a maintenance note in r1 and do not escalate it | **CLOSED (accepted as-is)** |

### 11.3 The two judgement calls you asked me to rule on

- **(a) PERSISTENCE §结构问题速答 lost its note entirely (gitMerge dropped from the store list).** **Correct,
  and better than a note.** That sentence enumerates the *existing* per-store file accessors
  (`outboxStore / draftStore / GitSyncService / timelineWriteStore / chatStore`); keeping `gitMerge` there — even
  annotated — would have been the "claiming a deleted store still exists" error this batch is trying to remove.
  A strict "one note per section" rule would have forced a false sentence; dropping the dead entry leaves the
  sentence true with nothing to annotate. No further action.
- **(b) FEATURE-BACKLOG §3.12 keeps the heading marker (`:329`) **and** the 补记 (`:337-340`).** **Correct, not
  duplication.** The table row (`:97`) is the backlog index entry, the heading is the section entry, and the
  补记 is the body correction that the heading's own `（见下）` points at. Dropping the 补记 would leave a dangling
  cross-reference; dropping the heading marker would leave a live-looking backlog item. Two markers for two
  different readers (index vs body) is the right count here.

### 11.4 The one thing still open

- **P2-5 (partial) — `docs/FAILURE-MODES.md:218` still lists `gitMerge.ets:233/256/283` with no deletion marker.**
  The line is the actionable one ("需要复查 … 确认每条都在上游有等价的可读提示"): it tells a future agent to recheck
  three catch blocks in a file that no longer exists, while the same three pointers at `:177-178` do carry
  `（文件已于 b31 删除）`. Fix is one token — append `（文件已删）` after `gitMerge.ets:233/256/283`, or drop those
  three pointers from the list since they cannot be rechecked. Does not block the commit.

### 11.5 Ledger and gates on the r2 tree

- **Ledger (UTF-8-recounted, `.tmp/b31/review/totals.mjs`):** plugin `assert.` 6,934 → **6,769** (Δ −165 = −125
  −31 −13 +4), tests 1,051 → **1,035**; app `assert.` 15,139 → **15,076** (Δ −63, unchanged — the r2 app edits
  are comments), tests 3,433 → **3,418**. `dots.test.mjs` = 8 tests / **106** `assert.` (was 102). These match the
  delta report exactly; **weakened 0** still holds. (Traceability note: an earlier whole-tree recount of mine read
  7 asserts low because PowerShell's `Get-Content` mis-decodes these UTF-8 files; the numbers above come from a
  reader that decodes them correctly, and the per-file ledger reproduces either way.)
- **Full app suite on this exact tree** — `.tmp/b31/integration/app-suite-final.out` (07:15:52, after every r2
  edit): **3556 tests / 488 suites / 3556 pass / 0 fail / 0 skip**, `app-suite-final.exit` = `APP_SUITE_EXIT=0`.
  Same numbers as the r1 run, so the delta introduced no red.
- **Plugin suite** `.tmp/b31/fix/plugin-suite.out`: **1166 / 1164 pass / 0 fail / 2 skip**, `PLUGIN_SUITE_EXIT=0`.
- **The two comment-edited app files alone** `.tmp/b31/fix/app-two-files.out`: **119/119**, exit 0.
- **`dist` re-verified** on the r2 tree: a fresh `tsc --outDir .tmp/b31/review/distcheck2` gives **77 files,
  0 mismatch, 0 missing** against `packages/dsh-dots/dist` — the committed artifact still equals a clean build,
  and no rebuild was needed because no `.ts` changed.
- **Rule 9 still covers this tree**: log 06:47:49 > newest app source 06:23:57; only `.mjs` tests and docs
  moved afterwards. Unchanged and still `unverified by reviewer` (I do not run `hvigor`).

### 11.6 Final verdict

```
Final verdict (r2): freeze — P0 0 / P1 0 / P2 1 (documentation pointer only)
```

The r1 P1 is genuinely closed, and closed for the right reason: I could not keep it open with either mutation I
tried — "no fold" and "fold keeps the wrong version" both make the new case fail, the second one *only* through
the assertions that pin which version survived. The r1 P2s are closed or accepted with reasons I agree with
(P2-6). The single remaining item is a one-token doc pointer (`FAILURE-MODES.md:218`) with no bearing on code,
tests or behaviour; it can ride along in the same commit or stay registered.

Nothing in this batch now needs to move before the Lead commits. Everything below the line is unchanged from r1
and stays true of this tree: unverified device `renameSync` semantics, the power-loss window, no `fsync` claim,
residue visibility to readers I did not find, the plugin's new `dist` never loaded by a restarted real DSH, and
the open b25 §C P2-6 / b30 F4 items.
