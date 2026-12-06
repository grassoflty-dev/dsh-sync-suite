# COMMIT PLAN — 2026-12-06 (b48A + b48B + b48C), HEAD `9861e1c`

> Author: single Designer. No commit, push, tag or `.git` write was made by any lane of this batch; **Lead owns git**.
> Overlay was `applied=false` / `orphans=0` at planning time, and the pre/post `git status --porcelain` sha256 around the
> merged build is identical (`98B5B83D…`, `.tmp/b48-rule9-r2/pre-git-status.out` / `post-git-status.out`).
> Gates were run on the merged tree at 10:36–10:38 local (Rule 9 build) and 10:1x–10:3x (evidence lanes); captures under
> `.tmp/b48b/`, `.tmp/b48c2/`, `.tmp/b48-rule9-r2/`, `.tmp/b48/` (read-only for this lane).
> **Every number below is either re-derived by this lane or attributed to a named capture.**

## 0. Tree / overlay state at planning time

- `node tools/overlay.mjs status` → `[overlay] applied=false`, `orphans=0` (confirmed again in the build console tail).
- **M1 is already committed: `9861e1c` `[mod-app-chat-created-copy]`** (b48A). `HEAD` == `origin/main` == `9861e1c`.
- Still uncommitted: **M2** (plugin, 7 paths incl. 2 new `dist` files), **M3** (app, 6 paths, one of them comments-only),
  **M4** (docs only). Nothing is installed on any device; no DSH restart happened in this batch.
- Registered git worktree left over from b45: `.tmp/b45/iso` (detached HEAD `182e200`, `git worktree list`). Removal with
  `git worktree remove .tmp/b45/iso` **writes `.git/worktrees`**, so it is recorded here as **Lead's hygiene item**, not done.

## 1. Ordered modules (one commit each)

### M1 — `[mod-app-chat-created-copy]` (b48A) — **committed `9861e1c`**

Record of what was staged (no action left): `model/chatDeclaration.ts`, `model/declarationJournal.ts`,
`pages/ChatDetail.ets` (b48A hunks), `pages/panes/CloudChatPane.ets` + 4 test literal pins (`chatCreateCopy` CCP-03,
`chatDeclaration` DCL-32, `chatDeclarationUi` CDU-06/07, `chatList` CL-10). Test re-pinning was **equivalent**,
strengthened 0 / weakened 0 / deleted 0.

### M2 — `[mod-plugin-chat-tool-isolation]` (b48B) — to commit now

Files to stage:

- `packages/dsh-dots/src/chatPreset/guard.ts` (new)
- `packages/dsh-dots/src/chatPreset/index.ts`
- `packages/dsh-dots/dist/chatPreset/guard.js` (new; **`dist` is a committed artifact**)
- `packages/dsh-dots/dist/chatPreset/index.js`
- `packages/dsh-dots/package.json` (subpath export `./chat-preset-guard`)
- `packages/dsh-dots/cordis.patch.yml` (`chat-tool-guard` row inside `preset-chat`, before the compaction group)
- `packages/dsh-dots/test/chat-preset-wiring.test.mjs` (new, 13 tests / 47 `assert.`)

Gates covering it: `node scripts/build.mjs` **EXIT=0** + `dist/**` **82/82** hashes identical before↔after
(`.tmp/b48b/build.out`, `dist-hashes-{before,after}.out`, `HASH_SETS_IDENTICAL=yes`); from
`C:\Users\GWL\.dsh\profiles\desktop` (junction → this repo) `await import('dsh-dots/chat-preset-guard')` exports
`CHAT_TOOL_GUARD_MODULE,CHAT_TOOL_GUARD_ROW_ID,apply,guardChatAgent,installChatToolGuard` (`subpath-import.out`,
`junction-target.out`); new file alone **13/13** (`test-new-file.out`, re-run by this lane); full plugin suite run 3
**1,252 / 1,250 pass / 0 fail / 2 skip, exit 0** (`suite-spec-3.out`); red proof `.tmp/b48/red-on-head.out` (16,802 B) =
13 tests / 1 pass / **12 fail** on HEAD blobs. Runs 1–2 were load-flaky and are registered in `docs/FLAKES.md`, not here.

