import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { act, cleanup, render, screen, fireEvent } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../../lib/i18n';
import { ErrorBoundary } from './ErrorBoundary';

const ThrowingComponent: React.FC<{ shouldThrow?: boolean }> = ({ shouldThrow = true }) => {
  if (shouldThrow) {
    throw new Error('Test crash error');
  }
  return <div>Normal Content</div>;
};

describe('ErrorBoundary Component', () => {
  beforeEach(() => {
    localStorage.clear();
    resetAppLocaleForTests();
  });

  afterEach(() => {
    cleanup();
    resetAppLocaleForTests();
  });
  it('renders children when no error occurs', () => {
    render(
      <ErrorBoundary name="TestBoundary">
        <div>Child Content</div>
      </ErrorBoundary>
    );

    expect(screen.getByText('Child Content')).toBeInTheDocument();
  });

  it('renders default error fallback when a child throws', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

    render(
      <ErrorBoundary name="TestView">
        <ThrowingComponent />
      </ErrorBoundary>
    );

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByText('TestView failed to display')).toBeInTheDocument();
    expect(screen.getByText('Test crash error')).toBeInTheDocument();

    spy.mockRestore();
  });

  it('renders custom fallback when provided', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

    render(
      <ErrorBoundary fallback={<div data-testid="custom-fallback">Custom Error Message</div>}>
        <ThrowingComponent />
      </ErrorBoundary>
    );

    expect(screen.getByTestId('custom-fallback')).toBeInTheDocument();
    expect(screen.getByText('Custom Error Message')).toBeInTheDocument();

    spy.mockRestore();
  });

  it('allows retrying after an error by clicking Retry button', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

    render(
      <ErrorBoundary name="TestView">
        <ThrowingComponent />
      </ErrorBoundary>
    );

    const retryBtn = screen.getByRole('button', { name: 'Retry' });
    expect(retryBtn).toBeInTheDocument();

    fireEvent.click(retryBtn);

    spy.mockRestore();
  });

  it('switches fallback heading and Retry button live between en and es', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

    render(
      <ErrorBoundary name="TestView">
        <ThrowingComponent />
      </ErrorBoundary>
    );

    expect(screen.getByText('TestView failed to display')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByText('No se pudo mostrar TestView')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByText('TestView failed to display')).toBeInTheDocument();
    spy.mockRestore();
  });
});
