import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { fetchRepoVisibility, repoTargetFromUrl } from './repoVisibilityClient.mjs'

const run = promisify(execFile)
const branch = 'refs/heads/main'

export class ScheduleError extends Error
{
}

export async function configuredRemote()
{
  let remote = process.env.SCHEDULE_GIT_URL
  let url

  if (!remote)
  {
    try
    {
      remote = JSON.parse(await readFile(join(homedir(), '.schedule-git.json'), 'utf8')).url
    }
    catch
    {
      throw new ScheduleError('请先配置 SCHEDULE_GIT_URL 或用户目录中的 .schedule-git.json。')
    }
  }
  if (typeof remote === 'string' && !/[\r\n\0]/.test(remote))
  {
    if ((isAbsolute(remote) && !/^[\\/]{2}/.test(remote)) || /^git@[\w.-]+:[\w./-]+$/.test(remote))
    {

      return remote
    }
    try
    {
      url = new URL(remote)
    }
    catch
    {
      url = null
    }
    if (url && ['https:', 'ssh:'].includes(url.protocol) && !url.password &&
        (url.protocol === 'ssh:' || !url.username) && !url.search && !url.hash)
    {

      return url.href
    }
  }
  throw new ScheduleError('仓库地址无效。请使用无令牌的 HTTPS、SSH 或本机裸仓库路径。')
}

export async function git(cwd, args, signal, input)
{
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }
  const options = { cwd, signal, env, windowsHide: true, timeout: 45000, maxBuffer: 16777216 }
  let result

  for (const key of Object.keys(env))
  {
    if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|NAMESPACE|ALTERNATE_OBJECT_DIRECTORIES)$/.test(key))
    {
      delete env[key]
    }
  }
  try
  {
    const task = run('git', [
      '-c', 'core.hooksPath=' + join(cwd, 'disabled-hooks'), '-c', 'http.followRedirects=false', ...args
    ], options)

    if (input !== undefined)
    {
      task.child.stdin.on('error', () => {})
      task.child.stdin.end(input)
    }
    result = await task
  }
  catch
  {
    if (args[0] === 'push')
    {
      throw new ScheduleError('发布未确认，可能存在并发修改。请重新读取日程并核对结果。')
    }
    throw new ScheduleError('Git 操作失败，请检查地址、凭据、网络和 main 分支。')
  }

  return result.stdout
}

async function credential(dir, url, signal)
{
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }
  const options = { cwd: dir, signal, env, windowsHide: true, timeout: 15000 }
  const task = run('git', ['credential', 'fill'], options)
  let result

  task.child.stdin.on('error', () => {})
  task.child.stdin.end('url=' + url + '\n\n')
  try
  {
    result = await task

    return /^password=([^\r\n]+)/m.exec(result.stdout)?.[1]
  }
  catch
  {

    return undefined
  }
}

/** 仅向配置仓库对应的官方接口查询可见性，禁止重定向和未知目标。 */
export async function verifyPrivate(dir, remote, signal, getToken = credential, request = fetch)
{
  const url = remote.replace(/^git@([\w.-]+):/, 'https://$1/').replace(/^ssh:\/\/git@/, 'https://')
  const target = repoTargetFromUrl(url)
  let token
  let decision

  if (!target)
  {
    throw new ScheduleError('无法核实目标仓库。请使用 GitHub 或 Gitee 的私有仓库。')
  }
  token = await getToken(dir, url, signal)
  if (!token)
  {
    throw new ScheduleError('请在本机配置该仓库的 HTTPS Git 凭据，用于核实私有状态。')
  }
  decision = await fetchRepoVisibility(target, token, async (endpoint, headers, timeout) =>
  {
    const deadline = AbortSignal.timeout(timeout)
    const stop = signal ? AbortSignal.any([signal, deadline]) : deadline
    const response = await request(endpoint, { headers, signal: stop, redirect: 'error' })

    return { status: response.status, contentType: response.headers.get('content-type'), body: await response.text() }
  })
  if (!decision.ok)
  {
    throw new ScheduleError(decision.message)
  }
}

