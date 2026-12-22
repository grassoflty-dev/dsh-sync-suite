/**
 * 设置页「同步（Git）」section。
 *
 * A2 拆分：内容从 `pages/Settings.ets` 逐字搬出。页面持有全部 `@State`，
 * 这里只收**单向 props + 回调**（`@Prop` 值 + `onXxx`），
 * 本组件不写任何状态 —— 刷新语义因此与拆分前一致：父页面值变了才重绘，重绘时读到的
 * 就是最新值（`authBlocker()` 之类的只读派生方法由父页面以函数 props 传入）。
 *
 * 契约（改动前先读 `docs/UI-DESIGN.md`；mod-settings-sync-min：高级折叠区整条删除）：
 * - 主表单只有「仓库地址 / 访问令牌」两个控件，地址下固定一行说明
 *   「平台按地址自动识别 · 分支固定 main」；平台随地址推断、分支恒为 main，无选择控件；
 * - Git 用户名 / 设备标识 / 作者名不再有输入控件：用户名按地址推断、设备标识使用本机配置、
 *   作者名默认「我」，全部由软件静默安排；旧值仍可读于 settingsStore，只是不再上屏；
 * - Git 操作全部由 app 自动完成（冷启动 / 保存 / 下拉 / 前台恢复 / 网络恢复静默触发），
 *   本组件**没有**任何手动同步按钮；组头**唯一**的「填写说明」只留仓库地址帮助文案
 *   （弹层在页面，见 `pages/SettingsSync.ets`，mod-sync-silence-phase-b）；
 *   已保存的认证方式是 SSH 时
 *   本组件给一行只读警告 + 一个显式「改用 HTTPS 令牌」按钮（不是认证方式选择器；只切状态、
 *   不自动保存，落盘仍由用户点「保存设置」完成）；
 * - 隐藏的 Git 运行环境（1x1 全透明 Web）必须挂在本组内（`controller` 与页面是**同一个实例**，
 *   所以是普通成员而不是 `@Prop`：`@Prop` 会深拷贝，代理就注册到副本上了）。
 *
 * A 批（`docs/STATE-UI.md` §4/§5）：
 * - 组头「填写说明」与 SSH 切换入口统一用 `ActionButton`（禁用也**可点**，点了给具体中文原因）；
 * - 同步中 → `LoadingState`（只读进度；取消等待的手动控制已删除，周期自行 settle）；
 * - 没填仓库地址 → `EmptyState`（提示可以仅在本机使用），只占状态行位置，**不藏表单**；
 * - `lastSyncError` 非空 → `ErrorState`（三段式 + 诊断四要素；`onRetry` 为 null）。
 */
import { webview } from '@kit.ArkWeb';
import { loadingText } from '../../common/copy';
import { APP_VERSION } from '../../common/version';
import { DIVIDER, SPACING, TOUCH_MIN } from '../../common/uiTokens';
import { TYPE, LEADING, CORNER } from '../../common/visual';
import { AUTH_HTTPS, AUTH_SSH } from '../../model/settingsForm';
import { canRetrySync, classifySyncError, redactSecrets } from '../../model/syncError';
import { TEXT_RETRY_NEXT } from '../../model/syncFreshness';
import { formatDiagnostics } from '../../model/stateView';
import type { DiagnosticsInput } from '../../model/stateView';
import { repoUrlPlaceholderFor } from '../../model/gitAuth';
import { tokenPlaceholderFor } from '../../model/gitAuth';
import { ActionButton } from '../ActionButton';
import { EmptyState } from '../state/EmptyState';
import { ErrorState } from '../state/ErrorState';
import { LoadingState } from '../state/LoadingState';
import {
  ErrorText as ErrorTextBit,
  FieldLabel as FieldLabelBit,
  HintLine as HintLineBit
} from './SettingsBits';

/** 空态的标题 / 说明 / 动作（未配置仓库时占住「状态行」的位置）。 */
const EMPTY_SYNC_TITLE: string = '还没有配置同步仓库';
const EMPTY_SYNC_DETAIL: string = '只在本机记录可留空。需要多设备同步时，填写上方两项并保存。';

/** 错误态的三段式标题与两条「下一步」（可重试 / 只能先改配置）。 */
const SYNC_ERROR_WHAT: string = '同步失败';
// R8：下一步不再指向任何手动按钮，也不空口承诺「下一次自动同步」；
// 唯一真实触发器是回首页 / 切前台（Home.ets:268/227/387），措辞由纯模型统一给出。
const SYNC_ERROR_NEXT_RETRY: string = TEXT_RETRY_NEXT;
const SYNC_ERROR_NEXT_FIX: string = `先按上面的原因修正；${TEXT_RETRY_NEXT}`;

/** 仓库地址下的固定说明：平台随地址推断、分支固定 main（本页没有平台/分支选择控件）。 */
const SYNC_CAPTION: string = '平台按地址自动识别 · 分支固定 main';

const REPO_PRIVATE_RULE: string = '仓库必须是私有仓库（日程和附件会提交到这里）';

