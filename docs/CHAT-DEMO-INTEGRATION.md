# Chat Demo 外壳集成（v1 计划，未实现）

> b40（2026-12-03）：平板新建已改为「会话声明」文件（`chat-declarations/<id>.json`，电脑端无条件采纳），
> 本节描述的请求/回执握手（`chat-requests/**` + `.ack.json`、24 h 过期、每轮上限、取消）**已删除**。
> 本文中所有提到「待创建 / 新建请求 / 请求文件」的段落都以 `docs/CHAT-DECLARATION.md` §6 为准；
> 平板侧行为见 `docs/CHAT-APP.md` §9。

> **状态：计划，不是实现。** 本文不授权构建、不改代码、不动 `packages/dsh-dots/dist`，ArkTS 构建由另一条 lane 持有。
> 既有可行性结论（不再重推）：选 **(a) 把 `deepseek-ai/chat-demo` 的 `dist/` + `LICENSE` vendor 进 rawfile，用 JS 桥对象驱动**；不选 (b) 用 ArkUI 重写 UI，因为那要重新实现 Markdown / KaTeX / Mermaid / 分支 / 流式，工作量与风险都更高（`docs/HANDOFF-2026-11-28.md:115-123`）。
> 路径相对仓库根 `dsh-sync-suite/`；`path:N` 是行号。`unverified` = 当前树里找不到证据，文中同时给出需要什么才能证实。

## 1. 目标与边界

目标：让平板 chat 页的**两个分段**获得 demo 的视觉与完成度；不只是 cloud，dots 也换皮（`docs/HANDOFF-2026-11-28.md:117`）。两个分段不是两个数据源，而是**同一份已发布仓库索引按会话 preset 过滤**出的两个视图（计划，见 §2、§3.2）。dots 还要**额外**露出三个能力面：**调整日程、调整本平板定时任务、远程控制访问远程 DSH**（任务按设备独立，见 §3.4）。

会话现在分三种，不是两种：

| kind | 谁创建 | preset | 数据 | 能力 |
| --- | --- | --- | --- | --- |
| **work** | DSH 自己的 UI | `standard`（`null` / 缺省 / 未知同样归这里） | **只在本机，永不发布** | DSH 既有工具 |
| **chat** | 我们的入口 | `chat` | 与日程一样**静默发布到 Git 仓库**（自动导出，无用户导出动作） | 纯对话 |
| **dots** | 我们的入口 | `dots` | 与 chat 一样发布（仅会话，任务不发布） | 纯对话 **＋** 调整日程 / 调整本平板定时任务 / 通过远程控制访问远程 DSH |

依据：work / chat 的判定与「只有 `agentPreset === 'chat'` 才导出」见 `docs/HANDOFF-2026-11-28.md:16,43-46,106`、`packages/dsh-dots/src/chats/index.ts:297-303`、`apps/arkui-schedule/entry/src/main/ets/model/chatList.ts:39-47`、`apps/arkui-schedule/entry/src/main/ets/services/chatStore.ets:219-225`。dots 的三种能力来自用户定稿，不是今天的代码事实；树里现有的 dots 定义仍是「对话界面 + 列实例 / 看状态 / 发命令」的设计稿（`docs/CLOUD-CHAT-AND-DOTS.md:8-30`）。用户要求 dots 页面做成 DeepSeek demo app 那样的观感——这是 UI 方向，不是新增功能。

**树与产品模型的偏差（先写清，后面不再重述）**：今天 `ChatSessionPreset` 只有 `'chat' | 'other'`（`model/chatList.ts:47,526-528`），导出白名单只认 `'chat'`（`packages/dsh-dots/src/chats/index.ts:299-300`），`listChats()` 也只保留 `'chat'`（`services/chatStore.ets:219-225`）；`dots` preset **在代码里不存在**，dots 段目前按索引 `kind` 过滤（`model/chatList.ts:504-514`、`pages/panes/DotsPane.ets:177`）。本计划的「按 `agentPreset === 'dots'` 过滤」是**待实现改动**，本文不实现（§8.1）。

分工只有一条硬线：**外壳（vendored demo）只负责「呈现一段会话 + 一个编辑框」**（`docs/HANDOFF-2026-11-28.md:121,123`），外加**显示** ArkUI 给它的能力入口并回调；能力入口的实现永远留在 ArkUI，绝不迁进外壳。

| 归属 | 负责 | 证据 |
| --- | --- | --- |
| demo 外壳 | 消息列表排版、Markdown / 代码 / KaTeX / Mermaid、分支视图、明暗主题、移动端布局、编辑框；显示 ArkUI 传入的带标签入口并回调 | `docs/HANDOFF-2026-11-28.md:121,127-134` |
| ArkUI | 数据源与只读语义；preset 准入；逐行隐藏/删除写通道与四条失败文案；列表头 / 筛选 / 搜索；声明行（`chat-declarations/`，b40）；桥对象与 rawfile 打包；三个能力入口的组件与路由 | `docs/HANDOFF-2026-11-28.md:144-146`；`pages/Chats.ets:234-242,281-298,614-664`；`docs/CHAT-APP.md` §9 |
| ArkUI（能力） | 日程、**平板本地**定时任务、远程控制的全部状态与动作；按实例的授权表 | `pages/panes/SchedulePane.ets:1-2,1371,1384`；`pages/RemoteControl.ets:1-2`；`services/instanceGrantStore.ets:35-36,67-167` |

**明确写出**：日程、平板本地定时任务、远程控制（以及今天仍在 ArkUI 的授权行）的能力逻辑**永不移入外壳**。外壳里出现这三个词只能是一个可点标签 + 一次委托回调；不得有 WebView 地址、token、RPC、grant/revoke、日程或定时任务写入，也不得有这些能力的本地状态。

## 2. 一个外壳的决策，以及判错的代价

**结论：一个 vendored demo bundle、一个桥、两个 segment 模式（`segment: 'chat' | 'dots'`，由会话 preset 选择）；不做两个外壳。** 两段读的是同一份已发布仓库索引，只按 preset 过滤，不是两套抓取逻辑。

证据链：

- `Chats.ets` 两段共用一次 `chatStore.listChats()`（`:147`），切换只调 `applyQuery()` → `filterChats(filterByKind(this.chats, this.kind), this.queryText)`（`:171-174`），不重读磁盘（`:14-16`）。
- `CloudChatPane` 与 `DotsPane` 也读同一个 `chatStore.listChats()`（各自 `:78` / `:170`），只是常量 `PANE_KIND` 分别为 `'cloud'` / `'dots'`（`pages/panes/CloudChatPane.ets:31-32`、`pages/panes/DotsPane.ets:43-44`），然后 `sortChats(filterByKind(...), 'updated')`（各自 `:85` / `:177`）。今天是 `kind` 分段；计划改成 preset 分段（§1 的偏差段）。
- `chatStore` 的唯一读源是同步仓库工作副本 `<filesDir>/git-repo/chats/index.jsonl`（`services/chatStore.ets:1-10,198-226`），消息来自 `chats/<id>/session.jsonl`（`:239-285`）。仓库布局是**跨设备共享的 `chats/` 命名空间，不是 `devices/<id>/`**（`docs/CHAT-SYNC.md:53-66`）。
- preset 身份只能从 `chats/<id>/session.jsonl` 投影：`sessionPresetOf` 读 header 与 `agent-preset/selected` 事件（`model/chatList.ts:530-568`），`filterChatPreset` 做 allow-list（`:574-592`），写口再守一次（`services/chatStore.ets:332-335`）。不从标题、工作区、`index.kind` 猜（`:45`）。

**dots 的数据来源问题已经关闭，不再作为待办**：dots 段就是同一份已发布仓库索引按 `agentPreset === 'dots'` 过滤（计划，§3.2）。**v1 不需要接远程 `sessionList` RPC**；全仓 `.ets` 对 `sessionList` 零命中，`sessionList` 只存在于插件侧（`packages/dsh-dots/src/rpc.ts:1029,1232-1236,1364-1365`、投影 `packages/dsh-dots/src/remote/projection.ts:15,169,178`），不是 App 的数据源。今天零命中是既定事实，不再是缺口；本文不再讨论接线方案。

**为什么一个外壳更便宜**：

