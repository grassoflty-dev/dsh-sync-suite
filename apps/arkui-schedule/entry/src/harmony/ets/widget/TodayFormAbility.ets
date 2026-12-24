import { Want } from '@kit.AbilityKit';
import { formBindingData, FormExtensionAbility, formInfo } from '@kit.FormKit';
import { cardBinding, refreshWidget, widgetView } from '../services/widgetNotify';

export default class TodayFormAbility extends FormExtensionAbility
{
  onAddForm(want: Want): formBindingData.FormBindingData
  {
    const dimension: number = Number(want.parameters?.[formInfo.FormParam.DIMENSION_KEY]);

    return cardBinding(widgetView(this.context.filesDir), dimension);
  }

  onCastToNormalForm(formId: string): void
  {
    refreshWidget(this.context.filesDir, formId);
  }

  onUpdateForm(formId: string): void
  {
    refreshWidget(this.context.filesDir, formId);
  }

  onSizeChanged(formId: string, _dimension: formInfo.FormDimension, _rect: formInfo.Rect): void
  {
    refreshWidget(this.context.filesDir, formId);
  }

  onAcquireFormState(_want: Want): formInfo.FormState
  {

    return formInfo.FormState.READY;
  }
}
