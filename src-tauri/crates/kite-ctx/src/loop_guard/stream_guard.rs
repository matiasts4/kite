//! Single-turn stream runaway guards for repeated codepoints and tool-XML floods.

use serde::{Deserialize, Serialize};

/// Default consecutive identical Unicode scalar value threshold.
pub const DEFAULT_TEXT_RUN_THRESHOLD: usize = 200;

/// Default tool-XML template fragment count threshold.
pub const DEFAULT_TOOL_XML_THRESHOLD: usize = 300;

/// Maximum average non-fragment byte gap to classify a fragment burst as a flood.
pub const TOOL_XML_GAP_AVG_MAX_BYTES: usize = 64;

const MAX_CARRY_BYTES: usize = 256;

const TOOL_XML_TAG_NAMES: &[&str] = &[
    "function_calls",
    "function_call",
    "tool_calls",
    "tool_call",
    "parameter",
    "invoke",
    "arg_key",
    "arg_value",
];

/// Reason a single-turn stream was flagged as runaway.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum RunawayReason {
    TextCodepointRun,
    ToolXmlFlood,
}

/// Evaluation snapshot returned after feeding a delta or raw chunk.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunawayVerdict {
    pub tripped: bool,
    pub reason: Option<RunawayReason>,
    pub max_text_run: usize,
    pub repeat_char: Option<char>,
    pub tool_xml_fragments: usize,
    pub avg_gap_bytes: usize,
}

enum FragmentMatch {
    Matched(usize),
    Incomplete,
    NoMatch,
}

/// Tracks a single assistant turn's stream for degenerate repetition loops.
#[derive(Debug, Clone)]
pub struct StreamRunawayGuard {
    text_run_threshold: usize,
    tool_xml_threshold: usize,
    last_char: Option<char>,
    current_run: usize,
    max_text_run: usize,
    max_run_char: Option<char>,
    carry: String,
    tool_xml_fragments: usize,
    gap_bytes: usize,
    tripped_reason: Option<RunawayReason>,
}

impl Default for StreamRunawayGuard {
    fn default() -> Self {
        Self::new(DEFAULT_TEXT_RUN_THRESHOLD, DEFAULT_TOOL_XML_THRESHOLD)
    }
}

impl StreamRunawayGuard {
    /// Creates a new guard with the given thresholds (`0` disables that lane).
    pub fn new(text_run_threshold: usize, tool_xml_threshold: usize) -> Self {
        Self {
            text_run_threshold,
            tool_xml_threshold,
            last_char: None,
            current_run: 0,
            max_text_run: 0,
            max_run_char: None,
            carry: String::new(),
            tool_xml_fragments: 0,
            gap_bytes: 0,
            tripped_reason: None,
        }
    }

    /// Feeds an assistant prose or reasoning text delta across chunk boundaries.
    ///
    /// Callers must never feed tool-call arguments into this lane.
    pub fn feed_text_delta(&mut self, delta: &str) -> RunawayVerdict {
        for ch in delta.chars() {
            if self.last_char == Some(ch) {
                self.current_run += 1;
            } else {
                self.last_char = Some(ch);
                self.current_run = 1;
            }
            if self.current_run > self.max_text_run {
                self.max_text_run = self.current_run;
                self.max_run_char = Some(ch);
            }
            if self.text_run_threshold > 0
                && self.current_run >= self.text_run_threshold
                && self.tripped_reason.is_none()
            {
                self.tripped_reason = Some(RunawayReason::TextCodepointRun);
            }
        }
        self.verdict()
    }

    /// Feeds raw streamed text to detect dense tool-XML template floods across chunk boundaries.
    pub fn feed_raw_chunk(&mut self, chunk: &str) -> RunawayVerdict {
        if chunk.is_empty() {
            return self.verdict();
        }

        let mut buf = if self.carry.is_empty() {
            chunk.to_string()
        } else {
            let mut combined = String::with_capacity(self.carry.len() + chunk.len());
            combined.push_str(&self.carry);
            combined.push_str(chunk);
            self.carry.clear();
            combined
        };

        let mut pos = 0;
        while pos < buf.len() {
            let Some(rel_lt) = buf[pos..].find('<') else {
                self.gap_bytes += buf.len() - pos;
                pos = buf.len();
                break;
            };
            let lt_idx = pos + rel_lt;
            self.gap_bytes += lt_idx - pos;

            match match_tool_xml_fragment(&buf[lt_idx..]) {
                FragmentMatch::Matched(len) => {
                    self.tool_xml_fragments += 1;
                    pos = lt_idx + len;
                }
                FragmentMatch::Incomplete => {
                    self.store_carry(&buf[lt_idx..]);
                    pos = buf.len();
                    break;
                }
                FragmentMatch::NoMatch => {
                    self.gap_bytes += 1;
                    pos = lt_idx + 1;
                }
            }
        }
        let _ = pos;
        buf.clear();

        if self.tool_xml_threshold > 0
            && self.tool_xml_fragments >= self.tool_xml_threshold
            && self.avg_gap_bytes() <= TOOL_XML_GAP_AVG_MAX_BYTES
            && self.tripped_reason.is_none()
        {
            self.tripped_reason = Some(RunawayReason::ToolXmlFlood);
        }

        self.verdict()
    }

