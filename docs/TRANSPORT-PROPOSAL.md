# 传输方式提案：把「能用」分成三档（2026-11-28，**提案，未落地**）

> **这份文件是给用户拍板用的，不是已生效的设计。** 在用户回答之前，
> **默认接入方式仍是 `lan`**（`packages/dsh-dots/src/remote/accessMode.ts:324`），
> **任何 UI 文案都没有改**。本文只记录事实、选项与代价。

## 1 一句话结论

**默认应当是「零配置」的那一档（局域网直连），公网 IPv6 直连必须降级为「高级选项」**——
它要求用户改路由器/光猫的入站规则，这不是普通用户能完成的操作，把它与另外两档并列是产品层面的错误。

## 2 三档能力矩阵

| | 局域网直连（`lan`） | Tailscale / Tailcat 组网 | 公网 IPv6 直连（`ipv6`） |
| --- | --- | --- | --- |
| 现在能不能用 | **`ready`**（`accessMode.ts:111`） | `needs-setup`（`:137`） | `needs-setup`（`:169`） |
| 需要用户做什么 | 平板与电脑同一个 Wi-Fi（`:113`） | 电脑装 Tailscale 并登录；**平板要侧载鸿蒙原生客户端**（`:139-143`） | 宽带给公网 v6 + **路由器/光猫放行入站端口** + 平板所在网络也有 v6（`:171-175`） |
| 要第三方账号 | 不要 | **要** | 不要 |
| 要改路由器 | 不要 | 不要 | **要** |
| Windows 防火墙 | 首次绑定端口时**可能弹一次系统提示**（放行即可）；插件能**读**防火墙状态并给出具体命令，但**从不替你写规则**（`probe.ts:1062-1161`） | 同上 | 同上，**且必须**放行，否则外网一律连不上 |
| 家里以外能用 | **不能** | **能** | 能（前提是上面的运维都做完） |
| 适合谁 | 所有人，默认 | 想在外网用、且愿意装一个客户端的人 | 有公网 v6、会配路由器的高级用户 |
| 主要坑 | 换 Wi-Fi 就换地址 | 平板上要装**侧载 HAP**；卓易通里的安卓 Tailscale **不管用**（`:24-25`、`:142`） | 临时 IPv6 地址约每小时轮换，外网会周期性连不上（`probe.ts:943`） |

### 2.1 tailcat 与上表「Tailscale / Tailcat 组网」那一列的关系

这一列里的 **tailcat 不是另一条独立通道**，容易误读，单独说明：

- **tailcat 是 Tailscale 的 user-space WireGuard 库**（`docs/TAILCAT-HARMONYOS-SPIKE.md:34`）：不需要内核 TUN、不改路由表；magicsock 做「直连 UDP + DERP」打洞。
- **数据面可以直连，但不是「完全不经过服务器」**：打洞成功时数据端到端直连（协调服务器看不到内容）；**打洞失败会退回 DERP 中继**（中继看到的仍是密文）。而**协调面**（登录、密钥、NAT 发现）始终要经过 Tailscale 的控制面，除非自建 Headscale。
- **本项目已决定平板侧不用 tailcat**：`docs/TAILCAT-HARMONYOS-SPIKE.md:52` 明确「tailcat 仅 host↔host（电脑控电脑）；平板侧 adapter 保持 typed `E_TRANSPORT_UNSUPPORTED`，不静默降级」。原因是工程代价：平板要 NAPI 编 `aarch64-linux-ohos` 的 `.so`、需要 OHOS 的 Go fork、前台 PoC 约 5–10 人日，且**端到端仍未验证**。
- 因此对用户而言，「tailscale」这一档实际走的是**平板上的系统级客户端（目前只有侧载的 HarmoTail）**，不是 tailcat。

一句话对照：**真正「不经任何第三方服务器」的只有 `lan` 与 `ipv6`**（代价分别是「只能在家」与「要动路由器」）；`tailscale` 是零入站配置的那条，但数据面是否直连取决于打洞是否成功。

## 3 为什么 IPv6 必须是「高级选项」

1. **它要求改路由器。** `accessMode.ts:171-175` 已经把这三条写进 `requires`：公网 v6、**光猫或路由器放行该端口入站**、平板网络也有 v6。第一条和第三条取决于运营商，第二条是路由器管理界面的操作——普通用户到不了这一步。
2. **还有一层 Windows 防火墙。** 插件的自检会读 `netsh advfirewall show currentprofile` 与入站规则（`probe.ts:1071`、`:1132`），并在缺失时给出**具体命令**（`:1140`），但它**只读不写**：规则仍要用户自己在管理员命令行里加。这是一个必须有人念给用户听的操作。
3. **地址会漂。** 插件会提示改用 `Addr Type` 为 Public 的稳定地址，并说明临时地址约每小时轮换（`probe.ts:901`、`:943`、`:970`）。也就是说"配好一次就永远能用"在 IPv6 直连上并不成立。
4. **它没有比另外两档更安全。** 信任锚是指纹 TOFU（`pairingTls.ts:2-11`、`pairingPayload.ts:26`），与 `lan`/`tailscale` 完全同一套；把 HTTPS 端口直接暴露到公网，**暴露面反而更大**。

## 4 现在的 `tailscale` 方式做了什么、还缺什么

**已经做到的（都有代码依据）**
- 是一种正式的接入方式，`bindKind: 'tailnet'`（`accessMode.ts:163`），会真的起监听。
- 能识别 tailnet 地址：CGNAT `100.64/10`，或 Tailscale 的 v6 ULA 前缀 `fd7a:115c:a1e0::/48`（`probe.ts:344-345`）。
- 自检会核对"设置里填的主机"与"本机实际 tailnet 地址"是否对得上（`probe.ts:1173-1184`），对不上会报出来。
- 允许填 `100.x` 地址或 MagicDNS 名（`accessMode.ts:144-154`），但绑定仍需具体地址（MagicDNS 名不能用来 bind）。

**对普通用户还缺什么（这是重点）**
1. **没有"一键加入网络"。** 整个流程是**纯文字步骤**（`accessMode.ts:155-161`）：自己装客户端、自己登录、自己去后台复制地址、自己填进来。没有登录跳转、没有 SSO 回调、没有设备列表拉取。
2. **平板侧是硬门槛。** `:141` 明说平板要装**鸿蒙原生客户端（如 HarmoTail，需侧载 HAP）**；`:142` 明说卓易通里的安卓 Tailscale 不能让本机 App 走它。也就是说普通用户在平板上**没有可点一下就装的路径**。
3. **没有"安装/登录状态"检测。** 桌面端是否装了 Tailscale、是否登录、是否在线，代码里没有检测（既没有读 CLI，也没有读 Tailscale 的本地 socket）；只有地址层面的自检。
4. **换账号/换网络要手工重填。** 地址是手动填进 `tailscaleHost` 的，没有自动跟随。

## 5 如果要"自建中继"（不采用第三方账号）

一段话，不写实现：自建中继意味着我们要长期拥有一台有公网地址的服务器、给它配证书自动化、自己做鉴权与配对、
自己承担带宽与在线率，并且**它成为新的信任锚与新的隐私面**——所有正文流量都经过我们（或用户）的机器，
一旦它被打穿，暴露面比现在的"点对点 HTTPS"大得多。运维成本不是一次性的：续证、升级、监控、被滥用后的封禁处理，
都要有人负责。**结论：自建中继不是"省掉一个第三方账号"，而是"接手一个长期服务"**；在用户没有明确要求前，
不应把它写进路线图。

### 5.5 国内厂商的 TCP 端口映射（UU / 向日葵 / 花生壳；2026-11-28 核对）

这一节回答一个具体问题：**能不能借国内厂商的「端口映射」给平板一条免自建、免改路由器的外网通道？**
结论先说：**对鸿蒙平板，UU 与向日葵两条都关闭**（不是「难」，是厂商文档直接排除）；**花生壳是唯一还有戏的一条**，但它仍是第三方中继，体验版有 1 Mbps / 1 GB 月的硬上限，而且**厂商没有承诺它会保留端到端证书**（§5.5.3）。

| | 网易 UU 远程 | 向日葵 | 花生壳（贝锐的另一条产品线，不是向日葵） |
| --- | --- | --- | --- |
| 有没有 TCP 端口映射 | **有**（官方：「端口映射是 UU远程提供的隧道穿透能力……把远端设备本机，或远端设备所在局域网内的 TCP 服务映射到本机端口」） | **有**（官方定价页端口映射 tooltip：「支持创建TCP映射隧道，轻松实现端口映射」） | **有**，体验版即含 TCP 映射 |
| 平板能不能当**发起方** | **不能**（官方「适用设备与版本」表：「主控端和被控端均仅支持 Windows、macOS 电脑端」） | **不能**（官方同一 tooltip：「当前仅支持Windows、macOS系统版本，其余系统正在适配中」） | 发起方=装了客户端的主机（Windows/Mac/Linux）；消费方只要一个地址（**推断**：官方案例说「通过生成的地址即可访问」，厂商未明说消费端是否要装客户端） |
| 鸿蒙客户端 | **没有**（官方下载页只列 Windows / macOS / iOS / Android / Android TV） | **有，但只是「鸿蒙NEXT［尝鲜］」，且只做发起远控**（「支持发起手机和电脑远程桌面」）——不含端口映射 | 官方下载页无鸿蒙入口；**这里也不需要（推断）**：平板直接连映射出来的地址 |
| 费用 | 免费内置（需两端登录同账号） | **付费**：端口映射列在**超级会员**（官方：￥298 起/年） | 体验版免费（**映射条数 2、带宽 1 Mbps/映射、流量限 1 GB/月**），超出需付费 |
| 两端都要装客户端吗 | 远控要两端；映射只在电脑端配（「在本机使用 `127.0.0.1:本地端口` 访问远端服务」） | 映射只在 Windows/macOS 端配 | 主机装客户端；消费端只要地址（**推断**：厂商未明说消费端是否需装客户端） |
| 要账号吗 | 要（官方博客三套配置之 1：「两端安装网易UU远程并登录同一账号」） | 要（登录/注册入口；具体条款未见） | 要（客户端/CLI 需先登录） |
| 出口形态 | **主控端回环** `127.0.0.1:本地端口`，**不是**公网 URL | 映射地址（公网入口） | **公网地址/域名**：官方案例「分部或外出员工通过生成的地址即可访问」 |
| 对 TOFU 的影响（会不会终止 TLS） | **厂商未声明** | **厂商未声明** | **厂商未声明**；而且同一家另有「HTTPS 映射」产品，明确「数字证书自动部署在花生壳服务器」——**说明它有能力终止 TLS，只是没写 TCP 映射会不会** |
| 证据等级 | 官方帮助页 + 官方博客 + 官方下载页 | 官方定价页 + 官方下载页 | 官方定价页 / 下载页 / 案例页 |
| 对平板的结论 | **关闭** | **关闭** | **唯一可测**，但仍属第三方中继 |

#### 5.5.1 为什么 UU 与向日葵对我们是关闭的
- UU：官方帮助页《UU远程端口映射怎么用？》「适用设备与版本」表逐字写着「**主控端和被控端均仅支持 Windows、macOS 电脑端**」，且出口是主控端的 `127.0.0.1:本地端口`——平板既不能发起，也拿不到一个能打开的 URL。这与本项目 2026-11-18 的记录一致（`docs/RESEARCH-B2-uu-remote-ports.md:12`、`:111-113`）。规则「挂在会话上」这一点官方 FAQ 也写了（关闭端口映射面板后映射不会继续），第三方实测另补了「device disconnect 留幽灵监听」「手机不能当发起方」等细节（同文件 `:74`、`:103-104`）；那份实测的 44–56 ms 境内延迟有用，但它救不了「平板不能发起」这条硬限制。
- 向日葵：官方定价页把端口映射框在「Windows、macOS」且放在**超级会员**档；它的鸿蒙 NEXT 客户端只是「尝鲜」的**远控发起端**，没有端口映射入口。用平板做发起方这条路，在厂商文档层面就不存在。

#### 5.5.2 花生壳：唯一还有戏的一条，但代价要先看清
- 形态对口：主机装客户端 → 平台生成映射地址 → 平板浏览器/App 直接连那个地址（官方案例页：「分部或外出员工通过生成的地址即可访问总部系统」）。**不需要鸿蒙客户端**（推断：消费方只是打开一个地址；厂商未明说消费端是否需要装客户端），这正是我们唯一缺的那一环。
- 代价是硬的：体验版 **1 Mbps/映射、1 GB/月、2 条映射**。对一个远程控制的 Web GUI，1 Mbps 是带宽天花板，1 GB/月 约等于每天 33 MB（判定，非厂商数字换算承诺）——文字对话够用，图片/文件预览很快就顶到上限。要在产品里说「能用」，必须写成「体验版够聊天，重内容要买付费档」，不能写成「免费可用」。
- 它属于第三方中继，和 §8.3 的分界不冲突：选它就等于选了「厂商当中继」那一侧，只是厂商换成了境内的。

#### 5.5.3 信任模型：TOFU 能不能活下来，三家都**没有**承诺
- 三家都只把能力描述成「隧道穿透 / TCP 映射隧道」，**没有任何一家写「不终止 TLS / 不改证书」**。反向证据是：花生壳另有独立的「HTTPS 映射」产品，明确说「数字证书自动部署在花生壳服务器」——同一家厂商有能力在服务端终止 TLS，只是没声明 TCP 映射是否会这样做。
- 所以「TCP 映射会保留我们的配对指纹」目前是**推断**，不是事实。要把它变成事实，只有一次**可证伪的实测**：从平板侧用 TLS 客户端连映射地址，读出对端叶证书的 SHA-256，与 `packages/dsh-dots/src/remote/pairingTls.ts:2-11` 固定的指纹逐字节比对，并用同一台电脑的**局域网直连**做对照。指纹一致 ⇒ 该路径在那一刻保住了 pin；不一致 ⇒ TLS 被终止，这条路直接作废。命令形态：`openssl s_client -connect <mapped-host>:<port> -servername <name> | openssl x509 -noout -fingerprint -sha256`。
- 即使实测通过，也只能记成「某时某地观察到的事实」，**不能写进架构保证**：厂商随时可以改映射实现。

