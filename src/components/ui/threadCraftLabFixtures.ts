import type { ChatItem } from '../../types';
import type { BackgroundTaskItem } from '../../lib/ipc/backgroundTasks';
import type { ApprovalRequest } from '../views/chat/types';
import type { PendingQuestion } from '../views/chat/ComposerPendingUserInputPanel';
import type { ProposedPlan } from '../views/chat/ChatPlanPanel';
import type { TurnFailureView } from '../views/chat/ThreadErrorBanner';
import type { TaskListTimelineEntry, NormalizedTaskList } from '../views/chat/taskList/taskListModel';
import type { QueuedRunRow } from '../views/chat/QueuedRunsControl';

export const LAB_BRANCHES: string[] = [
  'main',
  'feat/unified-browser',
  'feat/thread-surface-craft',
  'feat/canto-tokens-v2',
  'feat/remote-node-sync',
  'fix/approval-sidebar-refresh',
  'fix/network-error-translator',
  'fix/argos-voice-echo-guard',
  'chore/release-0.1.171',
  'chore/vite-chunk-budgets',
  'exp/swarm-radar-ui',
  'exp/gpui-native-scroll',
  'docs/architecture-overview',
  'refactor/git-branch-menu',
];

export const LAB_USER_ITEM: ChatItem = {
  id: 'lab-user-1',
  kind: 'user',
  text: 'Audit the thread surfaces, unify the Git branch picker across header and composer, and translate Antigravity connection drops into clear recovery messages.',
  title: null,
  detail: null,
  status: 'completed',
  streaming: false,
  exitCode: null,
  createdAtUnixMs: Date.now() - 45_000,
  attachments: [],
};

export const LAB_ASSISTANT_ITEM: ChatItem = {
  id: 'lab-asst-1',
  kind: 'assistant',
  text: 'Unified `<GitBranchMenu />` is now shared between the top thread header and composer context strip, and connection-drop errors are translated with collapsible diagnostics.',
  title: null,
  detail: null,
  status: 'completed',
  streaming: false,
  exitCode: null,
  createdAtUnixMs: Date.now() - 30_000,
  attachments: [],
};

export function buildLabTaskList(mode: 'active' | 'done' | 'failed'): {
  entry: TaskListTimelineEntry;
  list: NormalizedTaskList;
} {
  const tasks: NormalizedTaskList['tasks'] =
    mode === 'done'
      ? [
          { taskId: '1', content: 'Audit existing chat components & CSS tokens', status: 'completed' },
          { taskId: '2', content: 'Extract unified GitBranchMenu component', status: 'completed' },
          { taskId: '3', content: 'Upgrade approval gate and decision prompt', status: 'completed' },
          { taskId: '4', content: 'Translate Antigravity network drop errors', status: 'completed' },
          { taskId: '5', content: 'Fix Needs you & Failed sidebar state sync', status: 'completed' },
          { taskId: '6', content: 'Verify Before vs After in live Craft Lab', status: 'completed' },
        ]
      : mode === 'failed'
        ? [
            { taskId: '1', content: 'Audit existing chat components & CSS tokens', status: 'completed' },
            { taskId: '2', content: 'Extract unified GitBranchMenu component', status: 'completed' },
            { taskId: '3', content: 'Run desktop CDP visual layout gate', status: 'failed' },
            { taskId: '4', content: 'Verify Before vs After in live Craft Lab', status: 'pending' },
          ]
        : [
            { taskId: '1', content: 'Audit existing chat components & CSS tokens', status: 'completed' },
            { taskId: '2', content: 'Extract unified GitBranchMenu component', status: 'completed' },
            {
              taskId: '3',
              content: 'Upgrade approval gate and decision prompt',
              activeForm: 'Upgrading approval gate and decision prompt',
              status: 'in_progress',
            },
            { taskId: '4', content: 'Translate Antigravity network drop errors', status: 'pending' },
            { taskId: '5', content: 'Fix Needs you & Failed sidebar state sync', status: 'pending' },
            { taskId: '6', content: 'Verify Before vs After in live Craft Lab', status: 'pending' },
          ];

  const list: NormalizedTaskList = {
    sourceKey: 'update_steps',
    explanation:
      mode === 'failed'
        ? 'Blocked on layout gate check — inspect failed step below.'
        : mode === 'done'
          ? 'All vertical craft slices verified and ready for review.'
          : 'Working through UI craft upgrades in Before/After Craft Lab.',
    tasks,
  };

  return {
    list,
    entry: {
      itemId: `lab-tasks-${mode}`,
      lifecycleId: `lab-life-${mode}`,
      list,
      changes: [],
      isSuperseded: false,
      isHiddenControl: false,
      isDuplicateNoop: false,
    },
  };
}

