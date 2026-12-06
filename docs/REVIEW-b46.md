# b46 review — create-path copy: "created here; content arrives with the background sync"

> **ONE PREMISE SUPERSEDED (2026-12-06, b48C):** this review's scope note calls the `在电脑上继续` exit "dots-only".
> That premise was corrected by the user: **both cloud and dots conversations** converse with the remote DSH; dots
> adds only a **per-target-instance remote-control tool grant** (a real grant-table permission, not a UI assignment),
> modelled in `model/remoteCapability.remoteGateStateOf()`. Findings below are the historical record, not rewritten.

Reviewer: `planner-b46/review-b46`, route `dsh-opencode-go` / `deepseek-v4.1-flash` / `high`.
**Read-only**: the only file I created is this one. I did not modify, stage, commit or push anything, did not
write under `~/.dsh`, did not restart DSH, did not spawn subagents, and did not start or cancel a build.
HEAD is `182e200`; the worktree is shared with two sibling lanes (b45, b47) and was under an active
`overlay apply` for part of my window (see §0).

## Verdict

**`freeze-with-fixes`** — **P0 0 / P1 4 / P2 1 / P3 5**

The five approved strings are byte-exact, the code change is copy-only, the guard is a real guard (the
red proof is genuine and the ban list is audit-scoped, not a whole-app regex), and the sentence no longer
narrates the desktop as a gate. The fixes are about the **freeze package**, not the copy: b46's own two
required doc sections (`MODULES.md` §7.28, `VERIFICATION.md` §15.31) do not exist, `MODULES.md` still
asserts the old sentence in the present tense, there is **no b46 build log**, and `CHAT-APP.md` carries a
sibling's uncommitted claim plus one over-claiming word (`已创建`) that I would scope before freeze.

## 0. What I actually judged (frozen inputs)

| Item | Value / measurement |
|---|---|
| `HEAD` | `182e200` (`git rev-parse --short HEAD`) |
| Overlay at review start | `node tools/overlay.mjs status` → **`applied=true`**, manifest `phase: applied`, `2026-12-05T11:10:12.997Z` (19:10:12 local) |
| Overlay footprint | 4 replaced (`common/devicePlatform.ets`, `common/platformFeatures.ets`, `components/Rc3GatePanel.ets`, `resources/base/profile/main_pages.json`) + 5 created (`handwriting/*`, `ocr/OcrBatchManager.ets`, `pages/Handwriting.ets`, `services/rc3GateHarness.ets`) — **none of these is in b46 scope** |
| Why the tree was still readable | The overlay is in `debug` mode, whose two sources hold exactly 9 paths: `entry/src/harmony/**` has 7 (`git ls-tree -r 182e200 -- …/entry/src/harmony`) and `entry/src/harmony-debug/**` adds the 2 remaining (`components/Rc3GatePanel.ets`, `services/rc3GateHarness.ets`). Every b46 file (`model/chatDeclaration.ts`, `pages/Chats.ets`, `pages/panes/{CloudChatPane,DotsPane}.ets`, `pages/ChatDetail.ets`, `model/declarationJournal.ts`, the 7 test files, the docs) is a **foreign** path per `overlay.mjs explain` and is therefore the real working-tree content. I re-read each one after `explain`; no b46 byte came from an overlay copy. |
| Concurrency hazard observed | `services/chatStore.ets` mtime **19:14:10**, i.e. the tree kept changing after the build started at 19:10:13 (see §9) |
| Red proof 1 | `.tmp/b46/red-guard.out` — 12,732 B, **UTF-16LE with BOM** (`ff fe`), mtime **18:36:23** |
| Red proof 2 | `.tmp/b46/red-guard-head-worktree.out` — 7,570 B, **GBK/CP936** (no BOM), mtime **18:49:05** |
| Guard file | `tools/test/chatCreateCopy.test.mjs`, 18,587 B, mtime **18:36:18** |
| Copy-edit window | `model/chatDeclaration.ts` 18:38:06 → `pages/Chats.ets` 18:38:46 → `CloudChatPane.ets` 18:39:05 → `DotsPane.ets` 18:39:16 → `model/declarationJournal.ts` 18:50:17 |
| Porcelain | 29 lines: 5 overlay-owned (`4 × M` + `.platform-overlay/`), 24 foreign (§8) |

Chronology is itself evidence: the guard was written at **18:36:18**, the red capture is **5 s later
(18:36:23)**, and the first copy edit landed **1 m 43 s after that** (18:38:06). The red run therefore
could not have been produced by a tree that already had the new copy.

