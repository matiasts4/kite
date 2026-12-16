use serde::{Deserialize, Serialize};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalEngineStatus {
    pub id: String,
    pub label: String,
    pub available: bool,
    pub binary_path: Option<String>,
    pub model_path: Option<String>,
    pub detail: String,
    #[serde(default)]
    pub warm_daemon_available: bool,
    #[serde(default)]
    pub warm_server_binary_path: Option<String>,
}

struct WarmWhisperServerProcess {
    child: Child,
    port: u16,
    model_path: String,
    binary_path: String,
}

static WARM_WHISPER_SERVER: OnceLock<Mutex<Option<WarmWhisperServerProcess>>> = OnceLock::new();

fn warm_whisper_slot() -> &'static Mutex<Option<WarmWhisperServerProcess>> {
    WARM_WHISPER_SERVER.get_or_init(|| Mutex::new(None))
}

/// Validates that an externally configured warm whisper-server URL targets strictly loopback.
pub fn validate_loopback_whisper_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("Empty whisper server URL".to_string());
    }
    let rest = trimmed
        .strip_prefix("http://")
        .ok_or_else(|| "Warm whisper server URL must use http:// on loopback".to_string())?;
    let host_port = rest.split('/').next().unwrap_or("");
    let host = if let Some(bracketed) = host_port.strip_prefix('[') {
        bracketed.split(']').next().unwrap_or("")
    } else {
        host_port.split(':').next().unwrap_or("")
    };
    if !matches!(host, "127.0.0.1" | "localhost" | "::1") {
        return Err(format!(
            "Refusing non-loopback whisper server host '{host}'; only 127.0.0.1 / localhost is allowed."
        ));
    }
    Ok(trimmed.to_string())
}

pub fn parse_whisper_server_response(body: &str) -> Result<String, String> {
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(trimmed) {
        if let Some(err) = parsed.get("error").and_then(|v| v.as_str()) {
            return Err(format!("whisper-server error: {err}"));
        }
        if let Some(txt) = parsed.get("text").and_then(|v| v.as_str()) {
            return Ok(txt.trim().to_string());
        }
    }
    Ok(trimmed.to_string())
}

pub fn shutdown_warm_whisper_server() {
    let handle = {
        let mut guard = warm_whisper_slot().lock().unwrap_or_else(|e| e.into_inner());
        guard.take()
    };
    if let Some(mut proc) = handle {
        let _ = proc.child.kill();
        let _ = proc.child.wait();
    }
}

fn find_whisper_server_binary() -> Option<String> {
    std::env::var("KITE_WHISPER_SERVER")
        .ok()
        .filter(|s| Path::new(s.trim()).is_file())
        .or_else(|| find_binary_in_path(&["whisper-server", "whisper-cpp-server"]))
}

