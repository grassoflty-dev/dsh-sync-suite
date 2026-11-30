# REVIEW — b23 批次：`mod-plugin-uu-tls-default` 插件侧 uu 入口 TLS 默认收口（2026-11-30，独立只读评审）

**判定：`freeze`**（P0 0 / P1 0 / P2 0）。首轮判定为 `freeze-with-fixes`（P0 0 / P1 0 / P2 1），唯一 P2 是 `normalizeUuEntry` 里残留的旧理由「只支持 http:// 或 https:// 开头的地址」；该 P2 已在一轮极小文案修补中就地收口，本轮独立再评审逐字核验 shipped 句子、重跑全部门禁与对抗探针、重算断言台账后把判定改为 `freeze`（§10）。含义：批次的六项意图全部兑现——插件 `uu` 入口与平板 `7137150` 同一套 TLS-only 规则、S/H 两句逐字一致、probe 不再给明文任何「可用」说法、无新原因码、禁止改动清单零命中、断言只强化/等价 retarget；首轮评审本人重跑的构建、套件、`tsc --noEmit`、dist 新鲜度与 54 条对抗断言全绿，本轮重跑的 66 条对抗断言亦全绿。持久化仍收显式 `http://` 的决策经核验是诚实的：没有任何表面声称该入口可用。真机、真实隧道、真实 DSH 监听均 `unverified`。

评审人：首轮为 `planner-b23` 派出的独立只读执行子代理 `review-b23-phase2`，车道 `review-b23-phase2 → dsh-opencode-go/hy4-flash-free/high`；收口后的再评审为 `planner-b23/review-b23-r2`，车道 `review-b23-r2 → dsh-opencode-go/hy4-flash-free/high`。两轮均未改源码 / 测试 / dist / 其它文档，未构建提交、未改 `.git`；仓库写入仅限本文与 `.tmp/b23-review/`（再评审新增 `*-r2.*` 留痕）。**未运行 ROOT-cwd 插件测试形式**（其 4 条 ENOENT 失败为 `docs/MODULES.md` §7.12 已登记的先于本批现象，不属本批门禁，也未「修」它）。

---

## 1. 审查范围

- 基线：`git rev-parse HEAD` = `7b3c44ce585fd3af756bf018624d9a771b7493a7`，`git rev-parse origin/main` 同值（我本人重跑，非采信执行方 capture）；与 PHASE 1 留痕 `.tmp/b23-review/baseline-head.txt:3-5` 一致。
- 首次检查时工作树恰有 **9** 个 `M`（无新增/删除）：`packages/dsh-dots/src/remote/{urls,probe,accessMode}.ts`、对应三份 `dist/remote/{urls,probe,accessMode}.js`、三份 `test/{remote-model,remote-integration,remote-probe}.test.mjs`。`git diff --numstat` 原文（按 `git diff --numstat` 输出顺序）：**9/5、16/6、16/15、9/5、36/20、16/15、22/1、37/4、15/0**，合计 **+176 / −71**。
- 门禁跑完后的第二次 `git status --porcelain` 多出第 10 项 ` M docs/MODULES.md`（内容为另一车道对 `mod-plugin-uu-tls-default` 的 §1/§2/§7.14 登记）；该行**不是两条执行车道的实现改动**，本评审只读观察、未触碰。留痕 `.tmp/b23-review/status-numstat.out`。
- **再评审基线（§10）**：`git rev-parse HEAD` 仍为 `7b3c44ce585fd3af756bf018624d9a771b7493a7`（未提交）；修复车道只动了 `src/remote/urls.ts`、`dist/remote/urls.js`、`test/remote-model.test.mjs` 三个文件。最新 `git diff --numstat -- packages/dsh-dots` 中这三份由首轮的 `dist/urls 16/15`、`src/urls 16/15`、`test/remote-model 37/4` 变为 `17/16`、`17/16`、`41/4`（前两份各 +1/+1 为一句替换；后者 +4 行为 1 行注释 + 3 条新断言）；其余六份 numstat 不变。工作树状态仍为同样的 9 份 `M` + 本文 `??`，未新增/删除源码或测试文件。
- 先读材料（均只读）：`C:\Users\GWL\Desktop\itwillclaude\项目理解.md`、`docs/REVIEW-b22.md`（本批 P2-1 的出处，结构/计数口径/证据风格照此）、`docs/MODULES.md` §7.12/§7.13（含 4 条 ROOT-cwd ENOENT 的先验登记）、`git show 7137150 -- apps/arkui-schedule/entry/src/main/ets/model/remoteAccess.ts`（平板规则）、PHASE 1 的四份 baseline capture。所有结论由 diff 与本人重跑的门禁重新推导，不采信执行方声称。
- 全文 diff `.tmp/b23-review/full-diff.txt`（30,646 B），零上下文 hunk `.tmp/b23-review/full-diff-U0.txt`（24,777 B）；行号均为工作树现状。

