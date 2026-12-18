# 平板的「写」通道：把消息送进会话（b47 设计记录；**已交付**：纯模型 b49、投递 b50、输入区 b52）

> 状态：本文是 b47 的设计记录，§1–§5 的设计正文保留原样（只在 §3 的平板动作行与 §4 的残余窗口段各补了一句落地更正：
> 发送只由按钮触发、P3-1s 已在 b52 收口；**2026-12-06 文档修复轮**再补三处：P3-1 的「不阻断」真实成本、§5 的「失败只有一处」已过期、
> §6 第 4 项的回车决定记「Lead 批准」而不是「用户批准」）。**交付状态以本块为准（2026-12-06 更新）**：
> - **已提交**：第 2 项纯模型 + 两条上传白名单（b49 `e247e5f`）、第 3 项阶段 1.45 投递（b50 `45c7b20`）；
> - **已提交（b52 `4a4423d`）**：第 4 项**输入区本身**——平板第一次能写会话，但**只对 `tab-` 会话**，
>   而且写下去的只是「共享仓库里的一个文件」：**没有回执、没有送达状态、没有流式**。见 §5 与 §6 第 4 项。
> - **仍未做**：可选的回执模块（§5 末段，`mod-chat-prompt-ack`）与**两项宿主测量**（§6 第 6 项，`unverified`）。
> - **已交付（b64）**：回执通道——电脑（插件）成为 `chat-acks/` 的唯一写者，平板凭 ack 显示「已送达」标签、pending 按「既未进转录也未经 ack」清点（§5 更新段；§3「零仓库写入」行与 §6 第 5 项的可选回执自此交付，不再是「仍未做」；两项宿主测量仍 `unverified`）。
> 证据：`docs/MODULES.md` §7.34 / §7.35 / §7.37 / §7.38 / §7.42 与 `docs/VERIFICATION.md` §15.36 / §15.37 / §15.39 / §15.41
> （§7.42 / §15.41 = b55：工具掩码改为挂在 chat preset 自己的 scope 上，切换 / 热复用因此也覆盖）。
> 评审：`docs/REVIEW-b52.md`（独立只读，r1 **`freeze-with-fixes — P0 0 / P1 0 / P2 1 / P3 5`**，六项已在修复轮关闭；
> 第二名独立评审 r2 最终判定 **`freeze — P0 0 / P1 0 / P2 0 / P3 0`**）。
> 本文说明为什么不能在这一批里做成、通道的精确形状、谁写什么、幂等与顺序、失败怎么浮出，
> 以及下一批必须先建什么。参考物：`deepseek-ai/chat-demo` 的输入区（见
> `docs/CHAT-DEMO-INTEGRATION.md` §9）；既有同构机制：会话声明（`docs/CHAT-DECLARATION.md` §3）
> 与插件里已经存在的 prompt 账本（`packages/dsh-dots/src/remote/promptLedger.ts`、
> `src/remote/sessionPrompt.ts`）。
> 行号与文件名以本批工作树为准；`unverified` = 本文没有跑过的。

## 1. 结论先行

**用户要的「像 demo 一样能写」= 平板把一条消息送进一个电脑上真实存在的 DSH 会话，并看见它出现在
转录里。** 这件事的诚实架构只有一条：**平板把意图写进共享仓库，电脑在自己的周期里把它投递给会话，
再由既有导出器把转录发布回来。** 没有第二条路可走：

1. 平板没有 DSH 核心、没有会话日志写者（`docs/CHAT-DECLARATION.md` §1/§4），自己写
   `chats/<id>/session.jsonl` 会造出「没有宿主对象背书」的第二条真相；
2. 平板不能直连宿主的 `sessionController.prompt`（那是进程内对象）；
3. 远程 RPC 路（`POST /dsh-dots/rpc` 的 `session.prompt`）要求一个 HTTPS 监听器 + 通道验证标记 +
   per-instance grant + lease + head 锚（`src/remote/sessionPrompt.ts:348-448`）——它解决的是
   「跨机控制」而不是「同一个人在两台自己的设备上继续同一条会话」，而且**远程工作已被用户暂停**
   （`项目理解.md` §4.0f 开头的范围说明）。不要为了这条需求把它重新拉起来。

**本批不实现的三个理由是硬性的，不是工作量问题：**

