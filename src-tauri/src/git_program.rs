//! Which Git is started. Also part of the command `hist` (`bin/hist.rs`).

use std::path::PathBuf;

const NAME: &str = if cfg!(windows) { "git.exe" } else { "git" };

/// Git from an absolute folder in `PATH`, never from the repository (as `gitExecutable.ts`); by its
/// name if there is none, for the error.
pub fn git_program() -> PathBuf {
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .filter(|folder| folder.is_absolute())
        .map(|folder| folder.join(NAME))
        .find(|file| is_program(file))
        .unwrap_or_else(|| NAME.into())
}

#[cfg(not(unix))]
fn is_program(file: &std::path::Path) -> bool {
    file.is_file()
}

#[cfg(unix)]
fn is_program(file: &std::path::Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(file)
        .is_ok_and(|data| data.is_file() && data.permissions().mode() & 0o111 != 0)
}
