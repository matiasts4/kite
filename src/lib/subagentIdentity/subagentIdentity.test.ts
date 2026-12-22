import { describe, expect, it } from 'vitest';
import {
  normalizeCanonicalSubagentStatus,
  normalizeProviderEngine,
  resolveSemanticRoleFallback,
  resolveStatusRingDescriptor,
  resolveSubagentVisualMode,
} from './subagentPresentation';
import {
  DEFAULT_RECENT_FAILURE_WINDOW_MS,
  DrilldownScrollStack,
  computeParentOrchestrationRollup,
  partitionSidebarChildRows,
  pushDrilldownEntry,
  restoreDrilldownOnEscape,
} from './subagentOrchestrationState';

describe('subagentPresentation', () => {
  describe('normalizeProviderEngine', () => {
    it('normalizes canonical provider aliases to BrandLogo keys', () => {
      expect(normalizeProviderEngine('claude')).toBe('claude-code');
      expect(normalizeProviderEngine('Anthropic')).toBe('claude-code');
      expect(normalizeProviderEngine('openai')).toBe('codex');
      expect(normalizeProviderEngine('agy')).toBe('antigravity');
      expect(normalizeProviderEngine('gemini-cli')).toBe('gemini');
      expect(normalizeProviderEngine('copilot')).toBe('github-copilot');
      expect(normalizeProviderEngine('opencode')).toBe('open-code');
      expect(normalizeProviderEngine('deepseek')).toBe('deep-seek');
      expect(normalizeProviderEngine('qwen')).toBe('qwen-code');
    });

    it('infers engine from model prefix when provider is omitted or inherit', () => {
      expect(normalizeProviderEngine(null, 'claude-sonnet-4-5')).toBe('claude-code');
      expect(normalizeProviderEngine('inherit', 'gpt-5-codex')).toBe('codex');
      expect(normalizeProviderEngine('auto', 'o3-mini')).toBe('codex');
      expect(normalizeProviderEngine(undefined, 'gemini-2.5-pro')).toBe('gemini');
      expect(normalizeProviderEngine('', 'deepseek-r1')).toBe('deep-seek');
      expect(normalizeProviderEngine('unknown', 'grok-3-mini')).toBe('grok');
    });

    it('returns null when provider and model are unknown or sentinels', () => {
      expect(normalizeProviderEngine(null, null)).toBeNull();
      expect(normalizeProviderEngine('inherit', 'inherit')).toBeNull();
      expect(normalizeProviderEngine('custom-vendor', 'my-internal-model')).toBeNull();
    });
  });

  describe('resolveSemanticRoleFallback', () => {
    it('maps role keywords to semantic Lucide fallback icons', () => {
      expect(resolveSemanticRoleFallback({ role: 'Browser QA' })).toEqual({
        kind: 'browser',
        lucideIconName: 'Globe',
      });
      expect(resolveSemanticRoleFallback({ typeName: 'research' })).toEqual({
        kind: 'explore',
        lucideIconName: 'Search',
      });
      expect(resolveSemanticRoleFallback({ role: 'Security Reviewer' })).toEqual({
        kind: 'review',
        lucideIconName: 'ShieldCheck',
      });
      expect(resolveSemanticRoleFallback({ role: 'System Architect' })).toEqual({
        kind: 'architect',
        lucideIconName: 'Compass',
      });
      expect(resolveSemanticRoleFallback({ role: 'Root-cause debugger' })).toEqual({
        kind: 'debug',
        lucideIconName: 'Bug',
      });
      expect(resolveSemanticRoleFallback({ role: 'Frontend implementer' })).toEqual({
        kind: 'code',
        lucideIconName: 'Code2',
      });
      expect(resolveSemanticRoleFallback({ typeName: 'orchestrator' })).toEqual({
        kind: 'orchestrator',
        lucideIconName: 'Waypoints',
      });
      expect(resolveSemanticRoleFallback({ role: 'Helper' })).toEqual({
        kind: 'bot',
        lucideIconName: 'Bot',
      });
    });
  });

  describe('resolveSubagentVisualMode', () => {
    it('defaults individual subagents to provider logo mode and never uses pack', () => {
      const result = resolveSubagentVisualMode({
        scope: 'subagent',
        provider: 'claude',
        role: 'Backend engineer',
        status: 'running',
      });

      expect(result.scope).toBe('subagent');
      expect(result.mode).toBe('provider');
      expect(result.renderPack).toBe(false);
      expect(result.preserveCharacterPack).toBe(false);
      expect(result.brandEngine).toBe('claude-code');
      expect(result.reason).toBe('provider-logo');
    });

    it('falls back to semantic Lucide role icon for individual subagents with unknown provider', () => {
      const result = resolveSubagentVisualMode({
        scope: 'subagent',
        provider: 'mystery-provider',
        model: 'mystery-model-1',
        role: 'Security Audit',
        status: 'completed',
      });

      expect(result.mode).toBe('role');
      expect(result.renderPack).toBe(false);
      expect(result.brandEngine).toBeNull();
      expect(result.roleKind).toBe('review');
      expect(result.lucideIconName).toBe('ShieldCheck');
      expect(result.reason).toBe('role-fallback');
    });

    it('forbids pack mode on individual subagents unless both debugSurface and debugOptInPack are true', () => {
      const optInWithoutDebug = resolveSubagentVisualMode({
        scope: 'subagent',
        provider: 'openai',
        debugOptInPack: true,
      });
      expect(optInWithoutDebug.mode).toBe('provider');
      expect(optInWithoutDebug.renderPack).toBe(false);

      const debugWithoutOptIn = resolveSubagentVisualMode({
        scope: 'subagent',
        provider: 'openai',
        debugSurface: true,
      });
      expect(debugWithoutOptIn.mode).toBe('provider');
      expect(debugWithoutOptIn.renderPack).toBe(false);

      const explicitDebugOptIn = resolveSubagentVisualMode({
        scope: 'subagent',
        provider: 'openai',
        debugSurface: true,
        debugOptInPack: true,
      });
      expect(explicitDebugOptIn.mode).toBe('pack');
      expect(explicitDebugOptIn.renderPack).toBe(true);
      expect(explicitDebugOptIn.preserveCharacterPack).toBe(false);
      expect(explicitDebugOptIn.reason).toBe('debug-opt-in-pack');
    });

    it('preserves Character Pack for swarms (explicit scope or isSwarmMember)', () => {
      const explicitSwarm = resolveSubagentVisualMode({
        scope: 'swarm',
        provider: 'claude',
        role: 'hunter',
        status: 'running',
      });
      expect(explicitSwarm.mode).toBe('pack');
      expect(explicitSwarm.renderPack).toBe(true);
      expect(explicitSwarm.preserveCharacterPack).toBe(true);
      expect(explicitSwarm.brandEngine).toBe('claude-code');
      expect(explicitSwarm.reason).toBe('swarm-pack');

      const inferredSwarm = resolveSubagentVisualMode({
        isSwarmMember: true,
        provider: 'codex',
        role: 'sentinel',
      });
      expect(inferredSwarm.scope).toBe('swarm');
      expect(inferredSwarm.mode).toBe('pack');
      expect(inferredSwarm.preserveCharacterPack).toBe(true);
    });

    it('preserves Character Pack for opt-in autonomous agents', () => {
      const result = resolveSubagentVisualMode({
        scope: 'autonomous-agent',
        provider: 'gemini',
        role: 'release lead',
        status: 'waiting_approval',
      });

      expect(result.scope).toBe('autonomous-agent');
      expect(result.mode).toBe('pack');
      expect(result.renderPack).toBe(true);
      expect(result.preserveCharacterPack).toBe(true);
      expect(result.brandEngine).toBe('gemini');
      expect(result.statusDescriptor.status).toBe('waiting_approval');
      expect(result.reason).toBe('autonomous-agent-pack');
    });
  });

  describe('normalizeCanonicalSubagentStatus & resolveStatusRingDescriptor', () => {
    it('covers all six canonical states with semantic token descriptors', () => {
      expect(normalizeCanonicalSubagentStatus('in_progress')).toBe('running');
      expect(normalizeCanonicalSubagentStatus('waiting_approval')).toBe('waiting_approval');
      expect(normalizeCanonicalSubagentStatus('pendingApproval')).toBe('waiting_approval');
      expect(normalizeCanonicalSubagentStatus('running', { hasPendingApproval: true })).toBe(
        'waiting_approval',
      );
      expect(normalizeCanonicalSubagentStatus('waiting_input')).toBe('waiting_input');
      expect(normalizeCanonicalSubagentStatus('needsInput')).toBe('waiting_input');
      expect(normalizeCanonicalSubagentStatus('running', { hasPendingUserInput: true })).toBe(
        'waiting_input',
      );
      expect(normalizeCanonicalSubagentStatus('done')).toBe('completed');
      expect(normalizeCanonicalSubagentStatus('error')).toBe('failed');
      expect(normalizeCanonicalSubagentStatus('cancelled')).toBe('stopped');
      expect(normalizeCanonicalSubagentStatus('killed')).toBe('stopped');

      const approval = resolveStatusRingDescriptor('pending_approval');
      expect(approval.ringColorToken).toBe('--warning');
      expect(approval.showCornerDot).toBe(true);
      expect(approval.cornerDotPulse).toBe(true);
      expect(approval.isAttention).toBe(true);
      expect(approval.ariaLive).toBe('polite');

      const running = resolveStatusRingDescriptor('running');
      expect(running.ringColorToken).toBe('--accent');
      expect(running.dotColorToken).toBe('--status-running');
      expect(running.ringStyle).toBe('pulse');
      expect(running.isActive).toBe(true);

      const completed = resolveStatusRingDescriptor('completed');
      expect(completed.ringColorToken).toBe('--status-running');
      expect(completed.showCornerDot).toBe(false);
      expect(completed.isActive).toBe(false);

      const failed = resolveStatusRingDescriptor('failed');
      expect(failed.ringColorToken).toBe('--danger-ink');
      expect(failed.showCornerDot).toBe(true);
      expect(failed.cornerDotPulse).toBe(false);

      const stopped = resolveStatusRingDescriptor('stopped');
      expect(stopped.ringColorToken).toBe('--text-tertiary');
      expect(stopped.ringStyle).toBe('dashed');
      expect(stopped.showCornerDot).toBe(false);
    });
  });
});

