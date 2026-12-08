import React, { useEffect, useMemo, useRef } from 'react';
import {
  Bell,
  CheckCircle2,
  Flag,
  Flame,
  ListTodo,
  MessageSquare,
  Minus,
  Pause,
  Play,
  Plus,
  RotateCcw,
  SkipForward,
  Target,
  Timer,
  Trophy,
  X,
} from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { modsPrimaryMessages } from '../../../lib/i18n/messages/modsPrimary';
import type { ModRegion, ModWidgetAction } from '../../../lib/mods/modTypes';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import type { ModRuntimeDataContext } from '../DeclarativeModRenderer';
import { Icon } from '../../ui/Icon';
import { PanelHeader, PanelShell, PanelToolbar } from '../../ui/PanelPrimitives';
import {
  FOCUS_TIMER_PRESETS,
  SPRINT_PRESET_MINUTES,
  addSprintMinute,
  adjustPomodoroDuration,
  applyFocusTimerPreset,
  completeSprint,
  deriveRemainingSeconds,
  deriveSprintRemainingSeconds,
  deriveStopwatchElapsedSeconds,
  dismissFocusNotification,
  formatTimerClock,
  getPhaseDurationSeconds,
  nextPomodoroPhase,
  recordStopwatchLap,
  resetFocusTimer,
  selectSprintPreset,
  setFocusTimerMode,
  setSprintObjective,
  toggleFocusTimerRunning,
  useFocusTimerStore,
  type FocusTimerMode,
  type PomodoroPhase,
  type SprintPhase,
} from './focusTimerModStore';
import './focus-timer-mod.css';

export interface InteractiveModProps {
  region: ModRegion;
  data: ModRuntimeDataContext;
  onAction: (action: ModWidgetAction) => void;
  onOpenInDock?: () => void;
  workspaceId?: string | null;
  initialMode?: FocusTimerMode;
}

const RING_RADIUS = 72;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

type ModsPrimaryKey = keyof typeof modsPrimaryMessages.en;

const PHASE_LABEL_KEYS: Record<PomodoroPhase, ModsPrimaryKey> = {
  work: 'focusTimerPhaseWork',
  shortBreak: 'focusTimerPhaseShortBreak',
  longBreak: 'focusTimerPhaseLongBreak',
};

const PHASE_SHORT_LABEL_KEYS: Record<PomodoroPhase, ModsPrimaryKey> = {
  work: 'focusTimerPhaseWork',
  shortBreak: 'focusTimerPhaseShortBreakCompact',
  longBreak: 'focusTimerPhaseLongBreak',
};

const SPRINT_PHASE_LABEL_KEYS: Record<SprintPhase, ModsPrimaryKey> = {
  idle: 'focusTimerSprintIdle',
  running: 'focusTimerSprintRunning',
  danger: 'focusTimerSprintDanger',
  completed: 'focusTimerSprintCompleted',
  expired: 'focusTimerSprintExpired',
};

const MODE_TABS: ReadonlyArray<{ id: FocusTimerMode; labelKey: ModsPrimaryKey }> = [
  { id: 'pomodoro', labelKey: 'focusTimerModePomodoro' },
  { id: 'sprint', labelKey: 'focusTimerModeSprint' },
  { id: 'stopwatch', labelKey: 'focusTimerModeStopwatch' },
];

function getToneClass(mode: FocusTimerMode, phase: PomodoroPhase, sprintPhase: SprintPhase): string {
  if (mode === 'stopwatch') return 'ft-tone--accent';
  if (mode === 'sprint') {
    if (sprintPhase === 'danger' || sprintPhase === 'expired') return 'ft-tone--danger';
    if (sprintPhase === 'completed') return 'ft-tone--ok';
    return 'ft-tone--warn';
  }
  if (phase === 'shortBreak') return 'ft-tone--ok';
  if (phase === 'longBreak') return 'ft-tone--warn';
  return 'ft-tone--accent';
}

