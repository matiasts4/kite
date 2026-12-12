import React from 'react';
import {
  useIconPack,
  type CantoIconProps,
  type IconPackInput,
  type IconPackStyle,
  AgentSwarmIcon,
  AlertTriangleIcon,
  ArrowRightIcon,
  ArrowUpRightIcon,
  AudioWaveIcon,
  BellIcon,
  BookmarkRibbonIcon,
  BranchMergeIcon,
  CheckIcon,
  ClipAttachIcon,
  CodeBracketIcon,
  CommandIcon,
  CompassIcon,
  CopyIcon,
  CpuChipIcon,
  CubeFacetIcon,
  DiffSplitIcon,
  DownloadIcon,
  EditIcon,
  ExternalLinkIcon,
  EyeIcon,
  FileDiffIcon,
  FlameIcon,
  FolderTreeIcon,
  GridMorphIcon,
  GripDotsIcon,
  HeartIcon,
  HomeIcon,
  InfoIcon,
  KanbanBoardIcon,
  LayersIcon,
  ListTodoIcon,
  LoaderIcon,
  LockIcon,
  MaximizeFrameIcon,
  MicLiveIcon,
  MinimizeFrameIcon,
  MoonIcon,
  PackCrestIcon,
  PaletteIcon,
  PanelLeftIcon,
  PanelRightIcon,
  PinTackIcon,
  PlayRunIcon,
  PulseMonitorIcon,
  QuotaGaugeIcon,
  RadarScanIcon,
  SearchIcon,
  SendIcon,
  SendVectorIcon,
  SettingsIcon,
  ShieldCheckIcon,
  ShieldLockIcon,
  SparklesIcon,
  SplitColumnsIcon,
  SplitRowsIcon,
  StarIcon,
  StopOctagonIcon,
  SunIcon,
  TerminalIcon,
  ThreadBubbleIcon,
  TrashIcon,
  UnlockIcon,
  UploadIcon,
  WifiSignalIcon,
  WorktreeBranchIcon,
  ZapIcon,
} from '@canto-ui/icons';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  AudioLines,
  Bell,
  Blocks,
  Bookmark,
  Bot,
  Box,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Code2,
  Columns2,
  Command,
  Compass,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  Eye,
  FileDiff,
  Flame,
  Folder,
  FolderGit2,
  FolderTree,
  Gauge,
  GitBranch,
  GitCompareArrows,
  GitMerge,
  Globe,
  Grip,
  Heart,
  Home,
  Info,
  Kanban,
  Layers,
  LayoutGrid,
  List,
  ListChecks,
  ListTodo,
  Loader2,
  Lock,
  Maximize,
  Maximize2,
  MessageSquare,
  MessageSquareQuote,
  MessagesSquare,
  Mic,
  Minimize2,
  Moon,
  MoreHorizontal,
  Network,
  NotebookPen,
  Octagon,
  OctagonX,
  Palette,
  PanelLeft,
  PanelRight,
  Paperclip,
  Pencil,
  Pin,
  Play,
  Plus,
  Puzzle,
  Radar,
  RefreshCw,
  Rows2,
  Search,
  Send,
  SendHorizontal,
  Settings,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  SquarePen,
  SquareTerminal,
  Star,
  Sun,
  Terminal,
  Timer,
  Trash2,
  Unlock,
  Upload,
  Waypoints,
  Wifi,
  WrapText,
  X,
  Zap,
  type LucideIcon,
  type LucideProps,
} from 'lucide-react';
import { translate } from '../../lib/i18n';
import { modsSecondaryAndArgosUiMessages } from '../../lib/i18n/messages/modsSecondaryAndArgosUi';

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

export type CantoIconComponent = React.ComponentType<CantoIconProps>;

/**
 * Maps semantic ICON_REGISTRY keys to @canto-ui/icons components.
 * Unmapped entries intentionally fall back to Lucide so no glyph disappears.
 */
export const CANTO_ICON_BY_NAME: Partial<Record<IconName, CantoIconComponent>> = {
  dashboard: GridMorphIcon,
  'file-tree': FolderTreeIcon,
  diffs: DiffSplitIcon,
  tasks: ListTodoIcon,
  subagents: AgentSwarmIcon,
  'voice-transcript': MicLiveIcon,
  apps: SparklesIcon,
  'bomb-sprint': FlameIcon,
  search: SearchIcon,
  settings: SettingsIcon,
  trash: TrashIcon,
  copy: CopyIcon,
  maximize: MaximizeFrameIcon,
  minimize: MinimizeFrameIcon,
  terminal: TerminalIcon,
  bot: PackCrestIcon,
  sparkles: SparklesIcon,
  'panel-left': PanelLeftIcon,
  'panel-right': PanelRightIcon,
  alert: AlertTriangleIcon,
  columns: SplitColumnsIcon,
  rows: SplitRowsIcon,
  kanban: KanbanBoardIcon,
};

