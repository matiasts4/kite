/**
 * Zero-lag binary WebSocket + WebCodecs H.264 `<canvas>` streaming hook.
 *
 * Anti-lag architecture:
 * - Direct binary WebSocket (`ws.binaryType = 'arraybuffer'`), zero JSON/base64 per video frame.
 * - WebCodecs `VideoDecoder` with `optimizeForLatency: true` + HW-preferred fallback to SW.
 * - Active `decodeQueueSize` backpressure: drops trailing deltas and snaps to next keyframe
 *   instead of letting decoder backlog accumulate lag.
 * - `desynchronized: true, alpha: false` 2D canvas context for minimal compositor latency.
 * - Automatic stream parking when tab is inactive or window is hidden (keeps backend scrcpy warm).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  decodeServerBinaryPacket,
  encodeKeycodePacket,
  encodeTextPacket,
  encodeTouchPacket,
  encodeUhidKeyPacket,
  type MobileKeyAction,
  type MobileTouchAction,
} from './mobileStreamProtocol';
import type { MobileSize } from './mobileFrameLayout';

const H264_CODEC_CANDIDATES = ['avc1.42E028', 'avc1.4D4028', 'avc1.640028', 'avc1.640032'] as const;
const MAX_DECODE_QUEUE_BEFORE_DROP = 4;
const FIRST_FRAME_TIMEOUT_MS = 12_000;
const HW_FALLBACK_AFTER_MS = 1_800;

/** Extracts exact `avc1.PPCCLL` codec string from an Annex-B H.264 SPS NAL unit (type 7). */
export function extractAvcCodecFromAnnexB(data: Uint8Array): string | null {
  for (let i = 0; i + 6 < data.length; i += 1) {
    let startLen = 0;
    if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1) {
      startLen = 3;
    } else if (
      data[i] === 0 &&
      data[i + 1] === 0 &&
      data[i + 2] === 0 &&
      data[i + 3] === 1
    ) {
      startLen = 4;
    }
    if (startLen === 0) continue;
    const nalIdx = i + startLen;
    if (nalIdx + 3 >= data.length) break;
    const nalType = data[nalIdx] & 0x1f;
    if (nalType === 7) {
      const hex = (v: number) => v.toString(16).toUpperCase().padStart(2, '0');
      return `avc1.${hex(data[nalIdx + 1])}${hex(data[nalIdx + 2])}${hex(data[nalIdx + 3])}`;
    }
    i = nalIdx;
  }
  return null;
}

export interface MobileStreamStats {
  connected: boolean;
  fps: number;
  framesDecoded: number;
  droppedFrames: number;
  width: number;
  height: number;
}

export interface UseMobileVideoStreamResult {
  canvasRef: React.RefObject<HTMLCanvasElement>;
  streamSize: MobileSize | null;
  connected: boolean;
  error: string | null;
  stats: MobileStreamStats;
  sendTouch: (action: MobileTouchAction, normX: number, normY: number) => boolean;
  sendKeycode: (action: MobileKeyAction, keycode: number, metaState?: number) => boolean;
  sendUhidKey: (usage: number, shift: boolean) => boolean;
  sendText: (text: string, forcePaste?: boolean) => boolean;
}

export function hasWebCodecsSupport(): boolean {
  return (
    typeof globalThis !== 'undefined' &&
    'VideoDecoder' in globalThis &&
    'EncodedVideoChunk' in globalThis
  );
}

function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState<boolean>(() =>
    typeof document === 'undefined' ? true : document.visibilityState !== 'hidden'
  );
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const onVis = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);
  return visible;
}

type DecoderAccelMode = 'prefer-hardware' | 'no-preference' | 'prefer-software';

interface SelectedDecoderConfig {
  codec: string;
  hardwareAcceleration: DecoderAccelMode;
}

function buildCodecCandidates(spsCodec: string | null): string[] {
  const out: string[] = [];
  if (spsCodec) out.push(spsCodec);
  for (const c of H264_CODEC_CANDIDATES) {
    if (!out.includes(c)) out.push(c);
  }
  return out;
}

