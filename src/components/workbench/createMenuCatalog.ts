import type {
  CreateMenuAction,
  CreateMenuThreadOption,
  ShellOption,
  WorkbenchTabView,
} from './workbenchUiTypes';

export const DEFAULT_SHELL_OPTIONS: ReadonlyArray<ShellOption> = [
  {
    id: 'powershell',
    label: 'PowerShell',
    description: 'Windows PowerShell or pwsh session',
    command: 'pwsh',
    platformHint: 'cross-platform',
  },
  {
    id: 'cmd',
    label: 'Command Prompt',
    description: 'Classic Windows CMD shell',
    command: 'cmd.exe',
    platformHint: 'windows',
  },
  {
    id: 'wsl',
    label: 'WSL',
    description: 'Windows Subsystem for Linux shell',
    command: 'wsl.exe',
    platformHint: 'windows',
  },
  {
    id: 'bash',
    label: 'Bash',
    description: 'Bourne Again Shell',
    command: 'bash',
    platformHint: 'unix',
  },
  {
    id: 'zsh',
    label: 'Zsh',
    description: 'Z Shell interactive session',
    command: 'zsh',
    platformHint: 'unix',
  },
];

export const DEFAULT_CREATE_MENU_ACTIONS: ReadonlyArray<CreateMenuAction> = [
  {
    id: 'create:terminal',
    category: 'create',
    label: 'Terminal',
    description: 'Open a shell session in this pane',
    shortcut: 'Ctrl+`',
    kind: 'terminal',
    hasSubmenu: true,
    keywords: ['shell', 'console', 'cli', 'terminal', 'prompt'],
  },
  {
    id: 'create:thread',
    category: 'create',
    label: 'Agent Thread',
    description: 'Start a new coding agent conversation',
    shortcut: 'Ctrl+N',
    kind: 'thread',
    keywords: ['agent', 'chat', 'thread', 'conversation', 'ai'],
  },
  {
    id: 'create:editor',
    category: 'create',
    label: 'Code / Markdown File',
    description: 'Open or create a code or markdown buffer',
    shortcut: 'Ctrl+O',
    kind: 'editor',
    keywords: ['file', 'editor', 'code', 'markdown', 'md', 'note'],
  },
  {
    id: 'create:diff',
    category: 'create',
    label: 'Diffs',
    description: 'Inspect working tree and staged changes',
    shortcut: 'Ctrl+Shift+D',
    kind: 'diff',
    keywords: ['git', 'diff', 'changes', 'review', 'patch'],
  },
  {
    id: 'create:browser',
    category: 'create',
    label: 'Embedded Browser',
    description: 'Preview localhost apps or documentation URLs',
    shortcut: 'Ctrl+Shift+W',
    kind: 'browser',
    keywords: ['web', 'browser', 'url', 'preview', 'localhost', 'http'],
  },
  {
    id: 'create:mobile',
    category: 'create',
    label: 'Mobile Emulator',
    description: 'Mirror and control Android devices or headless AVDs natively',
    shortcut: 'Ctrl+Alt+M',
    kind: 'mobile',
    keywords: ['mobile', 'android', 'emulator', 'avd', 'phone', 'scrcpy', 'device'],
  },
];

export const DEFAULT_QUICK_COMMANDS: ReadonlyArray<CreateMenuAction> = [
  {
    id: 'cmd:split-right',
    category: 'command',
    label: 'Split Right',
    description: 'Split active pane into side-by-side columns',
    shortcut: 'Ctrl+\\',
    keywords: ['split', 'right', 'column', 'vertical', 'pane'],
  },
  {
    id: 'cmd:split-down',
    category: 'command',
    label: 'Split Down',
    description: 'Split active pane into stacked rows',
    shortcut: 'Ctrl+Shift+\\',
    keywords: ['split', 'down', 'row', 'horizontal', 'pane'],
  },
  {
    id: 'cmd:equalize-splits',
    category: 'command',
    label: 'Equalize Splits',
    description: 'Reset sibling panes to equal proportions',
    keywords: ['equalize', 'balance', 'reset', 'resize', 'split'],
  },
  {
    id: 'cmd:toggle-pin',
    category: 'command',
    label: 'Toggle Pin Active Tab',
    description: 'Pin or unpin the currently active tab',
    keywords: ['pin', 'unpin', 'keep', 'tab'],
  },
  {
    id: 'cmd:close-tab',
    category: 'command',
    label: 'Close Active Tab',
    description: 'Close the active tab in this pane',
    shortcut: 'Ctrl+W',
    keywords: ['close', 'dismiss', 'tab'],
  },
];

