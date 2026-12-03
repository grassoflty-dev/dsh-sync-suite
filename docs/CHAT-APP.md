# CHAT-APP：App 侧「云端对话」只读页面（P1）

> 范围：`apps/arkui-schedule` 的**列表 + 只读详情**。上位设计见 `docs/CHAT-SYNC.md`（§2 数据布局、
> §5 只读浏览、§8 P1 验收）。本文只记录 App 侧落地细节：页面结构、三态文案、消息提取口径、
> 以及「什么算空态、什么算错误」——这三件事最容易被后人改回去。

## 1. 入口与路由

| 位置 | 行为 |
| --- | --- |
| 设置页「数据」组之后、「关于」之前 | 一行「云端对话（只读 ›）」→ `router.pushUrl('pages/Chats')` |
| `pages/Chats` | 会话列表；点行 → `router.pushUrl('pages/ChatDetail', { params: { id } })` |
| `pages/ChatDetail` | 只读会话正文；返回按钮 → `router.back()` |

- **首页页头不动**：仍只有「今天」+「⚙ 设置」（`tools/test/indexHeader.test.mjs` 守着）。
- **设置页只加一行入口**：会话列表不塞进设置页（设置页是「改配置」，会话是「反复来读」）。
- 路由登记：`entry/src/main/resources/base/profile/main_pages.json` **与**
  `entry/src/harmony/resources/base/profile/main_pages.json` 都要加这两页。
  后者是鸿蒙构建的实际清单（`tools/overlay.mjs` 把 `entry/src/harmony/**` 覆盖到
  `entry/src/main/**`，同路径后写者胜），漏了它 → 真机上 `pages/Chats` 路由不存在，
  且 `tools/validate-app.mjs` 规则 3 直接红（「harmony 版 main_pages 必须是共享清单的超集」）。

## 2. 代码落点

| 文件 | 职责 |
| --- | --- |
| `model/chatList.ts` | 纯逻辑（零 SDK import）：`parseChatIndex` / `sortChats` / `filterChats` / `toMessages` / `chatSummaryLine` / `formatChatTime` |
| `services/chatStore.ets` | 只读 IO：`listChats()` / `loadChat(id)`，读 `<filesDir>/git-repo/chats/**`，**一个字节都不写** |
| `pages/Chats.ets` | 列表页：搜索、更新时间倒序、下拉刷新（先 Git 拉取再重读本地） |
| `pages/ChatDetail.ets` | 只读详情：顶部固定只读提示、消息流、**无输入框** |
| `tools/test/chatList.test.mjs` | 纯逻辑单测（52 个用例 / 109 条断言） |

数据来源（与 `docs/CHAT-SYNC.md` §2 一致）：

```
<filesDir>/git-repo/chats/index.jsonl          ← 列表页只读这个（只追加，同 id 取最后一行）
<filesDir>/git-repo/chats/<id>/meta.json       ← 标题 / updatedAt / messageCount
<filesDir>/git-repo/chats/<id>/session.jsonl   ← 明文事件流（行序即事件序，绝不折叠）
```

`git-repo` 就是 `GitSyncService.getRepoRoot()` 的那个工作副本。`chatStore` **不调用**
`getRepoRoot()`（它会 `mkdirp`，属写副作用），只用同一路径约定拼字符串 + 读文件。

## 3. 三态：空态 / 错误态 / 无匹配（文案逐字）

判据来自 `chatStore.listChats()`：**`ok:true` + 空数组 = 空态；`ok:false` = 错误态**。

### 3.1 空态（`chats/index.jsonl` 不存在，`ok:true`）

第一次进来的用户几乎必然是这个状态，所以必须**说清事实**，不能只写「暂无数据」：

```
还没有云端对话。
先在设置里配置仓库；之后云端会话会在后台自动同步过来；列表在下次同步后更新，回到本页即可看到。
```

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
| 详情 id 参数丢失 | 「会话 ID 缺失：请从云端对话列表重新进入」 |

## 4. 列表页（`pages/Chats.ets`）

- 骨架 `PageLayout(title:'云端对话', subtitle:…)`：返回按钮可用；副标题是「只读 · 共 N 个会话」
  （有搜索词时补「筛选出 K 个」）。
- 搜索框：`filterChats`（**标题子串、大小写不敏感**；空/纯空白查询 = 全部），右侧「清空」。
- 列表行 = 标题（最多 2 行 + 省略号）+ 右侧「只读」徽章 + 摘要行
  `chatSummaryLine(entry)` → `2026-11-18 14:03 · 42 条消息`；行高 ≥ `TOUCH_MIN`，整行可点。
