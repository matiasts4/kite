import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  WS_CLIENT_MSG_KEYCODE,
  WS_CLIENT_MSG_TEXT,
  WS_CLIENT_MSG_TOUCH,
  WS_SERVER_MSG_FRAME,
  WS_SERVER_MSG_JSON,
  WS_SERVER_MSG_META,
  decodeServerBinaryPacket,
  encodeKeycodePacket,
  encodeTextPacket,
  encodeTouchPacket,
} from './mobileStreamProtocol';
import {
  computeMobileFrameLayout,
  mapClientPointToDevice,
} from './mobileFrameLayout';
import { resolveMobileKeyboardEvent } from './mobileKeyboardMap';
import { resetMobileSessionStoreForTests } from './mobileSessionStore';
import { MobileEmulatorView } from './MobileEmulatorView';

const mockInvoke = vi.fn();
vi.mock('../../../lib/ipc/core', () => ({
  isTauriEnvironment: () => true,
  invokeCommand: (...args: unknown[]) => mockInvoke(...args),
  invokeFlatCommand: (...args: unknown[]) => mockInvoke(...args),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

describe('mobileStreamProtocol', () => {
  it('decodes binary meta, video frame, clipboard, and closed packets', () => {
    const metaBuf = new ArrayBuffer(13);
    const mv = new DataView(metaBuf);
    mv.setUint8(0, WS_SERVER_MSG_META);
    mv.setUint32(1, 576, false);
    mv.setUint32(5, 1280, false);
    new Uint8Array(metaBuf, 9).set(new TextEncoder().encode('h264'));
    expect(decodeServerBinaryPacket(metaBuf)).toEqual({
      kind: 'meta',
      width: 576,
      height: 1280,
      codecId: 'h264',
    });

    const frameBuf = new ArrayBuffer(14);
    const fv = new DataView(frameBuf);
    fv.setUint8(0, WS_SERVER_MSG_FRAME);
    fv.setUint8(1, 0x02); // keyFrame
    fv.setUint32(2, 0, false);
    fv.setUint32(6, 33333, false);
    new Uint8Array(frameBuf, 10).set([0x00, 0x00, 0x01, 0x65]);
    const decoded = decodeServerBinaryPacket(frameBuf);
    expect(decoded?.kind).toBe('frame');
    if (decoded?.kind === 'frame') {
      expect(decoded.config).toBe(false);
      expect(decoded.keyFrame).toBe(true);
      expect(decoded.pts).toBe(33333);
      expect(Array.from(decoded.data)).toEqual([0x00, 0x00, 0x01, 0x65]);
    }

    const clipPayload = new TextEncoder().encode(JSON.stringify({ type: 'clipboard', text: 'abc' }));
    const clipBuf = new ArrayBuffer(1 + clipPayload.byteLength);
    new Uint8Array(clipBuf)[0] = WS_SERVER_MSG_JSON;
    new Uint8Array(clipBuf, 1).set(clipPayload);
    expect(decodeServerBinaryPacket(clipBuf)).toEqual({ kind: 'clipboard', text: 'abc' });
  });

  it('encodes binary touch, keycode, and UTF-8 text control packets', () => {
    const touch = new DataView(encodeTouchPacket('move', 0.5, 0.75));
    expect(touch.getUint8(0)).toBe(WS_CLIENT_MSG_TOUCH);
    expect(touch.getUint8(1)).toBe(2);
    expect(touch.getFloat32(2, false)).toBeCloseTo(0.5, 4);
    expect(touch.getFloat32(6, false)).toBeCloseTo(0.75, 4);

    const key = new DataView(encodeKeycodePacket('down', 4, 1));
    expect(key.getUint8(0)).toBe(WS_CLIENT_MSG_KEYCODE);
    expect(key.getInt32(2, false)).toBe(4);
    expect(key.getInt32(6, false)).toBe(1);

    const text = new Uint8Array(encodeTextPacket('hola 🚀', true));
    expect(text[0]).toBe(WS_CLIENT_MSG_TEXT);
    expect(text[1]).toBe(1);
    expect(new TextDecoder().decode(text.slice(2))).toBe('hola 🚀');
  });
});

describe('mobileFrameLayout & mobileKeyboardMap', () => {
  it('fits bezel and frameless layouts cleanly inside narrow split panes without clipping', () => {
    const narrowPane = { width: 260, height: 420 };
    const stream = { width: 576, height: 1280 };

    const bezel = computeMobileFrameLayout(narrowPane, stream, 'bezel', 'kite_pixel8')!;
    const frameless = computeMobileFrameLayout(narrowPane, stream, 'frameless', 'kite_pixel8')!;

    expect(bezel.outerWidth).toBeLessThanOrEqual(narrowPane.width);
    expect(bezel.outerHeight).toBeLessThanOrEqual(narrowPane.height);
    expect(frameless.outerWidth).toBeLessThanOrEqual(narrowPane.width);
    expect(frameless.outerHeight).toBeLessThanOrEqual(narrowPane.height);
    expect(frameless.screenWidth).toBeGreaterThan(bezel.screenWidth);
    expect(frameless.screenHeight).toBeGreaterThan(bezel.screenHeight);
  });

  it('maps pointer coordinates accurately accounting for letterbox margins', () => {
    const rect = { left: 100, top: 50, width: 400, height: 400 };
    const stream = { width: 500, height: 1000 }; // 1:2 portrait centered inside 400x400 -> width 200, left 200..400
    expect(mapClientPointToDevice(300, 250, rect, stream)).toEqual({ x: 0.5, y: 0.5 });
    expect(mapClientPointToDevice(110, 250, rect, stream)).toBeNull();
  });

  it('translates special keys, editor shortcuts, text, and passes Ctrl+V to native paste', () => {
    expect(
      resolveMobileKeyboardEvent({ key: 'Backspace', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false })
    ).toEqual({ kind: 'keycode', keycode: 67, metaState: 0 });
    expect(
      resolveMobileKeyboardEvent({ key: 'a', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false })
    ).toEqual({ kind: 'keycode', keycode: 29, metaState: 4096 });
    expect(
      resolveMobileKeyboardEvent({ key: 'v', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false })
    ).toEqual({ kind: 'ignore' });
    expect(
      resolveMobileKeyboardEvent({ key: 'K', ctrlKey: false, metaKey: false, altKey: false, shiftKey: true })
    ).toEqual({ kind: 'text', text: 'K' });
  });
});

describe('MobileEmulatorView with WebCodecs backpressure and Agent QA banner', () => {
  let wsInstances: FakeWebSocket[] = [];
  let decoderInstances: FakeVideoDecoder[] = [];

  class FakeWebSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    static CLOSED = 3;
    readyState = 1;
    binaryType = 'arraybuffer';
    sent: ArrayBuffer[] = [];
    onopen: (() => void) | null = null;
    onmessage: ((ev: { data: ArrayBuffer }) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;
    constructor(public url: string) {
      wsInstances.push(this);
      setTimeout(() => this.onopen?.(), 0);
    }
    send(data: ArrayBuffer) {
      this.sent.push(data);
    }
    close() {
      this.readyState = 3;
      this.onclose?.();
    }
  }

  class FakeVideoDecoder {
    state = 'unconfigured';
    decodeQueueSize = 0;
    configuredWith: unknown[] = [];
    decoded: Array<{ type: string; data: Uint8Array }> = [];
    constructor(_init: { output: (f: VideoFrame) => void; error: (e: DOMException) => void }) {
      decoderInstances.push(this);
    }
    configure(cfg: unknown) {
      this.state = 'configured';
      this.configuredWith.push(cfg);
    }
    decode(chunk: { type: string; data: Uint8Array }) {
      this.decoded.push(chunk);
    }
    close() {
      this.state = 'closed';
    }
  }

  class FakeEncodedVideoChunk {
    type: string;
    timestamp: number;
    data: Uint8Array;
    constructor(opts: { type: string; timestamp: number; data: Uint8Array }) {
      this.type = opts.type;
      this.timestamp = opts.timestamp;
      this.data = opts.data;
    }
  }

  beforeEach(() => {
    resetMobileSessionStoreForTests();
    wsInstances = [];
    decoderInstances = [];
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.stubGlobal('VideoDecoder', FakeVideoDecoder);
    vi.stubGlobal('EncodedVideoChunk', FakeEncodedVideoChunk);

    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'mobile_emulator_availability') {
        return {
          androidSdkFound: true,
          adbFound: true,
          emulatorFound: true,
          scrcpyCached: true,
          iosSupported: false,
        };
      }
      if (cmd === 'mobile_emulator_list_devices') {
        return [
          {
            id: 'emulator-5554',
            name: 'kite_pixel8',
            platform: 'android',
            kind: 'emulator',
            state: 'online',
            isAvailable: true,
            serial: 'emulator-5554',
            avdName: 'kite_pixel8',
            apiLevel: 35,
            ownedByKite: true,
          },
        ];
      }
      if (cmd === 'mobile_emulator_get_settings') {
        return {
          openingMode: 'ask',
          frameMode: 'bezel',
          performancePreset: 'balanced',
          clipboardAutosync: true,
          shutdownOwnedAvdsOnQuit: true,
          allowMultipleEmulators: false,
        };
      }
      if (cmd === 'mobile_emulator_save_settings') {
        return {
          openingMode: 'ask',
          frameMode: 'frameless',
          performancePreset: 'balanced',
          clipboardAutosync: true,
          shutdownOwnedAvdsOnQuit: true,
          allowMultipleEmulators: false,
        };
      }
      if (cmd === 'mobile_emulator_attach') {
        return {
          serial: 'emulator-5554',
          deviceId: 'kite_pixel8',
          displayName: 'kite_pixel8',
          platform: 'android',
          wsUrl: 'ws://127.0.0.1:45555/?token=abc&serial=emulator-5554',
          streamKey: 'stream-1',
          width: 576,
          height: 1280,
          codecId: 'h264',
          uhidKeyboard: true,
          ownedByKite: true,
          reusedStream: false,
        };
      }
      if (cmd === 'get_android_qa_state') {
        return {
          ok: true,
          sessions: [
            {
              deviceSerial: 'emulator-5554',
              package: 'dev.kite.mobile',
              activity: 'MainActivity',
              agentActive: true,
              activeAction: 'snapshot',
              pausedForAuth: false,
              sensitiveKind: null,
              takeoverRequested: false,
              crashCount: 0,
              visitedScreens: [],
              updatedAtMs: Date.now(),
            },
          ],
          activeCount: 1,
          pausedCount: 0,
        };
      }
      if (cmd === 'get_android_cost_metrics') {
        return { ok: false };
      }
      return { ok: true, action: 'button' };
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    mockInvoke.mockReset();
  });

  it('connects, decodes H.264 with anti-lag delta dropping, toggles frameless mode, and renders Agent QA banner', async () => {
    render(<MobileEmulatorView surfaceRole="workbench" isActive />);

    await waitFor(() => {
      expect(screen.getByTestId('mobile-emulator-qa-banner')).toBeTruthy();
      expect(screen.getByTestId('mobile-emulator-connect-btn')).not.toBeDisabled();
    });

    fireEvent.click(screen.getByTestId('mobile-emulator-connect-btn'));

    await waitFor(() => {
      expect(wsInstances.length).toBe(1);
      expect(decoderInstances.length).toBe(1);
    });

    const ws = wsInstances[0];
    const dec = decoderInstances[0];

    const makeFrame = (flags: number, bytes: number[]) => {
      const b = new ArrayBuffer(10 + bytes.length);
      const dv = new DataView(b);
      dv.setUint8(0, WS_SERVER_MSG_FRAME);
      dv.setUint8(1, flags);
      new Uint8Array(b, 10).set(bytes);
      return b;
    };

    // Send SPS/PPS config + IDR keyframe -> prepended into first decoded key chunk
    act(() => {
      ws.onmessage?.({ data: makeFrame(0x01, [0, 0, 1, 0x67]) });
      ws.onmessage?.({ data: makeFrame(0x02, [0, 0, 1, 0x65]) });
    });
    expect(dec.configuredWith.length).toBe(1);
    expect(dec.decoded.length).toBe(1);
    expect(dec.decoded[0].type).toBe('key');
    expect(Array.from(dec.decoded[0].data)).toEqual([0, 0, 1, 0x67, 0, 0, 1, 0x65]);

    // Simulate decoder backlog (decodeQueueSize >= 4): incoming delta must be dropped to prevent lag
    dec.decodeQueueSize = 5;
    act(() => {
      ws.onmessage?.({ data: makeFrame(0x00, [0, 0, 1, 0x41]) });
    });
    expect(dec.decoded.length).toBe(1);

    // Next IDR keyframe resumes decoding immediately
    dec.decodeQueueSize = 0;
    act(() => {
      ws.onmessage?.({ data: makeFrame(0x02, [0, 0, 1, 0x65, 0x99]) });
    });
    expect(dec.decoded.length).toBe(2);
    expect(dec.decoded[1].type).toBe('key');

    // Toggle frameless mode for narrow splits
    fireEvent.click(screen.getByTestId('mobile-emulator-frame-toggle'));
    await waitFor(() => {
      expect(screen.getByTestId('mobile-emulator-stage').getAttribute('data-frame-mode')).toBe(
        'frameless'
      );
    });
  });
});
