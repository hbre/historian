//! Runs `git` for the host window: the Rust half of `src/app/host/gitRunner.ts`, which implements
//! the `Runner` of `src/core/exec.ts`. No shell; arguments are passed on as an array.
//!
//! The prototype trusts no repository, so every call gets the environment of Restricted Mode
//! (`src/vscode/trust.ts`): Git must not fetch missing objects of a partial clone.

use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdout, Command, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde::Serialize;
use tauri::ipc::Response;
use tauri::State;

/// Output limit of `git_run`, as `MAX_BUFFER_BYTES` in exec.ts.
const MAX_OUTPUT: u64 = 64 * 1024 * 1024;
/// Only the end of stderr is kept.
const STDERR_LIMIT: usize = 8192;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum GitError {
    NotFound,
    MissingDirectory,
    Aborted,
    Timeout,
    Limit,
    Failed { code: Option<i32>, stderr: String },
}

struct Process {
    child: Mutex<Child>,
    output: Mutex<BufReader<ChildStdout>>,
    stderr: Arc<Mutex<Vec<u8>>>,
    stderr_reader: Mutex<Option<thread::JoinHandle<()>>>,
    /// Why the process was stopped from outside; wins over its exit code.
    stopped: Mutex<Option<GitError>>,
}

impl Process {
    fn spawn(args: &[String], cwd: &str, input: Option<String>) -> Result<Self, GitError> {
        if !Path::new(cwd).is_dir() {
            return Err(GitError::MissingDirectory);
        }
        let mut command = Command::new("git");
        // A group of its own, so that `terminate` also reaches the children of Git, which would
        // otherwise keep the pipes open.
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
        let mut child = command
            .args(args)
            .current_dir(cwd)
            .env_remove("GIT_DIR")
            .env_remove("GIT_WORK_TREE")
            .env_remove("GIT_INDEX_FILE")
            .env("LC_ALL", "C")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_NO_LAZY_FETCH", "1")
            .env("GIT_ALLOW_PROTOCOL", "")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| match error.kind() {
                ErrorKind::NotFound => GitError::NotFound,
                _ => GitError::Failed {
                    code: None,
                    stderr: error.to_string(),
                },
            })?;

        let mut stdin = child.stdin.take().expect("stdin is piped");
        if let Some(input) = input {
            // A thread, because Git may write output before it has read everything. A process that
            // ends early closes the pipe; its exit code is reported.
            thread::spawn(move || {
                let _ = stdin.write_all(input.as_bytes());
            });
        }

        let mut errors = child.stderr.take().expect("stderr is piped");
        let stderr = Arc::new(Mutex::new(Vec::new()));
        let tail = Arc::clone(&stderr);
        let stderr_reader = thread::spawn(move || {
            let mut chunk = [0; 4096];
            while let Ok(count) = errors.read(&mut chunk) {
                if count == 0 {
                    break;
                }
                let mut tail = tail.lock().unwrap();
                tail.extend_from_slice(&chunk[..count]);
                let excess = tail.len().saturating_sub(STDERR_LIMIT);
                tail.drain(..excess);
            }
        });

