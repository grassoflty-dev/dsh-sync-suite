import { execFileSync } from 'node:child_process'
import { cpSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const plugin = 'packages/codex-schedule'
const metadata = JSON.parse(readFileSync(join(root, plugin, '.codex-plugin/plugin.json'), 'utf8'))
const label = metadata.name + '-' + metadata.version + '-windows'

// 仅打包明确列出的文件，发布目录中不应出现本机设置、构建日志或其他插件。
export function packWindows(output, unpacked = true)
{
  const stage = join(root, '.tmp')
  const zip = join(output, label + '.zip')
  const files = ['.codex-plugin/plugin.json', '.mcp.json', 'server.mjs', 'read-day.mjs',
    'hooks/hooks.json', 'hooks/session.mjs', 'tray.mjs',
    'Open-Schedule-Settings.cmd', 'settings.ps1', 'test-settings.mjs', 'skills/calendar/SKILL.md']
  const modules = ['calendar', 'repository', 'date', 'timeline', 'timelineGroups', 'timelineWrite',
    'recordSaveTs', 'repoUrl', 'repoVisibility', 'repoVisibilityClient']
  const packageFiles = files.concat(modules.map(name => 'lib/' + name + '.mjs'))
  const marketplace = '.agents/plugins/marketplace.json'
  let build
  let dir

  if (process.platform !== 'win32' || existsSync(zip) || existsSync(join(output, label)))
  {
    throw new Error('请在 Windows 下构建，并使用新的输出目录。')
  }
  mkdirSync(stage, { recursive: true })
  mkdirSync(output, { recursive: true })
  build = mkdtempSync(join(stage, 'tray-build-'))
  dir = join(build, label)
  execFileSync('pwsh.exe', ['-NoProfile', '-File', 'apps/windows-tray/build.ps1', '-Out', build],
    { cwd: root, stdio: 'inherit' })
  for (const path of [marketplace, ...packageFiles.map(name => plugin + '/' + name)])
  {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    copyFileSync(join(root, path), join(dir, path))
  }
  copyFileSync(join(root, 'apps/windows-tray/README.md'), join(dir, 'README.md'))
  for (const target of [dir, join(dir, plugin)])
  {
    copyFileSync(join(build, 'Schedule.exe'), join(target, 'Schedule.exe'))
  }
  execFileSync('tar.exe', ['-a', '-cf', zip, '-C', build, label], { windowsHide: true })

  if (unpacked)
  {
    cpSync(dir, join(output, label), { recursive: true, force: false, errorOnExist: true })
    copyFileSync(join(build, 'Schedule.exe'), join(root, plugin, 'Schedule.exe'))
  }

  return zip
}

if (resolve(process.argv[1]) === import.meta.filename)
{
  console.log(packWindows(resolve(root, process.argv[2] || 'dist-windows')))
}
