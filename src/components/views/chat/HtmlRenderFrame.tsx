import { useEffect, useRef, useState } from 'react';
import { invokeCommand } from '../../../lib/ipc';
import { useMessages } from '../../../lib/i18n';
import { chatViewCoreMessages } from '../../../lib/i18n/messages/chatViewCore';
import { preparePrototypeSrcDoc } from '../../../lib/security/htmlSandboxCsp';
import { HtmlRenderDialog } from './HtmlRenderDialog';

function withExternalLinkBridge(html: string): string {
  const bridge = `<script>document.addEventListener('click',function(event){var node=event.target&&event.target.closest?event.target.closest('a'):null;if(!node||!node.href)return;event.preventDefault();parent.postMessage({type:'kite-open-external',href:node.href},'*');});</script>`;
  if (html.includes('</body>')) return html.replace('</body>', `${bridge}</body>`);
  return `${html}${bridge}`;
}

export function HtmlRenderFrame({ html, title }: { html: string; title?: string }) {
  const { t } = useMessages(chatViewCoreMessages);
  const resolvedTitle = title ?? t('visualReplyTitle');
  const [open, setOpen] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const srcDoc = withExternalLinkBridge(preparePrototypeSrcDoc(html));

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const ownedWindow = iframeRef.current?.contentWindow;
      if (!ownedWindow || event.source !== ownedWindow) return;
      const data = event.data as { type?: string; href?: string } | null;
      if (!data || data.type !== 'kite-open-external' || !data.href) return;
      let parsed: URL;
      try {
        parsed = new URL(data.href);
      } catch {
        return;
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
      void invokeCommand('open_external_link', { url: parsed.toString() }).catch((err) => {
        console.warn('[HtmlRenderFrame] open_external_link failed', err);
      });
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  return (
    <section className="html-render-frame rounded-card relative overflow-hidden border border-border">
      <button
        type="button"
        className="html-render-frame__expand chrome-button"
        onClick={() => setOpen(true)}
      >
        {t('expand')}
      </button>
      <iframe
        ref={iframeRef}
        title={resolvedTitle}
        sandbox="allow-scripts"
        srcDoc={srcDoc}
        className="html-render-frame__iframe"
      />
      {open ? <HtmlRenderDialog html={srcDoc} title={resolvedTitle} onClose={() => setOpen(false)} /> : null}
    </section>
  );
}
