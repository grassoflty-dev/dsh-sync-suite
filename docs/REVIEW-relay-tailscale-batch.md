# REVIEW — relay / tailscale 批次（2026-11-29，独立只读评审）

**判定：freeze-with-fixes**（P0 0 / P1 1 / P2 8）。
含义：**提交前必须先修 P1-1**；P2 可随批次登记跟进。测试没有被削弱、包内门禁全绿、`dist` 新鲜、构建证据成立，因此不是 reject；但「UU 专属说法已全部撤回」这一批次核心承诺在 `urls.ts` / `probe.ts` 未兑现，属于用户可见的错误指引，不能原样冻结放行。

评审人：`batch-review`（独立只读，未写任何源码、未构建产物、未提交/打 tag、未改 `.git`）。唯一写入文件 = 本文件（add-only）。所有门禁均由本评审**自己重跑并留存**（见 §5）。

---

## 1. 审查范围

- 基线：`HEAD 6baba0cf8a3e6bd2439d448527b8281992a5d615`，工作树 13 改 + 1 新增（`git status --porcelain` 全文见 `.tmp/review-status.txt`）。
- 规则依据：`项目理解.md`；`docs/MODULES.md` §0 规则 9（含插件包对等条款）与 §0.1 九条方法（尤其第 4、6、8、9 条）。
- **登记状态**：评审读取时 `docs/MODULES.md` 已由 registry lane 写入本批四个模块（`:108-111`、`:410-413`、`:931-939` §7.12），**本评审未编辑该文件**。规则 9 的 ArkTS 门槛因本批**未触碰任何 `.ets`** 而不触发（`remotePinnedClient.ts` 是纯 `model/` 的 `.ts`）；批次仍额外提供了一次真实构建，本评审按「额外证据」核验（§4.5）。

---

## 2. 断言强度表（每项均引旧/新原文）

判定口径：**强** = 新断言比旧断言多钉住一个可证伪事实；**等价** = 只换文案/消息、判定表达式强度不变；**弱** = 少钉一个事实；**删除** = 用例体消失。

| 文件:行 | 旧断言（原文摘引） | 新断言（原文摘引） | 判定 |
| --- | --- | --- | --- |
| `test/remote-model.test.mjs:116-153`（uu 用例） | `requiresText.includes('UU 远程')` / `includes('端口映射')` / `includes('免费')` | `includes('隧道客户端')` / `includes('公网 host:port')` / `includes('127.0.0.1') && includes('HTTPS')` / `includes('原样转发') && includes('TLS') && includes('pin')` | **强**（3→4 组，且新增「排除回环/网页专用 HTTPS」与「TLS 改写→pin 对不上」两条可证伪约束；旧的「免费版就含端口映射」断言随被证伪的营销说法一起撤除，属**纠正**而非丢覆盖） |
| 同上 | `stepsText.includes('图形化端口映射')` / `includes('对外入口')` / `includes('待实测')` | `includes('隧道客户端')` / `includes('公网 host:port')` / `includes('SHA-256')` | **强**；「待实测」这条自认不确定的软断言换成叶证书 SHA-256 比对这个可执行证伪步骤，用户可据此判红，强度不降 |
| 同上 | `assert.equal(uu.fields[0].label, '对外入口地址')` | `assert.equal(uu.fields[0].label, '公网入口')` + 新增 `placeholder === 'abc.example.com:12345'`、`hint.includes('不用带 http://')` | **强**（1→3 条） |
| 同上 | `assert.equal(uu.steps.length, 5)`；`hostsListener === false`；`isModeUsable('uu') === true` | 同值，仅消息文字 retarget | 等价 |
| 同上 `:605` | `assert.equal(empty.reason, '还没填 UU 远程生成的对外入口')` | **未改** | 等价，但钉住了陈旧 UU 文案 → 见 P1-1 |
| `test/client-remote-render.test.mjs:506-535` | fakeState 内 label/description/requires/fields/steps 的 UU 字面量 | 同结构换成第三方隧道字面量 | 等价（夹具数据，无断言增删） |
| `test/remote-integration.test.mjs:46` | `assert.equal(uu.availability,'needs-setup','uu 已订正为「可用（需准备）」')` | 同断言、消息改为「通用第三方隧道槽位」 | 等价 |
| `test/remote-rpc.test.mjs:60-75,275` | fixture 的 `label:'网易 UU'` 等 + availability 消息 | 同结构 retarget | 等价 |
| `test/remote-service.test.mjs:114` | 仅注释「2026-11-18 订正」 | 注释「2026-11-29 决策」 | 等价（注释 only） |
| `tools/test/remotePinnedClient.test.mjs:307-340`（F1-F4 新增） | 无 | F1：`includes('中转')&&includes('TLS')`、`includes('隧道')`、`includes('重新配对')`、`includes('可能')`、`includes('已拒绝')&&includes('未发送任何凭证')`、`includes('一定')===false`；F2：`includes('地址或端口填错')`/`('服务没启动')`/`('网络不通')`/`('未继续发送凭证')`、`includes('一定')===false`；F3：`assert.notEqual(mismatch,transport)`；F4：`includes('2300060')`/`('请求已被平台拒绝')`/`('未发送任何凭证')`/`('中转')&&('TLS')`/`('可能')` | **强**（新增 4 例 / 15 个断言） |
| `test/remote-tailnet-bind.test.mjs:75-141`（TAIL-1…4 新增） | 无 | TAIL-1 三地址 `isBindableAddress===true` + 三类地址 `false`；TAIL-2 `normalisePairingHost` 正/反向 + payload 往返 6 断言；TAIL-3 两种端口来源的 URL；TAIL-4 `saveSettings`+`start()` 后 `running/lastError/boundAddress/calls[0].bindAddress/port/tls.cert/tls.key` 共 11 断言 | **强**，且**不是 smoke**：真实调用 `dist` 的 `isBindableAddress`/`normalisePairingHost`/`urlForMode`/`normalizeRemoteSettings`/`createRemoteService`/证书生成，只有 listener 与上游是假实现 |

