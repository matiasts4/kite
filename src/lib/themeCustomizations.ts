import { readKitePref, writeKitePref } from './kitePrefs';

export type AppearanceMode = 'dark' | 'light' | 'system';
export type ResolvedThemeMode = 'dark' | 'light';

export type BuiltInBackdropPresetId =
  | 'theme-default'
  | 'none'
  | 'aurora-mesh'
  | 'alpine-dusk'
  | 'solar-horizon'
  | 'event-horizon'
  | 'lunar-eclipse'
  | 'astral-nebula'
  | 'tokyo-rain'
  | 'misty-forest'
  | 'cloud-sea'
  | 'pack-moon-ridge'
  | 'pack-mist-trail'
  | 'pack-boreal-summit'
  | 'pack-twilight-steppe'
  | 'pack-frost-dawn'
  | 'custom-image';

export type BackdropPresetId = BuiltInBackdropPresetId | (string & {});

export type ConcreteBackdropPresetId = Exclude<BackdropPresetId, 'theme-default'>;

export type HeroCharacterId =
  | 'argos-hound-profile'
  | 'argos-pack-alpha'
  | 'argos-pack-tracker'
  | 'argos-pack-hunter'
  | 'argos-pack-sentinel'
  | 'argos-pack-arctic'
  | 'argos-pack-watcher';

export const DEFAULT_HERO_CHARACTER: HeroCharacterId = 'argos-hound-profile';

export type HeroFigureFamily = 'default' | 'companion' | 'none';

export type HeroFigureId = 'theme-default' | 'argos-presence' | 'none';

export type ConcreteHeroFigureId = Exclude<HeroFigureId, 'theme-default'>;

export interface HeroCharacterDescriptor {
  id: HeroCharacterId;
  label: string;
  shortLabel: string;
  blurb: string;
  family: 'argos';
  badge?: string;
}

export interface HeroFigureColorPreset {
  id: string;
  label: string;
  value: string | null;
  swatch: string;
}

export interface KiteBackdropSettings {
  preset: BackdropPresetId;
  customImageUrl: string;
  dimming: number;
  blur: number;
  grain: boolean;
}

export interface KiteFigureSettings {
  character?: HeroCharacterId;
  style: HeroFigureId;
  color: string | null;
  showWatermark: boolean;
}

export interface KiteSurfaceSettings {
  translucent: boolean;
  opacity: number;
  blur: number;
  contrast: number;
}

export interface KiteThemeOverrides {
  accent: string | null;
  surface: string | null;
  ink: string | null;
  diffAdded: string | null;
  diffRemoved: string | null;
  daltonizedDiffs: boolean;
  uiFont: string | null;
  codeFont: string | null;
}

export interface KiteThemeCustomizations {
  schemaVersion: 1;
  appearanceMode: AppearanceMode;
  darkThemeId: string;
  lightThemeId: string;
  backdrop: KiteBackdropSettings;
  figure: KiteFigureSettings;
  surface: KiteSurfaceSettings;
  overrides: KiteThemeOverrides;
}

