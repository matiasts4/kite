import { useEffect, useRef, type ReactNode } from 'react';
import { AlertCircle, Minimize2 } from 'lucide-react';
import { getAppLocale } from '../../../lib/i18n';
import './compaction-divider.css';

export type CompactionDividerState = 'running' | 'compacted' | 'failed';

export interface CompactionDividerRowProps {
  label?: string;
  tokensBefore?: number | null;
  tokensAfter?: number | null;
  idle?: boolean;
  auto?: boolean;
  state?: CompactionDividerState;
  detail?: string | null;
  summary?: string | null;
  maskedToolOutputs?: number;
  droppedReasoningBlocks?: number;
  mode?: 'native' | 'deterministic';
}

export function formatCompactionTokenCount(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '0';
  if (value >= 1_000_000) {
    const millions = value / 1_000_000;
    return `${millions >= 10 ? Math.round(millions) : Number(millions.toFixed(1))}M`;
  }
  if (value >= 1_000) {
    const thousands = value / 1_000;
    return `${thousands >= 10 ? Math.round(thousands) : Number(thousands.toFixed(1))}k`;
  }
  return `${Math.round(value)}`;
}

function formatTokenRange(
  tokensBefore?: number | null,
  tokensAfter?: number | null,
  isEs: boolean = false
): string | null {
  const hasBefore = typeof tokensBefore === 'number' && Number.isFinite(tokensBefore) && tokensBefore > 0;
  const hasAfter = typeof tokensAfter === 'number' && Number.isFinite(tokensAfter) && tokensAfter > 0;
  if (hasBefore && hasAfter) {
    return `${formatCompactionTokenCount(tokensBefore)} → ${formatCompactionTokenCount(tokensAfter)} tokens`;
  }
  if (hasBefore) {
    return `${isEs ? 'desde' : 'from'} ${formatCompactionTokenCount(tokensBefore)} tokens`;
  }
  if (hasAfter) {
    return `${isEs ? 'ahora' : 'now'} ${formatCompactionTokenCount(tokensAfter)} tokens`;
  }
  return null;
}

function resolveDefaultLabel(
  state: CompactionDividerState,
  idle: boolean,
  auto: boolean,
  isEs: boolean
): string {
  if (state === 'running') {
    return isEs ? 'Compactando contexto…' : 'Compacting context…';
  }
  if (state === 'failed') {
    return isEs ? 'Error al compactar' : 'Compaction failed';
  }
  if (idle) {
    return isEs ? 'Compactado en inactividad' : 'Compacted while idle';
  }
  if (auto) {
    return isEs ? 'Compactado automáticamente' : 'Auto-compacted';
  }
  return isEs ? 'Contexto compactado' : 'Context compacted';
}

export function CompactionDividerRow({
  label,
  tokensBefore,
  tokensAfter,
  idle = false,
  auto = false,
  state = 'compacted',
  detail,
  mode,
}: CompactionDividerRowProps) {
  const isEs = getAppLocale() === 'es';
  const displayLabel = label?.trim() || resolveDefaultLabel(state, idle, auto, isEs);
  const tokenText = formatTokenRange(tokensBefore, tokensAfter, isEs);
  const tooltip = detail?.trim() || undefined;

  return (
    <div
      className={`compaction-divider compaction-divider--${state}`}
      data-compaction-mode={mode}
      data-compaction-state={state}
      role={state === 'failed' ? 'status' : 'separator'}
      aria-label={displayLabel}
    >
      <div className="compaction-divider__bar">
        <span className="compaction-divider__rule" aria-hidden="true" />
        <span className="compaction-divider__pill" title={tooltip}>
          {state === 'failed' ? (
            <AlertCircle className="compaction-divider__icon" size={10} strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <Minimize2 className="compaction-divider__icon" size={10} strokeWidth={1.75} aria-hidden="true" />
          )}
          <span className="compaction-divider__label">{displayLabel}</span>
          {tokenText && (
            <>
              <span className="compaction-divider__sep" aria-hidden="true">
                ·
              </span>
              <span className="compaction-divider__tokens">{tokenText}</span>
            </>
          )}
        </span>
        <span className="compaction-divider__rule compaction-divider__rule--end" aria-hidden="true" />
      </div>
    </div>
  );
}

export interface ContextClearFadeProps {
  clearing: boolean;
  children: ReactNode;
}

export function ContextClearFade({ clearing, children }: ContextClearFadeProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    if (clearing) {
      node.setAttribute('inert', '');
    } else {
      node.removeAttribute('inert');
    }
  }, [clearing]);

  return (
    <div
      ref={containerRef}
      className={`context-clear-fade${clearing ? ' context-clear-fade--clearing' : ''}`}
      data-clearing={clearing ? 'true' : undefined}
    >
      {children}
    </div>
  );
}
