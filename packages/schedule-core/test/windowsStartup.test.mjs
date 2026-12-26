import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { startDesktop } from '../../codex-schedule/tray.mjs'

const request = {
  protocolVersion: '2025-06-18',
  clientInfo: { name: 'codex-mcp-client', title: 'Codex', version: '0.180.0' }
}

test('仅在本机 Codex 握手时请求一次静默启动，失败不影响后续请求', async () =>
{
  const calls = []
  const initialize = startDesktop('win32', {}, async quiet =>
  {
    calls.push(quiet)
    throw new Error('没有可用桌面')
  })

  initialize()
  initialize({ protocolVersion: request.protocolVersion })
  initialize({ ...request, clientInfo: { name: 'probe', version: '1' } })
  assert.deepEqual(calls, [])
  initialize(request)
  initialize(request)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, [true])
})

test('过滤非 Windows、远程和自动化来源，插件不再注册会话钩子', () =>
{
  const file = name => new URL('../../codex-schedule/' + name, import.meta.url)
  const config = JSON.parse(readFileSync(file('.mcp.json'), 'utf8')).mcpServers.schedule
  const manifest = JSON.parse(readFileSync(file('.codex-plugin/plugin.json'), 'utf8'))
  const unexpected = () => assert.fail('不应打开托盘')

  assert.equal(manifest.hooks, undefined)
  assert.equal(existsSync(file('hooks/hooks.json')), false)
  assert.equal(existsSync(file('hooks/session.mjs')), false)
  startDesktop('linux', {}, unexpected)(request)
  for (const key of ['CI', 'SSH_CONNECTION', 'SSH_CLIENT', 'CODEX_CI', 'CODEX_NON_INTERACTIVE',
    'GITHUB_ACTIONS', 'CODEX_CLOUD', 'CODEX_AUTOMATION_ID', 'SESSIONNAME'])
  {
    assert.ok(config.env_vars.includes(key))
    startDesktop('win32', { [key]: key === 'SESSIONNAME' ? 'Services' : 'yes' }, unexpected)(request)
  }
})