fn ensure_warm_whisper_server_url(
    server_bin: &str,
    model_path: &str,
) -> Result<String, String> {
    if let Ok(env_url) = std::env::var("KITE_WHISPER_SERVER_URL") {
        if !env_url.trim().is_empty() {
            return validate_loopback_whisper_url(&env_url);
        }
    }

    let mut guard = warm_whisper_slot().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(existing) = guard.as_mut() {
        let alive = matches!(existing.child.try_wait(), Ok(None));
        if alive && existing.model_path == model_path && existing.binary_path == server_bin {
            return Ok(format!("http://127.0.0.1:{}", existing.port));
        }
        let _ = existing.child.kill();
        let _ = existing.child.wait();
        *guard = None;
    }

    let port = TcpListener::bind(("127.0.0.1", 0))
        .and_then(|l| l.local_addr())
        .map(|addr| addr.port())
        .map_err(|e| format!("Failed allocating loopback port for whisper-server: {e}"))?;

    let mut cmd = crate::hidden_exec::hidden_command(server_bin);
    cmd.arg("--host")
        .arg("127.0.0.1")
        .arg("--port")
        .arg(port.to_string())
        .arg("-m")
        .arg(model_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed starting warm whisper-server: {e}"))?;

    let deadline = Instant::now() + Duration::from_millis(2500);
    let mut ready = false;
    while Instant::now() < deadline {
        if let Ok(Some(status)) = child.try_wait() {
            return Err(format!("whisper-server exited during startup ({status})"));
        }
        if TcpStream::connect_timeout(
            &std::net::SocketAddr::from(([127, 0, 0, 1], port)),
            Duration::from_millis(80),
        )
        .is_ok()
        {
            ready = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(45));
    }

    if !ready {
        let _ = child.kill();
        let _ = child.wait();
        return Err("Timed out waiting for warm whisper-server loopback socket".to_string());
    }

    *guard = Some(WarmWhisperServerProcess {
        child,
        port,
        model_path: model_path.to_string(),
        binary_path: server_bin.to_string(),
    });
    Ok(format!("http://127.0.0.1:{port}"))
}

fn post_wav_to_whisper_server(
    base_url: &str,
    wav_bytes: &[u8],
    language: &str,
) -> Result<String, String> {
    let endpoint = format!("{}/inference", base_url.trim_end_matches('/'));
    let lang_short = language.split('-').next().unwrap_or("es").trim();
    let part = reqwest::blocking::multipart::Part::bytes(wav_bytes.to_vec())
        .file_name("clip.wav")
        .mime_str("audio/wav")
        .map_err(|e| format!("Failed building multipart WAV part: {e}"))?;

    let mut form = reqwest::blocking::multipart::Form::new()
        .part("file", part)
        .text("response_format", "json")
        .text("temperature", "0.0");
    if !lang_short.is_empty() && lang_short != "auto" {
        form = form.text("language", lang_short.to_string());
    }

    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|e| format!("Failed building whisper-server HTTP client: {e}"))?;

    let resp = client
        .post(&endpoint)
        .multipart(form)
        .send()
        .map_err(|e| format!("Warm whisper-server request failed: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("Warm whisper-server returned HTTP {}", resp.status()));
    }
    let body = resp
        .text()
        .map_err(|e| format!("Failed reading warm whisper-server response: {e}"))?;
    parse_whisper_server_response(&body)
}

fn find_binary_in_path(candidates: &[&str]) -> Option<String> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        for name in candidates {
            let full = dir.join(name);
            if full.is_file() {
                return Some(full.to_string_lossy().into_owned());
            }
            #[cfg(windows)]
            {
                let exe = dir.join(format!("{name}.exe"));
                if exe.is_file() {
                    return Some(exe.to_string_lossy().into_owned());
                }
            }
        }
    }
    None
}

fn find_model_file(override_path: Option<&str>, extensions: &[&str], prefix: Option<&str>) -> Option<String> {
    if let Some(raw) = override_path.map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(raw);
        if p.is_file() {
            return Some(p.to_string_lossy().into_owned());
        }
    }

    let mut search_dirs: Vec<PathBuf> = Vec::new();
    if let Ok(app_dir) = std::env::var("APPDATA") {
        search_dirs.push(PathBuf::from(&app_dir).join("Kite Code").join("models"));
        search_dirs.push(PathBuf::from(&app_dir).join("Kite Code Dev").join("models"));
    }
    if let Ok(local_dir) = std::env::var("LOCALAPPDATA") {
        search_dirs.push(PathBuf::from(&local_dir).join("Kite Code").join("models"));
    }

    for dir in search_dirs {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let file_name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let ext_ok = extensions.iter().any(|ext| file_name.ends_with(ext));
            let prefix_ok = prefix.map(|p| file_name.starts_with(p)).unwrap_or(true);
            if ext_ok && prefix_ok {
                return Some(path.to_string_lossy().into_owned());
            }
        }
    }

    None
}

