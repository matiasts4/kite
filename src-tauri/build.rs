// When running in debug mode (dev), override only productName and identifier.
// Do NOT override `app.windows` here: Tauri merges `TAURI_CONFIG` with RFC 7396
// JSON Merge Patch, which replaces arrays wholesale and would wipe `decorations: false`,
// `width`, `height`, and `center` from `tauri.conf.json`. The dev window title
// ("Kite Code (Dev)") is applied at runtime in `src/main.rs`.
fn main() {
    if std::env::var("PROFILE").unwrap_or_default() == "debug" {
        println!(
            "cargo:rustc-env=TAURI_CONFIG={{\"productName\":\"Kite Code (Dev)\",\"identifier\":\"dev.kite.code.dev\"}}"
        );
    }
    tauri_build::build()
}
