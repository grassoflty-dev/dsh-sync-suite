/**
 * b74 / mod-app-chat-intent-model：`chat.intent` app 宿主能力服务层。
 *
 * 这是嵌入宿主（Node）通过文件信箱调用 app 的唯一新入口。安全纪律：
 * - handler 自己校验全部输入（参数 / 目标 / 配对 / 授权 / 会话证据 / 幂等），不信任任何调用方；
 * - 只调用既有 app 写者：`chatDeclarationStore.declare(title, 'dots')` 与
 *   `chatPromptStore.send(sessionId, text)`（它们才是共享仓库的单写者，并负责触发既有同步周期）；
 *   本层绝不自己写 `chat-declarations/**`、`chat-prompts/**`、`chats/**`、`chat-acks/**`；
 * - 只读目标事实：`instanceStore.list()` + `instanceGrantStore.list()`（每次实时），
 *   `chatStore.declarationPresetOf` / `chatStore.readAcks` 与本地仓库只读文本；
 * - 永不 throw：所有异常收敛为固定错误信封；不打印日志（不把任何输入/路径/令牌写进日志）；
 * - 输出只含 id / 名称 / 布尔 / 固定中文，绝不含 token / URL / TLS pin / 路径；
 * - `accepted` 只表示声明或消息已写进本机仓库并触发同步周期，绝不表示送达；
 * - 幂等日志住 `<filesDir>/chat-intents.json`（仓库之外）；读不出/坏日志 fail-closed，
 *   写请求成功但日志没写成时返回 accepted + 非致命 `journalWarning`（重复重试残留已记录）。
 */
import { fileIo as fs } from '@kit.CoreFileKit';
import { common } from '@kit.AbilityKit';
import { chatDeclarationStore, REASON_BUSY as DECLARE_BUSY_REASON } from './chatDeclarationStore';
import type { ChatDeclareOutcome } from './chatDeclarationStore';
import { chatPromptStore, REASON_BUSY as PROMPT_BUSY_REASON } from './chatPromptStore';
import type { ChatPromptSendOutcome } from './chatPromptStore';
import { chatStore } from './chatStore';
import { instanceStore } from './instanceStore';
import { instanceGrantStore } from './instanceGrantStore';
import { intentJournalStore } from './chatIntentJournalStore';
import type { IntentJournalLoad } from './chatIntentJournalStore';
import {
  INTENT_JOURNAL_WARNING,
  INTENT_RECENT_LIMIT,
  decideIntentWrite,
  findIntentRecord,
  intentAcceptedResult,
  intentCreateStatusRow,
  intentErrorResult,
  intentPromptStatusRow,
  intentStatusResult,
  intentTargetsOf,
  intentPendingDeclarationKind,
  parseIntentArgText,
  promptFactsOf,
  recentIntentRecords
} from '../model/chatIntent';
import type {
  ChatIntentRecord,
  CreateIntentArgs,
  IntentAcceptedResult,
  IntentArgs,
  IntentArgsFail,
  IntentArgsOk,
  IntentArgsResult,
  IntentErrorCode,
  IntentErrorResult,
  IntentSessionEvidence,
  IntentStatusResult,
  IntentStatusRow,
  IntentTargetView,
  IntentWriteDecision,
  IntentWriteDecisionFail,
  IntentWriteDecisionOk,
  PromptIntentArgs,
  StatusIntentArgs
} from '../model/chatIntent';
import { sessionPresetOf, toMessages } from '../model/chatList';
import type { ChatMessage, ChatMessageParse, ChatSessionPreset } from '../model/chatList';
import { promptDeliveryOf } from '../model/chatAck';
import type { AckIndexBuild, PromptDeliveryFacts } from '../model/chatAck';
import { parseJournal, JOURNAL_FILE_NAME } from '../model/declarationJournal';
import type { DeclarationJournalParse } from '../model/declarationJournal';
import { isChatSessionId } from '../model/chatDeclaration';

/** 仓库工作副本根目录名（与 chatStore / 两个写者同一约定；本层只读）。 */
const REPO_DIR_NAME: string = 'git-repo';
/** 会话载荷目录 / 转录文件名（本层只读）。 */
const CHATS_DIR_NAME: string = 'chats';
const SESSION_FILE_NAME: string = 'session.jsonl';

/** targets 结果。 */
interface TargetsResult {
  ok: true;
  action: 'targets';
  targets: IntentTargetView[];
}

/** status（不带 intentId）结果。 */
interface StatusOverviewResult {
  ok: true;
  action: 'status';
  targets: IntentTargetView[];
  recent: IntentStatusRow[];
}

