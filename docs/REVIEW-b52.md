# REVIEW-b52 — independent, read-only review of b52 (`mod-app-chat-composer` + `mod-plugin-prompt-boundary-truth`)

**Reviewer:** `designer-3/review-b52` (subagent of `designer-3`; root of the tree is `lead`).
**Route:** `review-b52 → dsh-opencode-go/deepseek-v4.1-flash/high`.
**Tree:** `C:\Users\GWL\Desktop\itwillclaude\dsh-sync-suite`, branch `main`, HEAD `48fc1b58ba8b794114a8bc970c091cc287ce2d32`
(= `origin/main`, verified with `git rev-parse origin/main`), **uncommitted working tree**: 22 paths at the time of
review (`git status --porcelain`, `.tmp/review-b52/pre-review-git-status.out`, 2,328 B): the 16 build-time paths named in
the brief, the 6 `docs/**` paths the concurrent docs lane is writing, and nothing else. `docs/**` is **out of scope**
(§1).

**Read-only declaration.** I wrote none of the code under review. In this session I created **only**
`docs/REVIEW-b52.md` and files under `.tmp/review-b52/**`. I modified no source, test, `dist/`, `locale/`, `docs/**`
(other than this review) or `.git/**` file; I did not commit/push/tag, did not run `scripts/build.mjs`, did not run
`build-harmony.ps1`, did not run `hdc`, installed nothing, did not restart DSH, and spawned no agents (delegation depth
is exhausted). The only compiler invocations were the three `tsc` runs in §2 (app project, plugin `--noEmit`, plugin
`--outDir .tmp/review-b52/emit`), and I deleted the emit scratch directory after the comparison.

---

## 1 Scope and method

Reviewed against HEAD `48fc1b5`:

* **`mod-app-chat-composer`** — new `model/promptJournal.ts` (412 lines), `model/chatComposer.ts` (148),
  `services/promptJournalStore.ets` (452), `services/chatPromptStore.ets` (499), `components/ChatComposer.ets` (183);
  modified `model/chatConversation.ts`, `pages/ChatDetail.ets`, `services/syncProtocolStore.ets`; new tests
  `tools/test/{promptJournal,chatComposer,chatPromptStore}.test.mjs`; retargeted `tools/test/chatDemoAlign.test.mjs`.
* **`mod-plugin-prompt-boundary-truth`** — comment-only edits in `packages/dsh-dots/src/chats/promptDelivery.ts` and
  `promptPendingGuard.ts` plus their rebuilt `dist/` twins.

Mandatory context read first, in order: `项目理解.md` §4.0i (1157–1255) and §4.0j (1256–1355), §6/§7; the previous
wave's `docs/REVIEW-b49-b51.md` (r1/r2/r3); `git show HEAD:docs/CHAT-SEND-PATH.md` (the committed design — **not** the
worktree copy the docs lane is editing); `docs/MODULES.md` §0 rules 9/10/11 and §7.34/§7.35/§7.36; and
`docs/COMMIT-PLAN-2026-12-06.md` §4/§5. The two decisions recorded on 2026-12-06 (fail-closed approved; device pass
authorised) and the four b48 product corrections were treated as settled and were not re-opened.

Method: I read every new/changed source and test in full, plus `git diff -U8` for the tracked files; re-derived every
number from the tree myself (`git show HEAD:<path>` for tracked files, disk reads for untracked, the same regexes on
both sides); re-ran all four gates sequentially into `.tmp/review-b52/` with an appended `EXIT=` line; verified the Rule 9
log, the HAP, its extracted `modules.abc`, the string counts and the console capture against each other and against the
sources' mtimes; proved the plugin change comment-only by strip-and-hash; and re-ran the fresh-emit `dist` parity. No
0-byte capture is used as evidence. Where something could not be verified it is labelled `unverified` in the same
sentence (§7).

**Out of scope: `docs/**`.** I did not judge the docs lane's prose. I re-derived the numbers it states for b52 and they
match (§5); the doc claims I found false or stale are listed as a docs delta (§8), not counted as findings.

---

## 2 Gates I re-ran myself (all captured, non-zero bytes, `EXIT=` appended)

Run **sequentially**; the app suite and the plugin suite were never concurrent.

**G1 App `tsc`** — `.tmp/review-b52/gates-tsc-app.out`, **68 B**:

```
TSC_APP_EXIT=0
elapsed_ms=2063
```

**G2 App suite** (`node --test "apps/arkui-schedule/tools/test/*.test.mjs"`) — `.tmp/review-b52/gates-app.out`,
**541,882 B**:

```
ℹ tests 3808
ℹ suites 543
ℹ pass 3808
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ duration_ms 71257.6041
APP_SUITE_EXIT=0
```

Exactly the expected `3,808 / 543 / 0 / 0`. The new cases really ran in it (`CDA-07`, `CPS-14`, `CPS-19`, `CPS-20`,
`CC-01`, `CC-40`, `PJ-50` each appear once in the capture as executed tests).

**G3 `validate-app`** — `.tmp/review-b52/gates-validate.out`, **402 B**:

```
✅ 全部通过：8/8 条规则（JSON5/JSON 70 个、相对 import 712 条、main 静态 import 982 条、页面 12 个、rawfile/git 2 个文件）
VALIDATE_EXIT=0
```

Exactly `8/8 (70/712/982/12/2)`.

**G4 Plugin `tsc --noEmit`** — `.tmp/review-b52/gates-tsc-plugin.out`, **40 B**: `TSC_PLUGIN_EXIT=0`.

**G5 Plugin suite** (cwd `packages/dsh-dots`) — `.tmp/review-b52/gates-plugin.out`, **175,364 B**:

```
ℹ tests 1306
ℹ suites 0
ℹ pass 1304
ℹ fail 0
ℹ cancelled 0
ℹ skipped 2
ℹ duration_ms 149382.5496
PLUGIN_SUITE_EXIT=0
```

Exactly `1,306 / 1,304 / 0 / 2` (the two skips are the runtime `t.skip` sites the previous review already registered).

**G6 Fresh-emit `dist` parity** (plugin clause of MODULES §0 rule 9; `scripts/build.mjs` **not** run).
`tsc -p packages/dsh-dots/tsconfig.json --outDir .tmp/review-b52/emit` → `gates-dist-emit.out`, **36 B**:
`TSC_EMIT_EXIT=0`. Every emitted file SHA-256-compared with the worktree `dist/` (`gates-dist-parity.out`, **10,078 B**):

```
EMIT_FILES=84
DIFF_OR_MISSING=0
chats/promptDelivery.js emit=36039B dist=36039B sha_match=true
chats/promptPendingGuard.js emit=8175B dist=8175B sha_match=true
chats/prompts.js emit=18003B dist=18003B sha_match=true
sync/cycle.js emit=94513B dist=94513B sha_match=true
sync/bootstrap.js emit=49443B dist=49443B sha_match=true
DIST_TOTAL_FILES=85
CLIENT_SRC_EQUALS_DIST=true
CLIENT_DIST_BYTES=101614 CLIENT_SRC_BYTES=101614
EMIT_SCRATCH_REMOVED=true
DIST_PARITY_EXIT=0
```

`dist` is **not stale**: 84/84 emitted files byte-identical, `client.js` identical to `src/client.js`, scratch directory
deleted.

**G7 Comment-only proof (my own stripper, string-aware, blank lines removed)** — `.tmp/review-b52/comment-only.out`,
**1,228 B**:

```
packages/dsh-dots/src/chats/promptDelivery.ts
  STRIPPED_BYTES_HEAD=16954 WORKTREE=16954
  STRIPPED_SHA_HEAD=5e1f988a887699bb7a5d4f4b5cb5366e4ca6b8bea963db55696b38e68f1947f8
  STRIPPED_SHA_WORKTREE=5e1f988a887699bb7a5d4f4b5cb5366e4ca6b8bea963db55696b38e68f1947f8
  IDENTICAL=true
packages/dsh-dots/src/chats/promptPendingGuard.ts
  STRIPPED_BYTES_HEAD=4386 WORKTREE=4386
  STRIPPED_SHA_HEAD=c2fa9ac33cc269d1f27d65baf6f3f70e0f50cd5e7af3c5c97e74bd82442fa278
  STRIPPED_SHA_WORKTREE=c2fa9ac33cc269d1f27d65baf6f3f70e0f50cd5e7af3c5c97e74bd82442fa278
  IDENTICAL=true
ALL_IDENTICAL=true
COMMENT_ONLY_EXIT=0
```

**G8 Assertion ledger (re-derived)** — `.tmp/review-b52/ledger.out`, **2,562 B**. Method identical on both sides:
**HEAD** = `git show HEAD:<path>` for every tracked `*.test.mjs` under each test root; **WORKTREE** = the same paths read
from disk plus the untracked files; same `/assert\./g` and `/(?:^|[^A-Za-z_.$])test\(/gm` regexes:

```
ROOT apps/arkui-schedule/tools/test
FILES_WORKTREE=179 FILES_TRACKED_AT_HEAD=176 NEW=3
HEAD assert.=16290 test(=3604
WORKTREE assert.=16715 test(=3670
DELTA assert.=425 test(=66
NEWFILE chatComposer.test.mjs HEAD=- WORKTREE=95/21
NEWFILE chatPromptStore.test.mjs HEAD=- WORKTREE=113/20
NEWFILE promptJournal.test.mjs HEAD=- WORKTREE=143/25
ROOT packages/dsh-dots/test
FILES_WORKTREE=104 FILES_TRACKED_AT_HEAD=104 NEW=0
HEAD assert.=7652 test(=1187
WORKTREE assert.=7652 test(=1187
DELTA assert.=0 test(=0
```

`+425 = 351` new-file asserts `+ 74` in `chatDemoAlign`; `+66` tests = `21 + 20 + 25` (no existing test case added or
removed). Every number matches the brief's claim exactly.

---

## 3 Findings by severity

