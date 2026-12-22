//! Self-contained CDP element grab builder, JSON parser, and clipped screenshot helper.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// Exact allowlist of core computed CSS properties extracted during an element grab.
pub const COMPUTED_CSS_ALLOWLIST: [&str; 16] = [
    "display", "position", "width", "height", "padding", "margin", "color", "background-color",
    "font-family", "font-size", "font-weight", "line-height", "border", "border-radius", "gap",
    "opacity",
];

/// Maximum characters captured for `outerHtml` in a single grab payload.
pub const MAX_GRAB_OUTER_HTML_CHARS: usize = 1500;

/// Target locator passed to [`build_element_grab_script`].
#[derive(Debug, Clone, PartialEq)]
pub enum CdpGrabTarget {
    Selector(String),
    Point { x: f64, y: f64 },
}

/// Element bounding rectangle in CSS viewport coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct CdpGrabRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Optional React dev-mode fiber `_debugSource` metadata attached to a grabbed node.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CdpReactFiberSource {
    pub file_name: String,
    pub line_number: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub column_number: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub component_name: Option<String>,
}

impl CdpReactFiberSource {
    /// Returns a compact `fileName:lineNumber` source locator string.
    pub fn format_location(&self) -> String {
        format!("{}:{}", self.file_name, self.line_number)
    }
}

/// Viewport-clamped clip region compatible with CDP `Page.captureScreenshot`.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct CdpScreenshotClip {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub scale: f64,
}

/// Structured result emitted by the CDP element grab script.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CdpGrabResult {
    pub tag: String,
    #[serde(default)]
    pub selector: String,
    #[serde(default)]
    pub accessible_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    #[serde(default)]
    pub ancestor_path: Vec<String>,
    #[serde(default)]
    pub computed_styles: BTreeMap<String, String>,
    pub rect: CdpGrabRect,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub react_source: Option<CdpReactFiberSource>,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub outer_html: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub title: String,
}

/// Returns `true` when `property` is part of [`COMPUTED_CSS_ALLOWLIST`].
pub fn is_allowlisted_css_property(property: &str) -> bool {
    COMPUTED_CSS_ALLOWLIST.contains(&property)
}

/// Builds a self-contained JS snippet that resolves `selector_or_point` and returns
/// a JSON-encoded [`CdpGrabResult`] (or `null` when no element matches).
pub fn build_element_grab_script(selector_or_point: &CdpGrabTarget) -> String {
    let target_value = match selector_or_point {
        CdpGrabTarget::Selector(selector) => serde_json::json!({
            "kind": "selector",
            "selector": selector,
        }),
        CdpGrabTarget::Point { x, y } => serde_json::json!({
            "kind": "point",
            "x": if x.is_finite() { *x } else { 0.0 },
            "y": if y.is_finite() { *y } else { 0.0 },
        }),
    };
    let target_json = serde_json::to_string(&target_value).unwrap_or_else(|_| "null".to_string());
    let allowlist_json =
        serde_json::to_string(&COMPUTED_CSS_ALLOWLIST).unwrap_or_else(|_| "[]".to_string());
    ELEMENT_GRAB_JS_TEMPLATE
        .replace("__KITE_GRAB_TARGET__", &target_json)
        .replace("__KITE_GRAB_CSS_ALLOWLIST__", &allowlist_json)
}

/// Clamps `rect` to the viewport and builds a CDP `Page.captureScreenshot` clip.
/// Returns `None` when the viewport or intersected rectangle has no visible area.
pub fn compute_screenshot_clip(
    rect: CdpGrabRect,
    viewport_w: f64,
    viewport_h: f64,
    dpr: f64,
) -> Option<CdpScreenshotClip> {
    let nums = [rect.x, rect.y, rect.width, rect.height, viewport_w, viewport_h];
    if nums.iter().any(|n| !n.is_finite())
        || viewport_w <= 0.0
        || viewport_h <= 0.0
        || rect.width <= 0.0
        || rect.height <= 0.0
    {
        return None;
    }
    let left = rect.x.max(0.0).min(viewport_w);
    let top = rect.y.max(0.0).min(viewport_h);
    let width = (rect.x + rect.width).max(0.0).min(viewport_w) - left;
    let height = (rect.y + rect.height).max(0.0).min(viewport_h) - top;
    if width <= 0.0 || height <= 0.0 {
        return None;
    }
    let scale = if dpr.is_finite() && dpr > 0.0 { dpr } else { 1.0 };
    Some(CdpScreenshotClip { x: left, y: top, width, height, scale })
}

