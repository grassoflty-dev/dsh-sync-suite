#!/usr/bin/env node
/**
 * 打交付包 `dist-<时间戳>/`（**不是 Release**：不 git tag、不 GitHub Release、不改版本号）。
 *
 * 产出：
 *   dist-YYYYMMDD-HHmm/
 *     <hap 文件名>.hap                 —— 平板安装包（已签名）
 *     dsh-schedule-<ver>.tgz    —— 插件分发包（lib/index.mjs/package.json/...）
 *     SHA256SUMS.txt                  —— `<sha256>  <bytes>  <mtime ISO>  <path>`
 *     MANIFEST.md                     —— commit / 构建时间 / 文件表 / 测试数字 / "非 Release" 声明
 *
 * 用法：
 *   node tools/pack-dist.mjs
 *   node tools/pack-dist.mjs --tests "1465/1464/0/1" --validate "8/8" --out dist-20261118
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
function arg(name, fallback = '') {
  const at = args.indexOf(`--${name}`)
  return at >= 0 && args[at + 1] !== undefined ? args[at + 1] : fallback
}

const pad = (n) => String(n).padStart(2, '0')
const now = new Date()
const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`
const outDir = path.resolve(repo, arg('out', `dist-${stamp}`))

function git(...argv) {
  try {
    return execFileSync('git', argv, { cwd: repo, encoding: 'utf8' }).trim()
  } catch {
    return ''
  }
}

const commit = git('rev-parse', '--short', 'HEAD') || 'unknown'
const subject = git('log', '-1', '--pretty=%s') || ''
const dirty = git('status', '--porcelain') !== ''

mkdirSync(outDir, { recursive: true })

/* ------------------------------------------------------------------ HAP */

const hapDir = path.join(repo, 'apps', 'arkui-schedule', 'dist-harmony')
const version = JSON.parse(readFileSync(path.join(repo, 'apps/arkui-schedule/AppScope/app.json5'), 'utf8'))
const signed = 'arkui-schedule-' + version.app.versionCode + '-signed.hap'
const haps = existsSync(path.join(hapDir, signed)) ? [signed] : []
if (haps.length === 0) {
  console.error(`no signed HAP under ${hapDir}; build+sign first (tools/build-harmony.ps1 + tools/sign-hap.ps1 -Out <versioned-path>)`)
  process.exit(2)
}
for (const name of haps) copyFileSync(path.join(hapDir, name), path.join(outDir, name))

/* ------------------------------------------------------------------ 插件 tgz */

const pkgDir = path.join(repo, 'packages', 'dsh-schedule')
const pkgJson = JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf8'))
const tgzName = `dsh-schedule-${pkgJson.version}.tgz`
const tgzPath = path.join(outDir, tgzName)
const members = ['lib', 'index.mjs', 'settings.mjs', 'client.js', 'README.md', 'package.json', 'cordis.patch.yml'].filter((member) =>
  existsSync(path.join(pkgDir, member)),
)
try {
  execFileSync('tar', ['-czf', tgzPath, '-C', pkgDir, ...members], { encoding: 'utf8' })
} catch (error) {
  console.error(`tar failed: ${error.message}`)
  process.exit(2)
}

execFileSync('tar', [
  '-czf', path.join(outDir, 'codex-schedule.tgz'), '-C', repo,
  'README.md', '.agents/plugins/marketplace.json', 'packages/codex-schedule'
])
copyFileSync(path.join(repo, 'README.md'), path.join(outDir, 'README.md'))

/* ------------------------------------------------------------------ 校验和 */

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

const payload = readdirSync(outDir)
  .filter((name) => name !== 'SHA256SUMS.txt' && name !== 'MANIFEST.md')
  .sort()
const rows = payload.map((name) => {
  const file = path.join(outDir, name)
  const stat = statSync(file)
  return {
    name,
    bytes: stat.size,
    mtime: new Date(stat.mtimeMs).toISOString(),
    sha256: sha256(file),
  }
})

writeFileSync(
  path.join(outDir, 'SHA256SUMS.txt'),
  rows.map((row) => `${row.sha256}  ${String(row.bytes).padStart(10)}  ${row.mtime}  ${row.name}`).join('\n') + '\n',
  'utf8',
)

/* ------------------------------------------------------------------ 清单 */

const tests = arg('tests', '(未记录)')
const validate = arg('validate', '(未记录)')
const manifest = [
  `# 交付包 MANIFEST（非 Release）`,
  '',
  `- 生成时间：${now.toISOString()}`,
  `- Git commit：\`${commit}\`${dirty ? '（**工作树有未提交改动**）' : ''}`,
  `- commit 说明：${subject === '' ? '(none)' : subject}`,
  `- 插件版本：${pkgJson.name}@${pkgJson.version}`,
  `- 测试：${tests}`,
  `- validate-app：${validate}`,
  '',
  '## 文件',
  '',
  '| 文件 | 字节 | SHA256 | mtime |',
  '| --- | --- | --- | --- |',
  ...rows.map((row) => `| ${row.name} | ${row.bytes} | \`${row.sha256}\` | ${row.mtime} |`),
  '',
  '## 发布状态',
  '',
  '- **这不是 Release**：没有 `git tag`、没有 GitHub Release、没有改版本号对外声明。',
  '- 插件安装和升级说明见 README.md。',
  '- 校验：`sha256sum -c SHA256SUMS.txt`（或按本文件表格逐个核对）。',
  '',
].join('\n')
writeFileSync(path.join(outDir, 'MANIFEST.md'), manifest, 'utf8')

console.log(`packed -> ${outDir}`)
for (const row of rows) console.log(`  ${row.name}  ${row.bytes}B  ${row.sha256.slice(0, 16)}…`)
console.log('  SHA256SUMS.txt / MANIFEST.md')