pub fn probe_local_engines_with_paths(
    whisper_bin: Option<String>,
    whisper_model: Option<String>,
    parakeet_bin: Option<String>,
    parakeet_model: Option<String>,
) -> Vec<LocalEngineStatus> {
    probe_local_engines_with_server_paths(
        whisper_bin,
        None,
        whisper_model,
        parakeet_bin,
        parakeet_model,
    )
}

pub fn probe_local_engines_with_server_paths(
    whisper_bin: Option<String>,
    whisper_server_bin: Option<String>,
    whisper_model: Option<String>,
    parakeet_bin: Option<String>,
    parakeet_model: Option<String>,
) -> Vec<LocalEngineStatus> {
    let has_env_server = std::env::var("KITE_WHISPER_SERVER_URL")
        .ok()
        .and_then(|raw| validate_loopback_whisper_url(&raw).ok())
        .is_some();
    let warm_daemon_available =
        has_env_server || (whisper_server_bin.is_some() && whisper_model.is_some());
    let whisper_ready =
        warm_daemon_available || (whisper_bin.is_some() && whisper_model.is_some());
    let whisper_detail = if warm_daemon_available {
        format!(
            "Motor Whisper caliente listo ({}).",
            whisper_model.as_deref().unwrap_or("servidor local")
        )
    } else if whisper_ready {
        format!(
            "Motor Whisper listo ({}).",
            whisper_model.as_deref().unwrap_or("modelo configurado")
        )
    } else if whisper_model.is_some() {
        "Modelo Whisper encontrado; falta binario whisper-server o whisper-cli en PATH.".to_string()
    } else if whisper_bin.is_some() || whisper_server_bin.is_some() {
        "Binario Whisper detectado; falta seleccionar un modelo (.bin / .gguf).".to_string()
    } else {
        "No hay modelo ni binario local Whisper configurado.".to_string()
    };

    let parakeet_ready = parakeet_bin.is_some() && parakeet_model.is_some();
    let parakeet_detail = if parakeet_ready {
        format!(
            "Motor Parakeet listo ({}).",
            parakeet_model.as_deref().unwrap_or("modelo configurado")
        )
    } else if parakeet_model.is_some() {
        "Modelo Parakeet encontrado; falta binario parakeet-stt en PATH.".to_string()
    } else {
        "No hay modelo local Parakeet (.onnx) configurado.".to_string()
    };

    vec![
        LocalEngineStatus {
            id: "whisper".to_string(),
            label: "Whisper".to_string(),
            available: whisper_ready,
            binary_path: whisper_bin,
            model_path: whisper_model,
            detail: whisper_detail,
            warm_daemon_available,
            warm_server_binary_path: whisper_server_bin,
        },
        LocalEngineStatus {
            id: "parakeet".to_string(),
            label: "Parakeet".to_string(),
            available: parakeet_ready,
            binary_path: parakeet_bin,
            model_path: parakeet_model,
            detail: parakeet_detail,
            warm_daemon_available: false,
            warm_server_binary_path: None,
        },
    ]
}

pub fn probe_local_engines(
    whisper_model_override: Option<&str>,
    parakeet_model_override: Option<&str>,
) -> Vec<LocalEngineStatus> {
    let whisper_bin = std::env::var("KITE_WHISPER_CLI")
        .ok()
        .filter(|s| Path::new(s.trim()).is_file())
        .or_else(|| find_binary_in_path(&["whisper-cli", "whisper-cpp", "whisper"]));
    let whisper_server_bin = find_whisper_server_binary();
    let env_whisper_model = std::env::var("KITE_WHISPER_MODEL").ok();
    let whisper_model = find_model_file(
        whisper_model_override.or(env_whisper_model.as_deref()),
        &[".bin", ".gguf"],
        None,
    );

    let parakeet_bin = std::env::var("KITE_PARAKEET_CLI")
        .ok()
        .filter(|s| Path::new(s.trim()).is_file())
        .or_else(|| find_binary_in_path(&["parakeet-stt", "parakeet"]));
    let env_parakeet_model = std::env::var("KITE_PARAKEET_MODEL").ok();
    let parakeet_model = find_model_file(
        parakeet_model_override.or(env_parakeet_model.as_deref()),
        &[".onnx"],
        None,
    );

    probe_local_engines_with_server_paths(
        whisper_bin,
        whisper_server_bin,
        whisper_model,
        parakeet_bin,
        parakeet_model,
    )
}