---

## 2. 结论 / P0 / P1 / P2

### P0 — 无

`git diff -U0` 的全部 hunk 落在 uu 归一函数、uu 字段一句 hint、probe 的 uu 分支、注释、三份测试逐字替换与新增用例。没有控制流回退、没有键/顺序/默认值/id 变化；被接受形态在源码与 built dist 两侧都只产出 `https://`（§3.1、§7）。

### P1 — 无

四道门禁（build ×2、`node --test` 全量、`tsc --noEmit`、dist 新鲜度）+ 本人 54 条对抗断言均通过（§5、§6、§7）。`probe.ts` 新增对 `urls.ts` 的运行时 import 无环（`urls.ts` 只从 `./types.js` import 类型），`tsc` exit 0、套件 1165/1163/0/2 与我的 `runProbe` 注入式探针共同证明可用。

### P2 — 0（首轮为 1；P2-1 已在收口轮关闭，见 §10）

**P2-1 — `normalizeUuEntry` 残留「只支持 http:// 或 https:// 开头的地址」。** `packages/dsh-dots/src/remote/urls.ts:306`（`dist/remote/urls.js:298`）：`return urlFail('公网入口不可用：只支持 http:// 或 https:// 开头的地址')`。该分支由 `scheme://` 且非 http(s) 的输入触发（如 `ftp://host/`），而本批之后 uu 对显式 `http://` 是 fail-closed 的——这句「只支持 http://」是事实错误的旧理由，属于用户可见的红字。我的对抗探针实测：`ftp://host/ ⇒ ok:false, url:'', reason:'公网入口不可用：只支持 http:// 或 https:// 开头的地址'`（`.tmp/b23-review/uu-adversarial.out`）。最小修法：把这句改为 `公网入口不可用：只支持 https:// 开头的地址或裸 host:port（按 https 打开）`，重建 dist 并同步该断言；不改 S、不改测试计数口径。两处同源，一句话即可闭合，故不阻塞本批。

**收口记录（再评审，保留上文作为历史）**：修复车道**没有**采用我建议的措辞，而是改为逐字 `公网入口不可用：只支持 https:// 开头的地址（本方式只接受 TLS）`（`src/remote/urls.ts:306` / `dist/remote/urls.js:298`），并在既有 uu `ftp://` 用例内加了 3 条断言。我按 shipped 句子本身复核（不按我偏好的句子）：旧句在 src:266 / dist:256 的 `normalizeManualUrl` 中各恰好存活一次且仍为真，S 未动，doc-comment 已同步；66 条对抗断言与四道门禁全绿。判定 **P2-1 closed**，P2 归零（措辞审判见 §10）。

---

## 3. 逐项核验（批次意图 1–7）

**3.1 归一规则与 S 逐字（意图 1）。** `src/remote/urls.ts:292-309`：`:293` 先 `if (/^http:\/\//i.test(text))`，`:296` `return urlFail(S)`；`:298` `const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : \`https://${text}\``——旧的 `:295-297` 三元分支（含 `/` 补 https、否则补 `http://`）被整段删除，裸 `host:port` 与带路径入口一律补 https。平板侧 `git show 7137150` 的 `uuEntranceProblem` 用**同一个** `/^http:\/\//i`，`uuEntranceWithScheme` 两条分支都返回 `` `https://${text}` ``。逐字校验 `.tmp/b23-review/S-H-parity.out`：`TABLET_tail_present=True`、`TABLET_prefix_present=True`、`PLUGIN_urls_S_present=True`；S = `公网入口不可用：入口写成了 http://，本方式只接受 TLS；请去掉协议只填 host:port（按 https 打开）` = 平板前缀 `公网入口不可用：` + 平板原因尾句。我的探针覆盖 `http://h:1`、`HTTP://HOST:1`、`Http://host:1`、`http://abc.uuyc.com:12345`：全部 `ok:false`、`url:''`、`reason === S`、令牌不回显（§7）。

**3.2 字段 hint H 逐字（意图 2）。** `src/remote/accessMode.ts:273` / `dist/remote/accessMode.js:249`：`只填 host:port，不用带 http:// 或 https://；只有本方式接受这种裸地址。裸地址按 https 打开，写成 http:// 会被拒绝`，与平板 `remoteAccess.ts:295` 逐字一致（`.tmp/b23-review/S-H-parity.out` 的 `TABLET_H_present=True`、`PLUGIN_accessMode_H_present=True`）。hunk 只动这一行，字段键/顺序/`required` 未变。