- 排序：`sortChats(entries, 'updated')`（新的在前；时间相同保持输入顺序；时间解析不到的排最后）。
- 下拉刷新（`Refresh` + `$$this.refreshing`）：**先** `syncController.pullNow()`（桥就绪时），
  **再** 重读本地文件。桥没就绪（没配仓库 / 同步内核没加载）时不报错、不 toast，
  只读本地已有内容——列表页不能因为「同步没配好」整页不可用。
- 数据全在 `@State`，`aboutToAppear` + `onPageShow` 各读一次（旋转不丢内容；从别处同步回来会变新）。

## 5. 详情页（`pages/ChatDetail.ets`）

- `PageLayout(title: 会话标题, subtitle: '只读 · <updatedAt>')`（`meta.title` 缺失回落「云端会话」，
  `updatedAt` 走 `formatChatTime`）。
- **顶部固定一条只读提示**（在滚动区之外，滚到哪都看得见）：
  「这是从 Git 同步来的只读会话，不能在这里继续对话」。
- **底部没有输入框 / 发送按钮**：P1 是只读视图（`docs/CHAT-SYNC.md` §1/§5：同一会话同一时刻
  只能有一个写者，平板在这里续写会产生两条分叉的事件流）。
- 排版：**统一左对齐 + 角色小字**（`我` / `助手` / `系统` / `其他`），不用「user 右 / assistant 左」
  的双侧气泡——气泡要给两侧各留边距与最大宽度，窄屏（竖屏平板 673vp、手机 360–430vp）会白丢
  20–30% 行宽，而会话正文常有代码块与长段落。
- 工具调用：一行灰字（`text_secondary`）+ 等宽字体摘要 `🔧 <name>`，**不渲染参数与结果**
  （参数里常含绝对路径/命令输出；脱敏是上传侧责任，见 `docs/CHAT-SYNC.md` §7）。
  工程里没有自带等宽字体文件，`fontFamily('monospace')` 走系统通用族名：认得就等宽，
  不认得回落默认字体（不崩，仍靠灰字 + 辅助字号与正文区分）。

## 6. 消息提取口径（`toMessages`）

`session.jsonl` 是 DSH session v4 的明文事件流（字段事实见 workspace 根
`docs/RESEARCH-session-import.md` §3.2），App 只挑「能读的东西」：

| 事件 `type` | 处理 |
| --- | --- |
| `user/message` | `data.content` → 角色 `user` |
| `assistant/message` | `data.message.content`（没有就回落 `data.content`）→ 角色 `assistant` |
| `tool/call` | 压成一行 `🔧 <name>`（缺 name → `🔧 未知工具`）→ 角色 `tool`，带 `toolName` |
| `system/message` | 角色 `system` |
| 其它 `*/message`（如 `developer/message`） | 角色 `other`（不丢内容，也不假装是助手） |
| `tool/result`、`usage`、`header(type:"session")`、`turn/*`、`step/*`、坏 JSON | **跳过**，计入 `skipped` |

**内容两种形态都支持**（同一份事件流里会混着出现）：

1. `content` 是 **string**（旧版本 / 单段文本）；
2. `content` 是**数组** `[{type:'text', text:'…'}, {type:'image', …}]`——只拼 `type==='text'` 的段
   （多段用 `\n` 连接），图片等非文本段跳过。

容错约定：**所有函数都不抛**。坏行只 `errors++` / `skipped++`；空行不算坏行；
`messageCount` 非法回落 `0`；时间解析不到时摘要写「时间未知」，不会出现 `NaN` / `undefined`。

## 7. 验证

```bash
cd apps/arkui-schedule
node ../../node_modules/typescript/bin/tsc -p tools/tsconfig.json   # 纯逻辑层编译（exit 0）
node --test tools/test/chatList.test.mjs                            # 52 用例 / 109 断言
node tools/validate-app.mjs                                         # 8/8（含 7 个页面）
```

真机验收（P1，见 `docs/CHAT-SYNC.md` §8）：平板设置页出现「云端对话」→ 列表出现该会话 →
详情能读全量（无需 zstd 解帧）→ 底部无输入框、顶部有只读提示。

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
5. **不做「接管/继续对话」入口**：属 P2（导入回 DSH）之后的事；现在给入口等于给一个必然失败的按钮。

## 9 平板新建云端会话（b35 / `mod-app-chat-create` + `mod-plugin-chat-create`）

**需求**（用户常驻要求）：「平板也要能新建」——云端会话此前只能在电脑上以 Chat 预设创建，平板只能看。
**没有服务器、没有手动同步 / 导出按钮**：请求与回执都走**同一个已同步的 Git 仓库**，两端各自的既有周期负责
commit / push / pull（平板 `runCyclePure`、插件 `runV2Cycle` 5 分钟周期）。

### 9.1 两个文件、两个写者（唯一的安全边界）

