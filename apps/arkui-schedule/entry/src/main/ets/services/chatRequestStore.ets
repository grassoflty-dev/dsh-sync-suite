/**
 * 云端会话「新建请求」的存储层（b35）：把平板上的「新建云端对话」写成共享仓库里的一个请求文件。
 *
 * b39 命名与语义（`docs/CHAT-DECLARATION.md` §5）：界面上的区块已改名「待建会话」，写下的东西是
 * 一条**声明**而不是「申请许可」；协议（一个请求文件 + 一个回执文件）这一批不变，只是平板侧
 * 删掉了 24 h 过期与「最多 5 条」的名额（见 `model/chatRequest.ts` 头注释）。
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
 * 5. 空目录 / 目录不存在不是错误：`entries()` 给空数组，组件据此不渲染「待建会话」区块。
 *
 * **回执有两路读法（b39 / D-1）**：先读工作树文件（b38 的行为，逐字保留）；工作树里没有
 * 可用文本时，再读 git 对象里的同一路径（`origin/main` → `HEAD`，经 `gitRunner.showMain` /
 * `showHead` 的 `readBlob`）。原因见 `model/chatAckRead.ts` 的头注释与 `docs/VERIFICATION.md`
 * §15.25.5：快进只搬 ref、不落工作树，只读工作树的话平板永远看不到电脑写的 ack。
 * 两路都只读，且对象优先（ack 写一次即终局，对象那份不可能比工作树旧）。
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
  CHAT_REQUESTS_DIR, buildCancelledText, buildRequestText, entryOf, isChatRequestFileName,
  isChatRequestId, newChatRequestId, parseAck, parseRequest, titleProblem
} from '../model/chatRequest';
import type { ChatAckDoc, ChatRequestDoc, ChatRequestEntry } from '../model/chatRequest';
import { globalRefreshCoordinator } from '../model/homeGlobalRefresh';
import type { RefreshCycleResult } from '../model/homeGlobalRefresh';
import { ackRelPathOf, ackReadWindow, resolveAckText } from '../model/chatAckRead';
import type { AckReadWindow, ChatAckSource, ChatAckText } from '../model/chatAckRead';
import { bindBridgeRunner, bridgeGitRunner } from './gitRunner';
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

/** 一次 ack 读取的结果：解析出的回执 + 来源（来源只影响 `created` 的 detail，见 `entryOf`）。 */
interface AckReadResult {
  ack: ChatAckDoc | null;
  source: ChatAckSource;
}

/** 上游回执读取端口的签名：仓库相对路径 → 该文件的文本（读不到给空串）。 */
type AckReadPort = (relPath: string) => Promise<string>;

/** 一次 `entries()` 内允许的对象回执读取次数（P3-3：名额删掉后声明可以很多，读必须有上限）。 */
const MAX_OBJECT_ACK_READS: number = 32;

/** 对象回执读取的本次预算（`entries()` 新建一份，逐行递减；用完的行只走工作树那一路）。 */
interface AckReadBudget {
  remaining: number;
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

  /**
   * 上游回执读取端口（b39 / D-1）：把「git 对象里的那份 ack」读成文本。
   *
   * 为什么需要它：真机上 v2 快进只搬 ref（`refs/heads/main` 前进，而 `.git/index` 与工作树
   * 原地不动，§15.25.5 D-1），所以电脑提交上去的 `<id>.ack.json` **永远不在**工作树里，
   * 只读工作树的旧读法在结构上看不到回执。端口把「怎么读对象」与「怎么解释回执」拆开：
   * 本层只用 `model/chatAckRead.resolveAckText` 选文本，读对象交给 `gitRunner.showMain` /
   * `showHead`（桥的 `readBlob`）——那正是 v2 读 timeline 文件的同一条路，不写 ref、不写
   * index、不写工作树。
   *
   * 为什么**不**在快进之后补一次 checkout（已冻结的选择）：强制 checkout 会把一次成功的拉取
   * 变成失败周期（平板只要还有未提交的受版本控制改动，就会 `CheckoutConflict`，设备上没有
   * shell，这是永久卡死）；而且平板不是 `origin/main` 祖先时（周期第 3 步被跳过）checkout
   * 根本不会发生，回执照样看不到。
   *
   * 端口为 `null` 时**完全退回今天的行为**（只读工作树）：注入失败、桥没就绪、读不到，
   * 都只会少一条信息，绝不影响请求本身的读 / 写。
   */
  private ackReadPort: AckReadPort | null = null;

