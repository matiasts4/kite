use super::*;
use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

fn bench_guard() -> std::sync::MutexGuard<'static, ()> {
    crate::terminal::bench_test_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[test]
fn test_classify_process_bucket_attribution() {
    assert_eq!(classify_process_bucket("kite-code.exe"), AttributionBucket::Platform);
    assert_eq!(classify_process_bucket("kite-core.exe"), AttributionBucket::Platform);
    assert_eq!(classify_process_bucket("msedgewebview2.exe"), AttributionBucket::Platform);
    assert_eq!(classify_process_bucket("conhost.exe"), AttributionBucket::PtyHost);
    assert_eq!(classify_process_bucket("OpenConsole.exe"), AttributionBucket::PtyHost);
    assert_eq!(classify_process_bucket("pwsh.exe"), AttributionBucket::Workload);
    assert_eq!(classify_process_bucket("cmd.exe"), AttributionBucket::Workload);
    assert_eq!(classify_process_bucket("node.exe"), AttributionBucket::Workload);
    assert_eq!(classify_process_bucket("cargo.exe"), AttributionBucket::Workload);
    assert_eq!(classify_process_bucket("rustc.exe"), AttributionBucket::Workload);
}

#[test]
fn test_webview_sub_breakdown() {
    let procs = vec![
        (100, 10, 45_000_000),
        (101, 100, 150_000_000),
        (102, 100, 35_000_000),
    ];
    let breakdown = compute_webview_breakdown(&procs, 10);
    assert_eq!(breakdown.host_private_bytes, 45_000_000);
    assert_eq!(breakdown.renderer_private_bytes, 150_000_000);
    assert_eq!(breakdown.gpu_private_bytes, 35_000_000);
}

#[test]
fn test_terminal_bench_sample_schema_and_serialization() {
    let sample = TerminalBenchSample {
        timestamp_unix_ms: 1700000000000,
        scenario_id: "E1-idle".to_string(),
        terminal_count: 2,
        elapsed_sec: 15,
        buckets: BucketsSample {
            platform: BucketMemorySample {
                process_count: 4,
                working_set_bytes: 450_000_000,
                private_bytes: 280_000_000,
                cpu_percent: 0.15,
            },
            pty_host: BucketMemorySample {
                process_count: 2,
                working_set_bytes: 32_000_000,
                private_bytes: 16_000_000,
                cpu_percent: 0.02,
            },
            workload: BucketMemorySample {
                process_count: 2,
                working_set_bytes: 85_000_000,
                private_bytes: 45_000_000,
                cpu_percent: 0.05,
            },
        },
        webview_sub_breakdown: WebviewSubBreakdown {
            host_private_bytes: 70_000_000,
            renderer_private_bytes: 160_000_000,
            gpu_private_bytes: 50_000_000,
        },
        data_plane: TerminalDataPlaneCounters {
            active_terminals: 2,
            live_visible_terminals: 2,
            pty_bytes_read_per_sec: 0,
            vt_feed_calls_per_sec: 0,
            vt_feed_duration_us_p95: 0.0,
            activity_events_emitted_per_sec: 0,
            snapshot_polls_per_sec: 0,
            snapshot_payload_bytes_per_sec: 0,
            dirty_rows_painted_per_sec: 0,
            frame_paint_us_p50: 0.0,
            frame_paint_us_p95: 0.0,
            frame_paint_us_p99: 0.0,
            input_to_paint_ms_p95: 0.0,
        },
    };

    let json_str = serde_json::to_string(&sample).expect("serialize sample");
    let val: Value = serde_json::from_str(&json_str).expect("parse json");

    assert_eq!(val["scenarioId"], "E1-idle");
    assert_eq!(val["terminalCount"], 2);
    assert_eq!(val["buckets"]["platform"]["workingSetBytes"], 450_000_000);
    assert_eq!(val["buckets"]["ptyHost"]["workingSetBytes"], 32_000_000);
    assert_eq!(val["buckets"]["workload"]["workingSetBytes"], 85_000_000);
    assert_eq!(val["webviewSubBreakdown"]["rendererPrivateBytes"], 160_000_000);
    assert_eq!(val["dataPlane"]["activeTerminals"], 2);
}

