//! Panic-safe Swarm Singleflight in-flight coalescing coordinator.
//!
//! When multiple parallel workers or subagents request the same check or search
//! against the same closure/tree state, only the first caller (leader) executes
//! the work. All concurrent callers (followers) wait on the in-flight slot and
//! share the completed outcome.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::Instant;

use serde::{Deserialize, Serialize};

const LEADER_PANICKED_MSG: &str = "singleflight leader panicked";

/// Snapshot of telemetry counters for a single [`SingleflightGroup`].
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct SingleflightStats {
    pub executions: u64,
    pub coalesced_followers: u64,
    pub in_flight: usize,
    pub errors: u64,
    pub wait_ms_saved: u64,
}

/// Combined telemetry snapshot across all groups in a [`SingleflightHub`].
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct SingleflightHubStats {
    pub checks: SingleflightStats,
    pub searches: SingleflightStats,
    pub total_coalesced_followers: u64,
    pub total_wait_ms_saved: u64,
}

/// Completed value returned by [`SingleflightGroup::execute`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SingleflightOutcome<V> {
    /// Result produced by the leader execution.
    pub value: V,
    /// `false` for the leader that ran the closure, `true` for coalesced followers.
    pub shared: bool,
    /// Wall-clock milliseconds spent waiting on an in-flight leader (`0` for leaders).
    pub waited_ms: u64,
}

enum SlotState<V> {
    Pending,
    Done(Result<V, String>),
}

struct InFlightSlot<V> {
    state: Mutex<SlotState<V>>,
    cvar: Condvar,
}

impl<V> InFlightSlot<V> {
    fn new() -> Self {
        Self {
            state: Mutex::new(SlotState::Pending),
            cvar: Condvar::new(),
        }
    }

    fn complete(&self, result: Result<V, String>) {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        *guard = SlotState::Done(result);
        drop(guard);
        self.cvar.notify_all();
    }

    fn wait(&self) -> Result<V, String>
    where
        V: Clone,
    {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            match &*guard {
                SlotState::Pending => {
                    guard = self.cvar.wait(guard).unwrap_or_else(|e| e.into_inner());
                }
                SlotState::Done(res) => return res.clone(),
            }
        }
    }
}

/// RAII completion guard that guarantees in-flight slot cleanup and follower
/// wakeup even when the leader returns early or unwinds via panic.
struct SlotGuard<'a, V: Clone + Send + Sync + 'static> {
    group: &'a SingleflightGroup<V>,
    key: String,
    slot: Arc<InFlightSlot<V>>,
    completed: bool,
}

impl<V: Clone + Send + Sync + 'static> SlotGuard<'_, V> {
    fn finish(&mut self, result: Result<V, String>) {
        if self.completed {
            return;
        }
        self.completed = true;
        if result.is_err() {
            self.group.errors.fetch_add(1, Ordering::Relaxed);
        }

        // Remove from the group map before notifying waiters so any caller that
        // wakes and immediately retries observes a clean slot table. We never
        // hold the map lock and slot lock simultaneously.
        {
            let mut map = self
                .group
                .in_flight
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if let Some(existing) = map.get(&self.key) {
                if Arc::ptr_eq(existing, &self.slot) {
                    map.remove(&self.key);
                }
            }
        }

        self.slot.complete(result);
    }
}

impl<V: Clone + Send + Sync + 'static> Drop for SlotGuard<'_, V> {
    fn drop(&mut self) {
        if !self.completed {
            self.finish(Err(LEADER_PANICKED_MSG.to_string()));
        }
    }
}

/// Thread-safe in-flight request coalescer keyed by canonical string keys.
pub struct SingleflightGroup<V: Clone + Send + Sync + 'static> {
    in_flight: Mutex<HashMap<String, Arc<InFlightSlot<V>>>>,
    executions: AtomicU64,
    coalesced_followers: AtomicU64,
    errors: AtomicU64,
    wait_ms_saved: AtomicU64,
}

impl<V: Clone + Send + Sync + 'static> Default for SingleflightGroup<V> {
    fn default() -> Self {
        Self::new()
    }
}

