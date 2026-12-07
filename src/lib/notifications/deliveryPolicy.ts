import type { NotificationRecord } from '../../types';
import { resolveNotificationModule } from './presentation';

export interface ActiveNotificationContext {
  workMode: 'agent' | 'code' | 'chat';
  threadSurface?: 'thread' | 'agent';
  selectedAgentId?: string | null;
  selectedAgentThreadId?: string | null;
  selectedThreadId?: string | null;
  openThreadIds?: readonly string[];
  selectedWorkspaceId?: string | null;
  activeTerminalSessionId?: string | null;
  visibleTerminalSessionIds?: readonly string[];
  settingsOpen?: boolean;
  routinesOpen?: boolean;
  isWindowFocused: boolean;
  isWindowHidden?: boolean;
}

export interface NotificationDeliveryPreferences {
  osNotificationsEnabled?: boolean;
  finishSoundEnabled?: boolean;
  inputRequestsEnabled?: boolean;
}

export type NotificationAudioCue = 'completion_success' | 'completion_error' | 'approval' | null;

export interface NotificationDeliveryPlan {
  playSound: NotificationAudioCue;
  showInAppToast: boolean;
  showOsNotification: boolean;
  osToastSilent: boolean;
}

const QUIET_PLAN: NotificationDeliveryPlan = {
  playSound: null,
  showInAppToast: false,
  showOsNotification: false,
  osToastSilent: true,
};

function computeModuleDeliveryPlan(
  cue: Exclude<NotificationAudioCue, null>,
  opts: {
    isWindowFocused: boolean;
    isWindowHidden: boolean;
    inSameModule: boolean;
    soundEnabled: boolean;
    osEnabled: boolean;
    toastWhenUnfocused: boolean;
  }
): NotificationDeliveryPlan {
  if (!opts.isWindowFocused) {
    const showOsNotification = opts.osEnabled;
    const deferAudioToOsToast = opts.soundEnabled && opts.isWindowHidden && showOsNotification;
    return {
      playSound: opts.soundEnabled && !deferAudioToOsToast ? cue : null,
      showInAppToast: opts.toastWhenUnfocused,
      showOsNotification,
      osToastSilent: !deferAudioToOsToast,
    };
  }

  return {
    playSound: opts.soundEnabled ? cue : null,
    showInAppToast: !opts.inSameModule,
    showOsNotification: false,
    osToastSilent: true,
  };
}

function isViewingNotificationTarget(
  rec: NotificationRecord,
  context: ActiveNotificationContext | null | undefined,
  isWindowFocused: boolean,
): boolean {
  if (!isWindowFocused) return false;
  if (context == null) return true;
  if (context.settingsOpen || context.routinesOpen) return false;

  const targetModule = resolveNotificationModule(rec);
  if (targetModule === null) return true;

  const targetId = rec.target?.id?.trim() || null;

  if (targetModule === 'chat') {
    const onThreadSurface =
      context.workMode === 'chat' && (context.threadSurface ?? 'thread') === 'thread';
    if (!onThreadSurface) return false;
    if (!targetId) return true;
    if (context.selectedThreadId === targetId) return true;
    if (Array.isArray(context.openThreadIds) && context.openThreadIds.includes(targetId)) {
      return true;
    }
    return false;
  }

  if (targetModule === 'agent') {
    const onAgentSurface =
      context.workMode === 'agent' ||
      (context.workMode === 'chat' && context.threadSurface === 'agent');
    if (!onAgentSurface) return false;
    if (!targetId) return true;
    if (context.selectedAgentThreadId === targetId) return true;
    if (
      context.selectedAgentThreadId === undefined &&
      rec.profileId &&
      context.selectedAgentId === rec.profileId
    ) {
      return true;
    }
    return false;
  }

  if (targetModule === 'code') {
    if (
      targetId &&
      Array.isArray(context.visibleTerminalSessionIds) &&
      context.visibleTerminalSessionIds.includes(targetId)
    ) {
      return true;
    }
    if (context.workMode !== 'code') return false;
    if (!targetId) return true;
    return context.activeTerminalSessionId === targetId;
  }

  return false;
}

/**
 * Evaluates which delivery channels (Web Audio cue, in-app toast, native OS toast)
 * should fire for a newly arrived unread notification given the active Kite context.
 */
export function evaluateNotificationDelivery(
  rec: NotificationRecord,
  context: ActiveNotificationContext | null | undefined,
  prefs?: NotificationDeliveryPreferences | null
): NotificationDeliveryPlan {
  const soundEnabled = prefs?.finishSoundEnabled ?? true;
  const osEnabled = Boolean(prefs?.osNotificationsEnabled);
  const inputRequestsEnabled = prefs?.inputRequestsEnabled !== false;

  const isWindowFocused = context
    ? context.isWindowFocused
    : typeof document === 'undefined' || typeof document.hasFocus !== 'function'
      ? true
      : document.hasFocus();
  const isWindowHidden = context
    ? Boolean(context.isWindowHidden)
    : typeof document !== 'undefined' && document.visibilityState === 'hidden';

  const kindName = rec.kind?.kind;

  if (kindName === 'autoSwitchConfirm' || kindName === 'modelQuotaExhausted') {
    return {
      playSound: null,
      showInAppToast: false,
      showOsNotification: !isWindowFocused && osEnabled,
      osToastSilent: !soundEnabled,
    };
  }

  const inSameModule = isViewingNotificationTarget(rec, context, isWindowFocused);

  if (rec.isWaitingForInput === true && kindName === 'needsInput') {
    if (!inputRequestsEnabled) {
      return QUIET_PLAN;
    }
    return computeModuleDeliveryPlan('approval', {
      isWindowFocused,
      isWindowHidden,
      inSameModule,
      soundEnabled,
      osEnabled,
      toastWhenUnfocused: true,
    });
  }

  if (kindName === 'settled') {
    const outcome = rec.kind?.outcome;
    if (outcome !== 'completed' && outcome !== 'failed') {
      return QUIET_PLAN;
    }
    const cue: Exclude<NotificationAudioCue, null> =
      outcome === 'failed' ? 'completion_error' : 'completion_success';
    return computeModuleDeliveryPlan(cue, {
      isWindowFocused,
      isWindowHidden,
      inSameModule,
      soundEnabled,
      osEnabled,
      toastWhenUnfocused: false,
    });
  }

  return QUIET_PLAN;
}
