//! Historian as a standalone app (docs/DESIGN.md, "Standalone app"). A thin shell: the logic is
//! the TypeScript code that the VS Code extension uses too; it runs in an invisible window.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod files;
mod git;
mod git_program;
mod paths;
mod process_group;
mod settings;
#[cfg(windows)]
mod shortcuts;
#[cfg(test)]
mod test_folder;
mod trust;
mod views;
mod zoom;

use std::path::PathBuf;
use std::sync::Arc;

use settings::SettingsFile;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Manager};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use trust::TrustStore;
use views::{HostEvent, Views};
use zoom::Zoom;

const CHANGE_TRUST: &str = "change-trust";
const SETTINGS: &str = "settings";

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

/// The default menu, the zoom, the settings and what is about the repository of the front window.
fn menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::default(app)?;
    zoom::extend_menu(app, &menu)?;
    let trust = MenuItem::with_id(app, CHANGE_TRUST, "Change Trust…", true, None::<&str>)?;
    let repository = Submenu::with_items(app, "Repository", true, &[&trust])?;
    if cfg!(target_os = "macos") {
        menu.append(&repository)?;
    } else {
        // After "File", "Edit" and "View"; "Window" and "Help" stay at the end.
        menu.insert(&repository, 3)?;
    }
    let settings = MenuItem::with_id(app, SETTINGS, "Settings…", true, Some("CmdOrCtrl+,"))?;
    let separator = PredefinedMenuItem::separator(app)?;
    // On macOS after "About" in the menu of the app, which other systems do not have.
    let app_menu = menu
        .items()?
        .first()
        .and_then(|item| item.as_submenu().cloned());
    match app_menu {
        Some(app_menu) if cfg!(target_os = "macos") => {
            app_menu.insert_items(&[&separator, &settings], 1)?;
        }
        _ => repository.append_items(&[&separator, &settings])?,
    }
    Ok(menu)
}

fn on_menu_item(app: &AppHandle, item: &str) {
    match item {
        SETTINGS => app.state::<Views>().notify_host(HostEvent::Settings),
        CHANGE_TRUST => {
            let label = views::focused(app);
            app.state::<Views>()
                .notify_host(HostEvent::ChangeTrust { label });
        }
        _ => zoom::on_menu_item(app, item),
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
            views::host_attach,
            views::host_log,
            views::exit_without_views,
            views::view_open,
            views::view_post,
            views::view_attach,
            views::view_send,
            copy_text,
            show_message,
        ])
        .menu(menu)
        .on_menu_event(|app, event| on_menu_item(app, event.id().as_ref()))
        .setup(|app| {
            let config = config_folder(app.handle())?;
            let settings = SettingsFile(config.join("settings.json"));
            // Before the first window is there, so that it does not change its colors.
            settings::apply_theme(app.handle(), &settings.read());
            app.manage(settings);
            app.manage(Zoom::load(config.join("zoom.json")));
            let trust = Arc::new(TrustStore::load(config.join("trust.json")));
            app.manage(Arc::new(git::Processes::new(Arc::clone(&trust))));
            app.manage(trust);
            let cwd = std::env::current_dir().unwrap_or_default();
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
