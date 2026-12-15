use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::Result;

/// High-level classification of an adjacent request pair.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum PairCategory {
    PureAppend,
    MidStreamRewrite,
    PrefixStableMiss,
}

/// Sub-classification when a request pair preserves its message prefix.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum AppendKind {
    Strict,
    JsonTail,
    TailFields,
}

/// Attribution of a mid-stream rewrite between incoming host payload and runtime transforms.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum DiffAttribution {
    Runtime,
    Host,
    Both,
    Unknown,
}

/// First byte-level and message-level divergence location between two request bodies.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DivergenceDetail {
    pub offset: usize,
    pub message_index: Option<usize>,
    pub before_snippet: String,
    pub after_snippet: String,
}

/// Diff result for one adjacent request pair `(i, i + 1)`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RequestPairDiff {
    pub index: usize,
    pub category: PairCategory,
    pub append_kind: Option<AppendKind>,
    pub attribution: DiffAttribution,
    pub divergence: Option<DivergenceDetail>,
    pub extra_bytes: i64,
}

/// Directory-wide summary produced by [`analyze_cache_diff_dir`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CacheDiffReport {
    pub dir: String,
    pub total_pairs: usize,
    pub pure_append: usize,
    pub mid_stream_rewrite: usize,
    pub prefix_stable_miss: usize,
    pub pairs: Vec<RequestPairDiff>,
}

/// Compares two adjacent serialized request bodies (`prev_json` -> `next_json`) and
/// optional paired incoming bodies (`prev_in_json` -> `next_in_json`) to classify
/// append stability vs mid-stream prefix rewrites.
pub fn diff_request_pair(
    prev_json: &[u8],
    next_json: &[u8],
    prev_in_json: Option<&[u8]>,
    next_in_json: Option<&[u8]>,
    index: usize,
    low_cache_hit: bool,
) -> RequestPairDiff {
    let extra_bytes = (next_json.len() as i64) - (prev_json.len() as i64);

    if next_json.len() >= prev_json.len() && next_json.starts_with(prev_json) {
        return RequestPairDiff {
            index,
            category: if low_cache_hit {
                PairCategory::PrefixStableMiss
            } else {
                PairCategory::PureAppend
            },
            append_kind: Some(AppendKind::Strict),
            attribution: DiffAttribution::Unknown,
            divergence: None,
            extra_bytes,
        };
    }

    let structural = inspect_json_pair(prev_json, next_json);
    match structural {
        StructuralCheck::PrefixIntact(kind) => RequestPairDiff {
            index,
            category: if low_cache_hit {
                PairCategory::PrefixStableMiss
            } else {
                PairCategory::PureAppend
            },
            append_kind: Some(kind),
            attribution: DiffAttribution::Unknown,
            divergence: None,
            extra_bytes,
        },
        StructuralCheck::MidStreamRewrite { message_index } => {
            let offset = first_diverging_byte(prev_json, next_json);
            let divergence = Some(DivergenceDetail {
                offset,
                message_index,
                before_snippet: extract_snippet(prev_json, offset),
                after_snippet: extract_snippet(next_json, offset),
            });

            let attribution = match (prev_in_json, next_in_json) {
                (Some(pi), Some(ni)) => {
                    let in_strict = ni.len() >= pi.len() && ni.starts_with(pi);
                    let in_rewrote = if in_strict {
                        false
                    } else {
                        matches!(
                            inspect_json_pair(pi, ni),
                            StructuralCheck::MidStreamRewrite { .. }
                        )
                    };
                    if !in_rewrote {
                        DiffAttribution::Runtime
                    } else if incoming_matches_outgoing_divergence(pi, ni, prev_json, next_json) {
                        DiffAttribution::Host
                    } else {
                        DiffAttribution::Both
                    }
                }
                _ => DiffAttribution::Unknown,
            };

            RequestPairDiff {
                index,
                category: PairCategory::MidStreamRewrite,
                append_kind: None,
                attribution,
                divergence,
                extra_bytes,
            }
        }
    }
}

