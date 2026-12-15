use std::collections::{BTreeMap, HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::fold_engine::FoldMessage;
use crate::tokens::sha256_hex;

/// Latched per-reference output state used to keep quiet-turn KV prefixes byte-identical.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ViewLatchEntry {
    /// `Some(text)` when the post-transform rewrote the message text; `None` when unchanged.
    pub text: Option<String>,
    /// `true` when the message was hidden/dropped by the post-transform.
    pub hidden: bool,
}

/// Fold-gated view latch table keyed by stable message reference (`mNNNNN` or raw ID fallback).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct ViewLatchState {
    pub config_digest: String,
    pub entries: BTreeMap<String, ViewLatchEntry>,
}

/// Compute a deterministic SHA-256 hex digest of the active view-transform configuration.
pub fn view_latch_config_digest(
    fold_enabled: bool,
    ccr_enabled: bool,
    max_inline_bytes: usize,
) -> String {
    sha256_hex(&format!(
        "fold={fold_enabled};ccr={ccr_enabled};max_inline_bytes={max_inline_bytes}"
    ))
}

/// Replay latched message bytes for already-seen references on quiet turns, latch newly
/// arriving references from `post_messages`, and release/refresh only when `config_digest`
/// changes or `reset_view_latches` is called at an explicit fold boundary.
pub fn apply_view_latch(
    pre_messages: &[FoldMessage],
    post_messages: &[FoldMessage],
    ref_by_raw: &BTreeMap<String, String>,
    state: &mut ViewLatchState,
    config_digest: &str,
) -> Vec<FoldMessage> {
    if state.config_digest != config_digest {
        state.entries.clear();
        state.config_digest = config_digest.to_string();
    }

    let pre_ids: HashSet<&str> = pre_messages.iter().map(|m| m.id.as_str()).collect();
    let post_by_id: HashMap<&str, &FoldMessage> = post_messages
        .iter()
        .map(|m| (m.id.as_str(), m))
        .collect();

    // Preserve any synthetic messages (e.g. fold summary blocks) introduced by `post_messages`
    // that do not correspond to an ID in `pre_messages`.
    let synthetic_prefix: Vec<FoldMessage> = post_messages
        .iter()
        .take_while(|m| !pre_ids.contains(m.id.as_str()))
        .cloned()
        .collect();
    let mut synthetic_after: HashMap<&str, Vec<FoldMessage>> = HashMap::new();
    let mut last_anchor: Option<&str> = None;
    for msg in post_messages.iter().skip(synthetic_prefix.len()) {
        if pre_ids.contains(msg.id.as_str()) {
            last_anchor = Some(msg.id.as_str());
        } else if let Some(anchor) = last_anchor {
            synthetic_after.entry(anchor).or_default().push(msg.clone());
        }
    }

    let mut out = Vec::with_capacity(pre_messages.len() + synthetic_prefix.len());
    out.extend(synthetic_prefix);

    for pre in pre_messages {
        let key = ref_by_raw
            .get(&pre.id)
            .cloned()
            .unwrap_or_else(|| pre.id.clone());

        if let Some(entry) = state.entries.get(&key) {
            if !entry.hidden {
                let mut replayed = pre.clone();
                if let Some(latched_text) = &entry.text {
                    replayed.text = latched_text.clone();
                }
                out.push(replayed);
            }
        } else if let Some(post) = post_by_id.get(pre.id.as_str()) {
            let rewritten = if post.text != pre.text {
                Some(post.text.clone())
            } else {
                None
            };
            state.entries.insert(
                key,
                ViewLatchEntry {
                    text: rewritten,
                    hidden: false,
                },
            );
            out.push((*post).clone());
        } else {
            state.entries.insert(
                key,
                ViewLatchEntry {
                    text: None,
                    hidden: true,
                },
            );
        }

        if let Some(extras) = synthetic_after.get(pre.id.as_str()) {
            out.extend(extras.iter().cloned());
        }
    }

    out
}

