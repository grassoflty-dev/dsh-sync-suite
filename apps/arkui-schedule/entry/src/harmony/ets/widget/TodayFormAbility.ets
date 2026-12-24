import { Want } from '@kit.AbilityKit';
import { formBindingData, FormExtensionAbility, formInfo } from '@kit.FormKit';
import { cardBinding, refreshWidget, resolvedDimension, widgetView } from '../services/widgetNotify';

export default class TodayFormAbility extends FormExtensionAbility
{
  onAddForm(want: Want): formBindingData.FormBindingData
  {
    const dimension: number = resolvedDimension(Number(want.parameters?.[formInfo.FormParam.DIMENSION_KEY]),
      Number(want.parameters?.[formInfo.FormParam.WIDTH_KEY]), Number(want.parameters?.[formInfo.FormParam.HEIGHT_KEY]));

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

  onSizeChanged(formId: string, dimension: formInfo.FormDimension, rect: formInfo.Rect): void
  {
    refreshWidget(this.context.filesDir, formId, resolvedDimension(dimension, rect.width, rect.height));
  }

  onAcquireFormState(_want: Want): formInfo.FormState
  {

    return formInfo.FormState.READY;
  }
}
