# REVIEW-b48 — independent, read-only review of batch b48 (b48A / b48B / b48C)

**Reviewer:** `designer/review-b48` (subagent of the single Designer; the root of the tree is `lead`).
**Route:** `review-b48 → dsh-opencode-go/deepseek-v4.1-flash/high`.
**Tree:** `C:\Users\GWL\Desktop\itwillclaude\dsh-sync-suite`, branch `main`, HEAD `9861e1cc7752f436ae2971175004322feeaadd4b`
(= `origin/main`), **uncommitted working tree**: 21 modified + 6 untracked paths (`git status --porcelain`, 27 lines).
**Read-only declaration.** I wrote none of the code under review. In this session I created **only** `docs/REVIEW-b48.md`
and files under `.tmp/review-b48/**`. I did **not** modify any source, test, doc, `dist/` or `.git/**` file, did not
commit/push/tag, did not run `scripts/build.mjs` or `build-harmony.ps1`, did not run `hdc`, did not install anything and
did not restart DSH. I did not spawn further agents (delegation depth is exhausted anyway).

---

## 1 Scope and method

Reviewed: b48A `mod-app-chat-created-copy` (already committed as `9861e1c`), b48B
`mod-plugin-chat-tool-isolation` (`src/chatPreset/guard.ts` + `index.ts`, `package.json` subpath export,
`cordis.patch.yml` row, rebuilt `dist/chatPreset/{guard,index}.js`, new `test/chat-preset-wiring.test.mjs`), and b48C
`mod-app-remote-converse-parity` (`model/remoteCapability.ts` new, `model/chatConversation.ts` (`remoteEntryVisible`
deleted), `pages/ChatDetail.ets`, `services/chatStore.ets` comments, `tools/test/remoteCapability.test.mjs` new,
`tools/test/chatDemoAlign.test.mjs` retarget) plus the b48 docs sweep (`docs/{MODULES,VERIFICATION,FLAKES,ROADMAP,
CHAT-APP,CHAT-DEMO-INTEGRATION,CHAT-SYNC,CHAT-SEND-PATH,COMMIT-PLAN-2026-12-05}.md`, `docs/REVIEW-b4*.md` banners,
`docs/COMMIT-PLAN-2026-12-06.md` new).

Method: read the mandatory context first (`项目理解.md` §4.0i lines 1157–1197 and §6 lines 948–961; `docs/MODULES.md`
§0 rules 9–10; `docs/ROADMAP.md` lines 416–470 evidence three-part format); then read every changed source and test file
in full or as `git diff -U0`; then re-derived every number myself from the tree instead of trusting a report. All gate
runs are captured under `.tmp/review-b48/` with an appended `EXIT=<code>` line (MODULES §0 rule 10: no capture, no
evidence). The installed host's sources were read by extracting them from `resources/app.asar` with a local asar header
reader (`.tmp/review-b48/asar.mjs`) into `.tmp/review-b48/host/**` — no DSH file was written; the asar itself was opened
read-only.

Where I could not verify something, it is labelled `unverified` in the same sentence (§6).

---

## 2 Gates I re-ran myself (all captured, non-zero bytes, `EXIT=` appended)

Run sequentially — the app and plugin suites were never run concurrently.

**G1 App suite**

```
C:\Users\GWL\Desktop\itwillclaude\dsh-sync-suite $ node --test "apps/arkui-schedule/tools/test/*.test.mjs"
```
Key lines (verbatim from `.tmp/review-b48/gates-app.out`, 525,080 B):
```
ℹ tests 3703
ℹ suites 518
ℹ pass 3703
ℹ fail 0
ℹ skipped 0
EXIT=0
```

**G2 Plugin suite** (cwd `packages/dsh-dots`)

```
C:\Users\GWL\Desktop\itwillclaude\dsh-sync-suite\packages\dsh-dots $ node --test "test/*.test.mjs"
```
Key lines (`.tmp/review-b48/gates-plugin.out`, 167,642 B):
```
ℹ tests 1252
ℹ pass 1250
ℹ fail 0
ℹ skipped 2
EXIT=0
```

**G3 `validate-app`** — `.tmp/review-b48/gates-validate.out`, 384 B:
```
✅ 全部通过：8/8 条规则（JSON5/JSON 70 个、相对 import 681 条、main 静态 import 939 条、页面 12 个、rawfile/git 2 个文件）
EXIT=0
```

**G4 App `tsc`** — `.tmp/review-b48/gates-tsc-app.out`, 34 B: `TSC_APP_EXIT=0`.

**Comparison with the Designer's numbers:** app 3,703 / 3,703 / 0 / 0 (518 suites) — **identical**; plugin 1,252 / 1,250 /
0 / 2 — **identical**; `validate-app` 8/8 (70 / 681 / 939 / 12 / 2) — **identical**; `tsc` exit 0 — **identical**. No
difference to attribute, so nothing here is either environmental or a regression. Two skips are the runtime-`t.skip`
sites the docs name (`remote-listener.test.mjs:800` proxy takeover, POSIX 0600 not applicable on Windows).

