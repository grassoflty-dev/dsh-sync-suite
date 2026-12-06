# 平板的「写」通道：把消息送进会话（b47 设计记录；**模型与投递已交付**（b49/b50），平板侧输入区仍待建（b52））

> 状态：本文是 b47 的设计记录。**本批（b47）**没有一行发送代码：平板仍然不能写会话。
> **2026-12-06 更新（只改状态，不改以下 §1–§5 的设计正文）**：第 2、3 项（纯模型 + 白名单、阶段 1.45 投递）已由 b49 / b50 交付并**待 Lead 提交**，第 4 项（输入区）是队列里的下一件；平板今天仍然不能写会话——**写者不存在**。证据见 `docs/MODULES.md` §7.34 / §7.35 与 `docs/VERIFICATION.md` §15.36 / §15.37。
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
  `ask_user_question` / `todo_write`，`src/chatPreset/allow.ts:30`）曾经**没有接线**；b48B 起接了——
  装配行 `src/chatPreset/guard.ts` 与 `cordis.patch.yml` 的 `chat-tool-guard` 行在 chat preset scope 里
  注册 `agent/created` 监听器，在该会话**自己的 agent scope** 上反算 deny 并断言可见集，失败不吞。
  **但它只在下一次 DSH 启动后生效**，而且装配 / 隔离失败时按 fail-closed 让 chat 会话**根本建不起来**——
  「已接线」不等于「这台机器今天已经隔离」。一旦平板能发 prompt，电脑上的 agent 就会带着这段由平板写下的
  自然语言跑，所以 `docs/CHAT-APP.md` §9.4 与 `docs/CHAT-SYNC.md` 的隔离边界仍是发送的前置条件；差别只是
  它现在有了生产调用路径（`mod-plugin-chat-tool-isolation`，`docs/MODULES.md` §7.33、`docs/VERIFICATION.md` §15.34）。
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
| 平板 | 用户在会话页输入 → 点发送/回车 → `promptStore.send(sessionId, text)`：单飞 → 校验 → 铸 `tp-<16hex>`（不撞名，最多 3 次）→ 取**与 `hideChat` / `declare` 同一把**提交锁 → 写 `.tmp-<ts>` → 回读 → rename → **终态回读** → 记本机日志 → 触发既有周期 | 成功的判据是「磁盘上的字节与这条 prompt 逐字一致」；任何一步失败都删自己的 tmp、正式文件一个字节不动，返回一条 typed 失败句 |
| 平板 | 本机日志 `<filesDir>/chat-prompts-pending.json`（**仓库之外**） | 与 `chat-declarations-pending.json` 同构：push 被拒 + `resetHardOrigin` 之后由 `reconcile()` 在下一轮周期开头补写回工作副本。没有它，声明那套 b40 的修法在这里同样需要一遍 |
| 电脑（插件） | 周期阶段 **1.45**（采纳 1.4 之后、导出 1.5 之前、唯一一次 commit/push 之前）读 `chat-prompts/**`：按 `sessionId` 分组 → 组内按 `(createdAt, id)` 升序 → 逐条投递；**每组遇到第一条失败就停**（后面的不越过它） | 位置与 `docs/CHAT-DECLARATION.md` §3.2 的采纳相位同一条纪律：投递成功的那条能在**同一轮**被导出 |
| 电脑（插件） | `sessionController.prompt({requestId: promptId, sessionId, mode:'queue', content:[{type:'text', text}]}, ac.signal)`；成功返回 `{accepted:true}` | 与 `src/remote/sessionPrompt.ts:156-188` 的进程内端口**同一个调用形状**；固定 `mode:'queue'`，绝不 steer、绝不打断正在跑的回合；每次新 `AbortController`，不设定时器 |
| 电脑（插件） | 投递成功后才写账本：`prompt-ledger.json` 的 `(sessionId, requestId=promptId, atMs, payloadSha256)`（**record-on-success**，`src/remote/promptLedger.ts`） | 账本写失败单独报 `E_PROMPT_LEDGER_FAILED`，**不**把已投递说成未投递，也不自动重发（与 `sessionPrompt.ts:436-446` 同一条口子） |
| 电脑（插件） | **零仓库写入**：不删 prompt 文件、不写回执、不碰 `chats/**` | 「一个事实一个写者」：prompt 文件的生死只由平板决定 |

