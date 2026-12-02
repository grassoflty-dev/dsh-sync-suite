# 独立评审 — b34 / `mod-app-instance-delete-in-row`（删除实例移到实例列表每一行）

Reviewer：`planner-b34/rv-b34b`（只读；未写过本 diff 的任何一行）。
实际路由：`rv-b34b → dsh-opencode-go/deepseek-v4.1-flash/high`（配置里的
`hy4-flash-free` 在本 provider 未发布，Lead 已在任务说明中披露）。
仓库：`C:\Users\GWL\Desktop\itwillclaude\dsh-sync-suite`。
基线：**实际 HEAD = `38038e5c6153f990228b5cc3ed65a180f5407b19`（b33 的提交）**，
不是任务说明里写的 `bf682f4`（那是 b31 的文档提交；`git rev-parse HEAD` 与
`git log --oneline -1 bf682f4` 已核对）。b34 全部改动仍是**未提交的工作树**，所以
"vs HEAD" 的计数天然包含另一条车道（b35 云端会话新建）的未提交改动，见 §2 的拆分。
日期：2026-12-02。本次评审只写了本文件；无 commit / tag / push，无源码 / 测试 / 文档改动。

---

## 1 验证了什么、怎么验证（命令 + file:line）

### 1.1 树状态与范围切分

- `git status --porcelain` 共 **52 条**。其中属于 b34 的：`InstancesPane.ets`、
  `Settings.ets`、`model/instanceDelete.ts`、`pages/Instances.ets`、`services/instanceStore.ets`、
  两份 `main_pages.json`、**删除** `pages/SettingsInstances.ets`、11 份测试 +
  `tools/test/settingsSources.mjs` → 与任务说明的路径表一致（任务说明列的正是这 11 份；
  登记文档写成了 9 份，见 §4 P2-3）。
- **明确排除、未计入 b34**（另一条车道，`git status` 里同在）：`pages/Chats.ets`、
  `pages/panes/CloudChatPane.ets`、`components/ChatCreateSheet.ets`、`model/chatRequest.ts`、
  `services/chatRequestStore.ets`、`model/syncUploadScope.ts`、`resources/rawfile/git/git-bridge.js`、
  `tools/test/chatRequest.test.mjs`、`chatHideWriteScope.test.mjs`、`pendingUploadDiagnosis.test.mjs`、
  `emptyStateDoctrine.test.mjs`、`cloudCopyParity.test.mjs`、`homeEntries.test.mjs`、
  `redactionSurface.test.mjs`（后四份逐份看过 diff，全是云端会话新建的文案 / 词表改动）；
  `packages/dsh-dots/**` 整棵（b33/b35 的车道）。`docs/*` 两份按 b34 计。
- 结论：b34 的 diff = 8 个源文件（含 1 个整文件删除）+ 11 份测试 + 1 份测试助手 + 2 份文档。
- **树在评审期间动了一次（不影响本评审）**：开评时 `git status` 是 52 条，收尾时 54 条——
  多出的两条是 `docs/REVIEW-b34.md`（本文件，我写的）与 `docs/REVIEW-b35.md`
  （27,601 B，mtime 20:56:48，**另一条车道的评审产物，不是我写的**）。两份都是文档，
  不参与 App 套件 / tsc / `CompileArkTS`，所以 §1.9 的全部门闸仍对应同一份代码树。

### 1.2 行内 affordance（两种模式）

- 行内动作区 `InstancesPane.ets:940-1011`：`打开`（`:970-981`，`variant: 'ghost'`）→
  `if (this.configurable) { 编辑 }`（`:982-995`）→ **新增** `删除`（`:999-1010`，
  `variant: 'secondary'`、`block: false`）。`删除` 在 `if (this.configurable)` **之外**，
  因此两种模式都渲染；它只调 `this.askDelete(view)`（`:1007`），不写任何数据。
- `打开 / 编辑` 的属性和 hit target **一字未改**：`git diff HEAD -- …/InstancesPane.ets`
  在该区域只有"注释行的替换"和"在 `编辑` 之后整段插入"，没有删除/修改 `打开 / 编辑` 的任何属性行。
- 宽度风险（未真机）：同一 `Row` 现在最多 4 个子项（`按公告刷新地址` + 打开 + 编辑 + 删除，`:940-1011`），
  `Row` 不换行 → 见 §5。

### 1.3 复用而非复制（文案 / 三写 / 调用点）

- sheet 逐字渲染纯模型计划：`askDelete()`（`:529-534`）只做
  `deletePlan = deletePlanOf(view)` + 开 sheet；`DeleteConfirmSheet()`（`:1181-1236`）
  只读 `this.deletePlan.title / lines / cancelLabel / confirmLabel`。页面里没有一句删除文案。
- 三处写入与顺序（`confirmDelete()`，`:555-577`）：
  `instanceGrantStore.revokeAllForInstance(id, Date.now())`（`:562`）→
  `instanceStore.remove(id)`（`:563`）→
  `await settingsStore.save({ remoteUrl: '', remoteLastOk: '', remoteToken: '' }, context)`（`:566`）。
  被删页 `git show HEAD:…/SettingsInstances.ets` 的 `:86`、`:87`、`:90` 是同样三行、同样顺序，
  `askDelete / cancelDelete / confirmDelete / DeleteConfirmSheet` 也是逐字搬运（含 `busy` 守卫、
  `删除未完成：` catch、成功 hint 与 toast）。
- **唯一实现**：`git grep -n "DeleteConfirmSheet\|deletePlanOf\(" -- apps/…/ets`（生产口径）只有
  `model/instanceDelete.ts:68` 的定义 + `InstancesPane.ets` 的 4 处引用；`git status` 里无第二份。
- **唯一调用点**：`instanceStore.remove(` 在生产代码只有 `InstancesPane.ets:563`
  （`:547` 是注释；HEAD 侧只有 `SettingsInstances.ets:88`，随页面一起消失）。
  `instanceGrantStore.revokeAllForInstance(`、`settingsStore.save({ remoteUrl…` 同样各 1 处（`:562` / `:566`）。

