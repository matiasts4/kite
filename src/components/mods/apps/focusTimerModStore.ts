import { useSyncExternalStore } from 'react';
import { isWindowVisiblyActive, subscribeWindowResume } from '../../app/windowVisibility';

export type FocusTimerMode = 'pomodoro' | 'sprint' | 'stopwatch';
export type PomodoroPhase = 'work' | 'shortBreak' | 'longBreak';
export type SprintPhase = 'idle' | 'running' | 'danger' | 'completed' | 'expired';

export interface StopwatchLap {
  id: number;
  index: number;
  totalSeconds: number;
  deltaSeconds: number;
}

export interface FocusTimerPreset {
  id: '25-5' | '50-10' | '15-3';
  label: string;
  workMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
}

export interface FocusTimerNotification {
  id: number;
  kind: 'pomodoro-phase' | 'sprint-completed' | 'sprint-expired';
  message: string;
}

export const FOCUS_TIMER_PRESETS: readonly FocusTimerPreset[] = [
  { id: '25-5', label: '25/5', workMinutes: 25, shortBreakMinutes: 5, longBreakMinutes: 15 },
  { id: '50-10', label: '50/10', workMinutes: 50, shortBreakMinutes: 10, longBreakMinutes: 20 },
  { id: '15-3', label: '15/3', workMinutes: 15, shortBreakMinutes: 3, longBreakMinutes: 10 },
];

export const SPRINT_PRESET_MINUTES = [3, 5, 10, 15] as const;
export const SPRINT_DANGER_THRESHOLD_SECONDS = 30;
export const FOCUS_TIMER_STORAGE_KEY = 'kite.mod.focusTimer.v1';
const LEGACY_BOMB_SPRINT_STORAGE_KEY = 'kite.mod.bombSprint.v1';

export interface FocusTimerState {
  mode: FocusTimerMode;
  phase: PomodoroPhase;
  cycleIndex: number; // 0..3 within a 4-pomodoro set
  completedPomodoros: number;
  workMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
  remainingSeconds: number;
  sprintPhase: SprintPhase;
  sprintPresetMinutes: number;
  sprintTotalSeconds: number;
  sprintRemainingSeconds: number;
  sprintObjective: string;
  sprintStreak: number;
  sprintStreakDate: string;
  stopwatchElapsedSeconds: number;
  laps: StopwatchLap[];
  isRunning: boolean;
  endsAtMs: number | null;
  startedAtMs: number | null;
  lastNotification: FocusTimerNotification | null;
}

const MAX_STOPWATCH_SECONDS = 86400 * 7;

