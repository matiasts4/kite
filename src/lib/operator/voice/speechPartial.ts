// Already transcribed speech stays on screen. A new chunk is only the unstable tail.

const PARTIAL_EDGE_PUNCT_RE =
  /^[\s.,;:!?¡¿"'“”‘’()[\]…—–-]+|[\s.,;:!?¡¿"'“”‘’()[\]…—–-]+$/g;

function normalizePartialWord(word: string): string {
  return word.replace(PARTIAL_EDGE_PUNCT_RE, '').toLowerCase();
}

function normalizePunctuationSpacing(text: string): string {
  return text
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/([^\s])\s+([,.;:!?…)\]])/g, '$1$2');
}

interface IndexedWord {
  norm: string;
  wordIdx: number;
}

function extractContentWords(words: string[]): IndexedWord[] {
  const out: IndexedWord[] = [];
  for (let i = 0; i < words.length; i += 1) {
    const norm = normalizePartialWord(words[i]);
    if (norm.length > 0) {
      out.push({ norm, wordIdx: i });
    }
  }
  return out;
}

function contentSlicesEqual(a: IndexedWord[], b: IndexedWord[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].norm !== b[i].norm) return false;
  }
  return true;
}

function isRevisedFullUtterance(
  headContent: IndexedWord[],
  tailContent: IndexedWord[]
): boolean {
  if (headContent.length < 6 || tailContent.length < Math.floor(headContent.length * 0.8)) {
    return false;
  }
  const openingMatch =
    headContent[0].norm === tailContent[0].norm &&
    headContent[1].norm === tailContent[1].norm &&
    headContent[2].norm === tailContent[2].norm;
  if (!openingMatch) return false;

  const tailCounts = new Map<string, number>();
  for (const item of tailContent) {
    tailCounts.set(item.norm, (tailCounts.get(item.norm) ?? 0) + 1);
  }
  let matched = 0;
  for (const item of headContent) {
    const rem = tailCounts.get(item.norm) ?? 0;
    if (rem > 0) {
      matched += 1;
      tailCounts.set(item.norm, rem - 1);
    }
  }
  return matched / headContent.length >= 0.8;
}

export function joinSpeechPartial(stable: string, interim: string): string {
  const head = normalizePunctuationSpacing(stable);
  const tail = normalizePunctuationSpacing(interim);
  if (!head) return tail;
  if (!tail) return head;
  if (tail.startsWith(head)) return tail;
  if (head.endsWith(tail)) return head;

  const headWords = head.split(/\s+/);
  const tailWords = tail.split(/\s+/);
  const headContent = extractContentWords(headWords);
  const tailContent = extractContentWords(tailWords);

  if (
    headContent.length > 0 &&
    tailContent.length >= headContent.length &&
    contentSlicesEqual(headContent, tailContent.slice(0, headContent.length))
  ) {
    if (tailContent.length === headContent.length) return head;
    const nextIdx = tailContent[headContent.length - 1].wordIdx + 1;
    const suffix = tailWords.slice(nextIdx).join(' ').trim();
    return suffix ? `${head} ${suffix}` : head;
  }

  const maxWords = Math.min(headContent.length, tailContent.length);
  for (let size = maxWords; size > 0; size -= 1) {
    const headSlice = headContent.slice(headContent.length - size);
    const tailSlice = tailContent.slice(0, size);
    if (contentSlicesEqual(headSlice, tailSlice)) {
      if (tailContent.length === size) return head;
      const nextIdx = tailContent[size - 1].wordIdx + 1;
      const suffix = tailWords.slice(nextIdx).join(' ').trim();
      return suffix ? `${head} ${suffix}` : head;
    }
  }

  if (
    headContent.length > tailContent.length &&
    tailContent.length > 0 &&
    contentSlicesEqual(headContent.slice(0, tailContent.length), tailContent)
  ) {
    return head;
  }

  if (isRevisedFullUtterance(headContent, tailContent)) {
    return tail;
  }

  const max = Math.min(head.length, tail.length);
  for (let size = max; size > 0; size -= 1) {
    if (head.slice(-size) !== tail.slice(0, size)) continue;
    const before = size === head.length ? '' : head[head.length - size - 1];
    const after = size === tail.length ? '' : tail[size];
    const boundary = (ch: string) => ch === '' || /\s/.test(ch);
    if (!boundary(before) || !boundary(after)) continue;
    return `${head}${tail.slice(size)}`.replace(/\s+/g, ' ').trim();
  }
  return `${head} ${tail}`;
}

export interface LiveTranscriptStabilizerOptions {
  /** Number of trailing words kept mutable while earlier prefix words lock monotonically. */
  mutableTailWords?: number;
  /** Number of consecutive consistent updates before promoting words beyond the trailing tail. */
  agreementCount?: number;
}

