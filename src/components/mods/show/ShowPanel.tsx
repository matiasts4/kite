import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  GalleryHorizontalEnd,
  Globe,
  History,
  Layers,
  LayoutList,
  Maximize2,
  Minimize2,
  Presentation,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import { useBrowserOverlayOcclusion } from '../../../lib/browserOcclusion';
import { useMessages } from '../../../lib/i18n';
import { modsPrimaryMessages } from '../../../lib/i18n/messages/modsPrimary';
import {
  exportShowBrowserPage,
  getShowVersion,
  listShowVersions,
  submitShowAnswer,
  subscribeShowUpdated,
} from '../../../lib/ipc/showCanvas';
import { useThreadShowViews } from '../../../lib/show/showStore';
import {
  hasPendingQuestion,
  isBrowserExportable,
  type ShowAnswerRequest,
  type ShowAnswerResult,
  type ShowBlock,
  type ShowBlockType,
  type ShowViewSpec,
  type ShowViewVersionSummary,
} from '../../../lib/show/types';
import {
  formatLocalizedRelativeTime,
  getLocalizedBlockTypeLabel,
  ShowBlockFrame,
} from './ShowBlockRenderer';
import { ShowImageLightbox, type ShowLightboxImageItem } from './ShowMediaBlock';
import './show-blocks-data.css';
import './show-panel.css';

export interface ShowPanelProps {
  threadId?: string | null;
  onOpenBrowserUrl?: (url: string, title?: string) => void;
}

interface ToastState {
  message: string;
  isError?: boolean;
  undeliveredText?: string;
}

interface StageState {
  open: boolean;
  blockIndex: number | null;
}

type ModsPrimaryKey = keyof typeof modsPrimaryMessages.en;
export type ShowLayoutMode = 'focus' | 'list';

const VISUAL_MEDIA_BLOCK_TYPES = new Set<ShowBlockType>(['image', 'compare', 'prototype']);

export function getDefaultShowLayoutMode(blocks: readonly ShowBlock[]): ShowLayoutMode {
  if (blocks.length < 2) return 'list';
  let mediaCount = 0;
  for (const block of blocks) {
    if (VISUAL_MEDIA_BLOCK_TYPES.has(block.type)) {
      mediaCount += 1;
      if (mediaCount >= 2) return 'focus';
    }
  }
  return 'list';
}

const EMPTY_QUICK_PROMPTS: ReadonlyArray<{
  id: string;
  labelKey: ModsPrimaryKey;
  promptKey: ModsPrimaryKey;
}> = [
  {
    id: 'diagram',
    labelKey: 'showEmptyPromptDiagramLabel',
    promptKey: 'showEmptyPromptDiagramText',
  },
  {
    id: 'metrics',
    labelKey: 'showEmptyPromptMetricsLabel',
    promptKey: 'showEmptyPromptMetricsText',
  },
  {
    id: 'blueprint',
    labelKey: 'showEmptyPromptBlueprintLabel',
    promptKey: 'showEmptyPromptBlueprintText',
  },
];

function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

function isResultDelivered(res: ShowAnswerResult): boolean {
  const extended = res as ShowAnswerResult & { deliveredToThread?: boolean };
  if (extended.deliveredToThread === false) return false;
  return res.dispatched !== false;
}

