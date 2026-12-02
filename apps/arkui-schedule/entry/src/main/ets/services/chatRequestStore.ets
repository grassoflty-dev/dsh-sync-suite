/**
 * 云端会话「新建请求」的存储层（b35）：把平板上的「新建云端对话」写成共享仓库里的一个请求文件。
 *
 * 机制（没有服务器、没有手动同步按钮）：两台设备本来就共用同一个 Git 仓库，
 * 平板把请求写进自己的工作副本，随既有 v2 同步周期 commit/push；电脑端插件在它的 5 分钟周期里
 * 拉取、创建会话、写回一条 ack。**两个文件、两个写者，绝不同一文件**：
 * ```
 * <filesDir>/git-repo/
 *   chat-requests/<requestId>.json       ← 只由本层（平板）写：新建 = 新文件，取消 = 原地重写
 *   chat-requests/<requestId>.ack.json   ← 只由电脑端插件写（写一次，永不重写；本层只读）
 * ```
 * 目录里不允许有第三种文件、不允许子目录（CONTRACT §0）。
 *
 * 五条约定：
 * 1. **复用 chatStore 的目录约定**（`<filesDir>/git-repo`），绝不调 `GitSyncService.getRepoRoot()`
 *    ——那个方法会 `mkdirp`，属于写副作用；本层读路径只拼路径 + 读文件；
 * 2. **设备过滤是 fail-closed**：`entries()` 只返回 `deviceId` 与本机一致的行，别的设备写的请求
 *    既不显示、也不可取消；`cancel()` 追加同一判据（见 `ownDeviceId`）；
 * 3. **不猜、不造行**：文件名不是 `<合法 id>.json`、JSON 解析失败、`requestId` 与文件名不一致，
 *    一律静默跳过（宁可少一行，也不凭空渲染一条请求）；
 * 4. **写就一次写完**：tmp 写 → 回读校验 → rename（照抄 `chatStore.writeHideText`）；
 *    任何一步失败都返回 typed 中文原因「请求没有写成功，没有创建任何东西」，绝不留半个文件、不报假成功；
 * 5. 空目录 / 目录不存在不是错误：`entries()` 给空数组，组件据此不渲染「新建请求」区块。
 *
 * `kickCycle()` 不是用户可见的「同步」控件：它跑的就是 App 每次保存后已经在跑的那条后台周期
 * （同一把单飞闸 `globalRefreshCoordinator` + 同一个 `syncProtocolStore.runConfiguredCycle()`），
 * 只为了让刚写的请求尽早出发；失败一律吞掉，既不 toast 也不抛给页面。
 *
 * 标题 / 上限 / 过期 / 文案的全部规则都在纯模型 `model/chatRequest.ts`（另一条 lane 维护），
 * 本层不重写任何一句用户可见的句子，只负责落盘与 errno 收敛。
 */
import { fileIo as fs } from '@kit.CoreFileKit';
import { common } from '@kit.AbilityKit';
import {
  CHAT_REQUESTS_DIR, buildCancelledText, buildRequestText, createRefusal, entryOf, isChatRequestFileName,
  isChatRequestId, newChatRequestId, parseAck, parseRequest, titleProblem
} from '../model/chatRequest';
import type { ChatAckDoc, ChatRequestDoc, ChatRequestEntry } from '../model/chatRequest';
import { globalRefreshCoordinator } from '../model/homeGlobalRefresh';
import type { RefreshCycleResult } from '../model/homeGlobalRefresh';
import { bindBridgeRunner } from './gitRunner';
import { syncProtocolStore } from './syncProtocolStore';
import { syncStatusStore } from './syncStatusStore';

/** 仓库工作副本根目录名（与 `chatStore` 同一个约定）。 */
const REPO_DIR_NAME: string = 'git-repo';

/** 请求文件后缀；ack 文件是「请求名 + ACK_SUFFIX」。 */
const REQUEST_SUFFIX: string = '.json';
const ACK_SUFFIX: string = '.ack.json';

