/**
 * b74 / mod-app-chat-intent-model：`chat.intent` app 宿主能力的**纯逻辑**（零 SDK import、零 IO、
 * 零日志、永不抛；Node 可直接单测）。
 *
 * 边界（b74 计划 §1 + 派单「EXACT CONTRACT」）：
 * - 参数只接受 JSON 对象；未知 action / 坏字段 / 坏 id / 坏标题 / 坏正文 / 多余字段一律
 *   `E_INTENT_BAD_ARGS`；
 * - target = app `instances.json` 里的已配对行（token + 配对证据）；不存在
 *   `E_INTENT_TARGET_UNKNOWN`，存在未配对 `E_INTENT_TARGET_NOT_PAIRED`；
 * - create 需要活跃授权含 `session.create`，prompt 需要 `session.prompt`；view 永不隐含；
 *   无授权 `E_INTENT_NOT_GRANTED`；
 * - prompt 的 `tab-` 会话必须有 Dots 证据：本地声明 kind=dots / 待恢复声明日志 kind=dots /
 *   已发布 `chats/<id>/session.jsonl` 投影 `agentPreset:'dots'`；存在但不是 dots →
 *   `E_INTENT_SESSION_NOT_DOTS`，没有证据 → `E_INTENT_SESSION_UNKNOWN`；
 * - 幂等日志 `<filesDir>/chat-intents.json`：同一 intentId + 相同 payload 指纹 → 回放记录结果
 *   （`replay` 非空，服务层不再写第二次）；不同 payload → `E_INTENT_ID_REUSED`；坏日志由
 *   service 翻成 `E_INTENT_JOURNAL_UNAVAILABLE`。本模型只负责形状与判定；
 * - 状态事实只从本地仓库镜像读取后由服务层传入；本模型保证 `delivered === acked`，转录单独成立；
 * - 响应只含 id / 名称 / 布尔 / 固定中文，绝不含 token / URL / 指纹 / 路径。
 *
 * `intentPayloadFingerprint` 的输入固定为 action / targetInstanceId / sessionId / title / text
 * 五项 JSON 数组后再 sha256；`intentId` 是幂等**键**，不属于 payload。
 */
import { isChatSessionId, titleProblem } from './chatDeclaration';
import { isPromptId, textProblem } from './chatPrompt';
import type { DeclarationJournalEntry } from './declarationJournal';
import { INSTANCE_ID_PATTERN } from './instances';
import type { DsInstance } from './instances';
import { isGranted, TOOL_SESSION_CREATE, TOOL_SESSION_PROMPT } from './instanceGrant';
import type { InstanceGrant } from './instanceGrant';
import { isPairedInstance } from './instanceGrantUi';
import { sha256Hex } from './sha256';

// ---------------------------------------------------------------- 常量

/** 宿主桥能力名（嵌入宿主注册；PC 无 mailbox）。 */
export const CHAT_INTENT_CAPABILITY: string = 'chat.intent';

/** 意图幂等键：`ci-` + 16 位小写十六进制。 */
export const INTENT_ID_PATTERN: RegExp = /^ci-[0-9a-f]{16}$/;

/** 意图日志文件名：`<filesDir>/chat-intents.json`（app 沙箱根，仓库之外）。 */
export const INTENT_JOURNAL_FILE_NAME: string = 'chat-intents.json';

/** 意图日志信封版本（只认 1；其它版本整份不可用）。 */
export const INTENT_JOURNAL_VERSION: number = 1;

/** 日志最多保留的最近意图条数（超过丢最旧）。 */
export const INTENT_JOURNAL_MAX_RECORDS: number = 200;

/** `status` 无 intentId 时最多返回的最近意图条数（最新在前）。 */
export const INTENT_RECENT_LIMIT: number = 20;

/** 意图已写入但本机幂等日志没写成时的非致命警告（固定句子）。 */
export const INTENT_JOURNAL_WARNING: string =
  '意图已写入，但本机幂等记录没有写成；重试同一请求可能再写一次';

/** 错误码全集（含插件侧专用 `E_INTENT_BRIDGE_UNAVAILABLE`，app 不会返回它）。 */
export const INTENT_ERROR_CODES: string[] = [
  'E_INTENT_BAD_ARGS',
  'E_INTENT_TARGET_UNKNOWN',
  'E_INTENT_TARGET_NOT_PAIRED',
  'E_INTENT_NOT_GRANTED',
  'E_INTENT_SESSION_UNKNOWN',
  'E_INTENT_SESSION_NOT_DOTS',
  'E_INTENT_ID_REUSED',
  'E_INTENT_JOURNAL_UNAVAILABLE',
  'E_INTENT_BUSY',
  'E_INTENT_WRITE_FAILED',
  'E_INTENT_BRIDGE_UNAVAILABLE'
];

