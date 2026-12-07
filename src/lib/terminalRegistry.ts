/**
 * Real-time registry for active agent processes running in terminals (Antigravity CLI, Claude Code, Codex, etc.)
 * Implements hysteresis, quiet window debouncing, and rolling buffer analysis to avoid state flapping.
 */

import { invokeCommand } from './ipc';
import { AGENT_CODENAMES, cleanAgentTitle } from './agentNames';

function agentCodenameFromLabel(label?: string | null): string | null {
  if (!label) return null;
  const head = cleanAgentTitle(String(label).split('·')[0].trim());
  return AGENT_CODENAMES.find((c) => c.toLowerCase() === head.toLowerCase()) || null;
}

/** Prefer Orion/Nova codenames over generic engine branding (Google Antigravity). */
function preferAgentWho(...candidates: (string | null | undefined)[]): string | null {
  for (const c of candidates) {
    const codename = agentCodenameFromLabel(c);
    if (codename) return codename;
  }
  for (const c of candidates) {
    if (c?.trim()) return c.trim();
  }
  return null;
}

export interface ActiveAgentTerminal {
  sessionId: string;
  workspaceId?: string | null;
  workspaceName?: string;
  engine: string;
  title: string;
  who: string | null;
  state: 'waitingForYou' | 'working' | 'done' | 'idle' | 'exited';
  latestLine: string | null;
  branch?: string | null;
  updatedAt: number;
}

export const MAX_TERMINAL_REGISTRY_HISTORY = 128;

const terminalsMap = new Map<string, ActiveAgentTerminal>();
const exitedSessionIds = new Set<string>();
const STORAGE_KEY = 'kite_active_agent_terminals_v1';

function addBoundedSetEntry(
  set: Set<string>,
  value: string,
  maxEntries: number = MAX_TERMINAL_REGISTRY_HISTORY,
): void {
  if (set.has(value)) return;
  set.add(value);
  while (set.size > maxEntries) {
    const oldest = set.values().next().value;
    if (oldest === undefined) break;
    set.delete(oldest);
  }
}

function setBoundedMapEntry<K, V>(
  map: Map<K, V>,
  key: K,
  value: V,
  maxEntries: number = MAX_TERMINAL_REGISTRY_HISTORY,
): void {
  map.set(key, value);
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

// Timing constants (ms) for terminalRuntime & paneActivity
const SETTLE_DELAY_MS = 2000; // Silence required before evaluating if agent is paused at user prompt

interface InternalSessionTracker {
  sessionId: string;
  rollingBuffer: string;
  lastOutputAt: number;
  settleTimer: any | null;
  state: 'waitingForYou' | 'working' | 'done' | 'idle' | 'exited';
  sawWorking?: boolean;
  hasSeenPrompt?: boolean;
  alias?: string;
  latestLine: string | null;
  baseEngine: string;
  engine: string;
  who: string | null;
  title: string;
  lastChildProbeAt?: number;
  lastChildProbeReason?: string;
  childProbeInFlight?: boolean;
}

const PLAIN_SHELL_ENGINES = new Set(['', 'terminal', 'powershell', 'cmd', 'bash', 'zsh', 'sh', 'pwsh']);
const CHILD_PROBE_THROTTLE_MS = 1500;

export function isPlainShellEngine(engine?: string | null): boolean {
  const norm = (engine ?? '').trim().toLowerCase();
  return PLAIN_SHELL_ENGINES.has(norm);
}

const sessionStates = new Map<string, InternalSessionTracker>();

export function resetTerminalExitStatus(sessionId: string) {
  exitedSessionIds.delete(sessionId);
}

// Strip ANSI escape codes (both OSC and CSI sequences)
export function cleanAnsi(str: string): string {
  // eslint-disable-next-line no-control-regex
  return str
    .replace(/\x1b\][\s\S]*?(?:\x07|\x1b\\)/g, '')
    .replace(/\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, '');
}

// Check if a line is just persistent CLI chrome/footer (e.g. Antigravity's accept-edits footer, status bar)
function isChromeFooterLine(line: string): boolean {
  const trimmed = line.trim();
  const lower = trimmed.toLowerCase();
  if (!trimmed) return true;

  // Shortcuts & mode indicators
  if (lower.startsWith('?') && (lower.includes('shortcut') || lower.includes('shift') || lower.includes('accept'))) return true;
  if (lower.includes('accept-edits mode') || lower.includes('accept-edits ·') || lower.includes('accept-edits')) return true;
  if (lower.includes('shift+tab to cycle') || lower.includes('shift+tab') || lower.includes('tab to cycle')) return true;
  if (lower.includes('for shortcuts: shift+tab') || lower.includes('shortcuts: shift+tab') || lower.includes('for shortcuts')) return true;
  if (lower.includes('ctrl+c to cancel') || lower.includes('ctrl+c to exit') || lower.includes('esc to interrupt')) return true;
  if (/^\?\s*(for\s+help|help|shortcuts?)\b/i.test(lower)) return true;
  if (/(?:↑\/↓|up\/down|arrow keys|enter\s+(?:to\s+)?(?:confirm|select)|space\s+(?:to\s+)?toggle|esc\s+(?:to\s+)?(?:cancel|quit)|q\s+(?:to\s+)?quit)/i.test(lower) && /[•·|/]/.test(trimmed)) {
    return true;
  }

  // Status bars with model / cost / effort info (e.g. "Gemini 3.8 Flash · high", "accept-edits · Gemini 3.8 Flash · high")
  if (/(gemini|claude|gpt|codex|grok).*·\s*(high|low|medium|default)/i.test(lower)) return true;

  // Box-drawing or separators
  if (/^[─━═┄┅┈┉┌┐└┘├┤┬┴┼│║|_\-=\s]+$/.test(trimmed)) return true;

  return false;
}

// Normalize engine wire name to canonical form
export function normalizeTerminalEngine(engine?: string | null): string {
  if (!engine) return 'antigravity';
  const raw = engine.toLowerCase().trim();
  if (raw === 'claude' || raw === 'claude-code') return 'claude-code';
  if (raw === 'codex' || raw === 'openai') return 'codex';
  if (raw === 'grok' || raw === 'grok-cli') return 'grok';
  if (raw === 'open-code' || raw === 'opencode') return 'open-code';
  if (raw === 'cursor' || raw === 'cursor-agent') return 'cursor';
  if (raw === 'gemini' || raw === 'gemini-cli') return 'gemini';
  if (raw === 'droid') return 'droid';
  if (raw === 'antigravity' || raw === 'agy') return 'antigravity';
  return raw;
}

