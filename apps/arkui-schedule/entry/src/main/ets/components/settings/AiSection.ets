/**
 * 设置页「AI 汇总」section。
 *
 * A2 拆分：内容从 `pages/Settings.ets` 的 `AiGroup()` 逐字搬出。页面持有全部 `@State`，
 * 这里只收**单向 props + 回调**（`@Prop` 值 + `onXxx`），本组件不写任何状态。
 *
 * 契约：
 * - 服务 / 模型是「点一行 → 页面开弹层选」的只读行（弹层仍在页面里）；
 * - 模型行下方常驻「刷新模型列表」动作 + 一行来源 / 失败说明：失败保留缓存并标注「已过期」；
 * - API Key 只存本机（密码框），测试结果一行 + 失败时的「下一步」一行；
 * - 多源 fallback 面板放在 AI 组内（隐私决策不藏在折叠里），开关 / 列表 / 次数 / 诊断
 *   都在 `AiFallbackPanel` 内，本 section 只转发回调；
 * - 模型只能从预设「模型」下拉选择，**没有手输模型名的入口**（mod-ai-drop-advanced）：
 *   已配置但不在预设表里的旧模型名由 `modelLabel` 原样显示，不迁移、不丢失；
 * - 自定义源的接口地址（baseURL）在选到「自定义」时直接显示，不再有「高级」折叠区。
 */
import { DIVIDER, SPACING, TOUCH_MIN } from '../../common/uiTokens';
import { TYPE, LEADING, CORNER } from '../../common/visual';
import { AiFallbackPanel } from '../AiFallbackPanel';
import { DEFAULT_MAX_ATTEMPTS, normalizeMaxAttempts } from '../../model/aiFallback';
import type { FallbackDiagnostic, FallbackSource, FallbackSourcePatch } from '../../model/aiFallback';
import {
  ErrorText as ErrorTextBit,
  FieldLabel as FieldLabelBit,
  FieldNote as FieldNoteBit,
  HintLine as HintLineBit
} from './SettingsBits';

@Component
export struct AiSection {
  @Prop aiKey: string = '';
  /** AI 服务源 id（`model/aiProvider.ts` 的预设表）。 */
  @Prop aiProviderId: string = '';
  /** 自定义源的接口地址；预设源下存的是预设地址快照，页面上不展示。 */
  @Prop aiBaseURL: string = '';
  @Prop aiBaseUrlError: string = '';
  @Prop aiTestText: string = '';
  /** 失败后的一行可操作建议（成功时为空，不占行）。 */
  @Prop aiTestHint: string = '';
  @Prop aiTestBusy: boolean = false;
  /** 当前源预设的展示名与 Key 说明（页面 `provider()` 派生）。 */
  @Prop providerLabel: string = '';
  @Prop providerKeyHint: string = '';
  /** 当前模型展示名（页面 `modelLabel()` 派生）。 */
  @Prop modelLabel: string = '';
  /** 模型列表来源 / 刷新结果的一行中文说明（含上次刷新时间或类型化失败原因）。 */
  @Prop modelsHint: string = '';
  /** 刷新失败但保留缓存：HintLine 前加「已过期」标注。 */
  @Prop modelsStale: boolean = false;
  /** 刷新中：按钮禁用并显示「刷新中…」，避免重复请求。 */
  @Prop modelsBusy: boolean = false;
  /** 当前源是不是「自定义」（决定要不要显示接口地址 baseURL 行）。 */
  @Prop customProvider: boolean = false;
  /** 主源的展示名（给 fallback 面板说明「备用源里不要再选它」）。 */
  @Prop primarySourceLabel: string = '';

  // 多源 fallback（`docs/AI-FALLBACK.md` §4）：三个持久化键 + 只留内存的诊断。
  @Prop fallbackEnabled: boolean = false;
  @Prop sources: FallbackSource[] = [];
  @Prop maxAttempts: number = DEFAULT_MAX_ATTEMPTS;
  @Prop diagnostics: FallbackDiagnostic[] = [];

