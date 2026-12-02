# REVIEW-b35 — 平板新建云端会话（`mod-app-chat-create` + `mod-plugin-chat-create`）

Independent read-only review. Route `dsh-opencode-go / deepseek-v4.1-flash / reasoning_effort: high`.
HEAD `38038e5`, uncommitted working tree, batch "b35". Author did not write this diff.

Method: read `.tmp/b35/CONTRACT.md`, the full working diff, `docs/HANDOFF-2026-11-28.md` §4/§8,
the new modules and tests; ran the new plugin tests (37/37 pass), the new tablet model test (21/21 pass)
and the assertion census; byte-searched the built `modules.abc`; audited the cited gate captures.
No source, test, dist or index was modified; no git write, no Harmony build, no overlay apply/restore.

**Verdict: `freeze-with-fixes`. P0 0 / P1 5 / P2 10 / P3 4.**

---

## 0. What is actually sound (so the P1 list is read as a delta, not a rewrite)

* The two-writer invariant holds in code. The tablet has exactly two write call sites, both to
  `<filesDir>/git-repo/chat-requests/<id>.json` (`services/chatRequestStore.ets:280`, `:330`); the ack
  path is never constructed as a write target. The plugin's only write is
  `writeAckAtomic()` over `ackPathOf(id)` (`chats/createChat.ts:126-141`, `:192`); it never writes
  `<id>.json`.
* Three whitelists agree and are each exactly as narrow as claimed:
  tablet commit set `syncUploadScope.ts:61-76` (`isUploadExceptionPath` / `isUploadExceptionAlias`)
  and `:142-160` (`isUploadableTimelinePath`) → `model/chatRequest.ts:296-310`; bridge
  `git-bridge.js:2627-2629` (`/^chat-requests\/cr-[0-9a-f]{16}\.json$/`); plugin classification
  `sync/cycle.ts:322-324` → `chats/requests.ts:152-167` (ack only). No request path can enter the
  plugin's commit (`cycle.ts:1830-1832` filters against `isConfinedChatAckPath`) and no ack path can
  enter the tablet's commit (both tablet predicates reject `.ack.json`).
* Adding ack paths to `isConfinedSyncPath` is the right call and is pinned: a commit whose only path
  is the ack classifies as ours (`cycle.ts:357-371`, `test/chat-create-phase.test.mjs:418`), so the
  plugin does not fall into `E_LOCAL_PENDING` on its own clone.
* `created` is only written after a non-empty `sessionId` (`createChat.ts:258-284`); a failed rename
  degrades to `created` + `E_TITLE_NOT_APPLIED` (`createChat.ts:376-384`), never to `failed`.
  `failed` messages are frozen constants; no raw error, path or token can reach the repo
  (`createChat.ts:262-266`, tested `chat-create-phase.test.mjs:223-239`).
* 24 h boundary is `>=` on both sides with the same constant (`requests.ts:44`, `:308-326`;
  `chatRequest.ts:38`, `:221-226`).
* The create affordance is absent from the dots segment and the reason is real (the request cannot
  name a preset; `chat` is hard-coded at `createChat.ts:368`), not cosmetic
  (`Chats.ets:800-820`, `CloudChatPane.ets:322-342`).
* The tablet does not claim "已创建" before an ack. The only success toast is
  `已请求，等电脑同步后创建` (`Chats.ets:246`, `CloudChatPane.ets:141`).

Everything below is what survives an adversarial read.

---

## 1. P0 — none

No data loss, no false "created", no credential/path leak, no path-traversal escape. The tablet's
own device filter is fail-closed (`chatRequestStore.ets:205-207`) and the plugin treats the request
as untrusted (shape/length/epoch/character-set checks, `requests.ts:201-230`).

---

## 2. P1 — five findings

### P1-1 (blocking) The per-cycle cap starves requests permanently; the docs claim the opposite

`chats/createChat.ts:301`:

```ts
for (const name of sortRequestFileNames(names).slice(0, capOf(options))) {
```

`names` is **every** `cr-*.json` in `chat-requests/` — including request files whose ack already
exists and files whose request was cancelled. Neither side ever deletes a request file: the tablet
has no delete (`chatRequestStore.ets`), the plugin has no delete (`createChat.ts`), and the documented
30-day GC is not implemented (`docs/CHAT-APP.md:247`). So the five lexicographically smallest ids are
re-examined **every cycle, forever**, and every later request is outside the slice.

Consequences, deterministically:

* a request is examined only if its id sorts among the 5 smallest of *all* files present — with N
  terminal files that is `5/(N+1)`. One skip is permanent: the file set only grows, so the request's
  rank can only worsen. Expected number of requests ever processed is on the order of `log N` record
  minima; after ~20 creates most new requests are dead on arrival.
