export type CatalogEmptyKind = 'missing-binary' | 'too-old' | 'signed-out' | 'loading' | 'empty';

export interface CatalogEmptyVersionContext {
  minVersion?: string | null;
  detectedVersion?: string | null;
}

export function catalogEmptyMessage(
  kind: CatalogEmptyKind,
  provider: string,
  version?: CatalogEmptyVersionContext | null
): string {
  if (kind === 'missing-binary') return 'Open provider settings.';
  if (kind === 'too-old') {
    const label = provider.trim() || 'This provider CLI';
    const min = version?.minVersion?.trim() || '';
    const detected = version?.detectedVersion?.trim() || '';
    if (detected && min) {
      return `Upgrade ${label} (${detected} detected; requires ${min}+).`;
    }
    if (min) {
      return `Upgrade ${label} to version ${min} or newer.`;
    }
    if (detected) {
      return `Upgrade ${label} (${detected} is below the minimum supported version).`;
    }
    return `Upgrade ${label} to a newer CLI version.`;
  }
  if (kind === 'signed-out') return 'Sign in.';
  if (kind === 'loading') return 'The catalog is still loading.';
  return 'The program has not listed its models yet.';
}

export function classifyProviderStatus(status?: string | null): CatalogEmptyKind | 'ready' {
  if (status === 'ready' || status === 'missing-binary' || status === 'too-old' || status === 'signed-out') {
    return status;
  }
  return 'empty';
}

export function providerStatusBadgeLabel(
  status?: 'ready' | 'missing-binary' | 'too-old' | 'signed-out' | null
): string | null {
  if (status === 'missing-binary') return 'Not installed';
  if (status === 'too-old') return 'Update CLI';
  if (status === 'signed-out') return 'Sign in';
  return null;
}