### 1.4 文案诚实性（六行逐字对照代码）

`deletePlanOf()` 的 `lines`（`model/instanceDelete.ts:71-78`）：

1. `实例：<name>` —— 名字逐字取 `view.name`（`:69`），无占位名。
2. `地址：<打码 URL>` —— 只经 `redactDisplayUrl()` → `redactUrl()`（`:63-65`、`:73`）。
3. `这条实例的记录（地址、保存的访问令牌、证书指纹）和它的授权记录（如果从未授权过，这里是空的）`
   —— `instanceStore.remove()` 整条记录整表替换（`instanceStore.ets:263-275`：地址 / token /
   `tlsFingerprint` / `pairingInstanceId` 一起走），授权由 `revokeAllForInstance`（`instanceGrantStore.ets:146-153`）删除；
   授权表允许为空，文案已写明。
4. **新增** `只删这台平板上的配对记录：电脑端 DSH 与仓库数据照旧，删除不会通知电脑`（`:44`）
   —— **"删除不会通知电脑"可证**：`confirmDelete()` 的三次调用全部落在本地偏好
   （`instanceStore.commit` / `instanceGrantStore.commit` / `settingsStore.save` → `prefs.put`），
   三个 store 里 `@kit.NetworkKit|createHttp|fetch(` **0 命中**；`settingsStore` 里清的是
   `remoteUrl / remoteLastOk / remoteToken`（旧播种镜像，`settingsStore.ets:290-299`），
   与仓库配置 `repoUrl`（`:267`）是两个键，`git-repo/**`、`chats/**`、outbox 都没被碰
   （D-07 另有 `/git-repo|chats\//` 的反向断言，`instanceDelete.test.mjs:498`）。所以"电脑端与仓库数据照旧"
   是代码能背书的事实，不是修辞。
5. `聊天缓存与同步队列属于仓库，不随实例删除` —— 同上，删除路径没有任何 `git-repo` / outbox 写。
6. `已打开的页面在关闭前仍可使用；下次连接需要重新扫码配对` —— 与 HEAD 逐字相同（旧页 `:50`），
   本次未改语义；令牌随记录消失，"重新配对"成立。
- 成功 hint / toast `实例已删除；聊天缓存与同步队列属于仓库，未受影响` / `实例已删除`（`:570-571`）
  与旧页 `:94-95` 逐字相同。
- 失败文案 `删除未完成：${describeError(error)}`（`:574`）存在，但可见性与"写入被吞"两件事有洞，见 §4 P2-2。

### 1.5 两步确认 / 取消 / busy / 失败

- 第一步 `askDelete`：只赋 `deletePendingId / deletePlan / deleteHint=''` 并开 sheet（`:529-534`），零写入。
- 第二步 `confirmDelete`：进入即 `if (this.deleteBusy || id.length === 0) return`（`:556-559`），
  然后 `deleteBusy = true`，`finally` 复位（`:560`、`:576-578`）；sheet 的确认键 `busy: this.deleteBusy`
  且 `variant: 'danger'`（`:1215-1226`），取消键 `secondary`（`:1200-1211`）。
- 取消 `cancelDelete()`（`:536-542`）只清状态、关 sheet，零写入。
- 失败：见 §4 P2-2（文案在，`showDeleteSheet` 未关、无 toast、无 `reload()`）。
- 测试侧：D-06 用"整页恰好 1 处 `variant: 'danger'` + sheet 前不得有 danger"正向钉住
  （`instanceDelete.test.mjs:459-465`），`paneLayout:548-552` / `uiTokens:635-638` 各有一份区域级复钉。

### 1.6 零实例空态

- `EMPTY_TITLE`（`:87`）+ `EMPTY_DETAIL`（`:88-89`，改成配对口径）+ 主操作
  （`configurable` 就地 `添加实例` / 只读 `去设置添加实例`，`:91-94`、`:724-761`）
  + 次操作 `用浏览器打开`（`:747-758`）→ **EmptyState doctrine（标题 + 说明 + 真动作）成立**，
  且"零实例时仍说清实例怎么来"成立（配对串 / 二维码 / 直接粘贴地址）。
- `mayShowEmpty()` 仍只在"读成功且确实 0 条"时渲染（`:283-285`），读失败走 `ProblemRow`，
  不会把"读不到"写成"共 0 个"。

### 1.7 旧页移除的完整性

- `Test-Path …/pages/SettingsInstances.ets` = **False**；`git status` 记录为 `D`（−260 行）。
- 设置根页：`MenuSummaryRow({` 计数 = **4**（`Settings.ets:436-481`）；`ROUTE_INSTANCE_DELETE`
  在 `apps/**/ets` 全文 **0 命中**；`title: '删除实例'` 在根页 0 命中。
- 两份清单：`ConvertFrom-Json` 后 main **12** / harmony **13**，都不含 `pages/SettingsInstances`，
  都保留 `pages/Instances`。
- `git grep -n "pages/SettingsInstances" -- apps`：**只剩注释与"必须不存在"的守卫**
  （`Settings.ets:6`、`instanceDelete.ts:15`、`InstancesPane.ets:18/19/527/1177` 注释；
  `instanceList.test.mjs:336-340`、`shellLayout.test.mjs:164-166`、`structureGuards.test.mjs:346-349`、
  `settingsIaGuards.test.mjs:221` 的绝迹钉）——没有可执行的路由字符串。

### 1.8 两个"仅注释"文件

`git diff HEAD` 的变更行逐行打印后，`pages/Instances.ets`（1 行注释 → 2 行注释）与
`services/instanceStore.ets`（2 行注释 → 3 行注释）**全部以 `*` 开头**，无 code 行。

### 1.9 门闸自跑（不是转述捕获）

