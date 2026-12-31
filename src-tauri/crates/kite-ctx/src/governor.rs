//! Global Verification Plane resource governor and RAM pressure admission controller.
//!
//! Enforces a hard cross-workspace concurrency budget, dynamic `VITEST_MAX_WORKERS`
//! and `CARGO_BUILD_JOBS` scaling, OS Job-Object memory ceilings, and automatic
//! `ShadowVerifier` pausing whenever host memory pressure rises.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use kite_exec::job_object::{
    default_verification_ram_cap_mb, query_host_memory, HostMemoryStats, ENV_EXEC_JOB_MEMORY_MB,
};
use parking_lot::{Condvar, Mutex};
use serde::{Deserialize, Serialize};

/// Cache lifetime for host memory pressure probes (prevents syscall storms).
const MEMORY_PROBE_CACHE_MS: u64 = 500;

/// Pressure thresholds expressed as host physical RAM utilization percentage.
pub const PRESSURE_ELEVATED_PCT: u8 = 65;
pub const PRESSURE_CRITICAL_PCT: u8 = 78;

/// Coarse classification of host memory pressure.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PressureLevel {
    Normal,
    Elevated,
    Critical,
}

impl PressureLevel {
    pub fn from_used_pct(used_pct: u8) -> Self {
        if used_pct >= PRESSURE_CRITICAL_PCT {
            Self::Critical
        } else if used_pct >= PRESSURE_ELEVATED_PCT {
            Self::Elevated
        } else {
            Self::Normal
        }
    }
}

/// Resource lane for verification execution.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GovernorTier {
    /// Commands sharing the workspace Cargo target directory (`cargo`, `rustc`, `verify:gate`).
    SharedCargo,
    /// Isolated per-slot heavy runners (`vitest`, `tsc`, `pytest`, `go test`, `vite build`).
    IsolatedRunner,
    /// Light commands that bypass heavy runner caps.
    Light,
}

/// Capability trait isolating OS memory queries for deterministic testing (`EffectHost`).
pub trait HostMemoryProbe: Send + Sync {
    fn sample(&self) -> Option<HostMemoryStats>;
}

/// Production host memory probe backed by `kite_exec::job_object::query_host_memory`.
pub struct SystemHostMemoryProbe;

impl HostMemoryProbe for SystemHostMemoryProbe {
    fn sample(&self) -> Option<HostMemoryStats> {
        query_host_memory()
    }
}

/// Tunable configuration for [`VerificationGovernor`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GovernorConfig {
    pub normal_isolated_slots: usize,
    pub elevated_isolated_slots: usize,
    pub max_cargo_slots: usize,
    pub normal_vitest_workers: usize,
    pub elevated_vitest_workers: usize,
    pub normal_cargo_jobs: usize,
    pub elevated_cargo_jobs: usize,
    pub job_ram_cap_mb: u64,
    pub critical_poll_ms: u64,
}

impl Default for GovernorConfig {
    fn default() -> Self {
        let logical_cpus = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(8);
        let normal_cargo_jobs = (logical_cpus / 2).clamp(2, 6);
        let elevated_cargo_jobs = (normal_cargo_jobs / 2).clamp(1, 3);
        let job_ram_cap_mb = default_verification_ram_cap_mb(query_host_memory());
        Self {
            normal_isolated_slots: 2,
            elevated_isolated_slots: 1,
            max_cargo_slots: 1,
            normal_vitest_workers: 2,
            elevated_vitest_workers: 1,
            normal_cargo_jobs,
            elevated_cargo_jobs,
            job_ram_cap_mb,
            critical_poll_ms: 150,
        }
    }
}

/// Structured backpressure returned when a check cannot be admitted within `max_wait`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GovernorBackpressure {
    pub tier: GovernorTier,
    pub pressure_level: PressureLevel,
    pub host_ram_pct: u8,
    pub waited_ms: u64,
    pub retry_after_ms: u64,
    pub reason: String,
}

impl std::fmt::Display for GovernorBackpressure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "verification governor backpressure ({:?}, host RAM {}%, waited {}ms): {}",
            self.pressure_level, self.host_ram_pct, self.waited_ms, self.reason
        )
    }
}

/// Live telemetry snapshot exposed by `kite ctx daemon status` and `kite ctx doctor`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GovernorStats {
    pub active_isolated_slots: usize,
    pub active_cargo_slots: usize,
    pub queued_checks: usize,
    pub host_ram_pct: u8,
    pub host_total_mb: u64,
    pub host_avail_mb: u64,
    pub pressure_level: PressureLevel,
    pub job_ram_cap_mb: u64,
    pub vitest_max_workers: usize,
    pub cargo_build_jobs: usize,
    pub shadow_paused_by_pressure: bool,
    pub admitted_total: u64,
    pub shadow_rejected_total: u64,
    pub backpressure_rejections_total: u64,
    pub peak_concurrent_slots: u64,
}