export type IntentErrorCode =
  | 'E_INTENT_BAD_ARGS'
  | 'E_INTENT_TARGET_UNKNOWN'
  | 'E_INTENT_TARGET_NOT_PAIRED'
  | 'E_INTENT_NOT_GRANTED'
  | 'E_INTENT_SESSION_UNKNOWN'
  | 'E_INTENT_SESSION_NOT_DOTS'
  | 'E_INTENT_ID_REUSED'
  | 'E_INTENT_JOURNAL_UNAVAILABLE'
  | 'E_INTENT_BUSY'
  | 'E_INTENT_WRITE_FAILED'
  | 'E_INTENT_BRIDGE_UNAVAILABLE';

export interface IntentErrorPayload {
  code: IntentErrorCode;
  message: string;
}

export interface IntentErrorResult {
  ok: false;
  error: IntentErrorPayload;
}

/** 错误码 → 固定中文句子（绝不含路径 / 令牌 / URL / 内部细节；未知码 → 空串）。 */
export function intentErrorText(code: IntentErrorCode): string {
  switch (code) {
    case 'E_INTENT_BAD_ARGS':
      return '请求参数不正确';
    case 'E_INTENT_TARGET_UNKNOWN':
      return '找不到这台电脑';
    case 'E_INTENT_TARGET_NOT_PAIRED':
      return '这台电脑还没有配对';
    case 'E_INTENT_NOT_GRANTED':
      return '平板应用还没有授予 Dots 这项权限';
    case 'E_INTENT_SESSION_UNKNOWN':
      return '找不到这个会话';
    case 'E_INTENT_SESSION_NOT_DOTS':
      return '这个会话不是 Dots 会话';
    case 'E_INTENT_ID_REUSED':
      return '这个意图编号已经用于另一条请求';
    case 'E_INTENT_JOURNAL_UNAVAILABLE':
      return '本机意图记录不可用';
    case 'E_INTENT_BUSY':
      return '上一条请求还在处理，请稍后再试';
    case 'E_INTENT_WRITE_FAILED':
      return '写入共享仓库失败，没有创建任何东西';
    case 'E_INTENT_BRIDGE_UNAVAILABLE':
      return '宿主桥不可用';
    default:
      return '';
  }
}

/** 统一错误信封。 */
export function intentErrorResult(code: IntentErrorCode): IntentErrorResult {
  const payload: IntentErrorPayload = { code: code, message: intentErrorText(code) };
  return { ok: false, error: payload };
}

// ---------------------------------------------------------------- 参数类型与校验

export interface TargetsIntentArgs {
  action: 'targets';
}

export interface CreateIntentArgs {
  action: 'create';
  intentId: string;
  targetInstanceId: string;
  title: string;
  kind: 'dots';
}

export interface PromptIntentArgs {
  action: 'prompt';
  intentId: string;
  targetInstanceId: string;
  sessionId: string;
  text: string;
}

export interface StatusIntentArgs {
  action: 'status';
  intentId?: string;
}

export type IntentArgs = TargetsIntentArgs | CreateIntentArgs | PromptIntentArgs | StatusIntentArgs;

export interface IntentArgsOk {
  ok: true;
  args: IntentArgs;
}

export interface IntentArgsFail {
  ok: false;
  code: IntentErrorCode;
}

export type IntentArgsResult = IntentArgsOk | IntentArgsFail;

/** 意图 id 形状（`ci-` + 16 位小写十六进制）。 */
export function isIntentId(value: unknown): boolean {
  return typeof value === 'string' && INTENT_ID_PATTERN.test(value);
}

