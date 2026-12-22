import { router } from '@kit.ArkUI';
import { common } from '@kit.AbilityKit';
import { APP_VERSION } from '../common/version';
import { DIVIDER, SPACING } from '../common/uiTokens';
import { TYPE, LEADING, CORNER } from '../common/visual';
import { settingsStore } from '../services/settingsStore';
import type { ScheduleSettings } from '../services/settingsStore';
import { findProvider, defaultModelOf, modelsOf } from '../model/aiProvider';
import type { AiModelOption } from '../model/aiProvider';
import {
  LAST_EXPORT_AT_KEY,
  LAST_IMPORT_AT_KEY,
  repoHostOf,
  syncRowSummary,
  dataRowSummary,
  apiRowSummary
} from '../model/settingsMenu';
import { PageLayout } from '../components/PageLayout';
// mod-settings-configured-state：与同步周期共用同一个已配置判据；阻断态走独立 lane。
import { repoConfigStateOf, repoRowSummary } from '../model/repoConfigured';
import { isRepoBlockedStatus } from '../model/homeGlobalRefresh';
import { syncStatusStore } from '../services/syncStatusStore';
import { syncController } from '../services/syncController';
import {
  E_SETTINGS_READ_FAILED,
  rowFailed,
  rowLoading,
  rowValue
} from '../model/bridgeReadiness';
import type { RowView } from '../model/bridgeReadiness';
// mod-app-settings-summary-resolve：行的渲染绑定换成真组件；重试文案的「第几次」在纯模型里。
import { MenuSummaryRow } from '../components/settings/MenuSummaryRow';
import { nextAttemptOf, retryReasonOf } from '../model/summaryResolve';

/** 摘要读取预算：超时就按 typed 失败上屏——「读取中…」因此不可能无限挂着。 */
const ROW_READ_BUDGET_MS: number = 4000;

/** 一次摘要读取的结论（`ok === false` 时 `settings` 为 null，`reason` 一定有话说）。 */
interface RowRead {
  ok: boolean;
  settings: ScheduleSettings | null;
  reason: string;
}

/** 失败原因归一（只取 message；空 message 给确定中文，绝不把空串上屏）。 */
function describeReadFailure(error: Object): string {
  if (error instanceof Error) {
    const text: string = error.message.trim();
    return text.length > 0 ? `这次没读到本机设置：${text}` : '这次没读到本机设置';
  }
  return '这次没读到本机设置';
}

/** 读一次本机设置（init 幂等 + load）；失败向上抛，由调用方的预算包成 typed 失败。 */
async function loadSettingsNow(context: common.UIAbilityContext): Promise<ScheduleSettings> {
  await settingsStore.init(context);
  return await settingsStore.load();
}

/**
 * 有界读取：`init` + `load` 全部在预算内完成，超时 / 抛错都收敛成 `ok:false`（永不 reject）。
 *
 * 为什么必须自己设上限：真机冷启动出现过设置页「同步仓库」永久停在「读取中…」——旧实现的
 * catch 什么都不写，行就停在初始占位。现在无论成功、失败还是超时，都一定有一个结论。
 */
function readSettingsWithinBudget(context: common.UIAbilityContext, budgetMs: number): Promise<RowRead> {
  return new Promise<RowRead>((resolve: (value: RowRead) => void): void => {
    let settled: boolean = false;
    const finish = (value: RowRead): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(value);
    };
    const timer: number = setTimeout((): void => {
      finish({ ok: false, settings: null, reason: `读取超时（超过 ${Math.ceil(budgetMs / 1000)} 秒）` });
    }, budgetMs);
    loadSettingsNow(context)
      .then((loaded: ScheduleSettings): void => {
        clearTimeout(timer);
        finish({ ok: true, settings: loaded, reason: '' });
      })
      .catch((error: Object): void => {
        clearTimeout(timer);
        finish({ ok: false, settings: null, reason: describeReadFailure(error) });
      });
  });
}

const ROUTE_SYNC: string = 'pages/SettingsSync';
const ROUTE_DATA: string = 'pages/SettingsExportImport';
const ROUTE_API: string = 'pages/SettingsApi';

