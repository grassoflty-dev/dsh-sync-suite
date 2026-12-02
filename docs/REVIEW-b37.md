# REVIEW-b37 — `mod-plugin-activation-stamp`

ROUTE: reviewer-b37 → dsh-opencode-go/deepseek-v4.1-flash/high

**VERDICT: `freeze-with-fixes` — P0 0 / P1 0 / P2 2 / P3 7.**

The incident conclusion ("the plugin loaded, the host process was never replaced") is supported by
independently re-checked process/port/file facts. The shipped change is narrow, cannot break activation,
writes no secret and touches no existing test. Two P2s are documentation/evidence-honesty defects (one of
them a real diagnostic blind spot: the stamp carries no process identity); the P3s are wording, one
rendered-Markdown regression, a non-atomic write, and two unsupported historical/scope sentences. No P0/P1.

## 1 Method

Read (UTF-8-aware `read` tool only):

- `packages/dsh-dots/src/sync/hostLoad.ts` (new), `src/sync/bootstrap.ts` (diff + 440–659), `src/index.ts`,
  `src/engine/paths.ts`, `src/sync/repoRoot.ts:120–165`, `scripts/build.mjs`, `tsconfig.json`, `package.json`
- `packages/dsh-dots/test/activation-first-pull.test.mjs` (all 483 lines), `test/v2-trigger-stamp.test.mjs`
  (structure), `test/plugin-v2-wiring.test.mjs:1–60`, apply/`homeDir` call sites of every test that drives `apply()`
- `docs/MODULES.md` §1 row (line 290–291) + §7.23 (lines 1366–1457), `项目理解.md` §4.0d (lines 160–204)

Re-ran / re-derived (no repo writes except this file):

- `git rev-parse HEAD` = `6a72d4d`; `git status --porcelain` = exactly 4 plugin paths + `docs/MODULES.md`
  (`M dist/sync/bootstrap.js`, `M src/sync/bootstrap.ts`, `?? dist/sync/hostLoad.js`, `?? src/sync/hostLoad.ts`,
  `?? test/activation-first-pull.test.mjs`); `git log --format='%h %ci %s' -6`; `git show -s 38038e5`
  (19:51:49, parent `bf682f4`); `git ls-tree HEAD packages/dsh-dots/dist` = 80 files.
- `git show bf682f4:packages/dsh-dots/dist/sync/bootstrap.js` → 0 hits `startPeriodic|setInterval|SYNC_INTERVAL_MS`;
  `git show bf682f4:packages/dsh-dots/dist/index.js` → 0 hits `chats/`.
- Process/port: `Get-CimInstance Win32_Process -Filter "Name='DeepSeek Harness.exe'"`,
  `Get-NetTCPConnection -LocalPort 42795 -State Listen`, `Get-CimInstance` for pid 15372/17052.
- `POST` to `http://127.0.0.1:42795/dsh-dots/rpc` (401), `/dsh-git-config-sync/rpc` (401),
  `/dsh-dots/definitely-not-a-route` (405).
- `~/.dsh/logs`, `~/.dsh/dots` (+ `state.json`, `outbox/`, `repos/83b24a6a05769119/{.repo-root-probe,git-repo/.git}`),
  `~/.dsh/profiles/desktop/package.json`, `AppData\Roaming\@deepseek-ai\dsh-desktop\{logs,plugin-operations}`.
- `.tmp/b37/{probe-activation-r2.out,afp-only.out,build.out,build-2.out,plugin-suite-final.out,red-proof-afp01.mjs,pre-b33/}`;
  re-ran `node .tmp/b37/red-proof-afp01.mjs` myself.
- `node --test "test/activation-first-pull.test.mjs"` (fresh run, exit 0) and
  `node --test "test/*.test.mjs"` (fresh run, 70.6 s, exit 0).
- `node scripts/build.mjs` (exit 0) and compared `git diff --stat` before/after (identical).
- Two **out-of-repo** mutation runs (`%TEMP%\b37-mutation{,2}`, copies of the package, never touching the repo):
  (A) remove both `runtime.startPeriodic();` calls from the copied `dist/sync/bootstrap.js`;
  (B) remove the `writeHostLoadStamp(...)` call. This answers "is AFP-01…04 a real guard" empirically.
- Assert census: `Select-String -Pattern 'assert\.' -AllMatches` over `test/*.test.mjs` (101 files).

I did not modify src/test/dist, did not run any git write command, and did not touch `~/.dsh` beyond reading.

## 2 Findings

### F-1 (P2) — The single-instance-lock mechanism is asserted as fact in shipped code while the registration doc marks it unverified

- **File:line:** `packages/dsh-dots/src/sync/hostLoad.ts:5-6` — "（Electron 单实例锁让第二次启动只是把窗口拿到前台）";
  repeated as "既定事实" at `packages/dsh-dots/test/activation-first-pull.test.mjs:4-5`.
