use super::super::{extract_text_from_cli_output, tool_result};
use serde_json::{json, Value};

pub(crate) fn format_compact_android_host_facts(hf: &Value) -> String {
    let serial = hf.get("deviceSerial").and_then(Value::as_str).unwrap_or("-");
    let pkg = hf
        .get("currentPackage")
        .and_then(Value::as_str)
        .unwrap_or("unknown.app");
    let act = hf
        .get("currentActivity")
        .and_then(Value::as_str)
        .unwrap_or("Main");
    let visited = hf
        .get("visitedScreens")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_default();
    let crashes = hf.get("crashCount").and_then(Value::as_u64).unwrap_or(0);
    let paused = hf
        .get("pausedForAuth")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let takeover = hf
        .get("takeoverRequested")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let shot = hf.get("lastScreenshotSha256").and_then(Value::as_str);

    let mut line =
        format!("hostFacts: device={serial} app={pkg}/{act} visited=[{visited}] crashes={crashes}");
    if paused {
        let kind = hf
            .get("sensitiveKind")
            .and_then(Value::as_str)
            .unwrap_or("sensitive");
        line.push_str(&format!(" paused={kind}"));
    }
    if takeover {
        line.push_str(" takeover=true");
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

pub(crate) fn append_android_host_facts_line(out: &mut String, parsed: &Value) {
    if let Some(hf) = parsed.get("hostFacts") {
        if !hf.is_null() {
            out.push('\n');
            out.push_str(&format_compact_android_host_facts(hf));
        }
    }
}

pub(crate) fn format_compact_android_snapshot_block(snap: &Value) -> String {
    let outcome = snap
        .get("outcome")
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let route = snap.get("route").and_then(Value::as_str).unwrap_or("");
    let pkg = snap.get("package").and_then(Value::as_str).unwrap_or("");
    let act = snap.get("activity").and_then(Value::as_str).unwrap_or("");
    let refs = snap.get("refCount").and_then(Value::as_u64).unwrap_or(0);
    let nodes = snap.get("nodeCount").and_then(Value::as_u64).unwrap_or(0);
    let raw = snap.get("rawTokens").and_then(Value::as_u64).unwrap_or(0);
    let deliv = snap
        .get("deliveredTokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let pct = if raw > 0 && raw > deliv {
        ((raw - deliv) * 100) / raw
    } else {
        0
    };
    let mut header = format!("outcome={outcome}");
    if !route.is_empty() {
        header.push_str(&format!(" route={route}"));
    } else if !pkg.is_empty() {
        header.push_str(&format!(" app={pkg}/{act}"));
    }
    header.push_str(&format!(
        " refs={refs} nodes={nodes} tokens={raw}->{deliv} ({pct}% saved)"
    ));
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

pub(crate) fn format_compact_android_mcp_output(action: &str, parsed: &Value) -> Option<String> {
    if parsed.get("ok").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let serial = parsed
        .get("deviceSerial")
        .and_then(Value::as_str)
        .unwrap_or("-");

    match action {
        "discover" => {
            let devs = parsed.get("devices").and_then(Value::as_array);
            let avds = parsed.get("avds").and_then(Value::as_array);
            let mut out = format!(
                "[android:discover] devices={} avds={} recipes={}",
                devs.map_or(0, Vec::len),
                avds.map_or(0, Vec::len),
                parsed.get("recipeCount").and_then(Value::as_u64).unwrap_or(0),
            );
            if let Some(arr) = devs {
                for d in arr {
                    let ds = d.get("serial").and_then(Value::as_str).unwrap_or("-");
                    let st = d.get("state").and_then(Value::as_str).unwrap_or("-");
                    let model = d.get("model").and_then(Value::as_str).unwrap_or("");
                    out.push_str(&format!("\n  device {ds} state={st} model={model}"));
                }
            }
            if let Some(arr) = avds {
                let names: Vec<&str> = arr.iter().filter_map(Value::as_str).collect();
                if !names.is_empty() {
                    out.push_str(&format!("\n  avds: {}", names.join(", ")));
                }
            }
            Some(out)
        }
        "emulator" => {
            let op = parsed.get("op").and_then(Value::as_str).unwrap_or("list");
            let mut out = format!("[android:emulator:{op}] device={serial}");
            if let Some(avd) = parsed.get("avd").and_then(Value::as_str) {
                out.push_str(&format!(" avd={avd}"));
            }
            if let Some(profile) = parsed.get("profile").and_then(Value::as_str) {
                out.push_str(&format!(" profile={profile}"));
            }
            if let Some(via) = parsed.get("via").and_then(Value::as_str) {
                out.push_str(&format!(" via={via}"));
            }
            if let Some(headless) = parsed.get("headless").and_then(Value::as_bool) {
                out.push_str(&format!(" headless={headless}"));
            }
            if let Some(reused) = parsed.get("reused").and_then(Value::as_bool) {
                out.push_str(&format!(" reused={reused}"));
            }
            if let Some(job) = parsed.get("job").and_then(Value::as_object) {
                let jid = job
                    .get("job_id")
                    .or_else(|| job.get("id"))
                    .and_then(Value::as_str)
                    .unwrap_or("-");
                let jst = job.get("status").and_then(Value::as_str).unwrap_or("queued");
                out.push_str(&format!(" job={jid}({jst})"));
            }
            if let Some(arr) = parsed.get("avds").and_then(Value::as_array) {
                let names: Vec<&str> = arr.iter().filter_map(Value::as_str).collect();
                out.push_str(&format!(" avds=[{}]", names.join(", ")));
            }
            if let Some(arr) = parsed.get("profiles").and_then(Value::as_array) {
                out.push_str(&format!(" profiles={}", arr.len()));
                let mut labels: Vec<String> = Vec::new();
                for item in arr.iter().take(24) {
                    if let Some(s) = item.as_str() {
                        labels.push(s.to_string());
                    } else if let Some(obj) = item.as_object() {
                        let id = obj
                            .get("id")
                            .or_else(|| obj.get("profile"))
                            .or_else(|| obj.get("name"))
                            .and_then(Value::as_str);
                        let name = obj.get("name").and_then(Value::as_str);
                        match (id, name) {
                            (Some(i), Some(n)) if i != n => labels.push(format!("{i} ({n})")),
                            (Some(i), _) => labels.push(i.to_string()),
                            _ => {}
                        }
                    }
                }
                if !labels.is_empty() {
                    out.push_str(&format!("\n  profiles: {}", labels.join(", ")));
                    if arr.len() > 24 {
                        out.push_str(&format!(" (+{} more)", arr.len() - 24));
                    }
                }
            }
            if let Some(output) = parsed
                .get("output")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let snippet: String = output.chars().take(200).collect();
                out.push_str(&format!("\n  output: {snippet}"));
            }
            Some(out)
        }
        "preview" => {
            let op = parsed.get("op").and_then(Value::as_str).unwrap_or("state");
            let conv = parsed
                .get("conversationId")
                .and_then(Value::as_str)
                .unwrap_or("-");
            let mut out = format!("[android:preview:{op}] conv={conv}");
            if let Some(reference) = parsed.get("reference").and_then(Value::as_str) {
                out.push_str(&format!(" ref={reference}"));
            }
            if let Some(status) = parsed
                .pointer("/result/job/status")
                .or_else(|| parsed.pointer("/result/status"))
                .or_else(|| parsed.pointer("/state/render/status"))
                .and_then(Value::as_str)
            {
                out.push_str(&format!(" status={status}"));
            }
            if let Some(err) = parsed
                .pointer("/result/job/error")
                .or_else(|| parsed.pointer("/result/error"))
                .or_else(|| parsed.pointer("/state/render/error"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                out.push_str(&format!("\n  error: {err}"));
            }
            if let Some(settings) = parsed.get("settings").and_then(Value::as_object) {
                let daemon = settings
                    .get("use_daemon")
                    .and_then(Value::as_bool)
                    .map(|b| b.to_string())
                    .unwrap_or_else(|| "-".to_string());
                let ctree = settings
                    .get("component_tree")
                    .and_then(Value::as_bool)
                    .map(|b| b.to_string())
                    .unwrap_or_else(|| "-".to_string());
                out.push_str(&format!(" use_daemon={daemon} component_tree={ctree}"));
            }
            let preview_arr = parsed
                .pointer("/state/previews")
                .or_else(|| parsed.pointer("/previews/previews"))
                .or_else(|| parsed.pointer("/previews/items"))
                .or_else(|| parsed.get("previews"))
                .and_then(Value::as_array);
            if let Some(previews) = preview_arr {
                out.push_str(&format!(" previews={}", previews.len()));
                for item in previews.iter().take(40) {
                    if let Some(fqn) = item.as_str() {
                        out.push_str(&format!("\n  preview {fqn}"));
                    } else if let Some(obj) = item.as_object() {
                        let fqn = obj
                            .get("fqn")
                            .or_else(|| obj.get("methodFqn"))
                            .or_else(|| obj.get("method_fqn"))
                            .or_else(|| obj.get("name"))
                            .and_then(Value::as_str)
                            .unwrap_or("-");
                        let st = obj.get("status").and_then(Value::as_str);
                        let p_err = obj
                            .get("error")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty());
                        out.push_str(&format!("\n  preview {fqn}"));
                        if let Some(s) = st {
                            out.push_str(&format!(" status={s}"));
                        }
                        if let Some(imgs) = obj.get("images").and_then(Value::as_array) {
                            let paths: Vec<&str> = imgs
                                .iter()
                                .filter_map(|im| {
                                    im.as_str()
                                        .or_else(|| im.get("path").and_then(Value::as_str))
                                })
                                .collect();
                            if !paths.is_empty() {
                                out.push_str(&format!(" images=[{}]", paths.join(", ")));
                            }
                        }
                        if let Some(e) = p_err {
                            out.push_str(&format!(" error={e}"));
                        }
                    }
                }
                if previews.len() > 40 {
                    out.push_str(&format!("\n  (+{} more previews)", previews.len() - 40));
                }
            } else if let Some(raw) = parsed
                .pointer("/previews/raw")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let snippet: String = raw.chars().take(600).collect();
                out.push_str(&format!("\n  {snippet}"));
            }
            if let Some(images) = parsed
                .pointer("/result/job/images")
                .or_else(|| parsed.pointer("/result/images"))
                .and_then(Value::as_array)
            {
                let paths: Vec<&str> = images
                    .iter()
                    .filter_map(|im| {
                        im.as_str()
                            .or_else(|| im.get("path").and_then(Value::as_str))
                    })
                    .collect();
                out.push_str(&format!(" images={}", images.len()));
                if !paths.is_empty() {
                    out.push_str(&format!("\n  images: {}", paths.join(", ")));
                }
            }
            Some(out)
        }
        "snapshot" => {
            let mut out = format!("[android:snapshot] device={serial} ");
            out.push_str(&format_compact_android_snapshot_block(parsed));
            append_android_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "open" | "launch" => {
            let origin = parsed.get("origin").and_then(Value::as_str).unwrap_or("");
            let mut out = format!("[android:open] device={serial} origin={origin}");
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
            if let Some(atlas) = parsed.get("appAtlas").and_then(Value::as_object) {
                let screens = atlas
                    .get("screens")
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", "))
                    .unwrap_or_default();
                if !screens.is_empty() {
                    out.push_str(&format!("\natlas: screens=[{screens}]"));
                }
            }
            if let Some(snap) = parsed.get("snapshot").filter(|s| !s.is_null()) {
                out.push('\n');
                out.push_str(&format_compact_android_snapshot_block(snap));
            }
            append_android_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "act" => {
            let mut out = format!("[android:act] device={serial}");
            if let Some(res) = parsed.get("result").filter(|v| !v.is_null()) {
                out.push(' ');
                out.push_str(&res.to_string());
            }
            if let Some(snap) = parsed.get("snapshot").filter(|s| !s.is_null()) {
                out.push('\n');
                out.push_str(&format_compact_android_snapshot_block(snap));
            }
            append_android_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "batch" => {
            let completed = parsed
                .get("completedSteps")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let total = parsed
                .get("totalSteps")
                .and_then(Value::as_u64)
                .unwrap_or(completed);
            let mut out = format!("[android:batch] device={serial} steps={completed}/{total}");
            if let Some(k) = parsed.get("autoSavedRecipe").and_then(Value::as_str) {
                out.push_str(&format!(" savedRecipe={k}"));
            }
            if let Some(snap) = parsed.get("snapshot").filter(|s| !s.is_null()) {
                out.push('\n');
                out.push_str(&format_compact_android_snapshot_block(snap));
            }
            append_android_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "save_recipe" => {
            let key = parsed
                .get("recipeKey")
                .and_then(Value::as_str)
                .unwrap_or("-");
            let intent = parsed.get("intent").and_then(Value::as_str).unwrap_or("");
            let origin = parsed.get("origin").and_then(Value::as_str).unwrap_or("");
            let steps = parsed.get("steps").and_then(Value::as_u64).unwrap_or(0);
            Some(format!(
                "[android:save_recipe] recipe={key} origin={origin} intent={intent} steps={steps}"
            ))
        }
        "replay" => {
            let intent = parsed.get("intent").and_then(Value::as_str).unwrap_or("");
            let key = parsed.get("recipeKey").and_then(Value::as_str).unwrap_or("");
            let exec = parsed
                .get("stepsExecuted")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let saved = parsed
                .get("tokensSaved")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let mut out = format!(
                "[android:replay] device={serial} intent={intent} recipe={key} steps={exec} savedTokens={saved}"
            );
            if let Some(healed) = parsed.get("healedSteps").and_then(Value::as_array) {
                if !healed.is_empty() {
                    out.push_str(&format!(" healed={}", healed.len()));
                }
            }
            append_android_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "logs" | "errors" => {
            let crashes = parsed.get("crashes").and_then(Value::as_u64).unwrap_or(0);
            let raw = parsed.get("rawTokens").and_then(Value::as_u64).unwrap_or(0);
            let deliv = parsed
                .get("deliveredTokens")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let mut out = format!(
                "[android:{action}] device={serial} crashes={crashes} tokens={raw}->{deliv}"
            );
            if let Some(ccr) = parsed.get("ccrHash").and_then(Value::as_str) {
                out.push_str(&format!(" ccr={ccr}"));
            }
            if let Some(body) = parsed.get("logs").and_then(Value::as_str) {
                if !body.is_empty() {
                    out.push('\n');
                    out.push_str(body);
                }
            }
            append_android_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "screenshot" => {
            let dedup = parsed
                .get("deduplicated")
                .or_else(|| parsed.get("unchanged"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let sha = parsed.get("sha256").and_then(Value::as_str).unwrap_or("-");
            let mime = parsed
                .get("mimeType")
                .and_then(Value::as_str)
                .unwrap_or("image/png");
            let ann = parsed
                .get("annotated")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let mut out = format!(
                "[android:screenshot] device={serial} unchanged={dedup} annotated={ann} sha256={sha} mime={mime}"
            );
            append_android_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "rotate" | "permissions" | "shake" | "open_url" | "button" => {
            let via = parsed.get("via").and_then(Value::as_str).unwrap_or("adb");
            let msg = parsed.get("message").and_then(Value::as_str).unwrap_or("ok");
            Some(format!("[android:{action}] device={serial} via={via} {msg}"))
        }
        "takeover" | "resume" | "receipt" => {
            let mut out = format!("[android:{action}] device={serial}");
            append_android_host_facts_line(&mut out, parsed);
            if let Some(sc) = parsed
                .get("costSummary")
                .and_then(|cs| {
                    cs.get("session")
                        .filter(|v| !v.is_null())
                        .or_else(|| cs.get("lifetime"))
                })
                .filter(|v| !v.is_null())
            {
                let ops = sc.get("actionCount").and_then(Value::as_u64).unwrap_or(0);
                let raw = sc.get("rawTokens").and_then(Value::as_u64).unwrap_or(0);
                let deliv = sc
                    .get("deliveredTokens")
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                let saved = sc.get("tokensSaved").and_then(Value::as_u64).unwrap_or(0);
                let actual_usd = sc.get("actualUsd").and_then(Value::as_f64).unwrap_or(0.0);
                let saved_usd = sc.get("savedUsd").and_then(Value::as_f64).unwrap_or(0.0);
                out.push_str(&format!(
                    "\ncost: ops={ops} tokens={raw}->{deliv} saved={saved} usd=${actual_usd:.4} savedUsd=${saved_usd:.4}"
                ));
            }
            Some(out)
        }
        _ => Some(format!("[android:{action}] {parsed}")),
    }
}


pub(crate) fn handle_android(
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
        "emulator",
        "open",
        "launch",
        "snapshot",
        "act",
        "batch",
        "save_recipe",
        "replay",
        "screenshot",
        "logs",
        "errors",
        "preview",
        "rotate",
        "permissions",
        "shake",
        "open_url",
        "button",
        "takeover",
        "resume",
        "receipt",
    ];
    if !VALID_ACTIONS.contains(&action.as_str()) {
        return tool_result(
            format!(
                "Unknown kite_android action '{action}'. Expected one of: {}.",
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
        "android".to_string(),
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
                    .unwrap_or("image/png")
                    .to_string();
                if let Some(obj) = parsed.as_object_mut() {
                    obj.remove("dataBase64");
                }
                let meta_text = if !raw_json {
                    format_compact_android_mcp_output("screenshot", &parsed)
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
                if let Some(compact) = format_compact_android_mcp_output(&action, &parsed) {
                    return tool_result(compact, false);
                }
            }
        }
    }
    tool_result(extracted, code != 0)
}