| 门闸 | 命令 | 我的观测 |
| --- | --- | --- |
| tsc | `node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json` | `TSC_EXIT=0` |
| validate | `node apps/arkui-schedule/tools/validate-app.mjs` | 8/8，页面 **12**，JSON5/JSON 70、相对 import **670**、main 静态 import **924**、rawfile/git 2，`VALIDATE_EXIT=0` |
| b34 测试 | `node --test` 11 份 b34 测试文件 | **247 tests / 15 suites / 247 pass / 0 fail / 0 skip**，exit 0 |
| 全 App 套件 | `node --test "apps/arkui-schedule/tools/test/*.test.mjs"` | **3582 / 493 / 3582 pass / 0 fail / 0 skip**，`APP_SUITE_EXIT=0` |
| Rule 9 | 读 `.build-logs/build-20261202-203321.log` | 105,387 B，mtime **20:33:41**；`Finished :entry:default@CompileArkTS... after 7 s 90 ms`、`BUILD SUCCESSFUL in 14 s 861 ms`、`42 tasks in total: 23 executed, 19 up-to-date`、`UP-TO-DATE … CompileArkTS` **0**、`\bERROR\b` **0** |

- import 计数与 b34 捕获（652 / 896）不同是**预期漂移**：另一条车道在捕获后又加了
  `chatRequest.ts` / `chatRequestStore.ets` / `ChatCreateSheet.ets` 等文件。同理
  `.tmp/b34/validate.out`（19:53:20）**早于** `InstancesPane.ets` 的最后一次改动（19:57:51），
  所以我以自己这次 20:5x 的 8/8 为准；`tsc` 只编译 `model/**` + `common/**`，不受该 `.ets` 影响。
- **Rule 9 复核**：编译日志 20:33:41 晚于全树最新源文件 `CloudChatPane.ets` / `Chats.ets` 的
  **20:30:03**，也晚于 b34 最新源文件 `InstancesPane.ets` 的 **19:57:51** → 日志覆盖当前树。
  比日志更新的文件只有 `docs/MODULES.md`（20:49:23）与 `docs/UI-DESIGN.md`（20:46:50），
  不参与 HAP 编译。
- HAP 捕获（只读，不重跑构建）：`.tmp/b34/build-console-r2.out` = `applied=false` / `orphans=0` /
  `Exit code: 0`，HAP 6,157,503 B / 16 条目，`✓ 产物验收通过`。

---

## 2 独立断言 / 用例重算（vs HEAD）

命令（两行核心）：

