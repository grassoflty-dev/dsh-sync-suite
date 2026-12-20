import { spawn } from 'node:child_process'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { ScheduleError, withRepository } from './lib/repository.mjs'

const configPath = join(homedir(), '.schedule-git.json')
export const settingsPath = '/api/dsh-schedule/settings'

// 仅接受标准 Gitee HTTPS 仓库地址。
function repositoryUrl(value)
{
  const url = typeof value === 'string' ? value.trim() : ''
  const valid = /^https:\/\/gitee\.com\/[\w.-]+\/[\w.-]+\/?$/i.test(url)

  if (!valid || /\/\.{1,2}(\/|$)/.test(url) || url.length > 512)
  {
    throw new ScheduleError('请填写 Gitee HTTPS 仓库地址。')
  }

  return url.replace(/\/$/, '')
}

// 查询令牌对应的账户，禁止重定向。
async function giteeUsername(token)
{
  const response = await fetch('https://gitee.com/api/v5/user', {
    headers: { Authorization: 'token ' + token, Accept: 'application/json', 'User-Agent': 'dsh-schedule' },
    redirect: 'error',
    signal: AbortSignal.timeout(6000)
  }).catch(() => null)
  const account = response?.ok ? await response.json().catch(() => null) : null

  if (typeof account?.login !== 'string' || !/^[\w.-]+$/.test(account.login))
  {
    throw new ScheduleError('无法识别 Gitee 账号。请检查令牌权限，或填写用户名后重试。')
  }

  return account.login
}

// 通过标准输入交给 Git Credential Manager，凭据不进入参数和输出。
function saveCredential(url, username, token)
{
  return new Promise((resolve, reject) =>
  {
    const failure = () => new ScheduleError('Git Credential Manager 未确认保存凭据。')
    const child = spawn('git', ['-c', 'credential.helper=', '-c', 'credential.helper=manager', 'credential', 'approve'], {
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
      cwd: homedir(),
      stdio: ['pipe', 'ignore', 'pipe'],
      windowsHide: true,
      signal: AbortSignal.timeout(10000)
    })
    let hasError = false

    child.stderr.on('data', chunk =>
    {
      hasError ||= Boolean(String(chunk).trim())
    })
    child.once('error', () => reject(failure()))
    child.stdin.once('error', () => reject(failure()))
    child.once('close', code =>
    {
      if (code === 0 && !hasError)
      {
        resolve()
      }
      else
      {
        reject(failure())
      }
    })
    child.stdin.end(`url=${url}\nusername=${username}\npassword=${token}\n\n`)
  })
}

// 读取地址供表单显示，避免回显带凭据或不受支持的地址。
async function savedSettings()
{
  let url = ''

  try
  {
    url = repositoryUrl(JSON.parse(await readFile(configPath, 'utf8')).url)
  }
  catch
  {
    url = ''
  }

  return { url, overridden: Boolean(process.env.SCHEDULE_GIT_URL && process.env.SCHEDULE_GIT_URL !== url) }
}

// 暂存后替换地址文件，先确认凭据保存成功。
async function saveSettings(payload)
{
  const url = repositoryUrl(payload.url)
  const token = typeof payload.token === 'string' ? payload.token.trim() : ''
  const temporary = configPath + '.' + randomUUID() + '.tmp'
  let username = typeof payload.username === 'string' ? payload.username.trim() : ''

  if (process.env.SCHEDULE_GIT_URL && process.env.SCHEDULE_GIT_URL !== url)
  {
    throw new ScheduleError('SCHEDULE_GIT_URL 正在覆盖插件设置，请先清除该覆盖。')
  }
  if (token.length > 512 || /[\r\n\0]/.test(token) || (username && !/^[\w.-]{1,128}$/.test(username)))
  {
    throw new ScheduleError('凭据格式无效。')
  }
  try
  {
    await writeFile(temporary, JSON.stringify({ url }, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    if (token)
    {
      username ||= await giteeUsername(token)
      await saveCredential(url, username, token)
    }
    await rename(temporary, configPath)
  }
  finally
  {
    await rm(temporary, { force: true })
  }
}

// 限制请求体积，避免把大文件或其他数据当作设置请求。
async function readPayload(req)
{
  let body = ''

  const reader = req.body?.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let part

  if (!reader)
  {
    throw new ScheduleError('缺少配置请求。')
  }
  try
  {
    part = await reader.read()
    while (!part.done)
    {
      bytes += part.value.byteLength
      if (bytes > 4096)
      {
        await reader.cancel()
        throw new ScheduleError('配置请求过长。')
      }
      body += decoder.decode(part.value, { stream: true })
      part = await reader.read()
    }
  }
  finally
  {
    reader.releaseLock()
  }

  return JSON.parse(body + decoder.decode())
}

// 由宿主 API 通道鉴权，仅允许宿主的所有者访问。
export function settingsHandler()
{
  let saving = false

  return async req =>
  {
    const headers = { 'Cache-Control': 'no-store' }
    const requestHost = req.headers.get('host') || new URL(req.url).host
    let payload
    let settings
    let result

    if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(requestHost) &&
        !(new URL(req.url).protocol === 'dsh-app:' && requestHost === 'app'))
    {
      return Response.json({ error: '请在本机打开已登录的 DSH 设置。' }, { status: 403, headers })
    }
    if (req.method !== 'POST' || req.headers.get('content-type') !== 'application/json')
    {
      return Response.json({ error: '无效的配置请求。' }, { status: 415, headers })
    }
    try
    {
      payload = await readPayload(req)
      if (payload?.action === 'read')
      {
        result = await savedSettings()
      }
      else if (payload?.action === 'save' && !saving)
      {
        saving = true
        try
        {
          await saveSettings(payload)
          result = await savedSettings()
        }
        finally
        {
          saving = false
        }
      }
      else if (payload?.action === 'test' && !saving)
      {
        settings = await savedSettings()
        if (!settings.url || settings.overridden || payload.url !== settings.url)
        {
          throw new ScheduleError('请先保存当前仓库地址，确认环境变量没有覆盖设置。')
        }
        await withRepository(({ initialized }) =>
        {
          if (!initialized)
          {
            throw new ScheduleError('仓库尚无 main 分支。')
          }
        })
        result = { connected: true }
      }
      else
      {
        throw new ScheduleError('当前操作无法执行，请稍后重试。')
      }
      return Response.json(result, { headers })
    }
    catch (error)
    {
      return Response.json({ error: error instanceof ScheduleError ? error.message : '配置操作失败。' }, { headers })
    }
  }
}
