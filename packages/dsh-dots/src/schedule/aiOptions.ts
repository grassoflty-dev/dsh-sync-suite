/**
 * 日程 AI 的运行期配置（b31 / R10：从已删除的 v1 `src/schedule/bridge.ts` 迁出的唯一活符号）。
 *
 * 为什么单独成文件：整条 v1 `devices/<deviceId>/schedules/*.jsonl` 读写栈
 * （`bridge.ts` / `jsonl.ts` / `paths.ts` / `index.ts` 与 `dots.ts` 的 v1 半边）已无调用方，
 * b31 把它们删掉了；但 v2 工具链（`v2Bridge.ts`、`tools.ts`）仍在用 `ScheduleAiOptions`
 * 与 `aiOptionsFromEnv`，所以这两个符号搬到这里，**逻辑、环境变量名与文案逐字不动**。
 *
 * 纪律（原样保留）：key 只从环境变量读，绝不写进仓库或 `settings.json`；
 * 空串 = 不调用 AI（只产出 payload + prompt）。
 */
import { DEFAULT_AI_BASE_URL, DEFAULT_AI_MODEL } from './aiRequest.js'

/** AI 汇总的运行期配置（key 只从环境变量读，绝不写进仓库或 settings.json）。 */
export interface ScheduleAiOptions {
  /** API key；空串 = 不调用 AI（只产出 payload + prompt）。 */
  apiKey: string
  baseURL: string
  model: string
  /** 面向用户的源名（错误文案里用）。 */
  providerLabel: string
}

/** 从环境变量读 AI 配置：`DSH_SCHEDULE_AI_KEY` 优先，其次通用的 `DEEPSEEK_API_KEY`。 */
export function aiOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): ScheduleAiOptions {
  const key = (env.DSH_SCHEDULE_AI_KEY ?? env.DEEPSEEK_API_KEY ?? '').trim()
  return {
    apiKey: key,
    baseURL: (env.DSH_SCHEDULE_AI_BASE_URL ?? DEFAULT_AI_BASE_URL).trim() || DEFAULT_AI_BASE_URL,
    model: (env.DSH_SCHEDULE_AI_MODEL ?? DEFAULT_AI_MODEL).trim() || DEFAULT_AI_MODEL,
    providerLabel: '日程 AI',
  }
}
