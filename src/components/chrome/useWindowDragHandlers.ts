import { useCallback, type MouseEvent } from 'react';
import { windowControls } from '../../lib/ipc';

function isNativeTauriRuntime(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  const win = window as { __TAURI_INTERNALS__?: unknown; __TAURI__?: unknown };
  return Boolean(win.__TAURI_INTERNALS__ || win.__TAURI__);
}

/**
 * Interactive elements inside a drag region that must receive normal pointer
 * events instead of starting a native window drag or toggling maximize.
 */
export const NON_DRAG_SELECTOR =
  'button, input, select, textarea, a, [role="tab"], [role="menu"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="dialog"], [data-dock-menu-backdrop], [data-no-drag], fieldset';

export interface UseWindowDragHandlersOptions {
  /** Optional callback invoked after double-click maximize toggles. */
  onMaximizeToggled?: () => void;
}

export interface WindowDragHandlers {
  onMouseDown: (event: MouseEvent<HTMLElement>) => void;
  onDoubleClick: (event: MouseEvent<HTMLElement>) => void;
}

function isDraggableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  if (target.closest('[data-tauri-drag-region="false"]')) {
    return false;
  }
  return Boolean(
    target.closest('[data-tauri-drag-region]') &&
      !target.closest(NON_DRAG_SELECTOR),
  );
}

/**
 * Shared pointer handlers for top shell chrome bands (`SidebarTopChrome`,
 * `CollapsedSidebarChrome`, `CenterShellHeader`, `WorkbenchTabStrip`, `DockTabBar`).
 *
 * Inside Tauri runtime, the built-in `data-tauri-drag-region="deep"` listener
 * owns native dragging and double-click maximize so we defer here to avoid
 * racing duplicate `start_dragging` / `toggleMaximize` calls. Outside Tauri
 * (e.g. unit tests), these handlers drive `windowControls` directly.
 */
export function useWindowDragHandlers(
  options: UseWindowDragHandlersOptions = {},
): WindowDragHandlers {
  const { onMaximizeToggled } = options;

  const onMouseDown = useCallback((event: MouseEvent<HTMLElement>) => {
    if (event.buttons !== 1 || event.detail > 1) {
      return;
    }
    if (isNativeTauriRuntime()) {
      return;
    }
    if (!isDraggableTarget(event.target)) {
      return;
    }
    void Promise.resolve(windowControls.startDragging()).catch((err) => {
      console.debug('Window startDragging skipped:', err);
    });
  }, []);

  const onDoubleClick = useCallback(
    (event: MouseEvent<HTMLElement>) => {
      if (isNativeTauriRuntime()) {
        return;
      }
      if (!isDraggableTarget(event.target)) {
        return;
      }
      void Promise.resolve(windowControls.toggleMaximize())
        .then(() => {
          onMaximizeToggled?.();
        })
        .catch((err) => {
          console.error('Window toggleMaximize failed:', err);
        });
    },
    [onMaximizeToggled],
  );

  return { onMouseDown, onDoubleClick };
}
