//! Pure DOM/CDP interaction helpers, keyboard combo parser, visibility/occlusion
//! reconciliation, Set-of-Mark overlays, live in-page agent pulse, and host-facts receipts.

use std::collections::{HashMap, HashSet};

use kite_ctx::browser_cache::AxNode;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct JsDialogState {
    pub dialog_type: String,
    pub message: String,
    pub default_prompt: Option<String>,
    pub url: String,
    pub opened_at_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TabHostFacts {
    pub visited_origins: Vec<String>,
    pub blocked_origins: Vec<String>,
    pub pending_approvals: usize,
    pub paused_for_auth: bool,
    pub console_error_count: usize,
    pub network_error_count: usize,
    pub last_screenshot_sha256: Option<String>,
    pub active_dialog: Option<JsDialogState>,
    pub last_auto_dismissed_dialog: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DomInteractiveRect {
    pub role: String,
    pub name: String,
    pub tag: String,
    pub css_selector: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub in_viewport: bool,
    pub occluded: bool,
    pub clickable_non_aria: bool,
    #[serde(default)]
    pub landmark: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SomBox {
    pub ref_id: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeyComboSpec {
    pub key: String,
    pub code: String,
    pub windows_virtual_key_code: u32,
    /// CDP Input modifier bitmask: Alt=1, Ctrl=2, Meta=4, Shift=8.
    pub modifiers: u8,
}

/// Parses keyboard shortcuts like `"Ctrl+K"`, `"Shift+Enter"`, `"Alt+ArrowLeft"`, or `"Enter"`.
pub fn parse_key_combo(raw: &str) -> KeyComboSpec {
    let parts: Vec<&str> = raw
        .split('+')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    if parts.is_empty() {
        return KeyComboSpec {
            key: "Enter".to_string(),
            code: "Enter".to_string(),
            windows_virtual_key_code: 13,
            modifiers: 0,
        };
    }

    let mut modifiers: u8 = 0;
    let mut main_part = parts[parts.len() - 1];
    if parts.len() > 1 {
        for part in &parts[..parts.len() - 1] {
            match part.to_ascii_lowercase().as_str() {
                "alt" | "option" => modifiers |= 1,
                "ctrl" | "control" => modifiers |= 2,
                "meta" | "cmd" | "command" | "super" | "win" => modifiers |= 4,
                "shift" => modifiers |= 8,
                _ => {}
            }
        }
    } else if matches!(
        main_part.to_ascii_lowercase().as_str(),
        "alt" | "ctrl" | "control" | "shift" | "meta"
    ) {
        // Standalone modifier key press.
        main_part = parts[0];
    }

    let (key, code, vk) = match main_part.to_ascii_lowercase().as_str() {
        "enter" | "return" => ("Enter".to_string(), "Enter".to_string(), 13),
        "escape" | "esc" => ("Escape".to_string(), "Escape".to_string(), 27),
        "tab" => ("Tab".to_string(), "Tab".to_string(), 9),
        "backspace" => ("Backspace".to_string(), "Backspace".to_string(), 8),
        "delete" | "del" => ("Delete".to_string(), "Delete".to_string(), 46),
        "arrowup" | "up" => ("ArrowUp".to_string(), "ArrowUp".to_string(), 38),
        "arrowdown" | "down" => ("ArrowDown".to_string(), "ArrowDown".to_string(), 40),
        "arrowleft" | "left" => ("ArrowLeft".to_string(), "ArrowLeft".to_string(), 37),
        "arrowright" | "right" => ("ArrowRight".to_string(), "ArrowRight".to_string(), 39),
        "home" => ("Home".to_string(), "Home".to_string(), 36),
        "end" => ("End".to_string(), "End".to_string(), 35),
        "pageup" => ("PageUp".to_string(), "PageUp".to_string(), 33),
        "pagedown" => ("PageDown".to_string(), "PageDown".to_string(), 34),
        "space" | " " => (" ".to_string(), "Space".to_string(), 32),
        f if f.starts_with('f') && f.len() <= 3 => {
            if let Ok(num) = f[1..].parse::<u32>() {
                if (1..=12).contains(&num) {
                    (format!("F{num}"), format!("F{num}"), 111 + num)
                } else {
                    (main_part.to_string(), main_part.to_string(), 0)
                }
            } else {
                (main_part.to_string(), main_part.to_string(), 0)
            }
        }
        other if other.chars().count() == 1 => {
            let ch = other.chars().next().unwrap();
            if ch.is_ascii_alphabetic() {
                let upper = ch.to_ascii_uppercase();
                let key_str = if (modifiers & 8) != 0 {
                    upper.to_string()
                } else {
                    ch.to_string()
                };
                (key_str, format!("Key{upper}"), upper as u32)
            } else if ch.is_ascii_digit() {
                (ch.to_string(), format!("Digit{ch}"), ch as u32)
            } else {
                (main_part.to_string(), main_part.to_string(), 0)
            }
        }
        _ => (main_part.to_string(), main_part.to_string(), 0),
    };

    KeyComboSpec {
        key,
        code,
        windows_virtual_key_code: vk,
        modifiers,
    }
}

/// JS helper that resolves CSS selectors across the main document, open Shadow DOM roots,
/// and same-origin `iframe` documents, returning center coordinates in top-level viewport CSS px.
pub fn deep_query_center_script(selector: &str) -> String {
    let sel_json = serde_json::to_string(selector).unwrap_or_else(|_| "\"\"".to_string());
    format!(
        r#"(() => {{
  const sel = {sel_json};
  const findDeep = (root, ox, oy, depth) => {{
    if (!root || depth > 8) return null;
    try {{
      const direct = root.querySelector(sel);
      if (direct) return {{ el: direct, ox, oy }};
    }} catch (_e) {{}}
    const all = root.querySelectorAll ? root.querySelectorAll('*') : [];
    for (let i = 0; i < all.length; i++) {{
      const node = all[i];
      if (node.id === 'kite-agent-activity-overlay' || node.id === 'kite-som-overlay') continue;
      if (node.shadowRoot) {{
        const inShadow = findDeep(node.shadowRoot, ox, oy, depth + 1);
        if (inShadow) return inShadow;
      }}
      if (node.tagName === 'IFRAME') {{
        try {{
          const doc = node.contentDocument;
          if (doc) {{
            const fr = node.getBoundingClientRect();
            const inFrame = findDeep(doc, ox + fr.left, oy + fr.top, depth + 1);
            if (inFrame) return inFrame;
          }}
        }} catch (_crossOrigin) {{}}
      }}
    }}
    return null;
  }};
  const hit = findDeep(document, 0, 0, 0);
  if (!hit || !hit.el) return null;
  try {{ hit.el.scrollIntoView({{ block: 'center', inline: 'center' }}); }} catch (_e) {{}}
  const r = hit.el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  return {{
    x: hit.ox + r.left + r.width / 2,
    y: hit.oy + r.top + r.height / 2,
    width: r.width,
    height: r.height
  }};
}})()"#
    )
}

/// React/Vue/Angular controlled-input & contenteditable clear/focus helper.
pub const REACT_SAFE_CLEAR_AND_FOCUS_JS: &str = r#"(() => {
  const el = document.activeElement;
  if (!el) return false;
  if (el.isContentEditable) {
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(el);
    sel?.removeAllRanges();
    sel?.addRange(range);
    el.textContent = '';
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
    return true;
  }
  const proto = el.tagName === 'TEXTAREA'
    ? window.HTMLTextAreaElement?.prototype
    : window.HTMLInputElement?.prototype;
  const descriptor = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;
  if (descriptor && typeof descriptor.set === 'function') {
    descriptor.set.call(el, '');
  } else if ('value' in el) {
    el.value = '';
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()"#;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ActionabilityResult {
    pub ok: bool,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub obscured_by: Option<String>,
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
    #[serde(default)]
    pub width: f64,
    #[serde(default)]
    pub height: f64,
    #[serde(default)]
    pub tag: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub disabled: bool,
}

/// Parses the JSON payload returned by `build_fused_actionability_and_box_script`.
pub fn parse_actionability_result(val: &Value) -> ActionabilityResult {
    match val {
        Value::Object(_) => serde_json::from_value::<ActionabilityResult>(val.clone())
            .unwrap_or_else(|_| ActionabilityResult {
                ok: false,
                reason: Some("invalid_actionability_payload".to_string()),
                ..Default::default()
            }),
        Value::String(raw) => serde_json::from_str::<ActionabilityResult>(raw)
            .unwrap_or_else(|_| ActionabilityResult {
                ok: false,
                reason: Some("invalid_actionability_payload".to_string()),
                ..Default::default()
            }),
        Value::Null => ActionabilityResult {
            ok: false,
            reason: Some("element_not_found".to_string()),
            ..Default::default()
        },
        _ => ActionabilityResult {
            ok: false,
            reason: Some("invalid_actionability_payload".to_string()),
            ..Default::default()
        },
    }
}

/// Fused single-`Runtime.evaluate` script that:
/// 1. Temporarily suspends `#kite-input-shield` / `#kite-stop-pill` pointer-events (when `suspend_shield` is true)
/// 2. Resolves `selector_or_backend_hint` across main document, open Shadow DOM roots, and same-origin iframes
/// 3. Validates visibility (`display`, `visibility`, non-zero bounding rect) and enabled state (`require_enabled`)
/// 4. Scrolls target into center and runs `document.elementFromPoint(cx, cy)` hit-testing (with 1 offset-scroll retry)
/// 5. Returns `{ ok, reason?, obscuredBy?, x, y, width, height, tag, name, role, disabled }`.
pub fn build_fused_actionability_and_box_script(
    selector_or_backend_hint: &str,
    require_enabled: bool,
    suspend_shield: bool,
) -> String {
    let sel_json =
        serde_json::to_string(selector_or_backend_hint).unwrap_or_else(|_| "\"\"".to_string());
    let req_enabled = if require_enabled { "true" } else { "false" };
    let sus_shield = if suspend_shield { "true" } else { "false" };
    format!(
        r#"(() => {{
  const sel = {sel_json};
  const requireEnabled = {req_enabled};
  const suspendShield = {sus_shield};
  const overlayHost = document.getElementById('kite-agent-activity-overlay');
  const overlaySr = overlayHost && overlayHost.shadowRoot ? overlayHost.shadowRoot : null;
  const shieldEl = overlaySr ? overlaySr.getElementById('kite-input-shield') : null;
  const pillEl = overlaySr ? overlaySr.getElementById('kite-stop-pill') : null;
  const prevShieldPe = shieldEl ? shieldEl.style.pointerEvents : '';
  const prevPillPe = pillEl ? pillEl.style.pointerEvents : '';
  if (suspendShield) {{
    if (shieldEl) shieldEl.style.pointerEvents = 'none';
    if (pillEl) pillEl.style.pointerEvents = 'none';
  }}
  try {{
    if (!sel) return {{ ok: false, reason: 'element_not_found' }};
    const findDeep = (root, ox, oy, depth) => {{
      if (!root || depth > 8) return null;
      try {{
        const direct = root.querySelector(sel);
        if (direct) return {{ el: direct, doc: root.ownerDocument || document, ox, oy }};
      }} catch (_e) {{}}
      const all = root.querySelectorAll ? root.querySelectorAll('*') : [];
      for (let i = 0; i < all.length; i++) {{
        const node = all[i];
        if (node.id === 'kite-agent-activity-overlay' || node.id === 'kite-som-overlay') continue;
        if (node.shadowRoot) {{
          const inShadow = findDeep(node.shadowRoot, ox, oy, depth + 1);
          if (inShadow) return inShadow;
        }}
        if (node.tagName === 'IFRAME') {{
          try {{
            const doc = node.contentDocument;
            if (doc) {{
              const fr = node.getBoundingClientRect();
              const inFrame = findDeep(doc, ox + fr.left, oy + fr.top, depth + 1);
              if (inFrame) return inFrame;
            }}
          }} catch (_crossOrigin) {{}}
        }}
      }}
      return null;
    }};

    const hit = findDeep(document, 0, 0, 0);
    if (!hit || !hit.el) return {{ ok: false, reason: 'element_not_found' }};
    const el = hit.el;
    const tag = (el.tagName || '').toLowerCase();
    const role = (el.getAttribute && (el.getAttribute('role') || '')) || '';
    const name = (
      (el.getAttribute && (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('title')))
      || (el.innerText || el.textContent || '')
    ).trim().slice(0, 80);

    const cs = window.getComputedStyle(el);
    if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) {{
      return {{ ok: false, reason: 'not_visible', tag, name, role, disabled: false }};
    }}

    const isDisabled = !!(
      el.disabled === true
      || (el.hasAttribute && el.hasAttribute('disabled'))
      || (el.getAttribute && el.getAttribute('aria-disabled') === 'true')
    );
    if (requireEnabled && isDisabled) {{
      const dr = el.getBoundingClientRect();
      return {{
        ok: false,
        reason: 'element_disabled',
        x: hit.ox + dr.left + dr.width / 2,
        y: hit.oy + dr.top + dr.height / 2,
        width: dr.width,
        height: dr.height,
        tag,
        name,
        role,
        disabled: true
      }};
    }}

    try {{ el.scrollIntoView({{ block: 'center', inline: 'center', behavior: 'instant' }}); }} catch (_e) {{}}
    let r = el.getBoundingClientRect();
    if (!r || r.width <= 0 || r.height <= 0) {{
      return {{ ok: false, reason: 'not_visible', tag, name, role, disabled: isDisabled }};
    }}

    const isHitTarget = (target, ptEl) => {{
      if (!ptEl) return false;
      if (ptEl === target || target.contains(ptEl) || ptEl.contains(target)) return true;
      const rootNode = target.getRootNode ? target.getRootNode() : null;
      if (rootNode && rootNode.host && (ptEl === rootNode.host || rootNode.host.contains(ptEl))) return true;
      if (ptEl.tagName === 'LABEL' && target.id && ptEl.htmlFor === target.id) return true;
      return false;
    }};

    const describeEl = (node) => {{
      if (!node) return 'unknown';
      const t = (node.tagName || 'node').toLowerCase();
      const id = node.id ? ('#' + node.id) : '';
      const cls = typeof node.className === 'string' && node.className.trim()
        ? ('.' + node.className.trim().split(/\s+/).slice(0, 2).join('.'))
        : '';
      return t + id + cls;
    }};

    let cx = hit.ox + r.left + r.width / 2;
    let cy = hit.oy + r.top + r.height / 2;
    let topHit = document.elementFromPoint(cx, cy);
    if (!isHitTarget(el, topHit)) {{
      try {{ window.scrollBy(0, -80); }} catch (_e) {{}}
      r = el.getBoundingClientRect();
      cx = hit.ox + r.left + r.width / 2;
      cy = hit.oy + r.top + r.height / 2;
      topHit = document.elementFromPoint(cx, cy);
      if (!isHitTarget(el, topHit)) {{
        return {{
          ok: false,
          reason: 'obscured_by',
          obscuredBy: describeEl(topHit),
          x: cx,
          y: cy,
          width: r.width,
          height: r.height,
          tag,
          name,
          role,
          disabled: isDisabled
        }};
      }}
    }}

    return {{
      ok: true,
      x: cx,
      y: cy,
      width: r.width,
      height: r.height,
      tag,
      name,
      role,
      disabled: isDisabled
    }};
  }} finally {{
    if (suspendShield) {{
      if (shieldEl) shieldEl.style.pointerEvents = prevShieldPe;
      if (pillEl) pillEl.style.pointerEvents = prevPillPe;
    }}
  }}
}})()"#
    )
}

