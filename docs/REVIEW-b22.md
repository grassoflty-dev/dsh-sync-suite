# REVIEW — b22 批次：`uu` 入口改 https、证书术语与失败读法收口（2026-11-30，独立只读评审）

**判定：`freeze`**（P0 0 / P1 0 / P2 1）。含义：b20 冻结的五项问题在 App 侧全部闭合；没有行为回退，没有断言被削弱或删除，评审本人重跑的门禁全绿；唯一 P2 是插件 `urls.ts` 仍保留「显式 `http://` 原样放行 + 裸 `host:port` 补 `http://`」的跨面分歧，按作者声明归入独立插件模块、不阻塞本批。入口规则与中文文案的真机效果 `unverified`。

评审人：总设计师派出的独立只读执行子代理 `review-b22`（`planner-b22/review-b22`）；未写任何源码 / 测试 / 插件文案 / 被审文档，未构建、未提交、未改 `.git`；唯一新写入是本文，门禁与对照留痕在 `.tmp/b22-review/`。

---

## 1. 审查范围

- 基线：`HEAD 996db729e5580c4f2b4224a2b4d2f657d062b73d` == `origin/main`（两侧 `git rev-parse`，exit 0）。
- 工作树恰有 **6** 个 `M`（无新增/删除）：
  `apps/arkui-schedule/entry/src/main/ets/model/remoteAccess.ts`、
  `.../model/remotePinnedClient.ts`、
  `apps/arkui-schedule/tools/test/remoteAccess.test.mjs`、
  `.../remoteHints.test.mjs`、
  `docs/REMOTE-ACCESS-OPTIONS.md`、
  `packages/dsh-dots/README.md`。
- `git diff --numstat` 原文：**35/13、2/2、58/10、1/1、8/0、1/1**，合计 **+105 / −27**。全文 diff 留痕 `.tmp/b22-review/full-diff.txt`（24,173 B），零上下文 hunk 留痕 `.tmp/b22-review/full-diff-U0.txt`。行号均为工作树现状。
- 评审未采信执行方声称，所有结论由源码与亲自重跑的门禁重新推导。

---

## 2. 结论 / P0 / P1 / P2

### P0 — 无

`git diff -U0` 的全部 hunk 落在文案字符串、注释、两个新增守卫函数与其调用、测试期望与新增测试，没有控制流回退、键/顺序/默认值/`REMOTE_MODE_UU` id 变化。`uuEntranceWithScheme` 的两条分支都改为 `https://`，验证过没有任何被接受形态产出 `http://`（§3 F-3）。

### P1 — 无

四道本地门禁 + 两份插件套件均由评审亲自重跑全绿（§5）；构建日志 Rule 9 证据与 6 个源文件 mtime 自洽（§6）。

### P2 — 1（跨面，非阻塞）

**P2-1 — 插件侧仍接受显式 `http://`，与 App 新规则分歧。**
App `remoteAccess.ts:295` 新增子句 `'裸地址按 https 打开，写成 http:// 会被拒绝'`，`:329` 同步；但插件 `packages/dsh-dots/src/remote/accessMode.ts:273` 仍是 `'只填 host:port，不用带 http:// 或 https://；只有本方式接受这种裸地址'`，且 `urls.ts:293-297` 对已带协议的入口原样保留、`:304` 仍允许 `http:`、`:297` 裸 `host:port` 仍补 `http://`。即 PC 侧可生成并展示明文链接，平板侧同一入口被 `uuEntranceProblem` 拒绝（`remoteAccess.ts:746-748`）。危害低但确属用户可见含义分歧；最小修法是在独立插件文案/归一模块里把 `normalizeUuEntry` 与 `checkManualUrl` 对齐 App 的 TLS-only 规则并同步 hint，不改本批任何断言。与作者声明的「插件 `urls.ts` 裸 host http 默认另开模块」同源，不阻塞本批。

---

## 3. 逐项 F（五项冻结问题复核）

