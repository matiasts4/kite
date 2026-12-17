import { invokeFlatCommand } from './core';

export type CloseBehavior = 'tray' | 'quit' | 'ask';
export type PowerState = 'plugged' | 'battery' | 'saving';

export interface AppLifecycleSettings {
  closeBehavior: CloseBehavior;
  launchDaemonOnLogin: boolean;
  pauseOnBattery: boolean;
  throttleWhenHidden: boolean;
}

export type UpdateAppLifecycleSettingsArgs = Partial<AppLifecycleSettings>;

export interface QuitSummary {
  continuesInDaemonCount: number;
  stopsLocallyCount: number;
  continuesInDaemonLabels: string[];
  stopsLocallyLabels: string[];
  shouldConfirm: boolean;
}

export interface CrashRecoveryReport {
  reportId?: string;
  crashedAtMs?: number;
  detectedAtMs?: number;
  previousPid?: number;
  previousVersion?: string;
  previousStartedAtMs?: number;
  reason?: string;
  crashLogTail: string;
}

export interface LaunchIntent {
  kind: string;
  workspaceId?: string;
  threadId?: string;
  sessionId?: string;
  nodeId?: string;
  payload?: Record<string, unknown>;
}

export async function appLifecycleGetSettings(): Promise<AppLifecycleSettings> {
  return invokeFlatCommand<AppLifecycleSettings>('app_lifecycle_get_settings');
}

export async function appLifecycleUpdateSettings(
  args: UpdateAppLifecycleSettingsArgs
): Promise<AppLifecycleSettings> {
  return invokeFlatCommand<AppLifecycleSettings>(
    'app_lifecycle_update_settings',
    args as Record<string, unknown>
  );
}

export async function appLifecycleQuitSummary(): Promise<QuitSummary> {
  return invokeFlatCommand<QuitSummary>('app_lifecycle_quit_summary');
}

export async function appLifecycleHideToTray(): Promise<void> {
  return invokeFlatCommand<void>('app_lifecycle_hide_to_tray');
}

export async function appLifecycleRequestQuit(
  args: { force?: boolean } = {}
): Promise<QuitSummary> {
  return invokeFlatCommand<QuitSummary>(
    'app_lifecycle_request_quit',
    args as Record<string, unknown>
  );
}

export async function appLifecyclePowerState(): Promise<{ powerState: PowerState }> {
  return invokeFlatCommand<{ powerState: PowerState }>('app_lifecycle_power_state');
}

export async function appLifecycleCrashReportGet(): Promise<CrashRecoveryReport | null> {
  return invokeFlatCommand<CrashRecoveryReport | null>('app_lifecycle_crash_report_get');
}

export async function appLifecycleCrashReportDismiss(): Promise<{ dismissed: boolean }> {
  return invokeFlatCommand<{ dismissed: boolean }>('app_lifecycle_crash_report_dismiss');
}

export async function appLifecycleConsumeLaunchIntent(): Promise<LaunchIntent | null> {
  return invokeFlatCommand<LaunchIntent | null>('app_lifecycle_consume_launch_intent');
}
