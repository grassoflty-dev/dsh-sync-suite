import { hilog } from '@kit.PerformanceAnalysisKit';
import { DEBUG } from 'BuildProfile';

class PressureRange
{
  count: number = 0;
  minimum: number = Number.MAX_VALUE;
  maximum: number = 0;

  add(value: number | undefined): void
  {
    if (value !== undefined && Number.isFinite(value) && value > 0)
    {
      this.count++;
      this.minimum = Math.min(this.minimum, value);
      this.maximum = Math.max(this.maximum, value);
    }
  }

  summary(): string
  {

    return this.count ? this.count + '/' + this.minimum.toFixed(5) + '/' + this.maximum.toFixed(5) : '0';
  }
}

class InkWindow
{
  down: number = 0;
  move: number = 0;
  up: number = 0;
  cancel: number = 0;
  pen: number = 0;
  finger: number = 0;
  blocked: number = 0;
  rejected: number = 0;
  orphan: number = 0;
  mismatch: number = 0;
  stale: number = 0;
  samples: number = 0;
  changes: number = 0;
  boosted: number = 0;
  frameCount: number = 0;
  frameWait: number = 0;
  handler: number = 0;
  inputGap: number = 0;
  stampGap: number = 0;
  saves: number = 0;
  saveTime: number = 0;
  event: PressureRange = new PressureRange();
  touch: PressureRange = new PressureRange();
  hardware: PressureRange = new PressureRange();
  force: PressureRange = new PressureRange();
}

/** 仅调试包按秒汇总计数、压力和耗时。不保留坐标、笔画、页面标识或文本。 */
class InkProbe
{
  enabled: boolean = false;
  stats: InkWindow = new InkWindow();
  private timer: number = -1;
  private tick: number = 0;
  private lastInput: number = 0;
  private lastStamp: number = 0;
  private pending: number = 0;
  private saving: number = 0;
  private active: boolean = false;

  readonly draw = (): void =>
  {
    if (this.pending > 0)
    {
      this.stats.frameCount++;
      this.stats.frameWait = Math.max(this.stats.frameWait, Date.now() - this.pending);
      this.pending = 0;
    }
  };

  start(): boolean
  {
    if (!DEBUG || this.timer !== -1)
    {

      return false;
    }
    this.enabled = true;
    this.tick = Date.now();
    this.timer = setInterval(() => this.report(), 1000);

    return true;
  }

  stop(): void
  {
    if (this.timer !== -1)
    {
      clearInterval(this.timer);
      this.report();
      this.timer = -1;
    }
    this.enabled = false;
    this.active = false;
    this.pending = 0;
    this.lastInput = 0;
    this.lastStamp = 0;
    this.saving = 0;
    this.stats = new InkWindow();
  }

  input(event: TouchEvent): void
  {
    const now: number = Date.now();
    const stats: InkWindow = this.stats;

    if (event.type === TouchType.Down)
    {
      stats.down++;
      this.active = true;
    }
    else if (event.type === TouchType.Move)
    {
      stats.move++;
      if (this.active && this.lastInput)
      {
        stats.inputGap = Math.max(stats.inputGap, now - this.lastInput);
        if (event.timestamp > this.lastStamp && this.lastStamp > 0)
        {
          stats.stampGap = Math.max(stats.stampGap, Math.round((event.timestamp - this.lastStamp) / 1000000));
        }
      }
    }
    else
    {
      this.active = false;
      if (event.type === TouchType.Up)
      {
        stats.up++;
      }
      else
      {
        stats.cancel++;
      }
    }
    if (event.sourceTool === SourceTool.Pen)
    {
      stats.pen++;
    }
    if (event.sourceTool === SourceTool.Finger)
    {
      stats.finger++;
    }
    this.lastInput = now;
    this.lastStamp = event.timestamp;
    stats.event.add(event.pressure);
    if (event.touches && event.touches.length === 1)
    {
      stats.hardware.add(event.touches[0].pressure);
    }
  }

  finishInput(): void
  {
    this.stats.handler = Math.max(this.stats.handler, Date.now() - this.lastInput);
  }

  segment(changed: boolean): void
  {
    this.stats.samples++;
    if (changed)
    {
      this.stats.changes++;
    }
    if (this.pending === 0)
    {
      this.pending = Date.now();
    }
  }

  save(start: boolean): void
  {
    if (start)
    {
      this.stats.saves++;
      this.saving = Date.now();
    }
    else if (this.saving)
    {
      this.stats.saveTime = Date.now() - this.saving;
      this.saving = 0;
    }
  }

  private report(): void
  {
    const now: number = Date.now();
    const stats: InkWindow = this.stats;
    const elapsed: number = now - this.tick;
    const wait: number = this.pending ? now - this.pending : 0;
    const saving: number = this.saving ? now - this.saving : 0;

    this.tick = now;
    if (stats.down + stats.up + stats.move + stats.cancel + stats.saves + stats.saveTime === 0 &&
      !this.saving && (!this.lastInput || now - this.lastInput > 6000))
    {

      return;
    }
    hilog.info(0x0000, 'InkProbe', '%{public}s',
      'v53 ms=' + elapsed + ' d/m/u/c=' + stats.down + '/' + stats.move + '/' + stats.up + '/' + stats.cancel +
      ' pen/finger=' + stats.pen + '/' + stats.finger + ' block/reject/orphan/id/stale=' +
      stats.blocked + '/' + stats.rejected + '/' + stats.orphan + '/' + stats.mismatch + '/' + stats.stale +
      ' ev=' + stats.event.summary() + ' touch=' + stats.touch.summary() +
      ' raw=' + stats.hardware.summary() + ' hist=' + stats.force.summary() +
      ' seg/change/boost=' + stats.samples + '/' + stats.changes + '/' + stats.boosted +
      ' gap/stamp/handler=' + stats.inputGap + '/' + stats.stampGap + '/' + stats.handler +
      ' frames/wait=' + stats.frameCount + '/' + Math.max(wait, stats.frameWait) +
      ' saves/running/done=' + stats.saves + '/' + saving + '/' + stats.saveTime);
    this.stats = new InkWindow();
  }
}

export const inkProbe: InkProbe = new InkProbe();
