/**
 * 本机 DSH 模型设置页（b65，HarmonyOS 覆盖层专用）。
 *
 * 设计原文：`.tmp/b65/PROVIDER-CONFIG-DESIGN.md`。入口在 设置 → 模型 → 「本机 DSH 模型」行
 * （Settings 根页仍恰好四行）。本页只配置**本应用嵌入的本机 DSH** 的 provider + 模型 + API Key：
 * - AI 源复用 `model/aiProvider.ts` 的 `AI_PROVIDERS` 预设；模型 id 可编辑，切换预设时从该源默认模型回填；
 * - 接口地址只在「自定义（OpenAI 兼容）」源显示，校验与归一仍走纯模型；
 * - API Key 输入是 `InputType.Password`，**写入式**：保存的密钥永远不会被读回页面状态，页面只显示
 *   `已保存（不显示）` / `尚未保存` 的布尔派生态；清除是单独动作；
 * - 生效边界：修改后**下次启动本机 DSH** 生效；若进程内宿主已经启动过（`node::Start` 每进程一次），
 *   必须退出应用重新打开；
 * - 覆盖文件由服务在宿主启动时写入（本页保存只写专用偏好），页面不直接碰
 *   `user-patch.yml`，也不读写任何 DSH 凭据文件。
 *
 * 凭据纪律：本页没有 `hilog` / `console`；异常文案走 `describeError`（已登记 redactionSurface）；
 * 密钥不进入 `Text(...)`、不进入提示/摘要、也不进入服务返回的配置视图。
 */
import { router } from '@kit.ArkUI';
import { common } from '@kit.AbilityKit';
import { DIVIDER, FONT, LINE_HEIGHT, RADIUS, SPACING, TOUCH_MIN } from '../common/uiTokens';
import { PageLayout } from '../components/PageLayout';
import { describeError } from '../services/scheduleStore';
import { EmbeddedHost } from '../services/embeddedHost';
import { EmbeddedProvider } from '../services/embeddedProvider';
import { EmbeddedProviderSeed } from '../services/embeddedProviderSeed';
import type {
  EmbeddedProviderConfigView,
  EmbeddedProviderSaveResult
} from '../services/embeddedProvider';
import {
  AI_PROVIDERS,
  CUSTOM_PROVIDER_ID,
  DEFAULT_PROVIDER_ID,
  defaultModelOf,
  findProvider
} from '../model/aiProvider';
import type { AiProviderPreset } from '../model/aiProvider';
import {
  PROVIDER_BOUNDARY_TEXT,
  PROVIDER_KEY_PLACEHOLDER,
  PROVIDER_REOPEN_TEXT,
  isProviderConfigured,
  providerStatusLabel,
  validateEmbeddedProvider
} from '../model/embeddedProvider';
import type { EmbeddedProviderCheck } from '../model/embeddedProvider';
import { seedDisclosureText } from '../model/embeddedProviderSeed';
import {
  AI_REIMPORT_BUTTON_TEXT,
  AI_REIMPORT_HELP_TEXT,
  AI_REIMPORT_WRITE_FAILED_MESSAGE,
  PC_MIRROR_BUTTON_TEXT,
  PC_MIRROR_HELP_TEXT,
  PC_MIRROR_WRITE_FAILED_MESSAGE
} from '../model/embeddedProviderImport';

/** 选择弹层的单行高度。 */
const SHEET_ROW: number = 48;

@Entry
@Component
struct LocalProvider {
  @State providerId: string = DEFAULT_PROVIDER_ID;
  @State model: string = defaultModelOf(DEFAULT_PROVIDER_ID);
  @State baseURL: string = '';
  /** 只承接本次键入的密钥；保存/清除成功后清空，绝不从存储回填。 */
  @State apiKey: string = '';
  /** 已保存密钥的 presence（唯一对外可见的密钥事实）。 */
  @State keyPresent: boolean = false;
  @State configured: boolean = false;
  @State hostStarted: boolean = false;
  @State ready: boolean = false;
  @State saveHint: string = '';
  @State pickerOpen: boolean = false;
  @State foreignHint: string = '';
  /** 来源披露句：仅当播种 marker 为 `seeded` 时非空（配置来自「AI 汇总」）。 */
  @State seedDisclosure: string = '';
  /** B 手动从「AI 汇总」重新带入的结果句（仅 static 中文，不含密钥）。 */
  @State reimportHint: string = '';
  /** A 手动应用电脑镜像的结果句（仅 static 中文，不含密钥/文件原文）。 */
  @State mirrorHint: string = '';
  private disposed: boolean = false;