/// Scans a directory for sorted `*-REQ.json` request snapshots (and optional paired
/// `*-INCOMING.json` snapshots) and analyzes every adjacent pair.
pub fn analyze_cache_diff_dir(dir: &Path) -> Result<CacheDiffReport> {
    let mut req_files: Vec<(String, PathBuf)> = Vec::new();
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
            if name.ends_with("-REQ.json") {
                req_files.push((name.to_string(), path));
            }
        }
    }
    req_files.sort_by(|a, b| a.0.cmp(&b.0));

    let mut pairs = Vec::new();
    let mut pure_append = 0usize;
    let mut mid_stream_rewrite = 0usize;
    let mut prefix_stable_miss = 0usize;

    for idx in 0..req_files.len().saturating_sub(1) {
        let (prev_name, prev_path) = &req_files[idx];
        let (next_name, next_path) = &req_files[idx + 1];

        let prev_bytes = std::fs::read(prev_path)?;
        let next_bytes = std::fs::read(next_path)?;

        let prev_in_path = dir.join(prev_name.replace("-REQ.json", "-INCOMING.json"));
        let next_in_path = dir.join(next_name.replace("-REQ.json", "-INCOMING.json"));
        let (prev_in_opt, next_in_opt) = if prev_in_path.is_file() && next_in_path.is_file() {
            (
                Some(std::fs::read(&prev_in_path)?),
                Some(std::fs::read(&next_in_path)?),
            )
        } else {
            (None, None)
        };

        let pair = diff_request_pair(
            &prev_bytes,
            &next_bytes,
            prev_in_opt.as_deref(),
            next_in_opt.as_deref(),
            idx,
            false,
        );

        match pair.category {
            PairCategory::PureAppend => pure_append += 1,
            PairCategory::MidStreamRewrite => mid_stream_rewrite += 1,
            PairCategory::PrefixStableMiss => prefix_stable_miss += 1,
        }
        pairs.push(pair);
    }

    Ok(CacheDiffReport {
        dir: dir.display().to_string(),
        total_pairs: pairs.len(),
        pure_append,
        mid_stream_rewrite,
        prefix_stable_miss,
        pairs,
    })
}

enum StructuralCheck {
    PrefixIntact(AppendKind),
    MidStreamRewrite { message_index: Option<usize> },
}

fn inspect_json_pair(prev_json: &[u8], next_json: &[u8]) -> StructuralCheck {
    let (Ok(prev_val), Ok(next_val)) = (
        serde_json::from_slice::<Value>(prev_json),
        serde_json::from_slice::<Value>(next_json),
    ) else {
        return StructuralCheck::MidStreamRewrite {
            message_index: None,
        };
    };

    let (Some(prev_obj), Some(next_obj)) = (prev_val.as_object(), next_val.as_object()) else {
        return StructuralCheck::MidStreamRewrite {
            message_index: None,
        };
    };

    // Prefix-critical fields (`system`, `tools`) must remain identical.
    if prev_obj.get("system") != next_obj.get("system")
        || prev_obj.get("tools") != next_obj.get("tools")
    {
        return StructuralCheck::MidStreamRewrite {
            message_index: None,
        };
    }

    if let (Some(Value::Array(prev_msgs)), Some(Value::Array(next_msgs))) =
        (prev_obj.get("messages"), next_obj.get("messages"))
    {
        let common = prev_msgs.len().min(next_msgs.len());
        for i in 0..common {
            if prev_msgs[i] != next_msgs[i] {
                return StructuralCheck::MidStreamRewrite {
                    message_index: Some(i),
                };
            }
        }
        if next_msgs.len() < prev_msgs.len() {
            return StructuralCheck::MidStreamRewrite {
                message_index: Some(next_msgs.len()),
            };
        }

        // Messages prefix is intact; check whether only `messages` grew or tail fields changed.
        let non_msg_equal = prev_obj.len() == next_obj.len()
            && prev_obj
                .iter()
                .filter(|(k, _)| k.as_str() != "messages")
                .all(|(k, v)| next_obj.get(k) == Some(v));

        if non_msg_equal {
            return StructuralCheck::PrefixIntact(AppendKind::JsonTail);
        }
        return StructuralCheck::PrefixIntact(AppendKind::TailFields);
    }

    StructuralCheck::MidStreamRewrite {
        message_index: None,
    }
}

fn incoming_matches_outgoing_divergence(
    prev_in: &[u8],
    next_in: &[u8],
    prev_out: &[u8],
    next_out: &[u8],
) -> bool {
    let in_idx = match inspect_json_pair(prev_in, next_in) {
        StructuralCheck::MidStreamRewrite { message_index } => message_index,
        _ => return false,
    };
    let out_idx = match inspect_json_pair(prev_out, next_out) {
        StructuralCheck::MidStreamRewrite { message_index } => message_index,
        _ => return false,
    };
    if in_idx != out_idx {
        return false;
    }

    // Also verify whether outgoing introduced additional mutations outside the incoming rewrite.
    if let (
        Ok(Value::Object(pi)),
        Ok(Value::Object(ni)),
        Ok(Value::Object(po)),
        Ok(Value::Object(no)),
    ) = (
        serde_json::from_slice::<Value>(prev_in),
        serde_json::from_slice::<Value>(next_in),
        serde_json::from_slice::<Value>(prev_out),
        serde_json::from_slice::<Value>(next_out),
    ) {
        let in_sys_changed = pi.get("system") != ni.get("system");
        let out_sys_changed = po.get("system") != no.get("system");
        if out_sys_changed && !in_sys_changed {
            return false;
        }
    }

    true
}

fn first_diverging_byte(a: &[u8], b: &[u8]) -> usize {
    let common = a.len().min(b.len());
    for i in 0..common {
        if a[i] != b[i] {
            return i;
        }
    }
    common
}

