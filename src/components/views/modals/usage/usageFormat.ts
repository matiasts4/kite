export const PROVIDER_DISPLAY_LABELS: Record<string, string> = {
  claude: 'Claude Code',
  antigravity: 'Antigravity',
  codex: 'Codex',
  gemini: 'Gemini',
  cursor: 'Cursor',
  opencode: 'OpenCode',
  grok: 'Grok',
  droid: 'Droid',
  copilot: 'Copilot',
  deepseek: 'DeepSeek',
  qoder: 'Qoder',
  unknown: 'Other',
};

export function providerDisplayLabel(provider: string): string {
  const key = provider.trim().toLowerCase();
  return PROVIDER_DISPLAY_LABELS[key] || provider || 'Other';
}

export function compactTokenLabel(val: number): string {
  const n = Math.max(0, Number.isFinite(val) ? val : 0);
  const units: [number, string][] = [
    [1, ''],
    [1e3, 'k'],
    [1e6, 'M'],
    [1e9, 'B'],
  ];
  let r = 0;
  while (r + 1 < units.length && n >= units[r + 1][0]) {
    r += 1;
  }
  for (;;) {
    const [t, unit] = units[r] ?? [1, ''];
    const a = n / t;
    const o = t === 1 || a >= 100 ? Math.round(a) : Math.round(a * 10) / 10;
    if (o >= 1e3 && r + 1 < units.length) {
      r += 1;
      continue;
    }
    return `${o}${unit}`;
  }
}

export function formatPct(val: number, decimals = 1): string {
  if (!Number.isFinite(val) || val <= 0) return '0%';
  if (val < 0.1) return '<0.1%';
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(val * factor) / factor;
  return `${rounded % 1 === 0 ? rounded.toFixed(0) : rounded.toFixed(decimals)}%`;
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0s';
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) {
    return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  }
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
}

export function formatDateKey(d: Date): string {
  const m = `${d.getMonth() + 1}`.padStart(2, '0');
  const day = `${d.getDate()}`.padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

export function getPastDate(daysAgo: number): Date {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return d;
}

export function usageIntensity(val: number, max: number): number {
  if (val <= 0 || max <= 0) return 0;
  const ratio = val / max;
  if (ratio > 0.75) return 4;
  if (ratio > 0.45) return 3;
  if (ratio > 0.2) return 2;
  return 1;
}

export function isAutonomousOrigin(origin: string): boolean {
  return origin !== 'manual';
}
