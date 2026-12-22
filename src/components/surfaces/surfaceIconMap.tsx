import React from 'react';
import {
  Activity,
  Archive,
  ArrowLeftRight,
  BookOpen,
  Bot,
  Box,
  Boxes,
  Brain,
  Bug,
  Building,
  Calendar,
  ChartColumn,
  ChartGantt,
  CircleCheck,
  CircleDot,
  CircleX,
  ClipboardList,
  Clock,
  Cloud,
  CloudCog,
  Code,
  CodeXml,
  Container,
  Cpu,
  CreditCard,
  Database,
  Download,
  Eye,
  File,
  FileText,
  Fingerprint,
  Flag,
  Folder,
  Gauge,
  GitBranch,
  GitCompare,
  GitMerge,
  GitPullRequest,
  Globe,
  Hammer,
  HardDrive,
  Heart,
  Hourglass,
  Image,
  Inbox,
  KeyRound,
  Laptop,
  Layers,
  Lightbulb,
  ListChecks,
  Lock,
  Mail,
  MapPin,
  MessageSquare,
  Monitor,
  Network,
  Package,
  Play,
  Plug,
  Puzzle,
  Radio,
  Receipt,
  RefreshCw,
  Rocket,
  Router,
  Scale,
  Search,
  Send,
  Server,
  ServerCog,
  Settings,
  Shield,
  ShieldCheck,
  ShoppingCart,
  Smartphone,
  Sparkles,
  SquareFunction,
  SquareKanban,
  Star,
  StickyNote,
  Store,
  Table,
  Terminal,
  Timer,
  Trash2,
  TriangleAlert,
  Truck,
  Upload,
  User,
  Users,
  Wallet,
  Webhook,
  Wifi,
  Workflow,
  Wrench,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import {
  normalizeSurfaceColor,
  type DiagramNodeKind,
  type SurfaceColor,
  type SurfaceKind,
} from '../../lib/surfaces/types';

const ICON_REGISTRY: Record<string, LucideIcon> = {
  activity: Activity,
  archive: Archive,
  'book-open': BookOpen,
  bot: Bot,
  box: Box,
  boxes: Boxes,
  brain: Brain,
  bug: Bug,
  building: Building,
  calendar: Calendar,
  'chart-column': ChartColumn,
  'chart-gantt': ChartGantt,
  'circle-check': CircleCheck,
  'circle-dot': CircleDot,
  'circle-x': CircleX,
  'clipboard-list': ClipboardList,
  clock: Clock,
  cloud: Cloud,
  'cloud-cog': CloudCog,
  code: Code,
  'code-xml': CodeXml,
  container: Container,
  cpu: Cpu,
  'credit-card': CreditCard,
  database: Database,
  download: Download,
  eye: Eye,
  file: File,
  'file-text': FileText,
  'fingerprint-pattern': Fingerprint,
  fingerprint: Fingerprint,
  flag: Flag,
  folder: Folder,
  gauge: Gauge,
  'git-branch': GitBranch,
  'git-compare': GitCompare,
  'git-merge': GitMerge,
  'git-pull-request': GitPullRequest,
  globe: Globe,
  hammer: Hammer,
  'hard-drive': HardDrive,
  heart: Heart,
  hourglass: Hourglass,
  image: Image,
  inbox: Inbox,
  'key-round': KeyRound,
  laptop: Laptop,
  layers: Layers,
  lightbulb: Lightbulb,
  'list-checks': ListChecks,
  'list-todo': ListChecks,
  lock: Lock,
  mail: Mail,
  'map-pin': MapPin,
  'message-square': MessageSquare,
  monitor: Monitor,
  network: Network,
  package: Package,
  play: Play,
  plug: Plug,
  puzzle: Puzzle,
  radio: Radio,
  receipt: Receipt,
  'refresh-cw': RefreshCw,
  rocket: Rocket,
  router: Router,
  scale: Scale,
  search: Search,
  send: Send,
  server: Server,
  'server-cog': ServerCog,
  settings: Settings,
  shield: Shield,
  'shield-check': ShieldCheck,
  'shopping-cart': ShoppingCart,
  smartphone: Smartphone,
  sparkles: Sparkles,
  'square-function': SquareFunction,
  'square-kanban': SquareKanban,
  star: Star,
  'sticky-note': StickyNote,
  store: Store,
  table: Table,
  terminal: Terminal,
  timer: Timer,
  trash: Trash2,
  'triangle-alert': TriangleAlert,
  truck: Truck,
  upload: Upload,
  user: User,
  users: Users,
  wallet: Wallet,
  webhook: Webhook,
  wifi: Wifi,
  workflow: Workflow,
  wrench: Wrench,
  zap: Zap,
};

const ICON_ALIASES: Record<string, string> = {
  api: 'server',
  service: 'server',
  db: 'database',
  postgres: 'database',
  sql: 'database',
  cache: 'zap',
  redis: 'zap',
  queue: 'layers',
  kafka: 'layers',
  stream: 'layers',
  lambda: 'square-function',
  function: 'square-function',
  fn: 'square-function',
  auth: 'fingerprint-pattern',
  web: 'globe',
  browser: 'globe',
  storage: 'archive',
  s3: 'archive',
  bucket: 'archive',
  docker: 'container',
  k8s: 'container',
  ai: 'sparkles',
  llm: 'sparkles',
  model: 'sparkles',
  worker: 'timer',
  job: 'timer',
  cron: 'timer',
  email: 'mail',
  chat: 'message-square',
  payment: 'credit-card',
  cart: 'shopping-cart',
  phone: 'smartphone',
  mobile: 'smartphone',
  team: 'users',
  person: 'user',
  actor: 'user',
  warning: 'triangle-alert',
  alert: 'triangle-alert',
  ok: 'circle-check',
  done: 'circle-check',
  error: 'circle-x',
};

export function resolveSurfaceIcon(name?: string | null, fallback: LucideIcon = Box): LucideIcon {
  if (!name) return fallback;
  const cleaned = name.trim().toLowerCase().replace(/[ _]+/g, '-');
  const mapped = ICON_ALIASES[cleaned] ?? cleaned;
  return ICON_REGISTRY[mapped] ?? fallback;
}

export function getSurfaceKindIcon(kind: SurfaceKind): LucideIcon {
  switch (kind) {
    case 'diagram':
      return Workflow;
    case 'sequence':
      return ArrowLeftRight;
    case 'erd':
      return Database;
    case 'state':
      return CircleDot;
    case 'timeline':
      return ChartGantt;
    case 'table':
      return Table;
    case 'form':
      return ClipboardList;
    case 'checklist':
      return ListChecks;
    case 'kanban':
      return SquareKanban;
    case 'chart':
      return ChartColumn;
    case 'review':
      return GitCompare;
    case 'html':
      return CodeXml;
  }
}

export function getDiagramNodeDefaultIcon(kind: DiagramNodeKind): LucideIcon {
  switch (kind) {
    case 'service':
      return Server;
    case 'database':
      return Database;
    case 'queue':
      return Layers;
    case 'cache':
      return Zap;
    case 'client':
      return Monitor;
    case 'external':
      return Globe;
    case 'storage':
      return HardDrive;
    case 'function':
      return SquareFunction;
    case 'note':
      return StickyNote;
  }
}

export function getDiagramNodeDefaultColor(kind: DiagramNodeKind): SurfaceColor {
  switch (kind) {
    case 'service':
      return 'blue';
    case 'database':
      return 'green';
    case 'queue':
      return 'yellow';
    case 'cache':
      return 'red';
    case 'client':
      return 'pink';
    case 'external':
      return 'gray';
    case 'storage':
      return 'teal';
    case 'function':
      return 'purple';
    case 'note':
      return 'gold';
  }
}

export function resolveTintClass(color?: string | null, fallback: SurfaceColor = 'blue'): string {
  const tint = normalizeSurfaceColor(color) ?? fallback;
  return `ks-tint--${tint}`;
}

export function resolveTintCssVar(color?: string | null, fallback: SurfaceColor = 'blue'): string {
  const tint = normalizeSurfaceColor(color) ?? fallback;
  return `var(--ks-tint-${tint})`;
}

export const SurfaceKindIconView: React.FC<{ kind: SurfaceKind; size?: number; className?: string }> = ({
  kind,
  size = 14,
  className,
}) => {
  const IconComp = getSurfaceKindIcon(kind);
  return <IconComp size={size} className={className} aria-hidden="true" />;
};
