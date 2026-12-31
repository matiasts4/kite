//! Shadow-DOM live agent overlay scripts featuring the perimeter glow aura,
//! input shield, top-center intent status pill (`Pause` / `Done` / `×`),
//! instant `Esc`/viewport-click human takeover, and smooth animated cursor.

use serde_json::json;

/// Shared Shadow-DOM bootstrap providing the soft inward edge glow aura (`#kite-edge-aura`),
/// user input blocking shield (`#kite-input-shield`), takeover hint pill (`#kite-lock-hint`),
/// top-center live intent & takeover pill (`#kite-stop-pill` / `#kite-stop-btn` / `#kite-done-btn` / `#kite-detach-btn`),
/// and `window.__kiteAgentKeyGuard` capture listener with instant `Escape` takeover.
pub const LIVE_AGENT_ENSURE_OVERLAY_PRELUDE_JS: &str = r#"const ensureKiteOverlay = (stopNonce) => {
  window.__kiteAgentActive = true;
  window.__kiteAgentLocked = true;
  if (typeof window.__kiteAgentPassthrough !== 'boolean') {
    window.__kiteAgentPassthrough = false;
  }
  let host = document.getElementById('kite-agent-activity-overlay');
  if (!host) {
    host = document.createElement('div');
    host.id = 'kite-agent-activity-overlay';
    host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646;contain:layout style;';
    (document.documentElement || document.body).appendChild(host);
  }
  const root = host.shadowRoot || host.attachShadow({ mode: 'open' });
  if (!root.querySelector('[data-kite="style"]')) {
    const st = document.createElement('style');
    st.setAttribute('data-kite', 'style');
    st.textContent = `
      @keyframes kiteAuraPulse {
        0%, 100% { opacity: 0.55; }
        50% { opacity: 0.95; }
      }
      @keyframes kiteDotPulse {
        0%, 100% { opacity: 0.72; transform: scale(0.95); }
        50% { opacity: 1; transform: scale(1.12); }
      }
      @keyframes kiteRipple {
        0% { transform: translate(-50%, -50%) scale(0.35); opacity: 0.95; }
        100% { transform: translate(-50%, -50%) scale(1.9); opacity: 0; }
      }
      #kite-edge-aura {
        position: fixed;
        inset: 0;
        pointer-events: none;
        contain: strict;
        will-change: opacity;
        box-shadow:
          inset 0 0 12px 1px rgba(92,143,255,0.28),
          inset 0 0 0 2px rgba(92,143,255,0.82);
        animation: kiteAuraPulse 2.4s ease-in-out infinite;
      }
      #kite-input-shield {
        position: fixed;
        inset: 0;
        background: transparent;
        cursor: not-allowed;
      }
      #kite-lock-hint {
        position: fixed;
        left: 50%;
        bottom: 62px;
        transform: translateX(-50%);
        padding: 5px 12px;
        border-radius: 9999px;
        background: rgba(16,23,38,0.92);
        color: #e6edff;
        border: 1px solid rgba(92,143,255,0.68);
        font: 600 11px/14px system-ui,sans-serif;
        pointer-events: none;
        box-shadow: 0 4px 14px rgba(0,0,0,0.4);
        opacity: 0;
        transition: opacity 180ms ease;
        white-space: nowrap;
      }
      #kite-stop-pill {
        position: fixed;
        left: 50%;
        top: 14px;
        transform: translateX(-50%);
        display: inline-flex;
        align-items: center;
        gap: 6px;
        max-width: calc(100vw - 24px);
        padding: 4px 6px 4px 12px;
        border-radius: 9999px;
        background: rgba(15, 20, 32, 0.96);
        border: 1px solid rgba(92, 143, 255, 0.56);
        box-shadow: 0 6px 18px rgba(0, 0, 0, 0.42);
        color: #e6edff;
        font: 500 11px/14px system-ui,sans-serif;
        z-index: 5;
      }
      #kite-stop-pill[data-mode="takeover"] {
        border-color: rgba(245, 158, 11, 0.72);
      }
      #kite-stop-pill[data-mode="takeover"] #kite-stop-dot {
        background: #f59e0b;
        box-shadow: 0 0 8px rgba(245, 158, 11, 0.85);
        animation: none;
      }
      #kite-stop-dot {
        flex: none;
        width: 6px;
        height: 6px;
        border-radius: 9999px;
        background: #5c8fff;
        box-shadow: 0 0 8px rgba(92,143,255,0.85);
        animation: kiteDotPulse 2s ease-in-out infinite;
      }
      #kite-stop-status {
        min-width: 0;
        max-width: 240px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: #e6edff;
      }
      #kite-stop-btn {
        flex: none;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 5px;
        height: 26px;
        padding: 0 11px;
        border-radius: 9999px;
        border: 1px solid rgba(239,68,68,0.68);
        background: rgba(239,68,68,0.18);
        color: #fca5a5;
        font: 600 11px/14px system-ui,sans-serif;
        cursor: pointer;
        white-space: nowrap;
        transition: background-color 140ms ease, border-color 140ms ease;
      }
      #kite-stop-btn:hover {
        background: rgba(239,68,68,0.3);
        border-color: rgba(248,113,113,0.9);
        color: #fee2e2;
      }
      #kite-done-btn {
        flex: none;
        display: none;
        align-items: center;
        justify-content: center;
        height: 26px;
        padding: 0 11px;
        border-radius: 9999px;
        border: 1px solid rgba(92, 143, 255, 0.7);
        background: rgba(92, 143, 255, 0.22);
        color: #dbeafe;
        font: 600 11px/14px system-ui,sans-serif;
        cursor: pointer;
        white-space: nowrap;
      }
      #kite-detach-btn {
        flex: none;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 26px;
        height: 26px;
        border-radius: 9999px;
        border: 1px solid rgba(148, 163, 184, 0.35);
        background: transparent;
        color: #cbd5e1;
        font: 600 13px/1 system-ui,sans-serif;
        cursor: pointer;
      }
      #kite-detach-btn:hover {
        background: rgba(239, 68, 68, 0.24);
        color: #fee2e2;
      }
      #kite-cursor {
        position: fixed;
        left: 0;
        top: 0;
        pointer-events: none;
        will-change: transform, opacity;
        transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 320ms ease;
      }
      .kite-ripple {
        position: fixed;
        width: 26px;
        height: 26px;
        border-radius: 9999px;
        border: 2px solid rgba(92,143,255,0.9);
        background: rgba(92,143,255,0.16);
        pointer-events: none;
        animation: kiteRipple 480ms cubic-bezier(0.16, 1, 0.3, 1) forwards;
      }
      @media (prefers-reduced-motion: reduce) {
        #kite-edge-aura, #kite-stop-dot {
          animation: none;
          opacity: 0.82;
        }
      }
    `;
    try { root.appendChild(st); } catch {}
  }

  if (!root.getElementById('kite-edge-aura')) {
    const aura = document.createElement('div');
    aura.id = 'kite-edge-aura';
    root.appendChild(aura);
  }

  const flashLockHint = () => {
    const curHost = document.getElementById('kite-agent-activity-overlay');
    const curHint = curHost && curHost.shadowRoot
      ? curHost.shadowRoot.getElementById('kite-lock-hint')
      : null;
    if (!curHint) return;
    curHint.style.opacity = '1';
    if (window.__kiteAgentHintTimer) clearTimeout(window.__kiteAgentHintTimer);
    window.__kiteAgentHintTimer = setTimeout(() => {
      try {
        const h2 = document.getElementById('kite-agent-activity-overlay');
        const el = h2 && h2.shadowRoot ? h2.shadowRoot.getElementById('kite-lock-hint') : null;
        if (el) el.style.opacity = '0';
      } catch {}
    }, 2200);
  };

  const enterTakeoverMode = (reasonText) => {
    if (typeof window.__kiteAgentControl === 'function' && stopNonce) {
      try { window.__kiteAgentControl('stop:' + stopNonce); } catch {}
    }
    window.__kiteAgentActive = false;
    window.__kiteAgentLocked = false;
    window.__kiteAgentPassthrough = false;
    const sEl = root.getElementById('kite-input-shield');
    if (sEl) sEl.style.pointerEvents = 'none';
    const auraEl = root.getElementById('kite-edge-aura');
    if (auraEl) auraEl.style.display = 'none';
    const pillEl = root.getElementById('kite-stop-pill');
    if (pillEl) {
      pillEl.setAttribute('data-mode', 'takeover');
      pillEl.style.pointerEvents = 'auto';
    }
    const statusNode = root.getElementById('kite-stop-status');
    if (statusNode) {
      statusNode.textContent = "You're in control · " + (reasonText || 'Manual pause');
    }
    const pauseNode = root.getElementById('kite-stop-btn');
    if (pauseNode) pauseNode.style.display = 'none';
    const doneNode = root.getElementById('kite-done-btn');
    if (doneNode) doneNode.style.display = 'inline-flex';
  };

  let shield = root.getElementById('kite-input-shield');
  if (!shield) {
    shield = document.createElement('div');
    shield.id = 'kite-input-shield';
    shield.addEventListener('pointerdown', (e) => {
      if (window.__kiteAgentPassthrough) return;
      e.preventDefault();
      e.stopPropagation();
      enterTakeoverMode('Manual pause');
    }, { passive: false });
    const blockEvent = (e) => {
      if (window.__kiteAgentPassthrough || !window.__kiteAgentLocked) return;
      e.preventDefault();
      e.stopPropagation();
      flashLockHint();
    };
    for (const evt of ['mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu', 'wheel', 'touchstart', 'touchmove']) {
      shield.addEventListener(evt, blockEvent, { passive: false });
    }
    root.appendChild(shield);
  }
  shield.style.pointerEvents = window.__kiteAgentPassthrough ? 'none' : 'auto';

  if (!root.getElementById('kite-lock-hint')) {
    const hint = document.createElement('div');
    hint.id = 'kite-lock-hint';
    hint.textContent = 'Press Esc or click anywhere to take control';
    root.appendChild(hint);
  }

  let stopPill = root.getElementById('kite-stop-pill');
  if (!stopPill) {
    stopPill = document.createElement('div');
    stopPill.id = 'kite-stop-pill';
    stopPill.setAttribute('data-mode', 'agent');
    const dot = document.createElement('span');
    dot.id = 'kite-stop-dot';
    const statusEl = document.createElement('span');
    statusEl.id = 'kite-stop-status';
    statusEl.textContent = 'Agent active';
    const stopBtn = document.createElement('button');
    stopBtn.id = 'kite-stop-btn';
    stopBtn.type = 'button';
    const btnText = document.createElement('span');
    btnText.textContent = 'Pause';
    stopBtn.appendChild(btnText);
    const doneBtn = document.createElement('button');
    doneBtn.id = 'kite-done-btn';
    doneBtn.type = 'button';
    doneBtn.textContent = 'Done';
    const detachBtn = document.createElement('button');
    detachBtn.id = 'kite-detach-btn';
    detachBtn.type = 'button';
    detachBtn.textContent = '×';
    detachBtn.setAttribute('aria-label', 'Detach agent');
    for (const evt of ['pointerdown', 'mousedown', 'mouseup', 'dblclick', 'contextmenu', 'wheel', 'touchstart']) {
      stopPill.addEventListener(evt, (e) => {
        e.stopPropagation();
      });
    }
    stopPill.appendChild(dot);
    stopPill.appendChild(statusEl);
    stopPill.appendChild(stopBtn);
    stopPill.appendChild(doneBtn);
    stopPill.appendChild(detachBtn);
    root.appendChild(stopPill);
  }
  stopPill.setAttribute('data-mode', 'agent');
  stopPill.style.pointerEvents = window.__kiteAgentPassthrough ? 'none' : 'auto';
  const auraRestore = root.getElementById('kite-edge-aura');
  if (auraRestore) auraRestore.style.display = '';
  const stopBtnEl = root.getElementById('kite-stop-btn');
  if (stopBtnEl) {
    stopBtnEl.style.display = 'inline-flex';
    stopBtnEl.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      enterTakeoverMode('Manual pause');
    };
  }
  const doneBtnEl = root.getElementById('kite-done-btn');
  if (doneBtnEl) {
    doneBtnEl.style.display = 'none';
    doneBtnEl.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (typeof window.__kiteAgentControl === 'function' && stopNonce) {
        try { window.__kiteAgentControl('resume:' + stopNonce); } catch {}
      }
      window.__kiteAgentActive = true;
      window.__kiteAgentLocked = true;
      const s2 = root.getElementById('kite-input-shield');
      if (s2) s2.style.pointerEvents = 'auto';
      const a2 = root.getElementById('kite-edge-aura');
      if (a2) a2.style.display = '';
      stopPill.setAttribute('data-mode', 'agent');
      if (stopBtnEl) stopBtnEl.style.display = 'inline-flex';
      doneBtnEl.style.display = 'none';
      const st2 = root.getElementById('kite-stop-status');
      if (st2) st2.textContent = 'Resuming agent…';
    };
  }
  const detachBtnEl = root.getElementById('kite-detach-btn');
  if (detachBtnEl) {
    detachBtnEl.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (typeof window.__kiteAgentControl === 'function' && stopNonce) {
        try { window.__kiteAgentControl('detach:' + stopNonce); } catch {}
      }
      window.__kiteAgentActive = false;
      window.__kiteAgentLocked = false;
      window.__kiteAgentPassthrough = false;
      if (window.__kiteAgentHighlightTimer) { clearTimeout(window.__kiteAgentHighlightTimer); window.__kiteAgentHighlightTimer = null; }
      if (window.__kiteAgentHighlightHideTimer) { clearTimeout(window.__kiteAgentHighlightHideTimer); window.__kiteAgentHighlightHideTimer = null; }
      if (window.__kiteAgentCursorIdleTimer) { clearTimeout(window.__kiteAgentCursorIdleTimer); window.__kiteAgentCursorIdleTimer = null; }
      if (window.__kiteAgentStatusTimer) { clearTimeout(window.__kiteAgentStatusTimer); window.__kiteAgentStatusTimer = null; }
      if (window.__kiteAgentHintTimer) { clearTimeout(window.__kiteAgentHintTimer); window.__kiteAgentHintTimer = null; }
      if (window.__kiteAgentKeyGuard) {
        for (const evt of ['keydown', 'keypress', 'keyup', 'wheel']) {
          try { window.removeEventListener(evt, window.__kiteAgentKeyGuard, { capture: true }); } catch {}
        }
        try { delete window.__kiteAgentKeyGuard; } catch {}
      }
      const curOverlay = document.getElementById('kite-agent-activity-overlay');
      if (curOverlay) curOverlay.remove();
    };
  }

  if (!window.__kiteAgentKeyGuard) {
    window.__kiteAgentKeyGuard = (e) => {
      if (!window.__kiteAgentLocked || window.__kiteAgentPassthrough) return;
      if (e.type === 'keydown' && (e.key === 'Escape' || e.code === 'Escape')) {
        e.preventDefault();
        e.stopImmediatePropagation();
        enterTakeoverMode('Manual pause');
        return;
      }
      const curHost = document.getElementById('kite-agent-activity-overlay');
      const curPill = curHost && curHost.shadowRoot
        ? curHost.shadowRoot.getElementById('kite-stop-pill')
        : null;
      if (curPill && typeof e.composedPath === 'function' && e.composedPath().includes(curPill)) {
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      flashLockHint();
    };
    for (const evt of ['keydown', 'keypress', 'keyup', 'wheel']) {
      window.addEventListener(evt, window.__kiteAgentKeyGuard, { capture: true, passive: false });
    }
  }
  return root;
};"#;