  // ---------------------------------------------------------------- 回调（页面改状态）
  /** 点「服务」行 → 页面开服务选择弹层。 */
  onOpenProviderPanel: () => void = () => {};
  /** 点「模型」行 → 页面开模型选择弹层。 */
  onOpenModelPanel: () => void = () => {};
  /** 点「刷新模型列表」→ 页面显式拉取服务商列表（失败不动缓存）。 */
  onRefreshModels: () => void = () => {};
  onChangeAiKey: (value: string) => void = () => {};
  onTestAi: () => void = () => {};
  onChangeAiBaseURL: (value: string) => void = () => {};
  onToggleFallback: (isOn: boolean) => void = () => {};
  onAddFallback: () => void = () => {};
  onRemoveFallback: (index: number) => void = () => {};
  onMoveFallback: (index: number, offset: number) => void = () => {};
  onChangeFallback: (index: number, patch: FallbackSourcePatch) => void = () => {};
  onMaxAttempts: (value: number) => void = () => {};

  // ---------------------------------------------------------------- 共用字段构件（转发 SettingsBits）
  @Builder
  FieldLabel(text: string) {
    FieldLabelBit(text)
  }

  @Builder
  ErrorText(text: string) {
    ErrorTextBit(text)
  }

  @Builder
  HintLine(text: string) {
    HintLineBit(text)
  }

  @Builder
  FieldNote(text: string) {
    FieldNoteBit(text)
  }

