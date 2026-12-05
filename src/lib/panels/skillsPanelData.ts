import { useCallback, useEffect, useRef, useState } from 'react';
import {
  listInstalledPlugins,
  type PluginRecordDto,
} from '../ipc/pluginRuntime';

export type SkillCategory =
  | 'all'
  | 'plugin'
  | 'workflow'
  | 'verification'
  | 'context';

export interface QuickSkillItem {
  id: string;
  name: string;
  description: string;
  source: 'plugin' | 'builtin';
  sourceLabel: string;
  triggerText: string;
  category: Exclude<SkillCategory, 'all'>;
}

export const BUILT_IN_QUICK_ACTIONS: readonly QuickSkillItem[] = Object.freeze([
  {
    id: 'builtin:diff-review',
    name: 'Diff Review',
    description:
      'Inspect workspace changes for regressions, edge cases, and missing test coverage.',
    source: 'builtin',
    sourceLabel: 'Kite Workflow',
    triggerText:
      'Review the current workspace diff for correctness, regressions, and missing tests.',
    category: 'verification',
  },
  {
    id: 'builtin:quality-gate',
    name: 'Run Quality Gate',
    description:
      'Validate IPC handler parity, design tokens, TypeScript compilation, and unit tests.',
    source: 'builtin',
    sourceLabel: 'Kite Verification',
    triggerText:
      'Run the workspace quality gate (npm run verify:gate) and summarize any findings.',
    category: 'verification',
  },
  {
    id: 'builtin:context-audit',
    name: 'Context Audit',
    description:
      'Check kite-ctx compression metrics, cache hit rates, and session token efficiency.',
    source: 'builtin',
    sourceLabel: 'Kite Context',
    triggerText:
      'Audit context usage with kite-ctx and report cache hit rate and token savings.',
    category: 'context',
  },
  {
    id: 'builtin:odd-spec-draft',
    name: 'ODD Spec Draft',
    description:
      'Author or update an Organic Driven Development feature specification under odd/tasks/.',
    source: 'builtin',
    sourceLabel: 'Kite Workflow',
    triggerText:
      'Draft an ODD feature specification under odd/tasks/ with numbered S# specs and tasks.',
    category: 'workflow',
  },
  {
    id: 'builtin:subagent-summary',
    name: 'Subagent Summary',
    description:
      'Consolidate active and finished subagent outputs, modified files, and open blockers.',
    source: 'builtin',
    sourceLabel: 'Kite Workflow',
    triggerText:
      'Summarize all active and completed subagent runs, changed files, and open blockers.',
    category: 'workflow',
  },
  {
    id: 'builtin:compact-handoff',
    name: 'Compact Handoff',
    description:
      'Produce a concise session handoff note with verified paths, decisions, and next steps.',
    source: 'builtin',
    sourceLabel: 'Kite Context',
    triggerText:
      'Generate a compact handoff summary with verified file paths, decisions, and next steps.',
    category: 'context',
  },
]);

export function normalizePluginSkills(
  plugins: readonly PluginRecordDto[]
): QuickSkillItem[] {
  if (!Array.isArray(plugins) || plugins.length === 0) return [];

  const items: QuickSkillItem[] = [];
  const seenIds = new Set<string>();

  for (const plugin of plugins) {
    if (!plugin || !plugin.enabled) continue;
    const skills = Array.isArray(plugin.skills) ? plugin.skills : [];
    const sourceLabel =
      plugin.displayName?.trim() || plugin.name?.trim() || plugin.dirId;

    for (const skill of skills) {
      if (!skill) continue;
      const skillKey = skill.id?.trim() || skill.name?.trim();
      if (!skillKey) continue;

      const id = `plugin:${plugin.dirId}:${skillKey}`;
      if (seenIds.has(id)) continue;
      seenIds.add(id);

      const name = skill.name?.trim() || skillKey;
      const description =
        skill.description?.trim() ||
        plugin.description?.trim() ||
        `Skill provided by ${sourceLabel}`;

      items.push({
        id,
        name,
        description,
        source: 'plugin',
        sourceLabel,
        triggerText: `Use the "${name}" skill from ${sourceLabel}.`,
        category: 'plugin',
      });
    }
  }

  return items;
}

export function filterQuickSkills(
  items: readonly QuickSkillItem[],
  query: string,
  category: SkillCategory
): QuickSkillItem[] {
  const normalizedQuery = query.trim().toLowerCase();

  return items.filter((item) => {
    if (category !== 'all' && item.category !== category) {
      return false;
    }
    if (!normalizedQuery) {
      return true;
    }
    return (
      item.name.toLowerCase().includes(normalizedQuery) ||
      item.description.toLowerCase().includes(normalizedQuery) ||
      item.sourceLabel.toLowerCase().includes(normalizedQuery) ||
      item.triggerText.toLowerCase().includes(normalizedQuery) ||
      item.category.toLowerCase().includes(normalizedQuery)
    );
  });
}

export function useSkillsPanelData(): {
  items: QuickSkillItem[];
  pluginSkillCount: number;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
} {
  const [items, setItems] = useState<QuickSkillItem[]>(() => [
    ...BUILT_IN_QUICK_ACTIONS,
  ]);
  const [pluginSkillCount, setPluginSkillCount] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    if (mountedRef.current) {
      setLoading(true);
      setError(null);
    }
    try {
      const plugins = await listInstalledPlugins();
      if (!mountedRef.current) return;
      const pluginSkills = normalizePluginSkills(plugins);
      setPluginSkillCount(pluginSkills.length);
      setItems([...pluginSkills, ...BUILT_IN_QUICK_ACTIONS]);
    } catch (err) {
      const message =
        err instanceof Error && err.message.trim().length > 0
          ? err.message.trim()
          : 'Failed to load installed plugin skills';
      console.warn('[useSkillsPanelData] Failed to load plugin skills:', err);
      if (mountedRef.current) {
        setError(message);
        setPluginSkillCount(0);
        setItems([...BUILT_IN_QUICK_ACTIONS]);
      }
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return {
    items,
    pluginSkillCount,
    loading,
    error,
    refresh,
  };
}
