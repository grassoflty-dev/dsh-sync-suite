# b43 review — `E_HOST_UNAVAILABLE`: inject-free `sessionController` resolution

Reviewer: `planner-b43/review-b43`, route `dsh-opencode-go` / `deepseek-v4.1-flash` / high.
**Read-only**: I wrote no product file, no test, no other doc. The only file I created is this one
(scratch probes live under `.tmp\b43\review-scratch\`, which is git-ignored). I did not restart DSH, did not
create a session, did not commit or push, and did not write under `~/.dsh`.

This review has two parts: an unpublished Phase-0 mechanism/design audit (2026-12-05 15:02–15:13, taken
against a moving tree) and this Phase-1 verdict on the **frozen** tree. Where Phase 0 and Phase 1 disagree,
the Phase-1 result below is authoritative and the Phase-0 note is marked as superseded.

## 0. Frozen inputs (hashed by me, not taken from the designer)

| Item | Value |
|---|---|
| `HEAD` | `c0397fb93b2142af42869aa32ca2f05290668271` |
| `git status --porcelain` | `M docs/MODULES.md`, `M docs/VERIFICATION.md`, `M packages/dsh-dots/dist/index.js`, `M packages/dsh-dots/src/index.ts`, `?? docs/REVIEW-b42.md`, `?? packages/dsh-dots/test/chat-adopt-host-resolution.test.mjs` (4 modified + 2 untracked, plus this new file) |
| `packages/dsh-dots/src/index.ts` | `575E9DA8A5135EBB…` · 15,596 B |
| `packages/dsh-dots/dist/index.js` | `EA15DF10E61318CA…` · 12,504 B |
| `packages/dsh-dots/test/chat-adopt-host-resolution.test.mjs` | `5933A99A44423830…` · 28,233 B |
| `docs/VERIFICATION.md` | `1182BC53E4464243…` · 301,441 B |
| `docs/MODULES.md` | `CC85357CB7123C9F…` · 743,615 B |
| `docs/REVIEW-b42.md` | `ACF620B07799EF22…` · 14,677 B |

Nothing under `apps/**`, no settings, no credentials, nothing committed. The tree changed three times while
I worked (the try-wrapped bare-read fallback was removed at 15:08, the two over-general "必然抛" sentences
were corrected at 15:21, and §15.28.3 was re-pointed at the final captures at 15:23). Every number in this
file was measured against the hashes above.

## 1. Mechanism — re-derived from the installed runtime, not from the designer's word

The designer's evidence is an extraction into `.tmp\b42\`. I did not trust it: I wrote my own asar reader
(`.tmp\b43\review-scratch/asar-verify.mjs`) and re-extracted `dsh/node_modules/@deepseek-ai/cordis` +
`cosmokit` from
`C:\Users\GWL\AppData\Local\Programs\DeepSeek Harness\resources\app.asar`. The installed Cordis is
**4.1.0**; all five re-extracted files are **byte-identical** to the b42 copies (`package.json`,
`src/reflect.ts`, `src/fiber.ts`, `src/context.ts`, `lib/index.js`; SHA-256 match, 0 mismatches). I then ran
my own in-process harness against that runtime
(`.tmp\b43\review-scratch/mech-b43.mjs`, output `mech-b43.out.txt`). Line numbers below are the installed
`src/*.ts`.

| Claim | Verdict | Anchor + what I measured |
|---|---|---|
| A bare `ctx.<name>` read of a name absent from `inject` throws `cannot get property "<name>" without inject` | **VERIFIED, with one topology caveat** | Error is built up-front at `reflect.ts:152`; the resolver reads `fiber.committed` (`:167`), walks parents, and rethrows at the root (`:176`, `:181-183`). Measured: provider is a **sibling** fiber (the DSH plugin-host topology) ⇒ `Error: cannot get property "sessionController" without inject`. **Caveat, measured:** when the provider is an **ancestor** fiber, the same bare read returns the value instead of throwing. So "a bare read always throws" is false in general; it is true for this plugin on this host because the two live rounds only ever produced `E_HOST_UNAVAILABLE` (§15.27.3). |
| `fiber.committed` can never hold a non-`inject` name | **VERIFIED** | `fiber.ts:196` (field), `:682` (`this.committed = { ...this._store }`), `:603-615` (`_checkImpl` is the only writer of `_store`), called only for `Object.keys(this.inject)` (`:320-324`) and guarded by `name in fiber.inject` (`reflect.ts:340`). Measured on five fibers: committed keys **exactly equal** inject keys, never `sessionController`. |
| `ctx.get(name)` is the documented, inject-free accessor and is installed on every context | **VERIFIED** | Doc text, verbatim: "Read a service from the store **without the inject requirement**" (`reflect.ts:10`, declaration `:9-19`); implementation `:247-249` → `_getImpl` `:251-257`; installed by `this.mixin('reflect', ['get', …])` at `:233`. |
| `ctx.get(name)` is `this`-safe when taken off the context (`const g = ctx.get; g.call(ctx, …)`) | **VERIFIED** | The mixin returns `value.bind(mixin ?? service)` (`reflect.ts:398`), i.e. already bound. Measured inside a plugin that injects only `webServer`/`connection`: reading `ctx.get` does **not** throw, and all three forms — `ctx.get(…)`, detached `g(…)`, and `g.call(ctx, …)` — return the provided object with identity `true`. The shipped `.call(ctx, …)` form is therefore safe (and, strictly, redundant). |
| `ctx.get` when the service is absent or its provider fiber is not `ACTIVE` | **VERIFIED** | `strict` defaults to `true` and filters on `impl.ctx.fiber.state !== FiberState.ACTIVE` (`reflect.ts:247`, `:251-257`). Measured: provider `UNLOADING` (5) ⇒ `undefined`; after dispose (4) ⇒ `undefined`; `get(name, false)` still returned the value; it **never throws** for absence. |
| The adapter turns that throw (or a null/undefined lookup) into the typed `E_HOST_UNAVAILABLE` | **VERIFIED** | `chats/adopt.ts:520-527` (try/catch → `null`), `:532-533` (throw with frozen code). Measured against the **shipped** `dist/chats/adopt.js`: throwing lookup, `null` and `undefined` all produce `code=E_HOST_UNAVAILABLE`, message `电脑端没有可用的会话创建接口，未创建会话`, no host text leaked; a real controller is passed through untouched (`.tmp\b43\review-scratch/adopt-swallow-final.out`). |
| The pre-fix wiring reproduces the live symptom | **VERIFIED** | HEAD `src/index.ts` transpiled and run against a host whose bare read throws: `bareReads=1` ⇒ `E_HOST_UNAVAILABLE` (`.tmp\b43\review-scratch/red-head-probe.out`). |

## 2. The fix: correct, and now minimal

`src/index.ts` (final) adds one helper and repoints two seams:

- `sessionControllerOf(ctx)`: `src/index.ts:145-154`. **One** read path — `ctx.get`; missing `ctx.get` or a
  throwing `ctx.get` both collapse to `null`; it never throws upward; no bare-read fallback anywhere.
- `promptSessionController`: `src/index.ts:220`; `sessionAdopter`: `src/index.ts:312`. Both remain lazy
  per-call closures, so a late-mounted service is still picked up.
- `HostContext` no longer declares `sessionController?:` (`src/index.ts:69-77`) — a deliberate anti-pattern
  guard, with the reason in the comment.

Verdict on form: **(b) `ctx.get`, correct.** Adding `sessionController` to `inject` would gate the whole
plugin on an optional service and would break two live assertions
(`test/activation-first-pull.test.mjs:334`, `test/confirm-gate.test.mjs:208` — both verified to exist and to
assert exactly this). The fix is also **minimal**: `git diff` touches only the interface block, the helper,
and the two seams; `src/chats/adopt.ts` is untouched (`git diff -- packages/dsh-dots/src/chats/adopt.ts` is
empty). `inject` is untouched: `git diff -U0 -- packages/dsh-dots/src/index.ts | Select-String 'inject ='`
returns nothing, and `src/index.ts:82` is still `['webServer','connection']`.

Superseded Phase-0 finding: at 15:08 the helper still carried a `try { ctx.sessionController } catch {}`
legacy fallback. I judged it dead code in a real Cordis host (every context has `ctx.get`; measured) and a
silent-failure trap. The final tree removed it; that finding is closed and not carried forward.

## 3. Preconditions — each checked, with the exact command or capture

| # | Precondition | Result | Evidence |
|---|---|---|---|
| P-01 | `inject` byte-identical to HEAD | **VERIFIED** | `git diff -U0 -- …/src/index.ts \| Select-String "inject ="` ⇒ empty; `src/index.ts:82` |
| P-02 | No `ctx.inject([…'sessionController'…])` added | **VERIFIED** | `git grep -n "inject(\[" -- packages/dsh-dots/src` ⇒ only `['tools']` (`src/index.ts:114`); test also asserts zero such calls |
| P-03 | Both HEAD bare reads are gone; `ctx.get` is the only read | **VERIFIED** | `git grep -n "ctx\.sessionController" -- packages/dsh-dots/src` ⇒ comment lines only (`:73`, `:134`); dist comment-stripped ⇒ 0 (CAH-03 asserts it; I re-ran the file) |
| P-04 | The helper cannot throw and has no fallback | **VERIFIED** | read `src/index.ts:145-154`; CAH-04 (`missing`/`throwing`) green |
| P-05 | dist is a fresh build of the frozen `src` | **VERIFIED (my own rebuild)** | `node node_modules/typescript/bin/tsc -p packages/dsh-dots/tsconfig.json --outDir .tmp\b43\review-scratch\dist-emit-final` ⇒ exit 0; 80 emitted `.js` **byte-identical** to `dist/`, only extra file in `dist` is `client.js` (generated separately by `scripts/build.mjs` from `src/client.js`); `dist` = 81 files. No stale artifact. |
| P-06 | Typecheck clean | **VERIFIED (my run)** | `node node_modules/typescript/bin/tsc -p packages/dsh-dots/tsconfig.json --noEmit` ⇒ exit 0, no output |
| P-07 | New test green on the final bytes | **VERIFIED (my run)** | `cd packages/dsh-dots && node --test test/chat-adopt-host-resolution.test.mjs` ⇒ 4 tests / 4 pass / 0 fail / exit 0 (`.tmp\b43\review-scratch/new-test-reviewer.out`) |
| P-08 | Full plugin suite green on the final bytes | **VERIFIED (my run)** | `cd packages/dsh-dots && node --test "test/*.test.mjs"` ⇒ **1,239 tests / 1,237 pass / 0 fail / 2 skip / exit 0** (`.tmp\b43\review-scratch/suite-reviewer-cwd-ok.out`) |
| P-09 | Red proof honest: the new test fails on `c0397fb` entry bytes | **VERIFIED (captures read)** | `.tmp\b43\red/red-run-final.out`: 4 tests / 0 pass / **4 fail**, `red-run-final.exit.txt` ⇒ `EXITCODE=1`; failures at copy lines 280 / 325 / 467 / 520 with the pre-fix dist text embedded in the assertion diff (`sessionAdopter: hostSessionAdopterOf(() => ctx.sessionController)`); green control `green-run-final.out` ⇒ 4/4, `EXITCODE=0` |
| P-10 | Assertion accounting additive; nothing weakened or deleted | **VERIFIED (my count)** | HEAD **101** files / **7,181** `assert.` occurrences → worktree **102** / **7,243** (**+62**), the only changed/new test file is the new one (`git diff --name-only -- packages/dsh-dots/test` empty) |
| P-11 | `E_HOST_UNAVAILABLE`'s two production sites unchanged | **VERIFIED** | `git diff -- packages/dsh-dots/src/chats/adopt.ts` ⇒ empty; sites `:347` and `:532-533` untouched |
| P-12 | Every file:line cited by the new code comments resolves | **VERIFIED** | `fiber.ts:196`, `:603-627`; `reflect.ts:9-19`, `:152`, `:163-179`, `:176`, `:233`, `:239-257`, `:398`; `chats/adopt.ts:520-527`, `:532-533`; `index.ts:12-14` (file header rule); `activation-first-pull.test.mjs:334`; `confirm-gate.test.mjs:208` — all checked against the installed/vendored sources; the two pre-fix `index.ts:274`/`:78` references in the test header are explicitly labelled as `c0397fb` line numbers |
| P-13 | No live claim; the running process did not load this build | **VERIFIED** | `~/.dsh/dots/host-load.json` = `{pid 4412, loadedAt 2026-12-05T06:52:21.475Z, distBuiltAt 2026-12-04T15:08:59.019Z}`; process 4412 `StartTime 2026/12/4 20:41:55` (unchanged, no restart); frozen `dist/index.js` mtime `2026-12-05T07:21:17Z` ≠ `distBuiltAt` ⇒ **the fix is not running**; `state.json` = `{lastSyncAt 2026-12-05T07:17:53.918Z, chatAdopt: null}` |
| P-14 | Cleanup invariants: no product session, sync clone clean | **VERIFIED** | `~/.dsh/sessions/**` session dirs **1,119 → 1,120** (`tab-*` = **0**; the +1 is the ordinary UUID dir `61bf8c4b-…`, mtime 15:12:59, DSH's own dir for this conversation). Sync clone `~/.dsh/dots/repos/83b24a6a05769119/git-repo`: `git status --porcelain` empty, `HEAD == origin/main == dd40188e…`, `git ls-files` = 13, no `chat-declarations/`, no `chats/` |

Command caveat worth recording: the suite gate must run with **`cwd = packages/dsh-dots`** (as
`package.json` and §15.28.4 specify). Running the same glob from the repo root gives 1,221 / 1,212 / 4 fail /
5 skip because four locale-dependent tests resolve `locale/zh.json` against the CWD and die with `ENOENT`.
That is an invocation artefact, not a regression — I reproduced it and then reproduced the documented green
run. Anyone re-running this batch should use the documented CWD.

## 4. Test audit (`test/chat-adopt-host-resolution.test.mjs`, 4 cases)

- **CAH-01** wires the real `apply()` (source transpiled in memory, all relative imports re-pointed at
  `dist/`, only `./sync/bootstrap.js` stubbed) into the real `createChatAdoptPhase` from `dist/chats/adopt.js`
  and requires `adopted=1`, exactly one `create({sessionId, agentPreset:'chat'})`, one `rename` with the
  declared title, `{sessionController}` as the only `ctx.get` name, no `ctx.inject` for the service, and
  exactly 3 effects.
- **CAH-02** (service genuinely absent) requires the typed `E_HOST_UNAVAILABLE`, no latch entry, no leaked
  host text / path / id / title, and — the assertion that makes it red on `c0397fb` — that the phase really
  went through `ctx.get`. Honest: the test header says so, and the red run confirms it fails at line 325.
- **CAH-03** loads the **shipped** `dist/index.js` with no stubbing, then pins the artifact text: the helper
  call must be present and, after comment-stripping, `ctx.sessionController` must not appear at all. The
  earlier comment- and try-block-stripping heuristic is gone, so the pin is now exact rather than
  shape-approximating.
- **CAH-04** is a canary: the fake host exposes a *readable* `sessionController` getter that hands back the
  spy controller, while `ctx.get` is either absent or throwing. Any fallback to the bare read therefore
  *succeeds visibly* (`adopted=1`, spy called) instead of collapsing into the same typed code as "absent".
  The canary is described in the file as deliberately non-Cordis-shaped and is used only to make the
  regression observable — that is honest and useful.
- The fake host's normal shape is faithful to the installed runtime (own throwing getter for the bare name,
  `ctx.get` present, `undefined` — not `null` — when absent), which matches my measured Cordis behaviour.
- No vacuous assertions found in the final file: the "spy never touched" assertions are real because CAH-04
  makes the spy reachable. The two unreachable-spy assertions the b42 draft had are gone.

## 5. Documentation audit

- `docs/VERIFICATION.md` §15.28 (append-only): the root cause is stated as source-derived + reproduced
  in-process, the ancestor-fiber topology correction I supplied is incorporated (§15.28.1 item 2), §15.28.3
  now cites the final test hash `5933A99A…` / 28,233 B and the final captures, and §15.28.5 is explicit that
  the live host has **not** loaded the fix and that the restart is the user's step. The one false claim in
  §15.27.4 (that `dsh-codex-subscription` uses `inject = []`) is corrected rather than repeated.
- `docs/MODULES.md` §7.27: accurate against the diff (module name, helper, field removal, `inject`
  unchanged, 81-file `dist`, gate numbers, unverified-live note, review pointer).
- `项目理解.md` §4.0g (outside the repo): accurate — mechanism, fix form, gate numbers, assertion delta,
  red/green claim, and the live-unverified paragraph all match what I measured.
- `docs/REVIEW-b42.md` closure header: accurate. It says b43 rejects b42's toleration of a try-wrapped
  bare-read fallback; the final tree has no such fallback and CAH-03's pin is now exact, which is what the
  header claims.
- Two bookkeeping inaccuracies remain; both are listed as P3 residuals below, neither changes any claim's
  truth value.

## 6. What the tests prove, and what only the user's restart can prove

**Proven by tests + my own runs (offline, deterministic):**
1. On any host whose bare `ctx.sessionController` read throws or is unavailable, `apply()` still hands a
   working `sessionController` to the adoption phase **through `ctx.get`**, and the phase really creates and
   renames the session with exactly `{sessionId, agentPreset:'chat'}` and the declared title.
2. With no service, the phase still fails with the frozen `E_HOST_UNAVAILABLE`, does not latch by id, and
   leaks no host text, path, id or title.
3. The shipped `dist/index.js` contains the helper call and **no** bare read of `sessionController`
   anywhere in code.
4. The activation contract is unchanged (`inject` still exactly two names; no `ctx.inject` added; effect
   count unchanged), the whole plugin suite is green, `tsc --noEmit` is clean, and `dist` is a byte-exact
   build of the frozen `src`.
5. The fix's premise is sound at the runtime level: `ctx.get` is the documented inject-free accessor, it is
   present on every context, it is `this`-safe, and it returns `undefined` (never throws) when the service
   is absent or its provider is not ACTIVE — so it cannot be worse than the bare read on this host.

**Only a restart can prove:** that this DSH process (pid 4412, which is still running the pre-fix build —
`distBuiltAt 2026-12-04T15:08:59.019Z` ≠ frozen `dist` mtime `2026-12-05T07:21:17Z`) actually exposes
`sessionController` through `ctx.get` at the moment the sync cycle runs, i.e. that a tablet declaration is
**adopted live** (`~/.dsh/sessions/**/<tab-id>/` and `chats/<tab-id>/` appear, and `state.json`'s
`chatAdopt` stops reporting `E_HOST_UNAVAILABLE`). That is the user's step, is correctly labelled
`unverified` in all three docs, and is the single acceptance criterion I would re-check afterwards.

## 7. Accepted residuals (P3)

1. **`promptSessionController` has no end-to-end assertion.** `src/index.ts:220` is fixed by symmetry with
   the adopter, and its consumer (`rpc.ts:339-341` → `remote/sessionPrompt.ts:156-167`) already catches a
   throwing lookup and maps it to `E_SESSION_UNAVAILABLE`, so the change cannot regress that path; but no
   test drives `apply() → rpc.ts → sessionControllerLookup`. Registered, not a blocker: the helper itself is
   covered four ways, and the seam is one line calling it.
2. **`docs/VERIFICATION.md` §15.28.4's evidence row for `tsc` points at a capture that is not on disk**
   (`.tmp/b43/gates/tsc-noemit.out` is absent), and the same row's mtimes are stale: it says
   `07:16:48.5Z` / `07:16:41.1Z`, while the frozen tree is `07:21:17.125Z` (dist) / `07:21:08.292Z` (src) —
   the post-comment-fix rebuild. The underlying claims are true (I re-ran `tsc --noEmit` ⇒ exit 0 with no
   output, and `dist` is newer than `src` and byte-exact), so this is bookkeeping, not a false claim. Fix:
   re-run and keep the capture, or cite `.tmp\b43\review-scratch/` and correct the two timestamps.
3. **§15.28.6's worktree row omits `docs/MODULES.md`** from the list of modified files (it names
   `src/index.ts`, `dist/index.js`, the new test, `REVIEW-b42.md` and `VERIFICATION.md`). The
   `git status --porcelain` above is the authoritative list; the row should include `M docs/MODULES.md`.

Deliberate design decision, recorded but not counted as a defect: dropping the legacy bare-read fallback
means a hypothetical non-Cordis host without `ctx.get` is treated as "service absent" even if it exposed a
plain `ctx.sessionController`. I agree with that trade: the plugin is a Cordis plugin, and the standing rule
is that a service not declared in `inject` must not be read bare — the fallback would have kept the exact
defect shape alive behind a `try`.

## 8. Verdict

No P0 and no P1: the fix removes the only mechanism that could produce the observed symptom, keeps the
activation contract byte-identical, is byte-fresh in `dist`, is covered by a genuinely red-on-`c0397fb`,
green-on-final test, and does not weaken or delete a single pre-existing assertion. The three P3s are
bookkeeping/coverage hygiene and one accepted residual; none blocks the batch.

freeze — P0 0 / P1 0 / P2 0 / P3 3
