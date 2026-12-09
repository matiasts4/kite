use crate::voice_audio::resampler::encode_pcm16_wav;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tauri::Emitter;
use tokio::sync::broadcast;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::header::{HeaderValue, AUTHORIZATION};
use tokio_tungstenite::tungstenite::Message;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SttTranscriptEvent {
    pub kind: String, // "partial" | "final"
    pub text: String,
    pub backend: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SttWsFrame {
    Transcript { text: String, is_final: bool },
    Done { text: Option<String> },
    Error(String),
    Ignore,
}

pub fn is_xai_streaming_stt_base_url(base_url: &str) -> bool {
    let lower = base_url.trim().to_ascii_lowercase();
    if lower.is_empty() || lower.contains("api.x.ai") {
        return true;
    }
    !lower.contains("openai.com") && !lower.contains("groq.com")
}

fn normalize_stt_language(language: &str) -> String {
    let short = language
        .trim()
        .split(['-', '_'])
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if short.is_empty() {
        "es".to_string()
    } else {
        short
    }
}

pub fn build_stt_ws_url(base_url: &str, language: &str, sample_rate: u32) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    let ws_base = if trimmed.is_empty() {
        "wss://api.x.ai/v1".to_string()
    } else if let Some(rest) = trimmed.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        format!("ws://{rest}")
    } else if trimmed.starts_with("wss://") || trimmed.starts_with("ws://") {
        trimmed.to_string()
    } else {
        format!("wss://{trimmed}")
    };
    let endpoint = if ws_base.ends_with("/stt") {
        ws_base
    } else if ws_base.ends_with("/v1") {
        format!("{ws_base}/stt")
    } else {
        format!("{ws_base}/v1/stt")
    };
    let short_lang = normalize_stt_language(language);
    if short_lang == "auto" {
        format!(
            "{endpoint}?sample_rate={sample_rate}&encoding=pcm&interim_results=true&endpointing=400"
        )
    } else {
        format!(
            "{endpoint}?sample_rate={sample_rate}&encoding=pcm&interim_results=true&language={short_lang}&endpointing=400"
        )
    }
}

pub fn build_stt_http_url(base_url: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    let http_base = if let Some(rest) = trimmed.strip_prefix("wss://") {
        format!("https://{rest}")
    } else if let Some(rest) = trimmed.strip_prefix("ws://") {
        format!("http://{rest}")
    } else {
        trimmed.to_string()
    };
    if http_base.ends_with("/audio/transcriptions") {
        http_base
    } else if http_base.ends_with("/v1") {
        format!("{http_base}/audio/transcriptions")
    } else {
        format!("{http_base}/v1/audio/transcriptions")
    }
}

const OVERLAP_EDGE_PUNCT: &[char] = &[
    '.', ',', ';', ':', '!', '?', '¡', '¿', '"', '\'', '“', '”', '‘', '’', '(', ')', '[', ']',
    '…', '-', '—', '–',
];

fn normalize_overlap_word(word: &str) -> String {
    word.trim_matches(|ch: char| ch.is_whitespace() || OVERLAP_EDGE_PUNCT.contains(&ch))
        .to_lowercase()
}

fn is_closing_punct_char(ch: char) -> bool {
    matches!(ch, ',' | '.' | ';' | ':' | '!' | '?' | '…' | ')' | ']')
}

fn normalize_punctuation_spacing(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut pending_space = false;
    for ch in text.trim().chars() {
        if ch.is_whitespace() {
            if !out.is_empty() {
                pending_space = true;
            }
            continue;
        }
        if pending_space {
            if !is_closing_punct_char(ch) {
                out.push(' ');
            }
            pending_space = false;
        }
        out.push(ch);
    }
    out
}

fn extract_content_words(words: &[&str]) -> Vec<(String, usize)> {
    words
        .iter()
        .enumerate()
        .filter_map(|(idx, word)| {
            let norm = normalize_overlap_word(word);
            if norm.is_empty() {
                None
            } else {
                Some((norm, idx))
            }
        })
        .collect()
}

fn content_slices_equal(a: &[(String, usize)], b: &[(String, usize)]) -> bool {
    a.len() == b.len() && a.iter().zip(b.iter()).all(|((lhs, _), (rhs, _))| lhs == rhs)
}

fn is_revised_full_utterance(
    head_content: &[(String, usize)],
    tail_content: &[(String, usize)],
) -> bool {
    if head_content.len() < 6 || tail_content.len() < (head_content.len() * 4) / 5 {
        return false;
    }
    let opening_match = head_content[0].0 == tail_content[0].0
        && head_content[1].0 == tail_content[1].0
        && head_content[2].0 == tail_content[2].0;
    if !opening_match {
        return false;
    }
    let mut tail_counts = std::collections::HashMap::<&str, usize>::new();
    for (word, _) in tail_content {
        *tail_counts.entry(word.as_str()).or_insert(0) += 1;
    }
    let mut matched = 0usize;
    for (word, _) in head_content {
        if let Some(count) = tail_counts.get_mut(word.as_str()) {
            if *count > 0 {
                *count -= 1;
                matched += 1;
            }
        }
    }
    matched * 5 >= head_content.len() * 4
}

const MAX_OVERLAP_WORDS: usize = 64;
const MAX_OVERLAP_CHARS: usize = 256;

fn first_content_word(text: &str) -> Option<String> {
    for word in text.split_whitespace() {
        let norm = normalize_overlap_word(word);
        if !norm.is_empty() {
            return Some(norm);
        }
    }
    None
}