@Entry
@Component
struct Settings {
  // 读取中给中性占位，绝不先写死「未配置」：prefs 尚未加载时的初值不是配置事实。
  @State repoSummary: string = '读取中…';
  @State dataSummary: string = '未导出';
  @State apiSummary: string = '未配置 · 未配置';
  /** 本行当前是否处于「读不到」态：是 → 点本行重试（不跳转），并显示行尾「重试」。 */
  @State repoRetryable: boolean = false;
  /** 重试去抖：正在读时再点多下只算一次。 */
  private rowsBusy: boolean = false;
  /** 已完成的读取次数（0 = 首次；每点一次「重试」+1，成功后归零）。 */
  private retryAttempt: number = 0;
  /** 页面已销毁：不再为一个已经不在的页面发起新的读取（已发出的结论照常落终态）。 */
  private disposed: boolean = false;
  /** 首次 onPageShow 与 aboutToAppear 同帧发生，跳过以免重复读盘；后续返回才重读。 */
  private firstShow: boolean = true;

  aboutToAppear(): void
  {
    this.bootstrap().catch((error: Object): void =>
    {
      this.settleFailed(error);
    });
  }

  aboutToDisappear(): void {
    this.disposed = true;
  }

  /**
   * 首次 show 由 aboutToAppear 已读，跳过一次避免重复读盘。
   */
  onPageShow(): void {
    if (this.firstShow) {
      this.firstShow = false;
      return;
    }
    if (!this.disposed) {
      this.bootstrap().catch((error: Object): void => {
        this.settleFailed(error);
      });
    }
  }

  /**
   * 读一次持久化状态铺到三行摘要（**一定有结论**：值、或 typed 失败行）。
   *
   * 三条出口都落终态：读取本身永不 reject（超时 / 抛错都收成 `ok:false`），
   * 读取之外的意外异常由 `readRowsWithinBudget()` 的 try/catch 兜住，
   * 再由 `aboutToAppear` / `retryRows` 的 `.catch` 兜底成失败行。
   * 页面销毁不改变这条规则：晚到的结论照写（对已销毁的组件是空操作，不会有可见刷新）。
   */
  private async bootstrap(): Promise<void> {
    const read: RowRead = await this.readRowsWithinBudget();
    this.applyRows(read);
  }

  /**
   * 有界读取的唯一入口：**永不 reject**。
   *
   * `getContext(this)` 这类同步抛错以前会直接冒泡成一次未处理的 Promise 拒绝（静默），
   * 现在同样收敛成一条 typed 失败结论。
   */
  private async readRowsWithinBudget(): Promise<RowRead> {
    try {
      const context: common.UIAbilityContext = getContext(this) as common.UIAbilityContext;
      return await readSettingsWithinBudget(context, ROW_READ_BUDGET_MS);
    } catch (error) {
      return { ok: false, settings: null, reason: describeReadFailure(error) };
    }
  }

  /** 把一次读取结论落到三行：成功给值（可带内核附注），失败给「读不到 + 原因 + 重试」。 */
  private applyRows(read: RowRead): void {
    const note: string = this.engineNote();
    // 重试过的失败换一句话说（typed 码不变）：同一句重复上屏等于没说。
    const reason: string = retryReasonOf(this.retryAttempt, read.reason);
    if (!read.ok || read.settings === null) {
      this.writeRows(rowFailed(E_SETTINGS_READ_FAILED, reason, note));
      return;
    }
    const settings: ScheduleSettings = read.settings;
    this.writeRows(this.repoViewOf(settings, note));
    // 成功即归零：下一轮若再失败，文案从「首次」重新说起。
    this.retryAttempt = 0;
    this.apiSummary = this.apiSummaryOf(settings);
    this.dataSummary = this.dataSummaryOf();
  }

  private writeRows(repoView: RowView): void
  {
    this.repoSummary = repoView.text;
    this.repoRetryable = repoView.canRetry;
  }