/** 生成请求 id 时最多重试几次（撞名概率极低，5 次足够且必然终止）。 */
const ID_MAX_TRIES: number = 5;

/** 十六进制字母表（只取小写：id 必须匹配 `^cr-[0-9a-f]{16}$`）。 */
const HEX_DIGITS: string = '0123456789abcdef';

/** 写失败唯一文案（CONTRACT §3）：没有写成功，也没有创建任何东西。 */
const REASON_WRITE: string = '请求没有写成功，没有创建任何东西';

/** ack 已存在 ⇒ 电脑已经开始处理，终态不可撤回（ack 写一次即终局）。 */
const REASON_ACKED: string = '电脑已经开始处理，不能取消';

/** 本机 deviceId 的合法长度上界（CONTRACT §1：1..32）。 */
const DEVICE_ID_MAX_LENGTH: number = 32;

/** 一次存储操作的结果：成功时 `reason` 为空串，失败时是 typed 中文原因（绝不夹带原始错误）。 */
export interface ChatRequestOutcome {
  ok: boolean;
  reason: string;
}

/** 16 位小写十六进制随机串（请求 id 不是密钥：`Math.random` 足够，撞名由 ID_MAX_TRIES 兜住）。 */
function randomHex16(): string {
  let text: string = '';
  for (let index = 0; index < 16; index++) {
    const at: number = Math.floor(Math.random() * 16);
    text += HEX_DIGITS.charAt(at);
  }
  return text;
}

/** 文件名 `<id>.json` → id；不是请求文件时返回空串（调用方据此跳过）。 */
function idOfRequestFileName(name: string): string {
  if (!isChatRequestFileName(name)) {
    return '';
  }
  if (name.length <= REQUEST_SUFFIX.length) {
    return '';
  }
  return name.slice(0, name.length - REQUEST_SUFFIX.length);
}

export class ChatRequestStore {
  /** 应用文件目录（页面 `aboutToAppear` 用 `context.filesDir` 预置；未预置时自己 `getContext()`）。 */
  private filesDir: string = '';

  /**
   * 最近一次调用方声明的本机 deviceId（`entries()` / `create()` 传入）。
   *
   * 只用于 `cancel()` 的 fail-closed 复核：取消接口只收 requestId（签名冻结），
   * 所以「别的设备的请求不能被这里取消」这条约束要靠同一份视图来落实——
   * 行只可能从 `entries(deviceId)` 的过滤结果里点出来，取消前再比一次磁盘上的 deviceId。
   * 还没走过任何一次 `entries()` 时为空串，此时不额外拦（那条路径在界面上不可达）。
   */
  private ownDeviceId: string = '';

  /** 预置 filesDir（幂等；由页面传入，避免服务层依赖页面生命周期）。 */
  prepare(context: object): void {
    try {
      const abilityContext: common.UIAbilityContext = context as common.UIAbilityContext;
      const dir: string = abilityContext.filesDir;
      if (typeof dir === 'string' && dir.length > 0) {
        this.filesDir = dir.replace(/\\/g, '/');
      }
    } catch (error) {
      // 拿不到 context 时保持原值：`repoRoot()` 会再试一次 getContext()（永不抛给页面）
    }
  }

  /** 是否已经拿到应用文件目录（页面据此决定要不要提示「存储未就绪」）。 */
  isReady(): boolean {
    return this.filesDir.length > 0 || this.repoRoot().length > 0;
  }

  /** 仓库工作副本根：`<filesDir>/git-repo`；拿不到 filesDir 时返回空串（后续一切当「无数据」）。 */
  private repoRoot(): string {
    if (this.filesDir.length === 0) {
      try {
        const context: common.UIAbilityContext = getContext() as common.UIAbilityContext;
        const dir: string = context.filesDir;
        if (typeof dir === 'string' && dir.length > 0) {
          this.filesDir = dir.replace(/\\/g, '/');
        }
      } catch (error) {
        this.filesDir = '';
      }
    }
    if (this.filesDir.length === 0) {
      return '';
    }
    return `${this.filesDir}/${REPO_DIR_NAME}`;
  }