impl<V: Clone + Send + Sync + 'static> SingleflightGroup<V> {
    pub fn new() -> Self {
        Self {
            in_flight: Mutex::new(HashMap::new()),
            executions: AtomicU64::new(0),
            coalesced_followers: AtomicU64::new(0),
            errors: AtomicU64::new(0),
            wait_ms_saved: AtomicU64::new(0),
        }
    }

    /// Execute `work` for `key`, or wait for an existing in-flight leader on
    /// the same key and share its result.
    ///
    /// If the leader panics, followers wake immediately with an error while the
    /// leader's panic unwinds normally.
    pub fn execute<F>(&self, key: &str, work: F) -> Result<SingleflightOutcome<V>, String>
    where
        F: FnOnce() -> Result<V, String>,
    {
        let existing_slot = {
            let mut map = self.in_flight.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(slot) = map.get(key) {
                Some(Arc::clone(slot))
            } else {
                let slot = Arc::new(InFlightSlot::new());
                map.insert(key.to_string(), Arc::clone(&slot));
                // Leader path starts immediately after releasing the map lock.
                drop(map);
                self.executions.fetch_add(1, Ordering::Relaxed);
                let mut guard = SlotGuard {
                    group: self,
                    key: key.to_string(),
                    slot,
                    completed: false,
                };
                let result = work();
                guard.finish(result.clone());
                return result.map(|value| SingleflightOutcome {
                    value,
                    shared: false,
                    waited_ms: 0,
                });
            }
        };

        let slot = existing_slot.expect("follower branch always holds an existing slot");
        let started = Instant::now();
        let result = slot.wait();
        let waited_ms = started.elapsed().as_millis().min(u64::MAX as u128) as u64;
        self.coalesced_followers.fetch_add(1, Ordering::Relaxed);
        self.wait_ms_saved.fetch_add(waited_ms, Ordering::Relaxed);

        result.map(|value| SingleflightOutcome {
            value,
            shared: true,
            waited_ms,
        })
    }

    /// Number of keys currently executing in flight.
    pub fn in_flight_count(&self) -> usize {
        self.in_flight
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .len()
    }

    /// Return a point-in-time telemetry snapshot for this group.
    pub fn stats(&self) -> SingleflightStats {
        SingleflightStats {
            executions: self.executions.load(Ordering::Relaxed),
            coalesced_followers: self.coalesced_followers.load(Ordering::Relaxed),
            in_flight: self.in_flight_count(),
            errors: self.errors.load(Ordering::Relaxed),
            wait_ms_saved: self.wait_ms_saved.load(Ordering::Relaxed),
        }
    }
}

fn update_len_prefixed(hasher: &mut blake3::Hasher, value: &str) {
    let len = value.len() as u64;
    hasher.update(&len.to_le_bytes());
    hasher.update(value.as_bytes());
}

/// Deterministic `blake3` key for coalescing identical check executions.
pub fn check_singleflight_key(
    workspace_root: &str,
    closure_fingerprint: &str,
    canonical_cmd: &str,
) -> String {
    let mut hasher = blake3::Hasher::new();
    hasher.update(b"kite-ctx-sf-check-v1\0");
    update_len_prefixed(&mut hasher, workspace_root);
    update_len_prefixed(&mut hasher, closure_fingerprint);
    update_len_prefixed(&mut hasher, canonical_cmd);
    format!("sf_chk_{}", hasher.finalize().to_hex())
}

/// Deterministic `blake3` key for coalescing identical search/explore calls.
pub fn search_singleflight_key(
    workspace_root: &str,
    mutation_seq: u64,
    canonical_query: &str,
) -> String {
    let mut hasher = blake3::Hasher::new();
    hasher.update(b"kite-ctx-sf-search-v1\0");
    update_len_prefixed(&mut hasher, workspace_root);
    hasher.update(&mutation_seq.to_le_bytes());
    update_len_prefixed(&mut hasher, canonical_query);
    format!("sf_srch_{}", hasher.finalize().to_hex())
}

/// Shared coordinator housing separate singleflight tables for checks and searches.
pub struct SingleflightHub {
    pub checks: SingleflightGroup<String>,
    pub searches: SingleflightGroup<String>,
}

impl Default for SingleflightHub {
    fn default() -> Self {
        Self::new()
    }
}

impl SingleflightHub {
    pub fn new() -> Self {
        Self {
            checks: SingleflightGroup::new(),
            searches: SingleflightGroup::new(),
        }
    }

    pub fn combined_stats(&self) -> SingleflightHubStats {
        let checks = self.checks.stats();
        let searches = self.searches.stats();
        SingleflightHubStats {
            total_coalesced_followers: checks.coalesced_followers + searches.coalesced_followers,
            total_wait_ms_saved: checks.wait_ms_saved + searches.wait_ms_saved,
            checks,
            searches,
        }
    }
}