1. 一份渲染栈 = 一份 Markdown / KaTeX / Mermaid / 分支实现；两个外壳要维护两份改动与两次升级。
2. 一份桥契约 = 一份消息形状 / 错误形状 / 委托回调表；两个外壳会有两个版本的「同一件事」。
3. 选择态、待确认态只有一份。逐行删除在 ArkUI 里刻意只有一个 `pendingId` 字符串、没有批量 API（`pages/Chats.ets:95-105,234-242`）。
4. 能力入口只声明一次。授权行是只读、fail-closed 的（`pages/panes/DotsPane.ets:99-134`），重复到第二份 shell 就会出现「这里显示已授权、那里显示未授权」。
5. 准入判据只有一个：`sessionPresetOf(...)` + `filterChatPreset`（`model/chatList.ts:526-592`；写口 `services/chatStore.ets:332-335`）。两套 shell 最容易把这段判定复制到 JS 里，直接制造第二个真相源。

**若判断错误的代价（必须诚实）**：这里的假设是「两个 segment 的消息动作与数据形状足够一致，一份桥 + 一份渲染栈就够」。如果假设错了——典型情形是 dots 需要成套的消息内动作（命令卡、实例 / grant 状态、工具状态行），而 chat 始终是纯文本分支（`docs/CLOUD-CHAT-AND-DOTS.md:75-80` 已给过 dots 事件里的 `dots/command` / `dots/result` / `tool/call` 形状）——同一座桥会开始按 `segment` 加 `if` / `switch`：一个分支带 `instanceId`、`grantState`、确认动作，另一个没有。桥就退化成「一个文件里的两个适配器」：消息形状表和错误表各两套，测试矩阵翻倍，上游 demo 每次升级都要对两段分别回归，「改一处必须同步改另一处」成为常态，§2 里「一份契约」的全部省钱理由都会消失。**回退路径**：仍保留一个 shell，把桥后面的 ArkUI 适配器拆成两个（chat 适配器 + dots 适配器），桥只做公共 JSON 封装；只有连渲染也分叉时才 vendor 第二个 bundle，并接受体积与重装成本（§6）。**observable symptom（可观测的判错信号）**：桥/外壳里出现按 segment 分叉的分支，且两个分支不再只是「显示多一行」，而是携带不同的消息 action 集合或不同 JSON 字段集（例如 dots 需要确认/拒绝语义而 chat 没有）；或者同一份 `toMessages` 输出被要求按段做不同写回。出现这个信号就要停下来重估，而不是继续往桥里堆分支。

**`unverified`**：上游 demo 是否本来就为两种场景产出两份 `dist/`（从而一个 bundle 不够）。证明方式：固定上游 commit，枚举其构建产物，确认只有一个入口 `dist/index.html` 且不存在按 segment 分叉的 bundle（`docs/HANDOFF-2026-11-28.md:117,141` 的记录指向单一入口）。

## 3. 桥按段暴露什么（含能力入口与两项配套计划）

两个 segment 都通过同一个 shell 渲染；数据来自桥，由 ArkUI 按 preset 过滤后交给它：`chat` → cloud 段，`dots` → dots 段（计划；今天是 `kind` 过滤，见 §1）。**桥保持只读**；逐行隐藏/删除入口、列表头、筛选/搜索、空态与错误态一律留在 ArkUI，外壳不渲染第二套。所有「来源」列都是 ArkUI 侧既有事实；外壳只拿渲染所需的 JSON，不自行判据、不写回。

### 3.1 cloud 段（`segment='chat'`）

| 数据 / 动作 | 来源（path:line） | 读/写 | 外壳权限 |
| --- | --- | --- | --- |
| 会话列表（列表头之外） | `services/chatStore.ets:198-226`（`chats/index.jsonl`，当前只返回 `chat` preset）、`model/chatList.ts:338-424`（折叠/解析）、`:574-592`（chat preset 准入）、`:498-514`（今天的 `kind` 分段） | 只读 | 渲染切换，不重读磁盘、不缓存第二份列表 |
| 消息 + 分支 | `services/chatStore.ets:239-285`（`chats/<id>/meta.json` + `session.jsonl`）、`model/chatList.ts:596-682`（`toMessages`） | 只读 | 渲染已导出的文本；分支只是事件关系的展示 |
| 逐行隐藏/删除入口 | `pages/Chats.ets:234-242`（`askHide(id)` 单 id）、`:438-451`（行按钮）、`:614-664`（确认 sheet）、`:743-750`（bindSheet）；写口 `services/chatStore.ets:326-384`、`model/chatHide.ts:59-97` | ArkUI 唯一写 | 只能显示一个带标签的「删除」入口并回调 ArkUI；不得自己写索引、不得合并/批量 |
| 四条失败文案 | `model/chatHide.ts:99-106`（`prepare/write/commit/push` 四句 typed 文案）；当前渲染为一条 `hideHint` 文本 + toast：`pages/Chats.ets:678-685,268-271` | ArkUI 唯一来源 | 原样显示 ArkUI 给的字符串；不得自己拼、不得翻译成第二套 |
| 列表头 / 筛选 / 搜索 / 计数 / 空态 | `pages/Chats.ets:281-298,307-382`；外壳面板的头在 `pages/panes/CloudChatPane.ets:224-237` | ArkUI | 不接管；外壳不渲染第二套头/筛选/空态 |
| 只读约束与「在电脑上继续」 | `pages/ChatDetail.ets:5-10,162-168`；`docs/CHAT-SYNC.md:8-13` | 只读 | 可显示只读提示与委托按钮，但写入仍发生在桌面端 |

### 3.2 dots 段（`segment='dots'`）

**目标语义**：dots 段 = 与 cloud **同一份** `chats/index.jsonl`，按 `agentPreset === 'dots'` 过滤；不是远程 RPC `sessionList`。今天代码仍用 `PANE_KIND = 'dots'` 做 `filterByKind`（`pages/panes/DotsPane.ets:43-44,165-183`；旧页面 `pages/Chats.ets:147,171-174` 同构），而 `listChats()` 当前只允许 `chat` preset（`services/chatStore.ets:219-225`）。把这两处改成 dots preset 准入是后续实现工作，本文不实现。

| 数据 / 动作 | 来源（path:line） | 读/写 | 外壳权限 |
| --- | --- | --- | --- |
| dots 会话列表 | `pages/panes/DotsPane.ets:170,177`；源同 `services/chatStore.ets:198-226` | 只读 | 渲染；从桥拿已按 preset 过滤的 dots 结果 |
| dots 会话详情 | `pages/ChatDetail.ets:123-143`（通用只读详情，仅传 id）；`services/chatStore.ets:239-285` | 只读 | 渲染，不上传、不发送 |
| 只读授权行 | `pages/panes/DotsPane.ets:99-134,344-350`；`services/instanceGrantStore.ets:106-116,155-163` | 只读；fail-closed | 只显示 ArkUI 给的字符串；不得读 grant store、不得 grant/revoke |
| 发指令禁用行及拒绝原因 | `pages/panes/DotsPane.ets:137-163,326-333`；文案来自 `model/remoteCommandDraft.ts:151,164-173` 与冻结闸 `model/remoteCommandGate.ts:43`（`COMMAND_WORDING`） | 只读 | 只显示禁用入口 + 原因；不得变成可发送的输入框 |

**v1 不接远程 `sessionList` feed**：见 §2；这不是桥的一行，也不是未来的桥适配计划。

### 3.3 三个能力入口：外壳只回调，永远不实现

机制：ArkUI 把「标签 + 回调委托」注入外壳；外壳只渲染标签并调用**一个具名桥回调**。本文提议的精确名字与签名（**提案，今天桥里不存在**，见 §8 的 `unverified`）：

```ts
type CapabilityKind = 'schedule' | 'scheduledTask' | 'remoteControl';

interface CapabilityAck {
  kind: CapabilityKind;
  state: 'opened' | 'cancelled' | 'unsupported' | 'error';
  reason?: string; // 只来自 ArkUI 的中文原因；外壳原样显示，不拼、不翻译
}

openCapability(kind: CapabilityKind): Promise<CapabilityAck>;
```

规则：

