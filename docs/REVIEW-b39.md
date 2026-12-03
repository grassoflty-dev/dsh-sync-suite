# REVIEW-b39 — `mod-plugin-chat-create-cause` + `mod-app-chat-ack-and-ff` + `mod-app-chat-declaration-copy`

ROUTE: reviewer-b39 → dsh-opencode-go/deepseek-v4.1-flash/high

**VERDICT: `freeze-with-fixes` — P0 0 / P1 1 / P2 3 / P3 7.**

The three modules are coherent and the D-1 fix is the right shape: the bridge now materialises the
paths a fast-forward changed, protects local dirty paths, and rolls the branch back if the checkout
throws. Both of the phase-1 data-loss mechanisms are closed **for a tablet that is already in sync**,
and I re-ran the new tests against the old bridge to confirm they are real guards: all six fail on
`7e8599e`, FF-01 with "快进后 ack 必须落到工作树（D-1 的修复点）" and FF-02 with "桌面导出的会话行不得被平板的
下一轮提交退回旧 blob" (`.tmp/b39/reviewer/red-proof.out`). The one P1 is that the repair
is scoped to `HEAD..origin/main`, so it does **not** heal the state the user's tablet is actually in
right now (`refs/heads/main` advanced, index stale, b38 §15.25.5) — the first commit after installing
this build still deletes the desktop's ack from `main`. The three P2s are a `protect` set that includes
a file the union does not own (`chats/index.jsonl`), four stale 24 h / 5-cap claims in
`docs/CHAT-APP.md`, and `docs/MODULES.md` §7.24's claim that a later desktop push heals the stale device
(it does not — probe 6). No P0: timeline data is never at risk (the union rewrites day files), and the
durable loss is limited to write-once ack files.

## 1 Method

Read at the frozen tree (`git rev-parse HEAD` = `7e8599e2e051c910e4dd385d9599859b5719c0fb`,
`git status --porcelain` = 19 modified + 6 new paths: the Lead's 18+5 scope, plus `docs/MODULES.md`
§7.24 which appeared during the review, plus this file; nothing committed):

- Bridge: `git-bridge.js` (`protectPathsFromJson` :772-796, `changedPathsBetween` :2516-2545,
  `fastForward` :2660-2719, `resetHard` :2762-2776) and the whole diff.
- App: `model/syncCycle.ts` (:143-158, :698-725, :810-840), `services/gitRunner.ets` (:156-172),
  `services/syncProtocolStore.ets` (:552-566), `model/chatAckRead.ts` (all), `services/chatRequestStore.ets`
  (:280-360, :424-466), `model/chatRequest.ts` (diff + :60-160, :520-690), the three UI diffs.
- Plugin: `src/chats/requests.ts` (diff + :40-210, :330-430), `src/chats/createChat.ts` (diff + :100-160,
  :300-360, :450-500), `dist/chats/{requests,createChat}.js` (spot-checked for the new constants),
  `test/chat-create-cause.test.mjs` (all 472 lines), the two retargeted plugin tests.
- Docs: `docs/CHAT-DECLARATION.md` (all), `docs/CHAT-APP.md` diff + §9.1–9.5, and `docs/MODULES.md` §7.24
  (added by the Lead **after** the freeze message — it was not in the scope list; reviewed anyway because
  it registers this batch and states a boundary that contradicts P1-1).

Re-ran myself (captures in `.tmp/b39/reviewer/`):

- `node --test "apps/arkui-schedule/tools/test/*.test.mjs"` → **3,601 / 3,601 pass / 0 fail / 0 skip**, exit 0 (`app-suite.out`).
- `node --test --test-concurrency=1 "test/*.test.mjs"` in `packages/dsh-dots` → **1,229 / 1,227 pass / 0 fail / 2 skip**, exit 0 (`plugin-suite2.out`).
- `node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json` → exit 0 (`tsc.out`).
- `node apps/arkui-schedule/tools/validate-app.mjs` → 8/8, exit 0 (`validate.out`).
- `node apps/arkui-schedule/tools/overlay.mjs status` → `applied=false`, `orphans=0` (`overlay.out`).
- Rule 9 log `apps/arkui-schedule/.build-logs/build-20261203-202620.log`: `Finished :entry:default@CompileArkTS... after 2 min 3 s 21 ms` ×1, `UP-TO-DATE … CompileArkTS` ×0, `\bERROR\b` ×0, `BUILD SUCCESSFUL in 2 min 38 s 404 ms`; mtime 20:29:07 > newest source 20:25:21. **Passes.**
- Assert census (same regex, `git show 7e8599e:…` vs working tree): app **15,342 → 15,457 (+115)**;
  plugin **7,108 → 7,183 (+75)**. The brief's 7,184 is one high (see P3-6).
- **Adversarial probes** (`.tmp/b39/reviewer/probe.mjs` → `probe.out`): the same in-vm bridge harness the
  shipped tests use, driving the b38 device state, a mid-way checkout failure, a deleting ff, a protected
  path the desktop changed, a dirty `chats/index.jsonl`, and a later behind-ff. Results in §3.

I did not modify src/test/dist, ran no git write command, and touched nothing under `~/.dsh`.

## 2 Gates (all green, independently re-run)

