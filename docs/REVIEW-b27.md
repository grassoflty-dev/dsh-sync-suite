# REVIEW-b27 — 脱敏覆盖面 / v2 记录死引用 / devices** 媒体写入（b27）

> **这不是独立评审（读之前务必先看这一段）。** 本批按路由要求连发两次执行子代理，两次都在**毫秒级**
> 死于同一个确定性错误：`Error: opencode-go has no model "hy4-flash-free"`（`list_subagent_models`
> 对 `dsh-opencode-go` 只列出 `deepseek-v4.1-flash`）。这符合 `项目理解.md` §3 记录的 runtime-block
> 例外，也符合 Lead 的「连死两次就自己来、并且在汇报里明说」条件：**三条 lane 全部由 Designer 亲自执行**，
> 本文因此是 **Designer 自审（self-review）**。结论**不得**当作第三方 freeze；Lead 若要求独立结论，
> 需在路由恢复后重派一名只读评审，重跑第 3 节与第 2 节。
>
> Tree: `0ccc3b1`（== origin/main）+ 本批工作树 diff（17 个路径：12 改 = 9 份源码 + 1 份测试 + `docs/DATA-CONTRACT-v2.md` + `docs/MODULES.md`；5 新增 = `model/userText.ts` + 3 份测试 + 本文）。
> 无 git 写操作，无 DSH profile 改动，`packages/**` 一字未动（插件门闸未触发）。
> 自审可写的唯一新文件是本文；所有证据落在 `.tmp/b27/`。

## 0. 范围

| 项 | 来源 | 严重度（评审给的） |
| --- | --- | --- |
| ① 脱敏不脱敏：`github_pat_` 原样穿过，`/opt` 与 UNC 只被部分抹掉 | `docs/REVIEW-b25.md` P2-5 / §D(ii) | **红线**（自家错误文案不得声称代码破掉的保证） |
| ② v2 记录持久化 `attachments[{archive,entry}]`，指向没人写的按天 zip | 同上 P2-2（该评审建议「下一个动媒体/导出的模块之前必须修」） | P2（本批引入的唯一新问题） |
| ③ 「没有任何路径再往 `devices/**` 写媒体」被证伪 | 同上 P2-1 / §D(i) | P2 |

## 1. 基线复核（不是转述评审，是自己跑出来的）

方法：把 HEAD 的 `model/**` + `common/**` 用 `git show` 导出到 `.tmp/b27/head-src/`（98 文件）、
用独立 `tsconfig` 编译（`HEAD_TSC_EXIT=0`），然后**同一批原始字符串**分别喂给 HEAD 产物与当前产物：
`.tmp/b27/review-before-after.mjs` → `.tmp/b27/review-before-after.out`。

| 输入（逐字取自评审） | HEAD `configReadFailure().message` | 当前 |
| --- | --- | --- |
| `fine-grained github_pat_11ABCDEFG0123456789_abc… rejected` | **泄漏**：`github_pat_11ABCDEFG0123456789_abc…` 原样出现 | `github_pat_***…`，令牌体消失 |
| `open /opt/secret/data/config.json failed` | **泄漏**：`/opt` 保留，且旧路径正则只吃半段 → `open /opt/secret路径已隐藏 failed`（`secret` 残留） | `open 路径已隐藏 failed` |
| `read \\fileserver\share\token.txt failed` | **泄漏**：UNC 完全没被处理（`\\fileserver\share\token.txt` 原样） | `read 路径已隐藏 failed` |
| `remote https://user:pass@example.com/u/r.git refused` | 「没泄漏」但**文案被毁**：旧表把 `//example.com/u/r.git` 当路径 → `remote http路径已隐藏 refused`（原因不可读） | `remote https://***@example.com/u/r.git refused` |

`RESULT headLeakingCases=3/4 nowLeakingCases=0/4`。另外复核出一个**评审没提的既有缺陷**：旧
`SECRET_PATTERNS` 里的 `gh[pousr]_` / `sk-` **没有捕获组**，`String.replace` 回调的第 2 个参数在无捕获组时
是**匹配偏移量**，于是打码结果是 `2***` 而不是 `ghp_***`（`[offset-prefix bug] HEAD: x 2*** y | NOW: x ghp_*** y`）。
密钥确实被抹掉了，但文案里的前缀是假信息；本批一并修正（新增 RS-02 的反向断言 `!/\d+\*\*\*/`）。

## 2. 逐模块对抗式复核

### M1 `mod-app-redaction-truth` — PASS（逻辑 + 静态；无真机）

- **一个脱敏点**：`model/syncError.ts` 的 `redactSecrets()` 现在是唯一实现（SRC-01 在整棵树里断言
  `export function redactSecrets(` 只出现一次）；`model/repoConfigured.ts` 里那份只认盘符 + `data|storage|sdcard|Users|home|var|tmp`
  的私有路径表**已删除**（SRC-01 反向断言该文件不再出现 `路径已隐藏` 字面量）。
- **五类逐一有对抗用例**：RS-01 `github_pat_`（评审原串）、RS-02 `ghp_/gho_/ghu_/ghs_/ghr_` 五族 + 假前缀反向断言、
  RS-03 `sk-`、RS-04 十七个键名的 `key=value`（含带引号值）、RS-05 带账号 URL（保留主机）、RS-06 十一个 POSIX 根、
  RS-07 盘符两种写法、RS-08 UNC、RS-09 认证头形态不变。
- **不过度抹除**：RS-10 逐字断言 `HTTP 401 请先「拉取」再「推送」`、`60 秒`、`a/b`、`1/2`、
  无凭据 `https://example.com/u/r.git`、日期与时间全部**原样返回**。