// Detect AI engine and model from terminal output text
function detectEngineFromText(text: string, fallbackEngine?: string): { engine: string; who: string | null; title: string } {
  // If a known non-generic fallback engine was explicitly provided, respect it as authoritative
  if (fallbackEngine && !isPlainShellEngine(fallbackEngine)) {
    const norm = normalizeTerminalEngine(fallbackEngine);
    const lower = text.toLowerCase();
    let modelHint = '';
    if (norm === 'antigravity') {
      if (lower.includes('gemini 3.8 flash')) modelHint = 'Gemini 3.8 Flash';
      else if (lower.includes('gemini 3.0')) modelHint = 'Gemini 3.0 Flash';
      else if (lower.includes('gemini 2.5 pro')) modelHint = 'Gemini 2.5 Pro';
      else if (lower.includes('gemini 2.0 flash')) modelHint = 'Gemini 2.0 Flash';
      else if (lower.includes('gemini 1.5 pro')) modelHint = 'Gemini 1.5 Pro';
      else if (lower.includes('gemini')) modelHint = 'Google Gemini';
      return {
        engine: 'antigravity',
        who: modelHint ? `Google Antigravity · ${modelHint}` : 'Google Antigravity',
        title: 'Antigravity CLI',
      };
    }
    if (norm === 'claude-code') return { engine: 'claude-code', who: 'Anthropic Claude', title: 'Claude Code' };
    if (norm === 'codex') return { engine: 'codex', who: 'OpenAI Codex', title: 'Codex' };
    if (norm === 'gemini') return { engine: 'gemini', who: 'Google Gemini', title: 'Gemini CLI' };
    if (norm === 'grok') return { engine: 'grok', who: 'xAI Grok', title: 'Grok' };
    if (norm === 'open-code') return { engine: 'open-code', who: 'OpenCode', title: 'OpenCode' };
    if (norm === 'cursor') return { engine: 'cursor', who: 'Cursor', title: 'Cursor Agent' };
    if (norm === 'droid') return { engine: 'droid', who: 'Factory Droid', title: 'Droid' };
    return {
      engine: norm,
      who: norm.charAt(0).toUpperCase() + norm.slice(1),
      title: `${norm.charAt(0).toUpperCase() + norm.slice(1)} Agent`,
    };
  }

  const lower = text.toLowerCase();
  // Match only genuine CLI startup banners/headers — never loose words inside menus, changelogs, or logs (e.g. gentle-ai).
  if (/\bantigravity\s+cli\b|\bagy\s+active\b|\bantigravity\s+active\b/i.test(lower)) {
    let who = 'Google Antigravity';
    if (lower.includes('gemini 3.8 flash')) who = 'Google Antigravity · Gemini 3.8 Flash';
    else if (lower.includes('gemini 3.0')) who = 'Google Antigravity · Gemini 3.0 Flash';
    else if (lower.includes('gemini 2.5 pro')) who = 'Google Antigravity · Gemini 2.5 Pro';
    else if (lower.includes('gemini 2.0 flash')) who = 'Google Antigravity · Gemini 2.0 Flash';
    else if (lower.includes('gemini')) who = 'Google Antigravity · Gemini';
    return { engine: 'antigravity', who, title: 'Antigravity CLI' };
  }
  if (
    /\bwelcome\s+to\s+claude\s+code\b/i.test(lower) ||
    /\bclaude[\s-]code\s+v?\d+\.\d+/i.test(lower) ||
    /[✻✶*]\s*claude\s+code\b/i.test(lower)
  ) {
    return { engine: 'claude-code', who: 'Anthropic Claude', title: 'Claude Code' };
  }
  if (
    lower.includes('>_ openai codex') ||
    lower.includes('ask codex to') ||
    /\bopenai\s+codex\s*\(?v?\d+\.\d+/i.test(lower) ||
    /\bcodex-cli\s+v?\d+\.\d+/i.test(lower) ||
    lower.includes('codex (v0.') ||
    lower.includes('codex (v1.')
  ) {
    return { engine: 'codex', who: 'OpenAI Codex', title: 'Codex' };
  }
  if (/\bgemini[\s-]cli\s+v?\d+\.\d+/i.test(lower) || /\bgoogle\s+gemini\s+cli\b/i.test(lower)) {
    return { engine: 'gemini', who: 'Google Gemini', title: 'Gemini CLI' };
  }
  if (/\bgrok\s+build\s+v?\d+\.\d+/i.test(lower) || /\bxai\s+grok\s+cli\b/i.test(lower) || /\bgrok-cli\s+v?\d+\.\d+/i.test(lower)) {
    return { engine: 'grok', who: 'xAI Grok', title: 'Grok' };
  }
  if (/\b(?:opencode|open-code)\s+v?\d+\.\d+/i.test(lower) || /\bstarting\s+opencode\b/i.test(lower)) {
    return { engine: 'open-code', who: 'OpenCode', title: 'OpenCode' };
  }
  if (/\bcursor[\s-]agent\s+v?\d+\.\d+/i.test(lower) || /\bwelcome\s+to\s+cursor\s+agent\b/i.test(lower)) {
    return { engine: 'cursor', who: 'Cursor', title: 'Cursor Agent' };
  }

  const trimmedFallback = fallbackEngine?.trim();
  const eng = trimmedFallback ? normalizeTerminalEngine(trimmedFallback) : 'terminal';
  if (isPlainShellEngine(eng)) {
    const label = eng === 'powershell' || eng === 'pwsh' ? 'PowerShell' : 'Terminal';
    return { engine: eng, who: label, title: label };
  }
  return {
    engine: eng,
    who: eng === 'antigravity' ? 'Google Antigravity' : eng.charAt(0).toUpperCase() + eng.slice(1),
    title: eng === 'antigravity' ? 'Antigravity CLI' : `${eng.charAt(0).toUpperCase() + eng.slice(1)} Agent`,
  };
}

// Detect active working markers in incoming text
export function hasWorkingMarkers(text: string): boolean {
  const lower = text.toLowerCase();

  // Exclude startup / loading banner phrases so they do not falsely mark a booting CLI as working
  if (
    lower.includes('running on') ||
    lower.includes('running v') ||
    lower.includes('is running') ||
    lower.includes('already running') ||
    lower.includes('reading configuration') ||
    lower.includes('reading config') ||
    lower.includes('resolving plugins') ||
    lower.includes('resolving dependencies') ||
    lower.includes('welcome to') ||
    lower.includes('starting opencode') ||
    lower.includes('starting claude')
  ) {
    return false;
  }

  // 1. Thinking / Thought markers (exclude past-tense "thought for 12s" which is a completion line)
  if (
    (lower.includes('thinking') ||
      lower.includes('thought:') ||
      lower.includes('pensando') ||
      lower.includes('reasoning')) &&
    !lower.includes('thought for')
  ) {
    return true;
  }

  // 2. Action verbs across Antigravity, Claude Code, Codex, Grok, OpenCode (EN + ES)
  if (
    lower.includes('analyzing') ||
    lower.includes('analizando') ||
    lower.includes('searching') ||
    lower.includes('buscando') ||
    lower.includes('writing') ||
    lower.includes('escribiendo') ||
    lower.includes('editing') ||
    lower.includes('editando') ||
    lower.includes('executing') ||
    lower.includes('ejecutando') ||
    lower.includes('generating') ||
    lower.includes('generando') ||
    lower.includes('installing') ||
    lower.includes('building') ||
    lower.includes('compiling') ||
    lower.includes('compilando') ||
    lower.includes('inspecting') ||
    lower.includes('evaluating') ||
    lower.includes('calling tool') ||
    lower.includes('tool call') ||
    lower.includes('running tool') ||
    lower.includes('fetching') ||
    lower.includes('testing') ||
    lower.includes('probando') ||
    lower.includes('applying edit') ||
    lower.includes('patching') ||
    lower.includes('processing') ||
    lower.includes('working…') ||
    lower.includes('working...')
  ) {
    return true;
  }

  // Active command execution (exclude "running on...")
  if ((lower.includes('running ') || lower.includes(' running')) && !lower.includes('running on')) {
    return true;
  }

  // 3. Spinner glyphs (active dynamic animation frames)
  if (/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣾⣽⣻⢿⡿⣟⣯⣷◐◓◑◒◴◷◶◵]/.test(text)) {
    return true;
  }

  // 4. Progress bar indicators
  if (text.includes('[===') || text.includes('[---') || text.includes('██') || text.includes('░░')) {
    return true;
  }

  return false;
}

