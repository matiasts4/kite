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
  Smartphone,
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
  defaultStrokeWidth?: number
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

export const LayoutGridGlyph = createDockGlyph(LayoutGrid, 14);
export const GlobeGlyph = createDockGlyph(Globe, 14, 1.5);
export const FolderGlyph = createDockGlyph(Folder, 14, 1.5);
export const ListTodoGlyph = createDockGlyph(ListTodo, 14);
export const MessageSquareQuoteGlyph = createDockGlyph(MessageSquareQuote, 14, 1.5);
export const CloseGlyph = createDockGlyph(X, 14);
export const PlusGlyph = createDockGlyph(Plus, 14, 1.75);
export const Maximize2Glyph = createDockGlyph(Maximize2, 15);
export const Minimize2Glyph = createDockGlyph(Minimize2, 15);
export const SparklesGlyph = createDockGlyph(Sparkles, 14);
export const TimerGlyph = createDockGlyph(Timer, 14, 1.5);
export const NotebookPenGlyph = createDockGlyph(NotebookPen, 14, 1.5);
export const FlameGlyph = createDockGlyph(Flame, 14);
export const ChevronRightGlyph = createDockGlyph(ChevronRight, 14, 2);
export const ChevronLeftGlyph = createDockGlyph(ChevronLeft, 14, 2);
export const MoreHorizontalGlyph = createDockGlyph(MoreHorizontal, 15, 2);
export const SearchGlyph = createDockGlyph(Search, 15, 1.8);
export const TrashGlyph = createDockGlyph(Trash2, 15, 1.8);
export const KanbanGlyph = createDockGlyph(Kanban, 15, 1.8);
export const ListGlyph = createDockGlyph(List, 15, 1.8);
export const GitDiffGlyph = createDockGlyph(GitCompareArrows, 14, 1.75);
export const ColumnsGlyph = createDockGlyph(Columns2, 14, 1.75);
export const RowsGlyph = createDockGlyph(Rows2, 14, 1.75);
export const WrapTextGlyph = createDockGlyph(WrapText, 14, 1.75);
export const FolderTreeGlyph = createDockGlyph(FolderTree, 14, 1.75);
export const ChevronsUpDownGlyph = createDockGlyph(ChevronsUpDown, 14, 1.75);
export const ChevronsDownUpGlyph = createDockGlyph(ChevronsDownUp, 14, 1.75);
export const CopyGlyph = createDockGlyph(Copy, 14, 1.75);
export const CheckGlyph = createDockGlyph(Check, 14, 2);
export const SubagentsGlyph = createDockGlyph(Waypoints, 14, 1.65);
export const PilcrowGlyph = createDockGlyph(Pilcrow, 14, 1.75);
export const HideTestsGlyph = createDockGlyph(FlaskConicalOff, 14, 1.75);
export const TerminalGlyph = createDockGlyph(SquareTerminal, 14);
export const PresentationGlyph = createDockGlyph(Presentation, 14, 1.6);
export const SmartphoneGlyph = createDockGlyph(Smartphone, 14, 1.6);
