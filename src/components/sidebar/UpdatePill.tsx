import React from 'react';
import {
  UpdateCircularButton as CantoUpdateCircularButton,
  UpdateDetailCard as CantoUpdateDetailCard,
} from '@canto-ui/ui';
import { useAppUpdater, checkSilently } from '../../hooks/useAppUpdater';
import { useMessages } from '../../lib/i18n/react';
import { sidebarNavigationMessages } from '../../lib/i18n/messages/sidebarNavigation';

function formatVersionTag(version?: string | null): string | undefined {
  const trimmed = version?.trim();
  if (!trimmed) return undefined;
  return trimmed.startsWith('v') || trimmed.startsWith('V') ? `v${trimmed.slice(1)}` : `v${trimmed}`;
}

// ============================================================================
// Circular update button
// ============================================================================

export interface UpdateCircularButtonProps {
  onToggleDetails?: () => void;
  isDetailsOpen?: boolean;
}

/**
 * Circular update trigger rendered in the sidebar footer alongside Theme and Settings.
 * Wraps Canto UI's renewed desktop UpdateCircularButton while preserving Kite's
 * updater store, localized tooltips, and click-to-restart behavior.
 */
export const UpdateCircularButton: React.FC<UpdateCircularButtonProps> = ({
  onToggleDetails,
  isDetailsOpen = false,
}) => {
  const { state, restart } = useAppUpdater();
  const { t } = useMessages(sidebarNavigationMessages);

  if (
    state.status === 'idle' ||
    state.status === 'checking' ||
    state.status === 'uptodate'
  ) {
    return null;
  }

  const isError = state.status === 'error';
  const isReady = state.status === 'ready';
  const isDownloading = state.status === 'downloading';
  const version =
    state.status === 'available' ||
    state.status === 'downloading' ||
    state.status === 'ready' ||
    state.status === 'error'
      ? state.version ?? ''
      : '';

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!isError) {
      checkSilently();
    }
    if (isReady && !isDetailsOpen) {
      restart();
      return;
    }
    if (onToggleDetails) {
      onToggleDetails();
    }
  };

  const title = isError
    ? t('updateErrorTitle', {
        message: state.error.message || t('updateErrorDefaultMessage'),
      })
    : isReady
      ? version
        ? t('updateReadyTitleVersion', { version })
        : t('updateReadyTitleNoVersion')
      : isDownloading
        ? state.percent !== null
          ? t('downloadingUpdatePercent', { percent: state.percent })
          : t('downloadingUpdateIndeterminate')
        : t('updateAvailableTitle', { version });

  const statusClass = isReady
    ? 'update-circular-btn--ready'
    : isError
      ? 'update-circular-btn--error'
      : undefined;

  return (
    <>
      <CantoUpdateCircularButton
        data-testid="update-circular-button"
        edition="renewed"
        runtime="desktop"
        status={state.status}
        percent={isDownloading ? state.percent : null}
        label={title}
        title={title}
        className={['canto-kite-scope', statusClass].filter(Boolean).join(' ')}
        onClick={handleClick}
      />
      {isDownloading && state.percent !== null ? (
        <span aria-hidden="true" className="canto-sr-only">
          {state.percent}
        </span>
      ) : null}
    </>
  );
};

// ============================================================================
// Detailed Update Card (Floating above sidebar footer rule)
// ============================================================================

export interface UpdateDetailCardProps {
  isOpen: boolean;
  onClose: () => void;
}

/**
 * Renewed Canto desktop update card displayed above the sidebar footer rule.
 * Shows version progression, 3-stage Fetch -> Verify -> Stage pipeline during
 * download, parsed release highlights, and localized restart/retry CTAs.
 */
export const UpdateDetailCard: React.FC<UpdateDetailCardProps> = ({ isOpen, onClose }) => {
  const { state, currentVersion, updateAndRestart, restart } = useAppUpdater();
  const { t, locale } = useMessages(sidebarNavigationMessages);
  const cardRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (isOpen && state.status !== 'error') {
      checkSilently();
    }
  }, [isOpen, state.status]);

  const closeLabel = t('closeUpdatePanel');
  const closeTitle = t('minimizeUpdatePanelTitle');

  React.useLayoutEffect(() => {
    const closeBtn = cardRef.current?.querySelector<HTMLButtonElement>(
      '[data-slot="update-card-close"]'
    );
    if (closeBtn) {
      closeBtn.setAttribute('aria-label', closeLabel);
      closeBtn.setAttribute('title', closeTitle);
    }
  }, [closeLabel, closeTitle, isOpen, state.status]);

  if (
    !isOpen ||
    state.status === 'idle' ||
    state.status === 'checking' ||
    state.status === 'uptodate'
  ) {
    return null;
  }

  const isError = state.status === 'error';
  const isReady = state.status === 'ready';
  const isDownloading = state.status === 'downloading';
  const rawVersion =
    state.status === 'available' ||
    state.status === 'downloading' ||
    state.status === 'ready' ||
    state.status === 'error'
      ? state.version
      : undefined;
  const rawNotes =
    state.status === 'available' ||
    state.status === 'downloading' ||
    state.status === 'ready' ||
    state.status === 'error'
      ? state.notes
      : undefined;

  const cardTitle = isError
    ? t('updateNotice')
    : isReady
      ? t('updateReady')
      : isDownloading
        ? t('downloading')
        : t('newVersion');

  const actionLabel = isError
    ? t('retryUpdate')
    : isReady
      ? t('restartToUpdate')
      : isDownloading
        ? t('downloadingEllipsis')
        : t('updateAndRestart');

  const transferDetail = isDownloading
    ? state.percent !== null
      ? t('percentDownloadedApplying', { percent: state.percent })
      : t('downloadingInstallingComponents')
    : undefined;

  const resolvedNotes = isError
    ? t('updateInstallFailedRetry', {
        message: state.error.message || t('updateInstallDefaultError'),
      })
    : isDownloading
      ? undefined
      : isReady
        ? rawNotes || t('updateVerifiedRestart')
        : rawNotes || t('newVersionAvailableDesc');

  return (
    <CantoUpdateDetailCard
      ref={cardRef}
      data-testid="update-detail-card"
      edition="renewed"
      runtime="desktop"
      className="canto-kite-scope"
      status={state.status}
      version={formatVersionTag(rawVersion)}
      currentVersion={formatVersionTag(currentVersion)}
      channel={locale === 'es' ? 'Estable' : 'Stable'}
      percent={isDownloading ? state.percent : null}
      transferDetail={transferDetail}
      notes={resolvedNotes}
      title={cardTitle}
      actionLabel={actionLabel}
      secondaryActionLabel={locale === 'es' ? 'Luego' : 'Later'}
      onAction={isReady ? restart : updateAndRestart}
      onClose={onClose}
      style={{ margin: '0 8px 8px', width: 'auto' }}
    />
  );
};

// ============================================================================
// Backward-compatible Standalone Wrapper Component
// ============================================================================

export const UpdatePill: React.FC = () => {
  const [isOpen, setIsOpen] = React.useState(true);
  return <UpdateDetailCard isOpen={isOpen} onClose={() => setIsOpen(false)} />;
};
