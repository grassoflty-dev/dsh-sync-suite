# b45 review — inverted kind highlight in the new-chat sheet (b44 D-1)

Reviewer: `planner-b45/review-b45`, route `dsh-opencode-go` / `deepseek-v4.1-flash` / high.
**Read-only**: the only file I created is this one. Scratch probes live under `.tmp\b45\review\` (git-ignored).
I did not commit, push or tag, did not write under `~/.dsh`, did not restart DSH, did not spawn subagents,
and did not start a build or the app-suite glob (a build was already running — see §4).

The change under review is two uncommitted files: `ChatCreateSheet.ets` (+12/−7) and
`chatDeclarationUi.test.mjs` (+117/−3). The shared working tree also carried **another lane's live edits**
(b46: 13 app paths — including its own edit to the same test file — 5 docs, 4 new files) and **overlay
artefacts** during my window; §0/§2 pin exactly which bytes I judged.

## 0. Frozen inputs (hashed/measured by me)

| Item | Value |
|---|---|
| `HEAD` | `182e200dc964e3f2a8683f9626974e71f7ebcb4a` |
| HEAD `ChatCreateSheet.ets` | blob `97db8f3e…` · 7,859 B |
| **batch** `ChatCreateSheet.ets` | blob `9709eb61…` · **8,476 B** · SHA-256 `2B001DAB1E247F0D…` · mtime 18:29:21 · LF, no BOM |
| HEAD `chatDeclarationUi.test.mjs` | blob `8bc3751d…` · 21,337 B |
| **batch** `chatDeclarationUi.test.mjs` | blob `b4f8a310…` · **28,700 B** · SHA-256 `438B3AA614F7021A…` (snapshot 18:33:51) |
| **live** `chatDeclarationUi.test.mjs` (drifted) | blob `78cb070b…` · 28,798 B · mtime 18:46:02 · diff vs batch = **3/3 lines** (b46's `DECLARED_SENTENCE` swap + message) |
| `ActionButton.ets` | SHA-256 `23FA38932E59ED6C…` · 7,276 B (unchanged since 2026-11-23) |
| `resources/base/element/color.json` | SHA-256 `5B86D83E167069AA…` |
| `resources/dark/element/color.json` | SHA-256 `2DCDA2DC777CC5A3…` |
| `.tmp/b44/12-sheet.json` (device dump, HEAD build) | SHA-256 `B5882E447A7CEB1B…` |
| `.tmp/b44/crop-12-sheet.png` | SHA-256 `247B91770B0EB325…` · 1140×320 |
| `.tmp/device-shots/pass3-chats-cloud.json` (Chats page dump) | SHA-256 `A1DD63CDC217B55F…` |
| `docs/VERIFICATION.md` / `docs/UI-DESIGN.md` | `A3A6ABE984C1DBDC…` / `EDACB9B4D7545DB0…` |

Scratch trees (`git archive 182e200` of `entry/src` + `tools/test`, `--strip-components=2`, so
`.tmp\b45\review\tree\arkui-schedule\{entry,tools}`): `base` = pristine HEAD (`hash-object` re-verified
`97db8f3e` for the component and `8bc3751d` for the test), `red` = base + batch test, `green` = red + batch
component (`9709eb61`), `mut` = green + one edit per mutation (§3e).

## 1. Mechanism — re-derived from `ActionButton` + the device's own layout dump, not from the claim

The decisive evidence is not a pixel heuristic: `uitest dumpLayout` reports each node's **computed
`backgroundColor`**, so the framework tells us what it painted. `.tmp/b44/12-sheet.json` is the dump of the same
frame as `12-sheet.jpg` (a-verified open, cloud segment, no tap).

| # | Claim | Verdict | Anchor + what I measured |
|---|---|---|---|
| M1 | `secondary` → `control_fill` `#F1F3F5`, `ghost` → `surface` `#FFFFFF` | **VERIFIED** | `ActionButton.ets:81-83` (`control_fill`), `:87-89` (`surface`), `:95-97` (`text_primary`), `:101-103` (`brand`); `color.json` base: `control_fill #F1F3F5`, `surface #FFFFFF`, `brand #007DFF`, `text_primary #182431` |
| M2 | The platform `bindSheet` surface is that same grey | **VERIFIED (light theme, one device)** | `SheetPage` node `bounds=[230,615][1370,1945] bg=#FFF1F3F5` in `12-sheet.json` — **byte-equal RGB to `control_fill`**, report-level, no JPEG noise |
| M3 | HEAD painted the **selected** kind with the sheet colour and the **unselected** with white | **VERIFIED** | Same dump: `纯云端对话` (the `initialSegment` = cloud, i.e. selected) `bg=#FFF1F3F5`; `dots 对话` (unselected) `bg=#FFFFFFFF`; `取消` `bg=#FFF1F3F5`; `创建` `bg=#FF007DFF` |
| M4 | Pixels agree, and the white pill sits on the unselected side | **VERIFIED** | `crop-12-sheet.png` (template-matched to frame offset `(233,820)`; mean abs diff 4.69 vs 7.67 for the dots-selected frames, so the match identifies the frame too): cloud interior `#F2F3F5`, dots interior `#FFFFFF`, **gap between the two buttons (pure backdrop) `#F2F3F5`**, sheet left padding `#F2F3F5`, 取消 `#F2F3F5`, 创建 `#027DFF`. JPEG shift is +1 on one channel; the equality that matters (selected == backdrop) holds at ±1 and exactly in the dump |
| M5 | The pill flips when the other segment is selected | **VERIFIED** | `13a-dots-selected.jpg` / `13f.jpg`: cloud interior `#FFFFFF`, dots interior `#F2F3F5`; 取消 `#F2F3F5`; 创建 `#027DFF`. `13b`/`13e`/`c2-tapright` match the same state by template diff |
| M6 | The *text* colour was inverted too | **VERIFIED (my derivation + pixels)** | `ghost` fg = `brand` (`:101-103`), `secondary` fg = `text_primary` (`:95-97`). Scanline y=100 of the crop through the label glyphs: cloud (selected) pixels `#1D2228 / #121921 / #1A232C` (near-black), dots (unselected) `#0F79F1 / #0673EA / #007DEE` (**brand blue**). So the selected option had *both* the disappearing grey face and the non-brand text; the unselected had the white pill *and* the brand-coloured label |
| M7 | The written `kind` was always correct | **VERIFIED** | `ChatCreateSheet.ets:75-77` `declaredKind()` unchanged (token diff, §2); `:174` `onSubmit(this.title, this.declaredKind())` unchanged; CDU-11 green on the frozen bytes |
| M8 | The visible state therefore read as the opposite of the written `kind` | **JUDGEMENT (not measured)** | Follows from M3–M7 by the ordinary conformance of "white pill + brand text = selected"; I have no human-subject measurement. The b44 device report (§15.29.4 D-1) is the corroborating observation |
| M9 | Dark mode behaves the same way | **ASSUMPTION** | The sheet colour is platform-painted and the app has no token for it; nothing in the repo lets me compute the dark sheet. See §5 |
| M10 | `pages/Chats.ets` `KindSegment` is correct on its white page | **VERIFIED** | `pass3-chats-cloud.json`: page `Column bg=#FFFFFFFF`, `纯云端对话` (selected) `bg=#FFF1F3F5`, `dots 对话` (unselected) `bg=#FFFFFFFF` — same pair, opposite substrate, selected face is the one that departs. Source: `Chats.ets:420`, `:437` |