interface CantoLucideMapping {
  readonly component: CantoIconComponent;
  readonly lucideClass: string;
}

const CANTO_LUCIDE_ENTRIES: ReadonlyArray<readonly [LucideIcon, CantoLucideMapping]> = [
  [CheckCircle2, { component: CheckIcon, lucideClass: 'lucide lucide-circle-check lucide-check-circle-2' }],
  [Copy, { component: CopyIcon, lucideClass: 'lucide lucide-copy' }],
  [Trash2, { component: TrashIcon, lucideClass: 'lucide lucide-trash lucide-trash-2' }],
  [Pencil, { component: EditIcon, lucideClass: 'lucide lucide-pencil' }],
  [SquarePen, { component: EditIcon, lucideClass: 'lucide lucide-square-pen lucide-pen-box lucide-edit lucide-pen-square' }],
  [Download, { component: DownloadIcon, lucideClass: 'lucide lucide-download' }],
  [Upload, { component: UploadIcon, lucideClass: 'lucide lucide-upload' }],
  [Send, { component: SendIcon, lucideClass: 'lucide lucide-send' }],
  [SendHorizontal, { component: SendVectorIcon, lucideClass: 'lucide lucide-send-horizontal lucide-send-horizonal' }],
  [ArrowRight, { component: ArrowRightIcon, lucideClass: 'lucide lucide-arrow-right' }],
  [ArrowUpRight, { component: ArrowUpRightIcon, lucideClass: 'lucide lucide-arrow-up-right' }],
  [Home, { component: HomeIcon, lucideClass: 'lucide lucide-house lucide-home' }],
  [Compass, { component: CompassIcon, lucideClass: 'lucide lucide-compass' }],
  [ExternalLink, { component: ExternalLinkIcon, lucideClass: 'lucide lucide-external-link' }],
  [Command, { component: CommandIcon, lucideClass: 'lucide lucide-command' }],
  [Layers, { component: LayersIcon, lucideClass: 'lucide lucide-layers lucide-layers-3' }],
  [Box, { component: CubeFacetIcon, lucideClass: 'lucide lucide-box' }],
  [Bell, { component: BellIcon, lucideClass: 'lucide lucide-bell' }],
  [Sparkles, { component: SparklesIcon, lucideClass: 'lucide lucide-sparkles lucide-stars' }],
  [Zap, { component: ZapIcon, lucideClass: 'lucide lucide-zap' }],
  [ShieldCheck, { component: ShieldCheckIcon, lucideClass: 'lucide lucide-shield-check' }],
  [AlertCircle, { component: AlertTriangleIcon, lucideClass: 'lucide lucide-circle-exclamation-point lucide-alert-circle lucide-circle-alert' }],
  [AlertTriangle, { component: AlertTriangleIcon, lucideClass: 'lucide lucide-triangle-exclamation-point lucide-alert-triangle lucide-triangle-alert' }],
  [Info, { component: InfoIcon, lucideClass: 'lucide lucide-info' }],
  [Flame, { component: FlameIcon, lucideClass: 'lucide lucide-flame' }],
  [Loader2, { component: LoaderIcon, lucideClass: 'lucide lucide-loader-circle lucide-loader-2' }],
  [Search, { component: SearchIcon, lucideClass: 'lucide lucide-search' }],
  [Settings, { component: SettingsIcon, lucideClass: 'lucide lucide-settings' }],
  [Sun, { component: SunIcon, lucideClass: 'lucide lucide-sun' }],
  [Moon, { component: MoonIcon, lucideClass: 'lucide lucide-moon' }],
  [Palette, { component: PaletteIcon, lucideClass: 'lucide lucide-palette' }],
  [Eye, { component: EyeIcon, lucideClass: 'lucide lucide-eye' }],
  [Lock, { component: LockIcon, lucideClass: 'lucide lucide-lock' }],
  [Unlock, { component: UnlockIcon, lucideClass: 'lucide lucide-lock-open lucide-unlock' }],
  [Heart, { component: HeartIcon, lucideClass: 'lucide lucide-heart' }],
  [Star, { component: StarIcon, lucideClass: 'lucide lucide-star' }],
  [Terminal, { component: TerminalIcon, lucideClass: 'lucide lucide-terminal' }],
  [SquareTerminal, { component: TerminalIcon, lucideClass: 'lucide lucide-square-terminal lucide-terminal-square' }],
  [PanelLeft, { component: PanelLeftIcon, lucideClass: 'lucide lucide-panel-left lucide-sidebar' }],
  [PanelRight, { component: PanelRightIcon, lucideClass: 'lucide lucide-panel-right' }],
  [LayoutGrid, { component: GridMorphIcon, lucideClass: 'lucide lucide-layout-grid' }],
  [FolderTree, { component: FolderTreeIcon, lucideClass: 'lucide lucide-folder-tree' }],
  [FolderGit2, { component: FolderTreeIcon, lucideClass: 'lucide lucide-folder-git-2' }],
  [FileDiff, { component: FileDiffIcon, lucideClass: 'lucide lucide-file-diff' }],
  [GitCompareArrows, { component: DiffSplitIcon, lucideClass: 'lucide lucide-git-compare-arrows' }],
  [ListTodo, { component: ListTodoIcon, lucideClass: 'lucide lucide-list-todo' }],
  [ListChecks, { component: ListTodoIcon, lucideClass: 'lucide lucide-list-checks' }],
  [Kanban, { component: KanbanBoardIcon, lucideClass: 'lucide lucide-kanban' }],
  [Columns2, { component: SplitColumnsIcon, lucideClass: 'lucide lucide-columns-2 lucide-columns' }],
  [Rows2, { component: SplitRowsIcon, lucideClass: 'lucide lucide-rows-2 lucide-rows' }],
  [Maximize2, { component: MaximizeFrameIcon, lucideClass: 'lucide lucide-maximize-2' }],
  [Maximize, { component: MaximizeFrameIcon, lucideClass: 'lucide lucide-maximize' }],
  [Minimize2, { component: MinimizeFrameIcon, lucideClass: 'lucide lucide-minimize-2' }],
  [Pin, { component: PinTackIcon, lucideClass: 'lucide lucide-pin' }],
  [Grip, { component: GripDotsIcon, lucideClass: 'lucide lucide-grip' }],
  [Bookmark, { component: BookmarkRibbonIcon, lucideClass: 'lucide lucide-bookmark' }],
  [Play, { component: PlayRunIcon, lucideClass: 'lucide lucide-play' }],
  [Network, { component: AgentSwarmIcon, lucideClass: 'lucide lucide-network' }],
  [Waypoints, { component: AgentSwarmIcon, lucideClass: 'lucide lucide-waypoints' }],
  [GitBranch, { component: WorktreeBranchIcon, lucideClass: 'lucide lucide-git-branch' }],
  [GitMerge, { component: BranchMergeIcon, lucideClass: 'lucide lucide-git-merge' }],
  [Cpu, { component: CpuChipIcon, lucideClass: 'lucide lucide-cpu' }],
  [Gauge, { component: QuotaGaugeIcon, lucideClass: 'lucide lucide-gauge' }],
  [Activity, { component: PulseMonitorIcon, lucideClass: 'lucide lucide-activity' }],
  [Radar, { component: RadarScanIcon, lucideClass: 'lucide lucide-radar' }],
  [AudioLines, { component: AudioWaveIcon, lucideClass: 'lucide lucide-audio-lines' }],
  [Mic, { component: MicLiveIcon, lucideClass: 'lucide lucide-mic' }],
  [MessagesSquare, { component: ThreadBubbleIcon, lucideClass: 'lucide lucide-messages-square' }],
  [MessageSquare, { component: ThreadBubbleIcon, lucideClass: 'lucide lucide-message-square' }],
  [Paperclip, { component: ClipAttachIcon, lucideClass: 'lucide lucide-paperclip' }],
  [Octagon, { component: StopOctagonIcon, lucideClass: 'lucide lucide-octagon' }],
  [OctagonX, { component: StopOctagonIcon, lucideClass: 'lucide lucide-octagon-x lucide-x-octagon' }],
  [Bot, { component: PackCrestIcon, lucideClass: 'lucide lucide-bot' }],
  [Wifi, { component: WifiSignalIcon, lucideClass: 'lucide lucide-wifi' }],
  [ShieldAlert, { component: ShieldLockIcon, lucideClass: 'lucide lucide-shield-exclamation-point lucide-shield-alert' }],
  [Shield, { component: ShieldLockIcon, lucideClass: 'lucide lucide-shield' }],
  [Code2, { component: CodeBracketIcon, lucideClass: 'lucide lucide-code-xml lucide-code-2' }],
];

