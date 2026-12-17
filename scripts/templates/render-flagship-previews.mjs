import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const PREVIEWS_DIR = path.join(REPO_ROOT, 'template-packs', 'previews');
const WIDTH = 960;
const HEIGHT = 600;

const RETIRED_LAYOUTS = ['mission.webp', 'review.webp'];
const RETIRED_MOD_PREFIXES = [
  'agent-radar', 'approvals-triage', 'context-radar', 'focus-timer',
  'git-timeline', 'local-ports-watcher', 'prompt-deck', 'scratchpad', 'scripts-runner',
];

const BASE_CSS = `
*{box-sizing:border-box;margin:0;padding:0}
:root{--bg:#090b10;--shell:#0d1017;--panel:#121620;--card:#171c28;--line:rgba(255,255,255,.08);--line2:rgba(255,255,255,.14);--ink:#eef2f8;--muted:#8d98ad;--dim:#5a6478;--accent:#6ea8fe;--jade:#34d399;--amber:#fbbf24;--coral:#f87171;--violet:#a78bfa;--cyan:#38bdf8;--mono:"Cascadia Code","JetBrains Mono","Consolas",monospace;--sans:-apple-system,BlinkMacSystemFont,"Segoe UI","Inter",system-ui,sans-serif}
html,body{width:960px;height:600px;overflow:hidden;background:var(--bg);color:var(--ink);font-family:var(--sans);font-size:12px;-webkit-font-smoothing:antialiased}
.app{width:960px;height:600px;display:flex;flex-direction:column;background:radial-gradient(120% 80% at 80% 0%,rgba(110,168,254,.08),transparent 55%),var(--shell)}
.tb{height:34px;padding:0 12px;display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid var(--line);background:rgba(13,16,23,.92)}
.tb-l,.tb-r,.seg{display:flex;align-items:center;gap:8px}
.dots{display:flex;gap:5px}.dot{width:8px;height:8px;border-radius:9999px}.dot.r{background:#f87171}.dot.y{background:#fbbf24}.dot.g{background:#34d399}
.stadium{height:24px;padding:2px;border-radius:9999px;background:#141925;border:1px solid var(--line);display:flex;align-items:center;gap:2px}
.st-it{height:18px;padding:0 9px;border-radius:9999px;font-size:10px;font-weight:600;color:var(--muted);display:flex;align-items:center}
.st-it.on{background:#232d42;color:var(--ink);box-shadow:inset 0 1px 0 rgba(255,255,255,.1)}
.pill{height:20px;padding:0 8px;border-radius:9999px;font-size:10px;font-weight:600;display:inline-flex;align-items:center;gap:5px;border:1px solid var(--line);background:var(--card);color:var(--muted)}
.pill.acc{border-color:rgba(110,168,254,.35);background:rgba(110,168,254,.14);color:#b7d4ff}
.pill.jade{border-color:rgba(52,211,153,.35);background:rgba(52,211,153,.12);color:#7eecc0}
.pill.amb{border-color:rgba(251,191,36,.35);background:rgba(251,191,36,.12);color:#fcd775}
.pill.cor{border-color:rgba(248,113,113,.35);background:rgba(248,113,113,.14);color:#fca5a5}
.pill.vio{border-color:rgba(167,139,250,.35);background:rgba(167,139,250,.14);color:#d3c2ff}
.body{flex:1;display:flex;min-height:0;overflow:hidden}
.sb{width:184px;border-right:1px solid var(--line);background:#0f131c;padding:10px;display:flex;flex-direction:column;gap:8px}
.main{flex:1;display:flex;flex-direction:column;min-width:0;padding:12px;gap:10px;overflow:hidden}
.dock{width:320px;border-left:1px solid var(--line);background:#10141e;padding:12px;display:flex;flex-direction:column;gap:10px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:10px 12px}
.card-sm{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:7px 9px}
.row{display:flex;align-items:center;justify-content:space-between;gap:8px}
.col{display:flex;flex-direction:column;gap:6px}
.h1{font-size:13px;font-weight:700;letter-spacing:-.01em}.h2{font-size:11px;font-weight:600;color:var(--ink)}.sub{font-size:10px;color:var(--muted)}.mono{font-family:var(--mono)}
.sb-bar{height:26px;padding:0 12px;border-top:1px solid var(--line);background:#0c0f16;display:flex;align-items:center;justify-content:space-between;font-size:10px;color:var(--muted)}
.k{display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;padding:0 4px;border-radius:4px;border:1px solid var(--line2);background:#1a2130;font-family:var(--mono);font-size:9px;color:var(--ink)}
.stage{width:960px;height:600px;padding:24px;display:flex;flex-direction:column;justify-content:center;align-items:center;background:radial-gradient(90% 80% at 20% 10%,rgba(110,168,254,.12),transparent 55%),radial-gradient(70% 70% at 85% 90%,rgba(167,139,250,.1),transparent 55%),#080a0f}
.panel-frame{width:100%;height:100%;background:var(--panel);border:1px solid var(--line2);border-radius:14px;box-shadow:0 24px 60px rgba(0,0,0,.55);display:flex;flex-direction:column;overflow:hidden}
.pf-head{height:40px;padding:0 14px;border-bottom:1px solid var(--line);display:flex;align-items:center;justify-content:space-between;background:rgba(255,255,255,.02)}
.pf-body{flex:1;padding:14px;display:flex;flex-direction:column;gap:10px;overflow:hidden}
.bdot{width:7px;height:7px;border-radius:9999px;display:inline-block}
.code{font-family:var(--mono);font-size:10.5px;line-height:1.55;color:#cbd5e1}
.kw{color:#c084fc}.fn{color:#6ea8fe}.str{color:#34d399}.num{color:#fbbf24}.cm{color:#64748b}
.add{background:rgba(52,211,153,.12);border-left:2px solid #34d399;padding:1px 6px}
.del{background:rgba(248,113,113,.12);border-left:2px solid #f87171;padding:1px 6px}
.bar-track{height:6px;border-radius:9999px;background:#1e2638;overflow:hidden}.bar-fill{height:100%;border-radius:9999px}
`;

const page = (body) => `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}</style></head><body>${body}</body></html>`;
const titlebar = ({ active = 'thread', rightPills = '', title = 'kite-code · main' } = {}) =>
  `<div class="tb"><div class="tb-l"><div class="dots"><span class="dot r"></span><span class="dot y"></span><span class="dot g"></span></div><div class="stadium"><div class="st-it ${active === 'code' ? 'on' : ''}">Code</div><div class="st-it ${active === 'thread' ? 'on' : ''}">Thread</div></div><span class="sub mono">${title}</span></div><div class="tb-r">${rightPills}</div></div>`;
const statusBar = (left, right) => `<div class="sb-bar"><div class="seg">${left}</div><div class="seg">${right}</div></div>`;
const miniThread = (headline, summary, chips = '') =>
  `<div class="card col" style="flex:1"><div class="row"><span class="h2">${headline}</span><span class="pill jade">Streaming · 1.4s</span></div><div class="sub" style="line-height:1.5">${summary}</div><div class="card-sm code" style="background:#0d111a"><div class="add">+ export function syncTelemetry(slice: Slice) { return emit(slice); }</div><div class="del">- export function syncTelemetry(slice: any) { return null; }</div></div><div class="row" style="margin-top:auto">${chips}<span class="sub mono">↵ Ask Kite anything…</span></div></div>`;