- 外壳只有一个 `openCapability` 声明与一个三选一的标签表；`kind` 是固定枚举，不接受字符串外的自由值，未知值按 `unsupported` 处理。
- **外壳永远拿不到能力的数据**：ack 只有 `kind` / `state` / 可选 `reason`，没有日程记录、任务列表、rrule、实例表、token、URL、grant 行或写句柄。用户去到哪里由 ArkUI 决定，外壳只知道「去了 / 取消 / 不支持 / 出错」。
- ArkUI 没有入口或能力不可用时返回 `state: 'unsupported'` + 中文 `reason`；外壳把它渲染成**灰显、不可点的禁用入口 + 原文原因**，不再发第二次回调、不缓存状态、不自行造一个假页面。若产品要求入口完全不出现，也由 ArkUI 在注入标签时不给，外壳不自行判断「有没有这个能力」。
- `openCapability` 的实现体属于 ArkUI 侧桥，不是 demo 自己实现。今天 rawfile 里已知的桥脚本是 `apps/arkui-schedule/entry/src/main/resources/rawfile/git/git-bridge.js`（`docs/HANDOFF-2026-11-28.md:28` 把它列为 rawfile 改动项）；demo 桥是否就是这个文件 `unverified`，需看到实际注入点才能证实。

| kind | 今天在 ArkUI 的位置 | 外壳能显示的入口 | 外壳禁止 |
| --- | --- | --- | --- |
| `schedule`（调整日程） | 日程面板 `pages/panes/SchedulePane.ets:1-2,26-28`（列表 + 「新建」按钮 `:1371,1384`）；导航轨 `components/shell/ShellRail.ets:68-73` | 一个 labelled affordance「日程」＋ `openCapability('schedule')`，由 ArkUI 打开既有面板 | 日程数据、勾选完成、新建表单、任何日程写入 |
| `scheduledTask`（调整本平板定时任务） | **今天没有专属 ArkUI 页面**：日程页明确不做定时（`pages/panes/SchedulePane.ets:51-54`、`pages/Index.ets:22-25`、`docs/FEATURE-BACKLOG.md:411-413,422`）；DSH 自己的定时任务在其调度器里、不在本仓（`docs/PLUGIN-GAPS.md:14`）。用户已明确选择**新增定时任务页面**，仍在计划中（§3.4） | 页面落地前 ArkUI 对 `openCapability('scheduledTask')` 返回 `unsupported`，外壳灰显；落地后才显示 labelled「定时任务」 | 任何本地定时器、任务读写、轮询、假任务页 |
| `remoteControl`（远程控制） | `pages/RemoteControl.ets:1-2`（内嵌 Web 打开电脑 DSH Web UI）、路由 `model/remoteUrl.ts:275-277`、导航轨 `components/shell/ShellRail.ets:75-80`、详情跳转 `pages/ChatDetail.ets:162-168` | 一个 labelled affordance「远程控制」＋ `openCapability('remoteControl')` | Web 组件、地址/token、配对/指纹、连接诊断 |

权限/授权不是第四个用户能力入口：今天那只是一条只读授权行（`pages/panes/DotsPane.ets:49-51,99-134,141-163`），留在 ArkUI，作为 dots 会话能否成立的**前置条件**在 §3.5 处理。

### 3.4 新增「定时任务」页面：范围（计划，未建）

用户已明确选择**新增定时任务页面**，不是塞进 `SchedulePane`，也不是外壳里的一页。本节只定范围，不实现。

**设备本地是硬规则**：定时任务每个设备独立，**不进仓库、不进 git、不做跨设备同步**；任务数据不经过 `chats/**` 或 `timeline/**`（会话与日程才走仓库）。所以计划里**没有任务同步模块**：没有东西可同步，就不会有这样一个模块。两种任务严格分域：

- **DSH 自己的定时任务**住在 DSH 自己的调度器里，桌面上可见；平板上可见只是因为**远程控制就是电脑 DSH 的那个网页**（`pages/RemoteControl.ets:1-5,26-29`、`docs/HANDOFF-2026-11-28.md:117`），平板本身不运行原生 DSH（`docs/PLUGIN-GAPS.md:43`）。本仓与插件不为它建任何东西。桌面 DSH 里那条 5 分钟巡逻也在那里——**这是边界，不是缺口**：它不在本仓、不在插件、不在本页列表里，只能通过远程控制看到。Host 的 `schedule_create` / `schedule_view` 定时任务工具注册在 app.asar、不在本仓（`docs/PLUGIN-GAPS.md:14`）；日程记录是另一个域（`timeline/<date>/records.json`，`packages/dsh-dots/src/schedule/tools.ts:159-161,218-220`、`pages/panes/SchedulePane.ets:59-62`）。
- **平板本地定时任务**属于 App，由这个新页面管理，只存在这台平板上、只在这台平板上可见。

**任务是什么**：一条任务 = 名称 + 重复规则 + 触发什么。触发面保持极窄：只在本平板 App 内显示一条本地提醒（带任务名），不发消息、不驱动桌面 agent、不调用工具或会话。本地提醒可用 `@ohos.notificationManager`（无需 AGC 开放能力），但只在 App 前台 / 刚回前台时可靠（`docs/FEATURE-BACKLOG.md:405-413`）。创建与编辑全部发生在 ArkUI，桥/外壳只读。

**平板绝不能创建或修改什么（安全红线）**：任何可用于在桌面执行任意命令的东西——`bash` / `pwsh` / shell 命令、`job_*`、`session.prompt`、远程 RPC 写动作、`grant*`、token / URL / 凭据字段、可挂 `tool-*` 插件的 preset 选择、以及任何会被桌面 agent 当成工具调用的自由 prompt；也不能给一条平板任务挂工具名、参数、文件或路径字段。一条平板本地任务只作用在本平板。依据：dots 明确不能执行 shell / 输出 token / 自行授权（`docs/CLOUD-CHAT-AND-DOTS.md:25-30`）；隔离判据是「不碰本机文件系统 / 不执行本机命令 / 不读本机环境」（`docs/CHAT-SYNC.md:302-309`）；Host 层全局工具任何 preset 都继承，只有 agent 作用域 `restrict` 能摘掉（`packages/dsh-dots/src/chatPreset/deny.ts:29-39`）；纯对话白名单只有两项（`packages/dsh-dots/src/chatPreset/allow.ts:30`）。**`unverified`**：用户所说「调整定时任务」是否包含修改既有任务的名称 / 重复规则；需产品与安全裁定窄白名单后再写页面规格。

**存在哪**：App 私有存储，不进 Git、不进导出。树里已有这类只存本机的机制：`@kit.ArkData` 的 `preferences`（`services/settingsStore.ets:4,10,504`）和 `PersistentStorage` 单键 JSON 信封（`services/instanceGrantStore.ets:4-8`），都明示「不进 Git / 不进导出」。本页用哪一个、键形状如何是计划决定；确切 API `unverified`，证实需看到新任务 store 的 `.ets` 文件及其落盘调用。

**到点时平板离线（计划决定，未实现）**：跳过这次触发，只记一个 missed-fire 标记供回前台时显示；不补跑、不通知风暴。App 本就不跑保证到点的后台定时器（`pages/Index.ets:22-25`、`docs/FEATURE-BACKLOG.md:411-413,422`），所以不承诺后台准时。

**卸载重装**：App 私有存储随卸载清除（平台行为，非本仓结论），因此**任务不跨重装存活**，除非另选一个耐久存放处。树里没有可证实的耐久存储，本文不发明一种；是否需要交由用户决定。

### 3.5 dots 的 preset 组合与 fail-closed

**规则：缺少必需 grant 的 `dots` 会话必须 fail closed**——拒绝成为 dots 会话 / 拒绝露出能力，而不是「悄悄建成一个没有能力的 dots 会话」。

树里存在的三种机制（各自能证明什么）：

