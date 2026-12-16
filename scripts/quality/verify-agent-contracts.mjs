import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { matchesAnyGlob, resolveTargetFiles } from './git-diff-files.mjs';
import { stripCommentsPreservingLines, stripRustCommentsPreservingLines } from './verify-ipc.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

export const SKILL_DESC_MAX_CHARS = 80;

export const DEFAULT_PATHS = {
  rustTemplates: 'src-tauri/src/agent_templates.rs',
  rustTypes: 'src-tauri/src/agent_mind/types.rs',
  tsCatalog: 'src/components/views/agents/agentTemplatesCatalog.ts',
  tsPresets: 'src/components/views/agents/agentPresets.ts',
};

export const CONTRACT_TRIGGER_PATTERNS = [
  'src-tauri/src/dispatch/mcp.rs', 'src-tauri/src/dispatch/mcp/**',
  'src-tauri/src/agent_mind/**',
  'src-tauri/src/routines.rs', 'src-tauri/src/routines/**',
  'src-tauri/src/estop.rs',
];

export const CONTRACT_SYNC_FILES = new Set([
  'src-tauri/src/agent_templates.rs',
  'src-tauri/src/agent_reconcile.rs',
]);

// Mirrors `kite_ctx::project_memory` & `kite_ctx::skill_guard` redaction patterns.
const SENSITIVE_KV_RE =
  /(["']?\b(?:[A-Za-z0-9_-]*[-_])?(?:password|passwd|pwd|token|api[-_]?key|apikey|secret|bearer|credential)\b["']?)\s*([:=])\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;}\]]+)/i;
const TOKEN_PREFIX_RE =
  /\b(?:sk-[A-Za-z0-9_-]{6,}|gh[pousr]_[A-Za-z0-9_]{6,}|xox[bpa]-[A-Za-z0-9-]{6,}|akia[0-9a-z]{12,}|AIza[0-9A-Za-z_-]{16,})\b/i;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/i;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/;
const PEM_HEADER_RE = /-*BEGIN\s+(?:[A-Z0-9 ]+\s+)?PRIVATE\s+KEY-*/i;

const AUTONOMY_HEADING_RE = /(?:^|\r?\n)##\s+Autonomy\b/i;
const KITE_COUPLED_PRESET_RE = /\bTauri\s+IPC\s+commands\b/i;
const CHARTER_ASK_DIRECTIVE_RE = /\b(?:shell|filesystem_write|tasks)\s*:\s*ask\b|keep\s+shell\s+execution\s+on\s+ask/i;
const CHARTER_APPROVAL_RE =
  /\bwithout\s+(?:explicit\s+)?(?:builder|user)\s+(?:approval|authorization|acceptance)\b/i;
const CHARTER_REVERSIBLE_ACTION_RE =
  /\b(?:execute\s+shell|mutate\s+repository\s+files|edit(?:ing)?\s+(?:roadmap|spec|files)|authoring\s+or\s+updating|rewrite\s+lockfiles|install\s+unrequested\s+packages|delete\s+files)\b/i;
const CHARTER_D2_IRREVERSIBLE_RE =
  /\b(?:git\s+push|push|force-push|force\s+push|force-reset|reset\s+--hard|delete\s+(?:remote|remotes|branch|branches)|branch\s+deletion|history\s+rewrites?|rewrite\s+history|auto-merge|external\s+deploys?|deploys?|publish(?:ing)?|sensitive\s+(?:paths?|secrets?|modules?)|sensitive-modules?|protected\s+shell|protected\s+branch(?:es)?|irreversible|external\s+actions?|destructive)\b/i;
const CHARTER_UNASKED_MUTATION_RE =
  /\b(?:ask\s+before\s+authoring\s+or\s+updating|request\s+approval\b[^.\r\n]*\bbefore\s+editing|never\s+edit\s+files\s+unasked|never\s+launch\s+mutations\s+unasked)\b/i;

export function findCharterAutonomyContradictions(text) {
  const findings = [];
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (CHARTER_ASK_DIRECTIVE_RE.test(line)) {
      findings.push(line);
      continue;
    }
    if (CHARTER_UNASKED_MUTATION_RE.test(line)) {
      findings.push(line);
      continue;
    }
    if (CHARTER_APPROVAL_RE.test(line)) {
      if (CHARTER_REVERSIBLE_ACTION_RE.test(line) || !CHARTER_D2_IRREVERSIBLE_RE.test(line)) {
        findings.push(line);
      }
    }
  }
  return findings;
}

function charCount(text) {
  return Array.from(String(text || '')).length;
}

function skipWhitespace(src, idx) {
  let i = idx;
  while (i < src.length && /\s/.test(src[i])) i += 1;
  return i;
}

function skipRustStringOrChar(src, idx) {
  const ch = src[idx];
  const prev = idx > 0 ? src[idx - 1] : '';
  const identBoundary = !prev || !/[A-Za-z0-9_]/.test(prev);

  // Raw string literals: r"...", r#"..."#, br#"..."#
  if (identBoundary && (ch === 'r' || (ch === 'b' && src[idx + 1] === 'r'))) {
    let j = ch === 'b' ? idx + 2 : idx + 1;
    let hashes = 0;
    while (j < src.length && src[j] === '#') {
      hashes += 1;
      j += 1;
    }
    if (src[j] === '"') {
      const closing = `"${'#'.repeat(hashes)}`;
      const closePos = src.indexOf(closing, j + 1);
      return closePos === -1 ? src.length : closePos + closing.length;
    }
  }

  // Byte string literal: b"..."
  if (identBoundary && ch === 'b' && src[idx + 1] === '"') {
    let i = idx + 2;
    while (i < src.length) {
      if (src[i] === '\\' && i + 1 < src.length) {
        i += 2;
        continue;
      }
      if (src[i] === '"') return i + 1;
      i += 1;
    }
    return src.length;
  }

  // Normal double-quoted string
  if (ch === '"') {
    let i = idx + 1;
    while (i < src.length) {
      if (src[i] === '\\' && i + 1 < src.length) {
        i += 2;
        continue;
      }
      if (src[i] === '"') return i + 1;
      i += 1;
    }
    return src.length;
  }

  // Char literal ('a', '\n', '\x7f', '\u{1b}') vs lifetimes ('a, 'static)
  if (ch === "'") {
    const charMatch = src
      .slice(idx, idx + 16)
      .match(/^'(?:\\(?:x[0-9a-fA-F]{2}|u\{[0-9a-fA-F_]+\}|.)|[^'\\\n])'/);
    if (charMatch) return idx + charMatch[0].length;
  }

  return -1;
}

function findBalancedEnd(src, openIdx, openChar, closeChar, skipLiteralFn) {
  let depth = 1;
  let i = openIdx + 1;
  while (i < src.length && depth > 0) {
    const skipped = skipLiteralFn(src, i);
    if (skipped > i) {
      i = skipped;
      continue;
    }
    if (src[i] === openChar) depth += 1;
    else if (src[i] === closeChar) depth -= 1;
    i += 1;
  }
  return i;
}

function splitTopLevelCommas(body, skipLiteralFn) {
  const parts = [];
  let start = 0;
  let depthParen = 0;
  let depthBracket = 0;
  let depthBrace = 0;
  let i = 0;

  while (i < body.length) {
    const skipped = skipLiteralFn(body, i);
    if (skipped > i) {
      i = skipped;
      continue;
    }
    const ch = body[i];
    if (ch === '(') depthParen += 1;
    else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
    else if (ch === '[') depthBracket += 1;
    else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
    else if (ch === '{') depthBrace += 1;
    else if (ch === '}') depthBrace = Math.max(0, depthBrace - 1);
    else if (ch === ',' && depthParen === 0 && depthBracket === 0 && depthBrace === 0) {
      const piece = body.slice(start, i).trim();
      if (piece) parts.push(piece);
      start = i + 1;
    }
    i += 1;
  }

  const tail = body.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function decodeRustNormalString(rawInner) {
  let out = '';
  let i = 0;
  while (i < rawInner.length) {
    const ch = rawInner[i];
    if (ch !== '\\') {
      out += ch;
      i += 1;
      continue;
    }
    const next = rawInner[i + 1];
    if (next === undefined) break;
    if (next === 'n') {
      out += '\n';
      i += 2;
    } else if (next === 'r') {
      out += '\r';
      i += 2;
    } else if (next === 't') {
      out += '\t';
      i += 2;
    } else if (next === '0') {
      out += '\0';
      i += 2;
    } else if (next === '\\' || next === '"' || next === "'") {
      out += next;
      i += 2;
    } else if (next === '\n' || (next === '\r' && rawInner[i + 2] === '\n')) {
      i += next === '\r' ? 3 : 2;
      while (i < rawInner.length && (rawInner[i] === ' ' || rawInner[i] === '\t')) i += 1;
    } else if (next === 'x') {
      const hex = rawInner.slice(i + 2, i + 4);
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        out += String.fromCharCode(parseInt(hex, 16));
        i += 4;
      } else {
        out += '\\x';
        i += 2;
      }
    } else if (next === 'u' && rawInner[i + 2] === '{') {
      const close = rawInner.indexOf('}', i + 3);
      if (close !== -1) {
        const hex = rawInner.slice(i + 3, close).replace(/_/g, '');
        const cp = parseInt(hex, 16);
        if (!Number.isNaN(cp)) {
          out += String.fromCodePoint(cp);
          i = close + 1;
          continue;
        }
      }
      out += '\\u';
      i += 2;
    } else {
      out += next;
      i += 2;
    }
  }
  return out;
}

function readRustStringLiteral(src, startIdx = 0) {
  let i = skipWhitespace(src, startIdx);
  if (i >= src.length) return null;

  if (src[i] === 'r' || (src[i] === 'b' && src[i + 1] === 'r')) {
    let j = src[i] === 'b' ? i + 2 : i + 1;
    let hashes = 0;
    while (j < src.length && src[j] === '#') {
      hashes += 1;
      j += 1;
    }
    if (src[j] === '"') {
      const closing = `"${'#'.repeat(hashes)}`;
      const closePos = src.indexOf(closing, j + 1);
      if (closePos === -1) return null;
      return { value: src.slice(j + 1, closePos), endIdx: closePos + closing.length };
    }
  }

  if (src[i] === 'b' && src[i + 1] === '"') {
    i += 1;
  }

  if (src[i] === '"') {
    const endIdx = skipRustStringOrChar(src, i);
    if (endIdx <= i) return null;
    const rawInner = src.slice(i + 1, endIdx - 1);
    return { value: decodeRustNormalString(rawInner), endIdx };
  }

  return null;
}

