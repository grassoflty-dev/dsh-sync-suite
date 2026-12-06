# REVIEW-b47-merged-r2 — delta re-review of the merged b45+b46+b47 tree (M3 fix round)

> **SUPERSEDED IN ONE PART (2026-12-06, b48C):** the dots-only part of this delta review is **superseded by the
> user's correction**. Both cloud and dots conversations converse with the remote DSH; dots adds only a
> **per-target-instance remote-control tool grant** (a real grant-table permission, not a UI assignment) —
> `model/remoteCapability.remoteGateStateOf()`; `remoteEntryVisible()` is deleted and the exit is keyed on a remote
> target. Everything else stands as the **historical record**; no finding below is rewritten.

Reviewer: `planner-b47/review-b47-delta`, route `dsh-opencode-go / deepseek-v4.1-flash / reasoning_effort: high`.
I did **not** write any of the code, tests or docs under review. Read-only: no source/test/doc edit, no commit, push,
tag or `.git` write, no DSH restart, no subagent, nothing installed on the tablet, **no build** (`tools/build-harmony.ps1`,
hvigor and devecocli were not invoked; the overlay build lock stayed free). The only file this review creates is this
document. Scope: the **delta** since `docs/REVIEW-b47-merged.md` (verdict `freeze-with-fixes — P0 0 / P1 0 / P2 4 /
P3 11`), i.e. the M3 fix round plus the doc corrections it made; the frozen b45/b46/b47 subject matter is re-checked
only where a finding claims it changed.

## 1. Frozen inputs

| Item | Value |
| --- | --- |
| Repo | `C:\Users\GWL\Desktop\itwillclaude\dsh-sync-suite`, branch `main` |
| HEAD | `653dce500a59194db59c67d88a3b8343fabdf3dc` (`[mod-app-chat-create-copy]`, b46) — unchanged from the previous review |
| M3 (uncommitted) | 6 modified + 8 untracked = 14 `git status --porcelain` entries at start (7 untracked review/plan docs + the two b47 new sources + `chatConversation.ts`); this review adds the 15th |
| Base for "old" sides | `git show 182e200:<path>` (and `653dce5` for M3-only doc diffs) |
| Overlay | `applied=false`, `orphans=0` at 20:24:11 **and** at 20:41 (after the gates) |
| Builds | none run by me; `apps/arkui-schedule/.build-logs/build-20261205-201351.log` only **read** |
| Gates | re-run by me (§6); plugin untouched (`git status` shows nothing under `packages/**`), so it is not a gate |

M3's source-side delta (from the two files that carry code comments/state):
`pages/ChatDetail.ets` (`load()` reset + bottom-block gate + two docstrings), `services/chatStore.ets` (one comment
line); the rest of M3 is documentation (`MODULES.md`, `VERIFICATION.md`, `COMMIT-PLAN-2026-12-05.md`,
`REVIEW-b47.md`, `CHAT-DEMO-INTEGRATION.md`).

## 2. Verdict

**`freeze-with-fixes — P0 0 / P1 0 / P2 1 / P3 9`**

Both functional fixes of the fix round land correctly and are pinned by tests that fail on the old tree
(P2-2 gate, P3-10 reset), the red-proof artefact is now a real artefact (12/12 RED on `182e200`, same 12 patterns
12/12 GREEN on the working tree), and the withdrawn process claim is gone. One P2 remains by decision (P2-1,
`已创建` tense), three prior P3s were deliberately left alone (P3-7/8/9), and the fix round introduced six new
P3-level documentation defects — most importantly the assertion count, which the docs re-froze at **70** while the
final `chatDemoAlign.test.mjs` carries **74** `assert.` (M3 added four pins) and the module registration still says
"10 条 / 10/10" for a red proof its own sibling doc now records as **12/12**.

## 3. The seven delta checks