struct GovernorState {
    active_isolated: usize,
    active_cargo: usize,
    queued: usize,
    cached_probe: Option<(Instant, Option<HostMemoryStats>)>,
}

/// Global concurrency & RAM pressure governor shared across all `kite-ctxd` slots.
pub struct VerificationGovernor {
    config: GovernorConfig,
    probe: Arc<dyn HostMemoryProbe>,
    state: Mutex<GovernorState>,
    cvar: Condvar,
    admitted_total: AtomicU64,
    shadow_rejected_total: AtomicU64,
    backpressure_rejections_total: AtomicU64,
    peak_concurrent_slots: AtomicU64,
}

/// RAII permit holding one global verification slot; releases immediately on drop.
pub struct GovernorPermit<'a> {
    gov: &'a VerificationGovernor,
    tier: GovernorTier,
    waited_ms: u64,
    pressure_level: PressureLevel,
    vitest_max_workers: usize,
    cargo_build_jobs: usize,
    job_ram_cap_mb: u64,
}

impl std::fmt::Debug for GovernorPermit<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("GovernorPermit")
            .field("tier", &self.tier)
            .field("waited_ms", &self.waited_ms)
            .field("pressure_level", &self.pressure_level)
            .field("vitest_max_workers", &self.vitest_max_workers)
            .field("cargo_build_jobs", &self.cargo_build_jobs)
            .field("job_ram_cap_mb", &self.job_ram_cap_mb)
            .finish()
    }
}

impl GovernorPermit<'_> {
    pub fn tier(&self) -> GovernorTier {
        self.tier
    }

    pub fn waited_ms(&self) -> u64 {
        self.waited_ms
    }

    pub fn pressure_level(&self) -> PressureLevel {
        self.pressure_level
    }

    pub fn vitest_max_workers(&self) -> usize {
        self.vitest_max_workers
    }

    pub fn cargo_build_jobs(&self) -> usize {
        self.cargo_build_jobs
    }

    pub fn job_ram_cap_mb(&self) -> u64 {
        self.job_ram_cap_mb
    }

    /// Returns environment overrides enforcing dynamic worker/CPU/Job-Object caps
    /// for a verification subprocess spawned under this permit.
    pub fn env_overrides(&self) -> Vec<(String, String)> {
        let mut vars = vec![
            (
                ENV_EXEC_JOB_MEMORY_MB.to_string(),
                self.job_ram_cap_mb.to_string(),
            ),
            (
                "VITEST_MAX_WORKERS".to_string(),
                self.vitest_max_workers.to_string(),
            ),
            (
                "CARGO_BUILD_JOBS".to_string(),
                self.cargo_build_jobs.to_string(),
            ),
        ];
        if self.tier == GovernorTier::IsolatedRunner {
            vars.push(("UV_THREADPOOL_SIZE".to_string(), "4".to_string()));
        }
        vars
    }
}

impl Drop for GovernorPermit<'_> {
    fn drop(&mut self) {
        if self.tier == GovernorTier::Light {
            return;
        }
        let mut guard = self.gov.state.lock();
        match self.tier {
            GovernorTier::SharedCargo => {
                guard.active_cargo = guard.active_cargo.saturating_sub(1);
            }
            GovernorTier::IsolatedRunner => {
                guard.active_isolated = guard.active_isolated.saturating_sub(1);
            }
            GovernorTier::Light => {}
        }
        self.gov.cvar.notify_all();
    }
}

impl VerificationGovernor {
    pub fn new(config: GovernorConfig, probe: Arc<dyn HostMemoryProbe>) -> Self {
        Self {
            config,
            probe,
            state: Mutex::new(GovernorState {
                active_isolated: 0,
                active_cargo: 0,
                queued: 0,
                cached_probe: None,
            }),
            cvar: Condvar::new(),
            admitted_total: AtomicU64::new(0),
            shadow_rejected_total: AtomicU64::new(0),
            backpressure_rejections_total: AtomicU64::new(0),
            peak_concurrent_slots: AtomicU64::new(0),
        }
    }

    pub fn with_defaults() -> Self {
        Self::new(GovernorConfig::default(), Arc::new(SystemHostMemoryProbe))
    }

