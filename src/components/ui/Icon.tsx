import React from 'react';
import { translate } from '../../lib/i18n';
import { modsSecondaryAndArgosUiMessages } from '../../lib/i18n/messages/modsSecondaryAndArgosUi';
import {
  AlertCircle,
  Blocks,
  Bot,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Columns2,
  Copy,
  Flame,
  Folder,
  FolderTree,
  GitCompareArrows,
  Globe,
  Kanban,
  LayoutGrid,
  List,
  ListTodo,
  Maximize2,
  MessageSquareQuote,
  Mic,
  Minimize2,
  MoreHorizontal,
  NotebookPen,
  PanelLeft,
  PanelRight,
  Plus,
  Puzzle,
  RefreshCw,
  Rows2,
  Search,
  Settings,
  Sparkles,
  Terminal,
  Timer,
  Trash2,
  Waypoints,
  WrapText,
  X,
  type LucideIcon,
  type LucideProps,
} from 'lucide-react';

export const ICON_SIZES = {
  xs: 12,
  sm: 14,
  md: 16,
  lg: 20,
} as const;

export type IconSize = keyof typeof ICON_SIZES | number;

/**
 * First-party semantic icon registry for Kite Code workspace, dock, and UI controls.
 */
export const ICON_REGISTRY = {
  dashboard: LayoutGrid,
  browser: Globe,
  files: Folder,
  'file-tree': FolderTree,
  diffs: GitCompareArrows,
  tasks: ListTodo,
  prompts: MessageSquareQuote,
  subagents: Waypoints,
  'voice-transcript': Mic,
  apps: Sparkles,
  sidecar: Puzzle,
  'mcp-app': Blocks,
  'focus-timer': Timer,
  scratchpad: NotebookPen,
  'bomb-sprint': Flame,
  close: X,
  plus: Plus,
  search: Search,
  settings: Settings,
  trash: Trash2,
  copy: Copy,
  check: Check,
  maximize: Maximize2,
  minimize: Minimize2,
  more: MoreHorizontal,
  'chevron-left': ChevronLeft,
  'chevron-right': ChevronRight,
  'chevron-down': ChevronDown,
  'chevron-up': ChevronUp,
  terminal: Terminal,
  bot: Bot,
  sparkles: Sparkles,
  'panel-left': PanelLeft,
  'panel-right': PanelRight,
  refresh: RefreshCw,
  alert: AlertCircle,
  columns: Columns2,
  rows: Rows2,
  kanban: Kanban,
  list: List,
  'wrap-text': WrapText,
} as const satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICON_REGISTRY;

export type IconPackId = 'lucide-default' | 'thin-editorial' | 'bold-geometric' | 'rounded';

export interface IconPackProfile {
  id: IconPackId;
  label: string;
  restingStrokeWidth: number;
  activeStrokeWidth: number;
  scale: number;
}

export const ICON_PACK_PROFILES: Record<IconPackId, IconPackProfile> = {
  'lucide-default': {
    id: 'lucide-default',
    get label() {
      return translate(modsSecondaryAndArgosUiMessages, 'iconPackDefault');
    },
    restingStrokeWidth: 1.75,
    activeStrokeWidth: 2,
    scale: 1,
  },
  'thin-editorial': {
    id: 'thin-editorial',
    get label() {
      return translate(modsSecondaryAndArgosUiMessages, 'iconPackThinEditorial');
    },
    restingStrokeWidth: 1.35,
    activeStrokeWidth: 1.65,
    scale: 1,
  },
  'bold-geometric': {
    id: 'bold-geometric',
    get label() {
      return translate(modsSecondaryAndArgosUiMessages, 'iconPackBoldGeometric');
    },
    restingStrokeWidth: 2.1,
    activeStrokeWidth: 2.4,
    scale: 1,
  },
  rounded: {
    id: 'rounded',
    get label() {
      return translate(modsSecondaryAndArgosUiMessages, 'iconPackRounded');
    },
    restingStrokeWidth: 1.85,
    activeStrokeWidth: 2.15,
    scale: 1,
  },
};

function isIconPackId(value: string | undefined): value is IconPackId {
  return Boolean(value && Object.prototype.hasOwnProperty.call(ICON_PACK_PROFILES, value));
}

/**
 * Resolves the active icon pack from an explicit override or document attribute.
 */
export function resolveActiveIconPack(packId?: IconPackId): IconPackId {
  if (isIconPackId(packId)) {
    return packId;
  }
  if (typeof document !== 'undefined') {
    const domPack = document.documentElement?.dataset?.iconPack;
    if (isIconPackId(domPack)) {
      return domPack;
    }
  }
  return 'lucide-default';
}

/**
 * Resolves optical stroke width with explicit prop precedence over pack defaults.
 */
export function resolveIconStrokeWidth(
  active = false,
  explicitStrokeWidth?: number | string,
  packId?: IconPackId
): number {
  if (explicitStrokeWidth !== undefined) {
    const numeric =
      typeof explicitStrokeWidth === 'number'
        ? explicitStrokeWidth
        : Number(explicitStrokeWidth);
    if (Number.isFinite(numeric)) {
      return numeric;
    }
  }
  const profile = ICON_PACK_PROFILES[resolveActiveIconPack(packId)];
  return active ? profile.activeStrokeWidth : profile.restingStrokeWidth;
}

type IconSourceProps =
  | { icon: LucideIcon; name?: IconName }
  | { name: IconName; icon?: LucideIcon };

export type IconProps = Omit<LucideProps, 'size' | 'ref'> &
  IconSourceProps & {
    size?: IconSize;
    active?: boolean;
    label?: string;
    packId?: IconPackId;
  };

/**
 * Shared Lucide icon wrapper enforcing Kite Code's optical sizing, stroke rhythm,
 * and themeable icon-pack resolution.
 */
export const Icon: React.FC<IconProps> = ({
  icon,
  name,
  size = 'sm',
  active = false,
  strokeWidth,
  label,
  packId,
  className,
  ...rest
}) => {
  const IconComponent = icon ?? (name ? ICON_REGISTRY[name] : undefined);
  if (!IconComponent) {
    return null;
  }

  const resolvedPack = resolveActiveIconPack(packId);
  const packScale = ICON_PACK_PROFILES[resolvedPack].scale;
  const baseSize = typeof size === 'number' ? size : ICON_SIZES[size];
  const resolvedSize = Math.round(baseSize * packScale * 100) / 100;
  const resolvedStroke = resolveIconStrokeWidth(active, strokeWidth, resolvedPack);

  const classes = ['kite-icon', `kite-icon--pack-${resolvedPack}`, className]
    .filter(Boolean)
    .join(' ');

  return (
    <IconComponent
      size={resolvedSize}
      strokeWidth={resolvedStroke}
      className={classes}
      data-icon-pack={resolvedPack}
      data-icon-name={name}
      aria-hidden={label ? undefined : true}
      aria-label={label}
      role={label ? 'img' : undefined}
      focusable="false"
      {...rest}
    />
  );
};
