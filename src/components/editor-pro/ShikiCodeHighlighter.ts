import {
  createHighlighter,
  isSupportedLanguage,
  type Highlighter,
  type Lang,
  type Theme,
  type ThemedToken,
} from '@pierre/highlights';

export type HighlightAppearance = 'dark' | 'light';

export type SupportedHighlightThemeName =
  | 'pierre-dark'
  | 'pierre-light'
  | 'tokyo-night'
  | 'catppuccin-mocha'
  | 'nord'
  | 'dracula'
  | 'solarized-light'
  | 'catppuccin-latte'
  | 'github-light'
  | 'github-dark';

export interface HighlightToken {
  content: string;
  color?: string;
  fontStyle?: number;
}

export interface HighlightedCodeResult {
  lang: Lang;
  themeName: SupportedHighlightThemeName;
  lines: HighlightToken[][];
  engine: 'highlights' | 'fallback';
  cached: boolean;
}

export interface HighlightCodeOptions {
  lang?: string | null;
  filePath?: string | null;
  appearance?: HighlightAppearance;
  themeName?: SupportedHighlightThemeName;
  tokenizeMaxLineLength?: number;
  maxCodeChars?: number;
}

export interface HighlighterCacheStats {
  size: number;
  capacity: number;
  hits: number;
  misses: number;
  evictions: number;
}

export interface HighlighterEngineAdapter {
  tokenize(
    code: string,
    options: { lang: Lang; themeName: SupportedHighlightThemeName; tokenizeMaxLineLength?: number }
  ): HighlightToken[][] | null;
  isReady(): boolean;
  ensureReady(themeName: SupportedHighlightThemeName): Promise<boolean>;
}

const DEFAULT_CACHE_CAPACITY = 160;
const DEFAULT_MAX_LINE_LENGTH = 2000;
const DEFAULT_MAX_CODE_CHARS = 150_000;

const SPECIAL_FILENAME_TO_LANG: Readonly<Record<string, Lang>> = {
  dockerfile: 'dockerfile', containerfile: 'dockerfile', makefile: 'make', gnumakefile: 'make',
  justfile: 'just', codeowners: 'codeowners', cmakelists: 'cmake', 'cmakelists.txt': 'cmake',
  '.env': 'dotenv', '.env.local': 'dotenv', '.env.development': 'dotenv',
  '.env.production': 'dotenv', '.env.example': 'dotenv', '.gitignore': 'ini',
  '.gitattributes': 'ini', '.editorconfig': 'ini', 'cargo.lock': 'toml', 'cargo.toml': 'toml',
  'go.mod': 'go', gemfile: 'ruby', rakefile: 'ruby', jenkinsfile: 'groovy', vagrantfile: 'ruby',
};

const EXT_TO_LANG: Readonly<Record<string, Lang>> = {
  ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'tsx',
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'jsx',
  rs: 'rust', py: 'python', pyi: 'python', pyw: 'python',
  json: 'json', jsonc: 'jsonc', json5: 'json5', jsonl: 'jsonl',
  yaml: 'yaml', yml: 'yaml', toml: 'toml',
  css: 'css', pcss: 'postcss', scss: 'scss', sass: 'sass', less: 'less',
  html: 'html', htm: 'html', xml: 'xml', svg: 'xml', sql: 'sql',
  sh: 'bash', bash: 'bash', zsh: 'zsh', fish: 'fish',
  ps1: 'powershell', psm1: 'powershell', psd1: 'powershell', pwsh: 'powershell',
  bat: 'bat', cmd: 'bat', md: 'markdown', markdown: 'markdown', mdx: 'mdx',
  go: 'go', c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hxx: 'cpp', hh: 'cpp',
  cs: 'csharp', java: 'java', kt: 'kotlin', kts: 'kotlin', swift: 'swift',
  rb: 'ruby', php: 'php', lua: 'lua', zig: 'zig', zon: 'zig', dart: 'dart',
  scala: 'scala', sc: 'scala', ex: 'elixir', exs: 'elixir', erl: 'erlang',
  hs: 'haskell', ml: 'ocaml', mli: 'ocaml', clj: 'clojure', cljs: 'clojure',
  graphql: 'graphql', gql: 'graphql', prisma: 'prisma', proto: 'proto',
  tf: 'terraform', tfvars: 'terraform', hcl: 'hcl', ini: 'ini', properties: 'ini',
  csv: 'csv', tsv: 'tsv', diff: 'diff', patch: 'diff',
  vue: 'vue', svelte: 'svelte', astro: 'astro', mermaid: 'mermaid', mmd: 'mermaid',
  wat: 'wat', wgsl: 'wgsl', nix: 'nix', r: 'r', txt: 'plaintext', log: 'log',
};