- **安全前提**：`chat` preset 的工具隔离（`deny = 已注册工具 − 白名单`，白名单只有
  `ask_user_question` / `todo_write`，`src/chatPreset/allow.ts:30`——它是**权限上限**，不是「这两个工具会挂上」；
  chat preset 不挂任何 `tool-*`，所以一条**正确隔离**的 chat 会话，其 persisted `request/header` 的工具列表
  **今天就是空的**）曾经**没有接线**；b48B 接了事件层，**b55 起形状是两层**：
  **主路径**是 chat preset **自己 scope** 上的 `tools.restrict({ deny })` 掩码（`src/chatPreset/guard.ts` 的
  `installChatToolPresetMask`，由 `cordis.patch.yml` 的 `chat-tool-guard` 行装配），视图沿整条 scope 链求交 ⇒
  绑定该 preset 的每个 agent（新建 / 冷恢复 / **切 preset** / 热复用）在**视图求值时**都被遮蔽，晚注册的全局工具
  由同一行的 `tools/change` 闸门按单调 delta 补进 deny；**兜底**是同一条里的 `agent/created` 监听器，在会话
  **自己的 agent scope** 上再反算一遍 deny 并断言可见集，失败不吞。
  **它的生效需要一次重启，而那次重启已经发生**：用户于 **2026-12-07 18:24:32** 自己重启 DSH（主进程 pid 16012、dsh-dots 宿主半进程
  pid 21368），`~/.dsh/dots/host-load.json` 的 `distBuiltAt` = 2026-12-06 21:29:53 +08:00（**这份 JSON 是 2026-12-07 18:57 捕获的快照**；该文件每次 dsh-dots 激活都会重写，`src/sync/hostLoad.ts:35-42`，同一 pid 在 19:16:45 已被重新落戳 ⇒ 这两个时间只描述那次激活，加载字节以 lane-F 的 `dist-build1/2.sha256.txt` 台账 + 18:27 的 pre==build1==build2 对等 + lane-h 的台账 / 新构建对拍为准）⇒ 这一次加载的就是 b55 的
  `dist`（工作树 `dist` 与那份加载字节、与当前 `src` 的新构建逐字节相同，85/85 文件）；**唯一授权的一次探针（2026-12-07 19:30–19:35）已跑：路径 (b) 切 preset 真机 PASS**（GUI 新会话 → preset chip → Chat → 一句话 → Enter，`request/header` 里**没有 `tools` 键**（0 个工具）、模型恰好只答 `NONE`），
  但 (a) 直接铸造 / (c) 冷恢复 / 类型化拒绝仍未探针 ⇒ 那几条仍 `unverified`，「已加载」不等于「全部路径已验证隔离」。装配 / 隔离失败时按 fail-closed
  让 chat 会话**根本建不起来**——一旦平板能发 prompt，电脑上的 agent
  就会带着这段由平板写下的自然语言跑，所以 `docs/CHAT-APP.md` §9.4 与 `docs/CHAT-SYNC.md` 的隔离边界仍是发送的
  前置条件；差别只是它现在有了生产调用路径（`mod-plugin-chat-tool-isolation` b48B + `mod-plugin-chat-scope-mask`
  b55，`docs/MODULES.md` §7.33 / §7.42、`docs/VERIFICATION.md` §15.34 / §15.41）。
- **单写者规则会被绕过**：`docs/CHAT-SYNC.md` §1/§5 规定同一会话同一时刻只有一个写者。
  仓库投递发生在**电脑进程内**，于是「电脑上正开着这条会话的人」与「平板排队进来的 prompt」
  会同时写同一条会话。今天没有任何租约关系能表达「这条会话正被人用着」（`promptGate` 的
  lease 只存在于远程 RPC 账本里，不在同步周期里）。
- **真相回不来**：投递失败只能写在电脑的面板与 `state.json`（与会话采纳同一条代价，
  `docs/CHAT-DECLARATION.md` §7.1）。一条消息发出去、没送进会话，用户却以为发了——这是
  「静默失败」，比没有输入框严重得多。要做，得先有回执或可证明的判据（§5）。

**所以本批交付的是：设计 + 一句诚实的底部说明**（`model/chatConversation.READ_ONLY_SLOT_NOTE`：
内容是电脑上的 DSH 写的，本页显示同步过来的记录）。**不是**灰掉的输入框、不是点了没反应的
发送键、也不是打字机动画。

## 2. 文件形状：一个事实、一个文件、一个写者

```
<repo>/chat-prompts/<sessionId>/<promptId>.json     ← 只由平板写；电脑只读、零写入
{"id":"tp-0123456789abcdef","sessionId":"tab-0123456789abcdef","text":"把周报提纲补成三段","createdAt":1796296628993,"origin":"tablet"}\n
```

- `promptId` = `^tp-[0-9a-f]{16}$`，**必须等于文件名**；`tp-` 与 `tab-` 一样是命名空间边界：
  id 同时是宿主 `requestId`（幂等键）与仓库路径分量。大写十六进制、15/17 位、`../x`、空段一律在
  **任何宿主调用之前**拒绝。
- `sessionId` = 目标会话 id；**v1 只接受 `^tab-[0-9a-f]{16}$`**（即平板自己声明、电脑采纳出来的
  会话）。理由：`tab-` 前缀已经把「平板发起的会话」与「电脑上人建的会话」分开，v1 不需要凭空
  发明一套「这条会话现在没有人在用」的判据。给电脑上人建的会话写消息，需要 §1 里的租约语义，
  属下一阶段。
- `text`：trim 后 1..4000 字符，允许换行，拒绝 NUL；**逐字**投递，不做 Markdown 改写、不加前缀、
  不拼接作者名（会话自己的转录会记角色）。上限与拒绝理由在纯模型里一处定义（平板侧与插件侧
  各一份字节级测试）。
- `createdAt`：整数毫秒、> 0，**排序键**。
- `origin`：逐字 `tablet`。
- **解析比写入更严（fail-closed）**：恰好五个键，多一个键也拒（多余字段是把数据偷带进共享明文
  仓库的通道）；任何一条不满足 ⇒ 忽略并计数 `E_PROMPT_INVALID`，绝不「尽力投递」。
- 为什么不是往 `chats/<id>/session.jsonl` 追加一行：那个文件是导出器的投影，写完会被下一次导出
  覆盖，而且平板写它就等于自己伪造转录（§1 第 1 条）。为什么不是往 `chats/index.jsonl` 追一行：
  同一个理由已经在 `docs/CHAT-DECLARATION.md` §3.3 用两个红证钉死（保护/不保护都不成立 + 整轮
  schema 门禁）。**新目录、新文件、唯一写者**是这批代码里唯一被证明能活过快进工作树对齐的形状
  （`git-bridge.js` 的 `protectPathsFromJson` 与 `addCommit` 白名单各加一条字面量即可，
  与 `chat-declarations/tab-<16hex>.json` 同一处两行）。

