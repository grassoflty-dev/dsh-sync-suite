# 日程

平板用于编辑日程、手写、OCR 和 AI 汇总。DSH 与 Codex 各有一个可独立安装的插件，支持按日期查看、添加、修改日程和切换完成状态。三端使用同一个**私有日程仓库**的 `main` 分支，代码仓库与日程仓库分开。

## 接入已有日程

1. 在平板「日程 → 设置 → 同步仓库」确认私有 Git 仓库。沿用原应用包名和签名覆盖升级，保留原有数据。不要卸载或清空应用数据。
2. 桌面安装 Git 和 Node.js 22 或更新版。使用系统 Git 凭据管理器完成认证。先在本机确认可读取私有仓库的 `main`，编辑还需要写权限。
3. 在当前用户主目录新建 `.schedule-git.json`，只填仓库地址。也可以在宿主进程环境中设置 `SCHEDULE_GIT_URL`，该变量优先。地址不要含令牌、用户名密码或查询参数。HTTPS 可与平板共用，桌面还接受 SSH 和本机裸仓库路径。

```json
{
  "url": "https://github.com/OWNER/PRIVATE-CALENDAR.git"
}
```

替换示例地址。平板支持 GitHub 和 Gitee 标准 HTTPS 地址。插件远端写入前通过系统 Git 凭据管理器获取该仓库 HTTPS 凭据，向对应平台的仓库 API 验证其为私有。SSH 用户也需要配置同一仓库的 HTTPS 凭据。无法确认时停止写入。本机裸仓库由用户自行管理访问权限。插件不导入平板密钥或旧宿主配置。Git 会读取仓库对象，宿主模型可以看到工具返回的日程文字，请先确认仓库及宿主服务的隐私设置。手写原图不作为工具结果返回。只有主动使用平板 AI 汇总时才需要配置其模型服务，请核对发送的正文和 OCR 文本。

## 分别安装插件

以下命令从本项目根目录的 PowerShell 运行。两个插件均包含所需的 `lib`，可单独安装。旧版配置同步插件须先从宿主所用配置中停用，避免旧进程继续写入原仓库。

### Codex

```powershell
codex plugin marketplace add (Get-Location).Path
codex plugin add git-schedule@schedule-local
codex plugin list
codex mcp list
```

重新打开会话，确认 `git-schedule` 插件与 `schedule` 本地 MCP 服务启用。使用独立分发包时先解压 `codex-schedule.tgz`，在包含 `.agents` 的解压目录执行以上命令。

Windows 用户解压 Codex 日程插件包后，双击 `packages/codex-schedule/Open-Schedule-Settings.cmd` 打开「日程插件设置」。填写 Gitee HTTPS 仓库地址和访问令牌，保存后点「测试连接」。用户名可留空，窗口会从 Gitee 的当前用户接口获取账号。如果令牌只能访问仓库而无法读取账号资料，可以手动填用户名。令牌框留空时沿用已有凭据。

Windows 上的 Codex 和 DSH 日程插件共用此窗口保存的设置。仓库地址保存在 `~/.schedule-git.json`，令牌由 Git Credential Manager 保存。测试会确认日程插件能读取 `main`。两端需以同一个 Windows 用户运行，且宿主设置的 `SCHEDULE_GIT_URL` 会优先于窗口保存的地址。

安装 Codex 日程插件 1.3.0 后，也可以在 Codex 选择「日程」并发送「打开日程配置」，由插件打开本机表单。

### DSH

使用已有 tools 服务的配置。示例采用 web 配置，在插件管理界面添加本地目录 `packages/dsh-schedule`，或执行以下命令后重启相应宿主。

```powershell
dsh plugin --profile web add "link:$((Resolve-Path ./packages/dsh-schedule).Path)"
```

使用独立分发包时链接解压后含 `cordis.patch.yml` 的目录。安装和重启只针对使用此插件的产品宿主。

DSH 日程插件的配置入口在 **设置 → 日程**。在「配置 Git 日程」中输入仓库地址和 Gitee 令牌，点「保存设置」，再点「测试连接」。

## 查看和编辑

手机窄窗从底栏切换视图，中等宽度使用顶栏，宽屏平板使用左侧导航。三个入口保持同一顺序。

