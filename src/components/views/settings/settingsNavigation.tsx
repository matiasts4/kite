import React, { createContext, useContext, useEffect } from 'react';
import { createPortal } from 'react-dom';
import type { SettingsTabId } from './types';

export interface SettingsHistoryEntry {
  tab: SettingsTabId;
  subviewKey: string | null;
  label?: string;
}

export interface SettingsHeaderMeta {
  title: string;
  subtitle?: string;
  parentLabel?: string;
}

export interface SettingsNavigationContextValue {
  /** True when rendered inside the SettingsView navigation shell. */
  isInSettings: boolean;
  activeTab: SettingsTabId;
  activeSubviewKey: string | null;
  canGoBack: boolean;
  canGoForward: boolean;
  previousEntry: SettingsHistoryEntry | null;
  nextEntry: SettingsHistoryEntry | null;
  subviewHost: HTMLDivElement | null;
  navigateTab: (tab: SettingsTabId) => void;
  pushSubview: (subviewKey: string, label?: string) => void;
  exitSubview: (opts?: { replace?: boolean }) => void;
  goBack: () => void;
  goForward: () => void;
  setHeaderMeta: (meta: SettingsHeaderMeta | null) => void;
}

const noop = () => {};

const DISCONNECTED_CONTEXT: SettingsNavigationContextValue = {
  isInSettings: false,
  activeTab: 'general',
  activeSubviewKey: null,
  canGoBack: false,
  canGoForward: false,
  previousEntry: null,
  nextEntry: null,
  subviewHost: null,
  navigateTab: noop,
  pushSubview: noop,
  exitSubview: noop,
  goBack: noop,
  goForward: noop,
  setHeaderMeta: noop,
};

export const SettingsNavigationContext =
  createContext<SettingsNavigationContextValue>(DISCONNECTED_CONTEXT);

export function useSettingsNavigation(): SettingsNavigationContextValue {
  return useContext(SettingsNavigationContext);
}

export interface SettingsInlineSubviewProps {
  title: string;
  subtitle?: string;
  parentLabel?: string;
  className?: string;
  testId?: string;
  children: React.ReactNode;
}

/**
 * Portals an inline subview into the Settings modal's wide content column
 * while updating the Settings top heading with breadcrumb + subview metadata.
 * Falls back to rendering inline in place if the portal host is not yet mounted.
 */
export const SettingsInlineSubview: React.FC<SettingsInlineSubviewProps> = ({
  title,
  subtitle,
  parentLabel,
  className,
  testId,
  children,
}) => {
  const { subviewHost, setHeaderMeta } = useSettingsNavigation();

  useEffect(() => {
    setHeaderMeta({ title, subtitle, parentLabel });
    return () => {
      setHeaderMeta(null);
    };
  }, [title, subtitle, parentLabel, setHeaderMeta]);

  const body = (
    <div
      className={['settings-inline-subview', className].filter(Boolean).join(' ')}
      data-testid={testId}
    >
      {children}
    </div>
  );

  if (subviewHost) {
    return createPortal(body, subviewHost);
  }

  return body;
};