// Evaluate whether settled buffer tail indicates the agent is waiting on user input
export function isWaitingForUserInput(buffer: string): boolean {
  const clean = cleanAnsi(buffer).trim();
  const rawLines = clean.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
  if (rawLines.length === 0) return true;

  // Direct check on raw tail lines (even if some chrome filters would drop them)
  const lastRaw = rawLines[rawLines.length - 1];
  const lastRawLower = lastRaw.toLowerCase();

  // 1. Common CLI prompt symbols: >, ❯, $, ?, ➜, ▶, >>>
  if (
    lastRaw.endsWith('>') ||
    lastRaw.endsWith('❯') ||
    lastRaw.endsWith('➜') ||
    lastRaw.endsWith('▶') ||
    lastRaw.endsWith('$') ||
    lastRaw.endsWith('?') ||
    lastRaw.endsWith('>>>') ||
    lastRaw.includes('❯')
  ) {
    return true;
  }

  // 2. Interactive questions & input placeholders on raw line or meaningful lines
  if (
    lastRawLower.includes('what would you like') ||
    lastRawLower.includes('what should') ||
    lastRawLower.includes('ask a question') ||
    lastRawLower.includes('ask anything') ||
    lastRawLower.includes('enter your prompt') ||
    lastRawLower.includes('type your prompt') ||
    lastRawLower.includes('type a message')
  ) {
    return true;
  }

  const meaningfulLines = rawLines.filter((line) => !isChromeFooterLine(line));
  if (meaningfulLines.length === 0) return true;

  const lastLine = meaningfulLines[meaningfulLines.length - 1];
  const lastLineLower = lastLine.toLowerCase();

  // 3. Interactive questions asking user confirmation or input
  if (
    lastLine.endsWith('?') ||
    lastLineLower.includes('(y/n)') ||
    lastLineLower.includes('[y/n]') ||
    lastLineLower.includes('(yes/no)') ||
    lastLineLower.includes('confirm?') ||
    lastLineLower.includes('proceed?') ||
    lastLineLower.includes('approval required') ||
    lastLineLower.includes('allow once') ||
    lastLineLower.includes('what would you like') ||
    lastLineLower.includes('type your') ||
    lastLineLower.includes('press enter') ||
    lastLineLower.includes('select an option') ||
    lastLineLower.includes('enter choice')
  ) {
    return true;
  }

  // 4. Active ready prompt at the end of the line (e.g. `>` or `? ` or `$ ` or `❯`)
  if (
    lastLine.endsWith('>') ||
    lastLine.endsWith('> ') ||
    lastLine.endsWith('❯') ||
    lastLine.endsWith('❯ ') ||
    lastLine.endsWith('➜') ||
    lastLine.endsWith('? ') ||
    lastLine.endsWith('$') ||
    lastLine.endsWith('$ ') ||
    lastLine.endsWith('>>>') ||
    lastLine.includes('❯')
  ) {
    return true;
  }

  return false;
}

export function isNoisyActivityLine(line: string): boolean {
  const lower = line.toLowerCase().trim();
  if (
    lower.startsWith('reading') ||
    lower.startsWith('read ') ||
    lower.startsWith('view_file') ||
    lower.startsWith('inspecting') ||
    lower.startsWith('fetching') ||
    lower.startsWith('cat ') ||
    lower.startsWith('head ') ||
    lower.startsWith('tail ')
  ) {
    return true;
  }
  if (/[a-zA-Z]:[\\/]|^\.{1,2}[\\/]|^src[\\/]/.test(lower) && /\.(?:ts|tsx|js|jsx|json|rs|py|md|html|css|toml)\b/i.test(lower)) {
    return true;
  }
  return false;
}