1. **注册式 preset**：`ctx.agentPresets.register({id,label,description,plugins})` 只在 `docs/HANDOFF-2026-11-28.md:47` 被记载，指向 DSH Host 的 `preset-registry/src/index.ts:97`、`definition.ts:5-10`（本仓无该文件）；最小 preset = 空 `plugins`，只当标签、不改行为。全仓 `.ts` / `.ets` 没有 `agentPresets.register` 调用，也没有 `dots` preset id；本仓唯一的 preset 常量是 `CHAT_PRESET_ID = 'chat'`（`packages/dsh-dots/src/chatPreset/ids.ts:14-18`）。
2. **按实例授权表**：`services/instanceGrantStore.ets:35-36,67-167`，单个 `instance-grants.json` 键、无 token 字段、`redacted()` 是唯一渲染出口；dots 面板只读它（`pages/panes/DotsPane.ets:99-134`），view 权永不隐含 `session.prompt`（`:49-51,141-163`、`model/remoteCommandDraft.ts:164-175`）。它管的是**远程实例上的工具授权**，不是「这条会话是不是 dots」。
3. **插件的 chat 工具 deny**：`packages/dsh-dots/src/chatPreset/isolate.ts:21-31,370-421`，`deny = 已注册工具 − 白名单`，`restrict` 后再枚举可见集断言，多一个非白名单工具就抛 `E_CHAT_TOOLS_NOT_ISOLATED`；白名单只有 `ask_user_question` / `todo_write`（`chatPreset/allow.ts:30`），它是**权限上限**而不是期望可见集（正确隔离的 chat 会话可见集是**空**的）。它 **b48B 起已接线**（b55 起主路径是 chat preset scope 上的掩码，见 `docs/MODULES.md` §7.42），且只针对 chat，没有 dots 白名单。

**建议：三者都要，各管一段，不互相替代。**

- 用**注册式 preset 组合**建立 `dots` 身份：注册 `id: 'dots'`，`plugins` 只挂三个能力面确实需要的行；preset 是身份标记，不是权限证明。今天是缺口（`unverified`，见上）。
- 保留**按实例 grant 表**作为第二道闸：没有有效 grant 时 fail closed（拒绝会话成为 dots / 拒绝能力入口），不要在 UI 上表现成「一个没有能力的 dots 会话」。今天面板已经把空表 / 坏信封 fail-closed 到「未授权 / 未知」（`pages/panes/DotsPane.ets:99-134`），这是可复用的口径。
- 把现有 deny 安装器**参数化后复用到 dots**：传入 dots 专用白名单，保留 `restrict` 后的可见集断言（`packages/dsh-dots/src/chatPreset/isolate.ts:23-31,408-420`）；不能把 `CHAT_ALLOW_TOOLS` 直接套到 dots，也不需要手写静态 deny（`chatPreset/deny.ts:4-27` 已证明静态名单必然失败）。
- 理由：preset 只决定自己挂什么，Host 层全局工具任何 preset 都继承（`chatPreset/deny.ts:29-39`）；grant 表只约束远程实例工具（`services/instanceGrantStore.ets:1-16`），约束不了本机 `bash`；deny 能证明工具隔离，却回答不了「这是不是 dots 会话」「有没有实例授权」。缺任何一个都会出现「看起来是 dots、其实能力不对」的静默降级。

**`unverified`**：① 树里不存在已注册的 `dots` preset 与 dots 专用工具白名单——需看到 `ctx.agentPresets.register({id:'dots',...})` 调用、dots allow 常量与 dots 会话装配路径上的安装器调用才能证实；② 「缺少 grant」具体指哪一种 grant、在创会话时还是在调用能力时判定，现有材料没有定义——需要产品裁定后写进规格。

## 4. 必须从 vendored demo 里删除什么

上游 demo 源码**不在本仓**，所以下表是打包步骤的**硬性检查项**，依据 `docs/HANDOFF-2026-11-28.md:136,141`；具体文件清单 `unverified`，证明方式：固定上游 commit，枚举其 `dist/` 中对应模块（以及构建配置里的源引用）并逐项打勾。

| 删除 | 后果（为什么要删） |
| --- | --- |
| 所有直连 DeepSeek API 的 `services/api/*` 调用（`docs/HANDOFF-2026-11-28.md:136`） | 删完后 demo **不能和任何 API 说话**；保留一条就会绕过「桥是唯一入口」，并带回第二个真相源与网络出口 |
| API key 设置 UI 与 `localStorage` 里的 key（`docs/HANDOFF-2026-11-28.md:136`） | 没有 key 界面、WebView 存储里没有 key；否则在平板 WebView 中落明文凭据 |
| IndexedDB 持久化层（`docs/HANDOFF-2026-11-28.md:136`） | **不能本地持久化**：会话、分支、待发送全由桥提供，桥拒写；否则「demo 里的一条」和「仓库里的一条」会分叉 |
| 历史导入/导出 ZIP 的写盘路径（`docs/HANDOFF-2026-11-28.md:136`） | **不能写文件**；v1 只读展示。注意这不是本仓自己的 JSZip（那是附件按天打包，`docs/THIRD-PARTY.md:17-28`），两者不得混删 |

**MIT 许可义务（不可省）**：只 vendor 构建产物 `dist/` + 原始 `LICENSE`（含版权行），**不 vendor 上游 `src/`**；并在 `docs/THIRD-PARTY.md` 增加一条，写明名称、仓库 URL、固定 commit、MIT 许可证与落盘路径（`docs/HANDOFF-2026-11-28.md:138-142`；本仓登记格式见 `docs/THIRD-PARTY.md:1-5`）。任何「我们解释不了的第三方文件」一律不 vendor（`docs/HANDOFF-2026-11-28.md:142`）。被替换掉的 api / IndexedDB 文件若仍留在 `dist/` 里，打包步骤必须明确列出「保留/剔除」的理由（`:141`）。

## 5. 绝不能移进 demo 的东西

- **能力逻辑**：日程、平板本地定时任务、远程控制（以及授权行）的状态与动作全部留在 ArkUI（入口见 §3.3）。外壳里出现它们只能是一个标签 + 一次 `openCapability` 回调；任何实现代码迁进去，等于让平板出现第二个 DSH 控制面与第二个授权表。
- **preset 谓词**：准入只信 `sessionPresetOf(chats/<id>/session.jsonl)` + `filterChatPreset`（`model/chatList.ts:526-592`；写口复核 `services/chatStore.ets:332-335`）；今天是 `'chat' | 'other'`（`:47,526-528`），计划加 `dots`（§1）。demo 不得按标题 / 工作区 / `index.kind` 猜，也不得自己判定「这是不是云端 / dots 会话」。
- **隐藏/删除写通道**：唯一写口是 `chatStore.hideChat(id)` 的 tmp 写 + 回读 + rename + commit + push 四阶段（`services/chatStore.ets:294-384`、`model/chatHide.ts:59-97`），四句文案在 `model/chatHide.ts:99-106`。demo 只能发意图；不得写 `chats/index.jsonl`、不得产出 `unarchive`、不得碰 `chats/<id>/**`。
- **声明行（b40）**：平板新建写的是 `chat-declarations/<id>.json`（`docs/CHAT-DECLARATION.md` §3，唯一写者是 `services/chatDeclarationStore`），
  列表里的声明行由 `chatStore.listChats()` 合并 `chats/index.jsonl` 后经 `DECLARED_DETAIL` 渲染。外壳**不得**自己写这个文件、
  自己画「已请求 / 待电脑处理」行，或缓存任何「待确认」状态；要显示也只能显示 ArkUI 给的只读文本（旧 `chat-requests/**` 的请求/回执机制已于 b40 删除）。
- **任何第二真相源**：demo 自己的会话列表、IndexedDB、`localStorage` key、本地 pending 队列、平板任务列表、授权表都算。桥是唯一数据入口且拒写（`docs/HANDOFF-2026-11-28.md:136`）；`chats/index.jsonl` 是隐藏状态的唯一真相（`model/chatHide.ts:9`、`services/chatStore.ets:21`）。

## 6. 体积与重建代价

