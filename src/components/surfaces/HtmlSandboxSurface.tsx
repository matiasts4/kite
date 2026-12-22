import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, Globe, ShieldCheck, WifiOff } from 'lucide-react';
import { useMessages } from '../../lib/i18n';
import { surfacesMessages } from '../../lib/i18n/messages/surfaces';
import { submitSurfaceEvent } from '../../lib/surfaces/surfaceIpc';
import type { HtmlCspPolicy, HtmlSpec } from '../../lib/surfaces/types';
import { openBrowserInRightDock } from '../../lib/terminalLinkNav';
import { SurfaceCardFrame, type SurfaceSendState } from './SurfaceCardFrame';
import type { InteractiveSurfaceProps } from './TableSurface';
import './surfaces-panels.css';

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface PendingLinkRequest {
  url: string;
  rpcId?: string | number | null;
}

function sanitizeOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /[;'"<>\\\s]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (!['https:', 'http:', 'wss:', 'ws:'].includes(parsed.protocol)) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function sanitizeOriginList(list?: string[]): string[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const clean = sanitizeOrigin(item);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

export function buildHtmlCspHeader(csp?: HtmlCspPolicy | string[]): {
  header: string;
  allowedOrigins: string[];
} {
  let connectSrc: string[] = [];
  let imgSrc: string[] = [];
  let fontSrc: string[] = [];
  let styleSrc: string[] = [];
  let scriptSrc: string[] = [];
  let frameSrc: string[] = [];

  if (Array.isArray(csp)) {
    const shared = sanitizeOriginList(csp);
    connectSrc = shared;
    imgSrc = shared;
    fontSrc = shared;
    styleSrc = shared;
    scriptSrc = shared;
  } else if (csp && typeof csp === 'object') {
    connectSrc = sanitizeOriginList(csp.connectSrc);
    imgSrc = sanitizeOriginList(csp.imgSrc);
    fontSrc = sanitizeOriginList(csp.fontSrc);
    styleSrc = sanitizeOriginList(csp.styleSrc);
    scriptSrc = sanitizeOriginList(csp.scriptSrc);
    frameSrc = sanitizeOriginList(csp.frameSrc);
  }

  const allOrigins = Array.from(
    new Set([...connectSrc, ...imgSrc, ...fontSrc, ...styleSrc, ...scriptSrc, ...frameSrc])
  );

  const directives = [
    "default-src 'none'",
    `script-src 'unsafe-inline'${scriptSrc.length ? ` ${scriptSrc.join(' ')}` : ''}`,
    `style-src 'unsafe-inline'${styleSrc.length ? ` ${styleSrc.join(' ')}` : ''}`,
    `img-src data: blob:${imgSrc.length ? ` ${imgSrc.join(' ')}` : ''}`,
    `font-src data:${fontSrc.length ? ` ${fontSrc.join(' ')}` : ''}`,
    `connect-src ${connectSrc.length ? connectSrc.join(' ') : "'none'"}`,
    `frame-src ${frameSrc.length ? frameSrc.join(' ') : "'none'"}`,
  ];

  return {
    header: directives.join('; '),
    allowedOrigins: allOrigins,
  };
}

function injectCspIntoHtml(html: string, cspHeader: string): string {
  const safeContent = cspHeader.replace(/"/g, '&quot;');
  const metaTag = `<meta http-equiv="Content-Security-Policy" content="${safeContent}">`;
  if (/<head[\s>]/i.test(html)) {
    return html.replace(/<head([^>]*)>/i, `<head$1>${metaTag}`);
  }
  if (/<html[\s>]/i.test(html)) {
    return html.replace(/<html([^>]*)>/i, `<html$1><head>${metaTag}</head>`);
  }
  return `<!doctype html><html><head><meta charset="utf-8">${metaTag}</head><body>${html}</body></html>`;
}

function readKiteHostThemeContext(): {
  theme: 'light' | 'dark';
  styles: { variables: Record<string, string> };
} {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return { theme: 'dark', styles: { variables: {} } };
  }
  const root = document.documentElement;
  const theme = root.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
  const cs = window.getComputedStyle(root);
  const pick = (name: string) => cs.getPropertyValue(name).trim();
  const variables: Record<string, string> = {
    '--color-background-primary': pick('--bg') || pick('--pane'),
    '--color-background-secondary': pick('--pane'),
    '--color-text-primary': pick('--text-primary'),
    '--color-text-secondary': pick('--text-secondary'),
    '--color-text-muted': pick('--text-muted'),
    '--color-ring-primary': pick('--accent'),
    '--color-border-primary': pick('--block-stroke') || pick('--vl-stroke'),
    '--font-sans': pick('--font-sans') || 'system-ui, sans-serif',
    '--font-mono': pick('--font-mono') || 'ui-monospace, monospace',
  };
  return { theme, styles: { variables } };
}

function extractMessageText(params?: Record<string, unknown>): string {
  if (!params) return '';
  if (typeof params.text === 'string') return params.text.trim();
  if (typeof params.content === 'string') return params.content.trim();
  if (Array.isArray(params.content)) {
    return params.content
      .map((item) =>
        item && typeof item === 'object' && typeof (item as { text?: unknown }).text === 'string'
          ? (item as { text: string }).text
          : ''
      )
      .filter(Boolean)
      .join('\n')
      .trim();
  }
  return '';
}

function clampHeight(raw?: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 360;
  return Math.min(1200, Math.max(120, Math.round(raw)));
}

export const HtmlSandboxSurface: React.FC<InteractiveSurfaceProps<'html'>> = ({
  snapshot,
  workspaceId,
  workspacePath,
  pinned,
  expanded,
  presentation,
  onTogglePin,
  onToggleExpand,
}) => {
  const { t } = useMessages(surfacesMessages);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const initializedRef = useRef(false);
  const modelContextRef = useRef<Record<string, unknown> | null>(null);
  const latestSpecRef = useRef<HtmlSpec>(snapshot.spec);
  const latestMetaRef = useRef({
    id: snapshot.id,
    threadId: snapshot.threadId,
    version: snapshot.version,
  });

  latestSpecRef.current = snapshot.spec;
  latestMetaRef.current = {
    id: snapshot.id,
    threadId: snapshot.threadId,
    version: snapshot.version,
  };

  const [height, setHeight] = useState<number>(() => clampHeight(snapshot.spec.height));
  const [pendingLink, setPendingLink] = useState<PendingLinkRequest | null>(null);
  const [sendState, setSendState] = useState<SurfaceSendState>({ status: 'idle' });

  const cspKey = JSON.stringify(snapshot.spec.csp ?? null);
  const { header: cspHeader, allowedOrigins } = useMemo(
    () => buildHtmlCspHeader(snapshot.spec.csp),
    [cspKey]
  );

  // Memoized strictly on html + csp so spec.data updates never reload the iframe.
  const srcDoc = useMemo(
    () => injectCspIntoHtml(snapshot.spec.html, cspHeader),
    [snapshot.spec.html, cspHeader]
  );

  useEffect(() => {
    if (typeof snapshot.spec.height === 'number') {
      setHeight(clampHeight(snapshot.spec.height));
    }
  }, [snapshot.spec.height]);

  useEffect(() => {
    initializedRef.current = false;
  }, [srcDoc]);

  // Push updated structuredContent without reloading the iframe.
  useEffect(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win || !initializedRef.current) return;
    win.postMessage(
      {
        jsonrpc: '2.0',
        method: 'ui/notifications/tool-result',
        params: {
          structuredContent: snapshot.spec.data ?? {},
        },
      },
      '*'
    );
  }, [snapshot.spec.data]);

  useEffect(() => {
    const postToFrame = (msg: Record<string, unknown>) => {
      iframeRef.current?.contentWindow?.postMessage(msg, '*');
    };

    const onMessage = (ev: MessageEvent) => {
      const frameWin = iframeRef.current?.contentWindow;
      if (!frameWin || ev.source !== frameWin) return;
      const data = ev.data as JsonRpcMessage | null;
      if (!data || typeof data !== 'object' || data.jsonrpc !== '2.0' || !data.method) return;

      const { id: rpcId, method, params } = data;

      if (method === 'ui/initialize') {
        initializedRef.current = true;
        const hostContext = readKiteHostThemeContext();
        if (rpcId !== undefined) {
          postToFrame({
            jsonrpc: '2.0',
            id: rpcId,
            result: {
              protocolVersion: '2025-06-18',
              hostInfo: { name: 'Kite Code', version: '1.0.0' },
              hostContext,
            },
          });
        }
        postToFrame({
          jsonrpc: '2.0',
          method: 'ui/notifications/tool-result',
          params: {
            structuredContent: latestSpecRef.current.data ?? {},
          },
        });
        return;
      }

      if (method === 'ui/notifications/size-changed') {
        const nextHeight = Number(params?.height);
        if (Number.isFinite(nextHeight)) {
          setHeight(clampHeight(nextHeight));
        }
        return;
      }

      if (method === 'ui/update-model-context') {
        modelContextRef.current = params ?? {};
        if (rpcId !== undefined) {
          postToFrame({ jsonrpc: '2.0', id: rpcId, result: { ok: true } });
        }
        return;
      }

      if (method === 'ui/open-link') {
        const rawUrl = typeof params?.url === 'string' ? params.url.trim() : '';
        try {
          const parsed = new URL(rawUrl);
          if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
            throw new Error('Blocked non-http(s) URL');
          }
          setPendingLink({ url: parsed.toString(), rpcId });
        } catch {
          if (rpcId !== undefined) {
            postToFrame({
              jsonrpc: '2.0',
              id: rpcId,
              error: { code: -32602, message: 'Invalid or disallowed URL' },
            });
          }
        }
        return;
      }

      if (method === 'ui/message') {
        const text = extractMessageText(params);
        if (!text) {
          if (rpcId !== undefined) {
            postToFrame({
              jsonrpc: '2.0',
              id: rpcId,
              error: { code: -32602, message: 'Message text is required' },
            });
          }
          return;
        }
        const ctx = modelContextRef.current;
        const meta = latestMetaRef.current;
        setSendState({ status: 'sending' });
        void submitSurfaceEvent(
          {
            threadId: meta.threadId,
            id: meta.id,
            baseVersion: meta.version,
            kind: 'html_message',
            changes: [{ op: 'message', text, ...(ctx ? { context: ctx } : {}) }],
            summary: [text],
            ...(ctx ? { payload: { context: ctx } } : {}),
          },
          'html'
        )
          .then((res) => {
            setSendState({ status: 'sent' });
            if (rpcId !== undefined) {
              postToFrame({
                jsonrpc: '2.0',
                id: rpcId,
                result: { ok: !res.conflict, dispatched: res.dispatched },
              });
            }
          })
          .catch((err) => {
            const message = err instanceof Error ? err.message : 'Failed to deliver message';
            setSendState({ status: 'error', message });
            if (rpcId !== undefined) {
              postToFrame({
                jsonrpc: '2.0',
                id: rpcId,
                error: { code: -32000, message },
              });
            }
          });
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const resolvePendingLink = (allow: boolean) => {
    if (!pendingLink) return;
    const { url, rpcId } = pendingLink;
    setPendingLink(null);
    if (allow) {
      openBrowserInRightDock({ url, workspaceId, threadId: snapshot.threadId });
    }
    if (rpcId !== undefined) {
      iframeRef.current?.contentWindow?.postMessage(
        {
          jsonrpc: '2.0',
          id: rpcId,
          result: { opened: allow },
        },
        '*'
      );
    }
  };

  const toolbarExtra = (
    <div className="ksp-toolbar__group" data-testid="html-sandbox-badges">
      <span className="ksp-pill ksp-pill--ok">
        <ShieldCheck size={11} aria-hidden="true" />
        <span>{t('htmlSandboxedBadge')}</span>
      </span>
      {allowedOrigins.length === 0 ? (
        <span className="ksp-pill ksp-pill--muted" data-testid="html-network-badge">
          <WifiOff size={11} aria-hidden="true" />
          <span>{t('htmlNoNetwork')}</span>
        </span>
      ) : (
        <span
          className="ksp-pill ksp-pill--warn"
          data-testid="html-network-badge"
          title={allowedOrigins.join(', ')}
        >
          <Globe size={11} aria-hidden="true" />
          <span>{t('htmlAllowedOrigins', { origins: allowedOrigins.join(', ') })}</span>
        </span>
      )}
    </div>
  );

  return (
    <SurfaceCardFrame
      id={snapshot.id}
      threadId={snapshot.threadId}
      kind="html"
      title={snapshot.title}
      version={snapshot.version}
      spec={snapshot.spec}
      workspacePath={workspacePath}
      bodyVariant="panel"
      toolbarExtra={toolbarExtra}
      sendState={sendState}
      guideText={
        allowedOrigins.length === 0
          ? 'Sandboxed HTML view · network disabled'
          : `Sandboxed HTML view · network limited to ${allowedOrigins.join(', ')}`
      }
      pinned={pinned}
      expanded={expanded}
      presentation={presentation}
      onTogglePin={onTogglePin}
      onToggleExpand={onToggleExpand}
    >
      <div className="ksp-html">
        {pendingLink ? (
          <div className="ksp-html__link-bar" role="alert" data-testid="html-open-link-bar">
            <span className="ksp-html__link-text">
              <ExternalLink size={13} aria-hidden="true" />
              <span>{t('htmlOpenLinkPrompt', { url: pendingLink.url })}</span>
            </span>
            <div className="ksp-toolbar__group">
              <button
                type="button"
                className="ks-btn"
                data-testid="html-open-link-dismiss"
                onClick={() => resolvePendingLink(false)}
              >
                {t('htmlOpenLinkDeny')}
              </button>
              <button
                type="button"
                className="ks-btn ks-btn--primary"
                data-testid="html-open-link-allow"
                onClick={() => resolvePendingLink(true)}
              >
                {t('htmlOpenLinkAllow')}
              </button>
            </div>
          </div>
        ) : null}

        <iframe
          ref={iframeRef}
          title={snapshot.title}
          className="ksp-html__iframe"
          data-testid="html-sandbox-iframe"
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          srcDoc={srcDoc}
          style={{ height: `${height}px` }}
        />
      </div>
    </SurfaceCardFrame>
  );
};