/// Universal controlled-input `fill` fallback for React/Vue/Svelte inputs when `Input.insertText`
/// did not update `.value` or `textContent`.
pub fn build_controlled_input_fallback_script(value: &str) -> String {
    let val_json = serde_json::to_string(value).unwrap_or_else(|_| "\"\"".to_string());
    format!(
        r#"(() => {{
  const expected = {val_json};
  let el = document.activeElement;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) {{
    el = el.shadowRoot.activeElement;
  }}
  if (!el) return {{ updated: false, fallbackUsed: false }};
  if (el.isContentEditable) {{
    if ((el.textContent || '') === expected) {{
      return {{ updated: true, fallbackUsed: false, valueLength: expected.length }};
    }}
    el.textContent = expected;
    try {{
      el.dispatchEvent(new InputEvent('input', {{ bubbles: true, cancelable: true, data: expected, inputType: 'insertText' }}));
    }} catch (_e) {{
      el.dispatchEvent(new Event('input', {{ bubbles: true }}));
    }}
    el.dispatchEvent(new Event('change', {{ bubbles: true }}));
    return {{ updated: true, fallbackUsed: true, valueLength: expected.length }};
  }}
  if ('value' in el) {{
    if (el.value === expected) {{
      return {{ updated: true, fallbackUsed: false, valueLength: expected.length }};
    }}
    const proto = el.tagName === 'TEXTAREA'
      ? window.HTMLTextAreaElement?.prototype
      : window.HTMLInputElement?.prototype;
    const descriptor = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;
    if (descriptor && typeof descriptor.set === 'function') {{
      descriptor.set.call(el, expected);
    }} else {{
      el.value = expected;
    }}
    try {{
      el.dispatchEvent(new InputEvent('input', {{ bubbles: true, cancelable: true, data: expected, inputType: 'insertText' }}));
    }} catch (_e) {{
      el.dispatchEvent(new Event('input', {{ bubbles: true }}));
    }}
    el.dispatchEvent(new Event('change', {{ bubbles: true }}));
    return {{ updated: true, fallbackUsed: true, valueLength: String(el.value || '').length }};
  }}
  return {{ updated: false, fallbackUsed: false }};
}})()"#
    )
}

