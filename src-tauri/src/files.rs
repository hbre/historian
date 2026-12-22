//! File access for the host window: only what reading a log needs.

use std::io;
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

/// `None` if there is nothing at this path.
#[tauri::command]
pub async fn fs_stat(path: PathBuf) -> Option<Entry> {
    let data = std::fs::metadata(path).ok()?;
    Some(Entry {
        is_file: data.is_file(),
        is_directory: data.is_dir(),
    })
}

#[tauri::command]
pub async fn fs_read(path: PathBuf) -> Result<Response, String> {
    std::fs::read(path)
        .map(Response::new)
        .map_err(|error| error.to_string())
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
    /// The real path of the target, which need not exist (deleted files).
    path: PathBuf,
}

#[tauri::command]
pub async fn fs_locate(cwd: PathBuf, target: PathBuf) -> Location {
    locate(&cwd.join(target))
}

fn locate(target: &Path) -> Location {
    if let Ok(path) = target.canonicalize() {
        let dir = match path.parent() {
            Some(parent) if !path.is_dir() => parent.to_owned(),
            _ => path.clone(),
        };
        return Location { dir, path };
    }
    match (target.parent(), target.file_name()) {
        (Some(parent), Some(name)) => {
            let found = locate(parent);
            Location {
                path: found.path.join(name),
                dir: found.dir,
            }
        }
        _ => Location {
            dir: target.to_owned(),
            path: target.to_owned(),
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
}
