import React, { useEffect, useMemo, useRef, useState } from 'react';
import { invokeCommand } from '../../../lib/ipc';
import { translate, useMessages } from '../../../lib/i18n';
import { agentShellHubMessages } from '../../../lib/i18n/messages/agentShellHub';
import {
  installAgentTemplateWithParts,
  listAgentTemplateCatalog,
  type AgentTemplateCatalogItem,
} from '../../../lib/ipc/agentTemplates';
import type { AgentProfile, ProactivePosture, Workspace } from '../../../types';
import type { AvatarChoice } from '../../AgentAvatar';
import { AgentAvatarCustomizer } from './AgentAvatarCustomizer';
import { SelectMenu } from '../../ui/SelectMenu';
import {
  matchWorkspaceForPlace,
  workspaceLabel,
  workspacePathValue,
  workspaceSelectRows,
} from './agentWorkspace';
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
import {
  CREATE_PROACTIVE_POSTURE_OPTIONS as PROACTIVE_POSTURE_OPTIONS,
  CreateCustomStepBar,
  type AgentCreateCustomStep,
} from './studio/CreateCustomStepBar';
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
  workspaces?: Workspace[];
  workspaceId?: string | null;
  initialMode?: 'gallery' | 'ai' | 'custom';
  initialTemplateDraft?: CustomizeTemplatePayload | null;
  onCreated: (agent: AgentProfile) => void;
  onCancel: () => void;
}