export interface ThemePackTokens {
  background: string;
  pane: string;
  sidebar: string;
  textPrimary: string;
  textSecondary: string;
  accent: string;
  diffAddition: string;
  diffDeletion: string;
  terminalBg: string;
  terminalFg: string;
  terminalCursor: string;
  terminalSelection: string;
  ansi: readonly [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
}

export interface VisualThemePack {
  id: string;
  name: string;
  mode: ResolvedThemeMode;
  blurb: string;
  badge?: string;
  defaultBackdrop: Exclude<BackdropPresetId, 'theme-default' | 'custom-image'>;
  defaultFigure: ConcreteHeroFigureId;
  defaultTranslucent: boolean;
  defaultGrain: boolean;
  syntaxTheme: string;
  tokens: ThemePackTokens;
}

export interface BackdropPresetDescriptor {
  id: BackdropPresetId;
  label: string;
  blurb: string;
  previewGradient: string;
}

export interface HeroFigureDescriptor {
  id: HeroFigureId;
  label: string;
  blurb: string;
  family: HeroFigureFamily;
}

export interface FontOptionDescriptor {
  id: string;
  label: string;
  value: string | null;
  sample: string;
}

export const THEME_CUSTOMIZATIONS_STORAGE_KEY = 'kite.themeCustomizations';

const DEFAULT_DARK_ANSI: ThemePackTokens['ansi'] = [
  '#18181b',
  '#ef4444',
  '#22c55e',
  '#eab308',
  '#3b82f6',
  '#a855f7',
  '#06b6d4',
  '#d4d4d8',
  '#52525b',
  '#f87171',
  '#4ade80',
  '#facc15',
  '#60a5fa',
  '#c084fc',
  '#22d3ee',
  '#fafafa',
];

const DEFAULT_LIGHT_ANSI: ThemePackTokens['ansi'] = [
  '#1f2937',
  '#dc2626',
  '#16a34a',
  '#ca8a04',
  '#2563eb',
  '#9333ea',
  '#0891b2',
  '#6b7280',
  '#4b5563',
  '#ef4444',
  '#22c55e',
  '#eab308',
  '#3b82f6',
  '#a855f7',
  '#06b6d4',
  '#111827',
];

export const VISUAL_THEME_PACKS: readonly VisualThemePack[] = [
  {
    id: 'kite-dark',
    name: 'Kite Dark',
    mode: 'dark',
    blurb: 'La paleta de carbón de la casa, optimizada para concentración profunda nocturna',
    badge: 'Estudio',
    defaultBackdrop: 'none',
    defaultFigure: 'argos-presence',
    defaultTranslucent: true,
    defaultGrain: false,
    syntaxTheme: 'pierre-dark',
    tokens: {
      background: '#090a0c',
      pane: '#0d0f12',
      sidebar: '#0b0d10',
      textPrimary: '#f3f4f6',
      textSecondary: '#9ca3af',
      accent: '#5c8fff',
      diffAddition: '#22c55e',
      diffDeletion: '#ef4444',
      terminalBg: '#0a0b0e',
      terminalFg: '#f3f4f6',
      terminalCursor: '#5c8fff',
      terminalSelection: 'rgba(92, 143, 255, 0.32)',
      ansi: DEFAULT_DARK_ANSI,
    },
  },
  {
    id: 'aurora-studio',
    name: 'Aurora Studio',
    mode: 'dark',
    blurb: 'Cintas de aurora atmosférica sobre cristal esmerilado de medianoche',
    badge: 'Atmosférico',
    defaultBackdrop: 'aurora-mesh',
    defaultFigure: 'argos-presence',
    defaultTranslucent: true,
    defaultGrain: true,
    syntaxTheme: 'tokyo-night',
    tokens: {
      background: '#070b14',
      pane: '#0d1424',
      sidebar: '#0a101d',
      textPrimary: '#e2e8f0',
      textSecondary: '#94a3b8',
      accent: '#38bdf8',
      diffAddition: '#34d399',
      diffDeletion: '#fb7185',
      terminalBg: '#080d18',
      terminalFg: '#e2e8f0',
      terminalCursor: '#38bdf8',
      terminalSelection: 'rgba(56, 189, 248, 0.28)',
      ansi: [
        '#0f172a',
        '#fb7185',
        '#34d399',
        '#fbbf24',
        '#38bdf8',
        '#a78bfa',
        '#2dd4bf',
        '#cbd5e1',
        '#475569',
        '#fda4af',
        '#6ee7b7',
        '#fde047',
        '#7dd3fc',
        '#c4b5fd',
        '#5eead4',
        '#f8fafc',
      ],
    },
  },
  {
    id: 'ember-editorial',
    name: 'Ember Editorial',
    mode: 'dark',
    blurb: 'Tinta carbón cálida con acentos terracota y arte botánico',
    badge: 'Editorial',
    defaultBackdrop: 'solar-horizon',
    defaultFigure: 'argos-presence',
    defaultTranslucent: true,
    defaultGrain: true,
    syntaxTheme: 'pierre-dark',
    tokens: {
      background: '#141210',
      pane: '#1c1916',
      sidebar: '#171412',
      textPrimary: '#f5f2eb',
      textSecondary: '#a8a29e',
      accent: '#d97757',
      diffAddition: '#4ade80',
      diffDeletion: '#f87171',
      terminalBg: '#151311',
      terminalFg: '#f5f2eb',
      terminalCursor: '#d97757',
      terminalSelection: 'rgba(217, 119, 87, 0.30)',
      ansi: DEFAULT_DARK_ANSI,
    },
  },
  {
    id: 'tokyo-night',
    name: 'Tokyo Night',
    mode: 'dark',
    blurb: 'Azules neón sobre índigo profundo con atmósfera de aurora boreal',
    badge: 'Escena',
    defaultBackdrop: 'aurora-mesh',
    defaultFigure: 'argos-presence',
    defaultTranslucent: true,
    defaultGrain: false,
    syntaxTheme: 'tokyo-night',
    tokens: {
      background: '#16161e',
      pane: '#1a1b26',
      sidebar: '#16161e',
      textPrimary: '#c0caf5',
      textSecondary: '#7982a9',
      accent: '#7aa2f7',
      diffAddition: '#73daca',
      diffDeletion: '#f7768e',
      terminalBg: '#16161e',
      terminalFg: '#c0caf5',
      terminalCursor: '#7aa2f7',
      terminalSelection: 'rgba(122, 162, 247, 0.28)',
      ansi: [
        '#15161e',
        '#f7768e',
        '#9ece6a',
        '#e0af68',
        '#7aa2f7',
        '#bb9af7',
        '#7dcfff',
        '#a9b1d6',
        '#414868',
        '#f7768e',
        '#9ece6a',
        '#e0af68',
        '#7aa2f7',
        '#bb9af7',
        '#7dcfff',
        '#c0caf5',
      ],
    },
  },
  {
    id: 'catppuccin-mocha',
    name: 'Catppuccin Mocha',
    mode: 'dark',
    blurb: 'Acentos pastel sobre carbón cálido bajo un crepúsculo alpino',
    badge: 'Escena',
    defaultBackdrop: 'alpine-dusk',
    defaultFigure: 'argos-presence',
    defaultTranslucent: true,
    defaultGrain: false,
    syntaxTheme: 'catppuccin-mocha',
    tokens: {
      background: '#181825',
      pane: '#1e1e2e',
      sidebar: '#181825',
      textPrimary: '#cdd6f4',
      textSecondary: '#a6adc8',
      accent: '#cba6f7',
      diffAddition: '#a6e3a1',
      diffDeletion: '#f38ba8',
      terminalBg: '#181825',
      terminalFg: '#cdd6f4',
      terminalCursor: '#cba6f7',
      terminalSelection: 'rgba(203, 166, 247, 0.28)',
      ansi: [
        '#45475a',
        '#f38ba8',
        '#a6e3a1',
        '#f9e2af',
        '#89b4fa',
        '#f5c2e7',
        '#94e2d5',
        '#bac2de',
        '#585b70',
        '#f38ba8',
        '#a6e3a1',
        '#f9e2af',
        '#89b4fa',
        '#f5c2e7',
        '#94e2d5',
        '#a6adc8',
      ],
    },
  },
  {
    id: 'nord',
    name: 'Nord',
    mode: 'dark',
    blurb: 'Azules gélidos del Ártico con siluetas de cumbres alpinas',
    badge: 'Ártico',
    defaultBackdrop: 'alpine-dusk',
    defaultFigure: 'argos-presence',
    defaultTranslucent: true,
    defaultGrain: false,
    syntaxTheme: 'nord',
    tokens: {
      background: '#242933',
      pane: '#2e3440',
      sidebar: '#292e39',
      textPrimary: '#eceff4',
      textSecondary: '#d8dee9',
      accent: '#88c0d0',
      diffAddition: '#a3be8c',
      diffDeletion: '#bf616a',
      terminalBg: '#242933',
      terminalFg: '#eceff4',
      terminalCursor: '#88c0d0',
      terminalSelection: 'rgba(136, 192, 208, 0.28)',
      ansi: [
        '#3b4252',
        '#bf616a',
        '#a3be8c',
        '#ebcb8b',
        '#81a1c1',
        '#b48ead',
        '#88c0d0',
        '#e5e9f0',
        '#4c566a',
        '#bf616a',
        '#a3be8c',
        '#ebcb8b',
        '#81a1c1',
        '#b48ead',
        '#8fbcbb',
        '#eceff4',
      ],
    },
  },
  {
    id: 'dracula',
    name: 'Dracula',
    mode: 'dark',
    blurb: 'Rosas intensos sobre púrpura nocturno con destellos de aurora',
    badge: 'Escena',
    defaultBackdrop: 'aurora-mesh',
    defaultFigure: 'argos-presence',
    defaultTranslucent: true,
    defaultGrain: false,
    syntaxTheme: 'dracula',
    tokens: {
      background: '#1e1f29',
      pane: '#282a36',
      sidebar: '#21222c',
      textPrimary: '#f8f8f2',
      textSecondary: '#9ea4c7',
      accent: '#ff79c6',
      diffAddition: '#50fa7b',
      diffDeletion: '#ff5555',
      terminalBg: '#1e1f29',
      terminalFg: '#f8f8f2',
      terminalCursor: '#ff79c6',
      terminalSelection: 'rgba(255, 121, 198, 0.28)',
      ansi: [
        '#21222c',
        '#ff5555',
        '#50fa7b',
        '#f1fa8c',
        '#bd93f9',
        '#ff79c6',
        '#8be9fd',
        '#f8f8f2',
        '#6272a4',
        '#ff6e6e',
        '#69ff94',
        '#ffffa5',
        '#d6acff',
        '#ff92df',
        '#a4ffff',
        '#ffffff',
      ],
    },
  },
  {
    id: 'kite-light',
    name: 'Kite Light',
    mode: 'light',
    blurb: 'La paleta de la casa con luz diurna nítida',
    badge: 'Estudio',
    defaultBackdrop: 'none',
    defaultFigure: 'argos-presence',
    defaultTranslucent: false,
    defaultGrain: false,
    syntaxTheme: 'kite-light',
    tokens: {
      background: '#f8fafc',
      pane: '#ffffff',
      sidebar: '#f1f5f9',
      textPrimary: '#0f172a',
      textSecondary: '#475569',
      accent: '#2563eb',
      diffAddition: '#16a34a',
      diffDeletion: '#dc2626',
      terminalBg: '#f8fafc',
      terminalFg: '#0f172a',
      terminalCursor: '#2563eb',
      terminalSelection: 'rgba(37, 99, 235, 0.20)',
      ansi: DEFAULT_LIGHT_ANSI,
    },
  },
  {
    id: 'warm-atelier',
    name: 'Warm Atelier',
    mode: 'light',
    blurb: 'Marfil editorial limpio con tinta terracota y detalles botánicos',
    badge: 'Editorial',
    defaultBackdrop: 'none',
    defaultFigure: 'argos-presence',
    defaultTranslucent: true,
    defaultGrain: true,
    syntaxTheme: 'solarized-light',
    tokens: {
      background: '#faf8f4',
      pane: '#fffdf9',
      sidebar: '#f3efe6',
      textPrimary: '#1f1c18',
      textSecondary: '#665f54',
      accent: '#c86446',
      diffAddition: '#15803d',
      diffDeletion: '#b91c1c',
      terminalBg: '#f7f4ec',
      terminalFg: '#1f1c18',
      terminalCursor: '#c86446',
      terminalSelection: 'rgba(200, 100, 70, 0.22)',
      ansi: DEFAULT_LIGHT_ANSI,
    },
  },
  {
    id: 'catppuccin-latte',
    name: 'Catppuccin Latte',
    mode: 'light',
    blurb: 'Acentos pastel sobre crema suave con legibilidad diurna',
    badge: 'Escena',
    defaultBackdrop: 'none',
    defaultFigure: 'argos-presence',
    defaultTranslucent: true,
    defaultGrain: false,
    syntaxTheme: 'catppuccin-latte',
    tokens: {
      background: '#e6e9ef',
      pane: '#eff1f5',
      sidebar: '#e6e9ef',
      textPrimary: '#4c4f69',
      textSecondary: '#6c6f85',
      accent: '#8839ef',
      diffAddition: '#40a02b',
      diffDeletion: '#d20f39',
      terminalBg: '#eff1f5',
      terminalFg: '#4c4f69',
      terminalCursor: '#8839ef',
      terminalSelection: 'rgba(136, 57, 239, 0.20)',
      ansi: DEFAULT_LIGHT_ANSI,
    },
  },
  {
    id: 'solarized-light',
    name: 'Solarized Light',
    mode: 'light',
    blurb: 'Tonos equilibrados sobre pergamino cálido de archivo',
    badge: 'Papel',
    defaultBackdrop: 'none',
    defaultFigure: 'argos-presence',
    defaultTranslucent: true,
    defaultGrain: false,
    syntaxTheme: 'solarized-light',
    tokens: {
      background: '#eee8d5',
      pane: '#fdf6e3',
      sidebar: '#eee8d5',
      textPrimary: '#073642',
      textSecondary: '#586e75',
      accent: '#268bd2',
      diffAddition: '#859900',
      diffDeletion: '#dc322f',
      terminalBg: '#fdf6e3',
      terminalFg: '#073642',
      terminalCursor: '#268bd2',
      terminalSelection: 'rgba(38, 139, 210, 0.22)',
      ansi: DEFAULT_LIGHT_ANSI,
    },
  },
  {
    id: 'github-light',
    name: 'GitHub Light',
    mode: 'light',
    blurb: 'Superficies nítidas de revisión con alta legibilidad diurna',
    badge: 'Nítido',
    defaultBackdrop: 'none',
    defaultFigure: 'argos-presence',
    defaultTranslucent: true,
    defaultGrain: false,
    syntaxTheme: 'github-light',
    tokens: {
      background: '#f6f8fa',
      pane: '#ffffff',
      sidebar: '#f6f8fa',
      textPrimary: '#1f2328',
      textSecondary: '#59636e',
      accent: '#0969da',
      diffAddition: '#1a7f37',
      diffDeletion: '#d1242f',
      terminalBg: '#f6f8fa',
      terminalFg: '#1f2328',
      terminalCursor: '#0969da',
      terminalSelection: 'rgba(9, 105, 218, 0.20)',
      ansi: DEFAULT_LIGHT_ANSI,
    },
  },
] as const;

export const BACKDROP_PRESETS: readonly BackdropPresetDescriptor[] = [
  {
    id: 'theme-default',
    label: 'Predeterminado del tema',
    blurb: 'Sigue la escena asignada por el tema activo',
    previewGradient: 'linear-gradient(135deg, var(--accent) 0%, var(--pane) 100%)',
  },
  {
    id: 'none',
    label: 'Lienzo limpio',
    blurb: 'Superficie arquitectónica plana sin fondo ilustrado',
    previewGradient: 'linear-gradient(135deg, var(--background) 0%, var(--pane) 100%)',
  },
  {
    id: 'aurora-mesh',
    label: 'Aurora Boreal',
    blurb: 'Cintas luminosas de aurora boreal sobre reflejos nocturnos',
    previewGradient: 'radial-gradient(circle at 20% 20%, #38bdf8 0%, #6366f1 45%, #0f172a 100%)',
  },
  {
    id: 'alpine-dusk',
    label: 'Crepúsculo Alpino',
    blurb: 'Cordillera alpina nevada en crepúsculo invernal con bruma índigo y cielo estrellado',
    previewGradient: 'linear-gradient(180deg, #1e1b4b 0%, #4c1d95 55%, #0f172a 100%)',
  },
  {
    id: 'solar-horizon',
    label: 'Horizonte Solar',
    blurb: 'Corona planetaria ámbar-terracota con anillos estelares sobre dunas oscuras',
    previewGradient: 'radial-gradient(circle at 50% 80%, #ea580c 0%, #7c2d12 45%, #1c1917 100%)',
  },
  {
    id: 'event-horizon',
    label: 'Horizonte de Eventos',
    blurb: 'Agujero negro supermasivo en el espacio profundo con anillo de fotones y disco de acreción',
    previewGradient: 'radial-gradient(circle at 50% 44%, #f59e0b 0%, #6366f1 32%, #090d16 78%)',
  },
  {
    id: 'lunar-eclipse',
    label: 'Claro de Luna',
    blurb: 'Luna llena luminosa entre nubes nocturnas sobre horizonte oceánico abierto',
    previewGradient: 'radial-gradient(circle at 50% 30%, #bae6fd 0%, #334155 44%, #090d16 100%)',
  },
  {
    id: 'astral-nebula',
    label: 'Nebulosa Astral',
    blurb: 'Nubes cósmicas de zafiro, esmeralda y amatista entre cúmulos estelares',
    previewGradient: 'radial-gradient(circle at 52% 45%, #2dd4bf 0%, #6366f1 42%, #070b16 100%)',
  },
  {
    id: 'tokyo-rain',
    label: 'Tokio Sakura',
    blurb: 'Cerezos sakura iluminados junto a un canal nocturno de Tokio con reflejos suaves',
    previewGradient: 'radial-gradient(circle at 48% 36%, #f9a8d4 0%, #6366f1 42%, #0f172a 100%)',
  },
  {
    id: 'misty-forest',
    label: 'Bosque de Niebla',
    blurb: 'Coníferas antiguas envueltas en bruma esmeralda al amanecer',
    previewGradient: 'linear-gradient(180deg, #1e3a3a 0%, #0f2926 55%, #071312 100%)',
  },
  {
    id: 'cloud-sea',
    label: 'Pradera Celeste',
    blurb: 'Colinas verdes soleadas bajo un cielo azulado amplio con nubes luminosas, ideal para temas claros',
    previewGradient: 'linear-gradient(180deg, #38bdf8 0%, #bae6fd 54%, #4ade80 100%)',
  },
  {
    id: 'pack-moon-ridge',
    label: 'Luna de la Manada',
    blurb: 'Luna llena plateada sobre crestas boreales y pinos oscuros con silueta lejana de vigía',
    previewGradient: 'radial-gradient(circle at 52% 28%, #cbd5e1 0%, #1e293b 46%, #070a12 100%)',
  },
  {
    id: 'pack-mist-trail',
    label: 'Senda de Niebla',
    blurb: 'Bosque boreal nocturno envuelto en bruma esmeralda con haces lunares sobre el sendero',
    previewGradient: 'linear-gradient(180deg, #133534 0%, #0b2224 54%, #060f12 100%)',
  },
  {
    id: 'pack-boreal-summit',
    label: 'Cumbre Boreal',
    blurb: 'Picos nevados de obsidiana bajo aurora ártica sutil en cian y amatista',
    previewGradient: 'radial-gradient(circle at 50% 24%, #2dd4bf 0%, #312e81 48%, #070b14 100%)',
  },
  {
    id: 'pack-twilight-steppe',
    label: 'Estepa al Crepúsculo',
    blurb: 'Horizonte amplio de estepa oscura con resplandor ámbar-cobre y luna creciente',
    previewGradient: 'linear-gradient(180deg, #0b1020 0%, #1e1b3a 56%, #9a3412 100%)',
  },
  {
    id: 'pack-frost-dawn',
    label: 'Nieve de Alba',
    blurb: 'Cordillera nevada luminosa en porcelana y azul escarcha, diseñada para temas claros',
    previewGradient: 'linear-gradient(180deg, #e0f2fe 0%, #f1f5f9 55%, #cbd5e1 100%)',
  },
  {
    id: 'custom-image',
    label: 'Imagen personalizada',
    blurb: 'Tu propia URL de fondo o una imagen local subida',
    previewGradient: 'linear-gradient(135deg, #334155 0%, #0f172a 100%)',
  },
] as const;

export const HERO_CHARACTER_OPTIONS: readonly HeroCharacterDescriptor[] = [
  {
    id: 'argos-hound-profile',
    label: '1 · Argos Perfil',
    shortLabel: 'Argos Perfil',
    blurb: 'Perfil geométrico escultórico en obsidiana, cobalto y oro con ojo óptico reactivo',
    family: 'argos',
  },
  {
    id: 'argos-pack-alpha',
    label: '2 · Lobo Alfa',
    shortLabel: 'Lobo Alfa',
    blurb: 'Perfil de lobo gris en pelaje mate editorial con melena esculpida y mirada ámbar',
    family: 'argos',
  },
  {
    id: 'argos-pack-tracker',
    label: '3 · Galgo Rastreador',
    shortLabel: 'Galgo Rastreador',
    blurb: 'Perfil aerodinámico de galgo plateado en pelaje mate con óptica cian de rastreo',
    family: 'argos',
  },
  {
    id: 'argos-pack-hunter',
    label: '4 · Dóberman Cazador',
    shortLabel: 'Dóberman Cazador',
    blurb: 'Perfil anguloso de dóberman carbón en pelaje mate con enfoque óptico índigo',
    family: 'argos',
  },
  {
    id: 'argos-pack-sentinel',
    label: '5 · Pastor Centinela',
    shortLabel: 'Pastor Centinela',
    blurb: 'Perfil vigilante de pastor belga oscuro en pelaje mate con mirada esmeralda',
    family: 'argos',
  },
  {
    id: 'argos-pack-arctic',
    label: '6 · Lobo Ártico',
    shortLabel: 'Lobo Ártico',
    blurb: 'Perfil invernal en pelaje blanco-plata con óptica cian-violeta, ideal en temas claros y oscuros',
    family: 'argos',
  },
  {
    id: 'argos-pack-watcher',
    label: '7 · Lobo Vigía',
    shortLabel: 'Lobo Vigía',
    blurb: 'Perfil nocturno elevado en aullido con reflejo lunar y mirada ámbar reactiva',
    family: 'argos',
  },
] as const;

export const ARGOS_FIGURE_OPTIONS: readonly HeroCharacterDescriptor[] = HERO_CHARACTER_OPTIONS;

export const HERO_FIGURE_OPTIONS: readonly HeroFigureDescriptor[] = [
  {
    id: 'theme-default',
    label: 'Predeterminado del tema',
    blurb: 'Activa Argos sincronizado con el tema activo',
    family: 'default',
  },
  {
    id: 'argos-presence',
    label: 'Argos',
    blurb: 'Emblema escultórico de Argos con óptica reactiva',
    family: 'companion',
  },
  {
    id: 'none',
    label: 'Minimalista (Sin figura)',
    blurb: 'Estados vacíos tipográficos y limpios sin presencia visual',
    family: 'none',
  },
] as const;

export const HERO_FIGURE_COLOR_PRESETS: readonly HeroFigureColorPreset[] = [
  { id: 'theme', label: 'Color del tema', value: null, swatch: 'var(--accent)' },
  { id: 'pearl', label: 'Blanco óptico', value: '#eef2ff', swatch: '#eef2ff' },
  { id: 'sky', label: 'Cielo etéreo', value: '#38bdf8', swatch: '#38bdf8' },
  { id: 'lavender', label: 'Lavanda astral', value: '#a78bfa', swatch: '#a78bfa' },
  { id: 'mint', label: 'Menta óptica', value: '#34d399', swatch: '#34d399' },
  { id: 'coral', label: 'Coral neón', value: '#fb7185', swatch: '#fb7185' },
  { id: 'amber', label: 'Ámbar solar', value: '#fbbf24', swatch: '#fbbf24' },
  { id: 'teal', label: 'Turquesa óptico', value: '#2dd4bf', swatch: '#2dd4bf' },
] as const;

export const LEGACY_HERO_FIGURE_MIGRATIONS: Record<string, HeroFigureId> = {
  'argos-sentinel': 'argos-presence',
  'ghost-classic': 'argos-presence',
  'ghost-wizard': 'argos-presence',
  'ghost-astro': 'argos-presence',
  'ghost-royal': 'argos-presence',
  'ghost-dev': 'argos-presence',
  'ghost-chef': 'argos-presence',
  'ghost-explorer': 'argos-presence',
  'ghost-halo': 'argos-presence',
  'kite-ghost': 'argos-presence',
  'pixel-companion': 'argos-presence',
  'kite-companion': 'argos-presence',
  'kite-crest': 'argos-presence',
  'kite-emblem': 'argos-presence',
  'kite-bird': 'argos-presence',
  'kite-mochi': 'argos-presence',
  'kite-wizard': 'argos-presence',
  'kite-owl': 'argos-presence',
  'kite-astro': 'argos-presence',
  'orbital-constellation': 'argos-presence',
  'kinetic-dots': 'argos-presence',
  'kite-royal': 'argos-presence',
  'kite-pebble': 'argos-presence',
  'prism-core': 'argos-presence',
  'kite-dev': 'argos-presence',
  'kite-neko': 'argos-presence',
  'visor-bot': 'argos-presence',
  'isometric-construct': 'argos-presence',
  'kite-chef': 'argos-presence',
  'editorial-botanical': 'argos-presence',
  'kite-explorer': 'argos-presence',
  'spark-spirit': 'argos-presence',
  'kite-wisp': 'argos-presence',
  'kinetic-ring': 'argos-presence',
  'living-orb': 'argos-presence',
};

export const UI_FONT_OPTIONS: readonly FontOptionDescriptor[] = [
  { id: 'default', label: 'Predeterminada del sistema (Inter / SF)', value: null, sample: 'Aa' },
  {
    id: 'inter',
    label: 'Inter Geométrica',
    value: '"Inter", -apple-system, BlinkMacSystemFont, sans-serif',
    sample: 'Aa',
  },
  {
    id: 'editorial-serif',
    label: 'Serif Editorial',
    value: '"Instrument Serif", "Newsreader", Georgia, Cambria, serif',
    sample: 'Aa',
  },
  {
    id: 'humanist',
    label: 'Sans Humanista',
    value: '"Plus Jakarta Sans", "Segoe UI", system-ui, sans-serif',
    sample: 'Aa',
  },
  {
    id: 'accessible',
    label: 'Accesible amplia (Atkinson / Lexend)',
    value: '"Atkinson Hyperlegible", "Lexend", Verdana, sans-serif',
    sample: 'Aa',
  },
] as const;

export const CODE_FONT_OPTIONS: readonly FontOptionDescriptor[] = [
  { id: 'default', label: 'Monoespaciada predeterminada (JetBrains / SF Mono)', value: null, sample: '{}' },
  {
    id: 'jetbrains',
    label: 'JetBrains Mono',
    value: '"JetBrains Mono", "Fira Code", monospace',
    sample: '{}',
  },
  {
    id: 'fira-code',
    label: 'Fira Code',
    value: '"Fira Code", "Cascadia Code", monospace',
    sample: '{}',
  },
  {
    id: 'ibm-plex',
    label: 'IBM Plex Mono',
    value: '"IBM Plex Mono", Consolas, monospace',
    sample: '{}',
  },
  {
    id: 'cascadia',
    label: 'Cascadia Mono',
    value: '"Cascadia Mono", "Consolas", monospace',
    sample: '{}',
  },
] as const;

/**
 * Bundled wallpaper URLs map — intentionally empty now that all full-resolution
 * wallpapers are downloaded on demand through the Marketplace (`wallpapers` pillar)
 * and resolved live via `resolveInstalledWallpaperUrl(...)` (`kite-wallpaper://`).
 */
export const BACKDROP_WALLPAPER_URLS: Partial<Record<ConcreteBackdropPresetId, string>> = {};

export const DEFAULT_THEME_CUSTOMIZATIONS: KiteThemeCustomizations = {
  schemaVersion: 1,
  appearanceMode: 'dark',
  darkThemeId: 'kite-dark',
  lightThemeId: 'kite-light',
  backdrop: {
    preset: 'theme-default',
    customImageUrl: '',
    dimming: 14,
    blur: 0,
    grain: false,
  },
  figure: {
    character: DEFAULT_HERO_CHARACTER,
    style: 'theme-default',
    color: null,
    showWatermark: false,
  },
  surface: {
    translucent: false,
    opacity: 56,
    blur: 20,
    contrast: 50,
  },
  overrides: {
    accent: null,
    surface: null,
    ink: null,
    diffAdded: null,
    diffRemoved: null,
    daltonizedDiffs: false,
    uiFont: null,
    codeFont: null,
  },
};

export const INSTALLED_WALLPAPER_IDS_CACHE_KEY = 'kite.installedWallpaperIds';

const VALID_BACKDROP_PRESETS = new Set<string>(
  BACKDROP_PRESETS.map((item) => item.id)
);
const DYNAMIC_BACKDROP_PRESETS = new Set<string>();
const STRICT_WALLPAPER_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function registerDynamicBackdropPresetId(id: string): void {
  if (
    STRICT_WALLPAPER_SLUG_RE.test(id) &&
    id !== 'default' &&
    id !== 'theme-default' &&
    id !== 'none' &&
    id !== 'custom-image'
  ) {
    DYNAMIC_BACKDROP_PRESETS.add(id);
  }
}

export function hydrateDynamicBackdropIdsFromCache(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(INSTALLED_WALLPAPER_IDS_CACHE_KEY);
    if (!raw) return;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    for (const item of parsed) {
      if (typeof item === 'string') {
        registerDynamicBackdropPresetId(item);
      }
    }
  } catch {
    // Ignore malformed cache entries.
  }
}

