import React from 'react';
import {
  Clock,
  LayoutDashboard,
  Mic,
  Settings,
  ShieldAlert,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type { CockpitSettingsNavState } from '../../../../lib/agentCockpit/cockpitSettingsNav';
import { useMessages } from '../../../../lib/i18n';
import { agentCockpitMessages } from '../../../../lib/i18n/messages/agentCockpit';
import { agentControlPanelMessages } from '../../../../lib/i18n/messages/agentControlPanel';

export interface AgentControlPanelHeaderProps {
  effectiveViewMode: 'cockpit' | 'classic';
  hasNeedsYou: boolean;
  isRunning: boolean;
  isArgosPrimary?: boolean;
  cockpitSettingsNav: CockpitSettingsNavState;
  onToggleCockpitSettings: () => void;
  onToggleViewMode: () => void;
  onOpenRoutines?: () => void;
  onStartVoiceCall?: () => void;
  onEmergencyStop?: () => void;
  onClose: () => void;
}

export const AgentControlPanelHeader: React.FC<AgentControlPanelHeaderProps> = ({
  effectiveViewMode,
  hasNeedsYou,
  isRunning,
  isArgosPrimary = false,
  cockpitSettingsNav,
  onToggleCockpitSettings,
  onToggleViewMode,
  onOpenRoutines,
  onStartVoiceCall,
  onEmergencyStop,
  onClose,
}) => {
  const { t } = useMessages(agentControlPanelMessages);
  const { t: tc } = useMessages(agentCockpitMessages);
  const statusKind = hasNeedsYou ? 'needs_you' : isRunning ? 'running' : 'healthy';
  const modeToggleLabel =
    effectiveViewMode === 'cockpit' ? tc('switchToTabbedAria') : tc('switchToCockpitAria');
  const settingsLabel =
    cockpitSettingsNav.level === 'root' ? tc('openSettingsAria') : tc('closeSettingsAria');
  const voiceCallLabel = isArgosPrimary ? tc('callArgosAria') : tc('startVoiceCallAria');

  return (
    <header className="agent-control-panel__header">
      <div className="agent-control-panel__title-group">
        {effectiveViewMode === 'cockpit' ? (
          <span className={`ck-status-dot ck-status-dot--${statusKind}`} aria-hidden="true" />
        ) : (
          <SlidersHorizontal size={13} className="agent-control-panel__title-icon" aria-hidden="true" />
        )}
        <h2 className="agent-control-panel__title">{t('panelTitle')}</h2>
      </div>
      <div className="agent-control-panel__header-actions">
        {effectiveViewMode === 'cockpit' && onStartVoiceCall ? (
          <button
            type="button"
            className="agent-control-panel__icon-btn"
            aria-label={voiceCallLabel}
            title={voiceCallLabel}
            onClick={onStartVoiceCall}
          >
            <Mic size={13} aria-hidden="true" />
          </button>
        ) : null}
        {effectiveViewMode === 'cockpit' && onEmergencyStop ? (
          <button
            type="button"
            className="agent-control-panel__icon-btn agent-control-panel__icon-btn--danger"
            aria-label={tc('emergencyStopAria')}
            title={tc('emergencyStopAria')}
            onClick={onEmergencyStop}
          >
            <ShieldAlert size={13} aria-hidden="true" />
          </button>
        ) : null}
        {effectiveViewMode === 'cockpit' ? (
          <button
            type="button"
            className={`agent-control-panel__icon-btn${
              cockpitSettingsNav.level !== 'root' ? ' agent-control-panel__icon-btn--active' : ''
            }`}
            aria-label={settingsLabel}
            title={settingsLabel}
            onClick={onToggleCockpitSettings}
          >
            <Settings size={13} aria-hidden="true" />
          </button>
        ) : null}
        <button
          type="button"
          className="agent-control-panel__icon-btn"
          data-testid="control-panel-cockpit-toggle"
          aria-pressed={effectiveViewMode === 'cockpit'}
          aria-label={modeToggleLabel}
          title={modeToggleLabel}
          onClick={onToggleViewMode}
        >
          <LayoutDashboard size={13} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="agent-control-panel__icon-btn"
          aria-label={t('openRoutinesLabel')}
          title={t('openRoutinesLabel')}
          onClick={() => onOpenRoutines?.()}
        >
          <Clock size={13} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="agent-control-panel__icon-btn"
          aria-label={t('closeInspectorAriaLabel')}
          title={t('closeControlPanelTitle')}
          onClick={onClose}
        >
          <X size={13} aria-hidden="true" />
        </button>
      </div>
    </header>
  );
};
