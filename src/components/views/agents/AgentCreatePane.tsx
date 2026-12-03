import React, { useEffect, useRef, useState } from 'react';
import { invokeCommand } from '../../../lib/ipc';
import {
  installAgentTemplateWithParts,
  listAgentTemplateCatalog,
  type AgentTemplateCatalogItem,
} from '../../../lib/ipc/agentTemplates';
import type { AgentProfile } from '../../../types';
import type { AvatarChoice } from '../../AgentAvatar';
import { AgentAvatarCustomizer } from './AgentAvatarCustomizer';
import { SelectMenu } from '../../ui/SelectMenu';
import { AUTOMATIC_MODEL_ID, engineToChatProvider, type ModelOption } from '../chat/types';
import { reconcileEffortForModel, resolveEffortChoicesForModel } from '../chat/driverDeclaration';
import { catalogEmptyMessage, type CatalogEmptyKind } from '../chat/catalogEmptyState';
import {
  BrandLogo,
  TEAMMATE_ENGINE_IDS,
  getEngineDisplayName,
  getEngineVendor,
} from './engineMetadata';
import {
  SparklesIcon,
  UserRoundPlusIcon,
  AudioLinesIcon,
  CheckIcon,
  CloseIcon,
} from './agentIcons';
import {
  AgentDraftStagePanel,
  type DraftStage,
  type AgentDraftResult,
} from './AgentDraftStagePanel';
import {
  AgentTemplatesGallery,
  type CustomizeTemplatePayload,
  type InstallTemplateSubmission,
} from './AgentTemplatesGallery';
import { FALLBACK_AGENT_TEMPLATES, mergeTemplateCatalog } from './agentTemplatesCatalog';
import './agent-templates.css';

const DRAFT_SCHEMA_VERSION = 1;

function resolveTemplateDraftName(
  agents: AgentProfile[],
  payload: CustomizeTemplatePayload,
): string {
  const baseName = payload.customName || payload.template.name;
  const exists = agents.some((a) => a.name.toLowerCase() === baseName.toLowerCase());
  return exists ? `${baseName} (${payload.template.roleBadge})` : baseName;
}

export interface AgentCreatePaneProps {
  agents?: AgentProfile[];
  initialMode?: 'gallery' | 'custom';
  initialTemplateDraft?: CustomizeTemplatePayload | null;
  onCreated: (agent: AgentProfile) => void;
  onCancel: () => void;
}