```
# HEAD 侧
$h = ((git show "HEAD:$p") -join "`n"); asserts = Matches($h,'assert\.'); tests = Matches($h,'(?m)^[ \t]*test\(')
# 工作树侧
[System.IO.File]::ReadAllText($p) 后用同一对正则
# 文件集
git ls-tree --name-only HEAD "apps/arkui-schedule/tools/test/" | ? { $_ -like '*.test.mjs' }
```

| 指标 | HEAD（166 文件） | 工作树（166 共享文件） | 工作树（167 文件，含新文件） |
| --- | --- | --- | --- |
| `assert.` | **15,076** | 15,185（+109） | **15,326** |
| 顶层 `test(` | **3,418** | 3,423（+5） | **3,444** |
| 文件数 | 166 | 166 | 167 |

按车道拆分（逐文件，全部用上面同一条命令）：

| b34 文件 | assert. HEAD→树 | test( | 差值 |
| --- | --- | --- | --- |
| `instanceDelete.test.mjs` | 97 → 120 | 11 → 11 | **+23** |
| `instanceList.test.mjs` | 195 → 209 | 38 → 38 | **+14** |
| `shellLayout.test.mjs` | 209 → 214 | 26 → 26 | **+5** |
| `paneLayout.test.mjs` | 240 → 245 | 28 → 28 | **+5** |
| `settingsIaGuards.test.mjs` | 20 → 23 | 5 → 5 | **+3** |
| `structureGuards.test.mjs` | 95 → 98 | 16 → 16 | **+3** |
| `b2Batch.test.mjs` | 59 → 61 | 13 → 13 | **+2** |
| `settingsCopyGuard.test.mjs` | 81 → 83 | 9 → 9 | **+2** |
| `uiTokens.test.mjs` | 313 → 315 | 47 → 47 | **+2** |
| `bridgeReadiness.test.mjs` | 202 → 203 | 50 → 50 | **+1** |
| `settingsSummaryResolve.test.mjs` | 36 → 37 | 4 → 4 | **+1** |
| `settingsSources.mjs`（助手） | 0 → 0 | 0 → 0 | 0 |
| **b34 合计** | | | **+61 / +0 例** |

另一条车道（**不计入 b34**，仅用于对账）：`chatRequest.test.mjs` 新增 141 / 21；
`chatHideWriteScope` 86→119（+33）/ 13→17（+4）；`pendingUploadDiagnosis` 71→81（+10）/ 7→8（+1）；
`emptyStateDoctrine` 56→61（+5）/ 9→9；`cloudCopyParity`、`homeEntries`、`redactionSurface` 净 0。
→ **+189 / +26**。

三条对账恒等式全部闭合：

- `15,076 + 61 + 189 = 15,326`（工作树总量，实测值）；
- `3,418 + 0 + 26 = 3,444`（实测值）；`3,556（b34-only 捕获）+ 26 = 3,582`（我这次全绿的数字）；
- 逐文件 `test(` 计数**全部不变**（b34 11 份文件 dT = 0）→ "无删例"成立。

口径说明：我的 `3,418` 是"源码里以 `test(` 起始的行数"，runner 的 `tests 3,582/3,556` 会把
`for` 循环里生成的用例、以及测试体内 `t.test()` 子用例分别计数，所以两个绝对值不同；
可比的是**增量**（HEAD→树：我 +26，runner +26；b34 单独：两边都是 0）。

断言行级别的改动量（`git diff` 里 `^[+-]\s*assert\.` 计数，11 份 b34 测试合计）：
**新增 114 行 / 删除 53 行 / 净 +61**；改写的 `test('…')` 标题 **22 删 / 22 增**（1:1），
另有 `paneLayout` 一个用例标题未变但断言体被重写。
登记文档的"强化 45 / 等价 28"这一对数字**我无法逐条复现**（没有 45/28 的分类口径），
但"弱化 0 / 删除 0"我按 §3 逐条独立核过，结论一致。

---

## 3 逐断言裁定：有没有被弱化或删除

结论先行：**弱化 0 / 删除 0 / 无静默放过**；有 3 处"事实换了锚点"，我逐处确认了新锚点不弱于旧锚点。

| 点名项 | 裁定 | 证据 |
| --- | --- | --- |
| `instanceDelete` D-03 的 6 行 `deepEqual` | **强化** | 5 行 → 6 行（`instanceDelete.test.mjs:163-171`），并新增 `plan.lines.length === 6`（`:171`）与 `DELETE_REMOTE_LINE` 逐字钉（`:174-175`）；`deletePlanOf(null)` 的 5 行版也同步成 6 行（`:183-184`）。删行方向不存在。 |
| `variant: 'danger'` 区域钉 | **强化** | D-06 先切 `DeleteConfirmSheet()` 区，再断言"区内必须有、区前必须无、全页恰好 1 处"（`:459-465`）；`paneLayout` 另用 `blockAfter(raw,'\n  DeleteConfirmSheet() ')` + `raw.replace(sheet,'')` 复钉（`paneLayout.test.mjs:548-552`）；`uiTokens` U-S5 再钉一次"位置在 builder 之后 + 恰好 1 处"（`:635-638`）。 |
| `instanceList` 正向只读钉 | **强化** | U-18 把 `label: '删除'` 从 forbidden 列表**移到** required（`:585`），并保留 `this.deleteInstance(` 绝迹；U-04 / U-10 / U-14 / U-19 各多一条 `PAGE`/`this.askDelete(view)`/`bindSheet`/`deletePlanOf` 正向钉（`:379`、`:450-453`、`:522-524`、`:608-612`）。 |
| `paneLayout` 正向钉 | **强化** | P-18 用 `rows`（= 配置模式行）钉 `label: '删除'`，再钉 `this.askDelete(` / `deletePlanOf(` / `bindSheet`（`:541-547`）；旧"配置模式不得有删除"的反向断言随产品决定反转，不是被删掉。 |
| `shellLayout` L-19 | **等价偏强** | 旧 3 条禁令反转成 2 条正向（`label: '删除'`、`instanceStore.remove(`）+ 3 条旧形态禁令仍在（`this.deleteInstance(`、`swipeAction`、`longPress`，`:438-444`）；旧 `SETTINGS_DELETE_PAGE.includes("label: '删除实例'")` 换成 `deletePlanOf()` + `this.deletePlan.confirmLabel`（`:448-449`）。 |
| `settingsIaGuards` IA-05 换家 | **等价** | `DESTINATIONS` 5→4 同时新增 IA-08 的逐页"不得再引用 `pages/SettingsInstances`"钉（`:218-223`）；`ACTIONS` 里旧 `SettingsInstances` 的 4 个删除 token **一个没删**，整体搬到 `Instances` 条目并改读 `InstancesPane.ets`（`:99-115`）。唯一"掉下来"的 token 是旧 `Instances` 条目的 `InstancesPane({`：该事实（设置路由壳装配面板 + `configurable: true`）仍被 `instanceList:501` 与 `shellLayout:459` 正向钉住，我逐条查过。 |
| `settingsSources.mjs` 删 `readDeletePage()` | **等价** | 该读者只服务已删页面；`git grep readDeletePage` = 0 命中（含 import 列表）。同一文件把 `pages/SettingsInstances.ets` 从 `readSettingsSources()` 移除并写明理由（`:95-101`）。 |
| `structureGuards` 死 `@State` 扫描 | **强化** | 旧"必须扫到 `SettingsInstances.ets`"换成"`InstancesPane` 的 `@State` 必须被 `collectStateFields` 收到 ≥15 个，且 5 个删除状态逐个在列"（`:281-292`）。实测该文件 `@State` 共 **21** 个（含 `deletePendingId / deletePlan / showDeleteSheet / deleteBusy / deleteHint`）→ 断言非空转。 |
| `countRows 5 → 4` 的每一处 | **都带缺席钉** | `b2Batch:257-259`（缺席在计数前）、`bridgeReadiness:501+512`、`settingsCopyGuard:247+260`、`settingsSummaryResolve:60+67`、`settingsIaGuards:130-134`（IA-01）与 `:207`（IA-08，注释明确指向 IA-01 的缺席钉）、`instanceList:422-423`；清单页数 `13/14→12/13` 的三处（`shellLayout:158-176`、`structureGuards:337-350`、`settingsCopyGuard:289-300`）全部同步加了"两份清单都不得登记该页"。 |
| 是否有 `try/catch` / `existsSync` 掩盖 ENOENT | **无** | 新增的 `existsSync` 只用于"文件必须不存在"的负向钉（`instanceList.test.mjs:339-340`）；没有把 `readFileSync` 包进 `try` 的改动。 |
| `deepEqual` 缩短 / 计数放宽 / 用例删除 | **无** | 逐份 diff 读完：所有 `deepEqual` 只增不减；`test(` 计数 11 份全不变；标题 22:22。 |

---

## 4 发现

### P0 — 0

### P1 — 0

无数据丢失 / 功能性破坏：三写与被删页逐字同序，`instanceStore.remove(` 仍只有 1 个生产调用点，
两种模式的每一行都能到确认 sheet，设置根页与两份清单已干净移除旧页。

### P2-1 空态把用户指向电脑端**不存在**的按钮（「显示配对信息」）

`InstancesPane.ets:88-89`（本批新文案）：
`实例来自电脑 DSH 面板的配对：在面板点「显示配对信息」，把配对串粘进来或扫二维码即可添加；也可以直接粘贴地址`。
同一句口径还出现在既有的 `:1036`（手动配对面板，非本批）。

代码事实：电脑端活面板的真实按钮是 **「显示二维码」**（`packages/dsh-dots/src/client.js:155`
`"lean.remote.qr.show": "显示二维码"`）与 **「复制配对串」**（`:128` `"lean.remote.copy": "复制配对串"`），
`docs/REVIEW-plugin-client-honesty-tls.md:48` 把整组 7 个按钮逐字列过一遍。
`git grep -n "显示配对信息" -- .` 只命中 **App 自己**、它自己的测试钉（`instanceList.test.mjs:349/353`）
和 `docs/UI-DESIGN.md:576` —— 电脑端没有任何叫这个名字的控件。

后果：零实例用户拿到的唯一指引指向一个点不到的按钮（旧文案「显示二维码与链接」同样不精确，
所以这不是本批新造的错，但本批把它**改成配对口径并逐字钉死**，等于把错误固化）。
修法（1 处源 + 2 处钉）：把 `:89`（与既有的 `:1036`，同一次文案修）改成真实标签
「远程访问 → 点『显示二维码』扫码，或点『复制配对串』把串粘进来」，同步改
`instanceList.test.mjs:347/349/353` 的三处逐字钉；`docs/REMOTE-ACCESS-OPTIONS.md:70/186`、
`docs/REMOTE-INSTANCES.md:35` 的旧「显示二维码与链接」属同一处漂移（文档，可并入同一次修）。

### P2-2 删除失败的"播报层"会撒谎或看不见（**继承自被删页，不是本批引入**，但本批之后它是唯一入口）

两段代码事实：

1. **写失败被吞，却报成功**。`confirmDelete()` 的前两写调用的是会**吞异常**的 commit：
   `instanceStore.ets:137-147`（`catch { this.problem='E_STORAGE_UNAVAILABLE' }`，内存表照改）、
   `instanceGrantStore.ets:93-103`（同上）；`remove()` 里的墓碑写也自带空 catch
   （`instanceStore.ets:167-177`）。因此当实例表真正落盘失败时，`confirmDelete` 仍走到
   `:570-571` 的 `deleteHint='实例已删除；…'` + `promptAction.showToast('实例已删除')`；
   磁盘上那一行还在（墓碑同样没写），重启后实例回来。
2. **真抛错时的提示可能看不见**。catch（`:573-575`）只写 `deleteHint`：不关 sheet
   （`showDeleteSheet` 仍 true）、不 toast、不 `reload()`；而 `deleteHint` 渲染在页体
   `:1250-1258`（页头区），用户是从列表下部某一行点的删除，滚动位置很可能让这行在屏外，
   加上 sheet 还盖着下半屏 → 屏幕上"什么也没发生"。成功有 toast（`:571`）、失败没有，反馈不对称。
   且 `删除未完成：` 这个前缀**没有任何测试钉住**（`git grep "删除未完成"` 仅注释 + 源码 + 文档）。

修法（只改播报，不动删除语义，符合"复用同一 typed 删除"的约束）：
- 三写之后读 `instanceStore.lastProblem()`（及授权 store 的 problem），非 `ok` 时把结果降级成
  `删除未完成：实例表写入失败（<problemText>）` 且不 toast 成功；
- catch 里补 `this.showDeleteSheet = false` + `promptAction.showToast(...)`，并把 `this.reload()`
  移到 `finally`；
- 顺手把"失败前缀 + `askDelete` 零写入 + busy 守卫"各钉一条（D-06 旁边即可，约 +3 assert）。
  这一项属于"守卫缺口"而非"弱化既有断言"：HEAD 的旧页同样没有这三条钉，所以本批没有违反
  "只 retarget"的纪律。

### P2-3 登记文档三处可被代码证伪的说法 + 系统性行号偏移

1. `docs/UI-DESIGN.md:568`：**"行内「删除」是唯一不在该门控里的行内动作"——假**。
   `InstancesPane.ets:970-981` 的「打开」与 `:944-968` 的「按公告刷新地址 / 首配」都写在
   `if (this.configurable)`（`:982`）之外；下一行 `:569` 自己就说"只读模式保留打开 / 删除"。
   改成"删除不是配置动作，因此也不在该门控里（与「打开」、公告刷新按钮一样）"即可。
2. `docs/MODULES.md:100 / :1272`：**"9 份测试 / 9 份守卫"与事实不符**——b34 实际改的是
   **11 份测试文件 + 1 份助手**（`b2Batch / bridgeReadiness / instanceDelete / instanceList /
   paneLayout / settingsCopyGuard / settingsIaGuards / settingsSummaryResolve / shellLayout /
   structureGuards / uiTokens` + `settingsSources.mjs`，见 `git status` 与 §2 表）。
3. `docs/MODULES.md:1272` 末句 **"`syncEmptyBootstrap.test.mjs` #13 的既有红也随本批的文案对齐消失"
   ——不能成立**：该文件未改（`git status` 无它），其 #13 是
   `remoteLayout throws E_AUTH → typed probe failure`（`syncEmptyBootstrap.test.mjs:483-501`），
   与本批的删除 / 四行菜单 / 空态文案毫无交集；本批没有任何路径能让那条用例由红转绿。
   建议整句删除。
4. 行号系统性偏移（同一模式：从最后一行注释起算、到最后一个代码行前一行结束）：
   文档写 `:998-1009`（实际按钮 **999-1010**）、`:528-533`（实际 **529-534**）、
   `:554-577`（实际 **555-577**）、`:1180-1235`（实际 **1181-1236**）、
   `:1286-1293`（实际 **1287-1294**）、`:87-88`（实际 **87-89**）。机械改一遍即可，
   否则后续批次按文档查点会持续错一格。

---

## 5 未验证（无设备 / 无运行时）

- **没有真机 / 第二设备**：`bindSheet` 的真实行为与观感（MEDIUM 高度、dragBar、showClose、
  `onDisappear` 收口）、行内三按钮（再加"按公告刷新地址"）在窄屏上是否仍满足
  `TOUCH_MIN` 与不换行、toast 渲染、删除后首页**保活面板**的实际刷新，全部 `unverified`。
- **没有运行时的 `getContext(this)`**：`confirmDelete()` 里的
  `getContext(this) as common.UIAbilityContext`（`:565`）只在 `CompileArkTS` 层被验证过
  （Rule 9 日志绿），没有在面板（非 @Entry 页面）里实跑过 `settingsStore.save`。
- **写失败路径没有实跑**：§4 P2-2 的两条（吞异常 / 提示不可见）是代码级结论，未构造
  prefs IO 失败去真机复现。
- **"删除不会通知电脑"只在代码级成立**：三写不触网（§1.4 已证明），但电脑端 DSH 面板在配对后
  是否另有自己的"已配对客户端"可见状态、删除后它是否看起来仍旧，`unverified`（本批按约束不碰配对 / 传输）。
- **未验证旧页删除后的深链 / 历史路由**：仓库内已无 `pages/SettingsInstances` 引用（§1.7），
  但设备上如果有旧版留在返回栈里的路由，行为未验（无设备）。
- 交叉车道：b35 的云端会话新建与 b34 同树未提交，我只把它的文件排除在 b34 计数之外，
  **没有评审 b35**（另有评审）；`packages/dsh-dots/**` 同样未评审。
- 下列文档/守卫声明我按代码核过但**没有真机对照**：`docs/UI-DESIGN.md:553/560-576` 的表格口径。

---

## 6 结论

**freeze — P0 0 / P1 0 / P2 3**

（P2-1 空态指向不存在的电脑端按钮；P2-2 删除失败的播报层会撒谎或看不见（继承自被删页）；
P2-3 登记文档三处可被代码证伪的说法 + 行号偏移。三项都不影响删除本身的正确性，可在提交前
一次小修一并处理；若 Lead 选择先提交，P2-1 与 P2-3 属用户可见 / 文档准确性，建议至少带上 P2-1。）

---

## 7. 增量复核（P2-1 / P2-3 修复，P2-2 登记）

评审者：`planner-b34/rv-b34c`（只读；未写过本 diff 的任何一行；只追加本节，§1–§6 原样保留）。
实际路由：`rv-b34c → dsh-opencode-go/deepseek-v4.1-flash/high`（任务说明已披露 `hy4-flash-free` 在本 provider 未发布）。
基线：HEAD 仍是 `38038e5`（`git rev-parse --short HEAD`）；b34 全部改动仍未提交
（`git status --porcelain` 55 条，比首轮开评时的 52 条多出三条，全部是评审文档与另一车道后续的
`packages/**` 增量——`docs/REVIEW-b34.md`、`docs/REVIEW-b35.md` 等——**无一属 b34 源码 / 测试**）。
本轮只改本文件，无 commit / tag / push，未动源码 / 测试 / 其它文档。

### 7.1 我重新推导的东西（命令 + file:line）

**① P2-1：文案只点真实存在的面板标签**

- 电脑端活面板的标签（`packages/dsh-dots/src/client.js`）：`:155` `"lean.remote.qr.show": "显示二维码"`、
  `:128` `"lean.remote.copy": "复制配对串"`；两者各自是独立 `Btn`（`client.js:1684` / `:1685`），
  面板**没有**「显示配对信息」这个控件，也没有旧文档里的「显示二维码与链接」合并按钮。
- 空态：`InstancesPane.ets:88-89` 的 `EMPTY_DETAIL` 现在逐字为
  `实例来自电脑 DSH 面板的配对：在面板点「显示二维码」扫码，或点「复制配对串」把配对串粘进来；也可以直接粘贴地址`；
  手动配对面板 `:1036` 为 `在电脑 DSH 面板点「复制配对串」，粘到下方；端口和令牌会一起带好，不用手输。`
- 全树扫描（`Get-ChildItem -Recurse … | Select-String '显示配对信息'`，排除 `node_modules` / `build` /
  `.tmp` / `dist`）：**0 命中**；`git grep -n "显示配对信息" -- .` 也是 0 命中（exit 1）。
  App 代码里出现过的面板控件名只剩 `InstancesPane.ets:89/1036` 的两个真实标签
  （扫描 `显示二维码|复制配对串|重新生成|停止接受|自检|显示配对` 结果确认；其余命中是「重新生成」等无关词）。
  唯一还写着「显示配对信息」的是本文件 `:240/243/249`——首轮评审对这条缺陷的历史记录本身，不是产品文案。
- 测试钉：`instanceList.test.mjs:345-360`（U-02）的正则（`:349-350`）与 `assert.equal` 常量（`:353-355`）
  都是新字面量；我实跑该文件为绿（§7.1 ④），说明常量与源码逐字一致。

**② P2-3：三处可证伪说法已改，行号抽样全部命中**

- `docs/UI-DESIGN.md:568` 现在是「行内「删除」不是配置动作，因此也不在该门控里：它与「打开」以及
  地址失效时的「按公告刷新地址 / 首配」恢复动作一样，两种模式都渲染（b34）」——代码核对：
  公告恢复 `InstancesPane.ets:944-969`（`if (view.reachable === 'fail')`）、`打开` `:970-981`、
  `删除` `:999-1010` 全在 `if (this.configurable)`（`:982`）**之外**，`:982-995` 内只有 `编辑`。
  首轮「唯一不在门控里」的假话已消失，且把「打开」「公告恢复」一并点名。`:569` 同口径。
- `docs/MODULES.md:100` 与 `:1272` 都已是 **11 份测试文件 + 1 份助手（`settingsSources.mjs`）**、
  **22 例**。我用 `git diff HEAD --unified=0` 数 11 份文件里重写的用例标题：**+22 / -22**；
  逐文件 `^[ \t]*test\(` 计数 HEAD→树 **0 变化**（无删例）。
- `syncEmptyBootstrap` 在 `:100` / `:1272` 已 0 命中（`Select-String` 的全部命中都在 134/368/418/572/595/767
  等历史模块行，与本批无关）——「#13 的既有红随本批消失」那句已删。
- 行号抽样（`read` 工具行号，全部命中当前源码）：行内 `删除` **999-1010**、`askDelete()` **529-534**、
  `confirmDelete()` **555-577**（三写 `:562/:563/:566`，失败文案 `:574`）、`DeleteConfirmSheet()` **1181-1236**、
  `bindSheet` **1287-1294**、`EMPTY_DETAIL` **88-89**；另抽 `model/instanceDelete.ts:44`（`DELETE_REMOTE_LINE`）、
  `:71-78`（六行 `lines`）、`:2-15`（头注释）、`Settings.ets:436-481`（四行菜单）/`:180-195`（onPageShow）、
  `instanceStore.ets:220`（`rekey` 注释）/`:263`/`:266`、`InstancesPane.ets:14-21`/`:514-515`、
  `Instances.ets:12-13`。首轮 §4 P2-3.4 的「系统性偏一格」已消失。
- 文档里的空态逐字串（`UI-DESIGN.md:576`）与 `InstancesPane.ets:89` 一致（U-02 实跑绿即证）。

**③ P2-2：代码事实（只核对，未改）**

- 吞写仍在：`instanceStore.ets:137-148`（`commit()` 的 `catch { this.problem='E_STORAGE_UNAVAILABLE' }`，
  内存表照改）、`:167-175`（`commitTombstones()` 空 catch）；`remove()`（`:266-280`）两处都走它们；
  `instanceGrantStore.ets:93-103`（`commit()` 同形状）、`:146-153`（`revokeAllForInstance`）。
- 仍会报成功：`confirmDelete()`（`InstancesPane.ets:555-577`）三写后无条件 `:570-571` 写成功 hint +
  `promptAction.showToast('实例已删除')`；`instanceStore.lastProblem()` 在整个面板只有 `:264` 一处消费，
  **不在删除之后**，所以落盘失败不会被降级。
- 真抛错时：`catch`（`:573-574`）只写 `deleteHint`，不关 sheet（`showDeleteSheet` 仍 true）、不 toast、
  不 `reload()`；`deleteHint` 渲染在 `:1250-1258`（`build()` 的 `Scroll` 内页头区），用户从列表下部某行
  触发删除时可能在屏外，而 sheet 还盖着下半屏。
- → 首轮 §4 P2-2 的两条描述**仍然精确**，本批确实没有改删除语义（`confirmDelete` 行号与内容与首轮逐行一致）。

**④ 门闸自跑 / 自读**

| 门闸 | 命令 / 文件 | 我的观测 |
| --- | --- | --- |
| b34 11 份测试 | `node --test <11 files>` | **247 tests / 15 suites / 247 pass / 0 fail / 0 skip**，`B34_TESTS_EXIT=0` |
| validate | `node apps/arkui-schedule/tools/validate-app.mjs` | **8/8**，页面 **12**（JSON5/JSON 70、相对 import **670**、main 静态 import **924**、rawfile/git 2），`VALIDATE_EXIT=0` |
| 全 App 套件（当前树） | `.tmp/b34/app-suite-r3.out`（21:24:45 完成 > 最新源 21:15:54） | tests **3585** / suites **494** / pass **3585** / fail **0** / cancelled 0 / skipped 0（捕获文件不含退出码） |
| Rule 9 | `build-20261202-211626.log` | 105,388 B、mtime **21:16:37**；`Finished :entry:default@CompileArkTS... after 4 s 107 ms`（EXECUTED）、`BUILD SUCCESSFUL in 7 s 300 ms`、`42 tasks in total: 23 executed, 19 up-to-date`、`UP-TO-DATE … CompileArkTS` **0**、`\bERROR\b` **0** |
| 断言重算 | `git show HEAD:$p` 与工作树同一条 `assert\.` 正则 | 11 份 HEAD **1,547** → 树 **1,608**，**+61**（instanceDelete +23 / instanceList +14 / shellLayout +5 / paneLayout +5 / settingsIaGuards +3 / structureGuards +3 / b2Batch +2 / settingsCopyGuard +2 / uiTokens +2 / bridgeReadiness +1 / settingsSummaryResolve +1）；`15,076 + 61 = 15,137` ✔ 与登记一致。共享 166 份在树内现在读 **15,188**（另一车道 21:05 又改了 `redactionSurface` 等文件，+51，与 b34 无关） |
| 断言行级 | `git diff HEAD --unified=0` | 11 份合计 **+114 / -53**（净 +61），与首轮一致 |

- HAP：磁盘上 `entry-default-unsigned.hap` = **6,157,892 B**，mtime **21:16:35**；console
  `.tmp/b34/build-console-r3.out` 有 `applied=false` / `orphans=0` / `Exit code: 0` / `✓ 产物验收通过`。
- `tsc` 我**没有重跑**：本轮 delta 只改 `.ets` 字面量与 `.mjs` 测试钉，`tools/tsconfig.json` 不编译它们，
  且 `tsc -p` 会在 `tools/.build` 写文件（我的写权限只到本文件）。登记值仍是 `.tmp/b34/tsc.out` 0 B / exit 0。

### 7.2 逐项状态

- **P2-1 — CLOSED**：空态与手动配对面板只点 `client.js:128/:155` 的真实标签，逐字测试钉与源码一致，
  全树无「显示配对信息」产品文案。
- **P2-3 — CLOSED**：三处可证伪说法已改净（门控口径 / 11 份 + 1 助手 / 22 例 / 删掉 `syncEmptyBootstrap` #13），
  抽样的 17 个行号全部命中。
- **P2-2 — STILL OPEN**（按授权不动删除语义，代码与首轮描述逐条一致），**但其「已登记」的前提没做到**：
  见 §7.3 P2-N1。

### 7.3 新发现

#### P0 — 0

#### P1 — 0

#### P2-N1 文档没有把 P2-2 登记为开放边界，`UI-DESIGN.md:576` 反而宣称「不冒充成功」

- `docs/MODULES.md` §7.21 的「未验证」（`:1276`）只列真机 / 装机 / 门闸来源，**没有一句**提到
  「实例表 / 授权表 / 墓碑落盘失败被 `commit()` 吞掉时仍会 toast 成功」「真抛错时 sheet 不关、hint 可能在屏外」；
  `:1278` 的「评审」行只说「记录见 `docs/REVIEW-b34.md`」，没把三个 P2 的处置写进登记；`:100` 的登记行
  同样只有门闸与断言数字（逐串检查：`:100` 里 `P2-2` / `吞` / `落盘失败` 均 0 命中，结尾只有「真机仍未验」）。
- 更糟的是 `docs/UI-DESIGN.md:576` 写着「失败渲染「删除未完成：<原因>」而不冒充成功」——正是 P2-2 证伪的那句
  （吞写时 `:570-571` 照样成功 toast）。同一句也留在源码注释 `InstancesPane.ets:1250`。
- 影响：读登记 / 设计文档的人会得到「删除失败一定如实播报」的错误保证，属于本项目「文案不得声称代码做不到的事」
  的红线类；且任务书要求的「P2-2 已登记」在文档层不成立。
- 修法（只动文档 + 一句源码注释，不碰删除语义）：§7.21 未验证或一条「已登记边界」补写 P2-2 的两条事实
  （`instanceStore.ets:137-148/167-175`、`instanceGrantStore.ets:93-103` 吞写；`lastProblem()` 未在删除后读取；
  `catch` 不关 sheet / 不 toast / 不 reload，hint 在页头可能屏外）；`UI-DESIGN.md:576` 与 `InstancesPane.ets:1250`
  的那半句改成「抛错时渲染「删除未完成：<原因>」；落盘失败被吞时仍会报成功（已登记，未修）」。

#### P2-N2 b34 的门闸引用没随 delta 重新冻结，§7.21 的「冻结树」按它自己的标准已不成立

- 三处仍引用 delta **之前**的构建：`docs/MODULES.md:100`（`build-20261202-203321.log`、20:33:41、
  HAP 6,157,503 B / `build-console-r2.out`）、`docs/MODULES.md:1274`（同一日志 + 「mtime 20:33:41 >
  最新源码改动 20:30:03」）、`docs/UI-DESIGN.md:574`（同一日志 `BUILD SUCCESSFUL in 14 s 861 ms`）。
- 事实：本轮 delta 改了 `InstancesPane.ets`（mtime **21:04:41**）与 `instanceList.test.mjs`（**21:04:56**），
  之后还有另一车道的 21:15:54；`.ets` 侧最新构建是 `build-20261202-211626.log`（21:16:37，§7.1 已核），
  HAP 已是 6,157,892 B（21:16:35），console 已是 `build-console-r3.out`。
- §7.21 自己写着更早的 `build-20261202-195825.log`「早于另一车道的改动，**不能当 Rule-9 日志用**」；
  按同一把尺，20:33:41 的日志同样早于 21:04:41 的 b34 源码改动，不能再当冻结树的 Rule-9 证据。
  套件数字同理：登记的 3582/493 是 20:40:59 的捕获，当前树是 3585/494（`app-suite-r3.out`，0 fail）。
- 影响：文档层证据过期（不是代码缺陷）；后续评审照 §7.21 查点会像首轮查 195825 那样判「产物过期」。
- 修法：三处引用换成 `build-20261202-211626.log` / `build-console-r3.out` / `app-suite-r3.out` 的数字
  （`6,157,892 B / 16 条目`），203321 保留为「b34 首轮冻结」的历史捕获并注明它不再覆盖冻结树
  （与现在处理 195825 的写法一致）。

### 7.4 未验证（与首轮 §5 相同，未新增设备 / 运行时）

- 无真机 / 第二设备：`bindSheet` 观感、窄屏四按钮（`按公告刷新地址` + 打开 + 编辑 + 删除）、toast 渲染、
  删除后首页保活面板的实际刷新，全部 `unverified`。
- P2-2 的两条仍是代码级结论：没有构造 prefs IO 失败实跑。
- 没有重跑 `tsc`（理由见 §7.1）；`CompileArkTS` 绿只证明编译，不证明装机行为。
- 另一车道的 b35 / `packages/dsh-dots/**` 未评审；本轮只为对账读了它们的 mtime 与计数
  （`InstancesPane.ets` 之外的 21:0x/21:15 改动都属那条车道）。
- 观察（**不属于 b34 路径，不计入本批**）：`docs/REMOTE-ACCESS-OPTIONS.md:70/186`、`docs/REMOTE-INSTANCES.md:35`、
  `docs/RESTART-CHECKLIST.md:45`、`docs/VERIFICATION.md:1701` 与 `packages/dsh-dots/README.md:120/129`、
  `rpc.ts:867` 仍写旧面板标签「显示二维码与链接」；首轮 §4 P2-1 把它列为「可并入同一次修」，本轮未动。

### 7.5 结论

**freeze — P0 0 / P1 0 / P2 2**

（P2 2 = **P2-2 本体**（仍未修，按授权不动删除语义；其文档登记缺口即 N1，合并计一项）+ **N2**（门闸引用未随
delta 重新冻结）。**P2-1、P2-3 已 CLOSED**。两项都是文档级、可在提交前一次小改关闭：N1 补登记并把
`UI-DESIGN.md:576` 的半句改成「落盘失败被吞时仍会报成功（已登记，未修）」，N2 换掉三处过期引用。
代码侧本轮 delta 未引入新问题：删除语义、断言增量（+61）、用例数（11 份文件 0 变化）与首轮裁定一致，
b34 11 份测试 247/247、`validate-app` 8/8、当前树全套件 3585/3585 全绿。）
