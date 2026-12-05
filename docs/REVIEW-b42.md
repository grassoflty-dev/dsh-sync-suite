> **STATUS: CLOSED — superseded by `docs/REVIEW-b43.md` (2026-12-05).** This file is the unfinished turn-1
> premises audit of a designer that died before completing the batch; it is kept for its evidence, not as a
> verdict. b43 independently re-verified its mechanism conclusion — **the fix form is (b), read through
> `ctx.get(name)`** — against the installed Cordis source, and **disagrees with one thing here**: §0.2/P-04
> tolerated a try-wrapped bare-read fallback (`ctx.sessionController`) for a hypothetical host without
> `ctx.get`. The standing requirement is that a plugin which does not `inject` a service must not read
> `ctx.<service>` at all, so b43 removed that fallback and made the shipped-artefact pin exact. The batch's
> final verdict, counts and residual risks live in `docs/REVIEW-b43.md`.

# b42 review — `E_HOST_UNAVAILABLE`: inject-free `sessionController` resolution

Reviewer: `planner-b42/review-b42`, route `dsh-opencode-go` / `deepseek-v4.1-flash` / high. **Read-only**: I wrote no
file except this one. Turn 1 = preconditions audit (below). The implementation is being written *while* I audit: at
22:49 `git status` showed only `M packages/dsh-dots/src/index.ts`; at 22:53 it showed additionally
`?? packages/dsh-dots/test/chat-adopt-host-resolution.test.mjs` (mtime 22:53:35). So no diff is reviewed in turn 1 and
later line numbers of edited files may shift by a few lines.

Base: repo HEAD `c0397fb` (`[docs/VERIFICATION] 追加 15.27…`). Inputs read: `项目理解.md` (through §4.0f),
`docs/CHAT-DECLARATION.md` (§3/§6/§7), `docs/VERIFICATION.md` §15.25–§15.27, `packages/dsh-dots/src/index.ts`
(HEAD + worktree), `src/chats/adopt.ts`, `src/sync/bootstrap.ts` (`:200-228`, `:460-569`), the two pinned tests, and the
installed Cordis source extracted at `.tmp/b42/asar/dsh/node_modules/@deepseek-ai/cordis/src/`.

## Phase 0 — premises audit

### 0.1 The mechanism, established from the installed source (not from the designer's word)

| # | Claim | Verdict | Anchor |
|---|---|---|---|
| M1 | `ctx.<service>` is a Proxy read that resolves only names the plugin declared in `inject`; anything else **throws** | **VERIFIED** | `reflect.ts:144-184`; `:167` (`fiber.committed?.[prop]`), `:172-175` (inject-but-inactive error), `:176` (`if (!fiber.runtime) throw error`), `:181-183` (`enhanceError` rethrow) |
| M2 | `fiber.committed` contains **only** inject dependencies, so a provided-and-ACTIVE service is still invisible to a non-injecting plugin | **VERIFIED** | `fiber.ts:196`, `:330`, `:682` (`committed = { ...this._store }`); `_store` is filled by `_checkImpl` (`:603-615`) which `notify` calls only for `name in fiber.inject` (`reflect.ts:340`), and `_refresh` derives the epoch from `Object.keys(this.inject)` (`fiber.ts:617-628`) |
| M3 | The throw is **deterministic**, not a "not mounted yet" race: it also throws when the service *is* provided and its provider fiber is ACTIVE | **VERIFIED (measured)** — probe: plugin `inject=['webServer','connection']`, provider supplies `sessionController` and is ACTIVE, bare read ⇒ `Error: cannot get property "sessionController" without inject`, before *and* after the provider appears | same anchors + probe |
| M4 | `ctx.get(name)` is the sanctioned inject-free read: always present (`mixin('reflect', [...]`, `reflect.ts:233`), returns the value, `undefined` when absent, and never throws for absence | **VERIFIED (measured)** — absent ⇒ `undefined`; `ctx.get.call(ctx, …)` ⇒ same object a provider registered **later**; `ctx.get` was a `function` inside a plugin that injects only two names | `reflect.ts:239-257` (`get(name, strict=true)` → `_getImpl` → `store[key]`), `context.ts:29` (the reflection layer "backing the context proxy (`ctx.get`, `ctx.provide`, …)") |
| M5 | `strict` filters on the **providing fiber's state** only, not on a `check()` predicate | **VERIFIED (measured)** — a service provided with `check: () => false` is still returned by `ctx.get(name)` (strict default) | `reflect.ts:251-257` (`if (strict && impl.ctx.fiber.state !== FiberState.ACTIVE) return`) |

Consequence for the live falsification in §15.27: since the plugin's `inject` is `['webServer','connection']`
(`src/index.ts:80`), **every** `ctx.sessionController` read throws — at activation, at cycle time, and forever after —
and `hostSessionAdopterOf`'s `try/catch` (`chats/adopt.ts:520-527`) turns that throw into `null`, hence
`E_HOST_UNAVAILABLE` at `adopt.ts:533`, which is exactly the shape §15.27.3 recorded twice. The mechanism is now
proven at source level; §15.27.5's "strongest inference, not direct observation" is upgraded to **derived from the
installed runtime, reproduced in-process**, though still not observed inside the live host (see P-12).

