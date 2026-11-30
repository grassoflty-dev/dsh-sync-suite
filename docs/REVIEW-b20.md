# REVIEW — b20 批次：`uu` 槽文案改为「第三方隧道（公网地址）」（2026-11-30，独立只读评审）

**判定：`freeze`**（P0 0 / P1 0 / P2 5）。含义：无行为变化、无断言被削弱或删除、三道门禁均由评审本人重跑全绿、五项 P2 文案对齐问题登记为非阻塞跟进；文案改动无法在真机上验证。

评审人：总设计师派出的独立只读执行子代理 `review-b21`（`planner-b21/review-b21`）；未写任何源码、未构建项目产物、未提交、未改 `.git`；其唯一写入是 `.tmp/b21-review/` 下的门禁与对照留痕，每道门禁均由该评审自己重跑。本文是该报告在 Designer 文档 lane 下的转录，不是新评审。

---

## 1. 审查范围

- 基线：`HEAD 4350a1ca556a60d4c01b4cf76ff6cac698b6030e` == `origin/main`（两侧 `git rev-parse`，exit 0）。
- 工作树恰有 4 个 `M`：`apps/arkui-schedule/entry/src/main/ets/model/remoteAccess.ts`、`apps/arkui-schedule/tools/test/remoteAccess.test.mjs`、`apps/arkui-schedule/tools/test/remoteHints.test.mjs`、`packages/dsh-dots/README.md`。
- `git diff --numstat` 原文：

```
32	31	apps/arkui-schedule/entry/src/main/ets/model/remoteAccess.ts
52	33	apps/arkui-schedule/tools/test/remoteAccess.test.mjs
10	7	apps/arkui-schedule/tools/test/remoteHints.test.mjs
1	1	packages/dsh-dots/README.md
```

合计 **+95 / −72**，恰 **4** 文件；无其他条目。模块：`mod-app-remote-access-copy` + `mod-plugin-readme-relay-copy`；插件对等改动已提交于 `43b7b83`（`git cat-file -t` = `commit`、`git merge-base --is-ancestor 43b7b83 HEAD` exit 0）。全文 diff 留痕 `.tmp/b21-review/full-diff.txt`（39,497 B），插件提交 diff `.tmp/b21-review/plugin-43b7b83.diff`（20,646 B）。

---

## 2. 五项问题的结论

### 2.1 真伪（truth）

没有任何新增句子承诺中继「保证透传 TLS」。每一句 TLS 文案都是条件式要求/警告（改字节流／终止 TLS → pin／指纹对不上 → 该地址不能用），与 `docs/TRANSPORT-PROPOSAL.md` §5.5.3 / §5.6.4 / §5.7 一致。两处精确性缺陷登记为 F-3 / F-5，不升级严重度。

### 2.2 无行为变化

七项全部 **未触碰**：① mode id `uu`；② `REMOTE_MODE_ORDER` 成员与顺序；③ 字段键 `manualUrl`/`token`；④ 字段顺序；⑤ bind/host/port 语义；⑥ URL 构造路径 `normalizeRemoteUrl(uuEntranceWithScheme(...))` + `withRemoteToken(...)`；⑦ 默认 `lan`。两条独立证明：

- (a) 源码层：`git diff -U0` 的全部 hunk 头仅为模块注释、`REMOTE_MODE_UU` 注释、`uu` label／availability／requires／fields／steps／hint 文案、`stripBrackets`／`uuEntranceWithScheme`／`buildRemoteAccessUrl` 注释与两条 `urlFailed` 消息；无 hunk 落在常量定义、键表、顺序数组、归一化器、端口/绑定/主机表达式、scheme 判定或 token 调用上（`.tmp/b21-review/remoteAccess-U0.diff`，9,065 B）。
- (b) 产出 JS 层：用 `git show HEAD:` 取回源、以同一编译选项重编后与 `apps/arkui-schedule/tools/.build/model/remoteAccess.js` 比较；`.tmp/b21-review/emitted-js.diff`（9,839 B）**只含注释与文案字符串**，代码行全为上下文。任何行为变化都应是 P0；未发现。