**3.3 probe 收口（意图 3）。** `src/remote/probe.ts:1532-1558` 新增 `const built = urlForMode('uu', settings, { lanAddress: null, dshPort: deps.dshPort ?? 0 })`：`:1537-1544` 当 `!built.ok` 时 `uu-entry` 报 `fail`，message 取 `built.reason`（对 http:// 即 S），hint 为 `请把入口改成裸 host:port 或 https://…；入口一律按 https 打开，写成 http:// 会被拒绝。`；`:1547-1558` 成功分支才保留 `uu-entry:ok` + `uu-reachable:unknown` / `uu-ws-upgrade:unknown`，且 `uu-reachable` hint 改为「一律按 https:// 打开，写成 http:// 会被拒绝」。空入口 `:1528` 的 hint 也补了「裸地址按 https 打开，写成 http:// 会被拒绝」。改动后 uu 分支内所有文案没有一句暗示明文可用（P2-1 的 http:// 提法出现在 `urls.ts` 而非 `probe.ts`）。我自己用测试文件的 `makeDeps` 注入假 `connect`/`command` 驱动 `runProbe('uu', …)`：`http://` → `uu-entry:fail` 且 message **逐字等于 S**、整体 `fail`；裸 `host:port` → `uu-entry:ok` 且可达性/WS 仍 `unknown`；空入口 → `fail`；`ftp://` → `fail`（无假阳性）。

**3.4 持久化决策审判（意图 4）。** `checkManualUrl` 的 uu 分支一字未改，仍接受显式 `http://`；新增注释（`accessMode.ts:364-370` / `dist:337-343`）明确写出理由：平板 `normalizeRemoteAccessConfig` 也逐字存 manualUrl、只在拼链接时拒绝，插件若收紧保存会打断已存配置并破坏两端一致性。**判断：诚实。** 没有任何表面声称这条已存入口可用：`urls.urlForMode('uu')` 对它 fail-closed（§3.1）；`probe` 报 `uu-entry:fail`（§3.3）；`remoteShowLink`（`service.ts:1466-1467` `if (!built.ok) throw new Error(built.reason)`）失败且不回显令牌（新联调用例 `remote-integration.test.mjs:166-185` 钉住 `ok:false`、`message.includes(S)`、无令牌回显）；`service.ts:1034-1043` 的 `status()` **只在 `built.ok` 时才把 url 放进 `urls[]`**，故状态面板不展示这条入口的链接；字段 hint 也先写了「写成 http:// 会被拒绝」。「保存成功」与「可用」是两件事，代码与文案各自说真话，决策可以冻结。

**3.5 原因码/导出（意图 5）。** `git diff -U0` 无 `UrlResult` 字段、无 `export` 行、无 `E_*` 字面量变更（留痕可由 `full-diff-U0.txt` 全文核对）；`src/remote/types.ts` 不在改动清单。联调新用例断言 `link.error.code === 'E_INTERNAL'`，这是 `service.ts:1466-1467` 抛普通 `Error` 后 RPC 的既有映射（`remote-rpc.test.mjs` 已有同类用例），没有新增原因码。`urlForMode` 原本就已导出，probe 只是复用。

**3.6 禁止改动审计（意图 6）。** 9 条路径全在 `packages/dsh-dots` 内；无 `.ets`/app 文件、无其它 docs、无 locale、无 README。hunk 头逐条核对：
- `urls.ts` 仅 `:273,:277-281,:283-286` 注释与 `:293-298` `normalizeUuEntry`；`normalizeManualUrl`（`:252-269`）的 `http://` 默认一字未动，lan/ipv6/tailscale/cloudflare/manual 分支零 hunk（`:328-370` 只作上下文）。
- `accessMode.ts` 仅 `:273` hint 与 `:364-367` 注释；mode id `uu`、`REMOTE_MODE_ORDER`、settings 键与形状、`hostsListener:false`、`availability:'needs-setup'`、`lan` 默认零 hunk。
- `probe.ts` 仅文件头注释、`:32` import、`:1528` 与 `:1530-1546` uu 分支；check id `uu-entry`/`uu-reachable`/`uu-ws-upgrade` 与两处 `unknown` 级别不变；listener 行为、其它 mode 的 probe 零 hunk。
- 三份 dist 的 hunk 头与 src 一一对应（`:249`、`:337-343`、`:17-24`、`:1012-1023`、`:263-286`），是 `node scripts/build.mjs` 的编译产物（§6 证明新鲜）。