  build()
  {
    Column({ space: SPACING.lg })
    {
      Column({ space: SPACING.sm })
      {
        Text('连接 AI 服务')
          .fontSize(TYPE.section)
          .lineHeight(LEADING.section)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary'))
          .width('100%')
          .textAlign(TextAlign.Start)
        Row({ space: SPACING.sm })
        {
          Text('服务')
            .fontSize(TYPE.label)
            .lineHeight(LEADING.label)
            .fontColor($r('app.color.accent'))
            .fontWeight(FontWeight.Medium)
            .textAlign(TextAlign.Start)
          Text(this.providerLabel)
            .fontSize(TYPE.body)
            .lineHeight(LEADING.body)
            .fontColor($r('app.color.text_primary'))
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
            .textAlign(TextAlign.End)
          Text('更换')
            .fontSize(TYPE.label)
            .fontColor($r('app.color.accent'))
        }
        .width('100%')
        .constraintSize({ minHeight: TOUCH_MIN + SPACING.sm })
        .padding({ left: SPACING.md, right: SPACING.md, top: SPACING.sm, bottom: SPACING.sm })
        .backgroundColor($r('app.color.accent_soft'))
        .borderRadius(CORNER.control)
        .alignItems(VerticalAlign.Center)
        .onClick(() =>
        {
          this.onOpenProviderPanel();
        })

        if (this.customProvider)
        {
          this.FieldLabel('接口地址 baseURL')
          TextInput({ text: this.aiBaseURL, placeholder: 'https://api.example.com/v1' })
            .width('100%')
            .height(TOUCH_MIN + SPACING.xs)
            .fontSize(TYPE.body)
            .backgroundColor($r('app.color.section_fill'))
            .borderRadius(CORNER.control)
            .border({ width: DIVIDER, color: $r('app.color.section_stroke') })
            .fontColor($r('app.color.text_primary'))
            .placeholderColor($r('app.color.text_secondary'))
            .padding({ left: SPACING.md, right: SPACING.md })
            .onChange((value: string) =>
            {
              this.onChangeAiBaseURL(value);
            })
          if (this.aiBaseUrlError.length > 0)
          {
            this.ErrorText(this.aiBaseUrlError)
          }
        }
        this.FieldLabel('API Key（仅存本机）')
        TextInput({ text: this.aiKey, placeholder: 'sk-…' })
          .type(InputType.Password)
          .width('100%')
          .height(TOUCH_MIN + SPACING.xs)
          .fontSize(TYPE.body)
          .backgroundColor($r('app.color.section_fill'))
          .borderRadius(CORNER.control)
          .border({ width: DIVIDER, color: $r('app.color.section_stroke') })
          .fontColor($r('app.color.text_primary'))
          .placeholderColor($r('app.color.text_secondary'))
          .padding({ left: SPACING.md, right: SPACING.md })
          .onChange((value: string) =>
          {
            this.onChangeAiKey(value);
          })
        this.HintLine(this.providerKeyHint)
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding(SPACING.lg)
      .backgroundColor($r('app.color.surface'))
      .borderRadius(CORNER.panel)
      .border({ width: DIVIDER, color: $r('app.color.section_stroke') })

      Column({ space: SPACING.md })
      {
        Text('选择并测试模型')
          .fontSize(TYPE.section)
          .lineHeight(LEADING.section)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary'))
          .width('100%')
          .textAlign(TextAlign.Start)
        Column({ space: SPACING.sm })
        {
          Button(this.modelsBusy ? '刷新中…' : '刷新模型列表')
            .height(TOUCH_MIN + SPACING.xs)
            .fontSize(TYPE.meta)
            .width('100%')
            .backgroundColor($r('app.color.brand_soft'))
            .fontColor($r('app.color.brand'))
            .borderRadius(CORNER.control)
            .enabled(!this.modelsBusy)
            .onClick(() =>
            {
              this.onRefreshModels();
            })
          Text(this.modelsHint)
            .fontSize(TYPE.meta)
            .lineHeight(LEADING.meta)
            .fontColor(this.modelsStale ? $r('app.color.danger') : $r('app.color.text_secondary'))
            .width('100%')
            .textAlign(TextAlign.Start)
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)

        Row({ space: SPACING.sm })
        {
          Text('模型')
            .fontSize(TYPE.label)
            .lineHeight(LEADING.label)
            .fontColor($r('app.color.accent'))
            .fontWeight(FontWeight.Medium)
            .textAlign(TextAlign.Start)
          Text(this.modelLabel)
            .fontSize(TYPE.body)
            .lineHeight(LEADING.body)
            .fontColor($r('app.color.text_primary'))
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
            .textAlign(TextAlign.End)
          Text('更换')
            .fontSize(TYPE.label)
            .fontColor($r('app.color.accent'))
        }
        .width('100%')
        .constraintSize({ minHeight: TOUCH_MIN + SPACING.sm })
        .padding({ left: SPACING.md, right: SPACING.md, top: SPACING.sm, bottom: SPACING.sm })
        .backgroundColor($r('app.color.accent_soft'))
        .borderRadius(CORNER.control)
        .alignItems(VerticalAlign.Center)
        .onClick(() =>
        {
          this.onOpenModelPanel();
        })

        Column({ space: SPACING.sm })
        {
          Button(this.aiTestBusy ? '测试中…' : '测试连接')
            .height(TOUCH_MIN + SPACING.sm)
            .fontSize(TYPE.body)
            .width('100%')
            .backgroundColor($r('app.color.brand_soft'))
            .fontColor($r('app.color.brand'))
            .borderRadius(CORNER.control)
            .enabled(!this.aiTestBusy)
            .onClick(() =>
            {
              this.onTestAi();
            })
          if (!this.aiTestBusy && this.aiTestText.length > 0)
          {
            Text(this.aiTestText)
              .fontSize(TYPE.meta)
              .lineHeight(LEADING.meta)
              .fontColor(this.aiTestText.startsWith('连接成功') ? $r('app.color.accent') : $r('app.color.danger'))
              .width('100%')
              .textAlign(TextAlign.Start)
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)

        if (this.aiTestHint.length > 0)
        {
          Text(this.aiTestHint)
            .fontSize(TYPE.meta)
            .lineHeight(LEADING.meta)
            .fontColor($r('app.color.text_secondary'))
            .width('100%')
            .textAlign(TextAlign.Start)
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding(SPACING.lg)
      .backgroundColor($r('app.color.surface'))
      .borderRadius(CORNER.panel)
      .border({ width: DIVIDER, color: $r('app.color.section_stroke') })

      Column({ space: SPACING.sm })
      {
        AiFallbackPanel({
          fallbackEnabled: this.fallbackEnabled,
          sources: this.sources,
          maxAttempts: this.maxAttempts,
          diagnostics: this.diagnostics,
          primaryLabel: this.primarySourceLabel,
          onToggle: (isOn: boolean): void =>
          {
            this.onToggleFallback(isOn);
          },
          onAdd: (): void =>
          {
            this.onAddFallback();
          },
          onRemove: (index: number): void =>
          {
            this.onRemoveFallback(index);
          },
          onMove: (index: number, offset: number): void =>
          {
            this.onMoveFallback(index, offset);
          },
          onChange: (index: number, patch: FallbackSourcePatch): void =>
          {
            this.onChangeFallback(index, patch);
          },
          onMaxAttempts: (value: number): void =>
          {
            this.onMaxAttempts(normalizeMaxAttempts(value));
          }
        })
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding(SPACING.lg)
      .backgroundColor($r('app.color.surface'))
      .borderRadius(CORNER.panel)
      .border({ width: DIVIDER, color: $r('app.color.section_stroke') })
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }
}
