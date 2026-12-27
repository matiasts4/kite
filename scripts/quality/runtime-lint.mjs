/**
 * Runtime fluidity & IPC threading lint helpers for verify-design.mjs.
 * Extracted into a dedicated module to keep verify-design.mjs within its baseline line budget.
 */

const TAURI_COMMAND_ATTR_RE = /^\s*#\[tauri::command(?:\([^)]*\))?\]/;
const RUST_FN_DECL_RE = /\b(?:pub(?:\([^)]*\))?\s+)?(async\s+)?fn\s+([a-zA-Z0-9_]+)/;

/**
 * Finds synchronous `#[tauri::command]` handlers that are not present in `rule.allowlist`.
 */
export function collectNewSyncTauriCommandFindings({
  cleanLines,
  rule,
  normalized,
  checkEscape,
  findings,
}) {
  const allowlist = new Set(Array.isArray(rule.allowlist) ? rule.allowlist : []);

  for (let i = 0; i < cleanLines.length; i += 1) {
    if (!TAURI_COMMAND_ATTR_RE.test(cleanLines[i])) continue;

    let j = i + 1;
    while (j < cleanLines.length) {
      const trimmed = cleanLines[j].trim();
      if (trimmed === '' || trimmed.startsWith('#[')) {
        j += 1;
        continue;
      }
      break;
    }
    if (j >= cleanLines.length) continue;

    const match = RUST_FN_DECL_RE.exec(cleanLines[j]);
    if (!match) continue;
    const isAsync = Boolean(match[1]);
    const cmdName = match[2];
    if (isAsync || allowlist.has(cmdName)) continue;
    if (checkEscape(i, rule.id) || checkEscape(j, rule.id)) continue;

    findings.push({
      ruleId: rule.id,
      severity: rule.severity || 'error',
      file: normalized,
      line: j + 1,
      message: `${rule.message} Found sync command '${cmdName}'.`,
      fixHint: rule.fixHint,
    });
  }
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text[i] === '\n') line += 1;
  }
  return line;
}

function extractBalancedCallArgs(text, openParenIdx) {
  let idx = openParenIdx + 1;
  let depth = 1;
  let quote = null;

  while (idx < text.length && depth > 0) {
    const ch = text[idx];
    if (quote) {
      if (ch === '\\' && idx + 1 < text.length) {
        idx += 2;
        continue;
      }
      if (ch === quote || (ch === '\n' && quote !== '`')) {
        quote = null;
      }
      idx += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
    } else if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
    }
    idx += 1;
  }

  return text.slice(openParenIdx + 1, Math.max(openParenIdx + 1, idx - 1));
}

/**
 * Flags any `MutationObserver.observe(...)` targeting `.workspace-shell` with `subtree: true`.
 */
export function collectWorkspaceShellSubtreeObserverFindings({
  cleanLines,
  rule,
  normalized,
  checkEscape,
  findings,
}) {
  const cleanText = cleanLines.join('\n');
  if (!cleanText.includes('MutationObserver') || !cleanText.includes('.workspace-shell')) {
    return;
  }

  // Track variable names assigned from querySelector('.workspace-shell') / ':scope > .workspace-shell'
  const shellVars = new Set();
  const varAssignRe =
    /\b(?:const|let|var)\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*=[^;]*\.workspace-shell\b/g;
  let vm;
  while ((vm = varAssignRe.exec(cleanText)) !== null) {
    shellVars.add(vm[1]);
  }

  const observeRe = /\.observe\s*\(/g;
  let om;
  while ((om = observeRe.exec(cleanText)) !== null) {
    const openParenIdx = om.index + om[0].length - 1;
    const argsText = extractBalancedCallArgs(cleanText, openParenIdx);
    if (!/\bsubtree\s*:\s*true\b/.test(argsText)) continue;

    const firstArg = argsText.split(',')[0]?.trim() || '';
    const targetsShellDirectly = /\.workspace-shell\b/.test(firstArg);
    const targetsShellVar = Array.from(shellVars).some((name) =>
      new RegExp(`\\b${name}\\b`).test(firstArg),
    );
    if (!targetsShellDirectly && !targetsShellVar) continue;

    const lineNum = lineNumberAt(cleanText, om.index);
    if (checkEscape(lineNum - 1, rule.id)) continue;

    findings.push({
      ruleId: rule.id,
      severity: rule.severity || 'error',
      file: normalized,
      line: lineNum,
      message: rule.message,
      fixHint: rule.fixHint,
    });
  }
}