function getTodayKey(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function createDefaultState(): FocusTimerState {
  return {
    mode: 'pomodoro',
    phase: 'work',
    cycleIndex: 0,
    completedPomodoros: 0,
    workMinutes: 25,
    shortBreakMinutes: 5,
    longBreakMinutes: 15,
    remainingSeconds: 25 * 60,
    sprintPhase: 'idle',
    sprintPresetMinutes: 5,
    sprintTotalSeconds: 5 * 60,
    sprintRemainingSeconds: 5 * 60,
    sprintObjective: '',
    sprintStreak: 0,
    sprintStreakDate: getTodayKey(),
    stopwatchElapsedSeconds: 0,
    laps: [],
    isRunning: false,
    endsAtMs: null,
    startedAtMs: null,
    lastNotification: null,
  };
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function sanitizeTimestamp(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value);
}

function readLegacyBombSprintStreak(today: string): number {
  if (typeof window === 'undefined' || !window.localStorage) return 0;
  try {
    const raw = window.localStorage.getItem(LEGACY_BOMB_SPRINT_STORAGE_KEY);
    if (!raw) return 0;
    const parsed = JSON.parse(raw) as { date?: unknown; count?: unknown };
    if (parsed.date === today && typeof parsed.count === 'number' && Number.isFinite(parsed.count)) {
      return Math.max(0, Math.floor(parsed.count));
    }
  } catch {
    // Ignore malformed legacy storage
  }
  return 0;
}

export function deriveRemainingSeconds(
  state: Pick<FocusTimerState, 'mode' | 'isRunning' | 'endsAtMs' | 'remainingSeconds'>,
  nowMs: number = Date.now()
): number {
  if (state.mode === 'pomodoro' && state.isRunning && state.endsAtMs !== null) {
    return Math.max(0, Math.ceil((state.endsAtMs - nowMs) / 1000));
  }
  return Math.max(0, state.remainingSeconds);
}

export function deriveSprintRemainingSeconds(
  state: Pick<FocusTimerState, 'mode' | 'isRunning' | 'endsAtMs' | 'sprintRemainingSeconds'>,
  nowMs: number = Date.now()
): number {
  if (state.mode === 'sprint' && state.isRunning && state.endsAtMs !== null) {
    return Math.max(0, Math.ceil((state.endsAtMs - nowMs) / 1000));
  }
  return Math.max(0, state.sprintRemainingSeconds);
}

export function deriveStopwatchElapsedSeconds(
  state: Pick<FocusTimerState, 'mode' | 'isRunning' | 'startedAtMs' | 'stopwatchElapsedSeconds'>,
  nowMs: number = Date.now()
): number {
  if (state.mode === 'stopwatch' && state.isRunning && state.startedAtMs !== null) {
    return clampInt(
      Math.floor((nowMs - state.startedAtMs) / 1000),
      0,
      MAX_STOPWATCH_SECONDS,
      state.stopwatchElapsedSeconds
    );
  }
  return Math.max(0, state.stopwatchElapsedSeconds);
}

export function getPhaseDurationSeconds(
  state: Pick<FocusTimerState, 'workMinutes' | 'shortBreakMinutes' | 'longBreakMinutes'>,
  phase: PomodoroPhase
): number {
  if (phase === 'work') return state.workMinutes * 60;
  if (phase === 'shortBreak') return state.shortBreakMinutes * 60;
  return state.longBreakMinutes * 60;
}

function sanitizeLaps(raw: unknown): StopwatchLap[] {
  if (!Array.isArray(raw)) return [];
  const valid: StopwatchLap[] = [];
  for (const item of raw.slice(0, 50)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<StopwatchLap>;
    const id = clampInt(obj.id, 1, Number.MAX_SAFE_INTEGER, 0);
    const index = clampInt(obj.index, 1, 999, 0);
    const totalSeconds = clampInt(obj.totalSeconds, 0, MAX_STOPWATCH_SECONDS, -1);
    const deltaSeconds = clampInt(obj.deltaSeconds, 0, MAX_STOPWATCH_SECONDS, -1);
    if (id > 0 && index > 0 && totalSeconds >= 0 && deltaSeconds >= 0) {
      valid.push({ id, index, totalSeconds, deltaSeconds });
    }
  }
  return valid;
}

function loadInitialState(nowMs: number = Date.now()): FocusTimerState {
  const today = getTodayKey();
  if (typeof window === 'undefined' || !window.localStorage) {
    return createDefaultState();
  }
  try {
    const raw = window.localStorage.getItem(FOCUS_TIMER_STORAGE_KEY);
    if (!raw) {
      const legacyStreak = readLegacyBombSprintStreak(today);
      return { ...createDefaultState(), sprintStreak: legacyStreak, sprintStreakDate: today };
    }
    const parsed = JSON.parse(raw) as Partial<FocusTimerState>;
    const mode: FocusTimerMode =
      parsed.mode === 'stopwatch' || parsed.mode === 'sprint' ? parsed.mode : 'pomodoro';
    const phase: PomodoroPhase =
      parsed.phase === 'shortBreak' || parsed.phase === 'longBreak' ? parsed.phase : 'work';
    const workMinutes = clampInt(parsed.workMinutes, 1, 120, 25);
    const shortBreakMinutes = clampInt(parsed.shortBreakMinutes, 1, 60, 5);
    const longBreakMinutes = clampInt(parsed.longBreakMinutes, 1, 60, 15);
    const maxPhaseSeconds = getPhaseDurationSeconds(
      { workMinutes, shortBreakMinutes, longBreakMinutes },
      phase
    );
    const sprintPresetMinutes = clampInt(parsed.sprintPresetMinutes, 1, 60, 5);
    const sprintTotalSeconds = clampInt(
      parsed.sprintTotalSeconds,
      60,
      7200,
      sprintPresetMinutes * 60
    );
    const sprintRemainingSeconds = clampInt(
      parsed.sprintRemainingSeconds,
      0,
      sprintTotalSeconds,
      sprintPresetMinutes * 60
    );
    const parsedSprintPhase: SprintPhase =
      parsed.sprintPhase === 'running' ||
      parsed.sprintPhase === 'danger' ||
      parsed.sprintPhase === 'completed' ||
      parsed.sprintPhase === 'expired'
        ? parsed.sprintPhase
        : 'idle';
    const hasSameDayStreak = parsed.sprintStreakDate === today;
    const sprintStreak = hasSameDayStreak
      ? clampInt(parsed.sprintStreak, 0, 9999, 0)
      : readLegacyBombSprintStreak(today);

    const baseState: FocusTimerState = {
      mode,
      phase,
      cycleIndex: clampInt(parsed.cycleIndex, 0, 3, 0),
      completedPomodoros: clampInt(parsed.completedPomodoros, 0, 9999, 0),
      workMinutes,
      shortBreakMinutes,
      longBreakMinutes,
      remainingSeconds: clampInt(parsed.remainingSeconds, 0, maxPhaseSeconds, maxPhaseSeconds),
      sprintPhase: parsedSprintPhase === 'running' || parsedSprintPhase === 'danger' ? 'idle' : parsedSprintPhase,
      sprintPresetMinutes,
      sprintTotalSeconds,
      sprintRemainingSeconds,
      sprintObjective: typeof parsed.sprintObjective === 'string' ? parsed.sprintObjective.slice(0, 140) : '',
      sprintStreak,
      sprintStreakDate: today,
      stopwatchElapsedSeconds: clampInt(parsed.stopwatchElapsedSeconds, 0, MAX_STOPWATCH_SECONDS, 0),
      laps: sanitizeLaps(parsed.laps),
      isRunning: false,
      endsAtMs: null,
      startedAtMs: null,
      lastNotification: null,
    };

    const parsedEndsAt = sanitizeTimestamp(parsed.endsAtMs);
    const parsedStartedAt = sanitizeTimestamp(parsed.startedAtMs);
    const shouldResume = parsed.isRunning === true;

    if (shouldResume && mode === 'pomodoro' && parsedEndsAt !== null) {
      const remaining = Math.max(0, Math.ceil((parsedEndsAt - nowMs) / 1000));
      if (remaining <= 0) {
        const completed = advancePhaseState(baseState, nowMs);
        persistState(completed);
        return completed;
      }
      return {
        ...baseState,
        remainingSeconds: Math.min(maxPhaseSeconds, remaining),
        isRunning: true,
        endsAtMs: parsedEndsAt,
        startedAtMs: null,
      };
    }

    if (shouldResume && mode === 'sprint' && parsedEndsAt !== null) {
      const remaining = Math.max(0, Math.ceil((parsedEndsAt - nowMs) / 1000));
      if (remaining <= 0) {
        const expired: FocusTimerState = {
          ...baseState,
          sprintRemainingSeconds: 0,
          sprintPhase: 'expired',
          isRunning: false,
          endsAtMs: null,
          lastNotification: {
            id: nowMs,
            kind: 'sprint-expired',
            message: 'Tiempo del sprint agotado. Reinicia para iniciar otro bloque.',
          },
        };
        persistState(expired);
        return expired;
      }
      return {
        ...baseState,
        sprintRemainingSeconds: Math.min(sprintTotalSeconds, remaining),
        sprintPhase: remaining < SPRINT_DANGER_THRESHOLD_SECONDS ? 'danger' : 'running',
        isRunning: true,
        endsAtMs: parsedEndsAt,
        startedAtMs: null,
      };
    }

    if (shouldResume && mode === 'stopwatch' && parsedStartedAt !== null && parsedStartedAt <= nowMs) {
      return {
        ...baseState,
        stopwatchElapsedSeconds: clampInt(
          Math.floor((nowMs - parsedStartedAt) / 1000),
          0,
          MAX_STOPWATCH_SECONDS,
          baseState.stopwatchElapsedSeconds
        ),
        isRunning: true,
        endsAtMs: null,
        startedAtMs: parsedStartedAt,
      };
    }

    return baseState;
  } catch (err) {
    console.warn('[focusTimerModStore] Failed to load persisted state:', err);
    return createDefaultState();
  }
}

function persistState(state: FocusTimerState): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const serializable: Omit<FocusTimerState, 'lastNotification'> = {
      mode: state.mode,
      phase: state.phase,
      cycleIndex: state.cycleIndex,
      completedPomodoros: state.completedPomodoros,
      workMinutes: state.workMinutes,
      shortBreakMinutes: state.shortBreakMinutes,
      longBreakMinutes: state.longBreakMinutes,
      remainingSeconds: state.remainingSeconds,
      sprintPhase: state.sprintPhase,
      sprintPresetMinutes: state.sprintPresetMinutes,
      sprintTotalSeconds: state.sprintTotalSeconds,
      sprintRemainingSeconds: state.sprintRemainingSeconds,
      sprintObjective: state.sprintObjective,
      sprintStreak: state.sprintStreak,
      sprintStreakDate: state.sprintStreakDate,
      stopwatchElapsedSeconds: state.stopwatchElapsedSeconds,
      laps: state.laps,
      isRunning: state.isRunning,
      endsAtMs: state.endsAtMs,
      startedAtMs: state.startedAtMs,
    };
    window.localStorage.setItem(FOCUS_TIMER_STORAGE_KEY, JSON.stringify(serializable));
  } catch (err) {
    console.warn('[focusTimerModStore] Failed to persist state:', err);
  }
}