/// Self-cleaning JS Range + CSS Custom Highlight (`CSS.highlights`) find-in-page script
/// with `window.find` fallback. Returns `{ ok: true, query, activeIndex, totalMatches }`.
pub fn build_find_in_page_script(query: &str, forward: bool, clear: bool) -> String {
    let q_json = serde_json::to_string(query).unwrap_or_else(|_| "\"\"".to_string());
    let fwd = if forward { "true" } else { "false" };
    let clr = if clear { "true" } else { "false" };
    format!(
        r#"(() => {{
  const query = {q_json};
  const forward = {fwd};
  const clearOnly = {clr};

  const cleanup = () => {{
    try {{
      if (window.CSS && CSS.highlights) {{
        CSS.highlights.delete('kite-find-match');
        CSS.highlights.delete('kite-find-active');
      }}
      const styleEl = document.getElementById('kite-find-style');
      if (styleEl) styleEl.remove();
    }} catch (_e) {{}}
    window.__kiteFindState = null;
  }};

  if (clearOnly || !query) {{
    cleanup();
    return {{ ok: true, query: '', activeIndex: 0, totalMatches: 0 }};
  }}

  const ensureStyle = () => {{
    if (document.getElementById('kite-find-style')) return;
    const style = document.createElement('style');
    style.id = 'kite-find-style';
    style.textContent = `
      ::highlight(kite-find-match) {{ background-color: rgba(250, 204, 21, 0.35); color: inherit; }}
      ::highlight(kite-find-active) {{ background-color: rgba(249, 115, 22, 0.72); color: #ffffff; }}
    `;
    (document.head || document.documentElement).appendChild(style);
  }};

  const lowerQ = query.toLowerCase();
  const prev = window.__kiteFindState;
  const ranges = [];
  if (document.body) {{
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {{
      acceptNode: (node) => {{
        const p = node.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        const t = p.tagName;
        if (t === 'SCRIPT' || t === 'STYLE' || t === 'NOSCRIPT') return NodeFilter.FILTER_REJECT;
        if (p.closest('#kite-agent-activity-overlay, #kite-element-picker-overlay')) return NodeFilter.FILTER_REJECT;
        return node.nodeValue && node.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      }}
    }});
    let cur;
    while ((cur = walker.nextNode())) {{
      const txt = cur.nodeValue.toLowerCase();
      let from = 0;
      while (true) {{
        const idx = txt.indexOf(lowerQ, from);
        if (idx === -1) break;
        const r = document.createRange();
        r.setStart(cur, idx);
        r.setEnd(cur, idx + query.length);
        ranges.push(r);
        from = idx + Math.max(1, query.length);
        if (ranges.length >= 1000) break;
      }}
      if (ranges.length >= 1000) break;
    }}
  }}

  const total = ranges.length;
  if (total === 0) {{
    cleanup();
    if (typeof window.find === 'function') {{
      const found = window.find(query, false, !forward, true, false, false, false);
      if (found) {{
        return {{ ok: true, query, activeIndex: 1, totalMatches: 1 }};
      }}
    }}
    return {{ ok: true, query, activeIndex: 0, totalMatches: 0 }};
  }}

  let nextIdx = 0;
  if (prev && prev.query === query && prev.total === total && typeof prev.index === 'number') {{
    nextIdx = forward ? (prev.index + 1) % total : (prev.index - 1 + total) % total;
  }} else {{
    nextIdx = forward ? 0 : total - 1;
  }}

  window.__kiteFindState = {{ query, total, index: nextIdx }};
  const activeRange = ranges[nextIdx];

  if (window.CSS && CSS.highlights && typeof Highlight === 'function') {{
    ensureStyle();
    const otherRanges = ranges.filter((_, i) => i !== nextIdx);
    CSS.highlights.set('kite-find-match', new Highlight(...otherRanges));
    CSS.highlights.set('kite-find-active', new Highlight(activeRange));
  }} else if (typeof window.find === 'function') {{
    window.find(query, false, !forward, true, false, false, false);
  }}

  try {{
    const targetEl = activeRange.startContainer && activeRange.startContainer.parentElement;
    if (targetEl && typeof targetEl.scrollIntoView === 'function') {{
      targetEl.scrollIntoView({{ block: 'center', inline: 'nearest', behavior: 'instant' }});
    }}
  }} catch (_e) {{}}

  return {{ ok: true, query, activeIndex: nextIdx + 1, totalMatches: total }};
}})()"#
    )
}

/// Deep selector `select` script supporting option matching by `value` OR visible option text.
pub fn deep_select_script(selector: &str, value: &str) -> String {
    let sel_j = serde_json::to_string(selector).unwrap_or_else(|_| "\"\"".to_string());
    let val_j = serde_json::to_string(value).unwrap_or_else(|_| "\"\"".to_string());
    format!(
        r#"(() => {{
  const sel = {sel_j};
  const targetVal = {val_j};
  const findDeep = (root, depth) => {{
    if (!root || depth > 8) return null;
    try {{
      const d = root.querySelector(sel);
      if (d) return d;
    }} catch (_e) {{}}
    const all = root.querySelectorAll ? root.querySelectorAll('*') : [];
    for (let i = 0; i < all.length; i++) {{
      const n = all[i];
      if (n.id === 'kite-agent-activity-overlay' || n.id === 'kite-som-overlay') continue;
      if (n.shadowRoot) {{
        const f = findDeep(n.shadowRoot, depth + 1);
        if (f) return f;
      }}
      if (n.tagName === 'IFRAME') {{
        try {{
          if (n.contentDocument) {{
            const f = findDeep(n.contentDocument, depth + 1);
            if (f) return f;
          }}
        }} catch (_e) {{}}
      }}
    }}
    return null;
  }};
  const el = findDeep(document, 0);
  if (!el || el.tagName !== 'SELECT') return false;
  const opts = Array.from(el.options || []);
  const byValue = opts.find(o => o.value === targetVal);
  const byText = opts.find(o => (o.text || '').trim().toLowerCase() === targetVal.trim().toLowerCase());
  const chosen = byValue || byText;
  el.value = chosen ? chosen.value : targetVal;
  el.dispatchEvent(new Event('input', {{ bubbles: true }}));
  el.dispatchEvent(new Event('change', {{ bubbles: true }}));
  return true;
}})()"#
    )
}

/// Structured read-only DOM extraction without arbitrary JS `eval` privileges.
pub fn structured_extract_script(selector: Option<&str>, mode: &str, attr: Option<&str>) -> String {
    let sel_j = serde_json::to_string(&selector.unwrap_or("body")).unwrap_or_else(|_| "\"body\"".to_string());
    let mode_j = serde_json::to_string(mode).unwrap_or_else(|_| "\"text\"".to_string());
    let attr_j = serde_json::to_string(&attr.unwrap_or("")).unwrap_or_else(|_| "\"\"".to_string());
    format!(
        r#"(() => {{
  const sel = {sel_j};
  const mode = {mode_j};
  const attr = {attr_j};
  const el = document.querySelector(sel) || document.body;
  if (!el) return null;
  if (mode === 'value') return 'value' in el ? String(el.value ?? '') : (el.textContent || '').trim();
  if (mode === 'attr' && attr) return el.getAttribute(attr);
  if (mode === 'links') {{
    return Array.from(el.querySelectorAll('a[href]')).slice(0, 60).map(a => ({{
      text: (a.innerText || a.getAttribute('aria-label') || '').trim().slice(0, 120),
      href: a.href
    }}));
  }}
  if (mode === 'table') {{
    return Array.from(el.querySelectorAll('tr')).slice(0, 80).map(tr =>
      Array.from(tr.querySelectorAll('th,td')).map(c => (c.innerText || '').trim().slice(0, 160))
    );
  }}
  if (mode === 'html') return (el.outerHTML || '').slice(0, 8000);
  return (el.innerText || el.textContent || '').trim().slice(0, 8000);
}})()"#
    )
}

