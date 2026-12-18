// b74 / mod-app-copy-b74：`云端会话` 可见文案残留修复（只改这两处，不进 b73 的 43 文件大改名）。
//
// b73 把页头 / 空态 / 面板改成了「同步会话」，但漏了两处运行时可见文案：
//   - `pages/Chats.ets` 首次加载的圆环标题 `loadingText('云端会话')` → `loadingText('同步会话')`
//   - `pages/ChatDetail.ets` 缺 meta.title 时的页头兜底 `FALLBACK_TITLE = '云端会话'` → `'同步会话'`
// `model/chatDeclaration.DECLARED_DETAIL` 是声明行的诚实现状句，另有用途，本批不动。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { ETS_ROOT, listFiles, readApp, readEts, relToEts, stripComments } from './helpers/etsSource.mjs';
import { requireOverlayRestored } from './guard.mjs';

requireOverlayRestored('copyLabelsB74.test.mjs');

const ACTIVE_OLD = '云端会话';

function activeCodeFiles() {
  const files = [
    ...listFiles(join(ETS_ROOT, 'main'), ['.ets', '.ts']),
    ...listFiles(join(ETS_ROOT, 'harmony'), ['.ets', '.ts'])
  ];
  return files.filter((file) => relToEts(file) !== 'main/ets/pages/Index.ets');
}

describe('b74 文案修复：云端会话 → 同步会话', () => {
  test('CPD-01 Chats 首次加载标题逐字改为「同步会话」', () => {
    const chats = readEts('main/ets/pages/Chats.ets');
    assert.ok(chats.includes("title: loadingText('同步会话'),"),
      'Chats 的加载标题必须是 loadingText(\'同步会话\')');
    assert.equal(chats.includes("loadingText('云端会话')"), false,
      'Chats 不得保留 loadingText(\'云端会话\')');
  });

  test('CPD-02 ChatDetail 缺标题时的页头兜底逐字改为「同步会话」', () => {
    const detail = readEts('main/ets/pages/ChatDetail.ets');
    assert.ok(detail.includes("const FALLBACK_TITLE: string = '同步会话';"),
      'ChatDetail 的 FALLBACK_TITLE 必须是「同步会话」');
    assert.equal(detail.includes("const FALLBACK_TITLE: string = '云端会话';"), false,
      'ChatDetail 不得保留旧的「云端会话」兜底标题');
  });

  test('CPD-03 活动源码（剥注释后）不再有「云端会话」字符串字面量；注释里的历史说明不受影响', () => {
    const violations = [];
    for (const file of activeCodeFiles()) {
      const code = stripComments(readFileSync(file, 'utf8'));
      if (code.includes(`'${ACTIVE_OLD}'`) || code.includes(`"${ACTIVE_OLD}"`) ||
          code.includes(`\`${ACTIVE_OLD}\``)) {
        violations.push(relToEts(file));
      }
    }
    assert.deepEqual(violations, [],
      `活动代码不得残留「云端会话」可见字面量：\n${violations.join('\n')}`);
  });

  test('CPD-04 DECLARED_DETAIL 原样保留（声明行的现状句不改）', () => {
    const model = readApp('entry/src/main/ets/model/chatDeclaration.ts');
    assert.ok(model.includes("export const DECLARED_DETAIL: string = '已在本机创建；内容会随后台同步到达';"),
      'DECLARED_DETAIL 必须保持 b48 的既有句子');
  });

  test('CPD-05 旧残留不在用户可见文案里（Chats / ChatDetail 全文件搜索）', () => {
    for (const rel of ['main/ets/pages/Chats.ets', 'main/ets/pages/ChatDetail.ets']) {
      const raw = readFileSync(join(ETS_ROOT, rel), 'utf8');
      const code = stripComments(raw);
      assert.equal(code.includes(ACTIVE_OLD), false, `${rel} 的可见代码不得含「${ACTIVE_OLD}」`);
    }
  });
});
