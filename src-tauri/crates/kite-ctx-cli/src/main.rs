//! Standalone zero-Tauri `kite-ctx` CLI binary (`SUBSYSTEM:CONSOLE`).
//!
//! Operates directly on the shared pure-Rust `kite-ctx` SQLite WAL engine without
//! requiring Kite Code Desktop, Python runtimes, or ONNX models.

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let code = kite_cli_core::standalone_cli::run_standalone_ctx_cli(&args[1..], "kite-ctx");
    std::process::exit(code);
}