/**
 * Stabilizes live streaming STT hypotheses so already-shown earlier words lock
 * monotonically instead of being rewritten backwards when remote STT revises
 * punctuation, filler words, or wording several words back.
 */
export class LiveTranscriptStabilizer {
  private readonly mutableTailWords: number;
  private readonly agreementCount: number;
  private lockedWords: string[] = [];
  private prevTailWords: string[] = [];
  private displayed = '';

  constructor(options: LiveTranscriptStabilizerOptions = {}) {
    this.mutableTailWords = Math.max(1, options.mutableTailWords ?? 3);
    this.agreementCount = Math.max(1, options.agreementCount ?? 2);
  }

  public getDisplayed(): string {
    return this.displayed;
  }

  public pushPartial(rawText: string): string {
    const clean = normalizePunctuationSpacing(rawText || '');
    if (!clean) return this.displayed;

    const incomingWords = clean.split(/\s+/);
    const candidateTail = this.alignIncomingAfterLocked(incomingWords);
    if (candidateTail.length === 0) {
      return this.displayed;
    }

    let agreedLen = 0;
    if (this.agreementCount <= 1) {
      agreedLen = candidateTail.length;
    } else {
      const limit = Math.min(this.prevTailWords.length, candidateTail.length);
      while (
        agreedLen < limit &&
        normalizePartialWord(this.prevTailWords[agreedLen]) ===
          normalizePartialWord(candidateTail[agreedLen])
      ) {
        agreedLen += 1;
      }
    }

    const promoteCount = Math.max(
      0,
      Math.min(agreedLen, candidateTail.length - this.mutableTailWords)
    );
    if (promoteCount > 0) {
      const sourceForLock =
        this.agreementCount <= 1 ? candidateTail : this.prevTailWords;
      this.lockedWords.push(...sourceForLock.slice(0, promoteCount));
    }

    const mutableTail = candidateTail.slice(promoteCount);
    this.prevTailWords = mutableTail;
    this.displayed = [...this.lockedWords, ...mutableTail].join(' ');
    return this.displayed;
  }

  public pushFinal(rawText: string): string {
    const clean = normalizePunctuationSpacing(rawText || '');
    if (!clean) return this.displayed;

    const incomingWords = clean.split(/\s+/);
    const candidateTail = this.alignIncomingAfterLocked(incomingWords);
    if (candidateTail.length > 0) {
      this.lockedWords.push(...candidateTail);
    }
    this.prevTailWords = [];
    this.displayed = this.lockedWords.join(' ');
    return this.displayed;
  }

  public reset(): void {
    this.lockedWords = [];
    this.prevTailWords = [];
    this.displayed = '';
  }

  private alignIncomingAfterLocked(incomingWords: string[]): string[] {
    if (this.lockedWords.length === 0) {
      return incomingWords;
    }

    const lockedContent = extractContentWords(this.lockedWords);
    const incomingContent = extractContentWords(incomingWords);
    if (lockedContent.length === 0) {
      return incomingWords;
    }
    if (incomingContent.length === 0) {
      return [];
    }

    // Prevent transient shorter sub-prefix hypotheses from duplicating locked openings.
    const isSubPrefixOfLocked =
      incomingContent.length < lockedContent.length &&
      contentSlicesEqual(incomingContent, lockedContent.slice(0, incomingContent.length));
    if (isSubPrefixOfLocked) {
      return [];
    }

    // Case A: cumulative prefix match (allow >= 80% alignment for minor punctuation/word shifts).
    if (incomingContent.length >= lockedContent.length) {
      let matches = 0;
      for (let i = 0; i < lockedContent.length; i += 1) {
        if (lockedContent[i].norm === incomingContent[i].norm) {
          matches += 1;
        }
      }
      if (matches / lockedContent.length >= 0.8) {
        const endWordIdx = incomingContent[lockedContent.length - 1].wordIdx;
        return incomingWords.slice(endWordIdx + 1);
      }
    }

    // Case B: anchor on the last 2–3 locked content words inside a bounded window around the boundary
    // so inserted/deleted filler words or standalone punctuation never duplicate at the seam.
    const minAnchor = lockedContent.length === 1 ? 1 : 2;
    const maxAnchor = Math.min(3, lockedContent.length);
    for (let anchorLen = maxAnchor; anchorLen >= minAnchor; anchorLen -= 1) {
      const anchor = lockedContent.slice(lockedContent.length - anchorLen);
      const expectedStart = lockedContent.length - anchorLen;
      const minStart = Math.max(0, expectedStart - 5);
      const maxStart = Math.min(incomingContent.length - anchorLen, expectedStart + 5);
      for (let start = minStart; start <= maxStart; start += 1) {
        if (contentSlicesEqual(incomingContent.slice(start, start + anchorLen), anchor)) {
          const endWordIdx = incomingContent[start + anchorLen - 1].wordIdx;
          return incomingWords.slice(endWordIdx + 1);
        }
      }
    }

    // Case C: non-cumulative incremental clause overlapping the end of lockedWords.
    if (incomingContent[0].norm !== lockedContent[0].norm) {
      const maxOverlap = Math.min(4, lockedContent.length, incomingContent.length);
      for (let size = maxOverlap; size >= 1; size -= 1) {
        const lockedEnd = lockedContent.slice(lockedContent.length - size);
        const incomingStart = incomingContent.slice(0, size);
        if (contentSlicesEqual(lockedEnd, incomingStart)) {
          const endWordIdx = incomingContent[size - 1].wordIdx;
          return incomingWords.slice(endWordIdx + 1);
        }
      }
    }

    // Case D: fallback never shrinks backwards; append strictly beyond locked length.
    if (incomingContent.length > lockedContent.length) {
      const endWordIdx = incomingContent[lockedContent.length - 1].wordIdx;
      return incomingWords.slice(endWordIdx + 1);
    }
    return [];
  }
}