        let stdout = child.stdout.take().expect("stdout is piped");
        Ok(Self {
            child: Mutex::new(child),
            output: Mutex::new(BufReader::with_capacity(64 * 1024, stdout)),
            stderr,
            stderr_reader: Mutex::new(Some(stderr_reader)),
            stopped: Mutex::new(None),
        })
    }

    /// Ends the process; a running read then sees the end of the output.
    fn stop(&self, reason: GitError) {
        self.stopped.lock().unwrap().get_or_insert(reason);
        let mut child = self.child.lock().unwrap();
        // Not reaped yet, so the process ID still belongs to it.
        if let Ok(None) = child.try_wait() {
            terminate(&mut child);
        }
    }

    /// Waits for the end after the output was read completely.
    fn finish(&self) -> Result<(), GitError> {
        let status = loop {
            // The lock is released between the checks, so that `stop` is never blocked.
            if let Some(status) = self.child.lock().unwrap().try_wait().map_err(io_error)? {
                break status;
            }
            thread::sleep(Duration::from_millis(1));
        };
        if let Some(reader) = self.stderr_reader.lock().unwrap().take() {
            let _ = reader.join();
        }
        if let Some(reason) = self.stopped.lock().unwrap().clone() {
            return Err(reason);
        }
        if status.success() {
            return Ok(());
        }
        let stderr = String::from_utf8_lossy(&self.stderr.lock().unwrap())
            .trim()
            .to_owned();
        Err(GitError::Failed {
            code: status.code(),
            stderr,
        })
    }

    /// Runs `read` and stops the process if that takes longer than `timeout`.
    fn with_timeout<T>(self: &Arc<Self>, timeout: Duration, read: impl FnOnce() -> T) -> T {
        let (done, finished) = mpsc::channel::<()>();
        let process = Arc::clone(self);
        let watchdog = thread::spawn(move || {
            if finished.recv_timeout(timeout) == Err(mpsc::RecvTimeoutError::Timeout) {
                process.stop(GitError::Timeout);
            }
        });
        let result = read();
        drop(done);
        let _ = watchdog.join();
        result
    }

    fn read_all(&self) -> Result<Vec<u8>, GitError> {
        let mut bytes = Vec::new();
        let mut output = self.output.lock().unwrap();
        (&mut *output)
            .take(MAX_OUTPUT + 1)
            .read_to_end(&mut bytes)
            .map_err(io_error)?;
        if bytes.len() as u64 > MAX_OUTPUT {
            self.stop(GitError::Limit);
        }
        self.finish()?;
        Ok(bytes)
    }

    /// The next `count` NUL-terminated records, fewer only at the end. Between two calls nothing is
    /// read, so the pipe fills up and Git waits.
    fn read_records(&self, count: usize) -> Result<Vec<u8>, GitError> {
        let mut bytes = Vec::new();
        let mut output = self.output.lock().unwrap();
        for _ in 0..count {
            let read = output.read_until(0, &mut bytes).map_err(io_error)?;
            if read == 0 || bytes.last() != Some(&0) {
                self.finish()?;
                return Ok(bytes);
            }
        }
        // Stopped while the last records came out of the buffer.
        match self.stopped.lock().unwrap().clone() {
            Some(reason) => Err(reason),
            None => Ok(bytes),
        }
    }
}

fn io_error(error: std::io::Error) -> GitError {
    GitError::Failed {
        code: None,
        stderr: format!("Reading from Git failed: {error}"),
    }
}

/// SIGTERM to the process group, so that Git can remove its lock files.
#[cfg(unix)]
fn terminate(child: &mut Child) {
    // SAFETY: `kill` has no memory effects; the child is not reaped (see `Process::stop`).
    unsafe {
        libc::kill(-(child.id() as libc::pid_t), libc::SIGTERM);
    }
}

#[cfg(not(unix))]
fn terminate(child: &mut Child) {
    let _ = child.kill();
}

/// The running Git processes, by the ID that the host window gave them.
#[derive(Default)]
pub struct Processes {
    state: Mutex<ProcessTable>,
}

#[derive(Default)]
struct ProcessTable {
    running: HashMap<u64, Arc<Process>>,
    /// Stopped before they were started: commands can overtake each other.
    cancelled: HashSet<u64>,
}

impl Processes {
    fn start(
        &self,
        id: u64,
        args: &[String],
        cwd: &str,
        input: Option<String>,
    ) -> Result<Arc<Process>, GitError> {
        let process = Arc::new(Process::spawn(args, cwd, input)?);
        let mut state = self.state.lock().unwrap();
        if state.cancelled.remove(&id) {
            process.stop(GitError::Aborted);
            return Err(GitError::Aborted);
        }
        state.running.insert(id, Arc::clone(&process));
        Ok(process)
    }

    fn get(&self, id: u64) -> Option<Arc<Process>> {
        self.state.lock().unwrap().running.get(&id).cloned()
    }

    fn remove(&self, id: u64) {
        self.state.lock().unwrap().running.remove(&id);
    }

    fn stop(&self, id: u64) {
        let process = {
            let mut state = self.state.lock().unwrap();
            let process = state.running.remove(&id);
            if process.is_none() {
                state.cancelled.insert(id);
            }
            process
        };
        if let Some(process) = process {
            process.stop(GitError::Aborted);
            // Reaps the process; nobody may be reading.
            thread::spawn(move || process.finish());
        }
    }
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, GitError> + Send + 'static,
) -> Result<T, GitError> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .unwrap_or_else(|error| {
            Err(GitError::Failed {
                code: None,
                stderr: error.to_string(),
            })
        })
}