- **估计**：demo `dist/` 资产的体积增量约 **300–450 KB gzip**，**不含**我们替换后的桥（`docs/HANDOFF-2026-11-28.md:121`）。这是可行性阶段的估计，不是测量值；本仓树里未见 vendored demo `dist/` 资产（该集成仍只是可行性结论，`docs/HANDOFF-2026-11-28.md:115-123`），本文也没有对其打包。
- **怎么量真值**：固定上游 commit → 在其**独立工作树**里按它自己的构建流程产出 `dist/`（**不是**本仓的 `node scripts/build.mjs`，本轮禁止，且它会写 `packages/dsh-dots/dist`，见 `docs/HANDOFF-2026-11-28.md:13`）→ 对 `dist/` 每个文件按实际下发压缩方式（gzip，或打包实际用的压缩）逐个测 → 减去我们删除/替换的 api/IndexedDB/ZIP 资产 → 加上桥 shim → 与同一构建配置下的 HAP 基线做前后差。上游 commit 未固定前所有数字都按估计读。
- **重建代价（必须诚实）**：rawfile 改动**需要 HAP 重建 + 重新安装才能在设备生效**，vendored 资产没有逐改热更新（`docs/HANDOFF-2026-11-28.md:111`；本仓也不从外部下载/执行代码来做热更新，`docs/RELEASE-PLAN-APPGALLERY.md:73`）。
- **含义**：迭代**桥契约/ArkUI 侧适配**便宜（纯 TS + 单测，不需要 HAP）；迭代 **vendored `dist/` 或 rawfile 里的 JS** 昂贵（每次都要重建、重装、重验）。因此把尽可能多的逻辑留在 ArkUI 侧，把 `dist/` 当作冻结资产；桥 glue 若必须落在 rawfile，就按批次改，不要按单字改。

## 7. 「不做」清单（v1）

| 不做 | 依据 |
| --- | --- |
| **不做流式**：没有 push 通道；桥只返回「当前已导出的文本」。UI 必须显示「等待桌面回答」，**绝不伪造打字机效果** | `docs/HANDOFF-2026-11-28.md:131,152`；`docs/CHAT-SYNC.md:8-13` |
| **不做附件上传**：只读展示；上传仍发生在本机桌面 | `docs/HANDOFF-2026-11-28.md:133`；`model/chatList.ts:598-602`（只拼 `text` 段，图片段跳过；**2026-12-09 订正**：这句不成立——`contentText` 不读 `part.type`，`reasoning` 块也会被拼进正文，真正的实现是 `model/chatList.ts:349-372`；而 `:598-602` 现在是 `sortChats` 的注释，原指针已失效。见 `docs/VERIFICATION.md` §15.43）。**2026-12-10 订正（b59）：已修，上面的订正因此也过期**——`contentText()` 现在先读 `part.type`、只拼 `type === 'text'` 的段（`model/chatList.ts:446`），导出侧同时改成 allow-list 投影（`packages/dsh-dots/src/chats/exportChats.ts:269` / `:347`）。附件仍不上传（这条「不做」不变）。真机 `unverified`，见 `docs/VERIFICATION.md` §15.44 |
| **不做多设备冲突解决**：同一会话同一时刻只有一个写者；禁 rebase/merge/force | `docs/CHAT-SYNC.md:8-13,36-51` |
| **不做每设备 chat 身份**：`chats/` 是跨设备共享命名空间，不是 `devices/<id>/` | `docs/CHAT-SYNC.md:53-66` |
| 不做 API key 界面 / 直连 API / IndexedDB 持久化 / ZIP 写盘 | `docs/HANDOFF-2026-11-28.md:136` |
| 不做外壳内的 grant/revoke、日程写入、平板任务写入/轮询、远程控制 WebView、命令发送 | §3.3、§3.4；`pages/RemoteControl.ets:26-31`；`pages/Index.ets:22-25` |
| 不做第二份会话列表 / 第二套 preset 判据 / 第二个待确认状态 | `model/chatList.ts:526-592`；`pages/Chats.ets:95-105` |
| 不做远程 `sessionList` feed 接线（问题已关闭） | §2；`.ets` 0 命中；插件侧 `packages/dsh-dots/src/rpc.ts:1232-1236` |
| 不自建 5 分钟巡逻 / 后台定时器（DSH 的任务在 DSH 调度器里，§3.4） | `pages/Index.ets:22-25`；`docs/FEATURE-BACKLOG.md:411-413,422` |
| 不做新建会话的入口或「待创建」状态（b40 起由 ArkUI 的声明通道提供：`chatDeclarationStore.declare()` + 列表里的声明行；外壳只渲染 ArkUI 给的只读文本） | `docs/CHAT-APP.md` §9；`docs/CHAT-DECLARATION.md` §6 |
| 不做「导出最近 N 条 / 全部对话」这类过度承诺文案；今天导出的 chat 会话数为 0 | `docs/HANDOFF-2026-11-28.md:45-46,159,164` |

## 8. 未决与风险

**需要决策**

1. 是否接受 300–450 KB 资产增量（平板存储与首次加载）（`docs/HANDOFF-2026-11-28.md:150`）。
2. v1 是否确实不做附件上传（`docs/HANDOFF-2026-11-28.md:151`）。
3. ~~「等待桌面回答」的最长等待与超时文案~~：b40 起**没有「等待」这个状态**（声明写进仓库即平板侧全部动作，采纳失败只在电脑端可见），此项作废。
4. 顺序：**先把 chat / dots 的 preset 准入与导出接好、再换皮**，否则 demo 面对空仓库只能证明好看（`docs/HANDOFF-2026-11-28.md:153`）；今天 888 个会话全是 work、导出 0 条（`:45-46,159`）。
5. 逐行删除入口目前只在独立页 `pages/Chats.ets:438-451`；两个 home 面板 `pages/panes/CloudChatPane.ets:103-153` / `pages/panes/DotsPane.ets:195-245` 都没有删除按钮。换皮后是否把这条入口接进面板，需要产品裁定；外壳不得自行发明。
6. `dots` preset 的 `plugins` 组合、以及「缺少 grant」在哪一步 fail closed（§3.5）。
7. 平板本地定时任务页面：触发面与可改字段的窄白名单、离线跳过 + missed-fire 标记是否采纳、卸载重装后是否要耐久存放处（§3.4）。

**`unverified` 清单（以及证实所需证据）**

- 上游 demo 中 `services/api/*`、API key 设置、IndexedDB、ZIP 写盘的**精确文件清单**：固定 commit 后枚举 `dist/` 与构建源引用（`docs/HANDOFF-2026-11-28.md:136,141`）。
- 300–450 KB 本身：按 §6 的真实测量流程得到 gzip/brotli 逐文件数字与 HAP 前后差。
- 平板本地定时任务页的确切存储 API（§3.4）：需看到新任务 store 的 `.ets` 文件及其落盘调用。
- 平板任务允许的安全字段子集与触发面（§3.4）：需产品 + 安全裁定。
- `openCapability(kind)` 的签名与 ack 形状是本文**提案**：今天桥里没有该方法；需在 `apps/arkui-schedule/entry/src/main/resources/rawfile/git/git-bridge.js` 或其 ArkUI 注入侧出现同名实现才能证实（§3.3）。
- 已注册的 `dots` preset 与 dots 专用工具白名单（§3.5）：需 `ctx.agentPresets.register({id:'dots',...})`、dots allow 常量与装配路径上的安装器调用。
- ~~「待创建」行的文案与实现~~：**已由 b40 关闭**——没有「待创建」行；平板新建写 `chat-declarations/<id>.json`，列表里是一条带 `DECLARED_DETAIL` 的声明行（`docs/CHAT-APP.md` §9.3；`model/chatDeclaration.ts` + `services/chatDeclarationStore.ets`）。
- 外壳在 HarmonyOS WebView 上是否完整支持 KaTeX / Mermaid / 分支 / 深浅主题：需要真机验证；本轮不构建、无设备（`docs/HANDOFF-2026-11-28.md:111`）。
- 上游是否只有一个 `dist/index.html`、不存在按 segment 分叉的 bundle：固定 commit 枚举产物（§2）。

**风险**

- 两个真相源：任何能力状态、会话列表、preset 判据、待确认态被复制到 JS，都会让「壳里显示」与「仓库里的事实」分叉（§2、§5）。
- 判错「一个外壳」：若两段需要不同的消息动作 / 数据形状，桥会长成「一个文件里的两个适配器」，测试矩阵与升级成本翻倍；observable symptom 见 §2，出现即重估。
- 凭据泄漏：若远程控制被外壳实现，token 会落进 WebView/localStorage；v1 里 WebView 只属于 ArkUI 页面（`pages/RemoteControl.ets:1-2,26-31`）。
- 静默降级：dots 会话缺 grant / 工具隔离失败若被当成「能力少一点」，就违背 fail closed（§3.5；`packages/dsh-dots/src/chatPreset/isolate.ts:23-31`）。
- 单写者被破坏：demo 的编辑框若真发送，会制造第二条事件流（`docs/CHAT-SYNC.md:17-34`）。
- 许可与供应链：未附原始 `LICENSE` / `THIRD-PARTY.md` 条目、或 vendor 了上游 `src/`，都违反 MIT 归属要求（`docs/HANDOFF-2026-11-28.md:138-142`）。
- 迭代成本误判：以为改 rawfile 能热更新；事实是需要 HAP 重建 + 重装（`docs/HANDOFF-2026-11-28.md:111`）。