export const ShowPanel: React.FC<ShowPanelProps> = ({ threadId, onOpenBrowserUrl }) => {
  const { locale, t } = useMessages(modsPrimaryMessages);
  const {
    views,
    loading,
    error,
    refresh,
    activePane,
    setActivePane,
    removeView,
    updateViewLocal,
  } = useThreadShowViews(threadId);

  const activeView = useMemo(() => {
    if (views.length === 0) return null;
    return views.find((v) => v.pane === activePane) ?? views[0];
  }, [activePane, views]);

  const [stageState, setStageState] = useState<StageState>({ open: false, blockIndex: null });
  const [focusedBlockIdx, setFocusedBlockIdx] = useState(0);
  const [layoutModeByPane, setLayoutModeByPane] = useState<Record<string, ShowLayoutMode>>({});
  const [lightboxImageIdx, setLightboxImageIdx] = useState<number | null>(null);
  const [collapsedBlocks, setCollapsedBlocks] = useState<Record<string, boolean>>({});
  const [versions, setVersions] = useState<ShowViewVersionSummary[]>([]);
  const [inspectedVersionView, setInspectedVersionView] = useState<ShowViewSpec | null>(null);
  const [loadingVersion, setLoadingVersion] = useState(false);
  const [submittingKey, setSubmittingKey] = useState<string | null>(null);
  const [exportingBrowser, setExportingBrowser] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [copiedToastText, setCopiedToastText] = useState(false);

  const toastTimerRef = useRef<number | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const blockRefs = useRef<Array<HTMLDivElement | null>>([]);
  const pendingScrollIdxRef = useRef<number | null>(null);
  const versionsReqRef = useRef(0);

  const displayedView = inspectedVersionView ?? activeView;
  const latestVersion = activeView?.version ?? versions[0]?.version ?? 1;
  const displayedVersion = displayedView?.version ?? latestVersion;
  const isHistorical = Boolean(
    inspectedVersionView && activeView && displayedVersion < latestVersion
  );
  const zoomed = stageState.open;

  const blockCount = displayedView?.blocks.length ?? 0;
  const safeFocusedBlockIdx = blockCount > 0 ? Math.max(0, Math.min(focusedBlockIdx, blockCount - 1)) : 0;
  const paneLayoutKey = displayedView ? `${displayedView.threadId}:${displayedView.pane}` : '';
  const defaultLayoutMode = useMemo<ShowLayoutMode>(
    () => (displayedView ? getDefaultShowLayoutMode(displayedView.blocks) : 'list'),
    [displayedView]
  );
  const effectiveLayoutMode: ShowLayoutMode =
    blockCount <= 1
      ? 'list'
      : paneLayoutKey && layoutModeByPane[paneLayoutKey]
        ? layoutModeByPane[paneLayoutKey]
        : defaultLayoutMode;

  const galleryImages = useMemo<ShowLightboxImageItem[]>(() => {
    if (!displayedView) return [];
    const items: ShowLightboxImageItem[] = [];
    displayedView.blocks.forEach((block, idx) => {
      if (block.type === 'image') {
        items.push({
          src: block.src,
          title: block.title,
          alt: block.alt,
          caption: block.caption,
          blockIndex: idx,
        });
      }
    });
    return items;
  }, [displayedView]);

  const handleSetLayoutMode = useCallback(
    (mode: ShowLayoutMode) => {
      if (!paneLayoutKey) return;
      setLayoutModeByPane((prev) => ({ ...prev, [paneLayoutKey]: mode }));
    },
    [paneLayoutKey]
  );

  const handleOpenImageLightbox = useCallback(
    (blockIdx: number) => {
      const imagePos = galleryImages.findIndex((item) => item.blockIndex === blockIdx);
      if (imagePos >= 0) {
        setFocusedBlockIdx(blockIdx);
        setLightboxImageIdx(imagePos);
      }
    },
    [galleryImages]
  );

  const handleSelectLightboxImage = useCallback(
    (nextImageIdx: number) => {
      setLightboxImageIdx(nextImageIdx);
      const targetBlockIdx = galleryImages[nextImageIdx]?.blockIndex;
      if (typeof targetBlockIdx === 'number') {
        setFocusedBlockIdx(targetBlockIdx);
      }
    },
    [galleryImages]
  );

  useBrowserOverlayOcclusion(stageState.open, 'show-stage');

  const showToast = useCallback((next: ToastState) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setCopiedToastText(false);
    setToast(next);
    if (!next.undeliveredText) {
      toastTimerRef.current = window.setTimeout(() => {
        setToast(null);
        toastTimerRef.current = null;
      }, 3200);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const loadVersionsForPane = useCallback(async (tid: string, pane: string) => {
    const reqId = versionsReqRef.current + 1;
    versionsReqRef.current = reqId;
    const list = await listShowVersions(tid, pane);
    if (versionsReqRef.current !== reqId) return;
    setVersions(list);
  }, []);

  useEffect(() => {
    setFocusedBlockIdx(0);
    setLightboxImageIdx(null);
    pendingScrollIdxRef.current = null;
    setInspectedVersionView(null);
    setCollapsedBlocks({});
    if (bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }
    if (activeView?.placement === 'zoomed') {
      setStageState({ open: true, blockIndex: null });
    } else {
      setStageState((prev) => (prev.open ? { open: true, blockIndex: null } : prev));
    }
  }, [activeView?.threadId, activeView?.pane, activeView?.placement]);

  useEffect(() => {
    if (!activeView) {
      setVersions([]);
      setInspectedVersionView(null);
      return;
    }
    if ((activeView.versionCount ?? 1) > 1 || (activeView.version ?? 1) > 1) {
      void loadVersionsForPane(activeView.threadId, activeView.pane);
    } else {
      setVersions([]);
    }
  }, [
    activeView?.threadId,
    activeView?.pane,
    activeView?.version,
    activeView?.versionCount,
    activeView?.updatedAt,
    loadVersionsForPane,
  ]);

  useEffect(() => {
    if (!activeView) return undefined;
    const tid = activeView.threadId;
    const pane = activeView.pane;
    return subscribeShowUpdated((payload) => {
      if (payload.threadId !== tid || payload.pane !== pane) return;
      if (
        payload.action === 'upsert' ||
        payload.action === 'created' ||
        payload.action === 'updated' ||
        payload.action === 'blueprint_sync' ||
        payload.action === 'answer' ||
        payload.action === 'answered'
      ) {
        setInspectedVersionView(null);
        void loadVersionsForPane(tid, pane);
      }
    });
  }, [activeView?.threadId, activeView?.pane, loadVersionsForPane]);

  useEffect(() => {
    if (pendingScrollIdxRef.current !== focusedBlockIdx) return;
    pendingScrollIdxRef.current = null;
    const el = blockRefs.current[focusedBlockIdx];
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [focusedBlockIdx]);

  useEffect(() => {
    if (!stageState.open || lightboxImageIdx !== null) return undefined;
    const onEsc = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        setStageState({ open: false, blockIndex: null });
      }
    };
    window.addEventListener('keydown', onEsc, true);
    return () => window.removeEventListener('keydown', onEsc, true);
  }, [stageState.open, lightboxImageIdx]);

  const handleSelectVersion = useCallback(
    async (version: number) => {
      if (!activeView) return;
      if (version === latestVersion) {
        setInspectedVersionView(null);
        setFocusedBlockIdx(0);
        return;
      }
      setLoadingVersion(true);
      try {
        const snapshot = await getShowVersion(activeView.threadId, activeView.pane, version);
        if (snapshot) {
          setInspectedVersionView(snapshot);
          setFocusedBlockIdx(0);
        } else {
          showToast({
            message: t('showVersionNotFound', { version }),
            isError: true,
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn('[ShowPanel] Failed loading Show version:', err);
        showToast({ message: t('showVersionLoadError', { version, error: msg }), isError: true });
      } finally {
        setLoadingVersion(false);
      }
    },
    [activeView, latestVersion, showToast, t]
  );

  const dispatchAnswer = useCallback(
    async (blockIndex: number, request: Omit<ShowAnswerRequest, 'threadId' | 'pane' | 'blockIndex'>) => {
      if (!activeView || isHistorical) return;
      const key = `${activeView.pane}:${blockIndex}:${request.kind}`;
      setSubmittingKey(key);
      try {
        const res = await submitShowAnswer({
          ...request,
          threadId: activeView.threadId,
          pane: activeView.pane,
          blockIndex,
        });
        updateViewLocal(res.view);
        if (isResultDelivered(res)) {
          showToast({ message: t('showAnswerSent') });
        } else {
          showToast({
            message: t('showAnswerSavedLocally'),
            undeliveredText: res.formattedMessage,
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn('[ShowPanel] Failed submitting Show answer:', err);
        showToast({ message: t('showAnswerSendError', { error: msg }), isError: true });
      } finally {
        setSubmittingKey(null);
      }
    },
    [activeView, isHistorical, showToast, t, updateViewLocal]
  );

  useEffect(() => {
    if (!displayedView || displayedView.blocks.length === 0) return undefined;
    if (lightboxImageIdx !== null) return undefined;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isEditableEventTarget(event.target)) return;

      const count = displayedView.blocks.length;
      if (event.key === 'j' || (effectiveLayoutMode === 'focus' && !stageState.open && event.key === 'ArrowRight')) {
        event.preventDefault();
        setFocusedBlockIdx((idx) => {
          const next = Math.min(count - 1, idx + 1);
          if (effectiveLayoutMode === 'list') pendingScrollIdxRef.current = next;
          return next;
        });
        return;
      }
      if (event.key === 'k' || (effectiveLayoutMode === 'focus' && !stageState.open && event.key === 'ArrowLeft')) {
        event.preventDefault();
        setFocusedBlockIdx((idx) => {
          const next = Math.max(0, idx - 1);
          if (effectiveLayoutMode === 'list') pendingScrollIdxRef.current = next;
          return next;
        });
        return;
      }

      if (!isHistorical && /^[1-9]$/.test(event.key)) {
        const block = displayedView.blocks[safeFocusedBlockIdx];
        if (block && block.type === 'choice' && !block.answered) {
          const optIdx = Number(event.key) - 1;
          const opt = block.options[optIdx];
          if (opt) {
            event.preventDefault();
            void dispatchAnswer(safeFocusedBlockIdx, {
              kind: 'choice',
              optionIndex: optIdx,
              optionId: opt.id,
              optionLabel: opt.label,
            });
          }
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    dispatchAnswer,
    displayedView,
    effectiveLayoutMode,
    isHistorical,
    lightboxImageIdx,
    safeFocusedBlockIdx,
    stageState.open,
  ]);

  const handleOpenInBrowser = async () => {
    if (!activeView) return;
    setExportingBrowser(true);
    try {
      const exported = await exportShowBrowserPage(activeView.threadId, activeView.pane);
      if (onOpenBrowserUrl) {
        onOpenBrowserUrl(exported.url, activeView.title);
      } else {
        window.open(exported.url, '_blank', 'noopener,noreferrer');
      }
      showToast({ message: t('showOpenedInBrowser') });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('[ShowPanel] Failed exporting browser page:', err);
      showToast({ message: t('showOpenBrowserError', { error: msg }), isError: true });
    } finally {
      setExportingBrowser(false);
    }
  };

  const handleOpenExternalUrl = () => {
    if (!activeView?.url) return;
    if (onOpenBrowserUrl) {
      onOpenBrowserUrl(activeView.url, activeView.title);
    } else {
      window.open(activeView.url, '_blank', 'noopener,noreferrer');
    }
  };

  const handleCopyToastText = async () => {
    if (!toast?.undeliveredText) return;
    try {
      await navigator.clipboard?.writeText(toast.undeliveredText);
      setCopiedToastText(true);
    } catch (err) {
      console.warn('[ShowPanel] Failed copying formatted answer:', err);
      setCopiedToastText(true);
    }
  };

  const handleInsertComposer = () => {
    if (!toast?.undeliveredText) return;
    window.dispatchEvent(
      new CustomEvent('kite:insert-prompt', {
        detail: { text: toast.undeliveredText, sourceModId: 'show', threadId: threadId ?? undefined },
      })
    );
    setToast(null);
  };

  const handleQuickPromptClick = (promptText: string) => {
    window.dispatchEvent(
      new CustomEvent('kite:insert-composer-text', {
        detail: { text: promptText },
      })
    );
    window.dispatchEvent(
      new CustomEvent('kite:insert-prompt', {
        detail: { text: promptText, sourceModId: 'show', threadId: threadId ?? undefined },
      })
    );
    showToast({ message: t('showPromptInserted') });
  };

  const toggleBlockCollapsed = (idx: number) => {
    if (!displayedView) return;
    const key = `${displayedView.pane}:${idx}`;
    setCollapsedBlocks((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const versionItems = useMemo<ShowViewVersionSummary[]>(() => {
    if (!activeView) return [];
    if (versions.length > 1) return versions;
    const count = Math.max(activeView.versionCount ?? 1, activeView.version ?? 1);
    if (count <= 1) return [];
    return Array.from({ length: count }, (_, idx) => {
      const v = count - idx;
      return {
        version: v,
        title: activeView.title,
        updatedAt: activeView.updatedAt,
        blockCount: activeView.blocks.length,
        blockTypes: [],
      };
    });
  }, [activeView, versions]);

  const renderVersionStrip = () => {
    if (versionItems.length <= 1) return null;
    return (
      <div
        className="show-version-strip"
        role="group"
        aria-label={t('showVersionHistoryAria')}
        data-testid="show-version-switcher"
      >
        <span className="show-version-strip__icon" aria-hidden="true">
          <History size={11} />
        </span>
        {versionItems.map((item) => {
          const isSelected = displayedVersion === item.version;
          return (
            <button
              key={item.version}
              type="button"
              className={`show-version-pill${isSelected ? ' show-version-pill--active' : ''}`}
              aria-pressed={isSelected}
              disabled={loadingVersion}
              onClick={() => void handleSelectVersion(item.version)}
              title={`${item.title || activeView?.title || t('showVersionFallbackTitle')} · ${formatLocalizedRelativeTime(item.updatedAt, locale)}`}
              data-testid={`show-version-pill-${item.version}`}
            >
              {`v${item.version}`}
            </button>
          );
        })}
      </div>
    );
  };

  const renderHistoricalBanner = () => {
    if (!isHistorical || !inspectedVersionView) return null;
    return (
      <div
        className="show-historical-banner"
        role="status"
        data-testid="show-historical-banner"
      >
        <div className="show-row">
          <History size={13} aria-hidden="true" />
          <span>
            {t('showHistoricalBannerText', {
              version: displayedVersion,
              updated: formatLocalizedRelativeTime(inspectedVersionView.updatedAt, locale),
            })}
          </span>
        </div>
        <button
          type="button"
          className="show-btn show-btn--primary"
          onClick={() => setInspectedVersionView(null)}
          data-testid="show-version-return-latest"
        >
          <RotateCcw size={12} aria-hidden="true" />
          <span>{t('showReturnToLatest', { version: latestVersion })}</span>
        </button>
      </div>
    );
  };

  const renderBlockFrame = (
    block: ShowBlock,
    idx: number,
    options?: { inStage?: boolean }
  ) => {
    if (!displayedView) return null;
    const isCollapsed =
      !options?.inStage &&
      effectiveLayoutMode !== 'focus' &&
      Boolean(collapsedBlocks[`${displayedView.pane}:${idx}`]);
    return (
      <ShowBlockFrame
        key={`${displayedView.pane}-v${displayedVersion}-block-${idx}-${block.type}${options?.inStage ? '-stage' : ''}`}
        block={block}
        idx={idx}
        displayedView={displayedView}
        displayedVersion={displayedVersion}
        isFocused={safeFocusedBlockIdx === idx}
        isCollapsed={isCollapsed}
        isHistorical={isHistorical}
        submittingKey={submittingKey}
        inStage={options?.inStage}
        frameRef={(el) => {
          blockRefs.current[idx] = el;
        }}
        onFocusBlock={setFocusedBlockIdx}
        onToggleCollapse={toggleBlockCollapsed}
        onExpandBlockToStage={(blockIdx) => {
          setFocusedBlockIdx(blockIdx);
          setStageState({ open: true, blockIndex: blockIdx });
        }}
        onDispatchAnswer={dispatchAnswer}
        onOpenBrowserUrl={onOpenBrowserUrl}
        onExportBrowser={handleOpenInBrowser}
        onOpenImageLightbox={handleOpenImageLightbox}
      />
    );
  };

  const renderSwitcherBar = () => {
    if (!displayedView || displayedView.blocks.length <= 1) return null;
    const total = displayedView.blocks.length;
    const hasPrev = safeFocusedBlockIdx > 0;
    const hasNext = safeFocusedBlockIdx < total - 1;

    return (
      <div
        className="show-switcher-bar"
        data-testid="show-switcher-bar"
        aria-label={t('showFocusSwitcherAria')}
      >
        <div className="show-switcher-bar__top">
          <div
            className="show-segmented"
            role="group"
            aria-label={t('showLayoutModeAria')}
          >
            <button
              type="button"
              className="show-segmented__item show-switcher-bar__mode-btn"
              aria-pressed={effectiveLayoutMode === 'focus'}
              onClick={() => handleSetLayoutMode('focus')}
              data-testid="show-layout-mode-focus"
            >
              <GalleryHorizontalEnd size={11} aria-hidden="true" />
              <span>{t('showLayoutFocus')}</span>
            </button>
            <button
              type="button"
              className="show-segmented__item show-switcher-bar__mode-btn"
              aria-pressed={effectiveLayoutMode === 'list'}
              onClick={() => handleSetLayoutMode('list')}
              data-testid="show-layout-mode-list"
            >
              <LayoutList size={11} aria-hidden="true" />
              <span>{t('showLayoutList')}</span>
            </button>
          </div>

          {effectiveLayoutMode === 'focus' ? (
            <div className="show-switcher-bar__stepper">
              <button
                type="button"
                className="show-btn show-btn--icon show-switcher-bar__step-btn"
                aria-label={t('showFocusPrevAria')}
                disabled={!hasPrev}
                onClick={() => setFocusedBlockIdx((idx) => Math.max(0, idx - 1))}
                data-testid="show-focus-prev"
              >
                <ChevronLeft size={13} aria-hidden="true" />
              </button>
              <span
                className="show-panel__pos-pill"
                data-testid="show-block-position"
                title={t('showNavigateBlocksHint')}
              >
                {`${safeFocusedBlockIdx + 1} / ${total}`}
              </span>
              <button
                type="button"
                className="show-btn show-btn--icon show-switcher-bar__step-btn"
                aria-label={t('showFocusNextAria')}
                disabled={!hasNext}
                onClick={() => setFocusedBlockIdx((idx) => Math.min(total - 1, idx + 1))}
                data-testid="show-focus-next"
              >
                <ChevronRight size={13} aria-hidden="true" />
              </button>
            </div>
          ) : (
            <span
              className="show-panel__pos-pill"
              data-testid="show-block-position"
              title={t('showNavigateBlocksHint')}
            >
              {`${safeFocusedBlockIdx + 1} / ${total}`}
            </span>
          )}
        </div>

        {effectiveLayoutMode === 'focus' ? (
          <div className="show-switcher-bar__chips" role="tablist" aria-label={t('showFocusSwitcherAria')}>
            {displayedView.blocks.map((block, idx) => {
              const isSelected = idx === safeFocusedBlockIdx;
              const chipLabel =
                block.title?.trim() ||
                (block.type === 'image' && block.caption?.trim()) ||
                getLocalizedBlockTypeLabel(block.type, locale);
              return (
                <button
                  key={`${displayedView.pane}-chip-${idx}-${block.type}`}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  className={`show-switcher-chip${isSelected ? ' show-switcher-chip--active' : ''}`}
                  onClick={() => setFocusedBlockIdx(idx)}
                  title={chipLabel}
                  data-testid={`show-focus-chip-${idx}`}
                >
                  <span className="show-switcher-chip__idx">{idx + 1}</span>
                  <span className="show-switcher-chip__label">{chipLabel}</span>
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
    );
  };

  const renderTabs = () => {
    if (views.length === 0) return null;
    return (
      <nav className="show-tabs" aria-label={t('showThreadViewsAria')}>
        {views.map((view) => {
          const isActive = activeView?.pane === view.pane;
          const pending = hasPendingQuestion(view);
          return (
            <div
              key={view.pane}
              className={`show-tab ${isActive ? 'show-tab--active' : ''}`}
            >
              <button
                type="button"
                className="show-tab__select"
                aria-pressed={isActive}
                onClick={() => setActivePane(view.pane)}
              >
                {pending ? (
                  <span
                    className="show-pending-dot"
                    aria-label={t('showPendingQuestionAria')}
                  />
                ) : null}
                <span>{view.title}</span>
              </button>
              <button
                type="button"
                className="show-tab__close"
                aria-label={t('showCloseViewAria', { title: view.title })}
                onClick={() => void removeView(view.pane)}
              >
                <X size={11} aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </nav>
    );
  };

  const renderStageOverlay = () => {
    if (!stageState.open || !displayedView || typeof document === 'undefined') return null;
    const focusedOnlyBlock =
      stageState.blockIndex !== null ? displayedView.blocks[stageState.blockIndex] ?? null : null;

    return createPortal(
      <div
        className="show-stage-overlay"
        data-escape-layer="nested"
        role="dialog"
        aria-modal="true"
        aria-label={displayedView.title || t('showStageFallbackAria')}
        data-testid="show-stage-overlay"
        onClick={(e) => {
          if (e.target === e.currentTarget) {
            setStageState({ open: false, blockIndex: null });
          }
        }}
      >
        <div className="show-stage__card">
          <header className="show-stage__header">
            <div className="show-panel__identity">
              <span className="show-panel__brand-icon">
                <Presentation size={14} aria-hidden="true" />
              </span>
              <div className="show-panel__title-wrap">
                <h2 className="show-panel__title">{displayedView.title}</h2>
                <div className="show-panel__meta">
                  <span className="show-panel__pane-chip">{displayedView.pane}</span>
                  <span>{formatLocalizedRelativeTime(displayedView.updatedAt, locale)}</span>
                  <span>
                    {focusedOnlyBlock
                      ? t('showStageBlockOf', {
                          current: (stageState.blockIndex ?? 0) + 1,
                          total: displayedView.blocks.length,
                        })
                      : t(
                          displayedView.blocks.length === 1
                            ? 'showBlockCountOne'
                            : 'showBlockCountMany',
                          { count: displayedView.blocks.length }
                        )}
                  </span>
                </div>
              </div>
            </div>

            <div className="show-panel__actions">
              {renderVersionStrip()}
              {focusedOnlyBlock ? (
                <button
                  type="button"
                  className="show-btn"
                  onClick={() => setStageState({ open: true, blockIndex: null })}
                >
                  <Layers size={12} aria-hidden="true" />
                  <span>{t('showStageViewAllBlocks')}</span>
                </button>
              ) : null}
              <button
                type="button"
                className="show-btn show-btn--primary"
                onClick={() => setStageState({ open: false, blockIndex: null })}
                data-testid="show-stage-close-btn"
              >
                <Minimize2 size={12} aria-hidden="true" />
                <span>{t('showStageCloseEsc')}</span>
              </button>
            </div>
          </header>

          {!focusedOnlyBlock && views.length > 1 ? renderTabs() : null}
          {renderHistoricalBanner()}

          <div className="show-stage__body">
            {focusedOnlyBlock && stageState.blockIndex !== null ? (
              <div className="show-stage__single">
                {renderBlockFrame(focusedOnlyBlock, stageState.blockIndex, { inStage: true })}
              </div>
            ) : (
              <div className="show-stage__grid">
                {displayedView.blocks.map((block, idx) =>
                  renderBlockFrame(block, idx, { inStage: true })
                )}
              </div>
            )}
          </div>
        </div>
      </div>,
      document.body
    );
  };

  return (
    <div
      className={`show-panel ${zoomed ? 'show-panel--zoomed' : ''}`}
      data-testid="show-panel"
    >
      <header className="show-panel__header">
        <div className="show-panel__identity">
          <span className="show-panel__brand-icon">
            <Presentation size={14} aria-hidden="true" />
          </span>
          <div className="show-panel__title-wrap">
            <h2 className="show-panel__title">
              {displayedView ? displayedView.title : 'Show Canvas'}
            </h2>
            {displayedView ? (
              <div className="show-panel__meta">
                <span className="show-panel__pane-chip">{displayedView.pane}</span>
                <span>{formatLocalizedRelativeTime(displayedView.updatedAt, locale)}</span>
                <span>
                  {t(
                    displayedView.blocks.length === 1 ? 'showBlockCountOne' : 'showBlockCountMany',
                    { count: displayedView.blocks.length }
                  )}
                </span>
              </div>
            ) : (
              <div className="show-panel__meta">
                <span>{t('showSubtitle')}</span>
              </div>
            )}
          </div>
        </div>

        <div className="show-panel__actions">
          {renderVersionStrip()}

          {activeView ? (
            <>
              <button
                type="button"
                className="show-btn"
                onClick={() =>
                  setStageState((prev) =>
                    prev.open ? { open: false, blockIndex: null } : { open: true, blockIndex: null }
                  )
                }
                aria-pressed={zoomed}
                data-testid="show-expand-stage-btn"
              >
                {zoomed ? (
                  <Minimize2 size={12} aria-hidden="true" />
                ) : (
                  <Maximize2 size={12} aria-hidden="true" />
                )}
                <span>{zoomed ? t('reset') : t('showExpandBtn')}</span>
              </button>

              {isBrowserExportable(activeView) ? (
                <button
                  type="button"
                  className="show-btn"
                  disabled={exportingBrowser}
                  onClick={() => void handleOpenInBrowser()}
                  data-testid="show-open-browser-btn"
                >
                  <Globe size={12} aria-hidden="true" />
                  <span>{t('showOpenInBrowserBtn')}</span>
                </button>
              ) : null}

              {activeView.url ? (
                <button
                  type="button"
                  className="show-btn show-btn--icon"
                  aria-label={t('showOpenExternalUrlAria')}
                  title={activeView.url}
                  onClick={handleOpenExternalUrl}
                >
                  <ExternalLink size={12} aria-hidden="true" />
                </button>
              ) : null}
            </>
          ) : null}

          <button
            type="button"
            className="show-btn show-btn--icon"
            aria-label={t('showRefreshViewsAria')}
            disabled={loading}
            onClick={() => void refresh()}
          >
            <RefreshCw size={12} aria-hidden="true" />
          </button>
        </div>
      </header>

      {renderTabs()}
      {renderSwitcherBar()}
      {renderHistoricalBanner()}

      {error ? (
        <div className="show-toast show-toast--error" role="alert">
          <span>{t('showLoadError', { error })}</span>
          <button type="button" className="show-btn" onClick={() => void refresh()}>
            {t('retry')}
          </button>
        </div>
      ) : null}

      {toast ? (
        <div
          className={`show-toast ${toast.isError ? 'show-toast--error' : ''}`}
          role="status"
          data-testid="show-panel-toast"
        >
          <span>{toast.message}</span>
          <div className="show-row">
            {toast.undeliveredText ? (
              <>
                <button
                  type="button"
                  className="show-btn"
                  onClick={() => void handleCopyToastText()}
                >
                  {copiedToastText ? (
                    <Check size={12} aria-hidden="true" />
                  ) : (
                    <Copy size={12} aria-hidden="true" />
                  )}
                  <span>{copiedToastText ? t('copied') : t('copy')}</span>
                </button>
                <button
                  type="button"
                  className="show-btn show-btn--primary"
                  onClick={handleInsertComposer}
                >
                  <Send size={12} aria-hidden="true" />
                  <span>{t('showInsertInChat')}</span>
                </button>
              </>
            ) : null}
            <button
              type="button"
              className="show-btn show-btn--icon"
              aria-label={t('showCloseNoticeAria')}
              onClick={() => setToast(null)}
            >
              <X size={12} aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : null}

      {!displayedView ? (
        <div className="show-empty" data-testid="show-panel-empty">
          <div className="show-empty__icon">
            <Presentation size={18} aria-hidden="true" />
          </div>
          <h3 className="show-empty__title">{t('showEmptyTitle')}</h3>
          <p className="show-empty__desc">
            {t('showEmptyDesc')}
          </p>
          <div className="show-empty__prompts" aria-label={t('showQuickPromptsAria')}>
            {EMPTY_QUICK_PROMPTS.map((item) => (
              <button
                key={item.id}
                type="button"
                className="show-empty__chip"
                onClick={() => handleQuickPromptClick(t(item.promptKey))}
                data-testid={`show-empty-prompt-${item.id}`}
              >
                <Sparkles size={12} aria-hidden="true" />
                <span>{t(item.labelKey)}</span>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div
          className={`show-panel__body${effectiveLayoutMode === 'focus' ? ' show-panel__body--focus' : ''}`}
          ref={bodyRef}
        >
          {effectiveLayoutMode === 'focus'
            ? renderBlockFrame(displayedView.blocks[safeFocusedBlockIdx], safeFocusedBlockIdx)
            : displayedView.blocks.map((block, idx) => renderBlockFrame(block, idx))}
        </div>
      )}

      {renderStageOverlay()}
      <ShowImageLightbox
        open={lightboxImageIdx !== null && galleryImages.length > 0}
        items={galleryImages}
        activeIndex={lightboxImageIdx ?? 0}
        onClose={() => setLightboxImageIdx(null)}
        onSelectIndex={handleSelectLightboxImage}
      />
    </div>
  );
};