  aboutToAppear(): void {
    this.openPage();
  }

  /** 打开流程：先尝试一次性播种（失败不阻塞），再读取当前配置。 */
  private async openPage(): Promise<void> {
    const context: common.UIAbilityContext = getContext(this) as common.UIAbilityContext;
    try {
      await EmbeddedProviderSeed.get().seedIfNeeded(context);
    } catch {
      // 播种失败不阻塞页面：仍按当前配置展示。
    }
    await this.loadConfig();
  }

  aboutToDisappear(): void {
    this.disposed = true;
  }

  /** 读配置（密钥只读 presence；值不进入本页状态）。 */
  private async loadConfig(): Promise<void> {
    try {
      const context: common.UIAbilityContext = getContext(this) as common.UIAbilityContext;
      const config: EmbeddedProviderConfigView = await EmbeddedProvider.get().loadConfig(context);
      if (this.disposed) {
        return;
      }
      if (config.providerId !== '') {
        this.providerId = findProvider(config.providerId).id;
      }
      if (config.model !== '') {
        this.model = config.model;
      }
      this.baseURL = config.baseURL;
      this.keyPresent = config.keyPresent;
      // 状态只反映「已保存的配置」：全新安装（providerId 为空）不因为表单预填了默认值就显示已配置。
      const saved: EmbeddedProviderCheck = validateEmbeddedProvider({
        providerId: config.providerId,
        model: config.model,
        baseURL: config.baseURL
      });
      this.configured = isProviderConfigured(saved, config.keyPresent);
      // 来源披露只在 marker 为 seeded 时显示；清除/手工保存后 marker 会变 settled。
      const seedMarker: string = await EmbeddedProvider.get().seedState(context);
      if (this.disposed) {
        return;
      }
      this.seedDisclosure = seedDisclosureText(seedMarker);
      this.foreignHint = EmbeddedProvider.get().hint();
      this.hostStarted = EmbeddedHost.get().snapshot().nodeStartAttempted;
      this.ready = true;
    } catch (error) {
      if (this.disposed) {
        return;
      }
      this.saveHint = `读取本机 DSH 模型配置失败：${describeError(error)}`;
    }
  }

  /** 表单是否有效（状态行与摘要共用纯模型判据）。 */
  private formCheck(): EmbeddedProviderCheck {
    return validateEmbeddedProvider({
      providerId: this.providerId,
      model: this.model,
      baseURL: this.baseURL
    });
  }

  private provider(): AiProviderPreset {
    return findProvider(this.providerId);
  }

  private isCustomProvider(): boolean {
    return this.providerId === CUSTOM_PROVIDER_ID;
  }

  /** 当前状态文案：只允许「已配置」/「未配置」。 */
  private statusText(): string {
    return providerStatusLabel(this.configured);
  }

  /** 换源：模型回填该源默认模型，接口地址清空（只有自定义源才显示/填写）。 */
  private pickProvider(id: string): void {
    if (id === this.providerId) {
      // 重选当前源不清空已输入的模型/接口地址。
      this.pickerOpen = false;
      return;
    }
    const preset: AiProviderPreset = findProvider(id);
    this.providerId = preset.id;
    this.model = defaultModelOf(preset.id);
    this.baseURL = '';
    this.saveHint = '';
    this.pickerOpen = false;
  }

  /** 保存：只写专用偏好；不写覆盖文件（下次宿主启动才生效）。 */
  private async save(): Promise<void> {
    const context: common.UIAbilityContext = getContext(this) as common.UIAbilityContext;
    const check: EmbeddedProviderCheck = this.formCheck();
    if (!check.ok) {
      this.saveHint = check.message;
      return;
    }
    try {
      const result: EmbeddedProviderSaveResult = await EmbeddedProvider.get().save(context, {
        providerId: this.providerId,
        model: this.model,
        baseURL: this.baseURL,
        apiKey: this.apiKey
      });
      if (this.disposed) {
        return;
      }
      if (!result.ok) {
        this.saveHint = result.message;
        return;
      }
      this.apiKey = '';
      const config: EmbeddedProviderConfigView = await EmbeddedProvider.get().loadConfig(context);
      if (this.disposed) {
        return;
      }
      this.keyPresent = config.keyPresent;
      if (config.baseURL !== '') {
        this.baseURL = config.baseURL;
      }
      const savedCheck: EmbeddedProviderCheck = validateEmbeddedProvider({
        providerId: config.providerId,
        model: config.model,
        baseURL: config.baseURL
      });
      this.configured = isProviderConfigured(savedCheck, config.keyPresent);
      // 手工保存后 marker 已是 settled：披露行隐藏。
      this.seedDisclosure = '';
      // 保存时刷新一次：页面打开期间宿主可能已启动，重开提示不能停留在旧值。
      this.hostStarted = EmbeddedHost.get().snapshot().nodeStartAttempted;
      this.saveHint = '已保存；修改后下次启动本机 DSH 生效';
    } catch (error) {
      if (this.disposed) {
        return;
      }
      this.saveHint = `保存本机 DSH 模型配置失败：${describeError(error)}`;
    }
  }