**非空性反证（app 四例）**：把文案退回旧版 `'证书 pin 不匹配，已拒绝请求（未发送任何凭证）'` → F1 的 `includes('中转')` 立即失败；退回 `'请求发送失败，已停止（未继续发送凭证）'` → F2 的 `includes('地址或端口填错')` 失败；F4 的 `includes('中转')&&includes('TLS')` 在旧 `E_PIN_REJECTED` 文案上也失败。F3 单独退回旧文案仍会通过（两句旧文本本来就不同），但它只是互补守卫，不影响三例的非空性。结论：**四例整体非 vacuous**。

**汇总**：**强 12**（remote-model 4 组 + app 4 例 + tailnet 4 例）；**等价 ~11**（retarget/消息/夹具/注释）；**弱 0**；**删除用例 0**。但「旧断言一条未删」（`docs/MODULES.md:412,937`）在**断言表达式层面不成立**：3 条旧断言表达式被替换（免费版、待实测、UU 远程）；用例数不减属实（套件仍 1161）。属 P2-1。

---

## 3. 发现

### P0 — 无

未发现测试放宽、门禁造假、凭据泄漏、类型形状/存储槽变更或不可回滚改动。

### P1-1（必须提交前修）：UU 专属说法只撤回了 `accessMode.ts`，`urls.ts` / `probe.ts` 仍在对用户说 UU

- 批次在 `packages/dsh-dots/src/remote/accessMode.ts:21-25`、`src/remote/types.ts:29-33`、`docs/TRANSPORT-PROPOSAL.md:338` 明确写「原先『网易 UU 端口映射就是入口』的说法按 §5.5.5 **全部撤回**」。
- 但同一插件包内仍原样保留：
  - `packages/dsh-dots/src/remote/urls.ts:273,275,290,300,303,305,365-367`：`UU 远程「对外入口」归一`、`用户从 UU 远程的「图形化端口映射」里复制出来的东西…`、`还没填 UU 远程生成的对外入口`、`对外入口不可用：…`、`UU 的对外入口与 manual 共用 manualUrl 槽位…`。
  - `packages/dsh-dots/src/remote/probe.ts:117,1515,1524-1525,1529,1535`：`UU 远程（图形化端口映射）：入口与 WS 透传待实测`、`第 5 轮订正：UU 远程**确实**有「图形化端口映射」（免费版含），不再判「不可用」`、`还没填 UU 远程生成的对外入口`、`UU远程 → 图形化端口映射 → 内部端口填 DSH 端口 → 复制生成的对外入口，粘到「对外入口地址」`、`用平板…打不开就回 UU 客户端看映射是否在线`。
  - `packages/dsh-dots/test/remote-model.test.mjs:605` 仍钉住 `assert.equal(empty.reason, '还没填 UU 远程生成的对外入口')`，把陈旧文案锁进回归。
