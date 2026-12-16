// mod-app-chat-hide：窄写通道的上传范围谓词 + **逐条**入口的源码守卫（Node 可直接跑，无 ArkTS）。
// 前置：node node_modules/typescript/bin/tsc -p apps/arkui-schedule/tools/tsconfig.json
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import { ETS_ROOT } from './settingsSources.mjs';
import { stripComments } from './helpers/etsSource.mjs';

// tsc 产出的 .build 是「无扩展名相对 import」的 ESM（与 pendingUploadDiagnosis.test.mjs 同一套解析钩子）。
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (error !== null && typeof error === 'object' &&
          error.code === 'ERR_MODULE_NOT_FOUND' &&
          specifier.startsWith('.') && !specifier.endsWith('.js')) {
        return nextResolve(`${specifier}.js`, context);
      }
      throw error;
    }
  }
});
const {
  CHAT_HIDE_INDEX_PATH, daysInStageSet, isUploadableTimelinePath,
  partitionDirtyPaths, stagePathsForCycle, timelineDayOfPath
} = await import('../.build/model/syncUploadScope.js');
// mod-chat-declaration：声明文件的判据（上传范围层直接复用这一个实现，测试在此对照两边同口径）。
const { isChatDeclarationUploadPath, CHAT_DECLARATIONS_DIR } =
  await import('../.build/model/chatDeclaration.js');
// b63b：WS-07 的语义半边（分组摊平 ≡ 输入）直接消费这一个纯函数实现，不在测试里重写第二份分组逻辑。
const { groupChatsByTime } = await import('../.build/model/chatList.js');

const APP_ROOT = join(ETS_ROOT, '..', '..', '..', '..');
const chatsPage = readFileSync(join(ETS_ROOT, 'pages', 'Chats.ets'), 'utf8');
const chatListModel = readFileSync(join(ETS_ROOT, 'model', 'chatList.ts'), 'utf8');
const chatStore = readFileSync(join(ETS_ROOT, 'services', 'chatStore.ets'), 'utf8');
const declarationStore = readFileSync(join(ETS_ROOT, 'services', 'chatDeclarationStore.ets'), 'utf8');
const bridgePath = join(APP_ROOT, 'entry/src/main/resources/rawfile/git/git-bridge.js');
const bridge = readFileSync(bridgePath, 'utf8');