function renderLayout(id) {
  if (id === 'board') {
    const cards = [
      ['Coordinator', 'Lead', 'acc', 'Wave C2 · 3 active delegates', 74, 'var(--accent)', 'ctx 38%', 'exp. 4m', true],
      ['Frontend', 'Running', 'jade', 'Studio previews & tokens', 82, 'var(--jade)', '41 assets', '12s', false],
      ['Backend', 'Waiting', 'amb', 'IPC handler parity check', 55, 'var(--amber)', '2 crates', '0 err', false],
      ['Sentinel', 'Queued', 'vio', 'Gate & SHA-256 audit', 28, 'var(--violet)', 'strict', 'ready', false],
    ].map(([name, st, cls, desc, pct, col, l, r, lead]) =>
      `<div class="card col" style="${lead ? 'border-color:rgba(110,168,254,.45);background:linear-gradient(180deg,rgba(110,168,254,.12),var(--card))' : ''}"><div class="row"><span class="h2">${name}</span><span class="pill ${cls}">${st}</span></div><div class="sub">${desc}</div><div class="bar-track"><div class="bar-fill" style="width:${pct}%;background:${col}"></div></div><div class="row"><span class="sub mono">${l}</span><span class="sub mono">${r}</span></div></div>`
    ).join('');
    return page(`<div class="app">${titlebar({ rightPills: '<span class="pill acc">Focus (F)</span><span class="pill amb">ctx 38% · exp. 4m</span><span class="pill jade">4 Agents</span>' })}<div class="body"><div class="main" style="padding:12px 14px"><div class="row"><div class="seg"><span class="h1">Orchestrator Deck</span><span class="pill vio">Coordinator → 3 Workers</span></div><div class="seg"><span class="pill">Tree View</span><span class="pill acc">Focus (F)</span></div></div><div style="display:grid;grid-template-columns:1.25fr 1fr 1fr 1fr;gap:8px">${cards}</div><div style="display:flex;gap:10px;flex:1;min-height:0">${miniThread('Live Workspace · Wave C2 Execution', 'Coordinator fanned out frontend asset rendering and catalog checks. Shared context cache hit rate at 91% with 4m prompt TTL remaining.', '<div class="seg"><span class="pill jade">Build OK</span><span class="pill">2 diffs</span></div>')}<div class="card col" style="width:250px"><div class="row"><span class="h2">Swarm Telemetry</span><span class="sub mono">live</span></div><div class="card-sm row"><span class="sub">Prompt Cache</span><span class="mono" style="color:var(--jade)">91.4%</span></div><div class="card-sm row"><span class="sub">Context Budget</span><span class="mono" style="color:var(--accent)">38% / 200k</span></div><div class="card-sm row"><span class="sub">Cache Expiry</span><span class="mono" style="color:var(--amber)">4m 12s</span></div><div class="card-sm row"><span class="sub">Approvals</span><span class="mono">0 pending</span></div></div></div></div></div>${statusBar('<span style="color:var(--jade)">●</span> 4 agents · Orchestrator Deck', 'ctx 38% · exp. 4m · Focus (F)')}</div>`);
  }
  if (id === 'plans') {
    return page(`<div class="app">${titlebar({ rightPills: '<span class="pill vio">DAG Zoom 100%</span><span class="pill jade">4/6 Tasks</span>' })}<div class="body"><div class="main" style="flex-direction:row;gap:10px"><div class="card col" style="flex:1.15;background:#0e131e"><div class="row"><span class="h1">Plan Blueprint DAG</span><div class="seg"><span class="k">-</span><span class="sub mono">100%</span><span class="k">+</span><span class="pill acc">Fit</span></div></div><svg viewBox="0 0 470 310" width="100%" height="100%"><defs><marker id="arr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0L10 5L0 10z" fill="#6ea8fe"/></marker></defs><g stroke="#2a3650" stroke-width="1" opacity=".35"><line x1="0" y1="60" x2="470" y2="60"/><line x1="0" y1="140" x2="470" y2="140"/><line x1="0" y1="220" x2="470" y2="220"/><line x1="110" y1="0" x2="110" y2="310"/><line x1="240" y1="0" x2="240" y2="310"/><line x1="370" y1="0" x2="370" y2="310"/></g><path d="M136 72 C175 72,175 62,210 62" fill="none" stroke="#6ea8fe" stroke-width="2" marker-end="url(#arr)"/><path d="M136 86 C175 86,175 162,210 162" fill="none" stroke="#34d399" stroke-width="2" marker-end="url(#arr)"/><path d="M332 62 C360 62,360 112,376 112" fill="none" stroke="#a78bfa" stroke-width="2" marker-end="url(#arr)"/><path d="M332 162 C360 162,360 132,376 132" fill="none" stroke="#fbbf24" stroke-width="2" stroke-dasharray="4 3" marker-end="url(#arr)"/><rect x="16" y="44" width="120" height="58" rx="10" fill="#172033" stroke="#34d399" stroke-width="1.5"/><text x="28" y="64" fill="#eef2f8" font-size="11" font-weight="700">S1 · Surface Tree</text><text x="28" y="81" fill="#7eecc0" font-size="9.5" font-family="monospace">DONE · Risk: none</text><rect x="212" y="34" width="120" height="58" rx="10" fill="#172033" stroke="#6ea8fe" stroke-width="1.5"/><text x="224" y="54" fill="#eef2f8" font-size="11" font-weight="700">T1 · DAG Canvas</text><text x="224" y="71" fill="#b7d4ff" font-size="9.5" font-family="monospace">ACTIVE · Frontend</text><rect x="212" y="134" width="120" height="58" rx="10" fill="#172033" stroke="#fbbf24" stroke-width="1.5"/><text x="224" y="154" fill="#eef2f8" font-size="11" font-weight="700">T2 · IPC Parity</text><text x="224" y="171" fill="#fcd775" font-size="9.5" font-family="monospace">REVIEW · Risk: 3</text><rect x="378" y="92" width="84" height="60" rx="10" fill="#1b1830" stroke="#a78bfa" stroke-width="1.5"/><text x="388" y="114" fill="#eef2f8" font-size="11" font-weight="700">T3 · Gate</text><text x="388" y="131" fill="#d3c2ff" font-size="9.5" font-family="monospace">QUEUED</text><rect x="16" y="242" width="440" height="46" rx="10" fill="#141925" stroke="rgba(255,255,255,.08)"/><text x="30" y="263" fill="#eef2f8" font-size="10.5" font-weight="600">Live Spec Sync · odd/tasks/flagship-layouts-rebuild-v3.md</text><text x="30" y="279" fill="#8d98ad" font-size="9.5">2 active agent arcs · zero blocked dependencies</text></svg></div><div class="col" style="flex:.85;gap:10px"><div class="card col" style="flex:1"><div class="row"><span class="h2">Markdown Spec</span><span class="pill jade">Synced</span></div><div style="font-size:11px;font-weight:700;color:#b7d4ff">## S1 — Interactive Plan Canvas</div><div class="sub" style="line-height:1.55">Render ODD nodes as a pan/zoom DAG with live agent arcs and inline Markdown spec split.</div><div class="card-sm row"><span class="sub">☑ T1 Pan/zoom SVG DAG</span><span class="pill jade">pass</span></div><div class="card-sm row"><span class="sub">☑ T2 Markdown split view</span><span class="pill jade">pass</span></div><div class="card-sm row"><span class="sub">☐ T3 Gate verification</span><span class="pill amb">next</span></div></div>${miniThread('Workspace · Plan Thread', 'Applied DAG layout bounds and synced task T2 with ODD tracker.', '<span class="pill acc">ODD Live</span>')}</div></div></div>${statusBar('Architecture & Plans · 4/6 tasks done', 'SVG DAG · Markdown Split · 100%')}</div>`);
  }
  if (id === 'threads') {
    return page(`<div class="app">${titlebar({ rightPills: '<span class="pill amb">Needs You · 2</span><span class="pill">Calm Inbox</span>' })}<div class="body"><div class="sb" style="width:210px"><div class="row" style="height:26px"><span class="h2">Triage Inbox</span><span class="pill cor">2</span></div><div class="card-sm col" style="border-color:rgba(251,191,36,.45);background:rgba(251,191,36,.08)"><div class="row"><span class="h2">Needs You</span><span class="pill amb">Expanded</span></div><div class="sub">Approve verify:gate push & PR #142 review</div><div class="row"><span class="pill jade">Approve ↵</span><span class="sub mono">2m ago</span></div></div><div class="card-sm row"><span class="sub">▸ Running (3)</span><span class="bdot" style="background:var(--accent)"></span></div><div class="card-sm row"><span class="sub">▸ Queued (2)</span><span class="bdot" style="background:var(--violet)"></span></div><div class="card-sm row"><span class="sub">▸ Completed (11)</span><span class="bdot" style="background:var(--jade)"></span></div></div><div class="main" style="align-items:center;padding:14px 20px"><div style="width:100%;max-width:470px;display:flex;flex-direction:column;gap:10px;flex:1"><div class="row" style="height:28px;border-bottom:1px solid var(--line);padding-bottom:6px"><span class="h1">PR #142 · Soft-burst rate limiter</span><span class="pill amb">Decision Needed</span></div><div class="card col" style="gap:8px"><div class="sub" style="line-height:1.65;color:#d6deec">Kite finished implementing sliding-window headroom with deterministic <span class="mono">Retry-After</span> headers. All 18 unit tests passed. Ready to merge into <span class="mono">main</span>?</div><div class="row"><span class="pill jade">1 · Approve & Merge</span><span class="pill">2 · Request Changes</span><span class="sub mono">760px calm column</span></div></div>${miniThread('Thread Context', 'Zero regressions detected in router.ts or quota.ts; p95 latency improved by 14ms.', '<span class="pill">Calm Mode</span>')}</div></div><div class="dock" style="width:236px"><div class="row"><span class="h2">Diffs & Files</span><span class="sub mono">+48 -12</span></div><div class="card-sm row"><span class="mono" style="font-size:10px">src/quota.ts</span><span style="color:var(--jade)" class="mono">+31</span></div><div class="card-sm row"><span class="mono" style="font-size:10px">src/router.ts</span><span style="color:var(--jade)" class="mono">+17</span></div><div class="card-sm row"><span class="mono" style="font-size:10px">quota.test.ts</span><span style="color:var(--accent)" class="mono">18 ok</span></div></div></div>${statusBar('Calm Inbox · 2 needs you · 11 done', '36px triage header · 760px reading column')}</div>`);
  }
  if (id === 'workbench' || id === 'workbench--code') {
    const codeOnly = id === 'workbench--code';
    const rightPane = codeOnly
      ? `<div class="card col" style="flex:.85"><div class="row"><span class="h2">Diff Summary</span><span class="pill jade">+142 -28</span></div><div class="card-sm col"><span class="h2">src/quota.ts</span><span class="sub">Soft-burst 10% headroom + retryAfter</span></div><div class="card-sm col"><span class="h2">src/router.ts</span><span class="sub">Emit Retry-After header on HTTP 429</span></div><div class="card-sm col"><span class="h2">Terminal · Vitest</span><span class="mono" style="color:var(--jade);font-size:10px">PASS 18 tests in 312ms</span></div></div>`
      : `<div class="col" style="flex:.85">${miniThread('Code Studio · Agent Thread', 'Implemented burst headroom and inline diff markers. Ready for review sign-off.', '<span class="pill jade">Tests Pass</span>')}</div>`;
    return page(`<div class="app">${titlebar({ active: codeOnly ? 'code' : 'thread', rightPills: '<span class="pill acc">Code | Review</span><span class="pill jade">0 errors</span><span class="pill">ctx 42%</span>' })}<div class="body"><div class="sb" style="width:176px"><div class="row"><span class="h2">Explorer</span><span class="sub mono">src/</span></div><div class="card-sm mono" style="font-size:10px;border-color:rgba(110,168,254,.45);color:var(--ink)">▸ quota.ts <span style="color:var(--jade);float:right">M</span></div><div class="card-sm mono" style="font-size:10px;color:var(--muted)">  router.ts <span style="color:var(--amber);float:right">M</span></div><div class="card-sm mono" style="font-size:10px;color:var(--muted)">  telemetry.ts</div><div class="card-sm mono" style="font-size:10px;color:var(--muted)">  quota.test.ts <span style="color:var(--jade);float:right">+</span></div><div style="margin-top:auto" class="card-sm col"><span class="sub">Review Checks</span><span class="mono" style="color:var(--jade);font-size:10px">✓ tsc --noEmit</span><span class="mono" style="color:var(--jade);font-size:10px">✓ vitest (18/18)</span></div></div><div class="main" style="flex-direction:row;gap:10px"><div class="card col" style="flex:${codeOnly ? '1.4' : '1.15'};background:#0c1018"><div class="row"><div class="seg"><span class="pill acc">Code</span><span class="pill">Review · 2 comments</span></div><span class="sub mono">src/quota.ts · L18-L42</span></div><div class="code" style="flex:1;padding:4px 2px"><div><span class="cm">18</span>  <span class="kw">export function</span> <span class="fn">evaluateBurst</span>(used: <span class="num">number</span>, limit: <span class="num">number</span>) {</div><div class="del"><span class="cm">19</span>  - <span class="kw">return</span> { ok: used &lt; limit, retryAfter: <span class="num">0</span> };</div><div class="add"><span class="cm">20</span>  + <span class="kw">const</span> burst = Math.ceil(limit * <span class="num">1.10</span>);</div><div class="add"><span class="cm">21</span>  + <span class="kw">const</span> remaining = Math.max(<span class="num">0</span>, burst - used);</div><div class="add"><span class="cm">22</span>  + <span class="kw">return</span> { ok: remaining &gt; <span class="num">0</span>, remaining, retryAfter: remaining ? <span class="num">0</span> : <span class="num">15</span> };</div><div><span class="cm">23</span>  }</div></div><div class="card-sm row" style="border-color:rgba(167,139,250,.4);background:rgba(167,139,250,.09)"><span class="sub" style="color:#e2d9ff">💬 Inline Review L20: Clamp burst factor via tenant config?</span><span class="pill vio">Resolve</span></div></div>${rightPane}</div></div>${statusBar('main · +142 -28 · 0 errors · Code Studio', codeOnly ? 'Code Mode · UTF-8 · TS 5.8' : 'Code | Review · ctx 42%')}</div>`);
  }
  return page(`<div class="app" style="background:radial-gradient(80% 70% at 50% 0%,rgba(110,168,254,.06),transparent 60%),#0b0d12"><div class="tb" style="border-bottom-color:rgba(255,255,255,.05);background:transparent"><div class="tb-l"><span class="sub mono" style="letter-spacing:.04em">ZEN CANVAS</span></div><div class="tb-r"><span class="pill">⌘K Rescue · Esc</span></div></div><div class="body" style="position:relative;justify-content:center;align-items:center"><div style="position:absolute;left:18px;top:50%;transform:translateY(-50%);display:flex;flex-direction:column;gap:10px;padding:10px 6px;border-radius:9999px;background:rgba(255,255,255,.03);border:1px solid var(--line)"><span class="bdot" style="background:var(--accent)"></span><span class="bdot" style="background:var(--dim)"></span><span class="bdot" style="background:var(--dim)"></span><span class="bdot" style="background:var(--dim)"></span></div><div style="width:620px;display:flex;flex-direction:column;gap:18px"><div style="font-size:22px;font-weight:700;letter-spacing:-.025em">Designing calm, high-signal agent sessions</div><div style="font-size:13.5px;line-height:1.75;color:#b8c2d6">Zen Canvas strips away chrome, docks, and competing counters so you can read long architectural syntheses and write thoughtful prompts in a centered 780px column.</div><div class="card" style="background:rgba(23,28,40,.65);padding:14px 16px"><div class="code" style="font-size:11px"><span class="cm">// Minimal surface, full keyboard reach</span><br><span class="kw">const</span> focus = <span class="fn">enterZen</span>({ columnWidth: <span class="num">780</span>, edgeRail: <span class="str">'hover'</span> });</div></div><div class="row" style="padding-top:8px;border-top:1px solid var(--line)"><span class="sub">Hover left edge dot rail to switch threads</span><span class="pill acc">⌘K Rescue</span></div></div></div></div>`);
}

