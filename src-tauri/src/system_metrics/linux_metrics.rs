#[cfg(not(target_os = "windows"))]
use super::sampler::{cpu_state, measure_app_cache_bytes};
use super::sampler::{now_ms, CpuSampleState};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
#[cfg(not(target_os = "windows"))]
use std::sync::{Mutex, OnceLock};
#[cfg(not(target_os = "windows"))]
use std::time::Duration;
use std::time::Instant;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProcMemInfo {
    pub total_bytes: u64,
    pub available_bytes: u64,
    pub used_bytes: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProcCpuTicks {
    pub idle: u64,
    pub total: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcPidInfo {
    pub ppid: u32,
    pub cpu_ticks: u64,
    pub comm: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScopedProcEntry {
    pub pid: u32,
    pub ppid: u32,
    pub comm: String,
    pub cmdline: String,
    pub rss_bytes: u64,
    pub private_bytes: u64,
    pub cpu_ticks: u64,
}

#[derive(Debug, Clone)]
pub struct LinuxTerminalMeta {
    pub session_id: String,
    pub title: String,
    pub engine: String,
    pub workspace_id: Option<String>,
    pub is_agent: bool,
    pub root_pid: u32,
}

pub fn parse_meminfo(raw: &str) -> Option<ProcMemInfo> {
    let (mut total_kb, mut avail_kb) = (None, None);
    let (mut free_kb, mut buf_kb, mut cached_kb) = (0u64, 0u64, 0u64);
    for line in raw.lines() {
        let Some((key, rest)) = line.split_once(':') else { continue };
        let Some(kb) = rest.split_whitespace().next().and_then(|s| s.parse::<u64>().ok()) else {
            continue;
        };
        match key.trim() {
            "MemTotal" => total_kb = Some(kb),
            "MemAvailable" => avail_kb = Some(kb),
            "MemFree" => free_kb = kb,
            "Buffers" => buf_kb = kb,
            "Cached" => cached_kb = kb,
            _ => {}
        }
    }
    let total = total_kb.filter(|&v| v > 0)?;
    let avail = avail_kb.unwrap_or_else(|| free_kb.saturating_add(buf_kb).saturating_add(cached_kb)).min(total);
    let total_bytes = total.saturating_mul(1024);
    let available_bytes = avail.saturating_mul(1024);
    Some(ProcMemInfo { total_bytes, available_bytes, used_bytes: total_bytes.saturating_sub(available_bytes) })
}

pub fn parse_proc_stat_cpu(raw: &str) -> Option<ProcCpuTicks> {
    for line in raw.lines() {
        if let Some(rest) = line.trim_start().strip_prefix("cpu") {
            if !rest.starts_with(char::is_whitespace) {
                continue;
            }
            let nums: Vec<u64> = rest.split_whitespace().filter_map(|s| s.parse::<u64>().ok()).collect();
            if nums.len() < 4 {
                return None;
            }
            let idle = nums[3].saturating_add(nums.get(4).copied().unwrap_or(0));
            let total = nums.iter().copied().fold(0u64, u64::saturating_add);
            return Some(ProcCpuTicks { idle, total });
        }
    }
    None
}

pub fn parse_proc_pid_stat(raw: &str) -> Option<(u32, u64, String)> {
    let lparen = raw.find('(')?;
    let rparen = raw.rfind(')')?;
    if rparen <= lparen {
        return None;
    }
    let comm = raw[lparen + 1..rparen].to_string();
    let fields: Vec<&str> = raw[rparen + 1..].trim_start().split_whitespace().collect();
    // After ')': [0]=state, [1]=ppid, ..., [11]=utime, [12]=stime
    if fields.len() <= 12 {
        return None;
    }
    let ppid = fields[1].parse::<u32>().ok()?;
    let utime = fields[11].parse::<u64>().ok()?;
    let stime = fields[12].parse::<u64>().ok()?;
    Some((ppid, utime.saturating_add(stime), comm))
}

pub fn parse_proc_pid_status_rss_bytes(raw: &str) -> (u64, u64) {
    let (mut vm_rss, mut rss_anon) = (0u64, None);
    for line in raw.lines() {
        let Some((key, rest)) = line.split_once(':') else { continue };
        let Some(kb) = rest.split_whitespace().next().and_then(|s| s.parse::<u64>().ok()) else {
            continue;
        };
        match key.trim() {
            "VmRSS" => vm_rss = kb.saturating_mul(1024),
            "RssAnon" => rss_anon = Some(kb.saturating_mul(1024)),
            _ => {}
        }
    }
    (vm_rss, rss_anon.unwrap_or(vm_rss))
}

pub fn parse_df_posix_output(raw: &str) -> Option<(String, u64, u64, u64)> {
    let mut lines = raw.lines().map(str::trim).filter(|l| !l.is_empty()).skip(1);
    let mut cols: Vec<&str> = lines.next()?.split_whitespace().collect();
    if cols.len() < 6 {
        if let Some(next_line) = lines.next() {
            cols.extend(next_line.split_whitespace());
        }
    }
    if cols.len() < 6 {
        return None;
    }
    let total = cols[1].parse::<u64>().ok()?.saturating_mul(1024);
    let used = cols[2].parse::<u64>().ok()?.saturating_mul(1024);
    let avail = cols[3].parse::<u64>().ok()?.saturating_mul(1024);
    Some((cols[5..].join(" "), total, used, avail))
}

pub fn classify_process_category(pid: u32, root_pid: u32, comm: &str, cmdline: &str) -> &'static str {
    if pid == root_pid {
        return "core";
    }
    let (comm_l, cmd_l) = (comm.to_lowercase(), cmdline.to_lowercase());
    let has_any = |needles: &[&str]| needles.iter().any(|n| comm_l.contains(n) || cmd_l.contains(n));

    if has_any(&["webkit", "webview", "chromium", "electron"]) {
        "webview"
    } else if has_any(&["engram", "codegraph", "mcp", "kite-tasks"]) {
        "mcp"
    } else if has_any(&["kite-core", "kite-code"]) {
        "core"
    } else if has_any(&["claude", "codex", "gemini", "aider", "goose", "opencode", "agy", "copilot"]) {
        "agents"
    } else if ["rustc", "cargo", "clang", "gcc", "cc1", "ld", "lld", "esbuild", "tsc", "webpack", "vite", "cmake", "ninja", "make", "pnpm", "npm", "yarn", "bun"]
        .iter()
        .any(|n| comm_l.contains(n))
    {
        "build"
    } else {
        "terminals"
    }
}

pub fn build_scoped_process_tree(
    root_pid: u32,
    extra_roots: &[u32],
    all_entries: &[ScopedProcEntry],
) -> Vec<ScopedProcEntry> {
    let mut pid_to_idx: HashMap<u32, usize> = HashMap::with_capacity(all_entries.len());
    let mut children: HashMap<u32, Vec<usize>> = HashMap::new();
    for (idx, entry) in all_entries.iter().enumerate() {
        pid_to_idx.insert(entry.pid, idx);
        children.entry(entry.ppid).or_default().push(idx);
    }

    let mut visited: HashSet<u32> = HashSet::new();
    let mut queue: VecDeque<u32> = VecDeque::new();
    let mut result: Vec<ScopedProcEntry> = Vec::new();
    if visited.insert(root_pid) {
        queue.push_back(root_pid);
    }
    for &extra in extra_roots {
        if extra > 0 && visited.insert(extra) {
            queue.push_back(extra);
        }
    }

    while let Some(pid) = queue.pop_front() {
        if let Some(&idx) = pid_to_idx.get(&pid) {
            result.push(all_entries[idx].clone());
        }
        if let Some(child_indices) = children.get(&pid) {
            for &cidx in child_indices {
                let cpid = all_entries[cidx].pid;
                if visited.insert(cpid) {
                    queue.push_back(cpid);
                }
            }
        }
    }
    result
}

pub fn compute_cpu_delta_percent(
    prev: &mut CpuSampleState,
    now_sys: ProcCpuTicks,
    proc_ticks: &HashMap<u32, u64>,
    _logical_cores: usize,
) -> (f64, f64) {
    if prev.last_sample_at.is_none() {
        prev.last_sample_at = Some(Instant::now());
        prev.last_sys_idle = now_sys.idle;
        prev.last_sys_user = now_sys.total;
        prev.last_proc_times = proc_ticks.clone();
        return (prev.last_sys_cpu_pct.clamp(0.0, 100.0), prev.last_app_cpu_pct.clamp(0.0, 100.0));
    }
    let total_delta = now_sys.total.saturating_sub(prev.last_sys_user);
    let idle_delta = now_sys.idle.saturating_sub(prev.last_sys_idle);
    if total_delta > 0 {
        let busy = total_delta.saturating_sub(idle_delta);
        prev.last_sys_cpu_pct = (((busy as f64 / total_delta as f64) * 100.0).clamp(0.0, 100.0) * 10.0).round() / 10.0;
        let proc_delta: u64 = proc_ticks
            .iter()
            .filter_map(|(pid, &t)| prev.last_proc_times.get(pid).map(|&pt| t.saturating_sub(pt)))
            .fold(0u64, u64::saturating_add);
        prev.last_app_cpu_pct = (((proc_delta as f64 / total_delta as f64) * 100.0).clamp(0.0, 100.0) * 10.0).round() / 10.0;
        prev.last_sample_at = Some(Instant::now());
        prev.last_sys_idle = now_sys.idle;
        prev.last_sys_user = now_sys.total;
        prev.last_proc_times = proc_ticks.clone();
    }
    (prev.last_sys_cpu_pct.clamp(0.0, 100.0), prev.last_app_cpu_pct.clamp(0.0, 100.0))
}

fn category_label(id: &str) -> &'static str {
    match id {
        "core" => "Kite Core Host",
        "webview" => "UI Engine (WebView / GPU)",
        "terminals" => "PTY Terminals",
        "mcp" => "MCP Servers",
        "agents" => "Coding Agents",
        "build" => "Build & Tooling",
        _ => "PTY Terminals",
    }
}

fn find_terminal_ancestor<'a>(
    start_pid: u32,
    root_pid: u32,
    parent_map: &HashMap<u32, u32>,
    term_by_root: &HashMap<u32, &'a LinuxTerminalMeta>,
) -> Option<&'a LinuxTerminalMeta> {
    let (mut curr, mut seen, mut depth) = (start_pid, HashSet::new(), 0usize);
    while curr != 0 && curr != root_pid && depth < 32 && seen.insert(curr) {
        if let Some(meta) = term_by_root.get(&curr) {
            return Some(*meta);
        }
        curr = parent_map.get(&curr).copied().unwrap_or(0);
        depth += 1;
    }
    None
}

