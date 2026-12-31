import React, { useState } from 'react';
import { Bell, LayoutGrid } from 'lucide-react';
import './argos-mark-proposals.css';

export type ArgosProposalId = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';

interface ArgosProposal {
  id: ArgosProposalId;
  name: string;
  tagline: string;
  renderMark: (active: boolean) => React.ReactNode;
}

const ARGOS_PROPOSALS: readonly ArgosProposal[] = [
  {
    id: 'A',
    name: 'Voice Waveform',
    tagline: 'Three crisp 1.5px audio bars; monochrome idle, accent active.',
    renderMark: (active) => (
      <span
        className={`argos-prop-wave${active ? ' argos-prop-wave--active' : ''}`}
        aria-hidden="true"
      >
        <i />
        <i />
        <i />
      </span>
    ),
  },
  {
    id: 'B',
    name: 'Native Status Chip',
    tagline: 'Matches neighboring StatusBar typography with a quiet live dot.',
    renderMark: (active) => (
      <span
        className={`argos-prop-chip${active ? ' argos-prop-chip--active' : ''}`}
        aria-hidden="true"
      >
        <i className="argos-prop-chip__dot" />
        <span>Argos</span>
      </span>
    ),
  },
  {
    id: 'C',
    name: 'Minimal Argos Eye',
    tagline: 'Geometric 14px watcher lens referencing Argos with zero glow.',
    renderMark: (active) => (
      <svg
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
        className={`argos-prop-svg${active ? ' argos-prop-svg--active' : ''}`}
        aria-hidden="true"
      >
        <path
          d="M1.75 8C3.2 5.35 5.45 4 8 4C10.55 4 12.8 5.35 14.25 8C12.8 10.65 10.55 12 8 12C5.45 12 3.2 10.65 1.75 8Z"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinejoin="round"
        />
        <circle cx="8" cy="8" r={active ? '2.4' : '1.7'} fill="currentColor" />
      </svg>
    ),
  },
  {
    id: 'D',
    name: 'Hairline Ring & Core',
    tagline: 'Flat hardware-grade 12px ring + pinpoint center, zero 3D bevel.',
    renderMark: (active) => (
      <svg
        width="13"
        height="13"
        viewBox="0 0 16 16"
        fill="none"
        className={`argos-prop-svg${active ? ' argos-prop-svg--active' : ''}`}
        aria-hidden="true"
      >
        <circle
          cx="8"
          cy="8"
          r="5.5"
          stroke="currentColor"
          strokeWidth={active ? '1.65' : '1.35'}
        />
        <circle cx="8" cy="8" r={active ? '2.3' : '1.6'} fill="currentColor" />
      </svg>
    ),
  },
  {
    id: 'E',
    name: 'Acoustic Signal Arcs',
    tagline: 'Balanced broadcast arcs flanking a center emitter point.',
    renderMark: (active) => (
      <svg
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
        className={`argos-prop-svg${active ? ' argos-prop-svg--active' : ''}`}
        aria-hidden="true"
      >
        <circle cx="8" cy="8" r="1.65" fill="currentColor" />
        <path
          d="M5.1 5.45A3.6 3.6 0 0 0 5.1 10.55M10.9 5.45A3.6 3.6 0 0 1 10.9 10.55"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
        <path
          d="M2.9 3.6A6.3 6.3 0 0 0 2.9 12.4M13.1 3.6A6.3 6.3 0 0 1 13.1 12.4"
          stroke="currentColor"
          strokeWidth="1.35"
          strokeLinecap="round"
          opacity={active ? '1' : '0.45'}
        />
      </svg>
    ),
  },
  {
    id: 'F',
    name: 'Open Orbital Arc',
    tagline: 'Distinctive 270-degree broken ring with corner satellite node.',
    renderMark: (active) => (
      <svg
        width="13"
        height="13"
        viewBox="0 0 16 16"
        fill="none"
        className={`argos-prop-svg${active ? ' argos-prop-svg--active' : ''}`}
        aria-hidden="true"
      >
        <path
          d="M12.9 9.2A5.2 5.2 0 1 1 6.8 3.1"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        <circle cx="11.75" cy="4.25" r="1.75" fill="currentColor" />
      </svg>
    ),
  },
];

