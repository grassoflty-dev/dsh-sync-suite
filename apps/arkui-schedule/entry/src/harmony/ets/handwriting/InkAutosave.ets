import { collections, taskpool } from '@kit.ArkTS';
import { toDraftStrokes, toDraftBoxes, isUsableCanvas } from '../model/draft';
import type { DraftStroke } from '../model/draft';
import type { Stroke, StrokeHistory } from '../model/strokeHistory';
import type { RegionBox } from '../model/types';
import { serializePageObjects } from '../model/pageObjects';
import type { ObjectsByPage } from '../model/pageObjects';
import { prepareInkBatch, commitInkBatch, discardInkBatch, deleteInkAtPath, draftStore } from '../services/draftStore';
import type { InkBatch, InkPiece } from '../services/draftStore';

interface InkSlice
{
  width: number;
  height: number;
  strokes: Stroke[];
  continuation: boolean;
  prefix: number;
  fragments: collections.Array<string>;
}

interface InkPage
{
  fragments: collections.Array<string>;
  boxes: RegionBox[];
}

interface InkWork
{
  batch: InkBatch;
  pages: InkPage[];
  objects: ObjectsByPage | null;
}

interface InkSnapshot
{
  strokes: Stroke[];
  fragments: collections.Array<string>;
  saved: InkPiece;
}

interface InkCommit
{
  batch: InkBatch;
  gate: Int32Array;
  publish: boolean;
}

/** 分批编码。首批只复制仍有效的前缀，旧版本保留到新清单提交成功。 */
@Concurrent
function encodeInk(slice: InkSlice): collections.Array<string>
{
  const output: collections.Array<string> = slice.prefix < 0 ?
    slice.fragments : slice.fragments.slice(0, slice.prefix);
  const encoded: DraftStroke[] = toDraftStrokes(slice.strokes, slice.width, slice.height);

  if (encoded.length !== slice.strokes.length)
  {
    throw new Error('笔画数据无效');
  }
  for (const stroke of encoded)
  {
    if (slice.continuation)
    {
      const previous: DraftStroke = JSON.parse(output[output.length - 1]) as DraftStroke;

      previous.points = previous.points.concat(stroke.points);
      output[output.length - 1] = JSON.stringify(previous);
    }
    else
    {
      output.push(JSON.stringify(stroke));
    }
  }

  return output;
}

/** 共享容器仅在后台读取和拼接，返回的清单不携带正文。 */
@Concurrent
function stageInk(work: InkWork): InkBatch
{
  const batch: InkBatch = work.batch;

  batch.objects = work.objects ? serializePageObjects(work.objects) : '';
  for (let index = 0; index < work.pages.length; index++)
  {
    const source: InkPage = work.pages[index];
    const page: InkPiece = batch.pages[index];
    const boxes: string = JSON.stringify(toDraftBoxes(source.boxes));

    if (!page.digest || page.boxes !== boxes)
    {
      page.boxes = boxes;
      page.hasInk = source.fragments.length > 0 || boxes !== '[]';
      page.text = '{"id":' + JSON.stringify(page.id) + ',"strokes":[' + source.fragments.join(',') +
        '],"boxes":' + boxes + '}';
    }
  }
  if (!batch.objects && !batch.pages.some((page: InkPiece) => page.hasInk))
  {
    batch.pages = [];

    return batch;
  }

  return prepareInkBatch(batch);
}

/** 只有仍有效的会话可进入发布区。临时文件写入、校验和哈希均在进入前完成。 */
@Concurrent
function publishInk(commit: InkCommit): boolean
{
  const gate: Int32Array = commit.gate;
  const batch: InkBatch = commit.batch;

  if (!commit.publish || Atomics.compareExchange(gate, 0, 0, 1) !== 0)
  {
    discardInkBatch(batch);

    return false;
  }
  try
  {
    if (batch.pages.length === 0)
    {
      deleteInkAtPath(batch.path);
    }
    else
    {
      commitInkBatch(batch);
    }

    return true;
  }
  finally
  {
    Atomics.store(gate, 0, 2);
    Atomics.notify(gate, 0);
  }
}

export interface InkSource
{
  history: StrokeHistory;
  canvasW: number;
  canvasH: number;
  current: number;
  pageIds: string[];
  regionsAt(index: number): RegionBox[];
}

export class InkAutosave
{
  private saved: Map<string, InkSnapshot> = new Map<string, InkSnapshot>();
  private history: StrokeHistory | null = null;
  private width: number = 0;
  private height: number = 0;
  private epoch: number = 0;
  private gate: Int32Array | null = null;

  /** 仅显式保存和离开时可能遇到正在提交的清单，绝不等待后台压缩、哈希或写入正文。 */
  invalidate(): boolean
  {
    const gate: Int32Array | null = this.gate;

    this.epoch++;
    this.saved.clear();
    this.history = null;
    if (gate && Atomics.compareExchange(gate, 0, 0, 2) === 1)
    {
      Atomics.wait(gate, 0, 1, 500);
      if (Atomics.load(gate, 0) === 1)
      {

        return false;
      }
    }
    this.gate = null;

    return true;
  }

