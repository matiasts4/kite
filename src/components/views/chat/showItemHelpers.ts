import type { ChatItem } from '../../../types';

const STRICT_KITE_SHOW_TOOL_RE = /(?:^|[._:/\-\s·])kite_show$/i;
const STRICT_KITE_SHOW_CMD_RE =
  /^(?:(?:"[^"]*[\\/])?kite(?:\.exe)?"?)\s+(?:show\b|dispatch\s+agent\s+show\b)/i;

function tryParseShowRecord(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return null;
  }
  return null;
}

function unwrapViewOutputRecord(parsed: Record<string, unknown>): Record<string, unknown> | null {
  const view = parsed.view;
  if (view && typeof view === 'object' && !Array.isArray(view)) {
    const viewRec = view as Record<string, unknown>;
    return {
      ...viewRec,
      ...(typeof parsed.closed === 'boolean' && viewRec.closed === undefined
        ? { closed: parsed.closed }
        : {}),
      ...(typeof parsed.surfaceKind === 'string' && viewRec.surfaceKind === undefined
        ? { surfaceKind: parsed.surfaceKind }
        : {}),
    };
  }
  const hasSurfaceShape =
    typeof parsed.pane === 'string' ||
    typeof parsed.id === 'string' ||
    Array.isArray(parsed.blocks) ||
    parsed.surfaceSpec !== undefined ||
    parsed.spec !== undefined;
  return hasSurfaceShape ? parsed : null;
}

function unwrapShowPayloadRecord(item: ChatItem): Record<string, unknown> | null {
  const parsedDetail = tryParseShowRecord(item.detail);
  const fromDetail = parsedDetail
    ? (() => {
        const nestedArgs = parsedDetail.Arguments ?? parsedDetail.arguments;
        return nestedArgs && typeof nestedArgs === 'object' && !Array.isArray(nestedArgs)
          ? (nestedArgs as Record<string, unknown>)
          : parsedDetail;
      })()
    : null;

  const parsedText = tryParseShowRecord(item.text);
  const fromText = parsedText ? unwrapViewOutputRecord(parsedText) : null;

  if (fromDetail && fromText) {
    return {
      ...fromDetail,
      ...fromText,
      ...(typeof fromDetail.action === 'string' && fromText.action === undefined
        ? { action: fromDetail.action }
        : {}),
    };
  }
  return fromText ?? fromDetail;
}

export function isFailedShowCanvasToolItem(item: ChatItem): boolean {
  const status = (item.status ?? '').trim().toLowerCase();
  if (
    status === 'failed' ||
    status === 'error' ||
    status === 'denied' ||
    status === 'canceled' ||
    status === 'cancelled'
  ) {
    return true;
  }
  if (typeof item.exitCode === 'number' && item.exitCode !== 0) {
    return true;
  }
  const textLower = (item.text ?? '').trim().toLowerCase();
  if (
    textLower.startsWith('permission denied:') ||
    textLower.startsWith('at /') ||
    textLower.startsWith('error:') ||
    textLower.includes('unable to correlate multiplexed caller thread')
  ) {
    return true;
  }
  return false;
}

export function isStrictShowCanvasInvocation(item: ChatItem): boolean {
  if (item.kind !== 'tool' && item.kind !== 'command') return false;
  if (item.kind === 'tool') {
    const toolName = (item.toolName ?? '').trim();
    if (toolName) {
      if (STRICT_KITE_SHOW_TOOL_RE.test(toolName)) return true;
      if (toolName.toLowerCase() === 'call_mcp_tool') {
        const outer = tryParseShowRecord(item.detail);
        const innerTool =
          typeof outer?.ToolName === 'string'
            ? outer.ToolName
            : typeof outer?.toolName === 'string'
              ? outer.toolName
              : '';
        if (innerTool.trim()) {
          return STRICT_KITE_SHOW_TOOL_RE.test(innerTool.trim());
        }
        return STRICT_KITE_SHOW_TOOL_RE.test((item.title ?? '').trim());
      }
      return false;
    }
    const title = (item.title ?? '').trim();
    return STRICT_KITE_SHOW_TOOL_RE.test(title);
  }
  const cmd = (item.title ?? item.detail ?? '').trim();
  return STRICT_KITE_SHOW_CMD_RE.test(cmd);
}

function isSpilledShowToolOutput(item: ChatItem): boolean {
  const text = (item.text ?? '').trim();
  if (!text) return false;
  return (
    /^file:\/\//i.test(text) ||
    text.includes('.system_generated/') ||
    text.includes('output.txt') ||
    text.includes('<<ccr:')
  );
}

export function extractShowCanvasPayload(item: ChatItem): Record<string, unknown> | null {
  if (!isStrictShowCanvasInvocation(item)) return null;
  if (isFailedShowCanvasToolItem(item)) return null;

  const payload = unwrapShowPayloadRecord(item);
  if (!payload) {
    return isSpilledShowToolOutput(item) ? { _spilledOutput: true } : null;
  }
  const hasPane =
    (typeof payload.pane === 'string' && payload.pane.trim().length > 0) ||
    (typeof payload.id === 'string' && payload.id.trim().length > 0);
  const hasBlocks = Array.isArray(payload.blocks) && payload.blocks.length > 0;
  const rawAction = typeof payload.action === 'string' ? payload.action.trim().toLowerCase() : '';
  const hasUnifiedAction = rawAction === 'show' || rawAction === 'update' || rawAction === 'close';
  const hasUnifiedKind =
    (typeof payload.kind === 'string' && payload.kind.trim().length > 0) ||
    (typeof payload.surfaceKind === 'string' && payload.surfaceKind.trim().length > 0);
  const hasUnifiedBody =
    payload.spec !== undefined ||
    payload.surfaceSpec !== undefined ||
    payload.patch !== undefined;
  if (!hasPane && !hasBlocks && !hasUnifiedAction && !(hasUnifiedKind && hasUnifiedBody)) {
    return null;
  }
  return payload;
}

export function isShowCanvasToolItem(item: ChatItem): boolean {
  return extractShowCanvasPayload(item) !== null;
}
