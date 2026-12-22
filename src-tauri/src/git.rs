//! Runs `git` for the host window: the Rust half of `src/app/host/gitRunner.ts`, which implements
//! the `Runner` of `src/core/exec.ts`. No shell; arguments are passed on as an array.
//!
//! In a repository that the user does not trust, a call gets the environment of Restricted Mode
//! (`src/vscode/trust.ts`): Git must not fetch missing objects of a partial clone. External diff
//! tools are refused there.

use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdout, Command, Stdio};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::thread;
use std::time::Duration;

use serde::Serialize;
use tauri::ipc::Response;
use tauri::State;
#[cfg(windows)]
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

use crate::files::find_in_path;
use crate::process_group::Group;
use crate::trust::TrustStore;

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
    /// `git_launch` in a repository that the user does not trust.
    Untrusted,
    Failed {
        code: Option<i32>,
        stderr: String,
    },
}

/// `git <args>` without the inherited variables that would redirect it to another repository.
fn git_command(args: &[String], cwd: &str) -> Command {
    let mut command = Command::new(git_program());
    command
        .args(args)
        .current_dir(cwd)
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_INDEX_FILE")
        .env("GIT_TERMINAL_PROMPT", "0");
    command
}

/// Git from an absolute folder in `PATH`, never from the repository (as `gitExecutable.ts`); by its
/// name if there is none, for the error.
fn git_program() -> PathBuf {
    static FOUND: OnceLock<PathBuf> = OnceLock::new();
    if let Some(found) = FOUND.get() {
        return found.clone();
    }
    match find_in_path("git") {
        Some(found) => FOUND.get_or_init(|| found).clone(),
        // Git may be installed while the app is running.
        None => "git".into(),
    }
}

fn start_error(error: std::io::Error) -> GitError {
    match error.kind() {
        ErrorKind::NotFound => GitError::NotFound,
        _ => GitError::Failed {
            code: None,
            stderr: error.to_string(),
        },
    }
}

struct Process {
    child: Mutex<Child>,
    group: Group,
    output: Mutex<BufReader<ChildStdout>>,
    stderr: Arc<Mutex<Vec<u8>>>,
    stderr_reader: Mutex<Option<thread::JoinHandle<()>>>,
    /// Why the process was stopped from outside; wins over its exit code.
    stopped: Mutex<Option<GitError>>,
}