## 1. Findings

| id | sev | file:line | what | evidence | fix / registration |
|---|---|---|---|---|---|
| F-P1-1 | P1 | `.build-logs/` | **No build log attributable to b46.** In the b46 window there are two `build-20261205-19*.log` files and neither can be tied to this batch. | `build-20261205-191013.log`: 104,647 B, mtime **19:25:03**, `Finished :entry:default@CompileArkTS... after 7 min 31 s 277 ms` ×1, `UP-TO-DATE … CompileArkTS` **0**, case-sensitive `\bERROR\b` **0** (the one case-insensitive hit is the WARN line "This should be an error while initializing hvigor daemon"), `BUILD SUCCESSFUL in 12 min 20 s 780 ms`. But it **started 19:10:13, 5 s after b47's `ChatDetail.ets` edit (19:10:08)** and 20 min after b46's last edit (`declarationJournal.ts` 18:50:17), and `chatStore.ets` was written at **19:14:10 — mid-build** — so it is a sibling's run and cannot certify the current tree. `build-20261205-193405.log`: 0 B, mtime 19:34:05, a **new build that re-applied the overlay**, i.e. another lane is still iterating. | Re-run `tools\build-harmony.ps1` on a settled tree and name the log in `VERIFICATION.md` §15.31; do not point at `191013`. The only thing `191013` proves is *indirect*: every b46 file's mtime precedes the build start, so its green `CompileArkTS` does show b46's copy edits are ArkTS-legal. |
| F-P1-2 | P1 | `docs/MODULES.md:1551-1553` | No `§7.28`; the b40 `mod-app-chat-declaration` block still says, in the present tense, that the success toast and list row are **`已写进共享仓库；电脑下次同步会建好这个会话`（`DECLARED_DETAIL`，b39 措辞逐字保留）**. | Searching `docs/*.md` for `7.28` / `15.31` → **0 hits**; both files are unmodified in the worktree. `:1322` likewise still records the cloud empty state as `…由电脑在同步后执行创建…`. | Add §7.28 for b46 **and** correct the §7.26 verbatim block (and the `:1322` line); otherwise the module ledger contradicts the shipped UI. |
| F-P1-3 | P1 | `docs/VERIFICATION.md` | No `§15.31`; the last section is §15.29. The only device evidence quotes the **old** sentence. | `:3147` (b) and `:3149` (d) record `已写进共享仓库；电脑下次同步会建好这个会话` on the device at 17:52. Nothing anywhere records the new copy on a device. | Add §15.31 (copy-only batch → at minimum a re-install + one dumpLayout/`uitest` frame showing `已创建；内容会随后台同步到达`), or declare it explicitly `unverified`. |
| F-P1-4 | P1 | `docs/CHAT-APP.md:127` (+`:123`, `:128-130`) | The file b46 edits now contains a **b47 claim that depends on b47's uncommitted code**, and it is wrong twice: it names **`chatStore.declarationKindOf()`**, which does not exist (the method is `declarationPresetOf`, `services/chatStore.ets:268`), and `:128-130` still asserts "统一左对齐…不用「user 右 / assistant 左」的双侧气泡" while b47's `ChatDetail.MessageRow` now paints user messages as right-side bubbles. | `git grep -n 'declarationKindOf'` → `ChatDetail.ets:263` (comment) + `CHAT-APP.md:127` only; `chatStore.ets:268` is the real name. `git diff 182e200 -- …/ChatDetail.ets` shows `role === 'user'` bubble + `justifyContent(FlexAlign.End)`. | b46 either drops the b47 bullet from its own delta (and lets b47 land §5), or waits; b47 fixes the API name and the layout paragraph. Do not freeze this paragraph as-is. |
| F-P2-1 | P2 | `model/chatDeclaration.ts:62` and `docs/CHAT-APP.md:239` | **`已创建` over-claims by scope**, and the doc makes the over-claim explicit: §9.3 says "**(a)** 这台平板已经把**会话**建了出来" while the next paragraph (`:248`) says "会话对象仍只能由 DSH 宿主铸造". "The tablet created the session" cannot be true if only the host can mint it (§1 verdict (b)). | `chatDeclaration.ts:59-60` itself concedes "电脑是否真的建成会话，平板证明不了". The string never says *what* was created or *where*; the most natural reading of "已创建" is "the conversation exists". | Concrete alternative: **`已在本机创建；内容会随后台同步到达`** (14 → 17 chars, same shape, no approval vocabulary, still true if the host never runs). If the byte-exact string must stand (it is Designer-approved), then fix `CHAT-APP.md:239` to "已创建这条会话的**本机记录**（声明文件 + 仓库外的 journal）" and register the ambiguity. See §5 for the full argument. |
| F-P3-1 | P3 | `tools/test/chatCreateCopy.test.mjs:319-335` | Guard scoping gap: CCP-07 (raw text, comments included) covers only **5 files × 2 shapes**; `ChatCreateSheet.ets`, `chatDeclarationStore.ets` and `chatList.ts` are only scanned with comments stripped (CCP-02), so the old sentence copied into one of *their* comments is invisible. CCP-04 pins the toast string but not that it sits on the success path. | Read of the file: `ownerFiles = [MODEL_DECLARATION, PAGE_CHATS, PANE_CLOUD, PANE_DOTS, PAGE_DETAIL]`, `rawShapes = ['已写进共享仓库', '电脑下次同步会建好']`. | Acceptable as-is (the audit only found the old sentence in those five); register, or widen `rawShapes`/`ownerFiles` cheaply. |
| F-P3-2 | P3 | `services/chatDeclarationStore.ets:72,75` | User-visible failure copy still uses the internal word b46 says it removed: `声明没有写成功，没有创建任何东西` / `上一条会话声明还在写入，请稍候再试`, while `DotsPane.ets:63` and `cloudCopyParity.test.mjs:26-27` claim 「声明」是内部实现词，不进用户可见文案. | `Select-String '声明'` in the store; the guard does not ban bare `声明`, so this passes green. | Reword to `没有写成功，没有创建任何东西` / `上一条会话还在写入，请稍候再试`, or narrow the comment claim to "the empty-state sentences". |
| F-P3-3 | P3 | `pages/Chats.ets:232` | A comment added by b46 re-imports the request metaphor the batch is removing: "声明文件只是**一次请求**，会话由宿主在后续同步里按 `kind` 物化". | `Chats.ets:232` vs `chatDeclaration.ts:37` ("没有「等同意」这回事"). Comment-only, so CCP-02 (which bans `已请求`, not `请求`) is silent. | Say 「一次声明」 instead of 「一次请求」. |
| F-P3-4 | P3 | `pages/ChatDetail.ets:320` | b47 merge artifact: `private async loadRemoteTarget(): Promise<void> {    try {` — method body starts on the declaration line. Syntactically valid, cosmetically broken; not b46's. | `ChatDetail.ets:320`; the diff shows the method moved and re-merged. | b47 reformats. |
| F-P3-5 | P3 | `docs/CHAT-APP.md:236`, `model/declarationJournal.ts:9` | "全仓唯一一份" is imprecise: the literal `已创建；内容会随后台同步到达` occurs **twice** in `entry/src` — the constant (`chatDeclaration.ts:62`) and a comment quoting it (`declarationJournal.ts:9`). | Script walk of `entry/src/**/*.{ets,ts,json}`: 2 hits, both named. | Say "唯一的渲染来源" (only one *rendered* site), which is what is true and what CCP-03/04/05 enforce. |

