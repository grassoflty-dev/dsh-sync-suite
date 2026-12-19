# CHAT-APP：App 侧「云端对话」只读页面（P1）

> 范围：`apps/arkui-schedule` 的**列表 + 详情**。上位设计见 `docs/CHAT-SYNC.md`（§2 数据布局、
> §5 只读浏览、§8 P1 验收）。本文只记录 App 侧落地细节：页面结构、三态文案、消息提取口径、
> 以及「什么算空态、什么算错误」——这三件事最容易被后人改回去。
> **b52 起**：详情页对**平板自己声明出来的 `tab-` 会话**多了一个真输入区（写共享仓库，再由电脑投递），
> 电脑上人建的会话仍然只读；通道设计与边界见 `docs/CHAT-SEND-PATH.md`，登记见 `docs/MODULES.md` §7.37，
> 评审见 `docs/REVIEW-b52.md`（r1 **`freeze-with-fixes — P0 0 / P1 0 / P2 1 / P3 5`**，六项已在修复轮关闭；**r2 由第二名独立评审追加在文末**）。

> **b69 起（2026-12-16）**：首页左轨合并为三节（`本地 DSH` 默认 / `日程` / `远程 DSH`），`DotsPane` / `CloudChatPane` 合并为单一 `LocalDshPane`；Dots 不再是 app 级入口，而是内嵌宿主里创建时选定的 `Dots 模式` 预设（`dots`），`chat` 预设显示名为 `官方对话`。本文 §1 / §2 / §3.1 / §4 / §5 / §9.2 / §9.3 的当时描述已按此更新，旧批次记录保留原样；宿主对端页改名 `同步会话` 与上游边界见 §10。（b73 起现行文案见下方 b73 注与 §12。）

> **b70 起（2026-12-17）**：`AI 汇总` 配置在 `本机 DSH 模型` 未配置且无 key 时**一次性**复制过去（marker `aiSeed`；清除后不再自动复制）；OpenCode Go route 由 overlay 加 `x-opencode-session` 请求头；app 自有 overlay 改为 `$DSH_HOME/ohos-app-provider.patch.yml`（app 不读写 `user-patch.yml`，宿主先加载用户层再加载 app 层）；真机 vc1000029 seed + overlay PASS，chat 因 OpenCode Go 账户配额 `QUOTA` 未取得回答。见 §11。

> **b73 起（2026-12-17）**：首页左轨 / 面板 / 宿主页现行文案为 `本机 DSH`（按钮 `打开本机 DSH`）、`同步会话`、`在电脑上新建会话`；设置根页第四行与子页标题为 `模型`（内层 `本机 DSH 模型` / `AI 汇总` 不变）。内嵌宿主设置页 `DSH-dots` 只读（`配置由平板应用管理`），宿主上游 `模型` 页由 app overlay 停用，平板唯一模型编辑处是应用内 `模型 → 本机 DSH 模型`；PC DSH 行为不变。日程按用户裁定 B 保持原生独立入口，不新增 DSH 插件日程 UI / 只读日程可见性 / 日程写入；b71 Phase B 未实现。见 §12。

## 1. 入口与路由

| 位置 | 行为 |
| --- | --- |
| 首页左轨「本机 DSH」（默认） | 合并面板 `pages/panes/LocalDshPane.ets`：`打开本机 DSH`（内嵌宿主入口）+ `同步会话（只读）` 合并列表（两种预设，行带模式徽章）+ `在电脑上新建会话`；点行 → `pages/ChatDetail`（只传 `{id}`）。旧 `dots` / `云端对话` 两节已不存在 |
| 设置页（P1 时期入口；历史记录，现行入口见上一行） | 一行「云端对话（只读 ›）」→ `router.pushUrl('pages/Chats')` |
| `pages/Chats` | 会话列表；点行 → `router.pushUrl('pages/ChatDetail', { params: { id } })` |
| `pages/ChatDetail` | 只读会话正文；返回按钮 → `router.back()` |

- **首页页头不动**：仍只有「今天」+「⚙ 设置」（`tools/test/indexHeader.test.mjs` 守着）。
- **b69 左轨**（b73 起标签改为 `本机 DSH` / `打开本机 DSH` / `在电脑上新建会话`，见 §12）：首页只有三节 `本地 DSH`（默认 / 返回目标，id `localDsh`）、`日程`、`远程 DSH`，设置齿轮不变；旧 `dots` / `cloudChat` section 值只在内存且一律回落 `本地 DSH`。
- **P1 时期的设置入口（历史记录）**：当时设置页只加一行入口，会话列表不塞进设置页（设置页是「改配置」，会话是「反复来读」）；现行主入口是上一行 `本机 DSH`。
- 路由登记：`entry/src/main/resources/base/profile/main_pages.json` **与**
  `entry/src/harmony/resources/base/profile/main_pages.json` 都要加这两页。
  后者是鸿蒙构建的实际清单（`tools/overlay.mjs` 把 `entry/src/harmony/**` 覆盖到
  `entry/src/main/**`，同路径后写者胜），漏了它 → 真机上 `pages/Chats` 路由不存在，
  且 `tools/validate-app.mjs` 规则 3 直接红（「harmony 版 main_pages 必须是共享清单的超集」）。

## 2. 代码落点

| 文件 | 职责 |
| --- | --- |
| `model/chatList.ts` | 纯逻辑（零 SDK import）：`parseChatIndex` / `sortChats` / `filterChats` / `toMessages` / `chatSummaryLine` / `formatChatTime`；b40 增 `parseDeclarations` / `mergeDeclaredRows` 与 `filterChatPreset` 的声明分支 |
| `model/chatDeclaration.ts` | b40 纯逻辑（零 SDK import）：声明 id / 路径 / 上传窄例外 / 字节构造 / fail-closed 解析 / 标题校验 / `DECLARED_DETAIL`（全仓唯一一句现状句） |
| `services/chatStore.ets` | 只读 IO：`listChats()` / `loadChat(id)`，读 `<filesDir>/git-repo/chats/**` **与** `chat-declarations/*.json`；会话载荷**一个字节都不写** |
| `services/chatDeclarationStore.ets` | b40 平板的**唯一**声明写口：`declare(title, kind)`（单飞 + 提交锁 + tmp/回读/rename/终态回读）、待恢复记录、触发既有周期 |
| `components/ChatCreateSheet.ets` | 「在电脑上新建会话」弹层正文：标题输入 + 种类选择（`官方对话` / `Dots 模式`）；声明 kind 仍 `chat` / `dots`，`declaredKind` 与提交不变 |
| `pages/panes/LocalDshPane.ets` | 首页合并面板：`打开本机 DSH` + `同步会话（只读）` 合并列表（两种预设，行带模式徽章）+ `在电脑上新建会话`；保留只读目标事实行；`DotsPane` / `CloudChatPane` 已删除 |
| `pages/Chats.ets` | 列表页：搜索、更新时间倒序、下拉刷新（先 Git 拉取再重读本地）；分段 `官方对话` / `Dots 模式`，含新建入口 `在电脑上新建会话`；页面标题 `同步会话` |
| `pages/ChatDetail.ets` | 详情：顶部固定说明（只读 / 可发消息两句都由模型出）、消息流；b52 起 `tab-` 会话底部是**真输入区**（`components/ChatComposer.ets` + 本机已写气泡；b60 起气泡与转录用户气泡同形、无小字，转录到达后按关联键退场，b64 起 ack 到达后同一气泡可带「已送达」标签），电脑上人建的会话**仍然没有输入框**；声明行渲染诚实的「内容还没同步」空态 |
| `components/ChatComposer.ets` | b52 输入区（薄渲染层）：`TextArea`（写入期间 `.enabled(!this.busy)` 锁住；b63 起 2→6 行自适应高度、b64 起超 6 行框内滚动——双参 `maxLines(6,{overflowMode:SCROLL})` + 显式 `.textOverflow(TextOverflow.Clip)`，高度封顶不变）+ 计数 + 原因行 + 失败危险行 + **记录没写成的警告行**（`app.color.warning`，排在失败行与发送键之间）+ 发送键；**自己一句文案都不写**（全部来自 `model/chatComposer.ts`），无 toast / 定时器 / 动画 |
| `model/chatComposer.ts` | b52 输入区的闸门与全部文案（冻结文案，含修复轮的非致命警告 `COMPOSER_JOURNAL_WARN`；b60 删除 `LOCAL_BUBBLE_CAPTION` 后每颗本机气泡不再另挂小字）：`composerViewOf(sessionId, transcriptReady, busy, text)` → `{visible, sendable, reason}`、`pendingFactLine(n)`；**composer 模型里没有送达词汇**（b64 起全页唯一的「已送达」标签常量 `DELIVERED_TAG` 住在 `model/chatConversation.ts`，只凭 ack 在本地气泡上渲染，见 §5） |
| `tools/test/chatList.test.mjs` | 纯逻辑单测（52 个用例 / 109 条断言，b40 另有声明合并用例；**b59 起数字已变**——新增推理 / `runtime-context` / 混合内容用例，见 §7 的订正与 `docs/VERIFICATION.md` §15.44） |

数据来源（与 `docs/CHAT-SYNC.md` §2 一致）：

```
<filesDir>/git-repo/chats/index.jsonl          ← 列表页只读这个（只追加，同 id 取最后一行）
<filesDir>/git-repo/chats/<id>/meta.json       ← 标题 / updatedAt / messageCount
<filesDir>/git-repo/chats/<id>/session.jsonl   ← 只读转录：**b59 起是导出器的投影**（保序、保 `seq`、只含六类事件；见 `docs/CHAT-SYNC.md` §2.3 订正），不是原始事件流；读侧仍按「不折叠、不重排」消费它
<filesDir>/git-repo/chat-declarations/<id>.json ← b40：平板写下的声明（还没有导出的会话载荷）
```

`git-repo` 就是 `GitSyncService.getRepoRoot()` 的那个工作副本。`chatStore` **不调用**
`getRepoRoot()`（它会 `mkdirp`，属写副作用），只用同一路径约定拼字符串 + 读文件。

## 3. 三态：空态 / 错误态 / 无匹配（文案逐字）

判据来自 `chatStore.listChats()`：**`ok:true` + 空数组 = 空态；`ok:false` = 错误态**。

### 3.1 空态（`chats/index.jsonl` 不存在，`ok:true`）

第一次进来的用户几乎必然是这个状态，所以必须**说清事实**，不能只写「暂无数据」：

**b69 更新（2026-12-16）**：页面分段改名为预设显示名，空态随之改名；旧的 `纯云端对话` / `dots 对话` 文案已不存在。

```
还没有官方对话。
先在设置里配置仓库；本页「在电脑上新建会话」可选「官方对话」，内容会随后台同步到达；电脑上以「官方对话」新建的会话也会同步过来；本页显示上次读取到的同步结果。
```

