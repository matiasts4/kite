import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { invokeCommand } from '../../../lib/ipc';
import { useMessages } from '../../../lib/i18n';
import { agentConfigSkillsMessages } from '../../../lib/i18n/messages/agentConfigSkills';
import type { AgentProfile, ProactivePosture, Workspace } from '../../../types';
import type { AvatarChoice } from '../../AgentAvatar';
import { SelectMenu } from '../../ui/SelectMenu';
import { AgentAvatarCustomizer } from './AgentAvatarCustomizer';
import { isPlaceResolved, matchWorkspaceForPlace } from './agentWorkspace';
import { isArgosPrimaryAgent, type DryRunEvalReport } from './types';
import {
  BrandLogo,
  TEAMMATE_ENGINE_IDS,
  getEngineDisplayName,
  getEngineVendor,
} from './engineMetadata';
import { CheckIcon, ClockIcon, CloseIcon, TrashIcon } from './agentIcons';
import { AgentMcpSection } from './sections/AgentMcpSection';
import { AgentModelDefaultsSection } from './sections/AgentModelDefaultsSection';
import { AgentToolPolicySection, type ToolPolicyDecision } from './sections/AgentToolPolicySection';

// Official Engine Catalog (kept exported for compatibility)
export interface EngineMetaItem {
  id: string;
  name: string;
  provider: string;
  logo: string | null;
}

export const OFFICIAL_ENGINES: EngineMetaItem[] = TEAMMATE_ENGINE_IDS.map((id) => ({
  id,
  name: getEngineDisplayName(id),
  provider: getEngineVendor(id) || '',
  logo: null,
}));

const NOTES_CAPS = [2200, 3500, 6000, 12000];

const PROACTIVE_POSTURE_KEYS: ReadonlyArray<{
  id: ProactivePosture;
  labelKey: 'postureOnDemandLabel' | 'postureProactiveLabel' | 'postureAutonomousLabel';
  hintKey: 'postureOnDemandHint' | 'postureProactiveHint' | 'postureAutonomousHint';
  descKey: 'postureOnDemandDesc' | 'postureProactiveDesc' | 'postureAutonomousDesc';
}> = [
  {
    id: 'on_demand',
    labelKey: 'postureOnDemandLabel',
    hintKey: 'postureOnDemandHint',
    descKey: 'postureOnDemandDesc',
  },
  {
    id: 'proactive',
    labelKey: 'postureProactiveLabel',
    hintKey: 'postureProactiveHint',
    descKey: 'postureProactiveDesc',
  },
  {
    id: 'autonomous',
    labelKey: 'postureAutonomousLabel',
    hintKey: 'postureAutonomousHint',
    descKey: 'postureAutonomousDesc',
  },
];

function formatCap(n: number): string {
  return n >= 1000 ? `${n / 1000}k` : String(n);
}

export interface AgentSettingsDraft {
  name: string;
  purpose: string;
  engine: string;
  memoryBudget: number;
  reflectionMode: string;
  allowAgentScheduling: boolean;
  allowAgentMessaging: boolean;
  continuousEvolutionEnabled?: boolean | null;
  proactivePosture?: ProactivePosture | null;
  syncStarterRoutines?: boolean;
  defaultMode?: string | null;
  defaultPlan?: boolean;
  defaultModel?: string | null;
  placeDisplayNames?: string[];
  toolPolicies?: Record<string, ToolPolicyDecision>;
  maxTurnsPerRun?: number | null;
  maxDurationSecs?: number | null;
  failoverEngines?: string[];
  sensitivePathRules?: string[];
  avatar?: AvatarChoice | string | null;
  [key: string]: any;
}

export interface AgentSettingsTabProps {
  settingsDraft: AgentSettingsDraft;
  setSettingsDraft: React.Dispatch<React.SetStateAction<any>>;
  settingsDirty: boolean;
  setSettingsDirty: (dirty: boolean) => void;
  onSaveSettings: () => Promise<void>;
  onRevertSettings: () => void;
  agentId?: string;
  readOnly?: boolean;
  error?: string | null;
  successMessage?: string | null;
  onDeleteAgent?: () => Promise<void> | void;
  onOpenRoutines?: () => void;
  onOpenDryRunEval?: () => void;
  onOpenBundleModal?: () => void;
  workspaces?: Workspace[] | Array<{ id: string; displayName?: string; name?: string }>;
}