function asRecord(raw: unknown): Record<string, unknown> | null {
  if (raw === null || raw === undefined || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  return raw as Record<string, unknown>;
}

function hasOnlyKeys(keys: string[], allowed: string[]): boolean {
  for (let index = 0; index < keys.length; index++) {
    if (allowed.indexOf(keys[index]) < 0) {
      return false;
    }
  }
  return true;
}

function badArgs(): IntentArgsFail {
  return { ok: false, code: 'E_INTENT_BAD_ARGS' };
}

const TARGETS_KEYS: string[] = ['action'];
const CREATE_KEYS: string[] = ['action', 'targetInstanceId', 'title', 'intentId', 'kind'];
const PROMPT_KEYS: string[] = ['action', 'targetInstanceId', 'sessionId', 'text', 'intentId'];
const STATUS_KEYS: string[] = ['action', 'intentId'];

/**
 * 校验已解析的 args（fail-closed，绝不抛）。
 * 字段严格：多一个未知字段即拒绝（防止 preset/cwd/device 等夹带进共享仓库）。
 */
export function validateIntentArgs(raw: unknown): IntentArgsResult {
  const doc: Record<string, unknown> | null = asRecord(raw);
  if (doc === null) {
    return badArgs();
  }
  const action: unknown = doc.action;
  if (typeof action !== 'string') {
    return badArgs();
  }
  const keys: string[] = Object.keys(doc);
  if (action === 'targets') {
    if (!hasOnlyKeys(keys, TARGETS_KEYS)) {
      return badArgs();
    }
    return { ok: true, args: { action: 'targets' } };
  }
  if (action === 'create') {
    if (!hasOnlyKeys(keys, CREATE_KEYS)) {
      return badArgs();
    }
    const intentId: unknown = doc.intentId;
    if (!isIntentId(intentId)) {
      return badArgs();
    }
    const targetInstanceId: unknown = doc.targetInstanceId;
    if (typeof targetInstanceId !== 'string' || !INSTANCE_ID_PATTERN.test(targetInstanceId)) {
      return badArgs();
    }
    const title: unknown = doc.title;
    if (typeof title !== 'string' || titleProblem(title) !== '') {
      return badArgs();
    }
    const kind: unknown = doc.kind;
    if (kind !== undefined && kind !== 'dots') {
      return badArgs();
    }
    return {
      ok: true,
      args: {
        action: 'create',
        intentId: intentId as string,
        targetInstanceId: targetInstanceId,
        title: title,
        kind: 'dots'
      }
    };
  }
  if (action === 'prompt') {
    if (!hasOnlyKeys(keys, PROMPT_KEYS)) {
      return badArgs();
    }
    const intentId: unknown = doc.intentId;
    if (!isIntentId(intentId)) {
      return badArgs();
    }
    const targetInstanceId: unknown = doc.targetInstanceId;
    if (typeof targetInstanceId !== 'string' || !INSTANCE_ID_PATTERN.test(targetInstanceId)) {
      return badArgs();
    }
    const sessionId: unknown = doc.sessionId;
    if (!isChatSessionId(sessionId)) {
      return badArgs();
    }
    const text: unknown = doc.text;
    if (typeof text !== 'string' || textProblem(text) !== '') {
      return badArgs();
    }
    return {
      ok: true,
      args: {
        action: 'prompt',
        intentId: intentId as string,
        targetInstanceId: targetInstanceId,
        sessionId: sessionId as string,
        text: text
      }
    };
  }
  if (action === 'status') {
    if (!hasOnlyKeys(keys, STATUS_KEYS)) {
      return badArgs();
    }
    const hasId: boolean = keys.indexOf('intentId') >= 0;
    if (!hasId) {
      return { ok: true, args: { action: 'status' } };
    }
    const intentId: unknown = doc.intentId;
    if (!isIntentId(intentId)) {
      return badArgs();
    }
    return { ok: true, args: { action: 'status', intentId: intentId as string } };
  }
  return badArgs();
}

/**
 * 能力入口 args 文本 → 校验结果。字符串必须是 JSON 对象；对象按原样校验；
 * 其余（null / 数字 / 数组 / 坏 JSON）一律 `E_INTENT_BAD_ARGS`，绝不抛。
 */
export function parseIntentArgText(raw: unknown): IntentArgsResult {
  if (typeof raw === 'string') {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      return badArgs();
    }
    return validateIntentArgs(parsed);
  }
  return validateIntentArgs(raw);
}

// ---------------------------------------------------------------- targets（只读、无缓存）

export interface IntentTargetRef {
  instanceId: string;
  name: string;
}

export interface IntentTargetView {
  instanceId: string;
  name: string;
  canCreate: boolean;
  canPrompt: boolean;
}

/**
 * 只列已配对行；两个能力每次按传入授权表 + 当前时刻重算（view 永不隐含 command）。
 * 输出只含四个字段，没有任何 URL / token / 指纹 / 路径。
 */