/** 已保存的认证方式是 SSH 时的只读提示（同一行还有一个显式切换按钮，不自动迁移）。 */
const SSH_STORED_WARNING: string = '当前保存的是 SSH 方式；本页只提供 HTTPS + 令牌，建议改成 HTTPS 地址后保存';

@Component
export struct SyncSection {
  /** 托管平台（`github` / `gitee` / `gitlab` / `custom`）：由地址自动推断，只影响占位符与示例文案。 */
  @Prop gitPlatform: string = '';
  /** 认证方式：`https` / `ssh`（已保存的 SSH 只显示只读警告，本页不提供选择器）。 */
  @Prop authMode: string = AUTH_HTTPS;

  // ---------------------------------------------------------------- 主表单（两个控件）
  @Prop repoUrl: string = '';
  @Prop repoUrlError: string = '';
  @Prop token: string = '';
  @Prop tokenError: string = '';

  // ---------------------------------------------------------------- 静默派生的设备标识
  /**
   * 设备标识**只进可复制的诊断文本**（版本/设备/错误码/时间四要素），不是配置字段、不上屏为输入框。
   * 值来自页面已归一的设备标识（本机配置），mod-settings-sync-min 后「高级」折叠区整条删除。
   */
  @Prop deviceId: string = '';

  // ---------------------------------------------------------------- 常驻状态
  @Prop syncMessage: string = '';
  @Prop syncBusy: boolean = false;
  @Prop webReady: boolean = false;
  @Prop statusLine: string = '';
  @Prop lastSyncError: string = '';
  /** 上一次同步的动作（`pull` / `push` / `status`；空串 = 还没同步过）——错误态判断「能不能重试」用。 */
  @Prop lastSyncAction: string = '';
  /** 保存校验的问题汇总：只用于决定 `saveHint` 用红字还是灰字。 */

  // ---------------------------------------------------------------- 页面只读派生（函数 props）
  /** 当前认证方式的阻塞原因（空串 = 可同步）。 */
  authBlocker: () => string = () => '';

  // ---------------------------------------------------------------- 回调（页面改状态）
  onChangeRepoUrl: (value: string) => void = () => {};
  onChangeToken: (value: string) => void = () => {};
  /** 打开唯一的「更多」帮助弹层（组头「填写说明」与空态动作都走这里）。 */
  onOpenSyncMore: () => void = () => {};
  /** SSH 警告行的显式出口：页面切 authMode + toast；本组件不改状态、不自动保存。 */
  onSwitchToHttpsToken: () => void = () => {};

  /**
   * 隐藏 Web 的控制器：与页面 `GitSyncService` 用的是**同一个实例**。
   *
   * 刻意不用 `@Prop`（`@Prop` 对对象做深拷贝，代理会注册到副本上、同步内核就白挂了）；
   * 普通成员由父组件在构造时传入，页面生命周期内不变，不需要观察。
   */
  gitController: webview.WebviewController = new webview.WebviewController();
  /** 隐藏 Web 的 `onPageEnd`（页面注册代理 / 置 webReady）。 */
  onWebReady: () => void = () => {};
  /** 隐藏 Web 加载失败（页面写 syncMessage 红字）。 */
  onWebError: () => void = () => {};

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

  /** 帮助只保留一个入口，与填写区域并列。。 */
  @Builder
  SyncHeader()
  {
    Row({ space: SPACING.sm })
    {
      Text('连接私有仓库')
        .fontSize(TYPE.section)
        .lineHeight(LEADING.section)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary'))
        .layoutWeight(1)
        .textAlign(TextAlign.Start)
      ActionButton({
        label: '填写说明',
        actionEnabled: true,
        disabledReason: '',
        busy: false,
        variant: 'ghost',
        block: false,
        onTap: (): void =>
        {
          this.onOpenSyncMore();
        },
        onBlockedTap: null
      })
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
  }

  // ---------------------------------------------------------------- 状态行派生
  //
  // Git 操作全部自动完成，这里只剩只读派生（不写状态、不发起手动同步）。

  /** 加载态的动作说明：页面在忙时把 `syncMessage` 写成「正在拉取…」，直接复用（空则不渲染该行）。 */
  private loadingDetail(): string {
    return this.syncMessage;
  }

  /** 未配置仓库且不在忙碌中（此时状态行位置让给空态）。 */
  private showEmptyState(): boolean {
    return !this.syncBusy && this.repoUrl.trim().length === 0;
  }

  /** 错误态「为什么」：先用分级结果（已脱敏）；分级给不出内容时退回原始错误行（同样脱敏）。 */
  private errorReason(raw: string): string {
    const detail: string = classifySyncError('', raw).detail.trim();
    if (detail.length > 0) {
      return redactSecrets(detail);
    }
    return redactSecrets(raw);
  }

  /** 错误态「下一步」：有可重放的动作就给「重试」，否则让用户先按原因修正。 */
  private errorNext(): string {
    if (canRetrySync(this.lastSyncAction, this.syncBusy)) {
      return SYNC_ERROR_NEXT_RETRY;
    }
    return SYNC_ERROR_NEXT_FIX;
  }

  /**
   * 诊断单行（`formatDiagnostics` 的产物）：版本 / 设备 / 错误码 / 时间四要素永远都在。
   *
   * 错误码取分级结果的 `kind`（`model/syncError.ts` 没有 `code` 字段，`kind` 就是它的分类键），
   * 不另外编一个。
   */
  private errorDiagnostics(raw: string): string {
    const input: DiagnosticsInput = {
      version: APP_VERSION,
      deviceId: this.deviceId,
      errorCode: classifySyncError('', raw).kind,
      timestamp: Date.now()
    };
    return formatDiagnostics(input);
  }

  build()
  {
    Column({ space: SPACING.lg })
    {
      Column({ space: SPACING.sm })
      {
        this.SyncHeader()
        this.HintLine(REPO_PRIVATE_RULE)

        Text('仓库地址')
          .fontSize(TYPE.label)
          .lineHeight(LEADING.label)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary'))

        TextInput({ text: this.repoUrl, placeholder: repoUrlPlaceholderFor(this.gitPlatform, this.authMode) })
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
            this.onChangeRepoUrl(value);
          })
        if (this.repoUrlError.length > 0)
        {
          this.ErrorText(this.repoUrlError)
        }
        else
        {
          this.HintLine(SYNC_CAPTION)
        }

        this.FieldLabel('访问令牌（仅存本机）')
        TextInput({
          text: this.token,
          placeholder: tokenPlaceholderFor(this.gitPlatform)
        })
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
            this.onChangeToken(value);
          })
        if (this.tokenError.length > 0)
        {
          this.ErrorText(this.tokenError)
        }

