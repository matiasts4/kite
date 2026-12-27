/**
 * Binary WebSocket codec matching `src-tauri/src/mobile_emulator/stream_server.rs`.
 * Keeps 60 FPS video and 120 Hz touch packets strictly binary with zero JSON overhead.
 */

export const WS_SERVER_MSG_META = 0x01;
export const WS_SERVER_MSG_FRAME = 0x02;
export const WS_SERVER_MSG_JSON = 0x03;

export const WS_CLIENT_MSG_TOUCH = 0x10;
export const WS_CLIENT_MSG_KEYCODE = 0x11;
export const WS_CLIENT_MSG_UHID_KEY = 0x12;
export const WS_CLIENT_MSG_TEXT = 0x13;

export type MobileTouchAction = 'down' | 'up' | 'move';
export type MobileKeyAction = 'down' | 'up';

export type DecodedServerPacket =
  | { kind: 'meta'; width: number; height: number; codecId: string }
  | { kind: 'frame'; config: boolean; keyFrame: boolean; pts: number; data: Uint8Array }
  | { kind: 'clipboard'; text: string }
  | { kind: 'closed'; reason: string };

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

export function decodeServerBinaryPacket(buffer: ArrayBuffer): DecodedServerPacket | null {
  if (buffer.byteLength < 1) return null;
  const view = new DataView(buffer);
  const type = view.getUint8(0);

  if (type === WS_SERVER_MSG_META) {
    if (buffer.byteLength < 9) return null;
    const width = view.getUint32(1, false);
    const height = view.getUint32(5, false);
    const codecId = textDecoder.decode(new Uint8Array(buffer, 9));
    return { kind: 'meta', width, height, codecId };
  }

  if (type === WS_SERVER_MSG_FRAME) {
    if (buffer.byteLength < 10) return null;
    const flags = view.getUint8(1);
    const ptsHi = view.getUint32(2, false);
    const ptsLo = view.getUint32(6, false);
    const pts = ptsHi * 4294967296 + ptsLo;
    const data = new Uint8Array(buffer, 10);
    return {
      kind: 'frame',
      config: (flags & 0x01) !== 0,
      keyFrame: (flags & 0x02) !== 0,
      pts,
      data,
    };
  }

  if (type === WS_SERVER_MSG_JSON) {
    try {
      const parsed = JSON.parse(textDecoder.decode(new Uint8Array(buffer, 1))) as {
        type?: string;
        text?: string;
        reason?: string;
      };
      if (parsed.type === 'clipboard' && typeof parsed.text === 'string') {
        return { kind: 'clipboard', text: parsed.text };
      }
      if (parsed.type === 'closed') {
        return { kind: 'closed', reason: parsed.reason || 'Stream closed' };
      }
    } catch {
      return null;
    }
  }

  return null;
}

export function encodeTouchPacket(
  action: MobileTouchAction,
  normX: number,
  normY: number
): ArrayBuffer {
  const buf = new ArrayBuffer(10);
  const view = new DataView(buf);
  view.setUint8(0, WS_CLIENT_MSG_TOUCH);
  view.setUint8(1, action === 'down' ? 0 : action === 'up' ? 1 : 2);
  view.setFloat32(2, Math.max(0, Math.min(1, normX)), false);
  view.setFloat32(6, Math.max(0, Math.min(1, normY)), false);
  return buf;
}

export function encodeKeycodePacket(
  action: MobileKeyAction,
  keycode: number,
  metaState = 0
): ArrayBuffer {
  const buf = new ArrayBuffer(10);
  const view = new DataView(buf);
  view.setUint8(0, WS_CLIENT_MSG_KEYCODE);
  view.setUint8(1, action === 'down' ? 0 : 1);
  view.setInt32(2, keycode, false);
  view.setInt32(6, metaState, false);
  return buf;
}

export function encodeUhidKeyPacket(usage: number, shift: boolean): ArrayBuffer {
  const buf = new ArrayBuffer(3);
  const view = new DataView(buf);
  view.setUint8(0, WS_CLIENT_MSG_UHID_KEY);
  view.setUint8(1, shift ? 1 : 0);
  view.setUint8(2, usage & 0xff);
  return buf;
}

export function encodeTextPacket(text: string, forcePaste: boolean): ArrayBuffer {
  const encoded = textEncoder.encode(text);
  const buf = new ArrayBuffer(2 + encoded.byteLength);
  const bytes = new Uint8Array(buf);
  bytes[0] = WS_CLIENT_MSG_TEXT;
  bytes[1] = forcePaste ? 1 : 0;
  bytes.set(encoded, 2);
  return buf;
}
