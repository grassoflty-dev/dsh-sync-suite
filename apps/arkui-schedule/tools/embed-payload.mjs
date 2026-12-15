#!/usr/bin/env node
/**
 * 把 ark 工程装配好的随包载荷拷进本应用的 resfile（P1a 内嵌宿主）。
 *
 * 载荷路线与探针工程 `dsh-desktop-ark` 逐字同构（assessment §1.2）：
 *   - 源：`dsh-desktop-ark/entry/src/main/resources/resfile/dsh-payload/`
 *         （`assemble-payload --deploy --apply` → runRoot 放 `dsh-dots` → `package-payload --force`
 *          → `sync-payload` 的产物；含 `dsh.tar.gz` / `dsh.version` / `bootstrap.js` / `host.js`
 *          / `shims/` / `lib/` / `jitless/`）；
 *   - 目标：本应用 `entry/src/main/resources/resfile/dsh-payload/`（hvigor 原样打进 HAP resfile，
 *          overlay 只搬 `entry/src/harmony/**`，不碰这里，二进制载荷不会被覆盖层改写）；
 *   - 完整性：拷完后按 `dsh.version` 首行 declared sha256 复核 `dsh.tar.gz` 的实际 sha256，
 *             与 bootstrap.js 的对账口径一致（bootstrap.js:181-201）。
 *
 * 目标目录整棵进 .gitignore（近 100 MB 二进制不入库，与探针工程同口径）。
 *
 * 用法：
 *   node tools/embed-payload.mjs [--from <dsh-payload 源目录>]
 * 默认源目录 = 相对本仓库根的探针克隆 resfile（见 DEFAULT_FROM）；探针克隆不在盘上即 typed 失败，
 * 并给出确切补救步骤（重跑 ark assemble/package/sync），绝不静默跳过或拿旧载荷充数。
 */
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = resolve(appRoot, '..', '..')
const DEST = join(appRoot, 'entry/src/main/resources/resfile/dsh-payload')
const DEFAULT_FROM = join(
  repoRoot, '.tmp/b64-probe/main/work/clones/dsh-desktop-ark/entry/src/main/resources/resfile/dsh-payload'
)

const fromArg = (() => {
  const i = process.argv.indexOf('--from')
  return i >= 0 ? process.argv[i + 1] : undefined
})()
const SRC = fromArg === undefined ? DEFAULT_FROM : resolve(fromArg)

function fail(code, message) {
  console.error(`[embed-payload] ${message}`)
  process.exit(code)
}

if (!existsSync(SRC)) {
  fail(2, `源载荷目录不存在：${SRC}\n` +
    '  补救：在 ark 克隆内重跑装配（见 tools/embed-payload.mjs 文件头）：assemble-payload --deploy --apply' +
    ' → stage/node_modules 放 dsh-dots → package-payload --force → sync-payload，然后重跑本脚本。')
}
const archive = join(SRC, 'dsh.tar.gz')
const versionFile = join(SRC, 'dsh.version')
const bootstrap = join(SRC, 'bootstrap.js')
for (const required of [archive, versionFile, bootstrap]) {
  if (!existsSync(required)) {
    fail(2, `源载荷缺文件：${required}（源目录不是装配产物，或 sync-payload 未跑到）`)
  }
}
// P0 实验标记：被播种过的 bootstrap 会把随包 seed-sessions 复制进会话目录，
// 本应用的载荷绝不能带实验播种（P0 报告：resfile 残留形态只能靠重装配洗净）。
if (readFileSync(bootstrap, 'utf8').includes('seed-sessions')) {
  fail(3, `源 bootstrap.js 含 P0 实验播种标记（seed-sessions）：${bootstrap}\n` +
    '  补救：重跑 ark sync-payload（以 payload/ 干净源为准）后重试；本脚本拒绝拷贝受污染载荷。')
}

const declared = readFileSync(versionFile, 'utf8').split('\n')[0].trim().split(/\s+/)[0] ?? ''
if (!/^[0-9a-f]{64}$/.test(declared)) {
  fail(3, `dsh.version 首行不是 64 位 sha256：${declared || '(空)'}（${versionFile}）`)
}

rmSync(DEST, { recursive: true, force: true })
mkdirSync(DEST, { recursive: true })
cpSync(SRC, DEST, { recursive: true })

const actual = createHash('sha256').update(readFileSync(join(DEST, 'dsh.tar.gz'))).digest('hex')
if (actual !== declared) {
  fail(4, `拷贝后 sha256 对账失败：declared=${declared} actual=${actual}（${join(DEST, 'dsh.tar.gz')}）`)
}
const bytes = statSync(join(DEST, 'dsh.tar.gz')).size
console.log(`[embed-payload] ok: ${DEST}`)
console.log(`[embed-payload] dsh.tar.gz ${bytes} bytes sha256=${actual} sha12=${actual.slice(0, 12)}`)