## 3. 谁写什么、什么时候

| 端 | 动作 | 强制点 |
| --- | --- | --- |
| 平板 | 用户在会话页输入 → 点「发送」按钮 → `chatPromptStore.send(sessionId, text)`（设计稿里叫 `promptStore`，b52 落地名见 `services/chatPromptStore.ets`）：单飞 → 校验 → 铸 `tp-<16hex>`（不撞名，最多 3 次）→ 取**与 `hideChat` / `declare` 同一把**提交锁 → 写 `<path>.tmp-<id>` → 回读 → rename → **终态回读** → 记本机日志 → 触发既有周期 | 成功的判据是「磁盘上的字节与这条 prompt 逐字一致」；任何一步失败都删自己的 tmp、正式文件一个字节不动，返回一条 typed 失败句。**气泡显示的就是真正写下去的那串字节**（评审 P2-1：`sendNow()` 在 `await` 之前捕获 `const sent = this.draft`，发送与气泡用同一串，只有 `this.draft === sent` 才清空；`TextArea` 在 `busy` 期间 `.enabled(false)`，写入期间打不进字）。**回车不发送**（b52 决定，理由与一行改法见 §6 第 4 项） |
| 平板 | 本机日志 `<filesDir>/chat-prompts-pending.json`（**仓库之外**） | 与 `chat-declarations-pending.json` 同构：push 被拒 + `resetHardOrigin` 之后由 `reconcile()` 在下一轮周期开头补写回工作副本。**代价照实说**（评审 P3-1）：恢复是本地、免费的；**每条记录出队要一次远端读**（`showMain` → `readBlob`，桥没就绪时它自己要等 `READY_TIMEOUT_MS` = 10 s），所以桥不可用时 `reconcile()` **连 reader 都不建**：这一轮一次远端读都不发、每条记录都算「证明不了」⇒ 一条都不剪，恢复仍在本机照常 |
| 电脑（插件） | 周期阶段 **1.45**（采纳 1.4 之后、导出 1.5 之前、唯一一次 commit/push 之前）读 `chat-prompts/**`：按 `sessionId` 分组 → 组内按 `(createdAt, id)` 升序 → 逐条投递；**每组遇到第一条失败就停**（后面的不越过它） | 位置与 `docs/CHAT-DECLARATION.md` §3.2 的采纳相位同一条纪律：投递成功的那条能在**同一轮**被导出 |
| 电脑（插件） | `sessionController.prompt({requestId: promptId, sessionId, mode:'queue', content:[{type:'text', text}]}, ac.signal)`；成功返回 `{accepted:true}` | 与 `src/remote/sessionPrompt.ts:156-188` 的进程内端口**同一个调用形状**；固定 `mode:'queue'`，绝不 steer、绝不打断正在跑的回合；每次新 `AbortController`，不设定时器 |
| 电脑（插件） | 投递成功后才写账本：`prompt-ledger.json` 的 `(sessionId, requestId=promptId, atMs, payloadSha256)`（**record-on-success**，`src/remote/promptLedger.ts`） | 账本写失败单独报 `E_PROMPT_LEDGER_FAILED`，**不**把已投递说成未投递，也不自动重发（与 `sessionPrompt.ts:436-446` 同一条口子） |
| 电脑（插件） | **不删 prompt 文件、不碰 `chats/**`**（b64 起唯一仓库写入例外：写自己的回执 `chat-acks/<tab>/<tp>.json`，与随后导出的转录同一次 commit；见 §5 更新段） | 「一个事实一个写者」：prompt 文件生死由平板决定；回执文件由电脑唯一写、只增不改 |

**边界情形（写死在设计里，实现时逐条落测试）：**

1. 目标会话还不存在（声明刚写、电脑还没采纳）⇒ `E_PROMPT_SESSION_NOT_READY`，**不投递、不失败
   终结**，下轮再看（队列语义）；采纳成功后同一轮的 1.45 就能投递。**平板这一侧今天仍会显示输入区**
   （声明在本机、消息真的写进共享仓库），早发的那条在电脑侧记一次该码、下一轮重试——这是**登记过的行为**
   （`docs/MODULES.md` §7.37「本批登记、不修」第 4 条），没有测试钉住「未采纳 ⇒ 仍显示输入区」这一事实。
2. 目标会话不存在且**不可能存在**（`tab-` id 没有对应声明、也没有已发布会话）⇒
   `E_PROMPT_SESSION_UNKNOWN`，记一次面板行 + 按 id 的内存闩（重启即清），不每轮刷屏。
3. 会话正忙（宿主 `session/agent-busy`）⇒ `E_PROMPT_AGENT_BUSY`，本轮停在这条，下轮重试。
4. `tab-` 之外的 `sessionId`（电脑上人建的会话）⇒ v1 **拒收**（`E_PROMPT_SESSION_NOT_ALLOWED`），
   面板给一行原因；这是 §1 单写者边界的显式代价，不是遗漏。
5. 平板离线/仓库推不上去：prompt 留在工作副本与本机日志里，电脑下次拉到再投；**平板不轮询等回执**
   （无定时器；ack 随下一次页面重读/周期到达后才反映），且**只凭 ack 显示「已送达」**、无 ack 不显示。
