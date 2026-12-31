//! OS-enforced Job Object RAM ceilings and host memory pressure probes.
//!
//! On Windows, attaches subprocess trees to a Win32 Job Object configured with
//! `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_JOB_MEMORY` so
//! runaway verification pools (Node/Vitest/tsc/Cargo) cannot exceed a hard
//! kernel commit ceiling or leak surviving descendants.

use std::io;
use std::sync::atomic::{AtomicU64, Ordering};

/// Environment variable overriding the default verification Job Object memory cap (in MiB).
pub const ENV_VERIFY_MAX_RAM_MB: &str = "KITE_VERIFY_MAX_RAM_MB";

/// Internal per-child Job Object memory cap env var honored by `kite_exec` helpers (in MiB).
pub const ENV_EXEC_JOB_MEMORY_MB: &str = "KITE_EXEC_JOB_MEMORY_MB";

/// Hard floor for any configured Job Object cap (128 MiB) so tiny values do not fail `CreateProcess`.
pub const MIN_JOB_MEMORY_MB: u64 = 128;

/// Default ceiling for the Verification Plane when total host RAM allows (6 GiB).
pub const DEFAULT_MAX_VERIFY_RAM_MB: u64 = 6_144;

/// Default share of total physical RAM allocated to the Verification Plane (35%).
pub const DEFAULT_VERIFY_RAM_PERCENT: u64 = 35;

/// Snapshot of host physical memory utilization.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HostMemoryStats {
    pub total_phys_mb: u64,
    pub avail_phys_mb: u64,
    pub used_pct: u8,
}

impl HostMemoryStats {
    pub fn from_bytes(total_bytes: u64, avail_bytes: u64) -> Self {
        let total_mb = total_bytes / (1024 * 1024);
        let avail_mb = avail_bytes.min(total_bytes) / (1024 * 1024);
        let used_pct = if total_bytes == 0 {
            0
        } else {
            let used = total_bytes.saturating_sub(avail_bytes.min(total_bytes));
            ((used.saturating_mul(100)) / total_bytes).min(100) as u8
        };
        Self {
            total_phys_mb: total_mb,
            avail_phys_mb: avail_mb,
            used_pct,
        }
    }
}

/// Queries live host physical memory via `GlobalMemoryStatusEx` (Windows) or `/proc/meminfo` (Linux).
pub fn query_host_memory() -> Option<HostMemoryStats> {
    #[cfg(windows)]
    {
        win_impl::query_host_memory_win()
    }
    #[cfg(target_os = "linux")]
    {
        unix_impl::query_host_memory_linux()
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        None
    }
}

/// Computes the default verification plane memory ceiling in MiB:
/// honors `KITE_VERIFY_MAX_RAM_MB` when set, otherwise `min(6144 MiB, 35% of host RAM)`
/// clamped to `>= MIN_JOB_MEMORY_MB`.
pub fn default_verification_ram_cap_mb(host: Option<HostMemoryStats>) -> u64 {
    if let Ok(raw) = std::env::var(ENV_VERIFY_MAX_RAM_MB) {
        if let Ok(parsed) = raw.trim().parse::<u64>() {
            if parsed > 0 {
                return parsed.max(MIN_JOB_MEMORY_MB);
            }
        }
    }
    match host {
        Some(stats) if stats.total_phys_mb > 0 => {
            let pct_share = stats
                .total_phys_mb
                .saturating_mul(DEFAULT_VERIFY_RAM_PERCENT)
                / 100;
            pct_share
                .min(DEFAULT_MAX_VERIFY_RAM_MB)
                .max(MIN_JOB_MEMORY_MB)
        }
        _ => DEFAULT_MAX_VERIFY_RAM_MB,
    }
}

