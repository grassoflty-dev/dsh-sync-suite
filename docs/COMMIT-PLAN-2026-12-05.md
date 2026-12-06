# COMMIT PLAN — 2026-12-05 (b45 + b46 + b47), HEAD `182e200`

> Author: single Designer. **Correction:** an earlier version of this header said "runtime-block mode — no executor
> dispatch is possible". That was **wrong and is withdrawn**: `subagent`, `subagent_fork` and `workflow` are present in
> the tool inventory. The three lanes' work was executed by the Designer was because the lanes did not dispatch, not
> because dispatch was blocked. An independent reviewer of the merged tree has been dispatched
> (`docs/REVIEW-b47-merged.md`). No commit, push, tag or `.git` write was made.
> Gates were run on the merged tree at ~19:45 local; evidence under `.tmp/b47/`.

## 0. Overlay / tree state at planning time

- `node tools/overlay.mjs status` → `[overlay] applied=false`, `orphans=0` (verified 19:45:54).
- **State at 20:2x: M1 (`4e471b0`) and M2 (`653dce5`) are already committed by the Lead.** What remains uncommitted is M3 (6 modified sources/docs) + M4 (registration docs incl. `docs/REVIEW-b47-merged.md` and `-r2.md`). No plugin files under `packages/**` are modified (plugin suite is **not** a gate).
- Registered git worktree left over from b45: `.tmp/b45/iso` (`git worktree list`); remove with
  `git worktree remove .tmp/b45/iso` **before** committing (not done here: it writes `.git/worktrees`).

## 1. Ordered modules (one commit each)

**Status (updated 20:2x):** **M1 = `4e471b0`, M2 = `653dce5` — already committed by the Lead.** What remains is
M3 (working tree, fixed after the merged review) and M4 (docs, including `REVIEW-b47-merged.md`). The M1/M2 lists
below are kept as the record of what was staged.

### M1 — `mod-app-chat-kind-highlight` (b45) — **committed `4e471b0`**

Files to stage:

- `apps/arkui-schedule/entry/src/main/ets/components/ChatCreateSheet.ets`

Only this file. Its test (`chatDeclarationUi.test.mjs`) is **not** staged here: the live file also carries b46's
one-line `DECLARED_SENTENCE` change, so staging it whole against HEAD's model would land CDU-06 red. The test
additions for this module therefore ride in M2 (disclosed). Hunk split, if insisted: the live test file's b45
hunks are new-file lines **33–34, 45, 68–115, 140–144, 152–210**; b46's is line **48** (blob `78cb070b…`, 28,798 B).

### M2 — `mod-app-chat-create-copy` (b46) — **committed `653dce5`**

Files to stage:

- `apps/arkui-schedule/entry/src/main/ets/model/chatDeclaration.ts`
- `apps/arkui-schedule/entry/src/main/ets/model/declarationJournal.ts`
- `apps/arkui-schedule/entry/src/main/ets/pages/Chats.ets`
- `apps/arkui-schedule/entry/src/main/ets/pages/panes/CloudChatPane.ets`
- `apps/arkui-schedule/entry/src/main/ets/pages/panes/DotsPane.ets`
- `apps/arkui-schedule/tools/test/chatDeclaration.test.mjs`
- `apps/arkui-schedule/tools/test/chatList.test.mjs`
- `apps/arkui-schedule/tools/test/cloudCopyParity.test.mjs`
- `apps/arkui-schedule/tools/test/emptyStateDoctrine.test.mjs`
- `apps/arkui-schedule/tools/test/homeEntries.test.mjs`
- `apps/arkui-schedule/tools/test/chatCreateCopy.test.mjs` (new)
- `apps/arkui-schedule/tools/test/chatDeclarationUi.test.mjs` (whole file; **contains b45's additive hunks** — see M1)
- `docs/CHAT-APP.md`
- `docs/CHAT-DECLARATION.md`
- `docs/FAILURE-MODES.md`

### M3 — `mod-app-chat-demo-align` (b47) — **to commit now**

Files to stage:

- `apps/arkui-schedule/entry/src/main/ets/model/chatConversation.ts` (new)
- `apps/arkui-schedule/entry/src/main/ets/model/chatList.ts` (only b47's `declaredPresetOf`; b46 did not touch this source)
- `apps/arkui-schedule/entry/src/main/ets/pages/ChatDetail.ets` (**whole file**; also contains b46's **3 comment-only hunks** at
  `@@ -26,2 +35,2 @@`, `@@ -68 +84,2 @@`, `@@ -411 +523,2 @@`; splitting comments between two adjacent commits buys nothing)
- `apps/arkui-schedule/entry/src/main/ets/services/chatStore.ets` (only b47: `loadChat` → `preset`, `declarationPresetOf`)
- `apps/arkui-schedule/tools/test/chatDemoAlign.test.mjs` (new)
- `docs/CHAT-DEMO-INTEGRATION.md` (§9 appended)
- `docs/CHAT-SEND-PATH.md` (new)

### M4 — `mod-doc-registration-b45-b47`

- `docs/MODULES.md` (§7.28 b46, §7.29 b47)
- `docs/VERIFICATION.md` (§15.30 b45, §15.31 b46, §15.32 b47)
- `docs/REVIEW-b45.md` (new, independent)
- `docs/REVIEW-b46.md` (new, independent)
- `docs/REVIEW-b47.md` (new, **self-review**, labelled as such in the file)
- `docs/COMMIT-PLAN-2026-12-05.md` (this file)

`C:\Users\GWL\Desktop\itwillclaude\项目理解.md` lives **outside** this repo and is not staged.

## 2. Gates on the merged tree (run 19:40–19:46, all by the Designer)

| Gate | Result | Evidence |
| --- | --- | --- |
| App suite (`node --test "apps/arkui-schedule/tools/test/*.test.mjs"`) | **3,694 / 3,694 pass / 0 fail / 0 skip**, exit 0 | `.tmp/b47/app-suite-final.out` |
| `validate-app` | **8/8** (JSON5/JSON 70, relative imports 679, main static imports 936, pages 12, rawfile/git 2) | console, exit 0 |
| `tsc -p apps/arkui-schedule/tools/tsconfig.json` | exit 0 | console |
| Rule 9 (ArkTS) — M3 final | `build-20261205-201351.log`, 104,400 B, mtime **20:17:58.820** > newest source **20:11:13.098**: `Finished :entry:default@CompileArkTS... after 3 min 18 s 447 ms` ×1, `UP-TO-DATE … CompileArkTS` **0**, `\bERROR\b` **0**, `BUILD SUCCESSFUL in 3 min 58 s 821 ms`; HAP **6,218,497 B** @20:17:47; wrapper `✓ 产物验收通过` | `.build-logs/build-20261205-201351.log`, `.tmp/b47/build-console.out` |
| HAP content | `modules.abc` contains `本页只读：这条会话的消息由电脑上的 DSH 写入` ×1, `已创建；内容会随后台同步到达` ×1, `dots 对话` ×5, `新建云端对话` ×1 (re-checked on the 20:17 HAP) | `.tmp/b47/hap/ets/modules.abc` |
| Plugin | **not a gate**: 0 files under `packages/**` modified; last known plugin suite 1,239 / 1,237 / 0 / 2 (b43) | `git status --short packages/` |
| Device | **unverified**: no install this batch; no session/declaration created (see §4) | — |

Rule 9 caveat (disclosed by b45 and re-verified): the wrapper process hung on `devecocli` after `BUILD SUCCESSFUL`, so
there is **no wrapper exit code**; the log itself is complete. The 19:34 incremental build (`build-20261205-193405.log`,
`BUILD SUCCESSFUL in 20 s`) has `CompileArkTS` **UP-TO-DATE** and is therefore **not** Rule 9.

## 3. Review status

- b45: `docs/REVIEW-b45.md` — **independent** (`planner-b45/review-b45`, read-only, wrote only that file):
  `freeze-with-fixes — P0 0 / P1 0 / P2 1 / P3 4`; P2-1 is "freeze by blob".
- b46: `docs/REVIEW-b46.md` — **independent**: `freeze-with-fixes — P0 0 / P1 4 / P2 1 / P3 5`; P1-1 (no build log) is
  closed by the shared Rule 9 log, P1-2 (missing §7.28 / §15.31) closed by M4, P1-3a/3b fixed before freeze; P2
  (`已创建` tense) is a product-copy decision left open (`已在本机创建` registered as the alternative).
- **merged tree (b45+b46+b47): `docs/REVIEW-b47-merged.md` — independent** (`planner-b47/review-b47-merged`, read-only,
  wrote only that file; route `dsh-opencode-go` / `deepseek-v4.1-flash` / high): **`freeze-with-fixes — P0 0 / P1 0 /
  P2 4 / P3 11`**. It re-ran the gates itself (3,694/3,694/0/0; 8/8; tsc 0) and confirmed weakened 0 / deleted 0,
  the then-current dots-only gate (**[b48C] superseded by the user's correction**: `converse` is keyed on a remote
  target for both kinds, `dotsTool` on the per-instance grant; `remoteEntryVisible` deleted), fail-closed, tab-only,
  no extra disk read. Fixes applied in M3 after that verdict: P2-2 (bottom slot only
  when there is a readable message), P3-5/P3-6/P3-10 (comments, joined `try`, kind reset on retry). Open by decision:
  P2-1 (`已创建` tense — b46 module), P3-7/8/9/11 (comments/docs, corrected where numeric). `docs/REVIEW-b47.md`
  remains the author's self-review and is labelled as such.

**Note on the earlier withdrawn claim:** an earlier revision of §3 said b47 could not be independently reviewed
because "no subagent tool existed". That was false; `subagent`/`workflow` are present and the reviewer above was
dispatched with the mandated triple. The runtime-block exception is **not** invoked for this batch.

## 4. Hygiene / "leave nothing behind"

- No test session, no declaration file and no `chats/**` row was created by any of the three lanes on this machine:
  `git status` shows no `chats/**` / `chat-declarations/**`, and no `hdc install` was run.
- `.tmp/b45/**`, `.tmp/b46/**`, `.tmp/b47/**` are git-ignored evidence; keep.
- Owed: `git worktree remove .tmp/b45/iso`.
