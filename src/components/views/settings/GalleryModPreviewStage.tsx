import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Image as ImageIcon,
  Pause,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { pickLocale, useMessages, type AppLocale, type MessageParams } from '../../../lib/i18n';
import {
  settingsCustomizationMessages,
  type SettingsCustomizationMessageKey,
} from '../../../lib/i18n/messages/settingsCustomization';
import {
  pickGalleryPreviewUrl,
  resolveExpectedPreviewSha256,
  type GalleryPreviewImagesMap,
  type GalleryPreviewVariant,
} from '../../../lib/ipc/galleryPreviews';
import type { ModCatalogEntryDto } from '../../../lib/ipc/modCatalog';
import { hasModRenderer } from '../../../lib/mods/modRendererRegistry';
import type {
  ModCategory,
  ModDataSliceKey,
  ModDataSource,
  ModExtensionSlot,
  ModIconName,
  ModRegion,
  ModRuntimeKind,
  ModWidgetConfig,
} from '../../../lib/mods/modTypes';
import type { ShowViewSpec } from '../../../lib/show/types';
import { ShowBlueprintBlock } from '../../mods/show/ShowBlueprintBlock';
import { ShowChartBlock } from '../../mods/show/ShowChartBlock';
import { ShowSidebarWidget } from '../../mods/show/ShowSidebarWidget';
import { ShowStatsBlock } from '../../mods/show/ShowStatsBlock';
import { getModCategoryLabel, getSlotLabel, getSourceLabel } from './ModGalleryCards';
import { resolvePreviewRegions, type PreviewRegionKey } from './ModPreviewMini';
import { useGalleryPreviewImage } from './useGalleryPreviewImage';

export interface ModQuickPreviewItem {
  kind: 'mod';
  id: string;
  name: string;
  version: string;
  description: string;
  category: ModCategory;
  runtimeKind: ModRuntimeKind;
  iconName: ModIconName;
  allowedRegions: readonly ModRegion[];
  allowedSlots: readonly ModExtensionSlot[];
  defaultRegion: ModRegion;
  dataSlices: readonly (ModDataSource | ModDataSliceKey)[];
  sizeLabel: string;
  previewImageUrl?: string | null;
  previewImages?: GalleryPreviewImagesMap | null;
  previewImageSha256?: string | null;
  isOfficial: boolean;
  isInstalled: boolean;
  isEnabled: boolean;
  hasUpdate: boolean;
  widgets?: readonly ModWidgetConfig[];
  catalogEntry?: ModCatalogEntryDto;
}

const REGION_KEYS: Record<PreviewRegionKey, SettingsCustomizationMessageKey> = {
  'right-dock': 'slotRightDock',
  sidebar: 'slotSidebar',
  composer: 'slotCompactComposer',
  'status-bar': 'slotStatusBar',
};

type TranslatorFn = (key: SettingsCustomizationMessageKey, params?: MessageParams) => string;

function resolvePreviewRuntimeLabel(kind: ModRuntimeKind, modId: string, t: TranslatorFn): string {
  if (kind === 'sandboxed-mcp') return t('runtimeMcp');
  if (kind === 'sandboxed-sidecar') return t('runtimeSidecar');
  if (modId === 'show' || hasModRenderer(modId)) return t('runtimeInteractive');
  return t('runtimeDeclarative');
}

function buildShowSampleStats(t: TranslatorFn) {
  return {
    type: 'stats' as const,
    title: t('showSampleStatsTitle'),
    items: [
      { label: t('showSampleLatencyLabel'), value: '142 ms', delta: '-18%', good: true, note: t('showSampleLatencyNote'), spark: [210, 188, 174, 156, 142] },
      { label: 'Gate OK', value: '98.4%', delta: '+2.1%', good: true, note: '42/42 checks', spark: [91, 93, 95, 97, 98.4] },
      { label: 'Tokens', value: '48.2k', delta: '+34%', good: true, note: t('showSampleTokensNote'), spark: [18, 24, 31, 39, 48.2] },
    ],
  };
}

function buildShowSampleChart(t: TranslatorFn) {
  const xKey = t('showSampleChartX');
  const latKey = t('showSampleChartYLatency');
  return {
    type: 'chart' as const,
    title: t('showSampleChartTitle'),
    kind: 'area' as const,
    x: xKey,
    y: ['Cache %', latKey],
    rows: [
      { [xKey]: '10:00', 'Cache %': 62, [latKey]: 190 },
      { [xKey]: '10:05', 'Cache %': 71, [latKey]: 172 },
      { [xKey]: '10:10', 'Cache %': 79, [latKey]: 160 },
      { [xKey]: '10:15', 'Cache %': 85, [latKey]: 148 },
      { [xKey]: '10:20', 'Cache %': 91, [latKey]: 142 },
    ],
  };
}

function buildShowSampleBlueprint(t: TranslatorFn) {
  return {
    type: 'blueprint' as const,
    title: t('showSampleBlueprintTitle'),
    code: t('showSampleBlueprintCode'),
  };
}

function buildShowPreviewViews(t: TranslatorFn): ShowViewSpec[] {
  return [
    {
      threadId: 'preview',
      pane: t('showSamplePaneTelemetry'),
      title: t('showSampleStatsTitle'),
      placement: 'right',
      at: 1700000000,
      updatedAt: 1700000000,
      blocks: [buildShowSampleStats(t), buildShowSampleChart(t)],
    },
    {
      threadId: 'preview',
      pane: t('showSamplePaneDecision'),
      title: t('showSampleDecisionTitle'),
      placement: 'right',
      at: 1700000000,
      updatedAt: 1700000000,
      blocks: [
        {
          type: 'choice',
          id: 'deploy-target',
          prompt: t('showSampleDecisionPrompt'),
          options: [
            { id: 'local', label: 'Local CDP' },
            { id: 'staging', label: 'Staging' },
          ],
        },
      ],
    },
  ];
}