#[test]
fn test_classify_process_bucket_with_lineage() {
    // Shells, agents and build tools inside a terminal tree are workload.
    assert_eq!(
        classify_process_bucket_with_lineage("pwsh.exe", true),
        AttributionBucket::Workload
    );
    assert_eq!(
        classify_process_bucket_with_lineage("node.exe", true),
        AttributionBucket::Workload
    );
    assert_eq!(
        classify_process_bucket_with_lineage("cargo.exe", true),
        AttributionBucket::Workload
    );
    // Console hosts attached to a PTY session are the PTY host layer.
    assert_eq!(
        classify_process_bucket_with_lineage("conhost.exe", true),
        AttributionBucket::PtyHost
    );
    assert_eq!(
        classify_process_bucket_with_lineage("OpenConsole.exe", true),
        AttributionBucket::PtyHost
    );
    // Kite and WebView2 processes outside any terminal lineage are platform.
    assert_eq!(
        classify_process_bucket_with_lineage("kite-code.exe", false),
        AttributionBucket::Platform
    );
    assert_eq!(
        classify_process_bucket_with_lineage("msedgewebview2.exe", false),
        AttributionBucket::Platform
    );
}

#[cfg(target_os = "windows")]
#[test]
fn test_terminal_root_ancestor_walk() {
    let mut parent_map: HashMap<u32, u32> = HashMap::new();
    parent_map.insert(100, 2); // terminal root shell, child of the host
    parent_map.insert(101, 100); // agent process inside that terminal
    parent_map.insert(102, 101); // build tool spawned by the agent
    parent_map.insert(103, 2); // WebView helper, child of the host only
    let terminal_roots: HashSet<u32> = [100u32].into_iter().collect();

    assert!(win_metrics::has_terminal_root_ancestor(
        100,
        2,
        &parent_map,
        &terminal_roots
    ));
    assert!(win_metrics::has_terminal_root_ancestor(
        102,
        2,
        &parent_map,
        &terminal_roots
    ));
    assert!(!win_metrics::has_terminal_root_ancestor(
        103,
        2,
        &parent_map,
        &terminal_roots
    ));
    assert!(!win_metrics::has_terminal_root_ancestor(
        2,
        2,
        &parent_map,
        &terminal_roots
    ));
}

#[cfg(target_os = "windows")]
#[test]
fn test_acp_and_daemon_descendant_mcp_classification() {
    // Tree:
    //   1 (kite-code.exe)
    //     ├── 200 (agy.exe) -> 201 (cmd.exe) -> 202 (node.exe, codegraph)
    //     │                 -> 203 (powershell.exe, shell tool)
    //     │                 -> 204 (kite.exe, mcp-proxy)
    //     └── 50 (kite-code.exe --daemon) -> 51 (engram.exe)
    //                                     -> 52 (node.exe)
    //                                     -> 53 (pwsh.exe)
    let root_pid = 1;
    let daemon_pid = 50;
    let mut parent_map = HashMap::new();
    parent_map.insert(200, 1);
    parent_map.insert(201, 200);
    parent_map.insert(202, 201);
    parent_map.insert(203, 200);
    parent_map.insert(204, 200);
    parent_map.insert(50, 0);
    parent_map.insert(51, 50);
    parent_map.insert(52, 50);
    parent_map.insert(53, 50);

    let mut proc_names = HashMap::new();
    proc_names.insert(1, "kite-code.exe");
    proc_names.insert(200, "agy.exe");
    proc_names.insert(201, "cmd.exe");
    proc_names.insert(202, "node.exe");
    proc_names.insert(203, "powershell.exe");
    proc_names.insert(204, "kite.exe");
    proc_names.insert(50, "kite-code.exe");
    proc_names.insert(51, "engram.exe");
    proc_names.insert(52, "node.exe");
    proc_names.insert(53, "pwsh.exe");

    let has_agent = |pid: u32| {
        win_metrics::has_ancestor_matching(pid, root_pid, &parent_map, &proc_names, |_, name| {
            win_process::is_agent_core_name(name)
        })
    };
    let has_daemon = |pid: u32| {
        win_metrics::has_ancestor_matching(pid, root_pid, &parent_map, &proc_names, |p, _| {
            p == daemon_pid
        })
    };

    // agy.exe itself is "agent" (not its own descendant)
    assert!(!has_agent(200));
    assert_eq!(
        win_metrics::classify_unmatched_process_role("agy.exe", has_agent(200), has_daemon(200)),
        "agent"
    );

    // agy.exe -> cmd.exe -> node.exe (codegraph) => "mcp"
    assert!(has_agent(201));
    assert_eq!(
        win_metrics::classify_unmatched_process_role("cmd.exe", has_agent(201), has_daemon(201)),
        "mcp"
    );
    assert!(has_agent(202));
    assert_eq!(
        win_metrics::classify_unmatched_process_role("node.exe", has_agent(202), has_daemon(202)),
        "mcp"
    );

    // agy.exe -> kite.exe (mcp-proxy) => "mcp"
    assert!(has_agent(204));
    assert_eq!(
        win_metrics::classify_unmatched_process_role("kite.exe", has_agent(204), has_daemon(204)),
        "mcp"
    );

    // agy.exe -> powershell.exe stays "terminal"
    assert_eq!(
        win_metrics::classify_unmatched_process_role(
            "powershell.exe",
            has_agent(203),
            has_daemon(203)
        ),
        "terminal"
    );

    // kite-code --daemon -> engram.exe / node.exe => "mcp"; pwsh.exe => "terminal"
    assert!(has_daemon(51));
    assert_eq!(
        win_metrics::classify_unmatched_process_role("engram.exe", has_agent(51), has_daemon(51)),
        "mcp"
    );
    assert!(has_daemon(52));
    assert_eq!(
        win_metrics::classify_unmatched_process_role("node.exe", has_agent(52), has_daemon(52)),
        "mcp"
    );
    assert_eq!(
        win_metrics::classify_unmatched_process_role("pwsh.exe", has_agent(53), has_daemon(53)),
        "terminal"
    );

    // Unrelated node.exe directly under root_pid stays "terminal"
    assert_eq!(
        win_metrics::classify_unmatched_process_role("node.exe", false, false),
        "terminal"
    );
}