#### 5.5.4 结论（不改变默认，也不改变 §8 的分界）
1. **UU 与向日葵不值得占用一次真机 pass**：两者的关闭不是「没测过」，而是厂商文档写明平台不支持。
2. **花生壳值一次「一次性证伪」**：只在已经有一台常开的 Windows/Mac 主机、且用户愿意接受 1 Mbps / 1 GB 月 的体验版时做；测的是 §5.5.3 那条指纹比对，测完即记账，成功也只算「观察到」。
3. **本文其余结论不变**：默认仍是 `lan`（`accessMode.ts:324`），`tailscale` / `ipv6` 的定位不变，§8.3 的「外网零配置必然要有人当中继」也不变——花生壳只是把「中继是谁」换成了境内厂商。

#### 5.5.5 第二轮复核（2026-11-28）：结论不变，但「关闭」的首要理由要改判，且与现有代码冲突

**一句话**（判定）：对「桌面只开一个端口、平板只出不进」这个目标，UU 在**已文档化的功能流程**里给不了（判定）。
§5.5.1 把「平台限制」当首要理由是**排序错误**（判定）；真正不可逆的是**形态**（判定），平台表今天仍成立、但会变（判定）。

**理由改判（证据强度排序）**（判定，除非逐字标为厂商原文）：

1. **首因·形态不可逆**（判定）。官方定义逐字：「端口映射是 UU远程提供的隧道穿透能力。通过端口映射，你可以把远端设备本机，或远端设备所在局域网内的 TCP 服务映射到本机端口」<https://uuyc.163.com/help/20260423/40220_1297526.html>。规则表单是**四项**——名称 / 目标服务地址 / 目标服务端口 / 本地访问端口<https://uuyc.163.com/blog/20260507-dkys.html>（厂商原文），没有公网 `host:port` 字段（判定）。出口逐字「映射成功后，即可在本机通过 `127.0.0.1:本地端口` 访问对应的远端服务」<https://uuyc.163.com/blog/20260507-dkys.html>。即便某天 UU 支持鸿蒙客户端，出口仍在发起端回环里，除非厂商改产品形态（推断）。
2. **次因·发起端在对侧**（判定）。映射由**主控端**发起并拉起会话，主控端必须装 UU 客户端并登录（厂商原文：「两端安装网易UU远程并登录同一账号」<https://uuyc.163.com/blog/20261117dewhjg.html>，上线公告 §八 使用前置条件）；平板侧拿不到入口（判定）。
3. **再次·平台表**（厂商原文）：「主控端和被控端均仅支持 Windows、macOS 电脑端」<https://uuyc.163.com/help/20260423/40220_1297526.html>；鸿蒙端是**内测**版（FAQ 页面标题含「内测」<https://uuyc.163.com/help/harmonyos_test.html>），被控「暂不支持」<https://uuyc.163.com/help/harmonyos_test.html>。今天这张表仍成立（判定）。
4. **结论**（判定）：三条中**任何一条单独成立都够关闭**（判定）；首因从「平台」改为「**出口形态**」（判定）。§5.5.4 的三条结论不变、这里只改判排序、不重述（判定）。

**方向差异（不是平台差异）**（判定，除非逐字标为厂商原文）：

- 用户目标是「桌面开一个端口、平板只出不进」（判定）。
- UU 端口映射里，**平板得当主控端（控制端，发起方），电脑当被控端（跳板设备）**（厂商原文：「被控端（跳板设备）：需保持在线，且已安装并运行网易UU远程客户端」；「控制端（主控端）：在Windows系统上打开网易UU远程，登录账号并绑定目标设备」<https://uuyc.163.com/blog/20260507-dkys.html>）。
- 映射规则在**主控端**面板里创建，出口是**主控端本机**的 `127.0.0.1:本地端口`（判定；逐字「映射成功后，即可在本机通过 `127.0.0.1:本地端口` 访问对应的远端服务」<https://uuyc.163.com/blog/20260507-dkys.html>）。
- ⇒ UU 不改变「谁监听、谁发起」，它只是把远端服务拉进**发起端自己**的 `127.0.0.1`（判定）。于是「桌面开端口、平板只出不进」这条需求在 UU 里被换成了「平板发起、桌面被动等待拉取」（判定）。
- 若哪天平板真能跑 UU 端口映射，我们的 App 在**同一台平板**连 `https://127.0.0.1:<本地端口>` 在链路层可达（推断：App 就在该设备上、回环可达，非厂商声明），不夸张成「原理不通」（判定）。
- 代价：平板装 UU 客户端、登录同一账号、绑定那台电脑，并**保持端口映射面板/会话活着**（判定，依据上线公告 <https://uuyc.163.com/blog/20260507-dkys.html>：关闭面板即失效）；这条 `127.0.0.1` 只在会话存活期有意义，**不是可存进 instance 的耐用地址**（判定），instance 存 token-free `baseUrl`（`packages/dsh-dots/src/remote/instances.ts:24-30`）。
- 结论（判定）：「桌面开端口、平板只出不进」本就是我们的架构，UU 不能替我们做这件事，也不给平板一条装个 App 就完事的通路（判定）。

**平台限制是变量，不是死结论**（判定，除非逐字标为厂商原文）：

- V1（厂商原文）：2026-05-07 上线公告注脚仍是「本功能目前支持 **Windows** 主控端」<https://uuyc.163.com/blog/20260507-dkys.html>。
- V2（厂商原文）：2026-11-20 HarmonyOS 内测 FAQ 只说「可以在 HarmonyOS PC 上安装，使用控制端功能，可以正常使用。但暂时没有被控功能」<https://uuyc.163.com/help/harmonyos_test.html>；被控「暂不支持，后续会迭代支持」<https://uuyc.163.com/help/harmonyos_test.html>。
- **未核实/推断**：鸿蒙端目前只有内测版，被控功能官方明写「暂不支持」<https://uuyc.163.com/help/harmonyos_test.html>；端口映射既不在其支持清单也不在「暂不支持」清单里<https://uuyc.163.com/help/harmonyos_test.html>，因此「平板能否当主控端并使用端口映射」至今没有厂商文本，属未核实。
- ⇒ 平台表**今天仍成立**（判定），它只是**会变**（厂商原文「后续会迭代支持」<https://uuyc.163.com/help/harmonyos_test.html>），所以不宜当首因（判定）。**这是补充时效，不是否定 §5.5.1，也不得弱化它**（判定）。

**官方文本自相矛盾（必须写清，不许抹平）**（判定，除非逐字标为厂商原文）：

- 2026-11-10（URL slug 为 `20261117…`，页面标注 11-10）的 blog 营销文：能力表把「端口映射」与「公网可达」并列（表格单元格措辞），正文写「把生成的访问入口发给对接方，让对方直接打你的本地接口」<https://uuyc.163.com/blog/20261117dewhjg.html>（厂商原文）。
- 2026-05-07 上线公告、帮助页教程与截图一致写 `127.0.0.1:本地端口` +「仅支持 TCP」<https://uuyc.163.com/blog/20260507-dkys.html>、<https://uuyc.163.com/help/20260423/40220_1297526.html>（厂商原文）。
- **判定**：营销措辞 vs 功能说明，采信后者（判定，非厂商裁定）。

**会话依赖与地址稳定性**（判定，除非逐字标为厂商原文）：

- 据上线公告表格 <https://uuyc.163.com/blog/20260507-dkys.html>，三情形（判定）：未连接→直接关；已连接且还有远控等其他连接→连接不断但**端口映射效果失效**；端口映射是唯一维持连接的窗口→断开且**所有映射规则失效**。
- ⇒ **只要关掉端口映射面板，映射都会失效**；会话是否整体断开取决于是否还有别的连接在维持（判定）。
- instance 存的是 token-free `baseUrl`（逐字「恒不含 token」，`packages/dsh-dots/src/remote/instances.ts:24-30`），平板不能存一条长期可用的 instance 记录（判定）。
- 本地端口由用户自选、连接期间不变（判定）。在**已文档化的功能流程**里，UU 只发布「主控端本机的 `127.0.0.1:本地端口`」<https://uuyc.163.com/help/20260423/40220_1297526.html>，**没有任何厂商文本给出公网 host:port 或域名**（判定）。
  2026-11-10（URL slug 为 `20261117…`，页面标注 11-10）营销文是唯一相反表述（判定）<https://uuyc.163.com/blog/20261117dewhjg.html>，其措辞与帮助页的字段表和截图冲突，判为营销措辞（判定，非厂商裁定）。
  ⇒ 因为存在这一处相反表述，**证伪测试仍然必要**（若将来真要试 UU）（判定）。

**代码冲突登记（本轮不改代码）**（判定）：

- `packages/dsh-dots/src/remote/accessMode.ts:250-291` 的 `uu` 档 description 写「把本机 DSH 端口映射成对外入口，平板打开那个入口」，`:286` 写「入口形态待实测」（判定：代码原文）。
- `packages/dsh-dots/src/remote/types.ts:27-33` 注释称 `uu` 为「可用，需准备」（判定：代码原文）。
- 按本节结论，这些文案在**已文档化的功能流程**下不成立（判定）。
- `uu` 档只是 `manual` 的别名（同一 `manualUrl` 槽位，`accessMode.ts:227-249` / `:262-272`）（判定）；但 `manual` 要求带 scheme——`checkManualUrl` 对非 `uu` 直接返回「必须以 http:// 或 https:// 开头」（`accessMode.ts:370`）（判定：代码原文）。
  只有 `uu` 走 `normalizeUuEntry`（定义 `urls.ts:288-307`，调用点 `urls.ts:367`；`manual` 要求 scheme 的守卫在同一处的 `accessMode.ts:370`，`checkManualUrl` 定义于 `:368`）允许裸 `host:port`（如 `abc.uuyc.com:12345`）（判定：代码原文）。
  ⇒ 「用户粘一个地址」这条能力 `manual` 已具备（**但要求带 scheme**），`uu` 档只是同一 `manualUrl` 槽位 + 更宽松的归一化（允许裸 `host:port`）；**两者都不需要新代码**（判定）。
- 登记为：**待改文案 + 待用户裁定是否保留 `uu` 档**；本轮不动生产代码（设计约束）（判定）。

**TLS 保真性不变**（判定）：§5.5.3 的结论不动——官方只声明「仅支持 TCP」<https://uuyc.163.com/help/20260423/40220_1297526.html>（厂商原文），没有任何一句说是否终止 TLS（判定）；这条推断保持不变（推断）。因营销文存在相反表述，TLS 比对仍列入下面的证伪测试（判定）。

**一次性证伪（10 分钟，留档用）**（判定）：用来判定 2026-11-10（URL slug 为 `20261117…`，页面标注 11-10）营销文「公网可达」那句<https://uuyc.163.com/blog/20261117dewhjg.html>是否代表一个新形态；若将来真要试 UU 才做（判定）。
① 建一条映射后，从手机热点 `Test-NetConnection <疑似公网地址> -Port <端口>` 与 `curl -v`，预期**无公网监听**，只有主控端 `Get-NetTCPConnection -LocalPort <本地端口>`（判定）。
② 换一台**不装 UU** 的设备连同一地址，预期失败（判定）。
③ `openssl s_client -connect 127.0.0.1:<本地端口> -showcerts` 读出对端叶证书 SHA-256，与配对时的 TOFU pin 比对（判定）。
   pin 不是硬编码常量——配对时由叶证书现算（`pairingPayload.ts:174` sha256、`tlsPin.ts:98-117` 只取 leaf、与 hostname 无关）（判定：代码原文）。
任何一条推翻上面结论，就回来改本节（判定）。

**未核实清单**：

- 2026-11-10（URL slug 为 `20261117…`，页面标注 11-10）营销文是否代表一个新上线的「公网入口」形态（未取到功能说明支撑）——**未核实**；尝试 URL：<https://uuyc.163.com/blog/20261117dewhjg.html>。
- UU 是否要求管理员权限 / 是否需改路由器（官方无表述）——**未核实**；尝试 URL：<https://uuyc.163.com/help/cli.html>、<https://uuyc.163.com/help/20260423/40220_1297526.html>。
- 映射是否有流量或并发上限（会员页为图片，未取到文字口径）——**未核实**；尝试 URL：<https://uuyc.163.com/help/membership.html>。

### 5.6 国内端口转发候选对比（2026-11-29 第三轮：UU/向日葵之外；花生壳同表重排）

**一句话**（判定）：**有**——多家国内厂商公开发布可供任意 TCP 客户端直接拨号的公网 `host:port`，我们的平板无需安装任何东西就能拨。这一轮的约束不再是「平台」（UU / 向日葵已在 §5.5 关闭，不进下表），而是两条：(a) **所有候选的 TLS 透传都没有厂商文本承诺**，只能逐家实测；(b) **免费档的地址/端口会被重分配**（随机端口、24 h 内变化、不定时强制更换、无「映射保留」），所以实例记录无法在免费档存一条耐用地址。花生壳虽已在 §5.5 出现，这里把它与新增候选一起重排（判定），因为「唯一还有戏」需要改判（见 §5.6.6）。