impl Process {
    fn spawn(
        args: &[String],
        cwd: &str,
        input: Option<String>,
        trusted: bool,
    ) -> Result<Self, GitError> {
        if !Path::new(cwd).is_dir() {
            return Err(GitError::MissingDirectory);
        }
        let mut command = git_command(args, cwd);
        command.env("LC_ALL", "C").env("GIT_OPTIONAL_LOCKS", "0");
        if !trusted {
            command
                .env("GIT_NO_LAZY_FETCH", "1")
                .env("GIT_ALLOW_PROTOCOL", "");
        }
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let (mut child, group) = Group::spawn(&mut command).map_err(start_error)?;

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
            group,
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
            self.group.terminate(&child);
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

/// The running Git processes, by the ID that the host window gave them.
pub struct Processes {
    trust: Arc<TrustStore>,
    state: Mutex<ProcessTable>,
}

#[derive(Default)]
struct ProcessTable {
    running: HashMap<u64, Arc<Process>>,
    /// Stopped before they were started: commands can overtake each other.
    cancelled: HashSet<u64>,
    /// The app ends; nothing new is started.
    closed: bool,
}

impl Processes {
    pub fn new(trust: Arc<TrustStore>) -> Self {
        Self {
            trust,
            state: Mutex::default(),
        }
    }

    fn start(
        &self,
        id: u64,
        args: &[String],
        cwd: &str,
        input: Option<String>,
    ) -> Result<Arc<Process>, GitError> {
        let trusted = self.trust.is_trusted(Path::new(cwd));
        let process = Arc::new(Process::spawn(args, cwd, input, trusted)?);
        let mut state = self.state.lock().unwrap();
        if state.cancelled.remove(&id) || state.closed {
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

    /// At the end of the app: Git has its own process group and would keep running, for example a
    /// search through the whole history. Not for `git_launch`, whose window stays open.
    pub fn stop_all(&self) {
        let running = {
            let mut state = self.state.lock().unwrap();
            state.closed = true;
            std::mem::take(&mut state.running)
        };
        for process in running.into_values() {
            process.stop(GitError::Aborted);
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

/// Starts a Git command that opens a window of its own (`git difftool`) and waits for its end.
/// No timeout; it keeps running if the app ends.
#[tauri::command]
pub async fn git_launch(
    trust: State<'_, Arc<TrustStore>>,
    args: Vec<String>,
    cwd: String,
) -> Result<(), GitError> {
    if !trust.is_trusted(Path::new(&cwd)) {
        return Err(GitError::Untrusted);
    }
    blocking(move || launch(&args, &cwd)).await
}

fn launch(args: &[String], cwd: &str) -> Result<(), GitError> {
    let mut command = git_command(args, cwd);
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    // No console window for Git; the windows of the tool are not affected.
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, CREATE_NO_WINDOW);
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(start_error)?;
    let mut tail = Vec::new();
    let mut chunk = [0; 4096];
    let mut errors = child.stderr.take().expect("stderr is piped");
    while let Ok(count @ 1..) = errors.read(&mut chunk) {
        tail.extend_from_slice(&chunk[..count]);
        tail.drain(..tail.len().saturating_sub(STDERR_LIMIT));
    }
    let status = child.wait().map_err(io_error)?;
    if status.success() {
        return Ok(());
    }
    Err(GitError::Failed {
        code: status.code(),
        stderr: String::from_utf8_lossy(&tail).trim().to_owned(),
    })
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
        Process::spawn(list, "/", None, false).map(Arc::new)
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
        let error = Process::spawn(&args(&["--version"]), "/does/not/exist", None, false).err();
        assert_eq!(error, Some(GitError::MissingDirectory));
    }

    #[test]
    fn passes_input_and_reads_records() {
        let input = "a\0b\0c\0".to_owned();
        let list = args(&["-c", "alias.echo=!cat", "echo"]);
        let process = Process::spawn(&list, "/", Some(input), false).unwrap();
        assert_eq!(process.read_records(2).unwrap(), b"a\0b\0");
        assert_eq!(process.read_records(2).unwrap(), b"c\0");
        assert_eq!(process.read_records(2).unwrap(), b"");
    }

    #[test]
    fn only_a_trusted_repository_may_use_the_network() {
        let list = args(&[
            "-c",
            "alias.print=!echo \"[${GIT_ALLOW_PROTOCOL-unset}]${GIT_NO_LAZY_FETCH-unset}\"",
            "print",
        ]);
        let output = |trusted| {
            let process = Process::spawn(&list, "/", None, trusted).unwrap();
            String::from_utf8(process.read_all().unwrap()).unwrap()
        };
        assert_eq!(output(false).trim(), "[]1");
        assert_eq!(output(true).trim(), "[unset]unset");
    }

    #[test]
    fn a_launched_command_reports_its_error() {
        assert_eq!(launch(&args(&["--version"]), "/"), Ok(()));
        let error = launch(
            &args(&["-c", "alias.bad=!echo oops >&2; exit 3", "bad"]),
            "/",
        );
        let GitError::Failed { stderr, .. } = error.unwrap_err() else {
            panic!("expected an exit code");
        };
        assert!(stderr.contains("oops"));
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

    /// On Windows also the wrapper `cmd\\git.exe`: all of them hold the pipe of the output.
    #[test]
    fn stops_the_children_too() {
        let list = args(&["-c", "alias.wait=!sleep 30; echo", "wait"]);
        let process = start(&list).unwrap();
        let begin = Instant::now();
        thread::sleep(Duration::from_millis(500));
        process.stop(GitError::Aborted);
        assert_eq!(process.read_all(), Err(GitError::Aborted));
        assert!(begin.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn stop_can_overtake_the_start() {
        let trust = TrustStore::load("/does/not/exist".into());
        let processes = Processes::new(Arc::new(trust));
        processes.stop(7);
        let error = processes.start(7, &endless(), "/", None).err();
        assert_eq!(error, Some(GitError::Aborted));
        assert!(processes.get(7).is_none());
    }

    #[test]
    fn stops_everything_at_the_end_of_the_app() {
        let trust = TrustStore::load("/does/not/exist".into());
        let processes = Processes::new(Arc::new(trust));
        let wait = args(&["-c", "alias.wait=!exec sleep 30", "wait"]);
        let begin = Instant::now();
        let running = processes.start(1, &wait, "/", None).unwrap();
        processes.stop_all();
        assert_eq!(running.read_records(1), Err(GitError::Aborted));
        let late = processes.start(2, &wait, "/", None).err();
        assert_eq!(late, Some(GitError::Aborted));
        assert!(begin.elapsed() < Duration::from_secs(10));
    }
}
