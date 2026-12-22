import React from 'react';
import type { WorkbenchDropZone } from './workbenchUiTypes';
import './workbench.css';

export interface WorkbenchDropOverlayProps {
  activeZone: WorkbenchDropZone | null;
  visible?: boolean;
  label?: string;
  className?: string;
}

const ZONE_LABELS: Record<WorkbenchDropZone, string> = {
  left: 'Split Left',
  right: 'Split Right',
  top: 'Split Top',
  bottom: 'Split Bottom',
  center: 'Move to Pane',
};

export const WorkbenchDropOverlay: React.FC<WorkbenchDropOverlayProps> = ({
  activeZone,
  visible,
  label,
  className,
}) => {
  const shouldShow = visible ?? activeZone !== null;
  if (!shouldShow || !activeZone) {
    return null;
  }

  const rootClassName = className
    ? `workbench-drop-overlay ${className}`
    : 'workbench-drop-overlay';
  const badgeText = label ?? ZONE_LABELS[activeZone];

  return (
    <div
      className={rootClassName}
      data-testid="workbench-drop-overlay"
      data-drop-zone={activeZone}
      aria-live="polite"
    >
      <div
        className={`workbench-drop-overlay__preview workbench-drop-overlay__preview--${activeZone}`}
        data-testid={`workbench-drop-preview-${activeZone}`}
      >
        <span className="workbench-drop-overlay__badge">{badgeText}</span>
      </div>
    </div>
  );
};
