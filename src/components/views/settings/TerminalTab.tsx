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
import {
  applyThemeCustomizationsToDocument,
  readThemeCustomizations,
  sanitizeThemeCustomizations,
  writeThemeCustomizations,
} from '../../../lib/themeCustomizations';
import {
  parseGhosttyTheme,
  parseWarpTheme,
  type ImportedTerminalTheme,
  type TerminalThemeFormat,
} from '../../../lib/terminalUx/terminalThemeImport';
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
  const [importOpen, setImportOpen] = useState(false);
  const [themeFormat, setThemeFormat] = useState<TerminalThemeFormat>('ghostty');
  const [themeName, setThemeName] = useState('');
  const [themeInput, setThemeInput] = useState('');
  const [importFeedback, setImportFeedback] = useState<string | null>(null);

  const parsedTheme = useMemo<ImportedTerminalTheme | null>(() => {
    const trimmed = themeInput.trim();
    if (!trimmed) return null;
    return themeFormat === 'warp'
      ? parseWarpTheme(trimmed, themeName || undefined)
      : parseGhosttyTheme(trimmed, themeName || undefined);
  }, [themeFormat, themeInput, themeName]);

  const handleApplyImportedTheme = useCallback(() => {
    if (!parsedTheme) return;
    const current = readThemeCustomizations();
    const next = sanitizeThemeCustomizations({
      ...current,
      appearanceMode: parsedTheme.mode,
      overrides: {
        ...current.overrides,
        surface: parsedTheme.background,
        ink: parsedTheme.foreground,
        accent: parsedTheme.cursor,
      },
    });
    writeThemeCustomizations(next);
    const applied = applyThemeCustomizationsToDocument(next);
    window.dispatchEvent(
      new CustomEvent('kite:theme-changed', {
        detail: {
          theme: applied.resolvedMode,
          palette: applied.activePalette,
          appearanceMode: next.appearanceMode,
          customizations: next,
          importedTerminalTheme: parsedTheme,
        },
      }),
    );
    setImportFeedback(
      `Applied "${parsedTheme.name}" (${parsedTheme.mode}, contrast ${parsedTheme.contrastRatio.toFixed(1)}:1).`,
    );
  }, [parsedTheme]);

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
            <div className="settings-row__control settings-row__control--actions">
              <fieldset aria-label={t('terminalFontSizeAria')} className="ui-segmented">
                <button
                  type="button"
                  className="ui-segmented__item terminal-font-stepper__btn"
                  disabled={terminalAppearance.fontSize <= 10}
                  onClick={() =>
                    handleUpdateTerminalAppearance({ fontSize: terminalAppearance.fontSize - 1 })
                  }
                  aria-label={t('terminalFontSizeDecreaseAria')}
                >
                  -
                </button>
                <span className="ui-segmented__item terminal-font-stepper__value">
                  {terminalAppearance.fontSize} px
                </span>
                <button
                  type="button"
                  className="ui-segmented__item terminal-font-stepper__btn"
                  disabled={terminalAppearance.fontSize >= 22}
                  onClick={() =>
                    handleUpdateTerminalAppearance({ fontSize: terminalAppearance.fontSize + 1 })
                  }
                  aria-label={t('terminalFontSizeIncreaseAria')}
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

      <section className="settings-group">
        <h2 className="settings-group__title">Import Ghostty / Warp Theme</h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">Import Ghostty / Warp Theme</h3>
              <p>Paste a Ghostty config or Warp YAML theme to preview ANSI swatches and apply contrast-safe colors.</p>
            </div>
            <div className="settings-row__control">
              <button
                type="button"
                className="settings-control ui-button"
                aria-expanded={importOpen}
                onClick={() => setImportOpen((prev) => !prev)}
              >
                {importOpen ? 'Hide' : 'Import'}
              </button>
            </div>
          </div>

          {importOpen ? (
            <div
              className="ui-card__row"
              style={{ display: 'flex', flexDirection: 'column', gap: '12px', alignItems: 'stretch' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <fieldset aria-label="Theme format" className="ui-segmented">
                  <button
                    type="button"
                    className="ui-segmented__item"
                    aria-pressed={themeFormat === 'ghostty'}
                    onClick={() => {
                      setThemeFormat('ghostty');
                      setImportFeedback(null);
                    }}
                  >
                    {themeFormat === 'ghostty' && (
                      <SegmentedIndicator group="settings-terminal-theme-format" />
                    )}
                    <span>Ghostty</span>
                  </button>
                  <button
                    type="button"
                    className="ui-segmented__item"
                    aria-pressed={themeFormat === 'warp'}
                    onClick={() => {
                      setThemeFormat('warp');
                      setImportFeedback(null);
                    }}
                  >
                    {themeFormat === 'warp' && (
                      <SegmentedIndicator group="settings-terminal-theme-format" />
                    )}
                    <span>Warp</span>
                  </button>
                </fieldset>

                <input
                  type="text"
                  aria-label="Imported theme name"
                  placeholder="Optional theme name"
                  value={themeName}
                  onChange={(e) => {
                    setThemeName(e.target.value);
                    setImportFeedback(null);
                  }}
                  style={{
                    flex: '1 1 180px',
                    height: 'var(--vl-control-md)',
                    padding: '0 10px',
                    borderRadius: 'var(--control-radius)',
                    border: '1px solid var(--glass-border)',
                    background: 'var(--glass-field-bg)',
                    color: 'var(--text-primary)',
                    fontSize: 'var(--text-caption)',
                  }}
                />
              </div>

              <textarea
                aria-label="Theme definition"
                value={themeInput}
                onChange={(e) => {
                  setThemeInput(e.target.value);
                  setImportFeedback(null);
                }}
                placeholder={
                  themeFormat === 'warp'
                    ? 'name: My Theme\nbackground: "#1a1b26"\nforeground: "#c0caf5"\naccent: "#7aa2f7"\nterminal_colors:\n  normal:\n    red: "#f7768e"'
                    : 'background = #1a1b26\nforeground = #c0caf5\ncursor-color = #7aa2f7\npalette = 1=#f7768e'
                }
                rows={6}
                style={{
                  width: '100%',
                  padding: '8px 10px',
                  borderRadius: 'var(--control-radius)',
                  border: '1px solid var(--glass-border)',
                  background: 'var(--glass-field-bg)',
                  color: 'var(--text-primary)',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 'var(--text-meta)',
                  resize: 'vertical',
                }}
              />

              {parsedTheme ? (
                <div
                  data-testid="imported-theme-preview"
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '10px',
                    padding: '10px 12px',
                    borderRadius: 'var(--card-radius)',
                    border: '1px solid var(--border-subtle)',
                    backgroundColor: parsedTheme.background,
                    color: parsedTheme.foreground,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: 600, fontSize: 'var(--text-caption)' }}>
                      {parsedTheme.name} ({parsedTheme.format} · {parsedTheme.mode})
                    </span>
                    <span style={{ fontSize: 'var(--text-meta)', opacity: 0.85 }}>
                      Contrast {parsedTheme.contrastRatio.toFixed(2)}:1
                      {parsedTheme.contrastAdjusted ? ' (auto-adjusted)' : ''}
                    </span>
                  </div>

                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                    {[
                      { label: 'BG', color: parsedTheme.background },
                      { label: 'FG', color: parsedTheme.foreground },
                      { label: 'Cursor', color: parsedTheme.cursor },
                      { label: 'Sel', color: parsedTheme.selectionBackground },
                    ].map((swatch) => (
                      <span
                        key={swatch.label}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: 'var(--text-badge)' }}
                      >
                        <span
                          aria-hidden="true"
                          style={{
                            width: '12px',
                            height: '12px',
                            borderRadius: 'var(--vl-radius-xs)',
                            backgroundColor: swatch.color,
                            border: '1px solid var(--border-subtle)',
                          }}
                        />
                        {swatch.label}
                      </span>
                    ))}
                  </div>

                  <div aria-label="ANSI palette swatches" style={{ display: 'grid', gridTemplateColumns: 'repeat(16, minmax(0, 1fr))', gap: '4px' }}>
                    {parsedTheme.ansi.map((hex, index) => (
                      <span
                        key={`${index}-${hex}`}
                        title={`ANSI ${index}: ${hex}`}
                        style={{
                          height: '16px',
                          borderRadius: 'var(--vl-radius-xs)',
                          backgroundColor: hex,
                          border: '1px solid var(--border-subtle)',
                        }}
                      />
                    ))}
                  </div>
                </div>
              ) : null}

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                <span style={{ fontSize: 'var(--text-meta)', color: 'var(--text-muted)' }}>
                  {importFeedback ?? (parsedTheme ? 'Ready to apply imported theme.' : 'Paste theme text to preview swatches.')}
                </span>
                <div style={{ display: 'inline-flex', gap: '8px' }}>
                  <button
                    type="button"
                    className="settings-control ui-button"
                    onClick={() => {
                      setThemeInput('');
                      setThemeName('');
                      setImportFeedback(null);
                    }}
                  >
                    Clear
                  </button>
                  <button
                    type="button"
                    className="settings-control ui-button"
                    disabled={!parsedTheme}
                    onClick={handleApplyImportedTheme}
                    style={{
                      background: parsedTheme ? 'var(--accent)' : undefined,
                      color: parsedTheme ? 'var(--accent-on-fill)' : undefined,
                    }}
                  >
                    Apply Theme
                  </button>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </section>
    </>
  );
};