- **覆盖到出口而不只是函数**：RS-12 `configReadFailure`、RS-13 `classifySyncError`（6 种 kind × 4 种原始串）、
  RS-14 `describeLastSyncOutcome` 的错误尾巴、RS-15 新增 `model/userText.describeUserError`。
- **40+ toast 的一次性覆盖**：`describeError()` 是平台异常 → 用户文案的唯一格式化点（`showToast` 里出现
  `describeError(` 的调用点共 **50 处 / 17 个文件**，可用 `Select-String -Pattern "showToast(" + 上下文复算），自审把它改为**委派** `model/userText.describeUserError()`
  （SRC-02 断言 `describeError` 体内不得再出现 `error instanceof Error` 的手写分支），所以脱敏逻辑本身是
  **可被 Node 真跑**的（UER 用例），不是只靠源码正则。
- **防「只修一处」**：SRC-03 扫全树，`showToast(` 的消息表达式里出现 `.message` / `String(error)` / `.stack`
  且未接脱敏点 → 红（当前 0 处）；SRC-04 把「异常文本 → 用户可见状态字段」的 11 个文件登记成显式清单，
  新增未登记的生产者 → 红；唯一例外 `model/aiRequest.ts` 写了理由，且由 SRC-05 反向钉住它的渲染点
  （`Index.ets` / `SchedulePane.ets` 的 `aiPanelError` 仍逐字 `redactSecrets(...)`）。
- 顺带修掉的真实缺口：`services/syncController.ets` 的 `notReadyReason()` / `bridgeFailure()` 会把桥的原文
  直接渲染成界面说明行，且**没有**任何脱敏（清单扫描时发现，属同一类缺陷）。
- Mutation-in-mind：把 `PATH_PATTERNS` 删掉 → RS-06/07/08/12 红；把 `github_pat_` 规则删掉 → RS-01/12 红；
  把 `describeError` 改回 `error.message` → SRC-02 红；把某个 toast 改成 `${error.message}` → SRC-03 红；
  新增一个未接脱敏的 `this.xxxError = ...` 文件 → SRC-04 红。

### M2 `mod-app-record-no-dangling-ref` — PASS（逻辑 + 静态；无远端）

- 判定点在被编译的纯模型里：`model/timeline.ts` 的 `V1_ONLY_RECORD_FIELDS = ['attachments']` +
  `isV1OnlyRecordField()`；写入侧 `timelineWriteStore.toTimelineRecord()` 的尾部搬运改为
  `if (written.has(key) || isV1OnlyRecordField(key)) continue;`（VDR-06 用去注释切片钉住这个**同一处短路**，
  VDR-07 反向禁止把 `attachments` 塞进 `writtenFieldNames` 让排除逻辑变得不可读）。
- **契约按 §5 走，不按 §3 走**：`docs/DATA-CONTRACT-v2.md` §5 原有条文「所在目录**恒由** `timeline/<date>/media/` 给出」
  就是「位置是推导的、不落盘」；因此记录里第二份位置声明（`archive`/`entry`）本身违约。§3 的
  「未知字段必须原样保留」没有被削弱，而是被显式点名了**唯一例外**（该段落在 §5，逐字引用了这两条）。
- **不破坏既有读者**：`attachmentsFromMedia()` / `mediaOf()` / `jsonl.ts` 的 v1 编解码 / `exportImport` 全部未改；
  v2 相关 13 份既有测试 453/453 绿，全量 app 套件 3542/3542 绿。
- **测试不是空断言**：VDR-02 先证明 fixture 真的带死引用、并证明「去掉过滤器后规范行里确实会重新出现
  `"archive"`」——即 VDR-01 的「不出现」是**有对照的**；VDR-04 钉住 `{"x":1}` 仍逐字节尾随且排在已知字段之后；
  VDR-09/10 从另一侧钉住成因（`archiveDay` 只写共享媒体；旧 zip 的条目名规则 `page-<N>-<sha8>.jpg` 与记录里的
  `<sha16>.jpg` 天生不匹配，所以 `entry` 从来没有读者）。
- Mutation-in-mind：清空 `V1_ONLY_RECORD_FIELDS` → VDR-01/02 红；把排除分支挪出 `written.has` 短路 → VDR-06 红；
  在写入侧重新拼 `archive:` → VDR-08 红；把 `attachments` 加进 `writtenFieldNames` → VDR-07 红。

### M3 `mod-app-no-devices-media-write` — PASS（逻辑 + 静态；无真机）

- 删了三个写入口：`archiveImages()`（活，`Handwriting.insertImageFromUri` 的 ⑦ 段是唯一调用方）、
  `savePageAttachment()`（死，零调用方）、`saveAttachment()`（死，唯一调用方是前者），以及只为 zip 打包存在的
  `toChunks()` 与 `ArchiveImageEntry`、`ZipEntryInput` 的类型 import。
- **「这张 zip 还有没有用」是查过读侧才下的结论**（不是猜）：`image-<sha8>.<ext>` 条目被
  `model/attachments.parseZipEntryName()` 的 `ZIP_ENTRY_RE`（`page-<N>-<sha8>.jpg`）拒绝；
  `resolveImageUri()` 只按 `archive/entry` 读 `page-…` 条目；导出走的是 `exportService` 自带的
  `<date>/<sha16>.jpg` media.zip；`attachmentStore.sourceUri()`（插图本机 URI）**零调用方**；
  插图在画布上靠内存里的 `objectImages` 映射（`Handwriting.ets:252/1192/2286`），重开记录本来就没有重载路径。
  因此删掉写侧不改变任何可观察行为，只去掉一段「往上传口径排除的目录里写媒体」的代码。
- **文案跟着改**：`attachmentStore.ets` 文件头从「旧 zip / `<sha256>.png` 只读兼容，**不再新写**」（已被证伪）
  改成「本模块**不写** `devices/**`」并把「插图仍属设备本地」写成已知边界；`archiveAttachments()` 的失败 toast
  从「打包当天压缩包失败」改为「共享媒体写入失败」（原句描述的动作已不存在）。
- **守卫覆盖到「再次发生」**：DWP-01（`zipUpsert` 只许存在于桥实现）、DWP-02（`attachmentsDir()` 只许在两个 store）、
  DWP-03（`attachmentPath()` 的消费点必须是只读方法，且 `attachmentUri` 仍被详情页用作 seed）、
  DWP-04（服务层不得再构造 `<date>.zip` 名）、DWP-05（写盘原语不得以 `attachmentPath/attachmentsDir` 为目标，
  且 store 内的写目标必须在允许清单里）、DWP-06/07/08（被删符号与调用点不得回来）、
  DWP-13/14（唯一还剩 devices 媒体写盘代码的 `services/gitMerge.ets` 必须保持**零 importer**；任何其它
  「写盘 + devices 路径构造器」组合立即红）。
- **自审时发现的第四个写入口（评审没提到）**：`services/gitMerge.ets`（v1 拉取后合并）确实会把合并结果
  `writeBytesFile()` 到 `devices/<id>/attachments/<date>.zip`（`liveArchivePath()` → `:817-822`）。它**零 importer**
  （全树只有 `model/attachmentMerge.ts` 的一句注释提到它），因此不是活路径；本批不删它（那是独立的 v1 死代码
  清理模块，删 1,100 行超出本批范围），而是用 DWP-13 把它钉成「必须保持不可达」——谁 import 它谁红。
  登记的残余风险见 §4 P2-2。
- Mutation-in-mind：把 `archiveImages` 加回来 → DWP-06 红；在 `Handwriting` 里重新调用 → DWP-08 红；
  把文件头改回「不再新写」→ DWP-09 红；给 `insertImageFromUri` 加一次 `zipUpsert` → DWP-08 红；
  在别的服务里用 `attachmentsDir()` 写盘 → DWP-02/05/14 红；让 `gitMerge` 被 import → DWP-13 红。

## 3. 门闸（在最终树上重跑，全部有捕获）

- **Rule 9**：`apps/arkui-schedule/.build-logs/build-20261201-012247.log`，**103,374 B**，mtime
  `2026-12-01 01:25:28` **>** 最新源码编辑（`entry/src/harmony/ets/pages/Handwriting.ets` 01:18:32）。
  逐字：`> hvigor Finished :entry:default@CompileArkTS... after 1 min 59 s 512 ms`（**EXECUTED**）、
  `> hvigor BUILD SUCCESSFUL in 2 min 30 s 266 ms`、`42 tasks in total: 23 executed, 19 up-to-date`；
  `UP-TO-DATE.*CompileArkTS` = **0**、`\bERROR\b` = **0**（自审用 `Select-String` 计数）。
  控制台 `.tmp/b27/build-console.out`：构建中 `[overlay] applied=true`（构建态覆盖层），结束
  `[overlay] applied=false` / `orphans=0`；HAP `entry-default-unsigned.hap` **6,006,669 B / 16 条目**，
  `✓ 产物验收通过`，`main_pages.json` 含 `pages/Handwriting`，`modules.abc` 含 `Handwriting`×16 / `OcrBatch`×7。
- **App 套件**：`.tmp/b27/app-suite-final2.out` → `ℹ tests 3542 / ℹ suites 488 / ℹ pass 3542 / ℹ fail 0 /
  ℹ skipped 0`，`APP_SUITE_EXIT=0`（b25 终值 3497；Δ +45 = 21 + 10 + 14）。
- **validate-app**：`.tmp/b27/validate2.out` `✅ 全部通过：8/8 条规则（JSON5/JSON 70 个、相对 import 664 条、
  main 静态 import 913 条、页面 13 个、rawfile/git 2 个文件）`，`VALIDATE_EXIT=0`。
- **tsc**：`.tmp/b27/tsc.out` 空输出（0 B），`TSC_EXIT=0`。
- **overlay**：`.tmp/b27/overlay.out` `[overlay] applied=false` / `orphans=0`，`OVERLAY_EXIT=0`（构建前后各一次）。
- **插件套件**：**未跑**——本批 `git status` 无 `packages/**` 改动、`dist/` 未重建，按模块规则不欠插件门闸。

## 4. 发现（自审视角，宁可多登记）

**P0：无。** 没有路径声称一个没发生的成功；没有凭据进入任何界面文案（现在有可执行证明）；没有删除数据
（`devices/**` 下既有 zip 与 `<sha256>.png` 一律不删不改）。

**P1：无。** b25 的三条「说法与代码不符」在本批都可执行地被关闭。

**P2（登记，不在本批修）：**

1. **`pageObjects` 里的 `entry` 也是死引用**（同一类问题的另一半）：`model/pageObjects.ts:754` 给页面对象写
   `image-<sha8>.<ext>` 条目名，而那张 zip 现在确实没人写了。它不影响显示（重开记录本来就没有插图重载路径），
   但和 P2-2 同源，应在「插图跨设备可见」模块里一起处理（契约 §5 只认 `<sha16>.jpg`，插图入共享媒体是 schema 决策）。
2. **`services/gitMerge.ets` 是一整段 v1 死代码，且它能写 `devices/**` 媒体**：本批只用 DWP-13 钉住「零 importer」。
   风险是有人把它接回去时才会暴露；建议独立模块整体删除（连同 `model/attachmentMerge.ts` 的 v1 分支）。
3. **`describeError()` 现在对**所有**用户文案抹路径**：好处是 50 处 toast 一次性安全；代价是排障时本地路径不再
   出现在 toast 里（原始异常仍在 `console.*` 与抛出的 `Error.message` 里可取）。这是**刻意的取舍**，不是遗漏。
4. **脱敏是「已知形状」而非「语义安全」**：新令牌族（例如某天出现 `gitlab_pat_`）不会自动被覆盖。
   RS-04 的键名表与 SECRET_PATTERNS 的注释都写明了「新增前缀必须同时加对抗用例」，SRC-01 保证只有一处实现，
   但没有任何机制能**证明**五类之外也安全。
5. **无真机 / 无第二设备**：toast 观感、跨设备媒体可见性、真实 IO 失败下的状态行都是 `unverified`。
6. **b25 遗留三条未动**（P2-3 缺媒体时破图、P2-2 `archiveDay` 无 temp+rename、P2-6 Chats typed 失败可见性），
   仍归 `docs/REVIEW-b25.md` §C。

## 5. 直接回答 brief 的问题

- *脱敏现在真的脱敏吗？* 是，五类各有对抗用例，且「同一批原始字符串在 HEAD 泄漏、在现在不泄漏」有
  `.tmp/b27/review-before-after.out` 作对照（HEAD 3/4 泄漏 → 现在 0/4）。
- *是「只修了一处」吗？* 不是：`redactSecrets` 是唯一实现，`configReadFailure` / `classifySyncError` /
  `describeLastSyncOutcome` / `describeSyncStatus` / `describeError`→40+ toast / `syncController` 桥失败行
  全部走它，并有一条**会因新增未脱敏路径而变红**的清单测试（SRC-03/04）。
- *死引用是「删字段」还是「让它可解析」？* 删字段，依据是契约 §5 的「位置由 `timeline/<date>/media/` 推导」；
  没有走「再写一份 zip」的路线，因为那会与 §5「不做按天 zip」直接冲突。§3 的未知字段规则保留，例外被点名。
- *有没有破坏既有读者？* 没有：`attachmentsFromMedia` / `mediaOf` / v1 jsonl / 导出全未改，v2 相关 453 例 + 全量 3542 例绿。
- *`devices/**` 媒体写入还有吗？* 活路径 0（DWP-01…08/14 钉住）；唯一剩下的写盘代码在零 importer 的死文件里，
  由 DWP-13 钉成「不可达」，并登记为 P2-2 待整体删除。
- *有断言被削弱或删除吗？* 没有。`weakened 0 / deleted 0`，也没有任何 retarget；CRC-03 是**纯增量强化**。

## 6. 断言台账

| 项 | 数量 |
| --- | --- |
| b25 终值（HEAD `0ccc3b1`，`git grep -o "assert\." HEAD -- apps/arkui-schedule/tools/test`） | **14,828** / 161 文件 |
| 本批终值 | **14,970** / 164 文件（Δ **+142**） |
| `redactionSurface.test.mjs`（新） | 62 `assert.` / 21 tests |
| `v2NoDanglingRef.test.mjs`（新） | 35 `assert.` / 10 tests |
| `noDevicesMediaWrite.test.mjs`（新） | 35 `assert.` / 14 tests |
| `configReadCause.test.mjs` CRC-03（**强化**） | 32 → 42 `assert.`（原有 5 类断言一字未动） |
| strengthened / equivalent-retarget / weakened / deleted | **142 / 0 / 0 / 0** |

## 7. 结论

```
Self-review verdict: PASS — P0 0 / P1 0 / P2 6（其中 2 条是本批发现、与本批同源但不在范围内的死引用/死代码）
```

**范围**：三条 b25 发现各自在「源码 + 逻辑 + 测试 + 一次真实 ArkTS 构建」能证明的层面上关闭，断言台账精确，
全量 app 套件 3542/3542/0 与 `validate 8/8`、`tsc 0` 都在最终树上重跑过，构建日志覆盖最终源码。
**方法偏差**：无独立执行子代理（路由两次确定性死亡），本文件是自审；设备行为、跨设备可见性、toast 观感
仍 `unverified`。**Lead 若要 freeze，需要一个独立评审重跑 §3 并重读 §2。**

---

# 独立评审（second, independent section）— reviewer `planner-b28`

> **这才是独立评审。** 本文以上（§0–§7）是 Designer 的**自审**，本节由另一名只读评审在最终工作树上重跑后追加，
> 不修改自审任何结论。方法：不派任何子代理（执行子代理路由仍死：`dsh-opencode-go` 只发布 `deepseek-v4.1-flash`，
> 无 `hy4-flash-free`），全部由评审本人只读执行；未改源码、未提交、未重建 `.build`（用 `tsc --noEmit` 复核类型）。
> 证据目录：`.tmp/b27-review/`（评审自建，只放捕获输出与探针脚本）。

## I1. 独立复跑的门闸（全部我自己跑，数字取自捕获）

| 项 | 我的命令 / 捕获 | 结果 |
| --- | --- | --- |
| 全量 app 套件 | `node --test "apps/arkui-schedule/tools/test/*.test.mjs"` → `.tmp/b27-review/app-suite-independent.out` | `tests 3542 / suites 488 / pass 3542 / fail 0 / skipped 0`，exit **0**（与自审逐字一致） |
| 定向（媒体/刷新/脱敏/死引用） | 9 个文件 → `.tmp/b27-review/targeted-independent.out` | `tests 139 / suites 16 / pass 139 / fail 0`，exit **0** |
| `validate-app` | `.tmp/b27-review/validate-independent.out` | `✅ 全部通过：8/8 条规则（JSON5/JSON 70、相对 import 664、main 913、页面 13、rawfile/git 2）`，exit **0** |
| `tsc` | `tsc -p apps/arkui-schedule/tools/tsconfig.json --noEmit` → `.tmp/b27-review/tsc-noemit-independent.out` | 0 字节输出，exit **0**（用 `--noEmit` 以免改 `.build`；`.build/model/*.js` 已是 01:21:53 的新代码，我核对过含 `github_pat_` / `isV1OnlyRecordField`） |
| Rule 9 构建日志 | 直接读 `apps/arkui-schedule/.build-logs/build-20261201-012247.log` | **103,374 B**、mtime `01:25:28` > 最新源码 `01:18:32`（`Handwriting.ets`）；`CompileArkTS... after 1 min 59 s 512 ms`（EXECUTED）、`UP-TO-DATE.*CompileArkTS` = **0**、`\bERROR\b` = **0**、`BUILD SUCCESSFUL in 2 min 30 s 266 ms`、`42 tasks in total: 23 executed, 19 up-to-date` —— 自审 §3 逐字属实 |
| 断言台账 | `.tmp/b27-review/assert-audit.out` | HEAD `14,828`/161 文件 → 工作树 `14,970`/164 文件，Δ**+142** = 62（redactionSurface）+ 35（v2NoDanglingRef）+ 35（noDevicesMediaWrite）+ 10（configReadCause CRC-03）；**无任何文件断言数下降、无被删测试文件、跟踪 diff 中 `-assert` 行为 0** → strengthened 142 / retarget 0 / weakened 0 / deleted 0 **成立** |

## I2. 我确认的（逐条对自审的说法）

1. **脱敏五类 + 唯一实现**：`redactionSurface.test.mjs` 21/21 通过（我自己跑的）；`export function redactSecrets(` 全树仅 1 处
   （`model/syncError.ts:143`）；`repoConfigured.ts` 内私有路径表确已删除（`git diff` 可证，`configReadFailure` 只剩
   `redactSecrets().slice()`）。
2. **两个既有缺陷确有其事**：HEAD 的无捕获组规则在 `String.replace` 回调里把**匹配偏移**当前缀（`x 2*** y`），现为
   `x ghp_*** y`；HEAD 对 `https://…` 的"毁文案"也是真的——旧 `(?:[A-Za-z]:[\\/])` 会把 `s:/` 当盘符吃掉整段
   （`.tmp/b27/review-before-after.out` 与我从 HEAD 源码反推一致），自审 §1 表格**没有夸大**。
3. **出口覆盖**：我自己扫全树——`showToast(` 调用点 **111**（含注释）；把 `showToast(` 实参抽出后，形如
   `.message` / `String(error)` / `.stack` / `errorText` 的**未接脱敏点 0 处**（`.tmp/b27-review/sink-risk-scan.out`）；
   4 处 `showDialog(`（`Edit.ets:90`、`Index.ets:587`、`SchedulePane.ets:711`、`SettingsExportImport.ets:366`）全是静态文案或
   计划摘要，不含异常原文；`SettingsExportImport` 的 `withPanelMessage(...)` 六处全部经 `describeError()`；
   `settingsStore.lastSyncError` 的写入方是 `SettingsSync.applySyncFailure()` → `classifySyncError()`（`cleanMessage → redactSecrets`）。
   **"50 处 toast 共用脱敏点"在方向上成立**（见 I4 的数字修正）。
4. **死引用判定点**：`model/timeline.ts:265-270` 是唯一名单；`timelineWriteStore.ets:399-406` 的短路与自审描述一致；
   未知字段仍尾随（我的 `x:1` 实测保留）；`attachmentsFromMedia` / `mediaOf` / v1 jsonl / 导出均未改。
5. **`devices/**` 删写的读侧证明成立**（这条是本批最高风险项，我按数据丢失口径复核）：
   `ZIP_ENTRY_RE` 只认 `page-<N>-<sha8>.jpg`，`parseZipEntryName()`（`model/attachments.ts:165`）对 `image-<sha8>.<ext>` 返回
   `null`，而 `parseAttachmentList()`（`:286-299`）在 `entry` 解析失败时**直接丢掉 archive/entry**——所以 `image-*` 条目
   从来没有读者；`resolveImageUri()`（`attachmentStore.ets:282-309`）只按 `item.entry` 取旧 zip，而能带 `entry` 的
   `Attachment` 必先过上面的解析；导出走 `exportService` 的 `media.zip`（`<date>/<sha16>.jpg`，`exportService.ets:926-934`，
   不含 `devices/**` zip）；`sourceUri()` 全树**零调用方**（只有定义 `attachmentStore.ets:229`）；`gitMerge.ets` 确实
   **零 importer**（我自己遍历 `entry/src` 全树，`.tmp/b27-review/gitmerge-importers.out`），它是唯一还剩 devices 媒体写盘的代码。
   删掉写侧**不丢任何"曾经可读"的字节**：插图源文件在 `<filesDir>/attachments-src/`（仓库外、未被删、也不进 git）。
6. **新测试不是空断言**：VDR-02 有"去掉过滤器即复现缺陷"的对照；VDR-06/07/08 与 DWP-01…14 都是源码级 + 真实编译产物混合；
   我用真实 `parseTimelineDay`+`planUpsert` 复核了写入语义（见 I3-P1）。

## I3. 发现

**P0：无。** 没有丢掉用户可见数据（`devices/**` 旧 zip 与 `<sha256>.png` 一律未删未改；插图源图仍在仓库外），
也没有路径谎报成功。

**P1-1（"死引用已删"只对新增写入成立；旧行仍在被重新持久化）**
`services/timelineWriteStore.ets:399-406` 的排除只作用于**进站记录**（编辑器 → v1→v2 映射）。已经落盘的旧行不会经过它：
`append()` → `planUpsert()`（`model/timelineWrite.ts:202-231`）会把当日**所有**行重新规范化，而 `canonicalRecordLine()`
（`model/timeline.ts:239-253`）对未知字段"原样尾随"，于是带 `attachments[archive,entry]` 的旧行每写一次这一天就被**再持久化一次**。
我用真实编译产物实测（`.tmp/b27-review/dangling-print.out`）：给一条含 `"attachments":[{…,"archive":"2026-12-01.zip","entry":"page-0-aaaaaaaa.jpg"}]`
的旧行 + 一条新行跑 `planUpsert`，输出规范行里旧行的 `attachments` / `archive` / `entry` **仍在**。
这与本批**新写进契约的那句话**直接冲突：`docs/DATA-CONTRACT-v2.md:116`「多一条未点名的丢弃，或**让 `archive`/`entry` 再被持久化，都算违约**」。
自审 §2-M2「死引用不再落盘」与 §5「删字段」因此是**过度陈述**：本次只关掉了"新增"这一半，b25 记的"v2 记录持久化
`attachments[{archive,entry}]`"在既有日文件里依然成立，且没有任何清理/迁移路径（`canonicalRecordLine` 仍保留未知键）。
建议（不在本批要求内）：要么在 `buildRecordsText` 前对**全部**行套 `isV1OnlyRecordField` 过滤，要么在契约里把措辞收窄为
"新写入不得再产生"，并登记一条旧行清理项。

**P2-1（路径脱敏不是"整段"，且取决于前导字符；`syncError.ts:19-27`/`PATH_PATTERNS` 的注释过度承诺）**
`.tmp/b27-review/probe-independent.out` 的实测（同一 `redactSecrets`）：
- 带空格的路径只抹第一段：`open C:\Users\John Smith\AppData\token.txt failed` → `open 路径已隐藏 Smith\AppData\token.txt failed`
  （`/Users/John Smith/Library/secret.txt` 同理 → 残留 `Smith/Library/secret.txt`）。Windows 用户名带空格很常见。
- 前导字符不在 `PATH_LEAD`（`:\s"'（(“‘,;；=`）里时**完全不脱敏**：`open:/opt/secret/data/config.json failed`、
  `error [/opt/secret/x.json] failed`、`读取/opt/secret/data/config.json失败` 全部原样返回；`file:///C:/Users/GWL/token.txt`、
  `~/secret/token.txt` 也原样。
- 但**没有找到现实形状的凭据泄漏**：`ghp_/github_pat_/sk-`、引号内令牌、URL userinfo、`token=`/`signature=` 等都被打掉；
  只有人为构造的 `ghp_ABCDEF0123_456789abcdef`（体内含 `_`）会整体穿过（`\b` 在 alnum 与 `_` 之间不成立 → 整条不匹配），
  现实 ghp 令牌是纯 alnum，故只算形状边界。RS-06/07 用的都是无空格、带标准前导的干净样例，所以测试对上述缺口不敏感。
  定级 P2：泄漏的是本机目录尾部（不是凭据），但与"整段替换为 `路径已隐藏`"的措辞不符，且与自审 P2-4"已知形状"的边界相比更宽。

**P2-2（契约新句比代码宽：`pageObjects` 仍是同一族的活引用）**
`docs/DATA-CONTRACT-v2.md:116` 写"记录里不允许再出现第二份位置声明"，但 `pageObjects` 作为 §3 未知字段被**逐字节保留**，
其 `name` 就是 `image-<sha8>.<ext>`（`model/pageObjects.ts:157-165`、写入点 `:754`）——同样指向那张没人写的按天 zip。
自审 P2-1 已登记该事实，但把它记成"另一条 P2"，而新契约句的措辞覆盖了它（代码并未拒绝）。建议把该句收窄到
"媒体索引（`attachments[]`）"，或把 `pageObjects[].name` 也纳入下一次决策。

**P2-3（报告数字不精确）** 自审 §2-M1 与 §5 说"`showToast` 里出现 `describeError(` 的调用点共 **50 处 / 17 个文件**"：
我实测 **17 个文件**成立，但调用点数不是 50——`showToast(` 共 111 处，实参同一调用内含 `describeError(` 的是 **35** 处，
700 字符窗口内是 **66** 处。方向没错（确实是"几十处"），但精确数字对不上，与本文其余"精确台账"的口径不一致。

## I4. 我没能独立验证的

- **真机 / 第二设备**：toast 观感、跨设备媒体可见性、真实 IO 失败下的状态行仍 `unverified`（与自审一致）。
- **ArkTS 构建**：我没有重跑 `hvigor`（会改构建产物且需要设备/SDK 环境），只核对了日志与产物、并跑 `tsc --noEmit`；
  构建日志与最终源码 mtime 的顺序我逐项核过，**尚不足以替代独立构建**。
- **插件套件**：未跑；`git status` 确认 `packages/**` 无改动，按模块规则不欠门闸（我核对了 17 个路径清单）。
- **旧行迁移**：仓库里没有真实的多版本旧 `records.json` 夹具，我用构造夹具证明了再持久化行为，未在真实用户数据上验证。

## I5. 结论

```
Independent verdict: freeze — P0 0 / P1 1 / P2 3
```

可以 freeze 的理由：门闸与台账全部独立复现（3542/3542/0、139/139、validate 8/8、tsc 0、构建日志逐项吻合、断言 14,828→14,970
且 0 削弱/0 删除/0 改写），部署高风险项（`devices/**` 删写）的读侧证明经我独立复核成立、不丢可读数据，凭据脱敏在现实形状下有效。
但 **P1-1 必须在下一批关掉或把契约措辞收窄**（"旧行仍被再持久化"与契约 §5 新句直接矛盾），P2-1 的路径缺口应补
"带空格路径 / 非标准前导"的对抗用例（现在的 RS-06/07 对它们不敏感）。

---

# Reviewed: b29 delta（同一名 agent 的自审，**不是**独立评审）

> 本节由执行 b29 的**同一个 agent** 追加，属 **self-check**；§0–§7 的自审与 §I1–§I5 的独立评审（`planner-b28`）均不改动，
> 本节只记录 b29 对 §I3 三条发现的处理。执行子代理路由仍确定性死亡（`dsh-opencode-go` 只发布 `deepseek-v4.1-flash`，
> 无 `hy4-flash-free`），本次没有第二个 agent 参与，**不得**当第三方结论。
> 树：`0ccc3b1` + b27 工作树 + b29 增量（4 个 `.ts`：`model/{syncError,timeline,timelineWrite,pageObjects}.ts`；
> 2 份测试；`docs/DATA-CONTRACT-v2.md`；本文）。无 git 写操作，`packages/**` 未动。

## P1-1（选 option **(a)**：旧行也在写字节前清掉）→ **已关闭（执行级证据）**

- **改动**：新增纯函数 `model/timeline.withoutV1OnlyFields(record)`（复用 `isV1OnlyRecordField()` 同一份名单），
  `model/timelineWrite.buildRecordsText()` 在写字节前对**每一行**调用它。append（`planUpsert`/`planRemove`）、
  union 合并（`model/syncProtocol:787`）、导入（`exportImport.buildV2RecordsText`）三条写路径都经 `buildRecordsText()`
  产出 `records.json`，因此没有第二条能「重新持久化旧行」的路。
- **为什么不选 (b)**：(b) 把规范句改窄，等于永久承认一个违反，且旧行永远不会被清理；(a) 的代价只是「写一天 =
  重算该日全部行」——这件事本来就发生（`planUpsert` 一直重排、重排键序），而 `attachments` **没有任何读者**
  （v2 的媒体索引是**必填** `media[]`，`parseTimelineDay()` 拒绝缺 `media` 的行；旧行里的 `media[]` 由同一份
  `attachments[]` 派生，所以不丢可见数据），其它未知字段一个不动。
- **「改别的设备的行」不会坏数据**：同一版本代码对同一旧行给出同一字节（收敛不受影响）；混版本时旧行会不会被清取决于
  谁写那一天，但两种写法都已经是合法输入，且 §4 的字节序裁决 + `conflicts.jsonl` 兜底本来就在（键序规范化早就让混版本
  的规范行可能不同）。**没有新增迁移、没有删除磁盘文件**。
- **契约同步**：§5 改为「对**每一行**生效，含此前落盘的旧行」，并如实写明「从未再被写入的日文件在磁盘上仍可能保留该字段，
  下一次写入该日时被清掉」。
- **钉住**：`VDR-11`（真实 `planUpsert`：旧行 + 新行 → 字节里无 `attachments`/`archive`/`entry`，旧行 id 与 `media[]`
  仍在，`{"x":1}` 仍尾随）、`VDR-12`（直调 `buildRecordsText` = union/导入路径；先用 `canonicalRecordLine(旧行)` 做
  「本来确实带死引用」的对照，再证明写字节时消失）、`VDR-13`（契约句 `对**每一行**生效，含此前落盘的旧行` +
  `withoutV1OnlyFields(` + `withoutV1OnlyFields(records[index])` 调用点 + 名单复用：把过滤挪回进站映射、或把契约改窄，都红）。
- **评审自己的探针原样重跑**：`.tmp/b27-review/dangling-print.mjs` → `.tmp/b29/reviewer-dangling-print.out`；
  `legacy attachments/archive/entry re-persisted` 从 §I3 记录的 **true/true/true** 变为 **false/false/false**，
  `unknown x survives: true`（`{"x":1}` 仍尾随）。这条是 §I3 P1-1 的**同一个夹具、同一个探针**，不是复刻。

## P2-1（选**放宽规则**，不选收窄承诺）

- **改动**：重写 `model/syncError.ts` 的 `PATH_PATTERNS`：① 前导字符从白名单改为「只要不是会继续写下去的字符」
  （`:`、`[`、中文、`=` … 都命中），盘符规则额外允许 `/`（`file:///C:/…` 也抹，而 `https:` 的 `s:` 仍不算盘符）；
  ② 中间段允许空格（`John Smith` / `Program Files`）；③ 新增 `file://…`（保留 scheme）与 `~/…`（保留 `~/`）；
  ④ 紧贴路径的**中文说明**不再被吞（`config.json失败` → `路径已隐藏失败`），纯中文路径仍整段抹（`C:\用户\文档` 不漏目录名）。
- **已知边界（写进 `PATH_PATTERNS` 注释并由 RS-21 逐字钉住）**：未加引号、末段自带空格、后面又没有分隔符的路径只抹到第一个
  空格前（`C:\Users\John Smith failed` → `路径已隐藏 Smith failed`）；被引号/右括号封口的同形状是整段抹的；单段
  POSIX（`/opt`）仍不抹（与旧实现同口径）。
- **钉住**：`RS-16`（评审点名的 Windows/POSIX 带空格路径）、`RS-17`（`:`/`[`/中文前导 + URL 反例）、`RS-18`（`file://` 与 `~/`）、
  `RS-19`（引号封口；且 `classifySyncError` 仍判出 `timeout`/`disk`——防「抹干净了但原因没了」）、`RS-20`（中文说明归还 /
  中文路径不漏）、`RS-21`（边界 + 头部五类声明同句）。RS-10 的逐字不变集合仍绿。
- **评审自己的探针原样重跑**：`.tmp/b27-review/probe-independent.mjs` → `.tmp/b29/reviewer-probe-independent.out`；
  **路径类 LEAK 从 5 条**（`path after colon, no lead char` / `path after CJK char` / `path after "["` / `file url` /
  `home tilde path`）**降到 0**（全部 `ok`），`file://`、`~/`、UNC（含 `share$` / 带空格 share）、含空格路径都 `ok`。
  剩下 5 条 LEAK 全是**凭据形状边界**（`ghp_` 体内含 `_`、`x-access-token:` 后带空格、`token:` 冒号式、密码内含 `@`、
  协议相对 URL `//user:pass@host`）：b27 时就在，本批未动，也不在 §I3 P2-1（路径）范围内，仍归 §4 P2-4「已知形状」。

## P2-2（选**收窄句子**；这一次不能像 P1-1 那样 strip）

- **为什么不能 strip**：`pageObjects` 是 §3 的**不透明 JSON 字符串**扩展字段。要清旧行里的 `name` 就得解析并重写每条旧行的
  `pageObjects` 字符串——那会逐字节改写 §3 承诺原样保留的内容（括号、键序、浮点形状都可能变），风险远大于收益；而该 `name`
  已无读者（`archiveDay` 不再写那张 zip）。
- **改动**：契约 §5 新增边界句，把「不许第二份位置声明」限定在 `attachments[]` / `media[]` 两个**索引字段**，并点名
  `pageObjects[]` 的 `name` 是「插图是否进入共享媒体」未决 schema 决策的残留（处理时机 =「插图跨设备可见」模块）；
  `model/pageObjects.imageEntryName()` 的注释同步改写（不是媒体位置声明、无读者）。
- **钉住**：`VDR-14`（契约含 `不属于本句的「媒体索引」范围` + `pageObjects[]`；代码侧 `isV1OnlyRecordField('pageObjects')===false`、
  `imageEntryName()`/`imageObjectFromSelection()` 仍产出 `image-<sha8>.<ext>`、`pageObjects` 字符串经 `buildRecordsText`
  逐字节写出）。悄悄删掉 `name`、或把句子改回全称句，都会红。

## 门闸（b29 在最终树上重跑，全部有捕获）

| 项 | 捕获 | 结果 |
| --- | --- | --- |
| App 全量套件 | `.tmp/b29/app-suite.out` | `tests 3552 / suites 488 / pass 3552 / fail 0 / skipped 0`，exit **0**（b27 3542 → +10） |
| 脱敏定向 | `.tmp/b29/redaction-new.out` | `tests 27 / pass 27 / fail 0` |
| 死引用定向 | `.tmp/b29/vdr-new.out` | `tests 14 / pass 14 / fail 0` |
| validate-app | `.tmp/b29/validate.out` | `8/8`（70/664/913/13/2），exit **0** |
| overlay | `.tmp/b29/overlay.out` | `applied=false` / `orphans=0` |
| tsc | `.tmp/b29/tsc.out` | 0 B，`TSC_EXIT=0` |
| Rule 9 | `apps/arkui-schedule/.build-logs/build-20261201-020736.log` | **103,374 B**，mtime `02:10:05` **>** 最新源码 `pageObjects.ts` `02:04:11`；逐字 `Finished :entry:default@CompileArkTS... after 1 min 40 s 417 ms`（EXECUTED）、`BUILD SUCCESSFUL in 2 min 16 s 640 ms`、`42 tasks in total: 23 executed, 19 up-to-date`；`UP-TO-DATE.*CompileArkTS`=**0**、`\bERROR\b`=**0**；控制台 `.tmp/b29/build-console.out` `✓ 产物验收通过`、HAP 6,014,758 B / 16 条目、`[overlay] applied=false` |

**断言台账**：`redactionSurface.test.mjs` 62 → **83**（+21），`v2NoDanglingRef.test.mjs` 35 → **61**（+26）；
app 合计 14,970 → **15,017**（Δ **+47**）。**weakened 0 / deleted 0 / retarget 0**（两份文件只追加 test 与 import，
旧 VDR-01…10 / RS-01…15 / SRC-01…06 一条未改且全绿）。

## 结论（自审口径）

```
b29 self-check: P1-1 closed by option (a) + contract sentence amended; P2-1 closed by widening + boundary pinned; P2-2 closed by scoping the sentence — P0 0 / P1 0（自审）/ P2 0 新增；仍 unverified：真机、第二设备、真实多版本旧 records.json 夹具
```

**未做 / 仍然 open**：未被再次写入的日文件在磁盘上仍带 `attachments`（契约已如实写明，需一次性清理模块或等该日被写）；
`docs/MODULES.md` 的 b27 模块行未改（本批是复核增量而非新模块，计数以本节为准）；§I3 P2-3（`showToast` 调用点数 50 vs 35）
不在 b29 范围。