  /** `chat-requests/` 目录（读路径不创建；不存在时读操作自然得到空态）。 */
  private requestsDir(): string {
    const root: string = this.repoRoot();
    return root.length > 0 ? `${root}/${CHAT_REQUESTS_DIR}` : '';
  }

  /** 文件 / 目录是否存在（`fs.accessSync` 抛异常一律归一成 false）。 */
  private fileExists(path: string): boolean {
    if (path.length === 0) {
      return false;
    }
    try {
      return fs.accessSync(path);
    } catch (error) {
      return false;
    }
  }

  // ------------------------------------------------------------------ 读

  /**
   * 列出**本机**的请求（ack 优先级最高，见 `model/chatRequest.entryOf`）。
   *
   * - 目录不存在（还没同步过仓库 / 还没建过请求）→ `[]`，空态不是错误；
   * - 坏文件（读不出、JSON 坏、id 与文件名不一致）静默跳过：绝不凭空造一行；
   * - 只返回 `deviceId` 一致的行；排序 = `createdAt` 倒序，同刻按 `requestId` 升序（确定性）。
   */
  async entries(deviceId: string, nowMs: number): Promise<ChatRequestEntry[]> {
    this.ownDeviceId = deviceId;
    try {
      const dir: string = this.requestsDir();
      if (dir.length === 0) {
        return [];
      }
      let names: string[] = [];
      try {
        names = fs.listFileSync(dir);
      } catch (error) {
        // ENOENT 与其它 IO 错误都当「没有请求」：本区块是加法信息，读不到就不渲染
        return [];
      }
      const rows: ChatRequestEntry[] = [];
      for (let index = 0; index < names.length; index++) {
        const id: string = idOfRequestFileName(names[index]);
        if (id.length === 0 || !isChatRequestId(id)) {
          continue;
        }
        const requestPath: string = `${dir}/${id}${REQUEST_SUFFIX}`;
        let request: ChatRequestDoc | null = null;
        try {
          request = parseRequest(fs.readTextSync(requestPath));
        } catch (error) {
          request = null;
        }
        // requestId 必须等于文件名：两条事实对不上时宁可少一行，也不渲染一条可疑请求
        if (request === null || request.requestId !== id) {
          continue;
        }
        const ack: ChatAckDoc | null = this.readAck(dir, id);
        const entry: ChatRequestEntry = entryOf(request, ack, nowMs);
        if (entry.deviceId !== deviceId) {
          continue; // fail-closed：别的设备的请求不显示、也不可取消
        }
        rows.push(entry);
      }
      rows.sort((left: ChatRequestEntry, right: ChatRequestEntry): number => {
        if (left.createdAt !== right.createdAt) {
          return right.createdAt - left.createdAt;
        }
        if (left.requestId === right.requestId) {
          return 0;
        }
        return left.requestId < right.requestId ? -1 : 1;
      });
      return rows;
    } catch (error) {
      return [];
    }
  }

  /** 读一条 ack（不存在 / 读不出 / id 对不上都返回 null：ack 只是可选的第二事实）。 */
  private readAck(dir: string, id: string): ChatAckDoc | null {
    const path: string = `${dir}/${id}${ACK_SUFFIX}`;
    if (!this.fileExists(path)) {
      return null;
    }
    try {
      const ack: ChatAckDoc | null = parseAck(fs.readTextSync(path));
      if (ack === null || ack.requestId !== id) {
        return null;
      }
      return ack;
    } catch (error) {
      return null;
    }
  }

  // ------------------------------------------------------------------ 写

