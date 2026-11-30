# REVIEW-b24 — Independent read-only baseline (pre-change tree)

> Reviewer route: `review-b24 -> dsh-opencode-go/hy4-flash-free/high`.
> Project: `C:\Users\GWL\Desktop\itwillclaude\dsh-sync-suite`.
> Tree at start: git HEAD `cf9f292` (`cf9f292ed51f9856a4dd0d80eb635f5642491a89`,
> `[mod-doc-review-b23] ...`), `git status --porcelain` empty (clean).
> Verdict for this round: **baseline only** — the b24 implementation does not exist yet.
> Findings below are about the **pre-change tree** and are the checklist the delivered diff must clear.

## Scope

Three areas, exactly as delegated:

1. **Schedule sync truthfulness** — does a user-visible "synced" claim require a real,
   successful publish, and are discarded intents / non-sync actions reported honestly?
2. **Cloud chat / dots publish + creation path** — can a cloud/dots session actually be
   created and can a command actually be published, and does the UI say the truth about it?
3. **User-visible claims in those areas** — cross-page copy consistency, no over-promise,
   no fake entry, no claim without a production caller.

Explicit out of scope (per mandate): `packages/dsh-dots/src/remote/**`, transport docs,
any ArkTS build, any git write, any DSH profile change. I did **not** read
`.tmp/b24/audit-*.md` or `.tmp/b24/research-preset.md`; I only observed that
`.tmp/b24/baseline-app.out` and `.tmp/b24/baseline-plugin.out` exist (488,126 B and
157,188 B) and did not open them. Independence is preserved until Round 2.

## Method

- Mandatory reads first, in this order: `C:\Users\GWL\Desktop\itwillclaude\项目理解.md`,
  `docs/MODULES.md` §0.1 / §7.12 / §7.13 (plus §7.14 and the module index rows for
  dots/cloud chat), `docs/FAILURE-MODES.md`, `docs/STATE-UI.md`.
- Static read of the live code paths only (`read`/`grep`/`glob`, never `cat`/`sed`/`rg`).
- Real synced repo inspected read-only at
  `C:\Users\GWL\.dsh\dots\repos\83b24a6a05769119\git-repo`: root contains only `.git`,
  `devices/`, `timeline/` (dates 2026-11-21…28 + `schema.json`); **no `chats/` directory**.
- Read-only assertion counters (Node one-liner, no writes) over both test trees; no suite
  was run for this baseline and no build was attempted. Therefore all runtime/device
  statements below are `unverified` by construction.

## Honest baseline facts measured

