import React, { useCallback, useEffect, useMemo } from 'react';
import type {
  ChatProviderModelOption,
  GlobalDefaultAccessMode,
  SubagentOverridePolicy,
} from '../../../lib/ipc/chat';
import { SelectMenu, type SelectMenuRow } from '../../ui/SelectMenu';
import { SegmentedIndicator } from '../../ui/SegmentedIndicator';
import { BrandLogo, getEngineDisplayName } from '../agents/engineMetadata';
import { BrowserDelegationRow } from './BrowserDelegationRow';
import { PlusIcon, RefreshCwIcon, TrashIcon } from './icons';
import { HarnessSection } from './HarnessSection';
import { SubagentsFreeLaneSection } from './SubagentsFreeLaneSection';
import { WorkspaceBackendSection } from './WorkspaceBackendSection';
import { useMessages } from '../../../lib/i18n';
import { settingsRuntimeMessages } from '../../../lib/i18n/messages/settingsRuntime';
import {
  AUTO_SENTINEL,
  CUSTOM_MODEL_SENTINEL,
  DEFAULT_EFFORT_LEVELS,
  HEAVY_PROCESS_LIMIT_OPTIONS,
  emptyRoleDraft,
  providerStatusLabel,
  useSubagentsTabState,
} from './useSubagentsTabState';

export { resetSubagentsTabCacheForTest } from './useSubagentsTabState';