  /**
   * 新建一条请求：先过 `titleProblem`，再过 `createRefusal`（最多 5 条 pending），
   * 再生成一个不撞名的 id，最后 tmp 写 + 回读 + rename。
   *
   * 任何一步不满足都**不写盘**并返回 typed 原因：拒绝就是拒绝，绝不留下半条请求、也不报假成功。
   */
  async create(title: string, deviceId: string): Promise<ChatRequestOutcome> {
    try {
      const problem: string = titleProblem(title);
      if (problem.length > 0) {
        return { ok: false, reason: problem };
      }
      const nowMs: number = Date.now();
      const existing: ChatRequestEntry[] = await this.entries(deviceId, nowMs);
      const refusal: string = createRefusal(existing, nowMs);
      if (refusal.length > 0) {
        return { ok: false, reason: refusal };
      }
      const safeDevice: string = typeof deviceId === 'string' ? deviceId.trim() : '';
      if (safeDevice.length === 0 || safeDevice.length > DEVICE_ID_MAX_LENGTH) {
        // 设备标识缺失时不知道该用哪台设备的目录，fail-closed：什么都不写
        return { ok: false, reason: REASON_WRITE };
      }
      const dir: string = this.prepareWriteDir();
      if (dir.length === 0) {
        return { ok: false, reason: REASON_WRITE };
      }
      const id: string = this.freshId(dir);
      if (id.length === 0) {
        return { ok: false, reason: REASON_WRITE };
      }
      const text: string = buildRequestText(id, title, safeDevice, nowMs);
      if (text.length === 0) {
        return { ok: false, reason: REASON_WRITE };
      }
      try {
        this.writeRequestText(`${dir}/${id}${REQUEST_SUFFIX}`, text);
      } catch (error) {
        return { ok: false, reason: REASON_WRITE };
      }
      void this.kickCycle();
      return { ok: true, reason: '' };
    } catch (error) {
      return { ok: false, reason: REASON_WRITE };
    }
  }

  /**
   * 取消一条**尚未被处理**的请求：原地重写成 `cancelled`（同一文件、其余字段不变），
   * 然后触发一次后台周期把这次改动推出去。
   *
   * 拒绝路径：ack 已存在（电脑已经开始处理，终态不可撤回）、id 不合法、文件读不出、
   * 请求不属于本机（fail-closed）。拒绝时一个字节都不写。
   */
  async cancel(requestId: string): Promise<ChatRequestOutcome> {
    try {
      const id: string = typeof requestId === 'string' ? requestId.trim() : '';
      if (!isChatRequestId(id)) {
        return { ok: false, reason: REASON_WRITE };
      }
      const dir: string = this.requestsDir();
      if (dir.length === 0) {
        return { ok: false, reason: REASON_WRITE };
      }
      const path: string = `${dir}/${id}${REQUEST_SUFFIX}`;
      if (this.fileExists(`${dir}/${id}${ACK_SUFFIX}`)) {
        return { ok: false, reason: REASON_ACKED };
      }
      let request: ChatRequestDoc | null = null;
      try {
        request = parseRequest(fs.readTextSync(path));
      } catch (error) {
        request = null;
      }
      if (request === null || request.requestId !== id) {
        return { ok: false, reason: REASON_WRITE };
      }
      if (this.ownDeviceId.length > 0 && request.deviceId !== this.ownDeviceId) {
        // fail-closed：别的设备的请求不能被本机取消（行本来也不会出现在列表里）
        return { ok: false, reason: REASON_WRITE };
      }
      const text: string = buildCancelledText(request, request.deviceId);
      if (text.length === 0) {
        return { ok: false, reason: REASON_WRITE };
      }
      try {
        this.writeRequestText(path, text);
      } catch (error) {
        return { ok: false, reason: REASON_WRITE };
      }
      void this.kickCycle();
      return { ok: true, reason: '' };
    } catch (error) {
      return { ok: false, reason: REASON_WRITE };
    }
  }

