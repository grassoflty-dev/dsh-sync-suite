import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { ETS_ROOT, listFiles, relToEts, stripComments } from './helpers/etsSource.mjs';
import {
  EMPTY_TITLE_MARKERS,
  FALLBACK_ACTION_MESSAGE,
  UNRESOLVABLE_ACTION_MESSAGE,
  findEmptyStateActionViolations,
  findEmptyStateBypass,
  scanEmptyStateActions
} from './helpers/emptyStateScan.mjs';
describe('空态 doctrine：面板不再旁路 EmptyState（old→new，只收紧不放宽）', () => {
  test('ED-01 扫描入口页和日程面板', () =>
  {
    const files = listFiles(join(ETS_ROOT, 'main', 'ets', 'pages'), ['.ets']);
    assert.ok(files.length >= 9, `pages 递归扫描必须 >= 9 个 .ets，实测 ${files.length}`);
    for (const name of ['Home.ets', 'SchedulePane.ets']) {
      assert.ok(files.some((file) => file.replace(/\\/g, '/').endsWith(`/${name}`)),
        `扫描集合必须包含 ${name}`);
    }
    assert.ok(EMPTY_TITLE_MARKERS.length >= 3, '空态 marker 表不能退化为空白名单');
  });

  test('ED-02 真实树：pages/** 下没有任何「渲染空态标题 + 同文件动作」的旁路', () => {
    const files = listFiles(join(ETS_ROOT, 'main', 'ets', 'pages'), ['.ets']);
    assert.ok(files.length >= 9, '扫描集合必须是非空集合，不能 vacuous pass');
    const violations = [];
    for (const file of files) {
      const rel = relToEts(file);
      for (const hit of findEmptyStateBypass(readFileSync(file, 'utf8'), rel)) {
        violations.push(`${hit.file}:${hit.line} [${hit.shape}] Text(「${hit.title}」) 与同一文件的按钮 / actionLabel 共存`);
      }
    }
    // 修复前这条断言必须点名两个面板；把全部命中一次性打出来，避免只报排序靠前的那一个。
    assert.deepEqual(violations, [],
      `空态标题 + 按钮的同文件旁路必须为零；实测：\n${violations.join('\n')}`);
  });
  test('ED-06 六条旁路红探针：同一探测器必须逐个判红且形状 / 行号正确', () => {
    const fixtures = [
      {
        id: 'R1', shape: 'text-literal', line: 4, title: '还没有日程',
        source: [
          '@Component',
          'struct R1 {',
          '  build() {',
          "    Text('还没有日程')",
          "    Button('刷新')",
          '  }',
          '}'
        ].join('\n')
      },
      {
        id: 'R2', shape: 'text-literal', line: 4, title: '还没有汇总',
        source: [
          '@Component',
          'struct R2 {',
          '  build() {',
          "    Text('还没有汇总')",
          "    ActionButton({ label: '刷新', actionEnabled: true })",
          '  }',
          '}'
        ].join('\n')
      },
      {
        id: 'R3', shape: 'text-literal', line: 6, title: '还没有日程',
        source: [
          '// 这个文件除 @Builder 外没有按钮；按钮藏在 builder 里也要被抓到',
          '@Component',
          'struct R3 {',
          '  @Builder',
          '  EmptyRecords() {',
          "    Text('还没有日程')",
          "    Button('刷新')",
          '  }',
          '}'
        ].join('\n')
      },
      {
        id: 'R4', shape: 'text-const', line: 5, title: '还没有日程',
        source: [
          "const T: string = '还没有日程';",
          '@Component',
          'struct R4 {',
          '  build() {',
          '    Text(T)',
          "    ActionButton({ label: '刷新' })",
          '  }',
          '}'
        ].join('\n')
      },
      {
        id: 'R5', shape: 'text-template', line: 4, title: '还没有 ',
        source: [
          '@Component',
          'struct R5 {',
          '  build() {',
          '    Text(`还没有 ${this.kind} 日程`)',
          "    Button('刷新')",
          '  }',
          '}'
        ].join('\n')
      },
      {
        id: 'R6', shape: 'text-literal', line: 4, title: '还没有日程',
        source: [
          '@Component',
          'struct R6 {',
          '  build() {',
          "    Text('还没有日程')",
          "    actionLabel: '刷新'",
          '  }',
          '}'
        ].join('\n')
      }
    ];
    for (const fixture of fixtures) {
      const hits = findEmptyStateBypass(fixture.source, fixture.id);
      assert.equal(hits.length, 1, `${fixture.id} 必须恰好命中一条旁路，实测 ${JSON.stringify(hits)}`);
      assert.equal(hits[0].file, fixture.id, `${fixture.id} 必须回传 fixture id`);
      assert.equal(hits[0].shape, fixture.shape, `${fixture.id} 的形状必须是 ${fixture.shape}，实测 ${hits[0].shape}`);
      assert.equal(hits[0].line, fixture.line, `${fixture.id} 必须报在标题那一行 ${fixture.line}，实测 ${hits[0].line}`);
      assert.equal(hits[0].title, fixture.title, `${fixture.id} 的 title 必须是「${fixture.title}」，实测「${hits[0].title}」`);
    }
  });

  test('ED-07 三条负控：不是见标题就禁，弱提示 / 筛选族 / 传给 EmptyState 的 prop 都要绿', () => {
    const controls = [
      {
        id: 'N1',
        source: [
          '@Component',
          'struct N1 {',
          '  build() {',
          "    EmptyState({ title: '还没有日程', detail: '一句事实', showAction: false })",
          "    ActionButton({ label: '别处的按钮' })",
          '  }',
          '}'
        ].join('\n')
      },
      {
        id: 'N2',
        source: [
          '@Component',
          'struct N2 {',
          '  build() {',
          "    Text('今天还没有日程')",
          "    ActionButton({ label: '刷新' })",
          '  }',
          '}'
        ].join('\n')
      },
      {
        id: 'N3',
        source: [
          '@Component',
          'struct N3 {',
          '  build() {',
          "    Text('没有匹配的日程')",
          "    ActionButton({ label: '清空搜索' })",
          '  }',
          '}'
        ].join('\n')
      }
    ];
    for (const control of controls) {
      assert.deepEqual(findEmptyStateBypass(control.source, control.id), [],
        `${control.id} 必须保持绿：它不是「渲染的空态标题 + 按钮」旁路`);
    }
  });

  test('ED-08 逐点检查所有页面的空态按钮', () =>
  {
    const files = listFiles(join(ETS_ROOT, 'main', 'ets', 'pages'), ['.ets']);
    assert.ok(files.length >= 9, '扫描集合必须是非空集合，不能 vacuous pass');

    const records = [];
    let rawSites = 0;
    for (const file of files) {
      const raw = readFileSync(file, 'utf8');
      const code = stripComments(raw);
      rawSites += (code.match(/\bEmptyState\s*\(\s*\{/g) || []).length;
      records.push(...scanEmptyStateActions(code, relToEts(file)));
    }
    const summary = records.map((r) => `${r.file}:${r.line} [${r.shape}]「${r.label}」${r.verdict}${r.message ? `（${r.message}）` : ''}`).join('\n');
    // 独立计数 vs 探测器访问数相等，证明没有任何调用点被跳过（而不是只扫到前十个）。
    assert.equal(records.length, rawSites,
      `探测器必须访问 pages/** 下每一个 EmptyState(…) 调用点；源码 ${rawSites} 个，实测访问 ${records.length} 个：\n${summary}`);
    assert.ok(records.length >= 4,
      `规则 2 的枚举不能退化：今天应至少 4 个调用点，实测 ${records.length} 个：\n${summary}`);

    // 每条真实出路都确实被解析并判过；失败信息把全部判定摊开，读者能逐条核对。
    for (const needle of ['生成汇总', '全选']) {
      assert.ok(summary.includes(needle),
        `枚举必须实际判过「${needle}」，实测 ${records.length} 个调用点的判定为：\n${summary}`);
    }
    const violations = records.filter((r) => r.verdict === 'violation');
    assert.deepEqual(violations, [],
      `真实树的 EmptyState 动作形状必须全部合规（showAction:false 或可解析的非同步文案）；实测违规：\n${violations.map((v) => `${v.file}:${v.line} [${v.shape}]「${v.label}」${v.message}`).join('\n')}\n全部判定：\n${summary}`);
  });

  test('ED-09 规则 2 红 / 绿探针：同一探测器判 R7/R8/N6 红、N4/N5 绿', () => {
    const fixtures = [
      {
        id: 'R7', expected: 'violation', shape: 'no-action',
        source: [
          '@Component',
          'struct R7 {',
          '  build() {',
          "    EmptyState({ title: '还没有 X', detail: '一句事实' })",
          '  }',
          '}'
        ].join('\n')
      },
      {
        id: 'R8', expected: 'violation', shape: 'action-literal',
        source: [
          '@Component',
          'struct R8 {',
          '  build() {',
          "    EmptyState({ title: '还没有 X', detail: '一句事实', actionLabel: '刷新', onAction: (): void => { this.refresh(); } })",
          '  }',
          '}'
        ].join('\n')
      },
      {
        id: 'N4', expected: 'pass', shape: 'action-const',
        source: [
          "const EMPTY_ACTION: string = '新建日程';",
          '@Component',
          'struct N4 {',
          '  build() {',
          "    EmptyState({ title: '还没有日程', detail: '一句事实', actionLabel: EMPTY_ACTION, onAction: (): void => { this.showAdd(); } })",
          '  }',
          '}'
        ].join('\n')
      },
      {
        id: 'N5', expected: 'pass', shape: 'action-literal',
        source: [
          '@Component',
          'struct N5 {',
          '  build() {',
          "    EmptyState({ title: '还没有 X', detail: '一句事实', actionLabel: '清空', onAction: (): void => { this.clearAll(); } })",
          '  }',
          '}'
        ].join('\n')
      },
      {
        id: 'N6', expected: 'violation', shape: 'unresolvable',
        source: [
          '@Component',
          'struct N6 {',
          '  build() {',
          "    EmptyState({ title: '还没有 X', detail: '一句事实', actionLabel: someUnknownVar, onAction: (): void => { this.doSomething(); } })",
          '  }',
          '}'
        ].join('\n')
      }
    ];

    for (const fixture of fixtures) {
      const records = scanEmptyStateActions(fixture.source, fixture.id);
      assert.equal(records.length, 1, `${fixture.id} 必须恰好访问一个 EmptyState 调用点，实测 ${JSON.stringify(records)}`);
      const record = records[0];
      assert.equal(record.file, fixture.id, `${fixture.id} 必须回传 fixture id`);
      assert.equal(record.shape, fixture.shape, `${fixture.id} 的形状必须是 ${fixture.shape}，实测 ${record.shape}`);
      assert.equal(record.verdict, fixture.expected,
        `${fixture.id} 期望 ${fixture.expected}，实测 ${record.verdict}（${record.message}）`);
      assert.equal(findEmptyStateActionViolations(fixture.source, fixture.id).length,
        fixture.expected === 'violation' ? 1 : 0,
        `${fixture.id} 必须通过同一个违规集合函数得到 ${fixture.expected} 的结论`);
    }

    // 判词逐字钉住：静默回落要点名「刷新」，同步形状要点名文案，无法解析用固定文案。
    const byId = Object.fromEntries(fixtures.map((fixture) => {
      const record = scanEmptyStateActions(fixture.source, fixture.id)[0];
      return [fixture.id, record];
    }));
    assert.equal(byId.R7.message, FALLBACK_ACTION_MESSAGE, 'R7 必须点名静默回落到 FALLBACK_ACTION_LABEL「刷新」');
    assert.ok(byId.R7.message.includes('刷新'), 'R7 判词必须含「刷新」');
    assert.ok(byId.R8.message.includes('刷新') && byId.R8.message.includes('同步形状'),
      `R8 判词必须点名同步形状的 actionLabel「刷新」，实测：${byId.R8.message}`);
    assert.equal(byId.N4.label, '新建日程', 'N4 必须解析到本文件常量「新建日程」并保持绿');
    assert.equal(byId.N5.label, '清空', 'N5 必须解析到字面量「清空」并保持绿');
    assert.equal(byId.N6.message, UNRESOLVABLE_ACTION_MESSAGE, 'N6 必须用固定的「无法解析」判词');
  });
});
