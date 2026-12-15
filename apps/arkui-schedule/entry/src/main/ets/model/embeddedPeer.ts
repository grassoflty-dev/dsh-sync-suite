/**
 * 内嵌 dsh-dots 插件的仓库只读指针（b66 阶段一，纯模型：零 SDK import、零 IO）。
 *
 * 背景：内嵌本地 DSH 宿主里的 dsh-dots 插件要读应用已同步下来的仓库工作副本，
 * 但插件进程拿不到 ArkTS 侧的 `filesDir`。因此由宿主在启动 Node 前把
 * `<filesDir>/git-repo` 作为 env 值传入；插件只读，不写仓库，也不调用 git。
 *
 * 约定：
 * - 常量名与值逐字固定（测试钉住），指针值只由 `embeddedPeerRepoDir` 从 `filesDir` 派生；
 * - 路径约定与 `chatStore` / `chatPromptStore` 等既有 store 相同：`<filesDir>/git-repo`；
 * - 空输入返回空串（调用方按「没有指针」处理）；尾斜杠归整，不产生 `//git-repo`；
 * - 本文件不读盘、不建目录、不引用任何 SDK 与凭据，也不做任何写操作。
 */

/** 注入内嵌 Node 宿主 env 的只读仓库指针键名（值 = `<filesDir>/git-repo`）。 */
export const EMBEDDED_PEER_REPO_ENV: string = 'DSH_OHOS_APP_REPO_DIR';

/** 仓库工作副本根目录名（与既有各 store 同一个约定）。 */
const REPO_DIR_NAME: string = 'git-repo';

/**
 * 由 `filesDir` 得到应用仓库工作副本根：`<filesDir>/git-repo`。
 *
 * - 空输入 / 纯空白 / 只有斜杠 → 空串（不构造半截路径）；
 * - 去掉末尾的一个或多个 `/`（含反斜杠），保证结果不以斜杠结尾；
 * - 只做字符串拼接，不访问文件系统。
 */
export function embeddedPeerRepoDir(filesDir: string): string {
  if (typeof filesDir !== 'string' || filesDir.trim() === '') {
    return '';
  }
  let end: number = filesDir.length;
  while (end > 0 && (filesDir.charAt(end - 1) === '/' || filesDir.charAt(end - 1) === '\\')) {
    end -= 1;
  }
  if (end === 0) {
    return '';
  }
  return filesDir.slice(0, end) + '/' + REPO_DIR_NAME;
}
