# What a "cloud chat / dots session" is — and whether the tablet can create one through git alone

Status: decision record for b39 (2026-12-03). Scope: `packages/dsh-dots/src/chats/**`, the tablet's
`chats/**` read/write surface, and the DSH host's session API. Every claim below cites the code that
makes it true.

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
* The only creator on our side is the host call: `controller.create({ agentPreset: 'chat' })`
  (`src/chats/createChat.ts`, `hostSessionCreatorOf`). The tablet has no DSH core, no session store
  and no session-log writer; it is an ArkUI-X app whose only transport is the git working copy.

So the tablet **cannot** produce a working session by writing files: it cannot mint the host-side
object, and a `chats/<id>/session.jsonl` written by the tablet would be plaintext that no host session
backs — the exporter would never regenerate it, `readSessions` would never list it, and "continue on
the PC" would have nothing to open.

**What the tablet *can* do through git alone: declare the session.** The declaration is an index line
(`id`, `title`, `kind`, `createdAt`) — a first-class repo fact, committed by the tablet's own sync
cycle. It needs no permission, no round trip and no desktop involvement to be *written*.

## 2. What minimal desktop participation remains

Exactly one thing: **materialisation**. The desktop must be **running and pull**; when it sees a
declaration it has no local session for, it creates that session (with the declared id when the API
accepts it: `sessionId` "with no stored Session becomes the new Session's identity",
`dsh-api-session-controller/README.md:50`), sets the title, and lets the normal exporter publish the
transcript.

Nothing is approved. No human clicks anything on the PC. There is no "pending" state that means "the
PC has not said yes yet", no 24 h deadline after which silence counts as a refusal, and no cap that
reads as a quota on asking.

## 3. The shape this batch should move to (follow-up module, `mod-chat-declaration`)

1. **One fact, one file.** Replace `chat-requests/cr-*.json` (intent) + `cr-*.ack.json` (verdict) with
   a single append-only declaration line in `chats/index.jsonl`:
   `{id, title, kind, createdAt, origin:'tablet', messageCount:0, sha256:''}`.
   `kind ∈ {chat, dots}` is a **two-value whitelist**, so the tablet names the *mode* it wants without
   being able to name an arbitrary preset — the existing "the request never carries a preset" red line
   is preserved in substance (the desktop still owns the mapping kind → preset).
2. **Adoption, not authorisation.** The plugin's cycle replaces phase 1.4 with: for every declaration
   with no local session, `create({sessionId: declared.id, agentPreset: presetOf(kind)})` + `rename`.
   Idempotent by construction: a retry reuses the same blank session instead of creating a second one.
3. **No verdict file.** Delete `.ack.json`, the 24 h TTL, the `expired` state and the per-cycle
   request cap. Nothing on the tablet may render "waiting for the PC to process"; the honest line is
   "declared in the repo; the PC adopts it on its next sync".
4. **The tablet's row appears immediately** because the tablet wrote the declaration; the transcript
   arrives later with the export (read path unchanged, and D-1's worktree/index fix is what makes the
   later `.ack`-free files visible).
5. Dots becomes possible for the same reason chats are: the declaration carries `kind`.

## 4. Why not "just write the session from the tablet"

Because a session is not a file we own. Its identity, preset mount, model selection and log belong to
the host process (`lib/index.js:724-770`); the repo file is a lossy projection regenerated from that
log (`exportChats.ts:379/:444-462`). Any tablet-authored `session.jsonl` would be a second, competing
truth for the same id — exactly the "one writer per file, one truth per fact" boundary the whole sync
design is built on.

## 5. Consequences for b39 (what stays valid tonight)

* D-1 (the tablet must see what it pulled) is required by both cases and stays.
* D-2 (typed cause in the ack) still matters for everything that can still fail: request invalid, host
  unavailable, preset missing, host internal, unusable id.
* D-3 (honest line when the local copy has not caught up) stays.
* The **copy/semantics** half of the consent removal can ship in b39 without the protocol change: the
  pending line stops describing a request and starts describing a declaration, and the 24 h "no
  answer" state stops meaning "denied". The protocol change (index-line declarations + adoption) is a
  separate module, and it deletes the very code this batch is making diagnosable — it must not be
  rushed into the same frozen tree.