6. 同一会话里两条 prompt 的 `createdAt` 相同：按 `id` 的字节序，稳定且可复现。

## 4. 幂等与顺序（为什么不会发两遍）

三层独立机制，缺一不可：

1. **电脑侧账本**（record-on-success）：每个 `(sessionId, promptId)` 只投一次。投递前不写账本，
   所以「投递失败」不会污染账本、可以安全重试；「投递成功但账本写失败」明确报
   `E_PROMPT_LEDGER_FAILED`，要求先刷新会话再决定，不盲目重发。
2. **每组停在前一条失败处**：顺序 = 用户输入顺序；一条卡住时后面的不越队，否则转录顺序会与用户
   实际顺序分叉，而转录是唯一能回看的证据。
3. **宿主的 `requestId`**：原样把 `promptId` 传进去，作为**额外**的一层；不把它当唯一保证
   （离线无法证明 DSH 的「去重命中」与「首次写入」的区别——`src/remote/sessionPrompt.ts:29-31`
   已经把这个推理写清楚了）。`unverified`：宿主重复 requestId 的真实行为没有实测。

**「最多一次」现在由两层持久事实共同保证（2026-12-06 复修，b50）**：第 1 层账本之外，多一份**仓库外**的
事实文件 `<dots 根>/prompt-ledger-pending.json`（`packages/dsh-dots/src/chats/promptPendingGuard.ts`，
schema `{v:1,items:[{sessionId,promptId,atMs}]}`，原子写 + 回读，解码 fail-closed）：投递成功而账本没写成的那条
先落进它，下一轮在相位开头把它补写进真账本，**只有重新读回来确认已落账才从事实文件里删掉**，补不进去就继续计
`alreadyDelivered` 并保留 `E_PROMPT_LEDGER_FAILED`，**绝不重投**。同一份事实还钉住了「队列目录读不出来」这条
新路径：`E_PROMPT_QUEUE_UNREADABLE` + `unreadable: 1`，**不算干净轮次**、**在 `seen` 不变式之外**（不知道里面有
几条，编进任何一个桶都是假数字）。**残余窗口（真实集合，2026-12-06 r3 复审更正）**：**账本单独坏掉不会丢保证**——
事实文件可写就把那条持久化了，重启能证明、0 次重投（PDL-41 / PDL-53）；真正不安全的是两条：**(a) 事实文件不可写
（或没有注入 store）**，以及 **(b) 进程在宿主 `accept` 之后、事实文件写入之前崩溃**——这两条只剩进程内闩，跨重启的
那一段无法证明，本设计承认而不做工程化消除。另：宿主重复 `requestId` 的真实语义仍未实测（见第 3 层）。
**2026-12-06 b52 收口**：这段真实集合原先只写在这里、代码注释写宽了（写成「账本**或** guard 任一不可写」），
现由 `mod-plugin-prompt-boundary-truth` 把 `promptDelivery.ts` / `promptPendingGuard.ts` 的四处注释改成与本节
**逐字同一组**窗口，行为零变化（剥注释后与 HEAD 逐字节相等）；同批把 `prompts.ts` 的五句**键序**注释改成真话
（框架闸门**不判键序**：重排过的行对它自己仍是规范行、两端都收；键**集合**仍由「恰好五个键」钉死，重排加不进也删不掉字段），
`dist/chats/{prompts,promptDelivery,promptPendingGuard}.js` 三份孪生重建；见 `docs/MODULES.md` §7.38。

**2026-12-06 b52 订正（P3-1 的同类措辞）**：本设计早期与 `services/syncProtocolStore.ets` 的注释都写过「两者都不需要网络、
不阻断周期」。真实成本是：**恢复不需要网络**（只重写本机工作副本），**出队的证明需要**一次远端读（`showMain` → `readBlob`）；
桥不可用时 `reconcile()` 不建 reader、一次远端读都不发、记录一条都不剪。所以「不阻断」今天有机制支撑，而不是一句免责声明——
但代价要按 §3 平板那一行读：每条记录在最坏情况下本来各有一份 `READY_TIMEOUT_MS`（10 s）的预算。

**不做的事**：不做 outbox 重试队列的第二套状态机（本机日志只用于「推失败后把文件补回来」）；
不做跨设备并发（第二台平板/电脑同时写同一会话超出范围，与 `docs/CHAT-DECLARATION.md` §7.2 同）；
不做编辑/重发/重新生成（demo 有，但那是「同一条消息的第二版」，需要消息 id 与分支语义，
今天的导出转录没有稳定的消息 id）。

## 5. 失败怎么浮出（今天唯一诚实的两种）

- **电脑侧**（能看见）：插件的面板每个冻结码一行（`<句子>（<code>）`）+ `state.json` 的
  `chatPrompt = {code, at, codes}` 计数。码集：
  `E_PROMPT_INVALID` / `E_PROMPT_SESSION_NOT_READY` / `E_PROMPT_SESSION_UNKNOWN` /
  `E_PROMPT_SESSION_NOT_ALLOWED` / `E_PROMPT_AGENT_BUSY` / `E_PROMPT_DELIVERY_FAILED` /
  `E_PROMPT_LEDGER_FAILED`。**host 的错误文本、路径、token 一律不进这一行**（与采纳同一套门禁）。