export const AgentCreatePane: React.FC<AgentCreatePaneProps> = ({
  agents = [],
  initialMode = 'gallery',
  initialTemplateDraft = null,
  onCreated,
  onCancel,
}) => {
  const [name, setName] = useState(() =>
    initialTemplateDraft ? resolveTemplateDraftName(agents, initialTemplateDraft) : '',
  );
  const [purpose, setPurpose] = useState(() => initialTemplateDraft?.template.brief ?? '');
  const [engine, setEngine] = useState(() => initialTemplateDraft?.engine ?? 'antigravity');
  const [defaultModel, setDefaultModel] = useState<string | null>(null);
  const [defaultMode, setDefaultMode] = useState<string | null>(
    () => initialTemplateDraft?.template.defaultMode ?? null,
  );
  const [effort, setEffort] = useState<string | null>(null);
  const [liveModels, setLiveModels] = useState<ModelOption[]>([]);
  const [modelsNote, setModelsNote] = useState<string | null>(null);
  const [catalogKind, setCatalogKind] = useState<CatalogEmptyKind>('loading');
  const [avatar, setAvatar] = useState<AvatarChoice | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stage, setStage] = useState<DraftStage | null>(null);
  const [createMode, setCreateMode] = useState<'gallery' | 'custom'>(() =>
    initialTemplateDraft ? 'custom' : initialMode,
  );
  const [catalogTemplates, setCatalogTemplates] = useState<AgentTemplateCatalogItem[]>(
    FALLBACK_AGENT_TEMPLATES
  );
  const [galleryInstalling, setGalleryInstalling] = useState(false);

  const faceSeed = useRef<string>(
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : '00000000-0000-4000-8000-000000000000'
  ).current;
  const nameInputRef = useRef<HTMLInputElement>(null);
  const stageRef = useRef<DraftStage | null>(null);
  stageRef.current = stage;
  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  const prevDraftRef = useRef<CustomizeTemplatePayload | null | undefined>(initialTemplateDraft);
  const prevModeRef = useRef<'gallery' | 'custom'>(initialMode);

  useEffect(() => {
    if (
      prevDraftRef.current === initialTemplateDraft &&
      prevModeRef.current === initialMode
    ) {
      return;
    }
    prevDraftRef.current = initialTemplateDraft;
    prevModeRef.current = initialMode;
    if (initialTemplateDraft) {
      setName(resolveTemplateDraftName(agentsRef.current, initialTemplateDraft));
      setPurpose(initialTemplateDraft.template.brief);
      setEngine(initialTemplateDraft.engine);
      setDefaultMode(initialTemplateDraft.template.defaultMode ?? null);
      setError(null);
      setCreateMode('custom');
    } else {
      setCreateMode(initialMode);
    }
  }, [initialTemplateDraft, initialMode]);

  useEffect(() => {
    if (createMode === 'custom') {
      nameInputRef.current?.focus({ preventScroll: true });
    }
  }, [createMode]);

  useEffect(() => {
    let active = true;
    listAgentTemplateCatalog()
      .then((res) => {
        if (!active) return;
        setCatalogTemplates(mergeTemplateCatalog(res?.categories, res?.templates));
      })
      .catch((err) => {
        console.warn('[AgentCreatePane] Falling back to bundled template catalog:', err);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    return () => {
      const current = stageRef.current;
      if (current?.kind === 'drafting') {
        void invokeCommand('cancel_agent_draft', {
          supportedSchemaVersion: DRAFT_SCHEMA_VERSION,
          requestId: current.requestId,
        }).catch(() => undefined);
      } else if (current?.kind === 'ready') {
        void invokeCommand('abandon_agent_draft', {
          supportedSchemaVersion: DRAFT_SCHEMA_VERSION,
          requestId: current.requestId,
        }).catch(() => undefined);
      }
    };
  }, []);

  useEffect(() => {
    let mounted = true;
    setLiveModels([]);
    setModelsNote(catalogEmptyMessage('loading', engineToChatProvider(engine)));
    setCatalogKind('loading');
    setDefaultModel(null);
    setEffort(null);
    const provider = engineToChatProvider(engine);
    invokeCommand<{ models?: ModelOption[]; catalogState?: CatalogEmptyKind }>('list_chat_provider_models', {
      provider,
      forceRefresh: false,
    })
      .then((res) => {
        if (!mounted) return;
        const models = Array.isArray(res?.models) ? res.models : [];
        const listed = models.filter((model) => model.id && model.id !== AUTOMATIC_MODEL_ID);
        setLiveModels(listed);
        const kind: CatalogEmptyKind =
          listed.length > 0
            ? 'empty'
            : res?.catalogState === 'missing-binary' || res?.catalogState === 'signed-out'
              ? res.catalogState
              : 'empty';
        setCatalogKind(kind);
        setModelsNote(listed.length > 0 ? null : catalogEmptyMessage(kind, provider));
      })
      .catch(() => {
        if (!mounted) return;
        setLiveModels([]);
        setCatalogKind('empty');
        setModelsNote(catalogEmptyMessage('empty', provider));
      });
    return () => {
      mounted = false;
    };
  }, [engine]);

  const modelRows = [
    { id: AUTOMATIC_MODEL_ID, title: 'Automatic', detail: 'The connected program chooses.' },
    ...liveModels.map((model) => ({
      id: model.id,
      title: model.name,
      detail: model.description || 'Listed by the connected program',
    })),
  ];

  const selectedLiveModel = defaultModel
    ? liveModels.find((model) => model.id === defaultModel) ?? null
    : null;
  const resolvedModelEffort = resolveEffortChoicesForModel(selectedLiveModel);
  const effortDisabledByModel = Boolean(selectedLiveModel && !resolvedModelEffort);
  const effortMenuRows = [
    { id: 'default', title: 'Automatic', detail: 'Let the provider choose.' },
    ...(resolvedModelEffort
      ? resolvedModelEffort.choices.map((choice) => ({
          id: choice.id,
          title: choice.label,
          detail: choice.detail,
        }))
      : effortDisabledByModel
        ? []
        : [
            { id: 'low', title: 'Low', detail: 'Quick responses with focused reasoning.' },
            { id: 'medium', title: 'Medium', detail: 'Balanced reasoning for everyday tasks.' },
            { id: 'high', title: 'High', detail: 'Deep reasoning and thorough analysis.' },
          ]),
  ];

  const trimmedName = name.trim();
  const duplicateName =
    trimmedName.length > 0 &&
    agents.some((a) => a.name.toLowerCase() === trimmedName.toLowerCase());
  const canSubmit = trimmedName.length > 0 && !duplicateName && !creating;

  const handleInstallGalleryTemplate = async (submission: InstallTemplateSubmission) => {
    if (creating || galleryInstalling) return;
    setGalleryInstalling(true);
    setError(null);
    try {
      const res = await installAgentTemplateWithParts({
        templateId: submission.template.id,
        customName: submission.customName,
        engine: submission.engine,
        enabledSkillIds: submission.enabledSkillIds,
        enabledRoutineIds: submission.enabledRoutineIds,
        confirmedByBuilder: true,
      });
      if (res?.agent) {
        onCreated(res.agent);
      }
    } catch (err: unknown) {
      console.warn('[AgentCreatePane] Gallery template install failed:', err);
      setError(err instanceof Error ? err.message : 'Could not install agent template.');
    } finally {
      setGalleryInstalling(false);
    }
  };

  const handleCustomizeTemplateInEditor = (payload: CustomizeTemplatePayload) => {
    setName(resolveTemplateDraftName(agents, payload));
    setPurpose(payload.template.brief);
    setEngine(payload.engine);
    setDefaultMode(payload.template.defaultMode ?? null);
    setError(null);
    setCreateMode('custom');
  };

  const handleCreate = async () => {
    if (!canSubmit) return;
    setCreating(true);
    setError(null);
    try {
      const created = await invokeCommand<AgentProfile>('create_agent', {
        supportedSchemaVersion: 1,
        name: trimmedName,
        engine,
        purpose: purpose.trim(),
        avatar,
        defaultModel,
        defaultMode,
        effort,
        confirmedByBuilder: true,
      });
      onCreated(created);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'This agent could not be created.');
    } finally {
      setCreating(false);
    }
  };

  const handleStartDraft = async (seedText: string) => {
    const trimmedSeed = seedText.trim();
    if (!trimmedSeed) {
      setError('Describe the teammate you want to create.');
      return;
    }
    setError(null);
    const requestId = globalThis.crypto.randomUUID();
    setStage({ kind: 'drafting', requestId, seed: trimmedSeed, cancelling: false });
    try {
      const result = await invokeCommand<AgentDraftResult>('draft_agent_with_ai', {
        supportedSchemaVersion: DRAFT_SCHEMA_VERSION,
        requestId,
        seed: trimmedSeed,
        desiredEngine: engine,
      });
      setStage({
        kind: 'ready',
        requestId,
        seed: trimmedSeed,
        draft: result.draft,
        accepting: false,
        abandoning: false,
        error: null,
      });
    } catch (err: unknown) {
      setStage({
        kind: 'error',
        seed: trimmedSeed,
        message:
          err instanceof Error
            ? err.message
            : 'Create with AI could not finish this draft. Try again.',
      });
    }
  };

  const handleCancelDraft = async () => {
    if (stage?.kind !== 'drafting' || stage.cancelling) return;
    const { requestId, seed } = stage;
    setStage({ ...stage, cancelling: true });
    try {
      await invokeCommand('cancel_agent_draft', {
        supportedSchemaVersion: DRAFT_SCHEMA_VERSION,
        requestId,
      });
      setStage({ kind: 'idle', seed });
    } catch (err: unknown) {
      setStage({
        kind: 'error',
        seed,
        message:
          err instanceof Error
            ? err.message
            : 'The draft could not be cancelled safely. Restart Kite before retrying.',
      });
    }
  };

  const handleAbandonReady = async (closeAfter: boolean) => {
    if (stage?.kind !== 'ready' || stage.accepting || stage.abandoning) return;
    setStage({ ...stage, abandoning: true, error: null });
    try {
      await invokeCommand('abandon_agent_draft', {
        supportedSchemaVersion: DRAFT_SCHEMA_VERSION,
        requestId: stage.requestId,
      });
      stageRef.current = null;
      setStage(null);
      if (closeAfter) {
        onCancel();
      }
    } catch (err: unknown) {
      setStage({
        kind: 'cleanupRequired',
        message:
          err instanceof Error
            ? err.message
            : 'The hosted draft still needs cleanup. Retry before leaving this editor.',
        retrying: false,
      });
    }
  };

  const handleAcceptReady = async () => {
    if (stage?.kind !== 'ready' || stage.accepting || stage.abandoning) return;
    setStage({ ...stage, accepting: true, error: null });
    try {
      const created = await invokeCommand<AgentProfile>('accept_agent_draft', {
        supportedSchemaVersion: DRAFT_SCHEMA_VERSION,
        requestId: stage.requestId,
        idempotencyKey: globalThis.crypto.randomUUID(),
        name: stage.draft.name,
        brief: stage.draft.brief,
        engine,
        avatar,
        defaultModel,
        defaultMode,
        effort,
        confirmedByBuilder: true,
      });
      stageRef.current = null;
      setStage(null);
      onCreated(created);
    } catch (err: unknown) {
      setStage({
        ...stage,
        accepting: false,
        error: err instanceof Error ? err.message : 'This Agent could not be saved. Try again.',
      });
    }
  };

  const handleRetryCleanup = async () => {
    if (stage?.kind !== 'cleanupRequired' || stage.retrying) return;
    setStage({ ...stage, retrying: true });
    try {
      await invokeCommand('retry_agent_draft_cleanup', {
        supportedSchemaVersion: DRAFT_SCHEMA_VERSION,
      });
      stageRef.current = null;
      setStage(null);
      onCancel();
    } catch (err: unknown) {
      setStage({
        kind: 'cleanupRequired',
        message:
          err instanceof Error
            ? err.message
            : 'The hosted draft still needs cleanup. Check your connection and try again.',
        retrying: false,
      });
    }
  };

  const handleDismissEditor = () => {
    if (creating || stage?.kind === 'cleanupRequired') return;
    if (stage?.kind === 'drafting') {
      void handleCancelDraft().then(() => onCancel());
      return;
    }
    if (stage?.kind === 'ready') {
      void handleAbandonReady(true);
      return;
    }
    onCancel();
  };

  return (
    <section aria-labelledby="agent-editor-title" className="pane agent-editor">
      <header className="pane-titlebar pane-titlebar--large">
        <span aria-hidden="true" className="pane-titlebar__icon">
          {stage ? <SparklesIcon size={14} /> : <UserRoundPlusIcon size={14} />}
        </span>
        <span className="pane-titlebar__copy">
          <strong id="agent-editor-title">{stage ? 'Create with AI' : 'New Agent'}</strong>
          <small>
            {stage
              ? 'Describe the job. Kite writes the name and brief; you can refine both before saving.'
              : 'Pick a specialist template, generate one with AI, or configure your teammate below.'}
          </small>
        </span>
        <button
          type="button"
          aria-label="Cancel agent creation"
          className="chrome-button"
          disabled={creating || stage?.kind === 'cleanupRequired'}
          onClick={handleDismissEditor}
          title={
            stage?.kind === 'cleanupRequired'
              ? 'Cleanup must finish before closing'
              : 'Cancel (Esc)'
          }
        >
          <CloseIcon size={14} />
        </button>
      </header>

      {stage === null ? (
        <>
          <div className="agent-editor__mode-bar">
            <div className="agent-editor__mode-tabs" role="tablist" aria-label="Agent creation mode">
              <button
                type="button"
                role="tab"
                aria-selected={createMode === 'gallery'}
                className={`agent-editor__mode-tab${createMode === 'gallery' ? ' agent-editor__mode-tab--active' : ''}`}
                disabled={creating || galleryInstalling}
                onClick={() => {
                  setError(null);
                  setCreateMode('gallery');
                }}
              >
                Templates Gallery
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={createMode === 'custom'}
                className={`agent-editor__mode-tab${createMode === 'custom' ? ' agent-editor__mode-tab--active' : ''}`}
                disabled={creating || galleryInstalling}
                onClick={() => {
                  setError(null);
                  setCreateMode('custom');
                }}
              >
                Custom / AI Draft
              </button>
            </div>
          </div>

          {createMode === 'gallery' ? (
            <AgentTemplatesGallery
              templates={catalogTemplates}
              installing={galleryInstalling}
              error={error}
              onInstallTemplate={(submission) => void handleInstallGalleryTemplate(submission)}
              onCustomizeInEditor={handleCustomizeTemplateInEditor}
              onSelectBlankAgent={() => {
                setError(null);
                setCreateMode('custom');
              }}
            />
          ) : (
            <form
              className="agent-editor__form"
          onKeyDown={(e) => {
            if (
              e.key === 'Enter' &&
              (e.ctrlKey || e.metaKey) &&
              !e.altKey &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing &&
              !e.repeat
            ) {
              e.preventDefault();
              void handleCreate();
            }
          }}
          onSubmit={(e) => {
            e.preventDefault();
            void handleCreate();
          }}
        >
          <div className="agent-editor__scroll">
            <div className="agent-editor__fields">
              <button
                type="button"
                className="ai-create-row"
                disabled={creating}
                onClick={() => {
                  setError(null);
                  setStage({ kind: 'idle', seed: purpose });
                }}
                title="Say what the job is — Kite writes the name and the brief"
              >
                <span aria-hidden="true" className="ai-create-row__icon">
                  <SparklesIcon size={12} strokeWidth={2.25} />
                </span>
                <span className="ai-create-row__copy">
                  <strong>Create with AI</strong>
                  <small>Describe the role in Spanish or English — we’ll generate the name and charter.</small>
                </span>
                <AudioLinesIcon size={13} className="ai-create-row__wave" />
              </button>

              <div className="form-field">
                <label htmlFor="agent-name">Name</label>
                <input
                  ref={nameInputRef}
                  id="agent-name"
                  className="ui-field ui-field--large"
                  maxLength={80}
                  value={name}
                  onChange={(e) => {
                    setName(e.currentTarget.value);
                    setError(null);
                  }}
                  placeholder="e.g. Orion, Frontend Specialist, Security Auditor"
                />
              </div>

              <AgentAvatarCustomizer
                effectiveId={faceSeed}
                customAvatar={avatar}
                saving={creating}
                onUpdateAvatar={setAvatar}
                onResetAvatar={() => setAvatar(null)}
              />

              <fieldset className="form-field">
                <legend>Powered by</legend>
                <div className="engine-grid">
                  {TEAMMATE_ENGINE_IDS.map((engineId) => {
                    const isSelected = engine === engineId;
                    return (
                      <button
                        key={engineId}
                        type="button"
                        aria-pressed={isSelected}
                        className={`engine-chip${isSelected ? ' engine-chip--selected' : ''}`}
                        disabled={creating}
                        onClick={() => setEngine(engineId)}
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
                <p className="form-field__hint">
                  Antigravity, Claude Code, Codex, Grok, OpenCode, Cursor, and Gemini all support direct Agent Chat with memory and skills.
                </p>
              </fieldset>

              <div className="form-field">
                <label htmlFor="agent-model">Model</label>
                <SelectMenu
                  variant="field"
                  label="Model"
                  value={defaultModel || AUTOMATIC_MODEL_ID}
                  triggerLabel={
                    modelRows.find((row) => row.id === (defaultModel || AUTOMATIC_MODEL_ID))?.title ||
                    'Automatic'
                  }
                  disabled={creating}
                  rows={modelRows}
                  emptyLabel={modelsNote || catalogEmptyMessage(catalogKind, engineToChatProvider(engine))}
                  onSelect={(id) => {
                    const nextModelId = id === AUTOMATIC_MODEL_ID ? null : id;
                    setDefaultModel(nextModelId);
                    const nextModelMeta = nextModelId
                      ? liveModels.find((model) => model.id === nextModelId) ?? null
                      : null;
                    if (nextModelId === null || nextModelMeta) {
                      setEffort((prev) => reconcileEffortForModel(nextModelMeta, prev));
                    }
                  }}
                />
                {modelsNote ? <p className="form-field__hint">{modelsNote}</p> : null}
              </div>

              <div className="form-field">
                <label htmlFor="agent-mode">Default mode</label>
                <SelectMenu
                  variant="field"
                  label="Default mode"
                  value={defaultMode || 'default'}
                  triggerLabel={
                    defaultMode === 'readOnly'
                      ? 'Read only'
                      : defaultMode === 'acceptEdits'
                        ? 'Ask / Accept edits'
                        : defaultMode === 'fullAccess'
                          ? 'Full access'
                          : 'Automatic'
                  }
                  disabled={creating}
                  rows={[
                    { id: 'default', title: 'Automatic', detail: 'Use workspace default permission mode.' },
                    { id: 'readOnly', title: 'Read only', detail: 'Inspect and answer without editing files.' },
                    { id: 'acceptEdits', title: 'Ask / Accept edits', detail: 'Apply edits with standard approvals.' },
                    { id: 'fullAccess', title: 'Full access', detail: 'Run tools and commands autonomously.' },
                  ]}
                  onSelect={(id) => setDefaultMode(id === 'default' ? null : id)}
                />
              </div>

              <div className="form-field">
                <label htmlFor="agent-effort">Reasoning effort</label>
                <SelectMenu
                  variant="field"
                  label="Reasoning effort"
                  value={effort || 'default'}
                  triggerLabel={
                    effortMenuRows.find((row) => row.id === (effort || 'default'))?.title ||
                    'Automatic'
                  }
                  disabled={creating || effortDisabledByModel}
                  rows={effortMenuRows}
                  onSelect={(id) => setEffort(id === 'default' ? null : id)}
                />
              </div>

              <div className="form-field">
                <label htmlFor="agent-purpose">Brief</label>
                <textarea
                  id="agent-purpose"
                  className="ui-field ui-field--area"
                  maxLength={4000}
                  rows={6}
                  value={purpose}
                  onChange={(e) => setPurpose(e.currentTarget.value)}
                  placeholder="Describe this agent's mission, coding standards, and responsibilities…"
                />
                <p className="form-field__hint">
                  Optional, and worth writing. It leads the briefing on every turn — the job, the standards, the voice. Everything past this the agent learns on its own.
                </p>
              </div>

              {error ? (
                <p className="form-error" role="alert">
                  {error}
                </p>
              ) : null}
            </div>
          </div>

          <footer className="agent-editor__footer">
            <p data-tone={duplicateName ? 'warning' : undefined} role="status">
              {duplicateName
                ? 'An agent with this name already exists.'
                : 'Chat-enabled engines (Antigravity, Claude Code, Grok, OpenCode, Codex, Cursor, Gemini) include persistent memory and skills.'}
            </p>
            <button
              type="button"
              className="secondary-button action-button--row agent-editor__cancel"
              disabled={creating}
              onClick={onCancel}
            >
              Cancel
            </button>
            <button
              type="button"
              className="secondary-button action-button--row agent-editor__ai"
              disabled={creating}
              onClick={() => {
                setError(null);
                setStage({ kind: 'idle', seed: purpose });
              }}
              title="Say what the job is — Kite writes the name and the brief"
            >
              <span aria-hidden="true" className="action-button__icon">
                <SparklesIcon strokeWidth={2.25} />
              </span>
              Create with AI
            </button>
            <button
              type="submit"
              className="primary-button action-button--row agent-editor__create"
              disabled={!canSubmit}
              title="Create Agent (Ctrl+Enter)"
            >
              {creating ? 'Creating…' : 'Create Agent'}
            </button>
          </footer>
        </form>
          )}
        </>
      ) : (
        <AgentDraftStagePanel
          stage={stage}
          engine={engine}
          error={error}
          onStartDraft={handleStartDraft}
          onCancelDraft={handleCancelDraft}
          onAbandonReady={handleAbandonReady}
          onAcceptReady={handleAcceptReady}
          onRetryCleanup={handleRetryCleanup}
          onBackToDetails={() => setStage(null)}
          onUpdateDraftName={(draftName) => {
            if (stage.kind === 'ready') {
              setStage({
                ...stage,
                draft: { ...stage.draft, name: draftName },
              });
            }
          }}
          onUpdateDraftBrief={(draftBrief) => {
            if (stage.kind === 'ready') {
              setStage({
                ...stage,
                draft: { ...stage.draft, brief: draftBrief },
              });
            }
          }}
          onSelectPresetForDraft={(preset) => {
            setEngine(preset.engine);
          }}
        />
      )}
    </section>
  );
};