  /**
   * 接线点就是本模块自己（单例构造处），不是页面：store 是**唯一**的 ack 读取者，
   * 页面不需要知道 git 的存在（`pages/**` / `components/**` 一行未改）。
   * 本文件本来就 import `./gitRunner`（`bindBridgeRunner`），所以这里不新增依赖边。
   */
  constructor() {
    this.ackReadPort = (relPath: string): Promise<string> => this.readAckFromObjects(relPath);
  }

  /**
   * 替换 / 关闭上游回执读取端口（只给测试与将来的窄注入用）。
   *
   * 传 `null` 等价于「没有这个能力」：`readAck` 退回只读工作树，输出与 b38 逐字相同。
   */
  configureUpstreamAckRead(port: AckReadPort | null): void {
    this.ackReadPort = port;
  }

  /** 对象回执读取的环形游标（P3-b：跨刷新前移，保证每一行最终都能轮到对象读取）。 */
  private ackReadCursor: number = 0;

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
      // P3-b：对象读取预算按**环形窗口**发放（起点每次刷新前移），否则列目录顺序固定时，
      // 第 33 行之后的对象读取会永远轮不到。窗口只影响「谁这次可以问对象」，不影响读工作树。
      const window: AckReadWindow = ackReadWindow(names.length, this.ackReadCursor, MAX_OBJECT_ACK_READS);
      this.ackReadCursor = window.next;
      const budget: AckReadBudget = { remaining: window.count };
      const noBudget: AckReadBudget = { remaining: 0 };
      for (let step = 0; step < names.length; step++) {
        const index: number = (window.start + step) % names.length;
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
        const ackRead: AckReadResult = await this.readAck(dir, id, budget.remaining > 0 ? budget : noBudget);
        const entry: ChatRequestEntry = entryOf(request, ackRead.ack, nowMs, ackRead.source);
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

  /**
   * 默认端口：从 **git 对象**读回执（`origin/main` 优先，退回 `HEAD`）。
   *
   * 三个 fail-closed 边界（任一命中都只是「没有第二份文本」，不是错误）：
   * - 仓库没配好（没有 `<filesDir>/git-repo/.git`）⇒ 空串，根本不碰桥；
   * - 桥没就绪（`available()` 为 false）⇒ 空串。这里**不**用 `requireService()` 的 10 秒
   *   就绪预算：一次列表刷新不该被一个读不到的回执拖住；
   * - 任何异常（ref 不存在 / 该提交里没有这个文件 / 桥报错）⇒ 空串。
   *
   * 只读：`showMain` / `showHead` 都是桥的 `readBlob`（`git.readBlob`），不写 ref、不写
   * index、不写工作树——这正是选择「读对象」而不是「快进后补 checkout」的原因。
   */
  private async readAckFromObjects(relPath: string): Promise<string> {
    try {
      if (relPath.length === 0) {
        return '';
      }
      const root: string = this.repoRoot();
      if (root.length === 0 || !this.fileExists(`${root}/.git`)) {
        return '';
      }
      if (!bridgeGitRunner.available()) {
        return '';
      }
      const fromMain: string = await bridgeGitRunner.showMain(relPath);
      if (fromMain.length > 0) {
        return fromMain;
      }
      return await bridgeGitRunner.showHead(relPath);
    } catch (error) {
      return '';
    }
  }

  /**
   * 读一条 ack（不存在 / 读不出 / id 对不上都返回 null：ack 只是可选的第二事实）。
   *
   * 读序（b39 / D-1）：先读工作树文件——与 b38 **逐字相同**；工作树那一份**不可用**时（文件不存在、
   * 读不出、0 字节、半行、id 对不上），再问一次上游端口（对象里的那份）。两份文本交给
   * `resolveAckText` 选：对象非空即胜出（ack 写一次即终局，对象里那份不可能比工作树旧）。
   *
   * P3-1：判据是「工作树这一份**能解析**」，不是「工作树文本非空」——一个半行文件曾经能把
   * 对象里的好回执整个挡住，行永远停在待建。
   *
   * fail-closed：端口没配 / 抛错 / 给空串 / 给非字符串 / 本次刷新预算用完 ⇒ 与今天完全一样
   * （只有工作树这一路）。
   */
  private async readAck(dir: string, id: string, budget: AckReadBudget): Promise<AckReadResult> {
    const path: string = `${dir}/${id}${ACK_SUFFIX}`;
    let worktreeText: string = '';
    if (this.fileExists(path)) {
      try {
        worktreeText = fs.readTextSync(path);
      } catch (error) {
        worktreeText = '';
      }
    }
    // 工作树文本先自己解析一次：只有它真的能用，才算「工作树这一路成功」。
    let worktreeAck: ChatAckDoc | null = null;
    if (worktreeText.length > 0) {
      try {
        worktreeAck = parseAck(worktreeText);
      } catch (error) {
        worktreeAck = null;
      }
    }
    if (worktreeAck !== null && worktreeAck.requestId === id) {
      return { ack: worktreeAck, source: 'worktree' };
    }
    let objectText: string = '';
    const relPath: string = ackRelPathOf(id);
    const port: AckReadPort | null = this.ackReadPort;
    if (relPath.length > 0 && port !== null && budget.remaining > 0) {
      // P3-3：每次 `entries()` 的对象读取有上限（名额没了，声明可以很多条；不能让一次列表刷新
      // 变成几十次 WebView 往返）。32 ≈ 旧上限 5 的六倍，正常设备用不到；用满后剩下的行按
      // 「只有工作树这一路」处理，下一次刷新再继续 —— 少一条信息，绝不错一条。
      budget.remaining -= 1;
      try {
        const text: string = await port(relPath);
        objectText = typeof text === 'string' ? text : '';
      } catch (error) {
        objectText = '';
      }
    }
    const resolved: ChatAckText = resolveAckText(
      worktreeAck !== null ? worktreeText : null,
      objectText.length > 0 ? objectText : null
    );
    if (resolved.text.length === 0) {
      return { ack: null, source: '' };
    }
    let ack: ChatAckDoc | null = null;
    try {
      ack = parseAck(resolved.text);
    } catch (error) {
      ack = null;
    }
    if (ack === null || ack.requestId !== id) {
      return { ack: null, source: '' };
    }
    return { ack: ack, source: resolved.source };
  }

  // ------------------------------------------------------------------ 写

  /**
   * 新建一条请求：先过 `titleProblem`，再生成一个不撞名的 id，最后 tmp 写 + 回读 + rename。
   *
   * b39（`docs/CHAT-DECLARATION.md` §5）：**没有名额**。写一条声明不是「申请许可」，所以这里
   * 不再数「已有几条 pending」、也不再拒绝第 6 条（`createRefusal` / `MAX_PENDING_REQUESTS`
   * / `REFUSE_PENDING_CAP` 已删除）；写失败仍然如实返回 typed 原因。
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
      const safeDevice: string = typeof deviceId === 'string' ? deviceId.trim() : '';
      if (safeDevice.length === 0 || safeDevice.length > DEVICE_ID_MAX_LENGTH) {
        // 设备标识缺失时不知道该用哪台设备的目录，fail-closed：什么都不写
        return { ok: false, reason: REASON_WRITE };
      }
      // cancel() 的 fail-closed 复核靠这个字段（行只可能来自 entries() 的过滤结果）。
      this.ownDeviceId = safeDevice;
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