#[allow(clippy::too_many_arguments)]
pub fn assemble_linux_snapshot(
    root_pid: u32,
    uptime_seconds: u64,
    mem_info: ProcMemInfo,
    sys_cpu_pct: f64,
    app_cpu_pct: f64,
    logical_cores: usize,
    cpu_model: &str,
    disk: (&str, u64, u64, u64),
    app_cache_bytes: u64,
    tree: &[ScopedProcEntry],
    terminals: &[LinuxTerminalMeta],
) -> Value {
    let parent_map: HashMap<u32, u32> = tree.iter().map(|e| (e.pid, e.ppid)).collect();
    let term_by_root: HashMap<u32, &LinuxTerminalMeta> =
        terminals.iter().filter(|t| t.root_pid > 0).map(|t| (t.root_pid, t)).collect();

    let mut cat_mem: HashMap<&'static str, (u64, u64, u64, usize)> = HashMap::new();
    let mut detailed_processes: Vec<Value> = Vec::with_capacity(tree.len());
    let mut ws_acc: HashMap<String, (u64, u64, u64, usize, HashSet<String>)> = HashMap::new();
    let mut term_acc: HashMap<String, (u64, u64, u64, usize, u64, u64, u64)> = HashMap::new();

    for entry in tree {
        let effective_mem = if entry.private_bytes > 0 { entry.private_bytes } else { entry.rss_bytes };
        let cat = classify_process_category(entry.pid, root_pid, &entry.comm, &entry.cmdline);
        let slot = cat_mem.entry(cat).or_insert((0, 0, 0, 0));
        slot.0 = slot.0.saturating_add(effective_mem);
        slot.1 = slot.1.saturating_add(entry.private_bytes);
        slot.2 = slot.2.saturating_add(entry.rss_bytes);
        slot.3 += 1;

        let matched = find_terminal_ancestor(entry.pid, root_pid, &parent_map, &term_by_root);
        let session_id = matched.map(|t| t.session_id.clone());
        let workspace_id = matched.and_then(|t| t.workspace_id.clone());
        let engine = matched.map(|t| t.engine.clone());
        let is_agent = matched.map(|t| t.is_agent).unwrap_or(cat == "agents");

        if let Some(t) = matched {
            let ta = term_acc.entry(t.session_id.clone()).or_insert((0, 0, 0, 0, 0, 0, 0));
            ta.0 = ta.0.saturating_add(effective_mem);
            ta.1 = ta.1.saturating_add(entry.private_bytes);
            ta.2 = ta.2.saturating_add(entry.rss_bytes);
            ta.3 += 1;
            match cat {
                "agents" => ta.4 = ta.4.saturating_add(effective_mem),
                "mcp" => ta.5 = ta.5.saturating_add(effective_mem),
                _ => ta.6 = ta.6.saturating_add(effective_mem),
            }
            if let Some(ref ws) = t.workspace_id {
                let wa = ws_acc.entry(ws.clone()).or_insert_with(|| (0, 0, 0, 0, HashSet::new()));
                wa.0 = wa.0.saturating_add(effective_mem);
                wa.1 = wa.1.saturating_add(entry.private_bytes);
                wa.2 = wa.2.saturating_add(entry.rss_bytes);
                wa.3 += 1;
                wa.4.insert(t.session_id.clone());
            }
        }

        detailed_processes.push(json!({
            "pid": entry.pid, "parentPid": entry.ppid, "name": entry.comm,
            "label": format!("{} ({})", category_label(cat), entry.comm),
            "category": cat, "role": cat, "memoryBytes": effective_mem,
            "privateBytes": entry.private_bytes, "workingSetBytes": entry.rss_bytes,
            "sessionId": session_id, "workspaceId": workspace_id, "engine": engine,
            "isAgent": is_agent, "isOrphan": false,
        }));
    }
    detailed_processes.sort_by(|a, b| b["memoryBytes"].as_u64().unwrap_or(0).cmp(&a["memoryBytes"].as_u64().unwrap_or(0)));

    let get_cat = |id: &str| cat_mem.get(id).copied().unwrap_or((0, 0, 0, 0));
    let (core_m, core_p, core_w, _) = get_cat("core");
    let (web_m, web_p, web_w, _) = get_cat("webview");
    let (term_m, term_p, term_w, _) = get_cat("terminals");
    let (mcp_m, mcp_p, mcp_w, _) = get_cat("mcp");
    let (ag_m, ag_p, ag_w, _) = get_cat("agents");
    let (bld_m, bld_p, bld_w, _) = get_cat("build");

    let app_total_bytes = core_m.saturating_add(web_m).saturating_add(term_m).saturating_add(mcp_m).saturating_add(ag_m).saturating_add(bld_m);
    let app_private_bytes = core_p.saturating_add(web_p).saturating_add(term_p).saturating_add(mcp_p).saturating_add(ag_p).saturating_add(bld_p);
    let app_working_set_bytes = core_w.saturating_add(web_w).saturating_add(term_w).saturating_add(mcp_w).saturating_add(ag_w).saturating_add(bld_w);

    let breakdown: Vec<Value> = ["core", "webview", "terminals", "mcp", "agents", "build"]
        .into_iter()
        .filter_map(|id| {
            let (mem, priv_b, ws_b, cnt) = get_cat(id);
            (cnt > 0 || matches!(id, "core" | "webview" | "terminals")).then(|| json!({
                "id": id, "label": category_label(id), "memoryBytes": mem,
                "privateBytes": priv_b, "workingSetBytes": ws_b, "processCount": cnt,
            }))
        })
        .collect();

    let pct = |num: u64, den: u64| if den > 0 { ((num as f64 / den as f64) * 1000.0).round() / 10.0 } else { 0.0 };
    let sys_usage_pct = pct(mem_info.used_bytes, mem_info.total_bytes);
    let app_share_pct = pct(app_total_bytes, mem_info.total_bytes);
    let pressure = if sys_usage_pct >= 92.0 { "critical" } else if sys_usage_pct >= 80.0 { "elevated" } else { "normal" };
    let (mount, disk_total, disk_used, disk_avail) = disk;

    let mut workspaces_list: Vec<Value> = ws_acc
        .into_iter()
        .map(|(ws_id, (mem, priv_b, ws_b, cnt, sids))| json!({
            "workspaceId": ws_id, "displayName": ws_id, "memoryBytes": mem,
            "privateBytes": priv_b, "workingSetBytes": ws_b, "processCount": cnt, "terminalCount": sids.len(),
        }))
        .collect();
    workspaces_list.sort_by(|a, b| b["memoryBytes"].as_u64().unwrap_or(0).cmp(&a["memoryBytes"].as_u64().unwrap_or(0)));

    let mut terminals_list: Vec<Value> = terminals
        .iter()
        .map(|t| {
            let (mem, priv_b, ws_b, cnt, ag_b, mp_b, sh_b) = term_acc.get(&t.session_id).copied().unwrap_or_default();
            json!({
                "sessionId": t.session_id, "title": t.title, "engine": t.engine,
                "workspaceId": t.workspace_id, "isAgent": t.is_agent, "rootPid": t.root_pid,
                "memoryBytes": mem, "privateBytes": priv_b, "workingSetBytes": ws_b,
                "processCount": cnt, "agentBytes": ag_b, "mcpBytes": mp_b, "shellBytes": sh_b,
            })
        })
        .collect();
    terminals_list.sort_by(|a, b| b["memoryBytes"].as_u64().unwrap_or(0).cmp(&a["memoryBytes"].as_u64().unwrap_or(0)));

    json!({
        "timestampMs": now_ms(), "pid": root_pid, "uptimeSeconds": uptime_seconds,
        "memory": {
            "appTotalBytes": app_total_bytes, "appPrivateBytes": app_private_bytes,
            "appWorkingSetBytes": app_working_set_bytes,
            "appCoreBytes": core_m.saturating_add(web_m), "appTerminalsBytes": term_m.saturating_add(bld_m),
            "appAgentsBytes": ag_m, "appMcpsBytes": mcp_m,
            "systemTotalBytes": mem_info.total_bytes, "systemUsedBytes": mem_info.used_bytes,
            "systemAvailableBytes": mem_info.available_bytes, "systemUsagePercent": sys_usage_pct,
            "appShareOfSystemPercent": app_share_pct, "pressure": pressure
        },
        "cpu": { "appUsagePercent": app_cpu_pct, "systemUsagePercent": sys_cpu_pct, "logicalCores": logical_cores, "model": cpu_model },
        "disk": { "mountPoint": mount, "totalBytes": disk_total, "usedBytes": disk_used, "availableBytes": disk_avail, "usagePercent": pct(disk_used, disk_total), "appCacheBytes": app_cache_bytes },
        "runtime": { "activeTerminals": terminals.len(), "processCount": tree.len(), "breakdown": breakdown, "processes": detailed_processes, "workspaces": workspaces_list, "terminals": terminals_list }
    })
}