---

## 3 Findings by severity

No P0 and no P1. Nothing in this batch deletes or weakens a live guard (§4d), and no fail-closed path became fail-open.

### P2-1 — `ChatDetail.ets` fabricates `hasTargetInstance: true` from the address, and a test pins the fabrication

`apps/arkui-schedule/entry/src/main/ets/pages/ChatDetail.ets:617-625`:

```ts
private remoteGate(): RemoteGateState {
  const input: RemoteGateInput = {
    kind: this.sessionKind,
    hasRemoteTarget: this.remoteUrl.length > 0,
    hasTargetInstance: this.remoteUrl.length > 0,      // :621
    grantsForTarget: []
  };
```

The model documents the field as the opposite kind of fact — `apps/arkui-schedule/entry/src/main/ets/model/remoteCapability.ts:34`
says *「这个远程目标是否对应实例表里的一个真实实例（平板侧的实例注册表今天还解析不到）」*, i.e. it is a fact the tablet
cannot establish today, and the page's own comment at `ChatDetail.ets:610-616` says exactly that
(*「平板今天解析不到『这个地址属于哪个实例』」*) — two lines above the `true` it actually passes. `hasTargetInstance` is
therefore not a read fact but a restatement of `hasRemoteTarget`.

Why it matters: today it is inert — `converse` does not read `hasTargetInstance` (`remoteCapability.ts:72`) and nothing
consumes `dotsTool`. But it is the only input that b51 (`mod-dots-remote-control-tool`, the declared consumer) will add
to, and with this input `dotsTool.visible` becomes `true` for **any** dots session that has a URL, even when no instance
was ever resolved (`RCP-05`'s third counter-example, `remoteCapability.test.mjs:150-153`, exists precisely to forbid
that). The page cannot distinguish "the address belongs to registered instance A" from "the user typed a URL".

Aggravating: the defect is not incidental, it is **pinned**. `apps/arkui-schedule/tools/test/chatDemoAlign.test.mjs:258-262`:

```js
assert.match(gate, /hasTargetInstance: this\.remoteUrl\.length > 0,/, '目标实例是否存在只能由地址近似');
```

so the correct repair (pass `false` until an instance is resolved) would turn the suite red. A test message that has to
write "只能由地址近似" is the tell that the field's contract and its only consumer disagree.

### P2-2 — `cordis.patch.yml` justifies the row position with a false claim about `preset-dots-row.test.mjs` (d)

`packages/dsh-dots/cordis.patch.yml:62-63`:

```
# 位置说明：必须放在 compaction 组**之前**——`preset-dots-row.test.mjs` 的 (d) 逐字节
# 比对 chat 与 dots 的 compaction 组切片，在它后面加行会改变切片尾部的换行。
```

The slice rule does not behave that way. `packages/dsh-dots/test/preset-dots-row.test.mjs:64-72`:

```js
function compactionGroupOf(block) {
  const start = block.search(/^ {10}- id: compaction\s*$/m)
  ...
  const tail = block.slice(start)
  const end = /^ {16}name:\s*'@deepseek-ai\/dsh-command-compact'\s*$/m.exec(tail)
  assert.ok(end, 'compaction 组必须含 command-compact 成员')
  return tail.slice(0, end.index + end[0].length)
}
```

The slice ends at the last character of the `command-compact` `name:` line, and assertion `:122`
(`assert.equal(compactionGroupOf(dots), compactionGroupOf(chat))`) only compares those slices. A row **appended after**
the compaction group therefore does **not** change the slice; what would change it is a row inserted **inside** the group
(between `- id: compaction` and `name: '@deepseek-ai/dsh-command-compact'`). The conclusion (row before the group) is
harmless and is independently enforced by the new test (`test/chat-preset-wiring.test.mjs:357-358` pins the order
`persona / chat-tool-guard / compaction`), but the stated reason is false, and it is a reason a future maintainer will
re-use when deciding where to put the next row. Per the review brief, a wrong citation is a P2 even when the conclusion
holds.

### P3-1 — Per-test assertion counts in the docs mix two units; CDA-06's number matches neither

`docs/MODULES.md:1732-1734` and `docs/VERIFICATION.md:3381` say *「CDA-03 **3 → 10** 条…CDA-05 **1 → 4** 条…CDA-06 增到
**5** 条」*. Measured per test (`.tmp/review-b48/cdacount.out`, method: slice each `test(...)` block, count `assert.`):

| test | HEAD | worktree |
| --- | --- | --- |
| CDA-03 | 3 | 10 |
| CDA-05 | 16 | 19 |
| CDA-06 | 7 | 14 |