No P0, no P1. **One P2**, five P3. Each P2/P3 below is a falsifiable fact with `file:line` evidence and either a repro
or the full reasoning chain; none is a style remark.

### P2-1 — The optimistic bubble can show text that was never written, and typing during the write is silently discarded

`apps/arkui-schedule/entry/src/main/ets/pages/ChatDetail.ets:474` sends the draft **as it is at call time**:

```ts
const outcome = await chatPromptStore.send(this.chatId, this.draft);
```

but on success it re-reads the same `@State` **after the await** and shows that newer value, then clears it
(`ChatDetail.ets:483-485`):

```ts
next.push(this.draft);
this.localTexts = next;
this.draft = '';
```

The await can last a **network round-trip**: `chatPromptStore.send()` takes the shared commit lock
(`services/chatPromptStore.ets:405-417`), and the sync cycle holds that same lock across
`addPaths → commit → pushMain` (`model/syncCycle.ts:877-886`; lock is the singleton in `services/gitRunner.ets:258`,
bound as the cycle port at `entryability/EntryAbility.ets:50`). Meanwhile the `TextArea` stays **editable** — only the
send button is gated (`components/ChatComposer.ets:121-132` has no `.enabled(!this.busy)`; the gate is on the button at
`:165-176`).

Repro (reasoning chain, ArkTS not runnable here):
1. Type `A`, tap 发送 → `send("…", "A")` starts and queues behind a cycle's push.
2. While it waits, type `B` in the still-editable `TextArea` → page `draft = "AB"`.
3. The write completes with `A`; `sendNow()` pushes `this.draft` (`"AB"`) into `localTexts` and clears the input.
4. Screen now shows a local bubble `AB` with 「本机写下，等同步带过去」 although the file on disk says `A`, and the user's
   `B` is gone with no message.

Two false facts at once: a local bubble for text that will never be delivered, and silent loss of typed input. The
window is the lock hold time (a push), not microseconds. Fix is local: capture `const text = this.draft` **before** the
await and use it for both the send and the bubble; clear only when `this.draft === text` (or disable the `TextArea`
while `busy`). P2 because the trigger is ordinary operation (send while a cycle is committing/pushing), and one of the
two effects is irreversible.

### P3-1 — `reconcile()` runs before the readiness gate and can delay the cycle start by 10 s per journal entry

`services/syncProtocolStore.ets:308-315` calls the new journal reconcile **before** the
`runner === null || filesDir === '' || !isEnabled()` early return:

```ts
await this.reconcileDeclarationJournal();
await this.reconcilePromptJournals();
if (this.runner === null || this.filesDir.length === 0 || !this.isEnabled()) { … }
```

`chatPromptStore.reconcile()` (`services/chatPromptStore.ets:437-449`) injects
`(relPath) => bridgeGitRunner.showMain(relPath)`; `promptJournalStore.reconcileOnce` awaits it **per entry**
(`services/promptJournalStore.ets:269`); `showMain` goes through `requireService()`
(`services/gitRunner.ets:115-118` → `:66-91`), which waits up to `READY_TIMEOUT_MS = 10000` (`:31`) and then throws; the
failure is caught per entry and treated as "cannot prove" (`promptJournalStore.ets:305-318`). Each entry starts a
**fresh** 10 s budget.

So with N journal entries and a bridge that is not (yet) ready — the exact cold-start case the runner's own header
describes — the first lines of every cycle block for up to **10 s × N**, including when the cycle is about to return
`E_SYNC_UNAVAILABLE` because the runner was never bound. Nothing is lost and the phase still runs, but the comment at
`services/syncProtocolStore.ets:390-391` (「两者都不需要网络…不阻断」) and the batch claim "never blocks the cycle" are false
as written. Fix direction: give `reconcile` a reader that does not touch the bridge when `!this.runner`/not ready (or
move the call after the early return and before `runWiredCycle`'s first dirty-path read, which is what the ordering
actually needs), and/or cap the total wait.

### P3-2 — A journal-append failure is invisible, and it is the one window in which a written message can be lost between the write and the prune

`services/promptJournalStore.ets:120-154` returns a typed reason (read failure / corrupt / write failure);
`services/chatPromptStore.ets:348-374` folds it into the **non-fatal** `journal` field (`:413-415`), and
`ChatDetail.ets:478-489` only reads `reason` when `ok === false`. Nothing renders `outcome.journal` (grep: the only
mention outside the store is the model constants).

Consequence: if the journal file is corrupt / unreadable / unwritable, the message exists **only** in the worktree, the
page still shows a bubble plus 「本机写下，等同步带过去」 and `pendingCountFor` does not count it (it counts journal
entries). If the push is then rejected, `resetHardOrigin` deletes the worktree file (`model/syncCycle.ts:908`) and
`reconcile()` has no entry to restore — the bubble stays, the message is gone. This is exactly the failure the journal
exists to prevent, and it is the only real answer to "can an entry be lost between the write and the prune?" (§4.4).
Trigger: corrupt `chat-prompts-pending.json`, `EACCES`, disk full. P3 because it needs a second, independent failure
(the journal must be broken) and the primary path is fail-safe; fix direction: show `outcome.journal` (the composer
already has a permanent danger line) or keep the message out of `localTexts` when its journal write failed.

### P3-3 — The plugin framing comment claims key order is enforced; both parsers accept a reordered line

`packages/dsh-dots/src/chats/prompts.ts:197` says 「键序不是写侧顺序 ⇒ `JSON.stringify` 的键序跟随解析顺序，因此不等 ⇒
拒绝」 and `:226` repeats 「键序与写侧一致」 as a rule. That is false: `JSON.parse` preserves the source order, so
`JSON.stringify(parsed) === body` also holds for a reordered body. Probe (`.tmp/review-b52/framing-probe.out`, **460 B**;
imports the committed `dist` and the `tsc` build of the tablet model, writes nothing):

```
canonical      plugin=ACCEPT  app=ACCEPT
reordered      plugin=ACCEPT  app=ACCEPT
missing-lf     plugin=REJECT  app=REJECT
extra-lf       plugin=REJECT  app=REJECT
crlf           plugin=REJECT  app=REJECT
leading-space  plugin=REJECT  app=REJECT
```

So the two ends **agree** on every framing case (the contract is sound, and stricter than a bare `JSON.parse` + `trim`),
and the only leniency is that neither end enforces the documented key **order**. Both writers always
emit `id,sessionId,text,createdAt,origin`, so this is contract slack, not a live path. P3 (comment false, file not
touched by b52; registered so the next editor does not cite it).

### P3-4 — `writeTextAtomic`'s comment describes a rollback it does not perform

`services/promptJournalStore.ets:406-414`: after `renameSync` the function returns the terminal read-back result, and its
comment says 「不一致就按失败处理（正式文件保持原样或退回原内容）」. On a mismatch the renamed (mismatched) bytes stay in
place — no unlink, no restore. The prompt-file writer in the same batch does the opposite and deletes the just-placed file
(`services/chatPromptStore.ets:255-259`), so the two atomic writers behave differently on the same detected failure.
Consequence: the bad file can be staged by the same cycle (the PC then reports `E_PROMPT_INVALID`, visible on its panel)
and is rewritten on the next cycle because the journal entry is retained. Only reachable when a torn write is detected by
the read-back, i.e. practically unreachable; comment/cleanup mismatch only. P3.

### P3-5 — The pending fact line is not refreshed while the page is open

`ChatDetail.ets:454-455` reads the count; it is called from `aboutToAppear` (`:196`) and after a successful send
(`:486`) only — there is no `onPageShow`. After a cycle prunes the journal (message is now byte-identical on
`origin/main`) the line keeps the old N until the page is reopened, so it can state "N 条还在等同步" when N entries have
already left. It errs pessimistically (never claims delivery), which is why it is P3, but it is a wrong number on screen.
Fix: re-read in `onPageShow` or on the cycle tick.

### Note (not a severity) — scope delta from the frozen design: Enter does not send

