import { getAppLocale, type AppLocale } from '../../../lib/i18n/core';

export type ChatErrorCategory =
  | 'network_lost'
  | 'provider_unavailable'
  | 'stream_interrupted'
  | 'quota_limit'
  | 'auth_required'
  | 'generic';

export interface TranslateChatErrorInput {
  rawMessage: string;
  title?: string | null;
  kind?: string | null;
  provider?: string | null;
  locale?: AppLocale;
}

export interface TranslatedChatError {
  category: ChatErrorCategory;
  headline: string;
  summary: string;
  rawDetail: string;
  isTranslated: boolean;
  canRetry: boolean;
  tone: 'network' | 'warning' | 'error';
}

const NETWORK_LOST_PATTERNS = [
  /\bdial tcp\b/i,
  /\bno such host\b/i,
  /\bnetwork is unreachable\b/i,
  /\bconnection reset(?:\s+by\s+peer)?\b/i,
  /\bconnection refused\b/i,
  /\bforcibly closed by the remote host\b/i,
  /\bwsarecv\b|\bwsasend\b/i,
  /\beconnreset\b|\beconnrefused\b|\betimedout\b|\benetunreach\b|\behostunreach\b|\benotfound\b/i,
  /\berr_internet_disconnected\b|\berr_network_changed\b|\berr_connection_/i,
  /\b(?:failed to fetch|fetch failed)\b/i,
  /\bclient\.timeout\b|\bcontext deadline exceeded\b|\bi\/o timeout\b|\btls handshake timeout\b/i,
  /\brequest failed:\s*(?:post|get)\b/i,
  /\bsocket hang up\b|\bbroken pipe\b|\bunexpected eof\b/i,
  /\bapi error\s*\(attempt\s*\d+\)[\s\S]*?(?:timeout|eof|reset|refused|unreachable|dns|lookup)/i,
  /\bdns\b.*\b(?:lookup|failed|error)\b/i,
];

const PROVIDER_UNAVAILABLE_PATTERNS = [
  /\bunavailable\s*\(\s*code\s*503\s*\)/i,
  /\bhttp\s*50[234]\b|\bstatus(?:\s+code)?\s*[:=]?\s*50[234]\b/i,
  /\b502\s+bad\s+gateway\b|\b503\s+service\s+unavailable\b|\b504\s+gateway\s+timeout\b/i,
  /\b(?:service|server|backend)\s+(?:is\s+)?temporarily\s+unavailable\b/i,
  /\bupstream connect error\b|\boverloaded_error\b/i,
  /\bcode\s*=\s*unavailable\b/i,
];

const STREAM_INTERRUPTED_PATTERNS = [
  /\bthe stream was interrupted\b/i,
  /\bstream (?:closed|ended|terminated) unexpectedly\b/i,
  /\btransport error\b/i,
  /\brpc error:\s*code\s*=\s*(?:canceled|unavailable|deadlineexceeded|internal)\b/i,
  /\bincomplete chunked\b|\bhttp2:\s*client connection lost\b|\bgoaway\b/i,
];

