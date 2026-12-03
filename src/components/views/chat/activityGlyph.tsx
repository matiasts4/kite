import React from 'react';
import { Waypoints } from 'lucide-react';
import {
  BrainIcon,
  BrowserIcon,
  EyeIcon,
  GlobeIcon,
  HammerIcon,
  ListChecksIcon,
  SearchIcon,
  SquarePenIcon,
  TerminalIcon,
  WrenchIcon,
} from './ChatIcons';
import { activityIconKind, type ActivityIconKind, type ActivityItem } from './activityPresentation';

const SubagentGlyph: React.FC<{ size?: number }> = ({ size = 16 }) => (
  <Waypoints size={size} strokeWidth={1.65} aria-hidden="true" />
);

const GLYPHS: Record<ActivityIconKind, React.FC<{ size?: number }>> = {
  read: EyeIcon,
  edit: SquarePenIcon,
  shell: TerminalIcon,
  web: GlobeIcon,
  'code-search': SearchIcon,
  browser: BrowserIcon,
  mcp: HammerIcon,
  subagent: SubagentGlyph,
  plan: ListChecksIcon,
  reasoning: BrainIcon,
  tool: WrenchIcon,
};

/** One 16px icon set for thread rows and the agent shell. */
export function ActivityGlyph({ item, size = 16 }: { item: ActivityItem; size?: number }) {
  const Glyph = GLYPHS[activityIconKind(item)];
  return <Glyph size={size} />;
}