**边界情形（写死在设计里，实现时逐条落测试）：**

1. 目标会话还不存在（声明刚写、电脑还没采纳）⇒ `E_PROMPT_SESSION_NOT_READY`，**不投递、不失败
   终结**，下轮再看（队列语义）；采纳成功后同一轮的 1.45 就能投递。
2. 目标会话不存在且**不可能存在**（`tab-` id 没有对应声明、也没有已发布会话）⇒
   `E_PROMPT_SESSION_UNKNOWN`，记一次面板行 + 按 id 的内存闩（重启即清），不每轮刷屏。
3. 会话正忙（宿主 `session/agent-busy`）⇒ `E_PROMPT_AGENT_BUSY`，本轮停在这条，下轮重试。
4. `tab-` 之外的 `sessionId`（电脑上人建的会话）⇒ v1 **拒收**（`E_PROMPT_SESSION_NOT_ALLOWED`），
   面板给一行原因；这是 §1 单写者边界的显式代价，不是遗漏。
5. 平板离线/仓库推不上去：prompt 留在工作副本与本机日志里，电脑下次拉到再投；**平板不等回执**，
   也不显示「已送达」。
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
- **平板侧**（看不见投递失败，只能看见自己的事实）：会话页在转录下方显示一条**本机事实**：
  「本机写在共享仓库里、还在等同步带过去的消息：N 条」（N 来自本机日志，不是电脑的判决）。
  这句话不承诺送达、不写「等待电脑处理」，也不出现审批词；文案归 copy lane 定稿。
  **不做**「已送达」勾——没有回执就不许有这个状态。

**回执是不是必须？** 想让平板知道「到了/没到」，就得让电脑在仓库里写一个回执文件
（`chat-prompts/<sessionId>/<promptId>.ack.json`，电脑是唯一写者），代价是：插件第一次获得仓库
写权限，要扩 `isConfinedSyncPath` 白名单、要进同一次 commit、要有自己的 schema 门禁与测试。
这是下一批的**可选**模块，不是 v1 的前置；没有它时，**prompt 文件永不删除**（平板只删本机日志
条目），代价是 git 里每条消息多一个小文件——转录本来就已经在里面，属同一隐私等级，但要如实写进
用户能看到的说明里（明文、永久、不可抹除）。

## 6. 下一批必须按顺序建的东西（每一件都是独立可评审的模块）

1. ~~`mod-plugin-chatpreset-wire`~~ **已交付**（b48B `mod-plugin-chat-tool-isolation`）：`installChatToolDeny`
   现在有一条生产调用路径——`src/chatPreset/guard.ts` 的 `agent/created` 监听器 + `cordis.patch.yml` 的
   `chat-tool-guard` 行，`restrict` 之后的可见集断言（`src/chatPreset/isolate.ts:370-421`）原样保留，
   接线层单测 `test/chat-preset-wiring.test.mjs`（13 tests / 47 `assert.`）。**两个边界必须一起读**：这一行
   只在下一次 DSH 启动后加载；装配或隔离失败 ⇒ 会话创建失败（fail-closed），不是降级。**红证缺口**：
   「未接线时白名单外的工具可见」这条对照没有在本仓库文档里登记，本节不声称已捕获（`unverified`）——
   发送功能不能只靠「接线了」这一个词放行。