export function intentTargetsOf(
  instances: DsInstance[],
  grants: InstanceGrant[],
  nowMs: number
): IntentTargetView[] {
  const rows: DsInstance[] = Array.isArray(instances) ? instances : [];
  const grantList: InstanceGrant[] = Array.isArray(grants) ? grants : [];
  const targets: IntentTargetView[] = [];
  for (let index = 0; index < rows.length; index++) {
    const instance: DsInstance = rows[index];
    if (instance === null || instance === undefined) {
      continue;
    }
    if (typeof instance.id !== 'string' || !INSTANCE_ID_PATTERN.test(instance.id)) {
      continue;
    }
    if (!isPairedInstance(instance)) {
      continue;
    }
    const canCreate: boolean = isGranted(grantList, instance.id, TOOL_SESSION_CREATE, nowMs);
    const canPrompt: boolean = isGranted(grantList, instance.id, TOOL_SESSION_PROMPT, nowMs);
    const name: string = typeof instance.name === 'string' ? instance.name : '';
    targets.push({ instanceId: instance.id, name: name, canCreate: canCreate, canPrompt: canPrompt });
  }
  return targets;
}

// ---------------------------------------------------------------- 会话证据

/** 会话 preset 投影（与 chatList 的同名联合类型结构一致；本模块不 import chatList）。 */
export type IntentSessionPreset = 'chat' | 'dots' | 'other';

/** prompt 会话是否 Dots 的证据（由服务层从本地仓库镜像读出；纯判定在此）。 */
export interface IntentSessionEvidence {
  /** `chatStore.declarationPresetOf(id)`：'dots' | 'chat' | 'other'（无/坏声明 → other）。 */
  declaration: IntentSessionPreset;
  /** 待恢复声明日志里该 id 的 kind；没有 → 'none'。 */
  pendingDeclaration: 'dots' | 'chat' | 'none';
  /** `chats/<id>/session.jsonl` 投影；文件不存在 → 'none'，存在但读不懂/其它 → 'other'。 */
  published: 'dots' | 'chat' | 'other' | 'none';
}

export type IntentSessionDecision = 'ok' | 'E_INTENT_SESSION_NOT_DOTS' | 'E_INTENT_SESSION_UNKNOWN';

/**
 * 待恢复声明日志里某会话的 kind（'dots' | 'chat' | 'none'）。
 * 只读声明日志（不是 chats/index.jsonl 的 kind）；变量名刻意不叫 entry/row，避免 chat-kind 守卫误判。
 */
export function intentPendingDeclarationKind(
  entries: DeclarationJournalEntry[],
  sessionId: string
): 'dots' | 'chat' | 'none' {
  const list: DeclarationJournalEntry[] = Array.isArray(entries) ? entries : [];
  for (let index = 0; index < list.length; index++) {
    const declaration: DeclarationJournalEntry = list[index];
    if (declaration !== null && declaration !== undefined && declaration.id === sessionId) {
      return declaration.kind === 'dots' ? 'dots' : 'chat';
    }
  }
  return 'none';
}

/**
 * Dots 会话判定：任一来源为 dots → ok；否则若存在任何非 dots 证据 → NOT_DOTS；
 * 否则（完全无证据 / 证据缺失）→ UNKNOWN。fail-closed：未知不是允许。
 */
export function decideIntentSession(
  evidence: IntentSessionEvidence | null | undefined
): IntentSessionDecision {
  if (evidence === null || evidence === undefined) {
    return 'E_INTENT_SESSION_UNKNOWN';
  }
  if (evidence.declaration === 'dots' || evidence.pendingDeclaration === 'dots' ||
      evidence.published === 'dots') {
    return 'ok';
  }
  if (evidence.declaration === 'chat' || evidence.pendingDeclaration === 'chat' ||
      evidence.published === 'chat' || evidence.published === 'other') {
    return 'E_INTENT_SESSION_NOT_DOTS';
  }
  return 'E_INTENT_SESSION_UNKNOWN';
}

// ---------------------------------------------------------------- 写请求判定

export interface IntentDecisionInput {
  /** 原始 args（对象或已经解析的对象均可；字符串会先 JSON.parse）。 */
  args: unknown;
  instances: DsInstance[];
  grants: InstanceGrant[];
  nowMs: number;
  journalRecords: ChatIntentRecord[];
  sessionEvidence?: IntentSessionEvidence | null;
}

export interface IntentWriteDecisionOk {
  ok: true;
  action: 'create' | 'prompt';
  intentId: string;
  targetInstanceId: string;
  targetName: string;
  title: string;
  text: string;
  sessionId: string;
  fingerprint: string;
  /** 命中的已记录意图；null = 首次处理（服务层应调用既有 store 写入）。 */
  replay: ChatIntentRecord | null;
}

export interface IntentWriteDecisionFail {
  ok: false;
  code: IntentErrorCode;
  message: string;
}

export type IntentWriteDecision = IntentWriteDecisionOk | IntentWriteDecisionFail;