const MOD_META = {
  'git-workbench': {
    title: 'Git Graph & PR Workbench', badge: 'feat/wave-c2 · 3 ahead', accent: '#6ea8fe',
    sbLines: ['main ●──●──●', 'feat/c2 ╰─●─● (HEAD)', 'PR #142 · Checks 4/4 ✓'],
    barLeft: '⎇ feat/wave-c2 ↑3 ↓0 · PR #142 ✓ 4/4', barRight: '+142 -28 · 0 conflicts',
  },
  'plan-blueprint-map': {
    title: 'Live Plan & Blueprint Map', badge: '6 nodes · 2 active', accent: '#a78bfa',
    sbLines: ['S1 Surface Tree · ✓', 'T1 DAG Canvas · ● live', 'T2 IPC Parity · ◐ review'],
    barLeft: '◈ ODD Plan · 4/6 tasks · 2 live arcs', barRight: 'Mermaid Blueprint · 100%',
  },
  'decisions-inbox': {
    title: 'Decisions & Findings Inbox', badge: '2 Asks · 3 Finds · 1 PR', accent: '#fbbf24',
    sbLines: ['⚡ 2 Asks waiting (1-9)', '● Approve release script', '● Review PR #142 diff'],
    barLeft: '⚡ Decisions: 2 Asks · 3 Finds · 1 PR', barRight: 'Press 1-9 to triage', pillText: '⚡ 2 Asks · 1 PR',
  },
  'browser-annotator': {
    title: 'Browser DOM Annotator', badge: 'Pick Mode · 3 pins', accent: '#38bdf8',
    sbLines: ['◎ Pick Mode Active', '#1 Header CTA spacing', '#2 Card border contrast'],
    barLeft: '◎ Annotator · 3 DOM pins attached', barRight: 'localhost:5173',
  },
  'interactive-docs': {
    title: 'Interactive Docs & Guided Tour', badge: 'Stop 2/5 · Editable', accent: '#34d399',
    sbLines: ['▸ 1. Architecture DAG', '● 2. Token Contract', '  3. Verification Gate'],
    barLeft: '▤ Docs Tour · Stop 2/5 · Markdown+Mermaid', barRight: 'Inline edit ready',
  },
  'usage-insights': {
    title: 'Usage Insights & Cache Radar', badge: 'ctx 42% · exp. 4m', accent: '#34d399',
    sbLines: ['Prompt Cache: 91% hit', 'Context: 42% (84k/200k)', 'Quota Pace: 64% on-track'],
    barLeft: '◷ ctx 42% · exp. 4m · cache 91%', barRight: '53w streak · 64% quota', pillText: 'ctx 42% · exp. 4m',
  },
  'database-explorer': {
    title: 'Database Explorer', badge: 'sqlite · Read-Only', accent: '#6ea8fe',
    sbLines: ['⛁ kite_memory.db', '  ▸ observations (1,420)', '  ▸ sessions (84)'],
    barLeft: '⛁ SQLite · Read-Only · 4 tables', barRight: '1.2ms query',
  },
  'services-hub': {
    title: 'Services & Process Hub', badge: '3 running · mprocs', accent: '#34d399',
    sbLines: ['● vite-dev :5173 (up)', '● api-gw :8787 (up)', '● worker :9100 (up)'],
    barLeft: '⚙ Services: 3/3 up · :5173 :8787 :9100', barRight: 'mprocs logs live',
  },
  'quick-notes': {
    title: 'Quick Notes & Ideas', badge: '4 ideas · Mobile synced', accent: '#6ea8fe',
    sbLines: ['✦ Keyboard hint on hover', '✦ Export SVG from DAG', '✦ Sync mobile voice note'],
    barLeft: '✎ Quick Notes · 4 captured ideas', barRight: 'Evolution + Argos synced', pillText: '✎ 4 Notes',
  },
  'kite-verse': {
    title: 'KiteVerse Studio', badge: '4 agents · 60fps', accent: '#a78bfa',
    sbLines: ['◈ Coordinator Desk · ●', '▸ 3 Intern Stools active', '▸ Server Rack · 0 alerts'],
    barLeft: '✦ KiteVerse · 4 agents working · rack OK', barRight: '72px ambient strip',
  },
};