```
chat-requests/<requestId>.json       ← 只由平板写：新建 = 新文件；取消 = 原地重写成 state:"cancelled"
chat-requests/<requestId>.ack.json   ← 只由插件写一次，存在即终结；平板只读
```

请求（一行，LF 结尾，键序固定）：

```json
{"v":1,"requestId":"cr-0123456789abcdef","state":"pending","title":"周报提纲","createdAt":1780000000000,"deviceId":"tablet-a"}
```

回执（一行，LF 结尾，键序固定）：

```json
{"v":1,"requestId":"cr-0123456789abcdef","state":"created","sessionId":"<dsh session id>","code":"","message":"","at":1780000300000}
```

* `requestId` = `^cr-[0-9a-f]{16}$`，**必须等于文件名**；不相等按非法请求处理（`E_REQUEST_INVALID`）。
* **请求里没有任何能力字段**：不能指定 preset（电脑端写死 `chat`，全仓唯一一处在
  `packages/dsh-dots/src/chats/createChat.ts:hostSessionCreatorOf`）、不能带 cwd / 路径 /
  任何桌面设置。能写进去的只有标题与创建这件事本身。
* 回执 `state ∈ created | failed | expired`；`created` 必须带非空 `sessionId`；`failed` 的 `code`
  对平板是**形状规则** `^E_[A-Z][A-Z0-9_]{1,63}$`（b39：只校验形状，电脑端加更具体的原因时旧平板
  照样能显示——把整条回执判成坏格式会让界面永远停在「待创建」）；插件当前写这七个
  `{E_REQUEST_INVALID, E_SESSION_CREATE_FAILED, E_HOST_UNAVAILABLE, E_SESSION_PRESET_UNKNOWN,
  E_SESSION_PRESET_INVALID, E_SESSION_HOST_INTERNAL, E_SESSION_ID_UNUSABLE}`；`expired` 固定
  `E_REQUEST_EXPIRED`。`code` / `message` 只取冻结常量（**绝不**含原始异常、路径或令牌——仓库是明文且永久）。

### 9.2 谁在什么时候执行（确定性）

| 规则 | 值 | 强制点 |
| --- | --- | --- |
| 过期 | **本端不再写 `expired`**（b39：插件侧 24 h 规则与写回执分支已删除；只有历史回执还可能带着它，平板照原样渲染） | 无。声明一直待建，直到电脑下次拉取把它建成会话（`docs/CHAT-DECLARATION.md` §5） |
| 待建上限 | **没有上限**（b39 删除：一条声明不是「申请许可」）。`MAX_PENDING_REQUESTS` / `createRefusal` / `REFUSE_PENDING_CAP` 已删除，第 6 条照常写盘 | 无（平板 store 只保留标题校验与写失败原因） |
| 每轮处理上限 | 每周期最多**真正处理 5 条**（写出回执），按 `requestId` 升序；取消 / 已回执 / 读不到 / 名字非法的条目只跳过、**不占额度** | 插件阶段（`MAX_REQUESTS_PER_CYCLE`）。额度算动作不算枚举：请求文件两端都不删，按枚举切会把后来的请求永久饿死 |
| 标题 | trim 后 1..80 字 | 平板拒绝 + 插件复核（`E_REQUEST_INVALID`） |

电脑端执行顺序在一个周期内是硬约束：**pull / 至多一次快进之后 → 创建阶段 → 导出阶段 → 唯一一次
`addPaths + commit + pushMain`**（`packages/dsh-dots/src/sync/cycle.ts` 的 `阶段 1.4` 在 `阶段 1.5` 之前）。
这样同一周期新建的会话能被同周期的导出接住，而回执仍走那唯一一笔提交——**没有第二条提交/推送路径**。

### 9.3 平板界面

* 云端对话面板与 `pages/Chats`（云端分段）各有一个全宽主操作 **「新建云端对话」**→ 弹层输入标题
  （输入框只在 `components/ChatCreateSheet.ets` 里，面板源码里连 `TextInput(` 都不出现）。
  dots 分段**没有**新建入口：请求固定创建 `chat` 预设，在 dots 下给按钮就是骗人。
* 面板/页面上方一条 **「待建会话」** 区块（b39 从「新建请求」改名：里面同时有 pending 与 failed 行），每行只由纯模型给现状句（`model/chatRequest.ts`）：
  `已写进共享仓库；电脑下次同步会建好这个会话` / `电脑已创建；会话会随下次同步出现在列表` /
  `电脑未能创建：<回执里的固定中文>` / `已过期：24 小时内没有收到电脑的处理结果，可能没有创建会话`（**只**来自仓库里已有的历史回执） / `已请求取消；电脑若已开始处理，会话仍可能被创建`。后两句刻意**不给确定结论**：回执可能已提交未推送，取消窗口里电脑也可能已经建好会话。
  只有 `pending` 行有「取消」；回执一到就是终态，按钮消失（不给假的可撤回）。