| Gate | Claimed | Measured | OK |
| --- | --- | --- | --- |
| app suite | 3,601 | 3,601 / 3,601 / 0 / 0, exit 0 | ✓ |
| plugin suite | 1,229 / 1,227 / 0 / 2 | 1,229 / 1,227 / 0 / 2, exit 0 | ✓ |
| `tsc -p tools/tsconfig.json` | exit 0 | exit 0 | ✓ |
| `validate-app.mjs` | 8/8 | 8/8 (70 JSON5, 673 imports, 928 static, 12 pages, 2 rawfile) | ✓ |
| `overlay status` | `applied=false` | `applied=false`, `orphans=0` | ✓ |
| Rule 9 log | elapsed ×1 / UP-TO-DATE ×0 / ERROR ×0 / SUCCESS | identical, mtime newer than source | ✓ |
| app `assert.` | 15,342 → 15,457 | 15,342 → 15,457 | ✓ |
| plugin `assert.` | 7,108 → 7,184 | 7,108 → **7,183** (+75) | off by 1 (P3-6) |

Note: my **first** plugin run (`node --test "test/*.test.mjs"`, default concurrency) hung for ~10 min at
the same output offset (idle process, last line from the `remote/**` integration file) and had to be
killed; the serial rerun was green in 197 s. The Lead's own default-concurrency run was green, so I treat
this as an environment flake, not a defect — but it should go to `docs/FLAKES.md` rather than be forgotten.

## 3 Findings

### P1-1 — The fix repairs `HEAD..origin/main`, not `index..HEAD`: the device's current stale index is never healed, so its next commit still deletes the ack

- **File:line:** `apps/.../resources/rawfile/git/git-bridge.js:2680` (early return when
  `before === target`), `:2695` (`changedPathsBetween(git, root, before, target)`),
  `apps/.../model/syncCycle.ts:706-720` (step 3 runs only when `headRelation() === 'behind'`).
- **What fails:** the checkout path set is the diff between the *current HEAD* and `origin/main`. Any
  file that is already in HEAD but missing from the index — i.e. everything a **previous, unfixed**
  fast-forward brought in — is outside that diff and is never materialised. The b38 tablet is exactly in
  that state (§15.25.5: `refs/heads/main == refs/remotes/origin/main == 2aac734`, `.git/index` still the
  19:16 one, no `.ack.json` in the worktree). On the next cycle `headRelation()` returns `equal`, step 3
  is skipped, and the bridge's `fastForward` returns early (`ok:true`, no writes). The next
  `git.commit` builds its tree from the stale index with the new HEAD as parent, so the commit
  **deletes `chat-requests/<id>.ack.json`** and reverts `chats/index.jsonl` to the tablet's old copy.
  A *later* behind-ff does not help either: it only materialises the paths changed in that newer
  commit (probe 6).
- **Evidence (`.tmp/b39/reviewer/probe.out`):**

  ```
  PROBE 1 (b38 state: refs advanced by the old ref-only ff)
    after the OLD ref-only ff: HEAD=5d39bcc origin=5d39bcc ackInWorktree=false index=569B
                               status="D  chat-requests/…ack.json  M  chats/index.jsonl"
    headRelation would be    = equal (step 3 SKIPPED)
    new bridge fastForward   = {"ok":true,...}            (no repair)
    next commit tree has ack = false
    diff                     = ["D chat-requests/…ack.json","M chats/index.jsonl","A timeline/…"]
    chats/index.jsonl in next commit = ""                  (the tablet's stale copy)

  PROBE 6 (same state, then a NEW desktop commit → a real behind-ff)
    headRelation = behind (ff WILL run) | HEAD bdb6f90… | origin b9e7dff…
    after the later behind-ff: HEAD=b9e7dff origin=b9e7dff ackInWorktree=false index=496B
                               status="D …ack.json  M chats/index.jsonl"
    later commit materialised = true        ← the new path IS checked out
    ack in worktree/index     = false       ← the older stale entry is NOT
    next commit diff          = ["D …ack.json","M chats/index.jsonl","A timeline/2026-12-06/…"]
  ```

- **Blast radius, stated honestly:** schedule data is safe — the union rewrites `timeline/**` day files
  from remote blobs ∪ local text before the commit. The durable loss is the ack (write-once: the desktop
  never rewrites it, so once deleted from `main` it is gone) and, until the desktop's next export, the
  chat index rows (the exporter regenerates them: `exportChats.ts:452-477` exports on `payload-missing`
  or a missing index row, so this part self-heals). This is still the exact file the batch exists to
  protect, deleted silently on the exact device that motivated the batch.
- **Minimal fix:** extend the checkout set with the *index* backlog, not just the commit diff. In
  `fastForward`, after the merge, also read `git.statusMatrix({fs, dir})` and take every row where
  `stage !== 1 && workdir === stage` — index and worktree agree with each other but differ from HEAD, i.e.
  the pure "the index lagged a previous ff" shape (the ack row is `[1,0,0]`, a stale-content row is
  `[1,2,2]`; a genuinely dirty file is `[1,2,1]`/`[1,2,3]` and stays out). Subtract `protect` and union
  those paths into `filepaths`. The same repair must run when
  `headRelation() !== 'behind'` (call a new `repairWorktree` op, or run it unconditionally at the start of
  the cycle) — otherwise a device that never goes behind again stays broken. Regression test: build the
  b38 state with `git update-ref` (no checkout), run the cycle, then assert the next commit's tree still
  contains the ack; that test is red on this tree and green with the fix.

### P2-1 — `protect` includes `chats/index.jsonl`, which the union does not own, so a dirty hide file still lets the next commit revert the desktop's rows

- **File:line:** `apps/.../model/syncCycle.ts:706-720` (`protect = await dirtyPathsOf()` = *all*
  statusMatrix rows), `apps/.../model/syncUploadScope.ts:272-289` (`chats/index.jsonl` is always
  uploadable), `apps/.../services/chatStore.ets:352` (hide reads/appends that same worktree file).