### 8.1 代码树与任务背景的偏差（均以 path:line 为准）

1. **远程 `sessionList` 不是 dots 的数据源**：dots 段 = 同一份已发布索引按 preset 过滤，v1 不接线；`.ets` 侧 `sessionList` 0 命中，插件侧仅 `packages/dsh-dots/src/rpc.ts:1029,1232-1236,1364-1365`、`packages/dsh-dots/src/remote/projection.ts:15,169,178`（§2）。
2. **「一个桥、两个数据源」→「一个索引、一个 preset 过滤」**：当前代码是索引 `kind` 分段（`model/chatList.ts:498-514`、`pages/panes/DotsPane.ets:177`）加只认 `chat` 的 preset allow-list（`services/chatStore.ets:219-225`）；`dots` preset 尚不存在（§1）。
3. **三种会话 vs 代码里的两种取值**：`ChatSessionPreset = 'chat' | 'other'`（`model/chatList.ts:47,526-528`），导出白名单只有 `'chat'`（`packages/dsh-dots/src/chats/index.ts:299-300`）；work / chat 有据（`docs/HANDOFF-2026-11-28.md:43-46`），dots 是产品决定、代码缺口（§1、§3.5）。
4. **三个能力入口**：远程控制有 ArkUI 页（`pages/RemoteControl.ets:1-2`）、日程有面板（`pages/panes/SchedulePane.ets:1-2,1371,1384`），**平板本地定时任务没有专属 ArkUI 入口**（`docs/FEATURE-BACKLOG.md:411-413,422`）；用户已批准新增页面（§3.4），DSH 自己的任务在 DSH 调度器里、不在本页（§3.4）。
5. **「四条失败横幅」**：代码里是四句 typed 文案（`model/chatHide.ts:99-106`），当前渲染是一条 `hideHint` Text + toast（`pages/Chats.ets:678-685,268-271`）；「四条失败横幅」是交接文档的叫法（`docs/HANDOFF-2026-11-28.md:146`）。
6. **新建会话的界面形态**：b40 已落地「声明」通道（平板写 `chat-declarations/<id>.json`，电脑端无条件采纳，没有回执、没有「待电脑处理」状态）；b35–b39 的 `chat-requests/**` 请求/回执握手已删除，`grep chat-requests` 在源码里 0 命中是**现在的正确状态**，不是缺口（`docs/CHAT-DECLARATION.md` §6）。
7. **授权表不是 preset 闸**：`services/instanceGrantStore.ets:35-36,67-167` 是 per-instance 工具授权，dots 面板只读（`pages/panes/DotsPane.ets:99-134`）；工具隔离 **b48B 接线、b55 补齐切换路径**（`packages/dsh-dots/src/chatPreset/guard.ts` 的 **preset scope `tools.restrict` 掩码**为主路径 + `agent/created` 监听器为 per-agent 兜底，`cordis.patch.yml` 的 `chat-tool-guard` 行，`isolate.ts:370-421` 的反算与可见集断言原样保留；覆盖新建 / 冷恢复 / 切 preset / 热复用 / 晚注册，期望可见集是**空**的；用户 2026-12-07 18:24:32 的重启已加载这份 `dist`（`host-load.json` 的 `distBuiltAt` = 2026-12-06 21:29:53 +08:00，**该戳是 2026-12-07 18:57 捕获的快照、每次激活都会被重写**，加载字节以 `docs/MODULES.md` §7.42 的 sha256 台账为准）；唯一授权的一次探针（2026-12-07 19:30–19:35）走路径 (b) 切 preset 已真机 PASS，但 (a) 直接铸造 / (c) 冷恢复 / 类型化拒绝仍未探针 ⇒ 那几条仍 `unverified`；装配或隔离失败 ⇒ chat 会话建不起来）。但它回答的是「这条会话里有没有本机工具」，**不回答**「这是哪条实例的会话、有没有 grant」；所以「缺 grant 的 dots 会话 fail closed」今天仍然没有现成机制，需按 §3.5 组合实现。

## 9 参考物实测（b47，2026-12-05）：demo 的元素清单与平板差距

> 本节是 §1–§8 的**补充**，不改写那些计划结论（vendor 方案、删除项、许可义务仍然有效）。
> §1–§8 写的是「打算 vendor 它的 dist」；本节写下的是**上游 demo 今天实际长什么样**（用于对齐
> 呈现，而不是授权 vendor），以及平板逐项的现状。读法：先看 §9.1 的元素表，再看 §9.2 的差距表。
> 上游：`deepseek-ai/chat-demo`（MIT），`main` 分支，2026-12-05 实读；`path:N` 是上游源码文件与行号，
> 文案逐字取自 `src/i18n/zh.ts`。它**不在本仓**，本批没有 vendor 任何文件、没有改 rawfile。

### 9.1 demo 的界面与行为元素（逐条带出处）

| 元素 | demo 的事实 | 出处 |
| --- | --- | --- |
| 外壳 | 左侧会话栏 + 右侧会话区；移动端会话栏是抽屉 | `src/app/App.tsx`（`Sider` / `Welcome` / `SessionView`） |
| 会话栏顶部 | 应用名 + 「收起边栏」；一个**整宽**「开启新对话」按钮（一次点击 → 新建并进入空会话） | `src/components/sider/Sider.tsx`（`newChat()`）、`zh.ts` `newChat: '开启新对话'` |
| 会话列表形状 | 按时间**分组**（今天 / 昨天 / 7 天内 / 30 天内），组标题 + 行；行 = 标题（无标题显示「新对话」）+ 当前会话高亮 + 行尾「更多」菜单 | `src/components/sider/Sider.tsx`、`src/services/chat/sessionGroups.ts`、`src/components/sider/SessionItem.tsx` |
| 行上的动作 | 重命名（行内输入框）/ 删除（二次确认弹窗「永久删除对话」）；**不在行上常驻删除按钮** | `SessionItem.tsx`、`zh.ts` `deleteSessionModalContentTitle` |
| 新会话的标题 | 先叫「新对话」，发出第一条消息后由服务端自动生成标题；可重命名 | `zh.ts` `untitledChat: '新对话'`；`SessionItem.tsx` 的重命名分支 |
| 欢迎页（没有选中会话） | 一句问候「今天有什么可以帮到你？」+ 输入框；移动端另有「内容由 AI 生成，请仔细甄别」 | `src/components/session/Welcome.tsx`、`zh.ts` `welcomeMessageChat250808` / `contentCaveat` |
| 会话页页头 | 标题 + 消息流 + 底部输入区（没有额外副标题行） | `SessionView`（经 `App.tsx` 装配） |
| 消息列表 | **user 右侧气泡**、**assistant 左侧整行正文**（Markdown/代码/KaTeX/Mermaid），消息之间靠间距不画分隔线 | `src/components/messages/UserMessage.tsx`（`styles.bubble`）、`AssistantMessage.tsx`（`Markdown`） |
| 消息上的动作 | 复制、重新生成、编辑提问、分支切换、朗读；只有最后一条常显动作 | `AssistantMessage.tsx` / `UserMessage.tsx` / `BranchSwitcher.tsx` |
| 输入区 | 自适应高度文本框（默认 2 行）+ 发送键；流式中变成停止键；「深度思考 / 智能搜索」两个开关；附件、语音 | `src/components/chatInput/ChatInput.tsx`、`zh.ts` `chatInputPlaceholderChat: '请输入消息'` |
| 输入行为 | 回车发送、Shift+回车换行；桌面自动聚焦、移动端不自动聚焦（避免弹键盘） | `ChatInput.tsx`（`onKeyDown` / `autoFocus={!isMobile}`） |
| 流式 / 等待 | 边收边显示；没内容时三个跳动点；可停止 | `AssistantMessage.tsx`（`waitingDot` / `stopReply`） |
| 列表/会话的失败态 | 「对话列表加载失败，请重试」/「对话加载失败，请重试」+「重试」按钮；加载中「正在加载对话...」 | `App.tsx`、`zh.ts` `sessionListLoadFailed` / `sessionLoadFailed` / `sessionLoading` |
| 空列表 | 没有单独的空态文案（新装应用就有一个空白新对话） | 同上 |

