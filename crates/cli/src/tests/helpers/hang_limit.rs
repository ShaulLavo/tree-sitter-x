use std::{
    env,
    os::raw::c_void,
    process::{Stdio, abort},
    thread,
    time::{Duration, Instant},
};

use super::{allocations, c_tests::runner_command};

const CHILD_ENV: &str = "TREE_SITTER_HANG_LIMIT_CHILD";
const HANG_LIMIT: Duration = Duration::from_secs(30);
const MAX_ALLOCATION_SIZE: usize = 64 * 1024 * 1024;

/// Run the body of a test in a child process, and fail if it does not finish.
///
/// Code that loops forever inside the C library cannot be interrupted, and may allocate
/// memory without limit. The child is killed after a while, and aborts if it asks for a
/// very large block. `test_name` is the full name of the calling test.
pub fn run_with_hang_limit(test_name: &str, body: impl FnOnce()) {
    if env::var_os(CHILD_ENV).is_some() {
        limit_allocation_size();
        return body();
    }

    let mut child = runner_command(&env::current_exe().unwrap())
        .args([test_name, "--exact", "--nocapture"])
        .env(CHILD_ENV, "1")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();

    let start = Instant::now();
    while child.try_wait().unwrap().is_none() && start.elapsed() < HANG_LIMIT {
        thread::sleep(Duration::from_millis(10));
    }
    let is_hanging = child.try_wait().unwrap().is_none();
    if is_hanging {
        child.kill().unwrap();
    }

    let output = child.wait_with_output().unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(!is_hanging, "{test_name} hangs\n{stdout}\n{stderr}");
    assert!(
        output.status.success() && stdout.contains("1 passed"),
        "{test_name} failed ({})\n{stdout}\n{stderr}",
        output.status
    );
}

fn limit_allocation_size() {
    unsafe {
        tree_sitter::set_allocator(Some(tree_sitter::Allocator {
            malloc: allocations::ts_record_malloc,
            calloc: allocations::ts_record_calloc,
            realloc: limited_realloc,
            free: allocations::ts_record_free,
        }));
    }
}

unsafe extern "C" fn limited_realloc(ptr: *mut c_void, size: usize) -> *mut c_void {
    if size > MAX_ALLOCATION_SIZE {
        eprintln!("aborting: the library asked for {size} bytes");
        abort();
    }
    unsafe { allocations::ts_record_realloc(ptr, size) }
}