/// Mounts the soft perimeter glow aura + user input lock shield + top-center pill.
pub fn build_live_agent_lock_script(label: Option<&str>, stop_nonce: &str) -> String {
    let label_j = match label.map(str::trim).filter(|s| !s.is_empty()) {
        Some(l) => serde_json::to_string(l).unwrap_or_else(|_| "null".to_string()),
        None => "null".to_string(),
    };
    let nonce_j = serde_json::to_string(stop_nonce).unwrap_or_else(|_| "\"\"".to_string());
    format!(
        r#"(() => {{
  {LIVE_AGENT_ENSURE_OVERLAY_PRELUDE_JS}
  const root = ensureKiteOverlay({nonce_j});
  const labelText = {label_j};
  const statusEl = root.getElementById('kite-stop-status');
  if (statusEl) {{
    statusEl.textContent = labelText || 'Agent active';
  }}
  return true;
}})()"#
    )
}

/// Toggles `#kite-input-shield` and `#kite-stop-pill` pass-through around synthetic CDP input.
pub fn build_live_agent_shield_passthrough_script(enabled: bool) -> String {
    let flag = if enabled { "true" } else { "false" };
    let pe = if enabled { "none" } else { "auto" };
    format!(
        r#"(() => {{
  window.__kiteAgentPassthrough = {flag};
  const h = document.getElementById('kite-agent-activity-overlay');
  const sr = h && h.shadowRoot ? h.shadowRoot : null;
  if (sr) {{
    const s = sr.getElementById('kite-input-shield');
    if (s) s.style.pointerEvents = '{pe}';
    const p = sr.getElementById('kite-stop-pill');
    if (p) p.style.pointerEvents = '{pe}';
  }}
  return true;
}})()"#
    )
}

