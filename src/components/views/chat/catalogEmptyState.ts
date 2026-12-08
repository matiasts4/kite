import { getAppLocale, translate, type AppLocale } from '../../../lib/i18n';
import { chatViewCoreMessages } from '../../../lib/i18n/messages/chatViewCore';

export type CatalogEmptyKind = 'missing-binary' | 'too-old' | 'signed-out' | 'loading' | 'empty';

export interface CatalogEmptyVersionContext {
  minVersion?: string | null;
  detectedVersion?: string | null;
}

export function catalogEmptyMessage(
  kind: CatalogEmptyKind,
  provider: string,
  version?: CatalogEmptyVersionContext | null,
  locale: AppLocale = getAppLocale()
): string {
  if (kind === 'missing-binary') {
    return translate(chatViewCoreMessages, 'catalogMissingBinary', undefined, locale);
  }
  if (kind === 'too-old') {
    const label =
      provider.trim() || translate(chatViewCoreMessages, 'catalogProviderCliFallback', undefined, locale);
    const min = version?.minVersion?.trim() || '';
    const detected = version?.detectedVersion?.trim() || '';
    if (detected && min) {
      return translate(chatViewCoreMessages, 'catalogTooOldDetectedAndMin', { label, detected, min }, locale);
    }
    if (min) {
      return translate(chatViewCoreMessages, 'catalogTooOldMin', { label, min }, locale);
    }
    if (detected) {
      return translate(chatViewCoreMessages, 'catalogTooOldDetected', { label, detected }, locale);
    }
    return translate(chatViewCoreMessages, 'catalogTooOldGeneric', { label }, locale);
  }
  if (kind === 'signed-out') {
    return translate(chatViewCoreMessages, 'catalogSignedOut', undefined, locale);
  }
  if (kind === 'loading') {
    return translate(chatViewCoreMessages, 'catalogLoading', undefined, locale);
  }
  return translate(chatViewCoreMessages, 'catalogEmpty', undefined, locale);
}

export function classifyProviderStatus(status?: string | null): CatalogEmptyKind | 'ready' {
  if (status === 'ready' || status === 'missing-binary' || status === 'too-old' || status === 'signed-out') {
    return status;
  }
  return 'empty';
}

export function providerStatusBadgeLabel(
  status?: 'ready' | 'missing-binary' | 'too-old' | 'signed-out' | null,
  locale: AppLocale = getAppLocale()
): string | null {
  if (status === 'missing-binary') return translate(chatViewCoreMessages, 'badgeNotInstalled', undefined, locale);
  if (status === 'too-old') return translate(chatViewCoreMessages, 'badgeUpdateCli', undefined, locale);
  if (status === 'signed-out') return translate(chatViewCoreMessages, 'badgeSignIn', undefined, locale);
  return null;
}