    /// Classifies a check command into its governor resource tier.
    pub fn classify_command(command: &str) -> GovernorTier {
        if crate::tools::run_checks::is_shared_target_heavy_command(command) {
            GovernorTier::SharedCargo
        } else if crate::tools::run_checks::is_heavy_check_command(command) {
            GovernorTier::IsolatedRunner
        } else {
            GovernorTier::Light
        }
    }

    /// Returns `true` when background speculative `ShadowVerifier` work is permitted.
    /// Pauses immediately under `Elevated`/`Critical` host RAM pressure or when foreground
    /// verification slots are already saturated.
    pub fn allow_shadow_verify(&self) -> bool {
        let mut guard = self.state.lock();
        let mem = self.sample_memory_locked(&mut guard);
        let pressure = mem
            .map(|m| PressureLevel::from_used_pct(m.used_pct))
            .unwrap_or(PressureLevel::Normal);
        let allowed = pressure == PressureLevel::Normal
            && guard.active_cargo == 0
            && guard.active_isolated < self.config.normal_isolated_slots;
        if !allowed {
            self.shadow_rejected_total.fetch_add(1, Ordering::Relaxed);
        }
        allowed
    }

    /// Acquires a global verification permit, blocking up to `max_wait` under contention
    /// or `Critical` memory pressure before returning structured [`GovernorBackpressure`].
    pub fn acquire(
        &self,
        tier: GovernorTier,
        max_wait: Duration,
    ) -> Result<GovernorPermit<'_>, GovernorBackpressure> {
        if tier == GovernorTier::Light {
            return Ok(GovernorPermit {
                gov: self,
                tier,
                waited_ms: 0,
                pressure_level: PressureLevel::Normal,
                vitest_max_workers: self.config.normal_vitest_workers,
                cargo_build_jobs: self.config.normal_cargo_jobs,
                job_ram_cap_mb: self.config.job_ram_cap_mb,
            });
        }

        let started = Instant::now();
        let deadline = started + max_wait;
        let mut guard = self.state.lock();
        guard.queued += 1;

        let result = loop {
            let mem = self.sample_memory_locked(&mut guard);
            let used_pct = mem.map(|m| m.used_pct).unwrap_or(0);
            let pressure = PressureLevel::from_used_pct(used_pct);

            let (max_iso, max_cargo, vitest_workers, cargo_jobs) = match pressure {
                PressureLevel::Normal => (
                    self.config.normal_isolated_slots.max(1),
                    self.config.max_cargo_slots.max(1),
                    self.config.normal_vitest_workers.max(1),
                    self.config.normal_cargo_jobs.max(1),
                ),
                PressureLevel::Elevated => (
                    self.config.elevated_isolated_slots.max(1),
                    self.config.max_cargo_slots.max(1),
                    self.config.elevated_vitest_workers.max(1),
                    self.config.elevated_cargo_jobs.max(1),
                ),
                PressureLevel::Critical => (
                    // Under critical pressure allow at most 1 foreground slot total so
                    // agents can make forward progress only once active pools drain.
                    usize::from(guard.active_cargo == 0 && guard.active_isolated == 0),
                    usize::from(guard.active_cargo == 0 && guard.active_isolated == 0),
                    1,
                    1,
                ),
            };

            let can_admit = match tier {
                GovernorTier::SharedCargo => guard.active_cargo < max_cargo,
                GovernorTier::IsolatedRunner => guard.active_isolated < max_iso,
                GovernorTier::Light => true,
            };

            if can_admit {
                match tier {
                    GovernorTier::SharedCargo => guard.active_cargo += 1,
                    GovernorTier::IsolatedRunner => guard.active_isolated += 1,
                    GovernorTier::Light => {}
                }
                let concurrent = (guard.active_cargo + guard.active_isolated) as u64;
                self.peak_concurrent_slots
                    .fetch_max(concurrent, Ordering::Relaxed);
                self.admitted_total.fetch_add(1, Ordering::Relaxed);
                let waited_ms = started.elapsed().as_millis() as u64;
                break Ok(GovernorPermit {
                    gov: self,
                    tier,
                    waited_ms,
                    pressure_level: pressure,
                    vitest_max_workers: vitest_workers,
                    cargo_build_jobs: cargo_jobs,
                    job_ram_cap_mb: self.config.job_ram_cap_mb,
                });
            }

            let now = Instant::now();
            if now >= deadline {
                self.backpressure_rejections_total
                    .fetch_add(1, Ordering::Relaxed);
                let reason = if pressure == PressureLevel::Critical {
                    format!(
                        "host RAM at {used_pct}% (>= {PRESSURE_CRITICAL_PCT}% critical threshold); active slots={}",
                        guard.active_cargo + guard.active_isolated
                    )
                } else {
                    format!(
                        "global {:?} slot budget saturated (active cargo={}, isolated={})",
                        tier, guard.active_cargo, guard.active_isolated
                    )
                };
                break Err(GovernorBackpressure {
                    tier,
                    pressure_level: pressure,
                    host_ram_pct: used_pct,
                    waited_ms: started.elapsed().as_millis() as u64,
                    retry_after_ms: if pressure == PressureLevel::Critical {
                        2_000
                    } else {
                        500
                    },
                    reason,
                });
            }

            let remaining = deadline.saturating_duration_since(now);
            let wait_slice = remaining.min(Duration::from_millis(self.config.critical_poll_ms));
            self.cvar.wait_for(&mut guard, wait_slice);
        };

