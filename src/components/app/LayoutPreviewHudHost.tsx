import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { openMarketplace } from '../../lib/marketplaceNav';
import {
  LayoutPreviewHud,
  SETTINGS_PREVIEW_HUD_EVENT,
  type SettingsPreviewHudDetail,
} from '../views/settings/LayoutPreviewHud';

export const LayoutPreviewHudHost: React.FC = () => {
  const [previewHud, setPreviewHud] = useState<SettingsPreviewHudDetail | null>(null);
  const [previewHudBusy, setPreviewHudBusy] = useState(false);

  useEffect(() => {
    const handlePreviewHudEvent = (e: Event) => {
      const detail = (e as CustomEvent<SettingsPreviewHudDetail>).detail;
      if (!detail || !detail.active) {
        setPreviewHud(null);
        setPreviewHudBusy(false);
        return;
      }
      setPreviewHud(detail);
    };
    window.addEventListener(SETTINGS_PREVIEW_HUD_EVENT, handlePreviewHudEvent);
    return () => window.removeEventListener(SETTINGS_PREVIEW_HUD_EVENT, handlePreviewHudEvent);
  }, []);

  const handleReturn = useCallback(() => {
    setPreviewHud(null);
    openMarketplace({ pillar: 'layouts', subTab: 'installed' });
  }, []);

  const handleRevert = useCallback(() => {
    const revert = previewHud?.onRevert;
    setPreviewHud(null);
    revert?.();
    openMarketplace({ pillar: 'layouts', subTab: 'installed' });
  }, [previewHud]);

  const handleConfirm = useCallback(async () => {
    if (previewHudBusy) return;
    const confirm = previewHud?.onConfirm;
    setPreviewHudBusy(true);
    try {
      await confirm?.();
    } catch (err) {
      console.warn('[LayoutPreviewHudHost] Failed confirming layout preview:', err);
    } finally {
      setPreviewHudBusy(false);
      setPreviewHud(null);
    }
  }, [previewHud, previewHudBusy]);

  useEffect(() => {
    if (!previewHud?.active) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      handleRevert();
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [previewHud?.active, handleRevert]);

  const isActive = Boolean(previewHud?.active);
  if (!isActive) return null;

  const hudNode = (
    <LayoutPreviewHud
      active={isActive}
      busy={previewHudBusy}
      layoutId={previewHud?.layoutId}
      layoutName={previewHud?.layoutName}
      onConfirm={() => void handleConfirm()}
      onReturnToGallery={handleReturn}
      onRevert={handleRevert}
    />
  );

  if (typeof document !== 'undefined') {
    const portalTarget = document.querySelector('.app-frame--scaled') ?? document.body;
    return createPortal(hudNode, portalTarget);
  }

  return hudNode;
};
