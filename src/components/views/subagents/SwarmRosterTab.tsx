import React, { useEffect, useState } from 'react';
import { ArrowUpRight, ChevronDown, XCircle } from 'lucide-react';
import {
  listChatProviderModels,
  type ChatProviderModelOption,
} from '../../../lib/ipc/chat';
import type { SubagentRun, SwarmMember } from '../../../types';
import { BrandLogo } from '../../ui/BrandLogo';
import { SelectMenu } from '../../ui/SelectMenu';
import { SubagentRoleIcon } from '../../ui/SubagentRoleIcon';
import {
  formatInspectorModelName,
  KEEP_PROVIDER_VALUE,
  memberStateDescription,
  SWARM_PROVIDER_OPTIONS,
} from './swarmBoardHelpers';

interface SwarmRosterTabProps {
  members: SwarmMember[];
  subagentRuns?: SubagentRun[] | null;
  editingWorker: string | null;
  switchProvider: string;
  switchModel: string;
  switchingWorker: boolean;
  killingWorker: string | null;
  onToggleEditWorker: (member: SwarmMember) => void;
  onChangeSwitchProvider: (provider: string) => void;
  onChangeSwitchModel: (model: string) => void;
  onApplySwitch: (member: SwarmMember) => void;
  onKillWorker: (member: SwarmMember) => void;
  onInspectWorker: (member: SwarmMember) => void;
}