export class ChatIntentService {
  /** 写请求单飞：同一时刻只允许一条 create/prompt 在写入；读请求不受影响。 */
  private inFlight: boolean = false;

  /**
   * 能力入口：args 是宿主桥传入的 JSON 字符串；返回值也是 JSON 字符串。
   * **永不 throw**（包括坏 JSON / 任何意外异常）。
   */
  async handle(args: string, context: common.UIAbilityContext): Promise<string> {
    try {
      this.prepareStores(context);
      const parsed: IntentArgsResult = parseIntentArgText(args);
      if (!parsed.ok) {
        // ArkTS 不会按字面量 ok 收窄可辨识联合：显式断言失败分支（与 tsc 语义一致）。
        const failed: IntentArgsFail = parsed as IntentArgsFail;
        return JSON.stringify(intentErrorResult(failed.code));
      }
      const intentArgs: IntentArgs = (parsed as IntentArgsOk).args;
      if (intentArgs.action === 'targets') {
        return JSON.stringify(this.targetsResult());
      }
      if (intentArgs.action === 'status') {
        return JSON.stringify(this.statusResult(intentArgs, context));
      }
      if (this.inFlight) {
        return JSON.stringify(intentErrorResult('E_INTENT_BUSY'));
      }
      this.inFlight = true;
      try {
        return JSON.stringify(await this.writeResult(intentArgs, context));
      } finally {
        this.inFlight = false;
      }
    } catch (error) {
      return JSON.stringify(intentErrorResult('E_INTENT_WRITE_FAILED'));
    }
  }

  /** 把 UIAbility 的 filesDir 预置给既有 store（幂等、零写入；拿不到 context 时各 store 会自己回退）。 */
  private prepareStores(context: common.UIAbilityContext): void {
    try {
      chatStore.prepare(context);
    } catch (error) {
      // 存储未就绪由具体调用按失败处理
    }
    try {
      chatDeclarationStore.prepare(context);
    } catch (error) {
      // 同上
    }
    try {
      chatPromptStore.prepare(context);
    } catch (error) {
      // 同上
    }
  }

  // ------------------------------------------------------------------ 读动作

  /** targets：只列已配对行，开关每次按当前活跃授权计算（无缓存）。 */
  private targetsResult(): TargetsResult {
    const nowMs: number = Date.now();
    const targets: IntentTargetView[] = intentTargetsOf(
      instanceStore.list(),
      instanceGrantStore.list(),
      nowMs
    );
    const result: TargetsResult = { ok: true, action: 'targets', targets: targets };
    return result;
  }

  /** status：带 intentId 查一条记录的事实；不带则列 targets + 有限 recent（最新在前）。 */
  private statusResult(
    args: StatusIntentArgs,
    context: common.UIAbilityContext
  ): IntentErrorResult | StatusOverviewResult | IntentStatusResult {
    const filesDir: string = this.filesDirOf(context);
    const journal: IntentJournalLoad = intentJournalStore.load(filesDir);
    if (!journal.ok) {
      return intentErrorResult('E_INTENT_JOURNAL_UNAVAILABLE');
    }
    if (args.intentId !== undefined) {
      const record: ChatIntentRecord | null = findIntentRecord(journal.records, args.intentId);
      if (record === null) {
        return intentErrorResult('E_INTENT_BAD_ARGS');
      }
      const row: IntentStatusRow = this.statusRowOf(record, filesDir);
      return intentStatusResult(row);
    }
    const nowMs: number = Date.now();
    const targets: IntentTargetView[] = intentTargetsOf(
      instanceStore.list(),
      instanceGrantStore.list(),
      nowMs
    );
    const records: ChatIntentRecord[] = recentIntentRecords(journal.records, INTENT_RECENT_LIMIT);
    const recent: IntentStatusRow[] = [];
    for (let index = 0; index < records.length; index++) {
      recent.push(this.statusRowOf(records[index], filesDir));
    }
    const result: StatusOverviewResult = {
      ok: true, action: 'status', targets: targets, recent: recent
    };
    return result;
  }