`Dots 模式` 分段（`pages/Chats.ets` 的 `EMPTY_DOTS_TITLE` / `EMPTY_DOTS_DETAIL`；两段都只陈述事实、仍不渲染按钮，见 §9.2）：

```
还没有 Dots 模式。
Dots 模式会话也可以在本页「在电脑上新建会话」（在新建弹层里选「Dots 模式」），内容会随后台同步到达；电脑上以 Dots 模式新建的会话也会同步过来；本页只读查看，暂不能发指令。
```

首页合并面板 `LocalDshPane` 另有自己的空态（`EMPTY_LOCAL_DSH_TITLE` / `EMPTY_LOCAL_DSH_DETAIL`）：

```
还没有同步会话。
先在设置里配置仓库；本页「在电脑上新建会话」可选「官方对话」或「Dots 模式」，内容会随后台同步到达；电脑上以「官方对话」或「Dots 模式」新建的会话也会同步过来；本页显示上次读取到的同步结果。
```

b46 当时改的是这两句的第二段：旧句「之后云端会话会在后台自动同步过来」把电脑写成了建造方，新句先说本机可新建（云端 / dots 各自的说法）、再说内容随后台同步到达。（b46 的旧文案已由 b69 改名 / 合并替代；历史说明保留。b73 起空态改用 `本页「在电脑上新建会话」` 的现行措辞，见 §12。）

**这两段空态不渲染按钮**（产品规则：不要有同步或导出按钮）。空态的契约是
「**空态有出路：真按钮，或没有可点的东西时给一句事实**」——这里走后者，事实句写在 `detail` 里，
并通过 `EmptyState` 的显式 `showAction: false` 退出按钮（绝不从空串推断，也不渲染禁用态）。
旧的「点插件『云端对话 → 导出全部』」指引已删除：导出是后台自动的，那句话现在是假的。

### 3.2 错误态（读文件失败，`ok:false`）

`ErrorText`（`danger` 令牌）+「重试」按钮，另给一句可执行的排查方向：

```
读取会话索引失败          ← chatStore 的 reason（detail 里也带「：<底层错误>」）
会话列表读不出来时，先确认本机已经拉取过同步仓库（设置 → 同步 → 立即拉取）。
[重试]
```

- 只有「文件存在但读不出来」（权限/IO 错误）才是错误态；**文件不存在永远不是错误**。
- 详情页的错误原因统一为「会话文件不完整」（缺 `meta.json` / 缺 `session.jsonl` / 坏 JSON），
  并给「重试」+「返回列表」两个出口。

### 3.3 无匹配（有会话，但搜索词没命中）

```
没有匹配的会话
换个关键词，或清空搜索框看全部会话。
[清空搜索]
```

与空态分开写：否则用户会以为会话被删了。

### 3.4 其它弱状态

| 状态 | 文案 |
| --- | --- |
| 列表首次读取中 | 标题栏副标题「正在读取…」+ 一行灰字「正在读取云端会话…」 |
| 详情首次读取中 | 一行灰字「正在读取会话…」 |
| 详情没有可读消息 | 「这个会话没有可读的消息内容」+「工具输出、用量统计等事件不在只读视图里展示；换个会话看看。」 |
| 详情 id 参数丢失 | 「会话 ID 缺失：请从同步会话列表重新进入」 |

## 4. 列表页（`pages/Chats.ets`）

- 骨架 `PageLayout(title:'同步会话', subtitle:…)`：返回按钮可用；副标题是「只读 · 共 N 个会话」
  （有搜索词时补「筛选出 K 个」）；页面标题 `同步会话`。
- 顶部分段（b69）：默认左 `官方对话`、右 `Dots 模式`；标签取 `model/chatConversation.ts` 的
  `KIND_LABEL_CLOUD` / `KIND_LABEL_DOTS`；新建按钮文案 `在电脑上新建会话`（两段都渲染，弹层默认 = 当前分段）。
- 搜索框：`filterChats`（**标题子串、大小写不敏感**；空/纯空白查询 = 全部），右侧「清空」。
- 列表行 = 标题（最多 2 行 + 省略号）+ 右侧「只读」徽章 + 摘要行
  `chatSummaryLine(entry)` → `2026-11-18 14:03 · 42 条消息`；行高 ≥ `TOUCH_MIN`，整行可点。
- 排序：`sortChats(entries, 'updated')`（新的在前；时间相同保持输入顺序；时间解析不到的排最后）。
- 下拉刷新（`Refresh` + `$$this.refreshing`）：**先** `syncController.pullNow()`（桥就绪时），
  **再** 重读本地文件。桥没就绪（没配仓库 / 同步内核没加载）时不报错、不 toast，
  只读本地已有内容——列表页不能因为「同步没配好」整页不可用。
- 数据全在 `@State`，`aboutToAppear` + `onPageShow` 各读一次（旋转不丢内容；从别处同步回来会变新）。

## 5. 详情页（`pages/ChatDetail.ets`）

- `PageLayout(title: 会话标题, subtitle: subtitleOf(sessionKind, updatedText, sendable))`（`meta.title` 缺失回落「云端会话」，
  `updatedAt` 走 `formatChatTime`）。b69 起标签经 `model/chatConversation.ts` 的 `KIND_LABEL_CLOUD='官方对话'` /
  `KIND_LABEL_DOTS='Dots 模式'`（旧 `云端对话` / `dots 对话` 标签不再出现），副标题为
  `官方对话 · 只读|可发消息 · <时间>` 或 `Dots 模式 · 只读|可发消息 · <时间>`；`sendable` 默认 `false`（只读）。
- **顶部固定一条说明**（在滚动区之外，滚到哪都看得见），b52 起按会话分两句、样式逐字节相同：
  只读会话 = 「这是从 Git 同步来的只读会话，不能在这里继续对话」（`model/chatConversation.NOTICE_READ_ONLY`，
  原先是页面里的字面量，b52 逐字搬进模型）；`tab-` 会话 = 「本页显示从共享仓库同步过来的记录；这里写下的消息会先进共享仓库，
  再由电脑上的 DSH 投递进这条会话。」（`NOTICE_SENDABLE`）。
- **底部**：`tab-` 会话是**真输入区**（b52）——本机已写气泡（b60 起本地条目 `{id: outcome.id, text}` 逐条走转录用户消息同一条渲染路径 `MessageRow('user', ...)`：右侧 `brand_soft`、宽度上限全同形，气泡下方**不再挂小字**，与转录里的提问在屏幕上没有区别）+ `ChatComposer`
  （`TextArea`、`N/4000` 计数、常驻原因行、发送键）。判据只有一条 `composerViewOf()`：会话 id 是 `tab-` 命名空间**且**转录就绪才出现，
  忙 / 空 / 超长 / NUL 时发送键变灰并给原因；写失败时危险色常驻一行，不弹 toast。**写盘期间 `TextArea` 被锁住**（`.enabled(!this.busy)`），
  而且气泡显示的是**在 `await` 之前就捕获的那串字节**（`const sent = this.draft`，只有 `draft === sent` 才清空）——写入期间打进来的字不会被静默吞掉，
  也不会出现「气泡有、文件没有」的一串（评审 P2-1，由 CDA-12(a)(b)(c) 钉住）。**两类失败分开画**：写盘失败 = `danger` 一行；
  记录没写成（消息已进本机仓库、只有仓库外的待恢复记录失败）= `warning` 另一行（`COMPOSER_JOURNAL_WARN`），两者绝不并成一句。
  **回车不发送**（按钮发送；理由与一行改法见
  `docs/CHAT-SEND-PATH.md` §6 第 4 项）。**送达状态只有一个、且只凭 ack**（b64）：本地气泡本身仍是普通气泡、无小字；
  ack 索引由独立的 `readAcks` 读 `chat-acks/` 建成（与转录读取互不依赖），有 ack 才在该本地气泡下显示「已送达」标签
  （`DELIVERED_TAG`，全页唯一渲染点），无 ack 绝不显示。计数行「还在等同步带过去的消息：N 条」口径同步改了：
  N = 既未进转录也未经 ack 的本地条数（`countUndelivered`；ack 已到、转录未到即退出计数——计数行可能先于转录气泡消失；
  blocked 的永留计）；只有 `N > 0` 时那一行才画，`N <= 0` 时不画、也不画「0 条」；`load()` 成功路径、
  `refreshTranscript()` 替换闸内（对账后）、发送成功与 `aboutToAppear`/`onPageShow` 都重算，失败重读保留旧值
  （b62 的「完成不清点」陈旧窗口由此修复，b64 真机 FRAME-C 已证计数清零）。转录到达后本地条目按纯函数 `reconcileLocalTexts`（`model/chatList.ts:1078`）退场：带 tp-id 只认转录行 `promptId === id` 的精确键（`promptId` 来自导出侧 `data.source.rpcId`，见 `docs/MODULES.md` §7.45），无 id 才按文本 + 出现顺序回退；**blocked 的 prompt 永不进转录、永不退场**；退场只发生在 `load()` 成功路径与 `refreshTranscript()` 的替换闸内（§5 末条），失败与 0 条刷新不碰本地条目。**其余会话（电脑上人建的）仍然没有输入框、没有发送入口**，底部那一块
  按**有没有归一化后的远程目标**二选一（b48C 起；b47 曾按会话种类二选一，已被用户纠正）：有目标 → 「在电脑上继续」（远程控制页，`ChatDetail.ets:1005` 的 `converse.visible`），**云端会话与 dots 会话一样都有**——判据是纯模型 `model/remoteCapability.remoteGateStateOf()` 的 `converse`，只与目标有关、与种类无关；没有目标 → 一句事实「本页只读：这条会话的消息由电脑上的 DSH 写入；这里显示已经同步过来的记录。」。dots 相对云端多出来的**不是对话入口**，而是按目标实例的远程控制工具授权（同一模型的 `dotsTool`：要 `kind === 'dots'`、有目标实例、且该实例的授权表里显式列出 `session.prompt`）。本页只消费 `converse`：平板解析不到「这个地址属于实例表里的哪个实例」（`instanceGrantStore.grantedTools()` 要一个 `targetInstanceId`），所以 `ChatDetail.ets:822` 的 `remoteGate()` 显式传空授权表；`dotsTool` 由**纯模型 `model/dotsTargetFacts.ts`** 消费（b53 起：它把设置里的地址、实例表投影与**目标实例**的授权组合成 dots 面板要展示的两个事实，面板（b69 起为合并的 `LocalDshPane`）只渲染结果），本页仍只消费 `converse`。种类（页头副标题用）只从 `chatStore.loadChat()` 的 `preset`（载荷已发布）或 `chatStore.declarationPresetOf(id)`（声明行，映射在纯模型 `declaredPresetOf` 里）读，读不到就是云端（fail-closed）。（b47 版式：不渲染禁用样式的假入口。）
