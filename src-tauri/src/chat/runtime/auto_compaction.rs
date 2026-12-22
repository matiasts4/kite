//! Post-turn smart auto-compaction scheduler and idle prompt-cache compaction watcher.

use std::sync::OnceLock;
use std::time::Duration;

use serde_json::Value;

use crate::chat::normalize::ContextUsageFacts;
use crate::chat::runtime::compaction_settings::{
    current_compaction_settings, effective_auto_compact_threshold,
};
use crate::chat::runtime::context_pipeline::read_thread_active_tokens;
use crate::chat::runtime::prompt_cache_clock::idle_compaction_registry;
use crate::chat::runtime::state::is_thread_runtime_active;
use crate::chat::runtime::thread_compaction_ipc::{
    emit_thread_repaired_event, CompactionTrigger,
};
use crate::chat::utils::now_ms;
use crate::persist::threads;

/// Starts a native provider compaction turn (`/compact` or `/compress`) tagged with its
/// trigger source (`manual`, `idle`, or `auto`) and hidden synthetic user item metadata.
pub(crate) fn start_compaction_turn(
    thread_id: &str,
    command: &str,
    trigger: CompactionTrigger,
) -> Value {
    let trigger_label = match trigger {
        CompactionTrigger::Manual => "manual",
        CompactionTrigger::Idle => "idle",
        CompactionTrigger::Auto => "auto",
    };
    super::turn::start_turn_with_display_prompt_and_meta(
        thread_id,
        None,
        command,
        None,
        Vec::new(),
        None,
        None,
        Some(serde_json::json!({
            "internalCompaction": true,
            "compactionTrigger": trigger_label,
        })),
    )
}

pub fn resolve_native_compact_command(
    provider: &str,
    available_commands: &[String],
) -> Option<&'static str> {
    let key = provider.trim().to_ascii_lowercase();
    match key.as_str() {
        "antigravity" | "codex" | "claude" | "omp" | "pi" | "opencode" | "opencode2" => {
            Some("/compact")
        }
        "hermes" => Some("/compress"),
        _ => {
            for cmd in available_commands {
                let norm = cmd.trim().to_ascii_lowercase();
                if norm == "/compact" || norm == "compact" {
                    return Some("/compact");
                }
                if norm == "/compress" || norm == "compress" {
                    return Some("/compress");
                }
            }
            None
        }
    }
}

pub fn fallback_window_for_provider_model(provider: &str, model: Option<&str>) -> u64 {
    let p = provider.trim().to_ascii_lowercase();
    let m = model.unwrap_or("").trim().to_ascii_lowercase();
    if m.contains("[1m]") || m.contains("-1m") || m.contains(":1m") {
        return 1_000_000;
    }
    if m.contains("gemini") || p == "gemini" || p == "antigravity" {
        return 1_000_000;
    }
    if m.contains("claude") || p == "claude" {
        return 200_000;
    }
    if m.contains("gpt-5") {
        return 400_000;
    }
    if m.contains("gpt-4.1") {
        return 1_000_000;
    }
    if m.contains("codex")
        || p == "codex"
        || m.starts_with("o3")
        || m.starts_with("o4")
        || m.contains("o1-")
    {
        return 200_000;
    }
    if m.contains("grok-4") || m.contains("grok-code") || m.contains("kimi-k2") {
        return 256_000;
    }
    if m.contains("grok") || p == "grok" || m.contains("qwen") {
        return 131_072;
    }
    if matches!(p.as_str(), "opencode" | "opencode2" | "pi" | "omp" | "hermes") {
        return 200_000;
    }
    128_000
}

