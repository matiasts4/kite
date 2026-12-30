import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  Columns2,
  Copy,
  Eye,
  Flame,
  Info,
  Lightbulb,
  MessageSquarePlus,
  Pencil,
  type LucideIcon,
} from 'lucide-react';
import {
  highlightCode,
  highlightCodeSync,
  type HighlightAppearance,
  type HighlightToken,
  type SupportedHighlightThemeName,
} from './ShikiCodeHighlighter';
import { FilePathCopyTrigger } from '../views/files/FilePathCopyTrigger';
import './pro-editor.css';

export type MarkdownViewMode = 'edit' | 'split' | 'preview';
export type MarkdownAlertType = 'NOTE' | 'TIP' | 'IMPORTANT' | 'WARNING' | 'CAUTION';

export interface MarkdownAddToChatPayload {
  text: string;
  sourcePath?: string;
  mode: MarkdownViewMode;
}

export interface ProMarkdownSurfaceProps {
  value?: string;
  defaultValue?: string;
  onChange?: (nextValue: string) => void;
  sourcePath?: string;
  mode?: MarkdownViewMode;
  defaultMode?: MarkdownViewMode;
  onModeChange?: (mode: MarkdownViewMode) => void;
  appearance?: HighlightAppearance;
  themeName?: SupportedHighlightThemeName;
  resolveImageSrc?: (rawSrc: string, sourcePath?: string) => string | undefined | null;
  onAddToChat?: (payload: MarkdownAddToChatPayload) => void;
  onRevealInExplorer?: (path: string) => void;
  readOnly?: boolean;
  className?: string;
  placeholder?: string;
}

const ALERT_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]*\r?\n|[ \t]+|$)/i;
const EXTERNAL_IMG_RE = /^(?:https?:\/\/|data:image\/|blob:)/i;
const UNSAFE_URL_RE = /^\s*(?:javascript|vbscript|data:(?!image\/))/i;

const ALERT_META: Readonly<
  Record<MarkdownAlertType, { label: string; Icon: LucideIcon }>
> = {
  NOTE: { label: 'Note', Icon: Info },
  TIP: { label: 'Tip', Icon: Lightbulb },
  IMPORTANT: { label: 'Important', Icon: AlertCircle },
  WARNING: { label: 'Warning', Icon: AlertTriangle },
  CAUTION: { label: 'Caution', Icon: Flame },
};

function extractAlertFromChildren(
  children: React.ReactNode
): { alertType: MarkdownAlertType | null; content: React.ReactNode } {
  const nodes = React.Children.toArray(children);
  const firstElIdx = nodes.findIndex((node) => React.isValidElement(node) && node.type === 'p');
  if (firstElIdx === -1) {
    return { alertType: null, content: children };
  }

  const firstParagraph = nodes[firstElIdx] as React.ReactElement<{ children?: React.ReactNode }>;
  const pChildren = React.Children.toArray(firstParagraph.props.children);
  if (pChildren.length === 0 || typeof pChildren[0] !== 'string') {
    return { alertType: null, content: children };
  }

  const match = ALERT_RE.exec(pChildren[0]);
  if (!match) {
    return { alertType: null, content: children };
  }

  const alertType = match[1].toUpperCase() as MarkdownAlertType;
  const remainder = pChildren[0].slice(match[0].length);
  const nextPChildren = remainder ? [remainder, ...pChildren.slice(1)] : pChildren.slice(1);
  const nextNodes = [...nodes];
  if (nextPChildren.length > 0) {
    nextNodes[firstElIdx] = React.cloneElement(firstParagraph, undefined, ...nextPChildren);
  } else {
    nextNodes.splice(firstElIdx, 1);
  }

  return { alertType, content: nextNodes };
}

interface HighlightedFenceProps {
  code: string;
  lang: string;
  appearance: HighlightAppearance;
  themeName?: SupportedHighlightThemeName;
}