| # | Fact | Evidence |
| --- | --- | --- |
| B1 | A wired sync cycle that returns `ok:true` has actually run `git push origin main`; there is no no-op success path in the wired cycle. | `apps/arkui-schedule/entry/src/main/ets/services/syncProtocolStore.ets:233-242`, `:296-339` |
| B2 | `CycleResult` carries a `dropped: string[]`; the success result returns `ok:true` with that array possibly non-empty. Dropped includes an edit abandoned because the record was deleted and a malformed-ts intent (`E_TS_SHAPE`). | `syncProtocolStore.ets:71-83`, `:235-241`; `apps/arkui-schedule/entry/src/main/ets/model/syncProtocol.ts:496-498`, `:678-704`, `:744` |
| B3 | `syncStatusStore.fromCycle()` ignores `dropped` entirely: it only tests `!ok || pending>0 || failed>0`, otherwise calls `setSynced()`. `setSynced` writes the only legal `"已同步 · HH:MM"` string. | `apps/arkui-schedule/entry/src/main/ets/services/syncStatusStore.ets:264-280`, `:329-339`, `:405-415` |
| B4 | `SettingsSync.ets` (a live page, listed in `main_pages.json:7`) stamps `lastSyncAt` + `setSynced()` **only** after a real `pull`, never after a pure `status` query. | `apps/arkui-schedule/entry/src/main/ets/pages/SettingsSync.ets:710-720`; `main_pages.json:7` |
| B5 | `SettingsHost.ets` still stamps `lastSyncAt` after **any** successful op including `status`, and passes it to `AboutSection`, which renders `上次同步：… · 上次<动作>成功`. No live instantiation/import of `SettingsHost` was found (only comments in `Settings.ets:7`, `SettingsApi.ets:8`, `SettingsSync.ets:8` and the struct declaration at `SettingsHost.ets:133`) — user-visible impact is therefore `unproven`. | `SettingsHost.ets:820-845`, `:1032-1048`; `apps/arkui-schedule/entry/src/main/ets/components/settings/AboutSection.ets:167`; `apps/arkui-schedule/entry/src/main/ets/model/syncError.ts:785-802` |
| B6 | `sessionPrompt` is a real RPC action but is DARK: before any input validation it refuses every call whose channel is not `verified` with `E_CHANNEL_UNVERIFIED`; the injected default prompt service has no delivery. | `packages/dsh-dots/src/rpc.ts:194-197`, `:1267-1294`, `:1379-1380` |
| B7 | Only a `chat` preset id exists in the plugin (`CHAT_PRESET_ID = 'chat'`); no `dots` preset id is defined. The app's capability flag sets `sessionCreate: false`; `rpc.ts` has no `sessionCreate` action. The real synced repo has no `chats/`. | `packages/dsh-dots/src/chatPreset/ids.ts:14-21`; `apps/arkui-schedule/entry/src/main/ets/model/instances.ts:81-82`, `:333`; `grep sessionCreate packages/dsh-dots/src/rpc.ts` = 0 matches; repo listing above |
| B8 | The dots pane tells the truth: subtitle "dots 只读查看会话，暂不能发指令。"; the "发指令" element is explicitly disabled with a typed reason; the grant line never claims a command grant by implication. | `apps/arkui-schedule/entry/src/main/ets/pages/panes/DotsPane.ets:55`, `:117-177`, `:315-321`, `:333-339`; `apps/arkui-schedule/entry/src/main/ets/model/instanceGrant.ts` (view/command split) |
| B9 | The two home panes were deliberately de-over-promised: empty copy says "本页显示上次读取到的同步结果", explicitly not a timeliness promise, with a long file-head rationale about in-flight pulls. | `DotsPane.ets:23-27`, `:61-64`; `apps/arkui-schedule/entry/src/main/ets/pages/panes/CloudChatPane.ets:14-17`, `:39-42` |
| B10 | `Chats.ets` (a separate live page, `main_pages.json:13`) still renders two different empty strings that B9 superseded, including a capability claim and a "回到本页即可看到" promise. | `apps/arkui-schedule/entry/src/main/ets/pages/Chats.ets:63-70`, `:121`, `:496-514`; `main_pages.json:13` |
| B11 | `ChatDetail`'s "在电脑上继续" exit only router-pushes the remote page with a generic URL; it sends no chat id and performs no takeover. | `apps/arkui-schedule/entry/src/main/ets/pages/ChatDetail.ets:162-172`, `:385-406` |
| B12 | Baseline counts (my own read-only scan at `cf9f292`): app tests 155 files / `assert.` **14,617** / `test(` **4,239**; plugin tests 95 files / `assert.` **6,779** / `test(` **1,235**. Spot files: `homeGlobalRefresh.test.mjs` 155/18, `syncStatusPersist.test.mjs` 118/16, `statusHonestyRegression.test.mjs` 31/17, `chatList.test.mjs` 128/57, `emptyStateDoctrine.test.mjs` 53/9, `instanceGrant.test.mjs` 243/57, `chatHide.test.mjs` 188/37, `chatHideWriteScope.test.mjs` 86/30, `configuredState.test.mjs` 73/8, `session-prompt-rpc.test.mjs` 67/14, `remote-readonly-rpc.test.mjs` 79/19. | read-only Node counter; reproducible from the stated one-liner |
| B13 | The plugin test command from repo root is documented cwd-sensitive red; the green form is from `packages/dsh-dots` with `node --test "test/*.test.mjs"`. No stale-frozen-`dist` exception may be used as Rule 9 evidence. | `docs/MODULES.md:955-957`, `:989`; §0.1 items 8/10 |

## Numbered findings (pre-change tree)

### P0 — none

No provable P0. In particular I found **no** path that reports a successful push when a
push did not run (B1/B2/B4), and no token/credential leak in these three areas. Marking a
P0 without a line that proves it would be dishonest.

### P1

**F-1 — `Chats.ets` advertises a publish capability that does not exist.**
- *Symptom:* the live dots empty state says "dots 可查看实例并对会话发指令，所有操作需你确认，当前为只读预览" — a user is told dots can send commands, while the dots pane says the opposite and every `sessionPrompt` call is refused. This is a fake capability claim, forbidden by the "no fake entries" requirement (`项目理解.md:44`).
- *Cause:* `apps/arkui-schedule/entry/src/main/ets/pages/Chats.ets:70` (stale copy, not retargeted when `mod-dots-readonly` narrowed the feature). Counter-evidence: `DotsPane.ets:55`, `:315-321`; `packages/dsh-dots/src/rpc.ts:1279-1282`; `packages/dsh-dots/src/chatPreset/ids.ts:15` (no dots preset); B7.
- *A correct fix must:* make this string say only what is true today (read-only; commands unavailable and why), keep it byte-consistent with `DotsPane.ets:55`, and add a guard that fails if "发指令"/"发指令" capability wording reappears in a dots-visible string while the RPC remains DARK. Deleting the claim without an honest replacement is not enough. If the batch instead makes publish real, it must first make the RPC reachable and then retarget **both** pages in the same diff.