Not a finding (recorded because it looks like one): `VERIFICATION.md:3147/:3149` quoting the old sentence is
**dated device evidence** and must not be rewritten; `MODULES.md:1508/:1575` are b39/b40 history entries.

## 2. Audit verification — what HEAD actually said

`git grep -n -F -e '<string>' 182e200` (read at the commit, not the worktree):

| Shape at HEAD | Location | Desktop-narrating? |
|---|---|---|
| `已写进共享仓库；电脑下次同步会建好这个会话` | `model/chatDeclaration.ts:62` (`DECLARED_DETAIL`) | **Yes** — the desktop is the one that "会建好" (will build it) |
| `先在设置里配置仓库；云端会话可以在本页新建，由电脑在同步后执行创建；…` | `pages/Chats.ets:88`, `pages/panes/CloudChatPane.ets:64` | **Yes** — "由电脑…执行创建" makes the PC the builder of the thing the user just created |
| `…选「dots 对话」声明，电脑上以 Dots 模式新建的会话也会同步过来…` | `pages/panes/DotsPane.ets:66` | **Partly** — the visible string's problem is the internal verb 「声明」 (a procedure to go through); the desktop-as-builder claim lives in the *comment* (`DotsPane.ets:24`, `Chats.ets:11`) |
| `dots 会话也可以在本页新建（在新建弹层里选「dots 对话」），电脑上以 Dots 模式新建的会话也会同步过来…` | `pages/Chats.ets:92` | **No** — b46 changed it only for symmetry (`内容会随后台同步到达`) |

