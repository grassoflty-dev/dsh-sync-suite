import { withRepository } from './lib/repository.mjs'

try
{
  process.exitCode = await withRepository(({ initialized }) => initialized ? 0 : 2)
}
catch
{
  process.exitCode = 1
}
