# Independent review — b33 / `mod-plugin-v2-periodic-pull` (v2 sync trigger + stamp)

Reviewer: `planner-b33/reviewer-b33` (read-only; did not write this diff).
Route actually used: `dsh-opencode-go` / `deepseek-v4.1-flash` / `high`. The configured
`hy4-flash-free` lane is unpublished at this provider (disclosed by the Lead).
Repo: `C:\Users\GWL\Desktop\itwillclaude\dsh-sync-suite`, base `bf682f4` (+ b33 working-tree changes).
Date: 2026-12-02. Output of this review: this file only; all captures under `.tmp/b33/review/`.

---

## 1 Scope & method

Read: `项目理解.md` §1–§4; `git diff` (4 files, +549/−114) and the new untracked
`packages/dsh-dots/test/v2-trigger-stamp.test.mjs` (394 lines); `src/sync/bootstrap.ts` in full;
`src/index.ts` (apply + the dispose effect + the `mountV2Sync(..., false)` wiring);
`src/sync/cycle.ts:1580-1961`; `src/sync/panelStatus.ts`; `src/client.js` (panel rendering,
`:1189-1196`, `:1012-1045`); `test/plugin-v2-wiring.test.mjs`, `test/v2-marksynced.test.mjs`,
`test/confirm-gate.test.mjs:205-277`, `test/askpass-temp-hygiene.test.mjs:251-272`.

Ran (sequentially; nothing concurrent with the build): two `node scripts/build.mjs` runs, `tsc
--noEmit`, the new test file, the whole plugin suite, both repro harnesses, two purpose-built probes.
All captures in `.tmp/b33/review/`. No commit, no push, no DSH restart, no src/dist/test edit.

**Tree moved during the review.** At review start `git status` showed exactly the four b33 files +
the untracked test. At the end it also showed `M docs/FLAKES.md` (19:10:35) and `M docs/MODULES.md`
(19:26:14) — the Designer registering the batch while I reviewed — and, at 19:30, four more
modifications outside this batch (`apps/arkui-schedule/.../model/instanceDelete.ts`,
`pages/Instances.ets`, `pages/Settings.ets`, `services/instanceStore.ets`), i.e. another lane is
writing to this working tree concurrently. `src/` newest mtime is 19:04:06 and
`dist/{index,sync/bootstrap}.js` 19:13:58 (my builds), so every gate below was run against the same
b33 code I read; no b33 code or test file changed under me, and the app-side changes cannot affect
the plugin-only gates in §4 (I did not run the app suite).

## 2 Independently re-derived HEAD facts (not taken from the brief)

Commands and observed values:

| # | claim | command | observed |
| --- | --- | --- | --- |
| 1 | no periodic trigger | `git grep -n setInterval HEAD -- packages/dsh-dots/src` | only `src/client.js:1400` (live-connection poll) and `src/remote/service.ts:613,1300` (identity refresh). **Zero** hits in `src/sync/**` and `src/index.ts`. |
| 2 | `start()` early-returns with no cycle on empty outbox | `git show HEAD:…/bootstrap.ts` | `:326 if (days.length === 0) { … return status }` returning `ok:true, code:'ok', message:'迁移门禁通过，暂无待同步意图', migrated:true, synced:true` — before `runCycle` at `:333`. |
| 3 | `shouldMarkSynced()` needs `attempts > 0` | same | `:66 Number.isFinite(attempts) && (attempts as number) > 0` (block `:56-70`); `pushed`/`verified` branches come first. |
| 4 | stamp clock is the constructor `Date` | same | `:184 this.now = options.now ?? new Date()` and `:192 createDefaultMarkSynced(paths, () => this.now)`. `private readonly now: Date` at `:173`. |
| 5 | single activation trigger | `git show HEAD:…/index.ts` | `:254 v2Runtime = mountV2Sync(ctx, {…}, false)`; `mountV2Sync` `:370`, whose `registerEffect=false` branch only `void runtime.start()` and returns `() => undefined` (`:383`). |

Live facts (re-read today):