#[cfg(not(target_os = "windows"))]
fn cached_disk_stats() -> (String, u64, u64, u64) {
    static DISK_CACHE: OnceLock<Mutex<Option<(Instant, (String, u64, u64, u64))>>> = OnceLock::new();
    let lock = DISK_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = lock.lock() {
        if let Some((at, ref stats)) = *guard {
            if at.elapsed() < Duration::from_secs(30) {
                return stats.clone();
            }
        }
    }
    let parsed = crate::hidden_exec::hidden_command("df")
        .args(["-kP", "/"])
        .output()
        .ok()
        .and_then(|out| out.status.success().then(|| parse_df_posix_output(&String::from_utf8_lossy(&out.stdout))).flatten())
        .unwrap_or_else(|| ("/".to_string(), 0, 0, 0));
    if let Ok(mut guard) = lock.lock() {
        *guard = Some((Instant::now(), parsed.clone()));
    }
    parsed
}

#[cfg(not(target_os = "windows"))]
pub fn collect_snapshot() -> Value {
    let root_pid = std::process::id();
    let logical_cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
    let mem_info = std::fs::read_to_string("/proc/meminfo").ok().and_then(|r| parse_meminfo(&r))
        .unwrap_or(ProcMemInfo { total_bytes: 0, available_bytes: 0, used_bytes: 0 });
    let now_sys_cpu = std::fs::read_to_string("/proc/stat").ok().and_then(|r| parse_proc_stat_cpu(&r))
        .unwrap_or(ProcCpuTicks { idle: 0, total: 0 });

    let mut terminals: Vec<LinuxTerminalMeta> = Vec::new();
    let mut extra_roots: Vec<u32> = crate::core_daemon::get_core_daemon_pid().into_iter().collect();
    if let Ok(terms) = crate::terminal::get_terminals().lock() {
        for (sid, inst) in terms.iter() {
            let ws_id = inst.workspace_id.lock().ok().and_then(|w| w.clone());
            let detected = inst.detected_agent_engine.lock().ok().and_then(|d| d.clone());
            let engine = detected.clone().unwrap_or_else(|| inst.engine.clone());
            let lower_eng = engine.to_lowercase();
            let is_agent = detected.is_some() || (!["bash", "zsh", "sh", "fish", "terminal"].contains(&lower_eng.as_str()) && !lower_eng.is_empty());
            let title = if is_agent { format!("Agent {engine}") } else { format!("Terminal ({engine})") };
            let cpid = inst.child.lock().ok().and_then(|c| c.process_id()).unwrap_or(0);
            if cpid > 0 {
                extra_roots.push(cpid);
            }
            terminals.push(LinuxTerminalMeta { session_id: sid.clone(), title, engine, workspace_id: ws_id, is_agent, root_pid: cpid });
        }
    }

    let mut skeleton = Vec::new();
    if let Ok(entries) = std::fs::read_dir("/proc") {
        for entry in entries.flatten() {
            let Some(pid) = entry.file_name().to_str().and_then(|s| s.parse::<u32>().ok()) else { continue };
            if let Ok(raw) = std::fs::read_to_string(entry.path().join("stat")) {
                if let Some((ppid, cpu_ticks, comm)) = parse_proc_pid_stat(&raw) {
                    skeleton.push(ScopedProcEntry { pid, ppid, comm, cmdline: String::new(), rss_bytes: 0, private_bytes: 0, cpu_ticks });
                }
            }
        }
    }

    let mut tree = build_scoped_process_tree(root_pid, &extra_roots, &skeleton);
    let mut proc_ticks = HashMap::with_capacity(tree.len());
    for entry in &mut tree {
        proc_ticks.insert(entry.pid, entry.cpu_ticks);
        if let Ok(raw_status) = std::fs::read_to_string(format!("/proc/{}/status", entry.pid)) {
            let (rss, priv_b) = parse_proc_pid_status_rss_bytes(&raw_status);
            entry.rss_bytes = rss;
            entry.private_bytes = priv_b;
        }
        if let Ok(bytes) = std::fs::read(format!("/proc/{}/cmdline", entry.pid)) {
            entry.cmdline = bytes.split(|&b| b == 0).filter(|s| !s.is_empty()).map(|s| String::from_utf8_lossy(s).into_owned()).collect::<Vec<_>>().join(" ");
        }
    }

    let (sys_cpu_pct, app_cpu_pct, uptime_secs) = {
        let mut st = cpu_state().lock().unwrap_or_else(|e| e.into_inner());
        let (sys_p, app_p) = compute_cpu_delta_percent(&mut st, now_sys_cpu, &proc_ticks, logical_cores);
        (sys_p, app_p, st.started_at.elapsed().as_secs())
    };
    let disk = cached_disk_stats();
    let cpu_model = format!("{}-Core ({})", logical_cores, std::env::consts::ARCH);
    assemble_linux_snapshot(root_pid, uptime_secs, mem_info, sys_cpu_pct, app_cpu_pct, logical_cores, &cpu_model, (&disk.0, disk.1, disk.2, disk.3), measure_app_cache_bytes(), &tree, &terminals)
}