| 候选 | 形态 | 公网 `host:port` 可供任意 TCP 客户端 | TLS 透传 | 免费额度 | 平板端装东西 | 地址稳定 | 结论 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 花生壳 | TCP 隧道（TCP映射与 HTTP/HTTPS映射分列，<https://hsk.oray.com/price/>） | **是·厂商原文**：CLI 自检「tcp dial `public host:port`」<https://hsk.oray.com/doc/cli-setup.md> | 推断：HTTPS映射「数字证书自动部署在花生壳服务器」<https://hsk.oray.com/parts-center/https.html> | 体验版 2 条 / 1 Mbps每映射 / 1 GB月 / 5 并发 / 60 s 重连 <https://hsk.oray.com/price/> | 否（推断：裸 TCP 拨号） | 否：免费无「映射保留」，固定端口为付费加购 <https://hsk.oray.com/price/>、<https://hsk.oray.com/parts-center/port.html> | 可用（付费档 + 实测） |
| 蒲公英 | SD-WAN overlay（虚拟 IP，「无需 NAT / 端口映射」<https://pgy.oray.com/activity/ai-developer>） | **否·厂商原文**：「各个设备上安装贝锐蒲公英客户端…快速组网」<https://pgy.oray.com/download/>；应用代理是认证反代 <https://pgy.oray.com/case/scenes/gateway> | 不适用（无 TCP 映射产品） | 个人档 JS 未取到；商业版 ￥148/年/客户端、低至 ￥13/月 <https://pgy.oray.com/price/>、<https://pgy.oray.com/activity/ai-developer> | **要**：须装客户端并组网，无鸿蒙客户端 | 虚拟 IP 稳定但只在 overlay 内可用 <https://pgy.oray.com/price/> | **不可用** |
| cpolar | TCP 隧道（L4） | **是·厂商原文**：`6.tcp.cpolar.top:10577` <https://www.cpolar.com/blog/create-tcp-tunnel>；`ssh root@1.tcp.vip.cpolar.cn -p 20046` <https://www.cpolar.com/blog/reserved-tcp-address> | 推断：另有端到端 TLS 隧道「使用您自己的SSL证书和私钥」<https://www.cpolar.com/features> | 1 Mbps / 随机域名+随机 TCP 端口 / 4 隧道 / 1 进程 <https://www.cpolar.com/pricing> | 否 | 否：24 h 内变化；保留 TCP 需 Pro ￥149/年 <https://www.cpolar.com/blog/reserved-tcp-address>、<https://www.cpolar.com/pricing> | 可用（有条件） |
| natapp | TCP 隧道（ngrok-v2 / smux） | **是·厂商原文**：`s1.natapp.cc:6553` <https://natapp.cn/article/tcp> | 推断：默认 HTTPS 隧道明确终止「完成 TLS 握手，再将解密后的普通 http 数据发送」<https://natapp.cn/article/https> | 1 Mbps / 2 GB月 / 随机且强制更换 / 5 TCP 并发 <https://natapp.cn/>、<https://natapp.cn/tunnel/buy> | 否 | 否；付费固定端口 VIP-1 ￥9/月起 <https://natapp.cn/tunnel/buy> | 可用（有条件） |
| 神卓互联 | TCP 隧道（TCP类应用） | **是·厂商原文**：「生成随机域名+端口的公网访问地址」<https://www.shenzhuohl.com/help/1/16877656131027182.html> | 推断：HTTPS/443「服务端已自动部署证书」<https://www.shenzhuohl.com/help/1/16877656977748407.html> | 体验版 1 Mbps / 2 条 / 10 并发 / 流量不限 / 动态端口 <https://www.shenzhuohl.com/price/index.html> | 否（推断：厂商只为发布 PC 提供客户端） | 否：动态端口，只能改域名前缀 <https://www.shenzhuohl.com/help/1/168776711230814.html> | 可用（有条件） |
| 网云穿 | TCP 隧道 | **是·厂商原文**：「公网地址:端口」+ `tcp.example.com:25001` <https://wangyunchuan.com/docs/tcp-service/> | **厂商原文（最接近）**：「保持原始 TCP 字节流」「TCP 转发本身不替业务增加应用层加密」<https://wangyunchuan.com/docs/tcp-service/>，仍不足以证明不终止 TLS（§5.6.4） | 无免费 TCP（「已购买支持 TCP 的套餐」<https://wangyunchuan.com/docs/tcp-service/>）；价格 JS 未取到 <https://wangyunchuan.com/pricing/> | 否 | 未核实：端口平台分配 <https://wangyunchuan.com/docs/tcp-service/> | 可用（有条件，需报价） |
| SakuraFrp | 自建 frp 节点转售（TCP 隧道） | **是·厂商原文**：`idea-leaper-1.natfrp.io:30000` <https://doc.natfrp.com/basics.html>；远程端口自定义 <https://doc.natfrp.com/app/rdp.html> | 推断：访问认证/真实IP 可选功能必须关 <https://doc.natfrp.com/bestpractice/frpc-auth.html>、<https://doc.natfrp.com/bestpractice/realip.html> | 免费 10 Mibps / 2 条 / 5 GiB月；实名 ￥1；白银 VIP ￥20/月 <https://www.natfrp.com/>、<https://doc.natfrp.com/faq/realname.html> | 否 | 未核实：端口自选，碰撞会强制重建 <https://doc.natfrp.com/app/rdp.html> | 可用（有条件，需实名） |
| 轻量服务器+frp（基线） | 自建：frps 在公网服务器，桌面只跑 frpc | **是·厂商原文**：「transparently forward traffic」<https://gofrp.org/en/docs/features/tcp-udp/>；`ssh -oPort=6000 test@x.x.x.x` <https://github.com/fatedier/frp/blob/dev/README.md> | **厂商原文·机制级**：「Provides pure TCP port mapping」<https://gofrp.org/en/docs/concepts/>；终止只在 opt-in `https2http`/`https2https` <https://github.com/fatedier/frp/blob/dev/README.md> | 无免费；腾讯云入门型 40–45 元/月、459 元/年 <https://cloud.tencent.com/document/product/1207/73452>、<https://cloud.tencent.com/product/lighthouse> | 否（frpc 只在桌面） | 是：公网 IP 随实例固定 <https://cloud.tencent.com/document/product/1207/44569> | 可用（基线） |
| 家宽公网 IPv4+DDNS（基线） | 自建：运营商路径，NAT 端口转发 + DDNS | **是·判定（层 3/4，无厂商文本）**：仅当运营商真给公网 IPv4 且路由器转发 | **判定·构造上**：NAT 转发无 TLS 感知 | ¥0（宽带已有）；域名约 ￥10 首年 <https://cloud.tencent.com/product/lighthouse> | 否 | 主机名:端口 稳定（DDNS 跟随动态 IP，默认 5 分钟同步 <https://github.com/jeessy2/ddns-go/blob/master/README.md>） | 可用（基线；CGNAT 家庭不可用） |

**判定**：上表没有任何一行需要「需改代码」——`uu`/`manual` 槽位已能收下粘贴的 `host:port`，差异全在运维与信任（见本节末行）。

#### 5.6.1 逐候选五问

##### 花生壳
① 有·厂商原文：CLI 自检「tcp dial `public host:port`」<https://hsk.oray.com/doc/cli-setup.md>；判定：裸 TCP 拨号，平板只做 TCP 客户端（推断：无厂商句明说「消费端免安装」）。
② TLS 为推断：HTTPS映射「数字证书自动部署在花生壳服务器」<https://hsk.oray.com/parts-center/https.html> 证明它有能力终止；TCP 映射是否终止无文本；证伪测试见 §5.6.4。
③ 免费：体验版 2 条 / 1 Mbps/映射 / 1 GB月 / 5 并发 / 60 s 重连 <https://hsk.oray.com/price/>；付费企业档标准版 ￥1299/年（同页），个人档 JS 未取到；实名是否必需未核实 <https://pgy.oray.com/price/>；判定：默认厂商地址免备案（备案依赖自有域名/境内站点，厂商地址不是我们的域名）。
④ Windows 有「花生壳9客户端」、CLI 要求管理员安装 <https://hsk.oray.com/download/>、<https://hsk.oray.com/doc/cli-setup.md>；消费端零安装（推断）。
⑤ 免费无「映射保留」、重连 60 s；付费 + 固定端口加购才可能稳定 <https://hsk.oray.com/price/>、<https://hsk.oray.com/parts-center/port.html>。

##### 蒲公英
① 否·厂商原文：「需要互访的各个设备上安装贝锐蒲公英客户端…快速组网」<https://pgy.oray.com/download/>；「无需公网 IP，无需路由器，无需 NAT / 端口映射」<https://pgy.oray.com/activity/ai-developer>；应用代理是认证反代 <https://pgy.oray.com/case/scenes/gateway>。
② TLS：不适用——没有可测的 TCP 映射产品；overlay 加密（「数据加密传输」<https://pgy.oray.com/price/>）与我们的叶 pin 无关。
③ 个人档未取到（JS 渲染）；商业版 ￥148/年/客户端、AI 页「低至 ￥13/月」/5 软件成员/2 Mbps 转发 <https://pgy.oray.com/price/>、<https://pgy.oray.com/activity/ai-developer>。
　实名/备案：贝锐账号控制台有「实名认证」入口 <https://pgy.oray.com/price/>（账号菜单）；判定：备案不适用——这是 overlay、没有公网映射，无需把自有域名解析到境内站点。
④ Windows 可发布 <https://pgy.oray.com/download/>；但消费端必须装客户端并组网，下载列表无鸿蒙客户端（Android APK 在我们具体平板上能否跑未核实）。
⑤ 虚拟 IP 稳定（「自定义虚拟IP」为付费加购 <https://pgy.oray.com/price/>），但它是 overlay 私网地址，进不了我们的 `host:port` 槽——**不可用**。

##### cpolar
① 有·厂商原文：`6.tcp.cpolar.top:10577` <https://www.cpolar.com/blog/create-tcp-tunnel>、`ssh root@1.tcp.vip.cpolar.cn -p 20046` <https://www.cpolar.com/blog/reserved-tcp-address>；判定：消费端只是普通 TCP 客户端，零安装。
② TLS 为推断：TCP 无专门文本；反向证据是端到端 TLS 隧道产品「使用您自己的SSL证书和私钥」<https://www.cpolar.com/features>；证伪测试见 §5.6.4。
③ 免费 1 Mbps / 随机域名+随机 TCP 端口 / 4 隧道 / 1 进程 <https://www.cpolar.com/pricing>；「不限制流量」只在营销标题（判定，非合同承诺）；Base ￥99/年、Pro ￥149/年（2 个保留 TCP）、Business ￥204/年（同页）；大陆节点自定义域名才需备案 <https://www.cpolar.com/blog/configure-your-own-domain-name-2>；实名未核实。
④ Windows Web UI `localhost:9200` 安装 <https://www.cpolar.com/docs>；消费端零安装。
⑤ 免费地址 24 h 内随机变化，保留 TCP 需 Pro+ <https://www.cpolar.com/blog/reserved-tcp-address>、<https://www.cpolar.com/blog/configure-fixed-tcp-port-address-2>；保留≠保证（入口 IP 被封/运营商路由故障仍会失败 <https://www.cpolar.com/blog/exception-in-reserved-tcp-address>）。

##### natapp
① 有·厂商原文：`s1.natapp.cc:6553`、`ssh myuser@s1.natapp.cc -p 6553` <https://natapp.cn/article/tcp>；判定：任意 TCP 客户端可拨、消费端零安装。**冲突登记**：厂商 DSH 配方走 Web 隧道 + `dsh-web-startup-auth` 插件 + `dsh web --trusted-host` <https://natapp.cn/article/dsh>，那条路替换了我们的 TOFU/鉴权设计，判定不可用，必须用 TCP 隧道。
② TLS 为推断：默认 HTTPS Web 隧道明确终止「natapp 服务器会与客户端完成 TLS 握手，再将解密后的普通 http 数据发送」<https://natapp.cn/article/https>；「全程 TLS v1.3」只描述 natapp 自身传输段；HTTPS 直通为有条件开通且暂关（同页）。
③ 免费 1 Mbps / 2 GB月 / 随机且强制更换 / 5 TCP 并发 / 30 Web 请求每分钟 <https://natapp.cn/>、<https://natapp.cn/tunnel/buy>；VIP-1 ￥9/月、VIP-3 ￥12/月起、VIP-4 ￥120/年 <https://natapp.cn/tunnel/buy>；实名：TCP 仅手机号实名、Web 才人脸 <https://natapp.cn/article/faq>；备案：TCP 明确豁免 <https://natapp.cn/article/tcp>。
④ Windows PowerShell 一行安装 <https://natapp.cn/article/natapp_newbie>；消费端零安装。
⑤ 免费不定时强制更换 <https://natapp.cn/>；付费固定 TCP 端口用户自选（判定：可耐用，重启测试未核实）。

