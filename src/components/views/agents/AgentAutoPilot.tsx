import React, { useState, useRef, useEffect, useLayoutEffect, useReducer, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { listen } from '@tauri-apps/api/event';
import { invokeCommand, isTauriEnvironment } from '../../../lib/ipc';
import { translate, useMessages } from '../../../lib/i18n';
import { agentMemoryAutopilotMessages } from '../../../lib/i18n/messages/agentMemoryAutopilot';
import { BrandLogo, getEngineDisplayName } from './engineMetadata';
import './agent-auto.css';

const SETTLE_IDLE_MS = 1500;
const WAIT_RECHECK_MS = 2500;
const MAX_WATCH_MS = 30000;
const MAX_TRANSCRIPT_CHARS = 16000;
const POPOVER_DEFAULT_WIDTH = 320;
const POPOVER_DEFAULT_HEIGHT = 360;
const POPOVER_MAX_HEIGHT = 520;
const POPOVER_MIN_HEIGHT = 120;
const POPOVER_MARGIN = 12;
const POPOVER_GAP = 8;

export type AutoPilotMode = 'complete' | 'dream' | 'harden' | 'review' | 'task';
export type AutoPilotPhase = 'off' | 'watching' | 'thinking' | 'waiting' | 'done' | 'stuck';

export interface AutoPilotThreadItem {
  kind?: string;
  text?: string | null;
  title?: string | null;
}

export interface AutoPilotVerificationResult {
  command: string;
  passed: boolean;
  output?: string;
}

export interface AgentAutoPilotProps {
  profile: {
    id: string;
    name: string;
    engine: string;
  };
  surface?: 'terminal' | 'thread';
  paneId?: string;
  sessionId?: string;
  phase?: 'suspended' | 'loading' | 'running' | 'exited' | 'error';
  threadId?: string | null;
  workspaceId?: string | null;
  threadRunning?: boolean;
  threadItems?: AutoPilotThreadItem[];
  onSubmitThreadPrompt?: (prompt: string) => void | Promise<void>;
  readOnly?: boolean;
  onSessionRestart?: (nextSessionId: string) => void;
}

interface State {
  mode: AutoPilotMode;
  task: string;
  phase: AutoPilotPhase;
  menuOpen: boolean;
  detail: string;
}

type Action =
  | { type: 'chooseMode'; mode: AutoPilotMode }
  | { type: 'editTask'; task: string }
  | { type: 'setMenu'; open: boolean }
  | { type: 'setPhase'; phase: AutoPilotPhase }
  | { type: 'transition'; phase: AutoPilotPhase; detail: string };

const initialState: State = {
  mode: 'complete',
  task: '',
  phase: 'off',
  menuOpen: false,
  detail: '',
};

function autoPilotReducer(state: State, action: Action): State {
  switch (action.type) {
    case 'chooseMode':
      return { ...state, mode: action.mode };
    case 'editTask':
      return { ...state, task: action.task };
    case 'setMenu':
      return { ...state, menuOpen: action.open };
    case 'setPhase':
      return { ...state, phase: action.phase };
    case 'transition':
      return { ...state, phase: action.phase, detail: action.detail };
    default:
      return state;
  }
}

const DEFAULT_GATE_PRESETS = [
  { id: 'tsc', label: 'TypeScript (tsc)', command: 'npx tsc --noEmit' },
  { id: 'vitest', label: 'Frontend (vitest)', command: 'npx vitest run' },
  { id: 'cargo', label: 'Backend (cargo test)', command: 'cargo test --manifest-path src-tauri/Cargo.toml' },
];

// Icons
const ZapIcon = ({ size = 12, fill = 'none', className = '' }: { size?: number; fill?: string; className?: string }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill={fill} stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className}>
    <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
  </svg>
);

const SquareIcon = ({ size = 7, fill = 'currentColor' }: { size?: number; fill?: string }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill={fill}>
    <rect x="3" y="3" width="18" height="18" rx="2" />
  </svg>
);

const CheckCircleIcon = ({ size = 10 }: { size?: number }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
    <polyline points="22 4 12 14.01 9 11.01" />
  </svg>
);

const SparklesIcon = ({ size = 12 }: { size?: number }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z" />
    <path d="M5 3v4" />
    <path d="M19 17v4" />
    <path d="M3 5h4" />
    <path d="M17 19h4" />
  </svg>
);

const ShieldIcon = ({ size = 12 }: { size?: number }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10" />
    <path d="M12 22V2" />
  </svg>
);

const SearchIcon = ({ size = 12 }: { size?: number }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <circle cx="11" cy="11" r="8" />
    <line x1="21" y1="21" x2="16.65" y2="16.65" />
  </svg>
);

const TextCursorInputIcon = ({ size = 10 }: { size?: number }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <path d="M5 4h1a3 3 0 0 1 3 3 3 3 0 0 1 3-3h1" />
    <path d="M13 20h-1a3 3 0 0 1-3-3 3 3 0 0 1-3 3H5" />
    <path d="M9 4v16" />
    <line x1="17" y1="8" x2="21" y2="8" />
    <line x1="19" y1="6" x2="19" y2="10" />
  </svg>
);

