import React from 'react';
import type { LucideIcon } from 'lucide-react';
import {
  Archive,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  Clock,
  Command,
  Copy,
  Download,
  FileDiff,
  FolderOpen,
  FolderTree,
  GitBranch,
  Inbox,
  LayoutTemplate,
  ListTodo,
  MessageSquare,
  MessagesSquare,
  Moon,
  Network,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { Icon } from '../ui/Icon';

export interface SidebarIconProps {
  size?: number;
  strokeWidth?: number;
  filled?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

function createSidebarIcon(
  iconComponent: LucideIcon,
  defaultSize: number,
  defaultStrokeWidth = 1.75
): React.FC<SidebarIconProps> {
  return ({
    size = defaultSize,
    strokeWidth = defaultStrokeWidth,
    filled = false,
    className = '',
    style,
  }) => (
    <Icon
      icon={iconComponent}
      size={size}
      strokeWidth={strokeWidth}
      fill={filled ? 'currentColor' : 'none'}
      className={className || undefined}
      style={style}
    />
  );
}

export const PlusIcon = createSidebarIcon(Plus, 13, 2);
export const SunIcon = createSidebarIcon(Sun, 14);
export const MoonIcon = createSidebarIcon(Moon, 14);
export const SettingsIcon = createSidebarIcon(Settings, 14);
export const PinIcon = createSidebarIcon(Pin, 11);
export const ChevronRightIcon = createSidebarIcon(ChevronRight, 10, 2.5);
export const CloseIcon = createSidebarIcon(X, 10, 2.5);
export const FolderOpenIcon = createSidebarIcon(FolderOpen, 14);
export const NetworkIcon = createSidebarIcon(Network, 14);
export const SlidersHorizontalIcon = createSidebarIcon(SlidersHorizontal, 14);
export const TrashIcon = createSidebarIcon(Trash2, 13);
export const CopyIcon = createSidebarIcon(Copy, 11);
export const ArchiveIcon = createSidebarIcon(Archive, 12);
export const SearchIcon = createSidebarIcon(Search, 12);
export const DownloadIcon = createSidebarIcon(Download, 12);
export const PencilIcon = createSidebarIcon(Pencil, 12);
export const MessageSquareIcon = createSidebarIcon(MessageSquare, 13);
export const ArrowUpIcon = createSidebarIcon(ArrowUp, 12);
export const ArrowDownIcon = createSidebarIcon(ArrowDown, 12);
export const CheckIcon = createSidebarIcon(Check, 12, 2);
export const RefreshIcon = createSidebarIcon(RefreshCw, 12);

// Additional semantic navigation & workspace icons
export const ClockIcon = createSidebarIcon(Clock, 14);
export const InboxIcon = createSidebarIcon(Inbox, 14);
export const LayoutTemplateIcon = createSidebarIcon(LayoutTemplate, 14);
export const MessagesSquareIcon = createSidebarIcon(MessagesSquare, 14);
export const FileDiffIcon = createSidebarIcon(FileDiff, 14);
export const FolderTreeIcon = createSidebarIcon(FolderTree, 14);
export const ListTodoIcon = createSidebarIcon(ListTodo, 14);
export const CommandIcon = createSidebarIcon(Command, 14);
export const SparklesIcon = createSidebarIcon(Sparkles, 14);
export const GitBranchIcon = createSidebarIcon(GitBranch, 14);