fn extract_snippet(bytes: &[u8], offset: usize) -> String {
    if bytes.is_empty() {
        return String::new();
    }
    let start = offset.saturating_sub(24).min(bytes.len());
    let end = offset.saturating_add(56).min(bytes.len());
    String::from_utf8_lossy(&bytes[start..end]).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn classifies_strict_json_tail_tail_fields_and_prefix_stable_miss() {
        let prev = br#"{"system":"s","messages":[{"role":"user","content":"hi"}]}"#;
        let next_json_tail = br#"{"system":"s","messages":[{"role":"user","content":"hi"},{"role":"assistant","content":"ok"}]}"#;
        let next_tail_fields = br#"{"system":"s","messages":[{"role":"user","content":"hi"},{"role":"assistant","content":"ok"}],"max_tokens":512}"#;

        let strict_next = [prev.as_slice(), b" "].concat();
        let d_strict = diff_request_pair(prev, &strict_next, None, None, 0, false);
        assert_eq!(d_strict.category, PairCategory::PureAppend);
        assert_eq!(d_strict.append_kind, Some(AppendKind::Strict));
        assert_eq!(d_strict.extra_bytes, 1);

        let d_json_tail = diff_request_pair(prev, next_json_tail, None, None, 1, false);
        assert_eq!(d_json_tail.category, PairCategory::PureAppend);
        assert_eq!(d_json_tail.append_kind, Some(AppendKind::JsonTail));

        let d_tail_fields = diff_request_pair(prev, next_tail_fields, None, None, 2, false);
        assert_eq!(d_tail_fields.category, PairCategory::PureAppend);
        assert_eq!(d_tail_fields.append_kind, Some(AppendKind::TailFields));

        let d_miss = diff_request_pair(prev, next_json_tail, None, None, 3, true);
        assert_eq!(d_miss.category, PairCategory::PrefixStableMiss);
        assert_eq!(d_miss.append_kind, Some(AppendKind::JsonTail));
    }

    #[test]
    fn detects_mid_stream_rewrite_with_exact_message_index_and_attribution() {
        let prev_in = br#"{"system":"s","messages":[{"role":"user","content":"a"},{"role":"assistant","content":"b"}]}"#;
        let next_in_clean = br#"{"system":"s","messages":[{"role":"user","content":"a"},{"role":"assistant","content":"b"},{"role":"user","content":"c"}]}"#;
        let next_out_mutated = br#"{"system":"s","messages":[{"role":"user","content":"a"},{"role":"assistant","content":"B-MUTATED"},{"role":"user","content":"c"}]}"#;

        let d_runtime = diff_request_pair(
            prev_in,
            next_out_mutated,
            Some(prev_in),
            Some(next_in_clean),
            0,
            false,
        );
        assert_eq!(d_runtime.category, PairCategory::MidStreamRewrite);
        assert_eq!(d_runtime.attribution, DiffAttribution::Runtime);
        let div = d_runtime.divergence.expect("divergence detail");
        assert_eq!(div.message_index, Some(1));
        assert!(div.offset > 0);
        assert_eq!(prev_in[div.offset], b'b');
        assert_eq!(next_out_mutated[div.offset], b'B');

        // When incoming already rewrote message 1, attribution is Host.
        let d_host = diff_request_pair(
            prev_in,
            next_out_mutated,
            Some(prev_in),
            Some(next_out_mutated),
            1,
            false,
        );
        assert_eq!(d_host.category, PairCategory::MidStreamRewrite);
        assert_eq!(d_host.attribution, DiffAttribution::Host);
    }

    #[test]
    fn analyze_cache_diff_dir_scans_sorted_req_and_incoming_files() {
        let dir = tempdir().unwrap();
        let p1 = dir.path().join("001-REQ.json");
        let p2 = dir.path().join("002-REQ.json");
        let p3 = dir.path().join("003-REQ.json");

        std::fs::write(
            &p1,
            br#"{"system":"s","messages":[{"role":"user","content":"one"}]}"#,
        )
        .unwrap();
        std::fs::write(
            &p2,
            br#"{"system":"s","messages":[{"role":"user","content":"one"},{"role":"assistant","content":"two"}]}"#,
        )
        .unwrap();
        std::fs::write(
            &p3,
            br#"{"system":"s","messages":[{"role":"user","content":"ONE-EDITED"},{"role":"assistant","content":"two"}]}"#,
        )
        .unwrap();

        let report = analyze_cache_diff_dir(dir.path()).unwrap();
        assert_eq!(report.total_pairs, 2);
        assert_eq!(report.pure_append, 1);
        assert_eq!(report.mid_stream_rewrite, 1);
        assert_eq!(report.prefix_stable_miss, 0);
        assert_eq!(
            report.pairs[1].divergence.as_ref().unwrap().message_index,
            Some(0)
        );
    }
}