function writeFail(code: IntentErrorCode): IntentWriteDecisionFail {
  return { ok: false, code: code, message: intentErrorText(code) };
}

/** payload 指纹：action / targetInstanceId / sessionId / title / text（intentId 不在内）。 */
export function intentPayloadFingerprint(args: CreateIntentArgs | PromptIntentArgs): string {
  const sessionId: string = args.action === 'prompt' ? args.sessionId : '';
  const title: string = args.action === 'create' ? args.title : '';
  const text: string = args.action === 'prompt' ? args.text : '';
  const parts: string[] = [args.action, args.targetInstanceId, sessionId, title, text];
  return sha256Hex(JSON.stringify(parts));
}

/**
 * 写请求（create / prompt）的完整纯判定。
 *
 * 顺序：参数 → target 存在 → 已配对 → 活跃授权（按当前时刻）→ prompt 会话证据 →
 * 幂等日志（同键同 payload 回放 / 同键异 payload = E_INTENT_ID_REUSED）。
 * 任何失败都只返回 typed 错误，不产生任何写入意图；服务层只在 `ok && replay === null`
 * 时调用既有 store。
 */
export function decideIntentWrite(input: IntentDecisionInput): IntentWriteDecision {
  if (input === null || input === undefined) {
    return writeFail('E_INTENT_BAD_ARGS');
  }
  const parsed: IntentArgsResult = parseIntentArgText(input.args);
  if (!parsed.ok) {
    return writeFail('E_INTENT_BAD_ARGS');
  }
  // 显式断言成功分支：不依赖按字面量 ok 的联合收窄（ArkTS 对否定判断不收窄）。
  const args: IntentArgs = (parsed as IntentArgsOk).args;
  if (args.action !== 'create' && args.action !== 'prompt') {
    return writeFail('E_INTENT_BAD_ARGS');
  }
  const instances: DsInstance[] = Array.isArray(input.instances) ? input.instances : [];
  let target: DsInstance | null = null;
  for (let index = 0; index < instances.length; index++) {
    const candidate: DsInstance = instances[index];
    if (candidate !== null && candidate !== undefined && candidate.id === args.targetInstanceId) {
      target = candidate;
      break;
    }
  }
  if (target === null) {
    return writeFail('E_INTENT_TARGET_UNKNOWN');
  }
  if (!isPairedInstance(target)) {
    return writeFail('E_INTENT_TARGET_NOT_PAIRED');
  }
  const grants: InstanceGrant[] = Array.isArray(input.grants) ? input.grants : [];
  const tool: string = args.action === 'create' ? TOOL_SESSION_CREATE : TOOL_SESSION_PROMPT;
  if (!isGranted(grants, args.targetInstanceId, tool, input.nowMs)) {
    return writeFail('E_INTENT_NOT_GRANTED');
  }
  if (args.action === 'prompt') {
    const sessionDecision: IntentSessionDecision = decideIntentSession(input.sessionEvidence);
    if (sessionDecision !== 'ok') {
      return writeFail(sessionDecision);
    }
  }
  const fingerprint: string = intentPayloadFingerprint(args);
  const records: ChatIntentRecord[] = Array.isArray(input.journalRecords) ? input.journalRecords : [];
  const existing: ChatIntentRecord | null = findIntentRecord(records, args.intentId);
  if (existing !== null) {
    if (existing.action === args.action && existing.fingerprint === fingerprint) {
      return {
        ok: true,
        action: args.action,
        intentId: args.intentId,
        targetInstanceId: existing.targetInstanceId,
        targetName: existing.targetName,
        title: args.action === 'create' ? args.title : '',
        text: args.action === 'prompt' ? args.text : '',
        sessionId: args.action === 'prompt' ? args.sessionId : '',
        fingerprint: fingerprint,
        replay: existing
      };
    }
    return writeFail('E_INTENT_ID_REUSED');
  }
  return {
    ok: true,
    action: args.action,
    intentId: args.intentId,
    targetInstanceId: args.targetInstanceId,
    targetName: typeof target.name === 'string' ? target.name : '',
    title: args.action === 'create' ? args.title : '',
    text: args.action === 'prompt' ? args.text : '',
    sessionId: args.action === 'prompt' ? args.sessionId : '',
    fingerprint: fingerprint,
    replay: null
  };
}

// ---------------------------------------------------------------- 幂等日志记录

/** 一条已记录的意图（只含 id / 指纹 / 目标快照 / 结果 id / 时刻；不含标题或正文）。 */
export interface ChatIntentRecord {
  intentId: string;
  action: 'create' | 'prompt';
  fingerprint: string;
  targetInstanceId: string;
  targetName: string;
  /** create：写下的声明 id。 */
  declarationId?: string;
  /** prompt：目标会话 id。 */
  sessionId?: string;
  /** prompt：写下的消息 id。 */
  promptId?: string;
  recordedAt: number;
}