function modArtwork(id) {
  if (id === 'git-workbench') {
    return `<div style="display:grid;grid-template-columns:1.25fr .95fr;gap:12px;flex:1;min-height:0"><div class="card col" style="background:#0d111a"><div class="row"><span class="h2">Commit Graph</span><div class="seg"><span class="pill acc">feat/wave-c2</span><span class="pill jade">main</span></div></div><svg viewBox="0 0 420 270" width="100%" height="100%"><path d="M36 24 L36 250" stroke="#34d399" stroke-width="2.5"/><path d="M36 68 C68 68,68 92,84 92 L84 196 C84 218,36 218,36 232" fill="none" stroke="#6ea8fe" stroke-width="2.5"/><path d="M84 120 C112 120,112 140,130 140 L130 176" fill="none" stroke="#a78bfa" stroke-width="2.5"/><circle cx="36" cy="36" r="6" fill="#34d399"/><text x="155" y="40" fill="#eef2f8" font-size="11" font-weight="600">a6d5a79 feat(remote): harden terminal relay</text><circle cx="84" cy="96" r="6" fill="#6ea8fe"/><text x="155" y="100" fill="#eef2f8" font-size="11" font-weight="600">f4c12e0 feat(studio): rebuild 5 flagship layouts</text><circle cx="130" cy="144" r="6" fill="#a78bfa"/><text x="155" y="148" fill="#cbd5e1" font-size="10.5">8b209a1 feat(mods): add git graph lanes & PR checks</text><circle cx="84" cy="186" r="6" fill="#6ea8fe"/><text x="155" y="190" fill="#8d98ad" font-size="10.5">517b55d feat(remote): backpressure & eviction</text><circle cx="36" cy="232" r="6" fill="#34d399"/><text x="155" y="236" fill="#8d98ad" font-size="10.5">fd1d571 feat(git): bounded passive concurrency pool</text></svg></div><div class="col" style="gap:10px"><div class="card col"><div class="row"><span class="h2">PR #142 · Studio Wave C</span><span class="pill jade">Checks 4/4 ✓</span></div><div class="card-sm row"><span class="sub">verify:design</span><span class="pill jade">pass</span></div><div class="card-sm row"><span class="sub">verify:ipc</span><span class="pill jade">pass</span></div><div class="card-sm row"><span class="sub">vitest unit</span><span class="pill jade">pass</span></div><div class="card-sm row"><span class="sub">preview sha256</span><span class="pill acc">unique</span></div></div><div class="card col" style="flex:1"><span class="h2">Ref Chips & Worktrees</span><div class="seg" style="flex-wrap:wrap"><span class="pill acc">HEAD → feat/wave-c2</span><span class="pill jade">origin/main</span><span class="pill vio">tag v0.1.139</span></div></div></div></div>`;
  }
  if (id === 'plan-blueprint-map') {
    return `<div class="card col" style="flex:1;background:#0d111a"><div class="row"><span class="h2">Interactive ODD DAG & Mermaid Blueprint</span><div class="seg"><span class="pill vio">2 Live Agent Arcs</span><span class="pill acc">Pan / Zoom 100%</span></div></div><svg viewBox="0 0 840 310" width="100%" height="100%"><path d="M180 90 C250 90,250 65,320 65" fill="none" stroke="#34d399" stroke-width="2.5"/><path d="M180 110 C250 110,250 195,320 195" fill="none" stroke="#6ea8fe" stroke-width="2.5"/><path d="M510 65 C580 65,580 125,640 125" fill="none" stroke="#a78bfa" stroke-width="2.5" stroke-dasharray="6 4"/><path d="M510 195 C580 195,580 145,640 145" fill="none" stroke="#fbbf24" stroke-width="2.5"/><rect x="20" y="60" width="160" height="72" rx="12" fill="#172033" stroke="#34d399" stroke-width="1.5"/><text x="36" y="88" fill="#eef2f8" font-size="13" font-weight="700">S1 · Spec Contract</text><text x="36" y="110" fill="#7eecc0" font-size="11" font-family="monospace">DONE · 5/5 checks</text><rect x="320" y="30" width="190" height="74" rx="12" fill="#172033" stroke="#6ea8fe" stroke-width="1.5"/><text x="336" y="58" fill="#eef2f8" font-size="13" font-weight="700">T1 · Blueprint Graph</text><text x="336" y="80" fill="#b7d4ff" font-size="11" font-family="monospace">AGENT: frontend · 88%</text><rect x="320" y="160" width="190" height="74" rx="12" fill="#172033" stroke="#fbbf24" stroke-width="1.5"/><text x="336" y="188" fill="#eef2f8" font-size="13" font-weight="700">T2 · Preview Assets</text><text x="336" y="210" fill="#fcd775" font-size="11" font-family="monospace">AGENT: studio · live</text><rect x="640" y="96" width="175" height="76" rx="12" fill="#1c1830" stroke="#a78bfa" stroke-width="1.5"/><text x="656" y="124" fill="#eef2f8" font-size="13" font-weight="700">T3 · Release Gate</text><text x="656" y="146" fill="#d3c2ff" font-size="11" font-family="monospace">QUEUED · Risk: 6</text></svg></div>`;
  }
  if (id === 'decisions-inbox') {
    return `<div class="col" style="flex:1;gap:10px"><div class="row"><div class="seg"><span class="pill amb">Asks (2)</span><span class="pill acc">Finds (3)</span><span class="pill vio">PRs (1)</span></div><span class="sub mono">Keys <span class="k">1</span>–<span class="k">9</span> quick decide</span></div><div class="card col" style="border-color:rgba(251,191,36,.45);background:linear-gradient(180deg,rgba(251,191,36,.08),var(--card))"><div class="row"><div class="seg"><span class="k">1</span><span class="h1">Approve preview catalog rebuild & SHA-256 lock</span></div><span class="pill jade">Recommended</span></div><div class="sub" style="line-height:1.5">Recommendation: Approve — all 41 WebP previews pass RIFF magic header and unique digest verification with zero broken slots.</div><div class="row"><div class="seg"><span class="pill jade">Approve (1)</span><span class="pill">Inspect Diff</span><span class="pill cor">Reject</span></div><span class="sub mono">from Coordinator · 1m</span></div></div><div class="card col"><div class="row"><div class="seg"><span class="k">2</span><span class="h2">Finding: Unbounded retry loop in remote relay</span></div><span class="pill cor">High</span></div><div class="sub">Suggested fix: Cap exponential backoff at 30s and emit telemetry alert.</div></div><div class="card row"><div class="seg"><span class="k">3</span><span class="h2">PR #142 · Soft-burst rate limiter ready for merge</span></div><span class="pill jade">4/4 CI green</span></div></div>`;
  }
  if (id === 'browser-annotator') {
    return `<div style="display:grid;grid-template-columns:1.35fr .85fr;gap:12px;flex:1;min-height:0"><div class="card col" style="background:#0c111b"><div class="row"><span class="pill acc">◎ Pick Element</span><span class="sub mono">http://localhost:5173/studio</span><span class="pill jade">3 Pins</span></div><div style="flex:1;border:1px solid var(--line);border-radius:10px;background:#111827;padding:16px;display:flex;flex-direction:column;gap:12px"><div style="border:2px dashed #38bdf8;border-radius:8px;padding:10px;background:rgba(56,189,248,.08);position:relative"><span class="h1">Studio Gallery Header</span><span style="position:absolute;top:-10px;right:10px;background:#38bdf8;color:#06121c;font-weight:800;font-size:10px;padding:1px 7px;border-radius:9999px">#1</span></div><div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;flex:1"><div class="card-sm" style="border:1.5px solid #fbbf24;position:relative"><span class="h2">Card A · Squircle</span><span style="position:absolute;top:-9px;right:8px;background:#fbbf24;color:#1a1300;font-weight:800;font-size:10px;padding:1px 6px;border-radius:9999px">#2</span></div><div class="card-sm" style="border:1.5px solid #a78bfa;position:relative"><span class="h2">Card B · Contrast</span><span style="position:absolute;top:-9px;right:8px;background:#a78bfa;color:#120824;font-weight:800;font-size:10px;padding:1px 6px;border-radius:9999px">#3</span></div></div></div></div><div class="card col"><span class="h2">Pinned Notes → Agent</span><div class="card-sm col"><span class="h2" style="color:#38bdf8">#1 .studio-header</span><span class="sub">Tighten vertical rhythm to 32px control height.</span></div><div class="card-sm col"><span class="h2" style="color:#fbbf24">#2 .pack-card</span><span class="sub">Use --card-radius (12px) token.</span></div><div class="card-sm col" style="margin-top:auto;border-color:rgba(56,189,248,.4)"><span class="sub">Send 3 DOM pins + selectors to active thread ↵</span></div></div></div>`;
  }
  if (id === 'interactive-docs') {
    return `<div style="display:grid;grid-template-columns:.7fr 1.4fr;gap:12px;flex:1;min-height:0"><div class="card col"><div class="row"><span class="h2">Guided Tour</span><span class="pill jade">2 / 5</span></div><div class="card-sm sub">✓ 1. Workspace Shell</div><div class="card-sm h2" style="border-color:rgba(52,211,153,.45);background:rgba(52,211,153,.1)">● 2. Slot Contracts</div><div class="card-sm sub">○ 3. OKLCH Tokens</div><div class="card-sm sub">○ 4. Preview Pipeline</div><div class="card-sm sub">○ 5. Release Gate</div></div><div class="card col" style="background:#0e131d"><div class="row"><span class="h1">Slot Contracts & Surface Tree</span><span class="pill acc">Inline Editable</span></div><div class="sub" style="line-height:1.6">Mods declare <span class="mono">allowedSlots</span> and <span class="mono">defaultSlots</span> so Kite renders matching Studio previews across right-dock, sidebar, status-bar, and titlebar pills.</div><svg viewBox="0 0 460 110" width="100%" height="110"><rect x="8" y="30" width="115" height="44" rx="8" fill="#172033" stroke="#6ea8fe"/><text x="22" y="56" fill="#eef2f8" font-size="11">mod.json</text><path d="M124 52 L166 52" stroke="#34d399" stroke-width="2"/><rect x="168" y="30" width="128" height="44" rx="8" fill="#172033" stroke="#34d399"/><text x="182" y="56" fill="#eef2f8" font-size="11">Surface Host</text><path d="M298 52 L340 52" stroke="#a78bfa" stroke-width="2"/><rect x="342" y="30" width="110" height="44" rx="8" fill="#1c1830" stroke="#a78bfa"/><text x="356" y="56" fill="#eef2f8" font-size="11">Live Slot</text></svg><div class="row" style="margin-top:auto"><span class="pill">← Prev Stop</span><span class="pill jade">Next Stop: OKLCH Tokens →</span></div></div></div>`;
  }
  if (id === 'usage-insights') {
    const fills = ['#161d2b', '#134e4a', '#0f766e', '#10b981', '#34d399'];
    const heat = Array.from({ length: 265 }, (_, i) => {
      const c = Math.floor(i / 5);
      const r = i % 5;
      return `<rect x="${c * 15}" y="${r * 14}" width="11" height="11" rx="2.5" fill="${fills[(c * 7 + r * 13 + (c > 36 ? 3 : 0)) % 5]}"/>`;
    }).join('');
    const bars = Array.from({ length: 26 }, (_, i) => {
      const h1 = 22 + ((i * 19) % 44);
      const h2 = 12 + ((i * 11) % 28);
      const h3 = 8 + ((i * 7) % 18);
      const x = i * 31 + 8;
      return `<rect x="${x}" y="${110 - h1}" width="20" height="${h1}" rx="3" fill="#6ea8fe"/><rect x="${x}" y="${110 - h1 - h2}" width="20" height="${h2}" rx="3" fill="#a78bfa"/><rect x="${x}" y="${110 - h1 - h2 - h3}" width="20" height="${h3}" rx="3" fill="#34d399"/>`;
    }).join('');
    return `<div class="col" style="flex:1;gap:10px"><div class="card col"><div class="row"><span class="h2">53-Week Activity Heatmap</span><div class="seg"><span class="pill jade">ctx 42% · exp. 4m</span><span class="pill acc">91% Cache Hit</span></div></div><svg viewBox="0 0 800 72" width="100%" height="72">${heat}</svg></div><div style="display:grid;grid-template-columns:1.35fr .65fr;gap:10px;flex:1"><div class="card col"><div class="row"><span class="h2">26-Week Stacked Model Usage</span><span class="sub">Claude · Gemini · GPT</span></div><svg viewBox="0 0 820 118" width="100%" height="118">${bars}</svg></div><div class="card col"><span class="h2">Pace-Ticked Quotas</span><div class="col"><div class="row"><span class="sub">Primary Pool</span><span class="mono">64%</span></div><div class="bar-track"><div class="bar-fill" style="width:64%;background:var(--jade)"></div></div></div><div class="col"><div class="row"><span class="sub">Prompt Cache</span><span class="mono">91%</span></div><div class="bar-track"><div class="bar-fill" style="width:91%;background:var(--accent)"></div></div></div><div class="col"><div class="row"><span class="sub">Context TTL</span><span class="mono" style="color:var(--amber)">4m 10s</span></div><div class="bar-track"><div class="bar-fill" style="width:72%;background:var(--amber)"></div></div></div></div></div></div>`;
  }
  if (id === 'database-explorer') {
    const rows = [
      ['401', '#7eecc0', 'odd/flagship-layouts', 'active', '20:54:12'],
      ['402', '#b7d4ff', 'odd/dev-instruments', 'active', '20:55:04'],
      ['403', '#d3c2ff', 'studio/preview-sha', 'verified', '20:58:19'],
      ['404', '#fcd775', 'gate/verify-design', 'passing', '20:59:01'],
    ].map(([r, c, k, s, t]) => `<div class="row mono" style="padding:8px 12px;border-top:1px solid var(--line);font-size:10px"><span>${r}</span><span style="color:${c}">${k}</span><span>${s}</span><span>${t}</span></div>`).join('');
    return `<div style="display:grid;grid-template-columns:.55fr 1.45fr;gap:12px;flex:1;min-height:0"><div class="card col"><div class="row"><span class="h2">SQLite Schema</span><span class="pill jade">RO</span></div><div class="card-sm mono" style="font-size:10px;border-color:rgba(110,168,254,.45)">▾ observations (1,420)</div><div class="card-sm mono sub" style="font-size:10px">  ▸ sessions (84)</div><div class="card-sm mono sub" style="font-size:10px">  ▸ tool_events (9,102)</div><div class="card-sm mono sub" style="font-size:10px">  ▸ memory_links (312)</div></div><div class="col" style="gap:10px"><div class="card-sm row" style="background:#0c1018"><span class="mono" style="font-size:10.5px;color:#b7d4ff">SELECT id, topic_key, status, updated_at FROM observations LIMIT 5;</span><span class="pill acc">Run RO ↵</span></div><div class="card col" style="flex:1;padding:0;overflow:hidden"><div class="row mono" style="padding:8px 12px;background:#1a2233;font-size:10px;color:var(--muted)"><span>id</span><span>topic_key</span><span>status</span><span>updated_at</span></div>${rows}</div></div></div>`;
  }
  if (id === 'services-hub') {
    return `<div style="display:grid;grid-template-columns:.75fr 1.25fr;gap:12px;flex:1;min-height:0"><div class="card col"><div class="row"><span class="h2">mprocs Services</span><span class="pill jade">3/3 Up</span></div><div class="card-sm row" style="border-color:rgba(52,211,153,.45)"><div><div class="h2">vite-dev</div><div class="sub mono">pid 18420 · 42MB</div></div><span class="pill jade">:5173</span></div><div class="card-sm row"><div><div class="h2">kite-api</div><div class="sub mono">pid 18491 · 68MB</div></div><span class="pill acc">:8787</span></div><div class="card-sm row"><div><div class="h2">mcp-bridge</div><div class="sub mono">pid 18510 · 29MB</div></div><span class="pill vio">:9100</span></div><div class="row" style="margin-top:auto"><span class="pill">Restart All</span><span class="pill cor">Stop</span></div></div><div class="card col" style="background:#0b0f17"><div class="row"><span class="h2">Live Logs · vite-dev (:5173)</span><span class="pill jade">Streaming</span></div><div class="code" style="font-size:10px;line-height:1.65"><div><span class="cm">20:58:11</span> <span class="str">[vite]</span> ready in 284 ms → http://localhost:5173</div><div><span class="cm">20:58:14</span> <span class="fn">[hmr]</span> updated src/views/studio/GalleryCard.tsx</div><div><span class="cm">20:58:22</span> <span class="str">[api]</span> GET /api/catalog/templates 200 (4ms)</div><div><span class="cm">20:58:29</span> <span class="num">[mcp]</span> connected 6 tools on :9100</div><div><span class="cm">20:58:35</span> <span class="str">[vite]</span> page reload template-packs/previews/mods</div></div></div></div>`;
  }
  if (id === 'quick-notes') {
    return `<div class="col" style="flex:1;gap:10px"><div class="card-sm row" style="background:#0c1018;border-color:rgba(110,168,254,.4)"><span class="sub">Capture quick product or UI idea for Evolution Architect & Argos…</span><span class="pill acc">Save ↵</span></div><div class="card col" style="flex:1;gap:8px"><div class="row"><span class="h2">Captured Inbox</span><span class="pill jade">Mobile Synced</span></div><div class="card-sm row"><div><div class="h2">Export SVG snapshots from Plan Blueprint DAG</div><div class="sub">kite · Evolution Architect · 3m ago</div></div><span class="pill acc">Idea</span></div><div class="card-sm row"><div><div class="h2">Add Esc shortcut badge on overlay header</div><div class="sub">kite · Argos · 18m ago</div></div><span class="pill vio">UI</span></div><div class="card-sm row"><div><div class="h2">Batch unresolved PR threads into 1 prompt</div><div class="sub">kite · Mobile capture · 1h ago</div></div><span class="pill jade">Queued</span></div></div></div>`;
  }
  const tiles = Array.from({ length: 120 }, (_, i) => {
    const x = i % 20;
    const y = Math.floor(i / 20);
    return (x + y) % 2 === 0 ? `<rect x="${x * 42}" y="${y * 44}" width="42" height="44"/>` : '';
  }).join('');
  const interns = [300, 440, 580].map((x, idx) =>
    `<rect x="${x}" y="62" width="96" height="48" fill="#263148"/><rect x="${x + 18}" y="70" width="60" height="20" fill="#0f172a"/><rect x="${x + 22}" y="74" width="52" height="12" fill="${['#38bdf8', '#fbbf24', '#34d399'][idx]}"/><rect x="${x + 36}" y="122" width="24" height="20" fill="${['#6ea8fe', '#f87171', '#34d399'][idx]}"/><rect x="${x + 40}" y="110" width="16" height="14" fill="#fed7aa"/><text x="${x + 10}" y="160" fill="#8d98ad" font-size="10" font-family="monospace">INTERN #${idx + 1}</text>`
  ).join('');
  const rack = [50, 76, 102, 128, 154].map((y, i) =>
    `<rect x="726" y="${y}" width="56" height="16" fill="#0f172a"/><rect x="732" y="${y + 5}" width="6" height="6" fill="#34d399"/><rect x="742" y="${y + 5}" width="6" height="6" fill="${i % 2 === 0 ? '#6ea8fe' : '#fbbf24'}"/>`
  ).join('');
  return `<div class="col" style="flex:1;gap:10px"><div class="card col" style="flex:1;background:#0e121d;padding:10px"><div class="row"><span class="h2">KiteVerse · Living Pixel Engineering Studio</span><div class="seg"><span class="pill vio">Coordinator + 3 Interns</span><span class="pill jade">Server Rack OK</span></div></div><svg viewBox="0 0 820 260" width="100%" height="100%" shape-rendering="crispEdges"><rect width="820" height="260" fill="#131926"/><g fill="#182032">${tiles}</g><rect x="64" y="42" width="176" height="72" fill="#2b364f"/><rect x="72" y="48" width="160" height="58" fill="#3a4a6b"/><rect x="108" y="56" width="44" height="26" fill="#0f172a"/><rect x="112" y="60" width="36" height="18" fill="#6ea8fe"/><rect x="164" y="56" width="44" height="26" fill="#0f172a"/><rect x="168" y="60" width="36" height="18" fill="#34d399"/><rect x="138" y="120" width="28" height="24" fill="#a78bfa"/><rect x="142" y="106" width="20" height="16" fill="#fde68a"/><text x="86" y="164" fill="#eef2f8" font-size="11" font-family="monospace">COORDINATOR DESK</text>${interns}<rect x="716" y="34" width="76" height="150" fill="#1e293b" stroke="#475569" stroke-width="2"/>${rack}<text x="720" y="204" fill="#7eecc0" font-size="10" font-family="monospace">RACK OK</text><rect x="16" y="218" width="788" height="32" rx="6" fill="#0c1018" stroke="rgba(255,255,255,.1)"/><text x="30" y="238" fill="#eef2f8" font-size="11" font-family="monospace">72px Ambient Strip · 4 agents active · 0 errors · coffee 98%</text></svg></div></div>`;
}