const CRYPTIC_TECHNICAL_HINT =
  /(?:https?:\/\/|code\s*=\s*\w+|attempt\s+\d+|exit\s+code|rpc error|stack trace|error\s*\(\s*code\s+\d+\s*\)|\{["'](?:error|code|status)["'])/i;

export function classifyChatErrorCategory(
  rawMessage: string,
  kind?: string | null,
): ChatErrorCategory {
  if (kind === 'usageLimit') return 'quota_limit';
  if (kind === 'authRequired') return 'auth_required';
  const text = rawMessage.trim();
  if (kind === 'networkError') {
    if (PROVIDER_UNAVAILABLE_PATTERNS.some((re) => re.test(text))) {
      return 'provider_unavailable';
    }
    if (STREAM_INTERRUPTED_PATTERNS.some((re) => re.test(text))) {
      return 'stream_interrupted';
    }
    return 'network_lost';
  }
  if (!text) return 'generic';
  if (NETWORK_LOST_PATTERNS.some((re) => re.test(text))) return 'network_lost';
  if (PROVIDER_UNAVAILABLE_PATTERNS.some((re) => re.test(text))) return 'provider_unavailable';
  if (STREAM_INTERRUPTED_PATTERNS.some((re) => re.test(text))) return 'stream_interrupted';
  const lower = text.toLowerCase();
  if (
    lower.includes('resource_exhausted') ||
    lower.includes('rate limit') ||
    lower.includes('usage limit')
  ) {
    return 'quota_limit';
  }
  if (
    lower.includes('authentication required') ||
    lower.includes('not authenticated') ||
    lower.includes('unauthorized')
  ) {
    return 'auth_required';
  }
  return 'generic';
}

export function isNetworkRelatedError(rawMessage: string, kind?: string | null): boolean {
  const category = classifyChatErrorCategory(rawMessage, kind);
  return (
    category === 'network_lost' ||
    category === 'provider_unavailable' ||
    category === 'stream_interrupted'
  );
}

export function translateChatError({
  rawMessage,
  title,
  kind,
  locale = getAppLocale(),
}: TranslateChatErrorInput): TranslatedChatError {
  const cleaned = rawMessage.trim();
  const category = classifyChatErrorCategory(cleaned, kind);
  const isEs = locale === 'es';

  if (category === 'network_lost') {
    return {
      category,
      headline: isEs ? 'Se perdió la conexión' : 'Connection interrupted',
      summary: isEs
        ? 'La conexión se cortó mientras el agente respondía. Comprueba tu acceso a internet e inténtalo de nuevo.'
        : 'The connection dropped while waiting for the agent. Check your internet connection and retry.',
      rawDetail: cleaned,
      isTranslated: true,
      canRetry: true,
      tone: 'network',
    };
  }

  if (category === 'provider_unavailable') {
    return {
      category,
      headline: isEs ? 'Servicio temporalmente no disponible' : 'Service temporarily unavailable',
      summary: isEs
        ? 'El proveedor del modelo no responde o está saturado en este momento. Espera unos segundos y vuelve a intentarlo.'
        : 'The model service is temporarily unreachable or overloaded. Wait a moment and try again.',
      rawDetail: cleaned,
      isTranslated: true,
      canRetry: true,
      tone: 'network',
    };
  }

  if (category === 'stream_interrupted') {
    return {
      category,
      headline: isEs ? 'Se interrumpió la respuesta' : 'Response stream interrupted',
      summary: isEs
        ? 'La transmisión del agente se cerró antes de completarse. Tu conversación sigue intacta; puedes reintentar.'
        : 'The live response stream closed before finishing. Your conversation is intact — retry to continue.',
      rawDetail: cleaned,
      isTranslated: true,
      canRetry: true,
      tone: 'network',
    };
  }

  if (category === 'quota_limit') {
    return {
      category,
      headline: title?.trim() || (isEs ? 'Límite de cuota alcanzado' : 'Usage limit reached'),
      summary: cleaned,
      rawDetail: cleaned,
      isTranslated: false,
      canRetry: true,
      tone: 'warning',
    };
  }

  if (category === 'auth_required') {
    return {
      category,
      headline: title?.trim() || (isEs ? 'Inicio de sesión requerido' : 'Sign in required'),
      summary: cleaned,
      rawDetail: cleaned,
      isTranslated: false,
      canRetry: false,
      tone: 'warning',
    };
  }

  const looksCryptic = cleaned.length > 220 || CRYPTIC_TECHNICAL_HINT.test(cleaned);
  return {
    category: 'generic',
    headline: title?.trim() || (isEs ? 'Error al ejecutar el turno' : 'Turn execution failed'),
    summary: looksCryptic
      ? isEs
        ? 'El agente encontró un error técnico inesperado. Puedes revisar los detalles técnicos o reintentar.'
        : 'The agent hit an unexpected technical error. Inspect technical details or retry the turn.'
      : cleaned,
    rawDetail: cleaned,
    isTranslated: looksCryptic,
    canRetry: true,
    tone: 'error',
  };
}
