import { preferences } from '@kit.ArkData';
import { common } from '@kit.AbilityKit';
import { DEFAULT_SPACE } from '../model/timelineGroups';

function spaceSettings(context: common.UIAbilityContext): preferences.Preferences
{

  return preferences.getPreferencesSync(context, { name: 'schedule_active_space' });
}

/** 只在本机记录上次选择，不改变 Git 或 AI 配置。 */
export function lastSpace(context: common.UIAbilityContext): string
{
  try
  {
    const id: preferences.ValueType = spaceSettings(context).getSync('id', DEFAULT_SPACE);

    return typeof id === 'string' && /^[0-9a-f]{32}$/.test(id) ? id : DEFAULT_SPACE;
  }
  catch
  {

    return DEFAULT_SPACE;
  }
}

export function rememberSpace(id: string, context: common.UIAbilityContext): void
{
  const local: preferences.Preferences = spaceSettings(context);

  local.putSync('id', id);
  local.flushSync();
}