**3.7 全树 surviving-claims 扫描（任务 A）。** 完整清单与 file:line 见 `.tmp/b23-review/greps-full-tree.out`：P2-1 为唯一 in-scope 发现；informational 四项——`probe.ts:1439`/`dist:952` 的「明文 http，仅限可信网络」属 manual 分支（manual 保留 http 默认，明确不在本批范围）；`test/client-remote-render.test.mjs:519` 是**假状态 fixture**里的旧 hint，测试用例没有把它与线上 `REMOTE_MODES` 比对，线上 hint 已更新，不构成宣称；`locale/zh.json:77` + `src/client.js:143`/`dist/client.js:143,1532` 的「当前为明文 HTTP」只由 `client.js:1621-1625` 在 lan/ipv6 渲染，uu 不是 lean transport 选项；`README.md:117` 的 uu 行无明文承诺。

---

## 4. 断言计数

独立统计（`assert\.` 与 `test\(` 字面计数，`assert\.[A-Za-z]+\(` 调用点交叉核对完全相同；HEAD 用 `git show HEAD:<path>`，工作树用 UTF-8 读文件；首轮留痕 `.tmp/b23-review/assert-census.out`，再评审重算留痕 `.tmp/b23-review/assert-census-r2.out`（701 B）、逐文件 diff `.tmp/b23-review/test-diff-r2.txt`（16,656 B））：

| 文件 | HEAD assert / test | 首轮工作树 assert / test | 再评审工作树 assert / test | 结论 |
| --- | --- | --- | --- | --- |
| `packages/dsh-dots/test/remote-model.test.mjs` | 301 / 32 | 308 / 34 | **311 / 34** | +10 断言、+2 用例（较首轮 +3 断言，用例数不变） |
| `packages/dsh-dots/test/remote-integration.test.mjs` | 62 / 8 | 68 / 9 | **68 / 9** | +6 断言、+1 用例 |
| `packages/dsh-dots/test/remote-probe.test.mjs` | 177 / 38 | 185 / 39 | **185 / 39** | +8 断言、+1 用例 |
| **合计** | **540 / 78** | **561 / 82** | **564 / 82** | **+24 断言、+4 用例** |

与 PHASE 1 基线 capture 的 HEAD 数字逐项吻合；套件总数 1159→1163 pass、1161→1165 tests（+4 用例数差由 `remote-model` +2 / `remote-integration` +1 / `remote-probe` +1 解释；新增断言未增加用例数，故 tests 仍 1165；`assert` +24 与下表分类一致）。再评审的新断言全部落在既有 `ftp://` 用例内，无新 `test(` 包装。

按「源码中 `assert.*` 调用点出现次数」口径（与基线 capture 同一口径；循环体的多次运行不重复计数）：

- **等价 retarget = 3**：
  1. `remote-model.test.mjs:611`：删 `assert.equal(hostPort.url, 'http://abc.uuyc.com:12345/')`，加 `assert.equal(hostPort.url, 'https://abc.uuyc.com:12345/')`。同一输入、同一严格相等断言，期望值改为本批正确行为——**retarget 而非删除**（旧明文 pin 仍被同一位置的断言钉住，只是钉成新值）。
  2. `remote-model.test.mjs:643`：删字面量 `'http://abc.uuyc.com:12345/?token=rt_plain_0123456789'`，加 `'https://abc.uuyc.com:12345/?token=rt_plain_0123456789'`；`appendAccessToken` 断言本身未动，同样**是 retarget**。
  3. `remote-integration.test.mjs:152`：删 `assert.match(link.data.url, /^http:\/\/abc\.uuyc\.com:12345\/\?token=/)`，加 `/^https:\/\/…/` 版本；showLink 断言保留。
     > 基线纠正（informational）：`.tmp/b23-review/baseline-http-pins.txt:55,63` 称 HEAD 只有两条 uu 明文 pin、integration 无 `http://`；直接 `git show HEAD:…` 证明 integration `:152` 是**第三条** uu 明文 pin。执行方把三条都 retarget 了，漏记在 PHASE 1 capture，不构成本批缺陷。
- **强化 = 24**（首轮 21 + 收口轮 3）：`remote-model` +7（新「显式 http:// 拒绝」循环 4 条：`ok:false` / `url===''` / `reason===S` / 令牌不回显；新「被接受入口一律 https」循环 3 条：`ok:true` / `startsWith('https://')` / `!startsWith('http://')`）；`remote-integration` +6（新用例钉住「http:// 可原样落盘、`showLink` 必须 fail、`E_INTERNAL`、message 含 S、无令牌回显」）；`remote-probe` +8（空入口 hint 的 https 句 +1、`uu-reachable` hint 两条 +2、新「http:// → fail、原因逐字、总判定 fail」用例 +5）。收口轮在 `remote-model` 的 `badScheme`（`ftp://host/`）用例内再加 3 条：`reason` 逐字等于 shipped 新句、`includes('只支持 http://') === false`、`includes('https://') === true`——全部是拒绝/不变量方向的强化，没有替换或放宽既有断言。
- **削弱 = 0**：被删的三条断言各有同位置、同或更强谓词的替代（R1–R3）；没有任何 `assert.*` 被换成宽松匹配、被注释掉、或改成 `ok` 期望，新增断言全部是拒绝/不变量方向的反向检查。
- **删除 = 0**：没有断言行或 `test(` 用例被移除而无替代；三份文件用例数分别 `32→34`、`8→9`、`38→39`，全部上升。旧「http:// 接受」期望的消失是**行为反转后的 retarget**——同一输入仍被断言覆盖，只是从「应产出明文」变成「必须拒绝」，比原来更强。