  /** 「同步仓库」行：值来自 settingsStore + syncStatusStore + repoConfigured（与子页同一套事实）。 */
  private repoViewOf(settings: ScheduleSettings, note: string): RowView {
    try {
      const host: string = repoHostOf(settings.repoUrl);
      // 状态文案只看权威最新尝试（git_sync_status）；lastSyncAt 只是比较证据，不渲染。
      const syncText: string = syncRowSummary(
        settings.lastSyncAt, settings.lastSyncError, syncStatusStore.latestAttempt()
      );
      // 阻断是独立问题：已配置但仓库公开 / 不可确认 → 「已配置（可见性阻断…）」，不是「未配置」。
      const blocked: boolean = isRepoBlockedStatus(syncStatusStore.snapshot());
      return rowValue(repoRowSummary(host, syncText, repoConfigStateOf(settings), blocked), note);
    } catch (error) {
      return rowFailed(E_SETTINGS_READ_FAILED, describeReadFailure(error), note);
    }
  }

  /** 「模型」行：源 / 模型展示名；算不出来就保留上一次的值。 */
  private apiSummaryOf(settings: ScheduleSettings): string {
    try {
      return apiRowSummary(
        findProvider(settings.aiProviderId).label,
        this.modelLabelOf(settings.aiProviderId, settings.aiModel)
      );
    } catch (error) {
      return this.apiSummary;
    }
  }

  /** 「数据导入导出」行：上次导出 / 导入时刻或「未导出」；读不到就保留上一次的值。 */
  private dataSummaryOf(): string {
    try {
      const exported: string | undefined = AppStorage.get<string>(LAST_EXPORT_AT_KEY);
      const imported: string | undefined = AppStorage.get<string>(LAST_IMPORT_AT_KEY);
      return dataRowSummary(
        exported === undefined ? '' : exported,
        imported === undefined ? '' : imported
      );
    } catch (error) {
      return this.dataSummary;
    }
  }

  private settleFailed(error: Object): void {
    const reason: string = retryReasonOf(this.retryAttempt, describeReadFailure(error));
    this.writeRows(rowFailed(E_SETTINGS_READ_FAILED, reason, ''));
  }

  /**
   * 本行失败时的重试（不需要重启 App）：清掉失败态 → 回「读取中…」→ 重新判一次内核就绪 →
   * 重新读一遍（同一次有界预算）。
   *
   * 内核仍然没就绪时：读取照样有结论（读到就显示值 + 附注「同步内核未就绪」，读不到就显示
   * 带 typed 码的失败行），绝不停在「读取中…」；再点一次仍是同样的有界过程。
   *
   * 重试**又**超时：`retryAttempt` 已经 +1，`applyRows()` 会把原因拼成
   * 「第 2 次仍没读到：读取超时（超过 4 秒）」——句子不同、typed 码相同，行仍可再点。
   */
  private async retryRows(): Promise<void> {
    if (this.rowsBusy || this.disposed) {
      return;
    }
    this.rowsBusy = true;
    this.retryAttempt = nextAttemptOf(this.retryAttempt);
    const loading: RowView = rowLoading();
    this.repoSummary = loading.text;
    this.repoRetryable = false;
    try {
      await this.bootstrap();
    } catch (error) {
      // bootstrap 自身已保证不 reject；这一层是形状上的兜底，不留未处理拒绝。
      this.settleFailed(error);
    } finally {
      this.rowsBusy = false;
    }
  }

  /**
   * 同步内核附注（空串 = 一切正常）。
   *
   * 只读判断（`syncController.isReady()` 不注册、不刷新、不产生副作用）；失败行与值行共用
   * 同一句话，让用户知道「这次读不到」有没有内核那一半的原因。重试时重算。
   */
  private engineNote(): string {
    try {
      if (syncController.isReady()) {
        return '';
      }
      return '同步内核未就绪（页面加载完会自行恢复）';
    } catch (error) {
      return '';
    }
  }

