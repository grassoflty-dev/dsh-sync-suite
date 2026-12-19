/**
 * App 版本号（纯常量，**零 SDK import**，可被 `tools/tsconfig.json` 编译成 JS 由 Node 单测直接验证）。
 *
 * 硬约束：本文件的值**必须与 `AppScope/app.json5` 的 `versionName` 完全一致**。
 * 原因：诊断信息（`model/stateView.ts` 的 `formatDiagnostics`）与设置页「关于」都要展示版本号，
 * 用户反馈问题时这一行是他能提供的唯一线索；两个来源一旦漂移，排查就会对不上号。
 */

/** 应用版本号（与 `AppScope/app.json5` 的 `versionName` 一致）。 */
export const APP_VERSION: string = '1.0.0';