CDA-03 is a whole-test count; CDA-05's "1 → 4" is the count of *rewritten* assertions (16→19, and the parenthetical
does enumerate the 4 replacements); CDA-06's "增到 5" is neither (the test body went 7 → 14, and the rewritten set is
larger than 5). The numbers that matter — file totals 74 → 91, +17, 11 tests unchanged — are correct (§4d); only the
per-test breakdown is mislabelled.

### P3-2 — `dotsTool.reason` cannot distinguish "no target instance" from "grant absent"

`apps/arkui-schedule/entry/src/main/ets/model/remoteCapability.ts:82-90`: both `hasTargetInstance === false` and
"instance present but `CONTROL_TOOL` not in `grantsForTarget`" collapse to `reason: 'not-granted'`. The doc comment at
`:24` defines `not-granted` as *「dots 对这个目标实例没有 … 授权」*, which presupposes a target instance. Harmless today
(nothing renders it), but the declared b51 consumer cannot tell the user which fact is true — and the product correction
this batch encodes (absence reads as a fact, never as "go configure something") needs the *right* fact.

### P3-3 — A kind gate still decides whether the (kind-independent) entry appears at all

`apps/arkui-schedule/entry/src/main/ets/pages/ChatDetail.ets:713`:

```ts
if (this.kindResolved && !this.declaredPending && this.messages.length > 0) {
  if (this.remoteGate().converse.visible) {
```

`converse.visible` is kind-independent, but the block that renders it is still gated on `kindResolved`, so a session
with a normalised remote target whose kind failed to resolve (load error, or declaration pending) shows **no**
「在电脑上继续」. This is deliberate and documented (`MODULES.md:1724` "底部既有闸门…逐字不动"; it comes from b47's
P2-2/P3-10 fixes), so it is not a defect — but it is the one remaining place where a kind-derived flag governs the
appearance of an entry that no longer depends on kind, and a reader of the new model could reasonably assume otherwise.

### P3-4 — `COMMIT-PLAN-2026-12-06.md` says `FLAKES.md` has two new entries; it has three

`docs/COMMIT-PLAN-2026-12-06.md` §M4 lists *「`docs/FLAKES.md` (two new entries: `exportJson` determinism family; plugin
`E_ASKPASS_NODE_MISSING` / git-auth under load)」*. `git diff -- docs/FLAKES.md` adds **three** rows (the third is the
skip-count drift row). The content of all three is honest (each says 登记中, 未关闭 / 未声称已修); only the count in the
plan is wrong, and a commit message or handover quoting "two" would drop a registered flake.

---

## 4 The four required checks — explicit verdicts

### (a) `remoteGateStateOf` invariants — **PASS, with P2-1 and P3-2/P3-3**

* **Converse is visible iff a normalised target exists, and is independent of `kind`.** Verified in the model
  (`remoteCapability.ts:72-77`: `converseVisible = input.hasRemoteTarget === true`, no `kind` term) and in the consumer
  (`ChatDetail.ets:621` feeds `hasRemoteTarget` from `this.remoteUrl`, which is *only* ever assigned from
  `normalizeRemoteUrl(settings.remoteUrl)` at `ChatDetail.ets:336-337`, i.e. an already-normalised target; `:340` clears
  it on failure). Asserted by `RCP-01` (`remoteCapability.test.mjs:83-103`, including a byte-deep comparison of cloud vs
  dots `converse`) and by the retargeted `CDA-03` (`chatDemoAlign.test.mjs:104-112`).
* **No `kind` check re-enters the visibility decision.** The only two `kind` reads that survive near the decision are
  (i) `remoteGate()` passing `kind: this.sessionKind` — an input that `converse` ignores and whose only consumer
  (`dotsTool`) this page does not read, and (ii) the `kindResolved` gate of the enclosing block (P3-3, intentional and
  documented). The bottom slot itself contains no kind branch: `chatDemoAlign.test.mjs:249-253` asserts
  `/this\.sessionKind/.test(bottom) === false`, and CDA-03 asserts the export table of `chatConversation` is exactly
  `['KIND_LABEL_CLOUD','KIND_LABEL_DOTS','READ_ONLY_SLOT_NOTE','READ_ONLY_TAG','kindLabelOf','subtitleOf']`, so a second
  "who may go remote" predicate cannot be re-introduced without a red.
* **`dotsTool` requires the per-instance grant, never a global or kind-only switch.** `remoteCapability.ts:80-90`:
  `visible = kind==='dots' && hasTargetInstance`, `granted = hasTargetInstance && grantsForTarget.indexOf(CONTROL_TOOL) >= 0`,
  `enabled = visible && granted`; `CONTROL_TOOL = 'session.prompt'` (`:61`) is pinned byte-identical to
  `model/instanceGrant.TOOL_SESSION_PROMPT` by `RCP-09`. View grants never imply the command grant (`RCP-05` counter-
  example 2, 5 view tools → `enabled === false`). Exact-id matching, not substring (`RCP-05` counter-example 4).