  /**
   * 写路径专用目录：`<filesDir>/git-repo/chat-requests`。
   *
   * 只在写的时候建目录，且**只在 `git-repo` 已经存在时**建：仓库根是 `GitSyncService` 的地盘，
   * 本层不代替它 mkdirp（做不到就按写失败处理，绝不假装写成功）。
   */
  private prepareWriteDir(): string {
    const root: string = this.repoRoot();
    if (root.length === 0 || !this.fileExists(root)) {
      return '';
    }
    const dir: string = `${root}/${CHAT_REQUESTS_DIR}`;
    if (this.fileExists(dir)) {
      return dir;
    }
    try {
      fs.mkdirSync(dir, true);
    } catch (error) {
      // 并发创建 / 权限问题：以「目录是否真的在」为准，不在这里抛
      return this.fileExists(dir) ? dir : '';
    }
    return this.fileExists(dir) ? dir : '';
  }

  /** 生成一个目录里不存在的 id（撞名重试，最多 ID_MAX_TRIES 次；耗尽返回空串 = 不写）。 */
  private freshId(dir: string): string {
    for (let attempt = 0; attempt < ID_MAX_TRIES; attempt++) {
      const id: string = newChatRequestId(randomHex16());
      if (id.length === 0) {
        continue;
      }
      if (this.fileExists(`${dir}/${id}${REQUEST_SUFFIX}`)) {
        continue;
      }
      if (this.fileExists(`${dir}/${id}${ACK_SUFFIX}`)) {
        continue;
      }
      return id;
    }
    return '';
  }

  /**
   * tmp 写 + 回读 + rename（逐字照抄 `chatStore.writeHideText` 的原子模式）：
   * 失败时正式文件**一个字节都没动**，不会出现半个 JSON。
   * tmp 名是 `<id>.json.tmp-<ts>`，不匹配上传白名单里的 `chat-requests/<id>.json`，不会被误提交。
   */
  private writeRequestText(path: string, text: string): void {
    const tmp: string = `${path}.tmp-${Date.now()}`;
    let file: fs.File | null = null;
    try {
      file = fs.openSync(tmp, fs.OpenMode.READ_WRITE | fs.OpenMode.CREATE | fs.OpenMode.TRUNC);
      fs.writeSync(file.fd, text);
    } catch (error) {
      throw new Error('E_REQUEST_WRITE: 请求临时文件写入失败');
    } finally {
      if (file !== null) {
        fs.closeSync(file);
      }
    }
    if (fs.readTextSync(tmp) !== text) {
      throw new Error('E_REQUEST_WRITE: 请求临时文件回读不一致，现场保留');
    }
    fs.renameSync(tmp, path);
  }

  /**
   * 写完之后顺手触发一次既有后台周期（fire-and-forget：不 await、不 toast、永不抛）。
   *
   * 这**不是**用户可见的「同步」按钮：调用形状与 `pages/Chats.pullAndReload()` 完全一致
   * （`bindBridgeRunner` + 单飞闸 `globalRefreshCoordinator.runOnce` + `syncProtocolStore`），
   * 也就是 App 每次保存后已经在跑的那条路；桥没就绪 / 仓库没配置时这里静默返回，
   * 失败由状态存储自己落点，本层不产生第二份错误文案。
   */
  private async kickCycle(): Promise<void> {
    try {
      bindBridgeRunner(getContext() as common.UIAbilityContext);
    } catch (error) {
      return; // 桥没就绪：请求已经落盘，等下一次周期自然会带上它
    }
    try {
      await globalRefreshCoordinator.runOnce({
        markSyncing: (): void => {
          syncStatusStore.setSyncing();
        },
        runCycle: async (): Promise<RefreshCycleResult | null> => {
          return await syncProtocolStore.runConfiguredCycle();
        }
      });
    } catch (error) {
      // 周期失败是 typed 结果（由 syncStatusStore 呈现）；这里不重复报、不打扰页面
    }
  }
}

/** App 级单例（两个页面共用；只持有 filesDir 与最近一次的本机 deviceId，不缓存请求内容）。 */
export const chatRequestStore: ChatRequestStore = new ChatRequestStore();