2. ~~`mod-app-chat-prompt-model`~~ **已交付**（b49，已提交 `e247e5f`）：纯模型 `model/chatPrompt.ts`（`tp-` 命名空间、五键定序、4000 字上限、字节构造、**比写入更严**的 fail-closed 解析、`parsePromptAt` 的文件名一致）与 `tools/test/chatPrompt.test.mjs`（29 tests / 170 `assert.`）；`syncUploadScope.ts` 的第三条例外与 `git-bridge.js` 的两处白名单（`protectPathsFromJson:797` / `addCommit:2880`）都复用同一条路径正则。**没有写者、没有 UI、没有生产调用者**（写者归第 4 项）。门闸：`tsc` 0、新测试 29/29、红证 `ERR_MODULE_NOT_FOUND`、合并 App 套件 3,742 / 526 / 0 / 0——见 `docs/MODULES.md` §7.34 与 `docs/VERIFICATION.md` §15.36。
3. ~~`mod-plugin-chat-prompt-delivery`~~ **已交付**（b50，已提交 `45c7b20`）：阶段 **1.45** + 账本（record-on-success）+ 仓库外事实文件 `prompt-ledger-pending.json`（补写与删除都以回读为准）+ 每 id 进程内闩 + **八**个冻结码（含 `E_PROMPT_QUEUE_UNREADABLE`）+ 面板行 + `state.json` 的 `chatPrompt`；单测 `test/chat-prompt-delivery.test.mjs`（**54 tests / 360 `assert.`**）覆盖顺序、停在前一条失败、重复文件只投一次、账本读写失败、非 `tab-` 拒收、`CycleResult.chatPrompt` 恒在场与**互斥**不变式。插件全量套件 **1,306 / 1,304 / 0 / 2**。**真实宿主里的一次投递、重复 `requestId`、真实 `session/agent-busy` 都还没有跑过 → `unverified`**；见 `docs/MODULES.md` §7.35 与 `docs/VERIFICATION.md` §15.37。
4. **`mod-app-chat-composer`（下一个）**：真正的输入区（`TextArea`，回车发送、Shift+回车换行）、发送后乐观显示
   本机那一句事实、本机日志与 reconcile。**前三条都在树上才能把输入框换上**——第 1–3 项已交付（第 2、3 项待 Lead 提交），所以它是队列里的下一件。
5. 可选 `mod-chat-prompt-ack`（§5 的回执）；以及与 `mod-plugin-chat-declaration` 的排序冲突检查
   （1.4 与 1.45 的先后已在设计里定死）。
6. **先做两件前置测量**：宿主 `prompt` 在「会话已存在且空闲」时的真实返回（`accepted:true` 之外还
   有没有别的事件）、以及重复 `requestId` 的实际行为。两者今天都 `unverified`；它们决定 §4 第 3 层
   能不能写进文档而不只是「额外一层」。

## 7. 被否决的方案（留档，避免下一批重推）

| 方案 | 否决理由 |
| --- | --- |
| 平板直接写 `chats/<id>/session.jsonl` | 造出没有宿主对象背书的第二条真相；导出器会覆盖它（`docs/CHAT-DECLARATION.md` §4） |
| 平板直连插件 RPC 的 `session.prompt` | 需要监听器可达 + 通道标记 + grant + lease + head 锚；远程工作已暂停；且它解决的是跨机控制，不是「自己的两台设备」 |
| 平板写 `chats/index.jsonl` 一行当「待发」 | b40 已经用两个红证钉死这条路（快进回退 + 整轮 schema 门禁） |
| 电脑删掉已投递的 prompt 文件 | 电脑获得仓库写权限、破坏「一个事实一个写者」；且删除与投递不是一个原子动作 |
| 灰掉的输入框 / 假发送键 / 打字机 | 用户明确要求「像 demo 一样」，但**不许**假装；`docs/CHAT-DEMO-INTEGRATION.md` §7 已列为不做 |
| 让 prompt 也能写电脑上人建的会话 | 需要「这条会话现在没人在用」的判据，今天不存在（§1） |