**F-2 — both panes and `Chats.ets` promise that dots sessions will "auto-sync over" although nothing can create one.**
- *Symptom:* "先在设置里配置仓库；之后 dots 会话会在后台自动同步过来" (`DotsPane.ets:64`) / the `Chats.ets:70` variant, plus `CloudChatPane.ets:42`. On the real synced repo there is no `chats/` at all; no dots preset exists and no `sessionCreate` RPC/app capability exists, so configuring the repo can never produce a dots row today.
- *Cause:* `DotsPane.ets:63-64`, `CloudChatPane.ets:41-42`, `Chats.ets:66,70` — an unconditional future promise written when the creation path was still planned. Evidence: B7, `docs/MODULES.md:941` ("今天还没有任何东西能创建 dots 会话"), `docs/CLOUD-CHAT-AND-DOTS.md:180-184` (creation/publish are later phases).
- *A correct fix must:* either (a) state the dependency explicitly ("only sessions created on the PC with a chat preset will appear; dots creation is not available"), or (b) actually deliver the creation path and then make the promise true. A cross-file parity guard must assert the three empty strings agree and that none contains an unconditional "自动同步过来" while the precondition is unmet.

### P2

**F-3 — "已同步" can coexist with silently dropped intents.**
- *Symptom:* a cycle that discarded one or more intents still renders the single legal success string `已同步 · HH:MM`; the user is never told an edit/upsert was abandoned. Dropped is expressly meant to be "单独上报" (`syncProtocolStore.ets:78`).
- *Cause:* `syncStatusStore.ets:264-280` omits `outcome.dropped` from its success criterion, and `setSynced()` (`:329-339`) has no dropped argument. `syncProtocolStore.ets:235-241` returns `ok:true` with `dropped` populated; `model/syncProtocol.ts:496-498,678-704` defines what was dropped.
- *A correct fix must:* surface a dropped count/reason in a user-visible place (status line or tool result) **or** prove that dropped can never occur on the affected path and pin that proof in a test. It must not weaken the existing success test or relabel a drop as a successful sync of that intent.

**F-4 — the same timeliness over-promise survives in `Chats.ets` after being removed from the panes.**
- *Symptom:* "列表在下次同步后更新，回到本页即可看到。" — `Chats.ets.onPageShow()` (`:121`) re-reads the local index, but an in-flight `syncController.pullNow()` can land later, so "即可看到" is not guaranteed. The panes were fixed with an explicit rationale against exactly this wording.
- *Cause:* `Chats.ets:66`, `:70` vs `DotsPane.ets:23-27` and `CloudChatPane.ets:14-17`. This is MODULES §0.1 item 9's "comment says the wrong event" class applied to user copy.
- *A correct fix must:* use the panes' honest phrasing ("本页显示上次读取到的同步结果" or an exact description of the onPageShow read), and extend `emptyStateDoctrine.test.mjs` so both the panes **and** `Chats.ets` are scanned for "回到本页即可看到" / "最近一次" style promises.

**F-5 — "在电脑上继续" claims it will take over *this* session, but only opens a generic remote page.**
- *Symptom:* "在电脑上打开 DSH 接管这条会话" while the handler passes only `{url}` — no chat id, no preset, no navigation to the session.
- *Cause:* `ChatDetail.ets:406` vs `:162-172`; the router target is `routeToRemote()` with a single URL param.
- *A correct fix must:* either change the copy to state the truth ("跳转到远程控制页，请在电脑上自行打开对应会话") or pass a proven session identifier that the remote page actually consumes. A guard must assert copy and handler agree.

**F-6 — dead `SettingsHost` still stamps a false "上次同步" after a pure status query.** (`unproven` user visibility)
- *Symptom:* any successful op, including `status(true)`, sets `lastSyncAt=nowIso()` and `AboutSection` renders `上次同步：今天 HH:MM · 上次同步成功`. This contradicts the live `SettingsSync.ets:710-719` rule.
- *Cause:* `SettingsHost.ets:820-845`, `:1034-1038`; `AboutSection.ets:167`; `syncError.ts:785-802`.
- *A correct fix must:* remove or align the dead path, and prove reachability either way. I could not find an instantiation of `SettingsHost` — **user-visible impact is `unproven`**, so this is P2, not P1. Do not "fix" it by deleting the live page's honest guard.

## Acceptance rubric (exact checks I will run on the delivered diff)

I will re-run all of these myself and require named captures under `.tmp/b24/review-*`.

1. **Assertion/test counts before → after.** Recount with the same read-only counter (B12).
   Per touched test file, record `assert.`/`test(` before and after and classify every changed
   assertion as `strengthened` / `equivalent-retarget` / `weakened` / `deleted`.
   Require `weakened = 0`, `deleted = 0`, case count non-decreasing unless a deletion is
   proved to remove a feature that the diff also deletes (then the exact removed cases must
   be named). No `.skip`, no raised timeouts, no `assert.equal` → `assert.ok` downgrade,
   no exact-match → substring relaxation.