  /** 模型展示名：预设表命中走 label；存量手输名原样显示（不迁移、不丢失）。 */
  private modelLabelOf(providerId: string, modelId: string): string {
    const id: string = typeof modelId === 'string' ? modelId.trim() : '';
    const models: AiModelOption[] = modelsOf(providerId);
    for (const item of models) {
      if (item.id === id) {
        return item.label;
      }
    }
    return id.length > 0 ? id : defaultModelOf(providerId);
  }

  /**
   * 行点击唯一出口：**失败态先重试本行**，正常态才推子页。
   *
   * 为什么失败态不直接跳转：这一行此刻要的不是「进去看」，而是「再读一次」；跳进去只会把
   * 失败掩进子页。重试成功后本行显示真实值，再点一下就是正常的进子页。
   */
  private push(route: string): void {
    if (!this.isRetryable(route)) {
      router.pushUrl({ url: route }).catch(() => {
        // 路由失败保持在本页；不做「假装已打开」的假反馈。
      });
      return;
    }
    this.retryRows().catch((error: Object): void => {
      // 重试路径内部已把结论写进行状态；这里只兜住 Promise，不留未处理拒绝
      this.settleFailed(error);
    });
  }

  /** 本行是否处于「读不到」态（决定点击语义与行尾提示）。 */
  private isRetryable(route: string): boolean {
    if (route === ROUTE_SYNC) {
      return this.repoRetryable;
    }
    return false;
  }

  build()
  {
    Column()
    {
      PageLayout({
        title: '设置',
        subtitle: '',
        onBack: () =>
        {
          router.back();
        }
      })
      {
        Scroll()
        {
          Column({ space: SPACING.lg })
          {
            Column({ space: SPACING.sm })
            {
              Text('日程与数据')
                .fontSize(TYPE.label)
                .lineHeight(LEADING.label)
                .fontWeight(FontWeight.Medium)
                .fontColor($r('app.color.accent'))
                .padding({ left: SPACING.xs })
              Column()
              {
                MenuSummaryRow({
                  title: '同步仓库',
                  summary: this.repoSummary,
                  retryable: this.repoRetryable,
                  onTap: () =>
                  {
                    this.push(ROUTE_SYNC);
                  }
                })
                Divider()
                  .strokeWidth(DIVIDER)
                  .color($r('app.color.section_stroke'))
                MenuSummaryRow({
                  title: '数据导入导出',
                  summary: this.dataSummary,
                  retryable: false,
                  onTap: () =>
                  {
                    this.push(ROUTE_DATA);
                  }
                })
              }
              .width('100%')
              .padding({ left: SPACING.lg, right: SPACING.lg })
              .backgroundColor($r('app.color.surface'))
              .borderRadius(CORNER.panel)
              .border({ width: DIVIDER, color: $r('app.color.section_stroke') })
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)

            Column({ space: SPACING.sm })
            {
              Text('AI 汇总')
                .fontSize(TYPE.label)
                .lineHeight(LEADING.label)
                .fontWeight(FontWeight.Medium)
                .fontColor($r('app.color.accent'))
                .padding({ left: SPACING.xs })
              Column()
              {
                MenuSummaryRow({
                  title: '模型',
                  summary: this.apiSummary,
                  retryable: false,
                  onTap: () =>
                  {
                    this.push(ROUTE_API);
                  }
                })
              }
              .width('100%')
              .padding({ left: SPACING.lg, right: SPACING.lg })
              .backgroundColor($r('app.color.surface'))
              .borderRadius(CORNER.panel)
              .border({ width: DIVIDER, color: $r('app.color.section_stroke') })
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)

            Text(`关于 · v${APP_VERSION}`)
              .fontSize(TYPE.meta)
              .lineHeight(LEADING.meta)
              .fontColor($r('app.color.text_secondary'))
              .width('100%')
              .textAlign(TextAlign.Center)
              .padding({ top: SPACING.sm })
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .padding({ bottom: SPACING.xl })
        }
        .width('100%')
        .height('100%')
        .scrollBar(BarState.Auto)
        .align(Alignment.TopStart)
      }
    }
    .width('100%')
    .height('100%')
  }
}