function extractLastMeaningfulLine(text: string): string | null {
  const clean = cleanAnsi(text);
  const rawLines = clean
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => {
      if (l.length === 0) return false;
      if (isChromeFooterLine(l) || isNoisyActivityLine(l)) return false;
      if (l === '>' || l === '?' || l === '$' || l === '>>>' || l === '> ' || l === '$ ') return false;
      if (l.startsWith('==') || l.startsWith('--') || l.startsWith('──')) return false;
      if (/^[─━═┄┅┈┉┌┐└┘├┤┬┴┼│║|_\-=\s]+$/.test(l)) return false;
      return true;
    });

  if (rawLines.length === 0) return null;

  // Scan backwards to find the most informative action line
  for (let i = rawLines.length - 1; i >= 0; i--) {
    let line = rawLines[i];
    // Strip leading prompt characters or list bullets
    line = line.replace(/^[>#$•*✓✔-]\s*/, '').trim();
    if (line.length < 3) continue;
    if (isChromeFooterLine(line) || isNoisyActivityLine(line)) continue;

    // Prioritize action / tool / thought lines
    const lower = line.toLowerCase();
    if (
      lower.startsWith('ran ') ||
      lower.startsWith('running ') ||
      lower.startsWith('executing ') ||
      lower.startsWith('edited ') ||
      lower.startsWith('writing ') ||
      lower.startsWith('thought for ') ||
      lower.startsWith('thinking ') ||
      lower.startsWith('step ') ||
      lower.startsWith('analyzing ')
    ) {
      return line.slice(0, 140);
    }
  }

  // Fallback to the last clean non-chrome, non-noisy line
  for (let i = rawLines.length - 1; i >= 0; i--) {
    let last = rawLines[i].replace(/^[>#$•*✓✔-]\s*/, '').trim();
    if (last.length >= 3 && !isChromeFooterLine(last) && !isNoisyActivityLine(last)) {
      if (last.length > 140) last = last.slice(0, 137) + '…';
      return last;
    }
  }
  return null;
}

function extractPathFolder(text: string): string | null {
  // Try to find cwd paths like /home/user/project or C:/Projects/app
  const match = text.match(/([A-Za-z]:[\\/][^ \r\n\t]+)/);
  if (match) {
    const full = match[1].replace(/\\/g, '/');
    const parts = full.split('/').filter(Boolean);
    return parts[parts.length - 1] || parts[0];
  }
  return null;
}

export function isBlockedOnQuestionOrApproval(buffer: string): boolean {
  const clean = cleanAnsi(buffer).trim();
  const rawLines = clean.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
  if (rawLines.length === 0) return false;

  const meaningfulLines = rawLines.filter((line) => !isChromeFooterLine(line));
  if (meaningfulLines.length === 0) return false;

  const lastLine = meaningfulLines[meaningfulLines.length - 1];
  const lastLineLower = lastLine.toLowerCase();

  // Explicit approval / confirmation / choice keywords
  if (
    lastLineLower.includes('(y/n)') ||
    lastLineLower.includes('[y/n]') ||
    lastLineLower.includes('(yes/no)') ||
    lastLineLower.includes('confirm?') ||
    lastLineLower.includes('proceed?') ||
    lastLineLower.includes('approval required') ||
    lastLineLower.includes('allow once') ||
    lastLineLower.includes('select an option') ||
    lastLineLower.includes('enter choice') ||
    lastLineLower.includes('press enter to continue') ||
    lastLineLower.includes('do you want to')
  ) {
    return true;
  }

  // Question mark at the end of a non-chrome, non-placeholder line
  if (lastLine.endsWith('?')) {
    if (
      lastLineLower.includes('what would you like') ||
      lastLineLower.includes('what should') ||
      lastLineLower.includes('ask a question') ||
      lastLineLower.includes('ask anything')
    ) {
      return false;
    }
    return true;
  }

  return false;
}

const lastPublishedPresence = new Map<string, string>();

export function getTerminalRegistryHistoryCounts(): {
  exitedSessionIds: number;
  lastPublishedPresence: number;
} {
  return {
    exitedSessionIds: exitedSessionIds.size,
    lastPublishedPresence: lastPublishedPresence.size,
  };
}

function mapPaneToPresence(sessionId: string, state: string | undefined): string | undefined {
  switch (state) {
    case 'idle':
    case 'working':
    case 'done':
    case 'error':
      return state;
    case 'waitingForYou': {
      const tracker = sessionStates.get(sessionId);
      if (tracker && isBlockedOnQuestionOrApproval(tracker.rollingBuffer)) {
        return 'blocked';
      }
      return tracker?.sawWorking ? 'done' : 'idle';
    }
    case 'exited':
      return 'gone';
    default:
      return undefined;
  }
}

function inNativeApp(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window as Window & { __TAURI_INTERNALS__?: unknown; __TAURI__?: unknown };
  return Boolean(host.__TAURI_INTERNALS__ || host.__TAURI__);
}

function publishObservedPresence(sessionId: string, state: string | undefined): void {
  const mapped = mapPaneToPresence(sessionId, state);
  if (!sessionId || !mapped) return;
  if (lastPublishedPresence.get(sessionId) === mapped) return;
  setBoundedMapEntry(lastPublishedPresence, sessionId, mapped);
  if (!inNativeApp()) return;
  const tracker = sessionStates.get(sessionId);
  const tail = tracker?.rollingBuffer;
  void invokeCommand('dispatch_publish', {
    address: `session:${sessionId}`,
    state: mapped,
    tail: tail ? tail.split('\n').slice(-80).join('\n') : undefined,
    alias: tracker?.alias || undefined,
    engine: tracker?.engine || undefined,
  }).catch(() => {});
}

function publishOscReport(sessionId: string, raw: string): void {
  if (!sessionId || !raw.includes('7501')) return;
  if (!inNativeApp()) return;
  void invokeCommand('dispatch_osc', {
    address: `session:${sessionId}`,
    raw,
  }).catch(() => {});
}

function notifyTerminalUpdate(terminal: ActiveAgentTerminal) {
  try {
    const list = Array.from(terminalsMap.values()).filter((t) => !exitedSessionIds.has(t.sessionId));
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {}

  publishObservedPresence(terminal.sessionId, terminal.state);

  window.dispatchEvent(
    new CustomEvent('kite:terminal-agent-update', {
      detail: terminal,
    })
  );
}

function applyEnginePromotionToTracker(
  tracker: InternalSessionTracker,
  engine: string,
  meta?: { agentName?: string; title?: string; workspaceId?: string | null; workspaceName?: string },
  clean = ''
): void {
  const detected = detectEngineFromText(clean, engine);
  tracker.engine = detected.engine;
  tracker.who = meta?.agentName ? `${meta.agentName} · ${detected.who}` : detected.who;
  tracker.title = meta?.title || meta?.agentName || detected.title;
}

function scheduleChildAgentProbe(
  sessionId: string,
  tracker: InternalSessionTracker,
  folder: string,
  reason: string,
  meta?: { workspaceId?: string | null; title?: string; agentName?: string }
): void {
  if (!inNativeApp() || tracker.childProbeInFlight) return;
  const now = Date.now();
  if (
    tracker.lastChildProbeReason === reason &&
    tracker.lastChildProbeAt &&
    now - tracker.lastChildProbeAt < CHILD_PROBE_THROTTLE_MS
  ) {
    return;
  }
  tracker.lastChildProbeAt = now;
  tracker.lastChildProbeReason = reason;
  tracker.childProbeInFlight = true;

  void Promise.resolve(invokeCommand<{ found?: boolean; isPlainShell?: boolean; activeEngine?: string | null }>('probe_terminal_child_agent', { sessionId }))
    .then((res) => {
      const current = sessionStates.get(sessionId);
      if (!current || exitedSessionIds.has(sessionId)) return;
      current.childProbeInFlight = false;
      if (!res || res.found !== true) return;

      const active = typeof res.activeEngine === 'string' ? res.activeEngine.trim() : '';
      if (active && !isPlainShellEngine(active)) {
        const norm = normalizeTerminalEngine(active);
        if (current.engine !== norm) {
          applyEnginePromotionToTracker(current, norm, meta);
          const updatedTerm: ActiveAgentTerminal = {
            sessionId,
            workspaceId: meta?.workspaceId ?? terminalsMap.get(sessionId)?.workspaceId ?? null,
            workspaceName: folder,
            engine: current.engine,
            title: current.title,
            who: current.who,
            state: current.state,
            latestLine: current.latestLine,
            updatedAt: Date.now(),
          };
          terminalsMap.set(sessionId, updatedTerm);
          notifyTerminalUpdate(updatedTerm);
        }
        return;
      }

      if (isPlainShellEngine(current.baseEngine) && !isPlainShellEngine(current.engine)) {
        if (current.settleTimer) {
          clearTimeout(current.settleTimer);
          current.settleTimer = null;
        }
        const shellInfo = detectEngineFromText('', current.baseEngine);
        current.engine = shellInfo.engine;
        current.who = shellInfo.who;
        current.title = meta?.title || shellInfo.title;
        current.state = 'idle';
        current.sawWorking = false;
        current.latestLine = null;
        const demotedTerm: ActiveAgentTerminal = {
          sessionId,
          workspaceId: meta?.workspaceId ?? terminalsMap.get(sessionId)?.workspaceId ?? null,
          workspaceName: folder,
          engine: current.engine,
          title: current.title,
          who: current.who,
          state: 'idle',
          latestLine: null,
          updatedAt: Date.now(),
        };
        terminalsMap.set(sessionId, demotedTerm);
        notifyTerminalUpdate(demotedTerm);
      }
    })
    .catch(() => {
      const current = sessionStates.get(sessionId);
      if (current) current.childProbeInFlight = false;
    });
}

export function recordTerminalOutput(
  sessionId: string,
  rawText: string,
  meta?: {
    workspaceId?: string | null;
    workspaceName?: string;
    engine?: string;
    cwd?: string;
    title?: string;
    agentName?: string;
    isFallbackShell?: boolean;
  }
) {
  if (!sessionId || exitedSessionIds.has(sessionId)) return;
  publishOscReport(sessionId, rawText);
  const clean = cleanAnsi(rawText);
  if (!clean.trim()) return;

  const now = Date.now();
  let tracker = sessionStates.get(sessionId);
  const registeredWho = terminalsMap.get(sessionId)?.who;
  const folder = extractPathFolder(clean) || meta?.workspaceName || meta?.workspaceId || 'Workspace';

  const metaEngine = meta?.engine?.trim() || '';
  const metaIsPlainShell = meta?.isFallbackShell === true || (Boolean(metaEngine) && isPlainShellEngine(metaEngine));
  const authoritativeEngine = metaEngine && !metaIsPlainShell
    ? normalizeTerminalEngine(metaEngine)
    : undefined;

  if (!tracker) {
    const initialFallback = metaIsPlainShell ? (metaEngine || 'powershell') : meta?.engine;
    const initialDetected = inNativeApp() && metaIsPlainShell
      ? detectEngineFromText('', initialFallback)
      : detectEngineFromText(clean, authoritativeEngine || initialFallback);
    const resolvedTitle = meta?.title || meta?.agentName || initialDetected.title;
    const resolvedWho =
      preferAgentWho(registeredWho, meta?.agentName) ||
      (meta?.agentName && !initialDetected.who?.toLowerCase().includes(meta.agentName.toLowerCase())
        ? `${meta.agentName} · ${initialDetected.who}`
        : initialDetected.who);

    tracker = {
      sessionId,
      rollingBuffer: '',
      lastOutputAt: now,
      settleTimer: null,
      state: 'idle',
      sawWorking: false,
      alias: meta?.agentName || undefined,
      latestLine: null,
      baseEngine: authoritativeEngine || (metaIsPlainShell ? normalizeTerminalEngine(metaEngine || 'powershell') : initialDetected.engine),
      engine: authoritativeEngine || initialDetected.engine,
      who: resolvedWho,
      title: resolvedTitle,
    };
    sessionStates.set(sessionId, tracker);
  } else if (meta?.isFallbackShell && !isPlainShellEngine(tracker.engine)) {
    tracker.baseEngine = 'powershell';
    const shellInfo = detectEngineFromText('', 'powershell');
    tracker.engine = shellInfo.engine;
    tracker.who = shellInfo.who;
    tracker.title = meta?.title || shellInfo.title;
    tracker.state = 'idle';
    tracker.sawWorking = false;
    tracker.latestLine = null;
  }

  if (meta?.agentName && !tracker.alias) {
    tracker.alias = meta.agentName;
  }

  // Refine engine / model metadata ONLY if engine is a plain shell or unverified
  if (isPlainShellEngine(tracker.engine)) {
    const bannerCandidate = detectEngineFromText(clean, tracker.baseEngine);
    if (!isPlainShellEngine(bannerCandidate.engine)) {
      if (inNativeApp()) {
        // Never trust stdout scraping alone inside desktop Tauri shells; verify child agent in OS process tree.
        scheduleChildAgentProbe(sessionId, tracker, folder, `promote:${bannerCandidate.engine}`, meta);
      } else {
        applyEnginePromotionToTracker(tracker, bannerCandidate.engine, meta, clean);
      }
    }
  } else if (tracker.engine === 'antigravity') {
    const codename = preferAgentWho(registeredWho, meta?.agentName, tracker.who);
    if (codename) {
      tracker.who = codename;
    } else {
      // Detect model update without touching engine
      const lower = clean.toLowerCase();
      let modelHint = '';
      if (lower.includes('gemini 3.8 flash')) modelHint = 'Gemini 3.8 Flash';
      else if (lower.includes('gemini 3.0')) modelHint = 'Gemini 3.0 Flash';
      else if (lower.includes('gemini 2.5 pro')) modelHint = 'Gemini 2.5 Pro';
      else if (lower.includes('gemini 2.0 flash')) modelHint = 'Gemini 2.0 Flash';
      else if (lower.includes('gemini 1.5 pro')) modelHint = 'Gemini 1.5 Pro';
      if (modelHint) {
        const baseWho = `Google Antigravity · ${modelHint}`;
        tracker.who =
          meta?.agentName && !baseWho.toLowerCase().includes(meta.agentName.toLowerCase())
            ? `${meta.agentName} · ${baseWho}`
            : baseWho;
      }
    }
  }

  // Detect redraw / repaint (e.g. terminal window resize or viewport redraw)
  // When ConPTY redraws existing screen text on resize, characters in clean are already in rollingBuffer
  const isResting = tracker.state === 'done' || tracker.state === 'waitingForYou' || tracker.state === 'idle';
  const cleanCompact = clean.replace(/[\s\r\n\t]+/g, '');
  const bufferCompact = tracker.rollingBuffer.replace(/[\s\r\n\t]+/g, '');
  const isRepaint = cleanCompact.length > 0 && bufferCompact.includes(cleanCompact);

  // Append clean text to rolling buffer (capped at 4000 characters)
  tracker.rollingBuffer = (tracker.rollingBuffer + '\n' + clean).slice(-4000);
  tracker.lastOutputAt = now;

  const meaningful = extractLastMeaningfulLine(clean);
  if (meaningful && !isChromeFooterLine(meaningful)) {
    tracker.latestLine = meaningful;
  }

  const previousState = tracker.state;

  // Clear any existing settle timer
  if (tracker.settleTimer) {
    clearTimeout(tracker.settleTimer);
    tracker.settleTimer = null;
  }

  const cleanTrimmed = clean.trim();
  const isPromptMarker =
    cleanTrimmed.endsWith('>') ||
    cleanTrimmed.endsWith('❯') ||
    cleanTrimmed.endsWith('$') ||
    cleanTrimmed.endsWith('?') ||
    isWaitingForUserInput(tracker.rollingBuffer);

  // Plain shells never enter agent working/done/waitingForYou states or emit agent notifications.
  if (isPlainShellEngine(tracker.engine)) {
    tracker.state = 'idle';
    tracker.sawWorking = false;
    if (isPromptMarker) {
      tracker.hasSeenPrompt = true;
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('kite:terminal-ready', { detail: { sessionId } })
        );
      }
    }
  } else {
    // If a plain shell previously promoted a child agent and now shows a shell/ready prompt,
    // verify whether that child agent process is still alive so subsequent shell commands stay clean.
    if (inNativeApp() && isPlainShellEngine(tracker.baseEngine) && isPromptMarker) {
      scheduleChildAgentProbe(sessionId, tracker, folder, 'demote', meta);
    }

    // State Transition Rule 1: Active Work
    // If the agent was already done/waiting/idle and this chunk is a screen repaint from resize:
    // MUST NOT transition to 'working'!
    if (isResting && isRepaint) {
      // Keep resting state intact, do not start bounce settle timer
    } else {
      const hasWork = hasWorkingMarkers(clean);
      const substantiveReplyBurst =
        Boolean(tracker.hasSeenPrompt) &&
        !isChromeFooterLine(clean) &&
        Boolean(meaningful && meaningful.length >= 24);

      if (tracker.state === 'working') {
        // While already working, continue in working state
        tracker.sawWorking = true;
        tracker.state = 'working';
      } else if ((hasWork && !isChromeFooterLine(clean) && !clean.trim().endsWith('>')) || substantiveReplyBurst) {
        // Transition to working on bona-fide active work indicators or post-prompt agent output
        tracker.sawWorking = true;
        tracker.state = 'working';
      }

      // Fast-path prompt readiness: emit kite:terminal-ready without misclassifying a normal
      // closing/boot prompt as a blocked approval (`waitingForYou`).
      if (isPromptMarker && tracker.state !== 'working') {
        tracker.hasSeenPrompt = true;
        const blocked = isBlockedOnQuestionOrApproval(tracker.rollingBuffer);
        tracker.state = blocked ? 'waitingForYou' : tracker.sawWorking ? 'done' : 'idle';
        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('kite:terminal-ready', { detail: { sessionId } })
          );
        }
      }

      // State Transition Rule 2: Debounced Settle
      // Once output stops for SETTLE_DELAY_MS (2000ms), classify strictly:
      // blocked approval/question -> 'waitingForYou'; completed turn -> 'done'; otherwise -> 'idle'.
      tracker.settleTimer = setTimeout(() => {
        const currentTracker = sessionStates.get(sessionId);
        if (!currentTracker || exitedSessionIds.has(sessionId)) return;
        if (isPlainShellEngine(currentTracker.engine)) return;

        const timeSinceOutput = Date.now() - currentTracker.lastOutputAt;
        if (timeSinceOutput < SETTLE_DELAY_MS - 100) return;

        const blocked = isBlockedOnQuestionOrApproval(currentTracker.rollingBuffer);
        const hasPrompt = isWaitingForUserInput(currentTracker.rollingBuffer);
        if (hasPrompt) {
          currentTracker.hasSeenPrompt = true;
        }
        const nextState: ActiveAgentTerminal['state'] = blocked
          ? 'waitingForYou'
          : currentTracker.sawWorking
            ? 'done'
            : 'idle';

        if (currentTracker.state !== nextState) {
          currentTracker.state = nextState;
          const updatedTerm: ActiveAgentTerminal = {
            sessionId,
            workspaceId: meta?.workspaceId ?? null,
            workspaceName: folder,
            engine: currentTracker.engine,
            title: currentTracker.title,
            who: currentTracker.who,
            state: nextState,
            latestLine: currentTracker.latestLine,
            updatedAt: Date.now(),
          };
          terminalsMap.set(sessionId, updatedTerm);
          notifyTerminalUpdate(updatedTerm);
          if ((hasPrompt || nextState === 'waitingForYou' || nextState === 'done') && typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('kite:terminal-ready', { detail: { sessionId } })
            );
          }
        }
      }, SETTLE_DELAY_MS);
    }
  }

  const whoForRegistry =
    preferAgentWho(registeredWho, meta?.agentName, tracker.who) || tracker.who;

  const currentTerminal: ActiveAgentTerminal = {
    sessionId,
    workspaceId: meta?.workspaceId ?? null,
    workspaceName: folder,
    engine: tracker.engine,
    title: tracker.title,
    who: whoForRegistry,
    state: tracker.state,
    latestLine: tracker.latestLine,
    updatedAt: now,
  };
  terminalsMap.set(sessionId, currentTerminal);

  // Notify listeners only when state has genuinely changed
  if (tracker.state !== previousState) {
    notifyTerminalUpdate(currentTerminal);
  }
}

