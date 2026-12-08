import { Component, ErrorInfo, ReactNode } from 'react';
import { subscribeLocale, translate } from '../../lib/i18n';
import { modsSecondaryAndArgosUiMessages } from '../../lib/i18n/messages/modsSecondaryAndArgosUi';

export interface ErrorBoundaryProps {
  children: ReactNode;
  fallback?: ReactNode;
  name?: string;
  onError?: (error: Error, errorInfo: ErrorInfo) => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public state: ErrorBoundaryState = {
    hasError: false,
    error: null,
  };
  private unsubscribeLocale?: () => void;

  public componentDidMount() {
    this.unsubscribeLocale = subscribeLocale(() => {
      this.forceUpdate();
    });
  }

  public componentWillUnmount() {
    this.unsubscribeLocale?.();
    this.unsubscribeLocale = undefined;
  }

  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error(
      `[ErrorBoundary${this.props.name ? `:${this.props.name}` : ''}] caught error:`,
      error,
      errorInfo
    );
    this.props.onError?.(error, errorInfo);
  }

  public render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback;
      }
      return (
        <div
          role="alert"
          style={{
            padding: '16px',
            color: 'var(--danger-ink, var(--status-failed, #ef4444))',
            backgroundColor: 'var(--glass-elevated-bg, var(--pane, #181818))',
            border: '1px solid var(--glass-border, var(--panel-stroke, rgba(255, 255, 255, 0.1)))',
            boxShadow: 'var(--glass-highlight)',
            borderRadius: 'var(--vl-radius-sm, 6px)',
            margin: '8px',
            fontSize: '12px',
          }}
        >
          <div style={{ fontWeight: 600, marginBottom: '4px' }}>
            {this.props.name
              ? translate(modsSecondaryAndArgosUiMessages, 'errorBoundaryNamedFailed', {
                  name: this.props.name,
                })
              : translate(modsSecondaryAndArgosUiMessages, 'errorBoundaryGenericFailed')}
          </div>
          <div style={{ opacity: 0.8, wordBreak: 'break-word', fontFamily: 'monospace', fontSize: '11px' }}>
            {this.state.error?.message ||
              translate(modsSecondaryAndArgosUiMessages, 'errorBoundaryUnexpectedError')}
          </div>
          <button
            type="button"
            style={{
              marginTop: '10px',
              padding: '4px 10px',
              borderRadius: 'var(--vl-radius-xs, 4px)',
              background: 'var(--chip-fill, rgba(255, 255, 255, 0.08))',
              border: '1px solid var(--glass-border, var(--panel-stroke, rgba(255, 255, 255, 0.15)))',
              color: 'inherit',
              cursor: 'pointer',
              fontSize: '12px',
            }}
            onClick={() => this.setState({ hasError: false, error: null })}
          >
            {translate(modsSecondaryAndArgosUiMessages, 'retry')}
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}