export function buildLabBackgroundTasks(mode: 'single' | 'multi'): BackgroundTaskItem[] {
  const now = Date.now();
  const base: BackgroundTaskItem = {
    id: 'bg-lab-vite',
    ownerThreadId: 'lab-thread',
    targetKind: 'process',
    targetId: 'proc-vite',
    title: 'npm run dev (ui-kit-preview)',
    status: 'running',
    outlive: true,
    wakePolicy: 'none',
    batchGroup: null,
    command: 'npm run dev',
    cwd: 'C:\\Users\\PC\\Desktop\\Proyectos\\kite',
    pid: 21492,
    exitCode: null,
    summary: 'VITE v6.4.6 ready in 190 ms — http://localhost:1420/?ui-kit',
    outputTail: 'VITE v6.4.6  ready in 190 ms\n  ➜  Local:   http://localhost:1420/?ui-kit\n  ➜  HMR:     connected',
    startedAtUnixMs: now - 142_000,
    updatedAtUnixMs: now - 2_000,
    finishedAtUnixMs: null,
    subagentId: null,
  };

  if (mode === 'single') return [base];

  return [
    base,
    {
      id: 'bg-lab-cargo',
      ownerThreadId: 'lab-thread',
      targetKind: 'terminal',
      targetId: 'term-cargo',
      title: 'cargo test --bin kite-code turn_pipeline',
      status: 'running',
      outlive: false,
      wakePolicy: 'on_each',
      batchGroup: null,
      command: 'cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 turn_pipeline::',
      cwd: 'C:\\Users\\PC\\Desktop\\Proyectos\\kite',
      pid: 18440,
      exitCode: null,
      summary: 'Running 24 unit tests in turn_pipeline::tests',
      outputTail: 'running 24 tests\ntest chat::turn_pipeline::tests::classify_network_timeout ... ok',
      startedAtUnixMs: now - 38_000,
      updatedAtUnixMs: now - 1_000,
      finishedAtUnixMs: null,
      subagentId: null,
    },
    {
      id: 'bg-lab-worker',
      ownerThreadId: 'lab-thread',
      targetKind: 'teammate',
      targetId: 'thread:child-9',
      title: 'sentinel-reviewer (awaiting approval)',
      status: 'waiting',
      outlive: false,
      wakePolicy: 'on_each',
      batchGroup: null,
      command: null,
      cwd: null,
      pid: null,
      exitCode: null,
      summary: 'Waiting for shell approval to run verify:design',
      outputTail: null,
      startedAtUnixMs: now - 95_000,
      updatedAtUnixMs: now - 4_000,
      finishedAtUnixMs: null,
      subagentId: null,
    },
  ];
}

export const LAB_APPROVALS: Record<'command' | 'sensitive' | 'diff', ApprovalRequest> = {
  command: {
    id: 'apr-cmd-1',
    toolName: 'run_command',
    title: 'Run targeted Vitest & design lint verification',
    detail: 'npx vitest run src/components/views/chat/GitBranchMenu.test.tsx && npm run verify:design',
    risk: 'command',
    impact: 'Executes read-only unit tests and static CSS token checks in the current workspace.',
    decidingLabel: 'Supervised policy',
    decisionReason: 'Shell commands require explicit confirmation in supervised mode.',
  },
  sensitive: {
    id: 'apr-sens-1',
    toolName: 'run_command',
    title: 'Push verified branch to remote origin',
    detail: 'git push origin feat/unified-browser',
    risk: 'externalWrite',
    impact: 'Publishes local commits to remote repository origin/feat/unified-browser.',
    sensitiveGate: {
      matchedModules: ['git-remote-write'],
      allowRiskyCommandsForSession: true,
    },
    decidingLabel: 'Sensitive gate',
    decisionReason: 'External remote write guarded against accidental push.',
  },
  diff: {
    id: 'apr-diff-1',
    toolName: 'edit_file',
    title: 'Update mark_chat_thread_read in threads_cmd.rs',
    detail: [
      'diff --git a/src-tauri/src/chat_commands/threads_cmd.rs b/src-tauri/src/chat_commands/threads_cmd.rs',
      '--- a/src-tauri/src/chat_commands/threads_cmd.rs',
      '+++ b/src-tauri/src/chat_commands/threads_cmd.rs',
      '@@ -470,6 +470,9 @@',
      '         let was_unread = thread.get("unread").and_then(Value::as_bool).unwrap_or(false);',
      '-        if !was_unread {',
      '+        let was_error = thread.get("status").and_then(Value::as_str) == Some("error");',
      '+        if !was_unread && !was_error {',
      '             break;',
      '         }',
      '         thread["unread"] = json!(false);',
      '+        if was_error { thread["status"] = json!("idle"); }',
    ].join('\n'),
    risk: 'fileChange',
    impact: 'Clears stale Failed status when the user opens the thread.',
  },
};