pub fn transcribe_wav_offline_with_runner<F>(
    wav_bytes: &[u8],
    engine_id: &str,
    binary_path: &str,
    model_path: &str,
    language: &str,
    runner: F,
) -> Result<String, String>
where
    F: FnOnce(&Path, &[&str]) -> Result<String, String>,
{
    if wav_bytes.len() <= 44 {
        return Ok(String::new());
    }
    let tmp_path = std::env::temp_dir().join(format!("kite-stt-{}.wav", Uuid::new_v4()));
    std::fs::write(&tmp_path, wav_bytes)
        .map_err(|e| format!("Failed writing temporary WAV for offline STT: {e}"))?;

    let tmp_str = tmp_path.to_string_lossy().into_owned();
    let lang_short = language.split('-').next().unwrap_or("es");
    let mut args: Vec<&str> = Vec::new();
    if engine_id == "parakeet" {
        args.push("--model");
        args.push(model_path);
        args.push("--input");
        args.push(&tmp_str);
    } else {
        args.push("-m");
        args.push(model_path);
        args.push("-f");
        args.push(&tmp_str);
        args.push("-nt");
        if !lang_short.is_empty() && lang_short != "auto" {
            args.push("-l");
            args.push(lang_short);
        }
    }

    let result = runner(Path::new(binary_path), &args);
    let _ = std::fs::remove_file(&tmp_path);
    result.map(|txt| txt.trim().to_string())
}

pub fn estimate_wav_duration_secs(wav_bytes: &[u8]) -> f64 {
    if wav_bytes.len() <= 44 || &wav_bytes[0..4] != b"RIFF" || &wav_bytes[8..12] != b"WAVE" {
        return wav_bytes.len().saturating_sub(44) as f64 / 32_000.0;
    }
    let mut offset = 12usize;
    let mut byte_rate = 0u32;
    let mut data_bytes = 0usize;
    while offset + 8 <= wav_bytes.len() {
        let id = &wav_bytes[offset..offset + 4];
        let len = u32::from_le_bytes([
            wav_bytes[offset + 4],
            wav_bytes[offset + 5],
            wav_bytes[offset + 6],
            wav_bytes[offset + 7],
        ]) as usize;
        let data_start = offset + 8;
        let data_end = data_start.saturating_add(len).min(wav_bytes.len());
        if id == b"fmt " && data_end.saturating_sub(data_start) >= 16 {
            byte_rate = u32::from_le_bytes([
                wav_bytes[data_start + 8],
                wav_bytes[data_start + 9],
                wav_bytes[data_start + 10],
                wav_bytes[data_start + 11],
            ]);
        } else if id == b"data" {
            data_bytes = data_end.saturating_sub(data_start);
            break;
        }
        let next = data_start.saturating_add(len).saturating_add(len % 2);
        if next <= offset {
            break;
        }
        offset = next;
    }
    if byte_rate > 0 && data_bytes > 0 {
        data_bytes as f64 / byte_rate as f64
    } else {
        wav_bytes.len().saturating_sub(44) as f64 / 32_000.0
    }
}

pub fn offline_stt_timeout_for_duration(duration_secs: f64) -> Duration {
    let safe_secs = if duration_secs.is_finite() && duration_secs > 0.0 {
        duration_secs
    } else {
        10.0
    };
    let budget = (safe_secs * 2.0 + 20.0).clamp(25.0, 180.0);
    Duration::from_secs_f64(budget)
}