关键未变源码原文：`remoteAccess.ts:113-120` `export const REMOTE_MODE_ORDER: string[] = [ REMOTE_MODE_LAN, REMOTE_MODE_TAILSCALE, REMOTE_MODE_IPV6, REMOTE_MODE_CLOUDFLARE, REMOTE_MODE_MANUAL, REMOTE_MODE_UU ];`；`:424-426` `defaultRemoteAccessConfig()` 设 `mode: REMOTE_MODE_LAN`；`:376-380` `normalizeRemoteMode(readText(parsed.mode))` → `REMOTE_MODE_LAN`，测试上下文 `assert.equal(REMOTE_MODE_ORDER[0], 'lan', '默认方式 lan 必须排第一');` 保留；`:748-759` `uuEntranceWithScheme` 函数体未变（仅 `:738-746` 文档注释变化），其调用处 `const entrance = readText(config.manualUrl);`、`const check = normalizeRemoteUrl(uuEntranceWithScheme(entrance));`、`return withRemoteToken(check.url, config);` 三行均非 `-`/`+`；`:843-876` 的 `:848 tailscaleHost`、`:864 lanAddress`、`:872` 通配拒绝、`:840/:856/:876` `portSuffix(port)` 与 HEAD 逐字节相同；键顺序保留 `key: 'manualUrl'` … `key: 'token'` 且 `uuKeys.indexOf('token') === uuKeys.indexOf('manualUrl') + 1`（仅消息文字变化）；mode id 保留 `export const REMOTE_MODE_UU: string = 'uu';`。

### 2.3 断言

29 组配对行（按「断言调用／配对行」口径）：**强化 3 / 等价 19 / 削弱 0 / 删除 0**。三条强化均在 `remoteAccess.test.mjs`：hint 正则 1→2、`requires` 2→3、`steps` `includes` 1→2。另有 **7 条新增反向断言**（`remoteAccess.test.mjs:174-187` 四条，`remoteHints.test.mjs:124-126` 三条）。

**记账订正（非缺陷）**：作者声称的「强化 5 / 等价 17」在断言调用层不可复现，评审按同口径得 3/19（若计新增则为 10 处强化）；这是计数约定差异，不是安全缺陷，「削弱 0 / 删除 0」已确认。

反向断言探针：脚本 `.tmp/b21-review/reverse-assertion-probe.mjs`（4,454 B），输出 `.tmp/b21-review/reverse-probe.out`（2,174 B）。7 条新断言全部 `CATCH` 真实的 diff 前字符串。若把否定正则当独立守卫，存在词法缝隙：大小写变体、双空格、裸 `UU`/`uu`、`uu.163.com`、裸 `163.com` 会漏；但实践上被精确相等钉子覆盖（`remoteHints.test.mjs:94` `assert.equal(renderedHint(mode), EXPECTED[mode])`、`:153` `assert.ok(table.includes(EXPECTED[mode]))`，以及 `remoteAccess.test.mjs` 的 label／placeholder／hint／requires／steps 精确相等），任何偏离仍会失败 → 无实际回归缺口，**informational，不计 P**。

### 2.4 一致性

矩阵结论：mode label、availability／disabled reason、字段 label（`manualUrl`）、`requires`、厂商中立声明、UU 判定六组在 app、插件 `43b7b83` 与 `README.md:117` 三侧 **same**。app 有意缺失 `description`（`'description' in spec === false` 钉在 `remoteAccess.test.mjs:142`）属既有设计，不是发现。真正分歧只有三处：F-1（字段 hint）、F-2（step 5）、F-4（`证书指纹` vs `证书 pin`）。README 第 117 行在 label、needs-setup、`host:port`、`公网入口`、裸 TCP 要求、「插件不起监听」和 UU 判定上与两侧一致，唯一错配即 F-4。

### 2.5 门禁（命令、留痕、原文计数、退出码）