2. **Rule 9 / capture discipline.** Any diff touching `.ets` needs a *real*
   `build-harmony.ps1` log: `CompileArkTS` EXECUTED for the touched file, **0** UP-TO-DATE
   for that task, `BUILD SUCCESSFUL`, plus the console tail containing `✓ 产物验收通过`
   and `[overlay] applied=false`. Module evidence = retained log + source diff; HAP/abc
   hashes and console tails overwritten by a later build are tree facts, not module evidence
   (MODULES §0.1 item 9). Every gate run must be `Tee-Object`-captured to a non-zero-byte
   file with an exit-code line; 0-byte captures count as "not run" (item 4). If the plugin
   package is touched: `node scripts/build.mjs` exit 0 in `packages/dsh-dots` and committed
   `dist/` byte-identical to a fresh `tsc`; use the **package-cwd** test command from B13,
   not the documented root-cwd red form, unless the cwd issue is separately fixed.
3. **Honesty-of-copy checks.** For every user-visible string added/changed, I require a guard
   test that (a) pins the new exact string and (b) negatively pins the old over-promise.
   Cross-page parity guard across `Chats.ets`, `DotsPane.ets`, `CloudChatPane.ets`,
   `ChatDetail.ets`. For every new disabled control: reason visible/tappable per
   `STATE-UI.md` §3 (`blockedTapText`, no bare `.enabled(false)` swallowing without a reason).
   For every new "synced/success/sent/created" claim: name the production caller
   (MODULES §0.1 item 5); `unverified` if none, never "done".
4. **No-weakening rule.** No deletion or relaxation of existing assertions/guards, no
   fail-closed → fallback conversion, no widening of an allow-list (sync path allow-list,
   chat export allow-list, grant tools), no new token/credential into UI/logs/git, and no
   claim enabled while its gate (channel verification, grant, lease/sha) is absent.
5. **Independent re-run.** I will rerun the focused suites and the full plugin/app suites
   with fresh captures, compare with the Designer's numbers, and only then change the
   verdict. Device/real-DSH behaviour remains `unverified` unless evidence is supplied.

## Round 2 (implementation diff) — REVIEWED

> Reviewed 2026-11-30 against the **actual** uncommitted diff (`git status --porcelain`:
> 34 modified + 8 new files, including this review file; `git diff --numstat HEAD`:
> 411 insertions / 166 deletions over tracked files). I read the full diff saved to
> `.tmp/b24/review-diff-app.txt` (82,820 B) and `.tmp/b24/review-diff-plugin.txt`
> (24,682 B) plus every new file and every changed test. I did **not** read the other
> lanes' audit/research outputs. All runtime/device statements remain `unverified`.

### R2.0 Verdict summary

| Severity | Count | Items |
| --- | --- | --- |
| P0 | **0** | none |
| P1 | **0** | none surviving (F-1, F-2, F-4, F-5 are closed; F-6 user-visible claim removed) |
| P2 | **5** | R2-1 … R2-5 (below) |

**Verdict: freeze.** Reason: all four baseline user-visible-claim findings are actually
closed in the delivered tree with byte-pinned guards, the `synced`/`上次同步` split is
airtight on every **app** surface I can grep, the dots preset is textually consistent
with the publish allow-list, and no assertion was weakened or deleted. The five
surviving P2s are coverage/honesty residues, not blockers; none is a false claim about a
completed sync that the app cannot prove.

### R2.1 Per-module adversarial read

**M1 `mod-plugin-preset-dots` — PASS with `unproven` activation.**
- `packages/dsh-dots/cordis.patch.yml:66-96` adds a third top-level `- insert:` block,
  `preset-dots` → `config.id: dots`, `order: 5`, plugins = persona + the **byte-identical**
  compaction group copied from the chat block (`:87-96` vs `:48-57`).
- `packages/dsh-dots/test/preset-dots-row.test.mjs:80-91` pins exactly two preset rows,
  one per insert block, ids `{preset-chat, preset-dots}`; `:100-109` pins only that the
  two orders **differ**; `:111-123` pins one persona + identical compaction group;
  `:125-135` pins the persona's honesty clause; `:137-146` pins `PUBLISHABLE_PRESET_IDS`
  still `['chat','dots']` (`src/chats/exportChats.ts:97`).
- Duplicate-id/order against **DSH host** presets (`standard`/`ptc`/`minimal`) could not
  be verified: the ASAR checkout is not present at the advertised path and no host
  preset `order:` was found in the installed profile. The guard covers only the two
  plugin rows. **Safe as far as provable; real-DSH selection/reload `unproven`.**
- Persona honesty: `cordis.patch.yml:78-83` never says "no tools", says timeline tools
  may be used and forbids claiming unperformed actions. The description at `:72` also
  mentions "定时任务" without naming a tool — `unproven`, not a provable false claim.
  Chat's `installChatToolDeny` is still unwired for both presets
  (`src/chatPreset/index.ts:4`, `isolate.ts:370`) — pre-existing design debt, not b24.

