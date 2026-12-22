fn main() {
    // Commands listed here are refused unless a capability of the calling window allows them.
    let manifest = tauri_build::AppManifest::new().commands(&[
        "git_launch",
        "git_run",
        "git_open",
        "git_read",
        "git_stop",
        "fs_stat",
        "fs_read",
        "fs_locate",
        "fs_programs",
        "settings_get",
        "settings_set",
        "trust_ask",
        "trust_get",
        "recent_opened",
        "recent_list",
        "recent_favorite",
        "view_close",
        "host_attach",
        "host_log",
        "exit_without_views",
        "view_open",
        "view_load",
        "view_post",
        "view_attach",
        "view_send",
        "show_message",
        "pick_folder",
        "pick_save_file",
        "write_picked_file",
        "copy_text",
        "language_set",
        "reveal_file",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("failed to run the Tauri build script");
}