export const LAB_QUESTIONS: PendingQuestion[] = [
  {
    id: 'q-scope',
    header: 'How should we validate the upgraded thread surfaces before rollout?',
    options: [
      'Mount real components in the Craft Lab with Before vs After comparisons',
      'Prototype isolated cards first and port them into production later',
      'Ship directly to the live desktop thread without a lab pass',
    ],
    allowCustomAnswer: true,
  },
  {
    id: 'q-checks',
    header: 'Which verification checks should run before closing the milestone?',
    options: [
      'Targeted Vitest suites',
      'Rust cargo check & unit tests',
      'Design token & IPC parity gates',
      'Live Craft Lab visual inspection',
    ],
    multiSelect: true,
    allowAttachments: true,
  },
  {
    id: 'q-argos',
    header: 'Confirm Argos collapsed StatusBar treatment',
    options: [
      'Monochrome geometric aperture glyph (accent only when active)',
      'Subtle outlined ring with muted neutral dot',
    ],
  },
];

export const LAB_PLAN_MARKDOWN = `# Thread Surface Craft Upgrade & Reliability Plan

## Objectives
- Unify **GitBranchMenu** across top thread header and composer context strip with bounded scroll height and inline \`+ New\` branch creation.
- Replace bulky message hover overlays with a **26px surgical icon rail** and align sibling mini-actions.
- Elevate **Approval Gate**, **Agent Questions**, **Thread Tasks**, and **Diagnostic Error Cards** onto one cohesive precision instrument system.

## Runtime Fixes
1. Dispatch immediate \`notifyThreadsChanged()\` + Rust \`chat-thread-event\` when approvals settle so **Needs you** clears right away.
2. Clear stale \`status: "error"\` back to \`"idle"\` on thread visit/read across local and remote rosters.
3. Translate cryptic Antigravity connection drops (\`dial tcp\`, \`503\`, \`stream interrupted\`) into clear human guidance with collapsible raw logs.`;

export function buildLabPlan(status: ProposedPlan['status']): ProposedPlan {
  return {
    id: 'plan-craft-v2',
    revision: 2,
    status,
    markdown: LAB_PLAN_MARKDOWN,
  };
}

export const LAB_ERRORS: Record<'timeout' | 'unavailable' | 'stream' | 'quota', TurnFailureView> = {
  timeout: {
    kind: 'networkError',
    provider: 'antigravity',
    message:
      'API error (attempt 3): request failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse": dial tcp 142.250.79.10:443: i/o timeout (Client.Timeout exceeded while awaiting headers)',
  },
  unavailable: {
    kind: 'networkError',
    provider: 'antigravity',
    message:
      'rpc error: code = Unavailable desc = UNAVAILABLE (code 503): upstream connect error or disconnect/reset before headers. reset reason: connection termination',
  },
  stream: {
    kind: 'networkError',
    provider: 'antigravity',
    message:
      'The stream was interrupted: wsarecv: An existing connection was forcibly closed by the remote host (transport error)',
  },
  quota: {
    kind: 'usageLimit',
    provider: 'antigravity',
    message: 'Quota exhausted for Gemini Neon on this workspace until the next reset window.',
    resetAtUnixMs: Date.now() + 45 * 60_000,
  },
};

export const LAB_QUEUED_RUNS: QueuedRunRow[] = [
  {
    id: 'qrun-1',
    text: 'Run npm run verify:design and check for any arbitrary px radii',
    createdAtUnixMs: Date.now() - 18_000,
  },
  {
    id: 'qrun-2',
    text: 'Check Dark and Light contrast across Approval Gate and Plan Panel',
    createdAtUnixMs: Date.now() - 6_000,
  },
];