- **What fails:** if `chats/index.jsonl` is dirty at ff time (a hide whose commit failed — the only way
  it can be dirty), it is protected, so the ff skips it and the desktop's newer blob never lands. The
  cycle then stages it (upload exception) and commits the stale copy — silently dropping every row the
  desktop exported since the tablet's last materialised state. Probe 5:

  ```
  fastForward = {"ok":true} ; chats/index.jsonl after ff = {"id":"chat-hidden"}
  diff = ["M chats/index.jsonl"] ; chats/index.jsonl in commit = {"id":"chat-hidden"}
  ```

- **Why it matters more than the timeline case:** timeline paths are protected *correctly* (the union
  rewrites them); `chats/index.jsonl` has no union, so "protect" means "keep the stale bytes and commit
  them". The alternative failure (letting the checkout overwrite the hide line) loses data the user was
  already told had failed, and loses it visibly; the current choice loses *desktop* data with no signal.
- **Minimal fix:** compute `protect` as `dirtyPaths ∩ (timeline/** ∪ chat-requests/cr-*.json)` — the
  paths this cycle will actually re-derive or commit — and leave `chats/index.jsonl` out of it. (If the
  hide line must survive, the cycle would have to re-append it after the checkout; that is a merge, not a
  protect.)

### P2-2 — `docs/CHAT-APP.md` still states the 24 h expiry and the 5-request cap that this batch deleted

- **File:line:** `docs/CHAT-APP.md:215` ("过期 | `now - createdAt >= 86_400_000` … | 插件（写回执）"),
  `:251` ("24 h 后显示「可能没有创建会话」"), `:261` ("两台平板各自最多 5 条 pending"), `:265`
  ("行回落成 pending → 过期").
- **What fails:** the plugin no longer has `REQUEST_TTL_MS`, no `expired` write branch
  (`packages/dsh-dots/src/chats/requests.ts` — `REQUEST_TTL_MS`/`REQUEST_EXPIRED_*` removed,
  `verdictOf` ignores `nowMs`), and the tablet no longer self-expires or caps
  (`model/chatRequest.ts:77`, `:637`; `createRefusal`/`MAX_PENDING_REQUESTS`/`REFUSE_PENDING_CAP` deleted).
  A maintainer reading the contract would re-introduce exactly the consent semantics the batch removed,
  and §9.5.7 tells them a pending row can turn into "expired" when it cannot.
- **Minimal fix:** rewrite the four spots: "过期 | 本端不再写 `expired`（历史回执仍可读）| 无";
  §9.5.1 drop the "24 h 后…" clause (the row stays pending); §9.5.5 delete the per-device cap sentence;
  §9.5.7 change "→ 过期" to "→ 一直 pending".

### P2-3 — `docs/MODULES.md` §7.24 says the stale device heals on the desktop's next push; it does not

- **File:line:** `docs/MODULES.md:1517-1518` — "已处于「ref 已快进、index 仍旧」的现存设备不会被本批自动治好
  —— 对齐只在一次新的快进时触发（**电脑端下一次推送即触发**）".
- **What fails:** the parenthetical is wrong. A new desktop push makes the tablet `behind`, but the ff's
  checkout set is `changedPathsBetween(before, target)` — only the paths that *that new commit* changed.
  The ack added by the older commit stays outside the set and stays out of the index; the next tablet
  commit still deletes it (probe 6: "later commit materialised = true", "ack in worktree/index = false",
  next diff `D …ack.json`). The sentence would let the batch ship believing one more desktop push heals
  the user's device, so the migration repair in P1-1 would never be scheduled.
- **Minimal fix:** either correct the sentence to "只有本批之后产生的改动会被对齐；现存设备需要一次
  `repairWorktree`" and register the repair as required, or implement P1-1's repair (preferred).

### P3-1 — The object fallback is gated on "worktree text is empty", not on "worktree text parses"

`services/chatRequestStore.ets:338` only asks the port when `worktreeText.length === 0`. A truncated or
half-written worktree ack (non-empty, unparsable) makes `parseAck` return null and the row stays pending
even though `origin/main` holds a good copy. Minimal fix: try `parseAck(worktreeText)` first and fall
back to the object when it is null or the `requestId` mismatches.

### P3-2 — `protect` can be silently truncated at 100 rows

`GitSyncService.ets:1690-1711` returns the bridge's `changed` rows verbatim and the bridge caps them at
100 (`git-bridge.js:2431`: `report.changed = status.changed.slice(0, 100)`). With more than 100
dirty paths the remainder is not protected and a `force:true` checkout overwrites it. Narrow (the tablet
rarely has 100 dirty files) but silent. Minimal fix: raise/parameterise the cap for the protect call, or
refuse the ff when `changedCount > changed.length`.

### P3-3 — `entries()` now performs up to two bridge round-trips per ack-less declaration, with no cap

The 5-request cap was removed in this batch (`chatRequestStore.ets:374-400`), and each row without a
worktree ack calls `showMain` then `showHead` (`:296-320`). A user with 30 declarations pays ~60 async
WebView calls on every list refresh. Minimal fix: memoise per `(id, origin/main oid)` for the refresh, or
cap the object reads at `MAX_REQUESTS_PER_CYCLE`-scale.

### P3-4 — The fast-forward checkout is outside the write lock, so it can race `hideChat`

`syncCycle.ts:706-720` runs before `runGitWrite` (`:828-837`), while `chatStore.hideChat` writes
`chats/index.jsonl` and then commits under the same lock (`chatStore.ets:331-360`). A hide written
between `dirtyPathsOf()` and the checkout can be overwritten by the checkout and then committed by
`hideChat`, which still returns `ok:true` — the hide silently does not apply. Minimal fix: take the same
write lock for the ff's checkout (or re-read the file after the checkout inside `hideChat`).