  /** 清除已保存的密钥（只删 key；provider/model 配置保留）。 */
  private async clearKey(): Promise<void> {
    const context: common.UIAbilityContext = getContext(this) as common.UIAbilityContext;
    try {
      const cleared: boolean = await EmbeddedProvider.get().clearKey(context);
      if (this.disposed) {
        return;
      }
      if (!cleared) {
        this.saveHint = '清除已保存的 API Key 失败';
        return;
      }
      this.apiKey = '';
      this.keyPresent = false;
      this.configured = false;
      // 清除后 marker 已是 settled：披露行隐藏，且不会自动再次复制。
      this.seedDisclosure = '';
      this.saveHint = '已清除已保存的 API Key';
    } catch (error) {
      if (this.disposed) {
        return;
      }
      this.saveHint = `清除已保存的 API Key 失败：${describeError(error)}`;
    }
  }

  /**
   * B 手动「从「AI 汇总」重新带入」（b75）：只在按钮点击时调用；读已保存的 AI 汇总配置
   * （不是本页表单），成功/拒绝只写 static 结果文案，绝不显示密钥。
   */
  private async reimportFromAiSummary(): Promise<void> {
    const context: common.UIAbilityContext = getContext(this) as common.UIAbilityContext;
    try {
      const result: EmbeddedProviderSaveResult =
        await EmbeddedProviderSeed.get().reimportFromAiSummary(context);
      if (this.disposed) {
        return;
      }
      if (result.ok) {
        this.apiKey = '';
        await this.loadConfig();
        if (this.disposed) {
          return;
        }
      }
      this.reimportHint = result.message;
    } catch {
      if (this.disposed) {
        return;
      }
      this.reimportHint = AI_REIMPORT_WRITE_FAILED_MESSAGE;
    }
  }

  /**
   * A 手动「从电脑同步模型配置」（b75）：只在按钮点击时调用；只读取本地工作副本里的
   * 非密钥镜像（由服务读盘/校验/回滚写入），结果只写 static 文案，绝不显示密钥。
   */
  private async applyPcMirror(): Promise<void> {
    const context: common.UIAbilityContext = getContext(this) as common.UIAbilityContext;
    try {
      const result: EmbeddedProviderSaveResult = await EmbeddedProvider.get().applyPcMirror(context);
      if (this.disposed) {
        return;
      }
      if (result.ok) {
        this.apiKey = '';
        await this.loadConfig();
        if (this.disposed) {
          return;
        }
      }
      this.mirrorHint = result.message;
    } catch {
      if (this.disposed) {
        return;
      }
      this.mirrorHint = PC_MIRROR_WRITE_FAILED_MESSAGE;
    }
  }

  // ------------------------------------------------------------------ 渲染