---

## 5. 门禁（命令、留痕、原文计数、退出码）

全部由评审本人在本机重跑，未采信执行方 capture。

| 命令（cwd） | 留痕（字节） | 原文计数 | Exit |
| --- | --- | --- | --- |
| `node scripts/build.mjs`（`packages/dsh-dots`） | `.tmp/b23-review/build-1.out`（177 B） | `[plugin] dist/index.js + dist/client.js 已生成`；`BUILD_EXIT=0` | 0 |
| `node --test "test/*.test.mjs"`（`packages/dsh-dots`） | `.tmp/b23-review/test-full.out`（122,489 B）；摘录 `.tmp/b23-review/suite-block.txt`（397 B） | `ℹ tests 1165` / `ℹ suites 0` / `ℹ pass 1163` / `ℹ fail 0` / `ℹ cancelled 0` / `ℹ skipped 2` / `ℹ todo 0` / `ℹ duration_ms 65109.186`；`TEST_EXIT=0` | 0 |
| `node scripts/build.mjs`（第二次，同 cwd） | `.tmp/b23-review/build2.out`（178 B） | `BUILD2_EXIT=0`；输出同上 | 0 |
| `git status --porcelain packages/dsh-dots/dist`（仓库根） | `.tmp/b23-review/dist-status.out`（930 B） | 仍恰为三条 ` M .../dist/remote/{accessMode,probe,urls}.js`，无新增/未跟踪产物 | 0 |
| `node node_modules/typescript/bin/tsc -p packages/dsh-dots/tsconfig.json --noEmit`（仓库根） | `.tmp/b23-review/tsc-noemit.out`（174 B） | 无诊断输出；`TSC_EXIT=0` | 0 |
| SHA256 ×3 → `node scripts/build.mjs` → SHA256 ×3（`packages/dsh-dots`） | `.tmp/b23-review/dist-hash-stability.out`（944 B） | `IDENTICAL=True`；`BUILD3_EXIT=0` | 0 |
| `node .tmp/b23-review/uu-adversarial.mjs`（仓库根） | `.tmp/b23-review/uu-adversarial.out`（2,789 B） | `ADVERSARIAL_OK passes=54 injected_connect_calls=4 injected_command_calls=0`；`PROBE_EXIT=0` | 0 |
| S/H 逐字对照（`git show 7137150` + 两份 src） | `.tmp/b23-review/S-H-parity.out`（283 B） | 五项 `True` | 0 |
| 全树文案扫描 / 断言台账 / 状态与 numstat / 全文 diff | `.tmp/b23-review/greps-full-tree.out`（2,144 B）、`assert-census.out`（2,540 B）、`status-numstat.out`（1,298 B）、`full-diff.txt`（30,646 B）、`full-diff-U0.txt`（24,777 B） | 见 §1/§3.7/§4 | — |
| PHASE 1 baseline（读取，非重跑） | `baseline-head.txt`（1,133 B）、`baseline-assert-census.txt`（584 B）、`baseline-http-pins.txt`（5,578 B）、`baseline-wording.txt`（6,753 B） | 与重导出的 HEAD 一致（§1/§4） | — |

**再评审重跑（全部本人执行，留痕均为 `*-r2.*`，与上表并存作为历史；字节数由 `Get-ChildItem` 实测）：**