* **Absence of a grant reads as a fact, not an instruction.** The model emits the key `'not-granted'` (`:89`); `RCP-06`
  asserts the reason is a key (no Chinese, no sentence) and that `reason==='ok'` ⇔ `enabled`. No page text is derived
  from it (`ChatDetail.ets` never reads `dotsTool`, asserted at `chatDemoAlign.test.mjs:263-264`).
* **No assignment/enable/monitor field, no `instanceId`.** `RemoteGateInput` (`remoteCapability.ts:29-43`) has exactly
  `kind / hasRemoteTarget / hasTargetInstance / grantsForTarget`; `RCP-07` (`:174-184`) parses the interface's field list
  and rejects `assign|monitor|activate|分配|启用状态|监控状态` in the comment-stripped code; `RCP-08` (`:201-202`) rejects
  `instanceId|targetInstanceId`.
* **Consumer check.** The page consumes `converse` only (`ChatDetail.ets:714`) and `/\.dotsTool/.test(DETAIL_CODE) === false`
  holds (`chatDemoAlign.test.mjs:264`; I independently confirm the string occurs only in the file-header comment, which
  the test strips).
* Finding: **P2-1** — the input it *does* fabricate is `hasTargetInstance`.

### (b) Old dots-only claims are actually gone — **PASS**

Commands (both, in the repo root):

```
$ git grep -n "remoteEntryVisible" -- apps packages docs          # tracked only
$ git grep --untracked -n "remoteEntryVisible" -- apps packages   # + untracked
$ git grep --untracked -n "dots 独有" -- apps packages docs
```
* `remoteEntryVisible` in `apps/` + `packages/`, **including untracked files: 0 matches** (`EXIT=1`). At `HEAD` the same
  paths give **10 lines / 3 files** (`git grep -l … HEAD` → `chatConversation.ts`, `ChatDetail.ets`,
  `chatDemoAlign.test.mjs`), which matches the docs' "10 行 / 3 个文件 → 0".
* The 20 `remoteEntryVisible` hits under `docs/` were classified one by one: `COMMIT-PLAN-2026-12-05.md:105` and
  `COMMIT-PLAN-2026-12-06.md` (5) are commit/staging plans describing the deletion; `MODULES.md` (7) are registration,
  rollback and §7.31 text; `VERIFICATION.md` (5) are the appended §15.32 correction and §15.35 evidence;
  `REVIEW-b46.md`, `REVIEW-b47.md`, `REVIEW-b47-merged.md`, `REVIEW-b47-merged-r2.md` (7) are historical verdicts with a
  `SUPERSEDED` banner. **No live falsified claim remains.**
* `dots 独有` in `apps/` + `packages/` after the batch: exactly one hit, `remoteCapability.ts:7` — a *correction*
  sentence ("b47 把远程入口做成 dots 独有，这一版推翻"). In `docs/` the hits are corrections
  (`CHAT-DEMO-INTEGRATION.md:295` "**b48C 更正**", `VERIFICATION.md:3287-3360`, `MODULES.md:1706/1718`,
  `ChatDetail.ets:14` "做成 dots 独有，用户纠正后推翻") and one unrelated lease gate (`lease.ts:392` "dots-only 硬闸",
  about the prompt-writer lease owner, not about the UI entry — legitimate).
* The two rewritten comments in `services/chatStore.ets:102` and `:261` **no longer claim a dots-only entry**. They read
  *「详情页据此决定页头标签，并把它当作远程能力判据的种类入参（`model/remoteCapability`）」* / *「…决定页头标签，并把它当作
  远程能力判据的种类入参。」*. That is literally true (`kind` *is* a field of `RemoteGateInput`) and it no longer says the
  entry belongs to dots. It leaves a mild implication that `kind` shapes the entry, when `converse` ignores it — a wording
  residue, not a falsified claim. I verified the change is comment-only: stripping comments and blank lines from
  worktree vs `HEAD` gives **12,616 B / sha256 `60136ee0` on both sides, IDENTICAL=true**
  (`.tmp/review-b48/commentonly.out`; `git diff --numstat` = `2 2`).
* No live test pins the dots-only behaviour: `git grep --untracked -n "远程入口\|远程出口\|远程控制入口\|独有" -- "apps/arkui-schedule/tools/test/*.test.mjs"`
  returns only the retargeted strings in `chatDemoAlign.test.mjs:254` ("有远程目标时渲染远程出口（云端与 dots 相同）") and
  unrelated matches. The old `assert.equal(remoteEntryVisible('cloud'), false)` and
  `assert.equal(remoteEntryVisible.length, 1)` are gone **because the function is gone**, and their intent is replaced by
  a strictly stronger export whitelist (`chatDemoAlign.test.mjs:135-141`).

### (c) `dist` matches `src` for the plugin — **PASS (identical)**

