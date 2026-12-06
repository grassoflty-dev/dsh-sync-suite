# b47 review — chat/dots conversation page aligned to the DeepSeek chat demo

> **SUPERSEDED (2026-12-06, b48C):** the user corrected this batch's product premise. **The remote entry was never
> dots-only**: both cloud and dots conversations converse with the remote DSH; what dots holds extra is a
> **per-target-instance remote-control tool grant** (a real permission in the grant table, not a UI assignment).
> b48C therefore deletes `remoteEntryVisible()` and keys the exit on a normalised remote target
> (`model/remoteCapability.ts` → `remoteGateStateOf().converse`). The findings below stay as the historical record
> of what was reviewed at the time; only the three dots-only statements marked `[b48C]` are corrected in place.
> `docs/REVIEW-b47-merged.md` / `-r2.md` carry the same banner.

> **CORRECTION (2026-12-05 20:xx, after Lead challenge):** an earlier version of this header claimed that this
> Designer session exposes **no** `subagent`/`workflow` tool and invoked the runtime-block exception. **That claim was
> false and is withdrawn.** The tool inventory does include `subagent`, `subagent_fork`, `workflow`, `list_agents`,
> `send_message` and `wait_agent`; the sibling lanes at the same level dispatched executors with them. The correct
> statement is: the work below was executed by the Designer **before the role consolidation**, when the Designer was
> still a lane and (wrongly) did not dispatch; it was not a runtime block. An independent review of the merged tree
> has now been dispatched (`docs/REVIEW-b47-merged.md`); this file remains the **author's self-review** and must not
> be read as a freeze. The b27 precedent below is recorded history, **not** a justification for this batch.
>
> Original (now partly void) note: this file was written by the author of the diff. No independent reviewer had been
> dispatched for b47 at the time of writing. `项目理解.md` §3 "b27 update" describes a historical runtime block
> (provider model removed) that does **not** apply here.

Scope: the b47 diff only — `model/chatConversation.ts` (new), `pages/ChatDetail.ets`, `services/chatStore.ets`
(`loadChat` → `preset`, new `declarationPresetOf`), `model/chatList.ts` (`declaredPresetOf`),
`tools/test/chatDemoAlign.test.mjs` (new), `docs/CHAT-DEMO-INTEGRATION.md` §9, `docs/CHAT-SEND-PATH.md` (new).
Excluded: b45 (`ChatCreateSheet.ets`) and b46 (copy) — they have their own independent reviews.

## 1. Requirement audit (user's five sentences)

| Requirement | Verdict |
| --- | --- |
| "list you can create from" | present before this batch (`新建云端对话` + declaration) and unchanged; the demo's one-tap "empty conversation then type" is **not** reachable without a send path (design §2 of `CHAT-SEND-PATH.md`) |
| "conversation view with messages" | **yes** — demo-shaped rows, open-at-latest, tool rows kept as one grey monospace line |
| "a way to write" | **no** — deliberately not faked. `chatDemoAlign.test.mjs` CDA-10 pins the absence of typing/streaming imitation; CDA-07 pins no input field and no `发送` in code |
| "dots adds remote control" | **yes** — `ContinueOnPc` renders only when the projected kind is `dots` (CDA-06); cloud gets a factual line instead |
| "chats must not gain it" | yes in the code path; **but** see P2-1: the pre-existing exit was *removed* from cloud, which is a behaviour change, not just "not added" |

## 2. Findings

**P1-1 (accepted, disclosed) — no independent review.** Covered by the header. Consequence: `docs/VERIFICATION.md`
§15.32 says `self-review`; the merged tree is not frozen.

**P2-1 (product decision, registered) — cloud sessions lose `在电脑上继续`.** Before b47, every `ChatDetail` rendered it.
The user's model ("dots is the one with remote control") is implemented literally, so a cloud session now has no exit
except "back". Pinned assertions (`bBatch.test.mjs` E1/E2, `chatDeclarationUi` CDU-08, `cloudCopyParity`) still pass
because they assert the *source strings*, which are kept (only the render condition changed) — no assertion was
weakened. If the product disagrees, the flip is `remoteEntryVisible()` returning true for both kinds (one line), and
the doc sentence in `CHAT-APP.md` §5 goes back.
**[b48C] The product did disagree, and the flip is done:** the exit is now keyed on a normalised remote target
(`remoteGateStateOf().converse.visible`), so both kinds render `ContinueOnPc` when a target exists and neither does
when there is none — `remoteEntryVisible()` is deleted rather than flipped. This P2-1 is therefore **closed by the
user's correction**, not fixed inside b47.