- `remoteProbe` 走真实 probe 且结果由远程面板渲染（本评审重跑的插件套件中有 `联调：remoteProbe 走真实 probe…` 一条），因此 `probe.ts` 的字符串**是用户可见的**；`urlForMode('uu')` 的 reason 同样经 RPC 上屏。
- 与 `docs/TRANSPORT-PROPOSAL.md:109,118,142`（`127.0.0.1:<本地端口>` 是发起端回环、没有公网 `host:port`、营销措辞采信帮助页）直接冲突：面板仍在教用户去 UU 里配映射并粘「对外入口」，而 §5.5.5 已判定这条路给不出平板可拨的地址。这是**错误指引**，不只是文案陈旧。
- 修法建议（评审不改）：把 `urls.ts` 的 UU reason/注释与 `probe.ts` 的 `uu` 分支按新语义 retarget，并同步改 `remote-model.test.mjs:605` 与 `remote-probe.test.mjs` 中对应钉子；`accessMode.ts` 的「全部撤回」声明只有在这些点也改完才成立。

### P2（按严重度排序）

- **P2-1 登记文案不精确**：`docs/MODULES.md:412,937` 写「旧断言一条未删、测试数不减」。实测用例数不减（1161）属实，但 3 条断言表达式被替换（见 §2）。应改为「测试用例数不减；文案断言按新语义 retarget」。
- **P2-2 构建只覆盖 debug 变体**：`apps/arkui-schedule/.build-logs/build-20261129-114255.log` 只有一条 `Finished :entry:default@CompileArkTS`，随后 `PackageHap`/`SignHap`/`assembleHap`。debug 中间产物 `.../default@CompileArkTS/esmodule/debug/.../remotePinnedClient.ts` mtime **11:54:10** 且含新文案；release 中间产物 `.../esmodule/release/.../remotePinnedClient.ts` mtime **2026-11-27 21:34:15** 且仍是旧文案（`E_PIN_MISMATCH': '证书 pin 不匹配，已拒绝请求…'`）。不构成规则 9 违规（本批无 `.ets`），但交接不得写「两个变体都编译过」。
- **P2-3 §5.9.2 月度场景的算式未写明**：6 个月费数字都能对账（§4.4），但前提是「每次会话还要付一遍 2.35 MiB 首屏 + KB/min×分钟，且 1 GB = 1 GiB」；文档只写「5 / 30 KB/min，30 天」。读者按字面 `5 KB/min × 300 min` 会得到 0.0015 GB 而非 0.139 GB。应补一行算式与 GiB 口径。
- **P2-4 `docs/TRANSPORT-PROPOSAL.md:332` / `RESEARCH-C §7.1,7.3` 的 HarmoTail 数字无可复算本地留痕**：v0.17.4 / 37.3 MB / 2026-11-11 均写了 URL（releases.atom + expanded_assets）并标「项目自述 / 中」，符合本文的可追溯口径；但 `.tmp/gates-job3-*.out` 中 grep 不到 `v0.17.4` / `37.3`，本评审无法离线复算这些数。标 `unverified`。
- **P2-5 `PIN_REFUSAL_WORDING['E_TRANSPORT_FAILURE']`（`remotePinnedClient.ts:74`）略有事实越界**：`classifyPinnedResponse` 在 `res.errorCode !== 0` 时统一产出该码（`:338-343`），其中也可能是本地侧错误而非对端「没有返回可用的 TLS 应答」。文案未用「一定」，且另有地址/端口/服务/网络三种可能，属可接受但建议把首句改成「没有拿到可用的 TLS 应答（含本地发起失败）」。
- **P2-6 `E_PIN_REJECTED` 是可接受但零可见收益的加字**：`model/remotePinnedClient.ts:333` 产出该码，但 `pages/RemoteControl.ets:416-420,474-490` 只把 `E_TRANSPORT_FAILURE` / `E_API_UNSUPPORTED` / `E_PIN_MISMATCH` 送进 `refusePreflight`，`services/remotePinnedClient.ets:191` 只用 `E_API_UNSUPPORTED`。结论：**为未渲染码补文案是可接受的**（保持文案表完整、避免将来渲染时空串），但本次 4 例中的 F4 只证明「表里有这句」，不证明用户能看到；不可写成已验证的 UI 修复。
- **P2-7 任务简报里的 IPv6 与文档口径不一致（非本批引入）**：`C:\Users\GWL\.dsh\dots\remote.json`（250 B，mtime 2026-11-27 21:20:31，仓库外设备配置）含 `2409:8a20:4caa:220:96bd:f9db:6bb7:af27`；仓库内文档的本机实测地址是 `2409:8a20:4cad:ba20:d2c0:3d53:7540:763c`（`docs/RESEARCH-D-ipv6.md:19`），`4caa:220` 只作为测试夹具常量出现在 `packages/dsh-dots/test/lanSelection.test.mjs:51`。**本批新增的 §5.7/§5.8/§5.9 与 RESEARCH-C §7 均未引用任何 IPv6 地址**，因此这不是批次缺陷；仅提示：若简报据此声称「桌面有公网 IPv6」，应以 `remote.json` 为准，不要与 RESEARCH-D 的测量混用。IPv6 不是凭据，未打码；也未打印该文件中的 token。
- **P2-8 `remote-tailnet-bind.test.mjs:2,29` 把真实 tailnet IP `100.86.162.84` 写进仓库**：该地址是 CGNAT `100.64/10` 地址、不是 token，测试只用它验证门禁；可接受，但它是「观察时点的事实」不是永久地址，若 tailnet 重编址该测试仍需人工更新（与 §5.7「不写成架构保证」一致）。