| 命令（cwd） | 留痕 + 字节 | 原文末行计数 | Exit |
| --- | --- | --- | --- |
| `node --test apps/arkui-schedule/tools/test/remoteAccess.test.mjs apps/arkui-schedule/tools/test/remoteHints.test.mjs`（仓库根） | `.tmp/b21-review/app-copy-rerun.out` 6,577 B | `ℹ tests 57` / `ℹ pass 57` / `ℹ fail 0` / `ℹ cancelled 0` / `ℹ skipped 0` / `ℹ todo 0`；`APP_COPY_EXIT=0` | 0 |
| `node --test 'test/*.test.mjs'`（`packages/dsh-dots`） | `.tmp/b21-review/plugin-full-rerun.out` 121,960 B | `ℹ tests 1161` / `ℹ pass 1159` / `ℹ fail 0` / `ℹ cancelled 0` / `ℹ skipped 2` / `ℹ todo 0`；`PLUGIN_FULL_EXIT=0` | 0 |
| `node --test 'test/remote-*.test.mjs'`（`packages/dsh-dots`） | `.tmp/b21-review/plugin-rerun.out` 29,990 B | `ℹ tests 322` / `ℹ pass 321` / `ℹ fail 0` / `ℹ cancelled 0` / `ℹ skipped 1`；`PLUGIN_REMOTE_EXIT=0` | 0 |
| `node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json`（仓库根） | `.tmp/b21-review/tsc-rerun.out` 15 B | `TSC_EXIT=0` | 0 |

作者声称的留痕均已核实存在、计数吻合：`.tmp/gates-b20-plugin.out` 154,784 B（`ℹ pass 1159`、`ℹ fail 0`、`ℹ skipped 2`、`PLUGIN_EXIT=0` ⇒ 1161/1159/0/2）；`.tmp/gates-b20b-app.out` 487,028 B（`ℹ pass 3453`、`ℹ fail 0`、`ℹ skipped 0`、`APP_EXIT=0` ⇒ 3453/3453/0/0）；`.tmp/gates-b20b-tsc.out` 26 B（`TSC_EXIT=0`）；构建日志 `apps/arkui-schedule/.build-logs/build-20261130-071705.log` 103,705 B，含 `> hvigor Finished :entry:default@CompileArkTS... after 56 s 758 ms`、`> hvigor BUILD SUCCESSFUL in 1 min 34 s 883 ms`、`42 tasks in total: 23 executed, 19 up-to-date`；计数 `CompileArkTS_Finished=1`、`UP-TO-DATE :entry:default@CompileArkTS=0`、`ERROR=0`、`BUILD SUCCESSFUL=1`。日志中 20 条 `UP-TO-DATE` 属 `MergeProfile`／`ProcessResource`／`GeneratePkgModuleJson` 等**其他任务**，不是 `CompileArkTS`，故「冻结／陈旧构建」失败模式被排除。

mtime 对照（+08:00）：

| 文件 | 字节 | mtime | 早于日志？ |
| --- | ---: | --- | --- |
| `packages/dsh-dots/README.md` | 20,444 | 2026-11-30T06:55:27.0936421 | yes |
| `apps/arkui-schedule/tools/test/remoteAccess.test.mjs` | 37,811 | 2026-11-30T06:57:18.5067186 | yes |
| `apps/arkui-schedule/tools/test/remoteHints.test.mjs` | 9,728 | 2026-11-30T06:57:56.1608765 | yes |
| `apps/arkui-schedule/entry/src/main/ets/model/remoteAccess.ts` | 38,666 | 2026-11-30T07:15:47.8315578 | yes |
| **build log** | 103,705 | **2026-11-30T07:18:48.9767405** | — |

全部源文件 mtime 均早于日志 07:18:48 → postdates 成立。`dist` 新鲜度（本 diff 不触碰插件源码）：

| src | src mtime | dist | dist mtime | 陈旧？ |
| --- | --- | --- | --- | --- |
| `src/remote/accessMode.ts` | 2026-11-29T11:40:46.4700045 | `dist/remote/accessMode.js` | 2026-11-29T12:56:42.7977902 | false |
| `src/remote/urls.ts` | 2026-11-29T12:28:34.8786191 | `dist/remote/urls.js` | 2026-11-29T12:56:42.7091549 | false |
| `src/remote/types.ts` | 2026-11-29T11:40:58.4670802 | `dist/remote/types.js` | 2026-11-29T12:56:42.7021425 | false |
| `src/remote/probe.ts` | 2026-11-29T12:28:47.4346404 | `dist/remote/probe.js` | 2026-11-29T12:56:42.7732745 | false |
| `src/client.js` | 2026-11-29T12:37:28.5596126 | `dist/client.js` | 2026-11-29T12:56:43.1330717 | false |

5 对全部 src < dst；`dist` 文件数 = 80，`git ls-files packages/dsh-dots/dist` = 80，无陈旧 dist。

---