### 0.2 Which fix form is correct, and what each one costs

The choice is between (a) adding `'sessionController'` to `export const inject`, (b) reading through `ctx.get(name)`
inside the existing lazy closure, and (c) a child `ctx.inject(['sessionController'], scope => …)` fiber.

**Verdict: (b).** Reasons, in order of weight:

1. **The service is optional by contract, and the plugin must not be gated on it.** `inject` is the activation gate:
   a plugin whose injected impl is missing stays `PENDING` and `apply()` never runs (`fiber.ts:617-628`,
   `registry.ts:71-85`). Measured: a plugin with `inject: ['webServer','connection','sessionController']` stays
   `state 0 (PENDING)` and `apply` is not called until the service is provided. That would make the whole plugin
   (RPC routes, timeline tools, remote access, v2 timer) hostage to one optional host service — the opposite of the
   file header's rule (`index.ts:12-14`: keep `inject` at `['webServer','connection']` so a missing optional service
   never deactivates the plugin).
2. **It changes a pinned contract.** `test/confirm-gate.test.mjs:208` is an order-sensitive
   `assert.deepEqual(index.inject, ['webServer','connection'])`; `test/activation-first-pull.test.mjs:334` is a
   sorted `assert.deepEqual([...inject].sort(), ['connection','webServer'], 'inject 声明必须覆盖 apply 用到的服务')`.
   Adding a name reddens both. Neither may be weakened (repo rule), and retargeting them would be exactly the
   assertion-relaxation this review is supposed to reject.
3. **(b) costs nothing and is what the sibling plugin does.** `dsh-codex-subscription/lib/index.js:18463` reads
   `controller: () => ctx.get?.("sessionController")` — a lazy closure per call — and it works today in the same
   profile. Its `inject` is a 7-name list of *mandatory* services (`:17846-17854`); `sessionController`, `agents`,
   `permissionPresets`, `workspaceRegistry` are all read through `ctx.get` because they are optional/late. That is
   the house pattern: inject what you cannot work without, `get` what you can.
4. **(c) is correct Cordis but more machinery than the seam needs.** `ctx.inject([...], cb)` (as used for `tools`,
   `index.ts:110-113`) creates a child fiber that activates when the service arrives; it would require rebuilding the
   adopter when the child activates (a second wiring path) whereas the per-call closure already re-resolves on every
   `create` (`adopt.ts:529-540`), which is the property §3.2 relies on ("服务晚到也能用上"). (c) buys dependency
   *observation*, which nothing here consumes.

**Not a valid fix**: making the bare read "safe" by pre-warming the service at activation — M3 shows the read throws
even when the service is present, so only the read *form* matters, not its timing.

**Premise corrections for the designer (one is already false in a shipped doc):**

* **FALSE in §15.27.4 (item 4)**: "同 profile 里另一个能工作的插件用空注入" — `const inject = []` is **not** what
  `dsh-codex-subscription` does. Its `inject` is `["llm","credentials","settings","web","loader","tools","attachments"]`
  (`lib/index.js:17846-17854`). Only the *read form* is the shared fact. If §15.28 restates "inject = []", it ships a
  falsifiable falsehood; it must be corrected to "injects its mandatory services and reads the optional
  `sessionController` through `ctx.get`".
* **`ctx.get` does not honour availability predicates** (M5). Do not claim in code comments or docs that it "only
  returns an available implementation" in the `check()` sense; the only filter is the provider fiber's state.
* **A drift to avoid**: `index.ts:130` (worktree) cites `chats/adopt.ts:520-533` for the swallowed error; the
  `try/catch` is `:524-526` and the throw is `:533`. Doc claims must cite lines that exist after the change (P-16).

### 0.3 Numbered preconditions for Phase 1 (each falsifiable)

