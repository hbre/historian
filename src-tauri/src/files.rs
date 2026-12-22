//! File access for the host window: only what reading a log needs.

use std::fs::{File, OpenOptions};
use std::io::{self, ErrorKind, Read};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use tauri::ipc::Response;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    is_file: bool,
    is_directory: bool,
}

/// `None` if there is nothing at this path; a file that cannot be reached is an error.
#[tauri::command]
pub async fn fs_stat(path: PathBuf) -> Result<Option<Entry>, String> {
    stat(&path).map_err(|error| describe(&path, &error))
}

fn stat(path: &Path) -> io::Result<Option<Entry>> {
    match std::fs::metadata(path) {
        Ok(data) => Ok(Some(Entry {
            is_file: data.is_file(),
            is_directory: data.is_dir(),
        })),
        Err(error) if matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => {
            Ok(None)
        }
        Err(error) => Err(error),
    }
}

fn describe(path: &Path, error: &io::Error) -> String {
    format!("\"{}\" cannot be read: {error}", path.display())
}

/// Largest file that is read, as `MAX_OUTPUT` in git.rs.
const MAX_FILE: u64 = 64 * 1024 * 1024;

#[tauri::command]
pub async fn fs_read(path: PathBuf) -> Result<Response, String> {
    read(&path, MAX_FILE)
        .map(Response::new)
        .map_err(|error| describe(&path, &error))
}

/// A repository can contain links to anything: a pipe would block, a device has no end.
fn read(path: &Path, limit: u64) -> io::Result<Vec<u8>> {
    let file = open(path)?;
    if !file.metadata()?.is_file() {
        return Err(io::Error::other("it is not a regular file"));
    }
    let mut data = Vec::new();
    // The size of the file can change meanwhile, so the limit is for what is read.
    file.take(limit + 1).read_to_end(&mut data)?;
    if data.len() as u64 > limit {
        return Err(io::Error::other(format!(
            "it is larger than {} MB",
            limit / 1024 / 1024
        )));
    }
    Ok(data)
}

fn open(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::custom_flags(&mut options, libc::O_NONBLOCK);
    options.open(path)
}

/// Renamed into place, so that a crash cannot leave half a file.
pub fn replace_file(file: &Path, data: &[u8]) -> io::Result<()> {
    if let Some(folder) = file.parent() {
        std::fs::create_dir_all(folder)?;
    }
    let new = file.with_extension("new");
    std::fs::write(&new, data)?;
    std::fs::rename(new, file)
}

fn is_program(path: &Path) -> bool {
    let Ok(data) = std::fs::metadata(path) else {
        return false;
    };
    #[cfg(unix)]
    if std::os::unix::fs::PermissionsExt::mode(&data.permissions()) & 0o111 == 0 {
        return false;
    }
    data.is_file()
}

/// `name` is a program in one of the folders, an absolute path or a path in the home folder.
fn find_program(name: &str, folders: &[PathBuf], home: Option<&Path>) -> Option<PathBuf> {
    let candidates = if let Some(path) = name.strip_prefix("~/") {
        vec![home?.join(path)]
    } else if Path::new(name).is_absolute() {
        vec![name.into()]
    } else {
        folders.iter().map(|folder| folder.join(name)).collect()
    };
    candidates
        .into_iter()
        // A relative folder in PATH would be the one the app was started in.
        .find(|path| path.is_absolute() && is_program(path))
}

/// The path of each program, `None` if it is not installed.
#[tauri::command]
pub async fn fs_programs(app: AppHandle, names: Vec<String>) -> Vec<Option<PathBuf>> {
    let folders: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|path| std::env::split_paths(&path).collect())
        .unwrap_or_default();
    let home = app.path().home_dir().ok();
    names
        .iter()
        .map(|name| find_program(name, &folders, home.as_deref()))
        .collect()
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Location {
    /// The nearest existing folder, to ask Git for the repository.
    dir: PathBuf,
    /// The real path of the target, which need not exist (deleted files). A symlink counts as
    /// itself, because Git tracks the link.
    path: PathBuf,
    /// Where a symlink leads, for a link that is in no repository.
    #[serde(skip_serializing_if = "Option::is_none")]
    linked: Option<PathBuf>,
}

#[tauri::command]
pub async fn fs_locate(cwd: PathBuf, target: PathBuf) -> Location {
    locate(&cwd.join(target))
}

fn locate(target: &Path) -> Location {
    // With `/.` or `/` at the end, or as the current folder, a link is followed by the system.
    let is_link = std::fs::symlink_metadata(target).is_ok_and(|data| data.is_symlink());
    match (target.parent(), target.file_name()) {
        (Some(parent), Some(name)) if is_link => {
            let parent = locate_real(parent);
            Location {
                path: parent.path.join(name),
                dir: parent.dir,
                linked: target.canonicalize().ok(),
            }
        }
        _ => locate_real(target),
    }
}

fn locate_real(target: &Path) -> Location {
    if let Ok(path) = target.canonicalize() {
        let dir = match path.parent() {
            Some(parent) if !path.is_dir() => parent.to_owned(),
            _ => path.clone(),
        };
        return Location {
            dir,
            path,
            linked: None,
        };
    }
    match (target.parent(), target.file_name()) {
        (Some(parent), Some(name)) => {
            let found = locate_real(parent);
            Location {
                path: found.path.join(name),
                dir: found.dir,
                linked: None,
            }
        }
        _ => Location {
            dir: target.to_owned(),
            path: target.to_owned(),
            linked: None,
        },
    }
}

