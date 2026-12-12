import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { FileText, Map as MapIcon, Play, RefreshCw, Sparkles } from 'lucide-react';
import { draftCampaignFromRoadmap } from '../../../lib/ipc/agentCampaigns';
import type { RoadmapLinkedOddDto, RoadmapModuleDto } from '../../../lib/ipc/projectRoadmap';
import {
  PROJECT_ROADMAP_SELECT_TAB_EVENT,
  buildModuleContinuePrompt,
  consumePendingProjectRoadmapTab,
  dispatchRoadmapPrompt,
  sortRoadmapModules,
  useProjectRoadmapData,
} from '../../../lib/panels/projectRoadmapData';
import { Icon } from '../../ui/Icon';
import { PanelCard, PanelHeader, PanelShell, PanelToolbar } from '../../ui/PanelPrimitives';
import { ProjectMemoryTab } from './ProjectMemoryTab';
import { useMessages } from '../../../lib/i18n';
import {
  browserMarketplacePanelsMessages,
  type BrowserMarketplacePanelsMessageKey,
} from '../../../lib/i18n/messages/browserMarketplacePanels';
import './project-roadmap-panel.css';

export type ProjectRoadmapTabId = 'roadmap' | 'memory';

export interface ProjectRoadmapPanelProps {
  workspaceId?: string | null;
  onOpenFile?: (relativePath: string) => void;
  onInsertPrompt?: (promptText: string) => void;
  initialTab?: ProjectRoadmapTabId;
}

const TABS: ReadonlyArray<{
  id: ProjectRoadmapTabId;
  labelKey: BrowserMarketplacePanelsMessageKey;
}> = [
  { id: 'roadmap', labelKey: 'prmTabRoadmap' },
  { id: 'memory', labelKey: 'prmTabMemory' },
];

const MODULE_STATUS_LABEL_KEYS: Record<string, BrowserMarketplacePanelsMessageKey> = {
  active: 'prmStatusActive',
  'in-progress': 'prmStatusActive',
  planned: 'prmStatusPlanned',
  completed: 'prmStatusCompleted',
  parked: 'prmStatusParked',
};

const FEEDBACK_MS = 1800;