export function registerSpawnedTerminal(
  sessionId: string,
  meta?: {
    workspaceId?: string | null;
    workspaceName?: string;
    engine?: string;
    title?: string;
    who?: string | null;
    agentName?: string;
  }
): ActiveAgentTerminal {
  if (!sessionId) {
    throw new Error('registerSpawnedTerminal requires a valid sessionId');
  }
  resetTerminalExitStatus(sessionId);

  const now = Date.now();
  const authoritativeEngine = meta?.engine ? normalizeTerminalEngine(meta.engine) : 'grok';
  const folder = meta?.workspaceName || meta?.workspaceId || 'Workspace';
  const title = meta?.title || `[ODD] ${authoritativeEngine}`;
  const who = meta?.agentName || meta?.who || authoritativeEngine;

  const existingTracker = sessionStates.get(sessionId);
  if (existingTracker && meta?.agentName) {
    existingTracker.alias = meta.agentName;
  }

  const spawnedTerminal: ActiveAgentTerminal = {
    sessionId,
    workspaceId: meta?.workspaceId ?? null,
    workspaceName: folder,
    engine: authoritativeEngine,
    title,
    who,
    state: 'idle',
    latestLine: `Iniciando ${authoritativeEngine}…`,
    updatedAt: now,
  };

  terminalsMap.set(sessionId, spawnedTerminal);
  notifyTerminalUpdate(spawnedTerminal);
  return spawnedTerminal;
}