- 排版：**对齐 demo 的形状——user 右侧气泡 + assistant 左侧整行**。只有 user 侧上气泡
  （宽度上限 `USER_BUBBLE_MAX_WIDTH`，提问通常很短，不会挤掉行宽），`我` 的身份由位置表达、
  不再重复一行角色小字；assistant / system / other 整行铺满，角色小字照旧（`助手` / `系统` / `其他`），
  长回答常有代码块与长段落，气泡会白丢 20–30% 行宽。
  **正文渲染（b64 起 Phase-1 子集）**：user 与 assistant 共用同一条 `MessageBody` 路径，纯函数 `model/chatRender.ts` 把正文解析成块/span 后渲染——行内粗体/斜体/行内代码/链接（仅样式、Phase-1 不可点、无点击处理）、标题（1–3 级）、列表（页面生成 `• ` / `N. ` 前缀）、引用、围栏代码块（等宽、不上色）；解析有上限封顶（输入/块/span/列表项四档，超限折叠保文本）。**KaTeX 与 Mermaid 围栏不渲染**——按普通围栏代码原样显示（Phase-2 决策见 VERIFICATION §15.49：数学 / Mermaid 仍未实现、继续延后）。长按复制得到的是**渲染后的文本**（SDK 把 Span 内容以富文本形式放上剪贴板，Markdown 源码不再逐字复制——已声明的行为变更，源码里无开关）。**b67 起 Phase-2a 表格**：GFM 管道表按原生 ArkUI 渲染——表头加粗 + 品牌软底、表体行 `page_background`、单元格以 `grid_line` 画格线、`Row` / `Column` 自动高度并等分列宽、单元格自动换行；上限 8 列 / 40 行 / 400 格 / 每格 500 字，畸形或超限**整组原文回落**为普通段落（不做行内解析、不丢字符）；对齐语法接受但忽略；围栏内的表格仍是代码；每格长按复制该格渲染后的文本（整表复制不在范围）；数学与 Mermaid 仍惰性；表格真机渲染 `unverified`（现有转录无表格样本，见 VERIFICATION §15.49 J）。工具行不在此列：仍是纯文本灰字一行（见下条）。输入框高度：2 行起、6 行封顶自适应，超 6 行在框内滚动（双参 SCROLL overload + 显式 Clip，真机已证；见 §2 组件行）。
- 工具调用：一行灰字（`text_secondary`）+ 等宽字体摘要 `🔧 <name>`，**不渲染参数与结果**
  （参数里常含绝对路径/命令输出；脱敏是上传侧责任，见 `docs/CHAT-SYNC.md` §7）。
  工程里没有自带等宽字体文件，`fontFamily('monospace')` 走系统通用族名：认得就等宽，
  不认得回落默认字体（不崩，仍靠灰字 + 辅助字号与正文区分）。
- **重新可见时重读转录（b59）**：`onPageShow()` 现在做两件事——先 `refreshPendingCount()`（P3-5，原有），
  再 `refreshTranscript()`（`pages/ChatDetail.ets:230-239`）；首次 show 与 `aboutToAppear` 同帧，用
  `firstShow` 跳过**转录**那一次（`:195-196`，与 `pages/Settings.ets` 同一写法；条数照旧每次都读）。
  没有新增定时器 / 轮询 / 订阅。失败（`ok:false` 或抛错）**什么都不改**——不清空已渲染的 `messages`、
  不写 `errorText`、不点亮全屏 `loading`（`:387`）；成功则落种类 / 标题 / 消息并停在最新一条。
  **b60 起同闸退场**：转录真正替换的那一刻（`incomingCount > 0 || messages.length === 0`，b59 P3-4 同一道闸）、
  以及 `load()` 的成功路径，都在同一位置调 `reconcileLocalTexts(localTexts, messages)` 把已进转录的本地气泡退场；
  被闸挡下的 0 条刷新与失败路径**不碰**本地条目（`ChatDetail.ets:347`、`:411-415`）。
  **b62/b64 增量**：非首次 show 还会请求一次到期前台周期并在完成后重读（b62，门与顺序见 `docs/MODULES.md` §7.46）；计数在 `load`/`refreshTranscript` 成功路径随对账按 ack 口径重算（b64，见底部条）。
  **诚实边界**：`onPageShow` 是「重新可见」的触发点——b62 起它可以**请求**一次周期（须过冷启动守卫/配置/五分钟冷却），但页面连续可见期间本页不跑同步周期，
  重读只显示本机仓库此刻已有的内容；真正的 pull 由 Home 的启动 / 前台每 5 分钟冷却 / 下拉刷新 / 网络恢复 / 保存触发等既有周期触发
  （见 `docs/VERIFICATION.md` §15.44 的 b61 追加）。真机表现 `unverified`（见 `docs/VERIFICATION.md` §15.44）。

## 6. 消息提取口径（`toMessages`）

`session.jsonl` 是 DSH session v4 的明文事件流（字段事实见 workspace 根
`docs/RESEARCH-session-import.md` §3.2），App 只挑「能读的东西」：

| 事件 `type` | 处理 |
| --- | --- |
| `user/message` | `data.content` → 角色 `user`；**只有来源命中白名单才展示**（`isUserAuthoredSource()`，`model/chatList.ts:425-437`）：`data.source` 缺失（`undefined` / `null` / 非对象旧形状），或非数组对象且 `source.kind.trim()` **逐字**等于 `user`；**裸数组、`{}`、非字符串 `kind`、`"USER"` 以及其它所有 kind（`runtime-context`、`time-context`、`skill-catalog`、`agent-instructions` 等）一律不展示**（丢掉，计 `skipped`）。导出侧同一张名字表 `USER_MESSAGE_SOURCE_ALLOW` / 同一个谓词（`exportChats.ts:288`、`:305-312`）；两端逐行对拍由 `apps/arkui-schedule/tools/test/chatSourceAllowlistParity.test.mjs` 钉住 |
| `assistant/message` | `data.message.content`（没有就回落 `data.content`）→ 角色 `assistant`；内容数组里只取 `type === 'text'` 的段，**没有 text 段就整行不展示** |
| `tool/call` | 压成一行 `🔧 <name>`（缺 name → `🔧 未知工具`）→ 角色 `tool`，带 `toolName` |
| `system/message` | **不展示**（DSH 系统提示词是内部指令，一行都不产出，只计 `skipped`） |
| 其它 `*/message`（如 `developer/message`） | 角色 `other`（不丢内容，也不假装是助手） |
| `tool/result`、`usage`、`header(type:"session")`、`turn/*`、`step/*`、坏 JSON | **跳过**，计入 `skipped` |

**内容两种形态都支持**（同一份事件流里会混着出现）：

1. `content` 是 **string**（旧版本 / 单段文本）；
2. `content` 是**数组** `[{type:'text', text:'…'}, {type:'image', …}]`——**只拼 `type==='text'` 的段**
   （多段用 `\n` 连接），`reasoning` / `tool-call` / `image` / 未知段一律跳过且**连 `text` 字段都不读**。

> **2026-12-09 订正（真机首证，见 `docs/VERIFICATION.md` §15.43）**：上面第 2 条的**当日写法**不成立。`contentText()`
> 只判 `part.text` 是否为字符串、**从不读 `part.type`**（`model/chatList.ts:349-372`；同文件 `:823` 的注释
> 「只拼 `text` 段」是同一处误述），所以 `{type:'reasoning', text:…}` 也被拼进正文、且排在回答**之前**：
> 真机上 `assistant/message seq=22` 渲染成「127 字英文推理 + 371 字回答」（`device/after/pull3/scrolled.json`）。
> 图片段之所以被跳过，只是因为图片块**没有 `text` 字段**，不是类型过滤的结果。缺陷登记：
> `docs/FEATURE-BACKLOG.md` §8 第 15 条、`docs/FAILURE-MODES.md` §13。代码未修（本批只登记）。

> **2026-12-10 订正（b59：两端都已修，工作树未提交，HEAD `aa9085a`）**：上面那条 2026-12-09 的缺陷**已在本批修复**，
> 而且是**两端一起修**的（只修一端都不够：仓库里已经提交的转录仍然带着旧内容）。
>
> - **导出侧（P1，先修的那端）**：`packages/dsh-dots/src/chats/exportChats.ts` 新增
>   `PUBLISHABLE_EVENT_TYPES`（`:269`）+ `publishableEventOf()`（`:347`）。发布出去的 `session.jsonl`
>   是**字段级 allow-list 投影**：`system/message`、`runtime-context` 合成 user、`reasoning` 块、`tool/result`、
>   `request/header`、`usage`、`turn/*`、`step/*` 等**一律不发**（逐类理由见文件头 `:13-28`）。
>   `meta.messageCount` 只数已发布行（`:588`），`meta.sha256` 是过滤后文本的哈希（`:589`）。
> - **渲染侧（P2，纵深防御）**：`model/chatList.ts` 的 `contentText()` 先读 `part.type`、只拼 `type === 'text'`
>   （`:446`，判定在 `:460`）；`toMessages()` 丢弃 `system/message`（`:995`）与
>   user 行里来源**不在白名单**的（`isUserAuthoredSource()` 为假，`:425-437`；丢弃点 `:965`——放行 `data.source` 缺失的旧形状，以及非数组对象且 `kind.trim()` 逐字等于 `user`；裸数组 / `{}` / 非字符串 `kind` / 其它所有 kind 一律丢；导出侧是同一张表 `USER_MESSAGE_SOURCE_ALLOW`、同一个谓词，`exportChats.ts:288` / `:305-312`，两端逐行对拍见 `apps/arkui-schedule/tools/test/chatSourceAllowlistParity.test.mjs`）；`developer/message` 仍按 `other` 渲染（`:1002`）；
>   `tool/call` 不变。**这一层不是重复劳动**：本批之前已经发布/提交的转录里仍然带着系统提示词与推理块，
>   读侧认不出来就等于永远兜不住。
> - **读侧对旧载荷的行为**：老 `session.jsonl` 里那些行被忽略（不画 `系统` 行、不画合成用户气泡、推理不进正文），
>   详情页照样能读；列表行 `N 条消息` 显示的是导出器写进索引的数字，该数字要到**下一次导出 + 拉取**才更新
>   （老载荷上仍是旧口径的 `4`，新投影是 `2`，见 `docs/CHAT-SYNC.md` §2.3）。
> - 用例：`apps/arkui-schedule/tools/test/chatList.test.mjs:297`（`system/message → 不进用户可见转录`）、
>   `:305`/`:320`（reasoning 只渲染 text 段 / 无 text 段不产出行）、`:333`（`runtime-context` 丢弃）、
>   `packages/dsh-dots/test/chats-export-privacy.test.mjs`（导出白名单 16 个 `test()`）。
> - **仍未验证**：真机屏幕上的观感（`系统` 行消失、推理不再前置、`4 条消息` 变 `2 条消息`）本批没有截图 ⇒ `unverified`，
>   由 `docs/VERIFICATION.md` §15.44 记录；ArkTS 侧只做过源码级钉子。