export const SwarmRosterTab: React.FC<SwarmRosterTabProps> = ({
  members,
  subagentRuns = null,
  editingWorker,
  switchProvider,
  switchModel,
  switchingWorker,
  killingWorker,
  onToggleEditWorker,
  onChangeSwitchProvider,
  onChangeSwitchModel,
  onApplySwitch,
  onKillWorker,
  onInspectWorker,
}) => {
  const [modelCatalogByProvider, setModelCatalogByProvider] = useState<
    Record<string, ChatProviderModelOption[]>
  >({});
  const [loadingCatalogProvider, setLoadingCatalogProvider] = useState<string | null>(null);

  const editedMember = editingWorker
    ? members.find((m) => m.name === editingWorker) ?? null
    : null;
  const effectiveProvider = (switchProvider.trim() || editedMember?.provider || '').trim();

  useEffect(() => {
    if (!editingWorker || !effectiveProvider) return;
    if (Object.prototype.hasOwnProperty.call(modelCatalogByProvider, effectiveProvider)) return;
    if (typeof listChatProviderModels !== 'function') return;

    let cancelled = false;
    setLoadingCatalogProvider(effectiveProvider);
    void Promise.resolve(listChatProviderModels(effectiveProvider))
      .catch((err) => {
        console.warn(
          `[SwarmRosterTab] Failed to load provider models for '${effectiveProvider}':`,
          err,
        );
        return { models: [] as ChatProviderModelOption[] };
      })
      .then((res) => {
        if (cancelled) return;
        const models = Array.isArray(res?.models) ? res.models : [];
        setModelCatalogByProvider((prev) => ({
          ...prev,
          [effectiveProvider]: models,
        }));
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingCatalogProvider((prev) => (prev === effectiveProvider ? null : prev));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [editingWorker, effectiveProvider, modelCatalogByProvider]);

  const catalogModels = effectiveProvider
    ? modelCatalogByProvider[effectiveProvider] ?? []
    : [];

  return (
    <div className="swarm-board__scroll">
      {members.map((member) => {
        const matchedRun = (subagentRuns ?? []).find(
          (r) =>
            r.subagentId === member.subagentId ||
            r.swarmMemberName?.toLowerCase() === member.name.toLowerCase(),
        );
        const stateInfo = memberStateDescription(member, matchedRun);
        const modelLabel = formatInspectorModelName(member.model, member.provider);
        const roleStatus =
          member.state === 'working'
            ? 'running'
            : member.state === 'killed'
              ? 'killed'
              : member.state;
        const stepCount = matchedRun?.stepCount ?? 0;

        return (
          <div key={member.name} className="swarm-roster-card">
            <div className="swarm-roster-card__top">
              <div className="swarm-post-card__author-group">
                <SubagentRoleIcon
                  role={member.role}
                  name={member.name}
                  status={roleStatus}
                  variant="badge"
                  size={13}
                />
                <span className="swarm-post-card__author">@{member.name}</span>
                {member.state !== 'killed' ? (
                  <button
                    type="button"
                    className="subagent-badge subagent-badge--interactive"
                    aria-label={`Switch model for @${member.name}`}
                    disabled={member.state === 'working'}
                    title={
                      member.state === 'working'
                        ? 'Wait until worker is sleeping or stopped to switch model'
                        : 'Click to hot-swap worker provider or model'
                    }
                    onClick={() => onToggleEditWorker(member)}
                  >
                    <BrandLogo engine={member.provider || undefined} size={11} />
                    <span>{modelLabel}</span>
                    <ChevronDown size={11} strokeWidth={1.8} aria-hidden="true" />
                  </button>
                ) : (
                  <span className="subagent-badge">
                    <BrandLogo engine={member.provider || undefined} size={11} />
                    <span>{modelLabel}</span>
                  </span>
                )}
                {member.workspaceMode && (
                  <span className="subagent-badge">{member.workspaceMode}</span>
                )}
              </div>
              <span className="swarm-state-badge">
                <span className={`swarm-state-dot ${stateInfo.dotClass}`} />
                <span>{stateInfo.label}</span>
              </span>
            </div>
            {(member.role || member.brief) && (
              <div className="swarm-post-card__body">
                {member.role || member.brief}
              </div>
            )}
            {editingWorker === member.name && (
              <div className="swarm-roster-card__switch-panel">
                <div className="swarm-roster-card__switch-controls">
                  <SelectMenu
                    label={`Target provider for @${member.name}`}
                    variant="field"
                    className="swarm-roster-card__select"
                    value={switchProvider || KEEP_PROVIDER_VALUE}
                    triggerLabel={switchProvider || 'keep provider'}
                    rows={SWARM_PROVIDER_OPTIONS}
                    onSelect={(id) =>
                      onChangeSwitchProvider(id === KEEP_PROVIDER_VALUE ? '' : id)
                    }
                  />
                  <input
                    type="text"
                    aria-label={`Target model for @${member.name}`}
                    className="swarm-roster-card__input"
                    value={switchModel}
                    placeholder="Model id…"
                    onChange={(e) => onChangeSwitchModel(e.target.value)}
                  />
                  <button
                    type="button"
                    className="swarm-roster-card__inspect-btn"
                    aria-label={`Apply switch for @${member.name}`}
                    disabled={!switchModel.trim() || switchingWorker}
                    onClick={() => onApplySwitch(member)}
                  >
                    Apply
                  </button>
                </div>
                {loadingCatalogProvider === effectiveProvider && catalogModels.length === 0 && (
                  <span className="swarm-post-card__time">Loading {effectiveProvider} models…</span>
                )}
                {catalogModels.length > 0 && (
                  <div
                    className="swarm-roster-card__model-chips"
                    role="group"
                    aria-label={`Suggested models for ${effectiveProvider}`}
                  >
                    {catalogModels.slice(0, 8).map((opt) => {
                      const active = switchModel.trim() === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          className={`swarm-model-chip${active ? ' swarm-model-chip--active' : ''}`}
                          title={opt.id}
                          onClick={() => onChangeSwitchModel(opt.id)}
                        >
                          {opt.label || opt.name || opt.id}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
            <div className="swarm-roster-card__actions">
              <div className="swarm-roster-card__meta-strip">
                <span className="swarm-post-card__time">
                  Channels: {(member.channels ?? ['main']).map((c) => `#${c}`).join(', ')}
                </span>
                {stepCount > 0 && (
                  <span className="subagent-badge">
                    {stepCount} {stepCount === 1 ? 'step' : 'steps'}
                  </span>
                )}
              </div>
              <div className="swarm-roster-card__btn-group">
                {member.state !== 'killed' && (
                  <button
                    type="button"
                    className="swarm-roster-card__kill-btn"
                    aria-label={`Kill @${member.name}`}
                    disabled={killingWorker === member.name}
                    onClick={() => onKillWorker(member)}
                  >
                    <XCircle size={11} strokeWidth={1.75} aria-hidden="true" />
                    <span>Kill</span>
                  </button>
                )}
                <button
                  type="button"
                  className="swarm-roster-card__inspect-btn"
                  aria-label={`Inspect @${member.name}`}
                  onClick={() => onInspectWorker(member)}
                >
                  <span>Inspect @{member.name}</span>
                  <ArrowUpRight size={11} strokeWidth={1.75} aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
};
