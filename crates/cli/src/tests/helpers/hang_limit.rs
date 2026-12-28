use std::{
    env,
    io::Read,
    os::raw::c_void,
    process::{Stdio, abort},
    thread,
    time::{Duration, Instant},
};

use super::{allocations, c_tests::runner_command};

const CHILD_ENV: &str = "TREE_SITTER_HANG_LIMIT_CHILD";
const HANG_LIMIT: Duration = Duration::from_secs(30);
const MAX_ALLOCATION_SIZE: usize = 64 * 1024 * 1024;

/// The full name of a test in the calling module, for `run_with_hang_limit`.
macro_rules! test_name {
    ($name:ident) => {
        module_path!()
            .split_once("::")
            .map(|(_, module)| format!("{module}::{}", stringify!($name)))
            .unwrap()
    };
}
pub(crate) use test_name;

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

    // A child that fills a pipe waits until it is read, so read while the child runs.
    let stdout = read_in_background(child.stdout.take().unwrap());
    let stderr = read_in_background(child.stderr.take().unwrap());

    let start = Instant::now();
    while child.try_wait().unwrap().is_none() && start.elapsed() < HANG_LIMIT {
        thread::sleep(Duration::from_millis(10));
    }
    let is_hanging = child.try_wait().unwrap().is_none();
    if is_hanging {
        child.kill().unwrap();
    }

    let status = child.wait().unwrap();
    let stdout = stdout.join().unwrap();
    let stderr = stderr.join().unwrap();
    assert!(!is_hanging, "{test_name} hangs\n{stdout}\n{stderr}");
    assert!(
        status.success() && stdout.contains("1 passed"),
        "{test_name} failed ({status})\n{stdout}\n{stderr}"
    );
}

fn read_in_background(mut pipe: impl Read + Send + 'static) -> thread::JoinHandle<String> {
    thread::spawn(move || {
        let mut output = Vec::new();
        pipe.read_to_end(&mut output).unwrap();
        String::from_utf8_lossy(&output).into_owned()
    })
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

#[test]
fn test_hang_limit_allows_more_output_than_a_pipe_holds() {
    let test_name = concat!(
        "tests::helpers::hang_limit::",
        "test_hang_limit_allows_more_output_than_a_pipe_holds"
    );
    run_with_hang_limit(test_name, || {
        let line = "x".repeat(1024);
        for _ in 0..1024 {
            println!("{line}");
            eprintln!("{line}");
        }
    });
}