- `C:\Users\GWL\.dsh\dots\state.json` = `{"lastSyncAt":"2026-11-28T05:44:26.074Z","reachable":true,"repoError":null}`, mtime `2026-11-28T13:44:26.075+08:00`.
- `…\dots\outbox\83b24a6a05769119.json` = exactly `[]` + LF (3 bytes), mtime `2026-11-30 20:18:11`.
- clone `…\repos\83b24a6a05769119\git-repo`: `git rev-parse HEAD` = `git rev-parse refs/remotes/origin/main` = `1774be5e5e2852fbf61a6f1246d60ac150b5685d`; `git log --oneline -3` head `1774be5 [v2] sync 1 days`; `git status --porcelain` empty.
- `…\repos\83b24a6a05769119\.repo-root-probe` mtime `2026-12-02 18:27:59` (plugin loaded today), 0 bytes. `git-repo` dir mtime 11-28 07:50.

Four independent facts ⇒ the reported symptom is fully explained by the four HEAD defects: a
restart with an empty outbox runs zero cycles (no fetch, no fast-forward), and even a converged
cycle would not move `lastSyncAt`. Confirmed, not merely plausible.

## 3 Findings

### P0 — 0

### P1-1 — the 5-minute timer can fire a cycle concurrently with `timeline_add`'s own cycle on the same working copy

`src/sync/bootstrap.ts:523-531` (`startPeriodic`) starts a tick that calls `pull()`; `pull()` is
single-flight only against **its own** `busy` flag (`:467-468`). The tool write path is a *different*
object graph: `src/schedule/v2Bridge.ts:351-358` enqueues an intent and then calls `runV2Cycle(...)`
directly with its own `GitRepoV2Port` (`v2Bridge.ts:438`). There is no shared lock, no
`instanceId`/repo-level guard, and no `busy` hand-off between them.

Why it matters (concrete interleaving): `runV2CycleCore` takes a snapshot of the outbox at
`cycle.ts:1610` and may write that snapshot back much later — `cycle.ts:1851`, `:1866`, `:1915`,
`:1931` (after a network `fetch`, i.e. a multi-hundred-ms window). If a background tick loaded
`[]` at `:1610`, the user's `timeline_add` then enqueues its intent (`v2Bridge.ts:351`,
read-modify-write), and the background cycle finally saves its stale `all` at `:1931`, the new
intent is **erased**. The tool's own cycle then loads an empty outbox, writes nothing, returns
`ok:true` — and `v2Bridge.ts:373-383` still answers `pushed: true` (with `commit: ''`). Net effect:
a record the user just added never reaches `timeline/**` or the remote, and the tool reports success.
That is silent data loss plus a false success claim, which violates the project's two hardest rules
(§1 items 2/3 and `docs/DATA-CONTRACT.md`).

Honesty about status: this is a **latent** race — I did not reproduce it end-to-end, and the win-
dow is narrow (per write ≈ background cycle wall-time / 300 s, roughly ~1 %). It is not *new code*
in this diff, but it is *newly reachable on a timer*: before b33 the two cycles could only collide
if two tool calls ran at once; now one of them runs unattended every 5 minutes, forever.