    fn store_carry(&mut self, tail: &str) {
        if tail.len() <= MAX_CARRY_BYTES {
            self.carry.push_str(tail);
            return;
        }
        let drop_target = tail.len() - MAX_CARRY_BYTES;
        let mut split_at = drop_target;
        while split_at < tail.len() && !tail.is_char_boundary(split_at) {
            split_at += 1;
        }
        self.gap_bytes += split_at;
        self.carry.push_str(&tail[split_at..]);
    }

    fn avg_gap_bytes(&self) -> usize {
        if self.tool_xml_fragments == 0 {
            0
        } else {
            self.gap_bytes / self.tool_xml_fragments
        }
    }

    fn verdict(&self) -> RunawayVerdict {
        RunawayVerdict {
            tripped: self.tripped_reason.is_some(),
            reason: self.tripped_reason,
            max_text_run: self.max_text_run,
            repeat_char: self.max_run_char,
            tool_xml_fragments: self.tool_xml_fragments,
            avg_gap_bytes: self.avg_gap_bytes(),
        }
    }
}

fn match_tool_xml_fragment(slice: &str) -> FragmentMatch {
    let bytes = slice.as_bytes();
    if bytes.is_empty() || bytes[0] != b'<' {
        return FragmentMatch::NoMatch;
    }

    let mut idx = 1;
    if idx == bytes.len() {
        return FragmentMatch::Incomplete;
    }
    if bytes[idx] == b'/' {
        idx += 1;
        if idx == bytes.len() {
            return FragmentMatch::Incomplete;
        }
    }

    let rest = &slice[idx..];
    let rest_lower = rest.to_ascii_lowercase();

    let mut saw_prefix = false;
    for &tag in TOOL_XML_TAG_NAMES {
        if rest_lower.starts_with(tag) {
            let after_idx = idx + tag.len();
            if after_idx == bytes.len() {
                return FragmentMatch::Incomplete;
            }
            let next = bytes[after_idx];
            if matches!(next, b'>' | b'/' | b' ' | b'\t' | b'\r' | b'\n') {
                let total_len = if next == b'>' { after_idx + 1 } else { after_idx };
                return FragmentMatch::Matched(total_len);
            }
        } else if tag.starts_with(rest_lower.as_str()) {
            saw_prefix = true;
        }
    }

    if saw_prefix {
        FragmentMatch::Incomplete
    } else {
        FragmentMatch::NoMatch
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_codepoint_run_trips_across_chunk_boundaries() {
        let mut guard = StreamRunawayGuard::new(200, 300);

        let v1 = guard.feed_text_delta(&"a".repeat(120));
        assert!(!v1.tripped);
        assert_eq!(v1.max_text_run, 120);

        let v2 = guard.feed_text_delta(&"a".repeat(80));
        assert!(v2.tripped);
        assert_eq!(v2.reason, Some(RunawayReason::TextCodepointRun));
        assert_eq!(v2.max_text_run, 200);
        assert_eq!(v2.repeat_char, Some('a'));
    }

    #[test]
    fn text_run_threshold_zero_disables_lane() {
        let mut guard = StreamRunawayGuard::new(0, 300);
        let verdict = guard.feed_text_delta(&"x".repeat(500));
        assert!(!verdict.tripped);
        assert_eq!(verdict.reason, None);
    }

    #[test]
    fn tool_xml_flood_trips_across_split_chunks() {
        let mut guard = StreamRunawayGuard::new(200, 300);
        // Feed 150 pairs of <invoke><parameter name="k">1</parameter></invoke>
        // (4 fragments each = 600 fragments) split mid-tag across chunks.
        let payload = "<invoke><parameter name=\"k\">1</parameter></invoke>".repeat(100);
        let mut last = guard.verdict();
        for chunk in payload.as_bytes().chunks(7) {
            let s = std::str::from_utf8(chunk).expect("ascii");
            last = guard.feed_raw_chunk(s);
        }
        assert!(last.tripped);
        assert_eq!(last.reason, Some(RunawayReason::ToolXmlFlood));
        assert!(last.tool_xml_fragments >= 300);
        assert!(last.avg_gap_bytes <= TOOL_XML_GAP_AVG_MAX_BYTES);
    }

    #[test]
    fn spaced_prose_documentation_does_not_trip_tool_xml_flood() {
        let mut guard = StreamRunawayGuard::new(200, 300);
        let prose_pad = "This documentation explains how structured XML tool blocks appear in archived transcripts with plenty of surrounding explanation. ";
        let sample = format!("{prose_pad}<invoke name=\"read\">path</invoke>");
        let mut last = guard.verdict();
        for _ in 0..200 {
            last = guard.feed_raw_chunk(&sample);
        }
        assert!(!last.tripped);
        assert_eq!(last.reason, None);
        assert_eq!(last.tool_xml_fragments, 400);
        assert!(last.avg_gap_bytes > TOOL_XML_GAP_AVG_MAX_BYTES);
    }
}
