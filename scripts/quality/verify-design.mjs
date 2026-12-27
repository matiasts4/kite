import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { matchesAnyGlob, resolveTargetFiles } from './git-diff-files.mjs';
import { stripCommentsPreservingLines } from './verify-ipc.mjs';
import { collectUncheckedSidecarFindings } from './sidecar-lint.mjs'; import { collectNewSyncTauriCommandFindings, collectWorkspaceShellSubtreeObserverFindings } from './runtime-lint.mjs';
import { collectPerfHygieneFindings, isBinaryPublicAsset } from './perf-hygiene-lint.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_CONFIG_PATH = path.join(__dirname, 'gate.config.json');
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function todayIsoUtc() { return new Date().toISOString().slice(0, 10); }

function isValidIsoDate(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '');
  if (!m) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

export function parseEscapeHatch(lines, zeroBasedIdx, marker, nowDate = todayIsoUtc()) {
  if (!marker) return { status: 'none' };
  const candidates = [lines[zeroBasedIdx] || ''];
  if (zeroBasedIdx > 0) candidates.push(lines[zeroBasedIdx - 1] || '');
  const escaped = marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const markerRe = new RegExp(`${escaped}(.*)$`);

  for (const text of candidates) {
    const match = markerRe.exec(text);
    if (!match) continue;
    const rawPayload = match[1]
      .replace(/(?:\*\/\}?|\s*-->).*$/, '')
      .trim();

    let expires = null;
    const expMatch = /\bexpires\s*[:=]\s*([^\s,;)*/]+)/i.exec(rawPayload);
    let reason = rawPayload;
    if (expMatch) {
      const rawDate = expMatch[1].trim();
      reason = rawPayload.replace(expMatch[0], '').replace(/^[\s,;:-]+|[\s,;:-]+$/g, '').trim();
      if (!isValidIsoDate(rawDate)) {
        return { status: 'invalid-expiry', rawDate, reason };
      }
      expires = rawDate;
      if (expires < nowDate) {
        return { status: 'expired', expires, reason };
      }
    }

    const cleanReason = reason.replace(/^[\s,;:-]+|[\s,;:-]+$/g, '').trim();
    if (cleanReason.length < 4 || !/[a-z0-9]{3,}/i.test(cleanReason)) {
      return { status: 'missing-reason', expires };
    }
    return { status: 'valid', reason: cleanReason, expires };
  }

  return { status: 'none' };
}

function resolveEscapeHatch({
  findings,
  escapeHatches,
  lines,
  zeroBasedIdx,
  marker,
  nowDate,
  file,
  ruleId,
}) {
  const parsed = parseEscapeHatch(lines, zeroBasedIdx, marker, nowDate);
  if (parsed.status === 'valid') {
    if (Array.isArray(escapeHatches)) {
      escapeHatches.push({
        file,
        line: zeroBasedIdx + 1,
        ruleId,
        reason: parsed.reason,
        expires: parsed.expires,
      });
    }
    return true;
  }
  if (parsed.status === 'expired') {
    findings.push({
      ruleId: 'expired-design-escape',
      severity: 'error',
      file,
      line: zeroBasedIdx + 1,
      message: `Inline design escape for '${ruleId}' expired on ${parsed.expires}.`,
      fixHint: `Resolve the '${ruleId}' violation or renew with an explicit reason and future expires=YYYY-MM-DD.`,
    });
    return true;
  }
  if (parsed.status === 'invalid-expiry') {
    findings.push({
      ruleId: 'invalid-design-escape',
      severity: 'error',
      file,
      line: zeroBasedIdx + 1,
      message: `Inline design escape for '${ruleId}' has invalid date '${parsed.rawDate}'.`,
      fixHint: `Use ISO format expires=YYYY-MM-DD with a concise reason (e.g. /* ${marker} <reason> expires=2027-06-01 */).`,
    });
    return true;
  }
  return false;
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text[i] === '\n') line += 1;
  }
  return line;
}