  /** 一条记录的状态行（事实只从本地仓库镜像读；读不到即 false，不造失败/送达）。 */
  private statusRowOf(record: ChatIntentRecord, filesDir: string): IntentStatusRow {
    if (record.action === 'create') {
      const declarationId: string = record.declarationId === undefined ? '' : record.declarationId;
      return intentCreateStatusRow(record, this.hasTranscript(filesDir, declarationId));
    }
    const sessionId: string = record.sessionId === undefined ? '' : record.sessionId;
    const promptId: string = record.promptId === undefined ? '' : record.promptId;
    const ackIndex: AckIndexBuild = chatStore.readAcks(sessionId);
    const messages: ChatMessage[] = this.readTranscriptMessages(filesDir, sessionId);
    const facts: PromptDeliveryFacts = promptDeliveryOf(promptId, messages, ackIndex.index);
    return intentPromptStatusRow(record, promptFactsOf(facts.acked, facts.transcribed));
  }

  // ------------------------------------------------------------------ 写动作

  /** create / prompt：判定在纯模型，写入只走既有 store，日志写在成功之后。 */
  private async writeResult(
    args: CreateIntentArgs | PromptIntentArgs,
    context: common.UIAbilityContext
  ): Promise<IntentErrorResult | IntentAcceptedResult> {
    const filesDir: string = this.filesDirOf(context);
    const journal: IntentJournalLoad = intentJournalStore.load(filesDir);
    if (!journal.ok) {
      return intentErrorResult('E_INTENT_JOURNAL_UNAVAILABLE');
    }
    const sessionEvidence: IntentSessionEvidence | null =
      args.action === 'prompt' ? this.sessionEvidenceOf(args.sessionId, filesDir) : null;
    const decision: IntentWriteDecision = decideIntentWrite({
      args: args,
      instances: instanceStore.list(),
      grants: instanceGrantStore.list(),
      nowMs: Date.now(),
      journalRecords: journal.records,
      sessionEvidence: sessionEvidence
    });
    if (!decision.ok) {
      // ArkTS 不会按字面量 ok 收窄可辨识联合：显式断言失败分支。
      const failed: IntentWriteDecisionFail = decision as IntentWriteDecisionFail;
      return intentErrorResult(failed.code);
    }
    // 失败分支已返回；显式断言成功分支，后续只读字段不再依赖联合收窄。
    const accepted: IntentWriteDecisionOk = decision as IntentWriteDecisionOk;
    if (accepted.replay !== null) {
      // 同键同 payload：回放记录结果，绝不第二次调用 store。
      return intentAcceptedResult(accepted.replay, '');
    }
    if (args.action === 'create') {
      const outcome: ChatDeclareOutcome = await chatDeclarationStore.declare(accepted.title, 'dots');
      if (!outcome.ok) {
        return intentErrorResult(this.storeFailureCode(outcome.reason, DECLARE_BUSY_REASON));
      }
      const record: ChatIntentRecord = this.createRecord(accepted, outcome.id, Date.now());
      const appended: boolean = intentJournalStore.append(filesDir, record);
      return intentAcceptedResult(record, appended ? '' : INTENT_JOURNAL_WARNING);
    }
    const outcome: ChatPromptSendOutcome = await chatPromptStore.send(accepted.sessionId, accepted.text);
    if (!outcome.ok) {
      return intentErrorResult(this.storeFailureCode(outcome.reason, PROMPT_BUSY_REASON));
    }
    const record: ChatIntentRecord = this.promptRecord(accepted, outcome.id, Date.now());
    const appended: boolean = intentJournalStore.append(filesDir, record);
    return intentAcceptedResult(record, appended ? '' : INTENT_JOURNAL_WARNING);
  }

  /** 既有 store 的失败原因 → 意图错误码：只把忙碌原因单独映射，其余写失败（不回显 store 原文）。 */
  private storeFailureCode(reason: string, busyReason: string): IntentErrorCode {
    return reason === busyReason ? 'E_INTENT_BUSY' : 'E_INTENT_WRITE_FAILED';
  }

  private createRecord(
    decision: IntentWriteDecisionOk,
    declarationId: string,
    nowMs: number
  ): ChatIntentRecord {
    const record: ChatIntentRecord = {
      intentId: decision.intentId,
      action: 'create',
      fingerprint: decision.fingerprint,
      targetInstanceId: decision.targetInstanceId,
      targetName: decision.targetName,
      declarationId: declarationId,
      recordedAt: Math.trunc(nowMs)
    };
    return record;
  }

  private promptRecord(
    decision: IntentWriteDecisionOk,
    promptId: string,
    nowMs: number
  ): ChatIntentRecord {
    const record: ChatIntentRecord = {
      intentId: decision.intentId,
      action: 'prompt',
      fingerprint: decision.fingerprint,
      targetInstanceId: decision.targetInstanceId,
      targetName: decision.targetName,
      sessionId: decision.sessionId,
      promptId: promptId,
      recordedAt: Math.trunc(nowMs)
    };
    return record;
  }