function renderMod(id, variant) {
  const m = MOD_META[id];
  if (variant === 'default') {
    return page(`<div class="stage"><div class="panel-frame"><div class="pf-head"><div class="seg"><span class="bdot" style="background:${m.accent}"></span><span class="h1">${m.title}</span><span class="pill">${id}</span></div><div class="seg"><span class="pill acc">${m.badge}</span><span class="pill">RightDock</span></div></div><div class="pf-body">${modArtwork(id)}</div></div></div>`);
  }
  if (variant === 'context') {
    return page(`<div class="app">${titlebar({ rightPills: `<span class="pill acc">${m.title}</span><span class="pill jade">Live Context</span>` })}<div class="body"><div class="sb" style="width:170px"><span class="h2">Workspaces</span><div class="card-sm h2" style="border-color:rgba(110,168,254,.45)">kite · feat/c2</div><div class="card-sm sub">canto-ui · main</div><div style="margin-top:auto" class="card-sm col"><span class="sub">Active Mod</span><span class="h2" style="color:${m.accent}">${m.title}</span></div></div><div class="main">${miniThread(`Workspace Thread · ${m.title}`, `Running ${m.title} live in Kite Studio alongside the active agent thread.`, `<span class="pill acc">${m.badge}</span>`)}</div><div class="dock" style="width:410px"><div class="row"><span class="h2">${m.title}</span><span class="pill acc">${m.badge}</span></div><div style="flex:1;display:flex;flex-direction:column;overflow:hidden;transform:scale(.92);transform-origin:top left;width:108%;height:108%">${modArtwork(id)}</div></div></div>${statusBar(m.barLeft, m.barRight)}</div>`);
  }
  if (variant === 'sidebar') {
    return page(`<div class="stage" style="align-items:stretch;padding:28px 64px"><div class="panel-frame" style="flex-direction:row"><div class="sb" style="width:310px;padding:18px;gap:12px;background:#0e121c"><div class="row"><span class="h1">Sidebar Slot</span><span class="pill acc">${id}</span></div><div class="card col" style="border-color:${m.accent};gap:8px;padding:14px"><div class="row"><span class="h2">${m.title}</span><span class="bdot" style="background:${m.accent}"></span></div>${m.sbLines.map((l) => `<div class="card-sm mono" style="font-size:10.5px">${l}</div>`).join('')}</div><div class="card-sm sub" style="margin-top:auto">Self-contained compact sidebar dock</div></div><div class="main" style="padding:20px;background:#0b0e15"><div class="row"><span class="h1">${m.title} · Sidebar View</span><span class="pill jade">${m.badge}</span></div>${miniThread('Focused Workspace', `Compact ${m.title} telemetry stays pinned in the left sidebar without consuming editor width.`, '<span class="pill">sidebar.mod-dock</span>')}</div></div></div>`);
  }
  if (variant === 'status-bar') {
    return page(`<div class="stage" style="padding:36px 40px"><div class="panel-frame"><div class="pf-body" style="justify-content:flex-end;background:linear-gradient(180deg,#0c1018,#101624);gap:18px"><div class="card col" style="max-width:520px;border-color:${m.accent}"><div class="row"><span class="h1">${m.title} · Status Bar Popover</span><span class="pill acc">${m.badge}</span></div>${m.sbLines.map((l) => `<div class="card-sm mono" style="font-size:11px">${l}</div>`).join('')}</div></div><div class="sb-bar" style="height:42px;padding:0 18px;font-size:12px;background:#0a0d14;border-top:1px solid ${m.accent}"><div class="seg"><span class="pill acc" style="height:26px;font-size:11px">${m.barLeft}</span></div><div class="seg"><span class="mono" style="color:var(--ink)">${m.barRight}</span></div></div></div></div>`);
  }
  return page(`<div class="stage" style="padding:36px 40px"><div class="panel-frame"><div class="tb" style="height:48px;padding:0 18px;border-bottom:1px solid ${m.accent}"><div class="tb-l"><div class="dots"><span class="dot r"></span><span class="dot y"></span><span class="dot g"></span></div><div class="stadium"><div class="st-it">Code</div><div class="st-it on">Thread</div></div></div><div class="tb-r"><span class="pill acc" style="height:26px;font-size:11.5px;border-color:${m.accent}">${m.pillText ?? m.badge}</span></div></div><div class="pf-body" style="align-items:flex-end;background:#0c1018"><div class="card col" style="width:430px;border-color:${m.accent}"><div class="row"><span class="h1">${m.title} · TitleBar Pill</span><span class="pill jade">Live</span></div>${m.sbLines.map((l) => `<div class="card-sm mono" style="font-size:11px">${l}</div>`).join('')}</div></div></div></div>`);
}