The frozen design (`git show HEAD:docs/CHAT-SEND-PATH.md` §3 and §6-item-4) specifies 「点发送/回车」 and
「回车发送、Shift+回车换行」. The shipped composer has **no** `onSubmit`/`enterKeyType` (grep over
`components/ChatComposer.ets`: none), so Enter inserts a newline and only the button sends. The docs lane records this as a
user-approved product decision (`docs/MODULES.md` §7.37) and its SDK justification is factually correct — I verified it in
the installed SDK: `text_area.d.ts:259-260` says `EnterKeyType.NEW_LINE` does **not** trigger `onSubmit`, `:316` gives
`NEW_LINE` as the default, `:324` is `enterKeyType(value)`; so "Enter sends" and "Enter inserts a newline" are mutually
exclusive for the soft keyboard. I do not judge the docs lane's prose and I cannot verify the user's approval (it is not
recorded in `项目理解.md` §4.0j, which still lists 回车发送 as b52's scope) → this is `unverified`, not a code defect.

---

## 4 The thirteen required checks — explicit verdicts

### (1) Honesty of the write path — **PASS** (with the page-side P2-1 caveat)

* **Same lock:** `services/chatPromptStore.ets:405` uses `bridgeGitRunner.withWriteLock` — the singleton imported from
  `services/gitRunner.ets` (exported at `:294`). The same instance is used by `hideChat`
  (`services/chatStore.ets:515`) and by `declare` (`services/chatDeclarationStore.ets:243`), and it is the cycle's port
  (`entryability/EntryAbility.ets:50` → `syncProtocolStore.bindAtStartup(bridgeGitRunner, …)`, driven through
  `model/syncCycle.ts:184-189` / `:877-886`). One instance, one queue. Verified by reading the call sites, not by name
  similarity.
* **Success = byte equality after the terminal read-back:** `writePromptFile` (`:225-261`) writes
  `<path>.json.tmp-<id>`, reads the tmp back, `renameSync`, then reads the **final** path back and returns `true` only if
  both comparisons are string-identical; on a terminal mismatch it calls `removeFileQuietly(path)` (`:256-259`). The
  only `unlinkSync` in the file is inside that helper (pinned by CPS-05).
* **No toast / no receipt / no delivered state:** `send()` returns `{ok,id,reason,journal}` only; `kickCycle` is
  fire-and-forget and swallows failures (`:477-495`); the page's `sendNow()` has no `promptAction.showToast`
  (`ChatDetail.ets:462-499`, pinned by CDA-07(3)); the only success feedback is a local bubble plus the local-fact
  caption `LOCAL_BUBBLE_CAPTION` (`model/chatComposer.ts:58`).

The path is honest about the *write*; the page-side P2-1 is a presentation race (a bubble that can describe different
text), not a false "delivered" claim.

### (2) The page cannot pretend — **PASS**

* Gate: `isSendableSession()` is exactly `isChatSessionId(this.chatId)` (`ChatDetail.ets:449-451`), and
  `isChatSessionId` is `/^tab-[0-9a-f]{16}$/` (`model/chatDeclaration.ts:46/173`). No second regex in the page.
* The composer branch is `if (this.kindResolved && this.isSendableSession())` (`ChatDetail.ets:955`), and the model gate
  is `composerViewOf()` = `isChatSessionId(sessionId) && transcriptReady` (`model/chatComposer.ts:130-148`), so a wrong
  id or an unread transcript means the region does not exist at all (not greyed).
* **Never on the error state:** `load()` resets `kindResolved = false` before reading (`ChatDetail.ets:273`), and
  every error branch returns without `setKind()` (`:277`, `:299`, `:322`); `stopWaiting()` only runs while `loading`
  (i.e. before `setKind`) (`:519-523`). With `kindResolved === false` the bottom block is not rendered, so the composer
  cannot appear under an `ErrorBlock`.
* **Fallback byte-identical:** brace-matched bodies compared against `git show HEAD:` (`fallback-diff.out`, 1,298 B):
  `ReadOnlySlotNote()` 459 B = 459 B, `ContinueOnPc()` 720 B = 720 B, `private continueOnPc()` 291 B = 291 B,
  `MessageList()` 402 B = 402 B, `ErrorBlock()` 828 B = 828 B — all `IDENTICAL=true`.
* **No fake streaming / delivery words:** `ChatComposer.ets` has no `setInterval`/`setTimeout`/`promptAction` and no
  Chinese literal at all after comment-stripping (CDA-07(4)(5)); the artifact `modules.abc` contains `已送达` **0** and
  `发送成功` **0** (§5).

### (3) The pending count is not a delivery claim — **PASS** (staleness P3-5)

* `pendingCountFor(sessionId)` → `promptJournalStore.pendingCountFor(filesRoot(), sessionId)` →
  `model/promptJournal.pendingCountFor(entries, sessionId)` which keeps only `sessionId`-equal valid entries
  (`promptJournal.ts:400-412`). It does not count files in the repo, does not scan `chat-prompts/` (CPS-07), and returns
  0 on any failure (`promptJournalStore.ets:193-199`).
* Sentence: `本机写在共享仓库里、还在等同步带过去的消息：${N} 条` (`model/chatComposer.ts:102-107`); `N <= 0` renders
  nothing, never 「0 条」.
* Journal path: `<filesDir>/chat-prompts-pending.json` (`promptJournal.ts:53`, `promptJournalStore.ets:90-96`) — the
  repo working copy is `<filesDir>/git-repo` (`:99-105`), so the journal is a **sibling of** the working copy, not inside
  it. No `REPO_DIR_NAME`/`repoRoot(` in the journal path (CPS-06).
* Prune criterion: `isPromptInSharedRepo(remote, canonical)` — only byte equality
  (`promptJournal.ts:384-392`), where `remote` comes from `bridgeGitRunner.showMain(relPath)`
  (`chatPromptStore.ets:444` → `gitRunner.ets:115-118`, `readBlob` with `ref: 'origin/main'`). No worktree existence
  check, no TTL, no mtime, no count cap — `promptJournalStore.ets` contains no `Date.now` at all (CPS-10).
* `origin/main` is the **last fetch**'s remote-tracking ref, so the count is a pessimistic bound, as the brief says.

### (4) The journal restores after a rejected push — **PASS**, with exactly one loss window

The interleaving is correct: the prompt file **and** the journal entry are written inside the lock
(`chatPromptStore.ets:407-416`), while `resetHardOrigin()` is called **outside** it after the push attempt fails
(`model/syncCycle.ts:877-886` for the locked block, `:908` for the reset). So either the send finished (both facts exist)
or it had not started when the reset ran; there is no state where the file landed but the journal write is still
"supposed to happen" while a reset runs. On the next cycle, `reconcile()` runs before the dirty-path read
(`syncProtocolStore.ets:308-309`), `showMain` cannot see the file (it never reached `origin/main`), so
`restoreOne()` rewrites it into the worktree byte-for-byte from the entry (`promptJournalStore.ets:325-339`,
`promptJournal.ts:352-372` — no clock, no trim, no re-mint), and that cycle stages it.

Can an entry be lost between the write and the prune? **Yes, in one place: P3-2.** If the journal append fails, the
message has no outside-repo copy and a rejected push deletes it; the failure is not rendered. The second window is the
microseconds between `renameSync` and the append (same lock, synchronous) — the same class of accepted crash window b50
documents, not a missing mechanism.

### (5) Cycle wiring order and non-interference — **PARTIAL** (order / never-throw / no new copy PASS; "never blocks" FAIL → P3-1)

* Order: `await this.reconcileDeclarationJournal(); await this.reconcilePromptJournals();` are consecutive lines
  (`syncProtocolStore.ets:308-309`), and the call is the first statement after the declaration reconcile — pinned by
  CPS-14 with the exact two-line regex.
* Never throws: `chatPromptStore.reconcile()` has a `try/catch` returning a typed outcome
  (`chatPromptStore.ets:437-449`), `promptJournalStore.reconcile()` has one as well (`:209-219`), the per-entry reader
  failure is caught in `readRemote` (`:305-318`), and `reconcilePromptJournals()` wraps the call again
  (`syncProtocolStore.ets:393-399`). The app suite (which exercises the store) is green.
* No user-visible copy: the outcome is dropped on the floor (`:394-398`); no status-line text, no toast. Confirmed by
  reading and by the absence of any new string in the page/store diff.
* "Never blocks": **false as written** — see P3-1.

### (6) Byte contract coherence with b49/b50 — **PASS**, with the key-order leniency of P3-3

| Contract item | Tablet writer (`model/chatPrompt.ts`) | Plugin reader (`src/chats/prompts.ts`) | Agree? |
| --- | --- | --- | --- |
| Exactly five keys | `:139-150` + `JSON.stringify(raw) === body` (`:315`) | `:241-249` + `:211` | ✅ |
| Key **order** on the wire | writer emits `id,sessionId,text,createdAt,origin` (`:272-279`) | writer `promptTextOf` same order (`:274-284`) | ✅ on write; **not enforced on read by either side** (P3-3) |
| Compact + exactly one `\n` | `:279` writes it; `:303` requires it | `:211` requires `JSON.stringify(parsed)+'\n'` | ✅ (probe: missing/extra LF, CRLF, leading space all REJECT on both ends) |
| `tp-` / `tab-` regexes | `:53` / `:323` | `:38` / `:47` | ✅ |
| `createdAt` positive integer | `:109-118` | `:217-219` | ✅ |
| `origin === 'tablet'` | `:335` | `:262` | ✅ |
| Text: NUL, trim-length 1..4000, no trim of stored bytes | `:227-242`, writer does not trim | `:251-257`, writer does not trim | ✅ |
| Filename ↔ content | `parsePromptAt` `:353-364` | `parsePromptFile:296-310` | ✅ (equivalent) |

Residual leniency: key **order** is not a criterion on either side, while §2 of the design says the five keys are written
in order; both writers do write in order. No smuggling path (the exact key set and canonical serialisation are enforced).

### (7) CDA-07 replaced by name, not deleted, and strictly stronger — **PASS**

Re-derived (`cda-titles.out`, 2,622 B; `cda-removed-asserts.out`, 988 B):
`HEAD_TESTS=11 WORKTREE_TESTS=11`, `HEAD_ASSERTS=100 WORKTREE_ASSERTS=174`, and the test-id sets are identical
(`IDs only in HEAD: (none)`, `IDs only in WORKTREE: (none)`) — CDA-07 keeps its id and is re-titled
「没有假入口 / 没有假送达：文本域只在 ChatComposer 里，输入区只对 tab- 会话可达」.

The new pins, read in the test source (`tools/test/chatDemoAlign.test.mjs:481-560`), are exactly:
`TextInput` absent from `DETAIL_CODE` and `COMPOSER_CODE`; **exactly one** `TextArea` in `ChatComposer.ets`; **zero**
`TextArea` under `pages/**` (enumerated, with a non-empty-scan guard); `composerViewOf('ses-…').visible === false`,
`composerViewOf('').visible === false`, and a positive control `tab-… → true`; `ChatComposer({` assembled exactly once;
no `已送达` / `发送成功` / `送达` in either code slice; `sendNow()` has no `promptAction.showToast`; no
`setInterval`/`setTimeout`/`promptAction` in the composer; no `正在输入` / `正在生成` / `打字` / `typing` / `streaming`;
the composer has **no Chinese literal** after comment-stripping; page literals not duplicated; `maxLength(PROMPT_MAX_TEXT)`
and the `N/4000` counter from the same constant. I verified the two structural facts independently: `TextArea` appears in
exactly one chat component (`components/ChatComposer.ets:121`) and in **0** of the 16 files under `pages/**`.

Strictly stronger overall, with one honest qualification: 2 of the 3 removed page-level bans are kept **verbatim**
(`\bTextInput\b`, `\bTextArea\b` in `DETAIL_CODE`), the third (page-wide `发送`) is obsolete by design because the page
now legitimately has a send action, and the note-level ban on `发送`/`ActionButton` is retained. The CDA-03 contract
whitelist widened by exactly the five new sentence constants, each of which is separately content-checked (banned-claims
loop, `共享仓库` / `电脑上的 DSH` / `投递` presence) — a contract change, not a relaxation.

### (8) Assertion ledger — **PASS; `weakened 0 / deleted 0` except the named CDA-07 replacement**

| Measure | HEAD `48fc1b5` | Worktree | Δ | Note |
| --- | --- | --- | --- | --- |
| app `assert.` | 16,290 | 16,715 | +425 | 179 files (176 tracked + 3 new) |
| app `test(` | 3,604 | 3,670 | +66 | all 66 in the three new files |
| new files | — | 95/21, 113/20, 143/25 | +351/+66 | matches brief (95+113+143 = 351) |
| `chatDemoAlign` | 100 / 11 | 174 / 11 | +74 / 0 | CDA-07 replaced by name, §4.7 |
| plugin `assert.` / `test(` | 7,652 / 1,187 | 7,652 / 1,187 | 0 / 0 | 104 files, unchanged |

`git diff -U0` shows **6** removed `assert.` lines in the only modified test file, all classified:
two message-only rewordings (`只有真的有消息时才渲染底部` → `…兜底那一块`, `声明的未同步态不得渲染底部` → `…兜底那一块`) whose
assertions still exist with the same regexes; one message-only rewording in the `ReadOnlySlotNote` forbidden-word loop;
the two `TextInput`/`TextArea` bans, retained verbatim in the new CDA-07; and the page-wide `发送` ban, which is the
subject CDA-07 replaced by name. No other test file was modified; no test case was added to or removed from an existing
file. `weakened 0 / deleted 0` holds under the brief's named-replacement rule.

### (9) No silent failure — **PASS for `send()`'s own paths; NOT for the non-fatal journal reason (P3-2)**

Every return of `chatPromptStore.send()` is a typed Chinese sentence or success: `REASON_BUSY`
(`:74`, returned at `:393`), `COMPOSER_NOT_TAB_REASON` (`:399`), `textReasonOf(problem)` (`:403`, mapping at
`model/chatComposer.ts:70-84` — `not-string`/unknown → `COMPOSER_TEXT_UNKNOWN_REASON`, never a raw key),
`COMPOSER_WRITE_FAILED_REASON` on every write-path failure and in the outer `catch` (`:307/311/315/319/326/330/334/423`).
The page renders `outcome.reason` permanently with the danger colour (`ChatComposer.ets:155-163`), no toast, and only
reads it when `ok === false` (`ChatDetail.ets:487-488`). The one exception to "every failure is surfaced" is the
`journal` field (P3-2): by design it does not turn a written message into a failure, but it is also never shown.

### (10) Credential hygiene / no leakage — **PASS**

* No `console.*` / `hilog.*` in any of the five new modules (grep count 0 in the two `.ets` services; the two `.ts`
  models mention `console` only inside a comment). CPS-15 pins the two services.
* No new user string contains a path, host, token or error text; the new strings are the ten fixed sentences in
  `model/chatComposer.ts` and the five new sentences in `model/chatConversation.ts`, plus fixed model reasons. `tp-`/`tab-`
  ids are never rendered (no id in any user string — `pendingFactLine` has only N).
* No new dependency (`git status` has no `package.json`/lockfile), no `.ps1`, no `devices/**` write, and the only repo
  write is `chat-prompts/<tab>/<tp>.json` plus its `<…>.json.tmp-<id>` sibling that cannot match the upload whitelist
  (`model/chatPrompt.ts:77` exact regex) and is deleted on every failure path.
* The writer never writes `chats/**`, `chat-declarations/**`, `timeline/**`; `git diff` shows no other path.

### (11) Plugin module is really comment-only — **PASS**

G7 above: stripped-and-blank-line-free bytes and SHA-256 identical on both sides (16,954 B / `5e1f988a…`; 4,386 B /
`c2fa9ac3…`). The `dist` diff (`git diff -- packages/dsh-dots/dist/chats/*.js`) is the same three comment hunks, and the
fresh-emit parity (G6) proves `dist` matches `src` exactly. The two rewritten comments now name **exactly two** unsafe
windows — (a) the fact file unwritable / no injected store, (b) crash after the host accepted and before the fact file is
written — and state that a ledger-only failure does **not** lose the guarantee, citing `PDL-41` / `PDL-53` in
`promptDelivery.ts:143-156` (port JSDoc), `:494-496` (`rememberPending`) and `promptPendingGuard.ts:21-27`. I re-read the
claimed tests: PDL-41 (`test/chat-prompt-delivery.test.mjs`, restart with a broken ledger and a writable guard → 0 host
calls, `alreadyDelivered=1`) and PDL-53 (dead clock → `atMs:0` fact persisted, restart 0 calls; later good ledger +
clock → flushed, entry dropped) exist and pass in the green plugin suite. P3-1s from `REVIEW-b49-b51.md` r3 is **closed**.

### (12) Rule 9 and artifacts — **PASS** (all re-derived; the build was not re-run)

* Log `apps/arkui-schedule/.build-logs/build-20261206-140645.log`: **104,905 B**, mtime **2026-12-06 14:10:47.252**;
  newest product input `pages/ChatDetail.ets` **14:02:09.509** (next: `services/syncProtocolStore.ets` 13:55:13.485,
  `git-bridge.js` 11:37:29.373), so the log is later by **8 min 37 s**.
* Contents: exactly one `Finished :entry:default@CompileArkTS... after 1 min 49 s 420 ms`,
  `UP-TO-DATE.*CompileArkTS` = **0**, `\bERROR\b` = **0**, `BUILD SUCCESSFUL in 2 min 28 s 194 ms`,
  `42 tasks in total: 23 executed, 19 up-to-date`.
* Console capture `.tmp/b52-int/build-console.out` (6,974 B, mtime 14:10:49): `[overlay] applied=false` ×2 (pre and post),
  `[overlay] orphans=0` ×1, `Exit code: 0`, `✓ 产物验收通过`, `BUILD_EXIT=0`. Overlay state before and after:
  `applied=false` / `orphans=0` (`.tmp/b52-int/overlay-{pre,post}.out`).
* HAP `entry-default-unsigned.hap`: **6,373,966 B**, mtime 14:10:36.176, sha256
  `9440721A0CB09EA6FD407A5170A8F048F3612E97562AAA0D95B7DD10DA803319`, **16** entries — exactly as claimed.
* I extracted `ets/modules.abc` **from that HAP myself** (`.tmp/review-b52/hap/modules.abc`): **3,667,964 B**, sha256
  `71481BBC18CAE624D1CAD351196DD4AEA807748C46792FA4D73B95716E75D3E9`.
* String counts in that extracted abc (my own counter, `abc-strings.out`, 458 B): `写一条消息` **2**, `可发消息` **1**,
  `本机写下，等同步带过去` **1**, `chat-prompts` **3**, `chat-prompts-pending` **1**, `chatPromptStore` **4**,
  `promptJournalStore` **4**, `已送达` **0**, `发送成功` **0**, `正在生成` **1**, and the three spot-check sentences
  (`本机写在共享仓库里…` / `这条会话不是在平板上创建的，本页不能发消息` / `消息没有写成功，本机没有留下任何东西`) all **1**.
  `写一条消息` = 2 is consistent: the placeholder `写一条消息…` plus `先写一条消息，再点发送`.
* The single `正在生成` is **not** from the chat page: `pages/Index.ets:1441` is
  `disabledReason: 'AI 汇总正在生成，请稍候'` (pre-existing AI-summary guard, unrelated to chat), and the chat composer
  has no such string.

### (13) The gates — **PASS**, see §2

`tsc` 0; app **3,808 / 543 / 0 / 0**, `EXIT=0`; `validate-app` **8/8 (70/712/982/12/2)**, `EXIT=0`; plugin
**1,306 / 1,304 / 0 / 2**, `EXIT=0`; fresh-emit `dist` parity 84/84 identical. All of these numbers match the brief's
values exactly.

---

## 5 Claims-vs-artifacts audit

**Re-derived by me from the tree and the artifacts (not from the docs lane):**

| Claim | Re-derived value | Verdict |
| --- | --- | --- |
| Tree is exactly the 16 named build-time paths | 22 `git status` lines = 16 + 6 docs-lane paths + 0 | ✅ (this review adds the 23rd) |
| App `tsc` exit 0 | `TSC_APP_EXIT=0` | ✅ |
| App suite 3,808 / 543 / 0 / 0 | identical (`duration_ms 71257.6041`) | ✅ |
| validate 8/8 (70/712/982/12/2) | identical | ✅ |
| Plugin suite 1,306 / 1,304 / 0 / 2 | identical (`duration_ms 149382.5496`) | ✅ |
| App ledger 16,290/3,604 (176) → 16,715/3,670 (179) | identical | ✅ |
| Plugin ledger 7,652/1,187 unchanged | identical (104 files) | ✅ |
| `chatDemoAlign` 100 → 174, 11 tests | identical | ✅ |
| New tests 95+113+143 asserts / 21+20+25 tests | identical | ✅ |
| Plugin change comment-only | stripped SHA identical both sides | ✅ |
| `dist` fresh (84 emit / 0 diff / 85 files / client identical) | identical | ✅ |
| Rule 9 log numbers (size, mtime, CompileArkTS, ERROR, tasks) | identical | ✅ |
| HAP 6,373,966 B / `9440…3319`; abc 3,667,964 B / `7148…D3E9` | identical (abc extracted from the HAP myself) | ✅ |
| abc string counts (including `已送达`=0, `发送成功`=0, `正在生成`=1 from `Index.ets:1441`) | identical | ✅ |
| Overlay `applied=false` / `orphans=0` + console markers | identical | ✅ |
| Docs-lane numbers for b52 (`MODULES.md` §7.37/§7.38) | all the numeric claims I re-derived match | ✅ (prose out of scope) |

**Not re-run / not verified by me:** the batch's red proofs and any device observation — nothing is installed, no `hdc`,
no session created. The ArkTS acceptance of the new `.ets` files rests on the single merged build (§7).

---

## 6 The three explicit side questions

**(a) The deliberate `syncProtocolStore ⇄ chatPromptStore` import cycle — safe; no realistic failure found.**
The graph is `gitRunner → syncProtocolStore → chatPromptStore → gitRunner` (plus
`chatPromptStore → gitRunner`, `syncProtocolStore → gitRunner`). Every cross-reference is inside a function body:
`syncProtocolStore.ets:393-399` calls `chatPromptStore.reconcile()` from a private method;
`chatPromptStore.ets:477-495` calls `syncProtocolStore.runConfiguredCycle()` from `kickCycle()`. No module body
dereferences the other singleton — `SyncProtocolStore`'s field initializers (`:129-135`) are strings/bools/`null` and a
`settingsStore.load` arrow, `ChatPromptStore` has only `filesDir`/`inFlight` (`:107-116`) and the module-level
`new ChatPromptStore()` (`:499`), and `gitRunner`'s module body is just `new BridgeGitRunner()` (whose fields are a
`string[]` and a `GitCommitLock`) plus two functions. Under ES-module live bindings that is the supported shape: the
binding is read only after all modules have finished evaluating. The one way to break it is for a future editor to add a
**field initializer** that reads the other side (`private x = chatPromptStore…`), which would fail at startup with an
undefined/TDZ read; nothing currently pins "no module-level cross-reference", so that guard is a comment only. I found no
realistic failure in the shipped tree.