容错约定：**所有函数都不抛**。坏行只 `errors++` / `skipped++`；空行不算坏行；
`messageCount` 非法回落 `0`；时间解析不到时摘要写「时间未知」，不会出现 `NaN` / `undefined`。

## 7. 验证

```bash
cd apps/arkui-schedule
node ../../node_modules/typescript/bin/tsc -p tools/tsconfig.json   # 纯逻辑层编译（exit 0）
node --test tools/test/chatList.test.mjs                            # 52 用例 / 109 断言（b59 之前的读数，见下）
node tools/validate-app.mjs                                         # 8/8（JSON5/JSON 70、相对 import 712、main 静态 import 982、页面 12、rawfile/git 2）
```

> **2026-12-10（b59）**：上面第二行的「52 用例 / 109 断言」是 b59 之前的读数，本批改过 `chatList.test.mjs` 之后**数字已变**
> （本批的门数与套件结果见 `docs/VERIFICATION.md` §15.44，本文不代抄）。改名的一项是
> `'system/message → role system'` → `'system/message → 不进用户可见转录（内部提示词）'`（`chatList.test.mjs:297`，
> `messages.length === 0` / `skipped === 1`）；另加 reasoning / `runtime-context` / `[text,image]` / string 正文等用例。
> 没有削弱或删除其它既有断言。

真机验收（P1，见 `docs/CHAT-SYNC.md` §8）：平板设置页出现「云端对话」→ 列表出现该会话 →
详情能读全量（无需 zstd 解帧）→ 顶部有说明（b52 起按会话分只读 / 可发两句）、电脑上人建的会话底部无输入框。
**b52 订正**：这条 P1 口径是 b47 的；`tab-` 会话的底部今天是**真输入区**，所以「底部无输入框」只对非 `tab-` 会话成立。
b52 的真机验收一项都没有跑（平板仍跑 b48 的构建、没有装机）→ 一律 `unverified`；其中**输入区在真机上的观感 / 键盘行为 / 点击区、写盘期间锁住输入区的体感、警告行是否看得见**都没有观察过（评审 r1 的 P2-1 与 P3-2 只有源码级钉子，见 `docs/REVIEW-b52.md` §3）。

## 8. 已知边界（P1 刻意不做）

1. **不扫描 `chats/*/meta.json` 兜底**：`docs/CHAT-SYNC.md` §2.4 允许「索引缺失时扫描 meta.json」，
   P1 只读 `index.jsonl`，缺失即空态（少一条慢路径 = 少一处不一致）。要做时在 `chatStore.listChats()`
   里加分支即可，纯逻辑无需改。
2. **不校验 `sha256` / 不校验租约**：P1 只展示；租约与 sha 只在「续接」时才有意义（§3）。
3. **时间展示分两种输入**（`formatChatTime`）：
   - 带时区标记（`Z` / `±HH:MM`）→ 真实时刻，**换算到本机时区**。插件侧
     `exportChats.ts` 用 `new Date().toISOString()` 写 `updatedAt`，所以线上数据基本都是这种；
     不换算会让东八区用户看到早 8 小时的时间；
   - 不带时区标记 → 视为「记录者墙钟」，原样展示（与 `common/date.ts` 的 `formatClock` 对
     日程 `ts` 的口径一致）。
4. **`messageCount` 直接展示插件的口径**：`exportChats.ts` 写的是 `user + assistant` 消息条数
   （不是全部事件行数），所以摘要行说「N 条消息」而不是「N 个事件」。
   （**2026-12-10 订正，b59**：现在准确说法是**已发布**的 `user/message` + `assistant/message` 行数——
   合成 `runtime-context` 与只有推理的 assistant step 都已不在里面，`exportChats.ts:588`。老索引行上的数字
   要到下一次导出才变，所以平板上可能**同时**存在「老口径 4」与详情页 2 个气泡；这不是两套渲染口径，
   是索引还没刷新，见 `docs/CHAT-SYNC.md` §2.3。）
5. **不做「接管/继续对话」入口**：属 P2（导入回 DSH）之后的事；现在给入口等于给一个必然失败的按钮。

## 9 平板新建云端会话（b40 / `mod-chat-declaration`）

**需求**（用户常驻要求）：「平板也要能新建」——云端会话此前只能在电脑上以 Chat 预设创建，平板只能看。
**没有服务器、没有手动同步 / 导出按钮**：平板把一条**声明**写进**同一个已同步的 Git 仓库**，两端的既有周期
负责 commit / push / pull（平板 `runCyclePure`、插件 `runV2Cycle` 5 分钟周期）。电脑端在它自己的周期里按 `sessionId`
建会话——**没有「电脑同意」这一步**，电脑只需要在运行并拉取。设计记录见 `docs/CHAT-DECLARATION.md` §3/§6/§7。

### 9.1 一个文件、一个写者（唯一的安全边界）

```
chat-declarations/<id>.json    ← 只由平板写：新建 = 新文件；电脑端只读，零写入
```

声明（一行，LF 结尾，键序固定）：

```json
{"id":"tab-0123456789abcdef","title":"周报提纲","kind":"chat","createdAt":1796296628993,"origin":"tablet","messageCount":0,"sha256":""}
```

* `id` = `^tab-[0-9a-f]{16}$`，**必须等于文件名**；`tab-` 命名空间是安全边界（id 同时是宿主会话身份与仓库路径，
  电脑端接管时会 `rename` 这个 id），大写十六进制 / 15 或 17 位 / `session-…` / `../x` 一律在**任何宿主调用之前**拒绝。
* **声明里没有任何能力字段**：不能指定 preset（`kind` 只有 `chat` / `dots` 两个值，`kind → preset` 的映射唯一存在于
  电脑端 `packages/dsh-dots/src/chats/declarations.ts:78` 的 `presetOfKind`）、不能带 cwd / 路径 / 工作区 / 设备 id。
* **读比写更严（fail-closed）**：恰好七个键（**多一个键也拒**——多余字段是把数据偷带进共享明文仓库的通道）、标题单行且
  已 trim、1..80 字、`createdAt` 整数毫秒且非负、`origin` 逐字 `tablet`、`messageCount` 逐字 `0`、`sha256` 逐字 `''`；
  任何一条不满足 ⇒ `null` ⇒ 忽略并计数（电脑端 `E_DECLARATION_INVALID`）。
* **为什么不是 `chats/index.jsonl` 里的一行**（本批对设计稿的唯一偏离）：那个文件是导出器与平板隐藏行共用的**追加文件**，
  而桥的 `protect` 白名单**故意不含它**（没有 union，保护它就会把电脑导出的旧字节再推上去）。于是平板写进去的自己那行
  会被快进的工作树对齐**静默回退**，且没有 outbox 意图可重放；它还有整轮 schema 门禁（非五字段行 ⇒
  `index-schema-rejected` ⇒ 整轮停摆，连时间线一起）。完整证明见 `docs/CHAT-DECLARATION.md` §3.3，红证测试 T-B40-2 钉住。

### 9.2 平板写入路径（谁在什么时候写）

1. 合并面板 `LocalDshPane` 的 `在电脑上新建会话` / `pages/Chats` 的同一按钮 → 弹层 `components/ChatCreateSheet.ets`
   （标题输入 + **种类选择**：`官方对话` / `Dots 模式`，词与预设显示名逐字相同、默认 = 打开弹层时所处的分段）。
   输入框只住在这个组件里。b69 起 `DotsPane` / `CloudChatPane` 已删除，不再有各自的「新建 dots 对话」入口；
   合并面板入口默认 `initialSegment = 'cloud'`（`LocalDshPane` 的 `PANE_SEGMENT`），`pages/Chats` 仍传当前分段。
   用户在弹层里仍可改选另一种类，sheet 的切换逻辑两边共用、未动（见 `docs/MODULES.md` §7.45）。
2. `services/chatDeclarationStore.declare(title, kind)` 是**唯一**写口：单飞（双击不铸两个 id）→ 校验标题与 kind →
   取**与 `hideChat` 同一把**提交锁（`bridgeGitRunner.withWriteLock`）→ 铸不撞名的 `tab-<16hex>`（最多 3 次）→
   写 `<id>.json.tmp-<ts>` → 回读 → rename → **终态回读**。`ok:true` 只在磁盘上的字节与这条声明逐字一致之后成立；
   任何一步失败都删掉自己的 tmp、正式文件一个字节都不动，返回「声明没有写成功，没有创建任何东西」。
3. 成功后再把同一条事实记进**仓库之外**的本机待恢复记录（`<filesDir>/chat-declarations-pending.json`，见 §9.5 第 1 条），
   然后触发**既有**后台周期（`globalRefreshCoordinator.runOnce` + `syncProtocolStore`）——不是新增的同步控件。
4. 并发闸：`declare()` 是单飞的，第二次进入直接返回「上一条会话声明还在写入，请稍候再试」，零写入。

### 9.3 列表与详情显示什么

* `services/chatStore.listChats()` 把 `chat-declarations/*.json` 并到 `chats/index.jsonl` **旁边**（`mergeDeclaredRows`）：
  **导出条目永远胜出**（一份真实会话载荷比一条声明权威），声明之间同 id 先到先得。
* 声明行自带**派生** preset（声明 `chat` → 分段 `cloud`、`dots` → `dots`），因此 `filterChatPreset` 不会把它丢掉；
  它的 `updatedAt` 由 `createdAt` 换算、`messageCount` 0、`sha256` 为空。
* 声明行的详情句逐字是 b46 那一句 `已创建；内容会随后台同步到达`（`DECLARED_DETAIL`，`model/chatDeclaration.ts:62`，
  全仓唯一一份）；创建成功的 toast（`Chats.ets` / `panes/LocalDshPane.ets`）、两段列表行第二行的现状句与 `pages/ChatDetail`
  的声明行正文读的都是这一份常量，页面不许再写第二句。
  这句话陈述两件事：**(a)** 这台平板**记下了**这条会话——写声明文件、再把同一事实记进仓库之外的本机记录（§9.5 第 1 条），
  就是平板这一侧的全部动作；会话对象本身仍由 DSH 宿主在之后的同步里铸造（`docs/CHAT-DECLARATION.md` §1 判定 (b)）；**(b)** 会话内容会随后台同步到达。
  它**不是**说「电脑已经看到了」或「推送已经成功了」——点「创建」的那一刻，同步周期可能还没提交、提交了也可能还没推送出去；
  也不承诺多久会到；页面不设「处理中」这类中间态。
  电脑是否真的建成会话，平板证明不了——没有回执文件（§9.4 末行），这是设计的代价，不是遗漏。
