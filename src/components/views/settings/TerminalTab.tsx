import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { SelectMenu } from '../../ui/SelectMenu';
import { SegmentedIndicator } from '../../ui/SegmentedIndicator';
import {
  type TerminalAppearancePrefs,
  type TerminalFontFamilyId,
  DEFAULT_TERMINAL_APPEARANCE_PREFS,
  TERMINAL_FONT_OPTIONS,
  TERMINAL_LINE_HEIGHT_PRESETS,
  getTerminalAppearancePrefs,
  setTerminalAppearancePrefs,
  TERMINAL_APPEARANCE_CHANGED_EVENT,
} from '../../../lib/terminalAppearancePrefs';
import {
  type TerminalWebLinksTarget,
  getTerminalWebLinksTarget,
  setTerminalWebLinksTarget,
  TERMINAL_WEB_LINKS_TARGET_CHANGED_EVENT,
} from '../../../lib/terminalLinkNav';
import { readKitePref, writeKitePref } from '../../../lib/kitePrefs';
import { useMessages } from '../../../lib/i18n';
import { settingsRuntimeMessages } from '../../../lib/i18n/messages/settingsRuntime';

export const FONT_FAMILY_ROWS: Array<{ id: string; title: string; detail?: string }> =
  TERMINAL_FONT_OPTIONS.map((f) => ({
    id: f.id,
    title: f.label,
    detail: f.id === 'cascadia' ? 'Por defecto' : undefined,
  }));

export const SHELL_ROWS = [
  { id: 'default', title: 'Por defecto del sistema' },
  { id: 'powershell', title: 'PowerShell' },
  { id: 'cmd', title: 'Símbolo del sistema (CMD)' },
  { id: 'gitbash', title: 'Git Bash' },
  { id: 'wsl', title: 'WSL' },
];

