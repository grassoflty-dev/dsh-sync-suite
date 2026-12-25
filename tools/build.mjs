import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import ts from 'typescript'

const root = resolve(import.meta.dirname, '..')
const app = 'apps/arkui-schedule'
const dir = 'packages/codex-schedule/'
const lib = dir + 'lib/'
const checkOnly = process.argv.includes('--check')
const modules = [
  'model/timelineGroups', 'model/timeline', 'model/timelineWrite', 'model/recordSaveTs', 'common/date',
  'model/repoUrl', 'model/repoVisibility', 'model/repoVisibilityClient'
]

function read(path)
{

  return readFileSync(resolve(root, path), 'utf8').replaceAll('\r\n', '\n')
}

function node(...args)
{
  execFileSync(process.execPath, args, { cwd: root, stdio: 'inherit' })
}

function emit(file, text)
{
  if (checkOnly)
  {
    if (read(file) !== text)
    {
      throw new Error('插件副本未更新，请运行 pnpm build。文件 ' + file)
    }
  }
  else
  {
    writeFileSync(resolve(root, file), text)
  }
  node('--check', file)
}

function compile(path)
{
  const input = read(app + '/entry/src/main/ets/' + path + '.ts')
  const compilerOptions = {
    module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2021,
    newLine: ts.NewLineKind.LineFeed, removeComments: true
  }
  const js = ts.transpileModule(input, { compilerOptions }).outputText

  return js.replaceAll("'../common/date'", "'./date.mjs'").replace(/from '\.\/(\w+)'/g, "from './$1.mjs'")
}

node('node_modules/typescript/bin/tsc', '-p', app + '/tools/tsconfig.json')
node('--check', app + '/entry/src/main/resources/rawfile/git/git-bridge.js')

if (!checkOnly)
{
  mkdirSync(resolve(root, lib), { recursive: true })
}
for (const path of modules)
{
  emit(lib + path.split('/')[1] + '.mjs', compile(path))
}
for (const file of ['calendar.mjs', 'repository.mjs'])
{
  emit(lib + file, read('packages/schedule-core/' + file))
}
node('--check', dir + 'server.mjs')
node('--check', dir + 'read-day.mjs')
node('--check', dir + 'tray.mjs')
node('--check', dir + 'hooks/session.mjs')