/// Evaluates settled thread occupancy against the configured smart context threshold and,
/// when eligible, schedules post-turn auto-compaction (native-first with deterministic fallback).
pub fn maybe_schedule_post_turn_auto_compaction(thread_id: &str) {
    let settings = current_compaction_settings();
    if !settings.auto_compaction_enabled {
        return;
    }
    let candidate = {
        let Ok(store) = threads().lock() else { return };
        let Some(thread) = store
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
        else {
            return;
        };
        let is_ephemeral = thread.get("ephemeral").and_then(Value::as_bool) == Some(true)
            || thread.get("sideChat").and_then(Value::as_bool) == Some(true);
        let is_subagent = thread
            .get("parentThreadId")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty())
            || thread
                .get("subagentRole")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty());
        let has_queued = thread
            .get("queuedRuns")
            .and_then(Value::as_array)
            .is_some_and(|a| !a.is_empty());
        let waiting = thread.get("pendingApproval").is_some_and(|v| !v.is_null())
            || thread.get("pendingUserInput").is_some_and(|v| !v.is_null());
        if is_ephemeral || is_subagent || has_queued || waiting {
            return;
        }
        let provider = thread
            .get("provider")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if provider.is_empty() {
            return;
        }
        let model = thread
            .get("model")
            .and_then(Value::as_str)
            .map(ToString::to_string);
        let used_tokens = read_thread_active_tokens(thread).unwrap_or(0);
        if used_tokens == 0 {
            return;
        }
        let window_tokens = thread
            .get("contextUsage")
            .and_then(|v| serde_json::from_value::<ContextUsageFacts>(v.clone()).ok())
            .and_then(|f| f.active_window_tokens())
            .or_else(|| {
                thread
                    .pointer("/usage/contextWindowTokens")
                    .and_then(Value::as_u64)
            })
            .or_else(|| thread.get("contextWindowTokens").and_then(Value::as_u64))
            .filter(|&w| w > 0)
            .unwrap_or_else(|| fallback_window_for_provider_model(&provider, model.as_deref()));
        let available_commands: Vec<String> = thread
            .get("availableCommands")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|c| c.get("name").and_then(Value::as_str).map(ToString::to_string))
                    .collect()
            })
            .unwrap_or_default();
        Some((provider, used_tokens, window_tokens, available_commands))
    };

    let Some((provider, used_tokens, window_tokens, available_commands)) = candidate else {
        return;
    };
    let Some(threshold) = effective_auto_compact_threshold(window_tokens, settings) else {
        return;
    };
    if !idle_compaction_registry().try_claim_post_turn_auto_compaction(
        thread_id,
        used_tokens,
        threshold,
        now_ms(),
    ) {
        return;
    }

    let tid = thread_id.to_string();
    let spawn_res = std::thread::Builder::new()
        .name("kite-auto-compact".to_string())
        .spawn(move || {
            std::thread::sleep(Duration::from_millis(350));
            let still_eligible = !is_thread_runtime_active(&tid)
                && threads()
                    .lock()
                    .ok()
                    .and_then(|store| {
                        store
                            .iter()
                            .find(|t| t.get("id").and_then(Value::as_str) == Some(tid.as_str()))
                            .map(|t| {
                                let status_ok =
                                    t.get("status").and_then(Value::as_str) == Some("idle");
                                let has_queued = t
                                    .get("queuedRuns")
                                    .and_then(Value::as_array)
                                    .is_some_and(|a| !a.is_empty());
                                status_ok && !has_queued
                            })
                    })
                    .unwrap_or(false);
            if !still_eligible {
                idle_compaction_registry().clear_auto_compaction_in_flight(&tid);
                return;
            }
            if let Some(cmd) = resolve_native_compact_command(&provider, &available_commands) {
                let res = start_compaction_turn(&tid, cmd, CompactionTrigger::Auto);
                let rev = res
                    .pointer("/thread/revision")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                emit_thread_repaired_event(&tid, rev, "compacting");
            } else {
                match super::thread_compaction_ipc::compact_thread_context_with_trigger(
                    tid.clone(),
                    None,
                    CompactionTrigger::Auto,
                ) {
                    Ok(res) => {
                        let skipped = res
                            .get("skipped")
                            .and_then(Value::as_bool)
                            .unwrap_or(false);
                        let post = if skipped {
                            Some(used_tokens)
                        } else {
                            res.get("tokensAfter").and_then(Value::as_u64)
                        };
                        idle_compaction_registry()
                            .record_compaction_completed(&tid, post, now_ms());
                    }
                    Err(_) => {
                        idle_compaction_registry().clear_auto_compaction_in_flight(&tid);
                    }
                }
            }
        });
    if spawn_res.is_err() {
        idle_compaction_registry().clear_auto_compaction_in_flight(thread_id);
    }
}

