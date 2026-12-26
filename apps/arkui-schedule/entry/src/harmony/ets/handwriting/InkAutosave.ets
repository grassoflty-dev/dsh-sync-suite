import { taskpool } from '@kit.ArkTS';
import { toDraftStrokes, toDraftBoxes, isUsableCanvas } from '../model/draft';
import type { Stroke, StrokeHistory } from '../model/strokeHistory';
import type { RegionBox } from '../model/types';
import { prepareInkBatch, commitInkBatch, discardInkBatch, draftStore } from '../services/draftStore';
import type { InkBatch, InkPiece } from '../services/draftStore';

@Concurrent
function stageInk(batch: InkBatch): InkBatch
{

  return prepareInkBatch(batch);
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
  private saved: Map<string, InkPiece> = new Map<string, InkPiece>();
  private history: StrokeHistory | null = null;
  private width: number = 0;
  private height: number = 0;
  private strokes: Stroke[] = [];
  private fragments: string[] = [];
  private epoch: number = 0;
  private encodingPage: string = '';

  invalidate(): void
  {
    this.epoch++;
    this.saved.clear();
    this.history = null;
    this.clearFragments('');
  }

  private clearFragments(pageId: string): void
  {
    this.encodingPage = pageId;
    this.strokes = [];
    this.fragments = [];
  }

  // 仅缓存最近编码的一页，复用未改变的笔画，首次载入长页时分帧让出输入线程。
  private async encodePage(page: InkPiece, history: StrokeHistory, index: number, epoch: number): Promise<void>
  {
    const source: Stroke[] = [];
    let start: number = Date.now();

    if (this.encodingPage !== page.id)
    {
      this.clearFragments(page.id);
    }
    history.forEachStroke(index, (stroke: Stroke): void =>
    {
      source.push(stroke);
    });
    for (let cursor = 0; cursor < source.length; cursor++)
    {
      const stroke: Stroke = source[cursor];

      if (stroke !== this.strokes[cursor])
      {
        const converted = toDraftStrokes([stroke], this.width, this.height);

        if (converted.length === 0)
        {
          throw new Error('笔画数据无效');
        }
        this.fragments[cursor] = JSON.stringify(converted[0]);
        this.strokes[cursor] = stroke;
      }
      if (cursor % 16 === 15 && Date.now() - start >= 5)
      {
        await new Promise<void>((resolve: () => void) => setTimeout(resolve, 1));
        if (epoch !== this.epoch || history.revisionAt(index) !== page.revision)
        {

          return;
        }
        start = Date.now();
      }
    }
    this.strokes.length = source.length;
    this.fragments.length = source.length;
    page.hasInk = source.length > 0 || page.boxes !== '[]';
    page.text = '{"id":' + JSON.stringify(page.id) + ',"strokes":[' + this.fragments.join(',') +
      '],"boxes":' + page.boxes + '}';
  }

  // 仅提交完整一致的版本。用户退出、旋转或显式保存后，迟到的后台结果不能覆盖新草稿。
  async save(key: string, source: InkSource, objects: string, current: () => boolean,
    stillOpen: () => boolean = current): Promise<boolean>
  {
    const history: StrokeHistory = source.history;
    const ids: string[] = source.pageIds.slice();
    const batch: InkBatch = {
      key: key, path: draftStore.draftPath(key), token: Date.now() + '-' + Math.floor(Math.random() * 100000000),
      canvas: { w: source.canvasW, h: source.canvasH }, current: source.current, updatedAt: Date.now(),
      objects: objects, pages: [], staged: [], keep: []
    };
    let epoch: number;
    let result: InkBatch;

    if (!isUsableCanvas(source.canvasW, source.canvasH) || !ids.length || ids.length !== history.pageCount())
    {
      throw new Error('画布未就绪');
    }
    if (history !== this.history || this.width !== source.canvasW || this.height !== source.canvasH)
    {
      this.invalidate();
      this.history = history;
      this.width = source.canvasW;
      this.height = source.canvasH;
    }
    epoch = this.epoch;
    for (let index = 0; index < ids.length; index++)
    {
      const id: string = ids[index];
      const saved: InkPiece | undefined = this.saved.get(id);
      const boxes: string = JSON.stringify(toDraftBoxes(source.regionsAt(index)));
      const revision: number = history.revisionAt(index);
      const page: InkPiece = {
        id: id, revision: revision, boxes: boxes, text: '', hasInk: false, bytes: 0, digest: ''
      };

      if (saved !== undefined && saved.revision === revision && saved.boxes === boxes)
      {
        batch.pages.push(saved);
        continue;
      }
      await this.encodePage(page, history, index, epoch);
      if (!page.text || epoch !== this.epoch || !current() || source.canvasW !== this.width ||
        source.canvasH !== this.height)
      {

        return false;
      }
      batch.pages.push(page);
    }
    if (!objects && !batch.pages.some((page: InkPiece) => page.hasInk))
    {
      draftStore.deleteDraftSync(key);
      this.invalidate();

      return true;
    }
    result = await taskpool.execute(stageInk, batch) as InkBatch;
    if (epoch !== this.epoch || !stillOpen())
    {
      discardInkBatch(result);

      return false;
    }
    commitInkBatch(result);
    this.saved.clear();
    for (const saved of result.pages)
    {
      this.saved.set(saved.id, saved);
    }

    return true;
  }
}