const CODE_FILE_EXTENSIONS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'css',
  'scss',
  'json',
  'md',
  'mdx',
  'rs',
  'toml',
  'yaml',
  'yml',
  'txt',
  'py',
  'go',
  'sh',
  'sql',
  'xml',
  'svg',
  'lock',
]);

/**
 * Detects whether an omnibox query looks like a navigable HTTP/HTTPS URL,
 * localhost address, IP:port, or domain name (excluding common source files).
 */
export function detectUrlQuery(rawQuery: string): string | null {
  const query = rawQuery.trim();
  if (!query || /\s/.test(query)) {
    return null;
  }

  if (/^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(query)) {
    return query;
  }

  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?(\/.*)?$/i.test(query)) {
    return `http://${query}`;
  }

  // Reject relative/absolute file paths starting with ./, ../, /, or drive letters.
  if (/^(\.\.?\/|\/|[a-zA-Z]:[\\/])/.test(query)) {
    return null;
  }

  const domainMatch =
    /^([a-zA-Z0-9-]+\.)+([a-zA-Z]{2,})(:\d{1,5})?(\/.*)?$/.exec(query);
  if (!domainMatch) {
    return null;
  }

  const tld = domainMatch[2].toLowerCase();
  const hasPathOrPort = Boolean(domainMatch[3] || domainMatch[4]);
  if (!hasPathOrPort && CODE_FILE_EXTENSIONS.has(tld)) {
    return null;
  }

  return `https://${query}`;
}

/**
 * Lightweight case-insensitive fuzzy scorer with prefix & boundary bonuses.
 * Returns -1 when the query does not match the target text.
 */
export function fuzzyScore(target: string, rawQuery: string): number {
  const query = rawQuery.trim().toLowerCase();
  if (!query) {
    return 0;
  }
  const haystack = target.toLowerCase();
  const directIdx = haystack.indexOf(query);
  if (directIdx !== -1) {
    const boundaryBonus =
      directIdx === 0 || /[\s/_.:-]/.test(haystack[directIdx - 1] ?? '')
        ? 40
        : 0;
    return 120 + boundaryBonus - directIdx;
  }

  let qi = 0;
  let score = 0;
  let consecutive = 0;
  for (let hi = 0; hi < haystack.length && qi < query.length; hi += 1) {
    if (haystack[hi] === query[qi]) {
      qi += 1;
      consecutive += 1;
      const atBoundary = hi === 0 || /[\s/_.:-]/.test(haystack[hi - 1] ?? '');
      score += 10 + (consecutive > 1 ? 8 : 0) + (atBoundary ? 12 : 0);
    } else {
      consecutive = 0;
    }
  }

  return qi === query.length ? score : -1;
}

export interface FilterCreateMenuParams {
  query: string;
  actions?: ReadonlyArray<CreateMenuAction>;
  shells?: ReadonlyArray<ShellOption>;
  quickCommands?: ReadonlyArray<CreateMenuAction>;
  openTabs?: ReadonlyArray<WorkbenchTabView>;
  recentThreads?: ReadonlyArray<CreateMenuThreadOption>;
  recentFiles?: ReadonlyArray<string>;
}