Mechanism verdict: **PROVEN for light mode.** The specific premise "platform backdrop == `control_fill`"
is not an assumption any more — it is a value the device's accessibility/layout dump reports for the sheet
node itself. The residual assumptions are dark mode (M9) and the reading convention (M8).

## 2. The fix: correct, minimal, and the only code that changed is the two literals

Token-level diff of the comment-stripped component (`stripComments` from the repo's own helper, then
whitespace-normalised): **340 tokens on both sides, 302 common prefix/suffix**, and the only middle difference
is the two `'secondary'`/`'ghost'` pairs on the two `variant:` lines. `git diff --numstat` = **12/7** and
`git diff` yields exactly four hunks: the file-header comment (11-19 → 11-21), the one-line comment above the
kind row (`:101`), `:109` and `:125`. (A naive line-by-line comparison flags every line from 11 down, only
because the header grew by 5 lines; the token identity above is the authoritative statement.) Therefore:

- `declaredKind()` (`:75-77`), `onSubmit` (`:64`, `:174`), `aboutToAppear` (`:70-72`), `onClose`, the four
  label constants, both `label:` references, the `Column`/`layoutWeight` layout, `取消`/`创建` tiers, and the
  written kind mapping are **byte-identical to HEAD** — proven by the token identity, not by reading.