function extractRustConstSliceBody(cleanRust, constName) {
  const declRe = new RegExp(
    `(?:^|\\n)\\s*(?:pub(?:\\s*\\([^)]*\\))?\\s+)?const\\s+${constName}\\s*:\\s*[^=]+?=\\s*&?\\s*\\[`,
    'm',
  );
  const match = declRe.exec(cleanRust);
  if (!match) return null;
  const openIdx = match.index + match[0].length - 1;
  const endIdx = findBalancedEnd(cleanRust, openIdx, '[', ']', skipRustStringOrChar);
  return cleanRust.slice(openIdx + 1, endIdx - 1);
}

function extractRustConstMap(cleanRust) {
  const consts = new Map();
  const declRe = /(?:^|\n)\s*(?:pub(?:\s*\([^)]*\))?\s+)?const\s+([A-Z][A-Z0-9_]*)\s*:\s*[^=]+?=\s*/gm;
  let match;
  while ((match = declRe.exec(cleanRust)) !== null) {
    const name = match[1];
    if (name === 'BUNDLED_SKILLS' || name === 'AGENT_TEMPLATES' || name === 'STARTERS') continue;
    let idx = match.index + match[0].length;
    if (cleanRust[idx] === '&') idx += 1;
    idx = skipWhitespace(cleanRust, idx);
    if (cleanRust[idx] === '[') {
      const endIdx = findBalancedEnd(cleanRust, idx, '[', ']', skipRustStringOrChar);
      const rawExpr = cleanRust.slice(match.index + match[0].length, endIdx).trim();
      consts.set(name, rawExpr);
    } else if (cleanRust[idx] === '"' || cleanRust[idx] === 'r') {
      const lit = readRustStringLiteral(cleanRust, idx);
      if (lit) consts.set(name, cleanRust.slice(idx, lit.endIdx));
    } else {
      const scalarMatch = cleanRust.slice(idx).match(/^(-?\d[\d_]*|true|false)\b/);
      if (scalarMatch) consts.set(name, scalarMatch[1]);
    }
  }
  return consts;
}

function parseRustExpr(exprRaw, constMap = new Map(), seen = new Set()) {
  const s = String(exprRaw || '').trim();
  if (!s) return undefined;
  if (s === 'None') return null;
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (/^-?\d[\d_]*$/.test(s)) return Number(s.replace(/_/g, ''));

  if (/^[A-Z][A-Z0-9_]*$/.test(s) && constMap.has(s) && !seen.has(s)) {
    const nextSeen = new Set(seen);
    nextSeen.add(s);
    return parseRustExpr(constMap.get(s), constMap, nextSeen);
  }

  if (s.startsWith('Some(') && s.endsWith(')')) {
    const parenEnd = findBalancedEnd(s, 4, '(', ')', skipRustStringOrChar);
    if (parenEnd === s.length) {
      return parseRustExpr(s.slice(5, -1), constMap, seen);
    }
  }

  if (s.startsWith('concat!')) {
    const openIdx = s.indexOf('(');
    const openBracket = s.indexOf('[');
    const idx =
      openIdx !== -1 && (openBracket === -1 || openIdx < openBracket) ? openIdx : openBracket;
    if (idx !== -1) {
      const closeCh = s[idx] === '(' ? ')' : ']';
      const endIdx = findBalancedEnd(s, idx, s[idx], closeCh, skipRustStringOrChar);
      if (endIdx === s.length) {
        const items = splitTopLevelCommas(s.slice(idx + 1, endIdx - 1), skipRustStringOrChar);
        return items.map((item) => String(parseRustExpr(item, constMap, seen) ?? '')).join('');
      }
    }
  }

  const strLit = readRustStringLiteral(s, 0);
  if (strLit && skipWhitespace(s, strLit.endIdx) === s.length) {
    return strLit.value;
  }

  if (s.startsWith('&[') || s.startsWith('[')) {
    const openIdx = s.startsWith('&[') ? 1 : 0;
    const endIdx = findBalancedEnd(s, openIdx, '[', ']', skipRustStringOrChar);
    if (endIdx === s.length) {
      const inner = s.slice(openIdx + 1, endIdx - 1);
      return splitTopLevelCommas(inner, skipRustStringOrChar).map((item) =>
        parseRustExpr(item, constMap, seen),
      );
    }
  }

  if (s.startsWith('(') && s.endsWith(')')) {
    const endIdx = findBalancedEnd(s, 0, '(', ')', skipRustStringOrChar);
    if (endIdx === s.length) {
      const inner = s.slice(1, -1);
      return splitTopLevelCommas(inner, skipRustStringOrChar).map((item) =>
        parseRustExpr(item, constMap, seen),
      );
    }
  }

  const structMatch = s.match(/^([A-Za-z_][A-Za-z0-9_:]*)\s*\{/);
  if (structMatch) {
    const openBrace = structMatch[0].length - 1;
    const endIdx = findBalancedEnd(s, openBrace, '{', '}', skipRustStringOrChar);
    if (endIdx === s.length) {
      return parseRustStructFields(s.slice(openBrace + 1, -1), constMap, seen);
    }
  }

  return s;
}

function parseRustStructFields(structBody, constMap = new Map(), seen = new Set()) {
  const out = {};
  for (const entry of splitTopLevelCommas(structBody, skipRustStringOrChar)) {
    const m = entry.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([\s\S]+)$/);
    if (!m) continue;
    out[m[1]] = parseRustExpr(m[2], constMap, seen);
  }
  return out;
}

/**
 * Extract all `BUNDLED_SKILLS` entries from Rust source (`agent_templates.rs`).
 */
export function parseRustBundledSkills(rustSource) {
  const clean = stripRustCommentsPreservingLines(String(rustSource || ''));
  const sliceBody = extractRustConstSliceBody(clean, 'BUNDLED_SKILLS');
  if (sliceBody === null) return [];
  const constMap = extractRustConstMap(clean);
  const items = splitTopLevelCommas(sliceBody, skipRustStringOrChar);
  const skills = [];
  for (const item of items) {
    const parsed = parseRustExpr(item, constMap);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
    skills.push({
      id: String(parsed.id ?? ''),
      name: String(parsed.name ?? ''),
      description: String(parsed.description ?? ''),
      contextMode: String(parsed.context_mode ?? 'inline'),
      markdown: String(parsed.markdown ?? ''),
      version: parsed.version ?? null,
    });
  }
  return skills;
}

/**
 * Extract all `STARTERS` entries from Rust source (`agent_mind/types.rs`).
 */
export function parseRustStarters(rustSource) {
  const clean = stripRustCommentsPreservingLines(String(rustSource || ''));
  const sliceBody = extractRustConstSliceBody(clean, 'STARTERS');
  if (sliceBody === null) return [];
  const constMap = extractRustConstMap(clean);
  const items = splitTopLevelCommas(sliceBody, skipRustStringOrChar);
  const starters = [];
  for (const item of items) {
    const parsed = parseRustExpr(item, constMap);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
    starters.push({
      id: String(parsed.id ?? ''),
      title: String(parsed.title ?? ''),
      summary: String(parsed.summary ?? ''),
      name: String(parsed.name ?? ''),
      description: String(parsed.description ?? ''),
      body: String(parsed.body ?? ''),
      version: parsed.version ?? null,
    });
  }
  return starters;
}

/**
 * Extract all `AGENT_TEMPLATES` entries from Rust source (`agent_templates.rs`).
 */
export function parseRustTemplates(rustSource) {
  const clean = stripRustCommentsPreservingLines(String(rustSource || ''));
  const sliceBody = extractRustConstSliceBody(clean, 'AGENT_TEMPLATES');
  if (sliceBody === null) return [];
  const constMap = extractRustConstMap(clean);
  const items = splitTopLevelCommas(sliceBody, skipRustStringOrChar);
  const templates = [];

  for (const item of items) {
    const t = parseRustExpr(item, constMap);
    if (!t || typeof t !== 'object' || Array.isArray(t)) continue;

    const toolPolicies = {};
    if (Array.isArray(t.tool_policies)) {
      for (const pair of t.tool_policies) {
        if (Array.isArray(pair) && pair.length >= 2) {
          toolPolicies[String(pair[0])] = String(pair[1]);
        }
      }
    }

    const suggestedRoutines = (Array.isArray(t.suggested_routines) ? t.suggested_routines : [])
      .filter((r) => r && typeof r === 'object')
      .map((r) => ({
        id: String(r.id ?? ''),
        name: String(r.name ?? ''),
        prompt: String(r.prompt ?? ''),
        triggerType: String(r.trigger_type ?? ''),
        intervalSeconds: r.interval_seconds ?? null,
        cronExpr: r.cron_expr ?? null,
        eventKind: r.event_kind ?? null,
        permissionMode: r.permission_mode ?? null,
        defaultEnabled: Boolean(r.default_enabled),
        routineMode: r.routine_mode ?? null,
        backgroundPreset: r.background_preset ?? null,
        precheckCommand: r.precheck_command ?? null,
        precheckExpect: r.precheck_expect ?? null,
        isolationMode: r.isolation_mode ?? null,
        commitPolicy: r.commit_policy ?? null,
        outputActions: Array.isArray(r.output_actions) ? r.output_actions.map(String) : [],
        missedRunPolicy: r.missed_run_policy ?? null,
        missedRunGraceSecs: r.missed_run_grace_secs ?? null,
        scriptCommand: r.script_command ?? null,
        version: r.version ?? null,
      }));

    templates.push({
      id: String(t.id ?? ''),
      name: String(t.name ?? ''),
      engine: String(t.engine ?? ''),
      roleBadge: String(t.role_badge ?? ''),
      category: String(t.category ?? ''),
      proactivePosture: t.proactive_posture ?? null,
      summary: String(t.summary ?? ''),
      watches: String(t.watches ?? ''),
      does: String(t.does ?? ''),
      reports: String(t.reports ?? ''),
      brief: String(t.brief ?? ''),
      soulTemplate: String(t.soul_template ?? ''),
      bundledSkillIds: Array.isArray(t.bundled_skill_ids) ? t.bundled_skill_ids.map(String) : [],
      suggestedRoutines,
      suggestedEvents: Array.isArray(t.suggested_events) ? t.suggested_events.map(String) : [],
      examplePrompts: Array.isArray(t.example_prompts) ? t.example_prompts.map(String) : [],
      needsSetup: t.needs_setup ?? null,
      defaultMode: t.default_mode ?? null,
      defaultModel: t.default_model ?? null,
      memoryBudget: t.memory_budget ?? null,
      reflectionMode: t.reflection_mode ?? null,
      memoryWriteApproval: Boolean(t.memory_write_approval),
      maxTurnsPerRun: t.max_turns_per_run ?? null,
      maxDurationSecs: t.max_duration_secs ?? null,
      linkedSkillRefs: Array.isArray(t.linked_skill_refs) ? t.linked_skill_refs.map(String) : [],
      toolPolicies,
      knowledgePackGlobs: Array.isArray(t.knowledge_pack_globs)
        ? t.knowledge_pack_globs.map(String)
        : [],
      version: t.version ?? null,
    });
  }

  return templates;
}