const TARGETS = [
  ...['board', 'plans', 'threads', 'workbench', 'workbench--code', 'zen'].map((id) => ({
    kind: 'layouts',
    file: `${id}.webp`,
    html: () => renderLayout(id),
  })),
  ...[
    ['git-workbench', ['default', 'sidebar', 'status-bar', 'context']],
    ['plan-blueprint-map', ['default', 'sidebar', 'status-bar', 'context']],
    ['decisions-inbox', ['default', 'sidebar', 'titlebar', 'status-bar', 'context']],
    ['browser-annotator', ['default', 'sidebar', 'context']],
    ['interactive-docs', ['default', 'sidebar', 'context']],
    ['usage-insights', ['default', 'titlebar', 'sidebar', 'status-bar', 'context']],
    ['database-explorer', ['default', 'sidebar', 'context']],
    ['services-hub', ['default', 'sidebar', 'status-bar', 'context']],
    ['quick-notes', ['default', 'titlebar', 'sidebar', 'status-bar', 'context']],
    ['kite-verse', ['default', 'sidebar', 'status-bar', 'context']],
  ].flatMap(([id, variants]) =>
    variants.map((variant) => ({
      kind: 'mods',
      file: variant === 'default' ? `${id}.webp` : `${id}--${variant}.webp`,
      html: () => renderMod(id, variant),
    }))
  ),
];

