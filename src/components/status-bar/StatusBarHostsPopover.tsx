import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, Plus, RefreshCw, Search, Server, X } from 'lucide-react';
import type { RemoteNodeInfo, RemoteNodeStatus } from '../../lib/ipc/remote';
import { openRemoteWorkspace } from '../../lib/remoteNodeNav';

export const SSH_RECENT_WORKSPACES_KEY = 'kite.ssh_recent_workspaces';
const POPOVER_WIDTH = 320;
const VIEWPORT_MARGIN = 12;
const SEARCH_THRESHOLD = 6;
const MAX_IDLE_HOSTS = 25;

export interface SavedSshHostEntry {
  id: string;
  host: string;
  username: string;
  folder: string;
  port: number;
  lastConnectedAtUnixMs: number;
}

type HostDotTone = 'online' | 'warning' | 'offline' | 'error';
type HostListItem =
  | { kind: 'remote'; id: string; label: string; subtitle: string; tone: HostDotTone; node: RemoteNodeInfo }
  | { kind: 'ssh'; id: string; label: string; subtitle: string; tone: HostDotTone; ssh: SavedSshHostEntry };

export interface StatusBarHostsPopoverProps {
  id: string;
  anchorRect: DOMRect | null;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  nodes: RemoteNodeInfo[];
  loading?: boolean;
  error?: string | null;
  busyNodeId?: string | null;
  onRefresh?: () => Promise<void> | void;
  onConnectNode?: (nodeId: string) => Promise<unknown> | void;
  onClose: (restoreFocus?: boolean) => void;
  onOpenHosts?: () => void;
  onOpenRemoteNodes?: () => void;
}

function readSavedSshHosts(): SavedSshHostEntry[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(SSH_RECENT_WORKSPACES_KEY) || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is SavedSshHostEntry => {
      if (!item || typeof item !== 'object') return false;
      const rec = item as Record<string, unknown>;
      return typeof rec.id === 'string' && typeof rec.host === 'string' && rec.host.trim().length > 0;
    });
  } catch {
    return [];
  }
}

function extractHostname(baseUrl: string): string {
  try { return new URL(baseUrl).hostname.toLowerCase(); } catch { return baseUrl.trim().toLowerCase(); }
}

function getStatusMeta(status: RemoteNodeStatus): { tone: HostDotTone; subtitle: string; action: string } {
  if (status === 'connected') return { tone: 'online', subtitle: 'Remote Node · Connected', action: 'Open' };
  if (status === 'connecting') return { tone: 'warning', subtitle: 'Remote Node · Connecting…', action: 'Connecting' };
  if (status === 'reconnecting') return { tone: 'warning', subtitle: 'Remote Node · Reconnecting…', action: 'Reconnecting' };
  if (status === 'error') return { tone: 'error', subtitle: 'Remote Node · Needs attention', action: 'Reconnect' };
  return { tone: 'offline', subtitle: 'Remote Node · Offline', action: 'Reconnect' };
}

function statusSortRank(item: HostListItem): number {
  if (item.kind === 'ssh') return 4;
  if (item.node.status === 'connected') return 0;
  if (item.node.status === 'connecting' || item.node.status === 'reconnecting') return 1;
  return item.node.status === 'error' ? 2 : 3;
}

function formatNodeError(raw: string | null | undefined, status: RemoteNodeStatus): string {
  const text = (raw ?? '').trim();
  const lower = text.toLowerCase();
  if (/unauth|401|403|token|forbidden|credential/.test(lower)) {
    return 'Authentication failed. Re-pair or verify the token for this host.';
  }
  if (/timeout|timed out/.test(lower)) return 'Connection timed out. Confirm the host is reachable.';
  if (/refused|econnrefused/.test(lower)) return 'Connection refused. Make sure the remote service is running.';
  if (text.length > 0) return text.length > 180 ? `${text.slice(0, 177)}…` : text;
  return status === 'error' ? 'Could not reach this host. Try reconnecting.' : '';
}

function computePopoverStyle(anchorRect: DOMRect | null): React.CSSProperties {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1366;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 840;
  const effectiveWidth = Math.min(POPOVER_WIDTH, Math.max(240, vw - VIEWPORT_MARGIN * 2));
  const maxLeft = Math.max(VIEWPORT_MARGIN, vw - effectiveWidth - VIEWPORT_MARGIN);
  const desiredLeft = anchorRect ? anchorRect.right - effectiveWidth : maxLeft;
  const left = Math.max(VIEWPORT_MARGIN, Math.min(Math.round(desiredLeft), maxLeft));
  const bottom = anchorRect ? Math.max(32, Math.round(vh - anchorRect.top + 6)) : 32;
  return { left: `${left}px`, bottom: `${bottom}px`, width: `${effectiveWidth}px`, zIndex: 1080 };
}

