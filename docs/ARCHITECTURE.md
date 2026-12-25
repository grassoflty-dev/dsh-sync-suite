# 当前架构

- 平板以 Home 为入口，SchedulePane 管理日历和日程，HarmonyOS 覆盖层提供手写与 OCR。设置只负责 Git 仓库、日程备份恢复和 AI 汇总服务。
- 平板通过 GitSyncService 和 WebView 内的 isomorphic-git 读写专用工作副本。同步范围由 syncUploadScope 和桥接层同时约束，待处理的本地修改经 outbox 和三本账本处理。
- Codex 插件和 Windows 托盘共用一份日程逻辑。tools/build.mjs 从平板生成解析、写入与日期函数，与 packages/schedule-core 的 Git 和日程逻辑一起构建到 packages/codex-schedule/lib。
- WPF 窗口与 NotifyIcon 在本机运行，通过匿名管道向 read-day.mjs 传日期和空间。它按一次 Git 读取的结果返回日程和目录，不暴露写工具，不监听网络端口。Codex 直接运行 server.mjs，无需打开托盘。
- 插件每次调用在临时裸仓库内读取 main，不检出工作树。写入以远端提交为父节点，只修改当日 records.json。空仓库首次新增会创建 schema.json。普通推送被拒后重新读取，不自动重试或覆盖。
- 用户可见的插件数据限定为日程文字、日期、完成状态、记录标识与版本及是否有媒体。Git 获取的仓库对象可能含仓库中其他文件，请始终使用专用私有仓库。

安装与操作见 [README](../README.md)。