Revert path: delete `src/chatPreset/guard.ts`, `dist/chatPreset/guard.js`, `test/chat-preset-wiring.test.mjs`; undo the
re-export + header in `src/chatPreset/index.ts`, the `./chat-preset-guard` export in `package.json`, the `chat-tool-guard`
row in `cordis.patch.yml`; then re-run `node scripts/build.mjs`. After commit: `git revert <hash>` (independent leaf;
`dist/` is a committed artifact, so reverting `src` alone leaves a dangling export).

`unverified`: the guard is **not live** — the row only mounts on the **next DSH start**, and no restart was performed;
nothing is installed anywhere; real `agent/created` payload shape, real `tools.restrict` scoping and real preset `broken`
reporting are modelled in tests only. Fail-closed blast radius (a bad row makes chat-session creation fail) is **not an
open question**: 2026-12-06 用户决定：**保持 fail-closed**——宁可这次会话建不起来，也不建一个没有隔离的会话；这是已批准的产品行为，
不是缺陷、不是待决问题。The guard is still **not live** in the running process; it takes effect only at the **next DSH start**.

### M3 — `[mod-app-remote-converse-parity]` (b48C) — to commit now

Files to stage:

- `apps/arkui-schedule/entry/src/main/ets/model/remoteCapability.ts` (new)
- `apps/arkui-schedule/entry/src/main/ets/model/chatConversation.ts` (`remoteEntryVisible()` deleted)
- `apps/arkui-schedule/entry/src/main/ets/pages/ChatDetail.ets` (bottom slot keyed on `converse.visible`)
- `apps/arkui-schedule/entry/src/main/ets/services/chatStore.ets` (**comments only**, `:102` / `:261`)
- `apps/arkui-schedule/tools/test/remoteCapability.test.mjs` (new, 9 tests / 33 `assert.`)
- `apps/arkui-schedule/tools/test/chatDemoAlign.test.mjs` (74 → 91 `assert.`, +17)

Gates covering it: **Rule 9 merged build** `apps/arkui-schedule/.build-logs/build-20261206-103600.log`, 104,396 B,
mtime `2026-12-06 10:38:18.207` > newest authored source `chatStore.ets` `10:32:39.460`:
`Finished :entry:default@CompileArkTS... after 1 min 22 s 606 ms` (EXECUTED), `UP-TO-DATE.*CompileArkTS` **0**,
`\bERROR\b` **0**, `BUILD SUCCESSFUL in 2 min 6 s 312 ms`, `42 tasks in total: 23 executed, 19 up-to-date`; console tail
`.tmp/b48-rule9-r2/console-with-exit.out` (3,789 B) with `[overlay] applied=false`, `Exit code: 0`, `✓ 产物验收通过`;
HAP **6,222,437 B** @10:38:05.094 whose `ets/modules.abc` has `remoteEntryVisible` **=0**,
`已在本机创建；内容会随后台同步到达` **=1**, `本页只读：这条会话的消息由电脑上的 DSH 写入` **=1**.
Assertion ledger (`.tmp/b48c2/ledger.*`): tracked `assert.` HEAD **15,987** → worktree **16,004** (+17, all in
`chatDemoAlign`), **16,037** including the untracked new file (+50 = +33 +17); tracked `test(` 3,556 → 3,565 (+9);
deleted tests **0**; retarget **strengthened** (whole-test assertion counts: CDA-03 3→10, CDA-05 16→19 (+3),
CDA-06 7→14 (+7); +7/+3/+7 = +17 = 74→91), only 2 message-only rewrites
equivalent, weakened **0**. Red proof: mirrored HEAD tree + byte-identical test copy (sha256 `6a9bfb42…`) → 11 tests /
8 pass / **3 fail** (CDA-03 / CDA-05 / CDA-06). Green: 9/9 `remoteCapability`, 11/11 `chatDemoAlign`, `tsc` EXIT=0.