/// Parses raw JSON returned by [`build_element_grab_script`] into a validated
/// [`CdpGrabResult`], retaining only keys in [`COMPUTED_CSS_ALLOWLIST`].
pub fn parse_cdp_grab_json(raw: &str) -> Result<CdpGrabResult, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "null" {
        return Err("No matching DOM element found".to_string());
    }
    let mut result: CdpGrabResult = serde_json::from_str(trimmed)
        .map_err(|err| format!("Invalid CDP grab payload: {err}"))?;
    result.tag = result.tag.trim().to_ascii_lowercase();
    if result.tag.is_empty() {
        return Err("CDP grab payload is missing element tag".to_string());
    }
    result.computed_styles.retain(|key, _| is_allowlisted_css_property(key));
    if result.outer_html.chars().count() > MAX_GRAB_OUTER_HTML_CHARS {
        result.outer_html = result.outer_html.chars().take(MAX_GRAB_OUTER_HTML_CHARS).collect();
    }
    Ok(result)
}

const ELEMENT_GRAB_JS_TEMPLATE: &str = r#"(() => {
  const target = __KITE_GRAB_TARGET__;
  const cssAllowlist = __KITE_GRAB_CSS_ALLOWLIST__;
  if (!target) return JSON.stringify(null);
  let el = null;
  if (target.kind === 'selector' && typeof target.selector === 'string') {
    try { el = document.querySelector(target.selector); } catch { el = null; }
  } else if (target.kind === 'point' && typeof document.elementFromPoint === 'function') {
    el = document.elementFromPoint(Number(target.x) || 0, Number(target.y) || 0);
  }
  if (!el || el.nodeType !== 1) return JSON.stringify(null);
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const cssEscape = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/([^a-zA-Z0-9_-])/g, '\\$1'));
  const buildSelector = (node) => {
    if (node.id) return '#' + cssEscape(node.id);
    const tid = node.getAttribute && (node.getAttribute('data-testid') || node.getAttribute('data-test-id'));
    if (tid) return '[data-testid="' + String(tid).replace(/"/g, '\\"') + '"]';
    const parts = [];
    let cur = node;
    while (cur && cur.nodeType === 1 && parts.length < 5) {
      let part = cur.tagName.toLowerCase();
      if (cur.id) { parts.unshift('#' + cssEscape(cur.id)); break; }
      const parent = cur.parentElement;
      if (parent) {
        const same = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
        if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(cur) + 1) + ')';
      }
      parts.unshift(part);
      cur = parent;
    }
    return parts.join(' > ');
  };
  const getAccessibleName = (node) => {
    const ariaLabel = norm(node.getAttribute && node.getAttribute('aria-label'));
    if (ariaLabel) return ariaLabel;
    const labelledBy = norm(node.getAttribute && node.getAttribute('aria-labelledby'));
    if (labelledBy) {
      const joined = norm(labelledBy.split(/\s+/).map((id) => {
        const ref = document.getElementById(id);
        return ref ? (ref.innerText || ref.textContent || '') : '';
      }).join(' '));
      if (joined) return joined;
    }
    if (node.id && node.tagName && /^(INPUT|TEXTAREA|SELECT)$/.test(node.tagName)) {
      const label = document.querySelector('label[for="' + cssEscape(node.id) + '"]');
      if (label && norm(label.innerText || label.textContent)) return norm(label.innerText || label.textContent);
    }
    const wrapLabel = node.closest && node.closest('label');
    if (wrapLabel && node !== wrapLabel) {
      const txt = norm(wrapLabel.innerText || wrapLabel.textContent);
      if (txt) return txt;
    }
    for (const attr of ['alt', 'title', 'placeholder']) {
      const val = norm(node.getAttribute && node.getAttribute(attr));
      if (val) return val;
    }
    return norm(node.innerText || node.textContent).slice(0, 200);
  };
  const buildAncestorPath = (node) => {
    const chain = [];
    let cur = node.parentElement;
    while (cur && cur.nodeType === 1 && chain.length < 12) {
      let seg = cur.tagName.toLowerCase();
      if (cur.id) seg += '#' + cur.id;
      const role = norm(cur.getAttribute && cur.getAttribute('role'));
      if (role) seg += '[role="' + role + '"]';
      chain.unshift(seg);
      cur = cur.parentElement;
    }
    return chain;
  };
  const readReactSource = (node) => {
    const fiberKey = Object.keys(node).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
    if (!fiberKey) return null;
    let fiber = node[fiberKey];
    let componentName = null;
    for (let i = 0; i < 24 && fiber; i++) {
      if (!componentName && fiber.type && typeof fiber.type !== 'string') {
        const n = fiber.type.displayName || fiber.type.name;
        if (n && typeof n === 'string') componentName = n;
      }
      const src = fiber._debugSource;
      if (src && typeof src.fileName === 'string' && Number.isFinite(Number(src.lineNumber))) {
        return {
          fileName: src.fileName,
          lineNumber: Math.max(0, Math.round(Number(src.lineNumber))),
          columnNumber: Number.isFinite(Number(src.columnNumber)) ? Math.max(0, Math.round(Number(src.columnNumber))) : null,
          componentName: componentName || null
        };
      }
      fiber = fiber.return;
    }
    return null;
  };
  const r = el.getBoundingClientRect();
  const cs = window.getComputedStyle(el);
  const computedStyles = {};
  for (const prop of cssAllowlist) computedStyles[prop] = String(cs.getPropertyValue(prop) || '').trim();
  const roleAttr = norm(el.getAttribute && el.getAttribute('role'));
  return JSON.stringify({
    tag: el.tagName.toLowerCase(),
    selector: buildSelector(el),
    accessibleName: getAccessibleName(el),
    role: roleAttr || null,
    ancestorPath: buildAncestorPath(el),
    computedStyles,
    rect: { x: r.left, y: r.top, width: r.width, height: r.height },
    reactSource: readReactSource(el),
    text: norm(el.innerText || el.textContent).slice(0, 240),
    outerHtml: norm(el.outerHTML).slice(0, 1500),
    url: String(location.href || ''),
    title: String(document.title || '')
  });
})()"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allowlist_contains_exact_16_core_properties() {
        assert_eq!(COMPUTED_CSS_ALLOWLIST.len(), 16);
        let expected = [
            "display", "position", "width", "height", "padding", "margin", "color",
            "background-color", "font-family", "font-size", "font-weight", "line-height",
            "border", "border-radius", "gap", "opacity",
        ];
        for prop in expected {
            assert!(is_allowlisted_css_property(prop), "missing {prop}");
        }
        assert!(!is_allowlisted_css_property("cursor"));
    }

    #[test]
    fn build_script_embeds_selector_and_point_targets() {
        let sel_js = build_element_grab_script(&CdpGrabTarget::Selector(
            "button[data-testid=\"save\"]".to_string(),
        ));
        assert!(sel_js.contains(r#""kind":"selector""#));
        assert!(sel_js.contains(r#"data-testid=\"save\""#));
        assert!(sel_js.contains("__reactFiber$"));
        assert!(sel_js.contains("background-color"));
        assert!(!sel_js.contains("__KITE_GRAB_TARGET__"));
        assert!(!sel_js.contains("__KITE_GRAB_CSS_ALLOWLIST__"));

        let pt_js = build_element_grab_script(&CdpGrabTarget::Point { x: 120.5, y: 42.0 });
        assert!(pt_js.contains(r#""kind":"point""#));
        assert!(pt_js.contains("120.5") && pt_js.contains("42.0"));
    }

    #[test]
    fn compute_screenshot_clip_clamps_to_viewport_and_rejects_empty() {
        let clip = compute_screenshot_clip(
            CdpGrabRect { x: -20.0, y: 10.0, width: 200.0, height: 150.0 },
            160.0, 100.0, 2.0,
        ).expect("visible clip expected");
        assert_eq!(clip, CdpScreenshotClip { x: 0.0, y: 10.0, width: 160.0, height: 90.0, scale: 2.0 });
        let fallback_dpr = compute_screenshot_clip(
            CdpGrabRect { x: 5.0, y: 5.0, width: 50.0, height: 50.0 },
            200.0, 200.0, 0.0,
        ).expect("clip should fall back to scale 1.0");
        assert_eq!(fallback_dpr.scale, 1.0);
        assert!(compute_screenshot_clip(
            CdpGrabRect { x: 300.0, y: 10.0, width: 50.0, height: 50.0 }, 200.0, 200.0, 1.0,
        ).is_none());
        assert!(compute_screenshot_clip(
            CdpGrabRect { x: 0.0, y: 0.0, width: 0.0, height: 20.0 }, 200.0, 200.0, 1.0,
        ).is_none());
    }

    #[test]
    fn parse_cdp_grab_json_filters_allowlist_and_reads_react_source() {
        let raw = r##"{"tag":"BUTTON","selector":"#submit-btn","accessibleName":"Submit order","role":"button","ancestorPath":["main","form#checkout"],"computedStyles":{"display":"inline-flex","background-color":"rgb(10, 20, 30)","cursor":"pointer"},"rect":{"x":12,"y":24,"width":120,"height":36},"reactSource":{"fileName":"src/Checkout.tsx","lineNumber":88,"componentName":"SubmitButton"},"text":"Submit","outerHtml":"<button id=\"submit-btn\">Submit</button>","url":"http://localhost:3000/checkout","title":"Checkout"}"##;
        let parsed = parse_cdp_grab_json(raw).expect("valid payload");
        assert_eq!(parsed.tag, "button");
        assert_eq!(parsed.accessible_name, "Submit order");
        assert_eq!(parsed.ancestor_path, vec!["main", "form#checkout"]);
        assert_eq!(parsed.computed_styles.len(), 2);
        assert!(!parsed.computed_styles.contains_key("cursor"));
        assert_eq!(
            parsed.react_source.as_ref().map(CdpReactFiberSource::format_location),
            Some("src/Checkout.tsx:88".to_string())
        );
        assert!(parse_cdp_grab_json("null").is_err());
    }
}
