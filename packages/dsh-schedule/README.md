# 日程

在本机登录 DSH，打开 **设置 → 日程**。在「配置 Git 日程」中填写 Gitee HTTPS 仓库地址和访问令牌，点击 **保存设置**，再点击 **测试连接**。用户名可留空，由 Gitee 识别令牌对应的账号。

令牌通过本机的 Git Credential Manager 保存。仓库地址保存在用户目录的 `.schedule-git.json`。如果 DSH 已设置 `SCHEDULE_GIT_URL`，请先清除冲突的环境变量并重启 DSH。

测试会读取私有日程仓库的 `main` 分支。通过后，在 DSH 会话中说「查看今天的日程」即可使用。

### 时间线

平板日程页的「时间线」页签不受日历选中日期影响。选择一条时间线可按日期从早到晚查看日程，包括已完成的日程。详情内「新增日程」会预选该时间线，可指定日期、输入文字或手写。普通新增或编辑页也能搜索、选择或创建时间线。旧日程默认不绑定，选择「不关联时间线」只解除关联，保留原日程。

在 DSH 和 Codex 中可以说「列出时间线」「查看旅行时间线中所有日程」或「把这项日程改到旅行时间线」。名称相同时请按 ID 确认。每次向私有仓库写入前需明确授权同步。

- `timeline_list` 列出名称、稳定 ID 与最新修订，`timeline_view` 用 `timelineId` 查看跨日期详情。
- `timeline_create` 接受 `name`，`timeline_rename` 需要 `timelineId`、最新 `revision` 与新名称 `name`。
- `schedule_add`、`schedule_edit` 可传 `timelineId`。编辑时省略即保持原绑定，传空字符串表示解除绑定。