let currentState: FocusTimerState = loadInitialState();
let intervalId: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function stopInterval(): void {
  if (intervalId !== null) {
    clearInterval(intervalId);
    intervalId = null;
  }
}

function advancePhaseState(state: FocusTimerState, nowMs: number = Date.now()): FocusTimerState {
  if (state.phase === 'work') {
    const nextCompleted = state.completedPomodoros + 1;
    const isFourthInSet = state.cycleIndex >= 3;
    const nextPhase: PomodoroPhase = isFourthInSet ? 'longBreak' : 'shortBreak';
    return {
      ...state,
      phase: nextPhase,
      completedPomodoros: nextCompleted,
      remainingSeconds: getPhaseDurationSeconds(state, nextPhase),
      isRunning: false,
      endsAtMs: null,
      startedAtMs: null,
      lastNotification: {
        id: nowMs,
        kind: 'pomodoro-phase',
        message:
          nextPhase === 'longBreak'
            ? 'Ciclo de Focus completado. Hora de una pausa larga.'
            : 'Bloque de Focus completado. Hora de una pausa corta.',
      },
    };
  }

  const nextCycleIndex = state.phase === 'longBreak' ? 0 : Math.min(3, state.cycleIndex + 1);
  return {
    ...state,
    phase: 'work',
    cycleIndex: nextCycleIndex,
    remainingSeconds: getPhaseDurationSeconds(state, 'work'),
    isRunning: false,
    endsAtMs: null,
    startedAtMs: null,
    lastNotification: {
      id: nowMs,
      kind: 'pomodoro-phase',
      message: 'Pausa completada. Listo para el próximo bloque de Focus.',
    },
  };
}