export function markTerminalExited(sessionId: string) {
  if (!sessionId) return;
  addBoundedSetEntry(exitedSessionIds, sessionId);
  const tracker = sessionStates.get(sessionId);
  if (tracker?.settleTimer) {
    clearTimeout(tracker.settleTimer);
    tracker.settleTimer = null;
  }
  sessionStates.delete(sessionId);
  const term = terminalsMap.get(sessionId);
  if (term) {
    term.state = 'exited';
    term.updatedAt = Date.now();
  }
  terminalsMap.delete(sessionId);
  try {
    const list = Array.from(terminalsMap.values()).filter((t) => !exitedSessionIds.has(t.sessionId));
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {}
  publishObservedPresence(sessionId, 'exited');
  window.dispatchEvent(new CustomEvent('kite:terminal-agent-update', { detail: { sessionId, state: 'exited' } }));
}

export function getActiveAgentTerminals(): ActiveAgentTerminal[] {
  // 1. In-memory map
  if (terminalsMap.size > 0) {
    return Array.from(terminalsMap.values()).filter((t) => t.state !== 'exited' && !exitedSessionIds.has(t.sessionId));
  }

  // 2. Fallback to sessionStorage
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed: ActiveAgentTerminal[] = JSON.parse(raw);
      for (const t of parsed) {
        if (!exitedSessionIds.has(t.sessionId)) {
          terminalsMap.set(t.sessionId, t);
        }
      }
      return parsed.filter((t) => t.state !== 'exited' && !exitedSessionIds.has(t.sessionId));
    }
  } catch {}

  return [];
}