  /** 历史只在栈尾增删，重新落笔会创建新笔画，故同一引用必定有相同前缀。 */
  private commonPrefix(strokes: Stroke[], previous: Stroke[]): number
  {
    let first: number = 0;
    let end: number = Math.min(strokes.length, previous.length);

    while (first < end)
    {
      const middle: number = Math.floor((first + end) / 2);

      if (strokes[middle] === previous[middle])
      {
        first = middle + 1;
      }
      else
      {
        end = middle;
      }
    }

    return first;
  }

  /** 单次结构化复制最多 32 笔、2048 点。超长单笔按采样点分片且不传回放专用线宽。 */
  private async encodePage(page: InkSnapshot, prefix: number, epoch: number): Promise<void>
  {
    let cursor: number = prefix;
    let offset: number = 0;
    let first: boolean = true;

    do
    {
      const slice: InkSlice = {
        width: this.width, height: this.height, strokes: [], continuation: offset > 0,
        prefix: first ? prefix : -1, fragments: page.fragments
      };
      let remaining: number = 2048;

      while (cursor < page.strokes.length && slice.strokes.length < 32 && remaining > 0)
      {
        const stroke: Stroke = page.strokes[cursor];
        const end: number = Math.min(stroke.points.length, offset + remaining);

        if (end < stroke.points.length && slice.strokes.length > 0)
        {
          break;
        }
        slice.strokes.push({
          points: stroke.points.slice(offset, end), color: stroke.color, width: stroke.width,
          brush: stroke.brush, erase: stroke.erase
        });
        remaining -= end - offset;
        if (end < stroke.points.length)
        {
          offset = end;
          break;
        }
        cursor++;
        offset = 0;
        if (slice.continuation)
        {
          break;
        }
      }
      page.fragments = await taskpool.execute(encodeInk, slice) as collections.Array<string>;
      first = false;
    }
    while (cursor < page.strokes.length && epoch === this.epoch);
  }

  /** 一次截取稳定的笔画引用，后台运行时新增的笔画由下一轮保存，切页不会改变本批次页序。 */
  async save(key: string, source: InkSource, objects: ObjectsByPage | null, current: () => boolean,
    stillOpen: () => boolean = current): Promise<boolean>
  {
    const history: StrokeHistory = source.history;
    const ids: string[] = source.pageIds.slice();
    const batch: InkBatch = {
      key: key, path: draftStore.draftPath(key), token: Date.now() + '-' + Math.floor(Math.random() * 100000000),
      canvas: { w: source.canvasW, h: source.canvasH }, current: source.current, updatedAt: Date.now(),
      objects: '', pages: [], staged: [], keep: []
    };
    const work: InkWork = { batch: batch, pages: [], objects: objects };
    const snapshots: InkSnapshot[] = [];
    const prefixes: number[] = [];
    const gate: Int32Array = new Int32Array(new SharedArrayBuffer(4));
    let epoch: number;
    let result: InkBatch;
    let commit: InkCommit;
    let published: boolean;

    if (!current() || this.gate !== null)
    {

      return false;
    }
    if (!isUsableCanvas(source.canvasW, source.canvasH) || !ids.length || ids.length !== history.pageCount())
    {
      throw new Error('画布未就绪');
    }
    if (history !== this.history || this.width !== source.canvasW || this.height !== source.canvasH)
    {
      if (!this.invalidate())
      {

        return false;
      }
      this.history = history;
      this.width = source.canvasW;
      this.height = source.canvasH;
    }
    epoch = this.epoch;
    this.gate = gate;
    try
    {
      for (let index = 0; index < ids.length; index++)
      {
        const id: string = ids[index];
        const previous: InkSnapshot | undefined = this.saved.get(id);
        const revision: number = history.revisionAt(index);
        const unchanged: boolean = previous !== undefined && previous.saved.revision === revision;
        const strokes: Stroke[] = unchanged && previous ? previous.strokes : history.snapshotForDraft(index);
        const page: InkPiece = unchanged && previous ? previous.saved : {
          id: id, revision: revision, boxes: '', text: '', hasInk: false, bytes: 0, digest: ''
        };
        const fragments: collections.Array<string> = previous ? previous.fragments : new collections.Array<string>();

        snapshots.push({ strokes: strokes, fragments: fragments, saved: page });
        prefixes.push(unchanged ? -1 : previous ? this.commonPrefix(strokes, previous.strokes) : 0);
        batch.pages.push(page);
        work.pages.push({ fragments: fragments, boxes: source.regionsAt(index).slice() });
      }
      for (let index = 0; index < snapshots.length; index++)
      {
        if (prefixes[index] >= 0)
        {
          await this.encodePage(snapshots[index], prefixes[index], epoch);
          if (epoch !== this.epoch || !stillOpen() || source.canvasW !== this.width ||
            source.canvasH !== this.height || source.history !== history)
          {

            return false;
          }
          work.pages[index].fragments = snapshots[index].fragments;
        }
      }
      result = await taskpool.execute(stageInk, work) as InkBatch;
      commit = { batch: result, gate: gate, publish: epoch === this.epoch && stillOpen() };
      published = await taskpool.execute(publishInk, commit) as boolean;
      if (!published || epoch !== this.epoch)
      {

        return false;
      }
      this.saved.clear();
      for (let index = 0; index < result.pages.length; index++)
      {
        snapshots[index].saved = result.pages[index];
        this.saved.set(result.pages[index].id, snapshots[index]);
      }

      return true;
    }
    finally
    {
      if (this.gate === gate)
      {
        this.gate = null;
      }
    }
  }
}