### P3-5 — `DETAIL_EXPIRED` still tells the user a 24 h rule that no longer exists

`model/chatRequest.ts:137` ("已过期：24 小时内没有收到电脑的处理结果，可能没有创建会话") is only reachable
from a historical `expired` ack, which is a defensible decision (`docs/CHAT-DECLARATION.md` §5), but the
sentence reads as a live rule. Minimal fix: "这条历史回执写于旧规则（24 小时）…" or keep the fact and drop
the "24 小时" clause.

### P3-6 — The plugin assertion count is one high

Measured with the same regex the Lead used (`assert\.` over `test/*.test.mjs`, `git show 7e8599e:` vs
working tree): 7,108 → **7,183** (+75), not 7,184. The app number (15,457) is exact. No test was
weakened or deleted, so this is a reporting slip only.

### P3-7 — Stale comments quote the deleted pending sentence

`pages/panes/CloudChatPane.ets:164` ("同一屏上的请求行还写着「已请求，等电脑处理」"), `pages/Chats.ets:167`
(same), and `tools/test/chatAckFromObjects.test.mjs:211-212` (comment says a whitespace-only object text
"永远不能把工作树里的回执挤掉", while the assertion on `:212` requires the opposite: `'  '` wins as
`source:'object'`). Comment-only; the assertions are correct.

## 4 Module-by-module

### 4.1 `mod-plugin-chat-create-cause` — accepted

- `causeOfHostError` reads only `error.code`, exact-matches three host codes, everything else `failed`
  (`requests.ts:177-190`); `ackFieldsOfCause` is the only source of code+message pairs (`:199-210`);
  the phase re-validates in `sessionFailureAck` against six frozen pairs (`createChat.ts:109-127`), and
  the adapter translates once (`:463-470`). Two gates, both text-free: **no host string can reach the ack**.
- CCC-01…06 are honest and adversarial (rogue code with a forged message, `sessionId` shapes,
  byte-exact ack lines, a 300-byte ceiling, a leak scan for `secret`/`token`/path fragments).
- The four new codes satisfy the tablet's new shape rule and are ≤200 chars / single-line, so the
  coupling I flagged in phase 1 is closed on both ends.
- `expired` is read-only on the plugin side (`ChatAckStoredState`, `parseChatAck:340`) and the write path
  can no longer produce it — matches the app's asymmetric rule.

### 4.2 `mod-app-chat-ack-and-ff` — accepted with P1-1/P2-1/P3-1/P3-2/P3-3/P3-4

- The bridge change is the right shape: diff `before..target`, drop `protect`, `checkout(force:true,
  filepaths)`, roll the ref back on any failure (`git-bridge.js:2695-2721`). Probes confirm: a deleting
  ff removes the file from worktree *and* index (probe 2); a mid-way checkout failure leaves the ref
  rolled back with a partially updated index and the next ff converges (probe 3: `A ack` → retry → clean);
  a protected path keeps its local bytes and the other paths still land (probe 4). Untracked files outside
  the path list are untouched by construction (isomorphic-git computes ops only for the listed paths; the
  phase-1 full-checkout fixture H is the wider case and kept the untracked request file).
- The rollback is the correct call for the wedge I raised in phase 1, and FF-04 proves the branch goes
  back so the next cycle still sees `behind`.
- The ack read (worktree first, `origin/main` blob, `HEAD` blob) is a reasonable defence in depth; the
  source flag only rewrites the `created` detail, and the 3-argument `entryOf` is byte-identical
  (CR-25 pins it).
- What is missing is only the *backlog* repair (P1-1) and the `protect` scope (P2-1).

### 4.3 `mod-app-chat-declaration-copy` — accepted

- `DETAIL_PENDING` / `CREATED_TOAST` / the block title no longer describe an approval or a wait
  (`chatRequest.ts:109`, `Chats.ets:100`, `CloudChatPane.ets:67`); the pending row now states what the
  tablet actually did ("已写进共享仓库") and what happens next ("电脑下次同步会建好").
- The 24 h self-expiry, the 5-request cap and the refusal copy are gone from the app; the plugin's TTL,
  `expired` write branch and `REQUEST_EXPIRED_*` are gone from the plugin; a stored `expired` ack is still
  parsed and rendered (deliberate asymmetry, documented in `CHAT-DECLARATION.md` §5).
- `docs/CHAT-DECLARATION.md` is a real decision record: it separates "what ships tonight" (§5) from the
  protocol change (§3) and does not claim the latter landed. Its host-API citations
  (`@deepseek-ai/dsh-api-session-controller/lib/index.js:724-770`) could not be re-verified from this
  session (the installed `app.asar` is a single archive; I could not read the referenced file), so those
  two citations remain the author's evidence, not mine.
- No user-visible string left in the three touched files reads as consent; the only survivors are
  internal reason strings (`REASON_ACKED`, `WRITE_FAILED`) and the historical `DETAIL_EXPIRED` (P3-5).

## 5 Test integrity (no weakened pins found)

- **CR-14 case 7** `E_UNKNOWN` → `e_unknown`: the old case pinned the closed-set rule; the new rule makes
  `E_UNKNOWN` legal, so the case is retargeted to a shape violation (lowercase), with the rationale in a
  comment. **CR-24** adds 7 known codes (positive), a future code (forward compatibility), 6 rejects
  (empty / lowercase / prefix-only / digit-first / 70 chars / newline), 3 boundary lengths and a
  `sessionId`-pairing check. Net: strictly stronger.