| 命令（cwd） | 留痕（字节） | 原文计数 | Exit |
| --- | --- | --- | --- |
| `node scripts/build.mjs`（`packages/dsh-dots`） | `.tmp/b23-review/build-1-r2.out`（69 B） | `[plugin] dist/index.js + dist/client.js 已生成`；`BUILD_EXIT=0` | 0 |
| `node --test "test/*.test.mjs"`（`packages/dsh-dots`） | `.tmp/b23-review/test-full-r2.out`（122,340 B）；摘录 `.tmp/b23-review/suite-block-r2.txt`（146 B） | `ℹ tests 1165` / `ℹ suites 0` / `ℹ pass 1163` / `ℹ fail 0` / `ℹ cancelled 0` / `ℹ skipped 2` / `ℹ todo 0` / `ℹ duration_ms 62968.4643`；`TEST_EXIT=0` | 0 |
| SHA256 ×3 → `node scripts/build.mjs` → SHA256 ×3（`packages/dsh-dots`） | `.tmp/b23-review/dist-stability-r2.out`（741 B） | 三份 `IDENTICAL=True`；`BUILD2_EXIT=0` | 0 |
| `git status --porcelain packages/dsh-dots/dist`（仓库根） | `.tmp/b23-review/dist-status-r2.out`（138 B） | 仍恰为三条 ` M .../dist/remote/{accessMode,probe,urls}.js` | 0 |
| `node node_modules/typescript/bin/tsc -p packages/dsh-dots/tsconfig.json --noEmit`（仓库根） | `.tmp/b23-review/tsc-noemit-r2.out`（16 B） | 无诊断输出；`TSC_EXIT=0` | 0 |
| `node .tmp/b23-review/uu-adversarial.mjs`（仓库根，已扩展） | `.tmp/b23-review/uu-adversarial-r2.out`（3,218 B）；探针脚本 `uu-adversarial.mjs` 由首轮 7,493 B 版本就地扩展（新增 r2 句子/ftp/manual 检查，未删原检查） | `ADVERSARIAL_OK passes=66 injected_connect_calls=4 injected_command_calls=0`；`PROBE_EXIT=0` | 0 |
| 断言台账重算 / 三份测试 diff | `.tmp/b23-review/assert-census-r2.mjs`（1,507 B）、`assert-census-r2.out`（701 B）、`test-diff-r2.txt`（16,656 B） | `HEAD 540/78 → WORKTREE 564/82`（§4） | 0 |

工具误操作留痕（**不是门禁、无源码影响**）：`.tmp/b23-review/build2-dist-fresh.out`（759 B）第一次用 `node --cwd …` 被 Node 拒绝（`bad option: --cwd`，exit 9）；随后以正确 cwd 重跑并写入 `build2.out`。另有一次在仓库根误跑 `node scripts/build.mjs`（exit 1）的哈希对照也被正确 cwd 的 `dist-hash-stability.out` 覆盖。这两次失败只影响留痕文件，不影响工作树——之后的 `git status` 与哈希稳定性证明 dist 未被写坏。

---

## 6. dist 新鲜度与构建产物

- 两次 `node scripts/build.mjs` 均 exit 0；第二次之后 `git status --porcelain packages/dsh-dots/dist`（`.tmp/b23-review/dist-status.out`）仍只有三份预期 M，**没有新增、没有未跟踪文件**——说明 dist 与当前 src 同批，不存在「源码对、产物旧」导致的假红。
- 更强的字节级证据（`.tmp/b23-review/dist-hash-stability.out`）：构建前后 SHA256 完全一致——`urls.js CD2832AF…A474A9`（20,457 B）、`probe.js DC1B3B81…1002426`（54,784 B）、`accessMode.js A992DCB0…E9D3ECC`（26,153 B），`IDENTICAL=True`。即再次编译是幂等的，工作树 dist 就是 `tsc` 当前输出。
- 产物内容由 built dist 直接验证（`.tmp/b23-review/uu-adversarial.out` 首行）：`S_in_urls:true`、`uu_old_bare_http_branch:false`、`uu_bare_https_branch:true`、`manual_http_default_kept:true`、`H_in_accessMode:true`。**注意**旧 `` `http://${text}` `` 仍存在于 dist 的 `normalizeManualUrl`（`:256`），这是 `manual` 既有默认、本批刻意不动；被删的是 `normalizeUuEntry` 内的同名分支（§3.1）。
- **再评审（收口后）**：两次新构建 `BUILD_EXIT=0` / `BUILD2_EXIT=0`（`build-1-r2.out`、`dist-stability-r2.out`）；第二次构建前后 SHA256 三份全等（`IDENTICAL=True`）：`urls.js B485B148…A28D3D`（20,520 B，较首轮 20,457 B 多 63 B 即新句替换）、`probe.js DC1B3B81…1002426`（54,784 B）、`accessMode.js A992DCB0…E9D3ECC`（26,153 B）；后两份哈希与首轮完全相同，证明修复车道只改了 urls。`dist-status-r2.out` 仍是三份预期 `M`、零新增/零未跟踪。built dist 内新句 `dist:298` / 旧句 `dist:256`（manual）各恰好一次，S 在 `dist:287` 仍逐字不变（`.tmp/b23-review/uu-adversarial-r2.out` 的 `dist-sentence-r2` 行）。

---

## 7. 对抗探针（本人独立、只读、可丢弃）