**M2 `mod-plugin-chat-publish-proof` — PASS.** New `packages/dsh-dots/test/chat-publish-e2e.test.mjs`
(49 `assert.`, 2 tests) actually transpiles the **current src**, uses a real bare remote +
work clone, a real zstd session, and the real `V2SyncRuntime.createChatExportPhase()`
(`:233`). It pins artifact bytes (`:254-277`), exactly three POSIX add paths (`:280-283`),
the commit subject/trailers (`:287-296`), push args (`:300-301`), and that a `standard`
session is never published (`:276-277`, `:316`). Mutate-in-mind: removing the chat-export
phase or widening the allow-list fails multiple assertions; E2E-02 fails if any of four
non-chat header shapes starts exporting. No source changed — appropriate.

**M3 `mod-plugin-panel-status-truth` — PASS for the failure-precedence goal; one P2 residue (R2-1).**
- `packages/dsh-dots/src/sync/panelStatus.ts:64-81` is a total function: only `ok===false`
  or `cycle.ok===false` produces text; `message` is reused only from a reviewed safe set
  (`:21-26`), otherwise a typed-code table (`:32-49`) or a fixed generic (`:79-80`).
  `safeTypedCode` (`:51-54`) blocks path/token-shaped codes.
- `src/rpc.ts:443-452` computes `v2Failure` before building `status`, catches a throwing
  port; `src/index.ts:182-183` injects a lazy `v2Status` getter without adding `ctx.effect`.
  `src/engine/types.ts:109-116` documents the new optional field. `src/client.js:1003-1007`
  renders `lean.status.v2failed` before `lastSyncAt`. `locale/{zh,en}.json` and
  `dist/{client,index,rpc}.js` + new `dist/sync/panelStatus.js` are in sync.
- `packages/dsh-dots/test/panel-status-truth.test.mjs` 7 real tests / 38 asserts drive
  the real `dist` RPC and the real `client.js` render seam; PT-04 (`:202-221`) proves no
  path/token leaks even with a hostile runtime `message`; PT-05 (`:224-231`) covers a
  top-level `ok` with `cycle.ok===false`. Strong.
- Residue: `src/client.js:1007` still renders `已同步 · HH:MM` from persisted
  `status.lastSyncAt` whenever `v2Failure===''`, and PT-02/PT-03 explicitly lock that
  behavior (`test/panel-status-truth.test.mjs:185`, `:195-196`). See R2-1.

**M4 `mod-app-cloud-copy-truth` — PASS.** All four baseline claims are gone:
- `pages/Chats.ets:66` now `云端会话要在电脑上以 Chat 模式新建…；本页显示上次读取到的同步结果。`;
  `:70` now `dots 会话要在电脑上以 Dots 模式新建…；本页只读查看，暂不能发指令。` —
  byte-identical to the approved guards in `tools/test/cloudCopyParity.test.mjs:24-27`.
- `pages/panes/CloudChatPane.ets:42` matches `Chats.ets:66` byte-for-byte;
  `pages/panes/DotsPane.ets:64` states the Dots creation path and the honest tail.
- `pages/ChatDetail.ets:406` now `在电脑上继续：打开远程控制页，用你自己的 DSH 继续这条会话…`
  — matches the actual handler (`:162-172`, only `{url}` pushed).
- `tools/test/cloudCopyParity.test.mjs:40-98` (5 tests/17 asserts) pins all four exact
  sentences, scans **all** of `pages/**` (including comments) for the two old promises,
  and pins the unchanged router call and disabled 发指令 control. `emptyStateDoctrine`
  ED-05 and `homeEntries` were retargeted, not just deleted. Mutate-in-mind: any return
  of "回到本页即可看到" / "可查看实例并对会话发指令" fails PC-02 and ED-05.

**M5 `mod-app-sync-status-truth` — PASS on every app surface.**
- New `model/syncFreshness.ts:78-93` is total: `ok=false → ''`, invalid/future `atMs → 尚未同步`,
  live success → `已同步 · HH:MM`, persisted success → **only** `上次同步 MM-DD HH:MM`.
- `model/syncStatusPersist.ts:224-247` calls it in `bootSurface`; `model/syncStatusLine.ts:95-98`
  calls it for the settings-row `synced` branch; `services/syncStatusStore.ets:320-337`
  persists `atMs` and `:363` injects `Date.now()`. `components/settings/AboutSection.ets:155-165`
  deletes the old outcome row entirely; `SettingsHost.ets` drops the dead `lastSyncError`.
- New `tools/test/syncTruth.test.mjs` (8 tests/57 asserts) pins the whole chain; H8 in
  `statusHonestyRegression.test.mjs` tightened the template-interpolation composers from
  `['model/syncStatusPersist.ts']` to `[]`, proving the last composer is gone.
- `TEXT_RETRY_NEXT` (`syncFreshness.ts:42`) points at real triggers:
  `pages/Home.ets:256-269` (`onPageShow → maybeForegroundSync`) and `:387`
  (`runOnce(...,'network')`), with `syncTriggerPolicy.ts` 5-min cooldown; F8 pins all of it.

### R2.2 Direct answers to the five questions