- **CR-16 / CR-20 / CR-21** are rewritten to the opposite rule with explicit rationale, and each keeps or
  increases its coverage (30-day pending, 12×30-day pending, 6 declarations, removed-API assertions via
  namespace import because a static import would throw). **CR-25/CR-26** are new and pin the 3-arg
  `entryOf` byte-equality and the port's read-only shape.
- **`gitBridgeDiagnostics:333`** widens the match window 120 → 600 chars but requires `fastForward(protect)`
  instead of `fastForward()`; stricter in substance.
- **Plugin**: CRC-03/CRQ-03a/03b/06b/08a/08b are rewritten to the new contract with new positive pins
  (a 365-day-old request is still adopted; a historical `expired` ack is still parsed and never
  rewritten; the deleted exports are asserted absent). CRC-03's historical-ack branch also proves the
  phase does not create a second session for an already-acked request.
- No test file deleted, no case dropped without a replacement, no assertion count decreased in a touched
  file. The only count discrepancy is P3-6.

## 6 Unverified / limits

- No device, no `hdc`: the D-1 fix is proven off-device with the real bridge + the vendored bundle; the
  ArkTS glue (`gitRunner.fastForward(protect)` → `v2Git`) is source-only.
- The host-side reason for the b38 create failure (D-2) is still unknown; this batch makes it *reportable*
  (`E_SESSION_PRESET_UNKNOWN` etc.), not fixed.
- The installed `app.asar` could not be inspected, so the decision record's DSH-API citations are not
  re-verified here.
- One plugin-suite run hung under default concurrency in this session (see §2); a serial run was green.
- `docs/CHAT-APP.md`'s remaining claims about the *protocol* (seven writable codes, `created` requires a
  non-empty `sessionId`, `expired` fixed to `E_REQUEST_EXPIRED`, the three whitelists in §9.4) were checked
  against the code and are correct.

## 7 Evidence index (`.tmp/b39/reviewer/`, gitignored)

| File | Content |
| --- | --- |
| `derivation.md` | phase-1 independent derivation (root cause, options, coupling, fixture) |
| `probe.mjs` / `probe.out` | 6 adversarial probes against the landed bridge (P1-1, P2-1, deletion, rollback, protect) |
| `fixture/run-fixture.mjs` / `run.out` | phase-1 reproduction with the shipped isomorphic-git bundle |
| `app-suite.out`, `plugin-suite2.out`, `tsc.out`, `validate.out`, `overlay.out` | gate captures |
| `red-proof.out` + `red/` | the new `fastForwardWorktree.test.mjs` run against the `7e8599e` bridge: 6/6 fail (FF-01 "ack 必须落到工作树", FF-02 "会话行不得退回旧 blob") |
| `base/` | `git show 7e8599e:` copies used for every baseline citation |

---

# Delta re-review (r2) — the fix round

**VERDICT (delta): `freeze-with-fixes` — P0 0 / P1 0 / P2 1 / P3 3.**

The first review's **P1-1 and both P2s are closed**, and five of the seven P3s are closed (P3-1, P3-2,
P3-3, P3-5, P3-7; P3-4 is registered on purpose, P3-6 was a reporting slip). `alignWorktree` heals the
exact b38 state, does not move refs, is idempotent, and cannot override a valid worktree ack. The one
new P2 is a second-order effect of the P3-2 fix: the ≥100-row protect refusal **aborts the whole
cycle**, so a device that comes back from a long outage with ≥100 dirty paths can never sync again
(the very state the refusal was meant to protect). Nothing in the D-1 fix itself is wrong.

## 8 Method (delta)