describe('subagentOrchestrationState', () => {
  describe('computeParentOrchestrationRollup', () => {
    it('returns idle state and empty badges when no children exist', () => {
      const rollup = computeParentOrchestrationRollup([]);
      expect(rollup.state).toBe('idle');
      expect(rollup.totalCount).toBe(0);
      expect(rollup.badges).toEqual([]);
      expect(rollup.summaryLabel).toBe('');
      expect(rollup.needsAttention).toBe(false);
      expect(rollup.canStopAny).toBe(false);
    });

    it('enforces waiting > running > failed > completed priority with concise badges', () => {
      const waitingTop = computeParentOrchestrationRollup([
        { status: 'completed' },
        { status: 'failed' },
        { status: 'running' },
        { status: 'running', pendingApproval: { requestId: 'r1' } },
        { status: 'needsInput' },
      ]);
      expect(waitingTop.state).toBe('waiting');
      expect(waitingTop.waitingCount).toBe(2);
      expect(waitingTop.waitingApprovalCount).toBe(1);
      expect(waitingTop.waitingInputCount).toBe(1);
      expect(waitingTop.runningCount).toBe(1);
      expect(waitingTop.failedCount).toBe(1);
      expect(waitingTop.completedCount).toBe(1);
      expect(waitingTop.needsAttention).toBe(true);
      expect(waitingTop.canStopAny).toBe(true);
      expect(waitingTop.summaryLabel).toBe('2 waiting · 1 running · 1 failed');

      const runningTop = computeParentOrchestrationRollup([
        { status: 'failed' },
        { status: 'running' },
        { status: 'completed' },
      ]);
      expect(runningTop.state).toBe('running');
      expect(runningTop.summaryLabel).toBe('1 running · 1 failed');

      const failedTop = computeParentOrchestrationRollup([
        { status: 'completed' },
        { status: 'error' },
      ]);
      expect(failedTop.state).toBe('failed');
      expect(failedTop.needsAttention).toBe(true);
      expect(failedTop.canStopAny).toBe(false);
      expect(failedTop.summaryLabel).toBe('1 failed');

      const completedTop = computeParentOrchestrationRollup([
        { status: 'done' },
        { status: 'cancelled' },
      ]);
      expect(completedTop.state).toBe('completed');
      expect(completedTop.needsAttention).toBe(false);
      expect(completedTop.summaryLabel).toBe('1 done');

      const stoppedOnly = computeParentOrchestrationRollup([{ status: 'killed' }]);
      expect(stoppedOnly.state).toBe('stopped');
      expect(stoppedOnly.summaryLabel).toBe('1 stopped');
    });
  });

  describe('partitionSidebarChildRows', () => {
    const now = 1_700_000_000_000;

    it('keeps waiting, running, and recent failures visible while folding settled idle children', () => {
      const rows = [
        { id: 'done-1', status: 'completed', completedAtUnixMs: now - 10_000 },
        { id: 'run-1', status: 'running' },
        { id: 'stale-fail', status: 'failed', completedAtUnixMs: now - DEFAULT_RECENT_FAILURE_WINDOW_MS - 1 },
        { id: 'input-1', status: 'needsInput' },
        { id: 'stopped-1', status: 'killed', completedAtUnixMs: now - 5_000 },
        { id: 'recent-fail', status: 'failed', completedAtUnixMs: now - 30_000 },
        { id: 'approval-1', status: 'pendingApproval' },
        { id: 'run-2', status: 'running' },
        { id: 'untimestamped-fail', status: 'failed' },
      ];

      const collapsed = partitionSidebarChildRows(rows, { nowUnixMs: now, expanded: false });
      expect(collapsed.activeRows.map((r) => r.id)).toEqual([
        'approval-1',
        'input-1',
        'run-1',
        'run-2',
        'recent-fail',
        'untimestamped-fail',
      ]);
      expect(collapsed.visible.map((r) => r.id)).toEqual(collapsed.activeRows.map((r) => r.id));
      expect(collapsed.foldedRows.map((r) => r.id)).toEqual(['done-1', 'stale-fail', 'stopped-1']);
      expect(collapsed.foldedCount).toBe(3);
      expect(collapsed.foldedBreakdown).toEqual({
        completed: 1,
        stopped: 1,
        staleFailed: 1,
      });
      expect(collapsed.showSummaryPill).toBe(true);
      expect(collapsed.preserveSlot).toBe(true);
      expect(collapsed.ariaExpanded).toBe(false);
      expect(collapsed.summaryLabel).toBe('1 done · 1 stopped · 1 failed');

      const expanded = partitionSidebarChildRows(rows, { nowUnixMs: now, expanded: true });
      expect(expanded.visible.map((r) => r.id)).toEqual([
        'approval-1',
        'input-1',
        'run-1',
        'run-2',
        'recent-fail',
        'untimestamped-fail',
        'done-1',
        'stale-fail',
        'stopped-1',
      ]);
      expect(expanded.foldedCount).toBe(3);
      expect(expanded.preserveSlot).toBe(true);
      expect(expanded.ariaExpanded).toBe(true);
      expect(expanded.summaryLabel).toBe('Hide 3 settled');
    });

    it('does not reserve or show the summary pill when there are no idle rows', () => {
      const result = partitionSidebarChildRows(
        [{ id: 'run-1', status: 'running' }],
        { nowUnixMs: now },
      );
      expect(result.showSummaryPill).toBe(false);
      expect(result.preserveSlot).toBe(false);
      expect(result.foldedCount).toBe(0);
      expect(result.summaryLabel).toBe('');
    });
  });

  describe('DrilldownScrollStack', () => {
    it('captures and restores exact parent scrollTop and focusedItemId LIFO on Escape', () => {
      const stack = new DrilldownScrollStack();
      expect(stack.isEmpty).toBe(true);
      expect(stack.handleEscape()).toEqual({
        handled: false,
        restored: null,
        remainingDepth: 0,
      });

      stack.push({
        viewId: 'parent-thread:t1',
        scrollTop: 428.5,
        focusedItemId: 'subagent-card-2',
        metadata: { scope: 'thread' },
        capturedAtUnixMs: 100,
      });
      stack.push({
        viewId: 'overview:t1',
        scrollTop: 112,
        focusedItemId: 'run-row-9',
        capturedAtUnixMs: 200,
      });

      expect(stack.depth).toBe(2);
      expect(stack.peek()?.viewId).toBe('overview:t1');

      const firstPop = stack.handleEscape();
      expect(firstPop.handled).toBe(true);
      expect(firstPop.remainingDepth).toBe(1);
      expect(firstPop.restored).toMatchObject({
        viewId: 'overview:t1',
        scrollTop: 112,
        focusedItemId: 'run-row-9',
      });

      const secondPop = stack.handleEscape();
      expect(secondPop.handled).toBe(true);
      expect(secondPop.remainingDepth).toBe(0);
      expect(secondPop.restored).toMatchObject({
        viewId: 'parent-thread:t1',
        scrollTop: 428.5,
        focusedItemId: 'subagent-card-2',
        metadata: { scope: 'thread' },
      });

      expect(stack.isEmpty).toBe(true);
    });

    it('deduplicates consecutive pushes of the same viewId and clamps invalid scrollTop', () => {
      const s1 = pushDrilldownEntry([], {
        viewId: 'parent-thread:t1',
        scrollTop: -40,
        focusedItemId: 'item-a',
      });
      expect(s1[0]?.scrollTop).toBe(0);

      const s2 = pushDrilldownEntry(s1, {
        viewId: 'parent-thread:t1',
        scrollTop: Number.NaN,
        focusedItemId: 'item-b',
      });
      expect(s2.length).toBe(1);
      expect(s2[0]?.scrollTop).toBe(0);
      expect(s2[0]?.focusedItemId).toBe('item-b');

      const { result, nextStack } = restoreDrilldownOnEscape(s2);
      expect(result.handled).toBe(true);
      expect(result.restored?.focusedItemId).toBe('item-b');
      expect(nextStack.length).toBe(0);
    });

    it('returns defensive copies from snapshot and peek', () => {
      const stack = new DrilldownScrollStack();
      const meta: Record<string, string | number | boolean | null> = { scope: 'subagents' };
      stack.push({
        viewId: 'global-list',
        scrollTop: 90,
        focusedItemId: 'row-1',
        metadata: meta,
      });
      meta.scope = 'mutated';

      const peeked = stack.peek();
      expect(peeked?.metadata?.scope).toBe('subagents');

      const snap = stack.snapshot();
      snap[0]!.scrollTop = 9999;
      expect(stack.peek()?.scrollTop).toBe(90);
    });
  });
});