Revert path: delete `model/remoteCapability.ts` and `tools/test/remoteCapability.test.mjs`; restore
`remoteEntryVisible()` into `model/chatConversation.ts`; put back the kind-branching bottom slot in `pages/ChatDetail.ets`;
restore the two `chatStore.ets` comments; restore CDA-03/05/06. After commit: `git revert <hash>` (independent leaf; the
`.ets` revert needs a fresh compile). **Never** delete `remoteCapability.ts` without restoring `remoteEntryVisible()` —
`ChatDetail.ets` would reference a missing symbol.

`unverified`: **no device evidence anywhere** — not installed, not observed (bottom slot in both kinds, the no-target
sentence); `dotsTool` has no consumer until b51, so the per-instance grant is proven at model level only; `grantsForTarget: []`
and `hasTargetInstance` approximated from the address mean real grant lookups were never exercised on a tablet.

### M4 — `[mod-doc-registration-b48]`

- `docs/MODULES.md` (§1 rows, §2 shared-file touches, §7.31 b48C, §7.32 b48A, §7.33 b48B)
- `docs/VERIFICATION.md` (§15.33 b48A, §15.34 b48B, §15.35 b48C)
- `docs/CHAT-APP.md`, `docs/CHAT-DEMO-INTEGRATION.md`, `docs/CHAT-SYNC.md`, `docs/CHAT-SEND-PATH.md`, `docs/ROADMAP.md`
- `docs/FLAKES.md` (**three** new entries: (1) the `exportJson` determinism family; (2) the plugin
  `E_ASKPASS_NODE_MISSING` / git-auth-under-load family; (3) the **skip-count drift** row — the extra
  `remote-listener.test.mjs:800` proxy-takeover skip, registered with the rule "a skip delta must not be read as
  'a guard was deleted'")
- `docs/REVIEW-b46.md`, `docs/REVIEW-b47.md`, `docs/REVIEW-b47-merged.md`, `docs/REVIEW-b47-merged-r2.md` (b48C sentence sweeps only)
- `docs/REVIEW-b48.md` — written by the **independent reviewer**; **now on disk** (34,752 B / 450 lines, verdict
  `freeze-with-fixes — P0 0 / P1 0 / P2 2 / P3 4`) — stage it as-is, this lane does not edit it
- `docs/COMMIT-PLAN-2026-12-06.md` (this file)
- `docs/COMMIT-PLAN-2026-12-05.md` (b48C supersession notes already edited)

Gates: pure documentation — no build, no suite. The only gate that can move is `validate-app` **8/8** (author claim,
not re-run by this lane); documentation-only edits must not move it.

Revert path: `git revert <hash>` (pure docs; independent leaf). `C:\Users\GWL\Desktop\itwillclaude\项目理解.md` lives
**outside** this repo and is not staged.

`unverified`: every device-behaviour sentence carried into these docs is qualified in place with `unverified`.

## 2. Gates on the merged tree

| Gate | Result | Evidence |
| --- | --- | --- |
| Rule 9 (ArkTS), merged A/B/C | `build-20261206-103600.log`, 104,396 B, mtime **10:38:18.207** > newest source **10:32:39.460**; `CompileArkTS` **EXECUTED** after 1 min 22 s 606 ms, `UP-TO-DATE … CompileArkTS` **0**, `\bERROR\b` **0**, `BUILD SUCCESSFUL in 2 min 6 s 312 ms`, 23 executed / 19 up-to-date; HAP **6,222,437 B** @10:38:05.094 | `.build-logs/build-20261206-103600.log`; `.tmp/b48-rule9-r2/console-with-exit.out` (3,789 B, `[overlay] applied=false`, `Exit code: 0`, `✓ 产物验收通过`) |
| HAP content | `ets/modules.abc`: `已在本机创建；内容会随后台同步到达` **1**, `已创建；内容会随后台同步到达` **0**, `remoteEntryVisible` **0**, `本页只读：这条会话的消息由电脑上的 DSH 写入` **1** | `.tmp/b48-rule9-r2/hap/ets/modules.abc` (3,576,232 B) |
| App suite | author claim **3,703 / 3,703 / 0 / 0** (518 suites) — **not re-run by this lane → `unverified`** | `docs/MODULES.md` §7.31 |
| `validate-app` | **8/8** (author claim, not re-run here) | `.tmp/b48-docs/16-validate-app.out` |
| `tsc -p apps/arkui-schedule/tools/tsconfig.json` | **EXIT=0** (`TSC_EXIT=0`) | `.tmp/b48c2/tsc-build.out` |
| Plugin build (Rule 9 plugin clause) | `node scripts/build.mjs` **EXIT=0**; `dist/**` **82/82** hashes identical before↔after; vs HEAD only `dist/chatPreset/index.js` (M) + `dist/chatPreset/guard.js` (??) | `.tmp/b48b/build.out`, `dist-hashes-{before,after}.out`, `dist-status-*.out` |
| Plugin suite | run 3 **1,252 / 1,250 / 0 / 2, exit 0**; runs 1–2 load-flaky (6 then 1 fail) → `docs/FLAKES.md` | `.tmp/b48b/suite-spec-3.out`, `suite-spec.out`, `suite-tap.out` |
| Wiring test | **13/13 pass / 0 fail / 0 skip**, exit 0 (re-run by this lane) | `.tmp/b48b/test-new-file.out` |
| Red proofs | plugin: 13 tests / 1 pass / **12 fail** on HEAD blobs; app: 11 tests / 8 pass / **3 fail** (CDA-03/05/06) | `.tmp/b48/red-on-head.out`; `.tmp/b48c2/red-newtest-vs-head.out` |
| Overlay | `applied=false` / `orphans=0` before and after the build; pre/post `git status` sha256 identical | `.tmp/b48-rule9-r2/{pre,post}-git-status.out` |
| Device | **executed 2026-12-06 11:2x** (this row was "unverified everywhere" before that pass): installed the **committed b48 artifact**, `updateTime` 1796463808351 → 1796527352049, no session/declaration created, no DSH restart | `.tmp/device-b48/REPORT.md`; `docs/VERIFICATION.md` §15.36 |

## 3. Review status

- `docs/REVIEW-b48.md` — **independent, read-only**, written by the batch reviewer `designer/review-b48`
  (route `review-b48 → dsh-opencode-go/deepseek-v4.1-flash/high`). **It now exists on disk: 34,752 B, 450 lines.**
  Verdict **`freeze-with-fixes — P0 0 / P1 0 / P2 2 / P3 4`**, `weakened 0 / deleted 0` confirmed. The reviewer **re-ran
  the gates itself** and measured numbers **identical** to this plan's: app suite **3,703 / 3,703 / 0 / 0** (518 suites);
  plugin suite **1,252 / 1,250 / 0 / 2**; `validate-app` **8/8** (70 / 681 / 939 / 12 / 2); app `tsc` **exit 0**.
  M4 must stage it (it is the reviewer's record, not this lane's file); its findings and what this pass did about them
  are recorded in §5.
- The five `Rule 9：…本节尚未填入日志名…` placeholders (MODULES §7.32/§7.33, VERIFICATION §15.33/§15.34/§15.35) are
  **filled** with the merged-build facts above; §7.33's ArkTS placeholder was **deleted** because the ArkTS clause does
  not apply (no `.ets`) — its Rule 9 equivalent is the plugin-package parity row in §2.
- `docs/REVIEW-b46.md` / `REVIEW-b47.md` / `REVIEW-b47-merged.md` / `REVIEW-b47-merged-r2.md` are historical records;
  only the sentences falsified by b48B/b48C were swept, and no verdict was rewritten.
- **Two questions are no longer open (2026-12-06, both final):** fail-closed stays as approved product behaviour (M2's
  `unverified` paragraph; §5), and the device pass was **authorised on 2026-12-06 and has since been executed** (§4).

## 4. Hygiene / "leave nothing behind"

- No device install, no `hdc`, no test session or declaration file was created by any lane: `git status` shows no
  `chats/**` / `chat-declarations/**`.
- `.tmp/b48*`, `.tmp/b48b/`, `.tmp/b48c2/` are git-ignored evidence; keep them.
- **Owed (Lead, writes `.git`):** `git worktree remove .tmp/b45/iso`.

**Device pass — authorised 2026-12-06, EXECUTED the same morning (11:2x).** The user approved installing the HAP and running
device verification **on the committed artifact**, under non-negotiable conditions: the clean Rule 9 build
`build-20261206-103600.log`, and a rebuild first if any source moved after it; sign with `-AllowLegacyV1Key` (v1 debug
key — reproduce-only, not distributable); prove `updateTime` before/after and the strings inside `modules.abc`; create
**no** test session or declaration and prove the `chats/**` and `chat-declarations/**` counts are identical before and
after; anything not personally observed stays `unverified`.

**Result (evidence `.tmp/device-b48/REPORT.md` + its captures; full record `docs/VERIFICATION.md` §15.36):**
- Device `192.168.1.6:33023`, `MLR-AL00` / HUAWEI MatePad Mini 悦读版 / API **26**; repo `main` @ `7f09baa` == `origin/main`
  before and after.
- **No rebuild needed**: unsigned HAP **6,222,437 B**, mtime **10:38:05.094**, newer than every product input
  (`chatStore.ets` **10:32:39.460**); `build-harmony.ps1` was not run.
- Signed with **`-AllowLegacyV1Key`** — the **v1 debug key is leaked**, so this package is **reproduce-only, not
  distributable** (v2 material is genuinely incomplete: `.p12` only, no `.cer` / `.p7b`); `sign-app success` +
  `verify-app success`.
- Installed: `install bundle successfully.`; `updateTime` **1796463808351 → 1796527352049** (`versionCode` 1000014
  unchanged, so (a) alone is not install evidence); device-side HAP bytes still unprovable (`ls`/`recv` → permission denied).
- Installed `ets/modules.abc` **3,576,232 B / sha256 `f3529c8f…`** = the reviewed artifact; strings
  `已在本机创建；内容会随后台同步到达` **1**, old sentence **0**, `remoteEntryVisible` **0**, read-only note **1**.
- **On screen**: create sheet's selected face (white pill + brand text) vs `取消`'s face (`secondary`) confirmed —
  sheet opened and **cancelled, never confirmed**; dots pane **not** empty (one declared session 「测试」 + the permission
  line 「…未授权 / 未知…」); cloud pane empty state; detail page showed `已在本机创建；内容会随后台同步到达`.
- Hygiene: no session and no declaration created; `chats/**` desktop 0→0 / tablet 0→0; `chat-declarations/**` desktop
  0→0 / tablet **1→1** (same `tab-5c0b1f28a6de5fcc.json`); that lane wrote no git.
- **Still `unverified`**: the detail page's bottom slot in either variant (the only conversation had **0 messages**),
  message-row rendering, the success toast, whether the tablet has a normalised remote target, device-side HAP bytes.

**The current tree is NOT installed.** What is on the tablet is the **b48 artifact** (`modules.abc` 3,576,232 B);
today's tree (b49/b50/b51) produces `modules.abc` **3,588,556 B / sha256 `afab97c6…`** — no device run covers it.

## 5. Review outcome and what is registered

`docs/REVIEW-b48.md` (34,752 B / 450 lines): **`freeze-with-fixes — P0 0 / P1 0 / P2 2 / P3 4`**, `weakened 0 /
deleted 0` confirmed. The reviewer re-ran the gates itself and measured identical numbers (app **3,703 / 3,703 / 0 / 0**,
518 suites; plugin **1,252 / 1,250 / 0 / 2**; `validate-app` **8/8** 70 / 681 / 939 / 12 / 2; app `tsc` exit 0).

**Fixed in this pass (before M2/M3 commit):**

- **P2-2 — fixed (comment-only).** `packages/dsh-dots/cordis.patch.yml`: the row-position rationale no longer claims the
  `preset-dots-row.test.mjs` (d) slice requires the row to precede the compaction group. It now says the position is a
  readability/consistency choice; that `compactionGroupOf()` slices from `- id: compaction` to the last character of the
  `name: '@deepseek-ai/dsh-command-compact'` line, so appending **after** the group is equally safe (only inserting
  **inside** it changes the slice); and that the position is independently pinned by
  `chat-preset-wiring.test.mjs:354-359`. Every true part of the comment (fail-closed semantics, the `scopeTarget` /
  `scope` dispatch citations, the subpath-export explanation) is byte-identical. Proof: strip comment/blank lines from the
  pre-edit copy and the worktree → **2,550 B / sha256 `733abf92…` on both sides, IDENTICAL=true**
  (`.tmp/b48-fixes/comment-only.out`); the only non-comment difference vs `HEAD` is the two b48B row lines.
- **P3-1 — corrected** in `docs/MODULES.md` §7.31 and `docs/VERIFICATION.md` §15.35 (unit stated explicitly = whole-test
  assertion counts: CDA-03 3→10, CDA-05 16→19 (+3), CDA-06 7→14 (+7), all strengthened; +17 = 74→91; the two
  message-only equivalents and weakened 0 / deleted 0 kept), and the same numbers in §M3 above.
- **P3-4 — corrected** in §M4: `docs/FLAKES.md` gained **three** entries, not two (the third is the environment-dependent
  skip row).

**Registered, NOT fixed by this batch** (neither blocks M2/M3):

- **P2-1 (registered for b51).** `apps/arkui-schedule/entry/src/main/ets/pages/ChatDetail.ets:621` passes
  `hasTargetInstance: this.remoteUrl.length > 0`, while `model/remoteCapability.ts:34` defines that field as
  「这个远程目标是否对应实例表里的一个真实实例（平板侧的实例注册表今天还解析不到）」— a fact the tablet cannot resolve today — and
  `apps/arkui-schedule/tools/test/chatDemoAlign.test.mjs:258-262` **pins** the approximation
  (`hasTargetInstance: this\.remoteUrl\.length > 0,`, message 「目标实例是否存在只能由地址近似」). Inert today (the page does
  not consume `dotsTool`, pinned at `chatDemoAlign.test.mjs:264-265`), but it becomes a false "remote control available"
  signal the moment the next module (**b51 `mod-dots-remote-control-tool`**) consumes `dotsTool`. Therefore **b51 must
  replace the approximation with real instance resolution (or pass an explicit unknown) and retarget that pin before
  consuming `dotsTool`.**
- **P3-2 (registered).** `model/remoteCapability.ts:82-90` collapses "no target instance" and "no grant" into
  `not-granted`; b51 will need to distinguish them.
- **P3-3 (registered, not a defect).** `pages/ChatDetail.ets:713` gates the (kind-independent) entry on `kindResolved`;
  documented behaviour, left as is.

So the batch commits with **P0 0 / P1 0 / P2 1 open (P2-1, registered for b51) / P3 2 open (registered)**; the open set
after this pass is exactly **P2-1, P3-2, P3-3**.

**Decision on record — fail-closed stays (approved product behaviour, 2026-12-06).** 2026-12-06 用户决定：**保持 fail-closed**
——宁可这次会话建不起来，也不建一个没有隔离的会话；这是已批准的产品行为，不是缺陷、不是待决问题。The guard is still
**not live** in the running process; it takes effect only at the **next DSH start**, which the user performs.