/// Builds a persistent Shadow-DOM live agent overlay featuring `#kite-edge-aura`,
/// `#kite-input-shield`, top-center `#kite-stop-pill`, smooth animated cursor, and click ripple.
pub fn build_live_agent_cursor_script(
    _action_kind: &str,
    label: &str,
    target_point: Option<(f64, f64)>,
    target_rect: Option<(f64, f64, f64, f64)>,
    trigger_ripple: bool,
    stop_nonce: &str,
) -> String {
    let label_j = serde_json::to_string(label).unwrap_or_else(|_| "\"\"".to_string());
    let nonce_j = serde_json::to_string(stop_nonce).unwrap_or_else(|_| "\"\"".to_string());
    let pt_j = match target_point {
        Some((x, y)) => json!({ "x": x, "y": y }).to_string(),
        None => "null".to_string(),
    };
    let rect_j = match target_rect {
        Some((x, y, w, h)) => json!({ "x": x, "y": y, "w": w, "h": h }).to_string(),
        None => "null".to_string(),
    };
    let ripple_flag = if trigger_ripple { "true" } else { "false" };
    format!(
        r#"(() => {{
  {LIVE_AGENT_ENSURE_OVERLAY_PRELUDE_JS}
  const root = ensureKiteOverlay({nonce_j});

  const labelText = {label_j};
  const statusEl = root.getElementById('kite-stop-status');
  if (window.__kiteAgentStatusTimer) {{
    clearTimeout(window.__kiteAgentStatusTimer);
    window.__kiteAgentStatusTimer = null;
  }}
  if (statusEl) {{
    statusEl.textContent = labelText || 'Agent active';
    if (labelText && labelText !== 'Agent active') {{
      window.__kiteAgentStatusTimer = setTimeout(() => {{
        try {{
          const h2 = document.getElementById('kite-agent-activity-overlay');
          const s2 = h2 && h2.shadowRoot ? h2.shadowRoot.getElementById('kite-stop-status') : null;
          if (s2) s2.textContent = 'Agent active';
        }} catch {{}}
      }}, 1500);
    }}
  }}

  let box = root.querySelector('[data-kite="box"]');
  if (!box) {{
    box = document.createElement('div');
    box.setAttribute('data-kite', 'box');
    box.style.cssText = 'position:fixed;box-sizing:border-box;border:2px solid #5c8fff;border-radius:6px;background:rgba(92,143,255,0.13);pointer-events:none;transition:opacity 280ms ease;display:none;';
    root.appendChild(box);
  }}
  const r = {rect_j};
  if (window.__kiteAgentHighlightTimer) {{
    clearTimeout(window.__kiteAgentHighlightTimer);
    window.__kiteAgentHighlightTimer = null;
  }}
  if (window.__kiteAgentHighlightHideTimer) {{
    clearTimeout(window.__kiteAgentHighlightHideTimer);
    window.__kiteAgentHighlightHideTimer = null;
  }}
  if (r && r.w > 0 && r.h > 0) {{
    box.style.display = 'block';
    box.style.opacity = '0.9';
    box.style.left = r.x + 'px';
    box.style.top = r.y + 'px';
    box.style.width = r.w + 'px';
    box.style.height = r.h + 'px';
    window.__kiteAgentHighlightTimer = setTimeout(() => {{
      if (box) box.style.opacity = '0';
    }}, 550);
    window.__kiteAgentHighlightHideTimer = setTimeout(() => {{
      if (box) box.style.display = 'none';
    }}, 850);
  }} else {{
    box.style.opacity = '0';
    box.style.display = 'none';
  }}

  const pt = {pt_j};
  const oldTag = root.getElementById('kite-cursor-tag');
  if (oldTag) oldTag.remove();
  let cursor = root.getElementById('kite-cursor');
  let cursorCreated = false;
  if (!cursor) {{
    cursorCreated = true;
    cursor = document.createElement('div');
    cursor.id = 'kite-cursor';
    cursor.style.cssText = 'position:fixed;left:0;top:0;pointer-events:none;will-change:transform,opacity;transition:transform 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 320ms ease;';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '20');
    svg.setAttribute('height', '20');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.style.cssText = 'display:block;filter:drop-shadow(0 2px 5px rgba(0,0,0,0.45));';
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M4 3L19.5 11.2L12.5 13.4L9.2 20L4 3Z');
    path.setAttribute('fill', '#5c8fff');
    path.setAttribute('stroke', '#0b1220');
    path.setAttribute('stroke-width', '1.8');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
    cursor.appendChild(svg);
    root.appendChild(cursor);
  }}
  cursor.style.opacity = '1';
  if (window.__kiteAgentCursorIdleTimer) {{
    clearTimeout(window.__kiteAgentCursorIdleTimer);
    window.__kiteAgentCursorIdleTimer = null;
  }}
  window.__kiteAgentCursorIdleTimer = setTimeout(() => {{
    try {{
      const h2 = document.getElementById('kite-agent-activity-overlay');
      const c2 = h2 && h2.shadowRoot ? h2.shadowRoot.getElementById('kite-cursor') : null;
      if (c2) c2.style.opacity = '0.45';
    }} catch {{}}
  }}, 1800);

  const prev = window.__kiteAgentCursorPos || {{ x: Math.round(window.innerWidth * 0.5), y: 24 }};
  const next = pt && Number.isFinite(pt.x) && Number.isFinite(pt.y) ? pt : prev;
  if (cursorCreated) {{
    cursor.style.transform = 'translate3d(' + prev.x + 'px,' + prev.y + 'px,0)';
    void cursor.getBoundingClientRect();
  }}
  cursor.style.transform = 'translate3d(' + next.x + 'px,' + next.y + 'px,0)';
  window.__kiteAgentCursorPos = {{ x: next.x, y: next.y }};

  if ({ripple_flag} && pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {{
    const ring = document.createElement('div');
    ring.className = 'kite-ripple';
    ring.style.cssText = 'position:fixed;width:26px;height:26px;border-radius:9999px;border:2px solid rgba(92,143,255,0.92);background:rgba(92,143,255,0.16);pointer-events:none;left:' + next.x + 'px;top:' + next.y + 'px;transform:translate(-50%,-50%) scale(0.35);';
    root.appendChild(ring);
    if (typeof ring.animate === 'function') {{
      ring.animate(
        [
          {{ transform: 'translate(-50%,-50%) scale(0.35)', opacity: 0.95 }},
          {{ transform: 'translate(-50%,-50%) scale(1.9)', opacity: 0 }}
        ],
        {{ duration: 480, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }}
      );
    }}
    setTimeout(() => {{ try {{ ring.remove(); }} catch {{}} }}, 500);
  }}
  return true;
}})()"#
    )
}

#[allow(dead_code)]
pub fn build_live_agent_overlay_script(
    label: &str,
    rect: Option<(f64, f64, f64, f64)>,
    stop_nonce: &str,
) -> String {
    let point = rect.map(|(x, y, w, h)| (x + w / 2.0, y + h / 2.0));
    build_live_agent_cursor_script("step", label, point, rect, false, stop_nonce)
}

pub fn build_live_agent_persistence_script(stop_nonce: &str) -> String {
    let nonce_j = serde_json::to_string(stop_nonce).unwrap_or_else(|_| "\"\"".to_string());
    format!(
        r#"(() => {{
  {LIVE_AGENT_ENSURE_OVERLAY_PRELUDE_JS}
  const mount = () => {{
    if (window.__kiteAgentActive === false) return;
    ensureKiteOverlay({nonce_j});
  }};
  if (document.readyState === 'loading') {{
    window.addEventListener('DOMContentLoaded', mount, {{ once: true }});
  }} else {{
    mount();
  }}
}})()"#
    )
}