Read: the new bridge block (`alignWorktree` :2785-2810, `staleIndexPaths` :2580-2605,
`protectMayBeTruncated` :806-811, `fastForward`'s new backlog union :2755-2770), `syncCycle.ts:711-752`,
`gitRunner.ets:156-197`, `chatRequestStore.ets:239-400`, `chatRequest.ts` (DETAIL_EXPIRED :136),
`fastForwardWorktree.test.mjs` FF-07…10, the `docs/CHAT-APP.md` / `docs/MODULES.md` corrections.

Re-ran (captures in `.tmp/b39/reviewer/`):

| Gate | Claimed | Measured | OK |
| --- | --- | --- | --- |
| app suite | 3,605 / 3,605 / 0 / 0 | **3,605 / 3,605 / 0 / 0**, exit 0 (`app-suite-delta.out`) | ✓ |
| app `assert.` | 15,481 | **15,481** (43 + 56 new-file + 40 in `chatRequest.test.mjs`) | ✓ |
| `tsc -p tools/tsconfig.json` | exit 0 | exit 0 (`tsc-delta.out`) | ✓ |
| `validate-app.mjs` | 8/8 | 8/8 (70/673/928/12/2), exit 0 (`validate-delta.out`) | ✓ |
| `overlay status` | `applied=false` | `applied=false`, `orphans=0` (`overlay-delta.out`) | ✓ |
| Rule 9 `build-20261203-210822.log` | elapsed ×1 / UP-TO-DATE ×0 / ERROR ×0 / SUCCESS | `Finished :entry:default@CompileArkTS... after 1 min 49 s 882 ms` ×1, `UP-TO-DATE … CompileArkTS` ×0, `\bERROR\b` ×0, `BUILD SUCCESSFUL in 2 min 36 s 743 ms`; mtime **21:11:09** > newest source **21:07:20** | ✓ |
| plugin suite | unchanged | not re-run: every `packages/dsh-dots/{src,dist,test}` file is unchanged since the green serial run (mtime 20:18:23 < run at 20:42) | n/a |

Red proof (`.tmp/b39/reviewer/red-proof-delta.out`): the **updated** `fastForwardWorktree.test.mjs`
against the `7e8599e` bridge → **10/10 fail**, FF-07/FF-09 with
`{"code":"E_GIT","message":"v2Git 不支持的操作：alignWorktree"}`. The new tests are real guards.

## 9 P1-1 closed — `alignWorktree` heals the b38 state, without side effects

Probe A2 (`.tmp/b39/reviewer/probe2.out`), the exact state of the user's tablet:

```
before: ack=false status="D chat-requests/…ack.json  M chats/index.jsonl"
alignWorktree -> {"ok":true,"value":"[\"chat-requests/…ack.json\",\"chats/index.jsonl\"]"}
after:  ack=true  status=""   HEAD moved = false
second run -> {"ok":true,"value":"[]"}          ← idempotent, no churn
```

- The predicate is the one I asked for and it is correctly narrow: `head===1 && stage!==1 &&
  workdir===stage` (`git-bridge.js:2589`). Probe A4 shows the excluded shapes stay untouched:
  deleted-not-staged `[1,0,1]` → still deleted; staged-new `[0,2,2]` → kept; untracked `[0,2,0]` → kept.
  Probe A6: a binary `attachments.zip` backlog is restored **byte-exactly**.
- The cycle calls it **unconditionally** after the behind branch (`syncCycle.ts:743-750`), and
  `fastForward` now unions the same backlog into its own checkout (:2755-2770), so a device that does
  go behind gets both in one cycle.
- Red→green is pinned by FF-07 (the b38 state, next commit must keep the ack), and FF-10 pins the
  unconditional call plus the optional `GitPort` member.

## 10 P2-1 / P2-2 / P2-3 closed

- **P2-1** (`protect` scope): the whitelist lives in the bridge (`protectPathsFromJson`, :772-806) and
  admits only `timeline/**` + `chat-requests/cr-<16 lowercase hex>.json`. Probe A5 (both files
  **staged**, both in `protect`): the timeline file keeps its local bytes, `chats/index.jsonl` is
  **not** protected and is restored to the desktop's version (`{"id":"desk"}`) — exactly the intended
  asymmetry. FF-08 pins the whitelist.
- **P2-2** (`docs/CHAT-APP.md`): :215 (过期 → 本端不再写 `expired`, 强制点「无」), :251 (声明一直待建),
  :262 (没有待建上限), :268 (行回落成 pending，一直待建) now match the code.
- **P2-3** (`docs/MODULES.md` §7.24 ①): the "next desktop push heals it" claim is gone; it now names
  `alignWorktree` and matches probe A2. The §7.24 ④ row registers P3-4 on purpose.

## 11 P3 dispositions

| P3 | State | Evidence |
| --- | --- | --- |
| P3-1 parse-first | **closed** | `chatRequestStore.ets:340-380`: a worktree ack that parses *and* matches the id returns immediately (`source:'worktree'`) **before** the port is consulted, so a valid worktree ack can never be overridden by a stale object; only an unusable worktree copy falls back. |
| P3-2 ≥100 protect | **mechanism closed, consequence open** (see D-P2-1) | probe A7: 100 rows → typed refusal, nothing touched; 99 rows → proceeds and heals. FF-09 pins it. |
| P3-3 ≤32 object reads | **closed, with a residual** (see D-P3-2) | `MAX_OBJECT_ACK_READS = 32` (`chatRequestStore.ets:95`), a fresh budget per `entries()` (:254), decremented per object read (:369). |
| P3-5 `DETAIL_EXPIRED` | **closed** | `chatRequest.ts:136` now says "这是旧规则下的历史回执（24 小时未收到处理结果）"; CR-15 pins the new sentence byte-for-byte. |
| P3-7 comments | **closed** | CloudChatPane/Chats comments reworded; the AK-05 comment now says the opposite of the old one and matches its assertion (`chatAckFromObjects.test.mjs:211-213`). |
| P3-4 ff checkout vs lock | registered on purpose | `docs/MODULES.md` §7.24 ④. |

## 12 New findings (delta)

### D-P2-1 — The ≥100-row protect refusal aborts the whole cycle, so a device returning from a long outage can never sync again

- **File:line:** `git-bridge.js:809-811` (`protectMayBeTruncated`) + `:2727-2729` (fastForward refusal,
  before the merge) + `:2792-2794` (alignWorktree refusal); `syncCycle.ts:729-733` and `:743-750` turn
  the thrown typed error into `return gateFailure(...)` — the cycle ends before the union, the commit
  and the push.
- **What fails:** `dirtyPathsOf()` returns the bridge `status` rows, which are capped at 100
  (`git-bridge.js:2456` `changed.slice(0,100)`). With ≥100 dirty paths `protect` therefore has exactly
  100 entries → both ops refuse → every cycle returns `E_NOT_SYNCED` before anything is committed →
  the dirty paths can never be reduced → **permanent**. The refusal text tells the user to
  「先提交或撤销部分改动」, but the app has no commit/discard control (and the device has no shell).
- **Reachability:** a long sync outage is exactly how the count grows (while the remote is unreachable
  the cycle fails at `fetch` and never reaches step 3). Each edited day contributes 1-3 paths
  (`records.json`, `attachments.zip`, occasionally `deleted/restore/conflicts.jsonl`), so ~40-50 offline
  days are enough. b38 already had a 5-day outage.
- **Evidence:** probe A7 — `align = {"ok":false,"error":{"code":"E_GIT","message":"本机改动过多（≥100 条）…"}}`,
  `ack still missing = true`; 99 rows → `ok:true` and the ack is restored.
- **Minimal fix:** (a) make truncation a **skip**, not a failure — if `protectMayBeTruncated`, return a
  typed "degraded" result and let the cycle continue to the union/commit (the commit reduces the dirty
  count, after which the next cycle can align), or (b) stop truncating: give the dirty-paths query a
  higher cap (or a dedicated `dirtyPaths` op) so 100 rows is unreachable and the refusal stays a true
  last resort. (b) is preferable; (a) alone still leaves the backlog unhealed for one cycle.

### D-P3-1 — `[1,2,2]` is ambiguous: a staged-but-uncommitted local edit is reverted by `alignWorktree`

- **File:line:** `git-bridge.js:2589` (`workdir === stage` is treated as "stale index").
- **What fails:** probe A3 — a file the user edited **and staged** produces `[1,2,2]`, the same row as a
  file left stale by an old ref-only ff, so align force-checkouts over it: the day file went back to
  `{"v":2,"records":[]}` and the status became clean. In this app the loss is recoverable (timeline
  writes are replayed from the outbox; a staged `chats/index.jsonl` only exists after a hide whose
  commit already failed visibly), so this is a sharp edge, not a data-loss path — but it is not
  distinguishable from the backlog with `statusMatrix` alone.
- **Minimal fix:** accept it and register it (the outbox is the documented truth), or narrow the
  predicate by comparing the index blob with the blob at the *last aligned* tree (a stored
  `lastAlignedHead`), which is a larger change. At minimum add the case to the test file so the
  behaviour is pinned rather than accidental.

### D-P3-2 — The 32-read budget follows the directory listing order, so a stale-worktree device with >32 declarations starves the tail

- **File:line:** `chatRequestStore.ets:254` + `:365-369` (budget consumed inside the `names` loop,
  before the `rows.sort` at :278).
- **What fails:** when the worktree has no acks (the D-1 failure mode), only the first 32 ack-less
  declarations in `fs.listFileSync` order get object reads; the rest fall back to the worktree and stay
  `pending`. Because the listing order is stable, the same tail is starved on every refresh, so a 33rd
  declaration can stay pending indefinitely — until `alignWorktree` heals the worktree (then the acks
  are files and the budget is irrelevant). It only bites when the worktree stays stale, which after
  this batch is the ≥100-row wedge (D-P2-1) or a bridge that is not ready.
- **Minimal fix:** rotate the budget start across calls (a module-level cursor, or start from
  `Date.now() % count`), or sort `names` first and rotate; the bound itself is fine.

### D-P3-3 — Two documentation slips in the fix round

- `git-bridge.js:2519-2521`: the op list still reads `… | fastForward | addCommit | push | resetHard | …`
  and omits the new `alignWorktree` op (comment-only; the op is implemented and tested).
- `docs/MODULES.md` §7.24 asserts "plugin 7,108 → 7,183（按 `assert.` 出现次数是 7,184，差 1 在一处注释里）".
  Measured with the same regex over `test/*.test.mjs`: **7,183** occurrences; the 7,184 figure does not
  reproduce. (App numbers do: 15,342 → 15,481.)

## 13 Answers to the five delta questions

1. **Does `alignWorktree` heal the probe-6 end state?** Yes — probe A2 heals it in one call (ack back,
  status clean, HEAD unmoved) and the next commit keeps the ack (FF-07). It does not touch a
  dirty-but-unstaged edit (`[1,2,1]`, excluded by `stage===1`), untracked files (`[0,2,0]`), staged-new
  files (`[0,2,2]`) or unstaged deletions (`[1,0,1]`). The one shape it cannot distinguish is `[1,2,2]`
  (D-P3-1).
2. **Safe on every cycle?** Yes for `equal`/`behind` (ahead/diverged are refused by the gate before
  step 3). Idempotent (second run returns `[]`), no ref move, no merge, and it runs before the union, so
  it cannot fight it. The costs are a `statusMatrix` scan per cycle and the fail-closed abort on any
  checkout error / ≥100 protect rows (D-P2-1).
3. **Unconditional call with an injected port that lacks `alignWorktree`?** No behaviour change: the
  member is optional in `GitPort` and the call is guarded by `port.alignWorktree !== undefined`
  (`syncCycle.ts:743`); existing fake ports skip it (the whole app suite, including every cycle test,
  is green).
4. **Did the P3 fixes open a hole?** The parse-first rule is sound (a valid worktree ack wins before the
  port is consulted). The 32-read bound has the starvation residual D-P3-2, which only matters while
  the worktree is stale.
5. **Do the corrected doc sentences match the code?** `CHAT-APP.md` :215/:251/:262/:268 and
  `MODULES.md` §7.24 ①/④ do. The two slips in D-P3-3 remain.

## 14 Delta evidence index

| File | Content |
| --- | --- |
| `probe2.mjs` / `probe2.out` | A1…A7: clean no-op, b38 heal, `[1,2,2]` revert, excluded shapes, whitelist, binary, ≥100 refusal |
| `app-suite-delta.out`, `tsc-delta.out`, `validate-delta.out`, `overlay-delta.out` | delta gate captures |
| `red-proof-delta.out` | updated FF tests against the `7e8599e` bridge: 10/10 fail |

---

# Narrow delta (r3) — the last round

Scope: only the four items asked (the ≥100-row fix, the ack-read window, the op-list comment, FF-12),
plus a gate re-run. Everything else was reviewed in §8-14 and is unchanged.

| Gate | Claimed | Measured | OK |
| --- | --- | --- | --- |
| app suite | 3,608 / 3,608 / 0 / 0 | **3,608 / 3,608 / 0 / 0**, exit 0 (`app-suite-final.out`) | ✓ |
| app `assert.` | 15,507 | **15,507** | ✓ |
| `tsc -p tools/tsconfig.json` | exit 0 | exit 0 (`tsc-final.out`) | ✓ |
| `validate-app.mjs` | 8/8 | 8/8 (70/673/928/12/2), exit 0 (`validate-final.out`) | ✓ |
| `overlay status` | `applied=false` | `applied=false`, `orphans=0` (`overlay-final.out`) | ✓ |
| Rule 9 `build-20261203-213218.log` | elapsed ×1 / UP-TO-DATE ×0 / ERROR ×0 / SUCCESS | `Finished :entry:default@CompileArkTS... after 1 min 49 s 489 ms` ×1, `UP-TO-DATE … CompileArkTS` ×0, `\bERROR\b` ×0, `BUILD SUCCESSFUL in 2 min 40 s 316 ms`; mtime 21:35:08 > newest source 21:28:46 | ✓ |
| plugin suite | unchanged | not re-run: plugin files still mtime 20:18:23 (< my green serial run) | n/a |

## 15.1 The ≥100-row wedge — closed on the production path; two P3 residuals

- **Mechanism:** `status` keeps the 100-row display cap and gains an opt-in full list
  (`git-bridge.js:2473`), `v2DirtyPaths` passes `full:'true'` (`GitSyncService.ets:1697`), and both ops
  declare `protectFull:'true'` (`gitRunner.ets:175`, `:195`). If a caller ever omits the declaration
  while the list looks capped, the bridge **skips** instead of throwing
  (`git-bridge.js:2746-2749` fastForward, `:2812-2815` alignWorktree).
- **Verified (probe B1):** 105 dirty paths → display path 100 rows / `changedCount` 105; `full` returns
  105; `alignWorktree` with that full list proceeds and the protected timeline files keep their bytes.
  FF-11 pins exactly this, FF-09 the skip branch (ok:true + `skipped`, nothing touched).
- **Residual A (P3):** `protectFull` is *asserted*, not verified. `gitRunner` sets it unconditionally,
  so if `dirtyPathsOf()` throws or `v2DirtyPaths` returns `[]` because the status op reported
  `statusError` (`GitSyncService.ets:1702-1704`), the call still claims completeness with an empty list
  → the ff's force checkout overwrites staged edits on paths the desktop changed (probe B3: the staged
  day file came back as the remote version). The new skip valve cannot fire (0 < 100). This fail-open
  predates the round, but the new contract should carry "the list is complete" as a fact, not a
  constant: pass a completeness flag from `dirtyPathsOf`'s success, and let the bridge skip when it is
  false.