| # | Check | Result | Basis |
| --- | --- | --- | --- |
| 1 | P2-2: bottom block gated exactly on `kindResolved && !declaredPending && messages.length > 0`; note not painted in declared-pending/empty states; CDA-06 pins it | **VERIFIED** | `ChatDetail.ets:689` is literally `if (this.kindResolved && !this.declaredPending && this.messages.length > 0) {`; the note is called only at `:693` (`ReadOnlySlotNote`, builder `:644-659`, sentence from `chatConversation.ts:36-37`); declared-pending sets `messages=[]` (`:222-232`, `:246-256`), the empty branch is `:681-682`; CDA-06 (`chatDemoAlign.test.mjs:179-197`) uses the exact gate string as its `between` anchor (`assert.ok` on the anchor ⇒ a gate edit reddens it) and pins `messages.length > 0`, `!declaredPending`, both builders and the note's own body |
| 2 | P3-10: reset of `kindResolved`/`sessionKind`/subtitle at the start of every `load()`; CDA-05 pins it | **VERIFIED** | `ChatDetail.ets:203-210` resets `errorText`, `declaredPending`, `loading`, then `kindResolved=false` + `sessionKind='cloud'` + `refreshSubtitle()` before the `chatId` early-return and before any await. CDA-05 (`chatDemoAlign.test.mjs:173-176`) pins both state assignments inside the `load … refreshSubtitle` slice. Nit: the subtitle *refresh call* is not itself pinned (only `/subtitleOf\(this\.sessionKind/` anywhere in the page, which matches the helper); a stale `updatedText` in the subtitle is not reachable through the UI (the only re-entry is retry-from-error / cancel-then-retry, which happen before any successful `applyMeta`) |
| 3 | P3-6 signature/`try` split; P3-5 comments cite `loadChat().preset` + `declarationPresetOf`; P3-7 only the M3 comment lines reworded | **P3-6 VERIFIED, P3-5 VERIFIED, P3-7 NOT as described** | `:325` `private async loadRemoteTarget(): Promise<void> {` and `:326` `try {` are split. `:15-16`, `:114`, `:265-270` now name `chatStore.loadChat()`'s `preset` and `chatStore.declarationPresetOf(id)`; `git grep declarationKindOf` hits only `docs/REVIEW-b46.md` and the previous review; `CHAT-DEMO-INTEGRATION.md:306` is corrected. **P3-7: exactly one of the four cited sites was reworded** (`chatStore.ets:361`, old `182e200:332` `要等电脑端接管后才由导出产生` → `只在导出阶段才产生`); `ChatDetail.ets:33` (`在电脑把它建成会话`), `:110` (`电脑还没建好会话`) and `Chats.ets:11-12` (`只能由宿主（电脑）…铸造出来`) are byte-unchanged. The "two comment lines" claim is not reproducible |
| 4 | P2-3: `.tmp/b47/red-proof.mjs` reads `git show 182e200:<path>` UTF-8; `.out` shows 12/12 RED + negative GREEN; re-run | **VERIFIED** | `red-proof.mjs:5` is `execFileSync("git",["show",\`182e200:${p}\`],{encoding:"utf8"})`; I re-ran it: `red=12/12 shape checks on HEAD`, the last line `GREEN … CDA-10 no fake streaming words`, exit **0** (the script exits 0 only when every shape check is RED). Not vacuous: the same 12 patterns evaluated against the working tree are **12/12 GREEN**, so they flip with the fix |
| 5 | New Rule 9 log `build-20261205-201351.log` (verified from the log itself) + HAP + `modules.abc` strings | **VERIFIED** | §5 |
| 6 | Re-run app suite / `validate-app` / `tsc` and record exact counts | **VERIFIED** | §6 |
| 7 | Doc corrections (§7.28 arithmetic, §7.29, §7.30, §15.30–§15.32, COMMIT-PLAN, REVIEW-b47, CHAT-DEMO line refs) | **PARTIAL** | Corrected: §7.28 arithmetic, §7.30 registration, §15.30 P3-4 correction, §15.31 arithmetic, §15.32 Rule 9/red proof, COMMIT-PLAN's withdrawn claim + M1/M2 + Rule 9 row, REVIEW-b47's 12/12. **Not corrected / newly wrong:** assertion count 70 vs **74** (three docs), §7.29 "10 条 / 10/10", REVIEW-b47's literal `\n`, CHAT-DEMO §9.2 inline line numbers, COMMIT-PLAN's HAP evidence path — see §4 and §7 |

