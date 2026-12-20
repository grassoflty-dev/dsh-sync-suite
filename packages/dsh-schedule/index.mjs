import { invoke, tools } from './lib/calendar.mjs'
import { ScheduleError } from './lib/repository.mjs'
import { settingsHandler, settingsPath } from './settings.mjs'

export const inject = ['tools']

export function apply(ctx)
{
  ctx.inject?.(['connection'], webCtx =>
  {
    if (webCtx.connection.fetch)
    {
      webCtx.effect(() => webCtx.connection.fetch.register({
        path: settingsPath, methods: ['POST'], requestBody: 'buffered', fetch: settingsHandler()
      }))
    }
  })
  for (const { name, description, inputSchema } of tools)
  {
    ctx.tools.register({
      name, description, parameters: inputSchema, timeoutMs: 120000,
      output: {
        schema: { type: 'object', properties: {}, additionalProperties: true },
        render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }]
      },
      async execute(args, exec)
      {
        try
        {

          return await invoke(name, args, exec?.signal)
        }
        catch (error)
        {
          const message = error instanceof ScheduleError ? error.message : '日程操作失败，请检查配置。'

          throw new Error(message)
        }
      }
    })
  }
}