**F-3 — 已闭合。** `remoteAccess.ts:745-750` 新增 `uuEntranceProblem`，`:746` `if (/^http:\/\//i.test(text))`，`:747` 返回 `'入口写成了 http://，本方式只接受 TLS；请去掉协议只填 host:port（按 https 打开）'`；uu 分支 `:810-813` 先挡后归一，`:818` 才 `withRemoteToken`。`:766-777` `uuEntranceWithScheme` 的 `:774`/`:776` 都返回 `` `https://${text}` ``。只读探针 `.tmp/b22-review/uu-probe.mjs`（输出 `uu-probe.out`，exit 0）用 gate lane 重编的 `.build` 实测：`https://x.com`、`HTTPS://X.COM`、`abc.example.com:12345`、带空白版、`abc.example.com/dsh`、`abc.example.com`、`https://x.com:9/p` 七种被接受形态 **全部 `url.startsWith('https://') === true` 且 `http:// === false`**；`http://h:1`、`http://abc.example.com:12345`、`HTTP://…`、`Http://…` 四种全部 `ok:false`、`url === ''`、原因逐字等于 `'公网入口不可用：入口写成了 http://，本方式只接受 TLS；请去掉协议只填 host:port（按 https 打开）'`、令牌不回显。`pageTransport.ts` 未被编辑（`git diff` 为空），`:30-34` 明文警告完整；`:40-54` 的 `https:absent` / `https:mismatch` / `https:preflight-failed` 均 `action:'refuse'`，`RemoteControl.ets:402-405` 只在 `action === 'load'` 时 `webMounted = true`。diff 新增行中所有「明文」表述均为否定式（「既没有 pin 校验也无法握手」「绝不是等价替代」），没有任何一行暗示明文路径等价或安全。

**F-5 — 已闭合（App 侧）。** 精确句 `隧道映射出来的端口通常是明文 HTTP` 与 `通常是明文` 在改动后的 App 模型与两份测试文件中 grep 命中 **0**；`明文 HTTP` 在该三文件命中 **0**。剩余同类断言全部在批次外：`packages/dsh-dots/src/remote/urls.ts:283-284`（`裸 host:port 形态几乎只可能是原样转发的明文 TCP 端口`，以及 `dist/remote/urls.js:274`）、`docs/REVIEW-b20.md:111,121`（历史评审引文）、`docs/REMOTE-ACCESS-OPTIONS.md:201`（历史节，已在同文件 `:382` 明确标注「已作废」）；`accessMode.ts` 与 `README.md:117` 无此主张。

**F-1 — 已闭合（App 侧）。** 工作树 `remoteAccess.ts:295` 与插件 `accessMode.ts:273` 前缀 **逐字相同**：`'只填 host:port，不用带 http:// 或 https://；只有本方式接受这种裸地址'`；App 另加 `'裸地址按 https 打开，写成 http:// 会被拒绝'`，与 §3 F-3 实测行为一致，属**真实**补充而非虚妄承诺。插件 `checkManualUrl`（`accessMode.ts:371-392`）接受的语法（裸 `host:port` 仅 uu、完整 http(s) 任意方式）仍需插件侧同步，构成本批唯一 P2-1。

**F-4 — 已闭合（App/README 侧）。** App 用户可见文案中 `证书指纹（pin）` 恰两处且各为其表面的首次提及：`remoteAccess.ts:287`（`requires[2]`）与 `remotePinnedClient.ts:61`（`E_NO_PIN`）；`remoteAccess.ts:303,304,329` 与 `remotePinnedClient.ts:69` 均只用 `证书指纹`。App 树内剩余 `证书 pin` 全为注释（`remoteAccess.ts:742,755,764,788,803`、`RemoteControl.ets:505`），**无用户可见残留**。`README.md:117` 仅一词改为 `证书指纹（pin）`（一键一处）。`git diff packages/dsh-dots` 只有该文件一行，插件源码/文案未动；插件 `accessMode.ts:261`、`probe.ts:1536` 的 `证书 pin` 按声明冻结、另开模块。测试 `remoteAccess.test.mjs:193-194` 把「一次且仅一次」钉在 `visible = {requires, steps, fields, hint}` 上，覆盖正确。

**F-2 — 已闭合。** `remoteAccess.ts:304` 替换为 `'用平板打开这个入口；打不开时先回隧道客户端确认映射还在生效。若页面报「证书指纹与配对记录不一致」，说明隧道改写了 TLS，这个地址不能用。'`。所引标签逐字来自 `pageTransport.ts:48` `label: '证书指纹与配对记录不一致，已拒绝加载'`（`https:mismatch` 行，`action:'refuse'`）。**判断：给出失败读法是正确的选择**——仓库没有平板侧获取隧道叶证书的 affordance（b20 §4.8 `unverified`），删掉指引会丢失可执行诊断，而改写后的步骤不虚构 UI、只引用页面真实文案，因此保留而非删除是诚实且最小改法。

---

## 4. 断言计数

