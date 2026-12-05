# What a "cloud chat / dots session" is — and whether the tablet can create one through git alone

Status: decision record opened in b39 (2026-12-03) and **rewritten to as-built by b40**
(`mod-chat-declaration`, same day): §3 is the shipped design, §6 records what shipped and was deleted,
§7 the accepted consequences. Scope: `packages/dsh-dots/src/chats/**`, the tablet's
`chat-declarations/**` + `chats/**` surfaces, and the DSH host's session API. Every claim below cites
the code that makes it true.

## 1. The verdict: case **(b)** — the repo copy is a *projection* of a desktop session

A session in this system is an object owned by the running DSH host. The repo holds a **derived,
read-only transcript** of it:

* The authoritative object is a host file: `<sessionsRoot>/<slug>/<sessionId>/session.v4.jsonl.zstd`
  — a **zstd-frame stream** whose header/events the plugin has to decode frame by frame
  (`packages/dsh-dots/src/chats/types.ts:1-8`, `LocalSessionInfo`, `ZstdFrameSplit` semantics), with
  `sessionsRoot = <home>/.dsh/sessions` (`src/chats/readSessions.ts:165-168`).
* The repo copy is produced from that file: "本机 zstd 会话 → 共享仓库里的明文
  `chats/<id>/{session.jsonl,meta.json}` + `chats/index.jsonl`" (`src/chats/exportChats.ts:2`), with
  `meta.json` carrying `sha256` over the exported plaintext as the change anchor
  (`exportChats.ts:379`, `:444-462`).
* `chats/index.jsonl` is a **display projection only** — fields `id,title,updatedAt,messageCount,sha256`
  (`exportChats.ts:57`, `ChatIndexEntry` in `types.ts`), written "只追加的展示投影".
* The session identity is minted by the host, not by a file: `SessionCommandController.create()` calls
  `this.agents.createSession({sessionId?, cwd, agentPreset, reusable})` and returns
  `created.agent.id` (installed core, `@deepseek-ai/dsh-api-session-controller/lib/index.js:724-770`);
  preset mounting and model selection happen inside that call (`composeAgent` → `presets.resolve` →
  `mount`, `lib/index.js:258-269`).
* The only creator on our side is the host call: `controller.create({ agentPreset: 'chat' })` in b35–b39
  (`src/chats/createChat.ts`, `hostSessionCreatorOf`, deleted by b40), and since b40
  `sessionController.create({ sessionId, agentPreset: presetOfKind(kind) })` in the adoption phase
  (`src/chats/adopt.ts`, `hostSessionAdopterOf`). The tablet has no DSH core, no session store
  and no session-log writer; it is an ArkUI-X app whose only transport is the git working copy.

So the tablet **cannot** produce a working session by writing files: it cannot mint the host-side
object, and a `chats/<id>/session.jsonl` written by the tablet would be plaintext that no host session
backs — the exporter would never regenerate it, `readSessions` would never list it, and "continue on
the PC" would have nothing to open.

**What the tablet *can* do through git alone: declare the session.** Since b40 the declaration is a
**file of its own** (`chat-declarations/<id>.json`, §3.1) — a first-class repo fact, committed by the
tablet's own sync cycle. It needs no permission, no round trip and no desktop involvement to be
*written*. (The first draft of this document put the declaration as one line inside
`chats/index.jsonl`; §3.3 records why that shape was dropped, with the proof that forced it.)

## 2. What minimal desktop participation remains

Exactly one thing: **materialisation**. The desktop must be **running and pull**; when it sees a
declaration it has no local session for, it creates that session (with the declared id when the API
accepts it: `sessionId` "with no stored Session becomes the new Session's identity",
`dsh-api-session-controller/README.md:50`), sets the title, and lets the normal exporter publish the
transcript.

Nothing is approved. No human clicks anything on the PC. There is no "pending" state that means "the
PC has not said yes yet", no 24 h deadline after which silence counts as a refusal, and no cap that
reads as a quota on asking.

## 3. What shipped (b40 / `mod-chat-declaration`): one fact, one file

This section is the **as-built** design, not a proposal. The first draft of it said the tablet appends
one declaration *line* to `chats/index.jsonl`; b40 does **not** do that (§3.3), and every statement
below is checkable against code named in it.

### 3.1 The fact

```
<repo>/chat-declarations/<id>.json
{"id":"tab-0123456789abcdef","title":"周报提纲","kind":"chat","createdAt":1796296628993,"origin":"tablet","messageCount":0,"sha256":""}\n
```

