# 桌面端日程工具

DSH 经 Cordis tools 注册，Codex 经本地 MCP 标准输入输出注册。两者都提供以下操作。

- schedule_list 接受 date，返回当日可见记录。
- schedule_add 接受 date、title，可带 body、author、done。
- schedule_edit 接受 date、id、revision，以及要改变的 title、body、author、done 中的一项或多项。日期固定，修改后需使用新版本。

对记录进行修改前，先确认用户授权同步到已配置的私有 Git 仓库。若写入结果不明确，先重新查询并核对，不要盲目重试。详见 [README](../README.md)。