- **Evidence:** `docs/MODULES.md:1453-1455` says the opposite: item ② of 未验证 is "23:27 那次启动到底是被
  Electron 单实例锁挡掉、还是只把窗口拿到前台（`asar` 未解包，未读主进程的 `requestSingleInstanceLock`），
  只能确定**它没有成为插件宿主**". The asar is not readable from this session either, so the mechanism is
  not observable; only "no 23:27-created `DeepSeek Harness.exe` exists, and 23572 (18:27:06) owns the GUI
  port" is.
- **Why it matters:** the header of the new module (and the header of the test that is supposed to be the
  regression record) is what the next reviewer reads as project history. It states a causal mechanism that
  the batch's own doc explicitly refuses to claim — exactly the "overclaim beyond evidence" failure this
  batch is supposed to end.
- **Narrowest fix:** reword both headers to "最可能的原因是 Electron 单实例锁（未验证：asar 未解包）；可证的只有
  『它没有成为插件宿主』".

### F-2 (P2) — `host-load.json` has no process identity, so the one-line staleness rule can be made to report a false "fresh"

- **File:line:** `packages/dsh-dots/src/sync/hostLoad.ts:104-109` (stamp = `{loadedAt, distBuiltAt, pluginVersion,
  syncIntervalMs}`, no pid / no host start time); rule sold at `docs/MODULES.md:1425-1426` and
  `docs/MODULES.md:291` ("磁盘 `dist/index.js` 的 mtime **晚于** `distBuiltAt` ⇒ 重建之后进程没换").
- **Evidence:** the file is last-writer-wins and any process that mounts the plugin rewrites it. The rule is
  sound only if the writer is the process currently serving the GUI. A second launch that reaches plugin
  activation (the exact event the batch cannot rule out — F-1), or a dev script importing `dist/index.js`
  with the default home, would write a stamp whose `distBuiltAt` is the new dist mtime; a reader would then
  conclude "not stale" while the surviving 18:27 host still runs old code. Existing tests do isolate homes —
  I verified `~/.dsh/dots/host-load.json` is still absent after a full-suite run — so this is a design gap,
  not a live test leak.
- **Why it matters:** the module's own title is "「**本进程**加载了哪个构建」"; without a pid the file answers
  "the most recent activating process in this home", which is not the same claim, and the false-negative
  direction is the one that would silently exonerate a stale host.
- **Narrowest fix:** add `"pid": process.pid` (and, cheaply, the host process create time if available) to the
  stamp and make the doc's rule "the stamp's pid must be the pid that owns the GUI port (one `Get-CimInstance`
  line)". No behavior change, no new effect.

### F-3 (P3) — `pluginVersion` is presented as a stale-build detector but is a constant

- **File:line:** `packages/dsh-dots/test/activation-first-pull.test.mjs:437` — "`pluginVersion`：与磁盘上的
  package.json 版本逐字相等（版本升了而戳没升 = 跑的确实是旧构建）"; the field is also declared at
  `src/sync/hostLoad.ts:18` and `docs/MODULES.md:291`.
- **Evidence:** `package.json` says `"version": "1.0.0"` and the file has not changed since commit `7d193f8`
  (2026-11-18); `git show 7d193f8:packages/dsh-dots/package.json` → `1.0.0`. No batch bumps it, so "版本升了"
  cannot happen; the signal is inert.
- **Why it matters:** a maintainer could rely on a comparison that never fires; the actual judgement must be
  `distBuiltAt` (which is correct and tested).
- **Narrowest fix:** reword the test comment and the doc to "pluginVersion 仅供记录；判据只用 `distBuiltAt`"
  (or actually bump the version per batch if a version signal is wanted).

### F-4 (P3) — The JSDoc contradicts the code on directory creation

- **File:line:** `packages/dsh-dots/src/sync/hostLoad.ts:112-116` — "目录不存在时先不建：`mountV2Sync()` 处在同一
  激活动线上，`~/.dsh/dots` 由 `statePaths()` 的迁移逻辑负责创建"; the default writer at
  `src/sync/hostLoad.ts:122-127` does `mkdirSync(path.dirname(target), { recursive: true })`.