function findSilentIpcCatches(rawSource, lines) {
  const findings = [];
  const clean = stripCommentsPreservingLines(rawSource);
  const tryRe = /\btry\s*\{/g;
  let match;

  while ((match = tryRe.exec(clean)) !== null) {
    const tryOpen = match.index + match[0].length - 1;
    let idx = tryOpen + 1;
    let depth = 1;
    while (idx < clean.length && depth > 0) {
      if (clean[idx] === '{') depth += 1;
      else if (clean[idx] === '}') depth -= 1;
      idx += 1;
    }
    const tryBody = clean.slice(tryOpen + 1, idx - 1);
    if (!/\b(?:invokeCommand|invoke|tauriInvoke)\s*(?:<[^>]*>)?\s*\(/.test(tryBody)) {
      continue;
    }

    const rest = clean.slice(idx);
    const catchMatch = rest.match(/^\s*catch(?:\s*\([^)]*\))?\s*\{/);
    if (!catchMatch) continue;

    const catchOpen = idx + catchMatch[0].length - 1;
    let cIdx = catchOpen + 1;
    let cDepth = 1;
    while (cIdx < clean.length && cDepth > 0) {
      if (clean[cIdx] === '{') cDepth += 1;
      else if (clean[cIdx] === '}') cDepth -= 1;
      cIdx += 1;
    }

    const catchBody = clean.slice(catchOpen + 1, cIdx - 1).trim();
    if (catchBody.length === 0) {
      const lineNum = lineNumberAt(clean, idx + catchMatch.index);
      findings.push({
        line: lineNum,
        snippet: (lines[lineNum - 1] || '').trim(),
      });
    }
  }

  return findings;
}

function findStaticInlineStyles(rawSource, forbiddenProps) {
  const findings = [];
  const clean = stripCommentsPreservingLines(rawSource);
  const styleRe = /style=\{\{/g;
  let match;

  while ((match = styleRe.exec(clean)) !== null) {
    let idx = match.index + match[0].length;
    let depth = 2;
    while (idx < clean.length && depth > 0) {
      if (clean[idx] === '{') depth += 1;
      else if (clean[idx] === '}') depth -= 1;
      idx += 1;
    }
    const body = clean.slice(match.index + match[0].length, idx - 2);
    const propGroup = forbiddenProps.join('|');
    const staticPropRe = new RegExp(
      `\\b(${propGroup})\\s*:\\s*(?:['"][^'"]*['"]|\\d+(?:\\.\\d+)?)`,
      'g',
    );
    const matchedProps = [];
    let pm;
    while ((pm = staticPropRe.exec(body)) !== null) {
      // Allow explicit CSS variable strings like `color: 'var(--text-muted)'`
      const fullVal = pm[0];
      if (/['"]\s*var\(--/.test(fullVal)) continue;
      matchedProps.push(pm[1]);
    }

    if (matchedProps.length > 0) {
      const lineNum = lineNumberAt(clean, match.index);
      findings.push({
        line: lineNum,
        snippet: `style={{ ${Array.from(new Set(matchedProps)).join(', ')} }}`,
      });
    }
  }

  return findings;
}

const NON_WINDOWS_CFG_RE = /#\[\s*cfg\s*\([^)]*(?:not\s*\(\s*windows\s*\)|unix|target_os\s*=\s*"(?:macos|linux)")/;
const RUST_GUI_OR_POSIX_BIN_RE = /\bCommand::new\s*\(\s*"(?:explorer|open|xdg-open|ps|kill|sh|bash|osascript|notify-send)"\s*\)/;
const RUST_HIDDEN_FLAG_RE = /(?:creation_flags|CREATE_NO_WINDOW|configure_hidden_window|apply_no_window|core_daemon_creation_flags)/;

function findUnhiddenRustCommands(cleanLines) {
  const findings = [];
  let braceDepth = 0;
  let pendingNonWindows = false;
  let nonWindowsExitDepth = null;

  for (let i = 0; i < cleanLines.length; i += 1) {
    const line = cleanLines[i];
    const trimmed = line.trim();
    const depthAtStart = braceDepth;

    if (NON_WINDOWS_CFG_RE.test(trimmed)) {
      pendingNonWindows = true;
    }

    const inNonWindows = pendingNonWindows || nonWindowsExitDepth !== null;
    if (!inNonWindows && /\bCommand::new\s*\(/.test(line) && !RUST_GUI_OR_POSIX_BIN_RE.test(line)) {
      // Collect bounded context within the current function/block (never bleed past its closing `}`).
      const preLines = [];
      for (let b = i - 1; b >= Math.max(0, i - 4); b -= 1) {
        if (cleanLines[b].includes('}') || /\bfn\s+/.test(cleanLines[b])) {
          if (/\bfn\s+hidden_command\b/.test(cleanLines[b])) {
            preLines.push(cleanLines[b]);
          }
          break;
        }
        preLines.push(cleanLines[b]);
      }

      const forwardLines = [line];
      let scanDepth = depthAtStart;
      const lineCode = line.replace(/"(?:\\.|[^"\\])*"/g, '""');
      for (const ch of lineCode) {
        if (ch === '{') scanDepth += 1;
        else if (ch === '}') scanDepth -= 1;
      }
      if (scanDepth >= depthAtStart) {
        for (let f = i + 1; f < Math.min(cleanLines.length, i + 30); f += 1) {
          const fLine = cleanLines[f];
          forwardLines.push(fLine);
          const fCode = fLine.replace(/"(?:\\.|[^"\\])*"/g, '""');
          for (const ch of fCode) {
            if (ch === '{') scanDepth += 1;
            else if (ch === '}') scanDepth -= 1;
          }
          if (scanDepth < depthAtStart) break;
        }
      }

      const preCtx = preLines.join('\n');
      const scopedCtx = `${preCtx}\n${forwardLines.join('\n')}`;
      const isHelperDef = /\bfn\s+hidden_command\b/.test(preCtx);
      if (!isHelperDef && !RUST_HIDDEN_FLAG_RE.test(scopedCtx)) {
        findings.push({ line: i + 1 });
      }
    }

    // Track brace depth for #[cfg(not(windows))] items/blocks (skip string literals crudely).
    const codeOnly = line.replace(/"(?:\\.|[^"\\])*"/g, '""');
    for (const ch of codeOnly) {
      if (ch === '{') {
        if (pendingNonWindows && nonWindowsExitDepth === null) {
          nonWindowsExitDepth = braceDepth;
          pendingNonWindows = false;
        }
        braceDepth += 1;
      } else if (ch === '}') {
        braceDepth = Math.max(0, braceDepth - 1);
        if (nonWindowsExitDepth !== null && braceDepth <= nonWindowsExitDepth) {
          nonWindowsExitDepth = null;
        }
      } else if (ch === ';' && pendingNonWindows && nonWindowsExitDepth === null) {
        pendingNonWindows = false;
      }
    }
  }

  return findings;
}

function extractBalancedParenCall(text, openParenIdx) {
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

  return text.slice(openParenIdx, idx);
}

function findUnhiddenNodeSpawns(cleanLines) {
  const cleanText = cleanLines.join('\n');
  if (!/\bchild_process\b/.test(cleanText)) {
    return [];
  }

  const findings = [];
  const callRe = /(?<![.\w$])(spawn|spawnSync|execFile|execFileSync|execFileAsync|execSync|exec)\s*\(/g;
  let match;

  while ((match = callRe.exec(cleanText)) !== null) {
    const lineNum = lineNumberAt(cleanText, match.index);
    const lineText = cleanLines[lineNum - 1] || '';
    const beforeMatch = lineText.slice(0, lineText.indexOf(match[1]));
    if (/^\s*(?:import|export)\b/.test(lineText) || /\bfunction\s+$/.test(beforeMatch) || /\b(?:promisify|require)\s*\($/.test(beforeMatch)) {
      continue;
    }

    const openParenIdx = match.index + match[0].length - 1;
    const callExpr = extractBalancedParenCall(cleanText, openParenIdx);
    const hasExplicitFalse = /\bwindowsHide\s*:\s*false\b/.test(callExpr);
    const hasHideTrue = /\bwindowsHide\s*:\s*true\b/.test(callExpr);

    if (hasExplicitFalse || !hasHideTrue) {
      findings.push({
        line: lineNum,
        fnName: match[1],
        explicitFalse: hasExplicitFalse,
      });
    }
  }

  return findings;
}

function splitCssTopLevelCommas(value) {
  const parts = [];
  let start = 0;
  let parenDepth = 0;
  let quote = null;

  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (quote) {
      if (ch === '\\' && i + 1 < value.length) {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === '(') {
      parenDepth += 1;
    } else if (ch === ')' && parenDepth > 0) {
      parenDepth -= 1;
    } else if (ch === ',' && parenDepth === 0) {
      parts.push(value.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(value.slice(start));
  return parts;
}

function stripBalancedParens(text) {
  let out = '';
  let depth = 0;
  let quote = null;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\' && i + 1 < text.length) {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === '(') {
      depth += 1;
      out += ' ';
      continue;
    }
    if (ch === ')') {
      if (depth > 0) depth -= 1;
      out += ' ';
      continue;
    }
    if (depth === 0) out += ch;
  }
  return out;
}

function extractCssDeclarations(bodyText, bodyStartOffset, fullText) {
  const decls = [];
  let start = 0;
  let parenDepth = 0;
  let quote = null;

  const pushSlice = (relStart, relEnd) => {
    const raw = bodyText.slice(relStart, relEnd);
    const leadingWs = raw.search(/\S/);
    if (leadingWs === -1) return;
    const trimmed = raw.slice(leadingWs).trim();
    const m = /^([a-zA-Z0-9_-]+)\s*:\s*([\s\S]+)$/.exec(trimmed);
    if (!m) return;
    decls.push({
      prop: m[1].toLowerCase(),
      value: m[2].trim(),
      line: lineNumberAt(fullText, bodyStartOffset + relStart + leadingWs),
    });
  };

  for (let i = 0; i < bodyText.length; i += 1) {
    const ch = bodyText[i];
    if (quote) {
      if (ch === '\\' && i + 1 < bodyText.length) {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === '(') {
      parenDepth += 1;
    } else if (ch === ')' && parenDepth > 0) {
      parenDepth -= 1;
    } else if (ch === ';' && parenDepth === 0) {
      pushSlice(start, i);
      start = i + 1;
    }
  }
  if (start < bodyText.length) {
    pushSlice(start, bodyText.length);
  }
  return decls;
}

function parseCssBlocks(cleanText) {
  const ruleBlocks = [];
  const keyframeBlocks = [];
  const stack = [];
  let stmtStart = 0;
  let parenDepth = 0;
  let quote = null;

  for (let i = 0; i < cleanText.length; i += 1) {
    const ch = cleanText[i];
    if (quote) {
      if (ch === '\\' && i + 1 < cleanText.length) {
        i += 1;
        continue;
      }
      if (ch === quote || ch === '\n') quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === '(') {
      parenDepth += 1;
      continue;
    }
    if (ch === ')' && parenDepth > 0) {
      parenDepth -= 1;
      continue;
    }
    if (ch === ';' && parenDepth === 0) {
      const top = stack[stack.length - 1];
      if (!top || top.kind === 'at-wrapper') {
        stmtStart = i + 1;
      }
      continue;
    }
    if (ch === '{') {
      const rawHeader = cleanText.slice(stmtStart, i);
      const leadingWs = rawHeader.search(/\S/);
      const header = leadingWs === -1 ? '' : rawHeader.slice(leadingWs).trim();
      const headerIdx = leadingWs === -1 ? stmtStart : stmtStart + leadingWs;
      const headerLine = lineNumberAt(cleanText, headerIdx);
      const parent = stack[stack.length - 1];

      if (parent && parent.kind === 'keyframes') {
        stack.push({ kind: 'stop', openBraceIdx: i, parent });
      } else {
        const kfMatch = /^@(?:-webkit-|-moz-)?keyframes\s+([a-zA-Z0-9_-]+)/i.exec(header);
        if (kfMatch) {
          stack.push({
            kind: 'keyframes',
            name: kfMatch[1],
            headerLine,
            openBraceIdx: i,
            stops: [],
          });
        } else if (header.startsWith('@')) {
          stack.push({ kind: 'at-wrapper', openBraceIdx: i });
        } else {
          stack.push({ kind: 'rule', header, headerLine, openBraceIdx: i });
        }
      }
      stmtStart = i + 1;
      continue;
    }
    if (ch === '}') {
      const block = stack.pop();
      if (block) {
        const bodyStart = block.openBraceIdx + 1;
        const bodyText = cleanText.slice(bodyStart, i);
        if (block.kind === 'stop' && block.parent) {
          block.parent.stops.push({ bodyStart, bodyText });
        } else if (block.kind === 'keyframes') {
          keyframeBlocks.push({
            name: block.name,
            headerLine: block.headerLine,
            stops: block.stops,
          });
        } else if (block.kind === 'rule') {
          ruleBlocks.push({
            header: block.header,
            headerLine: block.headerLine,
            bodyStart,
            bodyText,
          });
        }
      }
      stmtStart = i + 1;
    }
  }

  return { ruleBlocks, keyframeBlocks };
}

function extractInfiniteKeyframeRefs(decls, definedKfNames) {
  const animDecls = decls.filter(
    (d) => d.prop === 'animation' || d.prop === '-webkit-animation',
  );
  const iterCountDecl = decls.find(
    (d) =>
      (d.prop === 'animation-iteration-count' ||
        d.prop === '-webkit-animation-iteration-count') &&
      /\binfinite\b/i.test(d.value),
  );
  const animNameDecl = decls.find(
    (d) =>
      (d.prop === 'animation-name' || d.prop === '-webkit-animation-name') &&
      !/^none$/i.test(d.value),
  );

  let infiniteAnimDecl = null;
  const refs = [];
  for (const d of animDecls) {
    for (const layer of splitCssTopLevelCommas(d.value)) {
      const outer = stripBalancedParens(layer);
      if (!/\binfinite\b/i.test(outer)) continue;
      if (!infiniteAnimDecl) infiniteAnimDecl = d;
      const tokens = outer.match(/[a-zA-Z_-][a-zA-Z0-9_-]*/g) || [];
      for (const tok of tokens) {
        if (definedKfNames.has(tok)) {
          refs.push({ name: tok, lines: [d.line] });
        }
      }
    }
  }

  if (iterCountDecl && animNameDecl) {
    for (const name of splitCssTopLevelCommas(animNameDecl.value)) {
      const cleanName = name.trim();
      if (definedKfNames.has(cleanName)) {
        refs.push({ name: cleanName, lines: [animNameDecl.line, iterCountDecl.line] });
      }
    }
  }

  return { infiniteAnimDecl, iterCountDecl, animNameDecl, refs };
}

function extractSubjectSelectorKeys(rawSelector) {
  const normalized = rawSelector.replace(/\s+/g, ' ').trim();
  if (!normalized) return [];
  const keys = [normalized];
  let bracketDepth = 0;
  let parenDepth = 0;
  let lastCombinatorIdx = -1;
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (ch === '[') bracketDepth += 1;
    else if (ch === ']' && bracketDepth > 0) bracketDepth -= 1;
    else if (ch === '(') parenDepth += 1;
    else if (ch === ')' && parenDepth > 0) parenDepth -= 1;
    else if (bracketDepth === 0 && parenDepth === 0 && (ch === ' ' || ch === '>' || ch === '+' || ch === '~')) {
      lastCombinatorIdx = i;
    }
  }
  const subject = normalized.slice(lastCombinatorIdx + 1).replace(/::?[a-zA-Z0-9_-]+(?:\([^)]*\))?/g, '').trim();
  if (subject && subject !== '*' && subject !== normalized) {
    keys.push(subject);
  }
  return keys;
}

function findSvgFillboxInfiniteTransforms(cleanLines) {
  const cleanText = cleanLines.join('\n');
  const { ruleBlocks, keyframeBlocks } = parseCssBlocks(cleanText);
  const definedKfNames = new Set(keyframeBlocks.map((k) => k.name));

  const kfTransformLines = new Map();
  for (const kf of keyframeBlocks) {
    const lines = [];
    for (const stop of kf.stops) {
      const decls = extractCssDeclarations(stop.bodyText, stop.bodyStart, cleanText);
      for (const d of decls) {
        const normProp = d.prop.replace(/^-(?:webkit|moz|o|ms)-/, '');
        if (normProp === 'transform') {
          lines.push(d.line);
        }
      }
    }
    if (lines.length > 0) {
      kfTransformLines.set(kf.name, { headerLine: kf.headerLine, lines });
    }
  }

  const fillBoxSubjects = new Map();
  const parsedRules = ruleBlocks.map((rule) => {
    const decls = extractCssDeclarations(rule.bodyText, rule.bodyStart, cleanText);
    const fillBoxDecl = decls.find(
      (d) => d.prop === 'transform-box' && /\bfill-box\b/i.test(d.value),
    );
    if (fillBoxDecl) {
      for (const sel of splitCssTopLevelCommas(rule.header)) {
        for (const key of extractSubjectSelectorKeys(sel)) {
          if (!fillBoxSubjects.has(key)) fillBoxSubjects.set(key, []);
          fillBoxSubjects.get(key).push(fillBoxDecl.line);
        }
      }
    }
    return { rule, decls, fillBoxDecl };
  });

  const findings = [];
  for (const { rule, decls, fillBoxDecl } of parsedRules) {
    const { refs } = extractInfiniteKeyframeRefs(decls, definedKfNames);
    const transformRefs = refs.filter((r) => kfTransformLines.has(r.name));
    if (transformRefs.length === 0) continue;

    let matchedFillBoxLines = fillBoxDecl ? [fillBoxDecl.line] : [];
    if (matchedFillBoxLines.length === 0) {
      for (const sel of splitCssTopLevelCommas(rule.header)) {
        for (const key of extractSubjectSelectorKeys(sel)) {
          const lines = fillBoxSubjects.get(key);
          if (lines && lines.length > 0) {
            matchedFillBoxLines = lines;
            break;
          }
        }
        if (matchedFillBoxLines.length > 0) break;
      }
    }

    if (matchedFillBoxLines.length === 0) continue;

    for (const ref of transformRefs) {
      const kfInfo = kfTransformLines.get(ref.name);
      findings.push({
        line: ref.lines[0],
        altLines: [rule.headerLine, ...matchedFillBoxLines, kfInfo.headerLine, ...kfInfo.lines],
        detail: `transform-box: fill-box combined with infinite transform @keyframes '${ref.name}'`,
      });
    }
  }

  return findings;
}

function findNonCompositorInfiniteAnimations(cleanLines, forbiddenProps) {
  const cleanText = cleanLines.join('\n');
  const { ruleBlocks, keyframeBlocks } = parseCssBlocks(cleanText);

  const findings = [];
  const definedKfNames = new Set(keyframeBlocks.map((k) => k.name));
  const infiniteRefsByKf = new Map();

  for (const rule of ruleBlocks) {
    const decls = extractCssDeclarations(rule.bodyText, rule.bodyStart, cleanText);
    const bgClipDecl = decls.find(
      (d) =>
        (d.prop === 'background-clip' || d.prop === '-webkit-background-clip') &&
        /^text\b/i.test(d.value),
    );
    const { infiniteAnimDecl, iterCountDecl, animNameDecl, refs } = extractInfiniteKeyframeRefs(
      decls,
      definedKfNames,
    );

    for (const ref of refs) {
      if (!infiniteRefsByKf.has(ref.name)) infiniteRefsByKf.set(ref.name, []);
      infiniteRefsByKf.get(ref.name).push(...ref.lines);
    }

    if (bgClipDecl && (infiniteAnimDecl || (iterCountDecl && animNameDecl))) {
      const reportDecl = infiniteAnimDecl || iterCountDecl;
      findings.push({
        line: reportDecl.line,
        altLines: [bgClipDecl.line, rule.headerLine],
        detail: 'background-clip: text combined with infinite animation',
      });
    }
  }

  const forbiddenSet = new Set((forbiddenProps || []).map((p) => p.toLowerCase()));
  for (const kf of keyframeBlocks) {
    const refLines = infiniteRefsByKf.get(kf.name);
    if (!refLines || refLines.length === 0) continue;
    for (const stop of kf.stops) {
      const decls = extractCssDeclarations(stop.bodyText, stop.bodyStart, cleanText);
      for (const d of decls) {
        const normProp = d.prop.replace(/^-(?:webkit|moz|o|ms)-/, '');
        if (forbiddenSet.has(normProp)) {
          findings.push({
            line: d.line,
            altLines: [kf.headerLine, ...refLines],
            detail: `@keyframes ${kf.name} animates '${d.prop}' in an infinite loop`,
          });
        }
      }
    }
  }

  return findings;
}

function deriveScanDirs(designConfig) {
  const roots = new Set(['src']);
  for (const rule of designConfig.rules || []) {
    if (!rule.enabled) continue;
    for (const pattern of rule.include || []) {
      const normalized = String(pattern || '').replace(/\\/g, '/').replace(/^\.\//, '');
      const wildcardIdx = normalized.search(/[*?{]/);
      const staticPrefix = (wildcardIdx === -1 ? normalized : normalized.slice(0, wildcardIdx)).replace(/\/+$/, '');
      if (staticPrefix) {
        roots.add(staticPrefix);
      }
    }
  }
  const sorted = Array.from(roots).sort((a, b) => a.length - b.length);
  return sorted.filter((dir) => !sorted.some((other) => other !== dir && dir.startsWith(`${other}/`)));
}

/**
 * Lint a single file's content against declarative design rules.
 */
export function lintFileContent(relPath, content, designConfig, ctx = {}) {
  const { isAdded = false, now = todayIsoUtc(), escapeHatches = null, repoRoot = null } = ctx;
  const normalized = relPath.replace(/\\/g, '/');

  if (matchesAnyGlob(normalized, designConfig.excludePaths || [])) {
    return [];
  }

  const lines = content.split(/\r?\n/);
  const cleanLines = stripCommentsPreservingLines(content).split(/\r?\n/);
  const marker = designConfig.inlineEscapeMarker || 'kite-design-ok:';
  const findings = [];
  const checkEscape = (zeroBasedIdx, ruleId) =>
    resolveEscapeHatch({
      findings,
      escapeHatches,
      lines,
      zeroBasedIdx,
      marker,
      nowDate: now,
      file: normalized,
      ruleId,
    });

  for (const rule of designConfig.rules || []) {
    if (!rule.enabled) continue;
    if (rule.onlyAddedFiles && !isAdded) continue;
    if (rule.include && !matchesAnyGlob(normalized, rule.include)) continue;
    if (rule.exclude && rule.exclude.length > 0 && matchesAnyGlob(normalized, rule.exclude)) continue;

    if (rule.id === 'no-arbitrary-css-radius') {
      const forbiddenSet = new Set(rule.forbiddenPx || []);
      for (let i = 0; i < cleanLines.length; i += 1) {
        const line = cleanLines[i];
        const m = line.match(/\bborder-radius\s*:\s*([^;{}]+)/i);
        if (!m) continue;
        const val = m[1];
        if (/\b(?:var|calc)\s*\(/i.test(val)) continue;
        const pxMatches = [...val.matchAll(/\b(\d+)px\b/gi)];
        const badPx = pxMatches.map((x) => Number(x[1])).filter((n) => forbiddenSet.has(n));
        if (badPx.length > 0 && !checkEscape(i, rule.id)) {
          findings.push({
            ruleId: rule.id,
            severity: rule.severity,
            file: normalized,
            line: i + 1,
            message: `${rule.message} Found: ${badPx.map((n) => `${n}px`).join(', ')}.`,
            fixHint: rule.fixHint,
          });
        }
      }
      continue;
    }

    if (rule.id === 'no-tailwind-arbitrary-radius') {
      for (let i = 0; i < cleanLines.length; i += 1) {
        const m = cleanLines[i].match(/\brounded-\[\d+px\]/);
        if (m && !checkEscape(i, rule.id)) {
          findings.push({
            ruleId: rule.id,
            severity: rule.severity,
            file: normalized,
            line: i + 1,
            message: `${rule.message} Found: ${m[0]}.`,
            fixHint: rule.fixHint,
          });
        }
      }
      continue;
    }

    if (rule.id === 'no-arbitrary-control-height') {
      const forbiddenSet = new Set(rule.forbiddenPx || []);
      const keywords = (rule.selectorKeywords || []).map((k) => k.toLowerCase());
      let currentSelector = '';
      for (let i = 0; i < cleanLines.length; i += 1) {
        const line = cleanLines[i];
        if (line.includes('{')) {
          currentSelector = line.split('{')[0].trim().toLowerCase();
        }
        const m = line.match(/(?:^|[;\s{])height\s*:\s*(\d+)px\b/i);
        if (m && forbiddenSet.has(Number(m[1]))) {
          const isControl = keywords.some((kw) => currentSelector.includes(kw));
          if (isControl && !checkEscape(i, rule.id)) {
            findings.push({
              ruleId: rule.id,
              severity: rule.severity,
              file: normalized,
              line: i + 1,
              message: `${rule.message} Found height: ${m[1]}px on '${currentSelector || 'selector'}'.`,
              fixHint: rule.fixHint,
            });
          }
        }
        if (line.includes('}')) {
          currentSelector = '';
        }
      }
      continue;
    }

    if (rule.id === 'no-hardcoded-hex-colors') {
      for (let i = 0; i < cleanLines.length; i += 1) {
        const line = cleanLines[i];
        // Ignore data URLs or SVG fragment refs inside url(...)
        const withoutUrl = line.replace(/url\([^)]*\)/gi, '');
        const hexMatch = withoutUrl.match(/#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/);
        if (hexMatch) {
          // Ensure it is a property value (after `:`) rather than an ID selector like `#root`
          const colonIdx = withoutUrl.indexOf(':');
          if (colonIdx !== -1 && hexMatch.index > colonIdx && !checkEscape(i, rule.id)) {
            findings.push({
              ruleId: rule.id,
              severity: rule.severity,
              file: normalized,
              line: i + 1,
              message: `${rule.message} Found: ${hexMatch[0]}.`,
              fixHint: rule.fixHint,
            });
          }
        }
      }
      continue;
    }

    if (rule.id === 'no-raw-html-select') {
      for (let i = 0; i < cleanLines.length; i += 1) {
        if (/<select(?:\s|>|$)/.test(cleanLines[i]) && !checkEscape(i, rule.id)) {
          findings.push({
            ruleId: rule.id,
            severity: rule.severity,
            file: normalized,
            line: i + 1,
            message: rule.message,
            fixHint: rule.fixHint,
          });
        }
      }
      continue;
    }

    if (rule.id === 'no-silent-ipc-catch') {
      const hits = findSilentIpcCatches(content, lines);
      for (const hit of hits) {
        if (checkEscape(hit.line - 1, rule.id)) continue;
        findings.push({
          ruleId: rule.id,
          severity: rule.severity,
          file: normalized,
          line: hit.line,
          message: rule.message,
          fixHint: rule.fixHint,
        });
      }
      continue;
    }

    if (rule.id === 'no-static-inline-style') {
      const hits = findStaticInlineStyles(content, rule.forbiddenProps || []);
      for (const hit of hits) {
        if (checkEscape(hit.line - 1, rule.id)) continue;
        findings.push({
          ruleId: rule.id,
          severity: rule.severity,
          file: normalized,
          line: hit.line,
          message: `${rule.message} (${hit.snippet})`,
          fixHint: rule.fixHint,
        });
      }
      continue;
    }

    if (rule.id === 'max-file-lines' || rule.id === 'max-new-file-lines') {
      const count = lines.length;
      const baselines = rule.legacyFileLineBaselines;
      const hasBaseline =
        baselines &&
        typeof baselines === 'object' &&
        Object.prototype.hasOwnProperty.call(baselines, normalized);

      if (hasBaseline) {
        const baseline = baselines[normalized];
        if (count > baseline) {
          findings.push({
            ruleId: rule.id,
            severity: rule.severity || 'error',
            file: normalized,
            line: 1,
            message: `Legacy mega-file grew from ${baseline} to ${count} lines; extract a cohesive submodule instead of appending.`,
            fixHint: rule.fixHint,
          });
        } else if (rule.errorLines && count <= rule.errorLines) {
          findings.push({
            ruleId: rule.id,
            severity: 'warn',
            file: normalized,
            line: 1,
            message: `Graduated to <= ${rule.errorLines} lines (${count} lines); remove from legacyFileLineBaselines in scripts/quality/gate.config.json.`,
            fixHint: `Remove '${normalized}' from legacyFileLineBaselines in scripts/quality/gate.config.json.`,
          });
        }
      } else if (rule.errorLines && count > rule.errorLines) {
        findings.push({
          ruleId: rule.id,
          severity: rule.severity || 'error',
          file: normalized,
          line: 1,
          message: `${rule.message} (${count} lines > hard limit ${rule.errorLines}).`,
          fixHint: rule.fixHint,
        });
      } else if (rule.warnLines && count > rule.warnLines) {
        findings.push({
          ruleId: rule.id,
          severity: 'warn',
          file: normalized,
          line: 1,
          message: `${rule.message} (${count} lines > threshold ${rule.warnLines}).`,
          fixHint: rule.fixHint,
        });
      }
      continue;
    }

    if (rule.id === 'no-unhidden-rust-command') {
      const hits = findUnhiddenRustCommands(cleanLines);
      for (const hit of hits) {
        if (checkEscape(hit.line - 1, rule.id)) continue;
        findings.push({
          ruleId: rule.id,
          severity: rule.severity,
          file: normalized,
          line: hit.line,
          message: rule.message,
          fixHint: rule.fixHint,
        });
      }
      continue;
    }

    if (rule.id === 'no-unhidden-node-spawn') {
      const hits = findUnhiddenNodeSpawns(cleanLines);
      for (const hit of hits) {
        if (checkEscape(hit.line - 1, rule.id)) continue;
        const detail = hit.explicitFalse ? `explicit windowsHide: false on ${hit.fnName}()` : `missing windowsHide: true on ${hit.fnName}()`;
        findings.push({
          ruleId: rule.id,
          severity: rule.severity,
          file: normalized,
          line: hit.line,
          message: `${rule.message} (${detail}).`,
          fixHint: rule.fixHint,
        });
      }
      continue;
    }

    if (rule.id === 'no-noncompositor-infinite-animation') {
      const hits = findNonCompositorInfiniteAnimations(cleanLines, rule.forbiddenProps || []);
      for (const hit of hits) {
        const uniqueLines = Array.from(new Set([hit.line, ...(hit.altLines || [])]));
        const escaped = uniqueLines.some((lineNum) => checkEscape(lineNum - 1, rule.id));
        if (escaped) continue;
        findings.push({
          ruleId: rule.id,
          severity: rule.severity,
          file: normalized,
          line: hit.line,
          message: `${rule.message} (${hit.detail}).`,
          fixHint: rule.fixHint,
        });
      }
      continue;
    }

    if (rule.id === 'no-unchecked-sidecar-start') { collectUncheckedSidecarFindings({ cleanLines, rule, normalized, checkEscape, findings }); continue; } if (rule.id === 'no-new-sync-tauri-command') { collectNewSyncTauriCommandFindings({ cleanLines, rule, normalized, checkEscape, findings }); continue; } if (rule.id === 'no-workspace-shell-subtree-observer') { collectWorkspaceShellSubtreeObserverFindings({ cleanLines, rule, normalized, checkEscape, findings }); continue; }
    if (collectPerfHygieneFindings({ rule, normalized, lines, cleanLines, checkEscape, findings, repoRoot })) continue;
    if (rule.id === 'no-svg-fillbox-infinite-transform') {
      const hits = findSvgFillboxInfiniteTransforms(cleanLines);
      for (const hit of hits) {
        const uniqueLines = Array.from(new Set([hit.line, ...(hit.altLines || [])]));
        const escaped = uniqueLines.some((lineNum) => checkEscape(lineNum - 1, rule.id));
        if (escaped) continue;
        findings.push({
          ruleId: rule.id,
          severity: rule.severity,
          file: normalized,
          line: hit.line,
          message: `${rule.message} (${hit.detail}).`,
          fixHint: rule.fixHint,
        });
      }
    }
  }

  return findings;
}

/**
 * Verify design & hygiene rules across resolved target files in a workspace.
 */
export function verifyDesignWorkspace(repoRoot, designConfig, options = {}) {
  const { files, addedFiles, scopeLabel } = resolveTargetFiles(repoRoot, {
    ...options,
    scanDirs: options.scanDirs || deriveScanDirs(designConfig),
  });

  const errors = [];
  const warnings = [];
  const escapeHatches = [];
  const byRule = {};

  for (const rel of files) {
    const abs = path.join(repoRoot, rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
    const content = isBinaryPublicAsset(rel) ? '' : fs.readFileSync(abs, 'utf8');
    const findings = lintFileContent(rel, content, designConfig, { isAdded: addedFiles.has(rel), now: options.now, escapeHatches, repoRoot });
    for (const f of findings) {
      byRule[f.ruleId] = (byRule[f.ruleId] || 0) + 1;
      if (f.severity === 'error') errors.push(f);
      else warnings.push(f);
    }
  }

  return {
    scope: scopeLabel,
    scannedFiles: files.length,
    errors,
    warnings,
    escapeHatches,
    byRule,
  };
}

function parseCliArgs(argv) {
  let configPath = DEFAULT_CONFIG_PATH;
  let all = false;
  let staged = false;
  let baseRef = null;
  let json = false;
  let strict = false;
  let reportOnly = false;
  const files = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--all') all = true;
    else if (arg === '--staged') staged = true;
    else if (arg === '--json') json = true;
    else if (arg === '--strict') strict = true;
    else if (arg === '--report-only') reportOnly = true;
    else if (arg === '--base' && argv[i + 1]) {
      baseRef = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--base=')) {
      baseRef = arg.slice('--base='.length);
    } else if (arg === '--config' && argv[i + 1]) {
      configPath = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === '--files' && argv[i + 1]) {
      files.push(...argv[i + 1].split(',').map((s) => s.trim()).filter(Boolean));
      i += 1;
    } else if (!arg.startsWith('-')) {
      files.push(arg);
    }
  }

  return { configPath, all, staged, baseRef, files, json, strict, reportOnly };
}

function runCli() {
  const opts = parseCliArgs(process.argv.slice(2));
  const config = JSON.parse(fs.readFileSync(opts.configPath, 'utf8'));
  const result = verifyDesignWorkspace(REPO_ROOT, config.design, opts);

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    const escapeNote =
      result.escapeHatches.length > 0 ? ` | Escapes: ${result.escapeHatches.length}` : '';
    console.log(
      `[verify:design] Scope: ${result.scope} | Scanned: ${result.scannedFiles} file(s) | Errors: ${result.errors.length} | Warnings: ${result.warnings.length}${escapeNote}`,
    );
    if (Object.keys(result.byRule).length > 0) {
      console.log('  Breakdown by rule:');
      for (const [ruleId, count] of Object.entries(result.byRule).sort((a, b) => b[1] - a[1])) {
        console.log(`    - ${ruleId}: ${count}`);
      }
    }
    const maxPrint = opts.all ? 25 : 60;
    if (result.errors.length > 0) {
      console.error(`\n[ERROR] Design/hygiene violations (showing up to ${maxPrint}):`);
      for (const e of result.errors.slice(0, maxPrint)) {
        console.error(`  - ${e.file}:${e.line} [${e.ruleId}] ${e.message}`);
        if (e.fixHint) console.error(`      Fix: ${e.fixHint}`);
      }
    }
    if (result.warnings.length > 0 && !opts.all) {
      console.warn(`\n[WARN] Design warnings (showing up to ${maxPrint}):`);
      for (const w of result.warnings.slice(0, maxPrint)) {
        console.warn(`  - ${w.file}:${w.line} [${w.ruleId}] ${w.message}`);
      }
    }
    if (result.errors.length === 0) {
      console.log('[PASS] Zero blocking design/hygiene violations in target scope.');
    }
  }

  if (opts.reportOnly) {
    process.exit(0);
  }
  const failed = result.errors.length > 0 || (opts.strict && result.warnings.length > 0);
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  runCli();
}