So the audit's claim is **confirmed**, with one precision: only three of the four user-visible strings
narrated the desktop; the dots-pane string was a "procedure/内部词" problem. b46 rewrote all four
consistently, which is the right call but should be described that way, not as four approval strings.

**No user-visible create-path string still implies waiting for / needing the desktop.** I scanned every
`电脑` occurrence in the eight scoped files (`Select-String -Pattern '电脑'`): all are comments except
(a) the four approved empty-state sentences, which mention the PC only as an **additional source**
(「电脑上以 Chat 模式新建的会话也会同步过来」/「…以 Dots 模式…」), and (b) `ChatDetail.ets:607/609/618`
(`在电脑上继续`, `先在设置里填写电脑上的 DSH 地址`, and the read-only note "由电脑上的 DSH 写入"), which are
the dots-only *continue* exit and the honest writer statement — not the create path.

**Strings that must NOT be banned** (they are true and one of them is required by CCP-05):
`电脑上以 Chat 模式新建的会话也会同步过来` · `电脑上以 Dots 模式新建的会话也会同步过来` ·
`在电脑上继续` (`ChatDetail.ets:607`) · `先在设置里填写电脑上的 DSH 地址` (`:609`) ·
`本页只读：…由电脑上的 DSH 写入…` (`:618`, `READ_ONLY_SLOT_NOTE`).

The ban list is audit-scoped, and I can show it: a whole-app regex for `待处理` would have been wrong —
`pages/Index.ets:1058` and `pages/panes/SchedulePane.ets:1182` both ship the toast
`所选记录已不在待处理列表中，请重新打开面板`, and the guard leaves them alone because it scans 8 named files.

## 3. Truthfulness and wording of the five strings

Byte-exactness (measured, not eyeballed; `const NAME: string = '…'` parsed from source):

| Constant | File:line | Chars | Result |
|---|---|---|---|
| `DECLARED_DETAIL` = `已创建；内容会随后台同步到达` | `model/chatDeclaration.ts:62` | 14 / 14 | **EXACT** |
| `EMPTY_CLOUD_DETAIL` | `pages/Chats.ets:94` | 72 / 72 | **EXACT** |
| `EMPTY_CLOUD_DETAIL` | `pages/panes/CloudChatPane.ets:69` | 72 / 72 | **EXACT**, and byte-identical to `Chats.ets` (`true`) |
| `EMPTY_DOTS_DETAIL` | `pages/panes/DotsPane.ets:66` | 88 / 88 | **EXACT** |
| `EMPTY_DOTS_DETAIL` | `pages/Chats.ets:103` | 83 / 83 | **EXACT** |
| `DECLARED_TITLE` (KEPT) | `pages/ChatDetail.ets:87` | 13 / 13 | **EXACT**, still rendered by `DeclaredPending` (`:527-537`: `title: DECLARED_TITLE`, `detail: DECLARED_DETAIL`) |

Toast sites: `promptAction.showToast({ message: DECLARED_DETAIL })` occurs **exactly once** in each of
`Chats.ets:253` and `CloudChatPane.ets:135`.

Wording quality:
* No approval / consent / queue vocabulary in any of the five. The old shapes and the approval words are gone
  from every **user-visible** string in `entry/src` (`git grep` over `entry/src`: `电脑下次同步` 0,
  `待电脑` 0, `已请求` 0, `审批` 0). The surviving hits are comments (`等电脑` at `chatStore.ets:361`;
  `同意` at `chatDeclaration.ts:37` and in unrelated pairing/announce notes) or an unrelated feature's toast
  (`待处理` at `Index.ets:1058` / `SchedulePane.ets:1182`).
* Nothing promises content that is not there: the sentence says the content **arrives** with the sync, and
  the honest "not here yet" state is preserved on the detail page (`这个会话的内容还没同步过来`).
* The PC is kept only as an extra source in the same sentence pair, which is true and is pinned by CCP-05.

### The `已创建` question (adversarial)

`已创建；内容会随后台同步到达` is **strictly more defensible than the string it replaced**: at tap time the
old sentence claimed `已写进共享仓库` (pushed to the shared repo) when only a worktree file existed — the
exact lie `docs/REVIEW-b40.md:292` recorded (R9). The new sentence makes no push claim at all.