#[test]
fn test_bench_gate_controls_counters_and_snapshot_poll_flag() {
    let _guard = bench_guard();

    crate::terminal::set_bench_active(false);
    crate::terminal::bench_reset_counters();
    crate::terminal::bench_record_pty_bytes(1024);
    crate::terminal::bench_record_vt_feed(200);
    crate::terminal::bench_record_activity_event();
    crate::terminal::bench_record_snapshot_poll(512);

    let idle = crate::terminal::get_terminal_data_plane_snapshot();
    assert_eq!(idle.pty_bytes_read_total, 0);
    assert_eq!(idle.vt_feed_calls_total, 0);
    assert_eq!(idle.activity_events_emitted_total, 0);
    assert_eq!(idle.snapshot_polls_total, 0);
    assert_eq!(idle.snapshot_payload_bytes_total, 0);

    // An inactive poll still teaches the frontend that benchmarking is off.
    let idle_poll = crate::terminal::poll_terminal_snapshot_sync(serde_json::json!({
        "sessionId": "bench-missing-session",
        "sinceSeq": 7
    }));
    assert_eq!(idle_poll["kind"], "unchanged");
    assert_eq!(idle_poll["seq"], 7);
    assert_eq!(idle_poll["benchmarkActive"], false);

    crate::terminal::set_bench_active(true);
    crate::terminal::bench_record_pty_bytes(1024);
    crate::terminal::bench_record_vt_feed(200);
    crate::terminal::bench_record_activity_event();
    let active_poll = crate::terminal::poll_terminal_snapshot_sync(serde_json::json!({
        "sessionId": "bench-missing-session",
        "sinceSeq": 9
    }));
    assert_eq!(active_poll["benchmarkActive"], true);

    let active = crate::terminal::get_terminal_data_plane_snapshot();
    assert_eq!(active.pty_bytes_read_total, 1024);
    assert_eq!(active.vt_feed_calls_total, 1);
    assert_eq!(active.vt_feed_duration_us_p95, 200.0);
    assert_eq!(active.activity_events_emitted_total, 1);
    assert_eq!(active.snapshot_polls_total, 1);
    assert_eq!(active.snapshot_payload_bytes_total, 64);

    crate::terminal::bench_reset_counters();
    let reset = crate::terminal::get_terminal_data_plane_snapshot();
    assert_eq!(reset.pty_bytes_read_total, 0);
    assert_eq!(reset.vt_feed_calls_total, 0);
    assert_eq!(reset.vt_feed_duration_us_p95, 0.0);
    assert_eq!(reset.activity_events_emitted_total, 0);
    assert_eq!(reset.snapshot_polls_total, 0);
    assert_eq!(reset.snapshot_payload_bytes_total, 0);

    crate::terminal::set_bench_active(false);
}