// ---------------------------------------------------------------------------
// TypeScript Catalog Extraction (`agentTemplatesCatalog.ts`)
// ---------------------------------------------------------------------------

function skipJsString(src, idx) {
  const ch = src[idx];
  if (ch !== "'" && ch !== '"' && ch !== '`') return -1;
  let i = idx + 1;
  while (i < src.length) {
    if (src[i] === '\\' && i + 1 < src.length) {
      i += 2;
      continue;
    }
    if (src[i] === ch) return i + 1;
    i += 1;
  }
  return src.length;
}

function decodeJsStringContent(rawInner) {
  let out = '';
  let i = 0;
  while (i < rawInner.length) {
    const ch = rawInner[i];
    if (ch !== '\\') {
      out += ch;
      i += 1;
      continue;
    }
    const next = rawInner[i + 1];
    if (next === undefined) break;
    if (next === 'n') {
      out += '\n';
      i += 2;
    } else if (next === 'r') {
      out += '\r';
      i += 2;
    } else if (next === 't') {
      out += '\t';
      i += 2;
    } else if (next === '0') {
      out += '\0';
      i += 2;
    } else if (next === '\\' || next === "'" || next === '"' || next === '`') {
      out += next;
      i += 2;
    } else if (next === '\n' || (next === '\r' && rawInner[i + 2] === '\n')) {
      i += next === '\r' ? 3 : 2;
    } else if (next === 'x') {
      const hex = rawInner.slice(i + 2, i + 4);
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        out += String.fromCharCode(parseInt(hex, 16));
        i += 4;
      } else {
        out += '\\x';
        i += 2;
      }
    } else if (next === 'u') {
      if (rawInner[i + 2] === '{') {
        const close = rawInner.indexOf('}', i + 3);
        if (close !== -1) {
          const cp = parseInt(rawInner.slice(i + 3, close), 16);
          if (!Number.isNaN(cp)) {
            out += String.fromCodePoint(cp);
            i = close + 1;
            continue;
          }
        }
      } else {
        const hex = rawInner.slice(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
          i += 6;
          continue;
        }
      }
      out += '\\u';
      i += 2;
    } else {
      out += next;
      i += 2;
    }
  }
  return out;
}

function readJsStringLiteral(src, startIdx = 0) {
  const i = skipWhitespace(src, startIdx);
  if (i >= src.length) return null;
  const quote = src[i];
  if (quote !== "'" && quote !== '"' && quote !== '`') return null;
  const endIdx = skipJsString(src, i);
  if (endIdx <= i) return null;
  return { value: decodeJsStringContent(src.slice(i + 1, endIdx - 1)), endIdx };
}

function splitJsTopLevelPlus(expr) {
  const parts = [];
  let start = 0;
  let depthParen = 0;
  let depthBracket = 0;
  let depthBrace = 0;
  let i = 0;
  while (i < expr.length) {
    const skipped = skipJsString(expr, i);
    if (skipped > i) {
      i = skipped;
      continue;
    }
    const ch = expr[i];
    if (ch === '(') depthParen += 1;
    else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
    else if (ch === '[') depthBracket += 1;
    else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
    else if (ch === '{') depthBrace += 1;
    else if (ch === '}') depthBrace = Math.max(0, depthBrace - 1);
    else if (ch === '+' && depthParen === 0 && depthBracket === 0 && depthBrace === 0) {
      parts.push(expr.slice(start, i).trim());
      start = i + 1;
    }
    i += 1;
  }
  if (start > 0) {
    parts.push(expr.slice(start).trim());
    return parts;
  }
  return null;
}

function extractTsConstInitializer(cleanTs, constName) {
  const declRe = new RegExp(`(?:^|\\n)\\s*(?:export\\s+)?const\\s+${constName}\\b`, 'm');
  const match = declRe.exec(cleanTs);
  if (!match) return null;

  let i = match.index + match[0].length;
  let depthParen = 0;
  let depthBracket = 0;
  let depthBrace = 0;
  let depthAngle = 0;

  while (i < cleanTs.length) {
    const skipped = skipJsString(cleanTs, i);
    if (skipped > i) {
      i = skipped;
      continue;
    }
    const ch = cleanTs[i];
    if (ch === '=' && cleanTs[i + 1] === '>') {
      i += 2;
      continue;
    }
    if (ch === '(') depthParen += 1;
    else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
    else if (ch === '[') depthBracket += 1;
    else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
    else if (ch === '{') depthBrace += 1;
    else if (ch === '}') depthBrace = Math.max(0, depthBrace - 1);
    else if (ch === '<') depthAngle += 1;
    else if (ch === '>') depthAngle = Math.max(0, depthAngle - 1);
    else if (
      ch === '=' &&
      cleanTs[i + 1] !== '=' &&
      depthParen === 0 &&
      depthBracket === 0 &&
      depthBrace === 0 &&
      depthAngle === 0
    ) {
      i += 1;
      break;
    }
    i += 1;
  }

  i = skipWhitespace(cleanTs, i);
  if (cleanTs[i] === '{') {
    const endIdx = findBalancedEnd(cleanTs, i, '{', '}', skipJsString);
    return cleanTs.slice(i, endIdx);
  }
  if (cleanTs[i] === '[') {
    const endIdx = findBalancedEnd(cleanTs, i, '[', ']', skipJsString);
    return cleanTs.slice(i, endIdx);
  }
  return null;
}

function extractTsHelperConsts(cleanTs) {
  const consts = new Map();
  const declRe = /(?:^|\n)\s*(?:export\s+)?const\s+([A-Z_][A-Z0-9_]*)\b/gm;
  let match;
  while ((match = declRe.exec(cleanTs)) !== null) {
    const name = match[1];
    if (name === 'SKILL_MAP' || name === 'FALLBACK_AGENT_TEMPLATES') continue;
    const init = extractTsConstInitializer(cleanTs, name);
    if (init) {
      consts.set(name, init);
      continue;
    }
    const eqMatch = cleanTs.slice(match.index).match(/^[^=\n]*=\s*([^\n;]+)/);
    if (eqMatch) {
      const rhs = eqMatch[1].trim();
      if (/^(?:'[^']*'|"[^"]*"|-?\d[\d_]*|true|false|null)$/.test(rhs)) {
        consts.set(name, rhs);
      }
    }
  }
  return consts;
}

