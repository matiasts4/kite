import React, { useState } from 'react';
import { Lock } from 'lucide-react';
import { useMessages } from '../../../../lib/i18n';
import { agentConfigSkillsMessages } from '../../../../lib/i18n/messages/agentConfigSkills';
import { getEngineDisplayName, TEAMMATE_ENGINE_IDS } from '../engineMetadata';
import { SelectMenu } from '../../../ui/SelectMenu';
import { CloseIcon } from '../agentIcons';
import '../agent-hub.css';

const BUILTIN_SENSITIVE_MODULES: ReadonlyArray<{
  id: string;
  labelKey:
    | 'sensitiveModule_swarm'
    | 'sensitiveModule_chat'
    | 'sensitiveModule_protectedShell'
    | 'sensitiveModule_coreRuntime';
  scope: string;
}> = [
  { id: 'swarm', labelKey: 'sensitiveModule_swarm', scope: 'chat/swarm/**, Swarm* views, nativeSwarm.ts' },
  { id: 'chat', labelKey: 'sensitiveModule_chat', scope: 'src-tauri/src/chat/**, views/chat/**' },
  { id: 'protected-shell', labelKey: 'sensitiveModule_protectedShell', scope: 'src/components/TitleBar.tsx' },
  {
    id: 'core-runtime',
    labelKey: 'sensitiveModule_coreRuntime',
    scope: 'main.rs, persist.rs, acp/**, agents.rs, routines.rs, sensitive_guard.rs, remote/auth.rs',
  },
];

export type ToolPolicyDecision = 'allow' | 'ask' | 'deny';

export const CANONICAL_TOOL_FAMILIES: ReadonlyArray<{
  id: string;
  label: string;
  description: string;
  defaultPolicy: ToolPolicyDecision;
}> = [
  { id: 'thread', label: 'Threads (kite_thread)', description: 'List, search, and read threads', defaultPolicy: 'allow' },
  { id: 'memory', label: 'Memory (kite_memory)', description: 'Read, add, and search memory.txt / user.txt', defaultPolicy: 'allow' },
  { id: 'routine', label: 'Routines (kite_routine)', description: 'Manage and trigger scheduled routines', defaultPolicy: 'allow' },
  { id: 'teammate', label: 'Teammates (kite_teammate)', description: 'Message and delegate to teammates', defaultPolicy: 'allow' },
  { id: 'tasks', label: 'Kite Tasks (kite_tasks)', description: 'Inspect, create, update, and move Kite Tasks', defaultPolicy: 'allow' },
  { id: 'ctx', label: 'Context Engine (kite_ctx)', description: 'Compact reads, search, shared context, CCR', defaultPolicy: 'allow' },
  { id: 'diff', label: 'Git Diff (kite_diff)', description: 'Read repository status and file diffs', defaultPolicy: 'allow' },
  { id: 'campaign', label: 'Evolution Campaigns', description: 'Propose, queue, and manage Focus campaigns', defaultPolicy: 'allow' },
  { id: 'subagents', label: 'Subagents & Delegation', description: 'Spawn, message, and coordinate parallel subagents', defaultPolicy: 'allow' },
  { id: 'browser', label: 'Browser Automation', description: 'Inspect and automate web apps in the embedded browser', defaultPolicy: 'allow' },
  { id: 'android', label: 'Android Device Hub', description: 'Inspect and control connected Android devices or emulators', defaultPolicy: 'allow' },
  { id: 'filesystem_write', label: 'Filesystem Write', description: 'Modify files inside bound workspace and Places', defaultPolicy: 'ask' },
  { id: 'shell', label: 'Shell Execution', description: 'Run local CLI commands inside workspace', defaultPolicy: 'ask' },
];