        guard.queued = guard.queued.saturating_sub(1);
        result
    }

    /// Returns a live telemetry snapshot of governor state and host RAM pressure.
    pub fn stats(&self) -> GovernorStats {
        let mut guard = self.state.lock();
        let mem = self.sample_memory_locked(&mut guard);
        let used_pct = mem.map(|m| m.used_pct).unwrap_or(0);
        let pressure = PressureLevel::from_used_pct(used_pct);
        let (vitest_max_workers, cargo_build_jobs) = match pressure {
            PressureLevel::Normal => (
                self.config.normal_vitest_workers,
                self.config.normal_cargo_jobs,
            ),
            PressureLevel::Elevated => (
                self.config.elevated_vitest_workers,
                self.config.elevated_cargo_jobs,
            ),
            PressureLevel::Critical => (1, 1),
        };
        GovernorStats {
            active_isolated_slots: guard.active_isolated,
            active_cargo_slots: guard.active_cargo,
            queued_checks: guard.queued,
            host_ram_pct: used_pct,
            host_total_mb: mem.map(|m| m.total_phys_mb).unwrap_or(0),
            host_avail_mb: mem.map(|m| m.avail_phys_mb).unwrap_or(0),
            pressure_level: pressure,
            job_ram_cap_mb: self.config.job_ram_cap_mb,
            vitest_max_workers,
            cargo_build_jobs,
            shadow_paused_by_pressure: pressure != PressureLevel::Normal,
            admitted_total: self.admitted_total.load(Ordering::Relaxed),
            shadow_rejected_total: self.shadow_rejected_total.load(Ordering::Relaxed),
            backpressure_rejections_total: self
                .backpressure_rejections_total
                .load(Ordering::Relaxed),
            peak_concurrent_slots: self.peak_concurrent_slots.load(Ordering::Relaxed),
        }
    }

    fn sample_memory_locked(&self, state: &mut GovernorState) -> Option<HostMemoryStats> {
        let ttl = Duration::from_millis(MEMORY_PROBE_CACHE_MS);
        if let Some((ts, cached)) = state.cached_probe {
            if ts.elapsed() < ttl {
                return cached;
            }
        }
        let fresh = self.probe.sample();
        state.cached_probe = Some((Instant::now(), fresh));
        fresh
    }
}