/// Clear all latched entries at an explicit fold boundary so the next turn re-latches
/// against the newly folded view.
pub fn reset_view_latches(state: &mut ViewLatchState) {
    state.entries.clear();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fold_engine::{FoldContentType, FoldRole};

    fn msg(id: &str, role: FoldRole, text: &str) -> FoldMessage {
        FoldMessage {
            id: id.to_string(),
            role,
            content_type: FoldContentType::Text,
            text: text.to_string(),
            tool_name: None,
            tool_call_id: None,
        }
    }

    fn refs(ids: &[&str]) -> BTreeMap<String, String> {
        ids.iter()
            .enumerate()
            .map(|(i, id)| ((*id).to_string(), format!("m{:05}", i + 1)))
            .collect()
    }

    #[test]
    fn replays_latched_bytes_across_quiet_turns_ignoring_post_drift() {
        let pre = vec![
            msg("u1", FoldRole::User, "hello"),
            msg("a1", FoldRole::Assistant, "original long output"),
        ];
        let post_turn1 = vec![
            msg("u1", FoldRole::User, "hello"),
            msg("a1", FoldRole::Assistant, "rewritten v1"),
        ];
        let map = refs(&["u1", "a1"]);
        let digest = view_latch_config_digest(true, true, 4096);
        let mut latch = ViewLatchState::default();

        let out1 = apply_view_latch(&pre, &post_turn1, &map, &mut latch, &digest);
        assert_eq!(out1[1].text, "rewritten v1");

        // Quiet turn: post_turn2 drifts to a different rewrite or drops a1,
        // but latch must replay "rewritten v1" verbatim.
        let post_turn2 = vec![msg("u1", FoldRole::User, "hello (drifted)")];
        let mut pre_turn2 = pre.clone();
        pre_turn2.push(msg("u2", FoldRole::User, "follow up"));
        let mut post_turn2_full = post_turn2;
        post_turn2_full.push(msg("u2", FoldRole::User, "follow up"));
        let map2 = refs(&["u1", "a1", "u2"]);

        let out2 = apply_view_latch(&pre_turn2, &post_turn2_full, &map2, &mut latch, &digest);
        assert_eq!(out2.len(), 3);
        assert_eq!(out2[0].text, "hello");
        assert_eq!(out2[1].text, "rewritten v1");
        assert_eq!(out2[2].text, "follow up");
    }

    #[test]
    fn reset_view_latches_and_config_digest_change_release_latched_entries() {
        let pre = vec![msg("u1", FoldRole::User, "raw")];
        let post1 = vec![msg("u1", FoldRole::User, "v1")];
        let post2 = vec![msg("u1", FoldRole::User, "v2")];
        let map = refs(&["u1"]);
        let d1 = view_latch_config_digest(true, true, 4096);
        let d2 = view_latch_config_digest(true, false, 4096);
        let mut latch = ViewLatchState::default();

        let out1 = apply_view_latch(&pre, &post1, &map, &mut latch, &d1);
        assert_eq!(out1[0].text, "v1");

        // Explicit fold boundary reset releases latches.
        reset_view_latches(&mut latch);
        let out2 = apply_view_latch(&pre, &post2, &map, &mut latch, &d1);
        assert_eq!(out2[0].text, "v2");

        // Config digest change also clears latches.
        let post3 = vec![msg("u1", FoldRole::User, "v3")];
        let out3 = apply_view_latch(&pre, &post3, &map, &mut latch, &d2);
        assert_eq!(out3[0].text, "v3");
        assert_eq!(latch.config_digest, d2);
    }

    #[test]
    fn latched_hidden_message_stays_hidden_on_quiet_turns() {
        let pre = vec![
            msg("u1", FoldRole::User, "keep"),
            msg("t1", FoldRole::Tool, "drop me"),
        ];
        let post1 = vec![msg("u1", FoldRole::User, "keep")];
        let map = refs(&["u1", "t1"]);
        let digest = view_latch_config_digest(true, true, 1024);
        let mut latch = ViewLatchState::default();

        let out1 = apply_view_latch(&pre, &post1, &map, &mut latch, &digest);
        assert_eq!(out1.len(), 1);

        // Even if post_turn2 brings t1 back, latch keeps it hidden until fold reset.
        let out2 = apply_view_latch(&pre, &pre, &map, &mut latch, &digest);
        assert_eq!(out2.len(), 1);
        assert_eq!(out2[0].id, "u1");
    }
}