- **Residual B (P3):** the `skipped` result is returned as `ok:true` with a value the runner ignores
  (`gitRunner.ets:176`, `:196`; probe B2), so the cycle cannot tell a skipped ff from a real one. On a
  behind device with nothing to commit, the cycle can therefore return ok and stamp `lastSyncAt` while
  HEAD is still behind. Unreachable from the app today (`protectFull` is always true), so latent.

## 15.2 Ack-read window — sound

`ackReadWindow` (`chatAckRead.ts:108-121`) is a pure ring: `count = min(budget, rows)`,
`next = (start + count) % rows`, `next = 0` when `rows ≤ budget`, invalid inputs clamp to 0. The store
consumes the budget only on actual object reads (`chatRequestStore.ets:374-378`) and reads the worktree
unconditionally, so a row whose ack arrived in the worktree is seen regardless of the window; a row
outside this window is covered within `ceil(rows/32)` refreshes (AK-08: 64 in 2, 100 in 4). A shrinking
row set is re-clamped every call (`start = cursor % rows`), and the set can only shrink if a request
file is deleted — no writer does that. The cursor cannot freeze while `budget > 0` (count ≥ 1), and the
budget is the constant 32. **P3 (coverage only):** AK-08 tests the pure window, not the store loop, so
"a row disappears between refreshes" and "an ack arrives in the skipped window" are argued here rather
than pinned.