const SPANISH_OPEN_CLAUSE_RE =
  /(?:[,:;…]+|\.{2,}|(?<![a-záéíóúñ])(?:eh+|em+|este|mmm+|para|con|que|de|del|en|por|como|o|u|y|e|ni|si|porque|cuando|donde|aunque|sin|a|al|pero|sino|mientras|luego|despu[eé]s|adem[aá]s|entonces|o\s+sea|es\s+decir|bueno|pues|digamos|quiero|necesito|abre|abrir|cierra|cerrar|lanza|lanzar|delega|delegar|dile|p[aá]sale))(?![a-záéíóúñ])\s*$/i;

/**
 * Returns true when a partial Spanish utterance ends in an open connector,
 * hesitation, preposition, conjunction, or trailing continuation punctuation
 * (comma, ellipsis) indicating the speaker has not finished their thought.
 */
export function isSpanishOpenClause(text: string): boolean {
  const clean = (text || '').trim();
  if (!clean) return false;
  return SPANISH_OPEN_CLAUSE_RE.test(clean);
}

export interface SpeculativePreCaptureOptions<T> {
  stabilityMs?: number;
  ttlMs?: number;
  minChars?: number;
  onStable: (partial: string) => Promise<T | null> | T | null;
}

/**
 * Speculatively pre-captures turn context and warms caches once a partial STT
 * transcript stays unchanged for >250ms, cancelling cleanly if speech continues.
 */
export class SpeculativePartialPreCapture<T = unknown> {
  private readonly stabilityMs: number;
  private readonly ttlMs: number;
  private readonly minChars: number;
  private readonly onStable: (partial: string) => Promise<T | null> | T | null;

  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastPartial = '';
  private epoch = 0;
  private cached: { partial: string; value: T; capturedAt: number } | null = null;

  constructor(options: SpeculativePreCaptureOptions<T>) {
    this.stabilityMs = options.stabilityMs ?? 250;
    this.ttlMs = options.ttlMs ?? 4000;
    this.minChars = options.minChars ?? 4;
    this.onStable = options.onStable;
  }

  public update(partial: string): void {
    const clean = (partial || '').trim();
    if (clean === this.lastPartial) return;
    this.lastPartial = clean;
    this.epoch += 1;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.cached = null;
    if (clean.length < this.minChars) return;

    const myEpoch = this.epoch;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (myEpoch !== this.epoch) return;
      void Promise.resolve(this.onStable(clean))
        .then((value) => {
          if (myEpoch !== this.epoch || value === null || value === undefined) return;
          this.cached = {
            partial: clean,
            value,
            capturedAt: Date.now(),
          };
        })
        .catch(() => {
          // Ignore speculative pre-capture errors; regular capture path runs on turn submit.
        });
    }, this.stabilityMs);
  }

  public consume(finalText: string, nowMs: number = Date.now()): T | null {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.epoch += 1;
    const snap = this.cached;
    this.cached = null;
    this.lastPartial = '';
    if (!snap) return null;
    if (nowMs - snap.capturedAt > this.ttlMs) return null;

    const normFinal = (finalText || '').trim().toLowerCase();
    const normPartial = snap.partial.toLowerCase();
    if (!normFinal) return null;
    if (
      normFinal === normPartial ||
      normFinal.startsWith(normPartial) ||
      normPartial.startsWith(normFinal)
    ) {
      return snap.value;
    }
    return null;
  }

  public reset(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.epoch += 1;
    this.lastPartial = '';
    this.cached = null;
  }
}