function extractRoutineHelperDefaults(cleanTs) {
  const defaults = {
    defaultEnabled: true,
    permissionMode: 'readOnly',
    routineMode: null,
    missedRunPolicy: null,
  };
  const fnIdx = cleanTs.search(/\bfunction\s+routine\s*\(/);
  if (fnIdx === -1) return defaults;
  const openBrace = cleanTs.indexOf('{', fnIdx);
  if (openBrace === -1) return defaults;
  const endIdx = findBalancedEnd(cleanTs, openBrace, '{', '}', skipJsString);
  const fnSlice = cleanTs.slice(fnIdx, endIdx);

  const defEnMatch = fnSlice.match(/\bdefaultEnabled\s*=\s*(true|false)\b/);
  if (defEnMatch) defaults.defaultEnabled = defEnMatch[1] === 'true';

  const permMatch = fnSlice.match(
    /\bpermissionMode\s*:\s*overrides\.permissionMode\s*\?\?\s*(['"`])([^'"`]+)\1/,
  );
  if (permMatch) defaults.permissionMode = permMatch[2];

  const modeMatch = fnSlice.match(
    /\broutineMode\s*:\s*overrides\.routineMode\s*\?\?\s*(['"`])([^'"`]+)\1/,
  );
  if (modeMatch) defaults.routineMode = modeMatch[2];

  const missedMatch = fnSlice.match(
    /\bmissedRunPolicy\s*:\s*overrides\.missedRunPolicy\s*\?\?\s*(['"`])([^'"`]+)\1/,
  );
  if (missedMatch) defaults.missedRunPolicy = missedMatch[2];

  return defaults;
}

function findJsTopLevelColon(entry) {
  let i = 0;
  let depthParen = 0;
  let depthBracket = 0;
  let depthBrace = 0;
  while (i < entry.length) {
    const skipped = skipJsString(entry, i);
    if (skipped > i) {
      i = skipped;
      continue;
    }
    const ch = entry[i];
    if (ch === '(') depthParen += 1;
    else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
    else if (ch === '[') depthBracket += 1;
    else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
    else if (ch === '{') depthBrace += 1;
    else if (ch === '}') depthBrace = Math.max(0, depthBrace - 1);
    else if (ch === ':' && depthParen === 0 && depthBracket === 0 && depthBrace === 0) {
      return i;
    }
    i += 1;
  }
  return -1;
}

function normalizeTsRoutineObject(raw) {
  const cadence = raw.cadence && typeof raw.cadence === 'object' ? raw.cadence : {};
  const kind = cadence.kind ?? null;
  const cronExpr =
    kind === 'cron' ? (cadence.expr ?? null) : (raw.cronExpr ?? null);
  const eventKind =
    kind === 'event' ? (cadence.eventKind ?? null) : (raw.eventKind ?? null);
  const intervalSeconds =
    kind === 'interval' ? (cadence.seconds ?? null) : (raw.intervalSeconds ?? null);

  return {
    id: String(raw.id ?? ''),
    name: String(raw.name ?? ''),
    prompt: String(raw.prompt ?? ''),
    triggerType: String(raw.triggerType ?? ''),
    cadence,
    cronExpr,
    eventKind,
    intervalSeconds,
    permissionMode: raw.permissionMode ?? null,
    defaultEnabled: Boolean(raw.defaultEnabled),
    routineMode: raw.routineMode ?? null,
    backgroundPreset: raw.backgroundPreset ?? null,
    precheckCommand: raw.precheckCommand ?? null,
    precheckExpect: raw.precheckExpect ?? null,
    isolationMode: raw.isolationMode ?? null,
    commitPolicy: raw.commitPolicy ?? null,
    outputActions: Array.isArray(raw.outputActions) ? raw.outputActions.map(String) : [],
    missedRunPolicy: raw.missedRunPolicy ?? null,
    missedRunGraceSecs: raw.missedRunGraceSecs ?? null,
    scriptCommand: raw.scriptCommand ?? null,
    version: raw.version ?? null,
  };
}

function parseJsExpr(exprRaw, ctx, seen = new Set()) {
  let s = String(exprRaw || '').trim();
  if (!s) return undefined;

  // Strip trailing `as const` or `as Type` assertions on expressions if present
  s = s.replace(/\s+as\s+(?:const|[A-Za-z_][A-Za-z0-9_<>,\s[\]|&]*)$/, '').trim();

  if (s === 'null') return null;
  if (s === 'undefined') return undefined;
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (/^-?\d[\d_]*$/.test(s)) return Number(s.replace(/_/g, ''));

  const plusParts = splitJsTopLevelPlus(s);
  if (plusParts && plusParts.length > 1) {
    const evalParts = plusParts.map((p) => parseJsExpr(p, ctx, seen));
    if (evalParts.every((v) => typeof v === 'string')) {
      return evalParts.join('');
    }
  }

  const strLit = readJsStringLiteral(s, 0);
  if (strLit && skipWhitespace(s, strLit.endIdx) === s.length) {
    return strLit.value;
  }

  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(s) && ctx.consts.has(s) && !seen.has(s)) {
    const nextSeen = new Set(seen);
    nextSeen.add(s);
    return parseJsExpr(ctx.consts.get(s), ctx, nextSeen);
  }

  if (s.startsWith('[')) {
    const endIdx = findBalancedEnd(s, 0, '[', ']', skipJsString);
    if (endIdx === s.length) {
      const inner = s.slice(1, -1);
      const out = [];
      for (const item of splitTopLevelCommas(inner, skipJsString)) {
        if (item.startsWith('...')) {
          const spreadVal = parseJsExpr(item.slice(3), ctx, seen);
          if (Array.isArray(spreadVal)) out.push(...spreadVal);
        } else {
          out.push(parseJsExpr(item, ctx, seen));
        }
      }
      return out;
    }
  }

  if (s.startsWith('{')) {
    const endIdx = findBalancedEnd(s, 0, '{', '}', skipJsString);
    if (endIdx === s.length) {
      const inner = s.slice(1, -1);
      const out = {};
      for (const entry of splitTopLevelCommas(inner, skipJsString)) {
        if (entry.startsWith('...')) {
          const spreadVal = parseJsExpr(entry.slice(3), ctx, seen);
          if (spreadVal && typeof spreadVal === 'object' && !Array.isArray(spreadVal)) {
            Object.assign(out, spreadVal);
          }
          continue;
        }
        const colonIdx = findJsTopLevelColon(entry);
        if (colonIdx === -1) continue;
        const rawKey = entry.slice(0, colonIdx).trim();
        const rawVal = entry.slice(colonIdx + 1).trim();
        let key = rawKey;
        const keyLit = readJsStringLiteral(rawKey, 0);
        if (keyLit && skipWhitespace(rawKey, keyLit.endIdx) === rawKey.length) {
          key = keyLit.value;
        }
        out[key] = parseJsExpr(rawVal, ctx, seen);
      }
      return out;
    }
  }

  const callMatch = s.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
  if (callMatch) {
    const fnName = callMatch[1];
    const openParen = callMatch[0].length - 1;
    const endIdx = findBalancedEnd(s, openParen, '(', ')', skipJsString);
    if (endIdx === s.length) {
      const args = splitTopLevelCommas(s.slice(openParen + 1, -1), skipJsString).map((arg) =>
        parseJsExpr(arg, ctx, seen),
      );
      if (fnName === 'skills') {
        return args.map((id) => String(id ?? ''));
      }
      if (fnName === 'routine') {
        const [id, name, triggerType, prompt, defaultEnabledArg, overridesArg] = args;
        const overrides =
          overridesArg && typeof overridesArg === 'object' && !Array.isArray(overridesArg)
            ? overridesArg
            : {};
        const defaultEnabled =
          defaultEnabledArg !== undefined
            ? Boolean(defaultEnabledArg)
            : ctx.routineDefaults.defaultEnabled;
        const defaultCadence =
          triggerType === 'event'
            ? { kind: 'event', eventKind: 'on_git_commit', debounceSecs: 30 }
            : triggerType === 'cron'
              ? { kind: 'cron', expr: '0 9 * * 1-5' }
              : triggerType === 'on_session_open'
                ? { kind: 'on_session_open' }
                : { kind: 'interval', seconds: 86400 };
        const cadence = overrides.cadence ?? defaultCadence;
        return normalizeTsRoutineObject({
          id,
          name,
          prompt,
          triggerType,
          cadence,
          permissionMode:
            overrides.permissionMode !== undefined
              ? overrides.permissionMode
              : ctx.routineDefaults.permissionMode,
          defaultEnabled,
          routineMode:
            overrides.routineMode !== undefined
              ? overrides.routineMode
              : ctx.routineDefaults.routineMode,
          backgroundPreset: overrides.backgroundPreset,
          precheckCommand: overrides.precheckCommand,
          precheckExpect: overrides.precheckExpect,
          isolationMode: overrides.isolationMode,
          commitPolicy: overrides.commitPolicy,
          outputActions: overrides.outputActions,
          missedRunPolicy:
            overrides.missedRunPolicy !== undefined
              ? overrides.missedRunPolicy
              : ctx.routineDefaults.missedRunPolicy,
          missedRunGraceSecs: overrides.missedRunGraceSecs,
          scriptCommand: overrides.scriptCommand,
          version: overrides.version,
        });
      }
    }
  }

  return s;
}

/**
 * Parse `SKILL_MAP` and `FALLBACK_AGENT_TEMPLATES` from TypeScript catalog source (`agentTemplatesCatalog.ts`).
 */
export function parseTsCatalog(tsSource) {
  const clean = stripCommentsPreservingLines(String(tsSource || ''));
  const ctx = {
    consts: extractTsHelperConsts(clean),
    routineDefaults: extractRoutineHelperDefaults(clean),
  };

  const rawSkillMapInit = extractTsConstInitializer(clean, 'SKILL_MAP');
  const rawSkillMap = rawSkillMapInit ? parseJsExpr(rawSkillMapInit, ctx) : null;
  const skillMap = {};
  const skills = [];
  if (rawSkillMap && typeof rawSkillMap === 'object' && !Array.isArray(rawSkillMap)) {
    for (const [key, entry] of Object.entries(rawSkillMap)) {
      if (!entry || typeof entry !== 'object') continue;
      const skill = {
        id: String(entry.id ?? key),
        name: String(entry.name ?? ''),
        description: String(entry.description ?? ''),
        contextMode: String(entry.contextMode ?? 'inline'),
        defaultEnabled: entry.defaultEnabled !== undefined ? Boolean(entry.defaultEnabled) : true,
        version: entry.version ?? null,
      };
      skillMap[skill.id] = skill;
      skills.push(skill);
    }
  }

  const rawTemplatesInit = extractTsConstInitializer(clean, 'FALLBACK_AGENT_TEMPLATES');
  const rawTemplates = rawTemplatesInit ? parseJsExpr(rawTemplatesInit, ctx) : [];
  const templates = [];
  if (Array.isArray(rawTemplates)) {
    for (const t of rawTemplates) {
      if (!t || typeof t !== 'object') continue;
      const bundledSkillIds = Array.isArray(t.bundledSkillIds)
        ? t.bundledSkillIds.map(String)
        : Array.isArray(t.bundledSkills)
          ? t.bundledSkills
              .map((s) => (typeof s === 'string' ? s : s?.id))
              .filter(Boolean)
              .map(String)
          : [];
      const suggestedRoutines = (Array.isArray(t.suggestedRoutines) ? t.suggestedRoutines : [])
        .filter((r) => r && typeof r === 'object')
        .map((r) => normalizeTsRoutineObject(r));

      const toolPolicies = {};
      if (t.toolPolicies && typeof t.toolPolicies === 'object' && !Array.isArray(t.toolPolicies)) {
        for (const [k, v] of Object.entries(t.toolPolicies)) {
          toolPolicies[String(k)] = String(v);
        }
      }

      templates.push({
        id: String(t.id ?? ''),
        name: String(t.name ?? ''),
        engine: String(t.engine ?? ''),
        roleBadge: String(t.roleBadge ?? ''),
        category: String(t.category ?? ''),
        proactivePosture: t.proactivePosture ?? null,
        summary: String(t.summary ?? ''),
        watches: String(t.watches ?? ''),
        does: String(t.does ?? ''),
        reports: String(t.reports ?? ''),
        brief: String(t.brief ?? ''),
        soulTemplate: String(t.soulTemplate ?? ''),
        bundledSkillIds,
        suggestedRoutines,
        suggestedEvents: Array.isArray(t.suggestedEvents) ? t.suggestedEvents.map(String) : [],
        examplePrompts: Array.isArray(t.examplePrompts) ? t.examplePrompts.map(String) : [],
        needsSetup: t.needsSetup ?? null,
        defaultMode: t.defaultMode ?? null,
        defaultModel: t.defaultModel ?? null,
        memoryBudget: t.memoryBudget ?? null,
        reflectionMode: t.reflectionMode ?? null,
        memoryWriteApproval: Boolean(t.memoryWriteApproval),
        maxTurnsPerRun: t.maxTurnsPerRun ?? null,
        maxDurationSecs: t.maxDurationSecs ?? null,
        linkedSkillRefs: Array.isArray(t.linkedSkillRefs) ? t.linkedSkillRefs.map(String) : [],
        toolPolicies,
        knowledgePackGlobs: Array.isArray(t.knowledgePackGlobs)
          ? t.knowledgePackGlobs.map(String)
          : [],
        version: t.version ?? null,
      });
    }
  }

  return { skills, skillMap, templates };
}

// ---------------------------------------------------------------------------
// Frontmatter & Secret/Redaction Scanners
// ---------------------------------------------------------------------------

/**
 * Extract frontmatter key/value pairs matching `kite_ctx::skill_guard` rules.
 */
export function extractSkillFrontmatter(markdown) {
  const normalized = String(markdown || '').replace(/^\uFEFF/, '');
  let rest = null;
  if (normalized.startsWith('---\r\n')) rest = normalized.slice(5);
  else if (normalized.startsWith('---\n')) rest = normalized.slice(4);
  if (rest === null) return null;

  const endIdx = rest.indexOf('\n---');
  if (endIdx === -1) return null;

  const fmText = rest.slice(0, endIdx);
  const fields = {};
  for (const line of fmText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const colon = trimmed.indexOf(':');
    if (colon === -1) continue;
    const key = trimmed.slice(0, colon).trim().toLowerCase();
    const rawVal = trimmed.slice(colon + 1).trim();
    const val = rawVal.replace(/^['"]+|['"]+$/g, '').trim();
    fields[key] = val;
  }
  return fields;
}

function findSecretRedactionHazard(text) {
  const input = String(text || '');
  for (const [kind, re] of [
    ['sensitive_kv', SENSITIVE_KV_RE],
    ['token_prefix', TOKEN_PREFIX_RE],
    ['bearer', BEARER_RE],
    ['jwt', JWT_RE],
    ['pem_key', PEM_HEADER_RE],
  ]) {
    const m = re.exec(input);
    if (m) {
      return { kind, excerpt: m[0].slice(0, 60) };
    }
  }
  return null;
}

function sortObjectEntries(obj) {
  const sorted = {};
  for (const k of Object.keys(obj || {}).sort()) {
    sorted[k] = obj[k];
  }
  return sorted;
}

function effectiveRustIntervalSeconds(routine) {
  if (routine.intervalSeconds !== null && routine.intervalSeconds !== undefined) {
    return routine.intervalSeconds;
  }
  return 3600;
}

function auditPresetsSource(agentPresetsSource, errors) {
  const clean = stripCommentsPreservingLines(String(agentPresetsSource || ''));
  if (KITE_COUPLED_PRESET_RE.test(clean)) {
    errors.push({
      code: 'preset-kite-coupled-copy',
      severity: 'error',
      scope: 'agentPresets',
      id: 'SPECIALIST_AGENT_PRESETS',
      message: `agentPresets.ts contains Kite-coupled phrasing ("Tauri IPC commands"). Keep specialist presets repo-agnostic.`,
      fixHint: `Replace "Tauri IPC commands" with repo-agnostic backend/API/IPC wording.`,
    });
  }

  const presetArrayInit = extractTsConstInitializer(clean, 'SPECIALIST_AGENT_PRESETS');
  if (presetArrayInit) {
    const parsedPresets = parseJsExpr(presetArrayInit, {
      consts: new Map(),
      routineDefaults: {},
    });
    if (Array.isArray(parsedPresets)) {
      for (const preset of parsedPresets) {
        if (!preset || typeof preset !== 'object') continue;
        const pid = String(preset.id ?? '(unknown)');
        const brief = String(preset.brief ?? '');
        if (AUTONOMY_HEADING_RE.test(brief)) {
          errors.push({
            code: 'preset-hardcoded-autonomy',
            severity: 'error',
            scope: 'agentPresets',
            id: pid,
            message: `Specialist preset '${pid}' brief contains hardcoded '## Autonomy' section.`,
          });
        }
        const contradictions = findCharterAutonomyContradictions(brief);
        if (contradictions.length > 0) {
          errors.push({
            code: 'preset-charter-autonomy-contradiction',
            severity: 'error',
            scope: 'agentPresets',
            id: pid,
            message: `Specialist preset '${pid}' brief contradicts D1/D2 autonomy: ${contradictions[0].slice(0, 140)}`,
          });
        }
      }
    }
  }

  const recMatch = /(?:^|\n)\s*(?:export\s+)?const\s+RECOMMENDED_SPECIALIST_TEMPLATES\b[^=]*=\s*/m.exec(clean);
  if (!recMatch) {
    errors.push({
      code: 'preset-missing-recommended',
      severity: 'error',
      scope: 'agentPresets',
      id: 'RECOMMENDED_SPECIALIST_TEMPLATES',
      message: `RECOMMENDED_SPECIALIST_TEMPLATES declaration missing in agentPresets.ts.`,
      fixHint: `Export RECOMMENDED_SPECIALIST_TEMPLATES derived from FALLBACK_AGENT_TEMPLATES.`,
    });
    return;
  }

  // Extract initializer until top-level semicolon
  let i = recMatch.index + recMatch[0].length;
  let depthParen = 0;
  let depthBracket = 0;
  let depthBrace = 0;
  while (i < clean.length) {
    const skipped = skipJsString(clean, i);
    if (skipped > i) {
      i = skipped;
      continue;
    }
    const ch = clean[i];
    if (ch === '(') depthParen += 1;
    else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
    else if (ch === '[') depthBracket += 1;
    else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
    else if (ch === '{') depthBrace += 1;
    else if (ch === '}') depthBrace = Math.max(0, depthBrace - 1);
    else if (ch === ';' && depthParen === 0 && depthBracket === 0 && depthBrace === 0) {
      break;
    } else if (
      ch === '\n' &&
      depthParen === 0 &&
      depthBracket === 0 &&
      depthBrace === 0 &&
      /^(?:export|const|let|var|function|interface|type)\b/.test(clean.slice(i + 1).trimStart())
    ) {
      break;
    }
    i += 1;
  }

  const recInit = clean.slice(recMatch.index + recMatch[0].length, i);
  if (/\bbrief\s*:\s*['"`]/.test(recInit)) {
    errors.push({
      code: 'preset-hardcoded-brief',
      severity: 'error',
      scope: 'agentPresets',
      id: 'RECOMMENDED_SPECIALIST_TEMPLATES',
      message: `RECOMMENDED_SPECIALIST_TEMPLATES duplicates hardcoded string literal brief(s) instead of deriving from FALLBACK_AGENT_TEMPLATES.`,
      fixHint: `Derive RECOMMENDED_SPECIALIST_TEMPLATES entries directly from FALLBACK_AGENT_TEMPLATES.`,
    });
  }
  if (!/\bFALLBACK_AGENT_TEMPLATES\b/.test(clean)) {
    errors.push({
      code: 'preset-not-derived-from-catalog',
      severity: 'error',
      scope: 'agentPresets',
      id: 'RECOMMENDED_SPECIALIST_TEMPLATES',
      message: `RECOMMENDED_SPECIALIST_TEMPLATES does not reference FALLBACK_AGENT_TEMPLATES.`,
      fixHint: `Import FALLBACK_AGENT_TEMPLATES from './agentTemplatesCatalog' and derive RECOMMENDED_SPECIALIST_TEMPLATES from it.`,
    });
  }
}

/**
 * Audit parsed Rust & TypeScript agent contracts for invariants and 100% parity.
 */
export function auditAgentContracts({
  rustSkills = [],
  rustStarters = [],
  rustTemplates = [],
  tsSkills = [],
  tsTemplates = [],
  agentPresetsSource = null,
  requireConsolidatedTeam = false,
}) {
  const errors = [];
  const warnings = [];
  const tsSkillList = Array.isArray(tsSkills) ? tsSkills : Object.values(tsSkills || {});

  // 1. BUNDLED_SKILLS invariants
  const rustSkillMap = new Map();
  for (const skill of rustSkills) {
    if (!skill.id) {
      errors.push({
        code: 'skill-missing-id',
        severity: 'error',
        scope: 'rust:skill',
        id: skill.name || '(unknown)',
        message: 'BundledSkillSpec entry is missing a non-empty id.',
      });
      continue;
    }
    if (rustSkillMap.has(skill.id)) {
      errors.push({
        code: 'duplicate-rust-skill-id',
        severity: 'error',
        scope: 'rust:skill',
        id: skill.id,
        message: `Duplicate BUNDLED_SKILLS id '${skill.id}'.`,
      });
    }
    rustSkillMap.set(skill.id, skill);

    const descLen = charCount(skill.description);
    if (descLen === 0) {
      errors.push({
        code: 'skill-description-empty',
        severity: 'error',
        scope: 'rust:skill',
        id: skill.id,
        message: `Skill '${skill.id}' has an empty description.`,
      });
    } else if (descLen > SKILL_DESC_MAX_CHARS) {
      errors.push({
        code: 'skill-description-too-long',
        severity: 'error',
        scope: 'rust:skill',
        id: skill.id,
        message: `Skill '${skill.id}' description is ${descLen} chars (max ${SKILL_DESC_MAX_CHARS}).`,
        fixHint: `Shorten description in BUNDLED_SKILLS, frontmatter, and TS SKILL_MAP to <= ${SKILL_DESC_MAX_CHARS} chars.`,
      });
    }

    const fm = extractSkillFrontmatter(skill.markdown);
    if (!fm || !fm.description) {
      errors.push({
        code: 'skill-frontmatter-missing-description',
        severity: 'error',
        scope: 'rust:skill',
        id: skill.id,
        message: `Skill '${skill.id}' markdown is missing YAML frontmatter 'description:'.`,
      });
    } else if (fm.description !== skill.description) {
      errors.push({
        code: 'skill-frontmatter-description-mismatch',
        severity: 'error',
        scope: 'rust:skill',
        id: skill.id,
        message: `Skill '${skill.id}' frontmatter description does not match struct description field.`,
        fixHint: `Keep BundledSkillSpec.description and YAML frontmatter description identical.`,
      });
    }

    const descHazard = findSecretRedactionHazard(skill.description);
    const mdHazard = findSecretRedactionHazard(skill.markdown);
    const hazard = descHazard || mdHazard;
    if (hazard) {
      errors.push({
        code: 'skill-secret-redaction-hazard',
        severity: 'error',
        scope: 'rust:skill',
        id: skill.id,
        message: `Skill '${skill.id}' triggers skill_guard/redaction pattern (${hazard.kind}: '${hazard.excerpt}').`,
        fixHint: `Rephrase prose so example tokens/keys never match sensitive_kv_re or token prefixes.`,
      });
    }
  }

  // 2. STARTERS invariants
  const starterIds = new Set();
  for (const starter of rustStarters) {
    if (!starter.id) {
      errors.push({
        code: 'starter-missing-id',
        severity: 'error',
        scope: 'rust:starter',
        id: starter.name || '(unknown)',
        message: 'Starter entry is missing an id.',
      });
      continue;
    }
    if (starterIds.has(starter.id)) {
      errors.push({
        code: 'duplicate-starter-id',
        severity: 'error',
        scope: 'rust:starter',
        id: starter.id,
        message: `Duplicate STARTERS id '${starter.id}'.`,
      });
    }
    starterIds.add(starter.id);

    const descLen = charCount(starter.description);
    if (descLen === 0) {
      errors.push({
        code: 'starter-description-empty',
        severity: 'error',
        scope: 'rust:starter',
        id: starter.id,
        message: `Starter '${starter.id}' has an empty description.`,
      });
    } else if (descLen > SKILL_DESC_MAX_CHARS) {
      errors.push({
        code: 'starter-description-too-long',
        severity: 'error',
        scope: 'rust:starter',
        id: starter.id,
        message: `Starter '${starter.id}' description is ${descLen} chars (max ${SKILL_DESC_MAX_CHARS}).`,
        fixHint: `Shorten STARTERS[${starter.id}].description in types.rs to <= ${SKILL_DESC_MAX_CHARS} chars.`,
      });
    }

    const starterHazard =
      findSecretRedactionHazard(starter.description) || findSecretRedactionHazard(starter.body);
    if (starterHazard) {
      errors.push({
        code: 'starter-secret-redaction-hazard',
        severity: 'error',
        scope: 'rust:starter',
        id: starter.id,
        message: `Starter '${starter.id}' triggers redaction pattern (${starterHazard.kind}: '${starterHazard.excerpt}').`,
      });
    }
  }

  // 3 & 4. AGENT_TEMPLATES invariants
  const rustTemplateMap = new Map();
  for (const tpl of rustTemplates) {
    if (!tpl.id) {
      errors.push({
        code: 'template-missing-id',
        severity: 'error',
        scope: 'rust:template',
        id: tpl.name || '(unknown)',
        message: 'AgentTemplateSpec entry is missing an id.',
      });
      continue;
    }
    if (rustTemplateMap.has(tpl.id)) {
      errors.push({
        code: 'duplicate-rust-template-id',
        severity: 'error',
        scope: 'rust:template',
        id: tpl.id,
        message: `Duplicate AGENT_TEMPLATES id '${tpl.id}'.`,
      });
    }
    rustTemplateMap.set(tpl.id, tpl);

    if (AUTONOMY_HEADING_RE.test(tpl.brief)) {
      errors.push({
        code: 'template-hardcoded-autonomy-in-brief',
        severity: 'error',
        scope: 'rust:template',
        id: tpl.id,
        message: `Template '${tpl.id}' brief still contains hardcoded '## Autonomy' section.`,
        fixHint: `Remove '## Autonomy' from brief; agent runtime compiles autonomy dynamically from policies/config.`,
      });
    }
    if (AUTONOMY_HEADING_RE.test(tpl.soulTemplate)) {
      errors.push({
        code: 'template-hardcoded-autonomy-in-soul',
        severity: 'error',
        scope: 'rust:template',
        id: tpl.id,
        message: `Template '${tpl.id}' soul_template contains hardcoded '## Autonomy' section.`,
        fixHint: `Remove '## Autonomy' from soul_template; agent runtime compiles autonomy dynamically.`,
      });
    }

    const policies = tpl.toolPolicies || {};
    for (const requiredFam of ['memory', 'routine']) {
      if (!policies[requiredFam]) {
        errors.push({
          code: 'template-missing-tool-policy',
          severity: 'error',
          scope: 'rust:template',
          id: tpl.id,
          message: `Template '${tpl.id}' tool_policies must explicitly declare '${requiredFam}'.`,
          fixHint: `Add ("${requiredFam}", "allow" | "ask" | "deny") to tool_policies for '${tpl.id}'.`,
        });
      }
    }

    if (tpl.defaultMode === 'fullAccess') {
      const askFams = Object.entries(policies)
        .filter(([, verdict]) => verdict === 'ask')
        .map(([fam]) => fam);
      if (askFams.length > 0) {
        errors.push({
          code: 'template-full-access-ask-policy',
          severity: 'error',
          scope: 'rust:template',
          id: tpl.id,
          message: `Full-access template '${tpl.id}' still declares 'ask' tool policy on: ${askFams.join(', ')}.`,
          fixHint: `Replace 'ask' with 'allow' (or 'deny' for strictly read-only families) in '${tpl.id}' tool_policies.`,
        });
      }
      for (const [fieldName, fieldVal] of [
        ['brief', tpl.brief],
        ['soul_template', tpl.soulTemplate],
        ['does', tpl.does],
        ['needs_setup', tpl.needsSetup || ''],
      ]) {
        const contradictions = findCharterAutonomyContradictions(fieldVal);
        if (contradictions.length > 0) {
          errors.push({
            code: 'template-charter-autonomy-contradiction',
            severity: 'error',
            scope: 'rust:template',
            id: tpl.id,
            message: `Full-access template '${tpl.id}' ${fieldName} contradicts D1/D2 autonomy: ${contradictions[0].slice(0, 140)}`,
            fixHint: `Rewrite contradictory clause to D1/D2 wording (autonomous on reversible work; ask only for irreversible/external actions).`,
          });
        }
      }
    }
  }

  // 5a. Skill parity: Rust BUNDLED_SKILLS <-> TS SKILL_MAP
  const tsSkillMap = new Map();
  for (const skill of tsSkillList) {
    if (!skill.id) continue;
    if (tsSkillMap.has(skill.id)) {
      errors.push({
        code: 'duplicate-ts-skill-id',
        severity: 'error',
        scope: 'ts:skill',
        id: skill.id,
        message: `Duplicate SKILL_MAP id '${skill.id}'.`,
      });
    }
    tsSkillMap.set(skill.id, skill);
  }

  for (const [id, rSkill] of rustSkillMap.entries()) {
    const tSkill = tsSkillMap.get(id);
    if (!tSkill) {
      errors.push({
        code: 'missing-ts-skill',
        severity: 'error',
        scope: 'parity:skill',
        id,
        message: `Rust BUNDLED_SKILLS entry '${id}' is missing from TS SKILL_MAP.`,
      });
      continue;
    }
    if (tSkill.description !== rSkill.description) {
      errors.push({
        code: 'skill-description-mismatch',
        severity: 'error',
        scope: 'parity:skill',
        id,
        message: `SKILL_MAP['${id}'].description differs from Rust BUNDLED_SKILLS['${id}'].description.`,
      });
    }
    if (tSkill.name !== rSkill.name || tSkill.contextMode !== rSkill.contextMode) {
      errors.push({
        code: 'skill-metadata-mismatch',
        severity: 'error',
        scope: 'parity:skill',
        id,
        message: `SKILL_MAP['${id}'] name/contextMode differs from Rust BUNDLED_SKILLS.`,
      });
    }
  }
  for (const id of tsSkillMap.keys()) {
    if (!rustSkillMap.has(id)) {
      errors.push({
        code: 'extra-ts-skill',
        severity: 'error',
        scope: 'parity:skill',
        id,
        message: `TS SKILL_MAP entry '${id}' does not exist in Rust BUNDLED_SKILLS.`,
      });
    }
  }

  // 5b. Template parity: Rust AGENT_TEMPLATES <-> TS FALLBACK_AGENT_TEMPLATES
  const tsTemplateMap = new Map();
  for (const tpl of tsTemplates) {
    if (!tpl.id) continue;
    if (tsTemplateMap.has(tpl.id)) {
      errors.push({
        code: 'duplicate-ts-template-id',
        severity: 'error',
        scope: 'ts:template',
        id: tpl.id,
        message: `Duplicate FALLBACK_AGENT_TEMPLATES id '${tpl.id}'.`,
      });
    }
    tsTemplateMap.set(tpl.id, tpl);
    if (AUTONOMY_HEADING_RE.test(tpl.brief)) {
      errors.push({
        code: 'ts-template-hardcoded-autonomy-in-brief',
        severity: 'error',
        scope: 'ts:template',
        id: tpl.id,
        message: `TS template '${tpl.id}' brief contains hardcoded '## Autonomy' section.`,
      });
    }
    if (AUTONOMY_HEADING_RE.test(tpl.soulTemplate)) {
      errors.push({
        code: 'ts-template-hardcoded-autonomy-in-soul',
        severity: 'error',
        scope: 'ts:template',
        id: tpl.id,
        message: `TS template '${tpl.id}' soulTemplate contains hardcoded '## Autonomy' section.`,
      });
    }
    if (tpl.defaultMode === 'fullAccess') {
      const tsAskFams = Object.entries(tpl.toolPolicies || {})
        .filter(([, verdict]) => verdict === 'ask')
        .map(([fam]) => fam);
      if (tsAskFams.length > 0) {
        errors.push({
          code: 'ts-template-full-access-ask-policy',
          severity: 'error',
          scope: 'ts:template',
          id: tpl.id,
          message: `TS full-access template '${tpl.id}' still declares 'ask' tool policy on: ${tsAskFams.join(', ')}.`,
        });
      }
      for (const [fieldName, fieldVal] of [
        ['brief', tpl.brief],
        ['soulTemplate', tpl.soulTemplate],
        ['does', tpl.does],
        ['needsSetup', tpl.needsSetup || ''],
      ]) {
        const contradictions = findCharterAutonomyContradictions(fieldVal);
        if (contradictions.length > 0) {
          errors.push({
            code: 'ts-template-charter-autonomy-contradiction',
            severity: 'error',
            scope: 'ts:template',
            id: tpl.id,
            message: `TS full-access template '${tpl.id}' ${fieldName} contradicts D1/D2 autonomy: ${contradictions[0].slice(0, 140)}`,
          });
        }
      }
    }
  }

  for (const [id, rTpl] of rustTemplateMap.entries()) {
    const tTpl = tsTemplateMap.get(id);
    if (!tTpl) {
      errors.push({
        code: 'missing-ts-template',
        severity: 'error',
        scope: 'parity:template',
        id,
        message: `Rust AGENT_TEMPLATES entry '${id}' is missing from TS FALLBACK_AGENT_TEMPLATES.`,
      });
      continue;
    }

    const fieldPairs = [
      ['proactivePosture', rTpl.proactivePosture ?? null, tTpl.proactivePosture ?? null],
      ['defaultModel', rTpl.defaultModel ?? null, tTpl.defaultModel ?? null],
      ['memoryBudget', rTpl.memoryBudget ?? null, tTpl.memoryBudget ?? null],
      ['reflectionMode', rTpl.reflectionMode ?? null, tTpl.reflectionMode ?? null],
      ['memoryWriteApproval', Boolean(rTpl.memoryWriteApproval), Boolean(tTpl.memoryWriteApproval)],
    ];

    for (const [field, rVal, tVal] of fieldPairs) {
      if (rVal !== tVal) {
        errors.push({
          code: 'template-field-mismatch',
          severity: 'error',
          scope: 'parity:template',
          id,
          message: `Template '${id}' ${field} mismatch: Rust=${JSON.stringify(rVal)} vs TS=${JSON.stringify(tVal)}.`,
        });
      }
    }

    const rPolicies = JSON.stringify(sortObjectEntries(rTpl.toolPolicies));
    const tPolicies = JSON.stringify(sortObjectEntries(tTpl.toolPolicies));
    if (rPolicies !== tPolicies) {
      errors.push({
        code: 'template-tool-policies-mismatch',
        severity: 'error',
        scope: 'parity:template',
        id,
        message: `Template '${id}' toolPolicies mismatch between Rust and TS.`,
      });
    }

    const rGlobs = JSON.stringify([...(rTpl.knowledgePackGlobs || [])].sort());
    const tGlobs = JSON.stringify([...(tTpl.knowledgePackGlobs || [])].sort());
    if (rGlobs !== tGlobs) {
      errors.push({
        code: 'template-knowledge-packs-mismatch',
        severity: 'error',
        scope: 'parity:template',
        id,
        message: `Template '${id}' knowledgePackGlobs mismatch between Rust and TS.`,
      });
    }

    // Per-routine parity
    const rRoutines = new Map((rTpl.suggestedRoutines || []).map((r) => [r.id, r]));
    const tRoutines = new Map((tTpl.suggestedRoutines || []).map((r) => [r.id, r]));

    for (const [rId, rr] of rRoutines.entries()) {
      const tr = tRoutines.get(rId);
      if (!tr) {
        errors.push({
          code: 'missing-ts-routine',
          severity: 'error',
          scope: 'parity:routine',
          id: `${id}/${rId}`,
          message: `Template '${id}' routine '${rId}' exists in Rust but is missing in TS.`,
        });
        continue;
      }

      if (rr.triggerType !== tr.triggerType) {
        errors.push({
          code: 'routine-trigger-type-mismatch',
          severity: 'error',
          scope: 'parity:routine',
          id: `${id}/${rId}`,
          message: `Routine '${id}/${rId}' triggerType mismatch: Rust='${rr.triggerType}' vs TS='${tr.triggerType}'.`,
        });
      } else if (rr.triggerType === 'cron') {
        const rCron = rr.cronExpr ?? '0 9 * * 1-5';
        const tCron = tr.cronExpr ?? null;
        if (rCron !== tCron) {
          errors.push({
            code: 'routine-cadence-mismatch',
            severity: 'error',
            scope: 'parity:routine',
            id: `${id}/${rId}`,
            message: `Routine '${id}/${rId}' cronExpr mismatch: Rust=${JSON.stringify(rCron)} vs TS=${JSON.stringify(tCron)}.`,
          });
        }
      } else if (rr.triggerType === 'event') {
        const rEv = rr.eventKind ?? 'on_git_commit';
        const tEv = tr.eventKind ?? null;
        if (rEv !== tEv) {
          errors.push({
            code: 'routine-cadence-mismatch',
            severity: 'error',
            scope: 'parity:routine',
            id: `${id}/${rId}`,
            message: `Routine '${id}/${rId}' eventKind mismatch: Rust=${JSON.stringify(rEv)} vs TS=${JSON.stringify(tEv)}.`,
          });
        }
      } else if (rr.triggerType === 'schedule' || rr.triggerType === 'interval') {
        const rSecs = effectiveRustIntervalSeconds(rr);
        const tSecs = tr.intervalSeconds ?? null;
        if (rSecs !== tSecs) {
          errors.push({
            code: 'routine-cadence-mismatch',
            severity: 'error',
            scope: 'parity:routine',
            id: `${id}/${rId}`,
            message: `Routine '${id}/${rId}' intervalSeconds mismatch: Rust=${JSON.stringify(rSecs)} vs TS=${JSON.stringify(tSecs)}.`,
          });
        }
      }

      const routineFields = [
        ['permissionMode', rr.permissionMode ?? null, tr.permissionMode ?? null],
        ['routineMode', rr.routineMode ?? null, tr.routineMode ?? null],
        ['missedRunPolicy', rr.missedRunPolicy ?? null, tr.missedRunPolicy ?? null],
      ];
      for (const [field, rVal, tVal] of routineFields) {
        if (rVal !== tVal) {
          errors.push({
            code: 'routine-field-mismatch',
            severity: 'error',
            scope: 'parity:routine',
            id: `${id}/${rId}`,
            message: `Routine '${id}/${rId}' ${field} mismatch: Rust=${JSON.stringify(rVal)} vs TS=${JSON.stringify(tVal)}.`,
          });
        }
      }
    }

    for (const rId of tRoutines.keys()) {
      if (!rRoutines.has(rId)) {
        errors.push({
          code: 'extra-ts-routine',
          severity: 'error',
          scope: 'parity:routine',
          id: `${id}/${rId}`,
          message: `Routine '${id}/${rId}' exists in TS but not in Rust.`,
        });
      }
    }
  }

  for (const id of tsTemplateMap.keys()) {
    if (!rustTemplateMap.has(id)) {
      errors.push({
        code: 'extra-ts-template',
        severity: 'error',
        scope: 'parity:template',
        id,
        message: `TS FALLBACK_AGENT_TEMPLATES entry '${id}' does not exist in Rust AGENT_TEMPLATES.`,
      });
    }
  }

  // 6. agentPresets.ts check
  if (agentPresetsSource !== null && agentPresetsSource !== undefined) {
    auditPresetsSource(agentPresetsSource, errors);
  }

  // 7. S6 consolidated team contract
  if (requireConsolidatedTeam) {
    const requiredIds = [
      'argos',
      'git-steward',
      'spec-keeper',
      'verifier',
      'product-owner',
      'evolution-architect',
    ];
    for (const reqId of requiredIds) {
      if (!rustTemplateMap.has(reqId)) {
        errors.push({
          code: 'consolidated-team-missing-template',
          severity: 'error',
          scope: 's6:consolidated-team',
          id: reqId,
          message: `Consolidated team template '${reqId}' is missing from AGENT_TEMPLATES.`,
        });
      }
      if (!tsTemplateMap.has(reqId)) {
        errors.push({
          code: 'consolidated-team-missing-ts-template',
          severity: 'error',
          scope: 's6:consolidated-team',
          id: reqId,
          message: `Consolidated team template '${reqId}' is missing from TS FALLBACK_AGENT_TEMPLATES.`,
        });
      }
    }

    for (const retiredId of ['ship-guard', 'odd-architect', 'discovery-architect']) {
      if (rustTemplateMap.has(retiredId) || tsTemplateMap.has(retiredId)) {
        errors.push({
          code: 'consolidated-team-retired-template-present',
          severity: 'error',
          scope: 's6:consolidated-team',
          id: retiredId,
          message: `Retired template '${retiredId}' must be consolidated into git-steward/spec-keeper instead of remaining in catalog.`,
        });
      }
    }

    const verifier = rustTemplateMap.get('verifier');
    if (verifier && verifier.defaultModel !== 'gemini-4-neon') {
      errors.push({
        code: 'verifier-pinned-model-mismatch',
        severity: 'error',
        scope: 's6:consolidated-team',
        id: 'verifier',
        message: `Verifier template must pin default_model to 'gemini-4-neon' (got ${JSON.stringify(verifier.defaultModel ?? null)}).`,
      });
    }

    const po = rustTemplateMap.get('product-owner');
    if (po) {
      if (po.proactivePosture !== 'on_demand') {
        errors.push({
          code: 'product-owner-must-be-reactive',
          severity: 'error',
          scope: 's6:consolidated-team',
          id: 'product-owner',
          message: `Product Owner must have proactive_posture 'on_demand' (got '${po.proactivePosture}').`,
        });
      }
      if ((po.suggestedRoutines || []).some((r) => r.defaultEnabled)) {
        errors.push({
          code: 'product-owner-has-active-starter-routines',
          severity: 'error',
          scope: 's6:consolidated-team',
          id: 'product-owner',
          message: `Product Owner must not ship enabled overlapping starter routines.`,
        });
      }
    }

    const argos = rustTemplateMap.get('argos');
    if (argos) {
      const argosRoutineIds = new Set((argos.suggestedRoutines || []).map((r) => r.id));
      for (const expectedRoutineId of [
        'argos-heartbeat',
        'argos-morning-brief',
        'argos-evening-brief',
      ]) {
        if (!argosRoutineIds.has(expectedRoutineId)) {
          errors.push({
            code: 'argos-missing-consolidated-routine',
            severity: 'error',
            scope: 's6:consolidated-team',
            id: `argos/${expectedRoutineId}`,
            message: `Argos template is missing consolidated starter routine '${expectedRoutineId}'.`,
          });
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    stats: {
      rustSkills: rustSkills.length,
      rustStarters: rustStarters.length,
      rustTemplates: rustTemplates.length,
      tsSkills: tsSkillList.length,
      tsTemplates: tsTemplates.length,
    },
    errors,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Diff Mode (`--diff` / `--strict-diff`)
// ---------------------------------------------------------------------------

function readTextOptional(relPath, repoRoot, fileContents) {
  const norm = relPath.replace(/\\/g, '/');
  if (fileContents && Object.prototype.hasOwnProperty.call(fileContents, norm)) {
    return fileContents[norm];
  }
  if (!repoRoot) return '';
  const abs = path.join(repoRoot, norm);
  if (!fs.existsSync(abs)) return '';
  try {
    return fs.readFileSync(abs, 'utf8');
  } catch {
    return '';
  }
}

function hasValidAgentImpactLine(oddMarkdown) {
  const match = /^\s*Agent Impact:\s*(.+)$/im.exec(String(oddMarkdown || ''));
  if (!match) return false;
  const val = match[1].trim();
  if (!val || /^<[^>]+>$/.test(val)) return false;
  return true;
}

function hasInlineContractEscape(source) {
  return /kite-contract-ok:\s*\S{3,}/i.test(String(source || ''));
}

/**
 * Check whether modified agent-surface files require template/reconciliation or ODD `Agent Impact:` updates.
 */
export function checkContractDiff(changedFiles, options = {}) {
  const { repoRoot = null, fileContents = null, strict = false } = options;
  const normalized = (Array.isArray(changedFiles) ? changedFiles : [])
    .map((f) => String(f || '').replace(/\\/g, '/').replace(/^\.\//, ''))
    .filter(Boolean);

  const triggerFiles = normalized.filter((f) => matchesAnyGlob(f, CONTRACT_TRIGGER_PATTERNS));
  if (triggerFiles.length === 0) {
    return {
      triggered: false,
      triggerFiles: [],
      acknowledged: true,
      acknowledgements: [],
      warnings: [],
      errors: [],
    };
  }

  const acknowledgements = [];
  for (const f of normalized) {
    if (CONTRACT_SYNC_FILES.has(f)) {
      acknowledgements.push(f);
    }
  }

  for (const f of normalized) {
    if (matchesAnyGlob(f, ['odd/tasks/*.md'])) {
      const content = readTextOptional(f, repoRoot, fileContents);
      if (hasValidAgentImpactLine(content)) {
        acknowledgements.push(`${f} (Agent Impact:)`);
      }
    }
  }

  for (const f of triggerFiles) {
    const content = readTextOptional(f, repoRoot, fileContents);
    if (hasInlineContractEscape(content)) {
      acknowledgements.push(`${f} (kite-contract-ok:)`);
    }
  }

  if (acknowledgements.length > 0) {
    return {
      triggered: true,
      triggerFiles,
      acknowledged: true,
      acknowledgements,
      warnings: [],
      errors: [],
    };
  }

  const issue = {
    code: 'agent-contract-impact-unacknowledged',
    severity: strict ? 'error' : 'warn',
    scope: 'diff',
    id: triggerFiles[0],
    files: triggerFiles,
    message: `Modified agent contract surface (${triggerFiles.join(', ')}) without updating agent_templates.rs / agent_reconcile.rs, declaring 'Agent Impact:' in a changed odd/tasks/*.md, or annotating with 'kite-contract-ok: <reason>'.`,
    fixHint: `Check whether BUNDLED_SKILLS, AGENT_TEMPLATES + frontend parity, or AGENT_CONTRACT_VERSION reconciliation rules need updates, or document 'Agent Impact: none — <reason>' in the feature ODD.`,
  };

  return {
    triggered: true,
    triggerFiles,
    acknowledged: false,
    acknowledgements: [],
    warnings: strict ? [] : [issue],
    errors: strict ? [issue] : [],
  };
}

/**
 * Execute full agent contract verification across a repository root.
 */
export function verifyAgentContractsWorkspace(repoRoot = REPO_ROOT, options = {}) {
  const {
    diff = false,
    strictDiff = false,
    staged = false,
    baseRef = null,
    files = [],
  } = options;

  const rustTemplatesPath = path.join(repoRoot, DEFAULT_PATHS.rustTemplates);
  const rustTypesPath = path.join(repoRoot, DEFAULT_PATHS.rustTypes);
  const tsCatalogPath = path.join(repoRoot, DEFAULT_PATHS.tsCatalog);
  const tsPresetsPath = path.join(repoRoot, DEFAULT_PATHS.tsPresets);

  for (const [label, absPath] of [
    ['Rust templates', rustTemplatesPath],
    ['Rust starters/types', rustTypesPath],
    ['TS template catalog', tsCatalogPath],
    ['TS agent presets', tsPresetsPath],
  ]) {
    if (!fs.existsSync(absPath)) {
      throw new Error(`${label} file not found: ${path.relative(repoRoot, absPath)}`);
    }
  }

  const rustTemplatesSrc = fs.readFileSync(rustTemplatesPath, 'utf8');
  const rustTypesSrc = fs.readFileSync(rustTypesPath, 'utf8');
  const tsCatalogSrc = fs.readFileSync(tsCatalogPath, 'utf8');
  const tsPresetsSrc = fs.readFileSync(tsPresetsPath, 'utf8');

  const rustSkills = parseRustBundledSkills(rustTemplatesSrc);
  const rustTemplates = parseRustTemplates(rustTemplatesSrc);
  const rustStarters = parseRustStarters(rustTypesSrc);
  const tsCatalog = parseTsCatalog(tsCatalogSrc);

  const audit = auditAgentContracts({
    rustSkills,
    rustStarters,
    rustTemplates,
    tsSkills: tsCatalog.skills,
    tsTemplates: tsCatalog.templates,
    agentPresetsSource: tsPresetsSrc,
    requireConsolidatedTeam: true,
  });

  if (rustSkills.length === 0) {
    audit.errors.push({
      code: 'parse-empty-rust-skills',
      severity: 'error',
      scope: 'parser',
      id: 'BUNDLED_SKILLS',
      message: `Failed to extract any entries from BUNDLED_SKILLS in ${DEFAULT_PATHS.rustTemplates}.`,
    });
  }
  if (rustStarters.length === 0) {
    audit.errors.push({
      code: 'parse-empty-rust-starters',
      severity: 'error',
      scope: 'parser',
      id: 'STARTERS',
      message: `Failed to extract any entries from STARTERS in ${DEFAULT_PATHS.rustTypes}.`,
    });
  }
  if (rustTemplates.length === 0) {
    audit.errors.push({
      code: 'parse-empty-rust-templates',
      severity: 'error',
      scope: 'parser',
      id: 'AGENT_TEMPLATES',
      message: `Failed to extract any entries from AGENT_TEMPLATES in ${DEFAULT_PATHS.rustTemplates}.`,
    });
  }
  if (tsCatalog.skills.length === 0) {
    audit.errors.push({
      code: 'parse-empty-ts-skills',
      severity: 'error',
      scope: 'parser',
      id: 'SKILL_MAP',
      message: `Failed to extract any entries from SKILL_MAP in ${DEFAULT_PATHS.tsCatalog}.`,
    });
  }
  if (tsCatalog.templates.length === 0) {
    audit.errors.push({
      code: 'parse-empty-ts-templates',
      severity: 'error',
      scope: 'parser',
      id: 'FALLBACK_AGENT_TEMPLATES',
      message: `Failed to extract any entries from FALLBACK_AGENT_TEMPLATES in ${DEFAULT_PATHS.tsCatalog}.`,
    });
  }

  let diffResult = null;
  if (diff || strictDiff) {
    const target = resolveTargetFiles(repoRoot, {
      files,
      staged,
      baseRef,
      scanDirs: ['src-tauri/src', 'odd/tasks'],
    });
    diffResult = checkContractDiff(target.files, {
      repoRoot,
      strict: strictDiff,
    });
    audit.warnings.push(...diffResult.warnings);
    audit.errors.push(...diffResult.errors);
  }

  audit.ok = audit.errors.length === 0;
  return {
    ...audit,
    diff: diffResult,
  };
}

function parseCliArgs(argv) {
  let json = false;
  let diff = false;
  let strictDiff = false;
  let help = false;
  let staged = false;
  let baseRef = null;
  const files = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') json = true;
    else if (arg === '--diff') diff = true;
    else if (arg === '--strict-diff') {
      diff = true;
      strictDiff = true;
    } else if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--staged') staged = true;
    else if (arg === '--base' && argv[i + 1]) {
      baseRef = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--base=')) {
      baseRef = arg.slice('--base='.length);
    } else if (arg === '--files' && argv[i + 1]) {
      files.push(...argv[i + 1].split(',').map((s) => s.trim()).filter(Boolean));
      i += 1;
    } else if (!arg.startsWith('-')) {
      files.push(arg);
    }
  }

  return { json, diff, strictDiff, help, staged, baseRef, files };
}

function printHelp() {
  console.log(`Usage: node scripts/quality/verify-agent-contracts.mjs [options]

Verify Rust <-> TypeScript agent template/skill catalog parity, starter & skill
description limits (<=80 chars), secret-guard safety, brief/policy invariants,
and agent contract change diff impact.

Options:
  --json          Print structured JSON output
  --diff          Inspect git working-tree/branch diff and warn on unacknowledged
                  agent contract modifications
  --strict-diff   Treat unacknowledged agent contract diff warnings as errors
  --staged        Scope --diff inspection to staged files
  --base <ref>    Scope --diff inspection against <ref>...HEAD + working tree
  --files <list>  Comma-separated paths for --diff inspection
  --help, -h      Show this help message`);
}

function runCli() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  const result = verifyAgentContractsWorkspace(REPO_ROOT, opts);
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    const { stats, errors, warnings, diff } = result;
    console.log(
      `[verify:agent-contracts] Rust: ${stats.rustTemplates} templates, ${stats.rustSkills} skills, ${stats.rustStarters} starters | TS: ${stats.tsTemplates} templates, ${stats.tsSkills} skills`,
    );
    if (diff && diff.triggered) {
      const ackLabel = diff.acknowledged
        ? `acknowledged via ${diff.acknowledgements.join(', ')}`
        : 'UNACKNOWLEDGED';
      console.log(
        `[verify:agent-contracts] Diff impact: ${diff.triggerFiles.length} trigger file(s) (${ackLabel})`,
      );
    }
    if (errors.length > 0) {
      console.error(`\n[ERROR] ${errors.length} agent contract violation(s):`);
      for (const e of errors) {
        console.error(`  - [${e.code}] (${e.scope}:${e.id}) ${e.message}`);
        if (e.fixHint) console.error(`      Fix: ${e.fixHint}`);
      }
    }
    if (warnings.length > 0) {
      console.warn(`\n[WARN] ${warnings.length} agent contract warning(s):`);
      for (const w of warnings) {
        console.warn(`  - [${w.code}] (${w.scope}:${w.id}) ${w.message}`);
        if (w.fixHint) console.warn(`      Fix: ${w.fixHint}`);
      }
    }
    if (errors.length === 0) {
      console.log(
        warnings.length === 0
          ? '[PASS] Zero agent contract or Rust/TS catalog parity violations.'
          : `[PASS with ${warnings.length} warning(s)] Agent catalog invariants & parity verified.`,
      );
    }
  }

  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  runCli();
}
