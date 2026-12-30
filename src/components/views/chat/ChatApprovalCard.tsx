import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  ArrowDown,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Clock,
  Coins,
  Copy,
  FileDiff,
  Globe,
  Maximize2,
  MessageSquareText,
  Minimize2,
  PanelBottom,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { tweens } from '../../../motion/standard/tokens';
import { UnifiedDiffView } from './UnifiedDiffView';
import type { ApprovalPlacement } from './approvalPlacement';
import type { ApprovalRequest, ChatMode } from './types';
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { chatViewCoreMessages } from '../../../lib/i18n/messages/chatViewCore';
import './styles/chat-approval.css';

const RISK_LABEL_KEYS = {
  creditUse: 'riskCreditUse',
  externalWrite: 'riskExternalWrite',
  command: 'riskCommand',
  fileChange: 'riskFileChange',
  unknown: 'riskApprovalNeeded',
} as const;

export type ApprovalDecision =
  | 'allowOnce'
  | 'allowForSession'
  | 'allowRiskyCommandsForSession'
  | 'alwaysAllow'
  | 'deny'
  | 'denyAndStop';

export interface ChatApprovalCardProps {
  approval: ApprovalRequest;
  threadMode?: ChatMode;
  busy?: boolean;
  disabled?: boolean;
  allowLabel?: string;
  denyLabel?: string;
  variant?: 'inline' | 'docked' | 'panel';
  flushTop?: boolean;
  placement?: ApprovalPlacement;
  onChangePlacement?: (next: ApprovalPlacement) => void;
  onDecision(decision: ApprovalDecision, requestId: string): void;
}

function isHighRisk(risk: string): boolean {
  return risk === 'externalWrite' || risk === 'creditUse';
}

function renderRiskIcon(risk: string, isSensitive: boolean) {
  if (isSensitive) return <ShieldAlert size={14} strokeWidth={1.75} aria-hidden="true" />;
  if (risk === 'command') return <Terminal size={14} strokeWidth={1.75} aria-hidden="true" />;
  if (risk === 'fileChange') return <FileDiff size={14} strokeWidth={1.75} aria-hidden="true" />;
  if (risk === 'externalWrite') return <Globe size={14} strokeWidth={1.75} aria-hidden="true" />;
  if (risk === 'creditUse') return <Coins size={14} strokeWidth={1.75} aria-hidden="true" />;
  return <ShieldCheck size={14} strokeWidth={1.75} aria-hidden="true" />;
}