## 4. Prior findings — one row each

| Finding | Status | Evidence (file:line) |
| --- | --- | --- |
| **P2-1** `已创建；内容会随后台同步到达` claims more than the tablet can prove | **STILL OPEN** (by decision) | Sentence unchanged at `model/chatDeclaration.ts:62`; still drives both panes' rows, both toasts and `ChatDetail`'s declared body. No copy change to `已在本机创建` and no Lead sign-off recorded; all four docs disclose it as open (`MODULES.md:1678`, `VERIFICATION.md:3281`, `COMMIT-PLAN-2026-12-05.md:106`, `REVIEW-b47.md:77`). Note `VERIFICATION.md:3224-3225` now *defines* "已创建" as "the tablet created the declaration", which is the interpretive reading the previous review asked to be decided explicitly — it reads like a justification, not the requested sign-off, so the product decision is still owed |
| **P2-2** read-only note painted in four content states | **CLOSED** | Gate at `ChatDetail.ets:689`; note rendered only at `:693`; CDA-06 `chatDemoAlign.test.mjs:179-197`; suite green (§6) |
| **P2-3** red proof vacuous (UTF-16LE read as UTF-8) | **CLOSED** | `.tmp/b47/red-proof.mjs:5` + `.tmp/b47/red-proof.out` (`red=12/12`); re-run reproduces; patterns flip GREEN on the fixed tree (§3 row 4); `VERIFICATION.md:3267-3269` documents the regeneration and the cause honestly |
| **P2-4** COMMIT-PLAN still carries the withdrawn "none could be dispatched" claim | **CLOSED** | `COMMIT-PLAN-2026-12-05.md:3-7` correction and `:109-111` "withdrawn claim" note; a repo-wide grep finds the phrase only inside the previous review's finding quote and this note. No other registration doc repeats it |
| **P3-1** "61 assert." wrong (actual 70) | **STILL OPEN — re-opened by M3** | Corrected from 61 to 70, but M3 added four pins in the same file (CDA-05 `chatDemoAlign.test.mjs:175-176`, CDA-06 `:186-187`), so the final file carries **74** `assert.` (`chatDemoAlign.test.mjs`, strict `assert.xxx(` = 74, helper calls included, matching the convention that makes `chatCreateCopy` 29). Docs still say 70: `MODULES.md:1667`, `VERIFICATION.md:3263`, `REVIEW-b47.md:74`; app-wide total is 15,987, not 15,983 |
| **P3-2** retarget arithmetic "strengthened 3 / equivalent 9" does not decompose | **CLOSED** | `MODULES.md:1635-1639` and `VERIFICATION.md:3229-3232` now say 12 retargets = **11 equivalent / 1 strengthened** (`emptyStateDoctrine:180`), weakened 0 / deleted 0, and cite the previous review's §4 — which matches its row-by-row table |
| **P3-3** b45 has no `MODULES.md` row | **CLOSED** | New `MODULES.md §7.30` at `:1683-1696` registers `mod-app-chat-kind-highlight` (fix direction, `kindVariantPairs`, CDU-02b, gates, review, the `'ghost':'secondary'` non-proof) |
| **P3-4** "`modules.abc` contains two `'ghost' : 'secondary'`" untrue | **CLOSED** | `VERIFICATION.md:3207-3210` states the sentence does **not** hold (0 hits in the extracted abc), says the b45 direction rests on fixed source blob + 12/12 test + red bytes, and that Rule 9 is unaffected. `MODULES.md:1695-1696` points to it |
| **P3-5** comments cite non-existent `declarationKindOf` / `listChats()` for the kind | **CLOSED** | `ChatDetail.ets:15-16`, `:114`, `:265-270`, `CHAT-DEMO-INTEGRATION.md:306`; `declarationKindOf` survives only in the two review records |
| **P3-6** `try` joined onto `loadRemoteTarget`'s signature | **CLOSED** | `ChatDetail.ets:325-326` |
| **P3-7** comment-only PC-as-builder residue at four sites | **STILL OPEN** (1 of 4 reworded) | Reworded: `chatStore.ets:361`. Unchanged: `ChatDetail.ets:33`, `:110`, `Chats.ets:11-12`. No test pins these shapes |
| **P3-8** CDU-02b guards token *names*, not colours; CDU-02 no longer ties the sheet to `Chats.ets`' `KindSegment` | **STILL OPEN** | `chatDeclarationUi.test.mjs` is not in the M3 diff (untouched since `653dce5`); CDU-02/02b at `:137-210` are as the previous review described. Also: `MODULES.md:1678` / `VERIFICATION.md:3281` classify P3-7/8/9/11 as "注释与文档级", which is wrong for P3-8 (a guard-strength gap, not a comment) |
| **P3-9** `CHAT-DEMO-INTEGRATION.md` §9.2 line drift | **STILL OPEN — footnote only** | `:297` appends "已更正为：… 440 / 534 / 610 / 644 / 689 / 545 / 614 / 237 / 340" (all of those check out against the tree), but the table cells themselves still hold the drifted values: `:287` `ChatDetail.ets:428` (MessageRow is **440**), `:288` `:598` and `:632` (ContinueOnPc **610**, ReadOnlySlotNote **644**), `:294` `:522` (DeclaredPending **534**), `:295` `:598` (**610**), `:285` `Chats.ets:544` (footnote 545). "已更正为" therefore over-claims: the values were listed, the table was not amended |
| **P3-10** reload never resets `kindResolved`/`sessionKind`/subtitle | **CLOSED** | `ChatDetail.ets:207-210`; CDA-05 `:173-176`; dots-only entry cannot survive a failed retry |
| **P3-11** COMMIT-PLAN staleness ("19 modified + 6 untracked", M1/M2 lists as pending) | **CLOSED** | `COMMIT-PLAN-2026-12-05.md:13` (M1/M2 committed, M3+M4 remaining, 6 modified), `:19-23` (M1 `4e471b0`, M2 `653dce5`), `:34`; the only residual is the disclosed `.tmp/b45/iso` worktree (`:118`; still listed by `git worktree list`, removal writes `.git/worktrees`, outside this review's remit) |

## 5. Rule 9 — verified from the log and the HAP itself

`apps/arkui-schedule/.build-logs/build-20261205-201351.log`:

- **104,400 B**, mtime **2026-12-05 20:17:58.820** > newest `entry/src/**` source **20:11:13.098** (`chatStore.ets`;
  `ChatDetail.ets` 20:10:46).
- `Finished :entry:default@CompileArkTS... after **3 min 18 s 447 ms**` ×1; `UP-TO-DATE … CompileArkTS` **0**;
  `\bERROR\b` **0**; `BUILD SUCCESSFUL in 3 min 58 s 821 ms`.
- HAP `entry/build/default/outputs/default/entry-default-unsigned.hap` = **6,218,497 B**, mtime **20:17:47.118**.
- I read `ets/modules.abc` **out of that HAP in memory** (no file written): **3,574,352 B** uncompressed, containing
  `本页只读：这条会话的消息由电脑上的 DSH 写入` ×1 and `已创建；内容会随后台同步到达` ×1; **0** hits for
  `已写进共享仓库` / `电脑下次同步会建好这个会话` / `待建会话` / `chat-requests`; `dots 对话` ×5,
  `新建云端对话` ×1. So Rule 9 is satisfied and the two required strings are really in the shipped artefact.
- Caveat (new, P3): the author's reusable extract `.tmp/b47/hap/ets/modules.abc` is **not** from this HAP — it is
  3,574,076 B, mtime 19:24:50 (the previous 6,217,975 B HAP), while `COMMIT-PLAN-2026-12-05.md:86` cites it as the
  evidence for the 20:17 HAP. The conclusion holds (I re-checked in memory); the artefact path is stale.

## 6. Gates re-run (no build)

| Gate | Command | Result |
| --- | --- | --- |
| App suite | `node --test "apps/arkui-schedule/tools/test/*.test.mjs"` | **tests 3,694 / suites 517 / pass 3,694 / fail 0 / cancelled 0 / skipped 0 / todo 0** (27,398 ms), exit **0** |
| validate | `node apps/arkui-schedule/tools/validate-app.mjs` | **8/8** — JSON5/JSON 70, relative imports 679, main static imports 936, pages 12, rawfile/git 2, exit **0** |
| types | `node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json` | exit **0** |
| targeted | `chatDemoAlign.test.mjs` / `chatDeclarationUi.test.mjs` | **11/11** (3 suites) and **12/12**, 0 fail |
| overlay | `node apps/arkui-schedule/tools/overlay.mjs status` | `applied=false`, `orphans=0` (start and end) |

The two source fixes are inside the measured set (no test file other than the new one changed:
`git status` touches no existing test file), so 3,694 stands for the fixed tree.

## 7. New findings in this delta (all P3)

- **R2-1 — the assertion count is stale again:** `MODULES.md:1667`, `VERIFICATION.md:3263` and `REVIEW-b47.md:74`
  say **70**; the file carries **74** (M3's P2-2/P3-10 pins at `chatDemoAlign.test.mjs:175-176,186-187`), app total
  **15,987**. Same class as the P3-1 that was being fixed; a one-number correction in three places.
- **R2-2 — `MODULES.md:1673` still says "红证：10 条形状断言 … 10/10 红"**, while the regenerated artefact and
  `VERIFICATION.md:3267-3268` say **12/12**. Two registration docs of the same batch disagree on the same number.
- **R2-3 — `REVIEW-b47.md:77` is one physical line containing four literal `\n` sequences** ("## 4. Independent
  review outcome (added 20:2x)\n\n`docs/REVIEW-b47-merged.md` …"). In CommonMark the backslash escapes `n`, so the
  heading is not a heading and the reader sees `nn`; the section is unreadable as markdown in the file that M4 commits.
- **R2-4 — `COMMIT-PLAN-2026-12-05.md:86` attributes the HAP strings to `.tmp/b47/hap/ets/modules.abc`**, which is the
  *19:24* extract (3,574,076 B / 19:24:50), not the 20:17 HAP (3,574,352 B). Verified in memory; the evidence pointer
  should name the HAP or be re-extracted.
- **R2-5 — `CHAT-DEMO-INTEGRATION.md:26` (§1, pre-existing text in a file M3 commits) is false today:** it says
  `ChatSessionPreset` is only `'chat' | 'other'`, that a `dots` preset "does not exist in the code", and that
  `listChats()` keeps only `'chat'` — but `chatList.ts:56` is `'chat' | 'dots' | 'other'`, `chatStore.ets:471` admits
  both cloud presets, and the cited `DotsPane.ets:177` is now a `placeholderRefusalReason(...)` call, not a
  `filterByKind`. §9.3 (`:306`) of the same file describes the opposite. Out of the M3 edit but inside the M3 commit.
- **R2-6 — the P2-2 gate also removes `在电脑上继续` from a *dots* session's declared-pending and empty-message states,
  and `VERIFICATION.md:3271-3274` does not disclose it:** the trade-off list covers cloud sessions (①) and genuine
  load failures (②) only. Gating is a legitimate answer to the previous P3 ("disclose or gate the dots-declared
  case"); the fix is one sentence in that list, not code.

No P0/P1: the fix round touched no protocol byte, no writer, no test subject and no pinned user-visible string; the
three gates reproduce; and every functional claim of the fix round is backed by a test that is red on the old tree.

## 8. Unverified / not reviewable here

1. Device rendering of either fix (the note's absence in the declared/empty states, the kind-aware bottom on a real
   declared row): no install, no `uitest`, no screenshot.
2. b45's isolated 3,675 / 513 run: `.tmp/b45/iso` still exists at `182e200` with the two b45 files modified, but its
   output artefact is gone and I do not write into a registered worktree.
3. Whether the host honours the adoption path (unchanged design boundary; not this batch).

## 9. Authorship

I wrote exactly one file: `docs/REVIEW-b47-merged-r2.md`. No source, test or other doc was created, edited, moved or
deleted; no commit, push, tag or `.git` write; no build, no install, no DSH restart, no subagent. The only side effect
of the required gate commands is the ordinary git-ignored build artefact directory `apps/arkui-schedule/tools/.build/`
produced by `tsc` (verified ignored by `.gitignore:4`), plus the test process's own temp files.