##### 神卓互联
① 有·厂商原文：「生成随机域名+端口的公网访问地址」<https://www.shenzhuohl.com/help/1/16877656131027182.html>；TCP类应用「不支持创建网站或在浏览器访问」<https://www.shenzhuohl.com/help/1/17200597161328044.html>；判定：厂商自有域名，免我们的备案；消费端零安装为推断。
② TLS 为推断：营销「TLS 加密传输 / 基于Wangooe Tunnel协议，端到端加密传输」<https://www.shenzhuohl.com/chuantou.html> 只管客户端↔节点；WEB 通道「服务端已自动部署证书」<https://www.shenzhuohl.com/help/1/16877656977748407.html> 说明它能在服务端终止；「网页安全验证」/IP 黑白名单须关。
③ 体验版免费 / 1 Mbps / 2 条 / 10 并发 / 流量不限 / 动态端口 <https://www.shenzhuohl.com/price/index.html>；入门版 ￥209/年（促销 ￥398/3年，限 2026-11-01..28，同页）；**账号实名强制**（用户协议 3-1-3 <https://www.shenzhuohl.com/ArticleAction?num=16974406503372133&up=4>）；判定：厂商域名 TCP 无需备案（备案只绑自有域名/境内站点，厂商地址不是我们的域名）。
④ Windows 10/11 + Server 2012R2..2022，V9.5.1 <https://www.shenzhuohl.com/download.html>；无鸿蒙客户端、也不需要。
⑤ 「动态端口分配」<https://www.shenzhuohl.com/price/index.html>，用户只能改域名前缀 <https://www.shenzhuohl.com/help/1/168776711230814.html>；付费「映射保留」是否含固定端口未核实。

##### 网云穿
① 有·厂商原文：「隧道的『访问地址』显示为『公网地址:端口』。这个端口是平台分配的，和内网端口不一样」+ `tcp.example.com:25001` <https://wangyunchuan.com/docs/tcp-service/>；判定：消费端用自己客户端拨号、零安装。注意厂商的「该隧道不支持网页访问」403 护栏：我们的 WebView 说的是 TLS 不是明文 HTTP GET，但未核实。
② TLS：**厂商原文（本轮最接近）**——「『真实访客 IP 透传』保持『关闭（保持原始 TCP 字节流）』」「TCP 转发本身不替业务增加应用层加密或账号登录；SSH 等服务原有的加密仍按自身协议工作」<https://wangyunchuan.com/docs/tcp-service/>、<https://wangyunchuan.com/pricing/>；判定：仍不等于「不终止 TLS」，理由见 §5.6.4。
③ **无免费 TCP**：「已购买支持 TCP 的套餐」<https://wangyunchuan.com/docs/tcp-service/>；「免费测试域名」只给 HTTP/HTTPS <https://wangyunchuan.com/docs/test-domain/>；报价页「正在加载购买配置…」JS 未取到 <https://wangyunchuan.com/pricing/>；实名只有泛化「真实、合法的信息」<https://wangyunchuan.com/terms/>，未核实；判定：厂商自有公网地址无需备案（备案依赖自有域名/境内站点，厂商地址不是我们的域名）。
④ Windows（Win7+）发布 <https://wangyunchuan.com/>；消费端零安装 <https://wangyunchuan.com/docs/tcp-service/>。
⑤ TCP 端口平台分配，跨重启是否固定未核实 <https://wangyunchuan.com/docs/tcp-service/>。

##### SakuraFrp
① 有·厂商原文：节点给每条隧道分配「远程端口」，`idea-leaper-1.natfrp.io:30000` <https://doc.natfrp.com/basics.html>；RDP 表「远程端口｜自定义」<https://doc.natfrp.com/app/rdp.html>；判定：消费端零安装。
② TLS 为推断：节点按原文仅转发；「配置访问认证」<https://doc.natfrp.com/bestpractice/frpc-auth.html> 与「获取访问者的真实 IP」<https://doc.natfrp.com/bestpractice/realip.html> 必须关；HTTP 隧道另有「配置 SSL 证书」<https://doc.natfrp.com/frpc/ssl.html>，所以只选 TCP。
③ 免费 10 Mibps / 2 条 / 5 GiB月（签到加量）；白银 VIP ￥20/月 <https://www.natfrp.com/>；实名强制且收 ￥1「每次认证都要从我们的账户中扣除 1 元，因此我们会向您收取 1 元的认证费用」<https://doc.natfrp.com/faq/realname.html>；实名 ≠ ICP 备案，TCP 无需备案 <https://doc.natfrp.com/faq/beian.html>。
④ Windows 启动器（勾选「安装为系统服务」）<https://doc.natfrp.com/app/rdp.html>；消费端零安装。
⑤ 端口自选，但节点更换/端口碰撞会强制重建，跨重启是否固定未核实 <https://doc.natfrp.com/app/rdp.html>；免费节点境内/境外未核实。

##### 轻量服务器+frp（基线）
① 有·厂商原文：frps 在 `remotePort` 监听并「transparently forward traffic」<https://gofrp.org/en/docs/features/tcp-udp/>、`ssh -oPort=6000 test@x.x.x.x` <https://github.com/fatedier/frp/blob/dev/README.md>；判定：桌面只跑 frpc、平板只拨 `IP:port`，无需域名。
② TLS：**厂商原文·机制级**——「Provides pure TCP port mapping」<https://gofrp.org/en/docs/concepts/>；终止只在 opt-in `https2http`/`https2https`（带 `crtPath`/`keyPath`）<https://github.com/fatedier/frp/blob/dev/README.md>；本方案不配任何 TLS 插件。
③ 无免费：腾讯云入门型 2核2G/3 Mbps/200 GB，40–45 元/月、459 元/年 <https://cloud.tencent.com/document/product/1207/73452>、<https://cloud.tencent.com/product/lighthouse>；阿里云 0.5GB 55 元/月、561 元/年 <https://www.aliyun.com/price/detail/swas>；**裸 IP + 非标端口不是文档化的免备案理由** <https://cloud.tencent.com/document/product/243/18910>，境内需实名 <https://cloud.tencent.com/document/product/243/18907>；香港/境外规则适用范围见同页。长期运维见 §5。
④ Windows 桌面仅装 frpc（v0.72.0 有 windows_amd64/arm64 包 <https://api.github.com/repos/fatedier/frp/releases/latest>）；消费端零安装。
⑤ 公网 IP 随实例固定、仅显式更换时才变 <https://cloud.tencent.com/document/product/1207/44569>；判定：`IP:port` 可直接写进实例记录。

##### 家宽公网 IPv4+DDNS（基线）
① **判定（层 3/4，无厂商文本）**：仅当运营商真给路由可达的公网 IPv4、光猫桥接由路由器拨号、路由器把非标端口转发到桌面监听时才成立；平板零安装。
② TLS 为判定·构造上：NAT 端口转发无 TLS 感知，桌面自己的叶证书原样送达；无中继可终止。
③ ¥0（宽带已付）；域名约 ￥10 首年 <https://cloud.tencent.com/product/lighthouse>；判定：裸 `IP:port` 家宽服务无备案机制 <https://cloud.tencent.com/document/product/243/18910>。
④ 桌面是现有监听 + 路由器端口转发；可选 Windows DDNS 更新器 `ddns-go`（支持 Windows、默认 5 分钟同步 <https://github.com/jeessy2/ddns-go/blob/master/README.md>）；消费端零安装。
⑤ IP 动态（推断），但 DDNS 下存 `hostname:port` 可耐用、只变 DNS 答案（判定）；CGNAT 家庭（WAN IP 落在 `10/8`、`172.16/12`、`192.168/16`、`100.64/10` 或与 <https://ipinfo.io/ip> 不一致）直接不可用。

#### 5.6.2 哪些候选能撑住 HTTP/2 或长连接 keep-alive，哪些有闲置超时

- 厂商文本现状：cpolar 的「cpolar隧道使用为HTTP/2提供支持的优化技术版本运行」「cpolar隧道通过HTTP隧道连接websocket连接而不做任何更改」<https://www.cpolar.com/features>，以及 natapp 的「支持http/2协议」<https://natapp.cn/article/https>，**都只针对 HTTP(S) 隧道，不是 TCP 隧道**（判定）。其余候选没有任何 HTTP/2 表述。
- frp 的 `heartbeatTimeout=90` / `tcpMuxKeepaliveInterval=30` / `tcpKeepalive=7200` / `userConnTimeout=10` / `vhostHTTPTimeout=60` <https://github.com/fatedier/frp/blob/dev/conf/frps_full_example.toml> 判定：都是 frpc↔frps 控制与建链参数，**不是**用户可见 `type=tcp` 字节流的闲置超时。
- 我们的远端控制页是一个**长时间打开的代理 WebView 会话**（§4 / `mod-plugin-gui-proxy`）；因此每一条候选的 TCP 闲置超时都标 **未核实**（花生壳、蒲公英、cpolar、natapp、神卓、网云穿、SakuraFrp 均无厂商文本）。
- 最便宜的统一测试：拨通后保持一条安静连接（≫120 s，建议 2 h）再探活，观察是否收到 RST/FIN，并复查叶证书指纹；用 h2 客户端过隧道可顺带验证 HTTP/2 是否透传。
- **边界要写清**：本项目记录的上游预算 connect 5 s / header 15 s / idle 120 s（SSE/长流豁免，`mod-plugin-gui-proxy`）是**我们自己的预算，不是厂商的**；「120 s 没断」不等于厂商承诺。

#### 5.6.3 有没有哪家能做到平板端零第三方账号

- 判定：**每一家 TCP 隧道候选的账号/实名要求都在「发布/桌面」一侧，不在平板**——花生壳需登录 <https://hsk.oray.com/>、cpolar 邮箱注册（判定）<https://dashboard.cpolar.com/signup>、natapp TCP 仅手机号实名 <https://natapp.cn/article/faq>、神卓账号实名强制 <https://www.shenzhuohl.com/ArticleAction?num=16974406503372133&up=4>、SakuraFrp 实名 ￥1 <https://doc.natfrp.com/faq/realname.html>；平板只拨 `host:port`。网云穿实名未核实 <https://wangyunchuan.com/terms/>；基线 A 要云厂商账号 + 实名（在发布/购买侧，不在平板）<https://cloud.tencent.com/document/product/243/18907>，基线 B 无厂商账号。
- 对照：UU / Tailscale 类产品的**消费端必须登录且装客户端**（§5.5.1、§2），这正是它们被关闭/降级的原因之一。
- 判定：这是端口转发对我们设计的**结构性优势**——把「谁发起」与「谁有账号」解耦，平板保持零安装、零登录。
- 反权重（判定）：厂商因此变成一个「TLS 终止与否未知」的中间人；§5.5.3 的推断不变——**账号不在平板，不等于信任不在厂商**。

#### 5.6.4 TLS 透传专章

- 判定：**没有任何一家候选有厂商文本说它「不终止 TLS」**。UU / 向日葵 / 花生壳如此（§5.5.3），本轮候选与两条基线同样如此。
- 最接近的是网云穿：「『真实访客 IP 透传』保持『关闭（保持原始 TCP 字节流）』」与「TCP 转发本身不替业务增加应用层加密或账号登录；SSH 等服务原有的加密仍按自身协议工作」<https://wangyunchuan.com/docs/tcp-service/>、<https://wangyunchuan.com/pricing/>。判定：这**只否认「增加加密」，没有否认「终止 TLS」**；同一厂商另有上传证书+私钥的 HTTPS 产品 <https://wangyunchuan.com/docs/custom-domain-https/>，说明它能在服务端终止 TLS——两句并不冲突。frp 的「Provides pure TCP port mapping」<https://gofrp.org/en/docs/concepts/> 是唯一的机制级表述，但仍须实测。
- 统一证伪协议（一次写好、逐候选复用）：先关掉会改字节流的厂商侧功能（网云穿「真实访客 IP 透传 / PROXY v2」<https://wangyunchuan.com/docs/tcp-service/>、<https://wangyunchuan.com/docs/tcp-proxy-v2/>；SakuraFrp「访问认证」/「真实 IP」<https://doc.natfrp.com/bestpractice/frpc-auth.html>、<https://doc.natfrp.com/bestpractice/realip.html>；神卓「网页安全验证」/IP 黑白名单 <https://www.shenzhuohl.com/chuantou.html>），再执行 `openssl s_client -connect <mapped-host>:<port> -servername <name> | openssl x509 -noout -fingerprint -sha256`，与同一台电脑**局域网直连**读出的叶证书 SHA-256（配对时现算、与 hostname 无关，`pairingTls.ts`、`tlsPin.ts`）逐字节比对；一致 ⇒ 那一刻保住了 pin，不一致 ⇒ TLS 被终止、这条路作废。
- **必须逐候选、逐会话运行**；即使通过也只记「某时某地观察到」，**永不写成架构保证**（§5.5.3 的同一条纪律）。

#### 5.6.5 排序建议

判定：只调整**验证优先级**，不改 §5.5.4 原文。

1. **轻量服务器+frp（基线）**：唯一有机制级厂商文本「pure TCP port mapping」<https://gofrp.org/en/docs/concepts/>；40–45 元/月 <https://cloud.tencent.com/document/product/1207/73452>；代价是境内备案不确定 + 长期运维（§5）。
2. **家宽公网 IPv4+DDNS（基线）**：信任最好（无中间人、层 3/4 直转）、¥0（判定：宽带已付，域名约 ￥10 首年 <https://cloud.tencent.com/product/lighthouse>）；CGNAT 家庭直接不可用、运营商/桥接依赖。
3. **花生壳**：最成熟、Windows 客户端、厂商自检就是裸 TCP 拨号 <https://hsk.oray.com/doc/cli-setup.md>；但耐用地址要付费 + 固定端口加购，体验版仅 1 Mbps <https://hsk.oray.com/price/>。
4. **cpolar / natapp**：成熟、便宜的保留 TCP / 固定端口（cpolar Pro ￥149/年 <https://www.cpolar.com/pricing>；natapp VIP-1 ￥9/月 <https://natapp.cn/tunnel/buy>）；免费档随机且会变，natapp 官方 DSH 配方走 Web 隧道+auth 插件、对我们不可用 <https://natapp.cn/article/dsh>。
5. **网云穿**：厂商措辞最接近（「保持原始 TCP 字节流」<https://wangyunchuan.com/docs/tcp-service/>），但付费且价格页 JS 未取到 <https://wangyunchuan.com/pricing/>。
6. **神卓互联**：体验版流量不限、1 Mbps <https://www.shenzhuohl.com/price/index.html>，但动态端口 + 账号实名强制 <https://www.shenzhuohl.com/ArticleAction?num=16974406503372133&up=4>。
7. **SakuraFrp**：frp 节点转售、最便宜付费档与真免费档 <https://www.natfrp.com/>，但实名 ￥1 <https://doc.natfrp.com/faq/realname.html>、节点地域与端口稳定性未核实。
8. **蒲公英**：不可用——SD-WAN overlay，每台设备都要装客户端且无鸿蒙客户端 <https://pgy.oray.com/download/>。

