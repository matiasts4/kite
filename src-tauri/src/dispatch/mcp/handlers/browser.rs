use super::super::{extract_text_from_cli_output, tool_result};
use serde_json::{json, Value};

pub(crate) fn format_compact_host_facts(hf: &Value) -> String {
    let visited = hf
        .get("visitedOrigins")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_default();
    let blocked = hf
        .get("blockedOrigins")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_default();
    let ce = hf.get("consoleErrorCount").and_then(Value::as_u64).unwrap_or(0);
    let ne = hf.get("networkErrorCount").and_then(Value::as_u64).unwrap_or(0);
    let paused = hf.get("pausedForAuth").and_then(Value::as_bool).unwrap_or(false);
    let pending = hf.get("pendingApprovals").and_then(Value::as_u64).unwrap_or(0);
    let shot = hf.get("lastScreenshotSha256").and_then(Value::as_str);
    let dlg = hf
        .get("activeDialog")
        .and_then(|d| d.get("dialogType").or_else(|| d.get("kind")).and_then(Value::as_str));

    let mut line = format!("hostFacts: visited=[{visited}] errors=console:{ce}/net:{ne}");
    if !blocked.is_empty() {
        line.push_str(&format!(" blocked=[{blocked}]"));
    }
    if paused {
        line.push_str(" paused=true");
    }
    if pending > 0 {
        line.push_str(&format!(" pendingApprovals={pending}"));
    }
    if let Some(dtype) = dlg {
        line.push_str(&format!(" dialog={dtype}"));
    }
    if let Some(sha) = shot {
        let short_sha: String = sha.chars().take(12).collect();
        line.push_str(&format!(" shot={short_sha}"));
    }
    if let Some(nav_err) = hf.get("navigationError").and_then(|e| e.get("code")).and_then(Value::as_str) {
        line.push_str(&format!(" navError={nav_err}"));
    }
    if let Some(popups) = hf.get("spawnedPopups").and_then(Value::as_array) {
        let ids: Vec<&str> = popups.iter().filter_map(Value::as_str).collect();
        if !ids.is_empty() {
            line.push_str(&format!(" popups=[{}]", ids.join(", ")));
        }
    }
    line
}

pub(crate) fn format_compact_snapshot_block(snap: &Value) -> String {
    let outcome = snap.get("outcome").and_then(Value::as_str).unwrap_or("unknown");
    let url = snap.get("url").and_then(Value::as_str).unwrap_or("");
    let title = snap.get("title").and_then(Value::as_str).unwrap_or("").trim();
    let refs = snap.get("refCount").and_then(Value::as_u64).unwrap_or(0);
    let nodes = snap.get("nodeCount").and_then(Value::as_u64).unwrap_or(0);
    let raw = snap.get("rawTokens").and_then(Value::as_u64).unwrap_or(0);
    let deliv = snap.get("deliveredTokens").and_then(Value::as_u64).unwrap_or(0);
    let pct = if raw > 0 && raw > deliv {
        ((raw - deliv) * 100) / raw
    } else {
        0
    };
    let mut header = format!("outcome={outcome} url={url}");
    if !title.is_empty() {
        header.push_str(&format!(" title=\"{title}\""));
    }
    header.push_str(&format!(" refs={refs} nodes={nodes} tokens={raw}->{deliv} ({pct}% saved)"));
    if let Some(ccr) = snap.get("ccrHash").and_then(Value::as_str) {
        header.push_str(&format!(" ccr={ccr}"));
    }
    if let Some(body) = snap.get("snapshot").and_then(Value::as_str) {
        if !body.is_empty() {
            header.push('\n');
            header.push_str(body);
        }
    }
    header
}

pub(crate) fn append_host_facts_line(out: &mut String, parsed: &Value) {
    if let Some(hf) = parsed.get("hostFacts") {
        if !hf.is_null() {
            out.push('\n');
            out.push_str(&format_compact_host_facts(hf));
        }
    }
}

