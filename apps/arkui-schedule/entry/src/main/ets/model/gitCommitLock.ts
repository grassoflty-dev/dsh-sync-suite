/**
 * 阶段判别（mod-app-git-commit-atomic）：ArkTS 的流分析看不到异步回调里对 stage 的赋值，
 * 在 catch 里直接写 `stage === 'push'` 会报「'commit' 与 'push' 无重叠」。
 * 经**参数位置**读取可保留完整的 'commit' | 'push' 联合（实参 'commit' 是联合成员），
 * 既不必放宽成 string，也不会让两个写口各自复制一份判定而漂移。
 */
export function isPushStage(stage: 'commit' | 'push'): boolean {
  return stage === 'push';
}

/** 实例级串行闸：一个 runner 持有一个；所有调用方经 run() 进入同一临界区。 */
export class GitCommitLock {
  /** 串行尾：任何 settle 都归一成已兑现，保证队列永远向前。 */
  private tail: Promise<void> = Promise.resolve();

  /** 当前在临界区内执行的任务数（只读观测值，供测试证明没有两个写者重叠）。 */
  private activeTasks: number = 0;

  /** 只读：当前在闸内执行的任务数（不改变闸状态）。 */
  active(): number {
    return this.activeTasks;
  }

  /**
   * 在闸内执行 task。调用方必须把 add → commit → push 全部包进同一个闭包。
   * task 抛错时原样把错误交还调用方，但计数与尾巴都在 finally / 归一回调里收口，
   * 失败路径同样释放闸。
   */
  run<T>(task: () => Promise<T>): Promise<T> {
    const guarded: () => Promise<T> = async (): Promise<T> => {
      this.activeTasks += 1;
      try {
        return await task();
      } finally {
        this.activeTasks -= 1;
      }
    };
    const result: Promise<T> = this.tail.then(guarded, guarded);
    this.tail = result.then(
      (): void => {},
      (): void => {}
    );
    return result;
  }
}
