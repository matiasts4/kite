import React, { useCallback, useEffect, useState } from 'react';
import {
  getCtxEconomyConfig,
  setCtxEconomyConfig,
  type CtxEconomyConfigResponse,
  type EnvFactsMode,
  type LoopGuardLevel,
  type SetCtxEconomyConfigRequest,
  type ToolPruneMode,
} from '../../../lib/ipc/browser';
import type { CtxEconomyConfigView, FoldMode } from '../../../lib/contextMonitor';
import { isTauriEnvironment } from '../../../lib/ipc';
import { useMessages } from '../../../lib/i18n';
import { settingsRuntimeMessages } from '../../../lib/i18n/messages/settingsRuntime';

type V8EconomyUpdateFields = NonNullable<SetCtxEconomyConfigRequest['updates']> & {
  foldMode?: FoldMode;
  outputSteering?: boolean;
  verbosityLevel?: number;
  effortRouting?: boolean;
  reasoningDrop?: boolean;
  imageRescale?: boolean;
  imageRescaleMaxDim?: number;
};

type V8SetCtxEconomyConfigRequest = Omit<SetCtxEconomyConfigRequest, 'updates'> & {
  updates?: V8EconomyUpdateFields;
};

const DEFAULT_ECONOMY_CONFIG: CtxEconomyConfigView = {
  enabled: true,
  shadow: false,
  loop_guard: 'on',
  loop_guard_level: 'default',
  loop_guard_nudges: 1,
  env_facts: 'envfacts',
  env_facts_propose_every: 3,
  env_facts_max_facts: 4,
  env_facts_max_tokens: 150,
  tool_prune: 'auto',
  tool_prune_evidence: 10,
  tool_prune_min_sessions: 2,
  tool_prune_sessions: 5,
  tool_prune_quiet_minutes: 60,
  history_import: false,
  fold_mode: 'auto',
  output_steering: true,
  verbosity_level: 2,
  effort_routing: true,
  reasoning_drop: true,
  image_rescale: true,
  image_rescale_max_dim: 1280,
};

export interface ContextEconomySectionProps {
  initialState?: CtxEconomyConfigResponse;
  loadEconomyConfig?: () => Promise<CtxEconomyConfigResponse>;
  onUpdateEconomyConfig?: (req: SetCtxEconomyConfigRequest) => Promise<CtxEconomyConfigResponse>;
}

