import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  CheckIcon,
  ChevronDownIcon,
  GitBranchIcon,
  PlusIcon,
  SearchIcon,
} from './ChatIcons';
import {
  anchoredPopoverPositionStyle,
  getAnchoredPopoverCoords,
  type PopoverCoords,
} from './composer/anchoredPosition';
import { composerMenuStyle } from './composer/composerMenu';
import { useMessages } from '../../../lib/i18n/react';
import { chatViewCoreMessages } from '../../../lib/i18n/messages/chatViewCore';
import './styles/git-branch-menu.css';

export interface GitBranchMenuProps {
  currentBranch?: string | null;
  branches: string[];
  loading?: boolean;
  error?: string | null;
  /** Which direction the popover prefers to open relative to the trigger. */
  placement?: 'top' | 'bottom';
  /** Trigger visual preset so top header and bottom composer match their native chrome. */
  triggerVariant?: 'header' | 'composer';
  /** Optional controlled open state (e.g. from useThreadBranches). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Optional callback fired right before opening (e.g. to refresh branches or close sibling menus). */
  onWillOpen?: () => void;
  onSelectBranch: (branch: string) => void | Promise<void>;
  onCreateBranch?: (branchName: string) => void | Promise<void>;
  onClearError?: () => void;
  /** Render the popover via document.body portal (default true). Set false for embedded previews. */
  portal?: boolean;
  /** Auto-focus the search/create input when opened (default true). */
  autoFocus?: boolean;
  /** Optional ARIA label override for the branch dialog. */
  dialogAriaLabel?: string;
  /** Optional external wrapper ref (e.g. useThreadBranches.branchDropdownRef). */
  containerRef?: React.RefObject<HTMLDivElement>;
  className?: string;
}

const MENU_WIDTH = 256;
const MENU_ESTIMATED_HEIGHT = 276;