function reconcileRunningState(nowMs: number = Date.now()): boolean {
  if (!currentState.isRunning) {
    stopInterval();
    return false;
  }

  if (currentState.mode === 'pomodoro') {
    const nextRemaining = deriveRemainingSeconds(currentState, nowMs);
    if (nextRemaining <= 0) {
      currentState = advancePhaseState(currentState, nowMs);
      stopInterval();
      persistState(currentState);
      return true;
    }
    if (nextRemaining !== currentState.remainingSeconds) {
      currentState = { ...currentState, remainingSeconds: nextRemaining };
      return true;
    }
    return false;
  }

  if (currentState.mode === 'sprint') {
    const nextRemaining = deriveSprintRemainingSeconds(currentState, nowMs);
    if (nextRemaining <= 0) {
      currentState = {
        ...currentState,
        sprintRemainingSeconds: 0,
        sprintPhase: 'expired',
        isRunning: false,
        endsAtMs: null,
        startedAtMs: null,
        lastNotification: {
          id: nowMs,
          kind: 'sprint-expired',
          message: 'Tiempo del sprint agotado. Reinicia para iniciar otro bloque.',
        },
      };
      stopInterval();
      persistState(currentState);
      return true;
    }
    const nextSprintPhase: SprintPhase =
      nextRemaining < SPRINT_DANGER_THRESHOLD_SECONDS ? 'danger' : 'running';
    if (
      nextRemaining !== currentState.sprintRemainingSeconds ||
      nextSprintPhase !== currentState.sprintPhase
    ) {
      currentState = {
        ...currentState,
        sprintRemainingSeconds: nextRemaining,
        sprintPhase: nextSprintPhase,
      };
      return true;
    }
    return false;
  }

  const nextElapsed = deriveStopwatchElapsedSeconds(currentState, nowMs);
  if (nextElapsed !== currentState.stopwatchElapsedSeconds) {
    currentState = { ...currentState, stopwatchElapsedSeconds: nextElapsed };
    return true;
  }
  return false;
}