export async function withRepository(task, signal, transport = git, expectedSource)
{
  const remote = await configuredRemote()
  const dir = await mkdtemp(join(tmpdir(), 'schedule-'))
  const cmd = (...args) => transport(dir, args, signal)
  let refs
  let parent = ''

  async function read(file)
  {
    const entry = parent && await cmd('ls-tree', parent, '--', file)

    if (!entry)
    {

      return null
    }
    if (!entry.startsWith('100644 blob '))
    {
      throw new ScheduleError('日程路径不是普通文件，已停止。')
    }

    return cmd('cat-file', 'blob', parent + ':' + file)
  }

  /** 只取选中的普通文件，一次读取多个 Git 对象，避免每天启动一个进程。 */
  async function scan(path, accept)
  {
    const tree = parent && await cmd('ls-tree', '-rz', parent, '--', path)
    const selected = []
    const result = new Map()

    for (const line of tree.split('\0'))
    {
      const index = line.indexOf('\t')
      const name = line.slice(index + 1)
      const meta = line.slice(0, index)

      if (!accept(name))
      {
        continue
      }
      if (!/^100644 blob [0-9a-f]+$/.test(meta))
      {
        throw new ScheduleError('日程路径不是普通文件，已停止。')
      }
      selected.push({ name, oid: meta.slice(12) })
    }
    while (selected.length)
    {
      const batch = selected.splice(0, 64)
      const input = batch.map(file => file.oid + '\n').join('')
      const data = Buffer.from(await transport(dir, ['cat-file', '--batch'], signal, input))
      let offset = 0

      for (const { name, oid } of batch)
      {
        const header = data.indexOf(10, offset)
        const line = data.toString('ascii', offset, header)
        const bytes = Number(line.split(' ')[2])
        const end = header + 1 + bytes

        if (line !== oid + ' blob ' + bytes || !Number.isSafeInteger(bytes) || bytes < 0 || data[end] !== 10)
        {
          throw new ScheduleError('日程对象读取失败。')
        }
        result.set(name, data.toString('utf8', header + 1, end))
        offset = end + 1
      }
    }

    return result
  }

  async function publish(files)
  {
    const path = join(dir, 'content')
    let hash
    let tree
    let commit

    if (!isAbsolute(remote))
    {
      await verifyPrivate(dir, remote, signal)
    }
    await cmd('read-tree', ...(parent ? [parent] : ['--empty']))
    for (const [name, text] of files)
    {
      await writeFile(path, text, { mode: 0o600 })
      hash = (await cmd('hash-object', '-w', path)).trim()
      await cmd('update-index', '--add', '--cacheinfo', '100644', hash, name)
    }
    tree = (await cmd('write-tree')).trim()
    commit = (await cmd('-c', 'user.name=Schedule', '-c', 'user.email=schedule@localhost',
      'commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', 'Update schedule')).trim()
    await cmd('push', '--', remote, commit + ':' + branch)
  }

  try
  {
    if (expectedSource !== undefined && expectedSource !== remote)
    {
      throw new ScheduleError('日程仓库已切换，请重新查询。')
    }
    await cmd('init', '--bare', '--initial-branch=main', '.')
    await cmd('remote', 'add', 'origin', remote)
    if ((await cmd('remote', 'get-url', '--all', 'origin')).trim() !== remote ||
        (await cmd('remote', 'get-url', '--push', '--all', 'origin')).trim() !== remote)
    {
      throw new ScheduleError('Git 仓库地址已被重写，无法确认同步目标。')
    }
    refs = await cmd('ls-remote', '--heads', '--', remote)
    if (refs.trim())
    {
      if (!refs.split('\n').some(line => line.endsWith('\t' + branch)))
      {
        throw new ScheduleError('远端不存在 main 分支，请检查日程仓库。')
      }
      await cmd('fetch', '--no-tags', '--depth=1', '--', remote, branch)
      parent = (await cmd('rev-parse', 'FETCH_HEAD')).trim()
    }

    return await task({ read, scan, publish, initialized: Boolean(parent) })
  }
  finally
  {
    await rm(dir, { force: true, recursive: true, maxRetries: 3 })
  }
}
