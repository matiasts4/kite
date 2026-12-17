import { invokeFlatCommand } from './core';

export type AndroidStreamStateDto =
  | 'idle'
  | 'connecting'
  | 'streaming'
  | 'fallback_adb'
  | 'stopped'
  | 'error';

export interface AndroidStreamStatusDto {
  serial: string;
  state: AndroidStreamStateDto;
  transport: 'grpc' | 'adb_screencap_fallback' | 'none' | string;
  fallbackAdbScreencap: boolean;
  grpcEndpoint: string;
  grpcMethod: string;
  targetFps: number;
  width: number;
  height: number;
  framesDelivered: number;
  framesDropped: number;
  lastError?: string | null;
}

export interface StartAndroidStreamParams {
  serial: string;
  grpcPort?: number;
  targetFps?: number;
  width?: number;
  height?: number;
}

export async function startAndroidStream(
  params: StartAndroidStreamParams
): Promise<AndroidStreamStatusDto> {
  return invokeFlatCommand<AndroidStreamStatusDto>('android_stream_start', {
    serial: params.serial,
    ...(params.grpcPort !== undefined ? { grpcPort: params.grpcPort } : {}),
    ...(params.targetFps !== undefined ? { targetFps: params.targetFps } : {}),
    ...(params.width !== undefined ? { width: params.width } : {}),
    ...(params.height !== undefined ? { height: params.height } : {}),
  });
}

export async function stopAndroidStream(serial: string): Promise<AndroidStreamStatusDto> {
  return invokeFlatCommand<AndroidStreamStatusDto>('android_stream_stop', { serial });
}

export async function getAndroidStreamStatus(serial: string): Promise<AndroidStreamStatusDto> {
  return invokeFlatCommand<AndroidStreamStatusDto>('android_stream_status', { serial });
}