const HighlightedFence: React.FC<HighlightedFenceProps> = ({
  code,
  lang,
  appearance,
  themeName,
}) => {
  const [copied, setCopied] = useState(false);
  const [lines, setLines] = useState<HighlightToken[][]>(
    () => highlightCodeSync(code, { lang, appearance, themeName }).lines
  );

  useEffect(() => {
    let cancelled = false;
    const syncRes = highlightCodeSync(code, { lang, appearance, themeName });
    setLines(syncRes.lines);
    if (syncRes.engine === 'highlights') return;

    void highlightCode(code, { lang, appearance, themeName }).then((res) => {
      if (!cancelled) {
        setLines(res.lines);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [code, lang, appearance, themeName]);

  const handleCopy = useCallback(() => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(code);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }, [code]);

  return (
    <div className="pro-md-codeblock" data-lang={lang || 'text'}>
      <div className="pro-md-codeblock__header">
        <span className="pro-md-codeblock__lang">{lang || 'text'}</span>
        <button
          type="button"
          className="pro-md-copy-btn"
          onClick={handleCopy}
          aria-label="Copy code block"
        >
          {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="pro-md-codeblock__pre">
        <code>
          {lines.map((row, rIdx) => (
            <div key={rIdx} className="pro-md-codeblock__line">
              {row.length === 0
                ? '\n'
                : row.map((token, tIdx) => (
                    <span
                      key={tIdx}
                      style={{
                        color: token.color,
                        fontStyle: token.fontStyle && (token.fontStyle & 1) ? 'italic' : undefined,
                        fontWeight: token.fontStyle && (token.fontStyle & 2) ? 600 : undefined,
                      }}
                    >
                      {token.content}
                    </span>
                  ))}
            </div>
          ))}
        </code>
      </pre>
    </div>
  );
};

interface SelectionState {
  text: string;
  top: number;
  left: number;
}

export const ProMarkdownSurface = React.forwardRef<HTMLDivElement, ProMarkdownSurfaceProps>(
  (
    {
      value,
      defaultValue = '',
      onChange,
      sourcePath,
      mode,
      defaultMode = 'preview',
      onModeChange,
      appearance = 'dark',
      themeName,
      resolveImageSrc,
      onAddToChat,
      onRevealInExplorer,
      readOnly = false,
      className,
      placeholder = 'Write Markdown...',
    },
    ref
  ) => {
    const [internalValue, setInternalValue] = useState(defaultValue);
    const [internalMode, setInternalMode] = useState<MarkdownViewMode>(defaultMode);
    const [selection, setSelection] = useState<SelectionState | null>(null);
    const bodyRef = useRef<HTMLDivElement | null>(null);

    const text = value !== undefined ? value : internalValue;
    const activeMode = mode !== undefined ? mode : internalMode;

    const setMode = useCallback(
      (next: MarkdownViewMode) => {
        if (mode === undefined) {
          setInternalMode(next);
        }
        onModeChange?.(next);
      },
      [mode, onModeChange]
    );

    const handleTextChange = useCallback(
      (next: string) => {
        if (value === undefined) {
          setInternalValue(next);
        }
        onChange?.(next);
      },
      [value, onChange]
    );

    const updateSelectionFromWindow = useCallback(() => {
      if (!onAddToChat || typeof window === 'undefined') {
        setSelection(null);
        return;
      }
      const container = bodyRef.current;
      const winSel = window.getSelection();
      if (!container || !winSel || winSel.isCollapsed) {
        setSelection(null);
        return;
      }
      const selectedText = winSel.toString().trim();
      if (!selectedText) {
        setSelection(null);
        return;
      }
      const anchorNode = winSel.anchorNode;
      if (anchorNode && !container.contains(anchorNode)) {
        setSelection(null);
        return;
      }
      let top = 8;
      let left = 12;
      if (winSel.rangeCount > 0) {
        const range = winSel.getRangeAt(0);
        const rect = range.getBoundingClientRect?.();
        const containerRect = container.getBoundingClientRect?.();
        if (rect && containerRect && (rect.width > 0 || rect.height > 0)) {
          top = Math.max(8, rect.top - containerRect.top - 36);
          left = Math.max(8, rect.left - containerRect.left);
        }
      }
      setSelection({ text: selectedText, top, left });
    }, [onAddToChat]);

    const handleAddToChatClick = useCallback(() => {
      if (!selection || !onAddToChat) return;
      onAddToChat({ text: selection.text, sourcePath, mode: activeMode });
      setSelection(null);
    }, [selection, onAddToChat, sourcePath, activeMode]);

    const markdownComponents = useMemo<Components>(() => {
      return {
        pre({ children }) {
          return <>{children}</>;
        },
        code({ className: codeClass, children, ...rest }) {
          const rawText = String(children ?? '').replace(/\n$/, '');
          const match = /language-([\w+#.-]+)/.exec(codeClass ?? '');
          const isBlock = Boolean(match) || rawText.includes('\n');
          if (!isBlock) {
            return (
              <code className="pro-md-inline-code" {...rest}>
                {children}
              </code>
            );
          }
          return (
            <HighlightedFence
              code={rawText}
              lang={match?.[1] ?? ''}
              appearance={appearance}
              themeName={themeName}
            />
          );
        },
        blockquote({ children }) {
          const { alertType, content } = extractAlertFromChildren(children);
          if (!alertType) {
            return <blockquote className="pro-md-quote">{children}</blockquote>;
          }
          const { label, Icon } = ALERT_META[alertType];
          return (
            <div
              className="pro-md-alert"
              data-alert-type={alertType}
              role="note"
              aria-label={label}
            >
              <div className="pro-md-alert__title">
                <Icon size={14} aria-hidden="true" />
                <span>{label}</span>
              </div>
              <div className="pro-md-alert__body">{content}</div>
            </div>
          );
        },
        img({ src, alt, ...rest }) {
          const rawSrc = typeof src === 'string' ? src.trim() : '';
          if (!rawSrc || UNSAFE_URL_RE.test(rawSrc)) {
            return <span className="pro-md-broken-img">{alt || 'Invalid image'}</span>;
          }
          let resolved = rawSrc;
          if (!EXTERNAL_IMG_RE.test(rawSrc) && resolveImageSrc) {
            resolved = resolveImageSrc(rawSrc, sourcePath) ?? rawSrc;
          }
          return (
            <img
              className="pro-md-img"
              src={resolved}
              data-raw-src={rawSrc}
              alt={alt ?? ''}
              {...rest}
            />
          );
        },
      };
    }, [appearance, themeName, resolveImageSrc, sourcePath]);

    const modes: Array<{ id: MarkdownViewMode; label: string; Icon: LucideIcon }> = [
      { id: 'edit', label: 'Edit', Icon: Pencil },
      { id: 'split', label: 'Split', Icon: Columns2 },
      { id: 'preview', label: 'Preview', Icon: Eye },
    ];

    return (
      <div
        ref={ref}
        className={`pro-md-surface${className ? ` ${className}` : ''}`}
        data-mode={activeMode}
      >
        <div className="pro-md-toolbar">
          <div className="pro-md-toolbar__meta">
            {sourcePath ? (
              <FilePathCopyTrigger
                path={sourcePath}
                className="pro-md-source"
                onRevealInExplorer={onRevealInExplorer}
              />
            ) : null}
          </div>
          <div className="pro-editor-segmented" role="group" aria-label="Markdown view mode">
            {modes.map(({ id, label, Icon }) => {
              const active = activeMode === id;
              return (
                <button
                  key={id}
                  type="button"
                  className={`pro-editor-segmented__btn${active ? ' is-active' : ''}`}
                  aria-pressed={active}
                  onClick={() => setMode(id)}
                >
                  <Icon size={13} aria-hidden="true" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div
          ref={bodyRef}
          className="pro-md-body"
          onMouseUp={updateSelectionFromWindow}
          onKeyUp={updateSelectionFromWindow}
        >
          {(activeMode === 'edit' || activeMode === 'split') && (
            <textarea
              className="pro-md-editor"
              aria-label="Markdown source editor"
              value={text}
              readOnly={readOnly}
              placeholder={placeholder}
              onChange={(e) => handleTextChange(e.target.value)}
            />
          )}

          {(activeMode === 'preview' || activeMode === 'split') && (
            <article className="pro-md-preview" data-testid="pro-md-preview">
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                urlTransform={(url) => (UNSAFE_URL_RE.test(url) ? '' : url)}
                components={markdownComponents}
              >
                {text}
              </ReactMarkdown>
            </article>
          )}

          {selection && onAddToChat && (
            <button
              type="button"
              className="pro-md-floating-action"
              style={{ top: `${selection.top}px`, left: `${selection.left}px` }}
              onClick={handleAddToChatClick}
            >
              <MessageSquarePlus size={13} aria-hidden="true" />
              <span>Add to chat</span>
            </button>
          )}
        </div>
      </div>
    );
  }
);

ProMarkdownSurface.displayName = 'ProMarkdownSurface';