const LANG_ALIAS_MAP: Readonly<Record<string, Lang>> = {
  ts: 'typescript', tsx: 'tsx', js: 'javascript', jsx: 'jsx', py: 'python', rs: 'rust',
  sh: 'bash', shell: 'bash', shellscript: 'bash', zsh: 'zsh', ps: 'powershell', pwsh: 'powershell',
  md: 'markdown', yml: 'yaml', 'c++': 'cpp', cpp: 'cpp', 'c#': 'csharp', cs: 'csharp',
  golang: 'go', rb: 'ruby', kt: 'kotlin', docker: 'dockerfile', makefile: 'make',
  text: 'plaintext', txt: 'plaintext', plain: 'plaintext',
};

const THEME_LOADERS: Readonly<Record<SupportedHighlightThemeName, () => Promise<Theme>>> = {
  'pierre-dark': async () => (await import('@pierre/highlights/themes/pierre-dark')).default,
  'pierre-light': async () => (await import('@pierre/highlights/themes/pierre-light')).default,
  'tokyo-night': async () => (await import('@pierre/highlights/themes/tokyo-night')).default,
  'catppuccin-mocha': async () =>
    (await import('@pierre/highlights/themes/catppuccin-mocha')).default,
  nord: async () => (await import('@pierre/highlights/themes/nord')).default,
  dracula: async () => (await import('@pierre/highlights/themes/dracula')).default,
  'solarized-light': async () =>
    (await import('@pierre/highlights/themes/solarized-light')).default,
  'catppuccin-latte': async () =>
    (await import('@pierre/highlights/themes/catppuccin-latte')).default,
  'github-light': async () => (await import('@pierre/highlights/themes/github-light')).default,
  'github-dark': async () => (await import('@pierre/highlights/themes/github-dark')).default,
};

export function resolveHighlightThemeName(
  appearance: HighlightAppearance = 'dark',
  override?: SupportedHighlightThemeName
): SupportedHighlightThemeName {
  if (override && override in THEME_LOADERS) {
    return override;
  }
  return appearance === 'light' ? 'pierre-light' : 'pierre-dark';
}

export function detectHighlightLanguage(
  filePath?: string | null,
  explicitLang?: string | null
): Lang {
  if (explicitLang) {
    const cleaned = explicitLang.trim().toLowerCase().replace(/^language-/, '');
    const mapped = LANG_ALIAS_MAP[cleaned];
    if (mapped) return mapped;
    if (isSupportedLanguage(cleaned)) return cleaned as Lang;
    if (EXT_TO_LANG[cleaned]) return EXT_TO_LANG[cleaned];
  }

  if (filePath) {
    const normalized = filePath.replace(/\\/g, '/').trim();
    const baseName = normalized.split('/').pop()?.toLowerCase() ?? '';
    if (baseName in SPECIAL_FILENAME_TO_LANG) {
      return SPECIAL_FILENAME_TO_LANG[baseName];
    }
    const dotIdx = baseName.lastIndexOf('.');
    if (dotIdx >= 0 && dotIdx < baseName.length - 1) {
      const ext = baseName.slice(dotIdx + 1);
      if (ext in EXT_TO_LANG) {
        return EXT_TO_LANG[ext];
      }
      if (isSupportedLanguage(ext)) {
        return ext as Lang;
      }
    }
  }

  return 'plaintext';
}

export function createPlainTextTokens(code: string): HighlightToken[][] {
  return code.split(/\r?\n/).map((line) => (line.length > 0 ? [{ content: line }] : []));
}