#### 5.6.6 对 §5.5 / §5.5.5 的重新定位

- 判定：§5.5.3「没有任何一家写不终止 TLS」：对 UU / 向日葵 / 花生壳**仍为真**；现在它必须改写成**逐厂商**判断，并针对新候选重新核对——网云穿补了「保持原始 TCP 字节流 / 不替业务增加加密」的部分措辞（§5.6.4），但仍不构成「不终止 TLS」的承诺。
- §5.5.4 / §5.5「花生壳是唯一还有戏的一条」：必须**改靶**——花生壳不再是唯一，它是 7+ 家国内候选之一，且按每 Mbps 价格不是最便宜的（判定，价格依据见 §5.6.5）。这里只加指针，**不删改原文**。
- §5.5.4 第 2 条「先测花生壳」的**派发顺序**：只有本节证据支持时才被 §5.6.5 的排序取代——判定：frp 有机制级文本、花生壳免费档 1 Mbps 且无保留，**支持**后移；这是排序变更的判定，不是对原文的修订。
- §5.5.4 第 3 条与 §8.3 的分界不变（判定）：本节候选全部落在「厂商当中继 / 用户自建」那一侧；已登记的 `cloudflare`（`accessMode.ts:201`、`:222`）同类，§8.3 的「外网零配置必然要有人当中继」没有被动摇。

#### 5.6.7 未核实清单

- **全候选 TLS 透传**：逐候选、逐会话跑 §5.6.4 的 openssl 指纹比对（先关厂商侧认证/真实 IP）。
- **全候选 TCP 闲置超时 / HTTP/2 是否延伸到 TCP**：保持安静连接 2 h 后探活 + h2 客户端过隧道；cpolar / natapp 的 h2 表述只覆盖 HTTP 隧道。
- **花生壳**：体验版 TCP 地址形态、重启后端口是否变、域名是否存活、实名是否必需、个人档价格、并发 5 的含义——建一条免费映射、重启 Windows 客户端后重读控制台；浏览器打开价格页个人 tab <https://hsk.oray.com/price/>。
- **蒲公英**：个人档免费额度、安卓客户端在我们鸿蒙平板能否装——浏览器打开价格页个人 tab <https://pgy.oray.com/price/>；真机侧载（本项目无设备）。
- **cpolar**：免费并发上限与真实流量政策、端口变化节奏（24 h vs 每次重启）、实名、cpolar.cn 与 cpolar.com 关系——注册后看 dashboard 计数器；每 6 h 采样地址 48 h；`curl -I https://www.cpolar.cn`。
- **natapp**：每账号免费隧道数、端口强制更换节奏、实名级别、付费固定端口重启后是否保留——注册后打开购买隧道计数；每小时采样 48 h；重启 `natapp.exe` 两次对比。
- **神卓**：体验版是否真能建 TCP 通道、「动态分配」vs「映射保留」——注册体验版建 TCP 映射；重启 Windows 客户端两次对比地址。
- **网云穿**：具体报价/带宽/流量/并发、实名要求、PROXY v2 关后字节是否真一致、TCP 地址重启后是否固定、TLS-first 客户端是否被 403 拦——控制台购买页截图报价；openssl 比对（先关后开 PROXY v2）；重启隧道两次对比；openssl 直连看握手。
- **SakuraFrp**：免费节点境内/境外、端口稳定性、实名 ￥1 支付路径——节点列表地域标签 + `nslookup`/`traceroute`；重启隧道两次对比；注册流程看扣费。
- **基线 A**：香港节点 CNY 报价、40 vs 45 元矛盾、裸 IP + 非标端口 TCP 是否被未备案系统阻断、阿里云 IP 是否固定、境外延迟丢包、frp h2 + >10 min 闲置——购买页截图；重取两页 <https://cloud.tencent.com/document/product/1207/73452>；开境内实例拨非标端口并问工单；`ping -n 200` + `tracert`；h2 客户端闲置 10–15 min。
- **基线 B**：运营商是否仍给公网 IPv4 / 是否需桥接 / 是否动态、80/443 是否封禁、是否 CGNAT、路由器是否自带 DDNS、DDNS 默认 TTL、家宽 + 域名 DDNS 是否需备案——打 10000/10010/10086 记工单号；异网热点 `Test-NetConnection`；对比路由器 WAN IP 与 <https://ipinfo.io/ip>；登录路由器看 DDNS 页；`dig` 两个解析器；问管局/备案工单。
- **研究方法限制**（判定）：本轮**没有可用的 shell / Bing 搜索**（`web_search` 返回 HTTP 401，`cn.bing.com` 中文查询只返回无关结果），证据全部来自直接抓取厂商 URL；花生壳个人档、蒲公英个人档、网云穿报价页均为 **JS 渲染、未取到文本**，已逐项登记；帮助中心文章只取到导航壳。

**本节不改变默认**（仍 `lan`，`accessMode.ts:324`）、不新增方式（`types.ts:27-33` 的六个 mode 不变）、不改代码、不改 UI 文案；`uu`/`manual` 已能接受用户粘贴的 `host:port`（`normalizeUuEntry` 定义在 `urls.ts:288-307`、调用点在 `urls.ts:367`；`manual` 要求 scheme 的守卫是 `accessMode.ts:370`（`checkManualUrl` 在 `:368`，校验入口 `:409`）），所以候选是否「可用」是**运维与信任问题**，不是代码问题。

### 5.7 用户裁定与 Tailscale 收口（2026-11-29，判定记录）

> 本节只追加判定与指针，不改 §5.5 / §5.6 / §5.8 原文。标注沿用 §5.6 口径：**厂商文档（镜像）** / **我们的测量** / **判定** / **推断** / **未核实**。

**1. 用户裁定（2026-11-29，逐字）**：「我接受通过第三方中继服务器（比如 Tailscale）来接收。只是你说鸿蒙上用不了 Tailscale，所以我才想找类似的方法。」
⇒ **判定**：此前「不能把『能不能连上』交给别人的服务器」这条约束自 2026-11-29 起**解除**；§8.3「外网零配置必然要有人当中继」不再是**被拒的前提**，而是**被接受的成本**（§8.3 原文不动，本节不重新辩论这笔交易）。

**2. Tailscale 的诚实结论（JOB 1，收口）**

*平台能力（厂商文档·镜像）*：第三方、非系统、开发者签名的 HAP **能**通过 `VpnExtensionAbility` + `vpnExtension.createVpnConnection()` 建系统级 VPN；`ohos.permission.MANAGE_VPN` 只挂在三个 always-on / 授权状态的系统 API 上（均标 `@systemapi`），**不在** `createVpnConnection` 上。原始 OpenHarmony SDK 类型声明（逐字取自 `docs/RESEARCH-C-tailscale-harmony.md` §7.1）：
- <https://raw.githubusercontent.com/openharmony/interface_sdk-js/master/api/@ohos.app.ability.VpnExtensionAbility.d.ts>
- <https://raw.githubusercontent.com/openharmony/interface_sdk-js/master/api/@ohos.net.vpnExtension.d.ts>

标注：**厂商文档（镜像）**，不是我们的真机结论。

*今天这台机器的实测（我们的测量）*：鸿蒙容器内的安卓版 Tailscale 没有 `100.64.0.0/10` 路由；原生 shell `ping 100.86.162.84` = 100% 丢包；路由表只有 `vpn-tun` 的 `10.0.0.0/8`、`ancowlan0` 的 `172.17.0.0/24`、`wlan0` 的 `192.168.1.0/24`；系统弹窗原文「鸿蒙应用可能不会使用此连接。」；桌面 `tailscale ping 100.100.158.68` 超时，而 `tailscale status` 显示设备在线。其中「`vpn-tun` 仅 `10.0.0.0/8` / 无 `100.64.0.0/10` / 100% 丢包 / 弹窗 / 桌面超时」已记在 `RESEARCH-C-tailscale-harmony.md` §7.1 声明表；`ancowlan0` / `wlan0` 两行与 `tailscale status` 在线是本批简报对同一轮测量的补记（§7.1 表未收录），来源同为**我们的测量**。
**一行读法（判定）**：控制面在线 ≠ 数据面通；容器 VPN 只覆盖容器内 App，宿主浏览器与我们的 HAP 不走它（§7.4、`REMOTE-ACCESS-OPTIONS.md` §2.4）。

*成本（项目自述 + 判定）*：唯一走得通的路径是侧载非官方客户端（HarmoTail v0.17.4，HAP 37.3 MB，Beta；仅见 HAP 侧载，AppGallery 上架状态为「未见」而非「确认不上架」）+ 平板开发者模式 + 无线调试 + 首次连接手动过系统 VPN 信任弹窗；后台存活与对我们 HAP 的覆盖均**未核实**（§7.3 / §7.4 / §7.5）。
⇒ **判定**：Tailscale **不再是产品目标**；只在文档里保留为「高级 / 需侧载」路径（§8.5 的 `tailscale` 行口径不变）。

**3. 目标改写（判定）**：外网访问 = 平板**不装任何东西**，拨一条由裸 TCP 隧道生成的公网 `host:port`（§5.6 候选族）。唯一决定性判据 = 隧道是否**逐字节透传 TLS**（我们的叶证书 SHA-256 pin 是否仍匹配）；证伪协议用 §5.6.4，逐候选、逐会话执行，通过也只记「观察到」，不写成架构保证。

**4. 本批两处代码改动（指向模块，不复制字面文案）**
- (a) `mod-plugin-relay-entry`：改 `packages/dsh-dots/src/remote/accessMode.ts` 的 `uu` 档元数据，把 UU 专属文案改写为「第三方隧道 / 公网地址」的厂商中立路径，撤回 §5.5.5 已证伪的 UU 专属断言；mode id `uu` 与 `manualUrl` 存储槽不变（不迁移、不加字段、不加按钮）。
- (b) `mod-app-pin-diagnostic`：改平板的 `apps/arkui-schedule/entry/src/main/ets/model/remotePinnedClient.ts` 中 `PIN_REFUSAL_WORDING` 的 `E_PIN_MISMATCH` / `E_TRANSPORT_FAILURE` / `E_PIN_REJECTED` 三条，点出可能原因（中继改写 TLS / 需重新配对 / 地址或端口错 / 服务没启动），保留「未发送任何凭证」句；区分仍由既有拒绝码承载，**不改代码路径**。
- 精确文案在这两个文件里，**不在本节复述为最终产品文案**；两处改动**未装机 / unverified**，除非真机 pass 留档。

**5. 不改变的东西（判定）**：默认档仍是 `lan`（`accessMode.ts:324`）；`types.ts` 形状不变；不加手动同步 / 导出按钮；不新增 mode；不新增依赖。

**6. 交叉指针**：§5.6（候选表）、§5.6.4（TLS 证伪协议）、§5.8（别人的 DSH 在鸿蒙上怎么联网，源码级速记）。

### 5.8 别人的 DSH 在鸿蒙上怎么联网（2026-11-29 源码级速记）

> 只读补记，不改任何代码 / 文案 / 默认值。抓取日 2026-11-29，上游仓库 `liguobao/ds-harness-remote` HEAD（`d79fc4e…`）；源码经 GitHub API tree + `raw.githubusercontent.com` 读取，副本留在本仓 `.tmp/src-*`，抓取输出 `.tmp/gates-job3-*.out`。下文「厂商称」= README / 项目文档原句，「源码」= 文件与行号可核对，「推断」= 本次判断；未看到的写「未确认」。

**一句话判定：`ds-harness-remote` 的鸿蒙客户端是进程内联网（ArkTS + ArkWeb WebRTC / WSS），不是系统 VPN。** 定案证据：`apps/harmony/entry/src/main/module.json5` 的 `requestPermissions` 只有 `INTERNET` / `GET_NETWORK_INFO` / `KEEP_BACKGROUND_RUNNING` / `MICROPHONE`（`:22`、`:28`），全文没有 `extensionAbilities`、没有 `VpnExtensionAbility` / `vpn` 字段，`:52` 只有 `backgroundModes: ["dataTransfer"]`——源码级排除系统 VPN；厂商文档 <https://raw.githubusercontent.com/liguobao/ds-harness-remote/HEAD/docs/harmony-client.md> 写明：「源码位于 [`apps/harmony/`](../apps/harmony/)，面向 HarmonyOS 7.0（API 26）及以上设备，使用 ArkTS / ArkUI。WebRTC 数据通道由本地 ArkWeb 页面承载；身份、Noise 握手和 RPC 在 ArkTS 层处理。」源码在仓库内（`apps/harmony/entry/src/main/ets/net/{RelayTransport,RemoteGateway,SecureTransport}.ets`、`services/{RtcBridge,NetworkMonitor,KeepAlive}.ets`、`crypto/NoiseIk.ets`），不是只有 Releases 里的预编译 HAP——**网络层可读、可逐行核对**。厂商称客户端矩阵 HarmonyOS = "Native app / Supported"，下载走 Releases（README `## Supported clients`）；Releases 资产名/扩展名因 GitHub API 当日 403 限流**未确认**。

