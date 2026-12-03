import React from 'react';
import { FileDiff, FolderPlus, Server, Sparkles, Terminal } from 'lucide-react';
import { ThemeHeroFigure } from '../theme/ThemeHeroFigure';
import './code-workbench.css';

export interface CodeHomeProps {
  onAddWorkspace: () => void;
  onConnectSsh?: () => void;
  isAdding?: boolean;
}

export const CodeHome: React.FC<CodeHomeProps> = ({
  onAddWorkspace,
  onConnectSsh,
  isAdding = false,
}) => {
  const handleConnectSsh = () => {
    if (onConnectSsh) {
      onConnectSsh();
    } else if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('kite:open-ssh-modal'));
    }
  };

  return (
    <section className="empty-surface pane empty-roster-surface code-home">
      <div className="code-home__card">
        <ThemeHeroFigure variant="hero" />
        <span className="code-home__eyebrow">Code Workbench</span>
        <div className="empty-surface__copy">
          <h1>Open a workspace to begin</h1>
          <p>
            Add a local repository or connect over SSH to run multi-pane terminals, parallel
            coding agents, and live git diffs.
          </p>
        </div>
        <div className="code-home__actions">
          <button
            className="primary-button"
            onClick={onAddWorkspace}
            disabled={isAdding}
            type="button"
          >
            <FolderPlus size={14} aria-hidden="true" />
            {isAdding ? 'Opening picker…' : 'Add Workspace'}
          </button>
          <button
            className="secondary-button"
            onClick={handleConnectSsh}
            type="button"
          >
            <Server size={14} aria-hidden="true" />
            Connect via SSH
          </button>
        </div>

        <div className="code-home__features">
          <div className="code-home__feature">
            <div className="code-home__feature-head">
              <Terminal size={14} aria-hidden="true" />
              <span>Multi-Pane Terminals</span>
            </div>
            <p>Split shells horizontally or vertically with drag-to-reorder and pane zoom.</p>
          </div>
          <div className="code-home__feature">
            <div className="code-home__feature-head">
              <Sparkles size={14} aria-hidden="true" />
              <span>Parallel Coding Agents</span>
            </div>
            <p>Launch Claude Code, Codex, Cursor, Gemini, or Antigravity seats side-by-side.</p>
          </div>
          <div className="code-home__feature">
            <div className="code-home__feature-head">
              <FileDiff size={14} aria-hidden="true" />
              <span>Live Git Diffs</span>
            </div>
            <p>Track branch state, inspect dirty files, and jump into diffs from the workbench.</p>
          </div>
        </div>
      </div>
    </section>
  );
};