* `pages/ChatDetail`：声明行在本机声明之后、电脑导出之前**必然**读不到 `chats/<id>/{meta,session}.json`，这是设计里的
  正常中间态。`chatStore.loadChat()` 不为它编造空会话（那会把「还没到」说成「是空的」），页面落诚实的「内容还没同步」
  空态，且本页**没有任何输入框 / 发送按钮**（不给假入口）。导出回来后 `loadChat` 成功，这一支自然不再出现。

**b46（只动文案）**：新建路径的句子重写过——句子不再把电脑写成内容出现的**前置条件**（用户反馈：平板建会话 / dots 像是在走电脑那道手续，而那道手续从来不存在）。不变的事实一个字没改：会话对象仍只能由 DSH 宿主铸造、`chats/**` 只是它的投影，见 `docs/CHAT-DECLARATION.md` §1 判定 (b) 与 §2。

### 9.4 电脑端做什么（确定性）

一个周期内的顺序是硬约束：**pull / 至多一次快进之后 → 采纳阶段 → 导出阶段 → 唯一一次 `addPaths + commit + pushMain`**
（`packages/dsh-dots/src/sync/cycle.ts` 的阶段 1.4 在阶段 1.5 之前）。采纳本身**零写入**，所以它不产生待提交路径。

| 步骤 | 规则 | 强制点 |
| --- | --- | --- |
| 跳过 | id 已有本机会话，**或**已发布（`chats/index.jsonl` 有该 id 的行 / `chats/<id>/session.jsonl` 存在）⇒ 不建会话、不改一个字节 | `adopt.ts` 的 `hasLocalSession` + `isPublished` |
| 创建 | `create({sessionId: id, agentPreset: presetOfKind(kind)})`；入参只有这两个字段（不传 cwd / workspaceId） | `adopt.ts:321-353` |
| 复核 | 返回的 id 必须等于声明 id（否则 `E_SESSION_ID_TAKEN`，**绝不 rename**）；返回带 `agentPreset` 时必须等于 `presetOfKind(kind)`（否则 `E_SESSION_PRESET_MISMATCH`，**绝不 rename**） | 同上 |
| 标题 | `rename({sessionId, title})`；失败只记说明 `E_TITLE_NOT_APPLIED`，会话仍算建成 | 同上 |
| 幂等 | ① 我们自己的本机检查；② 宿主复用**空白**命名会话（`dsh-api-session-controller/README.md:50`，条件：空白 + 同 cwd + 未被别的 owner 写过）；③ 返回 id 复核 | `adopt.ts` 头注释 |
| 重试边界 | 按 id 的失败在本进程内只尝试一次（内存闩，重启即清）；**没有**每轮配额，成功的采纳没有上限 | `CHAT_ADOPT_CODE` / `isPerIdCode` |
| 失败可见性 | 桌面面板一行一个冻结原因（`该 id 已被占用，未接管（E_SESSION_ID_TAKEN）`），同一份码→条数写进 `state.json` | `src/client.js::chatAdoptLinesOf`、`engine/settings.ts` |

**平板看不到任何一条失败码**——这是「没有回执文件」的代价，不是遗漏（`docs/CHAT-DECLARATION.md` §7.1）。

**被采纳的会话受哪一层工具隔离约束（b55）**：上表第 2 行的 `create({sessionId, agentPreset:'chat'})` 把这条会话**绑在 chat preset 那一代上**，所以它创建时就先受 **preset scope 的 `deny` 掩码**（b55 的主路径：掩码挂在 preset 自己的 scope 上，视图求值时沿整条 scope 链求交）约束，再由 `agent/created` 上的 **per-agent 断言**复核一次可见集；**之后在 GUI 里把会话切到 chat 也一样**——切换只是重写 scope 父链，掩码照样在视图求值时继承，不依赖 `agent/created` 再宣告一次（它每个 agent 只宣告一次）。两条边界必须一起读：① **已加载；路径 (b) 已真机探针 PASS，其余路径未验**：用户于 **2026-12-07 18:24:32** 自己重启了 DSH，`~/.dsh/dots/host-load.json` 的 `distBuiltAt` = 2026-12-06 21:29:53 +08:00 ⇒ 那次加载的就是 b55 的 `dist`（**这份 `host-load.json` 是 2026-12-07 18:57 捕获的快照**：该文件每次 dsh-dots 激活都会重写，`src/sync/hostLoad.ts:35-42`，同一 pid 在 19:16:45 已被重新落戳，「加载了哪些字节」以 lane-F 的 85/85 sha256 台账 + 18:27 的 pre==build1==build2 对等为准）；**唯一授权的一次探针（2026-12-07 19:30–19:35）已跑：路径 (b) 切 preset 真机 PASS**（`request/header` 里**没有 `tools` 键**（0 个工具）、模型恰好只答 `NONE`），但 (a) 直接铸造 / (c) 冷恢复 / 类型化拒绝仍未探针 ⇒ 那几条仍 `unverified`；② 一条**正确隔离**的 chat 会话，其 persisted `request/header` 工具列表**今天就是空的**——chat preset 不挂任何 `tool-*`，`ask_user_question` / `todo_write` 是权限**上限**而不是「已挂载的工具」，把它当期望可见集读会把「空」误判成「少了两个」。本节不声称任何设备证据（见 `docs/MODULES.md` §7.42、`docs/VERIFICATION.md` §15.41）。

### 9.5 白名单、已删除的东西与边界

| 位置 | 放行 | 拒绝 |
| --- | --- | --- |
| `apps/.../model/syncUploadScope.ts` | 字面量 `chats/index.jsonl`（隐藏行）与 `chat-declarations/tab-<16hex>.json` | 裸目录、子目录、`.tmp-` 残留、大写/15/17 位、`..`、空段、绝对路径、反斜杠 |
| `apps/.../rawfile/git/git-bridge.js`（`addCommit`） | 同两条整串判定 + `timeline/**` | 同上，且**不再**接受 `chat-requests/**` |
| `apps/.../rawfile/git/git-bridge.js`（`protectPathsFromJson`） | `timeline/**` 与 `chat-declarations/tab-<16hex>.json` | **故意不含** `chats/index.jsonl`（见 §9.1 末条） |
| `packages/dsh-dots/src/sync/cycle.ts`（`isConfinedSyncPath`） | `timeline/**` 与字面量 `chats/index.jsonl` | **不为声明开例外**：插件从不写它，且平板提交不带 v2 尾注，永远不会被判成「我们的领先提交」 |

**已删除（本批）**：`chat-requests/**` 的请求 + `.ack.json` 回执、24 h TTL 与 `expired` 状态/分支、每轮请求上限
`MAX_REQUESTS_PER_CYCLE`、`isConfinedChatAckPath`、平板侧请求模型 / ack 读取 / 请求 store、`ChatPendingList` 区块、
取消/撤回入口、`/model/chatAckRead.ts`。仓库历史里的旧 `chat-requests/**` **不迁移、不改写**，两端从本批起一律忽略。

**边界（不假装已解决）**：

1. **push 被拒会连工作树一起回滚**：`resetHardOrigin` 把分支与工作树对齐 `origin/main`，那一轮提交里的声明文件随之消失，
   而它不是 outbox 意图、没有东西重放它。b40 的修法不在文案里，而是把事实**另存一份在仓库之外**
   （`<filesDir>/chat-declarations-pending.json`），由 `declarationJournalStore.reconcile()` 在周期开跑前补写回工作副本、
   并在 `chats/<id>/meta.json` 出现后删除声明与记录。周期入口是 `syncProtocolStore.runConfiguredCycle()` 的第一句
   （`services/syncProtocolStore.ets:300-304`），失败绝不阻断周期；**这条链路在真机上尚未验证 → `unverified`。**
2. 一条永久失败的声明会让平板列表里那一行永远没有正文；原因只在电脑面板与 `state.json`（§9.4 末两行）。
3. 两台电脑同时采纳同一个 id 不在本批范围：本机检查是逐机的。
4. 声明写成功、`journal` 记录写失败时，`ok` 仍是 `true`（声明本身已经写好），`journal` 字段带 typed 原因——
   这条路径没有用户可见文案，属诊断信息。
5. 真机端到端「平板新建 → 电脑建会话 → 导出回来出现在列表」**尚未跑过**：需要电脑端加载新 `dist`（重启 DSH）与一台可达的平板。
   本轮唯一的 live 证据是宿主探针（`docs/VERIFICATION.md` §15.26）。

> **b68 交叉引用（2026-12-16，Stage 2；不改本节任何通道）**：本节只描述 `chat-declarations/` 的「平板新建 → 电脑建会话」声明通道。平板本地 DSH 会话的可见性走**另一条**路径：内嵌 `dsh-dots` 只暂存，平板应用把 `chat-sessions/<ownDeviceId>/<sessionId>/{meta.json,session.jsonl}` 提交到共享仓库，电脑端只读查看（`docs/CHAT-SYNC.md`「Stage 2」、`docs/DATA-CONTRACT.md` §10.2、`docs/VERIFICATION.md` §15.50）。本地 DSH 会话**不写** `chat-declarations/`；页面入口文案 `云端对话 → 本地 DSH` 保持不变。真机「真实平板本地会话 → 电脑可见」仍 `unverified`。

> **b69 交叉引用（2026-12-16）**：首页入口已合并为单一 `本地 DSH` 分段（左轨三节，默认 `本地 DSH`）；`DotsPane` / `CloudChatPane` 已删除，合并列表 `同步会话（只读）` 同时显示两种预设；`打开本地 DSH` 仍走同一本机宿主入口。Dots 不再是 app 级功能，而是内嵌宿主里创建时选择的 `Dots 模式` 预设（`chat` 预设显示名 `官方对话`），宿主首轮后拒绝切换；`pages/Chats` 的分段 / 按钮 / 空态已同步改名（页面标题仍 `云端对话`）。详见 `docs/VERIFICATION.md` §15.51、`docs/MODULES.md` §7.55 与本文 §10。

## 10 b69：Dots 作为内嵌宿主会话模式与对端页改名（2026-12-16）

> 本节只追加，记录 b69 后的**现行**状态；§1–§9 的历史批次说明保留。设计 / 全量验证见 `docs/VERIFICATION.md` §15.51 与 `docs/MODULES.md` §7.55。