/// Single-pass JS scan returning visible/occluded geometry and non-ARIA clickable widgets.
pub const SCAN_INTERACTIVE_GEOMETRY_JS: &str = r#"(() => {
  const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
  const vh = window.innerHeight || document.documentElement.clientHeight || 800;
  const out = [];
  const seen = new Set();

  const kiteOverlayHost = document.getElementById('kite-agent-activity-overlay');
  const kiteShield = kiteOverlayHost && kiteOverlayHost.shadowRoot
    ? kiteOverlayHost.shadowRoot.getElementById('kite-input-shield')
    : null;
  const kiteStopPill = kiteOverlayHost && kiteOverlayHost.shadowRoot
    ? kiteOverlayHost.shadowRoot.getElementById('kite-stop-pill')
    : null;
  const prevShieldPe = kiteShield ? kiteShield.style.pointerEvents : '';
  const prevStopPe = kiteStopPill ? kiteStopPill.style.pointerEvents : '';
  if (kiteShield) kiteShield.style.pointerEvents = 'none';
  if (kiteStopPill) kiteStopPill.style.pointerEvents = 'none';

  const cssEscape = (s) => String(s).replace(/([ #;?%&,.+*~\':"!^$[\]()=>|\/@])/g, '\\$1');
  const buildSelector = (el) => {
    if (el.id && !el.id.startsWith(':r') && !el.id.startsWith('mui-')) {
      return '#' + cssEscape(el.id);
    }
    const tid = el.getAttribute('data-testid');
    if (tid) return '[data-testid="' + tid.replace(/"/g, '\\"') + '"]';
    const parts = [];
    let cur = el;
    for (let depth = 0; cur && cur.nodeType === 1 && depth < 5; depth++) {
      let tag = cur.tagName.toLowerCase();
      if (cur.id && !cur.id.startsWith(':r') && !cur.id.startsWith('mui-')) {
        parts.unshift('#' + cssEscape(cur.id));
        break;
      }
      let idx = 1;
      let sib = cur.previousElementSibling;
      while (sib) {
        if (sib.tagName === cur.tagName) idx++;
        sib = sib.previousElementSibling;
      }
      parts.unshift(tag + ':nth-of-type(' + idx + ')');
      cur = cur.parentElement;
    }
    return parts.join(' > ');
  };

  const nativeInteractiveSelector = [
    'a[href]',
    'button',
    'input:not([type="hidden"])',
    'select',
    'textarea',
    '[role="button"]',
    '[role="link"]',
    '[role="textbox"]',
    '[role="searchbox"]',
    '[role="combobox"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="switch"]',
    '[role="tab"]',
    '[role="menuitem"]',
    '[role="option"]',
    '[role="treeitem"]'
  ].join(',');

  const interactiveSelector = nativeInteractiveSelector + ',[onclick],[data-testid],[tabindex]:not([tabindex="-1"])';

  const resolveLandmark = (el) => {
    if (!el || !el.closest) return null;
    if (el.closest('[role="dialog"],[role="alertdialog"]')) return 'dialog';
    if (el.closest('nav,[role="navigation"]')) return 'navigation';
    if (el.closest('header,[role="banner"]')) return 'banner';
    if (el.closest('aside,[role="complementary"]')) return 'complementary';
    if (el.closest('footer,[role="contentinfo"]')) return 'contentinfo';
    if (el.closest('main,[role="main"]')) return 'main';
    if (el.closest('form,[role="form"]')) return 'form';
    return null;
  };

  const hasInteractiveHierarchy = (el) => {
    try {
      if (el.closest(nativeInteractiveSelector)) return true;
      if (el.querySelector && el.querySelector(nativeInteractiveSelector)) return true;
    } catch (_e) {}
    return false;
  };

  const visitRoot = (root, ox, oy, depth) => {
    if (!root || depth > 5 || out.length >= 160) return;
    const candidates = Array.from(root.querySelectorAll(interactiveSelector));
    const allEls = root.querySelectorAll('*');
    for (let i = 0; i < allEls.length && candidates.length < 220; i++) {
      const el = allEls[i];
      if (el.id === 'kite-agent-activity-overlay' || el.id === 'kite-som-overlay') continue;
      if (el.shadowRoot) visitRoot(el.shadowRoot, ox, oy, depth + 1);
      if (el.tagName === 'IFRAME') {
        try {
          if (el.contentDocument) {
            const fr = el.getBoundingClientRect();
            visitRoot(el.contentDocument, ox + fr.left, oy + fr.top, depth + 1);
          }
        } catch (_e) {}
      }
      if (el.children.length <= 2 && !candidates.includes(el)) {
        if (hasInteractiveHierarchy(el)) continue;
        const cs = window.getComputedStyle(el);
        if (cs && cs.cursor === 'pointer') {
          const parentCs = el.parentElement ? window.getComputedStyle(el.parentElement) : null;
          if (
            parentCs &&
            parentCs.cursor === 'pointer' &&
            (el.parentElement.innerText || '').trim() === (el.innerText || '').trim()
          ) {
            continue;
          }
          candidates.push(el);
        }
      }
    }

    for (const el of candidates) {
      if (out.length >= 160 || seen.has(el)) continue;
      if (el.id === 'kite-agent-activity-overlay' || el.id === 'kite-som-overlay') continue;
      seen.add(el);
      const cs = window.getComputedStyle(el);
      if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') <= 0.01) {
        continue;
      }
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) continue;

      const x = ox + r.left;
      const y = oy + r.top;
      const cx = x + r.width / 2;
      const cy = y + r.height / 2;
      const inViewport = cx >= 0 && cx <= vw && cy >= 0 && cy <= vh;

      let occluded = false;
      if (inViewport) {
        const hit = document.elementFromPoint(cx, cy);
        if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) {
          occluded = true;
        }
      }

      const explicitRole = (el.getAttribute('role') || '').trim().toLowerCase();
      const tag = el.tagName.toLowerCase();
      const role = explicitRole || (tag === 'a' ? 'link' : tag === 'button' ? 'button' : tag === 'input' ? 'textbox' : tag === 'select' ? 'combobox' : tag === 'textarea' ? 'textbox' : 'clickable');
      const name = (
        el.getAttribute('aria-label') ||
        el.getAttribute('placeholder') ||
        el.getAttribute('title') ||
        el.getAttribute('alt') ||
        el.innerText ||
        ''
      ).replace(/\s+/g, ' ').trim().slice(0, 120);
      const isNonAria = !explicitRole && !['a', 'button', 'input', 'select', 'textarea'].includes(tag);
      if (isNonAria && (!name || hasInteractiveHierarchy(el))) continue;

      out.push({
        role,
        name,
        tag,
        cssSelector: buildSelector(el),
        x,
        y,
        width: r.width,
        height: r.height,
        inViewport,
        occluded,
        clickableNonAria: isNonAria,
        landmark: resolveLandmark(el)
      });
    }
  };

  try {
    visitRoot(document, 0, 0, 0);
  } finally {
    if (kiteShield) kiteShield.style.pointerEvents = prevShieldPe;
    if (kiteStopPill) kiteStopPill.style.pointerEvents = prevStopPe;
  }
  return JSON.stringify({ viewport: { width: vw, height: vh }, elements: out });
})()"#;

fn rects_overlap(a: &DomInteractiveRect, b: &DomInteractiveRect) -> bool {
    let ax2 = a.x + a.width;
    let ay2 = a.y + a.height;
    let bx2 = b.x + b.width;
    let by2 = b.y + b.height;
    let iw = (ax2.min(bx2) - a.x.max(b.x)).max(0.0);
    let ih = (ay2.min(by2) - a.y.max(b.y)).max(0.0);
    let inter = iw * ih;
    if inter <= 0.0 {
        return false;
    }
    let min_area = (a.width * a.height).min(b.width * b.height).max(1.0);
    if inter >= min_area * 0.40 {
        return true;
    }
    let acx = a.x + a.width / 2.0;
    let acy = a.y + a.height / 2.0;
    let bcx = b.x + b.width / 2.0;
    let bcy = b.y + b.height / 2.0;
    (acx >= b.x && acx <= bx2 && acy >= b.y && acy <= by2)
        || (bcx >= a.x && bcx <= ax2 && bcy >= a.y && bcy <= ay2)
}

/// Filters occluded/hidden interactive nodes and discovers non-ARIA clickable elements
/// not already represented in the CDP Accessibility tree.
pub fn reconcile_ax_with_dom_geometry(
    ax_nodes: Vec<AxNode>,
    rects: &[DomInteractiveRect],
) -> (Vec<AxNode>, HashMap<String, DomInteractiveRect>, Vec<DomInteractiveRect>) {
    let mut geom_by_key: HashMap<(String, String), Vec<&DomInteractiveRect>> = HashMap::new();
    for rect in rects {
        let key = (
            rect.role.to_ascii_lowercase(),
            rect.name.trim().to_ascii_lowercase(),
        );
        geom_by_key.entry(key).or_default().push(rect);
    }

    let mut matched_ax_keys: HashSet<(String, String)> = HashSet::new();
    let mut matched_ax_names: HashSet<String> = HashSet::new();
    let mut matched_ax_rects: Vec<&DomInteractiveRect> = Vec::new();
    let mut kept_nodes = Vec::with_capacity(ax_nodes.len());
    let mut rect_for_stable_key: HashMap<String, DomInteractiveRect> = HashMap::new();

    for node in ax_nodes {
        let norm_name = node.name.trim().to_ascii_lowercase();
        if node.interactive && !norm_name.is_empty() {
            matched_ax_names.insert(norm_name.clone());
        }
        let lookup = (node.role.to_ascii_lowercase(), norm_name);
        if let Some(candidates) = geom_by_key.get(&lookup) {
            matched_ax_keys.insert(lookup.clone());
            let rect = candidates
                .get(node.sibling_ordinal)
                .or_else(|| candidates.first())
                .copied();
            if let Some(rect) = rect {
                if node.interactive && rect.occluded {
                    // Skip occluded interactive widgets so agents never click covered targets.
                    continue;
                }
                matched_ax_rects.push(rect);
                rect_for_stable_key.insert(node.stable_key.clone(), rect.clone());
            }
        }
        kept_nodes.push(node);
    }

    let mut extra_non_aria: Vec<DomInteractiveRect> = Vec::new();
    for rect in rects {
        if rect.occluded || !rect.clickable_non_aria {
            continue;
        }
        let norm_name = rect.name.trim().to_ascii_lowercase();
        let key = (rect.role.to_ascii_lowercase(), norm_name.clone());
        if matched_ax_keys.contains(&key) {
            continue;
        }
        if !norm_name.is_empty() && matched_ax_names.contains(&norm_name) {
            continue;
        }
        if matched_ax_rects.iter().any(|ar| rects_overlap(ar, rect)) {
            continue;
        }
        if extra_non_aria.iter().any(|existing| {
            let ex_name = existing.name.trim().to_ascii_lowercase();
            ex_name == norm_name && rects_overlap(existing, rect)
        }) {
            continue;
        }
        extra_non_aria.push(rect.clone());
    }

    (kept_nodes, rect_for_stable_key, extra_non_aria)
}

/// Computes CDP `clip.scale` so the screenshot's longest edge fits within `max_edge`.
pub fn compute_downscale_factor(viewport_width: f64, viewport_height: f64, max_edge: f64) -> f64 {
    let longest = viewport_width.max(viewport_height);
    if longest <= 0.0 || max_edge <= 0.0 || longest <= max_edge {
        return 1.0;
    }
    (max_edge / longest).clamp(0.2, 1.0)
}