- **Evidence:** the inner comment at `:123-124` says the opposite of the outer JSDoc ("首次装在还没有 `<dots 根>`
  的机器上也要留下身份：建目录是幂等的"). Read directly.
- **Why it matters:** the claim is load-bearing elsewhere: `migrateLegacyStateDir()` treats an existing
  `<dots>` with no migration marker as "user-created, skip" (`src/engine/paths.ts:203-211`). The code is safe
  today only because `new V2SyncRuntime()` calls `statePaths()` first (`src/sync/bootstrap.ts:302`), before the
  stamp at `:643`; a reader who trusts the JSDoc could reuse `writeHostLoadStamp()` earlier and defeat the
  migration skip rule.
- **Narrowest fix:** delete "目录不存在时先不建" and say plainly that it creates `<dots root>` if missing.

### F-5 (P3) — Non-atomic write into the state root

- **File:line:** `packages/dsh-dots/src/sync/hostLoad.ts:126` — `writeFileSync(target, body, { flag: 'w' })`.
- **Evidence:** the repo's own state writers use tmp+rename: `src/chats/createChat.ts:118-127`
  ("原子写 ack：同目录 `<ack>.tmp-<pid>` → rename"), `src/engine/restore.ts:102`, `src/engine/settings.ts`
  (imports `renameSync`). A concurrent reader can see a truncated `host-load.json`.
- **Why it matters:** low — the file is diagnostic, and nothing parses it at runtime today. But it is the one
  file in `<dots root>` that is *meant* to be read by a human under incident pressure, and it is the only
  writer there that is not atomic.
- **Narrowest fix:** write `<file>.tmp-<pid>` then `renameSync` (3 lines), or state explicitly that torn reads
  are acceptable.

### F-6 (P3) — "既有测试全部从 `V2SyncRuntime` 直接调 `startPeriodic()`" is false

- **File:line:** `docs/MODULES.md:291` (new §1 row).
- **Evidence:** only `test/v2-trigger-stamp.test.mjs` calls `startPeriodic`/`pull` on a bare `V2SyncRuntime`
  (lines 174, 201, 288). At least ten other test files drive the shipped `apply()`: `confirm-gate.test.mjs:241`,
  `listener-failure-channel.test.mjs:228`, `remote-autostart.test.mjs:413`, `remote-accepting.test.mjs:364`,
  `pairing-hygiene.test.mjs:127`, `p0-pairing-listener-truth.test.mjs:149`, `sync-control-audit.test.mjs:370`,
  `plugin-v2-wiring.test.mjs:97` (via `mountV2Sync`), etc. What is true (and verified) is the functional half:
  no test asserted *how many* timers `apply()` schedules (`setInterval` is intercepted only by the new file;
  `periodicActive` is asserted only in the b33 file).
- **Why it matters:** the sentence understates existing coverage and overstates the new file's novelty; the
  correct claim ("no test asserted the scheduling point") still fully justifies AFP-01.
- **Narrowest fix:** "既有测试没有任何一条断言 `apply()` 之后排了几个定时器" (+ keep the b33 sentence).

### F-7 (P3) — This batch's doc edit merges two blockquotes (rendering regression)

- **File:line:** `docs/MODULES.md:292-293` — the blank line between the "两次构建纪律 (batch 11)" blockquote and
  the "真机验收断言 (batch 11)" blockquote was deleted by this diff (visible as a `-` blank line in
  `git diff -- docs/MODULES.md`).
- **Evidence:** both lines now start with `>` and are adjacent; CommonMark needs a `>`-only line to separate two
  blockquote paragraphs, so the two notices render as one run-together paragraph.
- **Why it matters:** pure rendering, but it silently edits an unrelated batch-11 acceptance note in a b37 diff
  — the kind of incidental change that makes a narrow diff non-narrow.
- **Narrowest fix:** restore the blank line.

### F-8 (P3) — "4 天 0 周期" is not supported by the cited artifacts

- **File:line:** `docs/MODULES.md:1406-1409` — "两条叠加 ⇒ 4 天 0 周期，与 state.json 冻结、outbox 长草、
  probe 只在激活时被刷心一模一样".
- **Evidence:** `state.json` (`lastSyncAt` 11-28) only proves no *stamped* successful cycle; a cycle that fails
  before `stampIfConverged` leaves it untouched. `.repo-root-probe` (refresh written on every `prepareRepo`,
  `src/sync/repoRoot.ts:154-165`) only covers 18:27:59 → now. And the outbox file's own mtime is **11-30 20:18**,
  i.e. inside the claimed "0 周期" window — something in the plugin wrote then. The 4-day claim is inference,
  not evidence, in a doc whose other bullets are scrupulous about "可复核".
- **Why it matters:** the batch's authority comes from separating fact from inference; this one sentence
  blurs it. It does not affect the remedy.
- **Narrowest fix:** "自 11-28 起没有任何一次落戳的周期；18:27:59 之后连 `prepareRepo` 都没再跑（probe mtime 未变）".

### F-9 (P3) — The red-proof evidence path cited in two docs does not exist

- **File:line:** `docs/MODULES.md:291` ("（`.tmp/b37/red-proof`）") and `项目理解.md:193` ("(`.tmp/b37/red-proof`)").
- **Evidence:** `.tmp/b37/` contains `red-proof-afp01.mjs` but no `red-proof` file or directory and no captured
  `red-proof*.out`. I re-ran the script myself and reproduced its output, so the claim is true — only the
  cited path is wrong.
- **Why it matters:** paths are the audit trail in this project; a dead path is a falsifiable doc error.
- **Narrowest fix:** cite `.tmp/b37/red-proof-afp01.mjs` and add a captured `.out` next time.

## 3 Claims verified

| # | Claim (from §4.0d / §7.23 / MODULES §1) | Verdict | Evidence |
|---|---|---|---|
| 1 | Plugin loaded in the live host | **true** | `POST /dsh-dots/rpc` → 401, `/dsh-git-config-sync/rpc` → 401, `/dsh-dots/definitely-not-a-route` → 405 |
| 2 | Host = pid 23572, started 18:27:06, electron main 22828 18:27:05, owns 127.0.0.1:42795, parent of this session's tool subprocess | **true** | `Win32_Process` + `Get-NetTCPConnection`; my own pwsh runner pid 20128 has ParentProcessId 23572 |
| 3 | pid 15372 gone; pid 17052 is a stuck `hdc list targets` runner subprocess | **true** | 15372 absent; 17052 = `…dsh-subprocess-local\lib\runner.js -- powershell.exe … hdc.exe …`, created 22:00:58 |
| 4 | 18:27 build predates the 5-min timer; b33 `38038e5` 19:51:49, parent `bf682f4`; b35 `fbe758a` 21:45:07 | **true** | `git show -s 38038e5`; `git log -6` |
| 5 | `bf682f4` dist has 0 timer hits and 0 `chats/` imports; HEAD-at-18:27 = `bf682f4` | **true** | `git show bf682f4:…/bootstrap.js` → 0; `…/index.js` → 0 |
| 6 | No 12-02 startup log; one 11-17 log with `profile: 'web'` + `2 required plugins did not activate`; desktop logs = one empty 11-08 crash dump; `operations.jsonl` stops 11-23 | **true** | file reads; log has 0 `dsh-dots` mentions |
| 7 | `.repo-root-probe` mtime 18:27:59 = activation; `ensureRepoRoot` rewrites it per `prepareRepo` | **true** | `Get-Item` 2026-12-02 18:27:59; `repoRoot.ts:154-165` (`flag:'w'` each call) |
| 8 | `state.json` `lastSyncAt` 2026-11-28T05:44:26.074Z; outbox 3 B `[]`, mtime 11-30 20:18 | **true** | direct file reads |
| 9 | `link:` install ⇒ repo `dist` is live code | **true** | `~/.dsh/profiles/desktop/package.json`: `"dsh-dots": "link:C:/…/packages/dsh-dots"` |
| 10 | Current chain `apply()` → `mountV2Sync()` → stamp then `startPeriodic()` → `pull()` | **true** | `src/index.ts:262`, `bootstrap.ts:630-659` (stamp 643, `startPeriodic` 647/656, `setInterval` 580 → `pull` 516) |
| 11 | One dispatched tick moves `lastSyncAt`; `apply()` ~12 ms; exactly 1×300000 ms timer | **true** | `.tmp/b37/probe-activation-r2.out`; my own AFP run: 4/4 green |
| 12 | Stamp = 4 keys, `pluginVersion` == package.json, `syncIntervalMs` == 300000, `distBuiltAt` == on-disk `dist/index.js` mtime, `lastSyncAt` still null when unconfigured | **true** | `test/activation-first-pull.test.mjs:412-453` + green run |
| 13 | Best-effort, never throws, no new `ctx.effect`, no RPC/UI/sync-decision change | **true** | `hostLoad.ts:117-132`; diff adds only import+comment+call; suite pins effect counts and stays green |
| 14 | Writes only inside `<dots root>`, no credentials/paths in the file | **true** | `path.join(options.root, 'host-load.json')`; values are 2 ISO strings, a version, a number |
| 15 | Nothing else enumerates/migrates `<dots root>` | **true** | only `readdirSync` on `<dots>` is the *legacy source* and on `snapshotRoot` (`paths.ts:92,135`, `snapshot.ts:123`); no GC/backup reads `<dots>` |
| 16 | Second `statePaths()` call inside `mountV2Sync()` (re-runs `migrateLegacyStateDir`) is harmless | **true** | constructor already called it at `bootstrap.ts:302`; legacy dir absent on this machine (`~/.dsh/git-config-sync` missing); repair path is idempotent |
| 17 | AFP-01…04 is a real guard, not vacuous | **true (empirically)** | mutation A (delete `startPeriodic()` calls): AFP-01/02/04 red, AFP-03 green (1/4). Mutation B (delete stamp call): AFP-03 red, others green (3/4). So the guard fails exactly when the property it pins is removed |
| 18 | AFP-03 does **not** guard scheduling; AFP-01/02/04 do | **true** | mutation A result above |
| 19 | AFP-02's bounded re-dispatch around `busy` is honest, not sleep-and-hope | **true** | loop dispatches `tick.fn()`, polls `lastSyncAt` every 10 ms, hard 10 s cap, and asserts `observed != OLD_ISO` + strict time advance (`test:384-404`); cannot pass without a real pull |
| 20 | Suite: 1,223 / 1,221 pass / 0 fail / 2 skip, exit 0; new file 4/4, exit 0 | **true** | my runs: `.tmp/reviewer-b37-suite.out` 1,223/1,221/0/2 exit 0 (70.6 s); AFP 4/4 exit 0 |
| 21 | `assert.` plugin total 7,105, +48 all in new file; baseline 7,057; b35 1,219/1,217/0/2 | **true** | 101 files, 7,105 matches, 48 in the new file; `.tmp/b35/plugin-suite-r2.out` = 1219/1217/0/2 |
| 22 | No existing test modified/weakened/deleted; App untouched | **true** | `git status --porcelain packages/dsh-dots/test` → only `?? test/activation-first-pull.test.mjs`; whole status has no App path |
| 23 | Build exit 0, dist 80 → 81 files, `dist/sync/hostLoad.js` added, dist fresh from src | **true** | `git ls-tree HEAD …/dist` = 80, now 81; my `node scripts/build.mjs` exit 0 and `git diff --stat` identical before/after (6-line `bootstrap.js` + untracked `hostLoad.js`), dist files now newer than src |
| 24 | Red proof on `bf682f4` dist: 0 intervals, 2 of 4 AFP-01 assertions fail | **true** | re-ran `.tmp/b37/red-proof-afp01.mjs`: `intercepted interval delays: []`, `FAIL SYNC_INTERVAL_MS…`, `RED-PROOF: 2 of 4`, exit 0 |
| 25 | §7.23's "未验证" list correctly excludes the single-instance-lock mechanism | **true** | `MODULES.md:1453-1455` |
| 26 | But `hostLoad.ts:5-6` / test header present that mechanism as fact | **false (see F-1)** | compare with #25 |
| 27 | `pluginVersion` comparison detects a stale build | **false (see F-3)** | `1.0.0` since `7d193f8` (2026-11-18), never bumped |
| 28 | `writeHostLoadStamp` "目录不存在时先不建" | **false (see F-4)** | it `mkdirSync`s |
| 29 | "既有测试全部从 `V2SyncRuntime` 直接调 `startPeriodic()`" | **false (see F-6)** | 10+ files drive `apply()` |
| 30 | "4 天 0 周期" | **unsupported (see F-8)** | state.json only proves no stamped cycle; outbox mtime 11-30 20:18 falls inside the window |
| 31 | Red-proof evidence path `.tmp/b37/red-proof` | **path wrong (see F-9)** | actual `red-proof-afp01.mjs`, no capture |
| 32 | `dist/**` mtimes "21:08:22 与本次重建 23:43" | **unverifiable now** | my builds (23:58) rewrote dist mtimes; the 21:08/23:43 values were already overwritten by `.tmp/b37/build-2.out` 23:54 before I started |
| 33 | Doc line refs `:628-658`, `:646-647`, `:514-567`, `:476-481` | **approximate** | function is 630–659, branch calls at 647/656, `pull` 516–569, early-return 476–483; stamp `:643`, `setInterval :580`, `startPeriodic :576-583` are exact |

## 4 Numbers (measured this session)

- `assert.` occurrences, `packages/dsh-dots/test/*.test.mjs` (101 files): **7,105**; of which
  `test/activation-first-pull.test.mjs`: **48**. Baseline arithmetic 7,105 − 48 = **7,057** (matches the
  claimed b35 baseline; b35 capture `.tmp/b35/plugin-suite-r2.out` = tests 1219 / pass 1217 / fail 0 / skip 2).
- Full plugin suite, fresh run (`node --test "test/*.test.mjs"`, `packages/dsh-dots`): **tests 1,223 /
  pass 1,221 / fail 0 / skipped 2 / cancelled 0**, **exit code 0**, 70.6 s (`.tmp/reviewer-b37-suite.out`).
- New file alone, fresh run (`node --test "test/activation-first-pull.test.mjs"`): **4 tests / 4 pass /
  0 fail / 0 skip**, **exit 0**, 2.99 s.
- Red proof re-run: 0 intercepted intervals, 2 of 4 assertions fail, exit 0 (script is designed to exit 0 on red).
- Mutation A (out-of-repo copy, no `startPeriodic()`): 1 pass / 3 fail — AFP-01/02/04 red, AFP-03 green.
  Mutation B (out-of-repo copy, no stamp call): 3 pass / 1 fail — only AFP-03 red.
- Build: `node scripts/build.mjs` **exit 0**; `dist` file count 80 (HEAD) → **81**; `git diff --stat` identical
  before/after (`docs/MODULES.md` 94 lines, `dist/sync/bootstrap.js` +6, `src/sync/bootstrap.ts` +6,
  untracked `dist/sync/hostLoad.js`).
- `git status --porcelain`: exactly the 4 plugin paths + `docs/MODULES.md`; no test file modified; no App path.
- Live host facts: `23572` @ 2026-12-02 18:27:06, listening `127.0.0.1:42795`; `22828` @ 18:27:05;
  `15372` absent; `17052` @ 22:00:58 = stuck hdc runner; `~/.dsh/dots/host-load.json` absent before **and after**
  the full suite (so no existing test writes into the real home).

## 5 Unverified / out of scope

- **The restart half.** Whether a genuine host restart writes `~/.dsh/dots/host-load.json` with
  `distBuiltAt` == on-disk `dist/index.js` mtime and moves `lastSyncAt` within 5 minutes. Only the user can
  restart; I was forbidden to touch DSH processes and did not.
- **Electron single-instance semantics.** `app.asar` is not readable here; I cannot confirm whether a second
  launch reaches plugin activation (which is exactly why F-1/F-2 matter). Only "it did not become the plugin
  host" is proven.
- **Which exact working-tree build was on disk at 18:27.** HEAD was `bf682f4`, and the live process demonstrably
  never refreshed the probe after 18:27:59, so the loaded build had no timer; the precise uncommitted state of
  `dist` at 18:27 is not reconstructable.
- **Historical dist mtimes** (21:08:22 / 23:43 rebuild) were already overwritten before my session; my own
  rebuilds (23:58) overwrote them again. Git content is unchanged.
- **`~/.dsh` write-freedom claim** ("12 分钟内没有任何插件写盘") is a user-observed fact; I can only confirm the
  resulting state (`state.json`, outbox, probe), not the historic absence of writes.
- **Tablet / second device**: no device access in this session; tablet-originated writes remain unexercised.
- **Dist freshness as a test precondition**: AFP-01…04 import the shipped `dist/`, so a stale build would make
  them assert yesterday's code. I verified dist is fresh *now* (build exit 0, content diff unchanged); the suite
  itself does not enforce src→dist freshness (pre-existing convention, not introduced here).
- **`host-load.json` as a leak/enumeration surface**: I found no reader (RPC, UI, migration, GC, snapshot) that
  consumes it and no secret in it; that is a static conclusion from this checkout, not a runtime observation.

## Delta re-review (r2)

ROUTE: reviewer-b37-r2 → dsh-opencode-go/deepseek-v4.1-flash/high

**VERDICT: `freeze-with-fixes` — P0 0 / P1 0 / P2 0 / P3 2 (both delta-introduced, comment/claim accuracy only).**
All nine first-pass findings are **CLOSED** on the settled tree. No behaviour change is required for the two new
P3s (one stale comment, one unstated limitation of the documented rule).

### r2.1 Tree state — the tree moved while r2 was in flight

The delta was still being written when the r2 request arrived. My first reads (00:12–00:13) showed
`rmSync(tmp, { force: true })` in `hostLoad.ts` and "7,105 `assert.` (+48)" in `§7.23`; both changed under me
(`hostLoad.ts` mtime **00:13:21**, `MODULES.md` mtime **00:15:49**). I waited 75 s for quiescence and re-read
everything. All findings and numbers below are from the settled tree, stable since **00:16:02**:

| path | sha256 (16) | mtime |
|---|---|---|
| `docs/MODULES.md` | `E932423BE7D44A7C` | 00:15:49 |
| `src/sync/hostLoad.ts` | `CCC4AC17B1750B46` | 00:13:21 |
| `dist/sync/hostLoad.js` | `E5AF83FE6AD94B5A` | 00:13:29 (my rebuild 00:18:47, hash unchanged) |
| `test/activation-first-pull.test.mjs` | `5AD29A82ECB5A180` | 00:10:02 |

The final `hostLoad.ts` uses `unlinkSync(tmp)` (not `rmSync(..., { force: true })`), and `§7.23:1459-1463`
honestly records that intermediate red (`T10`/`C15`/`C16`, `.tmp/b37/plugin-suite-final4.out`) caused by the
repo's pinned force-spelling heuristic. I confirmed the guard exists (`test/plugin-tools-v2.test.mjs:394`
`force:true`, `:413` scans `src/sync/**` + `dist/sync/**`) and that the final tree has **0** `force: true` hits
in either sync directory, so the disclosure is accurate and the guard is satisfied.

