# 抖动台账

> 只记可证实的事实：一次性抖动、复跑结果、是否留存输出、是否改过超时；原因未证实前不写推断。

| 日期 | 通道 | 套件/命令 | 观察 | 复跑 | 失败用例名 | 超时改动 |
| --- | --- | --- | --- | --- | --- | --- |
| 2026-11-21 Wave B | app | `node --test "apps/arkui-schedule/tools/test/*.test.mjs"` | **2721 tests / 1 fail**（一次） | 14 次全绿（均 2721/2721/0/0） | **未捕获**（当次输出未留存） | 无（唯一显式超时 `tools/test/deviceAccept.test.mjs:465` 保持 60000ms，未改） |
| 2026-11-21 plugin r4 | plugin | `node --test "packages/dsh-dots/test/*.test.mjs"` | **572/568/3 fail/1 skip**（一次） | 3 次全绿（572/571/0/1） | **未捕获** | 无 |
| 2026-11-23 batch 5 | app | `node --test "packages/dsh-dots/test/*.test.mjs" "apps/arkui-schedule/tools/test/*.test.mjs"` | **一次失败**：`exportJson.test.mjs`「确定性：同数据两次导出…逐字节相同」（fail 1 of 3980），留存 `.tmp/gates-planner-b9-batch5-final.out` | 两次全量复跑绿（**3980/3978/0/2**，`.tmp/gates-planner-b9-batch5-rerun1.out` / `.tmp/gates-planner-b9-batch5-rerun2.out`）；该文件单独 3/3 绿 | `exportJson.test.mjs`「确定性：同数据两次导出…逐字节相同」 | 无（**原因未证实，未改任何超时**；本批未触碰 app 树代码） |
| 2026-11-24 b11b 加修轮 | plugin | `node --test test/*.test.mjs`（cwd `packages/dsh-dots`） | **一次失败**：`remote-service.test.mjs` T「start：uu（可用但不需要本机监听）→ E_NO_BIND_ADDRESS」实际拿到 `E_NO_UPSTREAM_IDENTITY`（`test/remote-service.test.mjs:113` 一带）；该次输出**被随后的重试覆盖、未留存**，用例名来自该轮执行者转述 | 该文件单独 **23/23 绿**；本批共 5 次全量，1 次抖动、最后 2 次绿（**969/967/0/2**，`.tmp/gates-p1b-plugin1.out`、`.tmp/gates-p1b-plugin2.out`、`.tmp/gates-designer-freeze-plugin.out`） | `remote-service.test.mjs`「uu（可用但不需要本机监听）」 | 无（**原因未证实**；怀疑与 3 s 上游身份换取预算 `service.ts` 在负载下超时有关，未改任何超时。本批 `src/remote/service.ts` **未改**，属既有代码） |

| 2026-11-30 b24 | plugin | `node --test "test/*.test.mjs"`（cwd `packages/dsh-dots`） | **一次失败**：干净树上该用例拿到 `actual 'ding_haoran'` / `expected 'gitee_FAKE_TOKEN_0123456789'`（两者都是测试文件自己的假值，非真实凭据，见 `.tmp/b24/baseline-plugin.out` 157,188 B，尾块 **1165 / 1162 / 1 fail / 2 skip**） | 之后每次全量全绿：`.tmp/b24/w1-plugin-suite.out` **1171/1169/0/2**、`.tmp/b24/w2-plugin-suite.out` **1173/1171/0/2**、`.tmp/b24/w5-plugin-suite.out` **1180/1178/0/2**、`.tmp/b24/g2-plugin-suite-final.out` **1180/1178/0/2**、`.tmp/b24/w6-plugin-suite.out` **1182/1180/0/2**（comment-only 修正前）、`.tmp/b24/w6b-plugin-suite.out` **1182/1180/0/2**（最终捕获） | `askpass-cmd-shape.test.mjs` 的「第三次调用换父进程且上次已问满两项：从用户名重新开始，绝不沿用 token」 | 无（**environment/timing, unattributed**：只有一次红且已留存、之后全绿，无法把原因归于负载、次序或某次改动中的任何一项；未改任何超时、未为这条红改代码） |

| 2026-12-01 b30 | app | `node --test "apps/arkui-schedule/tools/test/*.test.mjs"` | **一次失败**：`overlayHygiene.test.mjs` OH3「apply 复制途中被 TerminateProcess 也必须靠 manifest 还原」（`overlayHygiene.test.mjs:263`；TerminateProcess 时序型，delay=20ms 的 restore 断言失败），整轮 **3569 tests / 1 fail**，输出留存 `.tmp/b30/app-suite-flake-oh3.out` | 该文件单独 **7/7 绿**；随后全量复跑 **3569/3569/0/0**（`.tmp/b30/app-suite-final.out`）；抖后 `overlay.mjs status` 仍 `applied=false` / `orphans=0`，`git status` 无多余改动 | `overlayHygiene.test.mjs` OH3「apply 复制途中被 TerminateProcess 也必须靠 manifest 还原」 | 无（**未改任何超时**；本批 diff 不含 overlay 工具与 overlay 测试文件，判为既有负载/时序抖动） |

| 2026-12-02 b33 | plugin | `node --test "test/*.test.mjs"`（cwd `packages/dsh-dots`） | **一次失败 2 例**（同一轮，`.tmp/b33/integration/plugin-suite-final.out`，160,798 B，尾块 `fail 2`）：`remote-service.test.mjs:192`「start：缺配对证书 → E_NO_TLS_CERT」实际拿到 `E_NO_UPSTREAM_IDENTITY`；`p0-pairing-listener-truth.test.mjs:283` P0-2 起监听失败 `EADDRNOTAVAIL 192.168.137.1:8797` | 两个文件单独复跑 **31/31 绿**（`.tmp/b33/integration/remote-two-files.out`）；随后全量复跑 **1173/1171/0/2**（`.tmp/b33/integration/plugin-suite-final2.out`，157,198 B，`PLUGIN_SUITE_EXIT=0`）；`192.168.137.1` 在复跑时存在（`Get-NetIPAddress`） | `remote-service.test.mjs`「start：缺配对证书 → E_NO_TLS_CERT」、`p0-pairing-listener-truth.test.mjs`「P0-2：start 真的 bind…」 | 无（**未改任何超时**；本批 diff 只动 `src/sync/bootstrap.ts` 与 `src/index.ts`，两个失败文件都不 import 它们，`dist/remote/**` 在两次构建间逐字节相同；`remote-service.test.mjs` 的 `E_NO_UPSTREAM_IDENTITY` 抖动形状与 2026-11-24 b11b 那行**相同**，属既有代码的负载/时序抖动） |

## 处置

两次抖动形状相同（负载敏感、未捕获、不可复现）；处置 = 强制留存输出（§0 规则 10）+ 本台账；**未证实原因前不改超时**；若复现且有名称，再修用例或重试策略，并在本台账追加一行。
