import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** `entry/src/main/ets` 的绝对路径（从本文件位置推，任意工作目录都成立）。 */
export const ETS_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'entry', 'src', 'main', 'ets');

/** 读 `entry/src/main/ets` 下的某个源码文件（传相对该目录的路径）。 */
export function readSettingsFile(relative) {
  return readFileSync(join(ETS_ROOT, relative), 'utf8');
}

export function readSettingsRoot() {
  return readSettingsFile('pages/Settings.ets');
}

export function readSyncPage() {
  return readSettingsFile('pages/SettingsSync.ets');
}

export function readExportPage() {
  return readSettingsFile('pages/SettingsExportImport.ets');
}

export function readApiPage() {
  return readSettingsFile('pages/SettingsApi.ets');
}

/** 同步组 section（含组头「更多」、主表单、`高级` 折叠区）。 */
export function readSyncSection() {
  return readSettingsFile('components/settings/SyncSection.ets');
}

/** 共享字段构件（`FieldLabel` / `ErrorText` / `HintLine` / `FieldNote`）。 */
export function readSettingsBits() {
  return readSettingsFile('components/settings/SettingsBits.ets');
}

export function readSettingsSources() {
  const files = [
    'pages/Settings.ets',
    'pages/SettingsSync.ets',
    'pages/SettingsExportImport.ets',
    'pages/SettingsApi.ets',
    'components/settings/SettingsBits.ets',
    'components/settings/SyncSection.ets',
    'components/settings/AiSection.ets',
    'components/settings/DataSection.ets',
  ];
  return files.map((file) => readSettingsFile(file)).join('\n');
}