function tickOnce(): void {
  if (!isWindowVisiblyActive()) return;
  if (reconcileRunningState(Date.now())) {
    emit();
  }
}

let unsubResume: (() => void) | null = null;

function syncInterval(): void {
  if (currentState.isRunning) {
    if (intervalId === null && typeof window !== 'undefined') {
      intervalId = window.setInterval(tickOnce, 1000);
    }
    if (!unsubResume && typeof window !== 'undefined') {
      unsubResume = subscribeWindowResume(() => {
        if (currentState.isRunning && reconcileRunningState(Date.now())) {
          emit();
        }
      });
    }
  } else {
    stopInterval();
    if (unsubResume) {
      unsubResume();
      unsubResume = null;
    }
  }
}

function updateState(updater: (prev: FocusTimerState) => FocusTimerState): void {
  const next = updater(currentState);
  if (next === currentState) return;
  currentState = next;
  syncInterval();
  persistState(currentState);
  emit();
}

export function getFocusTimerSnapshot(): FocusTimerState {
  return currentState;
}

export function subscribeFocusTimer(listener: () => void): () => void {
  listeners.add(listener);
  if (currentState.isRunning) {
    reconcileRunningState(Date.now());
    syncInterval();
  }
  return () => {
    listeners.delete(listener);
  };
}

export function useFocusTimerStore(): FocusTimerState {
  return useSyncExternalStore(
    subscribeFocusTimer,
    getFocusTimerSnapshot,
    getFocusTimerSnapshot
  );
}

export function setFocusTimerMode(mode: FocusTimerMode): void {
  updateState((prev) => {
    if (prev.mode === mode) return prev;
    const nowMs = Date.now();
    const nextSprintRemaining = deriveSprintRemainingSeconds(prev, nowMs);
    return {
      ...prev,
      mode,
      remainingSeconds: deriveRemainingSeconds(prev, nowMs),
      sprintRemainingSeconds: nextSprintRemaining,
      sprintPhase:
        prev.sprintPhase === 'running' || prev.sprintPhase === 'danger' ? 'idle' : prev.sprintPhase,
      stopwatchElapsedSeconds: deriveStopwatchElapsedSeconds(prev, nowMs),
      isRunning: false,
      endsAtMs: null,
      startedAtMs: null,
    };
  });
}