#[test]
fn test_snapshot_payload_flag_is_attached_to_snapshot_kind() {
    let snapshot = serde_json::json!({
        "kind": "snapshot",
        "seq": 12,
        "snapshot": { "seq": 12 }
    });
    let flagged = crate::terminal::attach_benchmark_active(snapshot, true);
    assert_eq!(flagged["kind"], "snapshot");
    assert_eq!(flagged["seq"], 12);
    assert_eq!(flagged["benchmarkActive"], true);
}

#[test]
fn test_benchmark_start_stop_lifecycle() {
    let _guard = bench_guard();

    start_benchmark_internal(None, Some("E2-spinners".to_string()));
    {
        let st = benchmark_state().lock().unwrap();
        assert!(st.active);
        assert_eq!(st.scenario_id, "E2-spinners");
    }
    assert!(crate::terminal::is_bench_active());
    stop_benchmark_internal();
    {
        let st = benchmark_state().lock().unwrap();
        assert!(!st.active);
    }
    assert!(!crate::terminal::is_bench_active());
}

#[test]
fn test_benchmark_start_resets_counters_and_cpu_state() {
    let _guard = bench_guard();

    crate::terminal::set_bench_active(true);
    crate::terminal::bench_record_pty_bytes(4096);
    crate::terminal::bench_record_activity_event();
    assert!(crate::terminal::get_terminal_data_plane_snapshot().pty_bytes_read_total > 0);
    crate::terminal::set_bench_active(false);
    let _ = collect_benchmark_sample(Some("E1-idle"), Some(1), Some(1));
    assert!(bench_cpu_state().lock().unwrap().last_sample_at.is_some());

    start_benchmark_internal(None, Some("E3-agents".to_string()));
    let first_generation = benchmark_state().lock().unwrap().generation;

    let plane = crate::terminal::get_terminal_data_plane_snapshot();
    assert_eq!(plane.pty_bytes_read_total, 0);
    assert_eq!(plane.activity_events_emitted_total, 0);
    assert!(bench_cpu_state().lock().unwrap().last_sample_at.is_none());

    stop_benchmark_internal();
    start_benchmark_internal(None, Some("E3-agents".to_string()));
    let second_generation = benchmark_state().lock().unwrap().generation;
    assert!(second_generation > first_generation);
    stop_benchmark_internal();
}

#[test]
fn test_bench_cpu_state_is_not_primed_by_ui_snapshot() {
    let _guard = bench_guard();

    *cpu_state().lock().unwrap_or_else(|e| e.into_inner()) = CpuSampleState::new();
    *bench_cpu_state().lock().unwrap_or_else(|e| e.into_inner()) = CpuSampleState::new();

    let _ = get_system_metrics_sync(None);
    assert!(cpu_state().lock().unwrap().last_sample_at.is_some());
    assert!(bench_cpu_state().lock().unwrap().last_sample_at.is_none());
}

#[test]
fn test_collect_benchmark_sample_structure() {
    let _guard = bench_guard();

    let sample = collect_benchmark_sample(Some("E1-idle"), Some(10), Some(2));
    assert_eq!(sample.scenario_id, "E1-idle");
    assert_eq!(sample.elapsed_sec, 10);
    assert_eq!(sample.terminal_count, 2);
    assert!(sample.buckets.platform.process_count >= 1);
}

#[test]
fn test_stale_frontend_metrics_are_reported_as_zero() {
    let _guard = bench_guard();

    update_frontend_metrics(123, 10.0, 20.0, 30.0, 4.0);
    let fresh = collect_benchmark_sample(Some("E1-idle"), Some(1), Some(1));
    assert_eq!(fresh.data_plane.dirty_rows_painted_per_sec, 123);
    assert_eq!(fresh.data_plane.frame_paint_us_p50, 10.0);
    assert_eq!(fresh.data_plane.frame_paint_us_p95, 20.0);
    assert_eq!(fresh.data_plane.frame_paint_us_p99, 30.0);
    assert_eq!(fresh.data_plane.input_to_paint_ms_p95, 4.0);

    if let Ok(mut state) = frontend_metrics().lock() {
        state.last_reported_at = Some(Instant::now() - Duration::from_secs(10));
    }

    let stale = collect_benchmark_sample(Some("E1-idle"), Some(1), Some(1));
    assert_eq!(stale.data_plane.dirty_rows_painted_per_sec, 0);
    assert_eq!(stale.data_plane.frame_paint_us_p50, 0.0);
    assert_eq!(stale.data_plane.frame_paint_us_p95, 0.0);
    assert_eq!(stale.data_plane.frame_paint_us_p99, 0.0);
    assert_eq!(stale.data_plane.input_to_paint_ms_p95, 0.0);
}

