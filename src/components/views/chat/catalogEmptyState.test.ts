import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetAppLocaleForTests } from '../../../lib/i18n';
import { catalogEmptyMessage, providerStatusBadgeLabel } from './catalogEmptyState';

describe('catalog empty states', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });
  it('tells the person to open provider settings when nothing is installed', () => {
    expect(catalogEmptyMessage('missing-binary', 'Grok')).toBe('Open provider settings.');
    expect(catalogEmptyMessage('missing-binary', 'Grok', null, 'es')).toBe(
      'Abre la configuración del proveedor.',
    );
  });

  it('tells the person to sign in when the provider is installed and signed out', () => {
    expect(catalogEmptyMessage('signed-out', 'Grok')).toBe('Sign in.');
    expect(catalogEmptyMessage('signed-out', 'Grok', null, 'es')).toBe('Inicia sesión.');
  });

  it('says the program has not listed its models yet when the account is signed in', () => {
    expect(catalogEmptyMessage('empty', 'Grok')).toBe('The program has not listed its models yet.');
    expect(catalogEmptyMessage('empty', 'Grok', null, 'es')).toBe(
      'El programa aún no ha listado sus modelos.',
    );
    expect(providerStatusBadgeLabel('missing-binary', 'es')).toBe('No instalado');
  });
});