/// Reads optional per-invocation `KITE_EXEC_JOB_MEMORY_MB` cap in bytes.
pub fn env_job_memory_limit_bytes() -> Option<usize> {
    let raw = std::env::var(ENV_EXEC_JOB_MEMORY_MB).ok()?;
    let mb = raw.trim().parse::<u64>().ok()?;
    if mb == 0 {
        return None;
    }
    let clamped = mb.max(MIN_JOB_MEMORY_MB);
    usize::try_from(clamped.saturating_mul(1024 * 1024)).ok()
}

/// OS-enforced Job Object imposing a hard commit ceiling and kill-on-close tree guard.
pub struct MemoryCapJob {
    limit_bytes: AtomicU64,
    #[cfg(windows)]
    handle: *mut std::ffi::c_void,
}

unsafe impl Send for MemoryCapJob {}
unsafe impl Sync for MemoryCapJob {}

impl MemoryCapJob {
    /// Creates a new Job Object with a hard commit limit in bytes (`>= 128 MiB`).
    pub fn new(limit_bytes: u64) -> io::Result<Self> {
        let clamped = limit_bytes.max(MIN_JOB_MEMORY_MB * 1024 * 1024);
        #[cfg(windows)]
        {
            let handle = win_impl::create_memory_cap_job(clamped)?;
            Ok(Self {
                limit_bytes: AtomicU64::new(clamped),
                handle,
            })
        }
        #[cfg(not(windows))]
        {
            Ok(Self {
                limit_bytes: AtomicU64::new(clamped),
            })
        }
    }

    /// Creates a Job Object sized with [`default_verification_ram_cap_mb`].
    pub fn for_verification_plane() -> io::Result<Self> {
        let mb = default_verification_ram_cap_mb(query_host_memory());
        Self::new(mb.saturating_mul(1024 * 1024))
    }

    /// Configured memory limit in bytes.
    pub fn limit_bytes(&self) -> u64 {
        self.limit_bytes.load(Ordering::Relaxed)
    }

    /// Configured memory limit in MiB.
    pub fn limit_mb(&self) -> u64 {
        self.limit_bytes() / (1024 * 1024)
    }

    /// Assigns an existing process by PID to this Job Object.
    pub fn assign_pid(&self, pid: u32) -> io::Result<()> {
        #[cfg(windows)]
        {
            win_impl::assign_pid(self.handle, pid)
        }
        #[cfg(not(windows))]
        {
            let _ = pid;
            Ok(())
        }
    }

    /// Queries the kernel-enforced `JobMemoryLimit` (bytes) currently active on this Job Object.
    pub fn query_kernel_limit_bytes(&self) -> io::Result<u64> {
        #[cfg(windows)]
        {
            win_impl::query_job_memory_limit(self.handle)
        }
        #[cfg(not(windows))]
        {
            Ok(self.limit_bytes())
        }
    }

    /// Queries peak commit usage recorded by the kernel across all processes assigned to this job.
    pub fn query_peak_memory_bytes(&self) -> io::Result<u64> {
        #[cfg(windows)]
        {
            win_impl::query_peak_job_memory(self.handle)
        }
        #[cfg(not(windows))]
        {
            Ok(0)
        }
    }

    /// Immediately terminates all processes and descendants currently inside this Job Object.
    pub fn terminate_all(&self, exit_code: u32) -> io::Result<()> {
        #[cfg(windows)]
        {
            win_impl::terminate_job(self.handle, exit_code)
        }
        #[cfg(not(windows))]
        {
            let _ = exit_code;
            Ok(())
        }
    }
}

impl Drop for MemoryCapJob {
    fn drop(&mut self) {
        #[cfg(windows)]
        {
            win_impl::close_handle(self.handle);
            self.handle = std::ptr::null_mut();
        }
    }
}

