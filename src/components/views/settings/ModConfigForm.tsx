import React, { useEffect, useId, useMemo, useState } from 'react';
import { useMessages } from '../../../lib/i18n';
import { settingsCustomizationMessages } from '../../../lib/i18n/messages/settingsCustomization';
import { readModState, writeModState } from '../../../lib/ipc/modCatalog';
import { getModConfig, getModScope, setModConfigValue, setModScope } from '../../../lib/mods/modRuntime';
import { validateModConfigValue } from '../../../lib/mods/modSchema';
import type { KiteModManifest, ModConfigField, ModScope } from '../../../lib/mods/modTypes';
import { SelectMenu } from '../../ui/SelectMenu';
import { readWorkspaceContextInfo } from './TemplateMarketplaceCards';

export interface ModConfigFormProps {
  manifest: KiteModManifest;
  workspaceId?: string | null;
  disabled?: boolean;
}

export const ModConfigForm: React.FC<ModConfigFormProps> = ({
  manifest,
  workspaceId,
  disabled = false,
}) => {
  const { t } = useMessages(settingsCustomizationMessages);
  const formUid = useId();
  const fields = manifest.configSchema ?? [];
  const wsContext = useMemo(() => readWorkspaceContextInfo(), []);
  const resolvedWorkspaceId = workspaceId !== undefined ? workspaceId : wsContext.currentWorkspaceId;
  const workspaceLabel = resolvedWorkspaceId
    ? wsContext.namesById[resolvedWorkspaceId] ?? resolvedWorkspaceId
    : null;

  const [scope, setScopeState] = useState<ModScope>(() => getModScope(manifest.id));
  const targetWs = scope === 'workspace' && resolvedWorkspaceId ? resolvedWorkspaceId : null;

  const [values, setValues] = useState<Record<string, unknown>>(() =>
    getModConfig(manifest.id, manifest, targetWs)
  );
  const [draftInputs, setDraftInputs] = useState<Record<string, string>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [syncErrorKey, setSyncErrorKey] = useState<'modConfigReadErr' | 'modConfigWriteErr' | null>(null);

  useEffect(() => {
    const localSnapshot = getModConfig(manifest.id, manifest, targetWs);
    setValues(localSnapshot);
    setDraftInputs({});
    setFieldErrors({});

    let cancelled = false;
    void readModState(manifest.id, targetWs)
      .then((dto) => {
        if (cancelled || !dto?.values) return;
        const merged: Record<string, unknown> = { ...localSnapshot };
        let changed = false;
        for (const field of fields) {
          if (!(field.key in dto.values)) continue;
          const check = validateModConfigValue(field, dto.values[field.key]);
          if (check.ok && !Object.is(merged[field.key], check.value)) {
            merged[field.key] = check.value;
            setModConfigValue(manifest.id, field.key, check.value, targetWs);
            changed = true;
          }
        }
        if (changed) setValues(merged);
      })
      .catch((err) => {
        console.warn(`[ModConfigForm] Failed reading persisted state for '${manifest.id}':`, err);
        if (!cancelled) setSyncErrorKey('modConfigReadErr');
      });

    return () => {
      cancelled = true;
    };
  }, [manifest, fields, targetWs]);

  if (fields.length === 0) return null;

  const handleScopeChange = (nextScope: ModScope) => {
    if (nextScope === 'workspace' && !resolvedWorkspaceId) return;
    setSyncErrorKey(null);
    setScopeState(nextScope);
    setModScope(manifest.id, nextScope);
  };

  const commitFieldValue = (field: ModConfigField, candidate: unknown) => {
    const check = validateModConfigValue(field, candidate);
    if (!check.ok) {
      setFieldErrors((prev) => ({ ...prev, [field.key]: check.error }));
      return;
    }
    setFieldErrors((prev) => {
      if (!(field.key in prev)) return prev;
      const next = { ...prev };
      delete next[field.key];
      return next;
    });
    setSyncErrorKey(null);

    const nextValues = { ...values, [field.key]: check.value };
    setValues(nextValues);
    setModConfigValue(manifest.id, field.key, check.value, targetWs);

    void writeModState(manifest.id, nextValues, targetWs).catch((err) => {
      console.warn(`[ModConfigForm] Failed writing persisted state for '${manifest.id}':`, err);
      setSyncErrorKey('modConfigWriteErr');
    });
  };

  return (
    <div className="mod-config" data-scope={scope} data-testid={`mod-config-form-${manifest.id}`}>
      <div className="mod-config__scope-row">
        <span className="mod-config__scope-label">{t('modConfigScopeLabel')}</span>
        <div
          aria-label={t('modConfigScopeAria', { name: manifest.name })}
          className="mod-config__scope-group"
          role="group"
        >
          <button
            aria-pressed={scope === 'global'}
            className="mod-config__scope-btn"
            disabled={disabled}
            onClick={() => handleScopeChange('global')}
            type="button"
          >
            {t('modConfigGlobal')}
          </button>
          <button
            aria-pressed={scope === 'workspace'}
            className="mod-config__scope-btn"
            disabled={disabled || !resolvedWorkspaceId}
            onClick={() => handleScopeChange('workspace')}
            title={
              workspaceLabel
                ? t('modConfigWorkspaceTitle', { name: workspaceLabel })
                : t('modConfigWorkspaceDisabledTitle')
            }
            type="button"
          >
            {t('modConfigWorkspace')}
          </button>
        </div>
      </div>

      <div className="mod-config__fields">
        {fields.map((field) => {
          const inputId = `${formUid}-${field.key}`;
          const currentValue = values[field.key] ?? field.defaultValue;
          const fieldError = fieldErrors[field.key];

          if (field.kind === 'boolean') {
            const checked = Boolean(currentValue);
            return (
              <div key={field.key} className="mod-config__row mod-config__row--inline">
                <div className="mod-config__label-group">
                  <span className="mod-config__label">{field.label}</span>
                  {field.description && <span className="mod-config__desc">{field.description}</span>}
                </div>
                <button
                  aria-checked={checked}
                  aria-label={field.label}
                  className="ui-switch mod-config__switch"
                  disabled={disabled}
                  onClick={() => commitFieldValue(field, !checked)}
                  role="switch"
                  type="button"
                >
                  <span aria-hidden="true" className="ui-switch__knob" />
                </button>
              </div>
            );
          }

          if (field.kind === 'enum') {
            const opts = field.options ?? [];
            const selected = String(currentValue);
            return (
              <div key={field.key} className="mod-config__row">
                <div className="mod-config__label-group">
                  <span className="mod-config__label">{field.label}</span>
                  {field.description && <span className="mod-config__desc">{field.description}</span>}
                </div>
                {opts.length <= 3 ? (
                  <div aria-label={field.label} className="mod-config__segmented" role="group">
                    {opts.map((opt) => (
                      <button
                        key={opt.value}
                        aria-pressed={selected === opt.value}
                        className="mod-config__seg-btn"
                        disabled={disabled}
                        onClick={() => commitFieldValue(field, opt.value)}
                        type="button"
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                ) : (
                  <SelectMenu
                    disabled={disabled}
                    label={field.label}
                    onSelect={(nextVal) => commitFieldValue(field, nextVal)}
                    rows={opts.map((opt) => ({ id: opt.value, title: opt.label, selected: selected === opt.value }))}
                    value={selected}
                    variant="field"
                  />
                )}
              </div>
            );
          }

          const isNumber = field.kind === 'number';
          const shown = draftInputs[field.key] ?? String(currentValue ?? '');
          return (
            <div key={field.key} className="mod-config__row">
              <div className="mod-config__label-group">
                <label className="mod-config__label" htmlFor={inputId}>{field.label}</label>
                {field.description && <span className="mod-config__desc">{field.description}</span>}
              </div>
              <input
                className="ui-field mod-config__input"
                disabled={disabled}
                id={inputId}
                max={isNumber ? field.max : undefined}
                maxLength={isNumber ? undefined : field.maxLength}
                min={isNumber ? field.min : undefined}
                onChange={(e) => {
                  const raw = e.target.value;
                  setDraftInputs((prev) => ({ ...prev, [field.key]: raw }));
                  if (isNumber) {
                    const parsed = Number(raw);
                    if (raw.trim() !== '' && Number.isFinite(parsed)) commitFieldValue(field, parsed);
                  } else {
                    commitFieldValue(field, raw);
                  }
                }}
                step={isNumber ? (field.step ?? 1) : undefined}
                type={isNumber ? 'number' : 'text'}
                value={shown}
              />
              {fieldError && <span className="mod-config__error" role="alert">{fieldError}</span>}
            </div>
          );
        })}
      </div>

      {syncErrorKey && (
        <p className="mod-config__error" role="alert">
          {t(syncErrorKey)}
        </p>
      )}
    </div>
  );
};