export function toggleFocusTimerRunning(): void {
  updateState((prev) => {
    const nowMs = Date.now();
    if (prev.isRunning) {
      return {
        ...prev,
        remainingSeconds: deriveRemainingSeconds(prev, nowMs),
        sprintRemainingSeconds: deriveSprintRemainingSeconds(prev, nowMs),
        sprintPhase:
          prev.mode === 'sprint' ? 'idle' : prev.sprintPhase,
        stopwatchElapsedSeconds: deriveStopwatchElapsedSeconds(prev, nowMs),
        isRunning: false,
        endsAtMs: null,
        startedAtMs: null,
      };
    }

    if (prev.mode === 'pomodoro') {
      const baseRemaining =
        prev.remainingSeconds <= 0
          ? getPhaseDurationSeconds(prev, prev.phase)
          : prev.remainingSeconds;
      return {
        ...prev,
        remainingSeconds: baseRemaining,
        isRunning: true,
        endsAtMs: nowMs + baseRemaining * 1000,
        startedAtMs: null,
        lastNotification: null,
      };
    }

    if (prev.mode === 'sprint') {
      const resetRequired =
        prev.sprintPhase === 'completed' ||
        prev.sprintPhase === 'expired' ||
        prev.sprintRemainingSeconds <= 0;
      const baseRemaining = resetRequired
        ? prev.sprintPresetMinutes * 60
        : prev.sprintRemainingSeconds;
      const totalSeconds = resetRequired
        ? baseRemaining
        : Math.max(baseRemaining, prev.sprintTotalSeconds);
      return {
        ...prev,
        sprintTotalSeconds: totalSeconds,
        sprintRemainingSeconds: baseRemaining,
        sprintPhase: baseRemaining < SPRINT_DANGER_THRESHOLD_SECONDS ? 'danger' : 'running',
        isRunning: true,
        endsAtMs: nowMs + baseRemaining * 1000,
        startedAtMs: null,
        lastNotification: null,
      };
    }

    return {
      ...prev,
      isRunning: true,
      endsAtMs: null,
      startedAtMs: nowMs - prev.stopwatchElapsedSeconds * 1000,
      lastNotification: null,
    };
  });
}

export function resetFocusTimer(): void {
  updateState((prev) => {
    if (prev.mode === 'pomodoro') {
      return {
        ...prev,
        isRunning: false,
        endsAtMs: null,
        startedAtMs: null,
        remainingSeconds: getPhaseDurationSeconds(prev, prev.phase),
        lastNotification: null,
      };
    }
    if (prev.mode === 'sprint') {
      const secs = prev.sprintPresetMinutes * 60;
      return {
        ...prev,
        isRunning: false,
        endsAtMs: null,
        startedAtMs: null,
        sprintPhase: 'idle',
        sprintTotalSeconds: secs,
        sprintRemainingSeconds: secs,
        lastNotification: null,
      };
    }
    return {
      ...prev,
      isRunning: false,
      endsAtMs: null,
      startedAtMs: null,
      stopwatchElapsedSeconds: 0,
      laps: [],
      lastNotification: null,
    };
  });
}

export function nextPomodoroPhase(): void {
  updateState((prev) => advancePhaseState(prev, Date.now()));
}

export function selectSprintPreset(minutes: number): void {
  updateState((prev) => {
    if (prev.mode === 'sprint' && prev.isRunning) return prev;
    const clamped = clampInt(minutes, 1, 60, 5);
    const secs = clamped * 60;
    return {
      ...prev,
      mode: 'sprint',
      sprintPhase: 'idle',
      sprintPresetMinutes: clamped,
      sprintTotalSeconds: secs,
      sprintRemainingSeconds: secs,
      isRunning: false,
      endsAtMs: null,
      startedAtMs: null,
      lastNotification: null,
    };
  });
}

export function addSprintMinute(): void {
  updateState((prev) => {
    if (prev.mode !== 'sprint' || prev.sprintPhase === 'completed' || prev.sprintPhase === 'expired') {
      return prev;
    }
    const nowMs = Date.now();
    const currentRemaining = deriveSprintRemainingSeconds(prev, nowMs);
    const nextRemaining = currentRemaining + 60;
    const nextTotal = Math.max(prev.sprintTotalSeconds + 60, nextRemaining);
    const nextPhase: SprintPhase = prev.isRunning
      ? nextRemaining < SPRINT_DANGER_THRESHOLD_SECONDS
        ? 'danger'
        : 'running'
      : 'idle';
    return {
      ...prev,
      sprintRemainingSeconds: nextRemaining,
      sprintTotalSeconds: nextTotal,
      sprintPhase: nextPhase,
      endsAtMs: prev.isRunning ? nowMs + nextRemaining * 1000 : null,
    };
  });
}