---

## 4. 八项对抗性检查的证据

### 4.1 测试未削弱
见 §2 全表 + §2 汇总。重跑结果：包内 **1161 / 1159 pass / 0 fail / 2 skip**，app **3452 / 3452 / 0 / 0**。新 `remote-tailnet-bind.test.mjs` 的 4 例均在包内套件中实跑通过（capture 中可见 TAIL-1…TAIL-4）。

### 4.2 文案诚实性
- `accessMode.ts:253-260,285-289` 新 `uu` 元数据：label「第三方隧道（公网地址）」、description「桌面跑 TCP 隧道客户端，平板拨它打印的公网 host:port；不用 VPN，平板零安装」；`requires` 明写「隧道必须给出公网 host:port——不是 127.0.0.1…也不是只能浏览器打开的 HTTPS 网址」与「一旦它改写或终止 TLS，配对时记下的证书 pin 就对不上，这个地址不能用」；`steps` 含 SHA-256 叶证书比对证伪检查。**TLS 改写风险已经明说，无「零配置 / 开箱即用 / 地址稳定 / 不终止 TLS」承诺**；「平板零安装」指不装隧道客户端/VPN，且 `steps` 同句自我限定，可接受。
- 但**剩余字符串**仍在承诺 UU 出口 → P1-1。
- 与 `docs/TRANSPORT-PROPOSAL.md:109,118,142`（§5.5.5 形态不可逆）和 `:332-341`（§5.7 用户裁定与逐会话证伪）交叉核对：新 `uu` 文案与 §5.5.5/§5.7 一致；`urls.ts`/`probe.ts` 不一致。

### 4.3 App 文案与 UI
- `remotePinnedClient.ts:69,72,74` 三条新文案均用「可能」并列两种原因，**无「一定」断言**；三条都保留「未发送任何凭证 / 未继续发送凭证」诚实条款（F1/F2/F4 断言已钉住）。`E_TRANSPORT_FAILURE` 的轻微越界见 P2-5。
- 长度：最长的 `E_TRANSPORT_FAILURE` 约 80 字。`pages/RemoteControl.ets:800-809` 把值传给 `ErrorState.why`；`components/state/ErrorState.ets:62,133-143` 的 `WhyLine()` 是 `Text(...).width('100%')`，**无 maxLines、无单行假设**，长文本按 caption 字号自动换行；未发现可被证明的布局破坏。但真机换行观感仍 `unverified`。

