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
  defaultStrokeWidth?: number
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

export const PlusIcon = createSidebarIcon(Plus, 15, 2);
export const SunIcon = createSidebarIcon(Sun, 15);
export const MoonIcon = createSidebarIcon(Moon, 15);
export const SettingsIcon = createSidebarIcon(Settings, 15);
export const PinIcon = createSidebarIcon(Pin, 13);
export const ChevronRightIcon = createSidebarIcon(ChevronRight, 13, 2.1);
export const CloseIcon = createSidebarIcon(X, 13, 2.1);
export const FolderOpenIcon = createSidebarIcon(FolderOpen, 15);
export const NetworkIcon = createSidebarIcon(Network, 15);
export const SlidersHorizontalIcon = createSidebarIcon(SlidersHorizontal, 15);
export const TrashIcon = createSidebarIcon(Trash2, 15);
export const CopyIcon = createSidebarIcon(Copy, 13);
export const ArchiveIcon = createSidebarIcon(Archive, 14);
export const SearchIcon = createSidebarIcon(Search, 14);
export const DownloadIcon = createSidebarIcon(Download, 14);
export const PencilIcon = createSidebarIcon(Pencil, 14);
export const MessageSquareIcon = createSidebarIcon(MessageSquare, 15);
export const ArrowUpIcon = createSidebarIcon(ArrowUp, 14);
export const ArrowDownIcon = createSidebarIcon(ArrowDown, 14);
export const CheckIcon = createSidebarIcon(Check, 14, 2);
export const RefreshIcon = createSidebarIcon(RefreshCw, 14);

// Additional semantic navigation & workspace icons
export const ClockIcon = createSidebarIcon(Clock, 15);
export const InboxIcon = createSidebarIcon(Inbox, 15);
export const LayoutTemplateIcon = createSidebarIcon(LayoutTemplate, 15);
export const MessagesSquareIcon = createSidebarIcon(MessagesSquare, 15);
export const FileDiffIcon = createSidebarIcon(FileDiff, 15);
export const FolderTreeIcon = createSidebarIcon(FolderTree, 15);
export const ListTodoIcon = createSidebarIcon(ListTodo, 15);
export const CommandIcon = createSidebarIcon(Command, 15);
export const SparklesIcon = createSidebarIcon(Sparkles, 15);
export const GitBranchIcon = createSidebarIcon(GitBranch, 15);