async function cleanupRetired() {
  const removed = [];
  for (const name of RETIRED_LAYOUTS) {
    const p = path.join(PREVIEWS_DIR, 'layouts', name);
    if (fsSync.existsSync(p)) {
      await fs.unlink(p);
      removed.push(`layouts/${name}`);
    }
  }
  const modsDir = path.join(PREVIEWS_DIR, 'mods');
  if (fsSync.existsSync(modsDir)) {
    for (const entry of await fs.readdir(modsDir)) {
      if (!entry.endsWith('.webp')) continue;
      if (RETIRED_MOD_PREFIXES.some((prefix) => entry === `${prefix}.webp` || entry.startsWith(`${prefix}--`))) {
        await fs.unlink(path.join(modsDir, entry));
        removed.push(`mods/${entry}`);
      }
    }
  }
  return removed;
}

async function renderWebpBuffer(browserPage, html) {
  await browserPage.setContent(html, { waitUntil: 'domcontentloaded' });
  const png = await browserPage.screenshot({ type: 'png' });
  const dataUrl = `data:image/png;base64,${png.toString('base64')}`;
  const webpUrl = await browserPage.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext('2d').drawImage(img, 0, 0);
    return canvas.toDataURL('image/webp', 0.9);
  }, dataUrl);
  const prefix = 'data:image/webp;base64,';
  if (!webpUrl.startsWith(prefix)) throw new Error('Canvas WebP encoding failed');
  const buf = Buffer.from(webpUrl.slice(prefix.length), 'base64');
  if (buf.length < 16 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') {
    throw new Error('Invalid RIFF/WEBP magic bytes');
  }
  return buf;
}