/// Joins committed speech text with a new partial/final segment on word boundaries.
/// Bounds suffix/prefix scanning to a constant-size window so multi-minute transcripts
/// stay O(1) per interim update instead of degrading quadratically.
pub fn join_speech_partial(stable: &str, interim: &str) -> String {
    let head_owned = normalize_punctuation_spacing(stable);
    let tail_owned = normalize_punctuation_spacing(interim);
    let head = head_owned.as_str();
    let tail = tail_owned.as_str();
    if head.is_empty() {
        return tail.to_string();
    }
    if tail.is_empty() {
        return head.to_string();
    }
    if tail.starts_with(head) {
        return tail.to_string();
    }
    if head.ends_with(tail) {
        return head.to_string();
    }

    let head_words: Vec<&str> = head.split_whitespace().collect();
    let tail_words: Vec<&str> = tail.split_whitespace().collect();
    let tail_content = extract_content_words(&tail_words);
    if tail_content.is_empty() {
        return head.to_string();
    }

    let same_opening = first_content_word(head)
        .as_deref()
        .is_some_and(|first| first == tail_content[0].0.as_str());

    if same_opening {
        let head_content = extract_content_words(&head_words);

        if !head_content.is_empty()
            && tail_content.len() >= head_content.len()
            && content_slices_equal(&head_content, &tail_content[..head_content.len()])
        {
            if tail_content.len() == head_content.len() {
                return head.to_string();
            }
            let next_idx = tail_content[head_content.len() - 1].1 + 1;
            let suffix = tail_words[next_idx..].join(" ");
            return if suffix.trim().is_empty() {
                head.to_string()
            } else {
                format!("{head} {}", suffix.trim())
            };
        }

        if head_content.len() > tail_content.len()
            && content_slices_equal(&head_content[..tail_content.len()], &tail_content)
        {
            return head.to_string();
        }

        if is_revised_full_utterance(&head_content, &tail_content) {
            return tail.to_string();
        }
    }

    // Only scan a bounded trailing window of `head_words` for suffix/prefix overlap.
    let window_word_cap = tail_words.len().saturating_add(16).min(MAX_OVERLAP_WORDS);
    let head_window_start = head_words.len().saturating_sub(window_word_cap);
    let head_tail_content = extract_content_words(&head_words[head_window_start..]);

    let max_words = head_tail_content
        .len()
        .min(tail_content.len())
        .min(MAX_OVERLAP_WORDS);
    for size in (1..=max_words).rev() {
        let head_slice = &head_tail_content[head_tail_content.len() - size..];
        let tail_slice = &tail_content[..size];
        if content_slices_equal(head_slice, tail_slice) {
            if tail_content.len() == size {
                return head.to_string();
            }
            let next_idx = tail_content[size - 1].1 + 1;
            let suffix = tail_words[next_idx..].join(" ");
            return if suffix.trim().is_empty() {
                head.to_string()
            } else {
                format!("{head} {}", suffix.trim())
            };
        }
    }

    // Bounded char-level word-boundary fallback (<= MAX_OVERLAP_CHARS).
    let head_chars: Vec<char> = head.chars().rev().take(MAX_OVERLAP_CHARS + 1).collect();
    let head_tail: Vec<char> = head_chars.into_iter().rev().collect();
    let tail_chars: Vec<char> = tail.chars().take(MAX_OVERLAP_CHARS + 1).collect();
    let max = head_tail.len().min(tail_chars.len()).min(MAX_OVERLAP_CHARS);
    for size in (1..=max).rev() {
        if head_tail[head_tail.len() - size..] != tail_chars[..size] {
            continue;
        }
        let before_ok = (size == head_tail.len() && head_tail.len() <= MAX_OVERLAP_CHARS)
            || (head_tail.len() > size && head_tail[head_tail.len() - size - 1].is_whitespace());
        let after_ok = (size == tail_chars.len() && tail_chars.len() <= MAX_OVERLAP_CHARS)
            || (tail_chars.len() > size && tail_chars[size].is_whitespace());
        if !before_ok || !after_ok {
            continue;
        }
        let byte_cut = tail
            .char_indices()
            .nth(size)
            .map(|(idx, _)| idx)
            .unwrap_or(tail.len());
        let mut merged = String::with_capacity(head.len() + tail.len().saturating_sub(byte_cut));
        merged.push_str(head);
        merged.push_str(&tail[byte_cut..]);
        return merged.split_whitespace().collect::<Vec<_>>().join(" ");
    }

    format!("{head} {tail}")
}