- **入口**：首页左轨恰三节 `本地 DSH`（默认 / 返回目标，id `localDsh`）/ `日程` / `远程 DSH`，设置齿轮不变；旧 `dots` / `cloudChat` section 值只在内存并回落 `本地 DSH`。`DotsPane` / `CloudChatPane` 已删除，唯一合并面板 `LocalDshPane` 提供 `打开本地 DSH`、`同步会话（只读）`（`chatStore.listChats()`、两种预设、`updated` 排序 + 时间分组、行带 `官方对话` / `Dots 模式` 徽章、只读）与 `新建电脑端会话`（声明种类 `chat` / `dots`）。
- **保留**：合并面板保留原只读目标事实 `dots 权限（只读）：…`、禁用的 `发指令（…）` 与 `同步会话只读查看，暂不能发指令。`；声明流 / `ChatCreateSheet` 的校验与 typed 失败不变；`ChatDetail.ets` / `LocalHost.ets` / `LocalProvider.ets` / `SettingsApi.ets` / 两份 `main_pages.json` 未触及；chat / dots 同步、对端只读页、远程控制、声明 / prompts / acks、日程不变，会话保留冻结 preset。
- **Dots 是宿主里的模式（创建时选）**：内嵌宿主是上游 rc.3；插件只对该宿主做已声明槽位与文案改动，不修补上游。Dots 是 `dots` 预设、显示名 `Dots 模式`（`chat` 预设显示名 `官方对话`；内建 `标准模式` 继续可见）。模式只在宿主新建会话时通过预设 chip 选择；宿主在首轮后拒绝换 preset，应用没有 preset / session URL 路由、不能预选模式；界面文案绝不暗示创建后可切换。宿主新建会话的预设名单在 vc1000027 真机上观测为 6 项（含 `官方对话` / `Dots 模式`）。
- **宿主视觉标记**：插件只新增两个已声明槽位注册（既有 `main` / `sidebar.panellist` / 唯一 `settings.section` 保留，`inject` 仍 `['slots','locale']`）：`sidebar.session.row.trailing` 的行尾紧凑 `✦`（`Dots 模式` 可访问名 / title）与 `conversation.session.header.actions` 的业务蓝 `Dots 模式` pill；组件用标准 `useSessions` prop 读 `projectionValues.agentPreset`，只对 `dots` 渲染，其它 / 缺失 fail-safe 返回 `null`。宿主用 `--dsw-alias-state-business-primary` / `tertiary`；app 徽章用 `$r('app.color.brand')` on `$r('app.color.brand_soft')`（官方中性 `text_secondary` / `control_fill`），不用琥珀色。
- **对端页**：标题从 `电脑端会话` 改为 `同步会话` / `Sync sessions`；列表行与读视图按有效 preset 显示中性 `官方对话` / 业务蓝 `Dots 模式` 徽章（读侧 `peer.mode.*`；`peer.preset.*` 保留为未用键）。只读 / 无 composer / owner 标签 / 冲突标 / 来源 key 语义不变；`peer.empty` / `peer.emptyHint` / `peer.unavailable` / `peer.missing` / `peer.continueOnOwner` 仍保留 `电脑端` 措辞，标题改名是本次批准范围。
- **上游边界**：插件改不了上游原生行 DOM / 字号 / 时间 / 标题、header 布局 / 动作几何、转录 / composer / Markdown、hero chip 布局、内建预设名 / 隐藏内建、URL 路由；原生行上的模式标记在 hover / focus / 菜单打开时隐藏。改名后原生中性预设标签也读 `Dots 模式`，业务蓝 pill 是视觉区分、不是新信息（已批准）。
- **真机 / 未验证**：vc1000027 已装机并只读冒烟（详情见 `docs/VERIFICATION.md` §15.51 H）；**宿主侧栏 dots 行尾 `✦` 与会话 header pill 在真机上未观测（宿主无本地 dots 会话）→ `unverified`**；对端页模式徽章已观测。`dsh-home/sessions` shell `Permission denied`；本地会话 → PC 发布 / 平板端 / 冲突 / 预设选择后发送的持久化仍 `unverified`。

## 11 b70：本机 DSH 模型一次性自动复制、OpenCode Go 会话头与覆盖层分层（2026-12-17）

> 本节只追加，记录 b70 后的**现行**状态；§1–§10 的历史批次说明保留。完整事实见 `docs/VERIFICATION.md` §15.52 与 `docs/MODULES.md` §7.56。

- **配置来源（seed）**：应用 `AI 汇总`（`schedule_settings` 的 `aiProviderId/aiModel/aiBaseURL/aiKey`）在 `本机 DSH 模型`（`ohos_app_provider`）尚未配置且无已保存 key 时**一次性**复制过去（marker `aiSeed`：`''` / `'seeded'` / `'settled'`；同一性映射经 `AI_PROVIDERS` / `validateEmbeddedProvider` 校验；AI 汇总 store 只读）。已配置 / 已有 key 绝不覆盖并 settle；手动保存或清除 key → settle，**清除后不会再静默复制**；AI 汇总之后的改动不后台同步；AI 配不完整时静默 no-op、不写 marker。触发：宿主启动（`ensureDirs` 后、`prepareForHost` 前）、设置行摘要刷新前、`LocalProvider` 打开；单飞。
- **可见文案**：行状态仍是 `已配置` / `未配置`；`LocalProvider` 仅在 marker 为 `seeded` 时显示披露句 `当前模型与 API Key 首次从「AI 汇总」复制，仅在本机使用、未上传；清除后不会自动再次复制。`；key 在页面只显示掩码 `已保存（不显示）`，不打印、不进日志 / DSH 文件。
- **OpenCode Go 请求头**：嵌入载荷 `dsh-llm-pi-ai` 接受每 provider `headers` 字典；app overlay 仅为 `providerId === 'opencode-go'` 添加 `headers['x-opencode-session']`，值取每应用进程内存 UUID v4（`currentAiSessionId()`），头名单一来源 `AI_SESSION_HEADER`（`model/aiRequest.ts:104`），会话 id 校验 `^[\x21-\x7E]+$`；单参 `buildProviderOverlay` 对 `opencode-go` fail-closed；overlay 仍无任何 key 字段，key 只经 `DSH_OHOS_APP_API_KEY` env。
- **覆盖层文件与分层（取代 b65 旧描述）**：app 自有 overlay 为 `$DSH_HOME/ohos-app-provider.patch.yml`（归属 marker `.ohos-app-provider-overlay.marker`），**不是** `user-patch.yml`；`host.js` 按 `[user-patch.yml（若存在）, ohos-app-provider.patch.yml（若存在）]` 传给宿主，上游按 argv 顺序叠加 → 用户层先、app 层后生效（重叠的 `llm-pi-ai` / `agent-default-model` 键由 app 层覆盖）。app 从不读取 / 写入 `user-patch.yml` 内容；外来 app overlay 提示为 `检测到现有的 ohos-app-provider.patch.yml 不是本应用写入的，已保留原文件不覆盖；本机 DSH 仍可启动`；`LocalProvider` 边界句 `这里配置本应用嵌入的本机 DSH 使用的模型提供方与 API Key；不会覆盖外部手写的 user-patch.yml。` 仍为真。畸形用户 `user-patch.yml` 仍可能使宿主解析失败（既有、用户所有）。
- **真机 / 下一步**：vc1000029 真机上 seed + overlay PASS（外来 `user-patch.yml` 保留不动、app overlay 写入、行自动 `已配置`）；`官方对话` 一条消息到达 OpenCode Go 后失败于账户配额 `QUOTA`（`当前请求的额度已用尽`，非配置 / 路由错误）；`x-opencode-session` 网线存在性、本地回答 / 表格、发布与 PC 显示均仍 `unverified`。需用户充值配额或更换 provider / key 后重跑；见 `docs/VERIFICATION.md` §15.52 I/J。

## 12 b73：b71 Phase A 落地（内嵌宿主只读/冻结）+ 文案与模型页调整；日程裁定 B（2026-12-17）

> 本节只追加，记录 b73 后的**现行**状态；§1–§11 及顶部历史批次说明中的旧标签按历史保留，现行以本节为准。完整事实见 `docs/VERIFICATION.md` §15.53 与 `docs/MODULES.md` §7.57。

