import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import {
  BUILT_IN_QUICK_ACTIONS,
  filterQuickSkills,
  normalizePluginSkills,
  useSkillsPanelData,
} from './skillsPanelData';
import {
  listInstalledPlugins,
  type PluginRecordDto,
} from '../ipc/pluginRuntime';

vi.mock('../ipc/pluginRuntime', () => ({
  listInstalledPlugins: vi.fn(),
}));

function makePlugin(overrides: Partial<PluginRecordDto> = {}): PluginRecordDto {
  return {
    dirId: 'vercel-plugin',
    name: 'vercel-plugin',
    displayName: 'Vercel Plugin',
    description: 'Deployment and runtime workflows',
    keywords: [],
    suggestedPrompts: [],
    source: 'globalKite',
    format: 'native',
    rootPath: '/plugins/vercel-plugin',
    enabled: true,
    canUninstall: true,
    hasHooks: false,
    skills: [
      {
        id: 'deploy-check',
        name: 'Deploy Check',
        description: 'Verify preview deployment readiness',
      },
    ],
    ruleNames: [],
    agentSlugs: [],
    mcpServers: [],
    sidecars: [],
    ...overrides,
  };
}

describe('skillsPanelData', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listInstalledPlugins).mockResolvedValue([]);
  });

  it('provides clean-room built-in quick actions across categories', () => {
    expect(BUILT_IN_QUICK_ACTIONS.length).toBeGreaterThanOrEqual(5);
    const categories = new Set(BUILT_IN_QUICK_ACTIONS.map((a) => a.category));
    expect(categories.has('workflow')).toBe(true);
    expect(categories.has('verification')).toBe(true);
    expect(categories.has('context')).toBe(true);
  });

  it('normalizes enabled plugin skills and skips disabled plugins or duplicate IDs', () => {
    const plugins: PluginRecordDto[] = [
      makePlugin({
        dirId: 'alpha',
        displayName: 'Alpha Pack',
        enabled: true,
        skills: [
          {
            id: 'audit',
            name: 'Security Audit',
            description: 'Check auth guards and permissions',
          },
          {
            id: 'audit',
            name: 'Security Audit Duplicate',
            description: 'Should be deduplicated',
          },
        ],
      }),
      makePlugin({
        dirId: 'disabled-pack',
        displayName: 'Disabled Pack',
        enabled: false,
        skills: [
          {
            id: 'hidden',
            name: 'Hidden Skill',
            description: 'Must not appear',
          },
        ],
      }),
    ];

    const normalized = normalizePluginSkills(plugins);
    expect(normalized).toHaveLength(1);
    expect(normalized[0]).toEqual({
      id: 'plugin:alpha:audit',
      name: 'Security Audit',
      description: 'Check auth guards and permissions',
      source: 'plugin',
      sourceLabel: 'Alpha Pack',
      triggerText: 'Use the "Security Audit" skill from Alpha Pack.',
      category: 'plugin',
    });
  });

  it('filters quick skills deterministically by category and search query', () => {
    const pluginItems = normalizePluginSkills([makePlugin()]);
    const combined = [...pluginItems, ...BUILT_IN_QUICK_ACTIONS];

    expect(filterQuickSkills(combined, '', 'all')).toHaveLength(combined.length);
    expect(filterQuickSkills(combined, '', 'plugin')).toHaveLength(1);
    expect(filterQuickSkills(combined, 'deploy', 'all').map((s) => s.id)).toEqual([
      'plugin:vercel-plugin:deploy-check',
    ]);
    expect(filterQuickSkills(combined, 'kite-ctx', 'context').map((s) => s.id)).toEqual([
      'builtin:context-audit',
    ]);
    expect(filterQuickSkills(combined, 'non-existent-xyz', 'all')).toEqual([]);
  });

  it('loads plugin skills via IPC and falls back cleanly with explicit error on failure', async () => {
    vi.mocked(listInstalledPlugins).mockResolvedValueOnce([makePlugin()]);

    const { result } = renderHook(() => useSkillsPanelData());

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
      expect(result.current.pluginSkillCount).toBe(1);
    });
    expect(result.current.error).toBeNull();
    expect(result.current.items).toHaveLength(1 + BUILT_IN_QUICK_ACTIONS.length);

    vi.mocked(listInstalledPlugins).mockRejectedValueOnce(
      new Error('Plugin runtime unavailable')
    );
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await act(async () => {
      await result.current.refresh();
    });

    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();

    expect(result.current.error).toBe('Plugin runtime unavailable');
    expect(result.current.pluginSkillCount).toBe(0);
    expect(result.current.items).toEqual([...BUILT_IN_QUICK_ACTIONS]);
  });
});