#[test]
fn test_linux_parse_meminfo_and_fallback() {
    let raw = "\
MemTotal:       16000000 kB
MemFree:         2000000 kB
MemAvailable:    8000000 kB
Buffers:          500000 kB
Cached:          3000000 kB
";
    let info = linux_metrics::parse_meminfo(raw).expect("meminfo should parse");
    assert_eq!(info.total_bytes, 16_000_000 * 1024);
    assert_eq!(info.available_bytes, 8_000_000 * 1024);
    assert_eq!(info.used_bytes, 8_000_000 * 1024);

    let fallback_raw = "\
MemTotal:       10000 kB
MemFree:         1000 kB
Buffers:          500 kB
Cached:          2500 kB
";
    let fb = linux_metrics::parse_meminfo(fallback_raw).expect("fallback should parse");
    assert_eq!(fb.total_bytes, 10_000 * 1024);
    assert_eq!(fb.available_bytes, 4_000 * 1024);
    assert_eq!(fb.used_bytes, 6_000 * 1024);

    assert!(linux_metrics::parse_meminfo("MemFree: 100 kB\n").is_none());
}

#[test]
fn test_linux_parse_proc_stat_and_pid_stat_with_parens() {
    let stat_raw = "\
cpu  1000 200 300 8000 500 0 0 0 0 0
cpu0 500 100 150 4000 250 0 0 0 0 0
";
    let cpu = linux_metrics::parse_proc_stat_cpu(stat_raw).expect("cpu line should parse");
    assert_eq!(cpu.idle, 8500);
    assert_eq!(cpu.total, 10000);

    let pid_raw = "4321 (Web Content (GPU)) S 1000 1000 1000 0 -1 4194304 10 0 0 0 120 30 0 0 20 0 1 0 12345 1000 100";
    let (ppid, ticks, comm) =
        linux_metrics::parse_proc_pid_stat(pid_raw).expect("pid stat should parse");
    assert_eq!(ppid, 1000);
    assert_eq!(ticks, 150);
    assert_eq!(comm, "Web Content (GPU)");
}

#[test]
fn test_linux_parse_status_rss_and_df_posix() {
    let status_raw = "\
Name:\tkite-code
VmRSS:\t   20480 kB
RssAnon:\t   12288 kB
";
    assert_eq!(
        linux_metrics::parse_proc_pid_status_rss_bytes(status_raw),
        (20480 * 1024, 12288 * 1024)
    );

    let status_no_anon = "VmRSS:\t 4096 kB\n";
    assert_eq!(
        linux_metrics::parse_proc_pid_status_rss_bytes(status_no_anon),
        (4096 * 1024, 4096 * 1024)
    );

    let df_raw = "\
Filesystem     1024-blocks      Used Available Capacity Mounted on
/dev/nvme0n1p2   100000000  40000000  60000000      40% /
";
    let (mount, total, used, avail) =
        linux_metrics::parse_df_posix_output(df_raw).expect("df should parse");
    assert_eq!(mount, "/");
    assert_eq!(total, 100_000_000 * 1024);
    assert_eq!(used, 40_000_000 * 1024);
    assert_eq!(avail, 60_000_000 * 1024);
}