async function resolveSupportedDecoderConfig(
  spsCodec: string | null,
  accels: readonly DecoderAccelMode[]
): Promise<SelectedDecoderConfig | null> {
  const codecs = buildCodecCandidates(spsCodec);
  const DecoderCtor = globalThis.VideoDecoder;
  if (typeof DecoderCtor?.isConfigSupported === 'function') {
    for (const hardwareAcceleration of accels) {
      for (const codec of codecs) {
        try {
          const res = await DecoderCtor.isConfigSupported({
            codec,
            optimizeForLatency: true,
            hardwareAcceleration,
          });
          if (res?.supported) {
            return { codec, hardwareAcceleration };
          }
        } catch {
          // Probe next candidate.
        }
      }
    }
  }
  return {
    codec: codecs[0] ?? 'avc1.42E028',
    hardwareAcceleration: accels[0] ?? 'no-preference',
  };
}

function configureDecoderSync(
  decoder: VideoDecoder,
  spsCodec: string | null,
  accels: readonly DecoderAccelMode[]
): SelectedDecoderConfig | null {
  for (const hardwareAcceleration of accels) {
    for (const codec of buildCodecCandidates(spsCodec)) {
      try {
        decoder.configure({
          codec,
          optimizeForLatency: true,
          hardwareAcceleration,
        });
        return { codec, hardwareAcceleration };
      } catch {
        // Try next codec / acceleration mode.
      }
    }
  }
  return null;
}