function getCuratedSummary(
  modId: string,
  locale: AppLocale
): { sidebarLine: string; sidebarPill: string; statusText: string } | null {
  switch (modId) {
    case 'approvals-triage':
      return pickLocale(
        {
          en: { sidebarLine: '2 pending approvals', sidebarPill: 'Triage', statusText: '2 approvals · Triage' },
          es: { sidebarLine: '2 aprobaciones pendientes', sidebarPill: 'Triage', statusText: '2 aprobaciones · Triage' },
        },
        locale
      );
    case 'git-worktree-pulse':
      return { sidebarLine: 'feat/agents-v4 · 2 worktrees', sidebarPill: '+4M', statusText: 'feat/v4 ↑2 · 4M' };
    case 'swarm-mini-tree':
      return pickLocale(
        {
          en: { sidebarLine: 'coord → 3 active workers', sidebarPill: 'Swarm', statusText: 'Swarm 3/3 · Active' },
          es: { sidebarLine: 'coord → 3 workers activos', sidebarPill: 'Swarm', statusText: 'Swarm 3/3 · Activo' },
        },
        locale
      );
    case 'quality-gate-pulse':
      return { sidebarLine: 'Gate PASS · 42/42 checks', sidebarPill: 'OK', statusText: 'Gate ✓ · 0 err' };
    case 'context-cost-meter':
      return pickLocale(
        {
          en: { sidebarLine: 'Context 64% · 128k/200k', sidebarPill: '64%', statusText: 'Ctx 64% · /compact' },
          es: { sidebarLine: 'Contexto 64% · 128k/200k', sidebarPill: '64%', statusText: 'Ctx 64% · /compact' },
        },
        locale
      );
    case 'local-ports-watcher':
      return pickLocale(
        {
          en: { sidebarLine: ':5173 Vite · :3000 API', sidebarPill: '3 active', statusText: '3 ports · :5173' },
          es: { sidebarLine: ':5173 Vite · :3000 API', sidebarPill: '3 activos', statusText: '3 puertos · :5173' },
        },
        locale
      );
    case 'focus-timer':
      return pickLocale(
        {
          en: { sidebarLine: '25:00 · Focus session', sidebarPill: 'Sprint', statusText: '25:00 · Sprint' },
          es: { sidebarLine: '25:00 · Sesión de enfoque', sidebarPill: 'Sprint', statusText: '25:00 · Sprint' },
        },
        locale
      );
    case 'scratchpad':
      return pickLocale(
        {
          en: { sidebarLine: '3 pinned notes · @file', sidebarPill: 'Pins', statusText: '3 notes · 2 pins' },
          es: { sidebarLine: '3 notas fijadas · @file', sidebarPill: 'Pins', statusText: '3 notas · 2 pins' },
        },
        locale
      );
    case 'odd-tracker':
      return pickLocale(
        {
          en: { sidebarLine: 'ODD 7/10 tasks · S1', sidebarPill: '70%', statusText: 'ODD 7/10 · S1' },
          es: { sidebarLine: 'ODD 7/10 tareas · S1', sidebarPill: '70%', statusText: 'ODD 7/10 · S1' },
        },
        locale
      );
    case 'project-roadmap':
      return pickLocale(
        {
          en: { sidebarLine: 'Roadmap · WIP 2/2 modules', sidebarPill: 'Focus', statusText: 'Roadmap: 4/9 modules · WIP 2/2' },
          es: { sidebarLine: 'Roadmap · WIP 2/2 módulos', sidebarPill: 'Foco', statusText: 'Roadmap: 4/9 módulos · WIP 2/2' },
        },
        locale
      );
    case 'quotas':
      return pickLocale(
        {
          en: { sidebarLine: 'Quota 78% · Resets 2h 15m', sidebarPill: 'OK', statusText: 'Quota 78% · OK' },
          es: { sidebarLine: 'Cuota 78% · Reinicia 2h 15m', sidebarPill: 'OK', statusText: 'Cuota 78% · OK' },
        },
        locale
      );
    case 'skills':
      return pickLocale(
        {
          en: { sidebarLine: '6 pinned skills (/plan, /review)', sidebarPill: 'Skills', statusText: '6 skills ready' },
          es: { sidebarLine: '6 skills fijados (/plan, /review)', sidebarPill: 'Skills', statusText: '6 skills listas' },
        },
        locale
      );
    case 'kite-verse':
      return pickLocale(
        {
          en: { sidebarLine: 'Observatory · 3 live pods', sidebarPill: '3', statusText: 'Observatory · 3 pods' },
          es: { sidebarLine: 'Observatorio · 3 pods en vivo', sidebarPill: '3', statusText: 'Observatorio · 3 pods' },
        },
        locale
      );
    case 'scripts-runner':
      return pickLocale(
        {
          en: { sidebarLine: 'dev · test · verify:gate (npm/cargo)', sidebarPill: 'Scripts', statusText: 'Scripts · 4 detected' },
          es: { sidebarLine: 'dev · test · verify:gate (npm/cargo)', sidebarPill: 'Scripts', statusText: 'Scripts · 4 detectados' },
        },
        locale
      );
    case 'git-timeline':
      return { sidebarLine: 'feat/agents-v4 · 16 commits · ↑2', sidebarPill: 'Git', statusText: 'feat/v4 · 16 commits' };
    case 'prompt-deck':
      return pickLocale(
        {
          en: { sidebarLine: '4 macros with {{branch}} & {{file}}', sidebarPill: 'Prompts', statusText: '4 macros ready' },
          es: { sidebarLine: '4 macros con {{branch}} y {{file}}', sidebarPill: 'Prompts', statusText: '4 macros listos' },
        },
        locale
      );
    case 'agent-trail':
      return pickLocale(
        {
          en: { sidebarLine: '3 agents · 5 files touched', sidebarPill: 'Trail', statusText: 'Trail · 5 files' },
          es: { sidebarLine: '3 agentes · 5 archivos tocados', sidebarPill: 'Trail', statusText: 'Trail · 5 archivos' },
        },
        locale
      );
    case 'session-radar':
      return pickLocale(
        {
          en: { sidebarLine: 'Ctx 42% · Quota 78% · 18m', sidebarPill: '78%', statusText: 'Ctx 42% · Quota 78%' },
          es: { sidebarLine: 'Ctx 42% · Cuota 78% · 18m', sidebarPill: '78%', statusText: 'Ctx 42% · Cuota 78%' },
        },
        locale
      );
    default:
      return null;
  }
}

