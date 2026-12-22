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

use crate::paths;
use crate::texts::{fill, text};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    is_file: bool,
    is_directory: bool,
}

/// `None` if there is nothing at this path; a file that cannot be reached is an error.
#[tauri::command]
pub async fn fs_stat(path: PathBuf) -> Result<Option<Entry>, String> {
    stat(&path).map_err(|error| describe(&path, &error.into()))
}

fn stat(path: &Path) -> io::Result<Option<Entry>> {
    match std::fs::metadata(path) {
        Ok(data) => Ok(Some(Entry {
            is_file: data.is_file(),
            is_directory: data.is_dir(),
        })),
        // Git knows names that Windows does not, for example with a colon.
        Err(error)
            if matches!(
                error.kind(),
                ErrorKind::NotFound | ErrorKind::NotADirectory | ErrorKind::InvalidFilename
            ) =>
        {
            Ok(None)
        }
        Err(error) => Err(error),
    }
}

#[derive(Debug)]
enum ReadError {
    Io(io::Error),
    NotRegular,
    /// The limit in bytes.
    TooLarge(u64),
}

impl From<io::Error> for ReadError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

fn describe(path: &Path, error: &ReadError) -> String {
    let path = ("path", &*path.to_string_lossy());
    match error {
        ReadError::Io(error) => fill(
            "native.file.unreadable",
            &[path, ("reason", &error.to_string())],
        ),
        ReadError::NotRegular => fill("native.file.notRegular", &[path]),
        ReadError::TooLarge(limit) => fill(
            "native.file.tooLarge",
            &[path, ("size", &(limit / 1024 / 1024).to_string())],
        ),
    }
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
fn read(path: &Path, limit: u64) -> Result<Vec<u8>, ReadError> {
    let file = open(path)?;
    if !is_regular(&file)? {
        return Err(ReadError::NotRegular);
    }
    let mut data = Vec::new();
    // The size of the file can change meanwhile, so the limit is for what is read.
    file.take(limit + 1).read_to_end(&mut data)?;
    if data.len() as u64 > limit {
        return Err(ReadError::TooLarge(limit));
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

#[cfg(not(windows))]
fn is_regular(file: &File) -> io::Result<bool> {
    Ok(file.metadata()?.is_file())
}

/// Some names are devices in every folder, for example `COM1`; the metadata does not tell.
#[cfg(windows)]
fn is_regular(file: &File) -> io::Result<bool> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{GetFileType, FILE_TYPE_DISK};
    // SAFETY: the handle is open.
    let kind = unsafe { GetFileType(file.as_raw_handle()) };
    Ok(kind == FILE_TYPE_DISK && file.metadata()?.is_file())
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

#[cfg(windows)]
fn is_program(path: &Path) -> bool {
    path.is_file()
}

#[cfg(not(windows))]
fn is_program(path: &Path) -> bool {
    let Ok(data) = std::fs::metadata(path) else {
        return false;
    };
    if std::os::unix::fs::PermissionsExt::mode(&data.permissions()) & 0o111 == 0 {
        return false;
    }
    data.is_file()
}

/// The file that is started for `path`. On Windows an `.exe` or a shell script, which the shell of
/// Git runs (`code` of VS Code). Never a `.cmd`: there, `cmd.exe` would interpret the names of the
/// files that are compared.
fn program_file(path: PathBuf) -> Option<PathBuf> {
    // A relative folder in PATH would be the one the app was started in.
    if !path.is_absolute() {
        return None;
    }
    #[cfg(windows)]
    if !path
        .extension()
        .is_some_and(|end| end.eq_ignore_ascii_case("exe"))
    {
        let mut program = path.clone().into_os_string();
        program.push(".exe");
        return Some(program.into())
            .filter(|program: &PathBuf| is_program(program))
            .or_else(|| Some(path).filter(|script| is_shell_script(script)));
    }
    Some(path).filter(|path| is_program(path))
}

#[cfg(windows)]
fn is_shell_script(path: &Path) -> bool {
    let mut start = [0; 2];
    is_program(path)
        && File::open(path).is_ok_and(|mut file| file.read_exact(&mut start).is_ok())
        && start == *b"#!"
}

/// `%ProgramFiles%/a/b` → the path; `None` if the variable is not set.
fn expand_variable(name: &str) -> Option<PathBuf> {
    let (variable, path) = name.strip_prefix('%')?.split_once("%/")?;
    Some(PathBuf::from(std::env::var_os(variable)?).join(path))
}

/// `name` is a program in one of the folders, an absolute path, a path in the home folder (`~/`) or
/// one in the folder that a variable names (`%ProgramFiles%/`).
fn find_program(name: &str, folders: &[PathBuf], home: Option<&Path>) -> Option<PathBuf> {
    // A path of another system. Here it would mean the root of a drive, where every user can create
    // folders.
    if cfg!(windows) && name.starts_with('/') {
        return None;
    }
    let candidates = if let Some(path) = name.strip_prefix("~/") {
        vec![home?.join(path)]
    } else if name.starts_with('%') {
        vec![expand_variable(name)?]
    } else if Path::new(name).is_absolute() {
        vec![name.into()]
    } else {
        folders.iter().map(|folder| folder.join(name)).collect()
    };
    candidates.into_iter().find_map(program_file)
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
        .map(|name| find_program(name, &folders, home.as_deref()).map(paths::for_page))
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
    let Location { dir, path, linked } = locate(&cwd.join(target));
    Location {
        dir: paths::for_page(dir),
        path: paths::for_page(path),
        linked: linked.map(paths::for_page),
    }
}

fn locate(target: &Path) -> Location {
    let is_link = !names_content(target)
        && std::fs::symlink_metadata(target).is_ok_and(|data| data.is_symlink());
    match (target.parent(), target.file_name()) {
        (Some(parent), Some(name)) if is_link => {
            let parent = locate_real(parent);
            Location {
                path: parent.path.join(name),
                dir: parent.dir,
                linked: paths::real(target).ok(),
            }
        }
        _ => locate_real(target),
    }
}

/// With `/` or `/.` at the end, or as the current folder, a link stands for what it leads to.
/// Windows does not follow it by itself.
fn names_content(target: &Path) -> bool {
    let text = target.to_string_lossy();
    text.strip_suffix('.')
        .unwrap_or(&text)
        .ends_with(std::path::is_separator)
}

fn locate_real(target: &Path) -> Location {
    if let Ok(path) = paths::real(target) {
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
        .set_title(text("native.folder.title"))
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
        let path = path.to_string_lossy();
        return Err(fill("native.file.notChosen", &[("path", &path)]));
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
    #[cfg(windows)]
    fn finds_programs_on_windows() {
        let folder = Folder::new("programs");
        let root = &folder.0;
        for (name, text) in [
            ("tool.exe", ""),
            ("both", "#!/bin/sh"),
            ("both.exe", ""),
            ("script", "#!/bin/sh"),
            ("script.cmd", ""),
            ("batch.cmd", ""),
            ("text", "text"),
        ] {
            std::fs::write(root.join(name), text).unwrap();
        }
        let folders = [".".into(), root.clone()];
        let find = |name: &str| find_program(name, &folders, Some(root));
        assert_eq!(find("tool"), Some(root.join("tool.exe")));
        assert_eq!(find("both"), Some(root.join("both.exe")));
        assert_eq!(find("script"), Some(root.join("script")));
        assert_eq!(find("~/tool.exe"), Some(root.join("tool.exe")));
        assert_eq!(find("%TEMP%/no such program"), None);
        assert_eq!(find("%no such variable%/tool"), None);
        assert!(find("%SystemRoot%/System32/cmd.exe").is_some());
        // Exists on the drive of the system folder.
        let system = [std::env::var_os("SystemRoot").unwrap().into()];
        assert_eq!(find_program("/Windows/System32/cmd", &system, None), None);
        for refused in ["batch", "text", "Cargo.toml"] {
            assert_eq!(find(refused), None);
        }
    }

    #[test]
    #[cfg(windows)]
    fn reads_no_devices_on_windows() {
        let folder = Folder::new("devices");
        std::fs::write(folder.0.join("file"), "12345").unwrap();
        assert_eq!(read(&folder.0.join("file"), 5).unwrap(), b"12345");
        assert!(read(&folder.0.join("file"), 4).is_err());
        assert!(read(&folder.0, 5).is_err());
        assert!(read(Path::new("NUL"), 5).is_err());
        assert!(stat(&folder.0.join("a:b?")).unwrap().is_none());
        assert!(stat(&folder.0.join("file/below")).unwrap().is_none());
    }

    #[test]
    #[cfg(windows)]
    fn a_junction_counts_as_itself() {
        let folder = Folder::new("junction");
        let root = paths::real(&folder.0).unwrap();
        std::fs::create_dir(root.join("real")).unwrap();
        let link = root.join("link");
        let made = std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .args([&link, &root.join("real")])
            .output();
        assert!(made.unwrap().status.success());
        let found = locate(&link);
        assert_eq!((found.dir, found.path), (root.clone(), link.clone()));
        assert_eq!(found.linked, Some(root.join("real")));
        assert_eq!(locate(&link.join("gone")).path, root.join("real/gone"));
        // `hist` in the junction, and with a separator at the end.
        for end in [".", ""] {
            let found = locate(&link.join(end));
            assert_eq!((found.path, found.linked), (root.join("real"), None));
        }
        std::fs::remove_dir(link).unwrap();
    }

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
        let root = paths::real(Path::new(env!("CARGO_MANIFEST_DIR"))).unwrap();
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
        assert!(matches!(read(&file, 4), Err(ReadError::TooLarge(4))));
        assert!(matches!(read(&folder.0, 5), Err(ReadError::NotRegular)));
        let device = folder.0.join("device");
        std::os::unix::fs::symlink("/dev/zero", &device).unwrap();
        assert!(matches!(read(&device, 5), Err(ReadError::NotRegular)));
        let pipe = folder.0.join("pipe");
        let created = std::process::Command::new("mkfifo").arg(&pipe).status();
        assert!(created.unwrap().success());
        // Nobody writes to it, so without O_NONBLOCK this would wait forever.
        assert!(matches!(read(&pipe, 5), Err(ReadError::NotRegular)));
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
