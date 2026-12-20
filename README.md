# Git 日程插件

两个独立安装的插件，按日期读取与平板同步的 Git 日程。插件解析 `timeline/schema.json` 与 `timeline/<日期>/records.json`，支持查看、新建和编辑日程。请使用专用的私有日程仓库和 `main` 分支。

## Codex 日程插件 1.0.3

在本分支的克隆目录中运行以下命令，注册本地插件市场并安装日程插件。

```powershell
codex plugin marketplace add (Get-Location).Path
codex plugin add git-schedule@schedule-local
```

选择「日程」插件并发送「打开日程配置」。Windows 会弹出配置表单。也可以双击 `packages/codex-schedule/Open-Schedule-Settings.cmd`。

## DSH 日程插件 1.0.3

在 DSH 的插件管理中安装本地目录 `packages/dsh-schedule`。重启 DSH 后打开 **设置 → 日程**。

## 配置与使用

安装 Git、Git Credential Manager 及 Node.js 22 或更新版本。填写 Gitee HTTPS 仓库地址和访问令牌，保存后点击「测试连接」。用户名可留空，由 Gitee 查询令牌对应的账号。令牌交给本机 Git Credential Manager，仓库地址保存在本机用户目录的 `.schedule-git.json`。

测试通过后，在会话中说「查看今天的日程」。如果平板已有设置，请使用同一私有日程仓库。发布日程编辑需要用户明确授权。

## 许可证

本分支的 DSH 与 Codex 日程插件按 MIT 许可证发布。参见 [LICENSE](LICENSE)。