独立统计（`assert\.` 与 `test\(` 字面计数）：

| 文件 | HEAD | 工作树 | 结论 |
| --- | --- | --- | --- |
| `remoteAccess.test.mjs` | `assert` 196 / `test` 48 | `assert` 210 / `test` 51 | **+14 断言调用、+3 用例** |
| `remoteHints.test.mjs` | `assert` 28 / `test` 13 | `assert` 28 / `test` 13 | 纯 retarget |

按「断言调用」口径：**强化 14 / 等价 6 / 削弱 0 / 删除 0**。14 条强化 = `steps[4]` 逐字 1 + （pin）唯一性 2 + 裸地址精确 https 4 + 显式 http 拒绝循环 4 + 被接受形态 invariant 循环 3。6 条等价 retarget = `requires[2]`、字段 `hint`、裸 `host:port`、带空白入口、带令牌地址各 1，以及 `remoteHints.test.mjs:52` 的 uu 期望串 1。被删的 `http://h:1 → http://h:1` 接受断言并非失去覆盖：同一输入出现在新增拒绝循环首项（`:218-229`），且由失败改为 fail-closed 是**更强**而非更弱。新增 3 用例与 App 套件 `3453 → 3456` 相符（§5 实测 3456）。

---

## 5. 门禁（命令、留痕、原文计数、退出码）

| 命令（cwd） | 留痕 | 原文计数 | Exit |
| --- | --- | --- | --- |
| `node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json`（根） | `.tmp/b22-review/tsc.out` | 无输出；`TSC_EXIT=0` | 0 |
| `node apps/arkui-schedule/tools/validate-app.mjs`（根） | `.tmp/b22-review/validate-app.out` | `✅ 全部通过：8/8 条规则（JSON5/JSON 70 个、相对 import 650 条、main 静态 import 900 条、页面 13 个、rawfile/git 2 个文件）` | 0 |
| `node apps/arkui-schedule/tools/overlay.mjs status`（根） | `.tmp/b22-review/overlay-status.out` | `[overlay] applied=false`、`orphans=0` | 0 |
| `node --test "apps/arkui-schedule/tools/test/*.test.mjs"`（根） | `.tmp/b22-review/app-full.out` | `tests 3456 / pass 3456 / fail 0 / cancelled 0 / skipped 0 / todo 0` | 0 |
| pin 子集（`remoteAccess remoteHints remotePinnedClient tlsPin pageTransport`，根） | `.tmp/b22-review/pin-subset.out` | `111 / 111 / 0 / 0 / 0 / 0` | 0 |
| pairing 子集（5 份 `pairing*.test.mjs` + `settingsStorePairing`，根） | `.tmp/b22-review/pairing-subset.out` | `68 / 68 / 0 / 0 / 0 / 0` | 0 |
| `node --test "test/*.test.mjs"`（`packages/dsh-dots`） | `.tmp/b22-review/plugin-full.out` | `1161 / 1159 / 0 / 0 / 2 / 0` | 0 |
| `node --test "test/remote-*.test.mjs"`（`packages/dsh-dots`） | `.tmp/b22-review/plugin-remote.out` | `322 / 321 / 0 / 0 / 1 / 0` | 0 |
| 根 cwd 插件套件（对照，非本批门禁） | `.tmp/b22-review/plugin-rootcwd.out` | `1143 / 1134 / 4 / 0 / 5 / 0` | **1** |

根 cwd 插件套件的 4 个失败为 `L-14 面板把引擎那一行 urls[].note 渲染出来`、`listener-failure-channel.test.mjs`、`remote-accepting.test.mjs`、`remote-autostart.test.mjs`；本批 `git diff packages/dsh-dots` 只改 README 一行，故与失败无因果关系，属先于本批的路径相关红，登记为遗留而非发现。

---

## 6. mtime 对照

Rule 9 证据（`apps/arkui-schedule/.build-logs/build-20261130-093716.log`，评审只读核实、**未亲自跑 hvigor**）：`:1410` `> hvigor Finished :entry:default@CompileArkTS... after 2 min 14 s 808 ms`；`:1431` `> hvigor BUILD SUCCESSFUL in 4 min 39 s 495 ms`；末行 `42 tasks in total: 23 executed, 19 up-to-date` / `Build completed successfully`。计数：`CompileArkTS_Finished=1`、`UP-TO-DATE :entry:default@CompileArkTS=0`、`BUILD SUCCESSFUL=1`、`ERROR=0`。

