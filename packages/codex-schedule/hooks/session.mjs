import { launch, matchesSession } from '../tray.mjs'

// 只解析触发类型，不记录会话、工作目录或对话内容，失败不阻断 Codex。
async function start()
{
  let input = ''

  try
  {
    for await (const part of process.stdin.setEncoding('utf8'))
    {
      input += part
      if (input.length > 65536)
      {

        return
      }
    }
    if (matchesSession(JSON.parse(input), process.env))
    {
      await launch(true)
    }
  }
  catch
  {

    return
  }
}

await start()