## 3. 发现

### P0 — 无

产出 JS diff 只含注释、文案字符串与元数据，无控制流、键、顺序、默认值、bind/host 或 URL 构造行变化。

### P1 — 无

门禁全绿、留痕互相吻合。

### P2

**F-1** — `apps/arkui-schedule/entry/src/main/ets/model/remoteAccess.ts:295` vs 插件 `packages/dsh-dots/src/remote/accessMode.ts`（`uu.fields[0].hint`，43b7b83；亦见 `src/client.js:87`/`:211` 与 `locale/{zh,en}.json`）。
引原文：App `hint: '粘隧道打印的 host:port，不用带 http:// 或 https://；带协议的完整地址也接受'`；插件 `hint: '只填 host:port，不用带 http:// 或 https://；只有本方式接受这种裸地址'`。
危害：同一字段两侧指引矛盾（PC「只填 host:port」，平板「带协议完整地址也接受」），且都用户可见（`service.ts:1352` 返回 `modes: listModes()`；app 渲染 spec hint）；插件 `normalizeUuEntry` 接受 `http(s)://…`，其措辞比行为更严。按任务规则此用户可见矛盾 ≥P2。
最小修法：两侧统一措辞，如 `'粘隧道打印的 host:port（带 http:// 或 https:// 的完整地址也接受）；本方式是唯一接受裸 host:port 的方式'`；纯文案，两条精确相等 hint 断言同步更新，不削弱测试。

**F-2** — `remoteAccess.ts:304`；插件 `accessMode.ts` `uu.steps[4]`（43b7b83）。
引原文：App step 5 `'用平板打开这个入口；打不开时回隧道客户端看映射是否还在生效，并核对证书指纹。'`；插件 step 5 `'证伪检查：把隧道里看到的叶证书 SHA-256 与笔记本局域网直连时拿到的比对；不一致说明隧道改写了 TLS，这个地址不能用。'`
危害：插件给出 §5.6.4 的证伪程序（叶证书 SHA-256 对局域网直连），app 只说「核对证书指纹」，无方法也无失败判读；平板用户跑不了笔记本侧 openssl，app 对本方式亦无指纹比对 UI → 指引不可执行。
最小修法：使 app 步骤自足且真实，如 `'用平板打开这个入口；打不开时回隧道客户端看映射是否还在生效。若带 https:// 的地址提示证书指纹不符，说明隧道改写了 TLS，这个地址不能用。'`（https 限定见 F-3）。

**F-3** — `remoteAccess.ts:287`、`:303`、`:329`、`:744` 及 `uuEntranceWithScheme`（`:748-759`）；`apps/.../model/pageTransport.ts:30-34`。
引原文：`requires[2]` `'隧道必须原样转发 TCP 流；一旦它改写或终止 TLS，配对时记下的证书指纹就对不上，这个地址不能用'`；step 3 与 `uu` hint 重复；`:744` 称裸 `host:port` 补 `http://`，理由「隧道映射出来的端口通常是明文 HTTP」。
危害：文案推荐粘裸 `host:port`（`:302`、`:295`、`:104`），但 `uuEntranceWithScheme` 把它变成 `http://`，`PAGE_TRANSPORT_TABLE['http']` 以 `明文传输…` 加载且**不做任何 pin 比对**——在推荐输入形态上承诺的指纹检查根本不发生；警告只对显式 `https://` 成立，属用户可见含义强于代码/证据（§5.6.4：TLS 保真从不是架构保证）。
最小修法：每条 pin 警告加 scheme 条件，如 `'…带 https:// 的地址才会核对证书指纹；裸 host:port 会按明文 http 打开'`；README 第 117 行同步加限定。

**F-4** — app `remoteAccess.ts:287`、`:303`、`:304`、`:329` 与 README `:117` vs 插件 `accessMode.ts` `uu.requires[2]` / `probe.ts` `MODE_READY.uu` / `probe.ts` `uu-reachable` detail。
引原文：App/README 用 `证书指纹`；插件用 `证书 pin`（如 `'配对时记下的证书 pin 就对不上'`）。
危害：同一概念、两个用户可见面两套词；`pin` 是行话，对照两侧的用户可能误读为两种不同检查。影响低但确属分歧。
最小修法：统一为 `证书指纹`（与 app 现有 `tlsPin.ts` / `pairingPayload.ts` 词汇一致）。插件侧是已提交文件，需单开纯文案跟进模块；本 diff 内保持 app 措辞即可。