export const ArgosMarkProposals: React.FC = () => {
  const [selected, setSelected] = useState<ArgosProposalId | null>(null);

  return (
    <div className="argos-gallery" data-testid="argos-mark-proposals">
      <div className="argos-gallery__reference">
        <div className="craft-lab__pane-bar">
          <span className="craft-lab__badge-before">Before (Current glossy blue orb)</span>
          <span className="craft-lab__pane-note">Reference baseline inside 26px StatusBar</span>
        </div>
        <div className="argos-gallery__ref-body">
          <div className="legacy-statusbar-strip argos-gallery__strip">
            <span>matias · kite</span>
            <div className="legacy-statusbar-icons">
              <LayoutGrid size={11} />
              <span>42%</span>
              <span className="legacy-blue-orb" />
              <Bell size={12} />
            </div>
          </div>
          <span className="argos-gallery__zoom-box" aria-hidden="true">
            <span className="craft-lab__argos-zoom-inner">
              <span className="legacy-blue-orb" />
            </span>
          </span>
        </div>
      </div>

      <div className="argos-gallery__grid">
        {ARGOS_PROPOSALS.map((prop) => {
          const isSelected = selected === prop.id;
          return (
            <div
              key={prop.id}
              className={`argos-gallery__card${isSelected ? ' argos-gallery__card--selected' : ''}`}
              role="button"
              tabIndex={0}
              aria-pressed={isSelected}
              onClick={() => setSelected(prop.id)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  setSelected(prop.id);
                }
              }}
            >
              <div className="argos-gallery__card-head">
                <span className="argos-gallery__letter">{prop.id}</span>
                <div className="argos-gallery__card-copy">
                  <strong className="argos-gallery__name">{prop.name}</strong>
                  <span className="argos-gallery__tagline">{prop.tagline}</span>
                </div>
              </div>

              <div className="argos-gallery__rows">
                <div className="argos-gallery__state-row">
                  <span className="argos-gallery__state-tag">Idle</span>
                  <div className="legacy-statusbar-strip argos-gallery__strip">
                    <span>kite</span>
                    <div className="legacy-statusbar-icons">
                      <span>42%</span>
                      <span className="argos-gallery__slot">{prop.renderMark(false)}</span>
                      <Bell size={11} />
                    </div>
                  </div>
                </div>

                <div className="argos-gallery__state-row">
                  <span className="argos-gallery__state-tag">Active</span>
                  <div className="legacy-statusbar-strip argos-gallery__strip">
                    <span>kite</span>
                    <div className="legacy-statusbar-icons">
                      <span>42%</span>
                      <span className="argos-gallery__slot argos-gallery__slot--active">
                        {prop.renderMark(true)}
                      </span>
                      <Bell size={11} />
                    </div>
                  </div>
                </div>
              </div>

              <div className="argos-gallery__loupe-row">
                <span className="argos-gallery__loupe-label">2× detail</span>
                <div className="argos-gallery__loupe-pair">
                  <span
                    className={`argos-gallery__zoom-box${
                      prop.id === 'B' ? ' argos-gallery__zoom-box--wide' : ''
                    }`}
                    title="Idle 2x"
                  >
                    <span className="craft-lab__argos-zoom-inner">{prop.renderMark(false)}</span>
                  </span>
                  <span
                    className={`argos-gallery__zoom-box argos-gallery__zoom-box--active${
                      prop.id === 'B' ? ' argos-gallery__zoom-box--wide' : ''
                    }`}
                    title="Active 2x"
                  >
                    <span className="craft-lab__argos-zoom-inner">{prop.renderMark(true)}</span>
                  </span>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {selected ? (
        <div className="craft-lab__receipt">
          Selected Argos proposal: Option {selected} —{' '}
          {ARGOS_PROPOSALS.find((p) => p.id === selected)?.name}
        </div>
      ) : null}
    </div>
  );
};
