import { createInterface } from 'node:readline'
import { invoke, tools } from './lib/calendar.mjs'
import { ScheduleError } from './lib/repository.mjs'

const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
const pending = new Map()

function send(id, payload)
{
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...payload }) + '\n')
}

async function respond(request)
{
  const { id, method, params } = request ?? {}
  const controller = new AbortController()
  let value
  let message

  if (method === 'notifications/cancelled')
  {
    pending.get(params?.requestId)?.abort()
  }
  if (id === undefined)
  {

    return
  }
  if (method === 'initialize')
  {
    send(id, { result: {
      protocolVersion: versions.includes(params?.protocolVersion) ? params.protocolVersion : versions[0],
      capabilities: { tools: {} }, serverInfo: { name: 'git-schedule', version: '1.0.0' }
    } })
  }
  else if (method === 'ping')
  {
    send(id, { result: {} })
  }
  else if (method === 'tools/list')
  {
    send(id, { result: { tools } })
  }
  else if (method === 'tools/call')
  {
    pending.set(id, controller)
    try
    {
      value = await invoke(params?.name, params?.arguments, controller.signal)
      send(id, { result: { content: [{ type: 'text', text: JSON.stringify(value) }] } })
    }
    catch (error)
    {
      message = error instanceof ScheduleError ? error.message : '日程操作失败，请检查配置。'
      send(id, { result: { isError: true, content: [{ type: 'text', text: message }] } })
    }
    finally
    {
      pending.delete(id)
    }
  }
  else
  {
    send(id, { error: { code: -32601, message: 'Method not found' } })
  }
}

input.on('line', line =>
{
  try
  {
    void respond(JSON.parse(line))
  }
  catch
  {
    send(null, { error: { code: -32700, message: 'Parse error' } })
  }
})
