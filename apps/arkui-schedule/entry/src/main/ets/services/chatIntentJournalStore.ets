/**
 * b74 / mod-app-chat-intent-model：意图幂等日志的 IO 层。
 *
 * 路径：`<filesDir>/chat-intents.json` —— app 沙箱根目录（仓库工作副本 `<filesDir>/git-repo` 之外），
 * 不进 Git、不进任何上传允许表、不新增 DATA-CONTRACT 路径；跨重启持久。
 *
 * 纪律与既有 journal store 一致：
 * - `load` 永不抛：文件不存在 = 空日志（ok）；读不出 / 坏 JSON / 坏形状 / 重复 id = `ok:false`，
 *   调用方据此 fail-closed（`E_INTENT_JOURNAL_UNAVAILABLE`，零写入），绝不覆盖坏日志；
 * - `append` 永不抛：再次读取现有日志（必须可读可解析），追加并截到有界长度，整串原子替换
 *   （tmp 写 → 回读 → rename → 终态回读）；任何一步失败返回 false，原文件保持旧字节；
 * - 日志只含 id / 指纹 / 目标名称快照 / 结果 id / 时刻，不含标题或正文，更不含 token/URL/路径；
 * - 不打印日志。
 */
import { fileIo as fs } from '@kit.CoreFileKit';
import {
  INTENT_JOURNAL_FILE_NAME,
  appendIntentRecord,
  intentJournalText,
  parseIntentJournal
} from '../model/chatIntent';
import type { ChatIntentRecord } from '../model/chatIntent';

/** 日志读取结果：`ok:false` 时调用方必须停止写入并返回 typed 错误。 */
export interface IntentJournalLoad {
  ok: boolean;
  records: ChatIntentRecord[];
}

/** 目录归一：反斜杠 → 正斜杠、去尾分隔符；非字符串 / 空串 → 空串。 */
function cleanDir(dir: string): string {
  if (typeof dir !== 'string') {
    return '';
  }
  let text: string = dir.replace(/\\/g, '/');
  while (text.length > 1 && text.charAt(text.length - 1) === '/') {
    text = text.slice(0, text.length - 1);
  }
  return text === '/' ? '' : text;
}

export class ChatIntentJournalStore {
  /** 日志的完整路径：`<filesDir>/chat-intents.json`（仓库之外）。 */
  journalPath(filesDir: string): string {
    const dir: string = cleanDir(filesDir);
    if (dir.length === 0) {
      return '';
    }
    return `${dir}/${INTENT_JOURNAL_FILE_NAME}`;
  }

  /** 读日志（只读、永不抛）。文件不存在 = 空日志；任何不可读/坏形状 = ok:false。 */
  load(filesDir: string): IntentJournalLoad {
    try {
      const path: string = this.journalPath(filesDir);
      if (path.length === 0) {
        return { ok: false, records: [] };
      }
      if (!this.fileExists(path)) {
        return { ok: true, records: [] };
      }
      const text: string | null = this.readText(path);
      if (text === null) {
        return { ok: false, records: [] };
      }
      const parsed = parseIntentJournal(text);
      return { ok: parsed.ok, records: parsed.records };
    } catch (error) {
      return { ok: false, records: [] };
    }
  }

  /**
   * 追加一条意图记录（同 intentId 覆盖 / 追加后截到最近 200 条）。
   * 返回 true 只在终态回读逐字节一致之后；任何失败 false，旧文件不动。
   */
  append(filesDir: string, record: ChatIntentRecord): boolean {
    try {
      const path: string = this.journalPath(filesDir);
      if (path.length === 0) {
        return false;
      }
      const current: IntentJournalLoad = this.load(filesDir);
      if (!current.ok) {
        return false;
      }
      const next: ChatIntentRecord[] = appendIntentRecord(current.records, record);
      const text: string = intentJournalText(next);
      if (text.length === 0) {
        return false;
      }
      if (!this.writeTextAtomic(path, text)) {
        return false;
      }
      return this.readTextEquals(path, text);
    } catch (error) {
      return false;
    }
  }

  // ------------------------------------------------------------------ 文件原语（不抛，失败即 false）

  private fileExists(path: string): boolean {
    if (typeof path !== 'string' || path.length === 0) {
      return false;
    }
    try {
      return fs.accessSync(path);
    } catch (error) {
      return false;
    }
  }

  private readText(path: string): string | null {
    if (typeof path !== 'string' || path.length === 0) {
      return null;
    }
    try {
      return fs.readTextSync(path);
    } catch (error) {
      return null;
    }
  }

  private readTextEquals(path: string, text: string): boolean {
    const actual: string | null = this.readText(path);
    return actual !== null && actual === text;
  }

  private removeFile(path: string): void {
    try {
      if (this.fileExists(path)) {
        fs.unlinkSync(path);
      }
    } catch (error) {
      // 残留清理失败不改变调用方看到的结果
    }
  }

  /** tmp 写 → 回读 → rename；任何一步失败都删掉自己的 tmp（正式文件旧字节不动）。 */
  private writeTextAtomic(path: string, text: string): boolean {
    const tmp: string = `${path}.tmp-${Date.now()}`;
    let file: fs.File | null = null;
    try {
      file = fs.openSync(tmp, fs.OpenMode.READ_WRITE | fs.OpenMode.CREATE | fs.OpenMode.TRUNC);
      fs.writeSync(file.fd, text);
      fs.closeSync(file);
      file = null;
    } catch (error) {
      if (file !== null) {
        try {
          fs.closeSync(file);
        } catch (closeError) {
          // 关闭失败也不改变结论
        }
      }
      this.removeFile(tmp);
      return false;
    }
    if (!this.readTextEquals(tmp, text)) {
      this.removeFile(tmp);
      return false;
    }
    try {
      fs.renameSync(tmp, path);
    } catch (error) {
      this.removeFile(tmp);
      return false;
    }
    return true;
  }
}

/** App 级单例（无状态：filesDir 每次由调用方显式传入）。 */
export const intentJournalStore: ChatIntentJournalStore = new ChatIntentJournalStore();
