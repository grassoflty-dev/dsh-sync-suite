import assert from 'node:assert/strict';
import { source, fixture } from './pageFixture.mjs';
import { test } from 'node:test';
import { requireOverlayRestored } from './guard.mjs';

requireOverlayRestored('settingsFlows.test.mjs');

test('完整包默认今天，修改日期后点击或重试都只导出当前区间', () =>
{
  const code = source('components/ExportImportPanel');
  const calls = [];
  const today = '2026-11-06';
  const form = fixture(code, ['aboutToAppear', 'applyQuickRange', 'currentRequest', 'emitExport', 'retryTask'],
  {
    QUICK_RANGE_TODAY: 'today',
    quickRange: kind => ({ ok: kind === 'today', from: today, to: today })
  });

  form.state = { busy: false, fromText: '', toText: '', message: '导出失败' };
  form.exportBlockedReason = () => '';
  form.onExport = request => calls.push([request.fromText, request.toText]);
  form.aboutToAppear();
  assert.equal(calls.length, 0);
  form.emitExport();
  form.fromText = '2026-11-01';
  form.retryTask();
  form.state.busy = true;
  form.retryTask();
  assert.deepEqual(calls, [[today, today], ['2026-11-01', today]]);
  assert.match(code, /ForEach\(\s*QUICK_RANGE_OPTIONS,\s*\(option: QuickRangeOption\)/);
});

test('导入与复制失败只重试对应动作，不能触发导出或确认写入', () =>
{
  const code = source('components/ExportImportPanel');
  const form = fixture(code, ['retryTask', 'emitPickFile', 'emitCopyPath'], {});
  const calls = [];

  form.state = { busy: false, message: '导入失败' };
  form.onPickFile = () => calls.push('pick');
  form.onCopyPath = () => calls.push('copy');
  form.emitExport = () => assert.fail('不应触发导出');
  form.emitConfirmImport = () => assert.fail('不应跳过用户确认');
  form.importing = true;
  form.retryTask();
  form.importing = false;
  form.state.message = '复制路径失败';
  form.retryTask();
  assert.deepEqual(calls, ['pick', 'copy']);
  assert.match(code, /onRetry:\s*\(\): void =>\s*\{\s*this\.retryTask\(\)/);
  assert.match(code, /if \(this\.state\.dryRunReady\)\s*\{\s*Row[\s\S]*?canConfirmImport\(this\.state\)/);
});

test('重新选文件先作废两种旧计划，取消选择后旧内容不能再提交', () =>
{
  const page = source('pages/SettingsExportImport');
  let actions;
  const form = fixture(page, ['DataGroup'],
  {
    DataSection: callbacks =>
    {
      actions = callbacks;
    },
    clearDryRun: state => ({ ...state, dryRunReady: false })
  });

  form.pendingV2Plan = {};
  form.pendingV2BundleDir = 'old';
  form.pendingImport = {};
  form.exportImport = { dryRunReady: true };
  form.handlePickImportFile = () =>
  {
    assert.equal(form.pendingImport, null);
    assert.equal(form.pendingV2Plan, null);
    assert.equal(form.pendingV2BundleDir, '');
    assert.equal(form.exportImport.dryRunReady, false);
  };
  form.DataGroup();
  actions.onPickFile();
  assert.equal(form.importing, true);
  assert.equal(form.exportImport.dryRunReady, false);
});

test('连接测试期间更换模型，旧请求迟到的成功或失败都不覆盖新表单', async () =>
{
  const page = source('pages/SettingsApi');
  const form = fixture(page, ['clearTestResult', 'testAi', 'pickModel'],
  {
    PANEL_NONE: '',
    testAiConnection: async (_key, _provider, model) =>
    {
      if (model === 'old')
      {
        throw new Error('旧连接失败');
      }

      return { ok: true, elapsedMs: 10 };
    }
  });

  form.testRevision = 0;
  form.aiKey = 'synthetic';
  form.aiModel = 'old';
  for (const replacement of ['new', 'newer'])
  {
    const pending = form.testAi();

    form.pickModel(replacement);
    await pending;
    assert.equal(form.aiTestText, '');
    assert.equal(form.aiTestHint, '');
    assert.equal(form.aiTestBusy, false);
  }
  await form.testAi();
  assert.match(form.aiTestText, /连接成功/);
});

test('服务地址和密钥先于连接测试，模型弹层的关闭入口始终在滚动列表外', () =>
{
  const section = source('components/settings/AiSection');
  const page = source('pages/SettingsApi');
  const order = ['Text(this.providerLabel)', 'text: this.aiBaseURL', 'text: this.aiKey',
    'this.onRefreshModels()', 'Text(this.modelLabel)', 'this.onTestAi()', 'AiFallbackPanel({'];
  let last = -1;

  for (const item of order)
  {
    const at = section.indexOf(item);

    assert.ok(at > last, item);
    last = at;
  }
  assert.match(page, /this\.SheetHeader\([\s\S]*?Scroll\(\)\s*\{\s*this\.PickerSheet\(\)/);
  assert.match(section, /text: this\.aiKey[^]*?\.type\(InputType\.Password\)/);
});