export interface IntentJournalParse {
  ok: boolean;
  records: ChatIntentRecord[];
}

interface IntentJournalDoc {
  v: number;
  items: ChatIntentRecord[];
}

const FINGERPRINT_RE: RegExp = /^[0-9a-f]{64}$/;
const BASE_RECORD_KEYS: string[] = [
  'intentId', 'action', 'fingerprint', 'targetInstanceId', 'targetName', 'recordedAt'
];
const CREATE_RECORD_KEYS: string[] = [
  'intentId', 'action', 'fingerprint', 'targetInstanceId', 'targetName', 'declarationId', 'recordedAt'
];
const PROMPT_RECORD_KEYS: string[] = [
  'intentId', 'action', 'fingerprint', 'targetInstanceId', 'targetName', 'sessionId', 'promptId', 'recordedAt'
];

function hasExactKeys(keys: string[], expected: string[]): boolean {
  if (keys.length !== expected.length) {
    return false;
  }
  for (let index = 0; index < expected.length; index++) {
    if (keys.indexOf(expected[index]) < 0) {
      return false;
    }
  }
  return true;
}

/** 校验并归一一条记录；任何字段不合法 → null。 */
function validIntentRecord(raw: unknown): ChatIntentRecord | null {
  const doc: Record<string, unknown> | null = asRecord(raw);
  if (doc === null) {
    return null;
  }
  const action: unknown = doc.action;
  if (action !== 'create' && action !== 'prompt') {
    return null;
  }
  const expected: string[] = action === 'create' ? CREATE_RECORD_KEYS : PROMPT_RECORD_KEYS;
  const keys: string[] = Object.keys(doc);
  if (!hasOnlyKeys(keys, BASE_RECORD_KEYS.concat(['declarationId', 'sessionId', 'promptId']))) {
    return null;
  }
  if (!hasExactKeys(keys, expected)) {
    return null;
  }
  const intentId: unknown = doc.intentId;
  if (!isIntentId(intentId)) {
    return null;
  }
  const fingerprint: unknown = doc.fingerprint;
  if (typeof fingerprint !== 'string' || !FINGERPRINT_RE.test(fingerprint)) {
    return null;
  }
  const targetInstanceId: unknown = doc.targetInstanceId;
  if (typeof targetInstanceId !== 'string' || !INSTANCE_ID_PATTERN.test(targetInstanceId)) {
    return null;
  }
  const targetName: unknown = doc.targetName;
  if (typeof targetName !== 'string' || targetName.length === 0) {
    return null;
  }
  const recordedAt: unknown = doc.recordedAt;
  if (typeof recordedAt !== 'number' || !Number.isFinite(recordedAt) ||
      !Number.isInteger(recordedAt) || recordedAt <= 0) {
    return null;
  }
  const record: ChatIntentRecord = {
    intentId: intentId as string,
    action: action,
    fingerprint: fingerprint,
    targetInstanceId: targetInstanceId,
    targetName: targetName,
    recordedAt: recordedAt
  };
  if (action === 'create') {
    const declarationId: unknown = doc.declarationId;
    if (!isChatSessionId(declarationId)) {
      return null;
    }
    record.declarationId = declarationId as string;
  } else {
    const sessionId: unknown = doc.sessionId;
    if (!isChatSessionId(sessionId)) {
      return null;
    }
    const promptId: unknown = doc.promptId;
    if (!isPromptId(promptId)) {
      return null;
    }
    record.sessionId = sessionId as string;
    record.promptId = promptId as string;
  }
  return record;
}

/** 日志正文：`{"v":1,"items":[...]}\n`；任何坏记录/重复键 → 空串（写侧 fail-closed）。 */
export function intentJournalText(records: ChatIntentRecord[]): string {
  const list: ChatIntentRecord[] = Array.isArray(records) ? records : [];
  const valid: ChatIntentRecord[] = [];
  const seen: Record<string, boolean> = {};
  for (let index = 0; index < list.length; index++) {
    const record: ChatIntentRecord | null = validIntentRecord(list[index]);
    if (record === null || seen[record.intentId] === true) {
      return '';
    }
    seen[record.intentId] = true;
    valid.push(record);
  }
  const doc: IntentJournalDoc = { v: INTENT_JOURNAL_VERSION, items: valid };
  return `${JSON.stringify(doc)}\n`;
}