/// Process-global verification governor shared inside `kite-ctxd` (and in-process fallback).
pub fn global_verification_governor() -> &'static VerificationGovernor {
    static GLOBAL: OnceLock<VerificationGovernor> = OnceLock::new();
    GLOBAL.get_or_init(VerificationGovernor::with_defaults)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU8, AtomicUsize};

    struct FixedMemoryProbe {
        pct: Arc<AtomicU8>,
    }

    impl HostMemoryProbe for FixedMemoryProbe {
        fn sample(&self) -> Option<HostMemoryStats> {
            let pct = self.pct.load(Ordering::SeqCst) as u64;
            let total = 32 * 1024 * 1024 * 1024u64;
            let avail = total.saturating_mul(100u64.saturating_sub(pct)) / 100;
            Some(HostMemoryStats::from_bytes(total, avail))
        }
    }

    fn make_governor(pct: u8) -> (Arc<VerificationGovernor>, Arc<AtomicU8>) {
        let pct_atom = Arc::new(AtomicU8::new(pct));
        let cfg = GovernorConfig {
            normal_isolated_slots: 2,
            elevated_isolated_slots: 1,
            max_cargo_slots: 1,
            normal_vitest_workers: 2,
            elevated_vitest_workers: 1,
            normal_cargo_jobs: 6,
            elevated_cargo_jobs: 3,
            job_ram_cap_mb: 4_096,
            critical_poll_ms: 20,
        };
        let gov = Arc::new(VerificationGovernor::new(
            cfg,
            Arc::new(FixedMemoryProbe {
                pct: Arc::clone(&pct_atom),
            }),
        ));
        (gov, pct_atom)
    }

    #[test]
    fn pressure_transitions_scale_workers_and_pause_shadow() {
        let (gov, pct) = make_governor(45);
        assert!(gov.allow_shadow_verify());
        let p1 = gov
            .acquire(GovernorTier::IsolatedRunner, Duration::from_millis(100))
            .expect("normal permit");
        assert_eq!(p1.pressure_level(), PressureLevel::Normal);
        assert_eq!(p1.vitest_max_workers(), 2);
        assert_eq!(p1.cargo_build_jobs(), 6);
        assert_eq!(p1.job_ram_cap_mb(), 4_096);
        drop(p1);

        // Elevated pressure (>= 65%): pauses shadow, shrinks workers to 1 and cargo jobs to 3.
        pct.store(70, Ordering::SeqCst);
        {
            gov.state.lock().cached_probe = None;
        }
        assert!(!gov.allow_shadow_verify());
        let p2 = gov
            .acquire(GovernorTier::IsolatedRunner, Duration::from_millis(100))
            .expect("elevated permit");
        assert_eq!(p2.pressure_level(), PressureLevel::Elevated);
        assert_eq!(p2.vitest_max_workers(), 1);
        assert_eq!(p2.cargo_build_jobs(), 3);
        // Second isolated runner must hit backpressure under Elevated (cap = 1).
        let err = gov
            .acquire(GovernorTier::IsolatedRunner, Duration::from_millis(60))
            .expect_err("elevated cap 1 enforces backpressure");
        assert_eq!(err.pressure_level, PressureLevel::Elevated);
        drop(p2);
    }

    #[test]
    fn twenty_concurrent_slots_respect_hard_global_cap() {
        let (gov, _pct) = make_governor(40);
        let active = Arc::new(AtomicUsize::new(0));
        let max_observed = Arc::new(AtomicUsize::new(0));

        std::thread::scope(|s| {
            for _ in 0..20 {
                let g = Arc::clone(&gov);
                let act = Arc::clone(&active);
                let max_obs = Arc::clone(&max_observed);
                s.spawn(move || {
                    let _permit = g
                        .acquire(GovernorTier::IsolatedRunner, Duration::from_secs(5))
                        .expect("eventually admitted");
                    let now = act.fetch_add(1, Ordering::SeqCst) + 1;
                    max_obs.fetch_max(now, Ordering::SeqCst);
                    std::thread::sleep(Duration::from_millis(15));
                    act.fetch_sub(1, Ordering::SeqCst);
                });
            }
        });

        assert!(
            max_observed.load(Ordering::SeqCst) <= 2,
            "peak concurrent isolated slots must never exceed cap (2), saw {}",
            max_observed.load(Ordering::SeqCst)
        );
        let st = gov.stats();
        assert_eq!(st.active_isolated_slots, 0);
        assert_eq!(st.admitted_total, 20);
        assert!(st.peak_concurrent_slots <= 2);
    }

    #[test]
    fn critical_pressure_blocks_second_slot_across_tiers() {
        let (gov, _pct) = make_governor(85);
        assert!(!gov.allow_shadow_verify());
        let p = gov
            .acquire(GovernorTier::SharedCargo, Duration::from_millis(100))
            .expect("single foreground slot drains");
        assert_eq!(p.pressure_level(), PressureLevel::Critical);
        assert_eq!(p.cargo_build_jobs(), 1);
        let err = gov
            .acquire(GovernorTier::IsolatedRunner, Duration::from_millis(60))
            .expect_err("critical pressure must reject concurrent second slot");
        assert_eq!(err.pressure_level, PressureLevel::Critical);
        assert!(err.retry_after_ms >= 1_000);
        drop(p);
    }

    #[test]
    fn permit_env_overrides_include_job_ram_and_workers() {
        let (gov, _pct) = make_governor(30);
        let p = gov
            .acquire(GovernorTier::IsolatedRunner, Duration::from_millis(100))
            .expect("permit");
        let vars = p.env_overrides();
        assert!(vars.contains(&(ENV_EXEC_JOB_MEMORY_MB.to_string(), "4096".to_string())));
        assert!(vars.contains(&("VITEST_MAX_WORKERS".to_string(), "2".to_string())));
        assert!(vars.contains(&("CARGO_BUILD_JOBS".to_string(), "6".to_string())));
    }
}
