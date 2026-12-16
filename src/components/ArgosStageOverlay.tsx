import React, { useSyncExternalStore } from 'react';
import {
  cancelStageAnnotation,
  confirmStageAnnotation,
  getStageOverlaySnapshot,
  subscribeStageOverlay,
  type StageOverlayAnnotation,
} from '../lib/operator/context/stageOverlayStore';
import './argosStageOverlay.css';

function computeCalloutPosition(ann: StageOverlayAnnotation): { left: number; top: number; placement: 'above' | 'below' } {
  const vw = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1280;
  const approxWidth = 240;
  const clampedLeft = Math.max(12, Math.min(vw - approxWidth - 12, ann.rect.x));
  const preferAbove = ann.rect.y > 76;
  return {
    left: clampedLeft,
    top: preferAbove ? Math.max(12, ann.rect.y - 44) : ann.rect.y + ann.rect.height + 12,
    placement: preferAbove ? 'above' : 'below',
  };
}

export const ArgosStageOverlay: React.FC = () => {
  const snapshot = useSyncExternalStore(
    subscribeStageOverlay,
    getStageOverlaySnapshot,
    getStageOverlaySnapshot
  );

  if (snapshot.annotations.length === 0) {
    return null;
  }

  return (
    <div
      className="argos-stage-overlay"
      data-argos-overlay="true"
      data-testid="argos-stage-overlay"
      aria-live="polite"
    >
      {snapshot.annotations.map((ann) => {
        const callout = computeCalloutPosition(ann);
        const isConfirm = ann.style === 'confirm';
        const showArrow = ann.style === 'arrow';
        const showCallout = Boolean(ann.label) || isConfirm;

        return (
          <React.Fragment key={ann.id}>
            <div
              className={`argos-stage-overlay__ring argos-stage-overlay__ring--${ann.style}`}
              data-testid={`argos-stage-ring-${ann.style}`}
              style={{
                left: `${Math.max(0, ann.rect.x - 4)}px`,
                top: `${Math.max(0, ann.rect.y - 4)}px`,
                width: `${ann.rect.width + 8}px`,
                height: `${ann.rect.height + 8}px`,
              }}
            />

            {showCallout && (
              <div
                className={`argos-stage-overlay__callout argos-stage-overlay__callout--${callout.placement} ${
                  isConfirm ? 'argos-stage-overlay__callout--confirm' : ''
                }`}
                data-testid={isConfirm ? 'argos-stage-confirm-pill' : 'argos-stage-label-pill'}
                style={{
                  left: `${callout.left}px`,
                  top: `${callout.top}px`,
                }}
              >
                {showArrow && (
                  <span className="argos-stage-overlay__pointer-dot" aria-hidden="true" />
                )}
                {ann.label && <span className="argos-stage-overlay__text">{ann.label}</span>}
                {isConfirm && (
                  <div className="argos-stage-overlay__actions">
                    <button
                      type="button"
                      className="argos-stage-overlay__btn argos-stage-overlay__btn--cancel"
                      data-testid="argos-stage-confirm-cancel"
                      onClick={() => cancelStageAnnotation(ann.id)}
                    >
                      {ann.cancelLabel || 'Cancelar'}
                    </button>
                    <button
                      type="button"
                      className="argos-stage-overlay__btn argos-stage-overlay__btn--confirm"
                      data-testid="argos-stage-confirm-accept"
                      onClick={() => {
                        void confirmStageAnnotation(ann.id);
                      }}
                    >
                      {ann.confirmLabel || 'Confirmar'}
                    </button>
                  </div>
                )}
              </div>
            )}
          </React.Fragment>
        );
      })}
    </div>
  );
};
