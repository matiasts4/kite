/**
 * Detects unchecked Rust `let _ = ...start_sidecar(...)` calls outside `#[cfg(test)]`
 * modules so core features never discard missing/disabled sidecar errors and reveal
 * broken UI panels.
 */

const CFG_TEST_RE = /^#\[\s*cfg\s*\(\s*test\s*\)\s*\]/;

export function findUncheckedSidecarStarts(cleanLines) {
  const findings = [];
  let braceDepth = 0;
  let pendingCfgTest = false;
  let cfgTestExitDepth = null;

  for (let i = 0; i < cleanLines.length; i += 1) {
    const line = cleanLines[i];
    const trimmed = line.trim();
    const depthAtStart = braceDepth;

    if (CFG_TEST_RE.test(trimmed)) {
      pendingCfgTest = true;
    }

    const inCfgTest = pendingCfgTest || cfgTestExitDepth !== null;
    if (!inCfgTest && /\blet\s+_\s*=/.test(line)) {
      let stmt = line;
      let endIdx = i;
      while (!stmt.includes(';') && endIdx + 1 < Math.min(cleanLines.length, i + 6)) {
        endIdx += 1;
        stmt += ` ${cleanLines[endIdx].trim()}`;
      }
      if (/\.start_sidecar\s*\(/.test(stmt) && !/\?\s*;/.test(stmt)) {
        findings.push({
          line: i + 1,
          detail: trimmed,
        });
      }
    }

    const codeOnly = line.replace(/"(?:\\.|[^"\\])*"/g, '""');
    for (const ch of codeOnly) {
      if (ch === '{') {
        if (pendingCfgTest && cfgTestExitDepth === null) {
          cfgTestExitDepth = depthAtStart;
          pendingCfgTest = false;
        }
        braceDepth += 1;
      } else if (ch === '}') {
        braceDepth = Math.max(0, braceDepth - 1);
        if (cfgTestExitDepth !== null && braceDepth <= cfgTestExitDepth) {
          cfgTestExitDepth = null;
        }
      }
    }
    if (pendingCfgTest && trimmed.endsWith(';')) {
      pendingCfgTest = false;
    }
  }

  return findings;
}

export function collectUncheckedSidecarFindings({
  cleanLines,
  rule,
  normalized,
  checkEscape,
  findings,
}) {
  const hits = findUncheckedSidecarStarts(cleanLines);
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
}