const AlertTriangleIcon = ({ size = 11 }: { size?: number }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
    <line x1="12" y1="9" x2="12" y2="13" />
    <line x1="12" y1="17" x2="12.01" y2="17" />
  </svg>
);

const ChevronLeftIcon = ({ size = 10, strokeWidth = 2.5 }: { size?: number; strokeWidth?: number }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round">
    <polyline points="15 18 9 12 15 6" />
  </svg>
);

type AutoMessageKey = keyof typeof agentMemoryAutopilotMessages.en;

interface AutoModeDef {
  id: AutoPilotMode;
  labelKey: AutoMessageKey;
  detailKey: AutoMessageKey;
  chipKey: AutoMessageKey;
  glyph: React.FC<{ size?: number; className?: string }>;
}

const MODE_DEFS: AutoModeDef[] = [
  {
    id: 'complete',
    labelKey: 'autoModeCompleteLabel',
    detailKey: 'autoModeCompleteDetail',
    chipKey: 'autoModeCompleteChip',
    glyph: CheckCircleIcon,
  },
  {
    id: 'dream',
    labelKey: 'autoModeDreamLabel',
    detailKey: 'autoModeDreamDetail',
    chipKey: 'autoModeDreamChip',
    glyph: SparklesIcon,
  },
  {
    id: 'harden',
    labelKey: 'autoModeHardenLabel',
    detailKey: 'autoModeHardenDetail',
    chipKey: 'autoModeHardenChip',
    glyph: ShieldIcon,
  },
  {
    id: 'review',
    labelKey: 'autoModeReviewLabel',
    detailKey: 'autoModeReviewDetail',
    chipKey: 'autoModeReviewChip',
    glyph: SearchIcon,
  },
  {
    id: 'task',
    labelKey: 'autoModeTaskLabel',
    detailKey: 'autoModeTaskDetail',
    chipKey: 'autoModeTaskChip',
    glyph: TextCursorInputIcon,
  },
];