### r2.2 Per-finding status

| # | Status | Evidence I read myself (settled tree) |
|---|---|---|
| **F-1** | **CLOSED** | `src/sync/hostLoad.ts:7-8`: "为什么那次启动没成为宿主（Electron 单实例锁？只把窗口拿到前台？）本模块**不下结论**"; `test/activation-first-pull.test.mjs:6`: "**本文件不下结论**（asar 未解包，未读 `requestSingleInstanceLock`）". Grep of `单实例` over `src/`, `test/`, `docs/MODULES.md`: the only remaining doc hit is `MODULES.md:1394`, which is a **disjunction** ("要么被单实例锁挡掉、要么只换了窗口") plus `:1478` marking it unverified — no mechanism is asserted. The two other hits (`src/engine/preview.ts:8,319`) are a pre-existing unrelated "single instance" cache note. |
| **F-2** | **CLOSED (strengthened)** | Stamp now 5 keys (`hostLoad.ts:16`, interface `:48-59`); two-step rule `hostLoad.ts:28-32` ("前提是 ①"); `MODULES.md:291` and `§7.23:1431` ("两条缺一不可"). AFP-03 `test:433-442`: 5-key `deepEqual` (stricter than the old 4-key one — a missing `pid` **or** an extra field fails) **plus** `typeof number`, positive-integer, and `=== process.pid`; every pre-existing value pin survives (`test:444-459`), and the file went 48 → **51** `assert.` with nothing removed. Cross-process overwrite can no longer yield a silent "fresh": the stamp names its writer, and the documented rule requires the pid check first. Residual in-process path = N-2. |
| **F-3** | **CLOSED** | `test:447-449` ("**它只是附加身份**…版本长期是 `1.0.0`…判新旧只能用 `distBuiltAt`"); `hostLoad.ts:23-24` and `:55`; `MODULES.md:1470`. |
| **F-4** | **CLOSED** | `hostLoad.ts:129-130` now says "`<dots 根>` 不存在时先递归建出来（幂等）", matching `mkdirSync(..., { recursive: true })` at `:140`. |
| **F-5** | **CLOSED** | Default writer `hostLoad.ts:137-151`: `tmp = <target>.tmp-<process.pid>` → `writeFileSync` → `renameSync`, cleanup `unlinkSync(tmp)` `:148`. Tmp name cannot collide with another **writer** (one pid per process; same-process writes are synchronous, so no interleaving); only a hard kill between `:145` and `:146` can leave `<file>.tmp-<pid>`, and **nothing enumerates `<dots>` generically** — the only `readdir` sites are the legacy source dir (`engine/paths.ts:92,135`), the snapshot root filtered by `ID_RE` (`engine/snapshot.ts:123-124`), `chat-requests` (`chats/createChat.ts:312`) and sessions (`readSessions.ts:175`), so such residue is inert. |
| **F-6** | **CLOSED** | `MODULES.md:291` now claims only "既有测试里没有一条断言过 `apply()` 之后**排了几个**定时器"; `§7.23:1433-1435` same. Test header `:9-10` correctly narrows it to "只有 b33 的 `v2-trigger-stamp` 直接对 `V2SyncRuntime` 调 `pull()` / `startPeriodic()`" — verified: `test/v2-trigger-stamp.test.mjs:201/235/257/288/321/335/350/358/439/478` call `pull()`/`startPeriodic()` on the bare runtime, no other test file does, and `setInterval` is intercepted only by the new file. |
| **F-7** | **CLOSED** | `MODULES.md:292` blockquote, **`:293` blank**, `:294` blockquote; `git diff -- docs/MODULES.md` in that hunk is **one added line and zero deletions**, so no batch-11 text was touched. |
| **F-8** | **CLOSED** | `§7.23:1410-1412`: "自 11-28 13:44 起没有任何**落戳**的周期… outbox 文件自己的 mtime 是 **11-30 20:18**，说明那之前曾有一轮周期跑过…却没落戳…所以准确说法是「0 个**落戳**周期」，不是「4 天里一个周期都没跑」." |
| **F-9** | **CLOSED** | `MODULES.md:291` and `:1449` cite `.tmp/b37/red-proof-afp01.mjs` **and** `.tmp/b37/red-proof-afp01.out` (1,066 B); `项目理解.md:196` cites both. I read the capture: `intercepted interval delays: []`, `FAIL SYNC_INTERVAL_MS === 300000`, `FAIL … 实际 0`, `RED-PROOF: 2 of 4 AFP-01 assertions failed against bf682f4 dist` — matches the quoted text byte for byte in substance. No hit for the dead `.tmp/b37/red-proof` path remains in either doc. |