脚本 `.tmp/b23-review/uu-adversarial.mjs`（7,493 B），从 `dist/remote/urls.js` 与 `dist/remote/probe.js` import，全部断言在 `.tmp/b23-review/uu-adversarial.out`（2,789 B），`PROBE_EXIT=0`，54 条断言通过：

| 入口 | `ok` | `url` / `reason` |
| --- | --- | --- |
| `http://h:1` / `HTTP://HOST:1` / `Http://host:1` / `http://abc.uuyc.com:12345`（均带 token） | false | `url:''`；`reason` **逐字等于 S**；令牌不回显 |
| `abc.example.com:12345` / `  abc.example.com:12345  ` | true | `https://abc.example.com:12345/` |
| `abc.example.com/dsh` | true | `https://abc.example.com/dsh` |
| `https://abc.example.com:12345/p?x=1` | true | 原样 `https://…` |
| `HTTPS://ABC.EXAMPLE.COM:12345` | true | `https://abc.example.com:12345/` |
| 带令牌的被接受入口 | true | `https://abc.example.com:12345/`，`urlForMode` 自身不追加令牌（showLink 才拼） |
| `ftp://host/` | false | 首轮：`url:''`，reason 为当时 §2 P2-1 的旧句；收口轮：reason 为 shipped 新句 `公网入口不可用：只支持 https:// 开头的地址（本方式只接受 TLS）`、`advertises_http:false`（`uu-adversarial-r2.out`） |
| `abc.example.com:999999` | false | `url:''`，reason 为「地址解析失败」；令牌不回显 |

`runProbe('uu', …)` 用 `test/remote-probe.test.mjs:68-89` 的 `makeDeps` 同型注入假 `connect`/`command`/`interfaces`（无真实网络、无系统命令）：`http://` → `uu-entry:fail`、message **=== S**、hint 给出 `裸 host:port 或 https://` 与「写成 http:// 会被拒绝」、总判定 `fail`；裸地址 → `uu-entry:ok` 且 `uu-reachable:unknown` / `uu-ws-upgrade:unknown`；空入口 → `uu-entry:fail`、hint 含「裸地址按 https 打开」；`ftp://host/` → `uu-entry:fail`（无假阳性 ok）。

---

## 8. 一致性与真伪 / 原因码决定

- **真伪**：源码新增的所有「只接受 TLS / 明文不能用」表述与平板 `7137150` 的提交理由一致，不虚构中继能力；`urls.ts` 注释承认「是否真的可用、隧道有没有改写 TLS 只能实测」，没有把 S 说成端到端保证。P2-1 是**首轮唯一**反向残留（旧句仍把 http:// 列为支持项；该残留已在收口轮关闭，见 §10）。
- **原因码决定**：`UrlResult {ok,url,reason}` 形状、导出符号集合、`E_*` 集合三者都未变；失败仍用既有 `urlFail(reason)` 与 RPC 既有 `E_INTERNAL` 映射。没有本批新增的 typed 码需要登记。
- **联调决定**：`checkManualUrl` 的宽容不是遗漏——新增注释给出与平板一致的正当理由，且 §3.4 列出的所有消费面都拒绝把已存 http:// 当可用入口；判为诚实、可冻结。
- **并发观察**：评审期间 `docs/MODULES.md` 被另一车道加入本模块登记（§1），不在本评审写权限内，未改、未计为本批缺陷。

---

## 9. 未验证与遗留 P2

1. **真机 / UI**：没有平板（`hdc list targets` 为空、无 DevEco/SDK），S 红字与 H 提示在设置页/探测面板的换行、出现时机 `unverified`。
2. **真实隧道 / 真实 DSH 监听**：裸 `host:port` 经第三方隧道形成的 `https://` 链接能否真的打开、隧道是否原样转发 TLS、证书 pin 何时校验，全部 `unverified`；本评审只证明拼串规则与文案，不证明可达性。
3. **设备端一致性**：平板 `normalizeRemoteAccessConfig` 的「逐字存 manualUrl」是读 `git show 7137150` 的提交理由与 `docs/REVIEW-b22.md` 的既有结论，未在真机保存一次 http:// 再打开验证，`unverified`。
4. **ROOT-cwd 插件测试形式**：按指示未跑；§7.12 登记的 4 条 ENOENT 失败仍属遗留，与本批 9 路径 diff 无因果关系，不阻塞。
5. **遗留 P2-1（首轮历史，现已关闭）**：§2 的一行旧理由，当时建议随后极小修补（src + dist + 断言），不得借修补削弱/删除既有断言；收口轮已照此完成，实测无削弱/删除（§10）。
6. **informational**：§3.7 四项旧文案/fixture 保留原样，不影响本批冻结；`client-remote-render.test.mjs:519` 的旧 hint fixture 可在后续清理时顺手 retarget，但不要与 P2-1 混为一笔。