export const StatusBarHostsPopover: React.FC<StatusBarHostsPopoverProps> = ({
  id, anchorRect, triggerRef, nodes, loading = false, error = null,
  busyNodeId = null, onRefresh, onConnectNode, onClose, onOpenHosts, onOpenRemoteNodes,
}) => {
  const popoverRef = useRef<HTMLDivElement>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [savedSsh, setSavedSsh] = useState<SavedSshHostEntry[]>(() => readSavedSshHosts());
  const [, setResizeTick] = useState(0);

  useEffect(() => { popoverRef.current?.focus({ preventScroll: true }); }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(true); }
    };
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && !popoverRef.current?.contains(target) && !triggerRef.current?.contains(target)) onClose(false);
    };
    const onResize = () => setResizeTick((t) => t + 1);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('resize', onResize);
    };
  }, [onClose, triggerRef]);

  const allRemoteItems = useMemo<HostListItem[]>(() => {
    const seenIds = new Set<string>();
    const seenHosts = new Set<string>();
    const items: HostListItem[] = [];
    for (const node of nodes) {
      if (!node?.id || seenIds.has(node.id)) continue;
      seenIds.add(node.id);
      const meta = getStatusMeta(node.status);
      const label = node.name?.trim() || node.hostName?.trim() || extractHostname(node.baseUrl || node.id);
      seenHosts.add(label.toLowerCase());
      if (node.hostName) seenHosts.add(node.hostName.trim().toLowerCase());
      if (node.baseUrl) seenHosts.add(extractHostname(node.baseUrl));
      items.push({ kind: 'remote', id: node.id, label, subtitle: meta.subtitle, tone: meta.tone, node });
    }
    for (const ssh of savedSsh) {
      const hostKey = ssh.host.trim().toLowerCase();
      const userHost = ssh.username ? `${ssh.username.trim().toLowerCase()}@${hostKey}` : hostKey;
      if (seenHosts.has(hostKey) || seenHosts.has(userHost)) continue;
      seenHosts.add(hostKey);
      seenHosts.add(userHost);
      const label = ssh.username ? `${ssh.username}@${ssh.host}` : ssh.host;
      items.push({ kind: 'ssh', id: `ssh-${ssh.id}`, label, subtitle: 'SSH Host · Saved', tone: 'offline', ssh });
    }
    return items.sort((a, b) => statusSortRank(a) - statusSortRank(b) || a.label.localeCompare(b.label));
  }, [nodes, savedSsh]);

  const showSearch = 1 + allRemoteItems.length > SEARCH_THRESHOLD;
  const onlineCount = 1 + nodes.filter((node) => node.status === 'connected').length;
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const showLocalRow = !normalizedQuery || 'local machine active runtime'.includes(normalizedQuery);
  const filteredRemote = useMemo(
    () => (normalizedQuery
      ? allRemoteItems.filter((item) => `${item.label} ${item.subtitle}`.toLowerCase().includes(normalizedQuery))
      : allRemoteItems),
    [allRemoteItems, normalizedQuery]
  );

  const activeItems = filteredRemote.filter((item) => item.kind === 'remote' && item.node.status === 'connected');
  const idleItems = filteredRemote.filter((item) => !(item.kind === 'remote' && item.node.status === 'connected'));
  const visibleIdle = idleItems.slice(0, MAX_IDLE_HOSTS);
  const overflowCount = Math.max(0, idleItems.length - visibleIdle.length);
  const visibleRemote = [...activeItems, ...visibleIdle];

  const handleRefresh = async () => {
    setIsRefreshing(true);
    setSavedSsh(readSavedSshHosts());
    try { await onRefresh?.(); } finally { setIsRefreshing(false); }
  };

  const handleItemAction = (item: HostListItem) => {
    if (item.kind === 'ssh') { onClose(false); onOpenHosts?.(); return; }
    if (item.node.status === 'connected') {
      onClose(false);
      openRemoteWorkspace({ nodeId: item.node.id, tab: 'overview' });
      return;
    }
    void onConnectNode?.(item.node.id);
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={popoverRef}
      id={id}
      role="dialog"
      aria-label="Hosts and remote connections"
      tabIndex={-1}
      data-testid="statusbar-hosts-popover"
      data-placement="top"
      className="kite-hosts-popover"
      style={computePopoverStyle(anchorRect)}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="kite-hosts-popover__header">
        <div className="kite-hosts-popover__title-group">
          <h2 className="kite-hosts-popover__title">Hosts</h2>
          <span className="kite-hosts-popover__count-pill" data-testid="statusbar-hosts-online-count">
            <span className="kite-hosts-popover__dot kite-hosts-popover__dot--online" aria-hidden="true" />
            {onlineCount} online
          </span>
        </div>
        <button
          type="button"
          className="kite-hosts-popover__icon-btn"
          data-testid="statusbar-hosts-refresh-btn"
          aria-label="Refresh hosts"
          title="Refresh hosts"
          disabled={isRefreshing || loading}
          onClick={() => void handleRefresh()}
        >
          <RefreshCw size={13} className={isRefreshing || loading ? 'kite-hosts-popover__spin' : undefined} aria-hidden="true" />
        </button>
      </div>

      {showSearch && (
        <div className="kite-hosts-popover__search-wrap">
          <Search size={12} className="kite-hosts-popover__search-icon" aria-hidden="true" />
          <input
            type="text"
            className="kite-hosts-popover__search"
            data-testid="statusbar-hosts-search"
            aria-label="Filter hosts"
            placeholder="Filter hosts…"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
          />
          {searchQuery && (
            <button type="button" className="kite-hosts-popover__search-clear" aria-label="Clear filter" onClick={() => setSearchQuery('')}>
              <X size={11} aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      <div className="kite-hosts-popover__list" role="list">
        {error && nodes.length === 0 && (
          <div className="kite-hosts-popover__notice" role="alert" data-testid="statusbar-hosts-global-error">{error}</div>
        )}

        {showLocalRow && (
          <div className="kite-hosts-popover__item" role="listitem" data-testid="statusbar-host-row-local">
            <div className="kite-hosts-popover__row kite-hosts-popover__row--local">
              <div className="kite-hosts-popover__row-main">
                <span className="kite-hosts-popover__dot kite-hosts-popover__dot--online" aria-hidden="true" />
                <div className="kite-hosts-popover__meta">
                  <span className="kite-hosts-popover__label">Local Machine</span>
                  <span className="kite-hosts-popover__subtitle">Active runtime · Local</span>
                </div>
              </div>
              <span className="kite-hosts-popover__badge">Active</span>
            </div>
          </div>
        )}

        {visibleRemote.length > 0 && showLocalRow && <div className="kite-hosts-popover__divider" role="separator" />}

        {visibleRemote.map((item) => {
          const isRemote = item.kind === 'remote';
          const isBusy = isRemote && (busyNodeId === item.node.id || item.node.status === 'connecting' || item.node.status === 'reconnecting');
          const actionLabel = isRemote ? getStatusMeta(item.node.status).action : 'Manage';
          const errorMessage = isRemote && (item.node.status === 'error' || item.node.lastError)
            ? formatNodeError(item.node.lastError, item.node.status)
            : '';

          return (
            <div key={item.id} className="kite-hosts-popover__item" role="listitem" data-testid={`statusbar-host-row-${item.id}`}>
              <div className="kite-hosts-popover__row">
                <div className="kite-hosts-popover__row-main">
                  <span className={`kite-hosts-popover__dot kite-hosts-popover__dot--${item.tone}`} aria-hidden="true" />
                  <div className="kite-hosts-popover__meta">
                    <span className="kite-hosts-popover__label">{item.label}</span>
                    <span className="kite-hosts-popover__subtitle">{item.subtitle}</span>
                  </div>
                </div>
                <button
                  type="button"
                  className={`kite-hosts-popover__action${isBusy ? ' kite-hosts-popover__action--visible' : ''}`}
                  data-testid={`statusbar-host-action-${item.id}`}
                  disabled={isBusy}
                  onClick={() => handleItemAction(item)}
                >
                  {isBusy ? <Loader2 size={11} className="kite-hosts-popover__spin" aria-hidden="true" /> : null}
                  <span>{actionLabel}</span>
                </button>
              </div>
              {errorMessage && isRemote && (
                <div className="kite-hosts-popover__error-strip" role="alert" data-testid={`statusbar-host-error-${item.node.id}`}>
                  <span className="kite-hosts-popover__error-text">{errorMessage}</span>
                  <button
                    type="button"
                    className="kite-hosts-popover__retry-btn"
                    data-testid={`statusbar-host-retry-${item.node.id}`}
                    disabled={isBusy}
                    onClick={() => void onConnectNode?.(item.node.id)}
                  >
                    Retry
                  </button>
                </div>
              )}
            </div>
          );
        })}

        {allRemoteItems.length === 0 && !normalizedQuery && (
          <div className="kite-hosts-popover__empty">No remote hosts configured</div>
        )}
        {!showLocalRow && visibleRemote.length === 0 && (
          <div className="kite-hosts-popover__empty" data-testid="statusbar-hosts-empty-search">
            No hosts match &ldquo;{searchQuery}&rdquo;.
          </div>
        )}
        {overflowCount > 0 && (
          <div className="kite-hosts-popover__overflow" data-testid="statusbar-hosts-overflow">
            +{overflowCount} more idle {overflowCount === 1 ? 'host' : 'hosts'} — manage in Remote Nodes
          </div>
        )}
      </div>

      <div className="kite-hosts-popover__footer">
        <button type="button" className="kite-hosts-popover__footer-btn" data-testid="statusbar-hosts-connect-ssh" onClick={() => { onClose(false); onOpenHosts?.(); }}>
          <Plus size={13} aria-hidden="true" />
          <span>Connect via SSH…</span>
        </button>
        <button type="button" className="kite-hosts-popover__footer-btn kite-hosts-popover__footer-btn--muted" data-testid="statusbar-hosts-manage-remote" onClick={() => { onClose(false); onOpenRemoteNodes?.(); }}>
          <Server size={13} aria-hidden="true" />
          <span>Manage Remote Nodes…</span>
        </button>
      </div>
    </div>,
    document.body
  );
};
