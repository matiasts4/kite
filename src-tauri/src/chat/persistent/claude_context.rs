//! Turn-settle `get_context_usage` control query helpers for [`ClaudeStreamSession`].

use std::sync::atomic::Ordering;
use std::time::Duration;

use serde_json::{json, Value};

use super::claude_stream::ClaudeStreamSession;
use crate::chat::session::TransportEvent;

const CONTEXT_USAGE_SETTLE_TIMEOUT: Duration = Duration::from_millis(800);

impl ClaudeStreamSession {
    /// Queries the live session's active context usage via `get_context_usage`.
    pub fn get_context_usage(&mut self) -> Result<Value, String> {
        let response = self.send_control_request(
            json!({ "subtype": "get_context_usage" }),
            self.control_timeout,
        )?;
        Ok(response.payload.unwrap_or(Value::Null))
    }

    /// Queries exact category-level context usage before yielding `TurnEnded` on live sessions.
    pub(super) fn maybe_attach_turn_end_context_usage(&mut self, events: &mut Vec<TransportEvent>) {
        if !self.auto_query_context_usage
            || self.stopping
            || self.eof.load(Ordering::SeqCst)
            || self.stdin.is_none()
        {
            return;
        }
        let Some(turn_end_idx) = events
            .iter()
            .position(|ev| matches!(ev, TransportEvent::TurnEnded))
        else {
            return;
        };
        if let Ok(resp) = self.send_control_request(
            json!({ "subtype": "get_context_usage" }),
            CONTEXT_USAGE_SETTLE_TIMEOUT,
        ) {
            if let Some(payload) = resp.payload.filter(|v| v.is_object()) {
                events.insert(turn_end_idx, TransportEvent::Activity(payload.to_string()));
            }
        }
    }
}