tsconfig shape checked first (`packages/dsh-dots/tsconfig.json`: `module/moduleResolution: NodeNext`, `rootDir: src`,
`outDir: dist`, `strict`, `include: ["src/**/*.ts"]`, no `noEmitOnError`), so a CLI `--outDir` override is a fair
simulation of the build path. Then a fresh compile into a scratch dir (never running `scripts/build.mjs`):

```
$ node node_modules/typescript/bin/tsc -p packages/dsh-dots/tsconfig.json --outDir .tmp/review-b48/emit
TSC_EMIT_EXIT=0                     # .tmp/review-b48/tsc-plugin-emit.out, 36 B
```
`noEmitOnError` is not set, so exit 0 plus the presence of both files is the check. Byte comparison
(`.tmp/review-b48/` script, absolute paths):

```
chatPreset/guard.js : emit=8917B dist=8917B differing_bytes=0 sha256=FE8DF7E69EFB6EE183515BAD4AC2E0A2A64E92AEFAE3D6FFD6484C6D4BB76E2A
chatPreset/index.js : emit=3950B dist=3950B differing_bytes=0 sha256=7835F4E66EEF184591A353481B277A78A5A2D49557AE360B2067107BDBF2A094
```
Both are byte-identical (sizes and SHA-256 equal on both sides; the whole `dist/chatPreset/` directory has the same six
files and same six lengths as the fresh emit).

Export and row wiring: `package.json` `exports["./chat-preset-guard"] = "./dist/chatPreset/guard.js"` and that file
exists (8,917 B). The row is `- id: chat-tool-guard`, `name: 'dsh-dots/chat-preset-guard'` (`cordis.patch.yml:64-65`),
which matches `CHAT_TOOL_GUARD_ROW_ID = 'chat-tool-guard'` (`guard.ts:56`) and `CHAT_TOOL_GUARD_MODULE =
'dsh-dots/chat-preset-guard'` (`guard.ts:67`) exactly. It resolves for real from the profile:
```
C:\Users\GWL\.dsh\profiles\desktop $ node -e "import('dsh-dots/chat-preset-guard')…"
EXPORTS=CHAT_TOOL_GUARD_MODULE,CHAT_TOOL_GUARD_ROW_ID,apply,guardChatAgent,installChatToolGuard
SUBPATH_IMPORT_EXIT=0               # .tmp/review-b48/subpath-import.out, 242 B
```
Row position: the row sits at `cordis.patch.yml:64-65`, **before** `- id: compaction` at `:68`. The slice rule it cites
is quoted in P2-2; the order itself is also pinned by `test/chat-preset-wiring.test.mjs:357-358`
(`['persona', CHAT_TOOL_GUARD_ROW_ID, 'compaction']`). Note the (d) slice rule does not actually require this position
(P2-2).

### (d) The assertion ledger — **PASS, reproduced exactly; `weakened 0 / deleted 0`**

One stated method for both trees (`.tmp/review-b48/ledger.mjs` + `ledger2.mjs`, `.out` captures kept):
**HEAD** = contents from `git show HEAD:<path>` for the `.test.mjs` files listed by `git ls-tree HEAD <dir>`;
**worktree** = the same paths read from disk, plus untracked files, same regexes. `assert.` = `/assert\./g`;
"tests" = `test(` occurrences at any indentation (`/(?:^|[^A-Za-z_.$])test\(/g`). Cross-checked with
`git grep -o -h "assert\." [HEAD] -- "<glob>"` (lines = matches).

| Measure | HEAD | Worktree | Δ | Claimed | Verdict |
| --- | --- | --- | --- | --- | --- |
| app `assert.` tracked (`git grep -o`) | 15,987 | 16,004 | +17 | 15,987 → 16,004 (+17) | ✅ |
| app `assert.` incl. untracked (node) | 15,987 | 16,037 | +50 | 16,037 (+50) | ✅ (+33 new file +17 retarget) |
| app `test(` | 3,556 | 3,565 | +9 | 3,556 → 3,565 (+9) | ✅ (= 9 cases in `remoteCapability.test.mjs`) |
| `chatDemoAlign` `assert.` | 74 | 91 | +17 | 74 → 91 | ✅ |
| `chatDemoAlign` `test(` | 11 | 11 | 0 | 11 unchanged | ✅ |
| plugin `assert.` | 7,243 | 7,290 | +47 | 7,243 → 7,290 (+47) | ✅ all 47 in the new file |
| plugin new file | absent | 47 asserts / 13 tests | — | 47 / 13 | ✅ |

Retarget audit, from `git diff -U0 -- apps/arkui-schedule/tools/test/chatDemoAlign.test.mjs`, classified by what each
assertion can still fail on:

| Change | Class | Reason |
| --- | --- | --- |
| CDA-03: 3 asserts (`remoteEntryVisible('dots')`, `('cloud')`, `.length===1`) → 10 asserts (both kinds' `converse` deep-equal, kind-invariance, no-target reason+enabled loop, `dotsTool` visible/enabled both ways, no-grant-not-enabled, `chatConversation` export whitelist) | **strengthened** | The removed `length===1` pinned a function signature; the whitelist pins the whole export surface, and the deep-equal pins values, not just a boolean. Nothing that was guarded is now unguarded: "cloud must not get the *control tool*" survives as `cloud.dotsTool.visible === false`. |
| CDA-05: 1 import regex → 4 asserts (new import set + `remoteGateStateOf` import + `import type` line + `this.sessionKind` occurrence count = 4) | **strengthened** | Adds two import guards and a count that forbids a new kind branch; the count is an exact equality, not a lower bound. |
| CDA-06: 3 asserts → 9 (converse branch regex, `sessionKind` absent from `bottom`, per-field gate-input matches, `dotsTool` unconsumed) beyond the 2 preserved message-only rewrites | **strengthened** | Old "dots gets the entry / cloud gets the note" is replaced by the new product truth *and* by per-field input pinning; a bare `this.remoteGate()` returning a constant would now fail. |
| `assert.match(bottom, /this\.ContinueOnPc\(\)/, …)` and `…/this\.ReadOnlySlotNote\(\)/…` | **equivalent** (message text only) | Same regex, new Chinese message. |
| No assertion disappeared that still has a subject: the only deletions are the 3 old CDA-03 bodies and the 3 old CDA-06 bodies, each replaced by a superset above; `remoteEntryVisible` no longer exists to assert. | — | — |

**Verdict: `weakened 0 / deleted 0` holds.** No live assertion became weaker or disappeared, and no live test still pins
the dots-only behaviour (§4b). The only "unit" inaccuracy is the per-test breakdown in the docs (P3-1), not the ledger.

---

## 5 Documents vs reality, and the commit-plan audit

Everything checked matches the tree except the two nits in P3-1 and P3-4.

* **Rule 9 / build log.** `apps/arkui-schedule/.build-logs/build-20261206-103600.log`: **104,396 B**, mtime
  `2026-12-06 10:38:18.207` — later than the newest product-impacting source, `services/chatStore.ets`
  `10:32:39.460` (I re-measured the newest `.ets`/`.ts` under `entry/src/main/ets`; `resources/**` newest is 2026-12-03,
  so it is not the input). Contents: `Finished :entry:default@CompileArkTS... after 1 min 22 s 606 ms` (EXECUTED),
  `UP-TO-DATE.*CompileArkTS` matches = **0**, `\bERROR\b` matches = **0**, `BUILD SUCCESSFUL in 2 min 6 s 312 ms`,
  `42 tasks in total: 23 executed, 19 up-to-date`. All five numbers in `MODULES.md:1738-1740`, `MODULES.md:1768`,
  `VERIFICATION.md:3312-3314` and `VERIFICATION.md:3392-3394` are correct.
* **Console tail.** `.tmp/b48-rule9-r2/console-with-exit.out` = **3,789 B** as claimed; it contains `✓ 产物验收通过` and
  `EXIT=0` (with an explicit note that the wrapper exit lives there because `console.out` is handle-locked). The
  `[overlay] applied=false` / `Exit code: 0` lines are in the same file per the docs.
* **HAP content claims.** `.tmp/b48-rule9-r2/hap/ets/modules.abc`, **3,576,232 B**: `remoteEntryVisible` **0**,
  `已在本机创建；内容会随后台同步到达` **1**, `已创建；内容会随后台同步到达` **0**,
  `本页只读：这条会话的消息由电脑上的 DSH 写入` **1** — exactly the four counts in `MODULES.md:1742-1743` /
  `VERIFICATION.md:3316-3317` / `VERIFICATION.md:3396`. (I did not re-verify the HAP's 6,222,437 B / @10:38:05.094;
  the file was not read — `unverified`.)
* **Line references.** `pages/ChatDetail.ets:714` = `if (this.remoteGate().converse.visible) {` ✅; `:617` =
  `private remoteGate(): RemoteGateState {` ✅; `services/chatStore.ets:102` / `:261` = the two rewritten comment lines ✅
  (all as cited in `MODULES.md:1720/1725`, `VERIFICATION.md:3291-3292/3364-3367`).
* **Comment-only claim** ✅ (§4b): 12,616 B, sha256 prefix `60136ee0`, identical on both sides; `git diff -U0` gives
  exactly the two hunks `@@ -102 +102 @@` / `@@ -261 +261 @@` and `--numstat` `2 2`.
* **`docs/FLAKES.md`** — the added rows are honest: the `exportJson` determinism flake is marked *登记中，未关闭* with its
  mechanism and the explicit "更上游的根因 `unverified`"; the plugin `E_ASKPASS_NODE_MISSING` family is marked
  *登记中，未关闭* with "未改任何超时、未改断言"; the skip-drift row explicitly forbids reading a skip delta as "a guard
  was deleted". Registered, not closed — correct. Count discrepancy: **three** rows vs "two" in the plan (P3-4).
* **`docs/COMMIT-PLAN-2026-12-06.md` staging lists vs `git status --porcelain`** — **exact, nothing missing, nothing
  spurious.** M2 = 7 paths and the tree shows exactly those 7 (`src/chatPreset/guard.ts` ??, `src/chatPreset/index.ts` M,
  `dist/chatPreset/guard.js` ??, `dist/chatPreset/index.js` M, `package.json` M, `cordis.patch.yml` M,
  `test/chat-preset-wiring.test.mjs` ??). M3 = 6 paths and the tree shows exactly those 6 (`model/remoteCapability.ts` ??,
  `model/chatConversation.ts` M, `pages/ChatDetail.ets` M, `services/chatStore.ets` M, `tools/test/remoteCapability.test.mjs` ??,
  `tools/test/chatDemoAlign.test.mjs` M). M4 = 15 entries and the tree shows 13 modified docs + `COMMIT-PLAN-2026-12-06.md`
  (??) with the 15th being this file. 7 + 6 + 15 = 28 = 27 current paths + `docs/REVIEW-b48.md`. M1 (`9861e1c`) is
  already committed and is not in the tree, consistent with the plan.
* **MODULES §1 / §2** — row `MODULES.md:297` and shared-file rows `:478`/`:480` name the batches, files, reasons and
  risks; they match the diff. §7.31/§7.32/§7.33 (`:1704-1793`) match the tree on every hash/line/count I re-derived.
  **VERIFICATION §15.33–§15.35** (`:3296-3401`) are append-only, carry `unverified` where the evidence is absent, and
  do not claim the app suite / Rule 9 device behaviour for themselves.
* **Honesty check on the one thing that could be oversold.** The docs say the guard is **not live** and that the
  fail-closed product decision is **open** (`MODULES.md:1786/1789`, `MODULES.md:1792`, `VERIFICATION.md:3335-3337,
  3353-3355`, `COMMIT-PLAN §M2`), and they explicitly refuse to use the aborted `build-20261206-085523.log` as merged-tree
  evidence (`MODULES.md:1769`, `VERIFICATION.md:3319`). That matches what I found; no overselling.

---

## 6 What remains `unverified`

* **Device / runtime behaviour — `unverified`.** Nothing is installed, no `hdc` was run, no session or declaration was
  created, nothing was observed on the tablet. The bottom slot in both kinds, the no-target sentence, the wrapping of
  `已在本机创建；` at large font, and the toast are all unobserved. ArkTS green proves *compilation* only.
* **The guard is not live today — `unverified` in both directions.** `chat-tool-guard` mounts only when the next DSH
  process loads the chat preset; this batch did not restart DSH. Whether the row actually loads, whether the real
  `agent/created` payload carries `agent.ctx.tools`, and what the user sees after a rejected creation are all unobserved.
  My source-level check (§4e, below) supports the *design*, not the *runtime*.
* **Real per-instance grant lookups — `unverified`.** `grantsForTarget: []` and the approximated `hasTargetInstance`
  mean no real `instanceGrantStore.grantedTools(grants, targetInstanceId, now)` call was ever exercised on a tablet
  (P2-1).
* **`dotsTool` has no consumer** — b51 does not exist yet, so the per-instance control capability has model + unit-test
  evidence only.
* **Not re-verified by me:** the HAP byte size / timestamp (`6,222,437 B` @10:38:05.094) and the `git status` pre/post
  `sha256 98B5B83D…` claim — I checked the log against the tree, not the HAP packaging against the log.
* **`FAIL`-mode attribution:** `docs/FLAKES.md`'s `exportJson` root cause stays `unverified` per the doc itself; I did not
  attempt to reproduce it.

### The fail-closed chain of b48B (source-level) — **CONFIRMED, all citations accurate**

Sources read from the installed host (extracted read-only from `resources/app.asar` into `.tmp/review-b48/host/`):

| Claim in `guard.ts` | Citation | Verdict |
| --- | --- | --- |
| `ctx.tools.restrict()` throws at root/Host scope ("a context-global restriction would mask every agent") | `dsh-tools/src/index.ts:162-166` | **accurate** — `restrict()` at `:162`, `scopeOf(this.ctx) === undefined` throw at `:163-166` with that exact message |
| preset `plugins` rows mount in the preset's own scope | `dsh-agent-preset-registry/src/index.ts:119-132`, `src/mount.ts:204-216` | **accurate** — `activate()` creates `createScope(this.owner, key)` (`:120-121`) then `mountPreset(context, …)` (`:126`); `mountPreset` requires a scoped ctx (`mount.ts:205`) and throws if any row fails its audit (`:212`) |
| a row that cannot resolve makes the preset `broken` | `dsh-agent-preset-registry/src/index.ts:248-264` | **accurate** — `retain()` throws `RemoteError('agent-preset/invalid', …)` at `:259` when `broken !== undefined`; `activate()` records it as `record.broken` (`:134-135`) |
| each agent scope is `bindScopeParent`ed to the preset scope | `dsh-agent-preset-registry/src/index.ts:281-290`, `dsh-api-session-controller/src/agent.ts:261-274` | **accurate** — `join()` does `bindScopeParent(key, generation.key)` (`:282`); `composeAgent().setup` calls `presets.mount(agentCtx, resolvedId)` (`:271`) |
| dispatch uses `scopeTarget(agent, agent)` | `dsh-agent/src/index.ts:479` | **accurate** |
| `agent/created` is **serial** and a listener rejection fails creation | `dsh-agent/src/index.ts:551-573`, `dsh-agent/src/runtime-types.ts:291` | **accurate** — `announce()` awaits `this.ctx.serial(entry.carrier, 'agent/created', …)` (`:564`), JSDoc `@mode serial` (`runtime-types.ts:289-291`), and `announce` "a listener failure rejects" (`:546`); the rejection propagates out of `agents.resume/create` to the session controller |
| it fires for both create and resume | `dsh-agent/src/runtime-types.ts:152`, `dsh-api-session-controller/src/agent.ts:298-318` | **accurate** — `SessionStartSource = 'startup' \| 'resume' \| 'clear' \| 'compact'` (`:152`); `resumeObserved()` funnels into the same `agents.resume({… setup: composition.setup })` (`:313-317`) whose preset mount emits `agent/created` |
| scope filtering: listeners only see their own preset's sessions | `dsh-scope/src/index.ts:170-185`, `cordis/src/events.ts:162-171` | **accurate** — `scopeTarget`'s filter admits a listener iff `scopeOf(ctx)` is the dispatch key or one of its ancestors (`:175-180`); `_resolve` applies `hook.global \|\| !filter \|\| filter.call(thisArg, hook.ctx)` (`:170`) |
| the mask lives on the agent's own ctx and is released on unload | `dsh-agent-loop/src/agent.ts:148-149`, `dsh-scope/src/store.ts:226-266` | **accurate** — `this.scope = createScope(loopCtx, this); this.ctx = this.scope.ctx` (`:148-149`); `restrict` uses `this.layers.effect(this.ctx, …)` (`dsh-tools:148-152`) and `effect()` installs the undo inside `ctx.effect(...)` (`store.ts:233-265`), so it unwinds with that ctx |
| visible-set assertion uses the same agent-scope key | `dsh-agent/src/dispatch.ts:174-175` | **accurate** — `assembleContextFor` returns `{ agent, scope: agent }` (`:175`) |
| subpath specifier resolves through the profile's runtime interception | `cordis-plugin-loader/src/config/tree.ts:181-201`, `dsh-app-boot/src/profile-resolution/resolver.ts:130-171` | **accurate** — `import()` goes to `loader.internal.import`/`createResolve` for non-`.` names (`tree.ts:191-199`); `RuntimeInterception.packageDir` documents "A package subpath selects its package directory" (`resolver.ts:134`); and the end-to-end `import('dsh-dots/chat-preset-guard')` succeeds (§4c) |

**No inaccurate citation found in `guard.ts`.** The only inaccurate statement is the *rationale* in `cordis.patch.yml`
about the (d) slice rule (P2-2). Stated plainly: **the guard is not live today** — it activates on the next DSH start —
and **the product decision about failing chat-session creation closed is still open** (`MODULES.md:1792`,
`VERIFICATION.md:3355`; the user has not answered it). My source reading confirms the mechanism that makes such a
failure *possible*; it does not tell us whether the user wants it.

---

## 7 Verdict

**`freeze-with-fixes` — P0 0 / P1 0 / P2 2 / P3 4.**

`weakened 0 / deleted 0` — confirmed (no live assertion was weakened or deleted; the only deletions have strictly
stronger replacements, §4d).

Must fix before M2/M3 are committed (P2):
1. **P2-1** — `ChatDetail.ets:621` must stop asserting that a normalised address implies a resolved instance; pass
   `hasTargetInstance: false` (with the comment saying so), and replace the pinning assertion
   `chatDemoAlign.test.mjs:258-262` with one that requires the page *not* to claim an instance it cannot resolve.
   Otherwise b51 inherits a `dotsTool.visible === true` signal for instances that do not exist.
2. **P2-2** — `cordis.patch.yml:62-63`: rewrite the position rationale (the row must not sit *inside* the compaction
   group; appending after it does not change the (d) slice). Keep the position if the wiring test pins it.

P3 (fix at leisure, in the same docs pass if cheap): P3-1 per-test assertion counts, P3-2 `reason` granularity, P3-3
documented residual kind gate, P3-4 "two new entries" → three.

Nothing here blocks M1, which is already committed as `9861e1c`.
