import type {
  AgentTemplateCatalogItem,
  BundledSkillSummary,
  SuggestedRoutineSummary,
  TemplateCategoryId,
  TemplateCategoryMeta,
} from '../../../lib/ipc/agentTemplates';

export const TEMPLATE_CATEGORIES: Array<{ id: 'all' | TemplateCategoryId; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'proactive', label: 'Proactive' },
  { id: 'coding', label: 'Coding' },
  { id: 'releases', label: 'Releases' },
  { id: 'support', label: 'Support' },
  { id: 'planning', label: 'Planning' },
  { id: 'ops', label: 'Ops' },
  { id: 'personal', label: 'Personal' },
];

export const CATEGORY_LABELS: Record<TemplateCategoryId, string> = {
  proactive: 'Proactive',
  coding: 'Coding',
  releases: 'Releases',
  support: 'Support',
  planning: 'Planning',
  ops: 'Ops',
  personal: 'Personal',
};

export interface RoutineSpecOverrides {
  cadence?: Record<string, unknown>;
  permissionMode?: string;
  routineMode?: SuggestedRoutineSummary['routineMode'];
  backgroundPreset?: SuggestedRoutineSummary['backgroundPreset'];
  precheckCommand?: string | null;
  precheckExpect?: SuggestedRoutineSummary['precheckExpect'];
  isolationMode?: SuggestedRoutineSummary['isolationMode'];
  commitPolicy?: SuggestedRoutineSummary['commitPolicy'];
  outputActions?: string[];
  missedRunPolicy?: SuggestedRoutineSummary['missedRunPolicy'];
  scriptCommand?: string | null;
  scriptEscalateOnNonzero?: boolean;
  scriptEscalateOnPattern?: string | null;
}

export function cloneSkill(skill: BundledSkillSummary): BundledSkillSummary {
  return { ...skill };
}

export function cloneRoutine(r: SuggestedRoutineSummary): SuggestedRoutineSummary {
  return {
    ...r,
    cadence: r.cadence ? { ...r.cadence } : {},
    ...(r.outputActions !== undefined ? { outputActions: [...r.outputActions] } : {}),
  };
}

export function cloneCatalogItem(item: AgentTemplateCatalogItem): AgentTemplateCatalogItem {
  return {
    ...item,
    bundledSkills: item.bundledSkills.map(cloneSkill),
    suggestedRoutines: item.suggestedRoutines.map(cloneRoutine),
    suggestedEvents: [...item.suggestedEvents],
    examplePrompts: [...item.examplePrompts] as [string, string],
    ...(item.linkedSkillRefs !== undefined ? { linkedSkillRefs: [...item.linkedSkillRefs] } : {}),
    ...(item.toolPolicies !== undefined ? { toolPolicies: { ...item.toolPolicies } } : {}),
    ...(item.knowledgePackGlobs !== undefined
      ? { knowledgePackGlobs: [...item.knowledgePackGlobs] }
      : {}),
  };
}

function mergeArrayById<T extends { id: string }>(
  baseItems: T[],
  remoteItems: T[],
  cloneItem: (item: T) => T,
): T[] {
  const baseById = new Map(baseItems.map((entry) => [entry.id, entry]));
  return remoteItems.map((remoteItem) => {
    const baseItem = baseById.get(remoteItem.id);
    if (!baseItem) {
      return cloneItem(remoteItem);
    }
    const merged = cloneItem(baseItem);
    for (const key of Object.keys(remoteItem) as Array<keyof T>) {
      const value = remoteItem[key];
      if (value === undefined) continue;
      merged[key] = value;
    }
    return cloneItem(merged);
  });
}

export function mergeCatalogItem(
  base: AgentTemplateCatalogItem | undefined,
  remote: AgentTemplateCatalogItem,
): AgentTemplateCatalogItem {
  if (!base) {
    return cloneCatalogItem(remote);
  }
  const merged: AgentTemplateCatalogItem = cloneCatalogItem(base);
  const keys = Object.keys(remote) as Array<keyof AgentTemplateCatalogItem>;
  for (const key of keys) {
    const value = remote[key];
    if (value === undefined) continue;
    if (key === 'bundledSkills' && Array.isArray(remote.bundledSkills)) {
      merged.bundledSkills = mergeArrayById(base.bundledSkills, remote.bundledSkills, cloneSkill);
      continue;
    }
    if (key === 'suggestedRoutines' && Array.isArray(remote.suggestedRoutines)) {
      merged.suggestedRoutines = mergeArrayById(
        base.suggestedRoutines,
        remote.suggestedRoutines,
        cloneRoutine,
      );
      continue;
    }
    (merged as unknown as Record<string, unknown>)[key] = value;
  }
  return cloneCatalogItem(merged);
}

export function orderByRemoteCategories(
  items: AgentTemplateCatalogItem[],
  remoteCategories?: TemplateCategoryMeta[],
): AgentTemplateCatalogItem[] {
  if (!Array.isArray(remoteCategories) || remoteCategories.length === 0) {
    return items;
  }
  const rank = new Map<string, number>();
  remoteCategories.forEach((cat, idx) => {
    if (cat?.id) {
      rank.set(cat.id, idx);
    }
  });
  if (rank.size === 0) {
    return items;
  }
  return items
    .map((item, idx) => ({ item, idx, catRank: rank.get(item.category) ?? Number.MAX_SAFE_INTEGER }))
    .sort((a, b) => (a.catRank !== b.catRank ? a.catRank - b.catRank : a.idx - b.idx))
    .map((entry) => entry.item);
}