#[test]
fn test_linux_scoped_process_tree_cycle_safe() {
    let entries = vec![
        linux_metrics::ScopedProcEntry {
            pid: 10,
            ppid: 1,
            comm: "kite-code".to_string(),
            cmdline: "kite-code".to_string(),
            rss_bytes: 100,
            private_bytes: 80,
            cpu_ticks: 10,
        },
        linux_metrics::ScopedProcEntry {
            pid: 20,
            ppid: 10,
            comm: "bash".to_string(),
            cmdline: "bash".to_string(),
            rss_bytes: 50,
            private_bytes: 40,
            cpu_ticks: 5,
        },
        // Cycle between 30 and 31 under extra_root 30
        linux_metrics::ScopedProcEntry {
            pid: 30,
            ppid: 31,
            comm: "node".to_string(),
            cmdline: "node mcp".to_string(),
            rss_bytes: 60,
            private_bytes: 50,
            cpu_ticks: 8,
        },
        linux_metrics::ScopedProcEntry {
            pid: 31,
            ppid: 30,
            comm: "claude".to_string(),
            cmdline: "claude".to_string(),
            rss_bytes: 70,
            private_bytes: 60,
            cpu_ticks: 9,
        },
        // Unrelated OS process
        linux_metrics::ScopedProcEntry {
            pid: 999,
            ppid: 1,
            comm: "systemd".to_string(),
            cmdline: "/sbin/init".to_string(),
            rss_bytes: 200,
            private_bytes: 150,
            cpu_ticks: 50,
        },
    ];

    let tree = linux_metrics::build_scoped_process_tree(10, &[30], &entries);
    let pids: HashSet<u32> = tree.iter().map(|e| e.pid).collect();
    assert_eq!(pids, HashSet::from([10, 20, 30, 31]));
    assert!(!pids.contains(&999));
}

#[test]
fn test_linux_compute_cpu_delta_and_snapshot_invariants() {
    let mut state = CpuSampleState::new();
    let mut ticks1 = HashMap::new();
    ticks1.insert(10, 100);
    ticks1.insert(20, 50);

    let _ = linux_metrics::compute_cpu_delta_percent(
        &mut state,
        linux_metrics::ProcCpuTicks {
            idle: 1000,
            total: 2000,
        },
        &ticks1,
        4,
    );

    let mut ticks2 = HashMap::new();
    ticks2.insert(10, 200);
    ticks2.insert(20, 150);
    let (sys_pct, app_pct) = linux_metrics::compute_cpu_delta_percent(
        &mut state,
        linux_metrics::ProcCpuTicks {
            idle: 1500,
            total: 3000,
        },
        &ticks2,
        4,
    );
    assert!((sys_pct - 50.0).abs() < 0.2);
    assert!((app_pct - 20.0).abs() < 0.2);
    assert!((0.0..=100.0).contains(&sys_pct));
    assert!((0.0..=100.0).contains(&app_pct));

    let tree = vec![
        linux_metrics::ScopedProcEntry {
            pid: 10,
            ppid: 1,
            comm: "kite-code".to_string(),
            cmdline: "kite-code".to_string(),
            rss_bytes: 120_000_000,
            private_bytes: 90_000_000,
            cpu_ticks: 200,
        },
        linux_metrics::ScopedProcEntry {
            pid: 11,
            ppid: 10,
            comm: "WebKitWebProcess".to_string(),
            cmdline: "WebKitWebProcess".to_string(),
            rss_bytes: 220_000_000,
            private_bytes: 180_000_000,
            cpu_ticks: 150,
        },
        linux_metrics::ScopedProcEntry {
            pid: 20,
            ppid: 10,
            comm: "bash".to_string(),
            cmdline: "bash".to_string(),
            rss_bytes: 30_000_000,
            private_bytes: 20_000_000,
            cpu_ticks: 40,
        },
        linux_metrics::ScopedProcEntry {
            pid: 21,
            ppid: 20,
            comm: "node".to_string(),
            cmdline: "node mcp-server".to_string(),
            rss_bytes: 80_000_000,
            private_bytes: 60_000_000,
            cpu_ticks: 60,
        },
        linux_metrics::ScopedProcEntry {
            pid: 22,
            ppid: 20,
            comm: "cargo".to_string(),
            cmdline: "cargo check".to_string(),
            rss_bytes: 150_000_000,
            private_bytes: 110_000_000,
            cpu_ticks: 300,
        },
    ];
    let terminals = vec![linux_metrics::LinuxTerminalMeta {
        session_id: "s-1".to_string(),
        title: "Terminal (bash)".to_string(),
        engine: "bash".to_string(),
        workspace_id: Some("ws-1".to_string()),
        is_agent: false,
        root_pid: 20,
    }];

    let snap = linux_metrics::assemble_linux_snapshot(
        10,
        42,
        linux_metrics::ProcMemInfo {
            total_bytes: 10_000_000_000,
            available_bytes: 1_500_000_000,
            used_bytes: 8_500_000_000,
        },
        sys_pct,
        app_pct,
        4,
        "4-Core (x86_64)",
        ("/", 100_000_000_000, 40_000_000_000, 60_000_000_000),
        12_345,
        &tree,
        &terminals,
    );

    assert_eq!(snap["memory"]["pressure"], "elevated");
    let app_total = snap["memory"]["appTotalBytes"].as_u64().unwrap();
    assert_eq!(app_total, 90_000_000 + 180_000_000 + 20_000_000 + 60_000_000 + 110_000_000);
    let breakdown = snap["runtime"]["breakdown"].as_array().unwrap();
    let sum: u64 = breakdown
        .iter()
        .map(|g| g["memoryBytes"].as_u64().unwrap_or(0))
        .sum();
    assert_eq!(sum, app_total);

    for g in breakdown {
        let lbl = g["label"].as_str().unwrap();
        assert!(!lbl.contains("Núcleo") && !lbl.contains("Motor") && !lbl.contains("Terminales"));
    }
}