fn surface_display_url(val: &Value) -> &str {
    val.get("displayUrl")
        .or_else(|| val.get("url"))
        .and_then(Value::as_str)
        .unwrap_or("")
}

pub(crate) fn format_compact_browser_mcp_output(action: &str, parsed: &Value) -> Option<String> {
    if parsed.get("ok").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let sid = parsed.get("surfaceId").and_then(Value::as_str).unwrap_or("-");

    match action {
        "snapshot" => {
            let mut out = format!("[browser:snapshot] surface={sid} ");
            out.push_str(&format_compact_snapshot_block(parsed));
            append_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "open" => {
            let ready = parsed.get("navigatedReady").and_then(Value::as_bool).unwrap_or(false);
            let iso = parsed.get("isolated").and_then(Value::as_bool).unwrap_or(false);
            let reused = parsed.get("reused").and_then(Value::as_bool);
            let revealed = parsed.get("revealed").and_then(Value::as_bool);
            let surface_url = parsed.get("surface").map(surface_display_url).unwrap_or("");
            let url = if !surface_url.is_empty() {
                surface_url
            } else {
                parsed
                    .get("snapshot")
                    .and_then(|s| s.get("url"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
            };
            let mut out = format!("[browser:open] surface={sid} ready={ready} isolated={iso}");
            if let Some(was_reused) = reused {
                out.push_str(&format!(" reused={was_reused}"));
            }
            out.push_str(&format!(" url={url}"));
            if revealed == Some(false) {
                out.push_str(" revealed=false");
            }
            if !ready {
                if let Some(diag) = parsed.get("readinessDiagnostics").and_then(Value::as_object) {
                    let rs = diag
                        .get("readyState")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty());
                    let inflight = diag.get("inFlightCount").and_then(Value::as_u64);
                    if let Some(state) = rs {
                        out.push_str(&format!(" readyState={state}"));
                    }
                    if let Some(cnt) = inflight {
                        out.push_str(&format!(" inFlight={cnt}"));
                    }
                }
            }
            if let Some(nav_err) = parsed.get("navigationError").and_then(Value::as_object) {
                let code = nav_err.get("code").and_then(Value::as_str).unwrap_or("ERR_NAVIGATION_FAILED");
                let msg = nav_err.get("message").and_then(Value::as_str).unwrap_or("");
                if msg.is_empty() {
                    out.push_str(&format!("\nnavigationError: {code}"));
                } else {
                    out.push_str(&format!("\nnavigationError: {code} — {msg}"));
                }
            }
            if let Some(servers) = parsed.get("discoveredServers").and_then(Value::as_array) {
                let urls: Vec<&str> = servers.iter().filter_map(Value::as_str).collect();
                if !urls.is_empty() {
                    out.push_str(&format!("\nreachableLocalServers: {}", urls.join(", ")));
                }
            }
            if let Some(recipes) = parsed.get("availableRecipes").and_then(Value::as_array) {
                if !recipes.is_empty() {
                    let parts: Vec<String> = recipes
                        .iter()
                        .filter_map(|r| {
                            let intent = r.get("intent").and_then(Value::as_str)?;
                            let slots = r
                                .get("paramSlots")
                                .and_then(Value::as_array)
                                .map(|s| {
                                    s.iter()
                                        .filter_map(Value::as_str)
                                        .collect::<Vec<_>>()
                                        .join(",")
                                })
                                .unwrap_or_default();
                            if slots.is_empty() {
                                Some(intent.to_string())
                            } else {
                                Some(format!("{intent}(params:[{slots}])"))
                            }
                        })
                        .collect();
                    if !parts.is_empty() {
                        out.push_str(&format!("\nrecipes: {}", parts.join(", ")));
                    }
                }
            }
            if let Some(atlas) = parsed.get("originAtlas").and_then(Value::as_object) {
                let routes = atlas
                    .get("routes")
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", "))
                    .unwrap_or_default();
                let errs = atlas
                    .get("errorEndpoints")
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", "))
                    .unwrap_or_default();
                if !routes.is_empty() || !errs.is_empty() {
                    out.push_str(&format!("\natlas: routes=[{routes}]"));
                    if !errs.is_empty() {
                        out.push_str(&format!(" errors=[{errs}]"));
                    }
                }
            }
            if let Some(snap) = parsed.get("snapshot").filter(|s| !s.is_null()) {
                out.push('\n');
                out.push_str(&format_compact_snapshot_block(snap));
            }
            append_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "batch" => {
            let completed = parsed.get("completedSteps").and_then(Value::as_u64).unwrap_or(0);
            let total = parsed.get("totalSteps").and_then(Value::as_u64).unwrap_or(completed);
            let mut out = format!("[browser:batch] surface={sid} steps={completed}/{total}");
            if let Some(k) = parsed
                .get("savedRecipeKey")
                .or_else(|| parsed.get("autoMinedRecipe"))
                .and_then(Value::as_str)
            {
                out.push_str(&format!(" savedRecipe={k}"));
            }
            if let Some(healed) = parsed.get("healedSteps").and_then(Value::as_array) {
                if !healed.is_empty() {
                    out.push_str(&format!(" healed={}", healed.len()));
                }
            }
            if let Some(steps) = parsed.get("steps").and_then(Value::as_array) {
                for (i, st) in steps.iter().enumerate() {
                    let step_res = st.get("result").unwrap_or(st);
                    let step_idx = st.get("index").and_then(Value::as_u64).unwrap_or(i as u64);
                    let op = step_res.get("op").and_then(Value::as_str).unwrap_or("step");
                    if let Some(val) = step_res.get("value") {
                        let ccr = step_res
                            .get("ccrHash")
                            .and_then(Value::as_str)
                            .map(|h| format!(" (ccr={h})"))
                            .unwrap_or_default();
                        let text = match val {
                            Value::String(s) => s.clone(),
                            other => other.to_string(),
                        };
                        out.push_str(&format!("\n  step#{step_idx} {op}{ccr}: {text}"));
                    }
                }
            }
            if let Some(snap) = parsed.get("snapshot").filter(|s| !s.is_null()) {
                out.push('\n');
                out.push_str(&format_compact_snapshot_block(snap));
            }
            append_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "replay" => {
            let intent = parsed.get("intent").and_then(Value::as_str).unwrap_or("");
            let key = parsed.get("recipeKey").and_then(Value::as_str).unwrap_or("");
            let exec = parsed.get("stepsExecuted").and_then(Value::as_u64).unwrap_or(0);
            let saved = parsed.get("tokensSaved").and_then(Value::as_u64).unwrap_or(0);
            let mut out = format!(
                "[browser:replay] surface={sid} intent={intent} recipe={key} steps={exec} savedTokens={saved}"
            );
            if let Some(healed) = parsed.get("healedSteps").and_then(Value::as_array) {
                if !healed.is_empty() {
                    out.push_str(&format!(" healed={}", healed.len()));
                }
            }
            if let Some(snap) = parsed.get("snapshot").filter(|s| !s.is_null()) {
                out.push('\n');
                out.push_str(&format_compact_snapshot_block(snap));
            }
            append_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "network" => {
            let comp = parsed.get("compressed").and_then(Value::as_bool).unwrap_or(false);
            let mut out = format!("[browser:network] surface={sid} compressed={comp}");
            if let Some(ccr) = parsed.get("ccrHash").and_then(Value::as_str) {
                out.push_str(&format!(" ccr={ccr}"));
            }
            if let Some(crushed) = parsed.get("output").and_then(Value::as_str) {
                out.push('\n');
                out.push_str(crushed);
                return Some(out);
            }
            let entries = parsed
                .get("data")
                .and_then(|d| d.get("entries").or(Some(d)))
                .and_then(Value::as_array)
                .or_else(|| parsed.get("network").and_then(Value::as_array));
            if let Some(arr) = entries {
                for e in arr {
                    let m = e.get("method").and_then(Value::as_str).unwrap_or("GET");
                    let st = e
                        .get("status")
                        .and_then(Value::as_u64)
                        .map(|n| n.to_string())
                        .unwrap_or_else(|| "-".to_string());
                    let rt = e.get("resourceType").and_then(Value::as_str).unwrap_or("-");
                    let u = e.get("url").and_then(Value::as_str).unwrap_or("");
                    let err = e
                        .get("errorText")
                        .and_then(Value::as_str)
                        .map(|s| format!(" ERR={s}"))
                        .unwrap_or_default();
                    out.push_str(&format!("\n  {m} {st} {rt} {u}{err}"));
                }
                if let Some(omitted) = parsed
                    .get("data")
                    .and_then(|d| d.get("omittedStaticAssets"))
                    .and_then(Value::as_u64)
                    .filter(|&n| n > 0)
                {
                    out.push_str(&format!("\n  ({omitted} static assets omitted)"));
                }
            }
            Some(out)
        }
        "console" => {
            let comp = parsed.get("compressed").and_then(Value::as_bool).unwrap_or(false);
            let mut out = format!("[browser:console] surface={sid} compressed={comp}");
            if let Some(ccr) = parsed.get("ccrHash").and_then(Value::as_str) {
                out.push_str(&format!(" ccr={ccr}"));
            }
            if let Some(crushed) = parsed.get("output").and_then(Value::as_str) {
                out.push('\n');
                out.push_str(crushed);
                return Some(out);
            }
            let entries = parsed
                .get("data")
                .and_then(Value::as_array)
                .or_else(|| parsed.get("console").and_then(Value::as_array));
            if let Some(arr) = entries {
                for e in arr {
                    let lvl = e.get("level").and_then(Value::as_str).unwrap_or("log");
                    let txt = e.get("text").and_then(Value::as_str).unwrap_or("");
                    let cnt = e.get("count").and_then(Value::as_u64).unwrap_or(1);
                    let src = match (
                        e.get("source").and_then(Value::as_str),
                        e.get("line").and_then(Value::as_u64),
                    ) {
                        (Some(s), Some(l)) => format!(" ({s}:{l})"),
                        (Some(s), None) => format!(" ({s})"),
                        _ => String::new(),
                    };
                    if cnt > 1 {
                        out.push_str(&format!("\n  [{lvl}] (x{cnt}) {txt}{src}"));
                    } else {
                        out.push_str(&format!("\n  [{lvl}] {txt}{src}"));
                    }
                }
            }
            Some(out)
        }
        "errors" => {
            let c_arr = parsed
                .get("data")
                .and_then(|d| d.get("consoleErrors"))
                .and_then(Value::as_array);
            let n_arr = parsed
                .get("data")
                .and_then(|d| d.get("networkErrors"))
                .and_then(Value::as_array);
            let c_len = c_arr.map_or(0, Vec::len);
            let n_len = n_arr.map_or(0, Vec::len);
            let mut out = format!("[browser:errors] surface={sid} console={c_len} network={n_len}");
            if let Some(arr) = c_arr {
                for e in arr {
                    let lvl = e.get("level").and_then(Value::as_str).unwrap_or("error");
                    let cnt = e.get("count").and_then(Value::as_u64).unwrap_or(1);
                    let txt = e.get("text").and_then(Value::as_str).unwrap_or("");
                    out.push_str(&format!("\n  console[{lvl}] x{cnt}: {txt}"));
                }
            }
            if let Some(arr) = n_arr {
                for e in arr {
                    let m = e.get("method").and_then(Value::as_str).unwrap_or("GET");
                    let st = e
                        .get("status")
                        .and_then(Value::as_u64)
                        .map(|n| n.to_string())
                        .unwrap_or_else(|| "ERR".to_string());
                    let u = e.get("url").and_then(Value::as_str).unwrap_or("");
                    out.push_str(&format!("\n  net[{m} {st}] {u}"));
                }
            }
            Some(out)
        }
        "discover" => {
            let servers = parsed.get("servers").and_then(Value::as_array);
            let tabs = parsed.get("openTabs").and_then(Value::as_array);
            let mut out = format!(
                "[browser:discover] servers={} openTabs={}",
                servers.map_or(0, Vec::len),
                tabs.map_or(0, Vec::len)
            );
            if let Some(arr) = servers {
                for s in arr {
                    let url = s.get("url").and_then(Value::as_str).unwrap_or("");
                    let src = s.get("source").and_then(Value::as_str).unwrap_or("");
                    let fw = s
                        .get("frameworkHint")
                        .or_else(|| s.get("framework_hint"))
                        .and_then(Value::as_str)
                        .map(|f| format!(", {f}"))
                        .unwrap_or_default();
                    let routes = s
                        .get("knownRoutes")
                        .and_then(Value::as_array)
                        .map_or(0, Vec::len);
                    let rc = s.get("recipeCount").and_then(Value::as_u64).unwrap_or(0);
                    out.push_str(&format!("\n  server {url} ({src}{fw}, routes={routes}, recipes={rc})"));
                }
            }
            if let Some(arr) = tabs {
                for t in arr {
                    let tid = t.get("surfaceId").and_then(Value::as_str).unwrap_or("-");
                    let url = surface_display_url(t);
                    let owner = t.get("ownerKind").and_then(Value::as_str).unwrap_or("-");
                    let vis = t.get("visible").and_then(Value::as_bool).unwrap_or(false);
                    let thread_seg = t
                        .get("ownerThreadId")
                        .and_then(Value::as_str)
                        .filter(|s| !s.trim().is_empty())
                        .map(|s| format!(" thread={s}"))
                        .unwrap_or_default();
                    let title = t.get("title").and_then(Value::as_str).unwrap_or("").trim();
                    if title.is_empty() {
                        out.push_str(&format!(
                            "\n  tab {tid} owner={owner} visible={vis}{thread_seg} {url}"
                        ));
                    } else {
                        out.push_str(&format!(
                            "\n  tab {tid} owner={owner} visible={vis}{thread_seg} {url} \"{title}\""
                        ));
                    }
                }
            }
            Some(out)
        }
        "tabs" => {
            let tabs = parsed.get("tabs").and_then(Value::as_array);
            let mut out = format!("[browser:tabs] count={}", tabs.map_or(0, Vec::len));
            if let Some(arr) = tabs {
                for t in arr {
                    let tid = t.get("surfaceId").and_then(Value::as_str).unwrap_or("-");
                    let url = surface_display_url(t);
                    let title = t.get("title").and_then(Value::as_str).unwrap_or("");
                    let owner = t.get("ownerKind").and_then(Value::as_str).unwrap_or("-");
                    let vis = t.get("visible").and_then(Value::as_bool).unwrap_or(false);
                    let thread_seg = t
                        .get("ownerThreadId")
                        .and_then(Value::as_str)
                        .filter(|s| !s.trim().is_empty())
                        .map(|s| format!(" thread={s}"))
                        .unwrap_or_default();
                    out.push_str(&format!(
                        "\n  {tid} owner={owner} visible={vis}{thread_seg} {url} \"{title}\""
                    ));
                }
            }
            Some(out)
        }
        "act" | "eval" => {
            let ccr = parsed
                .get("ccrHash")
                .or_else(|| parsed.get("result").and_then(|r| r.get("ccrHash")))
                .and_then(Value::as_str);
            let mut out = format!("[browser:{action}] surface={sid}");
            if let Some(h) = ccr {
                out.push_str(&format!(" ccr={h}"));
            }
            if let Some(val) = parsed
                .get("value")
                .or_else(|| parsed.get("result").and_then(|r| r.get("value")))
            {
                let rendered = match val {
                    Value::String(s) => s.clone(),
                    other => other.to_string(),
                };
                out.push('\n');
                out.push_str(&rendered);
            } else if let Some(res) = parsed.get("result") {
                out.push(' ');
                out.push_str(&res.to_string());
            }
            append_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "receipt" => {
            let mut out = format!("[browser:receipt] surface={sid}");
            append_host_facts_line(&mut out, parsed);
            if let Some(sc) = parsed.get("sessionCost").filter(|v| !v.is_null()) {
                let ops = sc
                    .get("actionCount")
                    .or_else(|| sc.get("totalOps"))
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                let raw = sc.get("rawTokens").and_then(Value::as_u64).unwrap_or(0);
                let deliv = sc.get("deliveredTokens").and_then(Value::as_u64).unwrap_or(0);
                let saved = sc.get("tokensSaved").and_then(Value::as_u64).unwrap_or(0);
                let actual_usd = sc
                    .get("actualUsd")
                    .or_else(|| sc.get("estimatedUsd"))
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0);
                let saved_usd = sc.get("savedUsd").and_then(Value::as_f64).unwrap_or(0.0);
                out.push_str(&format!(
                    "\ncost: ops={ops} tokens={raw}->{deliv} saved={saved} usd=${actual_usd:.4} savedUsd=${saved_usd:.4}"
                ));
            }
            Some(out)
        }
        "emulate" => {
            let applied = parsed
                .get("applied")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>()
                        .join(",")
                })
                .unwrap_or_default();
            let mut out = format!("[browser:emulate] surface={sid} applied=[{applied}]");
            if let Some(cs) = parsed.get("colorScheme").and_then(Value::as_str) {
                out.push_str(&format!(" colorScheme={cs}"));
            }
            if let Some(rm) = parsed.get("reducedMotion").and_then(Value::as_str) {
                out.push_str(&format!(" reducedMotion={rm}"));
            }
            if let Some(off) = parsed.get("offline").and_then(Value::as_bool) {
                out.push_str(&format!(" offline={off}"));
            }
            if let Some(lat) = parsed.get("latencyMs").and_then(Value::as_f64) {
                out.push_str(&format!(" latencyMs={lat:.0}"));
            }
            append_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "storage" => {
            let op = parsed.get("op").and_then(Value::as_str).unwrap_or("get");
            let kind = parsed.get("kind").and_then(Value::as_str).unwrap_or("all");
            let mut out = format!("[browser:storage] surface={sid} op={op} kind={kind}");
            if op == "clear" {
                out.push_str(" cleared=true");
            } else {
                let cookies = parsed
                    .get("cookies")
                    .and_then(Value::as_array)
                    .map(|a| a.len())
                    .unwrap_or(0);
                let local = parsed
                    .get("localStorage")
                    .and_then(Value::as_array)
                    .map(|a| a.len())
                    .unwrap_or(0);
                let sess = parsed
                    .get("sessionStorage")
                    .and_then(Value::as_array)
                    .map(|a| a.len())
                    .unwrap_or(0);
                out.push_str(&format!(" cookies={cookies} local={local} session={sess}"));
                if let Some(arr) = parsed.get("localStorage").and_then(Value::as_array) {
                    for entry in arr.iter().take(15) {
                        let k = entry.get("key").and_then(Value::as_str).unwrap_or("");
                        let v = entry.get("value").and_then(Value::as_str).unwrap_or("");
                        out.push_str(&format!("\n  local.{k}={v}"));
                    }
                }
                if let Some(arr) = parsed.get("sessionStorage").and_then(Value::as_array) {
                    for entry in arr.iter().take(15) {
                        let k = entry.get("key").and_then(Value::as_str).unwrap_or("");
                        let v = entry.get("value").and_then(Value::as_str).unwrap_or("");
                        out.push_str(&format!("\n  session.{k}={v}"));
                    }
                }
            }
            append_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "metrics" => {
            let m = parsed.get("metrics").unwrap_or(&Value::Null);
            let nodes = m.get("domNodes").and_then(Value::as_u64).unwrap_or(0);
            let heap = m.get("jsHeapUsedMB").and_then(Value::as_f64);
            let ttfb = m.get("ttfbMs").and_then(Value::as_u64);
            let dcl = m.get("domContentLoadedMs").and_then(Value::as_u64);
            let load = m.get("loadEventMs").and_then(Value::as_u64);
            let lcp = m.get("lcpMs").and_then(Value::as_u64);
            let mut out = format!("[browser:metrics] surface={sid} domNodes={nodes}");
            if let Some(h) = heap {
                out.push_str(&format!(" jsHeapMB={h:.2}"));
            }
            if let Some(v) = ttfb {
                out.push_str(&format!(" ttfb={v}ms"));
            }
            if let Some(v) = dcl {
                out.push_str(&format!(" dcl={v}ms"));
            }
            if let Some(v) = load {
                out.push_str(&format!(" load={v}ms"));
            }
            if let Some(v) = lcp {
                out.push_str(&format!(" lcp={v}ms"));
            }
            append_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "screenshot" => {
            let dedup = parsed
                .get("deduplicated")
                .or_else(|| parsed.get("unchanged"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let sha = parsed.get("sha256").and_then(Value::as_str).unwrap_or("-");
            let mime = parsed.get("mimeType").and_then(Value::as_str).unwrap_or("image/jpeg");
            let mut out = format!(
                "[browser:screenshot] surface={sid} unchanged={dedup} sha256={sha} mime={mime}"
            );
            append_host_facts_line(&mut out, parsed);
            Some(out)
        }
        _ => Some(format!("[browser:{action}] {parsed}")),
    }
}

/// Execute a `tools/call` request enforcing caller [`ToolPermissions`].

pub(crate) fn handle_browser(
    args: &Value,
    runner: &dyn Fn(&[String]) -> (i32, String),
) -> Value {
    let action = args
        .get("action")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_ascii_lowercase();
    const VALID_ACTIONS: &[&str] = &[
        "discover",
        "tabs",
        "open",
        "close",
        "snapshot",
        "act",
        "batch",
        "replay",
        "save_recipe",
        "console",
        "network",
        "errors",
        "screenshot",
        "eval",
        "emulate",
        "storage",
        "metrics",
        "takeover",
        "resume",
        "receipt",
    ];
    if !VALID_ACTIONS.contains(&action.as_str()) {
        return tool_result(
            format!(
                "Unknown kite_browser action '{action}'. Expected one of: {}.",
                VALID_ACTIONS.join(", ")
            ),
            true,
        );
    }
    let payload_str = serde_json::to_string(args).unwrap_or_else(|_| "{}".to_string());
    let argv = vec![
        "kite".to_string(),
        "dispatch".to_string(),
        "agent".to_string(),
        "browser".to_string(),
        action.clone(),
        "--payload".to_string(),
        payload_str,
    ];
    let (code, output) = runner(&argv);
    let extracted = extract_text_from_cli_output(&output);
    let raw_json = args
        .get("raw_json")
        .or_else(|| args.get("rawJson"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if code == 0 {
        if let Ok(mut parsed) = serde_json::from_str::<Value>(&extracted) {
            if action == "screenshot" {
                let dedup = parsed
                    .get("deduplicated")
                    .or_else(|| parsed.get("unchanged"))
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let b64 = parsed
                    .get("dataBase64")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let mime = parsed
                    .get("mimeType")
                    .and_then(Value::as_str)
                    .unwrap_or("image/jpeg")
                    .to_string();
                if let Some(obj) = parsed.as_object_mut() {
                    obj.remove("dataBase64");
                }
                let meta_text = if !raw_json {
                    format_compact_browser_mcp_output("screenshot", &parsed)
                        .unwrap_or_else(|| parsed.to_string())
                } else {
                    parsed.to_string()
                };
                if !dedup {
                    if let Some(data) = b64.filter(|s| !s.is_empty()) {
                        return json!({
                            "content": [
                                { "type": "text", "text": meta_text },
                                { "type": "image", "data": data, "mimeType": mime }
                            ],
                            "isError": false
                        });
                    }
                }
                return tool_result(meta_text, false);
            }
            if !raw_json {
                if let Some(compact) = format_compact_browser_mcp_output(&action, &parsed) {
                    return tool_result(compact, false);
                }
            }
        }
    }
    tool_result(extracted, code != 0)
}

#[cfg(test)]
#[path = "browser_tests.rs"]
mod tests;
