import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: { dir: { type: 'string' }, help: { type: 'boolean' } } })

function initialize(path)
{
  const cwd = resolve(path)
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' })

  if (existsSync(cwd))
  {
    throw new Error('请指定尚不存在的目录，避免覆盖已有仓库。')
  }
  mkdirSync(cwd, { recursive: true })
  git('init', '-b', 'main')
  mkdirSync(resolve(cwd, 'timeline'))
  writeFileSync(resolve(cwd, 'timeline/schema.json'), '{"schemaVersion":2}\n')
  git('add', '--', 'timeline/schema.json')
  git('-c', 'user.name=Schedule', '-c', 'user.email=schedule@localhost', 'commit', '-m', 'Initialize schedule')
  console.log('已在本地初始化日程仓库，尚未绑定远端或推送。')
}

if (!values.dir || values.help)
{
  console.log('用法 node tools/init-remote-repo.mjs --dir <新目录>')
  process.exitCode = values.help ? 0 : 1
}
else
{
  initialize(values.dir)
}