export interface AgentToolPolicySectionProps {
  primaryEngine: string;
  toolPolicies: Record<string, ToolPolicyDecision>;
  maxTurnsPerRun?: number | null;
  maxDurationSecs?: number | null;
  failoverEngines: string[];
  sensitivePathRules?: string[];
  readOnly?: boolean;
  saving?: boolean;
  onChangePolicy: (family: string, decision: ToolPolicyDecision) => void;
  onChangeMaxTurns: (val: number | null) => void;
  onChangeMaxDuration: (val: number | null) => void;
  onChangeFailoverEngines: (engines: string[]) => void;
  onChangeSensitivePathRules?: (rules: string[]) => void;
}

export const AgentToolPolicySection: React.FC<AgentToolPolicySectionProps> = ({
  primaryEngine,
  toolPolicies,
  maxTurnsPerRun,
  maxDurationSecs,
  failoverEngines,
  sensitivePathRules = [],
  readOnly = false,
  saving = false,
  onChangePolicy,
  onChangeMaxTurns,
  onChangeMaxDuration,
  onChangeFailoverEngines,
  onChangeSensitivePathRules,
}) => {
  const { t } = useMessages(agentConfigSkillsMessages);
  const disabled = readOnly || saving;
  const [newRuleInput, setNewRuleInput] = useState('');

  const toolFamilyLabels: Record<string, { label: string; description: string }> = {
    thread: { label: t('toolFamily_thread_label'), description: t('toolFamily_thread_desc') },
    memory: { label: t('toolFamily_memory_label'), description: t('toolFamily_memory_desc') },
    routine: { label: t('toolFamily_routine_label'), description: t('toolFamily_routine_desc') },
    teammate: { label: t('toolFamily_teammate_label'), description: t('toolFamily_teammate_desc') },
    tasks: { label: t('toolFamily_tasks_label'), description: t('toolFamily_tasks_desc') },
    ctx: { label: t('toolFamily_ctx_label'), description: t('toolFamily_ctx_desc') },
    diff: { label: t('toolFamily_diff_label'), description: t('toolFamily_diff_desc') },
    campaign: { label: t('toolFamily_campaign_label'), description: t('toolFamily_campaign_desc') },
    subagents: { label: t('toolFamily_subagents_label'), description: t('toolFamily_subagents_desc') },
    browser: { label: t('toolFamily_browser_label'), description: t('toolFamily_browser_desc') },
    android: { label: t('toolFamily_android_label'), description: t('toolFamily_android_desc') },
    filesystem_write: {
      label: t('toolFamily_filesystem_write_label'),
      description: t('toolFamily_filesystem_write_desc'),
    },
    shell: { label: t('toolFamily_shell_label'), description: t('toolFamily_shell_desc') },
  };

  const handleAddSensitiveRule = () => {
    const trimmed = newRuleInput.trim();
    if (!trimmed || !onChangeSensitivePathRules) return;
    if (!sensitivePathRules.includes(trimmed)) {
      onChangeSensitivePathRules([...sensitivePathRules, trimmed]);
    }
    setNewRuleInput('');
  };

  const handleRemoveSensitiveRule = (ruleToRemove: string) => {
    if (!onChangeSensitivePathRules) return;
    onChangeSensitivePathRules(sensitivePathRules.filter((r) => r !== ruleToRemove));
  };

  const availableFailovers = TEAMMATE_ENGINE_IDS.filter(
    (eng) => eng !== primaryEngine && !failoverEngines.includes(eng)
  );

  const handleAddFailover = (engineId: string) => {
    if (!engineId || failoverEngines.includes(engineId)) return;
    onChangeFailoverEngines([...failoverEngines, engineId]);
  };

  const handleMoveFailover = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= failoverEngines.length) return;
    const copy = [...failoverEngines];
    const [item] = copy.splice(idx, 1);
    copy.splice(target, 0, item);
    onChangeFailoverEngines(copy);
  };

  return (
    <section className="agent-setting-group" aria-label={t('toolPolicySectionAria')}>
      <h2 className="agent-setting-label">{t('toolPolicyHeading')}</h2>

      <div className="ui-card agent-settings__rows" role="group" aria-label={t('toolPolicyMatrixAria')}>
        {CANONICAL_TOOL_FAMILIES.map((fam) => {
          const current: ToolPolicyDecision = toolPolicies[fam.id] ?? fam.defaultPolicy;
          const localizedFamily = toolFamilyLabels[fam.id];
          return (
            <div key={fam.id} className="agent-settings__row">
              <span className="agent-settings__row-copy">
                <strong>{localizedFamily?.label ?? fam.label}</strong>
                <small>{localizedFamily?.description ?? fam.description}</small>
              </span>
              <span className="agent-settings__control">
                <div
                  role="group"
                  aria-label={t('toolPolicyForAria', { id: fam.id })}
                  className="agent-policy-segmented"
                >
                  {(['allow', 'ask', 'deny'] as const).map((decision) => {
                    const active = current === decision;
                    return (
                      <button
                        key={decision}
                        type="button"
                        aria-pressed={active}
                        disabled={disabled}
                        className={`agent-policy-segmented__btn${active ? ` agent-policy-segmented__btn--${decision}` : ''}`}
                        onClick={() => onChangePolicy(fam.id, decision)}
                      >
                        {decision === 'allow'
                          ? t('toolPolicyAllow')
                          : decision === 'ask'
                            ? t('toolPolicyAsk')
                            : t('toolPolicyDeny')}
                      </button>
                    );
                  })}
                </div>
              </span>
            </div>
          );
        })}
      </div>

      <div className="ui-card agent-settings__rows" style={{ marginTop: '8px' }}>
        <div className="agent-settings__row">
          <span className="agent-settings__row-copy">
            <strong>{t('toolPolicyMaxTurnsLabel')}</strong>
            <small>{t('toolPolicyMaxTurnsDesc')}</small>
          </span>
          <span className="agent-settings__control">
            <input
              type="number"
              min={1}
              max={100}
              aria-label={t('toolPolicyMaxTurnsAria')}
              className="ui-field rounded-control"
              style={{ width: '92px', height: 'var(--vl-control-md, 32px)' }}
              disabled={disabled}
              value={maxTurnsPerRun ?? ''}
              placeholder="20"
              onChange={(e) => {
                const raw = e.currentTarget.value.trim();
                onChangeMaxTurns(raw ? Math.max(1, Math.min(100, Number(raw) || 20)) : null);
              }}
            />
          </span>
        </div>

        <div className="agent-settings__row">
          <span className="agent-settings__row-copy">
            <strong>{t('toolPolicyMaxDurationLabel')}</strong>
            <small>
              {t('toolPolicyMaxDurationDesc')}
            </small>
          </span>
          <span className="agent-settings__control">
            <input
              type="number"
              min={30}
              max={7200}
              aria-label={t('toolPolicyMaxDurationAria')}
              className="ui-field rounded-control"
              style={{ width: '92px', height: 'var(--vl-control-md, 32px)' }}
              disabled={disabled}
              value={maxDurationSecs ?? ''}
              placeholder="900"
              onChange={(e) => {
                const raw = e.currentTarget.value.trim();
                onChangeMaxDuration(raw ? Math.max(30, Math.min(7200, Number(raw) || 900)) : null);
              }}
            />
          </span>
        </div>

        <div className="agent-settings__row" style={{ alignItems: 'flex-start' }}>
          <span className="agent-settings__row-copy">
            <strong>{t('toolPolicyFailoverLabel')}</strong>
            <small>{t('toolPolicyFailoverDesc')}</small>
            {failoverEngines.length > 0 && (
              <ul className="agent-failover-list" aria-label={t('toolPolicyFailoverListAria')}>
                {failoverEngines.map((eng, idx) => (
                  <li key={eng} className="agent-failover-chip">
                    <span>{idx + 1}. {getEngineDisplayName(eng)}</span>
                    <button
                      type="button"
                      disabled={disabled || idx === 0}
                      aria-label={t('toolPolicyMoveUpAria', { engine: eng })}
                      onClick={() => handleMoveFailover(idx, -1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      disabled={disabled || idx === failoverEngines.length - 1}
                      aria-label={t('toolPolicyMoveDownAria', { engine: eng })}
                      onClick={() => handleMoveFailover(idx, 1)}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={t('toolPolicyRemoveFailoverAria', { engine: eng })}
                      onClick={() => onChangeFailoverEngines(failoverEngines.filter((x) => x !== eng))}
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </span>
          <span className="agent-settings__control">
            <SelectMenu
              label={t('toolPolicyAddFailoverLabel')}
              triggerLabel={t('toolPolicyAddFailoverTrigger')}
              value={null}
              rows={availableFailovers.map((eng) => ({
                id: eng,
                title: getEngineDisplayName(eng),
                engine: eng,
              }))}
              onSelect={handleAddFailover}
              disabled={disabled || availableFailovers.length === 0}
            />
          </span>
        </div>
      </div>

      <div
        className="ui-card agent-settings__rows agent-sensitive-modules"
        role="group"
        aria-label={t('sensitiveModulesLabel')}
        style={{ marginTop: '8px' }}
      >
        <div className="agent-settings__row" style={{ alignItems: 'flex-start' }}>
          <span className="agent-settings__row-copy">
            <strong>{t('sensitiveModulesLabel')}</strong>
            <small>
              {t('sensitiveModulesDesc')}
            </small>
            <ul className="agent-sensitive-modules__locked" aria-label={t('sensitiveModulesListAria')}>
              {BUILTIN_SENSITIVE_MODULES.map((mod) => (
                <li key={mod.id} className="agent-sensitive-modules__lock-chip" title={mod.scope}>
                  <Lock size={11} aria-hidden="true" />
                  <span>{t(mod.labelKey)}</span>
                  <small>{t('sensitiveModuleLocked')}</small>
                </li>
              ))}
            </ul>
          </span>
        </div>

        <div className="agent-settings__row" style={{ alignItems: 'flex-start' }}>
          <span className="agent-settings__row-copy" style={{ width: '100%' }}>
            <strong>{t('sensitiveCustomRulesLabel')}</strong>
            <small>
              {t('sensitiveCustomRulesDescPrefix')}
              <code>src/billing/**</code>
              {t('sensitiveCustomRulesDescSuffix')}
            </small>
            <ul className="agent-settings__places agent-sensitive-modules__rules" aria-label={t('sensitiveCustomRulesAria')}>
              {sensitivePathRules.length === 0 ? (
                <li className="agent-settings__place-empty">{t('sensitiveCustomRulesEmpty')}</li>
              ) : (
                sensitivePathRules.map((rule) => (
                  <li key={rule} className="agent-settings__place-chip">
                    <span className="agent-settings__place-name">{rule}</span>
                    <button
                      type="button"
                      className="agent-settings__place-remove"
                      onClick={() => handleRemoveSensitiveRule(rule)}
                      disabled={disabled || !onChangeSensitivePathRules}
                      title={t('sensitiveRemoveRuleTitle', { rule })}
                      aria-label={t('sensitiveRemoveRuleAria', { rule })}
                    >
                      <CloseIcon size={11} />
                    </button>
                  </li>
                ))
              )}
            </ul>
            <div className="agent-settings__places-add">
              <input
                type="text"
                className="ui-field rounded-control text-row flex-1"
                style={{ height: 'var(--vl-control-md, 32px)' }}
                placeholder={t('sensitiveRuleInputPlaceholder')}
                aria-label={t('sensitiveRuleInputAria')}
                value={newRuleInput}
                onChange={(e) => setNewRuleInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddSensitiveRule();
                  }
                }}
                disabled={disabled || !onChangeSensitivePathRules}
              />
              <button
                type="button"
                className="secondary-button rounded-control px-3"
                style={{ height: 'var(--vl-control-md, 32px)' }}
                onClick={handleAddSensitiveRule}
                disabled={disabled || !onChangeSensitivePathRules || !newRuleInput.trim()}
              >
                {t('sensitiveAddRuleBtn')}
              </button>
            </div>
          </span>
        </div>
      </div>
    </section>
  );
};
