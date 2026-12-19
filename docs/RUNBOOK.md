# 日程运行手册

安装、迁移与同步见 [项目首页](../README.md)。使用专用私有 Git 仓库，三端对同一条合成记录完成查看、修改和重新读取后，再启用真实日程。

## 构建与签名

在 apps/arkui-schedule 执行 `./tools/build-harmony.ps1 -BuildMode release`。确认 `node tools/overlay.mjs status` 显示 applied=false，产物验收包含 Handwriting 和 OcrBatch。

使用 `./tools/sign-hap.ps1 -Out <新文件路径>` 进行离线签名并验签。优先使用环境变量 SIGN_PASS 和 SIGN_KEY_PASS 或受保护的 signing/pass.txt。不得向日志或提交输出密码。出现“密码无法打开 keystore”时核对本地凭据，不使用 -AllowLegacyV1Key 回退到旧签名材料。

仅在得到设备安装授权后使用原包名、同一证书覆盖安装。先备份日程和手写页，升级过程中不卸载。实际验证新增日程、手写页翻页与 OCR、AI 汇总和跨设备 Git 同步。

## 同步异常

- 认证失败时检查各端独立凭据，不在 URL 中放令牌。
- 遇到版本冲突先重新读取，核对最新记录与用户期望后再编辑。
- 切换目标仓库前先确认本机有无待上传的数据。不要覆盖非空的旧工作副本。
- 旧聊天目录清理、设备存储清理和远端推送分别核实目标并取得授权。

如果构建超时或中断，先确认没有正在运行的构建，再执行 `node tools/overlay.mjs restore` 和 `node tools/overlay.mjs status`，确认覆盖层已还原且没有遗留文件。