export function useMobileVideoStream(params: {
  wsUrl: string | null;
  streamKey: string | null;
  enabled: boolean;
  initialSize?: MobileSize | null;
  onStreamClosed?: (reason: string) => void;
  onDeviceClipboard?: (text: string) => void;
}): UseMobileVideoStreamResult {
  const { wsUrl, streamKey, enabled, initialSize, onStreamClosed, onDeviceClipboard } = params;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const onClosedRef = useRef(onStreamClosed);
  onClosedRef.current = onStreamClosed;
  const onClipboardRef = useRef(onDeviceClipboard);
  onClipboardRef.current = onDeviceClipboard;

  const docVisible = useDocumentVisible();
  const active = Boolean(enabled && docVisible && wsUrl);

  const [streamSize, setStreamSize] = useState<MobileSize | null>(initialSize ?? null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<MobileStreamStats>({
    connected: false,
    fps: 0,
    framesDecoded: 0,
    droppedFrames: 0,
    width: initialSize?.width ?? 0,
    height: initialSize?.height ?? 0,
  });

  useEffect(() => {
    if (initialSize && initialSize.width > 0 && initialSize.height > 0) {
      setStreamSize((prev) =>
        prev?.width === initialSize.width && prev?.height === initialSize.height
          ? prev
          : initialSize
      );
    }
  }, [initialSize?.width, initialSize?.height]);

  useEffect(() => {
    if (!active || !wsUrl) {
      setConnected(false);
      return undefined;
    }
    if (!hasWebCodecsSupport()) {
      setError('This WebView runtime does not support WebCodecs H.264 decoding.');
      return undefined;
    }

    let disposed = false;
    let configured = false;
    let configuring = false;
    let waitingForKeyFrame = true;
    let configBytes: Uint8Array | null = null;
    let latestConfigBytes: Uint8Array | null = null;
    let latestKeyFrameBytes: Uint8Array | null = null;
    let spsCodec: string | null = null;
    let activeConfig: SelectedDecoderConfig | null = null;
    let swFallbackAttempted = false;
    let pendingPackets: Array<{ keyFrame: boolean; data: Uint8Array }> = [];
    let timestamp = 0;
    let framesInWindow = 0;
    let totalFramesDecoded = 0;
    let droppedFrames = 0;
    let reportedW = initialSize?.width ?? 0;
    let reportedH = initialSize?.height ?? 0;
    let wsOpened = false;
    let metaCount = 0;
    let configCount = 0;
    let keyFrameCount = 0;
    let deltaFrameCount = 0;
    setError(null);

    const canvas = canvasRef.current;
    const ctx =
      canvas?.getContext('2d', { alpha: false, desynchronized: true }) ??
      canvas?.getContext('2d') ??
      null;

    const reportSize = (width: number, height: number) => {
      if (width <= 0 || height <= 0) return;
      if (reportedW === width && reportedH === height) return;
      reportedW = width;
      reportedH = height;
      setStreamSize({ width, height });
    };

    const DecoderCtor = globalThis.VideoDecoder;
    const ChunkCtor = globalThis.EncodedVideoChunk;

    let swFallbackTimer: ReturnType<typeof setTimeout> | null = null;
    const clearSwFallbackTimer = () => {
      if (swFallbackTimer) {
        clearTimeout(swFallbackTimer);
        swFallbackTimer = null;
      }
    };

    let firstFrameTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      if (!disposed) {
        const diag = `wsOpen=${wsOpened}, meta=${metaCount}(${reportedW}x${reportedH}), cfg=${configCount}, key=${keyFrameCount}, delta=${deltaFrameCount}, codec=${activeConfig?.codec ?? spsCodec ?? 'none'}/${activeConfig?.hardwareAcceleration ?? 'none'}, decState=${decoder.state}, q=${decoder.decodeQueueSize}`;
        setError(`Timed out waiting for first H.264 video frame (${diag}).`);
      }
    }, FIRST_FRAME_TIMEOUT_MS);

    const clearFirstFrameTimer = () => {
      if (firstFrameTimer) {
        clearTimeout(firstFrameTimer);
        firstFrameTimer = null;
      }
    };

    const fpsTimer = setInterval(() => {
      if (disposed) return;
      setStats({
        connected: wsRef.current?.readyState === WebSocket.OPEN,
        fps: framesInWindow,
        framesDecoded: totalFramesDecoded,
        droppedFrames,
        width: reportedW,
        height: reportedH,
      });
      framesInWindow = 0;
    }, 1000);

    const createDecoder = (): VideoDecoder =>
      new DecoderCtor({
        output: (frame: VideoFrame) => {
          if (!disposed && ctx && canvas) {
            clearFirstFrameTimer();
            clearSwFallbackTimer();
            if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
              canvas.width = frame.displayWidth;
              canvas.height = frame.displayHeight;
            }
            reportSize(frame.displayWidth, frame.displayHeight);
            ctx.drawImage(frame, 0, 0);
            framesInWindow += 1;
            totalFramesDecoded += 1;
            if (totalFramesDecoded <= 2) {
              setStats({
                connected: wsRef.current?.readyState === WebSocket.OPEN,
                fps: framesInWindow,
                framesDecoded: totalFramesDecoded,
                droppedFrames,
                width: frame.displayWidth,
                height: frame.displayHeight,
              });
            }
          }
          frame.close();
        },
        error: (err: DOMException) => {
          if (disposed) return;
          if (!swFallbackAttempted && latestConfigBytes) {
            void switchToSoftwareDecoder();
            return;
          }
          setError(err.message || 'H.264 VideoDecoder error.');
        },
      });

    let decoder = createDecoder();

    const feedVideoPacket = (keyFrame: boolean, data: Uint8Array) => {
      if (disposed || !configured || decoder.state === 'closed') {
        return;
      }
      if (keyFrame) {
        latestKeyFrameBytes = data;
      }

      // Anti-lag queue discipline: if decoding falls behind, drop non-keyframe deltas
      // and wait for the next IDR so live latency stays bounded under ~60ms.
      if (decoder.decodeQueueSize >= MAX_DECODE_QUEUE_BEFORE_DROP && !keyFrame) {
        droppedFrames += 1;
        waitingForKeyFrame = true;
        return;
      }
      if (waitingForKeyFrame) {
        if (!keyFrame) {
          droppedFrames += 1;
          return;
        }
        waitingForKeyFrame = false;
      }

      let chunkData = data;
      if (keyFrame && configBytes) {
        const merged = new Uint8Array(configBytes.byteLength + data.byteLength);
        merged.set(configBytes, 0);
        merged.set(data, configBytes.byteLength);
        chunkData = merged;
        configBytes = null;
      }

      try {
        timestamp += 16_667;
        decoder.decode(
          new ChunkCtor({
            type: keyFrame ? 'key' : 'delta',
            timestamp,
            data: chunkData,
          })
        );
        // If HW decoder buffers the initial keyframe without emitting a frame, fall back to SW.
        if (
          keyFrame &&
          totalFramesDecoded === 0 &&
          !swFallbackAttempted &&
          !swFallbackTimer &&
          activeConfig?.hardwareAcceleration !== 'prefer-software'
        ) {
          swFallbackTimer = setTimeout(() => {
            swFallbackTimer = null;
            if (!disposed && totalFramesDecoded === 0 && !swFallbackAttempted) {
              void switchToSoftwareDecoder();
            }
          }, HW_FALLBACK_AFTER_MS);
        }
      } catch (err) {
        // Recover from corrupted delta by waiting for next keyframe instead of hard crashing.
        droppedFrames += 1;
        waitingForKeyFrame = true;
        if (keyFrame) {
          if (!swFallbackAttempted && latestConfigBytes) {
            void switchToSoftwareDecoder();
          } else {
            setError(err instanceof Error ? err.message : 'Failed decoding video keyframe.');
          }
        }
      }
    };

    const switchToSoftwareDecoder = async () => {
      if (disposed || swFallbackAttempted) return;
      swFallbackAttempted = true;
      clearSwFallbackTimer();
      try {
        if (decoder.state !== 'closed') {
          decoder.close();
        }
      } catch {
        // Ignore close error before SW recreate.
      }
      decoder = createDecoder();
      configured = false;
      waitingForKeyFrame = true;
      const picked = await resolveSupportedDecoderConfig(spsCodec, [
        'prefer-software',
        'no-preference',
      ]);
      if (disposed || !picked) return;
      try {
        decoder.configure({
          codec: picked.codec,
          optimizeForLatency: true,
          hardwareAcceleration: picked.hardwareAcceleration,
        });
        activeConfig = picked;
        configured = true;
        if (latestConfigBytes && latestKeyFrameBytes) {
          configBytes = new Uint8Array(latestConfigBytes);
          feedVideoPacket(true, latestKeyFrameBytes);
        }
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to configure software H.264 WebCodecs decoder.'
        );
      }
    };

    const ensureConfiguredAndDrain = () => {
      if (configured || configuring) return;
      // Fast synchronous path when `isConfigSupported` is absent (e.g. unit-test mocks).
      if (typeof DecoderCtor?.isConfigSupported !== 'function') {
        const picked = configureDecoderSync(decoder, spsCodec, [
          'prefer-hardware',
          'no-preference',
          'prefer-software',
        ]);
        if (!picked) {
          setError('Unable to configure H.264 WebCodecs decoder on this host.');
          return;
        }
        activeConfig = picked;
        configured = true;
        const queued = pendingPackets;
        pendingPackets = [];
        for (const item of queued) {
          feedVideoPacket(item.keyFrame, item.data);
        }
        return;
      }

      configuring = true;
      void resolveSupportedDecoderConfig(spsCodec, [
        'prefer-hardware',
        'no-preference',
        'prefer-software',
      ]).then((picked) => {
        configuring = false;
        if (disposed || decoder.state === 'closed') return;
        if (!picked) {
          setError('Unable to configure H.264 WebCodecs decoder on this host.');
          return;
        }
        try {
          decoder.configure({
            codec: picked.codec,
            optimizeForLatency: true,
            hardwareAcceleration: picked.hardwareAcceleration,
          });
          activeConfig = picked;
          configured = true;
        } catch {
          const fallback = configureDecoderSync(decoder, spsCodec, [
            'no-preference',
            'prefer-software',
          ]);
          if (!fallback) {
            setError('Unable to configure H.264 WebCodecs decoder on this host.');
            return;
          }
          activeConfig = fallback;
          configured = true;
        }
        const queued = pendingPackets;
        pendingPackets = [];
        for (const item of queued) {
          feedVideoPacket(item.keyFrame, item.data);
        }
      });
    };

    const ws = new WebSocket(wsUrl);
    ws.binaryType = 'arraybuffer';
    wsRef.current = ws;

    ws.onopen = () => {
      if (!disposed) {
        wsOpened = true;
        setConnected(true);
        setError(null);
      }
    };

    ws.onerror = () => {
      if (!disposed) {
        setConnected(false);
        setError('Lost connection to mobile emulator video socket.');
      }
    };

    ws.onclose = () => {
      if (!disposed) {
        setConnected(false);
      }
    };

    ws.onmessage = (event: MessageEvent) => {
      if (disposed || !(event.data instanceof ArrayBuffer)) {
        return;
      }
      const pkt = decodeServerBinaryPacket(event.data);
      if (!pkt) return;

      if (pkt.kind === 'meta') {
        metaCount += 1;
        reportSize(pkt.width, pkt.height);
        return;
      }
      if (pkt.kind === 'clipboard') {
        onClipboardRef.current?.(pkt.text);
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(pkt.text).catch(() => {});
        }
        return;
      }
      if (pkt.kind === 'closed') {
        clearFirstFrameTimer();
        clearSwFallbackTimer();
        setConnected(false);
        onClosedRef.current?.(pkt.reason);
        return;
      }

      // Annex-B H.264 frame
      if (pkt.config) {
        configCount += 1;
        const copy = new Uint8Array(pkt.data);
        configBytes = copy;
        latestConfigBytes = copy;
        const parsedCodec = extractAvcCodecFromAnnexB(copy);
        if (parsedCodec) {
          spsCodec = parsedCodec;
        }
        ensureConfiguredAndDrain();
        return;
      }

      if (pkt.keyFrame) {
        keyFrameCount += 1;
      } else {
        deltaFrameCount += 1;
      }

      if (!configured) {
        if (configuring) {
          if (pkt.keyFrame) {
            pendingPackets = [{ keyFrame: true, data: pkt.data }];
          } else if (pendingPackets.length > 0 && pendingPackets.length < 30) {
            pendingPackets.push({ keyFrame: false, data: pkt.data });
          }
        }
        return;
      }

      feedVideoPacket(pkt.keyFrame, pkt.data);
    };

    return () => {
      disposed = true;
      clearFirstFrameTimer();
      clearSwFallbackTimer();
      clearInterval(fpsTimer);
      wsRef.current = null;
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
      if (decoder.state !== 'closed') {
        try {
          decoder.close();
        } catch {
          // Ignore close errors during teardown.
        }
      }
      configBytes = null;
      latestConfigBytes = null;
      latestKeyFrameBytes = null;
      pendingPackets = [];
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      setStats((prev) => ({
        ...prev,
        connected: false,
        fps: 0,
        framesDecoded: 0,
      }));
    };
  }, [active, wsUrl, streamKey]);

  const sendBinary = useCallback((buf: ArrayBuffer): boolean => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    ws.send(buf);
    return true;
  }, []);

  const sendTouch = useCallback(
    (action: MobileTouchAction, normX: number, normY: number): boolean =>
      sendBinary(encodeTouchPacket(action, normX, normY)),
    [sendBinary]
  );

  const sendKeycode = useCallback(
    (action: MobileKeyAction, keycode: number, metaState = 0): boolean =>
      sendBinary(encodeKeycodePacket(action, keycode, metaState)),
    [sendBinary]
  );

  const sendUhidKey = useCallback(
    (usage: number, shift: boolean): boolean =>
      sendBinary(encodeUhidKeyPacket(usage, shift)),
    [sendBinary]
  );

  const sendText = useCallback(
    (text: string, forcePaste = false): boolean =>
      sendBinary(encodeTextPacket(text, forcePaste)),
    [sendBinary]
  );

  return {
    canvasRef,
    streamSize,
    connected,
    error,
    stats,
    sendTouch,
    sendKeycode,
    sendUhidKey,
    sendText,
  };
}