export function unregisterDynamicBackdropPresetId(id: string): void {
  DYNAMIC_BACKDROP_PRESETS.delete(id);
}

export function isValidBackdropPresetId(id: string): boolean {
  return VALID_BACKDROP_PRESETS.has(id) || DYNAMIC_BACKDROP_PRESETS.has(id);
}
const LEGACY_BACKDROP_MIGRATIONS: Record<string, BackdropPresetId> = {
  'cyber-prism': 'aurora-mesh',
  'architect-grid': 'alpine-dusk',
  'editorial-paper': 'none',
};
const VALID_HERO_FIGURES = new Set<HeroFigureId>(
  HERO_FIGURE_OPTIONS.map((item) => item.id)
);
const VALID_HERO_CHARACTERS = new Set<HeroCharacterId>(
  HERO_CHARACTER_OPTIONS.map((item) => item.id)
);

const LEGACY_HERO_CHARACTER_MIGRATIONS: Record<string, HeroCharacterId> = {
  ghosty: 'argos-hound-profile',
  'argos-hound': 'argos-hound-profile',
  'argos-eye-eclipse': 'argos-hound-profile',
  'argos-eye-prism': 'argos-hound-profile',
  'argos-hound-minimal': 'argos-hound-profile',
  'argos-sigil-abstract': 'argos-hound-profile',
  'sentinel-scanner': 'argos-hound-profile',
  'sentinel-v-visor': 'argos-hound-profile',
  'sentinel-dual-slit': 'argos-hound-profile',
  'sentinel-panoptes': 'argos-hound-profile',
  'sentinel-monolith': 'argos-hound-profile',
  'argos-sentinel': 'argos-hound-profile',
  'argos-sentinel-crested': 'argos-hound-profile',
  'argos-sculpt-owl': 'argos-hound-profile',
  'argos-optic': 'argos-hound-profile',
  'argos-optic-3d': 'argos-hound-profile',
  'argos-owl': 'argos-hound-profile',
  'argos-peacock': 'argos-hound-profile',
  'argos-hooded': 'argos-hound-profile',
  'argos-mantle': 'argos-hound-profile',
  'argos-crown': 'argos-hound-profile',
  'argos-spirit': 'argos-hound-profile',
};