**可抄的运维参数**（「抄」= 供我们自己实现中继时参考的数值，本节不构成路线建议）：

| 机制 | 他们怎么做 | 具体常量 | 出处 | 来源 |
| --- | --- | --- | --- | --- |
| 心跳 / 判死 | 服务端定时 ping，冻结合法回不了 pong 就断开 | 服务端 **25 s** 一跳、**75 s** 判死（源码注释原文：「服务端 25 秒一跳心跳，冻结状态下回不了 pong，服务端 75 秒判死直接断开」） | `apps/harmony/entry/src/main/ets/services/KeepAlive.ets:10`（<https://raw.githubusercontent.com/liguobao/ds-harness-remote/HEAD/apps/harmony/entry/src/main/ets/services/KeepAlive.ets>） | 源码注释（厂商自述服务端行为） |
| 后台保活 | 连上 Host 时申请鸿蒙长时任务，配 WantAgent；清单里声明权限 + `dataTransfer` 后台模式 | `ohos.permission.KEEP_BACKGROUND_RUNNING`；`backgroundModes: ["dataTransfer"]` | `module.json5:28,52`；`KeepAlive.ets:7,57-58` | 源码 |
| 控制 WebSocket 重连 | 每次关闭都先抽一次 **full jitter**（含第一次），避免紧循环；默认窗口 0–30 s | **0–30 s**，full jitter；首次延迟 / 倍数 / 上限数值未公开 | `docs/network.md` §8「full jitter 重连（默认 0–30 秒）」；`packages/plugin/src/server-connection.ts:276-279` 注释「Every close, including the first, waits a full-jitter draw …」 | 厂商文档 + 源码注释 |
| 数据面控制恢复 | WebRTC / Relay 的控制面恢复循环另有独立窗口 | **0–15 s**；退避倍数未确认 | `docs/network.md` §8「WebRTC/Relay 控制恢复循环为 0–15 秒」 | 厂商文档 |
| WebRTC 建链三超时 | RelayTransport 的握手 / ICE 取配置 / 信令 / 连接分开限时 | `handshakeTimeoutMs = 60000`、`iceFetchTimeoutMs = 2500`、`webrtcSignalTimeoutMs = 16000`、`webrtcConnectTimeoutMs = 12000`（ms） | `apps/harmony/entry/src/main/ets/net/RelayTransport.ets:30,41,46,48` | 源码 |
| 协商超时（Host 侧） | 默认 / 下限 / 上限，另有无 ICE 时的快速失败 | `12_000 / 2_000 / 60_000` ms；空 ICE **4_000** ms | `packages/plugin/src/server-connection.ts:105-107`；`packages/webrtc/src/adaptive-transport.ts:179,1005` | 源码 |
| 握手 / 协商兜底 | 客户端握手默认与 relay 协商兜底 | `handshakeTimeoutMs ?? 15_000`；`negotiateTimeoutMs ?? 8_000` | `packages/webrtc/src/adaptive-transport.ts:179,536` | 源码 |
| 带内升级并行窗口 | 初始目录/历史读取与升级协商有界并行，超时即回落中继 | Wi-Fi / 有线 **450 ms**、蜂窝 **250 ms** | `docs/harmony-client.md`「Wi-Fi/有线最多等待 450 ms、蜂窝最多 250 ms 后回落中继」 | 厂商文档 |
| 跨腿乱序 / 重放边界 | 升级帧带 `DSHU` + 8 字节大端序号（与 Noise 计数器同空间），有界重排后激活；旧腿按水位 / 兜底 drain；掉线不重放未知 mutation | **256 帧 / 4 MiB / 5 s** 空洞超时，旧腿 **3 s** drain | `docs/harmony-client.md`；`docs/network.md` §8「不会自动重放结果未知的 Harness mutation」 | 厂商文档 |
| 网络切换 / NAT rebinding | 用 `@kit.NetworkKit` 的 `connection.createNetConnection()` 注册 `onAvailable` / `onLost` / `onTypeChange`，并用 `getDefaultNet()` 判默认网络类型；断链后重建 transport + Noise，不原地迁移 | 无数值常量 | `apps/harmony/entry/src/main/ets/services/NetworkMonitor.ets:30-34,94,135,150,163`；`docs/network.md` §8 | 源码 + 厂商文档（是否做 UDP rebinding 后原地续接：**未确认**） |
| `agentdeck` | README 只写「zero tunnel/VPN setup」和 `XChaCha20-Poly1305` 中继密文，未给 keepalive / 退避 / 序号常量；手机只有 iPhone / Android | 未确认 | <https://raw.githubusercontent.com/mantou132/dsh-plugin-agentdeck/HEAD/README.md> | 厂商 README；**未见任何 HarmonyOS 客户端** |

**LAN-only / 能否照抄 / 建设量级**：按本批新范围不展开（Lead 已改判第三方中继可接受）；只保留上面可见的运维参数与 VPN 判定，不对我们是否采用给出结论。

**未确认清单**：① 退避倍数、初始延迟、最大次数（只公开窗口 0–30 s / 0–15 s）；② 鸿蒙侧客户端自身的 ping 发帧周期（25/75 s 是源码注释记述的服务端行为）；③ NAT rebinding 后能否仅换 IP:port 续用同一 Noise 通道；④ 代理 / TLS inspection / 双卡切换的实测；⑤ Releases 资产清单（API 403 限流）；⑥ agentdeck 的具体心跳、重连与序号机制，以及是否存在未公布的鸿蒙端；⑦ 上述任一参数在我们平板上的真机有效性（本项目无设备，均 `unverified`）。

### 5.9 中继作为一等路径：自带 frpc 还是粘厂商 host:port（2026-11-29 设计与 go/no-go）

> 只追加，不改 §5.5–§5.8 与 `## 6` 原文；本批 NO CODE。标注沿用：**厂商称 / 我们的测量 / 判定 / 推断 / 未核实**。测量全部落 `.tmp/gates-job4-*.out`（均 >0 B），经 `tools/redact.mjs` 处理；未打印令牌或 cookie、未对外暴露 `https://192.168.1.5:44996`、未安装中继客户端、未注册任何账号。

**一句话（判定）**：本批把「厂商 TCP 隧道 → 一次性粘 `host:port`」定为一等路径（零改码：§5.6:312 的 `uu`/`manual` 槽已能收 `host:port`）；「插件自带 frpc 客户端」判 **NO-GO 作为默认路径**，只在「用户已有自己的 VPS / 兼容中继」时留作高级选项；两条路都省不掉「有人跑中继」（§8.3:438）。

#### 5.9.1 Q1：自带 frpc，可接受吗？——判定 NO-GO（默认路径）

**打包（我们的测量 + 源码）**：
- `packages/dsh-dots/scripts/build.mjs:2-3,44-52` 只做两件事：`tsc` 编 `src/`→`dist/`、写 `dist/client.js`（把 loader id 改成 `package.json.name`），**没有 copy / 下载二进制的步骤**。`dist` 是交付物且提交进仓库（`:3`）；实测 `dist` = 80 文件 / 1,299,412 B，`git ls-files` 同为 80，全仓 `.exe/.dll/.so` 跟踪数 = 0（`.tmp/gates-job4-summary.out`）。塞 15–20 MB Windows 二进制 = 构建加 copy 步骤 + 每次升级多出 15–20 MB 二进制 diff（现有 dist 的 11–15 倍）。
- `packages/dsh-dots/package.json:14-21` 的 `files` 白名单含 `dist` ⇒ 放进去就进发布包；`:24-26` 只有 `build` 脚本、**无 `bin` 字段** ⇒ 没有 PATH shim，只能按相对 dist 的绝对路径 spawn；`:27-36` 无 install 钩子。
- 本机安装是 `C:\Users\GWL\.dsh\profiles\desktop\package.json:22` 的 `link:` 直连工作区，今天没有「发布→安装」环节；一旦改成正常 npm 安装，15–20 MB 包体、下载失败、版本错位全变成升级路径的新故障面。
- AV / SmartScreen（推断，未在本机实证）：社区插件的未签名 .exe 首跑会触发「未知发布者」，Defender 可能隔离；仓内无证书、无签名脚本 ⇒ 每次升级重演。**未核实**：本机实际拦截率与用户是否放行。

**已有 spawn 先例（判定：机制可复用，不等于该复用）**：`src/engine/git.ts:2,12` 明示「只用 `node:child_process.execFile('git', ...)`，不拼 shell」；`:953-967` 用 `execFile('git', fullArgs, { windowsHide:true, timeout, killSignal:'SIGTERM' })`，ENOENT → typed `E_GIT`「找不到 git…加入 PATH」。node 解释器解析在 `src/engine/nodePath.ts:5-13`（override → PATH → Electron `ELECTRON_RUN_AS_NODE=1`），`:108-109` 用 `spawnSync(candidate.path, ['-e', script])` 有界探针，失败是 typed `E_ASKPASS_NODE_MISSING`（`:20-25`）。临时脚本目录 `src/engine/askpassTemp.ts:4-8` 用 `%TEMP%\dsh-gcs-askpass-*`，`dispose()` 只删自己那份，崩溃/强退留孤儿（本机实测已累积 26 个，`:6-7`）。⇒ spawn / 定位 / typed 失败都有现成范式，但**长驻子进程**没有先例（git 是一次性有界调用）。

**Windows 生命周期（判定 + 设计，非代码）**：
- 起停：插件激活时随 `ctx.effect` 起，`src/index.ts:205-222` 已有两个 dispose effect（`void service.dispose()` / `void remoteModule.service.dispose()`）；frpc 须挂同一卸载 effect，先发终止信号再关句柄。`src/remote/service.ts:1480-1495` 的三步语义（先置 `disposed`、在飞 `start()` 醒来自检关句柄、幂等）可直接照搬。
- DSH 退出 / 崩溃：被强杀时 dispose **不执行**（askpassTemp.ts:6-7 已有证据），必须像 `:10-17` 做启动扫尾：`%TEMP%\dsh-gcs-relay-*` 标记 + 1 小时年龄阈值，先按 PID / 端口判活，避免误杀用户其它隧道进程。
- 重启 / 退避：仓内只有 git 的 8 s / 20 s / 120 s 预算（`git.ts:37-38`）；建议 1–30 s full jitter + 连续失败上限（§5.8:358 的 0–30 s 是**别人的**参数，只作参照）。
- 地址发现：frpc 把动态端口回报插件的路径**未核实**（v0.72.0 有 windows 包，§5.6:245，但 API / stdout 格式本次未取）；bore 随机端口（`bore` README：port "assigned randomly"）也要解析 stdout。⇒「插件自动发现并写实例记录」这一半是**推断**，不是可用实现。
- 日志：建议 `%TEMP%\dsh-gcs-relay-*` 有界轮转，只记去敏后的地址与 typed 码，绝不写 token（项目理解:45 credentialHygiene）。
- 失败不能静默：复用 `RemoteStatus.lastError: {code,message}|null`（`src/remote/types.ts:247-264`）与「起不来只写 typed lastError、绝不抛，下次激活再试」（`:350`），新增 `E_RELAY_DOWN / E_RELAY_AUTH / E_RELAY_PORT` + 中文下一步（项目理解:43）；隧道死了却仍显示「已连接」是不可接受的。

**「无手动按钮 / 静默」教条（判定：可避免，但有一次性代价）**：`TRANSPORT-PROPOSAL.md:342` 钉死「不加手动同步/导出按钮、不新增 mode、不新增依赖」。一次性填「中继地址 + token」是**配置**不是**操作按钮**，可放进现有设置面板；之后启停 / 重连走 effect + status 行即可静默。**破坏点**：做成「开始中继 / 停止中继 / 重新获取端口」按钮，或每次重连都要重粘地址，就破戒；免费档地址漂移（§5.6:180,209）正是后一种破坏。

**按需下载代替打包（判定：NO-GO，且更差）**：省 15–20 MB git / 包体，但增加四件事：① SHA-256 校验与来源固定（release 资产名漂移，§5.8:348 已有 API 403 先例）；② CN 网络——今天 bore 的 7835 出方向仍需本地 HTTP CONNECT 包装（另一 lane 测量件），首跑下载失败 = 没有隧道；③ 下载来的未签名 .exe 更易被 AV / 策略隔离；④ 1 Mbps 下 15–20 MB 首下载约 2–4 分钟。可靠性低于打包，更低于「粘 host:port」。

#### 5.9.2 Q2：对比（数字均可回查）

**开箱步骤（判定；假设「中继已存在」）**：A 自带 frpc + 用户 VPS = **4 步**（买/租 VPS 并实名 → VPS 部署 frps+token → 插件填地址+token 一次 → 平板首次连一次）；B 厂商隧道 + 粘 `host:port` = **5 步**（注册账号 → 实名 → 装厂商 Windows 客户端 → 建 TCP 隧道拿 host:port → 粘进平板一次）。A 少 1 步只因端口发现自动（但该发现**未核实**）；两者都没消灭「谁跑中继」。bore / Pinggy 可压到 2–3 步（无账号、一条命令），但每次连接随机端口（bore README 厂商称；Pinggy 60 分钟超时，另一 lane 测量），**不可耐用**。