* `id` = `^tab-[0-9a-f]{16}$` and equals the file's basename; the `tab-` namespace is a security
  boundary: the id is both a host session identity (`create({sessionId})`) and a repo path component.
  Uppercase hex, 15/17 hex, `../x`, `session-…` are refused before any host call
  (`packages/dsh-dots/src/chats/declarations.ts:40,65,95`; the tablet's twin is
  `apps/arkui-schedule/entry/src/main/ets/model/chatDeclaration.ts:46,168`).
* **The bytes are the contract**: exactly one line plus one `\n`, compact `JSON.stringify`, key order
  `id,title,kind,createdAt,origin,messageCount,sha256` (`declarations.ts:191-201`,
  `buildDeclarationText` on the tablet; both sides have byte-fixed tests).
* `kind ∈ {'chat','dots'}` is a **two-value whitelist**. The tablet can never name a preset, a cwd, a
  path, a workspace or a `deviceId`; the desktop owns the mapping through the single function
  `presetOfKind()` (`declarations.ts:78`).
* `origin` is the literal `'tablet'`; `messageCount` is the literal `0`; `sha256` is the literal `''`
  (the declaration is not a transcript).
* **Parse is fail-closed and stricter than the writer**: exactly those seven keys — an extra key is a
  channel for smuggling data into a shared, plaintext, permanent repo — plus the value rules and the id
  namespace; anything else is `null`, the file is ignored and counted (`E_DECLARATION_INVALID`).
* **One writer**: the tablet (`services/chatDeclarationStore.ets`) is the only writer of this
  directory; the plugin's adoption phase writes **zero files** (`adopt.ts` has no write API at all).
  A write is tmp → read-back → rename → final read-back, so `ok:true` means the bytes on disk are the
  declaration; a failure leaves no half-written file behind.

### 3.2 Adoption (plugin cycle phase 1.4)

For every parseable declaration the plugin (`packages/dsh-dots/src/chats/adopt.ts`, wired as phase 1.4
in `src/sync/cycle.ts:1844-1857`) does, in this order:

1. **Skip** if the id already has a local session *or* is already published (`chats/index.jsonl` has a
   line for it, or `chats/<id>/session.jsonl` exists) — a published fact must not be overwritten by an
   empty transcript.
2. Otherwise `create({sessionId: id, agentPreset: presetOfKind(kind)})`. No `cwd`, no `workspaceId`, no
   other field.
3. Verify the **returned** id equals the declared id; if not, do not rename and report
   `E_SESSION_ID_TAKEN` (the declaration stays unfulfilled rather than attaching to the wrong session).
4. If the response reports `agentPreset` and it differs from `presetOfKind(kind)`, do not rename and
   report `E_SESSION_PRESET_MISMATCH`.
5. `rename({sessionId, title})`; a failed rename is not a failed adoption, only `E_TITLE_NOT_APPLIED`.

Position is a hard constraint: after pull / at most one fast-forward, **before** the export phase, and
before the single `commitAll`/`push` — so a session created in this cycle can be exported by the same
cycle, and there is still exactly one commit path.