**(a) Any user-visible sentence still claiming something the code cannot prove?**
One, on the plugin panel (R2-1, P2). On the **app** side: none found — I grepped all 46
`已同步` hits under `apps/.../ets`; the only live renderers are `syncStatusStore.liveView()`
(in-process) and constants/comments, and `AboutSection`'s old outcome row is deleted.
`SettingsSync.ets:597` and `model/settingsMenu.ts:52` both go through
`syncStatusLineOf → bootSurface → syncFreshnessText`.

**(b) Is the `synced` vs `上次同步` split airtight?** **Yes on app, no on plugin panel.**
Every app surface I can find is airtight (`syncStatusStore.ets:405-415`,
`syncStatusPersist.ts:238-246`, `syncStatusLine.ts:94-99`, `settingsMenu.ts:49-57`,
`SettingsSync.ets:595-600`, `AboutSection.ets:155-165`). The plugin panel still shows
`已同步 · HH:MM` from persisted `lastSyncAt` (`src/client.js:1007`) and tests lock it.

**(c) Is the dots preset row safe to activate on a real DSH?**
Textually yes: id/order/plugin-shape/persona are pinned, `PUBLISHABLE_PRESET_IDS`
already contained `dots` before this batch, and the compaction group is byte-identical
to the chat one. Duplicate id/order vs **host** presets, actual preset selection, and
plugin reload are `unproven` — no real DSH was started and the ASAR host preset files
were not readable here.

**(d) Any assertion weakened or deleted anywhere?**
I recounted with the same read-only counter as Round 1:
- app: 155 files / **14,617** `assert.` / **4,239** `test()` → 157 / **14,720** / **4,252**
  (Δ +103 asserts, +13 tests; new `cloudCopyParity` 17/5, `syncTruth` 57/8).
- plugin: 95 / **6,779** / **1,235** → 98 / **6,904** / **1,253**
  (Δ +125 asserts, +18 tests; new `preset-dots-row` 37/7, `panel-status-truth` 38/7,
  `chat-publish-e2e` 49/2).
- 25 removed `assert.` lines on the app side and 2 on the plugin side. I read every one
  (`review-diff-*.txt` lines 662, 664, 694, 714, 719, 720, 722, 741, 755, 769, 773, 812,
  870, 889, 905, 960, 1057, 1064, 1077, 1095, 1107, 1116, 1127, 1142, 1154, 1161; plugin
  341, 379). **All are semantic retargets** of now-invalid expectations (old promise must
  be present, old 已同步 string, 2 insert blocks, 94 locale keys), each replaced by equal
  or stronger exact-string + negative guards. `weakened = 0`, `deleted = 0`. One nuance,
  not a weakening: ED-05's "two panes differ only by noun" normalization now maps both
  `dots`→`云端` **and** `Dots 模式`→`Chat 模式`, but PC-01/PC-03 pin both full strings
  byte-for-byte, so the invariant is stronger overall.

**(e) Do the new tests fail if the behaviour regresses?**
Yes for all five modules (mutate-in-mind above). Specific strong points: PC-02 scans the
whole `pages/**` tree including comments; E2E-01 verifies the pushed remote blob, not a
mock; PT-01/04 verify the actual `dist` render with a hostile message; H8's empty composer
list makes reintroducing a success composer red; preset-dots-row (f) fails if the publish
allow-list loses either id. Weakest seam: no test proves `src/index.ts` actually injects
`v2Status` (only `rpc.ts` and `client.js` are exercised with a directly injected port);
that is a small coverage hole, not a weakened assertion.

### R2.3 Surviving P2 findings

**R2-1 — plugin panel can still show a persisted success as current state.**
- *Symptom:* after a plugin/host restart with `v2Failure===''` (latest conclusion success
  with no pending intents, or no `v2Status` port), `src/client.js:1007` renders
  `已同步 · HH:MM` from persisted `status.lastSyncAt`. This is the exact claim the app
  side removed. It is test-locked: `test/panel-status-truth.test.mjs:185,195-196`.
- *Cause:* `packages/dsh-dots/src/client.js:1003-1007`; `src/engine/types.ts:109-116`.
- *Correct fix must:* render `上次同步 MM-DD HH:MM` for persisted `lastSyncAt` on the
  plugin panel too (or prove that this panel is exempt and retarget PT-02/PT-03); must
  not delete the failure-precedence guard.

**R2-2 — baseline F-3 survives: `dropped` still invisible in the sync status.**
- `apps/.../services/syncStatusStore.ets:264-280` still tests only `ok/pending/failed`;
  `syncProtocolStore.ets:235-241` can return `ok:true` with `dropped` populated. No new
  copy or guard mentions dropped. Not a blocker because the cycle really did push.