| 文件 | mtime（+08:00） | 字节 | 早于日志？ |
| --- | --- | ---: | --- |
| `model/remoteAccess.ts` | 2026-11-30T09:30:41.1877326 | 40,369 | yes |
| `model/remotePinnedClient.ts` | 2026-11-30T09:32:11.4666625 | 16,295 | yes |
| `tools/test/remoteAccess.test.mjs` | 2026-11-30T09:32:37.7932213 | 40,887 | yes |
| `tools/test/remoteHints.test.mjs` | 2026-11-30T09:32:47.6357181 | 9,791 | yes |
| `docs/REMOTE-ACCESS-OPTIONS.md` | 2026-11-30T09:32:25.9876562 | 32,502 | yes |
| `packages/dsh-dots/README.md` | 2026-11-30T09:32:11.4780033 | 20,453 | yes |
| **build log** | **2026-11-30T09:42:30.8449204** | — | — |

6 个源文件 mtime 全部早于日志；重编产物 `tools/.build/model/remoteAccess.js` mtime 09:43:46，含 `uuEntranceProblem` 与两处 `return \`https://${text}\``，故探针跑的是新代码。

---

## 7. 一致性与真伪

- **真伪**：新增句没有承诺中继透传 TLS；「DSH 监听只说 TLS」有插件源码支撑——`packages/dsh-dots/src/remote/listener.ts:1090,1101` `TLS 证书或私钥缺失/格式非法，已拒绝启动监听（不会回落明文 HTTP）`，`service.ts:1245` 同类拒绝。明文一律被表述为「无 pin 校验 / 无法握手 / 不是等价替代」。
- **禁止改动审计**（`git diff -U0` hunk 头）：`remoteAccess.ts` 仅 `:287 / :295 / :304 / :329` 四行文案、`:737-751` 新增 `uuEntranceProblem`、`:755-764` 注释、`:776` 返回语句、`:788` 注释、`:803-805` 注释 + 4 行守卫调用；无 hunk 落在 `REMOTE_MODE_UU` id、`REMOTE_MODE_ORDER`、字段键 `manualUrl`/`token`、字段顺序、bind/host/port 表达式、`defaultRemoteAccessConfig` / `normalizeRemoteMode` 的默认 `lan`、监听文件、`pageTransport.ts`。`remotePinnedClient.ts` 只有 `@@ -61 +61 @@` 与 `@@ -69 +69 @@` 两个单行文案 hunk，逻辑/类型/码未变。
- **冗余 `if` 判定（informational，不计 P）**：`uuEntranceWithScheme:773-776` 两个分支都返回 `https://…`，属纯冗余，不改变任何输入的输出，也无断言依赖该分支区分；建议后续合并但不作为 P2。
- **文档一致性**：`docs/REMOTE-ACCESS-OPTIONS.md:376-382` 追加的更新节与 App 实测一致，并显式把 `:201` 的历史猜测作废；`README.md:117` 仅术语标注，未改 mode 语义或「插件不起监听」。

---

## 8. 未验证与遗留 P2

1. **真机 / UI**：入口归一与中文渲染无法真机验证（`hdc list targets` 为空、无 DevEco/SDK）；新规则与失败读法在平板上的实际观感 `unverified`。
2. **构建**：评审只读核实了日志与 mtime，**没有亲自运行 hvigor**；独立复现构建 `unverified`。
3. **插件 `urls.ts` 裸 `host:port` 补 `http://`**（`:297`）与显式 `http://` 放行（`:293-304`）：按作者声明另开插件模块，本批不修；其导致的跨面分歧即 P2-1，不阻塞本批。
4. **插件 `probe.ts:1536` / `accessMode.ts:261` 的 `证书 pin`**：按声明冻结，未在本批改；不影响 App/README 的术语收口。
5. **历史文档节**：`docs/REMOTE-ACCESS-OPTIONS.md:201` 的「通常明文 http / 临时规则」仍在原位，但 `:382` 已明确作废；不改历史段落是可接受的，informational。
6. **根 cwd 插件套件红**：4 个既有失败（§5），与本批 diff 无因果关系，非阻塞。
7. **F-2 失败读法可达性**：标签 `证书指纹与配对记录不一致` 在 `pageTransport.ts:48` 逐字存在且为 refuse 行；隧道改写 TLS 时是否确实走到该行属真机行为，`unverified`。

**本批不修 P2-1，登记后由 Lead 决定是否单开插件文案/归一模块；不得削弱或删除既有断言。**