Evidence that would settle it: (a) a deterministic interleaving harness — drive `runV2CycleCore` to
a barrier between its `outbox.load()` and its `outbox.save()`, then run `V2SyncRuntime.pull()` (or
`v2Bridge`'s cycle) past that barrier, then assert the enqueued intent still exists; or (b) a stress
run with `intervalMs: 1` + N=200 `timeline_add` calls asserting no missing `records.json` rows.
Fix shape: one process-wide mutex keyed by `repoDir` shared by `V2SyncRuntime` and `v2Bridge`, or an
advisory lock file; at minimum register the risk and make `pull()` skip while a tool cycle is in
flight.

### P2-1 — `pull()`'s catch branch publishes a false panel line ("未配置同步仓库，自动发布暂停") on a **configured** repo

`src/sync/bootstrap.ts:493-505`: both catch arms spread `this.statusBase()`, and `statusBase()`
hardcodes `chatExportLine: CHAT_EXPORT_REPO_MISSING_LINE` (`:330` = `未配置同步仓库，自动发布暂停`)
because its historical caller was the unconfigured path. `pull()` never overrides it on the catch
path, while every normal path overrides it with `chatExportLineFromCycle(cycle)` (which yields `''`).
`src/client.js:1194-1195` renders that field **unconditionally whenever it is non-empty**, so a real
network/IO failure shows a second line telling the user the repo is not configured.

Probe (`.tmp/b33/review/probe-chatline2.mjs` → `probe-chatline2.out`), configured local bare remote,
cycle that throws:
`{"typed":{"ok":false,"code":"E_GIT","migrated":true,"chatExportLine":"未配置同步仓库，自动发布暂停",…},
"untyped":{"code":"E_INTERNAL","chatExportLine":"未配置同步仓库，自动发布暂停",…}}`.
One-line fix: `chatExportLine: ''` in both arms (matching `prepareRepo`'s typed-failure arm at
`:386`, which is already correct). Not a false *success* claim (`ok:false` is honest), but it is a
new false diagnosis that sends the user to fix the wrong thing.

### P2-2 — `isConvergedCycle()` accepts `attempts: NaN` / `Infinity`, although its own doc says "finite"

`:112` checks only `typeof record.attempts === 'number'`. The new test file's own header
(`test/v2-trigger-stamp.test.mjs:16`) states "attempts 是有限数", and the function's doc block
promises "形状不全、类型不符、畸形输入一律 false" (`:104`), while the sibling write criterion was
deliberately hardened against `Infinity`/`NaN` (HEAD `:66`, "P2-1"). A result with a non-finite
`attempts` is therefore stamped as a converged sync even though none of the three documents says it
should be. Reachability is low (no producer emits a
non-finite counter), so this is defense-in-depth/doc-accuracy, not a live bug. Fix: add
`Number.isFinite(record.attempts)` and a `NaN`/`Infinity` case in TGR-07.

### P2-3 — a plugin reload can leak the timer, because the dispose handle is a module-level `let` read lazily

`src/index.ts:123 let v2Runtime … = null` (module scope), assigned at `:260`; the cleanup closure at
`:216` calls `v2Runtime?.dispose()` — i.e. it disposes **whatever the module variable holds at
cleanup time**, not the runtime that this `apply()` created. Contrast `service` (`:172`, a per-apply
`const`) which is correctly captured. If a reload applies the new instance before disposing the old
one (order is not guaranteed across Cordis reload paths), the old cleanup disposes the *new* timer and
the old interval survives forever: two runtimes polling and writing one working copy. `dispose()` and
`startPeriodic()` are idempotent, and `unref()` is set (`:530`), so this is a leak/lifecycle hazard,
not a hang. Fix: capture the runtime in a per-apply local before assigning the module variable, and
have the cleanup dispose that local. Not verified live (see §6).

### Explicit "no finding" verdicts for the remaining probes

- **Exactly one stamp per successful cycle — confirmed, no finding.** `runCycle` stamps through
  `stampIfSynced` (`:347-351`, increments only on success) and `pull()` adds a second stamp only
  when `!shouldMarkSynced(cycle)` (`:486`). Both predicates are the same total function over the same
  immutable result, so the branches are mutually exclusive; if `markSynced` throws inside `runCycle`,
  `shouldMarkSynced` is still true and `pull()` deliberately does not retry ⇒ zero stamps, never two.
  TGR-04's `stamps == cycles` and TGR-06's `2` corroborate it.
- **`start()` is observationally identical to HEAD — confirmed, no finding.** Same settings read,
  same `statusBase()` before the `repoUrl` guard, same early-return object (no `cycle` key), same
  failure object from the extracted `prepareRepo` (`:381-388` vs HEAD inline), same propagation of a
  throwing `runCycle` (still no `catch`). The only additions are `busy` bookkeeping and a
  `git.dispose()` in the `finally` (`:443`) — no status field differs. WIR04/WIR06, MS-05/06/07/09 and
  TGR-03 all pass unmodified.
- **Timer lifecycle — no finding beyond P2-3.** `unref?.()` (`:530`), `startPeriodic` is idempotent
  via `timer !== null` (`:524`), `dispose()` is idempotent (`:534-538`), `intervalMs <= 0`/`NaN` falls
  back to `SYNC_INTERVAL_MS` (`:526`). No new `ctx.effect`: production still calls
  `mountV2Sync(ctx, {…}, false)` (`index.ts:260-263`), `dist/index.js` still contains exactly 5
  `ctx.effect(` calls (askpass A13, exit 0), confirm-gate still sees `effects.length === 5`, WIR05
  still sees the single label `dsh-dots: v2 sync migration gate`.
- **`pull()` never rejects — confirmed.** Every await is inside the `try`; the catch itself only
  builds object literals; the `finally` wraps `git.dispose()` in its own `try`/`catch` (`:506-515`).
  The timer additionally guards with `.catch(() => undefined)` (`:528`).
- **Panel message whitelist — no leak found.** `status.message` *can* carry a path on the typed arm
  (my probe: `"网络不可达：C:\Users\…"`), but it is never rendered raw: `v2FailureTextOf()`
  (`panelStatus.ts:64-81`) maps by typed code / `SAFE_KNOWN_MESSAGES` only, and my probe confirms the
  rendered text is `自动同步未完成（E_GIT），本轮未同步；下一步：…`. `E_GIT` has no entry in
  `V2_PANEL_FAILURE_COPY`, so it lands on the generic typed fallback — honest, if slightly generic.
- **`syncNow()` comment is truthful — no finding.** Grep shows no production caller (`src/**` hits
  are comments only; callers are `chat-sync-wiring`, `v2-marksynced` tests), `busy` is set/cleared
  (`:549-564`), and the comment says exactly that it does not queue. Residual asymmetry worth
  knowing: `syncNow()` sets `busy = true` unconditionally, so it can clear a flag a concurrent
  `pull()` had set — only reachable from the test/ops seam, which has no production caller today.
- **No new "synced"-style false claims — no finding** other than P2-1. `pull()` sets
  `synced: cycle.ok`, but no renderer reads `status.synced` (the only consumers of the status object
  are `v2FailureTextOf` and `chatExportLine`); the client's success copy remains
  `上次同步 MM-DD HH:MM` built from the *persisted* stamp (`client.js:1012-1045`,
  `panelStatus.persistedPanelText`), never `已同步`. `start()`'s pre-existing `synced: true` on the
  no-cycle path is unchanged and still inert.

## 4 Gate re-runs (mine, captured under `.tmp/b33/review/`)

| gate | capture | bytes | exit | observed |
| --- | --- | --- | --- | --- |
| `node scripts/build.mjs` (run 1) | `build.out` | 92 | 0 | `dist/index.js + dist/client.js 已生成` |
| `node scripts/build.mjs` (run 2) | `build2.out` | 92 | 0 | same line |
| dist determinism | `dist-pass1.sha256` / `dist-pass2.sha256` | 6,607 / 6,607 | — | **78 files, SHA-256 sets identical**; `git status` still lists only `dist/index.js` + `dist/sync/bootstrap.js` as modified ⇒ `dist` is the fresh, reproducible build of `src` (matches `build.mjs:44-53`: tsc then `client.js`) |
| `node ..\..\node_modules\typescript\bin\tsc -p tsconfig.json --noEmit` | `tsc.out` | 0 | 0 | no diagnostics |
| `node --test test/v2-trigger-stamp.test.mjs` | `v2-trigger-stamp.out` | 1,240 | 0 | **7 / 0 fail / 0 skip**, 9.9 s (TGR-01…07 all ✔) |
| `node --test "test/*.test.mjs"` | `plugin-suite-final.out` | 156,920 | 0 | **tests 1173, pass 1171, fail 0, skip 2**, 67.2 s |
| plain `node --test "test/*.test.mjs"` (no timeout) | `plugin-suite.out` | 37,720 | killed | **hung** after ~10 min on `test/gui-proxy-fence.test.mjs` + `test/remote-listener.test.mjs` (both children idle, CPU ≈ 0) |
| `node --test --test-timeout=120000 test/gui-proxy-fence.test.mjs` | `gui-proxy-fence.out` | 3,462 | 0 | 20 / 20 pass, 1.5 s (LAN 192.168.137.1 present) |
| `node --test --test-timeout=120000 test/remote-listener.test.mjs` | `remote-listener.out` | 6,312 | 0 | 44 pass / 1 skip, 6.9 s |

Repro evidence re-derived, not just read:

- `node .tmp\b33\repro\repro-trigger.mjs` → `repro-before-rerun.out` (7,332 B, exit 0,
  `setupFaults []`, `mismatches []`, `allMatched true`): S1 `status.cycle undefined`, `spyCalls 0`,
  `lastSyncAt` unchanged; S2 `localHasTabletDay false`, local HEAD == local `origin/main` != remote
  main; S3 `cycle.ok true, attempts 0, writtenPaths []`, outbox `1 → 0`, `syncedStampDelta 0`.
  Caveat on provenance: `before.out` was captured against the pre-fix `dist` (it says so in
  `before.md:6`), and my re-run necessarily uses the post-fix `dist`; the three observations are
  identical because S1/S2/S3 only exercise `start()`/`syncNow()`, which the diff left intact — that
  re-run is itself a second confirmation of the "start() unchanged" claim.
- `node .tmp\b33\repro\after-trigger.mjs` → `repro-after-rerun.out` (3,042 B, exit 0, `allMatched
  true`): S4 `pull()` ok, tablet day present, `localHead === originMain`, `lastSyncAt`
  `2026-11-01… → 2026-12-02T11:26:49.048Z`, `stampCount 1`; S5 `ticks 3 → settled 4 → after dispose 4`,
  `periodicActive true → false`, lastSync advanced; S6 `ok:false, code:E_GIT`, `lastSyncAt`
  unchanged, `stampCount 0`, message contains no fixture path.
- Two probes I wrote to test claims rather than trust prose: `probe-chatline.mjs` (496 B, exit 0) and
  `probe-chatline2.mjs` (1,088 B, exit 0) — see P2-1.

Flake judgement (Designer's 2 transient failures in `plugin-suite-final.out`): **agree it is a
flake, not this diff.** Independently: neither `remote-service.test.mjs` nor
`p0-pairing-listener-truth.test.mjs` imports `dist/sync/bootstrap.js` or `dist/index.js` (the only
files whose dist output changed); `dist/remote/**` is byte-identical in both of my builds and
unmodified vs HEAD (`git status`); and I hit *two different* symptoms of the same instability
(a hang, not a fail, on the two other LAN-listener files) which were green in isolation. The whole
LAN/`192.168.137.1` listener family is the unstable surface on this host. Not caused by b33, and not
evidence of a product defect in it.

## 5 Assertion discipline and verdict

`git status --porcelain packages/dsh-dots/test` → **only** `?? packages/dsh-dots/test/v2-trigger-stamp.test.mjs`
(no existing test modified, none deleted). Counts, worktree vs `HEAD`:

| metric | HEAD | worktree | Δ | Designer claim |
| --- | --- | --- | --- | --- |
| `assert.` (all `test/*.mjs`) | 6,769 | **6,832** | +63 | 6,832 (+63) ✔ |
| top-level `test(` | 1,032 | **1,039** | +7 | suite 1,173 (+7) ✔ (7 new cases; 1,173 includes 134 subtests) |
| test files | 98 | **99** | +1 | — |
| plugin suite | 1,166 / 1,164 / 0 / 2 | **1,173 / 1,171 / 0 / 2** | +7 | 1,173 / 1,171 / 0 / 2 ✔ |

**Verdict: `freeze-with-fixes` — P0 0 / P1 1 / P2 3.**

The batch's claim is true and its fix is the right one: I re-derived all four HEAD defects, the
reproduction is honest (S1/S2/S3 before, S4/S5/S6 after, both re-run by me), `start()` is unchanged,
exactly one stamp per cycle, `pull()` cannot reject, the timer is unref'd/idempotent/effect-count
neutral, and every gate is green on the fresh dist. I would not reject it — the state it replaces is
strictly worse (zero cycles for 4 days).

It should not be a clean `freeze` either, because (i) the new timer makes a pre-existing
cross-path concurrency hazard reachable unattended (P1-1: possible silent loss of a just-added
record, with `pushed: true` still returned) and this batch neither fixes nor registers it, and
(ii) P2-1 is a genuinely wrong user-visible line introduced by the new catch branch, in a batch
whose own rule is "no false user-visible claims". Both are small, and P2-1/P2-2 are one-liners.

Minimum before handover: fix P2-1 (+ P2-2 one-liner), and either fix P1-1 (shared mutex keyed by
`repoDir`) or register it as an explicit open risk with owner, and decide P2-3 (per-apply local
handle).

## 6 What I could not verify

- A real 5-minute tick on the live DSH (`~/.dsh/dots`): I cannot restart DSH, so the timer's
  behaviour in the *shipped* process is only shown at `intervalMs = 20…200 ms` in a harness. The
  live `state.json` will only move after a real restart loads this dist.
- A real DSH restart / plugin **reload** loading the new `dist`, hence P2-3 (leaked timer when the
  new instance is applied before the old cleanup) is derived from `index.ts:123/216` + Cordis
  lifecycle semantics, **not** observed. Settling it needs a reload with instrumentation (count live
  intervals per runtime) or a unit probe that applies twice and inspects both runtimes' timers.
- P1-1's actual failure rate and whether it can really reach the "intent erased → `pushed: true`"
  outcome in a live session: no live `timeline_add` while a background cycle was in flight. Settling
  it needs the barrier/stress harness described in P1-1.
- Windows filesystem semantics for `outbox.save()`'s tmp+rename under two concurrent writers on the
  same volume (no second device, no fault injector here).
- Whether the plugin host can invoke `pull()` for a repo whose credentials expire mid-life: only
  local, credential-free fixtures were used.
- The app-side (`apps/arkui-schedule`) suite was out of scope for this lane and was not re-run.

---

## 7. Delta review (fix pass)

Reviewer: `planner-b33/reviewer-b33-r2` (independent, read-only; did not write this diff).
Route: `dsh-opencode-go` / `deepseek-v4.1-flash` / `high`. Date 2026-12-02, 19:36–19:52 (+08:00).
Repo `C:\Users\GWL\Desktop\itwillclaude\dsh-sync-suite`, HEAD still `bf682f4` (nothing committed).
b33's diff is exactly `packages/dsh-dots/{src,test,dist}` + docs; the dirty `apps/**` files belong
to another lane and were neither touched nor judged. All new captures:
`packages/dsh-dots/.tmp/b33/review-r2/`.

Tree did not move under me: newest `src` mtime 19:33:10 (`v2Bridge.ts`), newest `test` 19:33:58
(`v2-trigger-stamp.test.mjs`) — the fix pass — and my first build ran 19:40:20. So every gate below
ran against the code I read. `git status --porcelain packages/dsh-dots` shows only the 3 src files,
their 3 dist files, and `?? test/v2-trigger-stamp.test.mjs`.

### 7.1 What the fix pass actually contains (verified in the tree, not taken from the brief)

1. `src/sync/bootstrap.ts:168-173` — module-level `let cycleChain = Promise.resolve()` and
   `withCycleLock<T>()`; the chain is re-armed as `run.then(() => undefined, () => undefined)`, so a
   rejected task can never poison the queue. `V2SyncRuntime.runCycle` now executes the runner inside
   it (`:364-366`).
2. `src/schedule/v2Bridge.ts:303-305` — `add()` is now `withCycleLock(() => this.addLocked(...))`;
   the old body is `private async addLocked(...)` at `:307-393`, still calling `runV2Cycle` directly
   at `:361` (so no nested lock, see 7.2).
3. `src/sync/bootstrap.ts:519` and `:524` — both `pull()` catch arms now set `chatExportLine: ''`.
4. `src/sync/bootstrap.ts:113` — `Number.isFinite(record.attempts)` in `isConvergedCycle`.
5. `test/v2-trigger-stamp.test.mjs` grew 394 → 497 lines: TGR-08 `:401`, TGR-09 `:431`,
   TGR-10 `:473`, TGR-11 `:489`.

### 7.2 Per-finding verdicts

**P1-1 — CLOSED (real fix).** Every write-back of the outbox snapshot (`cycle.ts:1851`, `:1866`,
`:1915`, `:1931`) happens inside `runV2CycleCore`, and there are exactly two `runV2Cycle` call sites
in `src/**`: `bootstrap.ts:364-366` and `v2Bridge.ts:361` (reached only through `addLocked`, which
`add()` wraps at `:304`). Both are under the same process-wide chain, so a background tick and a
`timeline_add` can no longer overlap, and the intent enqueued at `v2Bridge.ts:360` can no longer be
overwritten by a stale snapshot — the failure mode that returned `pushed: true` with `commit: ''`.
Checks that the fix is not itself broken:
no re-entrancy (only these two `withCycleLock` call sites exist — `grep` over `src/**`; `addLocked`
calls `runV2Cycle`, *not* `V2SyncRuntime.runCycle`, so nothing inside the lock re-acquires it);
no permanent rejection (`:171` swallows both outcomes — TGR-08 passes); typed errors are not
rewritten (`add()` returns `await withCycleLock(...)`, so the caller still gets the same `SyncError`
instance — TGR-09 asserts `E_BRANCH_MISMATCH` survives); the lock is released before `git.dispose()`
(`:530-536`), so askpass cleanup does not run inside the critical section; `WIR02`'s
`/await\s+runV2Cycle/` guard still matches (`bootstrap.ts:366`, `WIR02 ✔` at `plugin-suite.out:630`);
no existing test pinned the old unlocked `add` shape (whole suite green).
Residual (not the reviewed defect): `pull()` still takes its read-only `outbox.load()` outside the
lock (`:503`), as does `start()` (`:443`); the cycle re-loads the outbox inside the lock
(`cycle.ts:1610`), so the worst case is a stale `days` list — one day's remote read deferred to the
next tick or to the add's own cycle — not a lost intent. The lock is also process-local by design
(a second DSH process / the tablet side is not serialized); that is the documented scope, not a
regression.

**P2-1 — CLOSED.** `bootstrap.ts:519` / `:524`. TGR-10 pins the typed arm on a configured repo.
Residue worth knowing but not user-visible: `pull()`'s busy early-return at `:487` can still return
`statusBase()` — which carries `未配置同步仓库，自动发布暂停` — on a configured repo when
`lastStatus` is null; that object is never assigned to `lastStatus` and no renderer reads a return
value (`v2Status` reads `runtime.status`; the timer discards it), so nothing reaches the panel.

**P2-2 — CLOSED.** `bootstrap.ts:113`. TGR-11 covers `NaN` / `±Infinity` (rejected) and `0` / `3`
(accepted), matching the doc block.

**P2-3 — NOT A DEFECT (the first review's premise was wrong).** `src/index.ts:117` opens
`export function apply(...)`, and `let v2Runtime: V2SyncRuntime | null = null` at `:123` is a
**function-local**, not module scope; the cleanup effect at `:209-221` closes over that same per-apply
binding and `:260` assigns it before `apply()` returns. Each `apply()` therefore owns its runtime and
its own cleanup, in any disposal order. Settled empirically, not by reading alone:
`probe-p23.mjs` patches `setInterval`/`clearInterval`, applies twice with the same `homeDir`, and
disposes the **old** apply first — result (`probe-p23.out`): `after1 1`, `after2 2`,
`afterDisposeOld 1`, `afterDisposeNew 0`, i.e. disposing the old apply leaves the new timer alive.
The hazard in §3 would only exist if the host applied a second instance without ever disposing the
first fiber — host lifecycle, outside any per-apply binding — and the new lock additionally
serializes the overlap. CLOSED as a non-defect; §3's "module-level `let`" citation should be read
as superseded by this section.

### 7.3 New findings from this pass

**P2-4 (new, non-blocking) — the lock has no acquisition deadline, so a user write can now wait
behind a whole cycle.** `bootstrap.ts:169-173` queues without a timeout, and `timeline_add` now sits
behind whatever holds the chain. The hold is bounded but not small: fetch ≤8 s normally
(`src/engine/git.ts:67`), ≤20 s for the process's first budgeted network call (`:90`, `:763-770`),
push ≤120 s (`:79`), plus the chat-export FS phase — so a cold tick that is also retrying a parked
push can occupy the chain for ~2 min; the typical case is 1-3 s. `timeline_add` declares
`timeoutMs: 60_000` to the host (`src/schedule/tools.ts:253`), so if the host enforces that budget the
worst case is a **false negative** (tool reports timeout while `addLocked` has not started or
completes later) — never a false success, never data loss, and strictly better than the pre-fix
silent erasure. Suggest a deadline on lock acquisition (or let a tick skip while a tool write is
pending) as a follow-up; no test exercises a cycle longer than 60 s.

No new P0/P1. Explicitly checked and clean: the chain cannot be left permanently rejected
(`bootstrap.ts:171`); no deadlock/re-entrancy (two call sites, no nesting); the typed error path is
unchanged; the `ctx.effect` count contract is untouched (no new effect in `index.ts`; confirm-gate
green in the suite); no path holds the lock across `git.dispose()`.

Design notes (not defects, no action requested): the chain is process-wide rather than keyed by
`repoDir` — harmless with one repo per production process, and §3's suggested keying is not needed to
close the described defect; the lock is non-reentrant, so any future code that calls `withCycleLock`
from inside a cycle would self-deadlock; a background tick queued behind a user add re-runs `fetch`
immediately after the add's cycle (one extra round-trip, bounded); TGR-10 exercises only the typed
catch arm — the untyped `E_INTERNAL` arm's `chatExportLine: ''` (`:524`) is verified by source only.

### 7.4 Gates re-run by me (`.tmp/b33/review-r2/`)

| gate | capture | bytes | exit | observed |
| --- | --- | --- | --- | --- |
| `node scripts/build.mjs` (1) | `build.out` | 92 | 0 | `dist/index.js + dist/client.js 已生成` |
| `node scripts/build.mjs` (2) | `build2.out` | 92 | 0 | same line |
| dist determinism | `dist-pass1.sha256` / `dist-pass2.sha256` | 6,682 / 6,682 | — | 78 files, sets identical (`Compare-Object` diff 0) |
| `node ..\..\node_modules\typescript\bin\tsc -p tsconfig.json --noEmit` | `tsc.out` | 0 | 0 | no diagnostics |
| `node --test test/v2-trigger-stamp.test.mjs` | `v2-trigger-stamp.out` | 1,796 | 0 | **11 / 0 fail / 0 skip**, 10.94 s (TGR-01…11 all ✔) |
| `node --test "test/*.test.mjs"` | `plugin-suite.out` (+`plugin-suite.exit`) | 157,514 (18) | 0 | **tests 1177, pass 1175, fail 0, skip 2**, 69.65 s; WIR02 ✔ (`:630`), TGR-08…11 ✔ (`:1248-1251`) |
| P2-3 probe | `probe-p23.out` | 614 | 0 | two applies ⇒ 2 timers; old cleanup first ⇒ 1; new cleanup ⇒ 0 |

These reproduce the Designer's numbers exactly (11/11, 1177/1175/0/2, build 0, tsc 0).

### 7.5 Assertion discipline

`git status --porcelain packages/dsh-dots/test` → **only** `?? packages/dsh-dots/test/v2-trigger-stamp.test.mjs`
(no existing test modified or deleted). Recount, worktree vs `HEAD` (Node regex over UTF-8):

| metric | HEAD | worktree | Δ | vs §5 |
| --- | --- | --- | --- | --- |
| `assert.` (all `test/*.mjs`) | 6,769 | **6,849** | +80 | +17 (6,832 → 6,849) |
| top-level `test(` | 1,032 | **1,043** | +11 | +4 (1,039 → 1,043) |
| test files | 97 | **98** | +1 | — |

The +17 asserts / +4 tests over §5 are exactly TGR-08…11 (same file, +103 lines). My HEAD numbers
reproduce §5's HEAD column (6,769 / 1,032) exactly, which validates the counting method; note that
Windows PowerShell `Get-Content` mis-decodes several legacy GBK test files in this tree and
undercounts by ~17 asserts, so do not re-count this repo's tests with it.

### 7.6 Verdict

**`freeze` — P0 0 / P1 0 / P2 1 (P2-4, new, non-blocking).**

The P1 that blocked handover is genuinely fixed rather than papered over: the only two cycle entry
points now share one process-wide chain, so every `cycle.ts` outbox write-back is inside the critical
section, and the `pushed: true`-on-lost-intent outcome is no longer reachable between these two
paths. P2-1 and P2-2 are fixed and covered by tests; P2-3 is shown to be a false positive by both the
per-apply binding and an empirical two-apply probe. All gates are green and reproducible on a fresh,
deterministic dist. The one new P2 is a bounded latency trade-off that is strictly better than the
silent-loss alternative and can ship as a registered follow-up.

### 7.7 What I could not verify

- Whether the host enforces `tools.ts:253`'s `timeoutMs`. If it does, P2-4's "false timeout while the
  write completes later" branch becomes possible; if it does not, the same cycle still delays the
  write by up to ~2 min. Either way the bound holds.
- A live 5-minute tick and a real plugin reload on the shipped DSH (I cannot restart it). P2-3 is
  settled by code plus a two-apply probe, not by observing Cordis teardown in the real host.
- The exact interleaving §3 hypothesized: it was not reproduced before the fix either; the closure
  argument here is structural (two call sites, both locked, four write-back sites inside them).
- The untyped `E_INTERNAL` arm of P2-1 is source-read only (TGR-10 drives the typed arm).
- `apps/**` (another lane) and the app suite were out of scope and not run.