**R2-3 — flake ledger not updated; final plugin capture incomplete.**
- The clean-tree baseline `.tmp/b24/baseline-plugin.out` (157,188 B, 20:10:09) had one
  failure in `askpass-cmd-shape.test.mjs:149` (`actual ding_haoran`, the file's own fake
  user at `:29`, so **no credential leak**); two later full runs were green. `docs/FLAKES.md`
  has **no** b24 row, contrary to its own "append a row" rule (`:14`). Also
  `.tmp/b24/g2-plugin-suite-final.out` (37,888 B, 21:06:44) has **no** `ℹ tests` summary
  and `.tmp/b24/g2-build.out` is absent; the green capture that actually covers the final
  plugin tree is `.tmp/b24/w5-plugin-suite.out` (124,049 B, 20:58:51, 1180/1178/0/2,
  `SUITE_EXIT=0`) — all plugin sources were last edited by 20:56:45 and dist rebuilt
  20:57:22. Designer's cited "final" capture should be replaced by w5's.

**R2-4 — some cited evidence predates the last source edits.**
- Designer cites `.tmp/b24/w3-app-suite-2.out` (21:01:52) but the last app sources were
  edited 21:03:12/21:03:19; the capture that actually covers the final tree is
  `.tmp/b24/w4-app-suite.out` (21:04:05, 3469/3469/0/0). `validate-app` was last run at
  21:02:11 (`.tmp/b24/w4-validate.out`), also before the final `Index.ets` /
  `SchedulePane.ets` import edits; the 21:07–21:15 ArkTS build mitigates this, but the
  gate row should be recaptured for exactness.

**R2-5 — dots preset real-DSH activation `unproven`.**
- `order: 5` vs host preset orders could not be checked; no real DSH reload/selection
  happened. Not fixable by a code assertion alone; record as `unverified` in the report.

### R2.4 Rule 9 / capture verification (independently checked)

- Build log `apps/arkui-schedule/.build-logs/build-20261130-210719.log` **103,706 B**,
  mtime **21:15:26** > newest source edit **21:03:19**; line 1410
  `Finished :entry:default@CompileArkTS... after 4 min 16 s 665 ms` (EXECUTED), zero
  `UP-TO-DATE.*CompileArkTS`, zero `ERROR`, line 1431 `BUILD SUCCESSFUL in 7 min 21 s 477 ms`,
  line 1433 `42 tasks in total: 23 executed, 19 up-to-date`. Console
  `.tmp/b24/g1-build-console.out` (7,492 B) contains `✓ 产物验收通过` and
  `[overlay] applied=false` at `:35-39`. Rule 9 satisfied; HAP hashes are tree facts and
  not cited as module evidence.
- App suite final `.tmp/b24/w4-app-suite.out` **3469/3469/0/0**, `APP_SUITE_EXIT=0`.
  Plugin suite final covering the tree `.tmp/b24/w5-plugin-suite.out` **1180/1178/0/2**,
  `SUITE_EXIT=0`; `tsc --noEmit` `.tmp/b24/g2-tsc.out` `TSC_NOEMIT_EXIT=0`;
  `.tmp/b24/w5-fresh-tsc.out` ends `DIST-FRESHNESS: 80 js files, 0 mismatch` after rebuild.
  `validate-app` `.tmp/b24/w4-validate.out` 8/8 (see R2-4 for timing).
- No git write, no build run by me; all captures above were pre-existing.

### R2.5 Final verdict

**Verdict: freeze** — P0 0 / P1 0 / P2 5. The four baseline P1s and the P2 over-promise
are genuinely closed with byte-pinned, mutation-sensitive guards; no assertion was
weakened or deleted; Rule 9 evidence is retained and post-dates the final source edits.
R2-1 is the only item touching the "no persisted success may render 已同步" doctrine, and
it lives on a surface this batch did not claim to change — fix or explicitly exempt it
in the next batch rather than holding this one.

## Round 3 (delta) — REVIEWED

Delta read directly from the tree (not from the summary): tracked diff re-saved to
`.tmp/b24/review-r3-plugin.txt` (32,626 B) plus full reads of the untracked
`src/sync/panelStatus.ts` and the changed test files. `git diff --numstat HEAD` for
every `apps/**` path is **identical** to Round 2; only `packages/dsh-dots` changed
(`dist/client.js` 43+/3−, `src/client.js` 43+/3−, locale 2+ each, four plugin tests).

**(a) Split on both sides?** **Yes.** The plugin renderer precedence is now
busy → unconfigured → blocked → local error → `v2Failure` → persisted stamp → neutral
(`src/client.js:1013-1037`); `st.lastSyncAt` is consumed only via `fmtStamp` at `:1034`,
and no surface renders a state claim from a persisted timestamp. App surfaces remain as
verified in R2.2 (no app file changed in this delta). `lean.status.synced` is retained as
a literal (`src/client.js:104,232`) but has **no renderer use** in this panel — PT-07
`:265` and PT-08 `:290` independently assert `Synced ·` never appears.