- **平板侧**（看不见投递失败，只能看见自己的事实；b64 起 ack 是唯一送达事实源）：会话页上的本机事实有计数行 + ack 标签两种，标签无 ack 绝不显示——
  1. **本机气泡就是普通用户气泡，不另挂小字**：`sendNow()` 成功后把 `{id: outcome.id, text: sent}` 追加进 `localTexts`
     （`pages/ChatDetail.ets:586`），`LocalSentRows()` 逐条走转录用户消息同一条渲染路径 `MessageRow('user', item.text)`
     （`:993`）：右侧、`brand_soft`、宽度上限与正文字体全由那一条路径决定，本地气泡与转录里的提问在屏幕上没有区别
     （b64 起同一气泡在 ack 到达后可带一个「已送达」标签，见第 2 条；标签是唯一的状态句）。旧设计在每颗气泡下面挂的那句小字（旧常量 `LOCAL_BUBBLE_CAPTION`）已在 b60 **删除**，
     不得重新引入。转录到达后由纯函数 `reconcileLocalTexts`（`model/chatList.ts:1078`）退场：在 `load()` 成功路径
     （`ChatDetail.ets:347`）与 `refreshTranscript()` 的替换闸内（`:411-415`，与转录替换同一道闸）各对一次账——
     带 tp-id 的条目**只认**转录用户行里 `promptId === id` 的精确键命中（`promptId` 来自导出侧发布到
     `data.source.rpcId` 的关联键、经平板解析带成 `ChatMessage.promptId`，见 `docs/MODULES.md` §7.45），
     带 id 的条目**永不**按文本退场；无 id 的旧条目才按文本 + 出现顺序回退对账（两边都过 `normalizeText`
     归一化，一条转录行只消费一次——这是已登记的回退上限：PC 上手敲的相同文本可能误消费一条本地记录，
     精确键不存在时无法区分）。**blocked 的 prompt 从不进转录，故其本地条目永不退场**（页面实例内一直留着，
     实例重建即随 `@State` 一起消失）；退场只改页面 `@State`，不写存储。失败路径、`ok:false` 与被替换闸
     挡下的 0 条刷新都不碰本地条目。
  2. **计数行与 ack 标签（b64）**：计数行「本机写在共享仓库里、还在等同步带过去的消息：N 条」（`pendingFactLine(N)`）文案不变，
     **N 的口径改了**：N = `countUndelivered(locals, acks, messages)`（纯函数 `model/chatAck.ts`）——本地条目里**既未进转录、
     也没有 ack** 的条数。三条后果照实说：① ack 已到但转录未到的消息**退出计数**（计数行可能先于转录气泡消失，见代码语义声明）；
     ② blocked 的消息（无 ack、无转录）永远留计、页面实例内永不退场；③ journal 条目数（`pendingCountFor()`）不再驱动这一行，
     它只剩待恢复记录的本职。计数每次在 `load()` 成功路径、`refreshTranscript()` 替换闸内（对账之后）、发送成功、
     以及 `aboutToAppear`/`onPageShow` 重算；失败重读保留旧计数与旧 ack 索引（b62 的「完成后不清点」陈旧窗口由此修复，
     b64 真机 FRAME-C 已证计数清零）。只有 `N > 0` 时这一行才画，`N <= 0` 时**根本不画**，也不画「0 条」或负数。
     **「已送达」标签是全页唯一一个送达状态**：`DELIVERED_TAG`（`model/chatConversation.ts`）只在 `isDelivered(local.id, ackIndex)`
     为真时渲染——ack 索引由与转录读取互不依赖的 `readAcks` 读 `chat-acks/` 建成（整批 fail-closed 解析、坏字节只丢计数），
     全页只有一个渲染点、一个标签常量（CDA-07 钉住）。没有 ack 就没有这个标签，也没有「电脑已收到」勾、排队位置、审批词等任何其它送达状态。
  **失败与警告各一处（2026-12-06 b52 订正：旧句「失败只有一处」已过期）**：
  1. **写盘失败**：输入区用危险色（`app.color.danger`）常驻一行原因（不是 toast），用户看得见「这条没写进去」；
  2. **记录没写成**（消息已经写下去、只有仓库之外的待恢复记录写失败，评审 P3-2）：**警告色**（`app.color.warning`）**另起一行**，
     句子是 `model/chatComposer.COMPOSER_JOURNAL_WARN`——「消息已经写进本机仓库，但本机待恢复记录没写成：推送被拒或重启后可能丢这一条。」
     这是**唯一会丢消息的窗口**（推送被拒 ⇒ `resetHardOrigin` 抹掉工作副本 ⇒ 没有记录可用来恢复），所以必须显示；`outcome.journal`
     的 typed 原因只驱动一个布尔事实、**不上屏**。两种颜色说的是两件不同的事，绝不并进同一行。
  **prompt 文件永不删除**（平板只在本机记录里出队：`origin/main` 上那份文件逐字节等于本机字节时才出队），
  代价是 git 里每条消息多一个小文件——见本节末段。

**回执是不是必须？（b64 更新：已按本段的设想交付——电脑写 `chat-acks/<tab-id>/<tp-id>.json`（唯一写者、恰好四键、与随后导出同一次 commit、窄化 confined 放行，见 §5 上段与 `docs/MODULES.md` §7.48）；下文是交付前的设计论证，保留备查，其中路径形状以落地为准）** 想让平板知道「到了/没到」，就得让电脑在仓库里写一个回执文件
（`chat-prompts/<sessionId>/<promptId>.ack.json`，电脑是唯一写者），代价是：插件第一次获得仓库
写权限，要扩 `isConfinedSyncPath` 白名单、要进同一次 commit、要有自己的 schema 门禁与测试。
这是下一批的**可选**模块，不是 v1 的前置；没有它时，**prompt 文件永不删除**（平板只删本机日志
条目），代价是 git 里每条消息多一个小文件——转录本来就已经在里面，属同一隐私等级，但要如实写进
用户能看到的说明里（明文、永久、不可抹除）。

