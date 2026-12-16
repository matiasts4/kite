import React from 'react';
import {
  Activity, Flame, FolderGit2, Gauge, GitCompareArrows, Layers,
  ListTodo, NotebookPen, Presentation, Puzzle, Radar, ShieldCheck, Sparkles, Timer,
  type LucideIcon,
} from 'lucide-react';
import {
  getAppLocale,
  translate,
  useMessages,
  type AppLocale,
} from '../../lib/i18n';
import { modsPrimaryMessages } from '../../lib/i18n/messages/modsPrimary';
import {
  deriveLegacyModRuntimeData,
  evaluateModShowWhen,
  resolveModToneRules,
} from '../../lib/mods/modHostContext';
import {
  dispatchModIntent,
  resolveModIntentTemplate,
} from '../../lib/mods/modIntentDispatcher';
import {
  getLocalizedModMeta,
  getLocalizedModWidgetCopy,
} from '../../lib/mods/modLocalization';
import { useModHostSnapshot } from '../../lib/mods/useModHostSlice';
import {
  MAX_MOD_ITEM_LIST_ITEMS,
  matchesExtensionSlot,
  type KiteModManifest,
  type ModDataKey,
  type ModDataSliceKey,
  type ModExtensionSlot,
  type ModHostSnapshot,
  type ModIconName,
  type ModIntent,
  type ModRegion,
  type ModRuntimeDataContext,
  type ModTone,
  type ModWidgetAction,
  type ModWidgetConfig,
  type ModWidgetTone,
} from '../../lib/mods/modTypes';
import './mods.css';

export type { ModRuntimeDataContext };

export interface DeclarativeModRendererProps {
  manifest: KiteModManifest;
  region: ModRegion;
  slot?: ModExtensionSlot;
  data?: ModRuntimeDataContext;
  runtimeData?: ModRuntimeDataContext;
  config?: Record<string, unknown>;
  onAction?: (action: ModWidgetAction) => void;
}

export interface NormalizedModListItem {
  key: string;
  title: string;
  subtitle?: string;
  meta?: string;
  tone?: ModTone;
  raw: Record<string, unknown>;
}

const MOD_ICONS: Record<ModIconName, LucideIcon> = {
  activity: Activity,
  radar: Radar,
  'git-diff': GitCompareArrows,
  gauge: Gauge,
  sparkles: Sparkles,
  timer: Timer,
  layers: Layers,
  puzzle: Puzzle,
  'folder-git': FolderGit2,
  'list-todo': ListTodo,
  'notebook-pen': NotebookPen,
  flame: Flame,
  presentation: Presentation,
};

export function getModIconComponent(iconName: ModIconName): LucideIcon {
  return MOD_ICONS[iconName] ?? Puzzle;
}