export function normalizeHeroCharacterId(
  raw: unknown,
  fallback: HeroCharacterId = DEFAULT_HERO_CHARACTER
): HeroCharacterId {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  const migrated = LEGACY_HERO_CHARACTER_MIGRATIONS[trimmed] ?? trimmed;
  return VALID_HERO_CHARACTERS.has(migrated as HeroCharacterId)
    ? (migrated as HeroCharacterId)
    : fallback;
}

export function getHeroCharacterDescriptor(id: HeroCharacterId): HeroCharacterDescriptor {
  return HERO_CHARACTER_OPTIONS.find((item) => item.id === id) ?? HERO_CHARACTER_OPTIONS[0];
}

export function getHeroFigureDisplayForCharacter(
  option: HeroFigureDescriptor,
  character: HeroCharacterId
): { label: string; blurb: string } {
  if (option.id === 'none') {
    return { label: option.label, blurb: option.blurb };
  }
  const charMeta = getHeroCharacterDescriptor(character);
  return {
    label: charMeta.shortLabel,
    blurb: charMeta.blurb,
  };
}

export function normalizeHeroFigureId(
  raw: unknown,
  fallback: HeroFigureId = DEFAULT_THEME_CUSTOMIZATIONS.figure.style
): HeroFigureId {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  const migrated = LEGACY_HERO_FIGURE_MIGRATIONS[trimmed] ?? trimmed;
  return VALID_HERO_FIGURES.has(migrated as HeroFigureId)
    ? (migrated as HeroFigureId)
    : fallback;
}