* 创建成功的唯一提示是 `已写进共享仓库，电脑下次同步会建好`（b39：不再说「已请求，等电脑同步后创建」——
  写文件本身就完成了平板这一侧的全部动作，见 `docs/CHAT-DECLARATION.md` §5）。
* 提交后触发的是**已有**的后台周期（`globalRefreshCoordinator.runOnce` + `syncProtocolStore`），
  与每次保存后跑的是同一条路，不是新增的同步控件。
* 空态事实句相应改成「本页新建 → 电脑在同步后执行创建」，并保留「电脑上以 Chat 模式新建的会话也会同步过来」。

### 9.4 白名单（三处必须同时精确，缺一处就静默失效）

| 位置 | 放行 | 拒绝 |
| --- | --- | --- |
| `apps/.../model/syncUploadScope.ts` | 文面量 `chat-requests/cr-<16hex>.json`（无论 days 范围都随周期走） | 裸目录、子目录、`.ack.json`、大写/15/17 位、`..`、空段、绝对路径、反斜杠 |
| `apps/.../resources/rawfile/git/git-bridge.js`（`addCommit`） | 同一条整串正则 | 同上（不得改成 `chat-requests/` 前缀） |
| `packages/dsh-dots/src/sync/cycle.ts`（`isConfinedSyncPath`） | **回执** `chat-requests/cr-<16hex>.ack.json` | 请求文件（插件永不写它） |

### 9.5 已知边界（不假装已解决）

1. 回执已落盘但那一笔提交失败（commit/push 失败）时，下一轮靠「磁盘上有回执、HEAD 里没有」把它重新交给提交
   （且**只认能解析的回执**：0 字节 / 半行按「没有」处理，既不建第二个会话也不把坏字节推上去）；
   在那之前平板看到的是 `pending`（b39 起**不会**再自己判过期，声明一直待建）——**会话可能已经建好**，
   这是本机制的诚实上限。
2. **会话已建、回执未落盘的崩溃窗口**：电脑端先 `create()` 再写 ack。若进程正好在这两步之间死掉，
   下一轮既看不到 HEAD 也看不到磁盘回执，会**再建一个**会话。窗口很小但真实存在（评审 P2-2，未修）。
3. 「HEAD 读不到」按「本轮跳过」处理，不按「没有回执」处理——否则一次瞬时 git 失败就会给已有回执的请求
   再建一个会话。**但生产端口把两种情况折叠成同一个值**：`GitRepoV2Port.showHead()` 在文件缺失与读取失败时
   都返回空串（`sync/gitPort.ts` 的 `showFile` 对非零退出统一给 null），所以这条 fail-closed 只对**注入了可抛端口**
   的实现生效；真实 git 瞬时失败仍会被当成「还没有回执」（评审 ΔP1-1，已登记未修）。真正的第二道防线是
   「磁盘上有回执就跳过创建」，它不依赖 HEAD。
4. 「本机读不到请求文件」是瞬时失败，不是终态：插件**不写**回执，下一轮重试；只有「读到了但内容不合法」
   才写 `E_REQUEST_INVALID`（评审 P1-4，已修）。
5. **没有待建上限**（b39 删除：一条声明不是「申请许可」，`MAX_PENDING_REQUESTS` / `createRefusal` /
   `REFUSE_PENDING_CAP` 已删除）；插件也没有全局上限。
6. 回执与请求文件**永不清理**（设计里 30 天 GC 未实现，属登记项）。每轮额度按「动作」而不是「枚举」算，
   所以留着不删的终态文件不会饿死新请求；但每一轮仍会对**目录里每一条**请求做一次 `git show HEAD:<ack>`，
   目录只增不减时这个开销线性增长（评审 ΔP2，已登记）。
7. 电脑端若返回超过 200 字符或含换行的 `sessionId`，平板会拒绝解析该回执（行回落成 `pending`，
   一直待建），而会话其实已创建。DSH 的 session id 由宿主生成且很短，这是理论边界（评审 P2-5）。
8. 两端同时推同一分支时后推者被拒（非快进），按既有周期语义下一轮再收敛。
9. 回执是随电脑的周期写回来的，**平板停在 `pages/Chats` 页面不动时不会自己重读**：页面的 `onPageShow` /
   下拉 / 返回首页三处会重读，但页面停留期间的后台周期落地不会推进它（评审 ΔP2，已登记；面板侧由外壳 tick 覆盖）。
10. 真机端到端「平板新建 → 电脑建会话 → 回执回来」尚未跑过：需要电脑端加载新 `dist`（重启 DSH）与一台可达的平板。