### 4.4 文档可追溯 / 数字对账
- §5.7、§5.8、§5.9、`REMOTE-ACCESS-OPTIONS` 注、`RESEARCH-C` §7 逐句都带 URL / 文件:行 / 判定·推断·未核实标注；抽查 `KeepAlive.ets:10`、`module.json5:28,52`、`server-connection.ts:276` 与本地源码副本逐字一致（`.tmp/src-*` 留痕 + `.tmp/gates-job3-*.out`）。
- **页面重量复算**：44,386 + 1,093,870 + 741,528 + 92,252 + 27,312 + 3,634 + 3,634 + 19,258 + 567 + 441,872 = **2,468,313 B**，与文档合计及 `.tmp/gates-job4-page-weight.out:TOTAL_BYTES=2468313` 一致；2,468,313 / 1,048,576 = 2.35 MiB；`.tmp/gates-job4-summary.out` 的 `DIRECT_ASSETS=1982055`、`FONTS_22=441872`、`DIST=80 files 1299412 B` 与文档/实测一致（本评审实测 `dist` 亦为 80 文件 / 1,299,412 B）。
- 首屏：18.83 s（128 KiB/s）→ 18.8 s；19.75 s（125,000 B/s）→ 19.8 s，均对账。
- 月度六数（0.139/0.147、0.575/0.689、1.551/2.409 GB）按隐含算式全部复现；算式未写明 → P2-3。**没有算错的数字。**
- HarmoTail 版本/大小/日期 → P2-4；IPv6 → P2-7。

### 4.5 规则 9 证据
`apps/arkui-schedule/.build-logs/build-20261129-114255.log`（103,704 B，mtime **2026-11-29 11:54:46**）：
- `Finished :entry:default@CompileArkTS... after 5 min 10 s 964 ms` ×1（真实 elapsed，EXECUTED）；
- `UP-TO-DATE … CompileArkTS` = **0**；`ERROR` 行 = **0**；`BUILD SUCCESSFUL in 10 min 33 s 551 ms` ×1；
- 日志 mtime **晚于**被改 `model/remotePinnedClient.ts`（11:38:26）与测试（11:39:06）；`RemoteControl.ets:98` 导入该 model，故变更在编译图内；
- `.tmp/build-app-diag.out` 与日志同为 103,704 B，SHA-256 同为 `9444CCDEE705C536D8BABCFA9BB56D524EA0B7F96290770004379376E0F085D9`，**逐字节相同**；
- 本批无 `.ets` 改动，规则 9 ArkTS 门槛不触发；该构建是额外证据。仅 debug 变体被重编 → P2-2。规则 9 第 9 条要求「核心产物哈希/控制台尾巴是树级事实、不得当模块证据」，本评审亦不把它们当本模块证据。

### 4.6 插件构建新鲜度
- 未运行 `node scripts/build.mjs`（会写 `dist/`，超出只读授权）。
- 独立新编：`node <tsc@5.9.3> -p packages/dsh-dots/tsconfig.json --outDir <TEMP>`，exit 0，产出 **79** 个 `.js`；与 `dist/` 逐文件 SHA-256 比对 **0 mismatch**。`dist/client.js` 是 `scripts/build.mjs:24-52` 由 `src/client.js` 重写 loader id 生成，非 tsc 输出，按约定排除；`dist` 共 80 文件（79 tsc + client.js）。capture：`.tmp/gates-review-tsc.out`（242 B，含 `TSC_EXIT=0`）。

### 4.7 门禁（本评审自跑）
见 §5 表。**注意**：静默命令按 §0.1 第 4 条在 capture 里追加了退出码行，避免 0 字节冒充证据。

### 4.8 死代码 / 范围
- `E_PIN_REJECTED` 未渲染（P2-6）：补文案可接受、不可当 UI 修复。
- 其余改动均在本批四个模块范围内（文案 retarget、诚实诊断、加性 tailnet 测试、判定文档）；未发现无关功能、新依赖、新 mode、新存储字段或 mode 改名。文档 §5.8/§5.9 属研究/设计加号，与 §5.7 裁定同主题，不算越界。

---