- **范围裁定**：b71 的 8 条建议均获批准；用户对日程的裁定为 **B「独立入口，暂不加只读」** —— 日程保持应用原生独立左轨入口，**不**做 DSH 插件日程 UI、**不**加只读日程可见性、**不**让 DSH 写日程。b71 Phase B（`chat.intent`、按电脑授权 UI、Dots 控制电脑、只读日程 B1）**未实现**，仅留下批计划；`.tmp/b71/INTEGRATION-MODEL.md` 中可选的 B1 被本裁定取代。Phase A 落地范围 = 平板内嵌宿主重复配置/工具冻结 + 文案改名 + 宿主模型页隐藏 + 版本/载荷/构建/签名/只读冒烟。
- **插件内嵌门控（PC 不变）**：`src/index.ts:162` 以 `isEmbeddedHost(process.env)`（`DSH_OHOS_APP_REPO_DIR` 去空白非空）判定内嵌宿主；内嵌时不创建远程模块（`:199`，无监听 / 配对 / 自启 / dispose 副作用）、不挂日程工具（`:312`，`timeline_list` / `timeline_add` / `timeline_summary` / `dsh_dots` 缺席）、不挂 v2 同步运行时（`:324`，无 5 分钟定时器 / outbox / clone / native-git / 会话导出）；peer export 暂存（`:342-344`）与 `inject` 不变。PC（env 不存在）保持原行为（5 个基础 effect + 4 个日程工具）；内嵌仅 3 个 effect 且无工具。
- **RPC 冻结与 `E_EMBEDDED_READONLY`**：`src/rpc.ts:243` 的 `embeddedHost` 选项；内嵌只放行 `getState`、`chatPresetInfo`、`peerList`、`peerRead`（`:336-346`），其余 action（含 `saveSettings` / `testConnection` / `push` / `preview` / `apply` / `listSnapshots` / `rollback` / `previewDiff` / `rollbackPreview` / `remote*` / `pairing*` / `instanceList` / `session*` / `sessionPrompt` / `chatExport*` / 未知 action）在触碰 store / queue 前统一返回 `E_EMBEDDED_READONLY`，message 逐字 `本机 DSH 内嵌宿主中不可用：同步仓库、远程控制与实例配置由平板应用管理`，无 `details` / 路径 / token（`:1443-1448`）。内嵌 `getState` 只回 `{embeddedHost:true,status,hints}`（`:486-502`，无 token / settings / snapshots / 可编辑字段）；PC 的 `getState` 形状、未知 action `E_UNKNOWN_ACTION` 等不变。错误码已在 `docs/CONTRACT.md` §2.3 登记；**仅 RPC 层，非模型可见工具错误**。
- **设置页只读面板**：客户端 `src/client.js` 在 `getState` 未决前只渲染中性加载态（无输入 / 按钮 / 折叠分组），失败或拒绝时 fail-closed 保持中性（不回落 PC 编辑器）；仅当响应严格 `embeddedHost === true` 时渲染 `EmbeddedReadOnlyPanel`（`:1975`）：标题 `配置由平板应用管理` + 三行归属指针 —— `模型与 API Key：由平板应用管理（应用内 设置 → 模型 → 本机 DSH 模型）` / `同步仓库与令牌：由平板应用管理（应用内 设置 → 同步仓库）` / `远程控制与配对：由平板应用管理（应用内 设置 → 远程实例）` + 说明 `本机 DSH 内嵌宿主不会启动插件自身的同步、远程监听或日程工具；电脑端行为不变。`；无输入框 / 按钮 / 详情 / 二维码（`:55-60`、`:244-248` 双语键；`:1975-1990`、`:2003-2014`、`:2015-2064`）。PC 就绪后仍走原编辑器（`getState` 只发一次）；5 个槽位注册不变；locale 143→148 键且 zh/en 一致。真机上该面板尚未打开观察（`unverified`，见 §15.53 H）。
- **应用文案（现行）**：左轨 `本机 DSH` / 日程 / `远程 DSH`；`LocalDshPane` 标题 `本机 DSH`、操作 `打开本机 DSH`（失败 toast `打开本机 DSH 失败：…`）、`在电脑上新建会话`、标题 `同步会话（只读）`；`LocalHost` 加载/失败标题 `本机 DSH`；`ChatCreateSheet` 标题与 `Chats` 新建按钮 / 空态均 `在电脑上新建会话`；`Chats` 页面标题 `同步会话`，`ChatDetail` 缺 id 提示 `会话 ID 缺失：请从同步会话列表重新进入`；设置根页第四行与 `SettingsApi` 标题均 `模型`；内层 `AI 汇总` / `本机 DSH 模型` 与 `同步仓库` / `远程实例` / `数据导入导出` 不变。保留项：legacy fallback `pages/Index.ets:1272,1279,1295` 的 `纯云端对话` / `与 dots 对话` 不可达、`EntryAbility` 加载 `pages/Home`；范围外残余 `云端会话`（`Chats.ets:723` / `ChatDetail.ets:127`）与 `DECLARED_DETAIL` 未改。
- **宿主模型页隐藏（app overlay）**：`model/embeddedProvider.ts` 的 overlay 第三行 `{id:'ui-settings-models',disabled:true}`（`:367-373`），两个 builder 均恰好 3 行；仅停用上游 `dsh-web-app` 的 `ui-settings-models` 设置 UI（载荷 `dsh-web-app/cordis.patch.yml:335-336` 有该行），无 key 字段，所有权 / marker / 提示 / 清除 / 校验逻辑与 OpenCode Go 头行为不变。该 overlay 只由内嵌 `host.js` 加载，PC DSH 不加载。真机隐藏效果未观测（静态证据，`unverified`）。
- **评审 / 测试 / 构建**：独立评审 `review-b73` **PASS-WITH-NOTES**（P2-1 首帧挂 PC 编辑器并自动触发 pairing RPC → 已在 fix 中关闭；P3 的额外 `getState` 已随 seed 修复；`E_EMBEDDED_READONLY` 文档登记为本批；Models 隐藏仅静态）。增量评审 `review-b73-fix`：**P2-1 CLOSED**；新 P3 `loginName` 在 PC 鉴权失败后未从 `seedState.settings.username` 回填，已接受不修；PC `getState` 失败改中性态直到重开设置属预期 fail-closed。门：插件全量 **1460 / 1455 pass / 0 fail / 5 skipped**（修复后，`TGR-04` PASS）、定向 7 文件 **60/60**；app `tsc` exit 0、全量 **4202 / 585 suites / 4202 pass / 0 fail / 0 skipped**（含 `OH3` / `OH3b`）、定向 **364/364**、`validate-app` **8/8**、overlay `applied=false` / `orphans=0`。载荷 refresh 后恰好 5 个 `dsh-dots` 文件变更，构建 / 签名 vc1000030，签名后 HAP 已装平板；**真机只读冒烟仅步骤 a（Home / 左轨 / 面板文案 / 3 行同步会话）通过，步骤 b–e 因设备被外部接管并进入 SLEEP（LID / 皮套）未跑，全部 `unverified`**（见 §15.53 F、H）。

## 13 b74：b71 Phase B 落地（chat.intent 应用桥 + 按电脑授权开关 + dots 预设级工具）（2026-12-18）

> 本节只追加，记录 b74 后的**现行**状态；§1–§12 及顶部历史批次说明中的旧标签按历史保留，**现行以本节为准**（例如 §12 的 `范围外云端会话残留未改` 自本批改为 `同步会话`）。完整事实见 `docs/VERIFICATION.md` §15.54 与 `docs/MODULES.md` §7.58。

- **范围 / 裁定**：用户批准 b71 Phase B 全部 5 项 —— 2 个工具（不设 `chat_targets`）、复用 `session.create` / `session.prompt` 授权、只暴露 ack 可证事实、ArkTS `chat.intent` 能力 + 插件最小邮箱客户端、独立 `mod-app-copy-b74` 文案 / 回填；`DECLARED_DETAIL` 不变。日程仍按裁定 B 不加只读。b73 的内嵌冻结 / 只读面板 / `E_EMBEDDED_READONLY` 保持，**无 PC 侧插件代码改动**。
- **应用桥 `chat.intent`**：内嵌宿主 ArkTS 能力（`embeddedHostCapabilities.ets:7,188`，仅内嵌、`node::Start` 前注册；能力清单 8 已实现 + 7 待实现 = 15，`chat.intent` 最后）。action：`targets`（仅已配对行 + 实时 `canCreate` / `canPrompt`，无 URL / token）、`create`（`targetInstanceId,title,intentId,kind:'dots'` → `declarationId` + `accepted:true`）、`prompt`（`targetInstanceId,sessionId,text,intentId` → `promptId` / `sessionId` + `accepted:true`）、`status`（带 `intentId` 回 `intentKind` / `target` / `accepted:true` / `declarationId?` / `published?` / `promptId?` / `sessionId?` / `acked?` / `delivered?` / `transcribed?`；不带时回目标 + `recent` 有界 20）。handler 永不抛，错误固定 `{ok:false,error:{code,message}}`；码集 `E_INTENT_BAD_ARGS` / `E_INTENT_TARGET_UNKNOWN` / `E_INTENT_TARGET_NOT_PAIRED` / `E_INTENT_NOT_GRANTED` / `E_INTENT_SESSION_UNKNOWN` / `E_INTENT_SESSION_NOT_DOTS` / `E_INTENT_ID_REUSED` / `E_INTENT_JOURNAL_UNAVAILABLE` / `E_INTENT_BUSY` / `E_INTENT_WRITE_FAILED`（插件侧另有 `E_INTENT_BRIDGE_UNAVAILABLE`），已登记在 `docs/CONTRACT.md` §2.3 与 `docs/FAILURE-MODES.md` §14。
- **应用仍是唯一 git 写者**：`chatIntentService.handle` 只调用既有 `chatDeclarationStore.declare(title,'dots')` 与 `chatPromptStore.send(sessionId,text)`；不新增仓库路径 / 上传白名单；宿主工具不写 `chats/`、`chat-declarations/`、`chat-prompts/`、`chat-acks/`；`chat-declarations/<tab>.json` / `chat-prompts/<tab>/<tp>.json` 形状不变（见 `docs/CHAT-SEND-PATH.md` §8、`docs/CHAT-SYNC.md` 追加）。
- **幂等日志**：`<filesDir>/chat-intents.json`（应用私有、仓库外；原子 tmp→回读→rename→回读；version-1 信封；有界 200；损坏 fail-closed `E_INTENT_JOURNAL_UNAVAILABLE` 写前拒绝）。同 id + 同载荷回放不二次写；不同载荷 `E_INTENT_ID_REUSED`；布局成功后日志追加失败 → accepted + 非致命 `journalWarning` 逐字 `意图已写入，但本机幂等记录没有写成；重试同一请求可能再写一次`（插件精确等值透传并渲染 `警告：…`）。
- **校验规则（fail-closed）**：目标 `inst-16hex` 存在于 `instances.json` 且已配对（token + `pairingInstanceId` 或 TLS 指纹）；`create` 需有效 `session.create`、`prompt` 需有效 `session.prompt`（`isGranted` 现查）；`titleProblem` / `textProblem`；`prompt` 的 `sessionId` 为 `tab-16hex` 且有 dots 证据（声明 / 待处理声明日志 kind dots / 已发布转录 `agentPreset:'dots'`）；回放前重新校验目标 / 配对 / grant / 会话。
- **只暴露 ack 可证事实**：`accepted` 仅表示"声明 / prompt 已写入并触发既有同步周期"，**不代表送达**；`acked` / `delivered`（`delivered === acked`）/ `transcribed` / `published` 均来自本机既有事实（ack 文件、转录、导出），无 ack 不显示"已送达"、不伪造 failed / queued；PC 侧失败码不进平板。
- **按电脑授权开关**：`设置 → 远程实例` 仅在可配置 + **已配对**行显示两个开关 —— **`允许 Dots 在电脑上新建会话`**（`session.create`）与 **`允许 Dots 继续已创建的 Dots 会话`**（`session.prompt`）；默认关闭；确定性 grantId `dots-<instanceId>`；两开关均关撤销；无只读查看开关；写失败显示 typed 原因并重读 store 事实；改地址 / id（rekey）与删除时撤销；未配对行无开关；复用 `instance-grants.json` / `instanceGrantStore`，无新 store / 工具 id；插件侧死 `dots-instances.json` / `instance-grants.json` 不读不写（说明见 `docs/REMOTE-INSTANCES.md` §8）。
- **插件工具（dots 预设级）**：新 `packages/dsh-dots/src/chatIntent/{types,mailbox,tools}.ts` + 重建 `dist/chatIntent/**`；`cordis.patch.yml` 在 dots 预设 `plugins` 内（compaction 前）新增 `chat-intent-tools` 行；`package.json` 导出 `./chat-intent-tools`；chat / standard 预设不变。环境门 `DSH_OHOS_MAILBOX`：缺失 / 空白 → 模块惰性（零工具、零 ctx 访问、零 fs I/O，**PC 行为不变**）；存在 → 恰两工具 `chat_intent` / `chat_status`，中文描述 / 固定渲染，`chat_intent` 的错误渲染 `意图请求未受理：<code>\n<message>`、`chat_status` 为 `状态查询未受理：…`，无回执文案 `没有回执只表示尚未证明送达，不代表失败。`；不 import `@dsh-ohos`；不涉及远程 RPC / 同步 / 日程代码。
- **文案 / 回填**：`pages/Chats.ets:723`、`pages/ChatDetail.ets:127` 的 `云端会话` → `同步会话`；`DECLARED_DETAIL` 不变；PC 设置 `loginName` 从 `seedState.settings.username` 回填（`client.js` 初始化 + `dist/client.js` 重建）。既有 `docs/UI-DESIGN.md` 末尾追加本批说明。
- **评审 / 修复 / 构建 / 门**：`review-b74` **FAIL**（P1 静态 `handle` + 联合 `.code`；P2 `journalWarning` 被 sanitizer 丢弃；P3 三项接受）→ 修复（单例注册、显式 casts、`INTENT_JOURNAL_WARNING` 透传 + CI-14/15）；`fix-b74-import` 补 `IntentArgsResult` 导入；`review-b74-fix` **PASS-WITH-NOTES**（N1 构建待复跑 → 后通过）。构建两次失败（`build-20261218-194644.log` 3 错误；`build-20261218-202505.log` 缺导入）后第三次 `build-20261218-203638.log` 成功（CompileArkTS 20 s 540 ms、BUILD SUCCESSFUL 51 s 170 ms、0 ERROR）。门：应用 `tsc` exit 0、定向 **66/66**、全量 **4268 / 597 suites / 4268 pass / 0 fail / 0 skipped**；插件定向 **26/26**、全量 **1476 / 1471 pass / 0 fail / 5 skipped**；`validate-app` 8/8、overlay `applied=false` / `orphans=0`；载荷 / 签名 vc1000031（未复制 `dist-harmony`）。
- **真机 / `unverified`**：vc1000030 上 b73 冒烟步骤 b–e 已 **PASS**；一条 `官方对话` 消息仍 `QUOTA`（`device` / `device2` / `device3`；`device3` 查明仅 `AI 汇总` 有 `测试`，`本机 DSH 模型` 子页无 `测试`；干净重启后仍 `QUOTA`，未发布）。**vc1000031 安装 / smoke 已 PASS**（`.tmp/b74/device4/REPORT.md`）：预检可达、0 锁屏节点、电量 92%；签名 HAP `ed189f5f…` / 152,671,747 B 重算一致；单次 `install -r` exit 0；版本 1000030→1000031、`updateTime` 1797515670304→1797598002023、`installTime` / `firstInstallTime` 不变；timeline 21 文件 sha `1595d03a…` / 探针 `b8b54c91…` / 计数 7/10/10 不变，`chat-sessions/` / `peer-export/` 缺席；Home / rail PASS；授权开关 PASS（`desktop-pvrp3qs` 两开关默认 OFF、ON→OFF 回读、系统 Back→重开两开关仍 OFF、未配对行无开关、helper 说明逐字一致）；`模型` PASS（`本机 DSH 模型` `已配置`、`AI 汇总` `未测试`）；内嵌宿主只读面板 sanity PASS（无 Models 导航，`DSH-dots` 面板 `配置由平板应用管理` + 3 行 + 说明、无可编辑控件）；最终 vc1000031、pid 56283、`AWAKE`、电量 91%、停在 Home；PC DSH PID 18092 未变 → `unverified-awaiting-user-restart`。仍 `unverified`：代理工具端到端、预设 scope 可见性、授权跨应用进程重启持久（仅 Back→reopen 验证）、写失败重读 / rekey 撤销、发布 / PC 显示；PC DSH 需用户重启（PID 18092 早于构建）；R-1 外部 clone 的 `payload/host.js` 仍待提交。