- **全部** 显示选中日期的日程。点日期打开月历，点「今天」回到当天。新建时可以改日期，保存后日期固定。
- **未完成** 按日期查看所有未完成的日程。点一条记录查看正文和附件，再点「编辑」修改。
- **时间线** 跨日期查看同一组日程。输入完整名称后，如果已有同名时间线，可直接选择。多条重名时按编号区分。

在「全部」的单日视图点「生成汇总」，仅把开始日为当天的日程文本交给设置中的 AI 服务，跨日展示不会扩大 AI 发送范围，筛选列表不会缩小发送范围。每日汇总单独保存。点「查看全部」后选择「批量整理」，可以勾选待处理日程，开始后会把同一份结果写入所选日程。只整理一条时，可在日程详情点「AI 整理」，检查结果后手动保存。

在「设置 → 数据导入导出」中，导出默认选择今天。备份多天时先检查日期范围。导入前核对预览和待恢复内容，再确认导入。

在「全部」点「范围」，可选择开始日、结束日后点「应用」，也可以直接选「所有日期」。点「单日」返回开始日，点「今天」回到当日。搜索和作者筛选适用于所选范围，列表按天分组，每页最多 60 行，统计按原始事项去重。

新建或编辑日程可设置截止日期。未设置时仅在事项日期出现，设置后每天显示至截止日（含）。这些行共享原始记录，修改、删除和完成状态在各天一致。到期不会自动完成，仍可在「未完成」中找到。时间线按原日期保留一条。同步、备份和恢复只保存原记录，按日期导出时请包含事项开始日。

可以说“查看 2026-12-12 的日程”，确认记录后再说“将这一项标为完成，确认同步到我的私有日程仓库”。工具 `schedule_list` 查询指定日期，`schedule_add` 新增，`schedule_edit` 根据查询返回的 `id` 和 `revision` 修改标题、正文、作者、截止日期或完成状态。编辑不会移动记录日期，也不替换手写媒体。

### 个人空间

点首页标题旁的空间名即可切换、新建或重命名空间。当前选择仅保存在本机。旧事项和时间线归入“默认”，改名保持 ID 不变。新建事项和时间线使用当前空间。在事项的“⋯”里选“移动到空间”，确认后会解除旧时间线的关联，原来的日期范围、完成状态、正文、手写和附件保持不变。

所有空间共用一个私有仓库。空间用于分类，不提供独立的访问权限。按日期导出完整包包含全部空间，分享前请确认范围。请把其他设备和插件也更新到支持空间的版本，旧客户端可能同时显示不同空间的事项或生成混合汇总。

桌面插件通过 `space_list` 查 ID，创建和重命名用 `space_create` 和 `space_rename`。日程与时间线操作传入 `spaceId`，省略只操作默认空间。移动用 `schedule_edit` 并传原 `spaceId`、开始日期、ID、最新修订和目标 `moveToSpaceId`，默认解除旧绑定。所有写入须先获得本次同步授权。

### 鸿蒙手写

在日程编辑页打开手写板，点「保存手写」即可保留原图和可编辑笔迹。标题未填时先回到表单，补填标题后保存日程。需要文字时选「更多」中的「识别文字」，确认预览后才追加正文。再次编辑同一条日程，点「继续手写」即可擦改或加页。旧截图仍保留，可以另加手写页，无法逐笔擦改旧图。

未确认的草稿只保存在本机。正式保存后，预览图、插图和重绘所需的点位、笔刷等数据随日程进入既有私有 Git 同步和备份。请按原始手稿保护仓库和备份。插件编辑会保留这些数据，工具结果不返回原始笔迹。草稿超过 4096 页或 64 MiB 时会提示无法保存，请保留原稿并分开记录。

### 时间线

平板日程页的「时间线」页签不受日历选中日期影响。选择一条时间线可按日期从早到晚查看日程，包括已完成的日程。详情内点「新建」会预选该时间线，可指定日期、输入文字，在鸿蒙上也可手写。普通新增或编辑页也能搜索、选择或创建时间线。旧日程默认不绑定，选择「不关联时间线」只解除关联，保留原日程。