**(b) The arbitrary `createdAt > 0` choice — consistent with b49's writer.** The journal's predicate
(`model/promptJournal.ts:139-141`, `isJournalEpochMs` → finite, integer, `> 0`) is the same rule b49's writer enforces
(`model/chatPrompt.ts:109-118`, used by `buildPromptText`), so any entry the journal keeps can be rebuilt byte-exactly by
`promptBytesOfEntry` (`:352-372`); an entry with `createdAt === 0` would rebuild to `''` forever and turn every
`reconcile()` into `RESTORE_FAILED` — a permanent false "still waiting". Discarding it as a bad entry (counted in
`dropped`) is the right call and is documented in the file header. This is *not* in tension with b50's guard accepting
`atMs >= 0`: that field is the delivery-time stamp of the pending guard (0 = "time unknown, fact stands"), a different
fact from the message's creation time.

**(c) A "declared but not yet adopted" `tab-` session showing the composer — honest.** For such a session
`load()` takes the `declaredPending` branch, calls `applyDeclaredKind()` (so `kindResolved` becomes true via
`setKind`, `ChatDetail.ets:295`, `:354`) and renders the sendable empty state plus the composer. What the user
sees is true: the declaration exists locally (`chatStore.listChats()` says `declared === true`), the message really is
written into the shared repo, the notice promises only "先进共享仓库，再由电脑上的 DSH 投递", and the pending line says it
is still waiting. The plugin answers `E_PROMPT_SESSION_NOT_READY` (deferred, not terminal) until adoption and delivers in
phase 1.45 of the same cycle that adopts it (`docs/CHAT-SEND-PATH.md` §3 boundary 1), so the writing is not wasted. The
honest limit: if that declaration is later removed (or was already gone and the list was stale), the plugin latches
`E_PROMPT_SESSION_UNKNOWN`, the journal has no TTL by design, and the line can show "N 条还在等同步" forever with no
cancel action. That is a consequence of the frozen no-receipt design, not a false statement — the sentence remains true.

