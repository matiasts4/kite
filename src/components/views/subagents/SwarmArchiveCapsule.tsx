import React from 'react';
import { ChevronRight, Layers, X } from 'lucide-react';
import type { AppLocale } from '../../../lib/i18n';
import type { SwarmMember } from '../../../types';
import { PackCharacterAvatar } from '../../ui/PackCharacterAvatar';
import type { PackPixelPresetInput } from '../../../lib/pack/packPixelPack';
import type { SwarmLivingMember } from './swarmPackModel';
import { packIdentityProps } from './swarmSpatialLayout';

export interface SwarmArchiveCapsuleProps {
  members: SwarmLivingMember[];
  x: number;
  y: number;
  width: number;
  height: number;
  isExpanded: boolean;
  pixelPreset: PackPixelPresetInput;
  locale: AppLocale;
  onToggle: () => void;
}

export const SwarmArchiveCapsule: React.FC<SwarmArchiveCapsuleProps> = ({
  members,
  x,
  y,
  width,
  height,
  isExpanded,
  pixelPreset,
  locale,
  onToggle,
}) => {
  const previewMembers = members.slice(0, 6);
  const overflowCount = Math.max(0, members.length - previewMembers.length);
  const doneCount = members.filter((m) => m.status === 'done' || m.status === 'retired').length;
  const caption =
    locale === 'es'
      ? `Oleadas · ${doneCount} listos`
      : `Waves · ${doneCount} done`;
  const ariaLabel =
    locale === 'es'
      ? `Abrir archivo de oleadas con ${members.length} agentes`
      : `Open waves archive with ${members.length} agents`;

  return (
    <button
      type="button"
      data-testid="swarm-archive-capsule"
      aria-expanded={isExpanded}
      aria-label={ariaLabel}
      className={`swarm-archive-capsule${isExpanded ? ' swarm-archive-capsule--open' : ''}`}
      style={{
        left: x,
        top: y,
        width,
        height,
      }}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
    >
      <span className="swarm-archive-capsule__dome" aria-hidden="true" />
      <span className="swarm-archive-capsule__content">
        <span className="swarm-archive-capsule__avatars" aria-hidden="true">
          {previewMembers.map((m) => (
            <span key={m.key} className="swarm-archive-capsule__avatar-slot">
              <PackCharacterAvatar
                {...packIdentityProps(m)}
                pixelPreset={pixelPreset}
                size="sm"
              />
            </span>
          ))}
          {overflowCount > 0 && (
            <span className="swarm-archive-capsule__more">+{overflowCount}</span>
          )}
        </span>
        <span className="swarm-archive-capsule__meta">
          <Layers size={11} strokeWidth={1.7} aria-hidden="true" />
          <span className="swarm-archive-capsule__caption">{caption}</span>
          <ChevronRight
            size={12}
            strokeWidth={1.8}
            aria-hidden="true"
            className="swarm-archive-capsule__chevron"
          />
        </span>
      </span>
    </button>
  );
};

export interface SwarmArchiveDrawerProps {
  members: SwarmLivingMember[];
  pixelPreset: PackPixelPresetInput;
  locale: AppLocale;
  statusLabel: (living: SwarmLivingMember, locale: AppLocale) => string;
  onClose: () => void;
  onInspectWorker?: (member: SwarmMember) => void;
}

export const SwarmArchiveDrawer: React.FC<SwarmArchiveDrawerProps> = ({
  members,
  pixelPreset,
  locale,
  statusLabel,
  onClose,
  onInspectWorker,
}) => {
  const title =
    locale === 'es'
      ? `Oleadas archivadas · ${members.length}`
      : `Archived waves · ${members.length}`;
  const closeAria = locale === 'es' ? 'Cerrar archivo de oleadas' : 'Close waves archive';

  return (
    <div
      className="swarm-archive-drawer"
      data-testid="swarm-archive-drawer"
      role="region"
      aria-label={title}
    >
      <div className="swarm-archive-drawer__header">
        <div className="swarm-archive-drawer__title-group">
          <Layers size={13} strokeWidth={1.7} aria-hidden="true" />
          <span className="swarm-archive-drawer__title">{title}</span>
        </div>
        <button
          type="button"
          className="swarm-archive-drawer__close"
          aria-label={closeAria}
          onClick={onClose}
        >
          <X size={13} strokeWidth={1.8} aria-hidden="true" />
        </button>
      </div>
      <div className="swarm-archive-drawer__list">
        {members.map((m) => (
          <button
            key={m.key}
            type="button"
            data-testid={`swarm-archive-item-${m.key}`}
            className="swarm-archive-drawer__row"
            onClick={() => onInspectWorker?.(m.member)}
          >
            <PackCharacterAvatar
              {...packIdentityProps(m)}
              pixelPreset={pixelPreset}
              size="sm"
              showStateDot
            />
            <span className="swarm-archive-drawer__row-text">
              <span className="swarm-archive-drawer__row-name">@{m.rawName}</span>
              <span className="swarm-archive-drawer__row-note">{m.nowLine}</span>
            </span>
            <span className="subagent-badge">{statusLabel(m, locale)}</span>
          </button>
        ))}
      </div>
    </div>
  );
};
