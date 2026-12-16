use serde_json::Value;

pub mod types;
pub mod benchmark;
pub mod sampler;
pub mod linux_metrics;
pub mod diagnostics;
#[cfg(target_os = "windows")]
pub mod win_process;
#[cfg(target_os = "windows")]
pub mod win_metrics;
#[cfg(test)]
mod tests;

pub use types::*;
pub use benchmark::*;
pub use sampler::*;
#[cfg(target_os = "windows")]
pub use win_metrics::*;

pub(crate) fn get_system_metrics_sync(request: Option<Value>) -> Value {
    sampler::get_system_metrics_impl(request)
}

pub(crate) async fn get_system_metrics_async(request: Option<Value>) -> Value {
    tauri::async_runtime::spawn_blocking(move || get_system_metrics_sync(request))
        .await
        .unwrap_or_else(|err| {
            serde_json::json!({
                "ok": false,
                "error": format!("system_metrics_join_failed: {err}")
            })
        })
}

#[cfg(not(test))]
#[tauri::command]
pub async fn get_system_metrics(request: Option<Value>) -> Value {
    get_system_metrics_async(request).await
}

#[cfg(test)]
#[tauri::command]
pub fn get_system_metrics(request: Option<Value>) -> Value {
    get_system_metrics_sync(request)
}

#[tauri::command]
pub fn start_terminal_benchmark(request: Option<Value>) -> Value {
    benchmark::start_terminal_benchmark_impl(request)
}

#[tauri::command]
pub fn stop_terminal_benchmark() -> Value {
    benchmark::stop_terminal_benchmark_impl()
}

#[tauri::command]
pub fn get_terminal_benchmark_sample(request: Option<Value>) -> Value {
    benchmark::get_terminal_benchmark_sample_impl(request)
}

#[tauri::command]
pub fn report_terminal_frontend_metrics(request: Value) -> Value {
    sampler::report_terminal_frontend_metrics_impl(request)
}

#[cfg(test)]
mod s4_audit_tests {
    use super::*;

    #[test]
    fn test_async_spawn_blocking_snapshot_and_breakdown_invariants() {
        let _guard = crate::terminal::bench_test_lock()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());

        let snapshot = tauri::async_runtime::block_on(get_system_metrics_async(None));
        let app_total = snapshot["memory"]["appTotalBytes"]
            .as_u64()
            .expect("appTotalBytes must be present");
        assert!(app_total > 0, "appTotalBytes should be > 0 for live process");

        let breakdown = snapshot["runtime"]["breakdown"]
            .as_array()
            .expect("runtime.breakdown must be an array");
        let breakdown_sum: u64 = breakdown
            .iter()
            .map(|group| group["memoryBytes"].as_u64().unwrap_or(0))
            .sum();
        assert_eq!(
            breakdown_sum, app_total,
            "breakdown groups must partition appTotalBytes without mcps double-counting"
        );

        #[cfg(target_os = "windows")]
        {
            assert!(
                snapshot["memory"]["appWorkingSetBytes"].as_u64().unwrap_or(0) > 0,
                "appWorkingSetBytes must be exposed separately on Windows"
            );
            for group in breakdown {
                let label = group["label"].as_str().unwrap_or("");
                assert!(
                    !label.contains("Núcleo")
                        && !label.contains("Motor")
                        && !label.contains("Terminales")
                        && !label.contains("Servidores"),
                    "unexpected Spanish breakdown label: {label}"
                );
            }
            if let Some(procs) = snapshot["runtime"]["processes"].as_array() {
                assert!(procs.iter().any(|p| p["workingSetBytes"].as_u64().unwrap_or(0) > 0));
                for proc_item in procs {
                    let label = proc_item["label"].as_str().unwrap_or("");
                    assert!(
                        !label.contains("Núcleo")
                            && !label.contains("Motor")
                            && !label.contains("Servidor")
                            && !label.contains("Compilador")
                            && !label.contains("Gestor")
                            && !label.contains("Herramienta")
                            && !label.contains("Subproceso"),
                        "unexpected Spanish process label: {label}"
                    );
                }
            }
        }
    }
}
