import React from 'react';
import type { LucideIcon } from 'lucide-react';
import {
  Bookmark,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Columns2,
  Copy,
  ExternalLink,
  FileDiff,
  Files,
  Folder,
  FolderGit2,
  FolderPlus,
  FolderTree,
  GitBranch,
  Grip,
  LayoutGrid,
  Maximize,
  Minimize2,
  MoreHorizontal,
  Pencil,
  Pin,
  Play,
  Plus,
  RefreshCw,
  Rows2,
  Search,
  Sparkles,
  SquareTerminal,
  Trash2,
  X,
} from 'lucide-react';
import { Icon } from '../ui/Icon';

export interface IconProps {
  size?: number;
  className?: string;
  strokeWidth?: number;
  filled?: boolean;
  style?: React.CSSProperties;
}

function createCodeIcon(
  iconComponent: LucideIcon,
  defaultSize: number,
  defaultStrokeWidth?: number
): React.FC<IconProps> {
  return ({
    size = defaultSize,
    className,
    strokeWidth = defaultStrokeWidth,
    filled = false,
    style,
  }) => (
    <Icon
      icon={iconComponent}
      size={size}
      strokeWidth={strokeWidth}
      fill={filled ? 'currentColor' : 'none'}
      className={className}
      style={style}
    />
  );
}

export const GripDotsIcon = createCodeIcon(Grip, 15);
export const SquareTerminalIcon = createCodeIcon(SquareTerminal, 15);
export const FolderIcon = createCodeIcon(Folder, 15);
export const FolderPlusIcon = createCodeIcon(FolderPlus, 15);
export const FolderGitIcon = createCodeIcon(FolderGit2, 15);
export const PlusIcon = createCodeIcon(Plus, 15, 2);
export const CloseIcon = createCodeIcon(X, 14, 2);
export const MoreHorizontalIcon = createCodeIcon(MoreHorizontal, 15, 2);
export const SplitVerticalIcon = createCodeIcon(Columns2, 15);
export const SplitHorizontalIcon = createCodeIcon(Rows2, 15);
export const MaximizeIcon = createCodeIcon(Maximize, 14, 2);
export const MinimizeIcon = createCodeIcon(Minimize2, 14, 2);
export const CopyIcon = createCodeIcon(Copy, 14);
export const CheckIcon = createCodeIcon(Check, 14, 2.2);
export const PinIcon = createCodeIcon(Pin, 14);
export const TrashIcon = createCodeIcon(Trash2, 14);
export const EditIcon = createCodeIcon(Pencil, 14);
export const SearchIcon = createCodeIcon(Search, 15, 2);
export const GitBranchIcon = createCodeIcon(GitBranch, 14);
export const RefreshIcon = createCodeIcon(RefreshCw, 15, 1.8);
export const ChevronDownIcon = createCodeIcon(ChevronDown, 14, 2);
export const ChevronUpIcon = createCodeIcon(ChevronUp, 14, 2);
export const FilesIcon = createCodeIcon(Files, 15);
export const LayoutGridIcon = createCodeIcon(LayoutGrid, 15);

// Additional workbench & code icons
export const Columns2Icon = createCodeIcon(Columns2, 15);
export const Rows2Icon = createCodeIcon(Rows2, 15);
export const FileDiffIcon = createCodeIcon(FileDiff, 15);
export const FolderTreeIcon = createCodeIcon(FolderTree, 15);
export const BookmarkIcon = createCodeIcon(Bookmark, 15);
export const CheckCircle2Icon = createCodeIcon(CheckCircle2, 15);
export const PlayIcon = createCodeIcon(Play, 15);
export const SparklesIcon = createCodeIcon(Sparkles, 15);
export const RefreshCwIcon = createCodeIcon(RefreshCw, 15, 1.8);
export const ExternalLinkIcon = createCodeIcon(ExternalLink, 15);