## 5. 证据（capture 路径 + 字节数）

| capture | 字节 | 内容 / 结果 |
| --- | ---: | --- |
| `.tmp/gates-review-plugin.out` | 154,966 | 包内 cwd：`node --test "test/*.test.mjs"` → **1161 / 1159 pass / 0 fail / 2 skip**，exit 0 |
| `.tmp/gates-review-app.out` | 487,060 | 根目录：`node --test "apps/arkui-schedule/tools/test/*.test.mjs"` → **3452 / 3452 / 0 / 0**，exit 0 |
| `.tmp/gates-review-root-all.out` | 645,982 | 文档命令（根 cwd）→ **4595 / 4586 pass / 4 fail / 5 skip**，exit 1 |
| `.tmp/gates-review-app-tsc.out` | 19 | `node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json` → exit 0（追加退出码行，避免 0 字节） |
| `.tmp/gates-review-validate.out` | 385 | `validate-app.mjs` → 8/8，exit 0 |
| `.tmp/gates-review-overlay.out` | 176 | `overlay.mjs status` → **`applied=false`**, orphans=0，exit 0 |
| `.tmp/gates-review-tsc.out` | 242 | 独立 tsc → `TSC_EXIT=0`、79 emitted、0 mismatch |
| `.tmp/build-app-diag.out` | 103,704 | 与构建日志逐字节相同（SHA-256 同） |
| `.tmp/review-status.txt` | — | `git status --porcelain` 留存 |
| `.tmp/review-full.diff` | 99,798 | `git diff` 全文（PowerShell 重定向产生 UTF-16 混合编码，**逐文件 diff 以 stdout 直读为准**） |
| `.tmp/review-modules-rule9.txt` | 5,436 | 同上编码失真；规则 9 以 `docs/MODULES.md:17` 直读为准 |

**根 cwd 4 条失败逐条归因（均为预存、cwd 敏感、与本批无关）**：
1. `packages/dsh-dots/test/lanSelection.test.mjs:357` `ENOENT … dsh-sync-suite\dist\client.js`（相对路径以根 cwd 解析）；
2. `packages/dsh-dots/test/listener-failure-channel.test.mjs:1` `ENOENT … dsh-sync-suite\locale\zh.json`；
3. `packages/dsh-dots/test/remote-accepting.test.mjs:1` 同上 `locale\zh.json`；
4. `packages/dsh-dots/test/remote-autostart.test.mjs:1` 同上 `locale\zh.json`。
这 4 个文件均**不在**本批 diff 中，且在包内 cwd 全绿；按 §0.1 第 3 条「先归因再修，不改断言」，本评审只归因、不改。

---

## 6. 未验证清单（不得写成已验证）

1. **无真机 pass**：三条新拒绝文案、新 `uu` label/requires/steps/probe 字符串、裸 `host:port` 解析、TLS 指纹证伪流程，全部未在平板/真实隧道上验证。
2. **根 cwd gate red 是预存的**（§5 四条 ENOENT），不是本批引入；但也不能当作「全仓任意 cwd 全绿」的证据。
3. **中继透传是「观察时点」结论，不是架构保证**：§5.7 第 3 项与 §5.6.4 要求逐候选、逐会话跑叶证书 SHA-256 比对；通过也只记「观察到」。隧道/厂商升级随时可能改变行为。
4. **HarmoTail v0.17.4 / 37.3 MB / 2026-11-11 与 AppGallery 状态**：仅厂商 URL + 项目自述标签，本地无 release 抓取留痕（P2-4）。
5. **release HAP 变体未被本次构建重编**（P2-2）；只验证 debug 一次。
6. **`E_PIN_REJECTED` 文案零渲染面**（P2-6）；F4 只钉文案表，不证 UI。
7. **`100.86.162.84` 端到端**：配对载荷/绑定门禁/URL 形状均有测试，但「平板真机经 HarmoTail 走到该地址」未做（RESEARCH-C §7.5）。
8. **`dist/client.js` 未独立重建**：只读约束下未跑 `node scripts/build.mjs` 的 exit 0，只做了 79 文件逐字节比对 + 对生成规则的源码阅读（§4.6）。

---

## 7. 路由回显

`batch-review → dsh-opencode-go/hy4-flash-free/high`