  // ------------------------------------------------------------------ 本地仓库只读证据

  /** prompt 会话的三路证据（声明 / 待恢复声明日志 / 已发布转录投影）。 */
  private sessionEvidenceOf(sessionId: string, filesDir: string): IntentSessionEvidence {
    const declaration: ChatSessionPreset = chatStore.declarationPresetOf(sessionId);
    const pendingDeclaration: 'dots' | 'chat' | 'none' =
      this.pendingDeclarationOf(filesDir, sessionId);
    const published: 'dots' | 'chat' | 'other' | 'none' =
      this.publishedPresetOf(filesDir, sessionId);
    const evidence: IntentSessionEvidence = {
      declaration: declaration,
      pendingDeclaration: pendingDeclaration,
      published: published
    };
    return evidence;
  }

  /** 待恢复声明日志（`<filesDir>/chat-declarations-pending.json`，仓库外）里该会话的 kind。 */
  private pendingDeclarationOf(filesDir: string, sessionId: string): 'dots' | 'chat' | 'none' {
    if (filesDir.length === 0 || !isChatSessionId(sessionId)) {
      return 'none';
    }
    const path: string = `${filesDir}/${JOURNAL_FILE_NAME}`;
    if (!this.fileExists(path)) {
      return 'none';
    }
    const text: string | null = this.readText(path);
    if (text === null) {
      return 'none';
    }
    const parsed: DeclarationJournalParse = parseJournal(text);
    if (!parsed.ok) {
      return 'none';
    }
    return intentPendingDeclarationKind(parsed.entries, sessionId);
  }

  /** 已发布 `chats/<id>/session.jsonl` 的 preset 投影；不存在 = none，读不出/其它 = other。 */
  private publishedPresetOf(filesDir: string, sessionId: string): 'dots' | 'chat' | 'other' | 'none' {
    if (filesDir.length === 0 || !isChatSessionId(sessionId)) {
      return 'none';
    }
    const path: string = this.sessionPathOf(filesDir, sessionId);
    if (path.length === 0 || !this.fileExists(path)) {
      return 'none';
    }
    const text: string | null = this.readText(path);
    if (text === null) {
      return 'other';
    }
    return sessionPresetOf(text);
  }

  /** create 状态的 `published`：本地 `chats/<id>/session.jsonl` 转录存在（只读）。 */
  private hasTranscript(filesDir: string, id: string): boolean {
    if (filesDir.length === 0 || !isChatSessionId(id)) {
      return false;
    }
    const path: string = this.sessionPathOf(filesDir, id);
    return path.length > 0 && this.fileExists(path);
  }

  /** 读已发布转录的消息（只读；文件缺失 / 读不出 → 空数组，转录事实为 false）。 */
  private readTranscriptMessages(filesDir: string, sessionId: string): ChatMessage[] {
    const empty: ChatMessage[] = [];
    if (filesDir.length === 0 || !isChatSessionId(sessionId)) {
      return empty;
    }
    const path: string = this.sessionPathOf(filesDir, sessionId);
    if (path.length === 0 || !this.fileExists(path)) {
      return empty;
    }
    const text: string | null = this.readText(path);
    if (text === null) {
      return empty;
    }
    const parsed: ChatMessageParse = toMessages(text);
    return parsed.messages;
  }

  /** `<filesDir>/git-repo/chats/<id>/session.jsonl`（id 必须是 tab- 形状才拼路径）。 */
  private sessionPathOf(filesDir: string, id: string): string {
    if (filesDir.length === 0 || !isChatSessionId(id)) {
      return '';
    }
    return `${filesDir}/${REPO_DIR_NAME}/${CHATS_DIR_NAME}/${id}/${SESSION_FILE_NAME}`;
  }

  /** app 文件目录（归一为斜杠、去尾斜杠）；拿不到返回空串。 */
  private filesDirOf(context: common.UIAbilityContext): string {
    try {
      const dir: string = context.filesDir;
      if (typeof dir === 'string' && dir.length > 0) {
        let text: string = dir.replace(/\\/g, '/');
        while (text.length > 1 && text.charAt(text.length - 1) === '/') {
          text = text.slice(0, text.length - 1);
        }
        return text;
      }
    } catch (error) {
      // 拿不到目录时按空处理（日志 / 仓库读取 fail-closed）
    }
    return '';
  }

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
}

/** App 级单例（嵌入宿主能力处理器使用；无状态，除写请求单飞位）。 */
export const chatIntentService: ChatIntentService = new ChatIntentService();