But it is not fully scoped. What actually happened at tap time is: *a declaration file exists in the
tablet's working copy, and a device-local journal entry exists.* What did **not** happen is: the host
session object. `docs/CHAT-DECLARATION.md` §1 verdict (b) and §2 say the tablet cannot mint it, and
`chatDeclaration.ts:60` says the tablet cannot even prove the desktop built it. `已创建` is a bare
perfective with no object and no location, so the default reading is "the conversation has been created" —
and a user whose desktop is off will sit on a row that says "created" indefinitely.

This is a **P2**, not a P0, because (i) the second clause explicitly locates the content in the future,
(ii) the row's detail state is honest, and (iii) the row itself *was* created (it is visible in the list).
My concrete alternative, if the string is still open: **`已在本机创建；内容会随后台同步到达`**. It keeps the
approved shape and tone, adds three characters, cannot be read as "the host has it", and stays true in the
permanent-failure case that `FAILURE-MODES.md` §11 rule 4 keeps. If the Designer's byte-exact approval must
stand, fix only the doc sentence in `CHAT-APP.md:239` and register the residual ambiguity here.

## 4. The guard (`tools/test/chatCreateCopy.test.mjs`) and the red proof

The guard is **real**, not a rubber stamp:

| Case | What it pins | Holds up? |
|---|---|---|
| CCP-01 | exactly 8 readable, non-empty files (no vacuous pass) | yes — `SCOPED_FILES.length === 8` + per-file `length > 100` |
| CCP-02 | old shapes + approval vocabulary absent from the **code** (comments stripped) of all 8 | yes — 8 audit shapes + 15 approval shapes |
| CCP-03 | `DECLARED_DETAIL` byte-equal to the approved sentence, contains no `电脑`, no approval word | yes |
| CCP-04 | exactly one `promptAction.showToast({ message: DECLARED_DETAIL })` in **each** of `Chats.ets` / `CloudChatPane.ets` | yes (count == 1 both) |
| CCP-05 | the four empty-state constants byte-equal to the approved sentences, cloud pair byte-identical, PC kept as extra source (`以 Chat 模式新建` / `以 Dots 模式新建`) | yes |
| CCP-06 | the §15.29 d anchor: `DECLARED_TITLE` verbatim `这个会话的内容还没同步过来`, the `DeclaredPending` body reads `detail: DECLARED_DETAIL`, `DeclaredPending` still renders both, and `build()` still calls it | yes |
| CCP-07 | the two old sentences absent from the **raw** text of the five copy owners (comments may not re-tell the old sentence) | yes |

Red proof — **genuine in both captures**, and identical in substance:

| Run | File | Size | Tests | Pass | Fail | Failing cases | Messages name old strings? |
|---|---|---|---|---|---|---|---|
| Worktree before the copy edits | `.tmp/b46/red-guard.out` (UTF-16LE BOM, 18:36:23) | 12,732 B | 7 | 3 | **4** | CCP-02, CCP-03, CCP-05, CCP-07 | yes: `已写进共享仓库；电脑下次同步会建好这个会话`, `由电脑在同步后执行创建`, `「dots 对话」声明` |
| Pristine `git worktree` of `182e200` (`.tmp/b46/head-wt/…`) | `.tmp/b46/red-guard-head-worktree.out` (CP936, 18:49:05) | 7,570 B | 7 | 3 | **4** | the same four | yes, same seven `[旧句]` hits |

The seven CCP-02 hits in the red run are exactly the audited strings in the audited files
(`chatDeclaration.ts` ×4 incl. sub-shapes, `Chats.ets:88`, `CloudChatPane.ets:64`, `DotsPane.ets:66`), so
the guard is detecting the real old bytes rather than failing for an unrelated reason. Because the second
run used a **pristine HEAD tree**, the "would it fail again if the old string returned?" question is
answered with real old bytes, not a synthetic mutation.

One honest limitation: the four failing cases are *red by construction* against HEAD, so the run does not
prove the green state is meaningful on its own — that comes from the byte-exact measurements in §3 (which
are the same predicates the guard evaluates).

## 5. Assertion counts (from `git diff 182e200 -- <file>` and measured operator mix)