**F-5**（P2，doc）— `remoteAccess.ts:744`（镜像理由见 `remoteAccess.test.mjs:347`）。
引原文：`'其余（abc.example.com:12345 这类 host:port）→ 补 http://（隧道映射出来的端口通常是明文 HTTP）。'`
危害：关于第三方隧道的无据技术断言；§5.5.3/§5.6.4 说 TLS 是否终止未知、隧道后的 DSH GUI 是带配对 pin 的 TLS 服务，裸 TCP 隧道不会把它变成明文 HTTP。`http://` 默认属既有行为（§2.2 已证明未变），故是注释精确性缺陷而非行为变化。
最小修法：改为中性理由，如 `'裸 host:port 无法从地址本身判断承载的是明文还是 TLS；这里保守补 http://，如需指纹校验请粘完整 https:// 地址'`。

---

## 4. 未验证清单（不得写成已验证）

1. **设备／UI 文案**：文案改动无法真机验证——`hdc list targets` 为空、本环境无 DevEco/SDK（项目理解.md §4.1）；新中文串在平板上的实际渲染、step 5 能否触达 pin 诊断，全部 `unverified`。
2. **ArkTS 构建成功仅为留痕核实**：评审只读了日志（103,705 B、原文行、mtimes），**未亲自运行 hvigor**，无 SDK；独立复现构建 `unverified`。
3. **完整 app 3453**：`.tmp/gates-b20b-app.out` 存在且与声称吻合，但评审只重跑两份文案文件（57/57）；3453/3453 作为独立重跑 `unverified`（仅留痕核实）。
4. **任何厂商隧道的 TLS 透传**：项目自身明确 `unverified`（§5.6.4、§5.6.7、§5.9.4 ⑩）；无厂商「不终止 TLS」承诺，须逐候选／逐会话实测；本次未做设备测试。
5. **真实隧道连通性、地址稳定性、免费额度、实名/备案**（花生壳／cpolar/frp 等）：`unverified`（§5.6.7 / §5.9.4）。
6. **插件 GUI 未实际加载**：`43b7b83` 的字符串来自已提交源码、`dist` 新鲜，但未做真实 DSH GUI 页面加载，`unverified`。
7. **作者「强化 5 / 等价 17」拆分**：调用层不可复现（§2.3），作为记账声称 `unverified`；「无削弱／无删除」则 **verified**。
8. **平板侧指纹比对入口（F-2 所需）**：grep 找到 pin 不符拒绝文案（`remotePinnedClient.ts:69`）与诊断行构造器（`remotePageChrome.ts:95-113`），但没有在平板上获取隧道叶证书 SHA-256 的用户操作；确切 UX affordance `unverified`。

---

## 5. 后续修复顺序

非阻塞、纯文案；**不得削弱或删除任何断言**——精确相等期望串须与文案同步更新。

1. **F-1**：app 与插件为 `manualUrl` 选同一份字段 hint；改 `remoteAccess.ts:295`、两条精确相等 hint 断言，并在独立插件文案模块改 `accessMode.ts`、`client.js` 词典、`locale/{zh,en}.json`。
2. **F-2 / F-3**：给 TLS/pin 警告加 `https://` 条件，让 step 5 在不虚构指纹 UI 的前提下可执行；`README.md:117` 与插件 step 5 同步加限定。
3. **F-4**：插件侧 `证书 pin` → `证书指纹` 统一（纯文案，理由码/键不变）。
4. **F-5**：把 `remoteAccess.ts:744` 与 `remoteAccess.test.mjs:347` 的无据「明文 HTTP/TCP」理由换成中性的「scheme 启发式，非 TLS 断言」措辞。
5. **断言卫生（informational）**：若反向守卫要独立穷尽，补 `i` flag 与裸 `UU`／备用域名备选；否则明确记录精确相等钉子才是真守卫。
6. 任何文案改动后重跑同样四道门禁；纯 `.ts` 模型字符串改动本不欠 ArkTS 构建，但此处会触碰模型文件，故**视为构建欠账**，须重跑并重新核对日志 mtime。

**本批不修 P2，登记后由 Lead 决定是否单开文案模块。**