export const FocusTimerMod: React.FC<InteractiveModProps> = ({
  region,
  data,
  onOpenInDock,
  workspaceId,
  initialMode,
}) => {
  const { t } = useMessages(modsPrimaryMessages);
  const state = useFocusTimerStore();
  const sessionSlice = useModHostSlice('session');
  const oddSpecs = useModHostSlice('oddSpecs');
  const appliedInitialModeRef = useRef(false);

  useEffect(() => {
    if (initialMode && !appliedInitialModeRef.current) {
      appliedInitialModeRef.current = true;
      setFocusTimerMode(initialMode);
    }
  }, [initialMode]);

  const contextTag = useMemo(() => {
    const threadTitle =
      (sessionSlice.activeThreadTitle && sessionSlice.activeThreadTitle !== 'Untitled'
        ? sessionSlice.activeThreadTitle
        : data.threadsActiveTitle) || '';
    const activeOdd = oddSpecs.find((spec) => spec.pendingTasks > 0) ?? oddSpecs[0] ?? null;
    const oddLabel = activeOdd
      ? `${activeOdd.title}${activeOdd.activeTaskId ? ` · ${activeOdd.activeTaskId}` : ''}`
      : '';
    return { threadTitle: threadTitle.trim(), oddLabel };
  }, [data.threadsActiveTitle, oddSpecs, sessionSlice.activeThreadTitle]);

  const isPomodoro = state.mode === 'pomodoro';
  const isSprint = state.mode === 'sprint';
  const remainingSeconds = deriveRemainingSeconds(state);
  const sprintRemainingSeconds = deriveSprintRemainingSeconds(state);
  const stopwatchElapsedSeconds = deriveStopwatchElapsedSeconds(state);
  const activeSeconds = isPomodoro
    ? remainingSeconds
    : isSprint
      ? sprintRemainingSeconds
      : stopwatchElapsedSeconds;
  const formattedClock = formatTimerClock(activeSeconds);
  const shortLabel = isPomodoro
    ? t(PHASE_SHORT_LABEL_KEYS[state.phase])
    : isSprint
      ? t('focusTimerModeSprint')
      : t('focusTimerModeStopwatchShort');
  const fullPhaseLabel = isPomodoro
    ? t(PHASE_LABEL_KEYS[state.phase])
    : isSprint
      ? t(SPRINT_PHASE_LABEL_KEYS[state.sprintPhase])
      : t('focusTimerModeStopwatch');
  const toneClass = getToneClass(state.mode, state.phase, state.sprintPhase);

  if (region === 'status-bar') {
    const tagSummary = [contextTag.threadTitle, contextTag.oddLabel].filter(Boolean).join(' · ');
    return (
      <button
        type="button"
        className={`ft-statusbar-chip ${toneClass}${state.isRunning ? ' ft-statusbar-chip--running' : ''}`}
        data-testid="mod-focus-timer-statusbar"
        onClick={() => onOpenInDock?.()}
        title={
          tagSummary
            ? t('focusTimerOpenInPanelWithContext', { context: tagSummary })
            : t('focusTimerOpenInPanel')
        }
      >
        <span className="ft-live-dot" aria-hidden="true" />
        <span className="ft-statusbar-chip__label">{shortLabel}</span>
        <span className="ft-statusbar-chip__sep" aria-hidden="true">·</span>
        <span className="ft-statusbar-chip__time">{formattedClock}</span>
        {isSprint && state.sprintStreak > 0 && (
          <span className="ft-statusbar-chip__label">{t('focusTimerStreakShort', { count: state.sprintStreak })}</span>
        )}
      </button>
    );
  }

  if (region === 'sidebar') {
    return (
      <section
        className={`ft-sidebar-card ${toneClass}`}
        data-testid="mod-focus-timer-sidebar"
        aria-label="Focus Timer"
      >
        <button
          type="button"
          className="ft-sidebar-card__header"
          onClick={() => onOpenInDock?.()}
          title={t('focusTimerOpenInPanel')}
        >
          <span className="ft-sidebar-card__brand">
            {isSprint ? <Flame size={12} aria-hidden="true" /> : <Timer size={12} aria-hidden="true" />}
            <span>Focus Timer</span>
          </span>
          <span className="ft-phase-pill">{shortLabel}</span>
        </button>

        <div className="ft-sidebar-card__row">
          <div className="ft-sidebar-card__meta">
            <span className="ft-sidebar-card__clock">{formattedClock}</span>
            {isPomodoro && (
              <span className="ft-cycle-dots" aria-label={t('focusTimerCycleAria', { current: state.cycleIndex + 1, total: 4 })}>
                {[0, 1, 2, 3].map((idx) => (
                  <span
                    key={idx}
                    className={`ft-cycle-dot${
                      idx < state.cycleIndex
                        ? ' ft-cycle-dot--done'
                        : idx === state.cycleIndex
                          ? ' ft-cycle-dot--active'
                          : ''
                    }`}
                  />
                ))}
              </span>
            )}
            {isSprint && (
              <span className="ft-cycle-strip__count">{t('focusTimerStreakLabel', { count: state.sprintStreak })}</span>
            )}
          </div>
          <button
            type="button"
            className="ft-icon-btn"
            onClick={toggleFocusTimerRunning}
            aria-label={state.isRunning ? t('focusTimerPauseAria') : t('focusTimerStartAria')}
            title={state.isRunning ? t('focusTimerPause') : t('focusTimerStart')}
          >
            {state.isRunning ? <Pause size={12} aria-hidden="true" /> : <Play size={12} aria-hidden="true" />}
          </button>
        </div>
      </section>
    );
  }

  const totalPhaseSeconds = isPomodoro
    ? getPhaseDurationSeconds(state, state.phase)
    : isSprint
      ? state.sprintTotalSeconds
      : 60;
  const progressRatio =
    isPomodoro || isSprint
      ? totalPhaseSeconds > 0
        ? Math.max(0, Math.min(1, activeSeconds / totalPhaseSeconds))
        : 0
      : (stopwatchElapsedSeconds % 60) / 60;
  const dashOffset = RING_CIRCUMFERENCE * (1 - progressRatio);
  const statusText = state.isRunning
    ? isSprint
      ? state.sprintPhase === 'danger'
        ? t('focusTimerStatusDanger')
        : t('focusTimerStatusSprintRunning')
      : isPomodoro
        ? t('focusTimerStatusRunning')
        : t('focusTimerStatusTiming')
    : isSprint && state.sprintPhase === 'completed'
      ? t('focusTimerStatusSprintCompleted')
      : isSprint && state.sprintPhase === 'expired'
        ? t('focusTimerStatusExpired')
        : (isPomodoro && remainingSeconds === totalPhaseSeconds) ||
            (isSprint && sprintRemainingSeconds === state.sprintTotalSeconds) ||
            (!isPomodoro && !isSprint && stopwatchElapsedSeconds === 0)
          ? t('focusTimerStatusReady')
          : t('focusTimerStatusPaused');

  const notificationText = state.lastNotification
    ? state.lastNotification.kind === 'sprint-expired'
      ? t('focusTimerNotifSprintExpired')
      : state.lastNotification.kind === 'sprint-completed'
        ? t('focusTimerNotifSprintCompleted', { streak: state.sprintStreak })
        : state.phase === 'longBreak'
          ? t('focusTimerNotifLongBreak')
          : state.phase === 'shortBreak'
            ? t('focusTimerNotifShortBreak')
            : t('focusTimerNotifWorkReady')
    : '';

  const handleModeTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      setFocusTimerMode(MODE_TABS[(idx + 1) % MODE_TABS.length].id);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      setFocusTimerMode(MODE_TABS[(idx - 1 + MODE_TABS.length) % MODE_TABS.length].id);
    }
  };

  return (
    <PanelShell
      surface="nested"
      padded
      className={`ft-mod ${toneClass}`}
      data-testid="mod-focus-timer"
      data-workspace-id={workspaceId ?? undefined}
    >
      <PanelHeader
        compact
        className="ft-mod__header"
        icon={
          <span className="ft-mod__brand-icon" aria-hidden="true">
            <Icon name="focus-timer" size="sm" />
          </span>
        }
        title="Focus Timer"
        subtitle={
          isPomodoro
            ? t(
                state.completedPomodoros === 1
                  ? 'focusTimerPomodoroSubtitleOne'
                  : 'focusTimerPomodoroSubtitleMany',
                { count: state.completedPomodoros, current: state.cycleIndex + 1 }
              )
            : isSprint
              ? t('focusTimerSprintSubtitle', { minutes: state.sprintPresetMinutes })
              : t(
                  state.laps.length === 1
                    ? 'focusTimerStopwatchSubtitleOne'
                    : 'focusTimerStopwatchSubtitleMany',
                  { count: state.laps.length }
                )
        }
        actions={
          isSprint ? (
            <span
              className="ft-streak-pill"
              data-testid="focus-timer-sprint-streak"
              title={t('focusTimerSprintsCompletedToday')}
            >
              <Trophy size={11} aria-hidden="true" />
              <span>{t('focusTimerStreakLabel', { count: state.sprintStreak })}</span>
            </span>
          ) : undefined
        }
      />

      <PanelToolbar align="between" size="sm" wrap={false} className="ft-mod__toolbar">
        <div className="ft-mod__tabs" role="tablist" aria-label={t('focusTimerModeTablistAria')}>
          {MODE_TABS.map((tab, idx) => {
            const selected = state.mode === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                className="ft-mod__tab"
                onClick={() => setFocusTimerMode(tab.id)}
                onKeyDown={(e) => handleModeTabKeyDown(e, idx)}
              >
                {t(tab.labelKey)}
              </button>
            );
          })}
        </div>
      </PanelToolbar>

      <div className="ft-mod__body">
        {(contextTag.threadTitle || contextTag.oddLabel) && (
          <div className="ft-context-tag" data-testid="focus-timer-context-tag">
            {contextTag.threadTitle && (
              <span className="ft-context-tag__item" title={contextTag.threadTitle}>
                <MessageSquare size={11} aria-hidden="true" />
                <span className="ft-context-tag__text">{contextTag.threadTitle}</span>
              </span>
            )}
            {contextTag.oddLabel && (
              <span className="ft-context-tag__pill" title={contextTag.oddLabel}>
                <ListTodo size={11} aria-hidden="true" />
                <span className="ft-context-tag__text">{contextTag.oddLabel}</span>
              </span>
            )}
          </div>
        )}

        {state.lastNotification && (
          <div
            className={`ft-notice ft-notice--${state.lastNotification.kind}`}
            role="status"
            data-testid="focus-timer-notification"
          >
            <Bell size={13} aria-hidden="true" />
            <span className="ft-notice__text">{notificationText}</span>
            <button
              type="button"
              className="ft-notice__close"
              onClick={dismissFocusNotification}
              aria-label={t('focusTimerDismissNotice')}
              title={t('focusTimerDismissNotice')}
            >
              <X size={12} aria-hidden="true" />
            </button>
          </div>
        )}

        <section className="ft-hero" aria-label={t('focusTimerMainClockAria')}>
          <div className="ft-ring-wrap">
            <svg
              className="ft-ring"
              viewBox="0 0 168 168"
              role="img"
              aria-label={`${fullPhaseLabel}: ${formattedClock}`}
            >
              <circle className="ft-ring__track" cx="84" cy="84" r={RING_RADIUS} />
              <circle
                className="ft-ring__progress"
                cx="84"
                cy="84"
                r={RING_RADIUS}
                strokeDasharray={RING_CIRCUMFERENCE.toFixed(2)}
                strokeDashoffset={dashOffset.toFixed(2)}
              />
            </svg>
            <div className="ft-ring__center">
              <span className="ft-phase-pill">{fullPhaseLabel}</span>
              <span className="ft-clock-readout" data-testid="focus-timer-readout">
                {formattedClock}
              </span>
              <span className="ft-status-sub">{statusText}</span>
            </div>
          </div>

          {isPomodoro && (
            <div className="ft-cycle-strip" aria-label={t('focusTimerCycleAria', { current: state.cycleIndex + 1, total: 4 })}>
              <span className="ft-cycle-strip__label">{t('focusTimerSeries')}</span>
              <div className="ft-cycle-dots">
                {[0, 1, 2, 3].map((idx) => (
                  <span
                    key={idx}
                    className={`ft-cycle-dot${
                      idx < state.cycleIndex
                        ? ' ft-cycle-dot--done'
                        : idx === state.cycleIndex
                          ? ' ft-cycle-dot--active'
                          : ''
                    }`}
                  />
                ))}
              </div>
              <span className="ft-cycle-strip__count">{t('focusTimerCompletedShort', { count: state.completedPomodoros })}</span>
            </div>
          )}

          <div className="ft-controls-row">
            <button
              type="button"
              className="ft-btn ft-btn--primary"
              onClick={toggleFocusTimerRunning}
              data-testid="focus-timer-toggle-btn"
            >
              {state.isRunning ? <Pause size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
              <span>{state.isRunning ? t('focusTimerPause') : t('focusTimerStart')}</span>
            </button>
            {isSprint && state.isRunning && (
              <button
                type="button"
                className="ft-btn ft-btn--ok"
                onClick={completeSprint}
                data-testid="focus-timer-complete-sprint-btn"
              >
                <CheckCircle2 size={13} aria-hidden="true" />
                <span>{t('focusTimerComplete')}</span>
              </button>
            )}
            {isSprint && (
              <button
                type="button"
                className="ft-btn"
                onClick={addSprintMinute}
                disabled={state.sprintPhase === 'completed' || state.sprintPhase === 'expired'}
                data-testid="focus-timer-add-min-btn"
                aria-label={t('focusTimerAddMinuteAria')}
              >
                <Plus size={13} aria-hidden="true" />
                <span>{t('focusTimerAddMinuteShort')}</span>
              </button>
            )}
            <button
              type="button"
              className="ft-btn"
              onClick={resetFocusTimer}
              data-testid="focus-timer-reset-btn"
            >
              <RotateCcw size={13} aria-hidden="true" />
              <span>{t('reset')}</span>
            </button>
            {isPomodoro && (
              <button
                type="button"
                className="ft-btn"
                onClick={nextPomodoroPhase}
                data-testid="focus-timer-next-phase-btn"
                title={t('focusTimerNextPhaseTitle')}
              >
                <SkipForward size={13} aria-hidden="true" />
                <span>{t('focusTimerNextPhase')}</span>
              </button>
            )}
            {!isPomodoro && !isSprint && (
              <button
                type="button"
                className="ft-btn"
                onClick={recordStopwatchLap}
                data-testid="focus-timer-lap-btn"
                disabled={!state.isRunning && stopwatchElapsedSeconds === 0}
              >
                <Flag size={13} aria-hidden="true" />
                <span>{t('focusTimerLap')}</span>
              </button>
            )}
          </div>
        </section>

        {isPomodoro ? (
          <section className="ft-config-card" aria-label={t('focusTimerPomodoroConfigAria')}>
            <div className="ft-config-card__header">
              <span className="ft-section-title">{t('focusTimerPresets')}</span>
              <div className="ft-presets-row">
                {FOCUS_TIMER_PRESETS.map((preset) => {
                  const active =
                    state.workMinutes === preset.workMinutes &&
                    state.shortBreakMinutes === preset.shortBreakMinutes;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      className={`ft-preset-chip${active ? ' ft-preset-chip--active' : ''}`}
                      aria-pressed={active}
                      onClick={() => applyFocusTimerPreset(preset)}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="ft-steppers-grid">
              <div className="ft-stepper">
                <span className="ft-stepper__label">{t('focusTimerPhaseWork')}</span>
                <div className="ft-stepper__controls">
                  <button
                    type="button"
                    className="ft-icon-btn"
                    onClick={() => adjustPomodoroDuration('work', -5)}
                    aria-label={t('focusTimerDecreaseFocusAria')}
                    disabled={state.workMinutes <= 5}
                  >
                    <Minus size={12} aria-hidden="true" />
                  </button>
                  <span className="ft-stepper__value">{state.workMinutes} min</span>
                  <button
                    type="button"
                    className="ft-icon-btn"
                    onClick={() => adjustPomodoroDuration('work', 5)}
                    aria-label={t('focusTimerIncreaseFocusAria')}
                    disabled={state.workMinutes >= 90}
                  >
                    <Plus size={12} aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="ft-stepper">
                <span className="ft-stepper__label">{t('focusTimerBreakLabel')}</span>
                <div className="ft-stepper__controls">
                  <button
                    type="button"
                    className="ft-icon-btn"
                    onClick={() => adjustPomodoroDuration('shortBreak', -1)}
                    aria-label={t('focusTimerDecreaseBreakAria')}
                    disabled={state.shortBreakMinutes <= 1}
                  >
                    <Minus size={12} aria-hidden="true" />
                  </button>
                  <span className="ft-stepper__value">{state.shortBreakMinutes} min</span>
                  <button
                    type="button"
                    className="ft-icon-btn"
                    onClick={() => adjustPomodoroDuration('shortBreak', 1)}
                    aria-label={t('focusTimerIncreaseBreakAria')}
                    disabled={state.shortBreakMinutes >= 30}
                  >
                    <Plus size={12} aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>
          </section>
        ) : isSprint ? (
          <section className="ft-config-card" aria-label={t('focusTimerSprintConfigAria')}>
            <div className="ft-config-card__header">
              <span className="ft-section-title">{t('focusTimerSprintDuration')}</span>
              <div className="ft-presets-row">
                {SPRINT_PRESET_MINUTES.map((mins) => {
                  const active = state.sprintPresetMinutes === mins;
                  return (
                    <button
                      key={mins}
                      type="button"
                      className={`ft-preset-chip${active ? ' ft-preset-chip--active' : ''}`}
                      aria-pressed={active}
                      disabled={state.isRunning}
                      onClick={() => selectSprintPreset(mins)}
                    >
                      {mins}m
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="ft-sprint-objective">
              <Target size={12} className="ft-sprint-objective__icon" aria-hidden="true" />
              <input
                type="text"
                className="ft-sprint-objective__input"
                value={state.sprintObjective}
                onChange={(e) => setSprintObjective(e.target.value)}
                placeholder={t('focusTimerSprintObjectivePlaceholder')}
                aria-label={t('focusTimerSprintObjectiveAria')}
                spellCheck={false}
              />
              {state.sprintObjective && (
                <button
                  type="button"
                  className="ft-notice__close"
                  onClick={() => setSprintObjective('')}
                  aria-label={t('focusTimerClearObjectiveAria')}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              )}
            </div>
          </section>
        ) : (
          <section className="ft-laps-card" aria-label={t('focusTimerLapsAria')}>
            <div className="ft-laps-card__header">
              <span className="ft-section-title">{t('focusTimerLaps')}</span>
              <span className="ft-laps-count">{state.laps.length}</span>
            </div>
            {state.laps.length === 0 ? (
              <p className="ft-laps-empty">{t('focusTimerLapsEmpty')}</p>
            ) : (
              <div className="ft-laps-list" role="list" data-testid="focus-timer-laps-list">
                {state.laps.map((lap) => (
                  <div key={lap.id} className="ft-lap-row" role="listitem">
                    <span className="ft-lap-row__idx">#{lap.index}</span>
                    <span className="ft-lap-row__delta">+{formatTimerClock(lap.deltaSeconds)}</span>
                    <span className="ft-lap-row__total">{formatTimerClock(lap.totalSeconds)}</span>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </div>
    </PanelShell>
  );
};

export default FocusTimerMod;