## 6. 下一批必须按顺序建的东西（每一件都是独立可评审的模块）

1. ~~`mod-plugin-chatpreset-wire`~~ **已交付（b48B），切换路径已由 b55 补齐**：`installChatToolDeny`
   现在有生产调用路径，但形状是**两层**——**主路径**是 chat preset 自己 scope 上的 `tools.restrict` 掩码
   （`src/chatPreset/guard.ts` 的 `installChatToolPresetMask`，由 `cordis.patch.yml` 的 `chat-tool-guard` 行装配；
   同一行挂 `tools/change` 闸门补晚注册的工具），覆盖**新建 / 冷恢复 / 切 preset / 热复用 / 晚注册**；
   **兜底**是同一条里的 `agent/created` 监听器 + `guardChatAgent`，在会话自己的 agent scope 上反算并断言可见集
   （`src/chatPreset/isolate.ts:370-421` 原样保留）。接线层单测 `test/chat-preset-wiring.test.mjs`
   （13 tests / 47 `assert.`）+ b55 新增 `test/chat-preset-scope-mask.test.mjs`。**四个边界必须一起读**：
   ① 要一次 DSH 重启才加载——用户已于 2026-12-07 18:24:32 重启，这次加载的就是这份 `dist`，唯一授权的一次探针（2026-12-07 19:30–19:35）走路径 (b) 切 preset 已真机 PASS，但 (a) 直接铸造 / (c) 冷恢复 / 类型化拒绝仍未探针 ⇒ 那几条仍 `unverified`；② 装配或隔离失败 ⇒ 建会话 / 恢复 / 切 preset 一律失败（fail-closed），不是降级；
   ③ 期望可见集是**空**的（白名单只是上限）；④ **只写 header 的 chat 标签、以及只按记录恢复却不装 preset**
   的路径不在覆盖范围——`meta.agentPreset` 只是创建时写下的持久数据（`<ASAR>/dsh-agent/src/index.ts:80-87`），
   装配世界的是 `setup`（`:101-120`）。建的那个变体：直接 `agents.create({ meta:{agentPreset:'chat'} })` 而不 compose
   chat preset，本部署里没有这种调用者（全档（`src/**/*.ts`）扫到 **14 处** `agents.create` / `agents.resume`——**12 个调用点 + 2 处 JSDoc 提及**（`dsh-subagent/src/child-agent.ts:96,133` 只是注释），凡是写
   `agentPreset` 的都同时组装 preset：session controller ×3、`dsh-subagent` 的 `presets.mount` / `composeFrom`（含 fork），
   逐条见 `docs/MODULES.md` §7.42）。**恢复的那个变体**：
   `dsh-acp`（`<ASAR>/dsh-acp/src/session.ts:137-145`，`setup` 只调 `composeAgent` = 装模型选择 + MCP，`:82-85`）与
   `dsh-sdk-jsonrpc-server`（`<ASAR>/dsh-sdk-jsonrpc-server/src/server.ts:564-596`，`setup` 只 `model.select`，注释
   `:568-571` 明写 "No preset composition"）恢复会话时**不装它记录的 preset** ⇒ 一条 chat 标签的会话恢复后 scope 链里
   没有 chat preset 那一层，掩码与被 chat scope 过滤的 `agent/created` 兜底都进不来（`dsh-headless` 则显式拒绝这类会话：
   `<ASAR>/dsh-headless/src/index.ts:224-230`）。**这三条路本部署都不走**——`~/.dsh/profiles/desktop/package.json` 的
   `dsh.profile.bundles` 只组 base / web-app / voice / codex-subscription / browser-cdp / airremote / dsh-dots / opencode-go。
   整套记为宿主 API 级残余（`unverified`），不是本模块的缺陷。
   **红证**：「未接线时白名单外的工具可见」不再只是缺口——2026-12-06 19:23–19:24 的实机探针捕获了 fail-open
   （空白会话切到 chat 后 9 个全局工具全可见，`.tmp/b55-guard/PROBE-REPORT.md`），b55 修的就是它；发送功能
   不能只靠「接线了」这个词放行。
