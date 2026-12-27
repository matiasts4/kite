/**
 * Translates DOM keyboard events into Android keycodes, USB HID keyboard usages, or UTF-8 text.
 */

const ANDROID_KEYCODE_MAP: Record<string, number> = {
  Backspace: 67,
  Delete: 112,
  Enter: 66,
  Tab: 61,
  Escape: 111,
  ArrowUp: 19,
  ArrowDown: 20,
  ArrowLeft: 21,
  ArrowRight: 22,
  Home: 122,
  End: 123,
  PageUp: 92,
  PageDown: 93,
};

const ANDROID_META_SHIFT = 1;
const ANDROID_META_ALT = 2;
const ANDROID_META_CTRL = 4096;

const ASCII_LETTER_KEYCODE_A = 29;

export type ResolvedMobileKeyCommand =
  | { kind: 'keycode'; keycode: number; metaState: number }
  | { kind: 'text'; text: string }
  | { kind: 'ignore' };

export function resolveMobileKeyboardEvent(event: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): ResolvedMobileKeyCommand {
  const { key, ctrlKey, metaKey, altKey, shiftKey } = event;
  const primaryMod = ctrlKey || metaKey;

  // Let Ctrl/Cmd+V reach the native `onPaste` handler for rich UTF-8 clipboard injection.
  if (primaryMod && key.toLowerCase() === 'v') {
    return { kind: 'ignore' };
  }

  let metaState = 0;
  if (shiftKey) metaState |= ANDROID_META_SHIFT;
  if (altKey) metaState |= ANDROID_META_ALT;
  if (primaryMod) metaState |= ANDROID_META_CTRL;

  // Common editor shortcuts (Ctrl/Cmd + A / C / X / Z) forwarded as Android keycodes.
  if (primaryMod && key.length === 1) {
    const lower = key.toLowerCase();
    if (lower >= 'a' && lower <= 'z') {
      const keycode = ASCII_LETTER_KEYCODE_A + (lower.charCodeAt(0) - 'a'.charCodeAt(0));
      return { kind: 'keycode', keycode, metaState };
    }
    return { kind: 'ignore' };
  }

  const mapped = ANDROID_KEYCODE_MAP[key];
  if (mapped !== undefined) {
    return { kind: 'keycode', keycode: mapped, metaState };
  }

  if (key.length === 1 && !altKey) {
    return { kind: 'text', text: key };
  }

  return { kind: 'ignore' };
}
