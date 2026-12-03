import type { ContinuationSuggestion } from '../../types';
import { invokeCommand, invokeFlatCommand, isTauriEnvironment } from './core';

export async function recommendContinuationTargets(
  currentProvider: string
): Promise<{ currentProvider: string; suggestions: ContinuationSuggestion[] }> {
  try {
    return await invokeCommand('recommend_continuation_targets', { currentProvider });
  } catch (err) {
    console.warn('[IPC] recommendContinuationTargets failed:', err);
    return { currentProvider, suggestions: [] };
  }
}

export async function getHandoffPreview(
  threadId: string,
  fromProvider: string,
  partialText?: string
): Promise<{ handoffPrompt: string }> {
  try {
    return await invokeCommand('get_handoff_preview', { threadId, fromProvider, partialText });
  } catch (err) {
    console.warn('[IPC] getHandoffPreview failed:', err);
    return { handoffPrompt: '' };
  }
}

export async function continueTurnWithHandoff(
  threadId: string,
  targetProvider: string,
  targetAccountId?: string,
  customHandoffPrompt?: string
): Promise<any> {
  return await invokeCommand('continue_turn_with_handoff', {
    threadId,
    targetProvider,
    targetAccountId,
    customHandoffPrompt,
  });
}

export interface ProxyOperatorHttpRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  bodyBase64?: string;
  timeoutSecs?: number;
  credentialProvider?: string;
}

export interface ProxyOperatorHttpResponse {
  success: boolean;
  status: number;
  body?: string;
  error?: string;
  latencyMs: number;
}

export async function proxyOperatorHttp(
  req: ProxyOperatorHttpRequest
): Promise<ProxyOperatorHttpResponse> {
  return invokeCommand<ProxyOperatorHttpResponse>('proxy_operator_http', req as unknown as Record<string, unknown>);
}

export interface ProxyOperatorHttpBytesRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  bodyBase64?: string;
  timeoutSecs?: number;
  credentialProvider?: string;
}

export interface ProxyOperatorHttpBytesResponse {
  success: boolean;
  status?: number;
  contentType?: string;
  bodyBase64?: string;
  byteLength?: number;
  body?: string;
  error?: string;
  latencyMs: number;
}

export async function proxyOperatorHttpBytes(
  req: ProxyOperatorHttpBytesRequest
): Promise<ProxyOperatorHttpBytesResponse> {
  return invokeCommand<ProxyOperatorHttpBytesResponse>(
    'proxy_operator_http_bytes',
    req as unknown as Record<string, unknown>
  );
}

export async function operatorDuckAudio(
  ratio: number = 0.20,
  hold?: string
): Promise<boolean> {
  if (!isTauriEnvironment()) return false;
  try {
    const args: Record<string, unknown> = hold ? { ratio, hold } : { ratio };
    return await invokeFlatCommand<boolean>('operator_duck_audio', args);
  } catch (err) {
    console.warn('[IPC] operator_duck_audio failed:', err);
    return false;
  }
}

export async function operatorRestoreAudio(hold?: string): Promise<boolean> {
  if (!isTauriEnvironment()) return false;
  try {
    const args: Record<string, unknown> = hold ? { hold } : {};
    return await invokeFlatCommand<boolean>('operator_restore_audio', args);
  } catch (err) {
    console.warn('[IPC] operator_restore_audio failed:', err);
    return false;
  }
}

export async function operatorPlayCueSound(start: boolean): Promise<boolean> {
  if (!isTauriEnvironment()) return false;
  try {
    return await invokeFlatCommand<boolean>('operator_play_cue_sound', { start });
  } catch (err) {
    console.warn('[IPC] operator_play_cue_sound failed:', err);
    return false;
  }
}

export async function operatorOnRecordingStateChange(recording: boolean): Promise<boolean> {
  if (!isTauriEnvironment()) return false;
  try {
    return await invokeFlatCommand<boolean>('operator_on_recording_state_change', { recording });
  } catch (err) {
    console.warn('[IPC] operator_on_recording_state_change failed:', err);
    return false;
  }
}

export interface AudioDuckingStateSnapshot {
  activeHolds: string[];
  effectiveRatio: number | null;
  isDucked: boolean;
  dryRun: boolean;
  enabled: boolean;
  transitionCount: number;
}

export async function operatorGetDuckingState(): Promise<AudioDuckingStateSnapshot | null> {
  if (!isTauriEnvironment()) return null;
  try {
    return await invokeFlatCommand<AudioDuckingStateSnapshot>('operator_get_ducking_state');
  } catch (err) {
    console.warn('[IPC] operator_get_ducking_state failed:', err);
    return null;
  }
}

export async function operatorSetAudioDuckingEnabled(
  enabled: boolean
): Promise<AudioDuckingStateSnapshot | null> {
  if (!isTauriEnvironment()) return null;
  try {
    return await invokeFlatCommand<AudioDuckingStateSnapshot>(
      'operator_set_audio_ducking_enabled',
      { enabled }
    );
  } catch (err) {
    console.warn('[IPC] operator_set_audio_ducking_enabled failed:', err);
    return null;
  }
}
