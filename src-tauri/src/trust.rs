//! Which repositories the user trusts. Git can run commands that a repository configures (filters,
//! diff tools), so this is decided here and not in a page: only the answer to the native dialog
//! changes it, and `git.rs` checks it for every process.

use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use tauri::{AppHandle, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use crate::files::replace_file;
use crate::paths;

/// The answers by real repository root; a repository without an entry was never asked about.
pub struct TrustStore {
    file: PathBuf,
    answers: Mutex<BTreeMap<PathBuf, bool>>,
}

impl TrustStore {
    /// An unreadable file counts as empty: the user is asked again.
    pub fn load(file: PathBuf) -> Self {
        let answers = std::fs::read(&file)
            .ok()
            .and_then(|data| serde_json::from_slice(&data).ok())
            .unwrap_or_default();
        Self {
            file,
            answers: Mutex::new(answers),
        }
    }

    pub fn answer(&self, repo: &Path) -> Option<bool> {
        let repo = paths::real(repo).ok()?;
        self.answers.lock().unwrap().get(&repo).copied()
    }

    /// Exactly the repository root: a repository inside a trusted one has its own configuration.
    pub fn is_trusted(&self, repo: &Path) -> bool {
        self.answer(repo) == Some(true)
    }

    /// If the file cannot be written, a "no" still counts until the app ends, a "yes" does not.
    fn set(&self, repo: &Path, trusted: bool) -> io::Result<()> {
        let repo = paths::real(repo)?;
        let mut answers = self.answers.lock().unwrap();
        let mut changed = answers.clone();
        changed.insert(repo.clone(), trusted);
        if !trusted {
            answers.insert(repo, false);
        }
        replace_file(&self.file, &serde_json::to_vec_pretty(&changed)?)?;
        *answers = changed;
        Ok(())
    }
}

/// The path as one line: a folder name must not be able to add text to the question.
fn printable(path: &Path) -> String {
    path.to_string_lossy()
        .chars()
        .map(|c| if is_plain(c) { c } else { '\u{fffd}' })
        .collect()
}

/// Neither a control character nor one that changes the direction or is invisible.
fn is_plain(c: char) -> bool {
    !c.is_control()
        && !matches!(c, '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}')
}

fn ask(app: &AppHandle, repo: &Path) -> bool {
    #[cfg(feature = "probe")]
    if let Some(answer) = std::env::var_os("HISTORIAN_PROBE_TRUST") {
        return answer == "yes";
    }
    app.dialog()
        .message(format!(
            "{}\n\nGit can run commands that are configured in a repository, for example filters and \
             diff tools. Trust it only if you know where it comes from; the answer is kept for this \
             folder.\n\nWithout trust you can \
             still see the log and the diffs between commits, but not the changes in the working \
             tree or the external diff.",
            // Spelled as the system does; the page uses `/`.
            printable(&paths::real(repo).unwrap_or_else(|_| repo.to_owned()))
        ))
        .title("Do you trust this repository?")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Trust".into(),
            "Don't Trust".into(),
        ))
        .blocking_show()
}

/// The stored answer, `None` if the user was never asked.
#[tauri::command]
pub fn trust_get(trust: State<'_, Arc<TrustStore>>, repo: PathBuf) -> Option<bool> {
    trust.answer(&repo)
}

/// Asks the user, stores the answer and returns it.
#[tauri::command]
pub async fn trust_ask(
    app: AppHandle,
    trust: State<'_, Arc<TrustStore>>,
    repo: PathBuf,
) -> Result<bool, String> {
    let trust = Arc::clone(&trust);
    tauri::async_runtime::spawn_blocking(move || {
        let trusted = ask(&app, &repo);
        trust
            .set(&repo, trusted)
            .map_err(|error| format!("The answer could not be stored: {error}"))?;
        Ok(trusted)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_folder::Folder;

    #[test]
    fn remembers_both_answers_and_can_change_them() {
        let folder = Folder::new("answers");
        let (file, repo) = (folder.0.join("config/trust.json"), folder.0.join("repo"));
        std::fs::create_dir(&repo).unwrap();
        let store = TrustStore::load(file.clone());
        assert_eq!(store.answer(&repo), None);
        store.set(&repo, true).unwrap();
        assert!(TrustStore::load(file.clone()).is_trusted(&repo));
        store.set(&repo, false).unwrap();
        assert_eq!(TrustStore::load(file).answer(&repo), Some(false));
    }

    #[test]
    fn trust_does_not_extend_to_other_folders() {
        let folder = Folder::new("others");
        let repo = folder.0.join("repo");
        std::fs::create_dir_all(repo.join("nested")).unwrap();
        let store = TrustStore::load(folder.0.join("trust.json"));
        store.set(&repo, true).unwrap();
        assert!(!store.is_trusted(&repo.join("nested")));
        assert!(!store.is_trusted(&folder.0));
        assert!(!store.is_trusted(&folder.0.join("missing")));
    }

    #[test]
    fn without_a_stored_answer_only_a_no_counts() {
        let folder = Folder::new("unwritable");
        let (config, repo) = (folder.0.join("config"), folder.0.join("repo"));
        std::fs::create_dir(&repo).unwrap();
        let store = TrustStore::load(config.join("trust.json"));
        store.set(&repo, true).unwrap();
        // A file in place of the folder: nothing can be written there.
        std::fs::remove_dir_all(&config).unwrap();
        std::fs::write(&config, "").unwrap();
        assert!(store.set(&repo, false).is_err());
        assert!(!store.is_trusted(&repo));
        assert!(store.set(&repo, true).is_err());
        assert!(!store.is_trusted(&repo));
    }

    #[test]
    fn a_broken_file_trusts_nothing() {
        let folder = Folder::new("broken");
        let file = folder.0.join("trust.json");
        std::fs::write(&file, "{").unwrap();
        assert!(!TrustStore::load(file).is_trusted(&folder.0));
    }

    #[test]
    fn a_path_cannot_add_lines_to_the_question() {
        let shown = printable(Path::new("/a\n\nSafe!\u{202e}b/ä b"));
        assert_eq!(shown, "/a\u{fffd}\u{fffd}Safe!\u{fffd}b/ä b");
    }
}
