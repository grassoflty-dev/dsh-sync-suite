import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { ScheduleError } from './lib/repository.mjs'

export function matchesSession(event, env)
{

  return event?.hook_event_name === 'SessionStart' && ['startup', 'resume'].includes(event.source) &&
    !env.CI && !env.SSH_CONNECTION && !env.SSH_CLIENT && !env.GITHUB_ACTIONS &&
    !env.CODEX_CI && !env.CODEX_CLOUD && !env.CODEX_AUTOMATION_ID &&
    !env.CODEX_NON_INTERACTIVE && env.SESSIONNAME?.toLowerCase() !== 'services'
}

// 启动参数固定，子进程不继承钩子管道或会话数据。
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
    if (/^(CODEX_|OPENAI_|PLUGIN_|CLAUDE_)/i.test(key))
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