### r2.3 Numbers I measured on the settled tree

- `assert.` occurrences over `packages/dsh-dots/test/*.test.mjs` (101 files): **7,108**, of which
  `test/activation-first-pull.test.mjs`: **51** (baseline 7,057 ⇒ **+51**, all in the new file). `§7.23:1457`
  now states exactly 7,108 / +51, and `项目理解.md:206` agrees.
- Full plugin suite, fresh run by me (`node --test "test/*.test.mjs"`): **tests 1,223 / pass 1,221 / fail 0 /
  skipped 2 / cancelled 0**, **exit 0**, 107.4 s — `.tmp/b37/r2-suite.out` (163,584 B, full log, tail verified).
  My run post-dates the last `dist` build (`build-6.out` 00:13:29), so it exercises the final content.
- New file alone: `.tmp/b37/afp-only-r4.out` (730 B) = **4 / 4 pass / 0 fail / 0 skip**, exit 0; the same four
  cases pass inside my full-suite run.
- Build: `node scripts/build.mjs` **exit 0** on the settled tree; `dist` file count **81 → 81**;
  `dist/sync/hostLoad.js` sha256 identical before/after; `git diff --stat` identical before/after ⇒ **dist is
  fresh from `src`** (a rebuild is a no-op).
- `git status --porcelain` = exactly the 7 expected paths (`M docs/MODULES.md`, `M src/sync/bootstrap.ts`,
  `M dist/sync/bootstrap.js`, `?? src/sync/hostLoad.ts`, `?? dist/sync/hostLoad.js`,
  `?? test/activation-first-pull.test.mjs`, `?? docs/REVIEW-b37.md`); **no existing test file modified**.