## 15.3 Op-list comment — one op still missing

`git-bridge.js:2537-2541` now lists `alignWorktree` ✓, but the enumeration still omits **`listDays`**
(14 ops implemented, 13 listed). Pre-existing omission, comment-only. **P3.**

## 15.4 FF-12 — honest pin; the replay justification does not cover its own fixture

The test asserts the reversion itself (`timeline/schema.json` is back to the HEAD bytes) and its title
says 已登记边界（不修）— it does not hide the behaviour. **P3:** the comment justifies it with
"改动本身还在仓库外的 outbox 里，下一轮会重放", which is true for `timeline/<date>/records.json` (the
outbox keeps the intent until a successful push, and `unionDay` replays it) but **not** for the file the
test uses: `timeline/schema.json` has no outbox intent (it is written by `ensureSkeleton`, not by a
record intent), and neither does `chats/index.jsonl`. Switch the fixture to a day file (where the
replay claim is real) or state the exception in the comment.

## 15.5 Verdict

`freeze` — P0 0 / P1 0 / P2 0 / P3 5 (15.1 residual A, 15.1 residual B, 15.2 coverage, 15.3 comment,
15.4 comment). The wedge that blocked the previous round is closed on the only path the app uses, the
window rotation is correct, and the remaining items are latent or comment-level; none of them needs to
hold the freeze.