fn non_empty_trimmed_str(val: Option<&Value>) -> Option<String> {
    val.and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

pub fn parse_stt_ws_frame(raw: &str) -> SttWsFrame {
    let Ok(parsed) = serde_json::from_str::<Value>(raw) else {
        return SttWsFrame::Ignore;
    };
    if !parsed.is_object() {
        return SttWsFrame::Ignore;
    }

    let msg_type = parsed
        .get("type")
        .and_then(|v| v.as_str())
        .unwrap_or_default();

    let text_chunk = non_empty_trimmed_str(parsed.get("transcript"))
        .or_else(|| non_empty_trimmed_str(parsed.get("text")))
        .or_else(|| non_empty_trimmed_str(parsed.get("delta")))
        .or_else(|| non_empty_trimmed_str(parsed.pointer("/data/transcript")))
        .or_else(|| non_empty_trimmed_str(parsed.pointer("/channel/alternatives/0/transcript")));

    if msg_type == "Error" || msg_type == "error" {
        let err_msg = non_empty_trimmed_str(parsed.pointer("/error/message"))
            .or_else(|| non_empty_trimmed_str(parsed.get("message")))
            .unwrap_or_else(|| "Streaming STT error".to_string());
        return SttWsFrame::Error(err_msg);
    }

    if matches!(
        msg_type,
        "Done" | "done" | "transcript.done" | "session.done"
    ) {
        return SttWsFrame::Done { text: text_chunk };
    }

    if let Some(text) = text_chunk {
        let has_explicit_final_flag = parsed.get("is_final").is_some()
            || parsed.get("speech_final").is_some()
            || parsed.get("final").is_some();
        let is_final = parsed.get("is_final").and_then(|v| v.as_bool()) == Some(true)
            || parsed.get("speech_final").and_then(|v| v.as_bool()) == Some(true)
            || parsed.get("final").and_then(|v| v.as_bool()) == Some(true)
            || msg_type == "transcript.final"
            || (msg_type == "transcript" && !has_explicit_final_flag);
        return SttWsFrame::Transcript { text, is_final };
    }

    SttWsFrame::Ignore
}

pub fn parse_stt_ws_message(raw: &str) -> Option<SttTranscriptEvent> {
    match parse_stt_ws_frame(raw) {
        SttWsFrame::Transcript { text, is_final } => Some(SttTranscriptEvent {
            kind: if is_final {
                "final".to_string()
            } else {
                "partial".to_string()
            },
            text,
            backend: "rust-ws".to_string(),
        }),
        SttWsFrame::Done { text: Some(text) } => Some(SttTranscriptEvent {
            kind: "final".to_string(),
            text,
            backend: "rust-ws".to_string(),
        }),
        _ => None,
    }
}

fn pcm16_to_le_bytes(pcm: &[i16]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(pcm.len() * 2);
    for &s in pcm {
        bytes.extend_from_slice(&s.to_le_bytes());
    }
    bytes
}

static CURRENT_STT_GENERATION: AtomicU64 = AtomicU64::new(0);

pub fn next_stt_generation() -> u64 {
    CURRENT_STT_GENERATION.fetch_add(1, Ordering::SeqCst) + 1
}

pub fn advance_stt_generation() -> u64 {
    next_stt_generation()
}

pub fn current_stt_generation() -> u64 {
    CURRENT_STT_GENERATION.load(Ordering::SeqCst)
}

fn generation_is_active(generation: Option<u64>) -> bool {
    match generation {
        Some(expected) => current_stt_generation() == expected,
        None => true,
    }
}

fn emit_stt_event(event_name: &str, kind: &str, text: &str, generation: Option<u64>) {
    if !generation_is_active(generation) {
        return;
    }
    if let Some(handle) = crate::get_app_handle() {
        let ev = SttTranscriptEvent {
            kind: kind.to_string(),
            text: text.to_string(),
            backend: "rust-ws".to_string(),
        };
        let _ = handle.emit(event_name, &ev);
    }
}

pub async fn stream_pcm_to_stt_ws(
    api_key: &str,
    base_url: &str,
    language: &str,
    sample_rate: u32,
    rx: broadcast::Receiver<Vec<i16>>,
    stop_signal: tokio::sync::watch::Receiver<bool>,
) -> Result<String, String> {
    stream_pcm_to_stt_ws_with_preroll(
        api_key,
        base_url,
        language,
        sample_rate,
        Vec::new(),
        rx,
        stop_signal,
    )
    .await
}

async fn drain_buffered_pcm<S>(
    rx: &mut broadcast::Receiver<Vec<i16>>,
    write: &mut S,
) -> Result<(), String>
where
    S: futures_util::Sink<Message> + Unpin,
{
    loop {
        match rx.try_recv() {
            Ok(pcm) if !pcm.is_empty() => {
                let bytes = pcm16_to_le_bytes(&pcm);
                if write.send(Message::Binary(bytes)).await.is_err() {
                    return Err("STT WebSocket send interrupted".to_string());
                }
            }
            Ok(_) | Err(broadcast::error::TryRecvError::Lagged(_)) => continue,
            Err(broadcast::error::TryRecvError::Empty | broadcast::error::TryRecvError::Closed) => {
                return Ok(());
            }
        }
    }
}

pub async fn stream_pcm_to_stt_ws_with_preroll(
    api_key: &str,
    base_url: &str,
    language: &str,
    sample_rate: u32,
    initial_pcm: Vec<i16>,
    rx: broadcast::Receiver<Vec<i16>>,
    stop_signal: tokio::sync::watch::Receiver<bool>,
) -> Result<String, String> {
    stream_pcm_to_stt_ws_with_preroll_gen(
        api_key,
        base_url,
        language,
        sample_rate,
        initial_pcm,
        rx,
        stop_signal,
        None,
    )
    .await
}

pub async fn stream_pcm_to_stt_ws_with_preroll_gen(
    api_key: &str,
    base_url: &str,
    language: &str,
    sample_rate: u32,
    initial_pcm: Vec<i16>,
    mut rx: broadcast::Receiver<Vec<i16>>,
    stop_signal: tokio::sync::watch::Receiver<bool>,
    generation: Option<u64>,
) -> Result<String, String> {
    let ws_url = build_stt_ws_url(base_url, language, sample_rate);
    let mut request = ws_url
        .into_client_request()
        .map_err(|e| format!("Invalid STT WebSocket URL: {e}"))?;
    let auth_val = HeaderValue::from_str(&format!("Bearer {}", api_key.trim()))
        .map_err(|e| format!("Invalid STT credential header: {e}"))?;
    request.headers_mut().insert(AUTHORIZATION, auth_val);

    let (ws_stream, _) = tokio::time::timeout(
        Duration::from_secs(4),
        tokio_tungstenite::connect_async(request),
    )
    .await
    .map_err(|_| "STT WebSocket connect timeout".to_string())?
    .map_err(|e| format!("STT WebSocket handshake failed: {e}"))?;

    if !generation_is_active(generation) {
        let (mut write, _) = ws_stream.split();
        let _ = write.close().await;
        return Ok(String::new());
    }

    let (mut write, mut read) = ws_stream.split();
    if !initial_pcm.is_empty() {
        for chunk in initial_pcm.chunks(3200) {
            let bytes = pcm16_to_le_bytes(chunk);
            if write.send(Message::Binary(bytes)).await.is_err() {
                return Err("STT WebSocket pre-roll send interrupted".to_string());
            }
        }
    }

    let mut final_transcript = String::new();
    let mut interim_transcript = String::new();
    let mut stop_rx = stop_signal.clone();
    let mut flushing = false;
    let flush_sleep = tokio::time::sleep(Duration::from_secs(3600));
    tokio::pin!(flush_sleep);

    if *stop_rx.borrow_and_update() {
        drain_buffered_pcm(&mut rx, &mut write).await?;
        flushing = true;
        let _ = write.send(Message::Text(r#"{"type":"audio.done"}"#.to_string())).await;
        flush_sleep
            .as_mut()
            .reset(tokio::time::Instant::now() + Duration::from_millis(1200));
    }

    loop {
        tokio::select! {
            _ = stop_rx.changed(), if !flushing => {
                if *stop_rx.borrow() {
                    drain_buffered_pcm(&mut rx, &mut write).await?;
                    flushing = true;
                    let _ = write.send(Message::Text(r#"{"type":"audio.done"}"#.to_string())).await;
                    flush_sleep.as_mut().reset(tokio::time::Instant::now() + Duration::from_millis(1200));
                }
            }
            _ = &mut flush_sleep, if flushing => {
                let _ = write.close().await;
                break;
            }
            frame = rx.recv(), if !flushing => {
                match frame {
                    Ok(pcm) => {
                        if !pcm.is_empty() {
                            let bytes = pcm16_to_le_bytes(&pcm);
                            if write.send(Message::Binary(bytes)).await.is_err() {
                                return Err("STT WebSocket send interrupted".to_string());
                            }
                        }
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                }
            }
            incoming = read.next() => {
                match incoming {
                    Some(Ok(Message::Text(txt))) => {
                        match parse_stt_ws_frame(&txt) {
                            SttWsFrame::Error(err_msg) => {
                                let _ = write.close().await;
                                return Err(err_msg);
                            }
                            SttWsFrame::Done { text } => {
                                if let Some(t) = text {
                                    final_transcript = join_speech_partial(&final_transcript, &t);
                                } else if !interim_transcript.is_empty() {
                                    final_transcript = join_speech_partial(&final_transcript, &interim_transcript);
                                }
                                interim_transcript.clear();
                                if !final_transcript.is_empty() {
                                    emit_stt_event("voice:stt-final", "final", &final_transcript, generation);
                                }
                                let _ = write.close().await;
                                break;
                            }
                            SttWsFrame::Transcript { text, is_final: true } => {
                                final_transcript = join_speech_partial(&final_transcript, &text);
                                interim_transcript.clear();
                                emit_stt_event("voice:stt-final", "final", &final_transcript, generation);
                                if flushing {
                                    flush_sleep.as_mut().reset(tokio::time::Instant::now() + Duration::from_millis(250));
                                }
                            }
                            SttWsFrame::Transcript { text, is_final: false } => {
                                interim_transcript = text;
                                let combined = join_speech_partial(&final_transcript, &interim_transcript);
                                emit_stt_event("voice:stt-partial", "partial", &combined, generation);
                            }
                            SttWsFrame::Ignore => {}
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Err(err)) => return Err(format!("STT WebSocket read failed: {err}")),
                    _ => {}
                }
            }
        }
    }

    Ok(join_speech_partial(&final_transcript, &interim_transcript))
}

/// Splits long mono PCM16 audio into pause-aware overlapping segments so multi-minute
/// recordings never exceed provider duration/size limits or accumulate tail latency.
pub fn split_pcm16_segments(
    samples: &[i16],
    sample_rate: u32,
    segment_secs: u32,
    overlap_secs: u32,
) -> Vec<Vec<i16>> {
    if samples.is_empty() {
        return Vec::new();
    }
    let safe_rate = sample_rate.max(8000) as usize;
    let seg_len = safe_rate.saturating_mul(segment_secs.max(10) as usize);
    let overlap_len = safe_rate
        .saturating_mul(overlap_secs as usize)
        .min(seg_len / 4);
    let min_tail_len = safe_rate.saturating_mul(5);

    if samples.len() <= seg_len.saturating_add(min_tail_len) {
        return vec![samples.to_vec()];
    }

    let search_radius = safe_rate.saturating_mul(2).min(seg_len / 4);
    let frame_len = (safe_rate / 20).max(160); // 50 ms RMS window
    let step = (safe_rate / 50).max(80); // 20 ms scan stride

    let mut out = Vec::new();
    let mut start = 0usize;

    while start < samples.len() {
        let nominal_cut = start.saturating_add(seg_len);
        if nominal_cut.saturating_add(min_tail_len) >= samples.len() {
            out.push(samples[start..].to_vec());
            break;
        }

        let lo = nominal_cut
            .saturating_sub(search_radius)
            .max(start.saturating_add(overlap_len).saturating_add(safe_rate));
        let hi = nominal_cut
            .saturating_add(search_radius)
            .min(samples.len().saturating_sub(min_tail_len));

        let mut best_cut = nominal_cut;
        if hi > lo.saturating_add(frame_len) {
            let mut best_energy = u64::MAX;
            let mut best_dist = usize::MAX;
            let mut pos = lo;
            while pos.saturating_add(frame_len) <= hi {
                let mut energy = 0u64;
                for &s in &samples[pos..pos + frame_len] {
                    let v = s as i64;
                    energy = energy.saturating_add((v * v) as u64);
                }
                let center = pos + frame_len / 2;
                let dist = center.abs_diff(nominal_cut);
                if energy < best_energy || (energy == best_energy && dist < best_dist) {
                    best_energy = energy;
                    best_dist = dist;
                    best_cut = center;
                }
                pos = pos.saturating_add(step);
            }
        }

        let cut = best_cut.clamp(start + 1, samples.len());
        out.push(samples[start..cut].to_vec());
        let next_start = cut.saturating_sub(overlap_len);
        start = if next_start > start { next_start } else { cut };
    }

    out
}

/// Bounded one-shot WebSocket replay for xAI streaming-only hosts when the live WS stream
/// dropped or returned empty mid-utterance despite valid captured PCM16 speech audio.
pub async fn replay_pcm_to_stt_ws(
    api_key: &str,
    base_url: &str,
    language: &str,
    sample_rate: u32,
    pcm_samples: Vec<i16>,
) -> Result<String, String> {
    if pcm_samples.is_empty() {
        return Ok(String::new());
    }
    let audio_ms = ((pcm_samples.len() as u64) * 1000) / (sample_rate.max(8000) as u64);
    let initial_flush_ms = (audio_ms / 6).clamp(2500, 12000);
    let max_flush_ms = initial_flush_ms.saturating_add(8000).min(24000);

    let ws_url = build_stt_ws_url(base_url, language, sample_rate);
    let mut request = ws_url
        .into_client_request()
        .map_err(|e| format!("Invalid STT WebSocket URL: {e}"))?;
    let auth_val = HeaderValue::from_str(&format!("Bearer {}", api_key.trim()))
        .map_err(|e| format!("Invalid STT credential header: {e}"))?;
    request.headers_mut().insert(AUTHORIZATION, auth_val);

    let (ws_stream, _) = tokio::time::timeout(
        Duration::from_millis(5000),
        tokio_tungstenite::connect_async(request),
    )
    .await
    .map_err(|_| "STT WebSocket replay connect timeout".to_string())?
    .map_err(|e| format!("STT WebSocket replay handshake failed: {e}"))?;

    let (mut write, mut read) = ws_stream.split();
    for chunk in pcm_samples.chunks(3200) {
        let bytes = pcm16_to_le_bytes(chunk);
        if write.send(Message::Binary(bytes)).await.is_err() {
            let _ = write.close().await;
            return Err("STT WebSocket replay send interrupted".to_string());
        }
    }
    let _ = write
        .send(Message::Text(r#"{"type":"audio.done"}"#.to_string()))
        .await;

    let mut final_transcript = String::new();
    let mut interim_transcript = String::new();
    let deadline = tokio::time::sleep(Duration::from_millis(initial_flush_ms));
    tokio::pin!(deadline);
    let hard_deadline = tokio::time::sleep(Duration::from_millis(max_flush_ms));
    tokio::pin!(hard_deadline);

    loop {
        tokio::select! {
            _ = &mut deadline => {
                let _ = write.close().await;
                break;
            }
            _ = &mut hard_deadline => {
                let _ = write.close().await;
                break;
            }
            incoming = read.next() => {
                match incoming {
                    Some(Ok(Message::Text(txt))) => {
                        match parse_stt_ws_frame(&txt) {
                            SttWsFrame::Error(err_msg) => {
                                let _ = write.close().await;
                                return Err(err_msg);
                            }
                            SttWsFrame::Done { text } => {
                                if let Some(t) = text {
                                    final_transcript = join_speech_partial(&final_transcript, &t);
                                } else if !interim_transcript.is_empty() {
                                    final_transcript = join_speech_partial(&final_transcript, &interim_transcript);
                                }
                                interim_transcript.clear();
                                let _ = write.close().await;
                                break;
                            }
                            SttWsFrame::Transcript { text, is_final: true } => {
                                final_transcript = join_speech_partial(&final_transcript, &text);
                                interim_transcript.clear();
                                deadline.as_mut().reset(tokio::time::Instant::now() + Duration::from_millis(500));
                            }
                            SttWsFrame::Transcript { text, is_final: false } => {
                                interim_transcript = text;
                                deadline.as_mut().reset(tokio::time::Instant::now() + Duration::from_millis(1200));
                            }
                            SttWsFrame::Ignore => {}
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Err(err)) => return Err(format!("STT WebSocket replay read failed: {err}")),
                    _ => {}
                }
            }
        }
    }

    Ok(join_speech_partial(&final_transcript, &interim_transcript))
}

/// Replays arbitrarily long mono PCM16 audio over xAI streaming STT by splitting it into
/// pause-aware 45 s overlapping windows, processing up to 2 windows concurrently, retrying
/// transient segment failures once, and stitching transcripts cleanly on word boundaries.
pub async fn replay_pcm_to_stt_ws_chunked(
    api_key: &str,
    base_url: &str,
    language: &str,
    sample_rate: u32,
    pcm_samples: &[i16],
) -> Result<String, String> {
    if pcm_samples.is_empty() {
        return Ok(String::new());
    }
    let segments = split_pcm16_segments(pcm_samples, sample_rate, 45, 1);
    if segments.len() <= 1 {
        let single = segments.into_iter().next().unwrap_or_default();
        return replay_pcm_to_stt_ws(api_key, base_url, language, sample_rate, single).await;
    }

    let api_key_owned = api_key.to_string();
    let base_url_owned = base_url.to_string();
    let language_owned = language.to_string();

    let results: Vec<Result<String, String>> = futures_util::stream::iter(segments)
        .map(|segment| {
            let key = api_key_owned.clone();
            let base = base_url_owned.clone();
            let lang = language_owned.clone();
            async move {
                match replay_pcm_to_stt_ws(&key, &base, &lang, sample_rate, segment.clone()).await {
                    Ok(txt) => Ok(txt),
                    Err(_) => {
                        tokio::time::sleep(Duration::from_millis(250)).await;
                        replay_pcm_to_stt_ws(&key, &base, &lang, sample_rate, segment).await
                    }
                }
            }
        })
        .buffered(2)
        .collect()
        .await;

    let mut stitched = String::new();
    for res in results {
        let part = res?;
        if !part.trim().is_empty() {
            stitched = join_speech_partial(&stitched, part.trim());
        }
    }
    Ok(stitched)
}

/// RIFF/WAVE fallback over HTTP multipart when streaming WebSocket STT fails or disconnects.
pub async fn transcribe_wav_http_fallback(
    wav_bytes: Vec<u8>,
    api_key: &str,
    base_url: &str,
    model: &str,
    language: &str,
) -> Result<String, String> {
    if wav_bytes.len() <= 44 {
        return Ok(String::new());
    }
    let url = build_stt_http_url(base_url);
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let part = reqwest::multipart::Part::bytes(wav_bytes)
        .file_name("speech.wav")
        .mime_str("audio/wav")
        .map_err(|e| format!("Multipart error: {e}"))?;
    let mut form = reqwest::multipart::Form::new()
        .part("file", part)
        .text(
            "model",
            if model.trim().is_empty() {
                "grok-voice-transcribe-2.0".to_string()
            } else {
                model.to_string()
            },
        );
    if !language.trim().is_empty() && language != "auto" {
        form = form.text(
            "language",
            language.split('-').next().unwrap_or(language).to_string(),
        );
    }

    let resp = client
        .post(&url)
        .bearer_auth(api_key.trim())
        .multipart(form)
        .send()
        .await
        .map_err(|e| format!("HTTP STT fallback request failed: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("HTTP STT fallback returned status {}", resp.status()));
    }

    let body: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid JSON from HTTP STT fallback: {e}"))?;
    Ok(body
        .get("text")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string())
}

pub fn encode_samples_wav(samples: &[i16], sample_rate: u32) -> Vec<u8> {
    encode_pcm16_wav(samples, sample_rate)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_wss_stt_url_and_http_fallback_url() {
        assert_eq!(
            build_stt_ws_url("https://api.x.ai/v1", "es-ES", 16000),
            "wss://api.x.ai/v1/stt?sample_rate=16000&encoding=pcm&interim_results=true&language=es&endpointing=400"
        );
        assert_eq!(
            build_stt_ws_url("https://api.x.ai/v1", "auto", 16000),
            "wss://api.x.ai/v1/stt?sample_rate=16000&encoding=pcm&interim_results=true&endpointing=400"
        );
        assert_eq!(
            build_stt_http_url("wss://api.x.ai/v1"),
            "https://api.x.ai/v1/audio/transcriptions"
        );
        assert!(is_xai_streaming_stt_base_url("https://api.x.ai/v1"));
        assert!(!is_xai_streaming_stt_base_url("https://api.openai.com/v1"));
        assert!(!is_xai_streaming_stt_base_url("https://api.groq.com/openai/v1"));
    }

    #[test]
    fn parses_partial_and_final_ws_transcript_frames() {
        let partial = parse_stt_ws_message(
            r#"{"type":"transcript.partial","text":"abre dos","is_final":false}"#,
        )
        .unwrap();
        assert_eq!(partial.kind, "partial");
        assert_eq!(partial.text, "abre dos");

        let final_ev = parse_stt_ws_message(
            r#"{"type":"transcript.final","text":"abre dos terminales","is_final":true}"#,
        )
        .unwrap();
        assert_eq!(final_ev.kind, "final");
        assert_eq!(final_ev.text, "abre dos terminales");

        assert_eq!(
            parse_stt_ws_frame(
                r#"{"type":"transcript.created","delta":"hola","is_final":false}"#
            ),
            SttWsFrame::Transcript {
                text: "hola".to_string(),
                is_final: false
            }
        );
        assert_eq!(
            parse_stt_ws_frame(r#"{"type":"interim","data":{"transcript":"en vivo"}}"#),
            SttWsFrame::Transcript {
                text: "en vivo".to_string(),
                is_final: false
            }
        );
        assert_eq!(
            parse_stt_ws_frame(
                r#"{"type":"transcript","channel":{"alternatives":[{"transcript":"listo"}]},"speech_final":true}"#
            ),
            SttWsFrame::Transcript {
                text: "listo".to_string(),
                is_final: true
            }
        );
        assert_eq!(
            parse_stt_ws_frame(r#"{"type":"Done","transcript":"terminado"}"#),
            SttWsFrame::Done {
                text: Some("terminado".to_string())
            }
        );
        assert_eq!(
            parse_stt_ws_frame(r#"{"type":"error","error":{"message":"invalid audio"}}"#),
            SttWsFrame::Error("invalid audio".to_string())
        );
    }

    #[test]
    fn joins_spanish_utf8_partials_on_word_boundaries() {
        assert_eq!(
            join_speech_partial("¿Cómo estás", "estás hoy?"),
            "¿Cómo estás hoy?"
        );
        assert_eq!(
            join_speech_partial("hola mundo", "cómo estás"),
            "hola mundo cómo estás"
        );
        assert_eq!(
            join_speech_partial("abre", "abre dos terminales"),
            "abre dos terminales"
        );
        assert_eq!(
            join_speech_partial("Bueno, correcciones", "Bueno correcciones qué quiero"),
            "Bueno, correcciones qué quiero"
        );
        assert_eq!(
            join_speech_partial("Quiero continuar.", "quiero continuar con el modo voz"),
            "Quiero continuar. con el modo voz"
        );
    }

    #[tokio::test]
    async fn streams_binary_pcm16_frames_and_audio_done_against_mock_xai_ws() {
        use tokio::net::TcpListener;
        use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let (captured_req_tx, captured_req_rx) = tokio::sync::oneshot::channel::<(String, String)>();
        let server_task = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let mut req_tx = Some(captured_req_tx);
            let ws_stream = tokio_tungstenite::accept_hdr_async(
                stream,
                move |req: &Request, resp: Response| {
                    if let Some(tx) = req_tx.take() {
                        let uri = req.uri().to_string();
                        let auth = req
                            .headers()
                            .get("authorization")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("")
                            .to_string();
                        let _ = tx.send((uri, auth));
                    }
                    Ok(resp)
                },
            )
            .await
            .unwrap();

            let (mut ws_tx, mut ws_rx) = ws_stream.split();
            let mut binary_frames: Vec<Vec<u8>> = Vec::new();
            let mut saw_audio_done = false;

            // Expect pre-roll binary frame
            if let Some(Ok(Message::Binary(bytes))) = ws_rx.next().await {
                binary_frames.push(bytes);
            }
            // Send first interim partial
            ws_tx
                .send(Message::Text(
                    r#"{"type":"transcript","text":"hola","is_final":false}"#.to_string(),
                ))
                .await
                .unwrap();

            // Expect live binary PCM16 frame
            if let Some(Ok(Message::Binary(bytes))) = ws_rx.next().await {
                binary_frames.push(bytes);
            }
            // Emit first finalized segment + next interim segment
            ws_tx
                .send(Message::Text(
                    r#"{"type":"transcript","text":"hola mundo","is_final":true}"#.to_string(),
                ))
                .await
                .unwrap();
            ws_tx
                .send(Message::Text(
                    r#"{"type":"transcript","delta":"cómo","is_final":false}"#.to_string(),
                ))
                .await
                .unwrap();

            // Wait for audio.done after stop signal
            while let Some(Ok(msg)) = ws_rx.next().await {
                match msg {
                    Message::Binary(bytes) => binary_frames.push(bytes),
                    Message::Text(txt) => {
                        if txt.contains(r#""type":"audio.done""#) {
                            saw_audio_done = true;
                            ws_tx
                                .send(Message::Text(
                                    r#"{"type":"transcript","text":"cómo estás","speech_final":true}"#
                                        .to_string(),
                                ))
                                .await
                                .unwrap();
                            ws_tx
                                .send(Message::Text(r#"{"type":"Done"}"#.to_string()))
                                .await
                                .unwrap();
                            break;
                        }
                    }
                    Message::Close(_) => break,
                    _ => {}
                }
            }

            (binary_frames, saw_audio_done)
        });

        let (frame_tx, frame_rx) = broadcast::channel::<Vec<i16>>(8);
        let (stop_tx, stop_rx) = tokio::sync::watch::channel(false);
        let base_url = format!("http://{addr}/v1");

        let pre_roll = vec![100i16, -200i16];
        let client_task = tokio::spawn(async move {
            stream_pcm_to_stt_ws_with_preroll(
                "xai-test-key",
                &base_url,
                "es-ES",
                16000,
                pre_roll,
                frame_rx,
                stop_rx,
            )
            .await
        });

        let (uri, auth) = captured_req_rx.await.unwrap();
        assert_eq!(
            uri,
            "/v1/stt?sample_rate=16000&encoding=pcm&interim_results=true&language=es&endpointing=400"
        );
        assert_eq!(auth, "Bearer xai-test-key");

        tokio::time::sleep(Duration::from_millis(30)).await;
        frame_tx.send(vec![300i16, -400i16]).unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        stop_tx.send(true).unwrap();

        let final_transcript = client_task.await.unwrap().unwrap();
        let (binary_frames, saw_audio_done) = server_task.await.unwrap();

        assert!(saw_audio_done);
        assert_eq!(binary_frames.len(), 2);
        assert_eq!(binary_frames[0], vec![100u8, 0, 56, 255]); // 100i16, -200i16 LE
        assert_eq!(binary_frames[1], vec![44u8, 1, 112, 254]); // 300i16, -400i16 LE
        assert_eq!(final_transcript, "hola mundo cómo estás");
    }

    #[test]
    fn join_speech_partial_deduplicates_standalone_punctuation_tokens() {
        let first = "Okay, Argos, te cuento un poco de cómo estamos avanzando en cuanto a , el funcionamiento de ti. En general, quiero ver si me escuchas correctamente.";
        let revised = "Okay, Argos, te cuento un poco de cómo estamos avanzando en cuanto a, el funcionamiento de ti. En general, quiero ver si me escuchas correctamente.";
        assert_eq!(join_speech_partial(first, revised), revised);

        let extended = format!("{revised} Avísame por favor.");
        assert_eq!(join_speech_partial(first, &extended), extended);
    }

    #[test]
    fn join_speech_partial_deduplicates_revised_full_utterance_with_minor_mid_edit() {
        let first = "Okay, Argos, te cuento un poco de cómo estamos avanzando en cuanto a el funcionamiento general del sistema hoy.";
        let revised = "Okay, Argos, te cuento un poco de cómo estamos avanzando en cuanto al funcionamiento general del sistema hoy.";
        assert_eq!(join_speech_partial(first, revised), revised);
    }

    #[test]
    fn join_speech_partial_never_truncates_strict_sub_prefix() {
        let full = "uno dos tres cuatro cinco seis siete ocho";
        let lagging = "uno dos tres cuatro cinco seis siete";
        assert_eq!(join_speech_partial(full, lagging), full);
    }

    #[tokio::test]
    async fn stream_pcm_to_stt_ws_flushes_when_stop_arrives_before_connect() {
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server_task = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            // Simulate realistic TLS/WS handshake latency while caller already stopped
            tokio::time::sleep(Duration::from_millis(60)).await;
            let ws_stream = tokio_tungstenite::accept_async(stream).await.unwrap();
            let (mut ws_tx, mut ws_rx) = ws_stream.split();
            let mut rx_pcm_bytes: Vec<u8> = Vec::new();
            let mut saw_done = false;

            while let Some(Ok(msg)) = ws_rx.next().await {
                match msg {
                    Message::Binary(bytes) => {
                        rx_pcm_bytes.extend_from_slice(&bytes);
                    }
                    Message::Text(txt) if txt.contains(r#""type":"audio.done""#) => {
                        saw_done = true;
                        ws_tx
                            .send(Message::Text(
                                r#"{"type":"transcript","text":"pará un segundo","is_final":true}"#
                                    .to_string(),
                            ))
                            .await
                            .unwrap();
                        ws_tx
                            .send(Message::Text(r#"{"type":"done"}"#.to_string()))
                            .await
                            .unwrap();
                        break;
                    }
                    Message::Close(_) => break,
                    _ => {}
                }
            }
            (rx_pcm_bytes, saw_done)
        });

        let (frame_tx, frame_rx) = broadcast::channel::<Vec<i16>>(8);
        let (stop_tx, mut stop_rx) = tokio::sync::watch::channel(false);
        let base_url = format!("http://{addr}/v1");

        // Pre-send buffered live frames and pre-observe stop=true (like after a clone/borrow)
        frame_tx.send(vec![400i16, -400i16]).unwrap();
        stop_tx.send(true).unwrap();
        let _ = *stop_rx.borrow_and_update();

        let client_task = tokio::spawn(async move {
            stream_pcm_to_stt_ws_with_preroll(
                "xai-test-key",
                &base_url,
                "es-ES",
                16000,
                Vec::new(),
                frame_rx,
                stop_rx,
            )
            .await
        });

        let final_transcript = tokio::time::timeout(Duration::from_secs(2), client_task)
            .await
            .expect("STT WS stream must flush immediately without timing out")
            .unwrap()
            .unwrap();
        let (rx_pcm_bytes, saw_done) = tokio::time::timeout(Duration::from_secs(2), server_task)
            .await
            .unwrap()
            .unwrap();

        assert_eq!(rx_pcm_bytes, vec![144u8, 1, 112, 254]); // [400i16, -400i16] LE
        assert!(saw_done, "server should receive audio.done even when stopped pre-connect");
        assert_eq!(final_transcript, "pará un segundo");
    }

    #[test]
    fn stt_generation_advances_and_invalidates_older_stream_generations() {
        let g1 = next_stt_generation();
        assert!(generation_is_active(Some(g1)));
        let g2 = advance_stt_generation();
        assert!(g2 > g1);
        assert!(!generation_is_active(Some(g1)));
        assert!(generation_is_active(Some(g2)));
    }

    #[tokio::test]
    async fn replay_pcm_to_stt_ws_recovers_transcript_from_captured_pcm_over_ws() {
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server_task = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let ws_stream = tokio_tungstenite::accept_async(stream).await.unwrap();
            let (mut ws_tx, mut ws_rx) = ws_stream.split();
            let mut total_pcm_bytes = 0usize;
            let mut saw_done = false;

            while let Some(Ok(msg)) = ws_rx.next().await {
                match msg {
                    Message::Binary(bytes) => total_pcm_bytes += bytes.len(),
                    Message::Text(txt) if txt.contains(r#""type":"audio.done""#) => {
                        saw_done = true;
                        ws_tx
                            .send(Message::Text(
                                r#"{"type":"transcript","text":"repite el último despliegue","is_final":true}"#
                                    .to_string(),
                            ))
                            .await
                            .unwrap();
                        ws_tx
                            .send(Message::Text(r#"{"type":"Done"}"#.to_string()))
                            .await
                            .unwrap();
                        break;
                    }
                    Message::Close(_) => break,
                    _ => {}
                }
            }
            (total_pcm_bytes, saw_done)
        });

        let base_url = format!("http://{addr}/v1");
        let pcm = vec![120i16; 6400]; // 400ms @ 16kHz -> 12800 bytes across 2 chunks
        let text = replay_pcm_to_stt_ws("xai-test-key", &base_url, "es-ES", 16000, pcm)
            .await
            .expect("WS PCM replay should recover transcript");
        let (total_pcm_bytes, saw_done) = server_task.await.unwrap();

        assert_eq!(total_pcm_bytes, 12800);
        assert!(saw_done);
        assert_eq!(text, "repite el último despliegue");
    }

    #[test]
    fn split_pcm16_segments_cuts_at_quiet_pause_with_overlap() {
        let rate = 16_000u32;
        // 100 seconds of loud tone with a silent pause at t = 44.5s..45.0s
        let mut samples = vec![6000i16; (rate as usize) * 100];
        let pause_start = (rate as usize) * 44 + (rate as usize) / 2;
        let pause_end = (rate as usize) * 45;
        for s in &mut samples[pause_start..pause_end] {
            *s = 0;
        }

        let segments = split_pcm16_segments(&samples, rate, 45, 1);
        assert!(segments.len() >= 2);
        // First segment cut must land inside the silent pause window (44.5s..45.0s)
        assert!(
            segments[0].len() >= pause_start && segments[0].len() <= pause_end,
            "expected cut in pause [{pause_start}, {pause_end}], got {}",
            segments[0].len()
        );
        // Short audio (<= 50s) stays unsplit
        let short = vec![100i16; (rate as usize) * 48];
        assert_eq!(split_pcm16_segments(&short, rate, 45, 1).len(), 1);
    }

    #[test]
    fn join_speech_partial_handles_long_multiminute_transcripts_fast_and_cleanly() {
        let prefix: String = (0..600)
            .map(|i| format!("palabra{i}"))
            .collect::<Vec<_>>()
            .join(" ");
        let joined = join_speech_partial(&prefix, "palabra598 palabra599 última frase completa.");
        assert!(joined.starts_with("palabra0 palabra1"));
        assert!(joined.ends_with("palabra598 palabra599 última frase completa."));
        assert!(!joined.contains("palabra599 palabra598"));
    }

    #[tokio::test]
    async fn replay_pcm_to_stt_ws_chunked_stitches_multi_segment_audio() {
        use std::sync::atomic::{AtomicUsize, Ordering as AtomicOrdering};
        use std::sync::Arc;
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let conn_count = Arc::new(AtomicUsize::new(0));
        let conn_count_srv = Arc::clone(&conn_count);

        let server_task = tokio::spawn(async move {
            // Expect 2 connections for ~95s audio at 8kHz (760,000 samples)
            for _ in 0..2 {
                let (stream, _) = listener.accept().await.unwrap();
                let idx = conn_count_srv.fetch_add(1, AtomicOrdering::SeqCst);
                tokio::spawn(async move {
                    let ws_stream = tokio_tungstenite::accept_async(stream).await.unwrap();
                    let (mut ws_tx, mut ws_rx) = ws_stream.split();
                    while let Some(Ok(msg)) = ws_rx.next().await {
                        match msg {
                            Message::Text(txt) if txt.contains(r#""type":"audio.done""#) => {
                                let phrase = if idx == 0 {
                                    "primera parte del mensaje largo"
                                } else {
                                    "del mensaje largo y el final completo"
                                };
                                ws_tx
                                    .send(Message::Text(
                                        serde_json::json!({
                                            "type": "transcript",
                                            "text": phrase,
                                            "is_final": true
                                        })
                                        .to_string(),
                                    ))
                                    .await
                                    .unwrap();
                                ws_tx
                                    .send(Message::Text(r#"{"type":"Done"}"#.to_string()))
                                    .await
                                    .unwrap();
                                break;
                            }
                            Message::Close(_) => break,
                            _ => {}
                        }
                    }
                });
            }
        });

        let base_url = format!("http://{addr}/v1");
        let pcm = vec![200i16; 8000 * 90]; // 90s at 8kHz -> 2 segments ([0..45s], [44s..90s])
        let text = replay_pcm_to_stt_ws_chunked("xai-test-key", &base_url, "es", 8000, &pcm)
            .await
            .expect("chunked WS replay should succeed");
        server_task.await.unwrap();

        assert_eq!(conn_count.load(AtomicOrdering::SeqCst), 2);
        assert_eq!(text, "primera parte del mensaje largo y el final completo");
    }
}
