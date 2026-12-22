//! `hist [path]`: starts the app from a terminal on Windows, as `bin/historian` does on macOS. A
//! program and not a script, because `cmd.exe` would interpret the names of files.

#[path = "../git_program.rs"]
mod git_program;

use std::ffi::OsString;
use std::path::PathBuf;
use std::process::{Command, ExitCode, Stdio};

const USAGE: &str = "Usage: hist [path]
       hist --help

Opens the log of the Git repository that contains the current directory, or the
log of a file or directory, in a window of the Historian app.

The app is historian.exe in the folder of this program, or HISTORIAN_APP.";

#[derive(Debug, PartialEq)]
enum Request {
    Help,
    Log(Option<OsString>),
}

fn parse(args: impl IntoIterator<Item = OsString>) -> Result<Request, String> {
    let mut target = None;
    let mut options = true;
    for arg in args {
        let text = arg.to_string_lossy();
        if options && text == "--" {
            options = false;
            continue;
        }
        if options && (text == "-h" || text == "--help") {
            return Ok(Request::Help);
        }
        if options && text.starts_with('-') {
            return Err(format!("unknown option: {text}"));
        }
        if target.is_some() {
            return Err("only one path is supported".into());
        }
        // `"a b\"`: the backslash escapes the quote, which no path can contain.
        let path = match text.strip_suffix('"') {
            Some(path) => path.into(),
            None => arg.clone(),
        };
        if path.is_empty() {
            return Err("the path must not be empty".into());
        }
        target = Some(path);
    }
    Ok(Request::Log(target))
}

fn app() -> Result<PathBuf, String> {
    let app = match std::env::var_os("HISTORIAN_APP") {
        Some(app) => app.into(),
        None => std::env::current_exe()
            .map_err(|error| error.to_string())?
            .with_file_name("historian.exe"),
    };
    if app.is_absolute() && app.is_file() {
        Ok(app)
    } else {
        Err(format!("the app was not found: {}", app.display()))
    }
}

fn in_repository() -> Result<bool, String> {
    Command::new(git_program::git_program())
        .args(["rev-parse", "--show-toplevel"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|status| status.success())
        .map_err(|error| format!("Git cannot be started: {error}"))
}

/// The app would keep the output of this program open, and who reads it would wait for its end.
#[cfg(windows)]
fn keep_output() {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::{SetHandleInformation, HANDLE_FLAG_INHERIT};
    for handle in [
        std::io::stdin().as_raw_handle(),
        std::io::stdout().as_raw_handle(),
        std::io::stderr().as_raw_handle(),
    ] {
        // SAFETY: fails for a handle that is missing.
        unsafe { SetHandleInformation(handle, HANDLE_FLAG_INHERIT, 0) };
    }
}

#[cfg(not(windows))]
fn keep_output() {}

fn open(target: Option<OsString>) -> Result<(), String> {
    if target.is_none() && !in_repository()? {
        let folder = std::env::current_dir().unwrap_or_default();
        return Err(format!(
            "not inside a Git working tree: {}",
            folder.display()
        ));
    }
    let app = app()?;
    keep_output();
    Command::new(&app)
        .args(target)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("cannot run {}: {error}", app.display()))
}

fn main() -> ExitCode {
    match parse(std::env::args_os().skip(1)) {
        Ok(Request::Help) => {
            println!("{USAGE}");
            ExitCode::SUCCESS
        }
        Ok(Request::Log(target)) => match open(target) {
            Ok(()) => ExitCode::SUCCESS,
            Err(message) => {
                eprintln!("hist: {message}");
                ExitCode::from(1)
            }
        },
        Err(message) => {
            eprintln!("hist: {message}\n\n{USAGE}");
            ExitCode::from(2)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parsed(args: &[&str]) -> Result<Request, String> {
        parse(args.iter().map(OsString::from))
    }

    #[test]
    fn takes_one_path_as_it_is() {
        let log = |path: &str| Ok(Request::Log(Some(path.into())));
        assert_eq!(parsed(&[]), Ok(Request::Log(None)));
        assert_eq!(parsed(&["--help"]), Ok(Request::Help));
        for path in [r"x&.\ran.cmd", "a,b.txt", "a=b.txt", "%PATH%", r"a b\"] {
            assert_eq!(parsed(&[path]), log(path));
        }
        assert_eq!(parsed(&["a b\""]), log("a b"));
        assert_eq!(parsed(&["--", "-x"]), log("-x"));
        for refused in [&["-x"][..], &["a", "b"], &[""], &["\""]] {
            assert!(parsed(refused).is_err());
        }
    }
}