* a starved request gets no ack, so the tablet shows `已请求，等电脑处理` and then, 24 h later,
  `已过期：超过 24 小时未处理，没有创建会话` — the plugin never looked at it.
* cancelled requests are worse: `verdictOf` returns `skip` for them and `handleOne` writes **no**
  ack (`requests.ts:306-307`), so every cancellation permanently consumes one of the five slots.
  Five cancellations = the feature is dead.
* every cycle also burns five `git show HEAD:…ack.json` calls on those same five old files.

`docs/CHAT-APP.md:214` states the opposite: *"每周期最多 5 条，按 `requestId` 升序（不会饿死：顺序稳定）"*.
Stable order over an ever-growing set is exactly what guarantees starvation. The root cause is the
frozen contract *"at most 5 request files examined per desktop cycle"*
(`.tmp/b35/CONTRACT.md:64`), which is unimplementable as stated; the contract itself says "if
something here is impossible, stop and report it" (`:5`) — that did not happen.

This also directly violates precondition ③ of `docs/HANDOFF-2026-11-28.md:88` ("保留期是功能的一
部分… 30 天后连同 ack 一起清理"): the batch registers it as a known boundary and proceeds.

The new test **cements** the defect instead of catching it: `chat-create-phase.test.mjs:270-288`
(CRC-07) asserts 7 requests → exactly the first 5 touched and the other two must have no ack, and
never runs a second cycle.

Smallest honest fix: apply the cap to *actionable* work, not to the enumeration — iterate all sorted
names, let HEAD-acked / disk-acked / cancelled / invalid-name skips not consume the budget, and act
on at most `MAX_REQUESTS_PER_CYCLE` verdicts per cycle. Then CRC-07 must assert that a second cycle
picks up the remaining two and that five terminal files do not block a fresh request. (Implementing
the §8-3 GC helps but is not sufficient: cancelled requests can never be acked, by design.)

### P1-2 The ack is never re-read: the "待创建" block stays "pending" after the session exists

`ChatPendingList` reloads on exactly three events: `aboutToAppear`, `@Watch('onTick')` and
`@Watch('onDeviceChanged')` (`components/ChatCreateSheet.ets:118-144`). Both hosts bump `createTick`
only on a local create/cancel:

* `Chats.ets:161-165` `onPageShow()` → `this.reload()` only (chat list, not the pending tick);
* `Chats.ets:271-289` `pullAndReload()` → `this.reload()` only;
* `CloudChatPane.ets:155-157` `onGlobalRefreshTick()` → `this.reload()` only.

So after the desktop writes the ack and the tablet pulls it, the same screen shows the new
conversation in the list while the request row still says
`已请求，等电脑处理；处理前不会出现在会话列表` (`chatRequest.ts:74`). The local 24 h expiry
(`chatRequest.ts:576-577`) is likewise never re-evaluated while the component stays mounted — a
three-day-old request keeps reading "待创建". The only accidental refresh paths are switching to the
dots segment and back (the `if (this.kind === 'cloud')` branch unmounts the child, `Chats.ets:801`)
or restarting the app. On the Home pane there is no such workaround.

Smallest fix: bump `createTick` inside the existing reload triggers (`onPageShow`,
`onGlobalRefreshTick`, after `pullAndReload`), or pass `tick: this.createTick + this.globalRefreshTick`
and add a source guard that every chat-list reload also advances the pending tick.

### P1-3 "已取消，没有创建会话" is a claim the tablet cannot prove

`cancel()` rewrites the request to `cancelled` whenever no ack file is present **locally**
(`chatRequestStore.ets:298-339`, ack check at `:309-311`). But the desktop may already have created
the session in the window between its own read and its ack write (`createChat.ts:258-284`); the plugin
does not observe the cancel after that point, and it will still write `created`. The ack then wins
(`chatRequest.ts:563-566`), so the row flips from `已取消，没有创建会话` (`chatRequest.ts:82`,
`:573-574`) to `电脑已创建`. During the window the user was told the opposite of the truth, and
there is no cancel protocol on the desktop side — a "cancel" only means "I rewrote the file before
you looked".

Smallest fix: change the cancelled copy to what the tablet can prove, e.g.
`已请求取消；电脑若已开始处理，会话仍可能被创建`, and stop promising "没有创建会话" for a
terminal state that depends on the other machine.

### P1-4 A transient read failure becomes a terminal, permanent rejection

`requests.ts:303-304` says: *"读不到（`text === null`）→ `reject E_REQUEST_INVALID`… 前者还会在下一
轮重试"*. The code does the opposite: `verdictOf` returns `{action:'reject'}` for `null`
(`requests.ts:317-319`) and `handleOne` immediately writes a **failed ack**
(`createChat.ts:221-238`). The ack is write-once, so there is no next-round retry.

Any transient read error — EACCES, a Windows AV lock, a checkout racing the pull — permanently kills
a valid pending request and tells the user `电脑未能创建：请求格式不合法，未创建会话`
(`chatRequest.ts:90`, `:567-570`). That is a false statement about the request's validity.

Smallest fix: `text === null` ⇒ `skip` (no ack, retry next cycle); reserve `reject` for readable but
invalid text. Add a case to CRC-06/CRC-04.

### P1-5 The local expiry sentence overclaims ("没有创建会话")

`chatRequest.ts:80` / `:576-577` render `已过期：超过 24 小时未处理，没有创建会话` whenever no ack is
visible. `docs/CHAT-APP.md:245` itself admits the real limit: the ack may already be committed on the
desktop but not pushed (`cycle.ts:1985-1996`), in which case **the session exists**. Clock skew adds
the mirror case: the tablet can render expired while the desktop, using its own clock
(`requests.ts:326`), still creates the session.

Smallest fix: `已过期：24 小时内没有收到电脑的处理结果，可能没有创建会话` (or "本机未收到回执").
The contract froze the old sentence; it froze a claim the client cannot support, and that should be
raised back to the Lead rather than implemented literally.

---

## 3. P2 — ten findings

1. **The "待创建" block lists terminal rows forever.** `ChatPendingList` renders *all* of
   `entries()` (`ChatCreateSheet.ets:244-250`), and `entries()` returns every view
   (`chatRequestStore.ets:204-208`). A created/expired/cancelled request sits under a heading whose
   meaning is "to be created", indefinitely (nothing prunes it). Fix: render only `pending`
   (+ optionally `failed`) rows, or rename the block to `新建请求` and register the rename in the
   contract/docs. The frozen copy only specifies the title `待创建` for the *pending* block
   (`.tmp/b35/CONTRACT.md:87`).
2. **Session-created-before-ack-durable window duplicates sessions.** The plugin calls
   `host.create()` (`createChat.ts:258-266`) and only afterwards writes the ack (`:279-284`). A crash
   or power loss in that window leaves a real session and no ack; the next cycle sees neither HEAD
   nor disk and creates a second one. `createChat.ts:8-13` claims this cannot happen ("插件重启一次
   就多一个空会话"). Fix: document as a residual window in `docs/CHAT-APP.md` §9.5 and/or record a
   pre-create marker in the plugin's state dir (`<requestId>` → `creating`) so a retry with a marker
   is surfaced to the user instead of silently duplicated.
3. **A transient `showHead` failure is treated as "no ack".** `createChat.ts:199-205` swallows the
   error as `''`, so an unreadable HEAD means "not yet acked" and can create a second session for an
   already-acked request. Fail-closed would be: unreadable ⇒ skip this cycle, no ack. Make the read
   port tri-state (`absent` / `present` / `unreadable`) and add a test.
4. **A disk ack is trusted by existence, not validity.** `createChat.ts:211-217` re-adds any existing
   `<id>.ack.json` without parsing it. A zero-byte ack (power loss between rename and data flush; no
   `fsync` in `writeAckAtomic`) is committed forever, the HEAD check then skips the request for good,
   and the tablet renders pending → expired while the session exists. Fix: parse the disk ack with
   `parseChatAck` (already exported, currently unused in production) and treat unreadable as a
   decision point, not as success.
5. **Writer/reader asymmetry on `sessionId`.** The plugin writes any string verbatim
   (`requests.ts:282-291`, `parseChatAck` deliberately lenient at `:244-256`); the tablet rejects
   `sessionId` > 200 chars or containing `\n`/`\r` (`chatRequest.ts:494-499`). A session id outside
   that envelope yields an ack the tablet silently discards (`readAck` → null), so the row falls back
   to pending → expired although the session exists. Fix: enforce the tablet's bound in
   `hostSessionCreatorOf` (failed ack, no session) or relax the tablet's bound for `sessionId`.
6. **The 5-pending cap is per device, not global.** `create()` counts only this device's rows
   (`chatRequestStore.ets:257-261` → `entries()` filters by `deviceId` at `:205-207`), so two tablets
   can hold 10 pending requests. The contract table says "at most 5 pending requests"
   (`.tmp/b35/CONTRACT.md:63`) without saying per device. Fix either the store (count all rows, filter
   only for display) or the contract — and note it interacts with P1-1.
7. **The `redactionSurface` registration for the two pages is vacuous.** `redactionSurface.test.mjs:386-387`
   registers `CloudChatPane.ets` / `Chats.ets` with route `describeError`; SRC-04 then only asserts the
   file contains `describeError(` — which `Chats.ets:205` already satisfied for an unrelated error
   path before this batch. The new `createReason` / `hideHint` assignments are not constrained at all.
   Fix: assert the specific assignments (`this.createReason = …` may only take model constants or the
   store's typed reasons), or give the batch its own field-level map.
8. **The gate citations in `docs/MODULES.md:1313-1323` do not exist on disk.** Cited:
   `.tmp/b35/app-suite-r2.out`, `.tmp/b35/plugin-suite-r2.out`, `.tmp/b35/validate.out`,
   `.tmp/b35/tsc.out`, `.tmp/b35/hap-strings.out`, and
   `apps/arkui-schedule/.build-logs/build-20261202-211136.log` ("mtime 21:11:47 > 最新源码 21:05:11").
   Present: `.tmp/b35/app-suite-r1.out` (3,582/3,582/0/0 — the same numbers),
   `.tmp/b35/plugin-suite-r1.out` (1,214/1,212/0/2 — the same numbers),
   `build-20261202-203321.log` (20:33:41, i.e. the *r1* build), and no `hap-strings.out`. I
   independently re-derived the artifact claims from `.tmp/b35/hap-r1/ets/modules.abc` by byte search:
   `新建云端对话` ×1, `待创建` ×2, `云端会话可以在本页新建` ×1, `chat-requests` ×1,
   `E_TITLE_NOT_APPLIED` ×1, old sentence ×0 — so the numbers are true, the citations are not.
   Fix: cite `-r1` and `build-20261202-203321.log`, or re-run and keep the r2 artifacts.
9. **The tablet store has zero test coverage and precondition ⑤(i) is unmet.**
   `grep -l chatRequestStore apps/arkui-schedule/tools/test/*.mjs` → 0 files. Nothing asserts the
   single-writer invariant on the tablet side, which `docs/HANDOFF-2026-11-28.md:90` required
   verbatim ("测试枚举平板所有写调用，断言无 ack 路径"). Fix: a source guard enumerating the store's
   write call sites and asserting that the only path built is `chat-requests/<cr-id>.json`.
10. **A basename/doc-id mismatch is rejected but the rejection is invisible to the tablet.** The
    plugin writes the failure ack keyed by the **basename** (`createChat.ts:243-248`), while the
    tablet drops any row whose `doc.requestId !== id` (`chatRequestStore.ets:200-202`), so that ack
    is never rendered and the request stays "pending" until the local 24 h expiry. No wrong ack is
    produced (`ack.requestId` equals the basename, and the tablet's `viewOf` also requires a match,
    `chatRequest.ts:563`), but the file stays in the repo unread forever. Fix: either skip such files
    without an ack (they are not a legitimate request), or let the tablet render a
    "request file is inconsistent" failed row from the ack alone.

---

## 4. P3 / nits

1. `parseChatAck` and `requestPathOf` in `chats/requests.ts` are test-only exports (production uses
   `parseChatRequest` and `ackPathOf`); the plugin therefore never validates the ack it wrote. Dead
   code or a missing self-check — pick one.
2. `titleProblem` / `MAX_REQUEST_TITLE_LENGTH` count UTF-16 code units on both sides
   (`chatRequest.ts:341`, `requests.ts:217`) while the copy says `80 个字`; 40 emoji count as 80.
   Consistent across both machines, so only a copy nit.
3. The tablet's tmp file `<id>.json.tmp-<ts>` from a crashed write is never cleaned
   (`chatRequestStore.ets:388-405`). It cannot enter the commit (whitelist rejects it,
   `chatRequest.ts:306-307`) but it accumulates in the worktree.
4. "已请求" in the pending sentence (`chatRequest.ts:74`) is asserted before the tablet's push has
   succeeded. Nothing was sent yet; the sync status row elsewhere may say the push failed. A wording
   like `已记录，等本机同步后送交电脑` would be provable. (Related to P1-5 but a different clause.)

---

## 5. Attack-list answers, item by item

**A. One writer, one file.**
Tablet→ack: no. The only tablet write sites are `chatRequestStore.ets:280` and `:330`; both build
`${dir}/${id}${REQUEST_SUFFIX}` from an id already validated by `isChatRequestId`, and the bridge
independently rejects an ack-shaped path (`git-bridge.js:2627-2629`). Plugin→request: no.
`createChat.ts` has no write to a request path, and `cycle.ts:1830-1832` re-filters the phase's paths
through `isConfinedChatAckPath` before `addPaths`.
Name collision: `freshId` only checks the **local** directory (`chatRequestStore.ets:366-381`), so
another device's not-yet-pulled id is not seen. Probability is 2⁻⁶⁴ per pair for honest writers; a
malicious repo writer can also overwrite another device's `<id>.json` (cancel it or change its
title), because the file name is the only namespace and there is no per-device subdirectory or
signature. Fail-closed UI ownership does not help (`buildCancelledText` only checks the doc's own
`deviceId`, `chatRequest.ts:394`). Threat model note, not a P0: every repo writer is already trusted
to rewrite `timeline/**`.
Basename/doc mismatch: the plugin rejects with `E_REQUEST_INVALID` keyed by the basename
(`createChat.ts:243-248`) and the tablet refuses to render a row whose doc id differs
(`chatRequestStore.ets:200-202`), so no ack can land on the wrong request (`viewOf` also requires
equality, `chatRequest.ts:563`). The failure ack is invisible (P2-10).

**B. Honest ack.** No path writes `created` without a non-empty session id (`createChat.ts:270-284`);
no path turns a created-but-untitled session into `failed` (`:376-384`); a throwing `create()` yields
`failed` with a frozen message, which is honest about the only fact the plugin has. A created session
whose `create()` promise then rejects is reported as failed (unavoidable without an idempotency key;
worth one line in §9.5). Write-once across a crash is covered *after* the ack lands: disk first
(`:211-217`), then HEAD (`:199-209`). The uncovered windows are before the ack is durable (P2-2) and
an unreadable HEAD (P2-3). Ack write failure counts as `failed` and does not push the path, so the
request stays pending and is retried — honest (`createChat.ts:160-184`).

**C. Expiry and cap determinism.** Both sides use 86 400 000 and `>=`, on the same `createdAt`
(`requests.ts:44`, `:308-326`; `chatRequest.ts:38`, `:221-226`, `:576`). Each side uses its own
clock, which is the residual skew case named in P1-5. The 5-pending cap is enforced only in the
tablet store (`chatRequestStore.ets:257-261`), is per device (P2-6), and is not atomic: the guard is
a per-page `creating` boolean (`Chats.ets:236-239`, `CloudChatPane.ets:131-135`), so two pages (or
two concurrent calls into the singleton store) can both pass the refusal check before either writes.
The per-cycle cap starves requests permanently (P1-1) — the single most important finding in this
review.

**D. Path whitelists.** Exactly as claimed and mutually consistent; see §0. Each rejects aliases
(`chat-requests//…`, backslash, absolute, `..`, uppercase hex, 15/17 digits), and the tablet's
`partitionDirtyPaths` alias handling is equivalent to the old hide-only code
(`syncUploadScope.ts:181-200`). Tests: `chatHideWriteScope.test.mjs:158-240` (WS-10…13),
`pendingUploadDiagnosis.test.mjs:370-389`, `chat-requests.test.mjs` CRQ-01d/01e, CRC-09.
`E_LOCAL_PENDING` risk is handled (see §0). Nothing lets a request into the plugin's commit or an ack
into the tablet's.

**E. No silent loss.** Plugin creates + commit/push fails: the ack is in the local commit
(`cycle.ts:1985-1996`) or on disk (`createChat.ts:211-217`); the tablet sees pending, then the
overclaiming `expired` sentence (P1-5). Plugin creates + export phase fails: the ack stays on disk
uncommitted (`cycle.ts:1850-1864`) and is retried next cycle — correct, unless the next cycle enters
`recover`/`refuse` before the create phase, in which case it stays uncommitted but is not lost.
Tablet push fails: the request stays in the worktree and is picked up by any later successful cycle;
the pending row claims "已请求" before that proof (P3-4) but does not claim delivery, and cancel works.
No path reports `created` without an ack.

**F. Assertions.** See §6. No b35 assertion was deleted; one was redirected
(`emptyStateDoctrine` ED-05(c)) with a legitimate reason, and one new registration is vacuous (P2-7).

**G. ArkTS/UI honesty.** Five states are rendered from one pure model
(`chatRequest.ts:551-580`) and the page never invents a state. The create affordance is absent from
dots and justified. But the UI claims more than it can prove in three places (P1-3 cancelled,
P1-5 expired, P3-4 pending) and never refreshes the ack (P1-2). `已创建` is only ever shown from a
parsed ack with a matching `requestId`.

**H. Scope.** The working tree mixes three lanes: b33 (one `docs/FLAKES.md` row), b34 (instance-delete:
`Instances.ets`, `Settings.ets`, `InstancesPane.ets`, `instanceStore.ets`, `instanceDelete.ts`,
`SettingsInstances.ets` deletion, both `main_pages.json`, `settingsSources.mjs`, the instance/settings
tests, `docs/UI-DESIGN.md`, MODULES §7.21) and b35. I grepped the entire diff of every b34/b33 file
for `chat-request|chatRequest|新建云端对话|待创建|chat-create` → **0 hits**, and the b35 files contain
no instance-delete content. So b35 did not touch the other lane's files; the only shared file is
`docs/MODULES.md`. Two consequences for the Lead: (a) `git status` cannot attribute authorship, so
stage by explicit file list — committing the tree wholesale would ship b34's uncommitted work as b35;
(b) `docs/MODULES.md` §7.21 still says the suite is red at b34 close, which contradicts the b34 row
and the tree (that text belongs to b34, not this review, but it is in the same uncommitted file).

---

## 6. Assertion audit (b35 files only)

Measured with the author's own census (`assert.` occurrences, HEAD vs worktree) plus `git diff -U0`
for per-file test/assert deltas.

| file | Δ tests | Δ `assert.` | classification |
| --- | --- | --- | --- |
| `tools/test/chatRequest.test.mjs` (new) | +21 | +141 | new, model-only |
| `test/chat-requests.test.mjs` (new) | +26 | +89 | new, pure model |
| `test/chat-create-phase.test.mjs` (new) | +11 | +97 | new, phase + cycle integration |
| `tools/test/chatHideWriteScope.test.mjs` | +4 net (2 renamed) | +33 / −0 | **strengthened** (WS-03 extended, WS-10…13 added) |
| `tools/test/pendingUploadDiagnosis.test.mjs` | +1 | +10 / −0 | **strengthened** (PUD-05A) |
| `tools/test/emptyStateDoctrine.test.mjs` | 0 | +6 / −1 | **redirected** — ED-05(c) is legitimate but strictly weaker in one direction: it no longer forces the cloud sentence to name the Chat-preset source, and it allows arbitrary middle clauses |
| `tools/test/cloudCopyParity.test.mjs` | 0 | 0 | **equivalent** (approved constant swapped, still exact) |
| `tools/test/homeEntries.test.mjs` | 0 | +1 / −1 | **equivalent** (exact regex swapped) |
| `tools/test/redactionSurface.test.mjs` | 0 | 0 | registration added, but **vacuous** for the new fields (P2-7) |
| **totals** | app suite **+26** (21 + 4 + 1), plugin suite **+37** (26 + 11) | **+189** (app) / **+186** (plugin) | strengthened 2 · equivalent 2 · redirected 1 · vacuous 1 · **deleted 0 · weakened 0** |

Verification I ran myself (no writes):

* `cd packages/dsh-dots && node --test test/chat-requests.test.mjs test/chat-create-phase.test.mjs`
  → `tests 37 / pass 37 / fail 0`.
* `cd apps/arkui-schedule && node --test tools/test/chatRequest.test.mjs`
  → `tests 21 / pass 21 / fail 0`.
* `.build/model/chatRequest.js` mtime 20:32:19 > `model/chatRequest.ts` 20:26:08, so the tablet test
  ran against current source. `dist/chats/createChat.js` mtime 20:32:10 > `src/.../createChat.ts`
  20:32:04, so the plugin test ran against current source.
* Census: app `assert.` now 15,326 (author's claimed 15,326); plugin 7,035 (claimed 7,035). The
  numbers in the docs are true; only the capture filenames are wrong (P2-8).

The suite numbers are also corroborated by a second capture from the b34 lane
(`docs/MODULES.md:1274`: `.tmp/b34/app-suite-final.out` = 3,582, "+26 from b35"), and by the real
`build-20261202-203321.log`: `Finished :entry:default@CompileArkTS... after 7 s 90 ms`,
`BUILD SUCCESSFUL in 14 s 861 ms`, `42 tasks: 23 executed, 19 up-to-date`, `ERROR` count 0.

---

## 7. Required before freeze (minimal set)

1. **P1-1** rework the per-cycle selection so terminal/cancelled files cannot consume the budget;
   fix CRC-07 to prove the starvation case (5 terminal + 1 new ⇒ new is processed on the next cycle).
2. **P1-2** bump the pending tick from the existing reload triggers; add a source guard tying them
   together.
3. **P1-3** replace the cancelled copy with what the tablet can prove (and update
   `CONTRACT`/`CHAT-APP`/`chatRequest.ts` together — the copy is frozen, so this is a Lead decision).
4. **P1-4** no ack on unreadable request text; retry next cycle.
5. **P1-5** make the expired copy state the observable fact ("no ack received") rather than "no
   session created".
6. **P2-8** correct or regenerate the cited gate captures (one line of docs, but the review verdict
   is currently resting on evidence that is not where the doc says it is).
7. **P2-9** add the tablet-side single-writer guard that HANDOFF §8-5(i) required.

The rest of P2 may ship as registered debt, but P2-1 (the block that says "待创建" while listing
created rows) is user-facing copy and should be fixed in the same pass.

Re-review after the fixes: the diffusion surface is small (one selection loop, one tick wiring, three
copy sentences, one `verdictOf` branch), so a targeted re-run of the two suites plus the byte-level
abc check is enough.

---

## Delta re-review (r2)

Scope: read-only verification of the six deltas only, against the same uncommitted tree (HEAD `38038e5`).
Ran `node --test test/chat-create-phase.test.mjs test/chat-requests.test.mjs` in `packages/dsh-dots`
(**42/42**, dist `21:08:21` > src `21:00:38`), `node --test tools/test/chatRequest.test.mjs` in
`apps/arkui-schedule` (**23/23**, `tools/.build/model/chatRequest.js` `21:06:55` > src `21:02:59`),
`tools/test/redactionSurface.test.mjs` (28/28) and the author's `.tmp/b35/assert-census.cjs`
(app `assert.` 15,342 / plugin 7,057 — both match the docs). No Harmony build, no overlay, no git write.

**Verdict: `freeze-with-fixes`. P0 0 / P1 1 / P2 3 / P3 3.**

### What actually holds (delta 1–6)

1. **P1-1 fixed.** `createChat.ts:333-342` enumerates all sorted names and `acted` advances only when
   `handleOne` returns `true` (`:256-304`, i.e. expired/reject/host-null/failed/created); cancelled,
   HEAD-acked, unreadable, invalid-name and disk-acked returns `false` (`:195-198`, `:206-213`,
   `:226-232`, `:240-244`, `:250-253`). Forward progress is now provable: CRC-12
   (`chat-create-phase.test.mjs:478-497`) and CRC-13 (`:499-530`) both **fail** on the old
   `slice(0, cap)` code (second cycle would create 0; five HEAD-acked ids would fill the slice), so
   neither is vacuous. CRC-07 still pins the cap. No new starvation: budget is consumed only by an
   ack-writing action, so terminal files cannot block a fresh request.
2. **P1-2 fixed for the named triggers.** `Chats.ets:167-172` (`onPageShow`) and `:296-297`
   (`pullAndReload`) advance `createTick`; `CloudChatPane.ets:164-167` (`onGlobalRefreshTick`) does
   too, and both hosts pass it (`Chats.ets:826`, `CloudChatPane.ets:350`). A residual screen remains
   — see ΔP2-2.
3. **P1-3 / P1-5 fixed.** `chatRequest.ts:87` / `:94` carry the two non-committal sentences; CR-15
   (`tools/test/chatRequest.test.mjs:342-348`) pins them and rejects the old wording. The audit
   confirms nothing outside this review file still renders `已取消，没有创建会话` or
   `超过 24 小时未处理，没有创建会话`.
4. **P1-4 fixed.** `requests.ts:319` returns `skip unreadable`; `text` that parses but is invalid
   still rejects (`:321`). CRQ-06d pins both halves.
5. **P2-7 / P2-9 / P2-1 verified.** SRC-07 (`redactionSurface.test.mjs:447-461`) constrains
   `createReason` to `''` / `outcome.reason` / `WRITE_FAILED` in both pages (4 assignments each, all
   allowed). CR-22/CR-23 (`chatRequest.test.mjs:465-485`) lock the store at exactly two
   `writeRequestText(` sites (`chatRequestStore.ets:280`, `:330`), assert no write target can be an
   ack, and assert neither page imports `fileIo`. The block title is `新建请求` in both hosts
   (`Chats.ets:827`, `CloudChatPane.ets:351`) and in the built artifact.
6. **P2-4 fixed; P2-3 not reachable in production (ΔP1-1).** CRC-15 (`:545-555`) is real: a 0-byte
   ack yields empty `paths` and zero `create()` calls, which the existence-only code failed.
7. **P2-8 partly fixed.** Verified as cited: `app-suite-final2.out` **3,585 / 494 / 0 / 0**,
   `plugin-suite-r2.out` **1,219 / 1,217/0/2**, `validate.out` 8/8, `hap-strings.out` (新建请求 ×1,
   待创建 ×1 = the cap sentence, old sentence ×0), Rule-9 `build-20261202-211626.log`
   (`CompileArkTS 4 s 107 ms`, 1 EXECUTED, `\bERROR\b` 0, mtime 21:16:37 > newest source 21:15:54).
   Two citations are still wrong — see ΔP2-3.

### New findings

**ΔP1-1 (P1) "Unreadable HEAD ⇒ skip" cannot fire in production.** `gitPort.ts:421-424` returns
`(await repo.showFile('HEAD', rel)) ?? ''`, and `engine/git.ts:1319-1323` returns `null` for **any**
non-zero `git show` exit (`allowFailure`), not only for "path not in HEAD". A transient object/ACL/
pack corruption therefore reaches `createChat.ts:203-209` as `''` (never a throw), the phase falls
through to §②/③ and can create a **second session** for an already-acked request — exactly the r1
P2-3 failure. CRC-14 (`:532-543`) injects `showHead: async () => { throw }`, a shape the shipped port
never produces, so the guard is tested but unreachable. `docs/CHAT-APP.md:249-250` and
`docs/MODULES.md:1344-1345` now claim "已修", which is false. Related fail-open in the same file:
`fileExists` (`:99-106`) treats *any* stat error and any non-file as "absent", so §② is skipped; if
`<id>.ack.json` exists as a **directory**, `create()` runs every cycle and the ack write then fails
(`:174-178`), i.e. one new session per cycle (the request-side twin case is handled by CRC-16).
Fix: make the read port tri-state (or treat unreadable/non-file as `unreadable` ⇒ skip), and shape
the test like `gitPort`.

**ΔP2-1 (P2) The fix trades starvation for unbounded per-cycle work.** Every valid request name in
the directory costs one `git show HEAD:<ack>` subprocess per cycle (`:333-342` → `:203-209`), and
nothing deletes terminal files (no GC). N acked/cancelled files ⇒ N git spawns every 5 min forever,
with no budget or timeout around the phase (`cycle.ts:1816-1824`). `docs/CHAT-APP.md:254-255` admits
only "每轮枚举变长" — not the per-file git cost. Acceptable only together with the GC; otherwise
bound the scan or check the disk ack before HEAD.

**ΔP2-2 (P2) P1-2 residual: `pages/Chats.ets` has no background-cycle re-read.** It is the only
`ChatPendingList` host without a refresh subscription (only `onPageShow:167-172` and
`pullAndReload:296`). Home's net-regain listener (`Home.ets:320-339`) is unregistered only in
`aboutToDisappear` (`:392-403`), which router navigation to Chats does not call, so a network flap
can land an ack while Chats is on top and the row keeps saying `已请求，等电脑处理`. No on-screen
contradiction (the chat list is equally stale), hence P2, not P1.

**ΔP2-3 (P2) P2-8 residue.** `.tmp/b35/tsc.out`, cited at `MODULES.md:1315`, **does not exist**
(no `tsc*.out` anywhere under `.tmp/b35`). `.tmp/b35/overlay.out`, cited there for
`applied=false`/`orphans=0`, actually contains `[overlay] applied=true` + a restore hint; the
`applied=false` fact lives in `.tmp/b35/build-console-r4.out`. Re-cite or regenerate.

**ΔP3-1** The model comments still describe the removed cap: `requests.ts:46` ("单轮最多检查 5 个请求
文件") and `:333-336` ("由调用方截断…截断线外（饿死）") contradict `createChat.ts:321-330` and
`CHAT-APP.md:214`.
**ΔP3-2** P2-10's skip (`createChat.ts:250-253`) has no regression case (no mismatch fixture in
CRC-01…16), and the reject path still writes a basename-keyed ack while `parseChatAck` never checks
`requestId` against the filename (`:226-233`), so a mismatched but parseable ack is committed and
that request then hangs until the tablet's local expiry.
**ΔP3-3** Stale doc text: `MODULES.md:289` still says the component renders a 「待创建」列表;
`MODULES.md:1292` points the GC boundary at `§9.5 边界 3` (it is item 6); `CHAT-APP.md:249` says
「平板读不到的 HEAD」 (the reader is the desktop).

### Required before freeze

1. ΔP1-1: either make the HEAD read tri-state in the shipped port (with a production-shaped test) or
   restore the honest "known boundary" wording in `CHAT-APP.md` §9.5-3 and `MODULES.md`.
2. ΔP2-3: drop/re-create `tsc.out`, re-cite `overlay.out`.
3. ΔP2-1: one sentence in §9.5 naming the per-file HEAD read and the missing GC as the bound.
The other P2/P3 items may ship as registered debt; they do not change the P0 count.
