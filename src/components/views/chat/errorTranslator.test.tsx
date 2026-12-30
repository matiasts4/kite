import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n/core';
import {
  classifyChatErrorCategory,
  isNetworkRelatedError,
  translateChatError,
} from './errorTranslator';
import { ChatErrorCard } from './ChatErrorCard';

describe('errorTranslator & ChatErrorCard', () => {
  afterEach(() => {
    resetAppLocaleForTests('en');
  });

  it('classifies Antigravity dial tcp timeouts, 503 unavailable, and stream interruptions', () => {
    const timeoutRaw =
      'API error (attempt 3): request failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent": dial tcp 142.250.79.10:443: i/o timeout';
    const unavailableRaw =
      'rpc error: code = Unavailable desc = UNAVAILABLE (code 503): upstream connect error';
    const streamRaw =
      'The stream was interrupted: wsarecv: An existing connection was forcibly closed by the remote host';

    expect(classifyChatErrorCategory(timeoutRaw)).toBe('network_lost');
    expect(classifyChatErrorCategory(unavailableRaw)).toBe('provider_unavailable');
    expect(classifyChatErrorCategory(streamRaw)).toBe('network_lost');
    expect(isNetworkRelatedError(timeoutRaw)).toBe(true);
    expect(isNetworkRelatedError(unavailableRaw)).toBe(true);

    const en = translateChatError({ rawMessage: timeoutRaw, locale: 'en' });
    expect(en.headline).toBe('Connection interrupted');
    expect(en.isTranslated).toBe(true);
    expect(en.canRetry).toBe(true);

    const es = translateChatError({ rawMessage: timeoutRaw, locale: 'es' });
    expect(es.headline).toBe('Se perdió la conexión');
    expect(es.summary).toContain('Comprueba tu acceso a internet');
  });

  it('renders human-friendly headline with collapsible technical details and retry button', () => {
    setAppLocale('es');
    const onRetry = vi.fn();
    const raw =
      'API error (attempt 2): request failed: Post "https://api.example.test/v1": dial tcp: i/o timeout';

    render(<ChatErrorCard message={raw} provider="antigravity" onRetry={onRetry} />);

    expect(screen.getByText('Se perdió la conexión')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-error-raw-details')).toBeNull();

    fireEvent.click(screen.getByTestId('chat-error-details-toggle'));
    expect(screen.getByTestId('chat-error-raw-details')).toHaveTextContent('dial tcp: i/o timeout');

    fireEvent.click(screen.getByTestId('chat-error-retry-btn'));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('preserves short plain error messages verbatim for direct readability', () => {
    render(<ChatErrorCard message="Permission denied by policy" />);
    expect(screen.getByText('Permission denied by policy')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-error-details-toggle')).toBeNull();
  });
});
