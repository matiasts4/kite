import React from 'react';
import type { LucideIcon } from 'lucide-react';
import {
  Activity,
  AlertCircle,
  ArrowLeft,
  AudioLines,
  BookOpen,
  Bot,
  Brain,
  Check,
  Clock,
  Inbox,
  LayoutTemplate,
  Lightbulb,
  ListChecks,
  Loader2,
  MessagesSquare,
  PanelRight,
  Pause,
  Pin,
  Play,
  Puzzle,
  RotateCcw,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  Trash2,
  UserRoundPlus,
  Wand2,
  X,
} from 'lucide-react';
import { Icon } from '../../ui/Icon';

export interface AgentIconProps {
  size?: number;
  strokeWidth?: number;
  filled?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

function createAgentIcon(
  iconComponent: LucideIcon,
  defaultSize: number,
  defaultStrokeWidth = 1.75,
  extraClassName?: string
): React.FC<AgentIconProps> {
  return ({
    size = defaultSize,
    strokeWidth = defaultStrokeWidth,
    filled = false,
    className = '',
    style,
  }) => {
    const mergedClassName = [extraClassName, className].filter(Boolean).join(' ') || undefined;
    return (
      <Icon
        icon={iconComponent}
        size={size}
        strokeWidth={strokeWidth}
        fill={filled ? 'currentColor' : 'none'}
        className={mergedClassName}
        style={style}
      />
    );
  };
}

export const SettingsIcon = createAgentIcon(Settings, 13);
export const CloseIcon = createAgentIcon(X, 13);
export const BrainIcon = createAgentIcon(Brain, 13);
export const WandIcon = createAgentIcon(Wand2, 13);
export const SlidersIcon = createAgentIcon(SlidersHorizontal, 13);
export const PinIcon = createAgentIcon(Pin, 13);
export const CheckIcon = createAgentIcon(Check, 15);
export const AlertCircleIcon = createAgentIcon(AlertCircle, 15);
export const SpinnerIcon = createAgentIcon(Loader2, 24, 1.75, 'animate-spin');
export const BotIcon = createAgentIcon(Bot, 40);
export const TerminalIcon = createAgentIcon(Terminal, 14);
export const PuzzleIcon = createAgentIcon(Puzzle, 14);
export const ClockIcon = createAgentIcon(Clock, 14);
export const TrashIcon = createAgentIcon(Trash2, 14);
export const SparklesIcon = createAgentIcon(Sparkles, 14, 2);
export const UserRoundPlusIcon = createAgentIcon(UserRoundPlus, 14);
export const AudioLinesIcon = createAgentIcon(AudioLines, 14);
export const RotateCcwIcon = createAgentIcon(RotateCcw, 13);
export const ArrowLeftIcon = createAgentIcon(ArrowLeft, 13);

// Additional semantic agent & orchestration icons
export const ListChecksIcon = createAgentIcon(ListChecks, 14);
export const LightbulbIcon = createAgentIcon(Lightbulb, 14);
export const MessagesSquareIcon = createAgentIcon(MessagesSquare, 14);
export const ShieldCheckIcon = createAgentIcon(ShieldCheck, 14);
export const BookOpenIcon = createAgentIcon(BookOpen, 14);
export const ActivityIcon = createAgentIcon(Activity, 14);
export const PanelRightIcon = createAgentIcon(PanelRight, 14);
export const PauseIcon = createAgentIcon(Pause, 14);
export const PlayIcon = createAgentIcon(Play, 14);
export const LayoutTemplateIcon = createAgentIcon(LayoutTemplate, 14);
export const InboxIcon = createAgentIcon(Inbox, 14);