export const SubagentsTab: React.FC = () => {
  const { locale, t } = useMessages(settingsRuntimeMessages);
  const {
    settings,
    providers,
    roles,
    workspacePath,
    loading,
    saving,
    appliedAccessStatus,
    runtimeSettings,
    savingRuntime,
    workspaces,
    workspacePolicies,
    savingWorkspaceId,
    gateDiagnostics,
    freeLaneBudget,
    freeTokensInput,
    freeMinutesInput,
    freeUsdInput,
    savingFreeBudget,
    freeBudgetStatus,
    error,
    setError,
    selectedProvider,
    setSelectedProvider,
    providerModels,
    loadingModels,
    selectedModel,
    setSelectedModel,
    customModel,
    setCustomModel,
    selectedEffort,
    setSelectedEffort,
    orchestratorProvider,
    orchestratorModels,
    loadingOrchestratorModels,
    roleDraft,
    setRoleDraft,
    fetchModelsForProvider,
    persistRuntimeSettings,
    handlePolicyChange,
    activeAccessMode,
    handleAccessModeChange,
    handleApplyAccessModeToExisting,
    handleToggleWorkspaceAutoCommit,
    resolvedModelInput,
    handleAddStackEntry,
    handleToggleEntry,
    handleRemoveEntry,
    handleDefaultDelegationSelect,
    handleBrowserDelegationSelect,
    handleOrchestratorProviderSelect,
    handleOrchestratorModelSelect,
    handleOrchestratorEffortSelect,
    handleSaveRoleDraft,
    handleDeleteRole,
    onFreeTokensChange,
    onFreeMinutesChange,
    onFreeUsdChange,
    handleSaveFreeLaneBudget,
  } = useSubagentsTabState(t('subagentsRoleSlugRequired'));

  const gateDiagnosticSummary = useMemo(() => {
    if (!gateDiagnostics) return null;
    const askEntries = Object.entries(gateDiagnostics.asksByLayer).filter(([, count]) => count > 0);
    const clampEntries = Object.entries(gateDiagnostics.providerClampsByProvider).filter(
      ([, count]) => count > 0
    );
    const totalAsks = askEntries.reduce((sum, [, count]) => sum + count, 0);
    const totalClamps = clampEntries.reduce((sum, [, count]) => sum + count, 0);
    if (totalAsks === 0 && totalClamps === 0) return null;
    return { askEntries, clampEntries, totalAsks, totalClamps };
  }, [gateDiagnostics]);

  const policyOptions = useMemo<
    Array<{
      id: SubagentOverridePolicy;
      label: string;
      description: string;
    }>
  >(
    () => [
      {
        id: 'allow',
        label: t('commonAllow'),
        description: t('subagentsPolicyAllowDesc'),
      },
      {
        id: 'ask',
        label: t('subagentsPolicyAskLabel'),
        description: t('subagentsPolicyAskDesc'),
      },
      {
        id: 'strict',
        label: t('subagentsPolicyStrictLabel'),
        description: t('subagentsPolicyStrictDesc'),
      },
    ],
    [t]
  );

  const accessModeOptions = useMemo<
    Array<{
      id: GlobalDefaultAccessMode;
      label: string;
      description: string;
    }>
  >(
    () => [
      {
        id: 'fullAccess',
        label: t('subagentsAccessFullLabel'),
        description: t('subagentsAccessFullDesc'),
      },
      {
        id: 'acceptEdits',
        label: t('subagentsAccessAcceptEditsLabel'),
        description: t('subagentsAccessAcceptEditsDesc'),
      },
      {
        id: 'readOnly',
        label: t('subagentsAccessReadOnlyLabel'),
        description: t('subagentsAccessReadOnlyDesc'),
      },
    ],
    [t]
  );

  const providerRows: SelectMenuRow[] = useMemo(
    () =>
      providers.map((p) => ({
        id: p.provider,
        title: getEngineDisplayName(p.provider),
        detail: `${providerStatusLabel(p.state, locale)}${
          p.modelCount > 0 ? ` · ${t('subagentsProviderModelsCount', { status: '', count: p.modelCount }).replace(/^ · /, '')}` : ''
        }`,
        badge: providerStatusLabel(p.state, locale),
        engine: p.provider,
      })),
    [providers, locale, t]
  );

  const buildEffortRows = useCallback(
    (modelMeta: ChatProviderModelOption | null): SelectMenuRow[] => {
      const explicitlyNoEffort = modelMeta?.supportsEffort === false;
      const levels = explicitlyNoEffort
        ? []
        : modelMeta?.effortLevels && modelMeta.effortLevels.length > 0
          ? modelMeta.effortLevels
          : DEFAULT_EFFORT_LEVELS;
      return [
        {
          id: AUTO_SENTINEL,
          title: t('subagentsEffortProviderDefault'),
          detail: t('subagentsEffortProviderDefaultDesc'),
        },
        ...levels.map((level) => ({ id: level, title: level })),
      ];
    },
    [t]
  );

  const selectedModelMeta = useMemo(
    () => providerModels.find((m) => m.id === selectedModel) ?? null,
    [providerModels, selectedModel]
  );

  const effortOptions = useMemo(
    () => buildEffortRows(selectedModelMeta),
    [buildEffortRows, selectedModelMeta]
  );

  useEffect(() => {
    if (
      selectedEffort !== AUTO_SENTINEL &&
      !effortOptions.some((option) => option.id === selectedEffort)
    ) {
      setSelectedEffort(AUTO_SENTINEL);
    }
  }, [effortOptions, selectedEffort]);

  const modelRows: SelectMenuRow[] = useMemo(() => {
    const rows: SelectMenuRow[] = providerModels.map((m) => ({
      id: m.id,
      title: m.label || m.name || m.id,
      detail: m.name && m.name !== m.id ? m.id : undefined,
      badge: m.defaultEffort
        ? t('subagentsModelDefaultEffortBadge', { effort: m.defaultEffort })
        : undefined,
    }));
    rows.push({
      id: CUSTOM_MODEL_SENTINEL,
      title: t('subagentsCustomModelTitle'),
      detail: t('subagentsCustomModelDetail'),
      ruleBefore: rows.length > 0,
    });
    return rows;
  }, [providerModels, t]);

  const defaultDelegationRows: SelectMenuRow[] = useMemo(() => {
    const rows: SelectMenuRow[] = [
      {
        id: AUTO_SENTINEL,
        title: t('commonAutomatic'),
        detail: t('subagentsAutoDesc'),
      },
    ];
    for (const entry of settings.stack.filter((s) => s.enabled)) {
      rows.push({
        id: `${entry.provider}::${entry.model}`,
        title: `${getEngineDisplayName(entry.provider)} · ${entry.model}`,
        detail: entry.effort
          ? t('browserDelegationEffortDetail', { effort: entry.effort })
          : t('browserDelegationStackDetail'),
        badge: 'Stack',
        engine: entry.provider,
      });
    }
    if (settings.stack.length === 0) {
      const existingKeys = new Set(rows.map((r) => r.id.toLowerCase()));
      for (const p of providers) {
        for (const sample of p.sampleModels) {
          const key = `${p.provider}::${sample}`;
          if (existingKeys.has(key.toLowerCase())) continue;
          rows.push({
            id: key,
            title: `${getEngineDisplayName(p.provider)} · ${sample}`,
            detail: t('subagentsConnectedStatus', {
              status: providerStatusLabel(p.state, locale).toLowerCase(),
            }),
            engine: p.provider,
          });
        }
      }
    }
    return rows;
  }, [settings.stack, providers, locale, t]);

  const activeDefaultValue = settings.defaultDelegation
    ? `${settings.defaultDelegation.provider}::${settings.defaultDelegation.model}`
    : AUTO_SENTINEL;

  const activeDefaultLabel = settings.defaultDelegation
    ? `${getEngineDisplayName(settings.defaultDelegation.provider)} · ${settings.defaultDelegation.model}`
    : t('commonAutomatic');

  const orchestratorProviderRows: SelectMenuRow[] = useMemo(
    () => [
      {
        id: AUTO_SENTINEL,
        title: t('commonAutomatic'),
        detail: t('subagentsOrchestratorAutoDesc'),
      },
      ...providers.map((p) => ({
        id: p.provider,
        title: getEngineDisplayName(p.provider),
        detail: providerStatusLabel(p.state, locale),
        engine: p.provider,
      })),
    ],
    [providers, locale, t]
  );

  const activeOrchestratorModelValue =
    settings.defaultOrchestrator?.provider === orchestratorProvider
      ? settings.defaultOrchestrator.model
      : '';

  const orchestratorModelRows: SelectMenuRow[] = useMemo(() => {
    const rows: SelectMenuRow[] = orchestratorModels.map((m) => ({
      id: m.id,
      title: m.label || m.name || m.id,
      detail: m.name && m.name !== m.id ? m.id : undefined,
      badge: m.defaultEffort
        ? t('subagentsModelDefaultEffortBadge', { effort: m.defaultEffort })
        : undefined,
    }));
    if (
      activeOrchestratorModelValue &&
      !rows.some((r) => r.id.toLowerCase() === activeOrchestratorModelValue.toLowerCase())
    ) {
      rows.unshift({
        id: activeOrchestratorModelValue,
        title: activeOrchestratorModelValue,
      });
    }
    return rows;
  }, [orchestratorModels, activeOrchestratorModelValue, t]);

  const selectedOrchestratorModelMeta = useMemo(
    () => orchestratorModels.find((m) => m.id === activeOrchestratorModelValue) ?? null,
    [orchestratorModels, activeOrchestratorModelValue]
  );

  const orchestratorEffortRows = useMemo(
    () => buildEffortRows(selectedOrchestratorModelMeta),
    [buildEffortRows, selectedOrchestratorModelMeta]
  );

  const activeOrchestratorModelLabel = loadingOrchestratorModels
    ? t('subagentsLoadingModels')
    : selectedOrchestratorModelMeta?.label ||
      selectedOrchestratorModelMeta?.name ||
      activeOrchestratorModelValue ||
      t('subagentsChooseModel');

  const activePolicyMeta =
    policyOptions.find((opt) => opt.id === settings.overridePolicy) ?? policyOptions[0];

  const activeAccessMeta =
    accessModeOptions.find((opt) => opt.id === activeAccessMode) ?? accessModeOptions[0];

  const roleProviderRows: SelectMenuRow[] = useMemo(
    () => [
      {
        id: AUTO_SENTINEL,
        title: t('subagentsRoleProviderInherit'),
        detail: t('subagentsRoleProviderInheritDesc'),
      },
      ...providers.map((p) => ({
        id: p.provider,
        title: getEngineDisplayName(p.provider),
        detail: providerStatusLabel(p.state, locale),
        engine: p.provider,
      })),
    ],
    [providers, locale, t]
  );

  const roleWorkspaceRows: SelectMenuRow[] = useMemo(
    () => [
      {
        id: AUTO_SENTINEL,
        title: t('subagentsRoleWorkspaceDefault'),
        detail: t('subagentsRoleWorkspaceDefaultDesc'),
      },
      { id: 'inherit', title: 'inherit', detail: t('subagentsRoleWorkspaceInheritDesc') },
      { id: 'share', title: 'share', detail: t('subagentsRoleWorkspaceShareDesc') },
      { id: 'branch', title: 'branch', detail: t('subagentsRoleWorkspaceBranchDesc') },
    ],
    [t]
  );

  const roleEffortRows: SelectMenuRow[] = useMemo(
    () => [
      {
        id: AUTO_SENTINEL,
        title: t('subagentsRoleEffortDefault'),
        detail: t('subagentsRoleEffortDefaultDesc'),
      },
      ...DEFAULT_EFFORT_LEVELS.map((level) => ({ id: level, title: level })),
    ],
    [t]
  );

  return (
    <>
      {error && (
        <div className="subagent-settings__error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="ghost-button subagent-settings__dismiss"
            onClick={() => setError(null)}
          >
            {t('commonDismiss')}
          </button>
        </div>
      )}

      {/* 1. Override Policy & Default Lightweight Delegation */}
      <section className="settings-group" aria-labelledby="settings-subagents-policy-title">
        <h2 id="settings-subagents-policy-title" className="settings-group__title">
          {t('subagentsPolicyGroupTitle')}
        </h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('subagentsStackOverrideTitle')}</h3>
              <p>{activePolicyMeta.description}</p>
            </div>
            <div className="settings-row__control">
              <fieldset aria-label={t('subagentsStackOverrideTitle')} className="ui-segmented">
                {policyOptions.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={settings.overridePolicy === option.id}
                    className="ui-segmented__item"
                    disabled={saving || loading}
                    onClick={() => handlePolicyChange(option.id)}
                  >
                    {settings.overridePolicy === option.id && (
                      <SegmentedIndicator group="settings-subagents-policy" />
                    )}
                    <span>{option.label}</span>
                  </button>
                ))}
              </fieldset>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('subagentsDefaultAccessTitle')}</h3>
              <p>{activeAccessMeta.description}</p>
              {appliedAccessStatus && (
                <p className="settings-note">{appliedAccessStatus}</p>
              )}
            </div>
            <div className="settings-row__control subagent-settings__access-controls">
              <fieldset aria-label={t('subagentsDefaultAccessTitle')} className="ui-segmented">
                {accessModeOptions.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={activeAccessMode === option.id}
                    className="ui-segmented__item"
                    disabled={saving || loading}
                    onClick={() => handleAccessModeChange(option.id)}
                  >
                    {activeAccessMode === option.id && (
                      <SegmentedIndicator group="settings-subagents-access-mode" />
                    )}
                    <span>{option.label}</span>
                  </button>
                ))}
              </fieldset>
              <button
                type="button"
                className="ghost-button"
                disabled={saving || loading}
                onClick={handleApplyAccessModeToExisting}
              >
                {t('subagentsApplyAccessExistingBtn')}
              </button>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('subagentsDefaultModelTitle')}</h3>
              <p>{t('subagentsDefaultModelDesc')}</p>
            </div>
            <div className="settings-row__control settings-row__control--menu">
              <SelectMenu
                label={t('subagentsDefaultModelTitle')}
                variant="field"
                className="settings-select"
                searchable
                value={activeDefaultValue}
                triggerLabel={activeDefaultLabel}
                triggerEngine={settings.defaultDelegation?.provider}
                rows={defaultDelegationRows}
                disabled={saving || loading}
                onSelect={handleDefaultDelegationSelect}
              />
            </div>
          </div>

          <BrowserDelegationRow
            settings={settings}
            providers={providers}
            disabled={saving || loading}
            onSelect={handleBrowserDelegationSelect}
          />

          <div className="ui-card__row settings-row settings-row--stacked">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('subagentsOrchestratorTitle')}</h3>
              <p>{t('subagentsOrchestratorDesc')}</p>
            </div>
            <div className="subagent-settings__builder">
              <div
                className={
                  orchestratorProvider === AUTO_SENTINEL
                    ? 'subagent-settings__builder-field subagent-settings__builder-field--compact'
                    : 'subagent-settings__builder-field'
                }
              >
                <SelectMenu
                  label={t('subagentsOrchestratorProviderLabel')}
                  variant="field"
                  className="settings-select"
                  value={orchestratorProvider}
                  triggerEngine={
                    orchestratorProvider === AUTO_SENTINEL ? undefined : orchestratorProvider
                  }
                  triggerLabel={
                    orchestratorProvider === AUTO_SENTINEL
                      ? t('commonAutomatic')
                      : getEngineDisplayName(orchestratorProvider)
                  }
                  rows={orchestratorProviderRows}
                  disabled={saving || loading}
                  onSelect={handleOrchestratorProviderSelect}
                />
              </div>

              {orchestratorProvider !== AUTO_SENTINEL && (
                <div className="subagent-settings__builder-field subagent-settings__builder-field--wide">
                  <SelectMenu
                    label={t('subagentsOrchestratorModelLabel')}
                    variant="field"
                    className="settings-select"
                    searchable
                    value={activeOrchestratorModelValue}
                    triggerLabel={activeOrchestratorModelLabel}
                    rows={orchestratorModelRows}
                    disabled={saving || loading}
                    onSelect={handleOrchestratorModelSelect}
                  />
                </div>
              )}

              {orchestratorProvider !== AUTO_SENTINEL &&
                Boolean(activeOrchestratorModelValue) &&
                orchestratorEffortRows.length > 1 && (
                  <div className="subagent-settings__builder-field">
                    <SelectMenu
                      label={t('subagentsOrchestratorEffortLabel')}
                      variant="field"
                      className="settings-select"
                      value={settings.defaultOrchestrator?.effort || AUTO_SENTINEL}
                      triggerLabel={
                        settings.defaultOrchestrator?.effort
                          ? t('subagentsEffortValue', { effort: settings.defaultOrchestrator.effort })
                          : t('subagentsEffortDefaultValue')
                      }
                      rows={orchestratorEffortRows}
                      disabled={saving || loading}
                      onSelect={handleOrchestratorEffortSelect}
                    />
                  </div>
                )}
            </div>
          </div>
        </div>
      </section>

      {/* 1b. Per-Workspace Routine Local Commit & Merge Opt-In */}
      <section
        className="settings-group"
        aria-labelledby="settings-subagents-workspace-autonomy-title"
      >
        <h2
          id="settings-subagents-workspace-autonomy-title"
          className="settings-group__title"
        >
          {t('subagentsWorkspaceAutoCommitGroupTitle')}
        </h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <p>{t('subagentsWorkspaceAutoCommitDesc')}</p>
            </div>
          </div>

          {workspaces.length === 0 ? (
            <div className="ui-card__row settings-row">
              <div className="settings-row__copy">
                <p>{t('subagentsWorkspaceAutoCommitEmpty')}</p>
              </div>
            </div>
          ) : (
            workspaces.map((ws) => {
              const enabled = Boolean(
                workspacePolicies.workspaces[ws.id]?.allowRoutineAutoLocalCommitMerge
              );
              const isBusy = savingWorkspaceId !== null;
              return (
                <div key={ws.id} className="ui-card__row settings-row">
                  <div className="settings-row__copy">
                    <h3 className="settings-row__title">
                      <span>{ws.displayName || ws.id}</span>
                      {!ws.available && (
                        <span className="subagent-settings__chip">
                          {t('subagentsWorkspaceUnavailableBadge')}
                        </span>
                      )}
                    </h3>
                    <p>
                      {enabled
                        ? t('subagentsWorkspaceAutoCommitEnabled')
                        : t('subagentsWorkspaceAutoCommitDisabled')}
                    </p>
                  </div>
                  <div className="settings-row__control">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={enabled}
                      aria-label={t('subagentsWorkspaceAutoCommitToggleAria', {
                        name: ws.displayName || ws.id,
                      })}
                      data-testid={`workspace-auto-commit-toggle-${ws.id}`}
                      className="ui-switch"
                      disabled={isBusy}
                      onClick={() => void handleToggleWorkspaceAutoCommit(ws.id, !enabled)}
                    >
                      <span aria-hidden="true" className="ui-switch__knob" />
                    </button>
                  </div>
                </div>
              );
            })
          )}

          {gateDiagnosticSummary && (
            <div
              className="ui-card__row settings-row settings-row--stacked"
              data-testid="autonomy-gate-diagnostics"
            >
              <div className="subagent-settings__section-head">
                <h3 className="settings-row__title">{t('subagentsGateDiagnosticsTitle')}</h3>
                <span className="subagent-settings__hint">
                  {t('subagentsGateDiagnosticsSummary', {
                    asks: gateDiagnosticSummary.totalAsks,
                    clamps: gateDiagnosticSummary.totalClamps,
                  })}
                </span>
              </div>
              <div className="subagent-settings__builder">
                {gateDiagnosticSummary.askEntries.map(([layer, count]) => (
                  <span key={`ask-${layer}`} className="subagent-settings__chip">
                    {t('subagentsGateDiagnosticsAskChip', {
                      layer: layer.replace(/_/g, ' '),
                      count,
                    })}
                  </span>
                ))}
                {gateDiagnosticSummary.clampEntries.map(([provider, count]) => (
                  <span key={`clamp-${provider}`} className="subagent-settings__chip">
                    {t('subagentsGateDiagnosticsClampChip', { provider, count })}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* 2. Curated Model Stack */}
      <section className="settings-group" aria-labelledby="settings-subagents-stack-title">
        <div className="subagent-settings__section-head">
          <h2 id="settings-subagents-stack-title" className="settings-group__title">
            {t('subagentsStackGroupTitle', {
              count: settings.stack.filter((s) => s.enabled).length,
            })}
          </h2>
          <span className="subagent-settings__hint">
            {t('subagentsStackHint')}
          </span>
        </div>

        <div className="ui-card">
          {loading && settings.stack.length === 0 ? (
            <div className="ui-card__row settings-row" data-testid="subagents-stack-loading">
              <div className="settings-row__copy">
                <h3 className="settings-row__title">{t('subagentsStackLoadingTitle')}</h3>
                <p>{t('subagentsStackLoadingDesc')}</p>
              </div>
            </div>
          ) : settings.stack.length === 0 ? (
            <div className="ui-card__row settings-row">
              <div className="settings-row__copy">
                <h3 className="settings-row__title">{t('subagentsStackEmptyTitle')}</h3>
                <p>{t('subagentsStackEmptyDesc')}</p>
              </div>
            </div>
          ) : (
            settings.stack.map((entry, idx) => (
              <div key={`${entry.provider}:${entry.model}`} className="ui-card__row settings-row">
                <div className="settings-row__copy">
                  <h3 className="settings-row__title">
                    <BrandLogo engine={entry.provider} size={14} />
                    <span>{getEngineDisplayName(entry.provider)}</span>
                    <code className="subagent-settings__code">{entry.model}</code>
                    {entry.effort && (
                      <span className="subagent-settings__chip">{entry.effort}</span>
                    )}
                  </h3>
                  <p>
                    {t('subagentsStackEntryProvider', { provider: entry.provider })}
                    {entry.enabled
                      ? t('subagentsStackEntryActive')
                      : t('subagentsStackEntryPaused')}
                  </p>
                </div>
                <div className="settings-row__control">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={entry.enabled}
                    aria-label={t('subagentsToggleEntryAria', {
                      provider: entry.provider,
                      model: entry.model,
                    })}
                    className="ui-switch"
                    disabled={saving || loading}
                    onClick={() => handleToggleEntry(idx)}
                  >
                    <span aria-hidden="true" className="ui-switch__knob" />
                  </button>
                  <button
                    type="button"
                    className="ghost-button subagent-settings__icon-btn"
                    aria-label={t('subagentsRemoveEntryAria', {
                      provider: entry.provider,
                      model: entry.model,
                    })}
                    title={t('subagentsRemoveFromStackTitle')}
                    disabled={saving || loading}
                    onClick={() => handleRemoveEntry(idx)}
                  >
                    <TrashIcon size={14} />
                  </button>
                </div>
              </div>
            ))
          )}

          <div className="ui-card__row settings-row settings-row--stacked">
            <div className="subagent-settings__builder">
              <div className="subagent-settings__builder-field">
                <SelectMenu
                  label={t('subagentsProviderLabel')}
                  variant="field"
                  className="settings-select"
                  value={selectedProvider}
                  triggerEngine={selectedProvider || undefined}
                  triggerLabel={
                    selectedProvider
                      ? getEngineDisplayName(selectedProvider)
                      : t('subagentsLoadingModels')
                  }
                  rows={providerRows}
                  disabled={saving || loading}
                  onSelect={(id) => {
                    setSelectedProvider(id);
                    setCustomModel('');
                    setSelectedEffort(AUTO_SENTINEL);
                  }}
                />
              </div>

              <div className="subagent-settings__builder-field subagent-settings__builder-field--wide">
                <SelectMenu
                  label={t('subagentsModelLabel')}
                  variant="field"
                  className="settings-select"
                  searchable
                  value={selectedModel}
                  triggerLabel={
                    loadingModels
                      ? t('subagentsLoadingModels')
                      : selectedModel === CUSTOM_MODEL_SENTINEL
                        ? customModel.trim() || t('subagentsCustomModelTitle')
                        : selectedModelMeta?.label ||
                          selectedModelMeta?.name ||
                          selectedModel
                  }
                  rows={modelRows}
                  disabled={saving || loading}
                  onSelect={(id) => setSelectedModel(id)}
                />
              </div>

              <button
                type="button"
                className="ghost-button subagent-settings__icon-btn"
                aria-label={t('subagentsRefreshModelsAria')}
                title={t('subagentsRefreshModelsTitle')}
                disabled={loadingModels || saving || loading}
                onClick={() => void fetchModelsForProvider(selectedProvider, true)}
              >
                <RefreshCwIcon size={13} />
              </button>

              <div className="subagent-settings__builder-field">
                <SelectMenu
                  label={t('subagentsEffortLabel')}
                  variant="field"
                  className="settings-select"
                  value={selectedEffort}
                  triggerLabel={
                    selectedEffort === AUTO_SENTINEL
                      ? t('subagentsEffortDefaultValue')
                      : t('subagentsEffortValue', { effort: selectedEffort })
                  }
                  rows={effortOptions}
                  disabled={saving || loading}
                  onSelect={(id) => setSelectedEffort(id)}
                />
              </div>

              <button
                type="button"
                className="primary-button subagent-settings__add-btn"
                disabled={!resolvedModelInput || saving || loading}
                onClick={handleAddStackEntry}
              >
                <PlusIcon size={13} />
                <span>{t('subagentsAddToStack')}</span>
              </button>
            </div>

            {selectedModel === CUSTOM_MODEL_SENTINEL && (
              <div className="subagent-settings__custom-row">
                <input
                  type="text"
                  className="ui-field subagent-settings__input"
                  aria-label={t('subagentsCustomModelAria')}
                  placeholder={t('subagentsCustomModelPlaceholder', {
                    provider: selectedProvider
                      ? getEngineDisplayName(selectedProvider)
                      : t('subagentsProviderLabel'),
                  })}
                  value={customModel}
                  disabled={saving || loading}
                  onChange={(e) => setCustomModel(e.target.value)}
                />
              </div>
            )}
          </div>
        </div>
      </section>

      {/* 3. Role Profiles (.md) */}
      <section className="settings-group" aria-labelledby="settings-subagents-roles-title">
        <div className="subagent-settings__section-head">
          <h2 id="settings-subagents-roles-title" className="settings-group__title">
            {t('subagentsRolesGroupTitle', { count: roles.length })}
          </h2>
          {!roleDraft && (
            <button
              type="button"
              className="secondary-button subagent-settings__new-role-btn"
              disabled={saving || loading}
              onClick={() => setRoleDraft(emptyRoleDraft(workspacePath ? 'workspace' : 'global'))}
            >
              <PlusIcon size={13} />
              <span>{t('subagentsNewRole')}</span>
            </button>
          )}
        </div>

        {roleDraft && (
          <div className="ui-card">
            <div className="ui-card__row settings-row settings-row--stacked">
              <div className="subagent-settings__role-form">
                <div className="subagent-settings__role-row">
                  <div className="subagent-settings__field-group">
                    <label className="subagent-settings__label" htmlFor="role-slug-input">
                      {t('subagentsRoleSlugLabel')}
                    </label>
                    <input
                      id="role-slug-input"
                      type="text"
                      className="ui-field subagent-settings__input"
                      placeholder="fast-reviewer"
                      value={roleDraft.slug}
                      disabled={roleDraft.editingExisting || saving}
                      onChange={(e) =>
                        setRoleDraft((prev) => (prev ? { ...prev, slug: e.target.value } : prev))
                      }
                    />
                  </div>

                  <div className="subagent-settings__field-group">
                    <span className="subagent-settings__label">{t('subagentsRoleScopeLabel')}</span>
                    <fieldset aria-label={t('subagentsRoleScopeAria')} className="ui-segmented">
                      <button
                        type="button"
                        className="ui-segmented__item"
                        aria-pressed={roleDraft.scope === 'global'}
                        disabled={roleDraft.editingExisting || saving}
                        onClick={() =>
                          setRoleDraft((prev) => (prev ? { ...prev, scope: 'global' } : prev))
                        }
                      >
                        {roleDraft.scope === 'global' && (
                          <SegmentedIndicator group="settings-subagents-role-scope" />
                        )}
                        <span>{t('subagentsRoleScopeGlobal')}</span>
                      </button>
                      <button
                        type="button"
                        className="ui-segmented__item"
                        aria-pressed={roleDraft.scope === 'workspace'}
                        disabled={roleDraft.editingExisting || !workspacePath || saving}
                        title={
                          workspacePath
                            ? t('subagentsRoleScopeWorkspaceSaveTitle', { workspacePath })
                            : t('subagentsRoleScopeWorkspaceMissingTitle')
                        }
                        onClick={() =>
                          setRoleDraft((prev) => (prev ? { ...prev, scope: 'workspace' } : prev))
                        }
                      >
                        {roleDraft.scope === 'workspace' && (
                          <SegmentedIndicator group="settings-subagents-role-scope" />
                        )}
                        <span>{t('subagentsRoleScopeWorkspace')}</span>
                      </button>
                    </fieldset>
                  </div>
                </div>

                <div className="subagent-settings__role-row">
                  <div className="subagent-settings__field-group">
                    <span className="subagent-settings__label">{t('subagentsProviderLabel')}</span>
                    <SelectMenu
                      label={t('subagentsRoleProviderLabel')}
                      variant="field"
                      className="settings-select"
                      value={roleDraft.provider || AUTO_SENTINEL}
                      triggerLabel={
                        roleDraft.provider
                          ? getEngineDisplayName(roleDraft.provider)
                          : t('subagentsRoleProviderInherit')
                      }
                      triggerEngine={roleDraft.provider || undefined}
                      rows={roleProviderRows}
                      disabled={saving}
                      onSelect={(id) =>
                        setRoleDraft((prev) =>
                          prev
                            ? {
                                ...prev,
                                provider: id === AUTO_SENTINEL ? '' : id,
                                command:
                                  id === AUTO_SENTINEL
                                    ? prev.command === prev.provider || prev.command === 'auto'
                                      ? ''
                                      : prev.command
                                    : !prev.command ||
                                        prev.command === prev.provider ||
                                        prev.command === 'auto'
                                      ? id
                                      : prev.command,
                              }
                            : prev
                        )
                      }
                    />
                  </div>

                  <div className="subagent-settings__field-group">
                    <label className="subagent-settings__label" htmlFor="role-command-input">
                      {t('subagentsRoleCommandLabel')}
                    </label>
                    <input
                      id="role-command-input"
                      type="text"
                      className="ui-field subagent-settings__input"
                      placeholder={roleDraft.provider || t('subagentsRoleCommandPlaceholder')}
                      value={roleDraft.command === 'auto' && !roleDraft.provider ? '' : roleDraft.command}
                      disabled={saving}
                      onChange={(e) =>
                        setRoleDraft((prev) => (prev ? { ...prev, command: e.target.value } : prev))
                      }
                    />
                  </div>

                  <div className="subagent-settings__field-group">
                    <label className="subagent-settings__label" htmlFor="role-model-input">
                      {t('subagentsRoleModelLabel')}
                    </label>
                    <input
                      id="role-model-input"
                      type="text"
                      className="ui-field subagent-settings__input"
                      placeholder={t('subagentsRoleModelPlaceholder')}
                      value={roleDraft.model}
                      disabled={saving}
                      onChange={(e) =>
                        setRoleDraft((prev) => (prev ? { ...prev, model: e.target.value } : prev))
                      }
                    />
                  </div>

                  <div className="subagent-settings__field-group">
                    <span className="subagent-settings__label">{t('subagentsEffortLabel')}</span>
                    <SelectMenu
                      label={t('subagentsRoleEffortLabel')}
                      variant="field"
                      className="settings-select"
                      value={roleDraft.effort || AUTO_SENTINEL}
                      triggerLabel={roleDraft.effort || t('commonDefault')}
                      rows={roleEffortRows}
                      disabled={saving}
                      onSelect={(id) =>
                        setRoleDraft((prev) =>
                          prev ? { ...prev, effort: id === AUTO_SENTINEL ? '' : id } : prev
                        )
                      }
                    />
                  </div>

                  <div className="subagent-settings__field-group">
                    <span className="subagent-settings__label">{t('subagentsRoleWorkspaceModeLabel')}</span>
                    <SelectMenu
                      label={t('subagentsRoleWorkspaceModeAria')}
                      variant="field"
                      className="settings-select"
                      value={roleDraft.workspace || AUTO_SENTINEL}
                      triggerLabel={roleDraft.workspace || 'inherit'}
                      rows={roleWorkspaceRows}
                      disabled={saving}
                      onSelect={(id) =>
                        setRoleDraft((prev) =>
                          prev ? { ...prev, workspace: id === AUTO_SENTINEL ? '' : id } : prev
                        )
                      }
                    />
                  </div>
                </div>

                <div className="subagent-settings__field-group">
                  <label className="subagent-settings__label" htmlFor="role-desc-input">
                    {t('subagentsRoleDescLabel')}
                  </label>
                  <input
                    id="role-desc-input"
                    type="text"
                    className="ui-field subagent-settings__input"
                    placeholder={t('subagentsRoleDescPlaceholder')}
                    value={roleDraft.description}
                    disabled={saving}
                    onChange={(e) =>
                      setRoleDraft((prev) =>
                        prev ? { ...prev, description: e.target.value } : prev
                      )
                    }
                  />
                </div>

                <div className="subagent-settings__field-group">
                  <label className="subagent-settings__label" htmlFor="role-body-input">
                    {t('subagentsRoleBodyLabel')}
                  </label>
                  <textarea
                    id="role-body-input"
                    rows={4}
                    className="ui-field ui-field--area subagent-settings__textarea"
                    placeholder={t('subagentsRoleBodyPlaceholder')}
                    value={roleDraft.body}
                    disabled={saving}
                    onChange={(e) =>
                      setRoleDraft((prev) => (prev ? { ...prev, body: e.target.value } : prev))
                    }
                  />
                </div>

                <div className="subagent-settings__role-actions">
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={saving}
                    onClick={() => setRoleDraft(null)}
                  >
                    {t('commonCancel')}
                  </button>
                  <button
                    type="button"
                    className="primary-button"
                    disabled={saving || !roleDraft.slug.trim()}
                    onClick={() => void handleSaveRoleDraft()}
                  >
                    {t('subagentsSaveRole')}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        <div className="ui-card">
          {roles.length === 0 ? (
            <div className="ui-card__row settings-row">
              <div className="settings-row__copy">
                <h3 className="settings-row__title">{t('subagentsRolesEmptyTitle')}</h3>
                <p>{t('subagentsRolesEmptyDesc')}</p>
              </div>
            </div>
          ) : (
            roles.map((role) => (
              <div key={`${role.scope}:${role.slug}`} className="ui-card__row settings-row">
                <div className="settings-row__copy">
                  <h3 className="settings-row__title">
                    {role.provider && <BrandLogo engine={role.provider} size={14} />}
                    <code className="subagent-settings__code">{role.slug}</code>
                    <span className="subagent-settings__chip">{role.scope}</span>
                    {role.model && <span className="subagent-settings__chip">{role.model}</span>}
                    {role.workspace && (
                      <span className="subagent-settings__chip">{role.workspace}</span>
                    )}
                  </h3>
                  <p>
                    {role.description || role.body || role.path}
                  </p>
                </div>
                <div className="settings-row__control">
                  <button
                    type="button"
                    className="secondary-button subagent-settings__role-btn"
                    disabled={saving || loading}
                    onClick={() =>
                      setRoleDraft({
                        editingExisting: true,
                        scope: role.scope === 'workspace' ? 'workspace' : 'global',
                        slug: role.slug,
                        command: role.command,
                        description: role.description ?? '',
                        provider: role.provider ?? '',
                        model: role.model ?? '',
                        effort: role.effort ?? '',
                        workspace: role.workspace ?? '',
                        body: role.body ?? '',
                      })
                    }
                  >
                    {t('commonEdit')}
                  </button>
                  <button
                    type="button"
                    className="ghost-button subagent-settings__icon-btn"
                    aria-label={t('subagentsDeleteRoleAria', { slug: role.slug })}
                    title={t('subagentsDeleteRoleTitle')}
                    disabled={saving || loading}
                    onClick={() => void handleDeleteRole(role)}
                  >
                    <TrashIcon size={14} />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      {/* 4. Runtime Execution Engine & Resource Controls */}
      <section className="settings-group" aria-labelledby="settings-subagents-runtime-title">
        <h2 id="settings-subagents-runtime-title" className="settings-group__title">
          {t('subagentsRuntimeGroupTitle')}
        </h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">
                {t('subagentsFastLaneTitle')}
              </h3>
              <p>{t('subagentsFastLaneDesc')}</p>
            </div>
            <div className="settings-row__control">
              <button
                type="button"
                role="switch"
                aria-checked={runtimeSettings.fastLaneEnabled}
                aria-label={t('subagentsFastLaneTitle')}
                className="ui-switch"
                disabled={savingRuntime}
                onClick={() =>
                  void persistRuntimeSettings({
                    ...runtimeSettings,
                    fastLaneEnabled: !runtimeSettings.fastLaneEnabled,
                  })
                }
              >
                <span aria-hidden="true" className="ui-switch__knob" />
              </button>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('subagentsMcpHubTitle')}</h3>
              <p>{t('subagentsMcpHubDesc')}</p>
            </div>
            <div className="settings-row__control">
              <button
                type="button"
                role="switch"
                aria-checked={runtimeSettings.mcpHttpHubEnabled}
                aria-label={t('subagentsMcpHubTitle')}
                className="ui-switch"
                disabled={savingRuntime}
                onClick={() =>
                  void persistRuntimeSettings({
                    ...runtimeSettings,
                    mcpHttpHubEnabled: !runtimeSettings.mcpHttpHubEnabled,
                  })
                }
              >
                <span aria-hidden="true" className="ui-switch__knob" />
              </button>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('subagentsHeavyLimitTitle')}</h3>
              <p>{t('subagentsHeavyLimitDesc')}</p>
            </div>
            <div className="settings-row__control">
              <fieldset
                aria-label={t('subagentsHeavyLimitTitle')}
                className="ui-segmented"
              >
                {HEAVY_PROCESS_LIMIT_OPTIONS.map((limit) => {
                  const active = runtimeSettings.maxHeavyProcesses === limit;
                  return (
                    <button
                      key={limit}
                      type="button"
                      aria-pressed={active}
                      className="ui-segmented__item"
                      style={{ minWidth: '42px' }}
                      disabled={savingRuntime}
                      onClick={() => {
                        if (limit === runtimeSettings.maxHeavyProcesses) return;
                        void persistRuntimeSettings({
                          ...runtimeSettings,
                          maxHeavyProcesses: limit,
                        });
                      }}
                    >
                      {active && <SegmentedIndicator group="settings-subagents-heavy-limit" />}
                      <span>{limit}</span>
                    </button>
                  );
                })}
              </fieldset>
            </div>
          </div>
        </div>
      </section>

      {/* 5. Workspace Isolation Engine */}
      <WorkspaceBackendSection workspacePath={workspacePath} />

      {/* 6. Free-Lane Daily Budget */}
      <SubagentsFreeLaneSection
        freeLaneBudget={freeLaneBudget}
        freeTokensInput={freeTokensInput}
        freeMinutesInput={freeMinutesInput}
        freeUsdInput={freeUsdInput}
        savingFreeBudget={savingFreeBudget}
        freeBudgetStatus={freeBudgetStatus}
        onTokensChange={onFreeTokensChange}
        onMinutesChange={onFreeMinutesChange}
        onUsdChange={onFreeUsdChange}
        onSave={handleSaveFreeLaneBudget}
      />

      {/* 6. Kite Harness & External Hosts */}
      <HarnessSection />
    </>
  );
};
