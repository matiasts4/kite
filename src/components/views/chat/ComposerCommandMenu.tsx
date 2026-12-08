import { useEffect, useId, useRef } from 'react';
import type { ProviderSlashCommand } from '../../../types';
import { useMessages } from '../../../lib/i18n/react';
import {
  chatComposerToolsMessages,
  type ChatComposerToolsKey,
} from '../../../lib/i18n/messages/chatComposerTools';
import { composerMenuStyle } from './composer/composerMenu';
import {
  buildCommandMenuItems,
  type CommandMenuItem,
  type CommandMenuItemKind,
} from './composerCommandModel';

export interface ControlledComposerCommandMenuProps {
  items: readonly CommandMenuItem[];
  activeIndex: number;
  onHoverIndex: (index: number) => void;
  onPickItem: (item: CommandMenuItem) => void;
  listboxId: string;
  mode: 'command' | 'skill';
}

export interface LegacyComposerCommandMenuProps {
  query: string;
  skills: readonly string[];
  onPick: (value: string) => void;
  provider?: string;
  providerCommands?: readonly ProviderSlashCommand[];
}

export type ComposerCommandMenuProps =
  | ControlledComposerCommandMenuProps
  | LegacyComposerCommandMenuProps;

function sectionLabelKey(kind: CommandMenuItemKind): ChatComposerToolsKey {
  switch (kind) {
    case 'command':
      return 'commandsSection';
    case 'provider-command':
      return 'providerSection';
    case 'skill':
      return 'skillsSection';
  }
}

export function ComposerCommandMenu(props: ComposerCommandMenuProps) {
  const { locale, t } = useMessages(chatComposerToolsMessages);
  const fallbackId = useId();
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const isControlled = 'items' in props;
  const items: readonly CommandMenuItem[] = isControlled
    ? props.items
    : (() => {
        const trimmed = props.query.trim();
        const trigger = trimmed.startsWith('$') ? '$' : '/';
        const needle = trimmed.startsWith('/') || trimmed.startsWith('$') ? trimmed.slice(1) : trimmed;
        return buildCommandMenuItems({
          trigger,
          query: needle,
          position: 'start',
          provider: props.provider,
          skills: props.skills,
          providerCommands: props.providerCommands,
          locale,
        });
      })();

  const mode: 'command' | 'skill' = isControlled
    ? props.mode
    : props.query.trim().startsWith('$')
      ? 'skill'
      : 'command';
  const listboxId = isControlled ? props.listboxId : `composer-command-menu-${fallbackId}`;
  const activeIndex = isControlled
    ? Math.max(0, Math.min(props.activeIndex, Math.max(items.length - 1, 0)))
    : 0;

  useEffect(() => {
    const activeOption = optionRefs.current[activeIndex];
    activeOption?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, items.length]);

  if (items.length === 0) return null;

  const distinctKinds = new Set(items.map((item) => item.kind));
  const showSections = distinctKinds.size > 1;
  let lastKind: CommandMenuItemKind | null = null;

  const handlePick = (item: CommandMenuItem) => {
    if (isControlled) {
      props.onPickItem(item);
    } else {
      props.onPick(item.insertText);
    }
  };

  return (
    <div
      id={listboxId}
      className="composer-command-menu rounded-card"
      style={composerMenuStyle({})}
      role="listbox"
      aria-label={mode === 'skill' ? t('skillsSection') : t('commandsSection')}
    >
      {items.map((item, idx) => {
        const isActive = idx === activeIndex;
        const showHeader = showSections && item.kind !== lastKind;
        lastKind = item.kind;

        return (
          <div key={item.id} className="composer-command-menu__group">
            {showHeader ? (
              <div className="composer-command-menu__section" aria-hidden="true">
                {t(sectionLabelKey(item.kind))}
              </div>
            ) : null}
            <button
              id={`${listboxId}-opt-${idx}`}
              ref={(node) => {
                optionRefs.current[idx] = node;
              }}
              type="button"
              role="option"
              aria-selected={isActive}
              aria-label={item.label}
              title={item.description}
              className={
                isActive
                  ? 'composer-command-menu__option composer-command-menu__option--active'
                  : 'composer-command-menu__option'
              }
              onMouseEnter={() => {
                if (isControlled) props.onHoverIndex(idx);
              }}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => handlePick(item)}
            >
              <span className="composer-command-menu__row">
                <span className="composer-command-menu__name">{item.label}</span>
                {item.hint ? (
                  <span className="composer-command-menu__hint">{item.hint}</span>
                ) : null}
                {item.badge ? (
                  <span className="composer-command-menu__badge">{item.badge}</span>
                ) : null}
              </span>
              {item.description ? (
                <span className="composer-command-menu__desc">{item.description}</span>
              ) : null}
            </button>
          </div>
        );
      })}
      <div className="composer-command-menu__footer" aria-hidden="true">
        <span>{t('commandFooterNavigate')}</span>
        <span>{t('commandFooterSelect')}</span>
        <span>{t('commandFooterClose')}</span>
      </div>
    </div>
  );
}
