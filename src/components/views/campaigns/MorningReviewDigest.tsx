import React, { useEffect, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileDiff,
  FileText,
  Film,
  GitBranch,
  Image as ImageIcon,
  X,
} from 'lucide-react';
import {
  buildCampaignEvidenceUrl,
  type CampaignSlice,
  type EvidenceArtifact,
  type FocusCharter,
} from '../../../lib/ipc/agentCampaigns';
import { formatSliceStatusLabel, type DigestFilter } from './types';

export interface MorningReviewDigestProps {
  slices: CampaignSlice[];
  focuses: FocusCharter[];
  filter: DigestFilter;
  busySliceId: string | null;
  onFilterChange: (filter: DigestFilter) => void;
  onApproveProposal: (sliceId: string) => Promise<void>;
  onAcceptSlice: (sliceId: string) => Promise<void>;
  onRejectSlice: (sliceId: string, reason: string) => Promise<void>;
  onOpenThread?: (threadId: string) => void;
}

const FILTER_OPTIONS: Array<{ id: DigestFilter; label: string }> = [
  { id: 'ready_for_review', label: 'Ready for Review' },
  { id: 'awaiting_approval', label: 'Awaiting Approval' },
  { id: 'needs_you', label: 'Needs You' },
  { id: 'debate_rejected', label: 'Debate Rejected' },
  { id: 'accepted', label: 'Accepted' },
  { id: 'rejected', label: 'Rejected' },
  { id: 'all', label: 'All Slices' },
];

function resolveArtifactUrl(
  sliceId: string,
  artifactIndex: number,
  rawPath: string,
): string {
  const trimmed = rawPath.trim();
  if (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('data:')
  ) {
    return trimmed;
  }
  return buildCampaignEvidenceUrl(sliceId, artifactIndex);
}

function getArtifactFilename(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return 'artifact';
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed;
}

interface LightboxTarget {
  sliceId: string;
  artifactIndex: number;
  artifact: EvidenceArtifact;
}

