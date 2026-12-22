import { useCallback } from 'react';
import { invokeCommand } from '../../../../lib/ipc';
import { translate } from '../../../../lib/i18n';
import { agentShellHubMessages } from '../../../../lib/i18n/messages/agentShellHub';
import type { AgentSuggestion } from '../../../../lib/ipc/agentSuggestions';
import type { AgentProfile, Workspace } from '../../../../types';
import { resolveAgentDefaultWorkspaceId } from '../agentWorkspace';
import {
  MEMORY_DELIMITER,
  parseMemoryEntries,
  type AgentMindSnapshot,
  type FullAgentProfile,
  type LearnedSkillDocument,
  type MemoryTarget,
} from '../types';
import {
  mergeAgentUpdateIntoFullProfile,
  profileToSettingsDraft,
  type AgentSettingsDraft,
  type AgentViewMode,
} from './agentsViewTypes';

export interface UseAgentsViewMutationsParams {
  profile: FullAgentProfile | null;
  mind: AgentMindSnapshot | null;
  memoryTarget: MemoryTarget;
  lastDeletedEntry: { target: MemoryTarget; index: number; text: string } | null;
  skillDocument: LearnedSkillDocument | null;
  settingsDraft: AgentSettingsDraft;
  agents: AgentProfile[];
  workspaces?: Workspace[];
  workspaceId?: string | null;
  selectedAgentId: string | null;
  onAgentUpdated?: (agent: AgentProfile) => void;
  setInternalAgents: React.Dispatch<React.SetStateAction<AgentProfile[]>>;
  setProfile: React.Dispatch<React.SetStateAction<FullAgentProfile | null>>;
  setMind: React.Dispatch<React.SetStateAction<AgentMindSnapshot | null>>;
  setLoading: React.Dispatch<React.SetStateAction<boolean>>;
  setError: React.Dispatch<React.SetStateAction<string | null>>;
  setMemorySaving: React.Dispatch<React.SetStateAction<boolean>>;
  setLastDeletedEntry: React.Dispatch<
    React.SetStateAction<{ target: MemoryTarget; index: number; text: string } | null>
  >;
  setSelectedSkillId: React.Dispatch<React.SetStateAction<string | null>>;
  setSkillDocument: React.Dispatch<React.SetStateAction<LearnedSkillDocument | null>>;
  setSkillLoading: React.Dispatch<React.SetStateAction<boolean>>;
  setSkillSaving: React.Dispatch<React.SetStateAction<boolean>>;
  setInstallingStarterId: React.Dispatch<React.SetStateAction<string | null>>;
  setSettingsDraft: React.Dispatch<React.SetStateAction<AgentSettingsDraft>>;
  setSettingsDirty: React.Dispatch<React.SetStateAction<boolean>>;
  setPendingSuggestionsCount: React.Dispatch<React.SetStateAction<number>>;
  setViewMode: (mode: AgentViewMode) => void;
  loadAgentData: (agentId: string) => Promise<void>;
  showNotification: (message: string) => void;
}