---

## 7 What remains `unverified`

* **Device / app runtime — `unverified`.** No HAP installed, no `hdc`, no tablet observation. The composer's on-screen
  look, soft-keyboard behaviour, touch targets, the permanent danger line, scroll position with local bubbles, the real
  `@State` transitions and the `@Prop @Watch` refresh chain are all compile/test-level only. The installed artifact on
  the tablet is still the **b48** build (abc 3,576,232 B); the reviewed artifact (abc 3,667,964 B) is **not installed**.
* **Real host behaviour — `unverified`.** No live `sessionController.prompt()`; duplicate-`requestId` semantics and a real
  `session/agent-busy` remain as b50 left them.
* **The write path's runtime behaviour — `unverified` by construction.** `chatPromptStore.send()` / `writePromptFile` /
  `reconcile()` are `.ets`; the Node suite only verifies their **source text** (the three new test files say so in their
  headers). The atomic write, the read-back equality and `fs.accessSync`/`writeSync` behaviour on the real filesystem are
  proven by the merged ArkTS build only.
* **A real push rejection followed by `resetHardOrigin` — not exercised.** The restore path is verified as code + source
  pins; no real remote rejected a push during this batch.
* **The `showMain` lag — `unverified`.** That `refs/remotes/origin/main` is only refreshed by a fetch (so the count is a
  pessimistic bound) is verified from the port (`gitRunner.ets:115-118` for `readBlob` + `:110-113` for `resolveRef refs/remotes/origin/main`),
  but I did not measure the lag on a device.
* **The import cycle's runtime behaviour — `unverified`.** Only the merged build backs it; I reasoned it safe, I did not
  observe module evaluation order on the device.
* **The docs lane's prose and its numbers beyond what I re-derived — out of scope.** Its §7.37 statement that the user
  approved "button sends, Enter does not" — `unverified` (see the scope-delta note in §3).
* **The two 2026-12-06 user decisions and the four b48 corrections** are context for judging the batch and were not
  observed by me.
* **The Rule 9 build itself was not re-run.** I verified the log, the HAP, the extracted abc, the string counts, the
  overlay/console captures and the sources' mtimes against each other; whether hvigor packaged exactly this tree is
  `unverified` beyond the abc/mtime evidence.

---

## 8 Verdict

**`freeze-with-fixes — P0 0 / P1 0 / P2 1 / P3 5.`**

`weakened 0 / deleted 0` — confirmed by the re-derived ledger and by the line-by-line classification of the 6 removed
assert lines; the only removed subject is CDA-07, replaced **by name** with a strictly stronger test (100 → 174 asserts,
11 tests before and after).

Should fix before the Lead commits `mod-app-chat-composer` (P2):

1. **P2-1** — `pages/ChatDetail.ets:474/483/485` + `components/ChatComposer.ets:121-132`: capture the draft before the
   `await`, use that value for both the send and the optimistic bubble, and do not clear typing that arrived during the
   write (or disable the `TextArea` while `busy`). Today a message sent while a cycle holds the commit lock can display a
   bubble for text that was never written and silently drop the user's input.

P3 (fix in the same pass if cheap; none blocks the freeze):

2. **P3-1** `syncProtocolStore.ets:308-315` + `:390-391` — reconcile runs before the readiness gate and can spend 10 s
   per journal entry waiting for the bridge; make the prune reader a no-op when the runner is missing / not ready.
3. **P3-2** `promptJournalStore.ets:120-154` + `chatPromptStore.ets:413-415` + `ChatDetail.ets:478-489` — a journal
   write failure is invisible and is the one window where a written message can be lost on a rejected push; surface
   `outcome.journal`.
4. **P3-3** `packages/dsh-dots/src/chats/prompts.ts:197/226` — the comment claims key order is enforced; both ends accept
   a reordered line (probe captured). Fix the sentence (or enforce the order) and register the slack.
5. **P3-4** `promptJournalStore.ets:406-414` — the terminal-read-back comment claims a rollback the code does not do;
   either delete the mismatched file like `chatPromptStore.writePromptFile` does, or re-word.
6. **P3-5** `ChatDetail.ets:454-455` — the pending count is read only in `aboutToAppear`/after a send; re-read it on
   `onPageShow` (or on the cycle tick) so the line cannot keep claiming pending entries that have already been pruned.