/// Spawns one process-wide background watcher that triggers idle compaction for
/// long-lived Claude threads approaching 1h prompt-cache expiry or idle non-Claude threads.
pub fn start_idle_compaction_watcher() {
    static STARTED: OnceLock<()> = OnceLock::new();
    if STARTED.set(()).is_err() {
        return;
    }
    let _ = std::thread::Builder::new()
        .name("kite-idle-compaction".to_string())
        .spawn(|| loop {
            std::thread::sleep(Duration::from_secs(60));
            let settings = current_compaction_settings();
            if !settings.idle_compaction_enabled {
                continue;
            }
            let now = now_ms();
            let due = idle_compaction_registry().take_due_threads(now, true);
            for (thread_id, _turn_id) in due {
                if is_thread_runtime_active(&thread_id) {
                    continue;
                }
                let eligible = {
                    let Ok(store) = threads().lock() else {
                        continue;
                    };
                    store
                        .iter()
                        .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id.as_str()))
                        .is_some_and(|t| {
                            let provider = t.get("provider").and_then(Value::as_str).unwrap_or("");
                            let has_queued = t
                                .get("queuedRuns")
                                .and_then(Value::as_array)
                                .is_some_and(|a| !a.is_empty());
                            provider.eq_ignore_ascii_case("claude") && !has_queued
                        })
                };
                if !eligible {
                    continue;
                }
                let res = start_compaction_turn(&thread_id, "/compact", CompactionTrigger::Idle);
                let rev = res
                    .pointer("/thread/revision")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                emit_thread_repaired_event(&thread_id, rev, "compacting");
            }

            let due_det = idle_compaction_registry().take_due_deterministic_threads(
                now,
                true,
                settings.idle_compaction_threshold_tokens,
                settings.idle_compaction_minutes,
            );
            for thread_id in due_det {
                if is_thread_runtime_active(&thread_id) {
                    continue;
                }
                let eligible = {
                    let Ok(store) = threads().lock() else {
                        continue;
                    };
                    store
                        .iter()
                        .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id.as_str()))
                        .is_some_and(|t| {
                            let provider = t.get("provider").and_then(Value::as_str).unwrap_or("");
                            let has_queued = t
                                .get("queuedRuns")
                                .and_then(Value::as_array)
                                .is_some_and(|a| !a.is_empty());
                            !provider.eq_ignore_ascii_case("claude") && !has_queued
                        })
                };
                if !eligible {
                    continue;
                }
                let _ = super::thread_compaction_ipc::compact_thread_context_with_trigger(
                    thread_id,
                    None,
                    CompactionTrigger::Idle,
                );
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_native_compact_commands_and_model_windows() {
        assert_eq!(resolve_native_compact_command("antigravity", &[]), Some("/compact"));
        assert_eq!(resolve_native_compact_command("claude", &[]), Some("/compact"));
        assert_eq!(resolve_native_compact_command("codex", &[]), Some("/compact"));
        assert_eq!(resolve_native_compact_command("hermes", &[]), Some("/compress"));
        assert_eq!(
            resolve_native_compact_command("custom", &["/compact".to_string()]),
            Some("/compact")
        );
        assert_eq!(resolve_native_compact_command("grok", &[]), None);

        assert_eq!(
            fallback_window_for_provider_model("antigravity", Some("gemini-4-neon")),
            1_000_000
        );
        assert_eq!(
            fallback_window_for_provider_model("claude", Some("claude-sonnet-4")),
            200_000
        );
        assert_eq!(
            fallback_window_for_provider_model("claude", Some("claude-opus-4[1m]")),
            1_000_000
        );
        assert_eq!(fallback_window_for_provider_model("codex", Some("gpt-5.4")), 400_000);
    }
}