export function useAgentsViewMutations(params: UseAgentsViewMutationsParams) {
  const {
    profile,
    mind,
    memoryTarget,
    lastDeletedEntry,
    skillDocument,
    settingsDraft,
    agents,
    workspaces,
    workspaceId,
    selectedAgentId,
    onAgentUpdated,
    setInternalAgents,
    setProfile,
    setMind,
    setLoading,
    setError,
    setMemorySaving,
    setLastDeletedEntry,
    setSelectedSkillId,
    setSkillDocument,
    setSkillLoading,
    setSkillSaving,
    setInstallingStarterId,
    setSettingsDraft,
    setSettingsDirty,
    setPendingSuggestionsCount,
    setViewMode,
    loadAgentData,
    showNotification,
  } = params;

  const handleStartSuggestionInChat = useCallback(
    async (suggestion: AgentSuggestion) => {
      const targetAgentId = suggestion.agentId || selectedAgentId;
      const promptText = (suggestion.ask || suggestion.title || '').trim();
      setPendingSuggestionsCount((prev) => Math.max(0, prev - 1));
      setViewMode('chats');
      if (!targetAgentId || !promptText) return;
      try {
        const suggestionAgent = agents.find((a) => a.id === targetAgentId) ?? null;
        const resolvedSuggestionWs = resolveAgentDefaultWorkspaceId(
          suggestionAgent,
          workspaces ?? [],
          workspaceId ?? null,
        );
        const created = await invokeCommand<{ id?: string; thread?: { id?: string } }>('create_agent_chat', {
          agentId: targetAgentId,
          workspaceId: suggestion.workspaceId ?? resolvedSuggestionWs ?? null,
          title: suggestion.title.slice(0, 72),
        });
        const nextThreadId = created?.thread?.id || created?.id;
        if (nextThreadId) {
          await invokeCommand('start_agent_chat_turn', {
            threadId: nextThreadId,
            agentId: targetAgentId,
            prompt: promptText,
            attachments: [],
          });
          window.dispatchEvent(
            new CustomEvent('kite:select-thread', {
              detail: { threadId: nextThreadId, agentId: targetAgentId, mode: 'agent' },
            }),
          );
        }
      } catch (err) {
        console.warn('[AgentsView] Could not launch suggestion in agent chat:', err);
      }
    },
    [agents, selectedAgentId, setPendingSuggestionsCount, setViewMode, workspaceId, workspaces],
  );

  const handleSaveRawMemory = async (draft: string) => {
    const activeRevision = memoryTarget === 'memory' ? mind?.memoryRevision : mind?.userRevision;
    if (!profile || !mind || !activeRevision) return;
    setMemorySaving(true);
    setError(null);
    try {
      const updatedMind = await invokeCommand<AgentMindSnapshot>('write_agent_memory', {
        agentId: profile.id,
        target: memoryTarget,
        text: draft,
        editKind: 'rawBuilderEdit',
        expectedRevision: activeRevision,
        confirmedByBuilder: true,
      });
      setMind(updatedMind);
      showNotification(translate(agentShellHubMessages, 'rawMemorySaved'));
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to save raw memory:', err);
      setError(err instanceof Error ? err.message : translate(agentShellHubMessages, 'rawMemorySaveError'));
    } finally {
      setMemorySaving(false);
    }
  };

  const handleAddMemoryNote = async (text: string) => {
    const activeText = memoryTarget === 'memory' ? mind?.memory : mind?.user;
    const activeRevision = memoryTarget === 'memory' ? mind?.memoryRevision : mind?.userRevision;
    if (!profile || !mind || !activeRevision) return;

    const currentEntries = parseMemoryEntries(activeText || '');
    if (currentEntries.includes(text)) return;

    const nextEntries = [...currentEntries, text];
    const joinedText = nextEntries.join(MEMORY_DELIMITER);

    setMemorySaving(true);
    setError(null);
    try {
      const updatedMind = await invokeCommand<AgentMindSnapshot>('write_agent_memory', {
        agentId: profile.id,
        target: memoryTarget,
        text: joinedText,
        editKind: 'structured',
        expectedRevision: activeRevision,
        confirmedByBuilder: true,
      });
      setMind(updatedMind);
      showNotification(translate(agentShellHubMessages, 'memoryNoteAdded'));
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to add note:', err);
      setError(err instanceof Error ? err.message : translate(agentShellHubMessages, 'memoryNoteAddError'));
    } finally {
      setMemorySaving(false);
    }
  };

  const handleSaveInlineEntry = async (index: number, draft: string) => {
    const activeText = memoryTarget === 'memory' ? mind?.memory : mind?.user;
    const activeRevision = memoryTarget === 'memory' ? mind?.memoryRevision : mind?.userRevision;
    if (!profile || !mind || !activeRevision) return;

    const currentEntries = parseMemoryEntries(activeText || '');
    const trimmed = draft.trim();
    const nextEntries = [...currentEntries];

    if (trimmed.length === 0) {
      nextEntries.splice(index, 1);
    } else {
      nextEntries[index] = trimmed;
    }
    const joinedText = nextEntries.join(MEMORY_DELIMITER);

    setMemorySaving(true);
    setError(null);
    try {
      const updatedMind = await invokeCommand<AgentMindSnapshot>('write_agent_memory', {
        agentId: profile.id,
        target: memoryTarget,
        text: joinedText,
        editKind: 'structured',
        expectedRevision: activeRevision,
        confirmedByBuilder: true,
      });
      setMind(updatedMind);
      showNotification(translate(agentShellHubMessages, 'memoryEntryUpdated'));
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to edit entry:', err);
      setError(err instanceof Error ? err.message : translate(agentShellHubMessages, 'memoryEntryUpdateError'));
    } finally {
      setMemorySaving(false);
    }
  };

  const handleDeleteEntry = async (index: number, text: string) => {
    const activeText = memoryTarget === 'memory' ? mind?.memory : mind?.user;
    const activeRevision = memoryTarget === 'memory' ? mind?.memoryRevision : mind?.userRevision;
    if (!profile || !mind || !activeRevision) return;

    const currentEntries = parseMemoryEntries(activeText || '');
    const nextEntries = [...currentEntries];
    nextEntries.splice(index, 1);
    const joinedText = nextEntries.join(MEMORY_DELIMITER);

    setMemorySaving(true);
    setError(null);
    try {
      const updatedMind = await invokeCommand<AgentMindSnapshot>('write_agent_memory', {
        agentId: profile.id,
        target: memoryTarget,
        text: joinedText,
        editKind: 'structured',
        expectedRevision: activeRevision,
        confirmedByBuilder: true,
      });
      setMind(updatedMind);
      setLastDeletedEntry({ target: memoryTarget, index, text });
      showNotification(translate(agentShellHubMessages, 'memoryEntryRemoved'));
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to delete entry:', err);
      setError(err instanceof Error ? err.message : translate(agentShellHubMessages, 'memoryEntryDeleteError'));
    } finally {
      setMemorySaving(false);
    }
  };

  const handleUndoDeleteEntry = async () => {
    const activeText = memoryTarget === 'memory' ? mind?.memory : mind?.user;
    const activeRevision = memoryTarget === 'memory' ? mind?.memoryRevision : mind?.userRevision;
    if (!lastDeletedEntry || lastDeletedEntry.target !== memoryTarget || !profile || !mind || !activeRevision) return;

    const currentEntries = parseMemoryEntries(activeText || '');
    const nextEntries = [...currentEntries];
    const targetIdx = Math.min(lastDeletedEntry.index, nextEntries.length);
    nextEntries.splice(targetIdx, 0, lastDeletedEntry.text);
    const joinedText = nextEntries.join(MEMORY_DELIMITER);

    setMemorySaving(true);
    setError(null);
    try {
      const updatedMind = await invokeCommand<AgentMindSnapshot>('write_agent_memory', {
        agentId: profile.id,
        target: memoryTarget,
        text: joinedText,
        editKind: 'structured',
        expectedRevision: activeRevision,
        confirmedByBuilder: true,
      });
      setMind(updatedMind);
      setLastDeletedEntry(null);
      showNotification(translate(agentShellHubMessages, 'memoryEntryRestored'));
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to undo delete:', err);
      setError(err instanceof Error ? err.message : translate(agentShellHubMessages, 'memoryEntryRestoreError'));
    } finally {
      setMemorySaving(false);
    }
  };

  const handleSelectSkill = async (skillId: string) => {
    if (!profile) return;
    setSelectedSkillId(skillId);
    setSkillLoading(true);
    setError(null);
    try {
      const doc = await invokeCommand<LearnedSkillDocument>('load_agent_skill', {
        agentId: profile.id,
        skillId,
      });
      setSkillDocument(doc);
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to load skill document:', err);
      setError(err instanceof Error ? err.message : translate(agentShellHubMessages, 'skillOpenError'));
    } finally {
      setSkillLoading(false);
    }
  };

  const handleSaveSkill = async (source: string) => {
    if (!profile || !skillDocument) return;
    if (source.trim().length === 0) {
      setError(translate(agentShellHubMessages, 'skillEmptyError'));
      return;
    }
    setSkillSaving(true);
    setError(null);
    try {
      const updatedMind = await invokeCommand<AgentMindSnapshot>('write_agent_skill', {
        agentId: profile.id,
        skillId: skillDocument.id,
        source,
        expectedRevision: skillDocument.revision,
        confirmedByBuilder: true,
      });
      setMind(updatedMind);
      await handleSelectSkill(skillDocument.id);
      showNotification(translate(agentShellHubMessages, 'skillSaved', { name: skillDocument.name }));
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to save skill:', err);
      setError(err instanceof Error ? err.message : translate(agentShellHubMessages, 'skillSaveError'));
    } finally {
      setSkillSaving(false);
    }
  };

  const handleDeleteSkill = async () => {
    if (!profile || !skillDocument) return;
    setSkillSaving(true);
    setError(null);
    try {
      const result = await invokeCommand<{ removed: boolean; mind: AgentMindSnapshot }>('remove_agent_skill', {
        agentId: profile.id,
        skillId: skillDocument.id,
        expectedRevision: skillDocument.revision,
        confirmedByBuilder: true,
      });
      setMind(result.mind);
      setSelectedSkillId(null);
      setSkillDocument(null);
      showNotification(translate(agentShellHubMessages, 'skillDeleted', { name: skillDocument.name }));
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to delete skill:', err);
      setError(err instanceof Error ? err.message : translate(agentShellHubMessages, 'skillDeleteError'));
    } finally {
      setSkillSaving(false);
    }
  };

  const handleInstallStarter = async (starterId: string) => {
    if (!profile) return;
    setInstallingStarterId(starterId);
    setError(null);
    try {
      const res = await invokeCommand<{ installed: boolean; mind: AgentMindSnapshot }>('install_agent_starter', {
        agentId: profile.id,
        starterId,
        confirmedByBuilder: true,
      });
      setMind(res.mind);
      showNotification(translate(agentShellHubMessages, 'starterInstalled', { id: starterId }));
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to install starter:', err);
      setError(err instanceof Error ? err.message : translate(agentShellHubMessages, 'starterInstallError'));
    } finally {
      setInstallingStarterId(null);
    }
  };

  const handleSaveSettings = async () => {
    if (!profile) return;
    setLoading(true);
    setError(null);
    try {
      const updatedProfile = await invokeCommand<AgentProfile>('update_agent_profile', {
        agentId: profile.id,
        name: settingsDraft.name,
        brief: settingsDraft.purpose,
        engine: settingsDraft.engine,
        avatar: settingsDraft.avatar
          ? typeof settingsDraft.avatar === 'string'
            ? settingsDraft.avatar
            : JSON.stringify(settingsDraft.avatar)
          : null,
        memoryBudget: settingsDraft.memoryBudget,
        reflectionMode: settingsDraft.reflectionMode,
        allowAgentScheduling: settingsDraft.allowAgentScheduling,
        allowAgentMessaging: settingsDraft.allowAgentMessaging,
        proactivePosture: settingsDraft.proactivePosture ?? profile.proactivePosture ?? 'on_demand',
        syncStarterRoutines: settingsDraft.syncStarterRoutines ?? true,
        defaultMode: settingsDraft.defaultMode,
        defaultPlan: settingsDraft.defaultPlan ? 'true' : 'false',
        defaultModel: settingsDraft.defaultModel,
        defaultProviderOptions: settingsDraft.defaultProviderOptions ?? [],
        placeDisplayNames: settingsDraft.placeDisplayNames ?? [],
        disabledPluginIds: settingsDraft.disabledPluginIds ?? [],
        toolPolicies: settingsDraft.toolPolicies ?? {},
        maxTurnsPerRun: settingsDraft.maxTurnsPerRun ?? null,
        maxDurationSecs: settingsDraft.maxDurationSecs ?? null,
        failoverEngines: settingsDraft.failoverEngines ?? [],
        sensitivePathRules: settingsDraft.sensitivePathRules ?? [],
      });
      if (updatedProfile) {
        setProfile((prev) =>
          prev && prev.id === updatedProfile.id
            ? mergeAgentUpdateIntoFullProfile(prev, updatedProfile)
            : prev,
        );
      }
      if (onAgentUpdated && updatedProfile) {
        onAgentUpdated(updatedProfile);
      } else {
        const updatedRoster = await invokeCommand<AgentProfile[]>('list_agent_profiles');
        setInternalAgents(updatedRoster);
      }
      setSettingsDirty(false);
      void loadAgentData(profile.id);
      window.dispatchEvent(new CustomEvent('kite:routines-changed'));
      showNotification(translate(agentShellHubMessages, 'settingsSaved'));
    } catch (err: unknown) {
      console.error('[AgentsView] Failed to save settings:', err);
      setError(err instanceof Error ? err.message : translate(agentShellHubMessages, 'settingsSaveError'));
    } finally {
      setLoading(false);
    }
  };

  const handleRevertSettings = () => {
    if (!profile) return;
    setSettingsDraft(profileToSettingsDraft(profile));
    setSettingsDirty(false);
  };

  return {
    handleStartSuggestionInChat,
    handleSaveRawMemory,
    handleAddMemoryNote,
    handleSaveInlineEntry,
    handleDeleteEntry,
    handleUndoDeleteEntry,
    handleSelectSkill,
    handleSaveSkill,
    handleDeleteSkill,
    handleInstallStarter,
    handleSaveSettings,
    handleRevertSettings,
  };
}