/// Builds Set-of-Mark injection JavaScript drawing high-contrast `@eN` badges for visual grounding.
pub fn build_som_overlay_script(boxes: &[SomBox]) -> String {
    let payload = serde_json::to_string(boxes).unwrap_or_else(|_| "[]".to_string());
    format!(
        r#"(() => {{
  const old = document.getElementById('kite-som-overlay');
  if (old) old.remove();
  const items = {payload};
  if (!items.length) return 0;
  const host = document.createElement('div');
  host.id = 'kite-som-overlay';
  host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;overflow:hidden;';
  for (const b of items) {{
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;box-sizing:border-box;border:2px solid #5c8fff;border-radius:4px;background:rgba(92,143,255,0.08);pointer-events:none;';
    box.style.left = b.x + 'px';
    box.style.top = b.y + 'px';
    box.style.width = b.width + 'px';
    box.style.height = b.height + 'px';
    const tag = document.createElement('span');
    tag.textContent = '@' + b.refId;
    tag.style.cssText = 'position:absolute;top:-16px;left:-1px;padding:1px 4px;border-radius:4px;background:#101726;color:#ffffff;border:1px solid #5c8fff;font:700 10px/12px ui-monospace,monospace;white-space:nowrap;';
    box.appendChild(tag);
    host.appendChild(box);
  }}
  (document.documentElement || document.body).appendChild(host);
  return items.length;
}})()"#
    )
}

pub const REMOVE_SOM_OVERLAY_JS: &str = r#"(() => {
  const el = document.getElementById('kite-som-overlay');
  if (el) el.remove();
  return true;
})()"#;

/// Shared Shadow-DOM bootstrap providing the soft inward edge glow aura (`#kite-edge-aura`),
/// user input blocking shield (`#kite-input-shield`), takeover hint pill (`#kite-lock-hint`),
/// bottom-center floating Stop pill (`#kite-stop-pill` / `#kite-stop-btn`),
/// and `window.__kiteAgentKeyGuard` capture listener.
const LIVE_AGENT_ENSURE_OVERLAY_PRELUDE_JS: &str = r#"const ensureKiteOverlay = (stopNonce) => {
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
          inset 0 0 64px 14px rgba(92,143,255,0.54),
          inset 0 0 26px 5px rgba(122,172,255,0.74),
          inset 0 0 0 2.5px rgba(148,190,255,0.96);
        background:
          linear-gradient(180deg, rgba(92,143,255,0.18) 0%, transparent 9%),
          linear-gradient(0deg, rgba(92,143,255,0.2) 0%, transparent 11%),
          linear-gradient(90deg, rgba(92,143,255,0.14) 0%, transparent 7%),
          linear-gradient(270deg, rgba(92,143,255,0.14) 0%, transparent 7%);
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
        bottom: 16px;
        transform: translateX(-50%);
        display: inline-flex;
        align-items: center;
        gap: 8px;
        max-width: calc(100vw - 24px);
        padding: 5px 6px 5px 12px;
        border-radius: 9999px;
        background: rgba(15, 20, 32, 0.96);
        border: 1px solid rgba(92, 143, 255, 0.56);
        box-shadow: 0 6px 18px rgba(0, 0, 0, 0.42);
        color: #e6edff;
        font: 500 11px/14px system-ui,sans-serif;
        z-index: 5;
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
        max-width: 210px;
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

  let shield = root.getElementById('kite-input-shield');
  if (!shield) {
    shield = document.createElement('div');
    shield.id = 'kite-input-shield';
    const blockEvent = (e) => {
      if (window.__kiteAgentPassthrough) return;
      e.preventDefault();
      e.stopPropagation();
      flashLockHint();
    };
    for (const evt of ['pointerdown', 'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu', 'wheel', 'touchstart', 'touchmove']) {
      shield.addEventListener(evt, blockEvent, { passive: false });
    }
    root.appendChild(shield);
  }
  shield.style.pointerEvents = window.__kiteAgentPassthrough ? 'none' : 'auto';

  if (!root.getElementById('kite-lock-hint')) {
    const hint = document.createElement('div');
    hint.id = 'kite-lock-hint';
    hint.textContent = 'Agent is controlling this page — click Stop to take over';
    root.appendChild(hint);
  }

  let stopPill = root.getElementById('kite-stop-pill');
  if (!stopPill) {
    stopPill = document.createElement('div');
    stopPill.id = 'kite-stop-pill';
    const dot = document.createElement('span');
    dot.id = 'kite-stop-dot';
    const statusEl = document.createElement('span');
    statusEl.id = 'kite-stop-status';
    statusEl.textContent = 'Agent active';
    const stopBtn = document.createElement('button');
    stopBtn.id = 'kite-stop-btn';
    stopBtn.type = 'button';
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('width', '10');
    icon.setAttribute('height', '10');
    icon.setAttribute('viewBox', '0 0 12 12');
    const sq = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    sq.setAttribute('x', '2');
    sq.setAttribute('y', '2');
    sq.setAttribute('width', '8');
    sq.setAttribute('height', '8');
    sq.setAttribute('rx', '1.5');
    sq.setAttribute('fill', 'currentColor');
    icon.appendChild(sq);
    const btnText = document.createElement('span');
    btnText.textContent = 'Stop';
    stopBtn.appendChild(icon);
    stopBtn.appendChild(btnText);
    for (const evt of ['pointerdown', 'mousedown', 'mouseup', 'dblclick', 'contextmenu', 'wheel', 'touchstart']) {
      stopPill.addEventListener(evt, (e) => {
        e.stopPropagation();
      });
    }
    stopPill.appendChild(dot);
    stopPill.appendChild(statusEl);
    stopPill.appendChild(stopBtn);
    root.appendChild(stopPill);
  }
  stopPill.style.pointerEvents = window.__kiteAgentPassthrough ? 'none' : 'auto';
  const stopBtnEl = root.getElementById('kite-stop-btn');
  if (stopBtnEl && stopNonce) {
    stopBtnEl.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (typeof window.__kiteAgentControl === 'function') {
        try { window.__kiteAgentControl('stop:' + stopNonce); } catch {}
      }
      // Immediately unlock the page locally in 0ms without waiting for a CDP round-trip.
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
      const curHost = document.getElementById('kite-agent-activity-overlay');
      const curBtn = curHost && curHost.shadowRoot
        ? curHost.shadowRoot.getElementById('kite-stop-btn')
        : null;
      if (curBtn && typeof e.composedPath === 'function' && e.composedPath().includes(curBtn)) {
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

/// Mounts the soft perimeter glow aura + user input lock shield + floating Stop pill
/// without forcing a cursor ripple.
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

/// Toggles `#kite-input-shield` and `#kite-stop-pill` pass-through around synthetic CDP input
/// dispatch so user input remains locked while agent actions execute cleanly.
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
/// `#kite-input-shield`, bottom-center floating `#kite-stop-pill`, smooth CSS-animated
/// SVG pointer cursor (`#kite-cursor`), click ripple ring, and target bounding-box highlight.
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

/// Builds a subtle non-blocking live in-page agent pulse overlay on the active viewport/target.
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

pub const HIDE_LIVE_AGENT_OVERLAY_FOR_CAPTURE_JS: &str = r#"(() => {
  const el = document.getElementById('kite-agent-activity-overlay');
  if (el) el.style.visibility = 'hidden';
  return true;
})()"#;

pub const SHOW_LIVE_AGENT_OVERLAY_AFTER_CAPTURE_JS: &str = r#"(() => {
  const el = document.getElementById('kite-agent-activity-overlay');
  if (el) el.style.visibility = '';
  return true;
})()"#;

pub const REMOVE_LIVE_AGENT_OVERLAY_JS: &str = r#"(() => {
  window.__kiteAgentActive = false;
  window.__kiteAgentLocked = false;
  window.__kiteAgentPassthrough = false;
  try { delete window.__kiteAgentCursorPos; } catch {}
  if (window.__kiteAgentHighlightTimer) {
    clearTimeout(window.__kiteAgentHighlightTimer);
    window.__kiteAgentHighlightTimer = null;
  }
  if (window.__kiteAgentHighlightHideTimer) {
    clearTimeout(window.__kiteAgentHighlightHideTimer);
    window.__kiteAgentHighlightHideTimer = null;
  }
  if (window.__kiteAgentCursorIdleTimer) {
    clearTimeout(window.__kiteAgentCursorIdleTimer);
    window.__kiteAgentCursorIdleTimer = null;
  }
  if (window.__kiteAgentStatusTimer) {
    clearTimeout(window.__kiteAgentStatusTimer);
    window.__kiteAgentStatusTimer = null;
  }
  if (window.__kiteAgentHintTimer) {
    clearTimeout(window.__kiteAgentHintTimer);
    window.__kiteAgentHintTimer = null;
  }
  if (window.__kiteAgentKeyGuard) {
    for (const evt of ['keydown', 'keypress', 'keyup', 'wheel']) {
      try {
        window.removeEventListener(evt, window.__kiteAgentKeyGuard, { capture: true });
      } catch {}
    }
    try { delete window.__kiteAgentKeyGuard; } catch {}
  }
  const el = document.getElementById('kite-agent-activity-overlay');
  if (el) el.remove();
  return true;
})()"#;

pub const REMOVE_ELEMENT_PICKER_JS: &str = r#"(() => {
  if (window.__kiteElementPickerCleanup) {
    try { window.__kiteElementPickerCleanup(); } catch {}
    try { delete window.__kiteElementPickerCleanup; } catch {}
  }
  const host = document.getElementById('kite-element-picker-overlay');
  if (host) host.remove();
  return true;
})()"#;