### 9.2 差距表（demo 元素 → 平板今天 `file:line` → 缺什么）

行号为本批工作树（b47 改过 `ChatDetail.ets`，其余是 b45/b46 之后的树）。

| # | demo 元素 | 平板今天 | 缺什么 / 本批决定 |
| --- | --- | --- | --- |
| 1 | 会话行：标题 + 当前高亮 + 时间分组 | `pages/Chats.ets:497` `ChatRow`（标题 + `chat`/`dots` 徽章 + 「时间 · N 条消息」）；面板行 `pages/panes/CloudChatPane.ets:194` / `DotsPane.ets:213`（标题 + 摘要） | 高亮无意义（列表页点开就离开）；**时间分组缺**。分组要在 `ForEach(this.visibleChats)` 外层再套一层组，而 `chatHideWriteScope.test.mjs` 的 WS-07 逐字钉住「行只来自 visibleChats」——改分组就得改这条活断言，本批不做，登记 |
| 2 | 「开启新对话」一次点击 → 空会话（可立刻写） | `pages/Chats.ets:826` `新建云端对话` + `components/ChatCreateSheet.ets`（标题 + 种类表单）→ 写声明 → 列表行（`DECLARED_DETAIL`）；`pages/panes/CloudChatPane.ets:339` 同 | 不能「一次点击进空会话」：声明要求 1..80 字标题、电脑采纳后才有会话；也不能立刻写（§9.3）。**不改**，因为改它要么伪造发送、要么改声明协议 |
| 3 | 删除在行尾「更多」菜单里 | 每行一个常驻 `danger` 删除按钮（`pages/Chats.ets:544`）+ 确认弹层 | 形状不同，但入口与「一次只删一条」由 `chatHide*` 测试逐字钉住；不改（改了就是削弱活断言） |
| 4 | 会话页页头只有标题 | `pages/ChatDetail.ets` `PageLayout(title, subtitle)`；b47 起副标题 = `云端对话 · 只读 · <时间>` / `dots 对话 · 只读 · <时间>`（`model/chatConversation.ts:50` `subtitleOf`） | —（已对齐；多出来的「只读」是产品事实，保留） |
| 5 | 消息：user 右侧气泡 / assistant 左侧整行 | b47 起同形：`pages/ChatDetail.ets:428` `MessageRow`（user = `FlexAlign.End` + `brand_soft` 气泡 + 宽度上限；assistant = 整行 + 「助手」小字）；工具行灰字等宽不变；消息间不再画分隔线 | Markdown / 代码块 / KaTeX / Mermaid **缺**（只渲染纯文本）。这不是排版问题，是要引入一个渲染器（§1 的 vendor 方案或自写），本批不做 |
| 6 | 底部输入区（文本框 + 发送键） | **已交付（b52）**：`tab-` 会话的底部是真输入区——`components/ChatComposer.ets`（`TextArea`（写入期间锁住）+ `N/4000` 计数 + 常驻原因行 + 失败危险行 + 警告行 + 发送键）+ `pages/ChatDetail.ets` 的 `LocalSentRows()`（b60 起本地条目 `{id: outcome.id, text}` 逐条走转录用户消息同一条渲染路径 `MessageRow('user', ...)`：普通用户气泡——右侧 `brand_soft`、宽度上限与转录气泡全同形，气泡下方**不再挂小字**、不带任何状态句，旧常量 `LOCAL_BUBBLE_CAPTION` 已删除；转录到达后由纯函数 `reconcileLocalTexts`（`model/chatList.ts:1078`）按关联键退场——带 tp-id 只认转录行 `promptId === id`（键来自导出侧发布的 `data.source.rpcId`），无 id 才按文本 + 出现顺序回退（已登记上限），blocked 的 prompt 永不进转录、永不退场；退场只发生在 `load()` 成功路径与 `refreshTranscript()` 的替换闸内，失败与 0 条刷新不碰本地条目）；能不能写由纯模型 `model/chatComposer.composerViewOf()` 判（`tab-` 命名空间 **且** 转录就绪才出现）。电脑上人建的会话仍然没有输入区：底部按**有没有远程目标**二选一（b48C 起）：有目标 → 「在电脑上继续」（`ChatDetail.ets:1006`，远程控制页，两种会话一样）；没有目标 → 一句事实（`ChatDetail.ets:1008`，句子在 `model/chatConversation.ts`） | **缺什么**：这一行的旧结论（「没有输入区，全页无 `TextInput` / `TextArea` / 「发送」，由 `bBatch.test.mjs` E3 与 `chatDemoAlign.test.mjs` CDA-07 双钉」）已被 b52 **按设计**关闭——旧主题的前提是「当时没有写通道」，现在有；CDA-07 **按名替换**（不是删除）为更强的一组：`TextInput` 在页面与组件缺席、`ChatComposer.ets` 恰好一个 `TextArea` 而 `pages/**` 零个、模型级 `tab-` 闸门（负控 `ses-…` / 正控 `tab-…`）、不得出现 `已送达` / `发送成功` / `送达` / `正在生成` / `正在输入` / `打字` / `typing` / `streaming`、`sendNow()` 不得弹 toast、不得 `setInterval`、页面字面量不得复制模型文案。**诚实的边界**：只对 `tab-` 会话；**没有回执**（气泡本身没有状态句；界面上只有输入区计数行「还在等同步带过去的消息：N 条」且只在 `N > 0` 时才画，没有「已送达」；`onPageShow` 只是重读本地已有字节，不是拉取——页面连续可见期间本页不跑同步周期，真正的拉取由 Home 既有周期触发）；**没有流式**；**回车不发送**（按钮发送，API 约束与一行改法见 `docs/CHAT-SEND-PATH.md` §6 第 4 项）；真机观感、键盘行为、点击区 `unverified`。**修复轮（评审 r1）又钉住四个页面侧事实**（**CDA-12**，`chatDemoAlign` 11 → 12 tests / 100 → 206 `assert.`）：气泡显示的是 `await` 之前捕获的那串字节、写入期间 `TextArea` 被锁住、记录没写成时有警告行（`COMPOSER_JOURNAL_WARN`，`app.color.warning`）、待恢复条数随 `onPageShow` 刷新 |
| 7 | 流式 + 停止 + 等待点 | 无流、无等待点，也不伪造（`chatDemoAlign.test.mjs` CDA-10 钉住代码里没有「正在输入 / 正在生成 / typing / setInterval」） | 没有推送通道：桥只能返回「当前已导出的文本」（§7）。**永远不**做打字机；将来最多显示「电脑上还在回答」这种由电脑写入的状态，而这需要一个回执/状态文件，属未建模块 |
| 8 | 自动标题 + 重命名 | 标题来自声明（用户输入）或 `meta.title`（电脑端导出）；无重命名 | 自动标题要电脑端在首轮后改名（`rename`），重命名要一条写通道；都不在本批 |
| 9 | 复制 / 重新生成 / 编辑提问 / 分支 / 朗读 | 只有长按复制（`copyOption`）；没有其余动作 | 重新生成/编辑要写通道；分支要事件里的 parent 关系，今天的导出投影没有稳定消息 id；朗读属语音能力。都不做 |
| 10 | 附件 / 语音输入 | 无 | §7 已定 v1 不做上传；语音不在平板范围内 |
| 11 | 列表/会话失败态：一句原因 + 重试 | `ErrorState` 三段式 + 诊断行 + 重试（列表 `pages/Chats.ets` `ErrorBlock`；详情 `ChatDetail.ets` `ErrorBlock`） | —（平板更细，是超集，保留） |
| 12 | 空列表 = 一个空白新对话 | 事实空态（`pages/Chats.ets:614` / `CloudChatPane.ets:261` / `DotsPane.ets:268`，显式 `showAction:false`）+ 声明未同步态（`ChatDetail.ets:522` `DeclaredPending`） | 产品规则要求「空态只讲事实、不给同步/导出按钮」，与 demo 的「总有一个空对话」不同；保留平板口径 |
| 13 | dots 只多一个远程控制 | **b48C 更正**：「在电脑上继续」**不再是 dots 独有**——`model/remoteCapability.ts` 的 `remoteGateStateOf().converse` 只看有没有归一化后的远程目标，云端与 dots 一视同仁（`ChatDetail.ets:714`）；dots 多出来的是按目标实例的远程控制工具授权（同一模型的 `dotsTool`：要该实例显式授予 `session.prompt`），**b53 起由纯模型 `model/dotsTargetFacts.ts` 消费**——`dotsTargetFacts()` 把「设置里的地址 → 实例表里的**唯一**目标实例 → **该实例**的授权 → `dotsTool` 判决」组合成 dots 面板要展示的两个事实，面板 `pages/panes/DotsPane.ets` 只喂事实、只渲染结果（`pages/ChatDetail.ets` 仍不消费 `dotsTool`）。dots 面板另有只读授权行（`DotsPane.ets:406`）与禁用发指令（`DotsPane.ets:388`） | 满足「dots 是超集」；发指令仍是禁用的**文字**（不是假输入框），等 `CHAT-SEND-PATH.md` §6 的前置模块 |