**Docs delta owed** (one line each; `docs/**` is the docs lane's, not mine, and was not judged):
* `docs/MODULES.md` §7.37: the b52 registration is still marked 「评审：没有独立只读评审判定落盘」 — replace with this file
  (`docs/REVIEW-b52.md`) once it lands; its 未验证 section should also name P2-1's presentation race and P3-2's
  journal-failure window.
* `docs/MODULES.md` §7.35 (committed text): 「键序重排不是框架判据（`JSON.stringify` 的键序跟随解析顺序，因此重排会自然落到
  「不等于」）」 is false in its parenthesis — reordering does **not** change `JSON.stringify`'s key order, so a reordered
  body still passes; that sentence should be corrected when b50 is next touched (same fact as P3-3).
* `docs/CHAT-SEND-PATH.md` §3/§6-item-4: the committed design still specifies 「点发送/回车」/「回车发送、Shift+回车换行」, which
  this batch deliberately does not implement (button-only, with the SDK constraint documented). The docs lane already
  covered this in §7.37; the §6 list is the remaining stale line.

---

## Delta re-review (r2)

**Reviewer:** `designer-3/review-b52-r2` — a **second, independent** read-only reviewer (root of the tree is `lead`).
**Route:** `review-b52-r2 → dsh-opencode-go/deepseek-v4.1-flash/high`.
**Tree:** `C:\Users\GWL\Desktop\itwillclaude\dsh-sync-suite`, branch `main`, HEAD `48fc1b58ba8b794114a8bc970c091cc287ce2d32`
(**unchanged** from round 1), worktree **25** `git status --porcelain` lines = the 22 round 1 saw **+** the two P3-3
prompt-boundary paths (`packages/dsh-dots/src/chats/prompts.ts`, `packages/dsh-dots/dist/chats/prompts.js`, both
**comments only**) **+** `docs/REVIEW-b52.md`. `docs/**` is out of scope again (§R2-6 carries the only, one-line observation).

**Read-only declaration.** I wrote none of the code under review. In this session I created/modified **only**
`docs/REVIEW-b52.md` (this appended section only — the round-1 text is **byte-identical**: I hashed the file's original
45,569 bytes as `3734916361F215FBEDCF75510B95692BFD68B8E17FCB2DE000B49D8E3C5CB4DC` before appending and re-hashed the
first 45,569 bytes after, §R2-1) and files under `.tmp/review-b52-r2/**`. I modified no source, test, `dist/`, `locale/`,
`docs/**` (other than this section) or `.git/**` file; I did not commit/push/tag, did not run `scripts/build.mjs`, did not
run `build-harmony.ps1`, did not run `hdc`, installed nothing, did not restart DSH, and spawned no agents (delegation
depth exhausted). The only compiler invocations were the three `tsc` runs in §R2-1 (app project; plugin `--noEmit`;
plugin `--outDir .tmp/review-b52-r2/emit`), and I deleted the emit scratch directory after the comparison.

### R2-1 What I re-ran myself (sequential; every capture non-zero bytes with an `EXIT=` line)

**G1 App `tsc`** — `.tmp/review-b52-r2/gates-tsc-app.out`, **68 B**:

```
TSC_APP_EXIT=0
elapsed_ms=1765
```

**G2 App suite** (`node --test "apps/arkui-schedule/tools/test/*.test.mjs"`) — `gates-app.out`, **541,848 B**:

```
ℹ tests 3810
ℹ suites 543
ℹ pass 3810
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ duration_ms 56591.2204
APP_SUITE_EXIT=0
```

Exactly the expected `3,810 / 543 / 3,810 / 0 / 0`. The two new cases really ran in it (`✔ CC-04 …` and
`✔ CDA-12 …` each appear exactly once as executed tests in the capture). **Note the delta vs round 1** (3,808):
`+2` cases = CDA-12 (chatDemoAlign) and CC-04 (chatComposer).

**G3 `validate-app`** — `gates-validate.out`, **402 B**:

```
✅ 全部通过：8/8 条规则（JSON5/JSON 70 个、相对 import 712 条、main 静态 import 982 条、页面 12 个、rawfile/git 2 个文件）
VALIDATE_EXIT=0
```

Exactly `8/8 (70/712/982/12/2)`.

**G4 Plugin `tsc --noEmit`** (extra, cheap) — `gates-tsc-plugin.out`, **40 B**: `TSC_PLUGIN_EXIT=0`.

**G5 Plugin suite** (cwd `packages/dsh-dots`) — `gates-plugin.out`, **175,512 B**:

```
ℹ tests 1306
ℹ suites 0
ℹ pass 1304
ℹ fail 0
ℹ cancelled 0
ℹ skipped 2
ℹ duration_ms 171933.5102
PLUGIN_SUITE_EXIT=0
```

Exactly `1,306 / 1,304 / 0 / 2` — unchanged from round 1 (the two skips are the already-registered runtime `t.skip` sites).

**G6 Fresh-emit `dist` parity** (`scripts/build.mjs` **not** run) — `tsc -p packages/dsh-dots/tsconfig.json --outDir
.tmp/review-b52-r2/emit` → `gates-dist-emit.out`, **36 B**: `TSC_EMIT_EXIT=0` (84 emitted files, 3,035 ms). My own
SHA-256 comparison → `gates-dist-parity.out`, **10,078 B**:

```
EMIT_FILES=84
DIFF_OR_MISSING=0
chats/prompts.js emit=19013B dist=19013B sha_match=true
chats/promptDelivery.js emit=36039B dist=36039B sha_match=true
chats/promptPendingGuard.js emit=8175B dist=8175B sha_match=true
sync/cycle.js emit=94513B dist=94513B sha_match=true
sync/bootstrap.js emit=49443B dist=49443B sha_match=true
DIST_TOTAL_FILES=85
CLIENT_SRC_EQUALS_DIST=true
CLIENT_DIST_BYTES=101614 CLIENT_SRC_BYTES=101614
EMIT_SCRATCH_REMOVED=true
DIST_PARITY_EXIT=0
```

`dist/chats/prompts.js` really is the **rebuilt** file: **19,013 B** (round 1: 18,003 B), and it is byte-identical to a
fresh `tsc` of the current `src`. The scratch directory does not exist after the run (`Test-Path` → `False`).

**G7 Assertion ledger (re-derived with round 1's method)** — `ledger.out`, **2,878 B** (HEAD side = `git show HEAD:<path>`;
worktree = disk incl. untracked; same `/assert\./g` and `/(?:^|[^A-Za-z_.$])test\(/gm`):

```
ROOT apps/arkui-schedule/tools/test
FILES_WORKTREE=179 FILES_TRACKED_AT_HEAD=176 NEW=3
HEAD assert.=16290 test(=3604
WORKTREE assert.=16755 test(=3672
DELTA assert.=465 test(=68
NEWFILE apps/arkui-schedule/tools/test/chatComposer.test.mjs HEAD=- WORKTREE=103/22
NEWFILE apps/arkui-schedule/tools/test/chatPromptStore.test.mjs HEAD=- WORKTREE=113/20
NEWFILE apps/arkui-schedule/tools/test/promptJournal.test.mjs HEAD=- WORKTREE=143/25
NAMED apps/arkui-schedule/tools/test/chatComposer.test.mjs HEAD=- WORKTREE=103/22
NAMED apps/arkui-schedule/tools/test/chatDemoAlign.test.mjs HEAD=100/11 WORKTREE=206/12
ROOT packages/dsh-dots/test
FILES_WORKTREE=104 FILES_TRACKED_AT_HEAD=104 NEW=0
HEAD assert.=7652 test(=1187
WORKTREE assert.=7652 test(=1187
DELTA assert.=0 test(=0
```

Exactly the brief's expected `16,290 / 3,604 (176) → 16,755 / 3,672 (179)`, plugin **7,652 / 1,187 unchanged**,
`chatDemoAlign` **206 / 12**, `chatComposer.test` **103 / 22**. Decomposition: `+465 = 359` (the three new files:
103+113+143) `+ 106` (`chatDemoAlign` 100 → 206); `+68` tests = `22+20+25` new-file cases `+ 1` (CDA-12). Round 1's own
ledger recorded `174/11` in `chatDemoAlign` and `95/21` in `chatComposer.test`; the fix lanes' pre-fix counts
(`.tmp/b52fix/before-perfile-counts.out`: `95 21`, `174 11`) match that, so the r1→r2 delta is exactly **CC-04**
(+8 asserts / +1 case) and **CDA-12** (+32 asserts / +1 case).

**G8 Framing probe (my own, on the rebuilt `dist` + the fresh app `.build`)** — `framing-probe.out`, **1,650 B**:

```
canonical plugin=ACCEPT app=ACCEPT
reordered plugin=ACCEPT app=ACCEPT
reordered2 plugin=ACCEPT app=ACCEPT
missing-lf plugin=REJECT app=REJECT
extra-lf plugin=REJECT app=REJECT
crlf plugin=REJECT app=REJECT
leading-space plugin=REJECT app=REJECT
internal-space plugin=REJECT app=REJECT
six-keys plugin=REJECT app=REJECT
four-keys plugin=REJECT app=REJECT
duplicate-key plugin=REJECT app=REJECT
createdAt-0 plugin=REJECT app=REJECT
origin-pc plugin=REJECT app=REJECT
nul-text plugin=REJECT app=REJECT
AGREE=14/14
WRITE_BYTES_IDENTICAL=true
WRITE_ORDER_APP={"id":"tp-0123456789abcdef","sessionId":"tab-0123456789abcde
WRITE_ORDER_PLUGIN={"id":"tp-0123456789abcdef","sessionId":"tab-0123456789abcde
REORDERED_ACCEPTED_BOTH=true
SIX_KEYS_REJECTED_BOTH=true
FOUR_KEYS_REJECTED_BOTH=true
```

**G9 Comment-only proof (my own string-aware stripper, blank lines removed, SHA-256)** — `comment-only.out`, **1,738 B**:
`prompts.ts` stripped `7,149 B` / `e1973a75…d71f8d` **identical** on both sides; the two earlier files unchanged
(`promptDelivery.ts` 16,954 B / `5e1f988a…1947f8`, `promptPendingGuard.ts` 4,386 B / `c2fa9ac3…2fa278`), `ALL_IDENTICAL=true`.
So the P3-3 change is genuinely **comment-only**, and `dist/chats/prompts.js` moved because `src` did.

**G10 Pin-mutation harness (my own; in-memory copies, nothing on disk)** — `pin-mutations.out`, **5,474 B**:

```
BASELINE_FAILED=0
… 21 CDA-12 mutants, every one red on its own pin …
CDA12_MUTANTS_RED=21/21
CC04_MUTANTS_RED=5/5
CC40_BASE_PASS=true
CC40_MUTANTS_RED=2/2
```

The named mutations are in §R2-3(5).

**G11 Rule 9 build (verified, not re-run)** — `apps/arkui-schedule/.build-logs/build-20261206-144350.log`,
**104,901 B**, mtime **2026-12-06 14:47:28.690** — later than the newest product input
`components/ChatComposer.ets` **14:40:34.098** by **6 min 54 s**:

```
> hvigor Finished :entry:default@CompileArkTS... after 1 min 37 s 988 ms      (exactly 1 line)
UP-TO-DATE.*CompileArkTS = 0
\bERROR\b = 0
> hvigor BUILD SUCCESSFUL in 2 min 19 s 332 ms
42 tasks in total: 23 executed, 19 up-to-date
```

HAP `entry\build\default\outputs\default\entry-default-unsigned.hap`: **6,380,217 B**, mtime **14:47:18.304**, sha256
`3FEC1E5BAE86312E4E16AB52EE6D1EA0AAF301A2FCDCACC11CE8127A8F25AD17` (= `3FEC1E5B…AD17`), **16** zip entries; I extracted
`ets/modules.abc` myself (`.tmp/review-b52-r2/hap/modules.abc`): **3,672,428 B**, sha256
`C0DD8B973C97C71B93F5B753D5A6C2DF7F7CD7D8C6447F4C66087EAF893F6449` (= `C0DD8B97…6449`). My own counter
(`abc-strings.out`, **262 B**; raw-UTF-8 byte scan and decoded-text scan agree):

```
写一条消息	bytes=2	text=2
可发消息	bytes=1	text=1
本机待恢复记录没写成	bytes=1	text=1
已送达	bytes=0	text=0
发送成功	bytes=0	text=0
```

**Append integrity.** The pre-append file was 45,569 B / sha256 `3734916361F215FBEDCF75510B95692BFD68B8E17FCB2DE000B49D8E3C5CB4DC`.
After appending this section I re-hashed the **first 45,569 bytes** of the file: same sha256, so the round-1 text is
byte-identical and this section was only appended.

### R2-2 Round-1 findings — closure table

| F | Round-1 subject | Verdict | Evidence (current tree) |
| --- | --- | --- | --- |
| P2-1 | bubble text ≠ written text; typing during the write discarded | **CLOSED** | `pages/ChatDetail.ets:498` `const sent: string = this.draft;` before the await; `:500` `send(this.chatId, sent)`; `:509` `next.push(sent);`; `:511-513` clear only `if (this.draft === sent)`; `:501` `if (this.disposed) return;` before any state write; `components/ChatComposer.ets:137` `.enabled(!this.busy)`; pins CDA-12(a)(b)(c) `chatDemoAlign.test.mjs:581-597` |
| P3-1 | reconcile before the readiness gate can burn 10 s per entry; false 「零网络 / 不阻断」 | **CLOSED** | `services/chatPromptStore.ets:448-456`: `unprovableReader` (`return ''`) is chosen **only** when `bridgeGitRunner.available()` is false, and `available()` is a synchronous local check (`services/gitRunner.ets:95-98`, no `requireService`, no wait); `services/syncProtocolStore.ets:390-394` states the real cost (one `readBlob` per entry, N × `READY_TIMEOUT_MS` worst case) and the fail-safe; pins CDA-12(f) `:626-647` |
| P3-2 | journal-append failure invisible | **CLOSED** | `model/chatComposer.ts:65` frozen `COMPOSER_JOURNAL_WARN`; `ChatDetail.ets:179` state, `:494` reset per attempt, `:516-517` folded to a **boolean** fact; `ChatComposer.ets:50/175-183` renders it in `app.color.warning` between the failure row and the button (color exists: `resources/base/element/color.json:80`); pins CDA-12(d) `:599-618`, **CC-04** `chatComposer.test.mjs:101-116`, CC-40 inclusion `:313-318` |
| P3-3 | framing comment claimed key order is enforced | **CLOSED** (comment-only) | `packages/dsh-dots/src/chats/prompts.ts:11-14`, `:196-205`, `:216`, `:230-234` now say key order is **not** a criterion, a reordered line is canonical for itself and accepted by both ends, the five-key **set** still holds, the write contract order is unchanged; accepted extra `:64` 「写侧规范行」→「自规范行」; my probe §R2-1 G8 shows both ends accept reordered and reject 6/4 keys; `dist/chats/prompts.js` 19,013 B and fresh-emit identical |
| P3-4 | `writeTextAtomic` comment claimed a rollback it does not do | **CLOSED** (comment-only) | `services/promptJournalStore.ets:373-387`: 「终态回读不一致时没有回滚」+ why not delete + the concrete consequence (next `load()` reads a corrupt envelope ⇒ `E_PROMPT_JOURNAL` / no prune, no restore); no code change — see note N1 for the one scope nit in the new wording |
| P3-5 | pending count not refreshed while the page is open | **CLOSED** | `ChatDetail.ets:219-221` `onPageShow()` → `this.refreshPendingCount()` (`:474-476` reads `chatPromptStore.pendingCountFor`); pin CDA-12(e) `:620-623`, including 「exactly one `onPageShow`」 |

Nothing on round 1's §8 fix list is open or partially closed. The two 「Docs delta owed」 bullets were the docs lane's
(two of the three are now corrected in the worktree; the third is §R2-6).

### R2-3 The attack list — explicit verdicts

**(1) Can any path still push a string into `localTexts` that differs from the bytes written, or clear a draft that was
not the one sent? — No.** The page captures `sent` **before** the first await (`ChatDetail.ets:498`) and passes exactly
that value to the store (`:500`); the store writes `buildPromptText({… text: text …})` with **no trim / no
normalisation** (`model/chatPrompt.ts:264`, `:272-279`) and returns `ok` only after the final file bytes are compared
string-identical with those bytes (`services/chatPromptStore.ets:226-258`, terminal read-back at `:257-258`), so `ok`
always means *the bytes written contain `sent` verbatim*. The bubble pushes `sent` (`:509`), never `this.draft`.
- *Long lock wait*: the closure value is the argument; waiting does not re-read `this.draft`. The journal entry is
  appended **inside** the same lock (`:406-417`).
- *Second tap while busy*: three independent stops — the page guard `if (this.sendBusy) return;` (`:489`), the button
  `actionEnabled: this.view.sendable` plus `busy` (`ChatComposer.ets:185-196` with `composerViewOf` busy → `sendable:false`),
  and the store's own `inFlight` (`chatPromptStore.ets:393-395`).
- *Page disposal mid-await*: `:501` returns before the bubble/clear/refresh; the write (and the journal append) still
  happened on disk, and the message is counted by `pendingCountFor` when the page is next shown. The only visible
  consequence is that no optimistic bubble appears for a send the user navigated away from — under-stated, never a
  false claim.
- *Clear*: only inside `if (this.draft === sent)` (`:511-513`) and `draft = ''` occurs **nowhere else** in the page
  (grep: one occurrence, `:512`). The only way to lose typing is value-equality: the user retypes the *same* text while
  busy — unreachable in practice because the `TextArea` is disabled, and even then the cleared text is byte-identical
  to what was sent.

**(2) `unprovableReader` returns `''` — is that really "cannot prove" at every caller? Can it be mistaken for "the remote
file is empty" and prune wrongly? — Yes, and no.** Its **only** consumer is `readRemote` (`promptJournalStore.ets:269`,
`:305-318`), which converts `''`, non-string and a thrown error to `null`; the **only** consumer of that is
`isPromptInSharedRepo(remote, canonical)` (`model/promptJournal.ts:384-392`), which returns `false` for `null`/`''` and
also when `canonical` is empty, and prunes only on exact byte equality. A five-key canonical line is always
non-empty, so an empty reply can never satisfy the criterion — "empty remote file" is not representable as a prune.
The other direction is also right: a genuinely absent file at `origin/main` (bridge ready, `readBlob` returns `''` or
throws) also lands on "cannot prove" ⇒ entry kept ⇒ restored locally and retried, which is the fail-safe ordering.