| # | Precondition | How to falsify |
|---|---|---|
| P-01 | `export const inject` is **byte-identical** to HEAD (`['webServer', 'connection']`) in the final tree | `git diff -U0 -- packages/dsh-dots/src/index.ts \| Select-String 'inject ='` ⇒ no such hunk; `git show HEAD:packages/dsh-dots/src/index.ts \| Select-String 'export const inject'` |
| P-02 | No `ctx.inject([...'sessionController'...])` (or any inject-scope) is introduced for this service anywhere in `src/**` | `git grep -n "inject(\[" -- packages/dsh-dots/src` before/after: same set of call sites (`tools` only) |
| P-03 | The fix resolves through `ctx.get` per call, and both HEAD bare reads are covered: `index.ts:182` (`promptSessionController`) and `:274` (`sessionAdopter`) | `git show HEAD:…/index.ts \| Select-String 'ctx.sessionController'` ⇒ 2 hits; after the fix ⇒ 0 bare reads outside `sessionControllerOf` |
| P-04 | `sessionControllerOf` is correct in all four cases: `get` returns the service; `get` returns `undefined`; `get` throws; `get` is absent (old host) — none of them throws upward | read the function; the new test must cover ≥3 of the 4 (the fake ctx must contain a **getter that throws**, per P-05) |
| P-05 | The new test's fake ctx is faithful to Cordis: `sessionController` installed as an **own accessor that throws** `cannot get property "sessionController" without inject`, not a plain missing property, and `get` present | `test/chat-adopt-host-resolution.test.mjs:152-160` (already written at 22:53) — confirm it survives the final tree and that the throw happens through `Object.defineProperty`, not `undefined` |
| P-06 | The new test pins the **injection** contract, not a happy path: `inject` still exactly 2 names, no activation-time dependency (apply succeeds with **no** sessionController on the fake ctx), and no `ctx.inject` for it | grep the final test for the three assertion classes; red-proof must show it red on pre-fix wiring |
| P-07 | Red proof exists and is honest: the new test fails against the **pre-fix** `dist` and passes only after a rebuild | `.tmp/b42/test/red/*` present; `Select-String packages\dsh-dots\dist\index.js -Pattern sessionControllerOf` ⇒ 0 **before** build, ≥1 after |
| P-08 | `dist` is rebuilt from the final `src` before the suite is claimed green; the stale b40 dist is not used as evidence | `dist/index.js` mtime > newest `src` mtime; today it is `2026-12-04 00:08:06` local (= `distBuiltAt 2026-12-03T16:08:06.675Z`) and contains **0** `sessionControllerOf` |
| P-09 | `E_HOST_UNAVAILABLE`'s two production sites are unchanged and correctly described: `adopt.ts:347` (`ports.host === null`) and `adopt.ts:533` (controller null / no `create`); the adopter object is never null, so the live code was `:533` | `git diff -- packages/dsh-dots/src/chats/adopt.ts` ⇒ empty (this batch must not need it) |
| P-10 | No live claim: the running host (pid 4412, started 2026-12-04 20:41:55, `distBuiltAt 2026-12-03T16:08:06.675Z`) has **not** loaded the fix | `.tmp/b42/live/host-load.json` unchanged; any §15.28 wording implying live validation is a P1 |
| P-11 | Assertion accounting: HEAD has **102** plugin test files / **7,181** `assert.`; the batch is additive (new file only) and weakens/deletes nothing | `git show HEAD:packages/dsh-dots/test/...` count vs worktree; list every changed test file |
| P-12 | Gates are re-run by me, not taken from the designer: `node --test "test/*.test.mjs"` (expect ~1,235 / 0 fail / 2 skip) and `node node_modules/typescript/bin/tsc -p packages/dsh-dots/tsconfig.json --noEmit` (exit 0 from repo root) | run them; record exact counts |
| P-13 | Cleanup invariants: no leftovers from §15.27's probe (declaration file, `chats/**`, session dirs); the sync clone is at `cf21a76` == `origin/main`, `git ls-files` = 13, `git status --porcelain` empty; host session ids = 1,112 lines unchanged | compare against `.tmp/b42/live/{git-*,session-ids-before.txt,state-before.json}` (baseline: lastSyncAt `2026-12-04T14:47:32.309Z`, `chatAdopt: null`) |
| P-14 | The durable docs are falsifiable and true: §15.28 states the root cause as *source-derived* (`reflect.ts:167-178`, `fiber.ts:682`) + in-process reproduction, keeps "live not restarted ⇒ unverified" explicit, and does not repeat the `inject = []` error | read §15.28 and `MODULES.md`; check each claim's citation resolves |
| P-15 | The fix does not change the `SessionControllerLike \| null \| undefined` contract consumed by `rpc.ts:204,339-341` (`undefined` and `null` must stay equivalent to "absent") | read `sessionControllerOf` + `rpc.ts` consumer |
| P-16 | Every file:line cited in the new code comments and docs resolves to the intended construct in the **final** tree (no `adopt.ts:520-533` style drift) | spot-check each citation |

### 0.4 Phase 1 readiness

Ready, with two gating questions for the designer before I can freeze:

1. **Is `dist` part of this batch?** The tests import `../dist/index.js`
   (`activation-first-pull.test.mjs:35`, `confirm-gate.test.mjs:207`), so a source-only change is invisible to the
   suite; the red/green proof and the suite numbers are meaningless until `node scripts/build.mjs` runs. If `dist` is
   not rebuilt, the verdict must be `reject` on P-07/P-08, not "green".
2. **Does the batch touch `src/chats/adopt.ts`?** It should not need to. If it does (e.g. to thread a lookup seam),
   P-09 applies and the change must keep both `E_HOST_UNAVAILABLE` sites and their words intact.

I will run the suite, `tsc`, the dist check and the red-proof inspection myself on the final tree; I will not edit
anything to make them pass.

Disclosure: to reproduce M3–M5 I ran two throwaway Node probes against the **real** extracted Cordis runtime. One
scratch file was briefly written under `.tmp/b42/mech/` (deleted seconds later; net zero change) and the second used
`$env:TEMP` (also deleted). No source, test, doc, `dist` or other `.tmp` file was modified.