export const ProjectRoadmapPanel: React.FC<ProjectRoadmapPanelProps> = ({
  workspaceId,
  onOpenFile,
  onInsertPrompt,
  initialTab = 'roadmap',
}) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  const { snapshot, resolvedCwd, loading, error, refresh } = useProjectRoadmapData(workspaceId);
  const [activeTab, setActiveTab] = useState<ProjectRoadmapTabId>(
    () => consumePendingProjectRoadmapTab() ?? initialTab
  );
  const [expandedModules, setExpandedModules] = useState<Record<string, boolean>>({});
  const [feedback, setFeedback] = useState<{ key: string; kind: 'inserted' | 'copied' | 'campaign' } | null>(null);
  const [draftingSlug, setDraftingSlug] = useState<string | null>(null);
  const [campaignError, setCampaignError] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tabIdPrefix = useId();

  useEffect(() => () => { if (timerRef.current !== null) clearTimeout(timerRef.current); }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onSelectTab = (event: Event) => {
      const next = (event as CustomEvent<{ tab?: ProjectRoadmapTabId } | undefined>).detail?.tab;
      if (next === 'roadmap' || next === 'memory') {
        consumePendingProjectRoadmapTab();
        setActiveTab(next);
      }
    };
    window.addEventListener(PROJECT_ROADMAP_SELECT_TAB_EVENT, onSelectTab);
    return () => window.removeEventListener(PROJECT_ROADMAP_SELECT_TAB_EVENT, onSelectTab);
  }, []);

  const sortedModules = useMemo(() => sortRoadmapModules(snapshot.modules), [snapshot.modules]);

  const handleToggleModule = useCallback((slug: string, currentExpanded: boolean) => {
    setExpandedModules((prev) => ({ ...prev, [slug]: !currentExpanded }));
  }, []);

  const handleFocusModule = useCallback((slug: string) => {
    setActiveTab('roadmap');
    setExpandedModules((prev) => ({ ...prev, [slug]: true }));
    if (typeof window !== 'undefined') {
      const schedule = typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame.bind(window)
        : (cb: FrameRequestCallback) => setTimeout(cb, 0);
      schedule(() => {
        const card = document.querySelector(`[data-testid="roadmap-module-card-${slug}"]`);
        if (card && typeof card.scrollIntoView === 'function') {
          card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
      });
    }
  }, []);

  const handleOpenFile = useCallback((relativePath: string) => {
    if (onOpenFile) {
      onOpenFile(relativePath);
      return;
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('kite:open-file', { detail: { path: relativePath } }));
    }
  }, [onOpenFile]);

  const handleContinue = useCallback((mod: RoadmapModuleDto, odd?: RoadmapLinkedOddDto) => {
    const promptText = buildModuleContinuePrompt(mod, odd);
    const nextKind = dispatchRoadmapPrompt(
      promptText,
      { moduleSlug: mod.slug, specPath: odd?.relativePath },
      onInsertPrompt
    );
    const nextKey = odd ? `${mod.slug}:${odd.slug}` : mod.slug;
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    setFeedback({ key: nextKey, kind: nextKind });
    timerRef.current = setTimeout(() => {
      setFeedback((curr) => (curr?.key === nextKey ? null : curr));
      timerRef.current = null;
    }, FEEDBACK_MS);
  }, [onInsertPrompt]);

  const handleCreateCampaign = useCallback(async (mod: RoadmapModuleDto) => {
    if (draftingSlug) return;
    setDraftingSlug(mod.slug);
    setCampaignError(null);
    try {
      const res = await draftCampaignFromRoadmap({
        workspaceId: workspaceId ?? null,
        moduleSlug: mod.slug,
        requestApproval: false,
      });
      const nextKey = `campaign:${mod.slug}`;
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      setFeedback({ key: nextKey, kind: 'campaign' });
      timerRef.current = setTimeout(() => {
        setFeedback((curr) => (curr?.key === nextKey ? null : curr));
        timerRef.current = null;
      }, FEEDBACK_MS);
      if (typeof window !== 'undefined' && res?.campaign?.id) {
        window.dispatchEvent(
          new CustomEvent('kite:open-campaigns', { detail: { campaignId: res.campaign.id } })
        );
      }
    } catch {
      setCampaignError(t('prmCampaignDraftError'));
    } finally {
      setDraftingSlug(null);
    }
  }, [draftingSlug, t, workspaceId]);

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      setActiveTab(TABS[(idx + 1) % TABS.length].id);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      setActiveTab(TABS[(idx - 1 + TABS.length) % TABS.length].id);
    }
  };

  const wipOverLimit = snapshot.activeFocus.length > snapshot.wipLimit;

  const renderContinueButton = (rowKey: string, onClick: () => void) => {
    const activeFeedback = feedback?.key === rowKey ? feedback.kind : null;
    const copiedTitle =
      activeFeedback === 'copied'
        ? t('oddCopiedNoChatTitle')
        : undefined;
    return (
      <button
        type="button"
        className={`prm-action-btn prm-action-btn--pill ${activeFeedback ? 'prm-action-btn--done' : ''}`}
        aria-label={copiedTitle}
        title={copiedTitle}
        onClick={onClick}
      >
        {activeFeedback ? <Icon name="check" size="xs" /> : <Icon icon={Play} size="xs" />}
        <span>
          {activeFeedback === 'inserted'
            ? t('commonInserted')
            : activeFeedback === 'copied'
              ? t('commonCopied')
              : t('commonContinue')}
        </span>
      </button>
    );
  };

  return (
    <PanelShell
      surface="nested"
      padded
      className="prm-panel"
      data-testid="project-roadmap-panel"
      data-workspace-id={workspaceId ?? undefined}
    >
      <PanelHeader
        compact
        className="prm-panel__header"
        icon={<span className="prm-panel__brand-icon" aria-hidden="true"><Icon icon={MapIcon} size="sm" /></span>}
        title={t('prmTitle')}
        subtitle={
          loading
            ? t('prmAnalyzing')
            : t('prmSubtitleStats', {
                completed: snapshot.completedModules,
                total: snapshot.totalModules,
                open: snapshot.openOddCount,
              })
        }
        actions={
          <button type="button" className="prm-panel__icon-btn" onClick={() => void refresh()} disabled={loading} aria-label={t('prmRefreshAria')} title={t('prmRefreshAria')} data-testid="project-roadmap-refresh-btn">
            <Icon icon={RefreshCw} size="xs" className={loading ? 'prm-spin' : undefined} />
          </button>
        }
      />

      <PanelToolbar align="between" size="sm" wrap={false} className="prm-panel__toolbar">
        <div className="prm-panel__tabs" role="tablist" aria-label={t('prmViewsAria')}>
          {TABS.map((tab, idx) => {
            const selected = activeTab === tab.id;
            const badgeValue = tab.id === 'roadmap' ? snapshot.totalModules : snapshot.memoryStats.activeCount;
            const memoryNeedsSync = tab.id === 'memory' && snapshot.totalOddCount > 0 && snapshot.memoryStats.oddCount === 0;
            const badgeText = memoryNeedsSync ? (badgeValue > 0 ? `${badgeValue} · !` : t('prmMemoryUnsyncedBadge')) : badgeValue;
            return (
              <button
                key={tab.id}
                id={`${tabIdPrefix}-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`${tabIdPrefix}-panel-${tab.id}`}
                tabIndex={selected ? 0 : -1}
                className="prm-panel__tab"
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
              >
                <span>{t(tab.labelKey)}</span>
                <span className={`prm-panel__tab-badge ${memoryNeedsSync ? 'prm-panel__tab-badge--warn' : ''}`} title={memoryNeedsSync ? t('prmMemoryUnsyncedTitle') : undefined}>
                  {badgeText}
                </span>
              </button>
            );
          })}
        </div>
      </PanelToolbar>

      <div
        className="prm-panel__body"
        role="tabpanel"
        id={`${tabIdPrefix}-panel-${activeTab}`}
        aria-labelledby={`${tabIdPrefix}-tab-${activeTab}`}
      >
        {activeTab === 'memory' ? (
          <ProjectMemoryTab
            cwd={resolvedCwd ?? (snapshot.workspacePath.trim() ? snapshot.workspacePath : null)}
            memoryStats={snapshot.memoryStats}
            onSynced={() => void refresh()}
            onOpenFile={handleOpenFile}
          />
        ) : (
          <>
            <section className="prm-summary" data-testid="project-roadmap-summary" aria-label={t('prmSummaryAria')}>
              <div className="prm-summary__grid">
                <div className="prm-summary__stat">
                  <span className="prm-summary__label">{t('prmWipFocus')}</span>
                  <span className={`prm-summary__value ${wipOverLimit ? 'prm-summary__value--warn' : 'prm-summary__value--accent'}`}>
                    {snapshot.activeFocus.length}/{snapshot.wipLimit}
                  </span>
                </div>
                <div className="prm-summary__stat">
                  <span className="prm-summary__label">{t('prmModulesLabel')}</span>
                  <span className="prm-summary__value prm-summary__value--ok">
                    {snapshot.completedModules}/{snapshot.totalModules}
                  </span>
                </div>
                <div className="prm-summary__stat">
                  <span className="prm-summary__label">{t('prmActiveOddsLabel')}</span>
                  <span className="prm-summary__value">{snapshot.openOddCount}</span>
                </div>
                <div className="prm-summary__stat">
                  <span className="prm-summary__label">{t('prmTasksLabel')}</span>
                  <span className="prm-summary__value">
                    {snapshot.openLinkedTasks}/{snapshot.totalLinkedTasks}
                  </span>
                </div>
              </div>

              {snapshot.activeFocus.length > 0 && (
                <div className="prm-focus-strip" data-testid="project-roadmap-focus-pills">
                  <span className="prm-focus-strip__label">{t('prmInFocusPrefix')}</span>
                  {snapshot.activeFocus.map((slug) => (
                    <button key={slug} type="button" className="prm-focus-pill" onClick={() => handleFocusModule(slug)}>
                      {slug}
                    </button>
                  ))}
                </div>
              )}
            </section>

            {(error || campaignError) && (
              <div className="prm-error" role="alert" data-testid="project-roadmap-error">
                <span>{error ?? campaignError}</span>
                {error && (
                  <button type="button" className="prm-action-btn" onClick={() => void refresh()} disabled={loading}>
                    {t('commonRetry')}
                  </button>
                )}
              </div>
            )}

            {loading && snapshot.modules.length === 0 && (
              <div aria-busy="true" data-testid="project-roadmap-loading"><div className="prm-skeleton" /></div>
            )}

            {!loading && sortedModules.length === 0 && (
              <div className="prm-empty" data-testid="project-roadmap-empty">
                <h3 className="prm-empty__title">{t('prmEmptyTitle')}</h3>
                <p className="prm-empty__desc">{t('prmEmptyDesc')}</p>
              </div>
            )}

            {sortedModules.map((mod) => {
              const isExpanded = expandedModules[mod.slug] ?? mod.inActiveFocus;
              const statusKey = mod.status.toLowerCase();
              const statusLabelKey = MODULE_STATUS_LABEL_KEYS[statusKey];
              const statusLabel = statusLabelKey ? t(statusLabelKey) : mod.status;
              const barStyle = { '--prm-progress-pct': `${mod.progressPct}%` } as React.CSSProperties;

              return (
                <PanelCard key={mod.slug} surface="elevated" padding="sm" className="prm-card" data-testid={`roadmap-module-card-${mod.slug}`}>
                  <div className="prm-card__header">
                    <div className="prm-card__title-wrap">
                      <h3 className="prm-card__title" title={mod.title}>{mod.title}</h3>
                      <div className="prm-card__badges">
                        <span className={`prm-pill prm-pill--${statusKey}`}>{statusLabel}</span>
                        <span className="prm-pill">{mod.priority}</span>
                        {mod.inActiveFocus && <span className="prm-pill prm-pill--active">{t('prmInFocusBadge')}</span>}
                      </div>
                    </div>
                    <span className="prm-ratio-badge">{mod.progressPct}%</span>
                  </div>

                  <div className="prm-progress-track" role="progressbar" aria-label={t('prmModuleProgressAria', { title: mod.title })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={mod.progressPct}>
                    <div className="prm-progress-fill" style={barStyle} />
                  </div>

                  <div className="prm-card__footer">
                    <span className="prm-card__meta">
                      {t('prmCardTasksSummary', {
                        done: mod.completedOddTasks,
                        total: mod.totalOddTasks,
                        open: mod.openOdds,
                        odds: mod.totalOdds,
                      })}
                      {mod.taskSummary.total > 0
                        ? t('prmCardTicketsSummary', {
                            open: mod.taskSummary.open,
                            inProgress: mod.taskSummary.inProgress,
                            done: mod.taskSummary.done,
                          })
                        : ''}
                    </span>
                    <div className="prm-odd-row__actions">
                      {statusKey !== 'completed' && (
                        <button
                          type="button"
                          className={`prm-action-btn prm-action-btn--pill ${feedback?.key === `campaign:${mod.slug}` ? 'prm-action-btn--done' : ''}`}
                          data-testid={`roadmap-create-campaign-${mod.slug}`}
                          disabled={draftingSlug === mod.slug}
                          onClick={() => void handleCreateCampaign(mod)}
                        >
                          {feedback?.key === `campaign:${mod.slug}` ? (
                            <Icon name="check" size="xs" />
                          ) : (
                            <Icon icon={Sparkles} size="xs" />
                          )}
                          <span>
                            {feedback?.key === `campaign:${mod.slug}`
                              ? t('prmCampaignDrafted')
                              : t('prmLaunchCampaign')}
                          </span>
                        </button>
                      )}
                      <button type="button" className="prm-action-btn" aria-expanded={isExpanded} onClick={() => handleToggleModule(mod.slug, isExpanded)}>
                        <Icon name={isExpanded ? 'chevron-down' : 'chevron-right'} size="xs" />
                        <span>{isExpanded ? t('prmHideDetail') : t('prmViewDetail')}</span>
                      </button>
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="prm-card__details">
                      {mod.definitionOfDone && (
                        <div className="prm-detail-block">
                          <span className="prm-detail-block__label">{t('prmDefinitionOfDone')}</span>
                          <span className="prm-detail-block__text">{mod.definitionOfDone.replace(/`/g, '')}</span>
                        </div>
                      )}
                      {mod.nextMilestone && (
                        <div className="prm-detail-block">
                          <span className="prm-detail-block__label">{t('prmNextMilestone')}</span>
                          <span className="prm-detail-block__text">{mod.nextMilestone.replace(/`/g, '')}</span>
                        </div>
                      )}
                      {mod.linkedOdds.length > 0 ? (
                        <div className="prm-odd-list" role="list" aria-label={t('prmModuleOddsAria', { title: mod.title })}>
                          {mod.linkedOdds.map((odd) => {
                            const key = `${mod.slug}:${odd.slug}`;
                            const cleanTitle = odd.title.replace(/`/g, '');
                            return (
                              <div key={odd.slug} className="prm-odd-row" role="listitem">
                                <div className="prm-odd-row__info">
                                  <span className="prm-odd-row__title" title={cleanTitle}>{cleanTitle}</span>
                                  <span className="prm-odd-row__meta">
                                    {odd.completedTasks}/{odd.totalTasks} T · {odd.progressPct}%
                                  </span>
                                </div>
                                <div className="prm-odd-row__actions">
                                  <button type="button" className="prm-action-btn" onClick={() => handleOpenFile(odd.relativePath)}>
                                    <Icon icon={FileText} size="xs" />
                                    <span>{t('commonOpenMd')}</span>
                                  </button>
                                  {renderContinueButton(key, () => handleContinue(mod, odd))}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="prm-odd-row__actions">
                          {renderContinueButton(mod.slug, () => handleContinue(mod))}
                        </div>
                      )}
                    </div>
                  )}
                </PanelCard>
              );
            })}
          </>
        )}
      </div>
    </PanelShell>
  );
};

export default ProjectRoadmapPanel;