#[tauri::command]
pub async fn pick_folder(app: AppHandle) -> Option<PathBuf> {
    let picked = app
        .dialog()
        .file()
        .set_title("Open a Git repository")
        .blocking_pick_folder()?;
    picked.into_path().ok()
}

/// The file the user chose in the save dialog; only this one can be written.
#[derive(Default)]
pub struct PickedFile(Mutex<Option<PathBuf>>);

#[tauri::command]
pub async fn pick_save_file(
    app: AppHandle,
    picked: State<'_, PickedFile>,
    default_name: String,
) -> Result<Option<PathBuf>, ()> {
    let path = app
        .dialog()
        .file()
        .set_file_name(default_name)
        .blocking_save_file()
        .and_then(|file| file.into_path().ok());
    *picked.0.lock().unwrap() = path.clone();
    Ok(path)
}

#[tauri::command]
pub async fn write_picked_file(
    picked: State<'_, PickedFile>,
    path: PathBuf,
    data: Vec<u8>,
) -> Result<(), String> {
    if picked.0.lock().unwrap().take().as_ref() != Some(&path) {
        return Err(format!("{} was not chosen in a dialog.", path.display()));
    }
    std::fs::write(path, data).map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn reveal_file(app: AppHandle, path: PathBuf) -> Result<(), String> {
    app.opener()
        .reveal_item_in_dir(path)
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_folder::Folder;

    #[test]
    #[cfg(unix)]
    fn finds_programs_by_name_and_path() {
        let folders = ["/does/not/exist".into(), "bin".into(), "/bin".into()];
        let find = |name| find_program(name, &folders, Some(Path::new("/bin")));
        assert_eq!(find("sh"), Some("/bin/sh".into()));
        assert_eq!(find("/bin/sh"), Some("/bin/sh".into()));
        assert_eq!(find("~/sh"), Some("/bin/sh".into()));
        assert_eq!(find("no such program"), None);
        // Neither a folder nor a file that cannot be executed.
        assert_eq!(find("/bin"), None);
        assert_eq!(find("/etc/hosts"), None);
    }

    #[test]
    fn locates_folders_files_and_missing_files() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .canonicalize()
            .unwrap();
        let folder = locate(&root.join("src"));
        assert_eq!(
            (folder.dir, folder.path),
            (root.join("src"), root.join("src"))
        );
        let file = locate(&root.join("src/files.rs"));
        assert_eq!(
            (file.dir, file.path),
            (root.join("src"), root.join("src/files.rs"))
        );
        let gone = locate(&root.join("gone/deep.txt"));
        assert_eq!(
            (gone.dir, gone.path),
            (root.clone(), root.join("gone/deep.txt"))
        );
    }

    #[test]
    #[cfg(unix)]
    fn a_link_counts_as_itself() {
        use std::os::unix::fs::symlink;
        let folder = Folder::new("links");
        let root = folder.0.canonicalize().unwrap();
        std::fs::create_dir(root.join("real")).unwrap();
        symlink("/etc/hosts", root.join("file")).unwrap();
        symlink("real", root.join("folder")).unwrap();
        symlink("nowhere", root.join("dangling")).unwrap();
        let hosts = Path::new("/etc/hosts").canonicalize().unwrap();
        for (name, linked) in [("file", Some(hosts)), ("dangling", None)] {
            let found = locate(&root.join(name));
            assert_eq!((found.dir, found.path), (root.clone(), root.join(name)));
            assert_eq!(found.linked, linked);
        }
        let found = locate(&root.join("folder"));
        assert_eq!(found.path, root.join("folder"));
        assert_eq!(found.linked, Some(root.join("real")));
        // The way to a target is followed, and so is a link that is meant as a folder.
        let gone = locate(&root.join("folder/gone.txt"));
        assert_eq!(gone.path, root.join("real/gone.txt"));
        assert_eq!(locate(&root.join("folder/.")).path, root.join("real"));
    }

    #[test]
    #[cfg(unix)]
    fn reads_only_regular_files_up_to_the_limit() {
        let folder = Folder::new("read");
        let file = folder.0.join("file");
        std::fs::write(&file, "12345").unwrap();
        assert_eq!(read(&file, 5).unwrap(), b"12345");
        assert!(read(&file, 4).is_err());
        assert!(read(&folder.0, 5).is_err());
        let device = folder.0.join("device");
        std::os::unix::fs::symlink("/dev/zero", &device).unwrap();
        assert!(read(&device, 5).is_err());
        let pipe = folder.0.join("pipe");
        let created = std::process::Command::new("mkfifo").arg(&pipe).status();
        assert!(created.unwrap().success());
        // Nobody writes to it, so without O_NONBLOCK this would wait forever.
        assert!(read(&pipe, 5).is_err());
    }

    #[test]
    #[cfg(unix)]
    fn a_missing_file_is_not_an_error_but_an_unreachable_one_is() {
        let folder = Folder::new("stat");
        let (file, itself) = (folder.0.join("file"), folder.0.join("itself"));
        std::fs::write(&file, "").unwrap();
        std::os::unix::fs::symlink("itself", &itself).unwrap();
        assert!(stat(&file).unwrap().unwrap().is_file);
        assert!(stat(&folder.0.join("missing")).unwrap().is_none());
        assert!(stat(&file.join("below")).unwrap().is_none());
        assert!(stat(&itself).is_err());
    }
}