- The comment rewrite is factually accurate: "顶部分段住在白底页" matches M10, "弹层住在平台 sheet 的灰底上
  （与 `control_fill` 同色）" matches M2, and "选中 = `ghost`（`surface` 白胶囊 + 品牌字）" matches
  `ActionButton.ets:87-89` + `:101-103`.
- No other file belongs to this batch. Attribution of the rest of `git status`: `common/devicePlatform.ets`,
  `common/platformFeatures.ets`, `resources/base/profile/main_pages.json`, `components/Rc3GatePanel.ets` are the
  4 files named in `.platform-overlay/manifest.json` (overlay applied 18:47:41, i.e. the build's own copies);
  the other 12 product/test paths, 5 docs and 4 new files carry mtimes 18:36–18:55 and b46 content
  (`DECLARED_DETAIL`, `chatConversation.ts`, `chatCreateCopy.test.mjs`, …). The batch's own two files are the
  only ones with b45 content, and the component has not been touched since 18:29:21.

Verdict on form: **the swap is the right fix and the right size.** With `selected = ghost` the selected
segment is the only face whose background differs from `SheetPage` (`#FFFFFF` vs `#F1F3F5`) and whose text
differs (`brand` vs `text_primary`); the unselected segment equals 取消's face and recedes into the sheet,
exactly as `KindSegment`'s unselected recedes into the white page.

## 3. Test audit (`chatDeclarationUi.test.mjs`, batch snapshot `b4f8a310`)

**(a) RED reproduced independently on `182e200` bytes.** `tree/red` = pristine `182e200` `entry/src` +
`tools/test` (component blob re-verified `97db8f3e`, HEAD test `8bc3751d`) + the batch test (`b4f8a310`).
`node --test .tmp\b45\review\tree\red\arkui-schedule\tools\test\chatDeclarationUi.test.mjs` → **exit 1,
12 tests, 11 pass, 1 fail**, exactly one failing case:

- `CDU-02b 选中种类必须被画成选中面：唯一与 sheet 中性面不同的那一块（关系断言，不复制色值）`
- `AssertionError [ERR_ASSERTION]: 未选中的种类必须与「取消」底面同色 —— 它要退进 sheet 的底色里，不是抬起来的胶囊`
- `+ actual: 'surface'` / `- expected: 'control_fill'`, at batch line **200**.

**(b) GREEN.** `tree/green` = red + the batch component (`9709eb61`): **exit 0, 12/12 pass, 0 fail**. Baseline
control: `tree/base` (HEAD component + HEAD test) = 11/11 pass, so the only thing that turned red/green is the
reviewed change.

**(c) Relationship, not literals.** The load-bearing assertions are equalities between *tiers* and between the
*tokens those tiers resolve to inside `ActionButton`* — never between colours:

```js
assert.equal(bg[cloud.unselected], bg[neutral], '未选中的种类必须与「取消」底面同色 …');
assert.equal(fg[cloud.unselected], fg[neutral], '未选中的文字色也必须与「取消」一致 …');
assert.equal(bg[cloud.selected] === bg[neutral], false, '选中的种类必须是**唯一**与「取消」底色不同的一面 …');
assert.equal(fg[cloud.selected] === fg[neutral], false, '… 底色跳出来了、字还留在中性色上，不算选中');
assert.equal(bg[cloud.selected] === bg.danger, false, '选中面不得借用危险档的底色');
```

Machine check over the batch file: `#RRGGBB` → **0**; `control_fill` → **0**; `surface` → **0**;
`ghost` → 0 in assertions (1 occurrence in a comment); `secondary` → 0 in assertions (1 in a comment);
`app.color.` → 2, both in comments. The only tier name inside an assertion is `'danger'`, used as a negative
control ("the selected face must not borrow it"). The token table itself is parsed out of
`ActionButton.buttonBackground()` / `fontColor()` by `variantTokens()`, so a rename or a re-mapping inside
`ActionButton` propagates into the assertion instead of being duplicated. **This is a genuine relationship
assertion**, and it is the reason it can be red on the correct-direction-wrong bytes and green after the swap.

**(d) Coverage accounting — nothing weakened, nothing silently deleted.** HEAD's CDU-02 executed 9 assertions
(7 `assert.` occurrences in the block, plus the two `assert.ok`s inside `stringConst`):
①`stringConst(SEGMENT_CLOUD_LABEL)` ②`stringConst(SEGMENT_DOTS_LABEL)` ③`cloudLabel == '纯云端对话'`
④`dotsLabel == 'dots 对话'` ⑤`count(label: SEGMENT_CLOUD_LABEL) == 1` ⑥`count(label: SEGMENT_DOTS_LABEL) == 1`
⑦`assert.match(…SEGMENT_CLOUD ? 'secondary' : 'ghost')` ⑧`assert.match(…SEGMENT_DOTS ? 'secondary' : 'ghost')`
⑨`deepEqual(segmentLabels, [cloudLabel, dotsLabel])`. Only ⑦ and ⑧ were removed; everything else is
byte-identical. The
replacement is `kindVariantPairs()` (3 asserts: exactly two expressions, no duplicate kind, and the pairs are
`deepEqual`) plus one `deepEqual(kindPairs.CLOUD, kindPairs.DOTS)`. File totals: **84 → 102 `assert.`
occurrences, 11 → 12 tests** (+18 = +14 CDU-02b, +5 in the two new helpers, −1 net in CDU-02).

Is the replacement stronger? **Yes, explicitly.** The two deleted literals were a transcription of the
implementation's own bytes: they were green on the defective code and would go **red on the correct fix**
(after the swap the regex no longer matches), i.e. they froze the bug and made the fix impossible without
editing the test. They could only ever detect "the string changed", never "the direction is wrong", because
direction is relative to the surface the control sits on and a string cannot express that. The
replacement pins (i) exactly two expressions, one per segment, no third
option, (ii) both segments share the same pair, (iii) each tier exists in `ActionButton`'s two tables,
(iv) selected ≠ unselected, (v) unselected == the neutral face **on both background and text**, (vi) selected
≠ the neutral face on both, (vii) selected ≠ `danger`. The only property the old pair had that the new one
does not is "the sheet's pair is literally the same pair as `Chats.ets`'s" — and that property is exactly what
D-1 proved must be false, so dropping it is the fix, not a weakening.

**(e) Mutations — what a green test would still allow.** Each mutation is one edit to `green` in
`tree/mut`, run against the same test file (`.tmp\b45\review\mutate.mjs`):

| Mutation | Result | Which assertion fires |
|---|---|---|
| M0 revert both ternaries to HEAD (the real defect) | **RED** | CDU-02b `bg[unselected] == bg[neutral]` |
| M1 flip only the dots side (partial fix) | **RED** | CDU-02 "两个种类必须共用同一对…" + CDU-02b |
| M2 selected = `primary`, unselected = `secondary` | **GREEN** | *allowed*: relationship holds (brand pill vs neutral), not an inversion |
| M3 make 取消 `ghost` only | **RED** | CDU-02b unselected ≠ neutral |
| **M4** 取消 → `ghost` **and** the picker reverted to `secondary`/`ghost` | **GREEN** | **false pass — see P3-1** |
| M5 unselected = `danger` | **RED** | unselected ≠ neutral |
| M6 both tiers `ghost` | **RED** | "选中与未选中必须画成不同的底色" |
| **M7 swap only the two `label:` constants** | **GREEN** | **false pass — see P3-2** |
| M8 invent a tier name (`brand`) | **RED** | "档位 brand 必须由 ActionButton… 定义" |
| M9 取消 → `primary` | **RED** | unselected ≠ neutral |
| M10 choose the tier via a helper method instead of the ternary | **RED** | "恰好两条档位表达式，实测 0 条" |
| M11 change `ActionButton` `ghost` → `control_fill` | **RED** | "选中与未选中必须画成不同的底色" |

So: the fix, the partial fix, the defect, and an `ActionButton`-side regression are all caught; two
coordinated-edit shapes are not (P3-1, P3-2), and one alternative-but-valid design is tolerated (M2).

## 4. Gates

| Gate | Status | Note |
|---|---|---|
| Targeted test on the frozen bytes (`red`/`green`/`base`) | **VERIFIED (my run)** | §3(a)(b); exit codes 1 / 0 / 0 |
| App test glob | **NOT RUN BY ME — forbidden during the window** | A build was in flight and `.platform-overlay` was applied; the repo's own `guard.mjs` hard-fails source-scanning tests in that state |
| Compile / Rule 9 (ArkTS) | **`not verified by reviewer (build in flight)`** | At freeze the newest log is `build-20261205-184741.log` = **0 B**, mtime 18:47:41, started **after** the batch's last source edit (18:29:21), with `.platform-overlay/manifest.json` = `applied` and hvigor at ~100 % CPU. There is no `Finished :entry:default@CompileArkTS`, no `BUILD SUCCESSFUL`, no `ERROR` count I can read |
| Device rendering of the fixed build | **NOT DONE (out of scope)** | Nothing was installed; the fix is proven by source + dump + static test only |

Two gate-attribution facts the designer must not paper over:

1. The build that started at 18:47:41 compiles the **live worktree**, which contains b46's 12 product/test edits
   and the overlay copies. A green result therefore proves "this tree compiles, including the batch's
   `ChatCreateSheet.ets`"; a red result **cannot** be blamed on the batch without isolating b46.
2. The app-suite glob was launched **while the overlay was applied and the build was running** — process
   `9704` at 18:47:58 and again `20332` at 18:57:03, both `node --test apps/arkui-schedule/tools/test/*.test.mjs`.
   That combination is exactly what `tools/test/guard.mjs` exists to reject. Any red from those two runs is
   contaminated and must not be used as this batch's suite gate (P3-4).

## 5. What is still unverified, and what is risky

1. **Dark mode.** The whole fix is "the sheet's neutral face is `control_fill`". I measured that in light mode
   only (`#FFF1F3F5`). In dark mode the platform sheet colour is unknown to me; if it is `control_fill`'s dark
   twin `#23262A`, the relationship survives (selected `#16181A` is 13 levels darker, comparable to light's 14);
   if it is a different grey, the direction could be wrong again and **no test in the repo would notice**.
   The cheap check is one frame: `uitest dumpLayout` of the open sheet in dark mode, read `SheetPage`'s
   `backgroundColor`. Unverified.
2. **The platform colour is not a token.** `SheetPage`'s face comes from the system, not from
   `resources/*/element/color.json`; `docs/UI-DESIGN.md` §3 records `control_fill #F1F3F5 / #23262A` but not
   "the modal sheet sits on the same grey". The doctrine lives only in the component comment and the new test
   comment, so a future system-version change could silently re-create D-1 (all tests green). P3-3.
3. **The selected affordance is inherently low-contrast.** White `#FFFFFF` on `#F1F3F5` is ≈1.13:1; what the eye
   reliably gets is the brand-coloured label. That is what the fix restores (and what the b44 reporter saw), so
   it is not a defect — but a stronger selected treatment would be more robust. Recorded, not counted.
4. **The unselected option is now visually chrome-less** (grey on grey, only its label). Same as 取消 on the same
   sheet and the same as the page's unselected option on white, so it is consistent with the app's language;
   the 48 vp `TOUCH_MIN` hit area is unchanged. Recorded, not counted.
5. **Two mutations pass green** (P3-1, P3-2 below). Both need a deliberate two-place edit; neither is the b44
   shape, but both would show the user an inverted sheet.
6. **The batch is not frozen in the tree** (P2-1). This is the only finding that requires an action before
   landing.

## 6. Findings

| # | Severity | Finding | Required action |
|---|---|---|---|
| P2-1 | **P2 — landing integrity, not a product defect** | The reviewed test file is shared with a live lane: at review time the worktree copy is `78cb070b…` / 28,798 B (18:46:02), **3/3 lines different** from the reviewed `b4f8a310…` / 28,700 B. Staging "the two files" from the live worktree therefore commits b46's `DECLARED_SENTENCE` change **without** b46's `model/chatDeclaration.ts`, and I measured that this lands a **red** file: green tree + live test + HEAD model ⇒ `CDU-06` fails with `model/chatDeclaration.DECLARED_DETAIL 必须逐字等于 b46 那一句` (11 pass / 1 fail). | Freeze the batch by **blob**, not by path: `ChatCreateSheet.ets = 9709eb61…` and `chatDeclarationUi.test.mjs = b4f8a310…`. Record in §15.30 that b46's 3-line edit to the same test file is a separate change that must be re-applied on top (after b46's model change), and re-run `chatDeclarationUi.test.mjs` after that re-application |
| P3-1 | P3 — test strength | The "neutral face" is a **proxy**: 取消's own tier. Nothing anchors 取消 to the sheet. Mutation M4 (取消 → `ghost` *and* the picker back to `secondary`/`ghost`, i.e. a fully inverted sheet) is **green**, because the test then requires the unselected face to match 取消 and the selected to differ — and both hold on the inverted bytes. | Anchor the neutral once: e.g. `assert.equal(neutral, 'secondary')` with the reason "取消 is the sheet's neutral secondary action" (the one place a tier literal is legitimate), or assert that `bg[neutral]` is the token whose documented value equals the sheet's neutral. Then M4 goes red |
| P3-2 | P3 — test strength | `variant:` is bound to `SEGMENT_CLOUD`/`SEGMENT_DOTS`, but `label:` is not bound to the same constant. Mutation M7 (swap only `label: SEGMENT_CLOUD_LABEL` ↔ `label: SEGMENT_DOTS_LABEL`, variants untouched) renders the white pill + brand text under the **wrong word** — the same visible symptom as D-1 — and is **green** (label counts stay 1/1, pairs stay valid). | For each `ActionButton` block, parse `label:` and the `variant:` expression together and assert the label constant matches the segment constant in that block |
| P3-3 | P3 — unverified + documentation | Dark mode is unmeasured (the sheet colour is platform-painted and untokenised); the "sheet sits on `control_fill`" doctrine is only in code comments, not in `docs/UI-DESIGN.md` §3. | Capture one dark-mode `uitest dumpLayout` of the sheet and cite it; add one line to UI-DESIGN §3 (or §tokens) saying the bindSheet face is platform-provided and equals `control_fill` in this theme |
| P3-4 | P3 — gate hygiene (process, not code) | The app-suite glob was run **twice** during my window while `.platform-overlay` said `applied` and a build was running (`node --test …/*.test.mjs`, PID 9704 at 18:47:58, PID 20332 at 18:57:03). That is the state `tools/test/guard.mjs` refuses to test in; those captures cannot serve as the suite gate for this batch — or for any batch. | Discard those two runs; after the build finishes and `node tools/overlay.mjs restore` is confirmed, run the suite once and cite that run |

Nothing in P0/P1: I found no product defect in the change, no weakened assertion, and no way to get an
inverted sheet from the frozen bytes.

## 7. Verdict

The mechanism is proven from the device's own layout dump, not from the claim: the sheet's `SheetPage` reports
`#FFF1F3F5`, i.e. RGB-identical to `control_fill` (`#F1F3F5`), and HEAD painted the *selected* kind with exactly
that grey while the *unselected* kind got `surface` white **and** the brand-coloured label. The fix swaps the two
tiers only — I proved by token identity that `declaredKind`, `onSubmit`, `aboutToAppear`, the labels, the layout and
the written kind mapping are untouched — and it makes the selected face the only one that departs from the
sheet, mirroring what `Chats.ets` `KindSegment` does on its white page (both verified from dumps). The test is a
real relationship assertion (no colour literal, no tier literal, token table parsed from `ActionButton`), it is
independently red on `182e200` at exactly one case, green on the frozen bytes, and it adds 18 assertions while
deleting only the two literals that had frozen the defect. The compile gate is **not verified by me** (build in
flight, overlay applied, log 0 B at freeze), and the batch is **not frozen in the shared tree** — the reviewed
test blob was edited by another lane 13 minutes later, and staging the live file lands a red `CDU-06`. Freeze
the two blobs, then re-attest the compile gate and run the suite **after** the overlay is restored.

**freeze-with-fixes — P0 0 / P1 0 / P2 1 / P3 4**