function hashCodeKey(str: string): string {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${str.length}:${(h >>> 0).toString(36)}`;
}

class HighlightsLruCache {
  private readonly map = new Map<string, HighlightToken[][]>();
  private hits = 0;
  private misses = 0;
  private evictions = 0;

  constructor(private readonly capacity: number) {}

  get(key: string): HighlightToken[][] | null {
    const entry = this.map.get(key);
    if (!entry) {
      this.misses += 1;
      return null;
    }
    this.map.delete(key);
    this.map.set(key, entry);
    this.hits += 1;
    return entry;
  }

  set(key: string, value: HighlightToken[][]): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.capacity) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) {
        this.map.delete(oldestKey);
        this.evictions += 1;
      }
    }
    this.map.set(key, value);
  }

  stats(): HighlighterCacheStats {
    return {
      size: this.map.size,
      capacity: this.capacity,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
    };
  }

  clear(): void {
    this.map.clear();
    this.hits = 0;
    this.misses = 0;
    this.evictions = 0;
  }
}

let defaultHighlighter: Highlighter | null = null;
let initPromise: Promise<Highlighter | null> | null = null;
const loadedThemes = new Map<SupportedHighlightThemeName, Theme>();
const tokenCache = new HighlightsLruCache(DEFAULT_CACHE_CAPACITY);

function mapThemedTokens(rows: ThemedToken[][]): HighlightToken[][] {
  return rows.map((row) =>
    row.map((token) => ({
      content: token.content,
      ...(token.color ? { color: token.color } : {}),
      ...(token.fontStyle ? { fontStyle: token.fontStyle } : {}),
    }))
  );
}

const defaultAdapter: HighlighterEngineAdapter = {
  isReady() {
    return defaultHighlighter !== null;
  },
  async ensureReady(themeName) {
    try {
      if (!defaultHighlighter) {
        if (!initPromise) {
          initPromise = Promise.resolve()
            .then(() => createHighlighter())
            .catch(() => null);
        }
        defaultHighlighter = await initPromise;
      }
      if (!defaultHighlighter) return false;
      if (!loadedThemes.has(themeName)) {
        const theme = await THEME_LOADERS[themeName]();
        loadedThemes.set(themeName, theme);
      }
      return true;
    } catch {
      return false;
    }
  },
  tokenize(code, { lang, themeName, tokenizeMaxLineLength }) {
    const theme = loadedThemes.get(themeName);
    if (!defaultHighlighter || !theme) return null;
    try {
      const result = defaultHighlighter.codeToTokens(code, {
        lang,
        theme,
        tokenizeMaxLineLength: tokenizeMaxLineLength ?? DEFAULT_MAX_LINE_LENGTH,
      });
      return mapThemedTokens(result.tokens);
    } catch {
      return null;
    }
  },
};

let activeAdapter: HighlighterEngineAdapter = defaultAdapter;

export function setHighlighterAdapterForTests(adapter: HighlighterEngineAdapter | null): void {
  activeAdapter = adapter ?? defaultAdapter;
  tokenCache.clear();
}

export function getHighlighterCacheStats(): HighlighterCacheStats {
  return tokenCache.stats();
}

export function resetHighlighterCache(): void {
  tokenCache.clear();
}

export function highlightCodeSync(
  code: string,
  options: HighlightCodeOptions = {}
): HighlightedCodeResult {
  const lang = detectHighlightLanguage(options.filePath, options.lang);
  const themeName = resolveHighlightThemeName(options.appearance, options.themeName);
  const maxChars = options.maxCodeChars ?? DEFAULT_MAX_CODE_CHARS;

  if (lang === 'plaintext' || code.length === 0 || code.length > maxChars) {
    return {
      lang,
      themeName,
      lines: createPlainTextTokens(code),
      engine: 'fallback',
      cached: false,
    };
  }

  const cacheKey = `${themeName}|${lang}|${hashCodeKey(code)}`;
  const cached = tokenCache.get(cacheKey);
  if (cached) {
    return {
      lang,
      themeName,
      lines: cached,
      engine: 'highlights',
      cached: true,
    };
  }

  if (activeAdapter.isReady()) {
    const tokenized = activeAdapter.tokenize(code, {
      lang,
      themeName,
      tokenizeMaxLineLength: options.tokenizeMaxLineLength ?? DEFAULT_MAX_LINE_LENGTH,
    });
    if (tokenized) {
      tokenCache.set(cacheKey, tokenized);
      return {
        lang,
        themeName,
        lines: tokenized,
        engine: 'highlights',
        cached: false,
      };
    }
  }

  return {
    lang,
    themeName,
    lines: createPlainTextTokens(code),
    engine: 'fallback',
    cached: false,
  };
}

export async function highlightCode(
  code: string,
  options: HighlightCodeOptions = {}
): Promise<HighlightedCodeResult> {
  const lang = detectHighlightLanguage(options.filePath, options.lang);
  const themeName = resolveHighlightThemeName(options.appearance, options.themeName);
  const maxChars = options.maxCodeChars ?? DEFAULT_MAX_CODE_CHARS;

  if (lang === 'plaintext' || code.length === 0 || code.length > maxChars) {
    return {
      lang,
      themeName,
      lines: createPlainTextTokens(code),
      engine: 'fallback',
      cached: false,
    };
  }

  const cacheKey = `${themeName}|${lang}|${hashCodeKey(code)}`;
  const cached = tokenCache.get(cacheKey);
  if (cached) {
    return {
      lang,
      themeName,
      lines: cached,
      engine: 'highlights',
      cached: true,
    };
  }

  const ready = await activeAdapter.ensureReady(themeName);
  if (!ready) {
    return {
      lang,
      themeName,
      lines: createPlainTextTokens(code),
      engine: 'fallback',
      cached: false,
    };
  }

  const tokenized = activeAdapter.tokenize(code, {
    lang,
    themeName,
    tokenizeMaxLineLength: options.tokenizeMaxLineLength ?? DEFAULT_MAX_LINE_LENGTH,
  });
  if (!tokenized) {
    return {
      lang,
      themeName,
      lines: createPlainTextTokens(code),
      engine: 'fallback',
      cached: false,
    };
  }

  tokenCache.set(cacheKey, tokenized);
  return {
    lang,
    themeName,
    lines: tokenized,
    engine: 'highlights',
    cached: false,
  };
}

export function getSupportedExtensionCount(): number {
  return Object.keys(EXT_TO_LANG).length;
}