function summarizeDetailPreview(detail: string, isDiff: boolean, locale: AppLocale): string {
  if (isDiff) {
    const fileMatch =
      detail.match(/^\+\+\+\s+b\/(.+)$/m) ?? detail.match(/^diff --git a\/(.+?) b\//m);
    const added = (detail.match(/^\+(?!\+\+)/gm) ?? []).length;
    const removed = (detail.match(/^-(?!--)/gm) ?? []).length;
    const fileLabel = fileMatch
      ? fileMatch[1]
      : translate(chatViewCoreMessages, 'unifiedDiff', undefined, locale);
    if (added > 0 || removed > 0) {
      return `${fileLabel} (+${added} / -${removed})`;
    }
    return fileLabel;
  }
  const firstLine = detail
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  return firstLine || detail.trim();
}

export const ChatApprovalCard: React.FC<ChatApprovalCardProps> = ({
  approval,
  threadMode,
  busy = false,
  disabled = false,
  allowLabel,
  denyLabel,
  variant = 'inline',
  flushTop = false,
  placement,
  onChangePlacement,
  onDecision,
}) => {
  const { locale, t } = useMessages(chatViewCoreMessages);
  const isLocked = busy || disabled;
  const sensitiveModules = useMemo(
    () => (approval.sensitiveGate?.matchedModules ?? []).filter(Boolean),
    [approval.sensitiveGate],
  );
  const isSensitive = sensitiveModules.length > 0;
  const canAllowAllRiskyCommands =
    isSensitive &&
    Boolean(approval.sensitiveGate?.allowRiskyCommandsForSession) &&
    (threadMode === undefined || threadMode === 'fullAccess');
  const highRisk = isHighRisk(approval.risk);

  const isDiff = Boolean(
    approval.detail &&
      (approval.detail.includes('@@') ||
        approval.detail.startsWith('diff --git') ||
        (approval.detail.startsWith('--- ') && approval.detail.includes('\n+++ '))),
  );

  const [detailsExpanded, setDetailsExpanded] = useState<boolean>(() => variant === 'inline');
  const [minimized, setMinimized] = useState<boolean>(false);
  const [scopeMenuOpen, setScopeMenuOpen] = useState<boolean>(false);
  const [copiedDetail, setCopiedDetail] = useState<boolean>(false);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);
  const scopeTriggerRef = useRef<HTMLButtonElement | null>(null);
  const scopeMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setDetailsExpanded(variant === 'inline');
    setMinimized(false);
    setScopeMenuOpen(false);
    setCopiedDetail(false);
  }, [approval.id, variant]);

  useEffect(() => {
    if (!scopeMenuOpen) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(ev.target as Node)) {
        setScopeMenuOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        setScopeMenuOpen(false);
        scopeTriggerRef.current?.focus();
        return;
      }
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        const items =
          scopeMenuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
        if (!items || items.length === 0) return;
        ev.preventDefault();
        const activeIdx = Array.from(items).indexOf(
          document.activeElement as HTMLButtonElement,
        );
        const nextIdx =
          ev.key === 'ArrowDown'
            ? (activeIdx + 1) % items.length
            : (activeIdx - 1 + items.length) % items.length;
        items[nextIdx]?.focus();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [scopeMenuOpen]);

  const activePlacement: ApprovalPlacement =
    placement ?? (variant === 'docked' ? 'docked' : 'inline');
  const decidingBadgeText = approval.decidingLabel || approval.decidingLayer;
  const hasWhyStrip = Boolean(
    approval.decisionReason || decidingBadgeText || approval.providerClampNotice,
  );
  const riskKey = RISK_LABEL_KEYS[approval.risk as keyof typeof RISK_LABEL_KEYS] ?? 'riskApprovalNeeded';
  const riskLabel = isSensitive
    ? t('sensitiveGate')
    : t(riskKey);
  const titleText = approval.title || approval.toolName;
  const showToolBadge = Boolean(
    approval.toolName &&
      approval.title &&
      approval.title.trim().toLowerCase() !== approval.toolName.trim().toLowerCase(),
  );

  const handleChooseDecision = (decision: ApprovalDecision) => {
    setScopeMenuOpen(false);
    onDecision(decision, approval.id);
  };

  const handleCopyDetail = async () => {
    if (!approval.detail) return;
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(approval.detail);
      }
      setCopiedDetail(true);
      window.setTimeout(() => setCopiedDetail(false), 1600);
    } catch (err) {
      console.warn('[ChatApprovalCard] Failed to copy approval detail:', err);
    }
  };

  if (variant === 'docked' && minimized) {
    return (
      <motion.section
        className={`chat-approval-slim${flushTop ? ' chat-approval-slim--flush' : ''}${
          isSensitive
            ? ' chat-approval-slim--sensitive'
            : highRisk
              ? ' chat-approval-slim--high-risk'
              : ''
        }`}
        role="alert"
        aria-busy={busy || undefined}
        aria-label={t('minimizedApprovalAria', { title: titleText })}
        data-testid="chat-approval-minimized"
        initial={{ opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        transition={tweens.reveal}
      >
        <div className="chat-approval-slim__info">
          <span className="chat-approval-slim__dot" aria-hidden="true" />
          <span className="chat-approval-slim__label">{riskLabel}</span>
          <span className="chat-approval-slim__title" title={titleText}>
            {titleText}
          </span>
        </div>
        <div className="chat-approval-slim__actions">
          <button
            type="button"
            disabled={isLocked}
            className="chat-approval-slim__btn chat-approval-slim__btn--primary"
            onClick={() => handleChooseDecision('allowOnce')}
          >
            {allowLabel || (isSensitive ? t('approveOnce') : t('allow'))}
          </button>
          <button
            type="button"
            disabled={isLocked}
            className="chat-approval-slim__btn"
            onClick={() => handleChooseDecision('deny')}
          >
            {denyLabel || t('deny')}
          </button>
          <button
            type="button"
            className="chat-approval-slim__btn chat-approval-slim__btn--ghost"
            aria-label={t('expandApprovalAria')}
            data-testid="chat-approval-expand"
            onClick={() => setMinimized(false)}
          >
            <Maximize2 size={12} aria-hidden="true" />
            <span>{t('expand')}</span>
          </button>
        </div>
      </motion.section>
    );
  }

  return (
    <motion.section
      className={`chat-approval-card chat-approval-card--${variant}${
        variant === 'docked' && flushTop ? ' chat-approval-card--flush' : ''
      }${
        isSensitive
          ? ' chat-approval-card--sensitive'
          : highRisk
            ? ' chat-approval-card--high-risk'
            : ''
      }`}
      role="alert"
      aria-busy={busy || undefined}
      aria-label={t('approvalNeededAria', { title: titleText })}
      data-testid="chat-approval-card"
      data-approval-variant={variant}
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={tweens.reveal}
    >
      <div className="chat-approval-card__main">
        <header className="chat-approval-card__head">
          <div className="chat-approval-card__band">
            <span className="chat-approval-card__icon">
              {renderRiskIcon(approval.risk, isSensitive)}
            </span>
            <span className="chat-approval-card__risk-label">{riskLabel}</span>
            {showToolBadge ? (
              <>
                <span className="chat-approval-card__sep" aria-hidden="true">·</span>
                <span className="chat-approval-card__tool-tag">{approval.toolName}</span>
              </>
            ) : null}
            {sensitiveModules.map((mod) => (
              <span key={mod} className="chat-approval-card__module-pill">
                {t('sensitiveModulePill', { module: mod })}
              </span>
            ))}
          </div>

          <div className="chat-approval-card__head-tools">
            {approval.detail ? (
              <button
                type="button"
                className="chat-approval-card__tool-btn"
                aria-expanded={detailsExpanded}
                data-testid="chat-approval-details-toggle"
                onClick={() => setDetailsExpanded((prev) => !prev)}
              >
                <span>{detailsExpanded ? t('hide') : isDiff ? t('diff') : t('details')}</span>
                {detailsExpanded ? (
                  <ChevronUp size={12} aria-hidden="true" />
                ) : (
                  <ChevronDown size={12} aria-hidden="true" />
                )}
              </button>
            ) : null}

            {onChangePlacement && variant !== 'panel' ? (
              <div
                className="chat-approval-card__placement-seg"
                role="group"
                aria-label={t('approvalPlacementAria')}
              >
                <button
                  type="button"
                  className={`chat-approval-card__seg-btn${
                    activePlacement === 'inline' ? ' chat-approval-card__seg-btn--active' : ''
                  }`}
                  aria-pressed={activePlacement === 'inline'}
                  data-testid={
                    activePlacement === 'docked' ? 'chat-approval-placement-toggle' : undefined
                  }
                  title={t('placementInlineTitle')}
                  onClick={() => onChangePlacement('inline')}
                >
                  <MessageSquareText size={11} aria-hidden="true" />
                  <span>{t('placementInline')}</span>
                </button>
                <button
                  type="button"
                  className={`chat-approval-card__seg-btn${
                    activePlacement === 'docked' ? ' chat-approval-card__seg-btn--active' : ''
                  }`}
                  aria-pressed={activePlacement === 'docked'}
                  data-testid={
                    activePlacement === 'inline' ? 'chat-approval-placement-toggle' : undefined
                  }
                  title={t('placementDockTitle')}
                  onClick={() => onChangePlacement('docked')}
                >
                  <PanelBottom size={11} aria-hidden="true" />
                  <span>{t('placementDock')}</span>
                </button>
              </div>
            ) : null}

            {variant === 'docked' ? (
              <button
                type="button"
                className="chat-approval-card__tool-btn chat-approval-card__tool-btn--icon"
                aria-label={t('minimizeApprovalAria')}
                title={t('minimizeApprovalTitle')}
                data-testid="chat-approval-minimize"
                onClick={() => setMinimized(true)}
              >
                <Minimize2 size={12} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </header>

        <div className="chat-approval-card__body">
          <strong className="chat-approval-card__title">{titleText}</strong>
          {approval.impact ? <p className="chat-approval-card__impact">{approval.impact}</p> : null}

          {hasWhyStrip ? (
            <div className="chat-approval__why" data-testid="approval-why-reason">
              {decidingBadgeText || approval.decisionReason ? (
                <div className="chat-approval__why-row">
                  <span className="chat-approval__why-eyebrow">{t('approvalWhyEyebrow')}</span>
                  {decidingBadgeText ? (
                    <span className="chat-approval__why-badge">{decidingBadgeText}</span>
                  ) : null}
                  {approval.decisionReason ? (
                    <span className="chat-approval__why-text">{approval.decisionReason}</span>
                  ) : null}
                </div>
              ) : null}
              {approval.providerClampNotice ? (
                <div className="chat-approval__why--clamp" data-testid="approval-provider-clamp">
                  <ShieldAlert size={12} strokeWidth={2.2} aria-hidden="true" />
                  <span>{approval.providerClampNotice}</span>
                </div>
              ) : null}
            </div>
          ) : null}

          {approval.detail ? (
            detailsExpanded ? (
              <div className="chat-approval-card__detail-wrap">
                {isDiff ? (
                  <div className="chat-approval-card__diff-frame">
                    <UnifiedDiffView diff={approval.detail} />
                  </div>
                ) : (
                  <div
                    className={`chat-approval-card__detail-shell${
                      approval.risk === 'command' ? ' chat-approval-card__detail-shell--cmd' : ''
                    }`}
                  >
                    <div className="chat-approval-card__detail-chrome">
                      <span className="chat-approval-card__detail-kind">
                        {approval.risk === 'command' ? 'shell' : approval.toolName || 'payload'}
                      </span>
                      <button
                        type="button"
                        className="chat-approval-card__copy-btn"
                        aria-label={copiedDetail ? t('copiedDetailAria') : t('copyDetailAria')}
                        onClick={() => void handleCopyDetail()}
                      >
                        {copiedDetail ? (
                          <>
                            <Check size={11} aria-hidden="true" />
                            <span>{t('copied')}</span>
                          </>
                        ) : (
                          <>
                            <Copy size={11} aria-hidden="true" />
                            <span>{t('copy')}</span>
                          </>
                        )}
                      </button>
                    </div>
                    <div className="chat-approval-card__detail-body">
                      {approval.risk === 'command' ? (
                        <span className="chat-approval-card__detail-prompt" aria-hidden="true">
                          $
                        </span>
                      ) : null}
                      <code
                        className="chat-approval-card__detail"
                        data-testid="chat-approval-detail"
                        tabIndex={0}
                      >
                        {approval.detail}
                      </code>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <button
                type="button"
                className="chat-approval-card__preview-trigger"
                data-testid="chat-approval-detail-preview"
                onClick={() => setDetailsExpanded(true)}
              >
                <span className="chat-approval-card__preview-code">
                  {summarizeDetailPreview(approval.detail, isDiff, locale)}
                </span>
                <span className="chat-approval-card__preview-cue">
                  <span>{isDiff ? t('viewDiff') : t('inspect')}</span>
                  <ChevronDown size={12} aria-hidden="true" />
                </span>
              </button>
            )
          ) : null}
        </div>
      </div>

      <footer className="chat-approval-card__actions">
        <div className="chat-approval-card__primary-group" ref={menuContainerRef}>
          {isSensitive ? (
            <>
              <button
                type="button"
                disabled={isLocked}
                onClick={() => handleChooseDecision('allowOnce')}
                className="chat-approval-card__allow-btn chat-approval-card__allow-btn--solo"
              >
                <Check size={13} strokeWidth={2.4} aria-hidden="true" />
                <span>{allowLabel || t('approveOnce')}</span>
              </button>
              {canAllowAllRiskyCommands ? (
                <button
                  type="button"
                  disabled={isLocked}
                  title={t('allowAllCommandsInChatHint')}
                  data-testid="chat-approval-allow-all-commands"
                  onClick={() => handleChooseDecision('allowRiskyCommandsForSession')}
                  className="chat-approval-card__allow-all-btn"
                >
                  <CheckCheck size={13} strokeWidth={2.2} aria-hidden="true" />
                  <span>{t('allowAllCommandsInChat')}</span>
                </button>
              ) : null}
            </>
          ) : (
            <div className="chat-approval-card__split">
              <button
                type="button"
                disabled={isLocked}
                onClick={() => handleChooseDecision('allowOnce')}
                className="chat-approval-card__allow-btn"
              >
                <Check size={13} strokeWidth={2.4} aria-hidden="true" />
                <span>{allowLabel || t('allow')}</span>
              </button>
              <button
                ref={scopeTriggerRef}
                type="button"
                disabled={isLocked}
                aria-haspopup="menu"
                aria-expanded={scopeMenuOpen}
                aria-label={t('moreAllowOptionsAria')}
                data-testid="chat-approval-scope-trigger"
                className="chat-approval-card__split-caret"
                onClick={() => setScopeMenuOpen((prev) => !prev)}
              >
                <ChevronDown size={13} aria-hidden="true" />
              </button>
            </div>
          )}

          {scopeMenuOpen && !isSensitive ? (
            <motion.div
              ref={scopeMenuRef}
              className="chat-approval-card__scope-menu"
              role="menu"
              aria-label={t('approvalScopeOptionsAria')}
              data-testid="chat-approval-scope-menu"
              initial={{ opacity: 0, y: 4, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={tweens.reveal}
            >
              <button
                type="button"
                role="menuitem"
                disabled={isLocked}
                className="chat-approval-card__scope-item"
                onClick={() => handleChooseDecision('allowOnce')}
              >
                <span className="chat-approval-card__scope-icon" aria-hidden="true">
                  <Check size={12} />
                </span>
                <span className="chat-approval-card__scope-copy">
                  <span className="chat-approval-card__scope-label">{t('allowOnce')}</span>
                  <span className="chat-approval-card__scope-hint">
                    {t('allowOnceHint')}
                  </span>
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={isLocked}
                className="chat-approval-card__scope-item"
                onClick={() => handleChooseDecision('allowForSession')}
              >
                <span className="chat-approval-card__scope-icon" aria-hidden="true">
                  <Clock size={12} />
                </span>
                <span className="chat-approval-card__scope-copy">
                  <span className="chat-approval-card__scope-label">{t('allowForSession')}</span>
                  <span className="chat-approval-card__scope-hint">
                    {t('allowForSessionHint')}
                  </span>
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={isLocked}
                className="chat-approval-card__scope-item"
                onClick={() => handleChooseDecision('alwaysAllow')}
              >
                <span className="chat-approval-card__scope-icon" aria-hidden="true">
                  <ShieldCheck size={12} />
                </span>
                <span className="chat-approval-card__scope-copy">
                  <span className="chat-approval-card__scope-label">{t('alwaysAllow')}</span>
                  <span className="chat-approval-card__scope-hint">
                    {t('alwaysAllowHint')}
                  </span>
                </span>
              </button>
            </motion.div>
          ) : null}
        </div>

        <div className="chat-approval-card__secondary-group">
          <button
            type="button"
            disabled={isLocked}
            onClick={() => handleChooseDecision('deny')}
            className="chat-approval-card__deny-btn"
          >
            {denyLabel || t('deny')}
          </button>
          <button
            type="button"
            disabled={isLocked}
            onClick={() => handleChooseDecision('denyAndStop')}
            className="chat-approval-card__stop-btn"
          >
            {t('denyAndStop')}
          </button>
        </div>
      </footer>
    </motion.section>
  );
};

export interface ChatApprovalSlimBarProps {
  approval: ApprovalRequest;
  busy?: boolean;
  disabled?: boolean;
  flushTop?: boolean;
  onDecision(decision: ApprovalDecision, requestId: string): void;
  onJumpToCard?: () => void;
}

export const ChatApprovalSlimBar: React.FC<ChatApprovalSlimBarProps> = ({
  approval,
  busy = false,
  disabled = false,
  flushTop = false,
  onDecision,
  onJumpToCard,
}) => {
  const { t } = useMessages(chatViewCoreMessages);
  const isLocked = busy || disabled;
  const isSensitive = Boolean(approval.sensitiveGate?.matchedModules?.length);
  const highRisk = isHighRisk(approval.risk);
  const titleText = approval.title || approval.toolName;

  return (
    <motion.div
      className={`chat-approval-slim${flushTop ? ' chat-approval-slim--flush' : ''}${
        isSensitive
          ? ' chat-approval-slim--sensitive'
          : highRisk
            ? ' chat-approval-slim--high-risk'
            : ''
      }`}
      role="status"
      aria-label={t('pendingApprovalAria', { title: titleText })}
      data-testid="chat-approval-slim-bar"
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={tweens.reveal}
    >
      <div className="chat-approval-slim__info">
        <span className="chat-approval-slim__dot" aria-hidden="true" />
        <span className="chat-approval-slim__label">
          {isSensitive ? t('sensitiveGate') : t('riskApprovalNeeded')}
        </span>
        <span className="chat-approval-slim__title" title={titleText}>
          {titleText}
        </span>
      </div>
      <div className="chat-approval-slim__actions">
        <button
          type="button"
          disabled={isLocked}
          className="chat-approval-slim__btn chat-approval-slim__btn--primary"
          onClick={() => onDecision('allowOnce', approval.id)}
        >
          {isSensitive ? t('approveOnce') : t('allow')}
        </button>
        <button
          type="button"
          disabled={isLocked}
          className="chat-approval-slim__btn"
          onClick={() => onDecision('deny', approval.id)}
        >
          {t('deny')}
        </button>
        {onJumpToCard ? (
          <button
            type="button"
            className="chat-approval-slim__btn chat-approval-slim__btn--ghost"
            data-testid="chat-approval-slim-jump"
            onClick={onJumpToCard}
          >
            <ArrowDown size={12} aria-hidden="true" />
            <span>{t('view')}</span>
          </button>
        ) : null}
      </div>
    </motion.div>
  );
};
