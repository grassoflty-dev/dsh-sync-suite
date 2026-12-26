import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { ScheduleError } from './lib/repository.mjs'

// 仅响应本机 Codex 的握手。托盘不可用时仍然提供所有日程工具。
export function startDesktop(platform = process.platform, env = process.env, open = launch)
{
  let requested = false

  return params =>
  {
    const info = params?.clientInfo

    if (requested || platform !== 'win32' || info?.name !== 'codex-mcp-client' ||
      !info.version || typeof params.protocolVersion !== 'string' ||
      env.CI || env.SSH_CONNECTION || env.SSH_CLIENT || env.GITHUB_ACTIONS ||
      env.CODEX_CI || env.CODEX_CLOUD || env.CODEX_AUTOMATION_ID ||
      env.CODEX_NON_INTERACTIVE || env.SESSIONNAME?.toLowerCase() === 'services')
    {

      return
    }
    requested = true
    void open(true).catch(() => {})
  }
}

// 启动参数固定，子进程不继承 MCP 管道或会话数据。
export async function launch(quiet)
{
  const folder = import.meta.dirname
  const binary = join(folder, 'Schedule.exe')
  const env = { ...process.env }

  if (process.platform !== 'win32' || !existsSync(binary))
  {
    throw new ScheduleError('请在 Windows 上安装内含桌面程序的日程插件。')
  }
  for (const key of Object.keys(env))
  {
    if (/^(CODEX_|OPENAI_|PLUGIN_|CLAUDE_|SSH_CLIENT$|SSH_CONNECTION$)/i.test(key))
    {
      delete env[key]
    }
  }
  await new Promise((resolve, reject) =>
  {
    const child = spawn(binary, quiet ? ['--tray'] : ['--open'], {
      cwd: folder, detached: true, stdio: 'ignore', env, windowsHide: quiet
    })

    child.once('error', () => reject(new ScheduleError('未能启动日程窗口。请检查本机运行权限。')))
    child.once('spawn', () =>
    {
      child.unref()
      resolve()
    })
  })

  return { message: '已请求打开本机日程窗口。' }
}