| File | tests HEAD → now | `assert.` HEAD → now | Operator-mix change | Verdict |
|---|---|---|---|---|
| `chatCreateCopy.test.mjs` | 0 → **7** (new) | 0 → **29** | — (new file) | **strengthened (new guard)** |
| `cloudCopyParity.test.mjs` | 5 → **6** | 17 → **19** | match 3→3, equal 8→9, deepEqual 1→2, ok 5→5, includes 4→5 | **strengthened** (+PC-06) |
| `emptyStateDoctrine.test.mjs` | 9 → 9 | 65 → 65 | identical mix; 1 assert retargeted `声明`→`创建` (same operator, same shape), `approvedDotsPrefix` **longer** | **equivalent** |
| `homeEntries.test.mjs` | 16 → 16 | 80 → 80 | identical mix; 1 full-string `assert.match` retargeted to the new sentence | **equivalent** |
| `chatDeclaration.test.mjs` | 20 → 20 | 114 → 114 | identical | **equivalent** (1 retarget) |
| `chatList.test.mjs` | 72 → 72 | 201 → 201 | identical | **equivalent** (2 retargets) |
| `chatDeclarationUi.test.mjs` | 11 → **12** | 84 → **102** | **match 33→31 (−2)**, equal 39→52, deepEqual 1→4, ok 11→15 | **mixed — and the relaxation is b45's, not b46's** |

* **No test removed anywhere** (`git diff -U0 | Select-String '^-\s*test\('` → 0 for all six files).
* **No assertion silently deleted.** Across the six files the diff removes **7** assertion lines and adds
  **27**. Five removals are pure retargets (same operator, same shape, new string): `chatDeclaration` 1,
  `chatList` 2, `homeEntries` 1, `emptyStateDoctrine` 1. The remaining two are the exact-variant pins in
  `chatDeclarationUi.test.mjs` (`variant: … 'secondary' : 'ghost'` ×2), replaced by 20 new assertions, and
  `docs/REVIEW-b45.md` states b45 authored that replacement (CDU-02/CDU-02b). b46's own contribution to that
  file is two constant retargets (`DECLARED_SENTENCE`, and the CDU-06 label `b39`→`b46`) — equivalent.
* No exact-equality was relaxed to `includes` in any b46-authored hunk: every retarget keeps
  `assert.equal` / full-string `assert.match` / `startsWith`.

## 6. No behaviour change

`git diff 182e200` on b46's source scope, read hunk by hunk:

| File | Lines | Content of the change | Behaviour? |
|---|---|---|---|
| `model/chatDeclaration.ts` | 14 | 1 constant value + 2 doc comments | **none** — `buildDeclarationText`, `parseDeclaration`, `DECLARATION_ID_PATTERN`, `newChatSessionId`, `declarationPathOf`, `isChatDeclarationUploadPath`, keys/order/byte shape all untouched |
| `pages/Chats.ets` | 30 | 2 constants + comments | **none** — no `showToast` change beyond the message source, no button, no call |
| `pages/panes/CloudChatPane.ets` | 19 | 1 constant + comments | **none** |
| `pages/panes/DotsPane.ets` | 8 | 1 constant + comments | **none** |
| `model/declarationJournal.ts` | 2 | one comment line | **none** |
| `pages/ChatDetail.ets` | 240 total | **b46's 3 hunks are comments only** (`:34-37`, `:84-86`, `:523-525`); the rest is b47 | b46: **none** |

Also confirmed: no new sync / export / declare button in any b46 file; `services/chatDeclarationStore.ets`
(the only writer) is **not modified** (absent from `git status`); `model/syncUploadScope.ts` untouched; no
new id namespace, no new parse rule, no new file written. The declaration bytes the tablet writes are
byte-identical to HEAD's.

## 7. Docs consistency

| Doc | Status |
|---|---|
| `docs/CHAT-DECLARATION.md` | **correct.** §1 verdict (b) is untouched (`git diff` has no hunk before §5); §2 still says verbatim "Nothing is approved. No human clicks anything on the PC. There is no \"pending\" state…" (`:53-55`). §5 note (`:174-178`), §6.4 (`:219-222`), §7.1 (`:229-232`) all now carry the new sentence and the "protocol unchanged" qualifier. The §7.1 consequence ("leaves a tablet row with no transcript… the tablet has no way to distinguish") is **kept**. |
| `docs/FAILURE-MODES.md` | **correct.** §11 rule 4 (`:335-336`) keeps the full consequence — "永久失败时它也是一行**没有正文**的会话。这是本机制的**故意代价**，不是遗漏" — and only adds what the sentence no longer claims. |
| `docs/CHAT-APP.md` §9.3 | **correct and useful** (`:236-248`), except F-P2-1's "(a) 把会话建了出来" and F-P3-5's "全仓唯一一份" wording. |
| `docs/CHAT-APP.md` §5 | **contaminated + stale** — see F-P1-4. |
| `docs/MODULES.md` | **not updated** — §7.28 absent, `:1552` still present-tense old sentence (F-P1-2). |
| `docs/VERIFICATION.md` | **not updated** — §15.31 absent, no device evidence for the new copy (F-P1-3). |