#[cfg(windows)]
mod win_impl {
    use std::ffi::c_void;
    use std::io;
    use std::ptr::{null, null_mut};

    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        QueryInformationJobObject, SetInformationJobObject, TerminateJobObject,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_JOB_MEMORY,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE,
    };

    use super::HostMemoryStats;

    #[repr(C)]
    struct MemoryStatusEx {
        dw_length: u32,
        dw_memory_load: u32,
        ull_total_phys: u64,
        ull_avail_phys: u64,
        ull_total_page_file: u64,
        ull_avail_page_file: u64,
        ull_total_virtual: u64,
        ull_avail_virtual: u64,
        ull_avail_extended_virtual: u64,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalMemoryStatusEx(lpbuffer: *mut MemoryStatusEx) -> i32;
    }

    pub(super) fn query_host_memory_win() -> Option<HostMemoryStats> {
        let mut status = MemoryStatusEx {
            dw_length: std::mem::size_of::<MemoryStatusEx>() as u32,
            dw_memory_load: 0,
            ull_total_phys: 0,
            ull_avail_phys: 0,
            ull_total_page_file: 0,
            ull_avail_page_file: 0,
            ull_total_virtual: 0,
            ull_avail_virtual: 0,
            ull_avail_extended_virtual: 0,
        };
        let ok = unsafe { GlobalMemoryStatusEx(&mut status) };
        if ok == 0 || status.ull_total_phys == 0 {
            return None;
        }
        Some(HostMemoryStats::from_bytes(
            status.ull_total_phys,
            status.ull_avail_phys,
        ))
    }

    pub(super) fn create_memory_cap_job(limit_bytes: u64) -> io::Result<HANDLE> {
        unsafe {
            let h_job = CreateJobObjectW(null_mut(), null());
            if h_job.is_null() || h_job == INVALID_HANDLE_VALUE {
                return Err(io::Error::last_os_error());
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags =
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_JOB_MEMORY;
            info.JobMemoryLimit = usize::try_from(limit_bytes).unwrap_or(usize::MAX);
            if SetInformationJobObject(
                h_job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            ) == 0
            {
                let err = io::Error::last_os_error();
                CloseHandle(h_job);
                return Err(err);
            }
            Ok(h_job)
        }
    }

    pub(super) fn assign_pid(h_job: HANDLE, pid: u32) -> io::Result<()> {
        if h_job.is_null() || h_job == INVALID_HANDLE_VALUE {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "invalid job handle"));
        }
        unsafe {
            let h_proc = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
            if h_proc.is_null() || h_proc == INVALID_HANDLE_VALUE {
                return Err(io::Error::last_os_error());
            }
            let ok = AssignProcessToJobObject(h_job, h_proc);
            let err = if ok == 0 {
                Some(io::Error::last_os_error())
            } else {
                None
            };
            CloseHandle(h_proc);
            match err {
                Some(e) => Err(e),
                None => Ok(()),
            }
        }
    }

    pub(super) fn query_job_memory_limit(h_job: HANDLE) -> io::Result<u64> {
        let info = query_extended_info(h_job)?;
        Ok(info.JobMemoryLimit as u64)
    }

    pub(super) fn query_peak_job_memory(h_job: HANDLE) -> io::Result<u64> {
        let info = query_extended_info(h_job)?;
        Ok(info.PeakJobMemoryUsed as u64)
    }

    fn query_extended_info(h_job: HANDLE) -> io::Result<JOBOBJECT_EXTENDED_LIMIT_INFORMATION> {
        if h_job.is_null() || h_job == INVALID_HANDLE_VALUE {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "invalid job handle"));
        }
        unsafe {
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            let mut returned: u32 = 0;
            let ok = QueryInformationJobObject(
                h_job,
                JobObjectExtendedLimitInformation,
                &mut info as *mut _ as *mut c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                &mut returned,
            );
            if ok == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(info)
        }
    }

    pub(super) fn terminate_job(h_job: HANDLE, exit_code: u32) -> io::Result<()> {
        if h_job.is_null() || h_job == INVALID_HANDLE_VALUE {
            return Ok(());
        }
        let ok = unsafe { TerminateJobObject(h_job, exit_code) };
        if ok == 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        }
    }

    pub(super) fn close_handle(handle: HANDLE) {
        if !handle.is_null() && handle != INVALID_HANDLE_VALUE {
            unsafe {
                CloseHandle(handle);
            }
        }
    }
}