async function verifyGeneratedPreviews(generatedSet) {
  const seen = new Map();
  let total = 0;
  for (const kind of ['layouts', 'mods']) {
    const dir = path.join(PREVIEWS_DIR, kind);
    for (const name of (await fs.readdir(dir)).filter((f) => f.endsWith('.webp')).sort()) {
      const buf = await fs.readFile(path.join(dir, name));
      if (buf.length < 16 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') {
        throw new Error(`Invalid WebP header: ${kind}/${name}`);
      }
      const sha = crypto.createHash('sha256').update(buf).digest('hex');
      const rel = `${kind}/${name}`;
      if (seen.has(sha) && (generatedSet.has(rel) || generatedSet.has(seen.get(sha)))) {
        throw new Error(`Duplicate SHA-256 between ${seen.get(sha)} and ${rel}`);
      }
      seen.set(sha, rel);
      total += 1;
    }
  }
  return total;
}

function resolveBrowserExecutable() {
  const candidates = [
    chromium.executablePath(),
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ];
  return candidates.find((p) => p && fsSync.existsSync(p)) ?? undefined;
}

async function main() {
  await fs.mkdir(path.join(PREVIEWS_DIR, 'layouts'), { recursive: true });
  await fs.mkdir(path.join(PREVIEWS_DIR, 'mods'), { recursive: true });
  const removed = await cleanupRetired();
  const executablePath = resolveBrowserExecutable();
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : { channel: 'msedge' }),
    args: ['--disable-gpu', '--no-first-run', '--no-default-browser-check'],
  });
  const generated = [];
  try {
    const browserPage = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
    for (const target of TARGETS) {
      const buf = await renderWebpBuffer(browserPage, target.html());
      const outPath = path.join(PREVIEWS_DIR, target.kind, target.file);
      await fs.writeFile(outPath, buf);
      generated.push({ rel: `${target.kind}/${target.file}`, bytes: buf.length });
    }
  } finally {
    await browser.close();
  }
  const generatedSet = new Set(generated.map((g) => g.rel));
  const verifiedCount = await verifyGeneratedPreviews(generatedSet);
  console.log(`[render-flagship-previews] Removed ${removed.length} retired previews, generated ${generated.length} WebP previews, verified ${verifiedCount} total RIFF/WEBP assets (${generatedSet.size} unique flagship SHA-256).`);
  for (const g of generated) console.log(`  - ${g.rel} (${(g.bytes / 1024).toFixed(1)} KB)`);
}

main().catch((err) => {
  console.error('[render-flagship-previews] FAILED:', err?.message || err);
  process.exit(1);
});