No remaining doc asserts the old sentence as current *except* `MODULES.md:1552` (present tense) and
`MODULES.md:1322` (b40 change-log line, same string). `VERIFICATION.md:3147/:3149` and `MODULES.md:1508/:1575`
are dated history and should stay as they are.

Side note on the audit narrative: the brief's "row appeared 17:52:44, desktop first pulled 17:57:23" is
**not verbatim in §15.29**. What the doc does establish is enough for the claim but should be cited
correctly: the tablet authored and pushed its own declaration commit (`036d7d4`, 17:48:41), the desktop
fetched it at 17:52:23 (refs mtime) and adopted `tab-5db5…` at 17:52:23.605, and the second (chat) session
`tab-2ebaed…` was adopted at **17:57:23.339**. The sentence at `:3147` — "桌面此时还没拉到任何东西（第一次 ff
在 17:52:23）" — is ambiguous about *which* declaration. §15.31 should state per-row times rather than reuse
that parenthetical.

## 8. Contamination from the sibling batches (not b46's, must not be attributed to it)

| Path | Lane | Evidence |
|---|---|---|
| `entry/src/main/ets/components/ChatCreateSheet.ets` (+12/−7) | **b45** | `docs/REVIEW-b45.md:8-11` names it; the diff is the `secondary`/`ghost` swap |
| `tools/test/chatDeclarationUi.test.mjs` (CDU-02/CDU-02b, +117) | **b45** (b46's 3 lines are the constant + label retarget) | `docs/REVIEW-b45.md:22` records the 3/3-line drift as b46's |
| `entry/src/main/ets/pages/ChatDetail.ets` (240 lines: bubbles, kind, scroller) | **b47** | diff content; b46's hunks are comments only |
| `entry/src/main/ets/model/chatList.ts` (+19, `declaredPresetOf`) | **b47** | needed by `ChatDetail.applyDeclaredKind` |
| `entry/src/main/ets/services/chatStore.ets` (+34, `declarationPresetOf`, `preset`) | **b47** | same |
| `entry/src/main/ets/model/chatConversation.ts` (new) | **b47** | imported by `ChatDetail` |
| `tools/test/chatDemoAlign.test.mjs` (new) | **b47** | name |
| `docs/CHAT-DEMO-INTEGRATION.md`, `docs/CHAT-SEND-PATH.md` | **b47** | name |
| `docs/REVIEW-b45.md` | **b45** | name |
| `common/devicePlatform.ets`, `common/platformFeatures.ets`, `components/Rc3GatePanel.ets`, `resources/base/profile/main_pages.json`, `.platform-overlay/` | **overlay artefacts**, nobody's edit | `overlay.mjs explain` → `overlay`, 5 lines |

**b46 claim that depends on a sibling's uncommitted change:** exactly one — `docs/CHAT-APP.md:127`
describes b47's kind-dependent detail footer, which only exists because of b47's uncommitted
`ChatDetail.ets`/`chatStore.ets`/`chatConversation.ts`. Everything else b46 claims is verifiable against
`entry/src` bytes that b46 owns. Note also that the guards b46 retargeted read `ChatDetail.ets` (CCP-06) and
`chatList.ts` (CCP-02/07) — both are sibling-edited files, so a b46 freeze green run is only meaningful on
a tree where the sibling edits are present or absent *consistently*.

## 9. Rule 9 status

**`Rule 9: no build log attributable to b46 at review time`** — and the tree was moving, so even the green
log below cannot be used as b46's gate.

Timeline I measured, at four separate checks:

| Time | Observation |
|---|---|
| 19:10:13 | `build-20261205-191013.log` created — 5 s after b47's `ChatDetail.ets` edit (19:10:08) |
| 19:10:12 | overlay re-applied (manifest `phase: applied`) |
| 19:20 / 19:24 | the log still read 0 B, build processes alive (`node` PIDs started 19:10:13/19:10:45/19:12:32) |
| **19:14:10** | **`services/chatStore.ets` written — inside the build window** |
| 19:25:03 | `191013` finalises in the log: 104,647 B, `CompileArkTS` **once, 7 m 31 s**, `UP-TO-DATE … CompileArkTS` **0**, `\bERROR\b` **0** (case-sensitive), `BUILD SUCCESSFUL in 12 m 20 s` — but the wrapper was still running (overlay still applied at my 19:24 poll) |
| 19:33:57 | overlay finally observed `applied=false` (≈8 min after the log's last write — post-build artefact checks); I ran the seven guards in this gap (§10) |
| 19:34:05 | a **new** build starts (`build-20261205-193405.log`, 0 B) and re-applies the overlay |

So: (a) the one green log is **not b46's** (it belongs to the lane that edited `ChatDetail.ets` at 19:10:08,
and `docs/REVIEW-b45.md:170` shows the same "log starts right after the batch's last source edit" pattern
for the 18:47:41 build); (b) it also fails as *evidence about the current bytes* because `chatStore.ets`
changed 4 minutes after it started, and the plain Rule 9 mtime test (`log mtime 19:25:03` > newest source
`19:14:10`) would hide exactly that; (c) the useful residue is indirect and I record it as such: all b46
byte changes predate 19:10:13, so the green `CompileArkTS` shows b46's edits compile — it does **not**
discharge Rule 9 for this batch.

## 10. Guards I ran

`node tools/overlay.mjs status` reported `applied=true` from 19:10:12 until the sibling build finished, and
again from 19:34:05 onwards. `tools/test/guard.mjs` deliberately hard-fails source-scan tests under an
applied overlay, so per instruction I did not run the suite against an overlaid tree. I waited for the only
gap in that window, re-confirmed `applied=false`, and ran the seven files in it:

```
cd apps/arkui-schedule
node --test tools/test/chatCreateCopy.test.mjs tools/test/cloudCopyParity.test.mjs \
  tools/test/emptyStateDoctrine.test.mjs tools/test/homeEntries.test.mjs \
  tools/test/chatDeclarationUi.test.mjs tools/test/chatDeclaration.test.mjs tools/test/chatList.test.mjs
```

| Metric | Value |
|---|---|
| Timestamp of the run | **19:33:57** (overlay `applied=false` immediately before and immediately after) |
| `# tests` | **144** |
| `# pass` | **144** |
| `# fail` | **0** |
| `# cancelled` / `# skipped` / `# todo` | 0 / 0 / 0 |
| `# suites` / `duration_ms` | 21 / 317.45 |
| exit code | **0** |
| Bytes under test | the reviewed ones — every b46 file still carries its post-edit mtime (`chatDeclaration.ts` 18:38:06, `Chats.ets` 18:38:46, `CloudChatPane.ets` 18:39:05, `DotsPane.ets` 18:39:16, `chatCreateCopy.test.mjs` 18:36:18), so nothing changed between §3's byte measurements and this run |

144 node-level tests is 2 more than the **142** top-level `test(...)` declarations I count in the seven files
(7 / 6 / 9 / 16 / 12 / 20 / 72) — the extra two are nested subtests; I did not enumerate them individually.

This green run is **not** b46's Rule 9 gate (see §9) and it is not the full app suite: 144 tests out of the
project's whole suite (`MODULES.md:1570` records 3,674 tests at b40).

## 11. What I did not check

* **Rule 9 build** — no log attributable to b46 (§9). The green `191013` run gives only indirect evidence
  that b46's copy compiles; `UP-TO-DATE`, HAP bytes and the embedded-string check are **unverified** for
  b46, and another build (`193405`) was still in flight when I finished. I also did not verify that the b47
  merge in `ChatDetail.ets` compiles — though `191013` did compile that tree state and reported no `ERROR`.
* **Device truth** — I did not install, launch or `uitest` anything. No frame shows the new sentence on a
  device; §15.29 d still shows the old one. `unverified`.
* **Full app suite / `tsc` / `validate-app`** — I ran only the seven files named in my brief (§10), not the
  3,600+ assertion suite, not `validate-app.mjs` 8/8, not `tsc -p tools/tsconfig.json`, not the plugin suite.
* **The plugin side** (`packages/dsh-dots/**`) — untouched by b46; not read.
* **Dark mode / visual rendering** of anything — irrelevant to a copy batch, not checked.
* **The two sibling batches' correctness** — I read b45's review and b47's diff only far enough to attribute
  files (F-P1-4, F-P3-4); I did not review their work.
* **`.tmp/b46/head-wt` provenance** — that worktree no longer exists (`git worktree list` shows only `main`
  and `.tmp/b45/iso`), so I could not re-hash it. I judged the capture by its path strings
  (`.tmp/b46/head-wt/apps/…`) and by the fact that its failures match the pristine-HEAD failure set.
* **Encoding hygiene** — both evidence files are legacy-encoded (UTF-16LE BOM / CP936), which is why
  `read` refused one of them; a future capture should be UTF-8 so it can be diffed by tooling.
