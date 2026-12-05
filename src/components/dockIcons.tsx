import React from 'react';
import type { LucideIcon } from 'lucide-react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Columns2,
  Copy,
  Flame,
  FlaskConicalOff,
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
  Minimize2,
  MoreHorizontal,
  NotebookPen,
  Pilcrow,
  Plus,
  Presentation,
  Rows2,
  Search,
  Sparkles,
  SquareTerminal,
  Timer,
  Trash2,
  Waypoints,
  WrapText,
  X,
} from 'lucide-react';
import { Icon } from './ui/Icon';

export interface DockGlyphProps {
  size?: number;
  className?: string;
  strokeWidth?: number;
  style?: React.CSSProperties;
}

function createDockGlyph(
  iconComponent: LucideIcon,
  defaultSize: number,
  defaultStrokeWidth = 1.5
): React.FC<DockGlyphProps> {
  return ({
    size = defaultSize,
    className,
    strokeWidth = defaultStrokeWidth,
    style,
  }) => (
    <Icon
      icon={iconComponent}
      size={size}
      strokeWidth={strokeWidth}
      className={className}
      style={style ? { flexShrink: 0, ...style } : { flexShrink: 0 }}
    />
  );
}

export const LayoutGridGlyph = createDockGlyph(LayoutGrid, 12, 1.5);
export const GlobeGlyph = createDockGlyph(Globe, 12, 1.5);
export const FolderGlyph = createDockGlyph(Folder, 12, 1.5);
export const ListTodoGlyph = createDockGlyph(ListTodo, 12, 1.5);
export const MessageSquareQuoteGlyph = createDockGlyph(MessageSquareQuote, 12, 1.5);
export const CloseGlyph = createDockGlyph(X, 12, 1.5);
export const PlusGlyph = createDockGlyph(Plus, 12, 1.75);
export const Maximize2Glyph = createDockGlyph(Maximize2, 14, 1.5);
export const Minimize2Glyph = createDockGlyph(Minimize2, 14, 1.5);
export const SparklesGlyph = createDockGlyph(Sparkles, 12, 1.5);
export const TimerGlyph = createDockGlyph(Timer, 12, 1.5);
export const NotebookPenGlyph = createDockGlyph(NotebookPen, 12, 1.5);
export const FlameGlyph = createDockGlyph(Flame, 12, 1.5);
export const ChevronRightGlyph = createDockGlyph(ChevronRight, 12, 2);
export const ChevronLeftGlyph = createDockGlyph(ChevronLeft, 12, 2);
export const MoreHorizontalGlyph = createDockGlyph(MoreHorizontal, 14, 2);
export const SearchGlyph = createDockGlyph(Search, 14, 1.8);
export const TrashGlyph = createDockGlyph(Trash2, 14, 1.8);
export const KanbanGlyph = createDockGlyph(Kanban, 14, 1.8);
export const ListGlyph = createDockGlyph(List, 14, 1.8);
export const GitDiffGlyph = createDockGlyph(GitCompareArrows, 12, 1.75);
export const ColumnsGlyph = createDockGlyph(Columns2, 12, 1.75);
export const RowsGlyph = createDockGlyph(Rows2, 12, 1.75);
export const WrapTextGlyph = createDockGlyph(WrapText, 12, 1.75);
export const FolderTreeGlyph = createDockGlyph(FolderTree, 12, 1.75);
export const ChevronsUpDownGlyph = createDockGlyph(ChevronsUpDown, 12, 1.75);
export const ChevronsDownUpGlyph = createDockGlyph(ChevronsDownUp, 12, 1.75);
export const CopyGlyph = createDockGlyph(Copy, 12, 1.75);
export const CheckGlyph = createDockGlyph(Check, 12, 2);
export const SubagentsGlyph = createDockGlyph(Waypoints, 12, 1.65);
export const PilcrowGlyph = createDockGlyph(Pilcrow, 12, 1.75);
export const HideTestsGlyph = createDockGlyph(FlaskConicalOff, 12, 1.75);
export const TerminalGlyph = createDockGlyph(SquareTerminal, 12, 1.5);
export const PresentationGlyph = createDockGlyph(Presentation, 12, 1.6);
