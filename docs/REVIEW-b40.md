# b40 review — mod-chat-declaration

Reviewer: `reviewer-b40` (route `dsh-opencode-go` / `deepseek-v4.1-flash` / high). Read-only: I wrote no file
except this one. Turn 1 is the **premises audit**; the implementation is live (at 22:27 `git status` showed
`M` `ChatCreateSheet.ets`, `chatList.ts`, `chatStore.ets`, `sync/cycle.ts` and `??` `model/chatDeclaration.ts`,
`services/chatDeclarationStore.ets`, `packages/dsh-dots/src/chats/{declarations,adopt}.ts`), so no diff is
reviewed here and line numbers of edited files may shift by a few lines. Bases: repo HEAD `c30208c`, `.tmp/b40/DESIGN.md`,
`.tmp/b39/recon/{sc-readme.md,sc-index.js}` (both **UTF-16LE** — `read` reports "binary"; decode with
`[Text.Encoding]::Unicode`), `docs/CHAT-DECLARATION.md`, `项目理解.md` §3/§4.0e.

## 0. Premises audit (turn 1)

### 0.1 Verdict table

| # | Claim (DESIGN) | Verdict | Anchor |
|---|---|---|---|
| a | `create({sessionId,agentPreset})` reuses a blank named session and returns "the Session actually used"; a started/owned named session yields a *different* id | **VERIFIED** (quote elides two reuse conditions; the preset check the response affords is dropped) | `sc-readme.md:50`; `sc-index.js:229-232,321-371,724-755` |
| b | The tablet's cycle protects git-dirty paths from the fast-forward, so an appended index line is committed without the desktop's newer line and pushed → **E is deleted** | **REFUTED** (mechanism inverted: `chats/index.jsonl` is the one path the bridge deliberately does *not* protect, so the tablet's own line is reverted and E survives) | `git-bridge.js:773-774,790-795,2794-2808`; `fastForwardWorktree.test.mjs:364-380` (FF-12) |
| c | `isValidChatIndexLine()` accepts a normal line only with exactly the 5 fields; `writeChatExportPayloads()` then returns `ok:false, reason:'index-schema-rejected'` and export stops every cycle | **VERIFIED** (with two material caveats: any line with an `op` key passes, and the early return skips the gate on cycles with nothing to export) | `exportChats.ts:502-514,678,684-685`; `cycle.ts:1844-1864` |
| d | The `tab-<16 hex>` namespace is necessary because adoption calls `rename`, so a declaration naming an existing session id would rename somebody else's session | **VERIFIED as a boundary, but the stated exploit is narrower than claimed** (only a *blank*, same-cwd session reaches `rename`; a started one gets a minted id) | `sc-index.js:349,358,792-805,4119-4124` |

### 0.2 (a) The installed session-controller contract — VERIFIED

`sc-readme.md:50` does contain the quoted sentences verbatim, and `sc-index.js` matches them:

* `createSession` runs `inOrder(named, …)` for a named id (`:229-232`, claim serialization `:311-320`) and
  `claim()` returns "the reused Session, a new Session under `sessionId` when none is stored, or a new Session
  under a minted identity" (`:321-336`).
* Reuse is exactly "blank": `reusable = request.reusable(sessionId) && !observed.events.some(e => e.type === 'turn/start')`
  (`:349`), live path `isBlank` (`:374`); otherwise `createMinted(...)` (`:358`) → `session-<uuid>` (`:414-416`).
* The response is `{sessionId: created.agent.id, agentPreset?}` (`:743,752-755`) — i.e. the session actually used.
  So §2's third mechanism (id mismatch ⇒ refuse) is sound, and a started/owned named session really does produce
  a different id rather than an error.

Two conditions the §2 blockquote cuts out, both load-bearing:

1. `:327`/`:348` compare `header.cwd !== request.cwd` and throw `ApiSessionCwdConflict` → `session/conflict`
   (`:1081`). The plugin's port passes no `cwd`, so the controller substitutes `defaultCwd` (`:731`). Reuse of a
   previously-created adoption therefore depends on the host default project directory *not changing between
   cycles*; if it does, the same declaration turns into a permanent `E_SESSION_ID_CONFLICT`, not a reuse.
2. Every response reports the preset it left running (`:752-755`; readme:50). The design checks only the id. A
   reused blank session whose preset cannot be changed throws `agent-preset/locked` → `reuseLive` returns
   `undefined` (`:380-385`) and the caller mints a new id — fine — but when `presets.select` succeeds the session
   runs `kind`'s preset and *that* is never verified. Also `agent-preset/conflict` (`:1077`) is a real create
   failure absent from the frozen table, so it would land in `E_SESSION_CREATE_FAILED`, which §4 classifies as
   **systemic** — one bad preset result would short-circuit adoption for every remaining declaration.

### 0.3 (b) The loss mechanism — REFUTED

`protectPathsFromJson` (`git-bridge.js:764-798`) keeps only `timeline/**` and `chat-requests/cr-<16hex>.json`;
the comment at `:773-774` says outright that `chats/index.jsonl` is **not** protected ("它们没有 union，「保护」等于
让下一轮提交把电脑导出的旧字节再推上去。`chats/index.jsonl` 尤其如此"). The `fastForward` checkout list is
`changed(before..target) ∪ staleIndex` minus that filtered protect list (`:2794-2804`), force-checked-out at
`:2808`. So when the desktop pushed its line E, `chats/index.jsonl` *is* in the list and *is* overwritten.

The consequence in the shipped bridge is the opposite of §0.1: the tablet's uncommitted append is reverted to the
remote bytes and the following `git.add` stages an E-only file — **E survives, the tablet's own line is lost**.
`FF-12` already pins this class: a staged, non-outbox path is reverted by the worktree alignment and never
replayed ("`chats/index.jsonl` **没有** outbox 意图，被回退后不会自动回来", `fastForwardWorktree.test.mjs:364-380`).
The only state that leaves a stale index (`protectIsUnsafe` → skip, `:2764-2767`) does not produce the claimed
result either: HEAD stays behind, the tablet's commit's parent is the old tip, push is rejected, `resetHardOrigin`
discards the local commit (`syncCycle.ts:900-908`) — E is still on the branch.

So no path deletes E by that mechanism. **T-B40-2 as specified cannot pass** ("assert the committed
`chats/index.jsonl` no longer contains E"); it would pass only if someone added `index.jsonl` to
`protectPathsFromJson`, which `:773-774` forbids for a good reason. The *decision* in §0 remains right — a
declaration line in that file is unsafe — but for the writer-side reason (its own line is silently reverted) and
for (c), not the stated one.

### 0.4 (c) The export gate — VERIFIED, with two caveats

`isValidChatIndexLine` (`exportChats.ts:502-514`) returns true when `record.op !== undefined` (`:507`) and
otherwise requires `keys.length === INDEX_FIELDS.length` with every field present (`:509-510`), i.e. exactly
`id,title,updatedAt,messageCount,sha256`. A literal §3 declaration line (7 fields, no `op`) fails.

`writeChatExportPayloads` (`:671-731`) reads the whole index and returns `{ok:false, reason:'index-schema-rejected'}`
on any bad non-empty line (`:683-686`). Caveats: (i) `:678` returns early when `exports.length === 0`, so the gate
does not fire on a cycle with nothing to publish — "stops every cycle" is really "stops every cycle with an export
candidate"; (ii) the `op` escape hatch means the gate is "exactly five fields **or** any object carrying `op`",
not the shape-free strictness §0.2 asserts.

The consequence is stronger than the design claims: `cycle.ts:1858-1864` converts any non-empty export reason into
`failure('E_CHAT_EXPORT', …)`, and that path is documented as "失败即 typed 终态、零提交零推送" (`:1841`) — the
**whole** cycle stops, timeline included, not just the export. `readChatIndex().exported = folded.entries.length`
(`:429`) → `chatExportStatus` (`index.ts:111-121`) is consistent with §0.3's ledger-lie argument.

### 0.5 (d) The namespace — necessary, but not for the reason given

`rename` is real and is the last adoption step (`sc-index.js:792-805`, Remote `:4119-4124`), and it resolves/resumes
the target session first. But `create` returns the *named* id only when the session is reusable — blank, same cwd,
unarchived, not owned (`:327,349,374,738`). A started session yields a minted `session-<uuid>` (`:358,414-416`), and
the design's own id check then refuses. So "a declaration naming an existing session id renames somebody else's
session" holds only for a **blank** session in the host default cwd whose id `hasLocalSession` fails to see — a
narrow, fragile chain, not the boundary the document describes.

The namespace is still necessary for a better reason: the id is a host session identity (`create({sessionId})` →
`agents.create`, `:417-431`) *and* a repo path component (`chat-declarations/<id>.json`, `chats/<id>/…`). An
unconstrained id is identity/path injection into both. Keep the pattern; restate the justification, and keep the
"refuse if a local session exists" check as the second line.

### 0.6 §4's `isConfinedSyncPath` claim — REFUTED as "must accept … or a tablet commit reads as not ours"

`isConfinedSyncPath` (`cycle.ts:322-324`) feeds `pathPredicateOf` → `isOursCommit` (`:363-371`). But `isOursCommit`
also requires `isV2CommitSubject` and `hasV2Trailer(body, instanceId)` (`:238-250`), and the tablet commits with
`git commit -m '[v2] sync <n> days'` and **no body trailer** (`syncProtocolStore.ets:655-663`). A tablet commit can
therefore never be "ours", whatever paths it carries. Nor can it be a *leading* commit on the desktop at all:
`pendingIsOurs` requires `behind === 0 && ahead > 0` (`:1122-1126`) and only runs after a failed push, and tablet
commits arrive by fetch (HEAD becomes behind, never ahead). Today the change is **inert**; if kept it needs a test
that fails without it, otherwise it just widens an ownership predicate for a path the plugin never writes. What is
actually load-bearing is the pair of *tablet* gates (`syncUploadScope.ts:55-62`, `git-bridge.js:2861-2869`), and
they must change together (see P8).

### 0.7 Is the §0 deviation from `docs/CHAT-DECLARATION.md` §3 justified?

**Yes — the conclusion, not the proof.** Two independent facts kill the literal §3 shape and both survive the
correction of (b): the index has a whole-cycle gate (c, `exportChats.ts:684` + `cycle.ts:1858-1864`), and the
worktree alignment silently reverts an uncommitted non-outbox path (FF-12). A separate file needs no union engine,
no line-level merge, and cannot overwrite another writer's bytes. But §0.1 is *rationalisation-shaped*: it states
a mechanism the code explicitly prevents (b), and (d) is over-claimed. Restate §0.1 as "the declaration's own
bytes are silently reverted when the desktop advances the index (FF-12), and the index rejects unknown shapes
with a whole-cycle stop (c)"; drop "E is deleted"; re-specify T-B40-2 to the real direction. Also update
`docs/CHAT-DECLARATION.md` §3 so the repo does not hold two conflicting "approved" designs.

### 0.8 Red team — how one-file-per-fact can still lose/duplicate data, wedge a cycle, or lie

1. **R1 (data loss, silent).** Push rejected → `resetHardOrigin()` (`syncCycle.ts:900-908`) resets the branch to
   `origin/main`; only *outbox* intents are replayed, and a declaration is not an outbox intent. The file was
   committed in the discarded commit, so the reset removes it from the worktree. `declare()` returned `ok:true`,
   the row appeared, and then the fact is gone — no code anywhere replays it. (Deletion behaviour inferred from
   git semantics + FF-12's analogue; see 0.9.)
   — **2026-12-03 (turn 2): FIXED IN THE DIFF.** `services/declarationJournalStore.ets` keeps the same four
   facts in `<filesDir>/chat-declarations-pending.json` (outside `git-repo/`, written inside the commit lock,
   reconciled as the first statement of `runConfiguredCycle`); DJX-10/10b/10c delete the file and prove the
   restore is byte-identical. Residual: the composed device path is `unverified` (§1, F-P3-3 covers the
   unrecoverable half).
2. **R2 (data loss, transcript).** Adoption's only guard is `hasLocalSession` (local sessions root). If that root
   is lost (profile reinstall, `DSH_HOME` change) or a *second* desktop pulls the transcript without a local
   session, `create({sessionId:'tab-…'})` succeeds, the exporter sees a new sha and rewrites
   `chats/<id>/session.jsonl` to a header-only payload (`exportChats.ts:466-478,702`) — the published transcript
   is replaced by an empty one. The design must also refuse to adopt when the repo already has
   `chats/index.jsonl`/`chats/<id>/` for that id.
   — **2026-12-03 (turn 2): FIXED IN THE DIFF.** `adopt.ts:305-319` (`isPublished`) refuses to adopt when
   `chats/index.jsonl` has the id or `chats/<id>/session.jsonl` exists, and it runs *before* `hasLocalSession`
   (ADP-19/ADP-20). The phase also runs after pull/fast-forward, so the worktree index is current when it reads.
3. **R3 (duplicate).** No dedupe, no cancel: a double-tap mints two ids and materialises two sessions; a mis-tap
   is permanent (deleting the file would be a second writer; the design deletes the cancel affordance and the
   5-pending quota and replaces them with nothing).
4. **R4 (wedge, cost).** Per-id causes are deliberately *not* systemic, so a permanently conflicting declaration is
   re-attempted every cycle, one host call each, forever; with N bad files the panel pays N calls/cycle and
   `state.json` keeps only the last `{code,at}`.
5. **R5 (dishonest panel).** One `lastCode` for the whole cycle: three declarations failing for three reasons
   render one line. "Bucketed code" is one bucket.
6. **R6 (title loss).** `rename` failure is only a note; the later export replaces the declared row with
   `meta.title` from an untitled session, so the user's title silently disappears.
7. **R7 (noise).** A crash between tmp write and rename leaves `<id>.json.tmp-<ts>`; if readdir counts it, the panel
   shows `E_DECLARATION_INVALID` forever for a harmless artifact, and it is one `add -A` away from repo litter.
8. **R8 (wedge).** `syncUploadScope` and `git-bridge.addCommit` must accept the identical literal shape; skew means
   every cycle throws `E_GIT: v2 提交路径越界` and timeline sync dies while the file stays dirty.
9. **R9 (lie).** "已写进共享仓库" is false at tap time (worktree only, push not attempted) and is refuted outright by R1.
10. **R10 (lie).** "电脑下次同步会建好这个会话" is a promise the desktop may already have refused (`E_SESSION_ID_CONFLICT`,
    preset missing) — the same PC-decides framing requirement 3 removes, merely inverted.
11. **R11 (lie).** Adoption creates a blank session; it exports as a 1-line payload with `messageCount: 0`, so the
    declared row is replaced by an empty chat with no explanation. `ChatDetail` must say so **and must not accept
    typed input** for a row whose transcript has not arrived (nothing in §5 says this).
12. **R12 (lie).** Declared rows use `createdAt`, exported rows use `updatedAt = export time`: the row's timestamp
    changes when the transcript lands, and an old declaration resurfaces at the top of the list.
13. **R13 (growth).** Declarations are never removed and never pruned; every desktop cycle scans the whole
    directory forever, linear in the number of chats ever declared.
14. **R14 (lie, transient).** `declare()` does not take `gitCommitLock` (unlike `chatHide`): a cycle whose stage
    list was snapshotted before the write can report "已同步" while the file is not in the commit.
15. **R15 (wrong mode).** A reused blank session can come back on a preset the declaration did not name
    (`agent-preset/locked` at `sc-index.js:383`); the response carries `agentPreset` and the design ignores it, so
    `kind: dots` can be adopted as a `chat` session.

### 0.9 Not proven here (do not upgrade these to facts)

* A literal `tab-<16hex>` id is accepted, persisted and exported by the real host. `sc-readme.md:50` says a
  `sessionId` with no stored session "becomes the new Session's identity", but b39 exercised only a fake id up to
  preset resolution (`项目理解.md` §4.0e). Needs a throwaway `DSH_HOME` probe.
  — **2026-12-03 (turn 2): RESOLVED.** `.tmp/b40/probe/RESULT.md` §1/§5: `tab-0123456789abcdef` came back
  literally and `sessions/<key>/tab-…/session.v4.jsonl.zstd` carries a readable header. Same-process retry was a
  reuse (one dir per id); a *different* preset on the same id switched in place (header keeps the creation-time
  preset). Cross-process re-adoption and the started-session branch are still `unverified` (RESULT §8).
* Whether a created-but-never-prompted session writes `session.v4.jsonl.zstd`, i.e. whether `listLocalSessions`
  sees it next cycle (`readSessions.ts:189-209`). If not, `adopted` grows every cycle and `skipped` never fires.
  — **2026-12-03 (turn 2): RESOLVED.** Probe M5: directory name = the literal id, canonical file name, header
  present; `readSessions.ts:189-209` therefore lists it and `hasLocalSession` sees it on the next cycle.
* Whether isomorphic-git's `checkout` deletes a worktree file that exists only in the discarded commit (R1) —
  inferred, not executed. FF-12 proves the same checkout reverts tracked content.
  — **2026-12-03 (turn 2): MOOT for the declaration path (still unverified as a mechanism).** The lane added a
  device-local journal (`services/declarationJournalStore.ets`) that restores a declaration after a rejected push
  (`resetHardOrigin`), and `declarationJournalReconcile.test.mjs` DJX-10 exercises the restore; the composed
  "push rejected on a real device → reset → next cycle restores" chain remains `unverified`
  (`docs/VERIFICATION.md` §15.26.5 item 6).
* Exact whole-cycle stop counts under the live edit of `cycle.ts`.

### 0.10 Pre-conditions the implementation must satisfy (turn 2 is mechanical against these)

1. `sc-readme.md:50` is quoted with the cwd/workspace/owner conditions (or explicitly marked elided); the code
   comment cites `dsh-api-session-controller/README.md:50`.
2. Adoption passes **no** `cwd`/`workspaceId` (`sc-index.js:725,731` stays the only cwd source) and a test pins
   that a `session/conflict` result is reported, not retried with a minted id.
3. The response's `agentPreset` is compared with `presetOfKind(kind)`; mismatch ⇒ typed failure, and a test pins
   that a reused session on another preset is not reported as `adopted` (R15).
4. Every create error code the controller can raise (`session/conflict`, `session/agent-busy`,
   `agent-preset/{not-found,invalid,conflict}`, `gateway/internal`, `workspace/not-found`,
   `session/workspace-attach-failed`) maps to exactly one row of the frozen table or to the documented fallback —
   and `agent-preset/conflict` is *not* left in the systemic bucket by accident.
5. A probe on a throwaway `DSH_HOME` (deleted afterwards) creates `create({sessionId:'tab-0123456789abcdef',
   agentPreset:'chat'})` and shows the literal id back, and a second run reports `skipped`.
6. Adoption refuses to create when the repo already has an index entry or `chats/<id>/` payload for that id
   (R2), with a distinct code, and a test pins that `chats/<id>/session.jsonl` is byte-unchanged.
7. `E_SESSION_ID_TAKEN` (different returned id) is asserted with **zero** `rename` calls.
8. `isConfinedSyncPath('chat-declarations/tab-…json')` is either unchanged (preferred: see 0.6) or changed with a
   test that fails without the change; removing `isConfinedChatAckPath` must not break `isOursCommit` for any
   commit the plugin still makes (e.g. deletion of legacy `chat-requests/*`).
9. `protectPathsFromJson` is **not** widened to `chats/index.jsonl`; a FF-harness test proves an uncommitted
   `chat-declarations/<id>.json` survives `fastForward(protect=…)` and `alignWorktree(protect=…)` byte-identically.
10. `syncUploadScope.isChatDeclarationUploadPath` and `git-bridge.addCommit` accept the identical literal shape in
    the same commit, and a test proves a cycle whose only dirty path is a declaration ends `ok:true` (no
    `E_GIT` path rejection, R8).
11. A test proves a declaration file survives a push rejection + `resetHardOrigin` (or is replayed from the
    outbox); if it does not survive today, the design must add the outbox/replay or refuse the reset (R1).
12. A permanently failing declaration (per-id cause) is attempted a bounded number of times or its failure is
    latched; a test with N failing files pins the per-cycle host-call count (R4).
13. `state.json`/panel keep **per-cause** information (or a count per cause), not a single `lastCode` (R5); a test
    asserts two different failing declarations produce two distinguishable facts.
14. A stray `chat-declarations/<id>.json.tmp-<ts>` is ignored silently and does not raise `E_DECLARATION_INVALID`
    (R7); the store removes its own tmp file on the failure path.
15. `parseDeclaration` rejects: extra key, missing key, wrong `kind`, `title` with CR/LF, 0/81 chars, non-integer
    or negative `createdAt`, `origin≠'tablet'`, `messageCount≠0`, `sha256≠''`, id outside `^tab-[0-9a-f]{16}$`
    (uppercase, 15/17 hex, `../x`, `session-…`) — one negative test each, all refusing **before** any host call.
16. The adoption phase imports no `node:` module and calls no write API; a static test asserts `paths` is empty and
    `writeFile|appendFile|mkdir` do not appear in `adopt.ts`/`declarations.ts`.
17. `CycleResult.chatAdopt` is present on **every** return path that already carries `chatCreate` (there are many
    `failure(...)` call sites); a test or static check enumerates them.
18. The tablet's user-visible strings do not assert what has not happened: `DECLARED_DETAIL` may not say
    "已写进共享仓库" before a successful push (R9, R10).
19. `ChatDetail` rejects input for a declared row with no transcript and renders the existing "not synced yet"
    wording (R11); a test/static check pins both.
20. T-B40-2 is re-specified to the real mechanism (the tablet's own append is reverted, E survives) or replaced by
    an FF-12-style pin; the current wording must not be implemented as-is.
21. `docs/CHAT-DECLARATION.md` §3 is amended to record the §0 deviation, so the repo holds one design, not two.
22. The report lists every deleted test by name and gives strengthened / equivalent / weakened / deleted counts,
    with the last two at 0.

## 1. Implementation review (turn 2)

### 1.0 What I re-derived myself

Diff: `git status --porcelain` at HEAD `c30208c` — 62 tracked files changed, 29 untracked (4 new `.ets`/`.ts` models
+ 4 new app tests + 2 new plugin tests + `docs/REVIEW-b40.md`). I read every production hunk rather than the lanes'
reports, re-read `.tmp/b40/probe/RESULT.md`, and re-ran the gates:

| Gate | My run | Designer's claim | Agree |
|---|---|---|---|
| `node --test "apps/arkui-schedule/tools/test/*.test.mjs"` | **3,669 / 513 suites / 0 fail / 0 skip**, exit 0 (run **alone**; a parallel run with the plugin suite fails `exportJson.test.mjs:273` on a shared `.tmp` capture — sequencing matters) | same | yes |
| `node --test "test/*.test.mjs"` (cwd `packages/dsh-dots`) | **1,232 / 1,230 pass / 0 fail / 2 skip**, exit 0 | same | yes |
| `tsc -p apps/arkui-schedule/tools/tsconfig.json` | exit 0 | exit 0 | yes |
| `validate-app.mjs` | 8/8 (70/677/934/12/2) | 8/8 | yes |
| `overlay.mjs status` | `applied=false` / `orphans=0` | same | yes |
| `assert.` counts | app 15,512 → **15,816**; plugin 7,184 → **7,149** | same | yes; plugin arithmetic reconciles: −284 (deleted with subject) +247 (two new files) +2 (other edits) |

I did not re-run `build-harmony.ps1` or `scripts/build.mjs` (both would rewrite build products under review); the
green `build-20261203-233443.log` numbers are consistent with a real EXECUTED `CompileArkTS`, and the two red logs
are exactly the two one-line integration repairs the designer described (`chatStore.ets:36` stray `*/` — the block
comment at 20-40 is now well-formed; `chatDeclarationStore.ets:55` now imports `bridgeGitRunner`).

### 1.1 P1–P22, mechanically

Legend: **V** = verified (file:line), **P** = partial, **N** = not met.

| # | Verdict | Evidence |
|---|---|---|
| P1 | **V** | `adopt.ts:12-17` paraphrases the full reuse conditions (blank + same cwd + not written by another owner) and cites `README.md:50` without faking a verbatim quote; no misquote remains in shipped code. DESIGN.md itself still carries the elided quote but it is a frozen input, not a deliverable. |
| P2 | **V** | `adopt.ts:325-327` passes exactly `{sessionId, agentPreset}` (comment: no cwd/workspaceId); `session/conflict` → `E_SESSION_ID_CONFLICT` (`:202`) is per-id, not retried with a minted id (ADP-11, ADP-12). |
| P3 | **V** | returned `agentPreset` compared only when reported (`adopt.ts:337-341`), mismatch ⇒ no rename (ADP-08); absent preset ⇒ not a failure (ADP-09). |
| P4 | **V** | `adoptCodeOfHostError` (`:195-207`) maps `agent-preset/{not-found,invalid,conflict}`, `gateway/internal`, `session/conflict`, `session/agent-busy`, frozen-code passthrough, else the documented `E_SESSION_CREATE_FAILED` fallback; `agent-preset/conflict` is deliberately **per-id** (`:200`, ADP-12). |
| P5 | **V** | probe RESULT §1/§2/§5 (read, not re-executed): literal id honoured, one dir per id, retry = reuse, header readable. Cross-process reuse stays `unverified` and is labelled so. |
| P6 | **V** | `isPublished` = index id ∪ `chats/<id>/session.jsonl` (`adopt.ts:305-319`, `:385`), checked before `hasLocalSession`, zero byte written (ADP-19/20 snapshot the tree). |
| P7 | **V** | `adopt.ts:334-336` returns `ID_TAKEN` before any rename; ADP-07 asserts `rename` was never called. |
| P8 | **V** | `isConfinedSyncPath` = `chats/index.jsonl` ∪ `timeline/**` only (`cycle.ts:313-325`); ADP-35 pins accept/reject including `chat-declarations/<id>.json` ⇒ false; `docs/CHAT-DECLARATION.md` §3.3 records why. |
| P9 | **P** | `chats/index.jsonl` still unprotected (`git-bridge.js:773-774`); `chat-declarations/tab-<16hex>.json` added to `protectPathsFromJson` (`:790-795`). T-B40-1 asserts the uncommitted declaration is byte-unchanged across `fastForward`/`alignWorktree` — but that file is untracked and can never enter the `changed`/`stale` list either way, so **no test fails if the whitelist line is removed**. The addition is inert-defensive, not pinned. |
| P10 | **V** | `syncUploadScope` (`:53-62`) and `git-bridge.addCommit` (`:2854-2872`) accept the same literal; WS-03/WS-10/WS-11/PUD-05A/T-B40-3 pin both and reject the residue shapes; a cycle whose only dirty path is a declaration ends `ok` (T-B40-1 step 4). |
| P11 | **P** | journal written inside the commit lock after the terminal read-back (`chatDeclarationStore.ets:231-243`), reconciled as the first statement of `runConfiguredCycle` (`syncProtocolStore.ets:298-304`); DJX-10/10b/10c prove byte-identical restore. The **composed** device chain (push rejection → reset → next cycle restore) is untested and is labelled `unverified` in `VERIFICATION` §15.26.5 item 6. |
| P12 | **V** | per-id latch (`adopt.ts:363-367`, `:438-440`), successful adoptions never latch (ADP-21/22), systemic short-circuit only for the five systemic codes (ADP-10), `declared = adopted+skipped+failed+deferred` pinned (ADP-27). |
| P13 | **V** | `codes` map end-to-end: `adopt.ts:172`, `cycle.ts` view, `bootstrap.adoptCodesOf` whitelist (`:288-302`), `rpc.ts:459-470`, `client.js` one line per code (`chatAdoptLinesOf`), `state.json {code,at,codes}`; ADP-37/38/39 pin it, including "host text never reaches a line". |
| P14 | **V** | non-declaration names in the directory are ignored (not counted, not failed, ADP-18); store tmp is `<id>.json.tmp-<ts>` and is deleted on every failure path (`chatDeclarationStore.ets:416-452`); upload scope and reader both reject it (DCL-31). |
| P15 | **V** | `parseDeclaration` rejects extra/missing keys, every value rule and the id namespace (`declarations.ts:151-181`; CDL-08..10); tablet twin DCL-10..19; both never throw on garbage (CDL-19 / DCL-19). |
| P16 | **P** | zero writes proven behaviourally (directory tree identical, ADP-03; no commit/push, ADP-30) and `declarations.ts` has **no imports at all**. My phrasing ("no `node:` import") was over-strict: `adopt.ts` legitimately imports `node:fs` for reads. |
| P17 | **V** | `CycleResult.chatAdopt` is a **required** field (`cycle.ts:570-583`), `failure()` always sets it (`:1430-1443`), `recoverPendingLocalCommit` sets the empty view, and tsc exit 0 proves every return path compiles; ADP-30/31/32/40 assert the value on success, no-port, export-failure, push-rejection and early-gate paths. |
| P18 | **N** | `DECLARED_DETAIL` ("已写进共享仓库；电脑下次同步会建好这个会话") is shown as the success toast (`Chats.ets:236-240`) immediately after the local write and before any push; the journal makes it durable but not true at that instant. Lead-mandated wording — recorded as an accepted deviation, see F-P2-2. |
| P19 | **V** | `ChatDetail.ets:483-489` renders `DeclaredPending` (title "这个会话的内容还没同步过来" + `DECLARED_DETAIL`), the page has no input/composer at all, and CDU-07/CDU-08 pin both. |
| P20 | **V** | T-B40-2 was re-specified to the real mechanism (`fastForwardWorktree.test.mjs:461-512`: "the tablet's own line is silently reverted, E survives"), matching §0.3; the old wording is gone. |
| P21 | **V** | `docs/CHAT-DECLARATION.md` §3 is now as-built (§3.1–§3.4), §6/§7 record what shipped and the accepted consequences; the refuted mechanism is corrected in §3.3 rather than repeated. |
| P22 | **V** | deleted tests are the five the design named; each is subject-only (chat-requests/ack/request-store); every retarget I diffed kept or strengthened its assertion (WS-01/03/10-13, TK-04, FF-01..13, PUD-05A, ED-03, parity, homeEntries, locale). Counts in 1.4. |

### 1.2 Findings

**F-P2-1 — a transient read error on a declaration file latches `E_DECLARATION_INVALID` for the whole process and
shows a sentence that is false.** `adopt.ts:369-376`: any `readFile` failure returns
`{code: DECLARATION_INVALID, latchKey: id}`; `run()` then puts it in the per-process latch (`:438-440`), and the
panel line is "仓库里有一条读不懂的会话声明，已忽略". Failure scenario: the desktop's cycle reads
`chat-declarations/tab-….json` while the file is momentarily held (Windows AV / another sync client / a git
checkout replacing it) → one failed read ⇒ that declaration makes **no host call on any later cycle until DSH
restarts**, and the user is told the file is unreadable when it is not. The code comment at `:373-374` even claims
"下一轮文件还在就再试一次" — the latch makes that impossible. Verify: stub `readFile` to fail once for that path,
run `run()` twice; today run 2 performs 0 creates and reports the same code. Fix is 2 lines: do not latch a read
error (or give it a distinct non-latching code). Severity P2 (P1 if it reproduces on hardware).

**F-P2-2 — the success copy asserts a fact the code cannot know.** `Chats.ets:236-240` + `model/chatDeclaration.ts:62`:
the toast and the list row say "已写进共享仓库" the moment the worktree file exists. With the journal the fact is
durable and will be pushed eventually, so the sentence is a promise rather than a lie — but it is presented as a
statement of what happened. The Lead mandated the wording, so I do not ask for a code change; the docs must say
plainly that this line describes the *declaration*, not a pushed commit (CHAT-APP §9.4 currently explains the
mechanism but not this limit). Related: F-P2-1 makes the same table produce a second untrue line.

**F-P3-1 — `E_SESSION_ID_TAKEN` leaves an orphan `session-<uuid>` that the exporter will publish.** Answering the
designer's question directly: the id check *does* refuse the rename (`adopt.ts:336`, ADP-07), and the stray session
is **not** prevented from being published — the host minted it, it lives in the sessions root, and the next export
adds `chats/session-<uuid>/{session.jsonl,meta.json}` + an index line with `messageCount 0`, so both devices get an
untitled empty chat. `adopt.ts:393-396` predicts this; no test pins the consequence and the panel line ("该 id 已被
占用，未接管") does not mention it. Reachable when `hasLocalSession` misses a *started* session
(`readSessions.ts:198-204` swallows per-session `stat` errors). Verify on the probe home: create a `tab-…` session,
prompt it once, delete only its directory entry's visibility (e.g. make `stat` fail), re-run adoption, then run the
export.

**F-P3-2 — `ChatDetail` infers "declaration" from the id shape alone.** `ChatDetail.ets:148-152,164`: any
`tab-[0-9a-f]{16}` id whose payload fails to load renders "这个会话的内容还没同步过来", even when no declaration
file exists (stale route, a pruned declaration, a hand-typed route). The page could check for the declaration file
(`chatStore.hasDeclaration`) — it does not. Verify: route to `tab-0000000000000000` with no declaration → the page
claims the content is on its way.

**F-P3-3 — a prune whose deletion commit is rejected leaves a declaration file that nothing will ever prune
again.** `declarationJournalStore.ets:221-233` deletes the file and drops the entry in the same reconcile; if the
cycle's push is then rejected, `resetHardOrigin` restores the file from `origin/main` (`syncCycle.ts:908`) and the
entry is already gone. The file stays in the repo forever, is re-read by every plugin cycle (skipped as published),
and the tablet's prune can never run again because its trigger (the journal entry) was dropped. Failure scenario is
the normal desktop-raced push. Verify: run reconcile on a fixture with `meta.json` present, then `git reset --hard`
to a tree that still has the declaration, and run reconcile again — `pruned` stays 0 and the file survives.

**F-P3-4 — `chatDeclarationStore` claims a page prepares it; no page does.** `chatDeclarationStore.ets:104,125`
repeat chatStore's comment ("页面 `aboutToAppear` 用 `context.filesDir` 预置"), but `chatDeclarationStore.prepare()`
has **zero call sites** (grep over `entry/src/main/ets`) and `isReady()` has none either, so every `declare()` takes
the ambient `getContext()` fallback (`:143`). That fallback is idiomatic in this codebase (configStore, GitSyncService,
syncStatusStore) so I do not call it wrong — but the comment describes a path that never runs, and the store has no
device evidence. Verify: `grep -rn "chatDeclarationStore.prepare" apps/` ⇒ empty.

**F-P3-5 — `isPublished` trusts any JSON line carrying an `id`.** `adopt.ts:288-298` collects `id` from every
parseable object in `chats/index.jsonl` without the five-field gate; one foreign or future line that happens to
carry a declaration id makes that declaration `skipped` **silently** (no code, no panel line) forever. Narrow, but
it is the one path where a declaration can vanish from diagnostics. Verify: append `{"id":"tab-…","x":1}` to the
index → the phase reports `skipped:1`, `codes:{}`, `lastCode:''`.

### 1.3 Assertions weakened or deleted outside the removed protocol's test files

**None.** Every removed assertion line in the ten modified test files is accounted for: WS-01/03/10-13 and PUD-05A
were re-pointed from `chat-requests/cr-*.json` to `chat-declarations/tab-*.json` with the same 12-class rejection
table; TK-04 kept the "preset/declaration check precedes any write" ordering assertion and added
`doesNotMatch(/preset !== 'other'/)`; FF-01..13 moved from ack paths to declaration paths with the same
byte-equality and no-deletion assertions; the dots empty-state sentences were replaced by three assertions
(new path + desktop path retained + old sentence must be absent); `filterChatPreset(parsed.entries, presets)`
became `filterChatPreset(merged, presets)` (same subject); the locale count 96 → 107 is backed by an explicit
107-key list. Subject-only deletions: `packages/dsh-dots/test/{chat-requests,chat-create-phase,chat-create-cause}.test.mjs`,
`apps/arkui-schedule/tools/test/{chatRequest,chatAckFromObjects}.test.mjs`. Arithmetic: plugin 7,184 − 284
(deleted with subject) + 247 (new) + 2 = 7,149; app 15,512 − 249 + 375 + 178 (the residual growth across the ten
retargeted files, derived by subtraction from the measured total) = 15,816.

### 1.4 Verdict

**`freeze-with-fixes` — P0 0 / P1 0 / P2 2 / P3 5.**

The design survives contact with the code: the refuted premise in §0.3 is corrected rather than papered over, the
adoption phase is genuinely zero-write, three independent idempotency mechanisms are real and tested, the
transcript-overwrite hole (my R2) and the reset-loss hole (my R1) are both closed, and the docs mark every unproven
claim `unverified`. The two P2s are narrow (F-P2-1 is a 2-line latch fix; F-P2-2 is a Lead-owned copy decision that
needs one documentation sentence), and none of the five P3s loses a user fact: F-P3-3 is the only one that leaves
permanent residue, and it is cosmetic. Nothing here justifies holding the batch, and nothing here may be reported
as device-verified.

## 2. Delta re-review (turn 3, 2026-12-04 00:15)

Scope: everything with an mtime later than §1 — `src/chats/adopt.ts`, `services/declarationJournalStore.ets`,
`services/chatDeclarationStore.ets`, `pages/ChatDetail.ets`, `model/declarationJournal.ts`, `test/chat-adopt.test.mjs`
(+ADP-42/43), `test/{declarationJournalReconcile,chatDeclarationUi,fastForwardWorktree}.test.mjs`, and the docs
(`CHAT-APP`, `CHAT-DECLARATION`, `VERIFICATION`, `MODULES`). I re-ran the gates myself and re-read each fix in the
code rather than accepting the lane's report.

| §1.2 finding | Status | Evidence (my reading) |
|---|---|---|
| **F-P2-1** transient read failure latched `E_DECLARATION_INVALID` | **CLOSED** | `adopt.ts:394-409`: the catch returns `{bucket:'failed', code:'', latchKey:NO_LATCH}`; `run()` only writes the latch when `code !== ''` and `isPerIdCode(code)` (`:473-474`), so this branch cannot latch and cannot set `lastCode`. The deterministic branch (`:415-416`) still latches. ADP-42 proves all three legs (no code / no latch / next cycle adopts; bad body latches after one read). The test injection point `ports.readText` is `undefined` in production (`grep` in `bootstrap.ts`/`index.ts`: 0 hits) and is documented as test-only. |
| **F-P3-5** any index line with an `id` counted as published | **CLOSED** | `adopt.ts:307-322` requires `id` non-empty string **and** `updatedAt` string **and** `sha256` non-empty string. No real export can be missed: `sha256 = createHash('sha256').update(jsonl).digest('hex')` (`exportChats.ts:379`) is never empty, `updatedAt` is the ISO string from `meta` (`:522-534`), and the payload-missing repair line reuses a recorded sha that is non-empty by construction (`:474-477` routes `''` to `sha256-changed`, never to `repair`). A hidden chat still has its original five-field line, so hide `op` lines no longer counting changes nothing. ADP-43 pins both directions (foreign/`op` line ⇒ adopted; five-field line ⇒ skipped, zero writes). |
| **F-P3-2** detail page inferred "declaration" from the id shape | **CLOSED** | `ChatDetail.ets:145-182` (`declaresThisId`): namespace pre-gate, `chatStore.listChats()`, `!ok ⇒ false`, `catch ⇒ false`, one `declared === true` match, `disposed` guard after the await, `loading` held until both awaits settle; both the `!ok` and `catch` branches call it. "Exported index row wins" is the honest reading — the index claims a payload existed, so "会话文件不完整" is the truthful state. Cost: the extra `listChats()` runs **only** in the two failure branches (a declared-row tap always takes one), i.e. one index+declarations read per tap, never per render and never on a normal chat; I rate that acceptable (P3 at most, nothing to fix). |
| **F-P3-3** prune dropped the journal entry before the deletion was committed | **CLOSED, one residual** | `declarationJournalStore.ets:236-246`: with payload present and file present ⇒ delete file, **keep** entry; file already absent at cycle start ⇒ drop entry. DJX-11a–11e pin the three-step convergence and the rejected-push re-delete. Residual (not pinned): the drop condition is "file absent", not "deletion in HEAD" — a process death between the delete and this cycle's commit, followed by a rejected push that restores the file from `origin/main`, leaves the file with no entry. Narrow, cosmetic (the plugin skips it as published), and I do not ask for a fix. Verified that `removeFile` is reachable only for the declaration path, its own tmp, and a failed restore's read-back (`:239,:307,:368-378,:403`) — nothing else is ever deleted. |
| **F-P3-4** comments claimed a `prepare()` that nobody calls | **CLOSED** | `chatDeclarationStore.ets:104-124` now states "没有页面预置这条路（`prepare()` 当前零调用点）" and describes the ambient `getContext()` path; my re-grep for `chatDeclarationStore.prepare|isReady` over `entry/src/main/ets` returns **0**. True. |
| **P9 (PARTIAL)** protect whitelist not pinned | **CLOSED** | `FF-14` (`fastForwardWorktree.test.mjs:590-615`) slices `protectPathsFromJson` to the next anchor and asserts the literal in, `chats/index.jsonl` and the `chats/` prefix out, `chat-requests`/`isChatRequest` gone, exactly two slots. I mutated the **sliced source in memory** (no file touched) with four mutants: declaration slot removed ⇒ `decl-regex`/`named-var` red; `chats/index.jsonl` admitted ⇒ `index-absent`/`two-slots` red; `chat-requests` restored ⇒ `requests-absent`/`no-old-name` red; `chats/` prefix ⇒ `no-chats-prefix` red. Not vacuous. The lane's captures exist (`ff14-mutA/B/C.out`, `fail 1`). |
| **F-P2-2 / P18** copy asserted a pushed fact before any push | **CLOSED (as documented deviation)** | `CHAT-APP.md:228-232` now says the sentence describes the tablet side, "它**不是**说「电脑已经看到了」或「推送已经成功了」", and adds that there is no waiting state and no deadline. Wording kept verbatim, no new state — that is exactly what P18 asked for. |
| **F-P3-1** `ID_TAKEN` leaves a published orphan session | **CLOSED (registered boundary)** | `CHAT-DECLARATION.md:252-259` §7 item 6 and `VERIFICATION.md:2988-2992` §15.26.5 item 7 say the same thing and agree with the code: `adopt.ts:336` refuses the rename, `readSessions.ts:198-204` swallows per-directory `stat` errors, the minted blank session is exported as an untitled empty chat, and the panel does not name it. |

**Gates, re-run by me (sources newer than §1's run)**

| Gate | My result | Declared | Agree |
|---|---|---|---|
| app suite (run alone) | **3,674 / 513 / 0 / 0**, exit 0 | same | yes |
| plugin suite | **1,234 / 1,232 / 0 / 2**, exit 0 | same | yes |
| `tsc` | exit 0 | exit 0 | yes |
| `validate-app` | 8/8 (70/677/934/12/2) | same | yes |
| overlay | `applied=false` / `orphans=0` | same | yes |
| `dist` | **81** files | 81 | yes |
| `assert.` | app **15,864**, plugin **7,175** (reconciles: −284 +247 +2 +26) | same | yes |
| Rule 9 | `apps/arkui-schedule/.build-logs/build-20261203-235716.log`, 104,252 B, mtime 23:57:26 > newest source 23:56:22, `CompileArkTS … after 4 s 909 ms` ×1, `UP-TO-DATE … CompileArkTS` 0, `\bERROR\b` 0, `BUILD SUCCESSFUL in 7 s`, 42 tasks / 23 executed | same | yes (I read the log; I did not rebuild) |

Designer's docs edits (§15.26.4 table, §15.26.5 item 2, MODULES §7.26): every number in them is supported by a
capture I can see or by my own re-run (above). §15.26.5 item 2 correctly downgrades "Rule 9" to "compiles, not
runs". MODULES §7.26 quotes my §1.4 verdict exactly (`P0 0 / P1 0 / P2 2 / P3 5`) — see N2 for one wording nit.

**New findings from the fixes**

**N1 (P3) — an uncoded failure cycle now erases the persisted diagnosis.** `adopt.ts:408,:432` deliberately report
`failed` with `code:''`; `bootstrap.ts:511-525` (`recordChatAdopt`) writes `writeChatAdopt(null)` whenever
`code === '' && codes` is empty, so a cycle whose only failure is a transient read error (or a `hasLocalSession`
throw) clears a previously recorded `{code, at, codes}` from `state.json` and blanks the panel line — although that
same cycle reported `failed: 1`. Scenario: cycle N records `E_SESSION_ID_CONFLICT`; cycle N+1 hits an EACCES on
another declaration and nothing else ⇒ the panel and `state.json` read clean while one declaration was not adopted.
Verify: seed `state.json` with a code, run a cycle whose adopt outcome is `{failed:1, codes:{}, lastCode:''}`, read
`state.json` ⇒ `chatAdopt: null`. Diagnostics only; no fact is lost. Acceptable, but it should be a known
consequence rather than an accident.

**N2 (P3, docs) — one sentence in `MODULES.md` §7.26 attaches the registered boundary to the wrong list.**
"四条 P3（…、isPublished…）在差量轮前已修好并被钉住，其中「扫描漏看」按登记边界保留" — 「扫描漏看」is F-P3-1, the
*fifth* P3, which was registered rather than fixed; the parenthetical lists the four that were fixed. Reword to
"另有第五条 P3（扫描漏看）按登记边界保留". No number is affected.

**Verdict: `freeze` — P0 0 / P1 0 / P2 0 / P3 2 (both new, both non-blocking).**

All seven §1.2 findings are resolved (F-P3-1 by registration, F-P3-3 with one recorded residual) and P9 is now
pinned by a discriminating test. I found no regression in the fixes: the new `readText` port is test-only and not
wired, the narrower `publishedFromIndex` cannot miss a genuine export, the detail-page probe costs one extra read
only on the failure path, and the two-pass prune deletes nothing else. What remains `unverified` is unchanged and
still correctly labelled: no device run, no adoption phase executed against a live host, cross-process reuse, and
the composed "rejected push → reset → restore" chain.