/**
 * Maps Lucide icon component references directly to @canto-ui/icons components.
 */
export const CANTO_ICON_BY_LUCIDE: ReadonlyMap<LucideIcon, CantoIconComponent> = new Map(
  CANTO_LUCIDE_ENTRIES.map(([lucide, entry]) => [lucide, entry.component])
);

const LUCIDE_COMPAT_CLASS_BY_ICON: ReadonlyMap<LucideIcon, string> = new Map(
  CANTO_LUCIDE_ENTRIES.map(([lucide, entry]) => [lucide, entry.lucideClass])
);

export type IconPackId =
  | 'lucide-default'
  | 'thin-editorial'
  | 'bold-geometric'
  | 'rounded'
  | 'bulk'
  | 'solid';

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
  bulk: {
    id: 'bulk',
    label: 'Bulk Glass',
    restingStrokeWidth: 1.75,
    activeStrokeWidth: 2,
    scale: 1,
  },
  solid: {
    id: 'solid',
    label: 'Sculpted Solid',
    restingStrokeWidth: 1.8,
    activeStrokeWidth: 2.1,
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
 * Resolves legacy and native icon pack IDs to @canto-ui/icons' 'bulk' (Bulk Glass)
 * or 'solid' (Sculpted Solid) styles.
 */
export function resolveCantoIconPack(
  packId?: IconPackId | IconPackInput | string,
  contextPack?: IconPackStyle
): IconPackStyle {
  const candidate =
    packId ??
    (typeof document !== 'undefined' ? document.documentElement?.dataset?.iconPack : undefined) ??
    contextPack;
  if (candidate === 'bulk' || candidate === 'duotone-mass') {
    return 'bulk';
  }
  return 'solid';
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
 * Shared icon adapter enforcing Kite Code's optical sizing, stroke rhythm,
 * and @canto-ui/icons Bulk Glass / Sculpted Solid rendering with Lucide fallback.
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
  style,
  ...rest
}) => {
  const contextPack = useIconPack();
  const LucideComponent = icon ?? (name ? ICON_REGISTRY[name] : undefined);
  if (!LucideComponent) {
    return null;
  }

  const resolvedPack = resolveActiveIconPack(packId);
  const packScale = ICON_PACK_PROFILES[resolvedPack].scale;
  const baseSize = typeof size === 'number' ? size : ICON_SIZES[size];
  const resolvedSize = Math.round(baseSize * packScale * 100) / 100;

  const CantoComponent = icon
    ? CANTO_ICON_BY_LUCIDE.get(icon)
    : name
      ? CANTO_ICON_BY_NAME[name] ?? CANTO_ICON_BY_LUCIDE.get(LucideComponent)
      : undefined;

  if (CantoComponent) {
    const {
      fill,
      color,
      absoluteStrokeWidth: _absoluteStrokeWidth,
      ...svgRest
    } = rest;
    const baseCantoPack = resolveCantoIconPack(packId, contextPack);
    const effectiveCantoPack: IconPackStyle =
      !packId && fill === 'currentColor' ? 'solid' : baseCantoPack;
    const useExplicitStroke =
      strokeWidth !== undefined ||
      active ||
      (resolvedPack !== 'lucide-default' && resolvedPack !== 'bulk' && resolvedPack !== 'solid');
    const cantoStroke = useExplicitStroke
      ? resolveIconStrokeWidth(active, strokeWidth, resolvedPack)
      : undefined;
    const lucideCompatClass = LUCIDE_COMPAT_CLASS_BY_ICON.get(LucideComponent);
    const classes = ['kite-icon', `kite-icon--pack-${resolvedPack}`, lucideCompatClass, className]
      .filter(Boolean)
      .join(' ');

    return (
      <CantoComponent
        size={resolvedSize}
        strokeWidth={cantoStroke}
        pack={effectiveCantoPack}
        primaryColor={typeof color === 'string' ? color : undefined}
        className={classes}
        style={style}
        data-icon-name={name}
        aria-hidden={label ? undefined : true}
        aria-label={label}
        role={label ? 'img' : undefined}
        focusable="false"
        {...svgRest}
      />
    );
  }

  const resolvedStroke = resolveIconStrokeWidth(active, strokeWidth, resolvedPack);
  const classes = ['kite-icon', `kite-icon--pack-${resolvedPack}`, className]
    .filter(Boolean)
    .join(' ');

  return (
    <LucideComponent
      size={resolvedSize}
      strokeWidth={resolvedStroke}
      className={classes}
      style={style}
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
