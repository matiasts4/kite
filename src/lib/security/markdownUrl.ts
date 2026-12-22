const BLOCKED_URL_SCHEMES = new Set(['javascript', 'vbscript', 'data', 'blob']);
const ALLOWED_URL_SCHEMES = new Set(['http', 'https', 'mailto', 'sidecar', 'file']);

export const FILE_EXT_GROUP =
  'tsx|ts|mts|cts|jsx|json|jsonc|jsonl|ndjson|js|mjs|cjs|mdx|md|rs|toml|css|scss|sass|less|html|htm|py|go|ya?ml|sh|bash|zsh|ps1|psm1|bat|cmd|sql|xml|env|log|txt|csv|tsv|lock|ini|cfg|conf|vue|svelte|astro|kt|kts|java|c|cc|cpp|cxx|h|hpp|cs|rb|php|swift|dart|zig|lua|ex|exs|nix|tf|hcl|proto|graphql|gql|prisma|patch|diff|wasm|map|png|jpe?g|gif|webp|svg|ico|bmp|tiff?|avif|pdf|mp4|m4v|webm|mov|ogv|mkv|avi|mp3|wav|ogg|oga|opus|m4a|aac|flac';

export const BARE_FILE_EXT_REGEX = new RegExp(
  `^[a-zA-Z0-9_.-]+\\.(?:${FILE_EXT_GROUP})(?::\\d+(?::\\d+)?)?$`,
  'i',
);

/**
 * Strict URL allowlist for markdown links/images: strips ASCII control characters,
 * blocks dangerous schemes (`javascript:`, `vbscript:`, `data:`, `blob:`), and permits
 * safe web/app schemes, fragments, relative paths, and Windows drive paths.
 */
export function safeMarkdownUrlTransform(url: string): string {
  if (typeof url !== 'string') return '';
  const cleaned = url.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (!cleaned) return '';
  if (cleaned.startsWith('#')) return cleaned;
  if (/^[a-zA-Z]:[\\/]/.test(cleaned)) return cleaned;
  if (cleaned.startsWith('./') || cleaned.startsWith('../') || cleaned.startsWith('/')) {
    return cleaned;
  }
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(cleaned);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (BLOCKED_URL_SCHEMES.has(scheme)) return '';
    if (ALLOWED_URL_SCHEMES.has(scheme)) return cleaned;
    if (BARE_FILE_EXT_REGEX.test(cleaned)) return cleaned;
    return '';
  }
  return cleaned;
}