**页面重量（我们的测量：`curl -k`，本地 token 换内存 cookie，全部落 `.tmp/gates-job4-page-*.out`）**：index 44,386 B；2 JS 1,093,870 + 741,528 B；2 CSS 92,252 + 27,312 B；4 个图标/manifest 3,634+3,634+19,258+567 B；CSS 引用的 22 个 woff2（`/assets/fonts/`，全部 HTTP 200）441,872 B；**合计 2,468,313 B = 2.35 MiB**。JS 另有 63 处 `import(`（懒加载块），首屏是否加载**未核实**，不计入。1 Mbps ≈128 KB/s ⇒ 首屏 **18.8 s**（按 125,000 B/s 算 19.8 s）。会话估算（**推断**，不是测量）：5 KB/min（空闲 SSE/WS 心跳）与 30 KB/min（有交互），30 天：

| 档位（次/日 × 分钟） | 5 KB/min | 30 KB/min |
| --- | --- | --- |
| 轻 2×5 | 0.139 GB/月 | 0.147 GB/月 |
| 中 8×20 | 0.575 GB/月 | 0.689 GB/月 |
| 重 20×60 | 1.551 GB/月 | 2.409 GB/月 |

**候选表（厂商称 / 判定 / 未核实分列，URL 见 §5.6 原表）**：

| 候选 | 流量与固定地址（厂商称） | 实名（另一 lane 排名 + 我方复核） | 判定 |
| --- | --- | --- | --- |
| natapp | 1 Mbps / **2 GB月** / 随机且强制换；VIP-1 ￥9/月起固定端口（§5.6:180,216,284） | 手机（我方复核 <https://natapp.cn/article/faq>：「TCP/UDP 隧道仅需手机号实名；Web 需人脸」） | 轻/中可用；重档 30 KB/min 越界 |
| cpolar | 免费 1 Mbps / 随机 TCP / 4 隧道；Pro ￥149/年含「保留2个TCP地址」（我方复核 <https://www.cpolar.com/pricing>）；价格页写「所有套餐…不限制流量」（厂商称） | 注册页有「联系电话」字段，必填与否**未核实**（JS 表单） | 无流量墙；1 Mbps 首屏 ~19 s |
| 花生壳 | 体验版 2 条 / 1 Mbps / **1 GB月**；固定端口为付费加购（§5.6:177,194-196） | 邮箱路径；是否需实名**未核实** | 仅轻/中档 |
| SakuraFrp | 免费 10 Mibps / 2 条 / **5 GiB月**（§5.6:183,237）；端口自选但碰撞 / 换节点强制重建，跨重启固定**未核实** | 邮箱注册；真用要 ￥1 + 证件号 + 支付宝刷脸（§5.6:237） | 流量最宽，身份成本最高 |
| bore.pub | 无账号零注册；端口 "assigned randomly"（我方复核 <https://raw.githubusercontent.com/ekzhang/bore/master/README.md>）；今日实测 `bore.pub:25276`、TLS 指纹 MATCH（另一 lane） | 无 | 零门槛但地址不可耐用 |
| Pinggy | 无 signup；免费 60 分钟超时、重启换端口（另一 lane 测量） | 无 | 演示可用，产品不可用 |
| 神卓 / 网云穿 | 神卓动态端口、体验版流量不限（§5.6:223）；网云穿无免费 TCP、端口平台分配且固定性**未核实**（§5.6:230,232） | 神卓身份证强制（§5.6:223）；网云穿**未核实** | 不推荐 |
| 自建 frp/VPS | 公网 IP 随实例固定，腾讯云 40–45 元/月或 459 元/年（§5.6:184,244-246） | 境内云需实名（§5.6:244） | 地址最耐用，运维最重 |

**推荐（判定）**：本批走 B（厂商 TCP 隧道 + 一次性粘 `host:port`），**零改码、零新依赖**（§5.6:312）。首选 natapp TCP VIP-1 ￥9/月（手机实名、固定端口、2 GB/月盖住轻/中档）；交互重或怕流量墙就 cpolar Pro ￥149/年（保留 TCP、厂商称不限流量，但 1–3 Mbps 首屏 19 s 起）。用户做上述 5 步，年成本 ￥108 或 ￥149。最先破的：① 厂商终止 TLS ⇒ 叶证书 pin 不匹配（跑 §5.6.4 逐会话指纹比对）；② 免费档地址漂移 ⇒ 要重粘；③ 1 Mbps 饱和时首屏与 WS 卡顿。

#### 5.9.3 Q3：一句话入档（判定）

「不改路由器 + 平板零安装 + 外网零配置」三者的并集必然推出「有人跑中继」：要么**厂商**——钱为免费档 1–2 GB/月或 ￥9/月至 ￥149/年，身份为手机 / 邮箱 / 身份证 / 人脸，运维为桌面客户端、账号、地址漂移与可用性；要么**用户自己的 VPS**——钱为 40–45 元/月或 459 元/年，身份为境内云实名，运维为 frps 部署、升级、证书与在线率；要么**我们**——钱为带宽 / 服务器 / 境内备案，身份为 OAuth 与设备登记（我们成为身份来源），运维为控制面 + 中继 + TURN 三件套、滥用处置、隐私政策与长期在线承诺（§8.6:470-482 的「数月 + 一项长期服务」）。本批取厂商的付费耐用档；自建 VPS 要求用户部署服务器，自建服务要求我们运营长期服务，两者都不在本批范围。

#### 5.9.4 判定汇总与未核实（本批）

| 问题 | go / no-go | 依据 |
| --- | --- | --- |
| 自带 frpc 作**默认**路径 | **NO-GO** | 15–20 MB 二进制 vs dist 1.30 MB；无 copy 步骤 / 无 `bin`；AV + 升级故障面；仍未消灭中继所有者 |
| 自带 frpc 作**高级可选**（用户已有 VPS / 兼容中继） | 条件 GO | spawn / dispose / typed 失败有先例（git.ts、nodePath.ts、index.ts），但地址发现未核实 |
| 按需下载 frpc | **NO-GO** | 校验 + CN 网络 + AV + 首下载 2–4 min，可靠性低于打包 |
| 厂商 TCP 隧道 + 粘 `host:port` | **GO**（一等路径） | 零改码 / 零新依赖，§5.6:312；付费耐用档年成本 ￥108–149 |
| bore / Pinggy 零账号档 | 不做产品路径 | 无账号但端口每次变，无法「一次粘好」 |

**未核实清单（判定）**：① frpc 动态端口回报的 API / stdout 格式；② 未签名 .exe 在本机 SmartScreen / Defender 的实际拦截率；③ cpolar 联系电话字段是否必填、是否需实名（JS 表单）；④ 花生壳个人档实名是否必需；⑤ SakuraFrp 端口跨重启是否固定、免费节点地域；⑥ 网云穿实名与报价；⑦ bore / Pinggy 的流量上限无合同文本；⑧ JS 的 63 处动态 `import(` 是否首屏加载；⑨ 5 / 30 KB/min 是估算而非测量；⑩ 逐厂商 TLS 指纹（§5.6.4，每条隧道、每次会话都要跑）；⑪ 平板真机（本项目无设备，全部 `unverified`）。

**测量留痕（我们的测量）**：`.tmp/gates-job4-page-index.out`（无令牌 401 页 929 B；本地换票后 index 44,386 B）、`gates-job4-page-assets.out`（8 个直引资源 1,982,055 B）、`gates-job4-page-fonts-correct.out`（22 字体 441,872 B，全 200）、`gates-job4-page-weight.out`（首屏时长与月度场景）、`gates-job4-summary.out`（dist / git / profile 证据）。首轮 `gates-job4-page-fonts.out` 的 22 个 0 B 是路径写错（`/fonts/` 而非 `/assets/fonts/`）的留痕，**不作为证据**。

## 6 需要用户裁定

1. 默认档位是否就定 **`lan`（零配置、仅家里）**，把 IPv6 放到「高级选项」并注明要改路由器？
2. `tailscale` 这一档要不要**现在**投入做成"一键加入"（需要解决平板侧客户端的分发，否则仍然要侧载）？
3. 公网访问这件事，用户愿意接受"**要装客户端**"还是"**要改路由器**"？二者必选其一，没有第三个零成本选项。
4. 自建中继：明确不做，还是留作将来选项？
5. 外网访问要不要接受「**第三方中继**」这一档？——同类插件的做法与两条路的建设成本见 §8（`ds-harness-remote` 与 `agentdeck` 是两家真做到**外网**零配置的：前者要账号 + 项目自建服务端；后者的厂商中继 README 未写要账号，见 §8.3 / §8.4）。

## 7 我们**没有**改什么（避免误读）

- 默认接入方式**仍是 `lan`**（`accessMode.ts:324`）。
- 三种方式的 `label` / `description` / `requires` / `steps` **一字未动**。
- 没有新增或删除任何方式，没有新增 UI 控件。
- 本文只是把"哪一档适合谁"写成可核对的事实，供用户拍板。
- §8（2026-11-28 增补）是对**外部四个同类插件**的只读对照：**对外**只引用它们的 README 原句与 GitHub API 数字，**对内**引用源码时附 `path:line`；成本、代价与可达性一类判断是**判定/估算**，不冒充 README 事实。本节不改本项目的任何代码、文案与默认值。

## 8 同类 DSH 远程插件是怎么做到「零配置」的（2026-11-28 核对；**只读对照，不构成切换建议**）

> 本节是外部事实 + 代价对照，不是路线变更：默认接入方式仍是 `lan`（`packages/dsh-dots/src/remote/accessMode.ts:324`），本节没有改任何代码、文案或开关。
>
> **核对方法（重要，决定这些结论能被信到什么程度）**：只读四个仓库 `HEAD` 的 `README.md`（2026-11-28 抓取，原文与所在小节随文给出 URL）；星数 / fork / 建仓日取自 GitHub API 同一时点。**README 没写的，本文不写成事实**；凡属推断，句中标「（推断）」。四个项目都是社区第三方，不是 DeepSeek 官方产品（`ds-harness-remote` 与 `dsh-plugin-agentdeck` 的 README 各自写明了这一点）。

### 8.1 一句话画像

| 项目 | ★ / fork（2026-11-28 读） | 主机要公网入口 | **外网**零配置靠谁 | README 口径的加密 | 客户端形态 |
| --- | --- | --- | --- | --- | --- |
| `liguobao/ds-harness-remote` | **3,907** / 281（2026-08-14 建仓） | **不要**（只出站） | **项目自建**控制面 + 中继 + TURN（默认 `https://dsh.r2049.cn`） | `Noise_IK_25519_ChaChaPoly_SHA256` + 设备密钥 pinning | Web / Android 原生 / **HarmonyOS 原生** / iOS（TestFlight beta）/ dsh-TUI / DSH 插件 |
| `mantou132/dsh-plugin-agentdeck` | **0** / 0（**2026-11-27 建仓**，读到本文时 1 天） | 不要（手机 ↔ 本机 `agentdeckd`，经中继转发密文） | **厂商 AgentDeck** 的中继（README 称亦支持自建中继） | `XChaCha20-Poly1305` | iPhone / Android 原生 App（README 未见 Web 端） |
| `winlin926/dsh-carry` | **3** / 0（2026-10-25 建仓） | 不要（同 Wi-Fi 走 WebRTC 直连——**推断**，由 README「公网访问且同处局域网时自动建立 WebRTC 直连」概括；外网**自备**隧道） | **不自带**：Cloudflare Tunnel / Tailscale / Caddy VPS / SakuraFrp | **明确不提供**（「本插件不提供节点之上的端到端加密」，节点运营者可能看到内容） | 手机**浏览器**（无 App） |
| `xgone/dsh-remote` | **48** / 15（2026-08-16 建仓） | 不要（本机回环 + 反代/隧道） | **不自带**：nginx / `ssh -R` / Tailscale / frp / Cloudflare Tunnel | README **未主张端到端加密**（只提「密码使用 scrypt 加密存储」），保护面是登录门禁 + HTTPS 反代 | 手机**浏览器**（可装成 PWA） |

### 8.2 逐条原句（这一节的每句话都能点回去）

> 引用格式：`仓库 + README 小节 + 该节里的逐字原句`。**不写行号**，因为 README 每次改动都会让行号漂移；小节标题 + 原句是可长期核对的锚点（要复核时在该节内全文搜这句即可）。

**`liguobao/ds-harness-remote`**（<https://raw.githubusercontent.com/liguobao/ds-harness-remote/HEAD/README.md>）
- 不要公网端口/IP：`## Features` — "No public listening port or public IP is required on the Harness Host."；`## FAQ` — "The Host only opens outbound connections and never listens on a public port."
- P2P 优先 + 全球多 TURN + 多 Server Relay 兜底：`## Features` — "Prefer P2P connections, use TURN relay nodes worldwide, and fall back to multiple Server Relays when needed."；中文 README（<https://raw.githubusercontent.com/liguobao/ds-harness-remote/HEAD/README.zh.md>）`## 主要特性` 同一句：「优先使用P2P网络，全球多TURN节点中转，极端情况下使用多Server Relay兜底」。路径顺序 `## Network and transport` — "`LAN -> P2P -> TURN -> Relay`"。
- 要账号：`## Quick start` 第 2 步 — "Sign in with Zhihu, GitHub, or Google."
- 客户端矩阵：`## Supported clients` — Android / HarmonyOS 均为 "Native app / Supported"，Web 为 "Browser page / Supported"，iOS 为 "TestFlight beta / Beta"，dsh-TUI 为 "Core device checks passed"（**不是** Supported）。
- 复用 DSH 原生 UI：`## Features` — "DeepSeek Harness Desktop is ready to use after installation, with its native interface and no separate desktop conversation UI."；Web 行 — "reuses the native Harness interface"。
- 默认服务器就是项目的服务端：`## Quick start` — "By default, Remote uses this project's hosted Server at https://dsh.r2049.cn."；自建只能拿到最小服务端，且 `## Quick start` 明言 "TURN requires your own coturn deployment"。