**(b) `fmtStamp` / `persistedPanelText` divergence.** Real but low risk. Both implement
the same `MM-DD HH:MM` + invalid/future → empty rule (`src/client.js:922-936`,
`src/sync/panelStatus.ts:90-113`); PT-08 pins agreement for the FIXED_ISO instant, for
future/invalid inputs, and for zh/en (`test/panel-status-truth.test.mjs:268-299`). It is
**not** an exhaustive mirror: `persistedPanelText` takes epoch ms while `fmtStamp` takes
an ISO string, and `persistedPanelText` has **no production caller** (grep: only tests),
so the "唯一判定点" wording at `src/client.js:920` overstates it. New P2 R3-1 below.

**(c) Weakening in the touched tests?** None. All removed assertions are retargets of
an invalid old expectation: `client-lean-inventory.test.mjs:460-467` old exact
`已同步 · 08:30` → new exact `上次同步 01-01 08:30` **plus** a negative `已同步` check;
`locale.test.mjs` 94 → 96 keys with new named keys and exact zh/en literals
(`:120-128`, `:150-157`, `:186-195`); PT-02/PT-03 (`panel-status-truth.test.mjs:188-210`)
old `lean.status.synced` equality → timestamp equality plus negative. Counts: app
unchanged **14,720 / 4,252**; plugin **6,904/1,235 → 6,934/1,256** (top-level tests:
PT 7→9). `weakened = 0`, `deleted = 0`.

**(d) Rule 9 still valid?** Yes. Newest app source remains `SchedulePane.ets` at
**21:03:19**, older than build log `build-20261130-210719.log` (**21:15:26**); all
delta edits are under `packages/dsh-dots` (src ≤21:39:36, dist rebuilt **21:42:30**).
Fresh captures I verified: `.tmp/b24/w6-plugin-suite.out` 1182/1180/0/2 `SUITE_EXIT=0`
(21:43:51), `g3-app-suite-final.out` 3469/3469/0/0 (21:35:16), `g3-validate-final.out`
8/8, `g3-tsc-final.out` `TSC_EXIT=0`, `g3-overlay-final.out` `applied=false / orphans=0`
(21:35:20), `w6-build.out` `BUILD_EXIT=0`, `w6-panel.out` 9/9. R2-4 is closed.

**Status changes:** R2-1 **CLOSED**; R2-4 **CLOSED**; R2-3 was still unregistered in
`docs/FLAKES.md` at my check time (docs lane in flight) — record as pending, not a
code defect. R2-2 (**dropped intents invisible**, `syncStatusStore.ets:264-280`) and
R2-5 (**no real DSH / host preset activation**) are **registered-left by design**:
out of this batch's scope, no code path or evidence changes them.

**New P2 R3-1 (non-blocking):** `src/client.js:13` still describes the status line as
`已同步 · HH:MM` — a stale comment naming the old state claim (MODULES §0.1 item 9);
and `persistedPanelText` is a test-only duplicate of the real renderer's `fmtStamp`.
Fix = retarget the header comment and either call the shared projection from the panel
or state plainly that `fmtStamp` is the production judge with PT-08 guarding the mirror.

**Final verdict: freeze — P0 0 / P1 0 / P2 4** (R2-2 registered-left, R2-3 flake ledger
still unregistered at check time, R2-5 registered-left, R3-1 new). The persisted-success
split now holds on both app and plugin panel, the delta weakened nothing, and Rule 9
coverage is re-proved on the settled tree.

### Final micro-delta (w6b) — R3-1 CLOSED

I re-derived comment-only status myself from the saved Round-3 diff
(`.tmp/b24/review-r3-plugin.txt`, 32,626 B) versus a fresh full diff
(`.tmp/b24/review-r4-plugin.txt`): for `src/client.js` and `dist/client.js` the
non-comment `+`/`-` lines are **22/22 identical** (no code line added, removed or
reordered); `src/sync/panelStatus.ts` (untracked, so absent from both diffs) still has
the same code body at `:88-118` (`LAST_SYNC_CLAIM_PREFIX`, `validMs`, `two`, `stampOf`,
`persistedPanelText`) — only the blocks at `client.js:13-18`, `:920-930` and
`panelStatus.ts:104-113` were rewritten to describe the precedence/mirror/oracle
correctly. Dist hashes confirmed: `dist/client.js` 89,439 B / `799b30d2…`,
`dist/sync/panelStatus.js` 6,145 B / `e5a83fe6…`, both 21:55:04. Gates re-verified:
`w6b-panel.out` 9/9, `w6b-plugin-suite.out` 1182/1180/0/2 (`SUITE_EXIT=0`),
`w6b-build.out` `BUILD_EXIT=0`. R2-3 is also closed — `docs/FLAKES.md:12` now records the
b24 askpass one-off with capture, named case, green reruns and no timeout change.

**Final verdict: freeze — P0 0 / P1 0 / P2 2** (R2-2 dropped-intent invisibility and R2-5
no-real-DSH, both deliberately registered-left, out of batch scope). R3-1, R2-1, R2-3 and
R2-4 are closed; no behaviour changed in the micro-delta and no assertion was weakened.