        if (this.authMode === AUTH_SSH)
        {
          Row({ space: SPACING.sm })
          {
            Text(SSH_STORED_WARNING)
              .fontSize(TYPE.meta)
              .lineHeight(LEADING.meta)
              .fontColor($r('app.color.warning'))
              .layoutWeight(1)
              .textAlign(TextAlign.Start)
            ActionButton({
              label: '改用 HTTPS 令牌',
              actionEnabled: true,
              disabledReason: '',
              busy: false,
              variant: 'ghost',
              block: false,
              onTap: (): void =>
              {
                this.onSwitchToHttpsToken();
              },
              onBlockedTap: null
            })
          }
          .width('100%')
          .alignItems(VerticalAlign.Center)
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
        Text('同步状态')
          .fontSize(TYPE.section)
          .lineHeight(LEADING.section)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary'))
          .width('100%')
          .textAlign(TextAlign.Start)
        if (this.syncBusy)
        {
          LoadingState({
            title: loadingText('同步'),
            detail: this.loadingDetail(),
            progress: -1,
            compact: true,
            onCancel: null
          })
        }
        else if (this.showEmptyState())
        {
          EmptyState({
            title: EMPTY_SYNC_TITLE,
            detail: EMPTY_SYNC_DETAIL,
            showAction: false,
            compact: true
          })
        }
        else
        {
          Text(this.syncMessage)
            .fontSize(TYPE.meta)
            .lineHeight(LEADING.meta)
            .fontColor(this.syncMessage.startsWith('失败：') || this.syncMessage.startsWith('上次失败 · ')
              ? $r('app.color.danger') : $r('app.color.text_secondary'))
            .width('100%')
            .textAlign(TextAlign.Start)
        }

        if (this.statusLine.length > 0 && !this.showEmptyState())
        {
          Column({ space: SPACING.xs })
          {
            Text('诊断（仅排查用）')
              .fontSize(TYPE.meta)
              .lineHeight(LEADING.meta)
              .fontColor($r('app.color.text_secondary'))
              .width('100%')
              .textAlign(TextAlign.Start)
            Text(this.statusLine)
              .fontSize(TYPE.meta)
              .lineHeight(LEADING.meta)
              .fontColor($r('app.color.text_secondary'))
              .width('100%')
              .textAlign(TextAlign.Start)
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
        }

        if (this.lastSyncError.length > 0)
        {
          ErrorState({
            what: SYNC_ERROR_WHAT,
            why: this.errorReason(this.lastSyncError),
            next: this.errorNext(),
            diagnostics: this.errorDiagnostics(this.lastSyncError),
            compact: false,
            onRetry: null,
            onOpenSettings: null
          })
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding(SPACING.lg)
      .backgroundColor($r('app.color.section_fill'))
      .borderRadius(CORNER.panel)
      .border({ width: DIVIDER, color: $r('app.color.section_stroke') })

      Stack()
      {
        Web({ src: $rawfile('git/index.html'), controller: this.gitController })
          .width(1)
          .height(1)
          .opacity(0)
          .onPageEnd(() =>
          {
            this.onWebReady();
          })
          .onErrorReceive(() =>
          {
            this.onWebError();
          })
      }
      .width(1)
      .height(1)
      .opacity(0)
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }
}