function clampPct(value: number | null): number {
  if (value === null || Number.isNaN(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

/**
 * Resolves any of the 15 allowlisted ModDataKey values deterministically from runtime context.
 */
export function resolveModDataValue(
  key: ModDataKey | undefined,
  data: ModRuntimeDataContext,
  locale: AppLocale = getAppLocale()
): string {
  if (!key) return '';
  const map: Record<ModDataKey, string> = {
    'workspace.name': data.workspaceName || translate(modsPrimaryMessages, 'workspaceFallback', undefined, locale),
    'workspace.changedCount': String(data.workspaceChangedCount),
    'agents.totalCount': String(data.agentsTotalCount),
    'agents.runningCount': String(data.agentsRunningCount),
    'agents.needsYouCount': String(data.agentsNeedsYouCount),
    'threads.totalCount': String(data.threadsTotalCount),
    'threads.activeTitle': data.threadsActiveTitle || translate(modsPrimaryMessages, 'untitled', undefined, locale),
    'quotas.summaryPct':
      data.quotasSummaryPct === null
        ? translate(modsPrimaryMessages, 'notAvailableShort', undefined, locale)
        : `${clampPct(data.quotasSummaryPct)}%`,
    'quotas.statusTone': data.quotasStatusTone,
    'quotas.activeLabel': data.quotasActiveLabel || translate(modsPrimaryMessages, 'unavailable', undefined, locale),
    'tasks.pendingCount': String(data.tasksPendingCount),
    'tasks.inProgressCount': String(data.tasksInProgressCount),
    'tasks.completedCount': String(data.tasksCompletedCount),
    'session.elapsedLabel': data.sessionElapsedLabel || '0m',
    'skills.totalCount': String(data.skillsTotalCount),
    'mcp.readyCount': String(data.mcpReadyCount ?? 0),
    'mcp.totalCount': String(data.mcpTotalCount ?? 0),
    'context.occupancyPct': `${clampPct(data.contextOccupancyPct ?? 0)}%`,
    'context.savedPct': `${clampPct(data.contextSavedPct ?? 0)}%`,
  };
  return map[key];
}

function translateStatusLabel(status: string, locale: AppLocale): string {
  switch (status) {
    case 'running':
      return translate(modsPrimaryMessages, 'statusRunning', undefined, locale);
    case 'needs-you':
      return translate(modsPrimaryMessages, 'statusNeedsYou', undefined, locale);
    case 'idle':
      return translate(modsPrimaryMessages, 'statusIdle', undefined, locale);
    case 'completed':
      return translate(modsPrimaryMessages, 'statusCompleted', undefined, locale);
    case 'error':
      return translate(modsPrimaryMessages, 'statusError', undefined, locale);
    case 'pending':
      return translate(modsPrimaryMessages, 'statusPending', undefined, locale);
    case 'in-progress':
      return translate(modsPrimaryMessages, 'statusInProgress', undefined, locale);
    case 'blocked':
      return translate(modsPrimaryMessages, 'statusBlocked', undefined, locale);
    case 'modified':
      return translate(modsPrimaryMessages, 'statusModified', undefined, locale);
    case 'added':
      return translate(modsPrimaryMessages, 'statusAdded', undefined, locale);
    case 'deleted':
      return translate(modsPrimaryMessages, 'statusDeleted', undefined, locale);
    case 'conflicted':
      return translate(modsPrimaryMessages, 'statusConflicted', undefined, locale);
    case 'renamed':
      return translate(modsPrimaryMessages, 'statusRenamed', undefined, locale);
    case 'approval':
      return translate(modsPrimaryMessages, 'askKindApproval', undefined, locale);
    case 'show-question':
      return translate(modsPrimaryMessages, 'askKindShowQuestion', undefined, locale);
    case 'input':
      return translate(modsPrimaryMessages, 'askKindInput', undefined, locale);
    default:
      return status;
  }
}

function translateToneLabel(tone: ModWidgetTone, locale: AppLocale): string {
  switch (tone) {
    case 'ok':
      return translate(modsPrimaryMessages, 'toneOk', undefined, locale);
    case 'warn':
      return translate(modsPrimaryMessages, 'toneWarn', undefined, locale);
    case 'danger':
      return translate(modsPrimaryMessages, 'toneDanger', undefined, locale);
    case 'accent':
      return translate(modsPrimaryMessages, 'toneAccent', undefined, locale);
    case 'neutral':
    default:
      return translate(modsPrimaryMessages, 'toneNeutral', undefined, locale);
  }
}

function translateCategoryLabel(category: string, locale: AppLocale): string {
  switch (category) {
    case 'telemetry':
      return translate(modsPrimaryMessages, 'categoryTelemetry', undefined, locale);
    case 'workflow':
      return translate(modsPrimaryMessages, 'categoryWorkflow', undefined, locale);
    case 'productivity':
      return translate(modsPrimaryMessages, 'categoryProductivity', undefined, locale);
    case 'automation':
      return translate(modsPrimaryMessages, 'categoryAutomation', undefined, locale);
    case 'developer':
      return translate(modsPrimaryMessages, 'categoryDeveloper', undefined, locale);
    case 'navigation':
      return translate(modsPrimaryMessages, 'categoryNavigation', undefined, locale);
    case 'security':
      return translate(modsPrimaryMessages, 'categorySecurity', undefined, locale);
    default:
      return category;
  }
}

function isDefaultSnapshot(snapshot: ModHostSnapshot): boolean {
  return (
    snapshot.quotas.updatedAtMs === 0 &&
    snapshot.session.startedAtMs === 0 &&
    snapshot.oddSpecs.length === 0 &&
    snapshot.skills.length === 0 &&
    snapshot.agents.length === 0 &&
    snapshot.asks.length === 0 &&
    snapshot.threads.length === 0 &&
    snapshot.ports.length === 0 &&
    snapshot.git.branch === '' &&
    snapshot.git.changedCount === 0 &&
    snapshot.tasks.totalCount === 0
  );
}

function buildEffectiveSnapshot(
  liveSnapshot: ModHostSnapshot,
  explicitData: ModRuntimeDataContext | undefined
): ModHostSnapshot {
  if (!explicitData || !isDefaultSnapshot(liveSnapshot)) {
    return liveSnapshot;
  }
  return {
    ...liveSnapshot,
    quotas: {
      ...liveSnapshot.quotas,
      lowestRemainingPct: explicitData.quotasSummaryPct,
      summaryPct: explicitData.quotasSummaryPct,
      statusTone: explicitData.quotasStatusTone,
      activeLabel: explicitData.quotasActiveLabel,
    },
    tasks: {
      ...liveSnapshot.tasks,
      pendingCount: explicitData.tasksPendingCount,
      inProgressCount: explicitData.tasksInProgressCount,
      completedCount: explicitData.tasksCompletedCount,
      totalCount:
        explicitData.tasksPendingCount +
        explicitData.tasksInProgressCount +
        explicitData.tasksCompletedCount,
    },
    git: {
      ...liveSnapshot.git,
      workspaceName: explicitData.workspaceName,
      changedCount: explicitData.workspaceChangedCount,
    },
    session: {
      ...liveSnapshot.session,
      workspaceName: explicitData.workspaceName,
      activeThreadTitle: explicitData.threadsActiveTitle,
      elapsedLabel: explicitData.sessionElapsedLabel,
    },
  };
}

/**
 * Extracts normalized, bounded collection items (max 8) from a ModHostSnapshot slice
 * for declarative `item-list` widgets and WorkspaceStatusBar click popovers.
 */
export function extractModSliceItems(
  itemsSource: ModDataSliceKey | 'git.topFiles' | undefined,
  snapshot: ModHostSnapshot,
  maxItems?: number,
  locale: AppLocale = getAppLocale()
): NormalizedModListItem[] {
  if (!itemsSource) return [];
  const cap = Math.max(1, Math.min(maxItems ?? 6, MAX_MOD_ITEM_LIST_ITEMS));
  const source = itemsSource as string;

  switch (source) {
    case 'oddSpecs':
      return snapshot.oddSpecs.slice(0, cap).map((spec) => ({
        key: spec.id || spec.slug,
        title: spec.title,
        subtitle: spec.relativePath,
        meta: `${spec.completedTasks}/${spec.totalTasks}`,
        tone: spec.pendingTasks === 0 ? 'ok' : 'accent',
        raw: { ...spec },
      }));
    case 'skills':
      return snapshot.skills.slice(0, cap).map((skill) => ({
        key: skill.id,
        title: skill.name,
        subtitle: skill.description || skill.trigger,
        meta: skill.pinned ? translate(modsPrimaryMessages, 'pinned', undefined, locale) : undefined,
        tone: skill.pinned ? 'accent' : 'neutral',
        raw: { ...skill },
      }));
    case 'agents':
      return snapshot.agents.slice(0, cap).map((agent) => ({
        key: agent.id,
        title: agent.name,
        subtitle: [agent.model, agent.tool].filter(Boolean).join(' · ') || undefined,
        meta: translateStatusLabel(agent.status, locale),
        tone:
          agent.status === 'running'
            ? 'ok'
            : agent.status === 'needs-you'
              ? 'warn'
              : agent.status === 'error'
                ? 'danger'
                : 'neutral',
        raw: { ...agent },
      }));
    case 'asks':
      return snapshot.asks.slice(0, cap).map((ask) => ({
        key: ask.id,
        title: ask.title,
        subtitle: ask.threadTitle || ask.summary,
        meta: translateStatusLabel(ask.kind, locale),
        tone: ask.kind === 'error' ? 'danger' : 'warn',
        raw: { ...ask },
      }));
    case 'threads':
      return snapshot.threads.slice(0, cap).map((thread) => ({
        key: thread.id,
        title: thread.title,
        subtitle:
          thread.contextPct != null ? `${clampPct(thread.contextPct)}% ctx` : translateStatusLabel(thread.status, locale),
        meta: thread.needsYou
          ? translate(modsPrimaryMessages, 'needsYou', undefined, locale)
          : thread.unreadCount
            ? `${thread.unreadCount}`
            : undefined,
        tone: thread.needsYou
          ? 'warn'
          : thread.status === 'running'
            ? 'ok'
            : thread.status === 'error'
              ? 'danger'
              : 'neutral',
        raw: { ...thread },
      }));
    case 'ports':
      return snapshot.ports.slice(0, cap).map((port) => ({
        key: `${port.host ?? 'localhost'}:${port.port}`,
        title: port.label || port.processName || `:${port.port}`,
        subtitle: port.url,
        meta: `:${port.port}`,
        tone: 'ok',
        raw: { ...port },
      }));
    case 'git':
    case 'git.topFiles':
      return snapshot.git.modifiedFiles.slice(0, cap).map((file) => {
        const diffStats = [
          file.insertions ? `+${file.insertions}` : '',
          file.deletions ? `-${file.deletions}` : '',
        ]
          .filter(Boolean)
          .join(' ');
        const localizedStatus = translateStatusLabel(file.status, locale);
        return {
          key: file.path,
          title: file.path,
          subtitle: localizedStatus,
          meta: diffStats || localizedStatus,
          tone:
            file.status === 'conflicted' || file.status === 'deleted'
              ? 'danger'
              : file.status === 'added'
                ? 'ok'
                : 'warn',
          raw: { ...file },
        };
      });
    case 'tasks':
      return snapshot.tasks.items.slice(0, cap).map((task) => ({
        key: task.id,
        title: task.title,
        subtitle: task.oddPath || task.priority || undefined,
        meta: translateStatusLabel(task.status, locale),
        tone:
          task.status === 'completed'
            ? 'ok'
            : task.status === 'blocked'
              ? 'danger'
              : task.status === 'in-progress'
                ? 'accent'
                : 'neutral',
        raw: { ...task },
      }));
    case 'quotas':
      return snapshot.quotas.providers.slice(0, cap).map((provider) => ({
        key: provider.provider,
        title: provider.label,
        subtitle: provider.resetLabel || provider.provider,
        meta:
          provider.remainingPct != null
            ? `${clampPct(provider.remainingPct)}%`
            : translate(modsPrimaryMessages, 'notAvailableShort', undefined, locale),
        tone: provider.tone,
        raw: { ...provider },
      }));
    default:
      return [];
  }
}

function resolveKvPairs(
  widget: ModWidgetConfig,
  data: ModRuntimeDataContext,
  snapshot: ModHostSnapshot,
  locale: AppLocale
): Array<{ label: string; value: string; tone?: ModTone }> {
  const source = widget.itemsSource as string | undefined;
  if (source === 'git' || source === 'git.topFiles') {
    return [
      { label: translate(modsPrimaryMessages, 'kvBranch', undefined, locale), value: snapshot.git.branch || '—' },
      { label: translate(modsPrimaryMessages, 'kvChanged', undefined, locale), value: String(snapshot.git.changedCount), tone: snapshot.git.changedCount > 0 ? 'warn' : 'ok' },
      { label: translate(modsPrimaryMessages, 'kvSync', undefined, locale), value: `↑${snapshot.git.ahead} ↓${snapshot.git.behind}` },
      { label: translate(modsPrimaryMessages, 'kvWorktrees', undefined, locale), value: String(snapshot.git.worktrees.length) },
    ];
  }
  if (source === 'tasks') {
    return [
      { label: translate(modsPrimaryMessages, 'kvPending', undefined, locale), value: String(snapshot.tasks.pendingCount), tone: snapshot.tasks.pendingCount > 0 ? 'warn' : 'neutral' },
      { label: translate(modsPrimaryMessages, 'kvActive', undefined, locale), value: String(snapshot.tasks.inProgressCount), tone: 'accent' },
      { label: translate(modsPrimaryMessages, 'kvDone', undefined, locale), value: String(snapshot.tasks.completedCount), tone: 'ok' },
      { label: translate(modsPrimaryMessages, 'kvTotal', undefined, locale), value: String(snapshot.tasks.totalCount) },
    ];
  }
  if (source === 'quotas') {
    const pct = snapshot.quotas.lowestRemainingPct ?? snapshot.quotas.summaryPct;
    return [
      {
        label: translate(modsPrimaryMessages, 'kvRemaining', undefined, locale),
        value: pct != null ? `${clampPct(pct)}%` : translate(modsPrimaryMessages, 'notAvailableShort', undefined, locale),
        tone: snapshot.quotas.statusTone,
      },
      { label: translate(modsPrimaryMessages, 'kvActive', undefined, locale), value: snapshot.quotas.activeLabel || '—' },
      ...(snapshot.quotas.resetLabel ? [{ label: translate(modsPrimaryMessages, 'kvReset', undefined, locale), value: snapshot.quotas.resetLabel }] : []),
    ];
  }
  if (source === 'session') {
    return [
      { label: translate(modsPrimaryMessages, 'kvWorkspace', undefined, locale), value: snapshot.session.workspaceName || translate(modsPrimaryMessages, 'workspaceFallback', undefined, locale) },
      { label: translate(modsPrimaryMessages, 'kvMode', undefined, locale), value: snapshot.session.effectiveMode },
      { label: translate(modsPrimaryMessages, 'kvElapsed', undefined, locale), value: snapshot.session.elapsedLabel || '0m' },
    ];
  }
  if (source) {
    return extractModSliceItems(widget.itemsSource, snapshot, 4, locale).map((item) => ({
      label: item.title,
      value: item.meta || item.subtitle || '—',
      tone: item.tone,
    }));
  }

  const primary = resolveModDataValue(widget.dataKey, data, locale);
  const secondary = resolveModDataValue(widget.secondaryDataKey, data, locale);
  const pairs: Array<{ label: string; value: string }> = [
    { label: widget.label, value: primary || '—' },
  ];
  if (secondary) {
    pairs.push({
      label: widget.actionLabel ?? widget.secondaryDataKey?.split('.').pop() ?? translate(modsPrimaryMessages, 'kvDetail', undefined, locale),
      value: secondary,
    });
  }
  return pairs;
}

function resolveSparklineSeries(
  widget: ModWidgetConfig,
  data: ModRuntimeDataContext,
  snapshot: ModHostSnapshot
): number[] {
  const key = widget.seriesKey?.trim();
  if (key === 'quotas.providers' || widget.itemsSource === 'quotas') {
    return snapshot.quotas.providers
      .map((p) => p.remainingPct)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  }
  if (key === 'oddSpecs.progressPct' || widget.itemsSource === 'oddSpecs') {
    return snapshot.oddSpecs.map((s) => s.progressPct);
  }
  if (key === 'threads.contextPct' || widget.itemsSource === 'threads') {
    return snapshot.threads
      .map((t) => t.contextPct)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  }
  if (key === 'git.modifiedFiles' || widget.itemsSource === 'git') {
    return snapshot.git.modifiedFiles.map(
      (f) => Math.max(1, (f.insertions ?? 0) + (f.deletions ?? 0))
    );
  }
  const parsed = Number.parseFloat(resolveModDataValue(widget.dataKey, data, getAppLocale()));
  return Number.isFinite(parsed) ? [parsed, parsed] : [];
}

function buildSparklinePoints(values: readonly number[]): string {
  const width = 96;
  const height = 24;
  const padX = 2;
  const padY = 3;
  if (values.length === 0) return `${padX},${height / 2} ${width - padX},${height / 2}`;
  const series = values.length === 1 ? [values[0], values[0]] : values;
  const min = Math.min(...series);
  const max = Math.max(...series);
  const span = max - min;
  const usableW = width - padX * 2;
  const usableH = height - padY * 2;
  return series
    .map((val, idx) => {
      const x = padX + (idx / Math.max(1, series.length - 1)) * usableW;
      const ratio = span === 0 ? 0.5 : (val - min) / span;
      const y = height - padY - ratio * usableH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
}

function resolveWidgetTone(
  widget: ModWidgetConfig,
  data: ModRuntimeDataContext,
  snapshot: ModHostSnapshot,
  config?: Record<string, unknown>
): ModWidgetTone {
  const fallback: ModWidgetTone =
    widget.dataKey === 'quotas.statusTone' ? data.quotasStatusTone : (widget.tone ?? 'neutral');
  return resolveModToneRules(widget.toneRules, snapshot, fallback, config);
}

function resolveProgressPct(widget: ModWidgetConfig, data: ModRuntimeDataContext): number {
  if (widget.dataKey === 'quotas.summaryPct') return clampPct(data.quotasSummaryPct);
  const parsed = Number.parseFloat(resolveModDataValue(widget.dataKey, data, getAppLocale()));
  return Number.isFinite(parsed) ? clampPct(parsed) : 0;
}

function renderWidgetLabelGroup(label: string, secondary?: string) {
  return (
    <div className="kite-mod-widget__label-group">
      <span className="kite-mod-widget__label">{label}</span>
      {secondary && <span className="kite-mod-widget__sub">{secondary}</span>}
    </div>
  );
}

function WidgetSlot({
  id,
  intent,
  onDispatch,
  className = 'kite-mod-widget',
  children,
}: {
  id: string;
  intent?: ModIntent;
  onDispatch: (intent: ModIntent) => void;
  className?: string;
  children: React.ReactNode;
}) {
  if (intent) {
    return (
      <button
        type="button"
        className={`${className} kite-mod-widget--interactive`}
        onClick={() => onDispatch(intent)}
        data-testid={`mod-widget-${id}`}
      >
        {children}
      </button>
    );
  }
  return (
    <div className={className} data-testid={`mod-widget-${id}`}>
      {children}
    </div>
  );
}

function StatusBarModChip({
  widget,
  data,
  snapshot,
  config,
  onDispatch,
  shedTier,
  locale,
}: {
  widget: ModWidgetConfig;
  data: ModRuntimeDataContext;
  snapshot: ModHostSnapshot;
  config?: Record<string, unknown>;
  onDispatch: (intent: ModIntent) => void;
  shedTier: 'high' | 'medium' | 'low';
  locale: AppLocale;
}) {
  const value =
    widget.kind === 'item-list' && widget.itemsSource
      ? String(extractModSliceItems(widget.itemsSource, snapshot, widget.maxItems, locale).length)
      : resolveModDataValue(widget.dataKey, data, locale);
  const tone = resolveWidgetTone(widget, data, snapshot, config);
  const intent = widget.intent ?? widget.action;
  const toneClass =
    widget.kind === 'status-pill' || (widget.toneRules && widget.toneRules.length > 0)
      ? ` kite-mod-tone--${tone}`
      : '';
  const chipClass = `kite-mod-statusbar-chip kite-statusbar-shed--${shedTier}${toneClass}`;
  const content = (
    <>
      {widget.kind === 'status-pill' && <span className="kite-mod-pill__dot" aria-hidden="true" />}
      <span>{widget.actionLabel ?? widget.label}</span>
      {value && <span className="kite-mod-statusbar-chip__val">{value}</span>}
    </>
  );

  return intent ? (
    <button
      type="button"
      className={chipClass}
      onClick={() => onDispatch(intent)}
      data-testid={`mod-widget-${widget.id}`}
    >
      {content}
    </button>
  ) : (
    <span className={chipClass} data-testid={`mod-widget-${widget.id}`}>
      {content}
    </span>
  );
}

function formatSandboxSummary(manifest: KiteModManifest, locale: AppLocale): string {
  const ref = manifest.sandboxRef;
  if (manifest.runtimeKind === 'sandboxed-mcp') {
    const server = ref?.mcpServerName ?? 'mcp';
    const tool = ref?.mcpToolName ? `/${ref.mcpToolName}` : '';
    return translate(modsPrimaryMessages, 'sandboxMcpSummary', { target: `${server}${tool}` }, locale);
  }
  return translate(modsPrimaryMessages, 'sandboxSidecarSummary', { target: ref?.sidecarId ?? manifest.id }, locale);
}

function CardWidgetItem({
  widget,
  data,
  snapshot,
  config,
  onDispatch,
  locale,
}: {
  widget: ModWidgetConfig;
  data: ModRuntimeDataContext;
  snapshot: ModHostSnapshot;
  config?: Record<string, unknown>;
  onDispatch: (intent: ModIntent) => void;
  locale: AppLocale;
}) {
  const primary = resolveModDataValue(widget.dataKey, data, locale);
  const secondary = resolveModDataValue(widget.secondaryDataKey, data, locale);
  const tone = resolveWidgetTone(widget, data, snapshot, config);
  const intent = widget.intent ?? widget.action;

  switch (widget.kind) {
    case 'metric-row':
      return (
        <WidgetSlot id={widget.id} intent={intent} onDispatch={onDispatch}>
          {renderWidgetLabelGroup(widget.label, secondary)}
          {primary && <span className="kite-mod-widget__value">{primary}</span>}
        </WidgetSlot>
      );

    case 'item-list': {
      if (!widget.itemsSource) {
        return (
          <WidgetSlot
            id={widget.id}
            intent={intent}
            onDispatch={onDispatch}
            className="kite-mod-item-card"
          >
            {renderWidgetLabelGroup(widget.label, secondary)}
            {primary && <span className="kite-mod-widget__value">{primary}</span>}
          </WidgetSlot>
        );
      }
      const items = extractModSliceItems(widget.itemsSource, snapshot, widget.maxItems, locale);
      return (
        <div className="kite-mod-list" data-testid={`mod-widget-${widget.id}`}>
          <div className="kite-mod-list__header">
            <span className="kite-mod-widget__label">{widget.label}</span>
            <span className="kite-mod-widget__sub">{items.length}</span>
          </div>
          {items.length === 0 ? (
            <div className="kite-mod-list__empty">
              {translate(modsPrimaryMessages, 'noActiveItems', undefined, locale)}
            </div>
          ) : (
            <ul className="kite-mod-list__items">
              {items.map((item, idx) => {
                const resolvedItemIntent = widget.itemAction
                  ? resolveModIntentTemplate(widget.itemAction, item.raw)
                  : null;
                const rowIntent = resolvedItemIntent ?? intent;
                const rowTone = item.tone ?? tone;
                const rowInner = (
                  <>
                    <div className="kite-mod-widget__label-group">
                      <span className="kite-mod-list__title">{item.title}</span>
                      {item.subtitle && <span className="kite-mod-widget__sub">{item.subtitle}</span>}
                    </div>
                    {item.meta && (
                      <span className={`kite-mod-list__meta kite-mod-tone--${rowTone}`}>
                        {item.meta}
                      </span>
                    )}
                  </>
                );
                return (
                  <li key={`${item.key}-${idx}`} className="kite-mod-list__li">
                    {rowIntent ? (
                      <button
                        type="button"
                        className="kite-mod-list__row kite-mod-list__row--interactive"
                        data-testid={`mod-list-item-${widget.id}-${idx}`}
                        onClick={() => onDispatch(rowIntent)}
                      >
                        {rowInner}
                      </button>
                    ) : (
                      <div
                        className="kite-mod-list__row"
                        data-testid={`mod-list-item-${widget.id}-${idx}`}
                      >
                        {rowInner}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      );
    }

    case 'status-pill':
      return (
        <WidgetSlot id={widget.id} intent={intent} onDispatch={onDispatch}>
          {renderWidgetLabelGroup(widget.label, secondary)}
          <span className={`kite-mod-pill kite-mod-tone--${tone}`}>
            <span className="kite-mod-pill__dot" aria-hidden="true" />
            <span>{primary || translateToneLabel(tone, locale)}</span>
          </span>
        </WidgetSlot>
      );

    case 'progress-meter': {
      const pct = resolveProgressPct(widget, data);
      const fillTone = tone === 'ok' || tone === 'warn' || tone === 'danger' ? tone : 'accent';
      const fillStyle = { '--mod-progress-pct': `${pct}%` } as React.CSSProperties;
      return (
        <WidgetSlot id={widget.id} intent={intent} onDispatch={onDispatch}>
          <div className="kite-mod-progress">
            <div className="kite-mod-progress__row">
              {renderWidgetLabelGroup(widget.label, secondary)}
              <span className="kite-mod-widget__value">{primary || `${pct}%`}</span>
            </div>
            <div
              className="kite-mod-progress__track"
              role="progressbar"
              aria-label={widget.label}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct}
            >
              <div
                className={`kite-mod-progress__fill kite-mod-tone--${fillTone}`}
                style={fillStyle}
              />
            </div>
          </div>
        </WidgetSlot>
      );
    }

    case 'action-bar':
      return (
        <div className="kite-mod-widget" data-testid={`mod-widget-${widget.id}`}>
          {renderWidgetLabelGroup(widget.label, secondary)}
          {(primary || intent) && (
            <div className="kite-mod-widget__actions">
              {primary && <span className="kite-mod-widget__value">{primary}</span>}
              {intent && (
                <button
                  type="button"
                  className="kite-mod-action-btn"
                  onClick={() => onDispatch(intent)}
                >
                  {widget.actionLabel ?? widget.label}
                </button>
              )}
            </div>
          )}
        </div>
      );

    case 'callout':
      return (
        <div
          className={`kite-mod-callout kite-mod-tone--${tone}`}
          data-testid={`mod-widget-${widget.id}`}
        >
          {renderWidgetLabelGroup(widget.label, primary)}
          {intent && (
            <button
              type="button"
              className="kite-mod-action-btn"
              onClick={() => onDispatch(intent)}
            >
              {widget.actionLabel ?? translate(modsPrimaryMessages, 'open', undefined, locale)}
            </button>
          )}
        </div>
      );

    case 'kv-grid': {
      const pairs = resolveKvPairs(widget, data, snapshot, locale);
      return (
        <WidgetSlot
          id={widget.id}
          intent={intent}
          onDispatch={onDispatch}
          className="kite-mod-kv-grid-wrap"
        >
          <div className="kite-mod-kv-grid">
            {pairs.map((pair, idx) => (
              <div key={`${pair.label}-${idx}`} className="kite-mod-kv-grid__cell">
                <span className="kite-mod-kv-grid__key">{pair.label}</span>
                <span
                  className={`kite-mod-kv-grid__val${
                    pair.tone ? ` kite-mod-tone--${pair.tone}` : ''
                  }`}
                >
                  {pair.value}
                </span>
              </div>
            ))}
          </div>
        </WidgetSlot>
      );
    }

    case 'sparkline': {
      const series = resolveSparklineSeries(widget, data, snapshot);
      const points = buildSparklinePoints(series);
      const latestLabel =
        primary ||
        (series.length > 0 ? String(Math.round(series[series.length - 1])) : '—');
      return (
        <WidgetSlot
          id={widget.id}
          intent={intent}
          onDispatch={onDispatch}
          className={`kite-mod-widget kite-mod-sparkline kite-mod-tone--${tone}`}
        >
          {renderWidgetLabelGroup(widget.label, secondary)}
          <div className="kite-mod-sparkline__visual">
            <svg
              className="kite-mod-sparkline__svg"
              viewBox="0 0 96 24"
              role="img"
              aria-label={widget.label}
            >
              <polyline className="kite-mod-sparkline__line" points={points} />
            </svg>
            <span className="kite-mod-widget__value">{latestLabel}</span>
          </div>
        </WidgetSlot>
      );
    }
  }
}

/**
 * Renders a validated KiteModManifest safely for `right-dock`, `sidebar`, or `status-bar`.
 * Reads live slices from ModHostContext v2 with smooth fallback to explicit `data`/`runtimeData`.
 */
export const DeclarativeModRenderer: React.FC<DeclarativeModRendererProps> = ({
  manifest,
  region,
  slot,
  data,
  runtimeData,
  config,
  onAction,
}) => {
  const { locale, t } = useMessages(modsPrimaryMessages);
  const liveSnapshot = useModHostSnapshot();
  const explicitData = data ?? runtimeData;
  const effectiveSnapshot = buildEffectiveSnapshot(liveSnapshot, explicitData);
  const resolvedData = explicitData ?? deriveLegacyModRuntimeData(effectiveSnapshot);
  const effectiveSlot: ModExtensionSlot = slot ?? (region === 'sidebar' ? 'sidebar.mod-dock' : region);

  const Icon = getModIconComponent(manifest.iconName);
  const isSandboxed = manifest.runtimeKind !== 'declarative';
  const localizedMeta = getLocalizedModMeta(manifest.id, manifest.name, manifest.description, locale);

  const localizeWidget = (widget: ModWidgetConfig): ModWidgetConfig => {
    const copy = getLocalizedModWidgetCopy(
      manifest.id,
      widget.id,
      widget.label,
      widget.actionLabel,
      locale
    );
    return {
      ...widget,
      label: copy.label,
      ...(copy.actionLabel !== undefined ? { actionLabel: copy.actionLabel } : {}),
      ...(widget.itemAction && copy.itemActionLabel
        ? { itemAction: { ...widget.itemAction, label: copy.itemActionLabel } }
        : {}),
    };
  };

  const handleDispatch = (intent: ModIntent) => {
    dispatchModIntent(intent, {
      explicitUserGesture: true,
      sourceModId: manifest.id,
      onLegacyAction: onAction,
    });
  };

  const visibleWidgets = manifest.widgets.filter((widget) => {
    if (widget.slots && widget.slots.length > 0) {
      const matchesSlot = widget.slots.some((candidate) =>
        matchesExtensionSlot(candidate, effectiveSlot)
      );
      if (!matchesSlot) return false;
    }
    if (widget.showWhen && !evaluateModShowWhen(widget.showWhen, effectiveSnapshot, config)) {
      return false;
    }
    return true;
  });

  if (!isSandboxed && manifest.widgets.length > 0 && visibleWidgets.length === 0) {
    return null;
  }

  if (region === 'status-bar') {
    const compactWidgets = visibleWidgets
      .filter((w) => w.compactInStatusBar !== false)
      .slice(0, 3);
    if (!isSandboxed && compactWidgets.length === 0) {
      return null;
    }
    const primaryIntent =
      compactWidgets.find((w) => w.intent ?? w.action)?.intent ??
      compactWidgets.find((w) => w.action)?.action ??
      manifest.widgets[0]?.intent ??
      manifest.widgets[0]?.action;

    return (
      <div
        className="kite-mod-statusbar-strip"
        data-testid={`declarative-mod-${manifest.id}`}
        data-mod-region="status-bar"
        data-mod-runtime={manifest.runtimeKind}
      >
        {isSandboxed ? (
          <>
            <span
              className="kite-mod-card__badge kite-mod-card__badge--sandboxed"
              data-testid={`mod-sandboxed-badge-${manifest.id}`}
            >
              <ShieldCheck size={11} aria-hidden="true" /> {t('sandboxedBadge')}
            </span>
            {primaryIntent ? (
              <button
                type="button"
                className="kite-mod-statusbar-chip"
                onClick={() => handleDispatch(primaryIntent)}
              >
                <Icon size={12} aria-hidden="true" />
                <span>{localizedMeta.name}</span>
              </button>
            ) : (
              <span className="kite-mod-statusbar-chip">
                <Icon size={12} aria-hidden="true" />
                <span>{localizedMeta.name}</span>
              </span>
            )}
          </>
        ) : (
          compactWidgets.map((widget, idx) => (
            <StatusBarModChip
              key={widget.id}
              widget={localizeWidget(widget)}
              data={resolvedData}
              snapshot={effectiveSnapshot}
              config={config}
              onDispatch={handleDispatch}
              shedTier={idx === 0 ? 'high' : idx === 1 ? 'medium' : 'low'}
              locale={locale}
            />
          ))
        )}
      </div>
    );
  }

  const cardClass = `kite-mod-card${region === 'sidebar' ? ' kite-mod-card--sidebar' : ''}`;
  const firstActionWidget = manifest.widgets.find((w) => Boolean(w.intent ?? w.action));
  const firstLocalizedActionWidget = firstActionWidget ? localizeWidget(firstActionWidget) : undefined;
  const firstIntent = firstActionWidget?.intent ?? firstActionWidget?.action;

  return (
    <article
      className={cardClass}
      data-testid={`declarative-mod-${manifest.id}`}
      data-mod-region={region}
      data-mod-runtime={manifest.runtimeKind}
    >
      <header className="kite-mod-card__header">
        <div className="kite-mod-card__identity">
          <span className="kite-mod-card__icon" aria-hidden="true">
            <Icon size={14} />
          </span>
          <span className="kite-mod-card__title">{localizedMeta.name}</span>
        </div>
        {isSandboxed ? (
          <span
            className="kite-mod-card__badge kite-mod-card__badge--sandboxed"
            data-testid={`mod-sandboxed-badge-${manifest.id}`}
          >
            <ShieldCheck size={11} aria-hidden="true" />
            {t('sandboxedBadge')}
          </span>
        ) : (
          <span className="kite-mod-card__badge">{translateCategoryLabel(manifest.category, locale)}</span>
        )}
      </header>
      {isSandboxed ? (
        <div className="kite-mod-sandbox" data-testid={`mod-sandbox-card-${manifest.id}`}>
          <span className="kite-mod-sandbox__meta">{formatSandboxSummary(manifest, locale)}</span>
          <span className="kite-mod-widget__sub">{localizedMeta.description}</span>
          {firstIntent && (
            <div>
              <button
                type="button"
                className="kite-mod-action-btn"
                onClick={() => handleDispatch(firstIntent)}
              >
                {firstLocalizedActionWidget?.actionLabel ?? firstLocalizedActionWidget?.label}
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="kite-mod-card__widgets">
          {visibleWidgets.map((widget) => (
            <CardWidgetItem
              key={widget.id}
              widget={localizeWidget(widget)}
              data={resolvedData}
              snapshot={effectiveSnapshot}
              config={config}
              onDispatch={handleDispatch}
              locale={locale}
            />
          ))}
        </div>
      )}
    </article>
  );
};