export function getHeroFigureFamily(id: HeroFigureId): HeroFigureFamily {
  return HERO_FIGURE_OPTIONS.find((item) => item.id === id)?.family ?? 'companion';
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || Number.isNaN(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function sanitizeColorString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^#[0-9a-fA-F]{3,8}$/.test(trimmed) || /^(rgb|hsl)a?\([^)]+\)$/.test(trimmed)) {
    return trimmed;
  }
  return null;
}

export function sanitizeCustomImageUrl(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim().slice(0, 2_000_000);
  if (!trimmed || /["'()\r\n\\]/.test(trimmed)) return '';
  if (trimmed.startsWith('/')) return trimmed;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^data:image\/(?:png|jpe?g|webp|gif|avif|bmp|ico);base64,[a-z0-9+/=]+$/i.test(trimmed)) {
    return trimmed;
  }
  return '';
}

export const DALTONIZED_DIFF_COLORS = {
  dark: { addition: '#38bdf8', deletion: '#f59e0b' },
  light: { addition: '#0284c7', deletion: '#d97706' },
} as const;

export function resolveActiveDiffColors(
  state: KiteThemeCustomizations,
  resolvedMode: ResolvedThemeMode = resolveThemeMode(state.appearanceMode)
): {
  diffAdded: string;
  diffRemoved: string;
  hasCustomDiffColors: boolean;
} {
  const pack = getThemePackById(getActivePaletteForState(state, resolvedMode));
  const daltonized = DALTONIZED_DIFF_COLORS[resolvedMode];
  const isCustomPack =
    pack.id === 'aurora-studio' || pack.id === 'ember-editorial' || pack.id === 'warm-atelier';

  const diffAdded = state.overrides.daltonizedDiffs
    ? daltonized.addition
    : state.overrides.diffAdded ?? pack.tokens.diffAddition;
  const diffRemoved = state.overrides.daltonizedDiffs
    ? daltonized.deletion
    : state.overrides.diffRemoved ?? pack.tokens.diffDeletion;

  const hasCustomDiffColors = Boolean(
    state.overrides.daltonizedDiffs ||
      state.overrides.diffAdded ||
      state.overrides.diffRemoved ||
      isCustomPack
  );

  return { diffAdded, diffRemoved, hasCustomDiffColors };
}

function sanitizeFontString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 160 ? trimmed : null;
}

export function getThemePackById(id: string): VisualThemePack {
  const found = VISUAL_THEME_PACKS.find((pack) => pack.id === id);
  return found ?? VISUAL_THEME_PACKS[0];
}

export function isDarkThemeId(id: string): boolean {
  return VISUAL_THEME_PACKS.some((pack) => pack.id === id && pack.mode === 'dark');
}

export function isLightThemeId(id: string): boolean {
  return VISUAL_THEME_PACKS.some((pack) => pack.id === id && pack.mode === 'light');
}

export function detectSystemPrefersDark(): boolean {
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      const mql = window.matchMedia('(prefers-color-scheme: dark)');
      if (mql && typeof mql.matches === 'boolean') {
        return mql.matches;
      }
    }
  } catch {
    // Fallback to dark when matchMedia is unavailable.
  }
  return true;
}

export function resolveThemeMode(
  mode: AppearanceMode,
  systemPrefersDark: boolean = detectSystemPrefersDark()
): ResolvedThemeMode {
  if (mode === 'light' || mode === 'dark') return mode;
  return systemPrefersDark ? 'dark' : 'light';
}

export function getActivePaletteForState(
  state: KiteThemeCustomizations,
  resolvedMode: ResolvedThemeMode = resolveThemeMode(state.appearanceMode)
): string {
  return resolvedMode === 'light' ? state.lightThemeId : state.darkThemeId;
}

export function resolveEffectiveBackdropPreset(
  state: KiteThemeCustomizations,
  activePack: VisualThemePack
): ConcreteBackdropPresetId {
  if (state.backdrop.preset === 'theme-default') {
    return activePack.defaultBackdrop;
  }
  return state.backdrop.preset;
}

export function resolveEffectiveHeroFigure(
  state: KiteThemeCustomizations,
  activePack: VisualThemePack
): ConcreteHeroFigureId {
  if (state.figure.style === 'theme-default') {
    return activePack.defaultFigure;
  }
  return state.figure.style;
}