**首轮结论（历史）：冻结本批行为，P2-1 登记后单开极小文案修补；不得削弱或删除既有断言。** 该修补已落地，收口后的最终结论见 §10。

---

## 10 再评审（P2-1 收口后）

车道 `review-b23-r2 → dsh-opencode-go/hy4-flash-free/high`，独立只读；`git rev-parse HEAD` 未变（`7b3c44ce…`），批次仍未提交。本文前面各节保留首轮历史，本节只记录 delta。

**delta 改了什么（修复车道，非本评审）**：`src/remote/urls.ts:306` 与 `dist/remote/urls.js:298` 的一句话 `公网入口不可用：只支持 http:// 或 https:// 开头的地址` → 逐字 `公网入口不可用：只支持 https:// 开头的地址（本方式只接受 TLS）`；src 的 doc-comment  bullets（`:279-281`）同步改为「显式 http:// 拒 / 其它 scheme 只说 https / 裸地址补 https」，dist 注释（`:269-271`）同步；`test/remote-model.test.mjs` 的既有 `badScheme`（`ftp://host/`）用例新增 3 条断言（`reason` 逐字等于新句、`!includes('只支持 http://')`、`includes('https://')`），未新增 `test(` 用例。三份文件 numstat 由 `16/15、16/15、37/4` → `17/16、17/16、41/4`，其余六份不变；S（src:296 / dist:287）与 `manual` 的旧句（src:266 / dist:256）零 hunk。本评审只写入本文与 `.tmp/b23-review/*-r2.*`，未碰源码/测试/dist/MODULES.md/README、未提交推送、未改 `.git`。

**shipped 措辞审判（按实际句子，不按我首轮偏好的句子）**：(a) **是**——新句完全不提 `http://`，不再把明文列为支持项；(b) **是，但较简**——它给出唯一可接受的形态「https:// 开头的地址」，对触发本分支的输入（文本带 `scheme://` 且非 http(s)，如 `ftp://`）这就是明确的下一步（换成 https:// 或按字段提示改填裸 host:port）；它不如 S 那样逐字给出编辑方法，但并未无下一步；(c) **是，语境内不误导**——该分支只在带非 http(s) `scheme://` 时可达，裸 `host:port` 从不进入此分支、由上一行直接补 https，所以「只支持 https:// 开头的地址」对用户实际输入描述正确。我首轮建议的 `…或裸 host:port（按 https 打开）` 会把不可达的输入形态混进错误文案，shipped 句子更短且不失真实，故**不另起 P2**。

**门禁（本次重跑，`*-r2.*`）**：build ×2 exit 0；`node --test "test/*.test.mjs"` → `ℹ tests 1165 / suites 0 / pass 1163 / fail 0 / cancelled 0 / skipped 2 / todo 0 / duration_ms 62968.4643`，`TEST_EXIT=0`；`dist-status-r2.out` 三份预期 M、无新增；第二次构建前后 SHA256 ×3 全等（`urls.js B485B148…A28D3D` / `probe.js DC1B3B81…1002426` / `accessMode.js A992DCB0…E9D3ECC`）；`tsc --noEmit` exit 0、无诊断。未跑 ROOT-cwd 插件测试形式（§7.12 先于本批的 4 条 ENOENT）。

**探针（`uu-adversarial-r2.out`，9,835 B 扩展脚本）**：`ADVERSARIAL_OK passes=66`，`PROBE_EXIT=0`。`ftp://host/` → `ok:false, url:'', reason` 逐字为新句、`advertises_http:false`，probe 内 `uu-entry:fail` 且 message 同为新句；`http://h:1` / `HTTP://HOST:1` / `Http://host:1` 仍逐字等于 S；全部被接受入口产出 `https://`（含 `HTTPS://` 大写归一化与带 token 入口，token 不回显）；`manual` 的 `ftp://` reason 仍为旧句 `只支持 http:// 或 https:// 开头的地址`。

**断言台账（重算）**：HEAD 540/78 → 工作树 **564/82**（model 311/34、integration 68/9、probe 185/39）；分类 **强化 24 / 等价 retarget 3 / 削弱 0 / 删除 0**，较首轮 561/82 只多 3 条强化断言，用例数不变。

**仍未 `unverified`**：真机/设置页红字与提示的换行和出现时机；真实第三方隧道下的裸 `host:port` 是否真能形成可打开的 `https://`、隧道是否改写/终止 TLS；真实 DSH 监听器与证书 pin 的端到端校验；设备端 `normalizeRemoteAccessConfig` 真机保存 `http://` 后重开的行为。以上均非本评审可证，不因文案收口而改变。

**最终判定：`freeze`，P0 0 / P1 0 / P2 0；P2-1 closed。**
