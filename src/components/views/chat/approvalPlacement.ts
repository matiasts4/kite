import { useCallback, useEffect, useState } from 'react';

export type ApprovalPlacement = 'inline' | 'docked';

export const APPROVAL_PLACEMENT_STORAGE_KEY = 'kite:approval-placement';
export const APPROVAL_PLACEMENT_EVENT = 'kite:approval-placement-changed';

export function getApprovalPlacement(): ApprovalPlacement {
  if (typeof window === 'undefined') return 'inline';
  try {
    const raw = window.localStorage.getItem(APPROVAL_PLACEMENT_STORAGE_KEY);
    if (raw === 'docked' || raw === 'inline') {
      return raw;
    }
  } catch (err) {
    console.warn('[approvalPlacement] Failed to read placement preference:', err);
  }
  return 'inline';
}

export function setApprovalPlacement(next: ApprovalPlacement): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(APPROVAL_PLACEMENT_STORAGE_KEY, next);
  } catch (err) {
    console.warn('[approvalPlacement] Failed to persist placement preference:', err);
  }
  window.dispatchEvent(
    new CustomEvent<{ placement: ApprovalPlacement }>(APPROVAL_PLACEMENT_EVENT, {
      detail: { placement: next },
    }),
  );
}

export function useApprovalPlacement(): [ApprovalPlacement, (next: ApprovalPlacement) => void] {
  const [placement, setPlacementState] = useState<ApprovalPlacement>(getApprovalPlacement);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onChanged = (ev: Event) => {
      const next = (ev as CustomEvent<{ placement?: ApprovalPlacement }>).detail?.placement;
      if (next === 'inline' || next === 'docked') {
        setPlacementState(next);
      } else {
        setPlacementState(getApprovalPlacement());
      }
    };
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === APPROVAL_PLACEMENT_STORAGE_KEY) {
        setPlacementState(getApprovalPlacement());
      }
    };
    window.addEventListener(APPROVAL_PLACEMENT_EVENT, onChanged);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(APPROVAL_PLACEMENT_EVENT, onChanged);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const updatePlacement = useCallback((next: ApprovalPlacement) => {
    setPlacementState(next);
    setApprovalPlacement(next);
  }, []);

  return [placement, updatePlacement];
}
