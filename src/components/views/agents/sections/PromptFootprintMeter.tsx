import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Database, Layers, RefreshCw } from 'lucide-react';
import { getAgentPromptFootprint } from '../../../../lib/ipc/learningGovernance';
import type { PromptFootprint, PromptSectionFootprint } from '../types';
import './governance.css';

function formatErr(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim()) return msg;
  }
  return fallback;
}

function deriveFallbackSections(fp: PromptFootprint): PromptSectionFootprint[] {
  const items: PromptSectionFootprint[] = [];
  if (fp.memoryChars > 0) {
    items.push({ id: 'memory', label: 'MEMORY.md', chars: fp.memoryChars, layer: 'stable' });
  }
  if (fp.userChars > 0) {
    items.push({ id: 'user', label: 'USER.md', chars: fp.userChars, layer: 'stable' });
  }
  if (fp.skillsIndexChars > 0) {
    items.push({ id: 'skills', label: 'Skills Index', chars: fp.skillsIndexChars, layer: 'stable' });
  }
  if (fp.guardrailsChars > 0) {
    items.push({ id: 'guardrails', label: 'Pinned Guardrails', chars: fp.guardrailsChars, layer: 'stable' });
  }
  if (fp.projectMemoryChars > 0) {
    items.push({ id: 'project', label: 'Pull-Only Project Pointer', chars: fp.projectMemoryChars, layer: 'volatile' });
  }
  return items;
}

export const PromptFootprintMeter: React.FC<{ agentId: string }> = ({ agentId }) => {
  const [footprint, setFootprint] = useState<PromptFootprint | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const loadFootprint = useCallback(async () => {
    if (!agentId.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const next = await getAgentPromptFootprint(agentId);
      setFootprint(next);
    } catch (err) {
      const msg = formatErr(err, 'Could not measure prompt footprint.');
      console.error('[PromptFootprintMeter] Failed to load prompt footprint:', err);
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, [agentId]);

  useEffect(() => {
    let cancelled = false;
    if (!agentId.trim()) return undefined;
    setLoading(true);
    setError(null);
    getAgentPromptFootprint(agentId)
      .then((next) => {
        if (!cancelled) setFootprint(next);
      })
      .catch((err) => {
        if (cancelled) return;
        const msg = formatErr(err, 'Could not measure prompt footprint.');
        console.error('[PromptFootprintMeter] Failed to load prompt footprint:', err);
        setError(msg);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [agentId]);

  const totalLayerChars = footprint
    ? Math.max(1, footprint.stablePrefixChars + footprint.volatileSuffixChars)
    : 1;
  const stablePct = footprint
    ? Math.round((footprint.stablePrefixChars / totalLayerChars) * 100)
    : 0;
  const volatilePct = footprint ? Math.max(0, 100 - stablePct) : 0;
  const sections = footprint
    ? footprint.sections && footprint.sections.length > 0
      ? footprint.sections
      : deriveFallbackSections(footprint)
    : [];

  return (
    <section className="gov-card" aria-label="Prompt Footprint Meter">
      <div className="gov-header">
        <div className="gov-header__title-group">
          <Layers size={14} aria-hidden="true" />
          <h3 className="gov-header__title">Prompt Footprint</h3>
          {footprint ? (
            footprint.volatileFindings === 0 ? (
              <span className="gov-badge gov-badge--clean">
                <CheckCircle2 size={12} aria-hidden="true" />
                Prefix-cache clean (0 findings)
              </span>
            ) : (
              <span className="gov-badge gov-badge--warn">
                <AlertTriangle size={12} aria-hidden="true" />
                {footprint.volatileFindings} volatile finding{footprint.volatileFindings === 1 ? '' : 's'}
              </span>
            )
          ) : null}
        </div>
        <div className="gov-header__actions">
          <button
            type="button"
            className="gov-btn-sm"
            aria-label="Refresh prompt footprint"
            disabled={loading}
            onClick={() => void loadFootprint()}
          >
            <RefreshCw size={12} aria-hidden="true" />
            {loading ? 'Measuring...' : 'Refresh'}
          </button>
        </div>
      </div>

      {error ? (
        <div className="gov-alert gov-alert--error" role="alert">
          <span className="gov-alert__msg">{error}</span>
          <div className="gov-header__actions">
            <button type="button" className="gov-btn-xs" onClick={() => void loadFootprint()}>
              Retry
            </button>
            <button type="button" className="gov-btn-xs" onClick={() => setError(null)}>
              Dismiss
            </button>
          </div>
        </div>
      ) : null}

      {!footprint && loading ? (
        <p className="gov-muted">Measuring prompt footprint...</p>
      ) : null}

      {footprint ? (
        <>
          <div className="gov-footprint__kpis">
            <div className="gov-footprint__kpi">
              <span className="gov-footprint__kpi-label">Total Compiled Prompt</span>
              <span className="gov-footprint__kpi-value">
                {footprint.totalChars.toLocaleString()} chars
              </span>
            </div>
            <div className="gov-footprint__kpi">
              <span className="gov-footprint__kpi-label">Pull-Only Project Index</span>
              <span className="gov-footprint__kpi-value">
                <Database size={12} aria-hidden="true" />{' '}
                {footprint.indexedProjectRecords.toLocaleString()} indexed record
                {footprint.indexedProjectRecords === 1 ? '' : 's'}
              </span>
            </div>
            <div className="gov-footprint__kpi">
              <span className="gov-footprint__kpi-label">Progressive Skills</span>
              <span className="gov-footprint__kpi-value">
                {footprint.skillCount} total · {footprint.inlinedSkillCount} inlined
              </span>
            </div>
          </div>

          <div className="gov-footprint__bar-wrap">
            <div
              className="gov-footprint__bar"
              role="img"
              aria-label={`Stable prefix ${stablePct}% (${footprint.stablePrefixChars} chars), volatile suffix ${volatilePct}% (${footprint.volatileSuffixChars} chars)`}
            >
              <div
                className="gov-footprint__seg--stable"
                style={{ width: `${stablePct}%` }}
              />
              <div
                className="gov-footprint__seg--volatile"
                style={{ width: `${volatilePct}%` }}
              />
            </div>
            <div className="gov-footprint__legend">
              <span className="gov-footprint__legend-item">
                <span className="gov-footprint__swatch gov-footprint__swatch--stable" aria-hidden="true" />
                Stable Prefix: {footprint.stablePrefixChars.toLocaleString()} chars ({stablePct}%)
              </span>
              <span className="gov-footprint__legend-item">
                <span className="gov-footprint__swatch gov-footprint__swatch--volatile" aria-hidden="true" />
                Volatile Suffix: {footprint.volatileSuffixChars.toLocaleString()} chars ({volatilePct}%)
              </span>
            </div>
          </div>

          {sections.length > 0 ? (
            <ul className="gov-footprint__sections" aria-label="Prompt section char breakdown">
              {sections.map((section) => (
                <li key={section.id} className="gov-footprint__section-row">
                  <span className="gov-footprint__section-label">
                    <span
                      className={`gov-badge ${
                        section.layer === 'volatile' ? 'gov-badge--warn' : 'gov-badge--accent'
                      }`}
                    >
                      {section.layer}
                    </span>
                    <span>{section.label}</span>
                  </span>
                  <span className="gov-footprint__section-chars">
                    {section.chars.toLocaleString()} chars
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
    </section>
  );
};