export function sanitizeThemeCustomizations(raw: unknown): KiteThemeCustomizations {
  const obj = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};

  const appearanceMode: AppearanceMode =
    obj.appearanceMode === 'light' ||
    obj.appearanceMode === 'dark' ||
    obj.appearanceMode === 'system'
      ? obj.appearanceMode
      : DEFAULT_THEME_CUSTOMIZATIONS.appearanceMode;

  const rawDarkId = typeof obj.darkThemeId === 'string' ? obj.darkThemeId : '';
  const darkThemeId = isDarkThemeId(rawDarkId)
    ? rawDarkId
    : DEFAULT_THEME_CUSTOMIZATIONS.darkThemeId;

  const rawLightId = typeof obj.lightThemeId === 'string' ? obj.lightThemeId : '';
  const lightThemeId = isLightThemeId(rawLightId)
    ? rawLightId
    : DEFAULT_THEME_CUSTOMIZATIONS.lightThemeId;

  const rawBackdrop =
    typeof obj.backdrop === 'object' && obj.backdrop !== null
      ? (obj.backdrop as Record<string, unknown>)
      : {};
  const rawPreset = typeof rawBackdrop.preset === 'string' ? rawBackdrop.preset : '';
  const migratedPreset = LEGACY_BACKDROP_MIGRATIONS[rawPreset] ?? rawPreset;
  const preset: BackdropPresetId = isValidBackdropPresetId(migratedPreset)
    ? (migratedPreset as BackdropPresetId)
    : DEFAULT_THEME_CUSTOMIZATIONS.backdrop.preset;
  const customImageUrl = sanitizeCustomImageUrl(rawBackdrop.customImageUrl);

  const rawFigure =
    typeof obj.figure === 'object' && obj.figure !== null
      ? (obj.figure as Record<string, unknown>)
      : {};
  const figureCharacter: HeroCharacterId = normalizeHeroCharacterId(
    rawFigure.character,
    DEFAULT_THEME_CUSTOMIZATIONS.figure.character ?? DEFAULT_HERO_CHARACTER
  );
  const figureStyle: HeroFigureId = normalizeHeroFigureId(
    rawFigure.style,
    DEFAULT_THEME_CUSTOMIZATIONS.figure.style
  );

  const rawSurface =
    typeof obj.surface === 'object' && obj.surface !== null
      ? (obj.surface as Record<string, unknown>)
      : {};

  const rawOverrides =
    typeof obj.overrides === 'object' && obj.overrides !== null
      ? (obj.overrides as Record<string, unknown>)
      : {};

  const migratedDimming =
    rawBackdrop.dimming === 24 && (rawBackdrop.blur === 0 || rawBackdrop.blur === undefined)
      ? DEFAULT_THEME_CUSTOMIZATIONS.backdrop.dimming
      : rawBackdrop.dimming;
  const migratedOpacity =
    rawSurface.opacity === 82 && (rawSurface.blur === 18 || rawSurface.blur === undefined)
      ? DEFAULT_THEME_CUSTOMIZATIONS.surface.opacity
      : rawSurface.opacity;
  const migratedSurfaceBlur =
    rawSurface.opacity === 82 && rawSurface.blur === 18
      ? DEFAULT_THEME_CUSTOMIZATIONS.surface.blur
      : rawSurface.blur;

  return {
    schemaVersion: 1,
    appearanceMode,
    darkThemeId,
    lightThemeId,
    backdrop: {
      preset,
      customImageUrl,
      dimming: clampNumber(
        migratedDimming,
        0,
        100,
        DEFAULT_THEME_CUSTOMIZATIONS.backdrop.dimming
      ),
      blur: clampNumber(rawBackdrop.blur, 0, 32, DEFAULT_THEME_CUSTOMIZATIONS.backdrop.blur),
      grain:
        typeof rawBackdrop.grain === 'boolean'
          ? rawBackdrop.grain
          : DEFAULT_THEME_CUSTOMIZATIONS.backdrop.grain,
    },
    figure: {
      character: figureCharacter,
      style: figureStyle,
      color: sanitizeColorString(rawFigure.color),
      showWatermark:
        typeof rawFigure.showWatermark === 'boolean'
          ? rawFigure.showWatermark
          : DEFAULT_THEME_CUSTOMIZATIONS.figure.showWatermark,
    },
    surface: {
      translucent:
        typeof rawSurface.translucent === 'boolean'
          ? rawSurface.translucent
          : DEFAULT_THEME_CUSTOMIZATIONS.surface.translucent,
      opacity: clampNumber(
        migratedOpacity,
        15,
        95,
        DEFAULT_THEME_CUSTOMIZATIONS.surface.opacity
      ),
      blur: clampNumber(migratedSurfaceBlur, 0, 32, DEFAULT_THEME_CUSTOMIZATIONS.surface.blur),
      contrast: clampNumber(
        rawSurface.contrast,
        0,
        100,
        DEFAULT_THEME_CUSTOMIZATIONS.surface.contrast
      ),
    },
    overrides: {
      accent: sanitizeColorString(rawOverrides.accent),
      surface: sanitizeColorString(rawOverrides.surface),
      ink: sanitizeColorString(rawOverrides.ink),
      diffAdded: sanitizeColorString(rawOverrides.diffAdded),
      diffRemoved: sanitizeColorString(rawOverrides.diffRemoved),
      daltonizedDiffs:
        typeof rawOverrides.daltonizedDiffs === 'boolean'
          ? rawOverrides.daltonizedDiffs
          : DEFAULT_THEME_CUSTOMIZATIONS.overrides.daltonizedDiffs,
      uiFont: sanitizeFontString(rawOverrides.uiFont),
      codeFont: sanitizeFontString(rawOverrides.codeFont),
    },
  };
}

export function readThemeCustomizations(): KiteThemeCustomizations {
  // Hydrate cached installed wallpaper IDs before sanitizing persisted backdrop preset,
  // because preseedThemeCustomizationsOnBoot() runs before wallpaperRegistry.ts is imported.
  hydrateDynamicBackdropIdsFromCache();
  try {
    const rawJson = localStorage.getItem(THEME_CUSTOMIZATIONS_STORAGE_KEY);
    if (rawJson) {
      const parsed = JSON.parse(rawJson);
      return sanitizeThemeCustomizations(parsed);
    }
  } catch {
    // Fall through to legacy migration.
  }

  const savedTheme = readKitePref('theme');
  const savedPalette = readKitePref('palette');

  const appearanceMode: AppearanceMode =
    savedTheme === 'light' || savedTheme === 'dark' || savedTheme === 'system'
      ? savedTheme
      : 'dark';

  let darkThemeId = DEFAULT_THEME_CUSTOMIZATIONS.darkThemeId;
  let lightThemeId = DEFAULT_THEME_CUSTOMIZATIONS.lightThemeId;

  if (savedPalette) {
    if (isDarkThemeId(savedPalette)) {
      darkThemeId = savedPalette;
    } else if (isLightThemeId(savedPalette)) {
      lightThemeId = savedPalette;
    }
  }

  return sanitizeThemeCustomizations({
    ...DEFAULT_THEME_CUSTOMIZATIONS,
    appearanceMode,
    darkThemeId,
    lightThemeId,
  });
}

export function writeThemeCustomizations(state: KiteThemeCustomizations): void {
  const sanitized = sanitizeThemeCustomizations(state);
  const resolvedMode = resolveThemeMode(sanitized.appearanceMode);
  const activePalette = getActivePaletteForState(sanitized, resolvedMode);

  try {
    localStorage.setItem(THEME_CUSTOMIZATIONS_STORAGE_KEY, JSON.stringify(sanitized));
    writeKitePref('theme', resolvedMode);
    writeKitePref('palette', activePalette);
  } catch {
    // Storage may be unavailable.
  }
}

function parseHexColorRgb(color: string): [number, number, number] | null {
  const trimmed = color.trim();
  const shortHex = /^#([0-9a-fA-F]{3})$/.exec(trimmed);
  if (shortHex) {
    const h = shortHex[1];
    return [
      parseInt(h[0] + h[0], 16),
      parseInt(h[1] + h[1], 16),
      parseInt(h[2] + h[2], 16),
    ];
  }
  const fullHex = /^#([0-9a-fA-F]{6})(?:[0-9a-fA-F]{2})?$/.exec(trimmed);
  if (fullHex) {
    const h = fullHex[1];
    return [
      parseInt(h.slice(0, 2), 16),
      parseInt(h.slice(2, 4), 16),
      parseInt(h.slice(4, 6), 16),
    ];
  }
  return null;
}