Idempotency is by construction, three independent mechanisms: (1) our own local-session/published
check; (2) the host reuses a blank named session (`dsh-api-session-controller/README.md:50`; the full
conditions are *blank* + *same cwd* + not written by another owner — we pass no `cwd`, so the reuse
happens on the host's default directory); (3) the returned-id check refuses to touch a session that is
not the declared one. A per-id failure latch (in memory only, keyed by id, cleared by a restart) stops
a permanently failing declaration from hitting the host every cycle. There is no per-cycle quota.

### 3.3 Why its own file, and not a line inside `chats/index.jsonl`

The decision is unchanged, the first proof was wrong, and the corrected one is stronger. A shared
append-only file can be neither **protected** nor **unprotected**:

* `protectPathsFromJson` **deliberately does not protect** `chats/index.jsonl`
  (`apps/…/rawfile/git/git-bridge.js:764-775`, with the reason in the comment: the file has no union,
  so "protecting" it makes the next commit push the desktop's stale bytes back). Consequence of the
  literal §3 shape: when the desktop advanced the index, the file is in the fast-forward checkout list,
  so the tablet's own **uncommitted** declaration line is silently reverted to the remote bytes before
  the cycle can commit it — and nothing replays it, because there is no outbox intent for it (the
  FF-12 class, `fastForwardWorktree.test.mjs:364-380`). Protecting it instead would commit stale
  desktop bytes and lose the union the other way.
* The file has a **whole-cycle schema gate**: `isValidChatIndexLine` accepts a normal line only with
  exactly `id,title,updatedAt,messageCount,sha256` (plus the `op` escape hatch), and any other
  non-empty line makes `writeChatExportPayloads` return `index-schema-rejected`, which
  `cycle.ts` turns into `failure('E_CHAT_EXPORT')` — documented as "typed terminal state, zero commit,
  zero push". That stops the **whole** cycle, timeline included. (Caveat, verified in review: the gate
  returns early when the cycle has no export candidate, so it is "every cycle with something to
  publish".)
* A declaration is **not an export**: `readChatIndex().exported` / `chatExportStatus` mean "a
  transcript exists in the repo". Declaration lines inside that file would make the ledger claim
  transcripts that do not exist.

What the shipped bridge protects instead is the declaration file itself:
`chat-declarations/tab-<16 lowercase hex>.json` is in `protectPathsFromJson` (`git-bridge.js:780-799`)
and in the `addCommit` whitelist (`:2857-2872`), so a tablet's uncommitted declaration survives the
fast-forward worktree alignment and is committed by the same cycle. The plugin's `isConfinedSyncPath`
does **not** gain a declaration exception: the plugin never writes that path, and a tablet commit
carries no v2 trailer, so it can never be judged "ours" (`cycle.ts:313-325`).

### 3.4 What survives from the first draft unchanged

No verdict file, no TTL, no `expired` branch, no per-cycle cap; adoption by `sessionId`; the two-value
`kind` whitelist with the desktop owning `kind → preset`; the tablet's row appears as soon as the
tablet has written the declaration; and dots becomes possible for the same reason chats are, because
the declaration carries `kind`.

## 4. Why not "just write the session from the tablet"

Because a session is not a file we own. Its identity, preset mount, model selection and log belong to
the host process (`lib/index.js:724-770`); the repo file is a lossy projection regenerated from that
log (`exportChats.ts:379/:444-462`). Any tablet-authored `session.jsonl` would be a second, competing
truth for the same id — exactly the "one writer per file, one truth per fact" boundary the whole sync
design is built on.

## 5. Consequences carried over from b39 (and what changed in b40)

* D-1 (the tablet must see what it pulled) is required by both cases and stays; b39's worktree/index
  alignment is what makes the later declaration files visible to the tablet.
* D-2 (a typed cause for everything that can still fail) stayed as a requirement, but its carrier
  changed: with no verdict file the cause cannot travel back to the tablet. It is now a frozen code in
  the **desktop panel line** and in `state.json` (§6.4, §7.1).
* D-3 (honest line when the local copy has not caught up) stays, now expressed by the declaration row's
  own sentence and by `ChatDetail`'s "not synced yet" state (`DECLARED_DETAIL`).
* The **copy/semantics** half of the consent removal shipped in b39: the pending line stopped
  describing a request and started describing a declaration, and the 24 h "no answer" state stopped
  meaning "denied". The protocol half is no longer a future module — it **shipped in b40** (§6); this
  document no longer holds a "should move to" design. (The b39 wording itself was superseded by b46,
  which rewrote the row/toast copy with the protocol unchanged — §6.4 carries the sentence now rendered.)

## 6. What shipped in b40

b40 replaced the request/ack handshake with the declaration channel. This is the one design in the
repo; §3 is its as-built spec.

### 6.1 The fact

`chat-declarations/<id>.json`, one line + LF, seven fixed keys, `kind ∈ {chat,dots}`, one writer (the
tablet), zero writes by the plugin. Bytes and parse rules: §3.1.

### 6.2 The adoption

Plugin cycle phase 1.4 (after pull/fast-forward, before the export phase, before the single
commit/push): skip when the id is already local or already published, otherwise
`create({sessionId: id, agentPreset: presetOfKind(kind)})`, verify the returned id (and the reported
preset when there is one), then `rename`. Idempotent by three independent mechanisms, with a per-id
in-memory failure latch and no per-cycle quota: §3.2. The phase writes no files — there is no verdict
file, no ack, no TTL, no cap.

### 6.3 What was deleted

* Plugin: `src/chats/requests.ts`, `src/chats/createChat.ts` (+ committed `dist/` twins), the
  `chatCreate` cycle port/result field, `isConfinedChatAckPath` and the ack branch of
  `isConfinedSyncPath`, `chat-requests/**` anywhere, `MAX_REQUESTS_PER_CYCLE`, the `expired` state and
  branch, the `ShowHead`-based ack re-read, the per-cycle request cap, `REQUEST_TTL_MS`.
* Tablet: `model/chatRequest.ts`, `model/chatAckRead.ts`, `services/chatRequestStore.ets`, the
  `ChatPendingList` block, the cancel/withdraw affordance, the `expired`/`pending`/`created`/`failed`
  views, and every `chat-requests/**` upload exception.
* Legacy `chat-requests/**` files in Git history are **not migrated and not rewritten**; both ends
  simply ignore them from now on. (The only known real row in history was a `failed` verdict, not a
  pending request — so nothing is stranded.)

### 6.4 The tablet / desktop split

* **Tablet (what the user does):** open the sheet, type a title, choose `纯云端对话` / `dots 对话`
  (default = the segment the sheet was opened from), confirm. The store writes the declaration under
  the same commit lock `hideChat` uses, single-flight (a double tap cannot mint two ids), and kicks the
  **existing** background sync cycle — no new button, no new trigger. The list then merges
  `chat-declarations/*.json` beside `chats/index.jsonl`: an exported entry always wins, a declared row
  carries its derived preset so `filterChatPreset` keeps it, and its detail text is the b46 sentence
  verbatim `已创建；内容会随后台同步到达` — it states what the tablet did plus that the content arrives
  with the background sync, and names no desktop approver (b46 rewrote the row/toast copy; protocol
  unchanged). `ChatDetail` renders an honest "not synced yet" state and offers no input for such a row.
* **Desktop (what the user can see when it fails):** the panel renders one line per failing code
  (`<frozen sentence>（<code>）`, `src/client.js` `chatAdoptLinesOf`), and the same code→count map is
  persisted in `state.json`, so a failure is diagnosable after the fact. **The tablet cannot see any of
  this** — that is the deliberate cost of "no verdict file" (§7.1).

## 7. Accepted consequences and open boundaries

1. **A permanently failing declaration leaves a tablet row with no transcript.** The row keeps saying
   `已创建；内容会随后台同步到达` (b46 rewrote the row/toast copy; protocol unchanged); the typed cause
   exists only on the desktop panel and in `state.json` (frozen codes, one line per code). The tablet has
   no way to distinguish "the desktop has not synced yet" from "the desktop refused this id".
2. **A second desktop adopting the same id is out of scope.** Two desktops sharing the repo would both
   see the declaration; the plugin's local-session check is per machine. Nothing in b40 coordinates two
   desktops, and the design does not claim it does.
3. **Declarations are pruned once the transcript is published.** `services/declarationJournalStore
   .reconcile()` deletes the repo declaration file (and its local journal entry) as soon as
   `chats/<id>/meta.json` exists; the plugin also skips published ids, so pruning is hygiene, not
   correctness. The journal itself lives in `<filesDir>/chat-declarations-pending.json`, **outside** the
   git worktree, so a rejected push + `resetHardOrigin` cannot erase the fact. Reconcile is called at the
   start of the v2 cycle (`services/syncProtocolStore.ets:300-304`, `reconcileDeclarationJournal()`),
   before the dirty-path read/add, and its failure never blocks the cycle. Whether that path has run on a
   real device is `unverified`.
4. **Legacy `chat-requests/**` is untouched.** No deletion script, no rewrite, no migration; the files
   stay in history and both ends ignore them. A reader who finds one should treat it as an artefact of
   b35–b39, not as a live protocol.
5. **The failure codes are the only diagnostic surface.** They are frozen strings
   (`E_SESSION_PRESET_UNKNOWN`, `E_SESSION_PRESET_INVALID`, `E_SESSION_PRESET_MISMATCH`,
   `E_SESSION_HOST_INTERNAL`, `E_SESSION_ID_UNUSABLE`, `E_SESSION_ID_CONFLICT`, `E_SESSION_ID_TAKEN`,
   `E_SESSION_CREATE_FAILED`, `E_HOST_UNAVAILABLE`, `E_DECLARATION_INVALID`, plus the non-fatal note
   `E_TITLE_NOT_APPLIED`); host text, paths and tokens never reach a line. Catalogue with visibility and
   severity: `docs/FAILURE-MODES.md` §11.
6. **A started adopted session that the local scan misses can still publish an empty chat.**
   `hasLocalSession` scans `<sessionsRoot>/<slug>/<id>/session.v4.jsonl.zstd` and a per-directory `stat`
   error is swallowed (`readSessions.ts:198-204`); if that makes the scan miss a session that has already
   started, adoption calls `create({sessionId})`, the host refuses to reuse a started session and mints a
   fresh `session-<uuid>`, and the id check (`adopt.ts:336`) still refuses to rename — so no declared title
   ever lands on the wrong session. The cost of that refusal is that the minted blank session is a real
   local session and the exporter publishes it as an untitled, empty chat, and the panel line does not name
   it. Registered boundary, not a fix.
