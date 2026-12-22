//! Historian as a standalone app (docs/DESIGN.md, "Standalone app"). A thin shell: the logic is
//! the TypeScript code that the VS Code extension uses too; it runs in an invisible window.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "linux")]
mod appimage;
mod files;
mod git;
mod git_program;
mod menu;
mod paths;
mod process_group;
mod recent;
mod settings;
#[cfg(windows)]
mod shortcuts;
#[cfg(test)]
mod test_folder;
mod texts;
mod trust;
mod views;
mod zoom;

use std::path::PathBuf;
use std::sync::Arc;

use recent::Recent;
use settings::SettingsFile;
use tauri::{AppHandle, Manager};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use trust::TrustStore;
use views::{HostEvent, Views};
use zoom::Zoom;

#[tauri::command]
fn copy_text(app: AppHandle, text: String) -> Result<(), String> {
    app.clipboard()
        .write_text(text)
        .map_err(|error| error.to_string())
}

/// Returns when the message was closed.
#[tauri::command]
async fn show_message(app: AppHandle, message: String, error: bool) -> Result<(), String> {
    // Nobody could close it in a test.
    #[cfg(feature = "probe")]
    if std::env::var_os("HISTORIAN_PROBE").is_some() {
        println!("{}", serde_json::json!({ "message": message }));
        return Ok(());
    }
    let kind = if error {
        MessageDialogKind::Error
    } else {
        MessageDialogKind::Info
    };
    let dialog = app.dialog().message(message).title("Historian").kind(kind);
    tauri::async_runtime::spawn_blocking(move || dialog.blocking_show())
        .await
        .map(|_| ())
        .map_err(|error| error.to_string())
}

fn launch(app: &AppHandle, args: Vec<String>, cwd: PathBuf) {
    app.state::<Views>().notify_host(HostEvent::Launch {
        cwd,
        // Without the program name.
        args: args.into_iter().skip(1).collect(),
    });
}

/// The host names the language of the interface, at the start and after a change.
#[tauri::command]
fn language_set(app: AppHandle, language: &str) -> Result<(), String> {
    if texts::set_language(language) {
        menu::show(&app).map_err(|error| error.to_string())?;
    }
    Ok(())
}

/// With `HISTORIAN_PROBE_NATIVE`, a test build prints texts that no page can read.
#[cfg(feature = "probe")]
fn probe_native(what: &str, value: impl FnOnce() -> serde_json::Value) {
    if std::env::var_os("HISTORIAN_PROBE_NATIVE").is_some() {
        println!(
            "{}",
            serde_json::json!({ format!("{what}.{}", texts::language()): value() })
        );
    }
}

/// Shows the log of a repository that the user names, as a start with its path does.
fn open(app: &AppHandle, repo: PathBuf) {
    let path = repo.to_string_lossy().into_owned();
    launch(app, vec![String::new(), path], repo);
}

/// "Open Repository…": asks for the folder.
fn open_repository(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        if let Some(folder) = files::pick_folder(app.clone()).await {
            open(&app, folder);
        }
    });
}

/// An entry of the menu; its folder may be gone meanwhile.
fn open_listed(app: &AppHandle, repo: PathBuf) {
    if recent::exists(&repo) {
        open(app, repo);
    } else {
        // Without the entry. Fails only if a window is gone.
        let _ = menu::show(app);
    }
}

fn on_menu_item(app: &AppHandle, item: &str) {
    match item {
        menu::SETTINGS => app.state::<Views>().notify_host(HostEvent::Settings),
        menu::CHANGE_TRUST => {
            let label = views::focused(app);
            app.state::<Views>()
                .notify_host(HostEvent::ChangeTrust { label });
        }
        // Only Linux has these two; elsewhere the items of the system do it.
        menu::CLOSE_WINDOW => {
            let window = views::focused(app).and_then(|label| app.get_webview_window(&label));
            if let Some(window) = window {
                // Fails only if the window is gone.
                let _ = window.close();
            }
        }
        menu::QUIT => app.exit(0),
        menu::OPEN => open_repository(app.clone()),
        menu::ADD_FAVORITE => recent::mark_front(app, true),
        menu::REMOVE_FAVORITE => recent::mark_front(app, false),
        _ => match item.strip_prefix(menu::OPEN_PREFIX) {
            Some(repo) => open_listed(app, PathBuf::from(repo)),
            None => zoom::on_menu_item(app, item),
        },
    }
}