export const AgentCreatePane: React.FC<AgentCreatePaneProps> = ({
  agents = [],
  workspaces = [],
  workspaceId = null,
  initialMode = 'gallery',
  initialTemplateDraft = null,
  onCreated,
  onCancel,
}) => {
  const { t } = useMessages(agentShellHubMessages);
  const [name, setName] = useState(() =>
    initialTemplateDraft ? resolveTemplateDraftName(agents, initialTemplateDraft) : '',
  );
  const [purpose, setPurpose] = useState(() => initialTemplateDraft?.template.brief ?? '');
  const [engine, setEngine] = useState(() => initialTemplateDraft?.engine ?? 'antigravity');
  const [defaultModel, setDefaultModel] = useState<string | null>(null);
  const [defaultMode, setDefaultMode] = useState<string | null>(
    () => initialTemplateDraft?.template.defaultMode ?? 'fullAccess',
  );
  const [proactivePosture, setProactivePosture] = useState<ProactivePosture>(
    () => initialTemplateDraft?.template.proactivePosture ?? 'on_demand',
  );
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string>(() => {
    if (initialTemplateDraft?.workspacePath !== undefined) {
      return initialTemplateDraft.workspacePath
        ? matchWorkspaceForPlace(initialTemplateDraft.workspacePath, workspaces)?.id ||
            workspaces[0]?.id ||
            ''
        : '__home__';
    }
    if (workspaceId && workspaces.some((w) => w.id === workspaceId)) return workspaceId;
    return workspaces[0]?.id ?? '';
  });
  const [effort, setEffort] = useState<string | null>(null);
  const [liveModels, setLiveModels] = useState<ModelOption[]>([]);
  const [modelsNote, setModelsNote] = useState<string | null>(null);
  const [catalogKind, setCatalogKind] = useState<CatalogEmptyKind>('loading');
  const [avatar, setAvatar] = useState<AvatarChoice | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stage, setStage] = useState<DraftStage | null>(() =>
    !initialTemplateDraft && initialMode === 'ai' ? { kind: 'idle', seed: '' } : null,
  );
  const [createMode, setCreateMode] = useState<'gallery' | 'ai' | 'custom'>(() =>
    initialTemplateDraft ? 'custom' : initialMode,
  );
  const [customStep, setCustomStep] = useState<AgentCreateCustomStep>(() =>
    initialTemplateDraft ? 'configure' : 'visual',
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
  const postureRadioRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const stageRef = useRef<DraftStage | null>(null);
  stageRef.current = stage;
  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  const prevDraftRef = useRef<CustomizeTemplatePayload | null | undefined>(initialTemplateDraft);
  const prevModeRef = useRef<'gallery' | 'ai' | 'custom'>(initialMode);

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
      setDefaultMode(initialTemplateDraft.template.defaultMode ?? 'fullAccess');
      setProactivePosture(initialTemplateDraft.template.proactivePosture ?? 'on_demand');
      if (initialTemplateDraft.workspacePath !== undefined) {
        setSelectedWorkspaceId(
          initialTemplateDraft.workspacePath
            ? matchWorkspaceForPlace(initialTemplateDraft.workspacePath, workspaces)?.id ||
                workspaces[0]?.id ||
                ''
            : '__home__'
        );
      }
      setError(null);
      setStage(null);
      setCreateMode('custom');
    } else {
      setStage(initialMode === 'ai' ? { kind: 'idle', seed: '' } : null);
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
    {
      id: AUTOMATIC_MODEL_ID,
      title: t('createModelAutoTitle'),
      detail: t('createModelAutoDetail'),
    },
    ...liveModels.map((model) => ({
      id: model.id,
      title: model.name,
      detail: model.description || t('createModelListedDetail'),
    })),
  ];

  const selectedLiveModel = defaultModel
    ? liveModels.find((model) => model.id === defaultModel) ?? null
    : null;
  const resolvedModelEffort = resolveEffortChoicesForModel(selectedLiveModel);
  const effortDisabledByModel = Boolean(selectedLiveModel && !resolvedModelEffort);
  const effortMenuRows = [
    {
      id: 'default',
      title: t('createModelAutoTitle'),
      detail: t('createEffortAutoDetail'),
    },
    ...(resolvedModelEffort
      ? resolvedModelEffort.choices.map((choice) => ({
          id: choice.id,
          title: choice.label,
          detail: choice.detail,
        }))
      : effortDisabledByModel
        ? []
        : [
            {
              id: 'low',
              title: t('createEffortLowTitle'),
              detail: t('createEffortLowDetail'),
            },
            {
              id: 'medium',
              title: t('createEffortMediumTitle'),
              detail: t('createEffortMediumDetail'),
            },
            {
              id: 'high',
              title: t('createEffortHighTitle'),
              detail: t('createEffortHighDetail'),
            },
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
        ...(submission.workspacePath !== undefined ? { workspacePath: submission.workspacePath } : {}),
        enabledSkillIds: submission.enabledSkillIds,
        enabledRoutineIds: submission.enabledRoutineIds,
        activateRoutinesOnInstall: submission.activateRoutinesOnInstall,
        confirmedByBuilder: true,
      });
      if (res?.agent) {
        onCreated(res.agent);
      }
    } catch (err: unknown) {
      console.warn('[AgentCreatePane] Gallery template install failed:', err);
      setError(
        err instanceof Error
          ? err.message
          : translate(agentShellHubMessages, 'hubTemplateInstallError')
      );
    } finally {
      setGalleryInstalling(false);
    }
  };

  const handleCustomizeTemplateInEditor = (payload: CustomizeTemplatePayload) => {
    setName(resolveTemplateDraftName(agents, payload));
    setPurpose(payload.template.brief);
    setEngine(payload.engine);
    setDefaultMode(payload.template.defaultMode ?? 'fullAccess');
    setProactivePosture(payload.template.proactivePosture ?? 'on_demand');
    if (payload.workspacePath !== undefined) {
      setSelectedWorkspaceId(
        payload.workspacePath
          ? matchWorkspaceForPlace(payload.workspacePath, workspaces)?.id || workspaces[0]?.id || ''
          : '__home__'
      );
    }
    setError(null);
    setCreateMode('custom');
  };

  const selectedPlaceEntries = useMemo(() => {
    if (!selectedWorkspaceId || selectedWorkspaceId === '__home__') return [];
    const matched = workspaces.find((w) => w.id === selectedWorkspaceId);
    const entry = workspacePathValue(matched);
    return entry ? [entry] : [];
  }, [selectedWorkspaceId, workspaces]);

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
        proactivePosture,
        ...(selectedPlaceEntries.length > 0 ? { placeDisplayNames: selectedPlaceEntries } : {}),
        confirmedByBuilder: true,
      });
      onCreated(created);
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : translate(agentShellHubMessages, 'createAgentError')
      );
    } finally {
      setCreating(false);
    }
  };

  const handleStartDraft = async (seedText: string) => {
    const trimmedSeed = seedText.trim();
    if (!trimmedSeed) {
      setError(translate(agentShellHubMessages, 'createDraftSeedRequired'));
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
            : translate(agentShellHubMessages, 'createDraftFailed'),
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
            : translate(agentShellHubMessages, 'createDraftCancelFailed'),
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
            : translate(agentShellHubMessages, 'createDraftCleanupLeave'),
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
        proactivePosture,
        ...(selectedPlaceEntries.length > 0 ? { placeDisplayNames: selectedPlaceEntries } : {}),
        confirmedByBuilder: true,
      });
      stageRef.current = null;
      setStage(null);
      onCreated(created);
    } catch (err: unknown) {
      setStage({
        ...stage,
        accepting: false,
        error:
          err instanceof Error
            ? err.message
            : translate(agentShellHubMessages, 'createDraftSaveFailed'),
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
            : translate(agentShellHubMessages, 'createDraftCleanupRetry'),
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
          {createMode === 'ai' || stage ? <SparklesIcon size={14} /> : <UserRoundPlusIcon size={14} />}
        </span>
        <span className="pane-titlebar__copy">
          <strong id="agent-editor-title">
            {stage ? t('createWithAiTitle') : t('newAgent')}
          </strong>
          <small>
            {stage ? t('createWithAiSubtitle') : t('createNewAgentSubtitle')}
          </small>
        </span>
        <button
          type="button"
          aria-label={t('createCancelAria')}
          className="chrome-button"
          disabled={creating || stage?.kind === 'cleanupRequired'}
          onClick={handleDismissEditor}
          title={
            stage?.kind === 'cleanupRequired'
              ? t('createCleanupTitle')
              : t('createCancelEscTitle')
          }
        >
          <CloseIcon size={14} />
        </button>
      </header>

      {stage === null || stage.kind === 'idle' || stage.kind === 'error' ? (
        <>
          <div className="agent-editor__mode-bar">
            <div className="agent-editor__mode-tabs" role="tablist" aria-label={t('createModeAria')}>
              <button
                type="button"
                role="tab"
                aria-selected={createMode === 'gallery'}
                className={`agent-editor__mode-tab${createMode === 'gallery' ? ' agent-editor__mode-tab--active' : ''}`}
                disabled={creating || galleryInstalling}
                onClick={() => {
                  setError(null);
                  setStage(null);
                  setCreateMode('gallery');
                }}
              >
                {t('createModeGallery')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={createMode === 'ai'}
                className={`agent-editor__mode-tab${createMode === 'ai' ? ' agent-editor__mode-tab--active' : ''}`}
                disabled={creating || galleryInstalling}
                onClick={() => {
                  setError(null);
                  setCreateMode('ai');
                  setStage((prev) =>
                    prev && (prev.kind === 'idle' || prev.kind === 'error')
                      ? prev
                      : { kind: 'idle', seed: purpose },
                  );
                }}
              >
                {t('createModeAi')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={createMode === 'custom'}
                className={`agent-editor__mode-tab${createMode === 'custom' ? ' agent-editor__mode-tab--active' : ''}`}
                disabled={creating || galleryInstalling}
                onClick={() => {
                  setError(null);
                  setStage(null);
                  setCreateMode('custom');
                }}
              >
                {t('createModeCustom')}
              </button>
            </div>
          </div>

          {createMode === 'gallery' ? (
            <AgentTemplatesGallery
              templates={catalogTemplates}
              workspaces={workspaces}
              workspaceId={workspaceId}
              installing={galleryInstalling}
              error={error}
              onInstallTemplate={(submission) => void handleInstallGalleryTemplate(submission)}
              onCustomizeInEditor={handleCustomizeTemplateInEditor}
              onSelectBlankAgent={() => {
                setError(null);
                setStage(null);
                setCreateMode('custom');
              }}
            />
          ) : createMode === 'ai' ? (
            <AgentDraftStagePanel
              stage={stage ?? { kind: 'idle', seed: purpose }}
              engine={engine}
              workspaces={workspaces}
              selectedWorkspaceId={selectedWorkspaceId}
              onSelectWorkspaceId={setSelectedWorkspaceId}
              error={error}
              onStartDraft={handleStartDraft}
              onCancelDraft={handleCancelDraft}
              onAbandonReady={handleAbandonReady}
              onAcceptReady={handleAcceptReady}
              onRetryCleanup={handleRetryCleanup}
              onBackToDetails={() => {
                setStage(null);
                setCreateMode('custom');
              }}
              onUpdateDraftName={(draftName) => {
                setStage((prev) =>
                  prev?.kind === 'ready'
                    ? { ...prev, draft: { ...prev.draft, name: draftName } }
                    : prev,
                );
              }}
              onUpdateDraftBrief={(draftBrief) => {
                setStage((prev) =>
                  prev?.kind === 'ready'
                    ? { ...prev, draft: { ...prev.draft, brief: draftBrief } }
                    : prev,
                );
              }}
              onSelectPresetForDraft={(preset) => {
                setEngine(preset.engine);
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
              <CreateCustomStepBar
                step={customStep}
                disabled={creating}
                onChangeStep={setCustomStep}
              />

              <div className="form-field">
                <label htmlFor="agent-name">{t('createNameLabel')}</label>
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
                  placeholder={t('createNamePlaceholder')}
                />
              </div>

              <AgentAvatarCustomizer
                effectiveId={faceSeed}
                customAvatar={avatar}
                saving={creating}
                expanded={customStep === 'visual'}
                onExpandedChange={(open) => setCustomStep(open ? 'visual' : 'configure')}
                onUpdateAvatar={setAvatar}
                onResetAvatar={() => setAvatar(null)}
              />

              {customStep === 'configure' && (
                <>

              <fieldset className="form-field">
                <legend>{t('createPoweredByLegend')}</legend>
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
                <p className="form-field__hint">{t('createEngineSupportHint')}</p>
              </fieldset>

              <div className="form-field">
                <label htmlFor="agent-model">{t('createModelLabel')}</label>
                <SelectMenu
                  variant="field"
                  label={t('createModelLabel')}
                  value={defaultModel || AUTOMATIC_MODEL_ID}
                  triggerLabel={
                    modelRows.find((row) => row.id === (defaultModel || AUTOMATIC_MODEL_ID))?.title ||
                    t('createModelAutoTitle')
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
                <label htmlFor="agent-mode">{t('createDefaultModeLabel')}</label>
                <SelectMenu
                  variant="field"
                  label={t('createDefaultModeLabel')}
                  value={defaultMode || 'default'}
                  triggerLabel={
                    defaultMode === 'readOnly'
                      ? t('createModeReadOnlyTitle')
                      : defaultMode === 'acceptEdits'
                        ? t('createModeAcceptEditsTitle')
                        : defaultMode === 'fullAccess'
                          ? t('createModeFullAccessTitle')
                          : t('createModelAutoTitle')
                  }
                  disabled={creating}
                  rows={[
                    { id: 'default', title: t('createModelAutoTitle'), detail: t('createModeAutoDetail') },
                    { id: 'readOnly', title: t('createModeReadOnlyTitle'), detail: t('createModeReadOnlyDetail') },
                    { id: 'acceptEdits', title: t('createModeAcceptEditsTitle'), detail: t('createModeAcceptEditsDetail') },
                    { id: 'fullAccess', title: t('createModeFullAccessTitle'), detail: t('createModeFullAccessDetail') },
                  ]}
                  onSelect={(id) => setDefaultMode(id === 'default' ? null : id)}
                />
              </div>

              <div className="form-field">
                <label htmlFor="agent-effort">{t('createReasoningEffortLabel')}</label>
                <SelectMenu
                  variant="field"
                  label={t('createReasoningEffortLabel')}
                  value={effort || 'default'}
                  triggerLabel={
                    effortMenuRows.find((row) => row.id === (effort || 'default'))?.title ||
                    t('createModelAutoTitle')
                  }
                  disabled={creating || effortDisabledByModel}
                  rows={effortMenuRows}
                  onSelect={(id) => setEffort(id === 'default' ? null : id)}
                />
              </div>

              {workspaces.length > 0 && (
                <div className="form-field">
                  <label>{t('galleryProjectLabel')}</label>
                  <SelectMenu
                    variant="field"
                    label={t('galleryProjectLabel')}
                    value={selectedWorkspaceId || '__home__'}
                    triggerLabel={
                      selectedWorkspaceId === '__home__' || !selectedWorkspaceId
                        ? t('galleryProjectHomeOnly')
                        : workspaceLabel(workspaces.find((w) => w.id === selectedWorkspaceId)) ||
                          selectedWorkspaceId
                    }
                    disabled={creating}
                    rows={[
                      ...workspaceSelectRows(workspaces),
                      { id: '__home__', title: t('galleryProjectHomeOnly') },
                    ]}
                    onSelect={(id) => setSelectedWorkspaceId(id)}
                  />
                </div>
              )}

              <fieldset className="form-field">
                <legend>{t('createProactivePostureLegend')}</legend>
                <div
                  role="radiogroup"
                  aria-label={t('createProactivePostureLegend')}
                  className="agent-settings__choice-row agent-settings__choice-row--three"
                  data-testid="create-proactive-posture"
                >
                  {PROACTIVE_POSTURE_OPTIONS.map((opt, idx) => {
                    const isSelected = proactivePosture === opt.id;
                    const optDescription = t(opt.descKey);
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
                        disabled={creating}
                        data-testid={`create-proactive-posture-${opt.id}`}
                        title={optDescription}
                        onClick={() => setProactivePosture(opt.id)}
                        onKeyDown={(e) => {
                          if (
                            e.key !== 'ArrowLeft' &&
                            e.key !== 'ArrowRight' &&
                            e.key !== 'ArrowUp' &&
                            e.key !== 'ArrowDown'
                          ) {
                            return;
                          }
                          e.preventDefault();
                          const delta =
                            e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
                          const nextIndex =
                            (idx + delta + PROACTIVE_POSTURE_OPTIONS.length) %
                            PROACTIVE_POSTURE_OPTIONS.length;
                          const nextOption = PROACTIVE_POSTURE_OPTIONS[nextIndex];
                          if (!nextOption) return;
                          postureRadioRefs.current[nextIndex]?.focus();
                          setProactivePosture(nextOption.id);
                        }}
                      >
                        <strong>{t(opt.labelKey)}</strong>
                        <small>{t(opt.hintKey)}</small>
                      </button>
                    );
                  })}
                </div>
                <p className="form-field__hint">
                  {(() => {
                    const activeOpt = PROACTIVE_POSTURE_OPTIONS.find(
                      (opt) => opt.id === proactivePosture
                    );
                    return activeOpt ? t(activeOpt.descKey) : null;
                  })()}
                </p>
              </fieldset>

              <div className="form-field">
                <label htmlFor="agent-purpose">{t('createBriefLabel')}</label>
                <textarea
                  id="agent-purpose"
                  className="ui-field ui-field--area"
                  maxLength={4000}
                  rows={6}
                  value={purpose}
                  onChange={(e) => setPurpose(e.currentTarget.value)}
                  placeholder={t('createBriefPlaceholder')}
                />
                <p className="form-field__hint">{t('createBriefHint')}</p>
              </div>
                </>
              )}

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
                ? t('createDuplicateNameWarning')
                : t('createChatEnginesHint')}
            </p>
            <button
              type="button"
              className="secondary-button action-button--row agent-editor__cancel"
              disabled={creating}
              onClick={onCancel}
            >
              {t('cancel')}
            </button>
            <button
              type="submit"
              className="primary-button action-button--row agent-editor__create"
              disabled={!canSubmit}
              title={t('createSubmitTitle')}
            >
              {creating ? t('createSubmitCreating') : t('createSubmitButton')}
            </button>
          </footer>
        </form>
          )}
        </>
      ) : (
        <AgentDraftStagePanel
          stage={stage}
          engine={engine}
          workspaces={workspaces}
          selectedWorkspaceId={selectedWorkspaceId}
          onSelectWorkspaceId={setSelectedWorkspaceId}
          error={error}
          onStartDraft={handleStartDraft}
          onCancelDraft={handleCancelDraft}
          onAbandonReady={handleAbandonReady}
          onAcceptReady={handleAcceptReady}
          onRetryCleanup={handleRetryCleanup}
          onBackToDetails={() => {
            setStage(null);
            setCreateMode('custom');
          }}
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