const ModDockBody: React.FC<{ item: ModQuickPreviewItem }> = ({ item }) => {
  const { t } = useMessages(settingsCustomizationMessages);
  const [approvals, setApprovals] = useState(['bash: npm run verify:gate', 'write: src/App.tsx']);
  const [worktree, setWorktree] = useState<'feat/v4' | 'main'>('feat/v4');
  const [gateVerified, setGateVerified] = useState(false);
  const [copiedPort, setCopiedPort] = useState<string | null>(null);
  const [timerRunning, setTimerRunning] = useState(false);
  const [timerMode, setTimerMode] = useState<'focus' | 'break'>('focus');
  const [pins, setPins] = useState<Array<{ id: 'pin1' | 'pin2'; done: boolean }>>([
    { id: 'pin1', done: false },
    { id: 'pin2', done: true },
  ]);
  const [quotaView, setQuotaView] = useState<'bars' | 'compact'>('bars');
  const [selectedSkill, setSelectedSkill] = useState('/review');
  const [selectedPod, setSelectedPod] = useState('orchestrator');
  const [showToastLabel, setShowToastLabel] = useState<string | null>(null);

  if (item.id === 'show') {
    const statsBlock = buildShowSampleStats(t);
    const chartBlock = buildShowSampleChart(t);
    const blueprintBlock = buildShowSampleBlueprint(t);
    return (
      <div className="show-panel gqp-show-dock-preview" data-testid="quick-preview-show-native">
        {showToastLabel && (
          <div className="gqp-show-toast" role="status">
            {t('showSampleSimulatedToast', { label: showToastLabel })}
          </div>
        )}
        <ShowStatsBlock block={statsBlock} />
        <ShowChartBlock block={chartBlock} />
        <ShowBlueprintBlock
          block={blueprintBlock}
          onSubmitNodeRequest={(_nodeId, nodeLabel) => setShowToastLabel(nodeLabel)}
        />
      </div>
    );
  }

  switch (item.id) {
    case 'approvals-triage':
      return (
        <div className="gqp-mod-list">
          {approvals.length === 0 ? (
            <div className="gqp-mod-row">
              <span className="gqp-mod-row__title">{t('modDockNoApprovals')}</span>
              <button className="gqp-mini-btn" onClick={() => setApprovals(['bash: npm run verify:gate', 'write: src/App.tsx'])} type="button">
                <RotateCcw size={11} /> {t('modDockResetBtn')}
              </button>
            </div>
          ) : (
            approvals.map((req) => (
              <div key={req} className="gqp-mod-row">
                <div className="gqp-mod-row__copy">
                  <span className="gqp-mod-row__title">{req}</span>
                  <span className="gqp-mod-row__sub">{t('modDockAwaitingUser')}</span>
                </div>
                <div className="gqp-mod-row__actions">
                  <button
                    className="gqp-mini-btn gqp-mini-btn--accent"
                    onClick={() => setApprovals((prev) => prev.filter((x) => x !== req))}
                    type="button"
                  >
                    <Check size={11} /> {t('modDockApproveBtn')}
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      );

    case 'git-worktree-pulse':
      return (
        <div className="gqp-mod-list">
          <div className="gqp-segmented" role="group" aria-label={t('modDockWorktreeAria')}>
            {(['feat/v4', 'main'] as const).map((branch) => (
              <button
                key={branch}
                aria-pressed={worktree === branch}
                className="gqp-segmented__btn"
                onClick={() => setWorktree(branch)}
                type="button"
              >
                {branch}
              </button>
            ))}
          </div>
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">{worktree === 'feat/v4' ? 'App.tsx · +42 -8' : 'README.md · +4 -1'}</span>
            <span className="gqp-meta-chip gqp-meta-chip--accent">{worktree === 'feat/v4' ? t('modDockUpCommits') : t('modDockSynced')}</span>
          </div>
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">{worktree === 'feat/v4' ? 'modRuntime.ts · +14 -3' : t('modDockNoChanges')}</span>
            <span className="gqp-meta-chip">{t('modDockActiveWorktree')}</span>
          </div>
        </div>
      );

    case 'swarm-mini-tree':
      return (
        <div className="gqp-mod-list">
          <div className="gqp-mod-row">
            <div className="gqp-mod-row__copy">
              <span className="gqp-mod-row__title">{t('modDockMainOrchestrator')}</span>
              <span className="gqp-mod-row__sub">{t('modDockCoordinatedSubagents')}</span>
            </div>
            <span className="gqp-meta-chip gqp-meta-chip--accent">{t('modDockActiveChip')}</span>
          </div>
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">{t('modDockWorkerUi')}</span>
            <span className="gqp-meta-chip gqp-meta-chip--accent">{t('modDockInProgress')}</span>
          </div>
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">{t('modDockVerifier')}</span>
            <span className="gqp-meta-chip">{t('modDockWaiting')}</span>
          </div>
        </div>
      );

    case 'quality-gate-pulse':
      return (
        <div className="gqp-mod-list">
          <div className="gqp-mod-row">
            <div className="gqp-mod-row__copy">
              <span className="gqp-mod-row__title">{t('modDockQualityChecks')}</span>
              <span className="gqp-mod-row__sub">{t('modDockVitestPassed')}</span>
            </div>
            <button
              className="gqp-mini-btn gqp-mini-btn--accent"
              onClick={() => setGateVerified((prev) => !prev)}
              type="button"
            >
              {gateVerified ? t('modDockVerified') : 'PASS'}
            </button>
          </div>
        </div>
      );

    case 'context-cost-meter':
      return (
        <div className="gqp-mod-list">
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">{t('modDockContextWindow')}</span>
            <span className="gqp-meta-chip gqp-meta-chip--accent">64% · 128k / 200k</span>
          </div>
          <div className="gqp-meter-track">
            <span className="gqp-meter-fill gqp-meter-fill--warn" style={{ '--gqp-pct': '64%' } as React.CSSProperties} />
          </div>
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__sub">{t('modDockContextBreakdown')}</span>
            <span className="gqp-meta-chip">{t('modDockCompactReady')}</span>
          </div>
        </div>
      );

    case 'local-ports-watcher':
      return (
        <div className="gqp-mod-list">
          {[
            { port: ':5173', label: 'Vite Dev Server' },
            { port: ':3000', label: 'API Local' },
          ].map((srv) => (
            <div key={srv.port} className="gqp-mod-row">
              <div className="gqp-mod-row__copy">
                <span className="gqp-mod-row__title">{`${srv.port} · ${srv.label}`}</span>
                <span className="gqp-mod-row__sub">{copiedPort === srv.port ? t('modDockUrlCopied') : t('modDockListeningLocalhost')}</span>
              </div>
              <button className="gqp-mini-btn" onClick={() => setCopiedPort(srv.port)} type="button">
                <Copy size={11} /> {copiedPort === srv.port ? t('modDockCopied') : t('modDockCopy')}
              </button>
            </div>
          ))}
        </div>
      );

    case 'focus-timer': {
      const timerModeLabel = timerMode === 'focus' ? t('modDockTimerFocus') : t('modDockTimerBreak');
      return (
        <div className="gqp-mod-list">
          <div className="gqp-timer-display">
            <div>
              <div className="gqp-timer-clock">{timerMode === 'focus' ? '25:00' : '05:00'}</div>
              <div className="gqp-mod-row__sub">
                {t(timerRunning ? 'modDockTimerRunning' : 'modDockTimerPaused', { mode: timerModeLabel })}
              </div>
            </div>
            <div className="gqp-mod-row__actions">
              <button className="gqp-mini-btn gqp-mini-btn--accent" onClick={() => setTimerRunning((v) => !v)} type="button">
                {timerRunning ? <Pause size={11} /> : <Play size={11} />}
                <span>{timerRunning ? t('modDockTimerPauseBtn') : t('modDockTimerStartBtn')}</span>
              </button>
              <button className="gqp-mini-btn" onClick={() => setTimerMode((m) => (m === 'focus' ? 'break' : 'focus'))} type="button">
                {timerMode === 'focus' ? t('modDockTimerBreak') : t('modDockTimerFocus')}
              </button>
            </div>
          </div>
        </div>
      );
    }

    case 'scratchpad':
      return (
        <div className="gqp-mod-list">
          {pins.map((pin) => {
            const pinLabel = pin.id === 'pin1' ? t('modDockPin1') : 'odd/tasks/gallery-quick-preview.md';
            return (
              <div key={pin.id} className="gqp-mod-row">
                <span className="gqp-mod-row__title">{pin.done ? `✓ ${pinLabel}` : pinLabel}</span>
                <button
                  className="gqp-mini-btn"
                  onClick={() => setPins((prev) => prev.map((p) => (p.id === pin.id ? { ...p, done: !p.done } : p)))}
                  type="button"
                >
                  {pin.done ? t('modDockReopenBtn') : t('modDockMarkBtn')}
                </button>
              </div>
            );
          })}
        </div>
      );

    case 'odd-tracker':
      return (
        <div className="gqp-mod-list">
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">{t('modDockOddProgress')}</span>
            <span className="gqp-meta-chip gqp-meta-chip--accent">{t('modDockOddTasks')}</span>
          </div>
          <div className="gqp-meter-track">
            <span className="gqp-meter-fill gqp-meter-fill--ok" style={{ '--gqp-pct': '70%' } as React.CSSProperties} />
          </div>
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">{t('modDockOddSpec')}</span>
            <span className="gqp-meta-chip gqp-meta-chip--accent">{t('modDockInProgress')}</span>
          </div>
        </div>
      );

    case 'project-roadmap':
      return (
        <div className="gqp-mod-list">
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">Context Engine & QA</span>
            <span className="gqp-meta-chip gqp-meta-chip--accent">{t('modDockRoadmapFocus')}</span>
          </div>
          <div className="gqp-meter-track">
            <span className="gqp-meter-fill gqp-meter-fill--ok" style={{ '--gqp-pct': '86%' } as React.CSSProperties} />
          </div>
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">{t('modDockRoadmapMemory')}</span>
            <span className="gqp-meta-chip">{t('modDockSynced')}</span>
          </div>
        </div>
      );

    case 'quotas':
      return (
        <div className="gqp-mod-list">
          <div className="gqp-segmented" role="group" aria-label={t('modDockQuotaStyleAria')}>
            <button aria-pressed={quotaView === 'bars'} className="gqp-segmented__btn" onClick={() => setQuotaView('bars')} type="button">
              {t('modDockQuotaBars')}
            </button>
            <button aria-pressed={quotaView === 'compact'} className="gqp-segmented__btn" onClick={() => setQuotaView('compact')} type="button">
              {t('modDockQuotaCompact')}
            </button>
          </div>
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">{t('modDockSession5h')}</span>
            <span className="gqp-meta-chip gqp-meta-chip--accent">{t('modDockSessionAvail')}</span>
          </div>
          {quotaView === 'bars' && (
            <div className="gqp-meter-track">
              <span className="gqp-meter-fill gqp-meter-fill--ok" style={{ '--gqp-pct': '78%' } as React.CSSProperties} />
            </div>
          )}
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">{t('modDockWeeklyQuota')}</span>
            <span className="gqp-meta-chip">{t('modDockWeeklyReset')}</span>
          </div>
        </div>
      );

    case 'skills':
      return (
        <div className="gqp-mod-list">
          <div className="gqp-chips-wrap">
            {['/review', '/plan', '/verify', 'ODD Sync', 'Diff Review'].map((sk) => (
              <button
                key={sk}
                aria-pressed={selectedSkill === sk}
                className="gqp-skill-chip"
                onClick={() => setSelectedSkill(sk)}
                type="button"
              >
                <Sparkles size={11} />
                <span>{sk}</span>
              </button>
            ))}
          </div>
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">{t('modDockSelectedMacro', { skill: selectedSkill })}</span>
            <span className="gqp-meta-chip gqp-meta-chip--accent">{t('modDockReadyToInsert')}</span>
          </div>
        </div>
      );

    case 'kite-verse':
      return (
        <div className="gqp-mod-list">
          <svg aria-label={t('modDockObservatoryAria')} className="gqp-diorama-svg" viewBox="0 0 320 110">
            <line className="gqp-diorama-link" x1="70" x2="160" y1="68" y2="34" />
            <line className="gqp-diorama-link" x1="160" x2="250" y1="34" y2="68" />
            <g className="gqp-diorama-pod" onClick={() => setSelectedPod('telemetry')}>
              <circle className="gqp-diorama-pod--ok" cx="70" cy="68" r="18" />
              <text className="gqp-diorama-label" x="70" y="72">{t('modDockPodTelemetry')}</text>
            </g>
            <g className="gqp-diorama-pod" onClick={() => setSelectedPod('orchestrator')}>
              <circle className="gqp-diorama-pod--accent" cx="160" cy="34" r="22" />
              <text className="gqp-diorama-label" x="160" y="38">{t('modDockPodOrchestrator')}</text>
            </g>
            <g className="gqp-diorama-pod" onClick={() => setSelectedPod('sandbox')}>
              <circle className="gqp-diorama-pod--warn" cx="250" cy="68" r="18" />
              <text className="gqp-diorama-label" x="250" y="72">Sandbox</text>
            </g>
          </svg>
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">{t('modDockSelectedPod', { pod: selectedPod })}</span>
            <span className="gqp-meta-chip gqp-meta-chip--accent">{t('modDockLivePods')}</span>
          </div>
        </div>
      );

    case 'scripts-runner':
      return (
        <div className="gqp-mod-list">
          {[
            { name: 'verify:gate', cmd: 'npm run verify:gate', runner: 'npm' },
            { name: 'test', cmd: 'cargo test --bin kite-code', runner: 'cargo' },
          ].map((sc) => (
            <div key={sc.name} className="gqp-mod-row">
              <div className="gqp-mod-row__copy">
                <span className="gqp-mod-row__title">{sc.name}</span>
                <span className="gqp-mod-row__sub">{`${sc.runner} · ${sc.cmd}`}</span>
              </div>
              <button className="gqp-mini-btn gqp-mini-btn--accent" type="button">
                <Play size={11} /> {t('modDockRunBtn')}
              </button>
            </div>
          ))}
        </div>
      );

    case 'git-timeline':
      return (
        <div className="gqp-mod-list">
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">feat/agents-platform-v4 · ↑2 ↓0</span>
            <span className="gqp-meta-chip gqp-meta-chip--accent">2 worktrees</span>
          </div>
          <div className="gqp-mod-row">
            <div className="gqp-mod-row__copy">
              <span className="gqp-mod-row__title">61b49f0 · fix(acp): harden places isolation</span>
              <span className="gqp-mod-row__sub">{t('modDockAgo12m')}</span>
            </div>
            <span className="gqp-meta-chip">{t('modDockAnalyzeChip')}</span>
          </div>
        </div>
      );

    case 'prompt-deck':
      return (
        <div className="gqp-mod-list">
          <div className="gqp-mod-row">
            <div className="gqp-mod-row__copy">
              <span className="gqp-mod-row__title">{t('modDockAuditDiff')}</span>
              <span className="gqp-mod-row__sub">{t('modDockBranchVars')}</span>
            </div>
            <span className="gqp-meta-chip gqp-meta-chip--accent">{t('modDockInsertChip')}</span>
          </div>
          <div className="gqp-mod-row">
            <div className="gqp-mod-row__copy">
              <span className="gqp-mod-row__title">{t('modDockRunTestsFix')}</span>
              <span className="gqp-mod-row__sub">{t('modDockTestPreset')}</span>
            </div>
            <span className="gqp-meta-chip">{t('modDockInsertChip')}</span>
          </div>
        </div>
      );

    case 'agent-trail':
      return (
        <div className="gqp-mod-list">
          <div className="gqp-mod-row">
            <div className="gqp-mod-row__copy">
              <span className="gqp-mod-row__title">{t('modDockTrailEditing')}</span>
              <span className="gqp-mod-row__sub">{t('modDockTrailInProgress')}</span>
            </div>
            <span className="gqp-meta-chip gqp-meta-chip--accent">{t('modDockActiveChip')}</span>
          </div>
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">{t('modDockTrailTouched')}</span>
            <span className="gqp-meta-chip">{t('modDockOpenChip')}</span>
          </div>
        </div>
      );

    case 'session-radar':
      return (
        <div className="gqp-mod-list">
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">{t('modDockContextPressure')}</span>
            <span className="gqp-meta-chip gqp-meta-chip--accent">/compact</span>
          </div>
          <div className="gqp-meter-track">
            <span className="gqp-meter-fill gqp-meter-fill--ok" style={{ '--gqp-pct': '42%' } as React.CSSProperties} />
          </div>
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">Claude 78% · Antigravity 91%</span>
            <span className="gqp-meta-chip">{t('modDockQuotasOk')}</span>
          </div>
        </div>
      );

    default:
      return (
        <div className="gqp-mod-list">
          <div className="gqp-mod-row">
            <div className="gqp-mod-row__copy">
              <span className="gqp-mod-row__title">{item.name}</span>
              <span className="gqp-mod-row__sub">{resolvePreviewRuntimeLabel(item.runtimeKind, item.id, t)}</span>
            </div>
            <span className="gqp-meta-chip gqp-meta-chip--accent">
              {item.runtimeKind === 'declarative' ? t('liveWidgetsLabel') : t('isolatedCspLabel')}
            </span>
          </div>
          {(item.widgets ?? []).slice(0, 3).map((w) => (
            <div key={w.id} className="gqp-mod-row">
              <span className="gqp-mod-row__title">{w.label}</span>
              <span className="gqp-meta-chip">{w.kind}</span>
            </div>
          ))}
        </div>
      );
  }
};

type ModPreviewViewMode = 'image' | 'interactive';
type ModPreviewFrameMode = 'spotlight' | 'context';

export interface GalleryModPreviewStageProps {
  item: ModQuickPreviewItem;
}

export const GalleryModPreviewStage: React.FC<GalleryModPreviewStageProps> = ({ item }) => {
  const { locale, t } = useMessages(settingsCustomizationMessages);
  const regions = useMemo(
    () => resolvePreviewRegions(item.allowedRegions, item.allowedSlots, item.defaultRegion),
    [item.allowedRegions, item.allowedSlots, item.defaultRegion]
  );
  const initialRegion: PreviewRegionKey = regions.includes(item.defaultRegion as PreviewRegionKey)
    ? (item.defaultRegion as PreviewRegionKey)
    : regions[0];
  const [selectedRegion, setSelectedRegion] = useState<PreviewRegionKey>(initialRegion);
  const [userViewMode, setUserViewMode] = useState<ModPreviewViewMode | null>(null);
  const [frameMode, setFrameMode] = useState<ModPreviewFrameMode>('spotlight');
  const [isZoomed, setIsZoomed] = useState(false);
  const [failedDataUrl, setFailedDataUrl] = useState<string | null>(null);

  useEffect(() => {
    setSelectedRegion(initialRegion);
    setUserViewMode(null);
    setFrameMode('spotlight');
    setIsZoomed(false);
    setFailedDataUrl(null);
  }, [item.id, initialRegion]);

  const previewImages = item.previewImages ?? item.catalogEntry?.previewImages ?? null;
  const previewImageUrl = item.previewImageUrl ?? item.catalogEntry?.previewImageUrl ?? null;
  const previewImageSha256 =
    item.previewImageSha256 ?? item.catalogEntry?.previewImageSha256 ?? null;
  const hasContextPreview = Boolean(
    typeof previewImages?.context === 'string' && previewImages.context.trim().length > 0
  );
  const activeVariant: GalleryPreviewVariant =
    frameMode === 'context' && hasContextPreview ? 'context' : selectedRegion;
  const previewUrl = pickGalleryPreviewUrl({
    kind: 'mod',
    variant: activeVariant,
    previewImages,
    previewImageUrl,
  });
  const expectedSha256 = resolveExpectedPreviewSha256({
    variant: activeVariant,
    resolvedUrl: previewUrl,
    previewImageUrl,
    previewImageSha256,
  });

  const preview = useGalleryPreviewImage({
    kind: 'mod',
    id: item.id,
    variant: activeVariant,
    previewUrl,
    expectedSha256,
    eager: true,
  });

  const displayDataUrl =
    preview.dataUrl && preview.dataUrl !== failedDataUrl ? preview.dataUrl : null;
  const hasRealImage = displayDataUrl !== null;
  const effectiveView: ModPreviewViewMode =
    userViewMode === 'interactive' ? 'interactive' : hasRealImage ? 'image' : 'interactive';

  const handleSelectRegion = (nextRegion: PreviewRegionKey) => {
    setSelectedRegion(nextRegion);
    setFrameMode('spotlight');
    setIsZoomed(false);
    setFailedDataUrl(null);
  };

  const handleSelectViewMode = (nextView: ModPreviewViewMode) => {
    setUserViewMode(nextView);
    setIsZoomed(false);
  };

  const handleSelectFrameMode = (nextFrame: ModPreviewFrameMode) => {
    setFrameMode(nextFrame);
    setIsZoomed(false);
    setFailedDataUrl(null);
  };

  const summary = getCuratedSummary(item.id, locale) ?? {
    sidebarLine: `${item.name} · ${resolvePreviewRuntimeLabel(item.runtimeKind, item.id, t)}`,
    sidebarPill: item.runtimeKind === 'declarative' ? 'OK' : t('isolatedLabel'),
    statusText: `${item.name} · ${resolvePreviewRuntimeLabel(item.runtimeKind, item.id, t)}`,
  };
  const showPreviewViews = useMemo(() => buildShowPreviewViews(t), [t]);

  return (
    <div className="gqp-stage" data-testid="gallery-mod-preview-stage">
      <div className="gqp-stage__bar">
        <div aria-label={t('modPreviewTypeAria')} className="gqp-segmented" role="group">
          <button
            aria-pressed={effectiveView === 'image'}
            className="gqp-segmented__btn"
            data-testid="mod-preview-view-image"
            disabled={!hasRealImage}
            onClick={() => handleSelectViewMode('image')}
            title={hasRealImage ? t('modRealAvailableTitle') : t('modRealUnavailableTitle')}
            type="button"
          >
            <ImageIcon aria-hidden="true" size={12} />
            <span>{t('realCaptureBtn')}</span>
          </button>
          <button
            aria-pressed={effectiveView === 'interactive'}
            className="gqp-segmented__btn"
            data-testid="mod-preview-view-interactive"
            onClick={() => handleSelectViewMode('interactive')}
            type="button"
          >
            <SlidersHorizontal aria-hidden="true" size={12} />
            <span>{t('interactiveViewBtn')}</span>
          </button>
        </div>

        <div aria-label={t('modPreviewRegionsAria', { name: item.name })} className="gqp-segmented" role="tablist">
          {regions.map((region) => (
            <button
              key={region}
              aria-selected={selectedRegion === region}
              className="gqp-segmented__btn"
              data-testid={`gallery-mod-region-${region}`}
              onClick={() => handleSelectRegion(region)}
              role="tab"
              type="button"
            >
              {t(REGION_KEYS[region])}
            </button>
          ))}
        </div>
      </div>

      {effectiveView === 'image' && displayDataUrl ? (
        <>
          <div
            className="gqp-real-frame gqp-real-frame--mod"
            data-preview-region={selectedRegion}
            data-testid="mod-real-preview-frame"
            data-zoomed={isZoomed ? 'true' : 'false'}
          >
            <div className="gqp-real-frame__head">
              <div className="gqp-real-frame__head-left">
                <span className="gqp-real-frame__title">
                  {`${t(REGION_KEYS[selectedRegion])} · ${item.name}`}
                </span>
                <span className="gqp-meta-chip gqp-meta-chip--accent">
                  {resolvePreviewRuntimeLabel(item.runtimeKind, item.id, t)}
                </span>
              </div>

              <div className="gqp-real-frame__head-right">
                {hasContextPreview && (
                  <div
                    aria-label={t('modFrameModeAria')}
                    className="gqp-frame-toggle"
                    role="group"
                  >
                    <button
                      aria-pressed={frameMode === 'spotlight'}
                      className="gqp-frame-toggle__btn"
                      data-testid="mod-preview-frame-spotlight"
                      onClick={() => handleSelectFrameMode('spotlight')}
                      type="button"
                    >
                      {t('frameSpotlightBtn')}
                    </button>
                    <button
                      aria-pressed={frameMode === 'context'}
                      className="gqp-frame-toggle__btn"
                      data-testid="mod-preview-frame-context"
                      onClick={() => handleSelectFrameMode('context')}
                      type="button"
                    >
                      {t('frameContextBtn')}
                    </button>
                  </div>
                )}
                <button
                  aria-label={isZoomed ? t('zoomResetAria') : t('zoomInAria')}
                  aria-pressed={isZoomed}
                  className="gqp-zoom-btn"
                  data-testid="mod-preview-zoom-toggle"
                  onClick={() => setIsZoomed((z) => !z)}
                  type="button"
                >
                  {isZoomed ? <ZoomOut aria-hidden="true" size={13} /> : <ZoomIn aria-hidden="true" size={13} />}
                  <span>{isZoomed ? '1.5×' : '1×'}</span>
                </button>
              </div>
            </div>

            <div
              className={`gqp-real-frame__viewport${isZoomed ? ' gqp-real-frame__viewport--zoomed' : ''}`}
            >
              <img
                alt={t('realModRegionAlt', { name: item.name, region: t(REGION_KEYS[selectedRegion]) })}
                className={`gqp-real-frame__img${isZoomed ? ' gqp-real-frame__img--zoomed' : ''}`}
                data-preview-frame-mode={frameMode}
                data-preview-region={selectedRegion}
                data-preview-variant={activeVariant}
                data-testid="mod-real-preview-img"
                decoding="async"
                onClick={() => setIsZoomed((z) => !z)}
                onError={() => setFailedDataUrl(displayDataUrl)}
                src={displayDataUrl}
              />
            </div>
          </div>
        </>
      ) : (
        <div className="gqp-mod-grid">
        <div className="gqp-mod-canvas" data-preview-region={selectedRegion}>
          {selectedRegion === 'right-dock' && (
            <div className="gqp-chrome-frame">
              <div className="gqp-chrome-frame__head">
                <span className="gqp-chrome-frame__head-left">
                  <span>{`${t('slotRightDock')} · ${item.name}`}</span>
                </span>
                <span className="gqp-meta-chip gqp-meta-chip--accent">
                  {resolvePreviewRuntimeLabel(item.runtimeKind, item.id, t)}
                </span>
              </div>
              <div className="gqp-chrome-frame__body">
                <ModDockBody item={item} />
              </div>
            </div>
          )}

          {selectedRegion === 'sidebar' && (
            <div className="gqp-sidebar-shell">
              <div className="gqp-sidebar-col">
                <span className="gqp-ghost-bar" />
                <span className="gqp-ghost-bar gqp-ghost-bar--short" />
                {item.id === 'show' ? (
                  <ShowSidebarWidget effectiveMode="chat" prefetchedViews={showPreviewViews} region="sidebar" />
                ) : (
                  <div className="gqp-mod-row">
                    <span className="gqp-mod-row__title">{summary.sidebarLine}</span>
                    <span className="gqp-meta-chip gqp-meta-chip--accent">{summary.sidebarPill}</span>
                  </div>
                )}
                <span className="gqp-ghost-bar" />
              </div>
              <div aria-hidden="true" className="gqp-sidebar-ghost-area">
                <span className="gqp-ghost-bar" />
                <span className="gqp-ghost-bar gqp-ghost-bar--short" />
                <span className="gqp-ghost-bar" />
              </div>
            </div>
          )}

          {selectedRegion === 'composer' && (
            <div className="gqp-statusbar-shell">
              <div aria-hidden="true" className="gqp-statusbar-canvas">
                <span className="gqp-ghost-bar" />
                <span className="gqp-ghost-bar gqp-ghost-bar--short" />
              </div>
              <div className="gqp-statusbar-bar">
                <div className="gqp-statusbar-group">
                  <span className="gqp-meta-chip gqp-meta-chip--accent">
                    {`${t('slotCompactComposer')} · ${item.name}`}
                  </span>
                  <span className="gqp-meta-chip">{summary.sidebarPill}</span>
                </div>
                <span className="gqp-meta-chip">{t('sendKeyLabel')}</span>
              </div>
            </div>
          )}

          {selectedRegion === 'status-bar' && (
            <div className="gqp-statusbar-shell">
              <div aria-hidden="true" className="gqp-statusbar-canvas">
                <span className="gqp-ghost-bar" />
                <span className="gqp-ghost-bar gqp-ghost-bar--short" />
              </div>
              <div className="gqp-statusbar-bar">
                <div className="gqp-statusbar-group">
                  {item.id === 'show' ? (
                    <ShowSidebarWidget effectiveMode="chat" prefetchedViews={showPreviewViews} region="status-bar" />
                  ) : (
                    <span className="gqp-meta-chip gqp-meta-chip--accent">{summary.statusText}</span>
                  )}
                  <span className="gqp-meta-chip">feat/agents-platform-v4</span>
                </div>
                <span className="gqp-meta-chip">Kite Code</span>
              </div>
            </div>
          )}
        </div>

        <aside className="gqp-detail-card">
          <div className="gqp-detail-section">
            <span className="gqp-detail-label">{t('descriptionLabel')}</span>
            <p className="gqp-detail-text">{item.description}</p>
          </div>

          <div className="gqp-detail-section">
            <span className="gqp-detail-label">{t('regionsSlotsLabel')}</span>
            <div className="gqp-chip-list">
              {item.allowedSlots.map((slot) => (
                <span key={slot} className="gqp-meta-chip">
                  {getSlotLabel(slot, locale)}
                </span>
              ))}
            </div>
          </div>

          {item.dataSlices.length > 0 && (
            <div className="gqp-detail-section">
              <span className="gqp-detail-label">{t('dataSourcesLabel')}</span>
              <div className="gqp-chip-list">
                {item.dataSlices.map((src) => (
                  <span key={src} className="gqp-meta-chip">
                    {getSourceLabel(src, locale)}
                  </span>
                ))}
              </div>
            </div>
          )}

          <div className="gqp-detail-section">
            <span className="gqp-detail-label">{t('runtimeSizeLabel')}</span>
            <div className="gqp-chip-list">
              <span className="gqp-meta-chip gqp-meta-chip--accent">
                {resolvePreviewRuntimeLabel(item.runtimeKind, item.id, t)}
              </span>
              <span className="gqp-meta-chip">{getModCategoryLabel(item.category, locale)}</span>
              <span className="gqp-meta-chip">{item.sizeLabel}</span>
            </div>
          </div>
        </aside>
        </div>
      )}
    </div>
  );
};