fn config_folder(app: &AppHandle) -> tauri::Result<PathBuf> {
    #[cfg(feature = "probe")]
    if let Some(folder) = std::env::var_os("HISTORIAN_PROBE_CONFIG") {
        return Ok(folder.into());
    }
    app.path().app_config_dir()
}

/// Finder starts apps with a short `PATH`; diff tools are usually in one of these folders. At the
/// end, so that they never replace a program that was found before.
#[cfg(target_os = "macos")]
fn extend_path() {
    let mut folders: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|path| std::env::split_paths(&path).collect())
        .unwrap_or_default();
    for folder in ["/opt/homebrew/bin", "/usr/local/bin"] {
        if !folders.iter().any(|known| known.as_os_str() == folder) {
            folders.push(folder.into());
        }
    }
    if let Ok(path) = std::env::join_paths(folders) {
        std::env::set_var("PATH", path);
    }
}

/// Windows locks the current folder of a process and of WebView2, which inherits it: the folder in
/// which the user started the app could not be deleted or renamed. Everything here uses full paths.
#[cfg(windows)]
fn leave_current_folder() {
    let program = std::env::current_exe().ok();
    if let Some(folder) = program.as_deref().and_then(std::path::Path::parent) {
        let _ = std::env::set_current_dir(folder);
    }
}

fn main() {
    // The paths of a test may be relative, and the current folder changes.
    #[cfg(feature = "probe")]
    for name in ["HISTORIAN_PROBE", "HISTORIAN_PROBE_CONFIG"] {
        if let Some(path) = std::env::var_os(name).and_then(|path| std::path::absolute(path).ok()) {
            std::env::set_var(name, path);
        }
    }
    // Before any thread is started.
    #[cfg(target_os = "macos")]
    extend_path();
    #[cfg(target_os = "linux")]
    appimage::prepare();
    let builder = tauri::Builder::default();
    // Must be the first plugin: a second start hands its arguments over and ends. A test build
    // must not end up in the app that the user has open.
    #[cfg(not(feature = "probe"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
        launch(app, args, cwd.into());
    }));
    builder
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(Views::default())
        .manage(files::PickedFile::default())
        .invoke_handler(tauri::generate_handler![
            git::git_launch,
            git::git_run,
            git::git_open,
            git::git_read,
            git::git_stop,
            files::fs_stat,
            files::fs_read,
            files::fs_locate,
            files::fs_programs,
            files::pick_folder,
            files::pick_save_file,
            files::write_picked_file,
            files::reveal_file,
            settings::settings_get,
            settings::settings_set,
            trust::trust_ask,
            trust::trust_get,
            recent::recent_opened,
            recent::recent_list,
            recent::recent_favorite,
            views::view_close,
            views::host_attach,
            views::host_log,
            views::exit_without_views,
            views::view_open,
            views::view_load,
            views::view_post,
            views::view_attach,
            views::view_send,
            copy_text,
            language_set,
            show_message,
        ])
        // Set below, when the language is known.
        .enable_macos_default_menu(false)
        .on_menu_event(|app, event| on_menu_item(app, event.id().as_ref()))
        .setup(|app| {
            let config = config_folder(app.handle())?;
            let settings = SettingsFile(config.join("settings.json"));
            // Before the first window is there, so that it does not change its colors.
            settings::apply_theme(app.handle(), &settings.read());
            // With "auto" the menu bar is English until the host names the language.
            settings::apply_language(&settings.read());
            app.manage(Recent::load(config.join("recent.json")));
            menu::show(app.handle())?;
            app.manage(settings);
            app.manage(Zoom::load(config.join("zoom.json")));
            let trust = Arc::new(TrustStore::load(config.join("trust.json")));
            app.manage(Arc::new(git::Processes::new(Arc::clone(&trust))));
            app.manage(trust);
            let cwd = std::env::current_dir().unwrap_or_default();
            #[cfg(target_os = "linux")]
            appimage::enter();
            // A test build is always an instance of its own, so it opens the second log itself.
            #[cfg(feature = "probe")]
            if let Ok(second) = std::env::var("HISTORIAN_PROBE_SECOND") {
                launch(app.handle(), vec![String::new(), second], cwd.clone());
            }
            launch(app.handle(), std::env::args().collect(), cwd);
            #[cfg(windows)]
            leave_current_folder();
            views::open_host(app.handle())?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Historian could not be started")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                app.state::<Arc<git::Processes>>().stop_all();
            }
        });
}
