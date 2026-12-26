import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SelectMenu, type SelectMenuRow } from '../../ui/SelectMenu';
import { useMessages } from '../../../lib/i18n';
import { settingsCoreMessages } from '../../../lib/i18n/messages/settingsCore';
import {
  clampAutoArchiveDays,
  DEFAULT_AUTO_ARCHIVE_SETTINGS,
  getChatAutoArchiveSettings,
  isPresetAutoArchiveDays,
  MAX_AUTO_ARCHIVE_INACTIVE_DAYS,
  MIN_AUTO_ARCHIVE_INACTIVE_DAYS,
  previewChatAutoArchive,
  runChatAutoArchiveNow,
  setChatAutoArchiveSettings,
  type AutoArchivePreview,
  type ChatAutoArchiveSettings,
} from '../../../lib/ipc/autoArchiveSettings';

const CUSTOM_OPTION_ID = 'custom';
const CUSTOM_INPUT_DEBOUNCE_MS = 300;

export interface AutoArchiveSectionProps {
  onOpenArchivedChats?: () => void;
}

export function AutoArchiveSection({ onOpenArchivedChats }: AutoArchiveSectionProps) {
  const { t } = useMessages(settingsCoreMessages);
  const [settings, setSettings] = useState<ChatAutoArchiveSettings>(() => ({
    ...DEFAULT_AUTO_ARCHIVE_SETTINGS,
  }));
  const [isCustomMode, setIsCustomMode] = useState<boolean>(false);
  const [customDaysInput, setCustomDaysInput] = useState<string>(
    String(DEFAULT_AUTO_ARCHIVE_SETTINGS.inactiveDays)
  );
  const [preview, setPreview] = useState<AutoArchivePreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState<boolean>(false);
  const [sweeping, setSweeping] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const previewReqSeqRef = useRef<number>(0);
  const debounceTimerRef = useRef<number | null>(null);
  const settingsRef = useRef<ChatAutoArchiveSettings>(settings);
  settingsRef.current = settings;

  const refreshPreview = useCallback(async (inactiveDays: number) => {
    const seq = ++previewReqSeqRef.current;
    setPreviewLoading(true);
    try {
      const next = await previewChatAutoArchive({ inactiveDays });
      if (previewReqSeqRef.current === seq) {
        setPreview(next);
      }
    } catch (err) {
      console.warn('[AutoArchiveSection] preview_chat_auto_archive failed:', err);
      if (previewReqSeqRef.current === seq) {
        setPreview(null);
      }
    } finally {
      if (previewReqSeqRef.current === seq) {
        setPreviewLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    let alive = true;
    void getChatAutoArchiveSettings()
      .then((resolved) => {
        if (!alive) return;
        setSettings(resolved);
        setCustomDaysInput(String(resolved.inactiveDays));
        setIsCustomMode(!isPresetAutoArchiveDays(resolved.inactiveDays));
        if (resolved.enabled) {
          void refreshPreview(resolved.inactiveDays);
        }
      })
      .catch((err) => {
        console.warn('[AutoArchiveSection] get_chat_auto_archive_settings failed:', err);
      });
    return () => {
      alive = false;
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
    };
  }, [refreshPreview]);

  useEffect(() => {
    const handleThreadsChanged = () => {
      const current = settingsRef.current;
      if (current.enabled) {
        void refreshPreview(current.inactiveDays);
      }
    };
    window.addEventListener('kite:threads-changed', handleThreadsChanged);
    return () => {
      window.removeEventListener('kite:threads-changed', handleThreadsChanged);
    };
  }, [refreshPreview]);

  const presetRows: SelectMenuRow[] = useMemo(
    () => [
      { id: '7', title: t('chatAutoArchivePreset7d') },
      { id: '14', title: t('chatAutoArchivePreset14d') },
      { id: '30', title: t('chatAutoArchivePreset30d') },
      { id: '60', title: t('chatAutoArchivePreset60d') },
      { id: '90', title: t('chatAutoArchivePreset90d') },
      { id: CUSTOM_OPTION_ID, title: t('chatAutoArchivePresetCustom') },
    ],
    [t]
  );

  const selectedPresetId =
    isCustomMode || !isPresetAutoArchiveDays(settings.inactiveDays)
      ? CUSTOM_OPTION_ID
      : String(settings.inactiveDays);

  const selectedPresetLabel =
    selectedPresetId === CUSTOM_OPTION_ID
      ? `${settings.inactiveDays} ${t('chatAutoArchiveCustomDaysUnit')}`
      : presetRows.find((r) => r.id === selectedPresetId)?.title ??
        t('chatAutoArchivePreset30d');

  const persistPatch = useCallback(
    async (
      patch: Partial<ChatAutoArchiveSettings>,
      previous: ChatAutoArchiveSettings
    ) => {
      setErrorMessage(null);
      try {
        const persisted = await setChatAutoArchiveSettings(patch);
        settingsRef.current = persisted;
        setSettings(persisted);
        if (persisted.enabled) {
          void refreshPreview(persisted.inactiveDays);
        }
      } catch (err) {
        console.warn('[AutoArchiveSection] set_chat_auto_archive_settings failed:', err);
        settingsRef.current = previous;
        setSettings(previous);
        setCustomDaysInput(String(previous.inactiveDays));
        setErrorMessage(t('chatAutoArchiveSaveError'));
      }
    },
    [refreshPreview, t]
  );

  const handleToggleEnabled = () => {
    const previous = settings;
    const nextEnabled = !previous.enabled;
    const next = { ...previous, enabled: nextEnabled };
    setSettings(next);
    setStatusMessage(null);
    setErrorMessage(null);
    if (!nextEnabled) {
      setPreview(null);
    }
    void persistPatch({ enabled: nextEnabled }, previous);
  };

  const handleSelectPreset = (id: string) => {
    setStatusMessage(null);
    setErrorMessage(null);
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (id === CUSTOM_OPTION_ID) {
      setIsCustomMode(true);
      setCustomDaysInput(String(settings.inactiveDays));
      return;
    }
    const parsed = Number.parseInt(id, 10);
    if (!Number.isFinite(parsed) || parsed < MIN_AUTO_ARCHIVE_INACTIVE_DAYS) return;
    const previous = settings;
    const clamped = clampAutoArchiveDays(parsed);
    setIsCustomMode(false);
    setCustomDaysInput(String(clamped));
    setSettings({ ...previous, inactiveDays: clamped });
    void persistPatch({ inactiveDays: clamped }, previous);
  };

  const commitCustomDays = useCallback(
    (rawValue: string) => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      const parsed = Number.parseInt(rawValue.trim(), 10);
      if (!Number.isFinite(parsed)) {
        setCustomDaysInput(String(settingsRef.current.inactiveDays));
        return;
      }
      const clamped = clampAutoArchiveDays(parsed);
      setCustomDaysInput(String(clamped));
      const previous = settingsRef.current;
      if (clamped === previous.inactiveDays) {
        if (previous.enabled) {
          void refreshPreview(clamped);
        }
        return;
      }
      const next = { ...previous, inactiveDays: clamped };
      settingsRef.current = next;
      setSettings(next);
      void persistPatch({ inactiveDays: clamped }, previous);
    },
    [persistPatch, refreshPreview]
  );

  const handleCustomDaysChange = (value: string) => {
    setCustomDaysInput(value);
    setStatusMessage(null);
    setErrorMessage(null);
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const parsed = Number.parseInt(value.trim(), 10);
    if (
      !Number.isFinite(parsed) ||
      parsed < MIN_AUTO_ARCHIVE_INACTIVE_DAYS ||
      parsed > MAX_AUTO_ARCHIVE_INACTIVE_DAYS
    ) {
      return;
    }
    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      commitCustomDays(String(parsed));
    }, CUSTOM_INPUT_DEBOUNCE_MS);
  };

  const handleArchiveNow = async () => {
    if (sweeping) return;
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    let effectiveDays = settingsRef.current.inactiveDays;
    if (isCustomMode) {
      const parsed = Number.parseInt(customDaysInput.trim(), 10);
      if (Number.isFinite(parsed)) {
        effectiveDays = clampAutoArchiveDays(parsed);
      }
    }
    setSweeping(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const result = await runChatAutoArchiveNow({
        inactiveDays: effectiveDays,
      });
      if (result.archivedCount === 0) {
        setStatusMessage(t('chatAutoArchiveResultNone'));
      } else if (result.archivedCount === 1) {
        setStatusMessage(t('chatAutoArchiveResultOne'));
      } else {
        setStatusMessage(t('chatAutoArchiveResultMany', { count: result.archivedCount }));
      }
      if (result.archivedCount > 0) {
        window.dispatchEvent(new CustomEvent('kite:threads-changed'));
      }
      await refreshPreview(effectiveDays);
    } catch (err) {
      console.warn('[AutoArchiveSection] run_chat_auto_archive_now failed:', err);
      setErrorMessage(t('chatAutoArchiveRunError'));
    } finally {
      setSweeping(false);
    }
  };

  const previewCopy = useMemo(() => {
    if (!settings.enabled) {
      return t('chatAutoArchiveArchivedOnlyDetail');
    }
    if (previewLoading && !preview) {
      return t('chatAutoArchivePreviewLoading');
    }
    if (!preview || preview.totalCount === 0) {
      return t('chatAutoArchivePreviewNone');
    }
    if (preview.sidebarCount > 0 && preview.agentCount > 0) {
      return t('chatAutoArchivePreviewSplit', {
        total: preview.totalCount,
        sidebar: preview.sidebarCount,
        agent: preview.agentCount,
      });
    }
    if (preview.totalCount === 1) {
      return t('chatAutoArchivePreviewOne');
    }
    return t('chatAutoArchivePreviewMany', { count: preview.totalCount });
  }, [preview, previewLoading, settings.enabled, t]);

  const showCustomDaysRow =
    settings.enabled && (isCustomMode || !isPresetAutoArchiveDays(settings.inactiveDays));
  const archiveNowDisabled =
    sweeping || previewLoading || !preview || preview.totalCount === 0;

  return (
    <section className="settings-group" aria-labelledby="settings-chat-auto-archive">
      <h2 id="settings-chat-auto-archive" className="settings-group__title">
        {t('chatAutoArchiveSection')}
      </h2>
      <div className="ui-card">
        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">{t('chatAutoArchiveToggleTitle')}</h3>
            <p>{t('chatAutoArchiveToggleDetail')}</p>
          </div>
          <div className="settings-row__control">
            <button
              type="button"
              role="switch"
              aria-checked={settings.enabled}
              aria-label={t('chatAutoArchiveToggleAria')}
              data-testid="auto-archive-enabled-switch"
              className="ui-switch"
              onClick={handleToggleEnabled}
            >
              <span aria-hidden="true" className="ui-switch__knob" />
            </button>
          </div>
        </div>

        {settings.enabled && (
          <div className="ui-card__row settings-row" data-testid="auto-archive-days-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('chatAutoArchiveAfterTitle')}</h3>
              <p>{t('chatAutoArchiveAfterDetail')}</p>
            </div>
            <div className="settings-row__control settings-row__control--menu">
              <SelectMenu
                label={t('chatAutoArchiveAfterTitle')}
                variant="field"
                className="settings-select"
                value={selectedPresetId}
                triggerLabel={selectedPresetLabel}
                rows={presetRows}
                onSelect={handleSelectPreset}
              />
            </div>
          </div>
        )}

        {showCustomDaysRow && (
          <div className="ui-card__row settings-row" data-testid="auto-archive-custom-days-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('chatAutoArchiveCustomDaysTitle')}</h3>
              <p>{t('chatAutoArchiveCustomDaysDetail')}</p>
            </div>
            <div className="settings-row__control">
              <div className="settings-custom-days">
                <input
                  type="number"
                  min={MIN_AUTO_ARCHIVE_INACTIVE_DAYS}
                  max={MAX_AUTO_ARCHIVE_INACTIVE_DAYS}
                  step={1}
                  inputMode="numeric"
                  className="settings-custom-days__input"
                  aria-label={t('chatAutoArchiveCustomDaysAria')}
                  data-testid="auto-archive-custom-days-input"
                  value={customDaysInput}
                  onChange={(e) => handleCustomDaysChange(e.target.value)}
                  onBlur={(e) => commitCustomDays(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      commitCustomDays(e.currentTarget.value);
                    }
                  }}
                />
                <span className="settings-custom-days__unit">
                  {t('chatAutoArchiveCustomDaysUnit')}
                </span>
              </div>
            </div>
          </div>
        )}

        <div className="ui-card__row settings-row" data-testid="auto-archive-actions-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">
              {settings.enabled
                ? t('chatAutoArchiveCleanupTitle')
                : t('chatAutoArchiveArchivedOnlyTitle')}
            </h3>
            <p data-testid="auto-archive-preview-copy">{previewCopy}</p>
            {statusMessage && (
              <div
                className="settings-inline-status"
                role="status"
                data-testid="auto-archive-status"
              >
                {statusMessage}
              </div>
            )}
            {errorMessage && (
              <div
                className="settings-inline-status settings-inline-status--error"
                role="alert"
                data-testid="auto-archive-error"
              >
                {errorMessage}
              </div>
            )}
          </div>
          <div className="settings-row__control settings-row__control--actions">
            {settings.enabled && (
              <button
                type="button"
                className="secondary-button settings-action-btn"
                data-testid="auto-archive-run-now-btn"
                disabled={archiveNowDisabled}
                onClick={() => void handleArchiveNow()}
              >
                {sweeping
                  ? t('chatAutoArchiveRunningButton')
                  : t('chatAutoArchiveRunNowButton')}
              </button>
            )}
            {onOpenArchivedChats && (
              <button
                type="button"
                className="secondary-button settings-action-btn"
                data-testid="auto-archive-open-modal-btn"
                onClick={onOpenArchivedChats}
              >
                {t('chatAutoArchiveViewArchivedButton')}
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
