import { describe, expect, it } from 'vitest';
import {
  buildAsrHints,
  formatAsrHintsForPrompt,
  MAX_ASR_HINTS,
  MAX_ASR_HINTS_CHARS,
} from './asrHints';

describe('asrHints — Domain Vocabulary Biasing', () => {
  it('collects deduplicated core terms, workspace, branch, agents, threads, stage titles, and extraTerms', () => {
    const hints = buildAsrHints(
      {
        workspaceName: 'Kite Code',
        gitBranch: 'feat/voice-talker-thinker',
        boundAgentName: 'Sentinel',
        autonomousAgents: [
          { id: 'ag-1', name: 'Nova', engine: 'claude', status: 'running' },
          { id: 'ag-2', name: 'Orion', engine: 'codex', status: 'idle' },
        ],
        activeThreads: [
          {
            id: 'th-1',
            title: 'Refactor RightDock WebView2',
            provider: 'claude',
            status: 'running',
            updatedAtUnixMs: Date.now(),
          },
        ],
        stage: {
          workMode: 'chat',
          threadSurface: 'thread',
          activeOverlay: 'none',
          selectedThreadId: 'th-1',
          selectedThreadTitle: 'VoicePipeline Audit',
          selectedAgentId: null,
          openThreadIds: ['th-1'],
          focusedThreadId: 'th-1',
          splitPaneCount: 1,
          rightDockVisible: true,
          rightDockScopeKey: 'th-1',
          rightDockTabs: ['browser'],
          rightDockActiveTab: 'browser',
          browserTitle: 'Localhost Storybook',
          updatedAt: Date.now(),
        } as any,
      },
      ['Playwright', 'Argos', 'WebRTC']
    );

    expect(hints.length).toBeLessThanOrEqual(MAX_ASR_HINTS);
    expect(hints).toContain('Argos');
    expect(hints).toContain('RightDock');
    expect(hints).toContain('Worktree');
    expect(hints).toContain('ODD');
    expect(hints).toContain('Subagent');
    expect(hints).toContain('Kite Code');
    expect(hints).toContain('Sentinel');
    expect(hints).toContain('Nova');
    expect(hints).toContain('WebView2');
    expect(hints).toContain('Playwright');
    expect(hints).toContain('WebRTC');

    const lower = hints.map((h) => h.toLowerCase());
    expect(new Set(lower).size).toBe(lower.length);
  });

  it('filters secrets, drive-letter paths, UUIDs, and tokens <2 or >40 chars', () => {
    const hints = buildAsrHints(
      {
        workspaceName: 'C:\\Users\\PC\\secret-repo',
        gitBranch: 'feat/ok-branch',
        autonomousAgents: [
          { id: '1', name: 'sk-1234567890abcdef', engine: 'claude', status: 'idle' },
          { id: '2', name: 'a', engine: 'claude', status: 'idle' },
          {
            id: '3',
            name: 'X'.repeat(45),
            engine: 'claude',
            status: 'idle',
          },
          {
            id: '4',
            name: '123e4567-e89b-12d3-a456-426614174000',
            engine: 'claude',
            status: 'idle',
          },
          { id: '5', name: 'ValidAgent', engine: 'claude', status: 'idle' },
        ],
      },
      ['AIzaSyDummySecretKey123', 'D:/Projects/private', 'z', 'CleanTerm']
    );

    expect(hints).toContain('ValidAgent');
    expect(hints).toContain('CleanTerm');
    expect(hints.some((h) => h.includes('C:\\') || h.includes('D:/'))).toBe(false);
    expect(hints.some((h) => h.startsWith('sk-') || h.startsWith('AIza'))).toBe(false);
    expect(hints.some((h) => h.length < 2 || h.length > 40)).toBe(false);
    expect(hints.some((h) => h.includes('123e4567-e89b'))).toBe(false);
  });

  it('caps output at MAX_ASR_HINTS even when many extraTerms are supplied', () => {
    const extra = Array.from({ length: 60 }, (_, i) => `CustomTerm${i}`);
    const hints = buildAsrHints(undefined, extra);
    expect(hints.length).toBe(MAX_ASR_HINTS);
  });

  it('formats a compact VOCABULARIO ASR prompt line strictly bounded to maxChars', () => {
    expect(formatAsrHintsForPrompt([])).toBe('');
    expect(formatAsrHintsForPrompt(['Argos'], 10)).toBe('');

    const full = formatAsrHintsForPrompt(
      ['Argos', 'RightDock', 'Worktree', 'ODD', 'Subagent'],
      MAX_ASR_HINTS_CHARS
    );
    expect(full).toBe('VOCABULARIO ASR: Argos, RightDock, Worktree, ODD, Subagent');

    const capped = formatAsrHintsForPrompt(
      Array.from({ length: 30 }, (_, i) => `TechnicalModule${i}`),
      80
    );
    expect(capped.startsWith('VOCABULARIO ASR: ')).toBe(true);
    expect(capped.length).toBeLessThanOrEqual(80);
  });
});
