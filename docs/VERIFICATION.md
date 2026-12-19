> 历史归档。旧版功能、开发流程与配置说明已停用，现行说明见 [项目首页](../README.md)。

# 验证报告（VERIFICATION）

> 本文件记录**实际执行过的命令与真实输出**（2026-11-14，Asia/Shanghai）。
> 未验证项集中列在 §6，不虚报；所有产物均可在仓库根 `C:\Users\GWL\Desktop\itwillclaude\dsh-sync-suite` 重跑。

## 0. 环境与结论

| 项 | 值 |
| --- | --- |
| OS / Shell | Windows 11 + PowerShell 7（无 bash） |
| Node / pnpm / git | v24.14.0 / 11.22.0 / 2.53.0.windows.2 |
| TypeScript | 5.9.3（devDependency，仅开发期；插件运行时零 npm 依赖） |
| 结论 | **两条工程线全部交付并通过本机可执行验收**；DevEco 构建、真机 OCR/提醒、真实远端认证等本机不可执行项已在 §6 如实标注 |

验收命令与结果：

```powershell
pnpm build
# plugin build: dist/index.js + dist/client.js 已生成
# app logic tsc: exit 0
# node --check: dist/index.js / dist/client.js / .build/model/jsonl.js 全部通过
# [build] 全部构建步骤完成

node --test "packages/dsh-dots/test/*.test.mjs"
# ℹ tests 62  ℹ pass 62  ℹ fail 0

node --test "apps/arkui-schedule/tools/test/*.test.mjs"
# ℹ tests 155  ℹ pass 155  ℹ fail 0

pnpm test
# ℹ tests 217  ℹ pass 217  ℹ fail 0（62 插件 + 155 应用）

node apps/arkui-schedule/tools/validate-app.mjs
# ✅ 全部通过：8/8 条规则（JSON5/JSON 12 个、相对 import 78 条、main 静态 import 86 条、页面 4 个、rawfile/git 2 个文件）

node --check packages/dsh-dots/dist/index.js    # exit 0
node --check packages/dsh-dots/dist/client.js   # exit 0
node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json --noEmit   # exit 0
```

> 注意：Node 24.14 的 `node --test <目录>` 会把位置参数当 glob 并报 `MODULE_NOT_FOUND`（空目录同样复现）。
> 仓库脚本与文档统一改用 glob：`node --test "…/test/*.test.mjs"`。

## 1. 交付物 A：dsh-dots

### 1.1 清单与构建（BRIEF §2.1）

| 验收项 | 证据 |
| --- | --- |
| Cordis 函数插件 `apply(ctx, config)`，注册全走 `ctx.effect` | `src/index.ts:43-61`；构建 + `node --check dist/index.js` |
| `package.json` 字段（name/type/exports/dsh.bundle.patch/dsh.client/files） | `packages/dsh-dots/package.json`；`npm pack --dry-run` → **22 个文件，含 `dist/client.js`** |
| TS → dist，dist 提交、安装免构建 | `pnpm build` 实测；`dist/**` 已生成并纳入提交 |
| 运行时零 npm 依赖 | 源码非相对 import 全部为 `node:child_process|crypto|fs|fs/promises|http|os|path` |
| 不导出 `Config`、无 schemastery | `src/` 无 `schemastery`；`dist` 无该依赖 |
| 不使用 `settings.installSection` / `settings.plugin.item` | 源码检索无命中（client 测试同样断言） |
| `pnpm build` 后 `node --check` 两产物 | 均 exit 0（见 §0） |
| `dist/client.js` 为真实客户端（非占位） | 89 231 B，`client-module.test.mjs` 5 项断言 ModuleLoader/RPC/禁用 API/XSS |

### 1.2 同步引擎（BRIEF §2.3）

| 验收项 | 证据（测试/代码） |
| --- | --- |
| patch 按 entry id 逐条合并，保注释 / `!!js` / 本地独有 | `test/patch-merge.test.mjs`；真实裸仓库集成测试断言未勾选条目逐字节不变 |
| 白名单 5 类文件与 `devices/<deviceId>/` 布局 | `engine/collect.ts` + `test/integration-git.test.mjs` |
| secret 脱敏为 `__SECRET__`，restore 用本地同名字段回填 | `test/secrets.test.mjs`、`test/audit-fixes.test.mjs`；真实 profile 只读探针：`{bytes:871, stripped:0, placeholders:0, maxTokensKept:true, apiKeyEnvKept:true, roundTripIdentical:true, needsLocal:[]}` |
| 推送 = 写快照→add→commit→push；非 FF 先 `pull --rebase` ≤2 次、永不 force | `engine/git.ts`；`integration-git.test.mjs`（两设备分叉场景：B 的提交保留、rebase 后 push 成功）；`--force` 检索无命中 |
| 工作副本 `~\.dsh\dots\work\<repoHash>\` | `engine/paths.ts` |
| restore fail-closed 四层：confirm → 逐条勾选 → 写前快照（留 10 份）→ 写后 SHA-256 | `test/confirm-gate.test.mjs`（无 confirm 文件字节不变）、`test/sha-verify.test.mjs`（注入校验失败 → 快照回滚 + `E_SHA_MISMATCH`）、`test/audit-fixes.test.mjs`（未知/非法 entry 整单拒绝） |
| HTTPS token 用临时 GIT_ASKPASS（0600，不进 argv）；SSH 用系统 agent | `engine/git.ts`（`ASKPASS_SH/CMD/MJS`，token 只经 `DSH_GIT_SYNC_TOKEN` 环境变量）；审计修复测试验证含 `&|<>%^` 的 token 原样输出且 askpass 文件不含 token |
| 状态文件 `settings.json` / `credentials.json` | `engine/settings.ts`（0600 创建；审计探针确认响应/日志无 token） |
| repoUrl 仅 https/ssh/git@，deviceId 正则 | `test/audit-fixes.test.mjs`（`user:pass@` 被拒；`git@host:path`、`ssh://git@host` 放行）；路径穿越探针全拒 |

### 1.3 RPC 契约（BRIEF §2.4）

8 个 action 全部实现并逐一测试：`getState`、`saveSettings`、`testConnection`、`push`、`preview`、`apply`、
`listSnapshots`、`rollback`；响应恒 `{ok:true,data}` / `{ok:false,error:{code,message,details?}}`（HTTP 200，
鉴权失败由 `connection.requestRejection` 出 401/403）。

- 未知 action → `E_UNKNOWN_ACTION`；无 `confirm:true` → `E_CONFIRM_REQUIRED` 且不落盘；
- `preview` 返回 `sources[].entries[].status ∈ added|changed|same|manual`、`plugins{install,keep,skip,noDowngrade}`；
- `apply` 校验 previewId/sourceDevice/entries，写前快照 + 写后 SHA-256，失败回滚；
- 插件清单 MERGE-only：不降级、不删除、不执行 pnpm（写 `plugins.to-install.json` 供用户安装）；
- 写操作串行队列；preview TTL 10 分钟。
- **`getState` 只读本地、不联网**：不执行 `lsRemote`/`fetch`/`clone`；`status.reachable` 为
  `true|false|null`（null=未探测），网络探测只发生在 `testConnection`/`push`/`preview`；
  `localPending`/`remotePending` 基于本地 `origin/<branch>` 引用，无 upstream 时为 `null`；
  单次 git 网络调用 `NETWORK_TIMEOUT_MS=8000` 超时映射 `E_GIT`。
  **[2026-11-24 订正]** 上句只是当时的**读命令**口径，作为历史记录保留；现行预算是三个具名常量
  （`src/engine/git.ts`）：`NETWORK_TIMEOUT_MS`（读命令）、`FIRST_NETWORK_TIMEOUT_MS`（本进程首次调用，
  覆盖 askpass 冷启动）、`PUSH_TIMEOUT_MS`（推送，上传本地对象）；且「超时」与「网络不可达」已拆成
  两个 typed 结果，不再共用一句话。
- **`apply.applied[]` 双 SHA**：`fileSha256` = 写后整个 profile patch 的 SHA-256（落盘校验），
  `blockSha256` = 该 entry 合并后文本的 SHA-256（条目追踪），不再使用含糊的 `sha256`。
  测试断言同文件多条 `fileSha256` 相同、`blockSha256` 不同且等于 `parsePatch` 该条目 raw 的 SHA。
- 独立审计者用真实临时裸仓库/临时 profile 做了 32 组探针（envelope、错误码、HTTP 200/403/405、无 confirm 不写、
  过期 previewId、只勾一条时其余字节不变、`!!js` 保留、回滚逐字节还原、119 文件全量 grep 无 token 明文）——全过。

### 1.4 设置页 UI 与资源（BRIEF §2.2/§2.5/§2.6）

- `src/client.js`：`window.__ModuleLoader__.load` + `factory(require)`；`inject:['slots','locale']`；
  `settings.section`（id `dots`，order 70）；`ctx.effect` 注册 locale；RPC 同源 fetch。
- 覆盖 BRIEF §2.5 全部 25 项（仓库配置/范围勾选/状态徽标/按钮/逐条差异勾选/插件 MERGE-only/快照回滚/内联错误/
  密码型 token）；独立审计核对 **25/25**，`client-module.test.mjs` 另有 5 项静态断言。
- 资源：`locale/en.json` + `zh.json` 各 148 key（集合一致，含 `meta.title/description/detail`）；
  原创 `icon.svg`（625 B）；插件 `README.md`（8.9 KB）；`docs/DETAIL.md`（11.8 KB）。
- 测试：`test/locale.test.mjs`、`test/client-module.test.mjs` 共 8 项全过。

### 1.5 插件测试清单（62 项）

`patch-merge` / `secrets` / `plugin-merge` / `confirm-gate` / `sha-verify` / `integration-git` /
`audit-fixes` / `state-local` / `locale` / `client-module`。集成测试使用**真实系统 git + 临时裸仓库**跑通
push → 另一设备 pull → preview → apply → rollback 全链路，不依赖网络；`state-local` 覆盖
“无工作副本/裸仓库被移走时 `getState` 仍只读本地且不产生 `E_GIT`、`reachable` 三态持久化”。

## 2. 交付物 B：arkui-schedule

### 2.1 工程与平台门控（BRIEF §3.1/§3.3）

| 验收项 | 证据 |
| --- | --- |
| ArkUI-X 工程骨架（AppScope/根与 entry build-profile、hvigorfile、oh-package、module.json5、资源） | 文件齐全；`validate-app.mjs` 规则 1/7（12 个 JSON5/JSON 可解析、引用资源存在） |
| 页面/组件 `@crossplatform` | 规则 5：所有含 `struct` 的 8 个 `.ets` 均通过 |
| Android 不编译/引用 OCR、PixelMap、Canvas 手写 | 覆盖层目录（`main` + `android`）+ 规则 4：Android 可见文件 0 命中；鸿蒙手写/OCR 只在 `entry/src/harmony/ets/**` |
| Android 静态隐藏手写入口、仅虚拟键盘 | `common/platformFeatures.ts` 默认 `handwriting:false, ocr:false`；鸿蒙覆盖层启用；Edit 页按钮受 `getFeatures().handwriting` 控制 |
| `main_pages.json`（共享 4 页）与鸿蒙超集（+`pages/Handwriting`） | 规则 3；鸿蒙清单 `entry/src/harmony/resources/base/profile/main_pages.json` |
| 相对 import 图完整 | 规则 2：78 条 import 全部解析；main 文件不依赖鸿蒙覆盖层；规则 8：main 树静态 import harmony 树即失败（动态 import 放行） |
| 平台装配（Lead P0-1） | `entry/build-profile.json5` 两 target：`default`→`sourceRoots:["./src/main","./src/harmony"]`、`android`→`["./src/main"]`；根 profile `module.targets` 用 `applyToProducts` 分别映射 default/android；运行时第二道防线 `detectPlatformFrom` + `devicePlatform.ets` 覆盖层（鸿蒙读 `deviceInfo.osFullName` 兜底 `deviceType`，检测失败 fail-closed→android）；`EntryAbility` 先同步 fail-closed 再异步检测覆盖 |

### 2.2 鸿蒙手写 + OCR（BRIEF §3.2）

- `harmony/ets/pages/Handwriting.ets` + `handwriting/HandwritingPager.ets`：Canvas 分页、`MAX_PAGES=10`、
  翻页/清空/完成并识别；`ocr/OcrBatchManager.ets`：串行（`maxConcurrency=1`）、每页
  PixelMap → **先落盘** `attachments/<sha256>.png` → `textRecognition` → 按 `pageIndex` 存 → 立即 `release`；
  整批 `init/release`；取消释放未处理 PixelMap；完成后 `concatPageTexts` 0→N 拼接、写 `AppStorage` 回填正文。
- 图表/公式：`replaceComplexBlocks` → `[公式/图表: 查看手迹]`（纯逻辑测试覆盖）；`ocr_text` 原样保留、编辑只写 `body`。
- **未验证**：OCR API 精确签名、`componentSnapshot` 对非当前页截图、PixelMap 释放时序、真机性能（见 §6）。

### 2.3 Android 功能（BRIEF §3.3）

- 共享页只用 `TextInput/TextArea`；手写/OCR 模块不在 Android 构建集合；能力注册默认关闭。

### 2.4 存储 / AI / 提醒 / Git 同步（BRIEF §3.4）

| 验收项 | 证据 |
| --- | --- |
| JSONL `devices/<deviceId>/schedules/YYYY-MM-DD.jsonl`，一行一事件、只追加 | `services/scheduleStore.ets`（`appendLineSync` 定位文件末尾、补换行、历史字节不改）；`model/jsonl.ts` + `serviceInvariants.test.mjs` 断言“追加结果以原文为前缀、不重排历史” |
| 附件 sha256 去重命名 | `model/attachments.ts` + `services/attachmentStore.ets`；测试覆盖命名/0→N 拼接/占位符 |
| 更新事件不迁日期、折叠取新版本 | `common/date.ts nextTsSameDate`（保留原日期、时刻严格递增）；`tools/test/date.test.mjs` 6 项 |
| 读其他设备目录折叠展示（fetch 后只读） | `scheduleStore.readAllDevices/readDayAllDevices/findByIdAny` + Index「含其他设备」开关 |
| 每日 AI 汇总手动触发、可取消勾选、载荷注入时间时区、只写 `ai_structured` | `model/aiPayload.ts`（11 项测试）+ `services/deepseek.ets` + Index AI 面板 |
| 提醒 reminderAgentManager ≤30，未授权降级 notificationManager；AGC 说明 | `harmony/ets/reminder/ReminderService.ets` + `model/reminder.ts`（数量上限测试）；Settings 页 AGC/签名说明 |
| isomorphic-git **真实下载** + 文件/HTTP 桥 | `rawfile/git/isomorphic-git.js` **305 157 B**（`isomorphic-git@1.25.3` UMD，VERSION/LICENSE 同目录）；`git-bridge.js` 52 751 B；`index.html` |
| 只写自己目录、永不 merge | 桥 `push` 仅 `devices/<deviceId>` add/commit；`git-bridge.test.mjs` 22 项（真实临时 git 仓库 + 系统 git，验证 init/status/log/branch、push 范围、HTTP 状态码透传、认证头、token 不外泄） |
| `GitSyncService` 与页面契约 | 固定 API（`registerProxy/configure/pull/push/status`）+ Settings 隐藏 Web 挂载 |

### 2.5 页面（BRIEF §3.5）

主页（日期选择 + 今日待办/全部未完成 + 左勾选/中标题+时间/右 📎 + 新建/AI/同步）、编辑页（四字段 +
手写切换 + 回填）、详情页（AI 结构化可编辑 + 原始 OCR 只读 + 截图全屏 + 附件哈希）、设置页
（设备标识/仓库 URL/token/AI key/同步按钮/平台信息）。`@crossplatform` 全部满足；validate 规则通过。

### 2.6 应用验收（BRIEF §3.6）

| 验收项 | 结果 |
| --- | --- |
| `tools/` 用 tsc 对模型层类型检查（stub d.ts） | `tsc -p tools/tsconfig.json` 与 `--noEmit` 均 exit 0 |
| 平台装配（Lead P0-1） | `entry/build-profile.json5` 两 target：`default`→`sourceRoots:["./src/main","./src/harmony"]`、`android`→`["./src/main"]`；根 profile `module.targets` 用 `applyToProducts` 分别映射 default/android；运行时第二道防线 `detectPlatformFrom` + `devicePlatform.ets` 覆盖层（鸿蒙读 `deviceInfo.osFullName` 兜底 `deviceType`，检测失败 fail-closed→android）；`EntryAbility` 先同步 fail-closed 再异步检测覆盖 |
| OCR 两阶段（Lead P0-2） | `model/pageCapture.ts`（main 树中性命名，无 OCR/SDK 标识符）：阶段 A 全部截图落盘 → 阶段 B 串行识别、每页立即释放、失败/取消释放未处理句柄；`pageCapture.test.mjs` 13 项，含“第 1 页 OCR 抛错时 attachments 仍为 3 且 pageIndex 0/1/2 对齐、release=[0,1,2]” |
| 服务层不变量（Lead P0-3） | `model/syncScope.ts`（设备目录断言，`GitSyncService.push` 调用）+ `syncScope.test.mjs` 13 项（`devices/pc-a-evil/`、`../`、绝对路径均拒）；`serviceInvariants.test.mjs` 11 项（JSONL 前缀追加、AI 只处理 `ai_processed:false`、`ocr_text` 逐条不变） |
| 纯逻辑覆盖：JSONL、AI 载荷、sha256、按 pageIndex 拼接、平台门控、设备路径 | **155 项测试**（sha256 11 / jsonl 14 / attachments 11 / aiPayload 11 / platform 9 / validate 22 / date 6 / git-bridge 22 / platformDetect 12 / pageCapture 13 / syncScope 13 / serviceInvariants 11） |
| 插件清单 MERGE-only 纯逻辑 | 由插件侧 `test/plugin-merge.test.mjs` 覆盖（应用不处理插件清单，见 §7 映射说明） |
| 不复制两份实现 | 模型层单一实现，Node 测试 import 编译产物 `.build/**`；页面复用同一源码 |

## 3. 其它交付（BRIEF §4）

| 交付物 | 状态 |
| --- | --- |
| 根 `README.md` | 完成（快速开始、安装、目录、覆盖摘要、边界） |
| `docs/ARCHITECTURE.md` | 完成（数据流、模块图、安全/失败模式、未验证项） |
| `docs/DATA-CONTRACT.md` | 完成（Git 目录、patch 载荷、JSONL、RPC、状态目录、应用 Git 布局） |
| `docs/CONTRACT.md` | 完成（接口/文件所有权/验收命令，执行者共用契约） |
| `devices/{pc-a,pc-b,phone-a}/` | 完成（目录说明文件） |
| `tools/init-remote-repo.mjs` | 完成并实测：临时目录 `git init -b main` + 设备目录 + 首次提交 + `git log` 正确 |

## 4. 审计驱动的修复（独立审计 → 修复 → 回归）

独立只读审计者对插件做了逐 action/字段/安全探针，发现 1 个虚假声明与 2 个硬伤、5 个重要缺陷，均已修复：

| 编号 | 缺陷 | 修复证据 |
| --- | --- | --- |
| B1 | `dist/client.js` 缺失而 README 声称已提交 | 构建脚本改为**缺 `src/client.js` 即硬失败**；`pnpm build` 生成 89 KB `dist/client.js`，`npm pack` 22 文件含之 |
| B2 | secret 子串匹配误伤 `maxTokens`/`apiKeyEnv`，回填按顺序错配 | 词边界 `isSecretKey` + 按 entry/key 回填；真实 profile 探针 3→0 替换、round-trip 字节一致；`audit-fixes` 8 项回归 |
| M1 | repoUrl 内嵌凭据 | 校验拒绝并打码（`https://user:pass@`、`https://token@`） |
| M2 | 空 repoUrl 无法保存/假成功 | 空串可保存，push/testConnection/preview 返回 `E_VALIDATION` |
| M3 | apply 非法 entry 只 skip | 整单 `E_VALIDATION`（空/未知/`same`），文件字节不变 |
| M4 | conflict / lastSyncAt 语义不符 | `state.json` 持久化；分叉才 conflict；新 service 实例可读 lastSyncAt |
| M5 | Windows askpass 经 cmd 展开 token | `askpass.cmd → node askpass.mjs`，token 仅环境变量；含 `&|<>%^` 实测原样输出 |

修复后插件测试从 44 → **62 项**，全绿；`secrets`/`sha-verify` 等原覆盖未删。

### 4.1 Lead 复审修复（第二轮）

| 编号 | 缺陷 | 修复证据 |
| --- | --- | --- |
| P0-1 | 平台装配未生效：`entry/src/harmony/ets/**` 不进鸿蒙构建 | `entry/build-profile.json5` 两 target + `sourceRoots`；根 profile `applyToProducts` 映射；运行时检测 `detectPlatformFrom` + `devicePlatform.ets`（鸿蒙 `deviceInfo.osFullName` 兜底 `deviceType`，失败 fail-closed）；validator 新增规则 8（main 静态 import harmony 即失败，动态放行）并有 fixture 单测；**sourceRoots 未在 DevEco 实测**（§6） |
| P0-2 | OCR 逐页交错，首屏失败时后续页未落盘 | `model/pageCapture.ts` 两阶段 + `OcrBatchManager` 薄适配；`pageCapture.test.mjs` 13 项，含“第 1 页 OCR 抛错：attachments=3、savedPages=3、pageIndex 0/1/2、release=[0,1,2]”；取消路径释放全部未处理句柄 |
| P0-3 | 服务不变量无可执行证据 | `model/syncScope.ts` + `GitSyncService.push` 断言（`syncScope` 13 项）；`serviceInvariants` 11 项（JSONL 前缀追加、AI 仅未处理、`ocr_text` 不变） |
| P1-1 | `getState` 每次联网、离线卡 UI | `getState` 只读本地 HEAD/state；`reachable` 三态持久化；本地 ahead/behind 用 `origin/<branch>` 引用，无则 null；`NETWORK_TIMEOUT_MS=8000`；`state-local.test.mjs` 用“裸仓库整体移走”证明 getState 仍 ok、push 才失败 |
| P1-2 | `applied[].sha256` 语义误导 | 改为 `{id,fileSha256,blockSha256,path}`；测试断言同文件多条 `fileSha256` 相同且等于整文件 SHA、`blockSha256` 不同 |
| P1-3 | 安装路径不清 | README 写清 ①GUI「Plugins → Add plugin」本地目录（链接安装，要求 `dist/` 已提交）②发布 GitHub 后走安全启动器 `install-plugin`（不接受本地目录，端点不在线时不得绕过） |
| P2 | `insert:` 多行块合并限制未文档化 | `docs/DATA-CONTRACT.md` §2.1 与插件 `docs/DETAIL.md` §4.1/已知限制写明“按内部第一个 id 整体合并”，建议一条 entry 一行 `insert` |

第二轮修复后：插件 52 → **62 项**；应用 106 → **155 项**；validate 7/7 → **8/8**；总数 **217**。

## 5. 命令输出汇总

| 命令 | 结果 |
| --- | --- |
| `pnpm build` | exit 0；dist/index.js + dist/client.js + 应用 `.build/**` 生成；3 个产物 `node --check` 通过 |
| `node --test "packages/dsh-dots/test/*.test.mjs"` | 62 pass / 0 fail |
| `node --test "apps/arkui-schedule/tools/test/*.test.mjs"` | 155 pass / 0 fail |
| `pnpm test` | 217 pass / 0 fail |
| `node apps/arkui-schedule/tools/validate-app.mjs` | ✅ 8/8 规则；JSON5/JSON 12、import 78、main 静态 import 86、页面 4、rawfile/git 2 |
| `tsc -p apps/arkui-schedule/tools/tsconfig.json --noEmit` | exit 0 |
| `node --check dist/index.js` / `dist/client.js` | exit 0 / exit 0 |
| 真实 profile patch 只读脱敏探针 | `{"bytes":871,"stripped":0,"placeholders":0,"maxTokensKept":true,"apiKeyEnvKept":true,"roundTripIdentical":true,"needsLocal":[]}` |

## 6. 未验证项与验证步骤（如实标注）

> 2026-11-19 更新：真机已连上（serial `6MFBB25C27205131`，`MLR-AL00`），下表「无鸿蒙设备」的历史判断不再成立；
> 首次真实编译 / 签名 / 安装 / 启动 / 设备验收的证据与诚实翻转见 **§14**。点按交互、OCR 端到端、第二设备同步、插件 live 仍 unverified。

| 未验证项 | 原因 | 验证步骤 |
| --- | --- | --- |
| 真机 OCR、PixelMap 截图、Canvas 手写 | 无鸿蒙设备 | 真机运行 Handwriting 页，确认每页落盘 sha256、释放 PixelMap、0→N 拼接 |
| reminderAgentManager / 通知降级 / AGC 权限 | 需 AGC 申请（约 8 工作日）+ 手动签名 | 申请 `PUBLISH_AGENT_REMINDER` 开放能力后真机创建 ≤30 条提醒并验证未授权降级 |
| Android 设备运行 | 无 Android 设备 | 用 Android 构建产物安装，确认手写入口隐藏、纯键盘输入、Git 同步可用 |
| 真实 GitHub/Gitee HTTPS/SSH 认证 | 本机无远端仓库凭据 | 建私有仓库，用 HTTPS PAT 执行 testConnection/push/pull；SSH 用 ssh-agent |
| 插件在 DSH Web GUI 的挂载与视觉 | 安装/GUI 验证由 Lead 负责（本任务禁止改 profile） | `dsh plugin --profile web add link:<repo>/packages/dsh-dots`，打开设置页确认分区与 RPC |
| `ctx.locale.t(ns,key)` 精确签名 | DSH 版本 API 细节 | 安装后观察 locale 文案；client 已做 inline 字典回退 |
| 大 base64 经 `runJavaScript` / `@ohos.net.http` 二进制与 gzip | 无真机 | 真机同步一个含二进制的私有仓库，观察 clone/push |
| rebase 冲突（同设备并发） | 集成测试只覆盖分叉非冲突 | 两设备同改同一 entry 后 push，确认 `E_CONFLICT` 提示且不丢本地文件 |

## 7. 需求 ↔ 证据映射备注

- BRIEF §3.6 列的「插件清单 MERGE-only」属于插件同步引擎语义（应用不处理 DSH 插件清单），
  由 `packages/dsh-dots/test/plugin-merge.test.mjs` 覆盖；应用侧只同步日程 JSONL 与附件。
- 应用 `.ets` **已在本机真实编译通过**（见 §8）；纯逻辑 tsc+node 测试（155 项）与静态规则校验（8 条）
  继续作为回归保障，运行时不依赖设备。
- `reports/`（执行者报告）被 `.gitignore` 忽略，属工作过程记录；本文件为对外验收证据。

## 8. 真实鸿蒙构建（2026-11-15 实测）

### 8.1 工具链

| 项 | 值 |
| --- | --- |
| IDE | `D:\A-DevEco\DevEco Studio`，DevEco Studio **26.0.0.865**（build `DS-261.23567.138.36.2600865`） |
| SDK | `sdk\default`：**HarmonyOS 26.0.0**（`apiVersion: 26`，Release） |
| 构建入口 | `devecocli`（npm `@deveco/deveco-cli@1.3.0-stable`），内部调用自带 `tools\hvigor` + `tools\ohpm` + `tools\node` + `jbr` |
| 版本对齐 | `compatibleSdkVersion` / `targetSdkVersion` = `26.0.0`（本机只装 API 26 SDK；用户确认 HarmonyOS 6+ 可接受） |

### 8.2 命令与结果（可复现）

```powershell
$env:DEVECO_CLI_STUDIO_PATH = 'D:\A-DevEco\DevEco Studio'
$env:DEVECO_SDK_HOME = 'D:\A-DevEco\DevEco Studio\sdk'
cd apps\arkui-schedule
devecocli build clean        # Clean completed successfully（停止 1 个 daemon）
devecocli build --product default
```

实测输出：

```
> hvigor WARN: No signingConfig found for product default
> hvigor BUILD SUCCESSFUL in 1 min 26 s 296 ms

entry/build/default/outputs/default/entry-default-unsigned.hap        0.87 MB
entry/build/default/outputs/default/app/entry-default.hap             0.87 MB
```

HAP **未签名**（无 AGC 签名配置），真机安装前需在 DevEco 里配 `signingConfigs` 或走自动签名。
边用电脑边构建时用 `tools/build-harmony.ps1`（处理器亲和性 + BelowNormal + JVM/Node 上限），
实测构建进程 `Affinity=0xF`、`Priority=BelowNormal`。

### 8.3 首次构建暴露并修复的 7 类问题

| # | 报错 | 根因 | 修复 |
| --- | --- | --- | --- |
| 1 | `Schema validate failed` at `app.products[1].runtimeOS` | 纯 DevEco 26 只接受 `runtimeOS: HarmonyOS | OpenHarmony`，`Android` 属 ArkUI-X 扩展 | 移除 Android product/target，另存 `build-profile.arkui-x.json5` + `entry/build-profile.arkui-x.json5` |
| 2 | `app.apiReleaseType` 不匹配 `^(Canary|Beta|Release)[1-9]\d*$` | `AppScope/app.json5` 里有旧字段 `apiReleaseType: "Release"`、`minAPIVersion/targetAPIVersion: 12` | 精简为 scaffold 形态（bundleName/vendor/versionCode/versionName/icon/label） |
| 3 | `hvigor-config.json5` does not exist | 生成工程缺 hvigor wrapper 配置 | 新增 `hvigor/hvigor-config.json5`（modelVersion `26.0.0`） |
| 4 | `Cannot find name 'crossplatform'`（6 处 + 鸿蒙覆盖层 2 处） | `@crossplatform` 是 ArkUI-X 装饰器，纯 HarmonyOS 编译器不定义 | 新增 `tools/set-build-mode.mjs`：纯鸿蒙模式移除、ArkUI-X 模式自动加回；validator 规则 5 改为按模式校验 |
| 5 | `arkts-no-spread`（Index/Detail 3 处 `{...record}`） | ArkTS 禁止对象展开 | `model/types.ts` 新增 `cloneRecord()` 逐字段复制，调用处改为「克隆 + 改字段」 |
| 6 | `arkts-no-structural-typing`（GitSyncService 2 处 reject） | `Error` 是接口，类实例赋值触发结构化类型检查 | `PendingRequest.reject` 与 Promise executor 的 reject 参数改为 `Object` |
| 7 | `arkts-no-untyped-obj-literals`（Settings）、`WebAttribute.onError` 不存在 | `Record<string,string>` 字面量 + 旧版 Web 回调 | 改显式 if/else；`.onError()` → `.onErrorReceive()` |

### 8.4 构建后的回归

```
node tools/validate-app.mjs                  # ✅ 8/8（JSON5 17、import 78、main 静态 import 88、页面 4、rawfile 2）
node --test apps/arkui-schedule/tools/test/*.test.mjs   # 155 pass / 0 fail
.\node_modules\.bin\tsc -p apps/arkui-schedule/tools/tsconfig.json --noEmit   # exit 0
```

### 8.5 仍未验证（构建已通过，但运行时仍需设备）

- ~~HAP 未签名，真机安装需 AGC 签名配置~~ → 已在 §10 打通（签名 HAP 已装到 `MLR-AL00` 并启动）；
- 真机 OCR / `componentSnapshot` / PixelMap 释放 / 提醒权限（AGC，约 8 工作日）；
- Android 分支：本机无 ArkUI-X 工具链，`architecture-x` 变体只做了静态校验，未编译；
- `source.sourceRoots` 在 HarmonyOS build 中已被 hvigor 接受（本次构建通过），
  但其「同名相对路径后者覆盖前者」的语义是否与 ArkUI-X 一致，仍需在 ArkUI-X 工具链下复核。

## 9. Android APK 真实构建（2026-11-15 实测）

### 9.1 工具链（全部本机安装并验证）

| 组件 | 位置 / 版本 |
| --- | --- |
| DevEco Studio | `D:\A-DevEco\DevEco Studio` 26.0.0.865 |
| ArkUI-X SDK | `%LOCALAPPDATA%\ArkUI-X\Sdk\26.0.0\arkui-x`，**26.0.0.28 (Beta2)**（DevEco 插件下载） |
| ACE Tools | 同上 `toolchains\bin\ace.cmd`（`ace config` 已配置 SDK/JDK/Node/ohpm 路径） |
| Android SDK | `D:\android-sdk`：platform-tools、platforms android-33/34、build-tools 30.0.3/34.0.0 |
| Gradle | wrapper 8.4（`repo.huaweicloud.com`）+ 本机 8.7 备用 |
| JDK | **Temurin 17.0.21**（`D:\jdk17\jdk-17`）——DevEco 自带 JBR 是 **JDK 25**，Gradle 8.4 无法运行（`Unsupported class file major version 69`） |

### 9.2 命令与结果（可复现）

```powershell
$sdk = "$env:LOCALAPPDATA\ArkUI-X\Sdk\26.0.0\arkui-x"
$env:PATH = "$sdk\toolchains\bin;D:\A-DevEco\DevEco Studio\tools\node;$env:PATH"
$env:JAVA_HOME = 'D:\jdk17\jdk-17'
$env:ANDROID_HOME = 'D:\android-sdk'

cd apps\arkui-schedule
node tools\set-build-mode.mjs --mode arkui-x   # entry 只编 src/main（无手写/OCR）
ace build apk --debug
```

实测输出：

```
Use ArkUI-X SDK, Version 26.0.0.28
> Task :app:assembleDebug
BUILD SUCCESSFUL in 1m 44s
31 actionable tasks: 31 executed
APK file built successfully.
```

产物：

```
apps/arkui-schedule/dist-android/arkui-schedule-android-debug.apk   50.84 MB
  = .arkui-x/android/app/build/outputs/apk/debug/app-debug.apk
  ArkUI-X 运行库：lib/arm64-v8a/libarkui_android.so 等 20+ 个 .so + classes.dex 557 KB
  含 Handwriting / OcrBatch / reminderAgent 的条目：0（Android 分支物理上不含这些代码）
```

### 9.3 打通 Android 构建时修掉的问题

| # | 现象 | 根因 | 处理 |
| --- | --- | --- | --- |
| 1 | `ace modify` 交互式命令在无 stdin 时崩溃 | readline 被关闭 | 新增 `tools/ace-driver.cjs`，用管道喂 `2`（Android 平台） |
| 2 | `must be equal to one of the allowed values` at `products[1].runtimeOS` | ArkUI-X 的 hvigor 仍按 HarmonyOS schema 校验 | 根 profile 只保留 HarmonyOS product；Android 差异只放在 entry 的 `sourceRoots` |
| 3 | `Cannot find name 'crossplatform'` | ArkUI-X 26 的 ets-loader 不认该装饰器（文档里的 `@crossplatform` 只是 API 能力标签） | 两种模式都清除该装饰器，validator 规则 5 改为「出现即失败」 |
| 4 | `The module target 'ohosTest' is not found` | `ace build apk` 无条件编译 ohosTest | entry profile 增加 `ohosTest` target + `entry/src/ohosTest/module.json5` + 最小 `List.test.ets` |
| 5 | `@ohos/hypium` 无法解析 | 测试模块依赖缺失 | `oh-package.json5` devDependencies 增加 `@ohos/hypium 1.0.25` |
| 6 | ACE 打包 ENOENT：`.arkui-x/ios/.../pkgContextInfo.json` | ACE 的复制逻辑对 iOS 目录不 mkdir | 预建 `.arkui-x/ios/arkui-x/{entry,entry_test}` |
| 7 | Gradle 启动失败 `Unsupported class file major version 69` | DevEco JBR 是 JDK 25，Gradle 8.4 不支持 | 安装 Temurin 17，`JAVA_HOME` 指向它，`ace config --java-sdk` 同步 |

### 9.4 双产物与模式切换

| 产物 | 构建模式 | 命令 | 结果 |
| --- | --- | --- | --- |
| HarmonyOS HAP | `--mode harmony`（entry = main + harmony） | `devecocli build --product default` | `entry-default-unsigned.hap` 0.87 MB，BUILD SUCCESSFUL |
| Android APK | `--mode arkui-x`（entry = main only） | `ace build apk --debug` | `app-debug.apk` 50.84 MB，BUILD SUCCESSFUL |

`tools/set-build-mode.mjs` 会同时切换：根/entry 的 build-profile、两个 hvigorfile（内置任务 ↔ ArkUI-X 任务）、
hvigor 插件依赖，并清理/保留 `@crossplatform`。

### 9.5 仍未验证

- APK **未在 Android 真机/模拟器上安装运行**（本机无 Android 设备；`adb devices` 为空）；
- 手写/OCR 在 Android 上不存在的结论来自「源码隔离 + APK 内容扫描」，未做运行时点击验证；
- ~~HarmonyOS HAP 仍未签名（需 AGC 证书/profile，等设备连接后由 `tools/install-device.ps1` 生成）~~
  → 已在 §10 完成签名 + 真机安装 + hilog/UI 验证。

## 10. 签名与真机安装（2026-11-15 实测）

§8 留下「HAP 未签名、无设备」的尾巴，本节把它补齐：**签名 → 构建 → 安装 → 启动 → hilog → UI 节点** 全链路已在真机上跑通。

### 10.1 工具链与设备

| 项 | 值 |
| --- | --- |
| IDE | `D:\A-DevEco\DevEco Studio`，DevEco Studio **26.0.0.865** |
| HarmonyOS SDK | `D:\A-DevEco\DevEco Studio\sdk\default`（API **26**） |
| hdc | `...\sdk\default\openharmony\toolchains\hdc.exe`（Ver **3.2.0f**） |
| 签名工具 | `...\sdk\default\openharmony\toolchains\lib\hap-sign-tool.jar` |
| JDK | `D:\jdk17\jdk-17`（Temurin **17.0.21**；不能用 DevEco 自带 JDK 25） |
| 构建/签名入口 | `C:\Users\GWL\Desktop\itwillclaude\.tmp\deveco-cli\node_modules\.bin\devecocli.cmd` |
| 华为账号 | `行走的49W 丁浩然`（主账号，已认证），developer-id / team `70086000166631503` |

实测连接的设备：

| 项 | 值 |
| --- | --- |
| serial | `6MFBB25C27205131` |
| 型号 | MatePad Mini 悦读版 `MLR-AL00` |
| 系统 | `const.ohos.apiversion=26`，`const.ohos.fullname=OpenHarmony-7.0.0.111` |
| UDID | `A2DCA977DA029D56868CBA60A01A698B677DB1BA1101B5499A43999D8B6CC07E` |

### 10.2 失败起点：DEVICE_MISSING 与真正根因

第一次尝试是让 CLI 全自动生成签名（期望它自己建 Profile）：

```powershell
devecocli signature generate --product default --force
```

实测失败：

```
[DEBUG] [EnvCheck] Scenario 4 Device check: no cloud devices found, falling back to local hdc
[DEBUG] [EnvCheck] Scenario 4 Device check: local device found but not an emulator
[Debug] FAIL: DEVICE_MISSING "Unable to create the profile file due to missing devices..."
```

真正根因**不在设备侧**：AGC 团队下既没有 HarmonyOS 应用、也没有登记过设备。
`devecocli` 只读 AGC、不写 AGC，因此它无法替你创建应用、证书和 Profile，自然「找不到设备」。
设备本身、hdc 授权、开发者模式当时都是正常的（hdc 能连上、能装包）。

结论：**签名材料必须先在 AGC 网页侧备齐**，CLI 只负责在材料齐备后签发本地密钥与配置。

### 10.3 AGC 手工申请四步

先在 [AppGallery Connect](https://developer.huawei.com/consumer/cn/service/josp/agc/index.html) 手工完成四件事，对象如下：

| 对象 | 标识 / 值 |
| --- | --- |
| 应用 | `itwill schedule`，包名 `com.itwill.schedule`，支持设备「手机 + 平板」，所属项目 `itwill-schedule` |
| appId | `6917621854545473037` |
| projectId | `101653523865711182` |
| 调试证书 | `itwill-debug-cert`（类型「调试证书」，状态生效，失效 **2027-11-15**），由 `signing/itwill-debug.csr` 上传签发 |
| 设备 | `MLR-AL00`（类型「平板」，注册时间 2026-11-15 13:01:59） |
| 调试 Profile | `itwill-debug-profile`（类型「调试」，provisionId `2084126670842794816`，uuid `5657b004-aa48-45c2-b598-bedaf8aa0379`） |

四个步骤（顺序不能乱：证书要绑应用，Profile 要绑证书 + 设备）：

1. **建应用**：项目 `itwill-schedule` → 添加 HarmonyOS 应用，包名 `com.itwill.schedule`，支持设备勾选手机 + 平板。
2. **传 CSR 签证书**：`证书、APP ID 和 Profile` → 证书 → 新增「调试证书」，上传 `apps/arkui-schedule/signing/itwill-debug.csr`，
   签发得到 `itwill-debug-cert`（下载为 `itwill-debug.cer`）。
3. **登记设备 UDID**：设备管理 → 添加设备，填 §10.1 表里的 UDID，设备形态选「平板」。
4. **建调试 Profile**：Profile → 新增「调试」，选上面签好的证书、勾选刚登记的设备，得到 `itwill-debug-profile`（下载为 `itwill-debug.p7b`）。

实测遇到的两个 AGC 页面细节：

- **①「类型」下拉里没有「调试设备」**。新版设备页只有 手机 / 平板 / PC / 2in1 / 运动手表 / 智能手表 / 智慧屏 / 路由器，
  按设备**形态**选「平板」即可，这样它才会出现在调试 Profile 的设备勾选列表里。
- **② Profile 行的「下载」按钮抓不到文件**。它的实现是 `window.open(OBS 签名直链)`，常规下载监听收不到；
  需要从页面 XHR 里取直链（`provision/refresh` → `cfs/file_service/v1/download/object/url`）再自己下载。

### 10.4 登记设备后自动签名恢复可用

AGC 四步做完后，**同一条命令原样重跑即成功**，不需要改任何参数：

```powershell
devecocli signature generate --product default --force
```

实测输出：

```
Start generating p12
Start generating csr
Start generating certificate
Start generating profile
Signing config written to C:\Users\GWL\Desktop\itwillclaude\dsh-sync-suite\apps\arkui-schedule\build-profile.json5
Signature generation completed successfully.
```

它会：

- 在 `%USERPROFILE%\.ohos\config\` 下生成 `default_arkui-schedule_*.{p12,cer,p7b}`；
- 把 `signingConfigs` 写进 `apps/arkui-schedule/build-profile.json5`；
- 之后 `devecocli build` / `hvigor` 就会自动签出 `entry-default-signed.hap`（实测 953,680 B）。

⚠️ **它签发的证书与 `signing/itwill-debug.cer` 不是同一张**（实测两者 cer 的 SHA256 不同）。
两条身份线并存会引出 §10.7 的 `install sign info inconsistent`。

### 10.5 hvigor 只接受加密密码 → 离线签名脚本

自动签名把机器相关的加密串写进了 `build-profile.json5`，不适合提交。手工换成明文密码再构建，直接失败：

```
> hvigor ERROR: Failed :entry:default@SignHap
00303116 Configuration Error
Error Message: The length of the storePassword or keyPassword field in the signature configuration is less than 32. At file: ...\apps\arkui-schedule\build-profile.json5
```

结论：hvigor 的 `SignHap` 只认 DevEco **加密后**的密码串（64 位 hex），明文不可用。
因此仓库里的 `build-profile.json5` 保持 `"signingConfigs": []`（不提交机器相关的加密串），
签名改由离线脚本 `apps/arkui-schedule/tools/sign-hap.ps1` 完成：直接用 SDK 的 `hap-sign-tool.jar` +
明文密码 + 仓库内 `signing/` 材料，绕开 hvigor。

脚本参数（`apps/arkui-schedule/tools/sign-hap.ps1`）：

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `-Hap` | `entry\build\default\outputs\default\entry-default-unsigned.hap` | 待签名的未签名 HAP |
| `-Out` | 输入名 + `-signed.hap` | 输出路径 |
| `-KeyAlias` | `debugkey` | p12 别名 |
| `-StorePass` / `-KeyPass` | `<已脱敏>` | 明文口令（与 `signing/README.md` 一致） |
| `-CompatibleVersion` | `26` | 与 API 26 对齐 |
| `-SkipVerify` | 关 | 跳过 `verify-app` 校验 |

### 10.6 构建 / 签名 / 安装 / 启动命令与输出

```powershell
cd apps\arkui-schedule

# 1) 构建（限制 4 核 + BelowNormal，边用电脑边构建）
powershell -File tools\build-harmony.ps1 -Cores 4

# 2) 离线签名 + 自校验
powershell -File tools\sign-hap.ps1

# 3) 安装（覆盖安装；注意 §10.7 的坑）
hdc -t 6MFBB25C27205131 install -r entry\build\default\outputs\default\entry-default-unsigned-signed.hap

# 4) 启动
hdc -t 6MFBB25C27205131 shell aa start -a EntryAbility -b com.itwill.schedule
```

实测输出：

```
# 构建
> BUILD SUCCESSFUL in 10 s 310 ms（42 tasks）
entry\build\default\outputs\default\entry-default-unsigned.hap   912,422 B

# 签名
sign-app success
signed HAP: entry-default-unsigned-signed.hap (953,791 bytes)

# 校验（sign-hap.ps1 内自动执行 verify-app）
Digest verify result: true, DigestAlgorithm: SHA-256
verify permission sign success
verify: Verify success
verify-app success（exit 0）

# 安装
msg:install bundle successfully.

# 启动
start ability successfully.
```

### 10.7 两个安装坑

| # | 现象 | 根因 | 处理 |
| --- | --- | --- | --- |
| 1 | `msg:error: failed to install bundle. code:9568332 error: install sign info inconsistent.` | 设备上已装的是 `devecocli` 自动签发身份签的包，与 `signing/itwill-debug.cer` 不是同一张证书 | 先 `hdc -t 6MFBB25C27205131 uninstall com.itwill.schedule` 再装，实测成功 |
| 2 | `hdc install` 失败时退出码仍为 `0`（`$LASTEXITCODE=0`） | hdc 的 CLI 行为：失败只体现在输出文本 | **必须看输出文本**（`install bundle successfully`）判断成败，不能只看退出码 |

### 10.8 hilog 15 秒观察结论

冷启动观察命令（实测）：

```powershell
hdc -t 6MFBB25C27205131 shell aa force-stop com.itwill.schedule
hdc -t 6MFBB25C27205131 shell hilog -r          # 清缓冲
hdc -t 6MFBB25C27205131 shell aa start -a EntryAbility -b com.itwill.schedule
# 等 15 秒
hdc -t 6MFBB25C27205131 shell hilog -x > hilog-final.txt
```

结论：

- 采集 **1722 行**日志；`jscrash|appfreeze|Fatal|SIGSEGV|SIGABRT` 命中 **0**；
- 15 秒后进程 `com.itwill.schedule` **仍存活**（PID 26968）；
- 应用侧 **31 条 E 级**日志全部是框架噪声，不构成崩溃证据：
  `CODE_SIGN [XpmIoctl] Ioctl cmd ... failed: Invalid argument (ignore)`、
  `WMS SetWindowType: permission denied!`、
  `ArkCompiler PandaFileSnapshotInterfaces::ReadCrossBundleHspInfo failed`、
  `data_share_manager_impl RegisterClientDeathObserver failed`、
  `Ace LoadThemeFont: Failed to load font default.ttf`、
  `AceAppBar read abc file success!`（这条虽是 E 级，语义是成功）；
- 日志里另有 2 条 `OnProcessDied`（`com.huawei.hmos.clouddrive`），与本应用无关；
- `/data/log/faultlog/faultlogger/` 在本机 shell 下 `Permission denied`，取不到 faultlogger 文件，
  因此本节的判据是「hilog 无 jscrash / appfreeze + 进程存活」，**不是** faultlog 为空。

### 10.9 UI 实证

设备锁屏时 `devecocli ui layout` 只能拿到锁屏节点（`ScreenLockRootComponent`），必须先唤醒并解锁：

```powershell
hdc -t 6MFBB25C27205131 shell power-shell wakeup
hdc -t 6MFBB25C27205131 shell "uitest uiInput swipe 1280 1400 1280 300 300"
```

然后再取节点树：

```powershell
devecocli ui layout --device 6MFBB25C27205131 --format json --mode simplified
```

实测拿到 2560×1600 的真实页面节点，文本为：`2026-11-15`、`点击选择日期`、`今天`、`今日待办`、
`全部未完成`、`仅本机`、`这一天还没有日程`、`点击底部「新建」记录一条，或切换日期`，
按钮 `新建` / `AI 汇总` / `同步`。

截图（`hdc shell snapshot_display -f /data/local/tmp/itwill.jpeg` + `hdc file recv` 取回）：

![鸿蒙真机运行截图（2560×1600）](images/harmony-device-run-2026-11-15.jpeg)

文件：`docs/images/harmony-device-run-2026-11-15.jpeg`，2560×1600，107,467 B。

### 10.10 仍未验证与边界

- **release 证书未做**：本节全部基于「调试证书 + 调试 Profile」，只能装到已登记 UDID 的设备上；
- **调试身份不可上架**：`itwill-debug.cer` / `itwill-debug.p7b` 是调试用途，不能用于应用市场发布；
- **换设备要重新登记**：Profile 绑定 UDID，换一台设备必须回 AGC 重新登记 UDID 并重建调试 Profile，否则安装失败；
- **有效期**：调试证书与 Profile 均到 **2027-11-15**，到期需重签并同步更新仓库内 `signing/`；
- **faultlog 目录无权限**：`/data/log/faultlog/faultlogger/` 在本机 shell 下 `Permission denied`，崩溃判定依赖 hilog 与进程存活；
- **未做多设备 / 多分辨率验证**：只测了 `MLR-AL00` 一台（2560×1600 平板），手机形态与其它分辨率未验证；
- `apps/arkui-schedule/tools/install-device.ps1` 本次**未使用**（安装走的是直接 `hdc install`），其行为未验证。

## 11. 手写板功能与产物级验收（2026-11-15 实测）

### 11.1 团队须知：为什么「源码测试全绿 + BUILD SUCCESSFUL」但产物缺功能

这是本轮最重要的教训，**验收口径的失误**，必须记住：

| 环节 | 当时看到的 | 实际情况 |
| --- | --- | --- |
| `node --test` | 218→306 全绿 | 测的是 `src/main` 的纯逻辑，**没测产物内容** |
| `hvigor` 输出 | `BUILD SUCCESSFUL` | 只代表编译了 `aceModuleRoot` 里的东西 |
| 解包 HAP | —— | `main_pages.json` **只有 4 页**（无 `pages/Handwriting`），`modules.abc` 里 `Handwriting`/`hw-page-`/`PageBook`/`OcrBatch` 命中 **0** |

两个原因叠加：

1. **`.arkui-x/arkui-x-config.json5` 里的 `{crossplatform:true}`**：它会让 hvigor 判定这是 ArkUI-X 工程，
   进入 crossplatform 模式 —— `aceModuleRoot` 固定 `entry/src/main/ets`、`@kit.CoreVisionKit` 被
   `can't support crossplatform application` 拦下、**`src/harmony/**` 整棵不参与编译**。
2. **`entry/build-profile.json5` 的 `targets[].source.sourceRoots` 对 entry 模块不生效**：
   查 hvigor 插件源码（`src/utils/source-roots-utils.js`）可见它只用于**依赖的 HAR/HSP**，
   对 entry 自己的 ets 源根无效。之前"构建接受了这个字段"只是没报错，不代表生效。

=> 结论：**构建通过 ≠ 交付通过**。任何"鸿蒙专属代码"必须以产物内容为准。

### 11.2 修复：文件级覆盖 + 交叉平台开关 + 产物断言

| 机制 | 文件 | 说明 |
| --- | --- | --- |
| 覆盖层 | `apps/arkui-schedule/tools/overlay.mjs` | `apply`：把 `entry/src/harmony/**` 按相对路径复制到 `entry/src/main/**`（被覆盖的写进 `.platform-overlay/backup/`、新建的记账）；`restore`：逐字节还原并删除新建文件。**可逆、不污染工作区** |
| 交叉平台开关 | `tools/set-build-mode.mjs` | harmony 模式把 `.arkui-x/arkui-x-config.json5` 改名 `.harmony-off`（并去掉 `local.properties` 的 `arkui-x.dir`）；arkui-x 模式再放回 |
| 产物断言 | `tools/verify-hap.mjs` | 自带 ZIP 解析（无依赖）。鸿蒙：`main_pages.json` 必须含 `pages/Handwriting`，`modules.abc` 必须含 `Handwriting`/`hw-page-`/`PageBook`/`OcrBatch`，且含 Pen Kit 或 OCR 符号；APK：上述符号必须 **0 次** |
| 流水线 | `tools/build-harmony.ps1` | `apply overlay → devecocli build → restore overlay → verify-hap`；构建失败也会 restore |

实测输出（2026-11-15 15:14）：

```
> hvigor BUILD SUCCESSFUL in 26 s 996 ms
已还原：删除 5 个新建文件、写回 3 个备份文件

== verify HAP contents ==
产物：…\entry-default-unsigned.hap（1267692 B，13 个条目，模式 harmony）
  ✓ main_pages.json 含 pages/Handwriting（108 B）
  ✓ modules.abc 含 Handwriting（16 次）
  ✓ modules.abc 含 hw-page-（1 次）
  ✓ modules.abc 含 PageBook（2 次）
  ✓ modules.abc 含 OcrBatch（7 次）
  ✓ 含手写/OCR 能力痕迹（Pen Kit 3 次 / OCR 3 次）
✓ 产物验收通过
```

顺带修掉的真编译错误：`platformFeatures.ts` 里从 `.ts` import `.ets`（`ReminderService`）被 ArkTS 禁止
（`Importing ArkTS files in JS and TS files is forbidden`）→ 两棵树里都改名为 `platformFeatures.ets`。

### 11.3 手写板功能（本轮实装）

| 能力 | 实现要点 | 纯逻辑（Node 可测） |
| --- | --- | --- |
| 可选分页（默认 1 页，上限 10） | `PageBook`：页序 → 画布槽位映射，删中间页后其余页笔迹跟随；`HandwritingPagerState` 用扁平字段同步给 ArkUI | `model/pageBook.ts`（16 用例） |
| 页条 | 画布上方页码块 + 「＋」，当前页高亮，点页码跳页 | — |
| 框选（框内不 OCR） | overlay 是笔迹 Canvas 的**兄弟节点**（截图只截 `hw-page-<slot>`，框/手柄/× 不进图）；归一化坐标 0..1 → `fillRect` 填白 | `model/regions.ts`（17 用例） |
| 两阶段识别 | 阶段 A 逐页截图落盘 `attachments/<sha256>.png`（**先全部落盘**）→ 阶段 B 有框页 `release → maskPage → 二次截图 → recognize`，无框页直接识别 | `model/pageCapture.ts`（22 用例） |
| 正文拼接 | `composePageBody`：每页文字（`replaceComplexBlocks` 降级表格公式）+ 该页占位符 `[图表/公式: 查看手迹 · 第N页·区域K]`（按 y 升序） | `model/attachments.ts` |
| 笔工具 | 5 笔刷（钢笔/圆珠笔/铅笔/马克笔/荧光笔）+ 5 档粗细（2/3.5/5/7/10）+ 5 色 + 橡皮（`destination-out`，宽度×4）+ 撤销/重做（按页、≥20 步） | `model/brush.ts`（25 用例）、`model/strokeHistory.ts`（14 用例） |
| 唯一完成入口 | 底部 **「完成（统一识别）」**，无"翻页即识别"路径；`ocr_text` 只保留遮罩图识别文本，正文另加占位符 | — |

测试总数：`node --test` **306 pass / 0 fail**（原 218 + 88 新增），`validate-app.mjs` 8/8。

### 11.4 仍未验证 / 已知取舍

- **真机手势与渲染未验**（验证时平板处于锁屏 PIN 界面，`aa start` 报 `10106102`）：落笔、铅笔抖动、
  钢笔速度调制、橡皮擦除观感、框选手势命中、`componentSnapshot` 是否真的不含 overlay、填白后重绘是否够一帧；
- 马克笔/荧光笔是**逐段描边**，半透明笔刷在接缝处会重复叠加偏深（取舍：不每帧整页重绘）；
- 「一笔成形」（停顿 600ms 判定直线/矩形/圆）只留 `TODO`，未实现；
- `StrokeHistory` 没有 `redoDepth`，「重做」只有可用/不可用，没有步数；
- 填白是**破坏性**的（抹掉框内笔迹），依赖"阶段 A 已先落盘原图"这一顺序保证；取消整批时不会恢复画布。

## 12. Pen Kit 评估与手写板定版（2026-11-15 实测）

### 12.1 Pen Kit spike：不通过（已回退自研）

`@kit.Penkit` 在本机 SDK 里存在（`sdk/default/hms/ets/kits/@kit.Penkit.d.ts` → `@hms.stylus.HandwriteComponent.d.ets`，
API 26 声明齐全，`tablet-hmos.json` 也声明了 `SystemCapability.Stylus.Handwrite`），但真机 spike 在第 2 项失败：

```
E ArkCompiler: TypeError: Cannot read property createSystemHspModuleResourceManager of undefined
    at initPaintView (penkit|penkit|1.0.0|.../HspPaintController.ts:15:1)
    at PaintController (penkit|@hw-penengine/library|1.0.20240621|.../PaintController.ts:189:14)
    at HandwriteController (penkit|penkit|1.0.0|.../HandwritePaint.ts:373:1)
    at PenKitSpike entry (.../PenKitSpike.ets:27:45)
E AceRouter: failed to create page: pages/PenKitSpike
```

`new HandwriteController()` 依赖 Pen Kit 自带 HSP 模块的资源管理器，普通 entry 应用（系统 hms 包形态）取不到；
要修就得把 Pen Kit 的 HSP 作为依赖正确接入，属文档外的逆向。按 gate 规则**停止改造、回退自研**。

> 结论（写进设计取舍）：**`@kit.Penkit` 是闭源系统组件，不能 fork/修改**，只能用其公开 props
> （`defaultPenType` / `defaultPenInfo` / `hiddenTools` / `widthRatio` / `heightRatio` / `maxCanvasHeight` / `scaleDisabled`）；
> 我们选择仿制其交互而非集成，是因为它没有分页概念、存专有笔记文件、导出图片能否用于 OCR 未验证，
> 与"分页 + 逐页截图 + 框选遮罩"链路冲突。

### 12.2 手写板定版（自研，真机验证）

工具条 9 个位置（竖屏顶部横排 ≤48vp；横屏左侧竖排 rail ≤56vp）：

```
[笔形▾] [粗细▾] [颜色▾] [橡皮] [手动框] [撤销] [重做] [− n/m +] [完成]
```

- 笔形按钮显示**当前笔刷名 + ▾**（钢笔/圆珠笔/铅笔/马克笔/荧光笔），粗细显示**当前档位圆点 + 数值 + ▾**，
  颜色显示 20×20 色块 + ▾；按钮宽度**按内容自适应**（`minWidth(44)` + 左右 8vp padding，`flexShrink(0)`），
  整行 `Scroll` 横向滚动（溢出就滚、不换行、不压缩、不省略、禁 `TextOverflow.Ellipsis`）。
- 二级面板是**绝对定位浮层**（`minWidth(140)`，行高 44），不挤压画布、不遮画布中心。
- 步进器 `− n/m +`：`−` = 删除当前页（**两次确认**，只剩 1 页置灰）；`+` = **在当前页之后插入**空白页并跳转（上限 10）。
- 页用**稳定 id**（`p1/p2…`，`pageBook.ids`），插页/删页时笔迹、框、撤销历史、截图 id 一起跟随；占位符「第N页」用显示顺序。
- 「清空本页」已删除（用户要求：删除就够了），代码与 UI 里 `清空` 字样零命中。
- 首次进入弹一次引导（`preferences` 的 `handwriting.tipShown`），之后不再出现；页面无常驻提示与开发期文案。

真机 layout 证据（`devecocli ui layout`，1600×2560 竖屏）：

```
钢笔 @38,138→105,185   ▾ @110,138    3.5 @195,138→241,185  ▾ @246,138
(色块) ▾ @359,138      橡皮 @402,114→507,209   手动框 @516,114→654,209
↶ @664,114→769,209     ↷ @778,114→883,209      − @893,114→988,209
1/1 @988,114→1121,209  + @1121,114→1216,209    完成 @1429,114→1581,209（152px）
Canvas hw-page-p1: 0,218 → 1600,2494（高 2276/2560 = 88.9% 屏高）
```

菜单（点开后 `ui layout` 里可见）：笔形 `钢笔 ✓ / 圆珠笔 / 铅笔 / 马克笔 / 荧光笔`；
粗细 `2 vp / 3.5 vp / ✓ / 5 vp / 7 vp / 10 vp`。hilog 自证：`[hw] menu=brush open=1` / `[hw] menu=size open=1`。

### 12.3 端到端真机验证（写→框→完成）

操作：首页「新建」→「手写板」→ `uitest uiInput swipe` 写 2 笔 → 点「手动框」→ 拖一个框 → 点「完成」。

结果（回到编辑页后的 `ui layout`）：

```
正文
[图表/公式: 查看手迹 · 第1页·区域1]     ← 占位符写入正文
手迹附件（1 页）
```

hilog 同时出现真实 OCR 引擎日志（证明不是假通过）：

```
hiai.vision/OCR_LIB_MSG: LoadDetectModel::end : 195.08 ms
hiai.vision/OCR_LIB_MSG: InitLibrary::ocr finish : 205.51 ms
```

进程始终存活（同 PID），无 jscrash/appfreeze。截图：
`docs/images/ui-index-portrait.jpeg`、`ui-handwriting-portrait.jpeg`、`ui-handwriting-toolbar-menu.jpeg`、
`ui-edit-handwriting-result.jpeg`。

### 12.4 未验证 / 边界

- **横屏截图没取到**：`uitest uiInput` 无 `rotate` 命令、设备无 `wm`、`devecocli ui window` 只能 list；
  `orientation: auto_rotation` 只能等用户开系统自动旋转后物理横屏验证。仓库里的
  `ui-index-landscape.jpeg` 是**旋转失败**的那张（内容与竖屏相同），已如实标注，不当作横屏证据。
- 压感/铅笔抖动的手感只有"真机写过、不崩"这一级结论，缺少笔尖压力与视觉评估（工具注入无法产生压感）。
- 多分辨率/手机形态未验（只测 MLR-AL00 一台 1600×2560 平板）。
- AI 三个源的真机「测试」未做（没有可用 key）。


## 13. 收口批次（2026-11-15 夜）：笔迹设置 / 主从布局 / 附件 zip / 未完成索引 / 日程桥

### 13.1 产物

| 产物 | 大小 | SHA256 |
| --- | --- | --- |
| `dist-harmony/arkui-schedule-harmony-debug-signed.hap` | 2,133,649 B | `E7E8245CB542ED2E7316DD6C62D073DEABDEF0858DB2F91263F919F98BE662A3` |
| `dist-android/arkui-schedule-android-debug.apk` | 53,628,063 B | `FE20B6D7830C8F6B3583A552EEA4876D1F331EF93BC2CB781C111C2295C3AF9C` |

回归：App `node --test` **704 pass / 0 fail**；插件包 **98 pass / 0 fail**；`validate-app` **8/8**；
`verify-hap`（鸿蒙）`pages/Handwriting` + `Handwriting` 16 次 / `hw-page-` 1 / `PageBook` 2 / `OcrBatch` 7；
`verify-hap --apk` **6/6**（无 Handwriting / OcrBatch / recognizeText / PenKit / hw-page- / HandwriteComponent）。

### 13.2 真机已验（MLR-AL00，1600×2560 与 2560×1600，2026-11-15）

- **笔迹设置合并菜单**：工具条只剩 `‹ | 钢笔 · 3.5 · 黑 ▾ | 橡皮 | 手动框 | ↶ | ↷ | [−|+] [1/1] [‹|›] | 完成`；
  点开后三段齐全（实测 bounds：`笔形` 19,296 / `粗细` 19,581 / `颜色` 19,754，5 笔刷 + 5 档 + 5 色全部可见）；
  选「圆珠笔 + 5 + 红」→ 按钮文案变 `圆珠笔 · 5 · 红` 且**面板不关**（hilog `[hw] ink … panel=open`）。
- **分页三单元格（横屏）**：`−`@0,988→84,1083 与 `+`@87,988→171,1083 同格；`1/1`@0,1087→171,1182；
  `‹`@0,1187→84,1282 与 `›`@87,1187→171,1282 同格；`完成`@0,1411→171,1516 固定底部**可见**。
- **分页三单元格（竖屏）**：`−`@1144 / `+`@1188 / `1/1`@1239 / `‹`@1334 / `›`@1378 / `完成`@1429，全部完整（各 42px）。
- **草稿**：画 2 笔 → `[hw] draft saved pages=1 bytes=24841`（debounce 2s）→ 点 `‹` → `[hw] exit` → 再进 → `[hw] draft restored … current=1`。
- **插页 / 删页**：`+` → `2/2`（`[hw] pages insert total=2 canDelete=true`）；`−` → 两次确认（`stage=1` → `stage=2`）→ `1/1`（`canDelete=false`）。
- **竖屏单列**：内容宽 768vp < 840vp → 单列，列表 57→1543，**无右栏节点**。
- **横屏主从**：左栏 411vp + 竖分割线 + 右栏 788vp（内容 720 上限居中）。
- **首页 AI 汇总第一项**：`✨ 今日汇总` @988,285 紧贴列表首位，空态灰字；头部 `✨ AI 汇总` + `⚙ 设置`（无 `⋯`、无提醒）。
- **主从编辑**：点「新建」→ 右栏直接变表单（标题 / 正文 / 手写板 / 记录者 / 完成情况 / 取消 / 保存日程），不再跳二级页。

### 13.3 真机未验（设备锁屏，待解锁后补）

- 附件 zip 生成与「仓库里只有 zip」的 `git ls-files` 证据；
- 详情页从 zip 解压显示手迹（新链路）与旧散图回退；
- `GitBridgeHost` 隐藏 Web 在真机 WebView 里加载 jszip、`zipUpsert/zipRead` 真实往返；
- 启动自动 pull 的 `[sync]` 日志与下拉刷新；
- 「全部未完成」读 `open.jsonl` 后的列表结果；
- Android APK 打开带手迹数据能否显示附件（JSZip 两端通用性）。

### 13.4 已知限制

- `@ohos.zlib` 在 ArkUI-X 安卓侧不可用 → zip 统一走 WebView 里的 **JSZip 3.10.1**（MIT，`rawfile/git/jszip.min.js`）。
- zip 用 STORE（不二次压缩 JPEG）：体积≈原图之和，一天 10 页 ≈1.5MB 以内。
- 电脑端工具依赖 `dsh-dots` 的 `tools` 服务（可选注入，`config.scheduleTools:false` 可关）。
- 跨设备「全部未完成」仍走全量扫描（索引只覆盖本机设备目录）。
- 手写板旋转坐标系、压感体感、多分辨率适配仍属未量化验证项。
- 本轮修掉的真编译坑：`Web.darkMode` 在 ArkUI-X 不支持（`11706007`）、ArkTS 禁止对象字面量作类型、`failure.code` 需显式收窄。

### 13.5 模拟器（DevEco 本地）尝试结论

- 镜像：`HarmonyOS 7.0.0(26.0.0) tablet`（1.93 GB），`devecocli emulator image list` 显示 `Downloaded=true`；许可 `emulator license accept` 已接受。
- 实例：`devecocli emulator create pad7 --device-type tablet --os-version "HarmonyOS 7.0.0(26.0.0)"` 成功，`emulator list` 显示 `running`。
- **但 hdc 始终连不上**：`emulator start` 报 `launched but did not appear in hdc list targets within the timeout`；
  `hdc kill` → `hdc start` 后 `list targets` 仍为 `[Empty]`；`hdc tconn 127.0.0.1:{5555,8710,18710,6666}` 全部 `Connect failed`；
  进程层面 `Emulator` 进程确实在跑（PID 950328），说明是**设备侧 hdc 服务未暴露**，不是实例没起。
- 结论：**模拟器可下载 / 可创建 / 可启动，但本轮 hdc 连不上，未用于任何验证**。
  另注：现有 HAP 的 Profile 只绑物理平板 UDID，模拟器即使连上也大概率装不上，因此它至多用于 UI 布局迭代，不能替代真机验收。

### 13.6 发布（GitHub Release）

- `tools/publish-release.ps1`：token 取自 `git credential fill`（全程不打印），创建/更新 release 并上传 asset；
  上传地址用 `upload_url.Split("{")[0]` 截断（否则 PowerShell 报 `Invalid URI`）。
- Release：`v1.0.0-debug`，asset `arkui-schedule-harmony-debug-signed.hap`；
  body 从 **UTF-8 文件**读入（PowerShell 命令行参数会丢中文，第一版 body 就变成了 `?????`，已用 `-Body [byte[]]` 修正）。
- 签名现状：`devecocli signature generate --force` 只更新了 **Profile**（`uuid cbe5a02f…`、`type=debug`、绑平板 UDID），
  **证书未更换**（指纹与旧证书一致）——AGC 调试证书按团队唯一，换证需在控制台吊销后重新签发；
  用户已接受该风险（调试证书只绑单设备、不可上架、不能装到别人设备；正式发版用发布证书，与它无关）。
- `signing/itwill-debug-v2.csr` + `signing/pass.txt` 留作备份（均未入库，`signing/` 已在 `.gitignore`）。

### 13.7 `ui layout` 解析器（工具链健壮性）

- `devecocli ui layout` 的真实输出会混入 `- Dumping layout…` 进度行、PowerShell 的 stderr 提示与 ANSI 颜色，
  直接 `JSON.parse` 会失败（`devecocli ui layout 输出无法解析`）。
- 已抽出纯函数 `apps/arkui-schedule/tools/layout-parse.mjs`：`stripAnsi` / `extractJsonArray` / `parseLayoutOutput`
  / `layoutTexts` / `findByText` / `centerOf` / `screenSize`；`device-accept.mjs` 改为调用它。
- 单测 `tools/test/layoutParse.test.mjs`（9 例，固定样例文本，不依赖真机）：噪声前缀、ANSI、截断、空数组、嵌套摊平、根节点 bounds 用于屏幕尺寸。

## 远程控制页真机验收（2026-11-17）

> 本轮为「按访问方式填字段」新 UI 的首次真机验收。执行人：执行子代理 `pm/qa-remote-device`；时间 2026-11-17 22:21–23:20（Asia/Shanghai）。

### 设备与产物

| 项 | 值 |
| --- | --- |
| 设备 | `MLR-AL00`，serial `6MFBB25C27205131`（USB），API 26 |
| 平板 IP / 电脑 IP | `192.168.1.10` (wlan0) / `192.168.1.6` (WLAN 3)，同一 `/24` |
| 对照实例 | `http://192.168.1.6:3080/?token=<已脱敏>`（仅此端口，未连其他实例；token 值不落库，2026-11-19 清理） |
| 构建 | `powershell -File tools/build-harmony.ps1` → `BUILD SUCCESSFUL in 2 min 59 s`；`node tools/overlay.mjs status` → `[overlay] applied=false` |
| 签名 | `powershell -File tools/sign-hap.ps1 -Deliver -StorePass <已脱敏>`（口令只放 `signing/pass.txt`，git-ignored） |
| HAP | `dist-harmony/arkui-schedule-harmony-debug-signed.hap`，**2,881,758 B** |
| SHA256 | `C2455DBC5FED2FEC86D9811A865BEA267B099D388688F2080F0E6F9E0E5D219B` |
| 安装 | `hdc -t 6MFBB25C27205131 install -r <hap>` → `install bundle successfully`（**覆盖安装，全程未 uninstall**） |
| 装机版本 | `versionName 1.0.0` / `versionCode 1000000`（`bm dump -n com.itwill.schedule`） |
| 产物断言 | `node tools/verify-hap.mjs --hap dist-harmony/…-signed.hap` → 6/6 通过 |

### 逐条结果

| # | 验收项 | 结论 | 证据 |
| --- | --- | --- | --- |
| 1 | 局域网方式打开内嵌 Web，加载出 DSH 界面 | **通过（带已知缺陷）** | 设置 → 远程控制 → 访问方式「局域网直连」+ 局域网地址 `192.168.1.6` + 端口 `3080` → 点「打开远程控制」→ 内嵌页渲染出 DeepSeek Harness 完整 UI（侧边栏「插件 / 自动化任务 / 更多」、工作区 `CodexAirRemote`、`itwillclaude`、用户「久叶草」、主区「探索未至之境」），非白屏、非错误页。**但左下角持续显示「连接异常，刷新重试」**，hilog 有 `ERR_WS_UPGRADE(-173)`，即 HTTP 页面可达、WebSocket 未握上，实际会话不可用 |
| 2 | 横竖屏往返（竖→横→竖） | **未执行** | 设备无 `wm` / rotation 命令，`uitest uiInput` 无 rotate，`snapshot_display` 无旋转参数（`usage: snapshot_display [-i] [-f] [-w] [-h] [-t] [-m]`）；需**人工物理转动平板**后复测。与 §10 记录的限制一致 |
| 3 | 返回栈 | **通过** | ① 远程页返回设置页后 `192.168.1.6` / `3080` / 局域网直连 全在（截图 `remote-back-settings.jpeg`）；② 连做 2 次「进入→返回」，每次都能正常回到设置页且值不重置；③ 从设置页再返回一次直接回首页，栈里没有重复设置页；首页页头仍只有「今天」+「⚙ 设置」 |
| 4 | 错误路径（端口 9999） | **通过** | 端口改 `9999` → 地址预览 `http://192.168.1.6:9999/` → 打开后 WebView 约 **50 s** 超时，页面显示可读中文：「打不开这台电脑上的 DSH 页面」「页面加载失败（**-7**）：ERR_TIMED_OUT」「重试」「用浏览器打开」。ERROR CODE 是 **-7（超时）**，不是 **-29**（明文被拦），也不是白屏/崩溃 |
| 5 | token 缺失路径 | **不通过** | 局域网方式拼出的 `http://192.168.1.6:3080/` 本身不含 token（App 也提示「地址未包含 token，DSH 可能要求登录」）。打开后**没有**出现 401/登录页，而是完整 DSH UI + 左下「连接异常，刷新重试」。PC 侧对照：带 token 与不带 token 的 `GET /` **都是 200、内容同长 59,207 B**，说明该实例只在 WS/会话层校验 token，HTTP 层不返回 401 —— 「去掉 token 应看到 401/登录提示」这条在本实例上不成立 |

### 截图（`docs/images/`）

| 文件 | 内容 |
| --- | --- |
| `remote-settings-lan.jpeg` | 新 UI 远程控制组：访问方式=局域网直连、地址 `192.168.1.6`、端口 `3080`、「地址未包含 token」提示、打开远程控制按钮 |
| `remote-mode-dropdown.jpeg` | 访问方式下拉 6 项：局域网直连 / Tailscale 组网 / 公网 IPv6 直连 / Cloudflare 隧道 / 手动填地址 / 网易 UU 远程（不可用） |
| `remote-lan-landscape.jpeg` | 第 1 条：局域网方式内嵌页加载出 DSH 界面（横屏 2560×1600），左下角带「连接异常，刷新重试」 |
| `remote-no-token.jpeg` | 第 5 条：地址无 token 时仍是 DSH UI + 连接异常，未见 401/登录页 |
| `remote-back-settings.jpeg` | 第 3 条：从远程页返回后设置项仍在（地址/端口/预览地址） |
| `remote-error-port.jpeg` | 第 4 条：端口 9999 的中文错误页（`-7` ERR_TIMED_OUT） |
| `remote-manual-token.jpeg` | 补充对照：手动方式粘贴**带 token 的完整地址**后重开，仍是 DSH UI + 连接异常 |
| `remote-lan-2026-11-17.jpeg`、`remote-port-required-2026-11-17.jpeg` | **非本轮生成**（22:42 / 22:49，内容与本轮一致但非本次执行所拍），仅作留档，不作为本轮结论依据 |

### hilog 关键行（本机 `hilog -x`，已清空后按步骤重取）

```
11-17 22:59:22.567 59381 59381 W C03F00/com.itwill.schedule/ArkCompiler: [debugger] DebuggerImpl::NotifyScriptParsed:
    Script already been parsed: url: entry|entry|1.0.0|src/main/ets/pages/RemoteControl.ts
11-17 22:59:23.456 59381 59572 I A04510/com.itwill.schedule/chromium: [../../net/url_request/url_request.cc:824]
    [WebNetwork] URLRequestCanceled error:ERR_WS_UPGRADE(-173) url:ws://192***
11-17 23:09:36.767 59381 59572 I A04510/com.itwill.schedule/chromium: [arkweb_http_network_transaction_ext.cc:344]
    [WebNetwork] NetworkTransactionTimeout ip: connectionInfo:unknown receivedBodyBytes: 0 url:h**p://192***
11-17 23:09:36.772 59612     1 I A04511/com.itwill.schedule:render/chromium: [blank_screen_detector.cc:167]
    BlankScreenDetector::RunDetectionTask blank screen detected result_count 0
11-17 23:13:47.086 59381 59572 I A04510/com.itwill.schedule/chromium: [../../net/url_request/url_request.cc:824]
    [WebNetwork] URLRequestCanceled error:ERR_WS_UPGRADE(-173) url:ws://192***
```

- `grep -c -iE 'JS Crash|FATAL|jscrash|SIGSEGV|Abort'` → **0**（全程无 JS Crash / FATAL，无崩溃）。
- 端口 9999 时的 `ERR_WS_UPGRADE` 之外的连连 `NetworkTransactionTimeout` + `blank screen detected` 解释了为什么错误页要等约 50 s：Windows 侧对未监听端口是**丢弃 SYN**而非拒绝，Chromium 只能等超时。

### 遇到的问题（复现要点）

1. **签名口令**：`tools/sign-hap.ps1 -Deliver` 直接跑会 `ERROR: 11014003 Init keystore failed / keystore password was incorrect`。
   原因：`signing/itwill-debug-v2.*` 只有 `.p12` + `.csr`（缺 `.cer`/`.p7b`）→ 脚本回退 v1，但 `signing/pass.txt` 存的是 **v2** 口令（`-Deliver` 会优先读它）。
   绕过：显式 `-StorePass <已脱敏>`（v1 口令，见 `signing/README.md`）。建议脚本在回退 v1 时忽略 `pass.txt` 或给出明确提示。
2. **下滑手势会退出页面**：从 y≈1300（贴近底部手势区）向下滑会被系统当成返回/回桌面，我曾因此从设置页被弹回首页。改用 `uitest uiInput dircFling 3 800 150`（方向 3 = 向下滚，方向 2 = 回顶部）稳定可达远程控制组。
3. **`uitest uiInput text` 会叠字**：端口字段先有 `0`，连续输入后变成 `30805`，必须点字段 + `keyEvent 2055` 逐字删除再输入；每步都要用 `devecocli ui layout` 复核字段值，不能只看光标。
4. **疑似并行人工操作**：22:42 / 22:49 出现两张非本轮截图，期间还发生过一次「自动回到首页」和端口多一位；本轮结论一律以 22:59 之后重新截图/取日志的证据为准。

### 未验证 / 边界

- 横竖屏往返（需物理转动平板；命令与判定标准见下）。
- 「网易 UU 远程（不可用）」只确认下拉项文案与禁用外观，未逐项点检禁用态原因文案。
- 端口 `1`（Chromium 保留端口，预期 `ERR_UNSAFE_PORT -312`）未单独跑，只跑了 9999。
- WS 握不上（`ERR_WS_UPGRADE -173`）的根因未定位：带 token 的完整地址同样复现，需下一轮在 DSH 实例侧看 WS 路径/鉴权。

### 复现命令

```powershell
$hdc = 'D:\A-DevEco\DevEco Studio\sdk\default\openharmony\toolchains\hdc.exe'
# 覆盖安装（严禁 uninstall）
& $hdc -t 6MFBB25C27205131 install -r apps\arkui-schedule\dist-harmony\arkui-schedule-harmony-debug-signed.hap
& $hdc -t 6MFBB25C27205131 shell "aa start -a EntryAbility -b com.itwill.schedule"
# 竖屏/横屏往返（需人工把平板转过来后执行）
& $hdc -t 6MFBB25C27205131 shell "rm -f /data/local/tmp/r.jpeg; snapshot_display -f /data/local/tmp/r.jpeg"
& $hdc -t 6MFBB25C27205131 file recv /data/local/tmp/r.jpeg docs\images\remote-lan-portrait.jpeg
# 错误页证据
& $hdc -t 6MFBB25C27205131 shell "hilog -r"; & $hdc -t 6MFBB25C27205131 shell "hilog -x" | Select-String -Pattern 'ERR_WS_UPGRADE|blank screen|NetworkTransactionTimeout'
```

## 14. 首次真机全链路：编译 / 签名 / 安装 / 启动 / 验收（2026-11-19 实测）

本节记录 2026-11-19 首次把 ArkTS 应用**真实编译、签名、安装并在 MLR-AL00 平板启动**的证据，并据此诚实翻转 §6 / §13 中「无设备、unverified」的标记。原则：**FAIL 保持 FAIL**，需要点按注入的交互流程仍标 unverified，不因设备已连上而自动判通过。

### 14.1 设备与工具链

| 项 | 值 |
| --- | --- |
| `hdc list targets` | `6MFBB25C27205131` |
| 设备型号 | `MLR-AL00` |
| 系统 | `const.ohos.apiversion=26`，软件 `MLR-AL00 7.0.0.111(SP16C00E111R4P2)` |
| IDE | `D:\A-DevEco\DevEco Studio`（SDK `sdk\default`，API 26） |
| hvigor | `6.26.9` |
| hdc | `sdk\default\openharmony\toolchains\hdc.exe`，Ver `3.2.0f` |
| devecocli | npm `@deveco/deveco-cli@1.3.0-stable`，重装于 `C:\Users\GWL\Desktop\itwillclaude\.tmp\deveco-cli` |

> devecocli 原目录此前被删除，本次重装（`npm install` exit 0，252 包）后才可构建。原因：`tools/build-harmony.ps1` 与 `tools/device-accept.mjs` **硬编码**该路径，不可改指向。

### 14.2 首次真实编译失败与修复（commit `cec3c93`）

第一次 `build-harmony.ps1 -Cores 4 -Product default` 在 `entry:default@CompileArkTS` 失败，恰好 **5** 个错误（原文引用）：

| # | 错误（原文） | 位置 |
| --- | --- | --- |
| 1 | `Property 'enabled' in type 'ActionButton' is not assignable to the same property in base type 'CustomComponent'.` | `components/ActionButton.ets:42` |
| 2 | `Property 'background' in type 'ActionButton' ...`（同类继承冲突） | `components/ActionButton.ets:73` |
| 3 | `The struct name cannot contain reserved tag name: 'CalendarPicker'.` | `components/CalendarPicker.ets:36` |
| 4 | `Property 'lineHeight' does not exist on type 'ButtonAttribute'.` | `pages/Settings.ets:2305` |
| 5 | `The struct 'CalendarPicker' cannot have the same name as the built-in component 'CalendarPicker'.` | `components/CalendarPicker.ets:36` |

修复 commit `cec3c93`：`ActionButton.enabled` → `actionEnabled`（41 处调用点）、`background()` → `buttonBackground()`、struct / 文件 `CalendarPicker` → `MonthCalendar`、删除非法的 `.lineHeight()`。修复后门禁：全量 **2306 / 2305 / 0 / 1**，`validate-app` **8/8**，`tsc` **0**。

### 14.3 构建 / 签名 / 安装 / 启动

| 步骤 | 命令 / 产物 | 证据 |
| --- | --- | --- |
| 构建 | `build-harmony.ps1 -Cores 4 -Product default` | `BUILD SUCCESSFUL` |
| 未签 HAP | `entry\build\default\outputs\default\entry-default-unsigned.hap` | **4,134,584 B** |
| 产物验收 | `verify-hap` | `✓ 产物验收通过`（16 项；`main_pages.json` 含 `pages/Handwriting`；`modules.abc` 含 `Handwriting` ×16、`hw-page-` ×1、`PageBook` ×2、`OcrBatch` ×7；OCR 能力命中 3） |
| 签名 | `sign-hap.ps1 -Deliver` | exit 0；`dist-harmony/arkui-schedule-harmony-debug-signed.hap` **4,191,063 B** |
| 安装 | `hdc install -r <signed>` | `install bundle successfully` |
| 启动 | `aa start -a EntryAbility -b com.itwill.schedule` | `start ability successfully` |
| 进程 | `ps -ef \| grep itwill` | `com.itwill.schedule` + `:render` 在运行 |

**签名陷阱（值得记录）**：`signing/pass.txt` 存的是 **v2** 口令，但 v2 的 `.cer`/`.p7b` 缺失，脚本因此回退到 v1 keystore 并报 `11014003 Init keystore failed`；只有显式传入 v1 口令才签名成功（方法记在 `signing/README.md`）。口令值本身不落本文。

**首页截图**：`snapshot_display` 1600×2560，**121,847 B**，本地副本 `.tmp/device-shots/home-1.jpeg`；渲染出 今天 / `2026-11-19 周四` / 今日待办·全部未完成 / 搜索 / 全部·未完成·已完成 / ✨今日汇总 空态 / 新建。

### 14.4 设备验收 `device-accept.mjs --serial 6MFBB25C27205131 --skip-install`

原始结果行（逐字）：

```
PASS  设备连接  6MFBB25C27205131
SKIP  安装  --skip-install
PASS  启动  aa start successfully
PASS  启动无崩溃  hilog 8s 无 fatal
PASS  布局·竖屏单列  「新建」宽 1486px（>60% 屏宽）
PASS  布局·竖屏无右栏  未出现右栏空态
PASS  手写板工具条  「笔迹」+「插入」就位，无拼接标签、无独立颜色/粗细
PASS  工具条两行  row1=6 个（↶, ↷, 手动框, 橡皮, 笔迹, 插入） / row2=1 个（完成）（y 容差 24）
PASS  pen对照组·关闭时手指能画  同一组坐标下手指落笔有证据（draft bytes=1180917）
PASS  pen过滤·开启时手指不画  手指未落笔（未捕获拒绝提示，但无落笔证据）
PASS  插入菜单  含「图片」「表格」（图片 / 表格 / 表格行列）
FAIL  插入页  页数未变成 2/2（当前 2/3）
合计：PASS 10 / FAIL 1 / SKIP 1
[accept] pass=10 fail=1 skip=1 total=12 → exit 1（未覆盖：安装）
```

| 汇总 | PASS | FAIL | SKIP | 合计 |
| --- | --- | --- | --- | --- |
| `device-accept` | **10** | **1** | **1** | 12 |

> **已被 §14.10 修复并复验**：上表唯一 FAIL（`插入页  页数未变成 2/2（当前 2/3）`）与 §14.5 / §14.8 的 FAIL 记录均为首次真机验收的历史原文，如实保留；该缺陷已在 §14.10 修复并复验通过（插入页 **2/2**，PASS 15 / FAIL 0 / SKIP 6）。下方历史 FAIL 文字不再代表当前状态。

### 14.5 未决缺陷（FAIL，未修复）

- **插入页页数错误**：`FAIL  插入页  页数未变成 2/2（当前 2/3）`。这是本次验收**唯一 FAIL**，如实保留为**开放缺陷**，**未修复**、**不标记为 verified-pass**。（**已被 §14.10 修复并复验**；本条仅作历史保留。）
- 下一步：用 `device-accept --keep-going` 复现（避免首错即停），并检查 `pages/Handwriting.ets` 的插入页流程（页数状态与 `2/2` 断言的差额来源）。

### 14.6 点按注入限制与仍不可验的交互

`uitest uiInput click` 在 px 与 vp 两种坐标下均返回 “No Error”，但首页没有变化（两次尝试、截图完全一致）。因此**需要点按注入的交互流程仍未验证**：新建 → editor 日期行 → 月历、设置分组锚点、聊天详情页「在电脑上继续」。本仓库可用的验证路径是 `tools/device-accept.mjs`（layout-dump + 基于文本的点按），不是裸坐标注入。

### 14.7 插件安装与 live 验证阻塞

- `dsh plugin --profile desktop install` → `+ dsh-dots 1.0.0 <- ..\..\..\Desktop\itwillclaude\dsh-sync-suite\packages\dsh-dots`，exit 0；`~/.dsh/profiles/desktop/node_modules/dsh-dots` 已存在。
- 当前 live profile 为 **desktop**（GUI 进程运行 `… dsh C:\Users\GWL\.dsh\profiles\desktop …`）；`dsh-dots` 本就在 `bundles` 与 `dependencies`（`link:…`）中但未解析，故 RPC 缺失。
- **尚未 live**：`POST http://127.0.0.1:14093/dsh-dots/rpc {"action":"getState"}` → **HTTP 405**；bundle 行在 DSH 启动时解析，需**重启 DSH**。标记：`blocked — needs DSH restart; cannot be verified in this session`。

### 14.8 标记翻转（保守）

**已翻转为 VERIFIED（本次有真机证据）**

| 项 | 证据 |
| --- | --- |
| 真实 ArkTS 编译 | §14.2 首个失败修复后 `BUILD SUCCESSFUL` |
| HAP 内容 | §14.3 `✓ 产物验收通过`（16 项） |
| 签名 | §14.3 exit 0，签名 HAP 4,191,063 B |
| 安装 / 启动 | §14.3 `install bundle successfully` / `start ability successfully` |
| 8s 无 fatal | §14.4 `启动无崩溃 hilog 8s 无 fatal` |
| 横/竖屏单列骨架 | §14.4 竖屏单列 + 无右栏（`新建` 1486px） |
| 工具条两行布局 | §14.4 `row1=6 / row2=1`（y 容差 24） |
| pen 对照的手指行为 | §14.4 关闭时手指能画 / 开启时不画（**pen 注入仍不可行**） |
| 插入菜单内容 | §14.4 含「图片」「表格」 |
| 首页渲染 | §14.3 首页截图（今天 / 日期 / 待办 / 汇总 / 新建） |

**STILL UNVERIFIED（本次未翻转）**

| 项 | 原因 |
| --- | --- |
| 新建 → editor 日期行 → 月历 | 需点按注入，见 §14.6 |
| 设置分组锚点 | 需点按注入，见 §14.6 |
| 聊天「在电脑上继续」 | 需点按注入，见 §14.6；`ERR_WS_UPGRADE(-173)` 根因仍未定位（见 §远程控制页未验证） |
| OCR 端到端质量 | 无真机 OCR 质量证据 |
| 与真实第二设备 / PC 的同步 | 未在双端真实仓库上验证 |
| 插件 live 设置页 | `blocked — needs DSH restart`（§14.7） |

**FAIL（保持）**：插入页页数 `2/3`（§14.5）。（**已被 §14.10 修复并复验**；本行仅作历史保留。）

### 14.9 如何复现本次验证

在仓库根 `C:\Users\GWL\Desktop\itwillclaude\dsh-sync-suite` 下依次执行：`powershell -File tools/build-harmony.ps1 -Cores 4 -Product default`（**前提**：npm `@deveco/deveco-cli@1.3.0-stable` 必须已装在硬编码路径 `.tmp\deveco-cli`，否则脚本找不到入口）；`powershell -File tools/sign-hap.ps1 -Deliver`（若报 `11014003`，按 `signing/README.md` 显式传 v1 口令）；`hdc -t 6MFBB25C27205131 install -r dist-harmony\arkui-schedule-harmony-debug-signed.hap`；`hdc -t 6MFBB25C27205131 shell "aa start -a EntryAbility -b com.itwill.schedule"`；最后 `node tools/device-accept.mjs --serial 6MFBB25C27205131 --skip-install`（本次结果 PASS 10 / FAIL 1 / SKIP 1，exit 1；复现该 FAIL 可加 `--keep-going`）。

## 14.10 2026-11-19 晚：插入页 FAIL 已修复并复验

> 本节取代 §14.4 / §14.5 / §14.8 的唯一 FAIL（那几处文字按历史原文保留）。修复模块为 `mod-insert-page-count`，见 `docs/MODULES.md` §1/§2（待提交）。

### 根因

- `RecordEditorView.openWritingBoard()` 没有传 `draftKey`，于是 `Handwriting.resolveDraftKey()` 回退到固定的 `'default'` 键。
- `insertPage()` 会保存草稿：每一次验收失败运行都留下一个 2 页草稿，下一次运行再把它恢复回来——设备 dump 显示进入时 `1/2`、点 `+` 后 `2/3`；设备文件 `drafts/default.json` 为 `pages=3`、正文约 1.18 MB（与 §14.4 的 `draft bytes=1180917` 同量级）。
- 结论：**Harness 期望 `2/2` 是对的，App 是错的**；不是断言写错，也不是坐标注入误差（§14.6 的限制与本次 FAIL 无关）。

### 修复

- 新增 `writingDraftKey()`：已有记录 → `recordId`；新建记录 → `new-<timestamp>`（每个编辑器实例一个），并通过新增的路由参数 `draftKey` 传给手写板，使每次新建记录的草稿互不复用。
- +19 行代码（均在 `components/RecordEditorView.ets`）；回归测试加在 `handwritingToolbar.test.mjs`（+1 例）。

### 复验（verbatim，验收尾部）

```
PASS  插入页  2/2
PASS  完成  返回编辑页且未崩溃
PASS  完成反馈  编辑页显示「手迹 2 页」
...
合计：PASS 15 / FAIL 0 / SKIP 6
[accept] pass=15 fail=0 skip=6 total=21 → exit 3（未覆盖：安装, 正文占位符, 附件 zip 存在, 详情页附件, 下拉刷新, 全部未完成·索引）
```

- 修复后 dump：进入 `1/1`、点 `+` 后 `2/2`（对照修复前的 `1/2` → `2/3`）。
- 构建 / 签名 / 安装 / 启动：`BUILD SUCCESSFUL 4m03s`；签名 exit 0；`install bundle successfully`；`start ability successfully`。
- 门闸（修复后）：全量 **2337 / 2336 / 0 / 1**（`mod-v2-migration` +30、`mod-insert-page-count` +1）；`validate-app` **8/8**；`tsc` **0**；`overlay applied=false`。
- 对照：修复前那次为 PASS 10 / FAIL 1 / SKIP 1（exit 1，见 §14.4）。

### `exit 3` 的含义：仅 SKIP（未覆盖），不是失败

本次 `exit 3` 表示验收中**有 SKIP 项、没有 FAIL 项**（0 fail），绝不能读成失败。6 个 SKIP 及原因（与上方 `[accept]` 行的「未覆盖」清单逐一对应）：

1. **安装**——复验使用 `--skip-install`，安装步骤被显式跳过（装机另以 `install bundle successfully` 单独证明）。
2. **正文占位符**——需点按/文本注入，本机 pen/坐标注入不可行（见 §14.6）。
3. **附件 zip 存在**——附件 zip 需先同步 / 推送才会产生，本次未走该链路。
4. **详情页附件**——详情页标签 / 附件区需点按进入，注入不可行（见 §14.6）。
5. **下拉刷新**——需手势 / 点按注入触发，无法自动化。
6. **全部未完成·索引**——索引日志路径本次未触发、未覆盖。

## 15. 设备验证（2026-11-20，v2-only 之后）

> 本节是一次**只读为主的验收 pass**（feature work 暂停）。构建的是**当前工作树**：含未提交的
> `mod-instance-list` 批（`pages/Instances.ets`、`model/instanceSeed.ts`、`services/instanceStore.ets`、
> 两份 `main_pages.json`、测试与 docs）；**未 stash / revert 任何改动**。
> 设备 `hdc list targets` → `6MFBB25C27205131`（在线）。截图与日志均在 `.tmp/`（gitignore）。
> 原则同 §14：**有证据才翻转，FAIL 保持 FAIL，未验证的继续写 unverified**。

### 15.1 总表

> **mod-drop-v1 订正**：本节的迁移项（#2 未迁移 banner / 写拒绝、#3 应用内迁移、#6 迁移中途打断）保留为**历史设备证据**，但产品语义已被 `mod-drop-v1` **superseded**：横幅、`E_NOT_MIGRATED`、迁移 UI 与三个迁移代码文件已删除，空仓库改为正常起点（空列表 + 首用骨架）。这些历史 PASS / FAIL / BLOCKED 结论**不再代表现行行为**；现行空仓库流程端侧仍 `unverified`。
>
> **mod-home-drop-quick 订正（2026-11-20）**：上表 #2 的「点『保存』后 Toast 同码」以及 §15.3 的输入框 / `quick-record-refused-20261120.jpeg` 都属于已删除的**首页快捷记录行**，被 `mod-home-drop-quick` **superseded**（历史 PASS 原样保留，**不是 FAILED**）。现行首页只有一个「新建日程」完整编辑器入口、首段 tab 为「当日全部日程」；现行行为端侧 `unverified`。

| # | 项 | 结论 | 一行证据 |
| --- | --- | --- | --- |
| 1 | 构建 / 签名 / 安装 / 启动 + 首页 tabs | **PASS** | `BUILD SUCCESSFUL`；签名 HAP 4,997,272 B；`install bundle successfully` / `start ability successfully`；`.tmp/device-shots/home-20261120.jpeg` 见 今日/未完成 + 显示已完成 |
| 2 | 未迁移态 banner + 写拒绝 | **PASS** | dumpLayout 逐字 `错误 · E_NOT_MIGRATED: 时间线尚未初始化，请先迁移旧数据` + banner；点「保存」后 Toast 同码；sandbox 仍只有 `devices/`（零写入） |
| 3 | 真实迁移（v1 → v2） | **FAILED** | `E_IO: 读取迁移输入失败：E_IO: 仅允许读取 v1 数据目录`（plan 与 apply 两次一致）；`timeline/` 未生成 |
| 4 | v2 端到端同步 smoke | **BLOCKED** | 迁移失败 → 无 `timeline/schema.json`；设置页 `还没有配置同步仓库`；设备仓库无 `.git`，无 commit/push 链路 |
| 5 | UI spot checks | **PASS (fixed in mod-uu-hint-device)** —— 历史 FAILED 见 §15.6，修复证据见 §15.6.1 | 历史项：未完成 tab PASS；显示已完成开关 checked=false→true PASS。UU 提示 **PASS (fixed in mod-uu-hint-device)**：dumpLayout 逐字 = `REMOTE_MODE_HINTS.uu`，LAN 对照 = `REMOTE_MODE_HINTS.lan`，切回 UU + 强制重渲染后仍正确；计数行变更仍 **BLOCKED**（本次未覆盖，未渲染） |
| 6 | 迁移中途打断 | **BLOCKED** | 与 #3 同因：apply 在写任何文件前即被 E_IO 拒绝，不存在可打断的部分态 |

### 15.2 #1 构建 / 签名 / 安装 / 启动（PASS）

```
cd apps/arkui-schedule
$env:DEVECO_CLI_STUDIO_PATH='D:\A-DevEco\DevEco Studio'; $env:DEVECO_SDK_HOME='D:\A-DevEco\DevEco Studio\sdk'
powershell -ExecutionPolicy Bypass -File tools\build-harmony.ps1 -Cores 4 -Product default
→ BUILD SUCCESSFUL in 1 s 127 ms；42 tasks in total: 21 executed, 21 up-to-date
→ 产物 …entry-default-unsigned.hap（4,932,956 B）→ ✓ 产物验收通过
→ overlay(finally): applied=false（已断言）
```
本次是**增量构建**（CompileArkTS 为 `UP-TO-DATE`，复用 17:56:08 的 `modules.abc`），已核对工作树确已编入：
HAP 内 `resources/base/profile/main_pages.json` = 9 页（含 `pages/Instances`），`modules.abc` 中
`Instances` ×18；源 `Instances.ets` mtime 17:54:59 < `modules.abc` 17:56:08。

签名首次尝试**失败**（原文）：`powershell : File ... tools\sign-hap.ps1 cannot be loaded. ... is not digitally signed. You cannot run this script on the current system. ... about_Execution_Policies`（命令未带 `-ExecutionPolicy Bypass`）。加 Bypass 后：

```
$env:JAVA_HOME='D:\jdk17\jdk-17'; $env:SIGN_PASS='<REDACTED-V1-KEY-2026-12-06>'
powershell -ExecutionPolicy Bypass -File tools\sign-hap.ps1 -StorePass $env:SIGN_PASS -KeyPass $env:SIGN_PASS -Deliver
→ Sign Hap success! / verify-app success；SIGN_EXIT=0
→ …\apps\arkui-schedule\dist-harmony\arkui-schedule-harmony-debug-signed.hap
  4,997,272 B  SHA256=A748E2BFC542B10FABF5EC0AC939CD0CA7382581D255BB24DE559AC53063E0C5
```
（命令中 `Get-Item` 曾因我写错成仓库根 `dist-harmony\` 而报「找不到路径」，是取证命令的路径笔误，非签名失败。）

```
& $hdc -t 6MFBB25C27205131 install -r …\dist-harmony\arkui-schedule-harmony-debug-signed.hap
→ install bundle successfully.   INSTALL_EXIT=0
& $hdc -t 6MFBB25C27205131 shell "aa start -a EntryAbility -b com.itwill.schedule"
→ start ability successfully.    LAUNCH_EXIT=0
& $hdc shell "ps -ef | grep itwill" → com.itwill.schedule + com.itwill.schedule:render 存活
```
截图：`.tmp/device-shots/home-20261120.jpeg`（2560×1600，149,266 B）—— 横屏双栏，左栏「今日 / 未完成」两个 tab 与「显示已完成」开关清晰可见；右栏 `从左侧选一条日程查看`。

### 15.3 #2 未迁移态（PASS）

```
& $hdc shell "ls -la /data/app/el2/100/base/com.itwill.schedule/haps/entry/files/"
→ attachments-src, drafts, git-repo, sync-baseline.json
& $hdc shell "ls -la …/files/git-repo/" → 仅 devices/
& $hdc shell "ls -la …/files/git-repo/timeline/ 2>&1 || echo NO_TIMELINE"
→ No such file or directory / NO_TIMELINE
```
dumpLayout 逐字证据（`layout-home-20261120.json`）：
`错误 · E_NOT_MIGRATED: 时间线尚未初始化，请先迁移旧数据`；
`检测到旧版数据（devices/），尚未迁移到时间线。旧数据不会被删除。`；
`下一步：先在 PC 端运行 v1→v2 单向迁移，生成 timeline/schema.json 后重开应用（旧数据不会删除）`。

写拒绝（坐标来自 layout dump，非盲点）：
```
uitest uiInput inputText 400 1348 DEVPASS-unmigrated-20261120  → No Error
uitest uiInput click 836 725                                  → No Error（保存）
dumpLayout → Toast: E_NOT_MIGRATED: 时间线尚未初始化，请先迁移旧数据
再 ls git-repo/ → 仍仅 devices/（零写入，无 timeline/、无本地提交）
```
截图：`.tmp/device-shots/quick-record-refused-20261120.jpeg`（Toast + banner + 仍留在输入框的标题）。
补充：本次坐标/文本注入**可用**，推翻 §14.6「点按注入不可用」的旧结论（仅对当前横屏会话成立）。

### 15.4 #3 真实迁移（FAILED，非「无仓库」）

设备**确有** v1 仓库（故不适用「无仓库 BLOCKED」口径）：`devices/phone-a/{schedules(空),attachments,open.jsonl}`，
`attachments/` 含 8 张 png + 2 个 zip；`git-repo/.git` 不存在；`du -sh` = 1.5M。
先备份：`hdc file recv …/git-repo .tmp/device-shots/git-repo-backup-20261120` → 11 files / 1,553,903 B。

点首页「迁移旧数据（先查看计划）」→ 面板与两步确认后的原文均为：

```
E_IO: 读取迁移输入失败：E_IO: 仅允许读取 v1 数据目录
下一步：检查仓库可读性与 devices/ 目录后重试。
```
apply 后面板同位置再显示该 E_IO；`ls git-repo/` 仍只有 `devices/`，**timeline/ 未生成**。
根因定位：`services/importV1Service.ets:192`（及 :473）调用 `importV1Reader.listNames('devices')`，
而 `services/importV1Reader.ets:56` 要求 `relPath.startsWith('devices/')` —— 缺尾斜杠使计划阶段必然抛错，
确认按钮（`Index.ets:683` `confirmMigrationPlan()`）未校验 `plan.refusal`，故 apply 复现同一错误。
旁证（PC 侧工具、仅对备份只读 dry-run）：`node tools/migrate-v1-to-v2.mjs --repo .tmp/device-shots/git-repo-backup-20261120 --dry-run`
→ `plan days=0 records=0 …`，即设备 v1 数据本身也没有日程行；即便修好该路径 bug，也只能生成空 timeline。
截图：`.tmp/device-shots/migration-plan-20261120.jpeg`、`.tmp/device-shots/migration-apply-result-20261120.jpeg`。

### 15.5 #4 v2 端到端同步（BLOCKED）

证据：`timeline/` 不存在（§15.3 `ls`）；设置页 `还没有配置同步仓库` +
`推送不可用：推送前需要先填写并保存仓库地址`（`layout-settings-20261120.json`）；
设备 `git-repo/.git: No such file or directory`。因此无法产生 `[v2] sync <n> days` 提交、
无法观察 `已同步·HH:MM` 三态行、无法验证 commit+push / 重启后保留。**不宣称已验证**。

### 15.6 #5 UI spot checks（部分 PASS / 部分 FAILED）

- **PASS**：`uitest uiInput click 703 474`（未完成）→ 页头由「今天」变「未完成」，开关从今日 tab 消失，
  空态 `没有未完成的日程` 出现。截图 `.tmp/device-shots/pending-tab-20261120.jpeg`。
- **PASS（状态）**：回到「今日」后 `uitest uiInput click 864 589` → layout `Toggle … checked=true`（原 false），
  截图 `.tmp/device-shots/toggle-done-20261120.jpeg` 中开关为蓝色开启态。
- **FAILED（UU 提示）**：设置 → 远程控制 → 访问方式选「网易 UU 远程」后，下拉框确已高亮该项
  （`.tmp/device-shots/remote-mode-after-select-20261120.jpeg`），但下方说明行**仍是 manual 文案**
  `你自己已有一条能访问这台电脑的地址，App 只负责保存与归一。`，**未出现** `网易UU远程` / `端口映射`；
  也没有出现 `平板需与电脑在同一局域网`（该串在源码中本就不存在）。强制父级重渲染（点「高级 ▸」）后仍不变。
  预期来自 `model/remoteAccess.ts:288` / `:332`，`components/settings/RemoteSection.ets:168,350` 未随模式刷新。
  截图 `.tmp/device-shots/settings-scrolled-20261120.jpeg`、`uu-hint-20261120.jpeg`、`uu-hint-rerender-20261120.jpeg`。
- **BLOCKED（计数行）**：开关前后两份 dump（`layout-home-baseline-20261120.json` /
  `layout-toggle-done-20261120.json`）**都没有**任何 `条未完成` 文本节点；当前未迁移/空数据态下计数行不渲染，
  无法验证「计数行变化」。仅能确认开关自身状态改变。

### 15.6.1 #5 UU 提示修复复验（2026-11-20，`mod-uu-hint-device`，PASS）

> 上节 §15.6 的 FAILED 文字**保留为历史证据**，不改写。本节记录修复后的新证据，
> §15.1 表格 item 5 据此翻转为 **PASS (fixed in mod-uu-hint-device)**。

**根因（设备定位）**：

1. `components/settings/RemoteSection.ets` 原有 `Text(this.remoteSpec().description)`，走函数 prop
   `remoteSpec` 的旧状态（设备初始方式 = `manual`），显示 manual 的
   `你自己已有一条能访问这台电脑的地址，App 只负责保存与归一。`，它排在查表提示之前、是选择器下方唯一
   「一句话说明」，视觉上盖过提示表；
2. 第一次只删掉该行后真机仍失败：选中 LAN 后提示仍是 manual 的
   `填完整可访问地址（含协议）…`，说明**第二条根因**是 `this.HintLine(remoteModeHint(this.remoteMode))`
   经全局 `@Builder HintLine(text: string)`（SettingsBits.ets:42）按值传参——ArkUI 不随
   `@Prop remoteMode` 重建那个 Text，节点停在上一次的方式。`else if (remoteUrlError)` 又会在错误态
   把提示整块吞掉。

**修法**：删 `RemoteModeSpec.description` 字段与 6 条字面量（旧串 grep 全仓绝迹）、删描述行；
方式提示改为**内联 `Text(remoteModeHint(this.remoteMode))`**（随 mode 刷新）；红字错误与提示拆成两条独立行。

**构建 / 签名 / 安装 / 启动（两次，第二次为最终产物）**：

```
cd apps/arkui-schedule
$env:DEVECO_CLI_STUDIO_PATH='D:\A-DevEco\DevEco Studio'; $env:DEVECO_SDK_HOME='D:\A-DevEco\DevEco Studio\sdk'
powershell -ExecutionPolicy Bypass -File tools\build-harmony.ps1 -Cores 4 -Product default
→ BUILD SUCCESSFUL in 22 s 148 ms（首次：删描述行）/ in 11 s 357 ms（最终：内联 Text）
→ CompileArkTS 两次均实际执行（非 UP-TO-DATE）；✓ 产物验收通过；overlay(finally) applied=false
$env:JAVA_HOME='D:\jdk17\jdk-17'; $env:SIGN_PASS='<REDACTED-V1-KEY-2026-12-06>'
powershell -ExecutionPolicy Bypass -File tools\sign-hap.ps1 -StorePass $env:SIGN_PASS -KeyPass $env:SIGN_PASS -Deliver
→ Sign Hap success! / verify-app success；最终 HAP 4,798,631 B SHA256=DD327D875B9D8935AA78DAE157F0ECA6E37D2A909D934576006FA67F394911FF
$hdc='D:\A-DevEco\DevEco Studio\sdk\default\openharmony\toolchains\hdc.exe'
& $hdc -t 6MFBB25C27205131 install -r dist-harmony\arkui-schedule-harmony-debug-signed.hap
→ install bundle successfully；& $hdc ... shell "aa start -a EntryAbility -b com.itwill.schedule" → start ability successfully
```

**UI 注入 + 截图 + 布局（全部为实际执行的命令，坐标来自前一次 dumpLayout，非盲点）**：

```
& $hdc shell "uitest uiInput click 2463 180"                       # 首页 → 设置
& $hdc shell "uitest uiInput swipe 1300 1200 1300 500 800"         # 滚到远程控制
& $hdc shell "uitest uiInput swipe 640 1100 640 700 700"
& $hdc shell "uitest uiInput click 640 781"                        # 打开「访问方式」下拉
& $hdc shell "uitest uiInput click 236 740"                        # 选「网易 UU 远程」
& $hdc shell "uitest screenCap -p /data/local/tmp/uu-hint-fixed-uu-20261120.jpeg"
& $hdc shell "uitest dumpLayout -p /data/local/tmp/uu-hint-fixed-uu-20261120.json"
& $hdc file recv /data/local/tmp/uu-hint-fixed-uu-20261120.json .tmp\device-shots\layout-uu-hint-fixed-uu-20261120.json
& $hdc shell "uitest uiInput click 236 170"                        # 改选「局域网直连」做对照
& $hdc shell "uitest screenCap -p /data/local/tmp/uu-hint-fixed-lan-20261120b.png"
& $hdc shell "uitest dumpLayout -p /data/local/tmp/uu-hint-fixed-lan-20261120b.json"
& $hdc shell "uitest uiInput click 236 1468"                       # 再切回 UU
& $hdc shell "uitest uiInput click 1382 777"                       # 「高级 ▸」强制父级重渲染
& $hdc shell "uitest dumpLayout -p /data/local/tmp/n10.json"
node .tmp\layout-nodes.mjs .tmp\device-shots\layout-uu-hint-fixed-uu-20261120.json
```

**dumpLayout 逐字文本节点（UU，最终产物）**：

```
Text click=false checked=false bounds=[57,1132][1222,1179] text=[电脑与平板都安装并登录 网易UU远程；在 UU 客户端里把电脑上的 DSH 端口做「端口映射」，再把 UU 给出的入口地址填到这里；不是同一局域网（也不用在路由器上做端口映射）。]
```

与 `model/remoteAccess.ts` 的 `REMOTE_MODE_HINTS.uu` **逐字节相等**；下拉框节点同份 dump 为
`Select … text=[网易 UU 远程]`。对照（LAN）：
`Text … bounds=[57,1209][1222,1256] text=[平板与电脑在同一 Wi-Fi/局域网，填电脑的局域网 IP:端口。]`
= `REMOTE_MODE_HINTS.lan`。切回 UU 后同节点仍为 UU 文案；点「高级」后 `高级 ▾` 且 UU 文案不变。
**旧 manual 描述串在两份最终 dump 中均不存在**。

**截图**（`uitest screenCap` 实际写 PNG，故同时保留 `.png` 副本）：

- `.tmp/device-shots/uu-hint-fixed-uu-20261120.png`（别名 `.jpeg`，2560×1600，259,223 B）—— UU 选中 + 提示行
- `.tmp/device-shots/uu-hint-fixed-lan-20261120b.png`（2560×1600，232,401 B）—— LAN 对照
- `.tmp/device-shots/uu-hint-fixed-uu-rerender-20261120.png`（2560×1600，295,196 B）—— 强制重渲染后
- 对应 dump：`layout-uu-hint-fixed-uu-20261120.json`、`layout-uu-hint-fixed-lan-20261120b.json`、`layout-uu-hint-fixed-uu-rerender-20261120.json`

**结论：PASS**（item 5 的 UU 提示部分）；计数行变更仍 BLOCKED（空数据态未渲染），不因本修复翻转。

### 15.7 #6 迁移中途打断（BLOCKED）

与 #3 同因：`apply` 在生成/写入 timeline 之前即被 `E_IO: 仅允许读取 v1 数据目录` 拒绝，
没有任何部分态可打断；设备侧无失败注入钩子。状态行、sandbox `ls` 与 #3 相同。

### 15.8 标记翻转（保守）

**新增 VERIFIED（有本次真机证据）**：工作树（含未提交 mod-instance-list）真实编译 / 签名 / 安装 / 启动；
首页两 tab + 显示已完成开关的渲染；横屏坐标 + 文本注入可用；未迁移 banner 与 typed `E_NOT_MIGRATED` Toast
及零写入；未完成 tab 切换与空态；显示已完成开关自身状态切换。

**新增 FAIL（保持）**：应用内 v1→v2 迁移 `E_IO: 仅允许读取 v1 数据目录`（`importV1Service.ets:192` vs
`importV1Reader.ets:56`）；UU 方式说明行不刷新（仍显示 manual 文案）。

> 2026-11-20 订正（`mod-uu-hint-device`）：上面「UU 方式说明行不刷新」这条 FAIL 已由本模块修复并有真机新证据（§15.6.1），§15.1 item 5 已翻转为 PASS；本段历史文字保留留痕，不改写。迁移 `E_IO` 那条不因本模块变化。

**STILL UNVERIFIED（本次未翻转）**：实际 v2 timeline 写入、`[v2] sync <n> days` 提交与 push、
`已同步·HH:MM` 三态行、迁移后重启保留、双设备并发、OCR 端到端、远程 Web 连接、聊天「在电脑上继续」、
第二设备同步、插件 live。§6 / §14.8 / `RUNBOOK.md` §6 的 unverified 列表继续有效，不因设备在线而自动翻转。

### 15.9 收尾状态

- 设备已 `aa force-stop` → `aa start` 重启，`start ability successfully`，进程存活；`.tmp/device-shots/final-home-20261120.jpeg`。
- `node apps/arkui-schedule/tools/overlay.mjs status` → `[overlay] applied=false`。
- `git status --porcelain` 与 pass 开始时**完全一致**：仅既有未提交 mod-instance-list 工作
  （`main_pages.json` ×2、`instances.ts`、`Settings.ets`、`instanceStore.ets`、`instanceModel.test.mjs`、
  `docs/MODULES.md`、`docs/REMOTE-INSTANCES.md`、`docs/ROADMAP.md`；新增 `instanceSeed.ts`、
  `pages/Instances.ets`、`instanceList.test.mjs`）+ 本文件修改；截图与日志在 gitignore 的 `.tmp/`。
- 复现入口：构建/签名/安装/启动命令见 §15.2；dumpLayout 解析辅助 `.tmp/layout-nodes.mjs`（非仓库文件）。

### 15.10 无线复验 pass（2026-11-20 夜，`ui-device-pass-2`，七项全 PASS）

> 本节是**新增**的独立 pass，只追加、不改写 §15.1–§15.9 的历史结论。设备从 USB 改为**无线**
> `hdc tconn 192.168.1.7:33023` → `Target is connected, repeat operation`；`hdc list targets` →
> `192.168.1.7:33023`。所有命令均带 `-t 192.168.1.7:33023`。
> 证据目录：`.tmp/device-shots/ui-batch-20261120/`（`home.png`、`layout-home.json`、`settings.png`、
> `layout-settings.json`、`export-today.png`、`layout-export-today.json`、`sync-sheet2.png`、
> `layout-sync-sheet2.json`、`layout-sync-advanced.json`、`layout-ai-advanced.json`、`enter-result.png`、
> `layout-toast.json`、`layout-after-blur2.json`、`layout-fresh-empty.json`、`fresh-ls.txt`、
> `records.json`、`schema.json`、`layout-fresh-restart.json` 等）。
>
> **安装事实**：`apps/arkui-schedule/dist-harmony/arkui-schedule-harmony-debug-signed.hap`
> 实测 **4,783,525 B / SHA256=7F97647C9E1B2AAED546505470A9F0B971D04D4059A46E639E6069C36AB66A55**
> （与派单里写的 4,783,480 B / `0B2163D5…` 不同：是同一路径、21:40 重新签名的产物；未重建）。
> `install -r` → `install bundle successfully`（EXIT=0）；`aa start -a EntryAbility -b com.itwill.schedule`
> → `start ability successfully`（EXIT=0）；`ps -ef` 见 `com.itwill.schedule` + `:render` 存活。
>
> **过程干扰（已排除）**：设备上的向日葵远控 `com.oray.sunloginclient` 反复弹出「PC 桌面 + 软键盘」
> 浮层抢走点击；本 pass 中 `aa force-stop com.oray.sunloginclient` 后 UI 注入才落到本 App
> （不影响 hdc 链路）。结束后如仍需在平板上看远控，需人工重开向日葵。

> **mod-home-drop-quick 订正（2026-11-20）**：下表 item 1 的 `TextInput hint=[快速记一条：标题，回车保存]`、item 5 的「快捷记录（回车 + 失焦兜底）**PASS**」以及 item 7 的 `Text [今日 1 条（v2 时间线，自动同步）]` 都是 **21:40 那份 HAP 的真实历史设备证据，原样保留**；整条快捷记录行已被 `mod-home-drop-quick` **superseded（不是 FAILED）**。现行首页只有 `新建日程` 全编辑器一个创建入口，首段 tab 为「当日全部日程」、计数前缀同步改名；现行文案与单一入口的端侧表现 `unverified`（本模块不做构建 / 装机）。

| # | 项 | 结论 | 逐字证据 / 证据文件 |
| --- | --- | --- | --- |
| 1 | 启动 / 首页 | **PASS** | `layout-home.json`：`Text [今天]`、`Button [今日]`、`Button [未完成]`；**无 保存 按钮**（唯一主按钮 `Button [新建]`）；`TextInput hint=[快速记一条：标题，回车保存]`。截图 `home.png`（1600×2560） |
| 2 | 设置页文案 | **PASS** | `layout-settings.json` 全文 `v2`=0 / `时间线`=0 / `时间线开关`=0 / `只读`=0；`Text [仓库地址]`、`Text [访问令牌（仅存本机）]` 存在；同步状态行 `Text [还没有配置同步仓库]` + `Text [填好仓库地址和 token 后，这里会显示同步状态]` 存在。截图 `settings.png` |
| 3 | 导出提示 | **PASS** | 点「今天」chip 后 `layout-export-today.json`：`Button [今天/本周/近 7 天]` + `TextInput text=[2026-11-20]` ×2（开始/结束日期）；`填今天` 全文 **0** 处。截图 `export-today.png` |
| 4 | 无手动同步按钮 | **PASS** | 设置页「同步仓库」组头「更多」弹层 `layout-sync-sheet2.json` 仅 `Text [同步（Git）更多操作]`、`查看状态`、`测试连接`、`关闭`；`推送`=0 / `立即同步`=0。展开「同步 高级」`layout-sync-advanced.json`（Git 用户名说明 / 设备标识 / 作者名）同样 0 处。截图 `sync-sheet2.png` |
| 5 | 快捷记录（回车 + 失焦兜底） | **PASS** | 回车：`inputText` + `keyEvent 2054` 后 `layout-toast.json` 同时含 `Text [已记下]`（Toast）、`Text [ENTER-UI-20261120-A]`、输入框已清空。失焦：输入 `BLUR-UI-20261120-B` 后点记录行走 `onBlur`，`layout-after-blur2.json` 中该标题**恰好 1 处**（无重复），输入框已清空。截图 `enter-result.png`、`blur3.png` |
| 6 | 模型手输提示 | **PASS** | 配置模型 `DeepSeek Chat` 时，`layout-ai-advanced.json` 及设置页全文 `模型名`=0 / `手输`=0 / `可手输`=0 / `自定义模型`=0；AI「高级」只剩 `Text [预设源使用内置接口地址；要自定义地址请把「服务」切到「自定义」。]`。实现已无手输字段（`AiSection.ets:12-14, 245-246`），故「清空后出现」不适用。截图 `ai-advanced.png` |
| 7 | 空仓库清单 | **PASS** | ① 备份：`baseline-files.txt` / `baseline-devices-md5.txt`（11 个 devices 文件 md5）；② 只删 `git-repo/timeline`（`rm -rf` 后 `ls git-repo` 仅 `devices/`），relaunch → `layout-fresh-empty.json`：`Text [今天还没有日程]`，无 banner / 无 `E_NOT_MIGRATED`；③ 回车写一条 → `fresh-ls.txt` 见 `timeline/schema.json`(20 B) 与 `timeline/2026-11-20/records.json`(270 B)；`records.json` 首行 = `{`（完整内容见证据文件，含 `FRESH-UI-20261120-D`、`"ts":"2026-11-20T22:19:19+08:00"`）；`devices/**` md5 与备份**逐行相同**；④ `aa force-stop` + `aa start` 后 `layout-fresh-restart.json`：`Text [FRESH-UI-20261120-D]` 仍在、`Text [今日 1 条（v2 时间线，自动同步）]`；同步状态行诚实显示 `Text [失败：未知错误]` + `Text [重试同步]`（无仓库配置，未伪造「已同步」）。截图 `fresh-empty.png`、`fresh-record.png`、`fresh-restart.png` |

**本 pass 无源码改动**：七项均一次通过，未触发「失败即本批修」分支，因此未重跑 `tsc` / 全量 `node --test` / `validate-app`，也未重建、重签、重装；`tsc` / 测试 / validate / overlay 的基线仍是 §15.9 与 `项目理解.md` §3 记录的值（`overlay applied=false`）。**本 pass 自身未改任何源码**，只有本文件 §15.10 的新增与 gitignore 内 `.tmp/` 证据。注意 pass 期间**并行 Executor 仍在改工作树**（结束时 `git status` 相较开始时多出 `QuickRecordBar.ets` 删除、`model/settingsForm.ts`、`services/settingsStore.ts`、`b3Batch.test.mjs`、`exportImportV2.test.mjs`、`homeFilters.test.mjs`、`structureGuards.test.mjs`、`docs/UI-DESIGN.md` 等改动），本 pass 验证的是 **21:40 那份已签 HAP 的行为**，不代表这些后续源码改动已被验证。

**unverified（本次未覆盖）**：软键盘回车在不同输入法 / 横竖屏下的行为差异；失焦在「收键盘」与「点别的控件」两种路径的时序差别（本次用点记录行触发）；同步状态 `失败：未知错误` 的具体底层原因（`重试同步` 未点，避免触发未配置的远端写入）；真实 Git commit/push 链路；双设备并发；OCR / 手写端到端；远程 Web 与云端对话；插件 live。`datacenter` 与 §15.8 的 STILL UNVERIFIED 列表继续有效。

### 15.11 提交前最终对账 pass（2026-11-20 夜，`final-pass`；只追加，不改写 §15.1–§15.10）

> 本 pass 是提交前的一次性对账：四道门闸全绿、只做一次 ArkTS 构建、重装并重验「本批改动过的界面」。
> 证据目录：`.tmp/device-shots/final-pass-20261120/`（gitignore 内）。下表结论均为本 pass 新采，历史结论不动。

**门闸 tail（逐字）**

```
===== GATE 1: tsc =====
GATE1_EXIT=0
...
ℹ tests 2929
ℹ suites 340
ℹ pass 2928
ℹ fail 0
ℹ cancelled 0
ℹ skipped 1
ℹ todo 0
ℹ duration_ms 39610.67
GATE2_EXIT=0
===== GATE 3: validate-app =====
🔍 校验 ArkUI-X 工程：...\apps\arkui-schedule
✅ 全部通过：8/8 条规则（JSON5/JSON 70 个、相对 import 421 条、main 静态 import 539 条、页面 8 个、rawfile/git 2 个文件）
GATE3_EXIT=0
===== GATE 4: overlay status =====
覆盖层：未应用（工作区为「共享源码 + 平台目录」的原始形态）
[overlay] applied=false
GATE4_EXIT=0
```
四门 `EXIT=0`；2928 pass / 0 fail / 1 skipped（该 skipped 与一条被环境代理接管的 fetch 断言均为历史既有，非本批回归）。**本 pass 未 retarget 任何断言**。

**构建 / 签名 / 装机（各一次）**

- `build-harmony.ps1 -Cores 4 -Product default`：`BUILD SUCCESSFUL in 9 s 881 ms`；`✓ 产物验收通过`；覆盖层 `overlay(finally): applied=false（已断言）`；事后 `overlay.mjs status` 仍 `[overlay] applied=false`。
- 未签 HAP `entry-default-unsigned.hap` **4,625,458 B** / SHA256 `254A87B587F81C3006B0A4A7FA33ADE6D770F1ACB1A313B52EA19DDFB840D613`。
- `sign-hap.ps1 -Deliver`：签名工具告警「v2 signing material incomplete … falling back to v1 (LEAKED KEY)」（仍是 v1 调试材料，证书有效期至 2027-11-15；非本 pass 引入，未改签名材料）。`verify-app success`。交付 HAP `dist-harmony/arkui-schedule-harmony-debug-signed.hap` **4,698,734 B** / SHA256 `302F500A3EB89B8059611ED93DBB7668EF6770A088F7D3A8FCFF4CCDE48DC9E2`。
- `hdc -t 192.168.1.7:33023 install -r` → `install bundle successfully`；`aa start -a EntryAbility -b com.itwill.schedule` → `start ability successfully`；`ps -ef` 见 `com.itwill.schedule` 与 `:render` 存活。
- 干扰处置：每次 UI 注入前 `aa force-stop com.oray.sunloginclient`（向日葵远控浮层反复抢占点击与旋转），但守护会重新拉起；本 pass 后段平板进入「皮套模式 + 防误触 + 锁屏」的系统级循环（见下表 b–d），需人工处理硬件/系统设置后才能继续真机注入。

**改动界面的短复核**

| # | 项 | 结论 | 逐字节点 / 证据 |
| --- | --- | --- | --- |
| a | 首页首 tab / 无快捷记录 / 唯一创建入口 | **PASS** | `layout-home.json`：`Button click=true text=[当日全部日程] bounds=[57,427][791,522]`（横屏复核 `bounds=[57,427][475,522]`）、`Button text=[未完成]`；`快速记一条` / `快速记` / `保存` 均 **0 处**；页头日期标题为 `Text [今天]`，`今日` 仅出现在 `Text [✨ 今日汇总]` 中，没有任何 tab 叫 `今日`；唯一主按钮 `Button click=true text=[新建] bounds=[57,2380][1543,2494]`。截图 `home.png`（1600×2560）。**注意**：列表上方仍有一个 `TextInput hint=[搜索标题/正文/作者]`——这是 `mod-home-filters` / `docs/UI-DESIGN.md:405` 明确保留的搜索框，不是被删的快捷记录行；若验收口径是「列表上方不得有任何 TextInput」，需人工澄清。 |
| b | 设置 → 数据：仅一个导入/导出入口 | **FAILED（环境阻断，非 App 回归）** | 未能取到设置页布局：首次点 `⚙ 设置` 被向日葵浮层截走，随后 `Text [检测到设备处于皮套模式，若要退出皮套休眠状态，…]`（`layout-lock.json`）、`Text [请勿遮挡屏幕顶端]` / `Text [防误触模式]` / `Text [在下方滑动两次可强行退出]`（`layout-anti.json`）与 `aa start` 报 `Error Code:10106102 The device screen is locked during the application launch, unlock screen failed. The current mode is developer mode, and the screen cannot be unlocked automatically`。截图 `settings.png`（被远控浮层截走那次）、`lock.png`、`awake.png`、`anti.png`。源码侧同项由门闸 `settingsCopyGuard.test.mjs` C2/C3 覆盖并全绿。 |
| c | 设置 → AI：无「高级」、模型可选 | **FAILED（环境阻断，非 App 回归）** | 同 b 的锁屏 / 防误触循环，模型下拉未渲染，无法取布局或做选择。截图 `pin.png`。源码侧同项由 `modelHintGate` 8/8 + `settingsCopyGuard` C4 + `settingsFormValidation` 覆盖并全绿；模型选择器的真实交互仍 `unverified`。 |
| d | 设置 → 同步：无推送/立即同步，状态诚实 | **FAILED（环境阻断，非 App 回归）** | 同 b/c。`layout-home.json` 上可见的同步状态行仍诚实：`Text [失败：未知错误]` + `Text [重试同步]`（首页也有该行）。源码侧同项由 `syncWiring.test.mjs` 覆盖并全绿；设置页「查看状态 / 测试连接 / 重试」三按钮的端侧呈现 `unverified`。 |

**本 pass 的改动**：未改任何源码/断言；只新增本文 §15.11 与 gitignore 内 `.tmp/device-shots/final-pass-20261120/` 证据（另 `.tmp/fp-scan.mjs` 为一次性解析辅助，非仓库文件）。`git status --porcelain` 相对 pass 开始只多出并行执行者的 `docs/RELEASE-PLAN-APPGALLERY.md`（untracked）——本 pass 未触碰。

**unverified（本 pass 未覆盖）**：b–d 的真机呈现与交互（含模型下拉选择、数据组唯一入口、同步三按钮）；锁屏/皮套模式解除后的全部 UI 注入；签名材料 v1 回退的处置；真实仓库配置下的 Git push/pull；手写/OCR 端到端；横竖屏切换后的设置页布局。§15.8 / §15.10 的 STILL UNVERIFIED 列表继续有效。

### 15.12 设备验证 pass-3（2026-11-21，`device-pass-3`；只追加，不改写 §15.1–§15.11）

> 本 pass 在设备重新启用后跑当前工作树（含未提交的 `mod-home-entries`：首页双格条 + `Chats` 分段）。
> 无线 `hdc tconn 192.168.1.7:33023` 成功，所有命令带 `-t 192.168.1.7:33023`；每次注入前
> `aa force-stop com.oray.sunloginclient`（向日葵浮层抢点击）并 `power-shell wakeup`。本次平板**未**进入
> §15.11 的皮套 / 防误触 / 锁屏循环，设置页三项环境阻断全部取到布局。证据均在
> `.tmp/device-shots/pass-3-*`（gitignore 内）。结论均为本 pass 新采，历史结论不动。

**构建 / 签名 / 装机（各一次）**

- `build-harmony.ps1 -Cores 4 -Product default`：`BUILD SUCCESSFUL in 5 min 7 s 432 ms`，42 tasks =
  23 executed / 19 up-to-date；`CompileArkTS` 实际执行 2 min 36 s 736 ms（非 UP-TO-DATE）；
  `✓ 产物验收通过`；`overlay(finally): applied=false（已断言）`。未签 HAP `entry-default-unsigned.hap`
  **4,648,187 B / SHA256=0B8CFE18D0D84A6B0DEFB1DFB72CF932336E779B01B74BB32EA25AAB060885DF**。
- `sign-hap.ps1 -Deliver`：`Sign Hap success!` / `verify-app success`（仍有「v2 signing material incomplete
  → fallback to v1 (LEAKED KEY)」告警，历史既有，未改签名材料）。交付 HAP
  `dist-harmony/arkui-schedule-harmony-debug-signed.hap` **4,707,129 B /
  SHA256=79AC28C66D6CB8FA5118362525D36D9094574A62435D8A258A2488370C8E3B7A**。
- `hdc -t 192.168.1.7:33023 install -r` → `install bundle successfully`；`aa start -a EntryAbility -b
  com.itwill.schedule` → `start ability successfully`；`ps -ef` 见 `com.itwill.schedule` 存活。
- **`services/instanceGrantStore.ets` 编译结论：SKIPPED（未编入）**。证据：ArkTS 编译缓存
  `entry/build/default/cache/default/default@CompileArkTS/esmodule/debug/filesInfo.txt`（108 行）与
  `modules.cache`（109 行）中只有 `model/instanceSeed.ts`，**没有** `instanceGrantStore.ts` / `instanceGrant.ts`；
  全部 522 个缓存文件与 `.msgpack` 产物对 `instanceGrantStore` / `instanceGrant` 命中 **0**；HAP 内
  `ets/modules.abc` 对该串命中 0。源码中它只被 Node 源码守卫 `tools/test/instanceGrant.test.mjs:562` 以
  `readFileSync` 读取，**没有任何 `.ets` import 它**。因此它仍是 `unverified`，不因本次构建升级为
  compile-verified；待 `mod-dots-readonly` 接线后需重新跑一次构建才能翻转。
- 对照：`mod-home-entries` 已确编入（`modules.abc` 中 `ChatEntries`×2、`filterByKind`×2、
  `纯云端对话`×2、`与 dots 对话`×2、`还没有 dots 对话`×1；编译缓存有 `Index.ets` / `Chats.ets` /
  `chatList.ts` 的 `.msgpack` + `.protoBin`）。

**§15.11 三项环境阻断复验（全部 PASS）**

| # | 项 | 结论 | 逐字布局证据 / 证据文件 |
| --- | --- | --- | --- |
| a | 设置 → 数据：仅一个导入/导出入口 | **PASS** | `pass-3-data-nodes.txt`：`Text [导出]`、`Button [导出完整包]`、`Text [导入]`、`Button [选择文件]`、`Button [确认导入]`、`Button [取消]`；`日程备份`=0 / `备份`=0（三份设置 dump 全文）。截图 `pass-3-data.png` |
| b | 设置 → AI：无「高级」、模型可选 | **PASS** | 唯一的 `高级 ▸`/`高级 ▾` 在左栏同步组（bounds x=57），AI 组（x=1338–2503）无高级控件。点 `模型` 行 → `选择模型` sheet 有 `DeepSeek Chat`（✓）与 `DeepSeek Reasoner`；选后者后 `Text [模型]` 行更新为 `DeepSeek Reasoner`，fallback 行同步变为 `主源：DeepSeek 官方 · deepseek-reasoner`。截图 `pass-3-model-sheet.png`、`pass-3-model-picked.png` |
| c | 设置 → 同步：无推送/立即同步，状态诚实 | **PASS** | 主布局 + `更多` 弹层（`Text [同步（Git）更多操作]` 仅 `查看状态` / `测试连接` / `关闭`）+ 展开 `高级 ▾`（仅 `用户名（HTTPS 认证）`）三处 `推送`=0 / `立即同步`=0。状态行逐字 `Text [还没有配置同步仓库]` + `Text [填好仓库地址和 token 后，这里会显示同步状态]`。截图 `pass-3-sync-more.png`、`pass-3-sync-advanced.png` |

**首页 / 空仓库复验**

| # | 项 | 结论 | 逐字证据 / 证据文件 |
| --- | --- | --- | --- |
| d | 首 tab / 无快捷记录 / 唯一创建入口 | **PASS** | `pass-3-home-layout.json`：`Button text=[当日全部日程]`、`Button [未完成]`；`快速记一条`/`快速记`/`保存` 均为 0；唯一创建主按钮 `Button [新建]`；唯一 TextInput 是明确保留的 `hint=[搜索标题/正文/作者]`。截图 `pass-3-home.png` |
| e1 | 空仓库起点 | **PASS** | 备份 `pass-3-git-repo-backup`（14 files / 1,554,295 B；`pass-3-baseline-devices-md5.txt` 11 条）；只 `rm -rf git-repo/timeline` 后 `ls git-repo` 仅 `devices/`；relaunch → `Text [今天还没有日程]`，无 banner / 无 `E_NOT_MIGRATED`。截图 `pass-3-fresh-empty.png` |
| e2 | 新建 → 落盘 + devices 不变 | **PASS** | `pass-3-fresh-ls.txt`：`timeline/schema.json`（`{"schemaVersion":2}`）+ `timeline/2026-11-21/records.json`；`pass-3-records.json` 首行含 `FRESH-UI-PASS3-20261121`、`"ts":"2026-11-21T08:28:03+08:00"`。恢复后重收 `devices/**` 11 个文件的 MD5 与备份基线**逐行相同**（`DEVICES_UNCHANGED=YES`）。 |
| e3 | 重启保留 + 状态行 | **PASS（保留）** | `aa force-stop` + `aa start` 后页头 `Text [当日全部日程 1 条（v2 时间线，自动同步）]`，`timeline/2026-11-21/records.json` 仍在；切到「未完成」tab 后逐字可见 `Text [FRESH-UI-PASS3-20261121]`。同步状态行诚实：`Text [失败：未知错误]` + `Text [重试同步]`（无仓库配置，未伪造「已同步」）。截图 `pass-3-fresh-restart.png`、`pass3-pending-tab.json` |

**mod-home-entries 真机复验**

| # | 项 | 结论 | 逐字证据 / 证据文件 |
| --- | --- | --- | --- |
| f1 | 两格渲染 + 左格路由 | **PASS** | 首页 `Button [纯云端对话]` bounds=[57,1296][475,1391]、`Button [与 dots 对话]` bounds=[494,1296][912,1391]；点左格 → 页头 `云端对话` / `只读 · 从同步仓库读取`，分段 `纯云端对话` + `dots 对话`，空态 `还没有云端对话` + `本页只读：…插件「云端对话 → 导出全部」…从首页「纯云端对话」…` + 按钮 `下拉刷新试试`。截图 `pass-3-chats-cloud.png` |
| f2 | 右格路由 / 分段切换 / dots 空态 | **PASS** | 首页右格进同页 `dots` 段；在页内点 `dots 对话` 分段后空态逐字切换为 `还没有 dots 对话` + `从首页「与 dots 对话」进入本页；dots 可查看实例并对会话发指令，所有操作需你确认，当前为只读预览` + `下拉刷新试试`。截图 `pass-3-chats-dots-segment.png` |
| f3 | 有会话行时的分段过滤 | **BLOCKED（设备无 chats 数据）** | 设备 `git-repo/chats/` 不存在（`NO_CHATS`），无法造出 `kind` 不同的两行做逐行过滤；仅 f2 的按段空态派发已验证。`normalizeChatKind` / `filterByKind` 的纯函数行为由 `chatList.test.mjs` 覆盖。 |

**FAILED（新发现，本 pass 未修）**

- **横屏「当日全部日程」tab 有记录时列表零高度**（`pages/Index.ets:1823–1834` `WideBody()`）：在
  2560×1600 横屏下，左栏 flex `Column`（含 `SummaryCard()` + `RecordList()`）实测
  `bounds=[57,970][912,1268]`，恰好被 `SummaryCard()`（298 px）占满，`RecordList()` 无节点、无标题；
  页头仍显示 `当日全部日程 1 条`，即**计数与可见行不一致**。切到「未完成」tab（源码
  `Index.ets:1824` 不渲染 SummaryCard）后同一条记录立刻出现：`List [57,970][912,1268]` →
  `ListItem` → `Text [FRESH-UI-PASS3-20261121]`（`pass-3-pending-tab.json`）。
  诱因是 `mod-home-entries` 在左栏新增的 `ChatEntries()`（`Index.ets:1836`，约 111 px）与
  `SidebarAction()` 争用固定高度，flex 子项被压到只剩 SummaryCard 的高度。修法涉及断点布局取舍
  （压缩汇总块 / 让双格条进入滚动区 / 给列表保底高度），超出「小且明显的缺陷」范围，本 pass 不擅自改
  布局，留待 Designer 决策。竖屏（1600×2494）未复现该现象（历史 §15.10 / §15.11 布局均有 Refresh 列表节点）。

**门闸 tail（本 pass 复跑，四门全绿）**

```
GATE1_EXIT=0                       # tsc -p apps/arkui-schedule/tools/tsconfig.json
ℹ tests 2975 / suites 353 / pass 2974 / fail 0 / skipped 1
GATE2_EXIT=0                       # node --test 全量（packages + apps）
✅ 全部通过：8/8 条规则（JSON5/JSON 70 个、相对 import 423 条、main 静态 import 542 条、页面 8 个、rawfile/git 2 个文件）
GATE3_EXIT=0                       # validate-app
[overlay] applied=false            GATE4_EXIT=0
```

**本 pass 的改动**：未改任何源码 / 断言；只有本文 §15.12 的新增与 gitignore 内 `.tmp/device-shots/pass-3-*`
证据（另 `.tmp/build-pass3.log` / `.tmp/sign-pass3.log` / `.tmp/gate*-pass3.log` 为一次性日志）。
`git status --porcelain` 与 pass 开始时完全一致（仍只有未提交的 `mod-home-entries` 工作树：
`chatList.ts`、`Chats.ets`、`Index.ets`、两份 test、`docs/MODULES.md`、`docs/ROADMAP.md` + 新增
`homeEntries.test.mjs`）。未触发「失败即改」分支，门闸为主动复跑而非修后重跑。

**unverified**：`instanceGrantStore`（SKIPPED，见上）；f3 有行时的逐行分段过滤；真实 Git commit/push
与 `已同步·HH:MM` 三态行；双设备并发；OCR / 手写端到端；远程 Web 与 dots 命令链；插件 live；
签名材料 v1 回退的处置。§15.8 / §15.10 的 STILL UNVERIFIED 列表继续有效。

### 15.13 横屏列表零高度修复复验（2026-11-21，`fix-landscape-list`；只追加，不改写 §15.1–§15.12）

**修复（针对 §15.12 的 FAILED）**

- `pages/Index.ets:125` 新增 `SUMMARY_BOX_MAX_HEIGHT=80`（vp）；`SummaryCard()` 根 `Column` 改为 `Scroll` 包裹，
  宽屏（`masterDetail`）下 `.constraintSize({ maxHeight: SUMMARY_BOX_MAX_HEIGHT })`，竖屏不设上限（:1323 / :1458）。
  汇总块从「吃满列表区的竞争者」变为有界固定高度兄弟；五态文案与入口一个没删，块内仍可滚动。
- `CompactBody()`（:1798）与 `WideBody()`（:1848）在原有加权区内各加一层 `Column().layoutWeight(1)`，
  只包 `RecordList()`（紧凑屏仍由 `Refresh` 包裹）；`ChatEntries()` 仍在加权区外作固定兄弟；
  共享 `ListRows()` 的 `List` 保持 `layoutWeight(1)`。列表永远拿到余量，页头计数与可见行一致。
- `tools/test/homeEntries.test.mjs:222–252` 新增 6 条静态断言：两断点各自的 `RecordList` 位于以
  `.layoutWeight(1)` 收尾的加权区；`ChatEntries()` 不在该加权区；共享 `List` 仍带 `layoutWeight(1)`；
  `WideBody` 同时渲染计数文案与列表，且 `if (this.tab === 'today')` 在列表之前闭合（不能一起跳过列表）。

**门闸 tail（修后复跑，四门全绿）**

```
GATE1_EXIT=0                       # tsc -p apps/arkui-schedule/tools/tsconfig.json
ℹ tests 2981 / suites 354 / pass 2980 / fail 0 / skipped 1   (homeEntries 18/18，比 §15.12 多 6 条)
GATE2_EXIT=0                       # node --test 全量（packages + apps）
✅ 全部通过：8/8 条规则（JSON5/JSON 70 个、相对 import 423 条、main 静态 import 542 条、页面 8 个、rawfile/git 2 个文件）
GATE3_EXIT=0                       # validate-app
[overlay] applied=false            # 构建/收尾两次确认
```

**构建 / 签名 / 装机**

- 最终源码（auto_rotation）构建：`BUILD SUCCESSFUL in 9 min 15 s 542 ms`，42 tasks = 23 executed / 19 up-to-date，
  `CompileArkTS` 4 min 46 s 546 ms；`✓ 产物验收通过`；unsigned HAP **4,650,349 B /
  SHA256=20AFA9F6D0EC3EE899FADEBE590D694179B6A455C125CEB527DAAAF83A7B659B**。
- 签名需显式 `-StorePass <REDACTED-V1-KEY-2026-12-06>`（`signing/pass.txt` 是轮换后的 v2 口令，v1 p12 不认；
  首次不传口令失败一次，非源码问题）；`Sign Hap success!` / `verify-app success`（v2 材料不全 → v1 回退告警仍在）。
  交付 HAP `dist-harmony/arkui-schedule-harmony-debug-signed.hap` **4,713,925 B /
  SHA256=CD1945B3864F6607CEA1CF1A138AC17A4778794718B7B845229D47BFAA45CE52**。
- `hdc -t 192.168.1.7:33023 install -r` → `install bundle successfully`；`aa start -a EntryAbility -b
  com.itwill.schedule` → `start ability successfully`；每次注入前 `aa force-stop com.oray.sunloginclient` +
  `power-shell wakeup`。最终设备装的是这份 auto_rotation 交付 HAP。

**横屏验证（2560×1600，1 条记录，今日 tab）**

- 设备物理方向当前为竖屏；`auto_rotation` 应用无法用 `wm` / `settings` / `uitest rotate` 软件置横。
  为取真实横屏证据：临时把 `module.json5` 的 orientation 改为 `landscape` 重建一版**仅用于验证**的 HAP；
  验毕已回退 `auto_rotation`（`git diff -- module.json5` 为空）并重装上面的交付 HAP。
  直接改 ZIP 重压缩 HAP 的版本会黑屏（资源失效），已弃用，不作为证据。
- 修前（§15.12）左栏 flex Column `bounds=[57,970][912,1268]` 被 SummaryCard 占满、无 List 节点；
  修后逐字布局（`fix-landscape-nodes.txt` / `fix-landscape-verified.json`）：
  `Text [当日全部日程 1 条（v2 时间线，自动同步）] bounds=[19,208][2367,255]`、
  `Text [✨ 今日汇总] bounds=[57,970][912,1018]`、
  `Text [FRESH-UI-PASS3-20261121] bounds=[199,1193][788,1250]`（**今日 tab 内可见行，与计数 1 条一致**）、
  `Button [纯云端对话] bounds=[57,1297][475,1392]`、`Button [新建] bounds=[57,1420][627,1534]`（双格条/主操作位置未变）。
- 滚动：`swipe 400,1240→400,1120` 后同一行变为 `bounds=[199,1160][788,1176]`，证明列表区真实滚动；
  再在汇总块内上滑，`生成汇总` 按钮由 1px 裁切变为完整可见（块内滚动，文案未丢）。
  截图 `.tmp/device-shots/fix-landscape-today.png`（首屏）、`fix-landscape-scroll.png`（滚动后）；
  布局 `fix-landscape-verified.json`、`fix-landscape-scroll.json`、`fix-landscape-nodes.txt`。

**竖屏回归（1600×2560，交付 HAP）**

- 根 `bounds=[0,105][1600,2560]`；`Text [当日全部日程 1 条（v2 时间线，自动同步）] bounds=[19,208][1407,255]`、
  `Text [FRESH-UI-PASS3-20261121] bounds=[199,1317][1419,1374]`、`Button [新建] bounds=[57,2380][1543,2494]`；
  未复现零高度。截图 `.tmp/device-shots/fix-landscape-portrait.png`，布局 `fix-landscape-portrait.json`。

**本 pass 的改动**：`pages/Index.ets`、`tools/test/homeEntries.test.mjs`（均属未提交 `mod-home-entries` 工作树）、本文 §15.13，
以及 gitignore 内 `.tmp/device-shots/fix-landscape-*`。`module.json5` 已回退（无 diff）。
`git status --porcelain`：8 项既有 `mod-home-entries` 改动 + 新增 `homeEntries.test.mjs`（untracked），
无本 pass 额外源码文件。

**unverified**：§15.12 f3（有 chats 行时逐行分段过滤）；`instanceGrantStore`（SKIPPED）；
真实 Git push/pull 与「已同步·HH:MM」；双设备并发；OCR / 手写端到端；远程 Web 与 dots 命令链；插件 live；
签名材料 v1 回退处置。横屏截图取自临时 landscape-locked 验证构建（同一份修复源码），非交付 HAP 本身；
交付 HAP 的横屏行为由该验证构建等价推断。

### 15.14 S5 首次 shell 编译与横屏回归复检（2026-11-21，`s5-*`；只追加，不改写 §15.1–§15.13）

**构建（2 次尝试，第 2 次为交付）**

- 尝试 1：`BUILD SUCCESSFUL in 9 min 25 s 21 ms`，但随后 `verify-hap` **6 项失败**——HAP 内 `main_pages.json` 仅 9 页（无 `pages/Handwriting`），`modules.abc` 无 `Handwriting` / `OcrBatch` / `hw-page-` / `PageBook` 符号；产物 4,175,724 B / SHA256=F25A082F2B946721F06FACC12103CCC6C77C1AF68B46724E94716EF3CBFC8C16。覆盖层在编译期不在树上（构建中途被还原），该产物作废、未装机；根因为外部并发还原覆盖层，非源码错误。
- 尝试 2（交付）：`BUILD SUCCESSFUL in 9 min 3 s 971 ms`，42 tasks = 26 executed / 16 up-to-date，`CompileArkTS` **4 min 27 s 651 ms**；`✓ 产物验收通过`（main_pages 含 `pages/Handwriting`；`modules.abc` 含 Handwriting×16 / OcrBatch×7 / `hw-page-`×1 / PageBook×2）。
  - unsigned HAP `entry-default-unsigned.hap` **4,730,023 B / SHA256=F31C4BDB4A77BB7D91E724D548A55BB6F241762E6085AB52B0745419CF29102D**。
  - 签名（`-ExecutionPolicy Bypass`，`$env:JAVA_HOME='D:\jdk17\jdk-17'`，`$env:SIGN_PASS='<REDACTED-V1-KEY-2026-12-06>'`）：`Sign Hap success!` / `verify-app success`（v2 材料不全 → v1 回退告警仍在）；交付 HAP `dist-harmony/arkui-schedule-harmony-debug-signed.hap` **4,789,445 B / SHA256=493364E26AFD645AA46BEA74CEEEFF7D9C1CC71D3363C135802153AC10B8F084**。
  - `overlay(finally): applied=false（已断言）`；`node tools/overlay.mjs status` → `[overlay] applied=false`。
- **ShellRail + Home: compile-verified**。最终 `modules.abc`（2,698,640 B）含 `ShellRail`（偏移 159244）与 `Home`（354401）；编译日志唯一相关告警是 `Home.ets:95 getParams` / `:171 pushUrl` / `:173 showToast` 已废弃，**无 ArkTS 错误，无需修源码**。
- `services/instanceGrantStore.ets`：仍未被任何模块引用，最终 `modules.abc` 中**无** `instanceGrantStore` 符号 → **SKIPPED（未编入产物）**，与预期一致。
- 装机：`hdc -t 192.168.1.7:33023 install -r` → `install bundle successfully`；`aa start` → `start ability successfully`；装后首页仍是 `pages/Index`。

**横屏回归复检（BLOCKED — 任务前提与设备实测不符）**

- 任务称「平板处于横屏」，但实测 `uitest screenCap` 与 `dumpLayout` 根边界均为 **1600×2560（竖屏）**；`module.json5` 为 `auto_rotation`。快捷设置中「旋转锁定」初始为**开启**，本次将其关闭后屏幕仍为 1600×2560（设备物理竖屏）；受限 shell 无 `wm` / `settings` / `screencap`，无软件旋转手段，且未改源码。因此**本次未取得新的 2560×1600 布局**，横屏专属断言仍沿用 §15.13 的 landscape-locked 验证构建证据。
- 在可用朝向下按 `fix-landscape-list` 逐项复检（1 条记录，今日 tab）：
  - `Text [当日全部日程 1 条（v2 时间线，自动同步）] bounds=[19,208][1407,255]`；
  - `Scroll bounds=[57,970][1543,1284]`（SummaryCard 有界兄弟，止于 1284）→ `List bounds=[57,1284][1543,1465]`，`ListItem bounds=[57,1284][1543,1465]`，`Text [FRESH-UI-PASS3-20261121] bounds=[199,1317][1419,1374]`；
  - `Button [纯云端对话] bounds=[57,2257][791,2352]`、`Button [与 dots 对话] bounds=[810,2257][1544,2352]`（ChatEntries 在加权区外）。
  - 计数 1 条 = 可见 1 行，SummaryCard / ChatEntries 均未吃掉列表高度 → **PASS（竖屏等价路径）**。
  - 未完成 tab 对照：`Text [未完成 1 条（v2 时间线，自动同步）] bounds=[19,208][1407,255]`，`List bounds=[57,970][1543,1151]`，同一行可见且 SummaryCard 不渲染。

**Shell smoke（BLOCKED — not the launch page yet）**

- `EntryAbility.onWindowStageCreate` 仍 `loadContent('pages/Index')`；`pages/Home` 只在 `main_pages.json` 注册为第 9 项；应用内无任何 `pages/Home` 入口（grep 仅 Home.ets 自引用）。装机后 `dumpLayout` 仍是 `今天 / 当日全部日程 1 条`，无四节导航轨。
- 故 dots 默认选中 / 点节换 pane / 齿轮进设置 / 禁用输入与 `dots 尚未接线` 文案等交互**未验证**，不可声称 PASS；`modules.abc` 中含 ShellRail/Home 符号只证明编译通过。

**证据**：`.tmp/device-shots/s5-02-today-portrait.png` / `.json`、`.tmp/device-shots/s5-03-undone-portrait.png` / `.json`、`.tmp/device-shots/s5-06-qs2.png`（旋转锁定开启）、`.tmp/device-shots/s5-07-rotation-unlocked.png`（关闭后仍竖屏）、`.tmp/device-shots/s5-09-app-orientation.png` / `.json`（装后首页）。

**本 pass 的改动**：仅本文 §15.14 与 gitignore 内 `.tmp/device-shots/s5-*`（另 `.tmp/s5-walk.mjs` / `.tmp/s5-abc-scan.mjs` / `.tmp/s5-hap-scan.mjs` 为一次性解析辅助脚本，非仓库文件）。**未改任何源码**（无 compile error 需修），未触发「失败即本批修」分支，故未重跑四门；门闸 tail 沿用 §15.13 基线（GATE1/2/3=0、overlay applied=false）。

**unverified**：本次横屏 2560×1600 真机布局（设备物理竖屏）；shell 四节交互（Home 尚未成为入口）；`instanceGrantStore`（SKIPPED）；§15.13 所列其余项。

### 15.15 首次 shell 编译门槛 + 四节真机 smoke（2026-11-21，`shell-smoke`；只追加，不改写 §15.1–§15.14）

**编译门槛结论（三份 `.ets` 首次真实 ArkTS 编译）**

- 尝试 1 **FAILED**：`BUILD FAILED in 2 min 17 s 803 ms`，`COMPILE RESULT:FAIL {ERROR:5 WARN:415}`；4 条独立错误同根因——`Property 'id' in type '<Pane>' is not assignable to the same property in base type 'CustomComponent'. Type 'string' is not assignable to type '(value: string) => CommonAttribute'`，分别位于 `DotsPane.ets:26` / `SchedulePane.ets:154` / `InstancesPane.ets:26` / `CloudChatPane.ets:34`（`@Prop id: string` 与 ArkUI 内建 `CustomComponent.id(value)` 属性方法同名冲突）。覆盖层已还原并断言 `applied=false`；产物作废、未装机。日志 `.build-logs/build-20261121-131811.log`。
- 尝试 2（交付）**SUCCESSFUL**：`BUILD SUCCESSFUL in 10 s`，42 tasks = 23 executed / 19 up-to-date，`CompileArkTS 6 s 968 ms`，`✓ 产物验收通过`；`overlay(finally): applied=false（已断言）`。日志 `.build-logs/build-20261121-132324.log`。
- **显式编译判定**：最终 `modules.abc`（2,785,560 B，compiler `loader_out` 与 HAP 内 `ets/modules.abc` 字节一致）含 `SchedulePane`×7 @348841、`DotsPane`×6 @348783、`InstancesPane`×6 @348903、`CloudChatPane`×6 @348966、`Home`×9 @344265、`ShellRail`×6 @148708、`pages/Home`×5、`deepLinkId`×4。三份门槛文件（`pages/panes/*.ets`、`Home.ets`、`EntryAbility.ets` 的 `loadContent('pages/Home')`）**全部编译通过并进入交付 HAP**；无残留 ArkTS 错误。
- 产物：unsigned HAP **4,846,331 B / SHA256=80BF22122DD90819F6813A64C616AF05FD0FD31701E2AF53F568C91EC6E3C63A**。
- 签名（`-ExecutionPolicy Bypass`，`$env:JAVA_HOME='D:\jdk17\jdk-17'`，`$env:SIGN_PASS='<REDACTED-V1-KEY-2026-12-06>'`）：v2 材料不全 → v1 回退告警仍在；`Sign Hap success!` / `verify-app success`；交付 HAP `dist-harmony/arkui-schedule-harmony-debug-signed.hap` **4,919,606 B / SHA256=3F2923798844F5B00F8ABF203D2D3269CD9A7FB61FB9065712775FCE5E472F87**。
- 装机：`hdc -t 192.168.1.7:33023 install -r` → `install bundle successfully`；每次注入前 `aa force-stop com.oray.sunloginclient` + `power-shell wakeup` + 解锁上滑；`aa start -a EntryAbility -b com.itwill.schedule` → `start ability successfully`。启动页确为 `pages/Home`（见 2a）。

**shell smoke（`uitest dumpLayout` + `screenCap`，证据均在 `.tmp/device-shots/smoke-*`）**

| 项 | 判定 | 逐字证据 / 截图 |
| --- | --- | --- |
| 2a rail 顺序 + 默认节 | **PASS** | `Text [dots]` / `[日程]` / `[远程 DSH]` / `[云端对话]`（bounds 依次 `[0,105][570,218]`、`[0,218][570,332]`、`[0,332][570,446]`、`[0,446][570,560]`）+ 页脚 `⚙ 设置`；启动即 dots 面板（`dots` / `新建对话（dots 尚未接线）`）。`smoke-01-rail-launch.png/.json` |
| 2b 日程列表 | **PASS** | `Text [当日全部日程 1 条（v2 时间线，自动同步）]` + `Text [FRESH-UI-PASS3-20261121]`。记录已存在，未新建。`smoke-02-schedule` |
| 2b 切 tab 保状态 | **PASS** | 点「未完成」→ `未完成 1 条（v2 时间线，自动同步）` + 同一行；点回「当日全部日程」→ 计数与 `FRESH-UI-PASS3-20261121` 仍在，无空白/重置。`smoke-03-undone` / `smoke-04-schedule-return` |
| 2b 云端对话说明 | **PASS** | `会话保存在同步仓库的 chats/ 目录，通过 Git 在多端同步；本页只读，对话续接请在电脑上继续。` `smoke-05-cloud-chat` |
| 2b 远程 DSH 实例列表 | **FAILED** | 面板仍为占位：`添加实例（远程面板即将迁入）`、`实例列表与连接操作即将迁入，本页暂不展示任何记录。`、`远程面板即将迁入`；**无 `本机` 行、无任何实例行**。`smoke-06-remote-dsh.png/.json` |
| 2c 齿轮 → 设置 | **PASS** | 齿轮行打开 `设置`（副标题 `同步 / AI / 远程 / 数据 / 关于`）；同步组 `同步仓库` 只有 `仓库地址` + `访问令牌（仅存本机）`，全 dump 无 `高级`；远程组恰好一行 `远程实例与云端对话 ›`（Row id=505），点开为 `远程实例与云端对话` 页；无云端地址/令牌配置行。`smoke-07-settings` / `smoke-08-instances` |
| 2d dots 面板 | **PASS** | `TextInput click=false hint=[输入给 dots 的指令…]`（禁用输入）+ 逐字 `dots 尚未接线` + `新建对话（dots 尚未接线）`；无假行。`smoke-12-dots.png/.json` |
| 2e 远程迁移 | **PASS** | `共 2 个实例`；远程行逐字 `远程实例` / `手动填地址` / `未知 · 暂无记录` / `http://192.168.1.6:3080/` —— URL **不含 token**；设置唯一入口行确实打开该列表。`smoke-08-instances.png/.json` |
| 2f 横竖屏 | **BLOCKED（设备物理竖屏）** | `dumpLayout` 根边界始终 `[0,0][1600,2560]`；受限 shell `wm` / `settings` 均 `inaccessible or not found`；控制中心 `旋转锁定` 磁贴点击切换后仍 `[0,0][1600,2560]`，无软件旋转手段，未改源码。`smoke-14-control-center` / `smoke-15-rotation-toggled` |

**本次改动（ArkTS 严格修复，未提交，作为后续模块交 Lead）**

- `pages/panes/DotsPane.ets:26`、`pages/panes/SchedulePane.ets:154`、`pages/panes/InstancesPane.ets:26`、`pages/panes/CloudChatPane.ets:34`：`@Prop id: string` → `@Prop deepLinkId: string`（避开 `CustomComponent.id()` 内建属性方法）。
- `pages/Home.ets:191/195/199/203`：四处装配 `id: this.deepLinkId` → `deepLinkId: this.deepLinkId`。
- `tools/test/structureGuards.test.mjs:307/313`：SG-S4 守卫同步为 `@Prop deepLinkId: string` / `['active','deepLinkId']`。
- 纯机械改名，无行为/深链语义变化；五处源码 + 一处守卫之外未动任何文件。

**门闸 tail（修后复跑，四门全绿）**

```
GATE_TSC_EXIT=0                      # 无输出（tsc 只覆盖 tools/tsconfig.json 的纯 TS）
GATE_TESTS_EXIT=0                    # ℹ tests 3015 / suites 359 / pass 3014 / fail 0 / skipped 1
GATE_VALIDATE_EXIT=0                 # ✅ 全部通过：8/8（relative 459 / main 静态 585 / 页面 9 / rawfile-git 2）
[overlay] applied=false              # 构建前/后两次确认
```

**git status --porcelain**：仅上述 6 个源码/守卫文件为 ` M`（ArkTS 修复，待 Lead 以新模块提交）；`.tmp/` 被 gitignore；本小节写入 `docs/VERIFICATION.md`。未触发「失败即本批修」的其它分支——2b 远程 DSH 面板缺失是占位设计（UI-DESIGN §12 / REVIEW-shell-schedule-pane §5），非小缺陷，建议后续模块 `mod-shell-instances-pane` 把真实实例列表迁入 `InstancesPane`。

**unverified**：横屏 2560×1600 真机布局（设备物理竖屏、无旋转命令）；远程 DSH 面板内实例列表（FAILED，待后续模块）；真实 Git push/pull 与「已同步·HH:MM」；chat takeover；OCR/手写端到端；插件 live；签名材料 v1 回退（泄漏密钥）处置；§15.13/§15.14 其余项。

### 15.16a 远程 DSH 面板落真：构建 / 签名 / 装机 / re-smoke（2026-11-21，`instances-device` 独立复验；追加于 §15.16 之后，不改写 §15.1–§15.16）

> 本节由 `instances-device` 在并行 lane 已写入 §15.16（提交 `b7b875c`）后追加，作为独立的第二遍构建/签名/装机/面板复验；两节签名 HAP 的 SHA256 不同系每次离线签名的时戳差异，装机链路与面板结论一致。为避免小节号重复，编号写作 15.16a。

**交付树与构建判定**：`git rev-parse HEAD` = `fc6dfd77cf6771f7b1f4d222c0777084a444021a`，改动前 `git status --porcelain` 干净。unsigned HAP `apps/arkui-schedule/entry/build/default/outputs/default/entry-default-unsigned.hap` mtime `2026-11-21T14:00:47+08:00`，新于 tracked 源码最新 mtime `2026-11-21T13:45:43+08:00`（`tools/test/paneLayout.test.mjs`）→ **跳过重建**；沿用 `.build-logs/build-20261121-134723.log`（逐字 `BUILD SUCCESSFUL in 12 min 15 s 54 ms`），未出现 `overlay.mjs status applied=true` 的 stall，故未执行 restore。

**签名链（显式声明）**：同一次构建日志逐字打印 `hvigor WARN: No signingConfig found for product default` —— hvigor 的 `default` product **没有签名配置**，`entry-default-unsigned.hap` 未签名、不能装机。真机装的**不是**这份 unsigned 构建产物，而是 `sign-hap.ps1` 对它离线签名、`-Deliver` 到 `apps/arkui-schedule/dist-harmony/arkui-schedule-harmony-debug-signed.hap` 的那份。链路 = 构建产物 unsigned HAP → `hap-sign-tool.jar sign-app` → 交付 HAP → `hdc install -r`。签名用 `-ExecutionPolicy Bypass` + `$env:JAVA_HOME='D:\jdk17\jdk-17'` + `$env:SIGN_PASS='<REDACTED-V1-KEY-2026-12-06>'`；v2 材料缺 `.cer`/`.p7b`，脚本告警 `falling back to v1 (LEAKED KEY)`，证书链 Huawei CBG Root CA G2 → Huawei CBG Developer Relations CA G2 → 调试叶证书（有效期至 2027-11-15）。工具输出逐字 `Sign Hap success!` / `sign-app success` / `verify-app success` / `verify: Verify success`。交付 HAP **4,900,124 B，SHA256=318FDDA591F3E1C94E9AE5D2EEE5EFC63B65BF1A13135AA8A2AFB1A0FD81616F**。

**装机 / 启动**：`hdc tconn 192.168.1.7:33023`（全程 `-t 192.168.1.7:33023`），每次注入前 `aa force-stop com.oray.sunloginclient` + `power-shell wakeup` + 解锁上滑；`install -r` → `install bundle successfully`；`aa start -a EntryAbility -b com.itwill.schedule` → `start ability successfully`。启动仍是 `pages/Home` 外壳 dots 节（`dots` / `新建对话（dots 尚未接线）` / `dots 尚未接线`）。

**远程 DSH 面板 re-smoke**（`uitest dumpLayout -p` + `uitest screenCap -p`，证据 `.tmp/device-shots/instances-pane-*`）：

| 项 | 判定 | 逐字证据 / 截图 |
| --- | --- | --- |
| 外壳进入远程 DSH | **PASS** | 页脚轨道 `Text [远程 DSH]`（选中，bounds `[166,361][542,418]`）；面板页头 `Text [远程 DSH]` `[608,878][1218,944]` + `Text [添加实例]` `[1218,863][1390,958]` + `Text [云端对话]` `[1390,863][1562,958]`。`instances-pane-01-launch.png/.json`、`instances-pane-02-remote-pane.png/.json` |
| 本机首行 + 字段 | **PASS** | `Text [共 2 个实例]`；`Text [本机（默认）]` `[608,1092][1290,1149]` 先于 `Text [远程实例]` `[608,1404][1290,1461]`；本机附 `局域网直连` / `未知` / `未知 · 暂无记录`。`instances-pane-02-remote-pane.png/.json` |
| 远程行 name/mode/reachability/打码 URL | **PASS** | `Text [远程实例]` / `Text [手动填地址]` / `Text [未知]` / `Text [未知 · 暂无记录]` / `Text [http://192.168.1.6:3080/]`；全部 dump grep `token=[A-Za-z0-9_-]{4,}` 无命中，URL **无 token**。`instances-pane-02-remote-pane.png/.json` |
| 打开/编辑/删除三动作，本机无删除 | **PASS** | 本机行只有 `Button [打开]` `[608,1225][761,1320]` + `Button [编辑]` `[780,1225][933,1320]`；远程行另有 `Button [删除]` `[952,1584][1105,1679]`。`instances-pane-02-remote-pane.png/.json` |
| 本机编辑无 URL 框 / 远程编辑有 | **PASS** | 本机点「编辑」得 `Text [编辑实例]` + `TextInput [本机（默认）] hint=[实例名称]` + `保存`/`取消`，**无** URL 输入框与 Select；远程点「编辑」得 `TextInput [远程实例]` + `TextInput [http://192.168.1.6:3080/] hint=[http://192.168.1.6:3080/?token=…]`。`instances-pane-03-local-edit.png/.json`、`instances-pane-04-remote-edit.png/.json`；已点「取消」还原，`instances-pane-05-final.png/.json` 恢复两行 |
| 空态（无远程时） | **PASS（静态守卫；真机未触发）** | `InstancesPane.ets:606` 仅 `this.views.length === 0` 走 `EmptyView()`；文案为 `还没有可管理的 DSH 实例` + 电脑 DSH 显示二维码与链接的指引 + `添加实例` + `用浏览器打开`，无占位口吻。当前播种了 1 条远程，删除会丢原行令牌，故未为看空态而破坏设备状态 |
| typed `lastProblem()` 行 | **PASS** | `InstancesPane.ets:384` 仅 `this.problem !== 'ok'` 渲染 `ProblemRow()`；当前 `lastProblem()='ok'`，dump 中无 typed 原因文案、无 `重新添加` 动作，grep `重新添加` 无命中。`instances-pane-02-remote-pane.png/.json`、`instances-pane-05-final.png/.json` |
| 占位文案绝迹 | **PASS** | 全部 5 份 dump grep `即将迁入` / `远程面板即将迁入` 均无命中；页头是真实 `添加实例` / `云端对话` 动作，不是 disabled 的「添加实例（远程面板即将迁入）」。§15.15 的 2b **FAILED** 已翻转为本项 **PASS** |

**git status --porcelain**：任务开始时在 `fc6dfd7` 干净；执行期间并行 lane 提交 `b7b875c`（其内容即上方 §15.16），并留下 `apps/arkui-schedule/tools/build-harmony.ps1`（M）及 `SettingsHost.ets` / `settingsMenu.ts` / `overlay-restore-status.mjs` / `overlay-restore.ps1` / `overlayRestoreTimeout.test.mjs` / `settingsMenu.test.mjs`（??）等**非本模块**改动。本 lane 未改源码、未提交，工作区差异中属于本 lane 的只有 `docs/VERIFICATION.md`（`.tmp/` 被 gitignore，证据脚本与截图不入仓）。

**unverified**：横屏 2560×1600 真机布局（设备物理竖屏、无软件旋转手段，landscape 保持未验证）；空态与 typed 问题行的真机触发（需破坏性改设备数据，改以源码条件守卫 + 当前无问题行的 dump 佐证）。

### 15.16 远程 DSH 面板落真：构建 / 签名 / 装机 / 面板 re-smoke（2026-11-21，`mod-shell-instances-pane`；只追加，不改写 §15.1–§15.15）

**结论**：§15.15 唯一 FAILED 项「2b 远程 DSH 实例列表」**翻转为 PASS**。真实正文已迁入 `pages/panes/InstancesPane.ets`（609 行），`pages/Instances.ets`（20 行）只装配同一面板作 `@Entry` 路由壳（单一事实来源）；两个入口（外壳轨 / 设置页）都显示同一份列表。占位串 `远程面板即将迁入` 已从源码与真机 dump 中绝迹。

**门闸 tail（最终复跑；期间 `mod-settings-entry-dedupe` 并行改了日程页头，其 6 条守卫由该 lane 自行 retarget，本模块未改那些断言）**
```
[overlay] applied=false                      # 构建前 / 构建后两次确认
GATE_TSC_EXIT=0                              # 无输出（tsc 只覆盖 tools/tsconfig.json 的纯 TS）
GATE_TESTS_EXIT=0                            # ℹ tests 3025 / suites 359 / pass 3024 / fail 0 / skipped 1
GATE_VALIDATE_EXIT=0                         # ✅ 全部通过：8/8（JSON5/JSON 70、相对 import 458、main 静态 import 584、页面 9、rawfile/git 2）
```
- 自有守卫：`shellLayout` 18→21 例（L-01..L-19）、`paneLayout` 18→20 例（P-01..P-20）、`instanceList` 25→33 例（U-01..U-16）；三份定向 72/72。新增断言覆盖：面板含本机首行与三动作、自带 `Scroll` + 页头 + `active→Visibility.Hidden`、路由壳不复制正文、四个 app 源码目录扫描确认占位串绝迹。
- 九份守卫锚点 old→new（Lead 授权）：`b3Batch:309/316`、`bBatch:140`、`remoteSettings:34`、`remoteHints:144` 的 `pages/Instances.ets` → `pages/panes/InstancesPane.ets`（断言逐字不变）；`indexHeader` / `uiTokens` 的 3 占位→2 占位并给远程补真 body 正向断言、禁用计数 4→3；`shellLayout` / `paneLayout` 同口径。`structureGuards` SG-S4 的 `deepLinkId`/`active` 双向断言**未改、仍全绿**。

**构建事实**：`hdc tconn 192.168.1.7:33023` → `Target is connected`；`build-harmony.ps1 -Cores 4 -Product default`。日志 `apps/arkui-schedule/.build-logs/build-20261121-134723.log`：`Finished :entry:default@CompileArkTS... after 5 min 54 s 463 ms`、`BUILD SUCCESSFUL in 12 min 15 s 54 ms`、`42 tasks in total: 23 executed, 19 up-to-date`。日志两处 `WARN: No signingConfig found for product default`（`SignHap` / `SignApp` 各一次）——见下方 signing chain 声明。产物 `entry-default-unsigned.hap` **4,839,569 B / SHA256=5C629F2E694040D635AEEBCB283611629B4B41E0FC2677D97C6B789743070296**；其内 `ets/modules.abc` **2,780,464 B / SHA256=35F42370253D7FC5BA4FB7E5361279B2CD48F63DE93AEB51EDBFEA1DD66A3117**，与磁盘 `loader_out/default/ets/modules.abc` **逐字节一致**；ABC 内命中 `远程 DSH` @152605、`添加实例` @578698、`还没有可管理的 DSH 实例` @578857，`远程面板即将迁入` **未命中**（`InstancesPane` @348787）。
- 构建 wrapper 在 HAP 产出后未自行退出（所有 deveco/hvigor 进程 CPU 增量 0、覆盖层已自动恢复 `applied=false`），经核对 HAP 与 ABC 完整后 kill wrapper；未影响产物与工作区。

**签名事实（signing chain，明确声明）**：`No signingConfig found for product default` 意味着 hvigor 的 `SignHap` / `SignApp` **没有给 HAP 签名**；本轮**装机用的 HAP 不是构建产物 `entry-default-unsigned.hap`，也不是 hvigor 签名产物**，而是单独走 `sign-hap.ps1` 的交付文件：
```
powershell -ExecutionPolicy Bypass -File apps/arkui-schedule/tools/sign-hap.ps1 `
  -Hap entry/build/default/outputs/default/entry-default-unsigned.hap `
  -StorePass $env:SIGN_PASS -Deliver      # JAVA_HOME=D:\jdk17\jdk-17, SIGN_PASS=<REDACTED-V1-KEY-2026-12-06>
```
- 第 1 次尝试未传 `-StorePass`、脚本回退读 `signing/pass.txt` → `11014003 Init keystore failed / keystore password was incorrect`，未产出文件；第 2 次显式用 `SIGN_PASS` 成功。
- `v2 signing material incomplete ... falling back to v1 (LEAKED KEY)` 告警仍在（密钥治理未决）；`Sign Hap success!` / `verify codesign success` / `verify-app success`。
- 交付并装机：`apps/arkui-schedule/dist-harmony/arkui-schedule-harmony-debug-signed.hap` **4,900,124 B / SHA256=8E9B91BBE5F104507B6A8240526A5AADC7AAF0D2BFC41C78E28FF6DCEB862DFC**（签名日志 `.tmp/sign-instances-pane.log`）。
- 链路：**源码 → hvigor unsigned HAP（未签名）→ sign-hap.ps1 离线签名 → dist-harmony 交付 HAP → hdc install -r → 设备**。

**装机 / 启动**：`aa force-stop com.oray.sunloginclient` → `force stop process successfully`；`power-shell wakeup` + 上滑解锁；`hdc -t 192.168.1.7:33023 install -r <交付 HAP>` → `install bundle successfully`；`aa start -a EntryAbility -b com.itwill.schedule` → `start ability successfully`。启动页确为 `pages/Home`（见下 1）。

**面板 re-smoke（`uitest dumpLayout` + `screenCap`，证据 `.tmp/device-shots/smoke-instances-*`）**

| 项 | 判定 | 逐字证据 / 截图 |
| --- | --- | --- |
| 1 启动默认节 | **PASS** | rail `Text [dots]` / `[日程]` / `[远程 DSH]` / `[云端对话]` + `⚙ 设置`；内容区 `Text [dots]` + `新建对话（dots 尚未接线）`。`smoke-instances-01-launch.png/.json` |
| 2 点轨「远程 DSH」→ 面板 | **PASS** | `Text [远程 DSH]` bounds `[608,878][1218,944]`；`Text [添加实例]` `[1218,863][1390,958]`；`Text [云端对话]` `[1390,863][1562,958]`；`Text [共 2 个实例]` `[608,989][1562,1036]`。主操作可点，无禁用 `（原因）`。`smoke-instances-02-pane.png/.json` |
| 3 本机首行 + 三动作纪律 | **PASS** | `Text [本机（默认）]` `[608,1092][1290,1149]` + `Text [局域网直连]` + `Text [未知]`；`Text [未知 · 暂无记录]`；按钮 `Button [打开]` `[608,1225][761,1320]`、`Button [编辑]` `[780,1225][933,1320]`，**无删除按钮**。`smoke-instances-02-pane` |
| 4 远程行 + 打码 URL + 三动作 | **PASS** | `Text [远程实例]` / `[手动填地址]` / `[未知]` / `[未知 · 暂无记录]` / `Text [http://192.168.1.6:3080/]`（**无 token**）；`Button [打开]` `[608,1584][761,1679]`、`Button [编辑]` `[780,1584][933,1679]`、`Button [删除]` `[952,1584][1105,1679]`。`smoke-instances-02-pane` |
| 5 占位串绝迹 | **PASS** | dump 全文不含 `远程面板即将迁入` / `即将迁入` / `添加实例（` / `本页暂不展示任何记录。` / `token=`；ABC 内 `远程面板即将迁入` 未命中。 |
| 6 空态真实性 | **PASS（当前不适用）** | 设备实例表已有 2 行，故显示真列表而非空态；空态四段文案仍由 `instanceList` U-02 / U-16 静态钉住，未在本次装机上触发（无实例设备 `unverified`）。 |
| 7 顶层页 route 单一事实来源 | **PASS** | 设置齿轮 → `Text [远程实例与云端对话]`（`smoke-instances-03-settings.png/.json`）→ 点击进入 `pages/Instances`，显示同样的 `Text [远程 DSH]` / `[添加实例]` / `[云端对话]` / `[共 2 个实例]` / `[本机（默认）]` / `[远程实例]` 与同样的 5 个按钮（本机 2 / 远程 3），只是内容区从 x=608 变为 x=38（无 rail），证明同一 InstancesPane 被复用而非第二份正文。`smoke-instances-04-route.png/.json` |
| 8 横屏 | **BLOCKED（设备物理竖屏）** | 沿用 §15.15 2f：无软件旋转手段，仍 `[0,0][1600,2560]`；未改源码。 |

**本次改动 / 提交状态**：本模块源码、九份守卫与 `MODULES` / `ROADMAP` / `UI-DESIGN` 登记已由 Lead 提交为 `d9c015c` + `fc6dfd7`；本节为最后追加（未提交）。写入时 `git status --porcelain` 仅剩另一 lane 的 `apps/arkui-schedule/tools/build-harmony.ps1`（M）与 `apps/arkui-schedule/tools/overlay-restore-status.mjs` / `overlay-restore.ps1`（??），**均非本模块文件**；本模块未改 `.git`、未提交。

**unverified**：横屏 2560×1600 布局（设备物理竖屏）；「打开」跳转内嵌 Web 后的可达回写与错误卡（本次只验动作渲染，未点开）；添加 / 编辑 / 删除表单的真机交互（静态守卫 + 编译证据在，未逐个点）；空态在无实例设备的真机呈现；v1 签名密钥泄漏处置；`remember`/chat takeover、Git push/pull 与 OCR/手写端到端（沿用 §15.15）。

### 15.17 Settings root device check — BLOCKED at build on committed tree `c20cc42` (2026-11-21, `settings-root-device`; append-only)

> Scope: device + docs only, committed tree `c20cc42` (`git rev-parse --short HEAD`, commit `2026-11-21T14:43:41+08:00`). No source edits by this lane. Per-item judgments below are **FAILED (blocked)** because the committed tree does not compile and therefore no `c20cc42` HAP could be signed or installed. No device layout dump or screenshot was captured, so no device layout nodes are quoted — source lines are quoted only where explicitly labelled `STATIC SOURCE`, never as device evidence.

**Pre-build facts**: `git status --porcelain` clean at start; `node tools/overlay.mjs status` → `[overlay] applied=false`. Newest HAP on disk: `apps/arkui-schedule/entry/build/default/outputs/default/entry-default-unsigned-signed.hap` and `apps/arkui-schedule/dist-harmony/arkui-schedule-harmony-debug-signed.hap`, both mtime `2026-11-21T14:16:04+08:00`, 4,900,124 B — **older** than the newest tracked source mtime `2026-11-21T14:34:08+08:00` (`entry/src/main/ets/components/settings/SettingsHost.ets`) and older than the settings-root commit `c06fa78` (14:43:40), whose file list includes `SettingsHost.ets` (2418 lines), `model/settingsMenu.ts`, `pages/Settings.ets`, `pages/SettingsSync.ets`, `pages/SettingsApi.ets`, `pages/SettingsExportImport.ets`. → **rebuild required**; reusing the 14:16 HAP would not contain the four-row Settings root.

**Build attempt (single, as instructed)**: `build-harmony.ps1 -Cores 4 -Product default` with `DEVECO_CLI_STUDIO_PATH=D:\A-DevEco\DevEco Studio`, `DEVECO_SDK_HOME=<studio>\sdk`. Log `apps/arkui-schedule/.build-logs/build-20261121-144508.log`. Result **BUILD FAILED in 1 min 56 s 939 ms**, `COMPILE RESULT:FAIL {ERROR:2 WARN:415}`, `27 tasks in total: 14 executed, 13 up-to-date`, no HAP produced:
```
1 ERROR: 10505001 ArkTS Compiler Error
Error Message: Property 'minHeight' does not exist on type 'RowAttribute'.
Did you mean 'height'? At File: .../entry/src/main/ets/pages/Settings.ets:142:6
```
`STATIC SOURCE` `pages/Settings.ets:141-147` confirms `.minHeight(TOUCH_MIN + SPACING.md)` is applied to a `Row` in the four-row menu builder — a deterministic compile error present in `c20cc42` (file unmodified by this lane and unmodified by concurrent lanes). Overlay was restored by the wrapper's finalizer: `[overlay-restore] OK` / `[overlay] applied=false（已断言）` — no dirty-overlay install. No `overlay.mjs status applied=true` stall occurred and no manual restore was needed. The lingering hvigor wrapper was cancelled via `job_kill`.

**Signing chain (explicit statement)**: the normal chain is **source → hvigor unsigned HAP → `sign-hap.ps1` offline sign → `dist-harmony/arkui-schedule-harmony-debug-signed.hap` → `hdc -t 192.168.1.7:33023 install -r`**. In this round hvigor never reached `SignHap` (compile failed), so there is **no `c20cc42` unsigned HAP, no `c20cc42` signed/delivered HAP, and no `c20cc42` signing timestamp — nothing was installed**. The build log therefore has no `No signingConfig found for product default` line this time; prior successful build logs (§15.16/§15.16a) carry that line, which is why the sign script is required at all. No HAP path/size/SHA256/timestamp can be reported for `c20cc42`.

**Sign tool behaviour (checked independently, not a device install)**: `sign-hap.ps1 -StorePass $env:SIGN_PASS -Deliver` (`JAVA_HOME=D:\jdk17\jdk-17`, `SIGN_PASS=<REDACTED-V1-KEY-2026-12-06>`, `-ExecutionPolicy Bypass`) now **refuses** before producing any file. Exact refusal (`.tmp/settings-root-sign-refusal.log`):
```
[sign-hap] REFUSING LEAKED V1 KEY: v2 signing material incomplete
(need itwill-debug-v2.p12 / .cer / .p7b). Pass -AllowLegacyV1Key to deliberately use the LEAKED v1 key.
```
Cause: `signing/` has `itwill-debug-v2.p12` + `.csr` but no `itwill-debug-v2.cer` / `.p7b` (v2 incomplete; behaviour introduced by `cad5e02`). Reproduce-only run with `-AllowLegacyV1Key` (`.tmp/settings-root-sign-repro.log`) against the **stale 14:00 unsigned HAP** into `.tmp/settings-root-repro-signed.hap`, with the loud warning `WARNING -AllowLegacyV1Key: using LEAKED v1 signing key (compromised private key) - reproduce-only, never ship or publish with this key`; `sign-app success` / `verify codesign success` / `verify: Verify success`; 4,900,122 B, SHA256 `5D1BA8A35B4190EF6BBC2F6D971E32ABE159708094CF80BE726D0A4469CA0313`, mtime `2026-11-21T14:54:32+08:00`. **This file was never installed and is not a `c20cc42` artifact** — it only documents the reproduce path.

**Per-item results (all FAILED — blocked by build; no device evidence)**:

| item | judgment | evidence / reason |
| --- | --- | --- |
| 3a Settings root exactly four rows + one-line summaries | **FAILED (blocked)** | No `c20cc42` HAP on device; no `uitest dumpLayout` and no `.tmp/device-shots/settings-root-*` screenshot. `STATIC SOURCE` `pages/Settings.ets:160/164/168/172` renders `MenuRow('同步仓库', …)`, `MenuRow('远程实例', …)`, `MenuRow('数据导入导出', …)`, `MenuRow('API 配置', …)`; `model/settingsMenu.ts:39-73` defines summaries (`已同步·HH:MM` / `失败：…` / `未同步`, `N 个实例`, `未导出`/`上次导出 HH:MM`, `服务 · 模型`). These are source contracts, not observed device nodes. |
| 3b four sub-pages render real body | **FAILED (blocked)** | No device dump/screenshot. `STATIC SOURCE`: `pages/SettingsSync.ets`, `pages/Instances.ets`, `pages/SettingsExportImport.ets`, `pages/SettingsApi.ets` are thin route shells over `SettingsHost.ets` / `InstancesPane.ets`; expected strings would be `仓库地址` / `访问令牌（仅存本机）` + status line, instance list, date inputs `开始日期 …` / `结束日期 …` + chips + `导出`, and `服务` / `模型` rows — none verified on device. |
| 3c back semantics (sub-page → Settings root → shell) | **FAILED (blocked)** | No install, no taps, no dumps. `STATIC SOURCE` `Settings.ets:154-156` and `SettingsHost.ets:2392-2394` use `router.back()`; `pages/Instances.ets` has no in-app back button (InstancesPane header only). Actual device behaviour unverified. |
| 3d `settingsPushFiles()` invariant / single entry | **FAILED (blocked)** | No device dump. `STATIC SOURCE` `tools/test/uiTokens.test.mjs:529/548` and `indexHeader.test.mjs:190` assert `settingsPushFiles() === ['Home.ets']`; `ShellRail.ets:229-285` is the rail gear entry and `SchedulePane.ets:20,2066` removes the pane-header Settings action. No pane header was observed on device. |

**Evidence**: `.tmp/settings-root-build.log`, `.tmp/settings-root-sign-refusal.log`, `.tmp/settings-root-sign-repro.log`, `.tmp/settings-root-repro-signed.hap`, `.tmp/settings-root-capture.ps1` (prepared, unused). **No `.tmp/device-shots/settings-root-*` files exist** — the build never produced an installable HAP, so no dump/screenshot could be taken. Device `tconn 192.168.1.7:33023` was confirmed (`Target is connected`); no `aa force-stop`, wake, install, or tap was performed because there was nothing to install.

**git status --porcelain**: clean at task start on `c20cc42`. After the failed build, three concurrent sibling lanes edited 13 tracked files (`SettingsHost.ets`, `Chats.ets`, `Instances.ets`, `SettingsSync.ets`, `panes/CloudChatPane.ets`, `panes/InstancesPane.ets`, `tools/test/{instanceList,modSettingsCloudNoConfig,paneLayout,shellLayout}.test.mjs`, `docs/{MODULES,ROADMAP,UI-DESIGN}.md`) — none by this lane. This lane's only tracked change is `docs/VERIFICATION.md` (plus gitignored `.tmp/` files).

**unverified**: all of 3a–3d on device; build/sign/install of `c20cc42` (blocked by `Settings.ets:142`); four-row summaries against real persisted device state; back-stack behaviour; no pane-header Settings entry on device; landscape 2560×1600 (device physically portrait); the v1-key remediation and v2 `.cer`/`.p7b` provisioning.

### 15.17a Settings root + shell panes device check — PASS on installed build of HEAD `f0e3f87` (2026-11-21, `device-install-verify`; append-only)

> Second §15.17-family section, appended after the earlier **BLOCKED** §15.17 (that one was blocked by the `Settings.ets:142` `.minHeight` compile error). It **supersedes** that BLOCKED result: fix `53c7070` (`.constraintSize({ minHeight: TOUCH_MIN + SPACING.md })`) is in HEAD `f0e3f87`, the tree compiled, and a HAP was signed, installed and exercised on the tablet. Numbered `15.17a` to avoid a duplicate heading. Device `192.168.1.7:33023`, `pagePath=pages/Home`, screen bounds `[0,0][2560,1600]`. Every quoted node below is from `uitest dumpLayout -p`, not from source.

**Step 0 — B2-21 guard retarget (now committed in `53c7070`)**: `apps/arkui-schedule/tools/test/b2Batch.test.mjs:266-275`. Old positive assertion `assert.match(row, /\.minHeight\(TOUCH_MIN \+ SPACING\.md\)/, '命中区必须 ≥ TOUCH_MIN')` → new `assert.match(row, /\.constraintSize\(\{\s*minHeight:\s*TOUCH_MIN \+ SPACING\.md\s*\}\)/, '命中区必须 ≥ TOUCH_MIN（用 constraintSize({ minHeight })）')`; added negative assertion `assert.equal(/\.minHeight\(/.test(row), false, 'Row 不得回退到 ArkTS 不存在的 .minHeight(（须用 constraintSize({ minHeight })）')`. Intent unchanged (row ≥ `TOUCH_MIN`), ArkTS `RowAttribute` has no `minHeight`.
```
node --test apps/arkui-schedule/tools/test/b2Batch.test.mjs
  ℹ tests 13 / suites 2 / pass 13 / fail 0 / skipped 0
node --test "packages/dsh-dots/test/*.test.mjs" "apps/arkui-schedule/tools/test/*.test.mjs"
  ℹ tests 3097 / suites 365 / pass 3096 / fail 0 / skipped 1 / cancelled 0 / duration_ms 56412
```

**Build / signing chain (explicit statement)**: HEAD `f0e3f874e2ebb8ae315d9cc129399d277ed1a030` (`f0e3f87`), one build attempt, `apps/arkui-schedule/.build-logs/build-20261121-154646.log`: `Finished ::PackageApp... after 5 s 921 ms`, `hvigor WARN: No signingConfig found for product default` (twice), `BUILD SUCCESSFUL in 2 min 2 s 484 ms`, `42 tasks in total: 32 executed, 10 up-to-date`, `Build completed successfully`, `✓ 产物验收通过`. **`No signingConfig found for product default` means hvigor's `SignHap`/`SignApp` did not sign the HAP.** Therefore the HAP installed on the tablet is **not** `entry-default-unsigned.hap` (5,008,667 B, 15:53:26+08:00) and not an hvigor-signed artifact: it is the `sign-hap.ps1` offline-signed deliverable. Chain: **source → hvigor unsigned HAP (unsigned) → `sign-hap.ps1` offline sign → `dist-harmony/arkui-schedule-harmony-debug-signed.hap` → `hdc -t 192.168.1.7:33023 install -r` → tablet**. `node tools/overlay.mjs status` = `[overlay] applied=false` before and after the build.

**Signing facts**: `powershell -ExecutionPolicy Bypass -File tools/sign-hap.ps1 -Deliver -AllowLegacyV1Key -StorePass $env:SIGN_PASS -KeyPass $env:SIGN_PASS`, `JAVA_HOME=D:\jdk17\jdk-17`; the v1 `storepass`/`keypass` were parsed in-process from `apps/arkui-schedule/signing/README.md` (never printed, never written to any file). Delivered HAP `apps/arkui-schedule/dist-harmony/arkui-schedule-harmony-debug-signed.hap`, **5,073,661 B**, **SHA256=`10486D6AE2F900CA6CB7F4D91E99F01F87C0669A80BC6BA4BEA40CA33A209C1E`**, signing/mtime timestamp **2026-11-21T15:58:08.868+08:00**. Exact tool output (`.tmp/sign-f0e3f87.log`):
```
WARNING: [sign-hap] WARNING -AllowLegacyV1Key: using LEAKED v1 signing key (compromised private key) - reproduce-only,
never ship or publish with this key
11-21 15:58:08.868  INFO - Sign Hap success!
11-21 15:58:08.869  INFO - sign-app success
11-21 15:58:09.491  INFO - verify codesign success
11-21 15:58:09.491  INFO - verify: Verify success
11-21 15:58:09.491  INFO - verify-app success
```
**Leaked-v1 refusal: did NOT trigger in this run** — `-AllowLegacyV1Key` was supplied from the first invocation under explicit Lead authorization, so the refusal branch was bypassed deliberately; the loud warning above fired instead. The refusal default is **unchanged** at `sign-hap.ps1:124`: `[sign-hap] REFUSING LEAKED V1 KEY: v2 signing material incomplete (need itwill-debug-v2.p12 / .cer / .p7b). Pass -AllowLegacyV1Key to deliberately use the LEAKED v1 key.` — that exact message is what §15.17 observed when the flag was absent. **This HAP is signed with the v1 debug key under `-AllowLegacyV1Key`, for local reproduction only — never for distribution or publish.** The release path needs release/v2 `.cer` + `.p7b` from AppGallery Connect; this is already a **P0** release blocker in `docs/RELEASE-PLAN-APPGALLERY.md:95`. `sign-hap.ps1` itself was not modified.

**Install / replacement proof**: `aa force-stop com.oray.sunloginclient` → `force stop process successfully`; `install -r <delivered HAP>` → `install bundle successfully`; `aa start -a EntryAbility -b com.itwill.schedule` → `start ability successfully`. Baseline `bm dump -n com.itwill.schedule` before install: `"versionCode": 1000000, "versionName": "1.0.0"` — identical to source, so an install at that version would have been unprovable. `AppScope/app.json5:5` was bumped `1000000 → 1000001`, rebuilt/signed/reinstalled in the single pass; post-install evidence line: `"versionCode": 1000001, "versionName": "1.0.0"`. **Old → new: 1000000 → 1000001.** No credential tests, no repo URL, no API key entered.

**Step 2 a–g results** (all `uitest dumpLayout -p` + `uitest screenCap -p`; JSON/png under `.tmp/device-shots/verify-*.json|.png`; taps injected with `uitest uiInput click`, back with `uitest uiInput keyEvent Back`):

| item | judgment | quoted layout nodes / screenshot |
| --- | --- | --- |
| a Rail four sections, default dots | **PASS** | `Text [dots] [166,133][542,190]`, `Text [日程] [142,247][542,304]`, `Text [远程 DSH] [142,361][542,418]`, `Text [云端对话] [142,475][542,532]`, gear `Text [设置] [142,1449][542,1506]`; content pane `Text [dots] [608,587][2075,653]` + disabled `Text [新建对话（dots 尚未接线）]` + `Text [dots 尚未接线] [608,991][2522,1038]`. `verify-a-launch.png/.json` |
| b Settings root exactly four rows + one-line summaries | **PASS** | `Text [同步仓库] [57,290][2473,347]` / `Text [未配置 · 未同步] [57,357][2473,404]`; `Text [远程实例] [57,473][2473,530]` / `Text [0 个实例] [57,540][2473,587]`; `Text [数据导入导出] [57,656][2473,713]` / `Text [未导出] [57,723][2473,770]`; `Text [API 配置] [57,839][2473,896]` / `Text [未配置 · 未配置] [57,906][2473,953]`; footer `Text [关于 · v1.0.0] [57,986][2503,1090]` — exactly four rows, no fifth. `verify-b-settings-root.png/.json` |
| c Each row opens its sub-page; sync shows only repo + token + honest status | **PASS** | Sync: page `Text [同步仓库] [133,147][2541,213]`, `Text [仓库地址] [57,433][191,480]` + `TextInput hint=[https://github.com/<用户名>/<仓库名>.git]`, `Text [访问令牌（仅存本机）] [57,771][2503,818]` + token `TextInput`, honest status `Text [还没有配置同步仓库] [57,1020][2503,1067]` / `Text [填好仓库地址和 token 后，这里会显示同步状态]`; `Button [更多]` opens only an explanation popover (`Text [关闭]`, `token 只保存在本机 preferences…`), **no** `高级` / `推送` / `立即同步` (grep of dump: all false). `verify-c-sync-repo.png/.json`, `verify-c-sync-more.png/.json`. Other three rows open real bodies: data `Text [数据导入导出] [133,147][2541,213]` + `Button [今天]`/`[本周]`/`[近 7 天]` + date inputs + `Button [导出完整包]`/`[选择文件]`/`[确认导入]` (`verify-c-data-subpage.png/.json`); API `Text [API 配置] [133,147][2541,213]` + `Text [服务]`/`[模型]` + `TextInput hint=[sk-…]` + `Button [测试]` (`verify-c-api-subpage.png/.json`). No credentials typed; token and API-key fields left empty. |
| d 远程实例 page is the config surface | **PASS** | `Text [远程 DSH] [38,398][2178,464]` + `Text [添加实例] [2178,383][2350,478]` + `Text [云端对话]`; `Text [共 2 个实例]`; local row `Button [打开] [38,745][191,840]` + `Button [编辑] [210,745][363,840]`; remote row `Button [打开]`/`[编辑]`/`Button [删除] [382,1104][535,1199]`. `verify-d-remote-config.png/.json` |
| e Home 远程 DSH pane read-only (only 打开) | **PASS** | Header `Text [远程 DSH] [608,398][2350,464]` + `Text [云端对话]` (no `添加实例`); rows `Text [本机（默认）]` / `Text [远程实例]` each with only `Button [打开] [608,745][761,840]` and `Button [打开] [608,1104][761,1199]`. Dump grep: `添加实例`=false, `编辑`=false, `删除`=false, `打开`=true — the read-only module **is** in this build. `verify-e-home-remote.png/.json` |
| f 云端对话 has no config/explanation note | **PASS** | `Text [云端对话] [608,648][2018,714]`, disabled `Text [新建对话（云端对话即将迁入）]`, truthful scaffold `Text [会话列表与只读详情即将迁入，本页暂不展示任何记录。]`, and short next step `Text [先在设置里配置仓库] [608,929][2522,976]`. The retired explanation `会话保存在同步仓库的 chats/ 目录，通过 Git 在多端同步；本页只读，对话续接请在电脑上继续。` is **absent** in the dump (grep false); no `TextInput`, no config row — the note removal **is** in this build. `verify-f-cloud-chat.png/.json` |
| g Back: sub-page → root → shell | **PASS** | `keyEvent Back` from Instances → root `Text [设置] [133,147][2541,213]` + the same four rows (`verify-g-back-to-root.png/.json`); second `keyEvent Back` → shell `Text [dots] [166,133][542,190]` + `Text [远程 DSH] [142,361][542,418]` + dots content (`verify-g-back-to-shell.png/.json`). |

**git status --porcelain** (at handover): modified `apps/arkui-schedule/AppScope/app.json5` (this lane: versionCode bump), `entry/src/main/ets/components/settings/SettingsHost.ets`, `pages/{Chats,Instances,SettingsExportImport,SettingsSync}.ets`, `pages/panes/{CloudChatPane,InstancesPane}.ets`, `tools/test/{exportImport,exportImportV2,instanceList,modSettingsCloudNoConfig,paneLayout,remoteSettings,settingsCopyGuard,settingsFormValidation,settingsMenu,settingsSources,shellLayout,structureGuards,uiTokens}.test|mjs`, `docs/{ROADMAP,UI-DESIGN,VERIFICATION}.md`; untracked `apps/arkui-schedule/tools/test/syncSaveScope.test.mjs`, `docs/REVIEW-settings-export-page.md`, `docs/REVIEW-settings-sync-page.md`. Only `docs/VERIFICATION.md`, `AppScope/app.json5` and `tools/test/b2Batch.test.mjs` (since committed in `53c7070`) were touched by this lane; no commit, no `.git` edit, no credential file written. `.tmp/` is gitignored, so evidence scripts/HAP copies/logs/screenshots are not committed.

**unverified**: Git push/pull and the `已同步·HH:MM` live status (no credentials — **BLOCKED (needs user credentials)** for a GitHub repo URL + token); API `测试` round-trip (**BLOCKED (needs user credentials)** for an API key); `打开` webview reachability write-back and error cards; add/edit/delete form submission on device (only action rendering was exercised); empty-state and typed-problem-row on device (no destructive data change); cloud-chat real session list/detail (still scaffold); OCR/handwriting end-to-end; DSH plugin live; v2 signing-material remediation (v1 debug key used locally only); landscape behaviour beyond the observed `[0,0][2560,1600]` window.

### 15.17b 装机版本证明补记（2026-11-21）

> 补记 §15.17a 的装机可证明性：设备上 `bm dump -n com.itwill.schedule` 显示
> **`"versionCode": 1000001, "versionName": "1.0.0"`**（基线为 `1000000`），
> 说明本次 `install -r` 确实替换了旧包；HAP 为 `dist-harmony/arkui-schedule-harmony-debug-signed.hap`
> 5,073,661 B / SHA256 `10486D6A…A209C1E` / 2026-11-21T15:58:08.868+08:00，
> 以 `-AllowLegacyV1Key` 使用 **已泄露的 v1 调试密钥** 签名（警告原文见 §15.17a）：
> **仅本地复现，绝不用于分发**；发布路径需要 AppGallery Connect 的 v2 `.cer` + `.p7b`（P0 阻塞项）。
>
> 规则：**每次需要“可证明的装机”，先自增 `versionCode`**（`AppScope/app.json5`），否则 `install -r` 的替换无法证明。

### 15.18 空仓库首跑引导落真：1000004 构建 / 签名 / 装机 / versionCode+updateTime 证明（2026-11-21, planner-b7；append-only, 不改写 §15.1–§15.17b）

> 本节紧接 §15.17b 之后**追加**，不改写 §15.1–§15.17b 任何一行。所有数字均由 Designer 实测；
> 未测项一律标 `unverified`，不据本节宣称端到端通过。

**提交 / 被测树**

- 模块 `mod-sync-empty-repo-bootstrap` 已提交为 **`edace79`**（`feat(sync): mod-sync-empty-repo-bootstrap——空仓库首次同步自动建初始提交并推送`），
  tag `module/mod-sync-empty-repo-bootstrap`，模块 tag 共 **82** 个。三份评审记录
  `docs/REVIEW-sync-empty-repo-bootstrap.md`、`docs/REVIEW-sync-empty-repo-bootstrap-r2.md`、
  `docs/REVIEW-sync-empty-repo-bootstrap-r3.md` 均在该提交内。
- r3 判定：**CONDITIONAL PASS，0 Major**，M3b-prod + M2b **CLOSED**，**2 Minor**
  （漂移的行号锚点——已在文档中修好；`requireReady()` 前置条件——已记录，无测试覆盖）。
- 提交后只有 `apps/arkui-schedule/AppScope/app.json5` 处于 dirty：本次发版把 `1000003` 自增到
  `1000004`（`app.json5:5`），**尚未提交**（由 Lead 提交）。如实记录：提交树 `edace79` 里该文件仍是
  `1000002`，而这次 bump 是在工作树上把 `1000003` 改为 `1000004`；模块源码与工作树一致，
  `1000004` 的 bump 属于下一个提交。

**门槛（pre-bump 树，versionCode 那行尚未改动时跑）**

```
node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json   → exit 0
node --test "packages/dsh-dots/test/*.test.mjs" "apps/arkui-schedule/tools/test/*.test.mjs"
  → tests 3164 / suites 373 / pass 3163 / fail 0 / skipped 1
node apps/arkui-schedule/tools/validate-app.mjs
  → 8/8（JSON5/JSON 70、相对 import 501、main 静态 import 659、页面 12、rawfile/git 2）
node apps/arkui-schedule/tools/overlay.mjs status   → applied=false
targeted syncEmptyBootstrap = 25/25
```

**构建 1000004**

先删除 `apps/arkui-schedule/entry/build` 与 `apps/arkui-schedule/build` 再干净构建，日志
`apps/arkui-schedule/.build-logs/build-20261121-192753.log`：

```
42 tasks in total: 42 executed, 0 up-to-date
Finished :entry:default@CompileArkTS... after 26 s 563 ms
Finished :entry:default@PackageHap... after 7 s 338 ms
BUILD SUCCESSFUL in 40 s 619 ms
Build completed successfully
```

控制台尾 `.tmp/build-1000004.out` → `✓ 产物验收通过`、`[overlay] applied=false`；overlay 还原并断言
（`overlay(finally): applied=false（已断言）`）。
未签名 HAP：`apps/arkui-schedule/entry/build/default/outputs/default/entry-default-unsigned.hap`，
**4,927,347 B**，SHA-256 `41967e2691e08efe51c65c65419b78f222cd7b185c5a5492368dbeaa92b64a6f`。

**签名**

- v2 材料仍不齐（`signing/itwill-debug-v2.p12` 存在，但没有 v2 `.cer` / `.p7b`）→ 用 **legacy v1** 密钥签名，
  必须显式加 `-AllowLegacyV1Key`。警告原文：

```
WARNING: [sign-hap] WARNING -AllowLegacyV1Key: using LEAKED v1 signing key (compromised private key) - reproduce-only, never ship or publish with this key
```

- **仅本地复现，绝不用于分发/上架**（发布仍需 AGC v2 `.cer` + `.p7b`）。
- 口令排障（记下症状与修复，避免下一条 lane 重复耗时）：`signing/pass.txt` 存在（24 B）但**已打不开**
  `signing/itwill-debug.p12`（`[sign-hap] 密码无法打开 keystore`）；随后脚本又因输出目录缺失而失败
  （`dist-harmony/` 当时不存在 → `11017002 Write zip file failed`）。解法：先建该目录，再用
  `signing/README.md` 记载的值经 `-StorePass`/`-KeyPass` 传入（运行时读取，**从不打印/写盘**）。
  此处**不记录凭据本身**。
- 已签名 HAP：`dist-harmony/arkui-schedule-1000004-signed.hap`（被 `.gitignore` 的 `dist-*/` 忽略），
  **4,992,676 B**，SHA-256 `c83ef3676323247dcbf3df48e1f1ec6d5e2e666026d5b1d19e08790464d026fc`，
  签名时间 **2026-11-21 19:29:41.661**；`hap-sign-tool verify-app` → `verify: Verify success` /
  `verify-app success`；内层 `ets/modules.abc` **2,831,264 B**，SHA-256
  `5b26166197c4263587204c02f2d516f91ab49d92458bcb1034b7932a1e3c46b6`
  （与未签名构建的 entry 相同——签名不改代码）。

**装机 + 证明**

`hdc -t 192.168.1.7:33023 install -r <signed hap>` → `[Info]App install path:… msg:install bundle successfully.`
/ `AppMod finish`，exit 0。

证明方法：本镜像上内容哈希路线**不可用**（见 `docs/RUNBOOK.md` §7.1），改用
`bm dump -n com.itwill.schedule` 的装机前后对照。

- 基线（装机**前**，`.tmp/baseline-pre-1000004.json`）：应用级 `versionCode` **1000003**
  （dump L485，锚在最浅的 `"vendor": "itwill"` L484），`updateTime` **1795253176187**
  = **2026-11-21 17:26:16.187 +08:00**（L454）。
- 装机**后**：`versionCode` **1000004**（L485），`updateTime` **1795260583970**
  = **2026-11-21 19:29:43.970 +08:00**（L454）。

| 判据 | 结果 | 证据 |
| --- | --- | --- |
| a) versionCode | **PASS**（1000003→1000004） | 应用级 L485，前后两份 dump |
| b) updateTime 改变 | **PASS** | 1795253176187 → 1795260583970（L454） |
| c) updateTime 增长 | **PASS** | 同上，时间前进 |
| d) hapPath 存在性 | **unknown** | `ls` / `file recv` → `Permission denied`（shell uid 2000）；`hdc smode` 被拒（undebuggable 版本） |
| e) HAP 产物同一性 | 见上（SHA-256） | 未签名 HAP / 已签名 HAP / `ets/modules.abc` 三值 |

**OVERALL: PASS (exit 0)**。

`installTime` **不是**见证：两侧均为 `1794720327159` = 2026-11-15 13:25:27.159，`install -r` 不会推进它；
`bm dump` 里嵌套/模块的 `versionCode` 字段为 0/空——只有应用级那一对（L484–486）可用。
这一条**取代**此前「`bm dump` 版本字段一律不可用」的笼统说法。

**unverified**

- 真实两端对真正空 HTTPS 远端的首次同步；
- `getRemoteInfo` 对真实端点的 advertisement / auth；
- WebView ↔ bridge 往返；
- `timeline/schema.json` 的全新安装竞态（`requireReady()` 前置条件，r3 Minor 2）。

**用户复验清单**

1. **面板页头**：远程 DSH 面板页头**没有**「云端对话」按钮（换段只走左侧导航轨）；只读模式下页头只有标题，配置模式只有「添加实例」。
2. **AI**：设置 → API 配置保存后发一次请求，应返回 **200**（或给出指名 provider+model 的 typed 错误），不再是 400。
3. **同步**：新建一条记录后**不点任何重试**，状态自动走到「已同步」；**并验证空仓库首跑**：用一个全新的空远端仓库（无 `main`、无任何分支）→ 首次同步应自动创建初始提交并推送 `main`，然后显示「已同步」，而不是报错。非空但没有 `main` 的仓库仍应给出 typed 错误、绝不覆盖。
4. **竖屏下拉刷新**：竖屏日程列表下拉可刷新（与横屏同一路径）。

> 注：**现在支持空仓库**（首次同步会自动初始化 `main`）。

### 15.19 四模块合版落真：1000005 构建 / 签名 / 装机 / 启动烟测 + 七项用户复验待回填（2026-11-21, planner-b7；append-only, 不改写 §15.1–§15.18）

> 本节紧接 §15.18 之后**追加**，不改写 §15.1–§15.18 任何一行。所有数字均由 Designer 实测；
> 本次**只验证到「装上并启动」为止**，未做任何用户交互实测；七项用户复验结论一律留空，
> 后续回填 PASS / FAILED / BLOCKED，不据本节宣称功能通过。

**提交 / 被测树（1000005 = B + C）**

- 被测源码 = HEAD **`cdd2fce`**（`mod-sync-silent-autoinit` + `mod-sync-status-persist`）
  **加上** HEAD~1 **`b756001`**（`mod-instances-drop-local` + `mod-ai-summarize-label`），
  即 **1000005 = B + C**，四个模块，全部此前已提交并评审；设计/标签事实：提交时 **91** 个模块 tag。
- `versionCode` 由 **1000004** 自增到 **1000005**（`apps/arkui-schedule/AppScope/app.json5:5`，
  工作树未提交，由 Lead 提交）。

**干净构建 1000005**

先删除 `apps/arkui-schedule/entry/build` 与 `apps/arkui-schedule/build` 再做干净构建，日志
`apps/arkui-schedule/.build-logs/build-20261121-222123.log`：

```
42 tasks in total: 42 executed, 0 up-to-date
Finished :entry:default@CompileArkTS... after 14 s 202 ms
Finished :entry:default@PackageHap... after 2 s 342 ms
BUILD SUCCESSFUL in 19 s 266 ms
Build completed successfully
```

控制台尾 `.tmp/build-1000005.out` → `✓ 产物验收通过` ×1、`[overlay] applied=false` ×1
（这两行**只在控制台出现，从不进入 `.build-logs`**）。
未签名 HAP `entry-default-unsigned.hap` **4,970,380 B**。

**签名**

- v2 材料仍不齐，本次以**已泄露的 v1 密钥**签名（显式 `-AllowLegacyV1Key`）。警告原文如下
  （脚本源行权威，控制台抓取时发生换行，按源行完整引用）：

```
WARNING: [sign-hap] WARNING -AllowLegacyV1Key: using LEAKED v1 signing key (compromised private key) - reproduce-only, never ship or publish with this key
```

- **仅本地复现，绝不用于分发/上架**；发布仍需 AGC v2 `.cer` + `.p7b`（P0 阻塞）。
- 已签名 HAP `dist-harmony/arkui-schedule-1000005-signed.hap` **5,031,596 B**，
  SHA-256 `ff0fbf085faf743bf049a9dcf4eb03747042c7fd410818ed86c53c3e09390ba6`，
  签名时间 **2026-11-21 22:21:56.071**；`hap-sign-tool verify-app` → `verify: Verify success` /
  `verify-app success`。内层 `ets/modules.abc` **2,853,784 B**，SHA-256
  `2b7a1d7c139adac970661485be88681e687dbf6fd45b4b4e93f8724d53b87b99`
  （与未签名构建的 entry 相同——签名不改代码）。

**装机 + 证明（本镜像上内容哈希路线不可用）**

`hdc -t 192.168.1.7:33023 install -r <signed hap>` → `msg:install bundle successfully.` /
`AppMod finish`，exit 0。

证明方法：本镜像上内容哈希路线**不可用**（见 `docs/RUNBOOK.md` §7.1），改用
`bm dump -n com.itwill.schedule` 的装机前后对照。

- 基线（装机**前**，`.tmp/baseline-pre-1000005.json`）：应用级 `versionCode` **1000004**，
  `updateTime` **1795260583970** = **2026-11-21 19:29:43.970 +08:00**。
- 装机**后**：`versionCode` **1000005**，`updateTime` **1795270924603**
  = **2026-11-21 22:22:04.603 +08:00**。

| 判据 | 结果 | 证据 |
| --- | --- | --- |
| a) versionCode | **PASS**（1000004→1000005） | 应用级字段，前后两份 dump |
| b) updateTime 改变 | **PASS** | 1795260583970 → 1795270924603 |
| c) updateTime 增长 | **PASS** | 同上，时间前进 |
| d) hapPath 存在性 | **unknown** | `ls` / `file recv` → `Permission denied`（shell uid 2000）；`hdc smode` 被拒（undebuggable 镜像） |
| e) HAP 产物同一性 | 见上（SHA-256） | 未签名 HAP / 已签名 HAP / `ets/modules.abc` 三值 |

**OVERALL: PASS (exit 0)**。

`installTime` **不是**见证：两侧均为 `1794720327159`，未变化；`bm dump` 里嵌套/模块的
`versionCode` 字段为 0/空——只有应用级那一对可用（见 `docs/RUNBOOK.md` §7.1）。

**启动烟测**

`aa force-stop` → `aa start -a EntryAbility -b com.itwill.schedule` → `start ability successfully`；
进程存活（PID **54387**，另有 `:render`）。hilog 命中行名为 `crashpad` / `Crash reporting enabled`
—— 这些是 **crashpad 初始化日志，不是崩溃**；该 bundle 没有 `FATAL` / `jscrash` / 未捕获
`Exception`。特此说明，避免误读日志。

**用户复验清单（未实测，结论一律留空待回填）**

1. **保存不撒谎**：设置 → 保存后，状态行**不得**出现「已同步」；保存本身不产生任何状态跃迁。**结论：待用户**
2. **重启保留真实状态**：重启后显示上次真实 `已同步 · HH:MM`（原时间），**不是**「失败：未知错误」，也**不是**「刚刚」；如上次是失败，只显示「上次失败 · HH:MM」这种过去时。**结论：待用户**
3. **无感初始化**：设置 → 同步仓库 → 更多 → 查看状态 / 测试连接，在仓库地址 + 令牌已配置、尚未克隆时**自动初始化**并报告真实远端状态；全程**不得**出现「尚未初始化 / 先执行「拉取」/ 首次克隆」字样（这些只允许在诊断区）。**结论：待用户**
4. **空仓库首跑**：用一个全新空远端仓库（无 `main`、无任何引用）→ 新建一条记录、**不做任何手动操作** → 应自动建初始提交并推送，最终 `已同步`；「尚未初始化」字样不得出现在任何可见文案里。非空但无 `main` 的仓库仍须给出 typed 错误、绝不覆盖。**结论：待用户**
5. **实例列表无本机**：远程实例列表**没有**「本机」行；空列表 + 「添加实例」是正常首跑态；若旧版本遗留过本机行，升级后应被过滤掉、不复活、不可再新增。**结论：待用户**
6. **AI 汇总按钮常驻**：汇总完成后按钮仍是「AI 汇总」（幂等，再点即重生成），**没有**「重新生成」；首页列表与外壳日程页两处都一样。**结论：待用户**
7. **竖屏下拉刷新**仍可用。**结论：待用户**

> **本构建包含四个模块**：`mod-instances-drop-local`、`mod-ai-summarize-label`、`mod-sync-silent-autoinit`、
> `mod-sync-status-persist`；安装证据只证明「装上了并启动」，第 1–7 项要等用户实测后回填 PASS / FAILED / BLOCKED。

### 15.20 配置持久化与接线落真：1000006 构建 / 签名 / 装机 / 配置存活哈希证明 + 十二项用户复验待回填（2026-11-22, planner-b7；append-only, 不改写 §15.1–§15.19）

> 本节紧接 §15.19 之后**追加**，不改写 §15.1–§15.19 任何一行。所有数字均由 Designer 实测；
> 本次**只验证到「装上并启动 + 配置存活哈希证明」为止**，未做任何用户交互实测；十二项用户复验结论一律留空，
> 后续回填 PASS / FAILED / BLOCKED / unverified，不据本节宣称功能通过。
> 应用名**仍为 `DSH-Dots`（未改名，改名已取消）**；本构建**只新增配置持久化与接线**。

**提交 / 被测树（1000006 = mod-config-persistence + mod-config-persistence-wiring）**

- 被测源码 = `mod-config-persistence` + `mod-config-persistence-wiring`，提交为 **`572e5df`**；
  文档回填提交 **`1093058`**，构建时 HEAD 为 **`1093058`**。
- 叠加在**已装机的 1000005**（= `mod-instances-drop-local` + `mod-ai-summarize-label` +
  `mod-sync-silent-autoinit` + `mod-sync-status-persist`）以及更早各层之上。
- `versionCode` 由 **1000005** 自增到 **1000006**（`apps/arkui-schedule/AppScope/app.json5:5`，已提交）。
- 应用名**不变：`DSH-Dots`**（改名已取消）。

**干净构建 1000006**

构建日志 `apps/arkui-schedule/.build-logs/build-20261122-123941.log`（开始 2026-11-22 12:39:41）：

```
42 tasks in total: 42 executed, 0 up-to-date
Finished :entry:default@CompileArkTS... after 47 s 586 ms
PackageHap... after 6 s 10 ms
BUILD SUCCESSFUL in 1 min 2 s 520 ms
Build completed successfully
```

控制台尾 `.tmp/build-1000006.out` → `✓ 产物验收通过` + `[overlay] applied=false`
（这两行**只在控制台出现，从不进入 `.build-logs`**）。

未签名 HAP **5,244,443 B**，SHA-256 `93f8deb44440f33fe6438218a3801f2c4e00599a0b4cf1ecefbd11866b62cf44`；
HAP 内的 `module.json` 含 `"versionCode": 1000006`（**打包产物级证据，不只是源码**）。

`ets/modules.abc` **3,014,284 B**，SHA-256 `da85c5ca58e290f19829748cc9ff66f7cda7bea9a779291de34622408f1d0fa5`
—— 相对 ai-models-fetch 构建的 2,988,100 B **+26,184 B**；名称级命中：`configStore`、`configSchema`、
`migrateOnce`、`schemaVersionOf`、`needsRewrite`、`config.schema`、`envelopeWritable`、`aiModelsCache`
—— 即配置访问器已被编进 App（此前处于休眠状态）。

**签名**

- v2 材料仍不齐，本次以**已泄露的 v1 密钥**签名（显式 `-AllowLegacyV1Key`）。警告原文如下
  （控制台抓取时发生换行，按源行完整引用）：

```
WARNING: [sign-hap] WARNING -AllowLegacyV1Key: using LEAKED v1 signing key (compromised private key) - reproduce-only, never ship or publish with this key
```

- **仅本地复现，绝不用于分发/上架**；发布仍需 AGC v2 `.cer` + `.p7b`（P0 阻塞）。
- 已签名 HAP `dist-harmony/arkui-schedule-1000006-signed.hap` **5,305,249 B**，SHA-256
  `7f4d650efcc1ca5928e013964393c3f6a636fb31cdab38df318e3f4dcc31764e`，签名时间
  **2026-11-22 12:41:12.594**；`hap-sign-tool verify-app` → `verify: Verify success` / `verify-app success`。

**装机 + 证明（传输方式很重要，如实记录）**

- 装机时从 `hdc list targets` 读到的目标 = **`192.168.1.11:33023`**（无线，`TCP Connected`）。
  早前 USB 序列 `6MFBB25C27205131` 为 `USB Offline`；旧的 `192.168.1.7:33023` 仍为 `Offline`
  —— 两者都**不得**当作当前目标。
- `hdc -t 192.168.1.11:33023 install -r <signed>` → `[Info]App install path:… msg:install bundle successfully.` / `AppMod finish`。
- 应用级字段来自 `.tmp/prove-install-v2.ps1`（`bm dump -n com.itwill.schedule`，锚定最浅的
  `"vendor": "itwill"` 行 L484 → `versionCode` L485、`updateTime` L454；嵌套的 `versionCode: 0` 块与
  `minCompatibleVersionCode` 均**不是**应用版本）：
  - 基线（`.tmp/baseline-pre-1000006.json`）：`versionCode` **1000005**，`updateTime` **1795270924603**
    = 2026-11-21 22:22:04.603。
  - 装机后：`versionCode` **1000006**，`updateTime` **1795323249326** = 2026-11-22 12:54:09.326。

| 判据 | 结果 | 证据 |
| --- | --- | --- |
| a) versionCode | **PASS**（1000005→1000006） | 应用级字段，前后两份 dump |
| b) updateTime 改变 | **PASS** | 1795270924603 → 1795323249326 |
| c) updateTime 增长 | **PASS** | 同上，时间前进 |

**OVERALL: PASS (exit 0)**。`installTime` 仍**不是**见证；装机 HAP 的内容哈希路线仍被拒
（`Permission denied`），见 `docs/RUNBOOK.md` §7.1。

**配置存活证明（1000005 → 1000006 标记测试）**

方法（只取哈希、从不打印内容）：`force-stop` → 装机前快照 → `install -r` → 装机后快照（不启动）→
启动一次 → 第三次快照。文件位于
`/data/app/el2/100/base/com.itwill.schedule/haps/entry/preferences`。

- 装机前（已 force-stop）= 装机后，三者**逐字节相同**：
  - `schedule_settings` **2,478 B** `92d4d2e5ee1f4ba1733946e09750e4bcb5cee13c50f23f8e200e42173d395391`；
  - `git_sync_extras` **195 B** `a83f24786f12b521dc5771eba699d3f225009e85f31bc6fdd3062bdbc8f5b781`；
  - `handwriting` **128 B** `bb13978094b2ce2eb6b3cb5a5eb7f86066b70c66103082dc7e8edd85544e2c92`。
  - ⇒ **升级本身没有碰配置**。
- 启动一次后：`schedule_settings` 2,478 → **4,879 B**（`ca5b54ff…6543`），
  `git_sync_extras` 195 → **379 B**（`43971c71…be22`），`handwriting` 不变。
- **增长是预期而非丢失**：每个配置键名现在恰好出现**两次**（原有扁平键 + 新 `config.schema`
  信封内的副本），`config.schema` 在每个 store 中出现一次，且**没有任何值 token 丢失**：
  `schedule_settings` 中 20/20、`git_sync_extras` 中 1/1 个类值 token 在启动后仍存在。
  +2,401 B / +184 B 的增长即升级后首次启动时的**一次性信封写入**。
- 诚实说明：生产 `load()` 仍读**扁平键**而非信封（评审发现）—— 因此当前的存活依赖于未变的扁平键，
  信封带来的是迁移余量/取证能力，而**不是**已接线的读取路径。

**用户复验清单（未实测，结论一律留空待回填）**

> 名称仍是 `DSH-Dots`（未改名）；本构建只新增配置持久化与接线；**任何一项都不预先标 PASS**，等用户实测后回填。

| 组 | 编号 | 复验项 | 结论 |
| --- | --- | --- | --- |
| 1 同步 | ① | 设置 → 保存后状态行**不得**显示「已同步」（保存不产生状态跃迁） | **FAIL** — 「设置里保存同步仓库后仍然同步失败：远端仓库为空」（用户原话）。证据：持久化的 `lastSyncError` / `git_sync_status` 均指向 `Could not find main` / `origin/main`；远端并非空仓库，而是已有非 `main` 分支（详见下方分析）。 |
| 1 同步 | ② | 重启后显示真实的 `已同步 · HH:MM`（原时间），不出现「失败：未知错误」/「刚刚」 | **FAIL** — 「没看到」（用户原话：重启后没有看到真实的 `已同步 · HH:MM`）。证据：`git_sync_status.kind:"failed"`，状态存档从未出现成功，故无真实同步时间可显示；为 ① 的下游，待 ① 修复后复验。 |
| 1 同步 | ③ | 查看状态 / 测试连接在未克隆时**自动初始化**并报真实远端状态，全程无「尚未初始化 / 先执行「拉取」/ 首次克隆」 | **FAIL** — 「同 1」（用户原话：查看状态 / 测试连接仍失败）。证据：与 ① 同一根因（`Could not find main`），空仓库 init 引导未触发，仍报失败。 |
| 1 同步 | ④ | 全新空远端仓库首跑：新建一条记录、**不做任何手动操作** → 自动建初始提交并推送 → `已同步` | **FAIL** — 「同 1」（用户原话：空仓库首跑仍失败）。证据：同 ①，远端已有其它分支但无 `main`，空仓库 init 未触发，首跑仍报 `Could not find main`。 |
| 2 实例与公告 | ⑤ | 远程实例列表**没有本机行**，空列表 + 「添加实例」是正常首跑 | **PASS** — 「对的」（用户原话：无本机实例行）。证据：用户目视确认远程实例列表无本机行，空列表 + 「添加实例」为正常首跑。 |
| 2 实例与公告 | ⑥ | dots 面板只读（授权行 + 禁用的「发指令（命令工具未授予，指令确认闸尚未接线）」） | **PASS** — 「对」（用户原话：dots 面板只读）。证据：用户目视确认授权行 + 禁用的「发指令」按钮。 |
| 2 实例与公告 | ⑦ | 失败实例行两步首配：点「首次配对：确认信任该公告」→ 再点「确认信任该公告」才生效，四种提示按 kind 显示（成功中性无按钮 / 不可信红色 + 手动确认 / 首配中性 + 确认信任 / 无公告中性无按钮）；无真实公告时该项标 `unverified` | **CANNOT TEST** — 「怎么配对？我没看到 DSH 有插件；IPv6 的 HTTPS 连接也需要 DSH 插件配合」（用户原话）。证据：原因逐字——无 DSH 实例 / 插件；公告发布需要插件侧配合。 |
| 3 dots 面板 | ⑧ | 列表真实（点行进只读详情），无占位/假行 | **PASS** — 「对」（用户原话：dots 列表真实）。证据：用户确认列表真实，点行进只读详情，无占位 / 假行。 |
| 4 AI | ⑨ | 模型下拉能「刷新模型列表」并显示服务商返回的模型；失败/离线仍可用缓存并标「已过期」；已下线模型显示为「自定义 / 未知：<id>」仍可选 | **PASS** — 「对的」（用户原话：模型列表刷新 / 缓存 / 自定义未知项）。证据：用户目视确认刷新列表、离线缓存标「已过期」、已下线模型显示为「自定义 / 未知：<id>」仍可选。 |
| 4 AI | ⑩ | 发一次 AI 请求返回 200（或指名 provider+model 的 typed 错误），不再是 400 | **FAIL**（两条现象）— 现象一「报失败，远端仓库为空」（用户原话）；现象二「新建日程不会立即显示在当日全部日程里，需要先点一下『未完成』再点『当日全部日程』才显示出来」（用户原话）。证据：现象一同 ① 根因（`Could not find main`）；现象二为第二个独立缺陷，新建日程后「当日全部日程」首屏不刷新，需切换 tab 才显示。 |
| 5 配置持久化 | ⑪ | 升级到 1000006 后，设置里的仓库地址 / 令牌 / AI 配置 / 实例仍**原样存在**（本次升级已由哈希证明未丢，需用户目视确认） | **PASS** — 「对的」（用户原话：升级后配置仍在）。证据：用户目视确认仓库地址 / 令牌 / AI 配置 / 实例仍原样存在；本节哈希证明升级未改配置。 |
| 6 竖屏下拉 | ⑫ | 竖屏日程列表下拉刷新可用 | **PASS**（仅指今天可用）— 「下拉刷新可用，但我想把下拉刷新做到首页全局，一次性验证所有依赖 git 的内容，而不是只能日程列表刷新」（用户原话）。证据：用户确认竖屏日程列表下拉可用；新增需求「首页全局下拉刷新」另立模块，不计入本行 PASS。 |

> **本构建只新增配置持久化与接线**：`mod-config-persistence` + `mod-config-persistence-wiring`；
> 安装与哈希证据只证明「装上了、版本前进、配置未丢」，第 ①–⑫ 项要等用户实测后回填 PASS / FAILED / BLOCKED / unverified。

**分析（基于用户在 1000006 上的实测；设备侧证据只读、非猜测，不据本节宣称功能通过）**

- ①③④ 与 ⑩ 第一条是同一个根因：远端仓库**并非空仓库**，而是已有非 `main` 分支（Gitee 初始化仓库会建 `master`）。设备侧证据：持久化的 `lastSyncError` 原文「…原始信息：同步失败：远端仓库为空，或分支/引用不存在：Could not find main.（已隔离未完成的本地仓库 …/.git.clone-failed-1795323540282 …）」；`git_sync_status` 为 `{"v":1,"kind":"failed","at":"13:05","reason":"…Could not find origin/main."}`。代码侧：`ensureRepoInitialised` 仅在 `remoteHasNoRefs(info)` 为真时走空仓库 init，否则继续 `git.clone({ref:'main'})` 并抛 "Could not find main"。
- 修复方向：探测到「有其它分支但无 main」时**不再尝试 clone**，给出带真实分支名的 typed 文案，并提供**仅追加**的「以远端分支为起点创建 main」显式动作；同时修掉「未知错误：…原始信息」这层误导性包装。
- ② 是 ① 的下游：状态存档里 `kind:"failed"`，从未出现过成功，所以重启后没有 `已同步 · HH:MM` 可显示（不是独立缺陷，待 ① 修复后复验）。
- ⑫ 的 PASS 仅指「竖屏日程列表下拉可用」；新增的「首页全局下拉刷新」作为新需求单独立项，不计入本行 PASS。

以上 12 项结论均来自用户在安装版 `1000006` 上的实测（2026-11-22）；未观察项一律保持 `待用户`，不预先标 PASS。

### 15.21 静默同步落真：1000009 —— 空仓库首跑真建 main 并推送 + 状态行单一渲染 + 设置页不再闪退（2026-11-22，planner-b7；append-only）

> 本节紧接 §15.20 之后**追加**，不改写 §15.1–§15.20 任何一行。数字均为 Designer 实测；
> 用户实测口径**仅限下列四项**（原话「都可以了」），其余一律未证。

**一句话结论：** 用户在装机版 `1000009` 上给出的四项检查全部通过（原话「都可以了」）——
设置页同步仓库打开正常并显示真实的 `已同步 · HH:MM`、冷启动自动同步、新建记录立即入列、
Gitee 上看得到 `main` 分支及对应提交时间；**除这四项外，本节不宣称任何其它功能通过**，其余仍未证。

**四项用户实测（来源：用户原话「都可以了」；逐项为用户目视/操作确认，故 `用户实测` 一律 PASS）**

| 编号 | 复验项 | 用户实测 | 依据（可观测事实） |
| --- | --- | --- | --- |
| ① | 设置 → 同步仓库**打开正常**，并显示**真实的** `已同步 · HH:MM` | **PASS** | 用户确认打开正常并显示真实 `已同步 · HH:MM`（原话「都可以了」）；同一构建状态存档 `git_sync_status = {"v":1,"kind":"synced","at":"17:17","reason":""}` 中有真实同步时间（at=17:17）可供显示。 |
| ② | **冷启动自动同步**（不做任何操作） | **PASS** | 用户确认冷启动不做任何操作即完成同步（原话「都可以了」）；同一构建设备侧证据：冷启动后 `git_sync_status.kind:"synced", at:"17:17"`，且本地与远端 `main` 指向同一提交。 |
| ③ | **新建记录立即出现在列表**（无需切换筛选） | **PASS** | 用户目视确认新建记录立即出现在列表、无需切换筛选（原话「都可以了」）—— 依据即用户自身原话，本节未另做自动化断言。 |
| ④ | **Gitee 仓库里看得到 `main` 分支与对应的提交时间** | **PASS** | 用户确认 Gitee 上可见 `main` 分支及提交时间（原话「都可以了」）；同一构建设备侧 `refs/heads/main` 与 `refs/remotes/origin/main` 同为 `a762ec94757ac37d10f092823c53c3aff5bf843c`，该提交已推送至远端。 |

> `用户实测` 列的 **PASS 仅代表用户当日实测通过**，不是本节对功能完备性的背书；
> 依据列中的设备侧读数用于佐证用户所见，不替代用户判断。

**仍然未证（不据本节宣称通过）**

- §15.19 ①–⑦、§15.20 ①–⑫ 中**除上述四项以外**的全部未回填项 —— 未证；不在本次四项确认范围内，不回填、不标 PASS。
- **Phase B（三按钮删除 / 双触发器）** —— 未证；不得视为可用。
- **配对与远程控制** —— 未接线，未证。
- **插件面板** —— lean 版本已提交，但 GUI 未验，未证。
- **R3 DSH 首页** —— 未证。

**构建与安装**

- 装机前后应用级字段：`versionCode` **1000008 → 1000009**，`updateTime` **1795335965770 → 1795339010426**
  （= **2026-11-22 17:16:50.426 +08:00**，即 2026-11-22 17:16:50 +08:00）。
- 已签名 HAP **5,458,004 B**；未签名 HAP **5,397,719 B**，SHA-256 前缀 `b00a7091…`；
  包内 `module.json` 的 `versionCode` = **1000009**（产物级证据，不只是源码）。
- `ets/modules.abc` **3,094,992 B**，SHA-256 前缀 `b9b4693a…`，相对 1000008 **+3,784 B**。
- 构建日志 `apps/arkui-schedule/.build-logs/build-20261122-171306.log`：**42/42 executed**，
  `CompileArkTS` **1 min 8 s 93 ms** EXECUTED，`BUILD SUCCESSFUL in 1 min 28 s 530 ms`；
  控制台尾 `✓ 产物验收通过`、`[overlay] applied=false`（这两行只在控制台出现，不进入 `.build-logs`）。

**空仓库 bootstrap 证据（本次里程碑）**

- 冷启动 → `git_sync_status = {"v":1,"kind":"synced","at":"17:17","reason":""}`。
- 本地 `refs/heads/main` == `refs/remotes/origin/main` == **`a762ec94757ac37d10f092823c53c3aff5bf843c`**
  —— 即空仓库首跑真的建了 `main` 并推送到远端，与 §15.20 中「空仓库 init 未触发 / 远端非空但无 main」的失败态不同。
- 隔离目录 **18 → 18**（没有新增 `.git.clone-failed-*`）—— 首跑没有走失败隔离路径。

**根因与为何前三次绿灯没抓到**

- 四次失败尝试的根因（如实陈述）：**空路径确实赢了、分支闸门也通过了**，失败发生在**首次提交之前读取 `origin/main`**：
  `bootstrapEmptyRemote` → `readDay` → `showMain` → `v2OidOf('origin/main')` → `resolveRef` 抛 `NotFound` →
  被归类为 `no-main`。即问题不在 init/clone 判定，而在读边界。
- 修复：在读边界引入 `DayReader(date, remote?)`，使 bootstrap 读取**仅本地**（`syncCycle.ts` 中 `readDay(date,false)`）；
  并新增 `probeRemoteRefs` 过滤，**不把** `HEAD` / `EOF` / 非 `refs/**` / 零 oid 条目计入远端引用。
- 为何前三次 Node 绿灯没抓到：它们的 fake 对缺失的 `origin/main` **返回 `''`** 而不是**抛错**；
  真实 bridge 是**抛错**的，于是假实现掩盖了真实路径上的 `NotFound`。

**状态行诚实性（同一构建）**

- 全量状态行收敛为**单一渲染器** `model/syncStatusLine.ts`（5 态 union，`statusStateOf` 优先级
  `unconfigured > blocked > latest > never`），页面侧 composer 已移除 —— 陈旧成功文案**从构造上不可能**再出现。
- 旧文案「已同步 · 19:47」实为 **2026-11-21 持久化下来的 `lastSyncAt`** 被当作当前值显示，**不是时区缺陷**。

**闪退修复（在 1000008 已修）**

- 设置页闪退：`readdir` 在页面构建期抛 **`13900018 ENOTDIR`**。
- 修复：与调用方无关的守卫 `settingsBuildSafety.ts` + `fsSafetyLog.ets`，并把 bridge 契约改为
  **以 ENOENT 拒绝（reject）**，而不是 resolving 一个空列表。

**两处诚实声明**

1. **构建溯源**：`1000009` 的 HAP 来自一棵**已包含（当时尚未提交的）Phase A 变更**的树；git 里的
   `versionCode` diff 读作 **1000007 → 1000009**，因为 **1000008 的 bump 从未提交**（1000008 是构建并装机了的）。
   请勿据此把 registry 误读为跳号或缺失 1000008。
2. **证据粒度**：HAP / abc 哈希是**与并行 lane 共享的树级产物**，不能单独归功于本模块；
   按模块的证据是**源码 diff 加 abc 名称命中**（`[sync-trigger] pull` 命中 1 次，
   `syncStatusLine` / `statusStateOf` / `syncStatusText` / `DayReader` / `readDay` 均在）。

### 15.22 远程页与同步的活体验收：1000014 —— 平板首次真正推送到远端、平板 TypeError 根因、电脑侧 GUI 代理（2026-11-23～24，Lead 亲测；append-only，不改写 §15.1–§15.21）

本节只记 Lead 亲手在真机 / 活体仓库上跑出来的东西；凡未经设备或活体观测的，一律在「未验」里列明。

#### A. 装机（1000014）与构建证据

- 构建：`apps/arkui-schedule/.build-logs/build-20261123-212449.log` —— `CompileArkTS` **EXECUTED** 1 min 6 s 337 ms、该任务 `UP-TO-DATE` **0** 条、`BUILD SUCCESSFUL in 1 min 45 s 828 ms`；控制台 `✓ 产物验收通过`，`[overlay] applied=false`。
- 签名：`dist-harmony/arkui-schedule-harmony-debug-signed.hap` **2,484,433 B** / SHA256 `EA58DFEC…A62B94B`（v1 泄漏密钥，`-AllowLegacyV1Key`，仅本地复现，**never ship**）。
- 安装：`hdc -t <serial> install -r …` → `install bundle successfully`；首次为 USB `6MFBB25C27205131`，其后切到无线 `192.168.1.11:33023`。
- **装机内容证明**：`bm dump` 给的 `codePath` 在 shell 下 **permission denied**，无法 recv 比对；改从**签名 HAP 内部**取 `ets/modules.abc` **1,830,164 B** / SHA256 `B0312622…AD44358`，与 grant-parity 构建的参考产物**逐字节一致**，故安装的确实是 HEAD 源码编译结果。`bm dump` 的 `versionCode` 恒为 0/空，**不能**作为装机证据（与其后 `1000013/1000014` 的基线提交一致）。

#### B. 平板三个界面缺陷的设备断言（全部 `uitest dumpLayout`，非读图主观判断）

| 断言 | 修复前 | 修复后 |
| --- | --- | --- |
| 发指令按钮 | `enabled:"true"`、`clickable:"true"`、仅 `opacity:0.4` 装灰 | **`enabled:"false"`、`clickable:"false"`**，原因行仍可见 |
| dots 面板文案 | 含「指令确认闸尚未接线」（假话，闸已接） | 该串 **0 命中**，原因由 `COMMAND_WORDING` 派生 |
| 实例徽章 | 手动地址行也显示「已配对」 | 「地址不可达（未配对）」/「地址可达（未配对）」，全文「已配对」**0 命中** |

#### C. 同步真的跑通了（本仓库首次双向）

1. 修复前设备状态：`上次失败 · 20:43 · Git 操作失败：Cannot read properties of undefined (reading 'length')`；诊断行「落后远端 3 个提交｜本地改动 11 处（上传失败）」。
2. 根因（见 §15.22 D）：`git.merge({ oid })` 应为 `{ theirs }`。
3. 修复后设备状态：**「已同步 · 21:35」**，诊断行 `分支 main｜HEAD 6db5b2c｜与远端一致｜本地改动 11 处（待上传）`，全文 `Cannot read` **0 命中**、`桥诊断` **0 命中**。
4. 远端证据：`origin/main` 由 `a762ec9` 前进到 **`6db5b2c`（平板提交并推送的）**；电脑侧一度**落后 1**，即平板 → 远端这条方向**已被活体证明**。
5. 电脑侧再推一条（`7390e8f`）：手动推同一提交 **1.2 s 成功**（同一凭据、禁用凭据助手），证明令牌与用户名有效；插件那次失败属 §15.22 E 的误分类。

#### D. 平板 `Cannot read properties of undefined (reading 'length')` 的确切根因

- `rawfile/git/git-bridge.js` 的 `opV2Git('fastForward')` 调用 `git.merge({ oid: target, fastForwardOnly: true })`；isomorphic-git 1.25.3 的 `merge()` 只认 **`theirs`**，传 `oid` 时内部 `ref` 为 `undefined`，`GitRefManager.expand` 读 `ref.length` 即抛该 V8 报错（行号见 `mod-tablet-git-bridge-diagnostics` 的 §1 登记）。
- 修复：改为 `theirs`；并加 `E_BRIDGE` 边界，原始 JS 消息只进诊断行（前缀 `｜桥诊断：`），主状态行固定为中文可操作句。离线复现测试：`test/gitBridgeDiagnostics.test.mjs:145-161`（断言旧调用抛原文、新序列为绿）。

#### E. 推送失败被误报成「网络不可达」的根因

- 插件把 `DSH_GIT_SYNC_NODE` 设为 `process.execPath`；在 DSH 里它是 `DeepSeek Harness.exe`（Electron 单文件），askpass 等于去启动一个 DSH 实例，凭据读不出来 → `auth-prompt`。
- 另一层：失败分类用宽泛正则匹配「超时」文本，且首次调用要在预算内付 askpass 冷启动（实测 3.1 s），于是真实原因被写成「网络不可达或远端响应超时」。
- 已修：解释器解析（显式 → PATH 的 `node` → 应用二进制 + `ELECTRON_RUN_AS_NODE=1` → typed `E_ASKPASS_NODE_MISSING`）；结构优先分类 + push 独享 120 s 预算 + 读 8 s / 首次 20 s + askpass 预热；文案带真实预算。**另**：`gitAuthEnv` 对每个 askpass 子进程注入 `credential.helper=''` + `GCM_INTERACTIVE=Never` —— 因为本机那次「成功推送」可能仅由 Windows 凭据缓存带过，**不能**当作我们 token 路径的证据。

#### F. 远程页（B 方案）的可行性结论与已修根因

- DSH 的 Web GUI **只监听 `127.0.0.1`**（本机 `36569`），且**必须带 `dsh web` 打印的 `?token=`**：未认证请求返回 401，正文 `dsh web authentication required; reopen the URL printed by dsh web.`。裸端口转发因此**不够**。
- 令牌：每进程随机 32 字节 base64url，只在内存 `WeakMap`，仅经 `connection.authenticatedUrl()` 暴露；插件 `inject:['connection']` 即可**合法**取得（**不**读持久密钥伪造 cookie —— 那条黑路已被否）。
- 页面为何「能开不能用」：监听把 `Host` 改写为上游回环、却把平板 `Origin` 原样转发；DSH 的栅栏要求带 Origin 时 authority 与 Host 相同 ⇒ `Origin: https://<平板>` 一律 **403**，`/api` 全部 POST 与 WS 握手被拒。修法：**仅同源**（入站 Origin 的 authority == 入站 Host 的 authority）才改写，外来/缺失/不可解析一律保留让上游拒。
- 四条被否路线（详见 `docs/RESEARCH-B-dsh-gui-proxy.md` §6）：Liveshare（需自建带 OAuth/DB 的服务器 = 中继）、平板内 Typert Peer 客户端（等同重写一个协议客户端）、桌面壳的原生 `--host`（桌面版硬编码回环并自行兑换 token）、裸端口转发。

#### G. 未验（本节**不主张**已验）

- 平板实际加载电脑 DSH 页面、页内发消息收到回复、设置页可达 —— **均未观测**（需 DSH 重启加载新插件 + 平板复连）。
- 电脑侧 GUI 代理的 120 s 推送预算、空闲预算只用注入值跑过；Windows 上 `git-remote-https` 孙进程可能延迟 `SIGTERM` 结算。
- 离线推送是否真的变成「超时（预算 N ms）」文案 —— 待真机复核。
- 所有渲染像素类结论（插件面板、ArkUI 布局）仍为源码级/单测级证据。

---

### 2026-11-24 订正（**追加**；上文历史行一律不改写）

- **§15 的 P1-1 行里的 `NETWORK_TIMEOUT_MS=8000`** 是**当时**（单项预算）的口径，作为历史原样保留。
  现行预算是三个具名常量（`packages/dsh-dots/src/engine/git.ts`）：`NETWORK_TIMEOUT_MS`（读命令
  `ls-remote` / `fetch`）、`FIRST_NETWORK_TIMEOUT_MS`（本进程**首次**调用，覆盖 askpass 解释器冷启动）、
  `PUSH_TIMEOUT_MS`（push，要上传本地对象，成本随工作量增长）。当次真正用掉的数字进 `details.budgetMs`
  并写进错误正文，不再有"单一 8 秒上限"这种说法。
- 同一批还拆开了失败语义：**超时 / 网络不可达 / 凭据被拒 / 代理要鉴权 / 远端或代理 5xx / 限流 /
  404（仓库不存在或看不到）** 是**不同结果**，各有独立中文原因与下一步；"超时"不再冒充"网络不可达"，
  "凭据被拒"也不再冒充"网络不可达"。见 `docs/MODULES.md` §6 的 `mod-plugin-push-auth-vs-network`
  与 `mod-plugin-push-classify-hardening` 两行，以及 `docs/REVIEW-b11b-batch.md` §5。
- 本订正**只追加**，不改写上文任何一句当时观测。

#### H. 2026-11-25 追记：推送 403 的真因在我们自己的 askpass shim（已修并活体验证）

昨天 A–G 记录时把「推送失败」归结为分类问题与凭据缓存。今天在 DSH 重启后做活体验收，把**真因**定位到我们生成的 `askpass.cmd`：

1. **令牌本身没问题**：Gitee API `/user` 返回 `ding_haoran`，`/repos/ding_haoran/dsh-dots-test` 返回 `private=true, permission.push=true`；把同一令牌**内联进 URL** 真推两次都成功（`7390e8f`、`ec1ccd8..694c10e`）。
2. **走 askpass 就 403**：`remote: [session-…] The token username invalid`。
3. **机制**：`askpass.cmd` 的 node 行缺 `%*`（`"%DSH_GIT_SYNC_NODE%" "%~dp0askpass.mjs"`），`askpass.mjs` 收不到 git 的提示文本，退化成「全局计数器」判断（`count===0 ? 用户名 : 令牌`），而计数器从不按 git 调用重置 —— 一次周期里 fetch 先用掉第 1 次调用，push 的**用户名**提示便拿到**令牌**，Gitee 判 `username=<token>` ⇒ 403。这正是「fetch 成功、push 必 403」。
4. **第二个缺陷**：`rem` 注释里的 `& | < >` 与**中文**共同作用 —— 生产形状无 console（`execFile` + `windowsHide`）时 cmd 按 OEM 代码页（本机 CP936）把 UTF-8 注释当 DBCS 读，某行末尾落在悬空字节上就吃掉行尾、从下一行中间续读并把后半截当命令执行，于是每次调用都往 stderr 刷 `'<乱码尾巴>' 不是内部或外部命令`（有 console 时同一文件干净，`chcp 437` 干净而 `936/65001` 脏）。
5. **修法**：`77cd7a8` 转发 `%*` + 兜底计数按 git 调用重置（并记录 `{ppid,at,count}`；实测 Git for Windows 每次 askpass 都新起 `cmd.exe`，纯 ppid 键控会把两次都答成用户名）；`f6386f2` 把生成物改成 **7-bit ASCII**（中文理由搬到 TS 注释），凭证路径逐字节未变。
6. **活体验证（本节最硬的证据）**：用修复后的代码跑当初失败的那条序列 —— `git fetch origin` OK 824 ms → `git push origin HEAD:main` OK 703 ms（`Everything up-to-date`），**stderr 中「不是内部或外部命令」出现 0 次**，两条积压提交推上去，`origin/main...HEAD = 0/0`。
7. **如实记录的缺口**：lane 给的「奇数非 ASCII 字节必触发」奇偶规则独立复现不出来，故不主张其为机制；`%TEMP%` 残留 25 个历史 askpass 目录（`dispose()` 只清自己那个）未修；「每次调用几次碎片」本机 2 次 vs lane 3 次，取决于哪条注释落在悬空字节上。
8. **仍未验**：运行中的 DSH 进程是否仍持有旧 shim（修复在下次插件加载后生效）；真实代理链路与真实 407；平板侧 §2.6/§2.7 的 15 条断言。

#### I. 2026-11-26 19:18 真机：同步闭环第一次完整跑通（插件写入 → 提交 → 推 → 平板自动同步可见）

**证据**（截图 `.tmp/sync-proof.jpeg`，1600×2560，`snapshot_display` 抓取；文本 dump 同批）：
- 平板 `日程` 页顶部显示 **「已同步 · 19:18」**。
- 2026-11-25 那天显示 **4 条**记录，其中最新一条是 **「验收：插件自身写入并推送成功（可删除）」 2026-11-25 21:13** —— 正是昨晚 `schedule_add` 返回「提交 `28e4e8d` / 推送：已推送」的那条；另外三条（`19:59`、`20:02` 两条）也在。
- 平板**没有做任何手动同步动作**：冷启动后自动同步完成。

**这条链的完整含义**：桌面插件写入 → 本地提交 → 推到 Gitee → 平板自动拉取并显示。用户要求的「像华为云/百度云一样，只给仓库地址+令牌，其余无感」在**同步**这条主线上成立，不再是断言。

**同批发现的两个真机缺陷（已派修，未修完前保持 `unverified`）**：
1. **冷启动桥接竞态**：某次冷启动后设置页「同步仓库」永久停在「读取中…」，同一进程日志有 **8 条** `C04500/…/webview: FindObject: Unknown object: objectId = 10737418`（UI 在 WebView 的 git 桥注册前就调用它）。**再冷启动一次即恢复**（该类错误 0 条，同步 19:18 成功）—— 是竞态而非永久损坏，但用户会随机遇到「永远读取中」的死界面。
2. 同一次异常启动里「远程实例」显示 **0 个实例**（实际存在 2 个）：读失败被渲染成「空」，会把用户骗去重新配对。
派出的模块要求：桥就绪信号（不是定时器）+ 每次调用有界超时与可见中文失败态 + 可重试且不需重启 App + 「读不到 ≠ 空」。

**仍未验**：远程页（需一次 DSH 重启，今天最后 7 个插件提交才会生效：`litter=26`、监听仍绑 `192.168.137.1` 即为证据）；§2.6 七条与 §2.7 八条中除「插件自推 + 平板可见」之外的其余条目。

#### J. 2026-11-26 20:32 真机：远程页第一次显示电脑自己的 DSH 页面（B 方案的主线成立）

**证据**（截图 `.tmp/remote-page.jpeg`；同批文本 dump）：

- 平板上渲染的是**桌面 DSH 的插件页**：`插件` / `安装、启用和配置插件` / `内置插件配置`（子智能体、网页搜索与获取、Agent 循环、终端）/ `添加插件`。页面由侧栏「插件」进入，说明 **SPA 路由是活的**，不是静态壳。
- 顶部如实三行：`传输分类：局域网`、`已比对叶证书指纹与配对记录一致`、以及限定语 **「预检校验的那张叶证书属于先前的连接，WebView 的握手是另一次独立连接；若有人能在两次连接之间更换证书，这里不会发现。」**
- 底部是我们自己的「发指令到这台电脑 / 目标：desktop-pvrp3qs / 工具：session.prompt / 确认发送」通道，与 DSH 页面**并存**（不是取代）。

**前置条件（同一批次全部实测）**：
1. 监听绑 **`192.168.1.5:44996`**（此前是 `192.168.137.1`，平板路由不到）——`ffe708d` 的选路修复生效；
2. `remote.json` 写入 **`autoStart=true`**（意图位；手动点一次后落盘，下次重启应自动恢复）；
3. 临时目录 **26 → 1**（唯一留下的是 1 分钟内新进程自己在用的那个）——`283a128` 的清扫在生产路径上跑过；
4. 平板旧实例（`192.168.137.1`、4 天前指纹）**不会自动迁移**：删除后重新扫码，新实例为 `https://192.168.1.5:44996`、状态 `可达 · 刚刚`、指纹已固定；
5. 不带令牌请求 `https://192.168.1.5:44996/` 返回 **DSH 自己的中文页** `<title>需要访问令牌</title>`（HTTP 401），证明「监听 → 插件代理 → DSH GUI」转发链通。

**如实未验**：
- **「设置」页没有单独点开**（同优先级路由已可用：插件页可渲染，说明同一 SPA 的路由器在工作，但设置页本身未截图）；
- **发消息往返没做**：在远程页发一条会在电脑上真的新建会话并消耗额度，等用户明确同意再做；
- 「重启后自动恢复监听」要等**下一次** DSH 重启才成立（意图位本轮才第一次写入）。

#### K. 2026-11-26 21:38–21:45 新构建装到平板后的复测（含 Lead 的一处判断更正）

**装的是什么**：`apps/arkui-schedule/dist-harmony/arkui-schedule-harmony-debug-signed.hap`（5,830,382 B，SHA256 `71D21489…`），签名用 **遗留 v1 键**（`-AllowLegacyV1Key`，仅本机测试，绝不发布）；`hdc install -r` 返回 `install bundle successfully`，覆盖安装后冷启动。内含 `6e92960`（桥接就绪）与 `855def7`（纯远程页）。

**用户亲自确认（最强的一条证据）**：「**局域网控制实测是可以的**」—— 不是我的断言，是用户在真机上的实际使用。

**我复测到的**：
1. **远程页已纯净**（截图 `.tmp/pure-page.jpeg`）：整屏是电脑上的 DSH 会话（`测试多子代理协作机制`、`13 个子智能体`、`2 个后台任务`、`对话/轨迹`、DSH 自己的输入框与底栏），我们只剩左边缘三个无文字浮标 `‹`/`↻`/`ⓘ`。`发指令到这台电脑`、`确认发送`、`传输分类`、`已比对叶证书指纹` 命中数**全为 0**；唯一命中 `浏览器实时视图` 的 2 处是 **DSH 页面自身**一个 `opacity:0` 的隐藏按钮（不在我们源码里，grep 全库 0 命中），不是我们的 chrome。
2. **实例列表正常**：`https://192.168.1.5:44996`、`可达`、`已配对（地址可达，尚未校验证书）`、指纹已固定。
3. **同步仍在工作**：子页 `已同步 · 21:36`，诊断 `HEAD 6d5f1ab｜与远端一致｜本地改动 12 处｜冲突 0`。
4. **缺陷仍在（新构建复现）**：设置页外层两行**永远停在「读取中…」**（等 13 s + 再等 30 s 均不退化、也不出 typed 失败态），而同一入口的子页正常 —— 即「汇总行与子页是两套读路径」。

**Lead 的判断更正（写进档案）**：我先前以「今晚没装过新 HAP」为依据否定「症状 B（汇总行与子页两套路径）」的存在。该依据当时成立，但**结论是错的** —— 修复装进设备后症状仍在，B 成立。已派 `mod-app-settings-summary-resolve`，验收标准：汇总行走**同一套**就绪状态机（结构性证明，不许再加定时器）、失败出 typed 文案 +「轻点本行重试」且**不需重启 App**、并加一条能抓住「一个能用一个卡死」的测试。

**仍未验**：「重启 DSH 后自动恢复监听」（`autoStart=true` 已写入，需下一次重启才成立）；设置页三态与「读不到 ≠ 空」的失败分支（本轮只见到健康路径）。

#### L. 2026-11-26 23:12 «构建会弄脏仓库» 已修并**独立实测**：干净克隆构建后 `git status` 为 0

**根因**（不是「overlay 不还原」，我先前那个判断是错的，错在我于**构建进行中**取了 `git status`）：仓库**跟踪着 6 个 hvigor 的 ohosTest 中间产物** `apps/arkui-schedule/entry/.test/default/intermediates/src/ohosTest/**`，而 `:entry:clean`/测试构建**每次都会删掉并重写**它们 —— 所以任何人干净克隆构建一次，`git status` 就固定多出 6 条 `D`。

**修法**（`b4a7e5b`）：
1. `git rm -r --cached apps/arkui-schedule/entry/.test` 并在根 `.gitignore` 加 `apps/arkui-schedule/entry/.test/`（**解除跟踪这步由 Lead 补做**：只加 ignore 不改索引，构建后照样 6 条 `D`）；
2. 五个 overlay 派生物（`handwriting/*`、`ocr/*`、`pages/Handwriting.ets`、`services/rc3GateHarness.ets`）入 ignore，并与 `overlay.mjs` 导出的 `GENERATED_PATHS` **逐条对齐**（守卫强制）；**产品源码仍在 `entry/src/harmony/**`（7 个文件入库）**，故不会丢产品；
3. `overlay.mjs` 加固：备份改**原子写**（`<backup>.tmp` → rename，进程被杀不留半个备份）；`restore` 按 manifest 逐字节还原并能清残留；manifest 丢失时 `status` 仍报 `applied=true` / `orphans=5`，**拒绝假装干净**。

**独立证明（Lead 亲跑，不是引用车道）**：
```
clone HEAD b4a7e5b → tracked under entry/.test = 0（原为 6）
clone 初始 git status = 干净
在 clone 内跑 tools/build-harmony.ps1 → BUILD SUCCESSFUL / CompileArkTS finished
构建后 git status --porcelain = 0 行          ← 关键结论
```
捕获：`.tmp/gates-lead-hygiene-clone-buildlog.out`（111,564 B）、`.tmp/gates-lead-hygiene-clone-status.out`（44 B）。车道守卫 `overlayHygiene.test.mjs` **7/7**（`.tmp/gates-oh-guard.out`，1,152 B），覆盖 apply→status→restore 逐字节、**apply 后硬杀**、**拷贝中被 TerminateProcess**、manifest 被删、以及「每条生成路径都已入库或被忽略」。

**仍未验**：平板端无设备（无线调试已断），所有设备相关结论维持 `unverified`。

#### M. 2026-11-27 20:16–20:22 装新构建后的四项真机复测：**A/B/C 全部通过，D 未做**

平板解锁后，用 21:36 之后重新构建并签名的包（`SHA256 7AF0AAB0…`，含 `762cf44` 设置三态、`2fedafa` 图标轨、`68eb7c2` 待上传）逐项复测。

**A. 远程页图标轨（`2fedafa`）—— 通过**（截图 `.tmp/rail.jpeg`）
- 三个浮标 `‹`/`↻`/`ⓘ` 落在**独立的左侧轨道**里，页面正文从其右侧开始，**没有任何文字被压住**；
- DSH 页面按窄了约 52vp 的宽度**重排**（不是被裁）：标题栏、`对话/轨迹` 标签、消息气泡、底部输入框均完整；
- 四个禁词命中数：`发指令到这台电脑` 0、`确认发送` 0、`传输分类` 0、`已比对叶证书指纹` 0；`浏览器实时视图` 的 2 处仍是 **DSH 页面自身**那个 `opacity:0` 的隐藏按钮（全库 grep 0 命中，与我们无关）。

**B. 设置四行三态（`762cf44`）—— 通过**（截图 `.tmp/settings.jpeg`）
- 四行全部给出真实值，**不再永久「读取中…」**：`同步仓库 → gitee.com · 已同步 · 20:21`、`远程实例 → 2 个实例`、`数据导入导出 → 未导出`、`API 配置 → OpenCode Go · DeepSeek V4.1 Flash`；
- 这正是 `@Builder` 按值传参不随 `@State` 重建那个根因被修掉后的表现（修复前这两行永远是「读取中…」）。

**C. 「待上传」修复：平板写的记录真的上了云（`68eb7c2`）—— 通过（今晚最实质的一条）**
1. 平板「日程 → 新建」输入标题 `device-verify-upload`（误触多出一个 `%`，无妨）→ 保存；
2. 平板立即显示 「当日全部日程 **1 条**（v2 时间线，自动同步）」+「**已同步 · 20:21**」；
3. 电脑侧 `git fetch` 后读**远端**：`origin/main` = `9804734`，`git show origin/main:timeline/2026-11-27/records.json` **含 `device-verify-upload`** —— 记录确实到了 Gitee，不是「本地以为推了」。

**D. 监听失败通道（`193f420`）—— 未做，如实记**：该项需要在面板里制造一次**监听级**失败（例如移走 TLS 材料或占用 44996），需要 GUI 操作或破坏性步骤，本轮未执行；仍标 `unverified`。插件侧该模块的门槛只有单测（`listener-failure-channel.test.mjs` LF-1/2/3），无真机证据。

**仍未验**：横竖屏旋转后轨道重定位与首帧可见性、诊断浮层（点 `ⓘ`/长按 `↻`）的实际布局、以及 `D` 项。

#### N. 2026-11-27 20:48 DSH 重启：**自动恢复监听成立**（`autoStart` 首次被真实重启验证）

- 现象：DSH 在 **20:48:39** 以新进程启动（GUI 端口变为 `47705`，pid `58584`），**没有任何人点「开始接受连接」**，而 `Get-NetTCPConnection` 显示 `192.168.1.5:44996` **已在监听**；
- `remote.json`：`autoStart=true`、`enabled=true`、`lanAddress` 仍为旧值 `192.168.137.1`（按既有规则被忽略，实际绑 `192.168.1.5`）；
- 也就是说 `473bf13`（意图位）与 `ffe708d`（按默认路由选地址）在**真实重启**这条路径上一起成立 —— 这正是用户反复抱怨的那件事（「每次重启 DSH 都要重新点一次」）被修掉。

**顺带查清一个我先前担心的点（结论：不是问题，有证据）**：我担心「DSH 重启后令牌轮换，平板存的旧令牌会失效、必须重扫二维码」。核实结果：**平板 URL 里的 `token` 是插件自己的长期配对令牌，不是 DSH 的进程级令牌** —— 把 `~/.dsh/dots/remote-token.json` 的 `token` 与之前从平板 dump 里看到的 URL 令牌做**逐字符比较**，结果为**相等**（43 字符）。因此设计是「插件用自有令牌认客户端，再按请求注入/刷新上游身份」（`listener.ts` 有 `authorize` 钩子与可刷新上游头，注释明确写着 DSH 会话 cookie 会过期、需要可刷新），**重启不需要重扫**。
- 未验：本轮平板恰好掉线（`hdc list targets` 空），所以「重启后平板直接打开仍可用」这一步**没有**在设备上复现；结论仅建立在「令牌边界 + authorize 设计」上，按纪律标 `unverified`。

#### O. 2026-11-27 20:59 DSH 重启后平板**无需重扫**即可继续用（补上 N 的 `unverified`）

- 平板现在打开那条 22 小时前配对的实例（`https://192.168.1.5:44996`、指纹已固定）→ **直接进入 DSH 会话**，页面是「轨迹」视图，能看到真实的工具调用行（`pwd`／`sh`／`write` 等）与轮次热力条；不是鉴权页、也不是我们那条中文错误页（截图 `.tmp/after-restart.jpeg`）。
- 这说明 DSH 在 **20:48:39** 换成新进程（令牌已轮换）之后，**平板用原配对直接可用**：与 N 的结论一致 —— 平板 URL 里的 token 是**插件自有的长期令牌**，上游身份由插件按请求刷新，所以重启不需要重新扫码。
- 判定：`autoStart`（自动恢复监听）与「重启后免重扫」两条**都在真实重启路径上通过**。
- 仍未验：**D 监听失败通道**（需要在面板里制造一次监听级失败：先「停止接受连接」再占用 44996 后点启动，或临时移走 TLS 材料）。这一步要 GUI 操作或破坏性动作，未执行，保持 `unverified`。

### 15.23 b32 真机验收（2026-12-01）：当前树构建 / 签名 / 装机 + 同步状态行 / 云端对话·dots 空态 / 媒体占位

> 只追加，不改写 §15.1–§15.22。三条车道：`lane1`（构建 / 签名 / 装机）、`lane-a`（a 同步状态行）、`lane-bc`（b/c 空态与媒体），路由 `dsh-opencode-go/deepseek-v4.1-flash/high`。所有中文均从 UTF-8 的 dump/parsed 文件用 `read` 读出，未经 PowerShell 控制台转述。

#### 15.23.1 环境与结论

| 项 | 值 | 证据 |
| --- | --- | --- |
| 设备 | hdc 目标 `192.168.1.11:33023`（网络地址目标，无线调试） | `.tmp/b32/lane-a/REPORT.md`、`.tmp/b32/lane-bc/REPORT.md` |
| 屏幕 | 1600×2560 竖屏（root 节点 `bounds="[0,0][1600,2560]"`） | `.tmp/b32/lane1/b32-layout.json`、`.tmp/b32/lane-a/b32a-boot-3.json` |
| 应用 | `com.itwill.schedule`，`abilityName=EntryAbility`，`pagePath=pages/Home` / `pages/Settings` / `pages/SettingsSync` | 同上各 dump |
| 仓库 | HEAD `3a77a55`（2026-12-01 07:20:55 +0800，`[mod-doc-review-b31]`）；工作树构建前后均干净 | `git log -1`；`.tmp/b32/lane1/git-status-after-build.out`（0 B） |
| 锁屏 | 全程 App 前台，dump 里没有锁屏 / 密码界面；锁屏状态本身未单独记录 | dump 序列 |

| 项 | 判定 | 一句话 |
| --- | --- | --- |
| a 同步状态行（b24 `0c1bbc8`） | **前半 PASS / 后半 `unverified`** | 首帧是「上次同步 12-01 19:12」这类时间戳形，从不是「已同步」；失败形在本构建上不可达（被仓库可见性门禁挡在保存之前） |
| b 云端对话 / dots 空态（b24 `5d6fdd8` + b30） | **PASS** | 两个面板的标题与正文与源码字面量逐字相等，旧措辞全 0 命中 |
| c 媒体占位（b30 `c783732`） | **`unverified`** | 设备上没有任何带媒体的记录，占位的前置条件无法由产品自身产生 |

#### 15.23.2 构建 / 签名 / 装机（含证明）

**构建**（日志 `apps/arkui-schedule/.build-logs/build-20261201-185324.log`，104,251 B，mtime 19:07:01）：

- `Finished :entry:default@CompileArkTS... after 5 min 16 s 509 ms` —— 是 **EXECUTED**，不是 UP-TO-DATE（`CompileArkTS_UPTO_DATE_COUNT=0`）；
- `BUILD SUCCESSFUL in 10 min 2 s 465 ms`；`42 tasks in total: 40 executed, 2 up-to-date`；
- 大写 `ERROR` 命中 **0**（`build-log-errorcheck.txt`：`=== case-SENSITIVE \bERROR\b (uppercase only) === COUNT=0`）；大小写不敏感只有 1 条，是 daemon 的 `WARN: ... This should be an error while initializing hvigor daemon.`；另有 2 行 `hvigor build failed`，来自包装器在子进程被杀后的收尾（见下方偏差 (iii)），不是编译报错；
- `node tools/verify-hap.mjs` → `✓ 产物验收通过`（`6060965 B，16 个条目，模式 harmony`）；
- 构建后覆盖层 `applied=false` / `orphans=0`，`git status` 空（`overlay-after-build.out`、`git-status-after-build.out`）。

| 产物 | 字节 | SHA256 | mtime |
| --- | --- | --- | --- |
| 未签名 `apps/arkui-schedule/entry/build/default/outputs/default/entry-default-unsigned.hap` | 6,060,965 | `73048BF31F74C19E8E6A84D6C74649D7E7A3A8A5C473DDD5CAFB968BD95FCAA9` | 2026-12-01 19:04:53 |
| 已签名 `apps/arkui-schedule/dist-harmony/arkui-schedule-harmony-debug-signed.hap` | 6,125,636 | `6766E79BFBB4917A06BF9D58E8F1A240EB8C0493959838A55126F664A6FDFAA6` | 2026-12-01 19:07:35 |

**签名**（`sign-console.out`）：`hap-sign-tool`（DevEco SDK `toolchains/lib/hap-sign-tool.jar` + JDK17）用 `signing/itwill-debug.p12`（alias `debugkey`）、`signing/itwill-debug.cer`、`signing/itwill-debug.p7b`，profile type `debug`；输出 `Sign Hap success!` 与 `verify-app success`（`Verify success`，`Digest verify result: true, DigestAlgorithm: SHA-256`）。

- 用的是**遗留 v1 调试密钥**（`-AllowLegacyV1Key`），工具自己打警告：`using LEAKED v1 signing key (compromised private key) - reproduce-only, never ship or publish with this key`；v2 的 `.cer` / `.p7b` 仍缺，本批没有补。
- 口令运行时从 `signing/README.md` 取到 `$env:SIGN_PASS`，任何输出里都没有口令字样（控制台只有 `Try to load it with given passwd`）。
- 签名产物先落在 `entry/build/.../entry-default-unsigned-signed.hap`，再交付为 `dist-harmony/arkui-schedule-harmony-debug-signed.hap`（6,125,636 B，同一 SHA256）。

**装机**：`hdc -t 192.168.1.11:33023 install -r "<signed>"` → `install bundle successfully`（`install.out`）。证明来自 `bm dump -n com.itwill.schedule` 前后对比（`bm-before.txt` / `bm-after.txt`）：

| 字段 | 装前 | 装后 |
| --- | --- | --- |
| `versionCode` | 1000014 | 1000014（**未变**） |
| `firstInstallTime` | 1794719972407 | 1794719972407 |
| `installTime` | 1794720327159 | 1794720327159 |
| `updateTime` | 1795854100001（2026-11-28 16:21:40） | **1796123270063（2026-12-01 19:07:50）** |

设备时间 `date` = `Tue Dec  1 19:07:57 CST 2026`（`device-date-after.txt`），比 `updateTime` 晚 7 s，落在同一次装机里。因此 **`versionCode` 不能区分构建**（`AppScope/app.json5` 仍是 `1000014`，本批没 bump），判别依据只能是 `updateTime` 加上 HAP 的 mtime / SHA256。

**三处 harness 偏差（照实记）**：

1. 包装脚本需要进程级 `-ExecutionPolicy Bypass` —— PS 5.1 把仓库脚本当未签名脚本拒跑；
2. 18:33 的第一次构建报 `UP-TO-DATE …CompileArkTS` 且没有产出新 HAP（自 b31 构建后源码未变）；删掉被 gitignore 的 `entry\build` 重编，才拿到真正的编译；
3. hvigor 以 **no-daemon** 跑（日志里 `Failed to start hvigor daemon. The build will be started in no-daemon mode.`），在 `BUILD SUCCESSFUL` **之后**没有自行退出，包装器最后打印 `overlay(finally): applied=false（已断言）` 与 `Exit code: 1`。`build-console-r2.out` 里**没有**任何 timeout / kill 行，只有到 19:07:02 的轮询行、上面那条 overlay 断言和这个 `Exit code: 1`；因为日志已经写着 `BUILD SUCCESSFUL`，这个 1 **与编译无关**，但那个 no-daemon 子进程**为什么没有自己退出，本批没有查明**（它复现了两次：18:33 那次与 19:07 这次）。构建成功的依据仍是日志三行 + `verify-hap` 通过 + 新 HAP 的 mtime。

#### 15.23.3 a. 同步状态行（b24 `0c1bbc8`）—— 前半 PASS，后半 `unverified`

**首帧（两次独立启动）读到的都是时间戳形，从不是「已同步」**：

- `上次同步 12-01 19:12`，bounds `[608,669][1562,716]`（`b32a-boot-2a` / `b32a-boot-2b` 的 `.txt`+`.json`，dump mtime 19:13:35 / 19:13:36，两次都是这一句）；
- `上次同步 12-01 19:13`，同 bounds（`b32a-boot-3.txt/.json` + `b32a-boot-3.png`，dump mtime 19:14:06）。

口径说明：当前 shell 冷启动落在 **dots** 段，而这条行归 日程 pane，所以要先点一下「日程」；上面两帧都是在**同一次启动**里先点「日程」、再 dump 得到的（时间以上面各 dump 文件的 mtime 为准）。第一次尝试（`b32a-boot-1`，dump mtime 19:12:14）只有 dots 段，根本没有这条行。**从点击到 dump 的确切间隔只是操作者的估计，没有任何 artefact 测量过**（早前报告里写的 +1.4 s / +2.8 s / +3.4 s / +1.6 s 是估计值，其中一个还与 `b32a-boot-1.json` 的 mtime 对不上，本表不再采用）。

**落定态**：冷启动周期结束后是 `已同步 · 19:14`（`b32a-settled-3.txt/.json/.png`，同 bounds）—— 这是 b24 允许的**进程内活成功**形。

**失败注入：BLOCKED**（被应用自己的可见性门禁挡在保存之前）。两次拒绝，逐字：

1. 仓库地址 `https://127.0.0.1:1/b32-probe.git` → 「不支持自动校验该仓库的可见性。请改用 Gitee 或 GitHub 的私有仓库；本应用不会把无法校验的仓库当作私有」（顶部横幅 `[133,208]` + 行内 `[57,1510]`，`b32a-save3a.txt/.json/.png`）；
2. Gitee 主机 + 不存在的路径 `https://gitee.com/ding_haoran/b32-probe-does-not-exist.git` → 「仓库不存在：请检查地址（owner/repo）后重试」（`b32a-gsave-a.txt/.json/.png`）。

**没有写入任何同步配置（有证据）**：重开页面仓库地址仍是 `https://gitee.com/ding_haoran/dsh-dots-test.git`（`b32a-reopen3.txt`）；设置根行仍是 `gitee.com · 上次同步 12-01 19:14`（`b32a-root2.txt`）。访问令牌字段全程只渲染掩码 `********************************`，没有任何写入（掩码不变 ⇒ 未被覆盖）；字段里**真正的值从未被读取**，关于凭据处理本批不作更多断言。

因此真机上「上次失败 · HH:MM」（持久化）与「失败：<reason>」（活体）两种形**未观测**，`unverified`；brief 引的「同步未完成：…」在本构建上**不可能出现** —— `grep` `apps/arkui-schedule/entry/src` 命中 0（本批复核仍为 0）。

#### 15.23.4 b. 云端对话 / dots 空态（b24 `5d6fdd8` + b30）—— PASS

| 面板 | 标题（逐字） | 正文（逐字） | bounds | 证据 |
| --- | --- | --- | --- | --- |
| dots | 「还没有 dots 对话」 | 「先在设置里配置仓库；dots 会话要在电脑上以 Dots 模式新建，之后随同步出现在这里；本页显示上次读取到的同步结果。」 | 标题 `[646,1338][1524,1395]`、正文 `[646,1414][1524,1555]` | `b32bc-02-dots.png` / `.json` / `.txt` |
| 云端对话 | 「还没有云端对话」 | 「先在设置里配置仓库；云端会话要在电脑上以 Chat 模式新建，之后随同步出现在这里；本页显示上次读取到的同步结果。」 | 标题 `[646,1225][1524,1282]`、正文 `[646,1301][1524,1442]` | `b32bc-03-cloud.png` / `.json` / `.txt` |

- 标题与正文都和源码字面量**字符串相等**（各 1 个节点命中；`b32bc-scan-oldwording.txt` 的 `exact=1`）。
- 两段正文都以「本页显示上次读取到的同步结果。」结尾：末字符 `。`（U+3002），前一个标点是 `；`（U+FF1B）；dots 正文 60 字、云端 57 字。
- 两段正文都点明在电脑上新建：dots 含 `以 Dots 模式新建`，云端含 `以 Chat 模式新建`。

旧措辞扫描（两个 dump 的**每一个**文本节点；dots 24 个、云端 21 个）：

| needle | dots | 云端 |
| --- | --- | --- |
| 「自动出现」 | 0 | 0 |
| 「接管」 | 0 | 0 |
| 「回到本页即可看到」 | 0 | 0 |
| 「可查看实例并对会话发指令」 | 0 | 0 |
| 「本页只读查看」 | 0 | 0 |

dots 面板上的 2 处 `发指令` 是**另一个控件**，不是被删掉的那句：`发指令（请先选择一个已配对的实例）`（`[958,957][1562,1052]`，`enabled=false`，禁用态）与副标题 `dots 只读查看会话，暂不能发指令。`（`[608,1083][1562,1130]`，只读权限说明）。

#### 15.23.5 c. 媒体占位（b30 `c783732`）—— `unverified`

路径：日程 → 「未完成」→ 「未完成 19 条（v2 时间线，自动同步）」（`b32bc-06-incomplete.txt/.png`）→ 逐条打开 8 条记录（dump → 点标题行 → 详情 dump → `keyEvent Back`）。

**8 条详情页里没有一条出现 `媒体（N 项）` 条，也没有任何节点包含 `媒体` 二字**（连 `媒体待迁移` 都不可能被渲染）：

| # | 记录标题 | 媒体条 | 占位 |
| --- | --- | --- | --- |
| 1 | 测试 | 无 | 无 |
| 2 | 测试 | 无 | 无 |
| 3 | 测试 | 无 | 无 |
| 4 | 测试 | 无 | 无 |
| 5 | 测试 | 无 | 无 |
| 6 | 自测：插件 v2 同步验证（可删除） | 无 | 无 |
| 7 | 自测2：推送与三方对齐（可删除） | 无 | 无 |
| 8 | DSH Git 双端同步验收 | 无 | 无 |

（明细 `b32bc-media-survey.txt`，单条 dump `b32bc-d1..d8.json/.txt`；每条 `mediaStripNodes=0`、`placeholderNodes=0`、`anyNodeContainingMedia=0`。）

**原因**：媒体条只在记录**带媒体**时才渲染（`components/RecordDetailView.ets:583` 的 `if (this.attachments.length > 0)`），而设备上每条记录都是 `media: []` —— 共享仓库的克隆 `C:\Users\GWL\.dsh\dots\repos\83b24a6a05769119\git-repo`（HEAD `1774be5`，`main...origin/main`，工作树干净）里 6 个 `timeline/<date>/records.json` 共 **19 条记录，全部 `"media": []`**（带媒体引用的 0 条），且 `timeline/**/media/` 目录 **0 个**。所以「记录有媒体、字节缺失」这个前置**无法由产品自身的 UI 产生**（b30 之后的写入器总把字节写下去）；要造出来只能往已同步的仓库里塞假数据 —— 超出本批范围，也违反「不伪造数据」的纪律，未做。

因此「媒体待迁移」占位与点击后的 toast 都是**设备未观测**，`unverified`；当前只有源码契约：`model/mediaView.ts:19`（`MEDIA_PLACEHOLDER` = `媒体待迁移`）、`:31` / `:34` / `:37`（三种原因行）、`:84-86`（拼接 `媒体待迁移：<原因>`），以及 `RecordDetailView.ets:435-456`（占位方块的 `onClick` → `promptAction.showToast`）。

#### 15.23.6 本批未验证 / 边界

- 同步状态行的**失败形**（持久化 `上次失败 · HH:MM`、活体 `失败：<reason>`）—— 见 §15.23.3。
- 媒体占位方块与它的 toast —— 见 §15.23.5。
- 跨设备媒体可见性（只有一台设备，没有第二端）。
- 横屏布局（本批全程竖屏，未旋转）。
- 任何没有 dumpLayout 文本节点支撑的渲染断言（颜色、字号、省略号、图标形状）。
- v2 签名材料仍缺：本批只用了泄露的 v1 调试密钥，这个包不可对外分发。

#### 15.23.7 设备状态

- 仓库地址输入框被输入过，但**没有保存**：重开页面与设置根行两处都证明仍是原值（§15.23.3）。
- 访问令牌字段全程只渲染掩码 `********************************`，没有发生写入（掩码不变 ⇒ 未被覆盖）；字段里的真实内容从未被读取，除这一条外不对凭据处理作任何断言。
- 没有新建 / 编辑 / 删除任何记录（8 条详情页只用返回键退出）。
- 系统 IME 弹窗「是否保存账号和密码？」出现**两次**（`b32a-root2.txt`，dump mtime 19:27:02，帧里能看到 `保存密码` / `下次再说` 两个按钮）；两次都用「下次再说」关掉；关闭后的 `b32a-reopen3.txt`（19:27:29）已不再显示该弹窗，且 仓库地址 仍是原值。系统密码保险箱里是否真的存进了一条，**没有查**，所以这里的结论只到「没有写入任何同步配置」。
- `/data/local/tmp` 的清理分两段：lane-a 的 `b32a-*` 与 lane-bc 的 `b32bc-*` 由各自车道删除；19:50 收尾时设备上仍有 lane1 的 `b32-launch.png`、`b32-home.png`、`b32-layout.json`（`.tmp/b32/designer/tmp-listing-before.txt`），随后一并删除；19:57 复核 `ls -la /data/local/tmp/ | grep -i b32 | wc -l` 返回 `0`（`.tmp/b32/designer/tmp-listing-after.txt`）。
- 设备最终停在 日程 首页（「当日全部日程」段，`2026-12-01 周二`），状态行 `已同步 · 19:34`（`b32bc-09-final-home.png/.json`，19:39）；收尾帧 `.tmp/b32/designer/final.json` / `final.png`（19:50）仍是同一状态（日程 首页、`已同步 · 19:34`、无弹窗无 IME）；lane-a 的收尾帧是 `已同步 · 19:14`（`b32a-final-home.png/.json`）。

#### 15.23.8 证据索引

全部在 `C:\Users\GWL\Desktop\itwillclaude\dsh-sync-suite\.tmp\b32\` 下；`.tmp/` 已 gitignore，这些是**本机临时证据**，不入库。

| 目录 | 文件 | 覆盖 |
| --- | --- | --- |
| `lane1/` | `hash-both.txt`、`install.out`、`bm-before.txt`、`bm-after.txt`、`device-date-after.txt`、`build-log-evidence.txt`、`build-log-errorcheck.txt`、`verify-hap.out`、`overlay-after-build.out`、`git-status-after-build.out`、`sign-console.out`、`build-console-r2.out`、`screencap-console.out`、`aa-start.out`、`ps-after-launch.out`、`b32-launch.png`、`b32-home.png`、`b32-layout.json` | 构建 / 签名 / 装机 |
| `lane-a/` | `b32a-boot-1`、`b32a-boot-2a`、`b32a-boot-2b`、`b32a-boot-3`（各含 `.json`/`.txt`，boot-3 另有 `.png`）、`b32a-settled-1`、`b32a-settled-3`、`b32a-save3a`、`b32a-gsave-a`、`b32a-reopen3`、`b32a-root2`、`b32a-final-home`、`b32a-syncpage`、`b32a-badurl*`、`REPORT.md` | a 项 |
| `lane-bc/` | `b32bc-01-boot-dots`、`b32bc-02-dots`、`b32bc-03-cloud`、`b32bc-04-launch`、`b32bc-05-sched`、`b32bc-06-incomplete`、`b32bc-09-final-home`、`b32bc-d1..d8`、`b32bc-scan-oldwording.txt`、`b32bc-media-survey.txt`、`REPORT.md` | b/c 项 |
| `prep/` | `prep-notes.md` | 派发前的静态勘察（`媒体（N 项）` / `媒体待迁移` 的源码行号、仓库克隆路径） |
| `designer/` | `tmp-listing-before.txt`、`tmp-listing-after.txt`、`final.json`、`final.png` | 收尾核对：19:50 的 `/data/local/tmp` 清单、19:57 的复核计数 `0`、收尾帧（`已同步 · 19:34`） |

### 15.24 b36 真机验收（2026-12-02 22:00–22:40）：当前树构建 / 签名 / 装机已证，a–d 被设备锁屏阻塞

> 只追加，不改写 §15.1–§15.23。目标：把 HEAD `46d9470` 的树构建 → 签名 → 装机，并在平板上验证 b35 的
> 「新建云端对话」（`mod-app-chat-request-create`，`9467b53` + `088cec3`）。所有中文均从 UTF-8 的
> dump / 日志文件用 `read` 读出，未经控制台转述。

#### 15.24.1 环境与结论

| 项 | 值 | 证据 |
| --- | --- | --- |
| 设备 | hdc 目标 `192.168.1.11:33023`（`hdc tconn` → `Connect OK`；`list targets` → 该地址） | 本批命令回显 |
| 屏幕 | `1600×2560` 竖屏（dump 根边界） | `.tmp/b36/device/b36lock.json`、`b36-state2.json` |
| 仓库 | HEAD `46d9470`（`[mod-doc-review-b34-b35]`），构建前后 `git status --porcelain` 均 **0 行** | `.tmp/b36/lane1/git-status-before.out` / `git-status-after-build.out` |
| 应用 | `com.itwill.schedule`，`versionCode` 仍 **1000014**（已知缺陷，冻结），判别只用 `updateTime` + HAP 哈希 | `.tmp/b36/lane1/bm-before.txt` / `bm-after.txt` |
| 签名 | `-AllowLegacyV1Key`，**已泄露的 v1 调试密钥**，`reproduce-only, never ship`；v2 的 `.cer` / `.p7b` 仍缺 | `.tmp/b36/lane1/sign-console.out` |
| 锁屏 | **全程锁屏**：`aa start` 报 `10106102 … The device screen is locked during the application launch, unlock screen failed`，锁屏帧逐字 `输入密码` | `.tmp/b36/device/b36lock2.json`、`b36-chk2.json` |

| 项 | 判定 | 一句话 |
| --- | --- | --- |
| 任务 1 构建 / 签名 / 装机 | **PASS** | `CompileArkTS` 真执行 3 min 7 s 136 ms；未签名 → 已签名哈希两段齐全；`updateTime` 前移 27 h |
| a 面板有「新建云端对话」+ 点开弹层 | **BLOCKED（设备锁屏）** | 见 §15.24.3；装进去的字节**含**该串（abc 命中），但屏幕未观测 |
| b 提交写出 `chat-requests/cr-<16hex>.json` 并显示 pending 文案 | **BLOCKED（设备锁屏）** | 未创建任何请求；设备上 `chat-requests/` 装前装后都不存在 |
| c dots 面板没有新建按钮 | **BLOCKED（设备锁屏）** | 源码层已证「零新建入口」；运行期未观测 |
| d 点击后应用不说会话已存在 | **BLOCKED（设备锁屏）** | 源码层已证 pending 行 `sessionId === ''`；运行期未观测 |
| 任务 3 桌面侧前置条件 | **PASS（静态+进程事实）** | 桌面 DSH 进程早于新 `dist`，`lastSyncAt` 冻在 11-28；需**一次重启** |

#### 15.24.2 构建 / 签名 / 装机（含证明）

**为什么要删 `entry/build`**：HEAD 的源码在 21:35:40 那次构建里已经编过（`build-20261202-213540.log`，
`CompileArkTS` 1 min 21 s 853 ms，最新源码 `InstancesPane.ets` mtime 21:35:27 早于该次构建开始）。增量构建只会报
`UP-TO-DATE`，拿不到本批的编译证据，所以先删掉 gitignore 的 `apps/arkui-schedule/entry/build/`（`git check-ignore`
复核为 `.gitignore:14`），再做全量编译。

**构建**（日志 `apps/arkui-schedule/.build-logs/build-20261202-220152.log`，105,671 B，mtime 22:05:45）：

- `Finished :entry:default@CompileArkTS... after 3 min 7 s 136 ms` —— EXECUTED，`UP-TO-DATE … CompileArkTS` 计数 **0**；
- `BUILD SUCCESSFUL in 3 min 43 s 104 ms`；`42 tasks in total: 40 executed, 2 up-to-date`；
- 大写 `\bERROR\b` 计数 **0**（`.tmp/b36/lane1/build-log-evidence.txt`）；
- 包装脚本 `Exit code: 0`，收尾断言 `[overlay] applied=false` / `orphans=0`（`overlay-after-build.out`）；
- `node tools/verify-hap.mjs` → `✓ 产物验收通过`（6,157,895 B，16 个条目，模式 harmony）。

| 产物 | 字节 | SHA256 | mtime |
| --- | --- | --- | --- |
| 未签名 `entry/build/default/outputs/default/entry-default-unsigned.hap` | 6,157,895 | `9CFAC00E6AC7E4B6DC0049F5BE83725FAA50252A3E2CC2EAC0EBE3010432E8A2` | 2026-12-02 22:05:33 |
| 已签名 `dist-harmony/arkui-schedule-harmony-debug-signed.hap` | 6,223,189 | `2F3CA80E77D323CCDA8D9649CFC1F198E13347C7F716F8F9B82D49E2C78E9793` | 2026-12-02 22:10:19 |

**签名**（`sign-console.out`）：`hap-sign-tool`（DevEco SDK `toolchains/lib/hap-sign-tool.jar` + JDK17）用
`signing/itwill-debug.p12`（alias `debugkey`）、`itwill-debug.cer`、`itwill-debug.p7b`，profile type `debug`；
输出 `Sign Hap success!`、`verify-app success`、`Digest verify result: true, DigestAlgorithm: SHA-256`。
警告原文：

```
WARNING: [sign-hap] WARNING -AllowLegacyV1Key: using LEAKED v1 signing key (compromised private key) - reproduce-only,
never ship or publish with this key
```

口令**从未打印**：本次是用 `keytool -list` 对 `signing/README.md` 里的反引号 token 逐个试探，命中 v1 keystore 的那个
（9 字符）才用作 `SIGN_PASS`（脚本 `.tmp/b36/lane1/sign-b36.ps1`，只打印 `len=9`）。见缺陷 D-1。

**装机**：`hdc -t 192.168.1.11:33023 install -r "<signed>"` → `install bundle successfully.`（`install.out`）。
`bm dump -n com.itwill.schedule` 前后对比（`bm-before.txt` / `bm-after.txt`）：

| 字段 | 装前 | 装后 |
| --- | --- | --- |
| `versionCode` | 1000014 | 1000014（**未变**，已知冻结缺陷） |
| `firstInstallTime` | 1794719972407 | 1794719972407 |
| `installTime` | 1794720327159 | 1794720327159 |
| `updateTime` | 1796123270063（**2026-12-01 19:07:50**） | **1796220632758（2026-12-02 22:10:32.758）** |

设备 `date` = `Wed Dec  2 22:10:33 CST 2026`（`device-date-after.txt`），比 `updateTime` 晚 1 s，落在同一次装机里。
**装进去的字节确实带 b35**：从已签名 HAP 里取出 `ets/modules.abc`（3,550,360 B）逐串扫描——

| 串 | 命中 |
| --- | --- |
| `新建云端对话` | 1 |
| `新建请求` | 1 |
| `会话标题，最多 80 个字` | 1 |
| `已请求，等电脑处理；处理前不会出现在会话列表` | 1 |
| `已请求，等电脑同步后创建` | 1 |
| `为 dots 新建对话` | **0** |
| `新建对话（dots 尚未接线）` | **0** |
| `云端会话要在电脑上以 Chat 模式新建` | **0**（b35 已删的旧句） |

这是**字节层**证据（装进去的包里有这些串），不是屏幕证据：渲染是否如源码所述仍见 §15.24.5。

#### 15.24.3 a–d：全部 BLOCKED（设备锁屏），逐字给出阻塞证据

`aa start -a EntryAbility -b com.itwill.schedule` 每次都是：

```
error: failed to start ability.
Error Code:10106102  Error Message:The device screen is locked during the application launch, unlock screen failed.
Error cause: The current mode is developer mode, and the screen cannot be unlocked automatically
```

已尝试且**全部无效**：`power-shell wakeup`（`WakeupDevice is called`）→ `uitest uiInput swipe 800 2300 800 500 300`
→ 点击锁屏上的 `知道了`（皮套模式提示）→ 再 `aa start`。最终锁屏帧逐字只有一个 `Text "输入密码"`
（bounds `[444,1286][1155,1336]`，`b36lock2.json` / `b36-chk2.json`），即需要**设备 PIN**；`ps -ef | grep
com.itwill.schedule | wc -l` = **0**，应用没有起来。注入错误 PIN 会累计失败次数，**未做**。

因此 a / b / c / d 四条的**屏幕断言一条都不成立**，按纪律标 `BLOCKED（未观测）`，不拿源码或 abc 字符串冒充屏幕证据。
其中 c、d 有**源码级**支撑（不是屏幕证据）：

- **c**（dots 无新建入口）：`DotsPane.ets` 不 import `ActionButton` / `ChatCreateSheet` / `ChatPendingList`、无
  `Button(`、空态 `showAction: false`（`:265-269`）；`pages/Chats.ets:810` 把新建按钮（`:811-823`）与请求列表
  （`:824-828`）**同时**关在 `if (this.kind === 'cloud')` 里。独立只读审计
  `.tmp/b36/review/source-claims.md` §6 给出 dots 子树里 `新建` 的 4 处命中（2 条注释、1 条事实文案、1 条通用注释）。
- **d**（不说会话已存在）：`model/chatRequest.ts:596-601` 只在 `view === created` **且** ack 的 `requestId` 匹配时
  才填 `sessionId`；pending 行 `sessionId === ''`、无点击目标（`ChatCreateSheet.ets:192-235`），文案是
  `已请求，等电脑处理；处理前不会出现在会话列表`（`:74`）。

#### 15.24.4 任务 3 的桌面侧事实（「要不要还在电脑上建」）

| 事实 | 值 | 证据 |
| --- | --- | --- |
| 承载 GUI 的 DSH 进程 | pid **23572**，启动 **2026-12-02 18:27:06**（`Get-NetTCPConnection -LocalPort 42795`） | 本批命令 |
| 插件装载路径 | `~/.dsh/profiles/desktop/node_modules/dsh-dots` → **符号链接**到仓库 `packages/dsh-dots` | 本批命令 |
| 新 `dist` 时间 | 最新文件 **2026-12-02 21:08:22**（`client.js` / `index.js`），比所有 `src` 新（最新 `chats/createChat.ts` 21:00:38） | 本批命令 |
| `dist` 是否含 b33/b35 | 含：`dist/sync/bootstrap.js` 有 `SYNC_INTERVAL_MS = 5 * 60_000`（`:166`）；`dist/sync/cycle.js` 有阶段 1.4 注释「阶段 1.4（写句柄）：平板创建请求」（`:1431`）、`dist/chats/createChat.js` 存在 | 本批命令 |
| 进程 | `~/.dsh/dots/state.json` 的 `lastSyncAt` 仍是 **`2026-11-28T05:44:26.074Z`**（文件 mtime 11-28 13:44），即 5 分钟周期**没有在跑** | `Get-Content state.json` |
| 桌面工作副本 | `<dots>/repos/83b24a6a05769119/git-repo` HEAD `1774be5`，**`chat-requests/` 不存在**，工作树干净 | 本批命令 |
| 两端同一仓库 | 平板 `repoUrl` = 桌面 `origin` = `https://gitee.com/ding_haoran/dsh-dots-test.git`（平板 `deviceId=phone-a`；平板最近一次同步 `kind=synced, at=21:58`） | `.tmp/b36/device/tablet-settings-redacted.txt` |

结论（静态 + 进程事实）：**桌面侧唯一剩下的前置条件是「重启一次 DSH」**，让 21:08:22 的 `dist` 进入内存；不需要重新
编译（`dist` 已比全部 `src` 新）。重启之后，平板写进仓库的请求会由插件 5 分钟周期里的阶段 1.4 处理并写回 ack。
**这一条在本批没有真实跑到**（没有请求、桌面也没重启），见 §15.24.5。

#### 15.24.5 未验证 / 边界

- **a / b / c / d 的屏幕断言全部未观测**（设备锁屏，§15.24.3）：面板上是否真出现「新建云端对话」、按钮的
  `enabled` / 不透明度、点开弹层的标题与 `会话标题，最多 80 个字` 占位、软键盘顶起后的布局、`创建` 后 toast
  `已请求，等电脑同步后创建` 的时序、`新建请求` 区块与 pending 行、dots 段运行期是否真的没有任何新建控件。
- **请求文件从未在设备上产生**：装前 `ls …/files/git-repo` = `devices` / `timeline`，`chat-requests` → `No such file
  or directory`（`repo-ls-before.txt`、`chat-requests-before.txt`）；布局脚本没有运行，所以**没有**「遗留一条 pending
  请求」这件事需要交代。
- 桌面端到端（重启后拉到请求 → 创建会话 → 写 ack → 平板显示「电脑已创建」）未验。
- 设备端 `.git` 只读到 `refs/heads/main` 与 `refs/remotes/origin/main` 都是 `1774be5…`（`repo-gitrefs-before.txt`）；
  受限 shell 里没有 `git` 可执行文件，push 是否成功本批无法直接判读。
- 横屏未测（全程竖屏、且锁屏）。
- v2 签名材料仍缺，本包不可对外分发。

#### 15.24.6 设备状态与遗留

- **装上了新包**（`updateTime` 22:10:32），应用被 `aa force-stop` 后**没有起来**（锁屏），进程数 0。
- **没有创建 / 取消任何请求**，没有写任何记录，没有改任何设置；平板 settings 只读了一次（repoUrl / deviceId /
  同步状态），原始副本读后即删，令牌值没有落到任何文件（`tablet-settings-redacted.txt` 只有三项非机密事实）。
- 锁屏帧仍在（设备等人工解锁）。`/data/local/tmp` 的 `b36*` 临时文件在本批结束前删除（复核计数 0）。
- **下一步只需一条命令**（先人工用 PIN 解锁平板，保持前台）：

```
powershell -ExecutionPolicy Bypass -File .tmp\b36\device\drive.ps1
```

  它按「dump → 取 bounds → 点中心」的顺序跑完 a–d，产出 `.tmp/b36/device/01-boot … 06-dots` 的 `.json` / `.png`
  与 `drive.log`；随后用 `hdc shell "ls -la …/chat-requests"` 与 `cat` 复核 `cr-<16hex>.json`。

#### 15.24.7 本批发现的缺陷（只登记，不在本批修）

- **D-1 签名口令与 v1/v2 keystore 不匹配**：`tools/sign-hap.ps1:85-106` 只解析出一个口令，`:138` 却拿它去开**所选**
  keystore。实测 `signing/pass.txt` 能开 `itwill-debug-v2.p12`、**开不了** `itwill-debug.p12`，所以
  `-AllowLegacyV1Key` 路径直接跑会停在 `[sign-hap] 密码无法打开 keystore：检查 -StorePass / signing/pass.txt`；
  本次只能另写脚本按 README 反引号 token 用 `keytool` 试探出 v1 口令。影响面：仅离线复现签名，不影响产品。
- **D-2（文档口径，非产品）**：`docs/HANDOFF-2026-11-28.md:412` 说 `uitest dumpLayout`「会忽略你给的输出路径」；
  本批三次 `-p /data/local/tmp/b36-*.json` 都**按给定路径**生成（回显 `DumpLayout saved to:/data/local/tmp/b36-…`），
  只有不带 `-p` 时才自造 `layout_<数字>.json`。后续照 `-p` 用即可。

#### 15.24.8 证据索引（全部在 `C:\Users\GWL\Desktop\itwillclaude\dsh-sync-suite\.tmp\b36\`，`.tmp/` 已 gitignore）

| 目录 | 文件 | 覆盖 |
| --- | --- | --- |
| `lane1/` | `build-console.out`、`build-log-evidence.txt`、`overlay-before.out`、`overlay-after-build.out`、`git-status-before.out`、`git-status-after-build.out`、`hash-unsigned.txt`、`hash-signed.txt`、`sign-console.out`、`sign-b36.ps1`、`install.out`、`bm-before.txt`、`bm-after.txt`、`device-date-after.txt` | 构建 / 签名 / 装机 |
| `device/` | `b36lock.png/.json`、`b36lock2.png/.json`、`b36-state1.json`、`b36-state2.json`、`b36-chk*.json`、`repo-ls-before.txt`、`chat-requests-before.txt`、`repo-gitrefs-before.txt`、`tablet-settings-redacted.txt`、`drive.ps1`、`drive.log`（解锁后生成）、`01-boot … 06-dots`（解锁后生成） | 锁屏阻塞 + 解锁后 a–d |
| `dev-notes/` | `layout.mjs`、`pick.mjs`（dumpLayout 解析与取点）、`dsh-processes.txt` | 工具与非机密桌面事实 |
| `review/` | `source-claims.md`（独立只读源码审计，路由 `dsh-opencode-go/deepseek-v4.1-flash/high`，未写本 diff 的执行子代理） | 源码层事实（不能替代屏幕证据） |


### 15.25 b38 真机验证（2026-12-03 19:12–19:30）：周期触发已生效，平板 a–d 全通过；端到端创建**请求被取走但会话创建失败**，且 ack 回不到平板工作树

前两轮（b36 §15.24）的两个阻塞已同时消失：DSH 真重启（新宿主 pid 29612，`~/.dsh/dots/host-load.json` 首次出现），
平板可达（`hdc tconn 192.168.1.11:33023`，bundle `com.itwill.schedule`，装的是 `46d9470` 那版 HAP）。
本轮只做观测，**没有改任何产品代码**。

#### 15.25.1 结论速览

| 项 | 结论 | 关键证据 |
| --- | --- | --- |
| 用户头条 bug：周期触发是否真跑 | **已验证（不再复现）** | `lastSyncAt` `2026-11-28T05:44:26.074Z` → `2026-12-03T11:17:31.462Z` → `2026-12-03T11:22:27.984Z`（连续两跳） |
| a 云端对话有「新建云端对话」且能开标题面板 | verified | `02-cloud.json` / `03-sheet.json` / `02-cloud.png` / `03-sheet.png` |
| b 提交写出 `cr-<16hex>.json` + 诚实 pending 文案 | verified | 设备文件 135 B；`05-submitted.json` / `05-submitted.png` |
| c dots 面板无新建入口 | verified | `01-boot.json`：指针面板 0 个新建控件 |
| d ack 到之前不宣称会话存在 | verified | 列表仍「还没有云端对话」，行文案「已请求，等电脑处理…」 |
| 端到端创建 | **失败（不是没跑）** | phase 1.4 取走请求并写 ack：`state:"failed"` / `E_SESSION_CREATE_FAILED`；无 `chats/**`；无新会话 |
| 平板看到回执 | **未发生** | ack 在 HEAD 里但不在平板工作树，平板读不到 → 仍是 pending 文案 |

#### 15.25.2 周期触发器：`lastSyncAt` 真的前进了（两跳）

`~/.dsh/dots/host-load.json`（本轮首次存在）：`{"pid":29612,"loadedAt":"2026-12-03T11:12:06.503Z",
"distBuiltAt":"2026-12-02T16:22:44.961Z","pluginVersion":"1.0.0","syncIntervalMs":300000}`；
`distBuiltAt` 与磁盘 `packages/dsh-dots/dist/index.js` 的 mtime **逐字相等**（`2026-12-02T16:22:44.9611662Z`），
所以跑的就是当前这版 dist，不是陈旧构建。

| 事件 | UTC | 本地 |
| --- | --- | --- |
| `loadedAt`（挂载 + 起表） | 11:12:06.503 | 19:12:06.503 |
| 第 1 次到期（+300000 ms） | 11:17:06.503 | 19:17:06.503 |
| 第 1 次盖章 `lastSyncAt` | **11:17:31.462** | 19:17:31.462 |
| 第 2 次到期 | 11:22:06.503 | 19:22:06.503 |
| 第 2 次盖章 `lastSyncAt` | **11:22:27.984** | 19:22:27.984 |

before = `2026-11-28T05:44:26.074Z`（冻结了 5 天多）；after = `2026-12-03T11:17:31.462Z` 与 `2026-12-03T11:22:27.984Z`。
两次盖章都比到期晚 21–25 s，这个差值正是「一轮周期跑完（fetch→phase 1.4→commit→push）才盖章」的形状，
不是空闲 tick。b33/b37 的 `mod-plugin-v2-periodic-pull` + `mod-plugin-activation-stamp` 在真宿主上**成立**。

旁证：插件 RPC 路由在新宿主可解析——`GET http://127.0.0.1:5265/dsh-dots/rpc` → **401**（鉴权围栏先于路由），
`/dsh-dots/panel` → 404（不是该路径）；b37 记录的旧宿主端口是 42795。

#### 15.25.3 平板 a–d（每次点击的坐标都来自当帧 `uitest dumpLayout` 的 bounds）

- **a verified**：`02-cloud.json` 有 `Button "新建云端对话"` `[608,1106][1562,1201]` `clickable=true` `enabled=true`，
  点它的中心 `1085,1154` → `03-sheet.json` 出现面板标题 `"新建云端对话"` `[268,653][1332,719]`、
  `TextInput` `[268,748][1333,843]` `hint="会话标题，最多 80 个字"`、`取消 [268,871][791,966]` / `创建 [810,871][1333,966]`。
- **b verified**：`inputText b38-tablet-create` 后 `04-typed.json` 的 TextInput `text="b38-tablet-create"`；
  点 `创建`（中心 `1071,918`）后 `05-submitted.json` 出现三行：
  区块标题 `"新建请求"`、标题 `"b38-tablet-create"`、诚实文案 **`"已请求，等电脑处理；处理前不会出现在会话列表"`**。
  设备侧文件 `chat-requests/cr-50e930951c08b470.json`（135 B，mtime 19:16）：
  `{"v":1,"requestId":"cr-50e930951c08b470","state":"pending","title":"b38-tablet-create","createdAt":1796296586092,"deviceId":"phone-a"}`
  （`cr-` + 16 位小写十六进制，符合契约）。
- **c verified**：`01-boot.json`（dots 面板）全帧只有 **1 个 Button 且 text 为空**（`Resource:/RAWFILE/git/index.html` 那个 Web 容器），
  没有任何新建/创建控件；唯一含「新建」二字的是说明句 `"…dots 会话要在电脑上以 Dots 模式新建，之后随同步出现在这里…"`；
  `"发指令（请先选择一个已配对的实例）"` 是 `enabled=false`。与设计一致（请求只会建 `chat` preset，dots 有按钮就会撒谎）。
- **d verified**：提交后列表主文案仍是 `"还没有云端对话"`（`05-submitted.json`）——应用没有在 ack 之前声称任何会话存在，
  更没有把 pending 行渲染成会话行。

#### 15.25.4 端到端创建：请求被取走、ack 写出并推送，但**会话创建失败**

时间线（本地时间）：

1. 19:16:26 平板写出请求文件；19:16:31 平板自己提交并推送 `8a8c7df` `[v2] sync 0 days`，只含
   `A chat-requests/cr-50e930951c08b470.json`。
2. 19:17:06 桌面第一跳到期；同一轮里 pull 到 `8a8c7df` → `runV2CycleCore` phase 1.4 处理请求 →
   19:17:08.993 写 ack → 19:17:29 提交 `2aac734` `[v2] sync 0 days`，只含
   `A chat-requests/cr-50e930951c08b470.ack.json` → 推送 → 19:17:31 盖章。
3. ack 原文（按字节 UTF-8 读，184 B）：
   `{"v":1,"requestId":"cr-50e930951c08b470","state":"failed","sessionId":"","code":"E_SESSION_CREATE_FAILED","message":"电脑端创建会话失败，未创建会话","at":1796296628993}`
4. **没有会话被创建**：克隆里**没有** `chats/**` 目录；本机会话存储 19:17 前后只有 lead 的 `486a5e0a…` 与本设计会话
   `5885ea3e…`（标题 `"You are the single chief"`），没有任何标题为 `b38-tablet-create` 的会话。
5. 平板最终状态：**仍是 pending**——`07-postack.json` / `08-reenter.json` 与 `05-submitted.json` 逐字相同，
   下拉刷新三次、切到 dots 再切回来都不变。桌面端「电脑已创建；会话会随下次同步出现在列表」这句本轮**从未出现**。

推送是否真到远端：平板在 19:21 的拉取里 fetch 到了 `2aac734` 并把它写进 `refs/remotes/origin/main`，
同时 `objects/pack` 新增 `pack-a970afd9…`（19:21，584 B）——说明桌面那次 push 确实到了 gitee。

#### 15.25.5 本轮发现的缺陷（只登记，不改）

- **D-1（P1，平板侧）快进只动 ref、不落工作树**：三次下拉刷新 + 一次面板重进之后，
  `refs/heads/main` 与 `refs/remotes/origin/main` 都已是 `2aac734`（mtime 19:21），
  `objects/pack` 有 19:21 的新包，但 `.git/index` 仍是 `19:16 / 1176 B`（无 `chat-requests/*.ack.json` 条目），
  工作树 `chat-requests/` 里**始终只有**请求文件。
  而 ack 的读取走的是工作树文件系统（`apps/arkui-schedule/entry/src/main/ets/services/chatRequestStore.ets:226-236`
  `readAck()` → `fs.readTextSync(dir/id.ack.json)`），所以平板**结构上不可能**看到回执，
  这条「平板新建 → 电脑创建 → 平板看到结果」的闭环在真机上不成立。
  `syncProtocolStore.ets:553-557` 声明的合并形式是 `git merge --ff-only origin/main`，按语义应当 checkout 出新文件；
  实际观察到 ref 前进而索引/工作树不动。**根因 unverified**：设备上没有 `git` 可执行文件
  （`/bin/sh: git: inaccessible or not found`），也没有同步日志，我无法在设备侧看到 merge 的返回。
- **D-2（P1，插件/宿主侧）`E_SESSION_CREATE_FAILED` 没有原因**：`createChat.ts:279-286`（`host.create()` 抛出）
  与 `:289-293`（返回空 `sessionId`）都写同一条冻结常量 `requests.ts:102-103`，
  按红线（仓库明文 + 永久历史）故意不带原始异常——代价是「建失败」在真机上**不可诊断**。
  候选原因（都未证实）：宿主 `ctx.sessionController.create` 的形状与 b24 研究记录的创建入口
  （`.tmp/b24/research-preset.md:166-178`：`ctx.agents.create({…})` / `sessions.create(id, options)`）不一致，
  或 `agentPreset:'chat'` 在运行宿主里没注册。适配器在 `sessionController` 缺失/无 `create` 时会走
  `E_HOST_UNAVAILABLE`（`createChat.ts:398-400`），而 ack 里是 `E_SESSION_CREATE_FAILED`，
  说明控制器与 `create` 方法都存在、是**调用本身**失败或返回了空 id。
- **D-3（P2，观测）** 当回执没落到平板工作树时，界面上没有任何「回执未同步」的提示，
  pending 文案会无限期挂着——用户看不出是「电脑没处理」还是「处理完了但回执没下来」。

#### 15.25.6 未验证 / 边界

- 会话创建失败的**宿主侧真实原因**：无宿主日志（`~/.dsh/logs` 只有 2026-11-17 一份启动失败日志）、
  无设备侧堆栈、插件按红线不记录原因。
- 平板在工作树补齐 ack 之后是否真的显示「电脑已创建；会话会随下次同步出现在列表」——该文案本轮从未渲染，
  也就没有屏幕证据；同时因为 ack 是 `failed`，即使能读到，按契约应当显示失败文案而不是「已创建」。
- 桌面 GUI 里 `chat` / `dots` preset 行是否可见（未打开 GUI 面板核对）。

#### 15.25.7 留在设备与仓库里的东西

- **没有创建任何会话**，因此没有需要清理的临时会话。
- 平板工作副本与 gitee 仓库 `main` 历史里新增两条提交：`8a8c7df`（请求文件 135 B）、`2aac734`（失败 ack 184 B）。
  两者都是终态（ack 写一次即终局，不会再重试），属于本轮的**测试残留**，没有删除——删掉会改写已推送历史。
- 平板应用停在「云端对话」面板、未锁定；未改任何设置，未写任何日程记录。
- `/data/local/tmp/b38-*` 临时文件每步取回后即删。

#### 15.25.8 证据索引（`.tmp/` 已 gitignore）

| 文件 | 内容 |
| --- | --- |
| `.tmp/b38/device/00-pre.json` | 唤醒前的系统设置页（证明初始不在应用内） |
| `.tmp/b38/device/01-boot.json` / `.png` | dots 面板：无新建入口（c） |
| `.tmp/b38/device/02-cloud.json` / `.png` | 云端对话面板：`Button 新建云端对话` + 空态（a） |
| `.tmp/b38/device/03-sheet.json` / `.png` | 标题面板：标题 + TextInput hint + 取消/创建（a） |
| `.tmp/b38/device/04-typed.json` / `.png` | 输入框内容 `b38-tablet-create`（b） |
| `.tmp/b38/device/05-submitted.json` / `.png`、`05a-submitted.png` | 提交后的「新建请求」三行 + 列表仍空（b/d） |
| `.tmp/b38/device/06-after-pull.png`、`07-postack.*`、`08-reenter.*` | ack 落库后平板仍 pending（端到端失败 + D-1） |
| `.tmp/b38/device/drive.log` | 每次 dump / cap / tap 的坐标与时刻 |
| `.tmp/b38/device/request-file-on-tablet.json` | 设备上请求文件原文 |

### 15.26 b40 会话声明：宿主探针的五条事实与门闸表（2026-12-03；append-only，不改写 §15.1–§15.25）

本节记录 b40（`mod-chat-declaration`）的 live 证据与门闸位置。**证据的边界要先说清**：这是一次**一次性
`DSH_HOME` 探针**，验证的是**已安装宿主**对 `sessionController.create({sessionId})` 的行为；它**不是**真机验收，
也**不是**我们自己的采纳相位跑过一次（探针只调宿主 `create`/`rename`，没有跑 `adopt.ts`）。

#### 15.26.1 探针是什么

- 被测宿主 = 已安装 asar；`DSH_HOME=<repo>\.tmp\b40\probe\home`，profile `b40probe` = `~\.dsh\profiles\desktop`
  的副本 + 指向真 profile `node_modules` 的 junction；监听 `127.0.0.1:5399`；一行只用沙箱的探针插件
  `b40-probe-a`（`inject=['sessionController']`），12 s 稳定 + `ctx.loader.await()` 后开始调用。
- 全部捕获在 `.tmp/b40/probe/`（`.tmp/` 已 gitignore）：`RESULT.md`、`probe-result.json`（逐字测量）、
  `probe.mjs`、`overlay-a.yml`、`sessions-headers.json`、`adopted-session.jsonl.txt`、`cleanup.log`、
  `cleanup-after.txt`、`live-sessions-before.json`。运行窗口 `2026-12-03T14:55:40Z → 14:55:55Z`，只跑一次、未重复。

#### 15.26.2 五条事实（verbatim，均来自 `probe-result.json`）

1. **调用方给的 `sessionId` 被逐字采纳**：`create({sessionId:'tab-0123456789abcdef', agentPreset:'chat'})` →
   `{"sessionId":"tab-0123456789abcdef","agentPreset":"chat"}`；flags `equalsLiteral:true`、`hasAgentPreset:true`。
2. **重试 = 复用，不是第二个会话**：同进程第二次同参数 `create` 返回同一个 id；结束态
   **一个 id 一个目录**（`session-9cda3bfd…`、`tab-0123456789abcdef`、`tab-fedcba9876543210`），`list()` 恰好 3 行。
   （两条内部路径 `reuseLive` vs resume-from-disk 从外部不可分辨 → `unverified`。）
3. **同一 id 换 preset 是原地切换**：`create({sessionId:'tab-…', agentPreset:'dots'})` 不抛、不铸新 id，返回
   `{"sessionId":"tab-0123456789abcdef","agentPreset":"dots"}`；**header 保持创建时的 preset**（`"agentPreset":"chat"`），
   而活投影报 `dots` —— 只读 header 判断模式的实现会误判。
4. **没被 prompt 过的会话已经在盘上，且 header 可读**：`sessions/<projectKey>/tab-0123456789abcdef/session.v4.jsonl.zstd`，
   首帧 header `{type:"session",version:4,id,…}`。因此插件的 `listLocalSessions()`
   （`packages/dsh-dots/src/chats/readSessions.ts:189-209`）下一次周期能看见它、`hasLocalSession(id)` 会返回 true、
   导出器也有它要的东西（`docs/CHAT-SYNC.md` §2.3）。
5. **`rename` 回标题**：`rename({sessionId, title:'b40 probe title'})` → `{"title":"b40 probe title","seq":5}`；
   `list()` 里标题在 `item.projections.values.title`（**不是**顶层字段），preset 在 `item.projections.values.agentPreset`。

#### 15.26.3 清理证明（一次性沙箱，已删除）

| 对象 | 结果 | 证据 |
| --- | --- | --- |
| 沙箱 `DSH_HOME`（`…\.tmp\b40\probe\home`） | 先删 junction、再 `Remove-Item -Recurse -Force`；`Test-Path` → **False** | `cleanup.log`（`sandboxExistsAfter=False`） |
| junction → 真 profile `node_modules` | 只删链接；真目录仍有 **34** 项 | `cleanup-after.txt` |
| 沙箱宿主（`:5399`） | 进程 `exit 0`；`Get-NetTCPConnection -LocalPort 5399` → **0** 行 | `cleanup-after.txt` |
| 活宿主的 `~/.dsh/sessions` | 会话目录数 **2432 → 2432**，最新目录前后相同 | `live-sessions-before.json` / `cleanup-after.txt` |
| 活宿主 | 未重启、未改配置：pid **29612**、GUI `127.0.0.1:5265` 仍监听 | `RESULT.md` §9 |
| 仓库 | `git rev-parse HEAD` 前后均为 `c30208c`；本 lane 只写 `.tmp/` | `git-status-before.txt` / `git-status-after.txt` |

#### 15.26.4 门闸（数字由设计师回填，本 lane 不自造）

| 门闸 | 命令 | 结果 |
| --- | --- | --- |
| 插件套件 | `node --test "test/*.test.mjs"`（cwd `packages/dsh-dots`） | **1,235 tests / 1,233 pass / 0 fail / 2 skip**，exit 0（b39 基线 1,229 / 1,227 / 0 / 2） |
| app 套件 | `node --test "apps/arkui-schedule/tools/test/*.test.mjs"`（仓库根） | **3,674 tests / 513 suites / 3,674 pass / 0 fail / 0 skip**，exit 0（b39 基线 3,609 / 497） |
| 页面/样式校验 | `node apps/arkui-schedule/tools/validate-app.mjs` | **8/8**（JSON5/JSON 70、相对 import 677、main 静态 import 934、页面 12、rawfile/git 2），exit 0 |
| `tsc` | `node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json` | exit 0（0 B 输出） |
| overlay | `node apps/arkui-schedule/tools/overlay.mjs status` | `applied=false` / `orphans=0` |
| 插件构建 | `node scripts/build.mjs`（cwd `packages/dsh-dots`） | exit 0，`dist` **81** 个文件（`dist/chats` 7 个：`declarations.js`、`adopt.js` 新增，`requests.js` / `createChat.js` 已删） |
| Rule 9 构建 | `tools\build-harmony.ps1`（cwd `apps/arkui-schedule`） | `build-20261203-235716.log`（104,252 B，mtime 23:57:26 > 最新源 `declarationJournalStore.ets` 23:56:22）：`Finished :entry:default@CompileArkTS... after 4 s 909 ms` ×1、`UP-TO-DATE … CompileArkTS` **0**、`\bERROR\b` **0**、`BUILD SUCCESSFUL in 7 s`（42 tasks / 23 executed）；控制台 `[overlay] applied=false` / `orphans=0` / `Exit code: 0` / `✓ 产物验收通过`；HAP 6,197,795 B / 16 entries，内嵌 `ets/modules.abc` 3,559,744 B 含 `chat-declarations` ×2、`已写进共享仓库` ×1、`新建云端对话` ×1、`纯云端对话` ×1、`dots 对话` ×5，且 `待建会话` / `chat-requests` / `等待电脑` 各 **0** |

> 捕获：`.tmp/b40/gates-plugin-suite-final2.out`（插件套件）、`.tmp/b40/gates-app-suite-final2.out`（app 套件）、
> `.tmp/b40/gates-validate-final2.out`、`.tmp/b40/gates-tsc-final2.out`、`.tmp/b40/gates-overlay-final2.out`、
> `.tmp/b40/gates-plugin-build.out`、`.tmp/b40/gates-build-console-r4.out`（Rule 9 控制台尾巴）。
> 断言计数（同一口径 `assert.`）：app **15,512 → 15,864（+352）**，plugin **7,184 → 7,181**
> （−284 随主题删除 +279 新增 +2 重定向，含评审修复与 N1 收口）；**weakened 0 / deleted 0**（除五个只测已删协议的文件）。
> `gates-app-suite-final2.out` 是最新一次 app 运行；插件的最新一次是 `gates-plugin-suite-final3.out`
> （N1 收口之后），`gates-plugin-suite-final2.out` 是它的前一次。
> 前两次 `build-harmony.ps1` 是**红**的（`build-20261203-233157.log`：`chatStore.ets:37` 一个多余的 `*/` 让后续
> `import` 变成「语句后的 import」；`build-20261203-233341.log`：`chatDeclarationStore.ets:232` 用了未导入的
> `bridgeGitRunner`），两处都由设计师当批修好；评审修复轮又改了三个 `.ets`，绿灯是**最后那次**真实编译
> （EXECUTED，不是 up-to-date）。本轮 `.ets` 只有一条 lane 在改，因此这份日志就是该模块的模块级编译证据。

#### 15.26.5 未验证（不得升级为「已验证」）

1. **没有真机、没有第二设备**：平板端 UI（弹层种类选择、声明行、详情诚实空态）本轮没有屏幕证据。
2. **Rule 9 只覆盖「能编译」，不覆盖「跑起来对」**：最终构建 `build-20261203-235716.log` 是真实
   `CompileArkTS`（EXECUTED，`UP-TO-DATE` 0），但本节写作时既没有装机也没有点过一次弹层。
3. **我们自己的采纳相位从未对活宿主执行过**：探针调的是宿主 `create`/`rename` 本身，`adopt.ts` 的跳过/复核/闩
   只由测试夹具证明。
4. **跨进程重启之后的复用**：`unverified`（探针只在同一进程内重试）。
5. **对「已开始」会话的再次采纳**：源侧会改用新铸的 `session-…` id，我们的 id 复核会拒绝为 `E_SESSION_ID_TAKEN`；
   该分支的运行时行为 `unverified`（只有源码与测试支撑）。
6. **`declarationJournal.reconcile` 的周期接线只由源码与单测证明**：入口是 `syncProtocolStore.runConfiguredCycle()`
   的第一句（`services/syncProtocolStore.ets:300-304`），失败不阻断周期；真实设备上一次「push 被拒 → reset → 下一轮
   补回声明」的完整链路 `unverified`。
7. **本机扫描漏看一个已经开始的被采纳会话时，可能发布一条空会话**：`hasLocalSession` 对每个目录做 `stat`，
   单个目录的错误被吞掉（`readSessions.ts:198-204`）；若因此漏看一个已开始的会话，采纳照常 `create({sessionId})`，
   宿主拒绝复用已开始的命名会话、改铸 `session-<uuid>`，我们的 id 复核（`adopt.ts:336`）仍会**拒绝 rename**
   （声明标题绝不会挂到错的会话上）；代价是那个新铸的空白会话是真实的本机会话，导出器会把它发布成一条无标题的空会话，
   而面板那一行**不会点名**它。属登记边界，不是修复。

### 15.27 b41 活宿主上的采纳实测：**被证伪**——`E_HOST_UNAVAILABLE`（2026-12-04；append-only，不改写 §15.1–§15.26）

**结论**：在 b40 构建确实跑在活宿主上的前提下，把一份「平板形态」的声明文件写进同步克隆、用插件自己的提交端口推上 `origin/main`，**连续两个周期都没有采纳**：没有会话目录、没有 `chats/**`、`state.json` 只记下 `E_HOST_UNAVAILABLE`。§4.0f 与 `CHAT-DECLARATION.md` §3.2 的「桌面下一轮按 id 建会话」在本机**被证伪**（不是「还没轮到」：见 §15.27.3）。本轮**零产品代码改动**，缺陷只登记。

#### 15.27.1 运行中的宿主（实测，非推断）

| 事实 | 证据 |
| --- | --- |
| 活宿主 pid **4412**，启动 `2026-12-04 20:41:55`（本地） | `Get-Process -Id 4412` → `DeepSeek Harness`；`host-load.json` `pid: 4412` |
| 该进程加载的是 b40 构建 | `host-load.json` `loadedAt 2026-12-04T12:42:10.960Z`、`distBuiltAt 2026-12-03T16:08:06.675Z` 与磁盘 `packages/dsh-dots/dist/index.js` mtime `2026-12-03T16:08:06.6745394Z` 相差 **0.46 ms**（`hostLoad.ts:105` 用 `statSync().mtime` 取到毫秒），即同一构建；`dist/chats/adopt.js` 25,066 B 存在，`dist` 共 81 个文件 |
| 5 分钟周期在跑 | 本轮观察窗口 `14:18:59Z → 14:33:27Z` 内 `state.json.lastSyncAt` 依次为 `14:17:32.217Z` / `14:22:32.600Z` / `14:27:32.231Z` / `14:32:32.418Z` |

#### 15.27.2 声明（平板形态，字节由插件自己的函数生成）

- **路径** `chat-declarations/tab-3edaa930108b4dc9.json`；**147 B**，末字节 `0x0A`；sha256 `A6745C348D274E05D3C4A0A72299F7D9790580C93F595347A0D626C4E1C4446C`。
- **逐字内容**：`{"id":"tab-3edaa930108b4dc9","title":"自检-声明采纳","kind":"chat","createdAt":1796393905927,"origin":"tablet","messageCount":0,"sha256":""}` + LF。
- **不是手写字节**：由 `packages/dsh-dots/dist/chats/declarations.js` 的 `declarationTextOf()` 生成，再用同一个模块的 `parseDeclaration()` 回读 → `parseOk:true`、`parseEqual:true`（`.tmp/b41/declare.out`）。
- **提交/推送走的是 shipped 端口**（不是手搓 git 命令）：`GitRepoV2Port.addPaths` → `commit('[v2] sync 0 days')` → `pushMain({remote:'origin',branch:'main',force:false})`（`.tmp/b41/declare.mjs`）。
- **提交** `a93c6fa32f65fda0ad9d047665e42872b13d2f70`，作者 `dsh-dots <sync@localhost>`，body 为空，`1 file changed, 1 insertion(+)`；推送后 `remoteAfter == headAfterCommit == a93c6fa…`，`aheadBehind {ahead:0,behind:0}`，前一次远端 `2aac734`。

#### 15.27.3 两个周期里发生了什么

| 周期（`lastSyncAt`） | `state.json` 的 `chatAdopt` | 会话目录（`sessions/**/tab-*`） | `chats/<id>/` | `chats/index.jsonl` |
| --- | --- | --- | --- | --- |
| `2026-12-04T14:22:32.600Z` | `{"code":"E_HOST_UNAVAILABLE","at":1796394152599,"codes":{"E_HOST_UNAVAILABLE":1}}` | **无** | **无** | **无**（`chats/` 目录整个不存在） |
| `2026-12-04T14:27:32.231Z` | 同一记录（`at` 未变） | **无** | **无** | **无** |

第二个周期 `at` 未变是**设计**，不是没跑：`sync/bootstrap.ts:519-537`（`recordChatAdopt`）只在**内容变化**时写盘（`if ((previous?.code ?? '') === code && sameCodes) return`），所以「同一码的第二轮」不会刷新 `at`；而 `lastSyncAt` 已推进到 `14:27:32.231Z`，且采纳相位是无条件注入的（`sync/bootstrap.ts:548` `chatAdopt: this.createChatAdoptPhase(),`）。

**这不是「还没轮到」，是「取不到宿主端口」**：

1. `E_HOST_UNAVAILABLE` 只有两个产生点：`chats/adopt.ts:347`（`ports.host === null`）与 `chats/adopt.ts:533`（`controller === null || typeof controller.create !== 'function'`）。端口对象本身非 null（`src/index.ts:274` 恒返回 `hostSessionAdopterOf(...)`），所以落点是 `:533`：**`ctx.sessionController` 取到的是 `undefined`（或其 `create` 不是函数）**。
2. 它是**系统性码**（`chats/adopt.ts:100-107` `SYSTEMIC_CODES`），整轮声明短路、不入按 id 的闩，所以下一轮会照常再试——两轮结果一致，说明它是**确定性**的，不是抖动。
3. 宿主侧能力是有的（同一 asar 的既证事实，`.tmp/b40/probe/probe-result.json`）：`M0_shape.hasCreate:true` / `hasRename:true`；`M1` `create({sessionId:'tab-0123456789abcdef',agentPreset:'chat'})` → `{"sessionId":"tab-0123456789abcdef","agentPreset":"chat"}`，即宿主支持调用方指定 id。
4. **根因定位（推断，未在活进程内证实）**：插件没有把 `sessionController` 写进 `inject`。`src/index.ts:78` = `export const inject = ['webServer', 'connection']`；同一个文件 `:274` = `sessionAdopter: hostSessionAdopterOf(() => ctx.sessionController)`。旁证：同 profile 里另一个**能工作**的插件用空注入 + 显式取用器读同一个服务——`dsh-codex-subscription/lib/index.js`：`const inject = []` 且 `controller: () => ctx.get?.("sessionController")`。修复方向（本批**未改**）：把 `'sessionController'` 加进 `src/index.ts:78` 的 `inject`，或改走 `ctx.get('sessionController')`——两者都会影响插件激活契约，属产品改动。
5. **反向对照**：删掉声明文件之后，下一个周期（`14:32:32.418Z`）的 `state.json` 变成 `"chatAdopt": null`（`sync/bootstrap.ts:525-530`「真干净」分支），**同一相位同一进程**。这证明相位本身每轮都在跑、且错误确实是被那个声明文件触发的。

#### 15.27.4 清理证明

| 对象 | 动作 | 结果 |
| --- | --- | --- |
| 宿主会话 `~/.dsh/sessions/<slug>/tab-3edaa930108b4dc9/` | 从未创建，无需删除 | 全盘 `sessions/**/tab-*` 目录 **0** 个；会话 id 列表前后**逐行相同** |
| `chats/tab-3edaa930108b4dc9/{session.jsonl,meta.json}` 与 `chats/index.jsonl` | 从未创建 | `chats/` 目录**不存在**；`git ls-files` 无 `chats/` 条目 |
| `chat-declarations/tab-3edaa930108b4dc9.json` | 删除 → `GitRepoV2Port.addPaths` → `commit('[v2] sync 0 days')` → `pushMain` → `fetchMain` | 提交 **`cf21a76d39e71130b4a338ef352e9237d9281394`**（`1 file changed, 1 deletion(-)`）；`remoteAfter == head == origin/main == cf21a76`，`aheadBehind {0,0}`；磁盘上文件与 `chat-declarations/` 目录都已消失（`.tmp/b41/cleanup.out`） |
| 用户既有会话 | 只读计数 | `session.v4.jsonl.zstd` 目录 **1106 → 1106**（`785 + 314 + 7` 分目录计数前后相同；id 列表 `Compare-Object` 差异 0；两份快照各 42,255 B 且逐字节相同，`.tmp/b41/session-ids-{before,after}.txt`） |
| 同步克隆 | 前后对比 | `git ls-files` **13 → 13** 个文件，工作树 `git status --porcelain` 空，目录只剩 `.git` / `chat-requests` / `devices` / `timeline`（= 本轮开始前的树） |

#### 15.27.5 未验证 / 未做的边界

1. **`ctx.sessionController` 为 `undefined` 这一条只在代码层与错误码上成立**：没有在活进程内打印过 `typeof ctx.sessionController`（那需要重启 DSH 或改插件暴露诊断，本轮两者都被禁止）。`inject` 缺失与 `E_HOST_UNAVAILABLE` 的因果是**最强推断**，不是直接观测。
2. **fetch/fast-forward 那一腿没有被本轮走过**：平板不可达，声明是直接写进桌面自己那份工作副本再推的（`git status` 全程干净），所以「平板 push → 桌面 pull/ff → 采纳」里的 fetch/ff 段仍未实测（b39 的 `alignWorktree` 只在离线夹具里验过）。
3. **没有一帧 GUI 证据**：面板那行 `<冻结句子>（E_HOST_UNAVAILABLE）` 与 `state.json` 是否同时上屏，本轮没有打开面板核对（`state.json` 有记录）。
4. **没有真机**：平板侧的声明写入（tmp → 回读 → rename → 终态回读）依旧只有源码与单测。
5. 缺陷只登记、未修：`packages/dsh-dots/src/index.ts:78`（`inject` 缺 `sessionController`）与 `:274`（裸 `ctx.sessionController` 读取）——修复必须重启 DSH 才能验证，属下一批。

### 15.28 b42/b43 `sessionController` 免 inject 解析：根因、修法与离线复证（2026-12-05；append-only，不改写 §15.1–§15.27）

**结论**：§15.27 的 `E_HOST_UNAVAILABLE` 根因是插件 `inject` 未声明 `sessionController`、而两处接缝用裸 `ctx.sessionController` 读它；修法是把**唯一**读法改成 `ctx.get('sessionController')`，`inject` 保持 `['webServer','connection']` 不变。§15.27.5 第 1 条的"最强推断"升级为**安装源码可证 + 进程内实测**；但**活宿主仍未加载本修复**（§15.28.5），"重启后声明真的被采纳"仍是用户的下一步。

#### 15.28.1 机制（安装的 `@deepseek-ai/cordis` 4.1.0；源码锚点 + 进程内实测）

1. **裸读路径**：`reflect.ts:152` 先构造 `cannot get property "<prop>" without inject`；代理只查 `fiber.committed`（`:167`），而它只含 `inject` 项（`fiber.ts:196`、`:682`；`_checkImpl` 只对 `Object.keys(this.inject)` 调用，`fiber.ts:603-615`、`:617-628`、`reflect.ts:340`）；查不到就逐级向父 fiber 走，走到根 fiber（`reflect.ts:176`）后抛（`:181-183`）。
2. **拓扑细节（独立评审实测补正）**：这条走链会经过**祖先 fiber**，所以"某一级祖先恰好 inject 了它"时裸读也能成功。本插件自身 `inject` 只有两项，且本机宿主链两轮实测只报 `E_HOST_UNAVAILABLE`——即这条链上确实拿不到服务。§15.27.5 的推断因此成立，但"裸读在任何 Cordis 拓扑下都必抛"是过强说法；本批的代码注释按前一种写法修正（不再写"必然抛"）。
3. **`ctx.get(name)` 是官方免 inject 取值口**：接口文档原文 "Read a service from the store **without the inject requirement**"（`reflect.ts:9-19`），实现 `:239-257`；由 `mixin('reflect', ['get', …])` 装到每个 ctx（`:233`）并 `bind` 到反射服务（`:398`），所以可用且 `this` 不丢；服务缺席或提供者 fiber 非 ACTIVE 时返回 `undefined`（`:251-256`），不抛。
4. **链路闭合**：裸读抛 → `chats/adopt.ts:520-527` 吞成 null → `:532-533` 报 `E_HOST_UNAVAILABLE` → `SYSTEMIC_CODES` 整轮短路、不入闩、下一轮再试（与 §15.27.3 两轮同码一致）。

#### 15.28.2 修法（模块 `mod-plugin-session-controller-get`，只动 `src/index.ts` 与其 `dist`）

- 新增 `sessionControllerOf(ctx)`：**只有一条读法** `ctx.get('sessionController')`；没有 `ctx.get`、或它抛错，一律当缺席（null）——**不再有任何裸读兜底**。
- `HostContext` 里删掉 `sessionController?:` 字段：它不是 `inject` 项，声明成属性只会诱导下一次裸读（注释里写明理由）。
- 两处接缝（`promptSessionController`、`sessionAdopter`）都改走它；仍是每次调用惰性解析，服务晚挂载可用。
- `inject` 不变：加进去等于让整个插件激活依赖这个可选服务，且会打红两条钉住的活断言（`activation-first-pull.test.mjs:334`、`confirm-gate.test.mjs:208`）。
- **更正 §15.27.4 第 4 条的一句错话**：`dsh-codex-subscription` **不是空注入**（它的 `inject` 是 7 个必需服务），它只是用 `ctx.get?.("sessionController")` 读可选服务；两处共享的是**读法**，不是空注入。b42 评审首先指出，本批按其证据采信并写死。

#### 15.28.3 红-绿证据（独立执行车道复跑，测试文件为最终版）

- **红**：整个包复制到 `.tmp/b43/red/pkg`，只把 `src/index.ts`（blob `870874a3…`）与 `dist/index.js`（blob `e8a6ad06…`）换回 `c0397fb` 的字节（复算 git blob SHA-1 与 `c0397fb` 一致），测试文件保持最终版（SHA-256 `5933A99A…`，28,233 B）⇒ `node --test test/chat-adopt-host-resolution.test.mjs`：**4 tests / 0 pass / 4 fail / exit 1**，四个用例全红：
  - `CAH-01` `声明必须被采纳；裸读次数=1`（0 !== 1）
  - `CAH-02` `采纳相位必须真的经 ctx.get 解析 controller`
  - `CAH-03` `发货产物必须出现 sessionControllerOf(...) 调用`
  - `CAH-04` `missing：没有可用 ctx.get 时不许当成已采纳`（1 !== 0，canary 让"退回裸读"变成可观测的成功）
- **绿**：同一测试文件在真树 ⇒ **4 / 4 pass / exit 0**。
- **用例性质（不夸大）**：CAH-01/03/04 是缺陷复现；CAH-02 是负向护栏，但它的"确实经 `ctx.get` 解析过"断言在旧代码下也为空，所以同样在 `c0397fb` 上红——文件头已如实写明。
- 捕获：`.tmp/b43/red/{red-run-final.out,green-run-final.out,RESULT.md}`、`.tmp/b43/gates/new-test-final.out`。

#### 15.28.4 门闸（设计师自跑，最终树）

| 门 | 结果 | 捕获 |
| --- | --- | --- |
| 插件套件 `node --test "test/*.test.mjs"`（cwd `packages/dsh-dots`） | **1,239 / 1,237 pass / 0 fail / 2 skip**，exit 0（b40 基线 1,235 / 1,233 / 0 / 2 ⇒ +4，全来自新文件） | `.tmp/b43/gates/plugin-suite-final3.out` |
| `node scripts/build.mjs` | exit 0；`dist` 81 文件；`dist/index.js` mtime `07:21:17.1Z` 晚于 `src/index.ts` `07:21:08.3Z` | `.tmp/b43/gates/build.out` |
| `tsc -p packages/dsh-dots/tsconfig.json --noEmit` | exit 0（无输出，捕获 0 B） | `.tmp/b43/gates/tsc-noemit-final.out` |
| 新文件单跑 | 4 / 4 pass / exit 0 | `.tmp/b43/gates/new-test-final.out` |

- **断言**：HEAD 101 个测试文件 / **7,181** 个 `assert.`（按出现次数 `-AllMatches`）→ 102 / **7,243**（**+62，全在新文件**）；既有测试文件 **0** 改动；**weakened 0 / deleted 0**（HEAD 上的活断言一条没动）。
- **批内自查**：新文件里 b42 留下的 2 条永真空断言（替身不可达）被替换成真断言；CAH-03 的否定钉从"未保护裸读"收紧为"任何裸读"；新增 CAH-04 canary；这些都不在 HEAD 上，已逐条列在评审里。
- App 侧零改动 ⇒ App 套件不是本批门闸（同 b33/b37 判例）。

#### 15.28.5 未验证 —— 活宿主仍未加载本修复

- `~/.dsh/dots/host-load.json`：`pid 4412`（进程启动 2026-12-04 20:41:55，**同一进程**），但 `loadedAt` 在 `2026-12-05T06:52:21.475Z`（本地 14:52:21）被重写过，`distBuiltAt 2026-12-04T15:08:59.019Z` = 那一刻磁盘上 b42 重建的 dist mtime。
- 这**不能**证明新代码在跑：`distBuiltAt` 是落戳瞬间的 `statSync` 结果（`hostLoad.ts:40-42` 自己写明"同进程二次激活会读到新 mtime"），而 `cordis-plugin-loader` 的 `import()` 走 Node ESM loader、无 cache-busting；pid 未变说明那是**同进程二次激活**，不是进程替换。
- 所以与 §15.27 相同：`E_HOST_UNAVAILABLE` 会不会消失、声明会不会被采纳，**只能由用户重启 DSH 后验证**。本轮未重启、未创建任何产品会话、未写 `~/.dsh`（见 §15.28.6）。
- **重启后的唯一判据（用户的步骤，不是本轮结论）**：`~/.dsh/dots/state.json` 的 `chatAdopt` 不再出现 `E_HOST_UNAVAILABLE`，且 `~/.dsh/sessions/**/<tab-id>/` 与 `chats/<tab-id>/` 真的出现。本轮 `state.json` 里 `chatAdopt: null` 只表示仓库里没有声明文件（§15.27 已清理）。
- 仍未做：平板/真机端到端（平板写声明 → 桌面 pull/ff → 采纳）；活进程内 `ctx.get` 的直接观测；`promptSessionController` 那条 RPC 接缝的端到端（本批只证接线与对称修改，未跑 RPC 调用）。

#### 15.28.6 清理与不变式

| 对象 | 前后 | 证据 |
| --- | --- | --- |
| 宿主会话目录 | **1,119 → 1,120**；`tab-*` **0** 个 | 新增的 1 个是普通 UUID 目录 `61bf8c4b-…`（mtime 15:12:59 本地、仍在写），是 DSH 为本轮进行中的对话自己建的，不是产品会话；本批命令没有创建任何会话 |
| 同步克隆 `~/.dsh/dots/repos/83b24a6a05769119/git-repo` | 未变 | `git status --porcelain` 空；`HEAD == origin/main == dd40188`；`git ls-files` **13**；无 `chat-declarations/`、无 `chats/` |
| 设置 / 凭据 / 安全启动器 | 未读写改 | 只读了 `settings.json` / `state.json` / `host-load.json` |
| 工作树 | 未提交 | `M src/index.ts`、`M dist/index.js`、`M docs/VERIFICATION.md`、`M docs/MODULES.md`、新测试文件（`??`）、`docs/REVIEW-b42.md`（`??`，已标注关闭）、`docs/REVIEW-b43.md`（`??`）；**未 commit、未 tag、未 push** |

#### 15.28.7 评审

`docs/REVIEW-b43.md`（独立只读评审，`dsh-opencode-go/deepseek-v4.1-flash/high`，未写本批代码）：**`freeze — P0 0 / P1 0 / P2 0 / P3 3`**。三条 P3 都不是产品缺陷：① `promptSessionController` 的 RPC 接缝没有端到端断言（消费方 `sessionPrompt.ts` 已把抛错映射成 `E_SESSION_UNAVAILABLE`，helper 本身四路覆盖）；② 本节表格里的捕获指针与 mtime 过期；③ 工作树清单漏了 docs 改动。②③ 由设计师在 freeze 后按评审记录改正（同 b37/b39 做法，**未再送第四轮**），① 作为登记的残余保留（理由见评审）。评审另记一条调用纪律：插件套件必须在 `packages/dsh-dots` 下跑——从仓库根跑同一 glob 会因 4 个用例按 CWD 解析 `locale/zh.json` 而 `ENOENT`（本轮门闸用的就是正确 CWD）。

前一轮 `docs/REVIEW-b42.md` 是死在 Phase 0/1 之间的未完成评审，已在文件头标注**由 b43 关闭**，不作为判定。

### 15.29 b44 真机：重装后声明 UI 上线，平板 a–d 通过；桌面**采纳成功**（与 §15.28 的预期相反）（2026-12-05 17:35–18:12；append-only，不改写 §15.1–§15.28）

**结论**：机上是 `46d9470` 那一版（`updateTime` 2026-12-02 22:10:32.758），它的弹层**没有种类选择**，所以本批先构建 / 签名 / 装机再验。重装后 a / b / c / d 全通过；平板写的两份声明**被活宿主按 id 采纳**（两份 `~/.dsh/sessions/**/tab-*` 目录、preset 与 `kind` 一一对应、标题已 rename、其中两份都导出成 `chats/**`），`state.json` 全程 `chatAdopt: null`、**从未出现 `E_HOST_UNAVAILABLE`** —— 这与 §15.28.5 的"重启前不会采纳"相反。**不宣称修复已被加载**：`host-load.json` 仍是 `pid 4412` / `distBuiltAt 2026-12-04T15:08:59.019Z`，无法证明内存里是哪一版 dist，只能证明**这次它拿到了 `sessionController`**（§15.28.1 第 2 条的"祖先 fiber 恰好 inject"拓扑可能性无法排除）。

#### 15.29.1 装的是什么 / 为什么必须重装

| 事实 | 值 | 证据 |
| --- | --- | --- |
| 设备 / 应用 | `192.168.1.6:33023`，`com.itwill.schedule`，`versionCode` 仍 **1000014**（冻结，不能当证据） | `.tmp/b44/bm-before.txt` |
| 装前 `updateTime` | **1796220632758** = 2026-12-02 22:10:32.758，即 `46d9470` 那版 | `bm-before.txt` |
| 装前弹层实际长什么样 | 只有标题 + `TextInput`(hint `会话标题，最多 80 个字`) + 取消/创建，**没有** `纯云端对话` / `dots 对话` | `.tmp/b44/03-old-sheet.jpg`（`03-old-sheet.json` 的 bounds） |
| 旧版残留行 | 云端面板仍渲染 b38 的 `b38-tablet-create` + `已过期：24 小时内没有收到电脑的处理结果…` | `.tmp/b44/02-old-cloud.json` |
| 结论 | **必须重装**：`mod-app-chat-declaration-ui`（`49a828b`，12-03）不在机上 | 同上 |

**构建**（`apps/arkui-schedule/.build-logs/build-20261205-173828.log`，104,548 B，mtime 17:42:23 > 最新源码 17:38:2x）：
`Finished :entry:default@CompileArkTS... after 3 min 9 s 502 ms`，`UP-TO-DATE … CompileArkTS` 0，大写 `\bERROR\b` 0，`BUILD SUCCESSFUL in 3 min 43 s 818 ms`，`42 tasks / 40 executed`；包装脚本 `✓ 产物验收通过`（6,197,795 B，16 条目）。

| 产物 | 字节 | SHA256 |
| --- | --- | --- |
| 未签名 `entry-default-unsigned.hap` | 6,197,795 | `1A6A213FC9BB996071EC8570C1359F912F709F84951B9466F37EDE0C07F30260` |
| 已签名 `entry-default-unsigned-signed.hap` | **6,275,245** | `683E19327934BF64E828E5E9715D6D987B56D7E2FB1E6D64B63E88406A6A4DCE` |
| `dist-harmony/arkui-schedule-harmony-debug-signed.hap` | 6,223,189 | `2F3CA80E…` = **b36 的旧副本**（本批没传 `-Deliver`，没拿它装机） |

签名：`sign-hap.ps1 -AllowLegacyV1Key`，v2 材料仍缺 `.cer/.p7b`，用的是**已泄露的 v1 调试密钥**（`reproduce-only, never ship or publish`）；`signing/pass.txt`（24 B）打不开 v1 keystore，按 `signing/README.md` 记录的口令用 `-StorePass/-KeyPass` 传入（未打印、未写文件）。

**装机证明**：`hdc install -r` → `install bundle successfully.`；`updateTime` **1796220632758 → 1796463808351**（2026-12-05 17:43:28.351），设备 `date` 17:43:30 晚 2 s；`versionCode` / `fingerprint` 不变（已知冻结 + 同一调试证书）。装进去的 `ets/modules.abc`（3,559,744 B）逐串：`新建云端对话` 1、`纯云端对话` 1、`dots 对话` 5、`已写进共享仓库；电脑下次同步会建好这个会话` 1、`会话标题，最多 80 个字` 1；`新建请求` 0、`已请求，等电脑处理` 0、`已过期：24 小时内` 0。

#### 15.29.2 平板 a–d（每次点击的坐标都来自当帧 `uitest dumpLayout` 的 bounds）

- **a verified**：`11-cloud.json` 有 `Button "新建云端对话"` `[608,1106][1562,1201]` `clickable=true enabled=true`；点中心 `1085,1153` → `12-sheet.json`：标题 `新建云端对话` `[268,653][1332,719]`、`TextInput` `[268,748][1333,843]`、种类 `纯云端对话` `[268,871][791,966]` / `dots 对话` `[810,871][1333,966]`、`取消` / `创建`。截图 `11-cloud.jpg`、`12-sheet.jpg`。
- **b verified**：`19-typed2.json` 的 `TextInput text="b44-cloud-check"`，点 `创建`（中心 `1071,1042`）后 `20-submitted2.json` 立刻出现两行：`b44-cloud-check` + **`已写进共享仓库；电脑下次同步会建好这个会话`**（`20-submitted2.jpg`，17:52）。**没有**"等电脑同意 / 已请求"字样；桌面此时还没拉到任何东西（第一次 ff 在 17:52:23）。另一条（kind=dots）同样立刻出现在 **dots 分段**（`16-dots-pane.json`：`b44-decl-check` + `2026-12-05 17:48 · 0 条消息`，`16-dots-pane.jpg`）——即"立刻出现"成立，**列表归属由 kind 决定**。
- **c verified**：设备 `chat-declarations/tab-5db5f6d11a71336f.json` **142 B**、末字节 `0x0A`、七个键、sha256 `D801C149E79B7354085FCFF92DF3F6C66F88F65C2799C34D788FA14FBD3B9ACE`；桌面同步克隆 `~/.dsh/dots/repos/83b24a6a05769119/git-repo` 里同一路径**逐字节相同**（142 B / 同一 sha256 / 同一 LF）。平板推送的提交 **`036d7d4`**（author `我`，17:48:41，`1 file changed, 1 insertion(+)`）被桌面 fetch 到 `refs/remotes/origin/main`（refs mtime 17:52:23）并 ff 进 HEAD，所以"推上远端"是**由远端 ref 变化证明的**，不是只看本地。
- **d verified**：点声明行 → `17-detail.json`：`云端会话` / `只读` / `这是从 Git 同步来的只读会话，不能在这里继续对话` / **`这个会话的内容还没同步过来`** / `已写进共享仓库；电脑下次同步会建好这个会话`，只有 `返回列表` 与 `在电脑上继续`，**无输入框、无消息数**（`17-detail.jpg`）。导出侧同口径：`chats/<id>/meta.json` 的 `messageCount: 0`，`session.jsonl` 只有 header + 三条 policy + `session/title` 事件，没有一条消息。

#### 15.29.3 桌面拿它做了什么：**采纳成功**（与派单预期相反，按 artefact 写）

| 时刻（本地） | 事实 | 证据 |
| --- | --- | --- |
| 17:52:23.605 | 宿主建会话 `~/.dsh/sessions/--C-Users-GWL-.dsh-profiles-desktop--/tab-5db5f6d11a71336f/`，header `agentPreset:"dots"`（= 声明的 kind），cwd 为宿主默认 `…\.dsh\profiles\desktop` | 解码 `session.v4.jsonl.zstd`（466 B，zstd 帧流） |
| 17:57:23.339 | 同上，`tab-2ebaed4487652e01`，`agentPreset:"chat"` | 解码 |
| 17:57:25 / 18:02:24 | `rename` 生效：`session/title` 事件 `{"title":"b44-decl-check"…}`，导出 `chats/index.jsonl` 两行 title 正确、`messageCount:0` | `chats/tab-5db5…/session.jsonl`、`index.jsonl` |
| 全程 | `state.json` `chatAdopt` **始终 `null`**、没有 `E_HOST_UNAVAILABLE`；`lastSyncAt`（UTC）依次 `09:47:42Z` / `09:52:43Z` / `09:57:45Z` / `10:02:44Z` | `~/.dsh/dots/state.json` |

**为什么 `state.json` 什么都没有**：`recordChatAdopt()` 只在"有冻结码或码集变化"时落盘（`packages/dsh-dots/src/sync/bootstrap.ts:519-535`），**成功采纳（零码）不写任何东西**。所以 `chatAdopt: null` 既可能是"没有声明"，也可能是"全部采纳成功"——本轮是后者。这是观测面的缺口（见 D-2），不是失败；**不能**拿 `state.json` 当失败证据。

`host-load.json` 仍是 `pid 4412` / `distBuiltAt 2026-12-04T15:08:59.019Z`（进程启动 2026-12-04 20:41:55，未重启）。本批**不重启 DSH**，因此"内存里到底是哪一版 dist / 修复是否已加载"**未证明**；只证明这一轮的活宿主**解析到了 `sessionController`**。§15.28.5 的"重启前一定会 `E_HOST_UNAVAILABLE`"因此**被本轮实测推翻**（至少在本机、本拓扑下）。

#### 15.29.4 本轮发现的缺陷（只登记，不改）

- **D-1（P2，平板 UI）种类选择的选中态是反的**：从"云端对话"打开弹层、不动任何按钮时，白色胶囊画在 **`dots 对话`** 一边，而写出的声明是 `kind:"chat"`；点一下 `dots 对话` 后白色胶囊移到 `纯云端对话` 一边，再提交则写出 `kind:"dots"`。即**高亮的是没被选中的那一段**。逐帧：`12-sheet.jpg`（未点，白在右）+ `tab-2ebaed…json` 的 `kind:"chat"` vs `13b/13f`（点过后，白在左）+ `tab-5db5…json` 的 `kind:"dots"`。源码锚点：`components/ChatCreateSheet.ets:104`、`:120` 用 `variant: secondary / ghost` 表达选中，而 `components/ActionButton.ets:81-89` 里 `secondary = control_fill`、`ghost = surface`（白）——**白色反而是 ghost**。默认值与写入值都是对的，错的只是视觉。
- **D-2（P3，观测）成功采纳在 `state.json` / 面板上没有痕迹**：`bootstrap.ts:519-535` 的 early-return；运维无法从状态文件区分"没有声明"和"已采纳"。本批两次成功采纳都只能从会话目录与 `chats/**` 反推。
- **D-3（P3，卫生）两轮 prune 之后设备上留下空目录**：`chat-declarations/` 与 `chats/tab-*/` 是空壳（git 不跟踪空目录），`chats/` 目录本身还在；不影响列表（列表读 `chats/index.jsonl`，已不存在）。
- 旧版残留的 b38 请求行（`chat-requests/cr-50e930951c08b470*.json`）仍在设备应用数据里，新版的 `chat-requests` UI 已删除，**不再渲染**；本批没动它（不是本轮产物）。

#### 15.29.5 清理与不变式

| 对象 | 动作 | 结果 |
| --- | --- | --- |
| 两份声明 | 平板在拉到 `chats/<id>/meta.json` 后按两轮 reconcile 自行剪除（第一轮删文件、第二轮清记录） | 设备 `chat-declarations/` 空；`chat-declarations-pending.json` = `{"entries":[]}` |
| `chats/**`（两份测试转写）与残留声明 | 桌面侧 `git rm -r chats chat-declarations` → commit **`9dc7f35`**（author `dsh-dots`，7 files / 42 deletions）→ **push `b300600..9dc7f35`**（GITEE 回显 `main -> main`） | 克隆 `HEAD == origin/main == 9dc7f35`，`git status` 空，`git ls-files` **13**，目录 `.git / chat-requests / devices / timeline`（= 本轮开始前） |
| 平板是否复活声明 | 清理后两次下拉 + 一次自动周期 | 设备 `HEAD = 9dc7f35`、声明目录空、journal 空，**没有新声明提交**（不会复活：journal 已出队） |
| 宿主会话 | 删除本轮创建的 `tab-5db5…` / `tab-2ebaed…` 两个目录 | `session.v4.jsonl.zstd` 计数 **1121 →（测试中 1122/1123）→ 1121**；`tab-*` 目录 **0** |
| 用户其余数据 | 只读计数 | 克隆 13 个跟踪文件与 `timeline/`、`devices/` 内容未变；未改设置 / 凭据 / 安全启动器 |
| 应用状态 | 最终帧 | 云端面板回到空态 `还没有云端对话`（`21-final.json` / `21-final.jpg`） |

**历史里留下的**：平板测试提交 `036d7d4` 与桌面导出提交 `c388e5d` / `b300600` 仍在已推送历史里（不回滚、不改写）；删除提交 `9dc7f35` 是它们的反向提交。

#### 15.29.6 未验证 / 边界

1. **内存里是哪一版 dist、修复是否真的被加载**：pid 4412 未重启，`host-load.json` 的 `distBuiltAt` 早于 `8c080a3` 的提交时间，但采纳确实成功——两种解释（in-process 二次激活真加载了新 dist / 该拓扑下裸读可用）**都未被证伪**。
2. **重启后的行为**：若下次重启加载的是 b43 构建，采纳应继续成立；本批没有重启，无法验证"修复是否必要"。
3. **D-1 的根因**未定位到是主题色映射还是 `@Prop` 刷新顺序；只证明了"看得到的高亮 ≠ 实际 kind"。
4. 计时：桌面每 5 分钟周期真实存在（`lastSyncAt` 四跳），但"声明进入工作树 → 被采纳"发生在本轮 **同一次** 周期内；§15.27.5 第 2 条"fetch/ff 段未实测"本轮**已实测**（`036d7d4` 被 fetch + ff + 采纳 + 导出，一条链）。
5. `.tmp/b44/**` 为证据目录（gitignore），未提交。

#### 15.29.7 评审

`planner-b44/review-b44`（独立只读评审，`dsh-opencode-go/deepseek-v4.1-flash/high`，未写本批任何文件）：**`freeze-with-fixes — P0 0 / P1 0 / P2 0 / P3 2`**。两条 P3 都是本节数字笔误，**在评审返回前已各自改正**：① 构建日志 mtime 写成 17:42:12，实际 17:42:23；② `lastSyncAt` 四个值被写成带 `Z` 的本地时间，实际 `state.json` 存的是 UTC（`09:47:42Z / 09:52:43Z / 09:57:45Z / 10:02:44Z`）。评审确认 10 项可查项全 VERIFIED（含 `036d7d4` 的作者/字节、`9dc7f35` 的 7 文件 42 删除、克隆 13 个跟踪文件、两份导出的 title/preset/messageCount、6 张截图齐全），并把设备侧三项（journal 为空、设备 HEAD、第二轮 prune）标为 UNVERIFIABLE——那三项只有设备读数，桌面没有对应 artefact，本轮**不**把它们升级为桌面证据。评审自身会话让它计数时看到 1122 个会话文件：多出的一个是**评审会话自己**（18:10:39 创建），扣除后 1121 与本表一致。

### 15.30 b45 批次：新建弹层的种类高亮曾是反的（b44 D-1）——按「相对所在底色」取值修好（2026-12-05 19:xx；append-only，不改写 §15.1–§15.29）

**结论**：b44 的 D-1 不是「映射写反了」而是**同一档位在两种底色上**：`ChatCreateSheet.ets:104,120`（HEAD）用 `secondary` 画选中、
`ghost` 画未选中，而 `ActionButton.ets:81-89` 里 `secondary = control_fill`（#F1F3F5）、`ghost = surface`（#FFFFFF）；弹层自己的
底色就是 `#F1F3F5`（`uitest dumpLayout` `.tmp/b44/12-sheet.json` 的 `SheetPage`），于是选中的一段与底色合并、白色胶囊落在未选中一侧。
修法 = 按「相对所在底色」取值：**选中 `ghost`（白胶囊 + 品牌字）、未选中 `secondary`（与弹层底色同色）**，白底页上的分段
（`pages/Chats.ets:408/425`）保持原样。默认值与写出的 `kind` 一个字节没动。

**门闸（merged tree，Designer 复跑）**：App 套件 **3,694 / 3,694 pass / 0 fail / 0 skip**（exit 0）；目标文件
`chatDeclarationUi.test.mjs` 12/12；`validate-app` 8/8；`tsc` exit 0；**Rule 9** `build-20261205-191013.log`（104,647 B，mtime
19:25:03.779；`Finished :entry:default@CompileArkTS... after 7 min 31 s 277 ms`、`UP-TO-DATE … CompileArkTS` **0**、`\bERROR\b` **0**、
`BUILD SUCCESSFUL in 12 min 20 s 780 ms`；HAP 6,217,975 B @19:24:51）。**更正（合并评审 P3-4）**：作者原先写「`modules.abc` 的 ArkTS
缓存含两条 `'ghost' : 'secondary'`」——**该句不成立**：抽出的 abc（3,574,076 B）对该子串 0 命中，里面的 `ghost` / `secondary`
属于无关样式对象，不能归到 `ChatCreateSheet`。b45 的方向由「修好的源码（blob `9709eb61…`）+ 12/12 测试 + 旧字节红证」证明，
不由 HAP 字节证明；Rule 9 不受影响（修好的源码早于构建）。
b45 自己那一跑在隔离 worktree 里是 **3,675 / 513 suite / 0 fail / 0 skip**（HEAD 基线 3,674 ⇒ +1 = CDU-02b），并保留一条红证：
旧组件字节（`97db8f3e…`）下 CDU-02b 红（actual `surface` / expected `control_fill`），改后 12/12 绿。

**评审**：`docs/REVIEW-b45.md`（独立只读，`planner-b45/review-b45`）：`freeze-with-fixes — P0 0 / P1 0 / P2 1 / P3 4`；P2-1 是
「按 blob 冻结」（`9709eb61…` / `b4f8a310…`），P3-1/2 是测试强度的假通过，P3-3 是深色模式/教义缺位，P3-4 是无效套件运行。

**未验证**：真机观感（本批**没有**重新装机，b44 的照片是修前状态）；深色模式下的弹层底色；包装脚本的 exit code
（devecocli 在 BUILD SUCCESSFUL 后挂住，日志完整但进程没返回）；`entry/build` 里被删掉的 `CompileArkTS` 缓存目录让下一次构建
必须真编译（无源码影响）；清理欠账：`git worktree remove .tmp/b45/iso`。

### 15.31 b46 批次：新建路径文案不再把电脑写成建造方（2026-12-05 19:xx；append-only）

**结论**：旧现状句 `已写进共享仓库；电脑下次同步会建好这个会话`（`model/chatDeclaration.ts:62`，驱动两段列表行、两个成功 toast 与
`ChatDetail` 的声明行正文）把电脑写成**内容出现的执行者**，读起来像在等一道从不存在的手续。新句 `已创建；内容会随后台同步到达`
只陈述两件事：平板这一侧已经把会话建出来（写声明 + 仓库外的本机记录），内容随后台同步到达。同批改掉
`由电脑在同步后执行创建`（`pages/Chats.ets:88` / `panes/CloudChatPane.ets:64`）与 `…选「dots 对话」声明`（`panes/DotsPane.ets:66`）；
保留本来就是电脑方向的事实句。协议、状态机、`chat-declarations/**` 字节一律未动。

**断言**：+31（新守卫 `chatCreateCopy.test.mjs` 29 条 + `cloudCopyParity` PC-06 2 条）；retarget 12 处（`chatDeclaration` DCL-32、
`chatList` CL-10、`chatDeclarationUi` CDU-06/07、`emptyStateDoctrine` 3 处、`homeEntries`、`cloudCopyParity` PC-01/03）。
**逐条复核见 `docs/REVIEW-b47-merged.md` §4**：11 处 equivalent、1 处 strengthened（`emptyStateDoctrine:180` 多钉一句）、
**weakened 0 / deleted 0**；作者原写的「strengthened 3 / equivalent 9」按评审复算不成立，已更正。红证三段：守卫在 HEAD 4/7 红、在 `182e200` 的干净 worktree 里 4/7 红
（`.tmp/b46/red-guard-head-worktree.out`）、改后 7/7 绿；评审另跑 7 guards 144/144。

**门闸（merged tree，Designer 复跑）**：App 套件 **3,694 / 3,694 / 0 / 0**（exit 0）；`validate-app` 8/8（70/679/936/12/2）；
`tsc` exit 0；**Rule 9** 同 `build-20261205-191013.log`（覆盖 b46 最新源码 18:50:17 < 19:25:03；`modules.abc` 含新句 ×1）。

**评审**：`docs/REVIEW-b46.md`（独立只读）：`freeze-with-fixes — P0 0 / P1 4 / P2 1 / P3 5`。P1-1（无构建日志）由 §15.31 上方的
共用 Rule 9 日志关闭（b46 自己的增量跑是 `CompileArkTS` UP-TO-DATE，**不算**）；P1-2（缺 §7.28 / 本节）由本次补写关闭；
P1-3a/3b 已由 b46 在冻结前修好；P2（`已创建` 的完成时态）保留为**产品文案决定**，备选 `已在本机创建` 登记为未决。

**未验证**：真机文案 / toast（本批无装机）；`CHAT-APP.md` §5 的 b47 增量同波改写。

### 15.32 b47 批次：会话页对齐 chat demo——消息形状 / 打开位置 / 底部按种类二选一（2026-12-05 19:xx；append-only）

**参考物**：`deepseek-ai/chat-demo`（MIT）的 `main` 分支实读（`src/components/sider/*`、`session/Welcome.tsx`、
`messages/{UserMessage,AssistantMessage}.tsx`、`chatInput/ChatInput.tsx`、`src/i18n/zh.ts`）。元素清单与逐项差距表写在
`docs/CHAT-DEMO-INTEGRATION.md` §9（不是本文）。

**结论（做了什么）**：会话页的消息形状改成 demo 的样子——user 右侧 `brand_soft` 气泡（宽度上限 560vp）+ assistant 左侧整行 +
消息之间不画分隔线；打开会话停在最新一条（`Scroller` + `scrollEdge(Edge.Bottom)`，布局未完成时延后再滚一次）；页头副标题变成
`<种类> · 只读 · <时间>`；底部（demo 放输入区的位置）按种类二选一——**dots 会话**保留「在电脑上继续」（远程控制页；**b48C 起不再是 dots 独有**，见本节末更正），**云端会话**只渲染一句事实 `本页只读：这条会话的消息由电脑上的 DSH 写入；这里显示已经同步过来的记录。`
（`model/chatConversation.READ_ONLY_SLOT_NOTE`）。（**b48C 更正**：见本节末——两种会话都有出口，差别只是 dots 的按实例工具授权。）
种类来源只有两处 store 公开事实：`loadChat` 顺带返回的 `preset`（同一份
`session.jsonl`，零额外读盘）与 `declarationPresetOf(id)`（声明目录）；读不到就留在云端（fail-closed：dots 的能力入口不会因一次
读失败而出现），**不读** `chats/index.jsonl` 的 `kind`。

**没做什么（故意）**：输入框 / 发送键 / 流式 / 打字机（平板没有把消息送进会话的通道——设计见 `docs/CHAT-SEND-PATH.md` §1；chat 工具
隔离已于 **b48B 接线**（`packages/dsh-dots/src/chatPreset/guard.ts` + `cordis.patch.yml` 的 `chat-tool-guard` 行，见 §15.34），但那是发送的
**安全前提**，不是发送通道本身：该行只在下次 DSH 启动后生效，且装配失败按 fail-closed 让 chat 会话建不起来；代码里由
`chatDemoAlign.test.mjs` CDA-10 钉住「没有正在输入 / 正在生成 / typing / setInterval」）；
时间分组（要改 `chatHideWriteScope` WS-07 这条活断言）；Markdown 渲染、自动标题、重命名、分支、重新生成（都要渲染器或写通道）。

**门闸（merged tree；合并评审 P2-2/P3-10 修完后的终态，Designer 复跑 20:1x）**：App 套件 **3,694 / 3,694 / 0 / 0**（本批新增 **74** 条断言全在新文件——作者首版写 61 是漏算，合并评审复算为 70，P2-2/P3-10 修复又加 4 条；既有测试文件 0 改动：strengthened 0 / equivalent 0 /
weakened 0 / deleted 0）；目标测试 `chatDemoAlign.test.mjs` **11/11**；`validate-app` 8/8（70/679/936/12/2）；`tsc` exit 0；
**Rule 9** `build-20261205-201351.log`（104,400 B，mtime **20:17:58.820** > 最新源码 **20:11:13.098**：
`Finished :entry:default@CompileArkTS... after 3 min 18 s 447 ms` ×1、`UP-TO-DATE … CompileArkTS` **0**、`\bERROR\b` **0**、
`BUILD SUCCESSFUL in 3 min 58 s 821 ms`；HAP **6,218,497 B** @20:17:47；包装脚本 `✓ 产物验收通过`）。红证重生成：**12 条**形状断言
对 `git show 182e200:` 的 `ChatDetail.ets` / `chatStore.ets` **12/12 红**、反向断言（无假流式）两侧都绿
（`.tmp/b47/red-proof.out`；首版把 UTF-16LE 的临时文件按 UTF-8 读，红证因此是空的——合并评审 P2-3 指出后已改为直接读 `git show`）。

**取舍（登记，不改）**：① ~~云端会话**失去**原来那条「在电脑上继续」出口~~（**b48C 已推翻，见本节末的更正**）；想恢复 dots-only 已经
**不是一行翻转**（`remoteEntryVisible` 已删除）：要把该函数连同 `ChatDetail.ets` 的按种类分支一起加回，且会把远程控制重新从云端拿掉。② `loadChat` 真正失败（IO 错误、声明不在）时种类保持未读出 ⇒ 底部**什么都不
渲染**（fail-closed），dots 会话在错误页也因此没有远程出口。③ `scrollToLatest` 在 80 ms 处再滚一次：用户若在这 80 ms 内开始上滑会被
拉回底部。④ 底部说明句里的「同步」是陈述，不是按钮；本页仍然没有任何同步 / 导出入口。

**评审**：**独立只读评审** `docs/REVIEW-b47-merged.md`（`planner-b47/review-b47-merged`，路由 `dsh-opencode-go` /
`deepseek-v4.1-flash` / high，只写了该文件）：**`freeze-with-fixes — P0 0 / P1 0 / P2 4 / P3 11`**，并独立复跑门闸
（3,694/3,694/0/0、8/8、tsc 0），确认 weakened 0 / deleted 0、当时的 dots-only 闸（b48C 已推翻）、fail-closed、`tab-` 限定与「`loadChat` 的 preset
不额外读盘」。按它修掉的：**P2-2**（底部只在真有可读消息时渲染——声明未同步态/空态不再说「这里显示已经同步过来的记录」）、
**P3-10**（每次 `load()` 重置种类，失败重试不再保留 dots 的能力入口）、**P3-5/P3-6**（注释指向 `declarationPresetOf`、拆开粘在签名上的 `try`）。
仍开放：**P2-1**（`已创建` 的时态，属 b46 的文案决定，备选 `已在本机创建` 未决）、P3-7/8/9/11（注释与文档级；数字类已更正）。
`docs/REVIEW-b47.md` 仍是**作者自审**，不冒充 freeze；`chatDemoAlign.test.mjs` 是作者写的守卫。

**未验证**：真机观感（气泡 / 气泡大字号 ×1.5 / 横屏 / 长会话首帧滚动）；`uitest` 未跑；平板未装机。

**b48C 更正（2026-12-06，按用户口径纠正；本节上面「底部按种类二选一」与取舍 ① 以此为准）**：b47 把「在电脑上继续」做成 dots 独有
是**错的**。用户口径：**云端对话与 dots 都能和远程 DSH 对话**，两者唯一差别是 dots 作为 agent 持有**按目标实例的远程控制工具授权**
（授权表里的真实权限，不是 UI 分配）。落地：新增纯模型 `model/remoteCapability.ts`（`remoteGateStateOf()` → `converse` / `dotsTool`，
不变式 I1–I8 由 `tools/test/remoteCapability.test.mjs` 9 tests / 33 assert. 钉住）；`model/chatConversation.remoteEntryVisible()` **删除**
（全仓命中 10 行 / 3 个文件 → 0）；`pages/ChatDetail.ets:714` 改成 `if (this.remoteGate().converse.visible)`，有目标时**两种会话**都渲染
`ContinueOnPc()`，没有目标时才渲染 `ReadOnlySlotNote()`；`remoteGate()`（`:617`）显式传 `grantsForTarget: []`（平板解析不到「地址属于
哪个实例」），本页不消费 `dotsTool`。`chatDemoAlign.test.mjs` 的 CDA-03/05/06 按此改写（8/11 红 → 20/20 绿，`.tmp/b48c/`）。
**本节没有新增构建证据**：Rule 9 由 Designer 在本模块之后统一跑。**订正（2026-12-06，本节写作时的那句「真机仍未装机、未观察」已被推翻）**：b48 的产物在该窗口内**已装机并观察**（见 §15.36 的真机验收记录）——但底部出口那两支仍**未观察**（唯一可进的会话 0 条消息），所以本节这一项按 `unverified` 保留。

### 15.33 b48A 批次：声明行改说「已在本机创建」——只承诺能证明的那一半（2026-12-06；append-only）

**结论**：`已创建；内容会随后台同步到达`（`model/chatDeclaration.ts` 的 `DECLARED_DETAIL`）承诺了会话身份已经存在，而身份是电脑侧
采纳时才铸出来的，采纳失败对平板不可见（无回执，`docs/CHAT-DECLARATION.md` §7.1）——那句话因此**不可证伪**。改为
`已在本机创建；内容会随后台同步到达`：前半句是平板能证明的事实（`chat-declarations/<id>.json` + 仓库外 journal），后半句陈述同步会
发生；两半都站得住，仍然不提电脑、不暗示审批。文件：`model/chatDeclaration.ts:67`（句子）+ `:55–66`（取舍注释）、
`pages/ChatDetail.ets:85,529`、`pages/panes/CloudChatPane.ets:63`（只跟随引用，句子仍只在模型里写一份）、`model/declarationJournal.ts:9`
（注释）。协议 / 声明字节 / 状态机 / `DECLARED_TITLE` 一字未动。

**断言**：4 条字面量钉子 retarget（`chatCreateCopy` CCP-03、`chatDeclaration` DCL-32、`chatDeclarationUi` CDU-06/07、`chatList` CL-10），
全部**等价**；strengthened 0 / weakened 0 / deleted 0（作者声明，本批文档未逐条复核）。

**门闸**：**本节没有复跑任何 app 门禁**——作者声明的 `tsc` exit 0、App 套件 3,694 / 3,694 / 0 / 0（517 suites）、`validate-app` 8/8、
定向 111/111 一律记 `unverified`。本节唯一复算的数字是断言计数：tracked 断言行 **16,004**（`HEAD` **15,987**，同一命令
`git grep -o "assert\." -- "apps/arkui-schedule/tools/test/*.test.mjs"`，差值 **+17** 全部来自 b48C 的 `chatDemoAlign`，本模块 **0** 条新断言）。

Rule 9（合并树，10:36–10:38 的一次 `build-harmony.ps1`）：日志 `apps/arkui-schedule/.build-logs/build-20261206-103600.log`，**104,396 B**，mtime
`2026-12-06 10:38:18.207` **晚于**最新被改的源码 `services/chatStore.ets` `10:32:39.460`；`Finished :entry:default@CompileArkTS... after 1 min 22 s 606 ms`
（**EXECUTED**；`UP-TO-DATE.*CompileArkTS` = **0**）、`\bERROR\b` = **0**、`BUILD SUCCESSFUL in 2 min 6 s 312 ms`、`42 tasks in total: 23 executed, 19 up-to-date`。
控制台尾 `.tmp/b48-rule9-r2/console-with-exit.out`（**3,789 B**）逐字含 `[overlay] applied=false`、`Exit code: 0`、`✓ 产物验收通过`；构建前后
`git status --porcelain` 的 sha256 相同（`98B5B83D…`）。产物：HAP **6,222,437 B** @10:38:05.094；`ets/modules.abc`（3,576,232 B）串计数
`已在本机创建；内容会随后台同步到达` **=1**、旧句 `已创建；内容会随后台同步到达` **=0**（`.tmp/b48-rule9-r2/hap/`）。本节只把这份日志当作
**这次合并树上的编译证据**；它同时覆盖 §15.34（不碰 `.ets`，本不需要）与 §15.35 的 `.ets` 改动。**ArkTS 绿 = 编译过；设备行为 `unverified`**。
作者的 `apps/arkui-schedule/.build-logs/build-20261206-085523.log` **不**作为合并树证据引用：那份 HAP 是在 overlay 被移除的过程中打包的
（`项目理解.md` §4.0i 的 incident），合并构建取代它；本节因此不引用它的任何字节数。

**评审**：`docs/REVIEW-b48.md`（待本批独立评审产出）。
**未验证**：**成功 toast**（真机**已装机**，见 §15.36；但那次没有创建会话，toast 未观察）；大字号 / 长句折行；`已在本机创建` 是否仍被用户读成「电脑上也有了」——这是产品文案判断，
不是可测事实。

### 15.34 b48B 批次：chat 工具隔离真正接线（`chat-tool-guard` 装配行）（2026-12-06；append-only）

> **b55（2026-12-06）已改形**：掩码改挂在 chat preset 自己的 scope 上（切换 / 热复用因此覆盖），见 `docs/MODULES.md` §7.42 与本节之后的 §15.41；本节保留 b48B 当时的事实，不覆盖、不改写。

**结论（交付了什么）**：`installChatToolDeny()` 从「没有生产调用者的函数」变成**有一条生产调用路径**。新增
`packages/dsh-dots/src/chatPreset/guard.ts`：`installChatToolGuard(ctx)` 在 chat preset **自己的 scope** 里注册 `agent/created` 监听器；
`guardChatAgent(agent)` 在该会话**自己的 agent scope** 上跑反算 deny + 可见集断言（不吞异常、不降级）；`apply()` 是 Cordis 入口。
`packages/dsh-dots/cordis.patch.yml` 的 chat preset `plugins` 新增 `chat-tool-guard` 行（`name: 'dsh-dots/chat-preset-guard'`，位置在
compaction 组之前），`package.json` 新增同名子路径导出 → `dist/chatPreset/guard.js`，`src/chatPreset/index.ts` 再导出并改头注释，
`dist/chatPreset/{guard,index}.js` 是产物。

**生效边界（不是「已生效」）**：这一行只在**下一次 DSH 启动**加载 chat preset 之后生效；**在 b48B 当时**，跑着的进程里 guard 还没执行过（b55 之后的状态见 §15.41）。装配不起来
（宿主 ctx 没有 `on()`、模块解析不到）⇒ preset `broken` ⇒ **chat 会话建不起来**；装配成功但隔离失败 ⇒ `agent/created` 监听器 reject
（serial 派发）⇒ **本次会话创建失败**。`standard` 会话的 scope 链里没有 chat preset scope，监听器**根本不会被调用**。

**本批复核的（`.tmp/b48b/REPORT.md` 及其捕获，本批重跑了便宜项）**：`packages/dsh-dots` 下 `node scripts/build.mjs` → **EXIT=0**；`dist/**` **82/82** 文件
哈希前后完全相同（`HASH_SETS_IDENTICAL=yes`），相对 HEAD 只有 `dist/chatPreset/index.js`（`M`）与 `dist/chatPreset/guard.js`（`??`）；从
`C:\Users\GWL\.dsh\profiles\desktop`（`node_modules/dsh-dots` 是 **Junction** → 本仓库 `packages/dsh-dots`）执行
`await import('dsh-dots/chat-preset-guard')` 得 `CHAT_TOOL_GUARD_MODULE,CHAT_TOOL_GUARD_ROW_ID,apply,guardChatAgent,installChatToolGuard`，EXIT=0（本节复跑）；
`node --test test/chat-preset-wiring.test.mjs` → **13/13 pass / 0 fail / 0 skip**，exit 0（本节复跑；文件 18,602 B / 13 `test(` / 47 `assert.`）；插件全量套件
第 3 次运行 **1,252 / 1,250 pass / 0 fail / 2 skip，exit 0**，两次 2 skip 均为运行时 `t.skip`（代理接管 `remote-listener.test.mjs:800`、POSIX 权限），
`git status --porcelain packages/dsh-dots/test` 只有新增文件 ⇒ 未删 skip 守卫。红证 `.tmp/b48/red-on-head.out`（16,802 B）：测试跑在 HEAD blob 副本上
= 13 tests / 1 pass / **12 fail**。第 1、2 次全量的负载型红（AFP-02、4× `git-auth-env`、1× `gitee-auth` 的 `E_ASKPASS_NODE_MISSING`）已登记
`docs/FLAKES.md`，**不**算本模块失败。**本节仍未验证**：重启 DSH 观察该行是否真的被加载、真实 `agent/created` 载荷与 `tools.restrict` scope 语义 —— 一律 `unverified`。

Rule 9：**ArkTS 条款不适用于本模块**（不碰 `.ets`），本节因此不填 ArkTS 构建日志；它的 Rule 9 等价物是上面那段插件包对等条款
（`node scripts/build.mjs` exit 0 **且** `dist/` 与当前 `src/` 一次全新 `tsc` 逐字节一致），证据留存在 `.tmp/b48b/`。

**评审**：`docs/REVIEW-b48.md`（待本批独立评审产出）。
**未验证**：guard 在真实宿主里的首次生效（要重启 DSH 才会加载这一行，**b48B 当时没有**重启、没有装机，`unverified`；之后的状态见 §15.41）；监听器 reject 之后用户在 UI 上
看到的是什么（`unverified`）；真实宿主里 `agent/created` 监听器的作用域是否真如 `guard.ts` 文件头所论证（依据是 ASAR 源码行号，未经运行期观测，
`unverified`）；**失败语义已定，不是待决问题**：隔离失败即 chat 会话建不起来（fail-closed）——2026-12-06 用户决定：**保持 fail-closed**，宁可这次会话建不起来，也不建一个没有隔离的会话；这是已批准的产品行为，不是缺陷、不是待决问题。**真机验证（App 产物，b48A/b48C）——已执行（2026-12-06 11:2x），本节原文的「已获授权但尚未执行 / 一次设备验证都还没跑过」作废**：在**已提交的 b48 产物**上执行完毕，结论与门闸见 §15.36 的真机验收记录（`192.168.1.6:33023` / MLR-AL00 / API 26；未签名 HAP **6,222,437 B** 未重建即已新于全部产品输入；`-AllowLegacyV1Key` 签名（v1 debug 钥匙，**只复现、不可分发**），`install bundle successfully.`，`updateTime` **1796463808351 → 1796527352049**；装进去的 `ets/modules.abc` **3,576,232 B / sha256 `f3529c8f…`** 与评审过的产物同字节；**没有**创建任何会话或声明，`chats/**` 0→0、`chat-declarations/**` 1→1）。它**不**验证本节这行 guard——guard 要**重启 DSH** 才加载，那次没有重启，见 `docs/COMMIT-PLAN-2026-12-06.md` §4。
（`dist/` 与 `src/` 的字节一致性**已由 `.tmp/b48b/` 证明**：82/82 哈希不变，本节不再把它列为未验证项。）

### 15.35 b48C 批次：远程对话对等——云端与 dots 都能和远程 DSH 对话（2026-12-06；append-only）

**结论**：b47 把「在电脑上继续」做成 **dots 独有**是错的（用户口径：云端对话与 dots 都能和远程 DSH 对话；dots 多出来的是**按目标实例
的远程控制工具授权**，是授权表里的真实权限，不是界面上的分配开关）。落地：新增纯模型 `model/remoteCapability.ts`（`remoteGateStateOf()`
→ `converse` 只看有没有归一化后的远程目标、与种类无关；`dotsTool` 要求 `kind === 'dots'` 且该目标实例显式授予 `session.prompt`；
`CONTROL_TOOL` 与 `model/instanceGrant.TOOL_SESSION_PROMPT` 逐字同源）；**删除** `model/chatConversation.remoteEntryVisible()` 与它的
「dots 独有能力」注释；`pages/ChatDetail.ets:714` 改成 `if (this.remoteGate().converse.visible)`，有目标时两种会话都出 `ContinueOnPc()`，
没有目标才出 `ReadOnlySlotNote()`；`remoteGate()`（`:617`）显式传 `grantsForTarget: []`（平板解析不到「地址属于哪个实例」），本页不消费
`dotsTool`；底部既有闸门（`kindResolved && !declaredPending && messages.length > 0`）逐字不动。另加一处**仅注释**的
`services/chatStore.ets`（`:102` / `:261`）：原注释写详情页按 `kind` 决定「页头标签与 dots 独有的入口」，已反；改成「决定页头标签，并把它当作
远程能力判据的种类入参（`model/remoteCapability`）」。只改注释由机械比对证明（本节复算）：`git diff -U0` 恰好 2 个 hunk
`@@ -102 +102 @@` / `@@ -261 +261 @@`、numstat `2 2`，剥注释与空行后与 HEAD 逐字节相等（两侧 12,616 B，sha256 前 8 位 `60136ee0`）。

**本节实际复算的（与作者声明一致的部分；断言分类另按 `.tmp/b48c2/REPORT.md` §2 复核 diff）**：
- `tools/test/remoteCapability.test.mjs` = **9 个 `test(` / 33 条 `assert.`**（正则计数，`.tmp/b48-docs/04-two-files.out`）。
- `tools/test/chatDemoAlign.test.mjs` = **11 个 `test(` / 91 条 `assert.`**；`HEAD` 同法为 **74**（`git grep -o "assert\." HEAD -- "…/chatDemoAlign.test.mjs"`），
  差值 **+17**（`.tmp/b48-docs/05-cda-head-count.out`）。
- 全树 tracked 断言行：工作树 **16,004** / `HEAD` **15,987**（Δ **+17**，同一条 `git grep -o "assert\." -- "apps/arkui-schedule/tools/test/*.test.mjs"`
  命令）；含未跟踪新文件的全目录 `node` 计数 **16,037 / 174 文件**（Δ **+33** = `remoteCapability.test.mjs`）。
- `remoteEntryVisible` **源码**命中（`git grep -n "remoteEntryVisible" -- apps/arkui-schedule packages`）：`HEAD` **10 行 / 3 个文件** →
  工作树 **0 行**（与作者声明一致，本节自己复算）；含 `docs` 的全仓命中 12 行，其中 6 行在 `docs/REVIEW-*.md` 历史里、5 行是「已删除」的事实
  陈述、1 行是本节 15.32 的「一行翻转」残留（已就地改成「不是一行翻转」）。

- retarget 逐条分类（口径 = **整测断言数**：每个 `test(` 块内全部 `assert.` 的条数，**不是**「改动 hunk 内的断言数」，
  数字由评审 `docs/REVIEW-b48.md` P3-1 独立复测，本节同法复核）：CDA-03 整测 **3 → 10（+7）**、CDA-05 整测 **16 → 19（+3）**
  （其中被改写的断言 1 → 4：import 集合换新 + 值/类型 import + 底部 `this.sessionKind` 出现次数 = 4）、CDA-06 整测 **7 → 14（+7）**
  （含「页面不得消费 `.dotsTool`」一条），import 集合重写；+7 / +3 / +7 合计 **+17** = `chatDemoAlign` 74 → 91，且三条都是**加强**；
  **只剩 2 条纯消息改写是等价**；weakened **0** / deleted **0**（`.tmp/b48c2/REPORT.md` §2 的 `diff-chatDemoAlign-u0.txt`）。
- `test(` 口径：tracked **3,556 → 3,565**（+9 = 新文件 9 条）、`chatDemoAlign` 仍 **11 tests**、删除用例 **0**（`.tmp/b48c2/ledger-testcount.out`）。

**本节没有复跑的**：App 套件（作者声明 3,703 / 3,703 / 0 / 0、518 suites）、`tsc` exit 0——一律记 `unverified`，本节不把它们当 PASS。
那两次 `exportJson.test.mjs:265` 偶发红已单列进 `docs/FLAKES.md`（`flake-exportJson-*.out`：顺序 10/10 绿、4 路 28/28 绿、8 路 48/48 绿；
机制 = 测试比较的是**派生**的 `manifest.json`，其唯一变量字段是 `mediaArchive.sha256`；更上游的根因 `unverified`，未声称已修）。
**本节复跑过的门禁**是 `node apps/arkui-schedule/tools/validate-app.mjs`：**8/8**（JSON5/JSON 70、相对 import 681、main 静态 import 939、页面 12、
rawfile/git 2），exit 0（`.tmp/b48-docs/16-validate-app.out`）；**红证**按 `.tmp/b48c2/REPORT.md` §3：镜像 HEAD 树 + 与工作树 **sha256 相同**
（`6a9bfb42…`）的测试副本 → 11 tests / 8 pass / 3 fail，名字正是 CDA-03 / CDA-05 / CDA-06；绿侧 9/9 `remoteCapability`、11/11 `chatDemoAlign`、`tsc` exit 0。

Rule 9（合并树，10:36–10:38）：日志 `apps/arkui-schedule/.build-logs/build-20261206-103600.log`，**104,396 B**，mtime `2026-12-06 10:38:18.207`
**晚于**本模块最新被改的源码 `services/chatStore.ets` `10:32:39.460`；`Finished :entry:default@CompileArkTS... after 1 min 22 s 606 ms`（**EXECUTED**，
`UP-TO-DATE.*CompileArkTS` = **0**）、`\bERROR\b` = **0**、`BUILD SUCCESSFUL in 2 min 6 s 312 ms`；控制台尾
`.tmp/b48-rule9-r2/console-with-exit.out`（3,789 B）含 `[overlay] applied=false` / `Exit code: 0` / `✓ 产物验收通过`；HAP **6,222,437 B** @10:38:05.094，
其 `ets/modules.abc` 里 `remoteEntryVisible` **=0**、`已在本机创建；内容会随后台同步到达` **=1**（本节复算）。同一份日志也是 §15.33 的构建，
一次构建覆盖 b48A/b48B/b48C 的源码改动。**ArkTS 绿只证明编译；设备行为 `unverified`**。

**评审**：`docs/REVIEW-b48.md`（待本批独立评审产出）。
**未验证**：真机**已装机（2026-12-06 11:2x，见 §15.36）但底部出口仍未观察**——唯一可进的会话 0 条消息，两种呈现（`在电脑上继续` / 本页只读说明）与无目标时的说明句都没渲染过（`unverified`）；`dotsTool` 的消费方（b51）尚未存在，
所以「dots 多出一条按实例授权的控制能力」今天只有纯模型与单测证据（`unverified`）；`grantsForTarget: []` 的近似在真机上查不到真实授权（`unverified`）。

### 15.36 b49 批次 + 本窗口共用门闸 + b48 真机验收记录（2026-12-06；append-only）

> 只追加，不改写 §15.1–§15.35（其中四句「真机未装机」已按事实就地订正，见本节末的「订正清单」）。本节先给**三模块共用**的合并门闸与**已执行**的 b48 真机验收记录，再给 b49 自己的门闸。

**共用合并门闸（b49 + b51 的 app 侧改动，同一棵树、同一次构建）**
- `tsc -p apps/arkui-schedule/tools/tsconfig.json` → **`TSC_EXIT=0`**（`.tmp/b4951-rule9/gates-tsc.out`，26 B）。
- `node apps/arkui-schedule/tools/validate-app.mjs` → **8/8**（JSON5/JSON 70 个、相对 import **689** 条、main 静态 import **950** 条、页面 12 个、rawfile/git 2 个文件），`VALIDATE_EXIT=0`（`.tmp/b4951-rule9/gates-validate.out`，402 B）。
- App 全量套件（本批自己读的捕获，逐字）：`ℹ tests 3742` / `ℹ suites 526` / `ℹ pass 3742` / `ℹ fail 0` / `ℹ cancelled 0` / `ℹ skipped 0` / `ℹ todo 0` / `ℹ duration_ms 46015.0212` / **`APP_SUITE_EXIT=0`**（`.tmp/b4951-rule9/gates-app-suite.out`，**530,988 B**）。相对 b48 终值 3,703 / 518 suites，**+39 例 / +8 suites** = 新文件 29 + `instanceTarget` 9 + `remoteCapability` +1；suites = chatPrompt 的 7 个 describe + `instanceTarget` 的 1 个。
- **Rule 9（合并树）**：`apps/arkui-schedule/.build-logs/build-20261206-120010.log`，**104,298 B**，mtime **2026-12-06 12:02:00.927** **晚于**最新产品输入 `entry/src/main/ets/pages/ChatDetail.ets` **11:53:45.881**（`.tmp/b4951-rule9/pre-newest-src.out`）；`Finished :entry:default@CompileArkTS... after 33 s 902 ms`（**EXECUTED**）、`UP-TO-DATE.*CompileArkTS` = **0**、`\bERROR\b` = **0**、`BUILD SUCCESSFUL in 1 min 4 s 413 ms`、`42 tasks in total: 25 executed, 17 up-to-date`。控制台尾 `.tmp/b4951-rule9/console.out`（**6,642 B**）逐字含 `[overlay] applied=false`、`[overlay] orphans=0`、`Exit code: 0`、`✓ 产物验收通过`、`BUILD_EXIT=0`；构建前后 `overlay.mjs status` 都是 `applied=false` / `orphans=0`（`pre-overlay.out` / `post-overlay.out`），`git status --porcelain` 的 sha256 前后相同（**`0294E03DEB3F…`**，各 **35** 行；`pre-git-status.sha` / `post-git-status.sha`）。
- 产物：`entry-default-unsigned.hap` **6,246,246 B**（`console.out` 的产物行）；其 `ets/modules.abc` **3,588,556 B / sha256 `afab97c6077772d3af8442d509388cd91a66d10bc3b9f3542d484d36e03888ed`**（本节复算，`.tmp/b4951-rule9/hap/ets/modules.abc`），串计数：`chat-prompts` **=2**、`tp-[0-9a-f]{16}` **=2**、`no-instance` **=1**、`not-granted` **=1**、`resolveTargetInstance` **=2**、`targetRowsOf` **=2**、`remoteEntryVisible` **=0**、`已在本机创建；内容会随后台同步到达` **=1**、旧句 `已创建；内容会随后台同步到达` **=0**、`本页只读：这条会话的消息由电脑上的 DSH 写入` **=1**；同一 HAP 内的 `resources/rawfile/git/git-bridge.js`（**131,181 B**）`chat-prompts` **=5**、`chat-declarations/tab` **=2**。
- **范围诚实**：ArkTS 绿只证明**编译与打包**过；设备行为不在这份日志里（本窗口没有重新装机，见下条）。

**b48 真机验收（2026-12-06 11:2x；已执行，证据 `.tmp/device-b48/REPORT.md` 与同目录 captures）**
- **设备**：`192.168.1.6:33023`（唯一目标），`MLR-AL00` / HUAWEI MatePad Mini 悦读版 / **API 26** / `OpenHarmony-7.0.0.130`；仓库 `main` @ `7f09baa` == `origin/main`，全程未动。
- **产物与签名**：装机用的是**已提交的 b48 产物**（未签名 HAP **6,222,437 B** / sha256 `9a7e2fe6…`，mtime **10:38:05.094**；`newest product input` 是 `chatStore.ets` **10:32:39.460** ⇒ 无需重建，`build-harmony.ps1` **没有跑**）。签名用 **`-AllowLegacyV1Key`**（v1 debug key，`sign.out` 里带 `LEAKED v1 signing key … reproduce-only, never ship` 原文；v2 材料确实不齐：只有 `.p12`，没有 `.cer` / `.p7b`）⇒ **v1 私钥已泄露、此包只用于复现，不可分发**；`sign-app success` + `verify-app success`。
- **装机证明**：`hdc install -r` → `install bundle successfully.`；`bm dump` 前后对照 `updateTime` **1796463808351 → 1796527352049**（2026-12-05 17:43:28.351 → 2026-12-06 11:22:32.049），`versionCode` **1000014 前后相同**（所以 (a) 本身不是装机证据，(b)/(c) 才是）；设备侧 HAP 字节仍不可证明（`ls` / `recv` → `Permission denied`）。
- **装进去的 `ets/modules.abc`**：**3,576,232 B / sha256 `f3529c8f…`**，与评审过的 `.tmp/b48-rule9-r2/hap/ets/modules.abc` **同字节**；四条串：`已在本机创建；内容会随后台同步到达` **=1**、旧句 **=0**、`remoteEntryVisible` **=0**、`本页只读：这条会话的消息由电脑上的 DSH 写入` **=1**。
- **屏幕上真实看到的**（每一下点击坐标都取自当时的 `uitest dumpLayout`）：五段导航轨；**dots 面板非空**——一条已声明会话「测试」（`2026-12-05 18:20 · 0 条消息`）+ 权限行「dots 权限（只读）：未授权 / 未知（还没有保存过 dots 授权）；命令工具 session.prompt 未授予。」；**云端对话面板空态**；**新建弹层的两档面**——选中「纯云端对话」= 白胶囊 `#FFFFFF` + 品牌蓝字 `#007DFF`，未选「dots 对话」无胶囊、底色 `#F1F3F5`、字 `#182431`，**「取消」与未选中同一面同色**（b45 的修法成立）；弹层**只打开并取消、从未确认**；**详情页**显示 `这是从 Git 同步来的只读会话，不能在这里继续对话` + 声明块 `这个会话的内容还没同步过来` + **`已在本机创建；内容会随后台同步到达`**。
- **卫生**：没有创建任何会话或声明（没点「创建」、没输入标题）；`chats/**` 桌面 0→0、平板 `0 → 0`；`chat-declarations/**` 桌面 0→0、平板 **1 → 1**（同一个 `tab-5c0b1f28a6de5fcc.json`）；`git status --porcelain chats chat-declarations` = 0 行；该车道 HEAD 未动、无 `git add/commit/push/tag/worktree`。
- **仍未验证**：详情页底部那两个变体（**唯一的会话 0 条消息** ⇒ `在电脑上继续` 与只读说明都没渲染过）；消息行渲染（气泡 / 大字 / 横屏 / 长会话）；创建成功的 toast；平板是否有归一化后的远程目标（未读设置）；设备侧 HAP 字节。
- **当前树没有装机**：装机的是 **b48 产物**（`modules.abc` 3,576,232 B），而今天的工作树（b49/b50/b51）产出的 `modules.abc` 是 **3,588,556 B / `afab97c6…`**——两者不同，所以**不得**把这次真机结论读成「b49/b50/b51 已在设备上」。

**b49 `mod-app-chat-prompt-model` 自己的门闸（捕获 `.tmp/b49/`）**
- `tsc` → `TSC_EXIT=0`（`02c-tsc-clean.out`，15 B）。
- 新文件单独跑：`ℹ tests 29` / `ℹ suites 7` / `ℹ pass 29` / `ℹ fail 0` / `EXIT=0`（`03b-chatPrompt-alone-final.out`）。
- 红证（HEAD 镜像 `.tmp/b49/red/head`）：`ERR_MODULE_NOT_FOUND … tools/.build/model/chatPrompt.js`，`ℹ tests 1` / `ℹ pass 0` / `ℹ fail 1`（`07-red-on-head.out`）。
- 变异体（把上传谓词从集成路径里摘掉）：**26 pass / 3 fail**，红的正是 P-50 / P-51 / P-52（`08-mutant-upload-red.out`）。
- 定向：**75 / 75 / 0 / 0，`EXIT=0`**（`09-targeted.out`，13 suites）。
- 断言台账：app 测试树 HEAD `7f09baa` **16,037 `assert.`**（`15c-ledger-final2.out`）→ 工作树 **16,290** = 16,037 + b49 **+184** + b51 **+69**；b49 的 +184 = 新文件 170 + 14 retarget（6 + 5 + 3）。**weakened 0 / deleted 0。**
- **未验证**：见 `docs/MODULES.md` §7.34（无设备证据；`chatPrompt.ts` 的 ArkTS 接受度由合并构建而非测试给出；桥只在 Node 里测过；b52 之前无生产调用者；跨端字节一致性是两份手写测试）。
- **评审**：`docs/REVIEW-b49*.md` 不存在 ⇒ 无独立评审判定，评审一项 `unverified`。

**订正清单（本轮就地改的句子，只改被推翻的那一句）**：§15.32 末段「真机仍未装机、未观察」→ 已装机、底部出口仍未观察；§15.33「真机文案与 toast（本批无装机）」→ 已装机、声明行看到一次、**toast 未观察**；§15.34「已获授权但尚未执行 / 一次设备验证都还没跑过」→ 已执行，并指向本节；§15.35「真机（未装机、未观察…）」→ 已装机、底部出口未观察。以上四句原文见 `git diff`，其余字节未动。

### 15.37 b50 批次：把待发消息送进真实会话（阶段 1.45）（2026-12-06；append-only）

**结论（交付了什么）**：插件侧新增 `src/chats/prompts.ts`（**360 行**：路径 / id / **八个**冻结码 / fail-closed 解析（含「正文逐字节等于 `JSON.stringify(parsed) + '\n'`」的字节框架，`:195`）/ 排序 / 分组 / 账本查询）、`src/chats/promptDelivery.ts`（**834 行**：`createChatPromptDeliveryPhase()` `:290` 只做「读 → 分组 → 逐条投 → 记后果」，视图带 `unreadable` `:203` 与 `ran`）与 `src/chats/promptPendingGuard.ts`（**175 行**：仓库外事实文件 `<dots 根>/prompt-ledger-pending.json`（`:30`），schema `{v:1,items:[{sessionId,promptId,atMs}]}`，tmp → 回读 → rename（`:153`）→ 再回读，解码 fail-closed（`:73-79`））；`src/sync/cycle.ts` 增阶段 **1.45**（`:1985-2002`，采纳 1.4 之后、导出之前），`CycleResult.chatPrompt` **每周期恒在场**（`:595`，`ran: boolean` 在 `:696`）；`sync/bootstrap.ts` 的 `recordChatPrompt()` 只在 `ran === true` 时写 `state.json`（`:704` / `:707`），`engine/settings.ts` 落 `chatPrompt` 键（`:308`），`client.js`（码表 `:379`）+ 两份 locale（各 8 键，`zh.json:67-74`）出面板逐码一行。**零仓库写入**（不删 prompt 文件、不写回执、不碰 `chats/**`）。

**复修轮（评审七条发现，本节复核 `.tmp/b50-fix/`）**：① 第八个冻结码 `E_PROMPT_QUEUE_UNREADABLE`（`prompts.ts:81`）——队列目录读不出 ⇒ `unreadable: 1` + 该码，**不算干净轮次**、**在 `seen` 不变式之外**；② `delivered` 改为「已投递**且**已落账」，`seen` 的七个分项**互斥恒真**（PDL-45 复现评审反例 `seen=2`／三项和 3）；③ 持久不发重投的事实文件（`promptPendingGuard.ts`，补写成功与否只以「重新 `load()` 看得见结果」为准，补不进去按 `alreadyDelivered` 计、留 `E_PROMPT_LEDGER_FAILED`、**绝不重投**；**残留边界**：账本单独坏、事实文件可写时**保证仍在**（重启能证明、0 次重投，PDL-41 / PDL-53）；真正不安全的是 (a) 事实文件不可写 / 无 store 与 (b) 宿主 `accept` 之后、事实文件写入之前崩溃——代码注释里的措辞仍偏宽，见 P3-1s）；④ 解析与平板同一条字节框架（PDL-47）；⑤ 声明文件 `stat` 抛非 ENOENT/ENOTDIR ⇒ `deferred` + `E_PROMPT_SESSION_NOT_READY`、**不入闩**（PDL-48）；⑥ 账本 `atMs` 只收有限正整数，坏时钟回退 `Date.now()`、两个都坏则**跳过落账**并报 `E_PROMPT_LEDGER_FAILED`（PDL-49）；⑦ 只有 `ran === true` 的轮次才能清上一条已知码（PDL-50）。

**本节复核的（捕获 `.tmp/b50/` 初版、`.tmp/b50-fix/` 复修后，逐字）**：`node scripts/build.mjs` → **`BUILD_EXIT=0`**；`dist` 初版 **82 → 84**（`ADDED=2` / `REMOVED=0` / `CHANGED=6`，`UNSTABLE_AFTER_REBUILD=0`），复修后 **84 → 85**（`ADDED=1`：`chats/promptPendingGuard.js` 7,324 B / `REMOVED=0` / `CHANGED=5`，`dist-final-delta.out`；r3 后仍是 **85** 个文件）；提交的 `dist/` 与一次全新 `tsc` 输出 **`EMIT_FILES=84` / `DIFF_OR_MISSING=0` / `CLIENT_SRC_EQUALS_DIST=True` / `EMIT_EXIT=0`**（`emit-compare.out`）——§0 规则 9 的插件对等条款；`tsc --noEmit` → `TSC_NOEMIT_EXIT=0`；新测试的 **`54 / 54`** 在下面这次全量套件里全部 pass（套件计数含它）；**插件全量套件（r3 后 Designer 跑）`ℹ tests 1306` / `ℹ pass 1304` / `ℹ fail 0` / `ℹ skipped 2` / `DESIGNER_SUITE_EXIT=0`**（`.tmp/b50-fix/suite-designer-r2.out`，**175,208 B**）；红证三份：HEAD 归档树 `ERR_MODULE_NOT_FOUND … dist/chats/prompts.js`（`tests 1 / pass 0 / fail 1`，`red-on-head.out`）、初版修复前源码 **13 条钉子红**（`red/red-run.out`：`tests 50 / pass 37 / fail 13`）、r2 修复前源码 **4 条钉子红**（`r2-red-summary.out`：PDL-51…54，`RED_TEST_EXIT=1`）。

**断言台账**：同一脚本，插件测试树 HEAD **`HEAD(TRACKED) asserts=7290` / `tests=1133`** → 工作树 **`TREE(ALL) asserts=7652` / `tests=1187`**（`DELTA=+362 / +54` = 新测试文件 360 / 54 + locale retarget 2；`.tmp/b50-fix/r2-ledger.out`）。初版与 r2 的 `7289→7527`、`7290→7613` 两组读数均作废。**weakened 0 / deleted 0。**

**抖动（登记，未关闭）**：一次全量红 `TGR-04`（`test/v2-trigger-stamp.test.mjs:269`，断言 `:291`，`150 ms 内至少要跑 2 个周期，实际 1`），该轮 `tests 1292 / pass 1289 / fail 1 / skipped 2`、`duration_ms 172161.1097`；两次复跑与权威跑全绿。已按 `docs/FLAKES.md` 的格式登记为**一次性负载抖动**，**不声称已修**；该用例注入的 `cycleRunner` **从不调用**本模块的新相位。

**环境修复（不是模块改动）**：本窗口开始前 `node_modules/.pnpm` 缺失 / 悬空（一个 `typescript` 联接），`tsc` 与 `build.mjs` 报 `MODULE_NOT_FOUND`；b50 车道跑 `pnpm install --offline --frozen-lockfile --ignore-scripts`（**616 ms**，store 本地、零网络，**未改** `package.json` / lockfile，只动 gitignore 的 `node_modules`；`pnpm-offline.out`）。

**未验证**：真实宿主 `sessionController.prompt()` 对活会话、重复 `requestId` 语义、真实 `session/agent-busy`、进程内闩与仓库外事实文件跨真实重启（事实文件只有单测证据）、由平板真正写下的 prompt 文件（b52）、`<dots 根>/prompt-ledger.json` 的真实落盘（只有源码级常量一致性）、`state.json` 真实写入、真实 5 分钟周期里的成本 —— 一律 `unverified`。**登记未关闭（评审 r3 唯一剩项）**：P3-1s 仅注释（`promptDelivery.ts:143-145` / `promptPendingGuard.ts:21-23` 的「账本**或** guard 不可写」写宽了，真实窗口只有 guard 不可写与 `accept` 后崩溃两条），错在安全方向，b50 当时写的是「**随 b52 波次的 `dist` 重建一起收口**」——**该条已于 b52 关闭**：`mod-plugin-prompt-boundary-truth` 按那两处窗口逐字重写四处注释并重建 `dist`，行为零变化由「剥注释后与 HEAD 逐字节相等」自证，见 §15.39 与 `docs/MODULES.md` §7.38。
**评审**：`docs/REVIEW-b49-b51.md`（独立只读，**61,666 B**）：第 1 轮 **`freeze-with-fixes — P0 0 / P1 1 / P2 2 / P3 4`**；`## Delta re-review (r2)` **`P0 0 / P1 0 / P2 1 / P3 1`**；`## Delta re-review (r3)` **`P0 0 / P1 0 / P2 0 / P3 1`**，`weakened 0 / deleted 0`。P1/P2 全部 CLOSED，唯一未关闭项是仅注释的 **P3-1s**（登记在 `docs/MODULES.md` §7.35）。

### 15.38 b51 批次：按目标实例解析远程控制（2026-12-06；append-only）

**结论**：关闭 b48 的 **P2-1** 与 **P3-2**。新增纯模型 `model/instanceTarget.ts`（**99 行**；`TargetRow` `:44`、`targetRowsOf()` `:60` 只投影 `{id,url}`、`resolveTargetInstance()` `:79`：归一后**整串逐字相等**、**恰好一行**才返回 id，**0 或 ≥2 一律 `''`**，`:98`）；`model/remoteCapability.ts`（+36 / −8）的 `CapabilityReason` 增 `'no-instance'`（`:37`、`:110-117`）⇒ `dotsTool.reason` 三档可区分；`pages/ChatDetail.ets`（+78 / −9）新增 `@State targets`（`:138`）与 `loadTargetTables()`（`:382`，挂在既有 `aboutToAppear()` 上，`:158`），`remoteGate()`（`:678`）用解析出的实例 **id** + `grantedTools(grants, id, now)`（`:682`）。**无新 UI、无新消费方**；本页 `DsInstance` 出现 0 次。

**本节复核的（`.tmp/b51/`）**：`tsc --noEmit` 等价的 `TSC_EXIT=0`（`tsc-delta.out`）；三份单独跑：`instanceTarget` **`tests 9 / pass 9 / fail 0`**、`remoteCapability` **`tests 10 / pass 10 / fail 0`**（9 → 10 = 新增 RCP-10）、`chatDemoAlign` **`tests 11 / pass 11 / fail 0`**（`test-*-delta2.out`）；`validate-app` **8/8（70 / 689 / 950 / 12 / 2）`EXIT=0`**（`validate-delta.out`）。红证（HEAD 镜像 `.tmp/b51/red`）：`instanceTarget` → `ERR_MODULE_NOT_FOUND` + `tests 1 / pass 0 / fail 1`；`remoteCapability` → `tests 10 / pass 8 / fail 2`（RCP-06、RCP-10，红在 `'not-granted'` vs `'no-instance'`）；`chatDemoAlign` → `tests 11 / pass 10 / fail 1`（CDA-06，红在页面 import 集合，期望 `import { resolveTargetInstance, targetRowsOf } from '../model/instanceTarget'`）。

**断言台账**：b51 自身 **+69**（`chatDemoAlign` 91 → 100、`remoteCapability` 33 → 48、`instanceTarget` 0 → 45）；`ledger.out` 把 `mine` / `sibling` 两段分开列出。按整测口径：CDA-06 **14 → 23**、RCP-06 **4 → 6**、RCP-10 新增 **13**（`per-test.out`）。**weakened 0 / deleted 0。**
**编译证据**：`.ets` 由 §15.36 的合并构建覆盖（`modules.abc` 3,588,556 B 里 `resolveTargetInstance` =2、`targetRowsOf` =2、`no-instance` =1、`not-granted` =1、`remoteEntryVisible` =0）。
**登记、不修**：`pages/panes/DotsPane.ets:167-175` 的 `hasTarget` 来自「至少一条活跃授权行」，与解析口径双向不一致；建议改为 `resolveTargetInstance(settings.remoteUrl, instanceStore.list())` + `grantedTools(...)`，**b51 没有做**（详见 `docs/MODULES.md` §7.36）。
**未验证**：无设备证据；ArkTS 是否接受 `@State targets: TargetRow[]`（只有合并构建的绿灯，真机重开页面未观察）；真机真实授权表；`instanceStore` 表内仍有 `token`（本批只钉住本页拿不到）；带 `#fragment` 的设置地址会解析成 `no-instance`，未在设备上演练 —— 一律 `unverified`。
**评审**：`docs/REVIEW-b51*.md` 不存在 ⇒ 无独立评审判定。

### 15.39 b52 批次：平板第一次能写会话（composer）+ 「最多一次」边界写成真话（2026-12-06；append-only）

> 编号说明：§15.38 已经是 b51 的小节，b52 这一批顺延为 **§15.39**（不覆盖、不改写 §15.38 的既有内容）。

**结论（交付了什么）**：两个模块，一 app 一插件。**`mod-app-chat-composer`** 把 b49 的字节契约与 b50 的投递接上「谁写」：新增 `model/promptJournal.ts`（**412 行**，仓库外的待恢复记录 `<filesDir>/chat-prompts-pending.json`，顶层 `entries`、每条 `id,sessionId,text,createdAt`、紧凑 JSON + 恰好一个 LF、fail-closed 解码、坏条目只丢 + 计数、信封坏**绝不覆盖**、无 TTL / 无上限、`createdAt` 必须是**正整数**、`promptBytesOfEntry` 是回到 b49 字节的唯一桥、`isPromptInSharedRepo(remoteText|null, canonical)` **只做字节相等**、`pendingCountFor()`）、`model/chatComposer.ts`（**158 行**，十一句冻结文案（含修复轮新增的非致命警告 `COMPOSER_JOURNAL_WARN`）+ `pendingFactLine(n)` + `composerViewOf()`，`visible` 只对 `^tab-[0-9a-f]{16}$`，无送达词汇）、`services/promptJournalStore.ets`（**460 行**，恢复 tmp → 回读 → rename → 回读；**只在 `origin/main` 的字节逐字节相等时才出队**；reader 为 null / 抛错 ⇒ 保留；永不抛）、`services/chatPromptStore.ets`（**511 行**，唯一写者：单飞 → `isChatSessionId` → `textProblem` → 与 `hideChat` / `declare` / 周期**同一把** `bridgeGitRunner.withWriteLock` → 建目录 → 铸不撞名 `tp-<16 hex>`（≤3 次）→ `buildPromptText`（五键 `id,sessionId,text,createdAt,origin`）→ tmp → 回读 → rename → **终态回读，字节相等才是成功判据**（不一致删文件报失败）→ 同一把锁内追加本机记录（非致命 `journal`）→ 锁外 fire-and-forget 触发既有周期；**不弹 toast、不写回执、永不删已投递文件**）、`components/ChatComposer.ets`（**203 行**，Divider + 本机事实行 + `TextArea`（`maxLength(PROMPT_MAX_TEXT)`、高 `SPACING.xl*4`、`field_fill`、`RADIUS.sm`、**写入期间 `.enabled(!this.busy)`**）+ `N/4000` 计数 + 原因行 + 失败危险行 + **非致命警告行**（`app.color.warning`，排在失败行与发送键之间）+ `ActionButton` 发送；**自己零中文**、无 toast / 定时器 / 动画）；`model/chatConversation.ts`（100 行）扩成只读 / 可发两套（`SENDABLE_TAG`、`NOTICE_READ_ONLY` 逐字搬入、`NOTICE_SENDABLE`、`EMPTY_*_SENDABLE`、`subtitleOf(kind,updated,sendable=false)`）；`pages/ChatDetail.ets`（**1021 行**）`SessionNotice()` 按同一道闸、副标题带 sendable、空态用可发那一对、新增 `isSendableSession()` / `refreshPendingCount()`（`aboutToAppear` + **`onPageShow()`**）/ `sendNow()`（单飞、**`await` 之前捕获 `const sent`**、只清 `draft === sent`、换新数组、**无成功 toast**）/ `LocalSentRows()`，底部三选一（其余两支逐字不变）；`services/syncProtocolStore.ets`（+27 / −0）在 `runConfiguredCycle` 顶部 `reconcileDeclarationJournal()` 之后加 `reconcilePromptJournals()` 与一个永不抛的私有方法。**边界**：只对 `tab-` 会话、没有回执、没有送达状态、没有流式；电脑上人建的会话仍然只读。**`mod-plugin-prompt-boundary-truth`** 关闭评审 r3 的 **P3-1s**：`src/chats/promptDelivery.ts`（`:143-156` / `:494-496` / `:784-786`）与 `src/chats/promptPendingGuard.ts`（`:21-27`）现在逐字点名**恰好两处**不安全窗口——(a) 事实文件不可写 / 没有注入 store，(b) 宿主接受投递之后、事实文件写入之前崩溃——并写明**账本单独写失败不丢保证**（事实文件可写就持久化，重启能证明、0 次重投，PDL-41 / PDL-53）；**修复轮又加进第三份文件** `src/chats/prompts.ts`（+17 / −9，**368 行**，评审 r1 的 **P3-3**）：五句框架注释改成真话——**框架闸门不判键序**，重排过的正文对它自己仍是「规范重建相等」、两端都接受，键**集合**仍由「恰好五个键」钉死、写侧顺序契约不变；`dist/chats/{prompts,promptDelivery,promptPendingGuard}.js` 三份孪生已重建（`prompts.js` 18,003 B → **19,013 B**），三份 `src` 剥注释后与 HEAD 逐字节相等（`prompts.ts` **7,149 B / `e1973a75…`**、`promptDelivery.ts` 16,954 B / `5e1f988a…`、`promptPendingGuard.ts` 4,386 B / `c2fa9ac3…`）。**评审 r1 的 1 个 P2 + 5 个 P3 全部在修复轮关闭**：P2-1（`sent` 在 `await` 前捕获 + 写入期间锁住 `TextArea`，由 CDA-12(a)(b)(c) 钉住）、P3-1（桥不可用 ⇒ `reconcile` 连 reader 都不建，一次远端读都不发、记录一条都不剪）、P3-2（`COMPOSER_JOURNAL_WARN` 警告行，由 CC-04 / CC-40 / CDA-12(d) 钉住）、P3-3、P3-4（`writeTextAtomic` 没有回滚，注释改成真实行为）、P3-5（`onPageShow()` 重读条数）。

**本节复核的（Designer 在最终树 HEAD `48fc1b5` 上跑，2026-12-06 14:4x；标了「b52-docs-r2 车道」的两条是文档车道在 14:5x 复跑，捕获在 `.tmp/b52docs2/`）**：
- `node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json` → **`TSC_EXIT=0`**。
- App 全量套件 `node --test "apps/arkui-schedule/tools/test/*.test.mjs"` → **`ℹ tests 3810` / `ℹ suites 543` / `ℹ pass 3810` / `ℹ fail 0` / `ℹ skipped 0`**，**`APP_SUITE_EXIT=0`**；基线 3,742 / 526 / 0 / 0，Δ **+68 例**（25 + 22 + 20 + CDA-12 一条）、Δ **+17 suites**（8 + 6 + 3）。**b52-docs-r2 车道在 2026-12-06 14:5x 复跑同一条命令**（`.tmp/b52docs2/app-suite.out`）：同样的 **3,810 / 543 / 3,810 / 0 / 0**、`APP_SUITE_EXIT=0`。
- `node apps/arkui-schedule/tools/validate-app.mjs` → **`✅ 全部通过：8/8 条规则（JSON5/JSON 70 个、相对 import 712 条、main 静态 import 982 条、页面 12 个、rawfile/git 2 个文件）`**，**`VALIDATE_EXIT=0`**。
- 插件套件（lane D）→ **`ℹ tests 1306` / `ℹ pass 1304` / `ℹ fail 0` / `ℹ skipped 2`**，**`SUITE_EXIT=0`**；定向 PDL 套件 **54 / 54**、`assert.` **360 不变** ⇒ 插件侧的改动**只动注释**。
- **Rule 9（合并树；最终日志）**：`apps/arkui-schedule/.build-logs/build-20261206-144350.log`，**104,901 B**，mtime **2026-12-06 14:47:28.690** **晚于**最新产品源 `components/ChatComposer.ets` **14:40:34.098**；`Finished :entry:default@CompileArkTS... after 1 min 37 s 988 ms`（**EXECUTED**，日志 **1** 行）、`UP-TO-DATE.*CompileArkTS` **0**、`\bERROR\b` **0**、`BUILD SUCCESSFUL in 2 min 19 s 332 ms`、`42 tasks in total: 23 executed, 19 up-to-date`；控制台尾 `.tmp/b52-int/build-console2.out` 逐字含 `[overlay] applied=false`、`[overlay] orphans=0`、`Exit code: 0`、`✓ 产物验收通过`、`BUILD2_EXIT=0`；构建前后 `overlay` 均 `applied=false` / `orphans=0`。**`build-20261206-140645.log` 已被取代**（104,905 B / mtime 14:10:47.252 / `CompileArkTS` 1 min 49 s 420 ms / `BUILD SUCCESSFUL in 2 min 28 s 194 ms`）：修复轮之后树又动了，那一份不能覆盖最终树。
- **产物**：`entry-default-unsigned.hap` **6,380,217 B**，sha256 **`3FEC1E5BAE86312E4E16AB52EE6D1EA0AAF301A2FCDCACC11CE8127A8F25AD17`**；其 `ets/modules.abc` **3,672,428 B**，sha256 **`C0DD8B973C97C71B93F5B753D5A6C2DF7F7CD7D8C6447F4C66087EAF893F6449`**（b52-docs-r2 车道自己从 HAP 里解出来复核，`.tmp/b52docs2/modules.abc` + `abc-strings.out`，字节与 sha 逐值相同），串计数：`写一条消息` **2**、`可发消息` **1**、`本机写下，等同步带过去` **1**、`本机写在共享仓库里` **1**、**`本机待恢复记录没写成` 1**、`chat-prompts` **3**、`chat-prompts-pending` **1**、`chatPromptStore` **4**、`promptJournalStore` **4**、`投递进这条会话` **2**；`已送达` / `发送成功` / `审批` / `等待电脑` 均 **0**（唯一的 `正在生成` 是 `Index.ets:1441` 既有的 AI 摘要守卫，与本批无关）。**范围诚实**：ArkTS 绿只证明编译与打包。
- **「只是注释」的机械自证**：剥注释 + 空行后，`git show HEAD:` 副本 vs 工作树 —— `promptDelivery.ts` 两侧 **16,954 B / sha `5e1f988a…`**、`promptPendingGuard.ts` 两侧 **4,386 B / sha `c2fa9ac3…`**、`prompts.ts` 两侧 **7,149 B / sha `e1973a75…`**，**三对 `STRIPPED_IDENTICAL=True`**；新鲜 `dist` 对拍 `EMIT_FILES=84` / `DIFF_OR_MISSING=0` / `client src_equals_dist=True`，`dist` **85** 个文件（`dist/chats/prompts.js` **19,013 B**，重建前 18,003 B）。

**断言台账（两侧同一套 `/assert\./` 与 `/test\(/` 正则；b52-docs-r2 车道独立复算：179 个文件 / 16,755 / 3,672，`.tmp/b52docs2/` 捕获）**：app HEAD `48fc1b5` **16,290 `assert.` / 3,604 用例**（176 个文件）→ 工作树 **16,755 / 3,672**（179 个文件）= **+465 / +68**（359 条来自三份新测试文件——`promptJournal` 143 / 25 例、`chatComposer` **103 / 22 例**、`chatPromptStore` 113 / 20 例——106 条来自 `chatDemoAlign`）；插件 **7,652 / 1,187**（104 个文件）**不变**。**weakened 0 / deleted 0**：**唯一被替换的钉子 = CDA-07**（按名替换、严格更强；旧主题「页面里没有 `TextInput` / `TextArea` / 「发送」」的前提是**没有写通道**，b52 按设计取消该主题，换成**严格更强**的一组：`TextInput` 在页面与组件缺席、`ChatComposer.ets` **恰好一个** `TextArea` 而 `pages/**` **零个**、模型级 `tab-` 闸门（负控 `ses-…` → `visible === false`，正控 `tab-…` → `true`）、禁止 `已送达` / `发送成功` / `送达` / `正在生成` / `正在输入` / `打字` / `typing` / `streaming`、`sendNow()` 不得 `promptAction.showToast`、不得 `setInterval`、页面字面量不得复制模型文案）；**新增的钉子 = CC-04**（`chatComposer` 21 → 22 例）与 **CDA-12**（`chatDemoAlign` 11 → 12 例）——+2 例正是这两条；`chatDemoAlign` **100 → 206 `assert.`**、**11 → 12 tests**。

**回车决定（Lead 2026-12-06 批准，本批的产品决定）**：**按钮发送，回车不发送**。`TextArea` 唯一能让 Enter 触发 `onSubmit` 的办法是把 `enterKeyType` 从 `NEW_LINE` 挪开（`text_area.d.ts:259-260`：「`EnterKeyType.NEW_LINE` 时 `onSubmit` 不触发」；`:324` `enterKeyType(...)`、`:523` `onSubmit(...)`），于是软键盘的 Enter 会变成「发送」，**换行输入随之消失**；`KeyEvent.getModifierKeyState` 是**可选**（`?`）且只在**硬件键盘**上。因此**多行优先**，`发送` 只在按钮上，「回车发送 / Shift+回车换行」这个承诺**故意不交付**；若以后改为回车发送，改动是一行 `enterKeyType(EnterKeyType.Send)` + `onSubmit`，代价是再也不能输入换行。逐字版本见 `docs/CHAT-SEND-PATH.md` §6 第 4 项。**记录口径**：Lead 已于 2026-12-06 批准 button-only 并把取舍转达用户，但**用户的明确同意没有落在 `项目理解.md`**（§4.0j 仍把「回车发送 / Shift+回车换行」写成 b52 的范围）——所以记「Lead 批准」，不记「用户批准」。

**未验证（整批）**：**完全没有设备证据**——平板仍跑 b48 的构建，本批**未安装任何东西**、没有 `hdc`；ArkTS 的接受度只由那一次合并构建证明，**不是**逐文件编译；真实宿主 `sessionController.prompt` 与重复 `requestId` 语义沿用 b50 的 `unverified`；本机记录的**出队**只在「模拟 push 拒绝 → `resetHardOrigin`」周期里演练过；`showMain` 的滞后（读上一次 fetch 的 `origin/main`）是**悲观上界**；`syncProtocolStore ⇄ chatPromptStore` 是刻意的 import 环（两边只在函数体内取值），仅由合并构建背书；输入区在真机上的观感、键盘行为、点击区与本机事实行 `unverified`；注释点名的两处窗口是**承认的代价**，真实 ACL 拒绝 / 磁盘满在测试里是注入的。**修复轮新增的两条同样 `unverified`**：P2-1 的呈现竞态（`sent` 捕获 + 写入期间锁 `TextArea`）只有源码级钉子（CDA-12(a)(b)(c)），真实 `@State` 时序与软键盘在写盘期间的行为没有在设备上观察过；P3-2 的警告行（`app.color.warning` 的 `COMPOSER_JOURNAL_WARN`）在真机上的可见性未观察，「记录写失败」在测试里是注入的，真实磁盘上从未触发过。

**本批登记、不修（详见 `docs/MODULES.md` §7.37「本批登记、不修」）**：(1) `packages/dsh-dots/src/chats/declarations.ts:12-13` 声称字节框架，但 `parseDeclaration` **没有**框架闸门——缺/多 LF、CRLF、空白、重复键、重排行全接受（探针 `.tmp/b52fixp/declarations-probe.out`，8 种输入一律 `ACCEPT`；b40 时代，比 P3-3 更宽），归下一批；(2) `services/promptJournalStore.ets:4` 仍写「永不抛、绝不阻断同步周期」，后半句是同一过度承诺，改它要动 `.ets` 注释 ⇒ 欠一次 Rule 9 构建 ⇒ b53；(3) `syncProtocolStore ⇄ chatPromptStore` 的 import 环刻意且被合并构建接受，但**没有测试**钉住「字段初始化器不得跨引用」；(4) 声明了但未采纳的 `tab-` 会话也显示输入区，早发的那条会被电脑记 `E_PROMPT_SESSION_NOT_READY` 并下一轮重试（队列语义），没有测试钉住。

**评审**：**有独立只读评审落盘**——`docs/REVIEW-b52.md`（`review-b52`，**45,569 B / 643 行**），r1 判定 **`freeze-with-fixes — P0 0 / P1 0 / P2 1 / P3 5`**，六项在修复轮全部关闭；**第二名独立评审 r2 最终判定 `freeze — P0 0 / P1 0 / P2 0 / P3 0`**。对应提交：平板 `4a4423d`、插件注释 `eac3609`。另引用的既有评审是 `docs/REVIEW-b49-b51.md`（r3 判定 **`freeze-with-fixes — P0 0 / P1 0 / P2 0 / P3 1`**，其唯一未关闭项 P3-1s 由本批的 `mod-plugin-prompt-boundary-truth` 关闭）。

### 15.40 b53 批次：dots 面板事实归位 + 声明行框架两个读者 + 注释真话 + 环的钉子（2026-12-06；append-only）

> 编号说明：§15.39 已经是 b52 的小节，b53 这一批顺延为 **§15.40**（不覆盖、不改写 §15.1–§15.39）。评审基线 = `ebf44ae`，改动 **14** 个 A–E 路径和 **4** 份登记文档；分模块提交见 `MODULES.md` §1 / §7.39–§7.41，**本批不装机、不重启 DSH**。

**结论（交付了什么）**：五个模块，四个是「把话说成真的」、一个是「把判据搬到该在的地方」：
- **A `mod-app-dots-target-facts`**：新纯模型 `model/dotsTargetFacts.ts`（**155 行**）把「设置里的地址 → 实例表里的**唯一**目标实例 → **该实例**的活跃授权 → `remoteGateStateOf().dotsTool` 判决」组合成面板要展示的两个事实（`hasTarget` / `commandGranted` 都由 `reason` 单点派生），`pages/panes/DotsPane.ets`（**431 行**，+127 / −56）改成只喂四件事实（设置缓存 / `targetRowsOf(instanceStore.list())` / `redacted(nowMs)` / 时刻）、只渲染结果：授权行只说**这一台目标实例**的 view 工具（`没有可控制的目标实例` / `该目标实例未授权查看` / `目标实例已授权查看 …`），跨实例并集（`instances++` / `isViewTool(`）整体移出页面，**`@State` 仍是五个**（SG-S7 不变）。`model/remoteCommandGate.ts:44` 的 1 个字面量把「请先选择一个已配对的实例」换成事实句「dots 还不能控制电脑上的远程 DSH」（键集仍 8 个），`docs/REFUSAL-WORDING.md` 第 9 行同批改（插件 `refusal-wording-parity` 同时读三处）。测试：新 `tools/test/dotsPaneTarget.test.mjs`（**12 tests / 66 `assert.`**）+ `paneLayout` P-26 收紧（**+5 `assert.`**）。**`dotsTool` 从此有消费方**（`dotsTargetFacts.ts`），`ChatDetail` 仍不消费它。
- **B `mod-app-prompt-journal-truth`**：`services/promptJournalStore.ets` **只改注释**（460 → **469 行**）：文件头不再说「永不抛、绝不阻断同步周期」，改成可证的一句（方法不抛 + 周期不依赖返回值）并写明代价；「为什么不删」限定在**记录文件**；终态回读按 P3-4 写成「只返回 false、不回滚」。行为零变化由**剥注释 + 空行后逐字节相等**自证（两侧 9,906 B / sha `82ace271…`）。
- **C `mod-plugin-declaration-framing`**：插件读侧补上**字节框架**闸门（`parseRecord()` 在 `JSON.parse` 之后要求正文逐字节等于它自己的规范重建，与 `src/chats/prompts.ts:217` 同一条判据），缺 / 多 LF、CRLF、空白、BOM、重复键全部拒绝，**键序不是判据**，七键集合与写侧字节不变；`dist/chats/declarations.js`（10,626 B）重建。测试 `chat-declaration.test.mjs` **10 → 13 tests / 47 → 89 `assert.`**（CDL-11 拒收表 / CDL-12 接受表含重排键 / CDL-13 历史写者字节）。
- **D `mod-app-declaration-framing`**：同一条判据搬到 app 读者 `model/chatDeclaration.ts`（+32 / −8，**400 行**），**写者一个字节未改**（10 份样本 `WRITER_MISMATCHES=0`）。测试 `chatDeclaration.test.mjs` **20 → 23 tests / 114 → 164 `assert.`**（DCL-22 / 23 / 24）。C 与 D 是**一份契约两个读者**，必须同批发布（见 §7.40 的发布纪律）。
- **E `mod-app-import-cycle-pin`**：测试-only，给 `syncProtocolStore ⇄ chatPromptStore` 这个**刻意**的 import 环补钉子（E-01…E-04：两侧按名字互导且各只一处、字段初始化区 / 模块顶层零跨模块引用、违规样本必红、反方向同样只许在方法体内），并把 `chatComposer.test.mjs` 的 CC-40 标题「十句」改成「十一句」（评审 r2 的 N2）。

**本节复核的（Designer 在最终树上跑；本 docs 车道另跑了 `validate-app` 与断言台账，捕获在 `.tmp/b53-gates/` 与 `.tmp/b53-g/`）**：
- `node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json` → **exit 0**。
- App 全量套件 → **`ℹ tests 3829` / `ℹ suites 546` / `ℹ pass 3829` / `ℹ fail 0` / `ℹ skipped 0`**（`.tmp/b53-gates/app-suite.out`；基线 3,810 / 543，Δ **+19 例** / **+3 suites**）。
- 插件套件（cwd **`packages/dsh-dots`**）→ **`ℹ tests 1309` / `ℹ pass 1307` / `ℹ fail 0` / `ℹ skipped 2`**（`.tmp/b53-gates/plugin-suite-pkg.out`；基线 1,306 / 1,304 / 0 / 2）。**同一命令在仓库根跑仍红**：`.tmp/b53-gates/plugin-suite.out` = `tests 1291 / pass 1282 / fail 4 / skipped 5`，4 个失败全是 **ENOENT on `…\dsh-sync-suite\locale\zh.json`**——locale 路径相对 cwd 的**既有**问题（§7.12），与本批无关，也不是本批引入的；引用插件门闸时必须写明是从 `packages/dsh-dots` 里跑的。
- `node apps/arkui-schedule/tools/validate-app.mjs` → **`✅ 全部通过：8/8 条规则（JSON5/JSON 70 个、相对 import 720 条、main 静态 import 996 条、页面 12 个、rawfile/git 2 个文件）`**，`VALIDATE_EXIT=0`（本车道复跑，逐字相同）。**导入计数 712 / 982 是 b52 的值**，A 新增四个 import 后合法上移；断言的是 8/8 + 70 + 12 + 2。
- 插件构建：`node scripts/build.mjs`（cwd `packages/dsh-dots`）**exit 0 ×2**，`dist` **85** 个文件，第二次与第一次**逐字节相同**（`FRESH_EMIT_DIFF=0`）。
- **C / D 跨读者对拍**：24 行样本（两侧接受 / 拒收表合并）分别跑 C 的 `dist` 与 D 的 app 实现，**0 分歧**（独立评审已在最终产物上复跑）。
- **Rule 9（合并树，一次构建）**：`apps/arkui-schedule/.build-logs/build-20261206-174307.log`，**105,094 B**，mtime **2026-12-06 17:43:42.849** **晚于**最新产品源 `pages/panes/DotsPane.ets` **17:37:18.501**（本车道用 `Get-Item` 复核过这两个数）；`Finished :entry:default@CompileArkTS` **×1（EXECUTED）**、`UP-TO-DATE … CompileArkTS` **0**、`\bERROR\b` **0**、`BUILD SUCCESSFUL` **×1**；控制台 `.tmp/b53-gates/build-console.out` 逐字含 `[overlay] applied=false`、`[overlay] orphans=0`、`Exit code: 0`、`✓ 产物验收通过`；构建前后 `overlay` 都是 `applied=false` / `orphans=0`。**`build-20261206-140645.log` 已被取代，不得引用。**
- **产物**：`entry-default-unsigned.hap` **6,389,247 B**，sha256 **`4F94D54F2286D65DCBBE9A9321910638B43D83FF3480B79595BCC0E227D025FB`**，**16** 个条目；`ets/modules.abc` **3,676,952 B**，sha256 **`9E0544DA210B8B5DDD44379487423116A08D0642D71DDEF52AB84EA8848211F4`**（本车道从 HAP 里解出 `ets/modules.abc` 复核：字节数与 sha 逐值相同）。串计数（同一份 abc）：`dots 还不能控制电脑上的远程 DSH` **=1**、`请先选择一个已配对的实例` **=0**、`dotsTargetFacts` **=5**、`没有可控制的目标实例` **=1**、`可发消息` **=1**、`写一条消息` **=2**、`本机写下，等同步带过去` **=1**、`已送达` **=0**、`发送成功` **=0**。**范围诚实**：ArkTS 绿只证明编译与打包，不证明设备上任何行为。

**断言台账（本车道自己算的，不抄模块报告）**：命令 = `git archive --format=tar HEAD apps/arkui-schedule/tools/test packages/dsh-dots/test -o .tmp/b53-g/head-tests.tar` → `tar -xf` 到 `.tmp/b53-g/head/`，然后对两侧同名文件逐份统计整文件 `/assert\./` 与行首 `/^\s*test\(/gm`（与 §7.37/§7.38 同一口径，捕获在 `.tmp/b53-g/`）：
- **app**：HEAD **16,755 `assert.` / 3,672 用例 / 179 文件** → 工作树 **16,904 / 3,691 / 180 文件** = **+149 / +19**。逐文件增量：`paneLayout` **+5 / 0**、`chatDeclaration` **+50 / +3**、`chatPromptStore` **+28 / +4**、新文件 `dotsPaneTarget` **+66 / +12**（`chatComposer` **0 / 0**：只改标题）。
- **插件**：HEAD **7,652 `assert.` / 1,175 用例 / 104 文件** → 工作树 **7,694 / 1,178 / 104** = **+42 / +3**（全部在 `chat-declaration.test.mjs`：47 → 89 `assert.`、10 → 13 用例）。**口径差异（如实登记）**：§7.38 记的插件用例数 **1,187** 用同一正则复现不出来（本次实测 1,175，差 12，未解释）——**增量 +3 与 `assert.` 的 7,652 → 7,694 都完全对得上**，故不影响本批结论，但后续引用时以本条实测为准。
- **weakened 0 / deleted 0**：逐文件比对两侧两个计数，**没有任何文件下降**；唯一被改动的既有守卫是 `paneLayout` P-26，它只增不减（+5）。

**本批登记、不修（不是遗漏，是范围）**：
1. **`mod-app-kind-gate`（F）仍延后**：b48 的 P3-3（种类闸门落在与种类无关的入口上）是**产品决定**，没有用户 / Lead 的批准不动；A–E 都不碰 `pages/ChatDetail.ets`。
2. **声明了但未被采纳的 `tab-` 会话仍显示输入区**（§7.37 第 4 条）：电脑采纳前发出的那条会被记一次 `E_PROMPT_SESSION_NOT_READY` 并在下一轮重试（队列语义，不丢不重），仍没有测试钉住「未采纳 ⇒ 仍显示输入区」这一事实。
3. **没有回执模块**：`mod-chat-prompt-ack` 仍不存在，所以 prompt 文件永不删除、平板永远学不到「已送达」；A 的文案改动**不**引入任何送达状态。
4. **dots 的远程控制工具本身仍不存在**（b53 的 P3 结论）：只有 4 个日程工具注册，RPC `sessionPrompt` 是 typed `E_CHANNEL_UNVERIFIED` 占位，没有 grant 生产者。A 只把**显示事实**摆正，不建工具、不建通道、不把 `发指令` 变成可点。
5. **`src/remote/**` 与传输面仍按用户要求停手**（`项目理解.md` §3 的暂停令），本批一字未碰。

**评审**：独立只读评审最终判定 `freeze — P0 0 / P1 0 / P2 0 / P3 7`。样本对拍、写入字节兼容性、测试、构建证据与断言台账均已复核；文档路径计数及行号两项已订正，其余为非阻断记录。原始评审报告保留在本机。

**未验证（整批，诚实边界，按同一句话读）**：
- **设备侧：本批没有任何设备动作**（没有 `hdc`、没有安装、没有重启 DSH）。平板跑的还是 **b52 的构建**；本批 HAP 只是产物，**从未安装**。因此：新句「dots 还不能控制电脑上的远程 DSH」在真机页头 `Row` 里的折行、授权行三句的实际观感、`aboutToDisappear` 在 Home 被 pop 时是否触发、真实的实例表 / 授权表内容、`instanceStore` 未播种时的「无目标」空态，一律未观测。
- **ArkTS 的接受度只由那一次合并构建证明**，不是逐文件编译；`dotsTargetFacts.ts` 的命名类型入参（`readonly TargetRow[]` / `readonly RedactedGrant[]`）是否被 ArkTS 严格模式完全接受，同样只有那次构建的绿灯。
- **线上那份 134 B 的声明文件没人读过字节**（`chat-declarations/tab-5c0b1f28a6de5fcc.json`）：算术上它是规范的（七键 + 一个 LF），但「它到底是不是」没有证据 —— 如果它不是，新闸门会让电脑端静默忽略一条已经存在的声明。
- **插件读侧没有被「重启后的 DSH」加载过**：C 改的是 `dist`，而宿主里的插件只在**下一次 DSH 启动**时才换成新字节；本批没有重启，所以「新闸门在活宿主里生效」没有任何证据。
- **B 的注释改动对运行时的零影响**由剥注释比对证明，不是运行时观察。
- **C / D 的 24 行对拍已由独立评审复跑**；真实混合版本与**不对称回滚**（只回 C 或只回 D）未演练。两个模块必须同批发布、同批回滚。
- **E 的运行时求值顺序**：钉子只证明「源码里没有字段初始化器跨引用」，不证明 ArkTS 运行时的模块装载顺序（那需要一次真实的冷启动）。

### 15.41 b55 批次：chat 掩码落在 preset scope（切换不再漏）（2026-12-06；append-only）

> 编号说明：§15.40 已经是 b53 的小节，b55 这一批顺延为 **§15.41**（不覆盖、不改写 §15.1–§15.40）。本批**自己不做**重启 / 装机，改动 = 两个插件 `src` 文件 + 一段 `cordis.patch.yml` 注释 + 重建的 `dist` + 一份新测试（`test/chat-preset-scope-mask.test.mjs`）；**用户在 2026-12-07 18:24:32 自己重启了一次**，那次加载的就是本批的 `dist`（见本节末段「部署状态」：**唯一授权的一次探针（2026-12-07 19:30–19:35）走路径 (b) 切 preset 已真机 PASS**；(a) 直接铸造 / (c) 冷恢复 / 类型化拒绝仍未探针）。

**提交状态**：模块 6 路径已由 Lead 提交为 **`4aac395`**（`[mod-plugin-chat-scope-mask]`）；本节与 `docs/MODULES.md` §7.42 等 7 份文档改动待 Lead 提交。

**实机证据（fail-open，本轮的红证）**：2026-12-06 19:23–19:24（+08:00），一条 **2026-11-26 在 `standard` 下建好的空白会话**（会话 id **`session-e34d0908-862e-4a5c-a455-d1aaf1bc2c56`**，创建 header 里 `agentPreset:"standard"` 是创建时冻结的）被切到 Chat：`agent-preset/selected {"agentPreset":"chat"}` 在 **19:23:12.528** 落地，`turn/start` **19:24:04.501**、chat persona 在位（system message 3,015 字符），而这一轮 persisted 的 `request/header` 带 **9 个**全局工具——`bcdp_status`、`codex_image_generate`、`codex_subscription_preferences`、`dsh_dots`、`load_workspace_dependencies`、`timeline_add`、`timeline_list`、`timeline_summary`、`working_directory`——**没有 deny、没有 `restrict` 记录、没有 `E_CHAT_TOOLS_NOT_ISOLATED` / `E_CHAT_DENY_FAILED`**。逐字证据：`.tmp/b55-guard/PROBE-REPORT.md`（探针报告）、`.tmp/b55-guard/header-tools.txt`（`tools=9` + 九个名字 + `session_id`）、`.tmp/b55-guard/RADIUS.md`（路径 (a)/(b)/(c) 的源码半径分析）。

**根因（源码，不是推断）**：`agent/created` **每个 agent 只宣告一次**（`<ASAR>/dsh-agent/src/index.ts:551-573`，`announce()` 对已宣告的条目抛错），而切 preset 走 `select` → `recompose` → `mount` → `bind`，绑定已存在时唯一的动作是 `binding.parent.rebind(generation.key)`（`<ASAR>/dsh-agent-preset-registry/src/index.ts:364-383`、`:266-279`）——**不经过** `agents.create` / `resume`，所以 b48B「只在 preset scope 里注册 `agent/created` 监听器」的接线对这次切换一次都没被调用，`installChatToolDeny` 从未执行。热 agent 的「恢复」同样退化成切换（`<ASAR>/dsh-api-session-controller/src/agent.ts:168-169`、`:383-401`）。

**修法**：主路径从「事件」改成「**属性**」——`installChatToolPresetMask(ctx)` 在 **chat preset 自己的 scope** 上 `ctx.tools.restrict({ deny })`（`<ASAR>/dsh-tools/src/index.ts:162-189`），初始 deny = 当前已注册的全局工具名 − `CHAT_ALLOW_TOOLS`；视图沿整条 scope 链求交、只有视图自己的注册豁免（同文件 `:199-227`，admission `:214`，`admits()` `:78-85`；`chainLayers()` `<ASAR>/dsh-scope/src/store.ts:192-199`，`rebind()` `<ASAR>/dsh-scope/src/index.ts:54-59`、`:72-82`）⇒ **每个**绑定该 preset 的 agent 在视图求值时被遮蔽，**不依赖** `agent/created`。同一行的 `tools/change` 监听器（`<ASAR>/dsh-tools/src/events.ts:50-56`）把掩码之后注册的工具按**单调 delta** 追加进 deny，失败就抛回注册方；`agent/created` 监听器保留为 per-agent 带子（create / resume 时再断言可见集）；`guard.ts` 导出 `inject = ['tools']`（`<ASAR>/cordis/src/registry.ts:330`），`apply()` 顺序 = **先掩码、后监听器**。掩码句柄带 `dispose()`，但**生产路径从不调用它**（`apply()` 丢弃句柄，restriction 由 preset scope 的 ctx effect 持有）——它只用于测试与行拆除，在 chat agent 还绑着时调它会掀掉掩码。

**覆盖的路径**：直接铸造 `agentPreset:'chat'`（平板采纳，`agent.ts:261-274` + 装配先于 publish `dsh-agent-loop/src/index.ts:631`、`:637-638`）、**冷恢复**（`agent.ts:298-318`）、**切 preset**（本次漏的那条）、**热复用**（`agent.ts:383-401`）、**热 agent 的恢复**（`agent.ts:168-169`）、**晚注册的全局工具**（`tools/change` delta）、**从 chat agent 派生的子 agent**（`dsh-agent-preset-registry/src/index.ts:313-327`）。

**拒绝链（fail-closed）**：掩码装不上 / 读不到 ⇒ `apply` 抛 ⇒ `mountPreset()` 让行失败（`<ASAR>/dsh-agent-preset-registry/src/mount.ts:204-216`）⇒ `activate()` 记 `broken`（同包 `src/index.ts:119-138`）⇒ `retain()` / `diagnostic()` 抛 `agent-preset/invalid`（`:248-264`、`:151-162`）⇒ **建 / 恢复 / 切换一起拒绝**。这是 2026-12-06 用户批准的产品行为：宁可没有会话，也不给一个没隔离的会话——不是缺陷、不是待决问题。

**不覆盖（两条残余，同一张表读）**：① **在 chat preset 自己的 scope 里新挂一个非白名单工具行**——掩码只枚举全局名，装不进来。**机制要写对**：它注册在 chat preset **自己的层**里，per-agent 兜底算 deny 时这个名字**在 agent 视图的可遮蔽 / 祖先集合里**，所以那句 `restrict` **会成功**、不抛，紧随其后的 `assertIsolated` 也在「已被 agent 层遮住」的视图上**通过**——**不是**断言把它判红。于是 create / resume 的结果仍是「看不见」，**但切换路径没有这道「装配时断言」的缝**（`binding.parent.rebind` 之后没有任何一次 per-agent 断言）⇒ 这种工具在**切换后可以可见**。chat preset 的行被 `test/chat-preset-wiring.test.mjs` 钉成 `persona / chat-tool-guard / compaction`，三者都不注册工具，所以要出现它必须有一次被评审的源码改动，运行期 `unverified`。② **只写 header 的 chat 标签 / 只按记录恢复却不装 preset**——`meta.agentPreset` 只是创建时写下的持久数据（`<ASAR>/dsh-agent/src/index.ts:80-87` 的 `meta` 字段表），装配世界的是 `setup`（`:101-120`）。变体 **(a) 建**：直接 `ctx.agents.create({ meta:{agentPreset:'chat'}, … })` 而不 compose chat preset 会得到一条 header 说 chat、可被导出、却没绑任何 preset 代的会话，本掩码够不到。变体 **(b) 恢复**：`dsh-acp`（`<ASAR>/dsh-acp/src/session.ts:137-145` 的 `resume()`，`setup` 只调 `composeAgent` = 装模型选择 + MCP，`:82-85`）与 `dsh-sdk-jsonrpc-server`（`<ASAR>/dsh-sdk-jsonrpc-server/src/server.ts:564-596` 的 `createSession(resume=true)`，`setup` 只 `model.select`，注释 `:568-571` 明写 "No preset composition"）**恢复会话时不装它记录的 preset** ⇒ chat 标签的会话在它们手里恢复后 scope 链里没有 chat preset 那一层，掩码与被 chat scope 过滤的 `agent/created` 兜底都进不来 ⇒ 不隔离（`dsh-headless` 反而显式拒绝：`<ASAR>/dsh-headless/src/index.ts:224-230`）。**这三条路本部署都不走**（`~/.dsh/profiles/desktop/package.json` 的 `dsh.profile.bundles` 只有 base / web-app / voice / codex-subscription / browser-cdp / airremote / dsh-dots / opencode-go）；**(a) 的调用者要按成分数，不能一句「都在 session controller」带过**：全档（`src/**/*.ts`）扫到 **14 处** `agents.create` / `agents.resume`——**12 个调用点 + 2 处 JSDoc 提及**（`dsh-subagent/src/child-agent.ts:96,133` 只是注释、不是调用；Node 复算见 `.tmp/b55-guard/lane-i/recount.txt`）——凡是写 `agentPreset` 的都同时组装 preset——session controller ×3（create / 复用 / resume，`agent.ts:261-274` / `:298-318` / `:383-401`）、`dsh-subagent`（`child-agent.ts:192-199` 显式 `presets.mount`，在 `manager.ts:829-834` 被 await；或 `child-agent.ts:201` 的 `composeFrom(childCtx, parent.ctx)`；fork 经 `commands.ts:276-292`）、而 `dsh-acp`（`src/session.ts:119`、`:137-145`）与 `dsh-sdk-jsonrpc-server`（`src/server.ts:564-596`）**不组装**、`dsh-headless`（`src/index.ts:389-394`）**不写** preset 且拒收（`:224-230`）⇒ 本部署里没有未被覆盖的创建者；ACP / JSON-RPC 那条**恢复**残余仍按 (b) 记 ⇒ 记为宿主 API 级残余，`unverified`，不是本模块的缺陷。

**期望可见集 = 空（这句话必须写对）**：chat preset 不挂任何 `tool-*`；`tool-ask-user` / `tool-todo` 只由 `standard` / `cordis` / `ptc` 三个 preset 在自己的 scope 里挂（`<ASAR>` extract `dsh-web-app/presets/standard.patch.yml:117-120`、`presets/ptc.patch.yml:116-119`、`presets/cordis.patch.yml:113-116`；Host 的 `tool-todo` 行本身 `disabled: true`，`dsh-web-app/cordis.patch.yml:607-608`）。所以一条正确隔离的 chat 会话，其 `request/header` 工具列表**今天就是空的**；`CHAT_ALLOW_TOOLS`（`ask_user_question` / `todo_write`）是**权限上限**，不是「这两个工具已安装」的声明。

**「standard 不受影响」的读法**：指的是**从未绑定过 chat preset** 的会话（scope 链里没有 chat preset 那一层，掩码与监听器都够不到）；**不是**「现在显示 standard 就一定没被 chat 动过」。一条 chat 会话切回 `standard` 时，它创建时拿到的 per-agent restriction 留在 agent 自己的层里：b48 时代建的 agent 拿到**真 deny**（掩码不存在时按注册表反算），切回后这些工具仍被遮；b55 时代建的 agent 拿到**空 deny**（兜底在掩码之后才枚举，可见集本身为空），切回后不受影响。前者是更严的 fail-closed，不是泄漏、不是缺陷。

**本节复核的门闸与红证（2026-12-06 捕获、2026-12-07 在最终 14 用例文件上复核；cwd `packages/dsh-dots`）**：
- **b55 新测试** `node --test test/chat-preset-scope-mask.test.mjs` → **`tests 14 / pass 14 / fail 0 / skipped 0`**（**14 tests / 80 `assert.`**，比首轮多出 M-11 / M-12 / M-13：`ctx.tools` getter 抛 reflect 的「没有 inject」路径 → `preset-restrict-unavailable`；掩码装好之后才发现缺 `on()` → `preset-listener-unavailable` 且掩码已在 preset 层；注册表 reader 返回 `Promise` → `preset-registry-unavailable`，一次 `restrict` 都不许调）；断言台账（Node 复算，不用 PowerShell 编码输出）：插件 `test/` 目录 **7,694 → 7,774** 处 `assert.`（基线为提交前 `eb27e38`；`4aac395` 之后 HEAD 自身已含新文件），**+80 = 新文件 80 / 既有文件 0**，`weakened 0 / deleted 0`（既有 **104** 份测试文件逐字节未改，新文件是一份新增：104 + 1 = 105；`git ls-files packages/dsh-dots/test` 另有 1 份非 `.test.mjs` 的守卫脚本 `push-census-guard.mjs`，同样未动）。
- **回归**（改动后的 `dist` 上既有契约）：`test/chat-preset.test.mjs` → **`tests 35 / pass 35 / fail 0`**（125 `assert.`）；`test/chat-preset-wiring.test.mjs` → **`tests 13 / pass 13 / fail 0`**（47 `assert.`）；`test/preset-dots-row.test.mjs` → **`tests 6 / pass 6 / fail 0`**（37 `assert.`）。回归读数**不等于**新路径已被覆盖，两者分开记。
- **插件全量套件**（`node --test "test/*.test.mjs"`，`.tmp/b55-guard/lane-h/suite-glob.out`）→ **`tests 1323 / pass 1321 / fail 0 / skipped 2`**（基线 1,320 / 1,318 / 0 / 2；不带参数的 `node --test` 还会把 `test/push-census-guard.mjs` 这个不注册 node:test 用例的守卫脚本记为 1 条，读作 1,324 / 1,322）。
- **红证四份**（Designer 在最终 14 用例文件上复跑，`.tmp/b55-guard/red-final/r*.log`）：`r1.log` = **`src` / `dist` 双 HEAD** → **`tests 14 / pass 0 / fail 14`**，全红；`r1b.log` = **HEAD 的 `dist` + 工作树（b55）的 `src`** → **`tests 14 / pass 1 / fail 13`**，唯一那条 pass 就是**只读 `src` 字符串的静态钉**（`apply()` 先掩码、后监听器），它不看 `dist`；`r2.log` = 删掉 `apply()` 里的 `installChatToolPresetMask(ctx)` 一行（**b48B 那个「只有监听器」的形状**）→ **`tests 14 / pass 6 / fail 8`**，红的正是 M-01 / M-04 / M-05 / M-06 / M-07 / M-09 / M-11 / M-12，其中 **M-01**（切成 chat 后可见集必须立刻变空）的 `actual` 是那 9 个全局工具、`expected: []`（「没有修复就 fail-open」的逐字证据）；`r3.log` = 把掩码的 `restrict` 调用从接收者上摘下来 → **`tests 14 / pass 5 / fail 9`**，在 `apply()` 处以 `E_CHAT_DENY_FAILED` / `preset-restrict-threw` / 假 trace「`tools.restrict()` 丢了接收者」失败。
- **`dist` 与最终字节**：测试文件是在 `dist` 之后才追加 M-11/M-12/M-13 的，**`dist` 没有为这次纯测试追加重建**（哈希校验不变）⇒ 运行中宿主加载的字节仍等于最终字节。

**部署状态与实机探针（JSON 快照捕获于 2026-12-07 18:57；探针 19:30–19:35 是唯一授权的一次）**：用户于 **2026-12-07 18:24:32** 自己重启了 DSH（主进程 pid **16012**；dsh-dots 宿主半进程 pid **21368** 起于 18:24:36），`~/.dsh/dots/host-load.json` = `{"pid":21368,"loadedAt":"2026-12-07T10:24:56.560Z","distBuiltAt":"2026-12-06T13:29:53.600Z","pluginVersion":"1.0.0","syncIntervalMs":300000}`——但**这份 JSON 是 2026-12-07 18:57 捕获的快照，不是稳定事实**：该文件**每次 dsh-dots 激活都会被重写**（`packages/dsh-dots/src/sync/hostLoad.ts:35-42`），同一 pid 21368 已在 **19:16:45 重新落戳**（`loadedAt` `2026-12-07T11:16:45.603Z`、`distBuiltAt` `2026-12-07T10:35:19.369Z` = 18:35 那次就地重建）；重戳之后 `loadedAt` 只是**那次激活的瞬间**、`distBuiltAt` 只是**当时磁盘上的 mtime**，**不再证明本进程加载了哪些字节**。加载结论因此改挂在不可变证据上：lane-F 对 21:29:53 那次构建冻结的 `dist-build1/2.sha256.txt`（85/85）、2026-12-07 18:27 的 pre-build == build1 == build2 逐字节对等、`guard.ts` 自 2026-12-06 21:28:43 起未再改、lane-h 的台账 / 全新构建对拍（`.tmp/b55-guard/lane-h/dist-vs-lanef-ledger.txt`、`dist-vs-fresh.txt`）⇒ 进程加载的是 **b55 的 `dist`**，且与工作树 `dist`、与当前 `src` 的新构建逐字节相同（85/85 文件）。**探针：路径 (b) 切 preset = PASS**——GUI **新会话**（`standard` 下铸出的空白会话）→ preset chip → **Chat** → 一句话 → Enter；`session-a5ab7b1b-cf7a-4b34-81f8-baf371243148`，创建 header `agentPreset:"standard"`（createdAt `1796643034185` = 19:30:34.185）、转录 8,371 B / 9 个 zstd 帧 / 18,221 B JSONL / 22 条记录；`agent-preset/selected {agentPreset:"minimal"}` 19:30:55.616（误点）、`agent-preset/selected {agentPreset:"chat"}` **19:31:54.426**、`turn/start` **19:32:51.659**、`request/header` seq 13 **19:32:51.677** 里**没有 `tools` 键**（0 个工具；对照 2026-12-06 的 fail-open 记录是 `tools: array[9]`）、chat persona 在位（system message 3,184 字符）、**1 条 assistant 消息、文本恰好 `NONE`**；那一轮模型 `openai-codex / gpt-6.2-sol`（桌面新会话座位的 last-used 模型，工具列表与模型无关，profile 默认仍是 opencode-go flash），prompt 文本被当时激活的中文 IME 打乱、证据以落盘 header 为准。**覆盖**：路径 (b) 真机 PASS；(a) 直接铸造 / (c) 冷恢复 / 类型化拒绝（`E_CHAT_*`）**仍未探针**（只授权一条会话）⇒ 那几条仍 `unverified`，不外推成「整模块已真机验证」。**清理**：会话目录 + projcache 条目已删（2 秒后复查不存在），`~/.dsh` 深度 4 扫描 0 命中；共享仓库 `~/.dsh/dots/repos/83b24a6a05769119/git-repo` 未动（`9dc7f35`、`status` 0 行、无 `chats/` / `chat-declarations/` / `chat-prompts/`）；冻结 header 是 `standard`，导出器闸门不会发布它；GUI 内存里的 `列出当前可用工具` 行要到下次 DSH 启动才消失（磁盘无残留），用户会话视图已恢复。证据 `.tmp/b55-guard/PROBE-RESULT-b55.md` / `CLEANUP-b55.md` / `probe-result.json` / `probe-session.jsonl` / `probe-session-header-tools.txt` / `probe-01…10*.png` / `read-probe.mjs`。**其余只有源码级依据**：`restrict` 的层归属、`tools/change` 的同步 emit 时序、`mountPreset` 失败时 UI 显示什么；单测用假 `ctx.tools`，真实 `dsh-scope` / `dsh-tools` 的层实现未被单测覆盖。

**评审（三轮独立只读）**：r1（`b55-review`）`P0 0 / P1 0 / P2 2 / P3 5` → r2（`b55-review-r2`）`P0 0 / P1 0 / P2 1 / P3 5`（那个 P2 是过时的部署状态断言，已修）→ r3 delta `P0 0 / P1 0 / P2 0 / P3 3`（N-7 / N-8 / N-9，纯文本，不改代码 / `dist`）；**r3 之后由 lane-i 收口，文本级；独立评审复核见 `.tmp/b55-guard/review-r2-delta/`**。三轮证据目录与逐条结论见 `docs/MODULES.md` §7.42 的「评审」段。

**两个宿主生命周期窗口（理论，本批不修）**：**(i)** 首次 `restrict` 与 `tools/change` 监听器注册之间有一个**同步窗口**——若别的插件在我们 `restrict` 的 emit 上、于它自己的 `tools/change` 监听器里做一次**重入的**全局注册，这次注册不会被掩码过闸。创建 / 恢复仍由 per-agent 兜底覆盖；**被切换**的 agent 会看到那个工具，直到下一次 `tools/change`。本 profile 里没有这种触发者。**(ii)** restriction 归**装配行自己的 fiber** 所有（`<ASAR>/dsh-scope/src/store.ts:226-266`）：这一行被重载 / 拆除（profile / preset 配置编辑）时，已经绑定的 agent 会**暂时**失去掩码，直到 `apply()` 重新跑；如果重载失败，新一代装配会被重新审计为失败（新绑定被拒），但**已经在跑的 agent 继续无掩码运行**。本 profile 里也没有这种触发者（这一行是静态的，没有 profile 编辑）。**本批故意不改这两条 `src`**：现在动 `src` 会让运行中宿主加载的字节不再等于最终字节，而活宿主探针必须验证**恰好**那个要提交的构建（2026-12-07 19:30 的探针验证的就是它，此后 `src` / `dist` 未再动）。

### 15.42 b57 批次：v2 周期把删除 stage 进 index（2026-12-08；append-only）

> 编号说明：§15.41 已是 b55 的小节，b57 这一批顺延为 **§15.42**（不覆盖、不改写 §15.1–§15.41）。**本批落码当时**没有设备动作、没有装 HAP、没有写远端；**2026-12-08 20:14 的替换安装与一次真实 push 见本节末「真机结果」**（后续 docs 提交）。改动 = 一个 rawfile JS（`git-bridge.js`）+ 一份新测试（`tools/test/stageDeletion.test.mjs`）。

**提交状态**：模块 `68a347d`、文档 `171317a` 已由 Lead 提交并推送；本节的「真机结果」附录是后续 docs 提交（待 Lead 提交）。

**实机证据（红证的第一份，逐字）**：平板是 b53 build（`versionCode 1000014`、`updateTime 1796556971336` = 2026-12-06 19:36:11，`.tmp/b56-sync/STATUS.md:10`）。设备侧状态键 `v:1.status` 原样（`.tmp/b56-sync/device/status-1834.txt`）：

```json
{"v":1,"kind":"failed","at":"18:34","atMs":1796726056260,"reason":"远端仓库为空，或分支/引用不存在：Could not find chat-declarations/tab-2ebaed4487652e01.json."}
```

即 `atMs 1796726056260`（2026-12-08 18:34）那一轮，App 显示的原因就是这句。**11 条记录**一条都没出去：`timeline/2026-12-07/records.json` 10 条（`mxcukqhz-recn`、`mxcuk016-m94h`、`mxcumbxf-o5h5`、`mxcun4kh-mqkq`、`mxcuo6aw-v2lg`、`mxcuow62-zztp`、`mxcupep2-aqi0`、`mxcuq0o9-z0fj`、`mxcuvcgl-os17`、`mxcvfrqm-39z5`，`.tmp/b56-sync/device/sandbox-1208/timeline/2026-12-07/records.json`）、`timeline/2026-12-08/records.json` 1 条（`mxedkahz-e7p7`，15:25，`.tmp/b56-sync/device/sandbox-1208/timeline/2026-12-08/records.json:3`）。同时成立：`main == origin/main == 9dc7f35`（`.tmp/b56-sync/TRIGGER-REFUSED.md:28-29`），`9dc7f35` 的树里没有 12-06/07/08（`.tmp/b56-sync/REVIEW-ABORT.md:26`）。

**根因**：`chat-declarations/tab-2ebaed4487652e01.json` **只活在 index 里**——`393a0d4` 添加、`9dc7f35` 删除（`.tmp/b56-sync/REVIEW-ABORT.md:26`），HEAD 与工作区都没有它，index 仍跟踪它。调用链（每一环都有源码行）：上传例外把它留在名单（`apps/arkui-schedule/entry/src/main/ets/model/syncUploadScope.ts:301-304`）→ 脏路径不丢 `workdir = 0` 的行（`git-bridge.js:722`，跳过条件只有 `[1,1,1]`，`:730`）→ 旧 `addCommit` 对缺失文件 `git.add`（修前 `git-bridge.js:2884`，且**不在**同一 op 唯一的 `try` 内，那个 `try` 只包 `git.commit`，修前 `:2886-2896`）→ `NotFoundError` 被分类器 `/NotFound|ResolveRef|NoRefspec|RemoteCapability/` 认成远端问题（`:414-415`）→ `syncCycle.ts:900-903` 对非 push 阶段原样上抛（`stage` 仍是 `'commit'`，`:875`）⇒ `commit`（`:882`）/ `pushMain`（`:885`）从未跑。**没有自愈**：修前桥里 `git.remove` 出现 0 次；`staleIndexPaths`（`:2622`）的判据 `row[1] !== 1 || row[3] === 1 || row[2] !== row[3]`（`:2631`）跳过 head=0 的行；`resetHardOrigin` 只在 push 阶段错误后可达。

**行形状复算（本窗口自己跑的那一步，不引用别人的读数）**：在系统临时目录按真机形状造夹具（提交声明 → 提交它的删除 → `git update-index --add --cacheinfo` 把 HEAD 那版 blob 塞回 index），`git status --porcelain` = `AD chat-declarations/tab-2ebaed4487652e01.json`，用本仓 vendored isomorphic-git **1.25.3**（`apps/arkui-schedule/entry/src/main/resources/rawfile/git/isomorphic-git.VERSION`，`docs/THIRD-PARTY.md:11`）取 `statusMatrix` → 该路径的行逐字是 `["chat-declarations/tab-2ebaed4487652e01.json",0,0,3]`。这解释了为什么判据不能只看 `stage !== 0`：`stage = 3` 表示「与 HEAD、与工作区都不同」，即 index 里有、别处都没有。

**修法**：`git-bridge.js` 的 `addCommit` op（新行号 2859–3006）——白名单循环逐字不动（`:2873-2884`）；stage 前一次 `statusMatrix` 快照（`:2898`）+ `rowByPath`（`:2900-2907`）；逐路径分流（`:2908-2960`）：有文件就 `git.add`（`:2943`）、`workdir = 0` 且被跟踪就 `git.remove({ filepath })`（`:2941`）把删除写进 index、既缺又未跟踪就 typed 失败（`:2921-2924`）；两个 stage 调用的 `NotFoundError` 就地翻译成 `待提交的文件不存在：<path>（本地索引与工作区不一致，本轮提交已中止）`（`:2945-2959`）；stage 后再读一次 `statusMatrix`（`:2971`），`hasStaged` 判据 `!((head===1 && stage===1) || (head===0 && stage===0))`（`:2979`）为假就跳过 `git.commit` 并回当前 HEAD oid（`:2983-2994`）——因为 vendored 1.25.3 在树等于父提交时**不抛** `NothingToCommit`，而是照造空提交。`git.commit` / `isNothingToCommit` 段（`:2995-3005`）逐字节未改。

**红证**：冻结的修前副本 = `.tmp/b57-red/git-bridge-preb57.js`，**131,181 B**、sha256 `2872753C1B4B15DFEE02CC6AA005380051EA214625E3C0EF9215616DA86C3B4E`；本窗口复算 HEAD 的 blob（`git show HEAD:…/git-bridge.js`）逐字节相同、sha256 一致 ⇒ 这份红证跑的确实是「修复前」。对这份冻结桥跑同一套断言（`.tmp/b57-red/stageDeletion.red.test.mjs`，与 `apps/arkui-schedule/tools/test/stageDeletion.test.mjs` 只差载入路径一行）：

```
ℹ tests 6
ℹ pass 2
ℹ fail 4
```

失败的是 **T-DEL-1 / T-DEL-2 / T-DEL-4 / T-DEL-6**，其中 T-DEL-1 与 T-DEL-2 的 `actual` 逐字是 `{"code":"E_GIT","message":"远端仓库为空，或分支/引用不存在：Could not find chat-declarations/tab-2ebaed4487652e01.json."}`——与真机那句同一个字符串（`.tmp/b57-red/red-run.log`）。T-DEL-4 的失败文本是「缺失的本地路径不许被说成『远端仓库为空』：远端仓库为空，或分支/引用不存在：Could not find timeline/2026-12-09/records.json.」。绿的两条是 T-DEL-3（修前也正常 add）与 T-DEL-5（纯范围契约，修复前后同绿）。在修好的桥上同一套断言 = **6/6**（`.tmp/b57-red/live-run-final.log`）。

**门闩（2026-12-08 19:24–19:31 捕获；既有的读数照抄，未跑的东西不写）**：

- tsc 复算：`node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json` → **exit 0**，无诊断输出（`.tmp/b57-gates/tsc.out` 0 B；退出码由命令本身返回，未单独落盘）。
- App 全量 `node --test` 套件：**`tests 3835 / suites 548 / pass 3835 / fail 0 / cancelled 0 / skipped 0`**，exit 0，36.4 s（`.tmp/b57-gates/app-suite.out`；b53 基线 3,829，本批 +6 = 新文件的 6 个用例）。
- 断言台账：HEAD **180 文件 / 16,904 `assert.` / 3,691 用例** → 工作树 **181 / 16,965 / 3,697** = **+61 `assert.` / +6 用例，全部来自新文件 `stageDeletion.test.mjs`**；既有 180 个文件逐文件 delta 全 0，`weakened 0 / deleted 0`（`git archive HEAD` 对拍）。
- validate：`node apps/arkui-schedule/tools/validate-app.mjs` → **exit 0**，`✅ 全部通过：8/8 条规则（JSON5/JSON 70 个、相对 import 720 条、main 静态 import 996 条、页面 12 个、rawfile/git 2 个文件）`。
- overlay 状态（`node apps/arkui-schedule/tools/overlay.mjs status`）：构建前后均 `[overlay] applied=false` / `[overlay] orphans=0`。
- 规则 9：`apps/arkui-schedule/.build-logs/build-20261208-192609.log`（**105,309 B**，mtime **2026-12-08 19:31:19** 晚于最新产品源 `AppScope/app.json5` 的 19:24:19）；`Finished :entry:default@CompileArkTS... after 2 min 16 s 83 ms` **×1（EXECUTED）**、`UP-TO-DATE.*CompileArkTS` **0**、`\bERROR\b` **0**、`BUILD SUCCESSFUL in 4 min 28 s 290 ms` **×1**，`42 tasks / 32 executed / 10 up-to-date`；控制台 `Exit code: 0` + `✓ 产物验收通过`。
- HAP 构建：`entry/build/default/outputs/default/entry-default-unsigned.hap` **6,396,360 B**，sha256 **`D19DF9F8DED1349252A742014254A496DAD56414D0EE8453B891E1CB7C6A0150`**，**16** 个条目；`ets/modules.abc` **3,676,952 B**，sha256 **`4465B6AC0B144A74C9D508BFDB5C1661F9E12D5CD5B5E23584227B0BFAAFB1B3`**；HAP 内 `module.json` 的 `versionCode=1000015`，打包的 `git-bridge.js`（138,294 B）含 `git.remove` / `statusMatrix` / `待提交的文件不存在`。

版本与产物归属：`AppScope/app.json5` 的 `versionCode` 1000014 → 1000015（仅此一行；为替换安装的可证性），HAP 是**未签名**产物，签名与装机由设备车道执行（`unverified`）。

**未验证（整批的诚实边界，一条都不许外推；2026-12-08 20:14 的真机结果见本节末「真机结果」，①③ 已由它关闭、④ 只剩屏上字面句子、⑤ 只剩正式签名与分发）**：① **设备**——装前边界是「没有一次设备动作、修复未安装、平板跑 b53 旧桥」；**现已被替换安装 + 一个真机周期关闭**（`install -r` → `install bundle successfully`，冷启动一次即 `synced`）。② **ArkTS 调用方**——`GitSyncService` / `syncCycle` 在新桥下的真机行为已随那个周期跑通；用例本身仍走测试自带的 host 假实现（HTTP 恒 404，不验证传输）。③ **真实远端 push**——T-DEL-1 只推到本地 bare 远端；**真机那一次 push 打到真实 `origin`，并由 PC 侧独立读到**（`9dc7f35 → 26759e2`，3 files / 24 insertions）。④ **修复后的状态行**——持久化的 after 记录已抓到（`"kind":"synced"`、`reason` 空），**屏上那句字面文案未抓到**（dumpLayout 回的是启动器，再前台化会跑第二个周期，禁止）⇒ 只剩这一项 `unverified`。⑤ 本批不改 `.ets`；HAP 打包与**装机**都已由门闸 / 设备车道验到（未签名产物 → legacy v1 签名的调试包），**正式签名与分发**仍未验。

**复审**：独立只读复审 `b57-review`（`dsh-opencode-go/deepseek-v4.1-flash/high`），判定 **freeze-with-fixes — P0 0 / P1 0 / P2 0 / P3 7**；P3 全为文本与证据出处（`.tmp/b57-review/REVIEW.md`），内核无 P0–P2。本轮文本修正关闭 P3-1（本节末句自相矛盾）、P3-3（「真正的 NotFoundError」被写成已有用例钉住）、P3-5（提交集合的 index 前提）、P3-7（不在本轮 days 内的幽灵仍会复活）；P3-2 / P3-4 / P3-6 保留为记录项（P3-2 只涉及测试文件注释措辞、P3-4 是桥注释措辞、P3-6 是证据出处）。

**真机结果（2026-12-08 20:12–20:18 +08:00；本附录是后续 docs 提交，前面各段的**其它**边界按当时保留，「未验证」①②③⑤ 已被本次真机关闭或收窄）**：修复**已装到平板并跑通一个周期** —— 设备的状态条从 `failed` 变 `synced`，平板把 11 条记录推上真实 `origin`，`9dc7f35 → 26759e2`。本节上面「未验证」的 ①③ 到此关闭，④ 只剩「屏上字面句子」一项，正式签名与分发仍 `unverified`。

**安装身份（替换安装，不是清装）**：

| | versionCode | updateTime | UTC+8 |
| --- | --- | --- | --- |
| before | 1000014（b53） | 1796556971336 | 2026-12-06 19:36:11.336 |
| after | **1000015**（b57） | **1796732058240** | **2026-12-08 20:14:18.240** |

命令 `hdc -t 192.168.1.6:33023 install -r "<signed>"` → `install bundle successfully`（`.tmp/b57-sync/install.out`）；**没有 uninstall、没有 clear-data、没有往 App 沙箱写过任何文件**。装的包由 v1 legacy 流程签出（`-AllowLegacyV1Key`，仅复现、不对外分发）：`entry-default-unsigned-signed.hap`，6,465,221 B，sha256 `BD96AA2280375A99F17759A83AB5E6613BC27E76B249ECBCD1B2E2573D58B5B5`，`verify-app success`。

**签名偏差（写下来免得下一个操作者踩）**：第一跑不带密码参数即以 `[sign-hap] 密码无法打开 keystore：检查 -StorePass / signing/pass.txt` 失败 —— 就是 `signing/README.md` §FAQ 记的 24 B 陈旧 `pass.txt`；只在运行时从 README 记载的值解析 `SIGN_PASS` / `SIGN_KEY_PASS` 重试一次即成功（`pass.txt` 未改、值从未打印），`sign` + `verify-app success`。

**状态（逐字）**：

```
before 20:10:06.431  {"v":1,"kind":"failed","at":"20:10","atMs":1796731806431,"reason":"远端仓库为空，或分支/引用不存在：Could not find chat-declarations/tab-2ebaed4487652e01.json."}
after  20:14:46.705  {"v":1,"kind":"synced","at":"20:14","atMs":1796732086705,"reason":""}
```

失败分支消失、`reason` 为空。周期数 **1**：只有一次 `aa start -b com.itwill.schedule -a EntryAbility`（20:14:33.409），没有下拉刷新、没有第二次启动。

**提交与 refs**：平板 `refs/heads/main` == `refs/remotes/origin/main`：`9dc7f35` → `26759e2c7e2ba9b0fc41b9926c4c64c13c4e409d`；提交 `26759e2 [v2] sync 2 days`，父提交 `9dc7f35`（`.tmp/b57-sync/device/after/ref-heads-main.raw`、`ref-remotes-origin-main.raw`、`pc-log.txt`）。

**远端证明（PC 产品自己的 fetch；活工作副本从未手工动过）**：`git diff --stat 9dc7f35..origin/main` 逐字 =

```
 chat-declarations/tab-5c0b1f28a6de5fcc.json |  1 +
 timeline/2026-12-07/records.json            | 16 ++++++++++++++++
 timeline/2026-12-08/records.json            |  7 +++++++
 3 files changed, 24 insertions(+)
```

幽灵的删除**不产生任何 diff 行**：`9dc7f35` 本来就没有 `chat-declarations/tab-2ebaed4487652e01.json`，所以「没有 D 行」是**预期形状**，不是没删掉；新增的 `chat-declarations/tab-5c0b1f28a6de5fcc.json` 是平板自己那条**活的**声明，不是日程数据。

**数据安全（八份日文件 sha256 与离线备份逐一相等）**：

| 日 | n | `records.json` sha256 | 与 `.tmp/b56-sync/device/sandbox-1208/` |
| --- | --- | --- | --- |
| 2026-11-21 | 1 | `60f9186cb49c4bb531f322c1a6bb5148225cf6ffb68dbcaeefbf24ea5360282e` | 相等 |
| 2026-11-22 | 7 | `431ab8606f4888397feb00b8873d8ffb593b5603db1bc1551f47023f774061ce` | 相等 |
| 2026-11-23 | 3 | `1a35c5f0f9927ca3ce2442150828f2f90823518a9b4cb6dd229d118449af0b4b` | 相等 |
| 2026-11-25 | 4 | `7b5728320213206b842b42a3a9707768afd4b1dc8d9be42394d250ed162183e6` | 相等 |
| 2026-11-27 | 2 | `514545cb0c03fae2e026221e77af543a7c64c20d50684042d8819458e4e0c778` | 相等 |
| 2026-11-28 | 2 | `4448419fa69b2e3e0346fb57de222a6d7202d5871be205e4f309d44cde276d6a` | 相等 |
| 2026-12-07 | 10 | `39eec0a9d2bcf62ff8ce172e00b1b03c76091a47d8338bef241fdb3b7e604286` | 相等 |
| 2026-12-08 | 1 | `de42f61441196A7374261E7A1CB1E4BE9CBF26EC4D4F1A57D30F3EA750279592` | 相等（`mxedkahz-e7p7`） |

`2026-12-06` 前后都不存在（`Test-Path` false）；`timeline/**` 前后同 11 个文件，六个老日 19 条记录一字未动。

**PC 读路径**：20:17:06 插件的 5 分钟 tick 把活工作副本快进到 `HEAD == origin/main == 26759e2`（`.tmp/b57-sync/pc-poll.log` 第 2 行；20:16:36 那次还是 `9dc7f35`）。随后 `timeline_list 2026-12-07` = **10 条**（此前 `0 条`）、`timeline_list 2026-12-08` = **1 条**，id 恰是 `mxcukqhz-recn`、`mxcuk016-m94h`、`mxcumbxf-o5h5`、`mxcun4kh-mqkq`、`mxcuo6aw-v2lg`、`mxcuow62-zztp`、`mxcupep2-aqi0`、`mxcuq0o9-z0fj`、`mxcuvcgl-os17`、`mxcvfrqm-39z5` 加 `mxedkahz-e7p7`，设备列 `desktop-pvrp3qs`。读的是本地共享工作副本（不 pull、不 rebase），所以这里的 `26759e2` 是 20:17:06 的观察值，不是「此刻」的断言。此后 PC 侧自己的周期又在 `26759e2` 之上新增了 `334a5c8 [v2] sync 0 days`（`chats/index.jsonl` + `chats/tab-5c0b1f28a6de5fcc/*`，3 files / 20 insertions，不碰 `timeline/**`），八份日文件的内容不受影响。

**`unverified`（明确留白）**：屏上那句**字面文案**没抓到 —— `uitest dumpLayout` 成功（126,325 B，`device/after/layout.json`）但回的是**启动器**（用户已把另一个 App 提到前台，`com.itwill.schedule` 在 `#BACKGROUND`），再前台化会跑**第二个周期**（本任务禁止）。因此能证明的是持久化记录，而它恰是 `model/syncStatusLine.ts:14/81` 渲染的那份数据；「用户眼睛看到的那一句话」仍是 `unverified`。

**证据与红线**：`.tmp/b57-sync/STATUS.md`、`.tmp/b57-sync/device/before/`、`.tmp/b57-sync/device/after/`、`.tmp/b57-sync/sign.out`、`.tmp/b57-gates/`、`.tmp/b57-review/REVIEW.md`；`schedule_settings` / `persistent_storage` 从未被读，任何令牌 / 口令都没有打印过（证据里也扫过 `token=` / `access_token` / `Bearer` / `AKIA`，零命中）。

### 15.43 b58 验证：平板→PC→平板 聊天发送链路真机首证（2026-12-09；append-only）

> 编号说明：§15.42 已是 b57 的小节，本批顺延为 **§15.43**（不覆盖、不改写 §15.1–§15.42）。**本批只验证、不修补**：没有改一行源码、没有改测试、没有改 `.tmp/**`、没有装新的 HAP 或插件 `dist`、没有 git 写。**`PASS` 只对下面六跳成立**，不覆盖本节登记的六个缺陷——链路通了不等于产品对了。复审：`.tmp/chat-loop/REVIEW.md`（独立只读评审，判定 **`PASS`，P0 0 / P1 1 / P2 2 / P3 6**）。

**目标与授权、成本**：授权范围是「用产品自己的输入区发**一条**消息，走完平板→共享仓库→电脑 DSH 会话→回答→发布回平板」，一次发送、一个真实助手回合；打字与点击由执行者在设备上做（`uitest uiInput inputText` 在本机 `192.168.1.6` 属首用，见 `.tmp/chat-loop/UI-MAP.md` §3.1 的 `unverified` 边界）。实际消耗：**一次真实助手回合**，2 步、2 次工具调用（`dsh_dots` / `timeline_list`）；usage 逐字 `input 3028 / output 154`（`session.jsonl` `seq=15`）与 `input 604 / output 245 / cacheRead 2944`（`seq=22`）⇒ **非缓存输入 3632 + cacheRead 2944 + 输出 399**（提示侧合计 6576 token；这是对「3632 输入」旧写法的订正，复审 F8）。副作用（已授权）：这条消息与它的回答现在**是**用户同步仓库 `chats/tab-5c0b1f28a6de5fcc/session.jsonl` 的一部分——明文、进 git 历史、不可抹除。

**环境与基线**：仓库 `C:\Users\GWL\Desktop\itwillclaude\dsh-sync-suite` @ `85bce47`（那次验证前后 `git status --porcelain` 均为空，验证过程只读，见 `.tmp/chat-loop/REVIEW.md` §5）；设备 `192.168.1.6:33023`、bundle `com.itwill.schedule`；会话 `tab-5c0b1f28a6de5fcc`（标题 `测试`，`agentPreset:"dots"`）；电脑侧活工作副本 `C:\Users\GWL\.dsh\dots\repos\83b24a6a05769119\git-repo`。

| 观测 | 发前（19:56） | 发后（20:14） | 证据 |
| --- | --- | --- | --- |
| 平板 `refs/heads/main` = `refs/remotes/origin/main` | `de6cabbb…` | `ac977dd…` | `device/before/baseline.txt`、`device/after/status-after.txt`（20:10:14）、`device/after/pull2-cycle.txt`（20:12:43） |
| PC 仓库 `HEAD` = `origin/main` | `de6cabbb…` | `ac977dd…` | `pc/baseline.txt`、`pc/final.txt`（`status=[]`、`lastSyncAt=2026-12-09T12:07:32.279Z`） |
| 平板 `session.jsonl` 行数 | 6 | 26 | `device/before/baseline.txt`（`wc -l` 6）、`device/after/status-after.txt`（26） |
| 平板 `meta.json` `messageCount` | 0 | 4 | `device/before/chats/tab-5c0b1f28a6de5fcc/meta.json`、`device/after/chats/tab-5c0b1f28a6de5fcc/meta.json` |
| `chatPrompt` / 投递账本 | 空 / 不存在 | `null` / 一条 | `pc/baseline.txt`（`ledger presence` = `absent`）、`pc/hop56-poll.txt` |

我另外独立复算了两个哈希（不引用别人的读数）：`sha256("sync self-check, ignore")` = `fca683c60ce115e0a4b9dea02f37d5a71e3cca7efc109121fa7871a3570a07c8`，与账本 `payloadSha256` 逐字相同；平板与 PC 两份 `chats/tab-5c0b1f28a6de5fcc/session.jsonl` 逐字节相同、`sha256` = `24cdcf8c38947107b8674251b7e82e4494927d8db6687b91596edcb1fe4eb242`，与 `meta.json.sha256` 相同。

**这条消息的身份**：文本 `sync self-check, ignore`（23 字符、纯 ASCII）；prompt 文件名与 id 都是 `tp-d93a494567d8873e`；文件 141 B、五键逐字 `{"id":"tp-d93a494567d8873e","sessionId":"tab-5c0b1f28a6de5fcc","text":"sync self-check, ignore","createdAt":1796817427491,"origin":"tablet"}`（`device/after/prompt.json`、`device/after/sent-prompts.txt`）；`createdAt 1796817427491` = **2026-12-09 19:57:07.491 +08:00**；PC 账本 `atMs 1796817730674` = **20:02:10.674**（`pc/hop56-poll.txt`）。id 链闭合：`session.jsonl` `user/message seq=11` 的 `"rpcId":"tp-d93a494567d8873e"`。

**逐跳（六跳）**

| # | 跳 | 判定 | 证据（数字我都复算过） |
| --- | --- | --- | --- |
| 1 | 平板：类型 + 发送（产品输入区，唯一一次） | proven | `device/typed.json`（19:56:32，失败的第一次注入，字段仍空、`0/4000`）、`device/typed2.json`（19:56:50，TextArea 文本恰为 `sync self-check, ignore`、计数 `23/4000`）、`device/send.json`（19:57:02，点击前一帧）、`device/sent.json`（19:57:13，`本机写在共享仓库里、还在等同步带过去的消息：1 条`、composer `0/4000`）、`device/after/sent-prompts.txt`（`chat-prompts/tab-5c0b1f28a6de5fcc/` 下**只有** `tp-d93a494567d8873e.json`，141 B） |
| 2 | 平板：prompt 文件落地共享仓库 | proven | 141 B、一行 + `\n`、五键（`device/after/prompt.json`）；提交 `5c54235` 只含这一个 blob（`+1` 行），父提交 `de6cabb` |
| 3 | 平板：推送 + PC 拉到 | proven | `pc/hop56-poll.txt` 的 20:02:14 行：`pc_origin=5c542356af91b285c3305b6503c5e4e7e1033f52`、`lastSync=2026-12-09T11:57:30.048Z`（= 19:57:30，推送之前那次 tick）⇒ PC 的 `origin/main` 已指向平板那份，拉取是它自己的周期做的，没有手工 pull |
| 4 | PC：投递进真实会话 | proven | 账本一条 `{"sessionId":"tab-5c0b1f28a6de5fcc","requestId":"tp-d93a494567d8873e","atMs":1796817730674,"payloadSha256":"fca683c60ce115e0a4b9dea02f37d5a71e3cca7efc109121fa7871a3570a07c8"}`（`pc/hop56-poll.txt`）；`state.json` 记 `lastSyncAt=2026-12-09T12:02:32.701Z`、`chatPrompt: null`、`chatAdopt: null`（`pc/hop7-commit.txt` 的 `== state ==`）；全程没有 `E_PROMPT_*` |
| 5 | PC：回复导出并发布 | proven | `4d21109`（回合开始：`session.jsonl` +10 行、`messageCount 2`、`updatedAt 12:02:10.795Z`）→ `ac977dd`（回答：`session.jsonl` +10 行、`meta.json` 改 6 行、`messageCount 4`、`updatedAt 12:07:12.388Z`）；`pc/hop7-commit.txt` / `pc/hop7-reply.txt` 的 `git show --stat` 逐字；`pc/final.txt` `HEAD=origin/main=ac977dd…` |
| 6 | 平板：拉取并渲染出回答 | proven | 见下一段（三份含正文的产物）；落盘结果 `session.jsonl` 26 行、`messageCount 4`、`sha256 24cdcf8c…` 与 PC 逐字节相同 |

跳 6 的判定**只押在这三份产物**上（都含回答正文，命中数逐份复算）：`device/after/chat2.json`（20:08:49，`自检完成`=2 / `数据通道`=2 / `NBC800S`=2）、`device/after/transcript.jpeg`（20:10:03，截图）、`device/after/pull3/scrolled.json` + `scrolled.jpeg`（20:20:41 / 20:20:42）。**`device/after/pull2/chatdetail3.json` 不能当跳 6 的证据**：那是 20:14:44 的转录**顶部**视图（用户气泡 + `系统` 行），三个标记命中数都是 **0**，回答在折线以下；同批 `pull2/chatdetail2.json`（20:14:25）命中 2/2/2，与 `chat2.json` 同为底部视图。渲染里确实有回答正文，不是「助手块是空的」。

**两条没有被证据支持的子叙述（登记，不修补）**：

1. **`git_sync_status` 的 `synced 20:12` 不存在于任何产物。** 被声称的值是 `atMs 1796818365566`（= 20:12:45.566）；而 20:12:43 那次读到的仍是 `{"kind":"synced","at":"20:08","atMs":1796818088709}`（`device/after/pull2-cycle.txt` 的 `20:12:43 ref=ac977dd… status=…` 行与 `== AFTER cycle 20:12:43 ==` 段，refs 与 26 行都不变）。我在整个 `.tmp/chat-loop/**` 里搜 `1796818365566`，只命中 `STATUS.md` / `REVIEW.md` 两份叙述本身。20:12:37 的 `force-stop` + `aa start` 是真的（同文件 `== FORCE-STOP ==` / `== START 20:12:37 ==`），但它**没有改数据**，不能用来证明跳 6。
2. **`19:57:09` 的「点发送」时刻没有产物。** 有证据的只有 prompt 生成时刻 `19:57:07.491`（`createdAt`）、19:57:02 的点击前帧（`device/send.json`）与 19:57:13 的点击后结果（`device/sent.json`）。`device/send-coords.txt` 的 `800 / 1328` 与 `send.json` 里发送按钮 `[57,1281][1543,1376]` 的中心一致（键盘弹起后的布局）：坐标有效、时刻无源。

**六个缺陷（本批只登记，不修补；括号里是复审编号）**：

| # | 等级 | 缺陷 | 落点（文件:行号） | 一句话修法（方向，不在本批实现） |
| --- | --- | --- | --- | --- |
| 1 | **P1** | 内部提示词与合成运行期上下文被发布进共享仓库，并渲染给用户（复审 F1） | 导出侧 `packages/dsh-dots/src/chats/exportChats.ts:328-351`（`out.push(JSON.stringify(scrubbed.value))` 逐事件原样发布，无类型过滤）；渲染侧 `apps/arkui-schedule/entry/src/main/ets/model/chatList.ts:879-887`（`system/message` → `system` 行） | 导出器加事件/块白名单，渲染器也过滤（两层） |
| 2 | P2 | 助手 `reasoning` 块被当正文拼接渲染；markdown 原样显示（复审 F2） | `model/chatList.ts:349-372`（`contentText` 只判 `part.text` 是字符串，**从不读 `part.type`**）、`:374-387`、`:862-870`；模块注释 `:821-826` 写「只拼 `text` 段」，**文档与代码不一致** | 只拼 `type === "text"` 的段 |
| 3 | P3 | 详情页不重读转录；列表行计数/日期一度陈旧（复审 F4） | `apps/arkui-schedule/entry/src/main/ets/pages/ChatDetail.ets:193-206`（`aboutToAppear` 里 `load()` 一次）与 `:219-221`（`onPageShow` 只刷「待发条数」）；行文本 `model/chatList.ts:949-961` | `onPageShow` 也重读转录；列表在周期 settle / 返回时失效重取 |
| 4 | P3 | 没有正向投递信号：`chatPrompt: null` 既可能是「干净」也可能是「没跑过」（复审 F5） | `packages/dsh-dots/src/engine/settings.ts:302-308`（字段注释）、`:414-420`（`readChatPrompt`） | 写一条正向投递记录，或把账本最后一条 `requestId/atMs` 暴露到面板 |
| 5 | 流程事故（**不是产品缺陷**） | 一次过宽的 `rm -f /data/local/tmp/*.json *.jpeg *.tar` 删掉了更早会话的 scratch 快照（复审 F3） | 披露见 `.tmp/chat-loop/STATUS.md` §Cleanup incident | 任务临时文件放任务自有目录、只删显式路径 |
| 6 | — | 修法归属（一段话，不实现；见下） | — | — |

**缺陷 1 的代价与证据**：`session.jsonl` `system/message seq=10` 的 `data.message.content` 是**单个 `text` 块、3035 字符**（`You are an AI agent powered by DeepSeek Harness.…`），`user/message seq=12` 是 `source.kind = "runtime-context"`（`sections[0].name = "working-directory:current"`）的合成记录；两条都被原样发布，并且在平板上都画出来（`system` 行 + 一个用户气泡），设备证据 `device/after/system-row.jpeg`、`device/after/pull2/chatdetail3.json`、`device/after/pull3/state.jpeg`。同一条合成记录也被计进 `messageCount`（`packages/dsh-dots/src/chats/readSessions.ts:347-356` 只按 `type` 数 `user/message`），所以 `meta.json` 的 `4` = 2 条 user（其中 1 条是合成）+ 2 条 assistant，**不是四个真人/助手回合**；`docs/CHAT-APP.md:209-210` 的「user + assistant 条数」口径本身没错，把「4 条消息」读成四个回合才错。

**缺陷 2 的证据**：`assistant/message seq=15` 的 `content` 是 `[reasoning(449 字), tool-call, tool-call]`（**没有** `text` 块），`seq=22` 是 `[reasoning(127 字), text(371 字)]`；渲染出来的 `助手` 块以英文推理开头、之后才是 `自检完成…`（`device/after/pull3/scrolled.json` 的节点文本、`scrolled.jpeg`）。**渲染器「能画出回答」本身不是缺陷**（跳 6 因此成立）；缺陷是推理被当正文，以及 markdown 刻意不渲染（`**数据通道**`、反引号原样）——后者是**已知的「不做渲染器」边界，不是本批新缺陷**。

**缺陷 3 的证据分两半，别混**：(a) **源码坐实**——转录只在 `aboutToAppear` 读一次（`ChatDetail.ets:196`），`onPageShow` 只刷待发条数（`:219-221`），所以「页面开着时到达的回答要退出重进才看得见」是代码事实；(b) **真机坐实的是列表行**——20:08:36 的 `device/after/list2.json` 那行仍是 `2026-12-08 20:21 · 0 条消息`，而同一时刻平板 `meta.json` 已是 `messageCount 4 / updatedAt 20:07`，到 20:14:07（`device/after/pull2/home2.json`）与 20:19:32（`device/after/pull3/list.json`）才显示 `2026-12-09 20:07 · 4 条消息`。**不把 20:14:44 那次「看起来空」当陈旧证据**：那次经复算只是滚动位置（见跳 6 末段）。「页面开着时到达」的真机对照**没有做** ⇒ 见「未验证」第 1 条。

**缺陷 4 的证据**：`state.json chatPrompt` 在 19:56 → 20:14 的每次读数都是 `null`（`pc/baseline.txt`、`pc/hop56-poll.txt`、`pc/final.txt` 的 `chatPrompt=null`），全程没有 `E_PROMPT_*`。按源码，`null` = 最近一轮全干净**或从未跑过**，两者不可区分；这次「投递成功」只能由账本条目 + 已发布的回答来证明。

**缺陷 5 的边界（写清以免被当成数据事故）**：`/data/local/tmp` 是共享 shell scratch，**不是** App 沙箱（`/data/app/el2/100/base/com.itwill.schedule/...`）、**不是**仓库、**不是**凭据路径；清理之后的证据显示 App 仓库完好（prompt 文件仍在、`session.jsonl` 26 行、refs `ac977dd`），PC 的 `credentials.json` 未被打开。损失是更早会话那些 scratch 快照不可恢复。规则：任务临时文件写在任务自有目录下，删前先列目录、只删显式路径，永不 glob 共享 scratch 目录。

**缺陷 6（修法归属，一段话，不实现）**：主修**必须落在导出器**——`exportChats.ts:328-351` 的逐事件 `out.push` 就是「什么进入共享、durable、跨设备的产物与 git 历史」那道闸；停发 `content[].type === "reasoning"` 的块、停发 `system/message` 与 `source.kind === "runtime-context"` 的记录，才改得动「已经写进历史的东西从此刻起不再增加」。平板渲染器**也必须过滤**（只拼 `type === "text"`、不再产生 `system` 行）——这是纵深防御：对**已经发布过的**转录、对其它读者（第二台平板、任何 `git clone` 这个仓库的人）只能用渲染侧兜住。**只改显示不够**：推理与系统提示词会继续躺在仓库历史和每台设备的本地副本里，谁都能读到，而且每个读者都得各自记得过滤一次。

**复审**：独立只读评审 `chat-loop-review`（`dsh-opencode-go/deepseek-v4.1-flash/high`，不参与实现），判定 **`PASS`（8 跳归并为本节六跳）+ P0 0 / P1 1 / P2 2 / P3 6**（`.tmp/chat-loop/REVIEW.md` §1/§3）。P2 两条 = 复审 F2（推理渲染）与复审 F3（清理事故：计入复审的 P2 计数，但按流程事故处理、不算产品缺陷）；P3 六条里 F4（列表陈旧）/ F5（无正向信号）已并入缺陷 3/4，其余四条在这里按订正口径写死：F6（`synced 20:12` 无产物）、F7（时刻归属）、F8（成本补 cacheRead）、F9（跳 6 证据指针改指 `chat2.json` / `transcript.jpeg` / `pull3/scrolled.*`）。

**未验证（`unverified`）**：
1. 「页面开着时回答到达 ⇒ 必须退出重进」的**真机对照**没做（源码确定、真机未复现）。
2. 列表行陈旧那次的**根因**（页面 tick 未推进 / 索引重读早于快进落地 / 其它）没有做源码级定因，只有两次快照的先后关系。
3. `19:57:09` 的点击时刻，以及 `git_sync_status synced 20:12`（`atMs 1796818365566`）——两条都无产物（见上）。
4. 「全程没有手工 fetch / pull / reset 活工作副本」没有命令日志；时间线与自动 tick 一致，但「没有手工动作」不可由产物证明。
5. 失败路径一次都没跑到：`E_PROMPT_*` 各码、deadline、宿主 `agent-busy`、重复 `requestId`、`accepted:true` 的真实形状——链路成功恰恰意味着它们仍未被走过。
6. 真机上「没有往 App 沙箱手写」——产品自己按设计把 `chat-prompts/<tab>/<tp>.json` 写进 App 的 git-repo；「没有**人工**写入」没有独立日志。
7. 平板上是否曾出现第二条 prompt 文件：所有观测面都只有一条，本地建过又删掉的第二条不会留痕。

**证据索引**：`.tmp/chat-loop/STATUS.md`（执行记录，含上面已订正的两条子叙述）、`.tmp/chat-loop/REVIEW.md`（独立复审）、`.tmp/chat-loop/PC-MAP.md`（PC 半边的模块:行地图）、`.tmp/chat-loop/UI-MAP.md`（平板侧配方与渲染链）、`device/before/`、`device/after/`、`device/after/pull2/`、`device/after/pull3/`、`pc/baseline.txt`、`pc/hop56-poll.txt`、`pc/hop7-commit.txt`、`pc/hop7-reply.txt`、`pc/final.txt`。**写这一节的人没有改动被验证的仓库那份状态**：那次验证前后 `git status --porcelain` 均为空；本批（本节 + `docs/FEATURE-BACKLOG.md` §8 + `docs/FAILURE-MODES.md` §13 + 两处日期订正）只写文档，不碰源码、测试与 `.tmp/**`。另外，PC 数据仓库的提交链我是用只读 git 命令自己复算的（`git log` / `git show --stat` / `rev-parse` / `status`）：`5c54235`（父 `de6cabb`，一个文件 `+1`）→ `4d21109`（父 `5c54235`，`session.jsonl +10`、`meta.json` 11 行）→ `ac977dd`（父 `4d21109`，`session.jsonl +10`、`meta.json` 6 行），`HEAD == origin/main == ac977dd`、`status` 空。

### 15.44 b59 批次：聊天导出器改成字段级 allow-list + 来源白名单两端对齐（2026-12-10；append-only）

> 编号说明：§15.43 已是 b58 的小节，b59 这一批顺延为 **§15.44**（不覆盖、不改写 §15.1–§15.43）。本节只写**已经落在工作树里**的代码事实与**同一棵树上跑过的门**：不重跑套件、不改代码、不改测试；工作树刻意保持未提交（HEAD `aa9085a`）。本节分两部分：前半是 chunk 1/2 落盘时的代码事实与同一棵树上跑过的门；真机证据在末尾小节回填（2026-12-11），除该小节亲自捕获并注明证据文件者外，全文其余各处一律 `unverified`。

**这一节取代哪份数字（先读这段）**：独立只读评审 `.tmp/b59-review/REVIEW.md`（19:47 定稿）评的是 **19:38 那一刻的树**；此后树在 **19:53–20:00** 又动过——两侧的来源白名单落地（导出侧 + 平板读侧）、P3-1…P3-5 全部修掉、`ChatDetail` 的重读补了 `firstShow` 守卫。所以 REVIEW 里的门数（**49 targeted / 1339 plugin / 3842 app**）是**快照数字，已作废**，不得当作本批的数字引用；本节下面「门」那张表才是同一棵树上的数字。REVIEW 的问题清单（P0 0 / P1 0 / P2 2 / P3 5）与随后的修复逐条对得上，作废的只是它的门数。

**发布内容改变了什么**：导出器不再逐行发布原始会话事件，而是把每条事件投影到一张**字段级 allow-list**（`PUBLISHABLE_EVENT_TYPES`，`packages/dsh-dots/src/chats/exportChats.ts:269`；`publishableEventOf()`，`:347`）：

| 事件 | 发布什么 |
| --- | --- |
| `session`（header） | **只发第一条、原样**（重复 header 整行丢弃，P3-1；`:550-553`） |
| `session/title` | 只留 `data.title` |
| `user/message` | `role` + 只有 `{type:"text",text}` 的正文块（空 text 丢且不计数，P3-2；字符串正文归一化成块数组，P3-3） |
| `assistant/message` | `data.message.content` 里的 text 块（没有 text 块整行丢） |
| `tool/call` | 只留 `data.name` |
| `agent-preset/selected` | 只留 `data.agentPreset` |

其余一律不发：`system/message`（真机载荷副本上是 3035 字符的系统提示词）、`developer/message`、`request/header`（7.5 KB 内部工具 JSON schema）、`request/context`、`tool/result`、`usage`、`turn/*`、`step/*`、`permission/*`、`sandbox/*`、`approval/*`、`agent/inbox/spliced`、`session/end-seed`、重复 `session` header；在被保留的类型里，`reasoning` 块 / `stream`（reasoning-chunks）/ `message.source.replayState` / `usage` 也一个都不抄。

**来源白名单合同（两端同一个谓词、同一张表）**：合成 `user/message` 不是用户说的话，按**白名单**丢弃——不是黑名单点名 `runtime-context`：

- 放行：`source` 缺失（`undefined` / `null` / 非对象旧形状）；或非数组对象且 `source.kind.trim()` **逐字**等于 `user`。
- 丢弃（fail-closed）：裸数组（`[]`、`[{kind:"user"}]`）、`{}`、非字符串 `kind`、`"USER"`（大小写不折叠），以及其它所有 kind——2595 个会话的普查见过 19 种（`time-context`、`schedule`、`skill-catalog`、`agent-instructions`、`runtime-context`…）。
- 两侧各**只有一个**具名谓词 `isUserAuthoredSource()` 与一张同名名字表 `USER_MESSAGE_SOURCE_ALLOW`（当前都只有 `['user']`）：导出侧 `exportChats.ts:288` 表 / `:305-312` 谓词，平板读侧 `model/chatList.ts:393` 表 / `:425-437` 谓词。
- **漂移守卫**是逐行对拍：`apps/arkui-schedule/tools/test/chatSourceAllowlistParity.test.mjs`（24 个 `test()`，一张共享输入表，含 `source: []` → 两侧都 `false`）。它是全仓**唯一**同时 import 两侧的文件；其它测试不重复跨侧期望。改任一侧而不改另一侧，这个文件先红。

**计数与哈希的口径**：`meta.messageCount` 只数**已发布**的 `user/message` + `assistant/message` 行（`exportChats.ts:588`，累加在 `:560`）；`meta.sha256` 是**过滤后**文本的哈希（`:589`）。

**门（同一棵树、真实数字，不取整）**：

| 门 | 结果 |
| --- | --- |
| `node tools/build.mjs --check` | PASS |
| `node --test "packages/dsh-dots/test/chats-export*.test.mjs"`（仓库根） | tests 57 / pass 57 / fail 0 |
| 对拍文件单独跑（`chatSourceAllowlistParity.test.mjs`） | tests 24 / pass 24 / fail 0 |
| 插件全量（`cd packages/dsh-dots && node --test "test/*.test.mjs"`） | tests 1347 / pass 1345 / skipped 2 / fail 0 |
| `node apps/arkui-schedule/tools/overlay.mjs status` | applied=false，orphans=0 |
| App 全量 | tests 3875 / suites 552 / pass 3875 / fail 0 |
| `node apps/arkui-schedule/tools/validate-app.mjs` | 8/8（JSON/JSON5 70 文件、相对 import 720、main 静态 import 996、页面 12、rawfile/git 2） |
| `node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json` | exit 0 |

**断言台账（HEAD `aa9085a` → 工作树）**：插件 **106 → 107** 个文件、**7,774 → 7,890** 条 `assert.`；App **188 → 189** 个文件、**16,965 → 17,051** 条。`git diff -U0 -- "*.test.mjs"` 删掉的 `assert.` 行**恰好 2 条**，都来自评审认可的那一次重定向：`chatList.test.mjs` 里旧的 `system/message` 用例（原来断 `messages[0].role === 'system'` + `text === '系统提醒'`，现在断 `messages.length === 0` + `skipped === 1`）。**weakened 0 / deleted 0**。

**用户可见后果与算术（说清楚，不四舍五入）**：真机载荷副本 `chats/tab-5c0b1f28a6de5fcc/session.jsonl` 上，旧 `meta.messageCount` 是 **4** = 2 条 `user/message`（`seq 11` 真实 + `seq 12` `runtime-context` 合成）+ 2 条 `assistant/message`（`seq 15` = reasoning + tool-calls、**没有** text 块；`seq 22` = reasoning 127 字 + text 371 字）。新导出器下 `seq 12` 因来源白名单被丢、`seq 15` 因没有 text 块被丢 ⇒ 1 user + 1 assistant = **2**。于是列表行从「4 条消息」变成「2 条消息」，转录里少掉 `系统` 行与推理前缀。这**不是追溯改写**：它只在一个会话**下一次导出**时发生；仓库里其它会话在重新导出之前仍是旧计数、旧字节。

**每类被丢事件的读者损失（直说）**：完整 DSH 系统提示词；内部工具 JSON schema 与 provider 请求头；developer 指令；runtime context（工作目录、系统提醒）；模型的私有推理（三种重复编码）；工具结果 / 输出与工具参数；token usage；turn / step / permission / sandbox / approval 记账。留下的恰好是「人读聊天气泡」需要的：谁说了什么、标题、工具名、preset。

**旧字节抹不掉（这段不许软化）**：旧的已发布字节仍在 Git 历史里、在每个 clone 里（包括任何还没快进过这些提交的设备）、在平板本地那份旧 `session.jsonl` 里。收紧导出器只改变**今后**写出的内容；保护用户不被**已经发布**的转录伤到的，是读侧过滤（`contentText()` `model/chatList.ts:446`、`toMessages()` `:937`、`system/message` `:995`）。**聊天正文明文同步、进 Git 历史**这条标准披露一字不改。

**P3 项只到 node 级**：P3-1（只发第一条 `session` header）、P3-2（空 text 块不发也不计数）、P3-3（字符串 `content` 归一化成 `[{type:'text',text}]`）、P3-5（标题兜底只读已发布事件），以及 P3-4 的页面守卫——`onPageShow()`（`pages/ChatDetail.ets:230`）现在也调 `refreshTranscript()`（`:387`），`firstShow` 只跳过一次转录重读，失败与 `ok:true`-0 条都不动已渲染转录，无 timer、无轮询。**这些全部只有源码级 + node 用例级证据**，真机 `unverified`。

**诚实的过程发现（流程教训，不是已发布的缺陷）**：chunk 1 开工时 `packages/dsh-dots/dist/chats/exportChats.js` 是**陈旧**的——里面还留着 `Array.isArray(source)`，会把裸数组发布出去；`dist` 与 `src` 直到重建才一致。也就是说那段时间工作树里带着一个与源码矛盾的构建产物。这是流程教训（构建产物必须在断言 / 套件之前重建），没有提交、没有发布，不构成已发布缺陷。

**真机证据（2026-12-11，平板 192.168.1.6:33023）**：设备 bundle 为 `com.itwill.schedule`。构建欠账属实——HAP 为 2026-12-08、新源码为 2026-12-10，遂按 Rule 9 重编（`apps/arkui-schedule/.build-logs/build-20261211-083118.log`）：`CompileArkTS` EXECUTED ×1（2m42s）、UP-TO-DATE `CompileArkTS` 0、ERROR 0、BUILD SUCCESSFUL（42 tasks）。签名走 v1 legacy key，警告原文含义为 `using LEAKED v1 signing key … reproduce-only, never ship or publish`（`sign-console.out` / `sign-console2.out`）；`signing/pass.txt` 与 `itwill-debug.p12` 口令不符是已文档化的已知问题（`signing/README.md`），首签因此报「密码无法打开 keystore」，随后只重试一次、运行时解析口令，未打印任何口令值。只做 `install -r`，结果 `install bundle successfully`（`install.out`）；`versionCode` 不变（1000015），`updateTime` 1796949726264 = 2026-12-11 08:42:06 +08（`after/bm-dump-after.txt`），`installTime` / `firstInstallTime` 未变。已装机 `modules.abc` 哈希为 `unverified`：设备侧文件 Permission denied（`b59-report-evidence.md`），无法与本机 `hap/ets-modules.abc` 比对。

**（c）PASS——自己的消息与回答在同一屏可见**：`b59-detail-projection.jpeg` / `b59-detail-projection.json`（08:51）一屏同时显示用户气泡 `sync self-check, ignore`、工具行 `dsh_dots` 与 `timeline_list`、`助手` 标签，以及完整的 371 字助手回答。这是用户可见的渲染证明。

**（a）NOT DISCRIMINATING → `unverified`**：冷启动同步在详情页首帧之前已把平板本地载荷换成 post-b59 的 6 行投影（1,421 B，sha256 `7f463b5a756b36cdd75abaff19b286bbf1f762e290af2b3aa08f2547a95d852d`），替换时点 08:42:32.899、约早 20 秒，见 `HANDOFF-designer-11.md`（详情页首帧捕获 `b59-detail-1.json` / `b59-detail-1.jpeg` 为 08:42:52–53）。因此平板读侧过滤器从未对旧字节在真机上行使，屏上零 `系统` / prompt / reasoning 命中无判别力，「无 `系统` 行 / 无推理文字上屏」对渲染器仍为 `unverified`，不得由已发布载荷反推屏上行。精确拆分：导出侧已由已发布载荷本身证明——`after/chats/tab-5c0b1f28a6de5fcc/session.jsonl`（6 行）无 `system/message`、无 `reasoning` 块、无 `runtime-context` user 行，repo 载荷 `messageCount` 为 2；渲染侧过滤在真机上仍只有单测证据 ⇒ `unverified`。

**（b）FAILED（环境）→ 可见再现的模型边界**：唯一一条获授权自测消息 `b59-refresh-check`（prompt id `tp-a51a871a17fac0d9`，`after/chat-prompts/tab-5c0b1f28a6de5fcc/tp-a51a871a17fac0d9.json` 的 `createdAt` 1796949806749 = 08:43:26 +08）由 PC 于 08:45:49.235 投递，21 ms 后 turn 以 `turn/end reason {"kind":"blocked"}` 结束、无助手回答产生（投递时点与 blocked 结论见 `HANDOFF-designer-11.md`）——不存在可到达的回答，未重试、未发第二条。量到的边界是：`ChatDetail` 在顶层时不跑同步周期（前台触发归 `Home`），故 `onPageShow` 只能重读本地字节；「可见即重读」模型有代码级证明，其 live 到达的真机测因环境失败，不得宣称 live pull。本次花费已记录在案：一条获授权消息 / 一次被 blocked 的 PC turn，该 prompt 内容现已永久进入同步仓库。

**`messageCount`——两个数字都要认**：平板列表行字面仍显示 `4 条消息`（`b59-list-1.jpeg` / `b59-launch.json`，08:42；那是拉取前渲染的陈旧 index 行——此因果解释据 `.tmp/b59-device/HANDOFF-designer-11.md`，两个数字本身已分别对上述捕获与 `after/chats/index.jsonl` 核验）。仓库 after 捕获为 **2**：`after/chats/index.jsonl` 最后一行 `messageCount` 2、sha256 `7f463b5a756b36cdd75abaff19b286bbf1f762e290af2b3aa08f2547a95d852d`、`updatedAt` `2026-12-10T11:46:23.662Z`（与 `after/chats/tab-5c0b1f28a6de5fcc/meta.json` 一致）。精确因果：「4 条消息」→「2 条消息」由 post-b59 导出器对 `tab-5c0b1f28a6de5fcc` 的重新导出产生（`seq 12` 合成来源与 `seq 15` 无 text 块被丢弃 ⇒ 1 user + 1 assistant = 2，本节上方算术），在平板拉到的 repo 载荷中真实成立，但本趟未在列表行上可见，不得写成屏幕已变为 2。平板 repo refs 由 `ac977dd` 迁至 `dec3d6ff`（main = origin/main），`git_sync_status` 为 `synced 08:49`。

**部署同一性与活进程边界**：`~/.dsh/profiles/desktop/node_modules/dsh-dots` 是指向本仓 `packages/dsh-dots` 的 junction；已部署 `dist/chats/exportChats.js` 与 b59 工作树 dist 逐字节相同（sha256 `cba45c7201056552071eef4192ffaa3c8265b0d2559479719cce2656dd15d6de`，mtime 2026-12-11 08:12:11），内含 `USER_MESSAGE_SOURCE_ALLOW`（`Object.freeze(['user'])`）与 `publishableEventOf`。运行中的 PC 进程在那次导出时刻加载的是 b59 前还是 b59 后 JS 仍为 `unverified`：干净载荷只能证明导出器在某时点跑了 post-b59 代码（产出 `dec3d6ff` 载荷的是 repo 事实），活进程已加载字节的时点不能由 junction / dist 同一性单独证明。

**数据保全**：`timeline/**` before 19 个文件 = after 19 个文件、0 changed（逐文件 sha256 相同，比对 `before/manifest.tsv` 与 `after/manifest.tsv`）；本批只做 `install -r`，未卸载、未清数据、未写 app 沙箱；据本批操作清单（`HANDOFF-designer-11.md`），三份数据备份未被本批触碰，但备份本体不在 before/after manifests 的证据范围内，该点为 `unverified`。

**门 flake 记录（不要把 0 fail 读成无条件）**：2026-12-11 单独干净重跑插件全量恰好复现 chunk 1 的数字（tests 1347 / pass 1345 / skipped 2 / fail 0；证据 `.tmp/b59-gates/plugin-alone-flake-check.out`，运行窗 08:54:23–08:55:29 +08）。更早一次运行报 fail 2，`notStrictEqual` 戳断言 actual == expected == `2026-11-01T00:00:00.000Z`（细节见 `HANDOFF-designer-11.md`），失败测试名未被捕获，根因 `unverified`；因此不得把「0 fail」当作无条件结论，已作废的快照数字不得当作本批的数字引用。

**过程事故（已完全修复，仅文档）**：本批回填行号时，一次 PowerShell 脚本错误地把 .NET 文件 API 的仓库相对路径按进程工作目录（`C:\Users\GWL\Desktop\itwillclaude`）解析，先在仓库外 `docs\` 生成 7 个 0 字节同名文件（已按显式路径删除，该目录 5 个既有文件未动），随后一次数组展开缺陷把 8 份文档中 30 行的 `:` 误替换成数字（如 `:425-437`→`9425-437`）；全部逐 token 复原并复查无残留，未提交任何内容，代码/测试/dist 未受影响。

**证据索引**：本小节捕获集在 `.tmp/b59-device/`：`b59-report-evidence.md`、`HANDOFF-designer-11.md`、`before/`、`after/`、`b59-detail-*.json` / `b59-detail-*.jpeg`、`b59-list-1.jpeg`、`b59-launch.json`，以及 build / sign / install 控制台日志（`build-console.out`、`sign-console.out`、`sign-console2.out`、`install.out`）。未在本小节列出的真机结论一律 `unverified`。

**追加（2026-12-11，(b) 复测与 `blocked` 诊断）**：本追加记录 (b) 的一次复测与随后对两次 `blocked` 的只读诊断；上文 (b) 的 FAILED（环境）判定不变，本追加不改写其措辞。

**复测记录**：恰好一条消息 `b59-refresh-retest` 经产品 composer 发送（prompt `tp-4466fa36693b8f11`，createdAt 1796964192482 = 2026-12-11 12:43:12 +08）；平板 kickCycle 将其推送（refs `dec3d6ff → fdf2aa46`，故该 prompt 已永久进入同步仓库）；PC 于 12:45:49.494 splice seq30，turn seq33 以原文 `{"type":"turn/end","seq":33,"time":1796964349519,"data":{"turn":3,"reason":{"kind":"blocked"}}}` 结束（+25 ms）；无助手回答、无回答导出、未重试、未发第二条。探针量到：Back 返回重建 ChatDetail、app 后台→前台保留同一实例（pid 不变）——但无回复可供重读，(b) 仍为 FAILED（环境）/ 设备未证。

**诊断结论（标注推断层级）**：证据最支持的成因是会话在 host 内被归档：`~/.dsh/storages/workspace.json` 的 `global.archivedSessionIds`（共 40 个 id）含 `tab-5c0b1f28a6de5fcc`（为最后一个/最近条目），文件 mtime 2026-12-11 08:31:28 +08——在 b58 成功（2026-12-09）之后、两次 blocked splice 之前，此后未变；host 的 `blocked` 只由 `agent/pre-step` 在 `step/start` 之前 reject 产生（`dsh-agent-loop/src/agent.ts:354-356`），与归档会话门 `dsh-api-session-controller/src/archived-session-gate.ts:29-32` 的行为吻合（诊断报告逐项引文件）。据此推断：两次投递均被已加载的归档门 reject；busy-latch、prompt-mode、preset guard、model-route 四个假设均被记录反驳。归档的确切时刻/操作者与运行时直接加载确认仍为 `unverified`。

**未来复测前置条件**：任何未来复测须在单独授权下，先核验该会话确已取消归档（不在 `archivedSessionIds` 中且内存集合与磁盘一致），并另发一条新 prompt——两个既往 tp id 均已入账本并被消耗，不得复用。

**证据指针**：`.tmp/b59-retest-b/REPORT.md`、`.tmp/b59-blocked-diagnosis/REPORT.md`。

**追加（2026-12-11，fresh-session 复测未执行：平板锁定）**：本追加记录新会话 (b) 复测停在第一步的原因；上文 (b) 判定不变。

**目的与停止点**：目的为在一个由产品新建的会话上复测 (b)（拟用标题 `b59复测`；旧会话 `tab-5c0b1f28a6de5fcc` 已由用户本人归档，本趟未取消归档、未改任何 host 状态）。结果停在 Phase-0 唤醒证明：首帧 dump（13:09:08 +08）与被动确认（13:09:42）为逐字节相同的黑屏帧（锁屏/熄屏态；其后是否有口令 `unverified` 且不影响判定），app pid 在后台存活；按硬约束未尝试任何唤醒/解锁，其后零设备命令。未创建、未发送任何内容：0 新会话、0 消息、0 助手 turn、无任何发布，单条消息预算完整未动；日程数据按构造未变（无任何设备写入），manifest 对比为 `unverified`（基线从未捕获）。

**重试前置与创建流侦察（只读）**：重试须由用户先将平板解锁至 launcher/app（执行方不得唤醒）；报告侦察的创建入口为 `CloudChatPane` 内的 `新建云端对话`（不是 `DotsPane`），在 sheet 内切 kind 到 `dots 对话`，标题须在 dump 中核验后再点创建（中文注入不可核验时回退 ASCII `b59-retest`）。

**(b) 判定不变与证据指针**：(b) 仍为 FAILED（环境）/ 设备未证，本次尝试未产生新证据。证据：`.tmp/b59-fresh-session/REPORT.md`。

**追加（2026-12-11，fresh-session 复测：回复可见但经重建，(b) 仍未证）**：本追加记录在新会话上的一次 (b) 复测；旧会话两次尝试的 FAILED（环境）措辞不变。

**基线与创建**：唤醒证明通过（13:26:48 解锁后 launcher dump）；基线 timeline manifest 19 个文件，refs `fdf2aa46`。经产品路径恰好新建一个会话：标题输入后在 dump 中核验为恰好 `b59复测`（中文 inputText 生效，ASCII 回退未用），单次点 `创建` 于 13:29:19.916；declaration id `tab-be6eb64e5cf28ced`（标题 `b59复测`、kind dots），平板 kickCycle 推送 `80757ac`；PC 采纳、host 会话于 13:30:50 创建，导出 `65f3afe`。磁盘核验 `workspace.json` 的 `archivedSessionIds` 共 40 个、含新 id 为 False、含旧 `tab-5c0b1f28a6de5fcc` 为 True、mtime 仍为 08:31:28（内存中的门集合与磁盘是否一致为 `unverified`——运行时 turn 结果为判别器）。

**发送与完成**：恰好一条消息 `b59-refresh-fresh`（`tp-79c961359598ca5d`，createdAt 1796967302126）经 composer 发送（输入后核验 `17/4000`、单次点 `发送`）；平板 kickCycle 提交 `b848b717`；PC 于 13:35:50.754 splice seq5 并入账；turn 完成，原文为 `{"type":"turn/end","seq":23,"time":1796967356865,"data":{"turn":1,"reason":{"kind":"completed"}}}`（助手文本 52 + 414 字符；raw 记录 provider `dsh-opencode-go`、model `muse-ember-1.1-free/max`）——无 `blocked`，此为对旧会话归档门诊断的旁证（非独立证明）；PC 导出 `9601b272`（messageCount 3）。

**可见性机制与判定**：发送前实例探针已量到后台→前台保留同一实例（草稿与 pid 32748 不变）。Return #1（前台 13:41:30）与 Return #2（前台 13:56:09，距上次 stamp 超过 15 分钟）在同一实例上都只重读到陈旧的 167 B 本地字节（回复标记 0 命中、本地气泡与待同步提示仍在，polls 显示可见与后台窗口均无 pull；保留实例期间其他触发器 pull 为 `unverified`）；直到 Back→Home 后 pull 完成（13:58:34、refs `9601b272`、内部触发器名 `unverified`）再点行，回复才在**新建**的 ChatDetail 实例中经 `aboutToAppear` 渲染。因此本次 (b) = UNPROVEN-recreated：端到端到达与可见已证，同一实例的 `onPageShow` 重读新鲜字节从未在保留期间触达（代码路径未被证伪）。

**代价、保全与证据指针**：新建会话 1 个留置（id `tab-be6eb64e5cf28ced`、标题 `b59复测`，`chats/tab-be6eb64e5cf28ced/` 在两个仓库的最终 refs `9601b272` 均已发布）；declaration 在历史中（`80757ac`）但最终检查时两个工作树均不在（产品提交 `b848b717` 删除，原因 `unverified`）；消耗 1 个真实助手 turn；消息与回复已永久进入同步仓库；timeline manifest 复测后与基线 19 = 19、逐文件 sha256 相同（diffs 0）；未重试、未发第二条、未建第二个会话、未改 host 状态。证据：`.tmp/b59-fresh-session2/REPORT.md`。

**追加（2026-12-11，b60 本地气泡退场 + b61 搁浅提交回收）**：本追加记录 b60/b61 两批的代码事实、门、独立评审与真机结果；上文 b59 的各条判定不变。本批工作树未提交（HEAD `5202bfc`，开工时 18 个 dirty 路径，收尾时以 `git diff --numstat` 为准）。

**b60 缺陷与修复**：此前已发送的消息在转录到达后仍永久显示气泡下方的小字「本机写下，等同步带过去」，且转录行到达后同一句话再出现一遍——本地条目 `localTexts` 只追加、从不与转录对账。关联键的侦察结论（`.tmp/b60-recon/REPORT.md`）：已完成投递的原始 `user/message` 行里 `data.source.rpcId` 与平板铸的 tp-id **逐字相等**（`tp-79c961359598ca5d`、`tp-d93a494567d8873e` 两例 verbatim；blocked 的两例无任何 `user/message` 行，该键只在 splice 里出现）；键在两个边界被丢弃——导出侧白名单通过后重建成 `role`+正文（不抄 `source`），平板解析侧不读 `source` 其它字段。修复是把这把现成的键接通三处，不发明新键：① 导出器 `publishableUserSourceOf`（`packages/dsh-dots/src/chats/exportChats.ts:327`）：仅当来源白名单通过（`:397` 门禁之后）且 `source.rpcId` trim 后非空字符串时，才发布 `data.source:{kind:"user",rpcId}`（值逐字原样，其它 `source` 字段如 `principal` 永不抄；不满足则已发布行根本没有 `source` 键）。② 平板解析侧新增 `ChatMessage.promptId`（`model/chatList.ts:187`）与纯形状拆分 `promptIdOf`（`:455`，调用在白名单门之后 `:1002-1006`，缺席不写字段），以及纯函数 `reconcileLocalTexts`（`:1078`）：带非空 id 的本地条目**只按精确键退场**（某条转录用户行的 `promptId === id`），永不按文本退场；无 id 的旧条目按文本 + 出现顺序回退（两边都过 `normalizeText` 归一化、一条转录行只消费一次，这是已登记的回退上限）；已被带 id 条目精确命中的转录行不进文本池；blocked 的 tp 从不在转录里出现，故其本地条目永不退场。③ 页面侧 `ChatDetail`：本地条目从裸字符串改成 `{id: outcome.id, text}`（`:586`，`outcome.id` 即 `send()` 返回的 tp-id），`LocalSentRows()` 逐条走转录用户消息同一条渲染路径 `MessageRow('user', item.text)`（`:988-993`）——普通用户气泡，无第二套样式、无小字；旧常量 `LOCAL_BUBBLE_CAPTION` 已删除。对账只在两处发生：`load()` 成功路径（`:347`）与 `refreshTranscript()` 的替换闸内（`:411-415`，与 b59 P3-4 同一道闸）；失败路径与被闸挡下的 0 条刷新都不碰本地条目。待同步计数行沿用 `pendingFactLine(N)`（`model/chatComposer.ts:109`）：只有 `N > 0` 才画，`N <= 0` 不画、也不画「0 条」；全文没有「已送达」一类送达声明。`onPageShow` 的诚实边界不变：它只是重读本地已有字节，不是拉取（真正的 pull 由 Home 侧既有周期触发，见本追加 b61 真机序列）。

**取代声明（Lead 要求登记，近逐字）**：此前「气泡下方一句小字是诚实的本机事实」这一设计，已被用户的产品要求取代——平板是运行在共享转录之上的完整聊天客户端（像 Codex / DeepSeek 这类应用：当前设备渲染并处理一切，对话存在云端/共享仓库里），不是一个只发送、向用户显示本地气泡的队列。**不得重新引入该小字**，本地气泡与转录气泡同形、按关联键退场就是现在的契约。

**b60 附带修**：DotsPane 新增「新建 dots 对话」入口（`pages/panes/DotsPane.ets:503`）：点开同一张 `ChatCreateSheet`，`initialSegment` 传本面板分段 `'dots'`（`:448-451`），弹层内仍可改选云端；云端入口不变（默认 `cloud`，sheet 切换逻辑未动）。这是两个入口、两个默认，不是把两条创建路径合并。

**b61 楔住与诊断**：b60 真机发送时，send 的 kickCycle 在应用退到后台期间被冻结（桥 60 秒无回应），回到前台解冻后先在本地落了提交、随后 push 以 `E_BRIDGE_CALL_TIMEOUT` 失败；该本地提交 `1bf7bbbb`（父提交即 origin `0a15f2f5`，0 behind / 1 ahead，只领先未分叉）此后被**每一个**产品周期在 §11 写闸前拒绝（`E_NOT_SYNCED`，`model/syncProtocol.ts` 的 `assertWritable`，所有周期都在 push 之前撞这道门）——没有任何产品路径能把一个只领先的搁浅提交推上去。只读诊断（`.tmp/b61-diag/REPORT.md`）纠正了 b60 设备报告的一处漏述：搁浅提交 `1bf7bbbb` 含**两**项变更——prompt 文件 `chat-prompts/tab-be6eb64e5cf28ced/tp-1aa5538d728d74c4.json`（文本 `b60-local-retire-dots`），以及 `chat-declarations/tab-60513c7c2d23b5b8.json` 的删除。后者是既定设计（该云端会话已导出存在后、声明 journal 出队时删声明文件），**不是数据丢失**：会话 `tab-60513c7c2d23b5b8` 本身在两端都存在，只是它的声明文件被剪掉；评审 P3-4 因此关闭。

**b61 修复**：`model/syncCycle.ts:runCyclePure` 在 fetch（`:707`）与门禁拒绝（`:762-764`）之间新增「ahead 恢复」分支（`:715-761`）：触发条件钉死为关系 `ahead` 且门禁码正是 `E_NOT_SYNCED`（schema/分支失败、diverged 不进此分支）；先用既有写锁 `runGitWrite` 包住 `pushMain` 把 HEAD 已提交内容快进推上远端（只 push，不 add/commit、不新建提交）；无论 push 成败都**重新 fetch + 重新推导关系与门禁**（`:738-746`）——超时落地（push 抛错但提交已上远端）按对账成功继续正常周期；仍 ahead 则 typed 返回 `E_NOT_SYNCED` 并带上原始错误文本（`:747-752`），搁浅提交原样保留、下周期重试；恢复期间 origin 已非快进移动（diverged）则维持原门禁拒绝（`:754-756`）。恢复分支全程**不调 `resetHardOrigin`**——那会把搁浅提交从 HEAD 上丢掉；`assertWritable` 本身一字未改，为各写者保留。尾推跳过只在恢复证明了 `origin == HEAD` 且本周期没有新提交（`stagePaths` 为空）时（`:937`）。配套地，`gitCommitAtomic` 的 GCA-04 写者计数钉子按名重定向 2→3：恢复 push 是同一把写锁内的第三个写者（名字三写者并列登记 + 恢复分支形状四条新钉），不是放宽。

**门（同一棵工作树、真实数字，不取整）**：

| 门 | 结果 |
| --- | --- |
| `node tools/build.mjs --check`（仓库根 `node tools/build.mjs --check`） | PASS（exit 0） |
| 定向（`chats-export*.test.mjs` 含 privacy；`chatSourceAllowlistParity` 单独，下行） | targeted 65 / 65 pass / 0 fail |
| `chatSourceAllowlistParity.test.mjs` 单独 | 24 / 24 / 0 |
| 插件全量（freeze 时点） | tests 1355 / pass 1353 / skipped 2 / fail 0 |
| App 全量（integration 运行） | **FAIL 1**：OH3 `overlayHygiene` 时序失败（`overlayHygiene.test.mjs:263`，`delay=20ms` 时 restore 计数 4 !== 0）；该文件单独诊断跑 7/7 pass |
| App 全量（freeze1 运行） | **FAIL 1**：GCA-04 写者计数钉子过期（b61 的第三个写者使实际计数 3 ≠ 旧钉子预期的 2，actual 3 / expected 2）；OH3 在该次运行通过 |
| App 全量（freeze2，干净重跑） | **PASS 3896/3896**；批准措辞逐字记为：`app suite passed on clean re-run (freeze2), one earlier OH3 timing failure at overlayHygiene.test.mjs:263 recorded (integration run), GCA-04 pin retargeted by name` |

**独立只读评审（`.tmp/b60-review/REVIEW.md`）**：PASS，P0 0 / P1 0 / P2 0 / P3×5（均不阻断冻结）。P3 清单：① reconcile 键图边沿（普通对象键图 + id 判据用长度而非 trim 非空：空白 id 串 `"  "` 会按「带 id」留存、`"__proto__"` 键赋值被吞而精确退场不发生；两个方向都是 fail-safe 的「不误退场」，真实 id 恒为 `tp-<16hex>` 不可达）；② behind-after-recovery 无专测+尾推跳过的并发窗口（恢复后 origin 再前进时走既有快进分支，代码读通但无专测；窗口内「已同步」字面不精确，无数据丢失）；③ `promptJournal.ts:9` 注释仍引用已删除的小字（本轮 M7 已顺手改写，见下登记）；④ b60 设备报告对搁浅提交的漏述（已由 b61 诊断纠正，本追加同步登记）；⑤ 评审亲跑插件全量时环境 flake 一例（`gui-proxy-fence` 以 ETIMEDOUT 失败，同文件单独重跑 20/20 通过；freeze 捕获为 1355/1353/2/0）——与本批改动面无关。评审的断言台账结论：删除的 `assert.` 行全仓逐条有替代、净增（chatList +37、privacy +36、syncWiring +54、chatDemoAlign +25，均见 REVIEW §G），`weakened 0 / deleted 0` 之外的唯一删除类是评审认可的按名重定向（caption 缺席钉、GCA-04 计数 2→3）。

**真机（2026-12-11，平板 `192.168.1.6:33023`，绝缘于上文 b59 证据）**：

- **vc1000016（M5，b60 构建）**：Rule 9 构建 `CompileArkTS` EXECUTED×1、ERROR 0、**零 ArkTS 修复**（b60 的 `ChatDetail`/`DotsPane` 改动首次编译即过）；`install -r` 已验证 versionCode 1000016。dots 发送（既有会话 `tab-be6eb64e5cf28ced`「b59复测」，文本 `b60-local-retire-dots`，单次点发送）第一帧（发送实例本身）：普通用户气泡×1，`本机写下` 小字计数 **0**（frame-1 caption-0 已真机证明）；随后 push 楔住（即 b61 诊断的那次，提交只落本地、push 60 秒桥超时，此后每个周期 `E_NOT_SYNCED`），未送达、未重发。cloud 在该趟**未尝试发送**：同一仓库已楔住，无授权恢复路径时不拿唯一一条云端消息去赌（既有会话 `tab-60513c7c2d23b5b8`「测试」已核验可复用、未新建）。
- **vc1000017（b61 修楔构建）**：版本号 +1、Rule 9 构建 `CompileArkTS` EXECUTED×1、ERROR 0、零 ArkTS 修复（构建外壳有一处已记录偏差：devecocli 在 BUILD SUCCESSFUL 后挂住未退出，外壳被杀后按既定流程手工跑 overlay restore + 单独跑 HAP 验收，产物字节不受影响）；`install -r` 已验证 versionCode 1000017。**解楔 PASS-landed**：装后第一次前台启动（16:18:08）即走 b61 恢复分支把 `1bf7bbbb` 快进推送落地（stamp `synced 16:18`，干净落地不是超时后对账；PC 于 16:20:55 自行周期推进到 `1bf7bbbb`，prompt 在、声明文件不在——预期形状）。Dots 搁浅 prompt 随之送达：PC splice seq24、turn `completed` seq38、导出 `2cc4748`(mc4)→`2747d7f`(mc6)；最终帧（一颗普通用户气泡、小字 0、回复可见）是在**装后首次打开的新实例**里截到的（M5 的发送实例已随重装死亡），因此**真机退场未由该帧宣称**——退场证据 = 单元测试 + M5 frame-1 小字 0 证明。Cloud 随后复用既有「测试」会话发送恰好一条（`tp-4dc2e6d6e8038fdd`）：frame-1（保留的发送实例）普通气泡×1、小字 0、待同步计数行×1；其 kickCycle 提交在解冻时再次 push 超时楔住（`E_BRIDGE_CALL_TIMEOUT`），随后被 **b61 恢复分支本身**在 Back→Home 的 Home-show 周期发布（stamp `synced 16:41`）——这是修复的第二次真机活证；PC splice seq17、turn `completed` seq24、导出 `9855b83`(mc3)→`9697efd`(mc4)；最终帧（一颗气泡、小字 0、回复可见）在 Back 已销毁发送实例后**新建的实例**里，因此云端最终帧的退场同样只到单元测试证据，保留实例帧只证明 pending 渲染（小字 0）。
- **日程保全**：两趟 timeline 全量 manifest 均为 19 = 19、逐文件 sha256 相同、0 diff（b60 与 b61 各一份 before/after 对照）。

**代价**：b61 车道 0 新建会话（cloud 复用既有 `tab-60513c7c2d23b5b8`，dots 沿用 M5 发送的搁浅 prompt、0 条新 dots 消息）；真实消耗 = 1 条 cloud 消息 + 其 1 个完成 turn、dots 1 个完成 turn（消费的是 M5 那条搁浅 prompt）、vc1000016 与 vc1000017 两次 `install -r`。两条 turn 的 token 用量均 `unverified`（未读、未宣称）。

**剩余缺口（登记，不宣称关闭）**：demo 渲染器对等（Markdown / KaTeX / Mermaid——vendored demo 渲染器与 ArkUI 纯文本渲染的差距）仍开放，不在本批范围；user 右侧气泡 / assistant 整行 / 无分隔线的形状是此前已与 demo 对齐过的部分，本批未动。

**证据指针**：`.tmp/b60-recon/REPORT.md`、`.tmp/b61-diag/REPORT.md`、`.tmp/b60-device/REPORT.md`、`.tmp/b61-device/REPORT.md`、`.tmp/b60-review/REVIEW.md`（`.tmp` 为 git-ignored 的证据目录，指针风格与既有追加一致）。本轮 M7 的文档订正（本文追加、`docs/CHAT-SEND-PATH.md` §5、`docs/CHAT-APP.md` §5/§9.2、`docs/MODULES.md` §7.45、`model/promptJournal.ts:9` 一处注释）只改文档与一处注释，零行为变化；评审 P3-3、P3-4 至此关闭，P3-1/P3-2/P3-5 按上登记留待后续批次。

**追加（2026-12-11，b62 保活页面到达：重新可见时请求前台周期 + P3-1 硬化 / P3-2 专测收尾）**：本追加记录 b62 的代码事实、门、独立评审（Phase 1 + Phase 2）与真机证据；上文 b60/b61 追加的判定不变，唯「`onPageShow` 只是重读、不拉取」这一条在**保活页面重新可见**的场景下被本批更新（页面连续可见期间仍不拉取，见下）。本批工作树未提交（HEAD `a40eeda`，即 b60/b61 已提交后的树；开工时 5 个 dirty 文件为 b62 产品/测试增量，版本号 +1 由门禁车道落）。

**触发设计（Option A，`.tmp/b62-recon/REPORT.md` 推荐案）**：`pages/ChatDetail.ets` 新增私有方法 `requestForegroundOnShow()`（`:459`），顺序与首页 `maybeForegroundSync()` 逐项同构：页面状态守卫 → 冷启动挂起守卫（进程单例 `homeStartupSync.snapshot()`：`requested && !attempted` 则返回，首个周期归冷启动）→ 配置冷读（`settingsStore.load(getContext(this))` + `isRepoConfigured`，三字段与首页逐字同形）→ 在途事实（`globalRefreshCoordinator.isRefreshing()`）→ 冷却判定（`shouldRunForegroundTrigger({configured:true, inFlight:false, lastAttemptMs: globalRefreshCoordinator.lastAttemptAt()})`，五分钟冷却）→ 仅当到期或有在途周期时才 `bindBridgeRunner(getContext(this))` 并以 **Chats 形状的自有覆盖项**（`markSyncing` / `runCycle`）调 `runOnce(…, 'foreground')`（触发名复用既有五名闭集，不新增）→ `try/catch` 静默返回（协调器只在未接线时抛，状态行仍是唯一失败面，不弹 toast）→ `disposed` 复检 → 周期完成后 `refreshTranscript()` 重读一次。两处与首页刻意不同的语义：① 在途时**不跳过、跟随等待**——`homeGlobalRefresh` 的跟随者语义（`model/homeGlobalRefresh.ts:231-234`）让与本调用者共享同一次 leader 的结果，完成后再重读；到期计算仍按首页那样把 `inFlight:false` 传给策略，在途事实另行读，两者不互相顶替。② 用自有绑定+覆盖项而非 `undefined`（Chats 下拉的先例）：首页钩子在时合并后照常继承其读回与状态落点，首页钩子不在时也不裸奔。`onPageShow()`（`:246-256`）在非首次 show 时先保留既有立即本地重读（`refreshTranscript()`，b59），再 `void this.requestForegroundOnShow()`；首次 show 仍由 `firstShow` 跳过转录与请求。**无定时器、无轮询、无新增订阅、不新增触发名**；页面连续可见期间没有周期在跑、不会自己拉取——拉取只发生在重新可见这一个时刻，且须先过冷启动守卫、配置与冷却。协调器没有订阅/完成回调 API，唯一完成信号就是等待自己的 `runOnce` promise（leader 或 follower），本批即用此形态，未新建订阅面。

**同批收尾（登记在案，均为已评审 P3 的关闭增量）**：① **P3-1 硬化**（`model/chatList.ts` 的 `reconcileLocalTexts` 键图）：两张普通对象键图改 `Map<string, boolean>`（`:1091`、`:1104`），资格判据由 `length > 0` 改 `trim().length > 0`（`:1097`、`:1110`、`:1134`，键本身仍逐字原样、trim 只判空），与 `promptIdOf` 的 trim 判据统一；`"__proto__"` 精确键进出与空白 id 按文本回退/不匹配留存的用例已钉（`chatList.test.mjs`）。评审 Phase 2 仍登记池侧（文本池）空白/`__proto__` 的测试覆盖缺口为 P3（R-P3-4），本批收的是键图实现面，池侧钉子留待后续。② **P3-2 专测 b61-6**（`syncWiring.test.mjs:1361`）：behind-after-recovery 的 characterization 测试（对已修复代码先绿后钉，非红先行）——恢复 push 落地后 rival 把 origin 再推一格、重 fetch 推导出 `behind` 走既有快进（`landingThenRivalPush` 夹具扩展 `:1213`，只加默认关的可选能力）：恰好一次 push、零新提交、零 `resetHardOrigin`、恰好一次快进、搁浅 SHA 仍是新 origin 的祖先。§7.45 登记的「无专测」缺口至此关闭（`ffFails` 变体仍为可选项，未建）。

**门（freeze2 捕获集 `.tmp/b62-gates2/`，评审 Phase 2 逐文件亲核）**：

| 门 | 结果 |
| --- | --- |
| `node tools/build.mjs --check`（仓库根） | PASS（gate0：tsc + 三处 `node --check`，EXIT=0） |
| App 全量（freeze2，干净重跑，单次运行） | **PASS 3901/3901**（tests 3901 / pass 3901 / fail 0，gate2） |
| `validate-app` | 8/8（JSON5/JSON 70、相对 import 731、main 静态 import 1011、页面 12、rawfile/git 2；gate3） |
| `tsc -p tools/tsconfig.json` | exit 0（gate4，无输出的成功形态） |
| overlay 状态（门前/门后） | applied=false，orphans=0（gate1/gate5 两端同） |
| 版本 bump | `versionCode` 1000017→1000018 一行 diff，其余字节逐字不变（bump_diff；该文件本就无 BOM，不存在「保留 BOM」的说法） |

批准措辞逐字记为：`app suite passed on clean re-run (freeze2, 3901/3901), one earlier OH3 timing failure at overlayHygiene.test.mjs:263 recorded (integration run), GCA-04 pin retargeted by name (freeze1 FAIL then retarget 2→3, freeze2 PASS with OH3 ✔)`。**归因边界（评审 Phase 2 明确要求）**：integration 运行的 OH3 时序失败（`overlayHygiene.test.mjs:263`）与 freeze1 的 GCA-04 失败→按名重定向 2→3，是执行方记录在案的历史（freeze2 捕获集里没有 integration/freeze1 的捕获文件，评审未从捕获复核这两段），不得写成评审亲核事实；freeze2 本身是一次干净的单次 PASS（3901/3901、OH3 在该次通过）。插件面：**b62 未改插件代码**，全量插件套件按 Lead 指示未在 freeze 重跑；可引的插件定向数字是 chunk 1 记录的 targeted 65 / parity 24（`chats-export*` 与 `chatSourceAllowlistParity`，沿用 b60 freeze 时点的数字），不得写成 b62 freeze 的重跑结果。

**独立评审（`.tmp/b62-review/REVIEW-PHASE1.md` + `REVIEW-PHASE2.md`）**：**PASS-with-P3，P0 0 / P1 0 / P2 0 / P3 8**，代码面无 must-fix，文档面以 Phase 2 §6 的八条强制陈述为准（本追加逐条落实，不软化）。P3 清单：Phase 1 的五条测试质量项（R-P3-1…R-P3-3：CDA-14 的配置门/绑定范围/中间 `disposed` 复检钉子缺口；R-P3-4：池侧空白/`__proto__` 覆盖缺口；R-P3-5：authored ancestry map），Phase 2 不升级；Phase 2 新增三条——**R2-P3-1 pending 行陈旧**（完成路径从不清点 pending：`refreshPendingCount()` 只在 appear/show（周期请求之前，`ChatDetail.ets:247`）与发送成功（`:685`）时调用，b62 的完成路径（`:507-510`）只重读转录；周期在后台把 journal 剪掉后，屏上条数停在周期前的值直到下次 show/发送——纯外观、下次 show 自愈，登记为后续候选（在 await 的周期后补一次清点），**本批未修、不得宣称已修**）、**R2-P3-2 负对照 skipped-timing**（见真机段）、**R2-P3-3 过期导出器部署 caveat + 真机退场未证**（见真机段）。Phase 1 的「ArkTS 编译 unverified」由真机车道的 Rule 9 构建关闭（下段）。

**真机（2026-12-11，平板 `192.168.1.6:33023`，绝缘于上文 b60/b61 证据；实例与帧标签按评审 Phase 2 §6 逐条）**：

- **构建 vc1000018**：Rule 9 构建 `CompileArkTS` EXECUTED×1、`\bERROR\b` 0、**零 ArkTS 修复**（b62 的 ChatDetail 触发面与 chatList 硬化首次编译即过；编译证据是构建日志本身）。外壳偏差同 b61 前例：devecocli 在产物验收通过后挂住未退出（低 CPU 存活），经 `job_kill` 终止；外壳 `finally` 已在此前自行还原 overlay，独立复核 `applied=false`/`orphans=0`，无需手工恢复。`install -r` 已验证 versionCode 1000018、updateTime 1796999580036（install/firstInstall 未变）；设备侧 HAP/`modules.abc` 字节同一性仍 `unverified`（Permission denied，预期；安装身份由 bm 的 versionCode+updateTime 对承载）。
- **一句话链路**：既有 dots 会话 `tab-be6eb64e5cf28ced`「b59复测」复用（0 新建会话），发送恰好一条 `b62-arrival-check`（`tp-c599dad260f077a4`，单次点发送 22:45:22.648，无重试；草稿探针文本只打字未发送、已清零）。**FRAME-A**（发送实例 #1 = 装后进程 pid **37497** 的第一次打开的 ChatDetail，发送当帧）：普通用户气泡×1，`本机写下` 小字计数 **0**，待同步计数行×1，草稿清零。kickCycle 落地 stamp **K = 1797000346740**（synced 22:45），其提交 `fbf3fb16`（仅 prompt 文件）push 成功。PC 侧 splice **seq39**（`source.rpcId = tp-c599dad260f077a4`），turn 完成，原文 `{"type":"turn/end","seq":59,"time":1797000385330,"data":{"turn":3,"reason":{"kind":"completed"}}}`；导出 `0ac11e95`（仅 user 行）→ `eb5fb88f`（user+回复，`messageCount` 9，22:51:10）。
- **FINAL 前台（22:57:50 ≥ K+360 = 22:51:46.740）**：**FRAME-B**（前台后第一帧）——同一 pid 37497、同一实例：本地气泡仍在原位 `[1205,1847][1515,1904]`、回复缺席、转录仍是旧快照（立即重读的陈旧帧），但 tablet refs 已显示 `origin == eb5fb88f…` 而 `heads` 仍 `fbf3fb16…`——即前台周期已在运行、fetch 在途。随后 stamp 前进到 `1797001090448`（synced 22:58）、heads==origin==`eb5fb88f…`（快进拉取完成、平板 session 20 行 sha 与 PC 导出逐字相同）；**FRAME-C**——回复出现在同一实例上（353 字回复节点 + 副标题时间由 `16:25` 前进到 `22:50`），小字计数仍 0。结论：**carrier 已证**——保活实例经 `onPageShow` → 到期前台周期 → 完成重读把回复渲染出来，全程无 Back、无重点击行、无页面重建；「同一实例」的证据 = 执行方日志里 pid 37497 全程连续（dump 节点本身不带 pid）+ 探针前台后草稿 `@State` 存活 + 本地气泡 bounds 在 A→B→C 三帧逐字相同。内部 `[sync-trigger] foreground` hilog 行未读（`unverified`）；归因靠 stamp/refs 时序 + 代码路径（该窗口内唯一一次前台、唯一能 fetch 的就是协调器周期）。
- **FRAME-C 里的重复（必须照实写）**：FRAME-C 滚动后一屏内 `b62-arrival-check` 出现**两次**——转录气泡 `[1205,1105][1515,1162]` 与仍未退场的本地气泡 `[1205,1847][1515,1904]`，小字仍 0、pending 行仍×1。根因在字节层证清：已导出的转录 user 行（seq43）**没有 `source.rpcId`**，故平板侧 `promptIdOf` 为 `undefined`，带 id 的本地条目按设计不按文本退场（`chatList.ts:1077-1079` 的已登记边界），同文两颗气泡必然同屏。诊断（评审独立复核）：原始 host 行 seq43 **有** `data.source = {kind:"user", rpcId:"tp-c599dad260f077a4"}`（扁平形状）；所有已发布快照（`eb5fb88f` 0/3、`0ac11e95` 0/3、`2747d7f` 0/2、`2cc4748` 0/2、`9697efd` 0/2）全部只有 `[role, content]`、无 `source`；磁盘上的 dist 逻辑正确（评审逐谓词追踪：扁平 seq43 形状全过、会原样发出 `source.rpcId`），junction 指向本仓 `packages/dsh-dots` 已核；但运行中的 DSH 主进程族启动于今日 **08:09:52**，早于 allowlist 提交（09:09）、dist 重建（15:46:45）与 rpcId 提交 `d477423`（17:21）且从未重启，dist 重建之后的三次导出（16:20、22:46、22:51）仍丢键——**过期导出器推理（stale-exporter inference）强支持**；进程内已加载代码不可只读检查，「重启后即发出 rpcId」仍是推理、未观察（`unverified`），且重启未做（Lead/用户决定，不在本批）。
- **退场拆分（逐字口径）**：退场逻辑 = 单元测试已证；FRAME-A 普通气泡渲染（小字 0）= 真机已证；b62 到达 carrier（保活实例看见回复）= 真机已证；**同实例完成重读内的本地退场在真机上未证**——被过期导出器的载荷挡住，不是 b62 代码的问题（载荷无键时精确退场不可能触发、带 id 条目拒绝文本退场正是设计行为）；补证路径 = DSH 主进程重启加载现 dist → 新导出带 `source.rpcId` → 另发一条取证。Pending 行在 FRAME-C 仍×1 而 journal 已是 `{"entries":[]}`，即上文 R2-P3-1 的陈旧外观（完成路径不清点），下次 show 自愈，本批未修。
- **负对照 skipped-timing**：回答导出 `eb5fb88f` 落盘于 22:51:10，晚于 K+240 = 22:49:46.740，对照条件（导出已在、冷却未到时前台应不见新回复）从未成立，且首个发送后前台即 FINAL 本身；车道正确地记 skipped-timing、未宣称对照通过。探针 fg（22:39:09，距冷启动尝试约 4m17s < 300s 冷却、stamp 未动、草稿完好）是时序归因的顺带数据点，**不是 FRAME-NEG 通过**，不得升级引用。
- **保全与代价**：timeline 全量 manifest 基线（`.tmp/b62-device/before/`）对最终（`.tmp/b62-device2/after/`）**19 = 19、逐文件 sha256 相同**（集合比对 `diffEntries=0`；manifest 行序与 `now=` 行不同，评审已复算）；无任何日程写入。消耗：1 条消息 + 1 个完成 turn（助手文本 79 + 353 字，token 用量 `unverified`）、永久提交 `fbf3fb16` / `0ac11e95` / `eb5fb88f`、vc1000017→1000018 一次 `install -r`；0 新建会话。demo 渲染器对等（Markdown/KaTeX/Mermaid）仍开放，本批未动、未宣称对等。

**证据指针**：`.tmp/b62-recon/REPORT.md`、`.tmp/b62-gates2/`（freeze2 捕获集）、`.tmp/b62-device/`（并行基线，未覆盖）、`.tmp/b62-device2/REPORT.md` + `.tmp/b62-device2/poll/diag-rpcid-NOTES.md`、`.tmp/b62-review/REVIEW-PHASE1.md` + `.tmp/b62-review/REVIEW-PHASE2.md`（`.tmp` 为 git-ignored 证据目录，指针风格与既有追加一致）。本轮 M7 只改这两份文档（本追加 + `docs/MODULES.md` §7.46），零行为变化。

**追加（2026-12-11 夜 → 2026-12-12，b63 输入框自适应高度（封顶截断）+ 会话列表时间分组）**：本追加记录 b63 两条车道的代码事实、门、独立评审（Phase 2）与真机证据；上文判定不变，唯输入框「超过 6 行后框内滚动」的预期（nextplan §2.5 的验收设想）被本批真机结果**证伪并更正**为截断显示（见下「车道 A」，不得再宣称内滚动）。本批工作树未提交（HEAD `855b40d`，即 b62 已提交后的树；16 个 dirty 路径为 b63 产品/测试集）。

**车道 A（输入框高度，`components/ChatComposer.ets`，唯一产品文件）**：SDK 逐字核过的 API——`text_area.d.ts`：未设高度时按内容自适应、设了 `.height(...)` 就固定（`:146` 一带，故删固定高度 `.height(SPACING.xl*4)`）；单参 `minLines`（`:879`，@since 20）与 `maxLines`（`:864`）。落地是 `.minLines(2)` + 单参 `.maxLines(6)`（项目目标 API 26，编译与运行时范围都满足），其余（计数、占位、原因行、写入锁定、`maxLength`）未动，纯模型未动。**真机高度（键盘在上帧内比较）**：空框 2 行高 121 < 3 行 166 < 4 行 211 < 5 行 256 < 6 行 301（+45/行）；8 行时高 301 == 6 行封顶（键盘收起帧为空框 128 / 封顶 308，恒定 +7 帧偏移已注明）；草稿清零后高度恢复 128、提示与 `0/4000` 恢复。**封顶行为 = 截断显示（CLIPPED），不是框内滚动**：7–8 行文本完整保留在框内文本与计数里（len 122、计数 `122/4000`、发送键可见可点），但不可见、不自动滚动（截图为证：框内是第 1–6 行、第 1 行仍在顶部；节点 `scrollable="false"` 在各阶段恒定出现，该标志本身不构成证明，截面证明靠截图 + 顶部行不变）；手指在封顶框内滑动与真实键盘下第 7 行后的光标跟随均 `unverified`（注入输入证据；滑动探针因键盘升起坐标漂移自失效、车道已如实记录）。根因是 API 选择本身：单参 `maxLines` 在**非内联（默认）样式**下按 SDK 设计截断（`text_area.d.ts:852`「In non-inline style, the text is truncated according to the number of lines」），当前 composer 用的正是默认非内联样式——截断是平台行为，不是本次改动的 bug；无数据丢失（全文保留、计数照常、发送键在位）。漏掉的候选机制（评审核出）：双参重载 `maxLines(lines, {overflowMode})`（`:898`，@since 20）配合 `MaxLinesMode.SCROLL`（`text_common.d.ts:2201` 一带，选项类型默认 CLIP），其在非内联样式下的运行时行为 SDK 未声明、**未试**，是后续探针候选、**未实现**，不得宣称已实现内滚动。评审的条件判定逐字登记：composer scroll 子项 **PARTIAL**；若内部滚动被当作硬性通过判据，该子项 **FAIL**（原文条件：`if internal scroll is a hard criterion the sub-claim FAILs`）——本批以「如实登记截断限制」的方式收尾（增长+封顶+计数稳定已证），滚动子项不记通过。随附两处措辞订正（本轮 M7，均为 wording-only、断言语义不变）：`ChatComposer.ets` 高度注释里「超过 6 行后框内滚动（真机表现待验）」改为上述截断实情；`chatDemoAlign.test.mjs` 对应 assert 的消息同步改写。

**车道 B（列表时间分组）**：demo §9 的四标签——今天 / 昨天 / 7 天内 / 30 天内（`docs/CHAT-DEMO-INTEGRATION.md:264` staged 逐字）——由新纯函数 `groupChatsByTime`（`model/chatList.ts`）以**日历日差**分桶实现，桶语义镜像 `formatChatTime` 的时区/墙钟分支（zoned 转本地、unzoned 取墙钟日期、zoned 不可解析回落墙钟，同源同分支，代码注释明写）。§9 未定义、超出 demo 标签的尾部分桶是本批车道的决定并如实标注（不冒充 demo）：更早（>30 天）、时间未知（`updatedAt` 缺失/不可解析，标签复用模块既有 `UNKNOWN_TIME`）；未来时间戳钳入今天（差值 ≤0）；空组不渲染；输入顺序原样保留、不重排（调用方先以 `sortChats(updated)` 倒序喂入）。渲染三面：DotsPane 与 CloudChatPane 各自的 `GroupHeader`、Chats 页的分组 `ListItem`（每面一份近同构的 builder——三份重复登记为维护性 P3，后续触碰时再抽共用件）；纯模型与渲染层均未新增状态。`Chats.ets` 一面要单独标注：分组代码在、靠 `Index.ets:573` 的 legacy 兜底路由可达（`pages/Chats` 已注册路由），但**当前 Home 外壳无入口、不可达**（rail 只有三面板+设置），且未做真机捕获——两面板是真机证明面，Chats 面既不得称真机已证、也不得称死代码。守卫重定向：WS-07（`chatHideWriteScope`）严格更强（数据源逐字钉为 `groupChatsByTime(this.visibleChats)`、恰好两层 `ForEach` + 恰好一处 `ChatRow(`、组头切片禁止任何行动作、旧扁平负控原样保留，再加导入真纯函数的 flatten 语义断言：集合相等、每行恰一次、桶与标签顺序、未来钳入今天；旧断言文本在替换注释里逐字保留，按名替换）；六个守卫文件的重定向净 **+21 条断言**（守卫文件 +18、`chatDemoAlign` 的 CC 钉 +3，评审亲 recount），其中三处 token-swap 站点只是把必需 token 换成 grouped 形状、无内层/负控伴随，按存在性钉子记为弱残余（P3）。基数对账未决：此前车道记录的「6 文件合计 168」与实测 **133 个叶子测试**对不上，评审从 freeze 捕获也无法复算——本追加只记实测数，168 一说标为未决出处，不得引用为已核事实。分组从同一快照重算，**不修复**列表行陈旧缺陷 #16b（分组只会忠实地把陈旧日期分进桶）。

**门（freeze 捕获集 `.tmp/b62-gates2/b63_*`，评审 Phase 2 逐文件亲核）**：

| 门 | 结果 |
| --- | --- |
| bump | `versionCode` 1000018→1000019 一行改动；**前后均无 BOM**，其余字节逐字不变、长度同为 199 B（逐字节核过；不得写「保留了 BOM」） |
| `node tools/build.mjs --check`（仓库根） | PASS（tsc + 三处 `node --check`，EXIT=0） |
| App 全量（freeze，首次运行即过、无重跑触发） | **PASS 3918 tests / 555 suites / pass 3918 / fail 0**（capture 尾行；OH3 ✔ 在该次运行内 3948 ms 通过） |
| `validate-app` | 8/8（JSON5/JSON 70、相对 import 731、main 静态 import 1011、页面 12、rawfile/git 2） |
| `tsc -p tools/tsconfig.json` | exit 0 |
| overlay 状态（门前/门后） | applied=false，orphans=0（两端同；HEAD `855b40d` 前后不变，16 路径门前/门后集合逐字节相同） |

历史归因（沿用 b62 批准口径）：更早一次 OH3 时序失败（`overlayHygiene.test.mjs:263`）记于 b62 integration 运行、本次 freeze 首次运行未复现；GCA-04 按名重定向（2→3）的历史见 b62 追加，站得住。插件代码 b63 未动，插件套件未在本次 freeze 重跑，以上任一数字都不冒充插件重跑结果。

**独立评审（`.tmp/b63-review/REVIEW-B63-PHASE2.md`）**：**PASS-with-P3（条件性）**——P0 0 / P1 0 / P2 0（条件为：以「如实登记截断限制」收尾；若内部滚动是硬判据则子项 FAIL、结论随之降级，见车道 A 逐字条件），P3 共 6 组：① composer 超 6 行截断 vs「框内滚动」目标（含未试的 `MaxLinesMode.SCROLL` 重载探针）；② 两处过期滚动措辞（composer 注释 + CDA assert 消息，本轮 M7 已按评审要求改写、语义不变）；③ 三处 token-swap 存在性弱钉；④ `GroupHeader` 三面重复（抽共用件为后续）；⑤ Chats.ets 分组面在当前外壳不可达的标注义务；⑥ 执行方计数措辞出入（suites 553-vs-555 应以捕获的 555 为准、168-vs-133 基数未决）。b62 Phase 1 的 R-P3-1…5 五条测试质量项原样结转、未升级（b63 分组守卫的「正则+负控+语义」写法是它们日后补强的范式，不是本批关闭项）。

**真机（2026-12-12，平板 `192.168.1.6:33023`，绝缘于上文 b62 证据）**：

- **构建 vc1000019**：Rule 9 `CompileArkTS` EXECUTED×1、`ERROR` 0、**零 ArkTS 修复**；签名第一次即成功；`install -r` 已验证 versionCode 1000019（updateTime 1797035910781，install/firstInstall 未变）。外壳偏差同前例：devecocli 在 BUILD SUCCESSFUL 后挂住（低 CPU 存活），外壳被杀后 `finally` 未跑，经既定流程手工跑 `overlay-restore.ps1` 并独立复核 `applied=false`/`orphans=0`、手工跑 HAP 验收通过（偏差已登记，非静默）。设备侧 HAP 字节同一性仍 `unverified`（Permission denied，预期）。
- **Composer**（既有 `tab-be6eb…` ChatDetail，装后 pid 19747，纯草稿、无发送）：高度表、截断实情、清零恢复均见车道 A；逐行打字方式的账外偏差（底行输入、Enter 后停顿、第 7–8 行改用无点击注入）车道报告已逐帧登记，本追加不复述细节。**发送键全程未点**，零发送由 prompt 文件计数证清：dots×3、cloud×2，与基线同 id 同大小同 mtime。
- **分组**：Dots 面板「昨天」`b59复测 · 2026-12-11 22:50 · 9 条消息」、「7 天内」`测试 · 2026-12-10 19:46 · 2 条消息」；Cloud 面板「昨天」`测试`（`tab-60513c7c2d23b5b8`，mc4）；空组（今天/30 天内/更早/时间未知）在两面均不渲染；组次序与 `updated` 倒序自 dump 文本核验。Chats 页分组未做真机捕获（当前外壳不可达，见车道 B 标注）。
- **保全与代价**：timeline 全量 manifest 对全新基线 **19 = 19、逐文件 sha256 相同**，且与 b62 的 Dec-11 参考 manifest 亦逐项相同（两组 0-diff 对照都在证据里）；chats 索引/meta/session 前后逐字节相同。基线 refs 已由 b62-device2 车道推进到 `eb5fb88f…`（如实记为实际）。代价：**0 消息、0 turn、0 新建会话**（车道 B 亦未新建云端会话——既有 `tab-605…` 系 b61 复用、本批未动它）、vc1000018→1000019 一次 `install -r`。

**PENDING USER RESTART（Lead 要求登记，近逐字）**：DSH 主进程仍是今日 **08:09:52 启动**的那一份（用户自 b62 以来未重启）；运行中的 PC 导出器仍早于 rpcId 发布、本机退场在真机上仍不可验。用户重启 DSH 之后，重新导出应会带上 `source.rpcId`，届时可在**既有**的 `b59-refresh-fresh`（`tab-be6eb…`）与 `b62-arrival-check`（`tab-be6eb…`）消息上直接核验退场、无需任何新发送。重启未由任何车道执行。

**demo 渲染器对等仍开放**：Markdown/KaTeX/Mermaid 的缺口未因本批有任何变化；`.tmp/b62-demo-parity/REPORT.md` 的 Phase-1 原生子集推荐（Option B：纯 TS 解析器 + ArkUI 富文本、KaTeX/Mermaid 进 Phase-2 决策门）仍是立场，本批无渲染器代码、未宣称任何渲染对等。

**证据指针**：`.tmp/b63b/`（车道 B）、`.tmp/b63-guards/`、`.tmp/b62-gates2/b63_*`（freeze 捕获集）、`.tmp/b63-device/REPORT.md`、`.tmp/b63-review/REVIEW-B63-PHASE2.md`、`.tmp/b62-nextplan/REPORT.md`、`.tmp/b62-demo-parity/REPORT.md`（`.tmp/b63a/` 目录不存在——车道 A 的 SDK 核查与真机账在 b63-device 报告与评审 Phase 2 §2 里）（`.tmp` 为 git-ignored 证据目录，指针风格与既有追加一致）。本轮 M7 改动 = 本追加 + `docs/MODULES.md` §7.47 + 上述两处措辞订正（composer 注释一处、`chatDemoAlign` assert 消息一处，语义均为 wording-only、断言不变），零行为变化。

**追加（2026-12-12，b64 回执 ack + Markdown Phase-1 + 输入框真滚动）**：本追加记录 b64 三条车道（回执 R / Markdown M / 滚动 S）与页面集成的代码事实、门、独立评审及真机结果；上文判定不变，唯两处旧结论被本批取代：① b63 的「超 6 行截断、框内滚动未证」对当前构建已过时（车道 S）；② b52 起「无回执、无送达状态」与 §3「电脑零仓库写入、不写回执」对 prompt 通道已过时（车道 R），`docs/CHAT-SEND-PATH.md` 与 `docs/CHAT-APP.md` 的现行口径本轮已外科订正（历史记录不动）。本批工作树未提交（HEAD `df02aad`，20 个 dirty 路径）。

**回执车道 R（电脑唯一写者 + 平板 ack 门）**：回执文件 `chat-acks/<tab-id>/<tp-id>.json` 只由电脑（插件）写，形状恰好四键 `{id, sessionId, requestId, deliveredAt}`、紧凑 JSON + 恰好一个 LF（`requestId === id`、`deliveredAt` 为账本整数时刻 >0、键序规范写出；解析比写入严：重复键/多键（含 `schemaVersion`）/CRLF/坏时刻一律拒）。候选只从「已投递且已落账」三处收集（新鲜投递成功、pending-guard 冲刷后已落账、账本命中回填），其余每一桶都明写排除：host 失败、未就绪/未知/被闩、停队尾、落账失败（含投了但没落账进 guard 的瞬间）、三处早退——**blocked/失败/未就绪永远零 ack**（blocked 在 PC 侧根本到不了落账集）。暂存与随后导出**同一次 commit**（暂存路径并入同一次 add/commit/push），且 ack-only 提交合法（门只看候选非空、不看导出路径）；已存在合法 ack → `alreadyPresent` 不重写、不可读字节 → `invalid` 不覆盖不入提交、坏候选只计数、导出照常落地。崩溃在投递后、落账前时由账本回填（ledger-hit）重派生，`deliveredAt` 取账本时刻而非补写时刻。放行口径窄化：`isConfinedAckPath` 恰好三段、字面 `chat-acks`、`tab-`/`tp-` 复用既有谓词，反斜杠/盘符/空段/大小写变体全拒（评审另加 25 形状探针零漏），`isConfinedSyncPath` 只多这一条。平板侧：`readAcks` 与 `loadChat` **互不依赖**（转录缺失不挡 ack 读；非 `tab-` id 不拼路径、缺目录空索引、文件名 stem 先过谓词才读、逐文件读失败跳过）；`buildAckIndex` 首见胜出、永不抛、坏记录只丢计数；fail-closed 解析器与 PC 同形（恰好四键）。语义三条：**「已送达」只凭 ack**——标签常量 `DELIVERED_TAG`（`model/chatConversation.ts`）是全页唯一例外字面，只在 `isDelivered(local.id, ackIndex)` 为真时渲染（一个渲染点、CDA-07 两处出现钉）；**pending = 既未进转录、也未经 ack**（`countUndelivered`：ack 已到转录未到即退出计数——计数行可能先于转录气泡消失，代码里明写；blocked 永远留计）；清点在 `load()` 成功路径、`refreshTranscript()` 替换闸内（对账后）、发送成功、`aboutToAppear`/`onPageShow` 各一次，失败重读保留旧计数与旧索引——b62 的完成路径不清点陈旧窗口由此修复（真机 FRAME-C 已证，见下）。转录先到、ack 未到的普通情形不宣称任何送达状态。评审后收紧（P3-1）：平板解析器起初容忍 `schemaVersion` 可选键与 `deliveredAt: 0`/浮点，与 PC 恰好四键+整数>0 分叉；现已按名重定向钉紧到落地 schema（exact-4、`requestId` 必写、`deliveredAt` 整数 >0；红→绿 targeted 全过，chatAck 64→65 例），分叉关闭。

**Markdown 车道 M（Phase-1 原生子集）**：新纯函数解析器 `model/chatRender.ts` + 页面 `MessageBody` 渲染（user/assistant 共用一条路径，本地气泡同路；工具行不变、纯文本一行）。子集：行内粗体/斜体/行内代码/链接数据（仅 http/https、大小写不敏感、控制字符拒）、ATX 标题 1–3 级、列表（页面生成 `• `/`N. ` 前缀）、引用、围栏代码块；优先级 code > link > bold > italic，未闭合/空/空格守卫的标记按字面。封顶四档（输入 20000、块 200、每块 span 200、列表项 100/块，超限折叠保文本、不丢字）。链接 Phase-1 **只样式不可点**（全页无点击处理，CDA-15 钉住可执行代码零命中——文件级 grep 的两处只在注释里）。KaTeX/Mermaid 围栏**不渲染**：按普通围栏代码原样显示（inert code），Phase-2 决策（D1–D6，含是否授权取上游 demo、复制语义、真机验机归属）待用户定，本批无渲染器代码冒充。**复制行为变更（已声明）**：长按复制得到的是渲染后文本（SDK API 20 起带 Span 的 Text 上剪贴板为富文本），Markdown 源码不再逐字复制，无 SDK 源文本开关；页面注释与 CDA-15 同步登记。

**滚动车道 S（输入框真滚动）**：双参重载 `.maxLines(6, { overflowMode: MaxLinesMode.SCROLL })`（`text_area.d.ts:898`，枚举 `text_common.d.ts:2201`）落地，且 **`.textOverflow(TextOverflow.Clip)` 是必需的 contingency、不是可选项**：首个 vc20 构建（只有 SCROLL、无显式 textOverflow）真机上 `scrollable=false`、6 行以上够不到；显式 Clip 后 `scrollable=true`、打字自动跟随滚动（10 行时见 LINE05–LINE10 + 光标）、拇指拖回顶部照常（SDK 前置条件 `text_common.d.ts:2157-2161`「只在 textOverflow 为 None 或 Clip 时生效」、默认 Clip 在 `text_area.d.ts:447`——「默认值即满足」真的假定被真机证伪）。高度封顶（6 行）两构建都守住。b63 的截断结论至此被取代；b63 时点本轮 M7 改的那句注释/assert 消息亦被车道 S 的新注释取代（现注释明写「显式设 Clip 的原因 + 真机已证」）。SDK 引用逐条经评审核（全局环境枚举、无需 import）。

**门（freeze 捕获集 `.tmp/b62-gates2/b64_*` + 评审亲跑，数字以捕获为准）**：

| 门 | 结果 |
| --- | --- |
| 插件全量（freeze 时点） | tests 1364 / pass 1359 / skipped 5 / fail 0（run1）；P3-1 收紧只动平板侧，**插件未在收紧后重跑**，此数不得写成收紧后结果 |
| App 全量（freeze） | PASS 4015/4015，suites 573，OH3 ✔（run1）。时点说明：该捕获（10:40）早于 11:18 落地的 contingency 一行，该行由两次 Rule-9 设备构建 + 评审针对性亲跑覆盖，套件内无断言钉它（CC-60 只钉 SCROLL 重载本身） |
| App 全量（P3 收紧后重跑） | **PASS 4016/4016**，suites 573，OH3 ✔（`b64-postp3fix-appsuite.out`，EXIT=0） |
| `validate-app` | 8/8（相对 import 731→738、main 静态 1011→1022，增量即新增 import 面，评审复算一致） |
| `tsc` / build `--check` / overlay | tsc exit 0；`--check` PASS；overlay 门前门后 `applied=false`/`orphans=0`（捕获集同） |

批准措辞逐字记为：`app suite passed on clean re-run (post-P3fix 4016), one earlier OH3 timing failure at overlayHygiene.test.mjs:263 recorded (b62 integration run), GCA-04 retarget history from b62 stands`。断言台账（评审亲算 vs HEAD）：tracked 文件净增（`chatDemoAlign` +52、`chat-prompt-delivery` +3、`chatComposer` +1 等），删而无替代恰好 13 行且逐条有名替换（CC-60/CDA-07/08/12/13、HG-04、PDL-12/29 按名重定向、均为等强或更强），**weakened 0 / silently deleted 0**；新文件断言 `chat-prompt-ack` 71 + `chatAck` 62→收紧后 65 例 + `chatRender` 105。

**独立评审（`.tmp/b64-review/REVIEW.md`）**：**PASS-with-P3，P0 0 / P1 0 / P2 0 / P3 5**。本批 P3：P3-1 schema 分叉（收紧已落地、见回执段）、P3-2 滚动注释过期（车道 S 注释已改写、见上）、P3-3 `refreshPendingCount` 赋值顺序/注释卫生、P3-4 `chatRender`「近线性」注释精度（上限内悲观二次、已有界不崩）、P3-5 `readAcks` 逐文件 IO 失败不计入 skipped（注释/计数对齐）。另：b62 Phase-1 的五条测试质量 P3（R-P3-1…5）原样结转、本批未升级未关闭；b62 评审的 `gui-proxy-fence` 环境 flake 记录沿用为历史（本批插件全量 0 fail、与该 flake 无关）。R2 pending 陈旧（b62 的 R2-P3-1）由本批清点语义修复并有真机证据（下段），不再是开放项。

**真机（含 Step 0，2026-12-12，平板 `192.168.1.6:33023`，绝缘于上文 b62/b63 证据）**：

- **Step 0（vc1000019，rpcId 补证）PASS**：用户重启 DSH（主进程起点 09:46:12）后，运行中导出器换上 post-b60 代码——重导出 `e2066168`（无新发送）载荷 user 行 **3/3 带 `source.rpcId`**（基线 0/3）；发送后导出 `dcbdb367` 4/4。保留实例（pid 19747)FRAME-C：本地气泡恰好×1（转录位、本地退场）、小字 0、无 Back/重点击——**同实例退场首次真机已证**（b62 时被过期载荷挡住的那件事）。残留照实记：Step 0 的 FRAME-C 上 pending 行仍×1（vc19 构建的清点前形态，10:03:53 复读仍在）——该残留由 b64 device 车道在 vc20 上证清（下条），两段不要混标。
- **vc1000020 构建×2、install×2**（同 vc，contingency 重装）：Rule-9 构建均 `CompileArkTS` EXECUTED×1、ERROR 0、零 ArkTS 修复（页面集成的判别联合收窄/函数结果 ForEach/Span 链都一次过）；第一次构建外壳挂住后手工 overlay 还原+手工 HAP 验收；contingency 构建首试 daemon 连接失败（无产物、overlay 由 finally 还原）、重试成功。签名两次 exit 0。
- **Composer 滚动**：contingency 前证伪阶段 `scrollable=false`、多试（光标键/滑动）皆够不到 6 行外；加显式 Clip 后 `scrollable=true`、10 行输入自动跟随（LINE05–LINE10 + 光标在末）、拇指拖回 LINE01–LINE06，高度封顶两构建一致。草稿全清、零发送由 prompt 计数证清。
- **Markdown（既有转录、零发送）**：`tab-5c0b…` 回复的 `**数据通道**` 等四处粗体无字面 `**`（截图证；`` `timeline/**` `` 在代码 span 内保留字面 `**`——代码优先在真机成立）、`• ` 列表、行内代码等宽无反引号；dots 最新回复（粗体结论、列表、代码 span）同形。dump 会把 Span 合并进 Text 节点（Span 数 0），故粗细证据是截图非 dump 属性（`unverified` 项明标）。ATX 标题/引用/围栏/有序列表/链接/斜体以及 KaTeX/Mermaid 在现有转录中不存在，**本段未验、只到单元证据**，不得写成真机已证。
- **Receipt：ack 标签未在真机证得（FAILED-ack-absent，不得软化）**：唯一发送 `b64-receipt-check`（`tp-cab83a9b68e411f1`）正常投递并完成（splice seq83 带 rpcId、账本落账、turn `completed` seq97），两次导出（`34ed67c`、`91739917`）都落地，但 **ack 文件从未出现**（36 轮轮询 + 两提交 tree + 平板终读皆无 `chat-acks/`）。诊断（high-strength inference）：运行中 DSH 主进程起点 **09:46:12 < dist 重建 10:22:15** 且 junction 加载的是 09:46 时点的 dist，ack 写侧逻辑逐行追踪正确（若已加载，`tp-cab8` 本应骑在 `34ed67c` 同次提交）；导出器 rpcId 段已是 post-b60 代码（seq65/83 rpcId 在载荷里），故 FRAME-C 的退场+清零走 rpcId 路径成立，与 ack 缺席无关。同一保留实例（pid 50056）FRAME-C：回复可见、本地退场恰好×1、小字 0、**pending 行消失**（对 b62/Step0 的陈旧 ×1——清点修复真机已证；内部行级归因 `unverified`）。ack 标签渲染与 ack 分支 pending 退出因此仍只到单元证据。
- **PENDING：用户再次重启（post-10:22 dist）**——重启后首个走到暂存的周期应自动回填 ack：`tp-cab83a9b68e411f1` 的 `deliveredAt = 1797047489888`（账本时刻），ack-only 提交即足够、无需新发送，标签可见性届时可直接核验；在此之前该项标 **UNVERIFIED**。重启未由任何车道执行。
- **保全与代价**：timeline 两车道（Step0 与 device）均为 **19 = 19、逐文件 sha 相同**。消耗：Step0 1 消息 + 1 turn、device 车道 1 消息 + 1 turn（各恰好一次点击、无重试）；永久提交——Step0：`e2066168`/`790b93be`/`03688fbe`/`dcbdb367`；device：kick `25bfff0e`、导出 `34ed67c`/`91739917`（**无 ack 提交**）；vc1000019→1000020（install×2 同版本）。0 新建会话（两条消息都用既有 dots 会话）。
- **文档订正登记（本轮 M7）**：`docs/CHAT-SEND-PATH.md`（状态块补 b64 项、§3 电脑行改写、§3 边界第 5 条、§5 平板侧两条与计数口径、`mod-chat-prompt-ack` 两处可选指称改已交付；历史段落不动）、`docs/CHAT-APP.md`（§2 组件/文案行、§5 底部送达与计数、排版条补 Phase-1 渲染与复制口径、末条补完成清点；§9 声明无回执等历史段不动）。`项目理解.md` §1 第 6 条「没有回执」口径需 Lead/Designer 另行更新（本轮不拥有该文件）。

**证据指针**：`.tmp/b64r-pc/`、`.tmp/b64r-tablet/`、`.tmp/b64m/`、`.tmp/b64-page/`、`.tmp/b64-p3fix/`、`.tmp/b62-gates2/b64_*`（freeze 捕获集）+ `b64-postp3fix-appsuite.out`、`.tmp/b64-step0/REPORT.md`、`.tmp/b64-device/REPORT.md` + `.tmp/b64-device/diag-ack-absence.md`、`.tmp/b64-review/REVIEW.md`、`.tmp/b62-nextplan/REPORT.md`、`.tmp/b62-demo-parity/REPORT.md`（`.tmp` 为 git-ignored 证据目录，指针风格与既有追加一致）。

### 15.45 b64 freeze run1 唯一失败（exportJson 确定性）分类 + 干净重跑记录（2026-12-14；append-only）

> 编号说明：本追加在派活时指定为 §15.44，但本文 §15.44 已是 b59 小节（`### 15.44 b59 批次…`，第 3751 行），故顺延为下一个空号 **§15.45**，不重编、不改写 §15.1–§15.44。本追加只做分类 + freeze 重跑记录 + 文档，零代码/测试改动，工作树未提交（HEAD `03a3686e9547d29a794fc4d388b716fe350a793c` + b64 dirty 树）。**device chunk 未启动**（本追加无任何真机动作）。

**分类判定：（a）既存 flake——DOS 2 秒边界跨越（timestamp straddle），与 b64 树无关。** 机制（逐字定位）：导出测试 `exportJson.test.mjs:265-274` 同数据两次导出并断言 `manifest.json` 逐字节相同（freeze 失败正落在这一行，先于 `media.zip` 的比较）；每次导出在 `:156` 经真实 zip 桥写 `media.zip`，再在 `:161-162` 把整包 `sha256Hex(archiveBytes)` 回填为 `manifest.mediaArchive.sha256` 写进 manifest。桥的整包重写在 `git-bridge.js:3176`（`opZipWrite`）：文件条目在 `:3194` 用固定 DOS 时间 `mediaZipFixedDate()`（`:3166-3168`，本地 1980-01-01）写入，但 JSZip 给条目名 `<date>/<sha16>.jpg` **隐式创建的父目录条目**（`2026-11-19/`、`2026-11-20/`）打的是「现在」时间戳，DOS 时间只有 2 秒分辨率（`:3196-3200` `generateAsync`）。因此两次导出若跨过一个 2 秒边界，两个目录条目的 DOS 时间相差 2 秒 → `media.zip` 字节不同 → `mediaArchive.sha256` 不同 → manifest 不同；若落在同一 2 秒桶内则逐字节相同——这解释了为何单独跑几乎总是过、全量跑偶发失败（失败那次该用例耗时 74.373 ms）。
**freeze run1 里唯一不同的字段/值**：`manifest.mediaArchive.sha256`——第一次导出（actual）`889c827aa2af83e19acb0124cb9fdc1e53996837574522263e6d0ce6de4c2a89` vs 第二次导出（expected）`b2528e7eb634908d77c6aa8d7ca3610c2bfb93d16dc699daac394009489459ad`（两值均为 524 字节、2 条目 fixture 整包的 sha256，非逐张媒体 sha：逐张 sha 为 `a5c36e9e…8802c9` / `91075f95…581c1e`，见 `.tmp/b64-exportdiag/manifestcheck.mjs` 与本车道在自测 scratch 的修正重跑 `.tmp/b64-exportclass/manifestcheck_rerun3.txt`：以 expected 值作 `mediaArchive.sha256` 重建的 manifest 恰好 1584 字节，与 freeze 捕获的 `Buffer(1584)` 一致）。`exportedAt` 在测试里是固定字符串（`exportJson.test.mjs:159`），不是本例的差异源；排序、逐张条目均未动。探针直证：`.tmp/b64-exportdiag/zipprobe.txt` 同桶两次 zip sha 相同、跨桶两次 sha 不同且仅目录条目 DOS 时间不同（同值 `…13:36:54` vs `…13:36:56`，文件条目同为固定时间）；`probe_straddle_a.zip` / `probe_straddle_b.zip` 各 524 B 在盘。**这是真实的既存导出器不确定性 bug（登记，本批不修）**：生产路径 `exportService.ets:934-941` 与测试同走此桥、`GitSyncService.ets:329-330` 宣称「同一批条目重复写出的 zip 逐字节相同」在跨 DOS 边界时不成立；修复方向是如 `.tmp/b64-exportdiag/zipprobe_fix.mjs` 探针那样为父目录条目显式写固定日期（自测 scratch 重跑 `.tmp/b64-exportclass/zipprobe_fix_rerun.txt`：跨边界仍逐字节相同，EXIT=0），留待后续批次。
**为何与 b64 无关**：涉事代码路径在干净 HEAD 上原样存在且单独跑同样通过——`git-bridge.js`、`exportJson.test.mjs`、`GitSyncService.ets`、`exportService.ets`、`exportImport.ts` 对 HEAD `03a3686` 均无 diff（本车道亲核）；诊断车道证据文件与 Lead 摘要逐一相符、无矛盾：当前树单独跑 `current_run1.txt` / `current_run2.txt` / `current_run3.txt` 各 tests 8 / pass 8 / fail 0（确定性用例 ✔），干净 HEAD worktree（`.tmp/b64-exportdiag/clean-wt`，HEAD `03a3686`、工作树干净）单独跑 `clean_run1.txt` / `clean_run2.txt` 各 tests 8 / pass 8 / fail 0。freeze run1 的失败是时序运气（跨桶），不是 b64 引入的状态。

**freeze 记录（条件措辞，不得写成无条件「全量通过」）**：b64 freeze run1（`.tmp/b62-gates2/b64freeze_gate2_appsuite_run1.txt`）为 **RED**：tests 4021 / suites 573 / pass 4020 / fail 1 / duration_ms 43457.5378，唯一失败即上文 `exportJson.test.mjs:265` 确定性用例（`manifest.json 必须逐字节相同`），且该次运行内 OH3 通过：`✔ OH3: apply 复制途中被 TerminateProcess 也必须靠 manifest 还原 (5606.4576ms)`。本车道干净重跑（同一棵树、单独一次运行，捕获 `.tmp/b64-exportclass/freeze_appsuite_run1.txt`，EXIT=0；门前/门后 overlay 均 `applied=false` / `orphans=0`）：tests 4021 / suites 573 / pass 4021 / fail 0 / duration_ms 42056.3997，确定性用例 ✔、OH3 行：`✔ OH3: apply 复制途中被 TerminateProcess 也必须靠 manifest 还原 (4945.9645ms)`。批准措辞逐字记为：`app suite passed on clean re-run (4021/4021), one earlier determinism failure recorded (b64 freeze run1, sole failure exportJson determinism, OH3 passed)`——除此条件句外，本文不得宣称无条件全量通过。

**Porcelain 文件级账（`--untracked-files=all`，文件数 ≠ 条目数）**：本追加落盘前实测 **27 个文件**（21 个 tracked 修改 + 6 个 untracked 逐文件：`LocalHost.ets`、`embeddedHost.ets`、`embeddedHostCapabilities.ets`、`boot.html`、`embed-payload.mjs`、`embeddedHost.test.mjs`）；默认 porcelain 只报 26 条（未跟踪目录被折叠），故条目数不得当文件数用。本追加只改 `docs/VERIFICATION.md` 一个既有文件，落盘后为 **28 个文件**（27 + 本文件）。

**证据指针**：`.tmp/b64-exportdiag/zipprobe.txt`、`zipprobe.mjs`、`zipprobe_fix.mjs`、`probe_straddle_a.zip`、`probe_straddle_b.zip`、`decode_capture.mjs`、`capture_decode.txt`、`capture_expected_window.txt`、`capture_actual_window.txt`、`manifestcheck.mjs`、`current_run1.txt`、`current_run2.txt`、`current_run3.txt`、`clean_run1.txt`、`clean_run2.txt`、`porcelain_before_all.txt`、`.tmp/b64-exportdiag/clean-wt/`（干净 HEAD worktree）、`.tmp/b62-gates2/b64freeze_gate2_appsuite_run1.txt`（freeze run1 捕获）、本车道 scratch `.tmp/b64-exportclass/`（`manifestcheck_rerun3.txt`、`zipprobe_fix_rerun.txt`、`freeze_overlay_pre.txt`、`freeze_appsuite_run1.txt`、`freeze_overlay_post.txt`）（`.tmp` 为 git-ignored 证据目录，指针风格与既有追加一致）。本追加是本车道唯一改动文件（全仓 dirty 树里新增的仅此一文件的内容追加），**device chunk 未启动**。

### 15.46 b64 P1c 批次：内嵌本机 DSH 首启白屏的根因、修复，与 vc1000021/vc1000022 双版本真机证据（2026-12-14；append-only）

> 编号说明：§15.45 已是 b64 freeze 小节（`### 15.45 …`，第 3992 行），本追加取下一个空号 **§15.46**，不重编、不改写 §15.1–§15.45，**也不重述 §15.45**（freeze run1 的 `exportJson` 确定性 flake 归因、clean 重跑 4021/4021 都归那节，本节只在「门」里引用本批自己的数字）。本追加覆盖四段实测 + 一段暂存账：A 签名与 K2 装机（vc1000021）、B vc1000021 的启动取证与白屏缺陷、C P1c 修复（vc1000022）、D vc1000022 真机复验、E 33 路径分桶。工作树未提交（HEAD `03a3686e9547d29a794fc4d388b716fe350a793c`，33 路径 dirty、`git diff --cached` 为空）。

**A. 签名与 K2 装机（vc1000021；构建 07:24 起，装机 18:47）**

- **Rule-9 构建（本次新建，非增量）**：`build-run-meta.txt` 记 `START=2026-12-14T07:24:30.8218827+08:00`；控制台逐字 `> hvigor Finished :entry:default@CompileArkTS... after 3 min 46 s 758 ms`（`build-console.out:51`）与 `> hvigor BUILD SUCCESSFUL in 8 min 38 s 388 ms`（`:72`），`42 tasks in total: 23 executed, 19 up-to-date`（`:74`）；`build-20261214-072431.log` 0 行匹配 `\bERROR\b`、0 行 `UP-TO-DATE :entry:default@CompileArkTS`，且该日志 `:1491` / `:1512` / `:1514` 与上述三行逐字同值。产物 `entry-default-unsigned.hap` **152,141,110 B / 47 条目**（`build-console.out:83`），sha256 **`DC1F9C77FA471518EFDA9E3DD51E00E3EF8C1DBD6716D5E6336B83B989617510`**（评审 §1 复核），mtime 2026-12-14T07:33:24；覆盖层 `覆盖 4 个、新建 9 个`（`:7`），结束后 `applied=false` / `orphans=0`（`:43-46`）。
- **签名 attempt 1 = exit 1（已文档化的口令问题，不是新缺陷）**：逐字 `[sign-hap] 密码无法打开 keystore：检查 -StorePass / signing/pass.txt（不要打印密码）`（`sign-hap.ps1:142`；`sign/sign-attempt1.out`、`.exit`=1）。与 `signing/README.md` 里已文档化的 `pass.txt` 口令不符同因（§15.44 也记过同一次失败），**没有产物**、未打印任何口令值。
- **签名 attempt 2 = exit 0**：`Sign Hap success!`（18:36:01.470）→ `verify permission sign success` → `verify-app success`（`sign/sign-attempt2.out`）；signed HAP **152,223,670 B**、mtime **2026-12-14T18:36:01.470+08**、sha256 **`60D345046671A593C800BF5366388131F3B456642B8E324EADF6EEE7AE737E7E`**、**48 条目 = 47 + `.pages.info`**（`sign/signed-entries.txt` 首行 `# total entry count: 48`）；大小差 **+82,560 B** 就是签名块与签名器新增条目。**泄露的 v1 key 警告逐字保留**：`WARNING: [sign-hap] WARNING -AllowLegacyV1Key: using LEAKED v1 signing key (compromised private key) - reproduce-only, never ship or publish with this key`。
- **一个必须点名的陈旧产物**：`apps/arkui-schedule/dist-harmony/arkui-schedule-harmony-debug-signed.hap` 仍是 **152,216,949 B / mtime 2026-12-13 20:37:53 / sha256 `709DFE03A6F28CC3C43927C9D35C0629F5D539CEB57F5FE8FC9E09DC19E30756`**（本车道现场重算）——它**不是**本批产物，**永远不得安装**。
- **K2（vc1000021）**：唯一一次 `install -r` **18:47:40.157 → 18:47:54.161**（14 s），exit 0，逐字 `[Info]App install path:… msg:install bundle successfully.` / `AppMod finish`；`versionCode` **1000020→1000021**、`updateTime` **1797046377308→1797245269662**（18:47:49.662），`installTime` **1794720327159** / `firstInstallTime` **1794719972407** **不变**（原位升级）；timeline **20/20 逐文件 sha 相同**；探针 `top.fellow99.dsh.DshDesktopArk` 的 `bm dump` 原始文本 before/after 逐字节相同（vc 202 / updateTime 1797161842977，本车道重算保存件 sha `d5848fa0c86f…`）；`refs/heads/main` 仍 `98c017ee…`；**应用未启动**（`pidof` 空、无应用窗口、零 tap/key）。
- **独立评审**：**PASS-WITH-NOTES**（无阻断项：audit **10 节**、其中 **§1–§9 全部 PASS**；§10 列 **7 条不可自证项 + 2 处内部不一致**（`k2/SUMMARY.md:41` 探针 `installTime` 本地时渲染的算术笔误、47 vs 48 条目 = 签名器新增 `.pages.info` 的解释）+ **3 条残余风险**；**没有 P0/P1/P2 这一分级**）——`.tmp/p1-device/audit/REVIEW.md` §1–§10。

**B. vc1000021 启动取证 + 白屏缺陷（`.tmp/p1-device/launch/`；2026-12-14 19:25–20:15）**

- **冷启动**：`aa start` 19:25:51.675 → `start ability successfully.` 19:25:52.309（pid 37273）→ **Home 栏 19:25:53.229（+1.55 s）**，首帧即带 Home 栏（`milestones.txt` 记 +1,554 ms、采样粒度约 1.5 s）。
- **首次进本机宿主（唯一成功的一次）**：19:30:06.120 点 `本地 DSH` → `PROBING / 正在确认服务可达…` 出现在 **+3.9 s**（`dump-host-phase1.json`）→ overlay 消失（`dump-host-phase2.json` 在 **+10.9 s** 已无 overlay，有捕获；`milestones.txt:31` 另记 +8.5 s 时只剩 Web 容器 `boot.html`，但该 +8.5 s 时刻没有对应 dump/截图落盘——**车道转述、无捕获、`unverified`**）→ **第一帧宿主 UI +12.70 s**（19:30:18.818：`DSH Desktop` / `选择工作区` / `标准模式` / `发送消息` / `打开侧边栏`）。宿主侧日志：`bootstrap: start` 19:30:00.286 → `tar-extract: 19983 files` 19:30:06.050（**5.764 s**）→ `host: ready at http://127.0.0.1:34513 (token length=43)` 19:30:09.062（**8.776 s**）。
- **白屏的根因（代码层，不是「慢」）**：旧 `LocalHost` **第一帧就挂 Web**（`src` 是纯白的 `boot.html`），并在**宿主 URL 一到就撤 overlay**——那一刻 Web 连首帧都没画；没有看门狗；`onPageEnd` 也没有「只在真页面首帧」的判据。于是「慢」和「死」在屏幕上同形。重入更糟：Back 之后宿主已 wedged，页面仍 loadUrl、仍无 overlay，就是**永久白**。
- **重入 = 空白 + 宿主假死（4 次）**：19:37:54 用系统 Back 离开 → 19:39:49 / 19:43:14 / 19:54:30 / 19:59:28 四次重入全部空白：dump 只有 `Web | text='resource:/RAWFILE/boot.html'`、无 DOM；截图 `shot-localhost-blank-1948.png` / `shot-localhost-blank-1955.png` 纯白。存活性旁证（**以下四条只有车道转述、没有保存的命令输出，逐条 `unverified`**）：`hdc fport tcp:18080 tcp:34513` 后 HEAD/GET `127.0.0.1:18080` 双双 8 s 超时（**无捕获，`unverified`**）；设备 `/proc/net/tcp` 里 `127.0.0.1:86D1`（=34513）LISTEN 而 accepted socket 停在 **CLOSE_WAIT（state 08）**（**无捕获，`unverified`**）；`ps` 的 CPU time 00:01:11 → 00:03:02（空转，**无捕获，`unverified`**）；`node.log` 停在启动（**无 node.log 拷贝，`unverified`**）。有捕获的是 `app.log` 停在 11:31:37Z（写会话那一行，`diag/app.log.txt` 末行）、上面 4 次重入的 dump 与两张纯白截图。**要把「死不是慢」证成，至少需要一份落盘的 `hdc fport` + HEAD/GET 请求与 8 s 超时输出（或 `/proc/net/tcp` 原始行）**；`.tmp/p1-device` 里这两类捕获都没有。**所以「20 s+ 白屏且不恢复」实测是「白 + 进程内宿主不可重启」的组合态**（「白」有 4 次重入 dump + 两张纯白截图；「宿主不可重启」的运行时判定只有车道转述，`unverified`）；产品自己的句子是 `进程内运行时不可重启；如需重试，请退出应用后重新打开`（P1c **之前**的 `LocalHost.ets:222`）。
- **工作区**：19:30:18.818 弹 `无法创建默认工作区，请通过“选择工作区”选择文件夹`；`选择工作区目录` 选择器（沙箱/文档/下载 三 tab、当前目录 `workspace`、`该目录下没有子文件夹`）→ **19:31:43.931 点 `打开`**；19:31:58.724 alert 消失、composer 可用。**唯一一条会话转录**写于 `11:31:37.464Z`（= 打开那一刻）：`…/dsh-home/sessions/--data-storage-el2-base-haps-entry-files-workspace--/session-148dfaca-789c-499c-8275-7b48d750dc42/session.v4.jsonl.zstd`；`dsh-home/sessions` 是 `drwx------`，shell 读不到 ⇒ **该会话的 `agentPreset`（文件级）`unverified`**。
- **未配置 provider/model（`dsh-home/.credentials.yaml` 161 B、mode 600、从未读取；模型弹层 `暂无可用模型`）⇒ 什么都没发**：19:36:59.781 实测即此状态，凭据文件的 `cat`/`wc`/`grep` 全部 `Permission denied`（**值从未读取、也未打印**）。因此「chat / dots 预设会话的答案」这条腿 **`unverified`**；并且 **chat-preset 与 dots-preset 会话在 vc1000021 上都没有被创建**：19:34:37 选 `Chat 纯对话模式`、19:35:13 点 `新建会话` 后 composer 回到 `标准模式`，app.log 无新转录行——草稿在没有首条消息时**不落盘**。
- **仓库安全**：`chats/` **7** 条、`chat-prompts/` **10** 条、`timeline/` **20** 条 before/after 逐文件 sha 相同（本地会话**没有**导出进仓库）；`refs/heads/main` 由 **`98c017ee…` → `3d3b1b52…`** 是应用自己启动同步（19:25 那次）推进的，本车道零 git 命令。
- **跨面**：日程 pane 渲染 **8 行**、表头 `未完成 10 条`、`已同步`；远程 DSH pane `共 2 个实例`；设置未改。
- **B 段未证**：探针 dump 的跨车道哈希不可互比（K2 保存件 `d5848fa0…`、本启动车道保存件实测 `c9efa7f7…`，两者各自 before/after 逐字节相同），故启动车道「`D5848F…` 未复现」只是保存/转码路径差异，**不是探针被改**；`git_sync_status` 的 before 值不存在（brief 路径错，只有 20:12 的值）；t2/t5/t10/t20 的定时截图未捕获（工具 miss，UI 静态且 dump 了 5 次）——三项 `unverified`。

**C. P1c 修复（vc1000022；构建 21:01、签名 21:03、装机 21:13）**

- **新准备服务** `entry/src/harmony/ets/services/embeddedPrepare.ets`（552 行）：状态 `idle/preparing/ready/failed`；阶段 `payload/host/web` 三段预算 **90 / 60 / 30 s**，任一段超时都产出 typed 原因（`解包超时…` / `本机 DSH 启动超时…` / `界面加载超时…`，另有 `界面加载失败` / `进程内运行时不可重启`）；**marker 快路径** `payload/.ready-<sha12>` + `<sha12>/dsh` 同时在就**跳过解包**、不武装 90 s 解包预算、显示温启动文案且 `firstRun=false`；`ready` 只在**宿主 URL 到手**时成立（marker 命中不等于 ready——否则页面拿空 URL 去挂 Web，等于把白屏换个名字）；`kick()` 只由 Home 首帧之后的定时器经平台钩子调用；重试只有三种 `NONE` / `REPREPARE`（**仅限还没碰 `node::Start`** 的失败）/ `RELOAD_WEB`（宿主还在、只需重挂界面）；不可重启边界如实写在页面与注释里。
- **宿主与页面**：`embeddedHost.ets`（**657 行**，§7.49 记的形态是 450 行）新增 typed 阶段 `EmbeddedHostStage` + `elapsedMs` + `nodeStartAttempted` + `retryBeforeStart()`（碰过 `node::Start` 之后 `retryBeforeStart` 一律 `false`）；`LocalHost.ets`（**475 行**，原 237 行）改成「**没有 URL 不挂 Web**（`webMounted` 是唯一开关）」+「**只有 `onPageEnd` 才撤 overlay**」+ `LoadingProgress` + 诚实句（首启 `首次启动正在准备本机 DSH（解包约 10–20 秒），之后启动会更快` / 温启 `正在启动本机 DSH…`）+ 当前阶段 + 超过 **5 s** 才追加 `仍在准备…（已等待 N 秒）`；失败面板 = typed 原因 + 建议句 + `重试`（仅可重试时）+ `返回`，绝不留白；主文档失败过的 `onPageEnd` 不算首帧（`documentFailed`）。
- **状态行与脱敏**：两个面板各一行 `@StorageLink('embeddedHost.statusLine')`（键由 `PREPARE_STATUS_KEY` 唯一持有、三处逐字一致，面板**不新增 `@State`**）；`reason` / `detail` / `onErrorReceive` 的 `getErrorInfo()` / `loadUrl` 异常文本都先过 `redactSecrets` 再进界面，`LocalHost.ets` 已登记进 `redactionSurface.test.mjs` 的 `USER_TEXT_PRODUCERS`（`'harmony/ets/pages/LocalHost.ets': 'redactSecrets'`，+6/−1）。
- **Home 侧只加排程**：`Home.ets` **+33/−0**（`import { kickEmbeddedPrepare }`、`EMBEDDED_PREPARE_KICK_MS = 800`、`scheduleEmbeddedPrepare()` 里 `setTimeout` 到点才调钩子）；共享层 `platformFeatures` 的 `kickEmbeddedPrepare` 是空操作，鸿蒙实现转调 `EmbeddedPrepare.get().kick()`——**应用启动关键路径（EntryAbility `onCreate` / `loadContent`）零载荷工作**。
- **门（RED → GREEN，逐字）**：修复前同一棵树跑两轮全量 app 套件，**两轮都是 RED 4035/4036**（`gates/appsuite-run1.txt`：tests 4036 / suites 573 / pass 4035 / fail 1 / duration 39,715.3747 ms；`gates/appsuite-run2.txt`：pass 4035 / fail 1 / duration 41,216.3016 ms），唯一失败 = `SRC-04`，实际值逐字 `[ 'harmony/ets/pages/LocalHost.ets（新增的异常→界面文案路径？请接脱敏点并登记到 USER_TEXT_PRODUCERS）' ]`、期望 `[]`；两轮 `OH3` 均通过（4610.7689 ms / 4700.832 ms）。补上脱敏点与清单登记后：**4036/4036 pass、573 suites、fail 0、duration 34,977.2261 ms**（`fix-i/appsuite-after.txt`），`OH3` 4527.9404 ms；`tsc` exit 0（`fix/tsc.exit.out` = `0`）；`validate-app` **8/8**（JSON 72 / 相对 import 750 / main 静态 import 1028 / 页面 12 / rawfile-git 2）；定向 `embeddedPrepare` **14/14**、`embeddedHost` **6/6**（原 5 例 + 1 例「公告等待按阶段分段计时」）、`redactionSurface` **28/28**。
- **Rule-9 构建（增量，必须按增量理解）**：2026-12-14 **21:01:20 起、21:01:53 结束**（日志 `build-20261214-210121.log`）；逐字 `Finished :entry:default@CompileArkTS... after 4 s 365 ms`（`:1492`，**无** `UP-TO-DATE :entry:default@CompileArkTS` 行）、`BUILD SUCCESSFUL in 24 s 220 ms`（`:1513`）、`42 tasks in total: 23 executed, 19 up-to-date`、日志 0 行 `ERROR`（`ERROR:` 也是 0）——**4 s 365 ms 是增量编译，不是全量**；载荷门闸 `Payload: dsh.tar.gz sha256 对账通过`（`regates/build-console.out:6`）；覆盖层 `覆盖 4 个、新建 10 个`（新增 `ets/services/embeddedPrepare.ets`，`:19`），结束后 `applied=false` / `orphans=0`；unsigned HAP **152,218,802 B / 47 条目 / sha256 `A02767F4F96B948E1F6598BEF3FD4637553D9B7D523F7E3152BFA4A62459EC05`**，HAP 内 `module.json` 声明 **versionCode 1000022** / versionName `1.0.0`（`AppScope/app.json5` 那一行相对 HEAD 的净 diff 也是 `1000020 → 1000022`；§7.49 记的「→1000021」是 P1b 时的前一状态，源码里没有第二处 versionCode）。
- **签名（vc1000022）**：attempt 1 仍是同一个已文档化失败（21:03:23，`[sign-hap] 密码无法打开 keystore…`；该次 `exit` 码未单独捕获——同一脚本 18:35 那次是 `exit 1`（`sign/sign-attempt1.exit`），同一条 `throw` 路径，口令值未打印）；attempt 2 `Sign Hap success!` **21:03:43.220** → `verify permission sign success` 21:03:44.903 → **`verify-app success`** 21:03:44.908（`.tmp/p1-device/regates/sign-attempt1.out` / `sign-attempt2.utf8.txt`）。产物 **152,301,004 B**、mtime **2026-12-14T21:03:43.220+08**、sha256 **`E193217B7FA7F90D836766FC11D78FD7B14A141274B860E62D3F995669C94B7D`**（本车道现场重算：48 条目、含 `.pages.info`）；泄露 v1 key 警告与 A 段一字不差。

**D. vc1000022 真机复验（`.tmp/p1c/`，229 个文件；2026-12-14 21:07–21:27）**

- **装机**：**21:13:03.748 → 21:13:14.751**（11.00 s），唯一一次 `install -r`、exit 0、`install bundle successfully.`；`versionCode` **1000021→1000022**、`updateTime` **1797245269662→1797253992882**（21:13:12.882），`installTime` / `firstInstallTime` 不变；探针 `bm dump` 的 before/after/final 三份保存文件逐字节相同（`d5848fa0c86f…`）。
- **计时（设备侧 `date +%s%3N`；帧 = dumpLayout 调用起点；在某一帧里看到某状态，只证明它在该帧**捕获时刻**（起点…起点+延迟）之前已在屏上，所以这些起点偏移**既不是下界也不是上界**，每帧 dump 本身约 1.0–1.4 s）**：`t_home` **1762 / 1789 ms**；准备 `bootstrap→ready` **3130 / 4082 / 3179 ms**，三轮都是 `payload: reuse`，`tar-extract` 在整份 app.log 里仍只有 19:30 那一条（grep 计数 1，且是 `11:30:06.050Z`）；`t_schedule` **≤1370 ms**（点日程后第一帧即有 `当日全部日程 1 条`、1 行 `朱志伟`；这一条用的是**完成时刻**，不按起点口径）；冷进本机宿主 tap→宿主 UI **6188 ms**，而**进度面板在 +362 ms 就已经在**（`本地 DSH` / `正在启动本机 DSH…` / `正在启动宿主`）；二次启动 `t_home2` **1693 ms**、`t_entry2` **≤2580 ms**（+468 ms 的进度帧是 `正在加载界面`）；重入宿主 UI **476 / 531 ms**（宿主存活、无失败态）。**可辩护的上界 = 帧起点 + 每帧 dump 延迟约 1.0–1.4 s**：`t_home ≤ ~3.2 s`、进度面板 `≤ ~1.8 s`、冷进宿主 UI `≤ ~7.6 s`、`t_entry2 ≤ ~4.0 s`、重入 `≤ ~1.9 s`；`t_schedule ≤1370 ms` 保持不动（本就是完成口径）。方法在此写明：**上面的起点偏移只是采样时刻，不得单独读成上界或下界；只有加过延迟的括号才是界**。
- **白屏审计**：**77 张截图**按内容区（去掉状态栏 0–105 px）逐张判「纯白」（≥99.9% 像素各通道 ≥250，或降采样亮度 σ<3.0）→ **0 / 77 纯白帧**；最差一张仍有 447 个暗像素、σ=6.67（**447 是 stride-4 / 1/16 抽样的计数**；评审按 **stride-2** 复核为 **1,896** 个暗像素、最小 σ **6.06**（64×102 双线性）——两个数都只是抽样/降采样计数，不能当全帧计数读）；每个采样时刻的 dump 都有 78–162 个真节点（计数口径 = dump JSON 里 `"type"` 键的出现次数；评审同口径复核宿主 UI 那一帧为 **90**，车道记 **93**，故该单帧值按**车道自计**记，区间不受影响）。**诚实的边界**：`t0…+0.35 s` 这个窗口**没有任何一帧**被采到（首帧 dump 落在 +1.76 s），所以「更短的闪白」不被证据排除——本节只说「从第一个采样时刻起没有白面」。
- **持久化**：侧边栏里仍是上一进程留下的会话（`新会话`）；这次**没有**工作区 alert（`选择工作区` 只是 composer 的 workspace 选择器），没有授权、没有改任何设置。
- **数据**：timeline **20/20**（清单 sha `14d3cab555…`）、chats **7/7**（`d319d50876…`）、chat-prompts **10/10**（`ff020e2eea…`）、`refs/heads/main` 仍 `3d3b1b52…`、探针 dump 逐字节相同；唯一变化是 `preferences/git_sync_status` 的时间戳（`20:58`/1797253126376 → `21:22`/1797254570540，`kind` 仍 `synced`、`reason` 空），来自应用自己的启动自动同步。
- **D 段 `unverified`**：typed 失败分支（wedge 在 3 次重入里**没有复现**，所以失败文案与 ≤35 s 失败时延只有源码/单测证据）；首启慢路径那句（三轮都命中 marker，只看到温启动句）；`已等待 N 秒`（最长进度窗口 4.888 s，未过 5 s 阈值）；会话文件级持久化（`dsh-home/sessions` 700，只有 UI 级证据）。日程面板计数与 B 段不同（B 是 8 行 / `未完成 10 条`，D 是 1 行 / `当日全部日程 1 条`），但两次运行之间 timeline 清单逐条相同，故按**筛选口径差异**记，**不写成数据变化**（未做归因，`unverified`）。

**E. 暂存账（33 路径，5 桶，每路径恰好一次）**

`git status --porcelain=v1 --untracked-files=all` 实测 **33 个文件** = **25 个 tracked 修改 + 8 个 untracked 逐文件**；逐路径分桶与机器核对由 `.tmp/p1-device/docs/staging-map.md` 承担。分桶：`embed-integration` **13**（§7.49 的 11 + `services/embeddedPrepare.ets` + `pages/Home.ets`）、`payload-gate` **4**、`theme+retargets` **5**、`tests` **9**（§7.49 的 7 + `embeddedPrepare.test.mjs` + `redactionSurface.test.mjs`）、`docs` **2**，13+4+5+9+2 = **33**。**新模块归属**：`mod-embed-prepare-ux` 只拥有 **4 个 P1c 专属路径**（`embeddedPrepare.ets`、`Home.ets`、`embeddedPrepare.test.mjs`、`redactionSurface.test.mjs`），其余 **29** 条沿用 §7.49 的四个模块归属；`LocalHost.ets` / `embeddedHost.ets` 虽被 P1c 重写，仍归 `mod-embed-host`（它们本来就在那 11 条里，**不重复登记**）。本追加落盘前 33、落盘后仍 **33**（只改 `docs/VERIFICATION.md`、`docs/MODULES.md` 两个既有文件，`.tmp` 不入库），`git diff --cached` 为空。

**证据指针**：`.tmp/p1-device/{build,sign,k2,launch,audit,regates,fix,fix-i,gates,diag,reach}/`、`.tmp/p1c/`（229 文件，含 `SUMMARY.md` / `milestones.txt` / `image_stats2.json` / `step4`–`step10` 帧序列）、`.tmp/p1-device/docs/staging-map.md`（33 路径分桶）、`apps/arkui-schedule/.build-logs/build-20261214-072431.log`；与 §7.50 同一组指针（`.tmp` 为 git-ignored 证据目录，指针风格与既有追加一致）。

**落盘范围**：本追加只改 `docs/VERIFICATION.md`（本节）与 `docs/MODULES.md`（§1 一行 + §7.50）、刷新 `.tmp/p1-device/docs/staging-map.md`（git-ignored）；零代码 / 零测试 / 零设备动作，未 stage、未 commit、未 tag。

### 15.47 b65 批次：媒体压缩包 DOS 确定性修复落地 + 应用内 provider/API Key 配置构建签名装机 + peer 可见性设计记录（2026-12-15；append-only）

> 编号说明：§15.46 已是 b64 P1c 小节（第 4006 行），本节取下一个空号 **§15.47**，不重编、不改写 §15.1–§15.46。本批跨三件事：① §15.45 分类过的 `exportJson` 确定性 flake 的真正修复，模块 `mod-app-media-zip-determinism`，**已提交 `b8fe19b`**（tag `module/mod-app-media-zip-determinism`）；② 内嵌本机 DSH 的**应用内 provider / API Key 配置**，模块 `mod-app-provider-config`（18 路径，**已提交 `8cd9f28`**，tag `module/mod-app-provider-config`）+ 版本号模块 `mod-app-version-1000023`（**已提交 `b082d15`**，tag `module/mod-app-version-1000023`）；③ peer 可见性**方案设计记录**（`.tmp/b65/PEER-VISIBILITY-PLAN.md`，**未实现**）。落盘时 HEAD `b082d15`（== `origin/main`），代码工作树干净；本节写作只改三份文档（本节 + `docs/MODULES.md` §1/§7.51 + `docs/FLAKES.md` 的 exportJson 行），**未 stage、未 commit、未 tag**。派活时 provider / 版本号仍记为「待 Lead 提交」，落盘时已由 Lead 提交并打 tag；本节与 §7.51 按**提交后的真实哈希**记录。**设备侧的 API Key 输入、一条本地 chat-preset 会话的消息与助手回复仍为 PENDING / `unverified`（见 D 段），本节不宣称通过。**

**A. DOS 确定性修复：`mod-app-media-zip-determinism`（`b8fe19b`，2 文件）**

- **范围**：`git show --stat b8fe19b` = 恰好 2 个文件、`+36 / -0`——`apps/arkui-schedule/entry/src/main/resources/rawfile/git/git-bridge.js`（**+14**）与 `apps/arkui-schedule/tools/test/exportJson.test.mjs`（**+22**）。**只有新增，没有删除或改写既有断言**（`git diff --numstat` 为 14/0、22/0）。
- **根因（承接 §15.45 的分类，不重述整节）**：`opZipWrite` 给文件条目打了固定 DOS 时间 `mediaZipFixedDate()`（`git-bridge.js:3165-3168`，本地 `new Date(1980, 0, 1, 0, 0, 0)`），但 JSZip 会为条目名 `<date>/<sha16>.jpg` **隐式创建父目录条目**，这些目录条目打的是「现在」；DOS 时间只有 **2 秒**分辨率，两次导出跨过一个 2 秒边界时 `media.zip` 字节不同 → `mediaArchive.sha256` 不同 → 派生 `manifest.json` 不同。这正是「单独跑几乎总过、全量跑偶发红」的形状。
- **修复**：新增 `mediaZipDirOf(name)`（`:3175-3176`，正则已保证恰有一层 `<date>/`），在写某日期**第一个文件之前**显式写目录条目 `zip.file(dirName, '', { binary: true, dir: true, date: mediaZipFixedDate() })`（`:3204-3207`）；同一目录的后续文件走 `if (!zip.files[dirName])` 复用分支。条目顺序与旧隐式行为一致；`opZipList` 仍过滤目录，导入 / `entries` 计数 / 消费方均不受影响。
- **测试**：既有「同数据两次导出逐字节相同」用例保留；新增回归用例（`exportJson.test.mjs:284-303`）断言两个日期目录都存在且**每个条目的载入时间都等于文件条目的固定时间**；另加一条源码守卫（`:399-400`，匹配 `/1980, 0, 1/` 与 `/dir: true, date: mediaZipFixedDate()/`）。审阅者用**修复前**桥 + 新测试跑 scratch 镜像：**7 pass / 2 fail**（新回归用例与新守卫红，既有确定性用例反而绿——证明新测试才是可靠探测器）（`.tmp/b65/review-dos/exportJson-prefix-test.out`）。
- **假时钟探针（审阅者亲跑，`.tmp/b65/review-dos/probe2.out` / `probe3.out` / `probe4.out`）**：修复前 `now=12:00:00.200` 与 `12:00:02.200` 两次导出 sha 不同（`20b36f85…` vs `1573bdf3…`）；修复后同为 `603ad2cc…`；当 `now == 固定日期` 时修复前与修复后**字节相同**（`603ad2cc…`，条目顺序也相同）；修复前同一 2 秒桶内两次同为 `ca3229fa…`（解释 flake 为何只是偶发）。5 条目 / 2 日期探针：恰好 2 个目录条目、1 个时间戳、跨边界 sha 相同。
- **门（`.tmp/b65/gates-dos/`，同一棵树、真实数字）**：

| 门 | 结果 |
| --- | --- |
| `tsc -p apps/arkui-schedule/tools/tsconfig.json` | exit 0；捕获 `tsc.out` 为 **0 字节**（`tsc` 成功静默形态；按 §0.1 规则 4，该 0 字节捕获本身不算证据，退出码 0 来自车道记录） |
| `exportJson.test.mjs` 连跑 10 轮 | 每轮 tests 9 / pass 9 / fail 0 / EXIT=0（`exportjson_10run_summary.txt`、`exportjson_run1..10.txt`） |
| App 全量 | **tests 4037 / suites 573 / pass 4037 / fail 0 / skipped 0**；`OH3` 与 `OH3b` 均通过（`appsuite_full.txt`） |
| `validate-app` | **8/8**（JSON5/JSON 72 个、相对 import 750 条、main 静态 import 1028 条、页面 12 个、rawfile/git 2 个；`validate-app.out`） |
| `overlay status` | `applied=false`、`orphans=0`（`overlay-status.out`） |

- **独立只读评审（`.tmp/b65/review-dos/REVIEW.md`）**：**PASS-WITH-NOTES**，无 P0/P1/P2。三条 P3：① 新回归用例只断言「全部相等」，没有把固定日期本身钉成值（缓解是 `:399-400` 的源码守卫钉字面量）；② JSZip 3.10.1 按 **UTC 分量**编码日期，所以「1980-01-01」是 Date 字面量而非本机 UTC+8 上写出的原始 DOS 字节——**跨时区仍不逐字节相同，且这早于本修复**；③ fixture 每个日期只有 1 个媒体文件，同目录复用分支未进套件（审阅者手工 5 条目探针未发现缺陷）。评审给出的 staging 结论：2 文件可作为一个模块一起提交，**不得**混入当时另一车道刚出现的两个 `embeddedProvider` 未跟踪文件。

**B. 应用内 provider / API Key 配置：`mod-app-provider-config`（`8cd9f28`，18 路径）**

- **设计**：`.tmp/b65/PROVIDER-CONFIG-DESIGN.md`（27,094 B）——在应用内为内嵌本机 DSH 配置 AI 源 / 模型 / 自定义 baseURL / API Key，宿主下次启动时生效；密钥不进 `.credentials.yaml`、不进覆盖文件、不进日志。
- **新增（4）**：
  - `apps/arkui-schedule/entry/src/main/ets/model/embeddedProvider.ts`（**+376**，纯模型，零 SDK import）：常量（`EMBEDDED_PROVIDER_KEY_ENV = 'DSH_OHOS_APP_API_KEY'` `:25`；边界文案 `PROVIDER_BOUNDARY_TEXT = '修改后下次启动本机 DSH 生效'` `:42`；`PROVIDER_KEY_REQUIRED_MESSAGE = '请填写 API Key'` `:48`）、校验、**只含两行**的 overlay builder（`buildProviderOverlay` `:254`）、归属 / 动作矩阵、`isProviderConfigured(check, keyPresent)`（`:322`）、`saveKeyProblem`（`:342`）、`canRemoveOverlayMarker`（`:361`）。
  - `apps/arkui-schedule/entry/src/harmony/ets/services/embeddedProvider.ets`（**+401**）：**专用偏好文件 `ohos_app_provider`**（与 `settingsStore` 的 `schedule_settings` 分离，`:6`）；密钥**只在这里读**（`readKey` `:119`），对外只暴露 `keyPresent`；`prepareForHost(context)`（`:217`）在 `ensureDirs` 之后、`runtime.start` 之前被 await；只有「配置有效**且** key 存在」才算 configured（`:226`），才写 app 自有 overlay + marker；外来 `user-patch.yml` 永不覆盖；只有该分支才把 `{ DSH_OHOS_APP_API_KEY: <密钥> }` 放进 env；**从不写 `.credentials.yaml`、从不打印 env / 密钥**。
  - `apps/arkui-schedule/entry/src/harmony/ets/pages/LocalProvider.ets`（**+457**）：设置子页——AI 源预设、可编辑模型、仅「自定义」可编辑 baseURL、`InputType.Password`（`:366`）**写入式**密钥（保存值永不回填页面）、`已配置` / `未配置`、`清除已保存的 API Key`（`:382`）、边界文案与「需退出应用并重新打开」提示。
  - `apps/arkui-schedule/tools/test/embeddedProvider.test.mjs`（**+774**，**44 tests** = 既有 36 + P2 修复轮 8）。
- **修改（14）**：`entry/src/harmony/ets/services/embeddedHost.ets`（**+29**：await provider prep；env 合并，六键引号化）；`entry/src/main/ets/pages/SettingsApi.ets`（**+51**：仅鸿蒙、`embeddedHost && embeddedProviderPageRoute().length > 0` 时渲染 `本机 DSH 模型` 行 `:816-825`；打开经平台钩子，`router.pushUrl` 恰好一处 `:173`）；两份 `common/platformFeatures.ets`（鸿蒙路由 `pages/LocalProvider` / 共享层空操作）；`entry/src/harmony/resources/base/profile/main_pages.json`（+1，**共享清单未动**）；`tools/overlay.mjs` 的 `GENERATED_PATHS`（+2）；`.gitignore`（+2）；`tools/test/redactionSurface.test.mjs`、`tools/test/credentialHygiene.test.mjs`；5 份守卫 retarget：`instanceDelete` / `settingsCopyGuard` / `shellLayout` / `structureGuards`（页面数 **14→15** + LocalProvider 断言）、`settingsIaGuards`（**IA-06 放宽为恰好一个 `pushUrl`，且目标只能是平台钩子返回的 route**；旧断言一条未删）。
- **两轮独立评审与 P2 闭环**：首轮 `.tmp/b65/review-provider/REVIEW.md` = **PASS-WITH-NOTES**（无 P0/P1），登记 P2-1（key 缺席仍显示 `已配置` 并写 overlay）、P2-2（`prepareForHost` 契约「永不抛」但 builder 未包）、P2-3（overlay unlink 失败仍删 marker）。三条**同批修复**：P2-1 由 `isProviderConfigured(check, keyPresent)` 同时门控行状态与 overlay 写入（`:141-150` / `:226` / `:228`）；P2-2 把 builder + 写覆盖 + key 读取/env 注入包进 try/catch，失败只返回静态 `PROVIDER_OVERLAY_WRITE_FAILED_HINT` 与空 env；P2-3 由 `canRemoveOverlayMarker(overlayExistsBefore, overlayRemoved)`（`:332`）保证「覆盖文件未确认移除就不删 marker」。复评 `.tmp/b65/review-provider-r2/REVIEW.md` = **PASS-WITH-NOTES**，三条 P2 全部 **CLOSED**。
- **RED → GREEN（红先行，捕获留存）**：`.tmp/b65/provider-impl/red1-before-model.txt` = **tests 1 / pass 0 / fail 1**（模块尚不存在）；`red2-model-only.txt` = **tests 36 / pass 15 / fail 21**（只有纯模型、服务/页面未接）；`.tmp/b65/provider-fix/red-before-fix.txt` = **tests 43 / pass 36 / fail 7**（7 条新 P2 断言红，既有 36 条保持绿）；修复后 **44/44**。
- **接受的 P3（未修，登记不宣称关闭）**：CLEAR 失败无提示（覆盖未删但 `lastHint=''`）；overlay 写完后又重读 key 的窄 TOCTOU；既有 `ownership()` 把 `accessSync` 异常映射为 absent（罕见 I/O fail-open，可能覆盖外来 overlay）；marker 删除失败留下的孤儿 marker（overlay 不在时无害）；一条永远为真的 key 回显断言。
- **门（`.tmp/b65/provider-fix/`，最终树）**：

| 门 | 结果 |
| --- | --- |
| `tsc` | exit 0；`tsc.txt` 为 0 字节（同上，退出码 0 来自车道记录） |
| `embeddedProvider.test.mjs` | **tests 44 / pass 44 / fail 0**（`provider-test.txt`） |
| 定向（`embeddedHost` / `redactionSurface` / `credentialHygiene` / `b2Batch`） | **tests 59 / suites 6 / pass 59 / fail 0**（`targeted-existing.txt`） |
| App 全量 | **tests 4082 / suites 573 / pass 4082 / fail 0 / skipped 0**；`OH3` 与 `OH3b` 均通过（`app-suite.txt`） |
| `validate-app` | **8/8**（JSON5/JSON 72、相对 import **764**、main 静态 import **1033**、页面 12、rawfile/git 2；`validate-app.txt`） |
| `overlay status` | `applied=false`、`orphans=0`（`overlay-status.txt`） |

- **提交事实**：`8cd9f28 [mod-app-provider-config] 应用内配置本机 DSH 模型与密钥`（18 files，+2185/−22），tag `module/mod-app-provider-config`；版本号 `b082d15 [mod-app-version-1000023] 版本号升至1000023`（`AppScope/app.json5` 一行，1000022→1000023），tag `module/mod-app-version-1000023`。

**C. Rule-9 构建 / 签名 / 装机（设备 `192.168.1.6:33023`）**

- **首次构建失败（保留为证据，不掩盖）**：`apps/arkui-schedule/.build-logs/build-20261215-223924.log`（**113,158 B**）无 `Finished :entry:default@CompileArkTS`，只有 `Failed :entry:default@CompileArkTS`（`:38`）；逐字 `1 ERROR: 10605038 ArkTS Compiler Error` / `Object literal must correspond to some explicitly declared class or interface (arkts-no-untyped-obj-literals) At File: …/entry/src/main/ets/services/embeddedHost.ets:426:43` / `COMPILE RESULT:FAIL {ERROR:2 WARN:491}` / `BUILD FAILED in 3 min 47 s 183 ms` / `27 tasks in total: 18 executed, 9 up-to-date`；控制台 `.tmp/b65/build/build-console.out` Exit code 1。**成因**：抽出的 `Record<string,string>` env 字面量用了未加引号的标识符键；**修法**：只给六个 env 键加引号，无其它改动（最终代码 `embeddedHost.ets:425-432` 六键均带引号）。
- **重建（成功）**：`apps/arkui-schedule/.build-logs/build-20261215-230531.log`，`build-launcher-metadata.txt` 记 `BUILD_START_LOCAL=2026-12-15 23:05:30` / `BUILD_END_LOCAL=23:09:13` / `ELAPSED_S=223.2` / `CMD_EXIT=0`；日志 `:1512` 逐字 `Finished :entry:default@CompileArkTS... after 1 min 19 s 980 ms`，**0 行** `UP-TO-DATE :entry:default@CompileArkTS`（EXECUTED），`:1533` `BUILD SUCCESSFUL in 3 min 21 s 500 ms`，`:1535` `42 tasks in total: 26 executed, 16 up-to-date`，全日志 **0 行** `\bERROR\b`。控制台：`Payload: dsh.tar.gz sha256 对账通过`；`已应用鸿蒙覆盖层：覆盖 4 个、新建 12 个`（含 `ets/pages/LocalProvider.ets`、`ets/services/embeddedProvider.ets`）；`✓ 产物验收通过`；收尾 `[overlay] applied=false` / `orphans=0`；构建前后 `git status` 均 **19 路径**不变（`git-status-before-build.txt` / `git-status-after-build.txt`）。
- **未签名 HAP**：`152,358,751 B` / **47 条目** / sha256 `9349b148073979a3412cb72ad0b98a32d526cb2b7eafa03113a255a2a20e4b3b` / mtime `2026-12-15 23:08:20` / 包内 `app.versionCode=1000023` / `main_pages` 含 `pages/LocalProvider`（`.tmp/b65/build3/hap.txt`）。
- **签名（v1 legacy，仅复现；口令从不打印，捕获中无口令值）**：attempt 1 只加 `-AllowLegacyV1Key` → exit 1，逐字 `[sign-hap] 密码无法打开 keystore：检查 -StorePass / signing/pass.txt（不要打印密码）`（`signing/pass.txt` 是已文档化的 v2 口令，故不适用；无新 HAP）；attempt 2 用从 `signing/README.md` **进程内解析**的 v1 口令经 env 传入 → exit 0：`Sign Hap success!`、`verify permission sign success`、`verify-app success`。泄露 v1 key 警告逐字保留：`WARNING: [sign-hap] WARNING -AllowLegacyV1Key: using LEAKED v1 signing key (compromised private key) - reproduce-only, never ship or publish with this key`。
- **已签名 HAP**：`apps/arkui-schedule/entry/build/default/outputs/default/entry-default-unsigned-signed.hap` / `152,439,025 B` / **48 条目（含 `.pages.info`）** / sha256 `fa06057a91bb4c0a8865a43655f9c32e454ba3e102c702bfe7d4080c2523bed9` / mtime `2026-12-15 23:11:20` / `versionCode=1000023`。**必须点名的陈旧产物**：同一路径上原有一份 **22:56:38** 的 vc1000022 旧签名 HAP，已被本次覆盖；它不是 b65 产物，不得引用其大小/哈希。
- **装机（唯一一次 `install -r`，原位升级）**：`hdc -t 192.168.1.6:33023 install -r <signed>`，`install.out` 逐字 `[Info]App install path:… msg:install bundle successfully.` / `AppMod finish`；捕获文件的 mtime 为 before `23:16:18`、`install.out` `23:16:37`、after `23:16:44`；按捕获口径记 **开始 `23:16:25` → 结束 `23:16:37`**（毫秒级 `23:16:25.428` 不在捕获里，不引用），exit 0 由安装成功两行证明。应用级字段：`versionCode` **1000022→1000023**、`updateTime` **1797253992882→1797347795647**、`installTime` **1794720327159** 与 `firstInstallTime` **1794719972407** **不变**（`.tmp/b65/device/install2/{before,after}/bm_app.txt`）。
- **数据保全**：`timeline` **20/20** 文件、逐文件 sha256 相同（`before/timeline_sha.txt` 与 `after/timeline_sha.txt` 各 20 行且逐行同值）；`chats` **7**、`chat-prompts` **10** 前后不变（`counts.txt` 两行 7/10）；探针 `top.fellow99.dsh.DshDesktopArk` 的 `bm dump` before/after **逐字节相同**，sha256 均为 `d5848fa0c86f…`（`bm_probe.txt` 两文件哈希相同）。**未卸载、未清数据、未写 app 沙箱、未重启 DSH**。装机前平板在桌面、亮屏解锁、电量 **61%**（>20%）为车道记录；`pre-layout.json` 只保存布局、未含电量文本，故该数字本身 `unverified`。

**D. 设备侧 API Key / 会话证明：PENDING（`unverified`，本节不宣称通过）**

- **截至本节落盘，尚未输入 API Key，也没有捕获任何「本地 DSH」chat-preset 会话、消息或助手回复。** 因此「密钥被宿主解析、模型菜单非空、一条消息得到回复」全部 **PENDING / `unverified`**，等用户实测后回填。
- **给用户的精确路径**：`设置 → API 配置 → 本机 DSH 模型` → 选 AI 源、确认模型 id（仅「自定义」才填 baseURL）、在密码框输入 API Key → `保存`；然后**完全关闭并重新打开应用**（宿主只在下次启动时应用新路由与密钥；`node::Start` 每进程一次）；再 `云端对话 → 本地 DSH` → 新建**一个**本地 `chat` 预设会话 → 发一条短消息 → 捕获助手回复。密钥由用户本人输入，代理不接触、不打印。
- **已知会让该证明不成立的边界**（照实登记）：应用内配置只影响**下一次**宿主启动；运行中的宿主不会热更新；配置有效但 key 缺席时不再写 app overlay（P2-1 修复后的行为），因此「只配模型不配 key」不会出现半套路由。
- **回填（2026-12-16 18:29–18:35 真机，vc1000024）**：平板 `192.168.1.6:33023` 可达、亮屏解锁；电量 97%→96%（`chargingStatus: 0`）。`设置 → API 配置` 的 `本机 DSH 模型` 行显示 **`未配置`**（只读该行状态；该行/子页未打开，未读取任何密钥）。因此本次**未创建**本地 `chat` 预设会话、**未发送**任何消息、**未捕获**助手回复 → 上面的「PENDING / `unverified`」结论**不变**，仍等用户本人输入 API Key 并**完全关闭并重新打开应用**后回填（路径见上）。证据：`.tmp/b67/device/REPORT.md` §3、§5；`.tmp/b67/device-install/REPORT.md` §6。

**E. Peer 可见性方案：设计记录，未实现（`.tmp/b65/PEER-VISIBILITY-PLAN.md`，56,603 B / 477 行）**

- **状态**：只读规划产物，**无产品代码、无 tracked 文件改动、无构建、无设备动作**；执行车道 `designer-15/peer-plan → inherit(dsh-opencode-go/deepseek-v4.1-flash/high)`。本节只登记，不当作已实现能力。
- **推荐架构（逐字要点）**：**owner-host projection + 每个 DSH Web UI 内由 `dsh-dots` 渲染的只读「peer sessions」页**。权威 `session.v4.jsonl.zstd` **只留在拥有它的宿主**；跨设备唯一表示是既有 allow-list 明文投影；peer 内容**绝不导入**接收方 `$DSH_HOME/sessions`，也永不成为本地 `Session`，因此不可能出现第二个写者。
- **文件形状**：PC→平板继续用既有 `chats/<id>/{meta.json,session.jsonl}` + `chats/index.jsonl`（PC 唯一写者，平板只拉）；平板→PC 新增 `chat-sessions/<deviceId>/<sessionId>/{meta.json,session.jsonl}`（平板应用是唯一写者），PC 插件只读渲染。**不搬 cwd、不改写 rehome、不做 lease / 所有权转移**；resume 留在 owner；平板原生 `ChatDetail`、`chat-declarations/`、`chat-prompts/`、`chat-acks/` 全部保留不变。
- **对 P0 简写的更正（必须照实记）**：设备上的 rehome 结果只证明了**列表 + 渲染**，**不是**一次完成的 resume——prompt 那条腿当时因无 provider key 被 blocked。方案因此把「可见性」与「原生 roster 成员 / 对端 resume」明确切开：v1 只给可见性，不给 roster 成员与对端续聊。

**F. 未验证清单（不据本节宣称通过）**

- **设备侧密钥 / 会话 / 消息 / 回复**：PENDING（见 D 段）。输入 Key、模型菜单、路由解析、一条回复，全部未观测。
- **设备侧 provider env 的继承面**：`NodeRuntimeOptions.env` 对 Node 子进程 / 工具进程是否可见、bridge / runtime 是否记录或崩溃转储该 env，均未测；密钥在 app 私有 preferences 中为明文（设计已接受，信任级别同既有 AI key）。
- **设备侧 provider 路由 / 模型菜单**：`ohos-app` 路由是否真的解析、模型菜单是否非空、默认模型是否被 app overlay 正确指向，均未观测。
- **设备侧外来 overlay / ownership 行为**：只有源码 + 单测（`absent/owned/foreign` 矩阵、`accessSync` fail-open 备注），无真机 IO 事实。
- **Android no-op**：只有静态 / 源码守卫；未做 Android 构建（既有 profile 只有 HarmonyOS product）。
- **CompileArkTS**：本批最终树已由 C 段成功构建覆盖（不是「编译未过」；失败那次是 `b8fe19b` 之上的中间态，已修复并留存证据）。
- **文档本身**：三份文档不参与构建 / 测试 / 设备门禁；`validate-app` 只校验工程事实，不校验本文数字。

**G. 落盘范围与证据指针**

- **本追加只改三份文档**：`docs/VERIFICATION.md`（本节，append-only）、`docs/MODULES.md`（§1 四行 + §7.51）、`docs/FLAKES.md`（exportJson determinism 行标记 fixed，保留全部历史）。**未改** `项目理解.md`、任何代码 / 测试、`.tmp` 内容、git index。
- **证据指针**（`.tmp` 为 git-ignored）：`.tmp/b65/gates-dos/`（DOS 门）、`.tmp/b65/review-dos/REVIEW.md`（DOS 独立评审）、`.tmp/b65/provider-impl/`（两条 RED）、`.tmp/b65/review-provider/REVIEW.md` + `.tmp/b65/review-provider-r2/REVIEW.md`（provider 两轮评审）、`.tmp/b65/provider-fix/`（P2 修复 RED/GREEN + 全量 4082 + validate）、`.tmp/b65/build/`（失败构建控制台）、`.tmp/b65/build3/`（重建 / 签名 / 产物 / 覆盖层保证）、`.tmp/b65/device/install2/`（before/after `bm`、timeline、chats/chat-prompts 计数、装机输出）、`.tmp/b65/PEER-VISIBILITY-PLAN.md`、`.tmp/b65/PROVIDER-CONFIG-DESIGN.md`；构建日志 `apps/arkui-schedule/.build-logs/build-20261215-223924.log`（失败）与 `build-20261215-230531.log`（成功）。落盘后本次复跑 `validate-app` 仍为 **8/8、exit 0**（JSON5/JSON 72、相对 import 764、main 静态 import 1033、页面 12、rawfile/git 2），捕获 `.tmp/b65/docs/validate-app.txt`；三份文档改动不影响该门。

### 15.48 b66 批次：peer 可见性 Stage 1（PC→平板只读会话）+ 渲染器 Phase-2 决策备忘（2026-12-16；append-only）

> 编号说明：§15.47 已是本文件最后一个小节（第 4058 行），本节取下一个空号 **§15.48**，不重编、不改写 §15.1–§15.47。本批对应工作单 #1（b65 收尾后批准）：① peer 可见性 **Stage 1（PC → 平板只读）** 落地——插件只读 RPC `peerList` / `peerRead`（`mod-plugin-peer-read`，**已提交 `19b2b1d`**，tag `module/mod-plugin-peer-read`）、客户端只读页 `电脑端会话` + 侧栏入口（`mod-plugin-peer-page`，**已提交 `74219ef`**，tag `module/mod-plugin-peer-page`）、应用启动宿主 env 指针 `DSH_OHOS_APP_REPO_DIR`（`mod-embed-peer-pointer`，**已提交 `3475649`**，tag `module/mod-embed-peer-pointer`）、版本号 1000024（`mod-app-version-1000024`，**已提交 `91010a0`**，tag `module/mod-app-version-1000024`）；② 渲染器 **Phase-2 决策备忘**（`.tmp/b66/RENDERER-PHASE2-MEMO.md`，**仅设计、无代码**）。落盘时 HEAD `91010a0`（== `origin/main`），代码工作树干净；本节写作只改四份文档（本节 + `docs/MODULES.md` §1/§7.52 + `docs/CONTRACT.md` §2.3 + `docs/DATA-CONTRACT.md` §2.3），**未 stage、未 commit、未 tag**。**设备侧 peer 页面 / 转录尚未证明**（平板锁屏，`aa start` 被拒；见 D 段），相关结论一律 `unverified`；本批不宣称真机通过。

**A. Stage-1 设计与模块集（PC→平板只读）**

- **工作单与路由**：工作单 #1 在 b65 后获批；路由 `designer-15 → inherit(dsh-opencode-go / deepseek-v4.1-flash / high)`，执行子代理继承同一路由；统一只读评审 `designer-15/review-peer-stage1` 独立进行。
- **设计/侦察（`.tmp/b66/STAGE1-RECON.md`，532 行 / 64,849 B，只读）**：基线 HEAD `f0b848a`。结论：
  - 内嵌载荷已携带 `dsh-dots`，载荷里 **86 个 repo dist 文件与仓库逐字节相同**（stage 96 个 shipped 文件；唯一差异是 stage 的 `cordis.patch.yml` 保留两行 `allowLocalRepo: true`）；内嵌 rc.3 暴露 `main` 与 `sidebar.panellist` 两个 slot（由 `dsh-client-ui-schedule` 的既有用法证明），因此 Stage 1 需要刷新载荷而不是改宿主。
  - 对端仓库根只用应用 env `DSH_OHOS_APP_REPO_DIR`（最终决定；侦察底稿曾提 `DSH_OHOS_GIT_REPO` / 备选 `DSH_OHOS_REPO_ROOT`，**未采用**）；插件侧与 app 侧两边同名。
  - 仓库数据面 **无新 schema / 无新发布**：仍只读既有 `chats/<id>/{meta.json,session.jsonl}` + `chats/index.jsonl`。Stage 2（平板→PC 发布、`chat-sessions/`、`$DSH_HOME/peer-export` staging、白名单 / protect / commit 改动）**未开始**；不做 lease / 所有权转移；原生 `ChatDetail`、`chat-declarations/`、`chat-prompts/`、`chat-acks/` 全部保留；peer 内容**永不导入** `$DSH_HOME/sessions`。`.tmp/b65/PEER-VISIBILITY-PLAN.md`（56,603 B / 477 行）仍是设计参考。
  - as-built 比侦察底稿**故意收窄**（登记为漂移，见 P3）：列表只读折叠后的 `chats/index.jsonl`，索引缺失 / 读不到 → 空列表，不做 `chats/*/meta.json` 扫描回落（P2-2）；列表响应是 `{sessions:[...]}`，没有 `available` / `counts` / `indexPresent`；工具行不投递（只 user/assistant 文本）；locale 23 键（不是 25）；请求字段 `{id}`（不是 `{sessionId}`）；无 500 会话上限 / 10,000 行上限。

- **`mod-plugin-peer-read`（`19b2b1d`，8 路径，tag `module/mod-plugin-peer-read`）**：
  - 新增 `packages/dsh-dots/src/chats/peerSessions.ts`（316 行；纯模型，无 IO）：`PEER_OWNER='pc'`；安全 id 判定（`:97-102`）；meta 严格键集、未知键 fail-closed（`:105-118`、`parsePeerMeta :139-184`）；`parsePeerTranscript :217-279` 要求冻结 header（`isPublishablePresetHeader`）与有效 preset（header + 后续 `agent-preset/selected`）都必须是 `chat` / `dots`；只取 user/assistant 的 text 块；每条消息再走导出器的 `publishableEventOf()`，**复用** b59 来源白名单与 b60 `rpcId`，不另建第二张允许表；`parsePeerRecord :291-315` 先校验 `meta.sha256` 对 `session.jsonl` 原始字节的 sha256。
  - 新增 `packages/dsh-dots/src/chats/peerRead.ts`（243 行；严格只读）：对端根**只**来自 `process.env.DSH_OHOS_APP_REPO_DIR`（`:30`，`:61-68`）；缺失 / 空 / 相对 / 非目录 / 不可读 → `E_NO_PEER_REPO`（`:43-45`、`:71-87`）；只 import `lstat` / `readFile` / `realpath` / `stat`（`:21`）；路径封闭在 `<root>/chats/` 内（`:110-122`）；根自身可经 realpath 解析，`chats/`、会话目录与两个文件**拒绝符号链接**（`:97-108`、`:148-163`）；列表只从折叠后的 `chats/index.jsonl` 取（`:190-214`），索引缺失 / 读不到 / 超过 4 MiB 一律空列表（`:124-135`），坏行不崩；只有读 API，无写、无 git、无 controller / adopt、无 `$DSH_HOME/sessions`；错误里不含正文、标题、绝对路径或仓库根。
  - 修改 `packages/dsh-dots/src/rpc.ts`（`:16` 导入；`:1084-1098` 局部 handler；`:1449-1453` 两个 action，均 `await enqueue(...)`）；重建 `dist/chats/peerSessions.js`、`dist/chats/peerRead.js`、`dist/rpc.js`（`+21`）。
  - 新增测试 `test/peer-session-contract.test.mjs`（349 行，PEER-1..10）与 `test/peer-read.test.mjs`（535 行，PR-1..7）。
  - **RPC 形状**：`peerList {}` → `{sessions:[{id,title,preset,owner:'pc',messageCount,updatedAt}]}`；`peerRead {id}` → `{session:{id,title,preset,owner:'pc',messageCount,messages:[{role:'user'|'assistant',text,rpcId?}],updatedAt}}`（列表的 `updatedAt` 优先取折叠索引当前行、缺失回落 meta；详情取 meta）。
  - **错误码**：`E_NO_PEER_REPO`（env 缺失 / 空 / 相对 / 目录不可用；`env-missing` / `repo-unavailable`）、`E_PEER_BAD_RECORD`（`bad-meta` / `hash-mismatch` / `bad-transcript` / `peer-session-too-large`，读盘失败 `peer-read-failed` 也走此码）、`E_NOT_FOUND`（`peer-session-missing` / `peer-session-hidden`）、`E_VALIDATION`（`peer-session-id-invalid`）。
  - **RED → GREEN**：`.tmp/b66/peer-read/red-targeted.txt` —— 两个新测试在新增 `src` / `dist` 之前运行，因 `dist/chats/{peerRead,peerSessions}.js` 不存在而 **tests 2 / pass 0 / fail 2**、exit 1；落地后定向 **17 / 17 / 0**（`targeted.txt`）。
  - **车道门**：`node scripts/build.mjs` exit 0、二次构建 `dist` 无变化（`build.txt` / `build-freshness.txt`）；插件全量 **1381 tests / 1376 pass / 0 fail / 5 skipped**（`full-suite.txt`；5 skip 为既有 checkout 缺 witness 文件）。

- **`mod-plugin-peer-page`（`74219ef`，29 路径，tag `module/mod-plugin-peer-page`）**：
  - `packages/dsh-dots/src/client.js`：zh `peer.*` 键 `:198-220`（23 键）、en `:372-394`（23 键）；页面块 `:1990-2295`（`PEER_PANEL_ID='dots-peer'` `:1999`、`peerErrorView` `:2031`、`PeerSessionsIcon` `:2052`、`PeerSessionsPage` `:2072`）；`apply` 注册 `main`（`key:'dots-peer'`）`:2323-2325`、`sidebar.panellist`（`id:'dots-peer'`, `order:20`）`:2326-2339`，既有唯一 `settings.section` 不动（`:2342-2355`）；`inject` 仍为 `['slots','locale']`（`:2300`）。
  - 页面行为：挂载 + 手动刷新，**无定时器**；只调用 `peerList` / `peerRead`；无 composer / 输入框 / 选择器 / 链接 / iframe / 危险 HTML；消息按纯文本渲染；`E_NO_PEER_REPO` → 不可用态，不伪造列表、不回落到本机会话；空态 / 错误 / 读取中 / 已读各态。23 个 `peer.*` 键（115 → **138**），因消息只含 user/assistant 而删掉 recon 的 2 个 tool 行键。
  - `dist/client.js` 重建；`package.json` 的 `dsh.client.inject` = settings → layout → sidebar（`:35-38`；`@deepseek-ai/dsh-client-ui-layout`、`@deepseek-ai/dsh-client-ui-sidebar` 为新增）；`locale/{zh,en}.json` 各 23 个 `peer.*` 键（各 138 键）。
  - 测试：新增 `test/client-peer-page.test.mjs`（**14 tests**）与 23 份既有测试 retarget / 扩展（7 份断言测试改为按 slot 名选取、在恰好 3 条显式注册中断言恰好 1 个 `settings.section`；13 份 capture-last harness 按 slot 名选取；3 份扩展 `client-module` / `locale` / `bundle-meta`）；**未删除或放宽任何断言**。
  - **RED**：车道自己的 `.tmp/b66/peer-page/red-first.txt` 是 harness 失败（13 条动态测试因 `window.__ModuleLoader__` 捕获为 null 失败，不是预期断言失败）；评审在 scratch 里把 HEAD `dist/client.js` 换回后复现 **13 fail / 1 pass**（`.tmp/b66/review-stage1/redprobe.txt`，1 pass 是只读源码的静态用例）。
  - **车道门**：定向 guards **101 / 101**、capture harnesses **187 / 187**；插件全量 **1398 tests / 1393 pass / 0 fail / 5 skipped**（`full-suite.txt`）。

- **`mod-embed-peer-pointer`（`3475649`，3 路径，tag `module/mod-embed-peer-pointer`）**：
  - 新增 `apps/arkui-schedule/entry/src/main/ets/model/embeddedPeer.ts`（40 行；`EMBEDDED_PEER_REPO_ENV = 'DSH_OHOS_APP_REPO_DIR'` `:16`；纯函数 `embeddedPeerRepoDir(filesDir)` 返回 `<filesDir>/git-repo`，`:28-40`，零 SDK / 零 IO）；
  - 修改 `embeddedHost.ets`（import `:45`；env 字面量在既有六键之后加入引号键 `'DSH_OHOS_APP_REPO_DIR': embeddedPeerRepoDir(context.filesDir)` `:434-435`；不改权限、启动顺序、日志或 env 打印）；
  - 新增 `tools/test/embeddedPeer.test.mjs`（190 行 / **8 tests**，E-1..E-4）。
  - **RED → GREEN**：red1 缺 `.build/model/embeddedPeer.js`（模块不存在）；red2 **tests 8 / pass 5 / fail 3**；此后 **8 / 8**（`red1-test.txt`、`red2-test.txt`、`green-targeted.txt`）。
  - **车道门**：`tsc` exit 0；定向 **58 / 58**；app 全量 **4090 tests / 573 suites / 4090 pass / 0 fail**（OH3 + OH3b 通过；`final-full-suite.txt`）；`validate-app` **8/8**（72 / 765 / 1033 / 12 / 2）；overlay `applied=false` / `orphans=0`。

- **`mod-app-version-1000024`（`91010a0`，1 路径，tag `module/mod-app-version-1000024`）**：`AppScope/app.json5` 的 `versionCode` 1000023 → 1000024（一行）。

- **独立只读评审（`.tmp/b66/review-stage1/REVIEW.md`）**：**PASS-WITH-NOTES**，无 P0 / P1；调用链只读、preset / 允许表复用、RPC 形状与校验、3 条注册、守卫 retarget（等价或更强）、env 同名、dist 新鲜均核查通过；评审在 HEAD `f0b848a` 上核对了 40 条 dirty 路径（读 8 + 页 29 + 指针 3）；其后 Lead 拆为 `19b2b1d` / `74219ef` / `3475649` 三笔与版本号 `91010a0`。评审另复跑定向插件 **68 / 68**、app **14 / 14**。
  - **P2-1（已决定）**：两个新 wire 错误码 `E_NO_PEER_REPO` / `E_PEER_BAD_RECORD` 不在既有错误码表；Lead 批准 **option (a)** —— 只在本批文档里把它们登记为 **RPC 专用**（只读对端路径）词汇，写入 `docs/CONTRACT.md` §2.3 与 `docs/DATA-CONTRACT.md` §2.3；**不改任何数据 schema / 仓库路径，不新增写路径**。
  - **P2-2（已决定）**：列表**只读索引**（`chats/index.jsonl` 缺失 → 空列表，不做 meta 扫描回落）是 Stage-1 的**刻意决定**，予以记录（若将来要恢复回落，需另开模块）。
  - **已登记、不修的 P3**：`meta.json` 无大小上限；测试缺符号链接 / 大小上限的负向用例（实现按源码有拒绝）；客户端返回与「返回」/ 刷新存在竞态；`peer.workspace` 是已发布但未使用的 locale 键；与原生读侧无 CRLF / 文本归一 parity；侦察命名漂移（env `DSH_OHOS_APP_REPO_DIR` vs `DSH_OHOS_GIT_REPO`；`{id}` vs `{sessionId}`；列表 `updatedAt` 取索引；索引顺序而非 `updatedAt` 降序）；车道 red-first 捕获是 harness 失败（评审已复现）。

**B. 载荷刷新（运维；未入库；`.tmp/b66/evidence/`）**

- **阶段拷贝**：把新的 `dist/`、`locale/`、`docs`、`icon.svg`、`README.md`、`package.json` 拷入 payload stage；**保留** stage 自有的 `cordis.patch.yml`（含 `allowLocalRepo: true`）。`.tmp/b66/evidence/dots-stage.diff.json`：repo 305 / stage 98、`onlyStage=[]`、唯一 `different` 是 `cordis.patch.yml`。
- **步骤**：依次运行 `package-payload.mjs --force` → `sync-payload.mjs` → `embed-payload.mjs`。车道记录重打包 **47 s**（捕获无计时，`unverified`）；sync 输出只报 21 文件，无耗时字段。
- **归档**：旧 **99,775,956 B / 19,983 members / sha `bac040196f66d1d5ce8ed6820293d8ee16fe9c288371c338ed07a22f30469493`**（`payload.before.json`）→ 新 **99,783,814 B / 19,985 members / sha `ef3e7dc11a0e88a42399b23817f902ec9dbc1552848c4a3914dc9ade9db3254a`**（`package-payload.out`、`payload.after.json`）；`dsh.version` = `ef3e7dc11a0e88a42399b23817f902ec9dbc1552848c4a3914dc9ade9db3254a 19985 353618953 2026-12-15T16:59:46.481Z`。
- **tar 对旧归档**：**added 2**（`dist/chats/peerRead.js`、`dist/chats/peerSessions.js`）、**changed 5**（`dist/client.js`、`dist/rpc.js`、`locale/en.json`、`locale/zh.json`、`package.json`）、removed 0、same 19,978；**全部在 `dsh/node_modules/dsh-dots/` 内**（`payload.diff.json`）。
- **验证**：`verify-embedded-payload` exit 0：dots compared **90** / missing **0** / different **0** / `declaredMatches` true（`payload.after.json`）；预期本地差异仍只有 `cordis.patch.yml`。

**C. Rule-9 构建 / 签名 / 装机（设备 `192.168.1.6:33023`）**

- **构建**：日志 `apps/arkui-schedule/.build-logs/build-20261216-012707.log`（**111,710 B**；开始 `01:27:07`，日志 mtime `01:31:00`）；`CompileArkTS` **EXECUTED** `1 min 21 s 911 ms`（全日志 `UP-TO-DATE :entry:default@CompileArkTS` **0** 行、`\bERROR\b` **0** 行）；`BUILD SUCCESSFUL in 3 min 38 s 32 ms`；`42 tasks in total: 32 executed, 10 up-to-date`。**包装器 exit -1（保留）**：构建成功后 hvigor 守护进程仍占着 stdout 管道（与 b65 同一毛病），包装器没走到自己的 verify 步骤，在终止守护进程后以 exit -1 结束；其 finalizer 已还原覆盖层（`[overlay] applied=false`、`orphans=0`，已断言）。随后单独重跑 `node tools/verify-hap.mjs` → exit 0 + `✓ 产物验收通过`（`verify-hap.out`）。
- **未签名 HAP**：`entry-default-unsigned.hap` / **152,368,942 B** / **47 条目** / sha256 `4127da9c33ee656f7a4ca3b3be01f10093fea0ddf982f7e34bf62a4ab6d0e277`（落盘时复算）/ 包内 `module.json` 的 `app.versionCode=1000024` / `resources/base/profile/main_pages.json` 含 `pages/LocalProvider` / HAP 内 `resources/resfile/dsh-payload/dsh.version` = 新载荷 `ef3e7dc1…`（新载荷已随包）。
- **签名（v1 legacy，仅复现；口令从不打印，捕获中无口令值）**：attempt 1 只加 `-AllowLegacyV1Key` → exit 1，逐字 `[sign-hap] 密码无法打开 keystore：检查 -StorePass / signing/pass.txt（不要打印密码）`（`pass.txt` 是 v2 口令），无产物；attempt 2 用 README 中非表格的一处 `-KeyPass` 值 → exit 1 `ERROR: 11014007 Key alias {debugkey} password error`（`Get Key failed: Given final block not properly padded`），无产物；attempt 3 用 README 表格里的 v1 口令，在进程内解析后经 env 同时传给 `-StorePass` / `-KeyPass`（env 用后清除）→ exit 0：`Sign Hap success!`、`verify permission sign success`、`verify-app success`（`sign-attempt{1,2,3}.out`）。泄露 key 警告逐字保留：`WARNING: [sign-hap] WARNING -AllowLegacyV1Key: using LEAKED v1 signing key (compromised private key) - reproduce-only, never ship or publish with this key`。
- **已签名 HAP**：`entry-default-unsigned-signed.hap` / **152,462,326 B** / **48 条目（含 `.pages.info`）** / mtime `2026-12-16 01:39:52` / sha256 `cd8905bd3364a7dfbcca500bb967824a508701af66ee659c746fb243ce58f5b5`（落盘时复算）/ `app.versionCode=1000024` / 载荷 `ef3e7dc1…`。
- **装机（Designer 执行；唯一一次 `install -r`，原位升级）**：`hdc -t 192.168.1.6:33023 install -r <signed>`，exit 0，`install.out` 逐字 `msg:install bundle successfully.` / `AppMod finish`；应用级字段：`versionCode` **1000023→1000024**、`updateTime` **1797347795647→1797356445970**、`installTime` **1794720327159** 与 `firstInstallTime` **1794719972407** 不变（`.tmp/b66/device/{before,after}/bm_app.txt`）。
- **数据保全**：`timeline_sha.txt` before / after 各 **20** 行且两份文件 sha256 相同；`chats` **7**、`chat-prompts` **10** 前后不变（`counts.txt`）；探针 `top.fellow99.dsh.DshDesktopArk` 的 `bm dump` before/after **逐字节相同**，sha256 均为 `d5848fa0c86fa8dbee76b3c3ec0d17c9786cb6402dc12e68625832584fd94810`（`bm_probe.txt`）。**未卸载、未清数据、未手工写 app 沙箱、未重启 DSH**。

**D. 设备侧 peer 证明：BLOCKED / PENDING（`unverified`，本节不宣称通过）**

- 平板可达（`hdc` 目标 `192.168.1.6:33023`；车道记录电量 59%，无捕获），但**屏幕锁定**：`aa start -b com.itwill.schedule -a EntryAbility` 失败，逐字 `Error Code:10106102  Error Message:The device screen is locked during the application launch, unlock screen failed.`（`.tmp/b66/device/proof/aa-start-error.txt`）。**没有唤醒 / 解锁**，就此停下。因此下列全部 **PENDING / `unverified`**：内嵌 rc.3 是否加载新 `dsh-dots` 客户端、侧栏图标与 `电脑端会话` 页是否出现、是否在 provider **未配置**时可打开、7 个 PC `chats` 是否只读列出、打开一条转录是否无 composer、是否零写 `$DSH_HOME/sessions`、时间线 20/20 与探针是否保持不变。
- **计划（尚未执行）**：provider 不配置 → `云端对话` → `本地 DSH` → 侧栏 `电脑端会话` → 期望列出设备上 7 个 PC 会话（只读）→ 打开一条转录 → 无 composer → `dsh-home/sessions` 计数 / 哈希（可读则必须不变，不可读则如实记 `unverified`）→ 时间线 20/20 与探针不变。
- **b65 遗留仍 PENDING**：用户侧 API Key 输入 + 一条本地 `chat` 预设会话的消息与助手回复仍未捕获（用户动作），与 b66 设备证明一起待解锁后补做。
- **回填（2026-12-16 18:29–18:35 真机，vc1000024；18:47:54 起在 vc1000025 装机后冒烟复验）——以下为已观测事实，上面的 PENDING 段落保留**：平板可达、亮屏解锁（vc1000024 观察段电量 97%→96%；18:44–18:46 安装前 vc1000024 电量 95%，`chargingStatus: 0`）。`设置 → API 配置` 的 `本机 DSH 模型` 行显示 **`未配置`**（该行/子页未打开，未读取任何密钥）。在 host **未配置** 的前提下，`云端对话 → 本地 DSH → 打开侧边栏 → 电脑端会话` 页打开成功，列出 **3** 条会话：`测试 电脑端 · Dots · 共 2 条消息 · 更新于 12-12 09:51`、`b59复测 电脑端 · Dots · 共 15 条消息 · 更新于 12-12 11:56`、`测试 电脑端 · Chat · 共 4 条消息 · 更新于 12-12 09:51`；页脚逐字 `显示本机上次同步到的内容，不是实时。`。打开 `b59复测` 转录：标题 `b59复测`、元数据 `电脑端 · Dots · 共 15 条消息 · 更新于 12-12 11:56`、只读说明逐字 `只读视图；继续对话请回到电脑端的 DSH。`；user/assistant 消息正常渲染（Markdown 标记按纯文本显示）；**无 composer / 写控件**（可编辑/输入节点 0 个、`发送` 节点 0 个；按钮只有 `返回`、`打开侧边栏` 与一个空系统按钮）；点 `返回` 回到同 3 行的列表。**7 与 3 的口径**：`chats/` 下 3 个会话目录 × {`meta.json`,`session.jsonl`} + `index.jsonl` = **7 个文件**，`index.jsonl` 里是 3 个唯一已发布会话 id；另两个 `tab-*` 目录为空/仅本机。**同一列表与转录在 vc1000025 装机后的冒烟中再次观测到。** 不变式：`timeline` **20/20** 文件 manifest sha 前后相同（`.tmp/b67/device/before/timeline_sha.txt` 与 `after/timeline_sha.txt`，烟测后 `final/timeline_sha.txt` 亦相同）、探针 `top.fellow99.dsh.DshDesktopArk` 的 `bm dump` 逐字节相同、`chats` **7** / `chat-prompts` **10** 不变；应用 `bm dump` 在 vc1000024 观察段前后逐字节相同（装机后的应用 `bm dump` 变化仅限版本相关与 `updateTime` 字段，见 §15.49 H）。`dsh-home/sessions` 目录 **`Permission denied`**（shell 不可读）→ 其内容与「零写入」证明仍 **`unverified`**。证据：`.tmp/b67/device/REPORT.md` §4、§6；`.tmp/b67/device-install/REPORT.md` §4、§5；`proof/a-07-peer-list-0.json`、`proof/a-08-transcript-0.json`、`smoke/04-peer-list-00.json`、`smoke/05-transcript-00.json`。b65 遗留：同一观察里 `本机 DSH 模型` 仍 `未配置`，未创建本地 `chat` 预设会话、未发送消息 → **仍 PENDING / `unverified`**。

**E. 渲染器 Phase-2 决策备忘（仅设计；`.tmp/b66/RENDERER-PHASE2-MEMO.md`，43,061 B / 431 行）**

- **现状**：Phase-1 是原生 `entry/src/main/ets/model/chatRender.ts` + `pages/ChatDetail.ets`；块类型只有 paragraph / heading / unorderedList / orderedList / blockquote / codeBlock，**无 table / math 节点**；表格按普通段落、`$…$` / `$$…$$` 按字面文本、` ```katex ` / ` ```mermaid ` 是惰性 `codeBlock`。
- **建议**：
  - **表格**：若做，走原生 ArkUI **T1**（纯 `TableBlock`，`ChatDetail` 用 Row/Column 渲染；**0 rawfile**；任何畸形 / 超限 fail-closed 回落字面量，不丢字符）；提议上限 **8 列 / 40 行 / 400 单元 / 每单元 500 字符**（由 Lead 定）。
  - **数学**：本批**不做**；唯一未来路径是**仅 display-math 的 KaTeX 0.16.22，在隔离 WebView 中**渲染（rawfile 资产 **559,845 B** 仅 woff2 / **862,961 B** 含 woff 回退；预算 **≤600 KB** / **≤900 KB**；inline `$…$` 仍按字面量），等用户明确要求或真实样例再开。
  - **Mermaid**：**延后**，按备忘 §3.3 的明确触发条件。
  - **证据**：扫描 205 个 `.jsonl`、137 条 assistant 消息、去重 **17** 条唯一文本 → **0** 表格 / 0 数学 / 0 Mermaid / 0 围栏代码 / 0 ATX 标题；仅 19 个粗体跨度、38 个行内代码跨度、36 个无序项、12 个有序项。样例偏自检回复、只有 15 条产品域消息（3,317 字符）→ 真实使用中的出现率 `unverified`；任何 Phase-2 设备证明都需要合成或真实的表格 / 数学样本（`unverified` 出现率）。
- 备忘本身无代码 / 无测试改动，不构成本批交付模块。

**F. 未验证清单（不据本节宣称通过）**

- **设备侧 peer 页面 / 转录**：PENDING（见 D 段）：`unverified`。
- **内嵌 rc.3 加载新客户端**、**`电脑端会话` 侧栏图标 / 命中区域 / WebView 字体与无障碍 / 返回与刷新**、**provider 未配置时页面可用**：`unverified`。
- **内嵌 Node 在应用沙箱内读取 `<filesDir>/git-repo`**、**不写 `$DSH_HOME/sessions`**：只有静态 / 运行期测试；设备 store 哈希若 shell 不可读则 `unverified`。
- **PC 侧同一 bundle 的侧栏图标（不可用态）**：按设计接受，未在 PC 上目视观察，`unverified`。
- **b65 的 API Key 输入与一条本地 chat 会话消息 / 回复**：仍 PENDING / `unverified`（用户动作）。
- **设备电量 59%**：仅车道记录，无捕获；**载荷重打包 47 s**：仅车道记录，捕获无计时；均 `unverified`。
- **渲染器 Phase-2**：出现率与设备行为 `unverified`（无样本）；本批无代码。
- **文档本身**：`validate-app` 只校验工程事实，不校验本文数字；四份文档不参与构建 / 测试 / 设备门禁。

**G. 落盘范围与证据指针**

- **本追加只改四份文档**：`docs/VERIFICATION.md`（本节，append-only）、`docs/MODULES.md`（§1 五行 + §7.52）、`docs/CONTRACT.md` §2.3 与 `docs/DATA-CONTRACT.md` §2.3（两个 RPC 专用错误码，P2-1 option a）。**未改** `项目理解.md`、任何代码 / 测试、`.tmp` 内容、git index；**未 stage、未 commit、未 push**。
- **当前树**：HEAD `91010a0`（== `origin/main`），代码工作树干净；四个模块提交与 tag 均已落：`19b2b1d`、`74219ef`、`3475649`、`91010a0`；`mod-b66-docs` 待 Lead 提交。
- **证据指针**（`.tmp` 为 git-ignored）：`.tmp/b66/STAGE1-RECON.md`、`.tmp/b66/RENDERER-PHASE2-MEMO.md`、`.tmp/b66/peer-read/`、`.tmp/b66/peer-page/`、`.tmp/b66/peer-pointer/`、`.tmp/b66/review-stage1/REVIEW.md`、`.tmp/b66/review-stage1/redprobe.txt`、`.tmp/b66/evidence/`（`payload.{before,after,diff}.json`、`package-payload.out`、`embed-payload.out`、`dots-stage.diff.json`）、`.tmp/b66/gates/`、`.tmp/b66/build/`、`.tmp/b66/device/`；构建日志 `apps/arkui-schedule/.build-logs/build-20261216-012707.log`。落盘后复跑 `validate-app` 仍为 **8/8、exit 0**（JSON5/JSON 72、相对 import 765、main 静态 import 1033、页面 12、rawfile/git 2），捕获 `.tmp/b66/docs/validate-app.txt`；四份文档改动不影响该门。

### 15.49 b67 批次：原生 ArkUI 管道表渲染（Phase-2a T1）+ 真机复核（表格渲染 unverified）（2026-12-16；append-only）

> 编号说明：§15.48 已是本文件最后一个小节，本节取下一个空号 **§15.49**，不重编、不改写 §15.1–§15.48。本批（b67）从 `.tmp/b66/RENDERER-PHASE2-MEMO.md` 的 T1 获批：**只做原生 ArkUI 管道表**；数学（KaTeX）与 Mermaid **未实现、仍延后**（§15.48 E 的备忘不变）。本节同时记录 2026-12-16 对 §15.48 D 与 §15.47 D 的真机回填（回填正文见对应 D 段）。落盘时 HEAD `2b3c9bf`（== `origin/main`），工作树为 b67 的 5 条代码路径；四个模块 `mod-app-table-model` / `mod-app-table-ui` / `mod-app-version-1000025` / `mod-b67-docs` 均**待 Lead 提交（hash TBD）**；本节只改四份文档，未 stage / commit / tag / push。**表格在真机上的渲染仍 `unverified`**（见 J）。

**A. 设计 / 契约（`model/chatRender.ts`，`mod-app-table-model`）**

- **新块**：`TableBlock { type:'table'; header: RenderSpan[][]; rows: RenderSpan[][][] }` 加入 `RenderBlock`（`chatRender.ts:127-136`）；四个新导出上限 `CHAT_RENDER_MAX_TABLE_COLUMNS=8`、`CHAT_RENDER_MAX_TABLE_ROWS=40`、`CHAT_RENDER_MAX_TABLE_CELLS=400`、`CHAT_RENDER_MAX_TABLE_CELL_CHARS=500`（`:152-161`）；既有四个上限（20000 / 200 / 200 / 100）与既有导出不变。
- **GFM 管道表识别**：在「本会是段落」的表头行 H 上、且 H 含至少一个结构性 `|`、下一行 D 为分隔行（同一拆格器拆出 ≥1 格、每格 trim 后匹配 `^:?-+:?$`；D 与 H 的格数可以不同，以便触发回落）时成立一次「表尝试」；吞 H、D 与 D 之后连续的**非空、Phase-1 块种类为段落且含结构性 `|`** 的行；标题 / 列表 / 引用 / 围栏等块行（即使含 `|`）**结束表格且不被吞**。首尾可选外层 `|` 剥离；`:---` / `:---:` / `---:` 接受但**对齐一律忽略**（模型无对齐字段）；1 列表格合法。
- **拆格与转义**：结构性管道判据在 `hasTablePipe` 与 `splitTableRow` 两处统一采用 **GFM 反斜杠连续计数奇偶**：`|` 前紧邻的连续反斜杠为偶数（含 0）→ 分隔管道，奇数 → 被转义、不拆格（`\\|` 里 `|` 是分隔符，`\\\|` 里不是）；反引号代码跨度优先，跨度内 `|` 一律不拆。拆格后只做 `\|` → 字面 `|` 的还原（**代码跨度内同样还原**）；其余反斜杠原样保留，**不做通用 Markdown 反斜杠反转义**（边界照实记录）。每格 trim 后用**既有 Phase-1 行内解析器**产出 spans（单一解析器，不另建）；空单元为 `[]`。
- **上限**：表头 1–8 列、正文 1–40 行、总格数（表头+正文）≤ 400、每格 trim 后原文 ≤ 500 字；正文每行格数必须等于表头格数；整表至少一格非空。
- **fail-closed**：任何一次已被识别为表尝试的失败（分隔行/表头格数不符、零正文行、正文行格数不符、全空、超上限、解析不确定）→ 把**整组已吞内容**（H + D + 已吞的段落类正文行）作为**一个段落**、**一个纯文本 span** `{ text: 原行以 '\n' 连接 }` 输出：不做行内解析、不丢任何字符、绝不吐半张表、绝不抛；结束表格的块行不并入回落，交回主循环按 Phase-1 解析。非表格的含管道散文保持 Phase-1 段落行为；围栏内的表形文本仍是 `codeBlock`；引用 / 列表容器内的表格不在本子集内。
- **两处评审修复**：① 表体块级优先级闸门（首轮 P3-3：表体只吞段落类行，标题/列表/引用/围栏结束表格且不进回落）；② `\\|` 奇偶（首轮 P2-1：两处拆格判据统一 GFM 反斜杠连续计数）。

**B. 页面（`pages/ChatDetail.ets`，`mod-app-table-ui`）**

- `MessageBody` 新增 `block.type === 'table'` 分支（`:1011-1027`）：外层 `Column`（`RADIUS.sm`、裁剪）、先 `TableRow(block.header, true)` 再 `ForEach(block.rows)`；`TableRow`（`:1110-1123`）用自动高度 `Row`，表头行底 `brand_soft`、正文行底 `page_background`，顶部对齐；`TableCell`（`:1135-1154`）是一个 `Text`，`Span` 子组件复用既有 `SpanRun`（`:1086-1099`，不复制解析/样式映射），表头 `isHeader` 作 `forceBold`（加粗），`layoutWeight(1)` 等分列宽、`FONT.body` / `LINE_HEIGHT.body`、左对齐、不设单行截断/省略号（自动换行）。
- 令牌与边框：`SPACING` / `FONT` / `LINE_HEIGHT` / `RADIUS.sm`；单元格边框 `{ width: DIVIDER, color: $r('app.color.grid_line') }`（`:1152`）；无裸 hex / 裸字号。
- 复制：每格 `copyOption(CopyOptions.LocalDevice)`（`:1153`）——长按复制**该格渲染后的文本**（沿用 b64 的「渲染后文本」复制口径）；**整表复制不在本批**。
- 范围/守卫：唯一 `parseAssistantText(text)` 调用点（`:954`）；无 `@State` 解析缓存；无 `Grid` / `Web` / `RichText` / `ImageSpan` / HTML / `.onClick(`；无 katex / mermaid；无新依赖、无新 rawfile、无页面入口改动。

**C. 模块与暂存（均待 Lead 提交；hash TBD）**

| 模块 | 路径 | 规模 |
| --- | --- | --- |
| `mod-app-table-model` | `apps/arkui-schedule/entry/src/main/ets/model/chatRender.ts`、`apps/arkui-schedule/tools/test/chatRender.test.mjs` | 2 路径；`+323/−8`、`+471/−7` |
| `mod-app-table-ui` | `apps/arkui-schedule/entry/src/main/ets/pages/ChatDetail.ets`、`apps/arkui-schedule/tools/test/chatDemoAlign.test.mjs` | 2 路径；`+77/−1`、`+75/−2` |
| `mod-app-version-1000025` | `apps/arkui-schedule/AppScope/app.json5` | 1 路径；`+1/−1`（`versionCode` 1000024→1000025；无其它版本号改动） |
| `mod-b67-docs` | `docs/VERIFICATION.md`、`docs/MODULES.md`、`docs/CHAT-APP.md`、`docs/CHAT-DEMO-INTEGRATION.md` | 4 路径（含 §15.47 D / §15.48 D 回填与本节） |

- 提交哈希不臆造：上述三个代码模块与文档模块**都尚未提交**；落盘时 HEAD 仍 `2b3c9bf`，`git diff --cached` 为空。`项目理解.md` 由 Designer 维护，不在本批。

**D. 测试 red → green（红先行；数字来自留存捕获）**

- `chatRender.test.mjs`：基线 31 tests → 最终 **72 tests / 15 suites**（`node --test tools/test/chatRender.test.mjs`）。允许的重靶只有：导出面键表（现在 = `parseAssistantText` + 四个旧上限 + 四个新上限）、旧的「表格不解析」用例改为合法表格用例、文件头注释；未删除/未放宽其它既有断言。
- 原始红（`.tmp/b67/table-model/red.txt`，实现落盘前）：**tests 59 / pass 39 / fail 20**；39 pass = 29 条未改动的旧用例 + **10 条新增即绿**（其中 8 条钉住旧段落/回落行为，2 条钉住围栏/块级优先）；20 fail = 2 条重靶旧用例 + 18 条新用例。绿：**59 / 59**（`table-model/green.txt`）；`tsc` exit 0（`red-tsc.txt` / `tsc.txt`）。
- 表体优先级修复（`.tmp/b67/fix-precedence/`）：红 **66 tests / 61 pass / 5 fail** → 绿 **66/66**；`tsc` exit 0。
- 反斜杠奇偶修复（`.tmp/b67/fix-parity/`）：红 **72 / 69 pass / 3 fail**（恰好三条偶数反斜杠用例）→ 绿 **72/72**；`tsc` exit 0。
- `chatDemoAlign.test.mjs`：基线 16 tests → 最终 **17 tests**；CDA-15 的块种类循环 6→7 种（仅追加 `table`，六种旧种类全保留）+ 新增 CDA-15b 表格守卫；红 **17 tests / 15 pass / 2 fail** → 绿 **17/17**（`.tmp/b67/table-ui/{baseline,red,green}.txt`）。

**E. 门（最终树，`.tmp/b67/gates3/`）**

| 门 | 结果 |
| --- | --- |
| `tsc -p apps/arkui-schedule/tools/tsconfig.json` | exit 0；捕获 `tsc.txt` 为 **0 字节**（成功静默形态；按 §0.1 规则 4，退出码 0 来自车道记录，0 字节捕获本身不算证据） |
| `chatRender.test.mjs` | **tests 72 / suites 15 / pass 72 / fail 0 / skipped 0**（`chatRender.txt`） |
| `chatDemoAlign.test.mjs` | **tests 17 / suites 4 / pass 17 / fail 0**（`chatDemoAlign.txt`） |
| App 全量 | **tests 4132 / suites 579 / pass 4132 / fail 0 / skipped 0**；`OH3` 与 `OH3b` 均通过（`app-suite.txt`） |
| `validate-app` | **8/8**（JSON5/JSON 72 个、相对 import 765 条、main 静态 import 1033 条、页面 12 个、rawfile/git 2 个；`validate-app.txt`） |
| overlay | `applied=false`、`orphans=0`（`overlay-status.txt`） |

**F. 独立只读评审（三轮；评审未改产品文件）**

- 首轮 `review-b67 → inherit(dsh-opencode-go/deepseek-v4.1-flash/high)`：`.tmp/b67/review/REVIEW.md`，**PASS-WITH-NOTES**，无 P0/P1。P2-1：`\\|` 奇偶缺陷（`hasTablePipe` / `splitTableRow` 只判紧邻一个反斜杠）；P3-1：400 格上限在 8×40 上限下不可达（最大 328），其用例同时越过 40 行上限、标题后被改成诚实说明；P3-2：表后段落类管道散文被并入表体、格数不符时整表回落（符合契约，但缺配对用例）；P3-3：块级优先级只闸了表头，表体会吞含管道的标题/列表/引用/围栏行；P3-4：CDA-15b 守卫覆盖缺口（当日无空绿）。
- 增量评审 `review-b67-fix`：`.tmp/b67/review/DELTA-REVIEW.md`，表体块级优先级修复已验证（7 条新用例；红 61/66 → 绿 66/66；`tsc` exit 0）。残留 P3：分隔行槽位接受列表形状 `- | -`；零正文表 + 块行 → 仅 H+D 的字面段落 + 块行（现已由测试钉住）；`TableBlock` 文档措辞小瑕。
- 终审 `review-b67-final2`：`.tmp/b67/review/FINAL-REVIEW.md`，**PASS-WITH-NOTES**；P2-1 与优先级缺陷均 **CLOSED**，当前四路径增量无 P0/P1/P2；残留 P3：400 格上限不可达（常量按契约保留；文件头「全部是可测的契约常量」对该常量略夸大）、表后管道散文吸收（符合契约）、分隔行槽位接受 `- | -`、CDA-15b 守卫缺口（无当前空绿）、`TableBlock` 文档措辞小瑕。评审自跑模型 72/72、守卫 17/17 + 探针。接受的 P3 已登记、不修。

**G. Rule-9 构建 / 签名（最终 `.tmp/b67/build4/`）**

- **构建**：日志 `apps/arkui-schedule/.build-logs/build-20261216-183135.log`，**111,608 B**，mtime **2026-12-16 18:36:25.422**。逐字 `> hvigor Finished :entry:default@CompileArkTS... after 1 min 55 s 396 ms`；`UP-TO-DATE :entry:default@CompileArkTS` 计数 **0**（= EXECUTED）；`> hvigor BUILD SUCCESSFUL in 4 min 1 s 746 ms`；`42 tasks in total: 23 executed, 19 up-to-date`；`\bERROR\b` 行数 **0**。控制台逐字 `Payload: dsh.tar.gz sha256 对账通过`、`已应用鸿蒙覆盖层：覆盖 4 个、新建 12 个`、`✓ 产物验收通过`、`Exit code: 0`；包装器 `build.exit` = 0。单独复跑 `verify-hap.mjs` exit 0 + `✓ 产物验收通过`；构建前/后/after overlay 均 `applied=false` / `orphans=0`；构建前后 `git status` 相同 5 路径。
- **运维注记**：build3（14:18–14:20，`.tmp/b67/build3/`）在中途被打断，覆盖层停在 `applied=true`；Designer 于 ~18:26 用 `node tools/overlay.mjs restore` 还原（删除 12 个新建文件、写回 4 个备份，`git status` 回到 5 路径），随后才跑 build4（build3 目录未见还原捕获；build4 的 `overlay-before.txt` 证实 18:28:33 时 `applied=false` / `orphans=0`）。更早的已签名 HAP（`.tmp/b67/build/` 13:52–13:57 的修复前产物，sha `a8bf2665…`；`.tmp/b67/build2/` 14:05–14:08 的仅优先级修复产物，sha `edb02d41…`）均已被取代，只有 build4 的产物是最终；build4 的 `signed-hap-pre.txt` 记录同一路径上被覆盖的旧签名包即 `edb02d41…`（152,473,170 B / mtime 14:15:34）。build4 包装器 exit 0 后，仍挂着的构建衍生 hvigor 守护进程（node PID 30920 / 29444、java 31612）已停止以释放捕获管道（`.tmp/b67/build4/lingering-daemons.txt`，`Remaining after stop: 0`）。
- **未签名 HAP**：`entry-default-unsigned.hap`，**152,393,678 B**，47 条目，sha256 `59752e3b8138dab9f801548be7a575b8bbcfce1ab532f972a4471b534fb94233`，mtime 2026-12-16 18:35:54.084，包内 `app.versionCode=1000025`，`main_pages` 15 页含 `pages/LocalProvider`，载荷 `dsh.version` = `ef3e7dc11a0e88a42399b23817f902ec9dbc1552848c4a3914dc9ade9db3254a 19985 353618953 2026-12-15T16:59:46.481Z`（`build4/unsigned-hap.txt`）。
- **签名（v1 legacy，仅复现；口令从不打印、捕获中无口令；leak-check 复核 32 文件 0 命中）**：attempt 1 exit 1，逐字 `[sign-hap] 密码无法打开 keystore：检查 -StorePass / signing/pass.txt（不要打印密码）`（`pass.txt` 是已文档化的 v2 口令）；attempt 2 exit 0：`Sign Hap success!`、`verify permission sign success.`、`verify-app success`。泄露 v1 key 警告逐字保留：`WARNING: [sign-hap] WARNING -AllowLegacyV1Key: using LEAKED v1 signing key (compromised private key) - reproduce-only, never ship or publish with this key`。落盘时以只读脚本复跑口令泄露检查（`.tmp/b67/build4/leak-check.mjs`，只打印计数）：`filesScanned=32` / `matchCount=0` / `clean=true`。
- **已签名 HAP**：`entry-default-unsigned-signed.hap`，**152,472,488 B**，48 条目（含 `.pages.info`），sha256 `8b05cd0704b026dd968e8e13eb561b253addc47b609fa3d9afbf316c7b1d6bc0`，mtime 2026-12-16 18:40:03.903，`versionCode=1000025`，载荷同上（`build4/signed-hap.txt`）。**未复制到 `dist-harmony`**。

**H. 真机安装 + 冒烟（`.tmp/b67/device-install/`）**

- 平板 `192.168.1.6:33023` 可达、亮屏解锁、电量 95%（`chargingStatus: 0`）；18:47:27 唯一一次 `hdc -t 192.168.1.6:33023 install -r <signed>`（安装输出捕获 mtime 18:47:27.351），exit 0；`install.out` 逐字 `[Info]App install path:… msg:install bundle successfully.` / `AppMod finish`。
- 应用级字段：`versionCode` **1000024→1000025**、`updateTime` **1797356445970→1797418047941**、`installTime` **1794720327159** 与 `firstInstallTime` **1794719972407** 不变。
- 数据保全：`timeline` **20/20** 文件逐文件 sha256 相同；探针 `top.fellow99.dsh.DshDesktopArk` 的 `bm dump` 逐字节相同；`chats` **7** / `chat-prompts` **10** 不变（`before/` 与 `after/`）。
- 冒烟（`aa start` 捕获 mtime 18:47:54；`smoke/`）：`aa start -b com.itwill.schedule -a EntryAbility` → `start ability successfully.`；应用首页在 vc1000025 可见；`云端对话 → 本地 DSH → 打开侧边栏 → 电脑端会话` 列出 3 条只读会话；打开转录后控制扫描 **94 节点、0 个可编辑/输入节点、0 个 `发送` 节点**（按钮只有 `返回` / `打开侧边栏` 与一个空系统按钮）；点 `返回` 回列表；最终 `timeline` / 探针 / 计数不变（`final/`）。**未发送消息、未创建本地会话、未读取 API Key**；未卸载/清数据、未写沙箱、未重启 DSH。

**I. 设备侧证明回填（2026-12-16 18:29–18:35，vc1000024；详见 §15.47 D / §15.48 D 的回填段）**

- **b66 peer 只读页在 host 未配置下观察 PASS**：`设置 → API 配置` 的 `本机 DSH 模型` 行显示 `未配置`（该行/子页未打开、未读取密钥）；`云端对话 → 本地 DSH → 打开侧边栏 → 电脑端会话` 列出 3 条会话（`测试 电脑端 · Dots · 共 2 条消息 · 更新于 12-12 09:51`、`b59复测 电脑端 · Dots · 共 15 条消息 · 更新于 12-12 11:56`、`测试 电脑端 · Chat · 共 4 条消息 · 更新于 12-12 09:51`），页脚 `显示本机上次同步到的内容，不是实时。`；打开 `b59复测` 转录：只读说明 `只读视图；继续对话请回到电脑端的 DSH。`、user/assistant 消息（Markdown 按纯文本）、无 composer / 写控件（0 可编辑节点、0 `发送`）；`返回` 回到列表。
- **7 与 3 的口径**：`chats/` 下 3 个会话目录 × {`meta.json`,`session.jsonl`} + `index.jsonl` = 7 个**文件**；`index.jsonl` 里是 3 个唯一已发布 id（另两个 `tab-*` 目录为空/仅本机）。页面的 3 行与已发布会话一致。
- **不变式**：`timeline` 20 文件 manifest sha 前后相同、探针 `bm dump` 逐字节相同、`chats` 7 / `chat-prompts` 10 不变、应用 `bm dump` 逐字节相同；`dsh-home/sessions` 目录 `Permission denied`（shell 不可读）→ 其内容与「零写入」证明 **`unverified`**。
- **b65 本地 chat 证明仍 PENDING / `unverified`**：`本机 DSH 模型` 仍 `未配置`（无 API Key），未创建本地 chat-preset 会话、未发送消息；待用户本人输入密钥并完全重启应用后回填。

**J. unverified / 未验证清单（不据本节宣称通过）**

- **b67 表格真机渲染：`unverified`**——现有可用转录中没有带表格的消息（备忘的语料扫描 0 表格），provider 仍 `未配置`（无密钥），也未合成或发送表格消息；只在用户输入密钥并出现真实表格消息（或明确授权 fixture）后才有条件复验。单元格换行、列宽分配、长 CJK/URL 换行、逐格长按复制、表头/正文边框与消息列表内高度均未在设备上观察。
- **未验证的相邻面**：ArkTS / HAP 的其它未在本批执行的行为；peer 页面未观察项（侧栏命中区域等）；`dsh-home/sessions` 内容 / 零写入；b65 API Key 输入与一条本地会话回复；Android no-op（仅静态 / 源码守卫）；数学 / Mermaid（未实现，仍惰性）；文档本身不参与构建 / 测试门禁（`validate-app` 只校验工程事实，不校验本文数字）。

**K. 回滚 / 提交（全部代码与文档模块均待 Lead 提交；hash TBD）**

- `mod-app-table-model` / `mod-app-table-ui`：在 HEAD `2b3c9bf` 之上为纯增量；提交前回滚 = 丢弃这 4 条路径的 b67 增量（模型/页面/两份测试恢复到基线，模型 31 tests、守卫 16 tests）；提交后 `git revert <hash>`；`.ets` 回滚后须重新编译，模型回滚后须重跑测试。
- `mod-app-version-1000025`：代码侧为 `app.json5` 一行；提交前回滚 = 改回 1000024；提交后 `git revert <hash>`（回滚后产物版本号回到 1000024，不能与已装机 1000025 混用）。
- `mod-b67-docs`：提交前回滚 = 删除 §15.49、`docs/MODULES.md` §7.53 与 §1 四行，并撤销 §15.47 D / §15.48 D 的回填、`docs/CHAT-APP.md` / `docs/CHAT-DEMO-INTEGRATION.md` 的增量；提交后 `git revert <hash>`（纯文档）。回填改动属于本模块（`docs/VERIFICATION.md` 内），不单列模块。
- **证据指针**（`.tmp` 为 git-ignored）：`.tmp/b67/table-model/`、`.tmp/b67/table-ui/`、`.tmp/b67/fix-precedence/`、`.tmp/b67/fix-parity/`、`.tmp/b67/gates/`、`.tmp/b67/gates2/`、`.tmp/b67/gates3/`、`.tmp/b67/review/{REVIEW,DELTA-REVIEW,FINAL-REVIEW}.md`、`.tmp/b67/build/`、`.tmp/b67/build2/`、`.tmp/b67/build3/`、`.tmp/b67/build4/`、`.tmp/b67/device/REPORT.md`、`.tmp/b67/device-install/REPORT.md`；构建日志 `apps/arkui-schedule/.build-logs/build-20261216-183135.log`。`项目理解.md` 由 Designer 维护，本批未改。

### 15.50 b68 批次：peer 可见性 Stage 2（平板→电脑发布：插件暂存导出 + 应用私有命名空间发布 + 电脑端只读对端页扩展）+ 真机装机复核（2026-12-16；append-only）

> 编号说明：§15.49 已是本文件最后一个小节，本节取下一个空号 **§15.50**，不重编、不改写 §15.1–§15.49。本批（b68）在 Stage 1（§15.48）之上落地 **Stage 2：平板→电脑发布** —— 内嵌插件只暂存导出（`$DSH_HOME/peer-export`）、平板应用把记录写入私有命名空间 `chat-sessions/<ownDeviceId>/<sessionId>/{meta.json,session.jsonl}` 并扩展上传白名单 / 桥保护 / 清理、PC 端只读对端页扩展（列表 + 详情 `ownerDeviceId`、`collision` 标记、owner 标签）。落盘时 HEAD `4ec0417`（== `origin/main`）；Stage 2 的 **31 条代码 / 测试路径**在 worktree 未提交；六个代码 / 版本模块（`mod-plugin-peer-tablet-contract` / `mod-plugin-peer-export` / `mod-plugin-peer-read-tablet` / `mod-plugin-peer-page-stage2` / `mod-app-peer-publish` / `mod-app-version-1000026`）与 `mod-b68-docs` **均待 Lead 提交（hash TBD）**；本节只改授权文档（本节 + `docs/CHAT-SYNC.md` Stage 2 节 + `docs/DATA-CONTRACT.md` / `docs/DATA-CONTRACT-v2.md` 新信封登记 + `docs/MODULES.md` §1 六行 / §7.54 + `docs/CHAT-APP.md` 一句交叉引用），未 stage / commit / tag / push；未改任何代码 / 测试 / `项目理解.md` / `.tmp`。**真实平板本地 chat/dots 会话 → PC 可见仍 `unverified`**（见 H/I），本批不宣称该链路真机通过。

**A. 契约：新信封印章与投影（设计依据 `.tmp/b65/PEER-VISIBILITY-PLAN.md` §2.2–2.4 / §3.2–3.4 / §4 / §5 / §7.1 / §7.4）**

- **路径**：`chat-sessions/<ownerDeviceId>/<sessionId>/{meta.json,session.jsonl}`；`ownerDeviceId` 匹配 `^[a-z0-9][a-z0-9-]{0,31}$`（写入方 = 对应所有者设备），`sessionId` 匹配 `^[A-Za-z0-9._-]{1,200}$` 且非 `.` / `..`（= DSH header id，不编码不改名）。**无共享索引**：列表由读者扫描 `chat-sessions/*/*/meta.json`。
- **最终 `meta.json`**（平板应用盖章时写）：恰好这些键、按键序、紧凑 JSON + 一个 LF：`schemaVersion:1`, `sessionId`, `ownerDeviceId`, `ownerHost:"tablet-embedded"`, `agentPreset`（`chat`|`dots`，冻结 header 值）, `title`, `createdAt`, `updatedAt`, `messageCount`, `sha256`, `workspaceName`, `redactions`，可选 `model`（未知时整个省略）。未知 / 多余键 fail-closed。
- **预设门**：`meta.agentPreset` 必须等于投影首行 `session` 的冻结 header preset；页面显示的 `preset` = **有效 preset**（Stage-1 口径：冻结 header 门 + 后续 `agent-preset/selected` 都必须保持 `chat` / `dots`）。`standard` 与未知 preset **永不发布**。
- **暂存记录**：`<DSH_HOME>/peer-export/<sessionId>/{session.jsonl,staged.json}`（平板侧 `<filesDir>/dsh-home/peer-export/`）；`staged.json` = 最终 meta 键集去掉 `ownerDeviceId` / `ownerHost`（无 deviceId / lease / owner 字段；严格 allow-list）。应用盖章 `ownerDeviceId` = 自身仓库 deviceId、`ownerHost:'tablet-embedded'`。`meta.sha256` 对 `session.jsonl` 字节；`messageCount` = 已发布 user/assistant 行数；`workspaceName` 仅 basename；**无 `cwd` / 路径 / 凭据**。
- **投影复用**：`session.jsonl` 与 `chats/<id>/session.jsonl` **逐字节相同**，由既有 `buildChatExport` / `exportChats.ts` 单一内部投影函数产生（单一 allow-list / 来源 / preset 门，不建第二套允许表）；暂存调用 `buildChatExport` 原样并丢弃其 chats meta 中的 `deviceId` / `lease`。投影只是只读视图，**永不导入**任何 `$DSH_HOME/sessions`；原始 `session.v4.jsonl.zstd` 永不进仓库。
- **`updatedAt` 语义**：生产路径 = 源会话文件 mtime 的 ISO 串（注入时钟仅测试），保证清理暂存后重新导出逐字节相同（无 meta-only 抖动）；mtime 只是内容代理（见 D 的限制）。暂存跳过应用 / 桥会拒绝的 id（含 `..` 子串、含 `.tmp-` / `.bak-` 子串、以 `.tmp` / `.bak` 结尾）。Stage-1 `chats/` 解析与 `PeerMeta` 不变，`peerSessions.ts` 仅新增 `frozenHeaderPresetOf`。
- **契约登记**：`docs/DATA-CONTRACT.md` 新增 §10.2（`chat-sessions/` 信封；§2.3 追加沿用错误码的 Stage-2 说明）、`docs/DATA-CONTRACT-v2.md` 新增 §2.1（对时间线「无设备命名空间」规则的刻意、范围受限例外：仅聊天投影，无任何可合并日程数据）与 §11 例外清单追加；行为见 `docs/CHAT-SYNC.md` Stage 2 节。

**B. 模块与暂存 / 排空 / 清理流程（全部待 Lead 提交，hash TBD）**

| 模块 id | 路径与规模 | 职责 |
| --- | --- | --- |
| `mod-plugin-peer-tablet-contract` | `packages/dsh-dots/src/chats/peerTabletSessions.ts`（新 378 行）、`src/chats/peerSessions.ts`（+25 additive `frozenHeaderPresetOf`）、`dist/chats/peerTabletSessions.js`（新）、`dist/chats/peerSessions.js`、`test/peer-tablet-contract.test.mjs`（新 15 tests） | 新信封路径 / id / meta 严格键集与键序 / owner·path·header 一致性 / preset 门 / hash·count |
| `mod-plugin-peer-export` | `packages/dsh-dots/src/chats/peerExport.ts`（新约 211 行）、`src/index.ts`（+9 embedded-only `apply` 钩子）、`dist/chats/peerExport.js`（新）、`dist/index.js`、`test/peer-export.test.mjs`（新 11 tests，PE-1..PE-11） | 只读扫描 `$DSH_HOME/sessions`，用既有投影写 `<DSH_HOME>/peer-export/`；无 git / 无仓库写；`apply`（env 门控）与 `peerList` 触发 |
| `mod-plugin-peer-read-tablet` | `packages/dsh-dots/src/chats/peerRead.ts`（+357/−58）、`src/rpc.ts`（+23/−6）、`dist/chats/peerRead.js`、`dist/rpc.js`、`test/peer-read.test.mjs`（additive retarget）、新 `test/peer-read-tablet.test.mjs`、新 `test/peer-roundtrip.test.mjs` | PC 模式只读工作副本 `chat-sessions/`（根解析、列表、详情 `ownerDeviceId`、`collision:true`、无写 / 无 git / 无 controller import） |
| `mod-plugin-peer-page-stage2` | `packages/dsh-dots/src/client.js`（+53/−12）、`dist/client.js`、`locale/{zh,en}.json`（各 +3，138→141 键）、`test/client-peer-page.test.mjs`、`test/locale.test.mjs` | owner 标签 `电脑端` / `平板端`、冲突徽标、按来源 key、平板读取带 `ownerDeviceId`；无 composer / 定时器 / 新 slot；`settings.section` 仍恰好一个 |
| `mod-app-peer-publish` | 新 `apps/arkui-schedule/entry/src/main/ets/model/peerPublish.ts`（471 行）、`model/syncUploadScope.ts`（+75/−13）、`rawfile/git/git-bridge.js`（+703/−7）、`services/GitSyncService.ets`（+30/−1）、新 `tools/test/peerPublish.test.mjs`（926 行）、新 `tools/test/peerRoundtrip.test.mjs`（448 行）、`tools/test/fastForwardWorktree.test.mjs`（+11/−5 additive retarget） | 排空暂存 → `chat-sessions/<ownDeviceId>/...`、冲突不写保留暂存、清理、上传白名单第 4 窄例外与桥精确 protect / addCommit |
| `mod-app-version-1000026` | `apps/arkui-schedule/AppScope/app.json5`（+1/−1；第 5 行 `versionCode` 1000025→1000026） | 本批 HAP / 装机版本号 |
| `mod-b68-docs` | 本文件 §15.50、`docs/CHAT-SYNC.md` Stage 2、`docs/DATA-CONTRACT.md` §1/§2.3 注/§10.2、`docs/DATA-CONTRACT-v2.md` §2/§2.1/§11、`docs/MODULES.md` §1 六行/§7.54、`docs/CHAT-APP.md` 交叉引用 | 文档登记（待 Lead 提交，hash TBD） |

- **插件暂存**：内嵌宿主 `apply`（env `DSH_OHOS_APP_REPO_DIR` 非空才启用；fire-and-forget；不新增 timer / effect）与内嵌宿主每次 `peerList` RPC 触发；RPC 侧错误吞掉、不打断页面；PC 宿主无这些 env，**惰性**。
- **应用排空**：在既有 `v2Git('alignWorktree')` 内——fetch / ff / align 之后、union / status / addCommit 之前；桥新增 ops `peerPublish` / `peerPublishCleanup`；应用校验 `staged.json` 严格契约、`sha256` 对 `session.jsonl` 字节、`agentPreset ∈ {chat,dots}`；原子写最终 `meta.json` + `session.jsonl`；`meta` 缺 / 不完整目标被修复；**发布只经应用既有同步触发**（无新调度）。
- **清理**：只在**成功 `push` 之后**执行；仅当目标字节等于已提交记录、blob 存在于 HEAD 才删暂存；push 失败 / 冲突保留暂存；空暂存目录无害（P3-4）。
- **冲突**：应用发布前若同 id 已存在于 `chats/` 或其他设备命名空间则**不写**、保留暂存并本地报告冲突（best-effort，仓库可能陈旧）；显示侧同 id 跨来源两行并标 `collision:true`，**绝不合并**。**无 lease / 无所有权转移 / 无续接**；对端会话永不成为本机会话。

**C. 读路径与页面（PC 侧 + 平板）**

- **根解析**：非空（trim 后）`DSH_OHOS_APP_REPO_DIR` → 内嵌模式（Stage-1 行为；非法 → `E_NO_PEER_REPO`，不回落本机）；缺失 / 空 → PC 模式只读解析插件 v2 工作副本：`DSH_DOTS_REPO_ROOT` > 已弃用 `DSH_DOTS_APP_FILES_DIR` > `<DSH_HOME>/dots/repos/<repoHash>/git-repo`（`repoUrl` 只读来自 `<DSH_HOME>/dots/settings.json`）；读路径无 mkdir / 探测 / 写 / git；缺失 → `E_NO_PEER_REPO`，`details.reason='pc-repo-unavailable'`。
- **列表**：内嵌模式不变（仅折叠 `chats/index.jsonl`，不扫 `chat-sessions`；索引缺失 → 空）；PC 模式先 `chats/` 行（折叠序）再平板行（按 `ownerDeviceId`、`sessionId` 排序）；行 `{id,title,preset,owner:'pc'|'tablet',ownerDeviceId?,messageCount,updatedAt}`；平板行带 `ownerDeviceId`；`collision:true` 只在冲突时出现，否则省略；畸形记录列表跳过、详情 typed 错误；符号链接与大小守卫。
- **详情 `readPeerSession(id, ownerDeviceId?)`**：省略 → `chats/` 路径（隐藏语义；`E_NOT_FOUND`）；提供则须通过 `isSafeOwnerDeviceId`，否则 `E_VALIDATION`（`peer-session-owner-invalid`）；读 `chat-sessions/`，返回 `owner:'tablet'` + `ownerDeviceId`；错误 `E_NOT_FOUND` / `E_PEER_BAD_RECORD`；`chat-sessions/` 无索引 / 隐藏语义；无会话控制器 import。
- **客户端页**：owner 标签 `电脑端` / `平板端`、冲突徽标、按来源 key 的行；平板读取发 `{id, ownerDeviceId}`、PC 读取发 `{id}`；无 composer / 输入框 / 定时器 / 新 slot；`settings.section` 仍恰好一个；新增 3 个 locale 键 `peer.owner.tablet`、`peer.collision`、`peer.continueOnTablet`（zh / en 138→141 键）。页脚沿用 `显示本机上次同步到的内容，不是实时。`
- **延迟预算**：PC 周期（~5 分钟）+ 应用触发 + 页面刷新；既有同步周期不变，不新增传输；页面无推送、仅挂载 / 手动刷新。

**D. 应用发布 / 桥白名单与接受的限制**

- `syncUploadScope.ts` 放行 `chat-sessions/<deviceId>/<sessionId>/{meta.json,session.jsonl}` 作为**第 4 个窄例外**（始终随周期；归一化别名仍不可上传；字面量优先覆盖既有例外）：只允许**自己的 deviceId**。
- `git-bridge.js` 的 `protectPathsFromJson(raw, deviceId)` 与 `addCommit` 精确接受 `chat-sessions/<config.deviceId>/<sessionId>/(meta\.json|session\.jsonl)`；**拒绝**跨设备、额外文件、`.tmp-` / `.bak-`、`..`、反斜杠、绝对路径、盘符、`chats/**`、`chat-prompts/**`、`chat-declarations/**`、`devices/**`；应用侧与桥侧谓词有对拍测试。
- `GitSyncService.ets`：`configure` 给桥盖上传 deviceId；`v2DirtyPaths` 刷新；`v2Git` 在 alignWorktree 之后调 `peerPublish`、成功 push 之后调 `peerPublishCleanup`。`.ets` 已由 Rule-9 构建验证（见 G）。
- **未受影响的命名空间**：PC `chats/**` / `chat-prompts/**` / `chat-acks/**` / `chat-declarations/**` 与时间线 / `devices/**` 语义及写者不变。
- **已接受的限制（P3，不修）**：P3-1 `meta.json` 读取无大小上限（只 cap `session.jsonl` 与索引）；P3-3 `apply` / `peerList` 两个暂存触发无 single-flight 且每会话固定 `.tmp` 名（并发可能重复 IO / 最后写覆盖；投影与 sha 相同，`updatedAt` 已改 mtime 后一致）；P3-4 清理只挂在成功 push、无独立清理周期，空暂存目录保留并被后续报 incomplete；mtime 是内容代理（仅元数据 mtime 变化会产生一次 meta-only 重发布；同一 mtime tick 内内容变化不更新 `updatedAt` 但 sha / `messageCount` 仍触发重发布）；若 `info.mtime` 非有限值 `buildChatExport` 回退墙钟（当前 `stat.mtimeMs` 来源不可达）。
- **既有测试 retarget**：`fastForwardWorktree.test.mjs`（FF-05 / FF-10 / FF-14）与插件 `peer-read` / `client-peer-page` / `locale` 等为 additive retarget；**未删除或放宽任何断言**（超出命名 additive retarget 范围之外无弱化）。

**E. 独立只读评审（均继承路由；均未改产品文件）**

- 首轮 `review-b68 → inherit(dsh-opencode-go/deepseek-v4.1-flash/high)`：`.tmp/b68/review/REVIEW.md`，**PASS-WITH-NOTES**，无 P0 / P1。P2-1：暂存清理丢失唯一幂等记忆，后续导出给所有已发布记录写新 `updatedAt`（meta-only 重发布抖动）；P3-1：`meta.json` 读无上限；P3-2：应用暂存 id 谓词比发布 / 上传谓词宽；P3-3：无 single-flight / 固定 `.tmp` 名；P3-4：清理只挂成功 push / 空暂存目录残留。
- 增量 `review-b68-fix → inherit(dsh-opencode-go/deepseek-v4.1-flash/high)`：`.tmp/b68/review/DELTA-REVIEW.md`，**PASS** —— **P2-1 CLOSED**（`updatedAt` = 源 mtime；清理暂存 + 重导逐字节相同；内容变化仍传播；注入时钟仍生效）、**P3-2 CLOSED**（谓词对齐），无新 P0 / P1 / P2；残留 **P3-1 / P3-3 / P3-4 接受不修** + 新 P3 注（mtime 内容代理；非有限 mtime 回退墙钟不可达）。评审自跑契约 + 导出 **26/26**。

**F. 测试 red → green 与门（数字来自留存捕获）**

- **契约 + 导出**：红为 import-level（新增 dist 模块前缺文件，**0 tests**）→ 绿 **24 tests = 15 contract + 9 export**；PE-10 / PE-11 落盘后导出测试 **11**，最终 contract + export **26/26**；fix-lane 红 **9/11 pass / 2 fail = PE-10, PE-11** → 绿 **26/26**（`.tmp/b68/{contract-export,fix-idempotence}/`）。
- **读 / 页车道**：红 **41 tests / 26 pass / 15 fail** → 绿 **41/41**；插件全量 **1435 / 1430 pass / 0 fail / 5 skipped**（`.tmp/b68/read-page/`）。
- **App 车道**：`peerPublish.test.mjs` **23/23**；`peerRoundtrip.test.mjs` 初态 4 pass / 1 skip（RT-03 待读侧）→ 读 + 修复后 **5/5**；受影响既有测试 **103/103**；app 全量 **4160 / 4159 pass / 1 skip** → RT-03 env 修复后 **4160 / 4160 pass / 0 skip**（`.tmp/b68/app-publish/`）。
- **Fix 车道**：插件全量 **1437 tests / 1432 pass / 0 fail / 5 skipped**（TGR-04 通过）。
- **最终门（`.tmp/b68/gates/`）**：

| 门 | 结果 |
| --- | --- |
| 插件构建 | exit 0；重建 `dist` 无变化；fix-lane 重建 SHA 快照仅 `dist/chats/peerExport.js` 变化；最终构建无漂移 |
| 插件全量 | 首跑 **1435 / 1429 pass / 1 fail / 5 skipped**——唯一失败 `TGR-04 startPeriodic...`（`test/v2-trigger-stamp.test.mjs`，150 ms 计时窗口断言；全量负载下的既有计时 flake，隔离单跑 11/11 两次通过、fix-lane 全量通过）；干净重跑 **1435 / 1430 pass / 0 fail / 5 skipped** |
| App `tsc` | exit 0 |
| App 全量 | **4160 tests / 582 suites / 4160 pass / 0 fail / 0 skipped**；`OH3` + `OH3b` 通过（最终树在 RT-03 env 修复后测得；`peerExport` 的 `updatedAt` 改动发生在最终插件闸门重跑之前） |
| `validate-app` | **8/8**（JSON5/JSON 72、相对 import 767、main 静态导入 1035、页面 12、rawfile/git 2） |
| overlay | `applied=false` / `orphans=0`；fixture 残留为空 |

**G. 载荷刷新 / Rule-9 构建 / 签名（`.tmp/b68/{payload,build}/`）**

- **版本模块** `mod-app-version-1000026`：`apps/arkui-schedule/AppScope/app.json5` 第 5 行 `versionCode` 1000025→1000026。
- **载荷**：旧 **99,783,814 B / 19,985 members / sha `ef3e7dc11a0e88a42399b23817f902ec9dbc1552848c4a3914dc9ade9db3254a`** → 新 **99,794,516 B / 19,987 members / sha `66079f7108ac003093f0315fd392b323b5a0326d0f942d952cdd4fc0c048f90f`**；`dsh.version` = `66079f7108ac003093f0315fd392b323b5a0326d0f942d952cdd4fc0c048f90f 19987 353659280 2026-12-16T12:15:12.785Z`。
- **tar 对旧归档**：added 2（`dist/chats/peerExport.js`、`dist/chats/peerTabletSessions.js`）、changed 7（`dist/chats/peerRead.js`、`peerSessions.js`、`dist/client.js`、`dist/index.js`、`dist/rpc.js`、`locale/en.json`、`locale/zh.json`）、removed 0，全部在 `dsh/node_modules/dsh-dots/` 内；stage `cordis.patch.yml` 保留（`allowLocalRepo: true`）；`verify-embedded-payload` exit 0（dots compared **92**、missing 0、different 0、`declaredMatches` true、`ok` true）；payload 文件已 gitignore（无 tracked 变化）。
- **Rule-9 构建**：日志 `apps/arkui-schedule/.build-logs/build-20261216-202429.log`，**111,711 B**，mtime `2026-12-16 20:29:28.467`；`Finished :entry:default@CompileArkTS... after 2 min 14 s 12 ms`；`UP-TO-DATE :entry:default@CompileArkTS` 计数 **0**（= EXECUTED）；`BUILD SUCCESSFUL in 4 min 37 s 203 ms`；`42 tasks in total: 32 executed, 10 up-to-date`；`ERROR` 计数 **0**。控制台：`Payload: dsh.tar.gz sha256 对账通过`、覆盖层 `覆盖 4 个、新建 12 个`、`applied=false`、`✓ 产物验收通过`；包装器 exit 0；单独 `verify-hap` exit 0；overlay 最终 `applied=false` / `orphans=0`。
- **未签名 HAP**：**152,466,853 B** / **47 条目** / sha256 `0aeb823ad0ba32e6aabc898997820e0b1f21328dffab525705d11934d2086107` / mtime `2026-12-16 20:28:42.513` / `versionCode=1000026` / 载荷 `66079f71…`。
- **签名（v1 legacy，仅复现；口令从不打印、捕获无口令）**：attempt 1 exit 1，逐字 `[sign-hap] 密码无法打开 keystore：检查 -StorePass / signing/pass.txt（不要打印密码）`；attempt 2 exit 0，`Sign Hap success!` / `verify permission sign success.` / `verify-app success`；泄露 v1 key 警告逐字保留；只读泄露扫描 **42 文件 / 0 命中**。
- **已签名 HAP**：**152,545,503 B** / **48 条目** / sha256 `116848d2ae11bde5e069125927a162dfd46da477eb713ddc3c9e4859dba757b9` / mtime `2026-12-16 20:30:47.528` / `versionCode=1000026`；**未复制到 `dist-harmony`**。

**H. 真机安装 / 冒烟 / 设备观察（`.tmp/b68/device/`）**

- **Preflight**：平板 `192.168.1.6:33023` 可达（`hdc tconn` OK）、亮屏解锁、电量 **87%**（`chargingStatus:0`）、原装 vc1000025。
- **安装**：唯一一次 `hdc -t 192.168.1.6:33023 install -r <signed>`，exit 0，`msg:install bundle successfully.` / `AppMod finish`；应用字段 `versionCode` **1000025→1000026**、`updateTime` **1797418047941→1797424635158**、`installTime` 1794720327159 与 `firstInstallTime` 1794719972407 不变。
- **数据保全**：`timeline` 20 文件 manifest sha 相同（文件 sha `1e4ed160…182fa`）；探针 `top.fellow99.dsh.DshDesktopArk` 的 `bm dump` 逐字节相同（`b8b54c91…39959`）；`chats` **7** / `chat-prompts` **10** 不变。
- **冒烟（vc1000026）**：`aa start` → `start ability successfully.`；首页短暂 `本机 DSH 准备中：正在解包载荷` → `本机 DSH 已就绪`；`云端对话 → 本地 DSH → 打开侧边栏 → 电脑端会话` 列出同一 **3** 条 PC 会话：`测试 电脑端 · Dots · 共 2 条消息 · 更新于 12-12 09:51`、`b59复测 电脑端 · Dots · 共 15 条消息 · 更新于 12-12 11:56`、`测试 电脑端 · Chat · 共 4 条消息 · 更新于 12-12 09:51`；页脚 `显示本机上次同步到的内容，不是实时。`；打开 `b59复测` 转录：**94 节点 / 0 可编辑·输入节点 / 0 `发送` 节点**（按钮仅 `返回` / `打开侧边栏` / 空系统按钮）；只读；返回 Home。未发送消息、未创建会话、未打开 provider / API 页。
- **设备观察**：`<filesDir>/git-repo/chat-sessions/` 在同步等待后、重开对端页后、最终三次检查均为 **ABSENT**；`<filesDir>/dsh-home/peer-export/` **ABSENT**；零暂存 / 零发布记录；`dsh-home/sessions` shell **`Permission denied`**（内容不可观察）。
- **结论**：内嵌宿主加载了新载荷、提供对端页、暂存钩子运行后产出零记录；**真实平板本地 chat/dots 会话 → PC 可见：`unverified`** —— 缺少一个可发布的平板本地 chat/dots 会话（provider 已配置 + 真实用户回合产生冻结 chat/dots header 的会话）；未观察到、未注入合成会话；PC 侧对真实平板记录的实时读取同样 `unverified`（仅 fixture 往返测试证明）。

**I. `unverified` 清单 / 下一步**

- **真实平板本地 chat/dots 会话 → PC 可见：`unverified`**——当前真机无已配置 provider 产生的真实可发布会话；`chat-sessions/` 与 `peer-export/` 均为空。下一步（用户动作）：配置 provider / API Key，创建真实 chat / dots 本地 DSH 会话并发起一轮；触发平板同步，确认 `chat-sessions/<tabletDeviceId>/<sessionId>/{meta.json,session.jsonl}` 已提交推送；PC 拉取后确认对端页出现平板行 / 转录只读、且 PC 侧 `chats/**` 与 `$DSH_HOME/sessions` 未被写入。
- **PC 侧对真实平板记录的实时读取**：`unverified`（fixture 往返证明通过，真实设备记录未观测）。
- **`dsh-home/sessions` 内容与零写入证明**：shell `Permission denied`，不可直接枚举 ⇒ `unverified`（仅由空暂存区 / 空 `chat-sessions/` 推断）。
- **真机新文案 / 冲突标**：平板行、`平板端` 标签、冲突徽标、`peer.owner.tablet` 等尚未在设备出现（本批设备观察无平板本地记录）。
- **接受的 P3**：`meta.json` 大小上限、single-flight、清理时机 / 空暂存目录、mtime 代理与不可达的非有限 mtime 回退均未修（见 D）。
- 文档改动不参与构建 / 测试 / 设备门禁；`validate-app` 只校验工程事实、不校验本文数字。

**J. 披露 / 同意决定（Lead 决定，记录在案）**

- **默认发布 ON**：平板**自己的** `chat` / `dots` 会话默认发布（与 PC 自动导出同一原则）；本批**不新增**应用内 opt-in 开关 / UI。仅 `chat` / `dots`；`standard` 与未知 preset 永不发布。
- **明文披露**：共享仓库中的转录是**永久明文**（即使 `git revert` 也删不掉 Git 历史中的 blob）；既有 `docs/CHAT-SYNC.md` 的明文 / 历史披露同样适用于 `chat-sessions/`。原始 `session.v4.jsonl.zstd` 永不进仓库，凭据 / 绝对路径不进信封；投影只是只读视图，永不导入会话存储。

**K. 回滚 / 提交状态 / 证据指针**

- **状态**：落盘时 HEAD `4ec0417`（== `origin/main`）；worktree 中本批 **31 条代码 / 测试路径** 未提交（20 modified + 11 untracked）；`git diff --cached` 为空；六个代码 / 版本模块与 `mod-b68-docs` **均待 Lead 提交（hash TBD）**；本批文档未 stage / commit / tag / push；未改 `项目理解.md`（Designer 维护）与任何 `.tmp`。
- **回滚**：
  - 代码 / 测试模块提交前 = 按 `docs/MODULES.md` §1 对应行删除新增文件 / 还原修改路径（`.ets` 回滚后须重新编译；插件模块回滚必须同批回滚 `dist`）；提交后按逆序 `git revert <hash>`：`mod-app-version-1000026`（重出 HAP）→ `mod-app-peer-publish`（`.ets` 重编 + 重出 HAP）→ `mod-plugin-peer-page-stage2` → `mod-plugin-peer-read-tablet` → `mod-plugin-peer-export` → `mod-plugin-peer-tablet-contract`。
  - `mod-b68-docs`：提交前删除 §15.50、`docs/CHAT-SYNC.md` Stage 2 节、`docs/MODULES.md` §1 六行 / §7.54、两份 DATA-CONTRACT 增量并还原 `docs/CHAT-APP.md` 交叉引用；提交后 `git revert <hash>`（纯文档）。
- **证据指针**（`.tmp` 为 git-ignored）：`.tmp/b68/{contract-export,read-page,app-publish,fix-idempotence,gates,review,payload,build,device}/`（含 `review/{REVIEW,DELTA-REVIEW}.md`、`device/REPORT.md`）；构建日志 `apps/arkui-schedule/.build-logs/build-20261216-202429.log`；设计参考 `.tmp/b65/PEER-VISIBILITY-PLAN.md`。`项目理解.md` 由 Designer 维护，本批未改。

### 15.51 b69 批次：合并 dots 与云端会话为单一「本地 DSH」入口 + Dots 作为内嵌宿主的会话模式（2026-12-16；append-only）

> 编号说明：§15.50 已是本文件最后一个小节，本节取下一个空号 **§15.51**，不重编、不改写 §15.1–§15.50。本批（b69）把应用左轨的 `dots` 与 `云端对话` 两节合并为一节 `本地 DSH`，两个旧面板合并为单一 `LocalDshPane`；Dots 不再是 app 级入口，而是内嵌宿主里的会话模式（`dots` 预设，显示名 `Dots 模式`），`chat` 预设显示名 `官方对话`。落盘时 HEAD `f875876`（== `origin/main`）；b69 的 **45 条代码 / 测试路径**在 worktree 未提交（40 modified + 2 deleted + 3 untracked；`git diff --cached` 为空）；四个模块（`mod-plugin-dots-mode` / `mod-app-entry-merge` / `mod-app-version-1000027` / `mod-b69-docs`）**均待 Lead 提交（hash TBD）**；本节只改授权文档（本节 + `docs/MODULES.md` §1 四行 / §7.55 + `docs/CHAT-APP.md` 活动入口与 UI 段 / §10 + `docs/UI-DESIGN.md` §12 追加覆盖），未 stage / commit / tag / push；未改任何代码、测试、`项目理解.md` 或 `.tmp`。真机已构建 / 签名 / 安装 / 冒烟到 vc1000027；**宿主 dots 行尾标记 `✦` 与会话 header `Dots 模式` pill 在真机上仍 `unverified`**（见 I）。

**A. 用户方向、Lead 决定（设计依据 `.tmp/b69/ENTRY-MERGE-DESIGN.md`）**

1. `官方对话` = 既有 `chat` preset（可同步的纯对话）；内建 `标准模式` 继续可见，不隐藏。
2. 保留单一合并面板 `LocalDshPane`（启动器 + 只读 `同步会话（只读）` 合并列表 + 带模式选择的 `新建电脑端会话`），不做直接打开（Android 没有内嵌宿主；声明流也需要该面板）。
3. 预设显示名：`Chat`→`官方对话`、`Dots`→`Dots 模式`；对端页标题 / 标签 `同步会话`；preset id `chat` / `dots` 不变。
4. 强调色用业务蓝 token（宿主 `--dsw-alias-state-business-primary` / `--dsw-alias-state-business-tertiary`；app `$r('app.color.brand')` on `$r('app.color.brand_soft')`），不用琥珀警告色。
5. 侧栏行标记为紧凑 `✦`（可访问名 / title `Dots 模式`）、header pill `Dots 模式`、对端列表行徽章 `官方对话` / `Dots 模式`。
6. 文案绝不暗示创建后可切模式：模式只在创建时选；宿主在首轮后拒绝换 preset。
7. 插件只新增上游**已声明**的槽位、不补上游；不改 schema / 事件 / preset id / 仓库；回滚是纯 UI；会话保留冻结 preset；数据边界不变。

**B. App 外壳合并（`mod-app-entry-merge`）**

- **左轨**：`ShellRail.ets`（+21/−28）改为 3 个 section，固定顺序 `本地 DSH`（id `localDsh`, `✦`）/ `日程` / `远程 DSH`；默认与返回目标 `localDsh`；旧 id `dots` / `cloudChat` 归一为默认；设置齿轮不变，`SHELL_SECTION_DOTS` / `SHELL_SECTION_CLOUD_CHAT` 常量删除。设备观测：`✦ 本地 DSH`（默认）、`▤ 日程`、`◈ 远程 DSH`、`⚙ 设置`。
- **Home**：`Home.ets`（+36/−39）装配唯一 `LocalDshPane`；默认 / back 为 `localDsh`；两条既有协调器读回钩子与 `onPageShow` 推进同一个 `localDshRefreshTick`；无新定时器、无新路由。
- **单一合并面板**：新 `pages/panes/LocalDshPane.ets`——标题 `本地 DSH`；唯一 `打开本地 DSH` 启动器（同一门控 `getFeatures().embeddedHost && embeddedHostPageRoute().length > 0`；路由只经平台钩子取，不传 preset 参数；状态行 `本机 DSH 已就绪` / 准备中文案来自 `embeddedHost.statusLine`）；唯一 `同步会话（只读）` 列表（`chatStore.listChats()`，不再按分段过滤；两种预设；`sortChats(entries, 'updated')` + `groupChatsByTime` 时间分组；徽章 `官方对话` 中性 `$r('app.color.text_secondary')` / `$r('app.color.control_fill')`，`Dots 模式` 品牌 `$r('app.color.brand')` / `$r('app.color.brand_soft')`；行 push `pages/ChatDetail` 只传 `{id}`）；唯一 `新建电脑端会话` 打开既有 `ChatCreateSheet`；保留 `dots 权限（只读）：…`、禁用 `发指令（…）` 与 `同步会话只读查看，暂不能发指令。`；无新定时器 / 路由；加载 / 空 / 错误 / 列表四态与空态 `showAction: false` 沿用旧面板口径。
- **复制与显示名**：`components/ChatCreateSheet.ets`（+8/−8）标题 `新建电脑端会话`，选项 `官方对话` / `Dots 模式`，`declaredKind` 与提交流不变（`cloud`→`DECLARED_KIND_CHAT`、`dots`→`DECLARED_KIND_DOTS`）；`model/chatConversation.ts`（+5/−5）`KIND_LABEL_CLOUD='官方对话'` / `KIND_LABEL_DOTS='Dots 模式'`，`ChatDetail` 副标题由 `subtitleOf` 使用；`pages/Chats.ets`（+18/−17）分段改 `官方对话` / `Dots 模式`、按钮 `新建电脑端会话`、空态标题 / 详情改用模式名（`还没有官方对话` / `还没有 Dots 模式`），旧 `纯云端对话` / `dots 对话` / `新建云端对话` 用户可见文案已不存在；页面标题仍 `云端对话`（残留，见 J）。
- **删除**：`pages/panes/DotsPane.ets`（628 行）与 `pages/panes/CloudChatPane.ets`（465 行）删除；中文原因：合并为单一 `LocalDshPane`，旧面板无代码引用；保留原只读目标授权事实行与新建声明流，删除两份旧面板避免双实现 / 旧分段残留。
- **保留 / 未触及**：只读目标事实（`dots 权限（只读）`、禁用 `发指令`、`同步会话只读查看，暂不能发指令。`）与新建声明流保留在合并面板；`ChatDetail.ets` / `LocalHost.ets` / `LocalProvider.ets` / `SettingsApi.ets` / 两份 `main_pages.json` 未触及；chat / dots 同步、对端只读页、远程控制、声明 / prompts / acks、日程不变；会话保留冻结 preset；纯 UI 回滚。
- **新测试**：`tools/test/localDshPane.test.mjs`（9 例）；20 份 app 测试 retarget（清单见 F）。

**C. 插件：Dots 作为内嵌宿主的会话模式（`mod-plugin-dots-mode`）**

- **预设显示名**：`packages/dsh-dots/cordis.patch.yml` 仅 +2/−2——第 32 行 `name: Chat`→`官方对话`、第 106 行 `name: Dots`→`Dots 模式`；preset id `chat` / `dots`、plugins / prompts / tools / persona / compaction 不变。内建 `标准模式` 不隐藏。
- **槽位注册**：`src/client.js`（+129/−12；`dist/client.js` 同量重建）只新增两个 list 条目注册（显式注册 3→5）：`sidebar.session.row.trailing`（id `dots-mode-row-mark`, order 40）与会话 `conversation.session.header.actions`（id `dots-mode-header-pill`, order 20）；既有 `main`、`sidebar.panellist`、唯一 `settings.section` 保留；`inject` 仍 `['slots','locale']`，不新增 Cordis 服务。组件使用标准 `useSessions` prop，读 `projectionValues.agentPreset`，仅 `dots` 渲染（其它 / 缺失 fail-safe 返回 `null`）；行尾 `✦` 为 `role="img"`，`aria-label` / `title` = `Dots 模式`；header pill 文本 `Dots 模式`。
- **对端页**：标题 `同步会话` / `Sync sessions`；列表行与读视图按有效 preset 显示徽章 `官方对话` / `Dots 模式`（读侧取 `peer.mode.*`；`peer.preset.*` 保留为未用旧键）；只读 / 无 composer / 冲突 / owner / 来源 key 语义不变。
- **强调色**：宿主新样式只用业务蓝 token `--dsw-alias-state-business-primary` / `--dsw-alias-state-business-tertiary`（浅 / 深色由宿主主题定义，无硬编码色值）；app 侧 `Dots 模式` 徽章 `$r('app.color.brand')` on `$r('app.color.brand_soft')`，`官方对话` 用中性 `$r('app.color.text_secondary')` / `$r('app.color.control_fill')`。
- **locale**：`locale/zh.json` / `locale/en.json` 各 +5/−3，键数 141→143；`peer.title`=`同步会话` / `Sync sessions`；`peer.preset.chat`=`官方对话`、`peer.preset.dots`=`Dots 模式`；新增 `peer.mode.official` / `peer.mode.dots`（同标签）；zh / en 键集合严格一致。
- **上游限制**：内嵌宿主 Web UI 是上游 rc.3；插件只新增已声明槽位 `sidebar.session.row.trailing` 与 `conversation.session.header.actions`（组件拿标准 `useSessions` prop；读 `projectionValues.agentPreset`；只对 `dots` 渲染，缺失 fail-safe 返回 `null`）以及对端页改动。上游原生侧栏行 DOM / 字号 / 时间 / 标题、会话 header 布局 / 动作几何、转录 / composer / Markdown、hero chip 布局、内建预设名 / 隐藏内建、URL 路由，插件都改不了；预设选择是仅创建时（宿主首轮后拒绝换）；没有 preset / session URL 路由，应用无法预选模式；原生行上的模式标记在 hover / focus / 菜单打开时隐藏。

**D. 模块、暂存与数据边界（全部待 Lead 提交，hash TBD）**

| 模块 id | 路径与规模 | 职责 |
| --- | --- | --- |
| `mod-plugin-dots-mode` | `packages/dsh-dots/cordis.patch.yml`（+2/−2）、`src/client.js`（+129/−12）、`dist/client.js`（同量重建）、`locale/{zh,en}.json`（各 +5/−3）、新 `test/client-dots-mode.test.mjs`（7 例）、9 份既有测试 additive retarget（见 F） | 预设显示名、两个声明槽位、行标记 / header pill、对端页标题 / 模式徽章、业务蓝 token、locale 141→143 |
| `mod-app-entry-merge` | 新 `apps/arkui-schedule/entry/src/main/ets/pages/panes/LocalDshPane.ets`；`components/shell/ShellRail.ets`（+21/−28）、`pages/Home.ets`（+36/−39）、`components/ChatCreateSheet.ets`（+8/−8）、`model/chatConversation.ts`（+5/−5）、`pages/Chats.ets`（+18/−17）；删除 `pages/panes/DotsPane.ets`（628 行）/ `CloudChatPane.ets`（465 行）；新 `tools/test/localDshPane.test.mjs`（9 例）、20 份测试 retarget（见 F） | 左轨 4→3 节、单一合并面板、列表 / 新建 / 文案合并、保留只读目标授权行与声明流 |
| `mod-app-version-1000027` | `apps/arkui-schedule/AppScope/app.json5`（+1/−1；第 5 行 `versionCode` 1000026→1000027） | 本批 HAP / 装机版本号 |
| `mod-b69-docs` | 本文件 §15.51；`docs/MODULES.md` §1 四行 / §7.55；`docs/CHAT-APP.md` 活动入口 / UI 段 + §10；`docs/UI-DESIGN.md` §12 追加覆盖 | 文档登记（待 Lead 提交，hash TBD） |

- **仅改** `packages/dsh-dots/{src,dist,locale,cordis.patch.yml,test}` 与 `apps/arkui-schedule/{entry/src/main/ets,tools/test,AppScope/app.json5}`；上游 `UP/` 未改；无 schema / 事件 / preset id / 仓库路径 / 存量状态变化；无新设置 section；无新路由 / 定时器。
- **会话保留冻结 `agentPreset`**（`dots` 仍 `dots`）；预设只改显示 `name`，不改 id 或会话 header；声明 / 已发布行 / 对端缓存 / 时间线 / ack·prompt 账本照旧读取。`section` id 只在内存；回滚是 UI-only，不做数据迁移。
- `mod-b69-docs` 不参与构建 / 测试 / 设备门禁；`项目理解.md` 由 Designer 维护，本批未改。

**E. 独立只读评审（均继承路由；均未改产品文件）**

- 首轮 `review-b69 → inherit(dsh-opencode-go/deepseek-v4.1-flash/high)`：`.tmp/b69/review/REVIEW.md`，**PASS-WITH-NOTES**，无 P0 / P1。P2-1（部署）：payload stage 自带的 `cordis.patch.yml` 默认保留，须在载荷刷新时把两行显示名合并进去，否则宿主原生 chip / roster / header 仍是旧名；**已在载荷刷新时合并且 `verify-embedded-payload` exit 0**（见 G）。P2-2（文案）：未改的 `pages/Chats.ets` 与已改名的共享 `ChatCreateSheet` 不一致（`纯云端对话` / `dots 对话` vs `官方对话` / `Dots 模式`）；**已在本批 `fix-b69-copy` 关闭**（见 F）。
- 增量 `review-b69-copy → inherit(dsh-opencode-go/deepseek-v4.1-flash/high)`：`.tmp/b69/review/DELTA-REVIEW.md`，**P2-2 CLOSED** —— 无新 P0 / P1 / P2；`Chats.ets` / `ChatCreateSheet` 与批准名称一致，旧字符串已从用户可见文案（及原始源文件）消失；retarget 守卫等价或更强，除已批准的合并 / 改名外未删除或放宽断言；评审自跑 59/59。
- 首轮评审自跑：插件定向 **42/42**、app 定向 **96/96**、`tsc` exit 0、`validate-app` **8/8**。
- 接受不修的 P3：改名后宿主原生中性预设标签也读 `Dots 模式`，业务蓝 pill 是视觉区分、不是新信息（设备 roster 已观察到）；两个旧协调器钩子推进同一 tick（最多多读一次本地列表，无害）；`peer.preset.*` 未用键保留 + `peer.empty` / `peer.emptyHint` / `peer.unavailable` / `peer.missing` / `peer.continueOnOwner` 残留 `电脑端` 文案；合并面板保留 `dots 权限（只读）` 措辞；`Chats.ets` 页面标题仍 `云端对话`；legacy fallback `pages/Index.ets` 仍 `纯云端对话` / `与 dots 对话` 标签（不在 b69 范围；legacy 页面不是入口，入口是外壳 Home）。

**F. 测试 red → green 与门（数字来自留存捕获）**

| 门 | 结果 |
| --- | --- |
| 插件全量 | `node --test "test/*.test.mjs"` → **1445 tests / 1440 pass / 0 fail / 5 skipped**（本次无 TGR-04 flake） |
| 插件定向 | 13 文件 **112/112**；首轮评审自跑 **42/42** |
| App RED → 合并后 | 源码合并后 **17** 个测试文件失败（旧面板 / 旧分段 / 旧标签）→ 合并后 **4169 tests / 584 suites / 4169 pass / 0 fail / 0 skipped**，`OH3` + `OH3b` 通过 |
| 文案修复 | 红探针 **8** 项检查失败（旧字符串 / 缺新标签与常量 / sheet 标题）→ 修复后 **0** 失败；新增 `CCP-08`；最终 App 全量 **4170 tests / 584 suites / 4170 pass / 0 fail / 0 skipped**；定向 **85/85**；增量评审 **59/59** |
| `dist` 新鲜度 | `dist/client.js` 与 `src/client.js` 逐字节一致（评审） |
| App `tsc` | exit 0 |
| `validate-app` | **8/8**（`.tmp/b69/copy-fix/validate-app.log`：JSON5/JSON **72**、相对 import **754**、main 静态 import **1017**、页面 **12**、rawfile/git **2** 个文件） |
| overlay | `applied=false` / `orphans=0` |

- **插件测试 retarget（additive）**：新 `test/client-dots-mode.test.mjs`（7 例）；既有 9 份：`client-peer-page` +60/−6、`locale` +19/−9、`client-single-section` +16/−9、`client-lean-inventory` +6/−2、`client-render` +10/−4、`client-remote-render` +15/−6、`lean-panel-guard` +18/−11、`rollback-ux` +5/−2、`sync-control-audit` +5/−4（3→5 注册数、新 id / order / locale 等按名替换或增强；未删除 / 放宽断言）。
- **App 测试 retarget**：新 `tools/test/localDshPane.test.mjs`（9 例）；20 份：`chatCreateCopy` +72/−42、`chatDeclarationUi` +82/−76、`chatDemoAlign` +16/−16、`chatHideWriteScope` +9/−5、`cloudCopyParity` +27/−25、`dotsPaneTarget` +6/−4、`embeddedHost` +24/−10、`embeddedPrepare` +6/−8、`emptyStateDoctrine` +68/−76、`homeEntries` +11/−9、`homeGlobalRefresh` +17/−25、`indexHeader` +90/−114、`instanceList` +3/−1、`modSettingsCloudNoConfig` +19/−16、`paneLayout` +109/−90、`redactionSurface` +3/−3、`remoteOutcome` +3/−1、`shellLayout` +129/−109、`structureGuards` +33/−31、`uiTokens` +64/−66（等价或更强的按名替换；报告计数的删除均为测试文案 retarget）。

**G. 载荷刷新 / Rule-9 构建 / 签名（`.tmp/b69/{payload,build}/`）**

- **版本模块**：`mod-app-version-1000027`：`apps/arkui-schedule/AppScope/app.json5` 第 5 行 `versionCode` 1000026→1000027。
- **载荷**：旧 **99,794,516 B / 19,987 members / sha `66079f7108ac003093f0315fd392b323b5a0326d0f942d952cdd4fc0c048f90f`** → 新 **99,796,120 B / 19,987 members / sha `9f51132cd84021405b6344df091cae0e2fc9482a0523e0c335b2f503c3c075af`**；`dsh.version` = `9f51132cd84021405b6344df091cae0e2fc9482a0523e0c335b2f503c3c075af 19987 353665418 2026-12-16T14:25:52.997Z`。
- **tar 对旧归档**：same 19,983；changed **4**，均为 `dsh/node_modules/dsh-dots/` 下 `cordis.patch.yml`、`dist/client.js`、`locale/en.json`、`locale/zh.json`；added 0 / removed 0。
- **P2-1 stage cordis 处置**：stage 的 `cordis.patch.yml` 刷新前 sha `d5a70d984c1ec8ae49e98fccf9f789ea24669fbb91ad90eff527bb87b807699c` / 8580 B → 合并两行显示名后 sha `d31f17f9e0a4837444ebba4440ed4b586ae48d2897b37fbd4d9ee0be65d46236` / 8595 B；stage diff 仅这两行 `name`；仓库 `cordis.patch.yml` sha `c11311795bb01e4fe42c11ebdd1eaa610d7f1d0809d4067cce04b2f8317bb5b3`；处置后 repo-vs-stage diff 仅剩 stage-only 的 `allowLocalRepo: true` 块。
- **载荷验证**：`verify-embedded-payload` exit 0（`declaredMatches` true、`memberCount` 19,987、dots compared **92**、missing 0、different 0、`expectedLocalDelta` = `dsh/node_modules/dsh-dots/cordis.patch.yml`、`ok` true）；payload 文件已 gitignore（无 tracked 变化）。
- **Rule-9 构建**：日志 `apps/arkui-schedule/.build-logs/build-20261216-222839.log`，**110,490 B**，mtime `2026-12-16 22:32:29.100`；`Finished :entry:default@CompileArkTS... after 1 min 29 s 227 ms`；`UP-TO-DATE` 计数 **0**（= EXECUTED）；`BUILD SUCCESSFUL in 3 min 34 s 353 ms`；`42 tasks in total: 32 executed, 10 up-to-date`；`ERROR` 计数 **0**。控制台：`Payload: dsh.tar.gz sha256 对账通过`、覆盖层 `覆盖 4 个、新建 12 个`、`applied=false`、`✓ 产物验收通过`；包装器 exit 0（无挂起）；单独 `verify-hap` exit 0；overlay 最终 `applied=false` / `orphans=0`。
- **未签名 HAP**：**152,417,608 B** / **47 条目** / sha256 `e1c5d52ca75cfa3b6a8538cea350ff52b7ce6ab061df0be3f118189db1d21f41` / mtime `2026-12-16 22:31:44.350` / `versionCode=1000027` / 载荷 `9f51132c…`。
- **签名（v1 legacy，仅复现；口令从不打印、捕获无口令）**：attempt 1 exit 1，逐字 `[sign-hap] 密码无法打开 keystore：检查 -StorePass / signing/pass.txt（不要打印密码）`；attempt 2 exit 0，`Sign Hap success!` / `verify permission sign success.` / `verify-app success`；泄露 v1 key 警告逐字保留；只读泄露扫描 **57 文件 / 0 命中**（payload 27 + build 30）。
- **已签名 HAP**：**152,497,899 B** / **48 条目** / sha256 `27336e01d65dcc54fa8bac3b1905aa44ae470d0d2aab8ccfe0e1234287fdb21b` / mtime `2026-12-16 22:33:58.462` / `versionCode=1000027`；**未复制到 `dist-harmony`**。

**H. 真机安装 / 冒烟 / 设备观察（`.tmp/b69/device/`）**

- **Preflight**：平板 `192.168.1.6:33023` 可达、亮屏解锁、电量 **57%**（`chargingStatus:0`）、原装 vc1000026。
- **安装**：唯一一次 `hdc -t 192.168.1.6:33023 install -r <signed>`，exit 0，`msg:install bundle successfully.` / `AppMod finish`；应用字段 `versionCode` **1000026→1000027**、`minCompatibleVersionCode` 1000026→1000027、`updateTime` **1797424635158→1797431913320**、`installTime` 1794720327159 与 `firstInstallTime` 1794719972407 不变。
- **数据保全**：timeline 20 文件 manifest sha 相同（文件 sha `1e4ed160…`）；探针 `top.fellow99.dsh.DshDesktopArk` 的 `bm dump` 逐字节相同（`b8b54c91…`）；`chats` **7** / `chat-prompts` **10**；`chat-sessions/` 与 `peer-export/` 安装前后均 ABSENT。
- **冒烟（vc1000027，只读）**：`aa start` → `start ability successfully.`；应用打开在 Home / `本地 DSH` 面板；左轨恰 3 个内容节 + 设置：`✦ 本地 DSH`（默认）、`▤ 日程`、`◈ 远程 DSH`、`⚙ 设置`，无 dots / 云端对话节；面板标题 `本地 DSH`，保留 `发指令（dots 还不能控制电脑上的远程 DSH）`、`同步会话只读查看，暂不能发指令。`、`dots 权限（只读）：…`；一个 `打开本地 DSH` + `本机 DSH 已就绪`，一个 `新建电脑端会话`，一个 `同步会话（只读）`（组 `7 天内`），3 行：`b59复测 · Dots 模式 · 2026-12-12 11:56 · 15 条消息`、`测试 · Dots 模式 · 2026-12-12 09:51 · 2 条消息`、`测试 · 官方对话 · 2026-12-12 09:51 · 4 条消息`；无旧分段 tab。
- **新建弹层 / 详情**：点 `新建电脑端会话` → 标题 `新建电脑端会话`、选项 `官方对话` / `Dots 模式`、`取消`（关闭后未创建声明）；`ChatDetail` 副标题 `b59复测` = `Dots 模式 · 可发消息 · 2026-12-12 11:56`、`测试`（4 条消息）= `官方对话 · 可发消息 · 2026-12-12 09:51`，内容渲染、无表格节点、返回可用。
- **内嵌宿主**：点 `打开本地 DSH` → 宿主新会话屏；侧栏 pinned 入口 `同步会话`（无 `电脑端会话`）；会话树只有 `workspace` / `新会话`；对端页标题 `同步会话`，3 行带 `Dots 模式` ×2 / `官方对话` ×1 徽章 + `电脑端` owner，页脚 `显示本机上次同步到的内容，不是实时。`；打开 `b59复测` 只读（`只读视图；继续对话请回到电脑端的 DSH。`），**95 节点 / 0 可编辑 / 0 `发送`**；返回列表；host hero chip 显示 `标准模式`，只读打开预设 roster → 6 项（含 `官方对话` 与 `Dots 模式` 及各自描述），未选择 / 未发送 / 未创建会话；未打开 provider / API 页、未读密钥。
- **最终不变式**：timeline 20 文件 manifest / 探针 sha / `chats` 7 / `chat-prompts` 10 / `chat-sessions` 与 `peer-export` ABSENT 均与安装前一致；应用停在 Home；`dsh-home/sessions` shell `Permission denied`（内容不可观察）。

**I. `unverified` 清单 / 下一步**

1. **宿主 dots 行尾标记 `✦` 与会话 header pill `Dots 模式`：`unverified`**——host 侧栏只有 `workspace` / `新会话`，无本地 dots 会话（provider 未配置）；未强行创建。对端页的模式徽章是本次观察到的 dots 区别（H）。
2. **`dsh-home/sessions` 内容 / 零写入证明：`unverified`**——shell `Permission denied`，不可直接枚举（仅由空暂存区 / 空 `chat-sessions/` 推断）。
3. **平板本机会话 → PC 发布 / 平板对端行 / `平板端` / 冲突：`unverified`**——无可发布的本地会话；`chat-sessions/` 与 `peer-export/` 均 ABSENT。
4. **预设选择后发送的持久化：`unverified`**——只读打开过 roster，未选择、未发送。
5. **排队中的 b68 e2e（本地回答 + 表格 + 发布 + PC 显示）**：仍卡在 provider 行 `未配置`（21:18–21:21 观察），且 PC DSH 自 18:21:12 起运行、早于 b68 插件 → `unverified-awaiting-restart`；不属 b69。

**J. 残留文案 / 已接受 P3（不阻塞）**

- 改名后宿主原生中性预设标签也读 `Dots 模式`，因此业务蓝 accent pill 是视觉区分、不是新信息（已批准；设备 roster 已观察）。
- 两个旧协调器读回钩子推进同一 tick → 最多多一次本地列表重载（只读，无害）。
- `peer.preset.*` 保留未用；`peer.title` 已为 `同步会话`，但 `peer.empty` / `peer.emptyHint` / `peer.unavailable` / `peer.missing` / `peer.continueOnOwner` 仍有 `电脑端` 文案（标题改名是批准范围）。
- 合并面板保留 `dots 权限（只读）` 措辞。
- `pages/Chats.ets` 页面标题仍 `云端对话`；legacy fallback `pages/Index.ets` 仍有 `纯云端对话` / `与 dots 对话` 标签（不在 b69 范围；legacy 页面不是入口，外壳 Home 才是入口）。
- `ChatDetail.ets` / `LocalHost.ets` / `LocalProvider.ets` / `SettingsApi.ets` / `main_pages.json` 未触及。

**K. 回滚 / 提交状态 / 证据指针**

- **状态**：落盘时 HEAD `f875876`（== `origin/main`）；b69 **45 条代码 / 测试路径**在 worktree 未提交（40 modified + 2 deleted + 3 untracked）；`git diff --cached` 为空；四个模块与 `mod-b69-docs` **均待 Lead 提交（hash TBD）**；本批文档未 stage / commit / tag / push；未改 `项目理解.md`（Designer 维护）与任何 `.tmp`。
- **回滚**：提交前 = 按 `docs/MODULES.md` §1 对应行删除 / 还原（`.ets` 回滚后须重新编译；插件回滚必须同批回滚 `dist`；载荷 / HAP 相应重出）；`mod-b69-docs`：提交前删除 §15.51、`docs/MODULES.md` §1 四行 / §7.55、`docs/CHAT-APP.md` 的 b69 增量与 §10、还原 `docs/UI-DESIGN.md` §12 追加覆盖；提交后 `git revert <hash>`（纯文档）。
- **提交后回滚顺序**（逆序）：先 `mod-b69-docs`，再 `mod-app-version-1000027`（重出 HAP），再 `mod-app-entry-merge`（`.ets` 重编），最后 `mod-plugin-dots-mode`（重建 / 校验 `dist` 并刷新载荷 / 重出 HAP）。
- **证据指针**（`.tmp` 为 git-ignored）：`.tmp/b69/{app,review,plugin,copy-fix,payload,build,device}/`（含 `review/{REVIEW,DELTA-REVIEW}.md`、`device/REPORT.md`、`app/REPORT.md`）；设计备忘 `.tmp/b69/ENTRY-MERGE-DESIGN.md`；构建日志 `apps/arkui-schedule/.build-logs/build-20261216-222839.log`。`项目理解.md` 由 Designer 维护，本批未改。

### 15.52 b70 批次：AI 汇总 → 本机 DSH 模型一次性自动复制 + OpenCode Go 请求头支持 + 覆盖层分层修复（2026-12-17；append-only）

> 编号说明：§15.51 已是本文件最后一个小节，本节取下一个空号 **§15.52**，不重编、不改写 §15.1–§15.51。本批（b70）按用户决定：Part 1「做自动复制，并支持 OpenCode Go 的额外请求头」；Part 2「不做完整倒置，保持现状」（依据 `.tmp/b71/INTEGRATION-MODEL.md`，无代码）。落盘时 HEAD `3246fa8`；b70 的 **15 条代码 / 测试路径**在 worktree 未提交（11 modified + 4 untracked；`git diff --cached` 为空）；模块 `mod-app-ai-provider-seed`、`mod-app-version-1000029` 与 `mod-b70-docs` **均待 Lead 提交（hash TBD）**；本批文档只改授权文档，未 stage / commit / tag / push，未改代码 / 测试 / `项目理解.md` / `.tmp`。已构建 / 签名 / 安装 vc1000029；真机 e2e：seed + overlay **PASS**，chat 因 OpenCode Go 账户配额 `QUOTA` 失败，未到发布；详见 I/J。

> **覆盖层文件名订正（supersession）**：本文件 §15.47 B（`:4086` 附近）与 `docs/MODULES.md` §1 `mod-app-provider-config` 行 / §7.51.2 里「app 自有 overlay = `user-patch.yml`」「外来 `user-patch.yml` 一律 SKIP」的旧描述自 b70 起被取代：app 自有 overlay 现为 **`$DSH_HOME/ohos-app-provider.patch.yml`**（app 归属 marker 仍为 `.ohos-app-provider-overlay.marker`）；宿主层 `host.js` 按「用户 `user-patch.yml`（若存在）→ app `ohos-app-provider.patch.yml`（若存在）」顺序加载，app 层最后生效；app **从不读取 / 写入 `user-patch.yml` 内容**（`host.js` 只做存在性检查）。历史段落（§15.47、§7.51）按 append-only / 不改写纪律保留原文，以本节与 `docs/MODULES.md` §7.56 为准。

**A. 用户方向、设计依据与范围**

1. Part 1：自动把应用 `AI 汇总` 的配置一次性复制到本机 DSH 模型存储，并支持 OpenCode Go 额外请求头 `x-opencode-session`（设计 `.tmp/b70/PART1-AI-CONFIG-SEED.md`、`MEMO.md`）。
2. Part 2：不做「把应用主体倒置为内嵌 DSH」的完整倒置，保持现状（ArkUI 外壳 + 内嵌 DSH；`.tmp/b71/INTEGRATION-MODEL.md`，无代码）。
3. 本批三个实现面：一次性 seed、OpenCode Go 头 overlay、overlay-layering 修复（vc1000028 真机失败根因）。

**B. 一次性自动复制（seed）契约与状态机**

- **源**：应用 `AI 汇总`（偏好 `schedule_settings` 的 `aiProviderId/aiModel/aiBaseURL/aiKey`）；**目标**：app 本地 `本机 DSH 模型` store（偏好 `ohos_app_provider` 的 `providerId/model/baseURL/apiKey`），标记键 `aiSeed`：`'' | 'seeded' | 'settled'`。AI 汇总 store 只读、从不被修改。
- **映射 = 同一性**：经既有单一源 `AI_PROVIDERS` / `validateEmbeddedProvider` 校验，`aiProviderId→providerId`、`aiModel→model`、`aiBaseURL→baseURL`、`aiKey→apiKey`（trim 后校验；空白 / 换行 key、未知 provider、含空白 model、非法自定义 URL → 不 seed、不写 marker，fail-closed；用户修好后后续触发仍可 seed）。无第二张映射表。
- **状态机**：marker 非空 → no-op；DSH 已配置（有效 + 有 key）或已有保存的 key → 只写 `settled`，**绝不覆盖**用户配置 / key（含「无效 DSH 配置但已有 key → 保留 key 并 settle」）；DSH 未配置且无 key、AI 源有效 → 写入四字段 + marker `seeded`；手动保存成功 → marker `settled`；`清除已保存的 API Key` → 删除 key + marker `settled`，此后**不会**被静默再次 seed；AI 汇总之后的改动不后台同步（一次性复制，两处配置独立）。部分 DSH 状态（有配置字段无 key）可被 seed 补全配置与 key。
- **触发点（顺序硬约束）**：① 内嵌宿主启动：`EmbeddedHost.run()` 在 `ensureDirs` 之后、`prepareForHost` 之前 await seed，使同一次启动拿到 seed 后的 overlay + `DSH_OHOS_APP_API_KEY` env；② 设置页 `本机 DSH 模型` 行摘要刷新之前（鸿蒙 `embeddedProviderRowSummary` 先 seed 再取行摘要），使行在 800 ms 宿主定时器之前即可读 `已配置`；③ `LocalProvider` 打开时在 `loadConfig` 之前 seed。单飞（共享 in-flight Promise）；`EntryAbility` / `Home` 启动不调用。
- **披露文案（逐字）**：`当前模型与 API Key 首次从「AI 汇总」复制，仅在本机使用、未上传；清除后不会自动再次复制。` 仅在 marker 为 `seeded` 时于 `LocalProvider` 显示；行状态仍是既有 `已配置` / `未配置` 两串。
- **安全 / 卫生**：key 只在内存中于两处 app 本地偏好间传递，只落入 `ohos_app_provider`（以及启动时由 `prepareForHost` 放入 `DSH_OHOS_APP_API_KEY` env）；从不写入 `user-patch.yml`、`.credentials.yaml`、日志、错误串或 marker；AI 汇总 store 零写入；返回结果只含 status / reason，不含 key。

**C. OpenCode Go 请求头 overlay 与载荷证据**

- **载荷能力**：内嵌载荷 `dsh-llm-pi-ai` 的 provider profile schema 接受每 provider `headers: z.dict(z.string())`（`.tmp/b70/payload-src/dsh/node_modules/@deepseek-ai/dsh-llm-pi-ai/lib/index.js:1069,1113-1117,1137,1194,1955-1968,2148,3135`），并在请求上发出。
- **overlay 行为**：只为 `providerId === 'opencode-go'` 添加 `headers['x-opencode-session']`，值取 `currentAiSessionId()`（每应用进程一个内存 UUID v4，不落盘、不进日志；与应用 AI 请求共用同一进程内 id）；头名单一来源 `AI_SESSION_HEADER`（`model/aiRequest.ts:104`）；会话 id 校验 `^[\x21-\x7E]+$`；单参 `buildProviderOverlay` 对 `opencode-go` fail-closed（不静默发出无头路由）；overlay 仍恰好两行、无 key 字段；key 仍只走 `DSH_OHOS_APP_API_KEY` env。
- **桌面语义对照（外部源，未在本检出重读 → 仅作设计参照）**：桌面 `dsh-opencode-go` 插件以随机 UUID 作为 `opencodeSessionValue` 回退（`lib/index.js:7134-7138,7212-7216,7377`）；本批用同形状的每进程 UUID。网关是否接受该每进程静态 UUID、以及 `x-opencode-session` 实际出现在网线上，真机未观测 → `unverified`（见 I/J）。

**D. vc1000028 真机失败根因与覆盖层分层修复**

- **故障（vc1000028 真机，`.tmp/b70/device/REPORT.md`）**：seed PASS（行 `已配置`），但宿主启动时 `dsh-home` 已存在一个**外来** `user-patch.yml`（84 B，mtime 2026-12-14 19:30，无 app marker）；旧实现把 app overlay 也写在 `$DSH_HOME/user-patch.yml`，`prepareForHost` 见外来文件 → `OVERLAY_ACTION_SKIP`（仅提示）→ app 的 `ohos-app` 路由 / `agent-default-model` / `DSH_OHOS_APP_API_KEY` 均未生效 → 宿主回落到内建 `deepseek-official` 且无 key → `MISSING_CREDENTIAL ... provider route "deepseek-official"`，无回答、未到发布；b70 的 `x-opencode-session` 路径因此未被实际走到。
- **修复**：app 自有 overlay 改为 **`$DSH_HOME/ohos-app-provider.patch.yml`**，归属 marker 不变（`.ohos-app-provider-overlay.marker`）；`host.js` 改为 `patchFiles = [user-patch.yml（若存在）, ohos-app-provider.patch.yml（若存在）]`（用户在前、app 在后）；上游 `profile-boot` 按 argv 顺序 overlay（后者胜，`.tmp/b70/payload-src/dsh/lib/profile-boot-QhDEDXsF.js:224-232,246`），故 app 层对 `llm-pi-ai` / `agent-default-model` 生效。app 代码从不读取 / 写入 `user-patch.yml` 内容（`host.js` 只 `existsSync`）；形似畸形的用户 `user-patch.yml` 仍可能在解析阶段让宿主失败——既有、归属用户，非本修复引入。外来 app overlay 的提示改为逐字：`检测到现有的 ohos-app-provider.patch.yml 不是本应用写入的，已保留原文件不覆盖；本机 DSH 仍可启动`；`LocalProvider` 边界句 `……不会覆盖外部手写的 user-patch.yml。` 仍为真（app 不碰该文件）。
- **host.js 真源与外部 clone（R-1）**：`resfile/dsh-payload/` 为 gitignored / 生成物（`.gitignore:62`）；修复后的 `host.js`（sha256 `0161eef0ac1d4ee137f64f988dc46e2261a4587aabf033f102667d1a94c8b55a`，9167 B）已传播到外部 ark clone（`.tmp/b64-probe/main/work/clones/dsh-desktop-ark/payload/host.js`，该外部仓 HEAD `7773f54`，`M payload/host.js` **未提交**），并经 `sync-payload` → `embed-payload` 回同步（app 与 clone resfile `host.js` 逐字节一致；载荷归档不变 `9f51132c…`，99,796,120 B）。**owner 必须提交该外部仓改动**，否则未来干净重克隆 / 重置 / 从干净 clone 再同步会静默回退 `host.js` 并重新引入 vc1000028 故障；本批无法从产品仓提交外部仓。

**E. 模块、暂存与路径重叠**

> 三组改动共享文件（`embeddedProvider.ets` / `embeddedProvider.ts` / `embeddedProvider.test.mjs`），建议作为一个代码模块提交，或按 hunk 拆为 seed → headers → overlay-layering 顺序；**不可**让两个执行车道同时改同一文件。

| 模块 id | 路径与规模 | 职责 |
| --- | --- | --- |
| `mod-app-ai-provider-seed`（建议合并 seed + header + overlay 修复） | 路径表见下（14 条非版本路径 + 版本模块 1 条） | 一次性 seed、OpenCode Go 会话头、覆盖层分层修复 |
| `mod-app-version-1000029` | `apps/arkui-schedule/AppScope/app.json5`（+1/−1；第 5 行 `versionCode` 1000027→1000029） | 本批 HAP / 装机版本（1000028 为中间版本、从未提交；vc1000028 构建与签名均被取代） |
| `mod-b70-docs` | 本文件 §15.52；`docs/MODULES.md` §1 三行 + §7.56；`docs/CHAT-APP.md` §11；`docs/UI-DESIGN.md` §12 追加覆盖 | 文档登记（待 Lead 提交，hash TBD） |

路径表（含 diff 规模）：

- 既有：`.gitignore`（+1）；`entry/src/harmony/ets/common/platformFeatures.ets`（+11/−2）；`entry/src/harmony/ets/pages/LocalProvider.ets`（+34/−1）；`entry/src/harmony/ets/services/embeddedHost.ets`（+9）；`entry/src/harmony/ets/services/embeddedProvider.ets`（+201/−58 合计）；`entry/src/main/ets/model/embeddedProvider.ts`（+78/−11）；`tools/overlay.mjs`（+1）；`tools/test/credentialHygiene.test.mjs`（+6/−1）；`tools/test/embeddedProvider.test.mjs`（+117/−9；48 例）；`tools/test/redactionSurface.test.mjs`（+2/−2）。
- 新增：`entry/src/main/ets/model/embeddedProviderSeed.ts`（222 行）、`entry/src/harmony/ets/services/embeddedProviderSeed.ets`（90 行）、`tools/test/aiProviderSeed.test.mjs`（478 行 / 16 例 M-SEED-01..14）、`tools/test/overlayLayerOrder.test.mjs`（231 行 / 8 例）。
- **按改动组拆（供 Lead 选择）**：seed = 两个 `embeddedProviderSeed.*`、`embeddedProvider.ets` 的 seed hunk、`embeddedHost.ets`、`platformFeatures.ets`、`LocalProvider.ets`、`overlay.mjs`、`.gitignore`、`credentialHygiene`、`aiProviderSeed.test`；headers = `embeddedProvider.ts` / `embeddedProvider.ets` 的 header hunk、`embeddedProvider.test.mjs`；overlay-layering = `host.js`（外部生成物 / 真源，不在产品仓跟踪）、`embeddedProvider.ts` 的 overlay 常量 / 提示、`embeddedProvider.ets` 注释、`embeddedProvider.test.mjs` retarget、`redactionSurface.test.mjs`、`overlayLayerOrder.test.mjs`。
- **运维 / 未跟踪（不 stage）**：app resfile `host.js` / payload（gitignored）；外部 ark clone 的 `payload/host.js` 改动。
- 落盘时上述代码 / 测试路径均未提交（11 modified + 4 untracked）；本批文档未 stage / commit / tag / push；未改 `项目理解.md`。

**F. 独立只读评审**

- 首轮 `review-b70 → inherit(dsh-opencode-go/deepseek-v4.1-flash/high)`：`.tmp/b70/review/REVIEW.md`，**PASS-WITH-NOTES**，无 P0 / P1 / P2。接受的 P3：P3-1 `settingsStore.load(context)` 在 store 未初始化时可能触发一次性 envelope 迁移写（冷初始化、非数据丢失、AI 汇总字段不改）；P3-2 `readString` 把偏好读取错误与缺失混同（`get` / `put` 通常同败；极端存储故障下「清除后永不静默再 seed」可能被削弱）；非阻塞观察：`currentAiSessionId()` 在 `prepareForHost` 的 `try` 之外（今日不可抛）、`applySeed` / `save` / `clearKey` 多 `put` 后单 `flush` 非原子、UUID 来自 `Math.random`（路由会话标识、非凭据）。
- 增量 `review-b70-fix → inherit(dsh-opencode-go/deepseek-v4.1-flash/high)`：`.tmp/b70/review/DELTA-REVIEW.md`，**PASS-WITH-NOTES**；vc1000028 根因已在最终树修复；原 seed / header PASS 项保持；无 P0 / P1 / P2。P3 均为注释 / 文档：`embeddedHost.ets:421` 仍有旧 `user-patch.yml` 注释；`LocalProvider.ets:332` 边界句只提 `user-patch.yml`（仍为真）；旧文档的 app overlay 文件名错误（由本批 `mod-b70-docs` 订正 / 在本节加 supersession）；app 层最后加载的优先级（若用户 `user-patch.yml` 也设 `llm-pi-ai` / `agent-default-model`，app 层覆盖重叠键）。R-1：外部 clone 的 `host.js` 改动未提交的所有权风险。
- 评审复核：HAP 内嵌 `host.js` 与 app / clone resfile 的 sha、载荷归档 `9f51132c…` 一致；评审自跑 overlay 修复后三文件 **72/72**。桌面 `opencodeSessionValue` 回退语义在本检出未重读，仍属外部源参照。

**G. 测试 RED → GREEN 与门禁（数字来自留存捕获）**

| 门 | 结果 | 证据 |
| --- | --- | --- |
| 纯模型编译 `tsc` | exit 0（捕获为空） | `.tmp/b70/impl/tsc.txt`、`.tmp/b70/fix-overlay/green-tsc.txt` |
| seed / header 定向 | `aiProviderSeed` 16/16（M-SEED-01..14）、`embeddedProvider` 48/48；`aiProviderSeed` 红（模块缺失）1 fail → 绿；评审三文件 **76/76** | `.tmp/b70/impl/`、`.tmp/b70/review/REVIEW.md` |
| seed / header guards | **63/63**（批次记录） | 批次记录 |
| seed / header app 全量 | **4190 tests / 584 suites / 4190 pass / 0 fail / 0 skipped**，`OH3` + `OH3b` 通过 | `.tmp/b70/impl/full-suite-final.txt` |
| `validate-app`（seed/header） | **8/8**（JSON5/JSON **72**、相对 import **765**、main 静态 import **1020**、页面 **12**、rawfile/git **2** 个文件） | `.tmp/b70/impl/validate-app.txt` |
| overlay 修复 RED | **72 tests / 66 pass / 6 fail**（P-1 常量 / 路径、foreign hint、L-1 顺序 / 仅 app 层 / 文件名路径、L-2 hint 的真实 `host.start()` 探针） | `.tmp/b70/fix-overlay/red-tests.txt` |
| overlay 修复 GREEN | **72/72**；扩展定向 **135/135**（6 suites）；评审自跑 **72/72** | `.tmp/b70/fix-overlay/green-redset.txt`、`green-targeted.txt`、`.tmp/b70/review/DELTA-REVIEW.md` |
| overlay 修复 app 全量 | **4198 tests / 584 suites / 4198 pass / 0 fail / 0 skipped**，`OH3` + `OH3b` 通过 | `.tmp/b70/fix-overlay/full-suite.txt` |
| `validate-app`（overlay 修复） | **8/8**（JSON 72 / 相对 import 765 / main 静态 import 1020 / 页面 12 / rawfile-git 2） | `.tmp/b70/fix-overlay/validate-app.txt` |
| overlay 状态 | `applied=false` / `orphans=0`（构建前后） | `.tmp/b70/fix-overlay/overlay-status.txt`、`.tmp/b70/impl/overlay-status.txt` |

**H. Rule-9 构建 / 签名（`.tmp/b70/build2`；vc1000028 已取代）**

| 项 | 事实 |
| --- | --- |
| 版本模块 | `mod-app-version-1000029`：`AppScope/app.json5` 第 5 行 `versionCode` 1000027→1000029（相对 HEAD；1000028 未提交） |
| Rule-9 构建 | 日志 `apps/arkui-schedule/.build-logs/build-20261217-192022.log` **110,565 B**，mtime `2026-12-17 19:23:27.280`；`Finished :entry:default@CompileArkTS... after 41 s 986 ms`（**EXECUTED**，`UP-TO-DATE` 计数 **0**）；`BUILD SUCCESSFUL in 2 min 9 s 893 ms`；`42 tasks in total: 32 executed, 10 up-to-date`；`ERROR` 计数 **0**；控制台 `Payload: dsh.tar.gz sha256 对账通过`、覆盖层 `覆盖 4 个、新建 13 个`、还原 `applied=false`、`✓ 产物验收通过`；包装器 exit 0；单独 `verify-hap` exit 0；overlay 最终 `applied=false` / `orphans=0` |
| 未签名 HAP | **152,455,286 B** / **47 条目** / sha256 `4f2a7f2a2833699cbff01fb4c8f183a753b87d8120e297b9783af20be1f347cc` / mtime `2026-12-17 19:22:41.708` / `versionCode=1000029` / 内嵌 `host.js` 9167 B sha256 `0161eef0…` / 载荷 `9f51132cd84021405b6344df091cae0e2fc9482a0523e0c335b2f503c3c075af` |
| 签名（v1 legacy，仅复现） | attempt 1 失败（既有口令读取失败，逐字见 `.tmp/b70/build2/sign-attempt1.raw`）；attempt 2 exit 0：`Sign Hap success!` / `verify permission sign success.` / `verify-app success`；泄露 v1 key 警告逐字保留；只读泄露扫描 **29 文件 / 0 命中** |
| 已签名 HAP | **152,533,771 B** / **48 条目** / sha256 `3d4c1d5f9059af0d3fe8ca93320a630b23b077e69c7655037b062dbf740f2048` / mtime `2026-12-17 19:24:55.626` / `versionCode=1000029` / 内嵌 `host.js` 9167 B sha256 `0161eef0…` / 载荷 `9f51132c…`；**未复制到 `dist-harmony`** |
| 被取代的 vc1000028 构建 | 日志 `build-20261217-182736.log` 110,686 B；未签名 HAP 152,454,751 B / sha `6e86bf74…`；已签名 HAP 152,533,796 B / sha `b871bd61…`（见 I 的历史设备失败）；**不再使用** |

**I. 真机运行（`.tmp/b70/device/` 与 `.tmp/b70/device2/`）**

- **vc1000028（历史，失败；`.tmp/b70/device/REPORT.md`）**：seed **PASS**（行自动 `已配置`，子页披露句准确），但真机已有外来 `user-patch.yml`（84 B，12-14 19:30，无 marker）导致 app overlay 被跳过；chat 一条消息后失败 `MISSING_CREDENTIAL ... provider route "deepseek-official"`，无回答 / 表格；未到发布。该失败直接催生 D 的覆盖层分层修复。
- **vc1000029（最终；`.tmp/b70/device2/REPORT.md`）**：
  - Preflight：平板 `192.168.1.6:33023` 可达、亮屏解锁、电量 **94%**（`chargingStatus: 0`）；HAP sha 与待装签名 HAP 匹配；唯一一次 `install -r` exit 0；`versionCode` **1000028→1000029**，`updateTime` **1797504076310→1797507100967**，`installTime` / `firstInstallTime` 不变。
  - 数据保全：timeline **21 文件** manifest sha 前后一致 `bac8c575c64d28338ebd17a8b31a9667fbe2f510fc5c1669e072c86983607b67`（基线实际为 21 文件，含一条真实的 2026-12-17 `records.json`；此前「20 文件」描述已过时）；探针 `bm dump` sha `b8b54c91…` 逐字节相同；`chats` / `chat-prompts` / `chat-acks` = **7 / 10 / 10** 不变。
  - **Seed + overlay：PASS**（无手动输入）。外来 `user-patch.yml` 未被修改（84 B，12-14 19:30）；app overlay `ohos-app-provider.patch.yml`（700 B）+ `.ohos-app-provider-overlay.marker`（32 B）于 19:32 写入；`本机 DSH 模型` 行读 **`已配置`**；子页 `状态：已配置`、`AI 源 OpenCode Go`、`模型 id deepseek-v4.1-flash`、无 baseURL 字段、key 掩码 `已保存（不显示）`、披露句逐字准确、**无外来 overlay 提示**；该页边界句 `……不会覆盖外部手写的 user-patch.yml。` 仍在。
  - **Chat：FAILED（provider 配额）**。`官方对话` 会话（chip 已确认）发送恰好一条消息 `请用 Markdown 表格列出 3 种水果和它们的颜色，一句话即可`（19:34:58）；user 气泡正确；模型 `deepseek-v4.1-flash`；**未再出现 `MISSING_CREDENTIAL`**；assistant `处理失败`：`本轮运行失败` + `当前请求的额度已用尽`，code **`QUOTA`**，alert `当前请求的额度已用尽`；未重试 / 未发第二条。本地回答判定 **FAILED（provider quota）**——不是配置 / 路由错误；路由与请求头路径已到达 provider，但 `x-opencode-session` 是否确在网线上未被观测 → `unverified`；无 assistant 回复 / 无表格；b67 原生 `ChatDetail` 表格渲染 `unverified`（该界面是内嵌宿主上游 Web UI，不是原生 `ChatDetail`）。
  - **Publish：未到达**。打开对端页 19:36:42（3 条 PC 行）并触发前台周期 19:37:42；`dsh-home/peer-export/` 始终 **ABSENT**（54 次轮询 19:38:06–19:47:55）；平板 `chat-sessions/` 与 refs 未变（`06c124f…`）；PC worktree 在 `06c124f…` 干净、无 `chat-sessions/`；无提交 → 精确 2 文件 / meta / sha256 校验 **N/A**。暂存为空的根因 **`unverified`**（失败回合可能没有产生可发布的持久化本地会话；`dsh-home/sessions` shell 不可读）。
  - **PC 显示：`unverified-awaiting-user-restart`**。运行中的 PC DSH 主进程 PID **18092** 启动于 **2026-12-16 18:21:12**（插件 dist mtime 21:41，晚于进程启动）；未重启。
  - 最终不变式与安装前一致；overlay 干净；应用停在 Home。

**J. `unverified` 清单 / 下一步**

1. OpenCode Go 账户配额 `当前请求的额度已用尽`：需用户充值，或在 `AI 汇总` 更换 provider / key；seed 是一次性的（在 `本机 DSH 模型` 手动保存会把 marker 置 `settled`；也可直接手动配置模型），之后重跑单消息 e2e 以验证本地回答 / Markdown 表格 / 发布 / PC 显示。
2. `x-opencode-session` 在网线上的实际存在与网关接受性：`unverified`（只观察到请求到达 provider 并返回配额错误，而非凭据 / 路由错误）。
3. `dsh-home/sessions` 内容与失败回合的持久化；本地会话发布链路（`peer-export` → 应用 `chat-sessions/` → 提交 / 推送 → PC 拉取与页面显示）整体仍 **`unverified`**。
4. 原生 `ChatDetail` 表格渲染（b67）与内嵌宿主 Web UI 的表格渲染：`unverified`。
5. 外部 ark clone 的 `payload/host.js` 改动归属：`unverified` / 待仓库 owner 提交（R-1）。
6. 桌面 `opencodeSessionValue` 随机 UUID 回退语义：外部源、本检出未重读（设计参照，非本仓验证结论）。

**K. 回滚 / 提交状态 / 证据指针**

- **状态**：落盘时 HEAD `3246fa8`；b70 **15 条代码 / 测试路径**在 worktree 未提交（11 modified + 4 untracked），`git diff --cached` 为空；`mod-app-ai-provider-seed` / `mod-app-version-1000029` / `mod-b70-docs` 均待 Lead 提交（hash TBD）；本批文档未 stage / commit / tag / push；未改 `项目理解.md`（Designer 维护）与任何 `.tmp`。
- **回滚**：提交前 = 按 `docs/MODULES.md` §1 对应行删除 / 还原（`.ets` 回滚后须重新编译；`host.js` 属外部生成物 / 外部 clone，回滚须同步恢复两者并重新 embed-payload；载荷归档不变）；提交后 `git revert <hash>`（代码 / 文档分别回滚，建议逆序：`mod-b70-docs` → `mod-app-version-1000029` → `mod-app-ai-provider-seed`，回滚后重出 HAP 才与已装机 vc1000029 区分）。
- **证据指针**（`.tmp` 为 git-ignored）：`.tmp/b70/{impl,fix-overlay,host-sync,review,payload-src,build,build2,device,device2}/`（含 `review/{REVIEW,DELTA-REVIEW}.md`、`device/REPORT.md`、`device2/REPORT.md`）；设计 `.tmp/b70/{MEMO.md,PART1-AI-CONFIG-SEED.md}`、`.tmp/b71/INTEGRATION-MODEL.md`；构建日志 `apps/arkui-schedule/.build-logs/build-20261217-192022.log`（被取代的 vc1000028 为 `build-20261217-182736.log`）。`项目理解.md` 由 Designer 维护，本批未改。

### 15.53 b73 批次：b71 Phase A 落地（内嵌宿主只读/冻结重复配置与工具）+ 应用文案/模型页调整；日程裁定 B（2026-12-17；append-only）

> 编号说明：§15.52 已是本文件最后一个小节，本节取下一个空号 **§15.53**，不重编、不改写 §15.1–§15.52。落盘时 HEAD `06c5434`（== `origin/main`）；b73 的 **68 条代码 / 测试路径**在 worktree 未提交（64 modified + 4 untracked），`git diff --cached` 为空；五个模块 `mod-plugin-embedded-readonly` / `mod-app-copy-b73` / `mod-app-overlay-models-hide` / `mod-app-version-1000030` / `mod-b73-docs` **均待 Lead 提交（hash TBD）**；本批文档只改授权文档，未 stage / commit / tag / push，未改代码 / 测试 / AppScope / `项目理解.md` / `.tmp`；文档车道未运行设备 / 网络 / 构建。
>
> **裁定与取代（先读）**：b71 的 **8 条建议全部获批准**。用户对日程的最终裁定为 **B「独立入口，暂不加只读」**：日程保持应用原生独立左轨入口，**不**做 DSH 插件日程 UI、**不**加只读日程可见性、**不**让 DSH 写日程；此裁定取代 `.tmp/b71/INTEGRATION-MODEL.md` 中可选的 **B1**（只读日程可见性）。b71 **Phase A** 已在本批落地；**Phase B 未实现**（`chat.intent`、按电脑授权 UI、Dots 控制电脑、只读日程 B1 均未开始，仅留下批计划）。无上游补丁（只改插件 / 应用 profile 与 app overlay）。

**A. 范围与 Phase A / Phase B 边界**

1. **Phase A（本批已落地）**：平板内嵌宿主重复配置只读（`由平板应用管理`）、宿主 Models 页只读 / 停用（宿主设置中隐藏，`本机 DSH 模型` 为平板唯一模型编辑处）、冻结平板插件 registry / grants / remote RPC、禁用平板插件日程工具、文案改名（`本机 DSH`、`模型`、`同步会话`、`在电脑上新建会话`）、宿主模型页隐藏；无上游补丁。
2. **Phase B（未实现）**：应用桥 `chat.intent`、按电脑授权 UI、dots 控制电脑、只读日程可见性（B1）——均未落地；日程按裁定 B 保持不加只读。
3. **本批范围**：`packages/dsh-dots/**` 内嵌门控 / RPC 冻结 / 设置页只读 + `apps/arkui-schedule/**` 文案 / overlay 第三行 / 版本号 + 载荷刷新 / Rule-9 构建 / 签名 / vc1000030 真机只读冒烟。

**B. 插件（`packages/dsh-dots/**`；`mod-plugin-embedded-readonly`）**

- **内嵌判定**：`src/index.ts:162` `embedded = isEmbeddedHost(process.env)`（`DSH_OHOS_APP_REPO_DIR` 去空白后非空；PC 无该 env = 非内嵌）。
- **门控（内嵌 vs PC）**：内嵌不创建远程模块（`:199`；无监听 / 配对 / autostart / dispose 副作用，`autoStart` 不调用）；不挂日程工具（`:312`；`timeline_list` / `timeline_add` / `timeline_summary` / `dsh_dots` 均缺席，不注入工具）；不挂 v2 同步运行时（`:324`；无 5 分钟定时器 / outbox / clone / native-git / 会话导出）；peer export 暂存（`:342-344`）与 `inject` 声明不变。PC（env 不存在）保持原行为：5 个基础 effect + 4 个工具；内嵌 3 个 effect、无工具（`B73-G1/G2`）。
- **RPC 冻结**：`src/rpc.ts:243` 的 `embeddedHost` 选项；内嵌 allowlist 恰好 `getState`、`chatPresetInfo`、`peerList`、`peerRead`（`:336-346`）；其余 action（含 `saveSettings` / `testConnection` / `push` / `preview` / `apply` / `listSnapshots` / `rollback` / `previewDiff` / `rollbackPreview` / `remote*` / `pairing*` / `instanceList` / `session*` / `sessionPrompt` / `chatExport*` 与未知 action）在任何 store / queue / 端口被触碰前返回 typed **`E_EMBEDDED_READONLY`**，message 逐字 `本机 DSH 内嵌宿主中不可用：同步仓库、远程控制与实例配置由平板应用管理`，沿用既有信封，无 `details` / 路径 / token（`:1443-1448`）。内嵌 `getState` 是最小只读态 `{embeddedHost:true,status,hints}`（`:486-502`），无 token / settings / snapshots / 可编辑字段；PC `getState` 形状、未知 action 的 `E_UNKNOWN_ACTION` 等不变。
- **错误码登记**：`E_EMBEDDED_READONLY` 已在 `docs/CONTRACT.md` §2.3 的 RPC 错误码段登记；**仅 RPC 信封，不是模型可见工具错误**。
- **客户端只读面板**：inline zh/en 键（`:55-60`、`:244-248`）、`EmbeddedReadOnlyPanel`（`:1975-1990`）、`DotsPanelNeutral`（`:2003-2014`）、`DotsPanel` 三态（`:2015-2064`）：`getState` 未决前只渲染中性加载态（无 PC 编辑器）；失败 / 拒绝 fail-closed 保持中性（不回落 PC 编辑器）；仅严格 `embeddedHost === true` 渲染只读面板 —— 标题 `配置由平板应用管理` + 3 行归属指针（`模型与 API Key：由平板应用管理（应用内 设置 → 模型 → 本机 DSH 模型）`、`同步仓库与令牌：由平板应用管理（应用内 设置 → 同步仓库）`、`远程控制与配对：由平板应用管理（应用内 设置 → 远程实例）`）+ 说明 `本机 DSH 内嵌宿主不会启动插件自身的同步、远程监听或日程工具；电脑端行为不变。`；无输入框 / 按钮 / 详情 / 二维码；PC 就绪后仍走既有编辑器，PC 仅发起一次 `getState`（seed 修复）。5 个槽位注册不变；对端页不变；locale zh/en **143→148** 键且数量 / key 集合一致。
- **修复证据**：修复前探针 PC 编辑器分支会在首帧挂载并自动触发 `pairingProvision` / `pairingTransports` / `remoteGetState`（`pairing` 动作列表 `["getState","getState","pairingProvision","pairingTransports","remoteGetState"]`）；修复后内嵌（含 in-flight）actions 恰好 `["getState"]`、可编辑控件全部 0；PC resolved actions `["getState","pairingProvision","pairingTransports","remoteGetState"]`（2 input / 1 select / 4 button / 2 details）；`getState` 拒绝 path 也仅 `["getState"]` 且 0 可编辑。
- **测试**：新增 `test/embedded-host-gating.test.mjs`、`test/embedded-rpc-freeze.test.mjs`、`test/client-embedded-readonly.test.mjs`；retarget `test/locale.test.mjs`（148）、`client-dots-mode.test.mjs`（148）、`client-render.test.mjs`、`client-single-section.test.mjs`、`lean-panel-guard.test.mjs`（G9 `props|pcProps`）、`pairing-client-wiring.test.mjs`（getState route）、`listener-failure-channel.test.mjs`（LF-3）、`p0-pairing-listener-truth.test.mjs`（P0-1b/1c）、`remote-accepting.test.mjs`（ACC-3）、`remote-autostart.test.mjs`（A7）。`dist/{index,rpc,client}.js` 已重建；`dist/client.js` 与 `src/client.js` sha256 一致（`FA52C2B0…`）。

**C. 应用文案（`apps/arkui-schedule/**`；`mod-app-copy-b73`）**

| 现行位置 | 新文案 | 代码 |
| --- | --- | --- |
| 左轨节标签 | `本机 DSH` | `components/shell/ShellRail.ets:65` |
| 面板标题 | `本机 DSH` | `pages/panes/LocalDshPane.ets:516` |
| 打开宿主按钮 / 失败 toast | `打开本机 DSH` / `打开本机 DSH 失败：…` | `LocalDshPane.ets:553` / `:315` |
| 宿主加载 / 失败标题 | `本机 DSH` | `entry/src/harmony/ets/pages/LocalHost.ets:272,318` |
| 新建入口 / 弹层标题 / `Chats` 按钮 | `在电脑上新建会话` | `LocalDshPane.ets:576`；`components/ChatCreateSheet.ets:37`；`pages/Chats.ets:865` |
| `Chats` 页面标题 | `同步会话` | `pages/Chats.ets:932` |
| 缺 id 提示 | `会话 ID 缺失：请从同步会话列表重新进入` | `pages/ChatDetail.ets:349` |
| 设置根页第四行 / 子页标题 | `模型` | `pages/Settings.ets:472` / `pages/SettingsApi.ets:805` |

- 空态同步改为 `本页「在电脑上新建会话」` 措辞（`Chats.ets:94-95,103-104`、`LocalDshPane.ets:94-95`）；内层 `AI 汇总` / `本机 DSH 模型`、`同步仓库` / `远程实例` / `数据导入导出` 不变；注释同步更新。
- **保留 / 例外**：legacy fallback `pages/Index.ets:1272,1279,1295` 仍含 `纯云端对话` / `与 dots 对话`，但 `EntryAbility` 加载 `pages/Home`，活跃（剥注释后的）代码无引用（`CP-03`）；范围外残余 `云端会话`（`Chats.ets:723` / `ChatDetail.ets:127`）与 `DECLARED_DETAIL` 未改。
- **测试**：新 `tools/test/copyLabelsB73.test.mjs`（CP-01/02/03）；大量既有 app 测试 retarget（`embeddedProvider`、`chatCreateCopy`、`chatDeclarationUi`、`cloudCopyParity`、`emptyStateDoctrine`、`embeddedHost`、`embeddedPrepare`、`homeEntries`、`indexHeader`、`localDshPane`、`modSettingsCloudNoConfig`、`paneLayout`、`shellLayout`、`uiTokens`、`b2Batch`、`bridgeReadiness`、`instanceDelete`、`settingsCopyGuard`、`settingsIaGuards`、`settingsMenu`、`settingsSummaryResolve` 等）。

**D. 应用 overlay：宿主模型页隐藏（`mod-app-overlay-models-hide`）**

- `entry/src/main/ets/model/embeddedProvider.ts`：`EMBEDDED_MODELS_UI_ROW_ID = 'ui-settings-models'`，第三行 `{id:'ui-settings-models',disabled:true}`（`:367-373`）；两个 builder（`buildProviderOverlay` / `buildProviderOverlayWithSession`）均恰好 3 行；无 key 字段；所有权 / marker / 提示 / 清除 / 校验与 OpenCode Go 头行为不变。载荷 `dsh-web-app/cordis.patch.yml:335-336` 确认存在该行；该 overlay 只由内嵌 `host.js` 加载，PC DSH 不受影响。`embeddedProvider.ets` 仅注释同步；`embeddedProvider.test.mjs` P-1 / P-1b / P-1d 等 retarget / 加强。设备隐藏效果仅静态证据（`unverified`）。

**E. 独立只读评审**

- `review-b73`（`.tmp/b73/review/REVIEW.md`）：**PASS-WITH-NOTES**；7 项需求检查全部通过。P2-1：内嵌宿主首帧短暂挂载 PC 编辑器并自动触发 `pairingProvision` / `pairingTransports` / `remoteGetState`（已修复；服务端冻结保证无写入 / token 泄露）；P3-1：PC 额外一次 `getState`（已随 seed 修复）；P3-2：`E_EMBEDDED_READONLY` 无中央文档登记（本批 `mod-b73-docs` 登记）；P3-3：Models 隐藏仅静态证据 / 设备未验。
- `review-b73-fix`（`.tmp/b73/review/DELTA-REVIEW.md`）：**P2-1 CLOSED**；新 P3 `src/client.js:1280` 的 `loginName` 在 PC 鉴权失败后未从 `seedState.settings.username` 回填（仅该登录字段，非安全 / 功能阻断；已接受、不修）；PC `getState` 失败现改中性态直到重开设置（预期 fail-closed）；retarget 为 additive（未删 / 未放宽断言；G9 regex 等价放宽为 `props|pcProps`）。评审自跑插件定向 27/27、app 定向 87/87（4 文件）。

**F. 门禁 / 测试（最终树）**

| 门 | 结果 | 证据 |
| --- | --- | --- |
| 插件 RED → GREEN | RED `27 tests / 19 pass / 8 fail`（实现前）→ 定向 **27/27**；修复后 7 文件 **60/60**（`B73-C0..C5` 7/7） | `.tmp/b73/plugin/{red-targeted,green-targeted}.out`、`.tmp/b73/fix-p2/{probe-green,test-green,targeted-retarget}.txt`、`.tmp/b73/review/{plugin-targeted,app-targeted}.out` |
| 插件全量（修复后） | **1460 tests / 1455 pass / 0 fail / 5 skipped / 0 todo**；`TGR-04` 通过 | `.tmp/b73/fix-p2/suite-run2.txt`；修复前 `suite-run1.txt` 为 1460 / 1428 / 27 fail（retarget 未完成） |
| 插件 build | `node scripts/build.mjs` exit 0；`dist` 已重建、`dist/client.js` sha = `src/client.js` | `.tmp/b73/plugin/build.out`、`.tmp/b73/review/DELTA-REVIEW.md` |
| app `tsc` | exit 0 | `.tmp/b73/app/tsc.log` |
| app 全量 | **4202 tests / 585 suites / 4202 pass / 0 fail / 0 skipped / 0 todo**；`OH3` + `OH3b` 通过 | `.tmp/b73/app/full-suite.log` |
| app 定向 | **364/364**（25 suites，触及的测试文件 + `overlayLayerOrder.test.mjs`） | `.tmp/b73/app/targeted-tests.log` |
| `validate-app` | **8/8**（JSON5/JSON 72、相对 import 765、main 静态 import 1020、页面 12、rawfile/git 2） | `.tmp/b73/app/validate-app.log` |
| overlay 状态 | `applied=false` / `orphans=0` | `.tmp/b73/app/overlay-status.log` |

**G. 载荷 / Rule-9 构建 / 签名（vc1000030）**

- **载荷 refresh**（dist 变更触发）：before `dsh.tar.gz` **99,796,120 B / 19,987 成员 / sha256 `9f51132cd84021405b6344df091cae0e2fc9482a0523e0c335b2f503c3c075af`**；after **99,799,300 B / 19,987 成员 / sha256 `8903679cc65334c79c70a220277d958a0d3efb1416b8528cd6659e9b4899aa6c`**；`dsh.version` 行 `8903679cc65334c79c70a220277d958a0d3efb1416b8528cd6659e9b4899aa6c 19987 353674012 2026-12-17T13:26:08.607Z`。tar 差异恰好 5 个成员：`dsh/node_modules/dsh-dots/dist/{client,index,rpc}.js` 与 `dsh/node_modules/dsh-dots/locale/{en,zh}.json`；added / removed 为 0；已复制子树 diff 0；stage-only `cordis.patch.yml` sha `d31f17f9e0a4837444ebba4440ed4b586ae48d2897b37fbd4d9ee0be65d46236` 保留（`allowLocalRepo: true` 仅 stage delta；repo cordis sha `c11311795bb01e4fe42c11ebdd1eaa610d7f1d0809d4067cce04b2f8317bb5b3`）；`verify-embedded-payload` ok（`dots.compared=92`，`expectedLocalDelta` = cordis）；`host.js` 保留 `0161eef0ac1d4ee137f64f988dc46e2261a4587aabf033f102667d1a94c8b55a` / 9167 B。
- **版本**：`AppScope/app.json5:5` `versionCode` 1000029→**1000030**（`mod-app-version-1000030`）。
- **Rule-9 构建**：日志 `apps/arkui-schedule/.build-logs/build-20261217-214313.log` **110,541 B**；`Finished :entry:default@CompileArkTS... after 33 s 930 ms`（`UP-TO-DATE` 计数 0 = EXECUTED；10 个 up-to-date 为其它任务）；`BUILD SUCCESSFUL in 1 min 225 ms`；42 tasks（32 executed / 10 up-to-date）；`ERROR` 计数 0；载荷 sha256 对账通过、overlay 4/13 应用与还原、产物验收通过、包装器 exit 0。
- **未签名 HAP**：**152,459,145 B / 47 条目 / sha256 `7f60ff4c3c2d3c66125bbc19da383bbc6cfb6f68b96ee793365304d2d2f03daa`** / mtime 2026-12-17 21:44:08.990 / `versionCode=1000030` / 内嵌 `host.js` `0161eef0…` / 载荷 `8903679c…`。
- **签名（v1 legacy，仅复现）**：attempt 1 如文档记录因 `signing/pass.txt` 口令失败（未打印口令）；attempt 2 exit 0（`Sign Hap success!` / `verify permission sign success.` / `verify-app success`）；`-AllowLegacyV1Key` 的泄露 v1 key 警告逐字保留（PowerShell 换行包裹）；只读泄露扫描 `.tmp/b73/{payload,build}` **63 文件 / 0 命中**。
- **已签名 HAP**：**152,537,514 B / 48 条目 / sha256 `db6e1bcb9014524d91b8e2b42911de31a95d3c30867b344950fb5759c6c83ffd`** / mtime 2026-12-17 21:46:07.861 / `versionCode=1000030` / 内嵌 `host.js` `0161eef0…` / 载荷 `8903679c…`；**未复制到 `dist-harmony`**；未 stage 任何产物。

**H. 真机只读冒烟 / 安装（vc1000030；`.tmp/b73/device/REPORT.md`）**

- **Preflight / 安装**：平板 `192.168.1.6:33023` 可达、亮屏解锁、电量 **76%**（`chargingStatus: 0`，未充电）；安装前屏幕是用户实时会话的 App `RemoteControl` 页；HAP sha 与待装签名 HAP 匹配；唯一一次 `hdc -t 192.168.1.6:33023 install -r <signed>` exit 0（约 21:54）；`versionCode` **1000029→1000030**、`updateTime` **1797507100967→1797515670304**、`installTime` / `firstInstallTime` 不变。
- **数据保全**：timeline **21 文件** manifest sha `bac8c575c64d28338ebd17a8b31a9667fbe2f510fc5c1669e072c86983607b67` 安装前后相同；探针 `bm dump` sha `b8b54c91562cd3e4aa69248a29a71684b2cf4b5089a00c96630f10392a639959` 相同；`chats` / `chat-prompts` / `chat-acks` = **7 / 10 / 10** 不变。
- **步骤 a — PASS**：`aa start` 后 Home；左轨 `本机 DSH` / `日程` / `远程 DSH` / 设置；面板标题 `本机 DSH`、状态 `本机 DSH 已就绪`、按钮 `打开本机 DSH`、`在电脑上新建会话`、标题 `同步会话（只读）`；3 行列表未变（`b59复测` / `测试` / `测试`，Dots 模式 ×2 + 官方对话 ×1）；无旧 `本地 DSH` / `云端对话` 文案。
- **步骤 b–e — NOT RUN（被外部事件阻断）**：约 21:56 设备被外部接管（用户 RemoteControl 页 → 系统通知栏 → 再次 RemoteControl），随后显示 **SLEEP Reason LID**（皮套模式提示 `检测到设备处于皮套模式…`）；被动 `PowerManagerService` dump 确认 `SLEEP Reason 16` / `INACTIVE Reason: LID`；车道未唤醒 / 解锁，冒烟在步骤 b 前停止。**未在 vc1000030 上验证**：新建弹层标题 `在电脑上新建会话` + `官方对话` / `Dots 模式` / `取消`；设置根页 `模型` / `同步仓库` / `远程实例` / `数据导入导出` 与 `模型` 子页（`AI 汇总` / `本机 DSH 模型` / `已配置`）；宿主首帧、宿主只读面板（`配置由平板应用管理` + 3 行 + 说明 + 无可编辑控件）、宿主 `模型` 节隐藏与其它设置存在、预设名单（`官方对话` / `Dots 模式`）。
- **最终不变式**：timeline 21 文件 sha、探针 sha、7/10/10 计数、`chat-sessions/` 缺失、平板 refs `main = origin/main = 06c124f…` 均与安装前一致；`dsh-home` 中 `user-patch.yml` 84 B（12-14 19:30）未改，`ohos-app-provider.patch.yml` **762 B**（21:55；基线 700 B，+62 B 与第三行 overlay 一致；**内容未读取**），`.ohos-app-provider-overlay.marker` 32 B；PC DSH 主进程仍为 PID **18092**（启动 2026-12-16 18:21:12），PC worktree `06c124f` 干净、`chat-sessions/` 缺失；PC overlay `applied=false` / `orphans=0`。文档 / 证据扫描未读密钥或偏好内容（仅目录清单、UI dump、截图、包信息）。

**I. `unverified` / 待办 / 下一步**

1. **真机只读冒烟步骤 b–e**：需用户解锁平板并保持亮屏（当前为皮套 / LID 休眠；代理不主动唤醒）；恢复后只读复测新建弹层、设置 / 模型页、宿主只读面板、宿主模型页隐藏、预设名单。
2. **provider 配额**：b70 本地回答 e2e 仍被 OpenCode Go 账户配额（`当前请求的额度已用尽`）阻断；seed 为一次性（手动保存 / 清除后置 `settled`），需用户充值或更换 provider / key 后重跑，验证本地回答 / 表格 / 发布 / PC 显示。
3. **PC DSH 重启**：PC 侧对端显示仍 `unverified-awaiting-user-restart`（运行中主进程 PID 18092 早于新 dist）；需用户自行重启 PC DSH。
4. **R-1 外部 ark clone**：`payload/host.js` 修复（sha `0161eef0…`）在该外部 clone 中仍未提交；owner 必须提交，否则干净重克隆 / 重置后再 `sync-payload` 会回退并重现 vc1000028 故障。
5. **b71 Phase B 未开始**：`chat.intent` / 按电脑授权 UI / dots 控制电脑 / 只读日程 B1 仅留下批计划；日程按用户裁定 B 保持不加只读。
6. **已接受 P3**：PC 鉴权失败后 `loginName` 未从 `seedState.settings.username` 回填（`client.js:1280`），仅该字段，不修；PC `getState` 失败改中性态直到重开设置（预期）。
7. **静态证据**：宿主上游 `模型` 页隐藏仅静态 / 测试证据；真机渲染 `unverified`（见 H）。`E_EMBEDDED_READONLY` 仅 RPC 错误，不进入模型可见工具错误面。

**J. 回滚 / 提交状态 / 证据指针**

- **状态**：落盘时 HEAD `06c5434`；b73 **68 条代码 / 测试路径**未提交（64 modified + 4 untracked；`git diff --cached` 为空）；模块 `mod-plugin-embedded-readonly` / `mod-app-copy-b73` / `mod-app-overlay-models-hide` / `mod-app-version-1000030` / `mod-b73-docs` 均待 Lead 提交（hash TBD）；本批文档（`VERIFICATION.md` §15.53、`MODULES.md` §1 五行 + §7.57、`CHAT-APP.md` §12 与现行标签、`UI-DESIGN.md` §12 追加、`CONTRACT.md` §2.3 登记）未 stage / commit / tag / push；未改代码 / 测试 / AppScope / `项目理解.md` / `.tmp`。
- **回滚**：按 `docs/MODULES.md` §7.57 的模块清单删除 / 还原（`dist` 必须随 `src` 同回滚并重新生成载荷；`.ets` 回滚后重新编译并重出 HAP；`app.json5` 改回 1000029 才能与已装机 vc1000030 区分）；文档提交前删除 §15.53、§7.57 与 §1 五行，回退 `CHAT-APP` / `UI-DESIGN` / `CONTRACT` 的 b73 增量；提交后按逆序 `git revert`（先文档，再版本 / overlay / copy / plugin）。
- **证据指针**（`.tmp` 为 git-ignored）：`.tmp/b73/{plugin,app,review,fix-p2,payload,build,device}/`（含 `review/{REVIEW,DELTA-REVIEW}.md`、`device/REPORT.md`、`app/EVIDENCE.md`）；设计 `.tmp/b71/INTEGRATION-MODEL.md`、日程裁定 `.tmp/b72/SCHEDULE-MODEL.md`；构建日志 `apps/arkui-schedule/.build-logs/build-20261217-214313.log`；日志 / 事实摘录 `.tmp/b73/build/{build-facts,unsigned-hap,signed-hap,sign-summary,leak-scan,git-status-after}.txt`。`项目理解.md` 由 Designer 维护，本批未改。

### 15.54 b74 批次：b71 Phase B 落地（chat.intent 应用桥 + 按电脑授权开关 + dots 预设级工具）（2026-12-18；append-only）

> 编号说明：§15.53 已是本文件最后一个小节，本节取下一个空号 **§15.54**，不重编、不改写 §15.1–§15.53。落盘时 HEAD `7f0cfb1`（== `origin/main`）；b74 的 **27 条代码 / 测试路径**在 worktree 未提交（13 modified + 14 untracked），`git diff --cached` 为空；模块 `mod-app-chat-intent-model` / `mod-app-intent-grants` / `mod-plugin-chat-intent-tools` / `mod-plugin-dots-preset-scope` / `mod-app-copy-b74` / `mod-app-version-1000031` / `mod-b74-docs` **均待 Lead 提交（hash TBD）**；本批文档只改授权文档，未 stage / commit / tag / push，未改代码 / 测试 / AppScope / `项目理解.md` / `.tmp`；文档车道未运行设备 / 网络 / 构建。
>
> **裁定（用户批准，2026-12-18）**：b71 Phase B 的 5 项设计全部获批准 —— ① 2 个工具 `chat_intent`（`action:create|prompt`）+ `chat_status`（`intentId?`），**不设**第 3 个 `chat_targets`；② 复用既有 `session.create` / `session.prompt` grant id，每台已配对电脑在 `设置 → 远程实例` 内两个开关，默认拒绝 / 关闭、无只读查看开关、重新配对 / 改地址时撤销；③ 只暴露 ack 可证事实（`acked` / `delivered` / `transcribed` / `published`；`accepted` 仅由 create / prompt 返回，绝不由它推导 delivered / failed；`delivered === acked`）；④ ArkTS HostBridge 能力 `chat.intent` + 插件内最小零依赖邮箱客户端（不 import `@dsh-ohos`，仅 dots 预设 scope）；⑤ 独立小模块 `mod-app-copy-b74` 改 `云端会话` → `同步会话` + `loginName` 回填；`DECLARED_DETAIL` 不变。日程保持在用户裁定 B「独立入口，暂不加只读」，本批不涉及。

**A. 范围与 Phase B 落地**

1. **Phase B（本批已实现）**：应用桥能力 `chat.intent`（目标 / 新建 / 继续 / 状态）、应用内按电脑授权开关（两开关）、插件 dots 预设级工具（`chat_intent` / `chat_status`，PC 上惰性）、`云端会话`→`同步会话` 残留与 PC `loginName` 回填、版本号 1000031 / 载荷 / 构建 / 签名。
2. **b73 Phase A 保持**：内嵌宿主只读 / 冻结行为不变 —— `E_EMBEDDED_READONLY`、`/dsh-dots/rpc` allowlist（`getState` / `chatPresetInfo` / `peerList` / `peerRead`）、只读设置面板、宿主模型页隐藏、**无 PC 侧插件代码改动**（`src/index.ts`、`src/rpc.ts`、`remote/**`、`sync/**`、`schedule/**` 与 `dist/index.js`、`dist/rpc.js` 未改）。
3. **无新仓库路径 / 上游补丁**：新增文件只有应用私有 `chat-intents.json`（仓库外）与插件 `chatIntent` 模块 / 预设行；应用仍是 `chat-declarations/`、`chat-prompts/`、`chat-acks/` 的唯一写者，电脑插件不改写这些目录。
4. **日程**：维持用户裁定 B（独立入口，暂不加只读）；本批不涉及日程工具 / 只读日程。

**B. 插件：chatIntent 模块 / 预设行 / 依赖门（`packages/dsh-dots/**`）**

- **新增源文件**：`src/chatIntent/types.ts`、`src/chatIntent/mailbox.ts`、`src/chatIntent/tools.ts`；已重建 `dist/chatIntent/{types,mailbox,tools}.js`（重建后再次 `node scripts/build.mjs` 零哈希差异）。
- **邮箱客户端**：零依赖 Node 文件邮箱实现 `.req` → `.done` / `.fail`、双编码 `result`、15 s 默认超时、串行化、50 ms 轮询；不 import `@dsh-ohos`；仅在 `DSH_OHOS_MAILBOX` 存在时工作。
- **环境门**：`DSH_OHOS_MAILBOX` 缺失 / 空白 → 模块惰性（零工具、零 ctx 访问、零 fs I/O，PC 行为不变）；存在 → 经传入 `ctx` 恰好注册两个工具 `chat_intent` / `chat_status`。
- **工具面**：`chat_intent` 参数 `action`（`create|prompt`）+ 目标 / 标题 / 会话 / 正文 / 幂等编号；`chat_status` 参数 `intentId?`；中文描述与固定渲染，`accepted` 绝不暗示 delivered / failed；错误渲染 `意图请求未受理：<code>\n<message>` / `状态查询未受理：<code>\n<message>`；`chat_status` 超时 / 无回执文案 `没有回执只表示尚未证明送达，不代表失败。`；日志警告精确匹配后渲染 `警告：<固定句>`。
- **预设级 scope**：`cordis.patch.yml` 在 **dots 预设 `plugins`** 内（compaction 之前）新增 `- id: chat-intent-tools` / `name: 'dsh-dots/chat-intent-tools'`；chat / standard 预设不变；`package.json` 新增导出 `./chat-intent-tools`。依赖上游 scope 链（chat / standard 看不到工具）属上游 / 设备级，`unverified`。
- **内嵌冻结不变**：allowlist、`E_EMBEDDED_READONLY`、无远程模块 / 日程工具 / v2 运行时等 b73 行为未改；不读取 / 不写入插件侧死文件 `dots-instances.json`、`instance-grants.json`。

**C. 应用桥 `chat.intent` 与幂等日志（`mod-app-chat-intent-model`）**

- **注册**：`entry/src/harmony/ets/services/embeddedHostCapabilities.ets:7,188` import 单例 `chatIntentService` 并调用 `chatIntentService.handle(args, context)`（实例方法）；在 `image.normalize` 之后、未实现能力块之前注册；能力清单 **8 已实现 + 7 待实现 = 15**，`chat.intent` 最后；仅内嵌宿主在 `node::Start` 前注册。
- **API（固定中文错误；handler 永不抛）**：

| action | 参数 | `ok:true` 结果 |
| --- | --- | --- |
| `targets` | `{}` | `{ok:true, action:'targets', targets:[{instanceId,name,canCreate,canPrompt}]}`（仅已配对行；能力按调用时有效 grant 现算，无 URL / token / 可达性断言、无缓存） |
| `create` | `{targetInstanceId,title,intentId,kind:'dots'}` | `{ok:true, action:'create', intentId, target:{instanceId,name}, declarationId, accepted:true}` |
| `prompt` | `{targetInstanceId,sessionId,text,intentId}` | `{ok:true, action:'prompt', intentId, target:{instanceId,name}, promptId, sessionId, accepted:true}` |
| `status` | `{intentId?}` | 带 id：`{ok, action:'status', intentId, intentKind:'create'|'prompt', target, accepted:true, declarationId?, published?, promptId?, sessionId?, acked?, delivered?, transcribed?}`；不带 id：目标 + `recent`（有界 20） |

- 统一错误信封 `{ok:false, error:{code,message}}`，固定中文文案：`E_INTENT_BAD_ARGS` 请求参数不正确；`E_INTENT_TARGET_UNKNOWN` 找不到这台电脑；`E_INTENT_TARGET_NOT_PAIRED` 这台电脑还没有配对；`E_INTENT_NOT_GRANTED` 平板应用还没有授予 Dots 这项权限；`E_INTENT_SESSION_UNKNOWN` 找不到这个会话；`E_INTENT_SESSION_NOT_DOTS` 这个会话不是 Dots 会话；`E_INTENT_ID_REUSED` 这个意图编号已经用于另一条请求；`E_INTENT_JOURNAL_UNAVAILABLE` 本机意图记录不可用；`E_INTENT_BUSY` 上一条请求还在处理，请稍后再试；`E_INTENT_WRITE_FAILED` 写入共享仓库失败，没有创建任何东西。插件侧另有 `E_INTENT_BRIDGE_UNAVAILABLE`（本机 DSH 与平板应用桥当前不可用）。全部在 `docs/CONTRACT.md` §2.3 登记（能力 / RPC-only 登记）并在 `docs/FAILURE-MODES.md` §14 记录。
- **校验（fail-closed）**：`targetInstanceId` 匹配 `inst-16hex`、存在于 `instances.json` 且已配对（`token` + `pairingInstanceId` 或 TLS 指纹）；`create` 需有效 `session.create`、`prompt` 需有效 `session.prompt`（经既有 `isGranted` 现查）；`title` 走 `titleProblem`；`text` 走 `textProblem`；`prompt` 的 `sessionId` 匹配 `tab-16hex` 且有 Dots 证据（`chat-declarations/<id>.json` kind dots / 待处理声明日志 kind dots / 已发布 `chats/<id>/session.jsonl` 的 `agentPreset:'dots'`）；回放前重新校验目标 / 配对 / grant / 会话。
- **幂等日志**：`<filesDir>/chat-intents.json`（仓库外，原子 tmp → 回读 → rename → 回读，持久，version-1 信封，有界 200）；同 id + 同载荷回放不二次写；不同载荷 `E_INTENT_ID_REUSED`；日志损坏 fail-closed `E_INTENT_JOURNAL_UNAVAILABLE`（写前拒绝）；store 写成功后日志追加失败 → 返回 accepted + 非致命 `journalWarning` 逐字 `意图已写入，但本机幂等记录没有写成；重试同一请求可能再写一次`（重试重复写残余，插件精确等值透传并经渲染行告知模型）。
- **唯一写者**：`chatIntentService.handle` 只调用既有 `chatDeclarationStore.declare(title,'dots')` 与 `chatPromptStore.send(sessionId,text)`；应用仍是仓库唯一写者，宿主工具不写 `chats/`、`chat-declarations/`、`chat-prompts/`、`chat-acks/`；服务无日志 / 无密钥输出；`chatDeclarationStore.ets` / `chatPromptStore.ets` 仅导出既有 `REASON_BUSY` 以做 `E_INTENT_BUSY` 映射（无语义变更）。
- **已接受 P3（行为未改）**：`status` 带格式合法但未知的 `intentId` → `E_INTENT_BAD_ARGS`；读动作异常经外层 catch → `E_INTENT_WRITE_FAILED`；`journalWarning` 重试重复写残余（现已透传显示）。

**D. 授权开关与文案（`mod-app-intent-grants` / `mod-app-copy-b74`）**

- 新增 `model/instanceGrantUi.ts`（配对谓词、确定性 grantId `dots-<instanceId>`、工具映射、开关计划、rekey 撤销规则、typed 失败文案）；`pages/panes/InstancesPane.ets` 仅在可配置 + 已配对行渲染两个开关：**`允许 Dots 在电脑上新建会话`**（`session.create`）与 **`允许 Dots 继续已创建的 Dots 会话`**（`session.prompt`），默认关闭；两开关均关 = 撤销；写失败显示 typed 原因并重读 store 事实；修改电脑地址 / id（rekey）与删除时撤销；未配对行无开关；无只读查看开关；复用既有 `instance-grants.json` / `instanceGrantStore`，无新 store / 工具 id；插件死存储不读不写；可选的 `LocalDshPane` 摘要行跳过。
- 文案：`pages/Chats.ets:723`、`pages/ChatDetail.ets:127` 的 `云端会话` → `同步会话`；`DECLARED_DETAIL`（`已在本机创建；内容会随后台同步到达`）不变。PC 设置 `loginName` 在鉴权失败后从 `seedState.settings.username` 回填（`packages/dsh-dots/src/client.js` 初始化 + `dist/client.js` 重建；独立 C5 测试）。新增测试 `tools/test/copyLabelsB74.test.mjs`、`instanceGrantUi.test.mjs`、`tools/test/chatIntent.test.mjs`。
- 版本：`AppScope/app.json5:5` `versionCode` 1000030 → **1000031**（`mod-app-version-1000031`）。

**E. 独立评审与修复 / 构建历史**

- `review-b74`（`.tmp/b74/review/REVIEW.md`）：**FAIL**。P1：`embeddedHostCapabilities.ets:188` 调用不存在的静态 `ChatIntentService.handle`（注册无效 + 构建破坏）及 ArkTS 联合类型 `.code` 未收窄（`chatIntentService.ets:102,230`），且新静态测试把 bug 钉住；P2：插件 sanitizer 丢弃 `journalWarning`；P3：`status` 未知 id → `BAD_ARGS`（接受）、读异常 → `WRITE_FAILED`（接受）、`journalWarning` 重试残余（接受）。
- 修复车道 `fix-b74-p1p2`（`.tmp/b74/fix/REPORT.md`）：改用单例 `chatIntentService.handle(args, context)`；显式类型断言 `(parsed as IntentArgsFail).code` / `(parsed as IntentArgsOk).args`、`(decision as IntentWriteDecisionFail).code`、`const accepted: IntentWriteDecisionOk = decision as IntentWriteDecisionOk`；静态测试更新并加强守卫；插件新增冻结常量 `INTENT_JOURNAL_WARNING`（精确等值透传 + schema + `警告：` 渲染行）、伪邮箱测试 CI-14、应用源文等值守卫 CI-15，重建 dist。
- 修复车道 `fix-b74-import`（`.tmp/b74/fix2/REPORT.md`）：首次构建报缺 `IntentArgsResult` 导入（`chatIntentService.ets:103`）；在 `:51` 的 import type 名单补上；审计 8 份 b74 `.ets` 的 275 个具名导入（0 缺失）；新增导入守卫测试（`chatIntent.test.mjs:941,976`）；定向 66/66、全量 4268/4268。
- `review-b74-fix`（`.tmp/b74/review/DELTA-REVIEW.md`）：**PASS-WITH-NOTES**；P1 / P2 已修；N1 ArkTS 构建须由 release 车道复跑（当时未跑）；N2 freshness 证据偏薄（评审已独立核验 dist 内容）；N3 修复报告行号漂移；N4 三项 P3 未变且已记录。
- 构建历史：① `build-20261218-194644.log` 失败（3 个 ArkTS 错误：两处联合 `.code` + 静态 `handle`）；② `build-20261218-202505.log` 失败（1 个：缺 `IntentArgsResult` 导入）；③ `build-20261218-203638.log` 成功（见 G）。
- 载荷：release2 刷新后校验通过并在失败构建前完成（`verify-embedded-payload` ok）；release3 复核载荷与预期一致、未再刷新。

**F. 门禁 / 测试（最终树）**

| 门 | 结果 | 证据 |
| --- | --- | --- |
| 应用 `tsc` | exit 0 | `.tmp/b74/app/`（fix2 `tsc.out`） |
| 应用定向 | **66 tests / 12 suites / 66 pass / 0 fail / 0 skipped**（`chatIntent` / `instanceGrantUi` / `copyLabelsB74`） | `.tmp/b74/fix2/app-targeted.out` |
| 应用全量 | **4268 tests / 597 suites / 4268 pass / 0 fail / 0 skipped**；`OH3` + `OH3b` 通过 | `.tmp/b74/fix2/app-full-suite.out` |
| 应用 RED | 实现前 6 fail / 1 pass（新测试；缺新模型与文案） | `.tmp/b74/app/red-targeted.out` |
| 应用测试改写 | 既有测试 **0 改写**（仅新增测试文件） | `git status --porcelain=v1` |
| `validate-app` | **8/8**（JSON 72、相对导入 789、main 静态 1059、页面 12、rawfile/git 2） | `.tmp/b74/fix2/validate-app.out` |
| overlay | `applied=false` / `orphans=0` | `.tmp/b74/fix2/overlay-status.out` |
| 插件 RED | 24 tests / 9 pass / 15 fail（实现前） | `.tmp/b74/plugin/red-targeted.out` |
| 插件定向 | **26 tests / 26 pass / 0 fail / 0 skipped**（CI-14 / CI-15 后） | `.tmp/b74/fix/plugin-targeted`（评审复跑 26/26） |
| 插件全量 | **1476 tests / 1471 pass / 0 fail / 5 skipped**；`TGR-04` 通过 | `.tmp/b74/fix/plugin-full-suite.out` |
| 插件测试改写 | 仅 `preset-dots-row.test.mjs`（d）2→3 additive 与 `client-git-username.test.mjs` C5 回填 additive（未删 / 未放宽断言） | `.tmp/b74/review/DELTA-REVIEW.md` |
| 插件 dist | `dist/chatIntent/{types,mailbox,tools}.js` 已重建；二次重建零哈希差异；`dist/client.js` 与 `src/client.js` 一致 | `.tmp/b74/plugin/dist-freshness.out`、`.tmp/b74/fix/REPORT.md` |

**G. 载荷 / Rule-9 构建 / 签名（vc1000031）**

| 项 | 事实 |
| --- | --- |
| 载荷 refresh | 原 b73 载荷 99,799,300 B / 19,987 成员 / `8903679c…` → 最终 **99,810,105 B / 19,990 成员 / 353,715,441 成员字节 / sha256 `6e1fe0222ea415cdcdab642f3e6e4c3ab70595142336cb616fa125b74c40bad1`**；`dsh.version` 行 `6e1fe022… 19990 353715441 2026-12-18T12:21:03.705Z`；tar 差异 vs 原版：新增 `dist/chatIntent/{mailbox,tools,types}.js`，变更 `dsh-dots/{cordis.patch.yml,dist/client.js,package.json}` |
| stage `cordis.patch.yml` | 合并结果 sha256 `2e3c943a9ef70f788b4564374076bc795cc519407ca3c80a96094b4243b7eb5b`（含仓库行 + stage-only `allowLocalRepo: true`） |
| `host.js` / 校验 | `host.js` 保持 9167 B / sha256 `0161eef0ac1d4ee137f64f988dc46e2261a4587aabf033f102667d1a94c8b55a`（clone 载荷 / clone resfile / app resfile）；`verify-embedded-payload` ok（`dots.compared=95`、`expectedLocalDelta` = stage cordis） |
| Rule-9 构建 | 日志 `apps/arkui-schedule/.build-logs/build-20261218-203638.log` **110,486 B**；`CompileArkTS` **EXECUTED 20 s 540 ms**（`UP-TO-DATE` 0）；`BUILD SUCCESSFUL in 51 s 170 ms`；42 tasks（26 executed / 16 up-to-date）；0 ERROR；载荷对账通过；overlay 4 / 13 应用并还原；包装器 verify ✓、exit 0 |
| 版本 | `AppScope/app.json5:5` `versionCode` 1000030 → **1000031**（`mod-app-version-1000031`） |
| 未签名 HAP | **152,594,580 B / 47 条目 / sha256 `950f43a80ce3d08f1c3fa91594f5c96386f00190d8a7f6ff0657fe1f868b5e47`** / mtime 2026-12-18T12:37:19.160Z / vc1000031 / 内嵌载荷 `6e1fe022…` / `host.js` `0161eef0…` |
| 签名（v1 legacy 仅复现） | attempt 1 按文档失败（未打印口令）；attempt 2 exit 0；泄露 v1 key 警告逐字保留（PowerShell 换行包裹）；泄露扫描 `.tmp/b74` **653 文件 / 0 命中** |
| 已签名 HAP | **152,671,747 B / 48 条目 / sha256 `ed189f5fbee0f2255989205fbabe02c8758f9169d93fc8f18951d79e99039ebd`** / mtime 2026-12-18T12:39:13.527Z / vc1000031 / 内嵌载荷 `6e1fe022…` / `host.js` `0161eef0…`；**未复制到 `dist-harmony`** |

**H. 真机（vc1000030 只读冒烟 / QUOTA；vc1000031 安装与 Home/rail / 授权开关 / 模型 / 内嵌宿主只读面板 smoke 已 PASS）**

- **b73 冒烟步骤 b–e（vc1000030，`.tmp/b74/device/REPORT.md`）：PASS**。`设置 → 模型` 页面标题 `模型`，含 `本机 DSH 模型` → `已配置` 与 `AI 汇总`；设置根页四行 `同步仓库` / `远程实例` / `数据导入导出` / `模型`；新建弹层标题 `在电脑上新建会话` + 选项 `官方对话` / `Dots 模式` + `取消`（未创建会话）；内嵌宿主首帧可开；宿主预设名单 6 项含 `官方对话` / `Dots 模式`；宿主 `同步会话` 对端页 3 行只读；宿主设置导航 `通用设置` / `内置插件` / `Agent 预设` / `Git 凭据` / `插件市场` / `DSH-dots`，**无 Models 节**；`DSH-dots` 只读面板 `配置由平板应用管理` + 3 行 + 说明、无可编辑控件。
- **配额仍阻断（vc1000030）**：`.tmp/b74/device/REPORT.md` 在 19:18–19:19 以一条 `官方对话` 消息实测 → `处理失败` / `本轮运行失败当前请求的额度已用尽` / code `QUOTA`，无回答、无表格；`.tmp/b74/device2/REPORT.md` 19:26–19:28 复核 `本机 DSH 模型` 为 `已配置`，新建 `官方对话` 一条消息（19:27:36 发送一次）仍 `QUOTA`；`.tmp/b74/device3/REPORT.md` 20:08–20:16 查明 **只有 `AI 汇总` 有 `测试` 按钮**（可见 `成功 · 2272ms`），**`本机 DSH 模型` 子页无 `测试` 按钮**（仅有 `选择` / `保存` / `清除` + 披露句）；执行一次授权干净重启（`aa force-stop` + `aa start`；旧 pid 45675 → 新 pid 50132；overlay 762 B 于 2026-12-18 20:11 重写），20:14:42 新建 `官方对话` 发送一条消息仍 `QUOTA`，按指令停止；未发布（`chat-sessions/`、`peer-export/` 缺席；平板 refs `a39eb3e…`）。
- **不变式（device3 最终）**：时间线 21 文件 manifest sha `1595d03a5b64808b1a9a147b9c4f02b832bbba6e73d49de4a555065f0adf2b37`，探针 sha `b8b54c91562cd3e4aa69248a29a71684b2cf4b5089a00c96630f10392a639959`，计数 `chats=7 / chat-prompts=10 / chat-acks=10` 均与基线相同；PC DSH PID **18092**（启动 2026-12-16 18:21:12，未重启）→ 对端显示 `unverified-awaiting-user-restart`。
- **诊断 / 下一步（用户动作，非车道动作）**：需在 **`设置 → 模型 → 本机 DSH 模型`** 子页重新输入并 `保存` key，然后完全退出并重开应用（`AI 汇总` 的 `测试` 不触发复制，一次性 seed 已 `settled`；`AI 汇总` 与 `本机 DSH 模型` 是否同一 key、是否点过 `保存` 属 `unverified`）；或 provider 账户本身仍配额受限。
- **vc1000031 真机安装 / smoke（`.tmp/b74/device4/REPORT.md`）：PASS**。预检：目标可达、应用 Home 前台、被动布局 0 个锁屏 / 密码节点、电量 92%（`PowerManager` 起始 `DIM Reason: 1`、最终 `AWAKE`），已装 vc1000030。签名 HAP `ed189f5f…` / 152,671,747 B 安装前重算一致；单次 `install -r` exit **0**（`msg:install bundle successfully.` / `AppMod finish`）。版本 **1000030 → 1000031**；`updateTime` 1797515670304 → **1797598002023**；`installTime` 1794720327159 / `firstInstallTime` 1794719972407 不变。不变式：timeline 21 文件 manifest sha `1595d03a…`、探针 sha `b8b54c91…`、计数 7/10/10 在安装前 / 安装后 / 最终均相同，`chat-sessions/` 与 `peer-export/` 缺席。Smoke：**Home / rail PASS**（rail `本机 DSH` / `日程` / `远程 DSH` / `设置`，面板 `本机 DSH`、`打开本机 DSH`、`本机 DSH 已就绪`、`在电脑上新建会话`、`同步会话（只读）` 3 行未变）；**授权开关 PASS**（已配对行 `desktop-pvrp3qs` 两开关 `允许 Dots 在电脑上新建会话` / `允许 Dots 继续已创建的 Dots 会话` 默认 **OFF**；首开关 ON 回读 ON、另一保持 OFF，OFF 回读 OFF；系统 Back→重开 `远程实例` 两开关均 OFF；未配对行 `远程实例` 无开关；helper 说明文案逐字为 `只允许本机 Dots 模式通过共享仓库在这台电脑上新建 / 继续由本机创建的 Dots 会话；异步生效，不会读取或控制电脑上其它会话。电脑需运行本机 DSH 并同步同一仓库。`；ON→OFF 后 Home `dots 权限（只读）` 行变为 `没有可控制的目标实例；命令工具 session.prompt 未授予。`；无 `发指令` / 远程命令，两开关留 OFF）；**`模型` PASS**（根页 `模型` 行 + `模型` 页标题；`本机 DSH 模型` 行 `已配置`；`AI 汇总` 状态 `未测试`；未点 key / `保存` / `清除` / `测试`）；**内嵌宿主只读面板 sanity PASS**（宿主加载；设置导航 `通用设置` / `内置插件` / `Agent 预设` / `Git 凭据` / `插件市场` / `DSH-dots`，无 Models 导航；`DSH-dots` 只读面板 `配置由平板应用管理` + 3 行 + 说明，无可编辑控件）。最终：vc1000031、pid 56283、`AWAKE`、电量 91%，停在 Home；overlay 762 B（mtime 2026-12-18 20:47，宿主启动时重写）、`user-patch.yml` 84 B 未改、marker 32 B；平板 refs `a39eb3ea734bc140a258ad0bd09a06dfeb5a8f8e`；PC 主进程 PID 18092（启动 2026-12-16 18:21:12）未变 → 显示仍 `unverified-awaiting-user-restart`；PC worktree 干净 `a39eb3e`、overlay `applied=false` / `orphans=0`。

**I. `unverified` / 待办**

1. **代理工具端到端**：dots 预设内模型实际看到 / 调用 `chat_intent` / `chat_status` → 应用写声明 → PC 采纳 → prompt → ack / 转录，以及 chat / standard 预设看不到工具 —— 依赖上游 scope 与可用模型 provider；当前被 `QUOTA` 阻断，`unverified`。
2. **vc1000031 安装 / 授权开关 smoke——已 PASS**（`.tmp/b74/device4/REPORT.md`，见 H）；仍 `unverified`：授权开关跨**应用进程重启**的持久（仅验证同进程 Back→reopen）、写失败 typed 重读、rekey 撤销、Home `已配置` 状态呈现。
3. **发布 / PC 显示**：`chat-sessions/` 发布与 PC 对端显示未跑（QUOTA 阻断）；PC DSH 需用户重启才加载当前 dist（PID 18092 早于构建）。
4. **R-1 外部 ark clone**：`payload/host.js` 修复（sha `0161eef0…`）在外部 clone 中仍未提交；owner 须提交，否则干净重克隆 / 重置后再 `sync-payload` 会回退。
5. **邮箱 / 桥运行时**：`.req` / `.done` / `.fail`、15 s 超时、串行、双编码行为仅有伪邮箱测试；真实桥与 `chat.intent` 邮件往返未运行（`unverified`）。
6. **已接受 P3**：`status` 未知合法 id → `E_INTENT_BAD_ARGS`；读动作异常 → `E_INTENT_WRITE_FAILED`；`journalWarning` 重试重复写残余；多平板共享 `tab-` 命名空间边界不变（无按平板 owner id）；插件 `LOCAL PANE` 摘要行未做。
7. **R-1 / 日程**：日程按用户裁定 B 保持排除。

**J. 回滚 / 提交状态 / 证据指针**

- **状态**：落盘时 HEAD `7f0cfb1`；b74 **27 条代码 / 测试路径**未提交（13 modified + 14 untracked），`git diff --cached` 为空；`mod-app-chat-intent-model` / `mod-app-intent-grants` / `mod-plugin-chat-intent-tools` / `mod-plugin-dots-preset-scope` / `mod-app-copy-b74` / `mod-app-version-1000031` / `mod-b74-docs` 均待 Lead 提交（hash TBD）；本批文档（`VERIFICATION.md` §15.54、`MODULES.md` §1 七行 + §7.58、`CHAT-APP.md` §13、`CHAT-SEND-PATH.md` 追加、`CHAT-SYNC.md` 追加、`REMOTE-INSTANCES.md` 追加、`FAILURE-MODES.md` §14、`CONTRACT.md` §2.3 登记、`UI-DESIGN.md` 追加、`DATA-CONTRACT*.md` 无变化说明）未 stage / commit / tag / push；未改代码 / 测试 / AppScope / `项目理解.md` / `.tmp`。
- **回滚**：按 `docs/MODULES.md` §7.58 的模块清单删除 / 还原（`dist` 须随 `src` 同回滚并重新生成载荷；`.ets` 回滚后重新编译并重出 HAP；`app.json5` 改回 1000030 才能与已装机 vc1000030 区分）；文档提交前删除 §15.54、§7.58 与 §1 七行，回退各文档追加；提交后按逆序 `git revert`（文档 → 版本 / copy / preset / plugin tools / grant UI / intent model）。
- **证据指针**（`.tmp` 为 git-ignored）：`.tmp/b74/{app,plugin,review,fix,fix2,release2,release3,device,device2,device3,device4}/`（含 `PHASE-B-PLAN.md`、`app/EVIDENCE.md`、`plugin/EVIDENCE.md`、`review/{REVIEW,DELTA-REVIEW}.md`、`fix/REPORT.md`、`fix2/REPORT.md`、`release2/REPORT.md`、`release3/REPORT.md` + `unsigned-hap.txt` / `signed-hap.txt`、`device*/REPORT.md`）；构建日志 `apps/arkui-schedule/.build-logs/build-20261218-203638.log`（失败：`build-20261218-194644.log`、`build-20261218-202505.log`）；设计 `.tmp/b71/INTEGRATION-MODEL.md`。`项目理解.md` 由 Designer 维护，本批未改。

### 15.55 b75 批次：A 电脑非密钥配置镜像 + B 手动从「AI 汇总」重新带入（2026-12-18；append-only）

> 编号说明：§15.54 已是本文件最后一个小节，本节取下一个空号 **§15.55**，不重编、不改写 §15.1–§15.54。落盘时 HEAD `10c277d`（== `origin/main`）；b75 的 **21 条代码 / 测试 / 版本路径**在 worktree 未提交（16 modified + 5 untracked；含 `apps/arkui-schedule/AppScope/app.json5`），`git diff --cached` 为空；模块 `mod-app-model-refresh-b75` / `mod-app-pc-mirror-apply-b75` / `mod-plugin-config-mirror-b75` / `mod-app-version-1000032` / `mod-b75-docs` 均待 Lead 提交（hash TBD）；本批文档只改授权文档（`VERIFICATION.md` 本节、`MODULES.md` §1 五行 + §7.59、`CHAT-APP.md` §14、`CHAT-SYNC.md` Stage 4、`DATA-CONTRACT-v2.md` b75 追加、`DATA-CONTRACT.md` b75 追加、`CONTRACT.md` §2.3、`FAILURE-MODES.md` §15、`UI-DESIGN.md` 追加），未 stage / commit / tag / push；文档车道未改代码 / 测试 / AppScope / `项目理解.md` / `.tmp`；未运行设备 / 网络 / 构建。
>
> **裁定（用户，2026-12-18）**：用户在 `.tmp/b75/CONFIG-SYNC-MEMO.md` 的两个决定中选择 **BOTH**：**B** 手动从「AI 汇总」重新带入本机 DSH 模型 + **A** 电脑只发布非密钥配置镜像并由应用手动应用；API Key 永不进仓库；选项 C（加密封存密钥进仓库）否决。

**A. 范围与落地**

1. **B（应用，已实现）**：`设置 → 模型 → 本机 DSH 模型` 子页增加显式按钮 `从「AI 汇总」重新带入` + 帮助文案；仅在用户点击时读取**已保存**的「AI 汇总」配置，经既有 `mapAiSourceToEmbeddedDraft` + `validateEmbeddedProvider` 映射 / 校验后覆盖 `providerId/model/baseURL/apiKey` 并置 `aiSeed='settled'`。没有自动执行 / 定时器 / 轮询；「AI 汇总」store 只读；密钥不进日志 / UI / 返回值。
2. **A（应用 + 插件，已实现）**：同一子页增加显式按钮 `从电脑同步模型配置` + 帮助文案；平板只读本地工作副本 `<filesDir>/git-repo/config/nonsecret.json`，只应用 `providerId/model/baseURL`，要求本机已保存 API Key 且绝不读写 / 覆盖 key。PC 插件在既有 v2 5 分钟同步周期内只读本机 profile 的 `cordis.patch.yml`，写出严格 canonical 的非密钥镜像 `config/nonsecret.json`；仓库结构新增此唯一字面路径，PC 插件唯一写者、应用只读。
3. **版本**：`AppScope/app.json5:5` `versionCode` 1000031 → **1000032**（`mod-app-version-1000032`）；release1 产物已被 release2 重建取代。
4. **安全边界不变**：API Key 始终只存设备本地；镜像无 key / headers / 凭据 / 插件 / MCP；应用上传范围与桥提交白名单照旧排除 `config/**`；内嵌宿主 allowlist / 预设 / 工具 / RPC 不变；`devices/**` 旧配置快照不动。

**B. B 应用（`mod-app-model-refresh-b75`）**

- **控件与文案**（`pages/LocalProvider.ets`）：按钮标签 `从「AI 汇总」重新带入`；帮助文案逐字 `从「AI 汇总」自动带入本机 DSH 模型仅在首次未配置时执行一次；之后修改「AI 汇总」不会自动同步，需先在「AI 汇总」填写并保存，再点『从「AI 汇总」重新带入』。「AI 汇总」的「测试」只检查该处表单/存储，不代表本机 DSH 宿主已使用该配置；退出应用并重新打开后生效。`
- **行为**（`embeddedProviderSeed.ets` 的 `reimportFromAiSummary` + `embeddedProvider.ets` 的 `applyAiReimport`，共用回滚安全事务）：仅显式点击；每次用 `settingsStore.load(context)` 读取**已保存**的「AI 汇总」，不读未保存表单；只读该 store；有效源覆盖 `providerId/model/baseURL/apiKey` 并将 marker 置 `settled`（自动 seed 此后不会触发；即使此前已 `settled` / 已配置，显式操作仍允许；源有 key 时覆盖 key）；无效 / 不完整源 → 逐字 `未带入：AI 汇总配置不完整或不支持，请先在「AI 汇总」填写并保存。`；读取失败 → 逐字 `读取「AI 汇总」配置失败，未带入；请稍后重试。`；写入 / 回滚失败 → 逐字 `写入本机 DSH 模型配置失败，未带入；请稍后重试。`；失败零写入；成功 → 逐字 `已从「AI 汇总」重新带入本机 DSH 模型；退出应用并重新打开后生效。`
- **事务 / 回滚（`writeProviderRecord` / `restoreProviderRecord`）**：先快照全部 5 个原始值（`providerId/model/baseURL/apiKey/aiSeed`）→ 写入 → 回读校验 → 任一 put / flush / 回读失败则尽力恢复旧 5 值并返回 false，绝不报成功；B `replaceKey=true`，A `replaceKey=false`；既有 `save` / `applySeed` 语义不变。
- **未改文案 / 边界**：自动 seed 披露句 `当前模型与 API Key 首次从「AI 汇总」复制，仅在本机使用、未上传；清除后不会自动再次复制。` 仅在 marker `seeded` 时显示，逐字不变；行状态仍 `已配置` / `未配置`；DSH 子页仍无 `测试`（「AI 汇总」的 `测试` 只检查该处表单 / 存储，不代表宿主已使用该配置，需要时显式点击 B 或手动保存）。

**C. A 应用（`mod-app-pc-mirror-apply-b75`）**

- **路径 / schema**：只读 `<filesDir>/git-repo/config/nonsecret.json`（只读；不触发同步、无定时器、应用绝不写它）；严格 schema：恰好 6 键 `{schemaVersion:1,source:'pc-dsh',updatedAt:ISO-8601 ≤64 字符,providerId:null|^[A-Za-z0-9._-]{1,64}$,model:null|^[\x21-\x7E]{1,128}$,baseURL:null|^https?://[^\s@?#]+$ ≤512}`，UTF-8 ≤1024 字节；额外键 / headers / 凭据 / 插件 / MCP 等一律按「格式不正确」拒绝。解析器 `baseURL` 正则大小写不敏感（`/^https?:\/\/[^\s@?#]+$/i`，IMP-12），接受写者可能输出的 `HTTPS://…`；应用后经既有 `validateEmbeddedProvider` / `normalizeBaseURL` 归一（方案 + 主机小写、保留路径，如 `HTTPS://Example.test/v1` → `https://example.test/v1`）。
- **拒绝矩阵（逐字，UI 级静态中文，非 RPC 码 / 非新 `E_` 码）**：
  - 镜像缺失 → `电脑还没有同步可用的模型配置（需在电脑更新并运行同步插件并同步共享仓库）。`
  - 读取失败 → `读取电脑同步的模型配置失败，未应用。`
  - 格式 / schema / 超 1024 B 错误 → `电脑同步的模型配置格式不正确，未应用。`
  - 本机尚无 API Key → `请先在本机 DSH 模型保存 API Key，再应用电脑配置。`
  - 提供方不在平板支持范围 → `电脑当前的模型提供方不在平板支持范围内（仅支持 deepseek、opencode-go、codex、openrouter、custom），未应用。`（必须**恰好**是 `deepseek` / `opencode-go` / `codex` / `openrouter` / `custom` 之一；`dsh-opencode-go` / `deepseek-official` 也被拒绝；不回显不可信 id）
  - 组合未过本机校验 → `电脑同步的模型配置未通过本机校验，未应用。`
  - 写入 / 回滚失败 → `写入本机 DSH 模型配置失败，未应用；请稍后重试。`
  - 成功 → `已应用电脑同步的模型配置：<providerId> / <model>；退出应用并重新打开后生效；API Key 仍只存本机。`；仅应用 `providerId/model/baseURL` + marker `settled`；本机 API Key 必须已存在且保持不变（`replaceKey=false`）；预设 / 自定义归一沿用既有校验；无自动应用 / 覆盖。
- **提交范围不变**：应用上传范围原已排除 `config/**`；`git-bridge.js` 提交白名单不含该路径；`protect` 过滤不变；IMP-10 静态守卫；真 git 测试 FF-15 证明远端新增 `config/nonsecret.json` 的 pull 被接受 / checkout 成功，而应用 `addCommit` 拒绝该路径（应用永不写），后续提交仍保留镜像逐字节。

**D. A 插件（`mod-plugin-config-mirror-b75`）**

- **新文件 / 路径**：新增 `packages/dsh-dots/src/sync/configMirror.ts` + 重建 `dist/sync/configMirror.js`；仓库路径字面量 **`config/nonsecret.json`**；canonical JSON 固定键序 `schemaVersion,source,updatedAt,providerId,model,baseURL`、单行紧凑 + 恰好一个结尾 LF、≤1024 B；PC 插件唯一写者，应用只读。
- **只读提取**：仅打开 `<profileDir>/cordis.patch.yml`：`agent-default-model.config.provider` → `providerId`、`.model` → `model`、匹配 provider 块（`llm-pi-ai` 的 `config.providers[providerId]` 或插件行 `id/name === providerId`）的 `baseURL`/`baseUrl` → `baseURL`；不做 id 映射；不读取 / 不输出 headers / `apiKeyEnv` / 密钥 / 凭据；`.credentials.yaml` 从不打开；非法字符 / 形状 → `null`；文件缺失 / 不可读 / 畸形或没有 `agent-default-model` 行 → skip（保留旧镜像、不抛错、不记录密钥）；行可读但字段缺失 / 非法 → 字段置 `null`；真实 PC profile 侦察结果：`providerId=dsh-opencode-go`、`model=deepseek-v4.1-flash`、`baseURL=null`（非密钥事实；内嵌阶段 skip）。
- **周期 / 提交门**：在既有 PC v2 5 分钟周期、唯一 commit + push 之前运行（`CycleOptions.configMirror`；`sync/bootstrap.ts` 的 `configMirror` 阶段工厂，`profileDir` 由 `index.ts` 传入）；原子 tmp → 校验 → rename；`updatedAt` 仅在 provider/model/baseURL 实际变化或既有文件非严格 schema 时更新（无每周期空转提交）；阶段失败 / skip 绝不影响时间线同步；内嵌宿主直接 no-op（v2 不挂载 + 额外 `DSH_OHOS_APP_REPO_DIR` 守卫）；无新定时器 / RPC。提交门（`sync/cycle.ts`）只接受字面路径 `config/nonsecret.json`；其它 `config/*`、`.bak`、路径穿越、`devices/**` 拒绝；镜像内容额外 fail-closed 校验（归属 / ahead `isOursCommit` / `describePendingOwnership` 缺合法镜像 blob 即不算 ours；`gitPort.aheadCommits` 只读读取 blob；周期提交前剔除非法镜像）；既有 timeline / chats / acks 规则不变；`devices/` 旧路径不动；`NOT_SYNCED_MESSAGE` 同步点名字面路径；`chat-hide-gate.test.mjs` 仅 additive 重定向 HG-04。内嵌 allowlist / 预设 / 工具 / RPC 不变。

**E. 独立评审 / 修复 / 构建历史**

- `review-b75`（`.tmp/b75/review/REVIEW.md`）：**PASS-WITH-NOTES**，无 P0 / P1。P2-1：写者可输出大写协议 `HTTPS://…` 而应用正则大小写敏感；P2-2：`.tmp/b75/app/` 证据缺失；P3：应用解析器比 PC canonical 门宽松；`accessSync` 失败被报为 `absent`。评审独立核验真实 profile 提取与部分测试。
- 修复车道 `fix-b75-parity`（`.tmp/b75/fix/REPORT.md`）：应用 `embeddedProviderImport.ts:289` 正则改 `/i`；新增 `IMP-12`（writer 形状 canonical JSON + 大写协议 URL 解析 / 应用归一断言）；生成 `.tmp/b75/app/` 证据（`tsc` exit 0、定向 107/107、6 suites、全量 4281/4281、597 suites、0 fail / skip、OH3+OH3b、`validate-app` 8/8、overlay `applied=false` / `orphans=0`）。
- `review-b75-fix`（`.tmp/b75/review/DELTA-REVIEW.md`）：**PASS-WITH-NOTES**；P2-1 FIXED（探针验证自定义 URL 归一）、P2-2 CLOSED；P3 接受；无 P0–P2 打开；残余 Rule-9 重建 / 真机 / PC 重启。
- 构建历史：release2（`.tmp/b75/build2/REPORT.md`）在 parity 修复后按 Rule-9 重新构建并重签 vc1000032；release1 未签名 HAP `e73be3d7…` / 已签名 `6fb42a00…` 已被取代（未签名新 `6b41912f…` / 已签名 `8b70f463…`，见 G）。

**F. 门 / 测试（最终树）**

| 门 | 结果 | 证据 |
| --- | --- | --- |
| 应用 `tsc` | exit 0 | `.tmp/b75/app/tsc.out` |
| 应用定向 | **107 tests / 6 suites / 107 pass / 0 fail / 0 skipped**（`embeddedProviderImport` 12 含 IMP-01..12、`aiProviderSeed` 16、`embeddedProvider` 49、`credentialHygiene` 12、`fastForwardWorktree` 18） | `.tmp/b75/app/targeted.out` |
| 应用全量 | **4281 tests / 597 suites / 4281 pass / 0 fail / 0 skipped**；`OH3` + `OH3b` 通过 | `.tmp/b75/app/full-suite.out` |
| `validate-app` | **8/8**（JSON 72 / 相对导入 795 / main 静态 1064 / 页面 12 / rawfile 2） | `.tmp/b75/app/validate-app.out` |
| overlay | `applied=false` / `orphans=0` | `.tmp/b75/app/overlay-status.out` |
| 插件 RED | 文件级失败（缺 `dist/sync/configMirror.js`） | `.tmp/b75/plugin/red-config-mirror.txt` |
| 插件定向 | **23 / 23**（`config-mirror` 19 / 19 含 CM-01..19 + `chat-hide-gate` 4）；受影响 163 / 163 | `.tmp/b75/plugin/green-config-mirror.txt`、`targeted.txt` |
| 插件全量 | **1495 tests / 1490 pass / 0 fail / 5 skipped**；`TGR-04` 通过 | `.tmp/b75/plugin/full-suite-final.txt` |
| 插件 dist | fresh：新 `dist/sync/configMirror.js`；变更 `dist/index.js`、`dist/sync/{bootstrap,cycle,gitPort}.js`；`dist/client.js` 重建后字节相同 | `.tmp/b75/plugin/build-final.txt`、git status |
| 测试改写 | 仅 additive：HG-04 重定向 + 断言保留；应用既有测试仅追加（M-SEED-12 等） | `.tmp/b75/review/{REVIEW,DELTA-REVIEW}.md` |

**G. 载荷 / Rule-9 构建 / 签名（vc1000032）**

| 项 | 事实 |
| --- | --- |
| 载荷 refresh | 原 b74 载荷 `6e1fe022…` / 99,810,105 B / 19,990 成员 → **99,816,125 B / 19,991 成员 / 353,735,324 成员字节 / sha256 `23f6f6e1e60155db082611082ddff2832fe77781900af36947073afd53ca9e5b`**；`dsh.version` 行 `23f6f6e1… 19991 353735324 2026-12-18T13:54:58.608Z`；tar 差异 vs b74：新增 `dsh/node_modules/dsh-dots/dist/sync/configMirror.js`，变更 `dist/index.js`、`dist/sync/{bootstrap,cycle,gitPort}.js` |
| stage `cordis.patch.yml` | 保持 sha256 `2e3c943a9ef70f788b4564374076bc795cc519407ca3c80a96094b4243b7eb5b` |
| `host.js` | 保持 9,167 B / sha256 `0161eef0ac1d4ee137f64f988dc46e2261a4587aabf033f102667d1a94c8b55a` |
| Rule-9 构建 | `apps/arkui-schedule/.build-logs/build-20261218-222059.log` **110,869 B**；`CompileArkTS` **EXECUTED 4 s 94 ms**（`UP-TO-DATE` 0）；`BUILD SUCCESSFUL in 25 s 279 ms`；42 tasks（23 executed / 19 up-to-date）；0 ERROR；载荷对账通过；overlay 应用并还原；verify ✓；包装器 exit 0 |
| 未签名 HAP | **152,663,790 B / 47 条目 / sha256 `6b41912f81c57162500bec3ebf4825736676cebd0bf89c0bc7f4ce2d53bbefef`** / mtime 2026-12-18T14:21:16.658Z（本地 22:21:16）/ vc1000032 / 内嵌载荷 `23f6f6e1…` / `host.js` `0161eef0…` |
| 签名（v1 legacy 仅复现） | attempt 1 按文档失败；attempt 2 成功；泄露 v1 key 警告逐字包裹；泄露扫描 `.tmp/b75` **142 文件 / 0 命中**；release1 扫描 **85 文件 / 0 命中** |
| 已签名 HAP | **152,742,574 B / 48 条目 / sha256 `8b70f46354a7a5d786536f2f79a3556eae2d7b142b81a441152b3847b35761cf`** / mtime 2026-12-18T14:22:02.441Z（本地 22:22:02）/ vc1000032 / 载荷 `23f6f6e1…` / `host.js` `0161eef0…`；**未复制到 `dist-harmony`** |
| 构建后状态 | `git status` 仍为 b75 delta + AppScope，未 stage；overlay clean |

**H. 真机（vc1000032 已安装 + UI 冒烟 PASS；e2e 停在 provider `AUTH`）**

- **2026-12-19 更新（b76 设备续跑，08:39–08:48，`.tmp/b76/device/REPORT.md`）**：b75 首次预检曾停在 **SLEEP / LID**（历史，`.tmp/b75/device/REPORT.md`）；b76 预检 PASS：`tconn 192.168.1.6:33023`、PowerManager `AWAKE`、被动布局 0 lock/keyguard 节点、电量 68% 未充电、已装 vc1000031、app pid 56283、用户离开时停在 app 的 RemoteControl 页。HAP 重算一致 **152,742,574 B / `8b70f463…`**；单次 `install -r` exit 0（`msg:install bundle successfully.` / `AppMod finish`，08:40:42–08:40:54）；**`versionCode` 1000031→1000032**；`updateTime` 1797598002023→**1797640853417**；`installTime` 1794720327159 / `firstInstallTime` 1794719972407 不变。不变式 baseline=after=final：timeline 21 文件 sha `1595d03a…`、探针 `b8b54c91…`、计数 7/10/10；`chat-sessions/` / `peer-export/` 缺席。
- **UI 冒烟 PASS（只读）**：`设置 → 模型 → 本机 DSH 模型` 行 `已配置`；`AI 汇总` key 掩码、测试状态 `未测试`；子页同时显示按钮 **`从「AI 汇总」重新带入`** 与 **`从电脑同步模型配置`**（各另有标题 Text），既有 `保存` / `清除已保存的 API Key` 在场，**无 `测试` 按钮**，无 key 明文；B / A 帮助文案与 b75 记录逐字一致；**B / A 均未点击**。宿主 sanity PASS（首帧；设置导航 `通用设置` / `内置插件` / `Agent 预设` / `Git 凭据` / `插件市场` / `DSH-dots`，**无 Models 页签 / 区块**；`DSH-dots` 只读标题 `配置由平板应用管理` + 3 行 + 说明，无可编辑控件；返回 Home）。
- **单条 e2e**：新建 `官方对话` 会话（chip 确认），一条消息在 **08:46:06** 发送一次（`请用 Markdown 表格列出 3 种水果和它们的颜色，一句话即可`）；08:46:11 首轮：`处理失败`、`已注入上下文`、**`本轮运行失败API 密钥无效`**、code **`AUTH`**、`1 轮 1 步`；**无 assistant 回复、无 Markdown 表格**；**QUOTA 未复现** —— 最新错误是 **AUTH（`API 密钥无效`）**（前一晚 20:14 为 QUOTA，历史；key / 宿主状态已变化，原因未查明）。按规则停止（未重试、未发第二条、无发布步骤）；发布 / 提交 / 2 文件 / meta = N/A。平板 refs `main=origin/main=a39eb3ea734bc140a258ad0bd09a06dfeb5a8f8e`；PC main DSH **PID 18092 start 2026-12-16 18:21:12 未变** → PC 显示 `unverified-awaiting-user-restart`；PC worktree clean `a39eb3e`。最终 vc1000032、pid 31382、`AWAKE`、电量 67%、停在 Home（`本机 DSH 已就绪`）；dsh-home `user-patch.yml` 84 B、`ohos-app-provider.patch.yml` 762 B mtime 2026-12-19 08:41（宿主启动时重写）、marker 32 B；overlay PC clean；卫生扫描 152 证据文件 0 未脱敏 token / 0 key-like。异常：预检停在 RemoteControl 页；系统软件更新弹窗经 `稍后`→`取消` 关闭（未安装更新、未开启自动更新）；输入产生 composer + 剪贴板预览、仅一个 textField；overlay mtime 重写但大小不变。
- **`unverified`**：真实 assistant 回复 / Markdown 表格（宿主上游 Web UI）与 b67 原生 `ChatDetail` 表格渲染；key 为何无效、配额是否也耗尽；B / A 点击行为（重新带入 / 应用成功 / 拒绝）；发布 / staging / 提交 / 2 文件 / meta / sha / refs；PC pull / 显示；overlay 字节；`AI 汇总` 测试正确性。
- **待用户 / 下一步**：在 `设置 → 模型 → 本机 DSH 模型`（或先在 `AI 汇总` 保存再点 `从「AI 汇总」重新带入`）验证 / 保存有效 OpenCode Go key，然后完全退出并重开应用；重试一条消息；A 镜像需重启 PC DSH（`dsh-opencode-go` 不在应用支持五 id 内，A 按设计拒绝）；R-1 外部 ark clone 的 `payload/host.js`（`0161eef0…`）仍须 owner 提交；PC 重启以更新 PC 显示。

**I. 回滚 / 提交状态 / 证据指针**

- **状态**：落盘时 HEAD `10c277d`；b75 21 条代码 / 测试 / 版本路径未提交（16 modified + 5 untracked；含 AppScope）；`git diff --cached` 为空；五个模块均待 Lead 提交（hash TBD）；本批文档（9 文件）未 stage / commit / tag / push。
- **回滚**：按 `docs/MODULES.md` §7.59 的模块清单删除 / 还原（`dist` 必须随 `src` 同回滚并重新生成载荷；`.ets` 回滚后重新编译并重出 HAP；`app.json5` 改回 1000031 才能与已装机 vc1000031 区分）；文档提交前删除 §15.55、§7.59 与 §1 五行，回退各文档 b75 追加；提交后按逆序 `git revert`（文档 → 版本 / 镜像插件 / 应用 A / 应用 B）。
- **证据指针**（`.tmp` 为 git-ignored）：`.tmp/b75/{app,plugin,review,fix,build2,device,payload,payload-inspect}/`（含 `CONFIG-SYNC-MEMO.md`、`app/EVIDENCE.md`、`plugin/EVIDENCE.md`、`review/{REVIEW,DELTA-REVIEW}.md`、`fix/REPORT.md`、`build2/REPORT.md` + `unsigned-hap.txt` / `signed-hap.txt`、`device/REPORT.md`）；**b76 设备续跑：`.tmp/b76/device/REPORT.md`**；构建日志 `apps/arkui-schedule/.build-logs/build-20261218-222059.log`。`项目理解.md` 由 Designer 维护，本批未改。

### 15.56 b77 修复：UI 新建的 chat/dots 会话被“冻结 header 门”误判为 work（2026-12-19；append-only）

> 编号说明：§15.55 是此前最后一个小节，本节取下一个空号 **§15.56**，不重编、不改写 §15.1–§15.55。本轮由 Lead 直接驱动真机（user 指示「你自己测试，告诉我最终我要怎么做就行」）；当时 Designer 会话因 OpenCode Go 订阅付款授权失效（`PERMISSION_DENIED`）连续中断，飞书式三层协作暂停，以下修复由 Lead 直接完成并自测，未派执行子代理。落盘时代码提交 `3c45285`（mod-plugin-effective-preset-gate）+ `d89cac1`（mod-app-version-1000033）已推送；本文档提交另计。

**A. 用户侧与首次成功的本地问答 / 表格（真机，vc1000032）**

- 用户报「API 密钥已填、测试成功」。Lead 在平板 `设置 → 模型 → 本机 DSH 模型` 点 `从「AI 汇总」重新带入`（回显「已从「AI 汇总」重新带入本机 DSH 模型；退出应用并重新打开后生效。」），`aa force-stop` + `aa start` 重启应用。
- 新建 `官方对话` 会话，发一条「请用 Markdown 表格列出 3 种水果和它们的颜色，一句话即可」→ **收到真实助手回复**（已完成 用时 3 秒；表头 水果 / 颜色，单元格 苹果 / 红色、香蕉 / 黄色、葡萄 / 紫色；末尾「表中列出了苹果、香蕉和葡萄这三种水果及其对应颜色。」；用量 777 tok）。→ **本地回答 + 表格在宿主 Web UI 的渲染 PASS**。此前多轮 QUOTA / AUTH 均为密钥/订阅问题（非代码）。
- 但同步没有发布：`chat-sessions/` 未出现、tablet ref 仍 `a39eb3e`。

**B. 根因（真机仪表 + 上游代码）**

- Lead 临时修改 payload 内 dsh-dots dist 打点（用后已恢复原始字节并删调试日志）。`runPeerExportStaging` 返回 `{"scanned":8,"staged":0,"skipped":8,"written":0}`；每条在 `if (!isPublishablePresetHeader(events.header)) return 'skipped'` 处被拒。
- 读出的会话 header 全部是 `agentPreset:"standard"`；`session-78ced34c-…` 的事件里有 `{"type":"agent-preset/selected","seq":0,"time":…,"data":{"agentPreset":"chat"}}`。
- 即 **rc.3 的 header.agentPreset 只是创建时的默认值**；用户在新会话预设 chip 上选的 preset 记在后续 `agent-preset/selected` 事件里。
- 上游语义证据（克隆 `.tmp/b64-probe/…/deepseek-harness`）：`packages/preset/agent-preset-registry/src/index.ts:369` 会话已开始即 `agent-preset/locked`；`packages/api/session-controller/src/agent.ts`（blank 才可切换）；ui-agent-preset `seat-store.ts` 注释「A started session's history was produced under its own composition; the host refuses the swap」。→ **有效 preset（最后一条选择）= 整个会话的组成**。旧「冻结 header 双门」把所有 UI 新建的 chat/dots 会话误判为 work，永不发布。

**C. 修复（`3c45285` [mod-plugin-effective-preset-gate]，7 文件，+342/−17）**

- `exportChats.ts`：新增 `effectivePresetOf()`（header 初值 + 逐条 `agent-preset/selected` 的 `data.agentPreset` 覆盖）、`initialPresetOf()`（到第一条内容/回合事件为止的组成）、`isPublishablePreset()`、`presetGateAllows(header, events)`（**初始组成与最终有效 preset 都在 `[chat,dots]` 白名单才放行**）。`shouldExportChat(…, header, events?)` 可选加 events（不传时退化为只看 header，旧调用的字节语义不变）。
- `chats/index.ts`（PC 运行时导出门）与 `chats/peerExport.ts`（内嵌暂存门）改用 `presetGateAllows(events.header, events.events)`。
- `buildChatExport`：**仅当源 header 不是可发布 preset** 而有效 preset 为 chat/dots 时，把投影首行 `session` 的 `agentPreset` 归一为有效 preset（下游 `parsePeerTranscript` / `frozenHeaderPresetOf` / staged meta 依赖它）；`chat→dots` 的旧语义与字节不变（`staged.agentPreset` 仍是冻结 header 值 `chat`，展示用有效 preset `dots`）。
- 新门口径：`standard` 无选择 → 永不发布；`standard` 先有内容再选 chat（宿主已锁、理论不可达）→ 仍拒（旧保护保留）；`chat→dots` 仍可发布。**「标准会话永不发布」仍成立；新增的只是「header 是默认 standard、但内容之前就选成 chat/dots 的 UI 正常会话」可发布**。
- 红→绿诚实记录：首版门只看最终有效 preset → 全量 `PE-2`/`PE-4` 失败（13 scanned 的 staged 4→5）；收窄为「初始组成 + 最终有效 preset 双白名单」后，旧夹具期望不变（`standard-to-chat` 含 user 后才 select → 仍拒）→ 全绿。新增 `test/peer-effective-preset.test.mjs`（EP-1…EP-5，5 例）。最终 plugin suite **1500 tests / 1495 pass / 0 fail / 5 skipped**。
- dist 重建并入同提交；`validate-app` 未影响（未改 app 代码，仅版本号一行）。

**D. 载荷 / 构建 / 签名 / 装机**

- 载荷：`99,816,125 → 99,817,399 B`，19991 members，sha256 `a7462798046d4d2ea08deb036ac7aea3fccedabb983e036cbbb268f516d2f294`（`dsh.version` `a7462798… 19991 353741144 2026-12-19T02:52:15.210Z`）；stage `cordis.patch.yml`/`host.js` 未变。
- 构建日志 `apps/arkui-schedule/.build-logs/build-20261219-105735.log`：`CompileArkTS` EXECUTED（2 min 31 s 381 ms）、`BUILD SUCCESSFUL in 5 min 29 s 361 ms`、产物验收通过；wrapper 在成功后因残留 daemon 挂起，被 Lead 终止（overlay 已还原 `applied=false / orphans=0`）。
- `versionCode` 1000032→1000033（`d89cac1` [mod-app-version-1000033]）。签名（v1 legacy，reproduce-only；–AllowLegacyV1Key；attempt1 复现已知 pass.txt 失败，attempt2 用 README 表内口令去反引号后成功，口令未打印）→ **152,746,671 B**，sha256 `8A7B131B3A9AA2B8D1A1CD88381AB8644C5EEBD940C17A320038B98C271007D1`；未写 `dist-harmony`。
- `hdc install -r` 成功；`bm dump` versionCode 1000033；启动约 25 s 后 `dsh-home/peer-export/` 首次出现 7 个会话（此前多次运行从未产生）。
- 在 Home 下拉（`uitest uiInput swipe 800 400 800 1200`）触发 pull 周期 → tablet repo ref `a39eb3e`→`589414c`。

**E. 端到端（PC 已同步）**

- 共享仓库 commit `589414c` `[v2] sync 0 days`：只含 `chat-sessions/phone-a/<sid>/{meta.json,session.jsonl}` × 7 会话 = 14 files；`timeline/**` 变更 0（此前 21 文件 manifest `1595d03a…` 不变）；无 chats / chat-prompts / chat-acks 变更。
- 样本 `session-78ced34c-…`：meta `agentPreset:"chat"`, `messageCount:2`, `model:"ohos-app/deepseek-v4.1-flash"`, `sha256:fc2d79…`；`session.jsonl` 首行 `agentPreset:"chat"`（投影归一），含用户文本与助手回复。
- PC 侧在自己的周期内 11:13:13 拉到 `589414c`（PC `chat-sessions` 出现）。用插件 `listPeerSessions`（`DSH_DOTS_REPO_ROOT` 指向共享 repo 父目录，只读）读到 **3 条 PC + 7 条 tablet**（owner tablet、ownerDeviceId phone-a、preset chat、messageCount 1–2）。PC 端 UI 页面未另截图（同一读取函数由 b66 真机验过 PC 列表显示；本轮只验数据层）。→ **「平板本地官方对话 → 暂存 → 应用同步发布 → 电脑拉取并可读」端到端 PASS**。
- 仍未覆盖：本地 **dots** 预设会话的发布（同一门，无设备样本）；`chat_intent` 工具真机路径等此前 unverified 项；PC GUI 打开同步会话页的实际截图。

**F. 回滚 / 证据**

- 回滚：`git revert d89cac1`、`git revert 3c45285`；需重建 dist + 载荷 + HAP 并重装。回滚文档：删本节与 MODULES §7.60。
- 证据（`.tmp` 为 git-ignored）：`.tmp/lead-verify/`（`debug.log`、`plugin-tests*.txt`、`build-console.out`、`sign*.out`、`ui.mjs`/`do.mjs`/`type.mjs`/`sendpoll.mjs`）；构建日志 `build-20261219-105735.log`。