/// Builds a Shadow-DOM Element Picker overlay that highlights hovered elements,
/// intercepts click to capture selector/HTML/styles/rect, and reports back via
/// the nonce-verified `__kiteElementPicker` CDP binding.
pub fn build_element_picker_script(nonce: &str) -> String {
    let nonce_j = serde_json::to_string(nonce).unwrap_or_else(|_| "\"\"".to_string());
    format!(
        r#"(() => {{
  if (window.__kiteElementPickerCleanup) {{
    try {{ window.__kiteElementPickerCleanup(); }} catch {{}}
  }}
  const host = document.createElement('div');
  host.id = 'kite-element-picker-overlay';
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;';
  const root = host.attachShadow({{ mode: 'open' }});
  const style = document.createElement('style');
  style.textContent = `
    #box {{
      position: fixed;
      box-sizing: border-box;
      border: 2px solid #5c8fff;
      background: rgba(92, 143, 255, 0.14);
      border-radius: 4px;
      pointer-events: none;
      display: none;
      transition: left 40ms ease, top 40ms ease, width 40ms ease, height 40ms ease;
    }}
    #tag {{
      position: fixed;
      padding: 3px 8px;
      border-radius: 6px;
      background: rgba(16, 20, 30, 0.94);
      color: #eef3ff;
      border: 1px solid rgba(92, 143, 255, 0.65);
      font: 600 11px/14px ui-monospace, SFMono-Regular, Menlo, monospace;
      pointer-events: none;
      white-space: nowrap;
      max-width: 340px;
      overflow: hidden;
      text-overflow: ellipsis;
      display: none;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);
    }}
    #banner {{
      position: fixed;
      left: 50%;
      bottom: 16px;
      transform: translateX(-50%);
      padding: 6px 14px;
      border-radius: 9999px;
      background: rgba(16, 20, 30, 0.94);
      color: #eef3ff;
      border: 1px solid rgba(92, 143, 255, 0.7);
      font: 600 11px/14px system-ui, -apple-system, sans-serif;
      pointer-events: none;
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.42);
      white-space: nowrap;
    }}
  `;
  root.appendChild(style);
  const box = document.createElement('div');
  box.id = 'box';
  const tag = document.createElement('div');
  tag.id = 'tag';
  const banner = document.createElement('div');
  banner.id = 'banner';
  banner.textContent = 'Select an element to attach to chat — Esc to cancel';
  root.appendChild(box);
  root.appendChild(tag);
  root.appendChild(banner);
  (document.documentElement || document.body).appendChild(host);

  const cssEscape = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/([^a-zA-Z0-9_-])/g, '\\$1'));
  const buildSelector = (el) => {{
    if (!el || el.nodeType !== 1) return '';
    if (el.id) return '#' + cssEscape(el.id);
    const tid = el.getAttribute && (el.getAttribute('data-testid') || el.getAttribute('data-test-id'));
    if (tid) return '[data-testid="' + tid.replace(/"/g, '\\"') + '"]';
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && parts.length < 5) {{
      let part = cur.tagName.toLowerCase();
      if (cur.id) {{
        parts.unshift('#' + cssEscape(cur.id));
        break;
      }}
      const cls = typeof cur.className === 'string'
        ? cur.className.trim().split(/\s+/).filter((c) => c && c.length <= 28 && !/:/.test(c)).slice(0, 2)
        : [];
      if (cls.length) part += '.' + cls.map(cssEscape).join('.');
      const parent = cur.parentElement;
      if (parent) {{
        const same = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
        if (same.length > 1) {{
          part += ':nth-of-type(' + (same.indexOf(cur) + 1) + ')';
        }}
      }}
      parts.unshift(part);
      cur = parent;
    }}
    return parts.join(' > ');
  }};

  let currentEl = null;
  const onMove = (e) => {{
    const target = document.elementFromPoint(e.clientX, e.clientY);
    if (!target || target === host || host.contains(target)) return;
    currentEl = target;
    const r = target.getBoundingClientRect();
    box.style.display = 'block';
    box.style.left = r.left + 'px';
    box.style.top = r.top + 'px';
    box.style.width = Math.max(2, r.width) + 'px';
    box.style.height = Math.max(2, r.height) + 'px';
    const idPart = target.id ? '#' + target.id : '';
    const clsPart = typeof target.className === 'string' && target.className.trim()
      ? '.' + target.className.trim().split(/\s+/).slice(0, 2).join('.')
      : '';
    tag.textContent = target.tagName.toLowerCase() + idPart + clsPart + ' · ' + Math.round(r.width) + '×' + Math.round(r.height);
    tag.style.display = 'block';
    const topPos = r.top >= 28 ? r.top - 24 : Math.min(window.innerHeight - 26, r.bottom + 6);
    tag.style.left = Math.max(6, Math.min(window.innerWidth - 260, r.left)) + 'px';
    tag.style.top = Math.max(6, topPos) + 'px';
  }};

  const cleanup = () => {{
    window.removeEventListener('mousemove', onMove, true);
    window.removeEventListener('mousedown', onMouseDown, true);
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('keydown', onKeyDown, true);
    const existing = document.getElementById('kite-element-picker-overlay');
    if (existing) existing.remove();
    try {{ delete window.__kiteElementPickerCleanup; }} catch {{}}
  }};

  const emitBinding = (obj) => {{
    try {{
      if (typeof window.__kiteElementPicker === 'function') {{
        window.__kiteElementPicker(JSON.stringify(obj));
      }}
    }} catch {{}}
  }};

  const onMouseDown = (e) => {{
    e.preventDefault();
    e.stopPropagation();
  }};

  const onClick = (e) => {{
    e.preventDefault();
    e.stopPropagation();
    const target = currentEl || document.elementFromPoint(e.clientX, e.clientY);
    cleanup();
    if (!target || target === host) {{
      emitBinding({{ nonce: {nonce_j}, action: 'cancel' }});
      return;
    }}
    const r = target.getBoundingClientRect();
    const cs = window.getComputedStyle(target);
    const outer = String(target.outerHTML || '').replace(/\s+/g, ' ').trim();
    const text = String(target.innerText || target.textContent || '').replace(/\s+/g, ' ').trim();
    emitBinding({{
      nonce: {nonce_j},
      action: 'pick',
      url: location.href,
      title: document.title || '',
      tag: target.tagName.toLowerCase(),
      selector: buildSelector(target),
      text: text.slice(0, 240),
      outerHtml: outer.slice(0, 900),
      rect: {{
        x: Math.round(r.left),
        y: Math.round(r.top),
        width: Math.round(r.width),
        height: Math.round(r.height)
      }},
      styles: {{
        display: cs.display,
        color: cs.color,
        backgroundColor: cs.backgroundColor,
        fontSize: cs.fontSize,
        fontFamily: cs.fontFamily,
        padding: cs.padding,
        margin: cs.margin,
        borderRadius: cs.borderRadius
      }}
    }});
  }};

  const onKeyDown = (e) => {{
    if (e.key === 'Escape') {{
      e.preventDefault();
      e.stopPropagation();
      cleanup();
      emitBinding({{ nonce: {nonce_j}, action: 'cancel' }});
    }}
  }};

  window.__kiteElementPickerCleanup = cleanup;
  window.addEventListener('mousemove', onMove, true);
  window.addEventListener('mousedown', onMouseDown, true);
  window.addEventListener('click', onClick, true);
  window.addEventListener('keydown', onKeyDown, true);
  return true;
}})()"#
    )
}

pub const READ_PAGE_SELECTION_JS: &str = r#"(() => {
  const sel = window.getSelection ? String(window.getSelection().toString() || '').trim() : '';
  return JSON.stringify({
    text: sel.slice(0, 2000),
    url: location.href || '',
    title: document.title || ''
  });
})()"#;

pub const READ_WEB_STORAGE_JS: &str = r#"(() => {
  const readStore = (store) => {
    const out = [];
    try {
      const len = Math.min(store.length, 60);
      for (let i = 0; i < len; i++) {
        const key = store.key(i);
        if (key !== null) {
          const val = String(store.getItem(key) || '');
          out.push({ key, value: val.slice(0, 300), truncated: val.length > 300 });
        }
      }
    } catch {}
    return out;
  };
  return JSON.stringify({
    origin: location.origin || '',
    localStorage: readStore(window.localStorage),
    sessionStorage: readStore(window.sessionStorage)
  });
})()"#;

pub const CLEAR_WEB_STORAGE_JS: &str = r#"(() => {
  let clearedLocal = false;
  let clearedSession = false;
  try { window.localStorage.clear(); clearedLocal = true; } catch {}
  try { window.sessionStorage.clear(); clearedSession = true; } catch {}
  return JSON.stringify({ clearedLocal, clearedSession });
})()"#;

