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
  defaultStrokeWidth?: number,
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

export const SettingsIcon = createAgentIcon(Settings, 15);
export const CloseIcon = createAgentIcon(X, 15);
export const BrainIcon = createAgentIcon(Brain, 15);
export const WandIcon = createAgentIcon(Wand2, 15);
export const SlidersIcon = createAgentIcon(SlidersHorizontal, 15);
export const PinIcon = createAgentIcon(Pin, 15);
export const CheckIcon = createAgentIcon(Check, 15);
export const AlertCircleIcon = createAgentIcon(AlertCircle, 15);
export const SpinnerIcon = createAgentIcon(Loader2, 24, undefined, 'animate-spin');
export const BotIcon = createAgentIcon(Bot, 40);
export const TerminalIcon = createAgentIcon(Terminal, 15);
export const PuzzleIcon = createAgentIcon(Puzzle, 15);
export const ClockIcon = createAgentIcon(Clock, 15);
export const TrashIcon = createAgentIcon(Trash2, 15);
export const SparklesIcon = createAgentIcon(Sparkles, 15, 2);
export const UserRoundPlusIcon = createAgentIcon(UserRoundPlus, 15);
export const AudioLinesIcon = createAgentIcon(AudioLines, 15);
export const RotateCcwIcon = createAgentIcon(RotateCcw, 15);
export const ArrowLeftIcon = createAgentIcon(ArrowLeft, 15);

// Additional semantic agent & orchestration icons
export const ListChecksIcon = createAgentIcon(ListChecks, 15);
export const LightbulbIcon = createAgentIcon(Lightbulb, 15);
export const MessagesSquareIcon = createAgentIcon(MessagesSquare, 15);
export const ShieldCheckIcon = createAgentIcon(ShieldCheck, 15);
export const BookOpenIcon = createAgentIcon(BookOpen, 15);
export const ActivityIcon = createAgentIcon(Activity, 15);
export const PanelRightIcon = createAgentIcon(PanelRight, 15);
export const PauseIcon = createAgentIcon(Pause, 15);
export const PlayIcon = createAgentIcon(Play, 15);
export const LayoutTemplateIcon = createAgentIcon(LayoutTemplate, 15);
export const InboxIcon = createAgentIcon(Inbox, 15);