/** 递归列出目录下的全部文件（源码守卫用：确保扫描不是空集）。 */
function listFiles(dir) {
  let files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files = files.concat(listFiles(full));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

/** confirmHide 方法体切片（守卫「一次只写一条 + 失败重读索引」）。 */
function confirmHideBody(src) {
  const start = src.indexOf('private async confirmHide()');
  assert.notEqual(start, -1, '必须存在 confirmHide');
  const end = src.indexOf('/** 标题栏副标题', start);
  assert.notEqual(end, -1, 'confirmHide 之后必须接副标题方法');
  return src.slice(start, end);
}

describe('mod-app-chat-hide：上传范围谓词（精确字面量，不是 chats/ 前缀）', () => {
  test('WS-01 isUploadableTimelinePath 的窄例外只有三个精确字面量形状（隐藏行 + 声明文件 + 消息文件）', () => {
    assert.equal(CHAT_HIDE_INDEX_PATH, 'chats/index.jsonl');
    assert.equal(isUploadableTimelinePath('chats/index.jsonl'), true);
    assert.equal(CHAT_DECLARATIONS_DIR, 'chat-declarations');
    assert.equal(isUploadableTimelinePath('chat-declarations/tab-0123456789abcdef.json'), true,
      '平板自己写的声明文件必须随周期上传（否则电脑永远看不到它）');
    // b49：第三个窄例外 —— 平板写下的「一条待投递消息」。
    assert.equal(isUploadableTimelinePath('chat-prompts/tab-0123456789abcdef/tp-0123456789abcdef.json'),
      true, '平板自己写的消息文件必须随周期上传（否则电脑永远投递不到）');
    for (const path of [
      'chats/<id>/meta.json', 'chats/s1/meta.json', 'chats/s1/session.jsonl',
      'chats/', 'chats', 'chats//index.jsonl', 'chats/index.jsonl.bak',
      'chats/../chats/index.jsonl', '/chats/index.jsonl', 'C:\\repo\\chats\\index.jsonl',
      'devices/tablet-a/open.jsonl', 'README.md', 'timeline/notes.txt',
      'chat-declarations/', 'chat-declarations', 'chat-declarations//tab-0123456789abcdef.json',
      'chat-requests/cr-0123456789abcdef.json',
      'chat-prompts/', 'chat-prompts', 'chat-prompts//tab-0123456789abcdef/tp-0123456789abcdef.json',
      'chat-prompts/tab-0123456789abcdef/tp-0123456789abcdef.json.bak',
      'chat-prompts/tab-0123456789abcdef/tp-0123456789ABCDEF.json'
    ]) {
      assert.equal(isUploadableTimelinePath(path), false, `不得接受：${path}`);
    }
    // 既有时间线口径一条不放宽
    assert.equal(isUploadableTimelinePath('timeline/schema.json'), true);
    assert.equal(isUploadableTimelinePath('timeline/2026-11-28/records.json'), true);
    assert.equal(isUploadableTimelinePath('timeline/2026-11-28/records.json.tmp-1-2'), false);
    assert.equal(timelineDayOfPath('chats/index.jsonl'), null, '隐藏行不属于任何日');
    assert.equal(timelineDayOfPath('chat-declarations/tab-0123456789abcdef.json'), null, '声明不属于任何日');
  });

  test('WS-02 partitionDirtyPaths / stagePathsForCycle 只把那一个路径放进提交集合', () => {
    const dirty = [
      'chats/index.jsonl', 'chats/s1/meta.json', 'chats/s1/session.jsonl',
      'chats//index.jsonl', 'timeline/2026-11-28/records.json'
    ];
    const split = partitionDirtyPaths(dirty);
    assert.deepEqual(split.uploadable, ['chats/index.jsonl', 'timeline/2026-11-28/records.json']);
    // chats//index.jsonl 归一化后与合法字面量同键，按既有「同一路径只出现一次」去重，不单列。
    assert.deepEqual(split.notUploadable, ['chats/s1/meta.json', 'chats/s1/session.jsonl']);
    const staged = stagePathsForCycle([], dirty, []);
    assert.equal(staged.includes('chats/index.jsonl'), true, '隐藏行不因 days 为空而被漏提交');
    assert.equal(staged.includes('chats/s1/meta.json'), false);
    assert.equal(staged.includes('chats//index.jsonl'), false);
    assert.equal(daysInStageSet(staged), 0, '隐藏行不属于任何日，不改变 [v2] sync 的日数');
    const withDay = stagePathsForCycle([], dirty, ['2026-11-28']);
    assert.equal(withDay.includes('chats/index.jsonl'), true);
    assert.equal(daysInStageSet(withDay), 1, '有日文件时日数仍按 timeline 算');
  });

  test('WS-02A stagePathsForCycle 的 changedPaths 也过谓词与原始字面量守卫', () => {
    // changedPaths 不再无条件放行：chats/<id>/**、归一化同形路径、残留、越界都不进提交集合。
    assert.deepEqual(stagePathsForCycle(['chats/s1/session.jsonl', 'chats/s1/meta.json'], undefined, []), []);
    assert.deepEqual(stagePathsForCycle(['chats//index.jsonl', 'chats/index.jsonl.bak'], undefined, []), []);
    assert.deepEqual(stagePathsForCycle(['timeline/2026-11-28/records.json.tmp-1-2'], undefined, []), []);
    assert.deepEqual(stagePathsForCycle(['../timeline/2026-11-28/records.json'], undefined, []), []);
    // 精确字面量与合法时间线路径仍按原口径进集合（不放宽也不收紧）。
    assert.deepEqual(stagePathsForCycle(['chats/index.jsonl', 'timeline/2026-11-28/records.json'], undefined, []),
      ['chats/index.jsonl', 'timeline/2026-11-28/records.json']);
  });

  test('WS-02B partitionDirtyPaths 去重：畸形同形路径先到也不压制精确字面量', () => {
    const malformedFirst = partitionDirtyPaths(['chats//index.jsonl', 'chats/index.jsonl']);
    assert.deepEqual(malformedFirst.uploadable, ['chats/index.jsonl']);
    assert.deepEqual(malformedFirst.notUploadable, [], '别名不冒充不可上传项，也不占用字面量的去重键');
    const literalFirst = partitionDirtyPaths(['chats/index.jsonl', 'chats//index.jsonl']);
    assert.deepEqual(literalFirst.uploadable, ['chats/index.jsonl'], '既有顺序仍然成立');
    assert.deepEqual(literalFirst.notUploadable, []);
    // 没有真字面量时，畸形路径仍按原口径计入 notUploadable，且自身之间照旧去重。
    const onlyMalformed = partitionDirtyPaths(['chats//index.jsonl', 'chats//index.jsonl']);
    assert.deepEqual(onlyMalformed.uploadable, []);
    assert.deepEqual(onlyMalformed.notUploadable, ['chats//index.jsonl']);
  });

  test('WS-02C stagePathsForCycle 脏路径：隐藏行两种到达顺序都进集合，<id> 路径仍拒', () => {
    const malformedFirst = stagePathsForCycle(
      [], ['chats//index.jsonl', 'chats/index.jsonl', 'chats/s1/session.jsonl'], []);
    assert.deepEqual(malformedFirst, ['chats/index.jsonl'], '别名先到不占位；真字面量提交；<id> 路径被拒');
    assert.deepEqual(stagePathsForCycle([], ['chats/index.jsonl', 'chats//index.jsonl'], []), ['chats/index.jsonl']);
    assert.equal(daysInStageSet(malformedFirst), 0, '隐藏行仍不属于任何日');
  });

  test('WS-03 桥侧 addCommit 白名单同样只多字面量（隐藏行 + 声明文件 + 消息文件，各有精确形状）', () => {
    assert.equal(bridge.includes("paths[i] === 'chats/index.jsonl'"), true);
    assert.equal(bridge.includes("paths[i].indexOf('timeline/') === 0"), true);
    assert.equal(bridge.includes("paths[i].indexOf('chats/') === 0"), false, '不得改成 chats/ 前缀');
    assert.equal(bridge.includes("paths[i].indexOf('..') < 0"), true, '穿越仍被拒');
    // b40：第二个窄例外必须是**整条字面量正则**（不是 chat-declarations/ 前缀），且只放行 tab- 命名空间。
    assert.ok(bridge.includes('/^chat-declarations\\/tab-[0-9a-f]{16}\\.json$/'),
      '桥侧必须用整条字面量正则放行声明文件（不得放宽成目录前缀）');
    assert.equal(bridge.includes("indexOf('chat-declarations/') === 0"), false,
      '桥侧不得按 chat-declarations/ 前缀放行');
    // b49：第三个窄例外同样是整条三段字面量正则（不是 chat-prompts/ 前缀）。
    assert.ok(bridge.includes('/^chat-prompts\\/tab-[0-9a-f]{16}\\/tp-[0-9a-f]{16}\\.json$/'),
      '桥侧必须用整条三段字面量正则放行消息文件（不得放宽成目录前缀）');
    assert.equal(bridge.includes("indexOf('chat-prompts/') === 0"), false,
      '桥侧不得按 chat-prompts/ 前缀放行');
    // 已删除的请求/回执协议在桥里一个字节都不许剩下（注释也算：那是死路一条的假白名单）。
    assert.equal(bridge.includes('chat-requests'), false, '桥里不得再出现 chat-requests（协议已删除）');
    assert.equal(bridge.includes('.ack.json$'), false,
      '桥侧白名单不得放行 ack（回执协议已删除，平板永不提交）');
  });
});

// mod-chat-declaration（b40）：第二个**同样窄**的例外 —— 平板的声明文件 `chat-declarations/<tab-id>.json`。
// 它与隐藏行共用同一条窄通道：字面量精确相等、不按目录前缀放宽、不因 days 范围被漏提交；
// `chat-requests/**`（旧请求/回执协议）已随模块删除，任何位置都不再接受它。
// （b49 起还有第三个同样窄的例外 `chat-prompts/<tab-id>/<tp-id>.json`，判据与测试见
// `tools/test/chatPrompt.test.mjs` 与 `model/chatPrompt.ts`。）
describe('mod-chat-declaration：声明文件的上传范围（与隐藏行同一条窄通道）', () => {
  const ID = 'tab-0123456789abcdef';
  const ID2 = 'tab-ffffffffffffffff';
  const DECL = `chat-declarations/${ID}.json`;
  const BAK = `${DECL}.bak`;

  test('WS-10 isUploadableTimelinePath：只多接受声明文件这一个字面量形状，12 类越界照拒', () => {
    assert.equal(isUploadableTimelinePath(DECL), true);
    assert.equal(isUploadableTimelinePath(`chat-declarations/${ID2}.json`), true);
    const rejects = [
      'chat-declarations/',                                 // 1 裸目录（带尾斜杠）
      'chat-declarations',                                  // 2 裸目录
      `${DECL}/`,                                           // 3 当成目录
      BAK,                                                  // 4 原子替换残留守卫
      `chat-declarations/${ID}/x`,                          // 5 子目录
      'chat-declarations/TAB-0123456789ABCDEF.json',        // 6 大写前缀
      'chat-declarations/tab-0123456789ABCDEF.json',        // 7 大写十六进制
      'chat-declarations/tab-0123456789abcde.json',         // 8 15 位
      'chat-declarations/tab-0123456789abcdef0.json',       // 9 17 位
      'chat-declarations/../x.json',                        // 10 穿越
      `chat-declarations//${ID}.json`,                      // 11 空段别名
      `/chat-declarations/${ID}.json`                       // 12 绝对路径
    ];
    assert.equal(rejects.length, 12);
    for (const path of rejects) {
      assert.equal(isUploadableTimelinePath(path), false, `不得接受：${path}`);
    }
    // 已删除的协议路径不再可上传（字面量与旧别名都不行）。
    assert.equal(isUploadableTimelinePath('chat-requests/cr-0123456789abcdef.json'), false);
    assert.equal(isUploadableTimelinePath('chat-requests/cr-0123456789abcdef.ack.json'), false);
    // 既有时间线口径与隐藏行口径一条都没放松。
    assert.equal(isUploadableTimelinePath('chats/index.jsonl'), true);
    assert.equal(isUploadableTimelinePath('timeline/schema.json'), true);
    assert.equal(isUploadableTimelinePath('timeline/2026-11-28/records.json'), true);
    assert.equal(isUploadableTimelinePath('devices/tablet-a/open.jsonl'), false);
  });

  test('WS-11 partitionDirtyPaths：声明文件进 uploadable，残留 / 子目录 / 裸目录进 notUploadable', () => {
    const dirty = [DECL, BAK, `chat-declarations/${ID}/x`, 'chat-declarations/',
      'timeline/2026-11-28/records.json', 'chats/index.jsonl'];
    const split = partitionDirtyPaths(dirty);
    assert.deepEqual(split.uploadable, [DECL, 'timeline/2026-11-28/records.json', 'chats/index.jsonl']);
    // 裸目录按既有归一化口径报成 `chat-declarations`（尾斜杠本来就不是路径形状）。
    assert.deepEqual(split.notUploadable, [BAK, `chat-declarations/${ID}/x`, 'chat-declarations']);
    // 归一化同形路径与精确字面量同键：不能让先到的别名占住去重键、压制合法路径（两种到达顺序）。
    const aliasFirst = partitionDirtyPaths([`chat-declarations//${ID}.json`, DECL]);
    assert.deepEqual(aliasFirst.uploadable, [DECL]);
    assert.deepEqual(aliasFirst.notUploadable, [], '别名不冒充不可上传项');
    const literalFirst = partitionDirtyPaths([DECL, `chat-declarations//${ID}.json`]);
    assert.deepEqual(literalFirst.uploadable, [DECL]);
    assert.deepEqual(literalFirst.notUploadable, []);
    // 没有真字面量时，别名仍计入 notUploadable，且自身之间照旧去重。
    const onlyAlias = partitionDirtyPaths([`chat-declarations//${ID}.json`, `chat-declarations//${ID}.json`]);
    assert.deepEqual(onlyAlias.uploadable, []);
    assert.deepEqual(onlyAlias.notUploadable, [`chat-declarations//${ID}.json`]);
  });

  test('WS-12 stagePathsForCycle：声明文件总是随周期走（与 days 无关），别名与残留不进集合', () => {
    const dirty = [DECL, 'timeline/2026-11-28/records.json', BAK, 'chats/index.jsonl'];
    assert.deepEqual(stagePathsForCycle([], dirty, []), [DECL, 'chats/index.jsonl'],
      '声明文件不受 days 为空影响');
    assert.deepEqual(stagePathsForCycle([], dirty, ['2026-11-28']),
      [DECL, 'timeline/2026-11-28/records.json', 'chats/index.jsonl']);
    assert.deepEqual(stagePathsForCycle([], [`chat-declarations//${ID}.json`, DECL], []), [DECL],
      '归一化别名不算声明文件');
    assert.deepEqual(stagePathsForCycle([`chat-declarations//${ID}.json`], undefined, []), [],
      'changedPaths 也必须过原始字面量守卫');
    assert.deepEqual(stagePathsForCycle([DECL], undefined, []), [DECL]);
    assert.equal(timelineDayOfPath(DECL), null, '声明文件不属于任何日');
    assert.equal(daysInStageSet([DECL]), 0, '不改变 [v2] sync <n> days 的日数');
  });

  test('WS-13 窄例外互不冒充，且上传范围与 model/chatDeclaration 的判断完全一致', () => {
    // 既不是隐藏行也不是声明文件的目录级写法一律拒绝（没有 chats/ 或 chat-declarations/ 前缀放宽）。
    assert.equal(isUploadableTimelinePath('chats'), false);
    assert.equal(isUploadableTimelinePath('chat-declarations'), false);
    assert.equal(isUploadableTimelinePath('chats/chats.jsonl'), false);
    assert.equal(isUploadableTimelinePath(`chat-declarations/timeline/${ID}.json`), false);
    assert.equal(isUploadableTimelinePath(`${DECL}.tmp-1-2`), false, '残留后缀照拒');
    // 两处判据必须是同一个（模型侧与上传范围侧不能各写一份正则再漂移）。
    for (const path of [DECL, BAK, 'chat-declarations/', `chat-declarations//${ID}.json`,
      `chat-declarations/${ID}/x`, `${DECL}.tmp-1-2`, 'chats/index.jsonl',
      'chat-requests/cr-0123456789abcdef.json']) {
      const expected = isChatDeclarationUploadPath(path);
      assert.equal(isUploadableTimelinePath(path), expected || path === 'chats/index.jsonl',
        `上传范围与 chatDeclaration 必须同口径：${path}`);
    }
  });
});

describe('mod-app-chat-hide：**逐条**入口与写者形状（源码守卫）', () => {
  test('WS-04 列表行只有一个单 id 删除按钮，没有多选 / 长按 / 滑动 / 批量 API', () => {
    assert.match(chatsPage, /pendingId: string = ''/, '待确认项只能是单个 id');
    assert.equal(/pendingIds|selectedIds|checkedIds/.test(chatsPage), false, '不得有多选集合');
    assert.match(chatsPage, /private askHide\(id: string\): void/, '入口只收一个 id');
    assert.match(chatsPage, /chatStore\.hideChat\(id\)/, '确认只调用该行的 id');
    for (const banned of ['LongPressGesture', 'onLongPress', '.swipeAction(', 'hideAll', 'hideMany', 'deleteAll']) {
      assert.equal(chatsPage.includes(banned), false, `禁止手势 / 批量：${banned}`);
    }
    const body = confirmHideBody(chatsPage);
    assert.equal(body.includes('hideChat(ids'), false, '不得有复数 id 的写 API');
    assert.match(body, /await this\.reload\(\)/, '无论成败都重读索引，不留乐观隐藏');
  });

  test('WS-05 确认 sheet 逐字渲染 chatHidePlanOf；写者只有单 id / 四阶段 / 无恢复', () => {
    for (const field of ['title', 'lines', 'confirmLabel', 'cancelLabel']) {
      assert.match(chatsPage, new RegExp(`this\\.hidePlan\\.${field}`), `sheet 必须渲染 ${field}`);
    }
    assert.match(chatStore, /async hideChat\(id: string\): Promise<HideOutcome>/);
    assert.equal(/hideChat\(ids\s*:/.test(chatStore), false);
    assert.equal(/['"]unarchive['"]/.test(chatStore), false, '写者不产出 unarchive 行');
    assert.equal(chatStore.includes('op: \'archive\''), false, '行形状只由 chatHide.hideLineOf 决定');
    assert.match(chatStore, /hideReasonOf\(stage\)/, '四阶段文案统一经 hideReasonOf');
    for (const stage of ['prepare', 'write', 'commit', 'push']) {
      assert.match(chatStore, new RegExp(`this\\.hideFailure\\('${stage}'\\)`), `必须接线阶段 ${stage}`);
    }
    assert.match(chatStore, /HIDE_INDEX_PATH/, '提交路径只能是精确白名单里的那一条');
  });

  test('WS-05A 会话发布尾注两种拼写都不在 ets 源码 / git 桥里（防漂移源码守卫）', () => {
    const sources = listFiles(ETS_ROOT).concat([bridgePath]);
    assert.ok(sources.length > 1, '守卫必须真的扫到文件，不能空集 vacuous pass');
    for (const file of sources) {
      const text = readFileSync(file, 'utf8');
      for (const trailer of ['dsh-dots-chat-export:', 'dsh-dots-chat-sync:']) {
        assert.equal(text.includes(trailer), false, `${file} 不得出现会话发布尾注：${trailer}`);
      }
    }
  });

  test('WS-06 读侧渲染 chat / dots 两种云端 preset，写侧白名单复核两种云端 preset（工作会话不可隐藏）', () => {
    assert.match(chatListModel, /export type ChatSessionPreset = 'chat' \| 'dots' \| 'other'/);
    assert.match(chatListModel, /raw\.type === 'session'/);
    assert.match(chatListModel, /raw\.type === 'agent-preset\/selected'/);
    assert.match(chatListModel, /export function filterChatPreset\(/);
    assert.match(chatListModel, /preset === 'chat' \|\| preset === 'dots'/, '两种云端种类都准入');
    assert.match(chatListModel, /preset: preset/, '准入时把投影派生到条目字段，供分段使用');
    assert.match(chatStore, /filterChatPreset\(merged, presets\)/, '列表只返回云端 preset 条目（声明行带上自己的 preset 一起过准入）');
    assert.match(chatStore, /mergeDeclaredRows\(exported, this\.readDeclarations\(\)\)/,
      '声明行必须在准入之前并进列表');
    assert.match(chatStore, /this\.readSessionPreset\(entry\.id\)/, '每条索引行都要查 preset');
    const writer = chatStore.slice(chatStore.indexOf('async hideChat('));
    // 这条守卫管的是「只有云端种类可写」，不是「写口必须长得像 chat」：
    // dots 现在也是云端、也渲染出可点行，必须与 chat 一样可隐藏；工作种类（other）仍一律 prepare 早退。
    // 所以按产品规则把字面量从单一 chat 放宽到恰好 chat / dots 两个白名单成员，并且更严：
    // 任何第三种 preset（standard / null / 缺字段 / 未知值）都不允许通过。
    assert.match(writer, /const preset: ChatSessionPreset = this\.readSessionPreset\(safeId\)/,
      '写口必须先取真实投影 preset');
    // b40：声明行没有投影，第二证据只允许是「一条可读声明」（不是任意 preset 字段）。
    assert.match(writer, /const declared: boolean = this\.hasDeclaration\(safeId\)/,
      '写口必须显式取「本机有没有可读声明」');
    assert.match(writer, /if \(!declared && preset !== 'chat' && preset !== 'dots'\)/,
      '写口白名单必须恰好接受 chat / dots 两种云端种类（声明行是唯一额外证据）');
    assert.doesNotMatch(writer, /preset !== 'other'/, '不得放宽成「不是 other」的黑名单');
    const writeIndex = writer.indexOf('this.writeHideText(');
    const presetCheck = writer.indexOf("const declared: boolean = this.hasDeclaration(safeId)");
    assert.ok(presetCheck >= 0 && presetCheck < writeIndex, 'preset / 声明检查必须在任何写动作之前');
    // 没有从标题 / 工作区 / index.kind 猜测 preset 的第二来源
    assert.equal(/presetOf\(\s*entry\.title|presetOf\(\s*entry\.kind/.test(chatListModel), false);
  });

  // b63b 按名替换（契约变更，严格更强，不是删除/放宽）：
  // old（逐字）：
  //   test('WS-07 行只来自 visibleChats：工作会话连行尾按钮都不会出现', () => {
  //     assert.match(chatsPage, /ForEach\(\s*this\.visibleChats,[\s\S]{0,500}this\.ChatRow\(item\.id/);
  //     assert.equal(/ForEach\(\s*this\.chats,[\s\S]{0,300}this\.ChatRow/.test(chatsPage), false);
  //     assert.match(chatsPage, /this\.askHide\(id\)/, '按钮只把可见行的 id 交给确认');
  //   });
  // new：行只来自 visibleChats 经 groupChatsByTime 分组后的摊平——外层唯一数据源必须是
  // groupChatsByTime(this.visibleChats)（参数逐字钉死；喂 this.chats 即绕过分段/搜索过滤，
  // 工作会话会从组标题下长出来）、行只经内层 ForEach(group.chats) 渲染且恰一处渲染点、
  // 组标题只画 Text(label) 且不携带行动作（标题不是行，不得计入会话）、裸 ForEach(this.visibleChats)
  // 平铺与 ForEach(this.chats) 双双绝迹（后者是 old 的负控，原样保留）。再加语义半边：
  // 纯函数摊平后与输入集合严格相等（每行恰一次、桶序、demo 标签序），把「渲染的集合」钉到行为上。
  // 源码断言跑剥注释后的代码（stripComments）：注释里写了 groupChatsByTime(...) 也不算达标。
  test('WS-07 行只来自 visibleChats 的分组摊平：工作会话连行尾按钮都不会出现（组标题不是行）', () => {
    const chatsCode = stripComments(chatsPage);
    // 数据源逐字：恰一处 groupChatsByTime(this.visibleChats)，且必须是 visibleChats 不是未过滤的 chats。
    assert.match(chatsCode, /import \{[^}]*\bgroupChatsByTime\b[^}]*\} from '\.\.\/model\/chatList';/,
      'Chats 页必须从纯模型 import groupChatsByTime（分组逻辑只有一份）');
    assert.equal((chatsCode.match(/groupChatsByTime\(this\.visibleChats\)/g) ?? []).length, 1,
      '外层数据源必须恰好一处且参数逐字是 this.visibleChats');
    assert.equal(/groupChatsByTime\(this\.chats\)/.test(chatsCode), false,
      '不得把未过滤的 this.chats 喂给分组（会绕过分段 + 搜索，工作会话重新进组）');
    assert.match(chatsCode, /ForEach\(\s*groupChatsByTime\(this\.visibleChats\),\s*\(group: ChatTimeGroup\)/,
      '外层 ForEach 必须直接遍历 visibleChats 的分组结果');
    // 行的唯一渲染点在内层：ChatList 切片里 ChatRow 恰一处、ForEach 恰两处（外层组 + 内层行）。
    const listStart = chatsCode.indexOf('\n  ChatList() {');
    assert.ok(listStart >= 0, '必须存在 ChatList builder');
    const listEnd = chatsCode.indexOf('\n  EmptyCloudChats() {', listStart);
    assert.ok(listEnd > listStart, 'ChatList 切片必须能截到下一个 builder 为止（非空集才有意义）');
    const chatListCode = chatsCode.slice(listStart, listEnd);
    assert.match(chatListCode, /ForEach\(\s*group\.chats,\s*\(item: ChatIndexEntry\)[\s\S]{0,400}this\.ChatRow\(item\.id/,
      '行必须经内层 ForEach(group.chats) 渲染，每行仍只认 item.id');
    assert.equal((chatListCode.match(/this\.ChatRow\(/g) ?? []).length, 1,
      'ChatList 里行渲染点必须恰好一处（第二处即第二条绕过 visibleChats 的路）');
    assert.equal((chatListCode.match(/ForEach\(/g) ?? []).length, 2,
      'ChatList 里必须恰好两层 ForEach（组 + 行），不得再有第三条平铺数据源');
    assert.equal((chatListCode.match(/this\.GroupHeader\(group\.label\)/g) ?? []).length, 1,
      '组标题必须恰好一处、只从 group.label 来');
    assert.ok(chatListCode.indexOf('this.GroupHeader(group.label)') <
      chatListCode.indexOf('ForEach(\n                group.chats') ||
      chatListCode.indexOf('this.GroupHeader(group.label)') <
      chatListCode.indexOf('group.chats'),
      '组标题必须在组内行之前渲染（先标题后行）');
    // 平铺形态双双绝迹：visibleChats 平铺是被替换的 old 正控、this.chats 平铺是 old 负控（原样保留）。
    assert.equal(/ForEach\(\s*this\.visibleChats,/.test(chatsCode), false,
      '裸 ForEach(this.visibleChats) 平铺必须绝迹（行只能经分组进来）');
    assert.equal(/ForEach\(\s*this\.chats,[\s\S]{0,300}this\.ChatRow/.test(chatsCode), false);
    assert.match(chatsCode, /this\.askHide\(id\)/, '按钮只把可见行的 id 交给确认');
    // 组标题不是行：GroupHeader 块只画 Text(label)，不得携带行动作 / 行渲染 / 任何 id 出口。
    const headerStart = chatsCode.indexOf('GroupHeader(label: string)');
    assert.ok(headerStart >= 0, '必须存在 GroupHeader builder');
    const headerEnd = chatsCode.indexOf('ChatList()', headerStart);
    assert.ok(headerEnd > headerStart, 'GroupHeader 切片必须能截到下一个 builder 为止');
    const groupHeaderCode = chatsCode.slice(headerStart, headerEnd);
    assert.match(groupHeaderCode, /Text\(label\)/, '组标题只渲染 label 本身');
    for (const rowAction of ['ChatRow(', 'askHide', 'openDetail', 'ActionButton', 'onClick']) {
      assert.equal(groupHeaderCode.includes(rowAction), false,
        `组标题不得携带行动作「${rowAction}」（标题不是行，不得计入会话）`);
    }
    // 语义半边：纯函数对任意 visibleChats 快照摊平后与输入严格相等（每行恰一次、桶序、标签序）。
    const visible = [
      { id: 't', title: 't', updatedAt: '2026-11-18T00:20', messageCount: 1, sha256: '', preset: 'chat' },
      { id: 'y', title: 'y', updatedAt: '2026-11-17T20:00', messageCount: 1, sha256: '', preset: 'chat' },
      { id: 'old', title: 'old', updatedAt: '2026-01-01T12:00', messageCount: 1, sha256: '', preset: 'chat' },
      { id: 'future', title: 'future', updatedAt: '2027-01-01T00:00', messageCount: 1, sha256: '', preset: 'dots' },
      { id: 'unknown', title: 'unknown', updatedAt: '', messageCount: 0, sha256: '', preset: 'chat' }
    ];
    const groups = groupChatsByTime(visible, new Date(2026, 10, 18, 0, 30, 0, 0).getTime());
    assert.deepEqual(groups.map((group) => group.label), ['今天', '昨天', '更早', '时间未知'],
      '组标签/组序照纯模型（demo 今天/昨天在前、尾桶在后；空桶 7 天内/30 天内不出）');
    const flat = groups.flatMap((group) => group.chats);
    assert.deepEqual(flat.map((chat) => chat.id), ['t', 'future', 'y', 'old', 'unknown'],
      '摊平顺序 = 桶序内保持输入序（未来行钳进第一桶，不丢、不另造组）');
    assert.deepEqual(flat.map((chat) => chat.id).sort(), visible.map((chat) => chat.id).sort(),
      '渲染集合与 visibleChats 严格相等（不多一行、不少一行）');
    assert.equal(new Set(flat.map((chat) => chat.id)).size, flat.length,
      '每行恰好渲染一次，组标题不得被计入会话行');
    assert.equal(flat.some((chat) => chat.id === 'work'), false,
      '不在 visibleChats 内的工作会话不可能出现在任何组里（链条：applyQuery 过滤 → 分组 → 内层行）');
  });

  test('WS-08 三处视图分段都只认投影派生 preset，不认 index.kind', () => {
    assert.match(chatListModel, /export function filterBySegment\(/);
    assert.match(chatListModel, /`kind` 只是第二来源/, '中文注释钉住「投影胜出」');
    assert.match(chatsPage, /filterBySegment\(this\.chats, this\.kind\)/, 'Chats 页按投影分段');
    assert.equal(/filterByKind\(this\.chats/.test(chatsPage), false, 'Chats 页不得按索引 kind 分段');
    assert.match(chatsPage, /item\.preset === 'dots' \? 'dots' : 'chat'/, '行徽章只认投影派生字段');
    assert.equal(/item\.kind === 'dots'/.test(chatsPage), false, '行徽章不得读索引 kind');
    // b69 retarget：DotsPane / CloudChatPane 合并为 LocalDshPane；合并列表不再按分段过滤
    // （一次展示 chat + dots 两种准入会话），但排序与徽章仍只认投影派生 preset，不读 index.kind。
    const localDsh = readFileSync(join(ETS_ROOT, 'pages', 'panes', 'LocalDshPane.ets'), 'utf8');
    assert.match(localDsh, /sortChats\(result\.entries, 'updated'\)/, 'LocalDshPane 合并列表按更新时间排序全部准入会话');
    assert.equal(/filterBySegment\(|filterByKind\(/.test(localDsh), false,
      'LocalDshPane 合并列表不再按分段过滤（chat + dots 一次展示）');
    assert.match(localDsh, /item\.preset === 'dots' \? KIND_LABEL_DOTS : KIND_LABEL_CLOUD/,
      '合并列表徽章只认投影派生字段 preset');
    assert.equal(/item\.kind ===/.test(localDsh), false, '合并列表徽章不得读索引 kind');
  });

  test('WS-09 任何视图不得用 entry.kind 决定分段/可见性', () => {
    // 【规则：以后要放宽先读完这段，别再加临时正则】
    // 唯一真相是 session.jsonl 投影出的 preset（filterChatPreset 派生、filterBySegment 消费）；
    // chats/index.jsonl 复制来的 entry.kind 是第二来源，视图（以及视图 outsourcing 出去的
    // 助手）不得拿它决定分段或可见性。
    //
    // 【禁止】严格口径 = pages/** + 所有 import model/chatList 的源文件：
    //   A. 除白名单外任何 `.kind` / `['kind']` 属性读——不挑变量名，所以别名
    //      `const e = entry; e.kind` 一样拦；switch / GROUP[entry.kind] / 无比较读
    //      都由这一条统一覆盖，不再依赖「有没有 ===」；
    //   B. 行名 entry/item/row/chat/chatEntry 上的 `[K]` 计算键读（K 为任意标识符），
    //      专门钉住 `entry[K] === 'dots'` 这种没有 kind 字面量的绕法；
    //   C. 任何解构出 kind 的写法 `{ kind } = x` / `{ kind: k } = x`；
    //   D. `filterBySegment(..., <第二参数含 kind>)`——把索引 kind 直接喂进分段函数
    //      根本不需要比较运算符，所以单独钉死（即便 A 被白名单遮掉也仍然红）。
    //
    // 【允许】this.kind 是页面 UI 段状态（路由只读它）；params['kind'] === 'dots'
    //   是 readKindParam 的路由入参判别（预选 UI 段，也不是索引行）；
    //   kind: 是对象键 / 形参名，压根不是属性读；
    //   result.kind === 'ok' 与 modelsKindLabel(result.kind) 是 SettingsApi 的模型
    //   拉取判别联合，与会话行毫无关系。这些形状先被遮成等长空格，剩下的代码才受审。
    //   白名单刻意逐字精确：不能泛化成「任意 result.kind」，否则别名可以借这个名字溜走。
    //
    // 【范围】严格口径放 pages/** 与 chatList 的全部导入者（助手想拿到行对象就得
    //   import 它的类型/函数，逃不出这张网）；另外 model/services/common 再用窄口径
    //   （行名 entry/chatEntry/row/chat 的 kind 读 + C + D）扫一遍，堵住「不 import
    //   却收了个结构相同的行对象」的助手。这三个目录没有用严格口径，是因为
    //   result / decision / spec / object.kind 是大量合法的判别字段，全禁会淹没真信号。
    // ────────────────────────────────────────────────────────────────────────

    const files = listFiles(ETS_ROOT).filter((file) => /\.(?:ets|ts)$/.test(file));
    assert.ok(files.length > 1, '源码扫描必须是非空集合，不能 vacuous pass');
    const relOf = (file) => file.replace(/\\/g, '/');
    const isPage = (file) => relOf(file).includes('/pages/');
    const fromChatList = /from\s*['"][^'"]*model\/chatList['"]/;
    const sources = files.map((file) => ({ file, raw: readFileSync(file, 'utf8') }));
    const strictSources = sources.filter(({ file, raw }) => isPage(file) || fromChatList.test(raw));
    assert.ok(strictSources.some(({ file }) => relOf(file).endsWith('/pages/Chats.ets')),
      '扫描集合必须包含 pages/Chats.ets');
    assert.ok(strictSources.some(({ file }) => !isPage(file)),
      '扫描集合必须包含 pages 外的 chatList 导入者（services/chatStore.ets），否则助手仍能逃逸');
    const wideSources = sources.filter(({ file }) => /\/(?:model|services|common)\//.test(relOf(file)));
    assert.ok(wideSources.length > 1, 'model/services/common 的助手扫描不能是空集');

    // 先剥注释、再把白名单遮成等长空格（换行不动，报错仍可定位行号）。
    const allowed = [
      /this\.kind/g,
      /params\s*\[\s*['"]kind['"]\s*\]\s*===\s*['"]dots['"]/g,
      /result\.kind\s*===\s*['"]ok['"]/g,
      /modelsKindLabel\(\s*result\.kind\s*\)/g
    ];
    const masked = (raw) => allowed.reduce(
      (text, re) => text.replace(re, (hit) => hit.replace(/[^\n]/g, ' ')),
      stripComments(raw));

    // A/B：严格口径认任何 .kind 读；助手窄口径只认行名，避开合法判别字段。
    const strictKindRead = /\.\s*kind\b|\[\s*['"]kind['"]\s*\]|\b(?:entry|item|row|chat|chatEntry)\s*\[\s*[A-Za-z_$]\w*\s*\]/;
    const helperKindRead = /\b(?:entry|chatEntry|row|chat)\s*(?:\?\.\s*)?\.\s*kind\b|\b(?:entry|chatEntry|row|chat)\s*\[\s*(?:['"]kind['"]|[A-Za-z_$]\w*)\s*\]/;
    // C/D：两种口径共用。
    const kindDestructure = /\{[^{}]*\bkind\b[^{}]*\}\s*=/;
    const kindIntoSegment = /\bfilterBySegment\s*\([^)]*,[^)]*(?:\.\s*kind\b|\[\s*['"]kind['"]\s*\])/;

    for (const { file, raw } of strictSources) {
      const code = masked(raw);
      // D 先判：让「直接把 kind 喂进分段函数」有自己的报错，便于定位这类无比较读。
      assert.equal(kindIntoSegment.test(code), false,
        `${file} 不得把 kind 当第二参数喂给 filterBySegment`);
      assert.equal(strictKindRead.test(code), false,
        `${file} 不得读索引行 kind（别名 / 计算键 / 无比较读都算）`);
      assert.equal(kindDestructure.test(code), false,
        `${file} 不得解构 kind 再拿它分段`);
    }
    for (const { file, raw } of wideSources) {
      const code = masked(raw);
      assert.equal(kindIntoSegment.test(code), false,
        `${file} 助手不得把 kind 喂给 filterBySegment`);
      assert.equal(helperKindRead.test(code), false,
        `${file} 助手不得读行名 kind 再交给视图`);
      assert.equal(kindDestructure.test(code), false,
        `${file} 助手不得解构 kind`);
    }
  });
});

// mod-chat-declaration（b40）：服务层接线。声明行没有 `chats/<id>/session.jsonl`，所以
// ① 合并必须发生在准入之前、② 声明自己的 kind 在合并时就派生成 preset、③ 详情页不许把它
// 当成一份空会话；否则「刚写下的那一行」会在准入/详情两处被静默吞掉。
describe('mod-chat-declaration：listChats 合并顺序 / loadChat 诚实态 / 唯一写者（源码守卫）', () => {
  const listBody = chatStore.slice(chatStore.indexOf('async listChats('), chatStore.indexOf('async loadChat('));
  const detailBody = chatStore.slice(chatStore.indexOf('async loadChat('),
    chatStore.indexOf('mod-app-chat-hide 窄写通道'));

  test('WS-20 列表：读声明 → mergeDeclaredRows → filterChatPreset，且索引缺失时不再提前 return', () => {
    assert.match(chatStore, /private readDeclarations\(\): DeclarationRow\[\]/);
    assert.match(chatStore, /CHAT_DECLARATIONS_DIR/, '声明目录名只能来自模型常量');
    assert.match(chatStore, /isChatSessionId\(id\)/, '文件名必须是合法 tab- id');
    assert.match(chatStore, /parseDeclarations\(texts\)/, '解析只能走纯模型（不在这里重写规则）');
    assert.match(chatStore, /mergeDeclaredRows\(exported, this\.readDeclarations\(\)\)/);
    const mergeAt = listBody.indexOf('mergeDeclaredRows(exported, this.readDeclarations())');
    const gateAt = listBody.indexOf('filterChatPreset(merged, presets)');
    assert.ok(mergeAt >= 0, '列表必须真的合并声明');
    assert.ok(gateAt > mergeAt, '声明必须在准入之前合并（否则没有 session 投影的声明行会被丢掉）');
    assert.equal(listBody.includes('if (!this.fileExists(path))'), false,
      '索引不存在时不得提前返回空列表：刚写下的声明必须能出现（还没拉过仓库的设备）');
    assert.match(listBody, /if \(this\.fileExists\(path\)\)/, '索引存在才读它，不存在就直接读声明');
    assert.match(chatListModel, /export function mergeDeclaredRows\(/);
    assert.match(chatListModel, /preset: preset/, '合并时就要把声明自己的 kind 派生成 preset');
  });

  test('WS-21 loadChat：声明行只得到「会话文件不完整」，绝不伪造一份空会话', () => {
    assert.match(detailBody, /if \(!this\.fileExists\(metaPath\) \|\| !this\.fileExists\(sessionPath\)\)/,
      '详情只认 chats\/<id>\/{meta,session}.json 两件齐备');
    assert.match(detailBody, /REASON_INCOMPLETE/);
    assert.equal(/declared|hasDeclaration|chat-declarations/i.test(detailBody), false,
      '详情分支不得为声明行开任何后门（ok:true + 空消息会撒谎说「会话是空的」）');
    const okBranches = (detailBody.match(/ok: true/g) || []).length;
    assert.equal(okBranches, 1, '只有一个成功出口，且在两件文件读出之后');
    assert.ok(detailBody.indexOf('const parsed: ChatMessageParse = toMessages(sessionText);') > 0);
  });

  test('WS-22 唯一写者：chatDeclarationStore 原子写 + 撞名重铸 + 失败清理 + 触发既有周期', () => {
    assert.match(declarationStore, /async declare\(title: string, kind: DeclarationKind\): Promise<ChatDeclareOutcome>/);
    assert.match(declarationStore, /const ID_MAX_TRIES: number = 3;/, '撞名最多重铸 3 次');
    assert.match(declarationStore, /newChatSessionId\(randomHex16\(\)\)/);
    assert.match(declarationStore, /const tmp: string = `\$\{path\}\.tmp-\$\{Date\.now\(\)\}`/,
      'tmp 写：正式文件在 rename 之前不会被创建');
    assert.match(declarationStore, /if \(!this\.readBackMatches\(tmp, text\)\)/,
      '回读校验：写不一致就失败关闭');
    assert.match(declarationStore, /fs\.renameSync\(tmp, path\)/, '只有回读一致才 rename');
    assert.match(declarationStore, /if \(!this\.readBackMatches\(path, text\)\)/,
      '终态回读：ok 只在磁盘上那份字节与声明一致之后成立');
    assert.match(declarationStore, /buildDeclarationText\(id, title, kind, Date\.now\(\)\)/,
      '字节形状只由模型生成');
    assert.match(declarationStore, /globalRefreshCoordinator\.runOnce\(/,
      '写完之后触发的是**既有**后台周期（没有新按钮 / 新触发器）');
    assert.equal(declarationStore.includes('chat-requests'), false, '旧请求协议不得在这里复活');
    // 每个失败路径都收拾自己的 tmp：写入失败 / 回读不一致 / rename 失败 / 终态不一致 四处各一次，
    // 再加上 removeFileQuietly 自身的实现，共 ≥4 次调用。
    const cleanups = (declarationStore.match(/this\.removeFileQuietly\(/g) || []).length;
    assert.ok(cleanups >= 4, `失败路径必须删掉自己的 tmp（实测 ${cleanups} 处清理调用）`);
    assert.match(declarationStore, /fs\.unlinkSync\(path\)/, '清理用的是文件删除');
    assert.equal(declarationStore.includes('现场保留'), false,
      '不许再把 tmp 留在声明目录里（下一次列目录会把它当坏声明）');
    // 全仓只有一个写者：services 里只有两个文件提到声明目录，且只有 chatDeclarationStore 写它。
    const mentioning = listFiles(join(ETS_ROOT, 'services'))
      .filter((file) => /\.ets$/.test(file) && readFileSync(file, 'utf8').includes('CHAT_DECLARATIONS_DIR'));
    assert.deepEqual(mentioning.map((file) => file.replace(/\\/g, '/').split('/').pop()).sort(),
      ['chatDeclarationStore.ets', 'chatStore.ets'],
      'chatStore 只读目录名，写者只有 chatDeclarationStore');
    assert.equal(chatStore.includes('writeDeclarationText'), false, 'chatStore 不得成为第二个声明写者');
    assert.equal(/mkdirSync\([^;]*CHAT_DECLARATIONS_DIR/.test(chatStore), false, 'chatStore 不得建声明目录');
    assert.match(declarationStore, /private writeDeclarationText\(/);
    assert.match(declarationStore, /fs\.mkdirSync\(dir, true\)/);
  });

  test('WS-23 declare() 单飞 + 与 hideChat 同一把提交锁 + ok 只在落盘之后', () => {
    assert.match(declarationStore, /private inFlight: boolean = false;/);
    assert.match(declarationStore, /if \(this\.inFlight\) \{\s*return \{ ok: false, id: '', reason: REASON_BUSY \};/,
      '双击必须直接返回 typed 原因，不铸第二个 id');
    assert.match(declarationStore, /this\.inFlight = true;/);
    assert.match(declarationStore, /finally \{\s*this\.inFlight = false;/,
      '闸必须在 finally 释放（任何失败都不能把新建永久卡死）');
    assert.match(declarationStore, /bridgeGitRunner\.withWriteLock\(/,
      'declare 必须拿 hideChat 的同一把提交锁');
    assert.match(declarationStore, /const outcome: ChatDeclareOutcome = await this\.declareUnderLock\(title, kind\);/);
    assert.match(declarationStore, /if \(outcome\.ok\) \{\s*void this\.kickCycle\(\);/,
      '只有写成功之后才触发周期（失败不打扰后台）');
    const okIndex = declarationStore.indexOf("return { ok: true, id: id, reason: '' };");
    const readBackIndex = declarationStore.indexOf('if (!this.readBackMatches(path, text))');
    assert.ok(okIndex > readBackIndex, 'ok:true 必须排在终态回读之后');
    assert.equal(declarationStore.includes('REASON_BUSY'), true);
  });
});