export const ContextEconomySection: React.FC<ContextEconomySectionProps> = ({
  initialState,
  loadEconomyConfig = () => getCtxEconomyConfig(),
  onUpdateEconomyConfig = setCtxEconomyConfig,
}) => {
  const { t } = useMessages(settingsRuntimeMessages);
  const [config, setConfig] = useState<CtxEconomyConfigView>(
    () => (initialState?.config as CtxEconomyConfigView | undefined) ?? DEFAULT_ECONOMY_CONFIG
  );
  const [quietMinutesInput, setQuietMinutesInput] = useState<string>(() =>
    String(initialState?.config?.tool_prune_quiet_minutes ?? 60)
  );
  const [factsCount, setFactsCount] = useState<number>(() => initialState?.facts?.length ?? 0);
  const [prunedCount, setPrunedCount] = useState<number>(
    () => initialState?.toolPrune?.summary?.applied_count ?? initialState?.toolPrune?.appliedTools?.length ?? 0
  );
  const [nudgesCount, setNudgesCount] = useState<number>(() => initialState?.loopGuard?.nudges ?? 0);
  const [saving, setSaving] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const applyResponse = useCallback((res: CtxEconomyConfigResponse | null | undefined) => {
    if (!res?.ok) return;
    if (res.config) {
      setConfig(res.config);
      setQuietMinutesInput(String(res.config.tool_prune_quiet_minutes));
    }
    setFactsCount(res.facts?.length ?? 0);
    setPrunedCount(
      res.toolPrune?.summary?.applied_count ?? res.toolPrune?.appliedTools?.length ?? 0
    );
    setNudgesCount(res.loopGuard?.nudges ?? 0);
  }, []);

  useEffect(() => {
    if (initialState) return;
    if (!isTauriEnvironment()) return;
    let active = true;
    void loadEconomyConfig()
      .then((res) => {
        if (!active) return;
        if (res?.ok) {
          applyResponse(res);
        } else if (res?.error) {
          setErrorMessage(res.error);
        }
      })
      .catch((err) => {
        console.warn('[ContextEconomySection] Failed to load economy config:', err);
        if (active) setErrorMessage(t('ctxEconomyLoadError'));
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sendUpdate = async (req: V8SetCtxEconomyConfigRequest, successMsg: string) => {
    if (saving) return;
    setSaving(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await onUpdateEconomyConfig(req as SetCtxEconomyConfigRequest);
      if (!res?.ok) {
        setErrorMessage(res?.error || t('ctxEconomySaveError'));
        return;
      }
      applyResponse(res);
      setStatusMessage(successMsg);
    } catch (err) {
      console.warn('[ContextEconomySection] Failed to update economy config:', err);
      setErrorMessage(t('ctxEconomySaveError'));
    } finally {
      setSaving(false);
    }
  };

  const loopLevels: Array<{ id: LoopGuardLevel; label: string }> = [
    { id: 'conservative', label: t('ctxEconomyLevelConservative') },
    { id: 'default', label: t('ctxEconomyLevelDefault') },
    { id: 'aggressive', label: t('ctxEconomyLevelAggressive') },
  ];

  const envFactsModes: Array<{ id: EnvFactsMode; label: string }> = [
    { id: 'off', label: t('ctxEconomyEnvFactsOff') },
    { id: 'envfacts', label: t('ctxEconomyEnvFactsZeroLlm') },
    { id: 'on', label: t('ctxEconomyEnvFactsOn') },
  ];

  const toolPruneModes: Array<{ id: ToolPruneMode; label: string }> = [
    { id: 'off', label: t('ctxEconomyToolPruneOff') },
    { id: 'propose', label: t('ctxEconomyToolPrunePropose') },
    { id: 'auto', label: t('ctxEconomyToolPruneAuto') },
  ];

  const foldModes: Array<{ id: FoldMode; label: string }> = [
    { id: 'off', label: t('ctxEconomyFoldOff') },
    { id: 'auto', label: t('ctxEconomyFoldAuto') },
  ];

  const verbosityLevels = [0, 1, 2, 3, 4] as const;
  const activeFoldMode: FoldMode = config.fold_mode ?? config.foldMode ?? 'auto';
  const activeOutputSteering = config.output_steering ?? config.outputSteering ?? true;
  const activeVerbosityLevel = config.verbosity_level ?? config.verbosityLevel ?? 2;
  const activeEffortRouting = config.effort_routing ?? config.effortRouting ?? true;
  const activeReasoningDrop = config.reasoning_drop ?? config.reasoningDrop ?? true;
  const activeImageRescale = config.image_rescale ?? config.imageRescale ?? true;

  return (
    <section className="settings-group" data-testid="settings-context-economy">
      <h2 className="settings-group__title">{t('ctxEconomySectionTitle')}</h2>
      <div className="ui-card">
        <div className="ui-card__row settings-row flex-col items-stretch gap-3">
          <p className="text-xs text-[var(--text-secondary)]">{t('ctxEconomyCardDesc')}</p>

          {errorMessage ? (
            <div className="browser-settings__banner browser-settings__banner--error" role="alert">
              <span>{errorMessage}</span>
            </div>
          ) : null}

          {statusMessage ? (
            <div className="browser-settings__banner" role="status" data-testid="ctx-economy-status">
              <span>{statusMessage}</span>
            </div>
          ) : null}

          {/* Loop Guard */}
          <div className="flex flex-col gap-2 pt-1">
            <div className="flex items-center justify-between gap-3">
              <div className="settings-row__copy">
                <h3 className="settings-row__title">{t('ctxEconomyLoopGuardTitle')}</h3>
                <p>{t('ctxEconomyLoopGuardDesc')}</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={config.loop_guard === 'on'}
                aria-label={t('ctxEconomyLoopGuardTitle')}
                className="ui-switch"
                data-testid="ctx-economy-loop-guard-switch"
                disabled={saving}
                onClick={() =>
                  void sendUpdate(
                    { updates: { loopGuard: config.loop_guard === 'on' ? 'off' : 'on' } },
                    t('ctxEconomySavedNotice')
                  )
                }
              />
            </div>
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t('ctxEconomyLoopLevelLabel')}>
              {loopLevels.map((lvl) => {
                const active = config.loop_guard_level === lvl.id;
                return (
                  <button
                    key={lvl.id}
                    type="button"
                    data-testid={`ctx-economy-loop-level-${lvl.id}`}
                    disabled={saving}
                    onClick={() =>
                      void sendUpdate(
                        { updates: { loopGuardLevel: lvl.id } },
                        t('ctxEconomySavedNotice')
                      )
                    }
                    className={
                      active
                        ? 'chrome-button h-[var(--vl-control-sm)] px-2.5 text-xs border-[var(--accent)] text-[var(--accent)]'
                        : 'chrome-button h-[var(--vl-control-sm)] px-2.5 text-xs'
                    }
                  >
                    {lvl.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Environment Facts */}
          <div className="flex flex-col gap-2 pt-2 border-t border-[var(--glass-inner-border,var(--vl-stroke))]">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('ctxEconomyEnvFactsTitle')}</h3>
              <p>{t('ctxEconomyEnvFactsDesc')}</p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t('ctxEconomyEnvFactsTitle')}>
              {envFactsModes.map((mode) => {
                const active = config.env_facts === mode.id;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    data-testid={`ctx-economy-env-facts-${mode.id}`}
                    disabled={saving}
                    onClick={() =>
                      void sendUpdate({ updates: { envFacts: mode.id } }, t('ctxEconomySavedNotice'))
                    }
                    className={
                      active
                        ? 'chrome-button h-[var(--vl-control-sm)] px-2.5 text-xs border-[var(--accent)] text-[var(--accent)]'
                        : 'chrome-button h-[var(--vl-control-sm)] px-2.5 text-xs'
                    }
                  >
                    {mode.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Tool Pruning */}
          <div className="flex flex-col gap-2 pt-2 border-t border-[var(--glass-inner-border,var(--vl-stroke))]">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('ctxEconomyToolPruneTitle')}</h3>
              <p>{t('ctxEconomyToolPruneDesc')}</p>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t('ctxEconomyToolPruneTitle')}>
                {toolPruneModes.map((mode) => {
                  const active = config.tool_prune === mode.id;
                  return (
                    <button
                      key={mode.id}
                      type="button"
                      data-testid={`ctx-economy-tool-prune-${mode.id}`}
                      disabled={saving}
                      onClick={() =>
                        void sendUpdate(
                          { updates: { toolPrune: mode.id } },
                          t('ctxEconomySavedNotice')
                        )
                      }
                      className={
                        active
                          ? 'chrome-button h-[var(--vl-control-sm)] px-2.5 text-xs border-[var(--accent)] text-[var(--accent)]'
                          : 'chrome-button h-[var(--vl-control-sm)] px-2.5 text-xs'
                      }
                    >
                      {mode.label}
                    </button>
                  );
                })}
              </div>
              <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                <span>{t('ctxEconomyQuietMinutesLabel')}</span>
                <input
                  type="number"
                  min={0}
                  step={5}
                  className="ui-field w-20"
                  data-testid="ctx-economy-quiet-minutes-input"
                  value={quietMinutesInput}
                  onChange={(e) => setQuietMinutesInput(e.target.value)}
                  onBlur={() => {
                    const parsed = Math.max(0, Math.round(Number(quietMinutesInput)));
                    if (Number.isFinite(parsed) && parsed !== config.tool_prune_quiet_minutes) {
                      void sendUpdate(
                        { updates: { toolPruneQuietMinutes: parsed } },
                        t('ctxEconomySavedNotice')
                      );
                    }
                  }}
                />
              </label>
            </div>
          </div>

          {/* Shadow Mode */}
          <div className="flex items-center justify-between gap-3 pt-2 border-t border-[var(--glass-inner-border,var(--vl-stroke))]">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('ctxEconomyShadowTitle')}</h3>
              <p>{t('ctxEconomyShadowDesc')}</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={config.shadow}
              aria-label={t('ctxEconomyShadowTitle')}
              className="ui-switch"
              data-testid="ctx-economy-shadow-switch"
              disabled={saving}
              onClick={() =>
                void sendUpdate({ updates: { shadow: !config.shadow } }, t('ctxEconomySavedNotice'))
              }
            />
          </div>

          {/* Incremental Fold */}
          <div className="flex flex-col gap-2 pt-2 border-t border-[var(--glass-inner-border,var(--vl-stroke))]">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('ctxEconomyFoldModeTitle')}</h3>
              <p>{t('ctxEconomyFoldModeDesc')}</p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t('ctxEconomyFoldModeTitle')}>
              {foldModes.map((mode) => {
                const active = activeFoldMode === mode.id;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    data-testid={`ctx-economy-fold-mode-${mode.id}`}
                    disabled={saving}
                    onClick={() =>
                      void sendUpdate({ updates: { foldMode: mode.id } }, t('ctxEconomySavedNotice'))
                    }
                    className={
                      active
                        ? 'chrome-button h-[var(--vl-control-sm)] px-2.5 text-xs border-[var(--accent)] text-[var(--accent)]'
                        : 'chrome-button h-[var(--vl-control-sm)] px-2.5 text-xs'
                    }
                  >
                    {mode.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Output Steering */}
          <div className="flex flex-col gap-2 pt-2 border-t border-[var(--glass-inner-border,var(--vl-stroke))]">
            <div className="flex items-center justify-between gap-3">
              <div className="settings-row__copy">
                <h3 className="settings-row__title">{t('ctxEconomyOutputSteeringTitle')}</h3>
                <p>{t('ctxEconomyOutputSteeringDesc')}</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={activeOutputSteering}
                aria-label={t('ctxEconomyOutputSteeringTitle')}
                className="ui-switch"
                data-testid="ctx-economy-output-steering-switch"
                disabled={saving}
                onClick={() =>
                  void sendUpdate(
                    { updates: { outputSteering: !activeOutputSteering } },
                    t('ctxEconomySavedNotice')
                  )
                }
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t('ctxEconomyVerbosityLabel')}>
                <span className="text-xs text-[var(--text-secondary)] mr-1">{t('ctxEconomyVerbosityLabel')}</span>
                {verbosityLevels.map((lvl) => {
                  const active = activeVerbosityLevel === lvl;
                  return (
                    <button
                      key={lvl}
                      type="button"
                      data-testid={`ctx-economy-verbosity-${lvl}`}
                      disabled={saving}
                      onClick={() =>
                        void sendUpdate(
                          { updates: { verbosityLevel: lvl } },
                          t('ctxEconomySavedNotice')
                        )
                      }
                      className={
                        active
                          ? 'chrome-button h-[var(--vl-control-sm)] px-2.5 text-xs border-[var(--accent)] text-[var(--accent)]'
                          : 'chrome-button h-[var(--vl-control-sm)] px-2.5 text-xs'
                      }
                    >
                      {`L${lvl}`}
                    </button>
                  );
                })}
              </div>
              <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                <span>{t('ctxEconomyEffortRoutingTitle')}</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={activeEffortRouting}
                  aria-label={t('ctxEconomyEffortRoutingTitle')}
                  className="ui-switch"
                  data-testid="ctx-economy-effort-routing-switch"
                  disabled={saving}
                  onClick={() =>
                    void sendUpdate(
                      { updates: { effortRouting: !activeEffortRouting } },
                      t('ctxEconomySavedNotice')
                    )
                  }
                />
              </label>
            </div>
          </div>

          {/* Closed-Round Reasoning Drop */}
          <div className="flex items-center justify-between gap-3 pt-2 border-t border-[var(--glass-inner-border,var(--vl-stroke))]">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('ctxEconomyReasoningDropTitle')}</h3>
              <p>{t('ctxEconomyReasoningDropDesc')}</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={activeReasoningDrop}
              aria-label={t('ctxEconomyReasoningDropTitle')}
              className="ui-switch"
              data-testid="ctx-economy-reasoning-drop-switch"
              disabled={saving}
              onClick={() =>
                void sendUpdate(
                  { updates: { reasoningDrop: !activeReasoningDrop } },
                  t('ctxEconomySavedNotice')
                )
              }
            />
          </div>

          {/* Deterministic Image Rescale */}
          <div className="flex items-center justify-between gap-3 pt-2 border-t border-[var(--glass-inner-border,var(--vl-stroke))]">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('ctxEconomyImageRescaleTitle')}</h3>
              <p>{t('ctxEconomyImageRescaleDesc')}</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={activeImageRescale}
              aria-label={t('ctxEconomyImageRescaleTitle')}
              className="ui-switch"
              data-testid="ctx-economy-image-rescale-switch"
              disabled={saving}
              onClick={() =>
                void sendUpdate(
                  { updates: { imageRescale: !activeImageRescale } },
                  t('ctxEconomySavedNotice')
                )
              }
            />
          </div>

          {/* Actions */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--glass-inner-border,var(--vl-stroke))]">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('ctxEconomyActionsTitle')}</h3>
              <p>
                {t('ctxEconomyActionsDesc', {
                  facts: factsCount,
                  pruned: prunedCount,
                  nudges: nudgesCount,
                })}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="secondary-button h-[var(--vl-control-sm)] px-2.5 text-xs"
                data-testid="ctx-economy-restore-tools-btn"
                disabled={saving}
                onClick={() =>
                  void sendUpdate({ restoreAllTools: true }, t('ctxEconomyRestoredToolsNotice'))
                }
              >
                {t('ctxEconomyRestoreToolsBtn')}
              </button>
              <button
                type="button"
                className="secondary-button h-[var(--vl-control-sm)] px-2.5 text-xs"
                data-testid="ctx-economy-reset-envelope-btn"
                disabled={saving}
                onClick={() =>
                  void sendUpdate({ resetEnvelope: true }, t('ctxEconomyResetEnvelopeNotice'))
                }
              >
                {t('ctxEconomyResetEnvelopeBtn')}
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