export function completeSprint(): void {
  updateState((prev) => {
    if (prev.mode !== 'sprint') return prev;
    const canComplete =
      prev.isRunning || prev.sprintPhase === 'running' || prev.sprintPhase === 'danger';
    if (!canComplete) return prev;
    const nowMs = Date.now();
    const today = getTodayKey();
    const nextStreak = (prev.sprintStreakDate === today ? prev.sprintStreak : 0) + 1;
    return {
      ...prev,
      sprintRemainingSeconds: deriveSprintRemainingSeconds(prev, nowMs),
      sprintPhase: 'completed',
      sprintStreak: nextStreak,
      sprintStreakDate: today,
      isRunning: false,
      endsAtMs: null,
      startedAtMs: null,
      lastNotification: {
        id: nowMs,
        kind: 'sprint-completed',
        message: `Sprint completado. Racha diaria: ${nextStreak}.`,
      },
    };
  });
}

export function setSprintObjective(objective: string): void {
  updateState((prev) => {
    const clean = objective.slice(0, 140);
    if (clean === prev.sprintObjective) return prev;
    return { ...prev, sprintObjective: clean };
  });
}

export function dismissFocusNotification(): void {
  updateState((prev) => (prev.lastNotification ? { ...prev, lastNotification: null } : prev));
}

export function applyFocusTimerPreset(preset: FocusTimerPreset): void {
  updateState((prev) => {
    const next = {
      ...prev,
      mode: 'pomodoro' as const,
      phase: 'work' as const,
      workMinutes: preset.workMinutes,
      shortBreakMinutes: preset.shortBreakMinutes,
      longBreakMinutes: preset.longBreakMinutes,
      isRunning: false,
      endsAtMs: null,
      startedAtMs: null,
      lastNotification: null,
    };
    return {
      ...next,
      remainingSeconds: getPhaseDurationSeconds(next, 'work'),
    };
  });
}

export function adjustPomodoroDuration(target: 'work' | 'shortBreak', deltaMinutes: number): void {
  updateState((prev) => {
    if (target === 'work') {
      const workMinutes = clampInt(prev.workMinutes + deltaMinutes, 5, 90, prev.workMinutes);
      const shouldSyncRemaining = !prev.isRunning && prev.phase === 'work';
      return {
        ...prev,
        workMinutes,
        remainingSeconds: shouldSyncRemaining ? workMinutes * 60 : prev.remainingSeconds,
      };
    }
    const shortBreakMinutes = clampInt(
      prev.shortBreakMinutes + deltaMinutes,
      1,
      30,
      prev.shortBreakMinutes
    );
    const shouldSyncRemaining = !prev.isRunning && prev.phase === 'shortBreak';
    return {
      ...prev,
      shortBreakMinutes,
      remainingSeconds: shouldSyncRemaining ? shortBreakMinutes * 60 : prev.remainingSeconds,
    };
  });
}

export function recordStopwatchLap(): void {
  updateState((prev) => {
    if (prev.mode !== 'stopwatch') return prev;
    const nowMs = Date.now();
    const totalSeconds = deriveStopwatchElapsedSeconds(prev, nowMs);
    const lastTotal = prev.laps[0]?.totalSeconds ?? 0;
    const deltaSeconds = Math.max(0, totalSeconds - lastTotal);
    const nextIndex = (prev.laps[0]?.index ?? 0) + 1;
    const nextLap: StopwatchLap = {
      id: nowMs + nextIndex,
      index: nextIndex,
      totalSeconds,
      deltaSeconds,
    };
    return {
      ...prev,
      stopwatchElapsedSeconds: totalSeconds,
      laps: [nextLap, ...prev.laps].slice(0, 50),
    };
  });
}

export function formatTimerClock(totalSeconds: number, forceHours = false): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  if (hours > 0 || forceHours) {
    const hh = String(hours).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

export function rehydrateFocusTimerStoreForTests(): void {
  stopInterval();
  currentState = loadInitialState(Date.now());
  syncInterval();
  emit();
}

export function resetFocusTimerStoreForTests(): void {
  stopInterval();
  currentState = createDefaultState();
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.removeItem(FOCUS_TIMER_STORAGE_KEY);
      window.localStorage.removeItem(LEGACY_BOMB_SPRINT_STORAGE_KEY);
    } catch (err) {
      console.warn('[focusTimerModStore] Failed to clear persisted test state:', err);
    }
  }
  emit();
}
