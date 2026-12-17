/**
 * b73 / mod-plugin-embedded-readonly：内嵌宿主 RPC 冻结表。
 *
 * 合同：
 *  - embeddedHost:true 时只放行 getState / chatPresetInfo / peerList / peerRead；
 *    其余一切 action（含未知 action）fail-closed 为静态 E_EMBEDDED_READONLY，
 *    消息里不得出现路径、token、仓库地址或详情。
 *  - embedded getState 是只读最小态：embeddedHost:true + status/hints；无 token、
 *    无可编辑 settings/repoUrl/username、不读写状态文件。
 *  - PC（embeddedHost 缺省/false）行为不变：同名 action 不返回 E_EMBEDDED_READONLY，
 *    getState 形状与原实现一致。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createRpcService } from '../dist/rpc.js'

const EMBEDDED_CODE = 'E_EMBEDDED_READONLY'
const EMBEDDED_MESSAGE = '本机 DSH 内嵌宿主中不可用：同步仓库、远程控制与实例配置由平板应用管理'

const DISALLOWED_ACTIONS = [
  'saveSettings', 'testConnection', 'push', 'preview', 'apply', 'listSnapshots', 'rollback',
  'previewDiff', 'rollbackPreview',
  'remoteGetState', 'remoteSaveSettings', 'remoteStart', 'remoteStop', 'remoteRotateToken',
  'remoteProbe', 'remoteShowLink', 'remoteDetectLan', 'remoteAdoptToken',
  'pairingProvision', 'pairingShow', 'pairingRotateToken', 'pairingRotateCert',
  'pairingTransports', 'pairingConnections',
  'instanceList', 'sessionList', 'sessionInfo', 'sessionEvents', 'sessionPrompt',
  'chatExportStatus', 'chatExportAll', 'chatExportOne',
  'deleteEverything', 'unknownActionForB73',
]

function useEnv(t, changes) {
  const saved = {}
  for (const [key, value] of Object.entries(changes)) {
    saved[key] = process.env[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
}

async function setup(t, embedded) {
  const root = await mkdtemp(path.join(os.tmpdir(), `dsh-b73-rpc-${embedded ? 'emb' : 'pc'}-`))
  const home = path.join(root, 'home')
  const dshHome = path.join(root, 'dsh-home')
  const appRepo = path.join(root, 'app-repo')
  const workRoot = path.join(root, 'work-root')
  await mkdir(home, { recursive: true })
  await mkdir(appRepo, { recursive: true })
  useEnv(t, {
    DSH_HOME: dshHome,
    DSH_OHOS_APP_REPO_DIR: embedded ? appRepo : undefined,
    DSH_DOTS_REPO_ROOT: embedded ? undefined : workRoot,
    DSH_DOTS_APP_FILES_DIR: undefined,
  })
  const service = createRpcService({
    homeDir: home,
    allowLocalRepo: true,
    ...(embedded ? { embeddedHost: true } : {}),
  })
  t.after(async () => {
    await service.dispose().catch(() => {})
    await rm(root, { recursive: true, force: true }).catch(() => {})
  })
  return { root, home, dshHome, appRepo, workRoot, service }
}

function assertEmbeddedRefusal(result, action) {
  assert.equal(result.ok, false, `${action} 必须被拒绝`)
  assert.equal(result.error.code, EMBEDDED_CODE, `${action} 必须返回 ${EMBEDDED_CODE}`)
  assert.equal(result.error.message, EMBEDDED_MESSAGE, `${action} 消息必须是静态冻结文案`)
  assert.equal('details' in result.error, false, `${action} 错误体不得带 details`)
  const serialized = JSON.stringify(result)
  assert.equal(serialized.includes(EMBEDDED_CODE), true)
  assert.equal(serialized.includes('token'), false, `${action} 错误体不得泄露 token 字样/值`)
  assert.equal(serialized.includes('repoUrl'), false, `${action} 错误体不得泄露仓库配置`)
}

test('B73-R1 内嵌宿主：冻结表全部 fail-closed 为 E_EMBEDDED_READONLY（含未知 action）', async (t) => {
  const { service } = await setup(t, true)
  for (const action of DISALLOWED_ACTIONS) {
    const result = await service.handleRpc({ action })
    assertEmbeddedRefusal(result, action)
  }
  const state = await service.handleRpc({ action: 'getState' })
  assert.equal(state.ok, true, 'getState 在白名单内')
  const preset = await service.handleRpc({ action: 'chatPresetInfo' })
  assert.equal(preset.ok, true, 'chatPresetInfo 在白名单内')
  const list = await service.handleRpc({ action: 'peerList' })
  assert.equal(list.ok, true, 'peerList 在白名单内')
  const read = await service.handleRpc({ action: 'peerRead', id: 'not-a-real-session' })
  assert.equal(read.ok, false)
  assert.notEqual(read.error.code, EMBEDDED_CODE, 'peerRead 在白名单内，不得被内嵌冻结拦截')
})

test('B73-R2 内嵌宿主 getState：embeddedHost:true 的最小态，无 token/可编辑字段/路径，且不写文件', async (t) => {
  const { home, service } = await setup(t, true)
  const dotsBefore = existsSync(path.join(home, '.dsh'))
  const result = await service.handleRpc({ action: 'getState' })
  assert.equal(result.ok, true)
  const data = result.data
  assert.equal(data.embeddedHost, true, '必须带 embeddedHost:true')
  assert.equal('settings' in data, false, '不得暴露 settings（repoUrl/username/hasToken）')
  assert.equal('snapshots' in data, false, '不得暴露快照')
  assert.equal('hasToken' in data, false, '不得暴露 token 存在性')
  assert.equal(JSON.stringify(result).includes('repoUrl'), false)
  assert.equal(JSON.stringify(result).includes('username'), false)
  assert.equal(JSON.stringify(result).includes('hasToken'), false)
  assert.equal(JSON.stringify(result).includes(home), false, '结果不得暴露 home 路径')
  assert.ok(data.status && typeof data.status === 'object', '仍提供只读 status 投影')
  assert.ok(Array.isArray(data.hints), '仍提供只读 hints')
  assert.equal(existsSync(path.join(home, '.dsh')), dotsBefore, 'getState 不得自行创建/删除状态目录')
  assert.equal(existsSync(path.join(home, '.dsh', 'dots')), false, 'getState 不得创建 dots 状态目录')
})

test('B73-R3 内嵌宿主允许面：chatPresetInfo 只读元数据；peerList/peerRead 可读且不建仓库/不跑 sync', async (t) => {
  const { appRepo, service } = await setup(t, true)
  const preset = await service.handleRpc({ action: 'chatPresetInfo' })
  assert.equal(preset.ok, true)
  assert.equal(typeof preset.data.presetId, 'string')
  assert.ok(Array.isArray(preset.data.allow))
  assert.equal(JSON.stringify(preset).includes('repoUrl'), false)

  const list = await service.handleRpc({ action: 'peerList' })
  assert.equal(list.ok, true)
  assert.ok(Array.isArray(list.data.sessions))
  const missing = await service.handleRpc({ action: 'peerRead', id: 'missing-session' })
  assert.equal(missing.ok, false)
  assert.equal(missing.error.code, 'E_NOT_FOUND')

  assert.equal(existsSync(path.join(appRepo, '.git')), false, '允许面不得创建/初始化仓库')
  assert.equal(existsSync(path.join(appRepo, 'timeline')), false, '允许面不得写日程')
})

test('B73-R4 PC（embeddedHost 缺省）：同名 action 不被内嵌冻结拦截；getState 形状不变', async (t) => {
  const { home, service } = await setup(t, false)
  for (const action of DISALLOWED_ACTIONS) {
    const result = await service.handleRpc({ action })
    assert.notEqual(result.ok === false ? result.error.code : '', EMBEDDED_CODE,
      `PC 上 ${action} 不得返回 ${EMBEDDED_CODE}`)
  }
  const unknown = await service.handleRpc({ action: 'deleteEverything' })
  assert.equal(unknown.ok, false)
  assert.equal(unknown.error.code, 'E_UNKNOWN_ACTION', 'PC 未知 action 仍是 E_UNKNOWN_ACTION')

  const state = await service.handleRpc({ action: 'getState' })
  assert.equal(state.ok, true)
  assert.equal(state.data.embeddedHost, undefined, 'PC getState 不新增 embeddedHost 标记')
  assert.ok(state.data.settings && typeof state.data.settings === 'object', 'PC 保留 settings')
  assert.ok(state.data.status && typeof state.data.status === 'object', 'PC 保留 status')
  assert.ok(Array.isArray(state.data.snapshots), 'PC 保留 snapshots')
  assert.equal(typeof state.data.settings.hasToken, 'boolean', 'PC 保留 hasToken 视图')

  const preset = await service.handleRpc({ action: 'chatPresetInfo' })
  assert.equal(preset.ok, true)

  const embeddedDefault = createRpcService({ homeDir: home, embeddedHost: false })
  const off = await embeddedDefault.handleRpc({ action: 'saveSettings' })
  assert.notEqual(off.ok === false ? off.error.code : '', EMBEDDED_CODE, 'embeddedHost:false 等同 PC')
  await embeddedDefault.dispose()
})

test('B73-R5 内嵌宿主：settings.json 里预先存在的仓库/token 也绝不出现在 getState 或错误体里', async (t) => {
  const { home, service } = await setup(t, true)
  const { statePaths } = await import('../dist/engine/paths.js')
  const paths = statePaths(home)
  await mkdir(paths.root, { recursive: true })
  const markerUrl = 'https://example.invalid/secret-repo.git'
  const markerToken = 'b73-fake-token-not-real'
  await writeFile(path.join(paths.root, 'settings.json'), JSON.stringify({
    repoUrl: markerUrl, platform: 'github', authMode: 'https', deviceId: 'pc-a', branch: 'main',
  }), 'utf8')
  await writeFile(path.join(paths.root, 'credentials.json'), JSON.stringify({ token: markerToken }), 'utf8')

  const state = await service.handleRpc({ action: 'getState' })
  assert.equal(state.ok, true)
  assert.equal(JSON.stringify(state).includes(markerUrl), false, 'embedded getState 不得回显仓库地址')
  assert.equal(JSON.stringify(state).includes(markerToken), false, 'embedded getState 不得回显 token')
  for (const action of ['saveSettings', 'push', 'remoteGetState', 'pairingProvision']) {
    const result = await service.handleRpc({ action })
    assertEmbeddedRefusal(result, action)
    assert.equal(JSON.stringify(result).includes(markerUrl), false)
    assert.equal(JSON.stringify(result).includes(markerToken), false)
  }
})