**`mantou132/dsh-plugin-agentdeck`**（<https://raw.githubusercontent.com/mantou132/dsh-plugin-agentdeck/HEAD/README.md>）
- 零配置：标题即 "Zero-config mobile remote control plugin"；`## Zero-Click Setup` — "everything is provisioned automatically in the background on startup"。
- native ACP：正文 — "Control DeepSeek Harness from your **iPhone or Android** over native ACP"。
- 加密：`## Security, Privacy & Uninstall` — "Traffic between your phone and `agentdeckd` is encrypted with `XChaCha20-Poly1305`. The relay only forwards ciphertext envelopes and cannot read prompts, files, or diffs; **self-hosted relays are also supported**."
- 推送 / 零隧道：正文 — "end-to-end encrypted (`XChaCha20-Poly1305`), with push notifications, file & diff viewing, terminal output, and zero tunnel/VPN setup."（推送只在这句里出现过一次，README 未给机制说明。）
- 守护进程 + 扫码：`## Zero-Click Setup` — "Installs `agentdeckd` automatically and enables OS login autostart (`launchd` / `systemd --user` / Windows Task Scheduler)."；"just your **scannable pairing QR code**"。
- 手机 App 的可得性：`## Get the Mobile App` — iOS 链接后注明 "*(not available on the Mainland China App Store; requires a non-China Apple ID)*"；Android 走 Google Play 或 GitHub Releases 的 APK。

**`winlin926/dsh-carry`**（<https://raw.githubusercontent.com/winlin926/dsh-carry/HEAD/README.md>）
- 扫码续接 / 审批 / 预览：正文 — 「扫码配对后即可继续会话、审批工具请求、查看工作区文件或预览 HTML 页面」；`## 📱 手机上能做什么` 表 — 「工具请求正在等待授权」行「直接在宿主同步界面中审查详情并决定是否批准执行。」、预览行「点击工作区文件链接直接下载，或在浏览器中预览 HTML 页面。」
- 首次配对要同一 Wi-Fi：`## 📦 安装与首次连接` — 「**首次配对请确保手机与电脑处于同一 Wi‑Fi。**」
- 外网要自备通道：`## 🌐 离开同一 Wi-Fi 后怎么连？` 表 — Cloudflare Tunnel / Tailscale / Caddy VPS / SakuraFrp（后者标注「国内无 VPS 方案」）。
- **它拒绝当信任锚**：同节安全框 — 「公网中继节点或内网穿透服务会终止 TLS 并转发请求，节点运营者可能看到传输内容。」「本插件不提供节点之上的端到端加密，项目方也不托管任何公共节点。」「请仅使用自己部署或明确信任的公网节点。」

**`xgone/dsh-remote`**（<https://raw.githubusercontent.com/xgone/dsh-remote/HEAD/README.md>）
- 登录 / MFA / 角色 / 文件预览：正文 — 「在 `dsh web` 前增加登录门禁、MFA/TOTP、角色权限和远程文件预览」；`## 功能概览` — 「密码使用 scrypt 加密存储，登录失败限速，首个管理员仅限本机创建。」「默认管理员专用，**可选**启用 `admin` / `user` / `guest` 三级角色。」（RBAC 默认关，配置项 `adminOnly` 默认 `true`。）
- 它本身不提供通道：正文 — 「插件默认只监听本机回环地址；公网访问仍需 HTTPS 反向代理或安全隧道。」；`## 功能概览` — 「远程访问：适配 nginx、SSH 隧道、Tailscale、Frp、Cloudflare Tunnel 等方式」；`## 远程访问` — 「`ssh -R` 隧道、Tailscale、Frp 和 Cloudflare Tunnel 同样适用。」
- 平板侧零安装：`## 安装为应用（PWA）` — Chrome/Edge 菜单「安装应用」、iOS Safari「添加到主屏幕」；但「**用前须知：用 HTTPS 访问。**」——`http://` 的局域网地址装不上。

### 8.3 必须说清的三句

1. **外网也零配置的只有两家**：`ds-harness-remote`（装完登录、选一个在线 Host 即可）与 `agentdeck`（装完扫配对码即可）——两家都是靠**自己的服务端**换来的，但代价不同：前者是**账号（知乎/GitHub/Google）+ 中继 + 全球 TURN**；后者是**厂商 AgentDeck 的中继**（README 未写要账号，且称支持自建中继）。**这正是我们至今拒绝的那笔交易**：把「能不能连上」交给别人的服务器（`agentdeck` 还要把「你是谁」交给厂商的配对登记）。
2. **另外两家没有接这笔交易；它们不是「配置更多」，而是「范围不同」**：`dsh-carry` 在**同一 Wi-Fi 内就是装完扫码即用**（首次配对要求手机与电脑同一 Wi-Fi；README 另称「公网访问且同处局域网时自动建立 WebRTC 直连」），只有**外网**才要用户自备通道（Cloudflare Tunnel / Tailscale / VPS+Caddy / SakuraFrp），而且它把代价逐字写在 README 里：「公网中继节点或内网穿透服务会终止 TLS 并转发请求，节点运营者可能看到传输内容」「本插件不提供节点之上的端到端加密，项目方也不托管任何公共节点」。`dsh-remote` 更彻底：它只做**登录门禁**，通道完全由用户自备（nginx / `ssh -R` / Tailscale / frp / Cloudflare Tunnel），README 第一段就写明「公网访问仍需 HTTPS 反向代理或安全隧道」。
3. **所以真正的分界有两层**：**第一层是范围**——「同一个 Wi-Fi 内零配置」这件事，我们（`lan`）与 `dsh-carry` 都做到了，且都不需要任何第三方；**第二层是信任锚**——一旦离开家里，要么厂商当中继（前两家：`ds-harness-remote` 的代价是账号 + 别人的服务器；`agentdeck` 是厂商中继 + 配对登记，README 未写要账号），要么我们自建中继（§5 已论证等于接手一项长期服务），要么用户自己搭（现状）。**没有人能在不引入第三方中继/服务的条件下做到外网零配置。**

### 8.4 用户代价并排（他们）

| | `ds-harness-remote` | `agentdeck` | `dsh-carry` | `dsh-remote` |
| --- | --- | --- | --- | --- |
| 同一 Wi-Fi 内零配置 | 是（但仍要账号 + 选 Host；README 的路径顺序是 `LAN -> P2P -> …`） | 未说明（README 只主张 zero tunnel/VPN setup；手机 ↔ 本机 `agentdeckd` 具体走哪种路径 README 未写——**推断**会经中继） | **是**（首次配对要求同一 Wi-Fi；README：「公网访问且同处局域网时自动建立 WebRTC 直连」） | **否**（`dsh web` 只绑回环；README 只对「**公网访问**」明说要反代/隧道，同一 Wi-Fi 是否也需要属**推断**） |
| 外网零配置 | **是**（账号 + 项目自建服务端） | **是**（AgentDeck 中继） | 否（自备 Cloudflare Tunnel / Tailscale / VPS / SakuraFrp） | 否（自备 nginx / `ssh -R` / Tailscale / frp / Cloudflare Tunnel） |
| 要账号 | **要**（知乎 / GitHub / Google） | README 未写要账号（中继默认为 AgentDeck 的服务——推断） | **不要**（项目方不托管节点） | **不要**（本机自建账号，仅本机可创建首个管理员） |
| 要额外手机 App | **要**（Android APK / HarmonyOS 原生 / iOS TestFlight） | **要**（App Store / Google Play / APK） | 不要（浏览器） | 不要（浏览器 / PWA） |
| 要侧载 | Android 装 APK；HarmonyOS 从 Releases 取原生包（**推断**：官方市场之外分发 ⇒ 侧载） | Android 可装 APK（Google Play 之外）；iOS 国区 App Store 没有 | 不要 | 不要 |
| 大陆可达性（README 说了什么） | **未声明**。已知：默认服务器是一个 `.cn` 域名（托管地未写明）；安装包在 GitHub Releases；TURN 节点「worldwide」 | **部分明确**：iOS 版「not available on the Mainland China App Store」 | **部分明确**：给了「SakuraFrp｜国内无 VPS 方案」这条境内通道 | **未声明** |
| 信任锚在谁手里 | 项目方（账号 + 中继 + TURN；自建只到最小服务端） | 厂商 AgentDeck（可自建中继） | **用户自己的隧道** + 你自己信的节点 | **用户自己的反代/隧道** + 本机账号库 |
| 出问题找谁 | 项目方 | 厂商 | 你的隧道提供商 | 你自己的部署 |

### 8.5 用户代价并排（我们）

| | `lan` | `ipv6` | `tailscale` | 自建 frp / VPS |
| --- | --- | --- | --- | --- |
| 现在能不能用 | **`ready`**（`accessMode.ts:111`） | `needs-setup`（`:169`） | `needs-setup`（`:137`） | **已被用户明确排除**（`docs/REMOTE-ACCESS-OPTIONS.md:22`） |
| 同一 Wi-Fi 内零配置 | **是** | 否（要公网 v6 + 放行入站） | 否（要装并登录） | 否（要买服务器 + 配 frps） |
| 外网零配置 | **否**（不通外网） | 否（配置门槛如上） | 否（配置门槛如上） | 否（配置门槛如上） |
| 要账号 | 不要 | 不要 | **要**（Tailscale，或自建 Headscale） | 不要 |
| 要额外手机 App | 不要 | 不要 | **要**：平板侧 HarmoTail，**侧载 HAP**（`accessMode.ts:139-143`） | 不要 |
| 要侧载 | 不要 | 不要 | **要** | 不要 |
| 要改路由器 | 不要 | **要**（光猫/路由器放行入站，`:171-175`） | 不要 | 视部署 |
| 大陆可达性 | 不适用（同一 Wi-Fi） | 取决于运营商是否给公网 v6 | 控制面在境外（Tailscale）；本项目未实测平板侧连通性 | 取决于你买的 VPS（境内需备案） |
| 信任锚在谁手里 | **你自己**（指纹 TOFU，`pairingTls.ts:2-11`） | 你自己 | 你自己 + Tailscale 控制面（数据面打洞成功则直连，失败退回 DERP，`TAILCAT-HARMONYOS-SPIKE.md:34`） | **你**（你就是中继运营者） |
| 出问题找谁 | 你家路由器 / 防火墙 | 运营商 + 路由器 | Tailscale + 侧载客户端 | 你自己 |

补充一条容易漏的事实：我们**已经登记**过一条第三方中继——`cloudflare`（`accessMode.ts:201` `needs-setup`，`:222` 写明「quick tunnel 每次重启域名都会变」，`:324` 默认仍是 `lan`，所以它非默认）。它说明「第三方中继」本身不是禁区；**禁区是把它做成默认、并让它成为身份来源**。

### 8.6 两条路各自的建设成本（估算，均未立项）

| 工作项 | A：做成「厂商中转型零配置」（`ds-harness-remote` 那一类） | B：维持「用户自备通道」（现状） |
| --- | --- | --- |
| 服务端 | 控制面 + 中继（WebSocket/密文中继）+ TURN（coturn）三件套，还要谈在线率 | 无 |
| 账号与设备身份 | OAuth（知乎/GitHub/Google 或自建）+ 设备密钥 pinning + 吊销 | 无账号；指纹 TOFU 已有（`pairingTls.ts:2-11`） |
| 端到端加密 | **必须有**，否则中继可读 | 已是端到端 HTTPS + 指纹 TOFU |
| 客户端 | Web + Android + HarmonyOS + iOS（TestFlight 需 Apple 开发者账号）+ TUI | 现有 HAP + WebView 一套 |
| 平板侧 | 我们的原生客户端（或复用现有 App） | 浏览器 / WebView，零安装 |
| 长期成本 | 带宽、在线率、续证、滥用处置、隐私政策、（境内托管则）备案 | 用户自担；我们零 |
| 信任锚 | 我们的服务器（或厂商的） | 用户自己的网络 |
| 交付量级 | 「数月 + 一项长期服务」 | 已在；剩余工作只是文档与自检 |
| 校准点 | 只把 tailcat 的**前台 PoC** 在平板侧跑通（一个平台、一台设备）就要 **5–10 人日**（`TAILCAT-HARMONYOS-SPIKE.md:49`；常驻另计、端到端未验证），而它只是 A 里「让一台设备进网」的最小件 | — |

A 还有第二种实现：**不自建，直接采用现成插件**（`ds-harness-remote` 之类）。代价是：信任锚变成对方、要账号、平板侧还要装它的原生客户端（推断：侧载），而且它的客户端功能与我们平板 App（分段、隐藏、导出、远程控制页）重叠——**要么弃用我们的 App，要么长期维护两套**。这不是「切换通道」，是「换产品」。

### 8.7 本节不推荐切换

一句话：本节只把两条路的代价放在同一张纸上，**不主张换路线**。要不要换，取决于 §6 的问题 1 / 3 / 5 的答案。

### 8.8 看完本节之后：对 §6 裁定项的补充口径

1. 外网访问是否接受「第三方中继」这一档（`ds-harness-remote` / `agentdeck` 那一类）？——**补充 §6 问题 5**。若接受：是**采用现成插件**，还是**我们自建**（= 接受 §8.6 那张 A 表）？
2. 若只在「自备通道」里选：`tailscale` 的平板侧客户端（侧载 HarmoTail）是否写成**一等公民步骤**，还是继续只做 `lan` + `ipv6`？——**补充 §6 问题 2**。
3. `cloudflare` 这条已登记、非默认的第三方中继，是保留 / 提升 / 删除？——**本节新增，§6 未列**。
4. 「自建 frp」是否从「明确排除」改为「保留为高级选项」？若改，要先说清长期运维归谁。——**补充 §6 问题 4**。
