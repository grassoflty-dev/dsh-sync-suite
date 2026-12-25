import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { matchesSession } from '../../codex-schedule/tray.mjs'

test('只在本地启动与恢复时尝试驻留，忽略探测、压缩、脚本和远程事件', () =>
{
  const file = new URL('../../codex-schedule/hooks/hooks.json', import.meta.url)
  const hook = JSON.parse(readFileSync(file, 'utf8')).hooks
  const matcher = new RegExp(hook.SessionStart[0].matcher)
  const event = { hook_event_name: 'SessionStart', source: 'startup' }

  assert.deepEqual(Object.keys(hook), ['SessionStart'])
  for (const source of ['startup', 'resume', 'fork', 'compact', 'clear', 'other'])
  {
    const allowed = source === 'startup' || source === 'resume'

    assert.equal(matcher.test(source), allowed)
    assert.equal(matchesSession({ ...event, source }, {}), allowed)
  }
  assert.equal(matchesSession({ ...event, hook_event_name: 'UserPromptSubmit' }, {}), false)
  assert.equal(matchesSession(undefined, {}), false)
  for (const key of ['CI', 'SSH_CONNECTION', 'SSH_CLIENT', 'CODEX_CI', 'CODEX_NON_INTERACTIVE',
    'GITHUB_ACTIONS', 'CODEX_CLOUD', 'CODEX_AUTOMATION_ID'])
  {
    assert.equal(matchesSession(event, { [key]: 'yes' }), false)
  }
  assert.equal(matchesSession(event, { SESSIONNAME: 'Services' }), false)
})