  /** 选择 AI 源的弹层（复用 AI_PROVIDERS 预设顺序，当前项打勾）。 */
  @Builder
  ProviderSheet() {
    Column({ space: SPACING.sm }) {
      Row({ space: SPACING.sm }) {
        Text('选择 AI 源')
          .fontSize(FONT.body)
          .lineHeight(LINE_HEIGHT.body)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary'))
          .layoutWeight(1)
          .textAlign(TextAlign.Start)
        Text('关闭')
          .fontSize(FONT.caption)
          .fontColor($r('app.color.text_secondary'))
          .height(TOUCH_MIN)
          .padding({ left: SPACING.md, right: SPACING.md })
          .textAlign(TextAlign.Center)
          .onClick((): void => {
            this.pickerOpen = false;
          })
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      Divider()
        .strokeWidth(DIVIDER)
        .color($r('app.color.divider'))
      ForEach(
        AI_PROVIDERS,
        (item: AiProviderPreset): void => {
          Row({ space: SPACING.sm }) {
            Text(item.label)
              .fontSize(FONT.body)
              .lineHeight(LINE_HEIGHT.body)
              .fontColor($r('app.color.text_primary'))
              .layoutWeight(1)
              .textAlign(TextAlign.Start)
            Text(item.id === this.providerId ? '✓' : '')
              .fontSize(FONT.caption)
              .fontColor($r('app.color.brand'))
          }
          .width('100%')
          .height(SHEET_ROW)
          .alignItems(VerticalAlign.Center)
          .onClick((): void => {
            this.pickProvider(item.id);
          })
        },
        (item: AiProviderPreset): string => item.id
      )
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding(SPACING.lg)
    .backgroundColor($r('app.color.surface'))
    .borderRadius({ topLeft: RADIUS.md, topRight: RADIUS.md })
  }

  @Builder
  Label(text: string) {
    Text(text)
      .fontSize(FONT.caption)
      .lineHeight(LINE_HEIGHT.caption)
      .fontColor($r('app.color.text_secondary'))
      .width('100%')
      .textAlign(TextAlign.Start)
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      PageLayout({
        title: '本机 DSH 模型',
        subtitle: this.saveHint.length > 0 ? this.saveHint : '',
        onBack: (): void => {
          router.back();
        }
      }) {
        Column({ space: SPACING.md }) {
          Scroll() {
            Column({ space: SPACING.md }) {
              Text(`状态：${this.statusText()}`)
                .fontSize(FONT.body)
                .lineHeight(LINE_HEIGHT.body)
                .fontColor($r('app.color.text_primary'))
                .width('100%')
                .textAlign(TextAlign.Start)
              Text('这里配置本应用嵌入的本机 DSH 使用的模型提供方与 API Key；不会覆盖外部手写的 user-patch.yml。')
                .fontSize(FONT.caption)
                .lineHeight(LINE_HEIGHT.caption)
                .fontColor($r('app.color.text_secondary'))
                .width('100%')
                .textAlign(TextAlign.Start)
              if (this.seedDisclosure !== '') {
                Text(this.seedDisclosure)
                  .fontSize(FONT.caption)
                  .lineHeight(LINE_HEIGHT.caption)
                  .fontColor($r('app.color.text_secondary'))
                  .width('100%')
                  .textAlign(TextAlign.Start)
              }
              if (this.foreignHint !== '') {
                Text(this.foreignHint)
                  .fontSize(FONT.caption)
                  .lineHeight(LINE_HEIGHT.caption)
                  .fontColor($r('app.color.warning'))
                  .width('100%')
                  .textAlign(TextAlign.Start)
              }
              this.Label('AI 源')
              Row({ space: SPACING.sm }) {
                Text(this.provider().label)
                  .fontSize(FONT.body)
                  .lineHeight(LINE_HEIGHT.body)
                  .fontColor($r('app.color.text_primary'))
                  .layoutWeight(1)
                  .textAlign(TextAlign.Start)
                Text('选择')
                  .fontSize(FONT.caption)
                  .fontColor($r('app.color.brand'))
              }
              .width('100%')
              .height(TOUCH_MIN + SPACING.md)
              .alignItems(VerticalAlign.Center)
              .onClick((): void => {
                this.pickerOpen = true;
              })
              this.Label('模型 id')
              TextInput({ text: this.model, placeholder: defaultModelOf(this.providerId) })
                .width('100%')
                .height(TOUCH_MIN + SPACING.xs)
                .fontSize(FONT.body)
                .backgroundColor($r('app.color.page_background'))
                .borderRadius(RADIUS.none)
                .onChange((value: string): void => {
                  this.model = value;
                })
              if (this.isCustomProvider()) {
                this.Label('接口地址 baseURL')
                TextInput({ text: this.baseURL, placeholder: 'https://api.example.com/v1' })
                  .width('100%')
                  .height(TOUCH_MIN + SPACING.xs)
                  .fontSize(FONT.caption)
                  .backgroundColor($r('app.color.page_background'))
                  .borderRadius(RADIUS.none)
                  .onChange((value: string): void => {
                    this.baseURL = value;
                  })
              }
              this.Label('API Key（仅存本机）')
              TextInput({
                text: this.apiKey,
                placeholder: this.keyPresent ? PROVIDER_KEY_PLACEHOLDER : '输入 API Key'
              })
                .type(InputType.Password)
                .width('100%')
                .height(TOUCH_MIN + SPACING.xs)
                .fontSize(FONT.body)
                .backgroundColor($r('app.color.page_background'))
                .borderRadius(RADIUS.none)
                .onChange((value: string) => {
                  this.apiKey = value;
                })
              Text(this.keyPresent ? 'API Key：已保存（不显示）' : 'API Key：尚未保存')
                .fontSize(FONT.caption)
                .lineHeight(LINE_HEIGHT.caption)
                .fontColor($r('app.color.text_secondary'))
                .width('100%')
                .textAlign(TextAlign.Start)
              if (this.keyPresent) {
                Button('清除已保存的 API Key')
                  .height(TOUCH_MIN)
                  .fontSize(FONT.body)
                  .backgroundColor($r('app.color.control_fill'))
                  .fontColor($r('app.color.text_primary'))
                  .borderRadius(RADIUS.sm)
                  .padding({ left: SPACING.lg, right: SPACING.lg })
                  .onClick((): void => {
                    this.clearKey();
                  })
              }
              Divider()
                .strokeWidth(DIVIDER)
                .color($r('app.color.divider'))
              this.Label('从「AI 汇总」重新带入')
              Text(AI_REIMPORT_HELP_TEXT)
                .fontSize(FONT.caption)
                .lineHeight(LINE_HEIGHT.caption)
                .fontColor($r('app.color.text_secondary'))
                .width('100%')
                .textAlign(TextAlign.Start)
              Button(AI_REIMPORT_BUTTON_TEXT)
                .width('100%')
                .height(TOUCH_MIN)
                .fontSize(FONT.body)
                .backgroundColor($r('app.color.control_fill'))
                .fontColor($r('app.color.text_primary'))
                .borderRadius(RADIUS.sm)
                .enabled(this.ready)
                .onClick((): void => {
                  this.reimportFromAiSummary();
                })
              if (this.reimportHint !== '') {
                Text(this.reimportHint)
                  .fontSize(FONT.caption)
                  .lineHeight(LINE_HEIGHT.caption)
                  .fontColor($r('app.color.text_secondary'))
                  .width('100%')
                  .textAlign(TextAlign.Start)
              }
              Divider()
                .strokeWidth(DIVIDER)
                .color($r('app.color.divider'))
              this.Label('从电脑同步模型配置')
              Text(PC_MIRROR_HELP_TEXT)
                .fontSize(FONT.caption)
                .lineHeight(LINE_HEIGHT.caption)
                .fontColor($r('app.color.text_secondary'))
                .width('100%')
                .textAlign(TextAlign.Start)
              Button(PC_MIRROR_BUTTON_TEXT)
                .width('100%')
                .height(TOUCH_MIN)
                .fontSize(FONT.body)
                .backgroundColor($r('app.color.control_fill'))
                .fontColor($r('app.color.text_primary'))
                .borderRadius(RADIUS.sm)
                .enabled(this.ready)
                .onClick((): void => {
                  this.applyPcMirror();
                })
              if (this.mirrorHint !== '') {
                Text(this.mirrorHint)
                  .fontSize(FONT.caption)
                  .lineHeight(LINE_HEIGHT.caption)
                  .fontColor($r('app.color.text_secondary'))
                  .width('100%')
                  .textAlign(TextAlign.Start)
              }
              Divider()
                .strokeWidth(DIVIDER)
                .color($r('app.color.divider'))
              Text(PROVIDER_BOUNDARY_TEXT)
                .fontSize(FONT.caption)
                .lineHeight(LINE_HEIGHT.caption)
                .fontColor($r('app.color.text_secondary'))
                .width('100%')
                .textAlign(TextAlign.Start)
              if (this.hostStarted) {
                Text(PROVIDER_REOPEN_TEXT)
                  .fontSize(FONT.caption)
                  .lineHeight(LINE_HEIGHT.caption)
                  .fontColor($r('app.color.text_secondary'))
                  .width('100%')
                  .textAlign(TextAlign.Start)
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .padding({ bottom: SPACING.xl })
          }
          .layoutWeight(1)
          .width('100%')
          .scrollBar(BarState.Off)
          .align(Alignment.TopStart)

          Button('保存')
            .width('100%')
            .height(48)
            .fontSize(FONT.body)
            .backgroundColor($r('app.color.brand'))
            .fontColor($r('app.color.text_inverse'))
            .borderRadius(RADIUS.sm)
            .enabled(this.ready)
            .onClick((): void => {
              this.save();
            })
        }
        .width('100%')
        .height('100%')
      }

      // 选择弹层：点 scrim 关闭。
      if (this.pickerOpen) {
        Column()
          .width('100%')
          .height('100%')
          .backgroundColor($r('app.color.scrim'))
          .onClick((): void => {
            this.pickerOpen = false;
          })
        Column() {
          Blank()
          this.ProviderSheet()
        }
        .width('100%')
        .height('100%')
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor($r('app.color.page_background'))
  }
}
