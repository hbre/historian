//! An AppImage starts the app in the folder where it is mounted, with variables that lead to the
//! libraries inside. The app needs them, but Git and the diff tools belong to the system.

use std::env;
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::Command;

/// Where the AppImage is mounted, `None` if this is another kind of installation. A program that
/// was started by some other AppImage has these variables too.
fn mounted() -> Option<PathBuf> {
    env::var_os("APPIMAGE")?;
    let folder = PathBuf::from(env::var_os("APPDIR")?);
    is_in(&env::current_exe().ok()?, &folder).then_some(folder)
}

/// The path of the running program is a real one, but the temporary folder can be a symlink.
fn is_in(program: &Path, folder: &Path) -> bool {
    folder
        .canonicalize()
        .is_ok_and(|folder| program.starts_with(folder))
}

/// Goes to the folder of the user, which is also what a second start tells the running app. Before
/// any thread is started.
pub fn prepare() {
    if mounted().is_none() {
        return;
    }
    // Without FUSE the AppImage is unpacked instead of mounted, and then there is no `OWD`. Its start
    // scripts leave `PWD` alone.
    if let Some(folder) = env::var_os("OWD").or_else(|| env::var_os("PWD")) {
        // If it is gone, the app asks for a repository.
        let _ = env::set_current_dir(folder);
    }
    // Would win over the color theme of the settings.
    if env::var_os("APPIMAGE_GTK_THEME").is_none() {
        env::remove_var("GTK_THEME");
    }
}

/// Goes back into the AppImage: its WebKit finds its other programs only from there. After the
/// folder of the user was read, before the first window.
pub fn enter() {
    if let Some(folder) = mounted() {
        let _ = env::set_current_dir(folder.join("usr"));
    }
}

/// The value without the paths in the folders; `None` if nothing is left.
fn outside(value: &OsStr, folders: &[PathBuf]) -> Option<OsString> {
    let paths = env::split_paths(value)
        .filter(|path| !path.as_os_str().is_empty() && !starts_with_any(path, folders));
    env::join_paths(paths)
        .ok()
        .filter(|paths| !paths.is_empty())
}

fn starts_with_any(path: &Path, folders: &[PathBuf]) -> bool {
    folders.iter().any(|folder| path.starts_with(folder))
}

/// Takes what belongs to the AppImage out of the environment of a program of the system.
pub fn clean_environment(command: &mut Command) {
    let Some(folder) = mounted() else {
        return;
    };
    // The start scripts use the path as it was given and the real one.
    let real = folder.canonicalize().unwrap_or_else(|_| folder.clone());
    let folders = [folder, real];
    for name in [
        "APPDIR",
        "APPIMAGE",
        "ARGV0",
        "OWD",
        "PYTHONDONTWRITEBYTECODE",
    ] {
        command.env_remove(name);
    }
    for (name, value) in env::vars_os() {
        if env::split_paths(&value).any(|path| starts_with_any(&path, &folders)) {
            match outside(&value, &folders) {
                Some(value) => command.env(name, value),
                None => command.env_remove(name),
            };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_folder::Folder;

    #[test]
    fn keeps_only_the_paths_of_the_system() {
        let folders = ["/tmp/.mount_x".into(), "/real/.mount_x".into()];
        let outside = |value: &str| outside(value.as_ref(), &folders);
        assert_eq!(
            outside("/tmp/.mount_x/usr/bin/:/usr/bin:/tmp/.mount_xy:/bin"),
            Some("/usr/bin:/tmp/.mount_xy:/bin".into())
        );
        assert_eq!(outside("/tmp/.mount_x/usr/lib:/real/.mount_x//lib:"), None);
    }

    #[test]
    fn finds_the_program_behind_a_symlink() {
        let folder = Folder::new("appimage");
        let real = folder.0.canonicalize().unwrap().join("real");
        std::fs::create_dir(&real).unwrap();
        std::os::unix::fs::symlink(&real, folder.0.join("link")).unwrap();
        let program = real.join("usr/bin/historian-app");
        assert!(is_in(&program, &folder.0.join("link")));
        assert!(is_in(&program, &real));
        assert!(!is_in(&program, &folder.0.join("missing")));
        assert!(!is_in(Path::new("/usr/bin/historian-app"), &real));
    }
}