## 14 b75：手动从「AI 汇总」重新带入 + 从电脑同步非密钥模型配置（2026-12-18）

> 本节只追加，记录 b75 后的**现行**状态；§1–§13 及顶部历史批次说明中的旧标签按历史保留，**现行以本节为准**。完整事实见 `docs/VERIFICATION.md` §15.55 与 `docs/MODULES.md` §7.59。

- **范围 / 裁定**：用户对 b75 备忘录选择 **BOTH**：**B** 手动从「AI 汇总」重新带入本机 DSH 模型 + **A** PC 非密钥配置镜像 + 应用手动应用。API Key 永不进仓库；选项 C（加密封存密钥进仓库）否决。自动 seed 仍只执行一次；两按钮都只显式点击，不自动 / 不定时。
- **B 控件**：`设置 → 模型 → 本机 DSH 模型` 子页新增按钮 **`从「AI 汇总」重新带入`** + 帮助文案逐字 `从「AI 汇总」自动带入本机 DSH 模型仅在首次未配置时执行一次；之后修改「AI 汇总」不会自动同步，需先在「AI 汇总」填写并保存，再点『从「AI 汇总」重新带入』。「AI 汇总」的「测试」只检查该处表单/存储，不代表本机 DSH 宿主已使用该配置；退出应用并重新打开后生效。`；仅显式点击。读取**已保存**的「AI 汇总」（`settingsStore.load`，不读未保存表单；store 只读），经既有 `mapAiSourceToEmbeddedDraft` + `validateEmbeddedProvider` 映射 / 校验；有效 → 覆盖 `providerId/model/baseURL/apiKey` 并置 `aiSeed='settled'`（自动 seed 此后不再触发；已 settled / 已配置仍允许；源有 key 时覆盖 key）；无效 / 不完整 → `未带入：AI 汇总配置不完整或不支持，请先在「AI 汇总」填写并保存。`；读取失败 → `读取「AI 汇总」配置失败，未带入；请稍后重试。`；写入 / 回滚失败 → `写入本机 DSH 模型配置失败，未带入；请稍后重试。`；成功 → `已从「AI 汇总」重新带入本机 DSH 模型；退出应用并重新打开后生效。`；失败零写入；密钥不记录 / 不显示 / 不返回。自动 seed 披露句 `当前模型与 API Key 首次从「AI 汇总」复制，仅在本机使用、未上传；清除后不会自动再次复制。` 逐字不变（仅 marker `seeded` 显示）；行状态仍 `已配置` / `未配置`。
- **A 控件**：同一子页新增按钮 **`从电脑同步模型配置`** + 帮助文案逐字 `『从电脑同步模型配置』只读取共享仓库 config/nonsecret.json 中的非密钥配置（提供方、模型、接口地址），不会读取或写入 API Key；本机 DSH 模型需已保存 API Key，电脑需已更新并运行同步插件并同步共享仓库。退出应用并重新打开后生效，API Key 始终只存本机。`；仅显式点击；只读本地工作副本 `<filesDir>/git-repo/config/nonsecret.json`（应用不写 / 不触发同步 / 无定时器）；严格 6 键 schema / UTF-8 ≤1024 B / 额外键（含 headers / 凭据）拒绝；`baseURL` 正则 `/i` 接受写者大写协议并归一（`HTTPS://Example.test/v1` → `https://example.test/v1`）；provider 必须恰为 `deepseek` / `opencode-go` / `codex` / `openrouter` / `custom` 之一（无静默映射；`dsh-opencode-go` / `deepseek-official` 拒绝；不回显不可信 id）；本机 API Key 必须已保存且保持不写不动（`replaceKey=false`）；仅应用 `providerId/model/baseURL` + marker `settled`；拒绝 / 成功文案见 `docs/FAILURE-MODES.md` §15，成功句 `已应用电脑同步的模型配置：<providerId> / <model>；退出应用并重新打开后生效；API Key 仍只存本机。`；无自动应用 / 覆盖。
- **存储 / 通道**：仍只有 app 本地 `ohos_app_provider`（`providerId/model/baseURL/apiKey/aiSeed`）与「AI 汇总」`schedule_settings`；无新仓库外配置存储、无新 RPC / 桥能力 / 定时器。A 镜像 `config/nonsecret.json` 在共享仓库，由 PC 插件在 v2 5 分钟周期写入，应用只读（单向；上传范围与桥白名单仍排除 `config/**`，应用永不写）。
- **「测试」/ 重启语义**：DSH 子页仍无 `测试`；「AI 汇总」的 `测试` 只检查该处表单 / 存储，不代表本机 DSH 宿主已使用该配置；两个按钮成功后均需退出应用并重新打开后生效；自动 seed 仍仅在首次未配置时执行一次。
- **不变部分**：`AI 汇总` 与 `本机 DSH 模型` 行、子页既有字段（`AI 源` / `模型 id` / `API Key` / `清除已保存的 API Key`）、披露句、边界句 `这里配置本应用嵌入的本机 DSH 使用的模型提供方与 API Key；不会覆盖外部手写的 user-patch.yml。`、外来 overlay 提示均不变；内嵌宿主 allowlist / 预设 / 工具 / RPC 不变；`devices/**` 旧配置快照不动。
- **评审 / 修复 / 构建 / 门**：`review-b75` PASS-WITH-NOTES（P2-1 大写协议 vs 应用解析器；P2-2 `.tmp/b75/app/` 证据缺失；P3 接受）→ `fix-b75-parity`（`embeddedProviderImport.ts:289` 正则 `/i`、新增 IMP-12、`.tmp/b75/app/` 证据）→ `review-b75-fix` PASS-WITH-NOTES（P2-1 / P2-2 关闭）；`release2` 重建 vc1000032（载荷 `23f6f6e1…`、未签名 HAP `6b41912f…`、已签名 HAP `8b70f463…`）。门：应用定向 107/107、全量 4281/4281（597 suites、OH3+OH3b）、`validate-app` 8/8、overlay clean；插件定向 23/23、受影响 163/163、全量 1495/1490 pass/0 fail/5 skipped（`TGR-04`）；插件 `dist` fresh。
- **真机 / `unverified`**：**b76 设备续跑（2026-12-19 08:39–08:48，`.tmp/b76/device/REPORT.md`）：vc1000032 已安装 + UI 冒烟 PASS；单条 e2e 停在 provider `AUTH`。** 预检 `tconn 192.168.1.6:33023`、`AWAKE`、0 lock/keyguard 节点、电量 68%、已装 vc1000031、pid 56283；HAP 重算一致 `8b70f463…` / 152,742,574 B；单次 `install -r` exit 0；`versionCode` 1000031→1000032；`updateTime` 1797598002023→1797640853417；`installTime` / `firstInstallTime` 不变；timeline 21 文件 sha `1595d03a…` / 探针 `b8b54c91…` / 计数 7/10/10 不变，`chat-sessions/` / `peer-export/` 缺席。UI（只读）：`本机 DSH 模型` 行 `已配置`、`AI 汇总` 测试 `未测试`；子页显示 B `从「AI 汇总」重新带入` 与 A `从电脑同步模型配置` 及逐字帮助文案（标题 Text 亦在），既有 `保存` / `清除已保存的 API Key` 在场，**无 `测试`**，无 key 明文；**B / A 均未点击**。宿主 sanity PASS（无 Models 页签 / 区块；`DSH-dots` 只读标题 `配置由平板应用管理` + 3 行 + 说明）。e2e：`官方对话` 一条消息 08:46:06 发送一次；08:46:11 `处理失败` / `本轮运行失败API 密钥无效` / code `AUTH`；无回复、无 Markdown 表格；**QUOTA 未复现**（前一晚 20:14 的 `QUOTA` 为历史）；未重试、未发布。最终 vc1000032、pid 31382、`AWAKE`、电量 67%、Home；PC DSH PID 18092 未变 → `unverified-awaiting-user-restart`。仍 `unverified`：真实 assistant 回复 / 表格、key 无效原因、B / A 点击与重启生效、发布 / PC 显示、`AI 汇总` 测试；PC 需重启 DSH 加载 b75 插件后才写出镜像（当前 PC 路由 `dsh-opencode-go` 与 A 五个 id 不兼容，A 按设计拒绝）；R-1 外部 clone `payload/host.js`（`0161eef0…`）仍待提交。
