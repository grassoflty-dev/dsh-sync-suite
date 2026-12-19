import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ETS_ROOT } from './settingsSources.mjs';

const store = readFileSync(join(ETS_ROOT, 'services', 'settingsStore.ets'), 'utf8');
const page = readFileSync(join(ETS_ROOT, 'pages', 'SettingsSync.ets'), 'utf8');

describe('syncSaveScope：同步字段的 patch 安全 / 单一写入路径', () => {
  test('P-1 settingsStore.save 是 patch：repoUrl / token 未提供键时保留 current 原值', () => {
    assert.match(
      store,
      /repoUrl:\s*patch\.repoUrl === undefined \? current\.repoUrl : patch\.repoUrl\.trim\(\)/,
      'repoUrl 未出现在 patch 中必须保持原值'
    );
    assert.match(
      store,
      /token:\s*patch\.token === undefined \? current\.token : patch\.token\.trim\(\)/,
      'token 未出现在 patch 中必须保持原值'
    );
    assert.match(store, /const current = await this\.load\(\);/, 'patch 必须基于磁盘当前值合并');
  });

  test('P-2 模型设置与导入导出不会改写同步仓库或令牌', () =>
  {
    for (const name of ['SettingsApi', 'SettingsExportImport'])
    {
      const source = readFileSync(join(ETS_ROOT, 'pages', name + '.ets'), 'utf8');
      const patches = source.match(/const patch: SettingsPatch = \{[^}]*\}/g) ?? [];

      assert.doesNotMatch(source, /SyncSection\(\{/);
      for (const patch of patches)
      {
        assert.doesNotMatch(patch, /\b(repoUrl|token):/);
      }
    }
  });

  test('P-3 唯一可编辑路径：同步页自己的 patch 写 repoUrl / token，宿主不再装配该表单', () => {
    assert.match(page, /const patch: SettingsPatch = \{[\s\S]{0,240}repoUrl: repoEmpty \? '' : repoCheck\.url,/,
      '同步页写入 repoUrl');
    assert.match(page, /token: effectiveToken\(this\.token, this\.savedToken\),/, '同步页写入 token');
    assert.match(page, /SyncSection\(\{/, '同步页装配真实表单（写入者）');
  });
});
