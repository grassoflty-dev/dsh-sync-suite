/**
 * 平台异常 → 用户可见文本的唯一转换点（纯逻辑，Node 可直接跑）。
 *
 * 为什么单独成文件（mod-app-redaction-truth）：`describeError()` 是 40+ 处
 * `showToast({ message: ... })` 的取文本入口，它原来只是 `error.message` 直出，
 * 于是系统异常里的本机绝对路径（`C:\Users\…` / `/storage/…`）会原样贴到用户面前。
 * 真正的脱敏规则在 `model/syncError.ts` 的 `redactSecrets()`；本文件只负责
 * 「怎么从任意异常取原文」，并保证取出来的一定是脱敏后的文本。
 *
 * 放在 `model/` 的目的：`services/**` 不被 `tools/tsconfig.json` 编译，
 * 只有把这段逻辑放进 `model/` 才能被 Node 单测真实执行（
 * `tools/test/redactionSurface.test.mjs` 的 UER-xx 用例）。
 */
import { redactSecrets } from './syncError';

/**
 * 把任意异常转成**已脱敏**的可展示文本。
 *
 * - `Error` → `error.message` 过 `redactSecrets()`；
 * - 其它值 → `String(value)` 过 `redactSecrets()`；
 * - `null` / `undefined` / 空串 → `''`（调用方自己决定补什么中文提示）。
 *
 * 不读时间、不读磁盘、不抛异常；同一输入永远同一输出。
 */
export function describeUserError(error: object | null | undefined): string {
  if (error === null || error === undefined) {
    return '';
  }
  if (error instanceof Error) {
    return redactSecrets(error.message);
  }
  const text: string = String(error);
  return redactSecrets(text);
}
