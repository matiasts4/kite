export type CockpitSettingsLevel = 'root' | 'settings' | 'subpage';

export type CockpitSettingsSubpageId =
  | 'identity'
  | 'engine'
  | 'autonomy'
  | 'memory'
  | 'voice'
  | 'routines';

export interface CockpitSettingsSubpageMeta {
  id: CockpitSettingsSubpageId;
  label: string;
  description: string;
}

export interface CockpitSettingsNavState {
  level: CockpitSettingsLevel;
  subpage: CockpitSettingsSubpageId | null;
  scrollTop: number;
  draftPreserved: boolean;
}

export interface CockpitBreadcrumbSegment {
  id: string;
  label: string;
  level: CockpitSettingsLevel;
  subpage: CockpitSettingsSubpageId | null;
  isCurrent: boolean;
}

export const COCKPIT_SETTINGS_SUBPAGES: readonly CockpitSettingsSubpageMeta[] = [
  {
    id: 'identity',
    label: 'Identity & Avatar',
    description: 'Profile, role summary, and optional character pack.',
  },
  {
    id: 'engine',
    label: 'Engine & Model',
    description: 'Runtime provider, active model, and reasoning defaults.',
  },
  {
    id: 'autonomy',
    label: 'Autonomy & Trust',
    description: 'Proactive posture, trust ladder tier, and approval gates.',
  },
  {
    id: 'memory',
    label: 'Memory & Skills',
    description: 'Learned skills, memory entries, and write governance.',
  },
  {
    id: 'voice',
    label: 'Voice & Argos',
    description: 'Voice call handoff, speech controls, and assistant routing.',
  },
  {
    id: 'routines',
    label: 'Routines & Safety',
    description: 'Scheduled routines, audit trail, and emergency stop controls.',
  },
];

export function getCockpitSettingsSubpageMeta(
  id: CockpitSettingsSubpageId,
): CockpitSettingsSubpageMeta {
  const found = COCKPIT_SETTINGS_SUBPAGES.find((page) => page.id === id);
  return found ?? COCKPIT_SETTINGS_SUBPAGES[0];
}

export function createCockpitSettingsNavState(): CockpitSettingsNavState {
  return {
    level: 'root',
    subpage: null,
    scrollTop: 0,
    draftPreserved: true,
  };
}

export function openCockpitSettings(
  state: CockpitSettingsNavState,
  currentScrollTop?: number,
): CockpitSettingsNavState {
  const scrollTop =
    typeof currentScrollTop === 'number' && Number.isFinite(currentScrollTop)
      ? Math.max(0, currentScrollTop)
      : state.scrollTop;
  return {
    level: 'settings',
    subpage: null,
    scrollTop,
    draftPreserved: true,
  };
}

export function openCockpitSubpage(
  state: CockpitSettingsNavState,
  subpage: CockpitSettingsSubpageId,
): CockpitSettingsNavState {
  return {
    level: 'subpage',
    subpage,
    scrollTop: state.scrollTop,
    draftPreserved: true,
  };
}

export function navigateCockpitBack(
  state: CockpitSettingsNavState,
): CockpitSettingsNavState {
  if (state.level === 'subpage') {
    return {
      level: 'settings',
      subpage: null,
      scrollTop: state.scrollTop,
      draftPreserved: true,
    };
  }
  if (state.level === 'settings') {
    return {
      level: 'root',
      subpage: null,
      scrollTop: state.scrollTop,
      draftPreserved: true,
    };
  }
  return state;
}

export function navigateCockpitToSegment(
  state: CockpitSettingsNavState,
  segment: Pick<CockpitBreadcrumbSegment, 'level' | 'subpage'>,
): CockpitSettingsNavState {
  if (segment.level === 'root') {
    return {
      level: 'root',
      subpage: null,
      scrollTop: state.scrollTop,
      draftPreserved: true,
    };
  }
  if (segment.level === 'settings') {
    return {
      level: 'settings',
      subpage: null,
      scrollTop: state.scrollTop,
      draftPreserved: true,
    };
  }
  if (segment.subpage) {
    return {
      level: 'subpage',
      subpage: segment.subpage,
      scrollTop: state.scrollTop,
      draftPreserved: true,
    };
  }
  return state;
}

export function handleCockpitEscape(state: CockpitSettingsNavState): {
  next: CockpitSettingsNavState;
  handled: boolean;
} {
  if (state.level === 'root') {
    return { next: state, handled: false };
  }
  return {
    next: navigateCockpitBack(state),
    handled: true,
  };
}

export function getCockpitBreadcrumbs(
  agentName: string,
  state: CockpitSettingsNavState,
): CockpitBreadcrumbSegment[] {
  const safeName = agentName.trim() || 'Agent';
  const segments: CockpitBreadcrumbSegment[] = [
    {
      id: 'root',
      label: safeName,
      level: 'root',
      subpage: null,
      isCurrent: state.level === 'root',
    },
  ];

  if (state.level === 'settings' || state.level === 'subpage') {
    segments.push({
      id: 'settings',
      label: 'Settings',
      level: 'settings',
      subpage: null,
      isCurrent: state.level === 'settings',
    });
  }

  if (state.level === 'subpage' && state.subpage) {
    const meta = getCockpitSettingsSubpageMeta(state.subpage);
    segments.push({
      id: `subpage:${meta.id}`,
      label: meta.label,
      level: 'subpage',
      subpage: meta.id,
      isCurrent: true,
    });
  }

  return segments;
}