export function formatMmSs(totalSecs: number): string {
  const safe = Math.max(0, Math.floor(totalSecs));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatThreadTranscript(items?: AutoPilotThreadItem[]): string {
  if (!Array.isArray(items) || items.length === 0) return '';
  const lines = items
    .slice(-40)
    .map((item) => {
      const role = item.kind || 'message';
      const title = item.title ? `${item.title}: ` : '';
      const text = (item.text || '').trim();
      return text ? `${role}: ${title}${text}` : '';
    })
    .filter(Boolean);
  return lines.join('\n').slice(-MAX_TRANSCRIPT_CHARS);
}

export const AgentAutoPilot: React.FC<AgentAutoPilotProps> = ({
  profile,
  surface = 'terminal',
  paneId = '',
  sessionId = '',
  phase: terminalPhase = 'running',
  threadId = null,
  workspaceId = null,
  threadRunning = false,
  threadItems = [],
  onSubmitThreadPrompt,
  readOnly = false,
}) => {
  const { t } = useMessages(agentMemoryAutopilotMessages);
  const [state, dispatch] = useReducer(autoPilotReducer, initialState);
  const { mode, task, phase, menuOpen, detail } = state;
  const resolvedDetail = detail || t('autoDetailOff');
  const [customTaskOpen, setCustomTaskOpen] = useState(false);
  const [maxTurns, setMaxTurns] = useState<number>(12);
  const [maxWallClockMins, setMaxWallClockMins] = useState<number>(20);
  const [selectedGates, setSelectedGates] = useState<string[]>([]);
  const [customGate, setCustomGate] = useState<string>('');
  const [announceViaArgos, setAnnounceViaArgos] = useState<boolean>(false);
  const [turnsCompleted, setTurnsCompleted] = useState<number>(0);
  const [elapsedSecs, setElapsedSecs] = useState<number>(0);
  const [lastGateResults, setLastGateResults] = useState<AutoPilotVerificationResult[]>([]);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const turnsCompletedRef = useRef(0);
  const startedAtUnixMsRef = useRef<number | null>(null);
  const previousPromptsRef = useRef<string[]>([]);
  const activeLoopRef = useRef(0);
  const mountedRef = useRef(true);
  const transcriptBufferRef = useRef('');
  const threadItemsRef = useRef<AutoPilotThreadItem[]>(threadItems);
  threadItemsRef.current = threadItems;
  const threadRunningRef = useRef<boolean>(threadRunning);
  threadRunningRef.current = threadRunning;
  const sawThreadRunningRef = useRef(false);
  const activeWatchRef = useRef<{ loopId: number; mode: AutoPilotMode; taskText: string } | null>(null);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const waitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const maxWatchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const objectiveRef = useRef<string | null>(null);
  const objectivesCompletedRef = useRef(0);
  const completedObjectivesRef = useRef<string[]>([]);
  const driveTurnRef = useRef<
    ((m: AutoPilotMode, t: string, tr?: string, gateResults?: AutoPilotVerificationResult[]) => Promise<void>) | null
  >(null);

  const clearAutoTimers = useCallback(() => {
    if (settleTimerRef.current !== null) {
      clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
    if (waitTimerRef.current !== null) {
      clearTimeout(waitTimerRef.current);
      waitTimerRef.current = null;
    }
    if (maxWatchTimerRef.current !== null) {
      clearTimeout(maxWatchTimerRef.current);
      maxWatchTimerRef.current = null;
    }
  }, []);

  const captureTranscript = useCallback(async (): Promise<string> => {
    if (surface === 'thread') {
      return formatThreadTranscript(threadItemsRef.current);
    }
    const live = transcriptBufferRef.current.trim();
    if (live.length > 0) {
      return transcriptBufferRef.current.slice(-MAX_TRANSCRIPT_CHARS);
    }
    if (!sessionId) return '';
    try {
      const res = await invokeCommand<{ transcript?: string }>('read_terminal_transcript', {
        sessionId,
      });
      const text = typeof res?.transcript === 'string' ? res.transcript : '';
      return text.slice(-MAX_TRANSCRIPT_CHARS);
    } catch {
      return '';
    }
  }, [surface, sessionId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activeLoopRef.current += 1;
      activeWatchRef.current = null;
      clearAutoTimers();
    };
  }, [clearAutoTimers]);

  const engineName = getEngineDisplayName(profile.engine);
  const isEngaged = phase === 'watching' || phase === 'thinking' || phase === 'waiting';
  const isTerminalDoneOrStuck = phase === 'done' || phase === 'stuck';
  const modes = MODE_DEFS.map((m) => ({
    id: m.id,
    label: t(m.labelKey),
    detail: t(m.detailKey),
    chip: t(m.chipKey),
    glyph: m.glyph,
  }));
  const currentModeDef = modes.find((m) => m.id === mode) ?? modes[0];
  const Glyph = currentModeDef.glyph;

  useEffect(() => {
    if (!isEngaged) return;
    const tick = () => {
      if (startedAtUnixMsRef.current !== null) {
        setElapsedSecs(Math.max(0, Math.floor((Date.now() - startedAtUnixMsRef.current) / 1000)));
      }
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [isEngaged]);

  // Auto focus textarea when custom task opens
  useEffect(() => {
    if (customTaskOpen) {
      textareaRef.current?.focus({ preventScroll: true });
    }
  }, [customTaskOpen]);

  const updatePopoverPosition = useCallback(() => {
    const triggerEl = triggerRef.current;
    const popoverEl = popoverRef.current;
    if (!triggerEl || !popoverEl) return;

    const scaledHost = document.querySelector('.app-frame--scaled') as HTMLElement | null;
    let originX = 0;
    let originY = 0;
    let scale = 1;

    if (scaledHost) {
      const hostStyle = window.getComputedStyle(scaledHost);
      const rawZoom = Number.parseFloat(hostStyle.getPropertyValue('zoom'));
      const zoom = Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : 1;
      const rawUiScale = Number.parseFloat(hostStyle.getPropertyValue('--ui-scale'));
      const hasTransform = Boolean(hostStyle.transform) && hostStyle.transform !== 'none';
      const uiScale = hasTransform && Number.isFinite(rawUiScale) && rawUiScale > 0 ? rawUiScale : 1;
      scale = zoom * uiScale;

      if (hasTransform) {
        const hostRect = scaledHost.getBoundingClientRect();
        originX = hostRect.left;
        originY = hostRect.top;
      }
    }

    const rect = triggerEl.getBoundingClientRect();
    const viewportWidth = window.innerWidth / scale;
    const viewportHeight = window.innerHeight / scale;

    const triggerRight = (rect.right - originX) / scale;
    const triggerTop = (rect.top - originY) / scale;
    const triggerBottom = (rect.bottom - originY) / scale;

    const availableWidth = Math.max(200, viewportWidth - POPOVER_MARGIN * 2);
    const popoverWidth = Math.min(popoverEl.offsetWidth || POPOVER_DEFAULT_WIDTH, availableWidth);
    const menuEl = popoverEl.firstElementChild as HTMLElement | null;
    const verticalChrome = 28;
    const measuredHeight =
      menuEl && menuEl.scrollHeight > 0
        ? menuEl.scrollHeight + verticalChrome
        : popoverEl.scrollHeight || popoverEl.offsetHeight;
    const desiredHeight = Math.min(POPOVER_MAX_HEIGHT, measuredHeight || POPOVER_DEFAULT_HEIGHT);

    const spaceBelow = Math.max(0, viewportHeight - triggerBottom - POPOVER_GAP - POPOVER_MARGIN);
    const spaceAbove = Math.max(0, triggerTop - POPOVER_GAP - POPOVER_MARGIN);
    const openAbove = spaceBelow < desiredHeight && spaceAbove > spaceBelow;

    const maxHeight = Math.min(
      POPOVER_MAX_HEIGHT,
      Math.max(POPOVER_MIN_HEIGHT, openAbove ? spaceAbove : spaceBelow)
    );
    const effectiveHeight = Math.min(desiredHeight, maxHeight);

    const top = openAbove
      ? Math.max(POPOVER_MARGIN, triggerTop - effectiveHeight - POPOVER_GAP)
      : Math.max(
          POPOVER_MARGIN,
          Math.min(triggerBottom + POPOVER_GAP, viewportHeight - effectiveHeight - POPOVER_MARGIN)
        );

    const maxLeft = Math.max(POPOVER_MARGIN, viewportWidth - popoverWidth - POPOVER_MARGIN);
    const left = Math.max(POPOVER_MARGIN, Math.min(triggerRight - popoverWidth, maxLeft));

    popoverEl.style.top = `${Math.round(top)}px`;
    popoverEl.style.left = `${Math.round(left)}px`;
    popoverEl.style.maxHeight = `${Math.round(maxHeight)}px`;
    popoverEl.dataset.placement = openAbove ? 'top' : 'bottom';
  }, []);

  // Keep portaled popover anchored and clamped to viewport while open
  useLayoutEffect(() => {
    if (!menuOpen) return;
    updatePopoverPosition();
    const handleReposition = () => updatePopoverPosition();
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);
    return () => {
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
    };
  }, [menuOpen, customTaskOpen, phase, updatePopoverPosition]);

  // Click outside to close popover
  useEffect(() => {
    if (!menuOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (popoverRef.current && !popoverRef.current.contains(target) && triggerRef.current && !triggerRef.current.contains(target)) {
        dispatch({ type: 'setMenu', open: false });
        setCustomTaskOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        dispatch({ type: 'setMenu', open: false });
        setCustomTaskOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  const emitArgosAnnouncement = useCallback(
    (status: 'done' | 'stuck', summary: string) => {
      if (!announceViaArgos || typeof window === 'undefined') return;
      window.dispatchEvent(
        new CustomEvent('kite:agent-announce', {
          detail: {
            source: 'autopilot',
            surface,
            agentId: profile.id,
            agentName: profile.name,
            threadId,
            status,
            message: translate(
              agentMemoryAutopilotMessages,
              status === 'done' ? 'autoArgosCompleted' : 'autoArgosNeedsAttention',
              { agent: profile.name, summary }
            ),
          },
        })
      );
    },
    [announceViaArgos, surface, profile.id, profile.name, threadId]
  );

  // Stop handler
  const handleStop = useCallback(
    (reason?: string) => {
      const resolvedReason =
        reason ??
        translate(
          agentMemoryAutopilotMessages,
          surface === 'thread' ? 'autoStoppedThread' : 'autoStoppedTerminal'
        );
      activeLoopRef.current += 1;
      activeWatchRef.current = null;
      sawThreadRunningRef.current = false;
      clearAutoTimers();
      void invokeCommand('cancel_autopilot', { agentId: profile.id }).catch((err) => {
        console.warn('[AutoPilot] cancel_autopilot failed:', err);
      });
      dispatch({ type: 'transition', phase: 'off', detail: resolvedReason });
    },
    [clearAutoTimers, profile.id, surface]
  );

  const scheduleMaxWatchTimer = useCallback(
    (loopId: number, selectedMode: AutoPilotMode, taskText: string) => {
      if (maxWatchTimerRef.current !== null) {
        clearTimeout(maxWatchTimerRef.current);
      }
      maxWatchTimerRef.current = setTimeout(() => {
        maxWatchTimerRef.current = null;
        if (!mountedRef.current || activeLoopRef.current !== loopId) return;
        if (surface === 'thread' && threadRunningRef.current) {
          // Never re-trigger mid-turn while the active thread turn is still running.
          scheduleMaxWatchTimer(loopId, selectedMode, taskText);
          return;
        }
        activeWatchRef.current = null;
        clearAutoTimers();
        void captureTranscript().then((nextTranscript) => {
          if (!mountedRef.current || activeLoopRef.current !== loopId) return;
          void driveTurnRef.current?.(selectedMode, taskText, nextTranscript);
        });
      }, MAX_WATCH_MS);
    },
    [surface, clearAutoTimers, captureTranscript]
  );

  // Drive Auto turn loop
  const driveTurn = useCallback(
    async (
      selectedMode: AutoPilotMode,
      taskText: string,
      capturedTranscript = '',
      verificationResults: AutoPilotVerificationResult[] = []
    ) => {
      const loopId = (activeLoopRef.current += 1);
      activeWatchRef.current = null;
      sawThreadRunningRef.current = false;
      clearAutoTimers();
      if (startedAtUnixMsRef.current === null) {
        startedAtUnixMsRef.current = Date.now();
      }
      dispatch({
        type: 'transition',
        phase: 'thinking',
        detail: translate(agentMemoryAutopilotMessages, 'autoDecidingTurn'),
      });

      const effectiveGates = [
        ...selectedGates,
        ...(customGate.trim() ? [customGate.trim()] : []),
      ];

      try {
        const decision = await invokeCommand<{
          action?: string;
          prompt?: string;
          reason?: string;
          objective?: string;
          gates?: string[];
          turnsRemaining?: number;
        }>('autopilot_next', {
          request: {
            supportedSchemaVersion: 2,
            surface,
            agentId: profile.id,
            agentName: profile.name,
            paneId: paneId || undefined,
            sessionId: sessionId || undefined,
            threadId: threadId || undefined,
            workspaceId: workspaceId || undefined,
            runId: globalThis.crypto.randomUUID(),
            generation: 1,
            maxTurns,
            maxWallClockMins,
            startedAtUnixMs: startedAtUnixMsRef.current,
            verificationGates: effectiveGates,
            verificationResults,
            announceViaArgos,
            turn: {
              supportedSchemaVersion: 1,
              task: selectedMode === 'task' ? taskText : '',
              mode: selectedMode,
              engine: profile.engine,
              transcript: (capturedTranscript || (surface === 'thread' ? formatThreadTranscript(threadItemsRef.current) : '')).slice(
                -MAX_TRANSCRIPT_CHARS
              ),
              turnsCompleted: turnsCompletedRef.current,
              previousPrompts: previousPromptsRef.current.slice(-5),
              objective: objectiveRef.current,
              objectivesCompleted: objectivesCompletedRef.current,
              completedObjectives: completedObjectivesRef.current.slice(-12),
            },
          },
        });

        if (!mountedRef.current || activeLoopRef.current !== loopId) return;

        if (decision?.action === 'verify') {
          const gatesToRun = Array.isArray(decision.gates) && decision.gates.length > 0 ? decision.gates : effectiveGates;
          dispatch({
            type: 'transition',
            phase: 'thinking',
            detail: translate(agentMemoryAutopilotMessages, 'autoRunningGates', {
              count: gatesToRun.length,
            }),
          });
          let results: AutoPilotVerificationResult[] = [];
          try {
            const gateRes = await invokeCommand<{ results?: AutoPilotVerificationResult[] }>(
              'run_autopilot_verification_gates',
              {
                request: {
                  workspaceId,
                  gates: gatesToRun,
                },
              }
            );
            results = Array.isArray(gateRes?.results) ? gateRes.results : [];
          } catch (gateErr: any) {
            results = gatesToRun.map((command) => ({
              command,
              passed: false,
              output:
                gateErr?.message ||
                translate(agentMemoryAutopilotMessages, 'autoGateLaunchFailed'),
            }));
          }
          if (!mountedRef.current || activeLoopRef.current !== loopId) return;
          setLastGateResults(results);
          const nextTranscript = await captureTranscript();
          if (!mountedRef.current || activeLoopRef.current !== loopId) return;
          void driveTurnRef.current?.(selectedMode, taskText, nextTranscript, results);
          return;
        }

        if (!decision || decision.action === 'stuck') {
          const reason =
            decision?.reason ||
            translate(agentMemoryAutopilotMessages, 'autoStuckFallback');
          emitArgosAnnouncement('stuck', reason);
          dispatch({
            type: 'transition',
            phase: 'stuck',
            detail: reason,
          });
          return;
        }

        if (decision.action === 'complete') {
          const reason =
            decision.reason ||
            translate(agentMemoryAutopilotMessages, 'autoCompleteFallback');
          emitArgosAnnouncement('done', reason);
          dispatch({
            type: 'transition',
            phase: 'done',
            detail: reason,
          });
          return;
        }

        if (decision.action === 'wait') {
          dispatch({
            type: 'transition',
            phase: 'waiting',
            detail:
              decision.reason ||
              translate(agentMemoryAutopilotMessages, 'autoWaitingFallback'),
          });
          waitTimerRef.current = setTimeout(() => {
            waitTimerRef.current = null;
            if (!mountedRef.current || activeLoopRef.current !== loopId) return;
            void captureTranscript().then((nextTranscript) => {
              if (!mountedRef.current || activeLoopRef.current !== loopId) return;
              void driveTurnRef.current?.(selectedMode, taskText, nextTranscript);
            });
          }, WAIT_RECHECK_MS);
          return;
        }

        if (decision.action === 'advance') {
          if (objectiveRef.current && !completedObjectivesRef.current.includes(objectiveRef.current)) {
            completedObjectivesRef.current = [...completedObjectivesRef.current, objectiveRef.current].slice(-12);
            objectivesCompletedRef.current += 1;
          }
          if (decision.objective) {
            objectiveRef.current = decision.objective;
          }
        } else if (decision.objective) {
          objectiveRef.current = decision.objective;
        }

        if ((decision.action === 'prompt' || decision.action === 'advance') && decision.prompt) {
          transcriptBufferRef.current = '';
          turnsCompletedRef.current += 1;
          setTurnsCompleted(turnsCompletedRef.current);
          previousPromptsRef.current = [...previousPromptsRef.current, decision.prompt].slice(-5);
          activeWatchRef.current = { loopId, mode: selectedMode, taskText };
          dispatch({
            type: 'transition',
            phase: 'watching',
            detail:
              decision.reason ||
              translate(agentMemoryAutopilotMessages, 'autoTurnSubmitted', {
                count: turnsCompletedRef.current,
              }),
          });

          if (surface === 'thread') {
            try {
              if (onSubmitThreadPrompt) {
                await onSubmitThreadPrompt(decision.prompt);
              } else if (threadId) {
                await invokeCommand('start_agent_chat_turn', {
                  threadId,
                  agentId: profile.id,
                  prompt: decision.prompt,
                  attachments: [],
                });
              }
            } catch (err) {
              console.warn('[AutoPilot] failed to submit thread turn:', err);
            }
          } else {
            try {
              await invokeCommand('write_terminal', {
                sessionId,
                data: decision.prompt + '\r',
              });
            } catch (err) {
              console.warn('[AutoPilot] failed to write terminal input:', err);
            }
          }

          if (!mountedRef.current || activeLoopRef.current !== loopId) return;
          scheduleMaxWatchTimer(loopId, selectedMode, taskText);
        } else if (decision.action === 'advance') {
          waitTimerRef.current = setTimeout(() => {
            waitTimerRef.current = null;
            if (!mountedRef.current || activeLoopRef.current !== loopId) return;
            void captureTranscript().then((nextTranscript) => {
              if (!mountedRef.current || activeLoopRef.current !== loopId) return;
              void driveTurnRef.current?.(selectedMode, taskText, nextTranscript);
            });
          }, 250);
        }
      } catch (err: any) {
        if (!mountedRef.current || activeLoopRef.current !== loopId) return;
        const msg =
          err?.message ||
          translate(agentMemoryAutopilotMessages, 'autoUnexpectedError');
        emitArgosAnnouncement('stuck', msg);
        dispatch({
          type: 'transition',
          phase: 'stuck',
          detail: msg,
        });
      }
    },
    [
      surface,
      profile.id,
      profile.name,
      profile.engine,
      paneId,
      sessionId,
      threadId,
      workspaceId,
      maxTurns,
      maxWallClockMins,
      selectedGates,
      customGate,
      announceViaArgos,
      clearAutoTimers,
      scheduleMaxWatchTimer,
      captureTranscript,
      onSubmitThreadPrompt,
      emitArgosAnnouncement,
    ]
  );

  useEffect(() => {
    driveTurnRef.current = driveTurn;
  }, [driveTurn]);

  // Thread surface: detect turn running -> settled transition
  useEffect(() => {
    if (surface !== 'thread') return;
    const watching = activeWatchRef.current;
    if (!watching || activeLoopRef.current !== watching.loopId) return;

    if (threadRunning) {
      sawThreadRunningRef.current = true;
      if (settleTimerRef.current !== null) {
        clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }
      return;
    }

    if (sawThreadRunningRef.current && settleTimerRef.current === null) {
      settleTimerRef.current = setTimeout(() => {
        settleTimerRef.current = null;
        if (!mountedRef.current) return;
        const currentWatch = activeWatchRef.current;
        if (!currentWatch || activeLoopRef.current !== currentWatch.loopId) return;
        activeWatchRef.current = null;
        sawThreadRunningRef.current = false;
        clearAutoTimers();
        void captureTranscript().then((nextTranscript) => {
          if (!mountedRef.current || activeLoopRef.current !== currentWatch.loopId) return;
          void driveTurnRef.current?.(currentWatch.mode, currentWatch.taskText, nextTranscript);
        });
      }, SETTLE_IDLE_MS);
    }
  }, [surface, threadRunning, threadItems.length, clearAutoTimers, captureTranscript]);

  // Terminal surface: listen for terminal output/activity to capture transcript and detect turn settle
  useEffect(() => {
    if (surface !== 'terminal' || !isTauriEnvironment() || !sessionId) return;
    let active = true;
    const unlisteners: Array<() => void> = [];

    const scheduleSettleCheck = () => {
      const watching = activeWatchRef.current;
      if (!watching || activeLoopRef.current !== watching.loopId) return;
      if (settleTimerRef.current !== null) {
        clearTimeout(settleTimerRef.current);
      }
      settleTimerRef.current = setTimeout(() => {
        settleTimerRef.current = null;
        if (!active || !mountedRef.current) return;
        const currentWatch = activeWatchRef.current;
        if (!currentWatch || activeLoopRef.current !== currentWatch.loopId) return;
        activeWatchRef.current = null;
        clearAutoTimers();
        void captureTranscript().then((nextTranscript) => {
          if (!active || !mountedRef.current || activeLoopRef.current !== currentWatch.loopId) return;
          void driveTurnRef.current?.(currentWatch.mode, currentWatch.taskText, nextTranscript);
        });
      }, SETTLE_IDLE_MS);
    };

    void listen<{ sessionId?: string; paneId?: string; data?: string; text?: string; chunk?: string }>(
      'terminal-output',
      (event) => {
        if (!active) return;
        const p = event.payload;
        if (p?.sessionId !== sessionId && p?.paneId !== paneId) return;
        const chunk = p?.data ?? p?.text ?? p?.chunk ?? '';
        if (chunk) {
          transcriptBufferRef.current = (transcriptBufferRef.current + chunk).slice(-MAX_TRANSCRIPT_CHARS);
        }
        scheduleSettleCheck();
      }
    ).then((unlisten) => {
      if (active) unlisteners.push(unlisten);
      else unlisten();
    });

    void listen<{ sessionId?: string; exited?: boolean }>(
      'terminal://activity',
      (event) => {
        if (!active) return;
        const p = event.payload;
        if (p?.sessionId !== sessionId) return;
        if (p?.exited) {
          const watching = activeWatchRef.current;
          if (watching && activeLoopRef.current === watching.loopId) {
            activeWatchRef.current = null;
            clearAutoTimers();
            dispatch({
              type: 'transition',
              phase: 'stuck',
              detail: translate(agentMemoryAutopilotMessages, 'autoTerminalExited'),
            });
          }
          return;
        }
        scheduleSettleCheck();
      }
    ).then((unlisten) => {
      if (active) unlisteners.push(unlisten);
      else unlisten();
    });

    return () => {
      active = false;
      clearAutoTimers();
      for (const unlisten of unlisteners) {
        unlisten();
      }
    };
  }, [surface, sessionId, paneId, clearAutoTimers, captureTranscript]);

  const resetLoopCounters = () => {
    turnsCompletedRef.current = 0;
    setTurnsCompleted(0);
    setElapsedSecs(0);
    setLastGateResults([]);
    startedAtUnixMsRef.current = Date.now();
    previousPromptsRef.current = [];
    objectiveRef.current = null;
    objectivesCompletedRef.current = 0;
    completedObjectivesRef.current = [];
  };

  const handleEngageMode = (m: AutoPilotMode) => {
    resetLoopCounters();
    dispatch({ type: 'chooseMode', mode: m });
    dispatch({ type: 'setMenu', open: false });
    setCustomTaskOpen(false);
    void driveTurn(m, task);
  };

  const handleCustomTaskSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!task.trim()) return;
    resetLoopCounters();
    dispatch({ type: 'chooseMode', mode: 'task' });
    dispatch({ type: 'setMenu', open: false });
    setCustomTaskOpen(false);
    void driveTurn('task', task);
  };

  const toggleGate = (command: string) => {
    setSelectedGates((prev) =>
      prev.includes(command) ? prev.filter((item) => item !== command) : [...prev, command]
    );
  };

  const isDisabledForSurface =
    readOnly || (surface === 'terminal' && (terminalPhase === 'loading' || terminalPhase === 'suspended'));

  // Render trigger / capsule button
  let triggerElement: React.ReactNode;
  if (isEngaged) {
    triggerElement = (
      <button
        type="button"
        className="agent-auto__capsule"
        data-state={phase}
        disabled={readOnly}
        onClick={() => handleStop()}
        ref={triggerRef}
        title={resolvedDetail}
        aria-label={t('autoStopAria', { chip: currentModeDef.chip })}
      >
        <Glyph size={10} className="agent-auto__capsule-glyph" />
        <span>{currentModeDef.chip}</span>
        <SquareIcon size={7} fill="currentColor" />
      </button>
    );
  } else if (isTerminalDoneOrStuck) {
    triggerElement = (
      <button
        type="button"
        className="agent-auto__capsule"
        data-state={phase}
        disabled={readOnly}
        onClick={() => dispatch({ type: 'setMenu', open: !menuOpen })}
        ref={triggerRef}
        title={resolvedDetail}
        aria-haspopup="dialog"
        aria-expanded={menuOpen}
      >
        {phase === 'done' ? <CheckCircleIcon size={10} /> : <AlertTriangleIcon size={10} />}
        <span>{phase === 'done' ? t('autoDone') : t('autoStuck')}</span>
      </button>
    );
  } else {
    triggerElement = (
      <button
        type="button"
        className="agent-auto__trigger"
        disabled={isDisabledForSurface}
        onClick={() => dispatch({ type: 'setMenu', open: !menuOpen })}
        ref={triggerRef}
        title={t('autoTriggerTitle')}
        aria-haspopup="dialog"
        aria-expanded={menuOpen}
      >
        <ZapIcon size={12} />
        {t('autoTitle')}
      </button>
    );
  }

  const portalTarget =
    typeof document !== 'undefined'
      ? (document.querySelector('.app-frame--scaled') ?? document.body)
      : null;

  return (
    <div className="agent-auto" data-state={phase} data-surface={surface}>
      {triggerElement}

      {isEngaged ? (
        <span className="agent-auto__telemetry" aria-label={t('autoTelemetryAria')}>
          {t('autoTelemetryText', {
            done: turnsCompleted,
            max: maxTurns,
            elapsed: formatMmSs(elapsedSecs),
          })}
        </span>
      ) : null}

      {lastGateResults.length > 0 ? (
        <span className="agent-auto__gate-chips" aria-label={t('autoGateResultsAria')}>
          {lastGateResults.map((gate, idx) => (
            <span
              key={`${gate.command}-${idx}`}
              className="agent-auto__gate-chip"
              data-passed={gate.passed ? 'true' : 'false'}
              title={gate.output || gate.command}
            >
              {gate.passed ? '✓' : '✗'} {gate.command}
            </span>
          ))}
        </span>
      ) : null}

      {menuOpen && portalTarget
        ? createPortal(
            <div className="ui-popover agent-auto__popover" ref={popoverRef} role="dialog" aria-label={t('autoTitle')}>
              <div id="agent-auto-menu">
                <header className="agent-auto__header">
                  <ZapIcon size={11} fill="currentColor" className="agent-auto__bolt" />
                  <strong>{t('autoTitle')}</strong>
                  <span className="agent-auto__engine">
                    <BrandLogo engine={profile.engine} size={14} />
                    {engineName}
                  </span>
                </header>

                {isTerminalDoneOrStuck ? (
                  <div className="agent-auto__verdict">
                    <p className="agent-auto__mode-line">
                      <Glyph size={10} />
                      {currentModeDef.label}
                    </p>
                    <p className="agent-auto__reason" data-state={phase}>
                      {phase === 'done' ? <CheckCircleIcon size={11} /> : <AlertTriangleIcon size={11} />}
                      <span>{resolvedDetail}</span>
                    </p>
                    <footer className="agent-auto__footer">
                      <span />
                      <button
                        type="button"
                        className="primary-button"
                        onClick={() => {
                          dispatch({ type: 'transition', phase: 'off', detail: '' });
                          setCustomTaskOpen(false);
                        }}
                      >
                        {phase === 'done' ? t('autoRunAgain') : t('autoBackToAuto')}
                      </button>
                    </footer>
                  </div>
                ) : customTaskOpen ? (
                  <form className="agent-auto__form" onSubmit={handleCustomTaskSubmit}>
                    <div className="agent-auto__form-nav">
                      <button
                        type="button"
                        className="agent-auto__back"
                        onClick={() => setCustomTaskOpen(false)}
                        aria-label={t('autoBackModesAria')}
                      >
                        <ChevronLeftIcon size={10} strokeWidth={2.5} />
                        {t('autoModesShort')}
                      </button>
                      <span className="agent-auto__mode-chip">
                        <TextCursorInputIcon size={10} />
                        {t('autoModeTaskLabel')}
                      </span>
                    </div>
                    <textarea
                      className="agent-auto__task"
                      rows={2}
                      maxLength={4000}
                      placeholder={t('autoTaskPlaceholder')}
                      ref={textareaRef}
                      value={task}
                      onChange={(e) => dispatch({ type: 'editTask', task: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing && task.trim()) {
                          e.preventDefault();
                          handleCustomTaskSubmit(e);
                        }
                      }}
                      aria-label={t('autoTaskAria')}
                    />
                    <p className="agent-auto__note">
                      {t('autoTaskNote', { engine: engineName })}
                    </p>
                    <footer className="agent-auto__footer">
                      <span className="agent-auto__credits">
                        {t('autoTaskLimits', { maxTurns, maxMins: maxWallClockMins })}
                      </span>
                      <button type="submit" className="primary-button" disabled={!task.trim()}>
                        {t('autoEngage')}
                      </button>
                    </footer>
                  </form>
                ) : (
                  <div className="agent-auto__menu">
                    <p className="agent-auto__lede">
                      {t('autoMenuLede', {
                        engine: engineName,
                        surface: surface === 'thread' ? t('autoSurfaceThread') : t('autoSurfaceTerminal'),
                      })}
                    </p>
                    <div className="agent-auto__modes" role="menu" aria-label={t('autoModesAria')}>
                      {modes.map((item) => {
                        const ItemGlyph = item.glyph;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            className="agent-auto__mode"
                            role="menuitem"
                            aria-label={t('autoModeAria', { label: item.label })}
                            onClick={() => {
                              if (item.id === 'task') {
                                setCustomTaskOpen(true);
                              } else {
                                handleEngageMode(item.id);
                              }
                            }}
                          >
                            <ItemGlyph size={12} />
                            <span>
                              <strong>{item.label}</strong>
                              <small>{item.detail}</small>
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    <details className="agent-auto__guardrails" onToggle={updatePopoverPosition}>
                      <summary>{t('autoGuardrailsSummary')}</summary>
                      <div className="agent-auto__guardrails-body">
                        <div className="agent-auto__limits">
                          <label>
                            <span>{t('autoMaxTurnsLabel')}</span>
                            <input
                              type="number"
                              min={1}
                              max={60}
                              value={maxTurns}
                              aria-label={t('autoMaxTurnsAria')}
                              onChange={(e) => setMaxTurns(Math.max(1, Math.min(60, Number(e.target.value) || 12)))}
                            />
                          </label>
                          <label>
                            <span>{t('autoMaxMinsLabel')}</span>
                            <input
                              type="number"
                              min={1}
                              max={240}
                              value={maxWallClockMins}
                              aria-label={t('autoMaxMinsAria')}
                              onChange={(e) => setMaxWallClockMins(Math.max(1, Math.min(240, Number(e.target.value) || 20)))}
                            />
                          </label>
                        </div>
                        <div className="agent-auto__gates">
                          <span className="agent-auto__gates-label">{t('autoGatesLabel')}</span>
                          {DEFAULT_GATE_PRESETS.map((gate) => (
                            <label key={gate.id} className="agent-auto__gate-check">
                              <input
                                type="checkbox"
                                checked={selectedGates.includes(gate.command)}
                                onChange={() => toggleGate(gate.command)}
                              />
                              <span>{gate.label}</span>
                            </label>
                          ))}
                          <input
                            type="text"
                            className="agent-auto__custom-gate"
                            placeholder={t('autoCustomGatePlaceholder')}
                            aria-label={t('autoCustomGateAria')}
                            value={customGate}
                            onChange={(e) => setCustomGate(e.target.value)}
                          />
                        </div>
                        <label className="agent-auto__gate-check">
                          <input
                            type="checkbox"
                            checked={announceViaArgos}
                            onChange={(e) => setAnnounceViaArgos(e.target.checked)}
                          />
                          <span>{t('autoAnnounceArgos')}</span>
                        </label>
                      </div>
                    </details>

                    <p className="agent-auto__note">
                      {t('autoMenuNote')}
                    </p>
                  </div>
                )}
              </div>
            </div>,
            portalTarget
          )
        : null}

      <span className="sr-only" aria-live="polite">{resolvedDetail}</span>
    </div>
  );
};

export default AgentAutoPilot;