fn run_offline_stt_single(
    wav_bytes: &[u8],
    engine_id: &str,
    bin: &str,
    model: &str,
    language: &str,
) -> Result<String, String> {
    let timeout = offline_stt_timeout_for_duration(estimate_wav_duration_secs(wav_bytes));
    transcribe_wav_offline_with_runner(wav_bytes, engine_id, bin, model, language, |prog, args| {
        let out = crate::hidden_exec::run(prog, args, timeout)
            .map_err(|e| format!("Error ejecutando STT offline: {e}"))?;
        if !out.success() {
            let err_txt = String::from_utf8_lossy(&out.stderr);
            return Err(format!("STT offline falló: {}", err_txt.trim()));
        }
        Ok(out.stdout_lossy())
    })
}

pub fn transcribe_wav_offline_with_backend(
    wav_bytes: &[u8],
    preferred_engine: Option<&str>,
    whisper_model_override: Option<&str>,
    parakeet_model_override: Option<&str>,
    language: &str,
) -> Result<(String, &'static str), String> {
    if wav_bytes.len() <= 44 {
        return Ok((String::new(), "empty"));
    }

    let engines = probe_local_engines(whisper_model_override, parakeet_model_override);
    let selected = engines
        .iter()
        .find(|e| preferred_engine.map(|p| p == e.id).unwrap_or(false) && e.available)
        .or_else(|| engines.iter().find(|e| e.available))
        .ok_or_else(|| {
            "Ningún motor STT local offline está listo (configura un modelo Whisper o Parakeet)."
                .to_string()
        })?;

    // Fast path: persistent warm local whisper-server loopback daemon (avoids process spawn + model reload).
    if selected.id == "whisper" && selected.warm_daemon_available {
        let env_url = std::env::var("KITE_WHISPER_SERVER_URL")
            .ok()
            .and_then(|raw| validate_loopback_whisper_url(&raw).ok());
        let resolved_url = match env_url {
            Some(url) => Ok(url),
            None => match (
                selected.warm_server_binary_path.as_deref(),
                selected.model_path.as_deref(),
            ) {
                (Some(srv_bin), Some(model)) => ensure_warm_whisper_server_url(srv_bin, model),
                _ => Err("Warm whisper-server binary or model unavailable".to_string()),
            },
        };
        if let Ok(base_url) = resolved_url {
            if let Ok(text) = post_wav_to_whisper_server(&base_url, wav_bytes, language) {
                return Ok((text, "whisper-server"));
            }
        }
    }

    let bin = selected
        .binary_path
        .as_deref()
        .ok_or_else(|| "Falta ruta del binario STT local.".to_string())?;
    let model = selected
        .model_path
        .as_deref()
        .ok_or_else(|| "Falta ruta del modelo STT local.".to_string())?;

    let backend_tag = if selected.id == "parakeet" {
        "parakeet"
    } else {
        "whisper-cli"
    };

    let duration_secs = estimate_wav_duration_secs(wav_bytes);
    if duration_secs > 50.0 {
        if let Ok(pcm16) = crate::voice_audio::capture::decode_wav_to_pcm16_mono(wav_bytes, 16_000) {
            let segments =
                crate::voice_audio::stt_ws::split_pcm16_segments(&pcm16, 16_000, 45, 1);
            if segments.len() > 1 {
                let mut combined = String::new();
                for seg in segments {
                    let seg_wav = crate::voice_audio::resampler::encode_pcm16_wav(&seg, 16_000);
                    let part =
                        run_offline_stt_single(&seg_wav, &selected.id, bin, model, language)?;
                    if !part.trim().is_empty() {
                        combined = crate::voice_audio::stt_ws::join_speech_partial(
                            &combined,
                            part.trim(),
                        );
                    }
                }
                return Ok((combined, backend_tag));
            }
        }
    }

    let text = run_offline_stt_single(wav_bytes, &selected.id, bin, model, language)?;
    Ok((text, backend_tag))
}