**P2-2 (accepted) — a genuine load failure on a dots session hides the remote exit too.** `kindResolved` is only set
when the kind is known (`loadChat` success, or a readable declaration). On an IO error the bottom renders nothing.
That is the fail-closed direction (never show a remote capability on a guess); the cost is no escape hatch on an
error page. Registered, not fixed. **[b48C] After b48C the fail-closed cost is narrower** — the exit no longer
depends on the kind resolving, only on the target; the bottom block is still gated by `kindResolved`, so the
statement stands for the *target* case, not for a dots-only capability.

**P2-3 (accepted, cosmetic) — `scrollToLatest` schedules a second scroll at +80 ms.** A user who starts scrolling
within that window gets pulled to the bottom. A single-shot `onAreaChange` trigger would remove the race; not worth a
build this batch.

**P3-1 — `subtitle` is `只读` for one frame before the kind resolves.** Harmless (PageLayout renders it), but the
initial value could be `subtitleOf('cloud','')`.

**P3-2 — the top `ReadOnlyNotice` literal and `READ_ONLY_TAG` both say `只读`.** Two spellings of one concept; the top
notice is pinned by the product rule (keep) so the model constant only serves the subtitle.

**P3-3 — `declarationPresetOf` runs synchronously on the UI thread** reading 0–2 small files; bounded, but it is a
file read inside an `@Builder`-adjacent code path (called from `load()`), not an `async` call.

**P3-4 — `docs/CHAT-APP.md` §5 is updated by b46's docs lane, not this diff.** The delta was handed over verbatim; if
that edit was dropped, §5 would still imply the exit exists for every session.

## 3. What was verified, and how

- App suite on the merged tree: **3,694 / 3,694 pass / 0 fail / 0 skip**, exit 0 (`.tmp/b47/app-suite-final.out`);
  targeted `chatDemoAlign.test.mjs` 11/11; `chatHideWriteScope` (WS-09/WS-21) green after the `row.kind` refactor.
- `validate-app` 8/8 (70/679/936/12/2); `tsc` exit 0.
- Rule 9: `build-20261205-191013.log` (mtime 19:25:03 > newest source 19:14:10): `CompileArkTS after 7 min 31 s`,
  `UP-TO-DATE … CompileArkTS` 0, `\bERROR\b` 0, `BUILD SUCCESSFUL`; HAP 6,217,975 B, `modules.abc` carries the new
  slot sentence exactly once.
- Red proof: **12/12 shape assertions red** against HEAD's `ChatDetail.ets`/`chatStore.ets`, regenerated through `git show 182e200:` after the merged reviewer showed the first artefact was unreadable (UTF-16LE inputs read as UTF-8: vacuous)
  (`.tmp/b47/red-proof.out`).
- Assertions: **+74, all in the new test file** (the first draft said 61; the merged reviewer recounted 70; the P2-2/P3-10 fixes added 4 more pins); existing test files untouched by this batch
  (strengthened 0 / equivalent 0 / weakened 0 / deleted 0).

## 4. Independent review outcome (added 20:2x)

`docs/REVIEW-b47-merged.md` (independent, `planner-b47/review-b47-merged`, route `dsh-opencode-go`/`deepseek-v4.1-flash`/high): **`freeze-with-fixes — P0 0 / P1 0 / P2 4 / P3 11`**. It confirmed the retarget audit (weakened 0 / deleted 0), the then-current dots-only gate (**[b48C] overturned by the user's correction; see the banner**), the fail-closed cloud default, `declarationPresetOf`'s `tab-` gate and that `loadChat`'s `preset` costs no extra read. M3 fixes applied after it: **P2-2** (the bottom slot now renders only when a readable message exists — the note no longer claims "here are the synced records" in the declared-pending/empty states), **P3-10** (kind state reset at the start of every `load()`, so a failed retry cannot keep the entry that was then dots-only), **P3-5/P3-6** (comments and a joined `try`). Open by decision: **P2-1** (`已创建` tense, a b46-module copy decision; `已在本机创建` remains the registered alternative), and P3-7/8/9/11 (comment/doc-level; numeric ones corrected).

## 5. Not verified

Device rendering (bubbles at 16 fp, ×1.5 font, landscape, first-frame scroll on a long transcript), dark mode, and
the actual `declarationPresetOf` path on a real declared row: **no install, no `uitest`, no test session created**.