> 行号以 b47 最终树为准。合并评审（docs/REVIEW-b47-merged.md §5 P3-9）指出原表有 4 处漂移，已更正为：ChatDetail.ets **440**（MessageRow）/ **534**（DeclaredPending）/ **610**（ContinueOnPc）/ **644**（ReadOnlySlotNote）/ **689**（底部二选一的 gate）；Chats.ets **545**（行尾删除按钮）/ **614**（空态）；CloudChatPane.ets **237**（列表）/ **340**（新建按钮）。
> **b52 之后 `pages/ChatDetail.ets`（+259 / −37，1021 行）的 b47 行号整体后移**，表内该文件的旧行号（`:428` / `:522` / `:634` / `:668` / `:689`）不再对应工作树：当前是 `:635`（`MessageRow`）/ `:737`（`DeclaredPending`）/ `:849`（`ContinueOnPc`）/ `:884`（`ReadOnlySlotNote`）/ `:987-1010`（底部三选一）；**第 6 行已按当前值改写**（`:1006` / `:1008`）。`model/chatConversation.ts` 的 `subtitleOf` 现在在 `:95`（第 4 行的 `:50` 是 b47 旧号）。

> **2026-12-16 状态更新（b67；在此处起覆盖 §9.2 第 5 行与 §9.4 第 2 项的「缺口 / 未验证」部分，原表与原句保留）**：
> ① **Markdown / 代码块 / 表格**：Phase-1 子集已在 b64 由原生 `model/chatRender.ts` + `pages/ChatDetail.ets` 落地（不只纯文本）；**b67 追加 Phase-2a T1 GFM 管道表**，仍是原生 ArkUI（`TableBlock` → `TableRow` / `TableCell`，0 rawfile、无 WebView、无新依赖；上限 8 列 / 40 行 / 400 格 / 每格 500 字，畸形 / 超限整组原文 fail-closed 回落；表头加粗 + 品牌软底、`grid_line` 边框、逐格长按复制该格渲染文本、整表复制不在范围）。设计依据 `.tmp/b66/RENDERER-PHASE2-MEMO.md` 的 T1；证据与边界见 `docs/VERIFICATION.md` §15.49。**`docs/CHAT-APP.md` §5 已同步**。
> ② **数学（KaTeX）与 Mermaid**：**仍未实现、仍延后**——`$…$` / `$$…$$` 按纯文本，```katex / ```mermaid 围栏仍按惰性 `codeBlock` 原样显示；`.tmp/b66/RENDERER-PHASE2-MEMO.md` 的 M1（仅 display-math 的 KaTeX 0.16.22，隔离 WebView）只是**未来选项**，不是当前实现，也仍不是 v1 授权；§4 的「删除项」与 §5 的「不得移进外壳」等要求不变。
> ③ **表格真机渲染 `unverified`**：现有可用转录没有带表格的消息（语料扫描 0 表格），provider 仍 `未配置`（无 API Key），本批未合成 / 发送表格消息；故 §9.4 第 2 项的「HarmonyOS WebView 对 KaTeX / Mermaid 的支持度」问题仅对**推迟中的数学 / Mermaid 外壳路径**仍然适用，表格已改走原生 T1，不再需要 WebView 验证。

### 9.3 本批（b47）落地了什么 / 故意没落地什么

**落地**（一个模块 `mod-app-chat-demo-align`，文件清单见 `docs/MODULES.md` 的登记行）：

1. 会话页消息形状对齐 demo（user 右侧气泡 / assistant 左侧整行 / 无分隔线），并保留工具行与复制。
2. 打开会话停在最新一条（demo 的行为）：`Scroller` + `scrollEdge(Edge.Bottom)`，布局未完成时延后再滚一次。
3. 页头副标题带种类；底部按**有没有远程目标**二选一：有 → 远程出口（两种会话一样），没有 → 一句事实（`READ_ONLY_SLOT_NOTE`）。（b47 当时按种类二选一，b48C 按用户纠正改成按目标。）
4. 种类只从 store 的公开事实读——载荷用 `chatStore.loadChat()` 顺带返回的 `preset`（同一份 `session.jsonl`）、声明用 `chatStore.declarationPresetOf(id)`；读不到就留在云端（fail-closed：dots 的能力入口
   不会因为一次读失败而出现，b48C 起「能力入口」指 `dotsTool`，对话出口与种类无关）。

**故意没落地（b47 当时的清单）**：~~输入区/发送~~（**已由 b52 `mod-app-chat-composer` 交付**：`tab-` 会话有真输入区、
写共享仓库、由电脑在周期里投递；chat 工具隔离现在是 **b48B + b55 的两层接线**（preset scope 掩码 + per-agent 断言，
覆盖切 preset / 热复用 / 晚注册），它的加载已经发生（用户 2026-12-07 18:24:32 重启，`host-load.json` 的 `distBuiltAt` = 2026-12-06 21:29:53 +08:00；该戳每次激活都会重写，2026-12-07 18:57 的捕获与对拍见 `docs/MODULES.md` §7.42）；唯一授权的一次探针（2026-12-07 19:30–19:35）走路径 (b) 切 preset 已真机 PASS，而 (a) 直接铸造 / (c) 冷恢复 / 类型化拒绝仍未探针，因此它仍是**必要但不充分**的前提——
见 `docs/CHAT-SEND-PATH.md` §1 / §6 第 4 项与 `docs/MODULES.md` §7.37 / §7.42）；
时间分组（要改 WS-07 这条活断言）；Markdown 渲染（要引入渲染器）；自动标题/重命名/分支/重新生成
（都要写通道或事件关系）；流式与等待点（无推送，且不许伪造）。

### 9.4 未验证

1. 气泡/整行在真机上的观感（竖屏 673vp、横屏、大字号 ×1.5）——本批只有编译与源码级断言，
   没有设备截图；`docs/VERIFICATION.md` 的对应小节里标 `unverified`。
2. demo 的 `dist/` 体积、KaTeX/Mermaid 在 HarmonyOS WebView 的支持度（沿用 §8 的未验证清单，
   本批没有新增证据）。
   - **2026-12-16 更新（b67）**：表格已改为原生 ArkUI T1（不涉 WebView / `dist/`）；KaTeX/Mermaid 仍未实现、仍延后，WebView 支持度问题只对那条推迟的未来路径保留；表格真机渲染 `unverified`；详见本节 §9.2 表后的状态更新块与 `docs/VERIFICATION.md` §15.49。
3. 「打开停在最新」在长会话（>200 条）与冷启动下的实际时序：`scrollEdge` 在布局前的忽略行为是
   ArkUI 的既有语义，本仓没有设备级证据。
4. b52 输入区的真机行为（写盘期间锁住输入区的体感、警告行是否看得见、键盘弹起/收起与滚动位置的配合）
   一律 `unverified`——评审 r1 的 P2-1（呈现竞态）与 P3-2（记录失败警告）都只有源码级钉子，
   见 `docs/REVIEW-b52.md` §3 与 `docs/VERIFICATION.md` §15.39。
