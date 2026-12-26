import { readDesktopDay, readDesktopSnapshot } from './lib/calendar.mjs'
import { ScheduleError } from './lib/repository.mjs'

/** 请求和结果只经过父子进程管道。禁止输出 Git 原始错误或命令行参数。 */
async function main()
{
  let input = ''

  try
  {
    for await (const chunk of process.stdin.setEncoding('utf8'))
    {
      input += chunk
      if (input.length > 256)
      {
        throw new ScheduleError('日期或空间参数过长。')
      }
    }

    const args = JSON.parse(input.trim())
    const signal = AbortSignal.timeout(60000)

    if (args?.snapshot === true && Object.keys(args).length === 1)
    {
      return await readDesktopSnapshot(signal)
    }

    return await readDesktopDay(args, signal)
  }
  catch (error)
  {
    if (['EPERM', 'EACCES', 'ENOSPC'].includes(error.code))
    {

      return { error: '请检查用户临时目录的写权限和磁盘空间，再从受信任的本地目录打开。' }
    }

    return { error: error instanceof ScheduleError ? error.message : '读取失败，请检查网络或 Git 配置。' }
  }
}

process.stdout.write(JSON.stringify(await main()))