/// Process-wide singleton [`SingleflightHub`] shared across daemon workers.
pub fn global_singleflight_hub() -> &'static SingleflightHub {
    static HUB: OnceLock<SingleflightHub> = OnceLock::new();
    HUB.get_or_init(SingleflightHub::new)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    use std::sync::Barrier;
    use std::thread;
    use std::time::Duration;

    #[test]
    fn coalesces_8_concurrent_callers_into_single_execution() {
        const N: usize = 8;
        let group = Arc::new(SingleflightGroup::<String>::new());
        let exec_count = Arc::new(AtomicUsize::new(0));
        let barrier = Arc::new(Barrier::new(N));

        let mut handles = Vec::with_capacity(N);
        for _ in 0..N {
            let group = Arc::clone(&group);
            let exec_count = Arc::clone(&exec_count);
            let barrier = Arc::clone(&barrier);
            handles.push(thread::spawn(move || {
                barrier.wait();
                group.execute("same-key", || {
                    exec_count.fetch_add(1, Ordering::SeqCst);
                    thread::sleep(Duration::from_millis(80));
                    Ok("shared-result".to_string())
                })
            }));
        }

        let mut leaders = 0usize;
        let mut followers = 0usize;
        for handle in handles {
            let outcome = handle.join().expect("thread panicked").expect("ok outcome");
            assert_eq!(outcome.value, "shared-result");
            if outcome.shared {
                followers += 1;
            } else {
                leaders += 1;
                assert_eq!(outcome.waited_ms, 0);
            }
        }

        assert_eq!(exec_count.load(Ordering::SeqCst), 1);
        assert_eq!(leaders, 1);
        assert_eq!(followers, N - 1);

        let stats = group.stats();
        assert_eq!(stats.executions, 1);
        assert_eq!(stats.coalesced_followers, (N - 1) as u64);
        assert_eq!(stats.in_flight, 0);
        assert_eq!(stats.errors, 0);
        assert_eq!(group.in_flight_count(), 0);
    }

    #[test]
    fn distinct_keys_execute_concurrently() {
        let group = Arc::new(SingleflightGroup::<String>::new());
        let both_entered = Arc::new(Barrier::new(2));

        let g1 = Arc::clone(&group);
        let b1 = Arc::clone(&both_entered);
        let t1 = thread::spawn(move || {
            g1.execute("key-a", || {
                b1.wait();
                Ok("val-a".to_string())
            })
        });

        let g2 = Arc::clone(&group);
        let b2 = Arc::clone(&both_entered);
        let t2 = thread::spawn(move || {
            g2.execute("key-b", || {
                b2.wait();
                Ok("val-b".to_string())
            })
        });

        let r1 = t1.join().expect("t1 panicked").expect("ok");
        let r2 = t2.join().expect("t2 panicked").expect("ok");
        assert_eq!(r1.value, "val-a");
        assert_eq!(r2.value, "val-b");
        assert!(!r1.shared);
        assert!(!r2.shared);
        assert_eq!(group.in_flight_count(), 0);
        assert_eq!(group.stats().executions, 2);
        assert_eq!(group.stats().coalesced_followers, 0);
    }

    #[test]
    fn leader_error_broadcasts_cleanly_and_clears_slot() {
        const N: usize = 4;
        let group = Arc::new(SingleflightGroup::<String>::new());
        let exec_count = Arc::new(AtomicUsize::new(0));
        let barrier = Arc::new(Barrier::new(N));

        let mut handles = Vec::with_capacity(N);
        for _ in 0..N {
            let group = Arc::clone(&group);
            let exec_count = Arc::clone(&exec_count);
            let barrier = Arc::clone(&barrier);
            handles.push(thread::spawn(move || {
                barrier.wait();
                group.execute("err-key", || {
                    exec_count.fetch_add(1, Ordering::SeqCst);
                    thread::sleep(Duration::from_millis(60));
                    Err("check failed: exit 101".to_string())
                })
            }));
        }

        for handle in handles {
            let err = handle
                .join()
                .expect("thread panicked")
                .expect_err("expected error");
            assert_eq!(err, "check failed: exit 101");
        }

        assert_eq!(exec_count.load(Ordering::SeqCst), 1);
        assert_eq!(group.in_flight_count(), 0);
        assert_eq!(group.stats().errors, 1);

        let retry = group
            .execute("err-key", || Ok("recovered".to_string()))
            .expect("retry succeeds");
        assert_eq!(retry.value, "recovered");
        assert!(!retry.shared);
        assert_eq!(group.stats().executions, 2);
    }

    #[test]
    fn leader_panic_wakes_followers_without_deadlock() {
        let group = Arc::new(SingleflightGroup::<String>::new());
        let leader_started = Arc::new(Barrier::new(2));

        let leader_group = Arc::clone(&group);
        let started_signal = Arc::clone(&leader_started);
        let leader = thread::spawn(move || {
            leader_group.execute("panic-key", || {
                started_signal.wait();
                thread::sleep(Duration::from_millis(80));
                panic!("boom inside leader");
            })
        });

        // Ensure leader has inserted its slot before spawning followers.
        leader_started.wait();

        let mut followers = Vec::with_capacity(3);
        for _ in 0..3 {
            let fg = Arc::clone(&group);
            followers.push(thread::spawn(move || {
                fg.execute("panic-key", || Ok("follower-should-not-run".to_string()))
            }));
        }

        assert!(leader.join().is_err(), "leader panic should propagate");

        for follower in followers {
            let err = follower
                .join()
                .expect("follower thread must not panic")
                .expect_err("follower must receive error on leader panic");
            assert!(err.contains("panicked"), "unexpected err: {err}");
        }

        assert_eq!(group.in_flight_count(), 0);
        assert_eq!(group.stats().errors, 1);
        assert_eq!(group.stats().coalesced_followers, 3);

        let recovered = group
            .execute("panic-key", || Ok("after-panic-ok".to_string()))
            .expect("subsequent execution should succeed");
        assert_eq!(recovered.value, "after-panic-ok");
        assert!(!recovered.shared);
    }

    #[test]
    fn key_builders_are_deterministic_and_domain_separated() {
        let k1 = check_singleflight_key("/repo", "abc123", "cargo check -p kite-ctx");
        let k2 = check_singleflight_key("/repo", "abc123", "cargo check -p kite-ctx");
        let k3 = check_singleflight_key("/repo", "abc124", "cargo check -p kite-ctx");
        assert_eq!(k1, k2);
        assert_ne!(k1, k3);
        assert!(k1.starts_with("sf_chk_"));

        let s1 = search_singleflight_key("/repo", 7, "SingleflightGroup");
        let s2 = search_singleflight_key("/repo", 7, "SingleflightGroup");
        let s3 = search_singleflight_key("/repo", 8, "SingleflightGroup");
        assert_eq!(s1, s2);
        assert_ne!(s1, s3);
        assert!(s1.starts_with("sf_srch_"));
        assert_ne!(k1, s1);

        let hub = global_singleflight_hub();
        let _ = hub.combined_stats();
    }

    #[test]
    fn cross_slot_check_keys_coalesce_identical_and_separate_modified_closures() {
        let shared_scope = "/repo";
        let untouched_fp = "hermetic_v1:slot_clean";
        let modified_fp = "hermetic_v1:slot_dirty";
        let cmd = "npx vitest run src/math.test.ts";

        let main_key = check_singleflight_key(shared_scope, untouched_fp, cmd);
        let clean_slot_key = check_singleflight_key(shared_scope, untouched_fp, cmd);
        let dirty_slot_key = check_singleflight_key(shared_scope, modified_fp, cmd);
        let other_repo_key = check_singleflight_key("/other-repo", untouched_fp, cmd);

        assert_eq!(main_key, clean_slot_key, "untouched slot must coalesce with main repo");
        assert_ne!(clean_slot_key, dirty_slot_key, "modified slot must execute independently");
        assert_ne!(main_key, other_repo_key, "distinct cache_scope_root must never collide");

        let group = Arc::new(SingleflightGroup::<String>::new());
        let exec_count = Arc::new(AtomicUsize::new(0));
        let barrier = Arc::new(Barrier::new(3));

        let g1 = Arc::clone(&group);
        let e1 = Arc::clone(&exec_count);
        let b1 = Arc::clone(&barrier);
        let k1 = main_key.clone();
        let t1 = thread::spawn(move || {
            b1.wait();
            g1.execute(&k1, || {
                e1.fetch_add(1, Ordering::SeqCst);
                thread::sleep(Duration::from_millis(50));
                Ok("clean-ok".to_string())
            })
        });

        let g2 = Arc::clone(&group);
        let e2 = Arc::clone(&exec_count);
        let b2 = Arc::clone(&barrier);
        let k2 = clean_slot_key.clone();
        let t2 = thread::spawn(move || {
            b2.wait();
            g2.execute(&k2, || {
                e2.fetch_add(1, Ordering::SeqCst);
                thread::sleep(Duration::from_millis(50));
                Ok("clean-ok".to_string())
            })
        });

        let g3 = Arc::clone(&group);
        let e3 = Arc::clone(&exec_count);
        let b3 = Arc::clone(&barrier);
        let k3 = dirty_slot_key.clone();
        let t3 = thread::spawn(move || {
            b3.wait();
            g3.execute(&k3, || {
                e3.fetch_add(1, Ordering::SeqCst);
                Ok("dirty-ok".to_string())
            })
        });

        assert_eq!(t1.join().unwrap().unwrap().value, "clean-ok");
        assert_eq!(t2.join().unwrap().unwrap().value, "clean-ok");
        assert_eq!(t3.join().unwrap().unwrap().value, "dirty-ok");
        assert_eq!(exec_count.load(Ordering::SeqCst), 2, "clean slots coalesce (1), dirty slot runs independently (1)");
        assert_eq!(group.stats().coalesced_followers, 1);
    }
}