**(3) Can the `available()` gate make a pushed entry stay in the journal forever? Bounded, or a leak? — Bounded, and it
was already the fail-safe before the fix; the fix only removes the wait.** If the runner is never ready then nothing can
be pushed in the first place (`requireService` throws `E_SYNC_UNAVAILABLE`), so no *pushed* entry can exist in that
state. After a successful push, `isBridgeReady()` was true at push time, and the only non-permanent case where
`available()` is false at reconcile is a cycle whose reconcile ran before the bridge became ready (reconcile runs before
the readiness gate, `syncProtocolStore.ets:308-309`) — those entries stay one cycle and are pruned by the next one. The
deliberate unbounded part is the **no-TTL** design:
entries never expire and are only removed by proof (`model/promptJournal.ts:42`), which is documented at
`chatPromptStore.ets:439-440` and `syncProtocolStore.ets:392-394`. Before the fix, the same entries were retained in the
same cases (the per-entry `showMain` error was caught as "cannot prove"), so this is not a new leak; it is the old
fail-safe with the 10 s × N cost removed.

**(4) `journalWarn` as a boolean fact — can the typed reason leak into UI/logs? — No.** The page reads `outcome.journal`
into a local and reduces it to `length > 0` (`ChatDetail.ets:516-517`); `sendFailure` only ever receives
`outcome.reason` (and the store's typed failures); no `console.*` / `hilog.*` exists in the five modules (grep: one hit,
a comment at `chatComposer.ts:4`); the frozen sentence is the only thing rendered (`ChatComposer.ets:176`), pinned by
CDA-12(d9) `assert.equal(/this\.journalWarn = outcome\.journal/.test(sendNow), false)` and by CC-04's byte-equality.
Residual behaviour I checked (not a defect): the warning is per-attempt — it is reset at the start of the next send
(`:494`), so if that next attempt fails *before* writing, the previous message's still-true warning disappears. No
false statement is made (nothing claims the earlier message is safe), and the failure requires two independent faults
(journal append broken, then a write failure), so I did not raise it.

**(5) Can each new pin actually fail? — Yes; every named mutation goes red.** I rebuilt the pins in-process against
in-memory copies of the reviewed sources (`pin-mutations.out`), baseline clean, then per pin:

| Pin | Mutation that makes it red |
| --- | --- |
| CDA-12(a) capture | delete `const sent: string = this.draft;` |
| CDA-12(a) send arg | `send(this.chatId, sent)` → `send(this.chatId, this.draft)` |
| CDA-12(a) bubble | `next.push(sent)` → `next.push(this.draft)` (reds **both** the positive and the negative pin) |
| CDA-12(b) clear | unwrap the `if (this.draft === sent)` and clear unconditionally |
| CDA-12(c) lock | `.enabled(!this.busy)` → `.enabled(true)` |
| CDA-12(d1)–(d4) | remove `@Prop warningText`; delete the warning `if` block (order pins + text/colour pins); `Text(this.warningText)` → `failureText`; `app.color.warning` → `app.color.danger` |
| CDA-12(d5)–(d10) | remove `@State journalWarn`; remove the per-attempt reset; `outcome.journal` → `outcome.reason`; `COMPOSER_JOURNAL_WARN` → a literal; `this.journalWarn = outcome.journal;`; remove `warningText: this.journalWarn,` |
| CDA-12(e) | delete the `refreshPendingCount()` call in `onPageShow`; add a second `onPageShow(): void` (the whole-file count pin fails) |
| CDA-12(f) | remove the `available()` gate (use `showMain` directly); `return ''` → `return null as unknown as string`; restore the old 「两者都不需要网络」 sentences / drop the cost sentences |
| CC-04 | trailing space; 「可能丢这一条」 → 「已经送达」; append the write-failed sentence; drop the final 。; drop the 「消息已经写进本机仓库」 fact |
| CC-40 | put 「已送达」 into the warning (banned-word sweep reds); leave the warning out of the scanned array (the explicit `includes` pin reds) |