2. ~~`mod-app-chat-prompt-model`~~ **已交付**（b49，已提交 `e247e5f`）：纯模型 `model/chatPrompt.ts`（`tp-` 命名空间、五键定序、4000 字上限、字节构造、**比写入更严**的 fail-closed 解析、`parsePromptAt` 的文件名一致）与 `tools/test/chatPrompt.test.mjs`（29 tests / 170 `assert.`）；`syncUploadScope.ts` 的第三条例外与 `git-bridge.js` 的两处白名单（`protectPathsFromJson:797` / `addCommit:2880`）都复用同一条路径正则。**没有写者、没有 UI、没有生产调用者**（写者归第 4 项）。门闸：`tsc` 0、新测试 29/29、红证 `ERR_MODULE_NOT_FOUND`、合并 App 套件 3,742 / 526 / 0 / 0——见 `docs/MODULES.md` §7.34 与 `docs/VERIFICATION.md` §15.36。
3. ~~`mod-plugin-chat-prompt-delivery`~~ **已交付**（b50，已提交 `45c7b20`）：阶段 **1.45** + 账本（record-on-success）+ 仓库外事实文件 `prompt-ledger-pending.json`（补写与删除都以回读为准）+ 每 id 进程内闩 + **八**个冻结码（含 `E_PROMPT_QUEUE_UNREADABLE`）+ 面板行 + `state.json` 的 `chatPrompt`；单测 `test/chat-prompt-delivery.test.mjs`（**54 tests / 360 `assert.`**）覆盖顺序、停在前一条失败、重复文件只投一次、账本读写失败、非 `tab-` 拒收、`CycleResult.chatPrompt` 恒在场与**互斥**不变式。插件全量套件 **1,306 / 1,304 / 0 / 2**。**真实宿主里的一次投递、重复 `requestId`、真实 `session/agent-busy` 都还没有跑过 → `unverified`**；见 `docs/MODULES.md` §7.35 与 `docs/VERIFICATION.md` §15.37。
4. ~~`mod-app-chat-composer`~~ **已提交（b52 `4a4423d`）**：真正的输入区 + 唯一写者 + 仓库外的待恢复记录。
   文件清单：**新增** `model/promptJournal.ts`（412 行）、`model/chatComposer.ts`（158 行；修复轮后 **11 句**冻结文案）、
   `services/promptJournalStore.ets`（460 行）、`services/chatPromptStore.ets`（511 行）、`components/ChatComposer.ets`（203 行）；
   **共享面** `model/chatConversation.ts`（100 行）、`pages/ChatDetail.ets`（1021 行）、`services/syncProtocolStore.ets`（+27 / −0）；
   **测试** `promptJournal`（25 例 / 143 `assert.`）、`chatComposer`（**22 / 103**）、`chatPromptStore`（20 / 113）+
   `chatDemoAlign` retarget（100 → **206** `assert.`，**11 → 12 tests**；CDA-07 **按名替换**、CDA-12 新增）。
   **修复轮**（评审 r1：1 个 P2 + 5 个 P3，全部关闭）：P2-1 `sent` 捕获 + 写入期间锁住 `TextArea`、P3-1 桥不可用不读远端、
   P3-2 警告行、P3-3 键序注释、P3-4 无回滚、P3-5 `onPageShow` 重读。
   门闸（最终树 HEAD `48fc1b5`）：`tsc` **exit 0**、App 全量 **3,810 / 543 / 3,810 / 0 / 0**（`APP_SUITE_EXIT=0`）、
   `validate-app` **8/8**（JSON5/JSON 70 / 相对 import 712 / main 静态 import 982 / 页面 12 / rawfile-git 2）、
   插件套件 **1,306 / 1,304 / 0 / 2**、Rule 9 `apps/arkui-schedule/.build-logs/build-20261206-144350.log`
   （**104,901 B**、mtime **14:47:28.690** > 最新产品源 `ChatComposer.ets` **14:40:34.098**；`CompileArkTS` **EXECUTED** 1 min 37 s 988 ms、
   `UP-TO-DATE` **0**、`ERROR` **0**、`BUILD SUCCESSFUL in 2 min 19 s 332 ms`）。旧日志 `build-20261206-140645.log` **已被取代**。
   **边界照旧**：只对 `tab-` 会话、没有回执、没有流式；登记与证据见 `docs/MODULES.md` §7.37 与 `docs/VERIFICATION.md` §15.39。

   **回车决定（Lead 2026-12-06 批准；本条与原文唯一不同的一处）**：原文写的是「`TextArea`，回车发送、Shift+回车换行」——**这个承诺不交付**，
   因为它做不到「两者都要」。API 约束是硬的：`TextArea` 唯一能让 Enter 触发 `onSubmit` 的办法是把 `enterKeyType` 从
   `NEW_LINE` 挪开（`text_area.d.ts:259-260` 原文：`EnterKeyType.NEW_LINE` 时 **`onSubmit` 不触发**；`enterKeyType` 在 `:324`、
   `onSubmit` 在 `:523`），于是 `enterKeyType(EnterKeyType.Send)` 会把软键盘的 Enter 变成「发送」，**换行输入能力随之消失**；
   而 `KeyEvent.getModifierKeyState` 是**可选**（`?`）且只在**硬件键盘**上，用它做「Shift+回车换行」在真机软键盘上不可依赖。
   **本批的选择：多行优先——`发送` 只由按钮触发，回车与 Shift+回车都保持原生换行。**
   若用户以后更想要回车发送，改动是**一行**：`enterKeyType(EnterKeyType.Send)` + `onSubmit`，
   代价是软键盘的 Enter 键变成「发送」、**再也不能输入换行**。
   **记录口径（不得拔高）**：这条决定是 **Lead 在 2026-12-06 批准的**，Lead 已把「按钮发送、回车保持换行」的取舍转达给用户；
   但**用户本人的明确同意没有落在 `项目理解.md`**（§4.0j 仍把「回车发送 / Shift+回车换行」写成 b52 的范围），
   所以一律记「**Lead 批准**」，不记「用户批准」——要改写成用户批准，先让用户在 `项目理解.md` 里留下这一句。
5. ~~可选 `mod-chat-prompt-ack`~~ **已交付（b64）**（§5 的回执；b52 没有做，b64 落地为电脑唯一写 `chat-acks/` + 平板 ack 门标签，见 §5 更新段与 `docs/MODULES.md` §7.48，本条自此关闭）；
   以及与 `mod-plugin-chat-declaration` 的排序冲突检查（1.4 与 1.45 的先后已在设计里定死）。