pub fn transcribe_wav_offline(
    wav_bytes: &[u8],
    preferred_engine: Option<&str>,
    whisper_model_override: Option<&str>,
    parakeet_model_override: Option<&str>,
    language: &str,
) -> Result<String, String> {
    transcribe_wav_offline_with_backend(
        wav_bytes,
        preferred_engine,
        whisper_model_override,
        parakeet_model_override,
        language,
    )
    .map(|(text, _)| text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn probe_reports_available_when_binary_and_model_exist() {
        let engines = probe_local_engines_with_paths(
            Some("/usr/bin/whisper-cli".to_string()),
            Some("/models/ggml-base.bin".to_string()),
            None,
            None,
        );
        assert_eq!(engines.len(), 2);
        assert!(engines[0].available);
        assert_eq!(engines[0].id, "whisper");
        assert!(!engines[1].available);
    }

    #[test]
    fn offline_runner_writes_wav_passes_flags_and_cleans_temp_file() {
        let wav = crate::voice_audio::resampler::encode_pcm16_wav(&[100, -100, 250], 16000);
        let mut captured_wav_path: Option<PathBuf> = None;
        let out = transcribe_wav_offline_with_runner(
            &wav,
            "whisper",
            "whisper-cli",
            "ggml-base.bin",
            "es-ES",
            |_prog, args| {
                let f_idx = args.iter().position(|&a| a == "-f").unwrap();
                let wav_path = PathBuf::from(args[f_idx + 1]);
                assert!(wav_path.is_file());
                captured_wav_path = Some(wav_path);
                assert!(args.contains(&"-nt"));
                assert!(args.contains(&"es"));
                Ok("  hola kite  ".to_string())
            },
        )
        .unwrap();

        assert_eq!(out, "hola kite");
        assert!(!captured_wav_path.unwrap().exists());
    }

    #[test]
    fn estimates_wav_duration_and_scales_offline_timeout_for_long_clips() {
        let samples = vec![0i16; 16_000 * 180]; // 3 minutes at 16 kHz mono
        let wav = crate::voice_audio::resampler::encode_pcm16_wav(&samples, 16_000);
        let dur = estimate_wav_duration_secs(&wav);
        assert!((dur - 180.0).abs() < 0.05, "expected ~180s, got {dur}");
        assert_eq!(offline_stt_timeout_for_duration(2.0), Duration::from_secs(25));
        assert_eq!(offline_stt_timeout_for_duration(45.0), Duration::from_secs(110));
        assert_eq!(offline_stt_timeout_for_duration(180.0), Duration::from_secs(180));
    }

    #[test]
    fn enforces_loopback_whisper_url_and_parses_server_json() {
        assert_eq!(
            validate_loopback_whisper_url("http://127.0.0.1:8178/").unwrap(),
            "http://127.0.0.1:8178"
        );
        assert_eq!(
            validate_loopback_whisper_url("http://localhost:9000").unwrap(),
            "http://localhost:9000"
        );
        assert!(validate_loopback_whisper_url("https://example.com:8178").is_err());
        assert!(validate_loopback_whisper_url("http://192.168.1.50:8178").is_err());

        assert_eq!(
            parse_whisper_server_response(r#"{"text":"  abre diffs  "}"#).unwrap(),
            "abre diffs"
        );
        assert!(parse_whisper_server_response(r#"{"error":"bad wav"}"#).is_err());
        assert_eq!(parse_whisper_server_response("hola argos").unwrap(), "hola argos");

        let engines = probe_local_engines_with_server_paths(
            None,
            Some("/usr/local/bin/whisper-server".to_string()),
            Some("/models/ggml-base.bin".to_string()),
            None,
            None,
        );
        assert!(engines[0].available);
        assert!(engines[0].warm_daemon_available);
        assert_eq!(
            engines[0].warm_server_binary_path.as_deref(),
            Some("/usr/local/bin/whisper-server")
        );
    }
}