Result: `CDA12_MUTANTS_RED=21/21`, `CC04_MUTANTS_RED=5/5`, `CC40_MUTANTS_RED=2/2`, `BASELINE_FAILED=0`. The one nuance
worth knowing: the textual pins are **structural** (regex/slice), so a semantically different implementation that keeps
the same statements would pass — that is the same limit round 1 recorded for every `.ets` pin.

**(6) Do the corrected `prompts.ts` sentences match the code exactly? — Yes, re-run on the rebuilt `dist` (§R2-1 G8).**
The comment says the framing gate does not enforce key order; a reordered line is canonical *for itself* and accepted by
**both** ends; the five-key **set** still holds; the write contract order is unchanged. My probe against the committed
`dist/chats/prompts.js` (19,013 B) and the fresh app `.build`: 14/14 cases agree between the two ends, both accept two
different key orders, both reject six keys / four keys / duplicate key / missing or extra LF / CRLF / leading or internal
space / `createdAt:0` / `origin:'pc'` / NUL; and the two writers emit **byte-identical** lines with keys in
`id,sessionId,text,createdAt,origin` order (`chatPrompt.ts:272-279` vs `prompts.ts:282-290`). The key-set sentence is
exactly what `prompts.ts:249-253` does (`length === 5` + every expected key present).

**(7) Is anything in round 1's §8 list still open or only partially closed? — No.** See §R2-2: all six findings are
closed in code (four with code changes, two comment-only), and the only residual is the docs-lane citation in §R2-6.

### R2-4 New findings

**No P0, no P1, no P2, and no P3.** I attacked the new shapes directly: the capture/clear path (§R2-3(1)), the
`''`-as-"cannot prove" mapping at every caller (§R2-3(2)), the `available()` gate's worst case (§R2-3(3)), the typed
reason's escape routes (§R2-3(4)), every new pin's mutation (§R2-3(5)), the corrected plugin sentences (§R2-3(6)) and
the build/artifact chain (§R2-1 G11). I found no new false statement and no new loss window.

Two **notes** (facts, deliberately not severities — neither changes behaviour nor makes a false claim):

* **N1 (P3-4 wording scope).** `services/promptJournalStore.ets:379-383` now correctly says there is no rollback, but its
  rationale 「**为什么不删**：这份文件就是整个待恢复记录」 reads as a helper-level rule while `writeTextAtomic` is also
  the writer for **message** files (`restoreOne` → `:335`). At that call site deleting the mismatched file would be safe
  (the journal still has the entry) and is what `chatPromptStore.writePromptFile:257-258` does. Consequence is bounded
  and self-healing (next `reconcile()` rewrites the file; in between, the PC can report `E_PROMPT_INVALID` on its
  panel). Suggested one-clause fix when the file is next touched: 「append / prune 这两处才成立，恢复写消息文件时不成立」.
  Not counted because the behaviour sentence itself is true and the paragraph that follows already names the distinction.
* **N2 (stale test title).** `chatComposer.test.mjs:305` still says 「十句冻结文案」 while the scanned set now holds
  **eleven** frozen sentences (the ten + `COMPOSER_JOURNAL_WARN`, added at `:313`). The **assertion** is stronger than
  the title, so nothing is under-tested; only the title's count is stale.

### R2-5 Ledger / weakened-deleted check

| Measure | HEAD `48fc1b5` | Worktree r1 | Worktree r2 | Δ r1→r2 |
| --- | --- | --- | --- | --- |
| app `assert.` | 16,290 | 16,715 | **16,755** | +40 |
| app `test(` | 3,604 | 3,670 | **3,672** | +2 |
| app files | 176 tracked | 179 | 179 | 0 |
| `chatDemoAlign` | 100 / 11 | 174 / 11 | **206 / 12** | +32 / +1 (CDA-12) |
| `chatComposer.test` | — (new) | 95 / 21 | **103 / 22** | +8 / +1 (CC-04) |
| plugin `assert.` / `test(` | 7,652 / 1,187 | 7,652 / 1,187 | **7,652 / 1,187** | 0 / 0 |

**`weakened 0 / deleted 0`** beyond round 1's named CDA-07 replacement (which is unchanged in this round: CDA-07 keeps
its id and its two original bans, and the file's totals only grew, 100 → 206 asserts and 11 → 12 cases). Evidence: (a) the full `git diff -U0` of
`chatDemoAlign.test.mjs` against HEAD removes exactly the **six** assert lines round 1 classified (two message-only
rewords whose assertions still exist with the same regexes — now `:382-383`; one loop-message reword; the two
`TextInput`/`TextArea` bans retained **verbatim** at `:495-496`; the page-wide 「发送」 ban that CDA-07 replaced by name);
(b) CDA-07's round-1 pin list is still present verbatim (`:493-571`); (c) the r1→r2 deltas are exactly the two new
cases, per both my ledger and the fix lane's pre-fix per-file counts. **Honest limit:** no byte snapshot of the round-1
test file exists anywhere (round 1 kept only its ledger/count captures), so "no line was removed *between r1 and r2*"
rests on these three independent counts/checks rather than on a file-to-file diff.

### R2-6 Rule 9 and artifacts (verified, not re-run)

Verified — not re-run — against `build-20261206-144350.log`, the HAP and the `modules.abc` I extracted myself: sizes,
mtimes, the single EXECUTED `CompileArkTS` (1 min 37 s 988 ms), `UP-TO-DATE … CompileArkTS` = 0, `\bERROR\b` = 0,
`BUILD SUCCESSFUL in 2 min 19 s 332 ms`, 23 executed / 19 up-to-date, HAP 6,380,217 B / `3FEC1E5B…AD17`, abc 3,672,428 B
/ `C0DD8B97…6449`, and the five string counts (incl. `已送达` = 0, `发送成功` = 0) all match the brief's numbers exactly
(§R2-1 G11). The build was **not** re-run by me; whether hvigor packaged exactly this tree is `unverified` beyond the
mtime/byte evidence.

**Docs delta (one line, `docs/**` out of scope, docs lane owns it):** the worktree docs still cite the **superseded**
`build-20261206-140645.log` in `docs/CHAT-SEND-PATH.md:180`, `docs/ROADMAP.md:848` and `docs/VERIFICATION.md:3480`;
`docs/MODULES.md:1942` already labels `build-20261206-144350.log` as the final log and `140645` as superseded. I also
re-checked the committed statement round 1 flagged: HEAD's `docs/MODULES.md` b50 row still contains the false parenthesis
「`JSON.stringify` 的键序跟随解析顺序，因此重排会自然落到「不等于」」; the worktree copy is corrected, and the code agrees
with the correction — so no *committed* doc contradicts the code in a way I had to flag as a code finding.

### R2-7 What remains `unverified`

* **Device / app runtime — `unverified`.** Nothing installed, no `hdc`, no session created. The tablet still runs the
  **b48** build (abc 3,576,232 B); the reviewed artifact (abc 3,672,428 B) is **not** installed.
* **The `.ets` runtime behaviour — `unverified` by construction.** `chatPromptStore.send()`, `writePromptFile`,
  `reconcile()`, `available()`, `promptJournalStore.reconcile()` and the page's `@State` / `@Prop` / `@Watch` chain are
  verified as source text + the merged ArkTS build only; the Node suites pin their **source shape**, not their execution.
* **A real push rejection followed by `resetHardOrigin` — not exercised.** The restore path is code + pins + the app
  suite; no real remote rejected a push in this round.
* **The on-device look of the locked input and the warning row — `unverified`.** Whether `.enabled(false)` visibly greys
  the `TextArea`, whether the warning row fits (3 lines, ellipsis) under the failure row, and the warning colour's
  contrast are compile-time facts only.
* **The `showMain` lag — `unverified`.** That `origin/main` is only refreshed by a fetch (so the count is a pessimistic
  bound) is read from the port (`gitRunner.ets:110-118`), not measured on a device.
* **The import cycle's runtime order — `unverified`.** `syncProtocolStore ⇄ chatPromptStore` still only crosses inside
  function bodies; I reasoned it safe and the build accepted it, but module evaluation order was not observed.
* **A pushed-but-not-yet-fetched entry stays pending by design — `unverified`.** The over-report follows from the
  prune criterion; no device measured it.
* **The round-1→r2 "no line removed" claim — bounded by §R2-5's honest limit** (no round-1 file snapshot).
* **The Rule 9 build was not re-run**, and the docs lane's prose is out of scope beyond the two facts in §R2-6.

### R2-8 Updated verdict

**`freeze — P0 0 / P1 0 / P2 0 / P3 0`.** All six round-1 findings are **CLOSED** (P2-1, P3-1, P3-2, P3-5 in code;
P3-3 and P3-4 comment-only as agreed), each with pins I re-ran and mutated red, and `dist` is fresh. **`weakened 0 /
deleted 0`** beyond the named CDA-07 replacement. The two notes in §R2-4 are wording/test-title facts, not defects; I do
not ask for a fix before the Lead commits `mod-app-chat-composer`. Everything the tablet or a live host would have to
prove stays `unverified` (§R2-7), and the docs lane still owes the three superseded-log citations (§R2-6).