/// Runs Git and returns its whole output.
#[tauri::command]
pub async fn git_run(
    processes: State<'_, Arc<Processes>>,
    id: u64,
    args: Vec<String>,
    cwd: String,
    input: Option<String>,
    timeout_ms: u64,
) -> Result<Response, GitError> {
    let processes = Arc::clone(&processes);
    blocking(move || {
        let process = processes.start(id, &args, &cwd, input)?;
        let result = process.with_timeout(Duration::from_millis(timeout_ms), || process.read_all());
        processes.remove(id);
        result.map(Response::new)
    })
    .await
}

/// Starts Git; its output is fetched with `git_read` until `git_stop`.
#[tauri::command]
pub async fn git_open(
    processes: State<'_, Arc<Processes>>,
    id: u64,
    args: Vec<String>,
    cwd: String,
    input: Option<String>,
) -> Result<(), GitError> {
    let processes = Arc::clone(&processes);
    blocking(move || processes.start(id, &args, &cwd, input).map(|_| ())).await
}

#[tauri::command]
pub async fn git_read(
    processes: State<'_, Arc<Processes>>,
    id: u64,
    count: usize,
    timeout_ms: u64,
) -> Result<Response, GitError> {
    let process = processes.get(id).ok_or(GitError::Aborted)?;
    blocking(move || {
        process
            .with_timeout(Duration::from_millis(timeout_ms), || {
                process.read_records(count)
            })
            .map(Response::new)
    })
    .await
}

#[tauri::command]
pub fn git_stop(processes: State<'_, Arc<Processes>>, id: u64) {
    processes.stop(id);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|arg| arg.to_string()).collect()
    }

    /// A Git command that writes endless output, without a repository: an alias run by Git itself.
    fn endless() -> Vec<String> {
        args(&["-c", "alias.endless=!yes | tr '\\n' '\\0'", "endless"])
    }

    fn start(list: &[String]) -> Result<Arc<Process>, GitError> {
        Process::spawn(list, "/", None).map(Arc::new)
    }

    #[test]
    fn returns_the_output() {
        let bytes = start(&args(&["--version"])).unwrap().read_all().unwrap();
        assert!(bytes.starts_with(b"git version"));
    }

    #[test]
    fn reports_exit_code_and_stderr() {
        let error = start(&args(&["rev-parse", "--show-toplevel"]))
            .unwrap()
            .read_all()
            .unwrap_err();
        let GitError::Failed { code, stderr } = error else {
            panic!("unexpected {error:?}");
        };
        assert_eq!(code, Some(128));
        assert!(stderr.contains("not a git repository"));
    }

    #[test]
    fn reports_a_missing_directory() {
        let error = Process::spawn(&args(&["--version"]), "/does/not/exist", None).err();
        assert_eq!(error, Some(GitError::MissingDirectory));
    }

    #[test]
    fn passes_input_and_reads_records() {
        let input = "a\0b\0c\0".to_owned();
        let list = args(&["-c", "alias.echo=!cat", "echo"]);
        let process = Process::spawn(&list, "/", Some(input)).unwrap();
        assert_eq!(process.read_records(2).unwrap(), b"a\0b\0");
        assert_eq!(process.read_records(2).unwrap(), b"c\0");
        assert_eq!(process.read_records(2).unwrap(), b"");
    }

    #[test]
    fn limits_the_output() {
        let error = start(&endless()).unwrap().read_all().unwrap_err();
        assert_eq!(error, GitError::Limit);
    }

    #[test]
    fn times_out() {
        let process = start(&args(&["-c", "alias.wait=!exec sleep 30", "wait"])).unwrap();
        let begin = Instant::now();
        let result = process.with_timeout(Duration::from_millis(100), || process.read_records(1));
        assert_eq!(result, Err(GitError::Timeout));
        assert!(begin.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn stop_can_overtake_the_start() {
        let processes = Processes::default();
        processes.stop(7);
        let error = processes.start(7, &endless(), "/", None).err();
        assert_eq!(error, Some(GitError::Aborted));
        assert!(processes.get(7).is_none());
    }
}