- `plugin-suite-final4.out` was 0 B at 00:12 but the final tree's capture is **168,938 B** showing
  `1,218 pass / 3 fail` with `T10`/`C15`/`C16` red, and `.tmp/b37/guard-retry.out` shows those 51 tests green
  afterwards — the "intermediate red" paragraph in `§7.23` is backed, not just asserted.

### r2.4 New findings (introduced or left by the delta)

**N-1 (P3) — the `pid` fallback comment contradicts the code (same class as F-4, in the file F-4 was about).**
`src/sync/hostLoad.ts:118-119`: the comment says "pid 读不到时退化成 **-1**（绝不用 0 冒充…）", but the code is
`typeof options.pid === 'number' && Number.isInteger(options.pid) ? options.pid : process.pid` — it never
yields `-1`, and it accepts an injected `0`/negative pid, i.e. exactly the value the comment says it refuses
to use. Impact is cosmetic (test seam only; `process.pid` is the right production fallback), but this module's
whole value is that its prose and its code say the same thing. Fix: delete the `-1` sentence, or implement the
documented rule. No behaviour change required for the production path.

**N-2 (P3) — `distBuiltAt` is the *on-disk mtime at stamp time*, not the mtime of the build this process
loaded, so an in-process re-activation after a rebuild can still produce a false "fresh".**
`hostLoad.ts:100-105` stats `dist/index.js` *when the stamp is written*. If the host re-applies the plugin in
the same process after a rebuild while the ESM registry still serves the old module graph, the **old** code
re-runs `writeHostLoadStamp()`, reads the **new** mtime, and writes `{pid: same, distBuiltAt: new}`. Rule ①
passes (same pid) and rule ② passes (`disk mtime` is no longer *later* than `distBuiltAt`), so the documented
"two conditions, neither optional" judgement at `hostLoad.ts:28-32` / `MODULES.md:1431` reports "current code"
while the process is still executing the old graph — the exact false exoneration the module exists to prevent.
Whether DSH re-applies a `link:` plugin in-process without re-importing it is **unverified** (asar not readable;
I did not exercise a plugin toggle), so I rate this P3, not P2. Cheap mitigation if wanted: capture the dist
mtime **once at module evaluation** (module-scope `const`) instead of per call — a cached old module then
reports the mtime it was actually loaded from, while a genuinely re-imported module reports the new one.

### r2.5 Residual notes (not scored)

- Line refs in `§7.23` remain ±2 (`:628-658` vs the actual `630-659`; `:646-647`/`:655-656` vs `647`/`656`);
  the exact ones (`:643`, `:580`, `:576-583`) check out. This is the pre-existing "approximate" item from the
  first pass, not a regression.
- `§7.23:1454` cites `.tmp/b37/build.out` under "最终树" gates, while the final-tree build capture is
  `build-6.out` (cited at `:1462`). Both exit 0 with the same 92-byte success line and the final build is
  additionally cited, so nothing is unsupported; a careful reader may still wonder why the first build is the
  named capture.
- I did not touch `src/`, `test/`, `dist/`, made no git write command, and only wrote this appended section.
  My rebuild rewrote `dist` mtimes (content byte-identical), which is the same side effect the first pass had.

**r2 verdict: `freeze-with-fixes` — P0 0 / P1 0 / P2 0 / P3 2 (N-1 stale `-1` comment; N-2 unstated in-process
re-activation limitation). All nine first-pass findings CLOSED; both new items are comment/doc-only.**
