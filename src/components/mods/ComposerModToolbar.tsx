import React, { useMemo } from 'react';
import {
  Activity, Flame, FolderGit2, Gauge, GitCompareArrows, Layers,
  ListTodo, NotebookPen, Presentation, Puzzle, Radar, Sparkles, Timer,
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
import { dispatchModIntent, resolveModIntentTemplate } from '../../lib/mods/modIntentDispatcher';
import { getLocalizedModName, getLocalizedModWidgetCopy } from '../../lib/mods/modLocalization';
import { modAllowsDock } from '../../lib/mods/modRegistry';
import type {
  ActiveRegionMod, ModDataKey, ModDataSliceKey, ModHostSnapshot,
  ModIconName, ModIntent, ModRuntimeDataContext, ModTone,
} from '../../lib/mods/modTypes';
import { useModHostSnapshot } from '../../lib/mods/useModHostSlice';
import { useRegionModsForSlot } from '../../lib/mods/useRegionMods';
import './composer-mod-toolbar.css';

const MAX_COMPOSER_CHIPS = 12;

const MOD_CHIP_ICONS: Record<ModIconName, LucideIcon> = {
  activity: Activity, radar: Radar, 'git-diff': GitCompareArrows, gauge: Gauge,
  sparkles: Sparkles, timer: Timer, layers: Layers, puzzle: Puzzle,
  'folder-git': FolderGit2, 'list-todo': ListTodo, 'notebook-pen': NotebookPen,
  flame: Flame, presentation: Presentation,
};

interface ResolvedComposerChip {
  key: string;
  modId: string;
  iconName: ModIconName;
  label: string;
  value?: string;
  title: string;
  tone: ModTone;
  intent: ModIntent;
}

const basename = (p: string): string => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

function resolveLegacyValue(key: ModDataKey | undefined, d: ModRuntimeDataContext): string {
  if (!key) return '';
  const map: Record<ModDataKey, string> = {
    'workspace.name': d.workspaceName, 'workspace.changedCount': String(d.workspaceChangedCount),
    'agents.totalCount': String(d.agentsTotalCount), 'agents.runningCount': String(d.agentsRunningCount),
    'agents.needsYouCount': String(d.agentsNeedsYouCount), 'threads.totalCount': String(d.threadsTotalCount),
    'threads.activeTitle': d.threadsActiveTitle, 'quotas.statusTone': d.quotasStatusTone,
    'quotas.summaryPct': d.quotasSummaryPct === null ? '' : `${Math.round(d.quotasSummaryPct)}%`,
    'quotas.activeLabel': d.quotasActiveLabel, 'tasks.pendingCount': String(d.tasksPendingCount),
    'tasks.inProgressCount': String(d.tasksInProgressCount), 'tasks.completedCount': String(d.tasksCompletedCount),
    'session.elapsedLabel': d.sessionElapsedLabel, 'skills.totalCount': String(d.skillsTotalCount),
    'mcp.readyCount': String(d.mcpReadyCount ?? 0), 'mcp.totalCount': String(d.mcpTotalCount ?? 0),
    'context.occupancyPct': `${Math.round(d.contextOccupancyPct ?? 0)}%`,
    'context.savedPct': `${Math.round(d.contextSavedPct ?? 0)}%`,
  };
  return map[key] ?? '';
}

function extractSliceItems(
  sliceKey: ModDataSliceKey,
  snapshot: ModHostSnapshot,
  config: Record<string, unknown>
): Array<{ record: Record<string, unknown>; label: string; fallbackIntent: ModIntent | null }> {
  const rec = (v: unknown) => v as Record<string, unknown>;
  switch (sliceKey) {
    case 'skills': {
      const sorted = [...snapshot.skills].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
      const list = config.pinnedOnly === true ? sorted.filter((s) => s.pinned) : sorted;
      return list.map((s) => ({
        record: rec(s), label: s.trigger || s.name,
        fallbackIntent: { type: 'prompt.insert', text: `${s.trigger || `/${s.id}`} ` },
      }));
    }
    case 'git':
      return snapshot.git.modifiedFiles.map((f) => ({
        record: rec(f), label: `@${basename(f.path)}`,
        fallbackIntent: { type: 'prompt.insert', text: `@${f.path} ` },
      }));
    case 'oddSpecs':
      return snapshot.oddSpecs.map((o) => ({ record: rec(o), label: o.title, fallbackIntent: { type: 'file.open', path: o.relativePath } }));
    case 'tasks':
      return snapshot.tasks.items.map((t) => ({ record: rec(t), label: t.title, fallbackIntent: t.threadId ? { type: 'thread.focus', threadId: t.threadId } : null }));
    case 'ports':
      return snapshot.ports.map((p) => ({ record: rec(p), label: p.label || `:${p.port}`, fallbackIntent: { type: 'url.openBrowser', url: p.url } }));
    case 'asks':
      return snapshot.asks.map((a) => ({ record: rec(a), label: a.title, fallbackIntent: { type: 'thread.focus', threadId: a.threadId } }));
    case 'agents':
      return snapshot.agents.map((a) => ({ record: rec(a), label: a.name, fallbackIntent: { type: 'agent.focus', agentId: a.id, ...(a.threadId ? { threadId: a.threadId } : {}) } }));
    case 'threads':
      return snapshot.threads.map((t) => ({ record: rec(t), label: t.title, fallbackIntent: { type: 'thread.focus', threadId: t.id } }));
    default:
      return [];
  }
}

function collectModChips(
  activeMod: ActiveRegionMod,
  snapshot: ModHostSnapshot,
  legacyData: ModRuntimeDataContext,
  config: Record<string, unknown>,
  locale: AppLocale = getAppLocale()
): ResolvedComposerChip[] {
  const { manifest } = activeMod;
  const localizedModName = getLocalizedModName(manifest.id, manifest.name, locale);
  const chips: ResolvedComposerChip[] = [];
  let hiddenByCondition = false;

  for (const widget of manifest.widgets) {
    if (widget.slots && widget.slots.length > 0 && !widget.slots.includes('composer.toolbar')) continue;
    if (widget.showWhen && !evaluateModShowWhen(widget.showWhen, snapshot, config)) {
      hiddenByCondition = true;
      continue;
    }
    const tone = resolveModToneRules(widget.toneRules, snapshot, widget.tone ?? 'neutral', config);

    if (widget.itemsSource) {
      const items = extractSliceItems(widget.itemsSource, snapshot, config).slice(0, Math.min(widget.maxItems ?? 4, 6));
      items.forEach((entry, idx) => {
        const resolvedIntent = widget.itemAction
          ? resolveModIntentTemplate(widget.itemAction, entry.record)
          : entry.fallbackIntent;
        if (!resolvedIntent) return;
        chips.push({
          key: `${manifest.id}-${widget.id}-${idx}`, modId: manifest.id, iconName: manifest.iconName,
          label: entry.label, title: `${localizedModName}: ${entry.label}`, tone, intent: resolvedIntent,
        });
      });
      continue;
    }

    const intent = widget.intent ?? widget.action;
    if (!intent) continue;
    const widgetCopy = getLocalizedModWidgetCopy(
      manifest.id,
      widget.id,
      widget.label,
      widget.actionLabel,
      locale
    );
    const label = widgetCopy.actionLabel ?? widgetCopy.label;
    chips.push({
      key: `${manifest.id}-${widget.id}`, modId: manifest.id, iconName: manifest.iconName, label,
      value: resolveLegacyValue(widget.dataKey, legacyData) || undefined,
      title: `${localizedModName}: ${label}`, tone, intent,
    });
  }

  if (chips.length === 0 && !hiddenByCondition && modAllowsDock(manifest)) {
    chips.push({
      key: `${manifest.id}-open`, modId: manifest.id, iconName: manifest.iconName,
      label: localizedModName, title: translate(modsPrimaryMessages, 'openModTitle', { name: localizedModName }, locale), tone: 'neutral',
      intent: { type: 'mod.openDock', modId: manifest.id },
    });
  }
  return chips;
}

export interface ComposerModToolbarProps {
  workspaceId?: string | null;
  threadId?: string | null;
}

const ComposerModToolbarInner: React.FC<{
  enabledMods: ActiveRegionMod[];
  getConfig: (id: string, workspaceId?: string | null) => Record<string, unknown>;
  workspaceId?: string | null;
}> = ({ enabledMods, getConfig, workspaceId }) => {
  const { locale, t } = useMessages(modsPrimaryMessages);
  const snapshot = useModHostSnapshot();
  const chips = useMemo(() => {
    const legacy = deriveLegacyModRuntimeData(snapshot);
    const out: ResolvedComposerChip[] = [];
    for (const activeMod of enabledMods) {
      out.push(...collectModChips(activeMod, snapshot, legacy, getConfig(activeMod.manifest.id, workspaceId), locale));
      if (out.length >= MAX_COMPOSER_CHIPS) break;
    }
    return out.slice(0, MAX_COMPOSER_CHIPS);
  }, [enabledMods, getConfig, locale, snapshot, workspaceId]);

  if (chips.length === 0) return null;

  return (
    <div aria-label={t('composerQuickActionsAria')} className="composer-mod-toolbar" data-testid="composer-mod-toolbar" role="toolbar">
      {chips.map((chip) => {
        const Glyph = MOD_CHIP_ICONS[chip.iconName] ?? Puzzle;
        const toneClass = chip.tone !== 'neutral' ? ` composer-mod-chip--${chip.tone}` : '';
        return (
          <button
            key={chip.key}
            className={`composer-mod-chip${toneClass}`}
            data-mod-id={chip.modId}
            data-testid={`composer-mod-chip-${chip.key}`}
            data-tone={chip.tone}
            onClick={() => dispatchModIntent(chip.intent, { explicitUserGesture: true, sourceModId: chip.modId })}
            title={chip.title}
            type="button"
          >
            <span aria-hidden="true" className="composer-mod-chip__icon"><Glyph size={12} /></span>
            <span className="composer-mod-chip__label">{chip.label}</span>
            {chip.value && <span className="composer-mod-chip__val">{chip.value}</span>}
          </button>
        );
      })}
    </div>
  );
};

export const ComposerModToolbar: React.FC<ComposerModToolbarProps> = ({ workspaceId }) => {
  const { enabledMods, getConfig } = useRegionModsForSlot('composer.toolbar', { workspaceId, mode: 'chat' });
  if (enabledMods.length === 0) return null;
  return <ComposerModToolbarInner enabledMods={enabledMods} getConfig={getConfig} workspaceId={workspaceId} />;
};