export function getTerminalRollingBuffer(sessionId: string): string | undefined {
  return sessionStates.get(sessionId)?.rollingBuffer;
}

/**
 * Checks whether a terminal session is ready to receive input (prompt active or settled in waitingForYou/idle).
 */
export function isTerminalReadyForInput(sessionId: string): boolean {
  if (!sessionId) return false;
  if (exitedSessionIds.has(sessionId)) return false;

  const tracker = sessionStates.get(sessionId);
  const term = terminalsMap.get(sessionId);

  // A terminal actively working is not ready for a new prompt
  if (tracker?.state === 'working' || term?.state === 'working') {
    return false;
  }

  // If already recognized as waiting for user input
  if (tracker?.state === 'waitingForYou' || term?.state === 'waitingForYou') {
    return true;
  }

  // If rolling buffer contains an active prompt symbol
  if (tracker?.rollingBuffer && isWaitingForUserInput(tracker.rollingBuffer)) {
    return true;
  }

  // If terminal has settled into quiet idle (not actively booting or producing output)
  if (
    tracker &&
    (tracker.state === 'idle' || tracker.state === 'done') &&
    Date.now() - tracker.lastOutputAt >= SETTLE_DELAY_MS
  ) {
    return true;
  }

  return false;
}

/**
 * Waits reactively until a terminal session is ready for input (reaches waitingForYou / active prompt),
 * avoiding fixed sleep timers and adapting automatically to slow-starting CLIs like OpenCode.
 */