pub const READ_PERFORMANCE_TIMING_JS: &str = r#"(() => {
  const nav = performance.getEntriesByType ? performance.getEntriesByType('navigation')[0] : null;
  const paints = performance.getEntriesByType ? performance.getEntriesByType('paint') : [];
  const fcp = paints.find((p) => p.name === 'first-contentful-paint');
  const lcpEntries = performance.getEntriesByType ? performance.getEntriesByType('largest-contentful-paint') : [];
  const lcp = lcpEntries && lcpEntries.length ? lcpEntries[lcpEntries.length - 1] : null;
  return JSON.stringify({
    url: location.href || '',
    domNodes: document.getElementsByTagName('*').length,
    ttfbMs: nav ? Math.round(nav.responseStart - nav.requestStart) : null,
    domContentLoadedMs: nav ? Math.round(nav.domContentLoadedEventEnd) : null,
    loadEventMs: nav ? Math.round(nav.loadEventEnd) : null,
    fcpMs: fcp ? Math.round(fcp.startTime) : null,
    lcpMs: lcp ? Math.round(lcp.startTime) : null
  });
})()"#;

pub fn build_host_facts_receipt(surface_id: &str, url: &str, facts: &TabHostFacts) -> Value {
    json!({
        "surfaceId": surface_id,
        "url": url,
        "visitedOrigins": facts.visited_origins,
        "blockedOrigins": facts.blocked_origins,
        "pendingApprovals": facts.pending_approvals,
        "pausedForAuth": facts.paused_for_auth,
        "consoleErrorCount": facts.console_error_count,
        "networkErrorCount": facts.network_error_count,
        "lastScreenshotSha256": facts.last_screenshot_sha256,
        "activeDialog": facts.active_dialog,
        "lastAutoDismissedDialog": facts.last_auto_dismissed_dialog
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_ax(role: &str, name: &str, stable_key: &str, interactive: bool) -> AxNode {
        AxNode {
            ref_id: if interactive { Some("e1".into()) } else { None },
            role: role.to_string(),
            name: name.to_string(),
            value: None,
            landmark: Some("main".to_string()),
            frame_id: "top".to_string(),
            depth: 1,
            sibling_ordinal: 0,
            interactive,
            disabled: false,
            checked: None,
            expanded: None,
            stable_key: stable_key.to_string(),
        }
    }

    #[test]
    fn parses_keyboard_combos_and_modifiers() {
        let ctrl_k = parse_key_combo("Ctrl+K");
        assert_eq!(ctrl_k.key, "k");
        assert_eq!(ctrl_k.code, "KeyK");
        assert_eq!(ctrl_k.windows_virtual_key_code, 'K' as u32);
        assert_eq!(ctrl_k.modifiers, 2);

        let shift_enter = parse_key_combo("Shift+Enter");
        assert_eq!(shift_enter.key, "Enter");
        assert_eq!(shift_enter.windows_virtual_key_code, 13);
        assert_eq!(shift_enter.modifiers, 8);

        let multi = parse_key_combo("Ctrl+Shift+P");
        assert_eq!(multi.key, "P");
        assert_eq!(multi.code, "KeyP");
        assert_eq!(multi.modifiers, 10);

        let alt_left = parse_key_combo("Alt+ArrowLeft");
        assert_eq!(alt_left.code, "ArrowLeft");
        assert_eq!(alt_left.windows_virtual_key_code, 37);
        assert_eq!(alt_left.modifiers, 1);
    }

    #[test]
    fn culls_occluded_interactive_nodes_and_discovers_non_aria_clickables() {
        let ax_nodes = vec![
            mk_ax("button", "Visible Save", "k-save", true),
            mk_ax("button", "Covered Cancel", "k-cancel", true),
        ];
        let rects = vec![
            DomInteractiveRect {
                role: "button".to_string(),
                name: "Visible Save".to_string(),
                tag: "button".to_string(),
                css_selector: "#save".to_string(),
                x: 20.0,
                y: 20.0,
                width: 100.0,
                height: 32.0,
                in_viewport: true,
                occluded: false,
                clickable_non_aria: false,
                landmark: Some("main".to_string()),
            },
            DomInteractiveRect {
                role: "button".to_string(),
                name: "Covered Cancel".to_string(),
                tag: "button".to_string(),
                css_selector: "#cancel".to_string(),
                x: 20.0,
                y: 80.0,
                width: 100.0,
                height: 32.0,
                in_viewport: true,
                occluded: true,
                clickable_non_aria: false,
                landmark: Some("main".to_string()),
            },
            DomInteractiveRect {
                role: "clickable".to_string(),
                name: "Card Tile".to_string(),
                tag: "div".to_string(),
                css_selector: "[data-testid=\"card-tile\"]".to_string(),
                x: 150.0,
                y: 40.0,
                width: 160.0,
                height: 60.0,
                in_viewport: true,
                occluded: false,
                clickable_non_aria: true,
                landmark: Some("main".to_string()),
            },
        ];

        let (kept, rect_map, extras) = reconcile_ax_with_dom_geometry(ax_nodes, &rects);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].name, "Visible Save");
        assert_eq!(rect_map.get("k-save").unwrap().css_selector, "#save");
        assert_eq!(extras.len(), 1);
        assert_eq!(extras[0].name, "Card Tile");
    }

    #[test]
    fn eliminates_duplicate_clickable_ghosts_overlapping_existing_ax_or_sibling_rects() {
        let ax_nodes = vec![mk_ax("link", "Opportunities", "k-opp", true)];
        let rects = vec![
            DomInteractiveRect {
                role: "link".to_string(),
                name: "Opportunities".to_string(),
                tag: "a".to_string(),
                css_selector: "a[href='/opportunities']".to_string(),
                x: 10.0,
                y: 100.0,
                width: 180.0,
                height: 32.0,
                in_viewport: true,
                occluded: false,
                clickable_non_aria: false,
                landmark: Some("navigation".to_string()),
            },
            // Ghost span inside <a> with same text
            DomInteractiveRect {
                role: "clickable".to_string(),
                name: "Opportunities".to_string(),
                tag: "span".to_string(),
                css_selector: "a > span".to_string(),
                x: 14.0,
                y: 104.0,
                width: 120.0,
                height: 24.0,
                in_viewport: true,
                occluded: false,
                clickable_non_aria: true,
                landmark: Some("navigation".to_string()),
            },
            // Ghost overlapping icon wrapper with slightly different label
            DomInteractiveRect {
                role: "clickable".to_string(),
                name: "Opportunities Icon".to_string(),
                tag: "div".to_string(),
                css_selector: "a > div".to_string(),
                x: 12.0,
                y: 102.0,
                width: 170.0,
                height: 28.0,
                in_viewport: true,
                occluded: false,
                clickable_non_aria: true,
                landmark: Some("navigation".to_string()),
            },
            // Genuine distinct non-ARIA clickable card + duplicate nested wrapper for it
            DomInteractiveRect {
                role: "clickable".to_string(),
                name: "Deal Pipeline Card".to_string(),
                tag: "div".to_string(),
                css_selector: "[data-testid='deal-card']".to_string(),
                x: 300.0,
                y: 100.0,
                width: 240.0,
                height: 90.0,
                in_viewport: true,
                occluded: false,
                clickable_non_aria: true,
                landmark: Some("main".to_string()),
            },
            DomInteractiveRect {
                role: "clickable".to_string(),
                name: "Deal Pipeline Card".to_string(),
                tag: "div".to_string(),
                css_selector: "[data-testid='deal-card'] > div".to_string(),
                x: 304.0,
                y: 104.0,
                width: 230.0,
                height: 82.0,
                in_viewport: true,
                occluded: false,
                clickable_non_aria: true,
                landmark: Some("main".to_string()),
            },
        ];

        let (_kept, _rect_map, extras) = reconcile_ax_with_dom_geometry(ax_nodes, &rects);
        assert_eq!(extras.len(), 1);
        assert_eq!(extras[0].name, "Deal Pipeline Card");
        assert_eq!(extras[0].landmark.as_deref(), Some("main"));
    }

    #[test]
    fn computes_screenshot_downscale_and_host_receipt() {
        assert_eq!(compute_downscale_factor(1920.0, 1080.0, 1024.0), 1024.0 / 1920.0);
        assert_eq!(compute_downscale_factor(800.0, 600.0, 1024.0), 1.0);

        let facts = TabHostFacts {
            visited_origins: vec!["http://localhost:5173".to_string()],
            blocked_origins: vec!["example.com".to_string()],
            pending_approvals: 1,
            paused_for_auth: false,
            console_error_count: 0,
            network_error_count: 1,
            last_screenshot_sha256: Some("abc123".to_string()),
            active_dialog: None,
            last_auto_dismissed_dialog: None,
        };
        let receipt = build_host_facts_receipt("tab-1", "http://localhost:5173/", &facts);
        assert_eq!(receipt["visitedOrigins"][0], "http://localhost:5173");
        assert_eq!(receipt["blockedOrigins"][0], "example.com");
        assert_eq!(receipt["pendingApprovals"], 1);
        assert_eq!(receipt["networkErrorCount"], 1);
    }

    #[test]
    fn builds_shadow_dom_cursor_lock_shield_and_capture_visibility_scripts() {
        let js = build_live_agent_cursor_script(
            "click",
            "Click Save",
            Some((240.0, 180.0)),
            Some((200.0, 160.0, 80.0, 40.0)),
            true,
            "nonce-123",
        );
        assert!(js.contains("attachShadow"));
        assert!(js.contains("kite-edge-aura"));
        assert!(js.contains("kiteAuraPulse"));
        assert!(js.contains("linear-gradient"));
        assert!(js.contains("kite-input-shield"));
        assert!(js.contains("kite-lock-hint"));
        assert!(js.contains("kite-stop-pill"));
        assert!(js.contains("kite-stop-btn"));
        assert!(js.contains("__kiteAgentControl"));
        assert!(js.contains("nonce-123"));
        assert!(js.contains("__kiteAgentKeyGuard"));
        assert!(js.contains("kite-cursor"));
        assert!(js.contains("kiteRipple"));
        assert!(js.contains("Click Save"));
        assert!(js.contains("240"));
        assert!(!js.contains("createElement('div');\n    tag.id = 'kite-cursor-tag'"));
        assert!(js.contains("box.style.opacity = '0'"));
        assert!(js.contains("box.style.display = 'none'"));
        assert!(!js.contains("box.style.opacity = '0.25'"));
        assert!(js.contains("__kiteAgentStatusTimer"));
        assert!(js.contains("__kiteAgentCursorIdleTimer"));

        let lock_js = build_live_agent_lock_script(None, "nonce-lock");
        assert!(lock_js.contains("kite-edge-aura"));
        assert!(lock_js.contains("kite-input-shield"));
        assert!(lock_js.contains("kite-stop-pill"));
        assert!(lock_js.contains("nonce-lock"));
        assert!(lock_js.contains("const labelText = null"));

        let pass_on = build_live_agent_shield_passthrough_script(true);
        let pass_off = build_live_agent_shield_passthrough_script(false);
        assert!(pass_on.contains("__kiteAgentPassthrough = true"));
        assert!(pass_on.contains("pointerEvents = 'none'"));
        assert!(pass_on.contains("kite-stop-pill"));
        assert!(pass_off.contains("__kiteAgentPassthrough = false"));
        assert!(pass_off.contains("pointerEvents = 'auto'"));

        assert!(HIDE_LIVE_AGENT_OVERLAY_FOR_CAPTURE_JS.contains("visibility = 'hidden'"));
        assert!(SHOW_LIVE_AGENT_OVERLAY_AFTER_CAPTURE_JS.contains("visibility = ''"));
        let persist = build_live_agent_persistence_script("nonce-persist");
        assert!(persist.contains("__kiteAgentActive"));
        assert!(persist.contains("kite-edge-aura"));
        assert!(persist.contains("kite-input-shield"));
        assert!(persist.contains("kite-stop-pill"));
        assert!(persist.contains("nonce-persist"));

        assert!(REMOVE_LIVE_AGENT_OVERLAY_JS.contains("__kiteAgentLocked = false"));
        assert!(REMOVE_LIVE_AGENT_OVERLAY_JS.contains("__kiteAgentStatusTimer"));
        assert!(REMOVE_LIVE_AGENT_OVERLAY_JS.contains("__kiteAgentCursorIdleTimer"));
        assert!(REMOVE_LIVE_AGENT_OVERLAY_JS.contains("__kiteAgentHighlightHideTimer"));
        assert!(REMOVE_LIVE_AGENT_OVERLAY_JS.contains("removeEventListener"));
        assert!(SCAN_INTERACTIVE_GEOMETRY_JS.contains("kite-input-shield"));
        assert!(SCAN_INTERACTIVE_GEOMETRY_JS.contains("kite-stop-pill"));
        assert!(SCAN_INTERACTIVE_GEOMETRY_JS.contains("prevStopPe"));
    }

    #[test]
    fn builds_element_picker_script_with_nonce_and_shadow_dom() {
        let script = build_element_picker_script("picker-nonce-42");
        assert!(script.contains("kite-element-picker-overlay"));
        assert!(script.contains("attachShadow"));
        assert!(script.contains("__kiteElementPicker"));
        assert!(script.contains("picker-nonce-42"));
        assert!(REMOVE_ELEMENT_PICKER_JS.contains("__kiteElementPickerCleanup"));
        assert!(READ_PAGE_SELECTION_JS.contains("getSelection"));
        assert!(READ_WEB_STORAGE_JS.contains("localStorage"));
        assert!(READ_PERFORMANCE_TIMING_JS.contains("domContentLoadedEventEnd"));
    }

    #[test]
    fn parses_actionability_results_and_builds_fused_script() {
        let ok_res = parse_actionability_result(&json!({
            "ok": true,
            "x": 120.5,
            "y": 240.0,
            "width": 88.0,
            "height": 32.0,
            "tag": "button",
            "name": "Submit",
            "role": "button",
            "disabled": false
        }));
        assert!(ok_res.ok);
        assert_eq!(ok_res.x, 120.5);
        assert_eq!(ok_res.tag, "button");
        assert!(!ok_res.disabled);

        let obscured = parse_actionability_result(&Value::String(
            r#"{"ok":false,"reason":"obscured_by","obscuredBy":"div#modal.backdrop","x":50,"y":60}"#.to_string(),
        ));
        assert!(!obscured.ok);
        assert_eq!(obscured.reason.as_deref(), Some("obscured_by"));
        assert_eq!(obscured.obscured_by.as_deref(), Some("div#modal.backdrop"));

        let missing = parse_actionability_result(&Value::Null);
        assert!(!missing.ok);
        assert_eq!(missing.reason.as_deref(), Some("element_not_found"));

        let script = build_fused_actionability_and_box_script("#save-btn", true, true);
        assert!(script.contains("kite-input-shield"));
        assert!(script.contains("kite-stop-pill"));
        assert!(script.contains("shadowRoot"));
        assert!(script.contains("elementFromPoint"));
        assert!(script.contains("scrollIntoView"));
        assert!(script.contains("obscured_by"));
        assert!(script.contains("element_disabled"));
        assert!(script.contains("aria-disabled"));
    }

    #[test]
    fn builds_controlled_input_fallback_and_find_in_page_scripts() {
        let fill_js = build_controlled_input_fallback_script("hello@kite.dev");
        assert!(fill_js.contains("HTMLInputElement"));
        assert!(fill_js.contains("HTMLTextAreaElement"));
        assert!(fill_js.contains("getOwnPropertyDescriptor"));
        assert!(fill_js.contains("InputEvent"));
        assert!(fill_js.contains("new Event('change'"));
        assert!(fill_js.contains("hello@kite.dev"));

        let find_js = build_find_in_page_script("submit", true, false);
        assert!(find_js.contains("CSS.highlights"));
        assert!(find_js.contains("kite-find-match"));
        assert!(find_js.contains("kite-find-active"));
        assert!(find_js.contains("window.find"));
        assert!(find_js.contains("scrollIntoView"));
        assert!(find_js.contains("totalMatches"));

        let clear_js = build_find_in_page_script("", true, true);
        assert!(clear_js.contains("const clearOnly = true"));
        assert!(clear_js.contains("cleanup()"));
    }

    #[test]
    fn floating_stop_button_unlocks_page_and_removes_overlay_immediately_on_click() {
        let lock_js = build_live_agent_lock_script(Some("Clicking"), "nonce-fast-stop");
        assert!(lock_js.contains("window.__kiteAgentControl('stop:' + stopNonce)"));
        assert!(lock_js.contains("window.__kiteAgentLocked = false"));
        assert!(lock_js.contains("curOverlay.remove()"));
        assert!(lock_js.contains("removeEventListener(evt, window.__kiteAgentKeyGuard"));
    }

    #[test]
    fn live_agent_overlay_uses_compositor_only_opacity_animation_without_backdrop_blur() {
        let lock_js = build_live_agent_lock_script(Some("Inspecting"), "nonce-perf");

        let kf_start = lock_js
            .find("@keyframes kiteAuraPulse")
            .expect("expected @keyframes kiteAuraPulse");
        let kf_end = lock_js[kf_start..]
            .find("@keyframes kiteDotPulse")
            .map(|off| kf_start + off)
            .expect("expected @keyframes kiteDotPulse after kiteAuraPulse");
        let aura_kf = &lock_js[kf_start..kf_end];
        assert!(aura_kf.contains("opacity: 0.55"), "aura_kf={aura_kf}");
        assert!(aura_kf.contains("opacity: 0.95"), "aura_kf={aura_kf}");
        assert!(
            !aura_kf.contains("box-shadow"),
            "kiteAuraPulse must not animate box-shadow: {aura_kf}"
        );

        let aura_rule_start = lock_js
            .find("#kite-edge-aura {")
            .expect("expected #kite-edge-aura rule");
        let aura_rule_end = lock_js[aura_rule_start..]
            .find("#kite-input-shield")
            .map(|off| aura_rule_start + off)
            .expect("expected #kite-input-shield after #kite-edge-aura");
        let aura_rule = &lock_js[aura_rule_start..aura_rule_end];
        assert!(aura_rule.contains("will-change: opacity"));
        assert!(aura_rule.contains("contain: strict"));
        assert!(aura_rule.contains("box-shadow:"));

        let pill_start = lock_js
            .find("#kite-stop-pill {")
            .expect("expected #kite-stop-pill rule");
        let pill_end = lock_js[pill_start..]
            .find("#kite-stop-dot")
            .map(|off| pill_start + off)
            .expect("expected #kite-stop-dot after #kite-stop-pill");
        let pill_rule = &lock_js[pill_start..pill_end];
        assert!(
            !pill_rule.contains("backdrop-filter"),
            "#kite-stop-pill must not use backdrop-filter: {pill_rule}"
        );
        assert!(pill_rule.contains("rgba(15, 20, 32, 0.96)"));

        assert!(lock_js.contains("@media (prefers-reduced-motion: reduce)"));
        assert!(lock_js.contains("#kite-edge-aura, #kite-stop-dot"));
        assert!(lock_js.contains("animation: none;"));
    }
}
