//! The repositories of the menu "File": the last ones that were opened, and the favorites. Only
//! paths that still are repositories are shown, so a removed worktree disappears.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use crate::files::replace_file;
use crate::{menu, paths, views};

const LIMIT: usize = 10;

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Lists {
    /// The newest first.
    pub recent: Vec<PathBuf>,
    pub favorites: Vec<PathBuf>,
}

/// A repository or a worktree has `.git`, a folder or a file.
pub fn exists(repo: &Path) -> bool {
    repo.join(".git").exists()
}

pub struct Recent {
    file: PathBuf,
    lists: Mutex<Lists>,
    /// The repository of each log window.
    windows: Mutex<BTreeMap<String, PathBuf>>,
}

impl Recent {
    /// An unreadable file counts as empty.
    pub fn load(file: PathBuf) -> Self {
        let lists = std::fs::read(&file)
            .ok()
            .and_then(|data| serde_json::from_slice(&data).ok())
            .unwrap_or_default();
        Self {
            file,
            lists: Mutex::new(lists),
            windows: Mutex::default(),
        }
    }

    /// What the menu shows: favorites by path, then the other recent ones.
    pub fn shown(&self) -> Lists {
        let mut lists = self.lists.lock().unwrap().clone();
        lists.favorites.retain(|repo| exists(repo));
        lists.favorites.sort();
        let favorites = &lists.favorites;
        lists
            .recent
            .retain(|repo| exists(repo) && !favorites.contains(repo));
        lists
    }

    fn change(&self, change: impl FnOnce(&mut Lists)) {
        let mut lists = self.lists.lock().unwrap();
        change(&mut lists);
        let stored = serde_json::to_vec_pretty(&*lists)
            .map_err(std::io::Error::from)
            .and_then(|data| replace_file(&self.file, &data));
        if let Err(error) = stored {
            eprintln!("historian: the recent repositories were not stored: {error}");
        }
    }

    fn opened(&self, repo: PathBuf) {
        self.change(|lists| {
            lists.recent.retain(|known| *known != repo && exists(known));
            lists.recent.insert(0, repo);
            lists.recent.truncate(LIMIT);
        });
    }

    /// A missing favorite stays stored: its drive may only be unmounted.
    fn set_favorite(&self, repo: PathBuf, favorite: bool) {
        self.change(|lists| {
            lists.favorites.retain(|known| *known != repo);
            if favorite {
                lists.favorites.push(repo);
            }
        });
    }
}

/// The host names each repository that it shows, and the window if it is a new one.
#[tauri::command]
pub fn recent_opened(
    app: AppHandle,
    recent: State<'_, Recent>,
    repo: PathBuf,
    label: Option<String>,
) -> Result<(), String> {
    let repo = paths::real(&repo).map_err(|error| error.to_string())?;
    if let Some(label) = label {
        recent.windows.lock().unwrap().insert(label, repo.clone());
    }
    recent.opened(repo);
    menu::show(&app).map_err(|error| error.to_string())
}

/// For the start window, which the host fills.
#[tauri::command]
pub fn recent_list(recent: State<'_, Recent>) -> Lists {
    recent.shown()
}

#[tauri::command]
pub fn recent_favorite(
    app: AppHandle,
    recent: State<'_, Recent>,
    repo: PathBuf,
    favorite: bool,
) -> Result<(), String> {
    recent.set_favorite(repo, favorite);
    menu::show(&app).map_err(|error| error.to_string())
}

/// Adds or removes the repository of the window in front, or the only one that is open.
pub fn mark_front(app: &AppHandle, favorite: bool) {
    let recent = app.state::<Recent>();
    let repo = {
        let mut windows = recent.windows.lock().unwrap();
        windows.retain(|label, _| app.get_webview_window(label).is_some());
        let front = views::focused(app).and_then(|label| windows.get(&label).cloned());
        front.or_else(|| {
            let first = windows.values().next()?;
            windows
                .values()
                .all(|repo| repo == first)
                .then(|| first.clone())
        })
    };
    if let Some(repo) = repo {
        recent.set_favorite(repo, favorite);
        // Fails only if a window is gone.
        let _ = menu::show(app);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo(folder: &Path, name: &str) -> PathBuf {
        let repo = folder.join(name);
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        repo
    }

    #[test]
    fn keeps_the_last_repositories_and_the_favorites() {
        let folder = std::env::temp_dir().join(format!("historian-recent-{}", std::process::id()));
        let file = folder.join("recent.json");
        let store = Recent::load(file.clone());
        let repos: Vec<_> = (0..12)
            .map(|n| repo(&folder, &format!("r{n:02}")))
            .collect();
        for repo in &repos {
            store.opened(repo.clone());
        }
        store.opened(repos[5].clone());
        store.set_favorite(repos[11].clone(), true);
        std::fs::remove_dir_all(&repos[10]).unwrap();

        let shown = Recent::load(file).shown();
        assert_eq!(shown.favorites, [repos[11].clone()]);
        assert_eq!(shown.recent[0], repos[5]);
        assert!(!shown.recent.contains(&repos[10]));
        assert!(!shown.recent.contains(&repos[11]));
        assert!(!shown.recent.contains(&repos[1]));
        std::fs::remove_dir_all(folder).unwrap();
    }
}
