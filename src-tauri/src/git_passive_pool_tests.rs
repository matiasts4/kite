use crate::git_passive_pool::{
    run_passive_git, run_passive_git_command, PassiveGitError, PassiveGitOutput, PassiveGitPool,
    MAX_CONCURRENT_PASSIVE_GIT, PASSIVE_GIT_MAX_STDOUT_BYTES, PASSIVE_GIT_PREFIX_ARGS,
    PASSIVE_GIT_TIMEOUT,
};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Barrier, Condvar, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

fn temp_test_dir(label: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join(format!(
        "kite_passive_pool_{label}_{}_{}",
        std::process::id(),
        nanos
    ));
    std::fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn ok_output(payload: &[u8]) -> PassiveGitOutput {
    PassiveGitOutput {
        status_code: Some(0),
        success: true,
        stdout: payload.to_vec(),
        stderr: Vec::new(),
        truncated: false,
    }
}

#[test]
fn passive_git_prefix_args_disable_locks_and_fsmonitor() {
    assert_eq!(PASSIVE_GIT_MAX_STDOUT_BYTES, 16 * 1024 * 1024);
    assert_eq!(PASSIVE_GIT_TIMEOUT, Duration::from_secs(5));
    assert!(PASSIVE_GIT_PREFIX_ARGS.contains(&"--no-optional-locks"));
    assert!(PASSIVE_GIT_PREFIX_ARGS.contains(&"diff.autoRefreshIndex=false"));
    assert!(PASSIVE_GIT_PREFIX_ARGS.contains(&"core.fsmonitor=false"));
}

#[test]
fn concurrency_bound_never_exceeds_max_concurrent_passive_git() {
    let pool = Arc::new(PassiveGitPool::new());
    let dir = PathBuf::from("synthetic-concurrency-worktree");
    let current_active = Arc::new(AtomicUsize::new(0));
    let peak_active = Arc::new(AtomicUsize::new(0));
    let start_barrier = Arc::new(Barrier::new(6));

    let mut handles = Vec::new();
    for idx in 0..6 {
        let pool = Arc::clone(&pool);
        let dir = dir.clone();
        let current_active = Arc::clone(&current_active);
        let peak_active = Arc::clone(&peak_active);
        let start_barrier = Arc::clone(&start_barrier);

        handles.push(thread::spawn(move || {
            start_barrier.wait();
            let key = format!("cmd-{idx}");
            pool.run_with_flight_for_test(&dir, &key, 0, || {
                let now = current_active.fetch_add(1, Ordering::SeqCst) + 1;
                peak_active.fetch_max(now, Ordering::SeqCst);
                thread::sleep(Duration::from_millis(40));
                current_active.fetch_sub(1, Ordering::SeqCst);
                Ok(ok_output(key.as_bytes()))
            })
            .expect("synthetic run succeeds");
        }));
    }

    for handle in handles {
        handle.join().expect("worker thread joins");
    }

    let observed_peak = peak_active.load(Ordering::SeqCst);
    assert!(
        observed_peak <= MAX_CONCURRENT_PASSIVE_GIT,
        "peak concurrency {observed_peak} exceeded {MAX_CONCURRENT_PASSIVE_GIT}"
    );
    assert_eq!(observed_peak, MAX_CONCURRENT_PASSIVE_GIT);
}

#[test]
fn flight_coalescing_runs_underlying_work_once_for_four_callers() {
    let pool = Arc::new(PassiveGitPool::new());
    let dir = PathBuf::from("synthetic-coalesce-worktree");
    let executions = Arc::new(AtomicUsize::new(0));
    let entered = Arc::new((Mutex::new(false), Condvar::new()));
    let release = Arc::new((Mutex::new(false), Condvar::new()));

    // Start leader first and wait until it is inside the work closure.
    let leader_pool = Arc::clone(&pool);
    let leader_dir = dir.clone();
    let leader_exec = Arc::clone(&executions);
    let leader_entered = Arc::clone(&entered);
    let leader_release = Arc::clone(&release);
    let leader = thread::spawn(move || {
        leader_pool.run_with_flight_for_test(&leader_dir, "status", 0, || {
            leader_exec.fetch_add(1, Ordering::SeqCst);
            {
                let (lock, cv) = &*leader_entered;
                let mut started = lock.lock().expect("lock entered");
                *started = true;
                cv.notify_all();
            }
            {
                let (lock, cv) = &*leader_release;
                let mut go = lock.lock().expect("lock release");
                while !*go {
                    go = cv.wait(go).expect("wait release");
                }
            }
            Ok(ok_output(b"shared-scan-result"))
        })
    });

    {
        let (lock, cv) = &*entered;
        let mut started = lock.lock().expect("lock entered");
        while !*started {
            started = cv.wait(started).expect("wait entered");
        }
    }

    let mut followers = Vec::new();
    for _ in 0..3 {
        let p = Arc::clone(&pool);
        let d = dir.clone();
        let e = Arc::clone(&executions);
        followers.push(thread::spawn(move || {
            p.run_with_flight_for_test(&d, "status", 0, || {
                e.fetch_add(1, Ordering::SeqCst);
                Ok(ok_output(b"follower-should-not-run"))
            })
        }));
    }

    // Give followers a moment to attach to the in-flight entry, then release leader.
    thread::sleep(Duration::from_millis(30));
    {
        let (lock, cv) = &*release;
        let mut go = lock.lock().expect("lock release");
        *go = true;
        cv.notify_all();
    }

    let leader_res = leader.join().expect("leader joins").expect("leader ok");
    assert_eq!(leader_res.stdout, b"shared-scan-result");
    for f in followers {
        let res = f.join().expect("follower joins").expect("follower ok");
        assert_eq!(res.stdout, b"shared-scan-result");
    }
    assert_eq!(executions.load(Ordering::SeqCst), 1);
}

#[test]
fn stale_read_barrier_bypasses_pre_mutation_inflight_scan() {
    let pool = Arc::new(PassiveGitPool::new());
    let dir = PathBuf::from("synthetic-barrier-worktree");
    let entered = Arc::new((Mutex::new(false), Condvar::new()));
    let release = Arc::new((Mutex::new(false), Condvar::new()));

    let p1 = Arc::clone(&pool);
    let d1 = dir.clone();
    let e1 = Arc::clone(&entered);
    let r1 = Arc::clone(&release);
    let stale_handle = thread::spawn(move || {
        p1.run_with_flight_for_test(&d1, "status", 0, || {
            {
                let (lock, cv) = &*e1;
                let mut started = lock.lock().expect("lock entered");
                *started = true;
                cv.notify_all();
            }
            {
                let (lock, cv) = &*r1;
                let mut go = lock.lock().expect("lock release");
                while !*go {
                    go = cv.wait(go).expect("wait release");
                }
            }
            Ok(ok_output(b"stale-pre-mutation"))
        })
    });

    {
        let (lock, cv) = &*entered;
        let mut started = lock.lock().expect("lock entered");
        while !*started {
            started = cv.wait(started).expect("wait entered");
        }
    }

    // Mutation occurs while stale scan is still in flight.
    let post_mutation_gen = pool.invalidate_worktree(&dir);
    assert_eq!(post_mutation_gen, 1);

    let p2 = Arc::clone(&pool);
    let d2 = dir.clone();
    let fresh_handle = thread::spawn(move || {
        p2.run_with_flight_for_test(&d2, "status", post_mutation_gen, || {
            Ok(ok_output(b"fresh-post-mutation"))
        })
    });

    // Release the stale scan so the fresh caller can proceed after the barrier.
    thread::sleep(Duration::from_millis(25));
    {
        let (lock, cv) = &*release;
        let mut go = lock.lock().expect("lock release");
        *go = true;
        cv.notify_all();
    }

    let stale_out = stale_handle.join().expect("stale joins").expect("stale ok");
    let fresh_out = fresh_handle.join().expect("fresh joins").expect("fresh ok");
    assert_eq!(stale_out.stdout, b"stale-pre-mutation");
    assert_eq!(fresh_out.stdout, b"fresh-post-mutation");
}

#[test]
fn real_run_passive_git_and_bounds_enforcement() {
    let dir = temp_test_dir("real_git");
    let init = crate::hidden_exec::hidden_command("git")
        .current_dir(&dir)
        .args(["init"])
        .output()
        .expect("git init runs");
    assert!(init.status.success(), "git init succeeded");

    std::fs::write(dir.join("hello.txt"), "world\n").expect("write untracked file");

    let status = run_passive_git(&dir, &["status", "--porcelain"]).expect("passive git status");
    assert!(status.success);
    let stdout = String::from_utf8_lossy(&status.stdout);
    assert!(stdout.contains("hello.txt"), "expected hello.txt in: {stdout}");

    // Timeout enforcement against a synthetic slow git alias.
    let timed_out = run_passive_git_command(
        &dir,
        &["-c", "alias.slow=!sleep 2", "slow"],
        Duration::from_millis(50),
        PASSIVE_GIT_MAX_STDOUT_BYTES,
    );
    assert!(
        matches!(timed_out, Err(PassiveGitError::TimedOut(_))),
        "expected TimedOut, got: {timed_out:?}"
    );

    // Output cap enforcement.
    let capped = run_passive_git_command(
        &dir,
        &["status", "--porcelain"],
        PASSIVE_GIT_TIMEOUT,
        2,
    );
    assert!(
        matches!(capped, Err(PassiveGitError::OutputTooLarge { limit_bytes: 2 })),
        "expected OutputTooLarge, got: {capped:?}"
    );

    let _ = std::fs::remove_dir_all(&dir);
}