export function waitForTerminalReady(
  sessionId: string,
  options?: { timeoutMs?: number }
): Promise<boolean> {
  if (!sessionId) return Promise.resolve(false);

  // If the session is not tracked in the registry or states (e.g. mock/test/lab session), resolve immediately
  if (!terminalsMap.has(sessionId) && !sessionStates.has(sessionId)) {
    return Promise.resolve(true);
  }

  if (isTerminalReadyForInput(sessionId)) {
    return Promise.resolve(true);
  }

  const isTest =
    typeof (globalThis as any).process !== 'undefined' &&
    (globalThis as any).process?.env?.NODE_ENV === 'test';
  const timeoutMs = options?.timeoutMs ?? (isTest ? 150 : 12000);

  return new Promise<boolean>((resolve) => {
    let timer: any = null;
    let settled = false;

    const cleanup = () => {
      settled = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('kite:terminal-agent-update', onUpdate);
        window.removeEventListener('kite:terminal-ready', onReady);
      }
    };

    const onUpdate = (e: Event) => {
      if (settled) return;
      const detail = (e as CustomEvent<{ sessionId?: string; state?: string }>).detail;
      if (!detail || detail.sessionId !== sessionId) return;
      if (detail.state === 'waitingForYou' || detail.state === 'idle' || isTerminalReadyForInput(sessionId)) {
        cleanup();
        resolve(true);
      } else if (detail.state === 'exited') {
        cleanup();
        resolve(false);
      }
    };

    const onReady = (e: Event) => {
      if (settled) return;
      const detail = (e as CustomEvent<{ sessionId?: string }>).detail;
      if (detail?.sessionId === sessionId) {
        cleanup();
        resolve(true);
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('kite:terminal-agent-update', onUpdate);
      window.addEventListener('kite:terminal-ready', onReady);
    }

    timer = setTimeout(() => {
      cleanup();
      resolve(true);
    }, timeoutMs);

    // Immediate re-check in case state transitioned while attaching
    if (isTerminalReadyForInput(sessionId)) {
      cleanup();
      resolve(true);
    }
  });
}

/**
 * Marks that a prompt was delivered to the terminal and submitted, transitioning it
 * to 'working' state so proactive watchers and monitors track genuine execution.
 */
export function markTerminalPromptInjected(sessionId: string): void {
  if (!sessionId) return;
  const tracker = sessionStates.get(sessionId);
  if (tracker) {
    tracker.sawWorking = true;
    tracker.state = 'working';
  }
  const term = terminalsMap.get(sessionId);
  if (term) {
    const updatedTerm: ActiveAgentTerminal = {
      ...term,
      state: 'working',
      updatedAt: Date.now(),
    };
    terminalsMap.set(sessionId, updatedTerm);
    notifyTerminalUpdate(updatedTerm);
  }
}

/**
 * Records that the user submitted input (Enter) in an agent terminal so the
 * turn enters 'working' reliably even when the CLI prints no magic spinner keywords.
 */
export function markTerminalInputSubmitted(
  sessionId: string,
  meta?: {
    engine?: string | null;
    workspaceId?: string | null;
    workspaceName?: string;
    title?: string;
    agentName?: string;
  },
): void {
  if (!sessionId || exitedSessionIds.has(sessionId)) return;
  const existingTracker = sessionStates.get(sessionId);
  const existingTerm = terminalsMap.get(sessionId);
  const resolvedEngine = existingTracker?.engine || existingTerm?.engine || meta?.engine || '';
  if (isPlainShellEngine(resolvedEngine)) return;

  const normEngine = normalizeTerminalEngine(resolvedEngine);
  const now = Date.now();
  let tracker = existingTracker;
  if (!tracker) {
    const detected = detectEngineFromText('', normEngine);
    tracker = {
      sessionId,
      rollingBuffer: '',
      lastOutputAt: now,
      settleTimer: null,
      state: 'working',
      sawWorking: true,
      hasSeenPrompt: true,
      alias: meta?.agentName || undefined,
      latestLine: null,
      baseEngine: normEngine,
      engine: normEngine,
      who: meta?.agentName || existingTerm?.who || detected.who,
      title: meta?.title || existingTerm?.title || detected.title,
    };
    sessionStates.set(sessionId, tracker);
  } else {
    if (tracker.settleTimer) {
      clearTimeout(tracker.settleTimer);
      tracker.settleTimer = null;
    }
    tracker.sawWorking = true;
    tracker.hasSeenPrompt = true;
    tracker.state = 'working';
    tracker.lastOutputAt = now;
  }

  const updatedTerm: ActiveAgentTerminal = {
    sessionId,
    workspaceId: meta?.workspaceId ?? existingTerm?.workspaceId ?? null,
    workspaceName: meta?.workspaceName ?? existingTerm?.workspaceName ?? 'Workspace',
    engine: tracker.engine,
    title: tracker.title,
    who: tracker.who,
    state: 'working',
    latestLine: tracker.latestLine,
    branch: existingTerm?.branch ?? null,
    updatedAt: now,
  };
  terminalsMap.set(sessionId, updatedTerm);
  notifyTerminalUpdate(updatedTerm);
}

/**
 * Marks a finished ('done') agent terminal as read/seen by the user, clearing
 * its solid green unread dot back to 'idle'.
 */
export function markTerminalRead(sessionId: string): boolean {
  if (!sessionId) return false;
  const tracker = sessionStates.get(sessionId);
  const term = terminalsMap.get(sessionId);
  const isDone = tracker?.state === 'done' || term?.state === 'done';
  if (!isDone) return false;

  if (tracker) {
    tracker.state = 'idle';
    tracker.sawWorking = false;
  }
  if (term) {
    const updatedTerm: ActiveAgentTerminal = {
      ...term,
      state: 'idle',
      updatedAt: Date.now(),
    };
    terminalsMap.set(sessionId, updatedTerm);
    notifyTerminalUpdate(updatedTerm);
  }
  return true;
}