export const GitBranchMenu: React.FC<GitBranchMenuProps> = ({
  currentBranch,
  branches,
  loading = false,
  error = null,
  placement = 'bottom',
  triggerVariant = 'header',
  open: controlledOpen,
  onOpenChange,
  onWillOpen,
  onSelectBranch,
  onCreateBranch,
  onClearError,
  portal = true,
  autoFocus = true,
  dialogAriaLabel,
  containerRef,
  className = '',
}) => {
  const { t } = useMessages(chatViewCoreMessages);
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [newBranchName, setNewBranchName] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [coords, setCoords] = useState<PopoverCoords | null>(null);

  const internalWrapRef = useRef<HTMLDivElement | null>(null);
  const wrapRef = containerRef ?? internalWrapRef;
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const createInputRef = useRef<HTMLInputElement | null>(null);

  const isControlled = controlledOpen !== undefined;
  const isOpen = isControlled ? controlledOpen : uncontrolledOpen;
  const effectiveError = error ?? localError;

  const setOpen = useCallback(
    (next: boolean) => {
      if (!isControlled) setUncontrolledOpen(next);
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange],
  );

  const effectiveBranches = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const raw of branches) {
      const name = raw.trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      list.push(name);
    }
    const current = currentBranch?.trim();
    if (current && !seen.has(current)) {
      list.unshift(current);
    }
    return list;
  }, [branches, currentBranch]);

  const filteredBranches = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return effectiveBranches;
    return effectiveBranches.filter((b) => b.toLowerCase().includes(q));
  }, [effectiveBranches, search]);

  const exactMatchExists = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return effectiveBranches.some((b) => b.toLowerCase() === q);
  }, [effectiveBranches, search]);

  const updatePosition = useCallback(() => {
    if (!portal || !triggerRef.current) return;
    setCoords(
      getAnchoredPopoverCoords(
        triggerRef.current,
        MENU_WIDTH,
        MENU_ESTIMATED_HEIGHT,
        6,
        placement,
      ),
    );
  }, [placement, portal]);

  useLayoutEffect(() => {
    if (isOpen && portal) {
      updatePosition();
    } else if (!isOpen) {
      setCoords(null);
    }
  }, [isOpen, portal, updatePosition, isCreating, effectiveError]);

  useEffect(() => {
    if (!isOpen) return;
    const handleOutside = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      const inTrigger = triggerRef.current?.contains(target);
      const inMenu = menuRef.current?.contains(target);
      const inWrap = wrapRef.current?.contains(target);
      if (!inTrigger && !inMenu && !inWrap) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (isCreating) {
          event.stopPropagation();
          setIsCreating(false);
          setNewBranchName('');
          return;
        }
        setOpen(false);
      }
    };
    const handleScroll = (event: Event) => {
      if (menuRef.current && event.target instanceof Node && menuRef.current.contains(event.target)) {
        return;
      }
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > window.innerHeight) {
        setOpen(false);
        return;
      }
      updatePosition();
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKeyDown);
    if (portal) {
      window.addEventListener('resize', updatePosition);
      window.addEventListener('scroll', handleScroll, true);
    }
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKeyDown);
      if (portal) {
        window.removeEventListener('resize', updatePosition);
        window.removeEventListener('scroll', handleScroll, true);
      }
    };
  }, [isOpen, isCreating, portal, setOpen, updatePosition, wrapRef]);

  useEffect(() => {
    if (!isOpen || !autoFocus) return;
    requestAnimationFrame(() => {
      if (isCreating) {
        createInputRef.current?.focus();
      } else {
        searchInputRef.current?.focus();
      }
    });
  }, [isOpen, isCreating, autoFocus]);

  const handleToggle = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const next = !isOpen;
    if (next) {
      setSearch('');
      setIsCreating(false);
      setNewBranchName('');
      setLocalError(null);
      onClearError?.();
      onWillOpen?.();
    }
    setOpen(next);
  };

  const handleSelect = async (branch: string) => {
    setLocalError(null);
    try {
      await onSelectBranch(branch);
      setOpen(false);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSubmitCreate = async () => {
    const trimmed = newBranchName.trim();
    if (!trimmed || !onCreateBranch) return;
    setLocalError(null);
    try {
      await onCreateBranch(trimmed);
      setIsCreating(false);
      setNewBranchName('');
      setOpen(false);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    }
  };

  const displayLabel = currentBranch || t('branchFallback');
  const triggerClassName =
    triggerVariant === 'composer'
      ? `kite-context-strip-btn kite-branch-menu__trigger kite-branch-menu__trigger--composer${
          isOpen ? ' kite-branch-menu__trigger--open' : ''
        }`
      : `chat-thread-header__branch-btn kite-branch-menu__trigger kite-branch-menu__trigger--header${
          isOpen ? ' chat-thread-header__branch-btn--active kite-branch-menu__trigger--open' : ''
        }`;

  const popoverBody = (
    <div
      ref={menuRef}
      role="dialog"
      aria-label={dialogAriaLabel ?? t('gitBranchesHeader')}
      data-testid="git-branch-menu-popover"
      data-placement={placement}
      data-no-drag
      data-tauri-drag-region="false"
      className={`canto-kite-scope kite-floating-card kite-branch-menu__popover${
        portal ? ' kite-branch-menu__popover--portaled' : ` kite-branch-menu__popover--inline kite-branch-menu__popover--${placement}`
      }`}
      style={
        portal && coords
          ? composerMenuStyle(anchoredPopoverPositionStyle(coords))
          : undefined
      }
      onClick={(event) => event.stopPropagation()}
    >
      <div className="kite-branch-menu__header">
        <span className="kite-branch-menu__heading">
          <span>{t('gitBranchesHeader')}</span>
          {effectiveBranches.length > 0 && !isCreating ? (
            <span className="kite-branch-menu__count">{effectiveBranches.length}</span>
          ) : null}
        </span>
        {onCreateBranch && !isCreating ? (
          <button
            type="button"
            className="kite-branch-menu__new-btn"
            data-testid="git-branch-new-btn"
            onClick={() => {
              setIsCreating(true);
              setNewBranchName(search.trim());
              setLocalError(null);
              onClearError?.();
            }}
            title={t('createNewBranchTitle')}
          >
            <PlusIcon size={11} />
            <span>{t('newShort')}</span>
          </button>
        ) : null}
      </div>

      {effectiveError ? (
        <div className="kite-branch-menu__error" role="alert">
          {effectiveError}
        </div>
      ) : null}

      {isCreating ? (
        <div className="kite-branch-menu__create-box" data-testid="git-branch-create-box">
          <input
            ref={createInputRef}
            type="text"
            className="kite-branch-menu__create-input"
            placeholder={t('branchNamePlaceholder')}
            value={newBranchName}
            onChange={(event) => setNewBranchName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void handleSubmitCreate();
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                setIsCreating(false);
                setNewBranchName('');
              }
            }}
          />
          <div className="kite-branch-menu__create-actions">
            <button
              type="button"
              className="kite-branch-menu__btn kite-branch-menu__btn--primary"
              onClick={() => void handleSubmitCreate()}
              disabled={!newBranchName.trim()}
            >
              {t('create')}
            </button>
            <button
              type="button"
              className="kite-branch-menu__btn"
              onClick={() => {
                setIsCreating(false);
                setNewBranchName('');
              }}
            >
              {t('cancel')}
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="kite-branch-menu__search">
            <SearchIcon size={12} className="kite-branch-menu__search-icon" />
            <input
              ref={searchInputRef}
              type="text"
              placeholder={t('filterBranchesPlaceholder')}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>

          <div className="kite-branch-menu__list scroll-quiet" role="listbox" aria-label={t('gitBranchesHeader')}>
            {loading ? (
              <div className="kite-branch-menu__state">{t('loadingBranches')}</div>
            ) : filteredBranches.length > 0 ? (
              filteredBranches.map((branch) => {
                const isCurrent = branch === currentBranch;
                return (
                  <button
                    key={branch}
                    type="button"
                    role="option"
                    aria-selected={isCurrent}
                    className={`kite-branch-menu__item${
                      isCurrent ? ' kite-branch-menu__item--selected' : ''
                    }`}
                    onClick={() => void handleSelect(branch)}
                  >
                    <GitBranchIcon size={12} className="kite-branch-menu__item-icon" />
                    <span className="kite-branch-menu__item-name">{branch}</span>
                    {isCurrent ? (
                      <CheckIcon size={12} className="kite-branch-menu__item-check" />
                    ) : null}
                  </button>
                );
              })
            ) : (
              <div className="kite-branch-menu__state">
                {search.trim() && onCreateBranch ? (
                  <button
                    type="button"
                    className="kite-branch-menu__create-quick"
                    onClick={() => {
                      setNewBranchName(search.trim());
                      setIsCreating(true);
                    }}
                  >
                    <PlusIcon size={12} />
                    <span>{t('createNamedBranch', { name: search.trim() })}</span>
                  </button>
                ) : (
                  t('noBranchesFound')
                )}
              </div>
            )}

            {!loading && search.trim() && filteredBranches.length > 0 && !exactMatchExists && onCreateBranch ? (
              <button
                type="button"
                className="kite-branch-menu__item kite-branch-menu__item--create"
                onClick={() => {
                  setNewBranchName(search.trim());
                  setIsCreating(true);
                }}
              >
                <PlusIcon size={12} className="kite-branch-menu__item-icon" />
                <span className="kite-branch-menu__item-name">
                  {t('createNamedBranch', { name: search.trim() })}
                </span>
              </button>
            ) : null}
          </div>
        </>
      )}
    </div>
  );

  return (
    <div
      ref={wrapRef}
      className={`kite-branch-menu${className ? ` ${className}` : ''}`}
      data-testid="git-branch-menu"
    >
      <button
        ref={triggerRef}
        type="button"
        className={triggerClassName}
        data-testid="git-branch-menu-trigger"
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        title={t('gitBranchTitle', { branch: currentBranch || t('detachedBranch') })}
        onClick={handleToggle}
      >
        <GitBranchIcon size={triggerVariant === 'composer' ? 13 : 11} className="kite-branch-menu__trigger-icon" />
        <span className="kite-branch-menu__trigger-label">{displayLabel}</span>
        <ChevronDownIcon
          size={10}
          className={`kite-branch-menu__chevron${isOpen ? ' kite-branch-menu__chevron--open' : ''}`}
        />
      </button>

      {isOpen && (portal ? coords && createPortal(popoverBody, document.body) : popoverBody)}
    </div>
  );
};