/** 解析日志（fail-closed，绝不抛）：空/空白 = 空日志；坏形状/坏记录/重复 id = 不可用。 */
export function parseIntentJournal(text: string): IntentJournalParse {
  if (typeof text !== 'string' || text.trim().length === 0) {
    return { ok: true, records: [] };
  }
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { ok: false, records: [] };
  }
  const doc: Record<string, unknown> | null = asRecord(parsed);
  if (doc === null) {
    return { ok: false, records: [] };
  }
  const topKeys: string[] = Object.keys(doc);
  if (topKeys.length !== 2 || topKeys.indexOf('v') < 0 || topKeys.indexOf('items') < 0) {
    return { ok: false, records: [] };
  }
  if (doc.v !== INTENT_JOURNAL_VERSION || !Array.isArray(doc.items)) {
    return { ok: false, records: [] };
  }
  const rawItems: unknown[] = doc.items as unknown[];
  const records: ChatIntentRecord[] = [];
  const seen: Record<string, boolean> = {};
  for (let index = 0; index < rawItems.length; index++) {
    const record: ChatIntentRecord | null = validIntentRecord(rawItems[index]);
    if (record === null || seen[record.intentId] === true) {
      return { ok: false, records: [] };
    }
    seen[record.intentId] = true;
    records.push(record);
  }
  return { ok: true, records: records };
}

/** 追加一条记录（同 id 先删后追加；超过上限丢最旧）；坏新记录不改变原表。 */
export function appendIntentRecord(
  records: ChatIntentRecord[],
  record: ChatIntentRecord
): ChatIntentRecord[] {
  const next: ChatIntentRecord | null = validIntentRecord(record);
  const list: ChatIntentRecord[] = Array.isArray(records) ? records : [];
  if (next === null) {
    return list.slice();
  }
  const out: ChatIntentRecord[] = [];
  for (let index = 0; index < list.length; index++) {
    const existing: ChatIntentRecord | null = validIntentRecord(list[index]);
    if (existing === null || existing.intentId === next.intentId) {
      continue;
    }
    out.push(existing);
  }
  out.push(next);
  while (out.length > INTENT_JOURNAL_MAX_RECORDS) {
    out.shift();
  }
  return out;
}

/** 按 intentId 精确查找；没有返回 null。 */
export function findIntentRecord(records: ChatIntentRecord[], intentId: string): ChatIntentRecord | null {
  const list: ChatIntentRecord[] = Array.isArray(records) ? records : [];
  for (let index = 0; index < list.length; index++) {
    const record: ChatIntentRecord = list[index];
    if (record !== null && record !== undefined && record.intentId === intentId) {
      return record;
    }
  }
  return null;
}

/** 最近 N 条（最新在前）；`limit <= 0` / 非法 → 空数组。 */
export function recentIntentRecords(records: ChatIntentRecord[], limit: number): ChatIntentRecord[] {
  const list: ChatIntentRecord[] = Array.isArray(records) ? records : [];
  if (typeof limit !== 'number' || !Number.isFinite(limit)) {
    return [];
  }
  const max: number = Math.floor(limit);
  if (max <= 0) {
    return [];
  }
  const valid: ChatIntentRecord[] = [];
  for (let index = 0; index < list.length; index++) {
    const record: ChatIntentRecord | null = validIntentRecord(list[index]);
    if (record !== null) {
      valid.push(record);
    }
  }
  const out: ChatIntentRecord[] = [];
  const start: number = Math.max(0, valid.length - max);
  for (let index = valid.length - 1; index >= start; index--) {
    out.push(valid[index]);
  }
  return out;
}

// ---------------------------------------------------------------- 结果与状态事实

export interface IntentAcceptedCreateResult {
  ok: true;
  action: 'create';
  intentId: string;
  target: IntentTargetRef;
  declarationId: string;
  accepted: true;
  journalWarning?: string;
}

export interface IntentAcceptedPromptResult {
  ok: true;
  action: 'prompt';
  intentId: string;
  target: IntentTargetRef;
  promptId: string;
  sessionId: string;
  accepted: true;
  journalWarning?: string;
}

export type IntentAcceptedResult = IntentAcceptedCreateResult | IntentAcceptedPromptResult;

function targetRefOf(record: ChatIntentRecord): IntentTargetRef {
  return { instanceId: record.targetInstanceId, name: record.targetName };
}

/**
 * 写请求的 accepted 结果（首次写入成功后 / 幂等回放都用它）：
 * `accepted` 只表示声明或消息已写进本机仓库并触发了同步周期，绝不表示送达。
 * 日志记录失败时只附非致命 `journalWarning`；成功时该字段不出现。
 */
