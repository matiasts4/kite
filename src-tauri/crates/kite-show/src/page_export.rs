//! Self-contained HTML page exporter for `placement: "browser"` and manual Browser export.

use std::fmt::Write as _;
use std::path::Path;

use serde_json::Value;

use super::types::{ShowBrowserExportResult, ShowViewSpec};

fn escape_html(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

pub fn path_to_file_url(path: &Path) -> String {
    let raw = path.to_string_lossy().replace('\\', "/");
    let trimmed = raw.strip_prefix("//?/").unwrap_or(&raw);
    let encoded = trimmed.replace(' ', "%20");
    if encoded.starts_with('/') {
        format!("file://{encoded}")
    } else {
        format!("file:///{encoded}")
    }
}

fn format_media_src(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.starts_with("http://")
        || trimmed.starts_with("https://")
        || trimmed.starts_with("data:")
        || trimmed.starts_with("file://")
    {
        escape_html(trimmed)
    } else {
        escape_html(&path_to_file_url(Path::new(trimmed)))
    }
}

fn render_stats_html(block: &Value) -> String {
    let mut html = String::from(r#"<div class="stats-grid">"#);
    if let Some(items) = block.get("items").and_then(Value::as_array) {
        for item in items {
            let label = item.get("label").and_then(Value::as_str).unwrap_or("");
            let value = match item.get("value") {
                Some(Value::String(s)) => s.clone(),
                Some(v) => v.to_string(),
                None => String::new(),
            };
            let note = item.get("note").and_then(Value::as_str).unwrap_or("");
            let delta = match item.get("delta") {
                Some(Value::String(s)) => Some(s.clone()),
                Some(v) if !v.is_null() => Some(v.to_string()),
                _ => None,
            };
            let good = item.get("good").and_then(Value::as_bool);
            let tone_cls = match good {
                Some(true) => "delta good",
                Some(false) => "delta bad",
                None => "delta neutral",
            };
            let _ = write!(
                html,
                r#"<div class="stat-card"><div class="stat-label">{}</div><div class="stat-value">{}</div>"#,
                escape_html(label),
                escape_html(&value)
            );
            if let Some(d) = delta {
                let _ = write!(html, r#"<span class="{tone_cls}">{}</span>"#, escape_html(&d));
            }
            if !note.is_empty() {
                let _ = write!(html, r#"<div class="stat-note">{}</div>"#, escape_html(note));
            }
            html.push_str("</div>");
        }
    }
    html.push_str("</div>");
    html
}

fn render_table_html(block: &Value) -> String {
    let mut html = String::from(r#"<div class="table-wrap"><table><thead><tr>"#);
    let cols = block
        .get("columns")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut keys = Vec::with_capacity(cols.len());
    for col in &cols {
        let (key, label) = match col {
            Value::String(s) => (s.clone(), s.clone()),
            Value::Object(map) => {
                let k = map
                    .get("key")
                    .or_else(|| map.get("label"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let l = map
                    .get("label")
                    .or_else(|| map.get("key"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                (k, l)
            }
            _ => (String::new(), String::new()),
        };
        keys.push(key);
        let _ = write!(html, "<th>{}</th>", escape_html(&label));
    }
    html.push_str("</tr></thead><tbody>");
    if let Some(rows) = block.get("rows").and_then(Value::as_array) {
        for row in rows.iter().take(500) {
            html.push_str("<tr>");
            match row {
                Value::Array(cells) => {
                    for cell in cells {
                        let text = match cell {
                            Value::Null => String::new(),
                            Value::String(s) => s.clone(),
                            v => v.to_string(),
                        };
                        let _ = write!(html, "<td>{}</td>", escape_html(&text));
                    }
                }
                Value::Object(map) => {
                    for key in &keys {
                        let text = match map.get(key) {
                            None | Some(Value::Null) => String::new(),
                            Some(Value::String(s)) => s.clone(),
                            Some(v) => v.to_string(),
                        };
                        let _ = write!(html, "<td>{}</td>", escape_html(&text));
                    }
                }
                _ => {}
            }
            html.push_str("</tr>");
        }
    }
    html.push_str("</tbody></table></div>");
    html
}

fn extract_chart_series_numbers(block: &Value) -> Vec<(String, Vec<f64>)> {
    let mut out = Vec::new();
    let Some(y_arr) = block.get("y").and_then(Value::as_array) else {
        return out;
    };
    if y_arr.is_empty() {
        return out;
    }
    if y_arr[0].as_f64().is_some() {
        let nums: Vec<f64> = y_arr.iter().filter_map(Value::as_f64).collect();
        out.push(("Series 1".to_string(), nums));
    } else if y_arr[0].is_array() {
        for (idx, item) in y_arr.iter().enumerate() {
            if let Some(arr) = item.as_array() {
                let nums: Vec<f64> = arr.iter().filter_map(Value::as_f64).collect();
                out.push((format!("Series {}", idx + 1), nums));
            }
        }
    } else if y_arr[0].is_object() {
        for (idx, item) in y_arr.iter().enumerate() {
            if let Some(obj) = item.as_object() {
                let name = obj
                    .get("name")
                    .or_else(|| obj.get("label"))
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("Series {}", idx + 1));
                let nums: Vec<f64> = obj
                    .get("values")
                    .or_else(|| obj.get("data"))
                    .and_then(Value::as_array)
                    .map(|arr| arr.iter().filter_map(Value::as_f64).collect())
                    .unwrap_or_default();
                out.push((name, nums));
            }
        }
    }
    out
}

fn render_chart_html(block: &Value) -> String {
    let kind = block.get("kind").and_then(Value::as_str).unwrap_or("bar");
    let title = block.get("title").and_then(Value::as_str).unwrap_or("");
    let unit = block.get("unit").and_then(Value::as_str).unwrap_or("");
    let x_labels: Vec<String> = block
        .get("x")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|v| match v {
                    Value::String(s) => s.clone(),
                    other => other.to_string(),
                })
                .collect()
        })
        .unwrap_or_default();
    let series = extract_chart_series_numbers(block);

    let mut html = String::from(r#"<div class="chart-card">"#);
    if !title.is_empty() {
        let _ = write!(html, r#"<div class="block-subtitle">{}</div>"#, escape_html(title));
    }

    if let Some((_, first_vals)) = series.first() {
        if !first_vals.is_empty() {
            let max_val = series
                .iter()
                .flat_map(|(_, vals)| vals.iter().copied())
                .fold(0.0_f64, f64::max)
                .max(1.0);
            let width = 640.0_f64;
            let height = 220.0_f64;
            let pad_x = 36.0_f64;
            let pad_y = 20.0_f64;
            let plot_w = width - pad_x * 2.0;
            let plot_h = height - pad_y * 2.0;
            let _ = write!(
                html,
                r#"<svg class="chart-svg" viewBox="0 0 {width} {height}" role="img" aria-label="{}">"#,
                escape_html(if title.is_empty() { kind } else { title })
            );
            if kind == "bar" {
                let n = first_vals.len().max(1);
                let step = plot_w / (n as f64);
                let bar_w = (step * 0.62).max(6.0);
                for (i, val) in first_vals.iter().enumerate() {
                    let h = ((*val / max_val) * plot_h).max(2.0);
                    let x = pad_x + (i as f64) * step + (step - bar_w) / 2.0;
                    let y = pad_y + plot_h - h;
                    let _ = write!(
                        html,
                        r#"<rect x="{x:.1}" y="{y:.1}" width="{bar_w:.1}" height="{h:.1}" rx="4" fill="var(--accent)" />"#
                    );
                }
            } else {
                let n = first_vals.len().max(1);
                let mut points = String::new();
                for (i, val) in first_vals.iter().enumerate() {
                    let x = if n == 1 {
                        pad_x + plot_w / 2.0
                    } else {
                        pad_x + (i as f64 / (n - 1) as f64) * plot_w
                    };
                    let y = pad_y + plot_h - ((*val / max_val) * plot_h);
                    let _ = write!(points, "{x:.1},{y:.1} ");
                }
                let _ = write!(
                    html,
                    r#"<polyline fill="none" stroke="var(--accent)" stroke-width="2.5" points="{}" />"#,
                    points.trim()
                );
            }
            html.push_str("</svg>");
        }
    }

    if !series.is_empty() {
        html.push_str(r#"<div class="chart-legend">"#);
        for (idx, (name, vals)) in series.iter().enumerate() {
            let preview: Vec<String> = vals
                .iter()
                .take(8)
                .enumerate()
                .map(|(i, v)| {
                    let lbl = x_labels.get(i).map(String::as_str).unwrap_or("");
                    if lbl.is_empty() {
                        format!("{v}{unit}")
                    } else {
                        format!("{lbl}: {v}{unit}")
                    }
                })
                .collect();
            let _ = write!(
                html,
                r#"<div class="legend-row"><strong>{}</strong> (series {}): {}</div>"#,
                escape_html(name),
                idx + 1,
                escape_html(&preview.join(" · "))
            );
        }
        html.push_str("</div>");
    }
    html.push_str("</div>");
    html
}

fn render_diff_html(block: &Value) -> String {
    let patch = block
        .get("resolvedPatch")
        .or_else(|| block.get("patch"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let mut html = String::from(r#"<pre class="diff-block">"#);
    for line in patch.lines() {
        let cls = if line.starts_with('+') && !line.starts_with("+++") {
            "diff-add"
        } else if line.starts_with('-') && !line.starts_with("---") {
            "diff-del"
        } else if line.starts_with("@@") {
            "diff-hunk"
        } else {
            "diff-ctx"
        };
        let _ = writeln!(html, r#"<span class="{cls}">{}</span>"#, escape_html(line));
    }
    html.push_str("</pre>");
    html
}

fn render_prototype_html(block: &Value) -> String {
    const MAX_EXPORT_HTML_BYTES: u64 = 2 * 1024 * 1024;

    let caption = block.get("caption").and_then(Value::as_str).unwrap_or("").trim();
    let variant = block
        .get("variantLabel")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let viewport = block
        .get("viewport")
        .and_then(Value::as_str)
        .unwrap_or("desktop")
        .trim();
    let screen_id = block
        .get("screenId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let html_path = block
        .get("htmlPath")
        .or_else(|| block.get("path"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let screenshot = block
        .get("screenshotUrl")
        .or_else(|| block.get("screenshotPath"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();

    let inline_html = block
        .get("html")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            if html_path.is_empty() {
                return None;
            }
            let p = Path::new(html_path);
            let meta = std::fs::metadata(p).ok()?;
            if !meta.is_file() || meta.len() > MAX_EXPORT_HTML_BYTES {
                return None;
            }
            std::fs::read_to_string(p).ok()
        });

    let mut meta_parts = Vec::new();
    if !variant.is_empty() {
        meta_parts.push(variant.to_string());
    }
    if !viewport.is_empty() {
        meta_parts.push(format!("viewport: {viewport}"));
    }
    if !screen_id.is_empty() {
        meta_parts.push(format!("screen: {screen_id}"));
    }

    let mut html = String::from(r#"<div class="prototype-card"><div class="prototype-header"><span class="badge">prototype</span>"#);
    if !meta_parts.is_empty() {
        let _ = write!(
            html,
            r#"<span class="meta">{}</span>"#,
            escape_html(&meta_parts.join(" · "))
        );
    }
    html.push_str("</div>");

    if let Some(raw_html) = inline_html {
        let _ = write!(
            html,
            r#"<iframe class="prototype-frame" sandbox="allow-scripts" srcdoc="{}" title="{}"></iframe>"#,
            escape_html(&raw_html),
            escape_html(if caption.is_empty() { "Prototype preview" } else { caption })
        );
    } else if !screenshot.is_empty() {
        let _ = write!(
            html,
            r#"<figure class="media-card"><img src="{}" alt="{}" /></figure>"#,
            format_media_src(screenshot),
            escape_html(if caption.is_empty() { "Prototype screenshot" } else { caption })
        );
    } else if !html_path.is_empty() {
        let _ = write!(
            html,
            r#"<div class="meta">Prototype HTML: <code>{}</code></div>"#,
            escape_html(html_path)
        );
    }

    if !caption.is_empty() {
        let _ = write!(
            html,
            r#"<div class="prototype-caption">{}</div>"#,
            escape_html(caption)
        );
    }
    html.push_str("</div>");
    html
}

fn render_block_html(block: &Value) -> String {
    let btype = block.get("type").and_then(Value::as_str).unwrap_or("unknown");
    match btype {
        "markdown" => {
            let text = block.get("text").and_then(Value::as_str).unwrap_or("");
            format!(r#"<div class="markdown-block"><pre class="prose-pre">{}</pre></div>"#, escape_html(text))
        }
        "stats" => render_stats_html(block),
        "table" => render_table_html(block),
        "chart" => render_chart_html(block),
        "flow" | "sequence" | "mermaid" | "blueprint" => {
            let raw = block
                .get("text")
                .and_then(Value::as_str)
                .map(str::to_string)
                .unwrap_or_else(|| serde_json::to_string_pretty(block).unwrap_or_default());
            format!(
                r#"<div class="diagram-card"><div class="badge">{}</div><pre class="code-pre">{}</pre></div>"#,
                escape_html(btype),
                escape_html(&raw)
            )
        }
        "image" => {
            let src = block
                .get("url")
                .or_else(|| block.get("path"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let caption = block.get("caption").and_then(Value::as_str).unwrap_or("");
            let mut html = format!(
                r#"<figure class="media-card"><img src="{}" alt="{}" />"#,
                format_media_src(src),
                escape_html(caption)
            );
            if !caption.is_empty() {
                let _ = write!(html, "<figcaption>{}</figcaption>", escape_html(caption));
            }
            html.push_str("</figure>");
            html
        }
        "compare" => {
            let before = block.get("before").and_then(Value::as_str).unwrap_or("");
            let after = block.get("after").and_then(Value::as_str).unwrap_or("");
            format!(
                r#"<div class="compare-grid"><figure class="media-card"><figcaption>Before</figcaption><img src="{}" alt="Before" /></figure><figure class="media-card"><figcaption>After</figcaption><img src="{}" alt="After" /></figure></div>"#,
                format_media_src(before),
                format_media_src(after)
            )
        }
        "diff" => render_diff_html(block),
        "prototype" => render_prototype_html(block),
        "log" => {
            let cmd = block.get("command").and_then(Value::as_str).unwrap_or("");
            format!(
                r#"<div class="diagram-card"><div class="badge">log</div><code>{}</code></div>"#,
                escape_html(cmd)
            )
        }
        "choice" => {
            let asked = block
                .get("question")
                .or_else(|| block.get("prompt"))
                .or_else(|| block.get("label"))
                .and_then(Value::as_str)
                .unwrap_or("Select an option");
            let mut html = format!(
                r#"<div class="interactive-card"><div class="block-subtitle">{}</div><ol>"#,
                escape_html(asked)
            );
            if let Some(opts) = block.get("options").and_then(Value::as_array) {
                for opt in opts {
                    let lbl = opt.get("label").and_then(Value::as_str).unwrap_or("");
                    let _ = write!(html, "<li>{}</li>", escape_html(lbl));
                }
            }
            html.push_str("</ol></div>");
            html
        }
        "confirm" => {
            let summary = block.get("summary").and_then(Value::as_str).unwrap_or("");
            format!(
                r#"<div class="interactive-card"><div class="badge">confirm</div><p>{}</p></div>"#,
                escape_html(summary)
            )
        }
        other => format!(
            r#"<div class="diagram-card"><div class="badge">{}</div><pre class="code-pre">{}</pre></div>"#,
            escape_html(other),
            escape_html(&serde_json::to_string_pretty(block).unwrap_or_default())
        ),
    }
}

pub fn render_view_html(view: &ShowViewSpec) -> String {
    let mut blocks_html = String::new();
    for block in &view.blocks {
        blocks_html.push_str(r#"<section class="block">"#);
        blocks_html.push_str(&render_block_html(block));
        blocks_html.push_str("</section>");
    }

    format!(
        r#"<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>{title}</title>
<style>
:root {{
  --bg: #0f1115;
  --surface: #171a21;
  --border: #2a2f3a;
  --text: #e6e9ef;
  --muted: #98a2b3;
  --accent: #3b82f6;
  --good: #22c55e;
  --bad: #ef4444;
}}
@media (prefers-color-scheme: light) {{
  :root {{
    --bg: #f8fafc;
    --surface: #ffffff;
    --border: #e2e8f0;
    --text: #0f172a;
    --muted: #64748b;
    --accent: #2563eb;
    --good: #16a34a;
    --bad: #dc2626;
  }}
}}
* {{ box-sizing: border-box; }}
body {{
  margin: 0;
  padding: 24px;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  background: var(--bg);
  color: var(--text);
  line-height: 1.5;
}}
.page {{ max-width: 1120px; margin: 0 auto; display: flex; flex-direction: column; gap: 16px; }}
.header {{ display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 8px; border-bottom: 1px solid var(--border); padding-bottom: 12px; }}
.header h1 {{ margin: 0; font-size: 20px; font-weight: 600; }}
.meta {{ font-size: 12px; color: var(--muted); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }}
.block {{ background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 16px; }}
.stats-grid {{ display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 12px; }}
.stat-card {{ border: 1px solid var(--border); border-radius: 8px; padding: 12px; }}
.stat-label {{ font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }}
.stat-value {{ font-size: 22px; font-weight: 600; font-variant-numeric: tabular-nums; margin-top: 4px; }}
.stat-note {{ font-size: 12px; color: var(--muted); margin-top: 4px; }}
.delta {{ display: inline-block; font-size: 11px; padding: 2px 6px; border-radius: 9999px; margin-top: 4px; border: 1px solid var(--border); }}
.delta.good {{ color: var(--good); }}
.delta.bad {{ color: var(--bad); }}
.table-wrap {{ overflow-x: auto; }}
table {{ width: 100%; border-collapse: collapse; font-size: 13px; font-variant-numeric: tabular-nums; }}
th, td {{ text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border); }}
th {{ font-weight: 600; color: var(--muted); }}
.chart-svg {{ width: 100%; max-height: 260px; display: block; }}
.chart-legend {{ margin-top: 10px; font-size: 12px; color: var(--muted); display: flex; flex-direction: column; gap: 4px; }}
.prose-pre, .code-pre, .diff-block {{ margin: 0; white-space: pre-wrap; word-break: break-word; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }}
.diff-add {{ display: block; color: var(--good); }}
.diff-del {{ display: block; color: var(--bad); }}
.diff-hunk {{ display: block; color: var(--accent); }}
.diff-ctx {{ display: block; }}
.media-card {{ margin: 0; }}
.media-card img {{ max-width: 100%; border-radius: 8px; display: block; }}
.media-card figcaption {{ font-size: 12px; color: var(--muted); margin-top: 6px; }}
.compare-grid {{ display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; }}
.badge {{ display: inline-block; font-size: 11px; text-transform: uppercase; color: var(--muted); border: 1px solid var(--border); border-radius: 6px; padding: 1px 6px; margin-bottom: 8px; }}
.block-subtitle {{ font-weight: 600; margin-bottom: 8px; }}
.prototype-card {{ display: flex; flex-direction: column; gap: 10px; }}
.prototype-header {{ display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }}
.prototype-header .badge {{ margin-bottom: 0; }}
.prototype-frame {{ width: 100%; min-height: 480px; border: 1px solid var(--border); border-radius: 8px; background: #ffffff; }}
.prototype-caption {{ font-size: 12px; color: var(--muted); }}
</style>
</head>
<body>
<main class="page">
  <header class="header">
    <h1>{title}</h1>
    <div class="meta">pane: {pane} · thread: {thread}</div>
  </header>
  {blocks}
</main>
</body>
</html>
"#,
        title = escape_html(&view.title),
        pane = escape_html(&view.pane),
        thread = escape_html(&view.thread_id),
        blocks = blocks_html,
    )
}

pub fn write_browser_html_file(
    thread_dir: &Path,
    view: &ShowViewSpec,
) -> Result<ShowBrowserExportResult, String> {
    std::fs::create_dir_all(thread_dir)
        .map_err(|e| format!("Failed to create show directory {}: {e}", thread_dir.display()))?;
    let html_path = thread_dir.join(format!("{}.html", view.pane));
    let html = render_view_html(view);
    std::fs::write(&html_path, html)
        .map_err(|e| format!("Failed to write browser export {}: {e}", html_path.display()))?;
    let canonical = std::fs::canonicalize(&html_path).unwrap_or(html_path);
    let file_url = path_to_file_url(&canonical);
    let file_path = canonical.to_string_lossy().replace(r"\\?\", "");
    Ok(ShowBrowserExportResult {
        file_path,
        file_url,
    })
}