export const TerminalTab: React.FC = () => {
  const { t } = useMessages(settingsRuntimeMessages);
  const [terminalShell, setTerminalShell] = useState<string>(
    () => readKitePref('terminalShell') || 'default'
  );
  const [terminalWebLinksTarget, setTerminalWebLinksTargetState] = useState<TerminalWebLinksTarget>(
    () => getTerminalWebLinksTarget()
  );
  const [terminalAppearance, setTerminalAppearance] = useState<TerminalAppearancePrefs>(
    () => getTerminalAppearancePrefs()
  );

  const fontFamilyRows = useMemo(
    () =>
      TERMINAL_FONT_OPTIONS.map((f) => ({
        id: f.id,
        title: f.id === 'cascadia' ? t('terminalFontCascadiaClassic') : f.label,
        detail: f.id === 'cascadia' ? t('terminalFontDefaultDetail') : undefined,
      })),
    [t]
  );

  const shellRows = useMemo(
    () => [
      { id: 'default', title: t('terminalShellSystemDefault') },
      { id: 'powershell', title: 'PowerShell' },
      { id: 'cmd', title: t('terminalShellCmd') },
      { id: 'gitbash', title: 'Git Bash' },
      { id: 'wsl', title: 'WSL' },
    ],
    [t]
  );

  const lineHeightLabel = useCallback(
    (value: number, fallback: string) => {
      if (Math.abs(value - 1.16) < 0.001) return t('terminalLineHeightClassic');
      if (Math.abs(value - 1.08) < 0.001) return t('terminalLineHeightBalanced');
      if (Math.abs(value - 1.0) < 0.001) return t('terminalLineHeightCompact');
      return fallback;
    },
    [t]
  );

  useEffect(() => {
    const handleTargetChanged = (e: Event) => {
      const custom = e as CustomEvent<TerminalWebLinksTarget>;
      if (custom.detail) {
        setTerminalWebLinksTargetState(custom.detail);
      }
    };
    window.addEventListener(TERMINAL_WEB_LINKS_TARGET_CHANGED_EVENT, handleTargetChanged);
    return () =>
      window.removeEventListener(TERMINAL_WEB_LINKS_TARGET_CHANGED_EVENT, handleTargetChanged);
  }, []);

  useEffect(() => {
    const handleAppearanceChanged = (e: Event) => {
      const custom = e as CustomEvent<TerminalAppearancePrefs>;
      if (custom.detail) {
        setTerminalAppearance(custom.detail);
      }
    };
    window.addEventListener(TERMINAL_APPEARANCE_CHANGED_EVENT, handleAppearanceChanged);
    return () =>
      window.removeEventListener(TERMINAL_APPEARANCE_CHANGED_EVENT, handleAppearanceChanged);
  }, []);

  const handleUpdateTerminalAppearance = useCallback((patch: Partial<TerminalAppearancePrefs>) => {
    const next = setTerminalAppearancePrefs(patch);
    setTerminalAppearance(next);
  }, []);

  const handleTerminalShellChange = (value: string) => {
    setTerminalShell(value);
    writeKitePref('terminalShell', value);
  };

  return (
    <>
      <section className="settings-group">
        <h2 className="settings-group__title">{t('terminalAppearanceTitle')}</h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('terminalRenderEngineTitle')}</h3>
              <p>{t('terminalRenderEngineDesc')}</p>
            </div>
            <div className="settings-row__control">
              <span>GhostGrid · 2D</span>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('terminalFontFamilyTitle')}</h3>
              <p>{t('terminalFontFamilyDesc')}</p>
            </div>
            <div className="settings-row__control settings-row__control--menu">
              <SelectMenu
                label={t('terminalFontFamilyTitle')}
                variant="field"
                className="settings-select"
                value={terminalAppearance.fontFamilyId}
                rows={fontFamilyRows}
                triggerLabel={
                  fontFamilyRows.find((row) => row.id === terminalAppearance.fontFamilyId)?.title ??
                  t('terminalFontCascadiaClassic')
                }
                onSelect={(id: string) =>
                  handleUpdateTerminalAppearance({ fontFamilyId: id as TerminalFontFamilyId })
                }
              />
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('terminalFontSizeTitle')}</h3>
              <p>{t('terminalFontSizeDesc')}</p>
            </div>
            <div className="settings-row__control" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <fieldset aria-label={t('terminalFontSizeAria')} className="ui-segmented">
                <button
                  type="button"
                  className="ui-segmented__item"
                  disabled={terminalAppearance.fontSize <= 10}
                  onClick={() =>
                    handleUpdateTerminalAppearance({ fontSize: terminalAppearance.fontSize - 1 })
                  }
                  aria-label={t('terminalFontSizeDecreaseAria')}
                  style={{ minWidth: '32px', padding: '0 8px' }}
                >
                  -
                </button>
                <span
                  className="ui-segmented__item"
                  style={{
                    minWidth: '56px',
                    cursor: 'default',
                    fontVariantNumeric: 'tabular-nums',
                    fontWeight: 600,
                    userSelect: 'none',
                  }}
                >
                  {terminalAppearance.fontSize} px
                </span>
                <button
                  type="button"
                  className="ui-segmented__item"
                  disabled={terminalAppearance.fontSize >= 22}
                  onClick={() =>
                    handleUpdateTerminalAppearance({ fontSize: terminalAppearance.fontSize + 1 })
                  }
                  aria-label={t('terminalFontSizeIncreaseAria')}
                  style={{ minWidth: '32px', padding: '0 8px' }}
                >
                  +
                </button>
              </fieldset>
              {terminalAppearance.fontSize !== DEFAULT_TERMINAL_APPEARANCE_PREFS.fontSize && (
                <button
                  type="button"
                  className="settings-control ui-button"
                  onClick={() =>
                    handleUpdateTerminalAppearance({
                      fontSize: DEFAULT_TERMINAL_APPEARANCE_PREFS.fontSize,
                    })
                  }
                  title={t('terminalFontSizeResetTitle')}
                >
                  {t('commonReset')}
                </button>
              )}
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('terminalLineHeightTitle')}</h3>
              <p>{t('terminalLineHeightDesc')}</p>
            </div>
            <div className="settings-row__control">
              <fieldset aria-label={t('terminalLineHeightTitle')} className="ui-segmented">
                {TERMINAL_LINE_HEIGHT_PRESETS.map((preset) => {
                  const isSelected =
                    Math.abs(terminalAppearance.lineHeight - preset.value) < 0.001;
                  return (
                    <button
                      key={preset.value}
                      aria-pressed={isSelected}
                      className="ui-segmented__item"
                      onClick={() => handleUpdateTerminalAppearance({ lineHeight: preset.value })}
                      type="button"
                    >
                      {isSelected && (
                        <SegmentedIndicator group="settings-terminal-line-height" />
                      )}
                      <span>{lineHeightLabel(preset.value, preset.label)}</span>
                    </button>
                  );
                })}
              </fieldset>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('terminalCursorStyleTitle')}</h3>
              <p>{t('terminalCursorStyleDesc')}</p>
            </div>
            <div className="settings-row__control">
              <fieldset aria-label={t('terminalCursorStyleTitle')} className="ui-segmented">
                <button
                  aria-pressed={terminalAppearance.cursorStyle === 'bar'}
                  className="ui-segmented__item"
                  onClick={() => handleUpdateTerminalAppearance({ cursorStyle: 'bar' })}
                  type="button"
                >
                  {terminalAppearance.cursorStyle === 'bar' && (
                    <SegmentedIndicator group="settings-terminal-cursor-style" />
                  )}
                  <span>{t('terminalCursorBar')}</span>
                </button>
                <button
                  aria-pressed={terminalAppearance.cursorStyle === 'block'}
                  className="ui-segmented__item"
                  onClick={() => handleUpdateTerminalAppearance({ cursorStyle: 'block' })}
                  type="button"
                >
                  {terminalAppearance.cursorStyle === 'block' && (
                    <SegmentedIndicator group="settings-terminal-cursor-style" />
                  )}
                  <span>{t('terminalCursorBlock')}</span>
                </button>
                <button
                  aria-pressed={terminalAppearance.cursorStyle === 'underline'}
                  className="ui-segmented__item"
                  onClick={() => handleUpdateTerminalAppearance({ cursorStyle: 'underline' })}
                  type="button"
                >
                  {terminalAppearance.cursorStyle === 'underline' && (
                    <SegmentedIndicator group="settings-terminal-cursor-style" />
                  )}
                  <span>{t('terminalCursorUnderline')}</span>
                </button>
              </fieldset>
            </div>
          </div>
        </div>
      </section>

      <section className="settings-group">
        <h2 className="settings-group__title">{t('terminalShellGroupTitle')}</h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('terminalShellDefaultTitle')}</h3>
              <p>{t('terminalShellDefaultDesc')}</p>
            </div>
            <div className="settings-row__control settings-row__control--menu">
              <SelectMenu
                label={t('terminalShellTypeLabel')}
                variant="field"
                className="settings-select"
                value={terminalShell}
                rows={shellRows}
                triggerLabel={
                  shellRows.find((row) => row.id === terminalShell)?.title ??
                  t('terminalShellSystemDefault')
                }
                onSelect={handleTerminalShellChange}
              />
            </div>
          </div>
        </div>
      </section>

      <section className="settings-group">
        <h2 className="settings-group__title">{t('terminalLinksGroupTitle')}</h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('terminalLinksTargetTitle')}</h3>
              <p>{t('terminalLinksTargetDesc')}</p>
            </div>
            <div className="settings-row__control">
              <fieldset aria-label={t('terminalLinksTargetAria')} className="ui-segmented">
                <button
                  aria-pressed={terminalWebLinksTarget === 'internal'}
                  className="ui-segmented__item"
                  onClick={() => {
                    setTerminalWebLinksTargetState('internal');
                    setTerminalWebLinksTarget('internal');
                  }}
                  type="button"
                >
                  {terminalWebLinksTarget === 'internal' && (
                    <SegmentedIndicator group="settings-terminal-links-target" />
                  )}
                  <span>{t('terminalLinksInternal')}</span>
                </button>
                <button
                  aria-pressed={terminalWebLinksTarget === 'external'}
                  className="ui-segmented__item"
                  onClick={() => {
                    setTerminalWebLinksTargetState('external');
                    setTerminalWebLinksTarget('external');
                  }}
                  type="button"
                >
                  {terminalWebLinksTarget === 'external' && (
                    <SegmentedIndicator group="settings-terminal-links-target" />
                  )}
                  <span>{t('terminalLinksExternal')}</span>
                </button>
              </fieldset>
            </div>
          </div>
        </div>
      </section>

      <section className="settings-group">
        <h2 className="settings-group__title">{t('terminalSessionsGroupTitle')}</h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('terminalHostEngineTitle')}</h3>
              <p>{t('terminalHostEngineDesc')}</p>
            </div>
            <div className="settings-row__control">
              <span className="settings-badge" data-tone="running">{t('terminalHostOnline')}</span>
            </div>
          </div>
        </div>
      </section>
    </>
  );
};