在 DSH 和 Codex 中可以说「列出时间线」「查看旅行时间线中所有日程」或「把这项日程改到旅行时间线」。名称相同时请按 ID 确认。每次向私有仓库写入前需明确授权同步。

- `timeline_list` 列出名称、稳定 ID 与最新修订，`timeline_view` 用 `timelineId` 查看跨日期详情。
- `timeline_create` 接受 `name`，`timeline_rename` 需要 `timelineId`、最新 `revision` 与新名称 `name`。
- `schedule_add`、`schedule_edit` 可传 `timelineId`。编辑时省略即保持原绑定，传空字符串表示解除绑定。

每次查询会重新获取远端版本。每次写入需用户授权同步，生成一次普通提交并推送到日程仓库。另一宿主再次查询、平板完成同步后可见。版本冲突或推送未确认时先重新读取并核对，不自动覆盖或重复新增。未联网时桌面插件不会报告写入成功。

## 数据格式和清理

- [时间线格式](docs/DATA-CONTRACT-v2.md) 使用 `timeline/schema.json` 和 `timeline/YYYY-MM-DD/records.json`。已使用 v2 的平板无需迁移。空仓库首次添加时自动创建 v2 标记。非空且无标记时桌面拒绝写入。
- 若只有旧版 `devices/*/schedules`，先备份并在独立副本运行 `node tools/migrate-v1-to-v2.mjs --repo <副本目录> --dry-run`，核实后用 `--apply` 转换。旧媒体另用 `node tools/migrate-media-v1-to-v2.mjs --help` 查看转换步骤。核对记录、媒体和删除账本，再决定是否发布迁移结果。
- 旧备份格式仅保留导入兼容。正常同步不清理聊天、配置或其他非日程文件。清理前先停用旧写入方，在干净的专用日程仓库运行 `node tools/retire-chat.mjs <目录>` 查看五个目录的总文件数及当前提交号。仅在核对目标和获得授权后追加 `--stage <完整提交号>`。它只在该工作副本暂存删除，不提交、不推送、不清除历史版本。撤销暂存删除前确认文件无人另行修改。
- 当前开发与使用说明以本文、[产品范围](BRIEF.md)、[架构](docs/ARCHITECTURE.md) 和 [运行手册](docs/RUNBOOK.md) 为准。其他批次、评审、交接与旧设计文档仅为历史记录。

## 本地构建与测试

```powershell
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
pnpm test
pnpm validate
Set-Location apps/arkui-schedule
./tools/build-harmony.ps1 -BuildMode release
```

宿主公共逻辑在 `packages/schedule-core`，日期和日程算法直接来自平板源码。修改后运行 `pnpm build` 生成两个独立插件的运行文件。测试使用临时本地仓库，模拟推送并用本地 fetch 校验提交，不访问用户仓库。HarmonyOS 构建需要安装 DevEco Studio。

### Android 调试包

Android 沿用同一份 ArkTS 日程、时间线、Git 同步、AI 汇总和备份代码。新增手写与 OCR 识别只在鸿蒙启用。调试版面向 ARM64 设备，最低 Android 8.0（API 26），目标 API 33。使用 Android 本地调试证书签名，仅供本机测试。系统自动备份已关闭，应用内日程导入导出仍保留。

使用安装了 ArkUI-X SDK 26、Android SDK 33、Build Tools 34 和 JDK 17 的开发环境。切换平台会改写构建配置，请在独立的源码副本中操作，先核对本机 SDK 路径和 ACE 配置。以下命令从副本的 `apps/arkui-schedule` 目录执行。

```powershell
New-Item -ItemType Directory -Force .arkui-x/ios/arkui-x/entry, .arkui-x/ios/arkui-x/entry_test
node tools/set-build-mode.mjs --mode arkui-x
ace build apk --debug
$apk = '.arkui-x/android/app/build/outputs/apk/debug/app-debug.apk'
node tools/verify-hap.mjs --apk $apk
& "$env:ANDROID_HOME/build-tools/34.0.0/apksigner.bat" verify --verbose $apk
& "$env:ANDROID_HOME/build-tools/34.0.0/aapt.exe" dump badging $apk
```

ACE 在编译失败后也可能返回退出码 0。交付前须确认日志含 `APK file built successfully`，并核对产物的签名、版本和平台库。