export const MorningReviewDigest: React.FC<MorningReviewDigestProps> = ({
  slices,
  focuses,
  filter,
  busySliceId,
  onFilterChange,
  onApproveProposal,
  onAcceptSlice,
  onRejectSlice,
  onOpenThread,
}) => {
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [expandedDebates, setExpandedDebates] = useState<Record<string, boolean>>({});
  const [lightbox, setLightbox] = useState<LightboxTarget | null>(null);
  const [failedArtifacts, setFailedArtifacts] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!lightbox) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setLightbox(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [lightbox]);

  const markArtifactFailed = (sliceId: string, artifactIndex: number) => {
    const key = `${sliceId}:${artifactIndex}`;
    setFailedArtifacts((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  };

  const focusNameById = new Map(focuses.map((f) => [f.id, f.title]));
  const filtered =
    filter === 'all' ? slices : slices.filter((slice) => slice.status === filter);

  const toggleDebate = (sliceId: string) => {
    setExpandedDebates((prev) => ({ ...prev, [sliceId]: !prev[sliceId] }));
  };

  return (
    <div className="campaigns-section-card" data-testid="morning-review-digest">
      <div className="campaigns-hero-card__top">
        <div className="campaigns-hero-card__title-group">
          <h3 className="campaigns-hero-card__title">Morning Review Digest</h3>
          <span className="campaigns-hero-card__sub">
            Inspect verified diffs, blind debate decisions, and screenshots before merging locally.
          </span>
        </div>

        <div className="campaigns-subtabs" role="tablist" aria-label="Digest filter">
          {FILTER_OPTIONS.map((opt) => {
            const count =
              opt.id === 'all'
                ? slices.length
                : slices.filter((s) => s.status === opt.id).length;
            return (
              <button
                key={opt.id}
                type="button"
                role="tab"
                aria-selected={filter === opt.id}
                className={`campaigns-subtab${filter === opt.id ? ' campaigns-subtab--active' : ''}`}
                onClick={() => onFilterChange(opt.id)}
              >
                {opt.label}
                {count > 0 ? ` (${count})` : ''}
              </button>
            );
          })}
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="campaigns-empty">
          <strong>No slices match this filter yet.</strong>
          <span>
            Start or resume the campaign so Scout, Blind Debate, and Verify can produce reviewable slices.
          </span>
        </div>
      ) : (
        <div className="campaigns-slice-list">
          {filtered.map((slice) => {
            const busy = busySliceId === slice.id;
            const debateOpen = Boolean(expandedDebates[slice.id]);
            const evidence = slice.evidence;
            const statusTone =
              slice.status === 'ready_for_review' || slice.status === 'accepted'
                ? 'campaigns-pill--running'
                : slice.status === 'needs_you' || slice.status === 'awaiting_approval'
                  ? 'campaigns-pill--warn'
                  : slice.status === 'rejected' || slice.status === 'debate_rejected'
                    ? 'campaigns-pill--failed'
                    : 'campaigns-pill--accent';

            return (
              <article key={slice.id} className="campaigns-slice-card">
                <div className="campaigns-slice-card__head">
                  <div className="campaigns-hero-card__title-group">
                    <h4 className="campaigns-slice-card__title">{slice.title}</h4>
                    <div className="campaigns-slice-card__meta">
                      <span className="campaigns-pill">
                        {focusNameById.get(slice.focusId) ?? slice.focusId}
                      </span>
                      {slice.branchName && (
                        <span className="campaigns-pill">
                          <GitBranch size={11} aria-hidden="true" />
                          {slice.branchName}
                        </span>
                      )}
                      {evidence?.gateVerdict && (
                        <span
                          className={`campaigns-pill ${
                            evidence.gateVerdict === 'PASS'
                              ? 'campaigns-pill--running'
                              : 'campaigns-pill--warn'
                          }`}
                        >
                          Gate: {evidence.gateVerdict} ({evidence.tier})
                        </span>
                      )}
                    </div>
                  </div>
                  <span className={`campaigns-pill ${statusTone}`}>
                    {formatSliceStatusLabel(slice.status)}
                  </span>
                </div>

                {slice.summary && <p className="campaigns-slice-card__summary">{slice.summary}</p>}

                <div className="campaigns-slice-card__meta">
                  {(slice.oddPath || evidence?.oddPath) && (
                    <span>
                      <FileText size={11} aria-hidden="true" />{' '}
                      {slice.oddPath || evidence?.oddPath}
                    </span>
                  )}
                  {evidence?.diffStat && <span>Diff: {evidence.diffStat}</span>}
                  {evidence?.testSummary && <span>Tests: {evidence.testSummary}</span>}
                </div>

                {slice.reviewNote && (
                  <div className="campaigns-alert campaigns-alert--warn">
                    <span>{slice.reviewNote}</span>
                  </div>
                )}

                {slice.status === 'awaiting_approval' && slice.proposal && (
                  <div className="campaigns-proposal-box">
                    <strong>Proposed Change (no build spend yet):</strong>
                    <span>{slice.proposal.proposedChange}</span>
                    {slice.proposal.expectedUserValue && (
                      <small>Expected value: {slice.proposal.expectedUserValue}</small>
                    )}
                    {slice.proposal.verificationPlan && (
                      <small>Verification plan: {slice.proposal.verificationPlan}</small>
                    )}
                  </div>
                )}

                {slice.activeThreadId && onOpenThread && (
                  <div className="campaigns-hero-card__actions">
                    <button
                      type="button"
                      className="secondary-button campaigns-action-btn"
                      onClick={() => onOpenThread(slice.activeThreadId!)}
                    >
                      <ExternalLink size={12} aria-hidden="true" />
                      <span>Inspect Live Thread</span>
                    </button>
                  </div>
                )}

                {slice.debate && (
                  <div className="campaigns-debate-box">
                    <button
                      type="button"
                      className="secondary-button campaigns-action-btn"
                      onClick={() => toggleDebate(slice.id)}
                      aria-expanded={debateOpen}
                    >
                      {debateOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      <span>
                        Blind Debate: {slice.debate.finalDecision} ({slice.debate.judges.length}{' '}
                        judges)
                      </span>
                    </button>
                    {debateOpen && (
                      <div className="campaigns-debate-grid">
                        {slice.debate.judges.map((j) => (
                          <div key={j.judgeRole} className="campaigns-judge-card">
                            <strong>
                              {j.judgeRole === 'product_value'
                                ? 'Judge A · Product Value'
                                : 'Judge B · Skeptic'}{' '}
                              — {j.verdict}
                            </strong>
                            <span>{j.rationale}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {evidence && evidence.artifacts.length > 0 && (() => {
                  const indexedArtifacts = evidence.artifacts.map((artifact, artifactIndex) => ({
                    artifact,
                    artifactIndex,
                  }));
                  const beforeArts = indexedArtifacts.filter(
                    ({ artifact: a }) =>
                      a.phase === 'before' && (a.kind === 'png' || a.kind === 'video'),
                  );
                  const afterArts = indexedArtifacts.filter(
                    ({ artifact: a }) =>
                      a.phase === 'after' && (a.kind === 'png' || a.kind === 'video'),
                  );
                  const renderTile = ({
                    artifact: art,
                    artifactIndex,
                  }: {
                    artifact: EvidenceArtifact;
                    artifactIndex: number;
                  }) => {
                    const src = resolveArtifactUrl(slice.id, artifactIndex, art.path);
                    const isVideo = art.kind === 'video';
                    const isPng = art.kind === 'png';
                    const isDiff = art.kind === 'diff';
                    const isLog = art.kind === 'log';
                    const failed = Boolean(failedArtifacts[`${slice.id}:${artifactIndex}`]);
                    const filename = getArtifactFilename(art.path);

                    return (
                      <button
                        key={`${art.path}-${artifactIndex}`}
                        type="button"
                        className="campaigns-artifact-tile"
                        onClick={() =>
                          setLightbox({
                            sliceId: slice.id,
                            artifactIndex,
                            artifact: art,
                          })
                        }
                        aria-label={`Inspect ${art.label}`}
                      >
                        {isPng && !failed && (
                          <img
                            src={src}
                            alt={art.label}
                            className="campaigns-artifact-media"
                            onError={() => markArtifactFailed(slice.id, artifactIndex)}
                          />
                        )}
                        {isVideo && !failed && (
                          <video
                            src={src}
                            muted
                            className="campaigns-artifact-media"
                            onError={() => markArtifactFailed(slice.id, artifactIndex)}
                          />
                        )}
                        {(failed || (!isPng && !isVideo)) && (
                          <div className="campaigns-artifact-fallback">
                            {isDiff ? (
                              <FileDiff size={18} aria-hidden="true" />
                            ) : isLog ? (
                              <FileText size={18} aria-hidden="true" />
                            ) : isVideo ? (
                              <Film size={18} aria-hidden="true" />
                            ) : (
                              <ImageIcon size={18} aria-hidden="true" />
                            )}
                            <span className="campaigns-artifact-fallback__name">{filename}</span>
                            <small>
                              {failed
                                ? 'Preview unavailable'
                                : isDiff
                                  ? 'Diff artifact'
                                  : isLog
                                    ? 'Log artifact'
                                    : art.kind.toUpperCase()}
                            </small>
                          </div>
                        )}
                        <div className="campaigns-artifact-caption">
                          <span>
                            {isVideo ? (
                              <Film size={11} aria-hidden="true" />
                            ) : isDiff ? (
                              <FileDiff size={11} aria-hidden="true" />
                            ) : isLog ? (
                              <FileText size={11} aria-hidden="true" />
                            ) : (
                              <ImageIcon size={11} aria-hidden="true" />
                            )}{' '}
                            {art.label}
                          </span>
                          {art.phase && (
                            <span className="campaigns-pill">
                              {art.phase.toUpperCase()}
                            </span>
                          )}
                          {art.viewport && <small>{art.viewport}</small>}
                        </div>
                      </button>
                    );
                  };

                  if (beforeArts.length > 0 && afterArts.length > 0) {
                    const otherArts = indexedArtifacts.filter(
                      ({ artifact: a }) => a.phase !== 'before' && a.phase !== 'after',
                    );
                    return (
                      <>
                        <div
                          className="campaigns-compare-grid"
                          data-testid={`before-after-${slice.id}`}
                        >
                          <div className="campaigns-compare-col">
                            <strong>Before</strong>
                            <div className="campaigns-artifacts">
                              {beforeArts.map(renderTile)}
                            </div>
                          </div>
                          <div className="campaigns-compare-col">
                            <strong>After</strong>
                            <div className="campaigns-artifacts">
                              {afterArts.map(renderTile)}
                            </div>
                          </div>
                        </div>
                        {otherArts.length > 0 && (
                          <div className="campaigns-artifacts">
                            {otherArts.map(renderTile)}
                          </div>
                        )}
                      </>
                    );
                  }
                  return (
                    <div className="campaigns-artifacts">
                      {indexedArtifacts.map(renderTile)}
                    </div>
                  );
                })()}

                {(slice.status === 'ready_for_review' ||
                  slice.status === 'awaiting_approval') && (
                  <div className="campaigns-hero-card__actions">
                    {slice.status === 'awaiting_approval' ? (
                      <button
                        type="button"
                        className="primary-button campaigns-action-btn"
                        disabled={busy}
                        onClick={() => void onApproveProposal(slice.id)}
                      >
                        <Check size={13} />
                        <span>{busy ? 'Starting…' : 'Approve & Build'}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="primary-button campaigns-action-btn"
                        disabled={busy}
                        onClick={() => void onAcceptSlice(slice.id)}
                      >
                        <Check size={13} />
                        <span>{busy ? 'Merging…' : 'Accept & Merge'}</span>
                      </button>
                    )}

                    {rejectingId === slice.id ? (
                      <div className="campaigns-reject-row">
                        <input
                          type="text"
                          className="campaigns-input"
                          value={rejectReason}
                          onChange={(e) => setRejectReason(e.target.value)}
                          placeholder="Why reject? (saved to taste memory)"
                          aria-label="Rejection reason"
                        />
                        <button
                          type="button"
                          className="secondary-button campaigns-action-btn"
                          disabled={busy}
                          onClick={async () => {
                            const reason =
                              rejectReason.trim() || 'Rejected by user in morning review';
                            await onRejectSlice(slice.id, reason);
                            setRejectingId(null);
                            setRejectReason('');
                          }}
                        >
                          <span>Confirm Reject</span>
                        </button>
                        <button
                          type="button"
                          className="secondary-button campaigns-action-btn"
                          onClick={() => {
                            setRejectingId(null);
                            setRejectReason('');
                          }}
                        >
                          <span>Cancel</span>
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="secondary-button campaigns-action-btn"
                        disabled={busy}
                        onClick={() => {
                          setRejectingId(slice.id);
                          setRejectReason('');
                        }}
                      >
                        <X size={13} />
                        <span>Reject</span>
                      </button>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {lightbox && (() => {
        const { sliceId, artifactIndex, artifact } = lightbox;
        const src = resolveArtifactUrl(sliceId, artifactIndex, artifact.path);
        const failed = Boolean(failedArtifacts[`${sliceId}:${artifactIndex}`]);
        const isMedia = artifact.kind === 'png' || artifact.kind === 'video';
        return (
          <div
            className="campaigns-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label={artifact.label}
            onClick={(e) => {
              if (e.target === e.currentTarget) setLightbox(null);
            }}
          >
            <div className="campaigns-modal">
              <div className="campaigns-modal__header">
                <strong>{artifact.label}</strong>
                <button
                  type="button"
                  className="secondary-button campaigns-action-btn"
                  onClick={() => setLightbox(null)}
                  aria-label="Close evidence preview"
                >
                  <X size={14} />
                </button>
              </div>
              {isMedia && !failed ? (
                artifact.kind === 'video' ? (
                  <video
                    src={src}
                    controls
                    className="campaigns-lightbox-img"
                    onError={() => markArtifactFailed(sliceId, artifactIndex)}
                  />
                ) : (
                  <img
                    src={src}
                    alt={artifact.label}
                    className="campaigns-lightbox-img"
                    onError={() => markArtifactFailed(sliceId, artifactIndex)}
                  />
                )
              ) : (
                <div className="campaigns-artifact-lightbox-info">
                  <strong>
                    {failed ? 'Preview unavailable' : `${artifact.kind.toUpperCase()} Artifact`}
                  </strong>
                  <span>{artifact.label}</span>
                  {artifact.phase && <span>Phase: {artifact.phase.toUpperCase()}</span>}
                  {artifact.viewport && <span>Viewport: {artifact.viewport}</span>}
                </div>
              )}
              <small>{artifact.path}</small>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