function channelLinear(value: number): number {
  const s = value / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function relativeLuminance(rgb: [number, number, number]): number {
  return (
    0.2126 * channelLinear(rgb[0]) +
    0.7152 * channelLinear(rgb[1]) +
    0.0722 * channelLinear(rgb[2])
  );
}

function wcagContrastRatio(a: [number, number, number], b: [number, number, number]): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

export function pickContrastOnColor(bgColor: string): '#ffffff' | '#0f172a' {
  const rgb = parseHexColorRgb(bgColor);
  if (!rgb) return '#ffffff';
  const whiteContrast = wcagContrastRatio(rgb, [255, 255, 255]);
  const darkContrast = wcagContrastRatio(rgb, [15, 23, 42]);
  return darkContrast > whiteContrast ? '#0f172a' : '#ffffff';
}

export function resolveModeSafeSurfaceOverride(
  surface: string | null,
  mode: ResolvedThemeMode
): string | null {
  if (!surface) return null;
  const rgb = parseHexColorRgb(surface);
  if (!rgb) return surface;
  const lum = relativeLuminance(rgb);
  if (mode === 'light') {
    return lum >= 0.4 ? surface : null;
  }
  return lum <= 0.45 ? surface : null;
}

export function resolveModeSafeInkOverride(
  ink: string | null,
  mode: ResolvedThemeMode
): string | null {
  if (!ink) return null;
  const rgb = parseHexColorRgb(ink);
  if (!rgb) return ink;
  const lum = relativeLuminance(rgb);
  if (mode === 'light') {
    return lum <= 0.45 ? ink : null;
  }
  return lum >= 0.25 ? ink : null;
}

export function applyThemeCustomizationsToDocument(state: KiteThemeCustomizations): {
  resolvedMode: ResolvedThemeMode;
  activePalette: string;
  pack: VisualThemePack;
  effectiveBackdrop: ConcreteBackdropPresetId;
  effectiveFigure: ConcreteHeroFigureId;
} {
  const resolvedMode = resolveThemeMode(state.appearanceMode);
  const activePalette = getActivePaletteForState(state, resolvedMode);
  const pack = getThemePackById(activePalette);
  const effectiveBackdrop = resolveEffectiveBackdropPreset(state, pack);
  const effectiveFigure = resolveEffectiveHeroFigure(state, pack);
  const effectiveCharacter = normalizeHeroCharacterId(state.figure.character);
  const effectiveTranslucent =
    state.surface.translucent || effectiveBackdrop !== 'none';

  const root = document.documentElement;
  root.setAttribute('data-theme', resolvedMode);
  root.setAttribute('data-palette', activePalette);
  root.setAttribute('data-appearance-mode', state.appearanceMode);
  root.setAttribute('data-backdrop', effectiveBackdrop);
  root.setAttribute('data-figure', effectiveFigure);
  root.setAttribute('data-figure-character', effectiveCharacter);
  root.setAttribute('data-surface-glass', effectiveTranslucent ? 'true' : 'false');
  root.setAttribute(
    'data-daltonized-diffs',
    state.overrides.daltonizedDiffs ? 'true' : 'false'
  );
  root.setAttribute(
    'data-contrast-custom',
    state.surface.contrast !== 50 ? 'true' : 'false'
  );
  root.classList.toggle('dark', resolvedMode === 'dark');
  root.classList.toggle('light', resolvedMode === 'light');

  const targets = [
    document.querySelector('.app-frame') as HTMLElement | null,
    document.querySelector('.zoom-viewport') as HTMLElement | null,
  ];
  const styleTargets: HTMLElement[] = [root, ...targets.filter((el): el is HTMLElement => Boolean(el))];
  const setThemeVar = (prop: string, val: string) => {
    for (const el of styleTargets) {
      el.style.setProperty(prop, val);
    }
  };
  const removeThemeVar = (prop: string) => {
    for (const el of styleTargets) {
      el.style.removeProperty(prop);
    }
  };

  // Stage & surface CSS variables
  setThemeVar('--theme-surface-opacity', `${state.surface.opacity}%`);
  setThemeVar('--theme-surface-blur', `${state.surface.blur}px`);
  setThemeVar('--theme-contrast', String(state.surface.contrast));
  setThemeVar('--theme-backdrop-dim', `${state.backdrop.dimming}%`);
  setThemeVar('--theme-backdrop-blur', `${state.backdrop.blur}px`);

  // Theme Pack base tokens for custom packs (`aurora-studio`, `ember-editorial`, `warm-atelier`)
  // and mode-safe custom overrides (prevents dark surface/light ink overrides from breaking light mode and vice versa)
  const isCustomPack =
    activePalette === 'aurora-studio' ||
    activePalette === 'ember-editorial' ||
    activePalette === 'warm-atelier';

  const safeSurfaceOverride = resolveModeSafeSurfaceOverride(
    state.overrides.surface,
    resolvedMode
  );
  const safeInkOverride = resolveModeSafeInkOverride(state.overrides.ink, resolvedMode);

  const effectiveBackground =
    safeSurfaceOverride ?? (isCustomPack ? pack.tokens.background : null);
  const effectiveSidebar =
    safeSurfaceOverride ?? (isCustomPack ? pack.tokens.sidebar : null);
  const effectiveInk = safeInkOverride ?? (isCustomPack ? pack.tokens.textPrimary : null);
  const effectiveSecondaryInk =
    !safeInkOverride && isCustomPack ? pack.tokens.textSecondary : null;

  if (effectiveBackground) {
    setThemeVar('--background', effectiveBackground);
  } else {
    removeThemeVar('--background');
  }

  if (safeSurfaceOverride) {
    const customSurface = safeSurfaceOverride;
    setThemeVar('--pane', customSurface);
    setThemeVar(
      '--composer',
      resolvedMode === 'light'
        ? `color-mix(in srgb, ${customSurface} 95%, #ffffff)`
        : `color-mix(in srgb, ${customSurface} 93%, #ffffff)`
    );
    setThemeVar(
      '--menu-plate',
      resolvedMode === 'light'
        ? `color-mix(in srgb, ${customSurface} 97%, #ffffff)`
        : `color-mix(in srgb, ${customSurface} 89%, #ffffff)`
    );
  } else if (isCustomPack) {
    setThemeVar('--pane', pack.tokens.pane);
    removeThemeVar('--composer');
    removeThemeVar('--menu-plate');
  } else {
    removeThemeVar('--pane');
    removeThemeVar('--composer');
    removeThemeVar('--menu-plate');
  }

  if (effectiveSidebar) {
    setThemeVar('--sidebar-fill', effectiveSidebar);
  } else {
    removeThemeVar('--sidebar-fill');
  }

  if (effectiveInk) {
    setThemeVar('--text-primary', effectiveInk);
  } else {
    removeThemeVar('--text-primary');
  }

  if (effectiveSecondaryInk) {
    setThemeVar('--text-secondary', effectiveSecondaryInk);
  } else {
    removeThemeVar('--text-secondary');
  }

  if (state.overrides.accent) {
    const customAccent = state.overrides.accent;
    const accentOnFill = pickContrastOnColor(customAccent);
    setThemeVar('--accent', customAccent);
    setThemeVar('--accent-fill', customAccent);
    setThemeVar(
      '--accent-fill-hover',
      resolvedMode === 'light'
        ? `color-mix(in srgb, ${customAccent} 86%, #000000)`
        : `color-mix(in srgb, ${customAccent} 86%, #ffffff)`
    );
    setThemeVar(
      '--accent-fill-active',
      resolvedMode === 'light'
        ? `color-mix(in srgb, ${customAccent} 74%, #000000)`
        : `color-mix(in srgb, ${customAccent} 82%, #000000)`
    );
    setThemeVar('--accent-on-fill', accentOnFill);
    setThemeVar('--accent-ink', accentOnFill);
    setThemeVar(
      '--accent-tint',
      `color-mix(in srgb, ${customAccent} 15%, transparent)`
    );
    setThemeVar(
      '--accent-fill-ring',
      `color-mix(in srgb, ${customAccent} 38%, transparent)`
    );
    setThemeVar(
      '--focus-ring',
      `color-mix(in srgb, ${customAccent} 55%, transparent)`
    );
    setThemeVar(
      '--selection-fill',
      `color-mix(in srgb, ${customAccent} 30%, transparent)`
    );
  } else if (isCustomPack) {
    setThemeVar('--accent', pack.tokens.accent);
    removeThemeVar('--accent-fill');
    removeThemeVar('--accent-fill-hover');
    removeThemeVar('--accent-fill-active');
    removeThemeVar('--accent-on-fill');
    removeThemeVar('--accent-ink');
    removeThemeVar('--accent-tint');
    removeThemeVar('--accent-fill-ring');
    removeThemeVar('--focus-ring');
    removeThemeVar('--selection-fill');
  } else {
    removeThemeVar('--accent');
    removeThemeVar('--accent-fill');
    removeThemeVar('--accent-fill-hover');
    removeThemeVar('--accent-fill-active');
    removeThemeVar('--accent-on-fill');
    removeThemeVar('--accent-ink');
    removeThemeVar('--accent-tint');
    removeThemeVar('--accent-fill-ring');
    removeThemeVar('--focus-ring');
    removeThemeVar('--selection-fill');
  }

  // Diff semantic colors & daltonized override
  const { diffAdded, diffRemoved, hasCustomDiffColors } = resolveActiveDiffColors(
    state,
    resolvedMode
  );

  if (hasCustomDiffColors) {
    setThemeVar('--diff-addition', diffAdded);
    setThemeVar('--diff-deletion', diffRemoved);
  } else {
    removeThemeVar('--diff-addition');
    removeThemeVar('--diff-deletion');
  }

  // Font overrides
  if (state.overrides.uiFont) {
    setThemeVar('--font-sans', state.overrides.uiFont);
  } else {
    removeThemeVar('--font-sans');
  }

  if (state.overrides.codeFont) {
    setThemeVar('--font-mono', state.overrides.codeFont);
  } else {
    removeThemeVar('--font-mono');
  }

  // Terminal tokens
  const termBg = safeSurfaceOverride ?? pack.tokens.terminalBg;
  const termFg = safeInkOverride ?? pack.tokens.terminalFg;
  const termCursor = state.overrides.accent ?? pack.tokens.terminalCursor;
  setThemeVar('--terminal-canvas', termBg);
  setThemeVar('--terminal-fg', termFg);
  setThemeVar('--terminal-cursor', termCursor);
  setThemeVar('--terminal-selection', pack.tokens.terminalSelection);

  for (const el of targets) {
    if (el) {
      el.setAttribute('data-theme', resolvedMode);
      el.setAttribute('data-palette', activePalette);
      el.setAttribute('data-backdrop', effectiveBackdrop);
      el.setAttribute('data-figure', effectiveFigure);
      el.setAttribute('data-figure-character', effectiveCharacter);
      el.setAttribute('data-surface-glass', effectiveTranslucent ? 'true' : 'false');
    }
  }

  return {
    resolvedMode,
    activePalette,
    pack,
    effectiveBackdrop,
    effectiveFigure,
  };
}

export function preseedThemeCustomizationsOnBoot(): void {
  try {
    const state = readThemeCustomizations();
    applyThemeCustomizationsToDocument(state);
  } catch {
    document.documentElement.setAttribute('data-theme', 'dark');
    document.documentElement.setAttribute('data-palette', 'kite-dark');
  }
}

export function exportThemeString(state: KiteThemeCustomizations): string {
  const sanitized = sanitizeThemeCustomizations(state);
  return `kite-theme-v1:${JSON.stringify(sanitized)}`;
}

export function exportThemeJson(state: KiteThemeCustomizations): string {
  const sanitized = sanitizeThemeCustomizations(state);
  return JSON.stringify(sanitized, null, 2);
}

export function importThemePayload(
  input: string,
  current: KiteThemeCustomizations = readThemeCustomizations()
): { ok: true; state: KiteThemeCustomizations; summary: string } | { ok: false; error: string } {
  const trimmed = input.trim();
  if (!trimmed) {
    return { ok: false, error: 'Pega primero una cadena kite-theme-v1 o un JSON de tema.' };
  }

  let jsonPart = trimmed;
  let prefixKind: 'kite' | 'external' | 'json' = 'json';

  const prefixMatch = /^([a-z0-9-]+)-theme-v1:([\s\S]+)$/i.exec(trimmed);
  if (prefixMatch) {
    prefixKind = prefixMatch[1].toLowerCase() === 'kite' ? 'kite' : 'external';
    jsonPart = prefixMatch[2].trim();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonPart);
  } catch {
    return {
      ok: false,
      error: 'Formato de tema inválido. Se esperaba kite-theme-v1:{...} o JSON válido.',
    };
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: 'El paquete del tema debe ser un objeto JSON.' };
  }

  const record = parsed as Record<string, unknown>;

  // 1. Native KiteThemeCustomizations shape
  if (
    prefixKind === 'kite' ||
    typeof record.darkThemeId === 'string' ||
    typeof record.lightThemeId === 'string' ||
    typeof record.appearanceMode === 'string'
  ) {
    const merged = sanitizeThemeCustomizations({
      ...current,
      ...record,
    });
    const activePack = getThemePackById(getActivePaletteForState(merged));
    const modeLabel =
      merged.appearanceMode === 'light'
        ? 'claro'
        : merged.appearanceMode === 'dark'
          ? 'oscuro'
          : 'sistema';
    return {
      ok: true,
      state: merged,
      summary: `Tema ${activePack.name} importado (modo ${modeLabel})`,
    };
  }

  // 2. Portable *-theme-v1 shape (`{ codeThemeId, variant, theme: { accent, contrast, fonts, ink, opaqueWindows, semanticColors, surface } }`)
  if (typeof record.theme === 'object' && record.theme !== null) {
    const themeObj = record.theme as Record<string, unknown>;
    const variant: ResolvedThemeMode = record.variant === 'light' ? 'light' : 'dark';
    const codeThemeId = typeof record.codeThemeId === 'string' ? record.codeThemeId : '';
    const matchedPackId =
      variant === 'light'
        ? isLightThemeId(codeThemeId)
          ? codeThemeId
          : current.lightThemeId
        : isDarkThemeId(codeThemeId)
          ? codeThemeId
          : current.darkThemeId;

    const fontsObj =
      typeof themeObj.fonts === 'object' && themeObj.fonts !== null
        ? (themeObj.fonts as Record<string, unknown>)
        : {};
    const semanticObj =
      typeof themeObj.semanticColors === 'object' && themeObj.semanticColors !== null
        ? (themeObj.semanticColors as Record<string, unknown>)
        : {};

    const opaqueWindows =
      typeof themeObj.opaqueWindows === 'boolean' ? themeObj.opaqueWindows : true;

    const nextState = sanitizeThemeCustomizations({
      ...current,
      appearanceMode: variant,
      darkThemeId: variant === 'dark' ? matchedPackId : current.darkThemeId,
      lightThemeId: variant === 'light' ? matchedPackId : current.lightThemeId,
      surface: {
        ...current.surface,
        translucent: !opaqueWindows,
        contrast: clampNumber(themeObj.contrast, 0, 100, current.surface.contrast),
      },
      overrides: {
        ...current.overrides,
        accent: sanitizeColorString(themeObj.accent),
        surface: sanitizeColorString(themeObj.surface),
        ink: sanitizeColorString(themeObj.ink),
        diffAdded: sanitizeColorString(semanticObj.diffAdded),
        diffRemoved: sanitizeColorString(semanticObj.diffRemoved),
        uiFont: sanitizeFontString(fontsObj.ui),
        codeFont: sanitizeFontString(fontsObj.code),
      },
    });

    const variantLabel = variant === 'light' ? 'claro' : 'oscuro';
    return {
      ok: true,
      state: nextState,
      summary: `Tema portátil ${variantLabel} importado${codeThemeId ? ` (${codeThemeId})` : ''}`,
    };
  }

  // 3. Override JSON shape (`{ name, base, overrides: { ... } }`)
  if (typeof record.overrides === 'object' && record.overrides !== null) {
    const ov = record.overrides as Record<string, unknown>;
    const baseMode: ResolvedThemeMode = record.base === 'light' ? 'light' : 'dark';
    const nextState = sanitizeThemeCustomizations({
      ...current,
      appearanceMode: baseMode,
      overrides: {
        ...current.overrides,
        accent: sanitizeColorString(ov.accent ?? ov.primary ?? ov.brand),
        surface: sanitizeColorString(ov.surface ?? ov.background),
        ink: sanitizeColorString(ov.ink ?? ov.foreground ?? ov.text),
        diffAdded: sanitizeColorString(ov.diffAdded),
        diffRemoved: sanitizeColorString(ov.diffRemoved),
      },
    });
    const label = typeof record.name === 'string' ? record.name : baseMode === 'light' ? 'claro' : 'oscuro';
    return {
      ok: true,
      state: nextState,
      summary: `Ajustes de tema importados (${label})`,
    };
  }

  return {
    ok: false,
    error: 'Esquema de tema no reconocido. Se esperaba kite-theme-v1 o campos de ajustes de tema.',
  };
}