function scoreEntry(action: CreateMenuAction, query: string): number {
  const fields = [
    action.label,
    action.description ?? '',
    action.path ?? '',
    action.url ?? '',
    ...(action.keywords ?? []),
  ];
  let best = -1;
  for (const field of fields) {
    const s = fuzzyScore(field, query);
    if (s > best) {
      best = s;
    }
  }
  return best;
}

function fileDisplayName(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const segments = normalized.split('/');
  return segments[segments.length - 1] || filePath;
}

const DEFAULT_MENU_THREADS_PREVIEW_LIMIT = 5;

/**
 * Produces the ordered, filtered list of entries for the Universal `+` Omnibox.
 */
export function filterCreateMenuEntries(
  params: FilterCreateMenuParams,
): CreateMenuAction[] {
  const {
    query,
    actions = DEFAULT_CREATE_MENU_ACTIONS,
    shells = DEFAULT_SHELL_OPTIONS,
    quickCommands = DEFAULT_QUICK_COMMANDS,
    openTabs = [],
    recentThreads = [],
    recentFiles = [],
  } = params;

  const openThreadTabIds = new Set(
    openTabs.filter((tab) => tab.kind === 'thread').map((tab) => tab.id),
  );
  const addableThreadEntries: CreateMenuAction[] = recentThreads
    .filter((thread) => !openThreadTabIds.has(`tab-thread-${thread.id}`))
    .map((thread) => {
      const meta = [thread.workspaceName, thread.provider].filter(Boolean).join(' · ');
      return {
        id: `thread:${thread.id}`,
        category: 'thread',
        label: thread.title,
        description: meta || 'Add conversation to this view',
        kind: 'thread',
        threadId: thread.id,
        keywords: [
          'thread',
          'conversation',
          'chat',
          thread.workspaceName ?? '',
          thread.provider ?? '',
        ],
      };
    });

  const trimmed = query.trim();
  if (!trimmed) {
    return [
      ...actions,
      ...addableThreadEntries.slice(0, DEFAULT_MENU_THREADS_PREVIEW_LIMIT),
      ...quickCommands,
    ];
  }

  const results: Array<{ entry: CreateMenuAction; score: number; order: number }> = [];
  let order = 0;

  const detectedUrl = detectUrlQuery(trimmed);
  if (detectedUrl) {
    results.push({
      entry: {
        id: `url:${detectedUrl}`,
        category: 'url',
        label: `Open ${detectedUrl}`,
        description: 'Open URL in Embedded Browser',
        kind: 'browser',
        url: detectedUrl,
      },
      score: 1000,
      order: order++,
    });
  }

  const candidateEntries: CreateMenuAction[] = [
    ...actions,
    ...addableThreadEntries,
    ...shells.map(
      (shell): CreateMenuAction => ({
        id: `shell:${shell.id}`,
        category: 'shell',
        label: `Terminal: ${shell.label}`,
        description: shell.description,
        kind: 'terminal',
        shell: shell.id,
        keywords: [shell.id, shell.command ?? '', 'terminal', 'shell'],
      }),
    ),
    ...openTabs.map(
      (tab): CreateMenuAction => ({
        id: `open-tab:${tab.id}`,
        category: 'open-tab',
        label: tab.title,
        description: tab.subtitle ?? tab.path ?? `Switch to open ${tab.kind} tab`,
        kind: tab.kind,
        tabId: tab.id,
        path: tab.path,
        url: tab.url,
        keywords: [tab.kind, tab.path ?? ''],
      }),
    ),
    ...recentFiles.map(
      (filePath): CreateMenuAction => ({
        id: `file:${filePath}`,
        category: 'file',
        label: fileDisplayName(filePath),
        description: filePath,
        kind: 'editor',
        path: filePath,
        keywords: [filePath, 'file', 'open'],
      }),
    ),
    ...quickCommands,
  ];

  for (const entry of candidateEntries) {
    const score = scoreEntry(entry, trimmed);
    if (score >= 0) {
      results.push({ entry, score, order: order++ });
    }
  }

  results.sort((a, b) => b.score - a.score || a.order - b.order);
  return results.map((item) => item.entry);
}
