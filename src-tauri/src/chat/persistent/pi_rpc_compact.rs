//! Native `/compact` turn routing and unit tests for [`PiRpcSession`].

use super::pi_rpc::PiRpcSession;
use crate::chat::session::TransportEvent;

impl PiRpcSession {
    /// Intercepts whole `/compact [instructions]` prompts and dispatches them over
    /// the native Pi RPC `compact` command instead of forwarding them as chat prose.
    pub(super) fn try_write_compact_turn(&mut self, prompt: &str) -> Result<bool, String> {
        let trimmed = prompt.trim();
        let Some(rest) = trimmed
            .strip_prefix("/compact")
            .filter(|tail| tail.is_empty() || tail.starts_with(char::is_whitespace))
        else {
            return Ok(false);
        };

        if self.is_streaming() {
            return Err("cannot compact while a pi RPC turn is still streaming".to_string());
        }
        let instructions = Some(rest.trim()).filter(|s| !s.is_empty());
        self.compact(instructions)?;
        let rpc = self.rpc_ref()?;
        rpc.push_event(TransportEvent::Notice("Context compacted.".to_string()));
        rpc.push_event(TransportEvent::TurnEnded);
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::super::jsonl_rpc::test_pipes::pipe_pair;
    use super::super::pi_rpc::PiRpcSession;
    use super::super::PersistentControls;
    use crate::chat::session::{SessionMode, SessionTransport, TransportEvent, TransportSpec};
    use serde_json::{json, Value};
    use std::io::{BufRead, BufReader, Write};
    use std::sync::mpsc;

    fn send_json(w: &mut impl Write, v: &Value) {
        let mut s = serde_json::to_string(v).unwrap();
        s.push('\n');
        w.write_all(s.as_bytes()).unwrap();
    }

    fn pi_spec() -> TransportSpec {
        TransportSpec {
            session_id: "thread-pi-compact:1".to_string(),
            driver: "pi".to_string(),
            working_directory: Some(".".to_string()),
            mode: SessionMode::Persistent,
            recipe_revision: None,
            resume_handle: None,
            extra_env: Vec::new(),
        }
    }

    #[test]
    fn write_turn_compact_routes_to_native_rpc_and_completes_cleanly() {
        let (client_stdin, server_rx) = pipe_pair();
        let (mut server_stdout, client_stdout) = pipe_pair();
        let (sent_tx, sent_rx) = mpsc::channel::<Value>();

        let server_thread = std::thread::spawn(move || {
            let mut reader = BufReader::new(server_rx);
            let mut line = String::new();
            loop {
                line.clear();
                if reader.read_line(&mut line).unwrap_or(0) == 0 {
                    break;
                }
                let Ok(req) = serde_json::from_str::<Value>(line.trim()) else {
                    continue;
                };
                let _ = sent_tx.send(req.clone());
                if req["type"] == "compact" {
                    send_json(
                        &mut server_stdout,
                        &json!({
                            "type": "response",
                            "id": req["id"],
                            "command": "compact",
                            "success": true
                        }),
                    );
                } else if req["type"] == "get_state" {
                    send_json(
                        &mut server_stdout,
                        &json!({
                            "type": "response",
                            "id": req["id"],
                            "command": "get_state",
                            "success": true,
                            "data": { "isStreaming": false }
                        }),
                    );
                }
            }
        });

        let mut session = PiRpcSession::new(PersistentControls::default()).with_no_session(true);
        session
            .spawn_with_pipes(
                &pi_spec(),
                Box::new(client_stdin),
                Box::new(client_stdout),
                None,
            )
            .unwrap();

        session.write_turn("/compact keep architecture notes").unwrap();
        let drained = session.drain();
        assert!(drained
            .iter()
            .any(|ev| matches!(ev, TransportEvent::Notice(m) if m.contains("compacted"))));
        assert!(drained.iter().any(|ev| matches!(ev, TransportEvent::TurnEnded)));

        session.stop().unwrap();
        server_thread.join().unwrap();

        let recorded: Vec<Value> = sent_rx.try_iter().collect();
        let compact_req = recorded.iter().find(|v| v["type"] == "compact").unwrap();
        assert_eq!(compact_req["customInstructions"], "keep architecture notes");
    }
}