export function intentAcceptedResult(
  record: ChatIntentRecord,
  journalWarning: string
): IntentAcceptedResult {
  const target: IntentTargetRef = targetRefOf(record);
  const warning: string = typeof journalWarning === 'string' ? journalWarning : '';
  if (record.action === 'create') {
    const result: IntentAcceptedCreateResult = {
      ok: true,
      action: 'create',
      intentId: record.intentId,
      target: target,
      declarationId: record.declarationId === undefined ? '' : record.declarationId,
      accepted: true
    };
    if (warning.length > 0) {
      result.journalWarning = warning;
    }
    return result;
  }
  const result: IntentAcceptedPromptResult = {
    ok: true,
    action: 'prompt',
    intentId: record.intentId,
    target: target,
    promptId: record.promptId === undefined ? '' : record.promptId,
    sessionId: record.sessionId === undefined ? '' : record.sessionId,
    accepted: true
  };
  if (warning.length > 0) {
    result.journalWarning = warning;
  }
  return result;
}

export interface IntentPromptFacts {
  transcribed: boolean;
  acked: boolean;
  delivered: boolean;
}

/** 三事实合成：`delivered` 恒等于 `acked`（回执是唯一送达判据）；转录单独成立。 */
export function promptFactsOf(acked: boolean, transcribed: boolean): IntentPromptFacts {
  const hasAck: boolean = acked === true;
  const hasTranscript: boolean = transcribed === true;
  return { transcribed: hasTranscript, acked: hasAck, delivered: hasAck };
}

export interface IntentStatusRow {
  intentId: string;
  intentKind: 'create' | 'prompt';
  target: IntentTargetRef;
  accepted: true;
  declarationId?: string;
  published?: boolean;
  promptId?: string;
  sessionId?: string;
  acked?: boolean;
  transcribed?: boolean;
  delivered?: boolean;
}

export interface IntentStatusResult {
  ok: true;
  action: 'status';
  intentId: string;
  intentKind: 'create' | 'prompt';
  target: IntentTargetRef;
  accepted: true;
  declarationId?: string;
  published?: boolean;
  promptId?: string;
  sessionId?: string;
  acked?: boolean;
  transcribed?: boolean;
  delivered?: boolean;
}

/** create 的状态行：声明 id + 已发布（本地 `chats/<id>/` 转录存在）。 */
export function intentCreateStatusRow(record: ChatIntentRecord, published: boolean): IntentStatusRow {
  const row: IntentStatusRow = {
    intentId: record.intentId,
    intentKind: 'create',
    target: targetRefOf(record),
    accepted: true,
    declarationId: record.declarationId === undefined ? '' : record.declarationId,
    published: published === true
  };
  return row;
}

/** prompt 的状态行：消息 id + 目标会话 + 三事实（delivered 恒等于 acked）。 */
export function intentPromptStatusRow(
  record: ChatIntentRecord,
  facts: IntentPromptFacts | null | undefined
): IntentStatusRow {
  const acked: boolean = facts !== null && facts !== undefined && facts.acked === true;
  const transcribed: boolean = facts !== null && facts !== undefined && facts.transcribed === true;
  const row: IntentStatusRow = {
    intentId: record.intentId,
    intentKind: 'prompt',
    target: targetRefOf(record),
    accepted: true,
    promptId: record.promptId === undefined ? '' : record.promptId,
    sessionId: record.sessionId === undefined ? '' : record.sessionId,
    acked: acked,
    transcribed: transcribed,
    delivered: acked
  };
  return row;
}

/** 状态行 + 外层 `{ok:true, action:'status'}`（带 intentId 的 status 响应）。 */
export function intentStatusResult(row: IntentStatusRow): IntentStatusResult {
  const result: IntentStatusResult = {
    ok: true,
    action: 'status',
    intentId: row.intentId,
    intentKind: row.intentKind,
    target: row.target,
    accepted: row.accepted
  };
  if (row.declarationId !== undefined) {
    result.declarationId = row.declarationId;
  }
  if (row.published !== undefined) {
    result.published = row.published;
  }
  if (row.promptId !== undefined) {
    result.promptId = row.promptId;
  }
  if (row.sessionId !== undefined) {
    result.sessionId = row.sessionId;
  }
  if (row.acked !== undefined) {
    result.acked = row.acked;
  }
  if (row.transcribed !== undefined) {
    result.transcribed = row.transcribed;
  }
  if (row.delivered !== undefined) {
    result.delivered = row.delivered;
  }
  return result;
}