#[test]
fn test_diagnostics_recorder_cap_prune_and_summarize() {
    let dir = std::env::temp_dir().join(format!(
        "kite-diag-test-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();

    // Seed 12 old diagnostics files; KEEP_FILES = 10 -> should prune down to 9 before creating new one.
    for i in 0..12 {
        let p = dir.join(format!("diagnostics-100000{i:02}-1.jsonl"));
        std::fs::write(&p, "{}\n").unwrap();
    }

    let mut rec = diagnostics::DiagnosticsRecorder::with_limits(&dir, "test-run", 600, 10)
        .expect("create recorder");

    let remaining = std::fs::read_dir(&dir)
        .unwrap()
        .filter_map(Result::ok)
        .filter(|e| {
            e.file_name()
                .to_string_lossy()
                .starts_with("diagnostics-")
        })
        .count();
    assert_eq!(remaining, 10);

    let s1 = diagnostics::DiagnosticsSample {
        timestamp_ms: 1000,
        app_cpu_pct: 12.5,
        system_cpu_pct: 35.0,
        app_rss_bytes: 200_000_000,
        system_used_bytes: 4_000_000_000,
        active_terminals: 1,
        processes: vec![
            diagnostics::DiagnosticsProcessSample {
                pid: 10,
                name: "kite-code".to_string(),
                category: "core".to_string(),
                rss_bytes: 120_000_000,
                cpu_pct: 5.0,
            },
            diagnostics::DiagnosticsProcessSample {
                pid: 20,
                name: "rustc".to_string(),
                category: "build".to_string(),
                rss_bytes: 80_000_000,
                cpu_pct: 45.0,
            },
        ],
    };
    assert!(rec.record_sample(&s1).unwrap());

    // Keep recording until capped by 600-byte limit
    let mut hit_cap = false;
    for i in 1..10 {
        let mut s = s1.clone();
        s.timestamp_ms = 1000 + i * 1000;
        if !rec.record_sample(&s).unwrap() {
            hit_cap = true;
            break;
        }
    }
    assert!(hit_cap);
    assert!(rec.written_bytes() <= 600);

    let raw = std::fs::read_to_string(rec.file_path()).unwrap();
    let report = diagnostics::summarize_diagnostics_jsonl(&raw);
    assert!(report.sample_count >= 1);
    assert_eq!(report.top_cpu_processes[0].name, "rustc");
    assert_eq!(report.top_rss_processes[0].name, "kite-code");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn test_crash_log_redaction_truncation_and_rotation() {
    let dir = std::env::temp_dir().join(format!(
        "kite-crash-test-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let long_msg = format!("/home/alice/secret/{}", "x".repeat(5000));
    let entry = diagnostics::format_crash_entry(
        &long_msg,
        Some("/home/alice/src/main.rs:42"),
        "at /home/alice/bin/kite",
        Some("/home/alice"),
    );
    assert!(!entry.contains("/home/alice"));
    assert!(entry.contains("~/src/main.rs:42"));
    assert!(entry.len() < 4500);

    // Trigger rotation over 512 KiB
    let big_entry = "A".repeat(300 * 1024);
    diagnostics::append_crash_log(&dir, &big_entry).unwrap();
    diagnostics::append_crash_log(&dir, &big_entry).unwrap();

    assert!(dir.join("crash.log").exists());
    assert!(dir.join("crash.old.log").exists());

    let _ = std::fs::remove_dir_all(&dir);
}