6. **先做两件前置测量**：宿主 `prompt` 在「会话已存在且空闲」时的真实返回（`accepted:true` 之外还
   有没有别的事件）、以及重复 `requestId` 的实际行为。两者今天都 `unverified`（b49 / b50 / b52 都**没有跑过**，
   b52 也没有设备证据）；它们决定 §4 第 3 层能不能写进文档而不只是「额外一层」。

## 7. 被否决的方案（留档，避免下一批重推）

| 方案 | 否决理由 |
| --- | --- |
| 平板直接写 `chats/<id>/session.jsonl` | 造出没有宿主对象背书的第二条真相；导出器会覆盖它（`docs/CHAT-DECLARATION.md` §4） |
| 平板直连插件 RPC 的 `session.prompt` | 需要监听器可达 + 通道标记 + grant + lease + head 锚；远程工作已暂停；且它解决的是跨机控制，不是「自己的两台设备」 |
| 平板写 `chats/index.jsonl` 一行当「待发」 | b40 已经用两个红证钉死这条路（快进回退 + 整轮 schema 门禁） |
| 电脑删掉已投递的 prompt 文件 | 电脑获得仓库写权限、破坏「一个事实一个写者」；且删除与投递不是一个原子动作 |
| 灰掉的输入框 / 假发送键 / 打字机 | 用户明确要求「像 demo 一样」，但**不许**假装；`docs/CHAT-DEMO-INTEGRATION.md` §7 已列为不做 |
| 让 prompt 也能写电脑上人建的会话 | 需要「这条会话现在没人在用」的判据，今天不存在（§1） |

## 8. b74 追加：应用中介的 `chat.intent` 通道（2026-12-18；只追加）

> 本节只追加，不改写 §1–§7 的历史设计与交付记录。b74 起，模型可在 dots 预设内经两个工具（`chat_intent` / `chat_status`）发起同一套「声明 → 电脑采纳 → prompt → ack」链路；**没有新仓库路径、没有新写者、没有新传输通道**。完整事实见 `docs/VERIFICATION.md` §15.54、`docs/MODULES.md` §7.58、`docs/CHAT-APP.md` §13。

- **请求入口**：插件 `chat_intent`（`action:create|prompt`）→ 内嵌 HostBridge 能力 `chat.intent`（仅内嵌宿主，`DSH_OHOS_MAILBOX` 存在时插件侧才注册工具）→ 应用 `chatIntentService.handle`；应用仍只调用既有 `chatDeclarationStore.declare(title,'dots')` 与 `chatPromptStore.send(sessionId,text)`。文件形状与唯一写者完全沿用 §2 / §3：`chat-declarations/<tab>.json` 由平板应用唯一写、`chat-prompts/<tab>/<tp>.json` 由平板应用唯一写、电脑插件只在阶段 1.4 / 1.45 采纳 / 投递，投递成功后由电脑唯一写 `chat-acks/<tab>/<tp>.json`（§5）。
- **语义（只承诺可证事实）**：`accepted:true` 只表示「声明 / prompt 已写入共享仓库并触发既有同步周期」，**不等于**已送达 / 已处理；`chat_status` 返回的 `acked` / `delivered`（`delivered === acked`）/ `transcribed` / `published` 来自既有 ack、转录与会话导出事实，无 ack 即未证明送达（不是失败）；不提供等待 / 轮询 / 失败断言；`chat_intent` 的 accepted 结果绝不暗示 delivered 或 failed。
- **幂等**：应用在仓库外 `<filesDir>/chat-intents.json` 记录 intentId ↔ 载荷指纹；同 id 同载荷回放返回原结果、不二次写；不同载荷 `E_INTENT_ID_REUSED`；日志不可用 fail-closed `E_INTENT_JOURNAL_UNAVAILABLE`（写前拒绝）。store 写成功后日志追加失败仍是已知残余：返回 accepted + `journalWarning` 固定句（重试可能再写一次），插件以精确等值透传并显示 `警告：…`。
- **授权**：`create` 需有效 `session.create`、`prompt` 需有效 `session.prompt`；在 `设置 → 远程实例` 对已配对电脑各设一个开关（默认关闭）；两开均关即撤销；未配对行无开关；无只读查看开关。
- **错误码**（固定中文，见 `docs/CONTRACT.md` §2.3 与 `docs/FAILURE-MODES.md` §14）：`E_INTENT_BAD_ARGS`、`E_INTENT_TARGET_UNKNOWN`、`E_INTENT_TARGET_NOT_PAIRED`、`E_INTENT_NOT_GRANTED`、`E_INTENT_SESSION_UNKNOWN`、`E_INTENT_SESSION_NOT_DOTS`、`E_INTENT_ID_REUSED`、`E_INTENT_JOURNAL_UNAVAILABLE`、`E_INTENT_BUSY`、`E_INTENT_WRITE_FAILED`；插件侧桥不可用为 `E_INTENT_BRIDGE_UNAVAILABLE`。此处 `E_INTENT_*` 是应用桥 capability 结果，不是 §5 的 `E_PROMPT_*` 电脑侧投递码；`E_PROMPT_*` / `E_SESSION_*` 语义不变。
- **未验证**：真实模型调用工具 → 声明 → PC 采纳 → prompt → ack / 转录的端到端因 provider `QUOTA` 未跑；预设 scope（dots 可见、chat / standard 不可见）与真实邮箱往返未运行；见 §15.54 H/I。