export const AgentSettingsTab: React.FC<AgentSettingsTabProps> = ({
  settingsDraft,
  setSettingsDraft,
  settingsDirty,
  setSettingsDirty,
  onSaveSettings,
  onRevertSettings,
  agentId,
  readOnly = false,
  error = null,
  successMessage = null,
  onDeleteAgent,
  onOpenRoutines,
  onOpenDryRunEval,
  onOpenBundleModal,
  workspaces,
}) => {
  const { t } = useMessages(agentConfigSkillsMessages);
  const [saving, setSaving] = useState<boolean>(false);
  const [deleting, setDeleting] = useState<boolean>(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [resolvedAgentId, setResolvedAgentId] = useState<string>(agentId || '');
  const [initialEngine, setInitialEngine] = useState<string>(settingsDraft.engine || 'antigravity');
  const [readinessReport, setReadinessReport] = useState<DryRunEvalReport | null>(null);
  const [readinessLoading, setReadinessLoading] = useState<boolean>(false);
  const [loadedPosture, setLoadedPosture] = useState<ProactivePosture | null>(null);
  const [loadedEvolutionEnabled, setLoadedEvolutionEnabled] = useState<boolean | null>(null);
  const [postureError, setPostureError] = useState<string | null>(null);
  const postureRadioRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const parseAvatarDraft = (raw: AvatarChoice | string | null | undefined): AvatarChoice | null => {
    if (!raw) return null;
    if (typeof raw === 'string') {
      try {
        return JSON.parse(raw) as AvatarChoice;
      } catch {
        return null;
      }
    }
    return raw;
  };

  const [customAvatar, setCustomAvatar] = useState<AvatarChoice | null>(() =>
    parseAvatarDraft(settingsDraft.avatar)
  );

  useEffect(() => {
    setCustomAvatar(parseAvatarDraft(settingsDraft.avatar));
  }, [agentId, settingsDraft.avatar]);

  useEffect(() => {
    if (agentId) {
      setResolvedAgentId(agentId);
      setInitialEngine(settingsDraft.engine || 'antigravity');
      return;
    }
    let isMounted = true;
    invokeCommand<AgentProfile[]>('list_agent_profiles')
      .then((roster) => {
        if (!isMounted || !Array.isArray(roster)) return;
        const match = roster.find((a) => a.name === settingsDraft.name) || roster[0];
        if (match) {
          setResolvedAgentId(match.id);
          setInitialEngine(match.engine);
          if (typeof match.continuousEvolutionEnabled === 'boolean') {
            setLoadedEvolutionEnabled(match.continuousEvolutionEnabled);
          }
          if (match.avatar && !settingsDraft.avatar) {
            try {
              const parsed = typeof match.avatar === 'string' ? JSON.parse(match.avatar) : match.avatar;
              setCustomAvatar(parsed);
            } catch {
              // ignore
            }
          }
        }
      })
      .catch((err) => {
        console.warn('[AgentSettingsTab] Could not list agent profiles:', err);
      });

    return () => {
      isMounted = false;
    };
  }, [agentId, settingsDraft.name, settingsDraft.avatar]);

  const refreshReadinessScore = useCallback(async (targetId: string) => {
    if (!targetId) return;
    setReadinessLoading(true);
    try {
      const res = await invokeCommand<DryRunEvalReport>('dry_run_agent_eval', {
        agentId: targetId,
        prompts: ['Verify readiness and sources'],
      });
      if (res && typeof res.readinessScore === 'number') {
        setReadinessReport(res);
      }
    } catch (err) {
      console.warn('[AgentSettingsTab] Could not evaluate readiness score:', err);
    } finally {
      setReadinessLoading(false);
    }
  }, []);

  useEffect(() => {
    if (resolvedAgentId) {
      void refreshReadinessScore(resolvedAgentId);
    }
  }, [resolvedAgentId, refreshReadinessScore]);

  useEffect(() => {
    if (
      !resolvedAgentId ||
      (settingsDraft.proactivePosture !== undefined &&
        settingsDraft.continuousEvolutionEnabled !== undefined)
    ) {
      return;
    }
    let active = true;
    invokeCommand<AgentProfile>('load_agent_profile', { agentId: resolvedAgentId })
      .then((prof) => {
        if (!active || !prof) return;
        if (
          prof.proactivePosture === 'on_demand' ||
          prof.proactivePosture === 'proactive' ||
          prof.proactivePosture === 'autonomous'
        ) {
          setLoadedPosture(prof.proactivePosture);
        }
        if (typeof prof.continuousEvolutionEnabled === 'boolean') {
          setLoadedEvolutionEnabled(prof.continuousEvolutionEnabled);
        }
      })
      .catch((err) => {
        console.warn('[AgentSettingsTab] Could not load proactive posture:', err);
      });
    return () => {
      active = false;
    };
  }, [resolvedAgentId, settingsDraft.proactivePosture, settingsDraft.continuousEvolutionEnabled]);

  const proactivePostureOptions = useMemo(
    () =>
      PROACTIVE_POSTURE_KEYS.map((item) => ({
        id: item.id,
        label: t(item.labelKey),
        hint: t(item.hintKey),
        description: t(item.descKey),
      })),
    [t]
  );

  const currentPosture: ProactivePosture =
    (settingsDraft.proactivePosture ?? loadedPosture ?? 'on_demand') as ProactivePosture;
  const currentEvolutionEnabled = Boolean(
    settingsDraft.continuousEvolutionEnabled ?? loadedEvolutionEnabled ?? false
  );

  const handleSelectPosture = async (nextPosture: ProactivePosture) => {
    if (readOnly || saving) return;
    const prevPosture = currentPosture;
    setPostureError(null);
    setLoadedPosture(nextPosture);
    setSettingsDraft((prev: any) => ({
      ...prev,
      proactivePosture: nextPosture,
      syncStarterRoutines: true,
    }));
    if (resolvedAgentId) {
      try {
        await invokeCommand('update_agent_profile', {
          agentId: resolvedAgentId,
          proactivePosture: nextPosture,
          syncStarterRoutines: true,
        });
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('kite:agents-changed'));
          window.dispatchEvent(new CustomEvent('kite:routines-changed'));
        }
      } catch (err: unknown) {
        console.warn('[AgentSettingsTab] Failed to update proactive posture:', err);
        setLoadedPosture(prevPosture);
        setSettingsDraft((prev: any) => ({
          ...prev,
          proactivePosture: prevPosture,
        }));
        setPostureError(err instanceof Error ? err.message : t('postureUpdateFailed'));
      }
    } else {
      setSettingsDirty(true);
    }
  };

  const handlePostureKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    if (
      e.key !== 'ArrowLeft' &&
      e.key !== 'ArrowRight' &&
      e.key !== 'ArrowUp' &&
      e.key !== 'ArrowDown'
    ) {
      return;
    }
    e.preventDefault();
    const delta = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
    const nextIndex =
      (index + delta + proactivePostureOptions.length) %
      proactivePostureOptions.length;
    const nextOption = proactivePostureOptions[nextIndex];
    if (!nextOption) return;
    postureRadioRefs.current[nextIndex]?.focus();
    void handleSelectPosture(nextOption.id);
  };

  const effectiveId = resolvedAgentId || settingsDraft.name || 'agent-preview';

  const handleUpdateAvatar = (choice: AvatarChoice) => {
    setCustomAvatar(choice);
    setSettingsDraft((prev: any) => ({
      ...prev,
      avatar: choice,
    }));
    setSettingsDirty(true);
  };

  const handleResetAvatar = () => {
    setCustomAvatar(null);
    setSettingsDraft((prev: any) => ({
      ...prev,
      avatar: null,
    }));
    setSettingsDirty(true);
  };

  const handleKeyDownCapture = (e: React.KeyboardEvent) => {
    if (
      e.key === 'Enter' &&
      (e.ctrlKey || e.metaKey) &&
      !e.altKey &&
      !e.shiftKey &&
      !e.nativeEvent.isComposing
    ) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat && settingsDirty && !saving && !readOnly) {
        void handleSave();
      }
    }
  };

  const handleSave = async () => {
    if (!settingsDirty || saving || readOnly) return;
    setSaving(true);
    try {
      if (onSaveSettings) {
        await onSaveSettings();
      } else if (resolvedAgentId) {
        await invokeCommand('update_agent_profile', {
          agentId: resolvedAgentId,
          name: settingsDraft.name,
          brief: settingsDraft.purpose,
          engine: settingsDraft.engine,
          avatar: customAvatar ? JSON.stringify(customAvatar) : (typeof settingsDraft.avatar === 'string' ? settingsDraft.avatar : null),
          memoryBudget: settingsDraft.memoryBudget,
          reflectionMode: settingsDraft.reflectionMode,
          allowAgentScheduling: settingsDraft.allowAgentScheduling,
          allowAgentMessaging: settingsDraft.allowAgentMessaging,
          continuousEvolutionEnabled: currentEvolutionEnabled,
          defaultMode: settingsDraft.defaultMode,
          defaultPlan: settingsDraft.defaultPlan ? 'true' : 'false',
          defaultModel: settingsDraft.defaultModel,
          proactivePosture: currentPosture,
          syncStarterRoutines: settingsDraft.syncStarterRoutines ?? true,
          defaultProviderOptions: settingsDraft.defaultProviderOptions ?? [],
          placeDisplayNames: settingsDraft.placeDisplayNames ?? [],
          disabledPluginIds: settingsDraft.disabledPluginIds ?? [],
          toolPolicies: settingsDraft.toolPolicies ?? {},
          maxTurnsPerRun: settingsDraft.maxTurnsPerRun ?? null,
          maxDurationSecs: settingsDraft.maxDurationSecs ?? null,
          failoverEngines: settingsDraft.failoverEngines ?? [],
          sensitivePathRules: settingsDraft.sensitivePathRules ?? [],
        });
      }
      setInitialEngine(settingsDraft.engine);
      setSettingsDirty(false);
    } catch (err) {
      console.error('[AgentSettingsTab] Failed to save settings:', err);
    } finally {
      setSaving(false);
    }
  };

  const isPrimaryAgent =
    isArgosPrimaryAgent({
      id: resolvedAgentId || agentId,
      isPrimary: Boolean(settingsDraft.isPrimary),
    }) || Boolean(settingsDraft.nonDeletable);

  const handleDelete = async () => {
    if (readOnly || saving || deleting || isPrimaryAgent) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      if (onDeleteAgent) {
        await onDeleteAgent();
      } else if (resolvedAgentId) {
        const res = await invokeCommand<{ deleted?: boolean; error?: string } | null>(
          'delete_agent_profile',
          { agentId: resolvedAgentId },
        );
        if (res && res.deleted === false) {
          setDeleteError(res.error || t('deleteProfileFailed'));
          return;
        }
      }
      window.dispatchEvent(new CustomEvent('kite:agent-deleted', { detail: { agentId: resolvedAgentId } }));
      window.dispatchEvent(new CustomEvent('kite:agents-changed'));
    } catch (err: unknown) {
      setDeleteError(err instanceof Error ? err.message : t('deleteProfileFailed'));
    } finally {
      setDeleting(false);
    }
  };

  const handleOpenRoutines = () => {
    if (onOpenRoutines) {
      onOpenRoutines();
    } else {
      window.dispatchEvent(new CustomEvent('kite:open-routines'));
      window.dispatchEvent(new CustomEvent('navigate', { detail: { route: 'routines' } }));
    }
  };

  const toggleMcpServerForAgent = (serverId: string) => {
    if (readOnly || saving) return;
    setSettingsDraft((prev: any) => {
      const current: string[] = Array.isArray(prev.disabledPluginIds) ? [...prev.disabledPluginIds] : [];
      const next = current.includes(serverId)
        ? current.filter((id) => id !== serverId)
        : [...current, serverId];
      return {
        ...prev,
        disabledPluginIds: next,
      };
    });
    setSettingsDirty(true);
  };

  const [newPlaceInput, setNewPlaceInput] = useState('');

  const handleAddPlace = (nameToAdd?: string) => {
    const raw = nameToAdd !== undefined ? nameToAdd : newPlaceInput;
    const trimmed = raw.trim();
    if (!trimmed) return;
    const current = settingsDraft.placeDisplayNames ?? [];
    if (!current.includes(trimmed)) {
      setSettingsDraft((prev: any) => ({
        ...prev,
        placeDisplayNames: [...(prev.placeDisplayNames ?? []), trimmed],
      }));
      setSettingsDirty(true);
    }
    if (nameToAdd === undefined) {
      setNewPlaceInput('');
    }
  };

  const handleRemovePlace = (placeToRemove: string) => {
    setSettingsDraft((prev: any) => ({
      ...prev,
      placeDisplayNames: (prev.placeDisplayNames ?? []).filter((p: string) => p !== placeToRemove),
    }));
    setSettingsDirty(true);
  };

  const handleBrowsePlaceFolder = async () => {
    try {
      const picked = await invokeCommand<string | null>('pick_agent_place_folder');
      if (picked && picked.trim()) {
        handleAddPlace(picked.trim());
      }
    } catch (err) {
      console.warn('[AgentSettingsTab] Folder picker failed:', err);
    }
  };

  const places = settingsDraft.placeDisplayNames ?? [];

  return (
    <div
      className="agent-face agent-settings agent-settings--profile"
      onKeyDownCapture={handleKeyDownCapture}
    >
      <div className="agent-settings__scroll">
        <div className="agent-settings__column">
          {successMessage ? (
            <p className="sr-only" role="status">
              {successMessage}
            </p>
          ) : null}

          {error || deleteError ? (
            <p className="agent-feedback agent-feedback--error" role="alert">
              {error || deleteError}
            </p>
          ) : null}

          {/* Name */}
          <section className="agent-setting-group">
            <label className="agent-setting-label" htmlFor="agent-settings-name">
              {t('settingsNameLabel')}
            </label>
            <input
              id="agent-settings-name"
              className="ui-field ui-field--large"
              type="text"
              maxLength={80}
              value={settingsDraft.name}
              onChange={(e) => {
                const value = e.currentTarget.value;
                setSettingsDraft((prev: any) => ({ ...prev, name: value }));
                setSettingsDirty(true);
              }}
              placeholder={t('settingsNamePlaceholder')}
              disabled={readOnly || saving}
            />
          </section>

          {/* Face */}
          <section className="agent-setting-group">
            <AgentAvatarCustomizer
              effectiveId={effectiveId}
              customAvatar={customAvatar}
              saving={readOnly || saving}
              onUpdateAvatar={handleUpdateAvatar}
              onResetAvatar={handleResetAvatar}
            />
          </section>

          {/* Powered by */}
          <fieldset className="agent-setting-group">
            <legend className="agent-setting-label">{t('settingsPoweredByLegend')}</legend>
            <div className="agent-settings__engine-grid">
              {settingsDraft.engine === 'terminal' ? (
                <button
                  type="button"
                  aria-pressed="true"
                  className="engine-chip engine-chip--selected"
                  disabled
                >
                  <span aria-hidden="true" className="engine-mark">
                    <BrandLogo engine="terminal" size={14} />
                  </span>
                  <span className="engine-chip__copy">
                    <strong>Terminal</strong>
                    <small>{t('settingsLegacyProfile')}</small>
                  </span>
                  <CheckIcon size={12} className="engine-chip__check" />
                </button>
              ) : null}

              {TEAMMATE_ENGINE_IDS.map((engineId) => {
                const isSelected = settingsDraft.engine === engineId;
                return (
                  <button
                    key={engineId}
                    type="button"
                    aria-pressed={isSelected}
                    className={`engine-chip${isSelected ? ' engine-chip--selected' : ''}`}
                    disabled={readOnly || saving}
                    onClick={() => {
                      setSettingsDraft((prev: any) => ({ ...prev, engine: engineId }));
                      setSettingsDirty(true);
                    }}
                  >
                    <span aria-hidden="true" className="engine-mark">
                      <BrandLogo engine={engineId} size={14} />
                    </span>
                    <span className="engine-chip__copy">
                      <strong>{getEngineDisplayName(engineId)}</strong>
                      <small>{getEngineVendor(engineId)}</small>
                    </span>
                    <CheckIcon size={12} className="engine-chip__check" />
                  </button>
                );
              })}
            </div>
            <p className="agent-setting-hint">
              {settingsDraft.engine === initialEngine
                ? t('settingsEngineHintSame')
                : t('settingsEngineHintChanged')}
            </p>
          </fieldset>

          {/* Brief */}
          <section className="agent-setting-group">
            <label className="agent-setting-label" htmlFor="agent-settings-brief">
              {t('settingsBriefLabel')}
            </label>
            <textarea
              id="agent-settings-brief"
              className="ui-field ui-field--area"
              maxLength={4000}
              rows={7}
              value={settingsDraft.purpose}
              onChange={(e) => {
                const value = e.currentTarget.value;
                setSettingsDraft((prev: any) => ({ ...prev, purpose: value }));
                setSettingsDirty(true);
              }}
              placeholder={t('settingsBriefPlaceholder')}
              disabled={readOnly || saving}
            />
            <p className="agent-setting-hint">
              {t('settingsBriefHint')}
            </p>
          </section>

          {/* Proactive Posture */}
          <fieldset className="agent-setting-group">
            <legend className="agent-setting-label">{t('postureLegend')}</legend>
            <div
              role="radiogroup"
              aria-label={t('postureLegend')}
              className="agent-settings__choice-row agent-settings__choice-row--three"
              data-testid="settings-proactive-posture"
            >
              {proactivePostureOptions.map((opt, idx) => {
                const isSelected = currentPosture === opt.id;
                return (
                  <button
                    key={opt.id}
                    ref={(el) => {
                      postureRadioRefs.current[idx] = el;
                    }}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    tabIndex={isSelected ? 0 : -1}
                    disabled={readOnly || saving}
                    data-testid={`proactive-posture-${opt.id}`}
                    title={opt.description}
                    onClick={() => void handleSelectPosture(opt.id)}
                    onKeyDown={(e) => handlePostureKeyDown(e, idx)}
                  >
                    <strong>{opt.label}</strong>
                    <small>{opt.hint}</small>
                  </button>
                );
              })}
            </div>
            <p className="agent-setting-hint">
              {proactivePostureOptions.find((opt) => opt.id === currentPosture)?.description}
              {currentPosture !== 'on_demand'
                ? ` ${t('postureStarterSyncHint')}`
                : ''}
            </p>
            {postureError ? (
              <p className="agent-feedback agent-feedback--error" role="alert">
                {postureError}
              </p>
            ) : null}
          </fieldset>

          {/* Integrations & MCP Servers (By Provider & Agent) */}
          <AgentMcpSection
            engine={settingsDraft.engine}
            disabledPluginIds={settingsDraft.disabledPluginIds ?? []}
            readOnly={readOnly}
            saving={saving}
            onToggleServer={toggleMcpServerForAgent}
          />

          {/* Granular Tool Policies & Guardrails */}
          <AgentToolPolicySection
            primaryEngine={settingsDraft.engine}
            toolPolicies={settingsDraft.toolPolicies ?? {}}
            maxTurnsPerRun={settingsDraft.maxTurnsPerRun ?? null}
            maxDurationSecs={settingsDraft.maxDurationSecs ?? null}
            failoverEngines={settingsDraft.failoverEngines ?? []}
            sensitivePathRules={settingsDraft.sensitivePathRules ?? []}
            readOnly={readOnly}
            saving={saving}
            onChangePolicy={(family, decision) => {
              setSettingsDraft((prev: any) => ({
                ...prev,
                toolPolicies: { ...(prev.toolPolicies ?? {}), [family]: decision },
              }));
              setSettingsDirty(true);
            }}
            onChangeMaxTurns={(val) => {
              setSettingsDraft((prev: any) => ({ ...prev, maxTurnsPerRun: val }));
              setSettingsDirty(true);
            }}
            onChangeMaxDuration={(val) => {
              setSettingsDraft((prev: any) => ({ ...prev, maxDurationSecs: val }));
              setSettingsDirty(true);
            }}
            onChangeFailoverEngines={(engines) => {
              setSettingsDraft((prev: any) => ({ ...prev, failoverEngines: engines }));
              setSettingsDirty(true);
            }}
            onChangeSensitivePathRules={(rules) => {
              setSettingsDraft((prev: any) => ({ ...prev, sensitivePathRules: rules }));
              setSettingsDirty(true);
            }}
          />

          {/* New chats start with */}
          <AgentModelDefaultsSection
            settingsDraft={settingsDraft}
            setSettingsDraft={setSettingsDraft}
            setSettingsDirty={setSettingsDirty}
            readOnly={readOnly}
            saving={saving}
          />

          {/* Notes cap */}
          <fieldset className="agent-setting-group">
            <legend className="agent-setting-label">{t('notesCapLegend')}</legend>
            <div className="agent-settings__choice-row">
              {NOTES_CAPS.map((cap) => {
                const isPressed = (settingsDraft.memoryBudget ?? 2200) === cap;
                return (
                  <button
                    key={cap}
                    type="button"
                    aria-pressed={isPressed}
                    disabled={readOnly || saving}
                    onClick={() => {
                      setSettingsDraft((prev: any) => ({ ...prev, memoryBudget: cap }));
                      setSettingsDirty(true);
                    }}
                  >
                    <strong>{t('notesCapChars', { cap: formatCap(cap) })}</strong>
                    {cap === 2200 ? <small>{t('defaultBadge')}</small> : null}
                  </button>
                );
              })}
            </div>
            <p className="agent-setting-hint">
              {t('notesCapHint')}
            </p>
          </fieldset>

          {/* Learn after a turn */}
          <fieldset className="agent-setting-group">
            <legend className="agent-setting-label">{t('reflectionLegend')}</legend>
            <div className="agent-settings__choice-row agent-settings__choice-row--three">
              {(['ask', 'auto', 'off'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={settingsDraft.reflectionMode === mode}
                  disabled={readOnly || saving}
                  onClick={() => {
                    setSettingsDraft((prev: any) => ({ ...prev, reflectionMode: mode }));
                    setSettingsDirty(true);
                  }}
                >
                  <strong>
                    {mode === 'ask'
                      ? t('reflectionModeAsk')
                      : mode === 'auto'
                        ? t('reflectionModeAuto')
                        : t('reflectionModeOff')}
                  </strong>
                  {mode === 'ask' ? <small>{t('defaultBadge')}</small> : null}
                </button>
              ))}
            </div>
            <p className="agent-setting-hint">
              {t('reflectionHint')}
            </p>
          </fieldset>

          {/* Routines */}
          <section className="agent-setting-group">
            <h2 className="agent-setting-label">{t('routinesHeading')}</h2>
            <div className="ui-card agent-settings__rows">
              <div className="agent-settings__row">
                <span className="agent-settings__row-copy">
                  <strong>{t('mayCreateRoutinesLabel')}</strong>
                  <small>
                    {t('mayCreateRoutinesDesc', {
                      name: settingsDraft.name.trim() || t('thisAgentFallback'),
                    })}
                  </small>
                </span>
                <span className="agent-settings__control">
                  <button
                    type="button"
                    role="switch"
                    aria-label={t('mayCreateRoutinesLabel')}
                    aria-checked={Boolean(settingsDraft.allowAgentScheduling)}
                    className="ui-switch"
                    disabled={readOnly || saving}
                    onClick={() => {
                      setSettingsDraft((prev: any) => ({
                        ...prev,
                        allowAgentScheduling: !prev.allowAgentScheduling,
                      }));
                      setSettingsDirty(true);
                    }}
                  >
                    <span aria-hidden="true" className="ui-switch__knob" />
                  </button>
                </span>
              </div>

              <div className="agent-settings__row">
                <span className="agent-settings__row-copy">
                  <strong>{t('allRoutinesLabel')}</strong>
                  <small>{t('allRoutinesDesc')}</small>
                </span>
                <span className="agent-settings__control">
                  <button
                    type="button"
                    className="secondary-button action-button--row"
                    onClick={handleOpenRoutines}
                    disabled={saving}
                  >
                    <span aria-hidden="true" className="action-button__icon">
                      <ClockIcon size={14} />
                    </span>
                    {t('openRoutinesBtn')}
                  </button>
                </span>
              </div>
            </div>
            <p className="agent-setting-hint">{t('routinesHint')}</p>
          </section>

          {/* Teammates */}
          <section className="agent-setting-group">
            <h2 className="agent-setting-label">{t('teammatesHeading')}</h2>
            <div className="ui-card agent-settings__rows">
              <div className="agent-settings__row">
                <span className="agent-settings__row-copy">
                  <strong>{t('mayMessageTeammatesLabel')}</strong>
                  <small>
                    {t('mayMessageTeammatesDesc', {
                      name: settingsDraft.name.trim() || t('thisAgentFallback'),
                    })}
                  </small>
                </span>
                <span className="agent-settings__control">
                  <button
                    type="button"
                    role="switch"
                    aria-label={t('mayMessageTeammatesLabel')}
                    aria-checked={Boolean(settingsDraft.allowAgentMessaging)}
                    className="ui-switch"
                    disabled={readOnly || saving}
                    onClick={() => {
                      setSettingsDraft((prev: any) => ({
                        ...prev,
                        allowAgentMessaging: !prev.allowAgentMessaging,
                      }));
                      setSettingsDirty(true);
                    }}
                  >
                    <span aria-hidden="true" className="ui-switch__knob" />
                  </button>
                </span>
              </div>
            </div>
            <p className="agent-setting-hint">
              {t('teammatesHint')}
            </p>
          </section>

          {/* Continuous Evolution */}
          <section className="agent-setting-group">
            <h2 className="agent-setting-label">{t('continuousEvolutionHeading')}</h2>
            <div className="ui-card agent-settings__rows">
              <div className="agent-settings__row">
                <span className="agent-settings__row-copy">
                  <strong>{t('continuousEvolutionLabel')}</strong>
                  <small>
                    {t('continuousEvolutionDesc', {
                      name: settingsDraft.name.trim() || t('thisAgentFallback'),
                    })}
                  </small>
                </span>
                <span className="agent-settings__control">
                  <button
                    type="button"
                    role="switch"
                    data-testid="agent-evolution-toggle"
                    aria-label={t('continuousEvolutionLabel')}
                    aria-checked={currentEvolutionEnabled}
                    className="ui-switch"
                    disabled={readOnly || saving}
                    onClick={() => {
                      setSettingsDraft((prev: any) => ({
                        ...prev,
                        continuousEvolutionEnabled: !(
                          prev.continuousEvolutionEnabled ??
                          loadedEvolutionEnabled ??
                          false
                        ),
                      }));
                      setSettingsDirty(true);
                    }}
                  >
                    <span aria-hidden="true" className="ui-switch__knob" />
                  </button>
                </span>
              </div>
            </div>
            <p className="agent-setting-hint">
              {t('continuousEvolutionHint')}
            </p>
          </section>

          {/* Places */}
          <section className="agent-setting-group">
            <h2 className="agent-setting-label">{t('placesHeading')}</h2>
            <ul aria-label={t('placesApprovedAria')} className="ui-card agent-settings__places">
              {places.length === 0 ? (
                <li className="agent-settings__place-empty">{t('placesEmptyHomeOnly')}</li>
              ) : (
                places.map((p, idx) => {
                  const matchedWs = matchWorkspaceForPlace(p, workspaces ?? []);
                  const resolved = isPlaceResolved(p, workspaces ?? []);
                  const isPrimary = idx === 0;
                  return (
                    <li key={p} className="agent-settings__place-chip">
                      <span
                        className="agent-settings__place-name"
                        title={
                          matchedWs?.path
                            ? `${matchedWs.displayName ?? matchedWs.name ?? p} (${matchedWs.path})`
                            : p
                        }
                      >
                        {p}
                      </span>
                      {isPrimary && (
                        <span className="agent-settings__place-badge agent-settings__place-badge--primary">
                          {t('placesPrimaryBadge')}
                        </span>
                      )}
                      {!resolved && (
                        <span
                          className="agent-settings__place-badge agent-settings__place-badge--warn"
                          title={t('placesUnresolvedHint')}
                        >
                          {t('placesUnresolvedBadge')}
                        </span>
                      )}
                      <button
                        type="button"
                        className="agent-settings__place-remove"
                        onClick={() => handleRemovePlace(p)}
                        disabled={readOnly || saving}
                        title={t('placesRemoveAria', { place: p })}
                        aria-label={t('placesRemoveAria', { place: p })}
                      >
                        <CloseIcon size={11} />
                      </button>
                    </li>
                  );
                })
              )}
            </ul>
            <div className="agent-settings__places-add">
              <input
                type="text"
                className="ui-field rounded-control text-row flex-1"
                style={{ height: 'var(--vl-control-md, 32px)' }}
                placeholder={t('placesInputPlaceholder')}
                aria-label={t('placesInputAria')}
                value={newPlaceInput}
                onChange={(e) => setNewPlaceInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddPlace();
                  }
                }}
                disabled={readOnly || saving}
              />
              {workspaces && workspaces.length > 0 && (
                <SelectMenu
                  variant="field"
                  label={t('placesWorkspaceSelectLabel')}
                  value=""
                  triggerLabel={t('placesWorkspaceSelectTrigger')}
                  rows={workspaces.map((w: any) => {
                    const wsName = w.displayName || w.name || t('placesWorkspaceFallback');
                    return { id: wsName, title: wsName };
                  })}
                  disabled={readOnly || saving}
                  onSelect={(val) => {
                    if (val) handleAddPlace(val);
                  }}
                />
              )}
              <button
                type="button"
                className="secondary-button rounded-control px-3"
                style={{ height: 'var(--vl-control-md, 32px)' }}
                onClick={() => handleAddPlace()}
                disabled={readOnly || saving || !newPlaceInput.trim()}
              >
                {t('add')}
              </button>
              <button
                type="button"
                className="secondary-button rounded-control px-3"
                style={{ height: 'var(--vl-control-md, 32px)' }}
                onClick={() => void handleBrowsePlaceFolder()}
                disabled={readOnly || saving}
                aria-label={t('placesBrowseAria')}
              >
                {t('placesBrowseButton')}
              </button>
            </div>
            {places.some((p: string) => !isPlaceResolved(p, workspaces ?? [])) && (
              <p className="agent-settings__hint agent-settings__hint--warn" role="status">
                {t('placesUnresolvedWarning')}
              </p>
            )}
            <p className="agent-setting-hint">
              {t('placesHint')}
            </p>
          </section>

          {(onOpenDryRunEval || onOpenBundleModal || resolvedAgentId) ? (
            <section className="agent-setting-group">
              <h2 className="agent-setting-label">{t('readinessHeading')}</h2>
              {readinessReport && typeof readinessReport.readinessScore === 'number' ? (
                <div className="ui-card agent-readiness__card">
                  <div className="agent-readiness__header">
                    <span
                      className="agent-readiness__score-pill"
                      data-strong={readinessReport.readinessScore >= 85 ? 'true' : 'false'}
                    >
                      {t('readinessScorePill', { score: readinessReport.readinessScore })}
                    </span>
                    <button
                      type="button"
                      className="secondary-button action-button--row"
                      disabled={readinessLoading}
                      onClick={() => void refreshReadinessScore(resolvedAgentId)}
                    >
                      {readinessLoading ? t('readinessChecking') : t('readinessRefreshScore')}
                    </button>
                  </div>
                  {Array.isArray(readinessReport.readinessPillars) &&
                  readinessReport.readinessPillars.length > 0 ? (
                    <div className="agent-readiness__pillars">
                      {readinessReport.readinessPillars.map((pillar) => (
                        <div
                          key={pillar.id}
                          className="agent-readiness__pillar"
                          data-passed={pillar.passed ? 'true' : 'false'}
                        >
                          <div className="agent-readiness__pillar-top">
                            <strong>{pillar.label}</strong>
                            <span className="agent-readiness__pillar-status">
                              {pillar.passed ? t('readinessPassed') : t('readinessNeedsWork')} ({pillar.score}/{pillar.maxScore})
                            </span>
                          </div>
                          <span className="agent-knowledge__meta">{pillar.hint}</span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
              <div className="agent-modal-row">
                {onOpenDryRunEval ? (
                  <button
                    type="button"
                    className="secondary-button action-button--row"
                    onClick={onOpenDryRunEval}
                  >
                    {t('readinessDryRunBtn')}
                  </button>
                ) : null}
                {onOpenBundleModal ? (
                  <button
                    type="button"
                    className="secondary-button action-button--row"
                    onClick={onOpenBundleModal}
                  >
                    {t('readinessBundleBtn')}
                  </button>
                ) : null}
              </div>
              <p className="agent-setting-hint">
                {t('readinessHint')}
              </p>
            </section>
          ) : null}

          {/* Delete */}
          <section className="agent-setting-group">
            <h2 className="agent-setting-label">{t('deleteHeading')}</h2>
            {isPrimaryAgent ? (
              <p className="agent-setting-hint" data-testid="agent-primary-protected-notice">
                Primary system agent — Argos stays pinned across voice and chat and cannot be deleted.
              </p>
            ) : (
              <>
                <button
                  type="button"
                  className="secondary-button action-button--row agent-settings__delete"
                  disabled={readOnly || saving || deleting}
                  onClick={() => void handleDelete()}
                  title={t('deleteAgentTitle', {
                    name: settingsDraft.name || t('thisAgentFallback'),
                  })}
                >
                  <span aria-hidden="true" className="action-button__icon">
                    <TrashIcon size={14} />
                  </span>
                  {deleting
                    ? t('deleteAgentWaiting')
                    : t('deleteAgentButton', {
                        name: settingsDraft.name || t('deleteAgentFallback'),
                      })}
                </button>
                <p className="agent-setting-hint">
                  {t('deleteAgentHint')}
                </p>
              </>
            )}
          </section>
        </div>
      </div>

      {settingsDirty ? (
        <footer className="agent-settings__footer">
          <span>{readOnly ? t('footerReadOnly') : t('footerUnsaved')}</span>
          <button
            type="button"
            className="secondary-button action-button--row"
            onClick={onRevertSettings}
            disabled={saving}
          >
            {t('footerRevert')}
          </button>
          <button
            type="button"
            aria-keyshortcuts="Control+Enter Meta+Enter"
            className="primary-button action-button--row"
            onClick={() => void handleSave()}
            disabled={readOnly || saving || !settingsDraft.name.trim()}
          >
            {saving ? t('saving') : t('save')}
          </button>
        </footer>
      ) : null}
    </div>
  );
};
