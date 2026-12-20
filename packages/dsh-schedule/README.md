# 日程

在本机登录 DSH，打开 **设置 → 插件 → 日程**。在「配置 Git 日程」中填写 Gitee HTTPS 仓库地址和访问令牌，点击 **保存设置**，再点击 **测试连接**。用户名可留空，由 Gitee 识别令牌对应的账号。

令牌通过本机的 Git Credential Manager 保存。仓库地址保存在用户目录的 `.schedule-git.json`。如果 DSH 已设置 `SCHEDULE_GIT_URL`，请先清除冲突的环境变量并重启 DSH。

测试会读取私有日程仓库的 `main` 分支。通过后，在 DSH 会话中说「查看今天的日程」即可使用。
