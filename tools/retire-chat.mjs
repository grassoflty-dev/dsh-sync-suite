import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

const paths = ['chat-acks', 'chat-prompts', 'chat-requests', 'chat-sessions', 'chats']

function git(dir, ...args)
{

  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

function main([path, flag, approvedHead, ...extra])
{
  const dir = resolve(path ?? '.')
  const head = git(dir, 'rev-parse', 'HEAD').trim()
  const count = git(dir, 'ls-files', '-z', '--', ...paths).split('\0').filter(Boolean).length

  if (!path || extra.length || (flag && flag !== '--stage') ||
      git(dir, 'branch', '--show-current').trim() !== 'main' ||
      git(dir, 'status', '--porcelain') || git(dir, 'rev-parse', '--show-prefix').trim() ||
      !git(dir, 'ls-files', '--', 'timeline/schema.json'))
  {
    throw new Error()
  }
  console.log(JSON.stringify({ head, paths, count }))
  if (flag === '--stage')
  {
    if (!count || head !== approvedHead)
    {
      throw new Error()
    }
    git(dir, 'rm', '-qr', '--ignore-unmatch', '--', ...paths)
    console.log('已暂存删除，尚未提交或推送。')
  }
}

try
{
  main(process.argv.slice(2))
}
catch
{
  console.error('请检查日程仓库根目录、main 分支、干净工作区和已批准的完整提交号。')
  process.exitCode = 1
}
