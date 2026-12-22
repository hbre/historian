//! Historian as a standalone app (docs/DESIGN.md, "Standalone app"). A thin shell: the logic is
//! the TypeScript code that the VS Code extension uses too; it runs in an invisible window.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod files;
mod git;
mod views;

use std::path::PathBuf;
use std::sync::Arc;

use tauri::{AppHandle, Manager};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use views::{HostEvent, Views};

#[tauri::command]
fn copy_text(app: AppHandle, text: String) -> Result<(), String> {
    app.clipboard()
        .write_text(text)
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn show_message(app: AppHandle, message: String, error: bool) {
    let kind = if error {
        MessageDialogKind::Error
    } else {
        MessageDialogKind::Info
    };
    app.dialog()
        .message(message)
        .title("Historian")
        .kind(kind)
        .show(|_| ());
}

fn launch(app: &AppHandle, args: Vec<String>, cwd: PathBuf) {
    app.state::<Views>().notify_host(HostEvent::Launch {
        cwd,
        // Without the program name.
        args: args.into_iter().skip(1).collect(),
    });
}

fn main() {
    tauri::Builder::default()
        // Must be the first plugin: a second start hands its arguments over and ends.
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            launch(app, args, cwd.into());
        }))
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(Views::default())
        .manage(files::PickedFile::default())
        .manage(Arc::new(git::Processes::default()))
        .invoke_handler(tauri::generate_handler![
            git::git_run,
            git::git_open,
            git::git_read,
            git::git_stop,
            files::fs_stat,
            files::fs_read,
            files::fs_locate,
            files::pick_folder,
            files::pick_save_file,
            files::write_picked_file,
            files::reveal_file,
            views::host_attach,
            views::host_log,
            views::view_open,
            views::view_post,
            views::view_attach,
            views::view_send,
            copy_text,
            show_message,
        ])
        .setup(|app| {
            let cwd = std::env::current_dir().unwrap_or_default();
            launch(app.handle(), std::env::args().collect(), cwd);
            views::open_host(app.handle())?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Historian could not be started");
}