#[cfg(target_os = "linux")]
mod unix_impl {
    use super::HostMemoryStats;

    pub(super) fn query_host_memory_linux() -> Option<HostMemoryStats> {
        let raw = std::fs::read_to_string("/proc/meminfo").ok()?;
        let mut total_kb: u64 = 0;
        let mut avail_kb: u64 = 0;
        for line in raw.lines() {
            if let Some(rest) = line.strip_prefix("MemTotal:") {
                total_kb = rest.split_whitespace().next()?.parse().ok()?;
            } else if let Some(rest) = line.strip_prefix("MemAvailable:") {
                avail_kb = rest.split_whitespace().next()?.parse().ok()?;
            }
        }
        if total_kb == 0 {
            return None;
        }
        Some(HostMemoryStats::from_bytes(
            total_kb.saturating_mul(1024),
            avail_kb.saturating_mul(1024),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_memory_stats_computes_percentage_safely() {
        let stats = HostMemoryStats::from_bytes(32 * 1024 * 1024 * 1024, 8 * 1024 * 1024 * 1024);
        assert_eq!(stats.total_phys_mb, 32_768);
        assert_eq!(stats.avail_phys_mb, 8_192);
        assert_eq!(stats.used_pct, 75);

        let zero = HostMemoryStats::from_bytes(0, 0);
        assert_eq!(zero.used_pct, 0);
    }

    #[test]
    fn default_ram_cap_scales_and_clamps() {
        let small = HostMemoryStats::from_bytes(4 * 1024 * 1024 * 1024, 2 * 1024 * 1024 * 1024);
        // 35% of 4096 MiB = 1433 MiB (< 6144 cap)
        assert_eq!(default_verification_ram_cap_mb(Some(small)), 1433);

        let large = HostMemoryStats::from_bytes(32 * 1024 * 1024 * 1024, 16 * 1024 * 1024 * 1024);
        // 35% of 32768 MiB = 11468 MiB -> capped at 6144 MiB
        assert_eq!(
            default_verification_ram_cap_mb(Some(large)),
            DEFAULT_MAX_VERIFY_RAM_MB
        );
    }

    #[test]
    fn creates_memory_cap_job_and_queries_kernel_limit() {
        let target_bytes = 512 * 1024 * 1024;
        let job = MemoryCapJob::new(target_bytes).expect("create job object");
        assert_eq!(job.limit_bytes(), target_bytes);
        let kernel_limit = job.query_kernel_limit_bytes().expect("query kernel limit");
        assert_eq!(kernel_limit, target_bytes);
        let peak = job.query_peak_memory_bytes().expect("query peak memory");
        assert_eq!(peak, 0);
    }

    #[test]
    fn query_host_memory_returns_positive_ram_on_supported_os() {
        #[cfg(any(windows, target_os = "linux"))]
        {
            let stats = query_host_memory().expect("host memory query");
            assert!(stats.total_phys_mb >= 512);
            assert!(stats.used_pct <= 100);
        }
    }

    #[cfg(windows)]
    #[test]
    fn job_object_assigns_child_and_terminates_cleanly() {
        let job = MemoryCapJob::new(256 * 1024 * 1024).expect("create job");
        let mut child = crate::hidden_command("cmd.exe")
            .args(["/C", "ping -n 30 127.0.0.1 >nul"])
            .current_dir(std::env::temp_dir())
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .expect("spawn hidden child");
        job.assign_pid(child.id()).expect("assign child to job");
        job.terminate_all(42).expect("terminate job");
        let status = child.wait().expect("wait exited child");
        assert_eq!(status.code(), Some(42));
    }
}
